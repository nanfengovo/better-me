import { estimateModelCost, type PricingCatalogSnapshot } from "@better-me/core";
import { fetchProviderPricing, PricingFetchError } from "./fetchers.js";
import { isRegistrySource, PRICING_PROVIDERS, PRICING_SOURCE_URLS, type PricingProvider } from "./sources.js";
import { SqlitePricingStore } from "./sqlite-store.js";

type Options = {
  allowNetwork?: boolean;
  fetchFn?: typeof fetch;
  networkSettingsPath?: string;
  now?: () => Date;
  cooldownMs?: number;
  failureCooldownMs?: number;
};
type RefreshOptions = {
  providers?: readonly string[];
  force?: boolean;
  reason?: string;
};

function providerFor(label: string): PricingProvider | undefined {
  const id = (label.split("·").at(-1) ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:privacy-cloud|local(?:-embed)?|coding|training-[\w.-]+):)+/, "")
    .replace(/^models\//, "");
  if (/^(?:openai\/|gpt-|o[134](?:-|$))/.test(id)) return "openai";
  if (/^deepseek[-/]/.test(id)) return "deepseek";
  if (/^(?:google\/|gemini[-/])/.test(id)) return "gemini";
  if (/^(?:anthropic\/|claude-)/.test(id)) return "anthropic";
}

export class PricingSyncService {
  private readonly active = new Map<PricingProvider, Promise<void>>();
  private readonly shutdown = new AbortController();
  private readonly now: () => Date;
  private readonly cooldownMs: number;
  private readonly failureCooldownMs: number;

  constructor(readonly store: SqlitePricingStore, private readonly options: Options = {}) {
    this.now = options.now ?? (() => new Date());
    this.cooldownMs = options.cooldownMs ?? 60_000;
    this.failureCooldownMs = options.failureCooldownMs ?? 15_000;
  }

  snapshot(): PricingCatalogSnapshot {
    return this.store.snapshot();
  }

  async refresh(options: RefreshOptions = {}): Promise<PricingCatalogSnapshot> {
    this.shutdown.signal.throwIfAborted();
    const providers = [...new Set(options.providers ?? PRICING_PROVIDERS)];
    for (const provider of providers) {
      if (!Object.hasOwn(PRICING_SOURCE_URLS, provider)) throw new Error("unknown_pricing_provider");
    }
    const results = await Promise.allSettled(providers.map(async provider => this.refreshProvider(provider as PricingProvider, options.force)));
    this.shutdown.signal.throwIfAborted();
    for (const result of results) if (result.status === "rejected") throw result.reason;
    return this.snapshot();
  }

  private refreshProvider(provider: PricingProvider, force = false) {
    const active = this.active.get(provider);
    if (active) return active;
    const previous = this.store.getSyncSource(provider);
    if (!force && previous?.lastAttemptAt) {
      const cooldown = previous.status === "failed" ? this.failureCooldownMs : this.cooldownMs;
      if (this.now().getTime() - Date.parse(previous.lastAttemptAt) < cooldown) return;
    }
    const work = this.syncProvider(provider, previous).finally(() => this.active.delete(provider));
    this.active.set(provider, work);
    return work;
  }

  private async syncProvider(provider: PricingProvider, previous: ReturnType<SqlitePricingStore["getSyncSource"]>) {
    const signal = this.shutdown.signal;
    let result: Awaited<ReturnType<typeof fetchProviderPricing>>;
    try {
      result = await fetchProviderPricing(provider, {
        fetchFn: this.options.fetchFn, previous, signal, networkSettingsPath: this.options.networkSettingsPath,
      });
    } catch (error) {
      if (signal.aborted) return;
      this.store.recordProviderSyncFailure(provider, {
        sourceUrl: previous?.sourceUrl || PRICING_SOURCE_URLS[provider][0],
        attemptedAt: this.now().toISOString(),
        errorCode: error instanceof PricingFetchError ? error.code : "network_error",
        errorMessage: error instanceof PricingFetchError ? error.message : "Could not reach the pricing source.",
      });
      return;
    }
    if (signal.aborted) return;
    const checkedAt = this.now().toISOString();
    if (result.kind === "not-modified") {
      this.store.recordProviderNotModified(provider, { ...result, checkedAt });
    } else {
      this.store.applyProviderSyncSuccess(provider, {
        ...result, fetchedAt: checkedAt, sourceTier: isRegistrySource(provider) ? "registry" : "official",
      });
    }
  }

  refreshInBackground(options?: RefreshOptions) {
    if (this.options.allowNetwork === false || this.shutdown.signal.aborted) return;
    void this.refresh(options).catch(() => {
      // Background work must never affect usage reporting or model execution.
    });
  }

  ensureFreshForModels(labels: readonly string[], catalog?: PricingCatalogSnapshot) {
    if (this.options.allowNetwork === false || this.shutdown.signal.aborted || labels.length === 0) return;
    const prices = catalog ?? this.snapshot();
    const providers = new Set<PricingProvider>();
    for (const label of labels) {
      const estimate = estimateModelCost({ label }, prices);
      const quality = estimate.matchQuality;
      const localModel = estimate.billingMode === "local-free" && estimate.normalizedModel !== "capability:ollama";
      if (localModel || estimate.rate?.provider === "open-weights" || quality === "none") {
        providers.add("openrouter");
        providers.add("registry");
      }
      if (quality !== "none" && quality !== "family_fallback") continue;
      const provider = providerFor(label);
      if (provider) providers.add(provider);
      providers.add("registry");
    }
    if (providers.size) this.refreshInBackground({ providers: [...providers], reason: "unknown_model" });
  }

  close() {
    this.shutdown.abort();
    this.store.close();
  }
}
