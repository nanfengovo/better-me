import { startTransition, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { LlmConfig } from "@better-me/core";
import type { AtlasDataset, JobQueryResult, QueryOptions } from "@better-me/opportunities";
import countryCatalog from "../../../../../../config/geography/countries.json";
import { isPerfLiteActive, PERF_ATLAS_DOWNGRADE_EVENT, PERF_LITE_CHANGED_EVENT } from "../../../lib/perf-remediation";
import { countryName, isForeignOriginFilter } from "../atlas-filter-presets";
import { AtlasHarvestProgress } from "../AtlasHarvestProgress";
import type { AtlasViewMode } from "../AtlasViewControls";
import type { CardCommuteBadge } from "../card-badges";
import { findChinaProvinceByMapId } from "../china-regions";
import { readAtlasBrowseSnapshot as readAtlasSnapshot } from "../client";
import type { AtlasDataMode } from "../connection-session";
import { HarvestVisualConsent } from "../HarvestVisualConsent";
import type { HarvestProgressState } from "../harvest-progress-presentation";
import type { LivePlatformImportSummary } from "../live-platform-auto-import";
import type { LiveHarvestView } from "../live-harvest-view";
import { ATLAS_BASEMAPS } from "../prototypes/basemaps";
import type { AtlasCamera, AtlasPrototypeProps } from "../prototypes/types";
import { useAtlasMapReferences } from "../use-atlas-map-references";
import type { useAtlasCommuteHousing } from "../use-atlas-commute-housing";
import { useComputedAtlasMetadata } from "../use-computed-metadata";
import type { useHarvestRecovery } from "../use-harvest-recovery";
import { detectSoftwareWebGl, ZH_COLLATOR } from "./AtlasVirtualizedJobRows";
import type { useAtlasFilterState } from "./useAtlasFilterState";
import { MapPin } from "lucide-react";

export function useAtlasVisualAndMetadataState(options: {
  active: boolean;
  dataMode: AtlasDataMode;
  connected: boolean;
  endpoint: string;
  token: string;
  liveData: AtlasDataset | null;
  data: AtlasDataset | null;
  publicationNow: string;
  publishLiveSnapshot: (snapshot: AtlasDataset) => void;
  runWhenMapIdle: (slot: string, task: () => void) => void;
  anchor: QueryOptions["anchor"];
  filters: ReturnType<typeof useAtlasFilterState>;
  basemapId: string;
  setRotating: Dispatch<SetStateAction<boolean>>;
  setMapPresentation: Dispatch<SetStateAction<{ mode: AtlasViewMode; animate: boolean }>>;
  mapZoom: number;
  setMapZoom: Dispatch<SetStateAction<number>>;
  camera: MutableRefObject<AtlasCamera | undefined>;
}) {
  const {
    active, dataMode, connected, endpoint, token, liveData, data,
    publicationNow, publishLiveSnapshot, runWhenMapIdle, anchor, filters,
    basemapId, setRotating, setMapPresentation,
    mapZoom, setMapZoom, camera,
  } = options;

  const deferMapReferencesCommit = useCallback((commit: () => void) => runWhenMapIdle("mapReferencesCommit", commit), [runWhenMapIdle]);
  const deferMetadataCommit = useCallback((commit: () => void) => runWhenMapIdle("metadataCommit", commit), [runWhenMapIdle]);
  const mapReferences = useAtlasMapReferences({
    active, dataMode, connected, endpoint, token,
    snapshot: dataMode === "live" ? liveData : null, deferCommit: deferMapReferencesCommit,
  });
  const staleMapRefSyncRevision = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!active || dataMode !== "live" || !connected || !liveData || !mapReferences.stale) return;
    if (staleMapRefSyncRevision.current === liveData.revision) return;
    staleMapRefSyncRevision.current = liveData.revision;
    const abort = new AbortController();
    void readAtlasSnapshot(endpoint, token, { signal: abort.signal }).then((snapshot) => {
      if (!abort.signal.aborted) publishLiveSnapshot(snapshot);
    }).catch(() => {});
    return () => abort.abort();
  }, [active, dataMode, connected, endpoint, token, liveData, mapReferences.stale, publishLiveSnapshot]);

  const metadataScope = useMemo(() => ({ dataMode, endpoint, token }), [dataMode, endpoint, token]);
  const computedMetadata = useComputedAtlasMetadata(
    data,
    {
      anchor, now: publicationNow, includeEstimates: true, allowCityEstimate: true,
      workCountryCodes: filters.country
        ? [filters.country]
        : filters.mode === "domestic"
          ? (filters.chinaSelection.provinceCode && ["HK", "MO", "TW"].includes(filters.chinaSelection.provinceCode)
              ? [filters.chinaSelection.provinceCode]
              : countryCatalog.domesticCountryCodes)
          : [],
    },
    "", metadataScope, deferMetadataCommit,
  );
  const coverage = computedMetadata.coverage;
  const coverageCountriesKey = coverage.country.values.join(",");
  const countries = useMemo(
    () => [...new Set([...countryCatalog.countries, ...(coverageCountriesKey ? coverageCountriesKey.split(",") : [])])].sort((a, b) => ZH_COLLATOR.compare(countryName(a), countryName(b))),
    [coverageCountriesKey],
  );
  const countryOptions = useMemo(() => countries.map((code) => <option key={code} value={code}>{countryName(code)}</option>), [countries]);
  const originsKey = coverage.controller.values.join(",");
  const origins = useMemo(() => (originsKey ? originsKey.split(",") : []), [originsKey]);
  const originOptions = useMemo(() => origins.map((code) => <option key={code} value={code}>{countryName(code)}</option>), [origins]);
  const foreignOrigins = useMemo(() => origins.filter((c) => c !== "CN" && c !== "unknown"), [origins]);
  const foreignFilterMissingControllerEvidence = Boolean(
    (filters.mncView === "china-mnc" || filters.mncView === "remote-apac" || isForeignOriginFilter(filters.origin))
    && (!coverage.controller.supported || foreignOrigins.length === 0),
  );
  const regions = coverage.region.options.filter((entry) => !filters.country || entry.countryCodes.includes(filters.country));

  const [perfLite, setPerfLite] = useState(() => isPerfLiteActive());
  useEffect(() => {
    const syncLite = () => {
      const lite = isPerfLiteActive();
      setPerfLite(lite);
      if (lite) {
        setRotating(false);
        setMapPresentation((prev) => (prev.mode === "flat" ? prev : { mode: "flat", animate: false }));
      }
    };
    const onAtlasDowngrade = () => {
      setPerfLite(true);
      setRotating(false);
      setMapPresentation({ mode: "flat", animate: false });
    };
    window.addEventListener(PERF_LITE_CHANGED_EVENT, syncLite);
    window.addEventListener(PERF_ATLAS_DOWNGRADE_EVENT, onAtlasDowngrade);
    return () => {
      window.removeEventListener(PERF_LITE_CHANGED_EVENT, syncLite);
      window.removeEventListener(PERF_ATLAS_DOWNGRADE_EVENT, onAtlasDowngrade);
    };
  }, [setMapPresentation, setRotating]);

  const softwareWebGl = useMemo(() => (active ? detectSoftwareWebGl() : false), [active]);
  const resolvedBasemap = useMemo(
    () => (basemapId === "offline" ? null : basemapId === "auto" ? undefined : ATLAS_BASEMAPS.find((p) => p.id === basemapId)),
    [basemapId],
  );
  const mapZoomRef = useRef(mapZoom);
  mapZoomRef.current = mapZoom;
  const handleMapViewChange = useCallback((view: { zoom: number; center: [number, number]; pitch: number; bearing: number }) => {
    camera.current = view;
    if ((mapZoomRef.current >= 10) !== (view.zoom >= 10)) startTransition(() => setMapZoom(view.zoom));
  }, [camera, setMapZoom]);

  return {
    mapReferences,
    computedMetadata,
    coverage,
    countryOptions,
    originOptions,
    foreignOrigins,
    foreignFilterMissingControllerEvidence,
    regions,
    perfLite,
    softwareWebGl,
    resolvedBasemap,
    handleMapViewChange,
  };
}

export function useStableCommuteMapBindings(commuteHousing: ReturnType<typeof useAtlasCommuteHousing>) {
  const commuteMapCallbacksRef = useRef({
    pickMapCoordinate: commuteHousing.handlePickMapCoordinate,
    selectHousingCandidate: commuteHousing.handleSelectHousingCandidate,
    selectSweetSpotById: commuteHousing.handleSelectSweetSpotById,
  });
  commuteMapCallbacksRef.current = {
    pickMapCoordinate: commuteHousing.handlePickMapCoordinate,
    selectHousingCandidate: commuteHousing.handleSelectHousingCandidate,
    selectSweetSpotById: commuteHousing.handleSelectSweetSpotById,
  };
  const handleMapPickCoordinate = useCallback((picked: Parameters<NonNullable<AtlasPrototypeProps["onPickMapCoordinate"]>>[0]) => commuteMapCallbacksRef.current.pickMapCoordinate(picked), []);
  const handleMapSelectHousingCandidate = useCallback((id: string | undefined) => commuteMapCallbacksRef.current.selectHousingCandidate(id), []);
  const handleMapSelectSweetSpot = useCallback((id: string) => commuteMapCallbacksRef.current.selectSweetSpotById(id), []);

  const co = commuteHousing.commuteOverlay;
  const stableCommuteOverlay = useMemo(() => ({
    lens: co.lens, isochrones: co.isochrones, activeRoute: co.activeRoute, anchors: co.anchors,
    activeAnchorId: co.activeAnchorId, sweetSpots: co.sweetSpots, selectedSweetSpotId: co.selectedSweetSpotId,
    housingCandidates: co.housingCandidates, selectedHousingId: co.selectedHousingId, pickingMode: co.pickingMode,
  }), [co.lens, co.isochrones, co.activeRoute, co.anchors, co.activeAnchorId, co.sweetSpots, co.selectedSweetSpotId, co.housingCandidates, co.selectedHousingId, co.pickingMode]);

  const stableCommuteBadgesRef = useRef(new Map<string, CardCommuteBadge>());
  const stableCommuteBadges = useMemo(() => {
    const prev = stableCommuteBadgesRef.current;
    const next = new Map<string, CardCommuteBadge>();
    for (const [jobId, badge] of commuteHousing.commuteBadgesByJobId) {
      const cached = prev.get(jobId);
      next.set(jobId, cached && cached.state === badge.state && cached.label === badge.label && cached.tooltip === badge.tooltip && cached.minutes === badge.minutes ? cached : badge);
    }
    stableCommuteBadgesRef.current = next;
    return next;
  }, [commuteHousing.commuteBadgesByJobId]);

  return {
    handleMapPickCoordinate,
    handleMapSelectHousingCandidate,
    handleMapSelectSweetSpot,
    stableCommuteOverlay,
    stableCommuteBadges,
  };
}

export function resolveCountryPickAction(
  mode: "global" | "domestic",
  pick: { id: string; countryCode?: string },
  setChinaSelection: (sel: { provinceCode: string }) => void,
  setSourceSearchMessage: (msg: string) => void,
  setGlobalCountry: (code: string) => void,
) {
  if (mode === "domestic") {
    const province = findChinaProvinceByMapId(pick.id);
    if (province) setChinaSelection({ provinceCode: province.code });
    else setSourceSearchMessage("该区域尚未纳入当前国内行政目录，请按来源披露地点查询。");
  } else if (pick.countryCode) {
    setGlobalCountry(pick.countryCode);
  }
}

export function AtlasTopHarvestBanners(p: {
  active: boolean;
  agentConfig?: LlmConfig;
  onAskAgentAboutHarvest?: (prompt: string) => void;
  showHarvestStatus: boolean;
  allowVisualFallback: boolean;
  setAllowVisualFallback: Dispatch<SetStateAction<boolean>>;
  harvestStage: HarvestProgressState | null;
  liveHarvest: LiveHarvestView | null;
  activeLiveHarvest: LiveHarvestView | null;
  scopedLiveHarvest: LiveHarvestView | null;
  harvestImportFailures: LivePlatformImportSummary["importFailures"];
  failureMessage?: string;
  sourceSearching: boolean;
  harvestCancelled: boolean;
  harvestFailed: boolean;
  cancelSourceSearch: () => void;
  embeddedRecruitment: boolean;
  openHarvestLogin: () => void;
  canActOnHarvestRecovery: boolean;
  harvestRecovery: ReturnType<typeof useHarvestRecovery>;
  discardHarvestRecovery: () => Promise<void>;
  addressCoverage?: { indexedJobs: number; mappableJobs: number };
  canReviewLiveAddresses: boolean;
  liveAddressLoading: boolean;
  liveAddressError: string;
  beginLiveAddressEnrichment: () => Promise<void>;
  openLiveCards: () => void;
  liveScopeActive: boolean;
  showingLiveRun: boolean;
  dataMode: AtlasDataMode;
  connected: boolean;
  data: AtlasDataset | null;
  resultData: AtlasDataset | null;
  result: JobQueryResult | null;
  mappableCoordinateCount: number;
  mappableLocationCount: number;
  mappableJobCount: number;
  noPreciseLocationJobCount: number;
  cityReferencesLength: number;
  cityReferenceJobCount: number;
  hasUnlocatedPageItems: boolean;
  beginAddressEnrichment: () => void;
}) {
  return (
    <>
      {p.showHarvestStatus && (
        <AtlasHarvestProgress
          visualConsent={<HarvestVisualConsent checked={p.allowVisualFallback} onChange={p.setAllowVisualFallback} />}
          agentConfig={p.agentConfig}
          active={p.active}
          onAskAgent={p.onAskAgentAboutHarvest}
          progress={p.harvestStage}
          discoveredCards={p.liveHarvest?.totalCards}
          providers={p.liveHarvest?.providers}
          importFailures={p.harvestImportFailures}
          failureMessage={p.failureMessage}
          busy={p.sourceSearching && !p.harvestCancelled && !p.harvestFailed && p.harvestStage?.stage !== "completed"}
          cancelled={p.harvestCancelled}
          failed={p.harvestFailed}
          onCancel={p.sourceSearching && !p.harvestFailed && p.harvestStage?.stage !== "completed" ? p.cancelSourceSearch : undefined}
          onOpenLogin={p.embeddedRecruitment ? p.openHarvestLogin : undefined}
          onResume={p.canActOnHarvestRecovery ? () => void p.harvestRecovery.continuePrevious().catch(() => {}) : undefined}
          onDiscardRecovery={p.canActOnHarvestRecovery && p.harvestRecovery.state.recoveryId ? () => void p.discardHarvestRecovery() : undefined}
          recoveryMessage={p.harvestRecovery.state.message}
          recoveryPhase={p.harvestRecovery.state.phase}
          addressCoverage={p.addressCoverage}
          onReviewAddresses={p.canReviewLiveAddresses && !p.liveAddressLoading ? () => void p.beginLiveAddressEnrichment() : undefined}
          onViewLiveCards={p.activeLiveHarvest?.totalCards ? p.openLiveCards : undefined}
        />
      )}
      {p.liveScopeActive && (
        <div className="atlas-address-coverage" aria-label="本轮与地图关联口径" role="status">
          <div>
            <strong>本轮地区匹配 {p.scopedLiveHarvest?.totalCards ?? 0} 张平台卡片{p.result && p.resultData === p.data ? ` · 已入库且匹配 ${p.result.totalJobs} 岗 · 地图覆盖 ${p.mappableJobCount} 岗` : " · 索引与地图同步中"}</strong>
            <span>{p.liveAddressLoading ? "正在核对本轮索引范围…" : "地图覆盖本轮已关联索引、符合当前地区且有办公地址证据的岗位。卡片数仅统计招聘平台。"}</span>
            {p.liveAddressError && <span role="alert">{p.liveAddressError}</span>}
          </div>
        </div>
      )}
      {!p.showingLiveRun && p.dataMode === "live" && p.connected && p.result && p.noPreciseLocationJobCount > 0 && (
        <div className="atlas-address-coverage" aria-label="地图地址覆盖" role="status">
          <div>
            <strong>{p.mappableCoordinateCount.toLocaleString("zh-CN")} 个坐标点 · {p.mappableLocationCount.toLocaleString("zh-CN")} 个来源地址 · 覆盖 {p.mappableJobCount.toLocaleString("zh-CN")} 岗{p.cityReferencesLength > 0 ? ` · 另有 ${p.cityReferencesLength.toLocaleString("zh-CN")} 个城市参考（覆盖 ${p.cityReferenceJobCount.toLocaleString("zh-CN")} 岗，估算）` : ""}</strong>
            <span>{p.noPreciseLocationJobCount.toLocaleString("zh-CN")} 个岗位暂无可验证办公地址；城市 / 区域不作为办公地址。{p.cityReferencesLength > 0 ? `已以城市参考圈展示 ${p.cityReferenceJobCount.toLocaleString("zh-CN")} 岗分布，点击圆圈可按城市筛选。` : ""}</span>
          </div>
          <button type="button" disabled={!p.hasUnlocatedPageItems} onClick={p.beginAddressEnrichment}><MapPin size={14} />补全当前页办公地点</button>
        </div>
      )}
    </>
  );
}
