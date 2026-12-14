/** Per-owner usage observed at the Host's model-dispatch boundaries.
 * Tokens come only from provider usage reports; runtimes without one stay
 * `metered: false` instead of being estimated. Resets daily counters at local
 * midnight while preserving a 180-day rolling daily summary in private JSON. */
import { estimateModelCost, summarizeUsageCost, type PricingCatalogSnapshot } from "@better-me/core";
import fsSync from "node:fs";
import { z } from "zod";
import { writePrivateJson } from "../identity/private-json.js";
import type { AccountModelBudget } from "./account-dispatch.js";

const usageSource = z.object({
  provider: z.string().min(1).max(40), location: z.enum(["local", "cloud", "unknown"]),
}).strict();
type ModelUsageSource = z.infer<typeof usageSource>;
type ActiveModelCall = { label: string; startedAt: string; source?: ModelUsageSource };
export type ModelUsageEntry = {
  source?: ModelUsageSource;
  label: string; kind: "model" | "chatgpt" | "native";
  calls: number; failures: number; metered: boolean;
  inputTokens: number; outputTokens: number; lastAt: string;
};
export type ModelTelemetryEntry = {
  totalDurationMs: number;
  lastDurationMs: number;
  cachedInputTokens: number;
};
export type RecentModelCallEntry = {
  source?: ModelUsageSource;
  at: string;
  label: string;
  kind: "model" | "chatgpt" | "native";
  ok: boolean;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
};
export type ProviderDailyUsageEntry = {
  calls: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd?: number;
};
export type DailyUsageHistoryEntry = {
  day: string;
  estimatedCostUsd?: number;
  calls: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  providers?: Record<string, ProviderDailyUsageEntry>;
};
export type ModelUsageSnapshot = {
  day: string; since: string;
  models: ModelUsageEntry[];
  active: ActiveModelCall[];
  telemetry?: Record<string, ModelTelemetryEntry>;
  recentCalls?: RecentModelCallEntry[];
  history?: DailyUsageHistoryEntry[];
};
export type ProviderTokenUsage = { inputTokens: number; outputTokens: number; cachedInputTokens?: number };

const MAX_MODELS = 32;
const MAX_ACTIVE = 16;
const MAX_RECENT_CALLS = 15;
const MAX_HISTORY_DAYS = 180;
const localDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const persistedEntrySchema = z.object({
  source: usageSource.optional(),
  label: z.string().min(1).max(120),
  kind: z.enum(["model", "chatgpt", "native"]),
  calls: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  metered: z.boolean(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  lastAt: z.string(),
}).strict();

const persistedTelemetrySchema = z.object({
  totalDurationMs: z.number().int().nonnegative(),
  lastDurationMs: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
}).strict();

const persistedRecentCallSchema = z.object({
  source: usageSource.optional(),
  at: z.string(),
  label: z.string().min(1).max(120),
  kind: z.enum(["model", "chatgpt", "native"]),
  ok: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
}).strict();

const persistedProviderDailySchema = z.object({
  estimatedCostUsd: z.number().nonnegative().optional(),
  calls: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
}).strict();

const persistedHistorySchema = z.object({
  estimatedCostUsd: z.number().nonnegative().optional(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  calls: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  providers: z.record(z.string().min(1).max(40), persistedProviderDailySchema).optional(),
}).strict();

export function inferUsageProviderKey(label: string): string {
  const normalized = label.trim().toLowerCase();
  if (!normalized) return "other";
  if (normalized.startsWith("antigravity") || normalized.includes("antigravity")) return "antigravity";
  if (normalized.startsWith("chatgpt")) return "chatgpt";
  if (normalized.startsWith("codex") || normalized.includes("codex")) return "codex";
  if (normalized.startsWith("claude-code") || normalized.includes("claude") || normalized.includes("anthropic")) return "claude-code";
  if (normalized.startsWith("opencode") || normalized.includes("opencode")) return "opencode";
  if (normalized.startsWith("gemini-cli")) return "gemini";
  if (normalized.includes("deepseek")) return "deepseek";
  if (normalized.includes("gemini") || normalized.includes("googleapis.com")) return "gemini";
  if (normalized.includes("local:") || normalized.includes("ollama") || normalized.includes("llama") || normalized.includes("qwen")) {
    return "ollama";
  }
  if (/^(?:opus|sonnet|haiku)(?:-(?:low|medium|high|xhigh))?$/.test(normalized)) return "claude-code";
  if (normalized.includes("o3") || normalized.includes("o4-")) return "codex";
  if (normalized.includes("chatgpt") || normalized.includes("gpt-") || normalized.includes("openai")) return "chatgpt";
  return "other";
}

function buildProviderHistoryBreakdown(
  models: readonly ModelUsageEntry[],
  telemetry: Readonly<Record<string, ModelTelemetryEntry>> | undefined,
  catalog?: PricingCatalogSnapshot,
): Record<string, ProviderDailyUsageEntry> | undefined {
  if (!models.length) return undefined;
  const grouped = new Map<string, ModelUsageEntry[]>();
  for (const model of models) {
    const key = model.source?.provider ?? inferUsageProviderKey(model.label);
    const list = grouped.get(key);
    if (list) list.push(model);
    else grouped.set(key, [model]);
  }
  const result: Record<string, ProviderDailyUsageEntry> = {};
  for (const [provider, bucket] of grouped.entries()) {
    let calls = 0, failures = 0, inputTokens = 0, outputTokens = 0;
    for (const model of bucket) {
      calls += model.calls;
      failures += model.failures;
      inputTokens += model.inputTokens;
      outputTokens += model.outputTokens;
    }
    const { totalEstimatedUsd } = summarizeUsageCost(bucket, telemetry, catalog);
    result[provider] = {
      calls,
      failures,
      inputTokens,
      outputTokens,
      ...(totalEstimatedUsd !== null && { estimatedCostUsd: Number(totalEstimatedUsd.toFixed(6)) }),
    };
  }
  return Object.keys(result).length ? result : undefined;
}

function copyUsageSource<T extends { source?: ModelUsageSource }>(item: T): T {
  return { ...item, ...(item.source && { source: { ...item.source } }) };
}

function cloneHistoryEntry(entry: DailyUsageHistoryEntry): DailyUsageHistoryEntry {
  if (!entry.providers) return { ...entry };
  const providers: Record<string, ProviderDailyUsageEntry> = {};
  for (const [key, val] of Object.entries(entry.providers)) {
    providers[key] = { ...val };
  }
  return { ...entry, providers };
}

const persistedSnapshotSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  since: z.string().min(1),
  models: z.array(persistedEntrySchema).max(MAX_MODELS),
  telemetry: z.record(z.string(), persistedTelemetrySchema).optional(),
  recentCalls: z.array(persistedRecentCallSchema).max(MAX_RECENT_CALLS).optional(),
  history: z.array(persistedHistorySchema).max(MAX_HISTORY_DAYS).optional(),
}).passthrough();

export function providerTokenCounts(value: unknown): Partial<ProviderTokenUsage> {
  if (!value || typeof value !== "object") return {};
  const usage = value as Record<string, unknown>;
  const inputTokens = count(usage.input_tokens ?? usage.inputTokens);
  const outputTokens = count(usage.output_tokens ?? usage.outputTokens);
  // The installed SDK normalizes prompt_tokens_details.cached_tokens to
  // input_token_details.cache_read. Codex JSONL uses cached_input_tokens,
  // and Antigravity ACP uses camelCase cachedReadTokens / cachedInputTokens.
  // Accept only a reported, internally consistent subset of total input;
  // unknown or contradictory telemetry is not a zero cache hit.
  const details = usage.input_token_details && typeof usage.input_token_details === "object" ? usage.input_token_details as Record<string, unknown> : {};
  const reportedCache = [
    usage.cache_read_input_tokens,
    usage.cached_input_tokens,
    usage.cachedReadTokens,
    usage.cachedInputTokens,
    details.cache_read,
  ].filter(value => value !== undefined && value !== null);
  const cache = count(reportedCache[0]);
  const cachedInputTokens = inputTokens !== undefined && cache !== undefined && cache <= inputTokens && reportedCache.every(value => count(value) === cache) ? cache : undefined;
  return {
    ...(inputTokens !== undefined && { inputTokens }),
    ...(outputTokens !== undefined && { outputTokens }),
    ...(cachedInputTokens !== undefined && { cachedInputTokens }),
  };
}

export function providerTokenUsage(value: unknown): ProviderTokenUsage | undefined {
  const { inputTokens, outputTokens, cachedInputTokens } = providerTokenCounts(value);
  return inputTokens === undefined || outputTokens === undefined
    ? undefined
    : { inputTokens, outputTokens, ...(cachedInputTokens !== undefined && { cachedInputTokens }) };
}

export type ModelUsageMeterOptions = (() => Date) | {
  now?: () => Date;
  filePath?: string;
  accountBudget?: AccountModelBudget;
  getPricingCatalog?: () => PricingCatalogSnapshot | undefined;
  onUnknownModel?: (label: string, catalog?: PricingCatalogSnapshot) => void;
};

export class ModelUsageMeter {
  private readonly now: () => Date;
  private readonly filePath?: string;
  private readonly accountBudget?: AccountModelBudget;
  private readonly getPricingCatalog?: () => PricingCatalogSnapshot | undefined;
  private readonly onUnknownModel?: (label: string, catalog?: PricingCatalogSnapshot) => void;
  private day: string;
  private since: string;
  private models = new Map<string, ModelUsageEntry>();
  private telemetry = new Map<string, ModelTelemetryEntry>();
  private recentCalls: RecentModelCallEntry[] = [];
  private history = new Map<string, DailyUsageHistoryEntry>();
  private active = new Map<number, ActiveModelCall>();
  private sequence = 0;
  private persistTimer?: ReturnType<typeof setTimeout>;
  private dirty = false;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(nowOrOptions: ModelUsageMeterOptions = () => new Date()) {
    if (typeof nowOrOptions === "function") {
      this.now = nowOrOptions;
    } else {
      this.now = nowOrOptions.now ?? (() => new Date());
      this.filePath = nowOrOptions.filePath;
      this.accountBudget = nowOrOptions.accountBudget;
      this.getPricingCatalog = nowOrOptions.getPricingCatalog;
      this.onUnknownModel = nowOrOptions.onUnknownModel;
    }
    const time = this.now();
    this.day = localDay(time);
    this.since = time.toISOString();
    this.hydrateFromDisk();
  }

  private syncTodayHistory(catalog?: PricingCatalogSnapshot) {
    const models = [...this.models.values()];
    let calls = 0, failures = 0, inputTokens = 0, outputTokens = 0;
    for (const model of models) {
      calls += model.calls;
      failures += model.failures;
      inputTokens += model.inputTokens;
      outputTokens += model.outputTokens;
    }
    if (calls > 0 || this.history.has(this.day)) {
      const telemetryObj = Object.fromEntries(this.telemetry);
      const effectiveCatalog = catalog ?? this.getPricingCatalog?.();
      const { totalEstimatedUsd } = summarizeUsageCost(models, telemetryObj, effectiveCatalog);
      const providers = buildProviderHistoryBreakdown(models, telemetryObj, effectiveCatalog);
      this.history.set(this.day, {
        day: this.day, calls, failures, inputTokens, outputTokens,
        ...(totalEstimatedUsd !== null && { estimatedCostUsd: Number(totalEstimatedUsd.toFixed(6)) }),
        ...(providers ? { providers } : {}),
      });
    }
    if (this.history.size > MAX_HISTORY_DAYS) {
      const sortedDays = [...this.history.keys()].sort();
      while (sortedDays.length > MAX_HISTORY_DAYS) {
        const oldest = sortedDays.shift();
        if (oldest) this.history.delete(oldest);
      }
    }
  }

  private hydrateFromDisk() {
    if (!this.filePath) return;
    try {
      const stat = fsSync.lstatSync(this.filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1_048_576
        || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) return;
      const raw: unknown = JSON.parse(fsSync.readFileSync(this.filePath, "utf8"));
      const parsed = persistedSnapshotSchema.safeParse(raw);
      if (!parsed.success) return;
      if (parsed.data.history) {
        for (const item of parsed.data.history) {
          this.history.set(item.day, cloneHistoryEntry(item));
        }
      }
      if (parsed.data.day !== this.day) {
        // Archive previous day summary into rolling history if it had activity
        const prevCalls = parsed.data.models.reduce((s, m) => s + m.calls, 0);
        const archived = this.history.get(parsed.data.day);
        if (prevCalls > 0 && (archived?.estimatedCostUsd === undefined || archived?.providers === undefined)) {
          const effectiveCatalog = this.getPricingCatalog?.();
          const { totalEstimatedUsd } = summarizeUsageCost(parsed.data.models, parsed.data.telemetry, effectiveCatalog);
          const providers = archived?.providers ?? buildProviderHistoryBreakdown(parsed.data.models, parsed.data.telemetry, effectiveCatalog);
          this.history.set(parsed.data.day, {
            day: parsed.data.day,
            calls: prevCalls,
            failures: parsed.data.models.reduce((s, m) => s + m.failures, 0),
            inputTokens: parsed.data.models.reduce((s, m) => s + m.inputTokens, 0),
            outputTokens: parsed.data.models.reduce((s, m) => s + m.outputTokens, 0),
            ...archived,
            ...(archived?.estimatedCostUsd === undefined && totalEstimatedUsd !== null && { estimatedCostUsd: Number(totalEstimatedUsd.toFixed(6)) }),
            ...(providers ? { providers } : {}),
          });
        }
        this.syncTodayHistory();
        return;
      }
      this.since = parsed.data.since;
      for (const entry of parsed.data.models) {
        this.models.set(entry.label, { ...entry });
      }
      if (parsed.data.telemetry) {
        for (const [key, val] of Object.entries(parsed.data.telemetry)) {
          this.telemetry.set(key, { ...val });
        }
      }
      if (parsed.data.recentCalls) {
        this.recentCalls = parsed.data.recentCalls.map(c => ({ ...c }));
      }
      this.syncTodayHistory();
    } catch {
      // Missing, unreadable, or corrupt usage telemetry fails cleanly to zero state.
    }
  }

  private schedulePersist() {
    if (!this.filePath) return;
    this.dirty = true;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      if (!this.dirty) return;
      this.dirty = false;
      this.enqueuePersist();
    }, 150);
    this.persistTimer.unref();
  }

  private enqueuePersist() {
    if (!this.filePath) return;
    const target = this.filePath;
    const snap = this.snapshot();
    const payload = {
      day: snap.day,
      since: snap.since,
      models: snap.models,
      telemetry: snap.telemetry,
      recentCalls: snap.recentCalls,
      history: snap.history,
      active: [],
    };
    this.writeQueue = this.writeQueue.then(
      () => writePrivateJson(target, payload).catch(() => undefined),
      () => writePrivateJson(target, payload).catch(() => undefined),
    );
  }

  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
    }
    if (this.filePath && this.dirty) {
      this.dirty = false;
      this.enqueuePersist();
    }
    await this.writeQueue;
  }

  private roll() {
    const time = this.now(), day = localDay(time);
    if (day === this.day) return;
    this.syncTodayHistory();
    this.day = day;
    this.since = time.toISOString();
    this.models.clear();
    this.telemetry.clear();
    this.recentCalls = [];
    this.schedulePersist();
  }

  /** Returns a finish callback; call it exactly once with the provider usage, if any. */
  begin(label: string, kind: ModelUsageEntry["kind"], source?: ModelUsageSource) {
    this.roll();
    const startedTime = this.now();
    const startedMs = startedTime.getTime();
    const id = ++this.sequence, safeLabel = label.slice(0, 120) || "unknown";
    if (this.active.size < MAX_ACTIVE) this.active.set(id, { label: safeLabel, startedAt: startedTime.toISOString(), ...(source && { source: { ...source } }) });
    let done = false;
    return (outcome: { ok: boolean; usage?: ProviderTokenUsage }) => {
      if (done) return; done = true;
      this.active.delete(id); this.roll();
      const finishedTime = this.now();
      const durationMs = Math.max(0, Math.round(finishedTime.getTime() - startedMs));
      // Keep legacy and distinct runtime bindings separate even when they
      // advertise the same model. Resolve at completion for concurrent calls.
      const same = (entry: ModelUsageEntry) => entry.kind === kind && entry.source?.provider === source?.provider
        && entry.source?.location === source?.location;
      let key = safeLabel;
      const suffix = " · " + (source ? source.provider + "/" + source.location : kind);
      for (let n = 1; this.models.has(key) && !same(this.models.get(key)!); n++) {
        const tail = suffix + (n === 1 ? "" : " " + n);
        key = safeLabel.slice(0, 120 - tail.length) + tail;
      }
      let entry = this.models.get(key);
      if (!entry) {
        if (this.models.size >= MAX_MODELS) return;
        entry = { label: key, kind, ...(source ? { source: { ...source } } : {}), calls: 0, failures: 0, metered: false, inputTokens: 0, outputTokens: 0, lastAt: "" };
        this.models.set(key, entry);
      }
      entry.calls++; if (!outcome.ok) entry.failures++;
      entry.lastAt = finishedTime.toISOString();
      if (outcome.usage) {
        entry.metered = true;
        entry.inputTokens += outcome.usage.inputTokens;
        entry.outputTokens += outcome.usage.outputTokens;
      }

      const tel = this.telemetry.get(key) ?? { totalDurationMs: 0, lastDurationMs: 0, cachedInputTokens: 0 };
      tel.totalDurationMs += durationMs;
      tel.lastDurationMs = durationMs;
      if (outcome.usage?.cachedInputTokens) {
        tel.cachedInputTokens += outcome.usage.cachedInputTokens;
      }
      this.telemetry.set(key, tel);

      this.recentCalls.unshift({
        ...(source && { source: { ...source } }),
        at: finishedTime.toISOString(),
        label: key,
        kind,
        ok: outcome.ok,
        durationMs,
        ...(outcome.usage?.cachedInputTokens !== undefined && { cachedInputTokens: outcome.usage.cachedInputTokens }),
        ...(outcome.usage
          ? { inputTokens: outcome.usage.inputTokens, outputTokens: outcome.usage.outputTokens }
          : {}),
      });
      if (this.recentCalls.length > MAX_RECENT_CALLS) {
        this.recentCalls.length = MAX_RECENT_CALLS;
      }
      const catalog = this.getPricingCatalog?.();
      this.syncTodayHistory(catalog);
      this.schedulePersist();
      if (outcome.usage && this.onUnknownModel) {
        const quality = estimateModelCost(entry, catalog).matchQuality;
        if (quality === "none" || quality === "family_fallback") this.onUnknownModel(safeLabel, catalog);
      }
    };
  }

  /** One provider-admission boundary for task runtimes and specialized adapters.
   * The durable account quota is reserved before any provider operation; actual
   * reported usage remains telemetry, not the quota authority. */
  async dispatch<T>(label: string, kind: ModelUsageEntry["kind"], signal: AbortSignal | undefined,
    send: () => Promise<T>, usage?: (result: T) => ProviderTokenUsage | undefined, closingId?:string, source?: ModelUsageSource): Promise<T> {
    signal?.throwIfAborted();
    await this.accountBudget?.reserve(signal,closingId);
    signal?.throwIfAborted();
    const finish = this.begin(label, kind, source);
    try {
      const result = await send();
      finish({ ok: true, usage: usage?.(result) });
      return result;
    } catch (error) { finish({ ok: false }); throw error; }
  }

  snapshot(): ModelUsageSnapshot {
    this.roll();
    this.syncTodayHistory();
    const telemetryObj: Record<string, ModelTelemetryEntry> = {};
    for (const [k, v] of this.telemetry.entries()) {
      telemetryObj[k] = { ...v };
    }
    return {
      day: this.day,
      since: this.since,
      models: [...this.models.values()].map(copyUsageSource),
      active: [...this.active.values()].map(copyUsageSource),
      telemetry: telemetryObj,
      recentCalls: this.recentCalls.map(copyUsageSource),
      history: [...this.history.values()].sort((a, b) => a.day.localeCompare(b.day)).map(cloneHistoryEntry),
    };
  }
}
