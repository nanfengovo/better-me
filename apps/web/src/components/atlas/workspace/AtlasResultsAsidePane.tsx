import { lazy, Suspense, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { ArrowDownUp, Briefcase, Building2, ChevronDown, ChevronUp, Database, Globe2, Loader2, MapPin, RefreshCw, SlidersHorizontal, Sparkles, TrainFront, X } from "lucide-react";
import type { AtlasDataset, JobQueryResult, JobSearchItem, MapBucket, QueryOptions } from "@better-me/opportunities";
import { countryName } from "../atlas-filter-presets";
import type { createAtlasSearchPlan } from "../atlas-search-plan";
import { AtlasBackgroundEnrichmentStatus } from "../AtlasBackgroundEnrichmentStatus";
import { AtlasEmptyJobList } from "../AtlasEmptyJobList";
import { AtlasLivePlatformQuickSearch } from "../AtlasLivePlatformQuickSearch";
import { AtlasNearbyRadar, type NearbyRadarCenterView } from "../AtlasNearbyRadar";
import { precisionLabels, type Precision } from "../AtlasPrecisionStrip";
import { AtlasQuickFilters } from "../AtlasQuickFilters";
import type { CardCommuteBadge } from "../card-badges";
import type { AtlasDataMode } from "../connection-session";
import { sanitizeHarvestDiagnostic } from "../harvest-issue-presentation";
import type { HarvestProgressState } from "../harvest-progress-presentation";
import { matchesLiveHarvestQuery, type LiveHarvestView } from "../live-harvest-view";
import type { NearbyIndexedBucket } from "../nearby-company-radar";
import type { createAtlasListingPresenter } from "../presentation";
import { mapBucketPrecisionLabel } from "../prototypes/map-performance";
import type { NearbyCompanyHit, UserGeolocationFix } from "../prototypes/user-location";
import type { useAtlasCommuteHousing } from "../use-atlas-commute-housing";
import type { useBackgroundEnrichment } from "../use-background-enrichment";
import type { useComputedAtlasMetadata } from "../use-computed-metadata";
import type { useHarvestRecovery } from "../use-harvest-recovery";
import { AtlasVirtualizedJobRows } from "./AtlasVirtualizedJobRows";
import type { useAtlasFilterState } from "./useAtlasFilterState";

const AtlasCommuteHousingPanel = lazy(() => import("../AtlasCommuteHousingPanel").then((m) => ({ default: m.AtlasCommuteHousingPanel })));

export interface AtlasResultsAsidePaneProps {
  resultsScrollRef: RefObject<HTMLElement | null>;
  jobListRef: RefObject<HTMLDivElement | null>;
  effectiveFiltersAwake: boolean;
  effectiveRowsAwake: boolean;
  showLiveCardList: boolean;
  liveCardResults: ReactNode;
  activeLiveHarvest: LiveHarvestView | null;
  scopedLiveHarvest: LiveHarvestView | null;
  liveHarvest: LiveHarvestView | null;
  liveHarvestQuery: Parameters<typeof matchesLiveHarvestQuery>[1];
  liveScopeActive: boolean;
  preferLiveResults: boolean;
  setPreferLiveResults: Dispatch<SetStateAction<boolean>>;
  liveCommitStats: { totalAdded: number; totalUpdated: number } | undefined;
  showHarvestStatus: boolean;
  harvestStage: HarvestProgressState | null;
  harvestRecovery: ReturnType<typeof useHarvestRecovery>;
  canActOnHarvestRecovery: boolean;
  discardHarvestRecovery: () => Promise<void>;
  sourceSearching: boolean;
  stoppingHarvest: boolean;
  querying: boolean;
  data: AtlasDataset | null;
  resultData: AtlasDataset | null;
  result: JobQueryResult | null;
  listPage: JobQueryResult | null;
  listIdentity: object;
  listResultIdentity: object | null;
  visibleItems: JobSearchItem[];
  pageIndex: number;
  setPageIndex: Dispatch<SetStateAction<number>>;
  bucket: MapBucket | null;
  setBucket: (bucket: MapBucket | null) => void;
  cityPick: MapBucket | undefined;
  levelPick: Precision | undefined;
  clearPrecisionPick: () => void;
  mappableCoordinateCount: number;
  mappableLocationCount: number;
  mappableJobCount: number;
  cityReferencesLength: number;
  cityReferenceJobCount: number;
  penetratedCount: number;
  broaderCounts: { domestic: number; global: number } | null;
  selectedId: string;
  selectedJobTitle?: string;
  presentListing: ReturnType<typeof createAtlasListingPresenter> | undefined;
  stableCommuteBadges: ReadonlyMap<string, CardCommuteBadge>;
  commuteHousing: ReturnType<typeof useAtlasCommuteHousing>;
  filters: ReturnType<typeof useAtlasFilterState>;
  foreignOrigins: string[];
  foreignFilterMissingControllerEvidence: boolean;
  coverage: ReturnType<typeof useComputedAtlasMetadata>["coverage"];
  colors: NonNullable<QueryOptions["colorConfig"]>;
  anchor: QueryOptions["anchor"];
  latitude: string;
  longitude: string;
  backgroundEnrichment: ReturnType<typeof useBackgroundEnrichment>;
  activeRadarTarget: (NearbyRadarCenterView & { hints: Record<string, string> }) | null;
  userLocationFix: UserGeolocationFix | null;
  nearbyCompanies: NearbyCompanyHit[];
  nearbyIndexedBuckets: NearbyIndexedBucket[];
  nearbyLoading: boolean;
  nearbyError: string;
  nearbyRadiusMeters: number;
  nearbyRadarCollapsed: boolean;
  selectedNearbyCompanyId: string | undefined;
  anchorSyncedToFix: boolean;
  nearbySelection: { kind: "company" | "office"; id: string; label: string } | undefined;
  setNearbySelection: Dispatch<SetStateAction<{ kind: "company" | "office"; id: string; label: string } | undefined>>;
  onToggleRadarCollapsed: () => void;
  onChangeRadarRadius: (radius: number) => void;
  onRefreshRadar: () => void;
  onReturnToMyLocation: () => void;
  onUseFixAsJobAnchor: () => void;
  onSelectNearbyCompany: (company: NearbyCompanyHit | null) => void;
  onFilterNearbyCompanyJobs: (company: NearbyCompanyHit) => void;
  onHarvestNearbyCompanyJobs: (company: NearbyCompanyHit) => void;
  onSelectIndexedNearbyBucket: (entry: NearbyIndexedBucket) => void;
  toggleResumeMatch: () => void;
  resetFilters: () => void;
  onOpenHomeSettings: () => void;
  onOpenCollection: () => void;
  onOpenConnectionSettings: () => void;
  onOpenPlatformSettings: () => void;
  onOpenOpportunitySources?: () => void;
  searchLivePlatformsOnly: () => Promise<void>;
  onLiveCaptureNow: (() => void) | undefined;
  currentSearchPlan: ReturnType<typeof createAtlasSearchPlan>;
  embeddedRecruitment: boolean;
  emptyIndex: boolean;
  dataLoading: boolean;
  dataMode: AtlasDataMode;
  connected: boolean;
  hasSearchableSources: boolean;
  handleCardOpen: (item: JobSearchItem) => void;
  handleCardLocate: (item: JobSearchItem) => void;
  t: (zh: string, en: string) => string;
}

export function AtlasResultsAsidePane(p: AtlasResultsAsidePaneProps) {
  const {
    resultsScrollRef, jobListRef, effectiveFiltersAwake, effectiveRowsAwake,
    showLiveCardList, liveCardResults, activeLiveHarvest, liveHarvest,
    liveHarvestQuery, liveScopeActive, preferLiveResults, setPreferLiveResults,
    liveCommitStats, showHarvestStatus, harvestStage, harvestRecovery,
    canActOnHarvestRecovery, discardHarvestRecovery, sourceSearching,
    stoppingHarvest, querying, data, resultData, result, listPage, listIdentity,
    listResultIdentity, visibleItems, pageIndex, setPageIndex, bucket, setBucket,
    cityPick, levelPick, clearPrecisionPick, mappableCoordinateCount,
    mappableLocationCount, mappableJobCount, cityReferencesLength,
    cityReferenceJobCount, penetratedCount, broaderCounts, selectedId,
    selectedJobTitle, presentListing, stableCommuteBadges, commuteHousing,
    filters, foreignOrigins, foreignFilterMissingControllerEvidence, coverage,
    colors, anchor, latitude, longitude, backgroundEnrichment, activeRadarTarget,
    userLocationFix, nearbyCompanies, nearbyIndexedBuckets, nearbyLoading,
    nearbyError, nearbyRadiusMeters, nearbyRadarCollapsed, selectedNearbyCompanyId,
    anchorSyncedToFix, nearbySelection, setNearbySelection, onToggleRadarCollapsed,
    onChangeRadarRadius, onRefreshRadar, onReturnToMyLocation, onUseFixAsJobAnchor,
    onSelectNearbyCompany, onFilterNearbyCompanyJobs, onHarvestNearbyCompanyJobs,
    onSelectIndexedNearbyBucket, toggleResumeMatch, resetFilters, onOpenHomeSettings,
    onOpenCollection, onOpenConnectionSettings, onOpenPlatformSettings,
    onOpenOpportunitySources, searchLivePlatformsOnly, onLiveCaptureNow,
    currentSearchPlan, embeddedRecruitment, emptyIndex, dataLoading, dataMode,
    connected, hasSearchableSources, handleCardOpen, handleCardLocate, t,
  } = p;

  const {
    resumePrefill, resumeMatchQuery, resumeMatchActive, applyResumePrefill,
    filtersCollapsed, setFiltersCollapsed, activeFilterCount, activeFilterPills,
    mncView, ownership, setOwnership, origin, setOrigin, employmentSignalFilter,
    setEmploymentSignalFilter, hybridOnly, setHybridOnly, englishEnvOnly,
    setEnglishEnvOnly, rndCenterOnly, setRndCenterOnly, platformFilter,
    setPlatformFilter, salaryFilter, setSalaryFilter, distanceFilter,
    setDistanceFilter, pubFilter, setPubFilter, maxKm, setMaxKm, text,
    aiPenetratedOnly, setAiPenetratedOnly, aiBannerDismissed, setAiBannerDismissed,
    handleSelectMncView, sort, setSort, direction, setDirection, originalCurrency,
    setOriginalCurrency, pageSize, setPageSize, chinaFilter, regionText,
    setMode, setChinaSelection, setSalaryMin, setSalaryMax, country, setCountry,
    setRegion, setRegionText,
  } = filters;

  const loadingRows = dataLoading || querying || sourceSearching;

  return (<>
    <aside ref={resultsScrollRef} className={`atlas-results ${showLiveCardList ? "is-live-source-results" : ""}`}>
      <div className="atlas-spatial-lens-bar" role="group" aria-label={t("空间决策模式", "Spatial decision lens")}>
        <button type="button" className={commuteHousing.lens === "jobs" ? "is-active" : ""} aria-pressed={commuteHousing.lens === "jobs"} onClick={() => commuteHousing.setLens("jobs")}>
          <Briefcase size={13} aria-hidden="true" />
          <span>{t("岗位探索", "Jobs")}</span>
        </button>
        <button type="button" className={commuteHousing.lens === "commute" ? "is-active" : ""} aria-pressed={commuteHousing.lens === "commute"} onClick={() => commuteHousing.setLens("commute")}>
          <TrainFront size={13} aria-hidden="true" />
          <span>{t("通勤等时圈", "Commute")}</span>
        </button>
        <button type="button" className={commuteHousing.lens === "housing" ? "is-active" : ""} aria-pressed={commuteHousing.lens === "housing"} onClick={() => commuteHousing.setLens("housing")}>
          <Building2 size={13} aria-hidden="true" />
          <span>{t("租房与黄金圈", "Housing")}</span>
          {commuteHousing.housingCandidates.length > 0 && <b className="atlas-lens-count">{commuteHousing.housingCandidates.length}</b>}
        </button>
      </div>
      {commuteHousing.lens !== "jobs" && (
        <Suspense fallback={<p className="atlas-small" role="status">{t("正在准备通勤与租房空间决策模块…", "Loading commute & housing module…")}</p>}>
          <AtlasCommuteHousingPanel
            lens={commuteHousing.lens}
            onChangeLens={commuteHousing.setLens}
            anchors={commuteHousing.anchors}
            activeAnchor={commuteHousing.activeAnchor}
            onUpsertAnchor={commuteHousing.handleUpsertAnchor}
            onDeleteAnchor={commuteHousing.handleDeleteAnchor}
            onSelectAnchor={commuteHousing.handleSelectAnchor}
            mode={commuteHousing.mode}
            onChangeMode={commuteHousing.setMode}
            departureSlot={commuteHousing.departureSlot}
            onChangeDepartureSlot={commuteHousing.setDepartureSlot}
            maxCommuteMinutes={commuteHousing.maxCommuteMinutes}
            onChangeMaxCommuteMinutes={commuteHousing.setMaxCommuteMinutes}
            showIsochrones={commuteHousing.showIsochrones}
            onToggleIsochrones={commuteHousing.setShowIsochrones}
            sortByCommute={commuteHousing.sortByCommute}
            onToggleSortByCommute={commuteHousing.toggleSortByCommute}
            activeRouteJobTitle={selectedJobTitle}
            activeRoute={commuteHousing.activeRoute}
            amapConfigured={commuteHousing.amapConfigured}
            mappableJobs={commuteHousing.mappableJobs}
            selectedSweetSpotJobIds={commuteHousing.selectedSweetSpotJobIds}
            onChangeSweetSpotJobIds={commuteHousing.setSelectedSweetSpotJobIds}
            includePartnerInSweetSpot={commuteHousing.includePartnerInSweetSpot}
            onTogglePartnerInSweetSpot={commuteHousing.setIncludePartnerInSweetSpot}
            sweetSpots={commuteHousing.sweetSpots}
            selectedSweetSpotId={commuteHousing.selectedSweetSpotId}
            onSelectSweetSpot={commuteHousing.handleSelectSweetSpot}
            housingCandidates={commuteHousing.housingCandidates}
            selectedHousingId={commuteHousing.selectedHousingId}
            onSelectHousingCandidate={commuteHousing.handleSelectHousingCandidate}
            onUpsertHousingCandidate={commuteHousing.handleUpsertHousingCandidate}
            onDeleteHousingCandidate={commuteHousing.handleDeleteHousingCandidate}
            pickingMode={commuteHousing.pickingMode}
            onRequestMapPick={commuteHousing.setPickingMode}
            lastMapPickedCoord={commuteHousing.lastMapPickedCoord}
            hideLensSwitcher
            scopedL2Quotes={commuteHousing.scopedL2Quotes}
          />
        </Suspense>
      )}
      <div className="atlas-results-heading">
        <div className="atlas-results-heading-left">
          <span className="atlas-eyebrow">YOUR OPPORTUNITY RADAR</span>
          <h2>
            {showLiveCardList ? "原站实时岗位" : bucket?.label ?? nearbySelection?.label ?? (liveScopeActive ? "本轮已入库岗位" : t("探索机会", "Explore opportunities"))}{" "}
            <span>
              {showLiveCardList
                ? activeLiveHarvest?.totalCards
                : commuteHousing.lens === "commute" && commuteHousing.maxCommuteMinutes !== undefined && commuteHousing.activeAnchor
                  ? (listPage?.totalJobs ?? 0) <= pageSize
                    ? commuteHousing.displayedVisibleItems.length
                    : listPage?.totalJobs ?? result?.totalJobs ?? "—"
                  : bucket
                    ? bucket.jobCount
                    : cityPick
                      ? cityPick.jobCount
                      : levelPick
                        ? listResultIdentity === listIdentity
                          ? listPage?.totalJobs ?? "—"
                          : "—"
                        : result?.totalJobs ?? "—"}
            </span>
          </h2>
          {!showLiveCardList && result && (
            <p className="atlas-results-map-summary" role="status">
              <MapPin size={12} aria-hidden="true" />
              {mappableCoordinateCount.toLocaleString("zh-CN")} 个坐标点 · {mappableLocationCount.toLocaleString("zh-CN")} 个来源地址 · 覆盖 {mappableJobCount.toLocaleString("zh-CN")} 岗{cityReferencesLength > 0 ? ` · ${cityReferencesLength.toLocaleString("zh-CN")} 个城市参考（${cityReferenceJobCount.toLocaleString("zh-CN")} 岗）` : ""}
            </p>
          )}
          {(levelPick || cityPick) && <button type="button" className="atlas-city-clear-btn" onClick={clearPrecisionPick}>{cityPick ? `${cityPick.label} · 城市参考` : precisionLabels[levelPick!]} · 清除筛选</button>}
          {bucket && <p className="atlas-selected-location-note" role="status">地图点位 · {mapBucketPrecisionLabel(bucket)} · 招聘来源见下方岗位详情</p>}
        </div>
        <div className="atlas-results-heading-actions">
          {resumePrefill.hasResumeData && resumeMatchQuery && !activeLiveHarvest && (
            <button
              type="button"
              className={`atlas-resume-match-btn ${resumeMatchActive ? "is-active" : ""}`}
              aria-pressed={resumeMatchActive}
              onClick={toggleResumeMatch}
              title={resumeMatchActive ? `点击清除「${resumeMatchQuery}」简历筛选，查看全部岗位` : `按当前简历方向「${resumeMatchQuery}」一键筛选已收录岗位`}
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>{resumeMatchActive ? `已匹配 · ${resumeMatchQuery}` : "匹配我的简历"}</span>
              {resumeMatchActive && <X size={12} aria-hidden="true" />}
            </button>
          )}
          {liveHarvest && matchesLiveHarvestQuery(liveHarvest, liveHarvestQuery) && !bucket && (
            <button type="button" className="atlas-city-clear-btn" onClick={() => setPreferLiveResults(!preferLiveResults)}>
              {liveScopeActive ? "查看索引" : "查看实时结果"}
            </button>
          )}
          {nearbySelection && <button type="button" className="atlas-city-clear-btn" onClick={() => setNearbySelection(undefined)}>清除附近办公点筛选</button>}
          {activeLiveHarvest && <button type="button" className="atlas-city-clear-btn" disabled={sourceSearching || stoppingHarvest} onClick={() => void searchLivePlatformsOnly()}>重新实时抓取</button>}
          <span className="atlas-query-progress-slot" aria-hidden="true">{querying && <Loader2 size={16} className="animate-spin text-emerald-500" />}</span>
          {bucket && (
            <button type="button" className="atlas-city-clear-btn" aria-label="取消位置选择" onClick={() => setBucket(null)} title="返回全部位置">
              <X size={13} />
              <span>清除位置</span>
            </button>
          )}
          <button
            type="button"
            hidden={Boolean(activeLiveHarvest)}
            className={`atlas-filter-toggle-btn ${filtersCollapsed ? "is-collapsed" : "is-expanded"}`}
            onClick={() => setFiltersCollapsed((prev) => !prev)}
            aria-expanded={!filtersCollapsed}
            aria-controls="atlas-quick-filters"
            title={filtersCollapsed ? "展开多维筛选条件" : "收起多维筛选条件"}
          >
            <SlidersHorizontal size={13} />
            <span>{filtersCollapsed ? "展开筛选" : "收起筛选"}</span>
            {activeFilterCount > 0 && <span className="atlas-filter-count-badge">{activeFilterCount}</span>}
            {filtersCollapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </button>
        </div>
      </div>

      <AtlasQuickFilters
        active={effectiveFiltersAwake}
        activeFilterCount={activeFilterCount}
        activeFilterPills={activeFilterPills}
        filtersCollapsed={filtersCollapsed}
        hasLiveHarvest={Boolean(activeLiveHarvest)}
        coverage={coverage}
        mncView={mncView}
        ownership={ownership}
        origin={origin}
        foreignOrigins={foreignOrigins}
        colors={colors}
        employmentSignalFilter={employmentSignalFilter}
        hybridOnly={hybridOnly}
        englishEnvOnly={englishEnvOnly}
        rndCenterOnly={rndCenterOnly}
        platformFilter={platformFilter}
        salaryFilter={salaryFilter}
        distanceFilter={distanceFilter}
        pubFilter={pubFilter}
        anchor={anchor}
        latitude={latitude}
        longitude={longitude}
        maxKm={maxKm}
        text={text}
        penetratedCount={penetratedCount}
        aiPenetratedOnly={aiPenetratedOnly}
        result={result}
        onSelectMncView={handleSelectMncView}
        setOwnership={setOwnership}
        setOrigin={setOrigin}
        setEmploymentSignalFilter={setEmploymentSignalFilter}
        setHybridOnly={setHybridOnly}
        setEnglishEnvOnly={setEnglishEnvOnly}
        setRndCenterOnly={setRndCenterOnly}
        setPlatformFilter={setPlatformFilter}
        setSalaryFilter={setSalaryFilter}
        setDistanceFilter={setDistanceFilter}
        setPubFilter={setPubFilter}
        setMaxKm={setMaxKm}
        setAiPenetratedOnly={setAiPenetratedOnly}
        onOpenHomeSettings={onOpenHomeSettings}
        onResetFilters={resetFilters}
        t={t}
      />
      {activeRadarTarget && (
        <AtlasNearbyRadar
          radarCenter={{
            longitude: activeRadarTarget.longitude,
            latitude: activeRadarTarget.latitude,
            label: activeRadarTarget.label,
            origin: activeRadarTarget.origin,
            source: activeRadarTarget.source,
          } satisfies NearbyRadarCenterView}
          hasUserFix={Boolean(userLocationFix && userLocationFix.source !== "ip")}
          companies={nearbyCompanies}
          nearbyBuckets={nearbyIndexedBuckets}
          loading={nearbyLoading}
          error={nearbyError}
          radiusMeters={nearbyRadiusMeters}
          collapsed={nearbyRadarCollapsed}
          selectedCompanyId={selectedNearbyCompanyId}
          anchorSyncedToFix={anchorSyncedToFix}
          sortByDistanceActive={sort === "distance" && direction === "asc"}
          connected={connected}
          busyHarvesting={sourceSearching}
          onToggleCollapsed={onToggleRadarCollapsed}
          onChangeRadius={onChangeRadarRadius}
          onRefresh={onRefreshRadar}
          onReturnToMyLocation={onReturnToMyLocation}
          onUseFixAsJobAnchor={onUseFixAsJobAnchor}
          onSelectCompany={onSelectNearbyCompany}
          onFilterCompanyJobs={onFilterNearbyCompanyJobs}
          onHarvestCompanyJobs={onHarvestNearbyCompanyJobs}
          onSelectIndexedBucket={onSelectIndexedNearbyBucket}
        />
      )}
      {result && resultData !== data && <p className="atlas-small atlas-query-refresh" role="status">索引有更新，正在同步当前结果；可以继续阅读。</p>}
      {liveCardResults && (showLiveCardList ? liveCardResults : <details className="atlas-source-limits atlas-live-card-fold"><summary>原站卡片 · {activeLiveHarvest?.totalCards} 张</summary>{liveCardResults}</details>)}
      {liveCommitStats && !(showHarvestStatus && harvestStage?.stats?.totalAdded === liveCommitStats.totalAdded && harvestStage?.stats?.totalUpdated === liveCommitStats.totalUpdated) && <p className="atlas-small" role="status">本轮已提交：新增 {liveCommitStats.totalAdded} 岗 · 更新 {liveCommitStats.totalUpdated} 岗。地图仍需来源披露的精确坐标。</p>}
      {text.trim() && !sourceSearching && penetratedCount > 0 && !aiBannerDismissed && (
        <div className="atlas-ai-penetration-banner" role="status">
          <div className="atlas-ai-banner-header">
            <div className="atlas-ai-banner-badge-group">
              <span className="atlas-ai-badge-pill"><Sparkles size={11} className="atlas-ai-sparkle-icon" />{t("关键词规则线索", "Keyword rule leads")}</span>
              <span className="atlas-ai-banner-headline">当前筛选内 <strong>{penetratedCount}</strong> 个技术栈匹配的通用标题岗位</span>
            </div>
            <button type="button" className="atlas-ai-banner-close-btn" onClick={() => setAiBannerDismissed(true)} title="收起此提示（可在上方筛选器恢复）" aria-label={t("收起关键词规则提示", "Dismiss keyword rule notice")}><X size={13} /></button>
          </div>
          <div className="atlas-ai-banner-footer">
            <span className="atlas-ai-banner-desc">{t("关键词／别名规则，不是模型分析：", "Keyword and alias rules, not model analysis: ")}<strong>{text.trim()}</strong>{t("。仅看规则线索会隐藏标题直接命中的岗位；请在详情核对原文。", ". This filter hides direct-title matches. Review the source in job details.")}</span>
            <div className="atlas-ai-banner-actions">
              <button type="button" className={`atlas-ai-filter-toggle-btn ${aiPenetratedOnly ? "active" : ""}`} onClick={() => setAiPenetratedOnly((prev) => !prev)}>
                <Sparkles size={11} className="atlas-ai-sparkle-icon" />
                {aiPenetratedOnly ? t("恢复全部岗位", "Show all jobs") : t(`仅看规则线索 (${penetratedCount})`, `Rule leads only (${penetratedCount})`)}
              </button>
              <button type="button" className="atlas-compact-refresh-btn" onClick={() => void searchLivePlatformsOnly()} title="读取原站分页结果并入库；地图仅显示已有真实地址坐标的岗位">
                <RefreshCw size={11} />全网重搜
              </button>
            </div>
          </div>
        </div>
      )}
      {text.trim() && !sourceSearching && (penetratedCount === 0 || aiBannerDismissed) && (
        <div className="atlas-local-cache-banner" role="status">
          <div className="atlas-local-cache-info">
            <Globe2 size={15} className="text-emerald-500 shrink-0" />
            <div className="atlas-local-cache-text-col">
              <span>本机索引当前命中 <strong>{bucket ? bucket.jobCount : result?.totalJobs ?? (querying ? "—" : 0)}</strong> 岗 / 库内共 {data?.jobs.length ?? 0} 岗；原站本轮采集数量见实时回执。</span>
            </div>
          </div>
          <div className="atlas-local-cache-actions">
            {penetratedCount > 0 && aiBannerDismissed && (
              <button type="button" className="atlas-compact-refresh-btn" onClick={() => setAiBannerDismissed(false)} title={t("展开关键词规则提示", "Show keyword rule notice")}>
                <Sparkles size={11} className="text-indigo-500" />{t("规则线索", "Rule leads")} ({penetratedCount})
              </button>
            )}
            <button type="button" className="atlas-local-cache-btn" disabled={sourceSearching || stoppingHarvest} onClick={() => void searchLivePlatformsOnly()} title="读取原站分页结果并入库；地图仅显示已有真实地址坐标的岗位">
              <RefreshCw size={13} />全网重新抓取
            </button>
          </div>
        </div>
      )}
      <details className="atlas-sort-fold">
        <summary><span>{commuteHousing.sortByCommute ? "真实通勤时长" : sort === "relevance" ? "相关度" : sort === "salary" ? "年薪" : sort === "distance" ? "距离" : "更新"} · {commuteHousing.sortByCommute ? "从短到长" : direction === "desc" ? "降序" : "升序"}</span><ChevronDown size={13} aria-hidden="true" className="atlas-disclosure-chevron" /></summary>
        <div className="atlas-sort">
          <select aria-label="岗位排序" value={sort} onChange={(e) => { commuteHousing.setSortByCommute(false); setSort(e.target.value as typeof sort); }}>
            <option value="relevance">相关度</option>
            <option value="salary" disabled={!coverage.salary.sortSupported}>人民币税前年薪下限{!coverage.salary.sortSupported ? " · 暂无可比数据" : ""}</option>
            <option value="distance" disabled={!coverage.distance.ready}>离家直线距离{!coverage.distance.supported ? " · 缺岗位坐标" : !anchor ? " · 请设参照点" : ""}</option>
            <option value="updated">最近更新</option>
          </select>
          <button aria-label={direction === "desc" ? "当前降序，切换升序" : "当前升序，切换降序"} onClick={() => { commuteHousing.setSortByCommute(false); setDirection(direction === "desc" ? "asc" : "desc"); }}>
            <ArrowDownUp size={14} />{direction === "desc" ? "降序" : "升序"}
          </button>
          <label><input type="checkbox" checked={originalCurrency} onChange={(e) => setOriginalCurrency(e.target.checked)} />原币</label>
          <select aria-label="每页条数" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
            <option value={30}>每页 30 岗</option>
            <option value={50}>每页 50 岗</option>
            <option value={100}>每页 100 岗</option>
            <option value={200}>每页 200 岗</option>
          </select>
        </div>
      </details>
      <div ref={jobListRef} className="atlas-job-list" aria-busy={loadingRows}>
        {loadingRows && !visibleItems.length && (
          <div className="atlas-results-loading" role="status">
            <span>{sourceSearching ? "正在从真实来源获取岗位…" : dataLoading ? "正在读取岗位索引…" : "正在匹配岗位…"}</span>
            {[0, 1, 2].map((n) => <div key={n} className="atlas-skeleton-card" aria-hidden="true"><i /><i /><i /></div>)}
          </div>
        )}
        <AtlasVirtualizedJobRows
          items={commuteHousing.displayedVisibleItems}
          hibernated={!effectiveRowsAwake}
          resultsRef={resultsScrollRef}
          listRef={jobListRef}
          selectedId={selectedId}
          presentListing={presentListing}
          data={data}
          hasAnchor={Boolean(anchor)}
          commuteBadges={stableCommuteBadges}
          keyword={text}
          countryName={countryName}
          onOpen={handleCardOpen}
          onLocate={handleCardLocate}
        />
        {commuteHousing.lens === "commute" && commuteHousing.maxCommuteMinutes !== undefined && commuteHousing.activeAnchor && !querying && !sourceSearching && commuteHousing.displayedVisibleItems.length === 0 && (
          <div className="atlas-commute-empty-filter" role="status">
            <span>当前筛选范围内暂无满足单程 ≤ {commuteHousing.maxCommuteMinutes} 分钟的已核实办公点。</span>
            <button type="button" onClick={() => commuteHousing.setMaxCommuteMinutes(undefined)}>取消时长限制</button>
          </div>
        )}
        {!activeLiveHarvest && !visibleItems.length && !loadingRows && !(commuteHousing.lens === "commute" && commuteHousing.maxCommuteMinutes !== undefined && commuteHousing.activeAnchor) && (
          foreignFilterMissingControllerEvidence && !emptyIndex && data ? (
            <div className="atlas-empty atlas-empty-controller-evidence" role="status">
              <strong>{t("暂无已核实外企岗位", "No verified foreign-employer jobs")}</strong>
              <p>{t("缺控股来源证据，不能按品牌或工作地点猜测。", "Missing verified controller evidence; never guessed from brand or office location.")}</p>
              <div className="atlas-empty-actions"><button type="button" className="atlas-empty-primary" onClick={resetFilters}>{t("清除筛选", "Clear filters")}</button></div>
            </div>
          ) : (text.trim() || chinaFilter.selectedProvince || regionText.trim() || country) && !emptyIndex && data ? (
            <AtlasLivePlatformQuickSearch
              {...currentSearchPlan.platform}
              embedded={embeddedRecruitment}
              onLiveCaptureNow={onLiveCaptureNow}
              liveCapturing={sourceSearching || stoppingHarvest}
              onOpenAggregator={onOpenPlatformSettings}
              onResetFilters={resetFilters}
              broaderMatches={broaderCounts ? {
                domesticCount: broaderCounts.domestic,
                globalCount: broaderCounts.global,
                onExpandDomestic: () => { setMode("domestic"); setChinaSelection({}); setSalaryMin(""); setSalaryMax(""); },
                onExpandGlobal: () => { setMode("global"); setCountry(""); setRegion(""); setRegionText(""); setChinaSelection({}); setSalaryMin(""); setSalaryMax(""); },
              } : undefined}
              resumePrefill={resumePrefill.hasResumeData ? { hasResumeData: true, summaryLabel: resumePrefill.summaryLabel, apply: () => applyResumePrefill(coverage.salary.supported) } : undefined}
            />
          ) : (
            <AtlasEmptyJobList
              dataLoading={dataLoading}
              emptyIndex={emptyIndex}
              hasData={Boolean(data)}
              dataMode={dataMode}
              connected={connected}
              hasSearchableSources={hasSearchableSources}
              hasResumeData={resumePrefill.hasResumeData}
              resumeSummaryLabel={resumePrefill.summaryLabel}
              onOpenCollection={onOpenCollection}
              onOpenConnectionSettings={onOpenConnectionSettings}
              onOpenOpportunitySources={onOpenOpportunitySources}
              onResetFilters={resetFilters}
              onOpenPlatformSearch={onOpenPlatformSettings}
              onApplyResumePrefill={() => applyResumePrefill(coverage.salary.supported)}
            />
          )
        )}
        {effectiveRowsAwake && visibleItems.length > 0 && result && (listPage?.totalJobs ?? 0) > pageSize && (
          <nav className="atlas-pager" aria-label="岗位分页">
            <button type="button" disabled={pageIndex === 0 || querying} onClick={() => setPageIndex((index) => Math.max(0, index - 1))}>上一页</button>
            <span>第 {pageIndex * pageSize + 1}–{pageIndex * pageSize + visibleItems.length} 条，共 {listPage?.totalJobs ?? 0} 条</span>
            <button type="button" disabled={querying || (pageIndex + 1) * pageSize >= (listPage?.totalJobs ?? 0)} onClick={() => setPageIndex((index) => index + 1)}>下一页</button>
          </nav>
        )}
      </div>
      {result && listPage && <details className="atlas-list-note">
        <summary><span>薪资比较口径</span><ChevronDown size={13} aria-hidden="true" className="atlas-disclosure-chevron" /></summary>
        <p>统一比较税前固定年薪，奖金与股票不混入。未知薪资、缺少有效汇率和未知距离放在排序末尾。{result?.unknownSalaryCount ?? 0} 个岗位薪资暂不可比较。</p>
      </details>}
    </aside>
    <div className="atlas-list-status">
      <AtlasBackgroundEnrichmentStatus state={backgroundEnrichment} />
      {!showHarvestStatus && harvestRecovery.state.message && (
        <div className="atlas-harvest-recovery" data-phase={harvestRecovery.state.phase} role={harvestRecovery.state.phase === "error" ? "alert" : "status"}>
          <Database size={14} aria-hidden="true" />
          <span>{sanitizeHarvestDiagnostic(harvestRecovery.state.message)}</span>
          {canActOnHarvestRecovery && <button type="button" onClick={() => void harvestRecovery.continuePrevious().catch(() => {})}>继续上次采集</button>}
          {canActOnHarvestRecovery && harvestRecovery.state.recoveryId && <button type="button" onClick={() => void discardHarvestRecovery()}>丢弃恢复记录</button>}
        </div>
      )}
    </div>
  </>);
}
