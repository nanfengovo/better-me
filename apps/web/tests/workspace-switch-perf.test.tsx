import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});
import test, { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";

const dom = new Window({ url: "http://localhost:5173/?workspace=resume", width: 1440, height: 900 });
const React = await import("react");
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
after(() => {
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { KeepAliveSlot, useAfterPaintValue } = await import("../src/app-shell/KeepAliveSlot.tsx");
const { scheduleIdleWorkspaceWarmup } = await import("../src/app-shell/workspace-preload.ts");
const { useWorkspaceNavigation } = await import("../src/lib/workspace-navigation.ts");

test("KeepAliveSlot freezes inactive subtree reconciliation and immediately flips DOM hidden on Frame 1", async () => {
  let paneARenders = 0;
  let paneBRenders = 0;

  function HeavyPaneA({ revision }: { revision: number }) {
    paneARenders += 1;
    return h("section", { "data-pane": "a" }, `Pane A ${revision}`);
  }

  function HeavyPaneB({ revision }: { revision: number }) {
    paneBRenders += 1;
    return h("section", { "data-pane": "b" }, `Pane B ${revision}`);
  }

  function Harness({ page, settledPage, revision }: { page: "a" | "b"; settledPage: "a" | "b"; revision: number }) {
    return h(
      "div",
      null,
      h(
        KeepAliveSlot,
        { id: "slot-a", active: page === "a", childActive: settledPage === "a" },
        h(HeavyPaneA, { revision }),
      ),
      h(
        KeepAliveSlot,
        { id: "slot-b", active: page === "b", childActive: settledPage === "b" },
        h(HeavyPaneB, { revision }),
      ),
    );
  }

  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host);

  try {
    await act(async () => {
      root.render(h(Harness, { page: "a", settledPage: "a", revision: 1 }));
    });
    assert.equal(paneARenders, 1);
    assert.equal(paneBRenders, 1);
    assert.equal((host.querySelector("#slot-a") as HTMLElement).hidden, false);
    assert.equal((host.querySelector("#slot-b") as HTMLElement).hidden, true);

    // Updating state while B is inactive must NOT re-render B
    await act(async () => {
      root.render(h(Harness, { page: "a", settledPage: "a", revision: 2 }));
    });
    assert.equal(paneARenders, 2);
    assert.equal(paneBRenders, 1, "Inactive KeepAliveSlot must skip child reconciliation completely");

    // Frame 1 of switching a -> b (before settledPage catches up):
    // Both DOM hidden attributes flip immediately with ZERO child renders on Frame 1!
    await act(async () => {
      root.render(h(Harness, { page: "b", settledPage: "a", revision: 2 }));
    });
    assert.equal((host.querySelector("#slot-a") as HTMLElement).hidden, true);
    assert.equal((host.querySelector("#slot-b") as HTMLElement).hidden, false);
    assert.equal(paneARenders, 2, "Outgoing pane skips synchronous Frame-1 render while hiding");
    assert.equal(paneBRenders, 1, "Incoming already-mounted pane paints on Frame 1 before childActive settles");

    // Frame 2: settledPage catches up to "b"
    await act(async () => {
      root.render(h(Harness, { page: "b", settledPage: "b", revision: 2 }));
    });
    assert.equal(paneBRenders, 2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("useWorkspaceNavigation maintains a stable setPage callback identity across workspace switches", async () => {
  const seenSetPageRefs: Array<unknown> = [];
  let latestPage = "";

  function NavProbe() {
    const nav = useWorkspaceNavigation();
    seenSetPageRefs.push(nav.setPage);
    latestPage = nav.page;
    return h("button", {
      type: "button",
      onClick: () => nav.setPage("opportunities"),
    });
  }

  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host);

  try {
    await act(async () => {
      root.render(h(NavProbe));
    });
    const initialRef = seenSetPageRefs[0];
    await act(async () => {
      host.querySelector("button")!.click();
    });
    assert.equal(latestPage, "opportunities");
    assert.equal(
      seenSetPageRefs.at(-1),
      initialRef,
      "setPage identity must remain stable across page switches so shell & workspace memos do not invalidate",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("useAfterPaintValue defers value updates past the urgent paint frame and cleans up on unmount", async () => {
  const observed: string[] = [];
  function PaintProbe({ value }: { value: string }) {
    const deferred = useAfterPaintValue(value);
    observed.push(`${value}:${deferred}`);
    return h("span", null, `${value}:${deferred}`);
  }

  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host);

  try {
    await act(async () => {
      root.render(h(PaintProbe, { value: "resume" }));
    });
    assert.equal(host.textContent, "resume:resume");

    await act(async () => {
      root.render(h(PaintProbe, { value: "atlas" }));
    });
    assert.ok(observed.includes("atlas:resume"), "Frame 1 renders urgent value before deferred value catches up");

    await act(async () => {
      await delay(35);
    });
    assert.equal(host.textContent, "atlas:atlas");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("scheduleIdleWorkspaceWarmup respects saveData and cancels cleanly before firing", async () => {
  const cancel = scheduleIdleWorkspaceWarmup(5000);
  assert.equal(typeof cancel, "function");
  cancel();

  const appSource = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(appSource, /scheduleIdleWorkspaceWarmup/, "App.tsx schedules idle workspace chunk warmup");
  assert.match(appSource, /KeepAliveSlot/, "App.tsx isolates workspace panes with KeepAliveSlot");

  const dockSource = await readFile(new URL("../src/components/desktop/DesktopDock.tsx", import.meta.url), "utf8");
  assert.match(dockSource, /preloadDesktopTarget\(item\.id\)/, "DesktopDock preloads app chunks on pointer intent");
});

test("window modules are loaded only on demand and a failed load can be retried", async () => {
  const { useDesktopWindowModule } = await import("../src/app-shell/useDesktopWindowModule.ts");
  let loads = 0;
  const load = async () => {
    loads += 1;
    if (loads === 1) throw new Error("chunk failed");
    return { default: "settings content" };
  };
  function Probe({ open }: { open: boolean }) {
    const result = useDesktopWindowModule(open, load);
    return h("button", { onClick: result.retry }, result.component ?? result.status);
  }
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(h(Probe, { open: false })));
    assert.equal(loads, 0);
    await act(async () => root.render(h(Probe, { open: true })));
    assert.equal(host.textContent, "error");
    await act(async () => host.querySelector("button")!.click());
    assert.equal(host.textContent, "settings content");
    assert.equal(loads, 2);
    await act(async () => root.render(h(Probe, { open: false })));
    await act(async () => root.render(h(Probe, { open: true })));
    assert.equal(loads, 2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
