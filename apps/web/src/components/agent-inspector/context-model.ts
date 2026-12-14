import type {
  CareerTaskEvent, CareerTaskEventTrace, CareerTraceCompaction, CareerTraceMemoryRecall,
} from "@better-me/agent-contracts";
import type { Trace } from "./trace-model";

export type Context = NonNullable<CareerTaskEventTrace["context"]>;
export type PartKind = Context["parts"][number]["kind"];

/** Mixed Chinese and English UTF-8 averages roughly three bytes per token. Only used without a count. */
export const BYTES_PER_TOKEN = 3;

/**
 * tokenizer: counted by the runtime tokenizer before the request.
 * estimate: the host estimated tokens before the request.
 * receipt: the provider reported input tokens after the request.
 * bytes: no token count was recorded, so the view derives one from UTF-8 bytes.
 */
export type Counting = "tokenizer" | "estimate" | "receipt" | "bytes";

export function estimateTokens(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.max(1, Math.round(bytes / BYTES_PER_TOKEN));
}

/** Split a total proportionally while keeping the integer sum exact (largest remainder). */
export function apportion(total: number, weights: number[]): number[] {
  const sum = weights.reduce((acc, value) => acc + Math.max(0, value), 0);
  if (!sum || total <= 0) return weights.map(() => 0);
  const raw = weights.map(value => Math.max(0, value) * total / sum);
  const floors = raw.map(Math.floor);
  let left = total - floors.reduce((acc, value) => acc + value, 0);
  const order = raw.map((value, index) => ({ index, rest: value - floors[index]! })).sort((a, b) => b.rest - a.rest);
  for (const { index } of order) {
    if (left <= 0) break;
    floors[index]!++;
    left--;
  }
  return floors;
}

export type UsagePart = { kind: PartKind; tokens: number; bytes: number; beforeBytes: number };

export type RequestUsage = {
  sequence: number;
  event: CareerTaskEvent;
  tokens: number;
  counting: Counting;
  bytes: number;
  beforeBytes: number;
  parts: UsagePart[];
  window?: number;
  inputLimit?: number;
  reply?: number;
  fits?: boolean;
  foldedReplies?: number;
  foldedTurns?: number;
  inputTokens?: number;
  outputTokens?: number;
  compaction?: CareerTraceCompaction;
  memory?: CareerTraceMemoryRecall;
};

export function isEstimated(counting: Counting) {
  return counting !== "tokenizer" && counting !== "receipt";
}

/** Token-first view of one model request. Context may come from the request or its receipt. */
export function requestUsage(request: CareerTaskEvent, receipt?: CareerTaskEventTrace): RequestUsage | undefined {
  const own = request.trace;
  const context = own?.context ?? receipt?.context;
  if (!context) return undefined;
  const budget = context.budget;
  let tokens: number;
  let counting: Counting;
  if (budget?.estimatedInputTokens !== undefined) {
    tokens = budget.estimatedInputTokens;
    counting = budget.counting === "tokenizer" ? "tokenizer" : "estimate";
  } else if (receipt?.inputTokens !== undefined || own?.inputTokens !== undefined) {
    tokens = (receipt?.inputTokens ?? own?.inputTokens)!;
    counting = "receipt";
  } else {
    tokens = estimateTokens(context.afterBytes);
    counting = "bytes";
  }
  const shares = apportion(tokens, context.parts.map(part => part.afterBytes));
  const window = budget?.windowTokens
    ?? (budget?.inputLimit !== undefined && budget.replyTokens !== undefined ? budget.inputLimit + budget.replyTokens : undefined);
  return {
    sequence: request.sequence, event: request, tokens, counting,
    bytes: context.afterBytes, beforeBytes: context.beforeBytes,
    parts: context.parts.map((part, index) => ({ kind: part.kind, tokens: shares[index]!, bytes: part.afterBytes, beforeBytes: part.beforeBytes })),
    window, inputLimit: budget?.inputLimit, reply: budget?.replyTokens, fits: budget?.fits,
    foldedReplies: budget?.foldedReplies, foldedTurns: budget?.foldedTurns,
    inputTokens: receipt?.inputTokens ?? own?.inputTokens, outputTokens: receipt?.outputTokens ?? own?.outputTokens,
    compaction: own?.compaction ?? receipt?.compaction,
    memory: own?.memory ?? receipt?.memory,
  };
}

/** Usage for every model request in a projected trace, in order. */
export function traceUsage(trace: Pick<Trace, "requests" | "byId">): RequestUsage[] {
  return trace.requests.flatMap(request => {
    const usage = requestUsage(request, trace.byId.get(request.sequence)?.result?.trace);
    return usage ? [usage] : [];
  });
}

export type GaugeSegment = { kind: PartKind; tokens: number; percent: number };

export type WindowGauge = {
  /** What the percentage is relative to. */
  basis: "window" | "limit" | "used";
  scale: number;
  used: number;
  percent: number;
  segments: GaugeSegment[];
  free: number;
  reply: number;
  replyPercent: number;
  limitPercent?: number;
  overflow: number;
};

/** A window gauge always states its denominator: model window, input limit or (failing both) the used amount. */
export function windowGauge(usage: RequestUsage): WindowGauge {
  const reply = usage.window !== undefined ? usage.reply ?? 0 : 0;
  const basis = usage.window ? "window" : usage.inputLimit ? "limit" : "used";
  const denominator = usage.window || usage.inputLimit || Math.max(1, usage.tokens);
  const scale = Math.max(denominator, usage.tokens + reply, 1);
  const pct = (value: number) => value * 100 / scale;
  return {
    basis, scale, used: usage.tokens,
    percent: usage.tokens * 100 / denominator,
    segments: usage.parts.filter(part => part.tokens > 0).map(part => ({ kind: part.kind, tokens: part.tokens, percent: pct(part.tokens) })),
    free: Math.max(0, denominator - usage.tokens - reply),
    reply, replyPercent: pct(reply),
    limitPercent: usage.inputLimit !== undefined && basis === "window" ? pct(usage.inputLimit) : undefined,
    overflow: Math.max(0, usage.tokens - (usage.inputLimit ?? (denominator - reply))),
  };
}

export type SeriesBar = {
  sequence: number;
  total: number;
  delta: number;
  parts: { kind: PartKind; value: number }[];
  compaction: boolean;
  memory: boolean;
  largest: boolean;
  estimated: boolean;
};

/** One bar per request. Delta compares each category with the previous request. */
export function requestSeries(usages: RequestUsage[], mode: "total" | "delta"): SeriesBar[] {
  const bars = usages.map((usage, index) => {
    const previous = usages[index - 1];
    const before = new Map(previous?.parts.map(part => [part.kind, part.tokens]));
    const kinds = [...new Set([...usage.parts.map(part => part.kind), ...(previous?.parts.map(part => part.kind) ?? [])])];
    const now = new Map(usage.parts.map(part => [part.kind, part.tokens]));
    return {
      sequence: usage.sequence, total: usage.tokens, delta: usage.tokens - (previous?.tokens ?? 0),
      parts: mode === "total" ? usage.parts.map(part => ({ kind: part.kind, value: part.tokens }))
        : kinds.map(kind => ({ kind, value: (now.get(kind) ?? 0) - (before.get(kind) ?? 0) })).filter(part => part.value !== 0),
      compaction: !!usage.compaction || usage.beforeBytes > usage.bytes || !!usage.foldedReplies,
      memory: !!usage.memory?.recalled,
      largest: false,
      estimated: isEstimated(usage.counting),
    };
  });
  let best = -1;
  for (let i = bars.length > 1 ? 1 : 0; i < bars.length; i++) {
    if (bars[i]!.delta > 0 && (best < 0 || bars[i]!.delta > bars[best]!.delta)) best = i;
  }
  if (best >= 0) bars[best]!.largest = true;
  return bars;
}

/** Token figure for the context at or just before a sequence; zero before the first request. */
export function tokensAt(usages: RequestUsage[], sequence: number): RequestUsage | undefined {
  let found: RequestUsage | undefined;
  for (const usage of usages) {
    if (usage.sequence > sequence) break;
    found = usage;
  }
  return found;
}

export function compactNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 10_000) return `${Math.round(value / 1000)}k`;
  if (abs >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}
