import { memo, type Dispatch, type SetStateAction } from "react";
import { Filter, Home, RotateCcw, Sparkles, X } from "lucide-react";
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
  activeFilterCount: number;
  activeFilterPills: AtlasFilterPill[];
  filtersCollapsed: boolean;
  hasLiveHarvest: boolean;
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
  activeFilterCount,
  activeFilterPills,
  filtersCollapsed,
  hasLiveHarvest,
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
  const foreignOriginActive = isForeignOriginFilter(origin) || foreignOrigins.includes(origin);
  const foreignSubfiltersVisible = mncView === "china-mnc" || mncView === "remote-apac" || foreignOriginActive;
  const hasVerifiedForeignControllers = coverage.controller.supported && foreignOrigins.length > 0;
  const toggleForeignScope = (next: string) => {
    setOwnership("");
    setOrigin(origin === next ? "FOREIGN_ALL" : next);
  };

  if (!active) {
    return (
      <>
        {!hasLiveHarvest && (
          <div className="atlas-mnc-views" aria-hidden="true" style={{ visibility: "hidden", pointerEvents: "none" }}>
            <div className="atlas-filter-row" style={{ minHeight: "32px" }} />
          </div>
        )}
        <div
          id="atlas-quick-filters"
          className={`atlas-quick-filters ${filtersCollapsed ? "is-collapsed" : ""}`}
          hidden
          role="group"
          aria-label="岗位多维快捷筛选"
        />
      </>
    );
  }

  return (
    <>
      {!hasLiveHarvest && (
        <div className="atlas-mnc-views" role="group" aria-label={t("外企视角", "Foreign employer views")}>
          <div className="atlas-filter-row">
            <span className="atlas-filter-label is-mnc"><i />{t("外企视角", "MNC")}</span>
            <div className="atlas-filter-pills">
              {MNC_VIEW_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={mncView === option.id ? "active" : ""}
                  aria-pressed={mncView === option.id}
                  onClick={() => onSelectMncView(option.id)}
                >
                  {t(option.label, option.enLabel)}
                </button>
              ))}
            </div>
          </div>
          {foreignSubfiltersVisible && (
            hasVerifiedForeignControllers ? (
              <div className="atlas-filter-row atlas-mnc-subrow" role="group" aria-label={t("外企控股地区", "Foreign controller region")}>
                <div className="atlas-filter-pills">
                  {FOREIGN_REGION_GROUPS.map((group) => (
                    <button
                      key={group.id}
                      type="button"
                      className={origin === group.id ? "active" : ""}
                      aria-pressed={origin === group.id}
                      onClick={() => toggleForeignScope(group.id)}
                    >
                      <i style={{ background: group.color }} />
                      {t(group.label, group.enLabel)}
                    </button>
                  ))}
                  {foreignOrigins.map((code) => (
                    <button
                      key={code}
                      type="button"
                      className={origin === code ? "active" : ""}
                      aria-pressed={origin === code}
                      onClick={() => toggleForeignScope(code)}
                    >
                      <i style={{ background: colorForCountryCode(code, colors) }} />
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
            已生效筛选:
          </span>
          <div className="summary-tags">
            {activeFilterPills.map((pill) => (
              <span key={pill.key} className="summary-tag">
                <span>{pill.label}</span>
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
        hidden={filtersCollapsed || hasLiveHarvest}
        role="group"
        aria-label="岗位多维快捷筛选"
      >
        <div className="atlas-quick-filters-inner">
        {(coverage.ownership.supported || coverage.controller.supported) && (
          <div className="atlas-filter-row">
            <span className="atlas-filter-label is-ownership"><i />性质</span>
            <div className="atlas-filter-pills">
              <button type="button" className={!ownership && !origin ? "active" : ""} aria-pressed={!ownership && !origin} onClick={() => { setOwnership(""); setOrigin(""); if (mncView === "china-mnc" || mncView === "remote-apac") onSelectMncView(mncView); }}>全部</button>
              <button
                type="button"
                className={foreignOriginActive ? "active" : ""}
                aria-pressed={foreignOriginActive}
                onClick={() => {
                  if (foreignOriginActive) {
                    setOrigin("");
                    setOwnership("");
                    if (mncView === "china-mnc" || mncView === "remote-apac") onSelectMncView(mncView);
                  } else {
                    setOrigin("FOREIGN_ALL");
                    setOwnership("");
                  }
                }}
              >
                <i style={{ background: "#76BD8A" }} />外企
              </button>
              <button type="button" className={ownership === "state" ? "active" : ""} aria-pressed={ownership === "state"} onClick={() => { if (ownership === "state") { setOwnership(""); setOrigin(""); } else { if (mncView === "china-mnc" || mncView === "remote-apac") onSelectMncView(mncView); setOwnership("state"); setOrigin(""); } }}><i style={{ background: colors.rules.find((r) => r.id === "domestic-state")?.color ?? "#D6A627" }} />央企 / 国企</button>
              <button type="button" className={ownership === "joint" ? "active" : ""} aria-pressed={ownership === "joint"} onClick={() => { if (ownership === "joint") { setOwnership(""); setOrigin(""); } else { if (mncView === "china-mnc" || mncView === "remote-apac") onSelectMncView(mncView); setOwnership("joint"); setOrigin(""); } }}><i style={{ background: colors.rules.find((r) => r.id === "joint")?.color ?? "#81739D" }} />合资</button>
              <button type="button" className={ownership === "private" && origin === "CN" ? "active" : ""} aria-pressed={ownership === "private" && origin === "CN"} onClick={() => { if (ownership === "private" && origin === "CN") { setOwnership(""); setOrigin(""); } else { if (mncView === "china-mnc" || mncView === "remote-apac") onSelectMncView(mncView); setOwnership("private"); setOrigin("CN"); } }}><i style={{ background: colors.rules.find((r) => r.id === "domestic-private")?.color ?? "#D75E61" }} />民营 / 私企</button>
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
              {t("混合办公", "Hybrid")}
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
              title={anchor ? `当前家庭参照点 (${latitude || "已设"}, ${longitude || "已设"}) · 点击修改` : "点击设置家庭位置参照点"}
            >
              <Home size={11.5} />
              {anchor ? "距家基准已设" : "设置家坐标"}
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
            {(mncView || platformFilter || salaryFilter || distanceFilter || pubFilter || ownership || origin || maxKm || aiPenetratedOnly || employmentSignalFilter || hybridOnly || englishEnvOnly || rndCenterOnly) && (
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
        </div>
      </div>
    </>
  );
});
export type { JobSearchItem };
