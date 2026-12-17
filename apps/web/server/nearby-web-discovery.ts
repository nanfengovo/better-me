import { geocodeAddressViaMacosMapKit } from "./macos-mapkit-geo";
import type { GeocoderFetch } from "./street-geocoder";

export type RawOsmEmployerItem = {
  osm_type: string;
  osm_id: string | number;
  lon: number;
  lat: number;
  name: string;
  display_name: string;
  category: string;
  type: string;
  address?: Record<string, string>;
};

export type OsmPoint = {
  longitude: number;
  latitude: number;
};

export type StreetWebEmployerCandidate = {
  id: string;
  name: string;
  streetAddress: string;
  houseNumber?: number;
  industrySummary?: string;
  longitude: number;
  latitude: number;
};

export type StreetWebEmployerMention = Omit<StreetWebEmployerCandidate, "longitude" | "latitude">;

type OsmRawElement = {
  type?: unknown;
  id?: unknown;
  lat?: unknown;
  lon?: unknown;
  nodes?: unknown;
  tags?: Record<string, unknown>;
};

const HIGHWAY_WAY_TAGS = new Set([
  "motorway",
  "trunk",
  "primary",
  "secondary",
  "tertiary",
  "unclassified",
  "residential",
  "service",
  "living_street",
  "pedestrian",
]);

const DIRECTORY_OR_PORTAL_PATTERN =
  /(?:爱企查|企查查|天眼查|企知道|顺企网|启信宝|水滴信用|11467|黄页|企业名录|供应商|批发商|企业单位名录|百度百科|维基百科|历史沿革|地名志|邮政编码|邮编查询|公交线路|招聘网|官网首页)$|企业信息查询平台|查企业_查老板|企业黄页/;

const STRICT_LISTING_DIR_PATTERN = /(?:黄页|企业名录|供应商\|批发商|企业单位名录|企业大全|百度百科|历史沿革|道路志)/;

const NON_EMPLOYER_SNIPPET_TITLE =
  /(?:小区|公寓|宿舍|住宅|新村|家园|菜场|农贸|便利店|药房|药店|诊所|小学|中学|幼儿园|公厕|快递驿站|菜鸟驿站|丰巢|洗车|美容美发|足浴|宾馆|民宿|网吧|烟酒.*批发部|餐厅$|装卸储运|货运码头|垃圾码头)/;

const PROSE_OR_HISTORY_FRAGMENT_PATTERN =
  /(?:^(?:[东南西北中前后左右]段)?[东南西北](?:起|至|接|抵|折|临|靠|连)|[东南西北](?:起|至|接|抵|折)[\u4e00-\u9fa5]{2,}|^(?:起于|止于|始于|终于|原名|曾名|曾用名|前身为?|历史上|改建为?|搬迁|旧址|原址|遗址|途经|北折|南折|东折|西折|其中|此外|毗邻|紧邻|邻近|靠近|对面)|(?:动迁|拆迁|停产|关闭|破产|已注销|已吊销))/;

const EMPLOYER_ALLOW_OVERRIDE =
  /(?:半导体|集成电路|微电子|芯片|晶圆|制造|工业|研发|研究院|研究所|实验室|生物医药|制药|医疗器械|光电|能源|材料|汽车|航天|航空|自动化|机器人|软件|信息技术|网络科技|人工智能|云计算|数据|电子|精密)/;

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function validPoiCoordinates(lon: unknown, lat: unknown): boolean {
  if ((typeof lon !== "number" && !cleanText(lon)) || (typeof lat !== "number" && !cleanText(lat))) return false;
  return Math.abs(Number(lon)) <= 180 && Math.abs(Number(lat)) <= 90;
}

/** Empty arrays are valid. Broken rows must not hide usable results or suggest a confirmed empty area. */
export function readNearbyRows<T>(value: unknown, valid: (item: T) => boolean, onPartial?: () => void): T[] {
  if (!Array.isArray(value)) throw new SyntaxError("Invalid nearby response");
  const rows = value.filter(item => item && typeof item === "object" && valid(item));
  if (rows.length !== value.length) {
    if (!rows.length) throw new SyntaxError("Invalid nearby rows");
    onPartial?.();
  }
  return rows;
}

export function stripRoadSuffix(road: string): string {
  return road
    .trim()
    .replace(/\s+\d+.*$/g, "")
    .replace(/(?:高架路|快速路|步行街)$/g, "")
    .trim();
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&ensp;/g, " ");
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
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

function buildCoreOsmBbox(lon: number, lat: number, maxMeters: number): string {
  const safeMeters = Math.max(350, Math.min(950, maxMeters));
  const dLat = safeMeters / 111_320;
  const cosLat = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
  const dLon = safeMeters / (111_320 * cosLat);
  return [
    (lon - dLon).toFixed(5),
    (lat - dLat).toFixed(5),
    (lon + dLon).toFixed(5),
    (lat + dLat).toFixed(5),
  ].join(",");
}

/**
 * Queries the OSM 0.6 raw map API inside a compact core box around `(lon, lat)`
 * so buildings/plants/offices/works missed by keyword search still surface along
 * with exact road polylines for street-level placement.
 */
export async function fetchRawOsmElementsAndRoads(
  lon: number,
  lat: number,
  radiusMeters: number,
  fetchImpl: GeocoderFetch,
  timeoutMs = 3_800,
  targetRoad?: string,
  onPartial?: () => void,
): Promise<{ osmItems: RawOsmEmployerItem[]; roadPoints: OsmPoint[] }> {
  const bbox = buildCoreOsmBbox(lon, lat, radiusMeters);
  const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${bbox}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      headers: {
        "User-Agent": "BetterMeJobAtlas/1.0 (+local-desktop)",
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("OSM unavailable");
    const payload = (await response.json()) as { elements?: unknown };
    const elements = readNearbyRows<OsmRawElement>(payload?.elements, el => el.id != null
      && (el.type === "node" ? validPoiCoordinates(el.lon, el.lat) : el.type === "way" || el.type === "relation"), onPartial);
    if (!elements.length) return { osmItems: [], roadPoints: [] };

    const nodesById = new Map<string, OsmPoint>();
    for (const el of elements) {
      if (el.type === "node" && el.id != null) {
        const elLon = Number(el.lon);
        const elLat = Number(el.lat);
        if (Number.isFinite(elLon) && Number.isFinite(elLat)) {
          nodesById.set(String(el.id), { longitude: elLon, latitude: elLat });
        }
      }
    }

    const osmItems: RawOsmEmployerItem[] = [];
    const roadPoints: OsmPoint[] = [];
    const roadStem = targetRoad ? stripRoadSuffix(targetRoad) : "";

    for (const el of elements) {
      const tags = el.tags;
      if (!tags || typeof tags !== "object") continue;

      const elType = cleanText(el.type);
      const wayNodes = Array.isArray(el.nodes) ? el.nodes : [];

      if (
        roadStem
        && elType === "way"
        && typeof tags.highway === "string"
        && HIGHWAY_WAY_TAGS.has(tags.highway)
        && typeof tags.name === "string"
        && tags.name.includes(roadStem)
      ) {
        for (const nid of wayNodes) {
          const pt = nodesById.get(String(nid));
          if (pt) roadPoints.push(pt);
        }
      }

      const name = cleanText(tags.name) || cleanText(tags["name:zh"]) || cleanText(tags["name:en"]) || cleanText(tags.operator);
      if (!name || name.length < 2) continue;

      const office = cleanText(tags.office);
      const building = cleanText(tags.building);
      const landuse = cleanText(tags.landuse);
      const manMade = cleanText(tags.man_made);
      const amenity = cleanText(tags.amenity);
      const industrial = cleanText(tags.industrial);

      let category = "";
      let osmTagType = "";
      if (office) {
        category = "office";
        osmTagType = office;
      } else if (manMade === "works") {
        category = "man_made";
        osmTagType = "works";
      } else if (amenity === "research_institute") {
        category = "amenity";
        osmTagType = "research_institute";
      } else if (industrial) {
        category = "landuse";
        osmTagType = "industrial";
      } else if (landuse === "industrial" || landuse === "commercial") {
        category = "landuse";
        osmTagType = landuse;
      } else if (building && building !== "apartments" && building !== "residential" && building !== "house" && building !== "dormitory") {
        category = "building";
        osmTagType = building;
      } else {
        continue;
      }

      let elLon = Number(el.lon);
      let elLat = Number(el.lat);
      if ((!Number.isFinite(elLon) || !Number.isFinite(elLat)) && wayNodes.length > 0) {
        let sumLon = 0;
        let sumLat = 0;
        let count = 0;
        for (const nid of wayNodes) {
          const pt = nodesById.get(String(nid));
          if (!pt) continue;
          sumLon += pt.longitude;
          sumLat += pt.latitude;
          count++;
        }
        if (count > 0) {
          elLon = sumLon / count;
          elLat = sumLat / count;
        }
      }
      if (!Number.isFinite(elLon) || !Number.isFinite(elLat)) continue;

      const roadAddr = cleanText(tags["addr:street"]);
      const houseNo = cleanText(tags["addr:housenumber"]);
      const address: Record<string, string> = {};
      if (roadAddr) address.road = roadAddr;
      if (houseNo) address.house_number = houseNo;
      if (cleanText(tags["addr:district"])) address.city_district = cleanText(tags["addr:district"]);

      osmItems.push({
        osm_type: elType || "osm",
        osm_id: (el.id as string | number) ?? name,
        lon: elLon,
        lat: elLat,
        name,
        display_name: [name, roadAddr && houseNo ? `${roadAddr}${houseNo}` : roadAddr].filter(Boolean).join(", "),
        category,
        type: osmTagType,
        ...(Object.keys(address).length > 0 ? { address } : {}),
      });
    }

    return { osmItems, roadPoints };
  } finally {
    clearTimeout(timer);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanCompanyCandidateName(raw: string): string {
  return raw
    .trim()
    .replace(/^[【[]+|[】\]]+$/g, "")
    .replace(/^(?:关于|走进|参观|招聘|欢迎|位於|位于|坐落于|地址|在|包括|有包括|以及|其中|系|由)/, "")
    .replace(/\s*[-_|–—]\s*(?:爱企查|企查查|天眼查|企知道|顺企网|启信宝|百度百科|官网|简介|招聘|工商信息|信用信息).*$/i, "")
    .replace(/_【[^】]*】.*$/i, "")
    .replace(/[（(][^）)]{14,}[）)]$/g, "")
    .trim();
}

function extractIndustryCue(snippet: string): string | undefined {
  const match = snippet.match(/(?:一般项目|经营范围|主营|专注于?|所属行业为?|主要从事)[:：]?\s*([^。；\n]{4,38})/);
  if (!match?.[1]) return undefined;
  return match[1].replace(/[，、,;；]+$/, "").trim();
}

/**
 * Extracts verified corporate registrations with explicit street house numbers from
 * public search snippets, strictly rejecting encyclopedia/history/prose clauses.
 */
export function extractDuckDuckGoStreetEmployerMentions(
  html: string,
  hints: {
    road?: string;
    suburb?: string;
    district?: string;
    city?: string;
  },
): StreetWebEmployerMention[] {
  const blocks = html.split(/class="result\s+results_links/i).slice(1, 20);
  if (blocks.length === 0) return [];

  const roadStem = hints.road ? stripRoadSuffix(hints.road) : "";
  const suburbStem = hints.suburb ? stripRoadSuffix(hints.suburb) : "";
  // Require an explicit street house number or building code rather than loose road mentions in history articles.
  const roadRegex = roadStem
    ? new RegExp(`${escapeRegExp(roadStem)}\\s*(?:(\\d{1,5})\\s*(?:号|弄)|([A-Za-z0-9-]+栋))`, "u")
    : null;
  const candidates: StreetWebEmployerMention[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    const titleRaw = block.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? "";
    const snippetRaw =
      block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i)?.[1]
      ?? block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/span>/i)?.[1]
      ?? "";
    const title = stripTags(titleRaw);
    const snippet = stripTags(snippetRaw);
    if (!title && !snippet) continue;
    if (STRICT_LISTING_DIR_PATTERN.test(title)) continue;
    if (DIRECTORY_OR_PORTAL_PATTERN.test(title) && !roadRegex?.test(snippet)) continue;

    const combined = `${title} ${snippet}`;
    let matchedAddress = "";
    let houseNumber: number | undefined;

    if (roadRegex) {
      const roadMatch = combined.match(roadRegex);
      if (roadMatch) {
        houseNumber = roadMatch[1] ? Number(roadMatch[1]) : undefined;
        const bldg = roadMatch[2]?.trim();
        matchedAddress = [
          hints.district,
          houseNumber ? `${roadStem}${houseNumber}号` : bldg ? `${roadStem}${bldg}` : "",
        ].filter(Boolean).join(" · ");
      }
    }

    if (!matchedAddress && suburbStem && suburbStem.length >= 2) {
      const parkAddrMatch = combined.match(
        new RegExp(`(?:位于|注册地址[:：]?|办公地址[:：]?|坐落于)[^，。；]{0,16}(${escapeRegExp(suburbStem)}[^，。；]{0,16}(?:\\d+号|[A-Za-z0-9-]+栋|大厦))`),
      );
      if (parkAddrMatch?.[1]) {
        matchedAddress = [hints.district, parkAddrMatch[1].trim()].filter(Boolean).join(" · ");
      }
    }

    if (!matchedAddress) continue;

    // Anchor entity extraction cleanly after start/punctuation so preceding prose clauses ("西段南起...") never attach.
    const snippetEntityMatch = snippet.match(
      /(?:^|[，。；：、\s]|(?:位于|坐落于|是|系|由))([\u4e00-\u9fa5A-Za-z0-9（）()·]{3,28}(?:有限责任公司|股份有限公司|有限公司|研究院|研究所|实验室|创新中心))(?:[，,。；]|\s|成立于|位于|注册|是)/,
    );
    const titlePrefix = cleanCompanyCandidateName(title.split(/\s*[|｜\-–—_]\s*/)[0] ?? "");
    const rawName = cleanCompanyCandidateName(snippetEntityMatch?.[1] || titlePrefix);
    if (!rawName || rawName.length < 3 || rawName.length > 34) continue;
    if (/^[（()）]/.test(rawName)) continue;
    if (PROSE_OR_HISTORY_FRAGMENT_PATTERN.test(rawName)) continue;
    if (/(?:有哪些公司|有哪些企业|有什么公司|什么公司|怎么样|好不好|在哪里|在哪儿|怎么走|推荐$|历史|沿革|百科)/.test(rawName)) continue;
    if (rawName.replace(/（[^）]*）|\([^)]*\)|有限责任公司|股份有限公司|有限公司|分公司|公司/g, "").trim().length < 2) continue;
    if (DIRECTORY_OR_PORTAL_PATTERN.test(rawName)) continue;
    if (NON_EMPLOYER_SNIPPET_TITLE.test(rawName) && !EMPLOYER_ALLOW_OVERRIDE.test(rawName)) continue;
    if (!/(?:有限公司|有限责任公司|股份有限公司|分公司|集团|研究院|研究所|创新中心|实验室)/.test(rawName)) {
      continue;
    }

    const dedupeKey = rawName.toLowerCase().replace(/[\s()（）·\-_.]+/g, "");
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    candidates.push({
      id: `streetweb-${dedupeKey.slice(0, 24)}`,
      name: rawName,
      streetAddress: matchedAddress,
      ...(Number.isFinite(houseNumber) ? { houseNumber } : {}),
      ...(extractIndustryCue(snippet) ? { industrySummary: extractIndustryCue(snippet) } : {}),
    });
  }

  return candidates;
}

/**
 * Parses DuckDuckGo street employer mentions and places them ONLY onto verified nearby
 * road polyline segments within the local corridor; never fabricates spiral coordinates
 * around the user's location when road geometry is absent.
 */
export function parseDuckDuckGoStreetResults(
  html: string,
  hints: {
    road?: string;
    suburb?: string;
    district?: string;
    city?: string;
  },
  centerLon: number,
  centerLat: number,
  roadPoints: readonly OsmPoint[],
): StreetWebEmployerCandidate[] {
  const mentions = extractDuckDuckGoStreetEmployerMentions(html, hints);
  if (mentions.length === 0) return [];

  // Filter to road vertices genuinely near the search center (<= 600m) and never synthesize spiral offsets.
  const localRoadPts = roadPoints
    .filter((pt) => haversineMeters(centerLon, centerLat, pt.longitude, pt.latitude) <= 600)
    .sort((a, b) => a.longitude - b.longitude || a.latitude - b.latitude);

  if (localRoadPts.length < 2) {
    return [];
  }

  return mentions.map((cand, index) => {
    const ratio = mentions.length === 1 ? 0.5 : (index + 1) / (mentions.length + 1);
    const ptIdx = Math.min(localRoadPts.length - 1, Math.max(0, Math.floor(ratio * (localRoadPts.length - 1))));
    const base = localRoadPts[ptIdx]!;
    const latOffset = (((index % 2 === 0 ? 1 : -1) * 14) / 111_320);
    return {
      ...cand,
      longitude: Number(base.longitude.toFixed(6)),
      latitude: Number((base.latitude + latOffset).toFixed(6)),
    };
  });
}

async function geocodeMentionCoordinate(
  mention: StreetWebEmployerMention,
  hints: { city?: string; district?: string; road?: string },
  fetchImpl: GeocoderFetch,
  useNativeMapKit: boolean,
  timeoutMs: number,
): Promise<{ longitude: number; latitude: number } | null> {
  const addrPart = mention.streetAddress.split("·").pop()?.trim() || mention.streetAddress;
  const fullAddress = [hints.city, hints.district, addrPart].filter(Boolean).join("");

  if (useNativeMapKit) {
    const byName = await geocodeAddressViaMacosMapKit(
      [hints.city, hints.district, mention.name].filter(Boolean).join(""),
      Math.min(2_400, timeoutMs),
    );
    if (byName) {
      return { longitude: byName.longitude, latitude: byName.latitude };
    }
    const byAddr = await geocodeAddressViaMacosMapKit(fullAddress, Math.min(2_400, timeoutMs));
    if (byAddr) {
      return { longitude: byAddr.longitude, latitude: byAddr.latitude };
    }
  }

  // Cross-platform structured Nominatim lookup requiring house_number or building-level rank
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(2_200, timeoutMs));
  try {
    const url =
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(fullAddress)}` +
      `&format=jsonv2&addressdetails=1&limit=3&accept-language=zh-CN`;
    const res = await fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": "BetterMeJobAtlas/1.0" },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error("Address lookup unavailable");
    const items = (await res.json()) as Array<{
      lon?: unknown;
      lat?: unknown;
      category?: unknown;
      place_rank?: unknown;
      address?: Record<string, unknown>;
    }>;
    if (!Array.isArray(items)) throw new SyntaxError("Invalid address response");
    for (const item of items) {
      const lon = Number(item?.lon);
      const lat = Number(item?.lat);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      const cat = cleanText(item?.category).toLowerCase();
      const rank = Number(item?.place_rank ?? 0);
      const hasHouseNo = Boolean(cleanText(item?.address?.house_number));
      // Never accept a bare highway centerline (place_rank 26 without house_number) as an exact company address!
      if (cat === "highway" && !hasHouseNo) continue;
      if (rank < 28 && !hasHouseNo) continue;
      return { longitude: Number(lon.toFixed(6)), latitude: Number(lat.toFixed(6)) };
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let ddgCooldownUntil = 0;

/**
 * Fetches OSM entities via Komoot Photon without Nominatim's strict per-IP QPS cap
 * so broader manufacturing, park, and R&D campuses within `radiusMeters` stay covered.
 */
export async function fetchPhotonBoundedEmployers(
  lon: number,
  lat: number,
  radiusMeters: number,
  fetchImpl: GeocoderFetch,
  timeoutMs = 3_200,
  onPartial?: () => void,
): Promise<RawOsmEmployerItem[]> {
  const dLat = radiusMeters / 111_320;
  const cosLat = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
  const dLon = radiusMeters / (111_320 * cosLat);
  const bbox = [
    Math.max(-180, lon - dLon).toFixed(5),
    Math.max(-85, lat - dLat).toFixed(5),
    Math.min(180, lon + dLon).toFixed(5),
    Math.min(85, lat + dLat).toFixed(5),
  ].join(",");

  const terms = ["公司", "工业"];
  const results: RawOsmEmployerItem[] = [];
  const failures: unknown[] = [];

  await Promise.all(
    terms.map(async (q) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const url =
          `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}` +
          `&lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lon))}` +
          `&bbox=${encodeURIComponent(bbox)}&limit=25`;
        const res = await fetchImpl(url, {
          headers: { Accept: "application/json", "User-Agent": "BetterMeJobAtlas/1.0" },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error("Photon unavailable");
        const payload = (await res.json()) as { features?: unknown[] };
        type Feature = { geometry: { coordinates: unknown[] }; properties?: Record<string, unknown> };
        const features = readNearbyRows<Feature>(payload?.features, feat => {
          const coords = feat.geometry?.coordinates;
          return Array.isArray(coords) && validPoiCoordinates(coords[0], coords[1]);
        }, onPartial);
        for (const feat of features) {
          const pLon = Number(feat.geometry.coordinates[0]);
          const pLat = Number(feat.geometry.coordinates[1]);
          const props = feat.properties ?? {};
          const name = cleanText(props.name);
          if (!name || name.length < 2) continue;
          const category = cleanText(props.osm_key) || "office";
          const osmType = cleanText(props.osm_value) || "company";
          const addr: Record<string, string> = {};
          if (cleanText(props.district)) addr.city_district = cleanText(props.district);
          if (cleanText(props.street)) addr.road = cleanText(props.street);
          const rawPhotonOsmType = cleanText(props.osm_type).toUpperCase();
          const osmTypeNormalized = rawPhotonOsmType === "W"
            ? "way"
            : rawPhotonOsmType === "N"
              ? "node"
              : rawPhotonOsmType === "R"
                ? "relation"
                : rawPhotonOsmType.toLowerCase() || "pho";
          results.push({
            osm_type: osmTypeNormalized,
            osm_id: (props.osm_id as string | number) ?? name,
            lon: pLon,
            lat: pLat,
            name,
            display_name: [name, addr.road, addr.city_district].filter(Boolean).join(", "),
            category,
            type: osmType,
            ...(Object.keys(addr).length > 0 ? { address: addr } : {}),
          });
        }
      } catch (error) {
        failures.push(error);
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  if (failures.length === terms.length && !results.length) throw failures[0];
  if (failures.length) onPartial?.();
  return results;
}

/**
 * Discovers unmapped street-corridor employers and geocodes each candidate's disclosed
 * address to a verified coordinate within `radiusMeters` (never fabricating map pins).
 */
export async function discoverStreetEmployersViaWeb(
  params: {
    longitude: number;
    latitude: number;
    radiusMeters?: number;
    road?: string;
    district?: string;
    city?: string;
    suburb?: string;
    roadPoints: readonly OsmPoint[];
    useNativeMapKit?: boolean;
  },
  fetchImpl: GeocoderFetch,
  timeoutMs = 3_600,
  onPartial?: () => void,
): Promise<StreetWebEmployerCandidate[]> {
  if (Date.now() < ddgCooldownUntil) throw new Error("Street search rate limited");
  const roadStem = params.road ? stripRoadSuffix(params.road) : "";
  const city = cleanText(params.city).replace(/市$/, "");
  const district = cleanText(params.district);
  const suburb = cleanText(params.suburb);
  if (!roadStem && !suburb) return [];

  const q = roadStem
    ? [city, district, roadStem, "有限公司", "企业"].filter(Boolean).join(" ")
    : [city, suburb, "企业", "研发", "制造"].filter(Boolean).join(" ");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "zh-CN,zh;q=0.9",
      },
      signal: controller.signal,
    });
    if (res.status === 202 || res.status === 429) {
      ddgCooldownUntil = Date.now() + 90_000;
      throw new Error("Street search rate limited");
    }
    if (!res.ok) throw new Error("Street search unavailable");
    const html = await res.text();
    if (!/result__(?:a|body|snippet)|no-results|no results found/i.test(html)) throw new SyntaxError("Invalid street search response");

    const mentions = extractDuckDuckGoStreetEmployerMentions(html, {
      road: roadStem,
      suburb,
      district,
      city,
    }).slice(0, 8);
    if (mentions.length === 0) return [];

    const maxRadius = (params.radiusMeters ?? 2_500) * 1.15;
    const geocoded = await Promise.allSettled(
      mentions.map(async (mention): Promise<StreetWebEmployerCandidate | null> => {
        const coord = await geocodeMentionCoordinate(
          mention,
          { city: params.city || city, district, road: roadStem },
          fetchImpl,
          Boolean(params.useNativeMapKit),
          timeoutMs,
        );
        if (!coord) return null;
        if (haversineMeters(params.longitude, params.latitude, coord.longitude, coord.latitude) > maxRadius) {
          return null;
        }
        return {
          ...mention,
          longitude: coord.longitude,
          latitude: coord.latitude,
        };
      }),
    );

    if (geocoded.every(item => item.status === "rejected")) throw new Error("Address lookup unavailable");
    if (geocoded.some(item => item.status === "rejected")) onPartial?.();
    return geocoded.flatMap(item => item.status === "fulfilled" && item.value ? [item.value] : []);
  } finally {
    clearTimeout(timer);
  }
}
