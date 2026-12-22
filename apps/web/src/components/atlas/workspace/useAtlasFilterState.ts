import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JobQuery } from "@better-me/opportunities";
import type { FactBase, ProjectedResume } from "@better-me/core";
import { resolveAdminBoundaryHighlight, type AdminBoundaryHighlight } from "../admin-boundary-service";
import {
  DISTANCE_FILTER_OPTIONS,
  foreignOriginLabel,
  MNC_VIEW_OPTIONS,
  PLATFORM_FILTER_OPTIONS,
  PUBLICATION_FILTER_OPTIONS,
  SALARY_FILTER_OPTIONS,
  type AtlasMncView,
} from "../atlas-filter-presets";
import { buildChinaRegionFilter, getChinaCities, getChinaDistricts, type ChinaRegionSelection } from "../china-regions";
import { extractResumePrefill } from "../resume-prefill";
import type { AtlasFiltersContinuity } from "../../../lib/session-continuity";

export type AtlasCustomConditionState = Pick<JobQuery, "workModes" | "employmentTypes" | "statuses"> & {
  searchMode: "fuzzy" | "exact";
  titleInclude: string;
  titleExclude: string;
  companyInclude: string;
  companyExclude: string;
};
export const DEFAULT_ATLAS_CUSTOM_CONDITIONS: AtlasCustomConditionState = {
  workModes: [], employmentTypes: [], statuses: [], searchMode: "fuzzy",
  titleInclude: "", titleExclude: "", companyInclude: "", companyExclude: "",
};
export const CUSTOM_CHOICE_GROUPS = [
  { key: "workModes", zh: "工作方式", en: "Work mode", items: [
    ["on-site", "现场办公", "On-site"], ["hybrid", "混合办公", "Hybrid"], ["remote", "远程", "Remote"], ["unknown", "待核实", "Unknown"],
  ] },
  { key: "employmentTypes", zh: "招聘类型", en: "Hiring type", items: [
    ["social", "社招", "Experienced"], ["campus", "校招", "Campus"], ["internship", "实习", "Internship"], ["unknown", "待核实", "Unknown"],
  ] },
  { key: "statuses", zh: "岗位状态", en: "Job status", items: [
    ["open", "在招", "Open"], ["unknown", "待核实", "Unknown"], ["closed", "已关闭", "Closed"],
  ] },
] as const;
export const CUSTOM_TEXT_FIELDS = [
  ["titleInclude", "岗位名包含任一", "Title includes any"], ["titleExclude", "岗位名排除", "Title excludes"],
  ["companyInclude", "企业名包含任一", "Company includes any"], ["companyExclude", "企业名排除", "Company excludes"],
] as const;
export const customTerms = (text: string) => [...new Set(text.split(/[,，]/u).map(term => term.trim()).filter(Boolean))];

export interface UseAtlasFilterStateOptions {
  resume?: ProjectedResume | null;
  factBase?: FactBase | null;
  theme: "light" | "dark";
  locale: "zh" | "en";
  t: (zh: string, en: string) => string;
  initialContinuity?: AtlasFiltersContinuity;
}

export function useAtlasFilterState(options: UseAtlasFilterStateOptions) {
  const { resume, factBase, theme, locale, t, initialContinuity } = options;

  const resumePrefill = useMemo(() => extractResumePrefill(resume, factBase), [resume, factBase]);
  const targetRoleKeyword = resumePrefill.targetRole.trim().toLowerCase();
  const [matchProfile, setMatchProfile] = useState(() => initialContinuity?.matchProfile ?? false);
  const [savedOnly, setSavedOnly] = useState(() => initialContinuity?.savedOnly ?? false);
  const [weekendsOff, setWeekendsOff] = useState(() => initialContinuity?.weekendsOff ?? false);
  const [littleTravel, setLittleTravel] = useState(() => initialContinuity?.littleTravel ?? false);
  const resumeSkillChips = resumePrefill.skills.filter((skill) => skill.trim().toLowerCase() !== targetRoleKeyword);
  const [prefillNotice, setPrefillNotice] = useState<string | null>(null);
  const prefillTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (prefillTimer.current) clearTimeout(prefillTimer.current);
  }, []);

  const [mode, setMode] = useState<"global" | "domestic">(() => initialContinuity?.mode ?? "global");
  const [text, setText] = useState(() => initialContinuity?.text ?? "");
  const [country, setCountry] = useState(() => initialContinuity?.country ?? "");
  const [region, setRegion] = useState(() => initialContinuity?.region ?? "");
  const [regionText, setRegionText] = useState(() => initialContinuity?.regionText ?? "");
  const [chinaSelection, setChinaSelection] = useState<ChinaRegionSelection>(() => initialContinuity?.chinaSelection ?? {});
  const [adminBoundary, setAdminBoundary] = useState<AdminBoundaryHighlight | null>(null);
  const [explicitOrigin, setOrigin] = useState(() => initialContinuity?.explicitOrigin ?? "");
  const [ownership, setOwnership] = useState(() => initialContinuity?.ownership ?? "");
  const [source, setSource] = useState(() => initialContinuity?.source ?? "");
  const [salaryMin, setSalaryMin] = useState(() => initialContinuity?.salaryMin ?? "");
  const [salaryMax, setSalaryMax] = useState(() => initialContinuity?.salaryMax ?? "");
  const [maxKm, setMaxKm] = useState(() => initialContinuity?.maxKm ?? "");
  const [includeUnclassified, setIncludeUnclassified] = useState(() => initialContinuity?.includeUnclassified ?? false);
  const [requestedSort, setSort] = useState<JobQuery["sort"]["field"]>(() => initialContinuity?.requestedSort ?? "relevance");
  // Empty searches have no relevance signal. Explicit choices survive typing.
  const sort = requestedSort === "relevance" && !text.trim() ? "companies" : requestedSort;
  const [direction, setDirection] = useState<"asc" | "desc">(() => initialContinuity?.direction ?? "desc");
  const [originalCurrency, setOriginalCurrency] = useState(() => initialContinuity?.originalCurrency ?? false);
  const [platformFilter, setPlatformFilter] = useState(() => initialContinuity?.platformFilter ?? "");
  const [salaryFilter, setSalaryFilter] = useState(() => initialContinuity?.salaryFilter ?? "");
  const [distanceFilter, setDistanceFilter] = useState(() => initialContinuity?.distanceFilter ?? "");
  const [pubFilter, setPubFilter] = useState(() => initialContinuity?.pubFilter ?? "");
  const [filtersCollapsed, setFiltersCollapsed] = useState(() => initialContinuity?.filtersCollapsed ?? true);
  const [aiPenetratedOnly, setAiPenetratedOnly] = useState(() => initialContinuity?.aiPenetratedOnly ?? false);
  const [aiBannerDismissed, setAiBannerDismissed] = useState(false);
  const [mncView, setMncView] = useState<AtlasMncView>(() => initialContinuity?.mncView ?? "");
  const [customConditions, setCustomConditions] = useState<AtlasCustomConditionState>(
    () => initialContinuity?.customConditions ?? DEFAULT_ATLAS_CUSTOM_CONDITIONS,
  );
  // View defaults must never overwrite a separately chosen controller or working location.
  const origin = explicitOrigin || (mncView === "china-mnc" || mncView === "remote-apac" ? "FOREIGN_ALL" : "");
  const [employmentSignalFilter, setEmploymentSignalFilter] = useState<"" | "fte" | "exclude-contractor">(
    () => initialContinuity?.employmentSignalFilter ?? "",
  );
  const [hybridOnly, setHybridOnly] = useState(() => initialContinuity?.hybridOnly ?? false);
  const [englishEnvOnly, setEnglishEnvOnly] = useState(() => initialContinuity?.englishEnvOnly ?? false);
  const [rndCenterOnly, setRndCenterOnly] = useState(() => initialContinuity?.rndCenterOnly ?? false);
  const [pageSize, setPageSize] = useState<number>(() => initialContinuity?.pageSize ?? 30);

  useEffect(() => { setAiBannerDismissed(false); }, [text]);

  const handleSelectMncView = useCallback((next: AtlasMncView) => {
    setMncView(current => current === next ? "" : next);
  }, []);

  const activeFilterPills = useMemo(() => {
    const list: Array<{ key: string; label: string; onClear: () => void }> = [];
    const clearCustom = (key: keyof AtlasCustomConditionState) =>
      setCustomConditions(prev => ({ ...prev, [key]: DEFAULT_ATLAS_CUSTOM_CONDITIONS[key] }));
    for (const group of CUSTOM_CHOICE_GROUPS) {
      const selected: string[] = customConditions[group.key];
      if (!selected.length) continue;
      const labels = group.items.filter(([id]) => selected.includes(id)).map(([, zh, en]) => t(zh, en));
      list.push({ key: group.key, label: `${t(group.zh, group.en)} · ${labels.join(" / ")}`, onClear: () => clearCustom(group.key) });
    }
    if (customConditions.searchMode === "exact") {
      list.push({ key: "searchMode", label: t("关键词匹配 · 精确", "Keyword match · Exact"), onClear: () => clearCustom("searchMode") });
    }
    for (const [key, zh, en] of CUSTOM_TEXT_FIELDS) {
      const terms = customTerms(customConditions[key]);
      if (terms.length) list.push({ key, label: `${t(zh, en)} · ${terms.join(" / ")}`, onClear: () => clearCustom(key) });
    }
    if (weekendsOff) list.push({ key: "weekends", label: t("周末双休", "Weekends off"), onClear: () => setWeekendsOff(false) });
    if (littleTravel) list.push({ key: "travel", label: t("少出差", "Limited travel"), onClear: () => setLittleTravel(false) });
    if (aiPenetratedOnly) {
      list.push({
        key: "aiPenetrated",
        label: t("仅看关键词规则命中", "Keyword rule matches only"),
        onClear: () => setAiPenetratedOnly(false),
      });
    }
    if (mncView) {
      const opt = MNC_VIEW_OPTIONS.find((entry) => entry.id === mncView);
      list.push({
        key: "mncView",
        label: `${t("视角", "View")}: ${opt ? t(opt.label, opt.enLabel) : mncView}`,
        onClear: () => handleSelectMncView(mncView),
      });
    }
    if (explicitOrigin) {
      list.push({
        key: "origin",
        label: `${t("控股来源", "Controller")} · ${foreignOriginLabel(explicitOrigin, locale)}`,
        onClear: () => setOrigin(""),
      });
    }
    if (ownership) {
      const labels: Record<string, string> = {
        state: t("央企 / 国企", "State-owned"),
        joint: t("合资", "Joint venture"),
        private: t("民营 / 私企", "Private"),
        dispersed: t("分散持股", "Dispersed ownership"),
        unknown: t("待核实", "Unverified"),
      };
      list.push({
        key: "ownership",
        label: `${t("企业性质", "Ownership")} · ${labels[ownership] ?? ownership}`,
        onClear: () => setOwnership(""),
      });
    }
    if (employmentSignalFilter) {
      list.push({
        key: "employmentSignal",
        label: employmentSignalFilter === "fte" ? t("仅正编", "FTE only") : t("排除外包", "No contractors"),
        onClear: () => setEmploymentSignalFilter(""),
      });
    }
    if (hybridOnly) list.push({ key: "hybridOnly", label: t("JD 明示混合办公", "Hybrid in posting"), onClear: () => setHybridOnly(false) });
    if (englishEnvOnly) list.push({ key: "englishEnvOnly", label: t("英文环境", "English env"), onClear: () => setEnglishEnvOnly(false) });
    if (rndCenterOnly) list.push({ key: "rndCenterOnly", label: t("研发中心", "R&D center"), onClear: () => setRndCenterOnly(false) });
    if (source) list.push({ key: "source", label: t("指定信息源", "Selected source"), onClear: () => setSource("") });
    if (platformFilter) {
      const opt = PLATFORM_FILTER_OPTIONS.find(([k]) => k === platformFilter);
      list.push({ key: "platform", label: `平台: ${opt ? opt[1] : platformFilter}`, onClear: () => setPlatformFilter("") });
    }
    if (salaryFilter) {
      const opt = SALARY_FILTER_OPTIONS.find(([k]) => k === salaryFilter);
      list.push({ key: "salary", label: `薪资: ${opt ? opt[1] : salaryFilter}`, onClear: () => setSalaryFilter("") });
    }
    if (salaryMin || salaryMax) {
      const range = salaryMin && salaryMax ? salaryMin + "–" + salaryMax : salaryMin ? "≥ " + salaryMin : "≤ " + salaryMax;
      list.push({ key: "salaryRange", label: t("年薪 " + range + " 万元", "Annual pay " + range + " × 10k CNY"),
        onClear: () => { setSalaryMin(""); setSalaryMax(""); } });
    }
    if (maxKm && !distanceFilter) {
      list.push({ key: "distance", label: t("直线距离 ≤ ", "Distance ≤ ") + maxKm + " km", onClear: () => setMaxKm("") });
    }
    if (distanceFilter) {
      const opt = DISTANCE_FILTER_OPTIONS.find(([k]) => k === distanceFilter);
      list.push({ key: "distance", label: `距离: ${opt ? opt[1] : distanceFilter}`, onClear: () => { setDistanceFilter(""); setMaxKm(""); } });
    }
    if (pubFilter) {
      const opt = PUBLICATION_FILTER_OPTIONS.find(([k]) => k === pubFilter);
      list.push({ key: "pub", label: `发布: ${opt ? opt[1] : pubFilter}`, onClear: () => setPubFilter("") });
    }
    return list;
  }, [
    aiPenetratedOnly, weekendsOff, littleTravel, mncView, handleSelectMncView, ownership, explicitOrigin, locale, customConditions,
    employmentSignalFilter, hybridOnly, englishEnvOnly, rndCenterOnly,
    source, platformFilter, salaryFilter, salaryMin, salaryMax, maxKm, distanceFilter, pubFilter, t,
  ]);

  const activeFilterCount = activeFilterPills.length;

  function applyKeywordChip(keyword: string) {
    if (text.trim() === keyword.trim()) setText("");
    else setText(keyword);
  }

  const chinaFilter = useMemo(() => buildChinaRegionFilter(chinaSelection), [chinaSelection]);
  const chinaCities = useMemo(() => getChinaCities(chinaSelection.provinceCode ?? ""), [chinaSelection.provinceCode]);
  const chinaDistricts = useMemo(
    () => getChinaDistricts(chinaSelection.provinceCode ?? "", chinaSelection.cityCode ?? ""),
    [chinaSelection.provinceCode, chinaSelection.cityCode],
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    if (mode === "domestic" && chinaSelection.provinceCode) {
      resolveAdminBoundaryHighlight(chinaSelection, theme, controller.signal)
        .then((boundary) => { if (!cancelled) setAdminBoundary(boundary); })
        .catch(() => { if (!cancelled) setAdminBoundary(null); });
    } else {
      setAdminBoundary(null);
    }
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [mode, chinaSelection, theme]);

  function showTemporaryPrefillNotice(message: string, ms: number) {
    setPrefillNotice(message);
    if (prefillTimer.current) clearTimeout(prefillTimer.current);
    prefillTimer.current = setTimeout(() => setPrefillNotice(null), ms);
  }

  function applyResumePrefill(salarySupported: boolean) {
    if (!resumePrefill.hasResumeData) return;
    if (resumePrefill.targetRole) setText(resumePrefill.targetRole);
    if (resumePrefill.mode === "domestic" && resumePrefill.chinaSelection.provinceCode) {
      setMode("domestic");
      setChinaSelection(resumePrefill.chinaSelection);
      setCountry("");
      setRegion("");
      setRegionText("");
    } else if (resumePrefill.countryCode) {
      setMode("global");
      setCountry(resumePrefill.countryCode);
      setChinaSelection({});
      setRegion("");
      setRegionText("");
    }
    if (resumePrefill.salaryMinWan && !salaryMin && salarySupported) {
      setSalaryMin(resumePrefill.salaryMinWan);
    }
    showTemporaryPrefillNotice(`已参考当前简历自动填入：${resumePrefill.summaryLabel}`, 4000);
  }

  function expandWorkRegion(next: "global" | "domestic") {
    setMode(next);
    setCountry("");
    setRegion("");
    setRegionText("");
    setChinaSelection({});
    setAdminBoundary(null);
  }

  function clearNarrowRoleFilters(keyword: string) {
    setCustomConditions(DEFAULT_ATLAS_CUSTOM_CONDITIONS);
    setMncView("");
    setOrigin("");
    setOwnership("");
    setSource("");
    setSalaryMin("");
    setSalaryMax("");
    setMaxKm("");
    setPlatformFilter("");
    setSalaryFilter("");
    setDistanceFilter("");
    setPubFilter("");
    setEmploymentSignalFilter("");
    setWeekendsOff(false);
    setLittleTravel(false);
    setMatchProfile(false);
    setSavedOnly(false);
    setHybridOnly(false);
    setEnglishEnvOnly(false);
    setRndCenterOnly(false);
    setAiPenetratedOnly(false);
    setText(keyword);
  }

  function resetCoreFilters() {
    setCustomConditions(DEFAULT_ATLAS_CUSTOM_CONDITIONS);
    setText("");
    setCountry("");
    setRegion("");
    setRegionText("");
    setChinaSelection({});
    setAdminBoundary(null);
    setMncView("");
    setOrigin("");
    setOwnership("");
    setSource("");
    setSalaryMin("");
    setSalaryMax("");
    setMaxKm("");
    setIncludeUnclassified(false);
    setSort("relevance");
    setDirection("desc");
    setPlatformFilter("");
    setSalaryFilter("");
    setDistanceFilter("");
    setPubFilter("");
    setEmploymentSignalFilter("");
    setWeekendsOff(false);
    setLittleTravel(false);
    setMatchProfile(false);
    setSavedOnly(false);
    setHybridOnly(false);
    setEnglishEnvOnly(false);
    setRndCenterOnly(false);
    setAiPenetratedOnly(false);
  }

  const applyContinuityFilters = useCallback((saved: AtlasFiltersContinuity) => {
    if (saved.mode !== undefined) setMode(saved.mode);
    if (saved.text !== undefined) setText(saved.text);
    if (saved.country !== undefined) setCountry(saved.country);
    if (saved.region !== undefined) setRegion(saved.region);
    if (saved.regionText !== undefined) setRegionText(saved.regionText);
    if (saved.chinaSelection !== undefined) setChinaSelection(saved.chinaSelection);
    if (saved.explicitOrigin !== undefined) setOrigin(saved.explicitOrigin);
    if (saved.ownership !== undefined) setOwnership(saved.ownership);
    if (saved.source !== undefined) setSource(saved.source);
    if (saved.salaryMin !== undefined) setSalaryMin(saved.salaryMin);
    if (saved.salaryMax !== undefined) setSalaryMax(saved.salaryMax);
    if (saved.maxKm !== undefined) setMaxKm(saved.maxKm);
    if (saved.includeUnclassified !== undefined) setIncludeUnclassified(saved.includeUnclassified);
    if (saved.requestedSort !== undefined) setSort(saved.requestedSort);
    if (saved.direction !== undefined) setDirection(saved.direction);
    if (saved.originalCurrency !== undefined) setOriginalCurrency(saved.originalCurrency);
    if (saved.platformFilter !== undefined) setPlatformFilter(saved.platformFilter);
    if (saved.salaryFilter !== undefined) setSalaryFilter(saved.salaryFilter);
    if (saved.distanceFilter !== undefined) setDistanceFilter(saved.distanceFilter);
    if (saved.pubFilter !== undefined) setPubFilter(saved.pubFilter);
    if (saved.filtersCollapsed !== undefined) setFiltersCollapsed(saved.filtersCollapsed);
    if (saved.aiPenetratedOnly !== undefined) setAiPenetratedOnly(saved.aiPenetratedOnly);
    if (saved.mncView !== undefined) setMncView(saved.mncView);
    if (saved.customConditions !== undefined) setCustomConditions(saved.customConditions);
    if (saved.employmentSignalFilter !== undefined) setEmploymentSignalFilter(saved.employmentSignalFilter);
    if (saved.hybridOnly !== undefined) setHybridOnly(saved.hybridOnly);
    if (saved.englishEnvOnly !== undefined) setEnglishEnvOnly(saved.englishEnvOnly);
    if (saved.rndCenterOnly !== undefined) setRndCenterOnly(saved.rndCenterOnly);
    if (saved.pageSize !== undefined) setPageSize(saved.pageSize);
    if (saved.matchProfile !== undefined) setMatchProfile(saved.matchProfile);
    if (saved.savedOnly !== undefined) setSavedOnly(saved.savedOnly);
    if (saved.weekendsOff !== undefined) setWeekendsOff(saved.weekendsOff);
    if (saved.littleTravel !== undefined) setLittleTravel(saved.littleTravel);
  }, []);

  const continuityFiltersSnapshot = useMemo<AtlasFiltersContinuity>(() => ({
    mode,
    text,
    country,
    region,
    regionText,
    chinaSelection,
    explicitOrigin,
    ownership,
    source,
    salaryMin,
    salaryMax,
    maxKm,
    includeUnclassified,
    requestedSort,
    direction,
    originalCurrency,
    platformFilter,
    salaryFilter,
    distanceFilter,
    pubFilter,
    filtersCollapsed,
    aiPenetratedOnly,
    mncView,
    customConditions,
    employmentSignalFilter,
    hybridOnly,
    englishEnvOnly,
    rndCenterOnly,
    pageSize,
    matchProfile,
    savedOnly,
    weekendsOff,
    littleTravel,
  }), [
    mode, text, country, region, regionText, chinaSelection, explicitOrigin, ownership, source,
    salaryMin, salaryMax, maxKm, includeUnclassified, requestedSort, direction, originalCurrency,
    platformFilter, salaryFilter, distanceFilter, pubFilter, filtersCollapsed, aiPenetratedOnly,
    mncView, customConditions, employmentSignalFilter, hybridOnly, englishEnvOnly, rndCenterOnly,
    pageSize, matchProfile, savedOnly, weekendsOff, littleTravel,
  ]);

  const searchFilterCount = activeFilterCount + Number(Boolean(region))
    + Number(includeUnclassified && mode === "domestic" && !chinaFilter.selectedProvince);

  return {
    applyContinuityFilters,
    continuityFiltersSnapshot,
    resumePrefill,
    matchProfile, setMatchProfile, savedOnly, setSavedOnly,
    weekendsOff, setWeekendsOff, littleTravel, setLittleTravel,
    resumeSkillChips,
    prefillNotice,
    showTemporaryPrefillNotice,
    applyResumePrefill,
    expandWorkRegion,
    mode,
    setMode,
    text,
    setText,
    country,
    setCountry,
    region,
    setRegion,
    regionText,
    setRegionText,
    chinaSelection,
    setChinaSelection,
    adminBoundary,
    customConditions,
    setCustomConditions,
    explicitOrigin,
    origin,
    setOrigin,
    ownership,
    setOwnership,
    source,
    setSource,
    salaryMin,
    setSalaryMin,
    salaryMax,
    setSalaryMax,
    maxKm,
    setMaxKm,
    includeUnclassified,
    setIncludeUnclassified,
    requestedSort,
    sort,
    setSort,
    direction,
    setDirection,
    originalCurrency,
    setOriginalCurrency,
    platformFilter,
    setPlatformFilter,
    salaryFilter,
    setSalaryFilter,
    distanceFilter,
    setDistanceFilter,
    pubFilter,
    setPubFilter,
    filtersCollapsed,
    setFiltersCollapsed,
    aiPenetratedOnly,
    setAiPenetratedOnly,
    aiBannerDismissed,
    setAiBannerDismissed,
    mncView,
    setMncView,
    employmentSignalFilter,
    setEmploymentSignalFilter,
    hybridOnly,
    setHybridOnly,
    englishEnvOnly,
    setEnglishEnvOnly,
    rndCenterOnly,
    setRndCenterOnly,
    pageSize,
    setPageSize,
    handleSelectMncView,
    activeFilterPills,
    activeFilterCount,
    searchFilterCount,
    applyKeywordChip,
    chinaFilter,
    chinaCities,
    chinaDistricts,
    clearNarrowRoleFilters,
    resetCoreFilters,
  };
}
