import { existsSync, readFileSync, statSync } from "node:fs";
import { resolveJobAtlasCacheFile } from "./job-atlas-paths";
import {
  classifyEnterpriseOwnershipAndOrigin,
  type EnterpriseControllerEntry,
} from "../src/components/atlas/company-intelligence-catalog";
import { searchNearbyViaMacosMapKit } from "./macos-mapkit-geo";
import { getNetworkFetch } from "./network-proxy";
import {
  discoverStreetEmployersViaWeb,
  fetchPhotonBoundedEmployers,
  fetchRawOsmElementsAndRoads,
  readNearbyRows,
  validPoiCoordinates,
  type OsmPoint,
  type StreetWebEmployerCandidate,
} from "./nearby-web-discovery";
import { reverseGeocodeStreet, type GeocoderFetch } from "./street-geocoder";

export type NearbyCompanyKind = "company" | "research" | "park";

export type NearbyStreetHints = {
  road?: string;
  district?: string;
  city?: string;
  suburb?: string;
};

export type NearbyCompanyResult = {
  id: string;
  name: string;
  shortName: string;
  searchKeyword: string;
  kind: NearbyCompanyKind;
  longitude: number;
  latitude: number;
  distanceMeters: number;
  streetAddress?: string;
  ownershipLabel: string;
  ownershipColor: string;
  ownershipReason: string;
  controllers: EnterpriseControllerEntry[];
  sourceTag?: "osm-map" | "street-web" | "amap-poi" | "mapkit-poi" | "atlas-index";
};

type NearbySource = "osm" | "photon" | "nominatim" | "amap" | "street-web" | "mapkit";

export type NearbyCompaniesResponse = {
  ok: boolean;
  coverage?: "complete" | "partial" | "unavailable";
  failedSources?: NearbySource[];
  failure?: "timeout" | "format" | "request";
  center: {
    longitude: number;
    latitude: number;
    radiusMeters: number;
  };
  companies: NearbyCompanyResult[];
  cached: boolean;
  source: "osm-nominatim";
};

type NominatimSearchItem = {
  osm_type?: unknown;
  osm_id?: unknown;
  place_id?: unknown;
  lon?: unknown;
  lat?: unknown;
  name?: unknown;
  display_name?: unknown;
  category?: unknown;
  type?: unknown;
  address?: Record<string, unknown> | null;
};

type CacheEntry = {
  expiresAt: number;
  companies?: NearbyCompanyResult[];
};

const CACHE_TTL_MS = 5 * 60_000;
const MAX_CACHE_ENTRIES = 120;
const nearbyCache = new Map<string, CacheEntry>();

const REQUEST_HEADERS = {
  Accept: "application/json",
  "User-Agent": "BetterMe-Atlas/1.0",
};

type CachedIntelEntry = {
  categoryLabel?: string;
  reason?: string;
  controllers?: EnterpriseControllerEntry[];
};

const INTEL_CACHE_STAT_TTL_MS = 2_000;
let cachedIntelMap: Record<string, CachedIntelEntry> | null = null;
let cachedIntelMtimeMs = -1;
let cachedIntelCheckedAt = 0;

function readCompanyIntelCache(): Record<string, CachedIntelEntry> {
  const now = Date.now();
  if (cachedIntelMap && now - cachedIntelCheckedAt < INTEL_CACHE_STAT_TTL_MS) {
    return cachedIntelMap;
  }
  cachedIntelCheckedAt = now;
  try {
    const file = resolveJobAtlasCacheFile("company-intelligence-cache.json");
    if (existsSync(file)) {
      const mtimeMs = statSync(file).mtimeMs;
      if (cachedIntelMap && cachedIntelMtimeMs === mtimeMs) {
        return cachedIntelMap;
      }
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        cachedIntelMap = parsed as Record<string, CachedIntelEntry>;
        cachedIntelMtimeMs = mtimeMs;
        return cachedIntelMap;
      }
    } else {
      cachedIntelMap ??= {};
    }
  } catch { /* Non-fatal: continue with structural classification. */ }
  return cachedIntelMap ?? {};
}

function resolveOwnershipDisplay(
  rawName: string,
  kind: NearbyCompanyKind,
  displayName: string,
  streetAddress?: string,
): {
  ownershipLabel: string;
  ownershipColor: string;
  ownershipReason: string;
  controllers: EnterpriseControllerEntry[];
} {
  const intelCache = readCompanyIntelCache();
  const cached = intelCache[rawName.trim().toLowerCase()];
  if (cached?.categoryLabel && Array.isArray(cached.controllers) && cached.controllers.length > 0 && !cached.reason?.includes("工商企业注册名称")) {
    return {
      ownershipLabel: cached.categoryLabel,
      ownershipColor: resolveOwnershipColor(cached.categoryLabel, kind),
      ownershipReason: cached.reason ?? "来自本机已核实企业控股缓存。",
      controllers: cached.controllers,
    };
  }

  const intel = classifyEnterpriseOwnershipAndOrigin({
    companyName: rawName,
    locationTexts: [displayName, streetAddress ?? ""].filter(Boolean),
  });
  const isFallback = intel.reason.includes("工商企业注册名称");
  if (!isFallback) {
    return {
      ownershipLabel: intel.categoryLabel,
      ownershipColor: resolveOwnershipColor(intel.categoryLabel, kind),
      ownershipReason: intel.reason,
      controllers: intel.controllers,
    };
  }

  // Structural regional-HQ / Latin-brand cues avoid mislabeling multinationals as domestic private firms.
  const hasMultinationalStructure = /(?:亚太(?:研发|区|总部|技术)|研究开发协创中心)|^[A-Z]{2,}(?:上海|北京|中国|\b)/.test(rawName);
  if (hasMultinationalStructure) {
    return {
      ownershipLabel: "外资 / 跨国分支（待核实）",
      ownershipColor: "#76BD8A",
      ownershipReason: "名称含亚太研发 / 外企分支结构线索，具体控股比例待进一步核对。",
      controllers: intel.controllers,
    };
  }

  const fallbackLabel = kind === "park"
    ? "产业园 / 写字楼"
    : kind === "research"
      ? "研发机构（控股待核）"
      : "企业实体（控股待核）";
  return {
    ownershipLabel: fallbackLabel,
    ownershipColor: kind === "park" ? "#94A3B8" : "#38BDF8",
    ownershipReason: "来自 OSM 真实地图实体，控股性质尚未联网核对。",
    controllers: intel.controllers,
  };
}

const EXCLUDED_CATEGORIES = new Set([
  "place",
  "highway",
  "railway",
  "waterway",
  "natural",
  "boundary",
  "historic",
  "tourism",
  "leisure",
  "shop",
]);

const INFRASTRUCTURE_NOISE_PATTERN =
  /(?:垃圾|码头|装卸储运|堆放区?|吊车|塔吊|变电站|开关站|泵站|污水处理|污水厂|自来水厂|净水厂|加油站|加气站|充电站|收费站|遗址|古迹|坟|墓|陵园|宗祠|教堂|清真寺|寺庙|菜场|农贸|公厕|公共厕所|停车场|立体车库|地铁站|公交站|公交枢纽|高架桥|立交桥|隧道|高速出口|服务区|教学楼|实验楼|学院楼|宿舍楼|食堂$|餐厅$|门卫$|保安室?$|传达室$|[东南西北\d一二三四]+门$|出入口$)|^(?:[东南西北中前后左右]段)?[东南西北](?:起|至|接|抵|折)|(?:有限公司|集团)[A-Za-z0-9一二三四五六七八九十]+(?:号楼|楼|座|幢|栋)$|^[\d一二三四五六七八九十A-Za-z-]+(?:号楼|座|幢|栋|单元)$/;

const NON_EMPLOYER_NAME_PATTERN =
  /(?:小区|公寓|宿舍|住宅|新村|家园|苑$|花园$|号院$|弄\d|菜场|农贸|超市|便利店|药房|药店|诊所|卫生室|社区卫生|小学|中学|幼儿园|学院|教学楼|食堂|图书馆|体育馆|公园|公厕|停车场|地铁站|公交站|酒店|宾馆|招待所|民宿|网吧|足浴|美发|美容院|环卫|生活广场|购物广场|百货|派出所|消防(?:支队|大队|中队|救援站)|居委会|村委会|党群服务|早教|驾校|废品|洗车|快递驿站|菜鸟驿站|丰巢)/;

const EXPLICIT_COMPANY_NAME_PATTERN =
  /(?:有限公司|有限责任公司|股份有限公司|分公司|集团|科技|软件|信息|半导体|集成电路|微电子|芯片|晶圆|存储|闪存|智能|机器人|网络|数据|生物|医药|制药|医疗|器械|能源|新能源|电力|汽车|零部件|机械|精密|装备|工业|制造|实业|电气|电子|光电|光学|航空|航天|自动化|通信|纤维|材料|新材料|化工|环保|物流|供应链|咨询|设计院|工程|建工|建筑|证券|基金|银行|保险|金融|投资|控股|贸易|传媒|食品|农业|工厂|厂$|微软|英特尔|华为|字节|腾讯|阿里|百度|美团|网易|米哈游|哔哩|商飞|中兴|东软|西门子|博世|霍尼韦尔|埃克森美孚|阿斯利康|欧姆龙|日立|东丽|富士康|宁德时代|盛大|华域|ATLATL|SMC|IBM|SAP|Oracle|NVIDIA|AMD|Tesla|ST Electronics|Semiconductor|Electronics|Manufacturing|Industrial|Pharma|Logistics|Corp\b|Inc\b|Co\.,?\s*Ltd)/i;

const RESEARCH_NAME_PATTERN = /(?:研究院|研究所|研发中心|协创中心|创新中心|实验室|技术中心|工程中心|Research)/i;

const PARK_OR_BUILDING_PATTERN = /(?:科技园|软件园|产业园|创意港|创新园|大厦|商务楼|办公楼|科创园|数字港|创业园|SOHO|中心$|广场$|\b(?:Building|Tower|Park|Campus|Phase|Fab)\s*\d+$)/i;

const LOW_SIGNAL_PROPERTY_PATTERN = /(?:物业管理|物业服务|城区管理|保洁|停车管理|菜市场)/;

const MAX_NEARBY_EMPLOYER_RESULTS = 45;

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function haversineMeters(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return Math.round(6_371_008.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

/**
 * Derives a concise display name and a high-recall job search brand keyword
 * from a registered OSM entity title (e.g. "东软集团（上海）有限公司" -> "东软集团").
 */
export function deriveEmployerSearchLabels(rawName: string): { shortName: string; searchKeyword: string } {
  const firstSegment = rawName.split(/[;；]/)[0]?.trim() || rawName;
  const normalized = firstSegment.trim().replace(/\s+/g, " ");
  let short = normalized
    .replace(/（[^）]{1,12}）|\([^)]{1,12}\)/g, "")
    .replace(/(?:有限责任公司|股份有限公司|有限公司|分公司)$/g, "")
    .trim();
  if (!short || short.length < 2) {
    short = normalized;
  }

  let keyword = short
    .replace(/的?(?:客户服务部|研发部|事业部|亚太研发|中国研发|上海研发|研发中心|研究开发协创中心|研发基地|未来能源研究院|研究院|研究所|协创中心|创新中心)$/g, "")
    .replace(/(?:中国|上海|北京|深圳|杭州|苏州|南京|成都|武汉|西安)$/g, "")
    .trim();

  // Keep short distinct brand stems while guarding against over-stripping 1-char prefixes.
  if (keyword.length < 2) {
    keyword = short;
  }
  return {
    shortName: short.length > 16 ? `${short.slice(0, 15)}…` : short,
    searchKeyword: keyword,
  };
}

function resolveOwnershipColor(categoryLabel: string, kind: NearbyCompanyKind): string {
  if (/外企|港资|台资/.test(categoryLabel)) return "#76BD8A";
  if (/央企|国企|国有控股/.test(categoryLabel)) return "#D6A627";
  if (/合资/.test(categoryLabel)) return "#81739D";
  if (/民营|私企/.test(categoryLabel)) return "#D75E61";
  return kind === "park" ? "#94A3B8" : "#38BDF8";
}

function formatOsmStreetAddress(address: Record<string, unknown> | null | undefined): string | undefined {
  if (!address || typeof address !== "object") return undefined;
  const district = cleanText(address.city_district) || cleanText(address.district) || cleanText(address.county) || cleanText(address.state_district);
  const road = cleanText(address.road) || cleanText(address.pedestrian);
  const houseNumber = cleanText(address.house_number);
  const parts: string[] = [];
  if (district) parts.push(district);
  if (road) parts.push(houseNumber && !road.includes(houseNumber) ? `${road} ${houseNumber}` : road);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/**
 * Evaluates raw OSM Nominatim search hits around a coordinate and returns
 * verified employer / research / office park entities ordered for job seeking.
 */
export function parseNearbyCompaniesFromNominatim(
  rawItems: readonly unknown[],
  centerLon: number,
  centerLat: number,
  radiusMeters: number,
): NearbyCompanyResult[] {
  const results: NearbyCompanyResult[] = [];
  const seenNames = new Set<string>();

  for (let index = 0; index < rawItems.length; index++) {
    const item = rawItems[index] as NominatimSearchItem | null;
    if (!item || typeof item !== "object") continue;

    const lon = Number(item.lon);
    const lat = Number(item.lat);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) continue;
    if (Math.abs(lon) < 1e-6 && Math.abs(lat) < 1e-6) continue;

    const category = cleanText(item.category).toLowerCase();
    const osmType = cleanText(item.type).toLowerCase();
    if (EXCLUDED_CATEGORIES.has(category)) continue;
    if (category === "amenity" && osmType !== "research_institute") continue;
    if ((osmType === "university" || osmType === "school" || osmType === "college" || osmType === "hospital") && !RESEARCH_NAME_PATTERN.test(cleanText(item.name))) {
      continue;
    }

    const displayName = cleanText(item.display_name);
    const rawName = cleanText(item.name) || cleanText(displayName.split(",")[0]);
    if (!rawName || rawName.length < 2) continue;

    const isExplicitCompany = EXPLICIT_COMPANY_NAME_PATTERN.test(rawName);
    const isResearch = RESEARCH_NAME_PATTERN.test(rawName) || osmType === "research_institute" || osmType === "research";
    const isPark = PARK_OR_BUILDING_PATTERN.test(rawName);
    const isOfficeTag = category === "office" || category === "company";
    const isIndustrialOrWorksTag =
      (category === "man_made" && osmType === "works")
      || (category === "landuse" && (osmType === "industrial" || osmType === "commercial"))
      || (category === "building" && ["office", "industrial", "commercial", "manufacture", "warehouse", "factory"].includes(osmType));

    if (LOW_SIGNAL_PROPERTY_PATTERN.test(rawName) || INFRASTRUCTURE_NOISE_PATTERN.test(rawName)) continue;
    if (!isExplicitCompany && NON_EMPLOYER_NAME_PATTERN.test(rawName)) continue;
    if (category === "landuse" && osmType === "residential" && !isExplicitCompany) continue;

    // Require clear employer, manufacturing, R&D, or office-park semantics rather than stray landmarks.
    if (!isOfficeTag && !isIndustrialOrWorksTag && !isExplicitCompany && !isResearch && !isPark) {
      continue;
    }

    const distanceMeters = haversineMeters(centerLon, centerLat, lon, lat);
    if (distanceMeters > radiusMeters * 1.15) continue;

    const dedupeKey = rawName.toLowerCase().replace(/[\s()（）·\-_.]+/g, "");
    if (seenNames.has(dedupeKey)) continue;
    seenNames.add(dedupeKey);

    const isBareBuildingCode = /(?:[一二三四五六七八九十\d]+号楼|^[A-Za-z]{2,14}\s*\d+)$/.test(rawName);
    const isLegalCompany =
      /(?:有限公司|有限责任公司|股份有限公司|分公司|集团|制造|工业|半导体|电子|生物|医药|能源|材料)/.test(rawName)
      || isOfficeTag
      || (!isBareBuildingCode && ((category === "man_made" && osmType === "works")
        || (category === "building" && ["industrial", "manufacture", "factory"].includes(osmType))));
    const kind: NearbyCompanyKind = (isPark || isBareBuildingCode) && !isLegalCompany
      ? "park"
      : isResearch
        ? "research"
        : isExplicitCompany || isOfficeTag || isIndustrialOrWorksTag
          ? "company"
          : "park";

    const streetAddress = formatOsmStreetAddress(item.address);
    const ownership = resolveOwnershipDisplay(rawName, kind, displayName, streetAddress);
    const labels = deriveEmployerSearchLabels(rawName);
    const idPrefix = cleanText(item.osm_type) || "osm";
    const idVal = item.osm_id ?? item.place_id ?? index;

    results.push({
      id: `${idPrefix}-${String(idVal)}`,
      name: rawName,
      shortName: labels.shortName,
      searchKeyword: labels.searchKeyword,
      kind,
      longitude: Number(lon.toFixed(6)),
      latitude: Number(lat.toFixed(6)),
      distanceMeters,
      ...(streetAddress ? { streetAddress } : {}),
      ...ownership,
      sourceTag: "osm-map",
    });
  }

  return sortAndCompactNearbyCompanies(results);
}

function canonicalBrandStem(item: Pick<NearbyCompanyResult, "name" | "searchKeyword">): string {
  const raw = `${item.name} ${item.searchKeyword}`.toLowerCase();
  if (/sandisk|晟碟|闪迪/.test(raw)) return "brand:sandisk";
  if (/neusoft|东软/.test(raw)) return "brand:neusoft";
  if (/microsoft|微软/.test(raw)) return "brand:microsoft";
  if (/omron|欧姆龙/.test(raw)) return "brand:omron";
  if (/coca[\s-]*cola|可口可乐/.test(raw)) return "brand:cocacola";
  if (/yamaha|雅马哈/.test(raw)) return "brand:yamaha";
  if (/exxon|埃克森美孚/.test(raw)) return "brand:exxonmobil";
  return item.searchKeyword.toLowerCase().replace(/[\s()（）·\-_.]+/g, "");
}

function sortAndCompactNearbyCompanies(results: NearbyCompanyResult[]): NearbyCompanyResult[] {
  const kindWeight: Record<NearbyCompanyKind, number> = {
    company: 0,
    research: 1,
    park: 2,
  };
  const sourceQuality = (item: NearbyCompanyResult): number => {
    if (item.sourceTag === "mapkit-poi" || item.sourceTag === "amap-poi") return 1;
    if (item.streetAddress) return 2;
    return 3;
  };

  const ordered = [...results].sort((left, right) => {
    const kindDiff = kindWeight[left.kind] - kindWeight[right.kind];
    if (kindDiff !== 0) return kindDiff;
    // Prefer verified address-bearing / POI-sourced entities when distances are comparable
    if (Math.abs(left.distanceMeters - right.distanceMeters) <= 90) {
      const srcDiff = sourceQuality(left) - sourceQuality(right);
      if (srcDiff !== 0) return srcDiff;
    }
    return left.distanceMeters - right.distanceMeters;
  });

  // Suppress duplicate close-by entries sharing the same brand stem (including unaddressed OSM landuse drifts).
  const compacted: NearbyCompanyResult[] = [];
  const seenDedupKeys = new Set<string>();
  for (const item of ordered) {
    const nameKey = item.name.toLowerCase().replace(/[\s()（）·\-_.]+/g, "");
    if (seenDedupKeys.has(nameKey)) continue;
    const brandStem = canonicalBrandStem(item);
    const duplicateBrandNearby = compacted.some((kept) => {
      if (canonicalBrandStem(kept) !== brandStem) return false;
      const dist = haversineMeters(kept.longitude, kept.latitude, item.longitude, item.latitude);
      // Unaddressed OSM landuse polygons can suffer ~500m GCJ-02 tracing drift relative to verified street POIs
      const mergeRadius = kept.streetAddress && !item.streetAddress ? 750 : 140;
      return dist < mergeRadius;
    });
    if (duplicateBrandNearby) continue;
    seenDedupKeys.add(nameKey);
    compacted.push(item);
    if (compacted.length >= MAX_NEARBY_EMPLOYER_RESULTS) break;
  }

  return compacted;
}

function convertStreetWebCandidates(
  candidates: readonly StreetWebEmployerCandidate[],
  centerLon: number,
  centerLat: number,
  radiusMeters: number,
): NearbyCompanyResult[] {
  const converted: NearbyCompanyResult[] = [];
  for (const cand of candidates) {
    const distanceMeters = haversineMeters(centerLon, centerLat, cand.longitude, cand.latitude);
    if (distanceMeters > radiusMeters * 1.15) continue;
    const isResearch = RESEARCH_NAME_PATTERN.test(cand.name);
    const isPark = PARK_OR_BUILDING_PATTERN.test(cand.name) && !/(?:有限公司|集团)/.test(cand.name);
    const kind: NearbyCompanyKind = isPark ? "park" : isResearch ? "research" : "company";
    const baseOwnership = resolveOwnershipDisplay(cand.name, kind, cand.streetAddress, cand.streetAddress);
    const labels = deriveEmployerSearchLabels(cand.name);
    converted.push({
      id: cand.id,
      name: cand.name,
      shortName: labels.shortName,
      searchKeyword: labels.searchKeyword,
      kind,
      longitude: cand.longitude,
      latitude: cand.latitude,
      distanceMeters,
      streetAddress: cand.streetAddress,
      ...baseOwnership,
      ownershipReason: cand.industrySummary
        ? `街道公开工商/招聘线索（主营：${cand.industrySummary}）；点击可跨平台检索全部在招工种。`
        : "来自所在街道公开工商与企业目录检索，支持按公司跨平台查全部在招岗位。",
      sourceTag: "street-web",
    });
  }
  return converted;
}

function buildViewbox(longitude: number, latitude: number, radiusMeters: number): string {
  const cosLat = Math.max(0.15, Math.cos((latitude * Math.PI) / 180));
  const dLat = radiusMeters / 111_320;
  const dLon = radiusMeters / (111_320 * cosLat);
  const west = Math.max(-180, longitude - dLon);
  const east = Math.min(180, longitude + dLon);
  const north = Math.min(85, latitude + dLat);
  const south = Math.max(-85, latitude - dLat);
  return `${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)},${south.toFixed(5)}`;
}

async function queryNominatimBounded(
  term: string,
  viewbox: string,
  fetchImpl: GeocoderFetch,
  timeoutMs: number,
  onPartial: () => void,
): Promise<unknown[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url =
    `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(term)}` +
    `&format=jsonv2&addressdetails=1&bounded=1&viewbox=${viewbox}&limit=20&accept-language=zh-CN`;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: REQUEST_HEADERS,
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("Nominatim unavailable");
    return readNearbyRows<NominatimSearchItem>(await response.json(), row => validPoiCoordinates(row.lon, row.lat), onPartial);
  } finally {
    clearTimeout(timer);
  }
}

const A_ELLIPSOID = 6378245.0;
const EE_ELLIPSOID = 0.006693421622965943;

function gcjOutOfChina(lon: number, lat: number): boolean {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * (2.0 / 3.0);
  ret += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * (2.0 / 3.0);
  ret += (160.0 * Math.sin((y / 12.0) * Math.PI) + 320.0 * Math.sin((y * Math.PI) / 30.0)) * (2.0 / 3.0);
  return ret;
}

function transformLon(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * (2.0 / 3.0);
  ret += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * (2.0 / 3.0);
  ret += (150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * (2.0 / 3.0);
  return ret;
}

export function wgs84ToGcj02(wgsLon: number, wgsLat: number): { longitude: number; latitude: number } {
  if (gcjOutOfChina(wgsLon, wgsLat)) return { longitude: wgsLon, latitude: wgsLat };
  const dLat = transformLat(wgsLon - 105.0, wgsLat - 35.0);
  const dLon = transformLon(wgsLon - 105.0, wgsLat - 35.0);
  const radLat = (wgsLat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE_ELLIPSOID * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const deltaLat = (dLat * 180.0) / (((A_ELLIPSOID * (1 - EE_ELLIPSOID)) / (magic * sqrtMagic)) * Math.PI);
  const deltaLon = (dLon * 180.0) / ((A_ELLIPSOID / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return {
    longitude: Number((wgsLon + deltaLon).toFixed(6)),
    latitude: Number((wgsLat + deltaLat).toFixed(6)),
  };
}

export function gcj02ToWgs84(gcjLon: number, gcjLat: number): { longitude: number; latitude: number } {
  if (gcjOutOfChina(gcjLon, gcjLat)) return { longitude: gcjLon, latitude: gcjLat };
  let wgsLon = gcjLon;
  let wgsLat = gcjLat;
  for (let i = 0; i < 3; i++) {
    const dLat = transformLat(wgsLon - 105.0, wgsLat - 35.0);
    const dLon = transformLon(wgsLon - 105.0, wgsLat - 35.0);
    const radLat = (wgsLat / 180.0) * Math.PI;
    let magic = Math.sin(radLat);
    magic = 1 - EE_ELLIPSOID * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    const deltaLat = (dLat * 180.0) / (((A_ELLIPSOID * (1 - EE_ELLIPSOID)) / (magic * sqrtMagic)) * Math.PI);
    const deltaLon = (dLon * 180.0) / ((A_ELLIPSOID / sqrtMagic) * Math.cos(radLat) * Math.PI);
    wgsLat = gcjLat - deltaLat;
    wgsLon = gcjLon - deltaLon;
  }
  return {
    longitude: Number(wgsLon.toFixed(6)),
    latitude: Number(wgsLat.toFixed(6)),
  };
}

const AMAP_KEY_CACHE_TTL_MS = 10_000;
let cachedAmapKey: { value: string | undefined; checkedAt: number } | undefined;

function resolveLocalAmapWebKey(): string | undefined {
  const envKey = process.env.AMAP_WEB_KEY?.trim() || process.env.BETTERME_AMAP_KEY?.trim();
  if (envKey) return envKey;
  const now = Date.now();
  if (cachedAmapKey && now - cachedAmapKey.checkedAt < AMAP_KEY_CACHE_TTL_MS) {
    return cachedAmapKey.value;
  }
  let value: string | undefined;
  try {
    const file = resolveJobAtlasCacheFile("amap.key");
    if (existsSync(file)) {
      const raw = readFileSync(file, "utf8").trim();
      if (raw.length >= 16) value = raw;
    }
  } catch { /* Non-fatal */ }
  cachedAmapKey = { value, checkedAt: now };
  return value;
}

type AmapAroundPoi = {
  id?: unknown;
  name?: unknown;
  type?: unknown;
  typecode?: unknown;
  address?: unknown;
  adname?: unknown;
  cityname?: unknown;
  pname?: unknown;
  location?: unknown;
};

async function fetchAmapNearbyEmployers(
  centerLon: number,
  centerLat: number,
  radiusMeters: number,
  amapKey: string,
  fetchImpl: GeocoderFetch,
  timeoutMs: number,
  onPartial: () => void,
): Promise<NearbyCompanyResult[]> {
  if (gcjOutOfChina(centerLon, centerLat)) return [];
  const gcjCenter = wgs84ToGcj02(centerLon, centerLat);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url =
    `https://restapi.amap.com/v3/place/around?key=${encodeURIComponent(amapKey)}`
    + `&location=${gcjCenter.longitude},${gcjCenter.latitude}`
    + `&types=${encodeURIComponent("170100|170200|170201|120100|120201")}`
    + `&radius=${Math.min(50_000, Math.max(500, radiusMeters))}`
    + `&sortrule=distance&offset=25&page=1&extensions=base`;

  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: REQUEST_HEADERS,
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("Amap unavailable");
    const payload = (await response.json()) as { status?: string; pois?: unknown[] } | null;
    if (payload?.status !== "1") throw new SyntaxError("Invalid Amap response");
    const pois = readNearbyRows<AmapAroundPoi>(payload.pois, poi => {
      const [lon, lat] = cleanText(poi.location).split(",");
      return Boolean(cleanText(poi.name)) && validPoiCoordinates(lon, lat);
    }, onPartial);

    const results: NearbyCompanyResult[] = [];
    for (let i = 0; i < pois.length; i++) {
      const poi = pois[i]!;
      const rawName = cleanText(poi.name);
      if (!rawName || rawName.length < 2) continue;
      if (LOW_SIGNAL_PROPERTY_PATTERN.test(rawName) || INFRASTRUCTURE_NOISE_PATTERN.test(rawName)) continue;
      const isExplicitCompany = EXPLICIT_COMPANY_NAME_PATTERN.test(rawName);
      if (!isExplicitCompany && NON_EMPLOYER_NAME_PATTERN.test(rawName)) continue;

      const locStr = cleanText(poi.location);
      const [gcjLonStr, gcjLatStr] = locStr.split(",");
      const gcjLon = Number(gcjLonStr);
      const gcjLat = Number(gcjLatStr);
      if (!Number.isFinite(gcjLon) || !Number.isFinite(gcjLat)) continue;

      const wgs = gcj02ToWgs84(gcjLon, gcjLat);
      const distanceMeters = haversineMeters(centerLon, centerLat, wgs.longitude, wgs.latitude);
      if (distanceMeters > radiusMeters * 1.15) continue;

      const typeCode = cleanText(poi.typecode);
      const isParkType = typeCode.startsWith("1201") || typeCode.startsWith("1202");
      const isResearch = RESEARCH_NAME_PATTERN.test(rawName);
      const isPark = (PARK_OR_BUILDING_PATTERN.test(rawName) || isParkType) && !/(?:有限公司|有限责任公司|股份有限公司|分公司|集团)/.test(rawName);
      const kind: NearbyCompanyKind = isPark ? "park" : isResearch ? "research" : "company";

      const adname = cleanText(poi.adname);
      const addr = typeof poi.address === "string" ? poi.address.trim() : "";
      const streetAddress = [adname, addr].filter(Boolean).join(" · ") || undefined;
      const displayContext = [cleanText(poi.pname), cleanText(poi.cityname), adname, addr].filter(Boolean).join(" ");
      const ownership = resolveOwnershipDisplay(rawName, kind, displayContext, streetAddress);
      const labels = deriveEmployerSearchLabels(rawName);

      results.push({
        id: `amap-${cleanText(poi.id) || i}`,
        name: rawName,
        shortName: labels.shortName,
        searchKeyword: labels.searchKeyword,
        kind,
        longitude: wgs.longitude,
        latitude: wgs.latitude,
        distanceMeters,
        ...(streetAddress ? { streetAddress } : {}),
        ...ownership,
        ownershipReason: ownership.ownershipReason.includes("OSM")
          ? "来自高德地图真实企业/园区 POI（已转换 WGS-84），控股性质尚未联网核对。"
          : ownership.ownershipReason,
        sourceTag: "amap-poi",
      });
    }
    return results;
  } finally {
    clearTimeout(timer);
  }
}

type AtlasReadOnlyHandle = {
  dbFile: string;
  db: import("node:sqlite").DatabaseSync;
  hasJobOwnerId: boolean;
  hasRunOwnerId: boolean;
  rtreeStmt?: import("node:sqlite").StatementSync;
  scanStmt: import("node:sqlite").StatementSync;
  ownerRtreeStmt?: import("node:sqlite").StatementSync;
  ownerScanStmt?: import("node:sqlite").StatementSync;
};
let cachedAtlasDb: AtlasReadOnlyHandle | null = null;
let atlasExitHookRegistered = false;

export function closeNearbyAtlasHandle(): void {
  if (!cachedAtlasDb) return;
  try { cachedAtlasDb.db.close(); } catch { /* ignore */ }
  cachedAtlasDb = null;
}

function normalizeNearbyOwnerScope(ownerId?: string): string {
  const trimmed = ownerId?.trim();
  if (!trimmed || trimmed === "local-owner") return "local";
  return trimmed;
}

async function getAtlasReadOnlyHandle(dbFile: string): Promise<AtlasReadOnlyHandle> {
  if (cachedAtlasDb && cachedAtlasDb.dbFile === dbFile) return cachedAtlasDb;
  closeNearbyAtlasHandle();
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbFile, { readOnly: true });
  db.exec("PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000; PRAGMA mmap_size=134217728;");
  const jobCols = (db.prepare("PRAGMA table_info(jobs)").all() as Array<{ name: string }>).map((col) => col.name);
  const runCols = (db.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>).map((col) => col.name);
  const hasJobOwnerId = jobCols.includes("owner_id");
  const hasRunOwnerId = runCols.includes("owner_id");
  const ownerClause = hasJobOwnerId
    ? "AND j.owner_id = ?"
    : hasRunOwnerId
      ? "AND EXISTS (SELECT 1 FROM job_listings jlist JOIN listings lst ON lst.id = jlist.listing_id WHERE jlist.job_id = j.id AND lst.source_id IN (SELECT source_id FROM runs WHERE owner_id = ?))"
      : "";
  let rtreeStmt: import("node:sqlite").StatementSync | undefined;
  let ownerRtreeStmt: import("node:sqlite").StatementSync | undefined;
  try {
    rtreeStmt = db.prepare(`
      SELECT loc.id AS locId, loc.latitude AS lat, loc.longitude AS lon, loc.document AS locDoc, comp.document AS compDoc
      FROM location_rtree r
      JOIN location_rtree_ids li ON li.rid = r.rid
      JOIN locations loc ON loc.id = li.location_id
      JOIN job_locations jl ON jl.location_id = loc.id
      JOIN jobs j ON j.id = jl.job_id
      JOIN companies comp ON comp.id = j.company_id
      WHERE r.max_lat >= ? AND r.min_lat <= ?
        AND r.max_lon >= ? AND r.min_lon <= ?
      GROUP BY loc.id, comp.id
      LIMIT 80
    `);
    if (ownerClause) {
      ownerRtreeStmt = db.prepare(`
        SELECT loc.id AS locId, loc.latitude AS lat, loc.longitude AS lon, loc.document AS locDoc, comp.document AS compDoc
        FROM location_rtree r
        JOIN location_rtree_ids li ON li.rid = r.rid
        JOIN locations loc ON loc.id = li.location_id
        JOIN job_locations jl ON jl.location_id = loc.id
        JOIN jobs j ON j.id = jl.job_id
        JOIN companies comp ON comp.id = j.company_id
        WHERE r.max_lat >= ? AND r.min_lat <= ?
          AND r.max_lon >= ? AND r.min_lon <= ?
          ${ownerClause}
        GROUP BY loc.id, comp.id
        LIMIT 80
      `);
    }
  } catch {
    rtreeStmt = undefined;
    ownerRtreeStmt = undefined;
  }
  const scanStmt = db.prepare(`
    SELECT loc.id AS locId, loc.latitude AS lat, loc.longitude AS lon, loc.document AS locDoc, comp.document AS compDoc
    FROM locations loc
    JOIN job_locations jl ON jl.location_id = loc.id
    JOIN jobs j ON j.id = jl.job_id
    JOIN companies comp ON comp.id = j.company_id
    WHERE loc.latitude BETWEEN ? AND ?
      AND loc.longitude BETWEEN ? AND ?
    GROUP BY loc.id, comp.id
    LIMIT 80
  `);
  const ownerScanStmt = ownerClause
    ? db.prepare(`
      SELECT loc.id AS locId, loc.latitude AS lat, loc.longitude AS lon, loc.document AS locDoc, comp.document AS compDoc
      FROM locations loc
      JOIN job_locations jl ON jl.location_id = loc.id
      JOIN jobs j ON j.id = jl.job_id
      JOIN companies comp ON comp.id = j.company_id
      WHERE loc.latitude BETWEEN ? AND ?
        AND loc.longitude BETWEEN ? AND ?
        ${ownerClause}
      GROUP BY loc.id, comp.id
      LIMIT 80
    `)
    : undefined;
  cachedAtlasDb = { dbFile, db, hasJobOwnerId, hasRunOwnerId, rtreeStmt, scanStmt, ownerRtreeStmt, ownerScanStmt };
  if (!atlasExitHookRegistered) {
    atlasExitHookRegistered = true;
    process.once("exit", closeNearbyAtlasHandle);
  }
  return cachedAtlasDb;
}

/** Explicit database diagnostics only. Raw rows have not passed the current office-decision projection. */
export async function fetchLocalIndexedNearbyEmployers(
  centerLon: number,
  centerLat: number,
  radiusMeters: number,
  options: { ownerId?: string; dbFile: string },
): Promise<NearbyCompanyResult[]> {
  try {
    const dbFile = options.dbFile;
    if (!existsSync(dbFile)) return [];
    const ownerScope = normalizeNearbyOwnerScope(options?.ownerId);
    const cosLat = Math.max(0.15, Math.cos((centerLat * Math.PI) / 180));
    const dLat = (radiusMeters * 1.15) / 111_320;
    const dLon = (radiusMeters * 1.15) / (111_320 * cosLat);
    let handle: AtlasReadOnlyHandle;
    try {
      handle = await getAtlasReadOnlyHandle(dbFile);
    } catch {
      cachedAtlasDb = null;
      return [];
    }
    const mustFilterOwner = handle.hasJobOwnerId || ownerScope !== "local";
    if (mustFilterOwner && !handle.ownerScanStmt && !handle.ownerRtreeStmt) {
      return [];
    }
    let rows: Array<{
      locId: string;
      lat: number;
      lon: number;
      locDoc: string;
      compDoc: string;
    }>;
    try {
      if (mustFilterOwner) {
        const stmt = handle.ownerRtreeStmt ?? handle.ownerScanStmt!;
        rows = stmt.all(centerLat - dLat, centerLat + dLat, centerLon - dLon, centerLon + dLon, ownerScope) as typeof rows;
      } else {
        const stmt = handle.rtreeStmt ?? handle.scanStmt;
        rows = stmt.all(centerLat - dLat, centerLat + dLat, centerLon - dLon, centerLon + dLon) as typeof rows;
      }
    } catch {
      try { handle.db.close(); } catch { /* ignore */ }
      if (cachedAtlasDb === handle) cachedAtlasDb = null;
      return [];
    }
    {

      const results: NearbyCompanyResult[] = [];
      for (const row of rows) {
        if (!Number.isFinite(row.lat) || !Number.isFinite(row.lon)) continue;
        const loc = JSON.parse(row.locDoc) as {
          precision?: string;
          streetAddress?: string;
          raw?: string;
          officeResolution?: { formattedAddress?: string; streetAddress?: string };
        };
        if (loc.precision === "city" || loc.precision === "region" || loc.precision === "country" || loc.precision === "unknown") {
          continue;
        }
        const comp = JSON.parse(row.compDoc) as { names?: string[] };
        const rawName = cleanText(comp.names?.[0]);
        if (!rawName || rawName.length < 2) continue;
        const distanceMeters = haversineMeters(centerLon, centerLat, row.lon, row.lat);
        if (distanceMeters > radiusMeters * 1.15) continue;

        const streetAddress = cleanText(loc.officeResolution?.streetAddress || loc.officeResolution?.formattedAddress || loc.streetAddress || loc.raw) || undefined;
        const kind: NearbyCompanyKind = RESEARCH_NAME_PATTERN.test(rawName) ? "research" : "company";
        const ownership = resolveOwnershipDisplay(rawName, kind, streetAddress ?? "", streetAddress);
        const labels = deriveEmployerSearchLabels(rawName);
        results.push({
          id: `atlas-${row.locId}`,
          name: rawName,
          shortName: labels.shortName,
          searchKeyword: labels.searchKeyword,
          kind,
          longitude: Number(row.lon.toFixed(6)),
          latitude: Number(row.lat.toFixed(6)),
          distanceMeters,
          ...(streetAddress ? { streetAddress } : {}),
          ...ownership,
          sourceTag: "atlas-index",
        });
      }
      return results;
    }
  } catch {
    return [];
  }
}

export function clearNearbyCompaniesCache(): void {
  nearbyCache.clear();
}

function inferStreetHintsFromNominatim(items: readonly unknown[]): NearbyStreetHints {
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const addr = (item as NominatimSearchItem).address;
    if (!addr || typeof addr !== "object") continue;
    const road = cleanText(addr.road) || cleanText(addr.pedestrian);
    const district = cleanText(addr.city_district) || cleanText(addr.district) || cleanText(addr.county);
    const city = cleanText(addr.city) || cleanText(addr.town) || cleanText(addr.state);
    const suburb = cleanText(addr.suburb) || cleanText(addr.neighbourhood) || cleanText(addr.quarter);
    if (road || suburb) {
      return {
        ...(road ? { road } : {}),
        ...(district ? { district } : {}),
        ...(city ? { city } : {}),
        ...(suburb ? { suburb } : {}),
      };
    }
  }
  return {};
}

/**
 * Discovers real surrounding employers, R&D centers, factories, and office parks around
 * a WGS-84 coordinate across all industries so Atlas surfaces nearby career targets everywhere.
 */
export async function discoverNearbyCompanies(
  longitude: number,
  latitude: number,
  options: {
    radiusMeters?: number;
    fetchImpl?: GeocoderFetch;
    timeoutMs?: number;
    bypassCache?: boolean;
    streetHints?: NearbyStreetHints;
    amapKey?: string;
    ownerId?: string;
  } = {},
): Promise<NearbyCompaniesResponse> {
  const radiusMeters = Math.max(500, Math.min(5_000, Math.round(options.radiusMeters ?? 2_500)));
  const ownerScope = normalizeNearbyOwnerScope(options.ownerId);
  const { road, suburb, district, city } = options.streetHints ?? {};
  const cacheKey = JSON.stringify([ownerScope, longitude, latitude, radiusMeters, road, suburb, district, city,
    Boolean(options.amapKey), Boolean(options.fetchImpl)]);
  const now = Date.now();

  if (!options.bypassCache) {
    const hit = nearbyCache.get(cacheKey);
    if (hit?.companies && hit.expiresAt > now) {
      return {
        ok: true,
        coverage: "complete",
        center: { longitude, latitude, radiusMeters },
        companies: hit.companies.map((entry) => ({
          ...entry,
          distanceMeters: haversineMeters(longitude, latitude, entry.longitude, entry.latitude),
        })),
        cached: true,
        source: "osm-nominatim",
      };
    }
  }

  // Reserving the entry before the first await also invalidates a previous in-flight scan.
  const entry: CacheEntry = { expiresAt: now + CACHE_TTL_MS };
  nearbyCache.delete(cacheKey);
  if (nearbyCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = nearbyCache.keys().next().value;
    if (oldest) nearbyCache.delete(oldest);
  }
  nearbyCache.set(cacheKey, entry);

  const transport = options.fetchImpl ?? (await getNetworkFetch());
  const timeoutMs = options.timeoutMs ?? 5_200;
  // Sequential fallback lookups share one budget below the client's 9.5s timeout.
  const deadline = now + (options.timeoutMs ?? 8_000);
  const cutoff = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
  const fetchImpl: GeocoderFetch = (url, init) => transport(url, {
    ...init, signal: init?.signal ? AbortSignal.any([init.signal, cutoff]) : cutoff,
  });
  const failedSources = new Set<NearbySource>();
  const failures = new Set<NonNullable<NearbyCompaniesResponse["failure"]>>();
  let completed = 0;
  async function query<T>(source: NearbySource | null, read: (onPartial: () => void) => Promise<T>, fallback: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new DOMException("Search deadline exceeded", "TimeoutError");
      const result = await Promise.race([
        read(() => { if (source) failedSources.add(source); }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new DOMException("Search timeout", "TimeoutError")), remaining);
        }),
      ]);
      if (source) completed++;
      return result;
    } catch (error) {
      if (source) {
        failedSources.add(source);
        const timeout = cutoff.aborted || (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name));
        failures.add(timeout ? "timeout" : error instanceof SyntaxError ? "format" : "request");
      }
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  }
  const viewbox = buildViewbox(longitude, latitude, radiusMeters);
  // Keep Nominatim concurrency low (<=3 terms) to avoid 429s; pair with Photon + OSM 0.6 raw map API.
  const terms = [
    "[office=company]",
    "[landuse=industrial]",
    "有限公司",
  ];

  const rawOsmPromise = query("osm", onPartial => fetchRawOsmElementsAndRoads(
    longitude,
    latitude,
    radiusMeters,
    fetchImpl,
    Math.min(timeoutMs, 3_800),
    options.streetHints?.road,
    onPartial,
  ), { osmItems: [], roadPoints: [] as OsmPoint[] });

  const photonPromise = query("photon", onPartial => fetchPhotonBoundedEmployers(
    longitude,
    latitude,
    radiusMeters,
    fetchImpl,
    Math.min(timeoutMs, 3_400),
    onPartial,
  ), []);

  const useNativeMapKit = !options.fetchImpl && process.platform === "darwin" && process.env.BETTERME_DISABLE_MAPKIT_GEO !== "1";

  const mapKitPromise = useNativeMapKit
    ? query("mapkit", onPartial => searchNearbyViaMacosMapKit(
        longitude, latitude, radiusMeters, Math.min(timeoutMs, 4_200), onPartial,
      ), [])
    : Promise.resolve([]);

  const initialWebPromise = (road || suburb)
    ? query("street-web", onPartial => discoverStreetEmployersViaWeb(
        {
          longitude,
          latitude,
          radiusMeters,
          road, district, city, suburb,
          roadPoints: [],
          useNativeMapKit,
        },
        fetchImpl,
        Math.min(timeoutMs, 3_800),
        onPartial,
      ), [])
    : null;

  const nominatim = (term: string, timeout = timeoutMs) =>
    query("nominatim", onPartial => queryNominatimBounded(term, viewbox, fetchImpl, timeout, onPartial), []);
  const [batches, rawOsm, photonItems, initialWebHits, mapKitPois] = await Promise.all([
    Promise.all(terms.map(term => nominatim(term))),
    rawOsmPromise,
    photonPromise,
    initialWebPromise ?? Promise.resolve([] as StreetWebEmployerCandidate[]),
    mapKitPromise,
  ]);

  const roadPoints = rawOsm.roadPoints;

  // Deduplicate raw OSM, Photon & Nominatim hits before parsing/sorting
  const merged = new Map<string, unknown>();
  for (const list of [...batches, rawOsm.osmItems, photonItems]) {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const rec = item as NominatimSearchItem;
      const key = `${cleanText(rec.osm_type)}:${String(rec.osm_id ?? rec.place_id ?? Math.random())}`;
      if (!merged.has(key)) merged.set(key, item);
    }
  }

  // Fallback to office towers ("大厦") when mapped employer density is still sparse
  const osmPreview = parseNearbyCompaniesFromNominatim([...merged.values()], longitude, latitude, radiusMeters);
  if (osmPreview.filter((entry) => entry.kind !== "park").length + mapKitPois.length < 6) {
    const towers = await nominatim("大厦", Math.min(timeoutMs, 3_200));
    for (const item of towers) {
      if (!item || typeof item !== "object") continue;
      const rec = item as NominatimSearchItem;
      const key = `${cleanText(rec.osm_type)}:${String(rec.osm_id ?? rec.place_id ?? Math.random())}`;
      if (!merged.has(key)) merged.set(key, item);
    }
  }

  let webHits = initialWebHits;
  if (!initialWebPromise && mapKitPois.length < 6) {
    let resolvedHints = inferStreetHintsFromNominatim([...merged.values()]);
    if (!resolvedHints.road && !resolvedHints.suburb) {
      const rev = await query(null, () => reverseGeocodeStreet(longitude, latitude, { fetchImpl, timeoutMs: 1_800 }), null);
      if (rev) {
        const primaryCity = rev.cityLabel.split("·").pop()?.trim() || rev.cityLabel;
        resolvedHints = {
          road: rev.road,
          district: rev.district,
          city: primaryCity,
          suburb: rev.subdistrict,
        };
      }
    }
    if (resolvedHints.road || resolvedHints.suburb) {
      webHits = await query("street-web", onPartial => discoverStreetEmployersViaWeb(
        {
          longitude,
          latitude,
          radiusMeters,
          road: resolvedHints.road,
          district: resolvedHints.district,
          city: resolvedHints.city,
          suburb: resolvedHints.suburb,
          roadPoints,
          useNativeMapKit,
        },
        fetchImpl,
        Math.min(timeoutMs, 3_600),
        onPartial,
      ), []);
    }
  }

  const mapKitCompanies: NearbyCompanyResult[] = [];
  for (let i = 0; i < mapKitPois.length; i++) {
    const poi = mapKitPois[i]!;
    const rawName = poi.name.trim();
    if (!rawName || rawName.length < 2) continue;
    if (LOW_SIGNAL_PROPERTY_PATTERN.test(rawName) || INFRASTRUCTURE_NOISE_PATTERN.test(rawName)) continue;
    const isExplicitCompany = EXPLICIT_COMPANY_NAME_PATTERN.test(rawName);
    const isResearch = RESEARCH_NAME_PATTERN.test(rawName);
    const isPark = PARK_OR_BUILDING_PATTERN.test(rawName) && !/(?:有限公司|有限责任公司|股份有限公司|分公司|集团)/.test(rawName);
    if (!isExplicitCompany && !isResearch && !isPark) continue;
    if (!isExplicitCompany && NON_EMPLOYER_NAME_PATTERN.test(rawName)) continue;

    const distanceMeters = haversineMeters(longitude, latitude, poi.longitude, poi.latitude);
    if (distanceMeters > radiusMeters * 1.15) continue;

    const kind: NearbyCompanyKind = isPark ? "park" : isResearch ? "research" : "company";
    const roadWithNum = poi.road && poi.houseNumber && !poi.road.includes(poi.houseNumber)
      ? `${poi.road}${poi.houseNumber}`
      : poi.road;
    const streetAddress = [poi.district, roadWithNum].filter(Boolean).join(" · ") || undefined;
    const ownership = resolveOwnershipDisplay(rawName, kind, poi.title || streetAddress || "", streetAddress);
    const labels = deriveEmployerSearchLabels(rawName);
    mapKitCompanies.push({
      id: `mk-${i}-${poi.longitude.toFixed(5)},${poi.latitude.toFixed(5)}`,
      name: rawName,
      shortName: labels.shortName,
      searchKeyword: labels.searchKeyword,
      kind,
      longitude: poi.longitude,
      latitude: poi.latitude,
      distanceMeters,
      ...(streetAddress ? { streetAddress } : {}),
      ...ownership,
      ownershipReason: ownership.ownershipReason.includes("OSM")
        ? "来自实测街道企业 POI（已校准 WGS-84 坐标），控股性质待进一步核对。"
        : ownership.ownershipReason,
      sourceTag: "mapkit-poi",
    });
  }

  const osmCompanies = parseNearbyCompaniesFromNominatim([...merged.values()], longitude, latitude, radiusMeters);
  const webCompanies = convertStreetWebCandidates(webHits, longitude, latitude, radiusMeters);
  // The workspace adds offices from its current, projected dataset. Never cache local rows here.
  let amapCompanies: NearbyCompanyResult[] = [];
  const nonParkCount =
    mapKitCompanies.filter((entry) => entry.kind !== "park").length
    + osmCompanies.filter((entry) => entry.kind !== "park").length
    + webCompanies.filter((entry) => entry.kind !== "park").length;
  const resolvedAmapKey = options.amapKey !== undefined
    ? options.amapKey.trim() || undefined
    : !options.fetchImpl
      ? resolveLocalAmapWebKey()
      : undefined;
  if (resolvedAmapKey && nonParkCount < 8 && !gcjOutOfChina(longitude, latitude)) {
    amapCompanies = await query("amap", onPartial => fetchAmapNearbyEmployers(
      longitude,
      latitude,
      radiusMeters,
      resolvedAmapKey,
      fetchImpl,
      Math.min(timeoutMs, 3_600),
      onPartial,
    ), []);
  }
  const companies = sortAndCompactNearbyCompanies([
    ...mapKitCompanies,
    ...amapCompanies,
    ...osmCompanies,
    ...webCompanies,
  ].filter(company => company.distanceMeters <= radiusMeters));

  const coverage = completed === 0 ? "unavailable" : failedSources.size ? "partial" : "complete";
  const failure: NearbyCompaniesResponse["failure"] =
    failures.has("timeout") ? "timeout" : failures.has("request") ? "request" : "format";
  if (nearbyCache.get(cacheKey) === entry) {
    if (coverage === "complete" && companies.length) entry.companies = companies;
    else nearbyCache.delete(cacheKey);
  }

  return {
    ok: coverage !== "unavailable",
    coverage,
    ...(coverage === "unavailable" ? { failure } : {}),
    ...(failedSources.size ? { failedSources: [...failedSources] } : {}),
    center: { longitude, latitude, radiusMeters },
    companies,
    cached: false,
    source: "osm-nominatim",
  };
}
