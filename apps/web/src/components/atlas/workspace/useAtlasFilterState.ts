import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FactBase, ProjectedResume } from "@better-me/core";
import { resolveAdminBoundaryHighlight, type AdminBoundaryHighlight } from "../admin-boundary-service";
import {
  countryName,
  DISTANCE_FILTER_OPTIONS,
  foreignOriginLabel,
  isForeignOriginFilter,
  MNC_VIEW_OPTIONS,
  PLATFORM_FILTER_OPTIONS,
  PUBLICATION_FILTER_OPTIONS,
  SALARY_FILTER_OPTIONS,
  type AtlasMncView,
} from "../atlas-filter-presets";
import { buildChinaRegionFilter, getChinaCities, getChinaDistricts, type ChinaRegionSelection } from "../china-regions";
import { extractResumePrefill } from "../resume-prefill";

export interface UseAtlasFilterStateOptions {
  resume?: ProjectedResume | null;
  factBase?: FactBase | null;
  theme: "light" | "dark";
  locale: "zh" | "en";
  t: (zh: string, en: string) => string;
}

export function useAtlasFilterState(options: UseAtlasFilterStateOptions) {
  const { resume, factBase, theme, locale, t } = options;

  const resumePrefill = useMemo(() => extractResumePrefill(resume, factBase), [resume, factBase]);
  const targetRoleKeyword = resumePrefill.targetRole.trim().toLowerCase();
  const resumeMatchQuery = (resumePrefill.targetRole.trim() || resumePrefill.skills[0]?.trim() || "").trim();
  const resumeSkillChips = resumePrefill.skills.filter((skill) => skill.trim().toLowerCase() !== targetRoleKeyword);
  const [prefillNotice, setPrefillNotice] = useState<string | null>(null);
  const prefillTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (prefillTimer.current) clearTimeout(prefillTimer.current);
  }, []);

  const [mode, setMode] = useState<"global" | "domestic">("global");
  const [text, setText] = useState("");
  const [country, setCountry] = useState("");
  const [region, setRegion] = useState("");
  const [regionText, setRegionText] = useState("");
  const [chinaSelection, setChinaSelection] = useState<ChinaRegionSelection>({});
  const [adminBoundary, setAdminBoundary] = useState<AdminBoundaryHighlight | null>(null);
  const [origin, setOrigin] = useState("");
  const [ownership, setOwnership] = useState("");
  const [source, setSource] = useState("");
  const [salaryMin, setSalaryMin] = useState("");
  const [salaryMax, setSalaryMax] = useState("");
  const [maxKm, setMaxKm] = useState("");
  const [includeUnclassified, setIncludeUnclassified] = useState(false);
  const [sort, setSort] = useState<"relevance" | "salary" | "distance" | "updated">("relevance");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [originalCurrency, setOriginalCurrency] = useState(false);
  const [platformFilter, setPlatformFilter] = useState("");
  const [salaryFilter, setSalaryFilter] = useState("");
  const [distanceFilter, setDistanceFilter] = useState("");
  const [pubFilter, setPubFilter] = useState("");
  const [filtersCollapsed, setFiltersCollapsed] = useState(true);
  const [aiPenetratedOnly, setAiPenetratedOnly] = useState(false);
  const [aiBannerDismissed, setAiBannerDismissed] = useState(false);
  const [mncView, setMncView] = useState<AtlasMncView>("");
  const [employmentSignalFilter, setEmploymentSignalFilter] = useState<"" | "fte" | "exclude-contractor">("");
  const [hybridOnly, setHybridOnly] = useState(false);
  const [englishEnvOnly, setEnglishEnvOnly] = useState(false);
  const [rndCenterOnly, setRndCenterOnly] = useState(false);
  const [pageSize, setPageSize] = useState<number>(30);

  useEffect(() => { setAiBannerDismissed(false); }, [text]);

  const handleSelectMncView = useCallback((next: AtlasMncView) => {
    if (mncView === next) {
      setMncView("");
      if (next === "china-mnc" || next === "remote-apac") {
        setOrigin((prev) => (isForeignOriginFilter(prev) ? "" : prev));
      }
      return;
    }
    setMncView(next);
    if (next === "china-mnc") {
      setOwnership("");
      setCountry("");
      setRegion("");
      setRegionText("");
      setOrigin((prev) => (isForeignOriginFilter(prev) ? prev : "FOREIGN_ALL"));
    } else if (next === "remote-apac") {
      setOwnership("");
      setCountry("");
      setRegion("");
      setRegionText("");
      setChinaSelection({});
      setOrigin((prev) => (isForeignOriginFilter(prev) ? prev : "FOREIGN_ALL"));
    } else if (next === "overseas") {
      setChinaSelection({});
      if (mncView === "china-mnc" || mncView === "remote-apac") {
        setOrigin((prev) => (prev === "FOREIGN_ALL" ? "" : prev));
      }
    }
  }, [mncView]);

  const activeFilterPills = useMemo(() => {
    const list: Array<{ key: string; label: string; onClear: () => void }> = [];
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
    const implicitForeignOnly = (mncView === "china-mnc" || mncView === "remote-apac") && origin === "FOREIGN_ALL" && !ownership;
    if ((ownership || origin) && !implicitForeignOnly) {
      let label = "性质: ";
      if (isForeignOriginFilter(origin)) label += foreignOriginLabel(origin, locale);
      else if (ownership === "state") label += "央企/国企";
      else if (ownership === "joint") label += "合资";
      else if (ownership === "private" && origin === "CN") label += "民企";
      else if (ownership === "private") label += "民营 / 私企";
      else if (ownership === "dispersed") label += "分散持股";
      else if (ownership === "unknown") label += "待核实";
      else if (origin) label += countryName(origin);
      else label += ownership;
      list.push({
        key: "ownership",
        label,
        onClear: () => {
          setOwnership("");
          setOrigin(mncView === "china-mnc" || mncView === "remote-apac" ? "FOREIGN_ALL" : "");
        },
      });
    }
    if (employmentSignalFilter) {
      list.push({
        key: "employmentSignal",
        label: employmentSignalFilter === "fte" ? t("仅正编", "FTE only") : t("排除外包", "No contractors"),
        onClear: () => setEmploymentSignalFilter(""),
      });
    }
    if (hybridOnly) list.push({ key: "hybridOnly", label: t("混合办公", "Hybrid"), onClear: () => setHybridOnly(false) });
    if (englishEnvOnly) list.push({ key: "englishEnvOnly", label: t("英文环境", "English env"), onClear: () => setEnglishEnvOnly(false) });
    if (rndCenterOnly) list.push({ key: "rndCenterOnly", label: t("研发中心", "R&D center"), onClear: () => setRndCenterOnly(false) });
    if (platformFilter) {
      const opt = PLATFORM_FILTER_OPTIONS.find(([k]) => k === platformFilter);
      list.push({ key: "platform", label: `平台: ${opt ? opt[1] : platformFilter}`, onClear: () => setPlatformFilter("") });
    }
    if (salaryFilter) {
      const opt = SALARY_FILTER_OPTIONS.find(([k]) => k === salaryFilter);
      list.push({ key: "salary", label: `薪资: ${opt ? opt[1] : salaryFilter}`, onClear: () => setSalaryFilter("") });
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
    aiPenetratedOnly, mncView, handleSelectMncView, ownership, origin, locale,
    employmentSignalFilter, hybridOnly, englishEnvOnly, rndCenterOnly,
    platformFilter, salaryFilter, distanceFilter, pubFilter, t,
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

  const resumeMatchActive = Boolean(
    resumeMatchQuery && text.trim().toLowerCase() === resumeMatchQuery.toLowerCase(),
  );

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

  function clearNarrowRoleFilters(keyword: string) {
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
    setHybridOnly(false);
    setEnglishEnvOnly(false);
    setRndCenterOnly(false);
    setAiPenetratedOnly(false);
    setText(keyword);
  }

  function resetCoreFilters() {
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
    setHybridOnly(false);
    setEnglishEnvOnly(false);
    setRndCenterOnly(false);
    setAiPenetratedOnly(false);
  }

  const searchFilterCount = activeFilterCount + Number(Boolean(source)) + Number(Boolean(salaryMin || salaryMax))
    + Number(Boolean(maxKm && !distanceFilter)) + Number(Boolean(region))
    + Number(includeUnclassified && mode === "domestic" && !chinaFilter.selectedProvince);

  return {
    resumePrefill,
    resumeMatchQuery,
    resumeSkillChips,
    resumeMatchActive,
    prefillNotice,
    showTemporaryPrefillNotice,
    applyResumePrefill,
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
