import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";

const dom = new Window({ url: "http://layout-controls.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  HTMLInputElement: dom.HTMLInputElement,
  Node: dom.Node,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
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
const { createDefaultResumeView, createDemoFactBase } = await import("@better-me/core");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { A4_PAGE_HEIGHT_PX, ResumeLayoutQuickControls } = await import(
  "../src/components/ResumeLayoutQuickControls"
);

const { act } = React;
let root: ReturnType<typeof createRoot> | undefined;

async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) {
    await flush(() => root!.unmount());
    root = undefined;
  }
  dom.document.body.innerHTML = "";
});

after(() => {
  hooks.deregister();
  dom.close();
});

test("ResumeLayoutQuickControls applies density presets, steppers, and deterministic page-fit", async () => {
  let currentView: import("@better-me/core").ResumeView = { ...createDefaultResumeView(createDemoFactBase("2026-01-01T00:00:00.000Z"), "2026-01-01T00:00:00.000Z"), locale: "zh" };
  const updates: typeof currentView[] = [];
  const onViewChange = (next: typeof currentView) => {
    currentView = next;
    updates.push(next);
  };
  const measureHeight = (candidate?: { bodyFontSize?: number }) => {
    const size = candidate?.bodyFontSize ?? currentView.layout?.bodyFontSize ?? 10;
    return size <= 9.2 ? A4_PAGE_HEIGHT_PX * 0.94 : A4_PAGE_HEIGHT_PX * 1.22;
  };

  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() =>
    root!.render(
      React.createElement(
        UiPreferencesProvider,
        null,
        React.createElement(ResumeLayoutQuickControls, {
          view: currentView,
          onViewChange,
          pageCount: 2,
          exactPages: 1.22,
          measureHeight,
        }),
      ),
    ),
  );

  const trigger = host.querySelector<HTMLButtonElement>(".bm-layout-trigger");
  assert.ok(trigger, "layout trigger button should render");
  await flush(() => trigger.click());

  const popover = dom.document.body.querySelector<HTMLElement>(".bm-layout-popover");
  assert.ok(popover, "popover dialog should open in document.body");
  assert.match(popover.textContent ?? "", /末页仅占 22%/);

  // Click "紧凑" preset
  const compactBtn = [...popover.querySelectorAll<HTMLButtonElement>(".bm-layout-preset")].find((btn) =>
    btn.textContent?.includes("紧凑"),
  );
  assert.ok(compactBtn, "compact preset button should exist");
  await flush(() => compactBtn.click());
  assert.equal(currentView.layout?.bodyFontSize, 9.5);
  assert.equal(currentView.layout?.lineHeight, 1.45);
  assert.equal(currentView.layout?.sectionSpacing, 16);
  assert.equal(currentView.layout?.pageMargin, 14);

  // Reset to standard and run deterministic "一键压缩到 1 页" (must commit in 1 single state update even across multiple ladder steps!)
  currentView = { ...currentView, layout: { bodyFontSize: 10, lineHeight: 1.6, sectionSpacing: 22, pageMargin: 16 } };
  updates.length = 0;
  const autoFitBtn = popover.querySelector<HTMLButtonElement>(".bm-layout-autofit-btn");
  assert.ok(autoFitBtn, "auto-fit button should exist when pageCount > 1");
  await act(async () => {
    autoFitBtn.click();
    await new Promise((r) => setTimeout(r, 80));
  });

  assert.equal(updates.length, 1, "fitToPages must commit the winning layout in 1 single state update");
  assert.ok((currentView.layout?.bodyFontSize ?? 10) <= 9.2, "auto-fit should reduce typography to fit 1 page");
  assert.match(popover.textContent ?? "", /已自动压进 1 页/);
});
