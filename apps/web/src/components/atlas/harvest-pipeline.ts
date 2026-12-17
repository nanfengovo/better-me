import { jobSearchSynonyms } from "../../lib/job-search-synonyms";
import { liveBatchPageBudget } from "../../lib/live-search-budgets";
import type { AtlasDataset } from "@better-me/opportunities";
import { PLATFORM_SEARCH_PROVIDERS } from "@better-me/source-adapters/browser-contracts";
import {
  runLivePlatformBatchSearch,
  releaseLivePlatformSearchTabs,
  type LiveBatchProviderResultClient,
  type LiveBatchSearchReceipt,
  type LiveBatchSearchStreamEvent,
} from "../../lib/platform-search-client";
import {
  buildChinaRegionFilter,
  type ChinaRegionSelection,
} from "./china-regions";
import { scopeLiveHarvestCards } from "./harvest-scope";
import { liveCardIdentity } from "./live-card-identity";
import { preferLiveCardEvidence } from "./live-platform-import-utils";
import { reportedHarvestSources, type LiveHarvestQuery, type LiveHarvestReport } from "./live-harvest-view";
import type { LivePlatformImportSummary } from "./live-platform-auto-import";
import { HarvestCheckpointError, LiveCardCommitQueue } from "./live-card-commit-queue";
import { HARVEST_PROVIDERS, finishedProviderRead, harvestProviderIntervention, isGatedHarvestProvider, type HarvestCheckpoint, type HarvestCheckpointSnapshot, type HarvestProvider } from "./harvest-checkpoint";
import type { createAtlasSourceClient } from "./service-client";

const mergedStopReasonPriority: Record<LiveBatchProviderResultClient["coverage"]["stopReason"], number> = {
  gate: 8,
  error: 7,
  cancelled: 6,
  no_progress: 5,
  card_limit: 4,
  scroll_limit: 3,
  page_limit: 2,
  exhausted: 1,
};

function outcomePriority(entry: LiveBatchProviderResultClient) {
  if (harvestProviderIntervention(entry)) return 10;
  if (entry.coverage.failureKind === "platform_limit") return 9;
  return mergedStopReasonPriority[entry.coverage.stopReason];
}

type FailedLiveQuery = {
  term: string;
  error: string;
  providers: readonly LiveBatchProviderResultClient["provider"][];
};

/**
 * Merge sequential keyword captures without losing page evidence or claiming
 * that one query covered another query's pages. Each provider keeps a summed
 * budget across the queried terms and a hard card cap for the merged result.
 */
export function mergeLiveBatchSearchReceipts(
  receipts: readonly LiveBatchSearchReceipt[],
  queryTerms: readonly string[],
  failedQueries: readonly FailedLiveQuery[] = [],
): LiveBatchSearchReceipt {
  if (receipts.length === 0) {
    return { capturedAt: new Date().toISOString(), results: [] };
  }

  const byProvider = new Map<LiveBatchProviderResultClient["provider"], LiveBatchProviderResultClient[]>();
  for (const receipt of receipts) {
    for (const result of receipt.results) {
      const current = byProvider.get(result.provider);
      if (current) current.push(result);
      else byProvider.set(result.provider, [result]);
    }
  }

  const results: LiveBatchProviderResultClient[] = [];
  for (const entries of byProvider.values()) {
    const first = entries[0]!;
    const providerFailures = failedQueries.filter(query => query.providers.includes(first.provider));
    const cardLimit = first.coverage.cardLimit;
    const cardsByIdentity = new Map<string, LiveBatchProviderResultClient["cards"][number]>();
    for (const entry of entries) {
      for (const card of entry.cards) {
        const identity = liveCardIdentity(card.url, entry.provider);
        const previous = cardsByIdentity.get(identity);
        cardsByIdentity.set(identity, previous ? preferLiveCardEvidence(previous, card) : card);
      }
    }
    const uniqueCardCount = cardsByIdentity.size;
    const cards = [...cardsByIdentity.values()].slice(0, cardLimit);
    const rawCardCount = entries.reduce((total, entry) => total + entry.rawCardCount, 0);
    const pagesVisited = entries.reduce((total, entry) => total + entry.coverage.pagesVisited, 0);
    const pageLimit = entries.reduce((total, entry) => total + entry.coverage.pageLimit, 0);
    const scrollSteps = entries.reduce((total, entry) => total + entry.coverage.scrollSteps, 0);
    const scrollLimit = entries.reduce((total, entry) => total + entry.coverage.scrollLimit, 0);
    const capReached = uniqueCardCount > cardLimit;
    // Keep status, diagnostic and stop reason from the same outcome. A later
    // empty page cannot clear a gate or make an interrupted search conclusive.
    const primary = entries.reduce((best, entry) => outcomePriority(entry) >= outcomePriority(best) ? entry : best);
    const intervention = harvestProviderIntervention(primary);
    const failedStream = providerFailures.length > 0 && outcomePriority(primary) < mergedStopReasonPriority.error;
    const stopReason = isGatedHarvestProvider(primary) ? "gate"
      : failedStream ? "error"
      : capReached && outcomePriority(primary) < mergedStopReasonPriority.card_limit ? "card_limit"
      : primary.coverage.stopReason;
    const failureKind = intervention === "verification_required" ? "verification"
      : intervention === "login_required" ? "login"
      : failedStream ? undefined : primary.coverage.failureKind;
    const warnings = [...new Set(entries.flatMap((entry) => entry.warnings))];
    for (const entry of entries) {
      if (entry !== primary && entry.error && !warnings.includes(entry.error)) warnings.push(entry.error);
    }
    if (queryTerms.length > 1 && entries.length + providerFailures.length === queryTerms.length) {
      warnings.push(`本平台串行检索 ${queryTerms.length} 个技术词并合并去重：${queryTerms.join("、")}`);
    }
    if (providerFailures.length > 0) {
      warnings.push(...providerFailures.map(({ term, error }) => `技术词 ${term} 读取失败：${error}`));
    }

    results.push({
      ...primary,
      status: cards.length > 0 ? "ready" : failedStream ? "error" : intervention ?? primary.status,
      ...(failedStream ? { error: providerFailures.at(-1)!.error } : {}),
      cards,
      rawCardCount,
      warnings: [...new Set(warnings)],
      coverage: {
        cardLimit,
        pagesVisited,
        pageLimit,
        scrollSteps,
        scrollLimit,
        stopReason,
        ...(failureKind ? { failureKind } : {}),
        partial: stopReason !== "exhausted",
      },
    });
  }

  return {
    capturedAt: receipts[receipts.length - 1]!.capturedAt,
    results,
  };
}

export type ClientPipelineStage =
  | "intent-expansion"
  | "platform-harvest"
  | "cas-ingestion"
  | "enterprise-intelligence"
  | "spatial-geocoding"
  | "completed";

export type ClientPipelineProgress = {
  stage: ClientPipelineStage;
  stageIndex: number;
  totalStages: number;
  message: string;
  stats?: Record<string, number | string>;
};

export type { LiveCommitStats } from "./live-card-commit-queue";

export type OpportunityHarvestClientPipelineOptions = {
  client: ReturnType<typeof createAtlasSourceClient>;
  checkpoint?: HarvestCheckpoint;
  keyword: string;
  companyName?: string;
  region?: string;
  chinaSelection?: ChinaRegionSelection;
  marketScope?: Pick<LiveHarvestQuery, "market" | "countryCodes">;
  /** Accepted by older callers. The job service owns all source enrichment. */
  enableWebSearch?: boolean;
  enrichAfterCommit?: boolean;
  /** Explicit per-run screenshot sharing. Never restored from the checkpoint. */
  visualFallback?: boolean;
  initialSnapshot?: AtlasDataset;
  depth?: "quick" | "standard" | "deep";
  maxPages?: number;
  providers?: readonly HarvestProvider[];
  signal?: AbortSignal;
  onLiveResults?: (receipt: LiveHarvestReport, query: LiveHarvestQuery) => void;
  onLiveProgress?: (event: LiveBatchSearchStreamEvent, receipt: LiveHarvestReport, query: LiveHarvestQuery) => void;
  /** Opt in to SSE streaming commits even when `onLiveProgress` is omitted. */
  streamCommits?: boolean;
  onCardsCommitted?: (snapshot: AtlasDataset, stats: { totalAdded: number; totalUpdated: number }, jobIds: readonly string[]) => void;
  onSnapshotAvailable?: (snapshot: AtlasDataset) => void;
  /** Includes durable per-card conflicts even if a later platform is stopped. */
  onImportFailures?: (failures: LivePlatformImportSummary["importFailures"]) => void;
};

/**
 * OpportunityHarvestChainedClientPipeline
 *
 * Five logical stages; harvesting and the single-writer commit queue overlap.
 * Source enrichment runs separately in the job service.
 *
 * Stage 1: Dynamic Semantic Intent & Query Expansion (DomainTaxonomy)
 * Stage 2: Multi-Platform Concurrent Live Harvest (CDP / Multi-Page)
 * Stage 3: CAS Chunked Ingestion & Deduplicated Commit
 * Stage 4: Source-disclosed Administrative Areas & Automatic Company Classification
 * Stage 5: Location Status Summary (No Inferred Office Coordinates)
 */
export class OpportunityHarvestChainedClientPipeline {
  private client: ReturnType<typeof createAtlasSourceClient>;
  private keyword: string;
  private companyName?: string;
  private region?: string;
  private chinaSelection?: ChinaRegionSelection;
  private marketScope?: OpportunityHarvestClientPipelineOptions["marketScope"];
  private visualFallback: boolean;
  private depth?: "quick" | "standard" | "deep";
  private maxPages?: number;
  private providers: readonly HarvestProvider[];
  private signal?: AbortSignal;
  private callerSignal?: AbortSignal;
  private readonly checkpointFailureController = new AbortController();

  private listeners: Array<(p: ClientPipelineProgress) => void> = [];
  private domainSynonyms: string[] = [];
  private batchReceipt?: LiveHarvestReport;
  private currentSnapshot?: AtlasDataset;
  private summary?: LivePlatformImportSummary;
  // Keep the CAS commit counts across stages. Stage 4 builds the user-facing
  // summary after enrichment, so relying on its local counters would otherwise
  // report zero even when stage 3 already committed new or updated jobs.
  private committedAdded = 0;
  private committedUpdated = 0;
  private committedCards = 0;
  private confirmedJobIds: readonly string[] = [];
  private importFailures: LivePlatformImportSummary["importFailures"] = [];
  private skippedStaleByPlatform: ReadonlyMap<string, number> = new Map();
  private commitQueue?: LiveCardCommitQueue;
  private checkpoint?: HarvestCheckpoint;
  private checkpointSnapshot?: HarvestCheckpointSnapshot;
  private checkpointInitialization?: Promise<void>;
  private readonly persistedProviderResults = new Map<string, string>();
  private frozenQueryTerms?: string[];
  private harvestHasErrors = false;
  private failedQueryTerms = 0;
  private initialSnapshot?: AtlasDataset;
  private onCardsCommittedCallback?: (snapshot: AtlasDataset, stats: { totalAdded: number; totalUpdated: number }, jobIds: readonly string[]) => void;
  private onSnapshotAvailableCallback?: (snapshot: AtlasDataset) => void;
  private onLiveResultsCallback?: OpportunityHarvestClientPipelineOptions["onLiveResults"];
  private onLiveProgressCallback?: OpportunityHarvestClientPipelineOptions["onLiveProgress"];
  private streamCommits: boolean;
  private onImportFailuresCallback?: OpportunityHarvestClientPipelineOptions["onImportFailures"];

  constructor(options: OpportunityHarvestClientPipelineOptions) {
    this.client = options.client;
    this.checkpoint = options.checkpoint;
    this.companyName = options.companyName;
    this.keyword = options.keyword.trim();
    this.region = options.region?.trim();
    this.chinaSelection = options.chinaSelection;
    this.marketScope = options.marketScope;
    this.visualFallback = options.visualFallback === true;
    this.depth = options.depth;
    this.maxPages = options.maxPages;
    this.providers = options.providers ?? HARVEST_PROVIDERS;
    this.callerSignal = options.signal;
    this.signal = options.checkpoint
      ? options.signal ? AbortSignal.any([options.signal, this.checkpointFailureController.signal]) : this.checkpointFailureController.signal
      : options.signal;
    this.initialSnapshot = options.initialSnapshot;
    this.onCardsCommittedCallback = options.onCardsCommitted;
    this.onSnapshotAvailableCallback = options.onSnapshotAvailable;
    this.onLiveResultsCallback = options.onLiveResults;
    this.onLiveProgressCallback = options.onLiveProgress;
    this.streamCommits = options.streamCommits === true;
    this.onImportFailuresCallback = options.onImportFailures;
    if (this.initialSnapshot) {
      this.currentSnapshot = this.initialSnapshot;
    }
  }

  onProgress(listener: (p: ClientPipelineProgress) => void): this {
    this.listeners.push(listener);
    return this;
  }

  private createCommitQueue(): LiveCardCommitQueue {
    return new LiveCardCommitQueue({
      client: this.client,
      checkpoint: this.checkpoint,
      onCheckpointFailure: error => { this.checkpointFailureController.abort(error); },
      signal: this.signal,
      onStats: (stats, failures) => {
        this.importFailures = failures;
        try { this.onImportFailuresCallback?.(structuredClone(failures)); } catch { /* observer only */ }
        this.committedAdded = stats.totalAdded;
        this.committedUpdated = stats.totalUpdated;
        this.emit("cas-ingestion", 3,
          `流式入库：新增 ${stats.totalAdded} 岗、更新 ${stats.totalUpdated} 岗；待提交 ${stats.pendingCards} 张卡片${stats.failedCards ? `，失败 ${stats.failedCards} 张` : ""}。`,
          { ...stats });
      },
      onSnapshot: (snapshot, stats, jobIds) => {
        this.currentSnapshot = snapshot;
        try { this.onCardsCommittedCallback?.(snapshot, { totalAdded: stats.totalAdded, totalUpdated: stats.totalUpdated }, jobIds); } catch { /* observer only */ }
        try { this.onSnapshotAvailableCallback?.(snapshot); } catch { /* observer only */ }
      },
    });
  }

  private async enqueueResult(result: LiveBatchProviderResultClient, capturedAt: string): Promise<void> {
    if (result.status !== "ready" || !this.commitQueue) return;
    await this.commitQueue.enqueue({ provider: result.provider, platform: result.platform, cards: this.scopedCards(result.provider, result.platform, result.cards), capturedAt, cardLimit: result.coverage.cardLimit });
  }

  private liveQuery(): LiveHarvestQuery {
    const china = this.marketScope?.market === "domestic" ? buildChinaRegionFilter(this.chinaSelection ?? {}) : undefined;
    return { keyword: this.keyword, ...(this.region ? { region: this.region } : {}), ...this.marketScope,
      ...(china ? { regionGroups: china.workRegionGroups,
        countryCodes: china.workCountryCodes.length ? china.workCountryCodes : this.marketScope?.countryCodes } : {}),
      ...(this.chinaSelection?.districtCode ? { districtCode: this.chinaSelection.districtCode } : {}) };
  }

  private scopedCards(provider: LiveBatchProviderResultClient["provider"], platform: LiveBatchProviderResultClient["platform"], cards: LiveBatchProviderResultClient["cards"]) {
    if (!this.marketScope) return cards;
    return scopeLiveHarvestCards(cards.map(card => ({ provider, platform, card })), this.liveQuery()).matching.map(entry => entry.card);
  }

  private queryTerms(): string[] {
    if (this.frozenQueryTerms) return this.frozenQueryTerms;
    const maxQueryTerms = this.depth === "quick" ? 2 : this.depth === "deep" ? 6 : 3;
    return [...new Set(this.domainSynonyms.map(term => term.trim()).filter(Boolean))].slice(0, maxQueryTerms);
  }

  private async persistCheckpoint(operation: () => Promise<void>): Promise<void> {
    try { await operation(); }
    catch (error) { throw this.commitQueue?.stopAfterCheckpointFailure(error) ?? new HarvestCheckpointError(error); }
  }

  private initializeCheckpoint(): Promise<void> {
    if (!this.checkpoint) return Promise.resolve();
    return this.checkpointInitialization ??= (async () => {
      // Read the durable intent before expanding it: a changed taxonomy must
      // not silently change which queries a recovered run is responsible for.
      try { this.checkpointSnapshot = await this.checkpoint!.read(); }
      catch (error) { throw new HarvestCheckpointError(error); }
      if (!this.domainSynonyms.length) this.stage1_ExpandIntent();
      this.frozenQueryTerms = this.checkpointSnapshot.run.queryTerms ?? this.queryTerms();
      this.providers = this.checkpointSnapshot.run.providers ?? this.checkpointSnapshot.run.input.providers ?? this.providers;
      await this.persistCheckpoint(() => this.checkpoint!.initialize(this.frozenQueryTerms!, this.providers));
      for (const value of this.checkpointSnapshot.providers) this.persistedProviderResults.set(`${value.term}\0${value.result.provider}`, JSON.stringify(value.result));
      this.commitQueue ??= this.createCommitQueue();
      this.batchReceipt = this.includeRecoveredCards(mergeLiveBatchSearchReceipts(
        this.checkpointSnapshot.providers.map(value => ({ capturedAt: value.capturedAt, results: [value.result] })), this.frozenQueryTerms,
      ));
      if (this.batchReceipt.results.length) this.publishLiveResults();
      await this.commitQueue.restore(this.checkpointSnapshot.batches);
      // Complete original receipt reconciliation before new browser work.
      // This is a barrier, not finish(): live page batches still use this queue.
      await this.commitQueue.waitForPending();
    })();
  }

  /** Captured pages can outlive their stream's terminal provider message. */
  private includeRecoveredCards(receipt: LiveBatchSearchReceipt, interrupted?: LiveHarvestReport["interrupted"]): LiveBatchSearchReceipt {
    if (!this.checkpointSnapshot?.batches.length) return receipt;
    const results = new Map(receipt.results.map(result => [result.provider, result]));
    for (const batch of this.checkpointSnapshot.batches) {
      const previous = results.get(batch.provider);
      // The latest attempt already carries the saved cards. Do not add the
      // startup placeholder (or its guessed budget) to a fresh interruption.
      if (!previous && interrupted?.some(source => source.provider === batch.provider)) continue;
      const byIdentity = new Map(previous?.cards.map(card => [liveCardIdentity(card.url, batch.provider), card]));
      let changed = false;
      for (const card of batch.cards) {
        const identity = liveCardIdentity(card.url, batch.provider), old = byIdentity.get(identity);
        if (old && preferLiveCardEvidence(old, card) === old) continue;
        byIdentity.set(identity, card);
        changed = true;
      }
      if (!changed) continue;
      const cards = [...byIdentity.values()];
      const warning = "保留上次已捕获的来源卡片；未完成的平台将重新读取查询，不恢复虚拟列表滚动位置。";
      results.set(batch.provider, previous ? {
        ...previous, status: "ready", cards,
        ...(harvestProviderIntervention(previous) ? { coverage: { ...previous.coverage, stopReason: "gate", partial: true,
          failureKind: harvestProviderIntervention(previous) === "login_required" ? "login" : "verification" } } : {}),
        rawCardCount: Math.max(previous.rawCardCount, cards.length),
        warnings: [...new Set([...previous.warnings, warning])],
      } : {
        provider: batch.provider, platform: batch.platform, pageUrl: batch.pageUrl, status: "ready", cards, rawCardCount: cards.length,
        warnings: [warning], coverage: { pagesVisited: 0, pageLimit: this.maxPages ?? 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 3000, stopReason: "cancelled", partial: true },
      });
    }
    return { ...receipt, results: [...results.values()] };
  }

  private async persistProvider(term: string, result: LiveBatchProviderResultClient, capturedAt: string): Promise<void> {
    await this.enqueueResult(result, capturedAt);
    if (!this.checkpoint) return;
    const key = `${term}\0${result.provider}`;
    const fingerprint = JSON.stringify(result);
    // SSE's final receipt repeats the same validated result with a server
    // timestamp. Preserve the first durable endpoint instead of rewriting it.
    if (this.persistedProviderResults.get(key) === fingerprint) return;
    await this.persistCheckpoint(() => this.checkpoint!.recordProvider({ term, result, capturedAt }));
    this.persistedProviderResults.set(key, fingerprint);
  }

  private publishLiveResults(): void {
    if (!this.batchReceipt) return;
    try {
      this.onLiveResultsCallback?.(this.batchReceipt, this.liveQuery());
    } catch (error) {
      console.error("[pipeline] onLiveResults callback error:", error);
    }
  }

  private emit(
    stage: ClientPipelineStage,
    stageIndex: number,
    message: string,
    stats?: Record<string, number | string>,
  ): void {
    const event: ClientPipelineProgress = {
      stage,
      stageIndex,
      totalStages: 5,
      message,
      ...(stats ? { stats } : {}),
    };
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch { /* Progress observers do not own the pipeline. */ }
    }
  }

  /**
   * Stage 1: Dynamic Semantic Intent & Query Expansion
   */
  stage1_ExpandIntent(): this {
    this.domainSynonyms = this.companyName ? [this.keyword] : jobSearchSynonyms(this.keyword, this.depth === "deep");
    this.emit("intent-expansion", 1, `本轮使用 ${this.domainSynonyms.length} 个检索表达`, {
      synonyms: this.domainSynonyms.join(", "),
    });
    return this;
  }

  /**
   * Stage 2: Multi-Platform Concurrent Live Harvest
   */
  async stage2_HarvestLivePlatforms(): Promise<this> {
    const collectionSessionId = crypto.randomUUID();
    let acknowledged = false;
    try {
      return await this.harvestLivePlatforms(collectionSessionId, () => { acknowledged = true; });
    } finally {
      // Older local services omit the capability acknowledgement. Never infer
      // ownership from an arbitrary returned target or release another run.
      if (acknowledged) await releaseLivePlatformSearchTabs(collectionSessionId).catch(() => {
        console.warn("[pipeline] 采集后台页清理尚未确认；服务保留所有权并有界重试，不影响已保存岗位。");
      });
    }
  }

  private async harvestLivePlatforms(collectionSessionId: string, acknowledge: () => void): Promise<this> {
    await this.initializeCheckpoint();
    if (this.domainSynonyms.length === 0) this.stage1_ExpandIntent();

    const t0 = Date.now();
    const queryTerms = this.queryTerms();
    const queryTermTotal = queryTerms.length;
    const receipts: LiveBatchSearchReceipt[] = [];
    const receiptIndexes = new Map<string, number>();
    const completedTerms = new Set<string>();
    let skippedQueryTerms = 0;
    const upsertReceipt = (term: string, receipt: LiveBatchSearchReceipt) => {
      const index = receiptIndexes.get(term);
      if (index === undefined) { receiptIndexes.set(term, receipts.length); receipts.push(receipt); }
      else receipts[index] = receipt;
    };
    for (const provider of this.checkpointSnapshot?.providers ?? []) {
      if (!queryTerms.includes(provider.term)) continue;
      const previous = receipts[receiptIndexes.get(provider.term) ?? -1];
      upsertReceipt(provider.term, { capturedAt: provider.capturedAt, results: [...(previous?.results ?? []), provider.result] });
    }
    const failedQueries: FailedLiveQuery[] = [];
    // Keep failures without a terminal message out of the validated receipts,
    // the import queue and the journal. They still belong in the UI and totals.
    const interrupted: NonNullable<LiveHarvestReport["interrupted"]> = [];
    const includeInterrupted = (receipt: LiveBatchSearchReceipt): LiveHarvestReport =>
      interrupted.length ? { ...receipt, interrupted: [...interrupted] } : receipt;
    const aggregateReport = (): LiveHarvestReport => {
      const report = this.includeRecoveredCards(mergeLiveBatchSearchReceipts(receipts, queryTerms, failedQueries), interrupted);
      return includeInterrupted(report);
    };
    // A gate belongs to a platform session, not to a keyword. Keep this set
    // invocation-local: only an explicit continuation may try that platform
    // again. Never manufacture receipts for terms that were not visited.
    const suspendedProviders = new Set<LiveBatchProviderResultClient["provider"]>();
    const suspendGatedProvider = (result: LiveBatchProviderResultClient) => {
      if (isGatedHarvestProvider(result)) {
        suspendedProviders.add(result.provider);
        this.harvestHasErrors = true;
      }
    };

    const providerOutcomeStats = () => {
      const providers = reportedHarvestSources(includeInterrupted(mergeLiveBatchSearchReceipts(receipts, queryTerms, failedQueries)));
      return {
        failedPlatforms: providers.filter((result) => result.status === "error" || result.coverage.stopReason === "error").length,
        blockedPlatforms: providers.filter((result) => harvestProviderIntervention(result) !== undefined).length,
        partialPlatforms: providers.filter((result) => result.coverage.partial).length,
      };
    };

    // Stage 2 can run several synonym searches serially. Keep that progress
    // separate from the platform/page progress emitted by the SSE stream so a
    // completed platform is not mistaken for a completed overall harvest.
    const queryTermStats = (
      index: number,
      queryTerm: string,
      status: "queued" | "running" | "completed" | "failed" | "cancelled" | "skipped",
      extra: Record<string, number | string> = {},
    ): Record<string, number | string> => ({
      queryTermIndex: index,
      queryTermTotal,
      queryTerm,
      queryTermStatus: status,
      completedQueryTerms: completedTerms.size + failedQueries.length,
      skippedQueryTerms,
      failedQueryTerms: failedQueries.length,
      ...providerOutcomeStats(),
      ...extra,
    });

    this.emit(
      "platform-harvest",
      2,
      `实时采集已排队 ${queryTermTotal} 个技术词，等待平台回执...`,
      queryTermStats(0, "", "queued"),
    );

    for (const [index, queryTerm] of queryTerms.entries()) {
      this.signal?.throwIfAborted();
      this.commitQueue?.assertHealthy();
      const priorReceipt = receipts[receiptIndexes.get(queryTerm) ?? -1];
      const currentQueryResults = new Map(priorReceipt?.results.map(result => [result.provider, result]));
      const providers = this.providers.filter(provider => !suspendedProviders.has(provider)
        && (!this.checkpoint || !finishedProviderRead(currentQueryResults.get(provider))));
      if (!providers.length) {
        // Restored receipts count as visited. A term skipped entirely due to
        // an earlier gate has no receipt and must not inflate that count.
        if (currentQueryResults.size) completedTerms.add(queryTerm);
        else skippedQueryTerms++;
        this.emit("platform-harvest", 2, suspendedProviders.size
          ? `技术词 ${index + 1}/${queryTermTotal} 暂不重复访问受限平台：${queryTerm}；其余已读回执保留，未读部分不计作覆盖。`
          : `已恢复技术词 ${index + 1}/${queryTermTotal} 的已读平台回执：${queryTerm}（保留原有覆盖限制）。`,
          queryTermStats(index + 1, queryTerm, currentQueryResults.size ? "completed" : "skipped"));
        continue;
      }
      this.emit(
        "platform-harvest",
        2,
        `正在实时检索技术词 ${index + 1}/${queryTermTotal}：${queryTerm}`,
        queryTermStats(index + 1, queryTerm, "running"),
      );
      const terminalProviders = new Set<LiveBatchProviderResultClient["provider"]>();
      const observed = new Map<HarvestProvider, LiveBatchProviderResultClient["coverage"]>();
      const streamed = new Map<HarvestProvider, Map<string, LiveBatchProviderResultClient["cards"][number]>>();
      const rememberCards = (provider: HarvestProvider, incoming: LiveBatchProviderResultClient["cards"], limit: number) => {
        const cards = streamed.get(provider) ?? new Map<string, LiveBatchProviderResultClient["cards"][number]>();
        for (const card of incoming) {
          const id = liveCardIdentity(card.url, provider);
          const prior = cards.get(id);
          if (prior || cards.size < limit) cards.set(id, prior ? preferLiveCardEvidence(prior, card) : card);
        }
        streamed.set(provider, cards);
      };
      try {
        const capturedAt = new Date().toISOString();
        // Progress counts are absolute for the current term. On recovery its
        // previous incomplete receipt must not be counted a second time.
        const priorTerms = priorReceipt ? receipts.filter(receipt => receipt !== priorReceipt) : receipts;
        const priorCoverage = mergeLiveBatchSearchReceipts(priorTerms, queryTerms, failedQueries);
        const publishStreamProgress = async (event: LiveBatchSearchStreamEvent) => {
          let accumulatedReceipt = priorCoverage;
          this.commitQueue?.assertHealthy();
          // Numeric page/scroll progress must not re-merge every previously
          // captured card. Page cards travel separately on the progress event.
          if (event.type === "provider-result") {
            await this.persistProvider(queryTerm, event.result, capturedAt);
            suspendGatedProvider(event.result);
            terminalProviders.add(event.result.provider);
            streamed.delete(event.result.provider);
            currentQueryResults.set(event.result.provider, event.result);
            upsertReceipt(queryTerm, { capturedAt, results: [...currentQueryResults.values()] });
            accumulatedReceipt = this.includeRecoveredCards(mergeLiveBatchSearchReceipts(receipts, queryTerms, failedQueries), interrupted);
          } else {
            if (event.type === "provider-progress" && event.cards?.length) {
              rememberCards(event.provider, event.cards, event.cardLimit);
            }
            observed.set(event.provider, {
              pageLimit: event.pageLimit, scrollLimit: event.scrollLimit, cardLimit: event.cardLimit,
              pagesVisited: event.type === "provider-progress" ? event.pagesVisited : 0,
              scrollSteps: event.type === "provider-progress" ? event.scrollSteps : 0,
              stopReason: "error", partial: true,
            });
          }
          const query = this.liveQuery();
          try {
            this.onLiveProgressCallback?.(event, includeInterrupted(accumulatedReceipt), query);
          } catch (error) {
            console.error("[pipeline] onLiveProgress callback error:", error);
          }
          if (event.type === "provider-progress" && event.cards?.length && this.commitQueue) {
            await this.commitQueue.enqueue({ provider: event.provider, platform: event.platform, cards: this.scopedCards(event.provider, event.platform, event.cards), capturedAt, cardLimit: event.cardLimit });
          }
        };
        const receipt = await runLivePlatformBatchSearch(
          {
            keyword: queryTerm,
            collectionSessionId,
            browserMode: "managed-background",
            visualFallback: this.visualFallback,
            providers: [...providers],
            ...(this.region ? { regionId: this.region } : {}),
            ...(this.chinaSelection?.districtCode ? { districtCode: this.chinaSelection.districtCode } : {}),
            depth: this.depth ?? "standard",
            maxPages: liveBatchPageBudget(this.depth ?? "quick", this.maxPages),
          },
          this.signal,
          this.onLiveProgressCallback || this.streamCommits ? { onEvent: publishStreamProgress } : undefined,
        );
        if (receipt.collectionSessionId === collectionSessionId) acknowledge();
        for (const result of receipt.results) {
          await this.persistProvider(queryTerm, result, receipt.capturedAt);
          suspendGatedProvider(result);
          currentQueryResults.set(result.provider, result);
        }
        upsertReceipt(queryTerm, { capturedAt: receipt.capturedAt, results: [...currentQueryResults.values()] });
        completedTerms.add(queryTerm);
        if (this.checkpoint && providers.some(provider => !finishedProviderRead(currentQueryResults.get(provider)))) this.harvestHasErrors = true;
        // Publish completed keyword captures immediately. Later synonym reads
        // can take minutes; their wait must not hide cards already captured.
        this.batchReceipt = aggregateReport();
        this.publishLiveResults();
        const cardsFetched = reportedHarvestSources(this.batchReceipt).reduce((total, result) => total + result.cards.length, 0);
        this.emit(
          "platform-harvest",
          2,
          `技术词 ${index + 1}/${queryTermTotal} 已完成：${queryTerm}`,
          queryTermStats(index + 1, queryTerm, "completed", { cardsFetched }),
        );
      } catch (error) {
        if (this.signal?.aborted) throw error;
        if (error instanceof HarvestCheckpointError) throw error;
        this.harvestHasErrors = true;
        const errorMessage = (error instanceof Error ? error.message : "实时读取失败，未返回明确错误信息。").slice(0, 1_000);
        const missing = providers.filter(provider => !terminalProviders.has(provider));
        failedQueries.push({ term: queryTerm, error: errorMessage, providers: missing });
        for (const provider of missing) {
          const platform = PLATFORM_SEARCH_PROVIDERS.find(entry => entry.id === provider)?.name;
          if (!platform) continue;
          const coverage = observed.get(provider) ?? {
            pageLimit: 0, scrollLimit: 0, cardLimit: 0, pagesVisited: 0, scrollSteps: 0, stopReason: "error", partial: true,
          };
          // A retry replaces this term's old outcome in memory. Its saved
          // evidence remains usable, but its counters and cause are stale.
          const previous = currentQueryResults.get(provider);
          if (previous) {
            rememberCards(provider, previous.cards, previous.coverage.cardLimit);
            currentQueryResults.delete(provider);
          }
          for (const batch of this.checkpointSnapshot?.batches ?? []) {
            if (batch.provider === provider) rememberCards(provider, batch.cards, Infinity);
          }
          interrupted.push({
            provider, platform, status: "error", missingReceipt: true, warnings: [],
            coverage, cards: [...(streamed.get(provider)?.values() ?? [])],
            error: `未收到最终回执。${errorMessage}`,
          });
        }
        if (priorReceipt && missing.length) upsertReceipt(queryTerm, { capturedAt: priorReceipt.capturedAt, results: [...currentQueryResults.values()] });

        // Do not wait for all synonym searches before exposing the cards and
        // failure reason already known. The merged receipt carries the
        // warning for providers with cards; the progress stats carry it even
        // when this was the first/all failed query and no provider exists yet.
        this.batchReceipt = aggregateReport();
        this.publishLiveResults();
        const cardsFetched = reportedHarvestSources(this.batchReceipt).reduce((total, result) => total + result.cards.length, 0);
        this.emit(
          "platform-harvest",
          2,
          `技术词 ${index + 1}/${queryTermTotal} 读取失败：${queryTerm}`,
          queryTermStats(index + 1, queryTerm, "failed", { cardsFetched, queryTermError: errorMessage }),
        );
      }
    }
    if (receipts.length === 0) {
      const failedMessage = failedQueries.map(({ term, error }) => `${term}：${error}`).join("；");
      this.emit(
        "platform-harvest",
        2,
        `实时技术词检索全部失败${failedMessage ? `：${failedMessage}` : "。"}`,
        queryTermStats(queryTermTotal, queryTerms.at(-1) ?? "", this.signal?.aborted ? "cancelled" : "failed", {
          ...(failedMessage ? { queryTermError: failedMessage } : {}),
        }),
      );
      throw new Error(failedQueries.length > 0
        ? `实时技术词检索全部失败：${failedMessage}`
        : "实时技术词检索未返回结果。");
    }
    this.failedQueryTerms = failedQueries.length;
    this.batchReceipt = aggregateReport();
    console.log(`[pipeline] Stage 2 HarvestLivePlatforms took ${Date.now() - t0}ms`);
    this.publishLiveResults();

    const providerResults = reportedHarvestSources(this.batchReceipt);
    const readyProviders = providerResults.filter(r => r.cards.length > 0);
    const totalFound = readyProviders.reduce((acc, r) => acc + r.cards.length, 0);
    const coverageMessage = providerResults.map((r) =>
      `${r.platform} ${r.cards.length}岗 / ${r.coverage.pagesVisited}页${r.coverage.scrollSteps ? `·滚${r.coverage.scrollSteps}步` : ""} / ${r.coverage.stopReason}${r.coverage.partial ? "(部分)" : ""}`,
    ).join("；");
    const { failedPlatforms, blockedPlatforms, partialPlatforms } = providerOutcomeStats();
    const queryFailures = failedQueries.length > 0 ? `、${failedQueries.length} 个检索词未收到完整回执` : "";
    const coverageOutcome = failedPlatforms > 0 || blockedPlatforms > 0 || partialPlatforms > 0 || failedQueries.length > 0
      ? `本轮平台读取已结束（部分覆盖 ${partialPlatforms} 个平台，其中 ${failedPlatforms} 个失败、${blockedPlatforms} 个需登录/验证${queryFailures}）`
      : "本轮平台读取已结束";

    const searched = queryTermTotal - skippedQueryTerms;
    const skipped = skippedQueryTerms ? `，跳过 ${skippedQueryTerms} 个` : "";
    this.emit("platform-harvest", 2, `${coverageOutcome}。已处理 ${searched} 个检索词${skipped}。${readyProviders.length} 个平台返回 ${totalFound} 张岗位卡片。${coverageMessage}`, {
      platforms: readyProviders.map((r) => `${r.platform}(${r.cards.length})`).join(", "),
      totalCards: totalFound,
      failedPlatforms,
      blockedPlatforms,
      partialPlatforms,
      ...queryTermStats(
        queryTermTotal,
        queryTerms.at(-1) ?? "",
        this.signal?.aborted ? "cancelled" : "completed",
        { cardsFetched: totalFound },
      ),
    });
    return this;
  }

  /**
   * Stage 3: CAS Chunked Ingestion & Deduplicated Commit
   */
  async stage3_CommitReviewedCards(): Promise<this> {
    if (!this.batchReceipt) throw new Error("Harvest results not available.");
    this.commitQueue ??= this.createCommitQueue();
    for (const result of this.batchReceipt.results) await this.enqueueResult(result, this.batchReceipt.capturedAt);
    const committed = await this.commitQueue.finish();
    this.currentSnapshot = committed.snapshot ?? this.currentSnapshot;
    this.confirmedJobIds = [...committed.touchedJobIds];
    this.importFailures = committed.failures;
    this.skippedStaleByPlatform = committed.skippedStaleByPlatform;
    this.committedAdded = committed.stats.totalAdded;
    this.committedUpdated = committed.stats.totalUpdated;
    this.committedCards = committed.stats.committedCards;
    this.emit("cas-ingestion", 3, `流式提交已排空：新增 ${this.committedAdded} 岗，更新 ${this.committedUpdated} 岗。`, {
      ...committed.stats,
      ...(this.currentSnapshot ? { revision: this.currentSnapshot.revision } : {}),
    });
    return this;
  }

  /**
   * Stage 4 & 5: Source Area Alignment, Company Classification & Location Status
   */
  async stage4_and_5_EnrichAndGeocode(): Promise<LivePlatformImportSummary> {
    if (!this.currentSnapshot && this.committedCards > 0) {
      this.currentSnapshot = await this.client.snapshot({ signal: this.signal });
    }

    const results = this.batchReceipt ? reportedHarvestSources(this.batchReceipt) : [];
    const readyProviders = results.filter(r => r.cards.length > 0);
    const platformCoverage = results.map((result) => ({
      provider: result.provider, platform: result.platform, status: result.status,
      cardsCollected: result.cards.length, coverage: result.coverage,
      ...(result.error ? { error: result.error } : {}),
    }));
    const importedPlatforms = readyProviders.flatMap(r => {
      const unconfirmed = this.importFailures.filter(failure => failure.platform === r.platform).reduce((sum, failure) => sum + failure.cards, 0);
      const confirmed = Math.max(0, this.scopedCards(r.provider, r.platform, r.cards).length - unconfirmed - (this.skippedStaleByPlatform.get(r.platform) ?? 0));
      return confirmed ? [`${r.platform}(${confirmed}岗)`] : [];
    });

    this.summary = {
      snapshot: this.currentSnapshot,
      confirmedJobIds: this.confirmedJobIds,
      importedPlatforms,
      importFailures: this.importFailures,
      loginRequiredPlatforms: results.filter(result => harvestProviderIntervention(result) === "login_required").map(result => result.platform),
      verificationRequiredPlatforms: results.filter(result => harvestProviderIntervention(result) === "verification_required").map(result => result.platform),
      totalCardsFetched: readyProviders.reduce((acc, result) => acc + result.cards.length, 0),
      totalAdded: this.committedAdded,
      totalUpdated: this.committedUpdated,
      ...(this.failedQueryTerms > 0 ? { failedQueryTerms: this.failedQueryTerms } : {}),
      skippedStaleCards: [...this.skippedStaleByPlatform.values()].reduce((sum, count) => sum + count, 0),
      locationsConfirmed: 0,
      officeAddressesConfirmed: 0,
      companiesClassified: 0,
      platformCoverage,
    };
    const incomplete = this.failedQueryTerms > 0 ? ` ${this.failedQueryTerms} 个检索词未收到完整回执。` : "";
    const outcome = this.committedCards
      ? `新增 ${this.committedAdded} 岗，更新 ${this.committedUpdated} 岗。企业与地区由岗位服务在后台补全。`
      : "本轮没有确认入库的卡片。";
    this.emit("completed", 5, outcome + incomplete, {
      enrichmentSkipped: 1,
      enrichmentBackground: this.committedCards ? 1 : 0,
      committedCards: this.committedCards,
      ...(this.failedQueryTerms > 0 ? { failedQueryTerms: this.failedQueryTerms } : {}),
    });
    return this.summary;
  }

  /**
   * Harvest and commit concurrently; the service owns subsequent enrichment.
   */
  async execute(): Promise<LivePlatformImportSummary> {
    this.commitQueue ??= this.createCommitQueue();
    try {
      await this.initializeCheckpoint();
      if (!this.domainSynonyms.length) this.stage1_ExpandIntent();
      await this.stage2_HarvestLivePlatforms();
      await this.stage3_CommitReviewedCards();
      const summary = await this.stage4_and_5_EnrichAndGeocode();
      this.signal?.throwIfAborted();
      // A company conflict is a confirmed rejection. Replaying the same
      // command cannot resolve it, so retain the warning without offering replay.
      const needsRecovery = this.harvestHasErrors || this.importFailures.some(failure => !failure.conflict);
      if (this.checkpoint) await this.persistCheckpoint(() => this.checkpoint!.settle(needsRecovery ? "needs-attention" : "completed"));
      return summary;
    } catch (error) {
      // Accepted SSE batches may already be writing even when a later stream
      // disconnects. Settle that one writer before releasing this run; cancelled
      // queues skip pending batches and never create orphaned rejections.
      try { await this.commitQueue.finish(); } catch { /* preserve the originating failure */ }
      if (this.checkpoint && !this.callerSignal?.aborted) {
        try { await this.persistCheckpoint(() => this.checkpoint!.settle("needs-attention")); }
        catch (checkpointError) { throw new AggregateError([error, checkpointError], `采集未完成，且恢复检查点无法更新：${checkpointError instanceof Error ? checkpointError.message : "持久化失败"}`, { cause: checkpointError }); }
      }
      throw error;
    }
  }
}

/**
 * Convenient helper to run the 5-stage chained pipeline
 */
export async function executeOpportunityHarvestChainedPipeline(
  options: OpportunityHarvestClientPipelineOptions,
  onProgress?: (p: ClientPipelineProgress) => void,
): Promise<LivePlatformImportSummary> {
  const pipeline = new OpportunityHarvestChainedClientPipeline(options);
  if (onProgress) pipeline.onProgress(onProgress);
  return await pipeline.execute();
}
