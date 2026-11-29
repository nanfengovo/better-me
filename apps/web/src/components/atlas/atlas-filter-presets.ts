import { CompanyColorConfigSchema, getDefaultCompanyColorConfig, type CompanyColorConfig } from "@better-me/opportunities";
import { privateStorage as localStorage } from "../../lib/identity";

export const COLOR_KEY = "better-me:atlas-colors:v1";

const regionNames = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["zh"], { type: "region" }) : undefined;
const regionNameCache = new Map<string, string>();

export function countryName(code: string): string {
  if (code === "unknown") return "待核实";
  const cached = regionNameCache.get(code);
  if (cached !== undefined) return cached;
  let resolved: string;
  try {
    resolved = regionNames?.of(code) ?? code;
  } catch {
    resolved = code;
  }
  regionNameCache.set(code, resolved);
  return resolved;
}

export type AtlasMncView = "" | "china-mnc" | "remote-apac" | "overseas";
export type ForeignRegionGroupId = "GROUP_US" | "GROUP_EU" | "GROUP_JPKR" | "GROUP_HKSGTW";

export const MNC_VIEW_OPTIONS: ReadonlyArray<{ id: Exclude<AtlasMncView, "">; label: string; enLabel: string }> = [
  { id: "china-mnc", label: "在华外企", enLabel: "MNC in China" },
  { id: "remote-apac", label: "可远程 APAC", enLabel: "Remote APAC" },
  { id: "overseas", label: "海外岗位", enLabel: "Overseas" },
];

/**
 * Controller jurisdiction groups under the foreign-employer ("外企") view.
 * HK/MO/TW are consistently treated as non-mainland controller jurisdictions
 * (matching foreignOrigins = verified controller jurisdictions excluding CN/unknown)
 * so the 外企 view and 港新台 sub-filter use one consistent boundary.
 */
export const FOREIGN_REGION_GROUPS: ReadonlyArray<{
  id: ForeignRegionGroupId;
  label: string;
  enLabel: string;
  codes: readonly string[];
  color: string;
}> = [
  { id: "GROUP_US", label: "美企", enLabel: "US", codes: ["US"], color: "#76BD8A" },
  {
    id: "GROUP_EU",
    label: "欧企",
    enLabel: "Europe",
    codes: ["DE", "FR", "CH", "GB", "NL", "SE", "DK", "FI", "NO", "IT", "ES", "BE", "AT", "IE", "LU"],
    color: "#14532D",
  },
  { id: "GROUP_JPKR", label: "日韩", enLabel: "JP / KR", codes: ["JP", "KR"], color: "#5F8B7A" },
  { id: "GROUP_HKSGTW", label: "港新台", enLabel: "HK / SG / TW", codes: ["HK", "SG", "TW", "MO"], color: "#B5DDBE" },
];

const FOREIGN_REGION_GROUP_MAP = new Map<string, (typeof FOREIGN_REGION_GROUPS)[number]>(
  FOREIGN_REGION_GROUPS.map((group) => [group.id, group]),
);

export const DEFAULT_FOREIGN_CONTROLLER_CODES: readonly string[] = [
  "US", "DE", "FR", "CH", "GB", "NL", "SE", "DK", "FI", "NO", "IT", "ES", "BE", "AT", "IE", "LU",
  "JP", "KR", "HK", "SG", "TW", "MO", "CA", "AU", "NZ", "IL", "IN",
];

export function isForeignOriginFilter(origin: string): boolean {
  if (!origin || origin === "CN" || origin === "unknown") return false;
  return origin === "FOREIGN_ALL" || FOREIGN_REGION_GROUP_MAP.has(origin) || /^[A-Z]{2}$/.test(origin);
}

export function resolveControllerJurisdictions(origin: string, foreignOrigins: readonly string[]): string[] {
  if (!origin) return [];
  if (origin === "FOREIGN_ALL") {
    return foreignOrigins.length > 0 ? [...foreignOrigins] : [...DEFAULT_FOREIGN_CONTROLLER_CODES];
  }
  const group = FOREIGN_REGION_GROUP_MAP.get(origin);
  if (group) return [...group.codes];
  return [origin];
}

export function foreignOriginLabel(origin: string, locale: "zh" | "en" = "zh"): string {
  if (origin === "FOREIGN_ALL") return locale === "en" ? "Foreign MNC" : "外企";
  const group = FOREIGN_REGION_GROUP_MAP.get(origin);
  if (group) return locale === "en" ? group.enLabel : group.label;
  return countryName(origin);
}

export function initialColors(): CompanyColorConfig {
  try {
    const saved = localStorage.getItem(COLOR_KEY);
    if (saved) return CompanyColorConfigSchema.parse(JSON.parse(saved));
  } catch {
    /* Defaults remain available when storage is blocked. */
  }
  return getDefaultCompanyColorConfig();
}

export function colorForCountryCode(code: string, config: CompanyColorConfig): string {
  for (const rule of config.rules) {
    if (rule.jurisdictions?.includes(code)) {
      return rule.color;
    }
    if (rule.group) {
      const group = config.groups.find((g) => g.id === rule.group);
      if (group?.jurisdictions.includes(code)) {
        return rule.color;
      }
    }
  }
  return config.rules.find((r) => r.id === "other-known")?.color ?? config.defaultColor;
}

export const PLATFORM_FILTER_OPTIONS = [
  ["", "全部平台"],
  ["51job", "51Job"],
  ["boss", "BOSS直聘"],
  ["liepin", "猎聘"],
  ["linkedin", "领英"],
  ["tencent", "腾讯招聘"],
  ["official", "官网直聘"],
  ["other", "其他公开源"],
] as const;

export const SALARY_FILTER_OPTIONS = [
  ["", "全部薪资"],
  ["<10k", "10k以下"],
  ["10-20k", "10-20k"],
  ["20-30k", "20-30k"],
  ["30-50k", "30-50k"],
  [">50k", "50k以上"],
  ["negotiable", "薪资面议"],
] as const;

export const DISTANCE_FILTER_OPTIONS = [
  ["", "全部距离"],
  ["5km", "5km内"],
  ["10km", "10km内"],
  ["20km", "20km内"],
  ["30km", "30km内"],
  ["50km", "50km内"],
  ["exact", "精确定位"],
] as const;

export const PUBLICATION_FILTER_OPTIONS = [
  ["", "全部时间"],
  ["3d", "3天内"],
  ["7d", "7天内"],
  ["30d", "30天内"],
  ["90d", "3个月内"],
  [">90d", "3个月前"],
] as const;
