import { z } from "zod";
import { Wgs84CoordinateSchema, type Wgs84Coordinate } from "./geo.js";

const A_ELLIPSOID = 6378245.0;
const EE_ELLIPSOID = 0.006693421622965943;
export const EARTH_RADIUS_METERS = 6_378_137;
export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;

export function isMainlandChinaGcjBounds(longitude: number, latitude: number): boolean {
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= 72.004 &&
    longitude <= 137.8347 &&
    latitude >= 0.8293 &&
    latitude <= 55.8271
  );
}

function transformLatOffset(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLonOffset(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}

function computeGcjDelta(lon: number, lat: number): { dLon: number; dLat: number } {
  const dLatRaw = transformLatOffset(lon - 105.0, lat - 35.0);
  const dLonRaw = transformLonOffset(lon - 105.0, lat - 35.0);
  const radLat = lat * DEG_TO_RAD;
  let magic = Math.sin(radLat);
  magic = 1 - EE_ELLIPSOID * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const dLat = (dLatRaw * 180.0) / (((A_ELLIPSOID * (1 - EE_ELLIPSOID)) / (magic * sqrtMagic)) * Math.PI);
  const dLon = (dLonRaw * 180.0) / ((A_ELLIPSOID / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { dLon, dLat };
}

/** Converts WGS-84 coordinates into GCJ-02 for domestic providers such as Amap. */
export function wgs84ToGcj02(wgsLon: number, wgsLat: number): { longitude: number; latitude: number } {
  if (!isMainlandChinaGcjBounds(wgsLon, wgsLat)) {
    return { longitude: wgsLon, latitude: wgsLat };
  }
  const { dLon, dLat } = computeGcjDelta(wgsLon, wgsLat);
  return {
    longitude: Number((wgsLon + dLon).toFixed(7)),
    latitude: Number((wgsLat + dLat).toFixed(7)),
  };
}

/** Iterative sub-decimeter GCJ-02 to WGS-84 inverse transformation. */
export function gcj02ToWgs84Coord(gcjLon: number, gcjLat: number): { longitude: number; latitude: number } {
  if (!isMainlandChinaGcjBounds(gcjLon, gcjLat)) {
    return { longitude: gcjLon, latitude: gcjLat };
  }
  let wgsLon = gcjLon;
  let wgsLat = gcjLat;
  for (let index = 0; index < 3; index++) {
    const { dLon, dLat } = computeGcjDelta(wgsLon, wgsLat);
    wgsLon = gcjLon - dLon;
    wgsLat = gcjLat - dLat;
  }
  return {
    longitude: Number(wgsLon.toFixed(7)),
    latitude: Number(wgsLat.toFixed(7)),
  };
}

/** Quantizes private personal anchors to ~100m (0.001°) before caching or outbound routing. */
export function quantizeOriginGrid100m(coord: Wgs84Coordinate): {
  gridKey: string;
  snapped: Wgs84Coordinate;
} {
  const parsed = Wgs84CoordinateSchema.parse(coord);
  const lat = Number(parsed.latitude.toFixed(3));
  const lon = Number(parsed.longitude.toFixed(3));
  return {
    gridKey: `${lat.toFixed(3)},${lon.toFixed(3)}`,
    snapped: {
      latitude: lat,
      longitude: lon,
      coordinateSystem: "WGS84",
    },
  };
}

export const PersonalAnchorKindSchema = z.enum([
  "home",
  "rental-candidate",
  "partner-work",
  "custom",
]);
export type PersonalAnchorKind = z.infer<typeof PersonalAnchorKindSchema>;

export const PersonalAnchorSchema = z.object({
  id: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(80),
  kind: PersonalAnchorKindSchema,
  coordinates: Wgs84CoordinateSchema,
  city: z.string().trim().max(80).optional(),
  district: z.string().trim().max(80).optional(),
  streetAddress: z.string().trim().max(240).optional(),
  updatedAt: z.string().trim().min(1).max(64),
}).strict();
export type PersonalAnchor = z.infer<typeof PersonalAnchorSchema>;

export const CommuteModeSchema = z.enum(["transit", "cycling", "driving", "walking"]);
export type CommuteMode = z.infer<typeof CommuteModeSchema>;

export const DepartureSlotSchema = z.enum(["morning-peak", "daytime", "evening-peak"]);
export type DepartureSlot = z.infer<typeof DepartureSlotSchema>;

export const CommuteLegKindSchema = z.enum(["walk", "metro", "bus", "cycle", "drive"]);
export type CommuteLegKind = z.infer<typeof CommuteLegKindSchema>;

export const CommuteLegSchema = z.object({
  kind: CommuteLegKindSchema,
  label: z.string().trim().min(1).max(200),
  lineColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  durationMinutes: z.number().finite().nonnegative().max(1440),
  distanceMeters: z.number().finite().nonnegative().max(5_000_000),
  stopsCount: z.number().int().nonnegative().max(200).optional(),
  fromStop: z.string().trim().max(120).optional(),
  toStop: z.string().trim().max(120).optional(),
  coordinates: z.array(z.tuple([z.number().finite(), z.number().finite()])).max(2000),
}).strict();
export type CommuteLeg = z.infer<typeof CommuteLegSchema>;

export const CommuteConfidenceSchema = z.enum([
  "exact-route",
  "road-network",
  "offline-metro",
  "offline-circuity",
]);
export type CommuteConfidence = z.infer<typeof CommuteConfidenceSchema>;

export const CommuteProviderIdSchema = z.enum([
  "amap",
  "osrm",
  "offline-metro",
  "offline-circuity",
]);
export type CommuteProviderId = z.infer<typeof CommuteProviderIdSchema>;

export const CommuteRouteQuoteSchema = z.object({
  destinationId: z.string().trim().min(1).max(240),
  mode: CommuteModeSchema,
  departureSlot: DepartureSlotSchema,
  durationMinutes: z.number().finite().nonnegative().max(1440),
  distanceMeters: z.number().finite().nonnegative().max(20_000_000),
  transfersCount: z.number().int().nonnegative().max(20).optional(),
  walkingMeters: z.number().finite().nonnegative().max(500_000).optional(),
  transitCostCny: z.number().finite().nonnegative().max(5000).optional(),
  confidence: CommuteConfidenceSchema,
  provider: CommuteProviderIdSchema,
  precision: z.enum(["exact-office", "street-approx"]),
  legs: z.array(CommuteLegSchema).max(40),
  polyline: z.array(z.tuple([z.number().finite(), z.number().finite()])).max(4000),
  observedAt: z.string().trim().min(1).max(64),
}).strict();
export type CommuteRouteQuote = z.infer<typeof CommuteRouteQuoteSchema>;

export const CommuteDestinationInputSchema = z.object({
  id: z.string().trim().min(1).max(240),
  coordinates: Wgs84CoordinateSchema,
  precision: z.enum(["street", "address", "manual"]).default("address"),
  cityHint: z.string().trim().max(80).optional(),
}).strict();
export type CommuteDestinationInput = z.infer<typeof CommuteDestinationInputSchema>;

export const CommuteBatchRequestSchema = z.object({
  origin: Wgs84CoordinateSchema,
  originCityHint: z.string().trim().max(80).optional(),
  destinations: z.array(CommuteDestinationInputSchema).min(1).max(25),
  mode: CommuteModeSchema.default("transit"),
  departureSlot: DepartureSlotSchema.default("morning-peak"),
  forceRefresh: z.boolean().optional().default(false),
}).strict();
export type CommuteBatchRequest = z.infer<typeof CommuteBatchRequestSchema>;

export const CommuteBatchResponseSchema = z.object({
  ok: z.literal(true),
  originGridKey: z.string().min(1).max(64),
  mode: CommuteModeSchema,
  departureSlot: DepartureSlotSchema,
  amapAvailable: z.boolean(),
  amapInvalidKey: z.boolean().optional(),
  quotes: z.array(CommuteRouteQuoteSchema).max(25),
  warnings: z.array(z.string().max(400)).max(20),
}).strict();
export type CommuteBatchResponse = z.infer<typeof CommuteBatchResponseSchema>;
