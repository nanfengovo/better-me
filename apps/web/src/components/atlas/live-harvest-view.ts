import type { LiveBatchProviderResultClient, LiveBatchSearchReceipt, LiveBatchSearchStreamEvent } from "../../lib/platform-search-client";
import { liveCardIdentity } from "./live-card-identity";
import { preferLiveCardEvidence } from "./live-platform-import-utils";
import { resolvePlatformSearchRegion } from "@better-me/source-adapters/browser-contracts";

export type LiveHarvestQuery = {
  keyword: string;
  /** An explicit selection, independent of which providers sent a receipt. */
  requestedProviders?: readonly LiveBatchProviderResultClient["provider"][];
  region?: string;
  districtCode?: string;
  market?: "domestic" | "global";
  countryCodes?: string[];
  regionGroups?: string[][];
};

export type LiveHarvestCard = {
  provider: LiveBatchProviderResultClient["provider"];
  platform: LiveBatchProviderResultClient["platform"];
  card: LiveBatchProviderResultClient["cards"][number];
};

export type LiveHarvestProvider = {
  provider: LiveBatchProviderResultClient["provider"];
  platform: LiveBatchProviderResultClient["platform"];
  status: LiveBatchProviderResultClient["status"] | "running" | "queued" | "cancelled";
  missingReceipt?: boolean;
  cardCount: number;
  progressCardsCaptured?: number;
  coverage: LiveBatchProviderResultClient["coverage"];
  warnings: string[];
  error?: string;
  pagesVisited: number;
  scrollSteps: number;
};

type ReportedSource = Pick<LiveBatchProviderResultClient, "provider" | "platform" | "status" | "coverage" | "cards" | "warnings" | "error">
  & { missingReceipt?: boolean };

/** Interrupted requests are presentation state, never validated source receipts. */
export type LiveHarvestReport = LiveBatchSearchReceipt & {
  interrupted?: Array<ReportedSource & { status: "error"; missingReceipt: true }>;
};

function addProgress(base: ReportedSource["coverage"], extra: ReportedSource["coverage"]) {
  return {
    ...base,
    pagesVisited: base.pagesVisited + extra.pagesVisited, pageLimit: base.pageLimit + extra.pageLimit,
    scrollSteps: base.scrollSteps + extra.scrollSteps, scrollLimit: base.scrollLimit + extra.scrollLimit,
    cardLimit: Math.max(base.cardLimit, extra.cardLimit),
  };
}

/** Sum only the last absolute progress for each term without a terminal
 * receipt. Display and totals share this view. The writer only sees results. */
export function reportedHarvestSources(report: LiveHarvestReport): ReportedSource[] {
  const sources = report.results.map(source => source.status === "ready" || !source.cards.length ? source : { ...source, cards: [] });
  if (!report.interrupted?.length) return sources;
  const byProvider = new Map<ReportedSource["provider"], ReportedSource>(sources.map(source => [source.provider, source]));
  for (const lost of report.interrupted) {
    const current = byProvider.get(lost.provider);
    if (!current) {
      byProvider.set(lost.provider, lost);
      continue;
    }
    const coverage = addProgress(current.coverage, lost.coverage);
    const unique = new Map(current.cards.map(card => [liveCardIdentity(card.url, current.provider), card]));
    for (const card of lost.cards) {
      const key = liveCardIdentity(card.url, lost.provider);
      const previous = unique.get(key);
      unique.set(key, previous ? preferLiveCardEvidence(previous, card) : card);
    }
    byProvider.set(lost.provider, {
      ...current, coverage, cards: [...unique.values()].slice(0, coverage.cardLimit || unique.size),
      error: current.error ?? lost.error,
    });
  }
  return [...byProvider.values()];
}

export type LiveHarvestView = {
  capturedAt: string;
  query: LiveHarvestQuery;
  cards: LiveHarvestCard[];
  providers: LiveHarvestProvider[];
  totalCards: number;
  scopeSummary?: { capturedCards: number; outside: LiveHarvestCard[]; unknown: LiveHarvestCard[] };
};

export type LiveHarvestProgress = {
  provider: LiveHarvestProvider["provider"];
  platform: LiveHarvestProvider["platform"];
  status: "running" | "queued";
  cardsCaptured: number;
  pagesVisited: number;
  scrollSteps: number;
  pageLimit: number;
  scrollLimit: number;
  cardLimit: number;
  /** Source-validated new cards in this progress event, not all candidates. */
  cards?: LiveHarvestCard[];
};

const stopReasonLabel: Record<LiveHarvestProvider["coverage"]["stopReason"], string> = {
  exhausted: "列表读取结束",
  page_limit: "达到页数预算",
  scroll_limit: "达到滚动预算",
  card_limit: "达到岗位预算",
  no_progress: "读取未取得进展",
  gate: "登录或安全验证阻断",
  error: "读取异常（展开查看原因）",
  cancelled: "已取消",
};

export function liveHarvestStopReasonLabel(
  status: LiveHarvestProvider["status"],
  stopReason: LiveHarvestProvider["coverage"]["stopReason"],
  failureKind?: LiveHarvestProvider["coverage"]["failureKind"],
): string {
  if (stopReason === "gate") {
    if (failureKind === "platform_limit") return "平台访问受限（限流或拒绝访问）";
    if (failureKind === "login" || status === "login_required") return "需要登录";
    if (failureKind === "verification" || status === "verification_required") return "需要安全验证";
  }
  if (stopReason === "no_progress" || stopReason === "error") {
    if (failureKind === "timeout") return "页面加载超时";
    if (failureKind === "layout") return "列表结构未识别";
    if (failureKind === "network") return "页面连接失败";
    if (failureKind === "http") return "原站请求失败";
    if (failureKind === "pagination") return "翻页未确认";
  }
  if (stopReason === "no_progress") {
    if (status === "unknown_layout") return "页面未识别或加载超时";
    if (status === "ready") return "页码或列表未确认变化";
  }
  if (stopReason === "error" && status === "ready") return "部分分页读取失败";
  return stopReasonLabel[stopReason];
}

export function getLiveHarvestPage<T>(items: readonly T[], requestedPage: number, pageSize = 50) {
  const safePageSize = Number.isFinite(pageSize) ? Math.max(1, Math.floor(pageSize)) : 50;
  const pageCount = Math.max(1, Math.ceil(items.length / safePageSize));
  const pageIndex = Number.isFinite(requestedPage)
    ? Math.max(0, Math.min(pageCount - 1, Math.floor(requestedPage)))
    : 0;
  const start = pageIndex * safePageSize;
  return {
    items: items.slice(start, start + safePageSize),
    pageIndex,
    pageCount,
    firstItem: items.length === 0 ? 0 : start + 1,
    lastItem: Math.min(start + safePageSize, items.length),
  };
}

export function buildLiveHarvestView(
  receipt: LiveHarvestReport,
  query: LiveHarvestQuery,
): LiveHarvestView {
  const cards: LiveHarvestCard[] = [];
  const seen = new Set<string>();
  const providers = reportedHarvestSources(receipt).map((result) => {
    let cardCount = 0;
    for (const card of result.cards) {
      const identity = liveCardIdentity(card.url, result.provider);
      if (seen.has(identity)) continue;
      seen.add(identity);
      cards.push({ provider: result.provider, platform: result.platform, card });
      cardCount++;
    }
    return {
      provider: result.provider,
      platform: result.platform,
      status: result.status,
      ...(result.missingReceipt ? { missingReceipt: true } : {}),
      cardCount,
      coverage: result.coverage,
      warnings: result.warnings,
      pagesVisited: result.coverage.pagesVisited,
      scrollSteps: result.coverage.scrollSteps,
      ...(result.error ? { error: result.error } : {}),
    };
  });

  return {
    capturedAt: receipt.capturedAt,
    query: {
      ...query,
      keyword: query.keyword.trim(),
      ...(query.region?.trim() ? { region: query.region.trim() } : {}),
      ...(query.districtCode ? { districtCode: query.districtCode } : {}),
    },
    cards,
    providers,
    totalCards: cards.length,
  };
}

/** Receipts already aggregate keywords. Keep streamed cards and any providers still awaiting a receipt. */
export function mergeLiveHarvestViews(
  previous: LiveHarvestView | null,
  next: LiveHarvestView,
): LiveHarvestView {
  if (!previous || !matchesLiveHarvestQuery(previous, next.query)) return next;
  const cardsByIdentity = new Map(previous.cards.map((entry) => [
    liveCardIdentity(entry.card.url, entry.provider),
    entry,
  ]));
  for (const entry of next.cards) {
    const identity = liveCardIdentity(entry.card.url, entry.provider);
    const old = cardsByIdentity.get(identity);
    if (!old || preferLiveCardEvidence(old.card, entry.card) !== old.card) cardsByIdentity.set(identity, entry);
  }

  const providersById = new Map(previous.providers.map((provider) => [provider.provider, provider]));
  // Pending coverage is provisional. A final result supersedes it, including
  // diagnostics from a previous attempt that has since succeeded.
  for (const provider of next.providers) providersById.set(provider.provider, provider);

  const cards = [...cardsByIdentity.values()];
  const providers = [...providersById.values()].map((provider) => ({
    ...provider,
    cardCount: cards.filter((entry) => entry.provider === provider.provider).length,
  }));
  return { ...next, cards, providers, totalCards: cards.length };
}

export function buildLiveHarvestProgressView(
  previous: LiveHarvestView | null,
  query: LiveHarvestQuery,
  progress: LiveHarvestProgress,
  result?: LiveBatchProviderResultClient,
  capturedAt = new Date().toISOString(),
): LiveHarvestView {
  if (previous && !matchesLiveHarvestQuery(previous, query)) previous = null;
  const results = new Map((previous?.providers ?? []).map((provider) => [provider.provider, provider]));
  if (result) {
    const current = results.get(result.provider);
    results.set(result.provider, {
      provider: result.provider,
      platform: result.platform,
      status: result.status,
      cardCount: current?.cardCount ?? 0,
      progressCardsCaptured: result.cards.length,
      coverage: result.coverage,
      warnings: [...new Set([...(current?.warnings ?? []), ...result.warnings])],
      pagesVisited: current?.pagesVisited ?? result.coverage.pagesVisited,
      scrollSteps: current?.scrollSteps ?? result.coverage.scrollSteps,
      ...((result.error ?? current?.error) ? { error: result.error ?? current?.error } : {}),
    });
  } else {
    const current = results.get(progress.provider);
    results.set(progress.provider, {
      provider: progress.provider,
      platform: progress.platform,
      status: progress.status,
      cardCount: current?.cardCount ?? 0,
      progressCardsCaptured: progress.cardsCaptured,
      coverage: {
        pagesVisited: progress.pagesVisited,
        pageLimit: progress.pageLimit,
        scrollSteps: progress.scrollSteps,
        scrollLimit: progress.scrollLimit,
        cardLimit: progress.cardLimit,
        stopReason: "page_limit",
        partial: true,
      },
      warnings: current?.warnings ?? [],
      pagesVisited: progress.pagesVisited,
      scrollSteps: progress.scrollSteps,
    });
  }
  let cards = previous?.cards ?? [];
  const incoming = [
    ...(result?.status === "ready" ? result.cards.map((card) => ({ provider: result.provider, platform: result.platform, card })) : []),
    ...(progress.cards ?? []),
  ];
  // Metadata arrives much more often than cards. Keep this path independent of
  // the accumulated card count and retain the reference used by list consumers.
  if (incoming.length > 0) {
    const byIdentity = new Map(cards.map(entry => [liveCardIdentity(entry.card.url, entry.provider), entry]));
    let changed = false;
    for (const entry of incoming) {
      const identity = liveCardIdentity(entry.card.url, entry.provider);
      const old = byIdentity.get(identity);
      if (old && preferLiveCardEvidence(old.card, entry.card) === old.card) continue;
      byIdentity.set(identity, entry);
      changed = true;
      if (!old) {
        const provider = results.get(entry.provider);
        if (provider) results.set(entry.provider, { ...provider, cardCount: provider.cardCount + 1 });
      }
    }
    if (changed) cards = [...byIdentity.values()];
  }
  const providers = [...results.values()];
  return {
    capturedAt,
    query: previous?.query ?? {
      ...query,
      keyword: query.keyword.trim(),
      ...(query.region?.trim() ? { region: query.region.trim() } : {}),
      ...(query.districtCode ? { districtCode: query.districtCode } : {}),
    },
    cards,
    providers,
    totalCards: cards.length,
  };
}

/** Apply cheap stream metadata separately from the cumulative provider receipt. */
export function applyLiveBatchStreamEvent(
  previous: LiveHarvestView | null,
  receipt: LiveHarvestReport,
  query: LiveHarvestQuery,
  event: LiveBatchSearchStreamEvent,
): LiveHarvestView {
  if (event.type === "provider-result") {
    // The pipeline receipt includes all completed keywords. Replacing its
    // coverage with event.result would reduce it to the last keyword only.
    // Other providers in this receipt may still be reading a later keyword.
    // Only settle the provider that actually sent this event.
    const result = receipt.results.find(entry => entry.provider === event.result.provider) ?? event.result;
    const others = receipt.results.filter(entry => entry.provider !== result.provider
      && !previous?.providers.some(item => item.provider === entry.provider));
    const interrupted = receipt.interrupted?.filter(entry => entry.provider === result.provider);
    return mergeLiveHarvestViews(previous, buildLiveHarvestView({ ...receipt, results: [...others, result], interrupted }, query));
  }

  let prior = receipt.results.find(entry => entry.provider === event.provider)?.coverage;
  for (const pending of receipt.interrupted ?? []) {
    if (pending.provider === event.provider) prior = prior ? addProgress(prior, pending.coverage) : pending.coverage;
  }
  return buildLiveHarvestProgressView(previous, query, {
    provider: event.provider,
    platform: event.platform,
    status: event.type === "provider-queued" ? "queued" : "running",
    cardsCaptured: event.type === "provider-progress" ? event.cardsCaptured : 0,
    pagesVisited: (prior?.pagesVisited ?? 0) + (event.type === "provider-progress" ? event.pagesVisited : 0),
    scrollSteps: (prior?.scrollSteps ?? 0) + (event.type === "provider-progress" ? event.scrollSteps : 0),
    pageLimit: (prior?.pageLimit ?? 0) + event.pageLimit,
    scrollLimit: (prior?.scrollLimit ?? 0) + event.scrollLimit,
    cardLimit: event.cardLimit,
    ...(event.type === "provider-progress" && event.cards?.length
      ? { cards: event.cards.map((card) => ({ provider: event.provider, platform: event.platform, card })) }
      : {}),
  }, undefined, receipt.capturedAt);
}

/** Resolve transient provider states when the SSE request ends without receipts. */
export function settleLiveHarvestView(
  view: LiveHarvestView | null,
  settlement: { outcome: "cancelled" } | { outcome: "error"; message: string },
): LiveHarvestView | null {
  if (!view) return null;
  const cancelled = settlement.outcome === "cancelled";
  const providers = view.providers.map((provider) => {
    if (provider.status !== "queued" && provider.status !== "running") return provider;
    const wasQueued = provider.status === "queued";
    const alreadyRead = provider.pagesVisited > 0 || provider.scrollSteps > 0 || provider.cardCount > 0;
    const reason = cancelled ? "cancelled" as const : "error" as const;
    const message = cancelled
      ? wasQueued
        ? alreadyRead ? "已停止，当前检索词尚未开始读取。保留此前的页面和卡片。" : "本轮已请求停止，此平台尚未开始读取，没有最终回执。"
        : "本轮已请求停止，此平台未返回最终回执；已验证卡片仍保留。"
      : wasQueued
        ? alreadyRead ? "当前检索词开始前搜索中断。保留此前的页面和卡片。" : "实时搜索在此平台开始前中断，未收到该平台最终回执。"
        : `${settlement.message}；未收到该平台最终回执，已验证卡片仍保留。`;
    return {
      ...provider,
      status: cancelled ? "cancelled" as const : "error" as const,
      coverage: { ...provider.coverage, stopReason: reason, partial: true },
      warnings: [...new Set([...provider.warnings, message])],
      error: message,
    };
  });
  return { ...view, providers };
}

function normalizeSearchValue(value: string | undefined): string {
  return (value ?? "").trim().replace(/\s+/gu, " ").toLocaleLowerCase();
}

function normalizeQueryRegion(value: string | undefined): string {
  // Coverage metadata can temporarily expose the stable ID instead of its label.
  // Only explicit, unambiguous catalog aliases are equivalent; never infer a city.
  return (value && resolvePlatformSearchRegion(value)?.id) || normalizeSearchValue(value);
}

export function matchesLiveHarvestQuery(
  view: LiveHarvestView,
  query: LiveHarvestQuery,
): boolean {
  return normalizeSearchValue(view.query.keyword) === normalizeSearchValue(query.keyword)
    && (view.query.market ?? "") === (query.market ?? "")
    && JSON.stringify([...(view.query.countryCodes ?? [])].sort()) === JSON.stringify([...(query.countryCodes ?? [])].sort())
    && JSON.stringify(view.query.regionGroups ?? []) === JSON.stringify(query.regionGroups ?? [])
    && normalizeQueryRegion(view.query.region) === normalizeQueryRegion(query.region)
    && (view.query.districtCode ?? "") === (query.districtCode ?? "");
}
