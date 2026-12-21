import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { load } from "cheerio";
import { z } from "zod";
import { gcj02ToWgs84, resolveAmapApiKey } from "../../../apps/job-service/src/office-address-provider";
import { resolveJobAtlasDataDirectory } from "./job-atlas-paths";
import { getNetworkOperation } from "./network-proxy";
import { ControlledEgressError, guardedFetchText, type EgressDnsResolver } from "./controlled-egress";

export const ALLOWED_DETAIL_FETCH_DOMAINS = [
  "zhipin.com",
  "51job.com",
  "liepin.com",
  "zhaopin.com",
  "linkedin.com",
  "lagou.com",
  "seek.com.au",
  "indeed.com",
  "gradconnection.com",
  "careers.tencent.com",
  "jobs.bytedance.com",
  "talent.alibaba.com",
  "jobs.lever.co",
  "boards.greenhouse.io",
  "ashbyhq.com",
  "myworkdayjobs.com",
  "smartrecruiters.com",
] as const;

export const ReverseOfficeLookupTierSchema = z.enum([
  "posting-detail",
  "jd-text",
  "map-poi",
  "web-office-search",
  "same-company-index",
]);
export type ReverseOfficeLookupTier = z.infer<typeof ReverseOfficeLookupTierSchema>;

export const ReverseOfficeCoordinateMeaningSchema = z.enum(["building", "entrance", "site"]);
export type ReverseOfficeCoordinateMeaning = z.infer<typeof ReverseOfficeCoordinateMeaningSchema>;

export const KnownCompanyOfficeInputSchema = z.object({
  jobId: z.string().trim().min(1).max(240),
  formattedAddress: z.string().trim().min(1).max(2000),
  streetAddress: z.string().trim().min(1).max(1000),
  city: z.string().trim().max(120).optional(),
  district: z.string().trim().max(120).optional(),
  countryCode: z.string().trim().regex(/^[A-Z]{2}$/).default("CN"),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  coordinateMeaning: ReverseOfficeCoordinateMeaningSchema.default("building"),
  evidenceUrl: z.string().trim().url().max(4096),
});

export const ReverseOfficeLookupJobInputSchema = z.object({
  jobId: z.string().trim().min(1).max(240),
  companyId: z.string().trim().max(240).optional(),
  locationId: z.string().trim().max(240).optional(),
  companyName: z.string().trim().min(1).max(300),
  jobTitle: z.string().trim().max(300).optional().default(""),
  locationRaw: z.string().trim().max(1000).optional().default(""),
  city: z.string().trim().max(120).optional(),
  district: z.string().trim().max(120).optional(),
  streetAddress: z.string().trim().max(1000).optional(),
  postalCode: z.string().trim().max(100).optional(),
  countryCode: z.string().trim().regex(/^[A-Z]{2}$/).optional(),
  description: z.string().max(16_000).optional(),
  listingUrl: z.string().trim().max(4096).optional(),
  platform: z.string().trim().max(80).optional(),
  allowDetailFetch: z.boolean().optional().default(true),
  allowWebSearch: z.boolean().optional().default(true),
  forceRefresh: z.boolean().optional().default(false),
  knownCompanyOffices: z.array(KnownCompanyOfficeInputSchema).max(20).optional(),
});
export type ReverseOfficeLookupJobInput = z.infer<typeof ReverseOfficeLookupJobInputSchema>;

export const ReverseOfficeLookupBatchInputSchema = z.object({
  items: z.array(ReverseOfficeLookupJobInputSchema).min(1).max(50),
  allowDetailFetch: z.boolean().optional(),
  allowWebSearch: z.boolean().optional(),
  forceRefresh: z.boolean().optional(),
});
export type ReverseOfficeLookupBatchInput = z.infer<typeof ReverseOfficeLookupBatchInputSchema>;

export type ReverseOfficeCandidate = {
  id: string;
  tier: ReverseOfficeLookupTier;
  providerId:
    | "amap-geocode"
    | "amap-poi"
    | "nominatim"
    | "photon"
    | "web-search+geocoder"
    | "same-company-index";
  tierLabel: string;
  confidence: "high" | "medium" | "low";
  score: number;
  matchReasons: string[];
  poiName?: string;
  countryCode: string;
  region?: string;
  city?: string;
  district?: string;
  formattedAddress: string;
  streetAddress: string;
  postalCode?: string;
  coordinates: {
    latitude: number;
    longitude: number;
    coordinateSystem: "WGS84";
  };
  coordinateMeaning: ReverseOfficeCoordinateMeaning;
  evidenceUrl: string;
  attribution: string;
  extractedQuote?: string;
  verification: "unverified";
};

export type ReverseOfficeAddressLead = {
  source: "posting-detail" | "jd-text" | "web-office-search";
  streetAddress: string;
  district?: string;
  evidenceUrl: string;
  quote: string;
};

export type ReverseOfficeLookupStep = {
  stage: "detail-extract" | "jd-text" | "map-poi" | "web-search" | "same-company";
  status: "hit" | "miss" | "skipped" | "error";
  detail: string;
};

export type ReverseOfficeLookupResult = {
  jobId: string;
  locationId?: string;
  companyName: string;
  resolvedCity?: string;
  resolvedDistrict?: string;
  resolvedCountryCode: string;
  status: "resolved" | "address-lead-only" | "not-found" | "remote-only" | "failed";
  candidates: ReverseOfficeCandidate[];
  addressLeads: ReverseOfficeAddressLead[];
  steps: ReverseOfficeLookupStep[];
  warnings: string[];
  providersUsed: string[];
  cached: boolean;
  elapsedMs: number;
};

export type ReverseOfficeLookupDeps = {
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  resolveDns?: EgressDnsResolver;
  amapKey?: string;
  dataDirectory?: string;
  now?: () => number;
  disableCache?: boolean;
  /** Shared only within one batch. It holds public map responses, never a job or its evidence. */
  bulk?: boolean;
  schedulerScope?: object;
  mapRequests?: Map<string, ReturnType<typeof fetchJsonSafe>>;
};

type CacheEntry = {
  updatedAt: number;
  resolvedCity?: string;
  resolvedDistrict?: string;
  resolvedCountryCode: string;
  candidates: ReverseOfficeCandidate[];
  addressLeads: ReverseOfficeAddressLead[];
  warnings: string[];
  providersUsed: string[];
};

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 600;
const REQUEST_HEADERS = {
  Accept: "application/json, text/html;q=0.9",
  "User-Agent": "BetterMe-Atlas-OfficeLookup/1.0",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
};
const WEB_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
};

const REMOTE_ONLY_PATTERN =
  /(?:完全远程|纯远程|全远程|无需到岗|无须到岗|无须到场|居家办公|在家工作|在家办公|remote\s*only|100%\s*remote)/i;
const NON_WORKPLACE_ADDRESS_PATTERN =
  /(?:面试|笔试|培训(?:地点|场地|地址|地[：:])|(?:公司|总部|注册|工商登记|邮寄|通讯|简历投递)\s*(?:地址|地点|所在地|地[：:])|总部位于|为总部|工商注册地|非(?:本岗位)?(?:办公|工作)(?:地址|地点|地)|不作为(?:本岗位)?(?:办公|工作)(?:地址|地点)|\b(?:interview|training|registered|mailing|headquarters?)\s+(?:address|location|venue|office|at)\b)/iu;

const MUNICIPALITIES = new Set(["北京", "上海", "天津", "重庆"]);
const MAJOR_CN_CITIES = [
  "北京", "上海", "广州", "深圳", "杭州", "南京", "苏州", "成都", "武汉", "西安",
  "重庆", "天津", "长沙", "郑州", "青岛", "宁波", "无锡", "厦门", "福州", "合肥",
  "济南", "大连", "沈阳", "哈尔滨", "长春", "昆明", "贵阳", "南宁", "海口", "珠海",
  "佛山", "东莞", "中山", "惠州", "常州", "南通", "徐州", "嘉兴", "绍兴", "温州",
  "金华", "台州", "泉州", "石家庄", "太原", "南昌", "兰州", "银川", "乌鲁木齐", "香港", "澳门", "台北",
];

const CN_CITY_ALIASES: Record<string, string[]> = {
  上海: ["上海", "上海市", "shanghai"],
  北京: ["北京", "北京市", "beijing"],
  深圳: ["深圳", "深圳市", "shenzhen"],
  广州: ["广州", "广州市", "guangzhou"],
  杭州: ["杭州", "杭州市", "hangzhou"],
  南京: ["南京", "南京市", "nanjing"],
  苏州: ["苏州", "苏州市", "suzhou"],
  成都: ["成都", "成都市", "chengdu"],
  武汉: ["武汉", "武汉市", "wuhan"],
  西安: ["西安", "西安市", "xian", "xi'an"],
  重庆: ["重庆", "重庆市", "chongqing"],
  天津: ["天津", "天津市", "tianjin"],
  香港: ["香港", "香港特别行政区", "hong kong"],
};

const EXCLUDED_OSM_BOUNDARY_TYPES = new Set([
  "administrative", "city", "county", "state", "province", "country", "region",
  "suburb", "district", "city_district", "municipality", "town", "village", "postcode",
]);

const LEGAL_SUFFIX_PATTERN =
  /(?:(?:中国|上海|北京|深圳|广州|杭州|苏州|南京|成都|武汉|西安|天津|重庆|江苏|浙江|广东)?(?:网络|信息|电子|智能|数字|软件|互联网|人工智能|数据|通信|机电|生物|医药|汽车|半导体|微电子|新能源|供应链|咨询|企业管理|商务)?(?:科技|技术|信息|软件|网络|数据|咨询|投资|实业|贸易|文化|传媒|控股|集团)?(?:股份)?(?:有限(?:责任)?公司|集团公司|公司)|\(中国\)|（中国）|\(上海\)|（上海）|\(北京\)|（北京）|\(深圳\)|（深圳）|\(杭州\)|（杭州）|Inc\.?|Ltd\.?|LLC|Corp\.?|Co\.?,?\s*Ltd\.?)$/i;

const ANONYMOUS_COMPANY_PATTERN =
  /^(?:某[\u4e00-\u9fa5A-Za-z0-9/·（）()-]{1,32}(?:公司|企业|集团|大厂|外企|机构|厂商|单位|工作室)|(?:知名|大型|顶尖|头部)(?:互联网|科技|软件|电子|半导体|汽车|金融|医药|外资|上市|国有|央企|国内|跨国)[\u4e00-\u9fa5/]{0,20}(?:公司|企业|集团)|保密(?:公司|企业)|匿名(?:公司|企业)|confidential(?:\s+company)?|stealth(?:\s+startup)?)$/iu;

/** Detect anonymous headhunter/recruiter company placeholders that must never trigger company-name POI or cross-job reuse. */
export function isAnonymousCompanyPlaceholder(companyName: string): boolean {
  const cleaned = cleanText(companyName);
  if (!cleaned || cleaned.length < 2) return true;
  return ANONYMOUS_COMPANY_PATTERN.test(cleaned);
}

const EXCLUDED_MAP_POI_OSM_KEYS = new Set(["shop", "highway", "railway", "natural", "waterway", "barrier", "power"]);
const EXCLUDED_MAP_POI_AMENITY_VALUES = new Set([
  "restaurant", "cafe", "fast_food", "bar", "pub", "parking", "toilets", "bench", "atm", "fuel", "bicycle_parking",
  "charging_station", "vending_machine", "parcel_locker", "car_rental", "car_wash", "bicycle_rental",
  "post_office", "bank", "pharmacy", "hospital", "clinic", "school", "kindergarten", "university",
  "cinema", "theatre", "marketplace", "place_of_worship",
]);

const memoryCacheByDir = new Map<string, Record<string, CacheEntry>>();
const AMAP_INVALID_KEY_TTL_MS = 5 * 60 * 1000;
const invalidAmapKeyCache = new Map<string, { until: number; warning: string }>();

function amapKeyFingerprint(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
}

function getBlockedAmapWarning(apiKey: string, nowMs: number): string | undefined {
  const entry = invalidAmapKeyCache.get(amapKeyFingerprint(apiKey));
  if (!entry) return undefined;
  if (nowMs >= entry.until) {
    invalidAmapKeyCache.delete(amapKeyFingerprint(apiKey));
    return undefined;
  }
  return entry.warning;
}

function markAmapKeyBlocked(apiKey: string, warning: string, nowMs: number): void {
  invalidAmapKeyCache.set(amapKeyFingerprint(apiKey), { until: nowMs + AMAP_INVALID_KEY_TTL_MS, warning });
}

/**
 * Build OSM Nominatim / Komoot Photon friendly search queries from a Chinese or international street address.
 * OSM rarely indexes concatenated Chinese strings like "上海市浦东新区世纪大道1568号中建大厦",
 * whereas spaced building/landmark or road+number queries (e.g. "中建大厦 上海", "世纪大道 1568 上海") match accurately.
 */
export function buildOsmSearchQueries(rawAddress: string, city?: string, district?: string): string[] {
  const rawClean = cleanText(rawAddress);
  const parenBrand = rawClean.match(/[（(]([^）)]{2,24})[）)]/u)?.[1]?.trim() ?? "";
  const cleaned = rawClean.replace(/[（(][^）)]{1,45}[）)]/gu, " ").replace(/\s+/g, " ").trim();
  const cityToken = normalizeCityToken(city);
  const distToken = cleanText(district);
  const queries: string[] = [];
  const push = (q: string) => {
    const normalized = q.replace(/\s+/g, " ").trim();
    if (normalized.length >= 3 && !queries.includes(normalized)) queries.push(normalized);
  };

  const hasCjk = /[\u4e00-\u9fa5]/u.test(cleaned);
  if (hasCjk) {
    // 1. Named building / plaza / science park + city (highest OSM building hit rate in China)
    const strippedAdmin = cleaned
      .replace(/^(?:[\u4e00-\u9fa5]{2,4}(?:省|市|自治区|特别行政区))+/u, "")
      .replace(/^(?:[\u4e00-\u9fa5]{2,5}(?:新区|高新区|工业园区|区|县))/u, "")
      .replace(/^[·\s]+/u, "")
      .replace(/^(?:[\u4e00-\u9fa5]{2,6}(?:街道|镇))/u, "")
      .replace(/^[·\s]+/u, "")
      .trim();
    const buildingMatch = strippedAdmin.match(
      /(?:(?:\d+[号弄栋座楼层]\s*)?)([\u4e00-\u9fa5A-Za-z0-9]{2,18}(?:大厦|大楼|广场|中心|科技园|软件园|产业园|生态园|研发中心|创新园|智电港|总部大楼|总部园区|科技城|开发区|经济园区|太古汇|企业园|SOHO))/u,
    );
    const roadNumMatch = strippedAdmin.match(/([\u4e00-\u9fa5]{2,10}(?:大道|公路|中路|东路|西路|南路|北路|路|街|道))\s*(\d{1,5})\s*号?/u);

    if (buildingMatch?.[1]) {
      const bldg = buildingMatch[1].replace(/^(?:\d+号|[\u4e00-\u9fa5]{2,8}(?:大道|公路|中路|东路|西路|南路|北路|路|街|道)\d*号?)/u, "").trim();
      if (bldg.length >= 3) {
        if (roadNumMatch?.[1]) push(`${bldg} ${roadNumMatch[1]} ${cityToken}`);
        push(`${bldg} ${cityToken}`);
      }
    }
    if (roadNumMatch?.[1] && roadNumMatch[2]) {
      push(`${roadNumMatch[1]} ${roadNumMatch[2]} ${cityToken}`);
      if (distToken) push(`${roadNumMatch[1]} ${distToken} ${cityToken}`);
    } else if (strippedAdmin.length >= 3) {
      push(`${strippedAdmin} ${cityToken}`);
    }
    if (parenBrand && /(?:总部|研发|中心|大厦|大楼|园区|基地|工厂|科技园|软件园)/.test(parenBrand)) {
      const cleanBrand = parenBrand.replace(/(?:办公点|办公区)$/u, "").trim();
      if (cleanBrand.length >= 3) push(`${cleanBrand} ${cityToken}`);
    }
  }

  // Fallback to full address with city prefix
  const full = cityToken && !cleaned.includes(cityToken)
    ? `${cleaned} ${cityToken}`
    : cleaned;
  push(full);
  return queries.slice(0, 5);
}

/**
 * Resolve the private BetterMe job/reverse-lookup data directory across web dev (`BETTERME_JOB_DATA_DIR`
 * / `~/Library/Application Support/BetterMe/job-atlas`) and packaged Electron (`BETTERME_DESKTOP_DATA/jobs`).
 */
export function resolveReverseLookupDataDir(explicitDir?: string): string {
  const custom = explicitDir?.trim();
  if (custom) return resolve(custom);
  const jobDirOverride = process.env.BETTERME_JOB_DATA_DIR?.trim();
  if (jobDirOverride) return resolve(jobDirOverride);
  const desktopData = process.env.BETTERME_DESKTOP_DATA?.trim();
  if (desktopData) return join(resolve(desktopData), "jobs");
  return resolveJobAtlasDataDirectory();
}

function readDiskCache(dataDir: string): Record<string, CacheEntry> {
  const existing = memoryCacheByDir.get(dataDir);
  if (existing) return existing;
  const file = join(dataDir, "office-reverse-lookup-cache.json");
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const loaded = parsed as Record<string, CacheEntry>;
        memoryCacheByDir.set(dataDir, loaded);
        return loaded;
      }
    }
  } catch {
    // Ignore unreadable cache files.
  }
  const empty: Record<string, CacheEntry> = {};
  memoryCacheByDir.set(dataDir, empty);
  return empty;
}

const deferredBatchFlushDirs = new Map<string, { depth: number; dirty: boolean }>();
const diskCacheWriteQueue = new Map<string, Promise<void>>();

function writeDiskCache(cache: Record<string, CacheEntry>, dataDir: string, force = false): void {
  const entries = Object.entries(cache);
  const trimmed = entries.length > MAX_CACHE_ENTRIES
    ? Object.fromEntries(entries.slice(entries.length - MAX_CACHE_ENTRIES))
    : cache;
  memoryCacheByDir.set(dataDir, trimmed);
  const batchState = deferredBatchFlushDirs.get(dataDir);
  if (!force && batchState && batchState.depth > 0) {
    batchState.dirty = true;
    return;
  }
  const file = join(dataDir, "office-reverse-lookup-cache.json");
  const payload = JSON.stringify(trimmed);
  const prev = diskCacheWriteQueue.get(file) ?? Promise.resolve();
  const next = prev
    .then(async () => {
      const tmpFile = `${file}.${process.pid}.${randomUUID()}.tmp`;
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      try {
        await writeFile(tmpFile, payload, { encoding: "utf8", mode: 0o600 });
        await rename(tmpFile, file);
      } catch (error) {
        await rm(tmpFile, { force: true }).catch(() => undefined);
        throw error;
      }
    })
    .catch(() => {
      // Cache persistence is best-effort.
    });
  diskCacheWriteQueue.set(file, next);
}

function cleanText(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim()
    : "";
}

function isValidCoord(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon)
    && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180
    && (Math.abs(lat) > 1e-6 || Math.abs(lon) > 1e-6);
}

function normalizeCityToken(raw?: string): string {
  const cleaned = cleanText(raw);
  if (!cleaned) return "";
  return cleaned.replace(/(?:市|特别行政区)$/u, "");
}

function cityMatches(candidateText: string, expectedCity?: string): boolean {
  const target = normalizeCityToken(expectedCity);
  if (!target) return true;
  const lowerCand = candidateText.toLowerCase();
  const aliases = CN_CITY_ALIASES[target] ?? [target, `${target}市`, target.toLowerCase()];
  return aliases.some((alias) => lowerCand.includes(alias.toLowerCase()));
}

function districtMatches(candidateText: string, expectedDistrict?: string): boolean {
  const dist = cleanText(expectedDistrict);
  if (!dist) return false;
  const short = dist.replace(/(?:新区|高新区|工业园区|区|县)$/u, "");
  return candidateText.includes(dist) || (short.length >= 2 && candidateText.includes(short));
}

/** Parse city / district / business area / country hints from raw job location text like "上海·浦东新区·张江". */
export function parseJobLocationHints(input: {
  locationRaw?: string;
  city?: string;
  district?: string;
  countryCode?: string;
}): {
  city?: string;
  district?: string;
  businessArea?: string;
  countryCode: string;
} {
  const raw = cleanText(input.locationRaw);
  let city = cleanText(input.city);
  let district = cleanText(input.district);
  let businessArea: string | undefined;

  const segments = raw
    .split(/[·•\-—/／,，|｜\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (!city) {
    for (const seg of segments) {
      const bare = seg.replace(/(?:市|特别行政区)$/u, "");
      if (MAJOR_CN_CITIES.includes(bare)) {
        city = MUNICIPALITIES.has(bare) ? `${bare}市` : `${bare}市`;
        break;
      }
      const cityMatch = seg.match(/^([\u4e00-\u9fa5]{2,5}市)/);
      if (cityMatch?.[1]) {
        city = cityMatch[1];
        break;
      }
    }
    if (!city && raw) {
      for (const known of MAJOR_CN_CITIES) {
        if (raw.includes(known)) {
          city = `${known}市`;
          break;
        }
      }
    }
  }

  if (!district) {
    for (const seg of segments) {
      const distMatch = seg.match(/([\u4e00-\u9fa5]{2,8}(?:新区|高新区|工业园区|开发区|保税区|经开区|区|县))/);
      if (distMatch?.[1] && normalizeCityToken(distMatch[1]) !== normalizeCityToken(city)) {
        district = distMatch[1];
        break;
      }
    }
  }

  for (const seg of segments) {
    if (
      seg.length >= 2
      && seg.length <= 12
      && normalizeCityToken(seg) !== normalizeCityToken(city)
      && seg !== district
      && !/(?:中国|省|市|远程|不限|异地)/.test(seg)
    ) {
      businessArea = seg;
      break;
    }
  }

  let countryCode = input.countryCode?.toUpperCase() || "";
  if (!countryCode) {
    if (city === "香港市" || raw.includes("香港") || /\bhong\s*kong\b/i.test(raw)) countryCode = "HK";
    else if (city === "澳门市" || raw.includes("澳门") || /\bmacau\b|\bmacao\b/i.test(raw)) countryCode = "MO";
    else if (city === "台北市" || raw.includes("台湾") || /\btaiwan\b|\btaipei\b/i.test(raw)) countryCode = "TW";
    else if (/[\u4e00-\u9fa5]/.test(`${raw}${city}${district}`) || /\bchina\b/i.test(raw)) countryCode = "CN";
  }

  const normalizedCity = city
    ? city.replace(/^香港市$/, "香港").replace(/^澳门市$/, "澳门").replace(/^台北市$/, "台北")
    : undefined;

  return {
    ...(normalizedCity ? { city: normalizedCity } : {}),
    ...(district ? { district } : {}),
    ...(businessArea ? { businessArea } : {}),
    countryCode,
  };
}

/** Produce clean full + brand-core search variants from a registered company name. */
export function normalizeCompanySearchNames(companyName: string): string[] {
  const raw = cleanText(companyName)
    .replace(/^【[^】]+】/, "")
    .replace(/\[[^\]]+\]/g, "")
    .trim();
  if (!raw) return [];
  const results: string[] = [raw];

  // Strip geographic prefix + legal suffix to uncover core brand name (e.g. "上海米哈游天命科技有限公司" -> "米哈游")
  let stripped = raw.replace(/[（(][^）)]{1,16}[）)]/g, "").trim();
  for (let i = 0; i < 3; i++) {
    const next = stripped.replace(LEGAL_SUFFIX_PATTERN, "").trim();
    if (next === stripped || next.length < 2) break;
    stripped = next;
  }
  const withoutCityPrefix = stripped.replace(
    /^(?:中国|上海|北京|深圳|广州|杭州|南京|苏州|成都|武汉|西安|重庆|天津|江苏|浙江|广东|福建|山东|四川|湖北|湖南|安徽)市?/u,
    "",
  ).trim();

  for (const candidate of [stripped, withoutCityPrefix]) {
    if (candidate.length >= 2 && !results.includes(candidate)) {
      results.push(candidate);
    }
  }
  return results.slice(0, 3);
}

export type ExtractedAddressCandidate = {
  streetAddress: string;
  district?: string;
  quote: string;
  labelled: boolean;
};

const LABELLED_ADDRESS_PATTERNS = [
  /(?:工作地址|上班地址|办公地址|办公地点|工作地点|实际办公地)\s*[：:]\s*([^\n\r。；;|｜]{5,140})/g,
];

const CN_STREET_PATTERN =
  /(?:([\u4e00-\u9fa5]{2,6}(?:市|新区|高新区|工业园区|区|县)))?([\u4e00-\u9fa5A-Za-z0-9]{2,14}(?:大道|路|街|巷|弄|道)\s*\d{1,5}(?:[-—至到]\d{1,5})?号(?:院|楼|栋|座|单元|室|层|[A-Za-z0-9\u4e00-\u9fa5（）()·-]{0,30})?)/g;

const CN_NAMED_BUILDING_PATTERN =
  /(?:([\u4e00-\u9fa5]{2,6}(?:市|新区|高新区|工业园区|区|县)))?([\u4e00-\u9fa5A-Za-z0-9]{2,16}(?:大厦|广场|中心|科技园|软件园|产业园|创新园|科创园|研发中心|总部大楼|总部基地|写字楼|国际中心|SOHO)(?:[A-Za-z0-9一二三四五六七八九十东西南北期]{1,6}(?:座|栋|号楼|楼|期|区))?)/g;

const EN_STREET_PATTERN =
  /\b(\d{1,5}\s+[A-Za-z0-9.'\- ]{3,45}\s+(?:St|Street|Rd|Road|Ave|Avenue|Blvd|Boulevard|Pkwy|Parkway|Dr|Drive|Ln|Lane|Way|Pl|Place|Plaza|Square|Tower|Center|Campus)\b[^,\n]{0,40})/gi;

function hasStreetOrBuildingSpecificity(text: string): boolean {
  if (/(?:大道|路|街|巷|弄|道)\s*\d{1,5}号/.test(text)) return true;
  if (/[\u4e00-\u9fa5A-Za-z0-9]{2,}(?:大厦|广场|中心|科技园|软件园|产业园|研发中心|总部大楼|写字楼|SOHO)(?:[A-Za-z0-9一二三四五六七八九十]{1,4}(?:座|栋|号楼|楼))/.test(text)) return true;
  if (/[\u4e00-\u9fa5A-Za-z0-9]{2,}(?:大厦|总部大楼|研发中心|科技园|软件园|产业园)/.test(text) && text.length >= 6) return true;
  if (/\b\d{1,5}\s+[A-Za-z]{2,}/.test(text)) return true;
  return false;
}

function sanitizeExtractedAddress(raw: string): string {
  return cleanText(raw)
    .replace(/^(?:地址|工作地址|上班地址|办公地址|办公地点|工作地点|公司地址)[：:\s]*/, "")
    .replace(/(?:查看地图|地图导航|点击查看|公交|地铁.*$|附近.*$|邮编[:：]?.*$)$/u, "")
    .replace(/[，,、；;：:\-—]+$/, "")
    .trim();
}

const CN_DISTRICT_EXTRACT_PATTERN =
  /((?:(?![省市区县])[\u4e00-\u9fa5]){2,4}(?:新区|高新区|工业园区|开发区|保税区|经开区|区|县)|高新区|工业园区)/;

/** Extract real explicit street/building addresses from job texts without fabricating hubs. */
export function extractExplicitOfficeAddresses(texts: readonly string[]): ExtractedAddressCandidate[] {
  const seen = new Set<string>();
  const rawResults: ExtractedAddressCandidate[] = [];

  const push = (streetRaw: string, quote: string, labelled: boolean, explicitDistrict?: string) => {
    const cleaned = sanitizeExtractedAddress(streetRaw);
    if (cleaned.length < 5 || cleaned.length > 160) return;
    if (
      REMOTE_ONLY_PATTERN.test(cleaned)
      || REMOTE_ONLY_PATTERN.test(quote)
      || NON_WORKPLACE_ADDRESS_PATTERN.test(cleaned)
      || NON_WORKPLACE_ADDRESS_PATTERN.test(quote)
    ) {
      return;
    }
    if (!hasStreetOrBuildingSpecificity(cleaned)) return;
    const key = cleaned.replace(/\s+/g, "").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const distMatch = explicitDistrict
      || cleaned.match(CN_DISTRICT_EXTRACT_PATTERN)?.[1];
    rawResults.push({
      streetAddress: cleaned,
      ...(distMatch ? { district: distMatch } : {}),
      quote: cleanText(quote).slice(0, 220),
      labelled,
    });
  };

  for (const text of texts) {
    const rawBody = text?.trim();
    if (!rawBody) continue;

    // Evaluate per sentence/line so remote-only or non-workplace disclaimers filter out
    // addresses mentioned in the same sentence without discarding valid sentences elsewhere in a JD.
    const clauses = rawBody
      .replace(/((?:面试|笔试|培训|公司|注册|总部|工作|办公|上班)(?:地点|地址)\s*[：:])\s*\n\s*/gu, "$1")
      .split(/[\r\n。！？!?；;|｜]+|[，,]\s*(?=(?:工作|办公|上班|面试|笔试|培训|总部|注册|公司)(?:地点|地址))/u)
      .map((part) => part.trim())
      .filter(Boolean);

    for (const body of clauses) {
      if (REMOTE_ONLY_PATTERN.test(body) || NON_WORKPLACE_ADDRESS_PATTERN.test(body)) {
        continue;
      }

      for (const pattern of LABELLED_ADDRESS_PATTERNS) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(body)) !== null) {
          if (match[1]) push(match[1], body, true);
        }
      }

      for (const pattern of [CN_STREET_PATTERN, CN_NAMED_BUILDING_PATTERN]) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(body)) !== null) {
          const prefix = match[1] ?? "";
          const core = match[2] ?? "";
          const combined = `${prefix}${core}`.trim();
          const contextStart = Math.max(0, match.index - 24);
          const contextEnd = Math.min(body.length, match.index + match[0].length + 24);
          const contextSlice = body.slice(contextStart, contextEnd);
          const prefixDistrict = prefix ? prefix.match(CN_DISTRICT_EXTRACT_PATTERN)?.[1] : undefined;
          push(combined, contextSlice, false, prefixDistrict);
        }
      }

      EN_STREET_PATTERN.lastIndex = 0;
      let enMatch: RegExpExecArray | null;
      while ((enMatch = EN_STREET_PATTERN.exec(body)) !== null) {
        if (enMatch[1]) push(enMatch[1], body, false);
      }
    }
  }

  rawResults.sort((a, b) => Number(b.labelled) - Number(a.labelled) || b.streetAddress.length - a.streetAddress.length);

  // Deduplicate overlapping substrings: keep the fuller/labelled address over partial regex hits.
  const deduped: ExtractedAddressCandidate[] = [];
  for (const item of rawResults) {
    const norm = item.streetAddress.replace(/\s+/g, "").toLowerCase();
    const isContained = deduped.some((existing) => {
      const existingNorm = existing.streetAddress.replace(/\s+/g, "").toLowerCase();
      return existingNorm === norm || existingNorm.includes(norm);
    });
    if (!isContained) {
      deduped.push(item);
    }
  }

  return deduped.slice(0, 6);
}

/** Extract visible work-address disclosures & JSON-LD jobLocation from a public detail HTML page. */
export function extractDetailPageOfficeAddresses(html: string): ExtractedAddressCandidate[] {
  const $ = load(html);
  const collectedTexts: string[] = [];

  // 1. JSON-LD JobPosting.jobLocation
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== "object") continue;
        const jobLoc = (node as Record<string, unknown>).jobLocation;
        const locs = Array.isArray(jobLoc) ? jobLoc : jobLoc ? [jobLoc] : [];
        for (const loc of locs) {
          if (!loc || typeof loc !== "object") continue;
          const addr = (loc as Record<string, unknown>).address;
          if (addr && typeof addr === "object") {
            const a = addr as Record<string, unknown>;
            const parts = [a.addressRegion, a.addressLocality, a.streetAddress]
              .map((v) => cleanText(v))
              .filter(Boolean);
            if (cleanText(a.streetAddress)) {
              collectedTexts.push(`工作地址：${parts.join("")}`);
            }
          }
        }
      }
    } catch {
      // Ignore invalid JSON-LD blocks.
    }
  });

  // Remove unrelated recommendation/navigation chrome before reading visible DOM.
  $("script,style,noscript,nav,footer,aside,.recommend,.recommendations,.job-recommend,.job-recommend-list,.related-jobs").remove();

  // 2. Platform-specific work-address containers (BOSS / 51job / Liepin / Zhaopin / generic)
  const platformSelectors = [
    ".location-address",
    ".job-address",
    ".detail-text.address",
    ".job-address__content-text",
    ".job-address__content",
    ".bmsg.inbox .fp",
    ".tBorderTop_box .fp",
    "[data-nick='job-detail-address']",
    ".job-location-address",
    ".work-address",
  ];
  for (const selector of platformSelectors) {
    $(selector).each((_, el) => {
      const text = cleanText($(el).text());
      if (text && text.length <= 180) {
        collectedTexts.push(text.includes("地址") ? text : `工作地址：${text}`);
      }
    });
  }

  // 3. Labelled <dt>/<dd> pairs (Liepin / standard semantic layouts)
  $("dt").each((_, el) => {
    const label = cleanText($(el).text());
    if (/^(?:工作地址|上班地址|办公地址|工作地点)$/.test(label)) {
      const ddText = cleanText($(el).next("dd").text());
      if (ddText) collectedTexts.push(`${label}：${ddText}`);
    }
  });

  // 4. Main job description text fallback
  const bodyText = cleanText($(".job-sec-text, .job-intro-content, .job_msg, .describtion__detail-content, main, article").text());
  if (bodyText) collectedTexts.push(bodyText.slice(0, 6000));

  return extractExplicitOfficeAddresses(collectedTexts);
}

function buildTimedSignal(external?: AbortSignal, timeoutMs = 4500): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return external ? AbortSignal.any([external, timeout]) : timeout;
}

async function fetchJsonSafe(
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs = 4500,
): Promise<{ ok: boolean; status: number; data?: unknown; retryAfterMs?: number }> {
  try {
    const res = await fetcher(url, {
      headers,
      redirect: "follow",
      signal: buildTimedSignal(signal, timeoutMs),
    });
    if (!res.ok) {
      const retry = res.headers.get("retry-after")?.trim();
      const retryAfterMs = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? "") - Date.now();
      return { ok: false, status: res.status, ...(Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? { retryAfterMs } : {}) };
    }
    const text = await res.text();
    if (text.length > 512 * 1024) return { ok: false, status: 413 };
    return { ok: true, status: res.status, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 0 };
  }
}

function providerFailure(host: string, status: number) {
  const reason = status === 429 ? "服务限流（HTTP 429），请稍后重试" : status ? "返回 HTTP " + status : "请求超时、网络异常或响应无效";
  return host + " " + reason + "。";
}

type MapRead = ReturnType<typeof fetchJsonSafe>;
type ProviderLane = { serial: Promise<void>; nextAt: number; blockedUntil: number };
const defaultScope = {};
const lanes = new WeakMap<object, Map<string, ProviderLane>>();
/** Serialize per provider across single and batch calls, including new fetch wrappers. */
async function scheduleMapRead(host: string, read: () => MapRead, scope: object, signal?: AbortSignal): MapRead {
  const providers = lanes.get(scope) ?? new Map<string, ProviderLane>();
  lanes.set(scope, providers);
  const lane = providers.get(host) ?? { serial: Promise.resolve(), nextAt: 0, blockedUntil: 0 };
  providers.set(host, lane);
  const gap = host === "nominatim.openstreetmap.org" ? 1100 : host === "photon.komoot.io" ? 250 : 100;
  const pending = lane.serial.then(async () => {
    signal?.throwIfAborted();
    if (lane.blockedUntil > Date.now()) return { ok: false, status: 429 };
    const wait = lane.nextAt - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    signal?.throwIfAborted();
    lane.nextAt = Date.now() + gap;
    const result = await read();
    if (result.status === 429) lane.blockedUntil = Date.now() + (result.retryAfterMs ?? 60_000);
    return result;
  });
  lane.serial = pending.then(() => {}, () => {});
  return pending;
}

type MapRequest = (url: string, signal?: AbortSignal, timeoutMs?: number) => ReturnType<typeof fetchJsonSafe>;

/** Query AMap Web Service (POI search or geocode) and convert GCJ-02 -> WGS-84. */
async function queryAmapReverseCandidates(
  requestMap: MapRequest,
  apiKey: string,
  params: {
    mode: "geocode" | "poi";
    query: string;
    city?: string;
    district?: string;
    companyName: string;
    tier: ReverseOfficeLookupTier;
    tierLabel: string;
    extractedQuote?: string;
  },
  signal?: AbortSignal,
): Promise<{ candidates: ReverseOfficeCandidate[]; warning?: string }> {
  const cityToken = normalizeCityToken(params.city);
  if (params.mode === "geocode") {
    const url = new URL("https://restapi.amap.com/v3/geocode/geo");
    url.searchParams.set("key", apiKey);
    url.searchParams.set("address", params.query);
    if (cityToken) url.searchParams.set("city", cityToken);
    url.searchParams.set("output", "JSON");

    const resp = await requestMap(url.toString(), signal);
    if (!resp.ok || !resp.data || typeof resp.data !== "object") return { candidates: [] };
    const payload = resp.data as { status?: string; infocode?: string; info?: string; geocodes?: Array<Record<string, unknown>> };
    if (payload.status !== "1") {
      if (payload.infocode === "10001" || payload.infocode === "10009") {
        return { candidates: [], warning: `高德 API Key 校验失败（${payload.infocode}），尝试使用其他可用来源。` };
      }
      if (payload.infocode === "10003" || payload.infocode === "10004") {
        return { candidates: [], warning: `高德查询配额已达上限（${payload.infocode}），尝试使用其他可用来源。` };
      }
      return { candidates: [] };
    }

    const acceptedLevels = new Set(["门牌号", "兴趣点", "楼宇", "住宅区", "大厦", "热点商圈"]);
    const out: ReverseOfficeCandidate[] = [];
    for (const item of (payload.geocodes ?? []).slice(0, 4)) {
      const level = cleanText(item.level);
      if (!acceptedLevels.has(level)) continue;
      const locStr = cleanText(item.location);
      const [lngRaw, latRaw] = locStr.split(",").map(Number);
      if (lngRaw === undefined || latRaw === undefined || !isValidCoord(latRaw, lngRaw)) continue;
      const formatted = cleanText(item.formatted_address);
      if (!formatted || !cityMatches(formatted, params.city)) continue;

      const wgs = gcj02ToWgs84(lngRaw, latRaw);
      const street = cleanText(item.street);
      const num = cleanText(item.number);
      const streetAddress = [street, num].filter(Boolean).join("") || params.query;
      const dist = cleanText(item.district);
      const city = cleanText(item.city) || cleanText(item.province);
      const reasons = ["高德地理编码精确匹配"];
      if (dist && districtMatches(formatted, params.district)) reasons.push(`匹配${dist}`);
      if (level === "门牌号" || level === "楼宇" || level === "大厦") reasons.push(`精度：${level}`);

      out.push({
        id: `amap-geo:${wgs.longitude.toFixed(6)},${wgs.latitude.toFixed(6)}`,
        tier: params.tier,
        providerId: "amap-geocode",
        tierLabel: params.tierLabel,
        confidence: level === "热点商圈" ? "medium" : "high",
        score: level === "门牌号" || level === "楼宇" ? 95 : 86,
        matchReasons: reasons,
        countryCode: formatted.includes("香港") ? "HK" : formatted.includes("澳门") ? "MO" : "CN",
        ...(cleanText(item.province) ? { region: cleanText(item.province) } : {}),
        ...(city ? { city } : {}),
        ...(dist ? { district: dist } : {}),
        formattedAddress: formatted,
        streetAddress,
        coordinates: {
          latitude: Number(wgs.latitude.toFixed(6)),
          longitude: Number(wgs.longitude.toFixed(6)),
          coordinateSystem: "WGS84",
        },
        coordinateMeaning: level === "楼宇" || level === "大厦" ? "building" : "site",
        evidenceUrl: `https://uri.amap.com/marker?position=${lngRaw.toFixed(6)},${latRaw.toFixed(6)}&name=${encodeURIComponent(formatted)}`,
        attribution: "高德开放平台 (AMap · GCJ-02 已转换为 WGS-84)",
        ...(params.extractedQuote ? { extractedQuote: params.extractedQuote } : {}),
        verification: "unverified",
      });
    }
    return { candidates: out };
  }

  // POI search mode (/v3/place/text)
  const url = new URL("https://restapi.amap.com/v3/place/text");
  url.searchParams.set("key", apiKey);
  url.searchParams.set("keywords", params.query);
  if (cityToken) {
    url.searchParams.set("city", cityToken);
    url.searchParams.set("citylimit", "true");
  }
  url.searchParams.set("offset", "5");
  url.searchParams.set("page", "1");
  url.searchParams.set("output", "JSON");

  const resp = await requestMap(url.toString(), signal);
  if (!resp.ok || !resp.data || typeof resp.data !== "object") return { candidates: [] };
  const payload = resp.data as { status?: string; infocode?: string; pois?: Array<Record<string, unknown>> };
  if (payload.status !== "1") {
    if (payload.infocode === "10001" || payload.infocode === "10009") {
      return { candidates: [], warning: `高德 API Key 校验失败（${payload.infocode}），尝试使用其他可用来源。` };
    }
    return { candidates: [] };
  }

  const brandNames = normalizeCompanySearchNames(params.companyName).map((n) => n.toLowerCase());
  const out: ReverseOfficeCandidate[] = [];
  for (const poi of (payload.pois ?? []).slice(0, 5)) {
    const name = cleanText(poi.name);
    const addr = cleanText(poi.address);
    const locStr = cleanText(poi.location);
    const [lngRaw, latRaw] = locStr.split(",").map(Number);
    if (!name || lngRaw === undefined || latRaw === undefined || !isValidCoord(latRaw, lngRaw)) continue;
    const pname = cleanText(poi.pname);
    const cityname = cleanText(poi.cityname);
    const adname = cleanText(poi.adname);
    const fullRegion = `${pname}${cityname}${adname}`;
    if (!cityMatches(fullRegion, params.city)) continue;

    const wgs = gcj02ToWgs84(lngRaw, latRaw);
    const lowerName = name.toLowerCase();
    const companyHit = brandNames.some((b) => b.length >= 2 && lowerName.includes(b));
    const districtHit = Boolean(params.district && districtMatches(`${adname}${addr}${name}`, params.district));
    const streetAddress = addr || name;
    const formatted = `${cityname || pname}${adname}${addr ? `${addr} ` : ""}${name}`.trim();
    const score = (companyHit ? 65 : 42) + (districtHit ? 20 : 0) + (addr ? 12 : 4);
    const reasons = ["高德 POI 地图实景匹配"];
    if (companyHit) reasons.push("POI 名称命中目标企业");
    if (districtHit) reasons.push(`匹配目标区县（${adname || params.district}）`);
    if (addr) reasons.push("具备具体街道地址");

    out.push({
      id: `amap-poi:${cleanText(poi.id) || `${wgs.longitude.toFixed(6)},${wgs.latitude.toFixed(6)}`}`,
      tier: params.tier,
      providerId: "amap-poi",
      tierLabel: params.tierLabel,
      confidence: score >= 82 ? "high" : score >= 62 ? "medium" : "low",
      score,
      matchReasons: reasons,
      poiName: name,
      countryCode: fullRegion.includes("香港") ? "HK" : fullRegion.includes("澳门") ? "MO" : "CN",
      ...(pname ? { region: pname } : {}),
      ...(cityname ? { city: cityname } : {}),
      ...(adname ? { district: adname } : {}),
      formattedAddress: formatted,
      streetAddress,
      coordinates: {
        latitude: Number(wgs.latitude.toFixed(6)),
        longitude: Number(wgs.longitude.toFixed(6)),
        coordinateSystem: "WGS84",
      },
      coordinateMeaning: /(?:大厦|大楼|座|号楼|写字楼|中心)/.test(name) ? "building" : "site",
      evidenceUrl: cleanText(poi.id)
        ? `https://ditu.amap.com/place/${encodeURIComponent(cleanText(poi.id))}`
        : `https://uri.amap.com/marker?position=${lngRaw.toFixed(6)},${latRaw.toFixed(6)}&name=${encodeURIComponent(name)}`,
      attribution: "高德开放平台 POI (AMap · GCJ-02 已转换为 WGS-84)",
      ...(params.extractedQuote ? { extractedQuote: params.extractedQuote } : {}),
      verification: "unverified",
    });
  }
  return { candidates: out };
}

/** Query OpenStreetMap Nominatim for real buildings, offices, campuses, or street addresses (rejects bare city/district centroids). */
async function queryNominatimReverseCandidates(
  requestMap: MapRequest,
  params: {
    query: string;
    city?: string;
    district?: string;
    countryCode?: string;
    companyName: string;
    tier: ReverseOfficeLookupTier;
    tierLabel: string;
    requireCompanyOrAddress: boolean;
    extractedQuote?: string;
  },
  signal?: AbortSignal,
): Promise<ReverseOfficeCandidate[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("namedetails", "1");
  url.searchParams.set("limit", "5");
  url.searchParams.set("accept-language", "zh-CN,en");
  url.searchParams.set("q", params.query);
  if (params.countryCode && /^[A-Z]{2}$/.test(params.countryCode)) {
    url.searchParams.set("countrycodes", params.countryCode.toLowerCase());
  }

  const resp = await requestMap(url.toString(), signal, 5000);
  if (!resp.ok || !Array.isArray(resp.data)) return [];

  const brandNames = normalizeCompanySearchNames(params.companyName).map((n) => n.toLowerCase());
  const out: ReverseOfficeCandidate[] = [];

  for (const raw of resp.data.slice(0, 5)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const lat = Number(item.lat);
    const lon = Number(item.lon);
    if (!isValidCoord(lat, lon)) continue;

    const category = cleanText(item.category).toLowerCase();
    const type = cleanText(item.type).toLowerCase();
    const placeRank = typeof item.place_rank === "number" ? item.place_rank : 0;
    // Strictly reject country/state/city/district/town administrative centroids, plus retail/transit noise for company POI searches.
    if (category === "boundary" || EXCLUDED_OSM_BOUNDARY_TYPES.has(type)) continue;
    if (category === "place" && placeRank < 28) continue;
    if (params.tier === "map-poi" && (EXCLUDED_MAP_POI_OSM_KEYS.has(category) || (category === "amenity" && EXCLUDED_MAP_POI_AMENITY_VALUES.has(type)))) {
      continue;
    }

    const addr = item.address && typeof item.address === "object" ? item.address as Record<string, unknown> : {};
    const name = cleanText(item.name);
    const displayName = cleanText(item.display_name);
    const road = cleanText(addr.road) || cleanText(addr.pedestrian);
    const houseNumber = cleanText(addr.house_number);
    const district = cleanText(addr.city_district) || cleanText(addr.district) || cleanText(addr.county) || cleanText(addr.suburb);
    const state = cleanText(addr.state) || cleanText(addr.province);
    const city = cleanText(addr.city) || cleanText(addr.town) || cleanText(addr.municipality) || (MUNICIPALITIES.has(normalizeCityToken(state)) ? state : "");
    const cc = cleanText(addr.country_code).toUpperCase() || params.countryCode || "CN";

    const geoContext = `${state} ${city} ${district} ${displayName}`;
    if (!cityMatches(geoContext, params.city)) continue;

    const isOfficeOrBuilding = ["building", "office", "amenity", "commercial", "industrial", "shop", "tourism", "leisure", "landuse"].includes(category)
      || ["office", "commercial", "company", "industrial", "yes", "apartments", "university", "research_institute"].includes(type);
    const hasStreetNum = Boolean(road && houseNumber);
    const hasNamedPoiOnRoad = Boolean(name && (road || isOfficeOrBuilding));
    if (!hasStreetNum && !hasNamedPoiOnRoad && !(isOfficeOrBuilding && name)) continue;

    const lowerNameAndDisplay = `${name} ${displayName}`.toLowerCase();
    const companyHit = brandNames.some((b) => b.length >= 2 && lowerNameAndDisplay.includes(b));
    if (params.requireCompanyOrAddress && !companyHit && !hasStreetNum && params.tier === "map-poi") {
      continue;
    }

    const osmType = cleanText(item.osm_type);
    const osmId = item.osm_id;
    const evidenceUrl = ["node", "way", "relation"].includes(osmType) && (typeof osmId === "number" || typeof osmId === "string")
      ? `https://www.openstreetmap.org/${osmType}/${osmId}`
      : `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lon.toFixed(6)}#map=17/${lat.toFixed(6)}/${lon.toFixed(6)}`;

    const streetAddress = [road, houseNumber, name && (!road || !road.includes(name)) ? name : ""]
      .filter(Boolean)
      .join(" ")
      .trim() || name || displayName.slice(0, 100);
    const formattedParts = [city || state, district !== city ? district : "", streetAddress].filter(Boolean);
    const formattedAddress = formattedParts.join(" · ") || displayName;

    const districtHit = Boolean(params.district && districtMatches(geoContext, params.district));
    const score =
      (params.tier === "posting-detail" || params.tier === "jd-text" ? 72 : 50)
      + (companyHit ? 22 : 0)
      + (districtHit ? 12 : 0)
      + (hasStreetNum ? 14 : isOfficeOrBuilding ? 8 : 4);

    const reasons = ["OpenStreetMap 公开地图实景坐标"];
    if (companyHit) reasons.push("地点名称命中目标企业");
    if (districtHit) reasons.push(`匹配目标区县（${district || params.district}）`);
    if (hasStreetNum) reasons.push("具备街道门牌号");
    else if (isOfficeOrBuilding) reasons.push("建筑/办公园区实体");

    out.push({
      id: `nominatim:${osmType || "pt"}-${String(osmId ?? `${lon.toFixed(5)},${lat.toFixed(5)}`)}`,
      tier: params.tier,
      providerId: params.tier === "web-office-search" ? "web-search+geocoder" : "nominatim",
      tierLabel: params.tierLabel,
      confidence: score >= 82 ? "high" : score >= 62 ? "medium" : "low",
      score: Math.min(98, score),
      matchReasons: reasons,
      ...(name ? { poiName: name } : {}),
      countryCode: /^[A-Z]{2}$/.test(cc) ? cc : "CN",
      ...(state ? { region: state } : {}),
      ...(city ? { city } : {}),
      ...(district ? { district } : {}),
      formattedAddress,
      streetAddress,
      ...(cleanText(addr.postcode) ? { postalCode: cleanText(addr.postcode) } : {}),
      coordinates: {
        latitude: Number(lat.toFixed(6)),
        longitude: Number(lon.toFixed(6)),
        coordinateSystem: "WGS84",
      },
      coordinateMeaning: category === "building" || category === "office" || type === "office" ? "building" : "site",
      evidenceUrl,
      attribution: "OpenStreetMap / Nominatim (ODbL · WGS-84)",
      ...(params.extractedQuote ? { extractedQuote: params.extractedQuote } : {}),
      verification: "unverified",
    });
  }

  return out;
}

/** Query Komoot Photon (OSM-backed) with strong Chinese tokenization while rejecting bare admin centroids. */
async function queryPhotonReverseCandidates(
  requestMap: MapRequest,
  params: {
    query: string;
    city?: string;
    district?: string;
    countryCode?: string;
    companyName: string;
    tier: ReverseOfficeLookupTier;
    tierLabel: string;
    requireCompanyOrAddress: boolean;
    extractedQuote?: string;
  },
  signal?: AbortSignal,
): Promise<ReverseOfficeCandidate[]> {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(params.query)}&limit=6`;
  const resp = await requestMap(url, signal, 4500);
  if (!resp.ok || !resp.data || typeof resp.data !== "object") return [];
  const features = (resp.data as { features?: unknown[] }).features;
  if (!Array.isArray(features)) return [];

  const brandNames = normalizeCompanySearchNames(params.companyName).map((n) => n.toLowerCase());
  const out: ReverseOfficeCandidate[] = [];

  for (const feature of features.slice(0, 6)) {
    if (!feature || typeof feature !== "object") continue;
    const f = feature as { geometry?: { coordinates?: unknown[] }; properties?: Record<string, unknown> };
    const coords = f.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!isValidCoord(lat, lon)) continue;

    const props = f.properties ?? {};
    const type = cleanText(props.type).toLowerCase();
    const osmKey = cleanText(props.osm_key).toLowerCase();
    const osmValue = cleanText(props.osm_value).toLowerCase();
    if (EXCLUDED_OSM_BOUNDARY_TYPES.has(type) || EXCLUDED_OSM_BOUNDARY_TYPES.has(osmValue) || osmKey === "boundary") {
      continue;
    }
    if (params.tier === "map-poi" && (EXCLUDED_MAP_POI_OSM_KEYS.has(osmKey) || (osmKey === "amenity" && EXCLUDED_MAP_POI_AMENITY_VALUES.has(osmValue)))) {
      continue;
    }

    const name = cleanText(props.name);
    const street = cleanText(props.street);
    const houseNumber = cleanText(props.housenumber);
    const district = cleanText(props.district) || cleanText(props.locality);
    const city = cleanText(props.city);
    const state = cleanText(props.state);
    const cc = cleanText(props.countrycode).toUpperCase() || params.countryCode || "CN";

    const geoContext = `${state} ${city} ${district} ${street} ${name}`;
    if (!cityMatches(geoContext, params.city)) continue;

    const isBuildingOrPoi = ["building", "office", "amenity", "commercial", "industrial", "shop", "landuse"].includes(osmKey)
      || type === "house";
    const hasStreetNum = Boolean(street && houseNumber);
    if (!isBuildingOrPoi && !hasStreetNum && !(type === "street" && name && params.tier !== "map-poi")) continue;

    const lowerText = `${name} ${street}`.toLowerCase();
    const companyHit = brandNames.some((b) => b.length >= 2 && lowerText.includes(b));
    if (params.requireCompanyOrAddress && !companyHit && !hasStreetNum && params.tier === "map-poi") {
      continue;
    }

    const osmTypeCode = cleanText(props.osm_type).toUpperCase();
    const osmType = osmTypeCode === "N" ? "node" : osmTypeCode === "W" ? "way" : osmTypeCode === "R" ? "relation" : "";
    const osmId = props.osm_id;
    const evidenceUrl = osmType && (typeof osmId === "number" || typeof osmId === "string")
      ? `https://www.openstreetmap.org/${osmType}/${osmId}`
      : `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lon.toFixed(6)}#map=17/${lat.toFixed(6)}/${lon.toFixed(6)}`;

    const streetAddress = [street, houseNumber, name && (!street || !street.includes(name)) ? name : ""]
      .filter(Boolean)
      .join(" ")
      .trim() || name;
    if (!streetAddress) continue;

    const resolvedCity = MUNICIPALITIES.has(normalizeCityToken(state)) ? state : city || state;
    const formattedAddress = [resolvedCity, district && district !== resolvedCity ? district : "", streetAddress]
      .filter(Boolean)
      .join(" · ");

    const districtHit = Boolean(params.district && districtMatches(geoContext, params.district));
    const score =
      (params.tier === "posting-detail" || params.tier === "jd-text" ? 70 : 48)
      + (companyHit ? 22 : 0)
      + (districtHit ? 12 : 0)
      + (hasStreetNum ? 14 : isBuildingOrPoi ? 8 : 3);

    const reasons = ["Photon / OpenStreetMap 地图匹配"];
    if (companyHit) reasons.push("POI 名称命中目标企业");
    if (districtHit) reasons.push(`匹配目标区县（${district || params.district}）`);
    if (hasStreetNum) reasons.push("具备街道门牌号");

    out.push({
      id: `photon:${osmType || "pt"}-${String(osmId ?? `${lon.toFixed(5)},${lat.toFixed(5)}`)}`,
      tier: params.tier,
      providerId: params.tier === "web-office-search" ? "web-search+geocoder" : "photon",
      tierLabel: params.tierLabel,
      confidence: score >= 80 ? "high" : score >= 60 ? "medium" : "low",
      score: Math.min(96, score),
      matchReasons: reasons,
      ...(name ? { poiName: name } : {}),
      countryCode: /^[A-Z]{2}$/.test(cc) ? cc : "CN",
      ...(state ? { region: state } : {}),
      ...(resolvedCity ? { city: resolvedCity } : {}),
      ...(district ? { district } : {}),
      formattedAddress,
      streetAddress,
      ...(cleanText(props.postcode) ? { postalCode: cleanText(props.postcode) } : {}),
      coordinates: {
        latitude: Number(lat.toFixed(6)),
        longitude: Number(lon.toFixed(6)),
        coordinateSystem: "WGS84",
      },
      coordinateMeaning: osmKey === "building" || osmKey === "office" || type === "house" ? "building" : "site",
      evidenceUrl,
      attribution: "Komoot Photon / OpenStreetMap (ODbL · WGS-84)",
      ...(params.extractedQuote ? { extractedQuote: params.extractedQuote } : {}),
      verification: "unverified",
    });
  }

  return out;
}

type WebOfficeSnippetHit = {
  title: string;
  url: string;
  snippet: string;
  addresses: ExtractedAddressCandidate[];
};

/** Search public Chinese web results for real disclosed office street addresses with verifiable URLs. */
async function searchPublicWebOfficeAddresses(
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  companyName: string,
  city: string | undefined,
  district: string | undefined,
  onError: (message: string) => void,
  signal?: AbortSignal,
): Promise<WebOfficeSnippetHit[]> {
  const brand = normalizeCompanySearchNames(companyName)[0] ?? companyName;
  const cityToken = normalizeCityToken(city);
  const query = `"${brand}" ${cityToken} ${district ?? ""} 办公地址 OR 上班地址 OR 公司地址`.replace(/\s+/g, " ").trim();
  const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&ensearch=0`;

  try {
    const res = await fetcher(url, {
      headers: WEB_HEADERS,
      redirect: "follow",
      signal: buildTimedSignal(signal, 4800),
    });
    if (!res.ok) { onError(providerFailure("公开搜索", res.status)); return []; }
    const html = await res.text();
    if (!html || html.length > 1024 * 1024) return [];

    const $ = load(html);
    const brandTokens = normalizeCompanySearchNames(companyName).map((n) => n.toLowerCase());
    const hits: WebOfficeSnippetHit[] = [];

    $("li.b_algo").slice(0, 8).each((_, el) => {
      const link = $(el).find("h2 a").first();
      const href = cleanText(link.attr("href"));
      const title = cleanText(link.text());
      const snippet = cleanText($(el).find(".b_caption p, .b_snippet, p").text());
      if (!href || !/^https?:\/\//i.test(href)) return;
      const combined = `${title} ${snippet}`;
      const lower = combined.toLowerCase();
      if (!brandTokens.some((b) => b.length >= 2 && lower.includes(b))) return;
      if (cityToken && !cityMatches(combined, city)) return;

      const addresses = extractExplicitOfficeAddresses([combined]);
      if (addresses.length > 0) {
        hits.push({ title, url: href, snippet: snippet.slice(0, 260), addresses });
      }
    });

    return hits.slice(0, 4);
  } catch {
    onError(providerFailure("公开搜索", 0));
    return [];
  }
}

function deduplicateAndRankCandidates(candidates: readonly ReverseOfficeCandidate[]): ReverseOfficeCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const deduped: ReverseOfficeCandidate[] = [];

  for (const candidate of sorted) {
    const duplicate = deduped.some((existing) => {
      const sameCoord =
        Math.abs(existing.coordinates.latitude - candidate.coordinates.latitude) < 0.00045
        && Math.abs(existing.coordinates.longitude - candidate.coordinates.longitude) < 0.00045;
      const sameAddr =
        existing.streetAddress.replace(/\s+/g, "").toLowerCase()
        === candidate.streetAddress.replace(/\s+/g, "").toLowerCase();
      return sameCoord || sameAddr;
    });
    if (!duplicate) deduped.push(candidate);
    if (deduped.length >= 6) break;
  }

  return deduped;
}

/**
 * Multi-tier truthful reverse office-address lookup for a collected job:
 * Tier 1: Posting detail / JD text explicit street & building extraction + real geocoding
 * Tier 2: Real map POI lookup (AMap POI when keyed + OSM Nominatim + Komoot Photon)
 * Tier 3: Public web office-address extraction + real geocoding (retains actual source URL)
 * Tier 4: Cross-job same-company office suggestions from the local index
 */
export async function reverseLookupJobOffice(
  rawInput: unknown,
  deps: ReverseOfficeLookupDeps = {},
): Promise<ReverseOfficeLookupResult> {
  const startedAt = (deps.now ?? Date.now)();
  const input = ReverseOfficeLookupJobInputSchema.parse(rawInput);
  const now = deps.now ?? Date.now;
  const networkOp = deps.fetch ? undefined : await getNetworkOperation();
  const fetcher = deps.fetch ?? networkOp!.fetch;
  const mapErrors = new Set<string>();
  const requestMap: MapRequest = async (url, signal, timeoutMs) => {
    const requests = deps.mapRequests;
    const shared = requests?.get(url);
    const host = new URL(url).hostname;
    const response = shared ?? scheduleMapRead(host, () => fetchJsonSafe(fetcher, url, REQUEST_HEADERS, signal, timeoutMs),
      deps.schedulerScope ?? deps.fetch ?? defaultScope, signal);
    if (!shared && requests && requests.size < 64) requests.set(url, response);
    const result = await response;
    if (!result.ok) mapErrors.add(providerFailure(host, result.status));
    return result;
  };
  const dataDir = resolveReverseLookupDataDir(deps.dataDirectory);
  const amapKey = resolveAmapApiKey(deps.amapKey, dataDir);

  const hints = parseJobLocationHints({
    locationRaw: input.locationRaw,
    city: input.city,
    district: input.district,
    countryCode: input.countryCode,
  });

  // Remote-only check: never force an office location onto an explicit remote-only posting.
  if (
    !input.streetAddress
    && REMOTE_ONLY_PATTERN.test(input.locationRaw)
    && !hasStreetOrBuildingSpecificity(input.locationRaw)
  ) {
    return {
      jobId: input.jobId, ...(input.locationId ? { locationId: input.locationId } : {}),
      companyName: input.companyName,
      resolvedCity: hints.city,
      resolvedDistrict: hints.district,
      resolvedCountryCode: hints.countryCode,
      status: "remote-only",
      candidates: [],
      addressLeads: [],
      steps: [{ stage: "jd-text", status: "skipped", detail: "岗位原文标明为远程/无需到岗，不反查固定办公楼。" }],
      warnings: [],
      providersUsed: [],
      cached: false,
      elapsedMs: now() - startedAt,
    };
  }

  const steps: ReverseOfficeLookupStep[] = [];
  const warnings: string[] = [];
  const providersUsed = new Set<string>();
  const allCandidates: ReverseOfficeCandidate[] = [];
  const addressLeads: ReverseOfficeAddressLead[] = [];
  let amapBlocked = false;
  if (amapKey) {
    const cachedBlockWarning = getBlockedAmapWarning(amapKey, now());
    if (cachedBlockWarning) {
      amapBlocked = true;
      warnings.push(cachedBlockWarning);
    }
  }

  const anonymousCompany = isAnonymousCompanyPlaceholder(input.companyName);

  // Tier 4 (instant local check): Other jobs can suggest a site but cannot verify this job’s office.
  if (!anonymousCompany && input.knownCompanyOffices?.length) {
    let matchedKnown = 0;
    for (const office of input.knownCompanyOffices) {
      if (office.jobId === input.jobId || (hints.countryCode && office.countryCode !== hints.countryCode)) continue;
      if (office.district && hints.district && !districtMatches(office.district, hints.district)) continue;
      if (hints.city && !cityMatches(`${office.city ?? ""} ${office.formattedAddress}`, hints.city)) continue;
      const districtHit = Boolean(hints.district && districtMatches(`${office.district ?? ""} ${office.formattedAddress}`, hints.district));
      matchedKnown++;
      allCandidates.push({
        id: `same-company:${office.jobId}:${office.longitude.toFixed(5)},${office.latitude.toFixed(5)}`,
        tier: "same-company-index",
        providerId: "same-company-index",
        tierLabel: "同企业办公地址参考",
        confidence: districtHit ? "medium" : "low",
        score: districtHit ? 59 : 45,
        matchReasons: [
          "来自其他岗位，需另行核对本岗位的实际办公地点",
          ...(districtHit ? [`区县一致（${office.district ?? hints.district}）`] : ["请核对是否为同一办公区"]),
        ],
        countryCode: office.countryCode,
        ...(office.city ? { city: office.city } : hints.city ? { city: hints.city } : {}),
        ...(office.district ? { district: office.district } : {}),
        formattedAddress: office.formattedAddress,
        streetAddress: office.streetAddress,
        coordinates: {
          latitude: office.latitude,
          longitude: office.longitude,
          coordinateSystem: "WGS84",
        },
        coordinateMeaning: office.coordinateMeaning,
        evidenceUrl: office.evidenceUrl,
        attribution: "本机岗位索引",
        verification: "unverified",
      });
    }
    if (matchedKnown > 0) {
      providersUsed.add("same-company-index");
      steps.push({ stage: "same-company", status: "hit", detail: `本机索引命中 ${matchedKnown} 处同企业办公地址参考。` });
    }
  }

  // Bind cached leads and quotes to the complete, normalized evidence and lookup permissions.
  // Hash the key so raw JD text and other jobs’ address lists do not become disk cache keys.
  const cacheKey = "v3:" + createHash("sha256").update(JSON.stringify({
    ...input, forceRefresh: undefined, bulk: !!deps.bulk, provider: amapKey ? amapKeyFingerprint(amapKey) : null,
  })).digest("hex");

  if (!deps.disableCache && !input.forceRefresh) {
    const cache = readDiskCache(dataDir);
    const cached = cache[cacheKey];
    if (cached && now() - cached.updatedAt < CACHE_TTL_MS && (cached.candidates.length > 0 || cached.addressLeads.length > 0)) {
      const merged = deduplicateAndRankCandidates([...allCandidates, ...cached.candidates]);
      return {
        jobId: input.jobId, ...(input.locationId ? { locationId: input.locationId } : {}),
        companyName: input.companyName,
        resolvedCity: cached.resolvedCity ?? hints.city,
        resolvedDistrict: cached.resolvedDistrict ?? hints.district,
        resolvedCountryCode: cached.resolvedCountryCode || hints.countryCode,
        status: merged.length > 0 ? "resolved" : cached.addressLeads.length > 0 ? "address-lead-only" : "not-found",
        candidates: merged,
        addressLeads: cached.addressLeads,
        steps: [...steps, { stage: "map-poi", status: "hit", detail: "使用本岗位相同依据的本机缓存（24 小时内）。" }],
        warnings: cached.warnings,
        providersUsed: [...new Set([...providersUsed, ...cached.providersUsed])],
        cached: true,
        elapsedMs: now() - startedAt,
      };
    }
  }

  // Helper to geocode an extracted street/building address using real providers (AMap -> Nominatim -> Photon).
  async function geocodeStreetLead(
    lead: ExtractedAddressCandidate,
    tier: ReverseOfficeLookupTier,
    tierLabel: string,
    evidenceUrlOverride?: string,
  ): Promise<ReverseOfficeCandidate[]> {
    const cityPrefix = hints.city ?? "";
    const fullQuery = lead.streetAddress.includes(normalizeCityToken(cityPrefix))
      ? lead.streetAddress
      : `${cityPrefix}${lead.district && !lead.streetAddress.includes(lead.district) ? lead.district : ""}${lead.streetAddress}`;
    const found: ReverseOfficeCandidate[] = [];

    if (amapKey && !amapBlocked && ["CN", "HK", "MO", "TW"].includes(hints.countryCode)) {
      providersUsed.add("amap");
      const geoRes = await queryAmapReverseCandidates(requestMap, amapKey, {
        mode: "geocode",
        query: fullQuery,
        city: hints.city,
        district: lead.district ?? hints.district,
        companyName: input.companyName,
        tier,
        tierLabel,
        extractedQuote: lead.quote,
      });
      if (geoRes.warning) {
        amapBlocked = true;
        markAmapKeyBlocked(amapKey, geoRes.warning, now());
        warnings.push(geoRes.warning);
      }
      found.push(...geoRes.candidates);
      if (!found.length && !amapBlocked) {
        const poiRes = await queryAmapReverseCandidates(requestMap, amapKey, {
          mode: "poi",
          query: lead.streetAddress,
          city: hints.city,
          district: lead.district ?? hints.district,
          companyName: input.companyName,
          tier,
          tierLabel,
          extractedQuote: lead.quote,
        });
        if (poiRes.warning) {
          amapBlocked = true;
          markAmapKeyBlocked(amapKey, poiRes.warning, now());
          warnings.push(poiRes.warning);
        }
        found.push(...poiRes.candidates);
      }
    }

    if (!found.length && !deps.bulk) {
      const osmQueries = buildOsmSearchQueries(fullQuery, hints.city, lead.district ?? hints.district);
      providersUsed.add("nominatim");
      for (const osmQuery of osmQueries) {
        const nomHits = await queryNominatimReverseCandidates(requestMap, {
          query: osmQuery,
          city: hints.city,
          district: lead.district ?? hints.district,
          countryCode: hints.countryCode,
          companyName: input.companyName,
          tier,
          tierLabel,
          requireCompanyOrAddress: false,
          extractedQuote: lead.quote,
        });
        if (nomHits.length > 0) {
          found.push(...nomHits);
          break;
        }
      }
    }

    if (!found.length) {
      const osmQueries = buildOsmSearchQueries(fullQuery, hints.city, lead.district ?? hints.district);
      providersUsed.add("photon");
      for (const osmQuery of osmQueries) {
        const photonHits = await queryPhotonReverseCandidates(requestMap, {
          query: osmQuery,
          city: hints.city,
          district: lead.district ?? hints.district,
          countryCode: hints.countryCode,
          companyName: input.companyName,
          tier,
          tierLabel,
          requireCompanyOrAddress: false,
          extractedQuote: lead.quote,
        });
        if (photonHits.length > 0) {
          found.push(...photonHits);
          break;
        }
      }
    }

    return found.map((candidate) => ({
      ...candidate,
      ...(evidenceUrlOverride ? { evidenceUrl: evidenceUrlOverride } : {}),
      score: Math.min(99, candidate.score + (tier === "posting-detail" ? 10 : tier === "jd-text" ? 8 : 0)),
    }));
  }

  // Tier 1A: Explicit street/building extraction from already collected fields & JD description
  const localTexts = [
    input.streetAddress ? `工作地址：${input.streetAddress}` : "",
    input.locationRaw,
    input.description ?? "",
  ].filter(Boolean);
  const localLeads = extractExplicitOfficeAddresses(localTexts);
  if (localLeads.length > 0) {
    let geocodedAny = false;
    for (const lead of localLeads.slice(0, 2)) {
      const sourceUrl = input.listingUrl && /^https?:\/\//i.test(input.listingUrl)
        ? input.listingUrl
        : `https://www.openstreetmap.org/search?query=${encodeURIComponent(`${hints.city ?? ""}${lead.streetAddress}`)}`;
      addressLeads.push({
        source: "jd-text",
        streetAddress: lead.streetAddress,
        ...(lead.district ? { district: lead.district } : {}),
        evidenceUrl: sourceUrl,
        quote: lead.quote,
      });
      const resolved = await geocodeStreetLead(lead, "jd-text", "岗位正文街址解析", input.listingUrl && /^https?:\/\//i.test(input.listingUrl) ? input.listingUrl : undefined);
      if (resolved.length > 0) {
        geocodedAny = true;
        allCandidates.push(...resolved);
      }
    }
    steps.push({
      stage: "jd-text",
      status: geocodedAny ? "hit" : "miss",
      detail: geocodedAny
        ? `从岗位字段/正文提取到「${localLeads[0]!.streetAddress}」并解析出实景坐标。`
        : `从正文提取到街址线索「${localLeads[0]!.streetAddress}」，地图暂未返回精确门牌坐标。`,
    });
  } else {
    steps.push({ stage: "jd-text", status: "miss", detail: "岗位摘要/正文未直接披露门牌或楼宇地址。" });
  }

  // Tier 1B: Public detail-page fetch (BOSS / 51job / Liepin / Zhaopin / official) when no Tier 1A coordinate found
  const hasHighConfidence = () => allCandidates.some((c) => c.tier === "jd-text" || c.tier === "posting-detail");
  if (!hasHighConfidence() && input.allowDetailFetch !== false && input.listingUrl && /^https?:\/\//i.test(input.listingUrl)) {
    try {
      const useProxyFetcher = Boolean(
        deps.fetch || (networkOp && networkOp.routeFor(new URL(input.listingUrl)).proxyUrl),
      );
      const res = await guardedFetchText(input.listingUrl, {
        headers: WEB_HEADERS,
        signal: buildTimedSignal(undefined, 5500),
        allowedDomains: ALLOWED_DETAIL_FETCH_DOMAINS,
        maxRedirects: 3,
        maxBytes: 2 * 1024 * 1024,
        ...(useProxyFetcher ? { fetcher: (u, init) => fetcher(u, init) } : {}),
        resolveDns: deps.resolveDns,
      });
      if (res.ok) {
        const html = res.text;
        const finalUrl = res.url;
        if (html) {
          const detailLeads = extractDetailPageOfficeAddresses(html);
          if (detailLeads.length > 0) {
            let hit = false;
            for (const lead of detailLeads.slice(0, 2)) {
              addressLeads.push({
                source: "posting-detail",
                streetAddress: lead.streetAddress,
                ...(lead.district ? { district: lead.district } : {}),
                evidenceUrl: finalUrl,
                quote: lead.quote,
              });
              const resolved = await geocodeStreetLead(lead, "posting-detail", "原岗位详情页街址", finalUrl);
              if (resolved.length > 0) {
                hit = true;
                allCandidates.push(...resolved);
              }
            }
            steps.push({
              stage: "detail-extract",
              status: hit ? "hit" : "miss",
              detail: hit
                ? `从原岗位详情页提取到「${detailLeads[0]!.streetAddress}」并完成定位。`
                : `原岗位详情页提取到地址「${detailLeads[0]!.streetAddress}」，待地图定位核对。`,
            });
          } else {
            steps.push({ stage: "detail-extract", status: "miss", detail: "原岗位公开页未返回可见街址（可能需要登录态或仅披露区域）。" });
          }
        }
      } else {
        steps.push({ stage: "detail-extract", status: "error", detail: `原岗位公开页返回 HTTP ${res.status}，继续按企业 POI 反查。` });
      }
    } catch (error) {
      const detail = error instanceof ControlledEgressError
        ? `原岗位公开页未通过安全出站校验（${error.code}），继续按企业 POI 反查。`
        : "原岗位公开页读取超时或受限，继续按企业 POI 反查。";
      steps.push({ stage: "detail-extract", status: "error", detail });
    }
  } else if (!input.listingUrl) {
    steps.push({ stage: "detail-extract", status: "skipped", detail: "缺少原岗位链接，跳过详情页抓取。" });
  }

  // Tier 2: Map POI Reverse Lookup by Company Name + City / District / Business Area
  if (!hasHighConfidence() && anonymousCompany) {
    steps.push({ stage: "map-poi", status: "skipped", detail: "企业名称为猎头匿名代称，跳过企业名 POI 与网页反查，仅采用岗位明确街址。" });
  } else if (!hasHighConfidence()) {
    const companyVariants = normalizeCompanySearchNames(input.companyName);
    const cityToken = normalizeCityToken(hints.city);
    const distToken = hints.district ?? hints.businessArea ?? "";
    const poiFound: ReverseOfficeCandidate[] = [];

    for (const companyQuery of companyVariants) {
      if (poiFound.some((c) => c.confidence === "high")) break;

      if (amapKey && !amapBlocked && ["CN", "HK", "MO", "TW"].includes(hints.countryCode)) {
        providersUsed.add("amap");
        const amapRes = await queryAmapReverseCandidates(requestMap, amapKey, {
          mode: "poi",
          query: distToken ? `${companyQuery} ${distToken}` : companyQuery,
          city: hints.city,
          district: hints.district,
          companyName: input.companyName,
          tier: "map-poi",
          tierLabel: "高德地图企业 POI 反查",
        });
        if (amapRes.warning) {
          amapBlocked = true;
          markAmapKeyBlocked(amapKey, amapRes.warning, now());
          warnings.push(amapRes.warning);
        }
        poiFound.push(...amapRes.candidates);
      }

      if (!deps.bulk && !poiFound.some((c) => c.confidence === "high")) {
        providersUsed.add("nominatim");
        const q = [companyQuery, distToken, cityToken].filter(Boolean).join(" ");
        const nomRes = await queryNominatimReverseCandidates(requestMap, {
          query: q,
          city: hints.city,
          district: hints.district,
          countryCode: hints.countryCode,
          companyName: input.companyName,
          tier: "map-poi",
          tierLabel: "OSM 地图企业 POI 反查",
          requireCompanyOrAddress: true,
        });
        poiFound.push(...nomRes);
      }

      if (!poiFound.some((c) => c.confidence === "high")) {
        providersUsed.add("photon");
        const q = [cityToken, distToken, companyQuery].filter(Boolean).join(" ");
        const photonRes = await queryPhotonReverseCandidates(requestMap, {
          query: q,
          city: hints.city,
          district: hints.district,
          countryCode: hints.countryCode,
          companyName: input.companyName,
          tier: "map-poi",
          tierLabel: "Photon / OSM 企业 POI 反查",
          requireCompanyOrAddress: true,
        });
        poiFound.push(...photonRes);
      }
    }

    if (poiFound.length > 0) {
      allCandidates.push(...poiFound);
      steps.push({ stage: "map-poi", status: "hit", detail: `地图 POI 命中 ${poiFound.length} 个企业办公候选点。` });
    } else {
      steps.push({ stage: "map-poi", status: "miss", detail: "高德/OSM 地图未直接收录该企业名称 POI，尝试公开办公地址检索。" });
    }
  }

  // Tier 3: Public Web Office-Address Search -> Real Street Extraction -> Geocode
  const hasGoodMapOrDetail = allCandidates.some((c) => c.confidence === "high" || c.tier === "posting-detail" || c.tier === "jd-text");
  if (!hasGoodMapOrDetail && !anonymousCompany && input.allowWebSearch !== false) {
    providersUsed.add("web-search");
    let searchError: string | undefined;
    const webHits = await searchPublicWebOfficeAddresses(fetcher, input.companyName, hints.city, hints.district, message => { searchError = message; });
    let geocodedWeb = false;
    for (const hit of webHits.slice(0, 2)) {
      for (const lead of hit.addresses.slice(0, 1)) {
        addressLeads.push({
          source: "web-office-search",
          streetAddress: lead.streetAddress,
          ...(lead.district ? { district: lead.district } : {}),
          evidenceUrl: hit.url,
          quote: lead.quote,
        });
        const resolved = await geocodeStreetLead(lead, "web-office-search", "公开网页办公地址反查", hit.url);
        if (resolved.length > 0) {
          geocodedWeb = true;
          allCandidates.push(...resolved);
        }
      }
    }
    steps.push({
      stage: "web-search",
      status: searchError ? "error" : geocodedWeb ? "hit" : "miss",
      detail: searchError ?? (geocodedWeb
        ? `从公开网页提取到企业办公街址并解析出实景坐标。`
        : webHits.length > 0
          ? `公开网页找到地址线索「${webHits[0]!.addresses[0]!.streetAddress}」，暂未匹配精确坐标。`
          : "公开检索未发现明确的企业办公街道地址。"),
    });
  }

  const rankedCandidates = deduplicateAndRankCandidates(allCandidates);
  for (const warning of warnings) if (/Key 校验失败|配额已达上限/.test(warning)) mapErrors.add(warning);
  for (const detail of mapErrors) steps.push({ stage: "map-poi", status: "error", detail });
  const errors = steps.filter(step => step.status === "error");
  const uniqueWarnings = [...new Set([...warnings, ...errors.map(step => step.detail)])];
  const providerList = [...providersUsed];

  const resolvedCountryCode = hints.countryCode || rankedCandidates[0]?.countryCode || "";

  const externalCandidates = rankedCandidates.filter(candidate => candidate.tier !== "same-company-index");
  if (!deps.disableCache && !errors.length && (externalCandidates.length > 0 || addressLeads.length > 0)) {
    const cache = readDiskCache(dataDir);
    cache[cacheKey] = {
      updatedAt: now(),
      resolvedCity: hints.city,
      resolvedDistrict: hints.district,
      resolvedCountryCode,
      candidates: externalCandidates,
      addressLeads,
      warnings: uniqueWarnings,
      providersUsed: providerList.filter((p) => p !== "same-company-index"),
    };
    writeDiskCache(cache, dataDir);
  } else if (!deps.disableCache && !errors.length && input.forceRefresh) {
    const cache = readDiskCache(dataDir);
    if (cache[cacheKey]) {
      delete cache[cacheKey];
      writeDiskCache(cache, dataDir);
    }
  }

  const status: ReverseOfficeLookupResult["status"] = rankedCandidates.length > 0
    ? "resolved"
    : addressLeads.length > 0
      ? "address-lead-only"
      : errors.length ? "failed" : "not-found";

  return {
    jobId: input.jobId, ...(input.locationId ? { locationId: input.locationId } : {}),
    companyName: input.companyName,
    resolvedCity: hints.city,
    resolvedDistrict: hints.district,
    resolvedCountryCode,
    status,
    candidates: rankedCandidates,
    addressLeads,
    steps,
    warnings: uniqueWarnings,
    providersUsed: providerList,
    cached: false,
    elapsedMs: now() - startedAt,
  };
}

export async function reverseLookupJobOfficesBatch(
  rawInput: unknown,
  deps: ReverseOfficeLookupDeps = {},
): Promise<{ results: ReverseOfficeLookupResult[]; amapConfigured: boolean; amapInvalid: boolean }> {
  const input = ReverseOfficeLookupBatchInputSchema.parse(rawInput);
  const now = deps.now ?? Date.now;
  const dataDir = resolveReverseLookupDataDir(deps.dataDirectory);
  const resolvedAmapKey = resolveAmapApiKey(deps.amapKey, dataDir);
  const amapConfigured = Boolean(resolvedAmapKey);
  const results: ReverseOfficeLookupResult[] = new Array(input.items.length);
  const concurrency = Math.min(3, input.items.length);
  const mapRequests = new Map<string, ReturnType<typeof fetchJsonSafe>>();
  let cursor = 0;

  async function worker() {
    while (cursor < input.items.length) {
      const idx = cursor++;
      const item = input.items[idx]!;
      try {
        results[idx] = await reverseLookupJobOffice(
          {
            ...item,
            allowDetailFetch: input.allowDetailFetch ?? item.allowDetailFetch,
            allowWebSearch: input.allowWebSearch ?? item.allowWebSearch,
            forceRefresh: input.forceRefresh || item.forceRefresh,
          },
          { ...deps, mapRequests, bulk: true },
        );
      } catch (error) {
        results[idx] = {
          jobId: item.jobId, ...(item.locationId ? { locationId: item.locationId } : {}),
          companyName: item.companyName,
          resolvedCountryCode: item.countryCode?.toUpperCase() ?? "",
          status: "failed",
          candidates: [],
          addressLeads: [],
          steps: [{ stage: "map-poi", status: "error", detail: error instanceof Error ? error.message : "反查请求异常。" }],
          warnings: [error instanceof Error ? error.message : "反查请求异常。"],
          providersUsed: [],
          cached: false,
          elapsedMs: 0,
        };
      }
    }
  }

  let batchState = deferredBatchFlushDirs.get(dataDir);
  if (!batchState) {
    batchState = { depth: 0, dirty: false };
    deferredBatchFlushDirs.set(dataDir, batchState);
  }
  batchState.depth++;
  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  } finally {
    batchState.depth--;
    if (batchState.depth === 0) {
      const shouldFlush = batchState.dirty && !deps.disableCache;
      deferredBatchFlushDirs.delete(dataDir);
      if (shouldFlush) {
        const currentCache = memoryCacheByDir.get(dataDir);
        if (currentCache) writeDiskCache(currentCache, dataDir, true);
      }
    }
  }
  const amapInvalid = Boolean(resolvedAmapKey && getBlockedAmapWarning(resolvedAmapKey, now()));
  return { results, amapConfigured, amapInvalid };
}

/** Read local AMap API key status (never exposes the full secret to the browser). */
export function readAmapKeyStatus(dataDirectory = resolveReverseLookupDataDir()): {
  configured: boolean;
  source: "env" | "file" | "none";
  maskedKey?: string;
} {
  const envKey = process.env.AMAP_KEY?.trim();
  if (envKey) {
    return {
      configured: true,
      source: "env",
      maskedKey: envKey.length > 8 ? `${envKey.slice(0, 4)}****${envKey.slice(-4)}` : "****",
    };
  }
  const fileKey = resolveAmapApiKey(undefined, dataDirectory);
  if (fileKey) {
    return {
      configured: true,
      source: "file",
      maskedKey: fileKey.length > 8 ? `${fileKey.slice(0, 4)}****${fileKey.slice(-4)}` : "****",
    };
  }
  return { configured: false, source: "none" };
}

/** Save or clear the local AMap Web Service Key in the private data directory outside Git. */
export function saveLocalAmapKey(rawKey: string, dataDirectory = resolveReverseLookupDataDir()): {
  configured: boolean;
  source: "env" | "file" | "none";
  maskedKey?: string;
} {
  const trimmed = rawKey.trim();
  const keyFile = join(dataDirectory, "amap.key");
  mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  invalidAmapKeyCache.clear();
  const writeKeyAtomic = (content: string) => {
    const tmpFile = `${keyFile}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmpFile, content, { encoding: "utf8", mode: 0o600 });
      renameSync(tmpFile, keyFile);
    } catch (error) {
      try { rmSync(tmpFile, { force: true }); } catch { /* ignore */ }
      throw error;
    }
  };
  if (!trimmed) {
    writeKeyAtomic("");
    return readAmapKeyStatus(dataDirectory);
  }
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(trimmed)) {
    throw new Error("高德 Web 服务 Key 格式无效，应为 16–128 位字母或数字。");
  }
  writeKeyAtomic(`${trimmed}\n`);
  return readAmapKeyStatus(dataDirectory);
}
