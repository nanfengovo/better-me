import assert from "node:assert/strict";
import { motionFixtures } from "./program-ui-motion-qa.mjs";
import { auditPath, exercisePlot, projectile } from "./local-linked-visual.mjs";

export const cloudPlotPrompt = motionFixtures.projectile.prompt;

// KaTeX emits two trees. The HTML tree is visible, the clipped MathML tree
// is for assistive software. Never use that second tree for screen geometry.
export async function inspectEquations(element) {
  await document.fonts.ready;
  const visible = node => {
    const box = node.getBoundingClientRect();
    const style = window.getComputedStyle(node);
    return box.width > 1 && box.height > 1 && style.visibility === "visible" && +style.opacity > 0;
  };
  const verticalOffset = (first, second) => {
    const a = first.getBoundingClientRect(), b = second.getBoundingClientRect();
    return Number((b.top + b.height / 2 - a.top - a.height / 2).toFixed(2));
  };
  const formulas = [...element.querySelectorAll(".katex-html")].filter(visible);
  const fractions = [], powers = [];
  for (const formula of formulas) {
    for (const stack of formula.querySelectorAll(".mfrac > .vlist-t > .vlist-r > .vlist")) {
      const [bottom, rule, top] = [...stack.children].map(row => row.lastElementChild);
      if (bottom && top && visible(bottom) && visible(top) && rule?.matches(".frac-line") &&
        rule.getBoundingClientRect().width > 2 && parseFloat(getComputedStyle(rule).borderBottomWidth) > 0 &&
        verticalOffset(top, rule) > 0 && verticalOffset(rule, bottom) > 0)
        fractions.push(verticalOffset(top, bottom));
    }
    for (const scripts of formula.querySelectorAll(".msupsub")) {
      const base = scripts.previousElementSibling;
      if (!base || !visible(base)) continue;
      for (const script of scripts.querySelectorAll(":scope > .vlist-t > .vlist-r > .vlist > span > .katex-sizing"))
        if (visible(script) && script.textContent.trim() === "2") powers.push(verticalOffset(base, script));
    }
  }
  const plain = element.cloneNode(true);
  plain.querySelectorAll(".katex").forEach(node => node.remove());
  const rows = [...element.querySelectorAll("[data-plot-equation]")].map(node => ({
    key: node.dataset.plotEquation,
    visible: [...node.querySelectorAll(".katex-html")].some(visible),
    value: Number(node.querySelector(".bm-equations-value strong")?.textContent),
  }));
  const raw = /\\(?:frac|sqrt|theta|mathrm|left|right|begin|end|cdot)\b|\$\$|\\[()[\]]|(?:^|\s)t\s*\*\s*t\b/u;
  return {
    formulas: formulas.map(node => node.textContent.slice(0, 160)), fractions, powers,
    rows, accessibleTrees: element.querySelectorAll(".katex-mathml math").length,
    leakedSource: raw.test(plain.textContent),
    code: [...element.querySelectorAll("code,pre")].filter(visible).length,
    overflow: element.scrollWidth - element.clientWidth,
  };
}

// Read browser frame timestamps and the actual SVG position. Never patch
// the animation clock, app state, geometry, graphics API or frame callback.
export function collectFrames(element, intervalMs) {
  const plot = element.querySelector("svg[data-plot-graph]");
  const cursor = element.querySelector("[data-plot-cursor]");
  const time = element.querySelector("[data-plot-time]");
  const axes = Object.fromEntries(["left", "right", "top", "bottom", "xMin", "xMax", "yMin", "yMax"]
    .map(key => [key, Number(plot.dataset[key])]));
  return new Promise((resolve, reject) => {
    const frames = [];
    const timeout = setTimeout(() => reject(Error("Timed out observing animation")), intervalMs + 3500);
    const observe = ms => {
      frames.push({ ms, x: Number(cursor.getAttribute("cx")), y: Number(cursor.getAttribute("cy")),
        t: Number(time.getAttribute("data-plot-time")) });
      if (ms - frames[0].ms < intervalMs) requestAnimationFrame(observe);
      else {
        clearTimeout(timeout);
        resolve({ axes, frames, visibility: document.visibilityState });
      }
    };
    requestAnimationFrame(observe);
  });
}

export function summarizeFrames({ frames, axes }) {
  const { xMin, xMax, yMin, yMax, left, right, top, bottom } = axes;
  const moving = frames.filter((f, i) => !i || f.x !== frames[i - 1].x || f.y !== frames[i - 1].y);
  const gaps = moving.slice(1).map((f, i) => f.ms - moving[i].ms).sort((a, b) => a - b);
  const p = q => gaps[Math.ceil(q * gaps.length) - 1] ?? null;
  const elapsedMs = frames.at(-1).ms - frames[0].ms;
  const expected = projectile(20, 45);
  const maxResidual = Math.max(...moving.map(f => {
    const x = xMin + (f.x - left) * (xMax - xMin) / (right - left);
    const y = yMin + (bottom - f.y) * (yMax - yMin) / (bottom - top);
    return Math.abs(y - expected.yAt(x));
  }));
  return {
    elapsedMs, observations: frames.length, changes: gaps.length, p50Ms: p(0.5), p95Ms: p(0.95),
    maxMs: p(1), gapsOver50Ms: gaps.filter(gap => gap > 50).length,
    updatesPerSecond: gaps.length * 1000 / elapsedMs, maxResidual,
    speed: (frames.at(-1).t - frames[0].t) * 1000 / elapsedMs,
    movingForward: moving.every((f, i) => !i || f.x > moving[i - 1].x && f.t >= moving[i - 1].t),
  };
}

function check(row, name, pass, detail) {
  row.checks.push({ name, pass: !!pass, detail });
}

async function checkMotion({ plot, row, snapshot }) {
  const speed = plot.locator("[data-plot-speed]");
  const play = plot.locator("[data-plot-play]");
  const reset = plot.locator("[data-plot-reset]");
  await reset.click();
  await plot.locator("[data-plot-graph]").scrollIntoViewIfNeeded();
  const speedControl = await speed.isVisible();
  check(row, "playback speed control", speedControl);
  row.motion = [];
  for (const rate of speedControl ? [1, 0.5] : [1]) {
    await reset.click();
    if (speedControl) await speed.selectOption(String(rate));
    await play.click();
    const trace = await plot.evaluate(collectFrames, rate === 1 ? 1400 : 900);
    await play.click();
    const summary = summarizeFrames(trace);
    row.motion.push({ rate, summary, ...trace });
    console.log("Motion", rate, summary);
    check(row, rate + "x motion advances along the expected curve in real time",
      Math.abs(summary.speed - rate) < 0.08 && summary.movingForward && summary.maxResidual < 0.02, summary);
    // Acceptance target for the local QA display. Keep the raw samples
    // alongside these thresholds so the user can inspect occasional stalls.
    check(row, rate + "x motion has regular updates", summary.updatesPerSecond >= 40 &&
      summary.p95Ms > 0 && summary.p95Ms <= 35 && summary.maxMs <= 100, summary);
  }
  if (speedControl) {
    const ratio = row.motion[1].summary.speed / row.motion[0].summary.speed;
    check(row, "half-speed changes real playback rate", Math.abs(ratio - 0.5) < 0.1, ratio);
    await speed.selectOption("1");
  }
  const vectors = plot.locator("[data-plot-vectors]");
  if (await vectors.isVisible()) {
    const before = await vectors.getAttribute("aria-pressed");
    await vectors.click();
    const after = await vectors.getAttribute("aria-pressed");
    if (after !== "true") await vectors.click();
    check(row, "vector toggle", before !== after && await vectors.getAttribute("aria-pressed") === "true");
    await snapshot("vectors");
  }
}

async function exercisePointer({ page, plot, row, snapshot }) {
  await plot.locator("[data-plot-reset]").click();
  const graph = plot.locator("[data-plot-graph]");
  await graph.scrollIntoViewIfNeeded();
  const initial = projectile(20, 45);
  const targets = [0.25, 0.5, 0.75].map(f => ({ x: initial.range * f, y: initial.yAt(initial.range * f) }));
  const coords = await graph.evaluate((node, points) => {
    const a = node.dataset;
    return points.map(p => {
      const u = +a.left + (p.x - a.xMin) * (a.right - a.left) / (a.xMax - a.xMin);
      const v = +a.bottom - (p.y - a.yMin) * (a.bottom - a.top) / (a.yMax - a.yMin);
      const { x, y } = new DOMPoint(u, v).matrixTransform(node.getScreenCTM());
      return { x, y };
    });
  }, targets);
  row.drag = [];
  await page.mouse.move(coords[0].x, coords[0].y);
  await page.mouse.down();
  try {
    for (const [i, p] of coords.entries()) {
      if (i) await page.mouse.move(p.x, p.y, { steps: 8 });
      const state = await plot.evaluate(node => ({
        t: Number(node.querySelector("[data-plot-time]").dataset.plotTime),
        dx: Number(node.querySelector("[data-plot-dx]").dataset.plotDx),
        dy: Number(node.querySelector("[data-plot-dy]").dataset.plotDy),
        dragging: node.querySelector("[data-plot-graph]").dataset.dragging,
      }));
      row.drag.push(state);
      check(row, "drag to " + (i + 1) * 25 + "% with velocity components",
        state.dragging === "true" && Math.abs(state.t - initial.duration * (i + 1) / 4) < 0.025 &&
        Math.abs(state.dx - 10 * Math.SQRT2) < 0.01 && Math.abs(state.dy - 10 * Math.SQRT2 + 9.8 * state.t) < 0.01,
        state);
    }
    await snapshot("drag");
  } finally { await page.mouse.up(); }
}

async function exerciseComparison({ plot, row, snapshot }) {
  await plot.locator("[data-plot-reset]").click();
  await plot.locator("[data-plot-compare]").click();
  const [initial, changed] = row.plotStates;
  const angle = initial.controls.findIndex(s => s.value === 45);
  const entry = plot.locator("[data-plot-number]").nth(angle);
  await entry.fill("30");
  await entry.press("Tab");
  const trial = row.comparison = await plot.evaluate(node => ({
    d: node.querySelector("path.bm-plot-initial")?.getAttribute("d"),
    deltas: [...node.querySelectorAll("[data-plot-delta]")].map(n => Number(n.dataset.plotDelta)),
    values: [...node.querySelectorAll(".bm-equations-value strong")].map(n => Number(n.textContent)),
  }));
  check(row, "pinned baseline and measured deltas follow exact input", trial.d && trial.deltas.length === 3 &&
    auditPath({ axes: changed.axes, d: trial.d }, projectile(20, 45)).correct &&
    trial.deltas.every((d, i) => Math.abs(d - changed.metrics[i].value + initial.metrics[i].value) < 0.001));
  check(row, "substituted equation values follow angle change", trial.values.length === 3 &&
    trial.values.every((v, i) => Math.abs(v - changed.metrics[i].value) < 0.01));
  await plot.locator("[data-plot-reset]").scrollIntoViewIfNeeded();
  await snapshot("compare");
}

export async function verifyPlotUI({ page, row, answer, snapshot }) {
  const plot = answer.locator('[data-adaptive-status="committed"][data-adaptive-type="plot"]').first();
  const step = async (name, run) => {
    try { await run(); }
    catch (e) {
      check(row, name, false, String(e.message).split("\n")[0].slice(0, 200));
      await snapshot(name + "-failure").catch(() => {});
    }
  };
  await plot.waitFor();
  await step("physics", () => exercisePlot({ answer, row, snapshot, check }));
  await step("equations", async () => {
    const details = plot.locator("[data-plot-principle]");
    if (!await details.evaluate(node => node.open)) await details.locator("summary").click();
    await details.scrollIntoViewIfNeeded();
    const math = row.math = await details.evaluate(inspectEquations);
    check(row, "visible KaTeX math with stacked fractions and raised powers",
      math.formulas.length && math.fractions.some(dy => dy > 1) && math.powers.some(dy => dy < -1), math);
    check(row, "both axes and all three metrics typeset", math.rows.length === 5 && math.rows.every(r => r.visible), math.rows);
    check(row, "no unformatted math or overflowing container", !math.leakedSource && !math.code && math.overflow <= 1, math);
    await snapshot("equations");
  });
  await step("animation", () => checkMotion({ plot, row, snapshot }));
  await step("drag", () => exercisePointer({ page, plot, row, snapshot }));
  await step("compare", () => exerciseComparison({ plot, row, snapshot }));
}

export async function verifyCloudPlot({ page, row, report, snapshot }) {
  row.checks = [];
  const answer = page.locator(".agent-companion-chat-thread article.is-assistant").last();
  check(row, "real cloud delivery", row.binding === "antigravity:gemini-4-neon-medium" &&
    row.request.uiMode === "auto" && !row.request.contextKeys.length && row.types.includes("plot"));
  check(row, "no raw document or tags", !row.rendered.raw);
  check(row, "plot layout observed", row.rendered.phases.some(p => p.phase === "plot/layout"));
  check(row, "plot committed", row.rendered.phases.some(p => p.phase === "plot/committed"));
  await verifyPlotUI({ page, row, answer, snapshot });
  check(row, "no extra submissions or tool actions", !row.actions?.length && !report.nonLocal.length &&
    row.operations.join(",") === "create,start" && !report.blocks.length);
  const failures = row.checks.filter(c => !c.pass);
  console.log("Cloud checks", row.checks.length, "failures", failures.map(c => c.name));
  assert.equal(failures.length, 0, "Cloud visual verification failed");
}
