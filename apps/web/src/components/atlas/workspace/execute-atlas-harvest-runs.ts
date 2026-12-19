import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { AtlasDataset } from "@better-me/opportunities";
import { readPlatformCollectionCapabilities, type PlatformCollectionCapabilities } from "../../../lib/platform-search-client";
import { readRuntimeConnection } from "../../../lib/runtime-connection";
import { checkAtlasHostedHealth, runAtlasSourceSearch, watchAtlasHostedHealth, type AtlasAggregateProgress, type AtlasAggregateSource } from "../aggregate-search";
import { interactiveAtlasSourceConcurrency } from "../interactive-collection-budget";
import { countryName } from "../atlas-filter-presets";
import { formatLivePlatformNotice } from "../atlas-live-harvest-notice";
import type { createAtlasSearchPlan } from "../atlas-search-plan";
import type { AtlasDataMode } from "../connection-session";
import { finishedProviderRead, type HarvestCheckpoint, type HarvestProvider, type HarvestRunInput } from "../harvest-checkpoint";
import { executeOpportunityHarvestChainedPipeline, type ClientPipelineProgress } from "../harvest-pipeline";
import { mergeLiveCommitTotals, toHarvestProgressState, type HarvestProgressState } from "../harvest-progress-presentation";
import { formatAtlasSourceDetailProgress, HOSTED_COLLECTION_ACCESS, HOSTED_COLLECTION_OUTAGE, INDEX_REFRESH_NEEDED } from "../harvest-issue-presentation";
import { harvestMarketScope } from "../harvest-scope";
import type { LivePlatformImportSummary } from "../live-platform-auto-import";
import {
  applyLiveBatchStreamEvent,
  buildLiveHarvestView,
  mergeLiveHarvestViews,
  settleLiveHarvestView,
  type LiveHarvestView,
} from "../live-harvest-view";
import { AtlasSourceServiceError, createAtlasSourceClient } from "../service-client";
import type { useHarvestRecovery } from "../use-harvest-recovery";

function hasLiveHarvestFailure(summary: LivePlatformImportSummary) {
  return (summary.failedQueryTerms ?? 0) > 0 || summary.importFailures.length > 0
    || summary.platformCoverage.some(platform => !finishedProviderRead(platform));
}

export interface HarvestRunSharedContext {
  endpoint: string;
  token: string;
  connected: boolean;
  dataMode: AtlasDataMode;
  setDataMode: Dispatch<SetStateAction<AtlasDataMode>>;
  liveData: AtlasDataset | null;
  publishLiveSnapshot: (snapshot: AtlasDataset) => void;
  searchAbort: MutableRefObject<AbortController | null>;
  stoppingRun: MutableRefObject<AbortController | null>;
  searchKeys: MutableRefObject<Map<string, string>>;
  text: string;
  allowVisualFallback: boolean;
  setAllowVisualFallback: Dispatch<SetStateAction<boolean>>;
  platformReady: boolean;
  platformCapability: PlatformCollectionCapabilities | undefined;
  setPlatformCapability: Dispatch<SetStateAction<PlatformCollectionCapabilities | undefined>>;
  capabilityMessage: (capability?: PlatformCollectionCapabilities) => string;
  embeddedRecruitment: boolean;
  collectionChannel: "configured" | "platforms" | "both" | undefined;
  selectedSearchSources: AtlasDataset["sources"];
  searchConcurrency: number;
  currentSearchPlan: ReturnType<typeof createAtlasSearchPlan>;
  planSearch: (companyName?: string) => ReturnType<typeof createAtlasSearchPlan>;
  stoppingHarvest: boolean;
  harvestRecovery: ReturnType<typeof useHarvestRecovery>;
  onOpenConnectionSettings: () => void;
  onClearSelectionForHarvest: () => void;
  addLiveConfirmedJobs: (ids: readonly string[] | undefined) => void;
  setSourceSearching: Dispatch<SetStateAction<boolean>>;
  setSourceErrorDismissed: Dispatch<SetStateAction<boolean>>;
  setSourceSearchError: Dispatch<SetStateAction<string>>;
  setSourceSearchMessage: Dispatch<SetStateAction<string>>;
  setLiveHarvest: Dispatch<SetStateAction<LiveHarvestView | null>>;
  setLiveConfirmedJobIds: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setHarvestCancelled: Dispatch<SetStateAction<boolean>>;
  setHarvestFailed: Dispatch<SetStateAction<boolean>>;
  setPreferLiveResults: Dispatch<SetStateAction<boolean>>;
  setHarvestImportFailures: Dispatch<SetStateAction<LivePlatformImportSummary["importFailures"]>>;
  setHarvestFailureMessage: Dispatch<SetStateAction<string | undefined>>;
  setLiveCommitStats: Dispatch<SetStateAction<{ totalAdded: number; totalUpdated: number } | undefined>>;
  setSearchProgress: Dispatch<SetStateAction<AtlasAggregateProgress | null>>;
  setHarvestStage: Dispatch<SetStateAction<HarvestProgressState | null>>;
  setSourceReview: Dispatch<SetStateAction<AtlasAggregateSource | undefined>>;
  setIntervenePlatforms: Dispatch<SetStateAction<string[]>>;
}

function beginSearch(ctx: HarvestRunSharedContext) {
  ctx.stoppingRun.current = null;
  ctx.searchAbort.current?.abort();
  const abort = new AbortController();
  ctx.searchAbort.current = abort;
  ctx.setIntervenePlatforms([]);
  ctx.setSourceSearching(true);
  return abort;
}

async function checkCapability(ctx: HarvestRunSharedContext, abort: AbortController) {
  let capability: PlatformCollectionCapabilities;
  try { capability = await readPlatformCollectionCapabilities(AbortSignal.any([abort.signal, AbortSignal.timeout(6000)])); }
  catch { capability = { batch: "failed", dedicated: false }; }
  if (ctx.searchAbort.current !== abort) return;
  if (abort.signal.aborted) { ctx.setSourceSearching(false); return; }
  ctx.setPlatformCapability(capability);
  return capability;
}

function publishProgress(ctx: HarvestRunSharedContext, abort: AbortController, prefix: string, progress: ClientPipelineProgress) {
  if (ctx.searchAbort.current !== abort || abort.signal.aborted) {
    // Only the writer draining after an explicit stop may finalize counters.
    // Never reopen platform results, republish a snapshot or replace a newer run.
    if (ctx.stoppingRun.current === abort && progress.stage === "cas-ingestion" && progress.stats) {
      ctx.setHarvestStage(previous => previous && { ...previous, stats: { ...previous.stats, ...progress.stats } });
    }
    return;
  }
  if (typeof progress.stats?.totalAdded === "number" && typeof progress.stats?.totalUpdated === "number") {
    ctx.setLiveCommitStats({ totalAdded: progress.stats.totalAdded, totalUpdated: progress.stats.totalUpdated });
  }
  ctx.setHarvestStage(previous => toHarvestProgressState(progress, previous));
  ctx.setSourceSearchMessage(`[${prefix} ${progress.stageIndex}/${progress.totalStages}] ${progress.message}`);
}

export async function runLivePlatformsHarvest(
  ctx: HarvestRunSharedContext,
  restored?: { input: HarvestRunInput; checkpoint: HarvestCheckpoint; signal: AbortSignal },
  selectedProviders?: readonly HarvestProvider[],
) {
  if (!restored && ctx.stoppingHarvest) return;
  if (!restored && !ctx.text.trim()) { ctx.setSourceSearchMessage("先填写招聘平台检索关键词。"); return; }
  if (!ctx.connected) {
    ctx.onOpenConnectionSettings();
    ctx.setSourceSearchMessage("先连接本机来源服务，再执行全网平台实时抓取入库。");
    return;
  }
  if ((restored?.input.keyword ?? ctx.text).trim().length > 300) {
    ctx.setSourceErrorDismissed(false);
    ctx.setSourceSearchError("来源搜索关键词最多 300 个字符。");
    return;
  }
  const visualFallback = !restored?.input.providers && !selectedProviders && ctx.allowVisualFallback;
  ctx.setAllowVisualFallback(false);
  const abort = beginSearch(ctx);
  const savedInput = restored?.input ?? { ...ctx.currentSearchPlan.harvestInput, ...(selectedProviders ? { providers: [...selectedProviders] } : {}) };
  if (!restored && !ctx.platformReady) {
    ctx.setSourceSearchMessage("正在检查招聘浏览器能力…");
    const capability = await checkCapability(ctx, abort);
    if (!capability) return;
    if (capability.batch !== "ready") {
      ctx.setSourceSearchMessage(ctx.capabilityMessage(capability));
      ctx.setSourceSearching(false);
      return;
    }
  }
  ctx.setSourceErrorDismissed(false);
  ctx.setSourceSearchError("");
  ctx.onClearSelectionForHarvest();
  ctx.setLiveHarvest(null);
  ctx.setLiveConfirmedJobIds(new Set());
  ctx.setHarvestCancelled(false);
  ctx.setHarvestFailed(false);
  ctx.setPreferLiveResults(true);
  ctx.setHarvestImportFailures([]);
  ctx.setHarvestFailureMessage(undefined);
  ctx.setLiveCommitStats(undefined);
  ctx.setSearchProgress(null);
  ctx.setSourceSearchMessage(restored ? "正在从断点继续采集，已完成的平台不重复读取。" : "正在读取本轮选定的招聘平台并核对可见岗位卡片…");
  ctx.setHarvestStage({ stage: "intent-expansion", stageIndex: 1, totalStages: 5, message: "正在连接实时平台并准备本轮搜索…" });
  ctx.setSourceReview(undefined);
  const client = createAtlasSourceClient(ctx.endpoint, ctx.token);
  try {
    const execute = (checkpoint: HarvestCheckpoint, signal: AbortSignal) => executeOpportunityHarvestChainedPipeline(
      {
        client,
        checkpoint,
        keyword: savedInput.keyword,
        companyName: savedInput.companyName,
        visualFallback,
        region: savedInput.region || (savedInput.view.mode === "domestic" ? "中国" : savedInput.view.country ? countryName(savedInput.view.country) : undefined),
        depth: savedInput.depth,
        enrichAfterCommit: false,
        maxPages: savedInput.maxPages,
        providers: savedInput.providers,
        chinaSelection: savedInput.chinaSelection,
        marketScope: harvestMarketScope(savedInput.view.mode, savedInput.view.country),
        initialSnapshot: ctx.dataMode === "live" && ctx.liveData ? ctx.liveData : undefined,
        signal,
        onImportFailures: (failures) => { if (ctx.searchAbort.current === abort) ctx.setHarvestImportFailures(failures); },
        onLiveResults: (receipt, q) => {
          if (ctx.searchAbort.current === abort && !abort.signal.aborted) {
            ctx.setLiveHarvest((previous) => mergeLiveHarvestViews(previous, buildLiveHarvestView(receipt, { ...q, requestedProviders: savedInput.providers })));
          }
        },
        onLiveProgress: (event, receipt, q) => {
          if (ctx.searchAbort.current === abort && !abort.signal.aborted) {
            ctx.setLiveHarvest((previous) => applyLiveBatchStreamEvent(previous, receipt, { ...q, requestedProviders: savedInput.providers }, event));
          }
        },
        onCardsCommitted: (snapshot, stats, jobIds) => {
          if (ctx.searchAbort.current === abort && !abort.signal.aborted) {
            ctx.addLiveConfirmedJobs(jobIds);
            ctx.publishLiveSnapshot(snapshot);
            ctx.setDataMode("live");
            ctx.setLiveCommitStats((previous) => mergeLiveCommitTotals(previous, stats));
          }
        },
        onSnapshotAvailable: (snapshot) => {
          if (ctx.searchAbort.current === abort && !abort.signal.aborted) {
            ctx.publishLiveSnapshot(snapshot);
            ctx.setDataMode("live");
          }
        },
      },
      progress => publishProgress(ctx, abort, "流水线", progress),
    );
    const summary = restored
      ? await execute(restored.checkpoint, AbortSignal.any([abort.signal, restored.signal]))
      : await ctx.harvestRecovery.run(savedInput, execute, abort.signal);
    if (!summary || ctx.searchAbort.current !== abort || abort.signal.aborted) return;
    ctx.setLiveCommitStats({ totalAdded: summary.totalAdded, totalUpdated: summary.totalUpdated });
    ctx.addLiveConfirmedJobs(summary.confirmedJobIds);
    ctx.setHarvestFailed(hasLiveHarvestFailure(summary));
    ctx.setIntervenePlatforms([...summary.loginRequiredPlatforms, ...summary.verificationRequiredPlatforms]);
    ctx.setHarvestImportFailures(summary.importFailures);
    if (summary.snapshot) {
      ctx.publishLiveSnapshot(summary.snapshot);
      ctx.setDataMode("live");
    }
    const notice = formatLivePlatformNotice(summary, ctx.embeddedRecruitment);
    ctx.setSourceSearchMessage(notice || "已完成本轮实时检索，暂未发现新卡片。");
  } catch (error) {
    if (ctx.searchAbort.current === abort) {
      ctx.setHarvestFailed(true);
      ctx.setHarvestFailureMessage(error instanceof Error ? error.message : "全网平台实时抓取失败，未返回具体原因。");
      ctx.setLiveHarvest((previous) => settleLiveHarvestView(previous, {
        outcome: "error",
        message: error instanceof Error ? error.message : "实时搜索流异常中断",
      }));
      ctx.setSourceSearchError(error instanceof Error ? error.message : "全网平台实时抓取失败。");
    }
    if (restored && !restored.signal.aborted) throw error;
  } finally {
    if (ctx.searchAbort.current === abort) ctx.setSourceSearching(false);
  }
}

export async function runAggregatedSourceHarvest(ctx: HarvestRunSharedContext, companyName?: string) {
  if (ctx.stoppingHarvest) return;
  if (!ctx.connected) {
    ctx.onOpenConnectionSettings();
    ctx.setSourceSearchMessage("先连接本机来源服务，再按关键词从已配置来源获取岗位。");
    return;
  }
  const searchPlan = companyName ? ctx.planSearch(companyName) : ctx.currentSearchPlan;
  if (searchPlan.keyword.length > 300) {
    ctx.setSourceErrorDismissed(false);
    ctx.setSourceSearchError("来源搜索关键词最多 300 个字符。");
    return;
  }
  const visualFallback = ctx.allowVisualFallback;
  ctx.setAllowVisualFallback(false);
  const abort = beginSearch(ctx);
  ctx.setSourceErrorDismissed(false);
  ctx.setSourceSearchError("");
  ctx.setSourceSearchMessage("");
  ctx.setSourceReview(undefined);
  ctx.setLiveHarvest(null);
  ctx.setPreferLiveResults(true);
  ctx.onClearSelectionForHarvest();
  ctx.setLiveCommitStats(undefined);
  ctx.setSearchProgress(null);
  ctx.setHarvestStage(null);
  ctx.setHarvestCancelled(false);
  ctx.setHarvestFailed(false);
  ctx.setHarvestImportFailures([]);
  ctx.setHarvestFailureMessage(undefined);
  ctx.setLiveConfirmedJobIds(new Set());
  const client = createAtlasSourceClient(ctx.endpoint, ctx.token);
  const requestIdentities = new Map<string, string>();
  let capability = ctx.platformCapability;
  if (!capability && ctx.collectionChannel !== "configured" && !searchPlan.sourceId && Boolean(searchPlan.harvestInput.keyword)) {
    capability = await checkCapability(ctx, abort);
    if (!capability) return;
  }
  const liveReady = capability?.batch === "ready";
  const channel = ctx.collectionChannel ?? (liveReady && searchPlan.harvestInput.keyword && !searchPlan.sourceId
    ? ctx.selectedSearchSources.length ? "both" : "platforms"
    : "configured");
  const configuredSources = channel === "platforms" ? [] : ctx.selectedSearchSources;
  const enableLiveCommercialSearch = liveReady && channel !== "configured" && Boolean(searchPlan.harvestInput.keyword);
  let refresh: Promise<void> = Promise.resolve();
  let receiptSequence = 0;
  let requestedThroughReceipt = 0;
  let refreshedThroughReceipt = 0;
  const refreshSourceSnapshot = async () => {
    const throughReceipt = receiptSequence;
    requestedThroughReceipt = throughReceipt;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 20000);
    try {
      const snapshot = await client.browseSnapshot({ signal: AbortSignal.any([abort.signal, timeout.signal]) });
      if (abort.signal.aborted || ctx.searchAbort.current !== abort) return;
      ctx.publishLiveSnapshot(snapshot);
      ctx.setDataMode("live");
      refreshedThroughReceipt = throughReceipt;
    } finally { clearTimeout(timer); }
  };
  if (enableLiveCommercialSearch) {
    ctx.setHarvestStage({ stage: "intent-expansion", stageIndex: 1, totalStages: 5, message: "正在连接实时平台并准备本轮搜索…" });
  }
  const liveInput = searchPlan.harvestInput;
  let liveSummary: LivePlatformImportSummary | undefined;
  let liveCommercialError: Error | undefined;
  const liveCommercialPromise: Promise<void> = enableLiveCommercialSearch
    ? ctx.harvestRecovery.run(liveInput, (checkpoint, signal) => executeOpportunityHarvestChainedPipeline(
        {
          client,
          checkpoint,
          keyword: liveInput.keyword,
          companyName: liveInput.companyName,
          visualFallback,
          region: liveInput.region,
          depth: liveInput.depth,
          enrichAfterCommit: false,
          streamCommits: true,
          maxPages: liveInput.maxPages,
          chinaSelection: liveInput.chinaSelection,
          marketScope: harvestMarketScope(liveInput.view.mode, liveInput.view.country),
          initialSnapshot: ctx.dataMode === "live" && ctx.liveData ? ctx.liveData : undefined,
          signal,
          onImportFailures: (failures) => { if (ctx.searchAbort.current === abort) ctx.setHarvestImportFailures(failures); },
          onLiveResults: (receipt, q) => {
            if (ctx.searchAbort.current === abort && !abort.signal.aborted) {
              ctx.setLiveHarvest((previous) => mergeLiveHarvestViews(previous, buildLiveHarvestView(receipt, q)));
            }
          },
          onLiveProgress: (event, receipt, q) => {
            if (ctx.searchAbort.current === abort && !abort.signal.aborted) {
              ctx.setLiveHarvest((previous) => applyLiveBatchStreamEvent(previous, receipt, q, event));
            }
          },
          onCardsCommitted: (snapshot, stats, jobIds) => {
            if (ctx.searchAbort.current === abort && !abort.signal.aborted) {
              ctx.addLiveConfirmedJobs(jobIds);
              ctx.publishLiveSnapshot(snapshot);
              ctx.setDataMode("live");
              ctx.setLiveCommitStats((previous) => mergeLiveCommitTotals(previous, stats));
            }
          },
          onSnapshotAvailable: (snapshot) => {
            if (ctx.searchAbort.current === abort && !abort.signal.aborted) {
              ctx.publishLiveSnapshot(snapshot);
              ctx.setDataMode("live");
            }
          },
        },
        progress => publishProgress(ctx, abort, "全网实时检索", progress),
      ), abort.signal)
        .then((summary) => {
          if (!summary || abort.signal.aborted || ctx.searchAbort.current !== abort) return;
          liveSummary = summary;
          ctx.addLiveConfirmedJobs(summary.confirmedJobIds);
          ctx.setHarvestFailed(hasLiveHarvestFailure(summary));
          ctx.setHarvestImportFailures(summary.importFailures);
          ctx.setLiveCommitStats({ totalAdded: summary.totalAdded, totalUpdated: summary.totalUpdated });
          if (summary.snapshot) {
            ctx.publishLiveSnapshot(summary.snapshot);
            ctx.setDataMode("live");
          }
          if (summary.loginRequiredPlatforms.length > 0 || summary.verificationRequiredPlatforms.length > 0) {
            ctx.setIntervenePlatforms([...summary.loginRequiredPlatforms, ...summary.verificationRequiredPlatforms]);
          } else {
            ctx.setIntervenePlatforms([]);
          }
          const notice = formatLivePlatformNotice(summary, ctx.embeddedRecruitment);
          if (notice) ctx.setSourceSearchMessage(notice);
        })
        .catch((error: unknown) => {
          if (abort.signal.aborted || ctx.searchAbort.current !== abort) return;
          liveCommercialError = error instanceof Error ? error : new Error("全网平台实时抓取失败。");
          ctx.setHarvestFailed(true);
          ctx.setHarvestFailureMessage(liveCommercialError.message);
          ctx.setLiveHarvest((previous) => settleLiveHarvestView(previous, { outcome: "error", message: liveCommercialError!.message }));
          ctx.setSourceSearchError(liveCommercialError.message);
        })
    : Promise.resolve();

  if (!configuredSources.length) {
    try {
      await liveCommercialPromise;
      if (ctx.searchAbort.current !== abort) return;
      if (liveCommercialError) throw liveCommercialError;
      const liveNotice = formatLivePlatformNotice(liveSummary, ctx.embeddedRecruitment);
      ctx.setSourceSearchMessage(
        liveNotice || (enableLiveCommercialSearch
          ? "本轮没有收到平台采集回执，尚未确认读取结果。"
          : channel === "platforms"
            ? ctx.capabilityMessage(capability) || "先填写招聘平台检索关键词。"
            : searchPlan.sourceId
              ? "所选来源当前未启用或不支持岗位采集。"
              : "尚未配置已启用的岗位来源。可在来源管理中添加企业招聘源。"),
      );
    } catch (error) {
      if (ctx.searchAbort.current === abort) ctx.setSourceSearchError(error instanceof Error ? error.message : "全网平台实时抓取失败。");
    } finally {
      if (ctx.searchAbort.current === abort) ctx.setSourceSearching(false);
    }
    return;
  }

  const runtime = readRuntimeConnection();
  const hostedOrigin = runtime?.mode === "docker" ? runtime.origin : undefined;
  let cloudIssue: "unavailable" | "access" | undefined;
  let cloudStatus: number | undefined;
  let healthConfirmation: Promise<boolean> | undefined;
  const stopForCloudIssue = (issue: NonNullable<typeof cloudIssue>, status?: number) => {
    if (ctx.searchAbort.current !== abort || abort.signal.aborted) return;
    cloudIssue = issue;
    cloudStatus = status;
    abort.abort();
  };
  const stopWatching = hostedOrigin ? watchAtlasHostedHealth(hostedOrigin, abort.signal, () => stopForCloudIssue("unavailable")) : undefined;
  try {
    const activeConcurrency = Math.min(interactiveAtlasSourceConcurrency(ctx.searchConcurrency), configuredSources.length);
    const aggregate = await runAtlasSourceSearch({
      sources: configuredSources,
      signal: abort.signal,
      concurrency: activeConcurrency,
      buildRequest: (entry) => {
        const scope = {
          roles: [...searchPlan.scope.roles],
          regions: [...searchPlan.scope.regions],
          ...(searchPlan.scope.countryCodes.length ? { countryCodes: [...searchPlan.scope.countryCodes] } : {}),
          companyNames: [...searchPlan.scope.companyNames],
          ...(searchPlan.scope.regionGroups.length ? { regionGroups: searchPlan.scope.regionGroups.map((group) => [...group]) } : {}),
        };
        const request = {
          scope,
          maxRecords: Math.min(liveInput.depth === "quick" ? 50 : liveInput.depth === "deep" ? 2000 : 500, entry.refreshPolicy.maxRecords),
          maxPages: Math.min(liveInput.maxPages, entry.refreshPolicy.maxPages),
        };
        const identity = JSON.stringify([ctx.endpoint, entry.sourceId, request]);
        requestIdentities.set(entry.sourceId, identity);
        let idempotencyKey = ctx.searchKeys.current.get(identity);
        if (!idempotencyKey) {
          idempotencyKey = crypto.randomUUID();
          ctx.searchKeys.current.set(identity, idempotencyKey);
        }
        return { request, idempotencyKey };
      },
      sync: async (id, request, syncOptions) => {
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), 120000);
        try { return await client.sync(id, request, { ...syncOptions, signal: AbortSignal.any([abort.signal, timeout.signal]) }); }
        catch (error) {
          if (timeout.signal.aborted && !abort.signal.aborted) {
            throw new AtlasSourceServiceError("client-receipt-timeout", "未收到来源完成回执，可重新读取索引。");
          }
          if (hostedOrigin && !abort.signal.aborted && error instanceof AtlasSourceServiceError) {
            if (error.code === "gateway-access") stopForCloudIssue("access", error.status);
            else if (error.code === "gateway-unavailable" && error.status === 200) stopForCloudIssue("unavailable", error.status);
            else if (error.code === "gateway-unavailable" || error.code === "transport-error" || error.code === "invalid-response") {
              // A source call alone cannot establish a shared outage. Pause this
              // worker and coalesce concurrent failures into one independent probe.
              healthConfirmation ??= checkAtlasHostedHealth(hostedOrigin, abort.signal).finally(() => { healthConfirmation = undefined; });
              const healthy = await healthConfirmation;
              if (!healthy) stopForCloudIssue("unavailable", error.status);
            }
          }
          throw error;
        } finally { clearTimeout(timer); }
      },
      onProgress: (progress) => { if (ctx.searchAbort.current === abort) ctx.setSearchProgress(progress); },
      onReceipt: async (receipt, entry) => {
        if (receipt.run.status !== "running") {
          const identity = requestIdentities.get(entry.sourceId);
          if (identity) ctx.searchKeys.current.delete(identity);
        }
        const confirmedIds = receipt.run.summary?.confirmedJobIds;
        if (ctx.searchAbort.current === abort && !abort.signal.aborted && confirmedIds?.length) {
          ctx.addLiveConfirmedJobs(confirmedIds);
        }
        receiptSequence++;
        // An export covers all receipts available when it starts. Let a burst
        // of completions share that read, with one final retry on failure.
        refresh = refresh.catch(() => {}).then(() => {
          if (abort.signal.aborted || ctx.searchAbort.current !== abort || requestedThroughReceipt >= receiptSequence) return;
          return refreshSourceSnapshot();
        });
        await refresh;
      },
    });
    await liveCommercialPromise;
    if (ctx.searchAbort.current !== abort) return;
    const receipts = aggregate.sources.filter((entry) => entry.receipt);
    const records = receipts.reduce((n, entry) => n + (entry.receipt?.run.summary?.records ?? 0), 0);
    const added = receipts.reduce((n, entry) => n + (entry.receipt?.run.summary?.added ?? 0), 0);
    const matched = receipts.reduce((n, entry) => n + (entry.receipt?.run.summary?.added ?? 0) + (entry.receipt?.run.summary?.changed ?? 0) + (entry.receipt?.run.summary?.unchanged ?? 0), 0);
    const allSourcesCompleted = aggregate.sources.every((entry) => entry.status === "completed" && !entry.error);
    const failed = aggregate.sources.filter((entry) => entry.error || entry.status === "failed").length;
    const pendingRequirements = receipts.reduce((n, entry) => n + (entry.receipt?.run.summary?.needsHuman ?? 0), 0);
    const liveNotice = formatLivePlatformNotice(liveSummary, ctx.embeddedRecruitment);
    if (cloudIssue) {
      ctx.setSourceSearchMessage(`已收到 ${receipts.length}/${aggregate.total} 个来源回执，已确认新增 ${added} 岗；未收到回执的结果仍待核对。`);
      const headline = cloudIssue === "access" ? HOSTED_COLLECTION_ACCESS : HOSTED_COLLECTION_OUTAGE;
      ctx.setSourceSearchError(cloudStatus === undefined ? headline : `${headline}；HTTP ${cloudStatus}`);
      return;
    }
    ctx.setSourceSearchMessage(`${liveNotice ? `${liveNotice} · ` : ""}${aggregate.cancelled ? "已停止等待" : "本次配置来源读取已结束"} · ${receipts.length}/${aggregate.total} 个来源返回回执，原始返回 ${records} 条，新增入库 ${added} 岗。原始条数不代表匹配岗位数；仅已确认匹配的结果进入索引。${pendingRequirements ? ` 另有 ${pendingRequirements} 条候选要求未读全，尚不能判断是否符合。` : ""}${failed ? ` ${failed} 个来源未成功，请展开逐源状态。` : ""}${aggregate.cancelled ? " 未确认的请求可能已保存部分数据，可重新读取索引核对。" : ""}${allSourcesCompleted && !pendingRequirements && !matched ? " 本次范围内没有已核对匹配的配置来源岗位。" : ""}`);
    let refreshStillFailed = false;
    if (!abort.signal.aborted && refreshedThroughReceipt < receiptSequence) {
      try { await refreshSourceSnapshot(); }
      catch { refreshStillFailed = true; }
    }
    if (ctx.searchAbort.current !== abort) return;
    ctx.setSourceSearchError([
      liveCommercialError?.message,
      ...aggregate.sources.filter((entry) => entry.error || entry.status === "failed").map((entry) => `${entry.label}：${(entry.error?.code === "client-receipt-timeout" ? entry.error.code : entry.error?.message) ?? entry.receipt?.sourceError?.code ?? "来源读取失败"}`),
      ...receipts.flatMap(entry => {
        const detail = formatAtlasSourceDetailProgress(entry.receipt?.run.summary?.detailProgress);
        return detail ? [`${entry.label} · ${detail}`] : [];
      }),
      refreshStillFailed ? INDEX_REFRESH_NEEDED : undefined,
      aggregate.notificationErrors.some((entry) => entry.phase === "progress") ? "部分来源进度展示未完整更新；来源回执已保留，请展开逐源状态核对。" : undefined,
    ].filter(Boolean).join("；"));
  } catch (error) {
    if (ctx.searchAbort.current === abort) ctx.setSourceSearchError(error instanceof Error ? error.message : "聚合来源搜索失败。");
  } finally {
    stopWatching?.();
    if (ctx.searchAbort.current === abort) ctx.setSourceSearching(false);
  }
}
