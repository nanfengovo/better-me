import { memo, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MapPin, Scan, Search } from "lucide-react";
import type { FactBase, LlmConfig, ProjectedResume } from "@better-me/core";
import type { JobSearchItem, MapBucket, QueryOptions } from "@better-me/opportunities";
import { privateStorage } from "../lib/identity";
import {
  isSessionContinuityHydrated,
  patchSessionContinuity,
  readSessionContinuity,
  subscribeSessionContinuityHydrated,
} from "../lib/session-continuity";
import { recruitmentProviders } from "../lib/recruitment-accounts-client";
import type { HarvestProvider } from "./atlas/harvest-checkpoint";
import { resumeDiscoveryCriteria } from "../lib/resume-discovery-criteria";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { useUiPreferences } from "../lib/ui-preferences";
import type { OpportunitySeed } from "./OpportunityWorkspace";
import { countryName, initialColors } from "./atlas/atlas-filter-presets";
import { AtlasIllustration } from "./atlas/AtlasIllustration";
import { AtlasJobDetailPane } from "./atlas/AtlasJobDetailPane";
import { AtlasLiveHarvestResults } from "./atlas/AtlasLiveHarvestResults";
import { useCardPreview } from "./atlas/distribution-preview";
import { getDatasetIndex } from "./atlas/dataset-index";
import { AtlasPrecisionStrip } from "./atlas/AtlasPrecisionStrip";
import { AtlasPrimarySearchBar } from "./atlas/AtlasPrimarySearchBar";
import { AtlasSearchProgress } from "./atlas/AtlasSearchProgress";
import type { AtlasViewMode } from "./atlas/AtlasViewControls";
import { AtlasWorkbench } from "./atlas/AtlasWorkbench";
import { queryAtlasPage, type AtlasJobAction } from "./atlas/client";
import { requestDevJobIndex, type DevJobIndexBootstrap } from "./atlas/dev-index-bootstrap";
import { enrichNearbyCompaniesWithIndex, resolveNearbyOfficeScope } from "./atlas/nearby-company-radar";
import type { AtlasCamera } from "./atlas/prototypes/types";
import type { AtlasMapViewportProps } from "./atlas/AtlasMapViewport";
import { radarArea } from "./atlas/prototypes/radar-area";
import type { NearbyCompanyHit, UserGeolocationFix } from "./atlas/prototypes/user-location";
import { RecoverableModule } from "./atlas/RecoverableModule";
import { useAtlasPaneLayout } from "./atlas/use-atlas-pane-layout";
import { useBackgroundEnrichment } from "./atlas/use-background-enrichment";
import { AtlasCommandSettingsModal } from "./atlas/workspace/AtlasCommandSettingsModal";
import { AtlasResultsAsidePane } from "./atlas/workspace/AtlasResultsAsidePane";
import { IS_HAPPY_DOM_ENV } from "./atlas/workspace/AtlasVirtualizedJobRows";
import { useAtlasDeferredIdleQueue } from "./atlas/workspace/useAtlasDeferredIdleQueue";
import { requiresAnchor } from "./atlas/atlas-saved-filters";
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
import { AtlasCareerBridge, AtlasSaveReceipt } from "./atlas/AtlasCareerBridge";
import { AtlasScopeBar, AtlasScopeNotice } from "./atlas/AtlasScopeBar";
import { atlasSearchDraft } from "./atlas/atlas-journey";
import { useAtlasFocusRequest, useAtlasOpportunityFocus, useAtlasPersonalScope, type AtlasFocusRequest } from "./atlas/workspace/useAtlasPersonalScope";
import "./atlas/atlas-journey.css";
import "./atlas/distribution.css";
import "./atlas/atlas-job-cards.css";
import "./atlas/atlas-map-focus.css";
import "./atlas/atlas-reading.css";

const loadAtlasMap = () => import("./atlas/AtlasMapViewport");
const AtlasMap = memo(function AtlasMap({ workspace, ...props }: AtlasMapViewportProps & { workspace: React.RefObject<HTMLElement | null> }) {
  const preview = useCardPreview(workspace, props.cityReferences);
  return <RecoverableModule load={loadAtlasMap} componentProps={{ ...props, ...preview }} label="地图引擎" resetRevision={props.resetRevision} />;
});

type Props = {
  resumeIdentity?: string;
  active?: boolean;
  resume?: ProjectedResume | null;
  factBase?: FactBase | null;
  agentConfig?: LlmConfig;
  onAskAgentAboutHarvest?: (prompt: string) => void;
  onOpenJobSearch?: (initialDraft?: string) => void;
  focusOpportunity?: AtlasFocusRequest;
  onFocusOpportunityConsumed?: (requestId: string) => void;
  onViewOpportunity?: (opportunityId: string) => void;
  onViewOpportunities?: () => void;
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
  onOpenJobSearch, focusOpportunity, onFocusOpportunityConsumed, onViewOpportunity, onViewOpportunities,
  onSaveOpportunity,
  onAnalyze,
  onOpenOpportunitySources,
  devJobIndex = import.meta.env?.DEV === true || readRuntimeConnection() ? requestDevJobIndex : undefined,
}: Props) {
  const { t, theme, workspaceThemeId, locale } = useUiPreferences();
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
  const [savedAnchor, setAnchorState] = useState<QueryOptions["anchor"]>(() => {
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
  const reviewPlatform = useRef<HarvestProvider | undefined>(undefined);
  const commandOpen = commandSection !== null;
  const [collectionDialog, setCollectionDialog] = useState<
    { type: "default"; company?: NearbyCompanyHit } | { type: "platforms"; providers?: readonly HarvestProvider[] }
  >();
  const collectionCompany = collectionDialog?.type === "default" ? collectionDialog.company : undefined;
  const selectedProviders = collectionDialog?.type === "platforms" ? collectionDialog.providers : undefined;
  const collectionOpen = Boolean(collectionDialog);
  const setCollectionOpen = useCallback((open: boolean) => setCollectionDialog(open ? { type: "default" } : undefined), []);
  useEffect(() => { if (!active) { setSettings(null); setCollectionDialog(undefined); } }, [active]);

  const focusCommandSection = useCallback((section: "filters" | "platforms" | "status") => {
    const target = workspace.current?.querySelector<HTMLElement>(`dialog[open] #atlas-settings-${section}`);
    const platform = section === "platforms" && reviewPlatform.current
      ? target?.querySelector<HTMLElement>(`[data-platform-search="${reviewPlatform.current}"]`) : undefined;
    reviewPlatform.current = undefined;
    const focus = platform ?? target;
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView({ block: platform ? "center" : "start" });
  }, [workspace]);
  useEffect(() => { if (active && commandSection) focusCommandSection(commandSection); }, [active, commandSection, focusCommandSection]);

  const [selectedBucketId, setSelectedBucketId] = useState<string>();
  const setBucket = useCallback((value: MapBucket | null) => setSelectedBucketId(value?.id), []);
  const [nearbySelection, setNearbySelection] = useState<{ kind: "company" | "office"; id: string; label: string }>();
  const [userLocationFix, setUserLocationFix] = useState<UserGeolocationFix | null>(null);
  const [scannedViewportCenter, setScannedViewportCenter] = useState<{ longitude: number; latitude: number; label: string; placeLabel?: string; road?: string; district?: string; subdistrict?: string } | null>(null);
  const [nearbyRawCompanies, setNearbyRawCompanies] = useState<NearbyCompanyHit[]>([]);
  const [nearbyRadiusMeters, setNearbyRadiusMeters] = useState<number>(2_500);

  const [initialContinuity] = useState(() => readSessionContinuity()?.atlas);
  const atlasUserInteractedRef = useRef(false);
  const restoreCameraOnBootRef = useRef(Boolean(initialContinuity?.camera && !focusOpportunity));
  const pendingRestoreRef = useRef<{
    jobId?: string;
    pageIndex?: number;
    listScrollTop?: number;
    detailScrollTop?: number;
  } | null>(
    !focusOpportunity && initialContinuity && (
      initialContinuity.selectedId
      || (initialContinuity.pageIndex ?? 0) > 0
      || (initialContinuity.listScrollTop ?? 0) > 0
      || (initialContinuity.detailScrollTop ?? 0) > 0
    )
      ? {
          jobId: initialContinuity.selectedId || undefined,
          pageIndex: initialContinuity.pageIndex || undefined,
          listScrollTop: initialContinuity.listScrollTop || undefined,
          detailScrollTop: initialContinuity.detailScrollTop || undefined,
        }
      : null,
  );
  const [restoredDetailScroll, setRestoredDetailScroll] = useState<{ jobId: string; top: number } | undefined>(
    () =>
      !focusOpportunity && initialContinuity?.selectedId && (initialContinuity.detailScrollTop ?? 0) > 0
        ? { jobId: initialContinuity.selectedId, top: initialContinuity.detailScrollTop! }
        : undefined,
  );

  const [mapError, setMapError] = useState("");
  const [rotating, setRotating] = useState(false);
  const [mapPresentation, setMapPresentation] = useState<{ mode: AtlasViewMode; animate: boolean }>(() => ({
    mode: initialContinuity?.mapPresentationMode ?? "spatial",
    animate: false,
  }));
  const [layerMode, setLayerMode] = useState<"satellite" | "street" | "dark" | undefined>(
    () => initialContinuity?.layerMode,
  );
  const [mapKey, setMapKey] = useState(0);
  const [mapZoom, setMapZoom] = useState(() => initialContinuity?.camera?.zoom ?? 1.5);
  const camera = useRef<AtlasCamera | undefined>(focusOpportunity ? undefined : initialContinuity?.camera);
  const [basemapId, setBasemapId] = useState(() => initialContinuity?.basemapId ?? "auto");

  const { activeRef, mapInteractingRef, deferredMapIdleTasksRef, runWhenMapIdle } = useAtlasDeferredIdleQueue(active, scene, workspace);
  const filters = useAtlasFilterState({
    resume,
    factBase,
    theme,
    locale,
    t,
    initialContinuity: focusOpportunity ? undefined : initialContinuity?.filters,
  });
  const resetQuery = useCallback(() => {
    atlasUserInteractedRef.current = true;
    restoreCameraOnBootRef.current = false;
    pendingRestoreRef.current = null;
    setNearbySelection(undefined);
    setBucket(null);
    filters.resetCoreFilters();
  }, [filters, setBucket]);

  const connectionCallbacksRef = useRef({ onResetPanels: () => {}, onConnectedCleanup: () => {} });
  const directedView = useAtlasFocusRequest(active, focusOpportunity, onFocusOpportunityConsumed);
  const conn = useAtlasIndexConnection({
    temporaryLocal: directedView.temporaryLocal,
    active, devJobIndex, activeRef, mapInteractingRef, deferredMapIdleTasksRef, runWhenMapIdle, locationAbort,
    onResetConnectionPanels: () => connectionCallbacksRef.current.onResetPanels(),
    onConnectedCleanup: () => connectionCallbacksRef.current.onConnectedCleanup(),
    onOpenConnectionSettings: () => setSettings("connection"),
    onResetFilters: resetQuery,
  });

  // Radar sorting is a temporary view, never a home edit or a commute anchor.
  const radarSession = useMemo(() => ({
    endpoint: conn.endpoint, token: conn.token, mode: conn.dataMode, key: {},
  }).key, [conn.endpoint, conn.token, conn.dataMode]);
  const [temporarySort, setTemporarySort] = useState<{
    scope: object; anchor: NonNullable<QueryOptions["anchor"]>; savedRef?: string; viewport: boolean; label: string;
  }>();
  const useTemporaryAnchor = useCallback((value: QueryOptions["anchor"]) => {
    setTemporarySort(value ? { scope: radarSession, anchor: value, savedRef: savedAnchor?.ref,
      viewport: Boolean(scannedViewportCenter), label: scannedViewportCenter?.label ?? "当前定位" } : undefined);
  }, [radarSession, savedAnchor?.ref, scannedViewportCenter]);
  const temporary = active && temporarySort && temporarySort.scope === radarSession && temporarySort.savedRef === savedAnchor?.ref
    && requiresAnchor(filters) && (temporarySort.viewport || userLocationFix && userLocationFix.source !== "ip")
    ? temporarySort : undefined;
  const anchor = temporary?.anchor ?? savedAnchor;
  const { setSort, setDirection, setDistanceFilter, setMaxKm } = filters;
  useEffect(() => {
    if (!temporarySort || temporary) return;
    setTemporarySort(undefined);
    if (!savedAnchor) { setDistanceFilter(""); setMaxKm(""); }
    if (temporarySort.scope !== radarSession || !active || (!temporarySort.viewport && !userLocationFix)) {
      setSort("relevance"); setDirection("desc");
    }
  }, [temporarySort, temporary, savedAnchor, active, radarSession, userLocationFix, setDistanceFilter, setMaxKm, setSort, setDirection]);

  const visMeta = useAtlasVisualAndMetadataState({
    active, dataMode: conn.dataMode, connected: conn.connected, endpoint: conn.endpoint, token: conn.token,
    liveData: conn.liveData, data: conn.data, publicationNow: conn.publicationNow, publishLiveSnapshot: conn.publishLiveSnapshot,
    runWhenMapIdle, anchor, filters, basemapId, setRotating, setMapPresentation, mapZoom, setMapZoom, camera,
  });

  const harvestClearRef = useRef(() => {});
  const harvest = useAtlasHarvestController({
    active, endpoint: conn.endpoint, token: conn.token, connected: conn.connected,
    dataMode: conn.baseDataMode, setDataMode: conn.setDataMode, liveData: conn.liveData, data: conn.baseData,
    publishLiveSnapshot: conn.publishLiveSnapshot,
    mode: filters.mode, setMode: filters.setMode, text: filters.text, setText: filters.setText,
    country: filters.country, setCountry: filters.setCountry, region: filters.region, setRegion: filters.setRegion,
    regionText: filters.regionText, setRegionText: filters.setRegionText,
    chinaSelection: filters.chinaSelection, setChinaSelection: filters.setChinaSelection,
    chinaFilter: filters.chinaFilter, regions: visMeta.regions, commandOpen, collectionOpen, collectionKeyword: collectionCompany?.searchKeyword,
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

  const scope = useAtlasPersonalScope({
    active, conn, filters, resume, factBase, resumeIdentity, focus: directedView.focus,
  });
  const resetFilters = () => { directedView.clear(); queryEngine.setPrecisionPick(undefined); resetQuery(); };
  const focusing = Boolean(scope.focus);
  useEffect(() => { if (focusing) setCollectionDialog(undefined); }, [focusing]);
  const mapMode = focusing ? "global" : filters.mode;
  const liveScopeActive = !focusing && harvest.liveScopeActive;
  const queryEngine = useAtlasSearchQueryEngine({
    data: conn.data, dataMode: conn.dataMode, endpoint: conn.endpoint, token: conn.token,
    publicationNow: conn.publicationNow, hasBaselinePreview: conn.hasBaselinePreview,
    anchor, colors, mapReferences: visMeta.mapReferences, filters, foreignOrigins: visMeta.foreignOrigins,
    liveScopeActive, liveIndexJobIds: harvest.liveIndexJobIds,
    nearbySelection: focusing ? undefined : nearbySelection, nearbyScope, selectedBucketId: focusing ? undefined : selectedBucketId, setSelectedBucketId,
    personalJobIds: scope.jobIds, focusJobIds: scope.linked, userLocationFix,
    adminBoundary: focusing ? null : filters.adminBoundary, chinaFilter: filters.chinaFilter,
    activeRef, mapInteractingRef, deferredMapIdleTasksRef, runWhenMapIdle,
  });

  const activeLiveHarvest = liveScopeActive && !queryEngine.bucket && !nearbySelection ? harvest.scopedLiveHarvest : null;
  const showLiveCardList = Boolean(activeLiveHarvest && !harvest.liveIndexJobIds.length && !filters.searchFilterCount && scope.jobIds === undefined);
  const showingLiveRun = Boolean(activeLiveHarvest);
  const requestedProviders = activeLiveHarvest?.query.requestedProviders;
  const requestPlatformRefresh = useCallback(() => {
    if (readRuntimeConnection()?.mode === "docker") {
      setCommandSection("platforms");
      return;
    }
    setCollectionDialog({ type: "platforms", providers: requestedProviders });
  }, [requestedProviders]);

  const sel = useAtlasSelectionAndRadar({
    active, locale, connected: conn.connected, dataMode: conn.dataMode, endpoint: conn.endpoint, token: conn.token,
    liveData: conn.liveData, data: conn.data, displayedData: queryEngine.displayedData, resultData: queryEngine.resultData,
    rawResult: queryEngine.rawResult, result: queryEngine.result, listPage: queryEngine.listPage,
    listItems: queryEngine.listItems, listIdentity: queryEngine.listIdentity, listResultIdentity: queryEngine.listResultIdentity,
    selectionKey: queryEngine.selectionKey, effectiveSelectedJobIds: queryEngine.effectiveSelectedJobIds,
    selectedLocationIds: queryEngine.selectedLocationIds,
    query: queryEngine.query, queryOptions: queryEngine.queryOptions, queryIdentity: queryEngine.queryIdentity,
    locatedBuckets: queryEngine.locatedBuckets, mappableJobIds: queryEngine.mappableJobIds,
    mappableJobCount: queryEngine.mappableJobCount, noPreciseLocationJobCount: queryEngine.noPreciseLocationJobCount,
    liveIndexJobIds: harvest.liveIndexJobIds, scopedMatchingCards: harvest.scopedCards?.matching,
    showingLiveRun, sourceSearching: harvest.sourceSearching, querying: queryEngine.querying, showLiveCardList, focusing, distanceJobCount: queryEngine.distanceJobCount,
    anchor: savedAnchor, setAnchor, setLatitude, setLongitude, setSort, setDirection,
    radarSession, radarAnchor: anchor, setRadarAnchor: useTemporaryAnchor,
    setRotating, setBucket, setPreferLiveResults: harvest.setPreferLiveResults, setCommandSection,
    setSourceSearchMessage: harvest.setSourceSearchMessage, setSourceSearchError: harvest.setSourceSearchError,
    clearNarrowRoleFilters: filters.clearNarrowRoleFilters, searchSourceJobs: harvest.searchSourceJobs,
    onSaveOpportunity, onAnalyze: action => onAnalyze(scope.saved.forAnalysis(action)),
    commuteState: queryEngine.commuteState, mapReferences: visMeta.mapReferences, locationAbort,
    sceneRef: scene, workspaceRef: workspace, userLocationFix, setUserLocationFix,
    nearbySelection, setNearbySelection, nearbyRawCompanies, setNearbyRawCompanies,
    nearbyRadiusMeters, setNearbyRadiusMeters, scannedViewportCenter, setScannedViewportCenter,
  });

  useAtlasOpportunityFocus(scope, queryEngine, sel, conn, active);
  harvestClearRef.current = () => { directedView.clear(); queryEngine.setPrecisionPick(undefined); setNearbySelection(undefined); sel.setEnrichmentScope(null); setBucket(null); };
  connectionCallbacksRef.current = {
    onResetPanels: () => {
      harvest.cancelSourceSearch();
      setSourcesOpen(false); setReconciliationOpen(false);
      harvest.setSourceReview(undefined); harvest.setCardReview(undefined);
      sel.setLocationReview(undefined); sel.setLocationSearch(undefined);
    },
    onConnectedCleanup: () => {
      if (directedView.temporaryLocal) return;
      if (queryEngine.queryError) queryEngine.retryQuery();
      if (!pendingRestoreRef.current?.jobId) sel.setSelectedId("");
      setSettings(null);
      harvest.setSourceSearchMessage(""); harvest.setSourceSearchError("");
    },
  };

  useEffect(() => {
    if (!focusOpportunity) return;
    restoreCameraOnBootRef.current = false;
    pendingRestoreRef.current = null;
  }, [focusOpportunity]);

  const [continuityHydrateTick, setContinuityHydrateTick] = useState(0);
  const atlasContinuityMountedRef = useRef(false);
  useEffect(() => {
    return subscribeSessionContinuityHydrated((snapshot) => {
      if (atlasUserInteractedRef.current || focusing || !snapshot.atlas) return;
      const saved = snapshot.atlas;
      if (saved.filters) filters.applyContinuityFilters(saved.filters);
      if (saved.mapPresentationMode) {
        setMapPresentation({ mode: saved.mapPresentationMode, animate: false });
      }
      if (saved.layerMode) setLayerMode(saved.layerMode);
      if (saved.basemapId) setBasemapId(saved.basemapId);
      if (saved.camera) {
        camera.current = saved.camera;
        setMapZoom(saved.camera.zoom);
        restoreCameraOnBootRef.current = true;
        setMapKey((k) => k + 1);
      }
      if (saved.selectedId || (saved.pageIndex ?? 0) > 0 || (saved.listScrollTop ?? 0) > 0 || (saved.detailScrollTop ?? 0) > 0) {
        pendingRestoreRef.current = {
          jobId: saved.selectedId || undefined,
          pageIndex: saved.pageIndex || undefined,
          listScrollTop: saved.listScrollTop || undefined,
          detailScrollTop: saved.detailScrollTop || undefined,
        };
        if (saved.selectedId && (saved.detailScrollTop ?? 0) > 0) {
          setRestoredDetailScroll({ jobId: saved.selectedId, top: saved.detailScrollTop! });
        }
      }
      setContinuityHydrateTick((tick) => tick + 1);
    });
  }, [focusing, filters]);

  const { setPageIndex: setQueryPageIndex } = queryEngine;
  const { openJob: openRestoredJob } = sel;
  useEffect(() => {
    const pending = pendingRestoreRef.current;
    if (!pending || !active || focusing || conn.connecting || queryEngine.querying) return;
    if (!conn.data || queryEngine.resultData !== conn.data) return;
    if (conn.restoreConnection && conn.dataMode !== "live") return;
    if (pending.pageIndex && pending.pageIndex > 0 && queryEngine.pageIndex === 0) {
      const targetPage = pending.pageIndex;
      pending.pageIndex = undefined;
      setQueryPageIndex(targetPage);
      return;
    }
    if (pending.listScrollTop && pending.listScrollTop > 0 && resultsScrollRef.current) {
      const targetTop = pending.listScrollTop;
      pending.listScrollTop = undefined;
      const scroller = resultsScrollRef.current;
      requestAnimationFrame(() => { scroller.scrollTop = targetTop; });
    }
    if (!pending.jobId) {
      pendingRestoreRef.current = null;
      return;
    }
    const targetJobId = pending.jobId;
    const onPage = sel.visibleItems.find((item) => item.job.id === targetJobId);
    if (onPage) {
      pending.jobId = undefined;
      pendingRestoreRef.current = null;
      openRestoredJob(onPage);
      return;
    }
    if (!getDatasetIndex(conn.data).getJobs().has(targetJobId)) {
      pending.jobId = undefined;
      pendingRestoreRef.current = null;
      return;
    }
    const abort = new AbortController();
    void queryAtlasPage(
      conn.data,
      { ...queryEngine.query, jobIds: [targetJobId], page: { limit: 1 } },
      queryEngine.queryOptions,
      { signal: abort.signal, selectedJobIds: [targetJobId] },
    ).then(({ page }) => {
      if (abort.signal.aborted) return;
      const item = page.items.find((entry) => entry.job.id === targetJobId);
      if (pendingRestoreRef.current?.jobId === targetJobId) {
        pendingRestoreRef.current.jobId = undefined;
        pendingRestoreRef.current = null;
      }
      if (item) openRestoredJob(item);
    }).catch(() => {
      if (!abort.signal.aborted && pendingRestoreRef.current?.jobId === targetJobId) {
        pendingRestoreRef.current.jobId = undefined;
        pendingRestoreRef.current = null;
      }
    });
    return () => abort.abort();
  }, [
    active, focusing, conn.connecting, conn.data, conn.dataMode, conn.restoreConnection,
    queryEngine.querying, queryEngine.resultData, queryEngine.pageIndex, queryEngine.query, queryEngine.queryOptions,
    sel.visibleItems, setQueryPageIndex, openRestoredJob, continuityHydrateTick,
  ]);

  useEffect(() => {
    if (focusing) return;
    if (!atlasContinuityMountedRef.current) {
      atlasContinuityMountedRef.current = true;
      return;
    }
    patchSessionContinuity("atlas", {
      filters: filters.continuityFiltersSnapshot,
      mapPresentationMode: mapPresentation.mode,
      ...(layerMode ? { layerMode } : {}),
      basemapId,
      ...(!pendingRestoreRef.current?.jobId ? { selectedId: sel.selectedId } : {}),
      ...(!pendingRestoreRef.current?.pageIndex ? { pageIndex: queryEngine.pageIndex } : {}),
    });
  }, [
    focusing,
    filters.continuityFiltersSnapshot,
    mapPresentation.mode,
    layerMode,
    basemapId,
    sel.selectedId,
    queryEngine.pageIndex,
  ]);

  useEffect(() => {
    const scroller = resultsScrollRef.current;
    if (!scroller || !active || focusing) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      if (timer) clearTimeout(timer);
      const top = Math.max(0, Math.round(scroller.scrollTop));
      timer = setTimeout(() => {
        timer = undefined;
        patchSessionContinuity("atlas", { listScrollTop: top });
      }, 220);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (timer) clearTimeout(timer);
    };
  }, [active, focusing]);

  const backgroundEnrichment = useBackgroundEnrichment({
    endpoint: conn.endpoint, token: conn.token, enabled: active && conn.connected && conn.dataMode === "live",
    currentRevision: conn.liveData?.revision, onSnapshot: conn.publishLiveSnapshot,
  });

  function resetCamera() { atlasUserInteractedRef.current = true; restoreCameraOnBootRef.current = false; camera.current = undefined; sel.setFocus(undefined); setMapZoom(filters.mode === "global" ? 1.65 : 3.1); setMapKey((k) => k + 1); setMapError(""); }
  function changeMapMode(next: "global" | "domestic") {
    atlasUserInteractedRef.current = true;
    restoreCameraOnBootRef.current = false;
    camera.current = undefined; sel.setFocus(undefined);
    if (next === "domestic" && filters.mncView === "overseas") filters.setMncView("");
    setMapPresentation({ mode: next === "domestic" ? "flat" : "spatial", animate: false });
    setRotating(false);
    filters.setMode(next);
    setMapZoom(next === "global" ? 1.65 : 3.1); setMapKey((k) => k + 1);
    filters.setCountry(""); filters.setRegion(""); filters.setRegionText(""); setMapError("");
  }

  const openIndexedLiveCardRef = useRef(sel.openIndexedLiveCard); openIndexedLiveCardRef.current = sel.openIndexedLiveCard;
  const handleOpenIndexedLiveCard = useCallback((url: string) => openIndexedLiveCardRef.current(url), []);
  const liveCardResults = activeLiveHarvest && (
    <section ref={liveCardsRegion} tabIndex={-1} aria-label="本轮原站卡片">
      <AtlasLiveHarvestResults view={activeLiveHarvest} compactHeading indexedUrls={harvest.indexedLiveUrls} onOpenIndexedJob={handleOpenIndexedLiveCard}
        busy={harvest.sourceSearching && !harvest.harvestFailed && harvest.harvestStage?.stage !== "completed"
          && (!activeLiveHarvest.providers.length || activeLiveHarvest.providers.some((p) => p.status === "queued" || p.status === "running"))}
        onRetryProvider={harvest.sourceSearching || harvest.stoppingHarvest || conn.connecting ? undefined
          : provider => setCollectionDialog({ type: "platforms", providers: [provider] })}
        onReviewProvider={provider => {
          const account = recruitmentProviders.find(item => item === provider);
          if (harvest.embeddedRecruitment && account) harvest.showRecruitmentAccounts(account);
          else {
            reviewPlatform.current = provider;
            setCommandSection("platforms");
          }
        }} />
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
  const handleCardOpen = useCallback((item: JobSearchItem) => {
    atlasUserInteractedRef.current = true;
    pendingRestoreRef.current = null;
    setRestoredDetailScroll(undefined);
    openJobRef.current(item);
  }, []);
  const handleCardLocate = useCallback((item: JobSearchItem) => {
    atlasUserInteractedRef.current = true;
    pendingRestoreRef.current = null;
    restoreCameraOnBootRef.current = false;
    void locateJobRef.current(item);
  }, []);
  const handlePersistedMapViewChange = useCallback((view: AtlasCamera & { bounds: [number, number, number, number] }) => {
    visMeta.handleMapViewChange(view);
    if (!focusing && (isSessionContinuityHydrated() || atlasUserInteractedRef.current)) {
      patchSessionContinuity("atlas", {
        camera: {
          zoom: view.zoom,
          center: [view.center[0], view.center[1]],
          pitch: view.pitch,
          bearing: view.bearing,
        },
      });
    }
  }, [visMeta, focusing]);
  const handleLayerModeChange = useCallback((next: "satellite" | "street" | "dark") => {
    atlasUserInteractedRef.current = true;
    setLayerMode(next);
  }, []);
  const handleDetailScrollTopChange = useCallback((scrollTop: number) => {
    if (!focusing) patchSessionContinuity("atlas", { detailScrollTop: scrollTop });
  }, [focusing]);

  const commuteMap = useStableCommuteMapBindings(sel.commuteHousing);
  const selectedOfficeId = queryEngine.bucket
    ? queryEngine.bucket.jobIds.includes(sel.selectedId) && queryEngine.bucket.locationIds.length === 1 ? queryEngine.bucket.locationIds[0] : undefined
    : sel.focus?.jobId === sel.selectedId ? sel.focus.locationId : undefined;
  const scopedOfficeId = sel.selected?.locations.find(location => location.id === selectedOfficeId)?.id;
  const matchingOfficeJobs = queryEngine.bucket?.jobCount;
  const { activeAnchor, housingCandidates, scopedL2Quotes } = sel.commuteHousing;
  const officeContext = useMemo(() => {
    if (!active || !scopedOfficeId || !conn.data || queryEngine.resultData !== conn.data) return;
    const index = getDatasetIndex(conn.data);
    const job = index.getJobs().get(sel.selectedId), location = index.getLocations().get(scopedOfficeId);
    if (!job || job.workMode === "remote" || !job.locationIds.includes(scopedOfficeId) || location?.kind !== "office") return;
    return { location, dataset: conn.data, companyId: job.companyId, matchingJobs: matchingOfficeJobs, anchor: activeAnchor,
      housing: housingCandidates, route: scopedL2Quotes.get(scopedOfficeId), onSetOrigin: () => setSettings("home") };
  }, [active, scopedOfficeId, conn.data, queryEngine.resultData, sel.selectedId, matchingOfficeJobs, activeAnchor, housingCandidates, scopedL2Quotes]);
  const mapVisual = useMemo(() => ({
    viewMode: mapPresentation.mode,
    ...(layerMode ? { layerMode } : {}),
    animateViewChange: mapPresentation.animate && !visMeta.perfLite,
    autoRotate: rotating && !harvest.sourceSearching && !visMeta.perfLite, maxDpr: visMeta.perfLite || visMeta.softwareWebGl ? 1 : 1.15,
    pedestal: !visMeta.perfLite, entrance: !visMeta.perfLite && !visMeta.softwareWebGl, theme, workspaceThemeId,
  }), [mapPresentation.animate, mapPresentation.mode, layerMode, visMeta.perfLite, rotating, visMeta.softwareWebGl, harvest.sourceSearching, theme, workspaceThemeId]);
  const [reframe, setReframe] = useState(0);
  const radarVisible = !focusing && !showLiveCardList && !sel.nearbyRadarCollapsed;
  const resolvedRadarCenter = useMemo(() => {
    const target = sel.activeRadarTarget;
    if (!radarVisible || !target || target.source === "ip") return;
    return { longitude: target.longitude, latitude: target.latitude, label: target.label, origin: target.origin, radiusMeters: nearbyRadiusMeters };
  }, [radarVisible, sel.activeRadarTarget, nearbyRadiusMeters]);
  const radarBounds = useMemo(() => radarArea(resolvedRadarCenter)?.bounds, [resolvedRadarCenter]);
  // A fresh explicit scan should move the camera. Passive position changes
  // should update the ring without fighting a user's pan.
  const framingKey = resolvedRadarCenter
    ? `radar-${nearbyRadiusMeters}-${scannedViewportCenter ? `${scannedViewportCenter.longitude},${scannedViewportCenter.latitude}` : "gps"}`
    : `${queryEngine.selectionKey}|${reframe}`;
  const reframeJobs = () => {
    atlasUserInteractedRef.current = true;
    restoreCameraOnBootRef.current = false;
    if (resolvedRadarCenter) sel.setNearbyRadarCollapsed(true);
    setRotating(false);
    sel.setFocus(undefined);
    setReframe(n => n + 1);
  };

  const handleMapCountry = useCallback((pick: { id: string; countryCode?: string }) => {
    resolveCountryPickAction(filters.mode, pick, filters.setChinaSelection, harvest.setSourceSearchMessage, (code) => {
      filters.setCountry(code); filters.setRegion(""); filters.setRegionText("");
    });
  }, [filters, harvest]);
  const handleMapError = useCallback((error: Error) => setMapError(error.message), []);
  const [jobsRequest, setJobsRequest] = useState(0);
  function showNearbyJobs(company: NearbyCompanyHit) {
    if (!sel.handleFilterNearbyCompanyJobs(company)) return;
    sel.closeJob();
    sel.setDetailReviewJobId("");
    sel.setEnrichmentScope(null);
    setJobsRequest(value => value + 1);
  }
  const nearbyFilterRef = useRef(showNearbyJobs);
  nearbyFilterRef.current = showNearbyJobs;
  const handleHarvestNearbyCompanyJobs = useCallback((company: NearbyCompanyHit) => {
    setCollectionDialog({ type: "default", company });
  }, []);
  const handleSearchNearbyCompanyJobs = useCallback((company: NearbyCompanyHit) => {
    if (company.officeJobs?.jobIds.length) nearbyFilterRef.current(company);
    else handleHarvestNearbyCompanyJobs(company);
  }, [handleHarvestNearbyCompanyJobs]);

  const recoveryPhase = harvest.harvestRecovery.state.phase;
  const checkingRecovery = conn.connected && conn.baseDataMode === "live" && !harvest.sourceSearching
    && (recoveryPhase === "idle" || recoveryPhase === "checking")
    && (collectionDialog?.type === "platforms" || harvest.effectiveChannel !== "configured");
  const submitCollection = async () => {
    if (!collectionDialog || !active || focusing || conn.dataMode !== "live" || checkingRecovery || harvest.sourceSearching || harvest.stoppingHarvest || conn.connecting) return;
    if (collectionDialog.type === "platforms") return harvest.searchLivePlatformsOnly(undefined, selectedProviders);
    if (collectionCompany) return sel.harvestNearbyCompanyJobs(collectionCompany);
    return harvest.searchSourceJobs();
  };
  const searchSourceJobsRef = useRef(submitCollection); searchSourceJobsRef.current = submitCollection;
  const retryIndexConnectionRef = useRef(conn.retryIndexConnection); retryIndexConnectionRef.current = conn.retryIndexConnection;
  const handleSearchSourceJobs = useCallback(() => searchSourceJobsRef.current(), []);
  const handleRetryConnection = useCallback(() => retryIndexConnectionRef.current(), []);
  const collectionRegionLabel = useMemo(() => [harvest.currentSearchPlan.platform.regionText, harvest.currentSearchPlan.district].filter(Boolean).join(" / "), [harvest.currentSearchPlan.platform.regionText, harvest.currentSearchPlan.district]);

  const { embeddedRecruitment, platformReady, platformCapability, showRecruitmentAccounts } = harvest;
  const onLiveCaptureNow = (platformReady || !platformCapability) && filters.text.trim()
    ? embeddedRecruitment && !platformReady ? () => showRecruitmentAccounts() : requestPlatformRefresh
    : undefined;

  const showConfiguredProgress = Boolean(harvest.searchProgress || harvest.sourceSearching
    && (!showCurrentHarvest || harvest.harvestStage?.stage === "completed"));
  const harvestBanner = showHarvestStatus && (
    <AtlasTopHarvestBanners
      active={active} agentConfig={agentConfig} onAskAgentAboutHarvest={onAskAgentAboutHarvest}
      allowVisualFallback={harvest.allowVisualFallback} setAllowVisualFallback={harvest.setAllowVisualFallback}
      harvestStage={harvest.harvestStage} liveHarvest={harvest.liveHarvest} activeLiveHarvest={activeLiveHarvest}
      harvestImportFailures={harvest.harvestImportFailures} failureMessage={harvest.harvestFailureMessage}
      sourceSearching={harvest.sourceSearching} harvestCancelled={harvest.harvestCancelled} harvestFailed={harvest.harvestFailed}
      cancelSourceSearch={showConfiguredProgress ? undefined : harvest.cancelSourceSearch} embeddedRecruitment={embeddedRecruitment} openHarvestLogin={harvest.openHarvestLogin}
      canActOnHarvestRecovery={harvest.canActOnHarvestRecovery} harvestRecovery={harvest.harvestRecovery} discardHarvestRecovery={harvest.discardHarvestRecovery}
      addressCoverage={sel.addressCoverage} canReviewLiveAddresses={sel.canReviewLiveAddresses} liveAddressLoading={sel.liveAddressLoading}
      beginLiveAddressEnrichment={sel.beginLiveAddressEnrichment} openLiveCards={openLiveCards}
    />
  );

  const openSearch = onOpenJobSearch && (() => onOpenJobSearch(atlasSearchDraft({
    text: filters.text,
    region: filters.mode === "domestic" ? [filters.chinaFilter.selectedProvince?.name,
      filters.chinaFilter.selectedCity?.name, filters.chinaFilter.selectedDistrict?.name].filter(Boolean).join(" ") || "国内"
      : [filters.country ? countryName(filters.country) : "", filters.regionText.trim() || visMeta.regions.find(entry => entry.id === filters.region)?.label].filter(Boolean).join(" "),
    preferences: filters.activeFilterPills.filter(pill => !["distance", "salaryRange", "source", "aiPenetrated"].includes(pill.key)).map(pill => pill.label),
    salaryMin: filters.salaryMin, salaryMax: filters.salaryMax,
  })));
  // Escape belongs to the innermost open UI. Leave city selection intact while reading a JD.
  const citySelectionActive = Boolean(active && queryEngine.cityPick && !sel.selected && !sel.detailReviewJobId &&
    !sel.enrichmentScope && !commandOpen && !harvest.authHubOpen && !collectionOpen && !settings && !showingDiscovery);
  const { setPrecisionPick } = queryEngine;
  useEffect(() => {
    if (!citySelectionActive) return;
    const exitCity = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const root = workspace.current;
      if (!root || root.querySelector('dialog[open], [role="dialog"], .atlas-map-pick-menu')) return;
      if (event.target instanceof Element && (!root.contains(event.target) && event.target !== document.body ||
        event.target.closest('input, textarea, select, [contenteditable="true"], details[open]'))) return;
      event.preventDefault();
      setPrecisionPick(undefined);
    };
    window.addEventListener("keydown", exitCity);
    return () => window.removeEventListener("keydown", exitCity);
  }, [citySelectionActive, setPrecisionPick, workspace]);
  const scopeBar = <AtlasScopeBar scope={scope} filters={filters} dataMode={conn.dataMode} liveScopeActive={liveScopeActive}
    jobs={queryEngine.result?.totalJobs} companies={queryEngine.result?.companyCount} located={queryEngine.mappableJobCount}
    cityOnly={queryEngine.cityOnlyJobCount} unmapped={queryEngine.unmappedJobCount} selected={queryEngine.levelPick} onSelect={queryEngine.pickPrecision}
    onViewOpportunities={onViewOpportunities} />;
  return (
    <AtlasCareerBridge narrow={layout === "narrow"} data={conn.data} saved={scope.saved} matches={scope.matches} onViewOpportunity={onViewOpportunity}
      writable={Boolean(active && conn.data && conn.dataMode !== "demo" && queryEngine.resultData === conn.data && !conn.hasBaselinePreview)}>
    <section ref={workspace} className="atlas-workspace atlas-experience atlas-command-center atlas-journey" data-pane-layout={layout} data-flexible-layout aria-label={t("岗位地图", "Opportunity atlas")}>
      {!focusing && <AtlasPrimarySearchBar
        compact={layout === "narrow"} active={active} text={filters.text} setText={filters.setText} mode={filters.mode}
        chinaFilter={filters.chinaFilter} chinaSelection={filters.chinaSelection} setChinaSelection={filters.setChinaSelection}
        chinaCities={filters.chinaCities} chinaDistricts={filters.chinaDistricts} country={filters.country} setCountry={filters.setCountry}
        countryOptions={visMeta.countryOptions} setRegion={filters.setRegion} regionText={filters.regionText} setRegionText={filters.setRegionText}
        sourceSearching={harvest.sourceSearching || harvest.stoppingHarvest} connecting={conn.connecting} checkingRecovery={checkingRecovery} commandOpen={commandOpen}
        onOpenSettings={() => setCommandSection("filters")} onOpenPlatformSearch={() => setCommandSection("platforms")}
        searchFilterCount={filters.searchFilterCount} searchableSources={harvest.searchableSources}
        searchSourceId={harvest.searchSourceId} setSearchSourceId={harvest.setSearchSourceId} cancelSourceSearch={harvest.cancelSourceSearch}
        searchDepth={harvest.searchDepth} setSearchDepth={harvest.setSearchDepth} searchConcurrency={harvest.searchConcurrency}
        setSearchConcurrency={harvest.setSearchConcurrency} collectionOpen={collectionOpen} setCollectionOpen={setCollectionOpen}
        allowVisualFallback={harvest.allowVisualFallback} setAllowVisualFallback={harvest.setAllowVisualFallback}
        collectionKeyword={collectionCompany?.searchKeyword}
        selectedPlatforms={selectedProviders} embeddedRecruitment={embeddedRecruitment}
        collectionChannel={collectionDialog?.type === "platforms" ? "platforms" : harvest.effectiveChannel}
        setCollectionChannel={value => { if (collectionDialog?.type === "platforms") setCollectionDialog({ type: "default" }); harvest.setCollectionChannel(value); }}
        platformReady={platformReady} platformCapabilityMessage={conn.connected ? harvest.platformCapabilityMessage : ""}
        collectionRegion={collectionRegionLabel} connected={conn.connected}
        onSwitchToIndex={() => { directedView.clear(); conn.setDataMode("live"); }}
        onManageSources={() => { setCommandSection("platforms"); setReconciliationOpen(false); setSourcesOpen(true); }}
        onOpenJobSearch={openSearch} onModeChange={changeMapMode} onDiscoverOfficialJobs={() => setDiscoveryOpen(true)}
        onOpenAuthHub={() => showRecruitmentAccounts(undefined)} onSearchSourceJobs={handleSearchSourceJobs}
        connectionError={conn.connectionError} dataMode={conn.dataMode} liveData={conn.liveData}
        onRetryConnection={handleRetryConnection} onOpenConnectionSettings={() => setSettings("connection")}
        preview={conn.preview} endpoint={conn.endpoint} token={conn.token} onConnect={conn.connect}
        sourceSearchError={harvest.sourceSearchError}
        onRetrySources={harvest.platformRetry ? () => setCollectionDialog({ type: "platforms", ...harvest.platformRetry }) : undefined}
        sourceErrorDismissed={harvest.sourceErrorDismissed} onDismissSourceError={() => harvest.setSourceErrorDismissed(true)}
        indexError={conn.indexError} locale={locale} t={t}
      />}
      {showConfiguredProgress && <AtlasSearchProgress inline progress={harvest.searchProgress} busy={harvest.sourceSearching}
        onCancel={harvest.cancelSourceSearch} onCheckIndex={handleRetryConnection} checkingIndex={conn.connecting}
        onReviewSource={source => { harvest.setSourceReview(source); setCommandSection("platforms"); }} />}
      {showCurrentHarvest && harvestBanner}
      <AtlasScopeNotice scope={scope} filters={filters} onClearFocus={() => { sel.closeJob(); directedView.clear(); }} onReturnToJob={onViewOpportunity}
        fallback={conn.dataMode !== "local" ? directedView.showPersonalLibrary : undefined} />
      <AtlasWorkbench explore jobsRequest={jobsRequest}
        scopeBar={scopeBar} mobileCity={queryEngine.cityPick}
        paneStatus={<>
          {!showCurrentHarvest && harvestBanner}
          {conn.connectionNotice && <p role="status" className="atlas-pane-connection-notice atlas-small">{conn.connectionNotice}</p>}
          <AtlasMapCoverageStatus
            scopedLiveHarvest={harvest.scopedLiveHarvest} liveAddressLoading={sel.liveAddressLoading} liveAddressError={sel.liveAddressError}
            hasLinkedJobs={harvest.liveIndexJobIds.length > 0} queryError={queryEngine.queryError} onRetryQuery={queryEngine.retryQuery}
            liveScopeActive={liveScopeActive} showingLiveRun={showingLiveRun} dataMode={conn.dataMode} connected={conn.connected}
            data={conn.data} resultData={queryEngine.resultData} result={queryEngine.result}
            mappableJobCount={queryEngine.mappableJobCount} noPreciseLocationJobCount={queryEngine.noPreciseLocationJobCount}
            hasUnlocatedPageItems={sel.unlocatedPageItems.length > 0} beginAddressEnrichment={sel.beginAddressEnrichment}
          />
        </>}
        detailKey={sel.readingRevision} mapFocusKey={sel.focus?.requestId} pickingOnMap={Boolean(sel.commuteHousing.pickingMode)}
        onCloseDetail={() => { atlasUserInteractedRef.current = true; pendingRestoreRef.current = null; setRestoredDetailScroll(undefined); sel.closeJob(); sel.setDetailReviewJobId(""); sel.setEnrichmentScope(null); }}
        active={active} layout={layout} modalSuspended={Boolean(commandOpen || harvest.authHubOpen || collectionOpen || settings || showingDiscovery)}
        hasDetail={Boolean((sel.selected && conn.data) || sel.detailReviewJobId || sel.enrichmentScope)} empty={conn.emptyIndex}
        map={
          <div className="atlas-map-column">
            <div className={`atlas-map-card ${theme}`}>
              <div className="atlas-scene" ref={scene}>
                {effectiveMapAwake && (
                  <Suspense fallback={<div className="atlas-map-loading"><span className="atlas-map-loading-stack" aria-hidden="true"><i /><i /><i /></span><strong>正在准备地图</strong><small>岗位列表可先浏览，地图随后就绪。</small></div>}>
                    <AtlasMap resetRevision={mapKey} workspace={workspace}
                      selectedCityId={queryEngine.cityPick?.id} onReturnToDistribution={reframeJobs}
                      onProjection={(mode, animate = false) => { atlasUserInteractedRef.current = true; setMapPresentation({ mode, animate }); setRotating(false); }}
                      sceneControls={<>
                        {mapMode === "global" && mapPresentation.mode === "spatial" && !visMeta.perfLite &&
                          <button type="button" aria-pressed={rotating} onClick={() => setRotating(!rotating)}>自动旋转</button>}
                        <button type="button" aria-label="重置地图视角" onClick={resetCamera}>重置视角</button>
                      </>} onOverviewModeChange={focusing ? undefined : changeMapMode}
                      overviewDataState={queryEngine.queryError ? "failed" : conn.dataLoading || conn.connecting || queryEngine.querying || harvest.sourceSearching ? "loading" : "ready"}
                      viewControls={!focusing && <>
                      {Boolean(queryEngine.locatedBuckets.length || queryEngine.cityReferences.length) &&
                        <button type="button" className="atlas-map-reframe" aria-label="岗位分布"
                          title={resolvedRadarCenter ? "收起周边雷达，查看筛选结果的分布" : "将地图移回当前筛选结果"}
                          onClick={reframeJobs}><Scan size={14} aria-hidden /><span>岗位分布</span></button>}
                    </>}
                      mode={mapMode} basemap={visMeta.resolvedBasemap} buckets={queryEngine.locatedBuckets} cityReferences={queryEngine.cityReferences} onSelectCityReference={id => {
                        if (sel.selected) sel.closeJob();
                        setRotating(false);
                        queryEngine.pickPrecision(id);
                      }} geometry={queryEngine.result ? queryEngine.resultGeometry : undefined} framingKey={framingKey} reframeRequest={reframe} bounds={radarBounds ?? queryEngine.displayFrame?.bounds} boundsMaxZoom={radarBounds ? 16 : queryEngine.displayFrame?.maxZoom} adminBoundary={focusing ? null : filters.adminBoundary} selectedBucketId={queryEngine.bucket?.id} selectedRegionId={focusing ? undefined : filters.mode === "domestic" ? filters.chinaFilter.selectedProvince?.mapId : filters.region || filters.country || undefined} initialView={camera.current} restoreInitialView={restoreCameraOnBootRef.current} focus={sel.focus} selectedJobId={sel.selectedId} onUserLocationChange={sel.handleUserLocationFixChange} nearbyCompanies={radarVisible ? sel.nearbyCompanies : undefined} selectedNearbyCompanyId={radarVisible ? sel.selectedNearbyCompanyId : undefined} radarCenter={resolvedRadarCenter} focusNearbyCompany={radarVisible ? sel.focusNearbyCompany : undefined} onSelectNearbyCompany={sel.handleSelectNearbyCompany} onHarvestNearbyCompanyJobs={handleHarvestNearbyCompanyJobs} onSearchNearbyCompanyJobs={handleSearchNearbyCompanyJobs} onScanViewportArea={focusing || showLiveCardList ? undefined : sel.handleScanViewportArea} commuteOverlay={commuteMap.stableCommuteOverlay} onPickMapCoordinate={commuteMap.handleMapPickCoordinate} onSelectHousingCandidate={commuteMap.handleMapSelectHousingCandidate} onSelectSweetSpot={commuteMap.handleMapSelectSweetSpot} visual={mapVisual} onViewChange={handlePersistedMapViewChange} onLayerModeChange={handleLayerModeChange} onPick={setBucket} onActivateBucket={sel.activateMapBucket} onCountry={focusing ? () => {} : handleMapCountry} onError={handleMapError} />
                  </Suspense>
                )}
                {!queryEngine.queryError && !conn.dataLoading && !queryEngine.querying && !harvest.sourceSearching && !conn.connecting && !queryEngine.locatedBuckets.length && !queryEngine.cityReferences.length && !sel.nearbyCompanies.length && !resolvedRadarCenter && (queryEngine.result?.totalJobs ?? 0) > 0 && (
                  <div className={`atlas-map-empty-overlay ${theme}`} role="status"><AtlasIllustration kind="discovery" interactive={false} /><strong>暂无可绘制的位置</strong><span>当前 {queryEngine.result?.totalJobs.toLocaleString()} 个岗位均缺少办公坐标或城市参考。</span>{filters.text.trim() && <button type="button" onClick={() => filters.setText("")}><Search size={13} />扩大到全部关键词结果</button>}{conn.connected && conn.dataMode === "live" && sel.unlocatedPageItems.length > 0 && <button type="button" onClick={sel.beginAddressEnrichment}><MapPin size={13} />补全当前页办公地点</button>}<small>获得办公坐标后，可点击地图点查看岗位。</small></div>
                )}
              </div>
              {mapError && <div role="alert" className="atlas-render-error">三维地图暂不可用：{mapError}。岗位列表仍可使用。<button onClick={() => { setMapKey((k) => k + 1); setMapError(""); }}>重试</button></div>}
            </div>
            <div className="atlas-map-footer">
              <details className="atlas-coordinate-details" aria-label="地图坐标统计">
                <summary>
                  <span>位置精度</span>
                </summary>
                <div className="atlas-coverage-counts">
                  <span>{queryEngine.result ? `${queryEngine.mappableCoordinateCount} 个办公坐标 · ${queryEngine.mappableLocationCount} 个地点 · 覆盖 ${queryEngine.mappableJobCount} 岗` : "等待读取"}</span>
                  {queryEngine.cityReferences.length > 0 && <span>{queryEngine.cityReferences.length} 个城市参考点 · 涉及 {queryEngine.cityReferenceJobCount} 岗</span>}
                </div>
                <AtlasPrecisionStrip total={queryEngine.result?.totalJobs} grades={queryEngine.grades} selected={queryEngine.levelPick} onSelect={queryEngine.pickPrecision} />
              </details>
            </div>
          </div>
        }
        jobs={
          <AtlasResultsAsidePane
            workspaceActive={active} settingsOpen={commandOpen}
            focusing={focusing} focusPending={scope.focusPending}
            resultsScrollRef={resultsScrollRef} jobListRef={jobListRef}
            effectiveFiltersAwake={effectiveFiltersAwake} effectiveRowsAwake={effectiveRowsAwake}
            showLiveCardList={showLiveCardList} liveCardResults={liveCardResults}
            activeLiveHarvest={activeLiveHarvest} scopedLiveHarvest={harvest.scopedLiveHarvest}
            liveHarvest={harvest.liveHarvest} liveHarvestQuery={harvest.liveHarvestQuery}
            liveScopeActive={liveScopeActive} preferLiveResults={harvest.preferLiveResults}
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
            distanceJobCount={queryEngine.distanceJobCount} nearbyWarning={sel.nearbyWarning} queryError={queryEngine.queryError} onRetryQuery={queryEngine.retryQuery}
            compatibleSort={queryEngine.compatibleSort} onRetryCompanySort={queryEngine.retryCompanySort}
            onReloadIndex={handleRetryConnection} reloadingIndex={conn.connecting}
            penetratedCount={queryEngine.penetratedCount}
            broaderCounts={queryEngine.broaderCounts} selectedId={sel.selectedId} selectedJobTitle={sel.selected?.job.title.value}
            presentListing={queryEngine.presentListing} stableCommuteBadges={commuteMap.stableCommuteBadges}
            commuteHousing={sel.commuteHousing} filters={filters} foreignOrigins={visMeta.foreignOrigins}
            foreignFilterMissingControllerEvidence={visMeta.foreignFilterMissingControllerEvidence} coverage={visMeta.coverage}
            colors={colors} anchor={anchor} latitude={latitude} longitude={longitude}
            temporaryDistanceLabel={temporary?.label}
            backgroundEnrichment={backgroundEnrichment} activeRadarTarget={sel.activeRadarTarget}
            userLocationFix={userLocationFix} nearbyCompanies={sel.nearbyCompanies} nearbyIndexedBuckets={sel.nearbyIndexedBuckets}
            nearbyLoading={sel.nearbyLoading} nearbyError={sel.nearbyError} nearbyRadiusMeters={nearbyRadiusMeters}
            nearbyRadarCollapsed={sel.nearbyRadarCollapsed} selectedNearbyCompanyId={sel.selectedNearbyCompanyId}
            anchorSyncedToFix={sel.anchorSyncedToFix} nearbySelection={nearbySelection} setNearbySelection={setNearbySelection}
            onToggleRadarCollapsed={() => sel.setNearbyRadarCollapsed((prev) => !prev)}
            onChangeRadarRadius={(nextRadius) => sel.setNearbyRadiusMeters(nextRadius)}
            onRefreshRadar={() => sel.setNearbyRefreshSeq((n) => n + 1)}
            onReturnToMyLocation={() => setScannedViewportCenter(null)}
            onUseFixAsJobAnchor={() => { sel.commuteHousing.setSortByCommute(false); sel.useUserLocationAsJobAnchor(); }}
            onSelectNearbyCompany={sel.handleSelectNearbyCompany}
            onFilterNearbyCompanyJobs={showNearbyJobs}
            onHarvestNearbyCompanyJobs={handleHarvestNearbyCompanyJobs}
            onSelectIndexedNearbyBucket={sel.handleSelectIndexedNearbyBucket}
            resetFilters={resetFilters} onViewOpportunities={onViewOpportunities}
            onOpenHomeSettings={() => setSettings("home")} onOpenCollection={() => setCollectionOpen(true)}
            onOpenConnectionSettings={() => setSettings("connection")} onOpenPlatformSettings={() => setCommandSection("platforms")}
            onOpenOpportunitySources={onOpenOpportunitySources}
            onRequestPlatformRefresh={requestPlatformRefresh} onLiveCaptureNow={onLiveCaptureNow}
            platformCaptureStatus={platformCapability?.batch} onOpenManualImport={() => showRecruitmentAccounts()}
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
            officeContext={officeContext}
            listItems={queryEngine.listItems} endpoint={conn.endpoint} token={conn.token}
            selectionKey={queryEngine.selectionKey} text={filters.text} originalCurrency={filters.originalCurrency}
            presentListing={queryEngine.presentListing} locationReview={sel.locationReview} officeReview={sel.officeReview}
            locationChoices={sel.locationChoices} locationSearch={sel.locationSearch} countryName={countryName}
            cancelOfficeFocus={sel.cancelOfficeFocus} abortSearch={harvest.cancelSourceSearch}
            setEnrichmentScope={sel.setEnrichmentScope} setLiveData={conn.setLiveData} setDataMode={conn.setDataMode}
            setDetailReviewJobId={sel.setDetailReviewJobId} setSourcesOpen={setSourcesOpen}
            setOfficeFocusRequest={sel.setOfficeFocusRequest} setSourceSearchMessage={harvest.setSourceSearchMessage}
            setLocationReview={sel.setLocationReview} setOfficeReview={sel.setOfficeReview}
            openJob={sel.openJob} closeJob={() => { atlasUserInteractedRef.current = true; pendingRestoreRef.current = null; setRestoredDetailScroll(undefined); sel.closeJob(); }} locateJob={sel.locateJob} routeJob={sel.routeJob}
            chooseLocationCandidate={sel.chooseLocationCandidate}
            initialDetailScrollTop={sel.selected && restoredDetailScroll?.jobId === sel.selected.job.id ? restoredDetailScroll.top : undefined}
            onDetailScrollTopChange={handleDetailScrollTopChange}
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
        setLatitude={setLatitude} setLongitude={setLongitude} anchor={savedAnchor} setAnchor={setAnchor}
        homeError={homeError} setHomeError={setHomeError} colors={colors} setColors={setColors}
        colorsMessage={colorsMessage} setColorsMessage={setColorsMessage} commandOpen={commandOpen}
        commandSection={commandSection} setCommandSection={setCommandSection}
        showRecruitmentAccounts={showRecruitmentAccounts} openHarvestLogin={harvest.openHarvestLogin}
        dataMode={conn.dataMode} setDataMode={conn.setDataMode}
        chooseDataMode={(m) => conn.chooseDataMode(m, harvest.resetLiveHarvestState)}
        dataLoading={conn.dataLoading} indexError={conn.indexError} indexState={conn.indexState}
        data={conn.data} liveData={conn.liveData} setLiveData={conn.setLiveData} localData={conn.localData}
        localError={conn.localError} localWarnings={conn.localWarnings} localLoading={conn.localLoading}
        setLocalReload={conn.setLocalReload} connected={conn.connected} reconciliationOpen={reconciliationOpen}
        setReconciliationOpen={setReconciliationOpen} sourcesOpen={sourcesOpen} setSourcesOpen={setSourcesOpen}
        onOpenOpportunitySources={onOpenOpportunitySources} onSaveOpportunity={onSaveOpportunity}
        onAnalyzeDiscovery={job => onAnalyze({
          sourceJobId: job.id, sourceSnapshotId: job.sourceSnapshotId, company: job.company, jobTitle: job.title,
          title: job.company + " · " + job.title, text: job.description, url: job.sourceUrl, platform: job.sourcePlatform,
        })}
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
        selectedSearchSources={harvest.selectedSearchSources}
        platformReady={platformReady} platformCapabilityMessage={harvest.platformCapabilityMessage}
        platformDedicated={platformCapability?.dedicated} platformZhaopin={platformCapability?.zhaopin}
        currentSearchPlan={harvest.currentSearchPlan} cardReview={harvest.cardReview} setCardReview={harvest.setCardReview}
        searchConcurrency={harvest.searchConcurrency} searchDepth={harvest.searchDepth}
        searchProgress={harvest.searchProgress} cancelSourceSearch={harvest.cancelSourceSearch}
        sourceReview={harvest.sourceReview} setSourceReview={harvest.setSourceReview}
        showHarvestStatus={showHarvestStatus} sourceSearchMessage={harvest.sourceSearchMessage}
        setSourceSearchMessage={harvest.setSourceSearchMessage} sourceSearchError={harvest.sourceSearchError}
        setSourceSearchError={harvest.setSourceSearchError} matchingPageItems={sel.matchingPageItems}
        cityReferenceCount={queryEngine.cityReferences.length} beginAddressReview={sel.beginAddressReview}
        unlocatedCount={sel.unlocatedPageItems.length} listTotal={queryEngine.listResultIdentity === queryEngine.listIdentity ? queryEngine.listPage?.totalJobs : undefined} beginAddressEnrichment={sel.beginAddressEnrichment}
        queryError={queryEngine.queryError} resetFilters={resetFilters}
        authHubOpen={harvest.authHubOpen} setAuthHubOpen={harvest.setAuthHubOpen} authHubProvider={harvest.authHubProvider}
        onRequestCollection={providers => {
          setCommandSection(null);
          setCollectionDialog({ type: "platforms", providers });
        }} t={t}
      />
    </section>
    </AtlasCareerBridge>
  );
}
