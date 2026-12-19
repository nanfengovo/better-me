import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import countryCatalog from "../../../../../../config/geography/countries.json";
import type { AtlasDataset } from "@better-me/opportunities";
import type { ReviewedCardsCapture } from "@better-me/source-adapters/browser-contracts";
import { hostedPlatformCollectionCapability, readPlatformCollectionCapabilities, type PlatformCollectionCapabilities } from "../../../lib/platform-search-client";
import { recruitmentProviderForPlatform, type RecruitmentProvider } from "../../../lib/recruitment-accounts-client";
import { readRuntimeConnection } from "../../../lib/runtime-connection";
import { useConfirmOrFallback } from "../../ConfirmationDialog";
import type { AtlasAggregateProgress, AtlasAggregateSource } from "../aggregate-search";
import { interactiveAtlasSourceConcurrency } from "../interactive-collection-budget";
import { createAtlasSearchPlan } from "../atlas-search-plan";
import type { buildChinaRegionFilter, ChinaRegionSelection } from "../china-regions";
import type { AtlasDataMode } from "../connection-session";
import type { HarvestCheckpoint, HarvestProvider, HarvestRunInput } from "../harvest-checkpoint";
import type { HarvestProgressState } from "../harvest-progress-presentation";
import { harvestMarketScope, scopeLiveHarvestCards, selectHarvestIndexJobIds } from "../harvest-scope";
import { liveCardIdentity } from "../live-card-identity";
import type { LivePlatformImportSummary } from "../live-platform-auto-import";
import { matchesLiveHarvestQuery, settleLiveHarvestView, type LiveHarvestView } from "../live-harvest-view";
import { useHarvestRecovery } from "../use-harvest-recovery";
import { EMPTY_STRING_ARRAY, EMPTY_STRING_SET } from "./AtlasVirtualizedJobRows";
import { runAggregatedSourceHarvest, runLivePlatformsHarvest, type HarvestRunSharedContext } from "./execute-atlas-harvest-runs";

export interface UseAtlasHarvestControllerOptions {
  active: boolean;
  endpoint: string;
  token: string;
  connected: boolean;
  dataMode: AtlasDataMode;
  setDataMode: Dispatch<SetStateAction<AtlasDataMode>>;
  liveData: AtlasDataset | null;
  data: AtlasDataset | null;
  publishLiveSnapshot: (snapshot: AtlasDataset) => void;
  mode: "global" | "domestic";
  setMode: Dispatch<SetStateAction<"global" | "domestic">>;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  country: string;
  setCountry: Dispatch<SetStateAction<string>>;
  region: string;
  setRegion: Dispatch<SetStateAction<string>>;
  regionText: string;
  setRegionText: Dispatch<SetStateAction<string>>;
  chinaSelection: ChinaRegionSelection;
  setChinaSelection: Dispatch<SetStateAction<ChinaRegionSelection>>;
  chinaFilter: ReturnType<typeof buildChinaRegionFilter>;
  regions: ReadonlyArray<{ id: string; label: string }>;
  commandOpen: boolean;
  collectionOpen: boolean;
  collectionKeyword?: string;
  onOpenConnectionSettings: () => void;
  onClearSelectionForHarvest: () => void;
}

export function useAtlasHarvestController(options: UseAtlasHarvestControllerOptions) {
  const {
    active, endpoint, token, connected, dataMode, setDataMode, liveData, data,
    publishLiveSnapshot, mode, setMode, text, setText, country,
    setCountry, region, setRegion, regionText, setRegionText, chinaSelection,
    setChinaSelection, chinaFilter, regions, commandOpen, collectionOpen, collectionKeyword,
    onOpenConnectionSettings, onClearSelectionForHarvest,
  } = options;

  const confirmAction = useConfirmOrFallback();
  const [liveHarvest, setLiveHarvest] = useState<LiveHarvestView | null>(null);
  const [liveConfirmedJobIds, setLiveConfirmedJobIds] = useState<ReadonlySet<string>>(() => new Set());
  const addLiveConfirmedJobs = (ids: readonly string[] | undefined) => {
    if (ids?.length) {
      setLiveConfirmedJobIds((previous) => (ids.every((id) => previous.has(id)) ? previous : new Set([...previous, ...ids])));
    }
  };
  const [preferLiveResults, setPreferLiveResults] = useState(true);
  const [liveCommitStats, setLiveCommitStats] = useState<{ totalAdded: number; totalUpdated: number }>();
  const [searchSourceId, setSearchSourceId] = useState("");
  const [collectionChannel, setCollectionChannel] = useState<"configured" | "platforms" | "both">();
  const [platformCapability, setPlatformCapability] = useState<PlatformCollectionCapabilities | undefined>(hostedPlatformCollectionCapability);
  const [sourceSearching, setSourceSearching] = useState(false);
  const [harvestStage, setHarvestStage] = useState<HarvestProgressState | null>(null);
  const [harvestCancelled, setHarvestCancelled] = useState(false);
  const [harvestFailed, setHarvestFailed] = useState(false);
  const [harvestImportFailures, setHarvestImportFailures] = useState<LivePlatformImportSummary["importFailures"]>([]);
  const [harvestFailureMessage, setHarvestFailureMessage] = useState<string>();
  const [searchProgress, setSearchProgress] = useState<AtlasAggregateProgress | null>(null);
  const [sourceReview, setSourceReview] = useState<AtlasAggregateSource>();
  const [cardReview, setCardReview] = useState<ReviewedCardsCapture>();
  const [searchDepth, setSearchDepth] = useState<"quick" | "standard" | "deep">("standard");
  const [allowVisualFallback, setAllowVisualFallback] = useState(false);
  const [searchConcurrency, setSearchConcurrency] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("better-me:atlas-concurrency");
      return interactiveAtlasSourceConcurrency(saved ? Number(saved) : 4);
    } catch { return 4; }
  });
  const [sourceSearchMessage, setSourceSearchMessage] = useState("");
  const [sourceSearchError, setSourceSearchError] = useState("");
  const [sourceErrorDismissed, setSourceErrorDismissed] = useState(false);
  // A connection can fail before the first receipt creates a live view.
  const [platformRetry, setPlatformRetry] = useState<{ providers?: readonly HarvestProvider[] }>();
  const [authHubOpen, setAuthHubOpen] = useState(false);
  const [authHubProvider, setAuthHubProvider] = useState<RecruitmentProvider>();
  const [intervenePlatforms, setIntervenePlatforms] = useState<string[]>([]);
  const searchKeys = useRef(new Map<string, string>());
  const searchAbort = useRef<AbortController | null>(null);
  const stoppingRun = useRef<AbortController | null>(null);
  const liveMarketScope = useRef({ mode, country });

  useEffect(() => { setAllowVisualFallback(false); }, [endpoint, token, active]);
  useEffect(() => { searchKeys.current.clear(); setSourceReview(undefined); setCardReview(undefined); }, [endpoint, token]);
  useEffect(() => { if (sourceSearchError) setSourceErrorDismissed(false); }, [sourceSearchError]);

  const embeddedRecruitment = platformCapability?.embedded === true;
  function showRecruitmentAccounts(provider?: RecruitmentProvider) {
    setAuthHubProvider(provider);
    setAuthHubOpen(true);
  }
  function openHarvestLogin() {
    showRecruitmentAccounts(embeddedRecruitment ? intervenePlatforms.map(recruitmentProviderForPlatform).find(Boolean) : undefined);
  }

  const runtime = readRuntimeConnection();
  // An empty hosted list is explicit: a stale cached dataset must not advertise revoked or unapproved sources.
  const hostedSourceIds = runtime?.mode === "docker" ? runtime.hostedSourceIds : undefined;
  const searchableSources = useMemo(
    () => (connected ? liveData?.sources : [])?.filter(
      (entry) => (!hostedSourceIds || hostedSourceIds.includes(entry.sourceId))
        && entry.enabled && entry.status === "active" && entry.entityType === "job-posting"
        && entry.runtime.includes("local-service") && entry.capabilities.includes("list-jobs") && entry.entryUrl,
    ) ?? [],
    [connected, liveData?.sources, hostedSourceIds],
  );
  const selectedSearchSources = searchSourceId
    ? searchableSources.filter((entry) => entry.sourceId === searchSourceId)
    : searchableSources;
  const platformReady = platformCapability?.batch === "ready";
  const capabilityMessage = (capability?: PlatformCollectionCapabilities) =>
    capability?.batch === "failed"
      ? "暂时无法读取招聘浏览器能力，请重新打开采集面板重试。"
      : capability?.batch === "not-configured"
        ? embeddedRecruitment ? "桌面招聘会话不可用，请重开 BetterMe 后重试。" : "未检测到招聘专用 Chrome 或 Edge。"
        : capability?.batch === "unavailable"
          ? "公网版不能启动本机招聘浏览器。可用已配置的企业公开来源，或粘贴岗位原文。"
          : capability ? "" : "正在检查招聘浏览器能力…";
  const platformCapabilityMessage = capabilityMessage(platformCapability);
  const preferredChannel = collectionChannel ?? (platformReady && Boolean((collectionKeyword ?? text).trim()) && !searchSourceId
    ? selectedSearchSources.length ? "both" : "platforms" : "configured");
  const effectiveChannel = preferredChannel === "both" && !platformReady ? "configured" : preferredChannel;

  useEffect(() => {
    if (!active || !(commandOpen || authHubOpen || (connected && (collectionOpen || Boolean(readRuntimeConnection()))))) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]);
    void readPlatformCollectionCapabilities(signal)
      .then((result) => { if (!abort.signal.aborted) setPlatformCapability(result); })
      .catch(() => { if (!abort.signal.aborted) setPlatformCapability({ batch: "failed", dedicated: false }); });
    return () => abort.abort();
  }, [active, connected, collectionOpen, commandOpen, authHubOpen]);

  function planSearch(companyName?: string) {
    return createAtlasSearchPlan({
      keyword: companyName ?? text,
      companyName,
      configuredCompanies: selectedSearchSources.flatMap((entry) => (typeof entry.options?.companyName === "string" ? [entry.options.companyName] : [])),
      sourceId: searchSourceId || undefined,
      mode, country, region, regionText,
      regionLabel: region ? regions.find((entry) => entry.id === region)?.label ?? region : "",
      chinaSelection,
      depth: searchDepth,
    });
  }
  const currentSearchPlan = planSearch();
  const liveHarvestQuery = useMemo(() => ({
    keyword: currentSearchPlan.harvestInput.keyword,
    region: currentSearchPlan.harvestInput.region || undefined,
    ...harvestMarketScope(mode, country),
    ...(mode === "domestic"
      ? {
          regionGroups: chinaFilter.workRegionGroups,
          countryCodes: chinaFilter.workCountryCodes.length ? chinaFilter.workCountryCodes : countryCatalog.domesticCountryCodes,
        }
      : {}),
    ...(currentSearchPlan.platform.districtCode ? { districtCode: currentSearchPlan.platform.districtCode } : {}),
  }), [currentSearchPlan.harvestInput.keyword, currentSearchPlan.harvestInput.region, currentSearchPlan.platform.districtCode, mode, country, chinaFilter]);

  const rawLiveCards = liveHarvest?.cards;
  const capturedQuery = liveHarvest?.query;
  const scopedCards = useMemo(() => (rawLiveCards && capturedQuery ? scopeLiveHarvestCards(rawLiveCards, capturedQuery) : null), [rawLiveCards, capturedQuery]);
  const scopedLiveHarvest = useMemo(
    () => (liveHarvest && scopedCards
      ? {
          ...liveHarvest,
          cards: scopedCards.matching,
          totalCards: scopedCards.matching.length,
          scopeSummary: { capturedCards: liveHarvest.cards.length, outside: scopedCards.outside, unknown: scopedCards.unknown },
        }
      : null),
    [liveHarvest, scopedCards],
  );
  const liveScopeActive = Boolean(preferLiveResults && liveHarvest && matchesLiveHarvestQuery(liveHarvest, liveHarvestQuery));
  const linkableLiveCards = useMemo(() => {
    const conflicts = new Set(harvestImportFailures.flatMap((failure) => (failure.conflict ? [liveCardIdentity(failure.conflict.url)] : [])));
    return (scopedCards?.matching ?? []).filter((entry) => !conflicts.has(liveCardIdentity(entry.card.url, entry.provider)));
  }, [scopedCards, harvestImportFailures]);
  const liveIndexJobIds = useMemo(() => {
    if (!data || (liveConfirmedJobIds.size === 0 && linkableLiveCards.length === 0)) return EMPTY_STRING_ARRAY;
    const linkedIds = new Set(selectHarvestIndexJobIds(data, linkableLiveCards));
    return data.jobs.filter((job) => liveConfirmedJobIds.has(job.id) || linkedIds.has(job.id)).map((job) => job.id);
  }, [data, liveConfirmedJobIds, linkableLiveCards]);
  const indexedLiveUrls = useMemo(() => {
    if (!data || liveIndexJobIds.length === 0 || linkableLiveCards.length === 0) return EMPTY_STRING_SET;
    const ids = new Set(liveIndexJobIds);
    const listingIds = new Set(data.jobs.filter((job) => ids.has(job.id)).flatMap((job) => job.listingIds));
    const identities = new Set(data.listings.filter((listing) => listingIds.has(listing.id) && listing.canonicalUrl).map((listing) => liveCardIdentity(listing.canonicalUrl!)));
    return new Set(linkableLiveCards.filter((entry) => identities.has(liveCardIdentity(entry.card.url, entry.provider))).map((entry) => entry.card.url));
  }, [data, liveIndexJobIds, linkableLiveCards]);

  const searchLiveRef = useRef<typeof searchLivePlatformsOnly>(async () => {});
  const harvestRecovery = useHarvestRecovery({
    endpoint,
    token,
    enabled: connected && dataMode === "live",
    onResume: async (input, checkpoint, signal) => {
      liveMarketScope.current = { mode: input.view.mode, country: input.view.country };
      setMode(input.view.mode);
      setCountry(input.view.country);
      setText(input.keyword);
      setRegion(input.view.region);
      setRegionText(input.view.regionText);
      setChinaSelection(input.chinaSelection ?? {});
      setSearchDepth(input.depth);
      await searchLiveRef.current({ input, checkpoint, signal });
    },
  });
  const stoppingHarvest = harvestRecovery.state.phase === "stopping";
  const canActOnHarvestRecovery = Boolean(harvestRecovery.state.canResume && !sourceSearching && !stoppingHarvest);

  async function discardHarvestRecovery() {
    const recoveryId = harvestRecovery.state.recoveryId;
    if (!recoveryId || !canActOnHarvestRecovery) return;
    if (await confirmAction("丢弃这轮采集的本地恢复记录？已提交的请求仍可能入库，可通过重新读取索引核对。", {
      title: "丢弃采集恢复记录", confirmLabel: "丢弃恢复记录", danger: true,
    })) {
      await harvestRecovery.discardPrevious(recoveryId);
    }
  }

  const cancelHarvestRecovery = harvestRecovery.cancel;
  const clearRun = useCallback(() => {
    stoppingRun.current = null;
    const current = searchAbort.current;
    searchAbort.current = null;
    current?.abort();
    setLiveHarvest(null);
    setLiveConfirmedJobIds(new Set());
    setLiveCommitStats(undefined);
    setSourceSearching(false);
    setHarvestFailed(false);
    setHarvestCancelled(false);
    setHarvestImportFailures([]);
    setHarvestFailureMessage(undefined);
    setHarvestStage(null);
    setSearchProgress(null);
    setIntervenePlatforms([]);
    setSourceReview(undefined);
    setCardReview(undefined);
    setAllowVisualFallback(false);
    setSourceSearchMessage("");
    setSourceErrorDismissed(false);
    setSourceSearchError("");
    setPlatformRetry(undefined);
  }, []);

  useEffect(() => {
    if (liveMarketScope.current.mode === mode && liveMarketScope.current.country === country) return;
    liveMarketScope.current = { mode, country };
    void cancelHarvestRecovery().catch(() => {});
    clearRun();
  }, [mode, country, cancelHarvestRecovery, clearRun]);

  function cancelSourceSearch() {
    const current = searchAbort.current;
    if (!current || !sourceSearching) return;
    const cancellingLiveHarvest = Boolean(harvestStage || liveHarvest) && !harvestFailed && harvestStage?.stage !== "completed";
    stoppingRun.current = current;
    void harvestRecovery.cancel().catch(() => {}).finally(() => {
      if (stoppingRun.current === current) stoppingRun.current = null;
    });
    // The aggregate synchronously publishes its per-source cancellation states.
    current.abort();
    searchAbort.current = null;
    setSourceSearching(false);
    if (!cancellingLiveHarvest) {
      setSearchProgress(progress => progress ?? { total: 0, settled: 0, running: 0, queued: 0, cancelled: true, sources: [] });
    }
    if (cancellingLiveHarvest) {
      setHarvestCancelled(true);
      setLiveHarvest((previous) => settleLiveHarvestView(previous, { outcome: "cancelled" }));
    }
    setSourceSearchMessage(
      cancellingLiveHarvest
        ? "已发出停止信号，界面不再显示原站读取仍在继续；已收到的岗位保留，未确认请求不计为已覆盖。"
        : "已停止等待。已确认返回的岗位保留；服务端状态未知的请求可能已保存部分数据，请重新读取索引核对。",
    );
  }

  const sharedCtx: HarvestRunSharedContext = {
    endpoint, token, connected, dataMode, setDataMode, liveData, publishLiveSnapshot,
    searchAbort, stoppingRun, searchKeys, text, allowVisualFallback, setAllowVisualFallback,
    platformReady, platformCapability, setPlatformCapability, capabilityMessage,
    embeddedRecruitment, collectionChannel, selectedSearchSources, searchConcurrency,
    currentSearchPlan, planSearch, stoppingHarvest, harvestRecovery,
    onOpenConnectionSettings, onClearSelectionForHarvest, addLiveConfirmedJobs,
    setSourceSearching, setSourceErrorDismissed, setSourceSearchError, setSourceSearchMessage,
    setLiveHarvest, setLiveConfirmedJobIds, setHarvestCancelled, setHarvestFailed,
    setPreferLiveResults, setHarvestImportFailures, setHarvestFailureMessage,
    setLiveCommitStats, setSearchProgress, setHarvestStage, setSourceReview, setIntervenePlatforms,
  };

  async function searchLivePlatformsOnly(
    restored?: { input: HarvestRunInput; checkpoint: HarvestCheckpoint; signal: AbortSignal },
    selectedProviders?: readonly HarvestProvider[],
  ) {
    setPlatformRetry({ providers: restored?.input.providers ?? selectedProviders });
    await runLivePlatformsHarvest(sharedCtx, restored, selectedProviders);
  }
  searchLiveRef.current = searchLivePlatformsOnly;

  async function searchSourceJobs(companyName?: string) {
    setPlatformRetry(undefined);
    // Freeze the source scope the user actually confirmed, even if capabilities change.
    await runAggregatedSourceHarvest({ ...sharedCtx, collectionChannel: effectiveChannel }, companyName);
  }

  const resetLiveHarvestState = useCallback(() => {
    clearRun();
    setSearchSourceId("");
    setCollectionChannel(undefined);
    setPreferLiveResults(true);
    setAuthHubOpen(false);
    setAuthHubProvider(undefined);
  }, [clearRun]);

  return {
    liveHarvest, preferLiveResults, setPreferLiveResults, liveCommitStats,
    searchSourceId, setSearchSourceId, collectionChannel, setCollectionChannel,
    platformCapability, sourceSearching, harvestStage, harvestCancelled,
    harvestFailed, harvestImportFailures, harvestFailureMessage, searchProgress,
    sourceReview, setSourceReview, cardReview, setCardReview, searchDepth,
    setSearchDepth, allowVisualFallback, setAllowVisualFallback, searchConcurrency,
    setSearchConcurrency, sourceSearchMessage, setSourceSearchMessage,
    sourceSearchError, setSourceSearchError, sourceErrorDismissed,
    setSourceErrorDismissed, platformRetry, authHubOpen, setAuthHubOpen, authHubProvider,
    intervenePlatforms, embeddedRecruitment, showRecruitmentAccounts,
    openHarvestLogin, searchableSources, selectedSearchSources, platformReady,
    platformCapabilityMessage, effectiveChannel, currentSearchPlan,
    liveHarvestQuery, scopedCards, scopedLiveHarvest, liveScopeActive,
    liveIndexJobIds, indexedLiveUrls, harvestRecovery, stoppingHarvest,
    canActOnHarvestRecovery, discardHarvestRecovery, cancelSourceSearch,
    searchLivePlatformsOnly, searchSourceJobs, resetLiveHarvestState,
  };
}
