import { z } from "zod";
import {
  disclosedChinaCity,
  hasConflictingChinaPlaces,
  standaloneDistrictScopeTerms,
  normalizeGeographicName,
  HttpUrlSchema,
  OfficeAddressProposalSchema,
  type AtlasDataset,
  type CanonicalJob,
  type JobLocation,
} from "@better-me/opportunities";
import { isAtlasBrowseDataset, readAtlasJobEvidence } from "./client";
import { createAtlasSourceClient } from "./service-client";

const lookupTier = z.enum(["posting-detail", "jd-text", "map-poi", "web-office-search", "same-company-index"]);
export type ReverseOfficeLookupTier = z.infer<typeof lookupTier>;

const officeCandidate = OfficeAddressProposalSchema.omit({ basis: true }).extend({
  id: z.string().trim().min(1),
  tier: lookupTier,
  providerId: z.enum(["amap-geocode", "amap-poi", "nominatim", "photon", "web-search+geocoder", "same-company-index"]),
  tierLabel: z.string().trim().min(1),
  confidence: z.enum(["high", "medium", "low"]),
  score: z.number(),
  matchReasons: z.array(z.string()),
  poiName: z.string().optional(),
  region: z.string().optional(),
  city: z.string().optional(),
  district: z.string().optional(),
  attribution: z.string().trim().min(1),
  extractedQuote: z.string().optional(),
  verification: z.literal("unverified"),
});
export type ReverseOfficeCandidate = z.infer<typeof officeCandidate>;

const addressLead = z.object({
  source: z.enum(["posting-detail", "jd-text", "web-office-search"]),
  streetAddress: z.string(),
  district: z.string().optional(),
  evidenceUrl: HttpUrlSchema,
  quote: z.string(),
});
export type ReverseOfficeAddressLead = z.infer<typeof addressLead>;

const lookupStep = z.object({
  stage: z.enum(["detail-extract", "jd-text", "map-poi", "web-search", "same-company"]),
  status: z.enum(["hit", "miss", "skipped", "error"]),
  detail: z.string(),
});
export type ReverseOfficeLookupStep = z.infer<typeof lookupStep>;

const lookupResult = z.object({
  jobId: z.string(),
  companyName: z.string(),
  resolvedCity: z.string().optional(),
  resolvedDistrict: z.string().optional(),
  resolvedCountryCode: z.string(),
  status: z.enum(["resolved", "address-lead-only", "not-found", "remote-only"]),
  candidates: z.array(officeCandidate),
  addressLeads: z.array(addressLead),
  steps: z.array(lookupStep),
  warnings: z.array(z.string()),
  providersUsed: z.array(z.string()),
  cached: z.boolean(),
  elapsedMs: z.number(),
});
export type ReverseOfficeLookupResult = z.infer<typeof lookupResult>;

export type ReverseOfficeLookupJobInput = {
  jobId: string;
  companyId?: string;
  locationId?: string;
  companyName: string;
  jobTitle?: string;
  locationRaw?: string;
  city?: string;
  district?: string;
  streetAddress?: string;
  postalCode?: string;
  countryCode?: string;
  description?: string;
  listingUrl?: string;
  platform?: string;
  allowDetailFetch?: boolean;
  allowWebSearch?: boolean;
  forceRefresh?: boolean;
  knownCompanyOffices?: Array<{
    jobId: string;
    formattedAddress: string;
    streetAddress: string;
    city?: string;
    district?: string;
    countryCode: string;
    latitude: number;
    longitude: number;
    coordinateMeaning: "building" | "entrance" | "site";
    evidenceUrl: string;
  }>;
};

export type AmapKeyStatus = {
  configured: boolean;
  source: "env" | "file" | "none";
  maskedKey?: string;
};

const COMPANY_CORE_SUFFIX_RE = /(?:(?:中国|上海|北京|深圳|广州|杭州|苏州|南京|成都|武汉|西安)?(?:网络|信息|电子|智能|数字|软件|互联网|人工智能|数据|通信|科技|技术|咨询|投资|实业|贸易|文化|传媒|控股|集团)?(?:股份)?(?:有限(?:责任)?公司|集团公司|公司)|[（(](?:中国|上海|北京|深圳|广州|杭州|苏州|南京|成都|武汉|西安)[）)]|(?:科技|技术|信息|网络|软件|数据|集团)|co\.?,?\s*ltd\.?|inc\.?|ltd\.?|llc|corp\.?)$/iu;
const ANONYMOUS_COMPANY_RE = /^(?:某[\u4e00-\u9fa5A-Za-z0-9/·（）()-]{1,32}(?:公司|企业|集团|大厂|外企|机构|厂商|单位|工作室)|(?:知名|大型|顶尖|头部)(?:互联网|科技|软件|电子|半导体|汽车|金融|医药|外资|上市|国有|央企|国内|跨国)[\u4e00-\u9fa5/]{0,20}(?:公司|企业|集团)|保密(?:公司|企业)|匿名(?:公司|企业)|confidential(?:\s+company)?|stealth(?:\s+startup)?)$/iu;

function normalizeCompanyBrandCore(name: string): string {
  const base = name.normalize("NFKC").trim().toLowerCase();
  if (!base || ANONYMOUS_COMPANY_RE.test(base)) return "";
  let core = base;
  for (let i = 0; i < 4; i++) {
    const next = core.replace(COMPANY_CORE_SUFFIX_RE, "").trim();
    if (!next || next === core || next.length < 2) break;
    core = next;
  }
  return core;
}

/** Collect local office records for the same company in the local dataset for Tier-4 reuse. */
export function collectKnownCompanyOffices(
  data: AtlasDataset,
  companyId: string,
  companyName: string,
): NonNullable<ReverseOfficeLookupJobInput["knownCompanyOffices"]> {
  const normalizedTarget = companyName.trim().toLowerCase();
  if (!normalizedTarget || ANONYMOUS_COMPANY_RE.test(normalizedTarget)) return [];
  const targetCore = normalizeCompanyBrandCore(companyName);
  const matchingCompanyIds = new Set<string>([companyId]);
  for (const company of data.companies) {
    if (company.names.some((name) => {
      const lowered = name.trim().toLowerCase();
      if (lowered === normalizedTarget) return true;
      if (targetCore.length >= 2) {
        const core = normalizeCompanyBrandCore(name);
        return core.length >= 2 && core === targetCore;
      }
      return false;
    })) {
      matchingCompanyIds.add(company.id);
    }
  }
  const locationsById = new Map(data.locations.map((loc) => [loc.id, loc]));
  const seen = new Set<string>();
  const offices: NonNullable<ReverseOfficeLookupJobInput["knownCompanyOffices"]> = [];

  for (const job of data.jobs) {
    if (!matchingCompanyIds.has(job.companyId)) continue;
    for (const locId of job.locationIds) {
      const loc = locationsById.get(locId);
      if (!loc || loc.kind !== "office" || !loc.coordinates || loc.coordinates.coordinateSystem !== "WGS84") continue;
      if (!["address", "manual"].includes(loc.precision)) continue;
      const formattedAddress = loc.officeResolution?.formattedAddress ?? loc.streetAddress ?? loc.raw;
      const streetAddress = loc.officeResolution?.streetAddress ?? loc.streetAddress ?? loc.raw;
      const evidenceUrl = loc.officeResolution?.evidenceUrl ?? loc.evidence[0]?.sourceUrl;
      if (!loc.countryCode || !formattedAddress || !streetAddress || !evidenceUrl || !HttpUrlSchema.safeParse(evidenceUrl).success) continue;
      const key = `${loc.coordinates.latitude.toFixed(5)},${loc.coordinates.longitude.toFixed(5)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      offices.push({
        jobId: job.id,
        formattedAddress,
        streetAddress,
        ...(loc.city ? { city: loc.city } : {}),
        ...(loc.district ? { district: loc.district } : {}),
        countryCode: loc.countryCode,
        latitude: loc.coordinates.latitude,
        longitude: loc.coordinates.longitude,
        coordinateMeaning: loc.officeResolution?.coordinateMeaning ?? "building",
        evidenceUrl,
      });
      if (offices.length >= 20) return offices;
    }
  }
  return offices;
}

/** Build a clean reverse-lookup payload from an indexed job and its target location. */
export function buildReverseLookupInputForJob(
  job: CanonicalJob,
  data: AtlasDataset,
  targetLocation?: JobLocation,
  options: { allowDetailFetch?: boolean; allowWebSearch?: boolean; forceRefresh?: boolean } = {},
): ReverseOfficeLookupJobInput | null {
  if (job.workMode === "remote" || (targetLocation && (
    !job.locationIds.includes(targetLocation.id) || targetLocation.kind === "remote-region" || !targetLocation.evidence.length
  ))) return null;
  const company = data.companies.find((entry) => entry.id === job.companyId);
  const companyName = company?.names[0]?.trim() ?? "";
  if (!companyName) return null;

  const location = targetLocation
    ?? job.locationIds
      .map((id) => data.locations.find((entry) => entry.id === id))
      .find((entry): entry is JobLocation => Boolean(entry && entry.kind !== "remote-region"));

  const listingIds = new Set(job.listingIds);
  const observations = new Set(location?.evidence.map(item => item.observationId));
  const owners = data.listings.filter(entry => entry.canonicalJobId === job.id && listingIds.has(entry.id)
    && (entry.locationIds ? entry.locationIds.includes(location?.id ?? "") : entry.observationIds.some(id => observations.has(id))));
  const listing = owners.length === 1 ? owners[0] : undefined;
  const descriptionMatches = job.listingIds.length === 1
    || (listing && job.selectedSnapshotId && data.snapshots.some(item => item.id === job.selectedSnapshotId && item.listingId === listing.id));

  const knownCompanyOffices = collectKnownCompanyOffices(data, job.companyId, companyName);

  return {
    jobId: job.id,
    companyId: job.companyId,
    companyName,
    jobTitle: job.title.value,
    ...(location ? { locationId: location.id } : {}),
    locationRaw: location?.raw ?? "",
    ...(location?.city ? { city: location.city } : {}),
    ...(location?.district ? { district: location.district } : {}),
    ...(location?.streetAddress ? { streetAddress: location.streetAddress } : {}),
    ...(location?.postalCode ? { postalCode: location.postalCode } : {}),
    ...(location?.countryCode ? { countryCode: location.countryCode } : {}),
    ...(descriptionMatches && job.description ? { description: job.description.slice(0, 12_000) } : {}),
    ...(listing?.canonicalUrl && HttpUrlSchema.safeParse(listing.canonicalUrl).success ? { listingUrl: listing.canonicalUrl } : {}),
    ...(knownCompanyOffices.length ? { knownCompanyOffices } : {}),
    allowDetailFetch: options.allowDetailFetch ?? true,
    allowWebSearch: options.allowWebSearch ?? true,
    forceRefresh: options.forceRefresh ?? false,
  };
}

/**
 * Build a reverse-lookup payload and transparently hydrate full JD evidence when `data` is a
 * lightweight `browseSnapshot` (whose `job.description` is intentionally omitted until detail load).
 */
export async function buildReverseLookupInputWithEvidence(
  job: CanonicalJob,
  data: AtlasDataset,
  targetLocation?: JobLocation,
  options: { allowDetailFetch?: boolean; allowWebSearch?: boolean; forceRefresh?: boolean; signal?: AbortSignal } = {},
): Promise<ReverseOfficeLookupJobInput | null> {
  options.signal?.throwIfAborted();
  let effectiveJob = job;
  let effectiveData = data;
  if (!effectiveJob.description?.trim() && isAtlasBrowseDataset(data)) {
    try {
      const evidence = await readAtlasJobEvidence(data, job.id, options.signal);
      if (evidence?.job) {
        if (evidence.job.id !== job.id || evidence.job.companyId !== job.companyId || evidence.job.revision !== job.revision) return null;
        effectiveJob = evidence.job;
        effectiveData = {
          ...data,
          listings: evidence.listings?.length ? evidence.listings : data.listings,
        };
      }
    } catch {
      // Best-effort hydration: fall back cleanly to browse projection fields if detail fetch fails.
    }
  }
  options.signal?.throwIfAborted();
  return buildReverseLookupInputForJob(effectiveJob, effectiveData, targetLocation, options);
}

function checkedResult(value: unknown, input: ReverseOfficeLookupJobInput): ReverseOfficeLookupResult {
  const parsed = lookupResult.safeParse(value);
  if (!parsed.success || parsed.data.jobId !== input.jobId || parsed.data.companyName !== input.companyName.trim()) {
    throw new Error("反查结果缺少有效依据或与当前岗位不匹配，请重新反查。");
  }
  const result = parsed.data;
  if ((result.status === "resolved") !== (result.candidates.length > 0)
    || new Set(result.candidates.map(item => item.id)).size !== result.candidates.length) {
    throw new Error("反查结果状态不一致或含重复候选，请重新反查。");
  }

  // Older indexes can contain machine-saved offices under the same method as manual decisions.
  for (const item of result.candidates) {
    if (item.tier !== "same-company-index" || !item.tierLabel.includes("已核对")) continue;
    item.tierLabel = "同企业办公地址参考";
    item.attribution = "本机岗位索引";
    item.matchReasons = ["来自其他岗位，需另行核对本岗位的实际办公地点", ...item.matchReasons.filter(reason => !reason.includes("已核对"))];
  }
  for (const step of result.steps) {
    if (step.stage === "same-company") step.detail = step.detail.replaceAll("已核对", "本机记录的");
  }
  return result;
}

export async function requestReverseOfficeLookup(
  input: ReverseOfficeLookupJobInput,
  signal?: AbortSignal,
): Promise<ReverseOfficeLookupResult> {
  const res = await fetch("/api/network/reverse-office-lookup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: ReverseOfficeLookupResult; error?: string };
  if (!res.ok || !payload.ok || !payload.result) {
    throw new Error(payload.error || `反查办公地址服务返回异常（HTTP ${res.status}）。`);
  }
  signal?.throwIfAborted();
  return checkedResult(payload.result, input);
}

export async function requestReverseOfficeLookupBatch(
  items: ReverseOfficeLookupJobInput[],
  options: { allowDetailFetch?: boolean; allowWebSearch?: boolean; forceRefresh?: boolean; signal?: AbortSignal } = {},
): Promise<{ results: ReverseOfficeLookupResult[]; amapConfigured: boolean; amapInvalid?: boolean }> {
  const res = await fetch("/api/network/reverse-office-lookup-batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      items,
      allowDetailFetch: options.allowDetailFetch,
      allowWebSearch: options.allowWebSearch,
      forceRefresh: options.forceRefresh,
    }),
    signal: options.signal,
  });
  const payload = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    results?: ReverseOfficeLookupResult[];
    amapConfigured?: boolean;
    amapInvalid?: boolean;
    error?: string;
  };
  if (!res.ok || !payload.ok || !Array.isArray(payload.results)) {
    throw new Error(payload.error || `批量反查办公地址失败（HTTP ${res.status}）。`);
  }
  options.signal?.throwIfAborted();
  if (payload.results.length !== items.length) throw new Error("反查结果数量与请求不一致，请重新反查。");
  return {
    results: payload.results.map((result, index) => checkedResult(result, items[index]!)),
    amapConfigured: Boolean(payload.amapConfigured),
    ...(payload.amapInvalid ? { amapInvalid: true } : {}),
  };
}

export async function fetchAmapKeyStatus(signal?: AbortSignal): Promise<AmapKeyStatus> {
  const res = await fetch("/api/network/amap-key", { method: "GET", signal });
  if (!res.ok) return { configured: false, source: "none" };
  return (await res.json()) as AmapKeyStatus;
}

export async function updateLocalAmapKey(key: string, signal?: AbortSignal): Promise<AmapKeyStatus> {
  const res = await fetch("/api/network/amap-key", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
    signal,
  });
  const payload = (await res.json().catch(() => ({}))) as AmapKeyStatus & { error?: string };
  if (!res.ok) throw new Error(payload.error || "保存高德 API Key 失败。");
  return payload;
}

function fallbackDeterministicHex(material: string): string {
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  return seeds
    .map((seed, index) => {
      let hash = seed >>> 0;
      const salted = `${index}:${material}`;
      for (let i = 0; i < salted.length; i++) {
        hash ^= salted.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      return hash.toString(16).padStart(8, "0");
    })
    .join("");
}

/**
 * Derive deterministic idempotency keys for both steps of reverse office confirmation
 * for the reviewed revision. A later review of the same address is a new command.
 */
export async function buildReverseOfficeIdempotencyKeys(params: {
  jobId: string;
  locationId: string;
  countryCode: string;
  expectedRevision?: number;
  candidate: Pick<
    ReverseOfficeCandidate,
    "formattedAddress" | "streetAddress" | "postalCode" | "coordinates" | "coordinateMeaning" | "evidenceUrl" | "region" | "city" | "district"
  >;
}): Promise<{ candidateFingerprint: string; locationKey: string; officeKey: string }> {
  const effectiveStreet = params.candidate.streetAddress.trim().length >= 3
    ? params.candidate.streetAddress.trim()
    : params.candidate.formattedAddress.trim();
  const material = JSON.stringify([
    "reverse-office-confirm-v2",
    params.expectedRevision,
    params.candidate.region,
    params.candidate.city,
    params.candidate.district,
    params.jobId.trim(),
    params.locationId.trim(),
    params.countryCode.trim().toUpperCase(),
    params.candidate.formattedAddress.trim(),
    effectiveStreet,
    params.candidate.postalCode?.trim() ?? "",
    Number(params.candidate.coordinates.latitude).toFixed(6),
    Number(params.candidate.coordinates.longitude).toFixed(6),
    params.candidate.coordinateMeaning,
    params.candidate.evidenceUrl.trim(),
  ]);

  let digestHex: string;
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
    digestHex = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 32);
  } else {
    digestHex = fallbackDeterministicHex(material);
  }

  return {
    candidateFingerprint: digestHex,
    locationKey: `reverse-loc-${digestHex}`,
    officeKey: `reverse-office-${digestHex}`,
  };
}

function getServiceErrorCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string") {
    return (error as { code: string }).code;
  }
  return undefined;
}

function isRevisionConflictError(error: unknown): boolean {
  const code = getServiceErrorCode(error);
  return code === "stale-version" || code === "stale-snapshot";
}

function isMatchingConfirmedOffice(
  location: JobLocation,
  proposal: {
    countryCode: string;
    formattedAddress: string;
    streetAddress: string;
    postalCode?: string;
    coordinates: { latitude: number; longitude: number; coordinateSystem: "WGS84" };
    coordinateMeaning: "building" | "entrance" | "site";
    evidenceUrl: string;
  },
): boolean {
  const resolution = location.officeResolution;
  if (!resolution || location.kind !== "office" || location.precision !== "address") return false;
  if (!location.coordinates || location.coordinates.coordinateSystem !== "WGS84") return false;
  return (
    location.countryCode === proposal.countryCode &&
    location.streetAddress === proposal.streetAddress &&
    (location.postalCode ?? undefined) === (proposal.postalCode ?? undefined) &&
    Math.abs(location.coordinates.latitude - proposal.coordinates.latitude) < 1e-6 &&
    Math.abs(location.coordinates.longitude - proposal.coordinates.longitude) < 1e-6 &&
    resolution.formattedAddress === proposal.formattedAddress &&
    resolution.streetAddress === proposal.streetAddress &&
    resolution.coordinateMeaning === proposal.coordinateMeaning &&
    resolution.evidenceUrl === proposal.evidenceUrl
  );
}

/** Recognize an unambiguous district at the start of a Chinese address, never a street substring. */
function disclosedDistrict(raw: string): string | undefined {
  const district = /^(?:[\p{Script=Han}]{2,6}省)?(?:[\p{Script=Han}]{2,8}?市)?[·，,\s]*([\p{Script=Han}]{2,8}?区)/u.exec(raw)?.[1];
  return district && standaloneDistrictScopeTerms(district) ? district : undefined;
}

/** Reject conflicting evidence before any area or address write. Missing fields alone are not contradictions. */
export function reverseOfficeAreaConflict(location: JobLocation, candidate: ReverseOfficeCandidate): string | undefined {
  const china = candidate.countryCode === "CN";
  const cityName = (value?: string) => {
    if (!value) return "";
    const canonical = china ? disclosedChinaCity(value)?.city : undefined;
    return normalizeGeographicName(canonical ?? value).replace(/市$/u, "");
  };
  const sourceCity = location.city || (china && !location.userResolution ? disclosedChinaCity(location.raw)?.city : undefined);
  const addressCity = china ? disclosedChinaCity(candidate.formattedAddress)?.city : undefined;
  const conflict = (a?: string, b?: string) => !!a && !!b && a !== b;
  const area = (value?: string) => value ? cityName(value).replace(/省$/u, "") : "";
  const sourceDistrict = location.district || (china && !location.userResolution ? disclosedDistrict(location.raw) : undefined);
  const addressDistrict = china ? disclosedDistrict(candidate.formattedAddress) : undefined;
  const district = (value?: string) => value ? normalizeGeographicName(value).replace(/^(.{2,}?)(?:新区|区|县)$/u, "$1") : "";
  const mismatched = conflict(location.countryCode, candidate.countryCode)
    || conflict(area(location.region), area(candidate.region))
    || conflict(cityName(sourceCity), cityName(candidate.city))
    || conflict(cityName(sourceCity || candidate.city), cityName(addressCity))
    || conflict(district(sourceDistrict), district(candidate.district))
    || conflict(district(sourceDistrict || candidate.district), district(addressDistrict))
    || (china && hasConflictingChinaPlaces([candidate.city || addressCity, candidate.region, candidate.district].filter(Boolean).join(" "), location));
  if (mismatched) return "候选地区与岗位地点不一致，请先核对地区，再重新反查。";
}

/**
 * Auditable two-stage confirmation for a user-reviewed reverse-looked-up office candidate.
 * Transparently promotes an unconfirmed search-card location (`kind === "unknown"`) to `kind === "office"`
 * before saving the user-reviewed WGS-84 office coordinates, preserving the immutable decision ledger.
 * Uses deterministic idempotency keys and safely recovers from partial progress or revision conflicts.
 */
export async function confirmReversedOfficeCandidate(params: {
  endpoint: string;
  token: string;
  jobId: string;
  locationId: string;
  candidate: ReverseOfficeCandidate;
  reason?: string;
  expectedRevision?: number;
  signal?: AbortSignal;
  client?: ReturnType<typeof createAtlasSourceClient>;
}): Promise<{ snapshot: AtlasDataset; location: JobLocation; revision: number }> {
  const client = params.client ?? createAtlasSourceClient(params.endpoint, params.token);
  const { signal, jobId, locationId, expectedRevision } = params;
  signal?.throwIfAborted();
  const candidate = officeCandidate.parse(params.candidate);
  const requireLocation = (snapshot: AtlasDataset) => {
    const job = snapshot.jobs.find(entry => entry.id === jobId);
    const location = snapshot.locations.find(entry => entry.id === locationId);
    if (!job?.locationIds.includes(locationId) || !location) throw new Error("当前岗位已不包含此地点，请重新反查。");
    if (job.workMode === "remote" || location.kind === "remote-region") throw new Error("远程资格范围不能保存为固定办公地址。");
    if (!location.evidence.length) throw new Error("该地点缺少来源证据，无法写入办公地址确认。");
    if (snapshot.jobs.some(entry => entry.id !== jobId && entry.locationIds.includes(locationId))) {
      throw new Error("其他岗位也引用了这条地点记录，无法仅为当前岗位保存。");
    }
    return location;
  };

  const streetAddress = candidate.streetAddress.trim().length >= 3
    ? candidate.streetAddress.trim()
    : candidate.formattedAddress.trim();
  const auditReason = (
    params.reason?.trim()
    || `逐条核对后保存反查候选（${candidate.tierLabel} · ${candidate.attribution}）：${candidate.formattedAddress}`
  ).slice(0, 500);

  const MAX_REVISION_ATTEMPTS = expectedRevision === undefined ? 3 : 1;
  let lastConflictError: unknown;
  // Keep the same review identity on an internal CAS retry, never across a new decision.
  let reviewRevision = expectedRevision;

  for (let attempt = 0; attempt < MAX_REVISION_ATTEMPTS; attempt++) {
    signal?.throwIfAborted();
    let current = await client.browseSnapshot({ signal });
    signal?.throwIfAborted();

    if (expectedRevision !== undefined && current.revision !== expectedRevision) {
      throw new Error("索引版本已改变，请重新反查并核对该岗位的办公地址。");
    }
    const existingLocation = requireLocation(current);
    const areaConflict = reverseOfficeAreaConflict(existingLocation, candidate);
    if (areaConflict) throw new Error(areaConflict);
    const targetCountryCode = candidate.countryCode;
    const officeProposal = {
      basis: "manual-user-confirmation" as const,
      countryCode: targetCountryCode,
      formattedAddress: candidate.formattedAddress,
      streetAddress,
      ...(candidate.postalCode ? { postalCode: candidate.postalCode } : {}),
      coordinates: {
        latitude: candidate.coordinates.latitude,
        longitude: candidate.coordinates.longitude,
        coordinateSystem: "WGS84" as const,
      },
      coordinateMeaning: candidate.coordinateMeaning,
      evidenceUrl: candidate.evidenceUrl,
    };

    // If this exact candidate is already confirmed on the server, return cleanly without double-mutating.
    if (isMatchingConfirmedOffice(existingLocation, officeProposal)) {
      return {
        snapshot: current,
        location: existingLocation,
        revision: current.revision,
      };
    }

    reviewRevision ??= current.revision;
    const keys = await buildReverseOfficeIdempotencyKeys({
      expectedRevision: reviewRevision,
      jobId,
      locationId,
      countryCode: targetCountryCode,
      candidate,
    });
    signal?.throwIfAborted();

    // A conflicting admin area requires its own explicit review, never a silent replacement.
    if (existingLocation.kind !== "office") {
      const areaProposal = {
        locationKind: "office" as const,
        countryCode: targetCountryCode,
        area: {
          kind: "manual-area" as const,
          ...(candidate.region ? { region: candidate.region } : existingLocation.region ? { region: existingLocation.region } : {}),
          ...(candidate.city ? { city: candidate.city } : existingLocation.city ? { city: existingLocation.city } : {}),
          ...(candidate.district ? { district: candidate.district } : existingLocation.district ? { district: existingLocation.district } : {}),
        },
      };
      const locInput = {
        jobId,
        locationId,
        expectedRevision: current.revision,
        proposal: areaProposal,
        reason: `逐条核对反查候选（${candidate.tierLabel}），确认该地点为现场办公点`,
      };
      try {
        const locPreview = await client.previewLocationConfirmation(locInput, { signal });
        signal?.throwIfAborted();
        const locReceipt = await client.confirmLocation(
          { ...locInput, previewFingerprint: locPreview.previewFingerprint, reviewed: true },
          { signal, idempotencyKey: keys.locationKey },
        );
        signal?.throwIfAborted();
        if (locReceipt.jobId !== jobId || locReceipt.locationId !== locationId || locReceipt.location.id !== locationId
          || locReceipt.location.kind !== "office" || locReceipt.revision !== current.revision + 1) {
          throw new Error("办公地区回执与核对范围不一致，请刷新后检查已保存内容。");
        }
        current = { ...current, revision: locReceipt.revision };
      } catch (error) {
        signal?.throwIfAborted();
        if (isRevisionConflictError(error)) {
          lastConflictError = error;
          continue;
        }
        if (expectedRevision === undefined && getServiceErrorCode(error) === "idempotency-conflict") {
          const refreshed = await client.browseSnapshot({ signal });
          signal?.throwIfAborted();
          const refreshedLoc = requireLocation(refreshed);
          if (refreshedLoc && refreshedLoc.kind === "office" && (!refreshedLoc.countryCode || refreshedLoc.countryCode === targetCountryCode)) {
            current = refreshed;
          } else {
            throw error;
          }
        } else {
          throw error;
        }
      }
    }

    // Step 2: Preview & commit the verified office coordinates with full provenance & audit reason.
    const officeInput = {
      jobId,
      locationId,
      expectedRevision: current.revision,
      proposal: officeProposal,
      reason: auditReason,
    };

    try {
      const officePreview = await client.previewOfficeConfirmation(officeInput, { signal });
      signal?.throwIfAborted();
      const officeReceipt = await client.confirmOfficeAddress(
        { ...officeInput, previewFingerprint: officePreview.previewFingerprint, reviewed: true },
        { signal, idempotencyKey: keys.officeKey },
      );
      signal?.throwIfAborted();

      const snapshot = await client.browseSnapshot({ signal });
      signal?.throwIfAborted();
      const confirmedLocation = requireLocation(snapshot);
      if (officeReceipt.jobId !== jobId || officeReceipt.locationId !== locationId || officeReceipt.location.id !== locationId
        || !isMatchingConfirmedOffice(confirmedLocation, officeProposal)
        || confirmedLocation.officeResolution?.decisionId !== officeReceipt.location.officeResolution?.decisionId
        || snapshot.revision < officeReceipt.revision || (expectedRevision !== undefined && (
          officeReceipt.revision !== current.revision + 1 || snapshot.revision !== officeReceipt.revision
        ))) {
        throw new Error("保存回执与最新岗位记录不一致，请刷新索引核实。");
      }

      return {
        snapshot,
        location: confirmedLocation,
        revision: snapshot.revision,
      };
    } catch (error) {
      signal?.throwIfAborted();
      if (isRevisionConflictError(error)) {
        lastConflictError = error;
        continue;
      }
      if (expectedRevision === undefined && getServiceErrorCode(error) === "idempotency-conflict") {
        const refreshed = await client.browseSnapshot({ signal });
        signal?.throwIfAborted();
        const refreshedLoc = requireLocation(refreshed);
        if (refreshedLoc && isMatchingConfirmedOffice(refreshedLoc, officeProposal)) {
          return {
            snapshot: refreshed,
            location: refreshedLoc,
            revision: refreshed.revision,
          };
        }
      }
      throw error;
    }
  }

  throw lastConflictError instanceof Error
    ? lastConflictError
    : new Error("索引版本连续变化，办公地址确认未完成，请重试。");
}
