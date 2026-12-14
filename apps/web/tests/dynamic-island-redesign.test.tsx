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
  buildProviderOverviewCards,
  buildProviderScopes,
  buildTokenHeatmap,
  buildUsageHistorySeries,
  computeOverviewBentoMetrics,
  computeQuotaSummary,
  computeSourceShares,
  computeTokenHorizons,
  computeTokenRollups,
  exportUsageHistoryCsv,
  formatFaustCopies,
  formatModelHumanName,
  inferProviderKey,
  normalizeProviderHistoryKey,
  projectHistoryForProvider,
  providerIconId,
  readScopedProviderHistory,
} = await import("../src/components/desktop/dynamic-island-analytics");
const { statusBadge, statusLabel } = await import("../src/components/desktop/DynamicIsland-helpers");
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

test("usage adapter keeps local Gemma separate from cloud and unassigned historical Gemma", async t => {
  const local = { provider: "ollama", location: "local" } as const;
  const cloud = { provider: "gemini", location: "cloud" } as const;
  const label = "gemma4:latest";
  const at = usage.since;
  const entries = [
    { label, source: local, inputTokens: 100 },
    { label: label + " · gemini/cloud", source: cloud, inputTokens: 700 },
    { label: "gemma4:legacy", inputTokens: 300 },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json({
    ...usage,
    models: entries.map(row => ({ ...row, kind: "model", outputTokens: 5, calls: 1, failures: 0, metered: true, lastAt: at })),
    active: [{ label, startedAt: at, source: local }],
    recentCalls: entries.map(row => ({ ...row, kind: "model", at, ok: true, durationMs: 900 })),
  }));
  const { fetchUsage } = await import("../src/services/system-status-client");
  const received = await fetchUsage();
  assert.ok(received);
  usage = received;
  assert.deepEqual(usage.models[0]!.source, local);
  assert.deepEqual(usage.active[0]!.source, local);
  assert.deepEqual(usage.recentCalls?.[1]?.source, cloud);
  assert.equal(providerIconId(label, local), "ollama");
  assert.equal(providerIconId(label, cloud), "gemini-cli");
  assert.equal(providerIconId(label), "betterme");
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland)));
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  await flush(() => host.querySelector<HTMLButtonElement>('button[id$="-tab-recent"]')!.click());
  for (const [name, entry] of [["Ollama", entries[0]!], ["Gemini", entries[1]!], ["其他引擎", entries[2]!]] as const) {
    const pill = [...host.querySelectorAll<HTMLButtonElement>(".os-island-provider-pill")].find(item => item.textContent?.includes(name));
    assert.ok(pill);
    await flush(() => pill.click());
    assert.equal(host.querySelector(".os-island-rollup-col strong")?.textContent, String(entry.inputTokens + 5));
    assert.deepEqual([...host.querySelectorAll(".os-island-recent-name")].map(el => el.textContent), [entry.label]);
  }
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

test("QuotaView 1.0 Overview ring grid, 4-horizon rollups, source shares, Agent Detail, Tasks board, and CSV history export", async () => {
  serviceItems = [
    { id: "host", label: "Agent 服务", health: "ok", badge: "在线", detail: "在线" },
    { id: "runtime:codex", label: "Codex", health: "ok", standby: true, badge: "待调用", detail: "可用", inspector: { kind: "runtime", runtimeId: "codex" } },
    { id: "runtime:claude-code", label: "Claude Code", health: "ok", standby: true, badge: "待调用", detail: "可用", inspector: { kind: "runtime", runtimeId: "claude-code" } },
  ];
  usage = {
    day: "2026-12-13",
    since: "2026-12-13T00:00:00Z",
    models: [
      { label: "codex-mini", kind: "native", calls: 6, failures: 0, metered: true, inputTokens: 200_000, outputTokens: 100_000, lastAt: "2026-12-13T08:00:00Z" },
      { label: "claude-opus-5-5", kind: "model", calls: 3, failures: 0, metered: true, inputTokens: 80_000, outputTokens: 20_000, lastAt: "2026-12-13T09:00:00Z" },
    ],
    active: [{ label: "codex-mini", startedAt: "2026-12-13T09:30:00Z" }],
    recentCalls: [
      { at: "2026-12-13T09:10:00Z", label: "codex-mini", kind: "native", ok: true, durationMs: 2_000, inputTokens: 50_000, outputTokens: 200 },
    ],
    history: [
      {
        day: "2026-12-10",
        calls: 4,
        failures: 0,
        inputTokens: 120_000,
        outputTokens: 30_000,
        estimatedCostUsd: 0.45,
        providers: {
          codex: { calls: 2, failures: 0, inputTokens: 80_000, outputTokens: 20_000, estimatedCostUsd: 0.3 },
          "claude-code": { calls: 2, failures: 0, inputTokens: 40_000, outputTokens: 10_000, estimatedCostUsd: 0.15 },
        },
      },
      {
        day: "2026-11-20",
        calls: 2,
        failures: 0,
        inputTokens: 400_000,
        outputTokens: 100_000,
        estimatedCostUsd: 1.1,
        providers: {
          codex: { calls: 2, failures: 0, inputTokens: 400_000, outputTokens: 100_000, estimatedCostUsd: 1.1 },
        },
      },
    ],
  };

  // Pure analytics checks
  const horizons = computeTokenHorizons(usage.models, usage.history!, "2026-12-13");
  assert.equal(horizons.day1, 400_000);
  assert.equal(horizons.week1, 550_000);
  assert.equal(horizons.month1, 1_050_000);
  assert.equal(horizons.total, 1_050_000);

  const shares = computeSourceShares(usage.models, usage.history!, "2026-12-13", "30d", inferProviderKey);
  assert.equal(shares.items[0]?.id, "codex");
  assert.ok(shares.items[0]!.sharePct > shares.items[1]!.sharePct);

  const scopes = buildProviderScopes(usage.models, serviceItems);
  const cards = buildProviderOverviewCards({
    providerScopes: scopes,
    models: usage.models,
    history: usage.history!,
    todayDay: "2026-12-13",
    serviceRows: serviceItems,
    recentCalls: usage.recentCalls!,
    active: usage.active,
    locale: "zh",
    inferProvider: inferProviderKey,
    formatTokensShort: formatTokens,
  });
  assert.equal(cards[0]?.id, "codex");
  assert.equal(cards[0]?.isPrimary, true);
  assert.equal(cards[0]?.avgSpeedTps, 100);

  const series = buildUsageHistorySeries({
    history: usage.history!,
    models: usage.models,
    recentCalls: usage.recentCalls!,
    todayDay: "2026-12-13",
    todayCostUsd: 0.8,
    range: "30d",
    effectiveProvider: "all",
    locale: "zh",
    inferProvider: inferProviderKey,
  });
  assert.equal(series.days.length, 3);
  const csv = exportUsageHistoryCsv(series);
  assert.ok(csv.startsWith("\uFEFFdate,provider,calls,failures,input_tokens,output_tokens,total_tokens,estimated_cost_usd"));
  assert.match(csv, /2026-12-13,codex,6,/);

  // UI interactions: Overview -> click provider ring card -> Agent Detail -> Tasks view -> History CSV panel
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland)));
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pill")!.click());

  const ringGrid = host.querySelector('[data-testid="os-island-provider-ring-grid"]')!;
  assert.ok(ringGrid, "Overview renders Multi-Agent Provider Ring Grid");
  assert.equal(ringGrid.querySelector(".os-island-primary-badge")?.textContent, "主力");
  assert.ok(host.querySelector('[data-testid="os-island-live-strip"]'), "Overview renders live speedometer & system usage strip");
  assert.ok(host.querySelector('[data-testid="os-island-token-horizons"]'), "Overview renders 4-horizon token totals");
  assert.ok(host.querySelector('[data-testid="os-island-source-share"]'), "Overview renders proportional source share bar");

  // Cycle speed title theme pill
  const tierBtn = host.querySelector<HTMLButtonElement>(".os-island-tier-pill")!;
  const initialTierLabel = tierBtn.textContent;
  await flush(() => tierBtn.click());
  assert.notEqual(tierBtn.textContent, initialTierLabel);

  // Click Codex ring card to jump straight to Single Agent Detail Page
  const codexCard = ringGrid.querySelector<HTMLButtonElement>('.os-island-qv-card[data-provider="codex"]')!;
  await flush(() => codexCard.click());
  const detailPage = host.querySelector('[data-testid="os-island-agent-detail"]');
  assert.ok(detailPage, "Clicking a provider card opens the Single Agent Detail Page");
  assert.equal(detailPage?.getAttribute("data-provider"), "codex");

  // Open History tab and confirm stacked chart + CSV export button
  const historyTab = host.querySelector<HTMLButtonElement>('button[id$="-tab-history"]')!;
  await flush(() => historyTab.click());
  assert.ok(host.querySelector('[data-testid="os-island-history-pro"]'));
  const csvBtn = host.querySelector<HTMLButtonElement>(".os-island-csv-btn")!;
  assert.equal(csvBtn.disabled, false);

  // Switch to Tasks board via topbar button
  const tasksBtn = host.querySelector<HTMLButtonElement>(".os-island-tasks-btn")!;
  await flush(() => tasksBtn.click());
  assert.equal(host.querySelector(".os-island-panel-inner")?.getAttribute("data-view"), "tasks");
  assert.ok(host.querySelector('[data-testid="os-island-tasks-view"]'));
  assert.match(host.querySelector('[data-testid="os-island-tasks-view"]')?.textContent ?? "", /codex-mini/);
});

test("audit regressions: Hamilton 100% shares, merged unknown providers, honest local-free cost, exact CSV + formula safety, and ARIA group role", async () => {
  // 1. Hamilton apportionment guarantees exact 100% sum across awkward fractional splits
  const fractionalModels: UsageSnapshot["models"] = [
    { label: "codex-a", source: { provider: "codex", location: "cloud" }, calls: 1, failures: 0, metered: true, inputTokens: 334, outputTokens: 0, lastAt: "2026-12-13T08:00:00Z" },
    { label: "claude-a", source: { provider: "claude-code", location: "cloud" }, calls: 1, failures: 0, metered: true, inputTokens: 334, outputTokens: 0, lastAt: "2026-12-13T08:00:00Z" },
    { label: "deepseek-a", source: { provider: "deepseek", location: "cloud" }, calls: 1, failures: 0, metered: true, inputTokens: 331, outputTokens: 0, lastAt: "2026-12-13T08:00:00Z" },
    { label: "ollama-a", source: { provider: "ollama", location: "local" }, calls: 1, failures: 0, metered: true, inputTokens: 1, outputTokens: 0, lastAt: "2026-12-13T08:00:00Z" },
  ];
  const shares = computeSourceShares(fractionalModels, [], "2026-12-13", "1d", inferProviderKey);
  assert.equal(shares.items.reduce((sum, item) => sum + item.sharePct, 0), 100);
  assert.ok(shares.items.every((item) => item.sharePct >= 1));

  // 2. Duplicate unknown keys in history.providers merge into a single "other" segment,
  //    local-free Ollama today does NOT absorb paid API cost, and CSV exports exact input/output/failures
  const series = buildUsageHistorySeries({
    history: [
      {
        day: "2026-12-11",
        calls: 5,
        failures: 2,
        inputTokens: 30_000,
        outputTokens: 10_000,
        estimatedCostUsd: 0.25,
        providers: {
          groq: { calls: 2, failures: 1, inputTokens: 10_000, outputTokens: 4_000, estimatedCostUsd: 0.1 },
          mistral: { calls: 3, failures: 1, inputTokens: 20_000, outputTokens: 6_000, estimatedCostUsd: 0.15 },
        },
      },
    ],
    models: [
      { label: "deepseek-chat", source: { provider: "deepseek", location: "cloud" }, calls: 2, failures: 1, metered: true, inputTokens: 100_000, outputTokens: 50_000, lastAt: "2026-12-13T08:00:00Z" },
      { label: "qwen3:8b", source: { provider: "ollama", location: "local" }, calls: 4, failures: 0, metered: true, inputTokens: 200_000, outputTokens: 100_000, lastAt: "2026-12-13T08:00:00Z" },
    ],
    recentCalls: [],
    todayDay: "2026-12-13",
    todayCostUsd: 1.5,
    range: "30d",
    effectiveProvider: "all",
    locale: "zh",
    inferProvider: inferProviderKey,
  });

  const histDay = series.days.find((d) => d.day === "2026-12-11")!;
  assert.equal(histDay.segments.length, 1, "multiple unknown providers merge into one 'other' segment");
  assert.equal(histDay.segments[0]!.provider, "other");
  assert.equal(histDay.segments[0]!.inputTokens, 30_000);
  assert.equal(histDay.segments[0]!.outputTokens, 10_000);
  assert.equal(histDay.segments[0]!.failures, 2);

  const today = series.days.find((d) => d.day === "2026-12-13")!;
  const ollamaSeg = today.segments.find((s) => s.provider === "ollama")!;
  const deepseekSeg = today.segments.find((s) => s.provider === "deepseek")!;
  assert.equal(ollamaSeg.costUsd, 0, "local-free Ollama must not absorb cloud API spend");
  assert.equal(deepseekSeg.costUsd, 1.5, "paid cloud provider receives the cloud spend");
  assert.equal(deepseekSeg.inputTokens, 100_000);
  assert.equal(deepseekSeg.outputTokens, 50_000);
  assert.equal(deepseekSeg.failures, 1);

  const csv = exportUsageHistoryCsv(series);
  assert.match(csv, /2026-12-11,other,5,2,30000,10000,40000,0\.25/);
  assert.match(csv, /2026-12-13,deepseek,2,1,100000,50000,150000,1\.5/);
  assert.match(csv, /2026-12-13,ollama,4,0,200000,100000,300000,0/);

  // CSV formula neutralization on untrusted string fields
  const dangerousCsv = exportUsageHistoryCsv({
    ...series,
    days: [{ ...histDay, day: "=CMD|'/C calc'!A0" }],
  });
  assert.match(dangerousCsv, /'=CMD/);

  // 3. Share bar uses role="group" (not role="img") around interactive buttons
  usage = {
    day: "2026-12-13",
    since: "2026-12-13T00:00:00Z",
    models: fractionalModels,
    active: [],
  };
  const host = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland)));
  await flush(() => host.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  const shareBar = host.querySelector(".os-island-share-bar");
  assert.equal(shareBar?.getAttribute("role"), "group");
});

test("pass-2 regressions: normalized provider history drill-down, historical share click on zero-call day, unpriced sibling cost isolation, and multi-model CLI inspector aggregation", async () => {
  // 1. Canonical history provider normalization & aggregation
  assert.equal(normalizeProviderHistoryKey("gemini-cli"), "gemini");
  assert.equal(normalizeProviderHistoryKey("anthropic"), "claude-code");
  assert.equal(normalizeProviderHistoryKey("openai"), "chatgpt");
  assert.equal(normalizeProviderHistoryKey("openai-compatible"), "other");

  const historyDay = [
    {
      day: "2026-12-12",
      calls: 7,
      failures: 1,
      inputTokens: 90_000,
      outputTokens: 30_000,
      estimatedCostUsd: 0.55,
      providers: {
        "openai-compatible": { calls: 3, failures: 1, inputTokens: 40_000, outputTokens: 10_000, estimatedCostUsd: 0.2 },
        groq: { calls: 2, failures: 0, inputTokens: 20_000, outputTokens: 10_000, estimatedCostUsd: 0.1 },
        "gemini-cli": { calls: 2, failures: 0, inputTokens: 30_000, outputTokens: 10_000, estimatedCostUsd: 0.25 },
      },
    },
  ];
  const mergedOther = readScopedProviderHistory(historyDay[0]!.providers, "other");
  assert.deepEqual(mergedOther, {
    calls: 5,
    failures: 1,
    inputTokens: 60_000,
    outputTokens: 20_000,
    estimatedCostUsd: 0.3,
  });
  const projectedOther = projectHistoryForProvider(historyDay, "other", "2026-12-13");
  assert.equal(projectedOther.entries.length, 1);
  assert.equal(projectedOther.entries[0]!.inputTokens + projectedOther.entries[0]!.outputTokens, 80_000);

  const projectedGemini = projectHistoryForProvider(historyDay, "gemini", "2026-12-13");
  assert.equal(projectedGemini.entries.length, 1);
  assert.equal(projectedGemini.entries[0]!.inputTokens + projectedGemini.entries[0]!.outputTokens, 40_000);

  // Overview cards & single-provider history series agree on normalized "other"
  const scopesWithHistory = buildProviderScopes([], serviceItems, historyDay);
  assert.ok(scopesWithHistory.some((s) => s.id === "other"), "historical 'openai-compatible' registers 'other' scope on zero-call today");
  const cards = buildProviderOverviewCards({
    providerScopes: scopesWithHistory,
    models: [],
    history: historyDay,
    todayDay: "2026-12-13",
    serviceRows: serviceItems,
    recentCalls: [],
    active: [],
    locale: "zh",
    inferProvider: inferProviderKey,
    formatTokensShort: (n) => `${Math.round(n / 1000)}k`,
  });
  const otherCard = cards.find((c) => c.id === "other")!;
  assert.equal(otherCard.last30dTokens, 80_000);
  assert.equal(otherCard.calls, 5);

  const otherSeries = buildUsageHistorySeries({
    history: historyDay,
    models: [],
    recentCalls: [],
    todayDay: "2026-12-13",
    todayCostUsd: null,
    range: "30d",
    effectiveProvider: "other",
    locale: "zh",
    inferProvider: inferProviderKey,
  });
  assert.equal(otherSeries.totalTokens, 80_000);
  assert.equal(otherSeries.totalCalls, 5);

  // 2. Unpriced sibling provider today must NOT steal/duplicate priced provider spend, and CSV leaves unpriced cost cell empty
  const mixedTodaySeries = buildUsageHistorySeries({
    history: [],
    models: [
      { label: "deepseek-chat", kind: "model", source: { provider: "deepseek", location: "cloud" }, calls: 2, failures: 0, metered: true, inputTokens: 100_000, outputTokens: 50_000, lastAt: "2026-12-13T08:00:00Z" },
      { label: "private-unlisted-v1", kind: "model", source: { provider: "openai-compatible", location: "cloud" }, calls: 2, failures: 0, metered: true, inputTokens: 100_000, outputTokens: 50_000, lastAt: "2026-12-13T08:00:00Z" },
    ],
    recentCalls: [],
    todayDay: "2026-12-13",
    todayCostUsd: 0.048,
    range: "30d",
    effectiveProvider: "all",
    locale: "zh",
    inferProvider: inferProviderKey,
  });
  const mixedToday = mixedTodaySeries.days[0]!;
  const dsSeg = mixedToday.segments.find((s) => s.provider === "deepseek")!;
  const unlistedSeg = mixedToday.segments.find((s) => s.provider === "other")!;
  assert.ok(dsSeg.costUsd !== null && dsSeg.costUsd > 0);
  assert.equal(unlistedSeg.costUsd, null, "unpriced sibling provider must stay null instead of duplicating priced spend");
  const mixedCsv = exportUsageHistoryCsv(mixedTodaySeries);
  assert.match(mixedCsv, /2026-12-13,other,2,0,100000,50000,150000,\n/);

  // 3. formatModelHumanName cleans channel prefixes and disambiguation tails + historical Top Model fallback
  assert.equal(formatModelHumanName("Antigravity · gemini-4-neon-high"), "Gemini 4 Neon (High)");
  assert.equal(formatModelHumanName("Antigravity (work) · claude-opus-5-5-xhigh · antigravity/cloud 2"), "Claude Opus 5.5 (Extra High)");
  const histBento = computeOverviewBentoMetrics([], historyDay, "2026-12-13", "30d");
  assert.equal(histBento.topModelLabel, "OpenAI-compatible");

  // 4. Clicking a historical Share Bar segment on a zero-call day drills down cleanly;
  //    Service Inspector aggregates multi-model CLI usage without colliding with cloud API models
  usage = {
    day: "2026-12-13",
    since: "2026-12-13T00:00:00Z",
    models: [],
    active: [],
    history: historyDay,
  };
  const zeroTodayHost = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland)));
  await flush(() => zeroTodayHost.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  const otherShareSeg = [...zeroTodayHost.querySelector<HTMLElement>(".os-island-share-bar")!.querySelectorAll<HTMLButtonElement>(".os-island-share-seg")].find((btn) =>
    btn.getAttribute("title")?.includes("其他引擎"),
  )!;
  assert.ok(otherShareSeg, "Share bar renders historical '其他引擎' segment on zero-call today");
  await flush(() => otherShareSeg.click());
  assert.equal(
    zeroTodayHost.querySelector('[data-testid="os-island-agent-detail"]')?.getAttribute("data-provider"),
    "other",
    "Clicking historical Share Bar segment opens Single Agent Detail Page instead of resetting to 'all'",
  );
  assert.equal(
    zeroTodayHost.querySelectorAll(".os-island-rollup-col strong")[1]?.textContent,
    "80k",
    "Single-provider 30d rollup reflects normalized historical 'openai-compatible' + 'groq' tokens",
  );

  await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();

  usage = {
    day: "2026-12-13",
    since: "2026-12-13T00:00:00Z",
    models: [
      { label: "codex · gpt-5.3-codex", kind: "native", source: { provider: "codex", location: "unknown" }, calls: 2, failures: 0, metered: true, inputTokens: 8_000, outputTokens: 2_000, lastAt: "2026-12-13T08:00:00Z" },
      { label: "codex · o4-mini", kind: "native", source: { provider: "codex", location: "unknown" }, calls: 3, failures: 1, metered: true, inputTokens: 12_000, outputTokens: 3_000, lastAt: "2026-12-13T08:05:00Z" },
      // Cloud OpenAI API call whose model name contains "codex" — must NOT be counted as local Codex CLI runtime calls!
      { label: "gpt-5.3-codex", kind: "model", source: { provider: "chatgpt", location: "cloud" }, calls: 9, failures: 0, metered: true, inputTokens: 90_000, outputTokens: 10_000, lastAt: "2026-12-13T08:06:00Z" },
    ],
    telemetry: {
      "codex · gpt-5.3-codex": { totalDurationMs: 2_000, lastDurationMs: 1_000, cachedInputTokens: 0 },
      "codex · o4-mini": { totalDurationMs: 3_000, lastDurationMs: 1_000, cachedInputTokens: 0 },
    },
    active: [],
  };
  const inspectorHost = await mount(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(DynamicIsland)));
  await flush(() => inspectorHost.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  await flush(() => inspectorHost.querySelector<HTMLButtonElement>(".os-island-back-btn")!.click());
  const codexRow = [...inspectorHost.querySelectorAll<HTMLButtonElement>(".os-island-row-btn")].find((btn) =>
    btn.textContent?.includes("Codex"),
  )!;
  await flush(() => codexRow.click());
  const inspectorText = inspectorHost.querySelector(".os-island-inspector")?.textContent ?? "";
  assert.match(inspectorText, /5 次调用（失败 1）/, "Service inspector sums both native Codex models (2 + 3 = 5) and excludes cloud API model");
  assert.match(inspectorText, /25k tok/, "Service inspector sums native Codex tokens (10k + 15k = 25k)");

  // 5. Forward-version / malformed StatusItem resilience: statusBadge & statusLabel never throw on unknown health or missing badge/label
  const tEn = (_zh: string, en: string) => en;
  assert.equal(
    statusBadge({ id: "runtime:future", label: "" as string, health: "degraded" as never, detail: undefined as unknown as string }, tEn),
    "Standby",
  );
  assert.equal(
    statusLabel({ id: "runtime:future", label: "" as string, health: "unknown", detail: "" }, tEn),
    "runtime:future",
  );
});
