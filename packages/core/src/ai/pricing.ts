export type PricingSourceTier = "official" | "registry" | "seed" | "user_override";
export type PricingSyncState = "ok" | "failed" | "pending";
export type PricingFreshness = "live" | "cached_fallback" | "seed_fallback" | "user_override" | "local" | "unknown";
export type PricingMatchQuality = "exact" | "normalized" | "family_fallback" | "size_tier_fallback" | "local" | "user_override" | "none";

/** Rates are in USD per million tokens. id is the provider's model identifier. */
export type ModelPriceRate = {
  id: string;
  provider: "openai" | "deepseek" | "gemini" | "anthropic" | "local" | "custom" | "open-weights";
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  cachedInputPerMillionUsd?: number;
  note?: string;
  sourceTier?: PricingSourceTier;
  sourceUrl?: string;
  fetchedAt?: string;
  updatedAt?: string;
  displayName?: string;
  contextTier?: string;
};

export type PricingAlias = {
  aliasId: string;
  targetProvider: ModelPriceRate["provider"];
  targetModelId: string;
  matchKind: "exact" | "family_fallback";
  note?: string;
};

export type PricingSyncSourceStatus = {
  provider: string;
  sourceUrl: string;
  status: PricingSyncState;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  modelsParsed: number;
};

export type PricingCatalogSnapshot = {
  rates: readonly ModelPriceRate[];
  aliases?: readonly PricingAlias[];
  sources?: Readonly<Record<string, PricingSyncSourceStatus>>;
};

export type CostBillingMode = "api" | "plan-equivalent" | "local-free" | "plan" | "unmetered" | "unknown";

export type ModelCostEstimate = {
  billingMode: CostBillingMode;
  costUsd: number | null;
  rate?: ModelPriceRate;
  normalizedModel: string;
  matchQuality?: PricingMatchQuality;
  matchedModelId?: string;
  freshness?: PricingFreshness;
  sourceStatus?: PricingSyncSourceStatus;
  referenceCostUsd?: number;
  referenceRate?: ModelPriceRate;
  referenceMatchQuality?: PricingMatchQuality;
  referenceFreshness?: PricingFreshness;
};

export type UsageCostSummary = {
  totalEstimatedUsd: number | null;
  apiCostUsd: number;
  planEquivalentUsd: number;
  pricedModelCount: number;
  unpricedMeteredCount: number;
  localFreeCount: number;
  localReferenceUsd: number;
  hasLocalReference: boolean;
  hasApiCost: boolean;
  hasPlanEquivalent: boolean;
  allLocalFree: boolean;
  freshness: PricingFreshness;
  hasFamilyFallback: boolean;
  failedProviders: string[];
  oldestCachedAt?: string;
};

type PriceRow = [id: string, input: number, output: number, cachedInput?: number];

// Reference schedule supplied for usage estimates. Providers may revise their list prices.
// https://developers.openai.com/api/docs/pricing
// https://api-docs.deepseek.com/quick_start/pricing/
// https://ai.google.dev/gemini-api/docs/pricing
// https://platform.claude.com/docs/en/about-claude/pricing
const priceRows: Partial<Record<ModelPriceRate["provider"], PriceRow[]>> = {
  "open-weights": [
    ["gemma-4-e2b", 0.02, 0.04],
    ["gemma-4-e4b", 0.02, 0.10],
    ["gemma-4-26b-a4b", 0.07, 0.30],
    ["gemma-4-31b", 0.14, 0.45],
    ["gemma-3-4b", 0.04, 0.08],
    ["gemma-3-12b", 0.05, 0.10],
    ["gemma-3-27b", 0.10, 0.20],
    ["qwen-2.5-7b", 0.04, 0.10],
    ["qwen-2.5-14b", 0.06, 0.18],
    ["qwen-2.5-32b", 0.07, 0.24],
    ["qwen-2.5-72b", 0.23, 0.40],
    ["qwen-3-8b", 0.05, 0.18],
    ["qwen-3-14b", 0.06, 0.24],
    ["qwen-3-32b", 0.10, 0.30],
    ["llama-3.2-3b", 0.02, 0.04],
    ["llama-3.1-8b", 0.02, 0.05],
    ["llama-3.3-70b", 0.23, 0.40],
    ["deepseek-r1-8b", 0.05, 0.10],
    ["deepseek-r1-14b", 0.08, 0.24],
    ["deepseek-r1-32b", 0.12, 0.36],
    ["mistral-7b", 0.03, 0.05],
    ["mistral-small-24b", 0.08, 0.24],
    ["phi-4", 0.07, 0.14],
  ],
  openai: [
    ["gpt-5.4", 2.50, 15, 0.25],
    ["gpt-5.3", 1.75, 14, 0.175],
    ["gpt-5.3-codex", 1.75, 14, 0.175],
    ["gpt-5.3-chat", 1.75, 14, 0.175],
    ["gpt-5.2", 1.75, 14, 0.175],
    ["gpt-5.1", 1.25, 10, 0.125],
    ["gpt-5-mini", 0.25, 2, 0.025],
    ["gpt-5-nano", 0.05, 0.40, 0.005],
    ["gpt-5", 1.25, 10, 0.125],
    ["gpt-4.1-mini", 0.40, 1.60, 0.10],
    ["gpt-4.1-nano", 0.10, 0.40, 0.025],
    ["gpt-4.1", 2, 8, 0.50],
    ["gpt-4o-mini", 0.15, 0.60, 0.075],
    ["gpt-4o", 2.50, 10, 1.25],
    ["o4-mini", 1.10, 4.40, 0.275],
    ["o3-mini", 1.10, 4.40, 0.55],
    ["o3", 2, 8, 0.50],
    ["o1", 15, 60, 7.50],
    ["gpt-3.5-turbo", 0.50, 1.50],
  ],
  deepseek: [
    ["deepseek-flash", 0.30, 1.20, 0.006],
    ["deepseek-v4-pro", 1.32, 3.96, 0.044],
    ["deepseek-chat", 0.27, 1.10, 0.07],
    ["deepseek-reasoner", 0.55, 2.19, 0.14],
  ],
  gemini: [
    ["gemini-3.8-flash", 0.75, 3.75, 0.075],
    ["gemini-3.7-flash", 0.75, 3.75, 0.075],
    ["gemini-3.6-flash", 0.75, 3.75, 0.075],
    ["gemini-3.5-flash-lite", 1.50, 9],
    ["gemini-3.1-flash-lite", 0.25, 1.50, 0.025],
    ["gemini-3.1-pro", 2, 12, 0.20],
    ["gemini-3-pro", 2, 12, 0.20],
    ["gemini-2.5-pro", 1.25, 10, 0.125],
    ["gemini-2.5-flash-lite", 0.10, 0.40, 0.01],
    ["gemini-2.5-flash", 0.30, 2.50, 0.03],
    ["gemini-2.0-flash-lite", 0.075, 0.30],
    ["gemini-2.0-flash", 0.10, 0.40, 0.025],
  ],
  anthropic: [
    ["claude-opus-4-8", 5, 25, 0.50],
    ["claude-opus-5", 5, 25, 0.50],
    ["claude-opus-5-5", 5, 25, 0.50],
    ["claude-opus-4-6", 5, 25, 0.50],
    ["claude-opus-4-5", 5, 25, 0.50],
    ["claude-opus-4", 15, 75, 1.50],
    ["claude-opus-4-1", 15, 75, 1.50],
    ["claude-sonnet-4", 3, 15, 0.30],
    ["claude-sonnet-4-5", 3, 15, 0.30],
    ["claude-sonnet-4-6", 3, 15, 0.30],
    ["claude-sonnet-5", 3, 15, 0.30],
    ["claude-sonnet-5-5", 3, 15, 0.30],
    ["claude-3-7-sonnet", 3, 15, 0.30],
    ["claude-3-5-sonnet", 3, 15, 0.30],
    ["claude-haiku-4-5", 1, 5, 0.10],
    ["claude-haiku-5-5", 1, 5, 0.10],
    ["claude-3-5-haiku", 0.80, 4, 0.08],
  ],
};

const seedUrls = {
  "open-weights": "https://openrouter.ai/api/v1/models",
  openai: "https://developers.openai.com/api/docs/pricing",
  deepseek: "https://api-docs.deepseek.com/quick_start/pricing/",
  gemini: "https://ai.google.dev/gemini-api/docs/pricing",
  anthropic: "https://platform.claude.com/docs/en/about-claude/pricing",
} as const;

export const BUILT_IN_PRICING_SEED: readonly ModelPriceRate[] = Object.freeze(
  Object.entries(priceRows).flatMap(([key, rows]) => {
    const provider = key as keyof typeof seedUrls;
    return rows.map(([id, inputPerMillionUsd, outputPerMillionUsd, cachedInputPerMillionUsd]) => Object.freeze({
      id, provider, inputPerMillionUsd, outputPerMillionUsd, cachedInputPerMillionUsd,
      sourceTier: "seed" as const, sourceUrl: seedUrls[provider],
    }));
  }),
);

export const BUILT_IN_PRICING_ALIASES: readonly PricingAlias[] = Object.freeze([
  ...["gpt-5.6-sol", "gpt-5.5", "gpt-5.5-*", "gpt-5.*"].map(aliasId => ({
    aliasId, targetProvider: "openai" as const, targetModelId: "gpt-5.4", matchKind: "family_fallback" as const,
  })),
  { aliasId: "gpt-5.3-chat-latest", targetProvider: "openai", targetModelId: "gpt-5.3-chat", matchKind: "exact" },
]);

const familyRules: readonly [RegExp, ModelPriceRate["provider"], string][] = [
  [/^gpt-5\.\d+(?:-[\w.-]+)?$/, "openai", "gpt-5.4"],
  [/^gpt-4o-/, "openai", "gpt-4o"],
  [/^gpt-4\.1-(?!(?:mini|nano)(?:-|$))/, "openai", "gpt-4.1"],
  [/^gemini-3(?:\.\d+)?-flash-lite/, "gemini", "gemini-3.1-flash-lite"],
  [/^gemini-3(?:\.\d+)?-flash/, "gemini", "gemini-3.8-flash"],
  [/^gemini-3(?:\.\d+)?-pro/, "gemini", "gemini-3.1-pro"],
  [/^gemini-2\.5-flash-lite/, "gemini", "gemini-2.5-flash-lite"],
  [/^gemini-2\.5-flash/, "gemini", "gemini-2.5-flash"],
  [/^gemini-2\.5-pro/, "gemini", "gemini-2.5-pro"],
  [/^claude-opus-/, "anthropic", "claude-opus-4-5"],
  [/^claude-sonnet-/, "anthropic", "claude-sonnet-4-5"],
  [/^claude-haiku-/, "anthropic", "claude-haiku-4-5"],
  [/^deepseek-v4/, "deepseek", "deepseek-v4-pro"],
  [/^deepseek-flash/, "deepseek", "deepseek-flash"],
];

const tierRank = { seed: 0, registry: 1, official: 2, user_override: 3 };
function makeRateIndex(rates: readonly ModelPriceRate[]) {
  const index = new Map<string, ModelPriceRate>();
  for (const rate of rates) {
    if (rate.contextTier && rate.contextTier !== "standard") continue;
    for (const key of [rate.id.toLowerCase(), `${rate.provider}/${rate.id.toLowerCase()}`]) {
      const existing = index.get(key);
      if (!existing || tierRank[rate.sourceTier ?? "seed"] >= tierRank[existing.sourceTier ?? "seed"]) index.set(key, rate);
    }
  }
  return index;
}

const seedIndex = makeRateIndex(BUILT_IN_PRICING_SEED);
const catalogIndexes = new WeakMap<PricingCatalogSnapshot, ReturnType<typeof makeRateIndex>>();
function rateIndex(catalog?: PricingCatalogSnapshot) {
  if (!catalog) return seedIndex;
  let index = catalogIndexes.get(catalog);
  if (!index) {
    index = makeRateIndex([...BUILT_IN_PRICING_SEED, ...catalog.rates]);
    catalogIndexes.set(catalog, index);
  }
  return index;
}

function rawTail(label: string): string {
  return (label.toLowerCase().split("·").at(-1) ?? "").trim();
}

const usagePrefix = /^(?:(?:privacy-cloud|local(?:-embed)?|coding|training-[\w.-]+):)+/;
const localRoutePrefix = /^(?:(?:privacy-cloud|coding|training-[\w.-]+):)*local(?:-embed)?:/;
const ollamaProviderPrefix = /^(?:models\/)*ollama\//;
const modelPrefix = /^(?:(?:privacy-cloud|local(?:-embed)?|coding|training-[\w.-]+):|(?:models|openai|deepseek|google|gemini|anthropic|ollama|custom)\/)+/;

function modelId(label: string): string {
  return rawTail(label).replace(modelPrefix, "");
}

const claudeCliShorthands: Readonly<Record<string, string>> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
};

function pricingId(id: string): string {
  const normalized = id.startsWith("claude-") ? id.replace(/(\d)\.(?=\d)/g, "$1-") : id;
  const stripped = normalized
    .replace(/(?:-(?:preview|latest|\d{4}-\d{2}-\d{2}|\d{8}|\d{2}-\d{2}))+$/, "")
    .replace(/-(?:low|medium|high|xhigh)$/, "");
  return Object.hasOwn(claudeCliShorthands, stripped) ? claudeCliShorthands[stripped]! : stripped;
}

const antigravityLabelPrefix = /^antigravity(?:\s*\([^)]*\)|:[a-z0-9_-]+)?\s*·\s*/i;
const antigravityPlanModelPattern = /^(?:gemini-4-[a-z0-9-]+|gemini-pro-orchestrator(?:-[a-z0-9-]+)?)$/;

function isAntigravityPlanLabel(label: string, normalizedModel: string): boolean {
  return antigravityLabelPrefix.test(label.trim()) && antigravityPlanModelPattern.test(normalizedModel);
}

const cloudTag = /(?:[-:]cloud)(?:$|[-:])/;
const openWeightFamily = /^(?:gemma|qwen|llama|deepseek-r1|mistral|phi)(?=[-.:\d]|$)/;
const parameterSize = /(?:^|-)e?(\d+(?:\.\d+)?)b(?:-|$)/;
const ollamaDefaults: Readonly<Record<string, string>> = {
  "qwen-2.5": "qwen-2.5-7b",
  "llama-3": "llama-3.1-8b",
  "llama-3.1": "llama-3.1-8b",
  "llama-3.2": "llama-3.2-3b",
  "llama-3.3": "llama-3.3-70b",
  "deepseek-r1": "deepseek-r1-8b",
  "mistral": "mistral-7b",
};

export function normalizeOpenWeightId(label: string): string {
  const raw = rawTail(label);
  const bare = raw.replace(usagePrefix, "");
  const id = bare
    .replace(/^(?:(?:models|google|meta-llama|qwen|mistralai|microsoft|deepseek(?:-ai)?|ollama|open-weights)\/)+/, "")
    .replace(/:cloud$/, "")
    .replace(/:latest$/, "")
    .replace(/:/g, "-")
    .replace(/^qwen-?2p5(?=-|$)/, "qwen-2.5")
    .replace(/^(gemma|qwen|llama|phi)(?=\d)/, "$1-")
    .replace(/(?:-(?:it|instruct|qat|cloud|q\d[\w]*|iq\d[\w]*|fp16|bf16))+$/, "")
    .replace(/^deepseek-r1-distill-(?:llama|qwen)-/, "deepseek-r1-")
    .replace(/^deepseek-r1-7b$/, "deepseek-r1-8b")
    .replace(/^phi-4-14b$/, "phi-4")
    .replace(/^llama-3-8b$/, "llama-3.1-8b");
  // Namespaced DeepSeek R1 is the full model. Ollama's default tag is distilled.
  const isOllamaDefault = !cloudTag.test(bare)
    && (localRoutePrefix.test(raw) || ollamaProviderPrefix.test(bare) || bare.endsWith(":latest"));
  if (id === "deepseek-r1" && !isOllamaDefault) return id;
  return Object.hasOwn(ollamaDefaults, id) ? ollamaDefaults[id]! : id;
}

function isLocal(label: string): boolean {
  const raw = rawTail(label);
  const bare = raw.replace(usagePrefix, "");
  return !cloudTag.test(bare)
    && (localRoutePrefix.test(raw)
      || bare === "capability:ollama"
      || ollamaProviderPrefix.test(bare)
      || (/^[\w.-]+:[\w.-]+$/.test(bare)
        && (openWeightFamily.test(bare) || parameterSize.test(normalizeOpenWeightId(label)))));
}

export function resolveSizeTierRate(normalizedId: string): ModelPriceRate | undefined {
  const size = Number(parameterSize.exec(normalizedId)?.[1]);
  if (!Number.isFinite(size) || size <= 0) return;
  const [inputPerMillionUsd, outputPerMillionUsd] = size <= 4 ? [0.03, 0.08]
    : size <= 10 ? [0.05, 0.12] : size <= 20 ? [0.08, 0.24]
      : size <= 40 ? [0.12, 0.36] : [0.30, 0.50];
  return {
    id: `size-tier-${size}b`, provider: "open-weights", sourceTier: "seed",
    inputPerMillionUsd, outputPerMillionUsd, note: "Parameter-size tier estimate",
  };
}

function openWeightPrice(label: string, catalog?: PricingCatalogSnapshot) {
  const normalized = normalizeOpenWeightId(label);
  return rateIndex(catalog).get(`open-weights/${normalized}`);
}

function qualifiedProvider(label: string) {
  const bare = rawTail(label).replace(usagePrefix, "");
  const provider = /^(?:models\/)*(openai|deepseek|google|gemini|anthropic|custom)\//.exec(bare)?.[1];
  return provider === "google" ? "gemini" : provider;
}

function inferredProvider(label: string) {
  if (isLocal(label)) return "local";
  const qualified = qualifiedProvider(label);
  if (qualified) return qualified;
  const id = pricingId(modelId(label));
  if (/^(?:gpt-|o[134](?:-|$))/.test(id)) return "openai";
  if (/^gemini-/.test(id)) return "gemini";
  if (/^claude-/.test(id)) return "anthropic";
  if (/^deepseek-/.test(id)) return "deepseek";
}

function resolvePrice(label: string, catalog?: PricingCatalogSnapshot): { rate: ModelPriceRate; matchQuality: PricingMatchQuality } | undefined {
  const id = modelId(label);
  if (isLocal(label)) return;
  const index = rateIndex(catalog);
  const provider = qualifiedProvider(label);
  const prefix = provider ? `${provider}/` : "";
  const match = (rate: ModelPriceRate | undefined, quality: PricingMatchQuality) =>
    rate && { rate, matchQuality: rate.sourceTier === "user_override" && quality !== "family_fallback" ? "user_override" as const : quality };
  if (cloudTag.test(id)) return match(openWeightPrice(label, catalog), "normalized");
  const exact = match(index.get(prefix + id), "exact");
  if (exact) return exact;
  const normalizedId = pricingId(id);
  const normalized = match(index.get(prefix + normalizedId), "normalized");
  if (normalized) return normalized;
  const openWeight = match(openWeightPrice(label, catalog), "normalized");
  if (openWeight) return openWeight;
  for (const aliases of [catalog?.aliases ?? [], BUILT_IN_PRICING_ALIASES]) {
    const alias = aliases.find(item => item.aliasId === id || item.aliasId === normalizedId)
      ?? aliases.find(item => item.aliasId.endsWith("*") && (id.startsWith(item.aliasId.slice(0, -1)) || normalizedId.startsWith(item.aliasId.slice(0, -1))));
    if (!alias || (prefix && prefix !== `${alias.targetProvider}/`)) continue;
    const result = match(index.get(`${alias.targetProvider}/${alias.targetModelId}`),
      alias.matchKind === "exact" ? "normalized" : "family_fallback");
    if (result) return result;
  }
  const family = familyRules.find(([pattern, target]) => (!prefix || prefix === `${target}/`) && (pattern.test(id) || pattern.test(normalizedId)));
  return family && match(index.get(`${family[1]}/${family[2]}`), "family_fallback");
}

export function lookupModelPrice(label: string, catalog?: PricingCatalogSnapshot): ModelPriceRate | undefined {
  const result = resolvePrice(label, catalog);
  // Preserve exact-price lookup behavior for legacy callers without a catalog.
  if (!catalog && result?.matchQuality === "family_fallback") return;
  return result?.rate;
}

function rateFreshness(rate: ModelPriceRate, source: PricingSyncSourceStatus | undefined, hasSources: boolean): PricingFreshness {
  if (rate.sourceTier === "user_override") return "user_override";
  if (!rate.sourceTier || rate.sourceTier === "seed") return source?.status === "failed" ? "cached_fallback" : "seed_fallback";
  if (hasSources) return source?.status === "ok" ? "live" : "cached_fallback";
  return rate.sourceTier === "official" ? "live" : "seed_fallback";
}

type ModelUsage = {
  label: string;
  kind?: "model" | "chatgpt" | "native";
  metered?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
};

function statusForRate(rate: ModelPriceRate, catalog?: PricingCatalogSnapshot) {
  const sources = catalog?.sources;
  const providerStatus = sources?.[rate.provider];
  if (rate.provider === "open-weights" && rate.sourceTier === "seed" && rate.sourceUrl) {
    return [sources?.openrouter, sources?.registry].find(source => source?.status === "failed");
  }
  if (rate.sourceTier !== "registry") return providerStatus;
  if (rate.sourceUrl?.startsWith("https://openrouter.ai/")) return sources?.openrouter;
  if (rate.sourceUrl?.startsWith("https://models.dev/")) return sources?.registry;
  return sources?.registry ?? sources?.openrouter ?? providerStatus;
}

function usageCost(usage: ModelUsage, rate: ModelPriceRate): number {
  const input = Math.max(0, usage.inputTokens ?? 0);
  const cached = Math.min(Math.max(0, usage.cachedInputTokens ?? 0), input);
  const output = Math.max(0, usage.outputTokens ?? 0);
  const inputCost = rate.cachedInputPerMillionUsd === undefined
    ? input * rate.inputPerMillionUsd
    : (input - cached) * rate.inputPerMillionUsd + cached * rate.cachedInputPerMillionUsd;
  return (inputCost + output * rate.outputPerMillionUsd) / 1_000_000;
}

export function estimateModelCost(usage: ModelUsage, catalog?: PricingCatalogSnapshot): ModelCostEstimate {
  const id = modelId(usage.label);
  const normalizedModel = pricingId(id);
  if (usage.metered === false) return { billingMode: "unmetered", costUsd: null, normalizedModel, matchQuality: "none", freshness: "unknown" };
  if (isLocal(usage.label)) {
    const knownRate = openWeightPrice(usage.label, catalog);
    const referenceRate = knownRate ?? resolveSizeTierRate(normalizeOpenWeightId(usage.label));
    const sourceStatus = referenceRate && statusForRate(referenceRate, catalog);
    return {
      billingMode: "local-free", costUsd: 0, normalizedModel, matchQuality: "local", freshness: "local",
      ...(sourceStatus && { sourceStatus }),
      ...(referenceRate && {
        referenceRate,
        referenceCostUsd: usageCost(usage, referenceRate),
        referenceMatchQuality: knownRate?.sourceTier === "user_override" ? "user_override" : knownRate ? "normalized" : "size_tier_fallback",
        referenceFreshness: rateFreshness(referenceRate, sourceStatus, Boolean(catalog?.sources)),
      }),
    };
  }
  const match = resolvePrice(usage.label, catalog);
  if (!match) {
    const isPlan = !cloudTag.test(id) && (usage.kind === "chatgpt" || isAntigravityPlanLabel(usage.label, normalizedModel));
    return { billingMode: isPlan ? "plan" : "unknown", costUsd: null, normalizedModel, matchQuality: "none", freshness: "unknown" };
  }

  const { rate, matchQuality } = match;
  const sourceStatus = statusForRate(rate, catalog);
  return {
    billingMode: usage.kind === "chatgpt" || usage.kind === "native" ? "plan-equivalent" : "api",
    costUsd: usageCost(usage, rate),
    rate,
    normalizedModel,
    matchQuality,
    matchedModelId: rate.id,
    freshness: rateFreshness(rate, sourceStatus, Boolean(catalog?.sources)),
    ...(sourceStatus && { sourceStatus }),
  };
}

export function summarizeUsageCost(
  models: readonly ModelUsage[],
  telemetry?: Readonly<Record<string, { cachedInputTokens?: number }>>,
  catalog?: PricingCatalogSnapshot,
): UsageCostSummary {
  let apiCostUsd = 0, planEquivalentUsd = 0;
  let pricedModelCount = 0, unpricedMeteredCount = 0, localFreeCount = 0;
  let localReferenceUsd = 0;
  let hasLocalReference = false;
  let hasApiCost = false, hasPlanEquivalent = false;
  const freshnessOrder: PricingFreshness[] = ["unknown", "local", "user_override", "live", "seed_fallback", "cached_fallback"];
  let freshness: PricingFreshness = "unknown";
  let hasFamilyFallback = false;
  let oldestCachedAt: string | undefined;
  const failedProviders = new Set<string>();
  for (const model of models) {
    const estimate = estimateModelCost({
      ...model,
      cachedInputTokens: telemetry?.[model.label]?.cachedInputTokens ?? model.cachedInputTokens,
    }, catalog);
    const current = estimate.freshness ?? "unknown";
    if (freshnessOrder.indexOf(current) > freshnessOrder.indexOf(freshness)) freshness = current;
    if (estimate.matchQuality === "family_fallback") hasFamilyFallback = true;
    const provider = estimate.rate?.provider
      ?? (current === "unknown" && estimate.billingMode !== "plan" && model.metered !== false ? inferredProvider(model.label) : undefined);
    const providerStatus = provider ? catalog?.sources?.[provider] : undefined;
    for (const source of [estimate.sourceStatus, providerStatus]) {
      if (source?.status === "failed") failedProviders.add(source.provider);
    }
    const pricedRate = estimate.rate ?? estimate.referenceRate;
    const fetchedAt = pricedRate?.sourceTier === "seed" ? undefined : pricedRate?.fetchedAt;
    if ((current === "cached_fallback" || estimate.referenceFreshness === "cached_fallback") && fetchedAt && (!oldestCachedAt || Date.parse(fetchedAt) < Date.parse(oldestCachedAt))) oldestCachedAt = fetchedAt;
    switch (estimate.billingMode) {
      case "api":
        apiCostUsd += estimate.costUsd ?? 0;
        hasApiCost = true;
        pricedModelCount++;
        break;
      case "plan-equivalent":
        planEquivalentUsd += estimate.costUsd ?? 0;
        hasPlanEquivalent = true;
        pricedModelCount++;
        break;
      case "local-free":
        localFreeCount++;
        if (estimate.referenceCostUsd !== undefined) {
          hasLocalReference = true;
          localReferenceUsd += estimate.referenceCostUsd;
        }
        break;
      case "plan":
      case "unknown":
        unpricedMeteredCount++;
        break;
    }
  }
  return {
    totalEstimatedUsd: pricedModelCount || localFreeCount ? apiCostUsd + planEquivalentUsd : null,
    apiCostUsd, planEquivalentUsd, localReferenceUsd, hasLocalReference, pricedModelCount, unpricedMeteredCount, localFreeCount, hasApiCost, hasPlanEquivalent,
    freshness, hasFamilyFallback, failedProviders: [...failedProviders],
    ...(oldestCachedAt && { oldestCachedAt }),
    allLocalFree: localFreeCount > 0 && pricedModelCount === 0 && unpricedMeteredCount === 0,
  };
}

export function formatUsdCost(usd: number, options?: { compact?: boolean }): string {
  if (usd <= 0) return "$0.00";
  if (options?.compact) return usd < 0.001 ? "<$0.001" : `$${usd.toFixed(usd < 0.1 ? 3 : 2)}`;
  if (usd < 0.0001) return "<$0.0001";
  return `$${usd.toFixed(usd < 0.01 ? 4 : usd < 1 ? 3 : 2)}`;
}

export function formatPriceRateSummary(rate: ModelPriceRate, locale: string): string {
  const zh = locale.startsWith("zh");
  const units = zh ? "每百万 token" : "per 1M tokens";
  const input = zh ? "输入" : "Input";
  const output = zh ? "输出" : "Output";
  const cached = zh ? "缓存输入" : "Cached input";
  return `${input} $${rate.inputPerMillionUsd} · ${output} $${rate.outputPerMillionUsd}`
    + (rate.cachedInputPerMillionUsd === undefined ? "" : ` · ${cached} $${rate.cachedInputPerMillionUsd}`)
    + ` / ${units}`;
}
