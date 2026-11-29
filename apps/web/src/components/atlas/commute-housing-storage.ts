import { z } from "zod";
import {
  CommuteBatchRequestSchema,
  CommuteBatchResponseSchema,
  CommuteModeSchema,
  DepartureSlotSchema,
  HousingCandidateSchema,
  PersonalAnchorSchema,
  Wgs84CoordinateSchema,
  quantizeOriginGrid100m,
  type CommuteBatchRequest,
  type CommuteBatchResponse,
  type CommuteMode,
  type DepartureSlot,
  type HousingCandidate,
  type PersonalAnchor,
} from "@better-me/opportunities";
import { privateStorage } from "../../lib/identity";

export const ATLAS_ANCHORS_STORAGE_KEY = "better-me:atlas-anchors:v1";
export const ATLAS_LEGACY_ANCHOR_STORAGE_KEY = "better-me:atlas-anchor:v1";
export const ATLAS_ACTIVE_ANCHOR_ID_STORAGE_KEY = "better-me:atlas-active-anchor-id:v1";
export const ATLAS_HOUSING_SHORTLIST_STORAGE_KEY = "better-me:atlas-housing-shortlist:v1";
export const ATLAS_COMMUTE_PREFS_STORAGE_KEY = "better-me:atlas-commute-prefs:v1";

export const CommutePrefsSchema = z
  .object({
    mode: CommuteModeSchema.default("transit"),
    departureSlot: DepartureSlotSchema.default("morning-peak"),
    maxCommuteMinutes: z.number().int().positive().max(240).optional(),
    showIsochrones: z.boolean().default(true),
    sweetSpotTargetJobIds: z.array(z.string().trim().min(1)).max(100).default([]),
    sweetSpotIncludePartner: z.boolean().default(true),
    sweetSpotCustomized: z.boolean().optional(),
  })
  .strict();

export type CommutePrefs = {
  mode: CommuteMode;
  departureSlot: DepartureSlot;
  maxCommuteMinutes?: number;
  showIsochrones: boolean;
  sweetSpotTargetJobIds: string[];
  sweetSpotIncludePartner: boolean;
  sweetSpotCustomized?: boolean;
};

export const DEFAULT_COMMUTE_PREFS: CommutePrefs = {
  mode: "transit",
  departureSlot: "morning-peak",
  showIsochrones: true,
  sweetSpotTargetJobIds: [],
  sweetSpotIncludePartner: true,
};

export type LivingAmenityItem = {
  id: string;
  name: string;
  category: "transit" | "dining" | "groceries" | "fitnessPark" | "medical";
  subLabel: string;
  distanceMeters: number;
  longitude: number;
  latitude: number;
};

export type EnvironmentRiskSignal = {
  id: string;
  kind: "highway" | "railway" | "substation" | "construction";
  distanceMeters: number;
  name?: string;
  note: string;
};

export type LivingAmenitiesClientResult = {
  ok: true;
  center: { longitude: number; latitude: number; radiusMeters: number; gridKey: string };
  counts: { transit: number; dining: number; groceries: number; fitnessPark: number; medical: number };
  nearestMetro?: { name: string; distanceMeters: number };
  highlights: LivingAmenityItem[];
  envSignals: EnvironmentRiskSignal[];
  provider: string;
  attribution: string;
  cached: boolean;
  warnings: string[];
};

const LivingAmenityItemSchema = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    category: z.enum(["transit", "dining", "groceries", "fitnessPark", "medical"]),
    subLabel: z.string().default(""),
    distanceMeters: z.number().finite().nonnegative(),
    longitude: z.number().finite(),
    latitude: z.number().finite(),
  })
  .passthrough();

const EnvironmentRiskSignalSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(["highway", "railway", "substation", "construction"]),
    distanceMeters: z.number().finite().nonnegative(),
    name: z.string().optional(),
    note: z.string(),
  })
  .passthrough();

const LivingAmenitiesClientResultSchema = z
  .object({
    ok: z.literal(true),
    center: z.object({
      longitude: z.number().finite(),
      latitude: z.number().finite(),
      radiusMeters: z.number().finite().positive(),
      gridKey: z.string(),
    }),
    counts: z.object({
      transit: z.number().int().nonnegative().default(0),
      dining: z.number().int().nonnegative().default(0),
      groceries: z.number().int().nonnegative().default(0),
      fitnessPark: z.number().int().nonnegative().default(0),
      medical: z.number().int().nonnegative().default(0),
    }),
    nearestMetro: z
      .object({
        name: z.string().min(1),
        distanceMeters: z.number().finite().nonnegative(),
      })
      .optional(),
    highlights: z.array(LivingAmenityItemSchema).default([]),
    envSignals: z.array(EnvironmentRiskSignalSchema).default([]),
    provider: z.string().default("osm"),
    attribution: z.string().default("© OpenStreetMap"),
    cached: z.boolean().default(false),
    warnings: z.array(z.string()).default([]),
  })
  .passthrough();

const LegacyAnchorSchema = z.object({
  ref: z.string().trim().min(1).max(120).optional(),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  coordinateSystem: z.literal("WGS84").optional(),
});

function safeReadStorage(key: string): string | null {
  try {
    return privateStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    privateStorage.setItem(key, value);
  } catch {
    /* Best-effort persistence: ignore QuotaExceededError or restricted storage. */
  }
}

function safeRemoveStorage(key: string): void {
  try {
    privateStorage.removeItem(key);
  } catch {
    /* Best-effort persistence: ignore restricted storage errors. */
  }
}

function dedupeAnchors(anchors: readonly PersonalAnchor[]): PersonalAnchor[] {
  const seen = new Set<string>();
  const result: PersonalAnchor[] = [];
  for (const item of anchors) {
    const parsed = PersonalAnchorSchema.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    result.push(parsed.data);
  }
  return result;
}

function seedFromLegacyAnchor(): PersonalAnchor | null {
  const legacyRaw = safeReadStorage(ATLAS_LEGACY_ANCHOR_STORAGE_KEY);
  if (!legacyRaw) return null;
  try {
    const parsedJson: unknown = JSON.parse(legacyRaw);
    const legacy = LegacyAnchorSchema.safeParse(parsedJson);
    if (!legacy.success) return null;
    const coords = Wgs84CoordinateSchema.safeParse({
      latitude: legacy.data.latitude,
      longitude: legacy.data.longitude,
      coordinateSystem: "WGS84",
    });
    if (!coords.success) return null;
    const anchor: PersonalAnchor = {
      id: legacy.data.ref ?? "legacy-home",
      label: "我的住处",
      kind: "home",
      coordinates: coords.data,
      updatedAt: new Date().toISOString(),
    };
    const validated = PersonalAnchorSchema.safeParse(anchor);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

/**
 * Loads persisted multi-anchor points from account-scoped storage.
 * On first read (when `better-me:atlas-anchors:v1` is empty/missing), migrates any
 * legacy `better-me:atlas-anchor:v1` coordinate into a default `"home"` anchor
 * without deleting the legacy key.
 */
export function loadAnchors(): PersonalAnchor[] {
  const raw = safeReadStorage(ATLAS_ANCHORS_STORAGE_KEY);
  let parsedList: PersonalAnchor[] = [];
  let hasStoredKey = false;

  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        hasStoredKey = true;
        parsedList = dedupeAnchors(parsed as PersonalAnchor[]);
      }
    } catch {
      hasStoredKey = false;
    }
  }

  if (parsedList.length === 0 && !hasStoredKey) {
    const migrated = seedFromLegacyAnchor();
    if (migrated) {
      const seeded = [migrated];
      safeWriteStorage(ATLAS_ANCHORS_STORAGE_KEY, JSON.stringify(seeded));
      if (!safeReadStorage(ATLAS_ACTIVE_ANCHOR_ID_STORAGE_KEY)) {
        safeWriteStorage(ATLAS_ACTIVE_ANCHOR_ID_STORAGE_KEY, migrated.id);
      }
      return seeded;
    }
  }

  return parsedList;
}

export function saveAnchors(anchors: readonly PersonalAnchor[]): PersonalAnchor[] {
  const clean = dedupeAnchors(anchors);
  safeWriteStorage(ATLAS_ANCHORS_STORAGE_KEY, JSON.stringify(clean));
  return clean;
}

export function loadActiveAnchorId(anchors?: readonly PersonalAnchor[]): string | undefined {
  const raw = safeReadStorage(ATLAS_ACTIVE_ANCHOR_ID_STORAGE_KEY)?.trim() || undefined;
  if (!anchors) return raw;
  if (raw && anchors.some((a) => a.id === raw)) return raw;
  return anchors[0]?.id;
}

export function saveActiveAnchorId(id: string | undefined): void {
  const clean = id?.trim();
  if (clean) safeWriteStorage(ATLAS_ACTIVE_ANCHOR_ID_STORAGE_KEY, clean);
  else safeRemoveStorage(ATLAS_ACTIVE_ANCHOR_ID_STORAGE_KEY);
}

export function loadHousingShortlist(): HousingCandidate[] {
  const raw = safeReadStorage(ATLAS_HOUSING_SHORTLIST_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: HousingCandidate[] = [];
    for (const item of parsed) {
      const valid = HousingCandidateSchema.safeParse(item);
      if (!valid.success || seen.has(valid.data.id)) continue;
      seen.add(valid.data.id);
      out.push(valid.data);
    }
    return out;
  } catch {
    return [];
  }
}

export function saveHousingShortlist(candidates: readonly HousingCandidate[]): HousingCandidate[] {
  const seen = new Set<string>();
  const clean: HousingCandidate[] = [];
  for (const item of candidates) {
    const valid = HousingCandidateSchema.safeParse(item);
    if (!valid.success || seen.has(valid.data.id)) continue;
    seen.add(valid.data.id);
    clean.push(valid.data);
  }
  safeWriteStorage(ATLAS_HOUSING_SHORTLIST_STORAGE_KEY, JSON.stringify(clean));
  return clean;
}

export function loadCommutePrefs(): CommutePrefs {
  const raw = safeReadStorage(ATLAS_COMMUTE_PREFS_STORAGE_KEY);
  if (!raw) return { ...DEFAULT_COMMUTE_PREFS, sweetSpotTargetJobIds: [] };
  try {
    const parsed: unknown = JSON.parse(raw);
    const valid = CommutePrefsSchema.safeParse(parsed);
    if (!valid.success) return { ...DEFAULT_COMMUTE_PREFS, sweetSpotTargetJobIds: [] };
    return {
      mode: valid.data.mode,
      departureSlot: valid.data.departureSlot,
      ...(valid.data.maxCommuteMinutes !== undefined ? { maxCommuteMinutes: valid.data.maxCommuteMinutes } : {}),
      showIsochrones: valid.data.showIsochrones,
      sweetSpotTargetJobIds: [...valid.data.sweetSpotTargetJobIds],
      sweetSpotIncludePartner: valid.data.sweetSpotIncludePartner,
      ...(valid.data.sweetSpotCustomized ? { sweetSpotCustomized: true } : {}),
    };
  } catch {
    return { ...DEFAULT_COMMUTE_PREFS, sweetSpotTargetJobIds: [] };
  }
}

export function saveCommutePrefs(prefs: CommutePrefs): CommutePrefs {
  const valid = CommutePrefsSchema.safeParse(prefs);
  const normalized: CommutePrefs = valid.success
    ? {
        mode: valid.data.mode,
        departureSlot: valid.data.departureSlot,
        ...(valid.data.maxCommuteMinutes !== undefined ? { maxCommuteMinutes: valid.data.maxCommuteMinutes } : {}),
        showIsochrones: valid.data.showIsochrones,
        sweetSpotTargetJobIds: [...valid.data.sweetSpotTargetJobIds],
        sweetSpotIncludePartner: valid.data.sweetSpotIncludePartner,
        ...(valid.data.sweetSpotCustomized ? { sweetSpotCustomized: true } : {}),
      }
    : { ...DEFAULT_COMMUTE_PREFS, sweetSpotTargetJobIds: [] };
  safeWriteStorage(ATLAS_COMMUTE_PREFS_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

const MAX_CLIENT_CACHE_ENTRIES = 80;
const defaultCommuteCache = new Map<string, CommuteBatchResponse>();
const customCommuteCaches = new WeakMap<typeof fetch, Map<string, CommuteBatchResponse>>();
const defaultAmenitiesCache = new Map<string, LivingAmenitiesClientResult>();
const customAmenitiesCaches = new WeakMap<typeof fetch, Map<string, LivingAmenitiesClientResult>>();

function cacheForCommute(fetchImpl: typeof fetch | undefined): Map<string, CommuteBatchResponse> {
  if (!fetchImpl || fetchImpl === globalThis.fetch) return defaultCommuteCache;
  let map = customCommuteCaches.get(fetchImpl);
  if (!map) {
    map = new Map();
    customCommuteCaches.set(fetchImpl, map);
  }
  return map;
}

function cacheForAmenities(fetchImpl: typeof fetch | undefined): Map<string, LivingAmenitiesClientResult> {
  if (!fetchImpl || fetchImpl === globalThis.fetch) return defaultAmenitiesCache;
  let map = customAmenitiesCaches.get(fetchImpl);
  if (!map) {
    map = new Map();
    customAmenitiesCaches.set(fetchImpl, map);
  }
  return map;
}

function setBoundedCache<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.size >= MAX_CLIENT_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, value);
}

export function clearCommuteHousingClientCache(): void {
  defaultCommuteCache.clear();
  defaultAmenitiesCache.clear();
}

function buildCommuteCacheKey(req: CommuteBatchRequest): string {
  const { gridKey } = quantizeOriginGrid100m(req.origin);
  const destSig = [...req.destinations]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(
      (d) =>
        `${d.id}@${d.coordinates.latitude.toFixed(4)},${d.coordinates.longitude.toFixed(4)}:${d.precision ?? "address"}`,
    )
    .join("|");
  return `${gridKey}::${req.mode ?? "transit"}::${req.departureSlot ?? "morning-peak"}::${destSig}`;
}

/**
 * Requests L2 exact/road commute quotes from `/api/network/commute-routes` with in-memory caching.
 */
export async function fetchCommuteRoutesBatch(
  input: CommuteBatchRequest,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<CommuteBatchResponse | null> {
  const parsed = CommuteBatchRequestSchema.safeParse(input);
  if (!parsed.success || options.signal?.aborted) return null;

  const fetcher = options.fetchImpl ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);
  if (typeof fetcher !== "function") return null;

  const cache = cacheForCommute(options.fetchImpl);
  const cacheKey = buildCommuteCacheKey(parsed.data);
  if (!parsed.data.forceRefresh) {
    const hit = cache.get(cacheKey);
    if (hit) return hit;
  }

  try {
    const response = await fetcher("/api/network/commute-routes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(parsed.data),
      signal: options.signal,
    });
    if (!response || !response.ok) return null;
    const json: unknown = await response.json();
    const valid = CommuteBatchResponseSchema.safeParse(json);
    if (!valid.success) return null;
    setBoundedCache(cache, cacheKey, valid.data);
    return valid.data;
  } catch {
    return null;
  }
}

/**
 * Fetches surrounding micro-environment amenities and objective risk signals from `/api/network/living-amenities`.
 */
export async function fetchLivingAmenities(
  params: { longitude: number; latitude: number; radiusMeters?: number; forceRefresh?: boolean },
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<LivingAmenitiesClientResult | null> {
  const coord = Wgs84CoordinateSchema.safeParse({
    longitude: params.longitude,
    latitude: params.latitude,
    coordinateSystem: "WGS84",
  });
  if (!coord.success || options.signal?.aborted) return null;
  if (Math.abs(coord.data.longitude) < 1e-6 && Math.abs(coord.data.latitude) < 1e-6) return null;

  const radiusMeters = Math.max(200, Math.min(3000, Math.round(params.radiusMeters ?? 800)));
  const fetcher = options.fetchImpl ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);
  if (typeof fetcher !== "function") return null;

  const { gridKey } = quantizeOriginGrid100m(coord.data);
  const cache = cacheForAmenities(options.fetchImpl);
  const cacheKey = `${gridKey}::${radiusMeters}`;
  if (!params.forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
  }

  const url =
    `/api/network/living-amenities?lon=${encodeURIComponent(String(coord.data.longitude))}` +
    `&lat=${encodeURIComponent(String(coord.data.latitude))}` +
    `&radius=${encodeURIComponent(String(radiusMeters))}` +
    (params.forceRefresh ? "&refresh=1" : "");

  try {
    const response = await fetcher(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: options.signal,
    });
    if (!response || !response.ok) return null;
    const json: unknown = await response.json();
    const valid = LivingAmenitiesClientResultSchema.safeParse(json);
    if (!valid.success) return null;
    const result: LivingAmenitiesClientResult = {
      ok: true,
      center: valid.data.center,
      counts: valid.data.counts,
      ...(valid.data.nearestMetro ? { nearestMetro: valid.data.nearestMetro } : {}),
      highlights: valid.data.highlights.map((h) => ({
        id: h.id,
        name: h.name,
        category: h.category,
        subLabel: h.subLabel,
        distanceMeters: h.distanceMeters,
        longitude: h.longitude,
        latitude: h.latitude,
      })),
      envSignals: valid.data.envSignals.map((s) => ({
        id: s.id,
        kind: s.kind,
        distanceMeters: s.distanceMeters,
        ...(s.name ? { name: s.name } : {}),
        note: s.note,
      })),
      provider: valid.data.provider,
      attribution: valid.data.attribution,
      cached: valid.data.cached,
      warnings: valid.data.warnings,
    };
    setBoundedCache(cache, cacheKey, result);
    return result;
  } catch {
    return null;
  }
}
