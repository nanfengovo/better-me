import assert from "node:assert/strict";
import { until } from "./agent-os-p0-runtime.mjs";

// Observe only the rendered isolated assistant messages. A failed live
// document can disappear before the final task receipt is returned.
export async function watchMessages(page) {
  await page.evaluate(() => {
    const thread = document.querySelector('[data-testid="agent-companion-chat-thread"]');
    if (!thread) throw Error("Missing conversation thread");
    const start = performance.now();
    const evidence = { phases: [], raw: null, maxPreviewChars: 0 };
    const seen = new Set();
    function visit() {
      const ms = Math.round(performance.now() - start);
      const record = phase => {
        if (seen.has(phase)) return;
        seen.add(phase);
        evidence.phases.push({ phase, ms });
      };
      for (const block of thread.querySelectorAll("[data-adaptive-type][data-adaptive-status]")) {
        if (block.getClientRects().length) record(block.dataset.adaptiveType + "/" + block.dataset.adaptiveStatus);
      }
      for (const reply of thread.querySelectorAll(".is-assistant")) {
        if (!reply.getClientRects().length) continue;
        const visible = reply.innerText;
        const preview = reply.matches('[data-testid="agent-companion-live-stream"]');
        if (preview) {
          record("live");
          evidence.maxPreviewChars = Math.max(evidence.maxPreviewChars, visible.length);
        }
        const raw = /\{\s*"(?:kind|type|content|blocks|documentOrder|adaptive|source|runtime|code|title|version|inputs|initialStateJson|label|metrics|function_call)"\s*:|<\/?(?:html|!doctype|svg|path|script|stack|label|slider|input|motion|canvas|button|div|jsx|return|text|ui|bm[-:]ui|component|function|code)(?:\s|>|\/)|(?:\x60{3}|~~~)(?:bm-ui|json|jsx|html)|<\|(?:channel|start|end|tool)/iu.exec(visible);
        if (raw && !evidence.raw) evidence.raw = { ms, preview, snippet: visible.slice(Math.max(0, raw.index - 30), raw.index + 160) };
      }
    }
    const observer = new MutationObserver(visit);
    observer.observe(thread, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["data-adaptive-status", "data-adaptive-type", "data-testid"] });
    window.__linkedQa = { evidence, observer, visit };
  });
}

export async function getMessages(page, finish = false) {
  return page.evaluate(done => {
    const { observer, evidence, visit } = window.__linkedQa;
    visit();
    if (done) observer.disconnect();
    return evidence;
  }, finish);
}

// Independent physical oracle. Never evaluate formulas or import data from
// the model to generate the expected curve, units or dependent values.
export function projectile(speed, angle) {
  const theta = angle * Math.PI / 180;
  const horizontal = speed * Math.cos(theta);
  const vertical = speed * Math.sin(theta);
  return {
    duration: 2 * vertical / 9.8,
    height: vertical ** 2 / (2 * 9.8),
    range: 2 * horizontal * vertical / 9.8,
    yAt: x => x * Math.tan(theta) - 9.8 * x * x / (2 * horizontal * horizontal),
  };
}

export function auditPath(frame, expected) {
  const { left, right, top, bottom, xMin, xMax, yMin, yMax } = frame.axes;
  assert(right > left && bottom > top && xMax > xMin && yMax > yMin);
  assert.match(frame.d, /^\s*M[\d.eE+\- ,\sL]+$/u);
  const coords = frame.d.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/giu)?.map(Number) ?? [];
  assert(coords.length >= 24 && coords.length % 2 === 0);
  const unitX = (xMax - xMin) / (right - left);
  const unitY = (yMax - yMin) / (bottom - top);
  const points = [];
  for (let i = 0; i < coords.length; i += 2) {
    const x = xMin + (coords[i] - left) * unitX;
    const y = yMin + (bottom - coords[i + 1]) * unitY;
    points.push({ x, y, residual: Math.abs(y - expected.yAt(x)) });
  }
  const peak = points.reduce((a, b) => a.y > b.y ? a : b);
  const first = points[0], last = points.at(-1);
  const maxResidual = Math.max(...points.map(p => p.residual));
  const forward = points.every((p,i) => !i || p.x >= points[i-1].x);
  const distance = Math.max(0.02, expected.range * 0.001);
  const altitude = Math.max(0.02, expected.height * 0.005);
  const correct = forward && Math.abs(first.x) <= distance && Math.abs(first.y) <= altitude &&
    Math.abs(last.x - expected.range) <= distance && Math.abs(last.y) <= altitude &&
    maxResidual <= altitude && Math.abs(peak.y - expected.height) <= altitude &&
    Math.abs(peak.x - expected.range / 2) <= expected.range / (points.length - 1);
  return { samples: points.length, first, peak, last, maxResidual, forward, correct };
}

function observeFrame(element) {
  const graph = element.querySelector("svg[data-plot-graph]");
  const attributes = ["xMin", "xMax", "yMin", "yMax", "left", "right", "top", "bottom"];
  const axes = Object.fromEntries(attributes.map(key => [key, Number(graph.dataset[key])]));
  const path = graph.querySelector("path[data-plot-path]");
  const rect = path.getBoundingClientRect();
  const m = path.getScreenCTM();
  const pixelsPerUnit = {
    x: Math.hypot(m.a, m.b) * (axes.right - axes.left) / (axes.xMax - axes.xMin),
    y: Math.hypot(m.c, m.d) * (axes.bottom - axes.top) / (axes.yMax - axes.yMin),
  };
  return {
    axes, pixelsPerUnit, d: path.getAttribute("d"), rendered: rect.width > 0 && rect.height > 0,
    ticks: [...graph.querySelectorAll("text[data-plot-axis]")].map(t => ({ axis: t.dataset.plotAxis,
      value: Number(t.dataset.plotValue), text: t.textContent })),
    controls: [...element.querySelectorAll('input[type="range"][data-plot-input]')].map(s => ({
      name: s.dataset.plotInput, label: s.getAttribute("aria-label"), min: Number(s.min), max: Number(s.max),
      step: s.step, value: Number(s.value), disabled: s.disabled,
    })),
    metrics: [...element.querySelectorAll("[data-plot-metric]")].map(m => {
      const dt = m.querySelector("dt"), number = m.querySelector(".bm-plot-number"), unit = m.querySelector(".bm-plot-unit");
      return {
        name: m.dataset.plotMetric, value: Number(m.dataset.plotValue), text: m.innerText,
        label: dt?.innerText.trim(), unit: unit?.innerText.trim(), displayed: Number(number?.innerText),
        visible: [dt, number, unit].every(n => n?.getClientRects().length && getComputedStyle(n).visibility === "visible"),
      };
    }),
    principle: element.querySelector("[data-plot-principle]")?.innerText,
  };
}

export async function exercisePlot({ answer, row, snapshot, check }) {
  const plot = answer.locator('[data-adaptive-status="committed"][data-adaptive-type="plot"]').first();
  const graph = plot.locator("svg[data-plot-graph]");
  await graph.waitFor({ timeout: 9000 });
  const block = row.assistant.adaptive.find(b => b.type === "plot");
  const sliders = plot.locator("input[type=range][data-plot-input]");
  const first = await plot.evaluate(observeFrame);
  const speedIndex = first.controls.findIndex(s => s.value === 20);
  const angleIndex = first.controls.findIndex(s => s.value === 45);
  assert(first.controls.length >= 2 && speedIndex >= 0 && angleIndex >= 0, "Missing 20 m/s and 45° initial values");
  check(row, "linked initial controls", first.controls.length === 2 &&
    first.controls.every(s => !s.disabled && s.label && s.min < s.value && s.max > s.value));
  const speedSlider = sliders.nth(speedIndex), angleSlider = sliders.nth(angleIndex);
  const equal = plot.locator("[data-plot-scale=equal]");
  const fit = plot.locator("[data-plot-scale=fit]");
  const scaleChoice = await equal.isVisible() && await fit.isVisible();
  check(row, "both axis scales available", scaleChoice);
  const sameScale = ({ x, y }) => Math.abs(x / y - 1) < 0.002;
  const states = row.plotStates = [];
  const revealChart = () => plot.evaluate(element =>
    element.querySelector("[data-plot-reset]").closest("section").scrollIntoView({ block: "start", behavior: "instant" }));
  async function capture(name, speed, angle) {
    const frame = await plot.evaluate(observeFrame);
    const expected = projectile(speed, angle);
    frame.name = name;
    frame.expected = { speed, angle, duration: expected.duration, height: expected.height, range: expected.range };
    states.push(frame);
    check(row, name + " control state", frame.controls[speedIndex].value === speed && frame.controls[angleIndex].value === angle);
    const keys = {
      duration: { label: "飞行时间", units: ["s", "秒"], expressions: ["end"] },
      height: { label: "最大高度", units: ["m", "米"], expressions: ["yMax"] },
      range: { label: "水平射程", units: ["m", "米"], expressions: ["xEnd", "xMax"] },
    };
    for (const [key, { label, units, expressions }] of Object.entries(keys)) {
      const metric = block.metrics.find(m => expressions.includes(m.expression));
      const item = frame.metrics.find(m => m.label === label);
      const value = expected[key];
      check(row, name + " " + key, frame.metrics.length === 3 && item?.visible && units.includes(item.unit) &&
        item.name === metric?.name && Math.abs(item.value - value) <= Math.max(0.005, value * 0.0001) &&
        Math.abs(item.displayed - value) <= 0.01,
        { expected: value, observed: item?.value, displayed: item?.displayed, label, unit: item?.unit, name: metric?.name });
    }
    frame.trajectory = auditPath(frame, expected);
    check(row, name + " physical trajectory", frame.rendered && frame.trajectory.correct, frame.trajectory);
    if (scaleChoice) check(row, name + " equal physical scale", sameScale(frame.pixelsPerUnit) &&
      await equal.getAttribute("aria-pressed") === "true", frame.pixelsPerUnit);
    await revealChart();
    await snapshot(name);
  }
  await capture("initial", 20, 45);
  await angleSlider.fill("30");
  await capture("angle-30", 20, 30);
  const speed = first.controls[speedIndex];
  const alternate = speed.max >= 25 ? 25 : speed.min <= 15 ? 15 : speed.max;
  await speedSlider.fill(String(alternate));
  await capture("adjust-speed", alternate, 30);
  check(row, "both inputs change the SVG path", states[0].d !== states[1].d && states[1].d !== states[2].d);
  await plot.locator("[data-plot-reset]").click();
  await capture("reset", 20, 45);
  if (scaleChoice) {
    await fit.click();
    const frame = row.fit = await plot.evaluate(observeFrame);
    frame.trajectory = auditPath(frame, projectile(20, 45));
    check(row, "scale switch preserves physical trajectory", await fit.getAttribute("aria-pressed") === "true" &&
      await equal.getAttribute("aria-pressed") === "false" && frame.rendered && frame.trajectory.correct, frame.pixelsPerUnit);
    await revealChart();
    await snapshot("fit");
    await equal.click();
    const restored = await plot.evaluate(observeFrame);
    check(row, "equal scale restored", await equal.getAttribute("aria-pressed") === "true" &&
      sameScale(restored.pixelsPerUnit) && restored.d === states.at(-1).d, restored.pixelsPerUnit);
  }
  const play = plot.locator("[data-plot-play]");
  const progress = plot.locator("[data-plot-progress]");
  const time = plot.locator("[data-plot-time]");
  const elapsed = async () => Number(await time.getAttribute("data-plot-time"));
  const visibility = await plot.evaluate(() => document.visibilityState);
  await play.click();
  const advanced = await until(async () => await elapsed() > 0.08, "playback starts", 4000).catch(() => false);
  await play.click();
  const paused = await elapsed();
  const initial = projectile(20, 45);
  await snapshot("paused");
  check(row, "manual playback and pause", advanced && paused > 0 && paused < initial.duration && await elapsed() === paused,
    { advanced, paused, visibility });
  await progress.fill(String(Number((initial.duration / 2).toFixed(4))));
  const cursor = plot.locator("[data-plot-cursor]");
  const axes = states.at(-1).axes;
  const x = Number(await cursor.getAttribute("cx"));
  const y = Number(await cursor.getAttribute("cy"));
  row.playback = {
    paused, visibility, time: await elapsed(),
    x: axes.xMin + (x - axes.left) / (axes.right - axes.left) * (axes.xMax - axes.xMin),
    y: axes.yMin + (axes.bottom - y) / (axes.bottom - axes.top) * (axes.yMax - axes.yMin),
  };
  check(row, "manual seek reaches physical apex", Math.abs(row.playback.time - initial.duration / 2) < 0.01 &&
    Math.abs(row.playback.x - initial.range / 2) < 0.05 && Math.abs(row.playback.y - initial.height) < 0.05, row.playback);
  await revealChart();
  await snapshot("apex");
  const principle = plot.locator("[data-plot-principle]");
  await principle.scrollIntoViewIfNeeded();
  const text = (await principle.innerText()).trim();
  const toggle = principle.locator("summary");
  await toggle.click();
  const closed = !await principle.locator("p").isVisible();
  await toggle.click();
  check(row, "principle can be collapsed and reopened", closed && await principle.locator("p").isVisible() && text.includes(block.principle));
  await snapshot("principle");
}
