import { AtlasCustomConditions } from "../AtlasCustomConditions";
import { lazy, Suspense, useRef, type Dispatch, type MutableRefObject, type ReactElement, type SetStateAction } from "react";
import { AlertTriangle, Check, Database, Globe2, Home, Loader2, MapPin, Palette, RefreshCw, ShieldCheck, SlidersHorizontal, Sparkles } from "lucide-react";
import type { AtlasDataset, JobQueryResult, JobSearchItem, QueryOptions } from "@better-me/opportunities";
import { ReviewedCardsCaptureSchema, type ReviewedCardsCapture } from "@better-me/source-adapters/browser-contracts";
import { readRuntimeConnection } from "../../../lib/runtime-connection";
import { emitShellEvent } from "../../../lib/shell-bus";
import type { RecruitmentProvider } from "../../../lib/recruitment-accounts-client";
import { recruitmentProviderForPlatform } from "../../../lib/recruitment-accounts-client";
import type { resumeDiscoveryCriteria } from "../../../lib/resume-discovery-criteria";
import type { OpportunitySeed } from "../../OpportunityWorkspace";
import type { AtlasAggregateProgress, AtlasAggregateSource } from "../aggregate-search";
import { FOREIGN_REGION_GROUPS } from "../atlas-filter-presets";
import { planAtlasPlatformSearch, type createAtlasSearchPlan } from "../atlas-search-plan";
import { AtlasActivityRail } from "../AtlasActivityRail";
import { AtlasRegionFilters } from "../AtlasPrimarySearchBar";
import { AtlasSearchProgress } from "../AtlasSearchProgress";
import { AtlasSettingsDialog } from "../AtlasSettingsDialog";
import { AtlasSettingsModalBody } from "../AtlasSettingsModalBody";
import { AtlasToolbarMenu } from "../AtlasToolbarMenu";
import type { AtlasConnectionIdentity, AtlasDataMode } from "../connection-session";
import { finiteProgressStat, type HarvestProgressState } from "../harvest-progress-presentation";
import type { LiveHarvestView } from "../live-harvest-view";
import { PlatformSearchLinks } from "../PlatformSearchLinks";
import { RecruitmentAccountsPanel } from "../RecruitmentAccountsPanel";
import "./atlas-source-settings.css";
import type { useAtlasMapReferences } from "../use-atlas-map-references";
import type { useBackgroundEnrichment } from "../use-background-enrichment";
import type { useComputedAtlasMetadata } from "../use-computed-metadata";
import type { useHarvestRecovery } from "../use-harvest-recovery";
import type { useAtlasFilterState } from "./useAtlasFilterState";

const AtlasResumeDiscovery = lazy(() => import("../AtlasResumeDiscovery").then((m) => ({ default: m.AtlasResumeDiscovery })));
const AtlasSourcesPanel = lazy(() => import("../AtlasSourcesPanel").then((m) => ({ default: m.AtlasSourcesPanel })));
const AtlasSourceCandidateReview = lazy(() => import("../AtlasSourceCandidateReview").then((m) => ({ default: m.AtlasSourceCandidateReview })));
const AtlasReviewedCardImport = lazy(() => import("../AtlasReviewedCardImport").then((m) => ({ default: m.AtlasReviewedCardImport })));
const AtlasReconciliationPanel = lazy(() => import("../AtlasReconciliationPanel").then((m) => ({ default: m.AtlasReconciliationPanel })));

export interface AtlasCommandSettingsModalProps {
  active: boolean;
  resumeIdentity?: string;
  showingDiscovery: boolean;
  closeDiscovery: () => void;
  discoveryCriteria: ReturnType<typeof resumeDiscoveryCriteria> | undefined;
  discoveredCompany: string;
  setDiscoveredCompany: Dispatch<SetStateAction<string>>;
  settings: "connection" | "home" | "colors" | "maps" | null;
  setSettings: Dispatch<SetStateAction<"connection" | "home" | "colors" | "maps" | null>>;
  basemapId: string;
  setBasemapId: Dispatch<SetStateAction<string>>;
  setMapError: Dispatch<SetStateAction<string>>;
  endpoint: string;
  token: string;
  connecting: boolean;
  connectionError: string;
  devAutoConnectSuppressed: MutableRefObject<boolean>;
  restoreConnection: MutableRefObject<boolean>;
  connect: (identity: AtlasConnectionIdentity, remember: boolean) => Promise<void>;
  changeConnection: (field: "endpoint" | "token", value: string) => void;
  disconnect: () => void;
  retryIndexConnection: () => void;
  latitude: string;
  longitude: string;
  setLatitude: Dispatch<SetStateAction<string>>;
  setLongitude: Dispatch<SetStateAction<string>>;
  anchor: QueryOptions["anchor"];
  setAnchor: (val: QueryOptions["anchor"]) => void;
  homeError: string;
  setHomeError: Dispatch<SetStateAction<string>>;
  colors: NonNullable<QueryOptions["colorConfig"]>;
  setColors: Dispatch<SetStateAction<NonNullable<QueryOptions["colorConfig"]>>>;
  colorsMessage: string;
  setColorsMessage: Dispatch<SetStateAction<string>>;
  commandOpen: boolean;
  commandSection?: "filters" | "platforms" | "status" | null;
  setCommandSection: Dispatch<SetStateAction<"filters" | "platforms" | "status" | null>>;
  showRecruitmentAccounts: (provider?: RecruitmentProvider) => void;
  openHarvestLogin: () => void;
  dataMode: AtlasDataMode;
  setDataMode: Dispatch<SetStateAction<AtlasDataMode>>;
  chooseDataMode: (next: AtlasDataMode) => void;
  dataLoading: boolean;
  indexError: string;
  indexState: "attention" | "working" | "ready" | "idle";
  data: AtlasDataset | null;
  liveData: AtlasDataset | null;
  setLiveData: Dispatch<SetStateAction<AtlasDataset | null>>;
  localData: AtlasDataset | null;
  localError: string;
  localWarnings: number;
  localLoading: boolean;
  setLocalReload: Dispatch<SetStateAction<number>>;
  connected: boolean;
  reconciliationOpen: boolean;
  setReconciliationOpen: Dispatch<SetStateAction<boolean>>;
  sourcesOpen: boolean;
  setSourcesOpen: Dispatch<SetStateAction<boolean>>;
  onOpenOpportunitySources?: () => void;
  onSaveOpportunity: (seed: OpportunitySeed) => void;
  onAnalyzeDiscovery?: import("../AtlasResumeDiscovery").AtlasResumeDiscoveryProps["onAnalyzeJob"];
  filters: ReturnType<typeof useAtlasFilterState>;
  countryOptions: ReactElement[];
  originOptions: ReactElement[];
  foreignOrigins: string[];
  regions: ReadonlyArray<{ id: string; label: string; jobs: number; countryCodes: string[] }>;
  computedMetadata: ReturnType<typeof useComputedAtlasMetadata>;
  mapReferences: ReturnType<typeof useAtlasMapReferences>;
  backgroundEnrichment: ReturnType<typeof useBackgroundEnrichment>;
  harvestFailed: boolean;
  harvestCancelled: boolean;
  sourceSearching: boolean;
  stoppingHarvest: boolean;
  activeLiveHarvest: LiveHarvestView | null;
  harvestStage: HarvestProgressState | null;
  mapError: string;
  querying: boolean;
  result: JobQueryResult | null;
  mappableJobCount: number;
  mapLevel: "location" | "city";
  intervenePlatforms: string[];
  embeddedRecruitment: boolean;
  canActOnHarvestRecovery: boolean;
  harvestRecovery: ReturnType<typeof useHarvestRecovery>;
  selectedSearchSources: AtlasDataset["sources"];
  platformReady: boolean;
  platformCapabilityMessage: string;
  platformDedicated?: boolean;
  platformZhaopin?: boolean;
  currentSearchPlan: ReturnType<typeof createAtlasSearchPlan>;
  cardReview: ReviewedCardsCapture | undefined;
  setCardReview: Dispatch<SetStateAction<ReviewedCardsCapture | undefined>>;
  searchConcurrency: number;
  searchDepth: "quick" | "standard" | "deep";
  searchProgress: AtlasAggregateProgress | null;
  cancelSourceSearch: () => void;
  sourceReview: AtlasAggregateSource | undefined;
  setSourceReview: Dispatch<SetStateAction<AtlasAggregateSource | undefined>>;
  showHarvestStatus: boolean;
  sourceSearchMessage: string;
  setSourceSearchMessage: Dispatch<SetStateAction<string>>;
  sourceSearchError: string;
  setSourceSearchError: Dispatch<SetStateAction<string>>;
  matchingPageItems: JobSearchItem[];
  unlocatedCount: number;
  listTotal?: number;
  beginAddressEnrichment: () => void;
  beginAddressReview: () => void;
  cityReferenceCount: number;
  queryError: string;
  resetFilters: () => void;
  authHubOpen: boolean;
  setAuthHubOpen: Dispatch<SetStateAction<boolean>>;
  authHubProvider: RecruitmentProvider | undefined;
  onRequestCollection: (providers: readonly RecruitmentProvider[]) => void;
  t: (zh: string, en: string) => string;
}

export function AtlasCommandSettingsModal(p: AtlasCommandSettingsModalProps) {
  const {
    active, resumeIdentity, showingDiscovery, closeDiscovery, discoveryCriteria,
    discoveredCompany, setDiscoveredCompany, settings, setSettings, basemapId, setBasemapId,
    setMapError, endpoint, token, connecting, connectionError, devAutoConnectSuppressed,
    restoreConnection, connect, changeConnection, disconnect, retryIndexConnection,
    latitude, longitude, setLatitude, setLongitude, anchor, setAnchor, homeError, setHomeError,
    colors, setColors, colorsMessage, setColorsMessage, commandOpen, commandSection, setCommandSection,
    showRecruitmentAccounts, openHarvestLogin, dataMode, setDataMode,
    chooseDataMode, dataLoading, indexError, indexState, data, liveData, setLiveData,
    localData, localError, localWarnings, localLoading, setLocalReload, connected,
    reconciliationOpen, setReconciliationOpen, sourcesOpen, setSourcesOpen,
    onOpenOpportunitySources, onSaveOpportunity, onAnalyzeDiscovery, filters, countryOptions, originOptions,
    foreignOrigins, regions, computedMetadata, mapReferences, backgroundEnrichment,
    harvestFailed, harvestCancelled, sourceSearching, stoppingHarvest, activeLiveHarvest,
    harvestStage, mapError, querying, result, mappableJobCount, mapLevel, intervenePlatforms,
    embeddedRecruitment, canActOnHarvestRecovery, harvestRecovery,
    selectedSearchSources, platformReady, platformCapabilityMessage, platformDedicated,
    platformZhaopin, currentSearchPlan, cardReview, setCardReview, searchConcurrency,
    searchDepth, searchProgress, cancelSourceSearch, sourceReview, setSourceReview,
    showHarvestStatus, sourceSearchMessage, setSourceSearchMessage, sourceSearchError,
    setSourceSearchError, matchingPageItems, unlocatedCount, listTotal, beginAddressEnrichment, beginAddressReview, cityReferenceCount,
    queryError, resetFilters, authHubOpen, setAuthHubOpen, authHubProvider,
    onRequestCollection, t,
  } = p;

  const {
    mode, text, setText, chinaSelection, setChinaSelection, chinaCities, chinaDistricts,
    country, setCountry, region, setRegion, regionText, setRegionText, resumePrefill,
    resumeSkillChips, prefillNotice, applyResumePrefill, applyKeywordChip, ownership,
    setOwnership, origin, setOrigin, source, setSource, salaryMin, setSalaryMin,
    salaryMax, setSalaryMax, maxKm, setMaxKm, setDistanceFilter, sort, setSort,
    includeUnclassified, setIncludeUnclassified, chinaFilter,
  } = filters;
  const coverage = computedMetadata.coverage;
  const foreignView = filters.mncView === "china-mnc" || filters.mncView === "remote-apac";
  const reviewSource = sourceReview ? liveData?.sources.find((entry) => entry.sourceId === sourceReview.sourceId) : undefined;
  const hosted = readRuntimeConnection()?.mode === "docker";
  const selectedSection = commandSection ?? "filters";
  const sourceToolsTrigger = useRef<HTMLButtonElement>(null);
  function closeSourceTools() {
    setSourcesOpen(false);
    setDiscoveredCompany("");
    sourceToolsTrigger.current?.focus({ preventScroll: true });
  }
  const hasReconciliation = Boolean(active && reconciliationOpen && connected && dataMode === "live" && liveData);
  const hasPlatformTool = sourcesOpen || hasReconciliation;
  const settingsTitles = {
    maps: "地图与街道底图",
    connection: t("连接你的本机岗位索引", "Connect your local job index"),
    home: "离家距离 · 私人参照点",
    colors: "企业控股来源配色",
  };

  return (
    <>
      {showingDiscovery && (
        <AtlasSettingsDialog title={t("按简历发现官网岗位", "Discover employer jobs")} onClose={closeDiscovery} closeLabel={t("关闭岗位发现", "Close job discovery")} className="atlas-discovery-dialog">
          {!token.trim() && <button type="button" onClick={retryIndexConnection} disabled={connecting}>{connecting ? t("正在连接…", "Connecting…") : t("连接本机岗位服务", "Connect local job service")}</button>}
          <Suspense fallback={<p role="status">{t("正在打开岗位发现…", "Opening job discovery…")}</p>}>
            <AtlasResumeDiscovery
              key={resumeIdentity}
              endpoint={endpoint}
              token={token}
              {...discoveryCriteria}
              targetRole={text.trim() || discoveryCriteria?.targetRole}
              location={currentSearchPlan.platform.regionText || discoveryCriteria?.location}
              onManageSources={(company) => { closeDiscovery(); setDiscoveredCompany(company ?? ""); setCommandSection("platforms"); setSourcesOpen(true); }}
              onCollected={retryIndexConnection}
              onOpenOpportunity={jobId => { closeDiscovery(); emitShellEvent("betterme:open-opportunity", { jobId }); }}
              onAnalyzeJob={onAnalyzeDiscovery ? job => { closeDiscovery(); onAnalyzeDiscovery(job); } : undefined}
            />
          </Suspense>
        </AtlasSettingsDialog>
      )}
      {active && settings && (
        <AtlasSettingsDialog title={settingsTitles[settings]} onClose={() => setSettings(null)}>
          <AtlasSettingsModalBody
            settings={settings}
            basemapId={basemapId}
            setBasemapId={setBasemapId}
            setMapError={setMapError}
            endpoint={endpoint}
            token={token}
            connecting={connecting}
            connectionError={connectionError}
            devAutoConnectSuppressed={devAutoConnectSuppressed}
            restoreConnection={restoreConnection}
            onConnect={connect}
            onChangeConnection={changeConnection}
            onDisconnect={disconnect}
            latitude={latitude}
            longitude={longitude}
            setLatitude={setLatitude}
            setLongitude={setLongitude}
            anchor={anchor}
            setAnchor={setAnchor}
            homeError={homeError}
            setHomeError={setHomeError}
            setMaxKm={setMaxKm}
            setDistanceFilter={setDistanceFilter}
            sort={sort}
            setSort={setSort}
            onClose={() => setSettings(null)}
            colors={colors}
            setColors={setColors}
            colorsMessage={colorsMessage}
            setColorsMessage={setColorsMessage}
          />
        </AtlasSettingsDialog>
      )}
      <AtlasSettingsDialog
        id="atlas-settings-dialog"
        open={commandOpen && active}
        title={t("岗位地图设置", "Job map settings")}
        closeLabel="关闭筛选与设置"
        className="atlas-workspace-controls"
        onClose={() => setCommandSection(null)}
        navigation={
          <nav className="atlas-settings-navigation atlas-settings-switch" aria-label={t("设置区块", "Settings sections")}>
            <div className="atlas-settings-primary-nav" role="group" aria-label={t("工作区设置", "Workspace settings")}>
              <button type="button" aria-controls="atlas-settings-filters" aria-pressed={selectedSection === "filters"} onClick={() => setCommandSection("filters")}>{t("筛选岗位", "Filters")}</button>
              <button type="button" aria-controls="atlas-settings-platforms" aria-pressed={selectedSection === "platforms"} onClick={() => setCommandSection("platforms")}>{t("岗位来源", "Job sources")}</button>
            </div>
            <button type="button" className="atlas-settings-status-link" aria-controls="atlas-settings-status" aria-pressed={selectedSection === "status"} onClick={() => setCommandSection("status")}>{t("运行详情", "Status")}</button>
          </nav>
        }
      >
        <div className="atlas-command">
          <section id="atlas-settings-filters" className="atlas-settings-section" hidden={selectedSection !== "filters"} tabIndex={-1} aria-labelledby="atlas-settings-filters-title">
            <h3 id="atlas-settings-filters-title">筛选条件</h3>
            {commandOpen && (
              <div className="atlas-settings-scope">
                <label>岗位关键词<input aria-label="筛选关键词" value={text} onChange={(event) => setText(event.target.value)} placeholder="岗位、技能或公司" /></label>
                <AtlasRegionFilters fieldPrefix="设置中的" {...{ mode, chinaSelection, setChinaSelection, chinaCities, chinaDistricts, country, setCountry, countryOptions, setRegion, regionText, setRegionText, t }} />
              </div>
            )}
            {resumePrefill.hasResumeData && (
              <section className="atlas-resume-prefill-bar" aria-label="简历画像与关键词快捷联动">
                <div className="atlas-prefill-main">
                  <button type="button" className="atlas-prefill-btn" onClick={() => applyResumePrefill(coverage.salary.supported)} title="根据当前简历的目标岗位、目标城市与期望薪资一键自动填入">
                    <Sparkles size={14} aria-hidden="true" />
                    <span>参考当前简历自动填入<strong>（{resumePrefill.summaryLabel}）</strong></span>
                  </button>
                  {(resumePrefill.targetRole || resumeSkillChips.length > 0) && (
                    <div className="atlas-prefill-chips" role="group" aria-label="候选搜索词">
                      <span className="atlas-prefill-hint">快捷词</span>
                      {resumePrefill.targetRole && (
                        <button type="button" className="atlas-chip-btn" aria-pressed={text.trim() === resumePrefill.targetRole.trim()} onClick={() => applyKeywordChip(resumePrefill.targetRole)} title={`设为搜索关键词：${resumePrefill.targetRole}`}>
                          {resumePrefill.targetRole}
                        </button>
                      )}
                      {resumeSkillChips.map((skill) => (
                        <button key={skill} type="button" className="atlas-chip-btn" aria-pressed={text.trim() === skill.trim()} onClick={() => applyKeywordChip(skill)} title={`设为搜索关键词：${skill}`}>
                          {skill}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {prefillNotice && <p className="atlas-prefill-notice" role="status"><Check size={13} aria-hidden="true" />{prefillNotice}</p>}
              </section>
            )}
            {commandOpen && <AtlasCustomConditions filters={filters} />}
            {commandOpen && (
              <div className="atlas-filters" role="region" aria-label="更多岗位筛选">
                {mode === "global" && <label>工作地区<select aria-label="筛选工作地区" disabled={!regions.length && !region} value={region} onChange={(e) => { setRegion(e.target.value); setRegionText(""); }}><option value="">全部地区</option>{regions.map((entry) => <option key={entry.id} value={entry.id}>{entry.label} · {entry.jobs} 岗</option>)}</select>{!regions.length && <small>当前没有已收录地区选项；可在上方输入城市，再从来源获取。</small>}</label>}
                <label>企业性质<select aria-label="筛选企业性质" value={ownership} disabled={!coverage.totalJobs} onChange={(e) => setOwnership(e.target.value)}><option value="">全部性质</option>{[["private", "民营 / 私有控股"], ["state", "国有控股"], ["joint", "合资 / 共同控制"], ["dispersed", "分散持股"]].map(([id, label]) => <option key={id} value={id} disabled={!coverage.ownership.values.includes(id!)}>{label}</option>)}<option value="unknown">待核实</option></select>{!coverage.ownership.supported && <small>尚无已核实性质，可查看待核实岗位。</small>}</label>
                <label>控股方国家 / 地区<select value={foreignView && origin === "FOREIGN_ALL" ? "" : origin} disabled={!coverage.totalJobs} onChange={(e) => setOrigin(e.target.value)}>
                  <option value="">{foreignView ? "全部境外控股" : "全部来源"}</option>
                  {foreignView && (origin === "CN" || origin === "unknown") && <option value={origin} disabled>{origin === "CN" ? "中国" : "待核实"} · 与当前视角冲突</option>}
                  {!foreignView && foreignOrigins.length > 0 && <option value="FOREIGN_ALL">外企（全部境外控股）</option>}
                  {foreignOrigins.length > 0 && FOREIGN_REGION_GROUPS.map((group) => <option key={group.id} value={group.id}>{group.label}</option>)}
                  {foreignView ? originOptions.filter(option => foreignOrigins.includes(String(option.key))) : originOptions}
                  {!foreignView && <option value="unknown">待核实</option>}
                </select>{!coverage.controller.supported && <small>缺控股来源证据，不能按品牌或工作地点猜测。</small>}</label>
                <label>岗位信息源<select aria-label="筛选岗位信息源" disabled={!coverage.source.supported && !source} value={source} onChange={(e) => setSource(e.target.value)}><option value="">全部来源</option>{coverage.source.options.map((entry) => <option key={entry.id} value={entry.id}>{entry.label} · {entry.jobs} 岗</option>)}</select></label>
                <label>最低年薪（万元 CNY）<input type="number" min="0" disabled={!coverage.salary.supported && !salaryMin} value={salaryMin} onChange={(e) => setSalaryMin(e.target.value)} />{!coverage.salary.supported && <small>{coverage.salary.fxBlockedJobs ? "缺有效汇率，当前薪资无法换算。" : "暂无可比较的税前固定年薪。"}</small>}</label>
                <label>最高年薪（万元 CNY）<input type="number" min="0" disabled={!coverage.salary.supported && !salaryMax} value={salaryMax} onChange={(e) => setSalaryMax(e.target.value)} /></label>
                <label>直线距离上限（km）<input type="number" min="0" max="40100" disabled={!coverage.distance.ready && !maxKm} value={maxKm} onChange={(e) => { setMaxKm(e.target.value); setDistanceFilter(""); }} placeholder={!coverage.distance.supported ? "岗位尚无可用坐标" : coverage.distance.ready ? "不限制" : "先设置参照点"} /><small>{!coverage.distance.supported ? "需岗位位置证据；仅有城市原文不能计算距离。" : !coverage.distance.ready ? "先设置距离参照点。" : `${coverage.distance.jobs} 岗有办公坐标，城市参考不参与距离计算。`}</small></label>
                <button onClick={resetFilters}>清除筛选</button>
                {mode === "domestic" && <label className="atlas-unknown-toggle"><input type="checkbox" checked={includeUnclassified && !chinaFilter.selectedProvince} disabled={Boolean(chinaFilter.selectedProvince)} onChange={(e) => setIncludeUnclassified(e.target.checked)} />{chinaFilter.selectedProvince ? "已选行政范围，只匹配明确披露国家/地区的岗位" : `国内视图包含国家/地区待核实岗位（${coverage.country.missingJobs}）`}</label>}
              </div>
            )}
          </section>
          <section id="atlas-settings-status" className="atlas-settings-section" hidden={selectedSection !== "status"} tabIndex={-1} aria-labelledby="atlas-settings-status-title">
            <h3 id="atlas-settings-status-title">运行状态</h3>
            <div className={`atlas-data-banner ${dataMode}`} data-state={indexState}>
              <div className="atlas-data-context" role="status">
                <span className="atlas-status-dot" aria-hidden="true" />
                <div className="atlas-data-context-copy">
                  <strong>{dataMode === "demo" ? "演示模式 · 非真实招聘" : dataMode === "live" ? (hosted ? "真实来源 · 托管索引" : "真实来源 · 本机索引") : "真实来源 · 当前机会库"}</strong>
                  <span className="atlas-data-meta">{dataMode === "demo" ? "合成样本，不计入真实岗位" : dataLoading ? "正在读取索引…" : indexError ? (data ? "连接异常 · 显示上次已读数据" : "索引尚未读取") : data ? `${data.jobs.length.toLocaleString("zh-CN")} 个来源岗位${dataMode === "live" ? ` · 索引版本 ${data.revision}` : ""}` : "等待连接"}</span>
                </div>
              </div>
              <div className="atlas-data-controls">
                <label className="atlas-data-selector"><span>数据视图</span><select aria-label="岗位数据视图" value={dataMode} onChange={(e) => chooseDataMode(e.target.value as AtlasDataMode)}><option value="local">当前机会库 · 真实来源</option><option value="live">本机采集索引 · 真实来源</option><option value="demo">合成演示 · 仅体验地图</option></select></label>
                <AtlasToolbarMenu className="atlas-banner-tools" label="索引工具">
                  {dataMode === "local" && <button type="button" data-close-menu disabled={localLoading} onClick={() => setLocalReload((n) => n + 1)}><RefreshCw size={15} />{localLoading ? "正在读取…" : "重新读取机会库"}</button>}
                  {dataMode === "live" && <button type="button" data-close-menu disabled={connecting} onClick={retryIndexConnection}><RefreshCw size={15} />重新读取索引</button>}
                  {dataMode === "live" && connected && <button type="button" data-close-menu aria-expanded={reconciliationOpen} onClick={() => { setReconciliationOpen(!reconciliationOpen); setSourcesOpen(false); if (!reconciliationOpen) setCommandSection("platforms"); }}>重复岗位核对</button>}
                  {onOpenOpportunitySources && <button type="button" data-close-menu onClick={onOpenOpportunitySources}>全平台单岗读取（BOSS · 猎聘 · 51 · 领英 · Seek · Indeed · GradConnection）</button>}
                </AtlasToolbarMenu>
                <AtlasToolbarMenu className="atlas-top-actions" label={<><SlidersHorizontal size={15} aria-hidden="true" />地图与连接</>}>
                  <button type="button" data-close-menu onClick={() => setSettings("maps")}><Globe2 size={16} />地图服务</button>
                  <button type="button" data-close-menu onClick={() => setSettings("home")}><Home size={16} />{anchor ? t("已设置家庭参照点", "Home set") : t("设置离家距离", "Set home distance")}</button>
                  <button type="button" data-close-menu onClick={() => setSettings("connection")}><Database size={16} />{t("连接本机服务", "Connect local service")}</button>
                </AtlasToolbarMenu>
              </div>
            </div>
            {localError && dataMode === "local" && <p role="alert" className="atlas-error">{localError}</p>}
            {dataMode === "local" && !!localData?.jobs.length && localWarnings > 0 && <p className="atlas-small">有 {localWarnings} 项来源字段提示：未提供的日期、结构化薪资与坐标保持未知。查看岗位详情核对原文；投递记录和联系人未进入地图数据。</p>}
            <AtlasActivityRail
              index={{ state: indexState, value: data?.jobs.length, detail: indexError ? "读取异常，可重试连接" : dataLoading ? "正在读取，可先浏览已到达的岗位" : dataMode === "demo" ? "合成样本 · 非真实招聘" : data ? "已收录，可即时筛选" : "连接后自动读取" }}
              collection={{ state: harvestFailed || sourceSearchError ? "attention" : sourceSearching && !harvestCancelled ? "working" : activeLiveHarvest ? "ready" : "idle", value: activeLiveHarvest?.totalCards ?? finiteProgressStat(harvestStage?.stats, "cardsFetched"), detail: harvestCancelled ? "已停止 · 保留收到的结果" : harvestFailed || sourceSearchError ? "部分未完成 · 查看采集详情" : sourceSearching ? "边采集边入库 · 可继续搜索" : harvestStage?.stage === "completed" ? "本轮已结束 · 覆盖范围见回执" : "按当前关键词与地区采集" }}
              enrichment={{ state: backgroundEnrichment.error || backgroundEnrichment.status?.workerState === "error" || backgroundEnrichment.status?.workerState === "stopped" || (backgroundEnrichment.status?.failed ?? 0) > 0 ? "attention" : backgroundEnrichment.loading || (backgroundEnrichment.status?.pending ?? 0) + (backgroundEnrichment.status?.running ?? 0) > 0 ? "working" : backgroundEnrichment.status ? "ready" : "idle", value: backgroundEnrichment.status ? backgroundEnrichment.status.pending + backgroundEnrichment.status.running : undefined, detail: backgroundEnrichment.error || backgroundEnrichment.status?.workerState === "error" ? "状态异常 · 任务保留" : backgroundEnrichment.status?.workerState === "stopped" ? "后台已停 · 任务保留" : (backgroundEnrichment.status?.failed ?? 0) > 0 ? "部分任务异常 · 详情见列表" : backgroundEnrichment.status ? "后台自动处理，不阻塞搜索" : "连接后自动跟随入库" }}
              map={{ state: mapError ? "attention" : querying ? "working" : result ? "ready" : "idle", value: result ? mappableJobCount : undefined, detail: mapError ? "地图暂不可用 · 列表仍可用" : querying ? "正在更新 · 可继续阅读" : result && !mappableJobCount ? "暂无来源精确坐标" : mapLevel === "location" ? "街道层级 · 来源真实坐标" : "仅展示来源真实坐标" }}
            />
            {intervenePlatforms.length > 0 && (
              <div className="atlas-intervene-banner" role="alert">
                <div className="atlas-intervene-content">
                  <strong><AlertTriangle size={14} /> 检测到【{intervenePlatforms.join("、")}】需要登录或安全验证</strong>
                  <span>{embeddedRecruitment ? "在招聘账号面板完成对应平台的验证，再继续上次采集。" : "后台采集已暂停，查询已保留。可在 BetterMe 桌面版的「招聘账号」内完成登录或验证后采集，也可手动导入岗位。"}</span>
                </div>
                <div className="atlas-intervene-actions">
                  <button type="button" className="btn-intervene-focus" onClick={openHarvestLogin}>
                    <ShieldCheck size={13} />
                    <span>{embeddedRecruitment ? "处理待验证平台" : "手动导入岗位"}</span>
                  </button>
                  {embeddedRecruitment && (
                    <button type="button" className="btn-intervene-retry" disabled={!canActOnHarvestRecovery} onClick={() => void harvestRecovery.continuePrevious().catch(() => {})}>
                      <RefreshCw size={13} />
                      <span>已完成，继续上次采集</span>
                    </button>
                  )}
                </div>
              </div>
            )}
            {commandOpen && connected && selectedSearchSources.length > 0 && <details className="atlas-source-limits"><summary>本次实际读取范围 · {selectedSearchSources.length} 个已配置岗位来源（{Math.min(searchConcurrency, selectedSearchSources.length)} 源并发）</summary><ul>{selectedSearchSources.map((entry) => <li key={entry.sourceId}>{entry.attribution.label}：最多 {Math.min(searchDepth === "quick" ? 50 : searchDepth === "deep" ? 2000 : 500, entry.refreshPolicy.maxRecords)} 条 / {Math.min(currentSearchPlan.harvestInput.maxPages, entry.refreshPolicy.maxPages)} 页{entry.options?.fetchDetails === true && typeof entry.options.maxDetailRequestsPerPage === "number" ? `，每页最多 ${entry.options.maxDetailRequestsPerPage} 个详情` : ""}</li>)}</ul><p>这里只查询已配置的岗位来源（企业官网或公开聚合源）。打开原站链接不计入采集回执。</p><button type="button" onClick={() => { setCommandSection("platforms"); setSourcesOpen(true); }}>查看来源工具</button></details>}
            <AtlasSearchProgress progress={searchProgress} busy={sourceSearching} onCancel={cancelSourceSearch} onReviewSource={setSourceReview} />
            {sourceReview?.receipt && reviewSource && (
              <Suspense fallback={<p role="status">正在加载来源候选核对…</p>}>
                <AtlasSourceCandidateReview key={`${sourceReview.receipt.run.runId}:${endpoint}`} endpoint={endpoint} token={token} source={reviewSource} request={{ scope: sourceReview.receipt.localFilters, maxRecords: sourceReview.receipt.run.scope.maxRecords }} onClose={() => setSourceReview(undefined)} onReview={onSaveOpportunity} />
              </Suspense>
            )}
            {!sourceSearching && (showHarvestStatus || searchProgress) && (sourceSearchMessage || sourceSearchError) ? (
              <details className="atlas-search-diagnostics">
                <summary role={sourceSearchError ? "alert" : undefined}>{sourceSearchError?.includes("未收到本机服务回执") ? "未收到本机服务回执；请求标识已保留，重试会先核对结果 · 查看详情" : sourceSearchError ? "本轮有来源未完成，已保留收到的结果 · 查看原始消息" : "本轮来源消息 · 查看详情"}</summary>
                {sourceSearchMessage && <p className="atlas-search-notice">{sourceSearchMessage}</p>}
                {sourceSearchError && <p className="atlas-error">{sourceSearchError}</p>}
              </details>
            ) : (
              <>{sourceSearchMessage && <p role="status" className="atlas-search-notice">{sourceSearchMessage}</p>}{sourceSearchError && <p role="alert" className="atlas-error">{sourceSearchError}</p>}</>
            )}
            <div className="atlas-coverage" aria-label="当前索引筛选覆盖"><span>当前视图 {coverage.totalJobs} 岗{text.trim() || chinaFilter.selectedProvince || country ? `（命中 ${result?.totalJobs ?? 0} 岗）` : ""}</span><span>国家/地区 {coverage.country.jobs} 岗</span><span>可比较年薪 {coverage.salary.jobs} 岗</span><span>可计算距离 {coverage.distance.jobs} 岗</span><span>已核实企业性质 {coverage.ownership.jobs} 岗</span><span>已定位 {coverage.map.jobs} 岗</span></div>
            {connected && dataMode === "live" && Boolean(data?.jobs.length) && <div className="atlas-enrichment-entry"><span>当前页 {matchingPageItems.length} 条，筛选共 {listTotal ?? "—"} 个岗位（全库 {data?.jobs.length ?? coverage.totalJobs}）。仅有城市的岗位按估算位置展示。</span>{unlocatedCount || !matchingPageItems.some(item => item.job.workMode !== "remote")
              ? <button type="button" disabled={!unlocatedCount} onClick={beginAddressEnrichment}><MapPin size={14} />补全当前页办公地点</button>
              : <button type="button" onClick={beginAddressReview}><MapPin size={14} />核对当前页办公地点</button>}<small>当前页可补全 {unlocatedCount} 岗，每批最多查询 50 岗，限当前页或本轮筛选内的 200 岗。逐条核对后再保存。</small></div>}
            {queryError && <p className="atlas-error" role="alert">{queryError}</p>}
            {computedMetadata.error && <p className="atlas-error" role="alert">{computedMetadata.error}</p>}
            {mapReferences.loading && <p className="atlas-small" role="status"><Loader2 size={14} className="animate-spin" /> 正在读取城市分布参考，岗位列表可继续使用… <button type="button" onClick={mapReferences.cancel}>取消地图参考读取</button></p>}
            {mapReferences.error && <p className="atlas-small" role="status">{mapReferences.error} <button type="button" onClick={mapReferences.retry}>重新读取城市参考</button></p>}
            {mapReferences.result && <div className="atlas-small" aria-label="城市参考数据来源">城市分布采用离线地名数据，保留来源岗位地点；不确认办公地址。{mapReferences.result.provenance?.attribution}{mapReferences.result.truncated && ` · 本次只处理 ${mapReferences.result.processedLocations}/${mapReferences.result.totalLocations} 个地点，未处理地点仍待定位。`}{mapReferences.result.warnings.length > 0 && <details><summary>城市参考范围与提示</summary><ul>{mapReferences.result.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></details>}</div>}
          </section>
          <section id="atlas-settings-platforms" className="atlas-settings-section" hidden={selectedSection !== "platforms"} tabIndex={-1} aria-labelledby="atlas-settings-platforms-title">
            <div className="atlas-settings-section-header atlas-source-actions-header">
              <div>
                <h3 id="atlas-settings-platforms-title">{t("公开来源", "Public sources")}</h3>
                <p className="atlas-source-actions-summary">{connected
                  ? t(`已启用 ${selectedSearchSources.length} 个来源`, `${selectedSearchSources.length} enabled`)
                  : t("岗位索引未连接", "Job index not connected")}</p>
              </div>
              <button ref={sourceToolsTrigger} type="button" aria-expanded={sourcesOpen} onClick={() => {
                if (sourcesOpen) closeSourceTools();
                else { setSourcesOpen(true); setReconciliationOpen(false); setSettings(null); }
              }}>{t("来源工具", "Source tools")}</button>
            </div>
            {active && reconciliationOpen && connected && dataMode === "live" && liveData && (
              <Suspense fallback={<p role="status">正在打开重复岗位核对…</p>}>
                <AtlasReconciliationPanel endpoint={endpoint} token={token} data={liveData} onClose={() => setReconciliationOpen(false)} onSnapshot={(snapshot) => {
                  cancelSourceSearch();
                  setLiveData((current) => (current && current.revision > snapshot.revision ? current : snapshot));
                  setSourceSearchMessage(`已读取岗位处理记录，索引版本 ${snapshot.revision}。列表与地图会按当前来源组合重新计算。`);
                }} />
              </Suspense>
            )}
            {sourcesOpen && (
              <Suspense fallback={<p role="status">正在加载来源工具…</p>}>
                <AtlasSourcesPanel onOpenManualImport={hosted ? () => showRecruitmentAccounts() : undefined} initialCompany={discoveredCompany} endpoint={endpoint} token={token} onSnapshot={(snapshot) => { cancelSourceSearch(); setLiveData((current) => (current && current.revision > snapshot.revision ? current : snapshot)); setDataMode("live"); }} onClose={closeSourceTools} />
              </Suspense>
            )}
            <div className="atlas-platform-primary" hidden={hasPlatformTool}>
              {!hosted && !platformReady && <p className="atlas-small" role="status">{platformCapabilityMessage}</p>}
            {commandOpen && (
              <PlatformSearchLinks
                inline
                {...currentSearchPlan.platform}
                dedicatedBrowserAvailable={platformDedicated ?? false}
                standaloneChromeAvailable={platformReady}
                onOpenManualImport={!embeddedRecruitment ? () => showRecruitmentAccounts() : undefined}
                zhaopinBatchAvailable={platformZhaopin ?? false}
                embedded={embeddedRecruitment}
                onOpenRecruitmentAccounts={showRecruitmentAccounts}
                onOpenSingleJob={onOpenOpportunitySources}
                onReviewCard={(card, capturedAt) => onSaveOpportunity({ token: crypto.randomUUID(), title: card.title, description: `[原站搜索列表卡片摘要，非完整 JD；请打开岗位原文核对]\n${card.cardText}`, sourceUrl: card.url, sourcePlatform: card.platform, collectedAt: capturedAt, sourcePublishedText: card.publicationText })}
                onIndexCard={(card, receipt, provider) => {
                  if (!connected) { setSettings("connection"); setSourceSearchMessage("请先连接本机岗位索引，再核对卡片入库。"); return; }
                  const parsed = ReviewedCardsCaptureSchema.safeParse({ provider, pageUrl: receipt.url, capturedAt: receipt.capturedAt, cards: [card] });
                  if (!parsed.success) { setSourceSearchError("这张卡片的来源或字段证据不足，未加入索引；请打开原岗位核对。"); return; }
                  setCardReview(parsed.data);
                }}
                onIndexCards={(cards, receipt, provider) => {
                  if (!connected) { setSettings("connection"); setSourceSearchMessage("请先连接本机岗位索引，再核对卡片入库。"); return; }
                  const parsed = ReviewedCardsCaptureSchema.safeParse({ provider, pageUrl: receipt.url, capturedAt: receipt.capturedAt, cards });
                  if (!parsed.success) { setSourceSearchError("卡片数据证据不足，未加入索引；请打开原岗位核对。"); return; }
                  setCardReview(parsed.data);
                }}
              />
            )}
            </div>
            {cardReview && connected && liveData && (
              <Suspense fallback={<p role="status">正在打开卡片核对…</p>}>
                <AtlasReviewedCardImport key={`${cardReview.capturedAt}:${cardReview.cards[0]!.url}`} endpoint={endpoint} token={token} capture={cardReview} revision={liveData.revision} onClose={() => setCardReview(undefined)} onSnapshot={(snapshot) => {
                  cancelSourceSearch();
                  setLiveData((current) => (current && current.revision > snapshot.revision ? current : snapshot));
                  setDataMode("live");
                }} />
              </Suspense>
            )}
          </section>
        </div>
      </AtlasSettingsDialog>
      <div className="atlas-map-notes">
        <div className="atlas-layer-keys" role="group" aria-label="地图标记说明">
          {cityReferenceCount > 0 && <span><i data-basis="city" aria-hidden />城市参考 · 数字为组内去重岗位数</span>}
          {mappableJobCount > 0 && <span><i data-basis="office" aria-hidden />办公地点 · 聚合数字为坐标数</span>}
          {cityReferenceCount === 0 && mappableJobCount === 0 && <span>可查看城市分布或具体办公地点</span>}
        </div>
        <details className="atlas-notes-disclosure atlas-ownership-disclosure">
          <summary>企业控股配色</summary>
        <div className="atlas-legend"><div className="atlas-legend-title"><strong>企业控股来源</strong><button onClick={() => setSettings(settings === "colors" ? null : "colors")}><Palette size={14} />配置颜色</button></div><div>{colors.rules.map((r) => <span key={r.id}><i style={{ background: r.color }} />{r.label}</span>)}<span><i style={{ background: colors.defaultColor }} />待核实</span></div></div>
        </details>
        <details className="atlas-notes-disclosure">
          <summary>位置精度与口径说明</summary>
          <p className="atlas-small" aria-label="地图位置口径">办公坐标来自招聘来源或本机保存记录。城市估算不作为办公地址落点，也不参与距离排序。没有足够精度坐标的岗位仍保留在列表中。</p>
          <div className="atlas-precision-legend" aria-label="地图位置精度说明"><strong>位置精度</strong><span><i className="building" />本机记录 · 楼宇 / 入口 / 园区</span><span><i className="street" />街道级来源坐标</span><span><i className="address" />地址级来源坐标</span><small>点位可点选；重叠时可选择具体地址</small></div>
          <p className="atlas-footnote">Natural Earth 概略边界 · OpenFreeMap / OpenStreetMap 街道 · WGS84 · 地图展示来源位置，并区分城市估算与办公地址，远程资格不作为办公地址。国内行政分组用于展示；本地图不用于正式测绘。多地点岗位可有多个标记，统计按岗位去重。</p>
        </details>
      </div>
      {active && authHubOpen && (
        <RecruitmentAccountsPanel
          onClose={() => setAuthHubOpen(false)}
          requested={authHubProvider}
          onImportText={(description) => onSaveOpportunity({ token: crypto.randomUUID(), description })}
          collectable={planAtlasPlatformSearch(currentSearchPlan.platform).searches.flatMap(({ request }) => {
            const provider = request && recruitmentProviderForPlatform(request.platform);
            return provider && (provider !== "zhaopin" || platformZhaopin) ? [provider] : [];
          })}
          blocked={intervenePlatforms.flatMap((platform) => {
            const provider = recruitmentProviderForPlatform(platform);
            return provider ? [provider] : [];
          })}
          onContinue={intervenePlatforms.length && canActOnHarvestRecovery ? () => void harvestRecovery.continuePrevious().catch(() => {}) : undefined}
          onCollect={text.trim() && !sourceSearching && !stoppingHarvest ? onRequestCollection : undefined}
        />
      )}
    </>
  );
}
