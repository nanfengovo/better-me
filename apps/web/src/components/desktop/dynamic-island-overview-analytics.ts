import { summarizeUsageCost, type PricingCatalogSnapshot } from "@better-me/core";
import type {
  DailyUsageHistory,
  Health,
  ModelTelemetry,
  ModelUsage,
  RecentModelCall,
  StatusItem,
} from "../../services/system-status-client";
import {
  normalizeProviderHistoryKey,
  readScopedProviderHistory,
  type ProviderScope,
  type ProviderScopeId,
} from "./dynamic-island-analytics";

export type ShareRangeId = "1d" | "7d" | "30d" | "all";
export type HistoryRangeId = "7d" | "30d" | "all";
export type HistoryMetricId = "tokens" | "cost";

export type TokenHorizons = {
  day1: number;
  week1: number;
  month1: number;
  total: number;
};

export type SourceShareItem = {
  id: Exclude<ProviderScopeId, "all">;
  label: string;
  enLabel: string;
  iconId: string;
  color: string;
  tokens: number;
  calls: number;
  sharePct: number;
};

export type SourceShareBreakdown = {
  range: ShareRangeId;
  items: SourceShareItem[];
  totalTokens: number;
  totalCalls: number;
  usesCallWeight: boolean;
};

export type ProviderOverviewCard = {
  id: Exclude<ProviderScopeId, "all">;
  label: string;
  enLabel: string;
  iconId: string;
  color: string;
  isPrimary: boolean;
  isActive: boolean;
  hasActivity: boolean;
  ringPct: number;
  ringTone: "emerald" | "amber" | "coral" | "blue" | "muted";
  centerText: string;
  subtitle: string;
  todayTokens: number;
  last30dTokens: number;
  calls: number;
  failures: number;
  avgSpeedTps?: number;
  estimatedCostUsd: number | null;
  allLocalFree: boolean;
  runtimeHealth?: Health;
};

export type HistoryStackSegment = {
  provider: Exclude<ProviderScopeId, "all">;
  label: string;
  color: string;
  inputTokens: number;
  outputTokens: number;
  tokens: number;
  costUsd: number | null;
  calls: number;
  failures: number;
};

export type HistoryChartDay = {
  day: string;
  shortLabel: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  calls: number;
  failures: number;
  estimatedCostUsd: number;
  isToday: boolean;
  segments: HistoryStackSegment[];
};

export type UsageHistorySeries = {
  range: HistoryRangeId;
  days: HistoryChartDay[];
  providers: Array<{ id: Exclude<ProviderScopeId, "all">; label: string; color: string }>;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  totalCalls: number;
  totalCostUsd: number | null;
  activeDays: number;
  peakDay?: { day: string; tokens: number; costUsd: number };
  avgSpeedTps?: number;
  peakSpeedTps?: number;
};

export const PROVIDER_BRAND_COLORS: Record<Exclude<ProviderScopeId, "all">, string> = {
  codex: "#5C94FA",
  "claude-code": "#FABE52",
  antigravity: "#AD8FFF",
  deepseek: "#52D1EB",
  gemini: "#60A5FA",
  ollama: "#4CDB90",
  chatgpt: "#34D399",
  opencode: "#F472B6",
  other: "#94A3B8",
};

const PROVIDER_LABELS: Record<Exclude<ProviderScopeId, "all">, { label: string; enLabel: string; iconId: string }> = {
  codex: { label: "Codex", enLabel: "Codex", iconId: "codex" },
  "claude-code": { label: "Claude Code", enLabel: "Claude Code", iconId: "claude-code" },
  opencode: { label: "OpenCode", enLabel: "OpenCode", iconId: "opencode" },
  antigravity: { label: "Antigravity", enLabel: "Antigravity", iconId: "antigravity" },
  deepseek: { label: "DeepSeek", enLabel: "DeepSeek", iconId: "deepseek-harness" },
  gemini: { label: "Gemini", enLabel: "Gemini", iconId: "gemini-cli" },
  ollama: { label: "Ollama", enLabel: "Ollama", iconId: "ollama" },
  chatgpt: { label: "ChatGPT", enLabel: "ChatGPT", iconId: "chatgpt" },
  other: { label: "其他引擎", enLabel: "Other", iconId: "betterme" },
};

function parseDayUtc(day: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return new Date();
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function formatDayUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysUtc(date: Date, delta: number): Date {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + delta);
  return next;
}

function localDayString(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function normalizeProviderId(raw: string): Exclude<ProviderScopeId, "all"> {
  return normalizeProviderHistoryKey(raw);
}

/** 4-horizon token totals (1d / 7d / 30d / total) without double-counting today. */
export function computeTokenHorizons(
  models: readonly ModelUsage[],
  history: readonly DailyUsageHistory[],
  todayDay: string,
): TokenHorizons {
  let todayTokens = 0;
  for (let i = 0; i < models.length; i++) {
    const m = models[i]!;
    if (m.metered) todayTokens += m.inputTokens + m.outputTokens;
  }

  const effectiveToday = todayDay || localDayString(new Date());
  const todayDate = parseDayUtc(effectiveToday);
  const cutoff7 = formatDayUtc(addDaysUtc(todayDate, -6));
  const cutoff30 = formatDayUtc(addDaysUtc(todayDate, -29));

  let past7 = 0;
  let past30 = 0;
  let pastAll = 0;

  for (let i = 0; i < history.length; i++) {
    const entry = history[i]!;
    if (entry.day === effectiveToday) continue;
    const dayTokens = entry.inputTokens + entry.outputTokens;
    pastAll += dayTokens;
    if (entry.day >= cutoff30 && entry.day <= effectiveToday) past30 += dayTokens;
    if (entry.day >= cutoff7 && entry.day <= effectiveToday) past7 += dayTokens;
  }

  return {
    day1: todayTokens,
    week1: past7 + todayTokens,
    month1: past30 + todayTokens,
    total: pastAll + todayTokens,
  };
}

/**
 * Largest-remainder (Hamilton) integer percentage apportionment:
 * positive weights receive >= 1% (when count <= 100) and always sum to exact 100%.
 */
function apportionIntegerPercents(weights: readonly number[]): number[] {
  const totalWeight = weights.reduce((sum, w) => (w > 0 ? sum + w : sum), 0);
  if (totalWeight <= 0) return weights.map(() => 0);
  const positiveCount = weights.filter((w) => w > 0).length;
  const entries = weights.map((weight, index) => {
    if (weight <= 0) return { index, weight: 0, base: 0, rem: -2 };
    const exact = (weight / totalWeight) * 100;
    let base = Math.floor(exact);
    let rem = exact - base;
    if (positiveCount <= 100 && base < 1) {
      base = 1;
      rem = -1;
    }
    return { index, weight, base, rem };
  });
  const positive = entries.filter((e) => e.weight > 0);
  let diff = 100 - positive.reduce((sum, e) => sum + e.base, 0);
  if (diff > 0) {
    const byRem = [...positive].sort((a, b) => b.rem - a.rem || b.weight - a.weight);
    for (let i = 0; i < diff && i < byRem.length; i++) byRem[i]!.base += 1;
  } else if (diff < 0) {
    const byRem = [...positive].sort((a, b) => a.rem - b.rem || a.weight - b.weight);
    for (let i = 0; i < byRem.length && diff < 0; i++) {
      if (byRem[i]!.base > 1) {
        byRem[i]!.base -= 1;
        diff += 1;
      }
    }
  }
  return entries.map((e) => e.base);
}
/** Proportional share by reporting source over 1d / 7d / 30d / all windows. */
export function computeSourceShares(
  models: readonly ModelUsage[],
  history: readonly DailyUsageHistory[],
  todayDay: string,
  range: ShareRangeId,
  inferProvider: (label: string, source?: ModelUsage["source"]) => Exclude<ProviderScopeId, "all">,
): SourceShareBreakdown {
  const effectiveToday = todayDay || localDayString(new Date());
  const todayDate = parseDayUtc(effectiveToday);
  const cutoff =
    range === "7d"
      ? formatDayUtc(addDaysUtc(todayDate, -6))
      : range === "30d"
        ? formatDayUtc(addDaysUtc(todayDate, -29))
        : "";

  const buckets = new Map<Exclude<ProviderScopeId, "all">, { tokens: number; calls: number }>();
  const add = (id: Exclude<ProviderScopeId, "all">, tokens: number, calls: number) => {
    const prev = buckets.get(id);
    if (prev) {
      prev.tokens += tokens;
      prev.calls += calls;
    } else {
      buckets.set(id, { tokens, calls });
    }
  };

  for (let i = 0; i < models.length; i++) {
    const m = models[i]!;
    const key = inferProvider(m.label, m.source);
    const tok = m.metered ? m.inputTokens + m.outputTokens : 0;
    if (tok > 0 || m.calls > 0) add(key, tok, m.calls);
  }

  if (range !== "1d") {
    for (let i = 0; i < history.length; i++) {
      const entry = history[i]!;
      if (entry.day === effectiveToday) continue;
      if (cutoff && (entry.day < cutoff || entry.day > effectiveToday)) continue;
      if (!entry.providers) continue;
      for (const [rawKey, stats] of Object.entries(entry.providers)) {
        if (!stats) continue;
        const tok = stats.inputTokens + stats.outputTokens;
        if (tok > 0 || stats.calls > 0) add(normalizeProviderId(rawKey), tok, stats.calls);
      }
    }
  }

  let totalTokens = 0;
  let totalCalls = 0;
  for (const bucket of buckets.values()) {
    totalTokens += bucket.tokens;
    totalCalls += bucket.calls;
  }

  const usesCallWeight = totalTokens === 0 && totalCalls > 0;

  const rawItems = [...buckets.entries()]
    .map(([id, b]) => {
      const meta = PROVIDER_LABELS[id];
      const weight = usesCallWeight ? b.calls : b.tokens;
      return {
        id,
        label: meta.label,
        enLabel: meta.enLabel,
        iconId: meta.iconId,
        color: PROVIDER_BRAND_COLORS[id],
        tokens: b.tokens,
        calls: b.calls,
        weight,
      };
    })
    .filter((item) => item.weight > 0)
    .sort((a, b) => b.weight - a.weight || b.calls - a.calls);

  const apportioned = apportionIntegerPercents(rawItems.map((item) => item.weight));

  const items: SourceShareItem[] = rawItems.map((item, idx) => ({
    id: item.id,
    label: item.label,
    enLabel: item.enLabel,
    iconId: item.iconId,
    color: item.color,
    tokens: item.tokens,
    calls: item.calls,
    sharePct: apportioned[idx] ?? 0,
  }));

  return { range, items, totalTokens, totalCalls, usesCallWeight };
}

/** Build QuotaView 1.0-inspired multi-agent overview ring cards strictly from real local data. */
export function buildProviderOverviewCards(params: {
  providerScopes: readonly ProviderScope[];
  models: readonly ModelUsage[];
  history: readonly DailyUsageHistory[];
  todayDay: string;
  serviceRows: readonly StatusItem[];
  telemetry?: Record<string, ModelTelemetry>;
  recentCalls: readonly RecentModelCall[];
  active: ReadonlyArray<{ label: string; startedAt: string; source?: ModelUsage["source"] }>;
  pricing?: PricingCatalogSnapshot;
  locale: string;
  inferProvider: (label: string, source?: ModelUsage["source"]) => Exclude<ProviderScopeId, "all">;
  formatTokensShort: (n: number) => string;
}): ProviderOverviewCard[] {
  const {
    providerScopes,
    models,
    history,
    todayDay,
    serviceRows,
    telemetry,
    recentCalls,
    active,
    pricing,
    locale,
    inferProvider,
    formatTokensShort,
  } = params;
  const en = locale === "en";
  const effectiveToday = todayDay || localDayString(new Date());
  const cutoff30 = formatDayUtc(addDaysUtc(parseDayUtc(effectiveToday), -29));

  const singleScopes = providerScopes.filter((s): s is ProviderScope & { id: Exclude<ProviderScopeId, "all"> } => s.id !== "all");
  if (!singleScopes.length) return [];

  const activeProviders = new Set(active.map((a) => inferProvider(a.label, a.source)));

  const perProvider = singleScopes.map((scope) => {
    const provModels = models.filter((m) => inferProvider(m.label, m.source) === scope.id);
    let todayTokens = 0;
    let todayCalls = 0;
    let todayFailures = 0;
    for (const m of provModels) {
      todayCalls += m.calls;
      todayFailures += m.failures;
      if (m.metered) todayTokens += m.inputTokens + m.outputTokens;
    }

    let past30dTokens = 0;
    let past30dCalls = 0;
    let past30dFailures = 0;
    for (const entry of history) {
      if (entry.day === effectiveToday) continue;
      if (entry.day < cutoff30 || entry.day > effectiveToday) continue;
      const p = readScopedProviderHistory(entry.providers, scope.id);
      if (!p) continue;
      past30dTokens += p.inputTokens + p.outputTokens;
      past30dCalls += p.calls;
      past30dFailures += p.failures;
    }

    const last30dTokens = past30dTokens + todayTokens;
    const totalCalls = past30dCalls + todayCalls;
    const totalFailures = past30dFailures + todayFailures;
    const costSummary = summarizeUsageCost(provModels, telemetry, pricing);

    const provCalls = recentCalls.filter((c) => c.ok && c.outputTokens && c.durationMs > 0 && inferProvider(c.label, c.source) === scope.id);
    let avgSpeedTps: number | undefined;
    if (provCalls.length > 0) {
      let sumOut = 0;
      let sumMs = 0;
      for (const c of provCalls) {
        sumOut += c.outputTokens ?? 0;
        sumMs += c.durationMs;
      }
      if (sumMs > 0 && sumOut > 0) avgSpeedTps = (sumOut * 1000) / sumMs;
    }

    const runtimeRow = serviceRows.find((row) => {
      if (!row.id.startsWith("runtime:")) return false;
      const rawId = row.inspector?.runtimeId ?? row.id.slice("runtime:".length);
      return inferProvider(rawId || row.label) === scope.id;
    });

    return {
      scope,
      todayTokens,
      last30dTokens,
      calls: totalCalls,
      failures: totalFailures,
      avgSpeedTps,
      estimatedCostUsd: costSummary.totalEstimatedUsd,
      allLocalFree: costSummary.allLocalFree && provModels.length > 0,
      runtimeHealth: runtimeRow?.health,
      isActive: activeProviders.has(scope.id),
    };
  });

  const sum30dTokens = perProvider.reduce((sum, item) => sum + item.last30dTokens, 0);
  const sum30dCalls = perProvider.reduce((sum, item) => sum + item.calls, 0);
  const activeProvidersCount = perProvider.filter((item) => item.last30dTokens > 0 || item.calls > 0).length;

  // Sort active providers first by weight so Primary card sits cleanly at index 0.
  const sorted = [...perProvider].sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    const wA = a.last30dTokens > 0 ? a.last30dTokens : a.calls;
    const wB = b.last30dTokens > 0 ? b.last30dTokens : b.calls;
    return wB - wA || b.todayTokens - a.todayTokens;
  });

  const topActiveId = sorted.find((item) => item.last30dTokens > 0 || item.calls > 0)?.scope.id;
  const cardShares = apportionIntegerPercents(
    sorted.map((item) => (sum30dTokens > 0 ? item.last30dTokens : sum30dCalls > 0 ? item.calls : 0)),
  );

  return sorted.map((item, idx) => {
    const hasActivity = item.last30dTokens > 0 || item.calls > 0;
    const reliabilityPct = item.calls > 0
      ? Math.max(0, Math.min(100, Math.round(((item.calls - item.failures) / item.calls) * 100)))
      : 0;
    const sharePct = cardShares[idx] ?? 0;

    let ringPct = 0;
    let ringTone: ProviderOverviewCard["ringTone"] = "muted";
    let centerText = "—";
    let subtitle = en ? "Standby" : "待调用";

    if (hasActivity) {
      if (activeProvidersCount > 1) {
        ringPct = sharePct;
        centerText = `${sharePct}%`;
        ringTone = item.failures > 0 && reliabilityPct < 80 ? "amber" : item.isActive ? "emerald" : "blue";
      } else {
        ringPct = reliabilityPct;
        centerText = `${reliabilityPct}%`;
        ringTone = reliabilityPct >= 90 ? "emerald" : reliabilityPct >= 60 ? "amber" : "coral";
      }

      if (item.avgSpeedTps !== undefined && item.avgSpeedTps > 0) {
        const rounded = item.avgSpeedTps >= 10 ? Math.round(item.avgSpeedTps) : Number(item.avgSpeedTps.toFixed(1));
        subtitle = `${rounded} tok/s`;
      } else if (item.todayTokens > 0) {
        subtitle = en ? `${formatTokensShort(item.todayTokens)} today` : `今日 ${formatTokensShort(item.todayTokens)}`;
      } else if (item.last30dTokens > 0) {
        subtitle = en ? `${formatTokensShort(item.last30dTokens)} · 30d` : `30天 ${formatTokensShort(item.last30dTokens)}`;
      } else {
        subtitle = en ? `${item.calls} calls` : `${item.calls} 次调用`;
      }
    } else if (item.runtimeHealth === "ok") {
      ringPct = 100;
      ringTone = "emerald";
      centerText = en ? "OK" : "就绪";
      subtitle = en ? "Ready" : "在线待命";
    } else if (item.runtimeHealth === "warn") {
      ringPct = 50;
      ringTone = "amber";
      centerText = "!";
      subtitle = en ? "Setup" : "需配置";
    } else if (item.runtimeHealth === "down") {
      ringPct = 15;
      ringTone = "coral";
      centerText = "×";
      subtitle = en ? "Error" : "异常";
    }

    return {
      id: item.scope.id,
      label: item.scope.label,
      enLabel: item.scope.enLabel,
      iconId: item.scope.iconId,
      color: PROVIDER_BRAND_COLORS[item.scope.id],
      isPrimary: item.scope.id === topActiveId,
      isActive: item.isActive,
      hasActivity,
      ringPct,
      ringTone,
      centerText,
      subtitle,
      todayTokens: item.todayTokens,
      last30dTokens: item.last30dTokens,
      calls: item.calls,
      failures: item.failures,
      avgSpeedTps: item.avgSpeedTps,
      estimatedCostUsd: item.estimatedCostUsd,
      allLocalFree: item.allLocalFree,
      runtimeHealth: item.runtimeHealth,
    };
  });
}

/** Build stacked daily usage series (Agent Speed History style) for 7d / 30d / all windows. */
export function buildUsageHistorySeries(params: {
  history: readonly DailyUsageHistory[];
  models: readonly ModelUsage[];
  recentCalls: readonly RecentModelCall[];
  todayDay: string;
  todayCostUsd: number | null;
  range: HistoryRangeId;
  effectiveProvider: ProviderScopeId;
  locale: string;
  telemetry?: Record<string, ModelTelemetry>;
  pricing?: PricingCatalogSnapshot;
  inferProvider: (label: string, source?: ModelUsage["source"]) => Exclude<ProviderScopeId, "all">;
}): UsageHistorySeries {
  const { history, models, recentCalls, todayDay, todayCostUsd, range, effectiveProvider, locale, telemetry, pricing, inferProvider } = params;
  const effectiveToday = todayDay || localDayString(new Date());
  const todayDate = parseDayUtc(effectiveToday);
  const cutoff =
    range === "7d"
      ? formatDayUtc(addDaysUtc(todayDate, -6))
      : range === "30d"
        ? formatDayUtc(addDaysUtc(todayDate, -29))
        : "";

  const providerLegendMap = new Map<Exclude<ProviderScopeId, "all">, { id: Exclude<ProviderScopeId, "all">; label: string; color: string }>();
  const registerProvider = (id: Exclude<ProviderScopeId, "all">) => {
    if (!providerLegendMap.has(id)) {
      const meta = PROVIDER_LABELS[id];
      providerLegendMap.set(id, {
        id,
        label: locale === "en" ? meta.enLabel : meta.label,
        color: PROVIDER_BRAND_COLORS[id],
      });
    }
  };

  const dayMap = new Map<string, HistoryChartDay>();
  let hasMeasuredCost = false;

  for (const entry of history) {
    if (entry.day === effectiveToday) continue;
    if (cutoff && (entry.day < cutoff || entry.day > effectiveToday)) continue;
    const segments: HistoryStackSegment[] = [];
    if (effectiveProvider !== "all") {
      const scoped = readScopedProviderHistory(entry.providers, effectiveProvider);
      if (!scoped || (scoped.calls === 0 && scoped.inputTokens === 0 && scoped.outputTokens === 0)) continue;
      registerProvider(effectiveProvider);
      if (scoped.estimatedCostUsd !== undefined) hasMeasuredCost = true;
      const tokens = scoped.inputTokens + scoped.outputTokens;
      segments.push({
        provider: effectiveProvider,
        label: locale === "en" ? PROVIDER_LABELS[effectiveProvider].enLabel : PROVIDER_LABELS[effectiveProvider].label,
        color: PROVIDER_BRAND_COLORS[effectiveProvider],
        inputTokens: scoped.inputTokens,
        outputTokens: scoped.outputTokens,
        tokens,
        costUsd: scoped.estimatedCostUsd ?? null,
        calls: scoped.calls,
        failures: scoped.failures,
      });
      dayMap.set(entry.day, {
        day: entry.day,
        shortLabel: entry.day.slice(5).replace("-", "/"),
        inputTokens: scoped.inputTokens,
        outputTokens: scoped.outputTokens,
        totalTokens: tokens,
        calls: scoped.calls,
        failures: scoped.failures,
        estimatedCostUsd: scoped.estimatedCostUsd ?? 0,
        isToday: false,
        segments,
      });
    } else {
      if (entry.estimatedCostUsd !== undefined) hasMeasuredCost = true;
      if (entry.providers && Object.keys(entry.providers).length > 0) {
        const merged = new Map<
          Exclude<ProviderScopeId, "all">,
          { input: number; output: number; calls: number; failures: number; costUsd: number; hasCost: boolean }
        >();
        for (const [rawKey, stats] of Object.entries(entry.providers)) {
          if (!stats) continue;
          const id = normalizeProviderId(rawKey);
          const tok = stats.inputTokens + stats.outputTokens;
          if (tok <= 0 && stats.calls <= 0) continue;
          const hasStatCost = stats.estimatedCostUsd !== undefined;
          if (hasStatCost) hasMeasuredCost = true;
          const prev = merged.get(id);
          if (prev) {
            prev.input += stats.inputTokens;
            prev.output += stats.outputTokens;
            prev.calls += stats.calls;
            prev.failures += stats.failures;
            prev.costUsd += stats.estimatedCostUsd ?? 0;
            prev.hasCost = prev.hasCost || hasStatCost;
          } else {
            merged.set(id, {
              input: stats.inputTokens,
              output: stats.outputTokens,
              calls: stats.calls,
              failures: stats.failures,
              costUsd: stats.estimatedCostUsd ?? 0,
              hasCost: hasStatCost,
            });
          }
        }
        for (const [id, stats] of merged.entries()) {
          registerProvider(id);
          segments.push({
            provider: id,
            label: locale === "en" ? PROVIDER_LABELS[id].enLabel : PROVIDER_LABELS[id].label,
            color: PROVIDER_BRAND_COLORS[id],
            inputTokens: stats.input,
            outputTokens: stats.output,
            tokens: stats.input + stats.output,
            costUsd: stats.hasCost ? stats.costUsd : null,
            calls: stats.calls,
            failures: stats.failures,
          });
        }
      } else if (entry.inputTokens + entry.outputTokens > 0 || entry.calls > 0) {
        registerProvider("other");
        segments.push({
          provider: "other",
          label: locale === "en" ? PROVIDER_LABELS.other.enLabel : PROVIDER_LABELS.other.label,
          color: PROVIDER_BRAND_COLORS.other,
          inputTokens: entry.inputTokens,
          outputTokens: entry.outputTokens,
          tokens: entry.inputTokens + entry.outputTokens,
          costUsd: entry.estimatedCostUsd ?? null,
          calls: entry.calls,
          failures: entry.failures,
        });
      }
      dayMap.set(entry.day, {
        day: entry.day,
        shortLabel: entry.day.slice(5).replace("-", "/"),
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        totalTokens: entry.inputTokens + entry.outputTokens,
        calls: entry.calls,
        failures: entry.failures,
        estimatedCostUsd: entry.estimatedCostUsd ?? 0,
        isToday: false,
        segments,
      });
    }
  }

  // Merge live today from observed models with honest per-provider cost attribution
  const scopedTodayModels = effectiveProvider === "all"
    ? models
    : models.filter((m) => inferProvider(m.label, m.source) === effectiveProvider);
  if (scopedTodayModels.length > 0) {
    const byProv = new Map<
      Exclude<ProviderScopeId, "all">,
      { input: number; output: number; calls: number; failures: number; models: ModelUsage[] }
    >();
    let tIn = 0, tOut = 0, tCalls = 0, tFail = 0;
    for (const m of scopedTodayModels) {
      const id = inferProvider(m.label, m.source);
      const inp = m.metered ? m.inputTokens : 0;
      const out = m.metered ? m.outputTokens : 0;
      tIn += inp;
      tOut += out;
      tCalls += m.calls;
      tFail += m.failures;
      const prev = byProv.get(id);
      if (prev) {
        prev.input += inp;
        prev.output += out;
        prev.calls += m.calls;
        prev.failures += m.failures;
        prev.models.push(m);
      } else {
        byProv.set(id, { input: inp, output: out, calls: m.calls, failures: m.failures, models: [m] });
      }
    }
    const totalTodayTok = tIn + tOut;
    const segments: HistoryStackSegment[] = [];
    let exactTodayCostSum = 0;
    let hasExactTodayCost = false;
    const provCosts = new Map<Exclude<ProviderScopeId, "all">, number | null>();
    for (const [id, stats] of byProv.entries()) {
      const summary = summarizeUsageCost(stats.models, telemetry, pricing);
      const provUsd = summary.allLocalFree ? 0 : summary.totalEstimatedUsd;
      provCosts.set(id, provUsd);
      if (provUsd !== null) {
        exactTodayCostSum += provUsd;
        hasExactTodayCost = true;
      }
    }
    const costScale =
      !pricing && !telemetry && todayCostUsd !== null && exactTodayCostSum > 0
        ? todayCostUsd / exactTodayCostSum
        : 1;
    const nonLocalTok = [...byProv.entries()].reduce((sum, [, stats]) => {
      const isLocalOnly = stats.models.every((m) => m.source?.location === "local");
      return isLocalOnly ? sum : sum + stats.input + stats.output;
    }, 0);
    for (const [id, stats] of byProv.entries()) {
      const tok = stats.input + stats.output;
      if (tok <= 0 && stats.calls <= 0) continue;
      registerProvider(id);
      const exactCost = provCosts.get(id);
      let segCost: number | null = null;
      if (exactCost !== undefined && exactCost !== null) {
        segCost = Number((exactCost * costScale).toFixed(6));
      } else if (!hasExactTodayCost && todayCostUsd !== null) {
        const isLocalOnly = stats.models.every((m) => m.source?.location === "local");
        if (isLocalOnly) {
          segCost = 0;
        } else {
          const denom = nonLocalTok > 0 ? nonLocalTok : totalTodayTok;
          const ratio = denom > 0 ? tok / denom : tCalls > 0 ? stats.calls / tCalls : 0;
          segCost = Number((todayCostUsd * ratio).toFixed(6));
        }
      }
      segments.push({
        provider: id,
        label: locale === "en" ? PROVIDER_LABELS[id].enLabel : PROVIDER_LABELS[id].label,
        color: PROVIDER_BRAND_COLORS[id],
        inputTokens: stats.input,
        outputTokens: stats.output,
        tokens: tok,
        costUsd: segCost,
        calls: stats.calls,
        failures: stats.failures,
      });
    }
    if (tCalls > 0 || totalTodayTok > 0) {
      const resolvedTodayCost = todayCostUsd ?? (hasExactTodayCost ? exactTodayCostSum : null);
      if (resolvedTodayCost !== null) hasMeasuredCost = true;
      dayMap.set(effectiveToday, {
        day: effectiveToday,
        shortLabel: effectiveToday.slice(5).replace("-", "/"),
        inputTokens: tIn,
        outputTokens: tOut,
        totalTokens: totalTodayTok,
        calls: tCalls,
        failures: tFail,
        estimatedCostUsd: resolvedTodayCost ?? 0,
        isToday: true,
        segments,
      });
    }
  }

  const days = [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day));

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCalls = 0;
  let totalCost = 0;
  let hasCost = hasMeasuredCost;
  let peakDay: UsageHistorySeries["peakDay"];

  for (const d of days) {
    totalInputTokens += d.inputTokens;
    totalOutputTokens += d.outputTokens;
    totalCalls += d.calls;
    if (d.estimatedCostUsd > 0) {
      totalCost += d.estimatedCostUsd;
      hasCost = true;
    }
    if (!peakDay || d.totalTokens > peakDay.tokens || (d.totalTokens === peakDay.tokens && d.estimatedCostUsd > peakDay.costUsd)) {
      peakDay = { day: d.day, tokens: d.totalTokens, costUsd: d.estimatedCostUsd };
    }
  }

  const scopedRecent = effectiveProvider === "all"
    ? recentCalls
    : recentCalls.filter((c) => inferProvider(c.label, c.source) === effectiveProvider);
  let sumOut = 0;
  let sumMs = 0;
  let peakSpeedTps: number | undefined;
  for (const call of scopedRecent) {
    if (!call.ok || !call.outputTokens || call.durationMs <= 0) continue;
    sumOut += call.outputTokens;
    sumMs += call.durationMs;
    const rate = (call.outputTokens * 1000) / call.durationMs;
    if (peakSpeedTps === undefined || rate > peakSpeedTps) peakSpeedTps = rate;
  }
  const avgSpeedTps = sumMs > 0 && sumOut > 0 ? (sumOut * 1000) / sumMs : undefined;

  return {
    range,
    days,
    providers: [...providerLegendMap.values()],
    totalInputTokens,
    totalOutputTokens,
    totalTokens: totalInputTokens + totalOutputTokens,
    totalCalls,
    totalCostUsd: hasCost ? totalCost : null,
    activeDays: days.length,
    peakDay,
    avgSpeedTps,
    peakSpeedTps,
  };
}

function csvCell(value: string | number): string {
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "0";
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

/** Generate an RFC-4180 UTF-8 CSV (with BOM for Excel/Numbers) of daily usage history. */
export function exportUsageHistoryCsv(series: UsageHistorySeries): string {
  const header = ["date", "provider", "calls", "failures", "input_tokens", "output_tokens", "total_tokens", "estimated_cost_usd"];
  const rows: string[] = [header.join(",")];
  for (const day of series.days) {
    if (day.segments.length > 0) {
      for (const seg of day.segments) {
        rows.push([
          csvCell(day.day),
          csvCell(seg.provider),
          csvCell(seg.calls),
          csvCell(seg.failures),
          csvCell(seg.inputTokens),
          csvCell(seg.outputTokens),
          csvCell(seg.tokens),
          seg.costUsd !== null ? csvCell(Number(seg.costUsd.toFixed(6))) : "",
        ].join(","));
      }
    } else {
      const dayHasCost = day.estimatedCostUsd > 0 || series.totalCostUsd !== null;
      rows.push([
        csvCell(day.day),
        csvCell("all"),
        csvCell(day.calls),
        csvCell(day.failures),
        csvCell(day.inputTokens),
        csvCell(day.outputTokens),
        csvCell(day.totalTokens),
        dayHasCost ? csvCell(Number(day.estimatedCostUsd.toFixed(6))) : "",
      ].join(","));
    }
  }
  return `\uFEFF${rows.join("\n")}\n`;
}
