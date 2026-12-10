import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { StatusItem, UsageSnapshot } from "../src/services/system-status-client";

const dom = new Window({ url: "http://island-redesign-test.invalid" });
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
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

let serviceItems: StatusItem[] = [
  { id: "host", label: "Agent 服务", health: "ok", badge: "在线", detail: "在线" },
  { id: "runtime:codex", label: "Codex", health: "ok", standby: true, badge: "待调用", detail: "可用", inspector: { kind: "runtime", runtimeId: "codex" } },
];
let usage: UsageSnapshot = {
  day: "2026-12-04",
  since: "2026-12-04T00:00:00Z",
  models: [],
  active: [],
};

Object.defineProperty(globalThis, "__islandRedesignStatus", {
  configurable: true,
  value: () => ({
    groups: [{ id: "engines", label: "引擎", items: serviceItems }],
    issues: [],
    overall: "ok",
    loading: false,
    usage,
    usageState: "ready",
    pricing: usage.pricing,
    refreshingPricing: false,
    refreshPricing: async () => {},
    costSummary: summarizeUsageCost(usage.models, usage.telemetry, usage.pricing),
    totals: {
      input: usage.models.reduce((sum, m) => sum + m.inputTokens, 0),
      output: usage.models.reduce((sum, m) => sum + m.outputTokens, 0),
      calls: usage.models.reduce((sum, m) => sum + m.calls, 0),
    },
    retry: async () => {},
    refreshing: false,
  }),
});

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (url.endsWith("/src/lib/use-system-status.ts")) {
      return { format: "module", source: "export const useSystemStatus = () => globalThis.__islandRedesignStatus();", shortCircuit: true };
    }
    return next(url, context);
  },
});

const { createRoot } = await import("react-dom/client");
const { DynamicIsland } = await import("../src/components/desktop/DynamicIsland");
const {
  buildCostSparkline,
  buildProviderScopes,
  buildTokenHeatmap,
  computeOverviewBentoMetrics,
  computeQuotaSummary,
  computeTokenRollups,
  formatFaustCopies,
  providerIconId,
} = await import("../src/components/desktop/dynamic-island-analytics");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { formatTokens } = await import("../src/services/system-status-client");
const { summarizeUsageCost } = await import("@better-me/core");

const { h, act } = { h: React.createElement, act: React.act };
let root: ReturnType<typeof createRoot> | undefined;
async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
  });
}
async function mount(element: React.ReactNode) {
  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() => root!.render(element));
  return host;
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  usage = { day: "2026-12-04", since: "2026-12-04T00:00:00Z", models: [], active: [] };
});
after(async () => {
  hooks.deregister();
  await dom.happyDOM.abort();
});

test("analytics helpers compute provider scopes, rollups, budget quota, sparkline, and 3-mode heatmap without double counting", () => {
  assert.equal(formatTokens(2_600_000_000), "2.6B");
  assert.equal(formatTokens(16_900_000), "17M");
  assert.equal(formatTokens(18_000), "18k");

  const models = [
    { label: "codex-mini", kind: "native" as const, calls: 3, failures: 0, metered: true, inputTokens: 100_000, outputTokens: 20_000, lastAt: "2026-12-04T01:00:00Z" },
    { label: "opencode", kind: "native" as const, calls: 1, failures: 0, metered: false, inputTokens: 0, outputTokens: 0, lastAt: "2026-12-04T01:30:00Z" },
    { label: "deepseek-chat", kind: "model" as const, calls: 2, failures: 0, metered: true, inputTokens: 40_000, outputTokens: 10_000, lastAt: "2026-12-04T02:00:00Z" },
  ];
  const scopes = buildProviderScopes(models, serviceItems);
  assert.deepEqual(
    scopes.map((s) => s.id),
    ["all", "codex", "opencode", "deepseek"],
  );

  const history = [
    { day: "2026-10-01", calls: 4, failures: 0, inputTokens: 1_000_000, outputTokens: 500_000, estimatedCostUsd: 2.5 },
    { day: "2026-12-02", calls: 6, failures: 0, inputTokens: 300_000, outputTokens: 100_000, estimatedCostUsd: 1.2 },
    { day: "2026-12-04", calls: 5, failures: 0, inputTokens: 140_000, outputTokens: 30_000, estimatedCostUsd: 0.45 },
  ];
  const rollups = computeTokenRollups(models, history, "2026-12-04", 0.5);
  assert.equal(rollups.todayTokens, 170_000);
  assert.equal(rollups.last30dTokens, 570_000);
  assert.equal(rollups.cumulativeTokens, 2_070_000);
  assert.ok(Math.abs((rollups.last30dCostUsd ?? 0) - 1.7) < 1e-6);

  const budgeted = computeQuotaSummary(
    { day: "2026-12-04", maxCallsPerDay: 100, admittedCalls: 3, remainingCalls: 97, revision: 2 },
    3,
    new Date("2026-12-04T12:00:00Z"),
    "zh",
  );
  assert.equal(budgeted.mode, "budgeted");
  assert.equal(budgeted.remainingPct, 97);
  assert.equal(budgeted.usedLabel, "已使用 3%");

  assert.equal(providerIconId("codex-mini"), "codex");
  assert.equal(providerIconId("gemini-2.5-pro"), "gemini-cli");
  assert.equal(providerIconId("opencode"), "opencode");
  assert.equal(providerIconId("mystery-model"), "betterme");

  const unlimited = computeQuotaSummary(undefined, 5, new Date("2026-12-04T12:00:00Z"), "en");
  assert.equal(unlimited.mode, "unlimited");
  assert.equal(unlimited.remainingPct, 100);
  assert.equal(unlimited.usedCalls, 5);
  assert.equal(unlimited.usedLabel, "5 observed today");
  assert.match(unlimited.resetLabel, /Unlimited/);

  const observedZh = computeQuotaSummary(undefined, 5, new Date("2026-12-04T12:00:00Z"), "zh");
  assert.equal(observedZh.usedLabel, "今日观测 5 次");
  assert.equal(observedZh.remainingPct, 100);

  const uncappedAdmission = computeQuotaSummary(
    { day: "2026-12-04", maxCallsPerDay: null, admittedCalls: 7, remainingCalls: null, revision: 1 },
    2,
    new Date("2026-12-04T12:00:00Z"),
    "zh",
  );
  assert.equal(uncappedAdmission.mode, "unlimited");
  assert.equal(uncappedAdmission.remainingPct, 100);
  assert.equal(uncappedAdmission.usedCalls, 7);
  assert.equal(uncappedAdmission.usedLabel, "今日已用 7 次");

  const spark = buildCostSparkline(history, "2026-12-04", 0.5, 170_000, 18);
  assert.equal(spark.length, 18);
  assert.equal(spark.at(-1)?.isToday, true);
  assert.equal(spark.at(-1)?.active, true);

  const daily = buildTokenHeatmap(history, "2026-12-04", 170_000, 5, "daily", "zh", 22);
  assert.equal(daily.columns.length, 22);
  assert.equal(daily.columns[0]?.length, 7);
  assert.equal(daily.activeDays, 3);
  assert.ok(daily.monthTicks.some((tick) => tick.label === "12月"), "emits current month tick when the 1st lands mid-week");
  const cumulative = buildTokenHeatmap(history, "2026-12-04", 170_000, 5, "cumulative", "zh", 22);
  assert.ok(cumulative.maxValue >= 570_000);
});

test("DynamicIsland supports Obsidian Bento quota, provider filtering, heatmap mode switching, pin lock, and collapse button", async () => {
  usage = {
    day: "2026-12-04",
    since: "2026-12-04T00:00:00Z",
    budget: { day: "2026-12-04", maxCallsPerDay: 100, admittedCalls: 3, remainingCalls: 97, revision: 2 },
    models: [
      { label: "codex-mini", kind: "native", calls: 2, failures: 0, metered: true, inputTokens: 10_000, outputTokens: 2_000, lastAt: "2026-12-04T03:00:00Z" },
      { label: "deepseek-chat", kind: "model", calls: 1, failures: 0, metered: true, inputTokens: 4_000, outputTokens: 2_000, lastAt: "2026-12-04T04:00:00Z" },
    ],
    active: [],
    history: [
      { day: "2026-11-28", calls: 3, failures: 0, inputTokens: 800_000, outputTokens: 200_000, estimatedCostUsd: 1.5 },
    ],
  };

  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland)));
  const pill = host.querySelector<HTMLButtonElement>(".os-island-pill")!;
  await flush(() => pill.click());

  assert.equal(host.querySelector(".os-island")?.getAttribute("data-state"), "expanded");
  assert.equal(host.querySelector(".os-island-quota-left strong")?.textContent, "97%");
  assert.equal(host.querySelector(".os-island-quota-used")?.textContent, "已使用 3%");
  assert.equal(host.querySelectorAll(".os-island-spark-bar").length, 18);

  // Filter to Codex provider pill
  const providerPills = [...host.querySelectorAll<HTMLButtonElement>(".os-island-provider-pill")];
  const codexPill = providerPills.find((btn) => btn.textContent?.includes("Codex"))!;
  await flush(() => codexPill.click());
  assert.equal(codexPill.getAttribute("aria-selected"), "true");
  assert.equal(host.querySelector(".os-island-meter-total strong")?.textContent, "12k");
  assert.equal(host.querySelectorAll(".os-island-model").length, 1);

  // Switch heatmap dimension
  const segTabs = [...host.querySelectorAll<HTMLButtonElement>(".os-island-seg-tab")];
  assert.equal(segTabs.length, 3);
  await flush(() => segTabs[1]!.click());
  assert.equal(segTabs[1]!.getAttribute("aria-selected"), "true");

  // Toggle between usage view and services view
  const panelInner = host.querySelector(".os-island-panel-inner")!;
  assert.equal(panelInner.getAttribute("data-view"), "usage");
  const switchBtn = host.querySelector<HTMLButtonElement>(".os-island-back-btn")!;
  await flush(() => switchBtn.click());
  assert.equal(panelInner.getAttribute("data-view"), "services");
  await flush(() => switchBtn.click());
  assert.equal(panelInner.getAttribute("data-view"), "usage");

  // Collapse empty breakdown ribbon by default, expand when clicking a breakdown view tab
  usage = { day: "2026-12-04", since: "2026-12-04T00:00:00Z", models: [], active: [] };
  const islandEl = () => h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland));
  await flush(() => root!.render(islandEl()));
  assert.equal(host.querySelector(".os-island-usage-card")?.getAttribute("data-collapsed"), "true");
  const recentTab = host.querySelector<HTMLButtonElement>('button[id$="-tab-recent"]')!;
  await flush(() => recentTab.click());
  assert.equal(host.querySelector(".os-island-usage-card")?.getAttribute("data-collapsed"), null);

  // Pin panel and dispatch outside pointerdown: remains open
  const pinBtn = host.querySelector<HTMLButtonElement>('button[aria-label="固定面板"]')!;
  await flush(() => pinBtn.click());
  assert.equal(pinBtn.getAttribute("aria-pressed"), "true");
  await flush(() => dom.document.body.dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true })));
  assert.equal(host.querySelector(".os-island")?.getAttribute("data-state"), "expanded");

  // Collapse button closes even while pinned
  const collapseBtn = host.querySelector<HTMLButtonElement>('button[aria-label="收起灵动岛"]')!;
  await flush(() => collapseBtn.click());
  assert.equal(host.querySelector(".os-island")?.getAttribute("data-state"), "idle");
});

test("provider filter adapts rollups, cost estimate, sparkline, heatmap, recent calls, and 7-day history without mixing other engines", async () => {
  serviceItems = [
    { id: "host", label: "Agent 服务", health: "ok", badge: "在线", detail: "在线" },
    { id: "runtime:codex", label: "Codex", health: "ok", standby: true, badge: "待调用", detail: "可用", inspector: { kind: "runtime", runtimeId: "codex" } },
    { id: "runtime:claude-code", label: "Claude Code", health: "ok", standby: true, badge: "待调用", detail: "可用", inspector: { kind: "runtime", runtimeId: "claude-code" } },
  ];
  usage = {
    day: "2026-12-04",
    since: "2026-12-04T00:00:00Z",
    models: [
      { label: "codex-mini", kind: "native", calls: 2, failures: 0, metered: true, inputTokens: 10_000, outputTokens: 2_000, lastAt: "2026-12-04T03:00:00Z" },
      { label: "deepseek-chat", kind: "model", calls: 1, failures: 0, metered: true, inputTokens: 40_000, outputTokens: 10_000, lastAt: "2026-12-04T04:00:00Z" },
    ],
    active: [],
    recentCalls: [
      { at: "2026-12-04T04:05:00Z", label: "deepseek-chat", kind: "model", ok: true, durationMs: 900, inputTokens: 40_000, outputTokens: 10_000 },
    ],
    history: [
      // Legacy unsplit day (must NOT contaminate single-provider rollups or charts)
      { day: "2026-11-28", calls: 3, failures: 0, inputTokens: 800_000, outputTokens: 200_000, estimatedCostUsd: 1.5 },
      // Per-provider attributed day (MUST appear when filtering to Codex, and be excluded for DeepSeek)
      {
        day: "2026-12-02",
        calls: 4,
        failures: 0,
        inputTokens: 150_000,
        outputTokens: 50_000,
        estimatedCostUsd: 0.42,
        providers: {
          codex: { calls: 2, failures: 0, inputTokens: 80_000, outputTokens: 20_000, estimatedCostUsd: 0.25 },
          deepseek: { calls: 2, failures: 0, inputTokens: 70_000, outputTokens: 30_000, estimatedCostUsd: 0.17 },
        },
      },
    ],
  };

  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland)));
  const pill = host.querySelector<HTMLButtonElement>(".os-island-pill")!;
  await flush(() => pill.click());

  const recentTab = () => host.querySelector<HTMLButtonElement>('button[id$="-tab-recent"]')!;
  assert.equal(recentTab().querySelector("small")?.textContent, "1");
  assert.equal(host.querySelectorAll(".os-island-scope-badge").length, 0);
  const allCostHero = host.querySelector(".os-island-cost-hero")?.textContent ?? "";
  assert.match(allCostHero, /^\$/);
  await flush(() => recentTab().click());
  assert.equal(host.querySelector(".os-island-recent-name")?.textContent, "deepseek-chat");

  // 1. Switch to Codex: rollups, cost, sparkline, heatmap, and 7-day history adapt strictly to Codex
  const codexPill = [...host.querySelectorAll<HTMLButtonElement>(".os-island-provider-pill")].find((btn) => btn.textContent?.includes("Codex"))!;
  await flush(() => codexPill.click());

  assert.equal(recentTab().querySelector("small"), null);
  assert.equal(host.querySelector(".os-island-recent-list"), null);
  const empty = host.querySelector(".os-island-subview .os-island-empty");
  assert.ok(empty, "filtered provider with no recent calls renders the empty state");
  assert.match(empty?.textContent ?? "", /该引擎今日暂无调用流水/);

  // Today 12k + 2026-12-02 Codex 100k = 112k; legacy 2026-11-28 (1.0M unsplit) is NOT mixed in
  const rollupValues = [...host.querySelectorAll(".os-island-rollup-col strong")].map((node) => node.textContent);
  assert.deepEqual(rollupValues, ["12k", "112k", "112k"]);

  const todayBar = host.querySelector('.os-island-spark-bar[data-today="true"]');
  assert.match(todayBar?.getAttribute("title") ?? "", /12k tok/);
  const codexPastBar = [...host.querySelectorAll(".os-island-spark-bar")].find((bar) => bar.getAttribute("title")?.startsWith("2026-12-02"));
  assert.match(codexPastBar?.getAttribute("title") ?? "", /100k tok/);
  const legacyBar = [...host.querySelectorAll(".os-island-spark-bar")].find((bar) => bar.getAttribute("title")?.startsWith("2026-11-28"));
  assert.match(legacyBar?.getAttribute("title") ?? "", /0 tok/);

  const todayCell = [...host.querySelectorAll(".os-island-heatmap-cell")].find((cell) => cell.getAttribute("title")?.startsWith("2026-12-04"));
  assert.match(todayCell?.getAttribute("title") ?? "", /12k tok · 2次/);
  const codexPastCell = [...host.querySelectorAll(".os-island-heatmap-cell")].find((cell) => cell.getAttribute("title")?.startsWith("2026-12-02"));
  assert.match(codexPastCell?.getAttribute("title") ?? "", /100k tok · 2次/);

  const badges = [...host.querySelectorAll(".os-island-scope-badge")];
  assert.equal(badges.length, 2);
  assert.ok(badges.every((badge) => badge.textContent === "Codex"));
  assert.notEqual(host.querySelector(".os-island-cost-hero")?.textContent, allCostHero);

  // 2. Switch to idle Claude Code (0 calls, 0 history): all rollups, cost, sparkline, heatmap drop to zero
  const claudePill = [...host.querySelectorAll<HTMLButtonElement>(".os-island-provider-pill")].find((btn) => btn.textContent?.includes("Claude Code"))!;
  await flush(() => claudePill.click());
  assert.deepEqual(
    [...host.querySelectorAll(".os-island-rollup-col strong")].map((node) => node.textContent),
    ["0", "0", "0"],
  );
  assert.equal(host.querySelector(".os-island-cost-hero")?.textContent, "$0.00");
  assert.equal(host.querySelector(".os-island-cost-today")?.textContent, "$0.00");
  assert.match(host.querySelector(".os-island-heatmap-readout")?.textContent ?? "", /暂无活跃记录/);
  assert.equal(host.querySelector('.os-island-spark-bar[data-active="true"]'), null);
});

test("unlimited quota renders infinity instead of a fake 100% available", async () => {
  usage = {
    day: "2026-12-04",
    since: "2026-12-04T00:00:00Z",
    models: [
      { label: "codex-mini", kind: "native", calls: 4, failures: 0, metered: true, inputTokens: 1_000, outputTokens: 200, lastAt: "2026-12-04T03:00:00Z" },
    ],
    active: [{ label: "codex-mini", startedAt: "2026-12-04T03:00:00Z" }],
  };

  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland)));
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  const quotaLeft = host.querySelector(".os-island-quota-left")!;
  assert.equal(quotaLeft.querySelector("strong")?.textContent, "∞");
  assert.equal(quotaLeft.querySelector("span")?.textContent, "无上限");
  assert.doesNotMatch(quotaLeft.textContent ?? "", /100%/);
  assert.doesNotMatch(quotaLeft.textContent ?? "", /可用/);
  assert.equal(host.querySelector(".os-island-quota-used")?.textContent, "今日观测 4 次");

  await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  const hostEn = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } }, h(DynamicIsland)));
  await flush(() => hostEn.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  const quotaEn = hostEn.querySelector(".os-island-quota-left")!;
  assert.equal(quotaEn.querySelector("strong")?.textContent, "∞");
  assert.equal(quotaEn.querySelector("span")?.textContent, "Unlimited");
  assert.equal(hostEn.querySelector(".os-island-quota-used")?.textContent, "4 observed today");
});

test("Antigravity 2.0 Bento Overview renders 2x3 KPI grid, All/30d/7d range filter, cache hit rate, and Faust literary equivalence", async () => {
  assert.equal(formatFaustCopies(1_600_000_000), "29,853");
  assert.equal(formatFaustCopies(0), "0");

  const models = [
    {
      label: "gemini-4-neon-high",
      kind: "native" as const,
      calls: 12,
      failures: 0,
      metered: true,
      inputTokens: 1_000_000,
      outputTokens: 200_000,
      lastAt: "2026-12-06T08:00:00Z",
    },
  ];
  const history = [
    { day: "2026-10-15", calls: 20, failures: 1, inputTokens: 1_590_000_000, outputTokens: 8_800_000 },
    { day: "2026-12-03", calls: 5, failures: 0, inputTokens: 400_000, outputTokens: 100_000 },
  ];
  const telemetry = {
    "gemini-4-neon-high": { totalDurationMs: 12_000, lastDurationMs: 950, cachedInputTokens: 935_000 },
  };

  const allMetrics = computeOverviewBentoMetrics(models, history, "2026-12-06", "all", telemetry);
  assert.equal(allMetrics.activeDays, 3);
  assert.equal(allMetrics.callsCount, 37);
  assert.equal(allMetrics.cacheHitPct, 93.5);
  assert.equal(allMetrics.topModelLabel, "Gemini 4 Neon (High)");
  assert.equal(allMetrics.faustCopiesLabel, "29,862");

  usage = {
    day: "2026-12-06",
    since: "2026-12-06T00:00:00Z",
    models,
    active: [],
    history,
    telemetry,
  };

  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland)));
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pill")!.click());

  const bento = host.querySelector('[data-testid="os-island-antigravity-bento"]')!;
  assert.ok(bento, "Antigravity Bento Overview card must render");
  assert.equal(bento.querySelectorAll(".os-island-ag-kpi-card").length, 4);
  assert.equal(bento.querySelector('[data-kpi="top-model"] strong')?.textContent, "Gemini 4 Neon (High)");
  assert.equal(bento.querySelector('[data-kpi="efficiency"] strong')?.textContent, "93.5%");
  assert.match(bento.querySelector(".os-island-ag-faust-main")?.textContent ?? "", /29,862 本《浮士德》/);

  // Switch range from All -> 7d: excludes October 1.6B entry and reflects trailing 7d (1.2M + 500k = 1.7M)
  const range7d = bento.querySelector<HTMLButtonElement>('[data-overview-range="7d"]')!;
  await flush(() => range7d.click());
  assert.equal(bento.querySelector('[data-kpi="active-days"] strong')?.textContent, "2");
  assert.equal(bento.querySelector('[data-kpi="tokens"] strong')?.textContent, "1.7M");
});

test("expanded DynamicIsland marks .os-island-anchor.is-expanded and CSS adapts within desktop pane without sidebar collision", () => {
  return (async () => {
    const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(DynamicIsland)));
    const anchor = host.querySelector(".os-island-anchor")!;
    assert.ok(anchor, "must render .os-island-anchor");
    assert.equal(anchor.classList.contains("is-expanded"), false);

    const pill = host.querySelector<HTMLButtonElement>(".os-island-pill")!;
    await flush(() => pill.click());
    assert.equal(anchor.classList.contains("is-expanded"), true);

    await flush(() => pill.click());
    assert.equal(anchor.classList.contains("is-expanded"), false);

    const desktopDir = resolve(import.meta.dirname, "../src/components/desktop");
    const pillCss = readFileSync(resolve(desktopDir, "dynamic-island-pill.css"), "utf8");
    const inspectorCss = readFileSync(resolve(desktopDir, "dynamic-island-inspector.css"), "utf8");
    const bentoCss = readFileSync(resolve(desktopDir, "dynamic-island-bento.css"), "utf8");
    const chartsCss = readFileSync(resolve(desktopDir, "dynamic-island-charts.css"), "utf8");
    const islandCss = readFileSync(resolve(desktopDir, "dynamic-island.css"), "utf8");

    assert.match(pillCss, /\.os-island-panel-inner\{[^}]*container-type:inline-size;container-name:island-panel/);
    assert.match(pillCss, /\.agent-layout\.is-agent-open \.os-island-anchor\.is-expanded\{[^}]*position:absolute/);
    assert.doesNotMatch(pillCss, /\.agent-layout\.is-agent-open \.os-island\[data-state=expanded\]\{[^}]*position:fixed/);
    assert.doesNotMatch(inspectorCss, /@container menubar \(max-width: 1260px\)\{[^}]*position:fixed/);
    assert.doesNotMatch(inspectorCss, /@container menubar \(max-width: 640px\)\{[^}]*position:fixed/);
    assert.doesNotMatch(islandCss, /@media \(max-width: 1120px\) \{[\s\S]*?position:fixed[\s\S]*?@media \(max-width: 940px\)/);
    assert.match(bentoCss, /@container island-panel \(max-width: 499px\)/);
    assert.match(bentoCss, /@container island-panel \(max-width: 410px\)/);
    assert.match(chartsCss, /--island-hm-cell:/);
    assert.match(chartsCss, /@container island-panel \(max-width: 410px\)/);
  })();
});
