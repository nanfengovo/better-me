import type {
  DailyUsageHistory,
  ModelTelemetry,
  ModelUsage,
} from "../../services/system-status-client";

export type OverviewRangeId = "all" | "30d" | "7d";

/** Antigravity literary token benchmark (~53,600 tokens per copy of Goethe's Faust). */
export const TOKENS_PER_FAUST = 53_596;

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

export function formatFaustCopies(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  const copies = tokens / TOKENS_PER_FAUST;
  if (copies >= 10) return Math.round(copies).toLocaleString("en-US");
  if (copies >= 1) return copies.toFixed(1).replace(/\.0$/, "");
  if (copies >= 0.01) return copies.toFixed(2);
  return "< 0.01";
}

export function formatModelHumanName(rawLabel: string): string {
  const trimmed = rawLabel.trim();
  if (!trimmed) return "";
  // Strip usage-meter disambiguation suffix (` · provider/location` or ` · provider/location 2`)
  const withoutDisambig = trimmed.replace(/\s·\s[a-z0-9_-]+\/(?:local|cloud|unknown)(?:\s\d+)?$/i, "");
  // Extract inner model slug when prefixed by a runtime channel (`Antigravity · slug`, `ChatGPT · model`, `codex · model`, `Ollama · model`)
  const channelMatch = /^(?:antigravity(?:\s*\([^)]+\))?|chatgpt|codex(?:@[^\s·]+)?|claude-code(?:@[^\s·]+)?|gemini-cli(?:@[^\s·]+)?|opencode(?:@[^\s·]+)?|ollama)\s·\s(.+)$/i.exec(withoutDisambig);
  const candidate = channelMatch ? channelMatch[1]!.trim() : withoutDisambig;
  const lower = candidate.toLowerCase();
  const effortMatch = /^(.*)-(low|medium|high|xhigh)$/.exec(lower);
  const base = effortMatch ? effortMatch[1]! : lower;
  const eff = effortMatch ? effortMatch[2]! : undefined;
  const effDisplay =
    eff === "xhigh"
      ? "Extra High"
      : eff === "high"
        ? "High"
        : eff === "medium"
          ? "Medium"
          : eff === "low"
            ? "Low"
            : undefined;

  const knownNames: Record<string, string> = {
    "gemini-4-neon": "Gemini 4 Neon",
    "gemini-4-carbon": "Gemini 4 Carbon",
    "gemini-4-hydrogen": "Gemini 4 Hydrogen",
    "claude-opus-5-5": "Claude Opus 5.5",
    "claude-sonnet-5-5": "Claude Sonnet 5.5",
    "gemini-pro-orchestrator-neon": "Orchestrator (Neon)",
    "gemini-pro-orchestrator": "Orchestrator (Carbon)",
    codex: "Codex",
    "claude-code": "Claude Code",
    "gemini-cli": "Gemini CLI",
    opencode: "OpenCode",
    antigravity: "Antigravity",
    deepseek: "DeepSeek",
    gemini: "Gemini",
    ollama: "Ollama",
    chatgpt: "ChatGPT",
    openai: "ChatGPT",
    anthropic: "Claude Code",
    claude: "Claude Code",
    "openai-compatible": "OpenAI-compatible",
    other: "Other",
  };
  const prettyBase = knownNames[base];
  if (prettyBase) {
    return effDisplay ? `${prettyBase} (${effDisplay})` : prettyBase;
  }
  return candidate;
}

export type OverviewBentoMetrics = {
  range: OverviewRangeId;
  activeDays: number;
  callsCount: number;
  failuresCount: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  hasMeteredTokens: boolean;
  inputSharePct: number;
  outputSharePct: number;
  cacheHitPct: number | null;
  cachedTokens: number;
  reliabilityPct: number | null;
  topModelLabel: string | null;
  faustCopiesLabel: string;
};

/**
 * Compute deterministic 2x3 Bento Overview KPIs across `all` / `30d` / `7d`
 * strictly from observed local telemetry & daily history without double-counting `todayDay`.
 */
export function computeOverviewBentoMetrics(
  models: readonly ModelUsage[],
  history: readonly DailyUsageHistory[],
  todayDay: string,
  range: OverviewRangeId,
  telemetry?: Record<string, ModelTelemetry>,
): OverviewBentoMetrics {
  const effectiveToday = todayDay || localDayString(new Date());
  const todayDate = parseDayUtc(effectiveToday);
  const cutoffDay =
    range === "7d"
      ? formatDayUtc(addDaysUtc(todayDate, -6))
      : range === "30d"
        ? formatDayUtc(addDaysUtc(todayDate, -29))
        : "";

  let todayInput = 0;
  let todayOutput = 0;
  let todayCalls = 0;
  let todayFailures = 0;
  let todayMetered = false;
  let cachedTokens = 0;
  let topModel: { label: string; weight: number } | null = null;

  for (let i = 0; i < models.length; i++) {
    const m = models[i]!;
    todayCalls += m.calls;
    todayFailures += m.failures;
    const tok = m.metered ? m.inputTokens + m.outputTokens : 0;
    if (m.metered) {
      todayMetered = true;
      todayInput += m.inputTokens;
      todayOutput += m.outputTokens;
    }
    const tel = telemetry?.[m.label];
    if (tel && tel.cachedInputTokens > 0) {
      cachedTokens += tel.cachedInputTokens;
    }
    const weight = tok > 0 ? tok : m.calls;
    if (weight > 0 && (!topModel || weight > topModel.weight)) {
      topModel = { label: m.label, weight };
    }
  }

  let pastInput = 0;
  let pastOutput = 0;
  let pastCalls = 0;
  let pastFailures = 0;
  let activeDays = todayCalls > 0 || todayInput + todayOutput > 0 ? 1 : 0;
  const historicalProviderWeights = new Map<string, number>();

  for (let i = 0; i < history.length; i++) {
    const entry = history[i]!;
    if (entry.day === effectiveToday) continue;
    if (cutoffDay && (entry.day < cutoffDay || entry.day > effectiveToday)) continue;
    const dayTok = entry.inputTokens + entry.outputTokens;
    if (entry.calls > 0 || dayTok > 0) activeDays++;
    pastCalls += entry.calls;
    pastFailures += entry.failures;
    pastInput += entry.inputTokens;
    pastOutput += entry.outputTokens;

    if (entry.providers) {
      for (const [rawProviderId, stats] of Object.entries(entry.providers)) {
        if (!stats) continue;
        const pTok = stats.inputTokens + stats.outputTokens;
        const w = pTok > 0 ? pTok : stats.calls;
        if (w > 0) {
          const normalizedKey = rawProviderId.trim().toLowerCase();
          const bucketKey =
            normalizedKey === "gemini-cli" || normalizedKey === "google"
              ? "gemini"
              : normalizedKey === "claude" || normalizedKey === "anthropic"
                ? "claude-code"
                : normalizedKey === "openai"
                  ? "chatgpt"
                  : normalizedKey || "other";
          historicalProviderWeights.set(bucketKey, (historicalProviderWeights.get(bucketKey) ?? 0) + w);
        }
      }
    }
  }

  // Fall back to historical window provider weights when today has 0 model calls
  if (!topModel && historicalProviderWeights.size > 0) {
    for (const [providerId, weight] of historicalProviderWeights) {
      if (!topModel || weight > topModel.weight) {
        topModel = { label: providerId, weight };
      }
    }
  }

  const inputTokens = pastInput + todayInput;
  const outputTokens = pastOutput + todayOutput;
  const totalTokens = inputTokens + outputTokens;
  const callsCount = pastCalls + todayCalls;
  const failuresCount = pastFailures + todayFailures;
  const hasMeteredTokens = todayMetered || pastInput + pastOutput > 0 || models.length === 0;

  const inputSharePct = totalTokens > 0 ? Math.round((inputTokens / totalTokens) * 100) : 0;
  const outputSharePct = totalTokens > 0 ? Math.max(0, 100 - inputSharePct) : 0;

  const cacheHitPct =
    cachedTokens > 0 && todayInput > 0
      ? Math.min(100, Math.round((cachedTokens / todayInput) * 1000) / 10)
      : null;

  const reliabilityPct =
    callsCount > 0
      ? Math.max(0, Math.min(100, Math.round(((callsCount - failuresCount) / callsCount) * 1000) / 10))
      : null;

  return {
    range,
    activeDays,
    callsCount,
    failuresCount,
    totalTokens,
    inputTokens,
    outputTokens,
    hasMeteredTokens,
    inputSharePct,
    outputSharePct,
    cacheHitPct,
    cachedTokens,
    reliabilityPct,
    topModelLabel: topModel ? formatModelHumanName(topModel.label) : null,
    faustCopiesLabel: formatFaustCopies(totalTokens),
  };
}
