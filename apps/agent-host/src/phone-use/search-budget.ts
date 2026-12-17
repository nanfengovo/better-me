export const DEFAULT_SCROLLS = 12;
export const MAX_SCROLLS = 30;
export const SEARCH_WINDOW = 4;
const MAX_ADAPTIVE_SCROLLS = 100;

// Large single-app targets need multiple grants on compact two-card screens.
// Explicit scroll limits and the initial search window stay unchanged.
export function adaptiveScrollLimit(target: number): number {
  return target >= 60 ? Math.min(target, MAX_ADAPTIVE_SCROLLS) : MAX_SCROLLS;
}

export interface SearchYield {
  fresh: number;
  matched: number;
  pending: number;
}

export interface SearchBudget {
  recent: SearchYield;
  pages: number;
  remainingJobs: number;
  remainingScrolls: number;
  recommended: number;
  maximum: number;
  canFinish: boolean;
}

// Only an automatic search with no caller-supplied limit gets another tranche.
// Continuing a stagnant feed consumes time without improving the review set.
export function nextSearchBudget(
  history: readonly SearchYield[], remainingJobs: number, scrollCount: number, limit: number,
): SearchBudget | null {
  const remainingScrolls = Math.min(limit, MAX_ADAPTIVE_SCROLLS) - scrollCount;
  if (remainingJobs <= 0 || remainingScrolls <= 0 || !history.length) return null;
  const recent = history.reduce((sum, page) => ({
    fresh: sum.fresh + page.fresh, matched: sum.matched + page.matched, pending: sum.pending + page.pending,
  }), { fresh: 0, matched: 0, pending: 0 });
  if (!recent.fresh && !recent.matched) return null;
  if (scrollCount >= MAX_SCROLLS && !recent.matched) return null;
  const canFinish = recent.matched + recent.pending === 0;
  // Give an active but low-yield feed one exploratory extension.
  if (canFinish && scrollCount > DEFAULT_SCROLLS) return null;
  // Reassess at the original boundary even if a grant starts just before it.
  const untilCheck = scrollCount < MAX_SCROLLS ? MAX_SCROLLS - scrollCount : remainingScrolls;
  const maximum = Math.min(remainingScrolls, untilCheck, canFinish ? SEARCH_WINDOW : 6);
  const estimate = recent.matched
    ? Math.ceil(remainingJobs * history.length / recent.matched)
    : SEARCH_WINDOW;
  return {
    recent, pages: history.length, remainingJobs, remainingScrolls,
    recommended: Math.min(maximum, estimate), maximum, canFinish,
  };
}
