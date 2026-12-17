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
  const canCollect = (collectionChannel === 'platforms' || sourceCount > 0) && (collectionChannel === 'configured' || (platformReady && Boolean(keyword)));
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
            <span id="atlas-search-help" className="atlas-search-hint">仅筛选已收录岗位 · Enter 不启动采集</span>
            <div className="atlas-search-tools">
              {compact && <AtlasToolbarMenu className="atlas-mobile-region" label={<><MapPin size={14} /><span title={compactRegion}>{compactRegion}</span></>}>
                <div className="atlas-mobile-region-fields">
                  {market}{regionFields}
                  <button type="button" data-close-menu>{t("完成", "Done")}</button>
                </div>
              </AtlasToolbarMenu>}
              {onOpenJobSearch && <button type="button" className="atlas-official-discovery atlas-open-agent-search"
                aria-haspopup="dialog" title={t("带入当前条件，由你确认后发送", "Review these search criteria before sending")}
                onClick={() => onOpenJobSearch()}><MessagesSquare size={15} aria-hidden />{t("对话寻岗", "Find jobs in chat")}</button>}
              <button type="button" onClick={onOpenSettings} aria-controls="atlas-settings-dialog" aria-expanded={commandOpen} aria-haspopup="dialog">
                <SlidersHorizontal size={15} />
                {compact ? t("设置", "Settings") : t("筛选与设置", "Filters & settings")}
                {searchFilterCount > 0 && <span className="atlas-filter-count">{searchFilterCount}</span>}
              </button>
              <AtlasToolbarMenu className="atlas-operations-menu" label={compact ? t("工具", "Tools") : t("采集工具", "Collection tools")}>
                {onDiscoverOfficialJobs && <button type="button" data-close-menu className="atlas-official-discovery" aria-haspopup="dialog" onClick={onDiscoverOfficialJobs}>
                  <Search size={15} />{t("按简历发现官网岗位", "Discover employer jobs")}
                </button>}
                <AtlasToolbarMenu className="atlas-fetch-options" label="获取方式">
                  {searchableSources.length > 0 && (
                    <select aria-label="搜索原始来源" value={searchSourceId} onChange={(e) => { cancelSourceSearch(); setSearchSourceId(e.target.value); }}>
                      <option value="">已配置岗位来源（{searchableSources.length}）</option>
                      {searchableSources.map((entry) => (
                        <option key={entry.sourceId} value={entry.sourceId}>
                          {entry.attribution.label}{entry.remoteFilters.includes("roles") ? " · 实时关键词" : " · 来源岗位"}
                        </option>
                      ))}
                    </select>
                  )}
                  <select aria-label="来源读取范围" value={searchDepth} onChange={(e) => setSearchDepth(e.target.value as "quick" | "standard" | "deep")}>
                    <option value="deep">深度采集</option>
                    <option value="standard">标准采集</option>
                    <option value="quick">快速采集</option>
                  </select>
                  <small>各平台读取上限见采集确认。并发数量仅适用于已配置来源。</small>
                  <select
                    aria-label="并发同步数量"
                    value={searchConcurrency}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setSearchConcurrency(val);
                      try { localStorage.setItem("better-me:atlas-concurrency", String(val)); } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
                    }}
                  >
                    <option value={16}>全源同时并发（极速）</option>
                    <option value={6}>6 源并发</option>
                    <option value={4}>4 源并发</option>
                    <option value={2}>2 源并发（排队）</option>
                  </select>
                </AtlasToolbarMenu>
                <button type="button" data-close-menu className="atlas-auth-hub-trigger" onClick={onOpenAuthHub}>
                  <KeyRound size={15} />{t("招聘账号", "Recruitment accounts")}
                </button>
                <button type="button" data-close-menu aria-haspopup="dialog" aria-controls="atlas-settings-platforms" className="atlas-platform-trigger" onClick={onOpenPlatformSearch}>
                  全网平台
                </button>
              </AtlasToolbarMenu>
            </div>
          </div>
        </form>
      </div>
      {collectionOpen && active && (
        <AtlasSettingsDialog className="atlas-collection-dialog" title={singlePlatform ? `采集新岗位 · 仅 ${singlePlatform.name}` : "采集新岗位"} onClose={() => { setAllowVisualFallback(false); setCollectionOpen(false); }} closeLabel="取消岗位采集">
          {!selectedPlatforms && platformReady && collectionChannel !== "configured" && <HarvestVisualConsent checked={allowVisualFallback} onChange={setAllowVisualFallback} />}
          <p>按关键词和地区读取招聘来源。收录后会继续按你的筛选条件显示，原站卡片可单独查看。</p>
          <dl className="atlas-collection-scope">
            <div><dt>关键词</dt><dd>{keyword || "未指定（来源默认范围）"}</dd></div>
            <div><dt>地区</dt><dd>{collectionRegion || (mode === "domestic" ? "中国" : country ? countryName(country) : "所有国家 / 地区")}</dd></div>
            <div><dt><label htmlFor="atlas-collection-channel">来源</label></dt><dd>
              <select disabled={Boolean(selectedPlatforms)} id="atlas-collection-channel" value={collectionChannel} onChange={event => setCollectionChannel(event.target.value as AtlasPrimarySearchBarProps["collectionChannel"])}>
                <option value="configured">已配置来源（{searchSourceId ? Number(searchableSources.some(entry => entry.sourceId === searchSourceId)) : searchableSources.length}）</option>
                <option value="platforms" disabled={!platformReady || !keyword}>招聘平台</option>
                <option value="both" disabled={!platformReady || !keyword || !searchableSources.length}>已配置来源与招聘平台</option>
              </select>
              {collectionChannel !== "platforms" && searchSourceId && <small>{searchableSources.find(entry => entry.sourceId === searchSourceId)?.attribution.label}</small>}
            </dd></div>
            {!connected && <div><dt>预算上限</dt><dd>连接岗位索引后显示各来源的读取上限</dd></div>}
            {connected && collectionChannel !== "configured" && <div><dt>预算上限</dt><dd className="atlas-platform-budgets">
              <small>每个检索词单独计页或计滚动次数。各平台按本轮去重后的卡片数入库。</small>
              {(selectedPlatforms ?? HARVEST_PROVIDERS).map(provider => {
                const name = PLATFORM_SEARCH_PROVIDERS.find(item => item.id === provider)?.name ?? provider;
                const budget = embeddedRecruitment && provider !== "linkedin" ? embeddedSearchBudget(provider, searchDepth) : {
                  pageLimit: liveBatchProviderPageBudget(provider, searchDepth), scrollLimit: liveBatchScrollBudget(provider, searchDepth), cardLimit: liveBatchCardBudget(searchDepth),
                };
                return <span key={provider}><strong>{name}</strong> {budget.scrollLimit ? `滚动 ${budget.scrollLimit} 步` : `${budget.pageLimit} 页`} · 最多入库 {budget.cardLimit} 张</span>;
              })}
            </dd></div>}
            {collectionChannel !== "platforms" && sourceCount > 0 && <div><dt>配置来源</dt><dd>最多 {Math.min(sourceCount, searchConcurrency, 16)} 源并发，按各来源上限读取</dd></div>}
          </dl>
          {platformCapabilityMessage && <p role="status" className="atlas-small">{platformCapabilityMessage}</p>}
          {platformReady && !keyword && <p className="atlas-small">填写关键词后可读取招聘平台。</p>}
          {collectionChannel !== "platforms" && !searchableSources.length && <p className="atlas-small">{dataMode === "live" && liveData ? "尚未配置已启用的岗位来源。" : "连接本机岗位服务后可读取配置来源。"}</p>}
          <p className="atlas-small">登录、验证或来源限制会提前停止。取消后保留已收到的结果。</p>
          {sourceSearching && <p role="status">上一次采集还在进行，结束后才能开始新一轮。</p>}
          {checkingRecovery && canCollect && <p role="status">正在检查本机采集断点，请稍候…</p>}
          <div className="atlas-collection-actions">
            <button type="button" onClick={() => switchPanel(onOpenSettings)}>调整范围</button>
            <button type="button" onClick={() => { setAllowVisualFallback(false); setCollectionOpen(false); }}>暂不采集</button>
            {!connected ? <button type="button" onClick={() => switchPanel(onOpenConnectionSettings)}>连接岗位索引</button>
              : dataMode !== "live" ? <button type="button" disabled={sourceSearching || connecting} onClick={onSwitchToIndex}>切换到本机采集索引</button>
              : canCollect ? <button type="button" disabled={sourceSearching || connecting || checkingRecovery} onClick={() => { setCollectionOpen(false); void onSearchSourceJobs(); }}>确认开始采集</button>
              : <>
                <button type="button" onClick={() => switchPanel(onManageSources)}>配置岗位来源</button>
                {onDiscoverOfficialJobs && <button type="button" onClick={() => switchPanel(onDiscoverOfficialJobs)}>查找官网岗位</button>}
              </>}
          </div>
        </AtlasSettingsDialog>
      )}
      {connectionError && dataMode === "live" && (
        <div className="atlas-connection-alert" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div className="atlas-connection-alert-copy">
            <strong>本机索引连接未恢复</strong>
            <span>{liveData ? "保留上次已读岗位" : "连接后显示已采集岗位"}</span>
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
            <button
              type="button"
              className="atlas-source-status-btn is-retry"
              disabled={sourceSearching || connecting}
              onClick={onRetrySources ?? (() => setCollectionOpen(true))}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>{t("重试", "Retry")}</span>
            </button>
            <button
              type="button"
              className="atlas-source-status-btn"
              onClick={onManageSources}
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>{t("来源设置", "Source settings")}</span>
            </button>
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
