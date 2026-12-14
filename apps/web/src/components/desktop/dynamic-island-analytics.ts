import type {
  AccountBudgetSnapshot,
  DailyUsageHistory,
  ModelUsage,
  StatusItem,
} from "../../services/system-status-client";

export type ProviderScopeId =
  | "all"
  | "codex"
  | "claude-code"
  | "opencode"
  | "antigravity"
  | "deepseek"
  | "gemini"
  | "ollama"
  | "chatgpt"
  | "other";

export type ProviderScope = {
  id: ProviderScopeId;
  label: string;
  enLabel: string;
  iconId: string;
  count: number;
};

export type TokenRollups = {
  todayTokens: number;
  last30dTokens: number;
  cumulativeTokens: number;
  last30dCostUsd: number | null;
  todayCostUsdFromHistory: number | null;
};

export type QuotaSummary = {
  mode: "budgeted" | "unlimited";
  remainingPct: number;
  usedPct: number;
  usedLabel: string;
  resetLabel: string;
  tone: "emerald" | "amber" | "coral";
  maxCalls: number | null;
  usedCalls: number;
  remainingCalls: number | null;
};

export type SparklineBar = {
  day: string;
  label: string;
  costUsd: number;
  tokens: number;
  heightPct: number;
  active: boolean;
  isToday: boolean;
};

export type HeatmapMode = "daily" | "weekly" | "cumulative";

export type HeatmapCell = {
  day: string;
  tokens: number;
  calls: number;
  level: 0 | 1 | 2 | 3 | 4;
  future: boolean;
};

export type HeatmapMonthTick = {
  weekIndex: number;
  label: string;
};

export type TokenHeatmapData = {
  columns: HeatmapCell[][];
  monthTicks: HeatmapMonthTick[];
  maxValue: number;
  activeDays: number;
  totalTokens: number;
};

const PROVIDER_META: Record<Exclude<ProviderScopeId, "all">, { label: string; enLabel: string; iconId: string }> = {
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

const PROVIDER_ORDER: Array<Exclude<ProviderScopeId, "all">> = [
  "codex",
  "claude-code",
  "opencode",
  "antigravity",
  "deepseek",
  "gemini",
  "chatgpt",
  "ollama",
  "other",
];

function parseDayUtc(day: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return new Date();
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const date = Number(match[3]);
  return new Date(Date.UTC(year, month, date));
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

export type ScopedHistoryProjection = {
  entries: DailyUsageHistory[];
  hasLegacyUnattributedDays: boolean;
};

/** Host dispatch provenance wins. Only use names for legacy records and CLI identities. */
export function inferProviderKey(label: string, source?: ModelUsage["source"]): Exclude<ProviderScopeId, "all"> {
  if (source) return PROVIDER_ORDER.find(key => key === source.provider) ?? "other";
  const normalized = label.trim().toLowerCase();
  if (!normalized) return "other";
  if (normalized.startsWith("chatgpt")) return "chatgpt";
  if (normalized.startsWith("antigravity")) return "antigravity";
  if (normalized.includes("codex") || normalized.includes("o3") || normalized.includes("o4-")) return "codex";
  if (normalized.includes("claude") || normalized.includes("anthropic")) return "claude-code";
  if (normalized.includes("opencode")) return "opencode";
  if (normalized.includes("antigravity")) return "antigravity";
  if (normalized.includes("deepseek")) return "deepseek";
  if (normalized.includes("gemini") || normalized.includes("googleapis.com")) return "gemini";
  if (normalized.includes("local:") || normalized.includes("ollama") || normalized.includes("llama") || normalized.includes("qwen")) {
    return "ollama";
  }
  if (normalized.includes("chatgpt") || normalized.includes("gpt-") || normalized.includes("openai")) return "chatgpt";
  return "other";
}

/** Normalize persisted `history[].providers` keys to canonical `ProviderScopeId` buckets. */
export function normalizeProviderHistoryKey(raw: string): Exclude<ProviderScopeId, "all"> {
  const key = raw.trim().toLowerCase();
  if (!key) return "other";
  if ((PROVIDER_ORDER as readonly string[]).includes(key)) {
    return key as Exclude<ProviderScopeId, "all">;
  }
  if (key === "gemini-cli" || key === "google") return "gemini";
  if (key === "claude" || key === "anthropic") return "claude-code";
  if (key === "openai") return "chatgpt";
  return "other";
}

export type NormalizedProviderDailyStats = {
  calls: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd?: number;
};

/**
 * Sum all entries in `entry.providers` that normalize to `targetProvider`
 * (e.g. `"openai-compatible"` and `"other"` both roll up into `"other"`).
 */
export function readScopedProviderHistory(
  providers: DailyUsageHistory["providers"],
  targetProvider: Exclude<ProviderScopeId, "all">,
): NormalizedProviderDailyStats | undefined {
  if (!providers) return undefined;
  let matched = false;
  let calls = 0;
  let failures = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costSum = 0;
  let hasMeasuredCost = false;
  for (const [rawKey, stats] of Object.entries(providers)) {
    if (!stats || normalizeProviderHistoryKey(rawKey) !== targetProvider) continue;
    matched = true;
    calls += stats.calls;
    failures += stats.failures;
    inputTokens += stats.inputTokens;
    outputTokens += stats.outputTokens;
    if (stats.estimatedCostUsd !== undefined) {
      costSum += stats.estimatedCostUsd;
      hasMeasuredCost = true;
    }
  }
  if (!matched) return undefined;
  return {
    calls,
    failures,
    inputTokens,
    outputTokens,
    ...(hasMeasuredCost ? { estimatedCostUsd: Number(costSum.toFixed(6)) } : {}),
  };
}

/**
 * Project daily usage history to a single provider bucket without mixing legacy account-wide totals.
 * Entries recorded with per-provider breakdown (`entry.providers`) filter cleanly; older entries without
 * `providers` are omitted from single-provider charts and flagged via `hasLegacyUnattributedDays`.
 */
export function projectHistoryForProvider(
  history: readonly DailyUsageHistory[],
  provider: ProviderScopeId,
  todayDay = "",
): ScopedHistoryProjection {
  if (provider === "all") {
    return { entries: [...history], hasLegacyUnattributedDays: false };
  }
  const entries: DailyUsageHistory[] = [];
  let hasLegacyUnattributedDays = false;
  for (let i = 0; i < history.length; i++) {
    const entry = history[i]!;
    if (entry.providers) {
      const scoped = readScopedProviderHistory(entry.providers, provider);
      if (scoped && (scoped.calls > 0 || scoped.inputTokens > 0 || scoped.outputTokens > 0)) {
        entries.push({
          day: entry.day,
          calls: scoped.calls,
          failures: scoped.failures,
          inputTokens: scoped.inputTokens,
          outputTokens: scoped.outputTokens,
          ...(scoped.estimatedCostUsd !== undefined ? { estimatedCostUsd: scoped.estimatedCostUsd } : {}),
        });
      }
    } else if (entry.day !== todayDay && (entry.calls > 0 || entry.inputTokens > 0 || entry.outputTokens > 0)) {
      hasLegacyUnattributedDays = true;
    }
  }
  return { entries, hasLegacyUnattributedDays };
}

/** Brand icon id for a model label or runtime id, without assembling filter scopes. */
export function providerIconId(label: string, source?: ModelUsage["source"]): string {
  return PROVIDER_META[inferProviderKey(label, source)].iconId;
}

/** Build ordered provider filter scopes strictly from observed models, available CLI runtimes, and attributed history. */
export function buildProviderScopes(
  models: readonly ModelUsage[],
  serviceRows: readonly StatusItem[],
  history: readonly DailyUsageHistory[] = [],
): ProviderScope[] {
  const counts = new Map<Exclude<ProviderScopeId, "all">, number>();
  for (let i = 0; i < models.length; i++) {
    const key = inferProviderKey(models[i]!.label, models[i]!.source);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (let i = 0; i < serviceRows.length; i++) {
    const row = serviceRows[i]!;
    if (!row.id.startsWith("runtime:")) continue;
    const rawId = row.inspector?.runtimeId ?? row.id.slice("runtime:".length);
    const key = inferProviderKey(rawId || row.label);
    if (!counts.has(key)) counts.set(key, 0);
  }
  for (let i = 0; i < history.length; i++) {
    const providers = history[i]!.providers;
    if (!providers) continue;
    for (const [rawKey, stats] of Object.entries(providers)) {
      if (!stats || (stats.calls <= 0 && stats.inputTokens <= 0 && stats.outputTokens <= 0)) continue;
      const key = normalizeProviderHistoryKey(rawKey);
      if (!counts.has(key)) counts.set(key, 0);
    }
  }

  const scopes: ProviderScope[] = [
    { id: "all", label: "总览", enLabel: "Overview", iconId: "all", count: models.length },
  ];
  for (let i = 0; i < PROVIDER_ORDER.length; i++) {
    const id = PROVIDER_ORDER[i]!;
    if (!counts.has(id)) continue;
    const meta = PROVIDER_META[id];
    scopes.push({
      id,
      label: meta.label,
      enLabel: meta.enLabel,
      iconId: meta.iconId,
      count: counts.get(id) ?? 0,
    });
  }
  return scopes;
}

/** Compute today, rolling 30-day, and cumulative token/cost rollups without double-counting today. */
export function computeTokenRollups(
  models: readonly ModelUsage[],
  history: readonly DailyUsageHistory[],
  todayDay: string,
  liveTodayCostUsd: number | null = null,
): TokenRollups {
  let todayTokens = 0;
  for (let i = 0; i < models.length; i++) {
    const m = models[i]!;
    if (m.metered) todayTokens += m.inputTokens + m.outputTokens;
  }

  const effectiveToday = todayDay || localDayString(new Date());
  const cutoff30 = formatDayUtc(addDaysUtc(parseDayUtc(effectiveToday), -29));

  let pastCumulativeTokens = 0;
  let past30dTokens = 0;
  let past30dCostUsd = 0;
  let hasPastCost = false;
  let todayCostUsdFromHistory: number | null = null;

  for (let i = 0; i < history.length; i++) {
    const entry = history[i]!;
    const dayTokens = entry.inputTokens + entry.outputTokens;
    if (entry.day === effectiveToday) {
      if (entry.estimatedCostUsd !== undefined) todayCostUsdFromHistory = entry.estimatedCostUsd;
      continue;
    }
    pastCumulativeTokens += dayTokens;
    if (entry.day >= cutoff30 && entry.day <= effectiveToday) {
      past30dTokens += dayTokens;
      if (entry.estimatedCostUsd !== undefined) {
        past30dCostUsd += entry.estimatedCostUsd;
        hasPastCost = true;
      }
    }
  }

  const resolvedTodayCost = liveTodayCostUsd ?? todayCostUsdFromHistory;
  const last30dCostUsd = resolvedTodayCost !== null || hasPastCost
    ? (resolvedTodayCost ?? 0) + past30dCostUsd
    : null;

  return {
    todayTokens,
    last30dTokens: past30dTokens + todayTokens,
    cumulativeTokens: pastCumulativeTokens + todayTokens,
    last30dCostUsd,
    todayCostUsdFromHistory,
  };
}

/**
 * Summarize the account dispatch cap, or an honest unlimited fallback, plus the countdown to local midnight.
 * Admission counts are authoritative when present. Observed calls are labeled as observations and never stand in for admission.
 * A null or absent daily cap means that layer is not set.
 */
export function computeQuotaSummary(
  budget: AccountBudgetSnapshot | undefined,
  totalCalls: number,
  now: Date,
  locale: string,
): QuotaSummary {
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  const diffMinutes = Math.max(0, Math.round((nextMidnight.getTime() - now.getTime()) / 60_000));
  const hoursLeft = Math.floor(diffMinutes / 60);
  const minsLeft = diffMinutes % 60;
  const resetLabel = locale === "zh"
    ? `${hoursLeft}小时${minsLeft}分后重置`
    : `Resets in ${hoursLeft}h ${minsLeft}m`;

  const maxCalls = budget?.maxCallsPerDay ?? null;
  const admittedCalls = budget?.admittedCalls;
  const usedCalls = admittedCalls !== undefined ? admittedCalls : totalCalls;

  if (maxCalls !== null && maxCalls > 0) {
    const remainingCalls = budget?.remainingCalls ?? Math.max(0, maxCalls - usedCalls);
    const remainingPct = Math.max(0, Math.min(100, Math.round((remainingCalls / maxCalls) * 100)));
    const usedPct = Math.max(0, Math.min(100, 100 - remainingPct));
    const tone: QuotaSummary["tone"] = remainingPct <= 10 ? "coral" : remainingPct <= 25 ? "amber" : "emerald";
    return {
      mode: "budgeted",
      remainingPct,
      usedPct,
      usedLabel: locale === "zh" ? `已使用 ${usedPct}%` : `${usedPct}% used`,
      resetLabel,
      tone,
      maxCalls,
      usedCalls,
      remainingCalls,
    };
  }

  const observedOnly = admittedCalls === undefined;
  return {
    mode: "unlimited",
    remainingPct: 100,
    usedPct: 0,
    usedLabel: observedOnly
      ? (locale === "zh" ? `今日观测 ${usedCalls} 次` : `${usedCalls} observed today`)
      : (locale === "zh" ? `今日已用 ${usedCalls} 次` : `${usedCalls} calls today`),
    resetLabel: locale === "zh" ? `${resetLabel} · 无上限` : `${resetLabel} · Unlimited`,
    tone: "emerald",
    maxCalls: null,
    usedCalls,
    remainingCalls: null,
  };
}

/** Build a trailing N-day bar chart series for Cost Estimation without inventing missing days. */
export function buildCostSparkline(
  history: readonly DailyUsageHistory[],
  todayDay: string,
  todayCostUsd: number,
  todayTokens: number,
  barsCount = 18,
): SparklineBar[] {
  const effectiveToday = todayDay || localDayString(new Date());
  const todayDate = parseDayUtc(effectiveToday);
  const byDay = new Map<string, DailyUsageHistory>();
  for (let i = 0; i < history.length; i++) {
    byDay.set(history[i]!.day, history[i]!);
  }

  const raw: Array<{ day: string; label: string; costUsd: number; tokens: number; isToday: boolean }> = [];
  let maxSignal = 0;
  const useCostMetric = todayCostUsd > 0 || history.some(h => (h.estimatedCostUsd ?? 0) > 0);

  for (let offset = barsCount - 1; offset >= 0; offset--) {
    const date = addDaysUtc(todayDate, -offset);
    const day = formatDayUtc(date);
    const isToday = day === effectiveToday;
    const hist = byDay.get(day);
    const costUsd = isToday ? todayCostUsd : (hist?.estimatedCostUsd ?? 0);
    const tokens = isToday ? todayTokens : ((hist?.inputTokens ?? 0) + (hist?.outputTokens ?? 0));
    const signal = useCostMetric ? costUsd : tokens;
    if (signal > maxSignal) maxSignal = signal;
    raw.push({
      day,
      label: `${date.getUTCMonth() + 1}/${date.getUTCDate()}`,
      costUsd,
      tokens,
      isToday,
    });
  }

  return raw.map((item) => {
    const signal = useCostMetric ? item.costUsd : item.tokens;
    const active = signal > 0;
    const heightPct = !active || maxSignal <= 0
      ? 12
      : Math.max(20, Math.min(100, Math.round((signal / maxSignal) * 100)));
    return {
      ...item,
      heightPct,
      active,
    };
  });
}

function quantizeLevel(value: number, maxValue: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || maxValue <= 0) return 0;
  const ratio = value / maxValue;
  if (ratio >= 0.75) return 4;
  if (ratio >= 0.45) return 3;
  if (ratio >= 0.2) return 2;
  return 1;
}

/** Build a 7xN contribution heatmap across daily, rolling-weekly, or cumulative modes. */
export function buildTokenHeatmap(
  history: readonly DailyUsageHistory[],
  todayDay: string,
  todayTokens: number,
  todayCalls: number,
  mode: HeatmapMode,
  locale: string,
  weeks = 22,
): TokenHeatmapData {
  const effectiveToday = todayDay || localDayString(new Date());
  const todayDate = parseDayUtc(effectiveToday);
  const byDay = new Map<string, DailyUsageHistory>();
  for (let i = 0; i < history.length; i++) {
    byDay.set(history[i]!.day, history[i]!);
  }

  // Align grid so the final column ends cleanly in the week containing todayDate (Sunday..Saturday).
  const todayDow = todayDate.getUTCDay();
  const gridStart = addDaysUtc(todayDate, -((weeks - 1) * 7 + todayDow));

  const flatDays: Array<{ day: string; tokens: number; calls: number; date: Date; future: boolean }> = [];
  for (let w = 0; w < weeks; w++) {
    for (let r = 0; r < 7; r++) {
      const date = addDaysUtc(gridStart, w * 7 + r);
      const day = formatDayUtc(date);
      const future = day > effectiveToday;
      const isToday = day === effectiveToday;
      const hist = byDay.get(day);
      const tokens = future ? 0 : isToday ? todayTokens : ((hist?.inputTokens ?? 0) + (hist?.outputTokens ?? 0));
      const calls = future ? 0 : isToday ? todayCalls : (hist?.calls ?? 0);
      flatDays.push({ day, tokens, calls, date, future });
    }
  }

  const values = new Array<number>(flatDays.length).fill(0);
  if (mode === "daily") {
    for (let i = 0; i < flatDays.length; i++) {
      const item = flatDays[i]!;
      values[i] = item.tokens > 0 ? item.tokens : item.calls;
    }
  } else if (mode === "weekly") {
    for (let w = 0; w < weeks; w++) {
      let weekTotal = 0;
      for (let r = 0; r < 7; r++) {
        const idx = w * 7 + r;
        const item = flatDays[idx]!;
        weekTotal += item.tokens > 0 ? item.tokens : item.calls;
      }
      for (let r = 0; r < 7; r++) {
        const idx = w * 7 + r;
        values[idx] = flatDays[idx]!.future ? 0 : weekTotal;
      }
    }
  } else {
    let running = 0;
    for (let i = 0; i < flatDays.length; i++) {
      const item = flatDays[i]!;
      if (item.future) {
        values[i] = 0;
      } else {
        running += item.tokens > 0 ? item.tokens : item.calls;
        values[i] = running;
      }
    }
  }

  let maxValue = 0;
  for (let i = 0; i < values.length; i++) {
    if (values[i]! > maxValue) maxValue = values[i]!;
  }

  const columns: HeatmapCell[][] = [];
  const monthTicks: HeatmapMonthTick[] = [];
  let lastMonth = -1;
  let activeDays = 0;
  let totalTokens = 0;
  const enMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  for (let w = 0; w < weeks; w++) {
    const col: HeatmapCell[] = [];
    let tickMonth: number | null = null;
    for (let r = 0; r < 7; r++) {
      const idx = w * 7 + r;
      const item = flatDays[idx]!;
      if (!item.future) {
        if (item.tokens > 0 || item.calls > 0) activeDays++;
        totalTokens += item.tokens;
        const m = item.date.getUTCMonth();
        if (tickMonth === null && (r === 0 || item.date.getUTCDate() === 1) && m !== lastMonth) {
          tickMonth = m;
        }
      }
      col.push({
        day: item.day,
        tokens: item.tokens,
        calls: item.calls,
        future: item.future,
        level: item.future ? 0 : quantizeLevel(values[idx]!, maxValue),
      });
    }
    if (tickMonth !== null) {
      lastMonth = tickMonth;
      const prevTick = monthTicks[monthTicks.length - 1];
      if ((w > 0 || weeks <= 12) && (!prevTick || w - prevTick.weekIndex >= 2)) {
        monthTicks.push({
          weekIndex: w,
          label: locale === "zh" ? `${tickMonth + 1}月` : enMonths[tickMonth]!,
        });
      }
    }
    columns.push(col);
  }

  return { columns, monthTicks, maxValue, activeDays, totalTokens };
}

export {
  TOKENS_PER_FAUST,
  computeOverviewBentoMetrics,
  formatFaustCopies,
  formatModelHumanName,
  type OverviewBentoMetrics,
  type OverviewRangeId,
} from "./dynamic-island-bento-metrics";

export {
  PROVIDER_BRAND_COLORS,
  buildProviderOverviewCards,
  buildUsageHistorySeries,
  computeSourceShares,
  computeTokenHorizons,
  exportUsageHistoryCsv,
  type HistoryChartDay,
  type HistoryMetricId,
  type HistoryRangeId,
  type HistoryStackSegment,
  type ProviderOverviewCard,
  type ShareRangeId,
  type SourceShareBreakdown,
  type SourceShareItem,
  type TokenHorizons,
  type UsageHistorySeries,
} from "./dynamic-island-overview-analytics";
