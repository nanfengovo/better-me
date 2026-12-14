import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { OfficeAddressCandidateSchema, SourceDefinitionSchema, ToolError, type JobLocation, type OfficeAddressCandidate, type ToolHandlerContext } from "@better-me/opportunities";
import { SourceTransportError, type SourceTransport } from "@better-me/source-adapters";
import type { OfficeAddressProvider } from "./office-address.js";
import countryCatalog from "../../../config/geography/countries.json" with { type: "json" };

/** Host opt-in only. Never autocomplete or bulk-geocode the job index against this public service. */
export const OfficeGeocoderConfigSchema = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("nominatim") }).strict(),
  z.object({ provider: z.literal("amap"), key: z.string().trim().min(1).optional() }).strict(),
]);
export type OfficeGeocoderConfig = z.infer<typeof OfficeGeocoderConfigSchema>;
const endpoint = "https://nominatim.openstreetmap.org/search";
const countries = new Set(countryCatalog.countries);
const policy = SourceDefinitionSchema.parse({
  sourceId: "host-office-address-nominatim", name: "OpenStreetMap Nominatim address lookup", adapterId: "office-address-nominatim", adapterVersion: "1",
  capabilities: ["discover-sources"], runtime: ["local-service"], entityType: "company-directory", enabled: true, status: "active", entryUrl: endpoint,
  remoteFilters: [], endpointPolicy: { allowedHosts: ["nominatim.openstreetmap.org"], allowedPathPrefixes: ["/search"], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
  attribution: { label: "© OpenStreetMap contributors · Nominatim", homepageUrl: "https://www.openstreetmap.org/copyright", usage: "link-only", requiresAttribution: true },
  refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 5, maxPages: 1, requestsPerMinute: 50 },
});
const scalar = z.string().trim().min(1).max(2000);
const point = z.object({
  place_rank: z.number().int(), osm_type: z.enum(["node", "way", "relation"]), osm_id: z.number().int().positive().safe(),
  lat: scalar, lon: scalar, display_name: scalar, class: z.string().max(200).optional(), category: z.string().max(200).optional(), type: z.string().max(200).optional(),
  address: z.record(z.string(), z.string().max(2000)),
}).passthrough();
const payload = z.array(z.unknown()).max(5);
const lookupText = (max: number) => z.string().refine(value => !/[\p{Cc}\p{Cs}]/u.test(value), "Use plain address text.").transform(value => value.trim()).pipe(z.string().min(1).max(max));
const constraintsSchema = z.object({ locality: lookupText(200).optional(), postalCode: lookupText(100).optional() }).strict();
const searchSchema = constraintsSchema.extend({ query: lookupText(2000) });
type OfficeAddressConstraints = z.infer<typeof constraintsSchema>;
const localityFields = ["city", "town", "village", "municipality"] as const;
const normalizedLocality = (value: string) => value.trim().toLowerCase();
const normalizedPostalCode = (value: string) => value.replace(/[\s-]/gu, "").toUpperCase();

/** Only provider-disclosed house/road points qualify. A country, city, postcode or road is never an office candidate. */
export function parseNominatimOfficeCandidates(value: unknown, countryCode?: string, options: OfficeAddressConstraints = {}): OfficeAddressCandidate[] {
  const parsed = payload.safeParse(value);
  if (!parsed.success) throw new ToolError("source-changed");
  const constraints = constraintsSchema.safeParse(options);
  if (!constraints.success) throw new ToolError("invalid-input");
  const candidates: OfficeAddressCandidate[] = [];
  for (const row of parsed.data) {
    const result = point.safeParse(row);
    if (!result.success) continue;
    const item = result.data, address = item.address;
    const country = address.country_code?.toUpperCase();
    const road = address.road ?? address.pedestrian ?? address.residential;
    const category = item.category ?? item.class;
    // Nominatim represents address-only OSM house points as place/house, unlike place/city.
    // They still need a door number, road and address rank; category alone is not precision.
    if (item.place_rank !== 30 || !road?.trim() || !address.house_number?.trim() || !country || !countries.has(country)
      || countryCode && country !== countryCode || ["boundary", "highway"].includes(category ?? "") || category === "place" && item.type !== "house") continue;
    // A state/county can share a city name. Only explicit provider settlement fields prove locality.
    if (constraints.data.locality && !localityFields.some(field => address[field]
      && normalizedLocality(address[field]) === normalizedLocality(constraints.data.locality!))) continue;
    // Preserve significant digits (including leading zeroes); do not infer missing postal codes.
    if (constraints.data.postalCode && (!address.postcode
      || normalizedPostalCode(address.postcode) !== normalizedPostalCode(constraints.data.postalCode))) continue;
    const number = (text: string) => /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
    const coordinates = { latitude: number(item.lat), longitude: number(item.lon), coordinateSystem: "WGS84" as const };
    const evidenceUrl = `https://www.openstreetmap.org/${item.osm_type}/${item.osm_id}`;
    const proposal = { basis: "manual-user-confirmation", countryCode: country, formattedAddress: item.display_name,
      streetAddress: `${road} ${address.house_number}`, ...(address.postcode?.trim() ? { postalCode: address.postcode } : {}),
      coordinates, evidenceUrl, coordinateMeaning: category === "building" ? "building" : "site" };
    const candidate = OfficeAddressCandidateSchema.safeParse({
      id: `osm-office-${createHash("sha256").update(JSON.stringify({ evidenceUrl, proposal })).digest("hex")}`, providerId: "nominatim",
      proposal, attribution: "© OpenStreetMap contributors · ODbL · https://www.openstreetmap.org/copyright", evidenceUrl, estimated: true, verification: "unverified",
    });
    if (candidate.success && !candidates.some(entry => entry.id === candidate.data.id)) candidates.push(candidate.data);
  }
  return candidates;
}

/** One bounded GET per explicit query, with a process-wide provider instance, 1.1 s gate and a bounded 15 min cache. */
export function createNominatimOfficeProvider(transport: SourceTransport, options: { now?: () => number } = {}): OfficeAddressProvider {
  const now = options.now ?? Date.now;
  let nextRequestAt = -Infinity, pending = false;
  const cache = new Map<string, { at: number; candidates: OfficeAddressCandidate[] }>();
  const rateLimit = (seconds = 60) => { nextRequestAt = Math.max(nextRequestAt, now() + Math.max(1.1, Math.min(31_536_000, seconds)) * 1000); };
  return Object.freeze({ providerId: "nominatim", async search(input: { query: string; location: JobLocation; locality?: string; postalCode?: string }, context: ToolHandlerContext) {
    context.throwIfCancelled();
    const parsedInput = searchSchema.safeParse({ query: input.query,
      ...(input.locality !== undefined ? { locality: input.locality } : {}), ...(input.postalCode !== undefined ? { postalCode: input.postalCode } : {}),
    });
    if (!parsedInput.success || input.location.kind !== "office") throw new ToolError("invalid-input");
    const { query, ...constraints } = parsedInput.data;
    const key = JSON.stringify([query, input.location.countryCode ?? null, constraints.locality ?? null, constraints.postalCode ?? null]);
    const cached = cache.get(key);
    if (cached && now() - cached.at >= 0 && now() - cached.at < 900_000) return structuredClone(cached.candidates);
    if (pending || now() < nextRequestAt) throw new ToolError("rate-limited");
    pending = true; nextRequestAt = now() + 1100;
    try {
      const url = new URL(endpoint);
      if (constraints.locality || constraints.postalCode) {
        url.searchParams.set("street", query);
        if (constraints.locality) url.searchParams.set("city", constraints.locality);
        if (constraints.postalCode) url.searchParams.set("postalcode", constraints.postalCode);
      } else url.searchParams.set("q", query);
      url.searchParams.set("format", "jsonv2"); url.searchParams.set("addressdetails", "1"); url.searchParams.set("limit", "5");
      if (input.location.countryCode) url.searchParams.set("countrycodes", input.location.countryCode.toLowerCase());
      const response = await transport.request({ url: url.toString(), source: policy, context: { ...context, observedAt: new Date(now()).toISOString() }, headers: { accept: "application/json" } });
      context.throwIfCancelled();
      if (response.status === 429) {
        const retry = response.headers["retry-after"];
        const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : retry ? (Date.parse(retry) - now()) / 1000 : 60;
        rateLimit(Number.isFinite(seconds) ? seconds : 60); throw new ToolError("rate-limited");
      }
      if ([401, 403].includes(response.status)) throw new ToolError("needs-auth");
      if (response.status !== 200 || response.url !== url.toString() || response.headers["content-type"] && !/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(response.headers["content-type"])) throw new ToolError("source-changed");
      if (new TextEncoder().encode(response.text).byteLength > 512 * 1024) throw new ToolError("budget-exceeded");
      let value: unknown;
      try { value = JSON.parse(response.text) as unknown; } catch { throw new ToolError("source-changed"); }
      const candidates = parseNominatimOfficeCandidates(value, input.location.countryCode, constraints);
      context.throwIfCancelled();
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: now(), candidates: structuredClone(candidates) });
      return candidates;
    } catch (error) {
      if (error instanceof SourceTransportError && error.code === "rate-limited") rateLimit(error.retryAfterSeconds);
      if (error instanceof SourceTransportError) throw new ToolError(error.code === "rate-limited" ? "rate-limited" : error.code === "timeout" ? "timeout" : error.code === "cancelled" ? "cancelled" : [401, 403].includes(error.status ?? 0) ? "needs-auth" : error.code === "response-too-large" ? "budget-exceeded" : "source-changed");
      throw error;
    } finally { pending = false; nextRequestAt = Math.max(nextRequestAt, now() + 1100); }
  } });
}

const A_ELLIPSOID = 6378245.0;
const EE_ELLIPSOID = 0.006693421622965943;

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * (2.0 / 3.0);
  ret += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * (2.0 / 3.0);
  ret += (160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * (2.0 / 3.0);
  return ret;
}

function transformLon(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * (2.0 / 3.0);
  ret += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * (2.0 / 3.0);
  ret += (150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * (2.0 / 3.0);
  return ret;
}

/** Precise iterative GCJ-02 to WGS-84 coordinate transformation (sub-decimeter accuracy). */
export function gcj02ToWgs84(gcjLon: number, gcjLat: number): { longitude: number; latitude: number } {
  if (gcjLon < 72.004 || gcjLon > 137.8347 || gcjLat < 0.8293 || gcjLat > 55.8271) {
    return { longitude: gcjLon, latitude: gcjLat };
  }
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
    longitude: Number(wgsLon.toFixed(7)),
    latitude: Number(wgsLat.toFixed(7)),
  };
}

const amapPolicy = SourceDefinitionSchema.parse({
  sourceId: "host-office-address-amap", name: "AMap Web Service geocoding lookup", adapterId: "office-address-amap", adapterVersion: "1",
  capabilities: ["discover-sources"], runtime: ["local-service"], entityType: "company-directory", enabled: true, status: "active", entryUrl: "https://restapi.amap.com/v3/geocode/geo",
  remoteFilters: [], endpointPolicy: { allowedHosts: ["restapi.amap.com"], allowedPathPrefixes: ["/v3/geocode/geo", "/v3/place/text"], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
  attribution: { label: "© 高德开放平台 · 地理编码与POI服务", homepageUrl: "https://lbs.amap.com/", usage: "link-only", requiresAttribution: true },
  refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 5, maxPages: 1, requestsPerMinute: 50 },
});

const amapGeocodeItem = z.object({
  formatted_address: z.string().trim().min(1).max(2000),
  country: z.union([z.string().max(200), z.array(z.unknown())]).optional(),
  province: z.union([z.string().max(200), z.array(z.unknown())]).optional(),
  city: z.union([z.string().max(200), z.array(z.unknown())]).optional(),
  district: z.union([z.string().max(200), z.array(z.unknown())]).optional(),
  street: z.union([z.string().max(1000), z.array(z.unknown())]).optional(),
  number: z.union([z.string().max(200), z.array(z.unknown())]).optional(),
  postcode: z.union([z.string().max(64), z.array(z.unknown())]).optional(),
  location: z.string().regex(/^-?\d+(?:\.\d+)?[,-]-?\d+(?:\.\d+)?$/),
  level: z.string().max(200).optional(),
}).passthrough();

const amapPayloadSchema = z.object({
  status: z.string(),
  info: z.string(),
  infocode: z.string().optional(),
  count: z.union([z.string(), z.number()]).optional(),
  geocodes: z.array(amapGeocodeItem).optional(),
}).passthrough();

const amapBuildingLevels = new Set(["门牌号", "楼宇", "商务住宅", "兴趣点", "单元号"]);

export function parseAmapOfficeCandidates(value: unknown, countryCode?: string, options: OfficeAddressConstraints = {}): OfficeAddressCandidate[] {
  const parsed = amapPayloadSchema.safeParse(value);
  if (!parsed.success) throw new ToolError("source-changed");
  if (parsed.data.status !== "1") {
    const code = parsed.data.infocode ?? "";
    if (code === "10001" || code === "10002") throw new ToolError("needs-auth");
    if (code === "10003" || code === "10004" || code === "10044") throw new ToolError("rate-limited");
    throw new ToolError("source-changed");
  }
  const constraints = constraintsSchema.safeParse(options);
  if (!constraints.success) throw new ToolError("invalid-input");
  const candidates: OfficeAddressCandidate[] = [];
  const requestedCountry = countryCode?.trim().toUpperCase();
  const allowedCountries = new Set(["CN", "HK", "MO", "TW"]);
  const normalizePostal = (raw: string) => raw.replace(/[\s-]+/g, "").toUpperCase();
  const requiredPostal = constraints.data.postalCode ? normalizePostal(constraints.data.postalCode) : undefined;
  const geocodes = parsed.data.geocodes ?? [];
  for (const item of geocodes) {
    if (!item.level || !amapBuildingLevels.has(item.level)) continue;
    if (requestedCountry && !allowedCountries.has(requestedCountry)) continue;
    const country = typeof item.country === "string" ? item.country.trim() : "";
    if (country && !["中国", "CN", "中国香港", "香港", "HK", "中国澳门", "澳门", "MO", "中国台湾", "台湾", "TW"].includes(country)) continue;

    const city = typeof item.city === "string" ? item.city.trim() : "";
    const district = typeof item.district === "string" ? item.district.trim() : "";
    const province = typeof item.province === "string" ? item.province.trim() : "";
    const regionProbe = `${country} ${province} ${city}`;
    const resolvedCountryCode = /香港|\bHK\b/i.test(regionProbe)
      ? "HK"
      : /澳门|\bMO\b/i.test(regionProbe)
        ? "MO"
        : /台湾|\bTW\b/i.test(regionProbe)
          ? "TW"
          : "CN";
    if (requestedCountry && resolvedCountryCode !== requestedCountry) continue;

    if (requiredPostal) {
      const candidatePostal = typeof item.postcode === "string" ? normalizePostal(item.postcode) : "";
      if (!candidatePostal || candidatePostal !== requiredPostal) continue;
    }

    if (constraints.data.locality) {
      const loc = constraints.data.locality.toLowerCase().trim();
      const match = (city && city.toLowerCase().includes(loc)) ||
                    (district && district.toLowerCase().includes(loc)) ||
                    (province && province.toLowerCase().includes(loc)) ||
                    item.formatted_address.toLowerCase().includes(loc);
      if (!match) continue;
    }

    const street = typeof item.street === "string" ? item.street.trim() : "";
    const num = typeof item.number === "string" ? item.number.trim() : "";
    const streetAddress = street && num ? `${street} ${num}` : street || item.formatted_address;

    const [lonStr, latStr] = item.location.split(",");
    const gcjLon = Number(lonStr);
    const gcjLat = Number(latStr);
    if (!Number.isFinite(gcjLon) || !Number.isFinite(gcjLat)) continue;

    const wgs = gcj02ToWgs84(gcjLon, gcjLat);
    const evidenceUrl = "https://lbs.amap.com/api/webservice/guide/api/georegeo";
    const coordinateMeaning = (item.level === "楼宇" || item.level === "商务住宅") ? "building" as const : "site" as const;

    const proposal = {
      basis: "manual-user-confirmation" as const,
      countryCode: resolvedCountryCode,
      formattedAddress: item.formatted_address,
      streetAddress,
      coordinates: { latitude: wgs.latitude, longitude: wgs.longitude, coordinateSystem: "WGS84" as const },
      evidenceUrl,
      coordinateMeaning,
    };

    const candidate = OfficeAddressCandidateSchema.safeParse({
      id: `amap-office-${createHash("sha256").update(JSON.stringify({ evidenceUrl, proposal })).digest("hex")}`,
      providerId: "amap",
      proposal,
      attribution: "© 高德开放平台 · 地理编码服务",
      evidenceUrl,
      estimated: true,
      verification: "unverified",
    });

    if (candidate.success && !candidates.some(entry => entry.id === candidate.data.id)) {
      candidates.push(candidate.data);
    }
  }
  return candidates;
}

const amapPoiItem = z.object({
  id: z.string().max(128).optional(),
  name: z.string().trim().min(1).max(1000),
  address: z.union([z.string().max(1000), z.array(z.unknown())]).optional(),
  pname: z.union([z.string().max(200), z.array(z.unknown())]).optional(),
  cityname: z.union([z.string().max(200), z.array(z.unknown())]).optional(),
  adname: z.union([z.string().max(200), z.array(z.unknown())]).optional(),
  location: z.string().regex(/^-?\d+(?:\.\d+)?[,-]-?\d+(?:\.\d+)?$/),
}).passthrough();

const amapPoiPayloadSchema = z.object({
  status: z.string(),
  info: z.string(),
  infocode: z.string().optional(),
  pois: z.array(amapPoiItem).optional(),
}).passthrough();

export function parseAmapPoiCandidates(value: unknown, countryCode?: string, options: OfficeAddressConstraints = {}): OfficeAddressCandidate[] {
  const parsed = amapPoiPayloadSchema.safeParse(value);
  if (!parsed.success) throw new ToolError("source-changed");
  if (parsed.data.status !== "1") {
    const code = parsed.data.infocode ?? "";
    if (code === "10001" || code === "10002") throw new ToolError("needs-auth");
    if (code === "10003" || code === "10004" || code === "10044") throw new ToolError("rate-limited");
    throw new ToolError("source-changed");
  }
  const constraints = constraintsSchema.safeParse(options);
  if (!constraints.success) throw new ToolError("invalid-input");
  const requestedCountry = countryCode?.trim().toUpperCase();
  const allowedCountries = new Set(["CN", "HK", "MO", "TW"]);
  if (requestedCountry && !allowedCountries.has(requestedCountry)) return [];

  const candidates: OfficeAddressCandidate[] = [];
  for (const poi of (parsed.data.pois ?? []).slice(0, 5)) {
    const pname = typeof poi.pname === "string" ? poi.pname.trim() : "";
    const cityname = typeof poi.cityname === "string" ? poi.cityname.trim() : "";
    const adname = typeof poi.adname === "string" ? poi.adname.trim() : "";
    const addr = typeof poi.address === "string" ? poi.address.trim() : "";
    const regionProbe = `${pname} ${cityname} ${adname}`;
    const resolvedCountryCode = /香港|\bHK\b/i.test(regionProbe)
      ? "HK"
      : /澳门|\bMO\b/i.test(regionProbe)
        ? "MO"
        : /台湾|\bTW\b/i.test(regionProbe)
          ? "TW"
          : "CN";
    if (requestedCountry && resolvedCountryCode !== requestedCountry) continue;
    if (constraints.data.locality) {
      const loc = constraints.data.locality.toLowerCase().trim();
      if (!`${regionProbe} ${addr} ${poi.name}`.toLowerCase().includes(loc)) continue;
    }

    const [lonStr, latStr] = poi.location.split(",");
    const gcjLon = Number(lonStr);
    const gcjLat = Number(latStr);
    if (!Number.isFinite(gcjLon) || !Number.isFinite(gcjLat)) continue;

    const wgs = gcj02ToWgs84(gcjLon, gcjLat);
    const formattedAddress = `${cityname || pname}${adname}${addr ? `${addr} ` : ""}${poi.name}`.trim();
    const streetAddress = addr || poi.name;
    const evidenceUrl = poi.id
      ? `https://ditu.amap.com/place/${encodeURIComponent(poi.id)}`
      : "https://lbs.amap.com/api/webservice/guide/api/search";
    const coordinateMeaning = /(?:大厦|大楼|座|号楼|写字楼|中心)/.test(poi.name) ? "building" as const : "site" as const;

    const proposal = {
      basis: "manual-user-confirmation" as const,
      countryCode: resolvedCountryCode,
      formattedAddress,
      streetAddress,
      coordinates: { latitude: wgs.latitude, longitude: wgs.longitude, coordinateSystem: "WGS84" as const },
      evidenceUrl,
      coordinateMeaning,
    };

    const candidate = OfficeAddressCandidateSchema.safeParse({
      id: `amap-poi-${createHash("sha256").update(JSON.stringify({ evidenceUrl, proposal })).digest("hex")}`,
      providerId: "amap",
      proposal,
      attribution: "© 高德开放平台 · POI 搜索服务",
      evidenceUrl,
      estimated: true,
      verification: "unverified",
    });
    if (candidate.success && !candidates.some(entry => entry.id === candidate.data.id)) {
      candidates.push(candidate.data);
    }
  }
  return candidates;
}

export function resolveAmapApiKey(explicitKey?: string, dataDirectory?: string): string | undefined {
  if (explicitKey !== undefined) {
    const trimmed = explicitKey.trim();
    return trimmed || undefined;
  }
  const envKey = process.env.AMAP_KEY?.trim() || process.env.AMAP_WEB_KEY?.trim();
  if (envKey) return envKey;
  const keyPath = dataDirectory
    ? join(dataDirectory, "amap.key")
    : join(homedir(), "Library", "Application Support", "BetterMe", "job-atlas", "amap.key");
  try {
    if (existsSync(keyPath)) {
      const content = readFileSync(keyPath, "utf8").trim();
      if (content && /^[A-Za-z0-9_-]{16,128}$/.test(content)) return content;
    }
  } catch { /* ignore read failure */ }
  return undefined;
}

export const CITY_AREA_CODE_MAP: Record<string, string> = {
  上海: "021", 上海市: "021",
  北京: "010", 北京市: "010",
  广州: "020", 广州市: "020",
  深圳: "0755", 深圳市: "0755",
  杭州: "0571", 杭州市: "0571",
  成都: "028", 成都市: "028",
  武汉: "027", 武汉市: "027",
  南京: "025", 南京市: "025",
  苏州: "0512", 苏州市: "0512",
  西安: "029", 西安市: "029",
  重庆: "023", 重庆市: "023",
  天津: "022", 天津市: "022",
  合肥: "0551", 合肥市: "0551",
  长沙: "0731", 长沙市: "0731",
  厦门: "0592", 厦门市: "0592",
  青岛: "0532", 青岛市: "0532",
  大连: "0411", 大连市: "0411",
  宁波: "0574", 宁波市: "0574",
  无锡: "0510", 无锡市: "0510",
  郑州: "0371", 郑州市: "0371",
  东莞: "0769", 东莞市: "0769",
  佛山: "0757", 佛山市: "0757",
  珠海: "0756", 珠海市: "0756",
  济南: "0531", 济南市: "0531",
  福州: "0591", 福州市: "0591",
  沈阳: "024", 沈阳市: "024",
  哈尔滨: "0451", 哈尔滨市: "0451",
  长春: "0431", 长春市: "0431",
  昆明: "0871", 昆明市: "0871",
  贵阳: "0851", 贵阳市: "0851",
  南宁: "0771", 南宁市: "0771",
  海口: "0898", 海口市: "0898",
  兰州: "0931", 兰州市: "0931",
  银川: "0951", 银川市: "0951",
  西宁: "0971", 西宁市: "0971",
  乌鲁木齐: "0991", 乌鲁木齐市: "0991",
  呼和浩特: "0471", 呼和浩特市: "0471",
  南昌: "0791", 南昌市: "0791",
  太原: "0351", 太原市: "0351",
  石家庄: "0311", 石家庄市: "0311",
  香港: "852",
  澳门: "853",
  台北: "886",
};

export function resolveCityCode(locality?: string, query?: string): string {
  const loc = (locality ?? "").trim();
  if (loc) {
    if (CITY_AREA_CODE_MAP[loc]) return CITY_AREA_CODE_MAP[loc]!;
    for (const [k, v] of Object.entries(CITY_AREA_CODE_MAP)) {
      if (loc.includes(k) || k.includes(loc)) return v;
    }
  }
  const q = (query ?? "").trim();
  if (q) {
    for (const [k, v] of Object.entries(CITY_AREA_CODE_MAP)) {
      if (q.startsWith(k) || q.includes(k)) return v;
    }
  }
  return loc.replace(/[^A-Za-z0-9]/g, "") || "000";
}

/** Fast 32-bit FNV-1a hash function for deterministic character n-gram projection. */
function fnv1a(str: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Normalizes address text for semantic embedding by stripping common whitespace,
 * punctuation, and standard administrative prefixes (province, city, district).
 */
export function cleanAddressText(text: string): string {
  let t = text.toLowerCase().replace(/[\s,，.。;；/\\()（）\-—_]/g, "");
  t = t.replace(/^[^\d]{2,6}(?:省|市)/, "");
  t = t.replace(/^[^\d]{2,6}(?:市|区|县)/, "");
  t = t.replace(/\s*\d+[-号]?[楼层室栋座]/g, "");
  t = t.replace(/\s*[A-Za-z0-9]+[座栋单元]/g, "");
  return t;
}

/**
 * Extracts recognizable landmark text from an address by stripping administrative prefixes
 * as well as road and door number patterns.
 */
export function extractLandmarkText(text: string): string {
  let t = cleanAddressText(text);
  t = t.replace(/[^\d\s,，]{2,15}[路街道巷弄道]\s*\d+[-至到]?\d*号?/g, "");
  return t.trim();
}

/**
 * Creates a normalized 256-dimensional semantic embedding vector using character
 * uni-gram, bi-gram, and tri-gram feature projection with L2 normalization (pure TS, zero-dependency).
 */
export function createAddressEmbedding(text: string, dim: number = 256): Float32Array {
  const clean = cleanAddressText(text);
  const vec = new Float32Array(dim);
  if (!clean) return vec;

  for (let i = 0; i < clean.length; i++) {
    const slot = fnv1a(clean[i]!) % dim;
    vec[slot] = (vec[slot] ?? 0) + 1.0;
  }
  for (let i = 0; i < clean.length - 1; i++) {
    const slot = fnv1a(clean.slice(i, i + 2)) % dim;
    vec[slot] = (vec[slot] ?? 0) + 1.5;
  }
  for (let i = 0; i < clean.length - 2; i++) {
    const slot = fnv1a(clean.slice(i, i + 3)) % dim;
    vec[slot] = (vec[slot] ?? 0) + 2.0;
  }

  let sumSq = 0;
  for (let i = 0; i < dim; i++) {
    const val = vec[i] ?? 0;
    sumSq += val * val;
  }
  if (sumSq > 0) {
    const inv = 1 / Math.sqrt(sumSq);
    for (let i = 0; i < dim; i++) {
      vec[i] = (vec[i] ?? 0) * inv;
    }
  }
  return vec;
}

/**
 * Calculates the cosine similarity between two normalized vectors (dot product).
 * Returns a value in [0.0, 1.0].
 */
export function cosineSimilarity(a: Float32Array | number[], b: Float32Array | number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return Math.max(0, Math.min(1, dot));
}

/** Exact reuse preserves the original query and every disclosed geographic discriminator. */
export function normalizeAddressKey(locality?: string, query?: string, context: {
  countryCode?: string; postalCode?: string; city?: string; region?: string;
} = {}): string {
  const normalize = (value: string | undefined) => value?.normalize("NFKC").trim().replace(/\s+/g, " ") || null;
  return JSON.stringify(["amap-address-v2", ...[query, locality, context.countryCode, context.postalCode, context.city, context.region].map(normalize)]);
}

const AmapCacheRecordSchema = z.object({ at: z.number().finite(), candidates: z.array(OfficeAddressCandidateSchema).min(1).max(5) }).strict();
type AmapCacheRecord = z.infer<typeof AmapCacheRecordSchema>;
const persistentCacheLifetime = 30 * 86_400_000;

export function createAmapOfficeProvider(transport: SourceTransport, options: { key?: string; dataDirectory?: string; now?: () => number } = {}): OfficeAddressProvider {
  const now = options.now ?? Date.now;
  let nextRequestAt = -Infinity, pending = false;
  const cache = new Map<string, { at: number; candidates: OfficeAddressCandidate[] }>();
  const rateLimit = (seconds = 60) => { nextRequestAt = Math.max(nextRequestAt, now() + Math.max(1.1, Math.min(31_536_000, seconds)) * 1000); };

  const persistentCachePath = options.dataDirectory ? join(options.dataDirectory, "geo-address-cache-v2.json") : undefined;
  const persistentMap = new Map<string, AmapCacheRecord>();
  if (persistentCachePath && existsSync(persistentCachePath)) {
    try {
      const data: unknown = JSON.parse(readFileSync(persistentCachePath, "utf8"));
      if (data && typeof data === "object" && !Array.isArray(data)) for (const [key, value] of Object.entries(data).slice(-2000)) {
        const parsed = AmapCacheRecordSchema.safeParse(value);
        if (parsed.success && now() - parsed.data.at >= 0 && now() - parsed.data.at < persistentCacheLifetime) persistentMap.set(key, parsed.data);
      }
    } catch { /* Ignore unusable cache data. */ }
  }

  let saveQueue: Promise<void> = Promise.resolve();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saveDirty = false;
  let lastSaveAt = -Infinity;
  const PERSISTENT_SAVE_DEBOUNCE_MS = 250;

  const flushPersistentCache = (): Promise<void> => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    if (!persistentCachePath || !saveDirty) return saveQueue;
    saveDirty = false;
    lastSaveAt = Date.now();
    const payload = JSON.stringify(Object.fromEntries(persistentMap));
    saveQueue = saveQueue.then(async () => {
      const staged = `${persistentCachePath}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await writeFile(staged, payload, { encoding: "utf8", mode: 0o600, flag: "wx" });
        await rename(staged, persistentCachePath);
      } catch { try { await rm(staged, { force: true }); } catch { /* Cache is optional. */ } }
    });
    return saveQueue;
  };

  const savePersistentCache = (): Promise<void> => {
    if (!persistentCachePath) return Promise.resolve();
    saveDirty = true;
    if (Date.now() - lastSaveAt >= PERSISTENT_SAVE_DEBOUNCE_MS) {
      return flushPersistentCache();
    }
    if (!saveTimer) {
      saveTimer = setTimeout(() => {
        saveTimer = undefined;
        void flushPersistentCache();
      }, PERSISTENT_SAVE_DEBOUNCE_MS);
      saveTimer.unref?.();
    }
    return saveQueue;
  };

  return Object.freeze({
    providerId: "amap",
    async search(input: { query: string; location: JobLocation; locality?: string; postalCode?: string }, context: ToolHandlerContext) {
      context.throwIfCancelled();
      const apiKey = resolveAmapApiKey(options.key, options.dataDirectory);
      if (!apiKey) throw new ToolError("needs-auth");

      const parsedInput = searchSchema.safeParse({
        query: input.query,
        ...(input.locality !== undefined ? { locality: input.locality } : {}),
        ...(input.postalCode !== undefined ? { postalCode: input.postalCode } : {}),
      });
      if (!parsedInput.success || input.location.kind !== "office") throw new ToolError("invalid-input");
      const { query, ...constraints } = parsedInput.data;

      const key = normalizeAddressKey(constraints.locality, query, { ...input.location,
        postalCode: constraints.postalCode ?? input.location.postalCode });
      const persistentHit = persistentMap.get(key);
      if (persistentHit && now() - persistentHit.at >= 0 && now() - persistentHit.at < persistentCacheLifetime) {
        return structuredClone(persistentHit.candidates);
      }
      const cached = cache.get(key);
      if (cached && now() - cached.at >= 0 && now() - cached.at < 900_000) return structuredClone(cached.candidates);
      if (pending || now() < nextRequestAt) throw new ToolError("rate-limited");
      pending = true; nextRequestAt = now() + 1100;

      try {
        const url = new URL("https://restapi.amap.com/v3/geocode/geo");
        url.searchParams.set("key", apiKey);
        url.searchParams.set("address", query);
        if (constraints.locality) url.searchParams.set("city", constraints.locality);
        url.searchParams.set("output", "JSON");

        const response = await transport.request({
          url: url.toString(),
          source: amapPolicy,
          context: { ...context, observedAt: new Date(now()).toISOString() },
          headers: { accept: "application/json" },
        });
        context.throwIfCancelled();

        if (response.status === 429) {
          const retry = response.headers["retry-after"];
          const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : 60;
          rateLimit(seconds);
          throw new ToolError("rate-limited");
        }
        if ([401, 403].includes(response.status)) throw new ToolError("needs-auth");
        if (response.status !== 200) throw new ToolError("source-changed");
        if (new TextEncoder().encode(response.text).byteLength > 512 * 1024) throw new ToolError("budget-exceeded");

        let value: unknown;
        try { value = JSON.parse(response.text) as unknown; } catch { throw new ToolError("source-changed"); }
        let candidates = parseAmapOfficeCandidates(value, input.location.countryCode, constraints);
        context.throwIfCancelled();

        // Fallback to AMap POI search (/v3/place/text) when street geocoding returns no building/door match (e.g. company/park names).
        let definitiveEmpty = true;
        if (!candidates.length && !constraints.postalCode) {
          const poiUrl = new URL("https://restapi.amap.com/v3/place/text");
          poiUrl.searchParams.set("key", apiKey);
          poiUrl.searchParams.set("keywords", query);
          if (constraints.locality) {
            poiUrl.searchParams.set("city", constraints.locality);
            poiUrl.searchParams.set("citylimit", "true");
          }
          poiUrl.searchParams.set("offset", "5");
          poiUrl.searchParams.set("page", "1");
          poiUrl.searchParams.set("output", "JSON");

          try {
            const poiResponse = await transport.request({
              url: poiUrl.toString(),
              source: amapPolicy,
              context: { ...context, observedAt: new Date(now()).toISOString() },
              headers: { accept: "application/json" },
            });
            context.throwIfCancelled();
            if (poiResponse.status === 429) {
              const retry = poiResponse.headers["retry-after"];
              const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : 60;
              rateLimit(seconds);
              throw new ToolError("rate-limited");
            }
            if ([401, 403].includes(poiResponse.status)) throw new ToolError("needs-auth");
            if (poiResponse.status === 200) {
              if (new TextEncoder().encode(poiResponse.text).byteLength > 512 * 1024) throw new ToolError("budget-exceeded");
              const poiPayload = JSON.parse(poiResponse.text) as unknown;
              candidates = parseAmapPoiCandidates(poiPayload, input.location.countryCode, constraints);
            } else {
              definitiveEmpty = false;
            }
          } catch (poiError) {
            if (poiError instanceof ToolError && ["cancelled", "needs-auth", "rate-limited", "budget-exceeded"].includes(poiError.code)) {
              throw poiError;
            }
            if (poiError instanceof SourceTransportError && (poiError.code === "cancelled" || poiError.code === "rate-limited" || [401, 403].includes(poiError.status ?? 0))) {
              throw poiError;
            }
            // Non-fatal POI fallback failure (e.g. transport test double without POI route or transient error):
            // preserve empty geocode result without caching [] for 15 minutes.
            definitiveEmpty = false;
          }
        }

        if (candidates.length) {
          if (persistentMap.size >= 2000) persistentMap.delete(persistentMap.keys().next().value!);
          persistentMap.set(key, { at: now(), candidates: structuredClone(candidates) });
          await savePersistentCache();
        }

        if (candidates.length || definitiveEmpty) {
          if (cache.size >= 64) cache.delete(cache.keys().next().value!);
          cache.set(key, { at: now(), candidates: structuredClone(candidates) });
        }
        return candidates;
      } catch (error) {
        if (error instanceof SourceTransportError && error.code === "rate-limited") rateLimit(error.retryAfterSeconds);
        if (error instanceof SourceTransportError) {
          throw new ToolError(
            error.code === "rate-limited" ? "rate-limited" :
            error.code === "timeout" ? "timeout" :
            error.code === "cancelled" ? "cancelled" :
            [401, 403].includes(error.status ?? 0) ? "needs-auth" :
            error.code === "response-too-large" ? "budget-exceeded" : "source-changed"
          );
        }
        throw error;
      } finally {
        pending = false;
        nextRequestAt = Math.max(nextRequestAt, now() + 1100);
      }
    },
  });
}

