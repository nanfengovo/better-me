/** @jsxRuntime automatic */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import { AdaptiveBlockSchema, type AdaptivePlot } from "@better-me/agent-contracts";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const win = new Window({ url: "http://127.0.0.1:5173/" });
for (const [key, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement,
  Element: win.Element, SVGElement: win.SVGElement, Event: win.Event, Node: win.Node,
  CustomEvent: win.CustomEvent, localStorage: win.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
})) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

const React = await import("react");
const { act } = React;
Object.defineProperty(globalThis, "React", { value: React, configurable: true, writable: true });
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { AdaptivePart } = await import("../src/components/AdaptiveSurface");

const curve: AdaptivePlot = {
  type: "plot", title: "可调振幅", principle: "振幅决定曲线的纵向范围。",
  inputs: [{ name: "a", label: "振幅", unit: "m", value: 2, min: 0, max: 10 }],
  end: "180", x: "t - 90", y: "a * sin(t)",
  metrics: [{ name: "peak", label: "最高值", expression: "yMax", unit: "m" }],
};

function mount(t: TestContext) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const staged: string[] = [];
  const render = (block?: AdaptivePlot, committed = true, attemptKey = "one") => act(async () => {
    root.render(<UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}>
      <AdaptivePart type="plot" block={block} committed={committed} isDark={false} attemptKey={attemptKey}
        onStageDraft={text => { staged.push(text); return true; }}/>
    </UiPreferencesProvider>);
  });
  function find(selector: string) {
    const el = host.querySelector<HTMLElement>(selector);
    assert.ok(el, selector + " in " + host.textContent);
    return el;
  }
  const click = (selector: string) => act(async () => find(selector).click());
  const adjust = (selector: string, value: number) => act(async () => {
    const el = find(selector);
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(el, String(value));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  return { host, find, click, adjust, staged, render };
}

test("The plot uses the sampled coordinates and keeps edits and the time cursor across commit", async t => {
  const { host, find, render, adjust, click } = mount(t);
  assert.ok(AdaptiveBlockSchema.safeParse(curve).success);
  await render();
  assert.match(find('[role="status"]').textContent!, /曲线/);
  await render(curve, false);
  assert.equal(host.querySelector("[data-adaptive-feedback]"), null);
  const principle = find("[data-plot-principle]");
  assert.ok(principle.hasAttribute("open"));
  for (const text of ["角度制", "振幅 (m)"]) {
    assert.ok(principle.textContent?.includes(text), text);
  }
  for (const axis of ["x", "y", "end"]) {
    assert.ok(principle.querySelector('[data-plot-equation="' + axis + '"] .katex-html'));
  }
  const input = find("[data-plot-input=a]");
  assert.equal(input.getAttribute("aria-label"), "振幅");
  const graph = find("[data-plot-graph]");
  const path = find("[data-plot-path]");
  const before = path.getAttribute("d")!;
  const coords = before.match(/-?[\d.]+/g)!.map(Number);
  const number = (key: string) => Number(graph.getAttribute("data-" + key));
  const x = (n: number) => number("left") + (n - number("x-min")) / (number("x-max") - number("x-min")) * (number("right") - number("left"));
  const y = (n: number) => number("bottom") - (n - number("y-min")) / (number("y-max") - number("y-min")) * (number("bottom") - number("top"));
  assert.ok(Math.abs(coords[0]! - x(-90)) < 0.01);
  assert.ok(Math.abs(coords.at(-2)! - x(90)) < 0.01);
  assert.ok(Math.abs(coords[coords.length / 2]! - y(2)) < 0.01);
  assert.ok(graph.querySelector("[data-plot-axis=x][data-plot-value='0']"));
  await adjust("[data-plot-input=a]", 1);
  assert.equal(find("[data-plot-metric=peak]").dataset.plotValue, "1");
  assert.notEqual(path.getAttribute("d"), before);
  await adjust("[data-plot-progress]", 90);
  assert.equal(find("[data-plot-time]").dataset.plotTime, "90");
  assert.equal(find("[data-plot-end]").dataset.plotEnd, "180");
  assert.equal(Number(find("[data-plot-cursor]").getAttribute("cy")), y(1));
  await render(structuredClone(curve), true);
  assert.equal(find("[data-plot-input=a]"), input);
  assert.equal(find("[data-plot-time]").dataset.plotTime, "90");
  assert.equal(find("[data-plot-metric=peak]").dataset.plotValue, "1");
  await click("[data-plot-reset]");
  assert.equal(find("[data-plot-time]").dataset.plotTime, "0");
  assert.equal(find("[data-plot-path]").getAttribute("d"), before);
  assert.equal(find("[data-plot-metric=peak]").dataset.plotValue, "2");
});

test("Equal units preserve circles and diagonals. Independent scales reveal detail without moving the cursor", async t => {
  const { find, render, adjust, click } = mount(t);
  const ratio = () => {
    const data = find("[data-plot-graph]").dataset;
    const xUnit = (Number(data.right) - Number(data.left)) / (Number(data.xMax) - Number(data.xMin));
    const yUnit = (Number(data.bottom) - Number(data.top)) / (Number(data.yMax) - Number(data.yMin));
    return xUnit / yUnit;
  };
  function dimensions() {
    const values = find("[data-plot-path]").getAttribute("d")!.match(/-?[\d.]+/g)!.map(Number);
    const range = (nums: number[]) => Math.max(...nums) - Math.min(...nums);
    return [range(values.filter((_, i) => i % 2 === 0)), range(values.filter((_, i) => i % 2 !== 0))] as const;
  }
  for (const spec of [
    { ...curve, x: "a*cos(t)", y: "a*sin(t)", end: "360" },
    { ...curve, x: "t", y: "t" },
  ]) {
    await render(spec);
    assert.equal(find("[data-plot-scale=equal]").getAttribute("aria-pressed"), "true");
    assert.ok(Math.abs(ratio() - 1) < 1e-9);
    const [w, h] = dimensions();
    assert.ok(Math.abs(w - h) < 0.02);
  }
  await render({ ...curve, x: "t", y: "a*sin(t)/1000000" });
  assert.equal(find("[data-plot-scale=fit]").getAttribute("aria-pressed"), "true");
  await click("[data-plot-scale=equal]");
  assert.ok(Math.abs(ratio() - 1) < 1e-9);
  await adjust("[data-plot-progress]", 90);
  await click("[data-plot-scale=fit]");
  assert.equal(find("[data-plot-scale=fit]").getAttribute("aria-pressed"), "true");
  assert.ok(ratio() < 0.01);
  assert.ok(dimensions()[1] > 80);
  assert.equal(find("[data-plot-time]").dataset.plotTime, "90");
  await click("[data-plot-scale=equal]");
  assert.ok(Math.abs(ratio() - 1) < 1e-9);
  assert.equal(find("[data-plot-time]").dataset.plotTime, "90");
});

test("Only extreme nonconstant spans without a common unit start and reset in fit mode", async t => {
  const { find, render, click } = mount(t);
  const wide = { ...curve, x: "t", y: "sin(t)", end: "360" };
  const fit = () => find("[data-plot-scale=fit]").getAttribute("aria-pressed") === "true";
  await render(wide);
  assert.ok(fit());
  await click("[data-plot-scale=equal]");
  assert.ok(!fit());
  await click("[data-plot-reset]");
  assert.ok(fit());
  await render({ ...wide, metrics: [...wide.metrics, { name: "x", expression: "xMax", label: "宽度", unit: "米" }] });
  assert.ok(!fit());
  await render({ ...wide, y: "1" });
  assert.ok(!fit());
  await render({ ...wide, x: "t", y: "t/120" });
  assert.ok(!fit());
});

test("Feedback shares reviewed controls and derived metrics, excluding the player and equations", async t => {
  const { find, render, adjust, click, staged } = mount(t);
  await render(curve);
  await adjust("[data-plot-input=a]", 4);
  await adjust("[data-plot-progress]", 30);
  await click("[data-adaptive-feedback]");
  const preview = () => JSON.parse(find(".bm-feedback-panel pre").textContent!);
  assert.deepEqual(preview(), {
    type: "plot", title: "可调振幅", changes: 1, controls: [{ label: "振幅", value: 4 }],
    metrics: [{ label: "最高值", value: 4, unit: "m" }],
  });
  await adjust("[data-plot-input=a]", 7);
  assert.equal(preview().metrics[0].value, 7);
  assert.equal(staged.length, 0);
  await click(".bm-feedback-stage");
  assert.deepEqual(JSON.parse(staged[0]!.split("[UI feedback]\n")[1]!), preview());
  await render(curve, true, "new");
  assert.equal(find("[data-plot-metric=peak]").dataset.plotValue, "2");
});

test("Invalid parameters hide obsolete output, block sharing and allow reset. A zero interval disables playback", async t => {
  const { host, find, render, adjust, click } = mount(t);
  await render({ ...curve, end: "10 / a", y: "0" });
  await click("[data-adaptive-feedback]");
  await adjust("[data-plot-input=a]", 0);
  assert.equal(host.querySelector("[data-plot-path]"), null);
  assert.equal(host.querySelector("[data-plot-metric]"), null);
  assert.ok(find(".bm-feedback-stage").hasAttribute("disabled"));
  assert.match(find(".bm-plot-error").textContent!, /复位/);
  await click("[data-plot-reset]");
  assert.ok(!find(".bm-feedback-stage").hasAttribute("disabled"));
  assert.equal(find("[data-plot-end]").dataset.plotEnd, "5");
  await render({ ...curve, end: "0", x: "-5", y: "0" });
  assert.ok(find("[data-plot-play]").hasAttribute("disabled"));
  assert.ok(find("[data-plot-progress]").hasAttribute("disabled"));
  assert.doesNotMatch(find("[data-plot-path]").getAttribute("d")!, /NaN|Infinity/);
});

test("Labels collapse only matching unit suffixes, and floating-point residue does not create an extra axis interval", async t => {
  const { find, render, adjust } = mount(t);
  const example: AdaptivePlot = {
    ...curve, y: "a * sin(t) - 0.000000000000001",
    inputs: [
      { ...curve.inputs[0]!, label: "振幅 (m)" },
      { name: "p", label: "偏角（度）", min: 0, max: 90, value: 45, unit: "°" },
      { name: "v", label: "速度 (参考)", min: -10, max: 10, value: 0, unit: "m/s" },
    ],
    metrics: [{ name: "low", label: "最小值（m）", expression: "yMin", unit: "m" }],
  };
  assert.ok(AdaptiveBlockSchema.safeParse(example).success);
  await render(example);
  assert.equal(find(".bm-plot-stat dt").textContent, "最小值");
  assert.equal(find(".bm-plot-number").textContent, "0");
  assert.equal(find(".bm-plot-input-name").textContent, "振幅");
  assert.match(find(".bm-equations-keys").textContent!, /偏角 \(°\)/);
  assert.match(find(".bm-equations-keys").textContent!, /速度 \(参考\) \(m\/s\)/);
  assert.equal(find("[data-plot-graph]").dataset.yMin, "0");
  await adjust("[data-plot-progress]", 180);
  assert.equal(find(".bm-plot-readout > span:last-child b").textContent, "0");
  await render({ ...example, y: "-a * sin(t) * 0.000000000000001" });
  assert.ok(Number(find("[data-plot-graph]").dataset.yMin) < 0);
  assert.ok(Number(find(".bm-plot-number").textContent) < 0);
});

function animationClock(t: TestContext) {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  t.mock.method(window, "requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  t.mock.method(window, "cancelAnimationFrame", (key: number) => { frames.delete(key); });
  const tick = (time: number) => act(async () => {
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback(time);
  });
  return { tick, frames };
}

test("Animation only runs on request, pauses, resumes, stops at end and cancels on an attempt change", async t => {
  const { find, render, click } = mount(t);
  const { tick, frames } = animationClock(t);
  await render(curve);
  assert.equal(frames.size, 0);
  await click("[data-plot-play]");
  await tick(500);
  await tick(3000);
  assert.equal(find("[data-plot-time]").dataset.plotTime, "90");
  await click("[data-plot-play]");
  assert.equal(frames.size, 0);
  await click("[data-plot-play]");
  await tick(4000);
  await tick(6500);
  assert.equal(find("[data-plot-time]").dataset.plotTime, "180");
  assert.equal(frames.size, 0);
  await click("[data-plot-play]");
  assert.equal(frames.size, 1);
  await render(curve, true, "new");
  assert.equal(frames.size, 0);
  assert.equal(find("[data-plot-time]").dataset.plotTime, "0");
});

test("Replay discards a running clock and parameter changes on every frame keep advancing time", async t => {
  const { find, render, click, adjust } = mount(t);
  const { tick, frames } = animationClock(t);
  const seconds = () => Number(find("[data-plot-time]").dataset.plotTime);
  const ratio = () => seconds() / Number(find("[data-plot-end]").dataset.plotEnd);
  await render({ ...curve, end: "a", x: "t", y: "t*t",
    metrics: [{ name: "duration", label: "时长", unit: "s", expression: "end" }] });
  await click("[data-plot-play]");
  await tick(100);
  await tick(1100);
  assert.equal(seconds(), 1);
  await click("[data-plot-replay]");
  assert.equal(seconds(), 0);
  await tick(1200);
  assert.equal(seconds(), 0);
  await tick(1300);
  assert.ok(Math.abs(seconds() - 0.1) < 1e-8);
  await act(async () => {
    const speed = find("[data-plot-speed]") as HTMLSelectElement;
    speed.value = "2";
    speed.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await tick(1400);
  assert.ok(Math.abs(seconds() - 0.3) < 1e-8);
  let progress = ratio();
  for (let i = 1; i <= 5; i++) {
    await adjust("[data-plot-input=a]", 2 + i);
    assert.equal(frames.size, 1);
    await tick(1400 + 16 * i);
    assert.ok(ratio() > progress);
    progress = ratio();
  }
  await adjust("[data-plot-input=a]", 0);
  assert.equal(frames.size, 0);
  assert.equal(seconds(), 0);
  assert.ok(find("[data-plot-play]").hasAttribute("disabled"));
});

test("Pin a comparison, edit the numeric value, inspect rates and drag along the curve", async t => {
  const { host, find, render, click, adjust } = mount(t);
  await render({ ...curve, x: "t", y: "a*t", end: "1" });
  await click("[data-plot-compare]");
  await adjust("[data-plot-number=a]", 3.5);
  assert.equal((find("[data-plot-input=a]") as HTMLInputElement).value, "3.5");
  assert.equal(find("[data-plot-delta]").dataset.plotDelta, "1.5");
  assert.ok(find(".bm-plot-initial").getAttribute("d"));
  const graph = find("[data-plot-graph]");
  const { left, right, bottom, top, xMin, xMax, yMin, yMax } = graph.dataset;
  const [, , width, height] = graph.getAttribute("viewBox")!.split(" ").map(Number);
  Object.defineProperty(graph, "getBoundingClientRect", { value: () => ({ width, height, left: 0, top: 0 }) });
  Object.defineProperty(graph, "setPointerCapture", { value: () => undefined });
  const drag = (event: string, n: number) => act(async () => {
    const clientX = Number(left) + (n - Number(xMin)) / (Number(xMax) - Number(xMin)) * (Number(right) - Number(left));
    const clientY = Number(bottom) - (n * 3.5 - Number(yMin)) / (Number(yMax) - Number(yMin)) * (Number(bottom) - Number(top));
    graph.dispatchEvent(new win.PointerEvent(event, { bubbles: true, pointerId: 7, clientX, clientY, button: 0 }) as unknown as Event);
  });
  await drag("pointerdown", 0.25);
  assert.ok(Math.abs(Number(find("[data-plot-time]").dataset.plotTime) - 0.25) < 0.01);
  await drag("pointermove", 0.5);
  assert.ok(Math.abs(Number(find("[data-plot-time]").dataset.plotTime) - 0.5) < 0.01);
  await drag("pointerup", 0.5);
  assert.equal(find("[data-plot-rate=x] b").textContent, "1");
  assert.equal(find("[data-plot-rate=y] b").textContent, "3.5");
  assert.ok(find("[data-plot-tangent]"));
  await click("[data-plot-vectors]");
  assert.equal(host.querySelector("[data-plot-tangent]"), null);
  await click("[data-plot-reset]");
  assert.equal(host.querySelector("[data-plot-delta]"), null);
  assert.equal((find("[data-plot-number=a]") as HTMLInputElement).value, "2");
});
