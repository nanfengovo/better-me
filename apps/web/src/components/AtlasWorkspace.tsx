import { memo, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MapPin, Search } from "lucide-react";
import type { FactBase, LlmConfig, ProjectedResume } from "@better-me/core";
import type { JobSearchItem, MapBucket, QueryOptions } from "@better-me/opportunities";
import { privateStorage } from "../lib/identity";
import { resumeDiscoveryCriteria } from "../lib/resume-discovery-criteria";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { useUiPreferences } from "../lib/ui-preferences";
import type { OpportunitySeed } from "./OpportunityWorkspace";
import { countryName, initialColors } from "./atlas/atlas-filter-presets";
import { AtlasIllustration } from "./atlas/AtlasIllustration";
import { AtlasJobDetailPane } from "./atlas/AtlasJobDetailPane";
import { AtlasLiveHarvestResults } from "./atlas/AtlasLiveHarvestResults";
import { AtlasMapToolbar } from "./atlas/AtlasMapToolbar";
import { AtlasPrecisionStrip } from "./atlas/AtlasPrecisionStrip";
import { AtlasPrimarySearchBar } from "./atlas/AtlasPrimarySearchBar";
import type { AtlasViewMode } from "./atlas/AtlasViewControls";
import { AtlasWorkbench } from "./atlas/AtlasWorkbench";
import type { AtlasJobAction } from "./atlas/client";
import { requestDevJobIndex, type DevJobIndexBootstrap } from "./atlas/dev-index-bootstrap";
import { enrichNearbyCompaniesWithIndex, resolveNearbyOfficeScope } from "./atlas/nearby-company-radar";
import type { AtlasCamera, AtlasPrototypeProps } from "./atlas/prototypes/types";
import type { NearbyCompanyHit, UserGeolocationFix } from "./atlas/prototypes/user-location";
import { RecoverableModule } from "./atlas/RecoverableModule";
import { useAtlasPaneLayout } from "./atlas/use-atlas-pane-layout";
import { useBackgroundEnrichment } from "./atlas/use-background-enrichment";
import { AtlasCommandSettingsModal } from "./atlas/workspace/AtlasCommandSettingsModal";
import { AtlasResultsAsidePane } from "./atlas/workspace/AtlasResultsAsidePane";
import { IS_HAPPY_DOM_ENV } from "./atlas/workspace/AtlasVirtualizedJobRows";
import { useAtlasDeferredIdleQueue } from "./atlas/workspace/useAtlasDeferredIdleQueue";
import { useAtlasFilterState } from "./atlas/workspace/useAtlasFilterState";
import { useAtlasHarvestController } from "./atlas/workspace/useAtlasHarvestController";
import { useAtlasIndexConnection } from "./atlas/workspace/useAtlasIndexConnection";
import { useAtlasSearchQueryEngine } from "./atlas/workspace/useAtlasSearchQueryEngine";
import { useAtlasSelectionAndRadar } from "./atlas/workspace/useAtlasSelectionAndRadar";
import {
  AtlasMapCoverageStatus,
  AtlasTopHarvestBanners,
  resolveCountryPickAction,
  useAtlasVisualAndMetadataState,
  useStableCommuteMapBindings,
} from "./atlas/workspace/useAtlasVisualAndMetadataState";
import "./atlas/atlas.css";
import "./atlas/atlas-harvest-progress.css";
import "./atlas/background-enrichment.css";
import "./atlas/harvest-recovery.css";
import "./atlas/atlas-experience.css";
import "./atlas/atlas-command-center.css";
import "./atlas/atlas-nearby-radar.css";
import "./atlas/atlas-desktop-layout.css";
import "./atlas/atlas-precision.css";
import "./atlas/atlas-spatial-craft.css";
import "./atlas/atlas-map-focus.css";
import "./atlas/atlas-journey.css";
import "./atlas/atlas-job-cards.css";
import "./atlas/atlas-reading.css";
import { emitShellEvent } from "../lib/shell-bus";
import { AtlasCareerBridge, AtlasSaveReceipt } from "./atlas/AtlasCareerBridge";
import { useAtlasSavedJobs } from "./atlas/use-atlas-saved-jobs";

const loadAtlasMap = () => import("./atlas/AtlasMapViewport");
const AtlasMap = memo(function AtlasMap(props: AtlasPrototypeProps) {
  return <RecoverableModule load={loadAtlasMap} componentProps={props} label="地图引擎" resetRevision={props.resetRevision} />;
});

type Props = {
  resumeIdentity?: string;
  active?: boolean;
  resume?: ProjectedResume | null;
  factBase?: FactBase | null;
  agentConfig?: LlmConfig;
  onAskAgentAboutHarvest?: (prompt: string) => void;
  onOpenJobSearch?: () => void;
  onSaveOpportunity: (seed: OpportunitySeed) => void;
  onAnalyze: (item: AtlasJobAction) => void;
  onOpenOpportunitySources?: () => void;
  devJobIndex?: (signal: AbortSignal) => Promise<DevJobIndexBootstrap | undefined>;
};

export default function AtlasWorkspace({
  active = true,
  resume,
  factBase,
  resumeIdentity,
  agentConfig,
  onAskAgentAboutHarvest,
  onOpenJobSearch,
  onSaveOpportunity,
  onAnalyze,
  onOpenOpportunitySources,
  devJobIndex = import.meta.env?.DEV === true || readRuntimeConnection() ? requestDevJobIndex : undefined,
}: Props) {
  const { t, theme, locale } = useUiPreferences();
  const { workspace, layout } = useAtlasPaneLayout(active);
  const [mapAwake, setMapAwake] = useState(IS_HAPPY_DOM_ENV ? active : false);
  const [filtersAwake, setFiltersAwake] = useState(IS_HAPPY_DOM_ENV ? active : false);
  const [rowsAwake, setRowsAwake] = useState(IS_HAPPY_DOM_ENV ? active : false);
  useEffect(() => {
    if (!active) { setMapAwake(false); setFiltersAwake(false); setRowsAwake(false); return; }
    if (IS_HAPPY_DOM_ENV || typeof window === "undefined") { setMapAwake(true); setFiltersAwake(true); setRowsAwake(true); return; }
    const t1 = !filtersAwake ? window.setTimeout(() => startTransition(() => setFiltersAwake(true)), 12) : undefined;
    const t2 = !rowsAwake ? window.setTimeout(() => startTransition(() => setRowsAwake(true)), 36) : undefined;
    const t0 = !mapAwake ? window.setTimeout(() => startTransition(() => setMapAwake(true)), 110) : undefined;
    return () => {
      if (t0 !== undefined) window.clearTimeout(t0);
      if (t1 !== undefined) window.clearTimeout(t1);
      if (t2 !== undefined) window.clearTimeout(t2);
    };
  }, [active, mapAwake, filtersAwake, rowsAwake]);
  const effectiveMapAwake = active && mapAwake;
  const effectiveFiltersAwake = active && filtersAwake;
  const effectiveRowsAwake = active && rowsAwake;

  const resultsScrollRef = useRef<HTMLElement>(null);
  const jobListRef = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const liveCardsRegion = useRef<HTMLElement>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const locationAbort = useRef<AbortController | null>(null);

  const [latitude, setLatitude] = useState(() => {
    try {
      const raw = privateStorage.getItem("better-me:atlas-anchor:v1");
      if (raw) return String(JSON.parse(raw).latitude ?? "");
    } catch { /* Best-effort */ }
    return "";
  });
  const [longitude, setLongitude] = useState(() => {
    try {
      const raw = privateStorage.getItem("better-me:atlas-anchor:v1");
      if (raw) return String(JSON.parse(raw).longitude ?? "");
    } catch { /* Best-effort */ }
    return "";
  });
  const [anchor, setAnchorState] = useState<QueryOptions["anchor"]>(() => {
    try {
      const raw = privateStorage.getItem("better-me:atlas-anchor:v1");
      if (raw) return JSON.parse(raw);
    } catch { /* Best-effort */ }
    return undefined;
  });
  const setAnchor = useCallback((val: QueryOptions["anchor"]) => {
    setAnchorState(val);
    try {
      if (val) privateStorage.setItem("better-me:atlas-anchor:v1", JSON.stringify(val));
      else privateStorage.removeItem("better-me:atlas-anchor:v1");
    } catch { /* Best-effort */ }
  }, []);
  const [homeError, setHomeError] = useState("");
  const [colors, setColors] = useState(initialColors);
  const [colorsMessage, setColorsMessage] = useState("");

  const [discoveryOpen, setDiscoveryOpen] = useState(() => new URLSearchParams(globalThis.location?.search).get("discover") === "official");
  const showingDiscovery = active && discoveryOpen;
  const discoveryCriteria = useMemo(() => (showingDiscovery ? resumeDiscoveryCriteria(resume, factBase) : undefined), [showingDiscovery, resume, factBase]);
  const [discoveredCompany, setDiscoveredCompany] = useState("");
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [reconciliationOpen, setReconciliationOpen] = useState(false);
  const [settings, setSettings] = useState<"connection" | "home" | "colors" | "maps" | null>(null);
  const [commandSection, setCommandSection] = useState<"filters" | "platforms" | "status" | null>(null);
  const commandOpen = commandSection !== null;
  const [collectionOpen, setCollectionOpen] = useState(false);
  useEffect(() => { if (!active) { setSettings(null); setCollectionOpen(false); } }, [active]);

  const focusCommandSection = useCallback((section: "filters" | "platforms" | "status") => {
    const target = workspace.current?.querySelector<HTMLElement>(`dialog[open] #atlas-settings-${section}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [workspace]);
  useEffect(() => { if (active && commandSection) focusCommandSection(commandSection); }, [active, commandSection, focusCommandSection]);

  const [selectedBucketId, setSelectedBucketId] = useState<string>();
  const setBucket = useCallback((value: MapBucket | null) => setSelectedBucketId(value?.id), []);
  const [nearbySelection, setNearbySelection] = useState<{ kind: "company" | "office"; id: string; label: string }>();
  const [userLocationFix, setUserLocationFix] = useState<UserGeolocationFix | null>(null);
  const [scannedViewportCenter, setScannedViewportCenter] = useState<{ longitude: number; latitude: number; label: string; placeLabel?: string; road?: string; district?: string; subdistrict?: string } | null>(null);
  const [nearbyRawCompanies, setNearbyRawCompanies] = useState<NearbyCompanyHit[]>([]);
  const [nearbyRadiusMeters, setNearbyRadiusMeters] = useState<number>(2_500);

  const [mapError, setMapError] = useState("");
  const [rotating, setRotating] = useState(false);
  const [mapPresentation, setMapPresentation] = useState<{ mode: AtlasViewMode; animate: boolean }>({ mode: "spatial", animate: false });
  const [mapKey, setMapKey] = useState(0);
  const [mapZoom, setMapZoom] = useState(1.5);
  const camera = useRef<AtlasCamera | undefined>(undefined);
  const [basemapId, setBasemapId] = useState("auto");

  const { activeRef, mapInteractingRef, deferredMapIdleTasksRef, runWhenMapIdle } = useAtlasDeferredIdleQueue(active, scene, workspace);
  const filters = useAtlasFilterState({ resume, factBase, theme, locale, t });
  const resetFilters = useCallback(() => { setNearbySelection(undefined); setBucket(null); filters.resetCoreFilters(); }, [filters, setBucket]);

  const connectionCallbacksRef = useRef({ onResetPanels: () => {}, onConnectedCleanup: () => {} });
  const conn = useAtlasIndexConnection({
    active, devJobIndex, activeRef, mapInteractingRef, deferredMapIdleTasksRef, runWhenMapIdle, searchAbort, locationAbort,
    onResetConnectionPanels: () => connectionCallbacksRef.current.onResetPanels(),
    onConnectedCleanup: () => connectionCallbacksRef.current.onConnectedCleanup(),
    onOpenConnectionSettings: () => setSettings("connection"),
    onResetFilters: resetFilters,
  });

  const visMeta = useAtlasVisualAndMetadataState({
    active, dataMode: conn.dataMode, connected: conn.connected, endpoint: conn.endpoint, token: conn.token,
    liveData: conn.liveData, data: conn.data, publicationNow: conn.publicationNow, publishLiveSnapshot: conn.publishLiveSnapshot,
    runWhenMapIdle, anchor, filters, basemapId, setRotating, setMapPresentation, mapZoom, setMapZoom, camera,
  });

  const harvestClearRef = useRef(() => {});
  const harvest = useAtlasHarvestController({
    active, endpoint: conn.endpoint, token: conn.token, connected: conn.connected,
    dataMode: conn.dataMode, setDataMode: conn.setDataMode, liveData: conn.liveData, data: conn.data,
    publishLiveSnapshot: conn.publishLiveSnapshot, searchAbort,
    mode: filters.mode, setMode: filters.setMode, text: filters.text, setText: filters.setText,
    country: filters.country, setCountry: filters.setCountry, region: filters.region, setRegion: filters.setRegion,
    regionText: filters.regionText, setRegionText: filters.setRegionText,
    chinaSelection: filters.chinaSelection, setChinaSelection: filters.setChinaSelection,
    chinaFilter: filters.chinaFilter, regions: visMeta.regions, commandOpen, collectionOpen,
    onOpenConnectionSettings: () => setSettings("connection"),
    onClearSelectionForHarvest: () => harvestClearRef.current(),
  });

  const radarCenterCoords = scannedViewportCenter ?? userLocationFix;
  const nearbyScope = useMemo(() => {
    if (!nearbySelection) return undefined;
    const center = radarCenterCoords ? { longitude: radarCenterCoords.longitude, latitude: radarCenterCoords.latitude } : null;
    if (nearbySelection.kind === "company") return enrichNearbyCompaniesWithIndex(nearbyRawCompanies, conn.data, center, nearbyRadiusMeters).find((c) => c.id === nearbySelection.id)?.officeJobs;
    return resolveNearbyOfficeScope(conn.data, center, nearbyRadiusMeters, nearbySelection.id);
  }, [nearbySelection, nearbyRawCompanies, conn.data, radarCenterCoords, nearbyRadiusMeters]);

  const queryEngine = useAtlasSearchQueryEngine({
    data: conn.data, dataMode: conn.dataMode, endpoint: conn.endpoint, token: conn.token,
    publicationNow: conn.publicationNow, hasBaselinePreview: conn.hasBaselinePreview,
    anchor, colors, mapReferences: visMeta.mapReferences, filters, foreignOrigins: visMeta.foreignOrigins,
    liveScopeActive: harvest.liveScopeActive, liveIndexJobIds: harvest.liveIndexJobIds,
    nearbySelection, nearbyScope, selectedBucketId, setSelectedBucketId,
    setPreferLiveResults: harvest.setPreferLiveResults, userLocationFix,
    adminBoundary: filters.adminBoundary, chinaFilter: filters.chinaFilter,
    activeRef, mapInteractingRef, deferredMapIdleTasksRef, runWhenMapIdle,
  });

  const saved = useAtlasSavedJobs({ active, data: conn.data, dataMode: conn.dataMode });
  const viewSavedOpportunity = useCallback((jobId: string) => emitShellEvent("betterme:open-opportunity", { jobId }), []);
  const activeLiveHarvest = harvest.liveScopeActive && !queryEngine.bucket && !nearbySelection ? harvest.scopedLiveHarvest : null;
  const showLiveCardList = Boolean(activeLiveHarvest && !(queryEngine.result?.totalJobs ?? harvest.liveIndexJobIds.length));
  const showingLiveRun = Boolean(activeLiveHarvest);

  const sel = useAtlasSelectionAndRadar({
    active, locale, connected: conn.connected, dataMode: conn.dataMode, endpoint: conn.endpoint, token: conn.token,
    liveData: conn.liveData, data: conn.data, displayedData: queryEngine.displayedData, resultData: queryEngine.resultData,
    rawResult: queryEngine.rawResult, result: queryEngine.result, listPage: queryEngine.listPage,
    listItems: queryEngine.listItems, listIdentity: queryEngine.listIdentity, listResultIdentity: queryEngine.listResultIdentity,
    selectionKey: queryEngine.selectionKey, effectiveSelectedJobIds: queryEngine.effectiveSelectedJobIds,
    query: queryEngine.query, queryOptions: queryEngine.queryOptions, queryIdentity: queryEngine.queryIdentity,
    locatedBuckets: queryEngine.locatedBuckets, mappableJobIds: queryEngine.mappableJobIds,
    mappableJobCount: queryEngine.mappableJobCount, noPreciseLocationJobCount: queryEngine.noPreciseLocationJobCount,
    liveIndexJobIds: harvest.liveIndexJobIds, scopedMatchingCards: harvest.scopedCards?.matching,
    showingLiveRun, sourceSearching: harvest.sourceSearching, querying: queryEngine.querying, showLiveCardList,
    anchor, setAnchor, setLatitude, setLongitude, setSort: filters.setSort, setDirection: filters.setDirection,
    setRotating, setBucket, setPreferLiveResults: harvest.setPreferLiveResults, setCommandSection,
    setSourceSearchMessage: harvest.setSourceSearchMessage, setSourceSearchError: harvest.setSourceSearchError,
    clearNarrowRoleFilters: filters.clearNarrowRoleFilters, searchSourceJobs: harvest.searchSourceJobs,
    onSaveOpportunity, onAnalyze, commuteState: queryEngine.commuteState, mapReferences: visMeta.mapReferences, locationAbort,
    sceneRef: scene, workspaceRef: workspace, userLocationFix, setUserLocationFix,
    nearbySelection, setNearbySelection, nearbyRawCompanies, setNearbyRawCompanies,
    nearbyRadiusMeters, setNearbyRadiusMeters, scannedViewportCenter, setScannedViewportCenter,
  });

  harvestClearRef.current = () => { setNearbySelection(undefined); sel.setEnrichmentScope(null); setBucket(null); };
  connectionCallbacksRef.current = {
    onResetPanels: () => {
      setSourcesOpen(false); setReconciliationOpen(false);
      harvest.setSourceReview(undefined); harvest.setCardReview(undefined);
      sel.setLocationReview(undefined); sel.setLocationSearch(undefined);
    },
    onConnectedCleanup: () => {
      sel.setSelectedId(""); setSettings(null);
      harvest.setSourceSearchMessage(""); harvest.setSourceSearchError("");
    },
  };

  const backgroundEnrichment = useBackgroundEnrichment({
    endpoint: conn.endpoint, token: conn.token, enabled: active && conn.connected && conn.dataMode === "live",
    currentRevision: conn.liveData?.revision, onSnapshot: conn.publishLiveSnapshot,
  });

  function toggleResumeMatch() {
    if (!filters.resumeMatchQuery) return;
    if (filters.resumeMatchActive) { filters.setText(""); return; }
    filters.setText(filters.resumeMatchQuery);
    setSelectedBucketId(undefined);
    queryEngine.setPrecisionPick(undefined);
    filters.showTemporaryPrefillNotice(`已按当前简历方向「${filters.resumeMatchQuery}」筛选已收录岗位`, 3600);
  }
  function resetCamera() { camera.current = undefined; sel.setFocus(undefined); setMapZoom(filters.mode === "global" ? 1.65 : 3.1); setMapKey((k) => k + 1); setMapError(""); }
  function changeMapMode(next: "global" | "domestic") {
    camera.current = undefined; sel.setFocus(undefined); filters.setMncView(""); filters.setMode(next);
    setMapZoom(next === "global" ? 1.65 : 3.1); setMapKey((k) => k + 1);
    filters.setCountry(""); filters.setRegion(""); filters.setRegionText(""); setMapError("");
  }

  const openIndexedLiveCardRef = useRef(sel.openIndexedLiveCard); openIndexedLiveCardRef.current = sel.openIndexedLiveCard;
  const handleOpenIndexedLiveCard = useCallback((url: string) => openIndexedLiveCardRef.current(url), []);
  const liveCardResults = activeLiveHarvest && (
    <section ref={liveCardsRegion} tabIndex={-1} aria-label="本轮原站卡片">
      <AtlasLiveHarvestResults view={activeLiveHarvest} compactHeading indexedUrls={harvest.indexedLiveUrls} onOpenIndexedJob={handleOpenIndexedLiveCard} busy={harvest.sourceSearching && (!activeLiveHarvest.providers.length || activeLiveHarvest.providers.some((p) => p.status === "queued" || p.status === "running"))} />
    </section>
  );
  const showCurrentHarvest = Boolean(activeLiveHarvest
    || (harvest.harvestStage && (harvest.harvestStage.stage !== "intent-expansion" || harvest.sourceSearching || harvest.harvestFailed || harvest.harvestCancelled || Object.keys(harvest.harvestStage.stats ?? {}).length)));
  const showHarvestStatus = showCurrentHarvest || harvest.canActOnHarvestRecovery
    || Boolean(harvest.harvestRecovery.state.phase === "error" && harvest.harvestRecovery.state.message);
  function openLiveCards() {
    const regionEl = liveCardsRegion.current;
    if (!regionEl) return;
    const disclosure = regionEl.closest("details");
    if (disclosure) disclosure.open = true;
    regionEl.focus();
  }

  const openJobRef = useRef(sel.openJob); openJobRef.current = sel.openJob;
  const locateJobRef = useRef(sel.locateJob); locateJobRef.current = sel.locateJob;
  const handleCardOpen = useCallback((item: JobSearchItem) => openJobRef.current(item), []);
  const handleCardLocate = useCallback((item: JobSearchItem) => { void locateJobRef.current(item); }, []);

  const commuteMap = useStableCommuteMapBindings(sel.commuteHousing);
  const mapVisual = useMemo(() => ({
    viewMode: mapPresentation.mode, animateViewChange: mapPresentation.animate && !visMeta.perfLite,
    autoRotate: rotating && !harvest.sourceSearching && !visMeta.perfLite, maxDpr: visMeta.perfLite || visMeta.softwareWebGl ? 1 : 1.15,
    pedestal: !visMeta.perfLite, entrance: !visMeta.perfLite && !visMeta.softwareWebGl, theme,
  }), [mapPresentation.animate, mapPresentation.mode, visMeta.perfLite, rotating, visMeta.softwareWebGl, harvest.sourceSearching, theme]);
  const resolvedRadarCenter = useMemo(() => (sel.activeRadarTarget && sel.activeRadarTarget.source !== "ip" ? { longitude: sel.activeRadarTarget.longitude, latitude: sel.activeRadarTarget.latitude, label: sel.activeRadarTarget.label, origin: sel.activeRadarTarget.origin } : undefined), [sel.activeRadarTarget]);

  const handleMapCountry = useCallback((pick: { id: string; countryCode?: string }) => {
    resolveCountryPickAction(filters.mode, pick, filters.setChinaSelection, harvest.setSourceSearchMessage, (code) => {
      filters.setCountry(code); filters.setRegion(""); filters.setRegionText("");
    });
  }, [filters, harvest]);
  const handleMapError = useCallback((error: Error) => setMapError(error.message), []);
  const nearbyActionsRef = useRef({ filter: sel.handleFilterNearbyCompanyJobs, harvest: sel.harvestNearbyCompanyJobs });
  nearbyActionsRef.current = { filter: sel.handleFilterNearbyCompanyJobs, harvest: sel.harvestNearbyCompanyJobs };
  const handleHarvestNearbyCompanyJobs = useCallback((company: NearbyCompanyHit) => nearbyActionsRef.current.harvest(company), []);
  const handleSearchNearbyCompanyJobs = useCallback((company: NearbyCompanyHit) => {
    if (company.officeJobs?.jobIds.length) nearbyActionsRef.current.filter(company);
    else nearbyActionsRef.current.harvest(company);
  }, []);

  const searchSourceJobsRef = useRef(harvest.searchSourceJobs); searchSourceJobsRef.current = harvest.searchSourceJobs;
  const retryIndexConnectionRef = useRef(conn.retryIndexConnection); retryIndexConnectionRef.current = conn.retryIndexConnection;
  const handleSearchSourceJobs = useCallback(() => searchSourceJobsRef.current(), []);
  const handleRetryConnection = useCallback(() => retryIndexConnectionRef.current(), []);
  const collectionRegionLabel = useMemo(() => [harvest.currentSearchPlan.platform.regionText, harvest.currentSearchPlan.district].filter(Boolean).join(" / "), [harvest.currentSearchPlan.platform.regionText, harvest.currentSearchPlan.district]);

  const { embeddedRecruitment, platformReady, platformCapability, showRecruitmentAccounts, searchLivePlatformsOnly } = harvest;
  const onLiveCaptureNow = (platformReady || !platformCapability) && filters.text.trim()
    ? embeddedRecruitment && !platformReady ? () => showRecruitmentAccounts() : () => void searchLivePlatformsOnly()
    : undefined;

  const harvestBanner = showHarvestStatus && (
    <AtlasTopHarvestBanners
      active={active} agentConfig={agentConfig} onAskAgentAboutHarvest={onAskAgentAboutHarvest}
      allowVisualFallback={harvest.allowVisualFallback} setAllowVisualFallback={harvest.setAllowVisualFallback}
      harvestStage={harvest.harvestStage} liveHarvest={harvest.liveHarvest} activeLiveHarvest={activeLiveHarvest}
      harvestImportFailures={harvest.harvestImportFailures} failureMessage={harvest.harvestFailureMessage}
      sourceSearching={harvest.sourceSearching} harvestCancelled={harvest.harvestCancelled} harvestFailed={harvest.harvestFailed}
      cancelSourceSearch={harvest.cancelSourceSearch} embeddedRecruitment={embeddedRecruitment} openHarvestLogin={harvest.openHarvestLogin}
      canActOnHarvestRecovery={harvest.canActOnHarvestRecovery} harvestRecovery={harvest.harvestRecovery} discardHarvestRecovery={harvest.discardHarvestRecovery}
      addressCoverage={sel.addressCoverage} canReviewLiveAddresses={sel.canReviewLiveAddresses} liveAddressLoading={sel.liveAddressLoading}
      beginLiveAddressEnrichment={sel.beginLiveAddressEnrichment} openLiveCards={openLiveCards}
    />
  );

  return (
    <AtlasCareerBridge narrow={layout === "narrow"} data={conn.data} saved={saved} onViewOpportunity={viewSavedOpportunity}
      writable={Boolean(active && conn.data && conn.dataMode !== "demo" && queryEngine.resultData === conn.data && !conn.hasBaselinePreview)}>
    <section ref={workspace} className="atlas-workspace atlas-experience atlas-command-center atlas-journey" data-pane-layout={layout} data-flexible-layout aria-label={t("岗位地图", "Opportunity atlas")}>
      <AtlasPrimarySearchBar
        active={active} text={filters.text} setText={filters.setText} mode={filters.mode}
        chinaFilter={filters.chinaFilter} chinaSelection={filters.chinaSelection} setChinaSelection={filters.setChinaSelection}
        chinaCities={filters.chinaCities} chinaDistricts={filters.chinaDistricts} country={filters.country} setCountry={filters.setCountry}
        countryOptions={visMeta.countryOptions} setRegion={filters.setRegion} regionText={filters.regionText} setRegionText={filters.setRegionText}
        sourceSearching={harvest.sourceSearching || harvest.stoppingHarvest} connecting={conn.connecting} commandOpen={commandOpen}
        onOpenSettings={() => setCommandSection("filters")} onOpenPlatformSearch={() => setCommandSection("platforms")}
        searchFilterCount={filters.searchFilterCount} searchableSources={harvest.searchableSources}
        searchSourceId={harvest.searchSourceId} setSearchSourceId={harvest.setSearchSourceId} searchAbort={searchAbort}
        searchDepth={harvest.searchDepth} setSearchDepth={harvest.setSearchDepth} searchConcurrency={harvest.searchConcurrency}
        setSearchConcurrency={harvest.setSearchConcurrency} collectionOpen={collectionOpen} setCollectionOpen={setCollectionOpen}
        allowVisualFallback={harvest.allowVisualFallback} setAllowVisualFallback={harvest.setAllowVisualFallback}
        collectionChannel={harvest.effectiveChannel} setCollectionChannel={harvest.setCollectionChannel}
        platformReady={platformReady} platformCapabilityMessage={conn.connected ? harvest.platformCapabilityMessage : ""}
        collectionRegion={collectionRegionLabel} connected={conn.connected}
        onManageSources={() => { setCommandSection("platforms"); setReconciliationOpen(false); setSourcesOpen(true); }}
        onOpenJobSearch={onOpenJobSearch} onDiscoverOfficialJobs={() => setDiscoveryOpen(true)}
        onOpenAuthHub={() => showRecruitmentAccounts(undefined)} onSearchSourceJobs={handleSearchSourceJobs}
        connectionError={conn.connectionError} dataMode={conn.dataMode} liveData={conn.liveData}
        onRetryConnection={handleRetryConnection} onOpenConnectionSettings={() => setSettings("connection")}
        preview={conn.preview} endpoint={conn.endpoint} token={conn.token} onConnect={conn.connect}
        sourceSearchError={harvest.sourceSearchError}
        sourceErrorDismissed={harvest.sourceErrorDismissed} onDismissSourceError={() => harvest.setSourceErrorDismissed(true)}
        indexError={conn.indexError} locale={locale} t={t}
      />
      {showCurrentHarvest && harvestBanner}
      <AtlasWorkbench
        paneStatus={<>
          {!showCurrentHarvest && harvestBanner}
          {conn.connectionNotice && <p role="status" className="atlas-pane-connection-notice atlas-small">{conn.connectionNotice}</p>}
          <AtlasMapCoverageStatus
            scopedLiveHarvest={harvest.scopedLiveHarvest} liveAddressLoading={sel.liveAddressLoading} liveAddressError={sel.liveAddressError}
            liveScopeActive={harvest.liveScopeActive} showingLiveRun={showingLiveRun} dataMode={conn.dataMode} connected={conn.connected}
            data={conn.data} resultData={queryEngine.resultData} result={queryEngine.result}
            mappableCoordinateCount={queryEngine.mappableCoordinateCount} mappableLocationCount={queryEngine.mappableLocationCount}
            mappableJobCount={queryEngine.mappableJobCount} noPreciseLocationJobCount={queryEngine.noPreciseLocationJobCount}
            cityReferencesLength={queryEngine.cityReferences.length} cityReferenceJobCount={queryEngine.cityReferenceJobCount}
            hasUnlocatedPageItems={sel.unlocatedPageItems.length > 0} beginAddressEnrichment={sel.beginAddressEnrichment}
          />
        </>}
        detailKey={sel.readingRevision} mapFocusKey={sel.focus?.requestId} pickingOnMap={Boolean(sel.commuteHousing.pickingMode)}
        onCloseDetail={() => { sel.closeJob(); sel.setDetailReviewJobId(""); sel.setEnrichmentScope(null); }}
        active={active} layout={layout} modalSuspended={Boolean(commandOpen || harvest.authHubOpen || collectionOpen || settings || showingDiscovery)}
        hasDetail={Boolean((sel.selected && conn.data) || sel.detailReviewJobId || sel.enrichmentScope)} empty={conn.emptyIndex}
        map={
          <div className="atlas-map-column">
            <div className={`atlas-map-card ${theme}`}>
              <details className="atlas-view-fold">
                <summary>视图 · {filters.mode === "global" ? "全球" : "国内"} / {mapPresentation.mode === "flat" ? "2D" : "3D"}</summary>
                <AtlasMapToolbar mode={filters.mode} onModeChange={changeMapMode} viewMode={mapPresentation.mode} onViewChange={(m, animate) => { setMapPresentation({ mode: m, animate }); setRotating(false); }} rotating={rotating} onToggleRotation={() => setRotating(!rotating)} onReset={resetCamera} globalLabel={t("全球", "Global")} domesticLabel={t("国内", "China")} />
              </details>
              <div className="atlas-scene" ref={scene}>
                {effectiveMapAwake && (
                  <Suspense fallback={<div className="atlas-map-loading"><span className="atlas-map-loading-stack" aria-hidden="true"><i /><i /><i /></span><strong>正在准备地图</strong><small>岗位列表可先浏览，地图随后就绪。</small></div>}>
                    <AtlasMap resetRevision={mapKey} mode={filters.mode} basemap={visMeta.resolvedBasemap} buckets={queryEngine.locatedBuckets} cityReferences={queryEngine.cityReferences} onSelectCityReference={queryEngine.pickPrecision} geometry={queryEngine.result ? queryEngine.resultGeometry : undefined} framingKey={queryEngine.selectionKey} bounds={queryEngine.displayFrame?.bounds} boundsMaxZoom={queryEngine.displayFrame?.maxZoom} adminBoundary={filters.adminBoundary} selectedBucketId={queryEngine.bucket?.id} selectedRegionId={filters.mode === "domestic" ? filters.chinaFilter.selectedProvince?.mapId : filters.region || filters.country || undefined} initialView={camera.current} focus={sel.focus} selectedJobId={sel.selectedId} onUserLocationChange={sel.handleUserLocationFixChange} nearbyCompanies={sel.nearbyCompanies} selectedNearbyCompanyId={sel.selectedNearbyCompanyId} radarCenter={resolvedRadarCenter} focusNearbyCompany={sel.focusNearbyCompany} onSelectNearbyCompany={sel.handleSelectNearbyCompany} onHarvestNearbyCompanyJobs={handleHarvestNearbyCompanyJobs} onSearchNearbyCompanyJobs={handleSearchNearbyCompanyJobs} onScanViewportArea={sel.handleScanViewportArea} commuteOverlay={commuteMap.stableCommuteOverlay} onPickMapCoordinate={commuteMap.handleMapPickCoordinate} onSelectHousingCandidate={commuteMap.handleMapSelectHousingCandidate} onSelectSweetSpot={commuteMap.handleMapSelectSweetSpot} visual={mapVisual} onViewChange={visMeta.handleMapViewChange} onPick={setBucket} onActivateBucket={sel.activateMapBucket} onCountry={handleMapCountry} onError={handleMapError} />
                  </Suspense>
                )}
                {!queryEngine.querying && !harvest.sourceSearching && !conn.connecting && !queryEngine.locatedBuckets.length && !queryEngine.cityReferences.length && !sel.nearbyCompanies.length && !(sel.activeRadarTarget && sel.activeRadarTarget.source !== "ip") && (queryEngine.result?.totalJobs ?? 0) > 0 && (
                  <div className={`atlas-map-empty-overlay ${theme}`} role="status"><AtlasIllustration kind="discovery" interactive={false} /><strong>暂无可验证办公地址</strong><span>当前 {queryEngine.result?.totalJobs.toLocaleString()} 个匹配岗位暂无可绘制的办公地点。</span>{filters.text.trim() && <button type="button" onClick={() => filters.setText("")}><Search size={13} />扩大到全部关键词结果</button>}{conn.connected && conn.dataMode === "live" && sel.unlocatedPageItems.length > 0 && <button type="button" onClick={sel.beginAddressEnrichment}><MapPin size={13} />补全当前页办公地点</button>}<small>有来源或本人核对的办公坐标后，可点击地图点查看岗位。</small></div>
                )}
              </div>
              {mapError && <div role="alert" className="atlas-render-error">三维地图暂不可用：{mapError}。岗位列表仍可使用。<button onClick={() => { setMapKey((k) => k + 1); setMapError(""); }}>重试</button></div>}
            </div>
            <div className="atlas-map-footer">
              <AtlasPrecisionStrip total={queryEngine.result?.totalJobs} grades={queryEngine.grades} selected={queryEngine.levelPick} onSelect={queryEngine.pickPrecision} />
              {(queryEngine.mappableLocationCount > 0 || queryEngine.cityReferences.length > 0) ? <small className="atlas-map-coordinate-note" aria-label="地图坐标统计">当前结果含 {queryEngine.mappableCoordinateCount} 个真实坐标，承载 {queryEngine.mappableLocationCount} 个来源地址、{queryEngine.mappableJobCount} 个岗位{queryEngine.cityReferences.length > 0 ? `；另有 ${queryEngine.cityReferences.length} 个城市分布参考，覆盖 ${queryEngine.cityReferenceJobCount} 个岗位（城市估算非办公地址）` : ""}。地图标记按视角聚合，点击可逐个选择。</small> : <small className="atlas-map-coordinate-note" aria-hidden="true">{"\u00a0"}</small>}
            </div>
          </div>
        }
        jobs={
          <AtlasResultsAsidePane
            resultsScrollRef={resultsScrollRef} jobListRef={jobListRef}
            effectiveFiltersAwake={effectiveFiltersAwake} effectiveRowsAwake={effectiveRowsAwake}
            showLiveCardList={showLiveCardList} liveCardResults={liveCardResults}
            activeLiveHarvest={activeLiveHarvest} scopedLiveHarvest={harvest.scopedLiveHarvest}
            liveHarvest={harvest.liveHarvest} liveHarvestQuery={harvest.liveHarvestQuery}
            liveScopeActive={harvest.liveScopeActive} preferLiveResults={harvest.preferLiveResults}
            setPreferLiveResults={harvest.setPreferLiveResults} liveCommitStats={harvest.liveCommitStats}
            showHarvestStatus={showHarvestStatus} harvestStage={harvest.harvestStage}
            harvestRecovery={harvest.harvestRecovery} canActOnHarvestRecovery={harvest.canActOnHarvestRecovery}
            discardHarvestRecovery={harvest.discardHarvestRecovery} sourceSearching={harvest.sourceSearching}
            stoppingHarvest={harvest.stoppingHarvest} querying={queryEngine.querying}
            data={conn.data} resultData={queryEngine.resultData} result={queryEngine.result}
            listPage={queryEngine.listPage} listIdentity={queryEngine.listIdentity} listResultIdentity={queryEngine.listResultIdentity}
            visibleItems={sel.visibleItems} pageIndex={queryEngine.pageIndex} setPageIndex={queryEngine.setPageIndex}
            bucket={queryEngine.bucket} setBucket={setBucket} cityPick={queryEngine.cityPick} levelPick={queryEngine.levelPick}
            clearPrecisionPick={() => queryEngine.setPrecisionPick(undefined)}
            mappableCoordinateCount={queryEngine.mappableCoordinateCount} mappableLocationCount={queryEngine.mappableLocationCount}
            mappableJobCount={queryEngine.mappableJobCount} cityReferencesLength={queryEngine.cityReferences.length}
            cityReferenceJobCount={queryEngine.cityReferenceJobCount} penetratedCount={queryEngine.penetratedCount}
            broaderCounts={queryEngine.broaderCounts} selectedId={sel.selectedId} selectedJobTitle={sel.selected?.job.title.value}
            presentListing={queryEngine.presentListing} stableCommuteBadges={commuteMap.stableCommuteBadges}
            commuteHousing={sel.commuteHousing} filters={filters} foreignOrigins={visMeta.foreignOrigins}
            foreignFilterMissingControllerEvidence={visMeta.foreignFilterMissingControllerEvidence} coverage={visMeta.coverage}
            colors={colors} anchor={anchor} latitude={latitude} longitude={longitude}
            backgroundEnrichment={backgroundEnrichment} activeRadarTarget={sel.activeRadarTarget}
            userLocationFix={userLocationFix} nearbyCompanies={sel.nearbyCompanies} nearbyIndexedBuckets={sel.nearbyIndexedBuckets}
            nearbyLoading={sel.nearbyLoading} nearbyError={sel.nearbyError} nearbyRadiusMeters={nearbyRadiusMeters}
            nearbyRadarCollapsed={sel.nearbyRadarCollapsed} selectedNearbyCompanyId={sel.selectedNearbyCompanyId}
            anchorSyncedToFix={sel.anchorSyncedToFix} nearbySelection={nearbySelection} setNearbySelection={setNearbySelection}
            onToggleRadarCollapsed={() => sel.setNearbyRadarCollapsed((prev) => !prev)}
            onChangeRadarRadius={(nextRadius) => sel.setNearbyRadiusMeters(nextRadius)}
            onRefreshRadar={() => sel.setNearbyRefreshSeq((n) => n + 1)}
            onReturnToMyLocation={() => setScannedViewportCenter(null)}
            onUseFixAsJobAnchor={sel.useUserLocationAsJobAnchor}
            onSelectNearbyCompany={sel.handleSelectNearbyCompany}
            onFilterNearbyCompanyJobs={sel.handleFilterNearbyCompanyJobs}
            onHarvestNearbyCompanyJobs={handleHarvestNearbyCompanyJobs}
            onSelectIndexedNearbyBucket={sel.handleSelectIndexedNearbyBucket}
            toggleResumeMatch={toggleResumeMatch} resetFilters={resetFilters}
            onOpenHomeSettings={() => setSettings("home")} onOpenCollection={() => setCollectionOpen(true)}
            onOpenConnectionSettings={() => setSettings("connection")} onOpenPlatformSettings={() => setCommandSection("platforms")}
            onOpenOpportunitySources={onOpenOpportunitySources}
            searchLivePlatformsOnly={() => searchLivePlatformsOnly()} onLiveCaptureNow={onLiveCaptureNow}
            currentSearchPlan={harvest.currentSearchPlan} embeddedRecruitment={embeddedRecruitment}
            emptyIndex={conn.emptyIndex} dataLoading={conn.dataLoading || Boolean(conn.data?.jobs.length && !queryEngine.listPage && !queryEngine.queryError)} dataMode={conn.dataMode}
            connected={conn.connected} hasSearchableSources={harvest.searchableSources.length > 0}
            handleCardOpen={handleCardOpen} handleCardLocate={handleCardLocate} t={t}
          />
        }
        detail={
          <AtlasJobDetailPane
            active={active} agentConfig={agentConfig} enrichmentScope={sel.enrichmentScope} enrichmentBatchJobIds={sel.enrichmentBatchJobIds}
            detailReviewJobId={sel.detailReviewJobId} connected={conn.connected} dataMode={conn.dataMode}
            liveData={conn.liveData} data={conn.data} displayedData={queryEngine.displayedData}
            resultData={queryEngine.resultData} selected={sel.selected} selectedEvidence={sel.selectedEvidence}
            listItems={queryEngine.listItems} endpoint={conn.endpoint} token={conn.token}
            selectionKey={queryEngine.selectionKey} text={filters.text} originalCurrency={filters.originalCurrency}
            presentListing={queryEngine.presentListing} locationReview={sel.locationReview} officeReview={sel.officeReview}
            locationChoices={sel.locationChoices} locationSearch={sel.locationSearch} countryName={countryName}
            cancelOfficeFocus={sel.cancelOfficeFocus} abortSearch={() => searchAbort.current?.abort()}
            setEnrichmentScope={sel.setEnrichmentScope} setLiveData={conn.setLiveData} setDataMode={conn.setDataMode}
            setDetailReviewJobId={sel.setDetailReviewJobId} setSourcesOpen={setSourcesOpen}
            setOfficeFocusRequest={sel.setOfficeFocusRequest} setSourceSearchMessage={harvest.setSourceSearchMessage}
            setLocationReview={sel.setLocationReview} setOfficeReview={sel.setOfficeReview}
            openJob={sel.openJob} closeJob={sel.closeJob} locateJob={sel.locateJob} routeJob={sel.routeJob}
            chooseLocationCandidate={sel.chooseLocationCandidate}
          />
        }
      />
      {active && (!sel.selected || layout !== "narrow") && <AtlasSaveReceipt />}
      <AtlasCommandSettingsModal
        active={active} resumeIdentity={resumeIdentity} showingDiscovery={showingDiscovery}
        closeDiscovery={() => setDiscoveryOpen(false)} discoveryCriteria={discoveryCriteria}
        discoveredCompany={discoveredCompany} setDiscoveredCompany={setDiscoveredCompany}
        settings={settings} setSettings={setSettings} basemapId={basemapId} setBasemapId={setBasemapId}
        setMapError={setMapError} endpoint={conn.endpoint} token={conn.token} connecting={conn.connecting}
        connectionError={conn.connectionError} devAutoConnectSuppressed={conn.devAutoConnectSuppressed}
        restoreConnection={conn.restoreConnection} connect={conn.connect}
        changeConnection={(f, v) => conn.changeConnection(f, v, harvest.resetLiveHarvestState)}
        disconnect={() => conn.disconnect(harvest.resetLiveHarvestState)}
        retryIndexConnection={conn.retryIndexConnection} latitude={latitude} longitude={longitude}
        setLatitude={setLatitude} setLongitude={setLongitude} anchor={anchor} setAnchor={setAnchor}
        homeError={homeError} setHomeError={setHomeError} colors={colors} setColors={setColors}
        colorsMessage={colorsMessage} setColorsMessage={setColorsMessage} commandOpen={commandOpen}
        setCommandSection={setCommandSection} focusCommandSection={focusCommandSection}
        showRecruitmentAccounts={showRecruitmentAccounts} openHarvestLogin={harvest.openHarvestLogin}
        dataMode={conn.dataMode} setDataMode={conn.setDataMode}
        chooseDataMode={(m) => conn.chooseDataMode(m, harvest.resetLiveHarvestState)}
        dataLoading={conn.dataLoading} indexError={conn.indexError} indexState={conn.indexState}
        data={conn.data} liveData={conn.liveData} setLiveData={conn.setLiveData} localData={conn.localData}
        localError={conn.localError} localWarnings={conn.localWarnings} localLoading={conn.localLoading}
        setLocalReload={conn.setLocalReload} connected={conn.connected} reconciliationOpen={reconciliationOpen}
        setReconciliationOpen={setReconciliationOpen} sourcesOpen={sourcesOpen} setSourcesOpen={setSourcesOpen}
        onOpenOpportunitySources={onOpenOpportunitySources} onSaveOpportunity={onSaveOpportunity}
        filters={filters} countryOptions={visMeta.countryOptions} originOptions={visMeta.originOptions}
        foreignOrigins={visMeta.foreignOrigins} regions={visMeta.regions} computedMetadata={visMeta.computedMetadata}
        mapReferences={visMeta.mapReferences} backgroundEnrichment={backgroundEnrichment}
        harvestFailed={harvest.harvestFailed} harvestCancelled={harvest.harvestCancelled}
        sourceSearching={harvest.sourceSearching} stoppingHarvest={harvest.stoppingHarvest}
        activeLiveHarvest={activeLiveHarvest} harvestStage={harvest.harvestStage}
        mapError={mapError} querying={queryEngine.querying} result={queryEngine.result}
        mappableJobCount={queryEngine.mappableJobCount} mapLevel={mapZoom >= 10 ? "location" : "city"}
        intervenePlatforms={harvest.intervenePlatforms} embeddedRecruitment={embeddedRecruitment}
        canActOnHarvestRecovery={harvest.canActOnHarvestRecovery} harvestRecovery={harvest.harvestRecovery}
        searchAbort={searchAbort} selectedSearchSources={harvest.selectedSearchSources}
        platformReady={platformReady} platformCapabilityMessage={harvest.platformCapabilityMessage}
        platformDedicated={platformCapability?.dedicated} platformZhaopin={platformCapability?.zhaopin}
        currentSearchPlan={harvest.currentSearchPlan} cardReview={harvest.cardReview} setCardReview={harvest.setCardReview}
        searchConcurrency={harvest.searchConcurrency} searchDepth={harvest.searchDepth}
        searchProgress={harvest.searchProgress} cancelSourceSearch={harvest.cancelSourceSearch}
        sourceReview={harvest.sourceReview} setSourceReview={harvest.setSourceReview}
        showHarvestStatus={showHarvestStatus} sourceSearchMessage={harvest.sourceSearchMessage}
        setSourceSearchMessage={harvest.setSourceSearchMessage} sourceSearchError={harvest.sourceSearchError}
        setSourceSearchError={harvest.setSourceSearchError} matchingPageItems={sel.matchingPageItems}
        visibleItems={sel.visibleItems} bucket={queryEngine.bucket} beginAddressEnrichment={sel.beginAddressEnrichment}
        queryError={queryEngine.queryError} resetFilters={resetFilters}
        authHubOpen={harvest.authHubOpen} setAuthHubOpen={harvest.setAuthHubOpen} authHubProvider={harvest.authHubProvider}
        searchLivePlatformsOnly={searchLivePlatformsOnly} t={t}
      />
    </section>
    </AtlasCareerBridge>
  );
}
