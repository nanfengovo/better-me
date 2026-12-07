import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { FactOwnership } from "@better-me/core";

const dom = new Window({ url: "http://ownership-selector-test.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  },
  cancelAnimationFrame: () => {},
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    return next(url, context);
  },
});

const { createRoot } = await import("react-dom/client");
const { ClaimOwnershipSelector } = await import("../src/components/ClaimOwnershipSelector");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");

const { h, act } = { h: React.createElement, act: React.act };
let root: ReturnType<typeof createRoot> | undefined;

async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
});

after(async () => {
  hooks.deregister();
  await dom.happyDOM.abort();
});

test("ClaimOwnershipSelector portals listbox to body, renders semantic tier badges, supports keyboard Escape, and emits selected ownership", async () => {
  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  root = createRoot(host);

  let selected: FactOwnership | undefined = undefined;
  const render = () =>
    h(
      UiPreferencesProvider,
      { initialPreferences: { locale: "zh", theme: "light" } },
      h(ClaimOwnershipSelector, {
        value: selected,
        inheritedValue: "hand-coded",
        onChange: (next) => {
          selected = next;
        },
      }),
    );

  await flush(() => root!.render(render()));

  const trigger = host.querySelector<HTMLButtonElement>(".claim-ownership-trigger")!;
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.match(trigger.textContent ?? "", /继承 · L1 · 独立手写/);

  await flush(() => trigger.click());
  assert.equal(trigger.getAttribute("aria-expanded"), "true");

  // Portaled directly into document.body so parent scroll containers cannot clip it
  const popover = dom.document.body.querySelector<HTMLElement>(".claim-ownership-popover");
  assert.ok(popover, "listbox popover should portal into document.body");
  assert.equal(host.querySelector(".claim-ownership-popover"), null, "popover should not live inside the local trigger subtree");

  const options = [...popover.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  assert.equal(options.length, 4);
  assert.deepEqual(
    [...popover.querySelectorAll(".claim-ownership-tier")].map((el) => el.textContent),
    ["L1", "L2", "L3"],
  );
  assert.equal(options[0]!.getAttribute("aria-selected"), "true");
  assert.match(options[0]!.textContent ?? "", /继承经历归属（L1 · 独立手写）/);

  // Escape closes the popover cleanly
  await flush(() => {
    dom.document.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.equal(dom.document.body.querySelector(".claim-ownership-popover"), null);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");

  // Reopen and select L3
  await flush(() => trigger.click());
  const reopenedOptions = [...dom.document.body.querySelectorAll<HTMLButtonElement>('.claim-ownership-popover [role="option"]')];
  await flush(() => reopenedOptions[3]!.click());
  assert.equal(selected, "ai-assisted-spec");
  assert.equal(dom.document.body.querySelector(".claim-ownership-popover"), null);
});
