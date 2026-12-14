import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerHooks } from "node:module";
import type { CareerTask } from "@better-me/agent-contracts";
import { Window } from "happy-dom";
registerHooks({
  load(url, context, step) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : step(url, context);
  },
});

const win = new Window({ url: "https://career-redesign.invalid" });
const React = await import("react");
const original = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: win,
  document: win.document,
  navigator: win.navigator,
  localStorage: win.localStorage,
  HTMLElement: win.HTMLElement,
  HTMLTextAreaElement: win.HTMLTextAreaElement,
  HTMLInputElement: win.HTMLInputElement,
  HTMLSelectElement: win.HTMLSelectElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { WritingPlanReview } = await import("../src/components/WritingPlanReview");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const timers = new Map<number, () => void>();
let counter = 0;
Object.defineProperty(win, "setInterval", { value: (cb: () => void, ms: number) => {
  const id = ++counter;
  if (ms === 1000) timers.set(id, cb);
  return id;
} });
Object.defineProperty(win, "clearInterval", { value: (id: number) => timers.delete(id) });
after(() => {
  win.happyDOM.abort();
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

let intersection: ((visible: boolean) => void) | undefined;
let covered = false;
Object.defineProperty(win, "IntersectionObserver", { value: class {
  constructor(private notify: IntersectionObserverCallback) {}
  observe(target: Element) {
    intersection = visible => this.notify([{ target, isIntersecting: visible, intersectionRatio: Number(visible) } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    intersection(true);
  }
  disconnect() { intersection = undefined; }
} });
Object.defineProperty(win.document, "elementFromPoint", { value: () => covered ? document.body : document.querySelector(".plan-count button") });

for (const mode of ["typing", "reviewing", "hidden", "blur", "scrolled", "covered", "visible"]) {
  test("writing plan countdown " + mode, async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const confirmations: string[] = [];
    const task = { id: mode, writingPlan: { hash: "hash", selections: [{ fieldId: "f", include: true, evidenceIds: [] }],
      questions: mode === "typing" ? [{ id: "q", fieldId: "f", question: "test" }] : [] },
      resume: { fields: [{ id: "f", originalText: "txt" }] }, job: { title: "test" } } as unknown as CareerTask;
    try {
      await React.act(async () => root.render(<UiPreferencesProvider><WritingPlanReview task={task}
        storage={localStorage} onChange={() => {}} disabled={false} onConfirm={x => confirmations.push(x)} /></UiPreferencesProvider>));
      const area = container.querySelector("textarea");
      if (area) await React.act(async () => area.focus());
      for (let i = 0; i < 16; i++) {
        if (area) await React.act(async () => {
          Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(area, "partial" + i);
          area.dispatchEvent(new Event("input", { bubbles: true }));
        });
        if (i === 10 && mode === "reviewing") {
          await React.act(async () => container.querySelector<HTMLButtonElement>(".ct-inline-btn")!.click());
          const selection = container.querySelector<HTMLInputElement>("fieldset input")!;
          await React.act(async () => selection.focus());
          assert.equal(document.activeElement, selection);
        }
        if (i === 10 && mode === "scrolled") await React.act(async () => intersection?.(false));
        if (i === 14 && mode === "covered") covered = true;
        if (i === 10 && mode === "hidden") container.hidden = true;
        if (i === 10 && mode === "blur") await React.act(async () => { window.dispatchEvent(new Event("blur")); });
        await React.act(async () => { for (const cb of [...timers.values()]) cb(); });
      }
      assert.equal(confirmations.length, mode === "visible" ? 1 : 0);
      if (mode === "reviewing") {
        await React.act(async () => container.querySelector<HTMLButtonElement>(".plan-start")!.click());
        assert.equal(confirmations.length, 1);
        assert.equal(JSON.parse(confirmations[0]!).confirmed, true);
        assert.deepEqual(JSON.parse(confirmations[0]!).selectedFieldIds, ["f"]);
      }
      if (area) {
        await React.act(async () => area.blur());
        await React.act(async () => container.querySelector<HTMLButtonElement>(".plan-start")!.click());
        assert.equal(JSON.parse(confirmations[0]!).answers[0].text, "partial15");
      }
    } finally { covered = false; await React.act(async () => root.unmount()); container.remove(); }
  });
}
