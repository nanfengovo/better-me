import { memo, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { AlertTriangle, ChevronDown, Download, MessagesSquare, KeyRound, Loader2, MapPin, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import type { AtlasDataset, BaselineProgress } from "@better-me/opportunities";
import { PLATFORM_SEARCH_PROVIDERS } from "@better-me/source-adapters/browser-contracts";
import { embeddedSearchBudget, liveBatchCardBudget, liveBatchProviderPageBudget, liveBatchScrollBudget } from "../../lib/live-search-budgets";
import { HARVEST_PROVIDERS, type HarvestProvider } from "./harvest-checkpoint";
import { AtlasBaselineStatus } from "./AtlasBaselineStatus";
import { AtlasSettingsDialog } from "./AtlasSettingsDialog";
import { AtlasToolbarMenu } from "./AtlasToolbarMenu";
import { HarvestVisualConsent } from "./HarvestVisualConsent";
import { countryName } from "./atlas-filter-presets";
import { getChinaProvinces, type ChinaRegionFilter, type ChinaRegionSelection } from "./china-regions";
import type { AtlasDataMode } from "./connection-session";
import { parseAtlasSourceSearchBanner } from "./harvest-issue-presentation";
import { readRuntimeConnection } from "../../lib/runtime-connection";

type RegionOption = { code: string; label: string };
type SourceOption = {
  sourceId: string;
  attribution: { label: string };
  remoteFilters: ReadonlyArray<string>;
};

type AtlasPrimarySearchBarProps = {
  compact?: boolean;
  active: boolean;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  mode: "global" | "domestic";
  chinaFilter: ChinaRegionFilter;
  chinaSelection: ChinaRegionSelection;
  setChinaSelection: Dispatch<SetStateAction<ChinaRegionSelection>>;
  chinaCities: ReadonlyArray<RegionOption>;
  chinaDistricts: ReadonlyArray<RegionOption>;
  country: string;
  setCountry: Dispatch<SetStateAction<string>>;
  countryOptions: ReactNode;
  setRegion: Dispatch<SetStateAction<string>>;
  regionText: string;
  setRegionText: Dispatch<SetStateAction<string>>;
  sourceSearching: boolean;
  connecting: boolean;
  checkingRecovery?: boolean;
  commandOpen: boolean;
  onOpenSettings: () => void;
  onOpenPlatformSearch: () => void;
  searchFilterCount: number;
  searchableSources: ReadonlyArray<SourceOption>;
  searchSourceId: string;
  setSearchSourceId: Dispatch<SetStateAction<string>>;
  cancelSourceSearch: () => void;
  onSwitchToIndex: () => void;
  searchDepth: "quick" | "standard" | "deep";
  setSearchDepth: Dispatch<SetStateAction<"quick" | "standard" | "deep">>;
  searchConcurrency: number;
  setSearchConcurrency: Dispatch<SetStateAction<number>>;
  collectionOpen: boolean;
  collectionKeyword?: string;
  selectedPlatforms?: readonly HarvestProvider[];
  embeddedRecruitment?: boolean;
  setCollectionOpen: (open: boolean) => void;
  onRetrySources?: () => void;
  allowVisualFallback: boolean;
  setAllowVisualFallback: Dispatch<SetStateAction<boolean>>;
  collectionChannel: "configured" | "platforms" | "both";
  setCollectionChannel: (value: "configured" | "platforms" | "both") => void;
  platformReady: boolean;
  platformCapabilityMessage: string;
  collectionRegion: string;
  connected: boolean;
  onManageSources: () => void;
  onModeChange?: (mode: "global" | "domestic") => void;
  onOpenJobSearch?: () => void;
  onDiscoverOfficialJobs?: () => void;
  onOpenAuthHub: () => void;
  onSearchSourceJobs: () => Promise<void>;
  connectionError: string;
  dataMode: AtlasDataMode;
  liveData: AtlasDataset | null;
  onRetryConnection: () => void;
  onOpenConnectionSettings: () => void;
  preview: { dataset: AtlasDataset; progress: BaselineProgress; endpoint: string; token: string } | undefined;
  endpoint: string;
  token: string;
  onConnect: (credentials: { endpoint: string; token: string }, manual: boolean) => Promise<void>;
  sourceSearchError: string;
  sourceErrorDismissed?: boolean;
  onDismissSourceError?: () => void;
  indexError: string;
  locale?: "zh" | "en";
  t: (zh: string, en: string) => string;
};

type RegionFilterProps = Pick<AtlasPrimarySearchBarProps, "mode" | "chinaSelection" | "setChinaSelection" | "chinaCities" | "chinaDistricts"
  | "country" | "setCountry" | "countryOptions" | "setRegion" | "regionText" | "setRegionText" | "t">;

export const AtlasRegionFilters = memo(function AtlasRegionFilters({ mode, chinaSelection, setChinaSelection, chinaCities, chinaDistricts,
  country, setCountry, countryOptions, setRegion, regionText, setRegionText, t, fieldPrefix = "",
}: RegionFilterProps & { fieldPrefix?: string }) {
  const name = (label: string) => fieldPrefix + label;
  if (mode === "domestic") return (
    <div className="atlas-domestic-region" role="group" aria-label={name("国内省市区筛选")}>
      <span>中国</span>
      <select aria-label={name("工作省份")} value={chinaSelection.provinceCode ?? ""} onChange={(e) => setChinaSelection({ provinceCode: e.target.value || undefined })}>
        <option value="">全部省份</option>
        {getChinaProvinces().map((entry) => <option key={entry.code} value={entry.code}>{entry.label}</option>)}
      </select>
      <select aria-label={name("工作城市")} disabled={!chinaCities.length} value={chinaSelection.cityCode ?? ""} onChange={(e) => setChinaSelection({ provinceCode: chinaSelection.provinceCode, cityCode: e.target.value || undefined })}>
        <option value="">全部城市</option>
        {chinaCities.map((entry) => <option key={entry.code} value={entry.code}>{entry.label}</option>)}
      </select>
      <select aria-label={name("工作区县")} disabled={!chinaDistricts.length} value={chinaSelection.districtCode ?? ""} onChange={(e) => setChinaSelection({ ...chinaSelection, districtCode: e.target.value || undefined })}>
        <option value="">全部区 / 县</option>
        {chinaDistricts.map((entry) => <option key={entry.code} value={entry.code}>{entry.label}</option>)}
      </select>
    </div>
  );
  const countryField = <select aria-label={name("工作国家或地区")} value={country} onChange={e => { setCountry(e.target.value); setRegion(""); }}>
    <option value="">{t("所有国家 / 地区", "All countries / regions")}</option>
    {countryOptions}
  </select>;
  const cityField = <input aria-label={name("工作城市或地区关键词")} value={regionText} onChange={e => { setRegionText(e.target.value); setRegion(""); }} placeholder="城市 / 地区（如北京）" maxLength={300} />;
  return fieldPrefix
    ? <><label>国家 / 地区{countryField}</label><label>城市关键词{cityField}</label></>
    : <>{countryField}<label className="atlas-region-search"><MapPin size={15} />{cityField}</label></>;
});

export const AtlasPrimarySearchBar = memo(function AtlasPrimarySearchBar({
  active, compact,
  text,
  setText,
  mode,
  chinaFilter,
  chinaSelection,
  setChinaSelection,
  chinaCities,
  chinaDistricts,
  country,
  setCountry,
  countryOptions,
  setRegion,
  regionText,
  setRegionText,
  sourceSearching,
  connecting,
  checkingRecovery = false,
  commandOpen,
  onOpenSettings,
  onOpenPlatformSearch,
  searchFilterCount,
  searchableSources,
  searchSourceId,
  setSearchSourceId,
  cancelSourceSearch,
  onSwitchToIndex,
  searchDepth,
  setSearchDepth,
  searchConcurrency,
  setSearchConcurrency,
  collectionOpen, collectionKeyword, selectedPlatforms, embeddedRecruitment,
  setCollectionOpen,
  onRetrySources,
  allowVisualFallback,
  setAllowVisualFallback,
  collectionChannel,
  setCollectionChannel,
  platformReady,
  platformCapabilityMessage,
  collectionRegion,
  connected,
  onManageSources,
  onModeChange, onOpenJobSearch, onDiscoverOfficialJobs,
  onOpenAuthHub,
  onSearchSourceJobs,
  connectionError,
  dataMode,
  liveData,
  onRetryConnection,
  onOpenConnectionSettings,
  preview,
  endpoint,
  token,
  onConnect,
  sourceSearchError,
  sourceErrorDismissed = false,
  onDismissSourceError,
  indexError,
  locale,
  t,
}: AtlasPrimarySearchBarProps) {
  const regionFields = <AtlasRegionFilters {...{ mode, chinaSelection, setChinaSelection, chinaCities, chinaDistricts, country, setCountry, countryOptions, setRegion, regionText, setRegionText, t }} />;
  const market = onModeChange && <select className="atlas-market" aria-label={t("工作市场", "Job market")} value={mode}
    onChange={event => onModeChange(event.target.value === "global" ? "global" : "domestic")}>
    <option value="global">{t("全球", "Global")}</option>
    <option value="domestic">{t("国内", "China")}</option>
  </select>;
  const domesticRegion = chinaFilter.selectedDistrict?.name || chinaFilter.selectedCity?.name || chinaFilter.selectedProvince?.name || "全国";
  const compactRegion = mode === "domestic" ? domesticRegion : regionText.trim() || (country && countryName(country)) || t("全球", "Global");
  const sourceCount = searchSourceId ? Number(searchableSources.some(entry => entry.sourceId === searchSourceId)) : searchableSources.length;
  const keyword = (collectionKeyword ?? text).trim();
  const singlePlatform = selectedPlatforms?.length === 1 ? PLATFORM_SEARCH_PROVIDERS.find(item => item.id === selectedPlatforms[0]) : undefined;
  const hosted = readRuntimeConnection()?.mode === "docker";
  const platformCanCollect = platformReady && !hosted;
  const canCollect = (collectionChannel === 'platforms' || sourceCount > 0) && (collectionChannel === 'configured' || (platformCanCollect && Boolean(keyword)));
  const effectiveLocale = locale ?? (t("zh", "en") === "en" ? "en" : "zh");
  const sourceStatusBanner = !commandOpen && sourceSearchError && !sourceErrorDismissed
    ? parseAtlasSourceSearchBanner(sourceSearchError, effectiveLocale)
    : null;
  function switchPanel(open: () => void) {
    setAllowVisualFallback(false);
    setCollectionOpen(false);
    open();
  }
  return (
    <>
      <div className="atlas-primary-search">
        <form className="atlas-searchbar" aria-label="筛选已收录岗位" onSubmit={(e) => { e.preventDefault(); }}>
          <div className="atlas-search-fields">
            <label className="atlas-search">
              <Search size={18} />
              <input
                aria-label="搜索地图岗位"
                aria-describedby="atlas-search-help"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={compact ? t("岗位、技能或公司", "Jobs, skills, company") : t("搜索已收录的岗位、技能或公司", "Search indexed jobs, skills or companies")}
              />
              {text && (
                <button type="button" className="atlas-search-clear" aria-label="清除岗位关键词" onClick={() => setText("")}>
                  <X size={14} />
                </button>
              )}
            </label>
            {!compact && market}
            {!compact && (mode === "domestic" ? (
              <AtlasToolbarMenu className="atlas-region-menu" label={<><MapPin size={14} />{domesticRegion}</>}>
                {regionFields}
              </AtlasToolbarMenu>
            ) : regionFields)}
            <button className="atlas-source-search" aria-busy={sourceSearching} type="button" onClick={() => setCollectionOpen(true)} disabled={sourceSearching || connecting}>
              {sourceSearching ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
              采集新岗位
            </button>
          </div>
          <div className="atlas-search-utilities">
            <span id="atlas-search-help" className="atlas-search-hint">{t("仅筛选已收录岗位", "Filters indexed jobs only")}</span>
            <div className="atlas-search-tools">
              {compact && <AtlasToolbarMenu className="atlas-mobile-region" label={<><MapPin size={14} /><span title={compactRegion}>{compactRegion}</span></>}>
                <div className="atlas-mobile-region-fields">
                  {market}{regionFields}
                  <button type="button" data-close-menu>{t("完成", "Done")}</button>
                </div>
              </AtlasToolbarMenu>}
              <button type="button" onClick={onOpenSettings} aria-controls="atlas-settings-dialog" aria-expanded={commandOpen} aria-haspopup="dialog">
                <SlidersHorizontal size={15} aria-hidden />
                {compact ? t("筛选", "Filters") : t("筛选与设置", "Filters & settings")}
                {searchFilterCount > 0 && <span className="atlas-filter-count">{searchFilterCount}</span>}
              </button>
              <AtlasToolbarMenu className="atlas-operations-menu" label={t("更多", "More")}>
                <button type="button" data-close-menu aria-haspopup="dialog" className="atlas-platform-trigger" onClick={onOpenPlatformSearch}>
                  {hosted ? t("查看原站搜索", "View platform links") : t("全网平台", "Job platforms")}
                </button>
                <button type="button" data-close-menu className="atlas-auth-hub-trigger" onClick={onOpenAuthHub}>
                  <KeyRound size={15} aria-hidden />{hosted ? t("粘贴岗位正文", "Paste job description") : t("招聘账号", "Recruitment accounts")}
                </button>
                {onOpenJobSearch && <button type="button" data-close-menu className="atlas-official-discovery atlas-open-agent-search"
                  aria-haspopup="dialog" title={t("带入当前条件，由你确认后发送", "Review the search criteria before sending")}
                  onClick={onOpenJobSearch}><MessagesSquare size={15} aria-hidden />{t("对话寻岗", "Find jobs in chat")}</button>}
                {!hosted && onDiscoverOfficialJobs && <button type="button" data-close-menu className="atlas-official-discovery" aria-haspopup="dialog" onClick={onDiscoverOfficialJobs}>
                  <Search size={15} aria-hidden />{t("按简历发现官网岗位", "Discover employer jobs")}
                </button>}
              </AtlasToolbarMenu>
            </div>
          </div>
        </form>
      </div>
      {collectionOpen && active && (
        <AtlasSettingsDialog className="atlas-collection-dialog" title={singlePlatform ? `采集新岗位 · 仅 ${singlePlatform.name}` : "采集新岗位"} onClose={() => { setAllowVisualFallback(false); setCollectionOpen(false); }} closeLabel="取消岗位采集">
          <dl className="atlas-collection-scope">
            <div><dt>{t("关键词", "Keywords")}</dt><dd>{keyword || t("不限关键词", "Any keyword")}</dd></div>
            <div><dt>{t("地区", "Location")}</dt><dd>{collectionRegion || (mode === "domestic" ? "中国" : country ? countryName(country) : t("不限地区", "Any location"))}</dd></div>
            <div><dt>{t("来源", "Sources")}</dt><dd>
              {singlePlatform ? singlePlatform.name
                : !hosted && platformCanCollect && keyword
                  ? <select aria-label={t("采集来源", "Collection source")} id="atlas-collection-channel" value={collectionChannel} onChange={event => setCollectionChannel(event.target.value as AtlasPrimarySearchBarProps["collectionChannel"])}>
                      <option value="configured">{t(`企业公开来源（${sourceCount}）`, `Public employer sources (${sourceCount})`)}</option>
                      <option value="platforms">{t("招聘平台", "Job platforms")}</option>
                      <option value="both" disabled={sourceCount === 0}>{t("企业来源 + 招聘平台", "Public sources + job platforms")}</option>
                    </select>
                  : !connected ? t("尚未连接岗位索引", "Job index not connected")
                    : searchableSources.find(entry => entry.sourceId === searchSourceId)?.attribution.label
                      || t(`企业公开来源（${sourceCount}）`, `Public employer sources (${sourceCount})`)}
            </dd></div>
          </dl>
          {canCollect && <details className="atlas-collection-advanced">
            <summary><ChevronDown size={14} aria-hidden />{t("采集选项与预算", "Collection options and limits")}</summary>
            <div className="atlas-collection-options">
                  {!selectedPlatforms && collectionChannel !== "platforms" && searchableSources.length > 1 && (
                    <label>{t("本轮来源", "Source for this run")}<select aria-label="搜索原始来源" value={searchSourceId} onChange={(e) => { cancelSourceSearch(); setSearchSourceId(e.target.value); }}>
                      <option value="">已配置岗位来源（{searchableSources.length}）</option>
                      {searchableSources.map((entry) => (
                        <option key={entry.sourceId} value={entry.sourceId}>
                          {entry.attribution.label}{entry.remoteFilters.includes("roles") ? " · 实时关键词" : " · 来源岗位"}
                        </option>
                      ))}
                    </select></label>
                  )}
                  <label>{t("读取范围", "Reading depth")}<select aria-label="来源读取范围" value={searchDepth} onChange={(e) => setSearchDepth(e.target.value as "quick" | "standard" | "deep")}>
                    <option value="deep">深度采集</option>
                    <option value="standard">标准采集</option>
                    <option value="quick">快速采集</option>
                  </select></label>
                  {!selectedPlatforms && collectionChannel !== "platforms" && sourceCount > 1 && <label>{t("并发数", "Concurrent sources")}<select
                    aria-label="并发同步数量"
                    value={searchConcurrency}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setSearchConcurrency(val);
                      try { localStorage.setItem("better-me:atlas-concurrency", String(val)); } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
                    }}
                  >
                    <option value={4}>4 源并发（保留查询连接）</option>
                    <option value={3}>3 源并发</option>
                    <option value={2}>2 源并发</option>
                    <option value={1}>逐个采集</option>
                  </select></label>}
            </div>
            {connected && platformCanCollect && keyword && collectionChannel !== "configured" && <dl className="atlas-collection-budgets">
              <dt>{t("预算上限", "Limits")}</dt>
              <dd className="atlas-platform-budgets">{(selectedPlatforms ?? HARVEST_PROVIDERS).map(provider => {
                const name = PLATFORM_SEARCH_PROVIDERS.find(item => item.id === provider)?.name ?? provider;
                const budget = embeddedRecruitment && provider !== "linkedin" ? embeddedSearchBudget(provider, searchDepth) : {
                  pageLimit: liveBatchProviderPageBudget(provider, searchDepth), scrollLimit: liveBatchScrollBudget(provider, searchDepth), cardLimit: liveBatchCardBudget(searchDepth),
                };
                return <span key={provider}><strong>{name}</strong> {budget.scrollLimit ? `滚动 ${budget.scrollLimit} 步` : `${budget.pageLimit} 页`} · 最多 ${budget.cardLimit} 张</span>;
              })}</dd>
            </dl>}
            {!selectedPlatforms && platformCanCollect && collectionChannel !== "configured" && <HarvestVisualConsent checked={allowVisualFallback} onChange={setAllowVisualFallback} />}
          </details>}
          <div id="atlas-collection-platform-state" className="atlas-collection-platform-state">
            {checkingRecovery && canCollect ? <p role="status">正在检查上次采集进度…</p>
              : sourceSearching ? <p role="status">上一次采集还在进行。</p>
                : hosted && connected && !sourceCount ? <p role="status">{t("尚未启用企业公开来源。可粘贴岗位正文，或查看原站。", "No public employer sources are enabled. Paste a job description or view platform links.")}</p>
                  : !hosted && !platformCanCollect && !sourceCount && platformCapabilityMessage ? <p role="status">{platformCapabilityMessage}</p>
                    : platformCanCollect && !keyword && !sourceCount ? <p role="status">{t("填写关键词后可搜索招聘平台。", "Enter a keyword to search job platforms.")}</p> : null}
          </div>
          <div className="atlas-collection-actions">
            <div className="atlas-collection-alternatives">
              <button type="button" onClick={() => switchPanel(onOpenSettings)}>{t("调整范围", "Adjust scope")}</button>
              {hosted && <button type="button" onClick={() => switchPanel(onOpenPlatformSearch)}>{t("查看原站", "View platform links")}</button>}
              {!hosted && connected && !sourceCount && !canCollect && onDiscoverOfficialJobs && <button type="button" onClick={() => switchPanel(onDiscoverOfficialJobs)}>{t("查找官网岗位", "Find employer jobs")}</button>}
            </div>
            <div className="atlas-collection-commit">
              <button type="button" onClick={() => { setAllowVisualFallback(false); setCollectionOpen(false); }}>{t("暂不采集", "Cancel")}</button>
              {!connected ? <button data-primary="true" type="button" disabled={connecting} onClick={hosted ? onRetryConnection : () => switchPanel(onOpenConnectionSettings)}>{hosted ? t(connecting ? "正在连接…" : "重试连接索引", connecting ? "Connecting…" : "Reconnect to index") : "连接岗位索引"}</button>
                : dataMode !== "live" ? <button data-primary="true" type="button" disabled={sourceSearching || connecting} onClick={onSwitchToIndex}>{hosted ? t("切换到云端索引", "Use hosted index") : "切换到本机采集索引"}</button>
                : canCollect ? <button data-primary="true" type="button" disabled={sourceSearching || connecting || checkingRecovery} onClick={() => { setCollectionOpen(false); void onSearchSourceJobs(); }}>{t("确认开始采集", "Start collection")}</button>
                : hosted || !embeddedRecruitment ? <button data-primary="true" type="button" onClick={() => switchPanel(onOpenAuthHub)}>{t("粘贴岗位正文", "Paste job description")}</button>
                : <button data-primary="true" type="button" onClick={() => switchPanel(onManageSources)}>{t("配置岗位来源", "Configure sources")}</button>}
            </div>
          </div>
        </AtlasSettingsDialog>
      )}
      {connectionError && dataMode === "live" && (
        <div className="atlas-connection-alert" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div className="atlas-connection-alert-copy">
            <strong>{hosted ? "云端岗位索引连接未恢复" : "本机索引连接未恢复"}</strong>
            <span>{hosted && connectionError ? connectionError : liveData ? "保留上次已读岗位" : "连接后显示已采集岗位"}</span>
          </div>
          <div className="atlas-connection-alert-actions">
            <button type="button" disabled={connecting} onClick={onRetryConnection}><RefreshCw size={14} />重试连接</button>
            <button type="button" onClick={onOpenConnectionSettings}>连接详情</button>
          </div>
        </div>
      )}
      {dataMode === "live" && preview && !preview.progress.complete && <AtlasBaselineStatus progress={preview.progress} loading={connecting} onRetry={() => void onConnect({ endpoint, token }, true)} />}
      {sourceStatusBanner && (
        <div className="atlas-source-status-banner" role="alert">
          <span className="atlas-source-status-icon" aria-hidden="true">
            <AlertTriangle size={16} />
          </span>
          <div className="atlas-source-status-body">
            <div className="atlas-source-status-headline">
              <strong>{sourceStatusBanner.summary}</strong>
              {sourceStatusBanner.subtitle && (
                <span className="atlas-source-status-subtitle">{sourceStatusBanner.subtitle}</span>
              )}
            </div>
            {sourceStatusBanner.notes.map((note, idx) => (
              <p key={`${idx}-${note}`} className="atlas-source-status-note">{note}</p>
            ))}
            {sourceStatusBanner.items.length > 0 && (
              <details className="atlas-source-status-details">
                <summary>
                  <span>
                    {t(
                      `查看逐源状态（${sourceStatusBanner.items.length}）`,
                      `Per-source status (${sourceStatusBanner.items.length})`,
                    )}
                  </span>
                  <ChevronDown size={13} className="atlas-source-status-chevron" aria-hidden="true" />
                </summary>
                <ul className="atlas-source-status-list">
                  {sourceStatusBanner.items.map((item) => (
                    <li key={item.key} className="atlas-source-status-item">
                      <span className="atlas-source-status-item-source">
                        <strong>{item.sourceName}</strong>
                        {item.adapterLabel && (
                          <em className="atlas-source-status-item-badge">{item.adapterLabel}</em>
                        )}
                      </span>
                      <span className="atlas-source-status-item-reason">{item.reason}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
          <div className="atlas-source-status-actions">
            {sourceStatusBanner.sharedServiceIssue || sourceStatusBanner.refreshIndexFirst ? (
              <button
                type="button"
                className="atlas-source-status-btn"
                disabled={sourceSearching}
                onClick={onRetryConnection}
              >
                <RefreshCw size={13} aria-hidden="true" />
                <span>{connecting ? t("取消等待并重试", "Cancel and retry") : t("重新读取索引", "Refresh index")}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="atlas-source-status-btn is-retry"
                  disabled={sourceSearching || connecting}
                  onClick={onRetrySources ?? (() => setCollectionOpen(true))}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>{t("重试", "Retry")}</span>
                </button>
                <button type="button" className="atlas-source-status-btn" onClick={onManageSources}>
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  <span>{t("来源设置", "Source settings")}</span>
                </button>
              </>
            )}
            {onDismissSourceError && (
              <button
                type="button"
                className="atlas-source-status-dismiss"
                aria-label={t("关闭来源状态提示", "Dismiss source status alert")}
                title={t("关闭", "Dismiss")}
                onClick={onDismissSourceError}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
      {!commandOpen && !sourceSearchError && indexError && !connectionError && (
        <p className="atlas-error" role="alert">{indexError}</p>
      )}
    </>
  );
});
