import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import {
  DOMESTIC_METRO_STATIONS,
  haversineKm,
  quantizeOriginGrid100m,
  type Wgs84Coordinate,
} from "@better-me/opportunities";
import { resolveJobAtlasCacheFile } from "./job-atlas-paths";
import { getNetworkFetch } from "./network-proxy";

export const LivingAmenityCategorySchema = z.enum([
  "transit",
  "dining",
  "groceries",
  "fitnessPark",
  "medical",
]);
export type LivingAmenityCategory = z.infer<typeof LivingAmenityCategorySchema>;

export const LivingAmenityItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: LivingAmenityCategorySchema,
  subLabel: z.string().min(1),
  distanceMeters: z.number().finite().nonnegative(),
  longitude: z.number().finite(),
  latitude: z.number().finite(),
}).strict();
export type LivingAmenityItem = z.infer<typeof LivingAmenityItemSchema>;

export const EnvironmentRiskKindSchema = z.enum([
  "highway",
  "railway",
  "substation",
  "construction",
]);
export type EnvironmentRiskKind = z.infer<typeof EnvironmentRiskKindSchema>;

export const EnvironmentRiskSignalSchema = z.object({
  id: z.string().min(1),
  kind: EnvironmentRiskKindSchema,
  distanceMeters: z.number().finite().nonnegative(),
  name: z.string().optional(),
  note: z.string().min(1),
}).strict();
export type EnvironmentRiskSignal = z.infer<typeof EnvironmentRiskSignalSchema>;

export const LivingAmenitiesResponseSchema = z.object({
  ok: z.literal(true),
  center: z.object({
    longitude: z.number().finite(),
    latitude: z.number().finite(),
    radiusMeters: z.number().finite(),
    gridKey: z.string().min(1),
  }).strict(),
  counts: z.object({
    transit: z.number().int().nonnegative(),
    dining: z.number().int().nonnegative(),
    groceries: z.number().int().nonnegative(),
    fitnessPark: z.number().int().nonnegative(),
    medical: z.number().int().nonnegative(),
  }).strict(),
  nearestMetro: z.object({
    name: z.string().min(1),
    distanceMeters: z.number().finite().nonnegative(),
  }).strict().optional(),
  highlights: z.array(LivingAmenityItemSchema),
  envSignals: z.array(EnvironmentRiskSignalSchema),
  provider: z.enum(["amap+osm", "osm-overpass", "offline-metro-only"]),
  attribution: z.string().min(1),
  cached: z.boolean(),
  warnings: z.array(z.string()),
}).strict();
export type LivingAmenitiesResponse = z.infer<typeof LivingAmenitiesResponseSchema>;

export type LivingAmenitiesDeps = {
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  dataDirectory?: string;
  now?: () => number;
  disableCache?: boolean;
  forceRefresh?: boolean;
};

type CacheEntry = {
  updatedAt: number;
  payload: Omit<LivingAmenitiesResponse, "cached">;
};

type OverpassElement = {
  type?: unknown;
  id?: unknown;
  lat?: unknown;
  lon?: unknown;
  center?: { lat?: unknown; lon?: unknown };
  geometry?: Array<{ lat?: unknown; lon?: unknown }>;
  tags?: Record<string, unknown>;
};

const CACHE_FILENAME = "living-amenities-cache.json";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const OVERPASS_TIMEOUT_MS = 4_500;
const RISK_RADIUS_METERS = 220;
const MAX_HIGHLIGHTS = 30;

const memoryCacheByFile = new Map<string, Record<string, CacheEntry>>();

function resolveAmenitiesCachePath(dataDirectory?: string): string {
  const customDir = dataDirectory?.trim();
  return resolveJobAtlasCacheFile(
    CACHE_FILENAME,
    customDir ? { env: { ...process.env, BETTERME_JOB_DATA_DIR: customDir } } : undefined,
  );
}

function readAmenitiesCache(cacheFile: string): Record<string, CacheEntry> {
  const existing = memoryCacheByFile.get(cacheFile);
  if (existing) return existing;
  try {
    if (existsSync(cacheFile)) {
      const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const loaded = parsed as Record<string, CacheEntry>;
        memoryCacheByFile.set(cacheFile, loaded);
        return loaded;
      }
    }
  } catch {
    // Ignore unreadable cache files.
  }
  const empty: Record<string, CacheEntry> = {};
  memoryCacheByFile.set(cacheFile, empty);
  return empty;
}

const amenitiesCacheWriteQueue = new Map<string, Promise<void>>();

function writeAmenitiesCache(cacheFile: string, cache: Record<string, CacheEntry>): void {
  const entries = Object.entries(cache);
  const trimmed = entries.length > MAX_CACHE_ENTRIES
    ? Object.fromEntries(entries.slice(entries.length - MAX_CACHE_ENTRIES))
    : cache;
  memoryCacheByFile.set(cacheFile, trimmed);
  const payload = JSON.stringify(trimmed);
  const prev = amenitiesCacheWriteQueue.get(cacheFile) ?? Promise.resolve();
  const next = prev
    .then(async () => {
      const tmpFile = `${cacheFile}.${process.pid}.${randomUUID()}.tmp`;
      await mkdir(dirname(cacheFile), { recursive: true, mode: 0o700 });
      try {
        await writeFile(tmpFile, payload, { encoding: "utf8", mode: 0o600 });
        await rename(tmpFile, cacheFile);
      } catch (error) {
        await rm(tmpFile, { force: true }).catch(() => undefined);
        throw error;
      }
    })
    .catch(() => {
      // Cache persistence is best-effort.
    });
  amenitiesCacheWriteQueue.set(cacheFile, next);
}

function cleanTag(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function extractElementCoord(el: OverpassElement): { latitude: number; longitude: number } | null {
  const lat = Number(el.lat ?? el.center?.lat ?? el.geometry?.[0]?.lat);
  const lon = Number(el.lon ?? el.center?.lon ?? el.geometry?.[0]?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { latitude: lat, longitude: lon };
}

function closestElementDistanceMeters(
  center: Wgs84Coordinate,
  el: OverpassElement,
): { distanceMeters: number; latitude: number; longitude: number } | null {
  const points: Array<{ latitude: number; longitude: number }> = [];
  const main = extractElementCoord(el);
  if (main) points.push(main);
  if (Array.isArray(el.geometry)) {
    for (const pt of el.geometry) {
      const pLat = Number(pt?.lat);
      const pLon = Number(pt?.lon);
      if (Number.isFinite(pLat) && Number.isFinite(pLon) && pLat >= -90 && pLat <= 90 && pLon >= -180 && pLon <= 180) {
        points.push({ latitude: pLat, longitude: pLon });
      }
    }
  }
  if (points.length === 0) return null;

  let bestDist = Infinity;
  let bestPoint = points[0]!;
  for (const pt of points) {
    const km = haversineKm(center, { ...pt, coordinateSystem: "WGS84" });
    if (km === undefined) continue;
    const m = Math.round(km * 1000);
    if (m < bestDist) {
      bestDist = m;
      bestPoint = pt;
    }
  }
  if (!Number.isFinite(bestDist)) return null;
  return { distanceMeters: bestDist, latitude: bestPoint.latitude, longitude: bestPoint.longitude };
}

function buildOverpassQuery(lat: number, lon: number, radiusMeters: number): string {
  const center = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  return [
    "[out:json][timeout:4];",
    "(",
    `  node["railway"~"^(station|subway_entrance)$"](around:${radiusMeters},${center});`,
    `  node["highway"="bus_stop"](around:${radiusMeters},${center});`,
    `  nwr["amenity"~"^(restaurant|fast_food|cafe|supermarket|marketplace|hospital|clinic|pharmacy)$"](around:${radiusMeters},${center});`,
    `  nwr["shop"~"^(supermarket|convenience|mall)$"](around:${radiusMeters},${center});`,
    `  nwr["leisure"~"^(park|fitness_centre)$"](around:${radiusMeters},${center});`,
    `  way["highway"~"^(motorway|trunk)$"](around:${RISK_RADIUS_METERS},${center});`,
    `  way["railway"~"^(rail|light_rail)$"](around:${RISK_RADIUS_METERS},${center});`,
    `  nwr["power"="substation"](around:${RISK_RADIUS_METERS},${center});`,
    `  nwr["landuse"="construction"](around:${RISK_RADIUS_METERS},${center});`,
    ");",
    "out center tags 180;",
  ].join("\n");
}

function classifyRiskSignal(
  tags: Record<string, unknown>,
  distanceMeters: number,
  id: string,
): EnvironmentRiskSignal | null {
  if (distanceMeters > RISK_RADIUS_METERS) return null;
  const highway = cleanTag(tags.highway);
  const railway = cleanTag(tags.railway);
  const power = cleanTag(tags.power);
  const landuse = cleanTag(tags.landuse);
  const name = cleanTag(tags.name) || cleanTag(tags.ref) || undefined;

  if (highway === "motorway" || highway === "trunk") {
    return {
      id,
      kind: "highway",
      distanceMeters,
      ...(name ? { name } : {}),
      note: `距主干道/高架约 ${distanceMeters}m，实地看房建议关窗核验噪音`,
    };
  }
  if (railway === "rail" || railway === "light_rail") {
    return {
      id,
      kind: "railway",
      distanceMeters,
      ...(name ? { name } : {}),
      note: `距铁路/轻轨线路约 ${distanceMeters}m，建议现场评估早晚班次声响`,
    };
  }
  if (power === "substation") {
    return {
      id,
      kind: "substation",
      distanceMeters,
      ...(name ? { name } : {}),
      note: `距变电站设施约 ${distanceMeters}m，已标注客观距离供实地核对`,
    };
  }
  if (landuse === "construction") {
    return {
      id,
      kind: "construction",
      distanceMeters,
      ...(name ? { name } : {}),
      note: `距在建施工地块约 ${distanceMeters}m，建议现场确认施工时段与周期`,
    };
  }
  return null;
}

function classifyPoi(
  tags: Record<string, unknown>,
): { category: LivingAmenityCategory; subLabel: string; isMetro: boolean } | null {
  const railway = cleanTag(tags.railway);
  const highway = cleanTag(tags.highway);
  const station = cleanTag(tags.station);
  const subway = cleanTag(tags.subway);
  const amenity = cleanTag(tags.amenity);
  const shop = cleanTag(tags.shop);
  const leisure = cleanTag(tags.leisure);

  if (railway === "station" || railway === "subway_entrance" || station === "subway" || subway === "yes") {
    return {
      category: "transit",
      subLabel: railway === "subway_entrance" ? "地铁出入口" : "地铁/轨道站",
      isMetro: true,
    };
  }
  if (highway === "bus_stop") {
    return {
      category: "transit",
      subLabel: "公交站",
      isMetro: false,
    };
  }
  if (amenity === "hospital" || amenity === "clinic" || amenity === "pharmacy") {
    return {
      category: "medical",
      subLabel: amenity === "hospital" ? "医院" : amenity === "clinic" ? "诊所" : "药房",
      isMetro: false,
    };
  }
  if (amenity === "supermarket" || amenity === "marketplace" || shop === "supermarket" || shop === "convenience" || shop === "mall") {
    const labelMap: Record<string, string> = {
      supermarket: "商超",
      marketplace: "菜场 / 市集",
      convenience: "便利店",
      mall: "购物中心",
    };
    return {
      category: "groceries",
      subLabel: labelMap[amenity || shop] ?? "生活商超",
      isMetro: false,
    };
  }
  if (leisure === "park" || leisure === "fitness_centre") {
    return {
      category: "fitnessPark",
      subLabel: leisure === "park" ? "公园绿地" : "健身场馆",
      isMetro: false,
    };
  }
  if (amenity === "restaurant" || amenity === "fast_food" || amenity === "cafe") {
    return {
      category: "dining",
      subLabel: amenity === "cafe" ? "咖啡馆" : amenity === "fast_food" ? "简餐快餐" : "餐饮",
      isMetro: false,
    };
  }
  return null;
}

function findCuratedNearbyMetros(
  center: Wgs84Coordinate,
  maxRadiusMeters = 2_500,
): Array<{ id: string; name: string; distanceMeters: number; longitude: number; latitude: number }> {
  const hits: Array<{ id: string; name: string; distanceMeters: number; longitude: number; latitude: number }> = [];
  for (const station of DOMESTIC_METRO_STATIONS) {
    if (Math.abs(station.latitude - center.latitude) > 0.04 || Math.abs(station.longitude - center.longitude) > 0.04) {
      continue;
    }
    const km = haversineKm(center, {
      latitude: station.latitude,
      longitude: station.longitude,
      coordinateSystem: "WGS84",
    });
    if (km === undefined) continue;
    const distanceMeters = Math.round(km * 1000);
    if (distanceMeters <= maxRadiusMeters) {
      hits.push({
        id: `metro:${station.id}`,
        name: `${station.name}站`,
        distanceMeters,
        longitude: station.longitude,
        latitude: station.latitude,
      });
    }
  }
  hits.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return hits;
}

/**
 * Queries 300m-1500m living amenities and factual 220m infrastructure/noise signals
 * around a 100m-quantized coordinate using OSM Overpass with offline metro fallback.
 */
export async function queryLivingAmenities(
  lon: number,
  lat: number,
  radiusMeters?: number,
  deps: LivingAmenitiesDeps = {},
): Promise<LivingAmenitiesResponse> {
  if (
    !Number.isFinite(lon) ||
    !Number.isFinite(lat) ||
    lon < -180 ||
    lon > 180 ||
    lat < -90 ||
    lat > 90 ||
    (Math.abs(lon) < 1e-6 && Math.abs(lat) < 1e-6)
  ) {
    throw new Error("经纬度参数无效。");
  }

  const clampedRadius = radiusMeters !== undefined && Number.isFinite(radiusMeters)
    ? Math.max(300, Math.min(1500, Math.round(radiusMeters)))
    : 800;

  const now = deps.now ?? Date.now;
  const nowMs = now();
  const { gridKey, snapped } = quantizeOriginGrid100m({
    longitude: lon,
    latitude: lat,
    coordinateSystem: "WGS84",
  });

  const cacheFile = resolveAmenitiesCachePath(deps.dataDirectory);
  const cacheKey = `${gridKey}|${clampedRadius}`;
  const cache = deps.disableCache ? {} : readAmenitiesCache(cacheFile);

  if (!deps.disableCache && !deps.forceRefresh) {
    const cached = cache[cacheKey];
    if (cached && nowMs - cached.updatedAt >= 0 && nowMs - cached.updatedAt < CACHE_TTL_MS) {
      const parsed = LivingAmenitiesResponseSchema.safeParse({
        ...cached.payload,
        cached: true,
      });
      if (parsed.success) return parsed.data;
    }
  }

  const fetcher = deps.fetch ?? await getNetworkFetch();
  const counts: LivingAmenitiesResponse["counts"] = {
    transit: 0,
    dining: 0,
    groceries: 0,
    fitnessPark: 0,
    medical: 0,
  };
  const warnings: string[] = [];
  const items: LivingAmenityItem[] = [];
  const seenPoiKeys = new Set<string>();
  const riskByKey = new Map<string, EnvironmentRiskSignal>();
  let nearestMetro: { name: string; distanceMeters: number } | undefined;
  let overpassSucceeded = false;

  try {
    const query = buildOverpassQuery(snapped.latitude, snapped.longitude, clampedRadius);
    const response = await fetcher(OVERPASS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Accept: "application/json",
        "User-Agent": "BetterMe-Atlas-LivingAmenities/1.0",
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: AbortSignal.timeout(OVERPASS_TIMEOUT_MS),
    });

    if (response.ok) {
      const text = await response.text();
      if (text.length <= 4 * 1024 * 1024) {
        const parsedJson = JSON.parse(text) as { elements?: unknown };
        if (Array.isArray(parsedJson?.elements)) {
          overpassSucceeded = true;
          for (const rawEl of parsedJson.elements) {
            if (!rawEl || typeof rawEl !== "object") continue;
            const el = rawEl as OverpassElement;
            const tags = el.tags && typeof el.tags === "object" ? el.tags : {};
            const loc = closestElementDistanceMeters(snapped, el);
            if (!loc) continue;
            const osmId = `${String(el.type ?? "node")}/${String(el.id ?? `${loc.longitude},${loc.latitude}`)}`;

            const risk = classifyRiskSignal(tags, loc.distanceMeters, `risk:${osmId}`);
            if (risk) {
              const riskDedupKey = `${risk.kind}|${risk.name ?? osmId}`;
              const prevRisk = riskByKey.get(riskDedupKey);
              if (!prevRisk || risk.distanceMeters < prevRisk.distanceMeters) {
                riskByKey.set(riskDedupKey, risk);
              }
            }

            if (loc.distanceMeters > clampedRadius) continue;
            const classified = classifyPoi(tags);
            if (!classified) continue;

            const name = cleanTag(tags.name) || cleanTag(tags.brand) || classified.subLabel;
            const poiDedupKey = `${classified.category}|${name}|${loc.latitude.toFixed(4)},${loc.longitude.toFixed(4)}`;
            if (seenPoiKeys.has(poiDedupKey)) continue;
            seenPoiKeys.add(poiDedupKey);

            counts[classified.category] += 1;
            items.push({
              id: `osm:${osmId}`,
              name,
              category: classified.category,
              subLabel: classified.subLabel,
              distanceMeters: loc.distanceMeters,
              longitude: loc.longitude,
              latitude: loc.latitude,
            });

            if (classified.isMetro && (!nearestMetro || loc.distanceMeters < nearestMetro.distanceMeters)) {
              nearestMetro = { name, distanceMeters: loc.distanceMeters };
            }
          }
        }
      }
    }
  } catch {
    overpassSucceeded = false;
  }

  // Supplement nearestMetro (and offline transit highlights) from curated DOMESTIC_METRO_STATIONS
  const curatedMetros = findCuratedNearbyMetros(snapped, Math.max(2_500, clampedRadius));
  const closestCurated = curatedMetros[0];
  if (closestCurated && (!nearestMetro || closestCurated.distanceMeters < nearestMetro.distanceMeters)) {
    nearestMetro = {
      name: closestCurated.name,
      distanceMeters: closestCurated.distanceMeters,
    };
  }

  if (!overpassSucceeded) {
    warnings.push("Overpass 周边设施服务暂不可达，当前仅展示内置地铁站点基准信息。");
    for (const metro of curatedMetros) {
      if (metro.distanceMeters <= clampedRadius) {
        counts.transit += 1;
        items.push({
          id: metro.id,
          name: metro.name,
          category: "transit",
          subLabel: "地铁基准站",
          distanceMeters: metro.distanceMeters,
          longitude: metro.longitude,
          latitude: metro.latitude,
        });
      }
    }
  }

  items.sort((a, b) => a.distanceMeters - b.distanceMeters);
  const highlights = items.slice(0, MAX_HIGHLIGHTS);
  const envSignals = [...riskByKey.values()].sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, 12);

  const payloadWithoutCached: Omit<LivingAmenitiesResponse, "cached"> = {
    ok: true,
    center: {
      longitude: snapped.longitude,
      latitude: snapped.latitude,
      radiusMeters: clampedRadius,
      gridKey,
    },
    counts,
    ...(nearestMetro ? { nearestMetro } : {}),
    highlights,
    envSignals,
    provider: overpassSucceeded ? "osm-overpass" : "offline-metro-only",
    attribution: overpassSucceeded
      ? "© OpenStreetMap contributors · Overpass API"
      : "BetterMe 本地地铁基准站库（离线回退）",
    warnings,
  };

  if (overpassSucceeded && !deps.disableCache) {
    cache[cacheKey] = {
      updatedAt: nowMs,
      payload: payloadWithoutCached,
    };
    writeAmenitiesCache(cacheFile, cache);
  }

  return LivingAmenitiesResponseSchema.parse({
    ...payloadWithoutCached,
    cached: false,
  });
}
