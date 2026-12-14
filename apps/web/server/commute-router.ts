import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  CommuteBatchRequestSchema,
  CommuteBatchResponseSchema,
  CommuteRouteQuoteSchema,
  estimateCoordinateCommuteL1,
  gcj02ToWgs84Coord,
  isMainlandChinaGcjBounds,
  quantizeOriginGrid100m,
  resolveMetroLineColor,
  wgs84ToGcj02,
  type CommuteBatchResponse,
  type CommuteDestinationInput,
  type CommuteLeg,
  type CommuteMode,
  type CommuteRouteQuote,
  type DepartureSlot,
  type Wgs84Coordinate,
} from "@better-me/opportunities";
import { resolveAmapApiKey } from "../../../apps/job-service/src/office-address-provider";
import { resolveJobAtlasCacheFile, resolveJobAtlasDataDirectory } from "./job-atlas-paths";
import { getNetworkFetch } from "./network-proxy";

export type CommuteRouterDeps = {
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  amapKey?: string;
  dataDirectory?: string;
  now?: () => number;
  disableCache?: boolean;
};

type CommuteCacheEntry = {
  updatedAt: number;
  quote: CommuteRouteQuote;
};

const COMMUTE_CACHE_FILENAME = "commute-routes-cache.json";
const COMMUTE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COMMUTE_MAX_CACHE_ENTRIES = 800;
const AMAP_INVALID_KEY_TTL_MS = 5 * 60 * 1000;
const AMAP_TIMEOUT_MS = 4_500;
const OSRM_TIMEOUT_MS = 3_200;
const MAX_CONCURRENCY = 4;

const memoryCacheByFile = new Map<string, Record<string, CommuteCacheEntry>>();
const invalidAmapKeyCache = new Map<string, { until: number; warning: string }>();

function resolveCommuteCachePath(dataDirectory?: string): string {
  const customDir = dataDirectory?.trim();
  return resolveJobAtlasCacheFile(
    COMMUTE_CACHE_FILENAME,
    customDir ? { env: { ...process.env, BETTERME_JOB_DATA_DIR: customDir } } : undefined,
  );
}

function resolveDataDir(dataDirectory?: string): string {
  const customDir = dataDirectory?.trim();
  return customDir || resolveJobAtlasDataDirectory();
}

function amapKeyFingerprint(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
}

function getBlockedAmapWarning(apiKey: string, nowMs: number): string | undefined {
  const fingerprint = amapKeyFingerprint(apiKey);
  const entry = invalidAmapKeyCache.get(fingerprint);
  if (!entry) return undefined;
  if (nowMs >= entry.until) {
    invalidAmapKeyCache.delete(fingerprint);
    return undefined;
  }
  return entry.warning;
}

function markAmapKeyBlocked(apiKey: string, warning: string, nowMs: number): void {
  invalidAmapKeyCache.set(amapKeyFingerprint(apiKey), {
    until: nowMs + AMAP_INVALID_KEY_TTL_MS,
    warning,
  });
}

function readCommuteCache(cacheFile: string): Record<string, CommuteCacheEntry> {
  const existing = memoryCacheByFile.get(cacheFile);
  if (existing) return existing;
  try {
    if (existsSync(cacheFile)) {
      const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const loaded = parsed as Record<string, CommuteCacheEntry>;
        memoryCacheByFile.set(cacheFile, loaded);
        return loaded;
      }
    }
  } catch {
    // Ignore unreadable cache files and rebuild cleanly.
  }
  const empty: Record<string, CommuteCacheEntry> = {};
  memoryCacheByFile.set(cacheFile, empty);
  return empty;
}

const commuteCacheWriteQueue = new Map<string, Promise<void>>();

function writeCommuteCache(cacheFile: string, cache: Record<string, CommuteCacheEntry>): Promise<void> {
  const entries = Object.entries(cache);
  const trimmed = entries.length > COMMUTE_MAX_CACHE_ENTRIES
    ? Object.fromEntries(entries.slice(entries.length - COMMUTE_MAX_CACHE_ENTRIES))
    : cache;
  memoryCacheByFile.set(cacheFile, trimmed);
  const payload = JSON.stringify(trimmed);
  const prev = commuteCacheWriteQueue.get(cacheFile) ?? Promise.resolve();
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
  commuteCacheWriteQueue.set(cacheFile, next);
  return next;
}

function buildCacheKey(
  gridKey: string,
  dest: CommuteDestinationInput,
  mode: CommuteMode,
  departureSlot: DepartureSlot,
): string {
  return `${gridKey}|${dest.id}|${dest.coordinates.latitude.toFixed(5)},${dest.coordinates.longitude.toFixed(5)}|${mode}|${departureSlot}|${dest.precision}`;
}

function downsampleCoordinates(coords: [number, number][], maxPoints: number): [number, number][] {
  if (coords.length <= maxPoints) return coords;
  const sampled: [number, number][] = [];
  const stride = (coords.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints - 1; i++) {
    const idx = Math.min(coords.length - 1, Math.round(i * stride));
    const point = coords[idx];
    if (point) sampled.push(point);
  }
  const last = coords[coords.length - 1];
  if (last) sampled.push(last);
  return sampled;
}

function parseAmapPolyline(rawPolyline: unknown, maxPoints = 2000): [number, number][] {
  if (typeof rawPolyline !== "string" || !rawPolyline.trim()) return [];
  const points: [number, number][] = [];
  for (const pair of rawPolyline.split(";")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const [lonStr, latStr] = trimmed.split(",");
    const gcjLon = Number(lonStr);
    const gcjLat = Number(latStr);
    if (!Number.isFinite(gcjLon) || !Number.isFinite(gcjLat)) continue;
    const wgs = gcj02ToWgs84Coord(gcjLon, gcjLat);
    const prev = points[points.length - 1];
    if (prev && Math.abs(prev[0] - wgs.longitude) < 1e-7 && Math.abs(prev[1] - wgs.latitude) < 1e-7) {
      continue;
    }
    points.push([wgs.longitude, wgs.latitude]);
  }
  return downsampleCoordinates(points, maxPoints);
}

function mergePolylines(chunks: readonly [number, number][][], maxPoints = 4000): [number, number][] {
  const merged: [number, number][] = [];
  for (const chunk of chunks) {
    for (const point of chunk) {
      const prev = merged[merged.length - 1];
      if (prev && Math.abs(prev[0] - point[0]) < 1e-7 && Math.abs(prev[1] - point[1]) < 1e-7) {
        continue;
      }
      merged.push(point);
    }
  }
  return downsampleCoordinates(merged, maxPoints);
}

function extractCanonicalLineName(rawName: string): string {
  const match = rawName.match(/(?:\d+号线|昌平线|亦庄线)/u);
  if (match?.[0]) return match[0];
  return rawName.replace(/\(.*?\)|（.*?）/gu, "").trim();
}

function sanitizeLabel(raw: string, fallback: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, 200);
  return cleaned || fallback;
}

function sanitizeStopName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, 120);
  return cleaned || undefined;
}

async function fetchJsonWithTimeout(
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  url: string,
  timeoutMs: number,
): Promise<{ ok: boolean; data?: unknown }> {
  try {
    const response = await fetcher(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "BetterMe-Atlas-CommuteRouter/1.0",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false };
    const text = await response.text();
    if (text.length > 2 * 1024 * 1024) return { ok: false };
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

type AmapAttemptResult =
  | { kind: "ok"; quote: CommuteRouteQuote }
  | { kind: "invalid-key"; warning: string }
  | { kind: "miss" };

function isAmapInvalidCode(code: unknown): string | undefined {
  const normalized = typeof code === "number" ? String(code) : typeof code === "string" ? code.trim() : "";
  if (normalized === "10001" || normalized === "10009" || normalized === "10003") {
    return normalized;
  }
  return undefined;
}

function formatAmapInvalidWarning(code: string): string {
  if (code === "10003") {
    return `高德路线规划配额已达上限（${code}），已自动切换至公开路网或离线估算。`;
  }
  return `高德 API Key 校验失败（${code}），已自动切换至公开路网或离线估算。`;
}

async function queryAmapRoute(
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  apiKey: string,
  snappedOrigin: Wgs84Coordinate,
  dest: CommuteDestinationInput,
  mode: CommuteMode,
  departureSlot: DepartureSlot,
  originCityHint: string | undefined,
  observedAt: string,
): Promise<AmapAttemptResult> {
  const oGcj = wgs84ToGcj02(snappedOrigin.longitude, snappedOrigin.latitude);
  const dGcj = wgs84ToGcj02(dest.coordinates.longitude, dest.coordinates.latitude);
  const oLon = oGcj.longitude.toFixed(6);
  const oLat = oGcj.latitude.toFixed(6);
  const dLon = dGcj.longitude.toFixed(6);
  const dLat = dGcj.latitude.toFixed(6);
  const precision: "exact-office" | "street-approx" = dest.precision === "street" ? "street-approx" : "exact-office";

  if (mode === "transit") {
    const cityHint = dest.cityHint?.trim() || originCityHint?.trim() || "上海";
    const url =
      `https://restapi.amap.com/v3/direction/transit/integrated?origin=${oLon},${oLat}&destination=${dLon},${dLat}` +
      `&city=${encodeURIComponent(cityHint)}&strategy=0&output=json&key=${encodeURIComponent(apiKey)}`;
    const resp = await fetchJsonWithTimeout(fetcher, url, AMAP_TIMEOUT_MS);
    if (!resp.ok || !resp.data || typeof resp.data !== "object") return { kind: "miss" };
    const payload = resp.data as {
      status?: unknown;
      infocode?: unknown;
      route?: {
        transits?: Array<{
          duration?: unknown;
          distance?: unknown;
          walking_distance?: unknown;
          cost?: unknown;
          segments?: Array<{
            walking?: {
              duration?: unknown;
              distance?: unknown;
              steps?: Array<{ polyline?: unknown }>;
            };
            bus?: {
              buslines?: Array<{
                name?: unknown;
                type?: unknown;
                duration?: unknown;
                distance?: unknown;
                via_num?: unknown;
                polyline?: unknown;
                departure_stop?: { name?: unknown };
                arrival_stop?: { name?: unknown };
              }>;
            };
            railway?: {
              id?: unknown;
              name?: unknown;
              time?: unknown;
              distance?: unknown;
              departure_stop?: { name?: unknown; location?: unknown };
              arrival_stop?: { name?: unknown; location?: unknown };
            };
          }>;
        }>;
      };
    };

    if (payload.status !== "1") {
      const badCode = isAmapInvalidCode(payload.infocode);
      if (badCode) return { kind: "invalid-key", warning: formatAmapInvalidWarning(badCode) };
      return { kind: "miss" };
    }

    const transit = payload.route?.transits?.[0];
    if (!transit) return { kind: "miss" };
    const rawDurationSec = Number(transit.duration);
    const rawDistanceM = Number(transit.distance);
    if (!Number.isFinite(rawDurationSec) || !Number.isFinite(rawDistanceM) || rawDistanceM < 0) {
      return { kind: "miss" };
    }

    const durationMinutes = Math.max(1, Math.round(rawDurationSec / 60));
    const distanceMeters = Math.max(0, Math.round(rawDistanceM));
    const rawWalking = Number(transit.walking_distance);
    const walkingMeters = Number.isFinite(rawWalking) && rawWalking >= 0 ? Math.round(rawWalking) : undefined;
    const rawCost = typeof transit.cost === "string" && !transit.cost.trim() ? NaN : Number(transit.cost);
    const transitCostCny = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : undefined;

    const legs: CommuteLeg[] = [];
    let transitLegsCount = 0;

    for (const seg of transit.segments ?? []) {
      if (seg.walking) {
        const walkDist = Math.max(0, Math.round(Number(seg.walking.distance ?? 0)));
        const walkSec = Number(seg.walking.duration ?? 0);
        const stepPolys = (seg.walking.steps ?? []).map((step) => parseAmapPolyline(step.polyline));
        const walkCoords = mergePolylines(stepPolys, 2000);
        if (walkDist > 0 || walkCoords.length > 0) {
          legs.push({
            kind: "walk",
            label: "步行换乘",
            durationMinutes: Math.max(1, Math.round((Number.isFinite(walkSec) ? walkSec : walkDist / 1.3) / 60)),
            distanceMeters: walkDist,
            coordinates: walkCoords,
          });
        }
      }

      const busline = seg.bus?.buslines?.[0];
      if (busline) {
        const lineRawName = typeof busline.name === "string" ? busline.name : "公共交通";
        const lineType = typeof busline.type === "string" ? busline.type : "";
        const isMetro = lineType.includes("地铁") || lineType.includes("轻轨") || lineType.includes("轨道") || /地铁/.test(lineRawName);
        const canonicalLine = extractCanonicalLineName(lineRawName);
        const busDist = Math.max(0, Math.round(Number(busline.distance ?? 0)));
        const busSec = Number(busline.duration ?? 0);
        const viaNum = Number(busline.via_num);
        const fromStop = sanitizeStopName(busline.departure_stop?.name);
        const toStop = sanitizeStopName(busline.arrival_stop?.name);
        const coords = parseAmapPolyline(busline.polyline, 2000);

        legs.push({
          kind: isMetro ? "metro" : "bus",
          label: sanitizeLabel(canonicalLine || lineRawName, isMetro ? "地铁" : "公交"),
          lineColor: isMetro ? resolveMetroLineColor(canonicalLine) : "#0284C7",
          durationMinutes: Math.max(1, Math.round((Number.isFinite(busSec) ? busSec : 60) / 60)),
          distanceMeters: busDist,
          ...(Number.isFinite(viaNum) && viaNum >= 0 ? { stopsCount: Math.min(200, Math.round(viaNum) + 1) } : {}),
          ...(fromStop ? { fromStop } : {}),
          ...(toStop ? { toStop } : {}),
          coordinates: coords,
        });
        transitLegsCount += 1;
      }

      if (seg.railway && (seg.railway.id || seg.railway.name)) {
        const railName = typeof seg.railway.name === "string" ? seg.railway.name : "铁路 / 市域线";
        const railDist = Math.max(0, Math.round(Number(seg.railway.distance ?? 0)));
        const railSec = Number(seg.railway.time ?? 0);
        const fromStop = sanitizeStopName(seg.railway.departure_stop?.name);
        const toStop = sanitizeStopName(seg.railway.arrival_stop?.name);
        const railCoords = mergePolylines(
          [
            parseAmapPolyline(seg.railway.departure_stop?.location, 10),
            parseAmapPolyline(seg.railway.arrival_stop?.location, 10),
          ],
          2000,
        );
        legs.push({
          kind: "metro",
          label: sanitizeLabel(railName, "铁路"),
          lineColor: "#0EA5E9",
          durationMinutes: Math.max(1, Math.round((Number.isFinite(railSec) ? railSec : 60) / 60)),
          distanceMeters: railDist,
          ...(fromStop ? { fromStop } : {}),
          ...(toStop ? { toStop } : {}),
          coordinates: railCoords,
        });
        transitLegsCount += 1;
      }
    }

    const fallbackEnds: [number, number][] = [
      [snappedOrigin.longitude, snappedOrigin.latitude],
      [dest.coordinates.longitude, dest.coordinates.latitude],
    ];
    const polyline = mergePolylines(legs.map((leg) => leg.coordinates), 4000);
    return {
      kind: "ok",
      quote: {
        destinationId: dest.id,
        mode: "transit",
        departureSlot,
        durationMinutes,
        distanceMeters,
        transfersCount: Math.max(0, transitLegsCount - 1),
        ...(walkingMeters !== undefined ? { walkingMeters } : {}),
        ...(transitCostCny !== undefined ? { transitCostCny } : {}),
        confidence: "exact-route",
        provider: "amap",
        precision,
        legs: legs.slice(0, 40),
        polyline: polyline.length >= 2 ? polyline : fallbackEnds,
        observedAt,
      },
    };
  }

  if (mode === "cycling") {
    const url = `https://restapi.amap.com/v4/direction/bicycling?origin=${oLon},${oLat}&destination=${dLon},${dLat}&key=${encodeURIComponent(apiKey)}`;
    const resp = await fetchJsonWithTimeout(fetcher, url, AMAP_TIMEOUT_MS);
    if (!resp.ok || !resp.data || typeof resp.data !== "object") return { kind: "miss" };
    const payload = resp.data as {
      errcode?: unknown;
      data?: {
        paths?: Array<{
          distance?: unknown;
          duration?: unknown;
          steps?: Array<{ polyline?: unknown }>;
        }>;
      };
    };

    if (payload.errcode !== 0) {
      const badCode = isAmapInvalidCode(payload.errcode);
      if (badCode) return { kind: "invalid-key", warning: formatAmapInvalidWarning(badCode) };
      return { kind: "miss" };
    }

    const path = payload.data?.paths?.[0];
    if (!path) return { kind: "miss" };
    const distanceMeters = Math.max(0, Math.round(Number(path.distance)));
    const durationSec = Number(path.duration);
    if (!Number.isFinite(distanceMeters) || !Number.isFinite(durationSec)) return { kind: "miss" };
    const durationMinutes = Math.max(1, Math.round(durationSec / 60));
    const coords = mergePolylines((path.steps ?? []).map((s) => parseAmapPolyline(s.polyline)), 2000);
    const polyline = coords.length >= 2
      ? coords
      : [[snappedOrigin.longitude, snappedOrigin.latitude], [dest.coordinates.longitude, dest.coordinates.latitude]] as [number, number][];

    return {
      kind: "ok",
      quote: {
        destinationId: dest.id,
        mode: "cycling",
        departureSlot,
        durationMinutes,
        distanceMeters,
        walkingMeters: 0,
        transitCostCny: 0,
        confidence: "exact-route",
        provider: "amap",
        precision,
        legs: [
          {
            kind: "cycle",
            label: "高德骑行路线",
            lineColor: "#10B981",
            durationMinutes,
            distanceMeters,
            coordinates: polyline,
          },
        ],
        polyline,
        observedAt,
      },
    };
  }

  // walking / driving (v3)
  const endpoint = mode === "walking"
    ? `https://restapi.amap.com/v3/direction/walking?origin=${oLon},${oLat}&destination=${dLon},${dLat}&output=json&key=${encodeURIComponent(apiKey)}`
    : `https://restapi.amap.com/v3/direction/driving?origin=${oLon},${oLat}&destination=${dLon},${dLat}&strategy=0&output=json&key=${encodeURIComponent(apiKey)}`;

  const resp = await fetchJsonWithTimeout(fetcher, endpoint, AMAP_TIMEOUT_MS);
  if (!resp.ok || !resp.data || typeof resp.data !== "object") return { kind: "miss" };
  const payload = resp.data as {
    status?: unknown;
    infocode?: unknown;
    route?: {
      paths?: Array<{
        distance?: unknown;
        duration?: unknown;
        tolls?: unknown;
        steps?: Array<{ polyline?: unknown }>;
      }>;
    };
  };

  if (payload.status !== "1") {
    const badCode = isAmapInvalidCode(payload.infocode);
    if (badCode) return { kind: "invalid-key", warning: formatAmapInvalidWarning(badCode) };
    return { kind: "miss" };
  }

  const path = payload.route?.paths?.[0];
  if (!path) return { kind: "miss" };
  const distanceMeters = Math.max(0, Math.round(Number(path.distance)));
  const durationSec = Number(path.duration);
  if (!Number.isFinite(distanceMeters) || !Number.isFinite(durationSec)) return { kind: "miss" };
  const durationMinutes = Math.max(1, Math.round(durationSec / 60));
  const coords = mergePolylines((path.steps ?? []).map((s) => parseAmapPolyline(s.polyline)), 2000);
  const polyline = coords.length >= 2
    ? coords
    : [[snappedOrigin.longitude, snappedOrigin.latitude], [dest.coordinates.longitude, dest.coordinates.latitude]] as [number, number][];
  const tolls = Number(path.tolls);

  return {
    kind: "ok",
    quote: {
      destinationId: dest.id,
      mode,
      departureSlot,
      durationMinutes,
      distanceMeters,
      walkingMeters: mode === "walking" ? distanceMeters : 0,
      ...(mode === "walking"
        ? { transitCostCny: 0 }
        : Number.isFinite(tolls) && tolls >= 0
          ? { transitCostCny: tolls }
          : {}),
      confidence: "exact-route",
      provider: "amap",
      precision,
      legs: [
        {
          kind: mode === "walking" ? "walk" : "drive",
          label: mode === "walking" ? "高德步行路线" : "高德驾车路线",
          lineColor: mode === "walking" ? "#64748B" : "#6366F1",
          durationMinutes,
          distanceMeters,
          coordinates: polyline,
        },
      ],
      polyline,
      observedAt,
    },
  };
}

async function queryOsrmRoute(
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  snappedOrigin: Wgs84Coordinate,
  dest: CommuteDestinationInput,
  mode: Exclude<CommuteMode, "transit">,
  departureSlot: DepartureSlot,
  observedAt: string,
): Promise<CommuteRouteQuote | null> {
  const profile = mode === "walking" ? "foot" : mode === "cycling" ? "bike" : "driving";
  const url =
    `https://router.project-osrm.org/route/v1/${profile}/` +
    `${snappedOrigin.longitude},${snappedOrigin.latitude};${dest.coordinates.longitude},${dest.coordinates.latitude}` +
    `?overview=full&geometries=geojson`;

  const resp = await fetchJsonWithTimeout(fetcher, url, OSRM_TIMEOUT_MS);
  if (!resp.ok || !resp.data || typeof resp.data !== "object") return null;
  const payload = resp.data as {
    code?: unknown;
    routes?: Array<{
      distance?: unknown;
      duration?: unknown;
      geometry?: { coordinates?: unknown };
    }>;
  };
  if (payload.code !== "Ok") return null;
  const route = payload.routes?.[0];
  if (!route) return null;

  const rawDistance = Number(route.distance);
  if (!Number.isFinite(rawDistance) || rawDistance < 0) return null;
  const distanceMeters = Math.round(rawDistance);

  const rawDurationSec = Number(route.duration);
  const rawMinutes = Number.isFinite(rawDurationSec) && rawDurationSec > 0 ? rawDurationSec / 60 : 0;

  let durationMinutes: number;
  if (mode === "driving") {
    durationMinutes = rawMinutes > 0
      ? Math.max(3, Math.round(rawMinutes))
      : Math.max(3, Math.round((distanceMeters / 1000 / 30) * 60 + 3));
  } else if (mode === "cycling") {
    // Public OSRM demo servers sometimes return car-speed durations for bike; enforce <= 19 km/h physical bound.
    const minBoundedMinutes = ((distanceMeters / 1000) / 19) * 60;
    durationMinutes = Math.max(2, Math.round(Math.max(rawMinutes, minBoundedMinutes)));
  } else {
    // Enforce <= 5.4 km/h realistic pedestrian bound.
    const minBoundedMinutes = ((distanceMeters / 1000) / 5.4) * 60;
    durationMinutes = Math.max(1, Math.round(Math.max(rawMinutes, minBoundedMinutes)));
  }

  const parsedCoords: [number, number][] = [];
  if (Array.isArray(route.geometry?.coordinates)) {
    for (const pt of route.geometry.coordinates) {
      if (Array.isArray(pt) && pt.length >= 2) {
        const lon = Number(pt[0]);
        const lat = Number(pt[1]);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          parsedCoords.push([lon, lat]);
        }
      }
    }
  }
  const coords = downsampleCoordinates(
    parsedCoords.length >= 2
      ? parsedCoords
      : [[snappedOrigin.longitude, snappedOrigin.latitude], [dest.coordinates.longitude, dest.coordinates.latitude]],
    1500,
  );
  const precision: "exact-office" | "street-approx" = dest.precision === "street" ? "street-approx" : "exact-office";

  return {
    destinationId: dest.id,
    mode,
    departureSlot,
    durationMinutes,
    distanceMeters,
    walkingMeters: mode === "walking" ? distanceMeters : 0,
    ...(mode === "driving" ? {} : { transitCostCny: 0 }),
    confidence: "road-network",
    provider: "osrm",
    precision,
    legs: [
      {
        kind: mode === "walking" ? "walk" : mode === "cycling" ? "cycle" : "drive",
        label: mode === "walking" ? "OSRM 步行路网" : mode === "cycling" ? "OSRM 骑行路网" : "OSRM 驾车路网",
        lineColor: mode === "walking" ? "#64748B" : mode === "cycling" ? "#10B981" : "#6366F1",
        durationMinutes,
        distanceMeters,
        coordinates: coords,
      },
    ],
    polyline: coords,
    observedAt,
  };
}

function normalizeBoundedQuote(quote: CommuteRouteQuote): CommuteRouteQuote {
  const durationMinutes = Math.max(1, Math.min(1440, Math.round(quote.durationMinutes)));
  const distanceMeters = Math.max(0, Math.min(20_000_000, Math.round(quote.distanceMeters)));
  return {
    ...quote,
    durationMinutes,
    distanceMeters,
    ...(quote.walkingMeters !== undefined
      ? { walkingMeters: Math.max(0, Math.min(500_000, Math.round(quote.walkingMeters))) }
      : {}),
    ...(quote.transitCostCny !== undefined
      ? { transitCostCny: Math.max(0, Math.min(5000, Number(quote.transitCostCny))) }
      : {}),
    legs: quote.legs.slice(0, 40).map((leg) => ({
      ...leg,
      durationMinutes: Math.max(1, Math.min(1440, Math.round(leg.durationMinutes))),
      distanceMeters: Math.max(0, Math.min(5_000_000, Math.round(leg.distanceMeters))),
    })),
  };
}

/**
 * Resolves commute routes in batch using a 100m-quantized origin privacy grid and
 * a 3-tier waterfall: Amap Direction API -> OSRM public router -> offline L1 estimator.
 */
export async function resolveCommuteRoutesBatch(
  rawInput: unknown,
  deps: CommuteRouterDeps = {},
): Promise<CommuteBatchResponse> {
  const input = CommuteBatchRequestSchema.parse(rawInput);
  const now = deps.now ?? Date.now;
  const nowMs = now();
  const observedAt = new Date(nowMs).toISOString();

  const dataDir = resolveDataDir(deps.dataDirectory);
  const cacheFile = resolveCommuteCachePath(deps.dataDirectory);
  const cache = deps.disableCache ? {} : readCommuteCache(cacheFile);
  let cacheDirty = false;

  const { gridKey, snapped } = quantizeOriginGrid100m(input.origin);
  const amapKey = resolveAmapApiKey(deps.amapKey, dataDir);
  let amapInvalidKey = false;
  const warnings: string[] = [];

  if (amapKey) {
    const blockedWarning = getBlockedAmapWarning(amapKey, nowMs);
    if (blockedWarning) {
      amapInvalidKey = true;
      warnings.push(blockedWarning);
    }
  }

  let resolvedFetch: ((input: string, init?: RequestInit) => Promise<Response>) | undefined = deps.fetch;
  async function getFetcher(): Promise<(input: string, init?: RequestInit) => Promise<Response>> {
    if (!resolvedFetch) {
      resolvedFetch = await getNetworkFetch();
    }
    return resolvedFetch;
  }

  const quotes: CommuteRouteQuote[] = new Array(input.destinations.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < input.destinations.length) {
      const idx = cursor++;
      const dest = input.destinations[idx]!;
      const cacheKey = buildCacheKey(gridKey, dest, input.mode, input.departureSlot);

      if (!deps.disableCache && !input.forceRefresh) {
        const cachedEntry = cache[cacheKey];
        if (
          cachedEntry &&
          nowMs - cachedEntry.updatedAt >= 0 &&
          nowMs - cachedEntry.updatedAt < COMMUTE_CACHE_TTL_MS
        ) {
          const parsedCached = CommuteRouteQuoteSchema.safeParse({
            ...cachedEntry.quote,
            destinationId: dest.id,
          });
          if (parsedCached.success) {
            quotes[idx] = parsedCached.data;
            continue;
          }
        }
      }

      let resolvedQuote: CommuteRouteQuote | null = null;
      const inChinaBounds =
        isMainlandChinaGcjBounds(snapped.longitude, snapped.latitude) &&
        isMainlandChinaGcjBounds(dest.coordinates.longitude, dest.coordinates.latitude);

      // Tier 1: Amap Direction API
      if (amapKey && !amapInvalidKey && inChinaBounds) {
        const fetcher = await getFetcher();
        const amapAttempt = await queryAmapRoute(
          fetcher,
          amapKey,
          snapped,
          dest,
          input.mode,
          input.departureSlot,
          input.originCityHint,
          observedAt,
        );
        if (amapAttempt.kind === "ok") {
          resolvedQuote = amapAttempt.quote;
        } else if (amapAttempt.kind === "invalid-key") {
          amapInvalidKey = true;
          markAmapKeyBlocked(amapKey, amapAttempt.warning, nowMs);
          warnings.push(amapAttempt.warning);
        }
      }

      // Tier 2: OSRM Public Router (non-transit modes)
      if (!resolvedQuote && input.mode !== "transit") {
        const fetcher = await getFetcher();
        resolvedQuote = await queryOsrmRoute(
          fetcher,
          snapped,
          dest,
          input.mode,
          input.departureSlot,
          observedAt,
        );
      }

      // Tier 3: Deterministic Offline L1 Estimator
      if (!resolvedQuote) {
        resolvedQuote = estimateCoordinateCommuteL1(snapped, dest.coordinates, dest.id, input.mode, {
          departureSlot: input.departureSlot,
          precision: dest.precision === "street" ? "street-approx" : "exact-office",
          observedAt,
        });
      }

      const normalizedQuote = normalizeBoundedQuote(resolvedQuote);
      const validatedQuote = CommuteRouteQuoteSchema.safeParse(normalizedQuote);
      const finalQuote = validatedQuote.success
        ? validatedQuote.data
        : normalizeBoundedQuote(
            estimateCoordinateCommuteL1(snapped, dest.coordinates, dest.id, input.mode, {
              departureSlot: input.departureSlot,
              precision: dest.precision === "street" ? "street-approx" : "exact-office",
              observedAt,
            }),
          );

      quotes[idx] = finalQuote;

      if (!deps.disableCache && (finalQuote.provider === "amap" || finalQuote.provider === "osrm")) {
        cache[cacheKey] = {
          updatedAt: nowMs,
          quote: finalQuote,
        };
        cacheDirty = true;
      }
    }
  }

  const workerCount = Math.min(MAX_CONCURRENCY, input.destinations.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (cacheDirty && !deps.disableCache) {
    await writeCommuteCache(cacheFile, cache);
  }

  return CommuteBatchResponseSchema.parse({
    ok: true,
    originGridKey: gridKey,
    mode: input.mode,
    departureSlot: input.departureSlot,
    amapAvailable: Boolean(amapKey) && !amapInvalidKey,
    ...(amapInvalidKey ? { amapInvalidKey: true } : {}),
    quotes,
    warnings: [...new Set(warnings)],
  });
}
