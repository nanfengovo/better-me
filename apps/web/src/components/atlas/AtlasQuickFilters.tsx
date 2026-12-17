import { memo, useState, type Dispatch, type SetStateAction } from "react";
import { Check, Filter, Home, RotateCcw, Sparkles, X } from "lucide-react";
import type { CompanyColorConfig, JobQueryResult, JobSearchItem } from "@better-me/opportunities";
import {
  colorForCountryCode,
  countryName,
  DISTANCE_FILTER_OPTIONS,
  FOREIGN_REGION_GROUPS,
  isForeignOriginFilter,
  MNC_VIEW_OPTIONS,
  PLATFORM_FILTER_OPTIONS,
  PUBLICATION_FILTER_OPTIONS,
  SALARY_FILTER_OPTIONS,
  type AtlasMncView,
} from "./atlas-filter-presets";

export type AtlasFilterPill = {
  key: string;
  label: string;
  onClear: () => void;
};

type AtlasQuickFiltersProps = {
  active?: boolean;
  customConditions?: import("react").ReactNode;
  activeFilterCount: number;
  activeFilterPills: AtlasFilterPill[];
  filtersCollapsed: boolean;
  hasLiveHarvest: boolean;
  workPreferences?: {
    weekendsOff: boolean; setWeekendsOff: (value: boolean) => void;
    littleTravel: boolean; setLittleTravel: (value: boolean) => void;
  };
  coverage: {
    ownership: { supported: boolean };
    controller: { supported: boolean; foreignJobs?: number };
  };
  mncView: AtlasMncView;
  ownership: string;
  origin: string;
  foreignOrigins: string[];
  colors: CompanyColorConfig;
  employmentSignalFilter: "" | "fte" | "exclude-contractor";
  hybridOnly: boolean;
  englishEnvOnly: boolean;
  rndCenterOnly: boolean;
  platformFilter: string;
  salaryFilter: string;
  distanceFilter: string;
  pubFilter: string;
  anchor: { ref: string } | undefined;
  temporaryDistance?: boolean;
  hasWorkplaces?: boolean;
  latitude: string;
  longitude: string;
  maxKm: string;
  text: string;
  penetratedCount: number;
  aiPenetratedOnly: boolean;
  result: JobQueryResult | null;
  onSelectMncView: (view: AtlasMncView) => void;
  setOwnership: Dispatch<SetStateAction<string>>;
  setOrigin: Dispatch<SetStateAction<string>>;
  setEmploymentSignalFilter: Dispatch<SetStateAction<"" | "fte" | "exclude-contractor">>;
  setHybridOnly: Dispatch<SetStateAction<boolean>>;
  setEnglishEnvOnly: Dispatch<SetStateAction<boolean>>;
  setRndCenterOnly: Dispatch<SetStateAction<boolean>>;
  setPlatformFilter: Dispatch<SetStateAction<string>>;
  setSalaryFilter: Dispatch<SetStateAction<string>>;
  setDistanceFilter: Dispatch<SetStateAction<string>>;
  setPubFilter: Dispatch<SetStateAction<string>>;
  setMaxKm: Dispatch<SetStateAction<string>>;
  setAiPenetratedOnly: Dispatch<SetStateAction<boolean>>;
  onOpenHomeSettings: () => void;
  onResetFilters: () => void;
  t: (zh: string, en: string) => string;
};

export const AtlasQuickFilters = memo(function AtlasQuickFilters({
  active = true,
  customConditions,
  activeFilterCount,
  activeFilterPills,
  filtersCollapsed,
  hasLiveHarvest, workPreferences,
  coverage,
  mncView,
  ownership,
  origin,
  foreignOrigins,
  colors,
  employmentSignalFilter,
  hybridOnly,
  englishEnvOnly,
  rndCenterOnly,
  platformFilter,
  salaryFilter,
  distanceFilter,
  pubFilter,
  anchor,
  temporaryDistance,
  hasWorkplaces = true,
  latitude,
  longitude,
  maxKm,
  text,
  penetratedCount,
  aiPenetratedOnly,
  result,
  onSelectMncView,
  setOwnership,
  setOrigin,
  setEmploymentSignalFilter,
  setHybridOnly,
  setEnglishEnvOnly,
  setRndCenterOnly,
  setPlatformFilter,
  setSalaryFilter,
  setDistanceFilter,
  setPubFilter,
  setMaxKm,
  setAiPenetratedOnly,
  onOpenHomeSettings,
  onResetFilters,
  t,
}: AtlasQuickFiltersProps) {
  const [allCountries, setAllCountries] = useState(false);
  const limitCountries = foreignOrigins.length > 8;
  const foreignView = mncView === "china-mnc" || mncView === "remote-apac";
  const foreignOriginActive = foreignView || isForeignOriginFilter(origin) || foreignOrigins.includes(origin);
  const foreignSubfiltersVisible = foreignOriginActive;
  const hasVerifiedForeignControllers = coverage.controller.supported && foreignOrigins.length > 0;
  const toggleForeignScope = (next: string) => {
    // A region with several represented countries is a drill-down. Keep the
    // country choices open when switching directly from a group to a country.
    const group = FOREIGN_REGION_GROUPS.find(item => item.id === next);
    if (limitCountries && next !== origin && group && group.codes.some(code => foreignOrigins.includes(code)) && group.codes.length > 1) {
      setAllCountries(true);
    }
    setOrigin(origin === next ? (foreignView ? "" : "FOREIGN_ALL") : next);
  };

  return (
    <>
      {!hasLiveHarvest && (
        <div className="atlas-mnc-views" data-collapsed={filtersCollapsed || undefined} role="group" aria-label={t("外企视角", "Foreign employer views")}>
          <div className="atlas-filter-row">
            <span className="atlas-filter-label">{t("外企视角", "MNC")}</span>
            <div className="atlas-filter-pills">
              {MNC_VIEW_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={mncView === option.id ? "active" : ""}
                  aria-pressed={mncView === option.id}
                  onClick={() => onSelectMncView(option.id)}
                >
                  {mncView === option.id && <Check size={13} aria-hidden />}
                  {t(option.label, option.enLabel)}
                </button>
              ))}
            </div>
          </div>
          {foreignSubfiltersVisible && (
            hasVerifiedForeignControllers ? (
              <div className="atlas-filter-row atlas-mnc-subrow" role="group" aria-label={t("外企控股地区", "Foreign controller region")}>
                <span className="atlas-filter-label">{t("控股来源", "Origin")}</span>
                <div className="atlas-filter-pills">
                  {FOREIGN_REGION_GROUPS.map((group) => (
                    <button
                      key={group.id}
                      type="button"
                      className={origin === group.id ? "atlas-origin-group active" : "atlas-origin-group"}
                      aria-pressed={origin === group.id}
                      onClick={() => toggleForeignScope(group.id)}
                    >
                      {origin === group.id ? <Check size={13} aria-hidden /> : <i style={{ background: group.color }} />}
                      {t(group.label, group.enLabel)}
                    </button>
                  ))}
                  {limitCountries && <button type="button" className="atlas-country-toggle" aria-expanded={allCountries}
                    onClick={() => setAllCountries(open => !open)}>
                    {allCountries ? t("收起地区", "Fewer regions") : t(`更多国家 / 地区 · ${foreignOrigins.length}`, `More regions · ${foreignOrigins.length}`)}
                  </button>}
                  {foreignOrigins.filter(code => !limitCountries || allCountries || origin === code).map((code) => (
                    <button
                      key={code}
                      type="button"
                      className={origin === code ? "active" : ""}
                      aria-pressed={origin === code}
                      onClick={() => toggleForeignScope(code)}
                    >
                      {origin === code ? <Check size={13} aria-hidden /> : <i style={{ background: colorForCountryCode(code, colors) }} />}
                      {countryName(code)}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <p className="atlas-mnc-empty-note" role="status">
                {t("缺控股来源证据，不能按品牌或工作地点猜测", "Missing verified controller evidence; never guessed from brand or office location.")}
              </p>
            )
          )}
        </div>
      )}

      {filtersCollapsed && activeFilterCount > 0 && (
        <div className="atlas-collapsed-filter-summary">
          <span className="summary-label">
            <Filter size={12} />
            {activeFilterPills.length > 1 ? t("同时满足", "Match all") : t("已筛选", "Applied")}
          </span>
          <div className="summary-tags">
            {activeFilterPills.map((pill) => (
              <span key={pill.key} className="summary-tag">
                <span title={pill.label}>{pill.label}</span>
                <button
                  type="button"
                  onClick={pill.onClear}
                  aria-label={`清除${pill.label}`}
                  title="移除该条件"
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
          <button
            type="button"
            className="summary-reset-btn"
            onClick={onResetFilters}
            title="重置所有筛选"
          >
            <RotateCcw size={11} />
            重置
          </button>
        </div>
      )}

      <div
        id="atlas-quick-filters"
        className={`atlas-quick-filters ${filtersCollapsed ? "is-collapsed" : ""}`}
        hidden={!active || filtersCollapsed || hasLiveHarvest}
        role="group"
        aria-label="岗位多维快捷筛选"
      >
        {active && <div className="atlas-quick-filters-inner">
        {customConditions}
        {workPreferences && <div className="atlas-filter-row">
          <span className="atlas-filter-label">{t("工作制度", "Schedule")}</span>
          <div className="atlas-filter-pills">
            <button type="button" className={workPreferences.weekendsOff ? "active" : ""} aria-pressed={workPreferences.weekendsOff}
              onClick={() => workPreferences.setWeekendsOff(!workPreferences.weekendsOff)}>周末双休</button>
            <button type="button" className={workPreferences.littleTravel ? "active" : ""} aria-pressed={workPreferences.littleTravel}
              title={t("明确无需或少量出差，披露的比例上限不超过 10%", "Explicitly no or limited travel, with any disclosed upper bound at most 10%")}
              onClick={() => workPreferences.setLittleTravel(!workPreferences.littleTravel)}>少出差</button>
            <span className="atlas-work-claim-hint">{t("以原文披露为准", "As advertised")}</span>
          </div>
        </div>}
        {(coverage.ownership.supported || coverage.controller.supported) && (
          <div className="atlas-filter-row">
            <span className="atlas-filter-label is-ownership"><i />性质</span>
            <div className="atlas-filter-pills">
              <button type="button" className={!ownership && !origin && !foreignView ? "active" : ""} aria-pressed={!ownership && !origin && !foreignView} onClick={() => { setOwnership(""); setOrigin(""); if (mncView === "china-mnc" || mncView === "remote-apac") onSelectMncView(mncView); }}>全部</button>
              <button
                type="button"
                className={foreignOriginActive ? "active" : ""}
                aria-pressed={foreignOriginActive}
                onClick={() => {
                  if (foreignOriginActive) {
                    setOrigin("");
                    if (foreignView) onSelectMncView(mncView);
                  } else {
                    setOrigin("FOREIGN_ALL");
                  }
                }}
              >
                <i style={{ background: "#76BD8A" }} />外企
              </button>
              <button type="button" className={ownership === "state" ? "active" : ""} aria-pressed={ownership === "state"} onClick={() => setOwnership(ownership === "state" ? "" : "state")}><i style={{ background: colors.rules.find((r) => r.id === "domestic-state")?.color ?? "#D6A627" }} />央企 / 国企</button>
              <button type="button" className={ownership === "joint" ? "active" : ""} aria-pressed={ownership === "joint"} onClick={() => setOwnership(ownership === "joint" ? "" : "joint")}><i style={{ background: colors.rules.find((r) => r.id === "joint")?.color ?? "#81739D" }} />合资</button>
              <button type="button" className={ownership === "private" ? "active" : ""} aria-pressed={ownership === "private"} onClick={() => setOwnership(ownership === "private" ? "" : "private")}><i style={{ background: colors.rules.find((r) => r.id === "domestic-private")?.color ?? "#D75E61" }} />民营 / 私企</button>
            </div>
          </div>
        )}

        <div className="atlas-filter-row">
          <span className="atlas-filter-label is-signals"><i />{t("信号", "Signals")}</span>
          <div className="atlas-filter-pills">
            <button
              type="button"
              className={employmentSignalFilter === "fte" ? "active" : ""}
              aria-pressed={employmentSignalFilter === "fte"}
              onClick={() => setEmploymentSignalFilter((prev) => (prev === "fte" ? "" : "fte"))}
            >
              {t("仅正编", "FTE only")}
            </button>
            <button
              type="button"
              className={employmentSignalFilter === "exclude-contractor" ? "active" : ""}
              aria-pressed={employmentSignalFilter === "exclude-contractor"}
              onClick={() => setEmploymentSignalFilter((prev) => (prev === "exclude-contractor" ? "" : "exclude-contractor"))}
            >
              {t("排除外包", "No contractors")}
            </button>
            <button
              type="button"
              className={hybridOnly ? "active" : ""}
              aria-pressed={hybridOnly}
              onClick={() => setHybridOnly((prev) => !prev)}
            >
              {t("JD 明示混合办公", "Hybrid in posting")}
            </button>
            <button
              type="button"
              className={englishEnvOnly ? "active" : ""}
              aria-pressed={englishEnvOnly}
              onClick={() => setEnglishEnvOnly((prev) => !prev)}
            >
              {t("英文环境", "English env")}
            </button>
            <button
              type="button"
              className={rndCenterOnly ? "active" : ""}
              aria-pressed={rndCenterOnly}
              onClick={() => setRndCenterOnly((prev) => !prev)}
            >
              {t("研发中心", "R&D center")}
            </button>
          </div>
        </div>

        <div className="atlas-filter-row">
          <span className="atlas-filter-label is-platform"><i />平台</span>
          <div className="atlas-filter-pills">
            {PLATFORM_FILTER_OPTIONS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={platformFilter === key ? "active" : ""}
                aria-pressed={platformFilter === key}
                onClick={() => setPlatformFilter(platformFilter === key ? "" : key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="atlas-filter-row">
          <span className="atlas-filter-label is-salary"><i />薪资</span>
          <div className="atlas-filter-pills">
            {SALARY_FILTER_OPTIONS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={salaryFilter === key ? "active" : ""}
                aria-pressed={salaryFilter === key}
                onClick={() => setSalaryFilter(salaryFilter === key ? "" : key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="atlas-filter-row">
          <span className="atlas-filter-label is-distance"><i />距离</span>
          <div className="atlas-filter-pills">
            {DISTANCE_FILTER_OPTIONS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={distanceFilter === key ? "active" : ""}
                aria-pressed={distanceFilter === key}
                disabled={Boolean(key && key !== distanceFilter && !hasWorkplaces)}
                title={key && !hasWorkplaces ? "当前索引缺少可计算距离的办公坐标" : undefined}
                onClick={() => {
                  if (key && !anchor) {
                    onOpenHomeSettings();
                    return;
                  }
                  const next = distanceFilter === key ? "" : key;
                  setDistanceFilter(next);
                  if (next === "exact" || !next) {
                    setMaxKm("");
                  } else {
                    setMaxKm(next.replace("km", ""));
                  }
                }}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className={`atlas-anchor-quick-btn ${anchor ? "has-anchor" : "need-anchor"}`}
              onClick={onOpenHomeSettings}
              title={temporaryDistance ? "本次使用临时位置，点击管理已保存的参照点" : anchor ? `当前距离参照点 (${latitude || "已设"}, ${longitude || "已设"}) · 点击修改` : "点击设置家庭位置参照点"}
            >
              <Home size={11.5} />
              {temporaryDistance ? "临时位置" : anchor ? "已设参照点" : "设置参照点"}
            </button>
          </div>
        </div>

        <div className="atlas-filter-row">
          <span className="atlas-filter-label is-publication"><i />发布</span>
          <div className="atlas-filter-pills">
            {PUBLICATION_FILTER_OPTIONS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={pubFilter === key ? "active" : ""}
                aria-pressed={pubFilter === key}
                onClick={() => setPubFilter(pubFilter === key ? "" : key)}
              >
                {label}
              </button>
            ))}
            {(activeFilterCount > 0 || maxKm) && (
              <button
                type="button"
                className="atlas-filter-clear-all"
                onClick={onResetFilters}
                title="清除所有快捷筛选条件"
              >
                <RotateCcw size={11} />
                重置筛选
              </button>
            )}
          </div>
        </div>
        {text.trim() && penetratedCount > 0 && (
          <div className="atlas-filter-row">
            <span className="atlas-filter-label is-ai"><Sparkles size={11} />{t("规则", "Rules")}</span>
            <div className="atlas-filter-pills">
              <button
                type="button"
                className={!aiPenetratedOnly ? "active" : ""}
                aria-pressed={!aiPenetratedOnly}
                onClick={() => setAiPenetratedOnly(false)}
              >
                全部命中 ({result?.totalJobs ?? 0})
              </button>
              <button
                type="button"
                className={`atlas-ai-pill-btn ${aiPenetratedOnly ? "active" : ""}`}
                aria-pressed={aiPenetratedOnly}
                onClick={() => setAiPenetratedOnly(true)}
              >
                <Sparkles size={11} className="atlas-ai-sparkle-icon" />
                {t("仅看关键词规则命中", "Keyword rule matches only")} ({penetratedCount})
              </button>
            </div>
          </div>
        )}
        </div>}
      </div>
    </>
  );
});
export type { JobSearchItem };
