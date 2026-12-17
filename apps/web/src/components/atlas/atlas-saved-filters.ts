import { EntityIdSchema, JobQuerySchema } from "@better-me/opportunities";
import { z } from "zod";
import {
  countryName, DISTANCE_FILTER_OPTIONS, foreignOriginLabel, MNC_VIEW_OPTIONS,
  PLATFORM_FILTER_OPTIONS, PUBLICATION_FILTER_OPTIONS, SALARY_FILTER_OPTIONS,
} from "./atlas-filter-presets";
import { resolveChinaRegionSelection } from "./china-regions";
import { CUSTOM_CHOICE_GROUPS, CUSTOM_TEXT_FIELDS, type useAtlasFilterState } from "./workspace/useAtlasFilterState";

export const ATLAS_SAVED_FILTERS_KEY = "better-me:atlas-saved-filters:v1";
export const MAX_FILTER_NAME = 40;
export const MAX_FILTER_SETS = 40;
export type AtlasFilters = ReturnType<typeof useAtlasFilterState>;

const numeric = z.string().max(24).refine(value => !value || (/^(?:\d+\.?\d*|\.\d+)$/u.test(value) && Number.isFinite(Number(value))));
const option = (options: readonly (readonly string[])[]) => z.string().refine(id => options.some(([key]) => key === id));
const customText = z.string().max(120);
const field = JobQuerySchema.shape;
const asSet = <T extends string>(values: T[]) => [...new Set(values)].sort();
const conditions = z.object({
  text: z.string().max(300),
  mode: z.enum(["domestic", "global"]), country: z.string().regex(/^(?:[A-Z]{2})?$/u),
  region: z.union([field.workRegionIds.unwrap().element, z.literal("")]), regionText: z.string().max(300),
  chinaSelection: z.strictObject({
    provinceCode: z.string().optional(), cityCode: z.string().optional(), districtCode: z.string().optional(),
  }).refine(input => {
    if (input.provinceCode === undefined && input.cityCode === undefined && input.districtCode === undefined) return true;
    const { selection } = resolveChinaRegionSelection(input);
    return selection.provinceCode === input.provinceCode && selection.cityCode === input.cityCode && selection.districtCode === input.districtCode;
  }),
  mncView: z.enum(["", "china-mnc", "remote-apac", "overseas"]),
  explicitOrigin: z.string().regex(/^(?:[A-Z]{2}|unknown|FOREIGN_ALL|GROUP_(?:US|EU|JPKR|HKSGTW))?$/u),
  ownership: z.enum(["", "state", "private", "joint", "dispersed", "unknown"]),
  source: z.union([EntityIdSchema, z.literal("")]), platformFilter: option(PLATFORM_FILTER_OPTIONS),
  salaryMin: numeric, salaryMax: numeric, salaryFilter: option(SALARY_FILTER_OPTIONS),
  maxKm: numeric.refine(value => Number(value) <= 40100), distanceFilter: option(DISTANCE_FILTER_OPTIONS),
  pubFilter: option(PUBLICATION_FILTER_OPTIONS),
  includeUnclassified: z.boolean(), matchProfile: z.boolean(), savedOnly: z.boolean(),
  employmentSignalFilter: z.enum(["", "fte", "exclude-contractor"]),
  hybridOnly: z.boolean(), englishEnvOnly: z.boolean(), rndCenterOnly: z.boolean(),
  weekendsOff: z.boolean(), littleTravel: z.boolean(), aiPenetratedOnly: z.boolean(),
  requestedSort: z.enum(["companies", "relevance", "updated", "distance", "salary"]), direction: z.enum(["asc", "desc"]),
  customConditions: z.strictObject({
    workModes: field.workModes.unwrap().transform(values => asSet(values)),
    employmentTypes: field.employmentTypes.unwrap().transform(values => asSet(values)),
    statuses: z.array(field.statuses.unwrap().element).max(3).transform(values => asSet(values)),
    searchMode: z.enum(["fuzzy", "exact"]), titleInclude: customText, titleExclude: customText,
    companyInclude: customText, companyExclude: customText,
  }),
});
export type AtlasFilterSnapshot = z.infer<typeof conditions>;
const validRange = (c: AtlasFilterSnapshot) => !c.salaryMin || !c.salaryMax || Number(c.salaryMin) <= Number(c.salaryMax);
const reusable = conditions.refine(validRange);
const entry = z.strictObject({
  id: z.string().uuid(), name: z.string().trim().min(1).max(MAX_FILTER_NAME),
  conditions: conditions.strict().refine(validRange),
});
export type AtlasFilterSet = z.infer<typeof entry>;
export const comparableName = (name: string) => name.trim().normalize("NFKC").toLowerCase();
const archive = z.strictObject({
  schemaVersion: z.literal(1), entries: z.array(entry).max(MAX_FILTER_SETS),
}).refine(({ entries }) => new Set(entries.map(item => item.id)).size === entries.length
  && new Set(entries.map(item => comparableName(item.name))).size === entries.length);

// The schema is the allow-list. The hook also contains résumé prefill, map
// geometry and callbacks, none of which belongs in a reusable search.
export function captureAtlasFilters(filters: AtlasFilters): AtlasFilterSnapshot | undefined {
  const result = reusable.safeParse(filters);
  return result.success ? result.data : undefined;
}

export function applyAtlasFilters(f: AtlasFilters, c: AtlasFilterSnapshot) {
  f.setMode(c.mode); f.setText(c.text); f.setCountry(c.country); f.setRegion(c.region); f.setRegionText(c.regionText);
  f.setChinaSelection(c.chinaSelection); f.setMncView(c.mncView); f.setOrigin(c.explicitOrigin); f.setOwnership(c.ownership);
  f.setSource(c.source); f.setPlatformFilter(c.platformFilter); f.setPubFilter(c.pubFilter);
  f.setSalaryMin(c.salaryMin); f.setSalaryMax(c.salaryMax); f.setSalaryFilter(c.salaryFilter);
  f.setMaxKm(c.maxKm); f.setDistanceFilter(c.distanceFilter); f.setIncludeUnclassified(c.includeUnclassified);
  f.setMatchProfile(c.matchProfile); f.setSavedOnly(c.savedOnly); f.setEmploymentSignalFilter(c.employmentSignalFilter);
  f.setHybridOnly(c.hybridOnly); f.setEnglishEnvOnly(c.englishEnvOnly); f.setRndCenterOnly(c.rndCenterOnly);
  f.setWeekendsOff(c.weekendsOff); f.setLittleTravel(c.littleTravel); f.setAiPenetratedOnly(c.aiPenetratedOnly);
  f.setCustomConditions(c.customConditions); f.setSort(c.requestedSort); f.setDirection(c.direction);
}

export type SavedFilterArchive = { raw: string | null; entries: AtlasFilterSet[]; error?: string };
export function readFilterArchive(storage: Storage): SavedFilterArchive {
  try {
    const raw = storage.getItem(ATLAS_SAVED_FILTERS_KEY);
    if (raw === null) return { raw, entries: [] };
    try {
      if (raw.length <= 512_000) return { raw, entries: archive.parse(JSON.parse(raw)).entries };
    } catch { /* Do not overwrite an archive from a newer version or a failed migration. */ }
    return { raw, entries: [], error: "筛选方案已损坏或版本不兼容。原数据已保留，请检查后重新读取。" };
  } catch {
    return { raw: null, entries: [], error: "无法读取筛选方案。请允许此站点使用本机存储后重试。" };
  }
}

export function writeFilterArchive(storage: Storage, previous: SavedFilterArchive, entries: AtlasFilterSet[]): SavedFilterArchive {
  if (previous.error) return previous;
  const current = readFilterArchive(storage);
  if (current.error) return current;
  if (current.raw !== previous.raw) return { ...current, error: "其他窗口的方案已变化。请重新读取后操作。" };
  const raw = JSON.stringify(archive.parse({ schemaVersion: 1, entries }));
  storage.setItem(ATLAS_SAVED_FILTERS_KEY, raw);
  return { raw, entries };
}

export function requiresAnchor(c: Pick<AtlasFilterSnapshot, "maxKm" | "distanceFilter" | "requestedSort">) {
  return Boolean(c.maxKm || c.distanceFilter || c.requestedSort === "distance");
}

export function filterSummary(c: AtlasFilterSnapshot, locale: "zh" | "en" = "zh") {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const names = locale === "en" && typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "region" }) : undefined;
  const country = (code: string) => names?.of(code) ?? countryName(code);
  const view = MNC_VIEW_OPTIONS.find(v => v.id === c.mncView);
  const place = resolveChinaRegionSelection(c.chinaSelection);
  const extra = c.customConditions;
  const sort = c.requestedSort === "relevance" && !c.text.trim() ? "companies" : c.requestedSort;
  const pay = c.salaryMin && c.salaryMax ? `${c.salaryMin}–${c.salaryMax}` : c.salaryMin ? `≥${c.salaryMin}` : c.salaryMax ? `≤${c.salaryMax}` : "";
  const label = (options: readonly (readonly string[])[], key: string) =>
    key && t(options.find(([id]) => id === key)?.[1] ?? key, key);
  const order = { companies: t("企业交错", "By company"), relevance: t("相关度", "Relevance"), updated: t("最近更新", "Recently updated"),
    salary: t("薪资", "Pay"), distance: t("距离", "Distance") };
  return [
    c.text, c.mode === "domestic" ? [place.selectedProvince?.name, place.selectedCity?.label, place.selectedDistrict?.name].filter(Boolean).join(" ") || t("国内", "Domestic")
      : [c.country && country(c.country), c.region, c.regionText].filter(Boolean).join(" "),
    view && t(view.label, view.enLabel),
    c.explicitOrigin && (/^[A-Z]{2}$/u.test(c.explicitOrigin) ? country(c.explicitOrigin) : foreignOriginLabel(c.explicitOrigin, locale)),
    c.ownership && t(({ state: "国有", private: "民营", joint: "合资", dispersed: "分散持股", unknown: "性质待核实" })[c.ownership], c.ownership),
    ...CUSTOM_CHOICE_GROUPS.map(({ key, items, zh, en }) => {
      const selected: string[] = extra[key];
      return selected.length > 0 && t(zh, en) + " " + items.filter(([id]) => selected.includes(id)).map(([, value, labelEn]) => t(value, labelEn)).join("/");
    }),
    ...CUSTOM_TEXT_FIELDS.map(([key, zh, en]) => extra[key] && t(zh, en) + " " + extra[key]),
    extra.searchMode === "exact" && t("精确匹配", "Exact search"), c.matchProfile && t("简历相关", "Résumé matches"), c.savedOnly && t("只看收藏", "Saved only"),
    c.weekendsOff && t("双休", "Weekends off"), c.littleTravel && t("少出差", "Limited travel"), c.hybridOnly && t("JD 明示混合办公", "Hybrid in posting"), c.rndCenterOnly && t("研发中心", "R&D center"),
    c.englishEnvOnly && t("英文环境", "English env"), c.aiPenetratedOnly && t("仅规则命中", "Keyword hits only"),
    c.employmentSignalFilter && (c.employmentSignalFilter === "fte" ? t("仅正编", "FTE only") : t("排除外包", "No contractors")),
    c.source && t("指定来源", "Specific source"), label(PLATFORM_FILTER_OPTIONS, c.platformFilter), label(PUBLICATION_FILTER_OPTIONS, c.pubFilter),
    pay && t(`年薪 ${pay} 万`, `Annual ${pay} × 10k CNY`), label(SALARY_FILTER_OPTIONS, c.salaryFilter), label(DISTANCE_FILTER_OPTIONS, c.distanceFilter),
    c.maxKm && `≤${c.maxKm} km`, c.includeUnclassified && t("含未分类地点", "Include unclassified"),
    order[sort] + (c.direction === "asc" ? " ↑" : " ↓"),
  ].filter(Boolean).join(" · ");
}
