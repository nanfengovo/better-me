import assert from "node:assert/strict";
import test from "node:test";
import { BUILT_IN_PRICING_SEED, BUILT_IN_PRICING_ALIASES, estimateModelCost, formatUsdCost, lookupModelPrice, normalizeOpenWeightId, summarizeUsageCost } from "../dist/index.js";

test("cached input is billed once and clamped to reported input", () => {
  const usage = { label: "gpt-5.4", inputTokens: 1_000_000, outputTokens: 1_000_000 };
  assert.equal(estimateModelCost(usage).costUsd, 17.5);
  assert.equal(estimateModelCost({ ...usage, cachedInputTokens: 400_000 }).costUsd, 16.6);
  assert.equal(estimateModelCost({ ...usage, cachedInputTokens: 2_000_000 }).costUsd, 15.25);
  assert.equal(estimateModelCost({ ...usage, cachedInputTokens: -10 }).costUsd, 17.5);
  assert.equal(estimateModelCost({ ...usage, label: "gpt-3.5-turbo", cachedInputTokens: 400_000 }).costUsd, 2);
});

test("provider labels and snapshot suffixes resolve to specific catalog entries", () => {
  for (const [label, id, input] of [
    ["ChatGPT · gpt-5.4", "gpt-5.4", 2.5],
    ["gpt-5.3-codex", "gpt-5.3-codex", 1.75],
    ["gpt-5-mini", "gpt-5-mini", 0.25],
    ["models/gemini-2.5-flash", "gemini-2.5-flash", 0.30],
    ["gemini-2.5-flash-lite", "gemini-2.5-flash-lite", 0.10],
    ["gemini-3.1-pro-preview", "gemini-3.1-pro", 2],
    ["deepseek/deepseek-flash", "deepseek-flash", 0.30],
    ["deepseek-v4-pro", "deepseek-v4-pro", 1.32],
    ["openai/gpt-4o-mini", "gpt-4o-mini", 0.15],
    ["gpt-4o-2024-11-20", "gpt-4o", 2.5],
    ["claude-sonnet-4-5-20250929", "claude-sonnet-4-5", 3],
    ["claude-sonnet-4.5", "claude-sonnet-4-5", 3],
  ]) {
    assert.equal(lookupModelPrice(label)?.id, id, label);
    assert.equal(lookupModelPrice(label)?.inputPerMillionUsd, input, label);
  }
  assert.equal(lookupModelPrice("gpt-5.6-sol"), undefined);
  assert.equal(lookupModelPrice("gpt-5.4-pro"), undefined);
});

test("Ollama cloud models and unmetered calls are never considered free", () => {
  for (const label of ["gemma4:e2b-it-qat", "qwen2.5:latest", "local:llama3", "deepseek-r1:latest", "capability:ollama"]) {
    assert.equal(estimateModelCost({ label }).billingMode, "local-free", label);
    assert.equal(estimateModelCost({ label }).costUsd, 0, label);
  }
  for (const label of ["gemma4:31b-cloud", "local:gemma4:31b-cloud"]) {
    const estimate = estimateModelCost({ label, inputTokens: 1_000_000 });
    assert.equal(estimate.billingMode, "api", label);
    assert.equal(estimate.rate?.id, "gemma-4-31b");
    assert.equal(estimate.costUsd, 0.14);
  }
  assert.equal(estimateModelCost({ label: "local:llama3", metered: false }).billingMode, "unmetered");
  assert.equal(estimateModelCost({ label: "ChatGPT · unlisted", kind: "chatgpt" }).billingMode, "plan");
  assert.equal(estimateModelCost({ label: "Codex · gpt-5.3-codex", kind: "native" }).billingMode, "plan-equivalent");
});

test("USD formatting preserves tiny positive estimates and uses fixed precision", () => {
  for (const [usd, compact, detailed] of [
    [-1, "$0.00", "$0.00"],
    [0, "$0.00", "$0.00"],
    [0.00001, "<$0.001", "<$0.0001"],
    [0.0001, "<$0.001", "$0.0001"],
    [0.001, "$0.001", "$0.0010"],
    [0.0048, "$0.005", "$0.0048"],
    [0.01, "$0.010", "$0.010"],
    [0.1, "$0.10", "$0.100"],
    [1, "$1.00", "$1.00"],
  ]) {
    assert.equal(formatUsdCost(usd, { compact: true }), compact);
    assert.equal(formatUsdCost(usd), detailed);
  }
});

test("usage summaries separate API cost, plan equivalents, free usage and missing rates", () => {
  const api = { label: "gpt-5.4", metered: true, inputTokens: 1_000_000, outputTokens: 0 };
  const plan = { ...api, label: "ChatGPT · gpt-5.4", kind: "chatgpt" };
  const local = { ...api, label: "local:llama3" };
  const unknown = { ...api, label: "unlisted" };
  const unmetered = { ...api, label: "cli", metered: false };
  assert.deepEqual(summarizeUsageCost([api, plan, local, unknown, unmetered], { [api.label]: { cachedInputTokens: 1_000_000 } }), {
    totalEstimatedUsd: 2.75,
    apiCostUsd: 0.25,
    planEquivalentUsd: 2.5,
    pricedModelCount: 2,
    unpricedMeteredCount: 1,
    localFreeCount: 1,
    localReferenceUsd: 0.02,
    hasLocalReference: true,
    hasApiCost: true,
    hasPlanEquivalent: true,
    allLocalFree: false,
    freshness: "seed_fallback",
    hasFamilyFallback: false,
    failedProviders: [],
  });
  assert.equal(summarizeUsageCost([local, unmetered]).allLocalFree, true);
  assert.equal(summarizeUsageCost([unknown, unmetered]).totalEstimatedUsd, null);
});

test("dynamic prices overlay seeds by source tier and preserve exact snapshots", () => {
  const seed = BUILT_IN_PRICING_SEED.find(rate => rate.id === "gpt-5.4");
  assert.equal(seed.sourceTier, "seed");
  assert.ok(BUILT_IN_PRICING_ALIASES.some(alias => alias.aliasId === "gpt-5.6-sol"));
  const official = { ...seed, inputPerMillionUsd: 3, sourceTier: "official", fetchedAt: "2026-11-24T00:00:00.000Z" };
  const registry = { ...official, inputPerMillionUsd: 2, sourceTier: "registry" };
  const catalog = { rates: [official, registry] };
  const usage = { label: "ChatGPT · gpt-5.6-sol", kind: "chatgpt", inputTokens: 1_000_000 };
  assert.equal(lookupModelPrice(usage.label, catalog).id, "gpt-5.4");
  const estimate = estimateModelCost(usage, catalog);
  assert.equal(estimate.costUsd, 3);
  assert.equal(estimate.matchQuality, "family_fallback");
  assert.equal(estimate.matchedModelId, "gpt-5.4");
  assert.equal(estimate.freshness, "live");
  assert.equal(estimateModelCost(usage).freshness, "seed_fallback");
  assert.equal(estimateModelCost(usage).matchQuality, "family_fallback");

  const exact = { ...official, id: "gpt-5.6-sol", inputPerMillionUsd: 4 };
  assert.equal(estimateModelCost(usage, { rates: [exact] }).matchQuality, "exact");
  const normalized = estimateModelCost({ ...usage, label: "openai/gpt-5.6-sol-2026-11-24" }, { rates: [exact] });
  assert.equal(normalized.matchQuality, "normalized");
  assert.equal(normalized.costUsd, 4);
  const override = { ...exact, sourceTier: "user_override", inputPerMillionUsd: 7 };
  const custom = estimateModelCost(usage, { rates: [override, exact] });
  assert.equal(custom.matchQuality, "user_override");
  assert.equal(custom.freshness, "user_override");
  assert.equal(custom.costUsd, 7);
});

test("summaries report failed providers, oldest cached confirmation and family estimates", () => {
  const openai = { provider: "openai", sourceUrl: "https://openai.com", status: "failed", modelsParsed: 1 };
  const anthropic = { provider: "anthropic", sourceUrl: "https://platform.claude.com", status: "pending", modelsParsed: 1 };
  const oldestCachedAt = "2026-10-01T00:00:00Z";
  const rates = [
    { ...lookupModelPrice("gpt-5.4"), sourceTier: "official", fetchedAt: "2026-11-01T00:00:00Z" },
    { ...lookupModelPrice("claude-sonnet-4-5"), sourceTier: "official", fetchedAt: oldestCachedAt },
  ];
  const catalog = { rates, sources: { openai, anthropic } };
  const models = ["gpt-5.6-sol", "gpt-5.4", "claude-sonnet-99", "gemini-2.5-flash", "local:llama", "codex"]
    .map(label => ({ label, metered: true, inputTokens: 1_000_000 }));
  const summary = summarizeUsageCost(models, undefined, catalog);
  assert.equal(summary.freshness, "cached_fallback");
  assert.equal(summary.hasFamilyFallback, true);
  assert.deepEqual(summary.failedProviders, ["openai"]);
  assert.equal(summary.oldestCachedAt, oldestCachedAt);
  for (const label of ["unlisted:cloud", "unknown-model", "model-0", "codex"]) {
    const estimate = estimateModelCost({ label }, catalog);
    assert.equal(estimate.billingMode, "unknown", label);
    assert.equal(estimate.costUsd, null, label);
  }
});

test("local model variants use cloud references and unknown sized tags use parameter tiers", () => {
  for (const [label, id] of [
    ["gemma4:e2b-it-qat", "gemma-4-e2b"],
    ["gemma4:e4b-it", "gemma-4-e4b"],
    ["gemma4:26b-a4b", "gemma-4-26b-a4b"],
    ["qwen2.5:14b-instruct-q4_K_M", "qwen-2.5-14b"],
    ["llama3.3:70b", "llama-3.3-70b"],
    ["local:llama3", "llama-3.1-8b"],
    ["coding:qwen3:8b", "qwen-3-8b"],
    ["training-mock:deepseek-r1:7b", "deepseek-r1-8b"],
    ["mistral:latest", "mistral-7b"],
    ["phi4:14b", "phi-4"],
  ]) {
    const result = estimateModelCost({ label, inputTokens: 1_000_000 });
    assert.equal(result.billingMode, "local-free", label);
    assert.equal(result.costUsd, 0, label);
    assert.equal(result.referenceRate?.id, id, label);
    assert.ok(result.referenceCostUsd > 0, label);
  }
  for (const label of ["my-local-model:14b-q4", "qwen9:14b"]) {
    const result = estimateModelCost({ label, inputTokens: 1_000_000 });
    assert.equal(result.referenceMatchQuality, "size_tier_fallback");
    assert.equal(result.referenceRate?.id, "size-tier-14b");
    assert.equal(result.referenceCostUsd, 0.08);
  }
  assert.equal(normalizeOpenWeightId("constructor"), "constructor");
  for (const label of ["unlisted", "model-0", "capability:ollama", "unlisted:cloud", "qwen9:14b-cloud"]) {
    assert.equal(estimateModelCost({ label }).referenceRate, undefined, label);
    assert.equal(summarizeUsageCost([{ label }]).hasLocalReference, false, label);
  }
  assert.equal(estimateModelCost({ label: "gemma4:31b:cloud", kind: "native" }).billingMode, "plan-equivalent");
  assert.equal(estimateModelCost({ label: "unlisted:cloud", kind: "chatgpt" }).billingMode, "unknown");
});

test("local references track the registry that supplied the rate", () => {
  const usage = { label: "gemma4:e2b-it-qat", inputTokens: 1_000_000, cachedInputTokens: 500_000 };
  const seed = BUILT_IN_PRICING_SEED.find(rate => rate.id === "gemma-4-e2b");
  const openrouter = { provider: "openrouter", sourceUrl: seed.sourceUrl, status: "failed", modelsParsed: 10 };
  const registry = { provider: "registry", sourceUrl: "https://models.dev/api.json", status: "ok", modelsParsed: 10 };
  const rate = { ...seed, sourceTier: "registry", inputPerMillionUsd: 0.06, cachedInputPerMillionUsd: 0.02 };
  const catalog = { rates: [rate], sources: { openrouter, registry } };
  const estimate = estimateModelCost(usage, catalog);
  assert.equal(estimate.referenceCostUsd, 0.04);
  assert.equal(estimate.referenceFreshness, "cached_fallback");
  assert.equal(estimate.freshness, "local");
  assert.equal(estimateModelCost(usage, { ...catalog, rates: [{ ...rate, sourceUrl: registry.sourceUrl }] }).referenceFreshness, "live");
  const summary = summarizeUsageCost([usage], undefined, catalog);
  assert.equal(summary.localReferenceUsd, 0.04);
  assert.equal(summary.hasLocalReference, true);
  assert.equal(summary.apiCostUsd, 0);
  assert.equal(summary.totalEstimatedUsd, 0);
  assert.deepEqual(summary.failedProviders, ["openrouter"]);
  const seedSummary = summarizeUsageCost([usage], undefined, { rates: [], sources: { openrouter } });
  assert.deepEqual(seedSummary.failedProviders, ["openrouter"]);
  assert.equal(seedSummary.localReferenceUsd, 0.02);
});

test("telemetry route prefixes resolve cloud API rates while explicit ollama prefixes stay local-free", () => {
  for (const [label, expectedId, expectedInput] of [
    ["privacy-cloud:gpt-4o", "gpt-4o", 2.5],
    ["privacy-cloud:openai/gpt-4o-mini", "gpt-4o-mini", 0.15],
    ["coding:gpt-4o-mini", "gpt-4o-mini", 0.15],
    ["training-diagnose:deepseek-chat", "deepseek-chat", 0.27],
    ["privacy-cloud:models/gemini-2.5-flash", "gemini-2.5-flash", 0.30],
    ["ChatGPT · privacy-cloud:gpt-5.4", "gpt-5.4", 2.5],
  ]) {
    assert.equal(lookupModelPrice(label)?.id, expectedId, label);
    assert.equal(lookupModelPrice(label)?.inputPerMillionUsd, expectedInput, label);
    const estimate = estimateModelCost({ label, inputTokens: 1_000_000 });
    assert.equal(estimate.billingMode, "api", label);
    assert.equal(estimate.costUsd, expectedInput, label);
  }

  for (const [label, expectedRefId] of [
    ["local:gemma4:e2b", "gemma-4-e2b"],
    ["local-embed:qwen2.5", "qwen-2.5-7b"],
    ["ollama/qwen2.5", "qwen-2.5-7b"],
    ["ollama/llama3.2", "llama-3.2-3b"],
    ["coding:ollama/qwen2.5", "qwen-2.5-7b"],
  ]) {
    assert.equal(lookupModelPrice(label), undefined, label);
    const estimate = estimateModelCost({ label, inputTokens: 1_000_000 });
    assert.equal(estimate.billingMode, "local-free", label);
    assert.equal(estimate.costUsd, 0, label);
    assert.equal(estimate.referenceRate?.id, expectedRefId, label);
  }

  const ollamaCloud = estimateModelCost({ label: "ollama/gemma4:31b-cloud", inputTokens: 1_000_000 });
  assert.equal(ollamaCloud.billingMode, "api");
  assert.equal(ollamaCloud.rate?.id, "gemma-4-31b");

  const failedOpenAi = { provider: "openai", sourceUrl: "https://openai.com", status: "failed", modelsParsed: 1 };
  const unknownPrefixed = summarizeUsageCost([{ label: "privacy-cloud:gpt-99-unknown", metered: true, inputTokens: 1000 }], undefined, {
    rates: [],
    sources: { openai: failedOpenAi },
  });
  assert.deepEqual(unknownPrefixed.failedProviders, ["openai"]);
});

test("Antigravity effort suffixes strip cleanly and Gemini 4 / Orchestrator classify as plan", () => {
  for (const [label, expectedId, expectedInput] of [
    ["Antigravity · claude-opus-5-5-high", "claude-opus-5-5", 5],
    ["Antigravity · claude-opus-5-5-low", "claude-opus-5-5", 5],
    ["Antigravity · claude-sonnet-5-5-medium", "claude-sonnet-5-5", 3],
  ]) {
    assert.equal(lookupModelPrice(label)?.id, expectedId, label);
    const estimate = estimateModelCost({ label, kind: "native", inputTokens: 1_000_000, outputTokens: 0 });
    assert.equal(estimate.billingMode, "plan-equivalent", label);
    assert.equal(estimate.normalizedModel, expectedId, label);
    assert.equal(estimate.costUsd, expectedInput, label);
  }

  for (const [label, normalizedModel] of [
    ["Antigravity · gemini-4-neon-high", "gemini-4-neon"],
    ["Antigravity · gemini-4-neon-xhigh", "gemini-4-neon"],
    ["Antigravity · gemini-4-carbon-medium", "gemini-4-carbon"],
    ["Antigravity · gemini-4-hydrogen-low", "gemini-4-hydrogen"],
    ["Antigravity · gemini-pro-orchestrator-neon", "gemini-pro-orchestrator-neon"],
    ["Antigravity · gemini-pro-orchestrator", "gemini-pro-orchestrator"],
  ]) {
    const estimate = estimateModelCost({ label, kind: "native", metered: true, inputTokens: 100_000, outputTokens: 1_000 });
    assert.equal(estimate.billingMode, "plan", label);
    assert.equal(estimate.costUsd, null, label);
    assert.equal(estimate.normalizedModel, normalizedModel, label);
  }

  const failedGemini = { provider: "gemini", sourceUrl: "https://ai.google.dev", status: "failed", modelsParsed: 0 };
  const summary = summarizeUsageCost(
    [
      { label: "Antigravity · gemini-4-neon-high", kind: "native", metered: true, inputTokens: 50_000, outputTokens: 500 },
      { label: "Antigravity · claude-sonnet-5-5-high", kind: "native", metered: true, inputTokens: 1_000_000, outputTokens: 0 },
    ],
    undefined,
    { rates: [], sources: { gemini: failedGemini } },
  );
  assert.equal(summary.planEquivalentUsd, 3);
  assert.equal(summary.pricedModelCount, 1);
  assert.equal(summary.unpricedMeteredCount, 1);
  assert.deepEqual(summary.failedProviders, []);
});

test("multi-account Antigravity and Native CLI slot labels resolve to plan or reference pricing without regressions", () => {
  for (const [label, expectedNormalized] of [
    ["Antigravity (副号) · gemini-4-neon-high", "gemini-4-neon"],
    ["Antigravity (agy_sub01) · gemini-4-carbon-medium", "gemini-4-carbon"],
    ["Antigravity (Work) · gemini-pro-orchestrator-neon", "gemini-pro-orchestrator-neon"],
    ["antigravity:agy_1234 · gemini-4-neon-xhigh", "gemini-4-neon"],
  ]) {
    const estimate = estimateModelCost({ label, kind: "native", metered: true, inputTokens: 100_000, outputTokens: 2_000 });
    assert.equal(estimate.billingMode, "plan", label);
    assert.equal(estimate.costUsd, null, label);
    assert.equal(estimate.normalizedModel, expectedNormalized, label);
  }

  for (const [label, expectedId, expectedInput] of [
    ["Antigravity (副号) · claude-opus-5-5-high", "claude-opus-5-5", 5],
    ["claude-code@acct_1234 · opus", "claude-opus-5-5", 5],
    ["claude-code@acct_1234 · opus-high", "claude-opus-5-5", 5],
    ["Claude Code · sonnet", "claude-sonnet-5-5", 3],
    ["Claude Code (工作号) · haiku-medium", "claude-haiku-5-5", 1],
    ["codex@acct_1234 · o3", "o3", 2],
    ["codex@acct_1234 · gpt-5.4-high", "gpt-5.4", 2.5],
    ["codex@acct_1234 · o4-mini-medium", "o4-mini", 1.1],
    ["gemini-cli@acct_1234 · gemini-2.5-pro-high", "gemini-2.5-pro", 1.25],
    ["gemini-cli@acct_1234 · gemini-2.5-flash-medium", "gemini-2.5-flash", 0.3],
  ]) {
    assert.equal(lookupModelPrice(label)?.id, expectedId, label);
    const estimate = estimateModelCost({ label, kind: "native", metered: true, inputTokens: 1_000_000, outputTokens: 0 });
    assert.equal(estimate.billingMode, "plan-equivalent", label);
    assert.equal(estimate.matchedModelId, expectedId, label);
    assert.equal(estimate.costUsd, expectedInput, label);
  }

  const failedGemini = { provider: "gemini", sourceUrl: "https://ai.google.dev", status: "failed", modelsParsed: 0 };
  const summary = summarizeUsageCost(
    [
      { label: "Antigravity (副号) · gemini-4-neon-high", kind: "native", metered: true, inputTokens: 80_000, outputTokens: 1_000 },
      { label: "claude-code@acct_1234 · opus", kind: "native", metered: true, inputTokens: 1_000_000, outputTokens: 0 },
      { label: "Claude Code · sonnet", kind: "native", metered: true, inputTokens: 1_000_000, outputTokens: 0 },
      { label: "codex@acct_1234 · o3", kind: "native", metered: true, inputTokens: 1_000_000, outputTokens: 0 },
    ],
    undefined,
    { rates: [], sources: { gemini: failedGemini } },
  );
  assert.equal(summary.planEquivalentUsd, 10);
  assert.equal(summary.pricedModelCount, 3);
  assert.equal(summary.unpricedMeteredCount, 1);
  assert.equal(summary.hasFamilyFallback, false);
  assert.deepEqual(summary.failedProviders, []);
});
