import type { PlatformSearchInput } from "@better-me/source-adapters/browser-contracts";

type PlatformSearchProvider = PlatformSearchInput["provider"];

export function liveBatchPageBudget(depth: "quick" | "standard" | "deep" = "standard", requested?: number): number {
  return Math.max(1, Math.min(50, Math.trunc(requested ?? (depth === "deep" ? 50 : depth === "standard" ? 20 : 5))));
}

export function liveBatchCardBudget(depth: "quick" | "standard" | "deep" = "standard"): number {
  return depth === "deep" ? 3000 : depth === "standard" ? 1500 : 500;
}

export function liveBatchProviderPageBudget(
  provider: PlatformSearchProvider,
  depth: "quick" | "standard" | "deep" = "standard",
  requested?: number,
): number {
  return provider === "boss" || provider === "zhaopin" ? 1 : liveBatchPageBudget(depth, requested);
}

/**
 * BOSS renders one virtual result list instead of numbered search pages. Its
 * coverage must therefore be expressed as scroll batches, independently from
 * the page budget used by numbered providers.
 */
export function liveBatchScrollBudget(
  provider: PlatformSearchProvider,
  depth: "quick" | "standard" | "deep" = "standard",
): number {
  if (provider !== "boss") return 0;
  return depth === "deep" ? 300 : depth === "standard" ? 80 : 20;
}

export const EMBEDDED_BOSS_CARD_LIMIT = 100;

export function embeddedSearchBudget(provider: PlatformSearchProvider, depth?: "quick" | "standard" | "deep") {
  return { pageLimit: 1, scrollLimit: liveBatchScrollBudget(provider, depth), cardLimit: provider === "boss" ? EMBEDDED_BOSS_CARD_LIMIT : 50 };
}
