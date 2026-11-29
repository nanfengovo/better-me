import {
  type AtlasDataset,
  type CanonicalJob,
  type JobLocation,
} from "@better-me/opportunities";
import { isAtlasBrowseDataset, readAtlasJobEvidence } from "./client";
import { createAtlasSourceClient } from "./service-client";

export type ReverseOfficeLookupTier =
  | "posting-detail"
  | "jd-text"
  | "map-poi"
  | "web-office-search"
  | "same-company-index";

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
  coordinateMeaning: "building" | "entrance" | "site";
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
  companyName: string;
  resolvedCity?: string;
  resolvedDistrict?: string;
  resolvedCountryCode: string;
  status: "resolved" | "address-lead-only" | "not-found" | "remote-only";
  candidates: ReverseOfficeCandidate[];
  addressLeads: ReverseOfficeAddressLead[];
  steps: ReverseOfficeLookupStep[];
  warnings: string[];
  providersUsed: string[];
  cached: boolean;
  elapsedMs: number;
};

export type ReverseOfficeLookupJobInput = {
  jobId: string;
  companyId?: string;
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

/** Collect already-confirmed offices for the same company in the local dataset for Tier-4 reuse. */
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
      if (!formattedAddress || !streetAddress || !evidenceUrl || !/^https?:\/\//i.test(evidenceUrl)) continue;
      const key = `${loc.coordinates.latitude.toFixed(5)},${loc.coordinates.longitude.toFixed(5)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      offices.push({
        jobId: job.id,
        formattedAddress,
        streetAddress,
        ...(loc.city ? { city: loc.city } : {}),
        ...(loc.district ? { district: loc.district } : {}),
        countryCode: loc.countryCode ?? "CN",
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
  const company = data.companies.find((entry) => entry.id === job.companyId);
  const companyName = company?.names[0]?.trim() ?? "";
  if (!companyName) return null;

  const location = targetLocation
    ?? job.locationIds
      .map((id) => data.locations.find((entry) => entry.id === id))
      .find((entry): entry is JobLocation => Boolean(entry && entry.kind !== "remote-region"));

  const listing = job.listingIds
    .map((id) => data.listings.find((entry) => entry.id === id))
    .find((entry) => Boolean(entry?.canonicalUrl && /^https?:\/\//i.test(entry.canonicalUrl)));

  const knownCompanyOffices = collectKnownCompanyOffices(data, job.companyId, companyName);

  return {
    jobId: job.id,
    companyId: job.companyId,
    companyName,
    jobTitle: job.title.value,
    locationRaw: location?.raw ?? "",
    ...(location?.city ? { city: location.city } : {}),
    ...(location?.district ? { district: location.district } : {}),
    ...(location?.streetAddress ? { streetAddress: location.streetAddress } : {}),
    ...(location?.postalCode ? { postalCode: location.postalCode } : {}),
    ...(location?.countryCode ? { countryCode: location.countryCode } : {}),
    ...(job.description ? { description: job.description.slice(0, 12_000) } : {}),
    ...(listing?.canonicalUrl ? { listingUrl: listing.canonicalUrl } : {}),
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
  let effectiveJob = job;
  let effectiveData = data;
  if (!effectiveJob.description?.trim() && isAtlasBrowseDataset(data)) {
    try {
      const evidence = await readAtlasJobEvidence(data, job.id, options.signal);
      if (evidence?.job) {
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
  return buildReverseLookupInputForJob(effectiveJob, effectiveData, targetLocation, options);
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
  return payload.result;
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
  return {
    results: payload.results,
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
 * from `(jobId, locationId, candidateFingerprint)` so retries never double-mutate.
 */
export async function buildReverseOfficeIdempotencyKeys(params: {
  jobId: string;
  locationId: string;
  countryCode: string;
  candidate: Pick<
    ReverseOfficeCandidate,
    "formattedAddress" | "streetAddress" | "postalCode" | "coordinates" | "coordinateMeaning" | "evidenceUrl"
  >;
}): Promise<{ candidateFingerprint: string; locationKey: string; officeKey: string }> {
  const effectiveStreet = params.candidate.streetAddress.trim().length >= 3
    ? params.candidate.streetAddress.trim()
    : params.candidate.formattedAddress.trim();
  const material = JSON.stringify([
    "reverse-office-confirm-v1",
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
  signal?: AbortSignal;
  client?: ReturnType<typeof createAtlasSourceClient>;
}): Promise<{ snapshot: AtlasDataset; location: JobLocation; revision: number }> {
  const client = params.client ?? createAtlasSourceClient(params.endpoint, params.token);
  const { signal, jobId, locationId, candidate } = params;
  signal?.throwIfAborted();

  const streetAddress = candidate.streetAddress.trim().length >= 3
    ? candidate.streetAddress.trim()
    : candidate.formattedAddress.trim();
  const auditReason = (
    params.reason?.trim()
    || `本人核对岗位反查办公地址（${candidate.tierLabel} · ${candidate.attribution}）：${candidate.formattedAddress}`
  ).slice(0, 500);

  const MAX_REVISION_ATTEMPTS = 3;
  let lastConflictError: unknown;

  for (let attempt = 0; attempt < MAX_REVISION_ATTEMPTS; attempt++) {
    signal?.throwIfAborted();
    let current = await client.browseSnapshot({ signal });
    signal?.throwIfAborted();

    const existingLocation = current.locations.find((entry) => entry.id === locationId);
    if (!existingLocation) throw new Error("未在当前索引中找到该工作地点记录，请先刷新索引。");
    if (existingLocation.kind === "remote-region") {
      throw new Error("远程资格范围不能保存为固定办公地址。");
    }
    if (!existingLocation.evidence.length) {
      throw new Error("该地点缺少来源证据，无法写入办公地址确认。");
    }

    const targetCountryCode = candidate.countryCode || existingLocation.countryCode || "CN";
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

    const keys = await buildReverseOfficeIdempotencyKeys({
      jobId,
      locationId,
      countryCode: targetCountryCode,
      candidate,
    });
    signal?.throwIfAborted();

    // Step 1: Promote `unknown` search-card locations to `office` (or align mismatched countryCode)
    // only when Step 1 is not already satisfied.
    const needsAreaConfirmation = existingLocation.kind !== "office"
      || Boolean(existingLocation.countryCode && existingLocation.countryCode !== targetCountryCode);
    if (needsAreaConfirmation) {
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
        reason: `本人核对反查办公地址（${candidate.tierLabel}），确认该地点为现场办公点`,
      };
      try {
        const locPreview = await client.previewLocationConfirmation(locInput, { signal });
        signal?.throwIfAborted();
        const locReceipt = await client.confirmLocation(
          { ...locInput, previewFingerprint: locPreview.previewFingerprint, reviewed: true },
          { signal, idempotencyKey: keys.locationKey },
        );
        signal?.throwIfAborted();
        current = { ...current, revision: locReceipt.revision };
      } catch (error) {
        signal?.throwIfAborted();
        if (isRevisionConflictError(error)) {
          lastConflictError = error;
          continue;
        }
        if (getServiceErrorCode(error) === "idempotency-conflict") {
          const refreshed = await client.browseSnapshot({ signal });
          signal?.throwIfAborted();
          const refreshedLoc = refreshed.locations.find((entry) => entry.id === locationId);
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
      const confirmedLocation = snapshot.locations.find((entry) => entry.id === locationId) ?? officeReceipt.location;

      return {
        snapshot,
        location: confirmedLocation,
        revision: Math.max(snapshot.revision, officeReceipt.revision),
      };
    } catch (error) {
      signal?.throwIfAborted();
      if (isRevisionConflictError(error)) {
        lastConflictError = error;
        continue;
      }
      if (getServiceErrorCode(error) === "idempotency-conflict") {
        const refreshed = await client.browseSnapshot({ signal });
        signal?.throwIfAborted();
        const refreshedLoc = refreshed.locations.find((entry) => entry.id === locationId);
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
