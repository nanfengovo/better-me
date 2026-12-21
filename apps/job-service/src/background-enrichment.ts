import { z } from "zod";
import { EntityIdSchema, TimestampSchema, resolveLegacyCountryCode, splitDisclosedLocationText, type AtlasDataset, type Company, type JobLocation, type EvidenceRef } from "@better-me/opportunities";
import { hasConflictingSourceCountry, hasLocationTextAlias, type SourceNormalizationArea } from "./location-catalog.js";
import countryCatalog from "../../../config/geography/countries.json" with { type: "json" };

export type BackgroundEnrichmentOptions = { actorScope?: string; limit?: number; signal?: AbortSignal };
export type BackgroundEnrichmentStatus = { revision: number; pending: number; running: number; completed: number; failed: number; nextRetryAt?: string };
export type BackgroundEnrichmentBatchResult = { processed: number; completed: number; failed: number; changedJobs: number; revision: number; status: BackgroundEnrichmentStatus };
export const ENRICHMENT_MAX_ATTEMPTS = 3;
export const BackgroundEnrichmentTaskSchema = z.object({
  id: EntityIdSchema, kind: z.literal("source-metadata-v1"), jobId: EntityIdSchema,
  actorScope: z.string().min(1).max(200).regex(/^[A-Za-z0-9._:/-]+$/),
  sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  state: z.enum(["pending", "running", "completed", "failed"]),
  attempts: z.number().int().min(0).max(ENRICHMENT_MAX_ATTEMPTS),
  createdAt: TimestampSchema, updatedAt: TimestampSchema,
  nextRetryAt: TimestampSchema.optional(), leaseId: EntityIdSchema.optional(), leaseExpiresAt: TimestampSchema.optional(),
  errorCode: z.enum(["planning-failed", "attempts-exhausted"]).optional(),
  result: z.object({ revision: z.number().int().nonnegative(), changedJobs: z.number().int().nonnegative() }).strict().optional(),
}).strict().superRefine((task, context) => {
  if (task.state === "running" ? !task.leaseId || !task.leaseExpiresAt : task.leaseId !== undefined || task.leaseExpiresAt !== undefined) context.addIssue({ code: "custom", message: "Only running tasks hold a complete lease." });
  if (task.state === "completed" && !task.result) context.addIssue({ code: "custom", message: "Completed tasks require a durable result." });
  if (task.nextRetryAt && (task.state !== "failed" || task.attempts >= ENRICHMENT_MAX_ATTEMPTS)) context.addIssue({ code: "custom", message: "Only retryable failures have a next retry." });
  if (task.state === "pending" && task.attempts >= ENRICHMENT_MAX_ATTEMPTS) context.addIssue({ code: "custom", message: "Exhausted attempts cannot remain pending." });
});
export type BackgroundEnrichmentTask = z.infer<typeof BackgroundEnrichmentTaskSchema>;
export type BackgroundEnrichmentPlan = { locations: JobLocation[]; companies: Company[] };

export type BackgroundEnrichmentIndex = {
  jobs: Map<string, AtlasDataset["jobs"][number]>;
  jobsByCompany: Map<string, AtlasDataset["jobs"][number][]>;
  companies: Map<string, Company>;
  locations: Map<string, { item: JobLocation; order: number }>;
  listings: Map<string, { item: AtlasDataset["listings"][number]; order: number }>;
  observations: Map<string, AtlasDataset["observations"][number]>;
  snapshots: Map<string, { item: AtlasDataset["snapshots"][number]; order: number }>;
  currentLocations?: Map<string, JobLocation>;
  protectedLocationIds?: ReadonlySet<string>;
  companyCandidateMemo?: Map<string, Company | null>;
};

export function createBackgroundEnrichmentIndex(
  data: AtlasDataset,
  current?: AtlasDataset,
  protectedLocationIds?: ReadonlySet<string>,
): BackgroundEnrichmentIndex {
  const jobsByCompany = new Map<string, AtlasDataset["jobs"][number][]>();
  for (const job of data.jobs) {
    let list = jobsByCompany.get(job.companyId);
    if (!list) {
      list = [];
      jobsByCompany.set(job.companyId, list);
    }
    list.push(job);
  }
  return {
    jobs: new Map(data.jobs.map(value => [value.id, value])),
    jobsByCompany,
    companies: new Map(data.companies.map(value => [value.id, value])),
    locations: new Map(data.locations.map((item, order) => [item.id, { item, order }])),
    listings: new Map(data.listings.map((item, order) => [item.id, { item, order }])),
    observations: new Map(data.observations.map(value => [value.id, value])),
    snapshots: new Map(data.snapshots.map((item, order) => [item.id, { item, order }])),
    ...(current ? { currentLocations: new Map(current.locations.map(loc => [loc.id, loc])) } : {}),
    ...(protectedLocationIds ? { protectedLocationIds } : {}),
    companyCandidateMemo: new Map(),
  };
}

function pickOrdered<T>(ids: readonly string[], map: Map<string, { item: T; order: number }>): T[] {
  const entries: Array<{ item: T; order: number }> = [];
  const seen = new Set<string>();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = map.get(id);
    if (entry) entries.push(entry);
  }
  if (entries.length > 1) entries.sort((a, b) => a.order - b.order);
  return entries.map(entry => entry.item);
}

/** Only the origin job and its own source chain define a task's identity. */
export function backgroundEnrichmentSource(data: AtlasDataset, jobId: string, index?: BackgroundEnrichmentIndex): unknown {
  if (!index) {
    const job = data.jobs.find(value => value.id === jobId);
    if (!job) return null;
    const listingIds = new Set(job.listingIds);
    return { job, company: data.companies.find(value => value.id === job.companyId),
      locations: data.locations.filter(value => job.locationIds.includes(value.id)),
      listings: data.listings.filter(value => listingIds.has(value.id)),
      snapshots: data.snapshots.filter(value => value.id === job.selectedSnapshotId && listingIds.has(value.listingId)),
    };
  }
  const job = index.jobs.get(jobId);
  if (!job) return null;
  const listingIds = new Set(job.listingIds);
  const snap = job.selectedSnapshotId ? index.snapshots.get(job.selectedSnapshotId) : undefined;
  return {
    job,
    company: index.companies.get(job.companyId),
    locations: pickOrdered(job.locationIds, index.locations),
    listings: pickOrdered(job.listingIds, index.listings),
    snapshots: snap && listingIds.has(snap.item.listingId) ? [snap.item] : [],
  };
}

function normalized(value: string) { return value.normalize("NFKC").trim().toLocaleLowerCase("en"); }
function stable(value: unknown): string {
  const sorted = (item: unknown): unknown => Array.isArray(item) ? item.map(sorted)
    : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, sorted(value)])) : item;
  return JSON.stringify(sorted(value));
}
const CONTROLLER_RULE = "source-text:explicit-controller-label:v1";
function companyCandidate(data: AtlasDataset, companyId: string, index?: BackgroundEnrichmentIndex): Company | undefined {
  if (index?.companyCandidateMemo?.has(companyId)) {
    return index.companyCandidateMemo.get(companyId) ?? undefined;
  }
  const company = index ? index.companies.get(companyId) : data.companies.find(value => value.id === companyId);
  if (!company || company.ultimateControllers.verification === "verified" || company.ultimateControllers.method === "manual"
    || company.manualOverrides.some(value => value.field === "ultimateControllers")) {
    index?.companyCandidateMemo?.set(companyId, null);
    return undefined;
  }
  const previous = company.ultimateControllers;
  const ownedCandidate = previous.method === "parser" && previous.evidence.length > 0 && previous.evidence.every(value => value.selector === CONTROLLER_RULE);
  if (previous.value.length > 0 && !ownedCandidate) {
    index?.companyCandidateMemo?.set(companyId, null);
    return undefined;
  }
  const candidates = new Map<string, EvidenceRef[]>();
  const companyJobs = index ? (index.jobsByCompany.get(companyId) ?? []) : data.jobs.filter(value => value.companyId === companyId);
  for (const job of companyJobs) {
    const snapEntry = index
      ? (job.selectedSnapshotId ? index.snapshots.get(job.selectedSnapshotId)?.item : undefined)
      : data.snapshots.find(value => value.id === job.selectedSnapshotId);
    const snapshot = snapEntry && job.listingIds.includes(snapEntry.listingId) && snapEntry.text === job.description ? snapEntry : undefined;
    const listingEntry = snapshot
      ? (index ? index.listings.get(snapshot.listingId)?.item : data.listings.find(value => value.id === snapshot.listingId))
      : undefined;
    const listing = listingEntry && listingEntry.canonicalJobId === job.id ? listingEntry : undefined;
    const obsEntry = snapshot
      ? (index ? index.observations.get(snapshot.observationId) : data.observations.find(value => value.id === snapshot.observationId))
      : undefined;
    const observation = obsEntry && obsEntry.listingId === snapshot!.listingId && obsEntry.snapshotId === snapshot!.id ? obsEntry : undefined;
    if (!snapshot?.sourceUrl || !listing || !observation || !listing.observationIds.includes(observation.id)) continue;
    for (const match of snapshot.text.matchAll(/(?:^|[\n\r])[ \t]*((?:公司)?(?:实际控制人|最终控股方)[：:][ \t]*([^\n\r。；;]{1,120}))/gu)) {
      const name = match[2]!.trim();
      if (!name || /未知|不详|无实际控制人|待核实|未披露/u.test(name)) continue;
      const refs = candidates.get(name) ?? [];
      refs.push({ observationId: observation.id, sourceUrl: snapshot.sourceUrl, observedAt: observation.fetchedAt, selector: CONTROLLER_RULE, quote: match[1] });
      candidates.set(name, refs);
    }
  }
  if (candidates.size !== 1 && !ownedCandidate) {
    index?.companyCandidateMemo?.set(companyId, null);
    return undefined;
  }
  const candidate = candidates.size === 1 ? [...candidates.entries()][0] : undefined;
  // A company-name heuristic is not ultimate-control evidence. Only an exact,
  // owned current source disclosure becomes a candidate; conflicts stay unknown.
  const next = { value: candidate ? [{ name: candidate[0], kind: /国资委|国有资产监督管理委员会/u.test(candidate[0]) ? "state" as const : "unknown" as const }] : [],
    evidence: candidate?.[1].slice(0, 200) ?? [], method: "parser" as const, verification: candidate ? "unverified" as const : "unknown" as const, revision: previous.revision };
  if (stable({ ...previous, revision: 0 }) === stable({ ...next, revision: 0 })) {
    index?.companyCandidateMemo?.set(companyId, null);
    return undefined;
  }
  const updated = { ...company, ultimateControllers: { ...next, revision: previous.revision + 1 } };
  index?.companyCandidateMemo?.set(companyId, updated);
  return updated;
}
function sourceArea(location: JobLocation, areas: readonly SourceNormalizationArea[]): SourceNormalizationArea | undefined {
  const raw = normalized(location.raw);
  if (hasConflictingSourceCountry(raw, "CN")) return undefined;
  const tokens = new Set(raw.split(/[，,、;；/|·\s\-—]+/u).filter(Boolean));
  const matchesAlias = (alias: string) => tokens.has(normalized(alias))
    || /[市省]$/u.test(alias) && raw.includes(normalized(alias))
    || /[a-z]/iu.test(alias) && hasLocationTextAlias(raw, alias);
  const matches = areas.filter(area => area.aliases.some(matchesAlias)
    || area.parentRequiredAliases?.some(matchesAlias) && area.regionAliases?.some(matchesAlias));
  const cities = matches.filter(area => area.city);
  const distinctCities = new Map(cities.map(area => [`${area.region}:${area.city}`, area]));
  if (distinctCities.size > 1) return undefined;
  let found = [...distinctCities.values()][0] ?? (matches.length === 1 ? matches[0] : undefined);
  // 吉林 can denote either the province or its same-name city. Do not silently
  // pick the more precise interpretation without an explicit 市 suffix.
  const province = matches.find(area => !area.city && area.region === found?.region);
  if (found?.city && province && tokens.has(normalized(found.city).replace(/市$/u, "")) && !tokens.has(normalized(found.city))) found = province;
  if (!found || matches.some(area => area.region !== found.region)
    || location.countryCode && location.countryCode !== found.countryCode
    || location.region && !(found.regionAliases ?? [found.region]).some(alias => normalized(location.region!) === normalized(alias))
    || location.city && found.city && !found.aliases.some(alias => normalized(alias) === normalized(location.city!))) return undefined;
  return found;
}

const ISO_COUNTRIES = new Set(countryCatalog.countries);
let explicitCountryLookup: Map<string, string> | undefined;

function getExplicitCountryLookup(): Map<string, string> {
  if (explicitCountryLookup) return explicitCountryLookup;
  const map = new Map<string, Set<string>>();
  const displays = typeof Intl.DisplayNames === "function"
    ? ["en", "zh"].map((locale) => new Intl.DisplayNames([locale], { type: "region" }))
    : [];
  for (const code of ISO_COUNTRIES) {
    for (const d of displays) {
      const label = d.of(code);
      if (!label) continue;
      const key = normalized(label);
      const set = map.get(key) ?? new Set<string>();
      set.add(code);
      map.set(key, set);
    }
  }
  const extraSynonyms: ReadonlyArray<[string, string]> = [
    ["schweiz", "CH"],
    ["suisse", "CH"],
    ["svizzera", "CH"],
    ["deutschland", "DE"],
    ["österreich", "AT"],
    ["osterreich", "AT"],
    ["nederland", "NL"],
    ["españa", "ES"],
    ["italia", "IT"],
    ["polska", "PL"],
    ["usa", "US"],
    ["u.s.", "US"],
    ["u.s.a.", "US"],
    ["uk", "GB"],
  ];
  for (const [label, code] of extraSynonyms) {
    if (ISO_COUNTRIES.has(code)) map.set(normalized(label), new Set([code]));
  }
  explicitCountryLookup = new Map(
    [...map.entries()]
      .filter(([, codes]) => codes.size === 1)
      .map(([key, codes]) => [key, [...codes][0]!]),
  );
  return explicitCountryLookup;
}

const GLOBAL_CITY_CATALOG: ReadonlyArray<{ alias: string; countryCode: string; city: string }> = [
  { alias: "paris", countryCode: "FR", city: "Paris" },
  { alias: "lyon", countryCode: "FR", city: "Lyon" },
  { alias: "toulouse", countryCode: "FR", city: "Toulouse" },
  { alias: "berlin", countryCode: "DE", city: "Berlin" },
  { alias: "munich", countryCode: "DE", city: "Munich" },
  { alias: "münchen", countryCode: "DE", city: "Munich" },
  { alias: "munchen", countryCode: "DE", city: "Munich" },
  { alias: "hamburg", countryCode: "DE", city: "Hamburg" },
  { alias: "stuttgart", countryCode: "DE", city: "Stuttgart" },
  { alias: "düsseldorf", countryCode: "DE", city: "Düsseldorf" },
  { alias: "dusseldorf", countryCode: "DE", city: "Düsseldorf" },
  { alias: "frankfurt", countryCode: "DE", city: "Frankfurt" },
  { alias: "nuremberg", countryCode: "DE", city: "Nuremberg" },
  { alias: "nürnberg", countryCode: "DE", city: "Nuremberg" },
  { alias: "cologne", countryCode: "DE", city: "Cologne" },
  { alias: "köln", countryCode: "DE", city: "Cologne" },
  { alias: "london", countryCode: "GB", city: "London" },
  { alias: "oxford", countryCode: "GB", city: "Oxford" },
  { alias: "bristol", countryCode: "GB", city: "Bristol" },
  { alias: "manchester", countryCode: "GB", city: "Manchester" },
  { alias: "edinburgh", countryCode: "GB", city: "Edinburgh" },
  { alias: "amsterdam", countryCode: "NL", city: "Amsterdam" },
  { alias: "utrecht", countryCode: "NL", city: "Utrecht" },
  { alias: "rotterdam", countryCode: "NL", city: "Rotterdam" },
  { alias: "eindhoven", countryCode: "NL", city: "Eindhoven" },
  { alias: "zürich", countryCode: "CH", city: "Zürich" },
  { alias: "zurich", countryCode: "CH", city: "Zürich" },
  { alias: "lausanne", countryCode: "CH", city: "Lausanne" },
  { alias: "geneva", countryCode: "CH", city: "Geneva" },
  { alias: "genève", countryCode: "CH", city: "Geneva" },
  { alias: "basel", countryCode: "CH", city: "Basel" },
  { alias: "bern", countryCode: "CH", city: "Bern" },
  { alias: "vienna", countryCode: "AT", city: "Vienna" },
  { alias: "wien", countryCode: "AT", city: "Vienna" },
  { alias: "dublin", countryCode: "IE", city: "Dublin" },
  { alias: "stockholm", countryCode: "SE", city: "Stockholm" },
  { alias: "copenhagen", countryCode: "DK", city: "Copenhagen" },
  { alias: "oslo", countryCode: "NO", city: "Oslo" },
  { alias: "helsinki", countryCode: "FI", city: "Helsinki" },
  { alias: "madrid", countryCode: "ES", city: "Madrid" },
  { alias: "barcelona", countryCode: "ES", city: "Barcelona" },
  { alias: "milan", countryCode: "IT", city: "Milan" },
  { alias: "milano", countryCode: "IT", city: "Milan" },
  { alias: "rome", countryCode: "IT", city: "Rome" },
  { alias: "roma", countryCode: "IT", city: "Rome" },
  { alias: "warsaw", countryCode: "PL", city: "Warsaw" },
  { alias: "prague", countryCode: "CZ", city: "Prague" },
  { alias: "lisbon", countryCode: "PT", city: "Lisbon" },
  { alias: "brussels", countryCode: "BE", city: "Brussels" },
  { alias: "tokyo", countryCode: "JP", city: "Tokyo" },
  { alias: "osaka", countryCode: "JP", city: "Osaka" },
  { alias: "seoul", countryCode: "KR", city: "Seoul" },
  { alias: "toronto", countryCode: "CA", city: "Toronto" },
  { alias: "vancouver", countryCode: "CA", city: "Vancouver" },
  { alias: "montreal", countryCode: "CA", city: "Montreal" },
  { alias: "sydney", countryCode: "AU", city: "Sydney" },
  { alias: "melbourne", countryCode: "AU", city: "Melbourne" },
];

const US_STATE_CODES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID", "IL", "IN", "IA",
  "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM",
  "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA",
  "WV", "WI", "WY",
]);

function resolveExplicitCountrySegment(segment: string): string | undefined {
  const trimmed = segment.trim();
  if (!trimmed || /^[A-Za-z]{2}$/.test(trimmed)) return undefined;
  const legacy = resolveLegacyCountryCode(trimmed);
  if (legacy && ISO_COUNTRIES.has(legacy)) return legacy;
  return getExplicitCountryLookup().get(normalized(trimmed));
}

function internationalSourceArea(location: JobLocation, areas: readonly SourceNormalizationArea[]): { countryCode: string; city?: string } | undefined {
  const rawText = location.raw.trim();
  if (!rawText || splitDisclosedLocationText(rawText).length !== 1 || /[/|]/u.test(rawText)) return undefined;
  const raw = normalized(rawText);
  const tokens = new Set(raw.split(/[，,、;；/|·\s\-—()（）]+/u).filter(Boolean));
  const matchesChinaAlias = (alias: string) =>
    tokens.has(normalized(alias))
    || (/[市省]$/u.test(alias) && raw.includes(normalized(alias)))
    || (/[a-z]/iu.test(alias) && hasLocationTextAlias(raw, alias));
  // Never reinterpret any string that mentions a Chinese administrative area (e.g. "Shanghai, United States").
  if (areas.some((area) => area.aliases.some(matchesChinaAlias))) return undefined;

  const matchedCountries = new Set<string>();
  const commaSegments = rawText.split(/[,，]/u).map((part) => part.trim()).filter(Boolean);
  for (const seg of commaSegments) {
    const code = resolveExplicitCountrySegment(seg);
    if (code) matchedCountries.add(code);
  }
  if (commaSegments.length === 1) {
    const remoteIso = /^(?:remote|hybrid)\s*[-–—:(（]\s*([A-Za-z]{2}|[A-Za-z.\s]{2,32})[)）]?$/iu.exec(rawText);
    if (remoteIso?.[1]) {
      const candidate = remoteIso[1].trim();
      const upper = candidate.toUpperCase();
      const code = ISO_COUNTRIES.has(upper) ? upper : resolveExplicitCountrySegment(candidate);
      if (code) matchedCountries.add(code);
    }
    const spaceTokens = rawText.split(/\s+/u).filter(Boolean);
    if (spaceTokens.length >= 2) {
      const leadCountry = resolveExplicitCountrySegment(spaceTokens[0]!);
      if (leadCountry) matchedCountries.add(leadCountry);
    }
  }

  const matchedCities = new Map<string, { countryCode: string; city: string }>();
  for (const entry of GLOBAL_CITY_CATALOG) {
    if (tokens.has(entry.alias) || hasLocationTextAlias(raw, entry.alias)) {
      matchedCities.set(`${entry.countryCode}:${entry.city}`, entry);
      matchedCountries.add(entry.countryCode);
    }
  }

  if (matchedCountries.size !== 1) return undefined;
  const countryCode = [...matchedCountries][0]!;
  // Mainland China normalization stays strictly owned by `sourceArea` above.
  if (countryCode === "CN") return undefined;
  let conflictProbeText = rawText;
  if (
    countryCode === "US"
    && commaSegments.length >= 3
    && resolveExplicitCountrySegment(commaSegments.at(-1)!) === "US"
    && US_STATE_CODES.has(commaSegments[commaSegments.length - 2]!.toUpperCase())
  ) {
    conflictProbeText = [...commaSegments.slice(0, -2), commaSegments.at(-1)!].join(", ");
  }
  if (hasConflictingSourceCountry(conflictProbeText, countryCode)) return undefined;
  if (location.countryCode && location.countryCode !== countryCode) return undefined;
  if (matchedCities.size > 1) {
    return location.city ? undefined : { countryCode };
  }
  const singleCity = [...matchedCities.values()][0]?.city;
  if (location.city && singleCity && normalized(location.city) !== normalized(singleCity)) return undefined;
  return { countryCode, ...(singleCity ? { city: singleCity } : {}) };
}

/** Pure, conservative parsing. It never manufactures evidence, manual decisions or coordinates. */
export function sourceAreaProposal(location: JobLocation, areas: readonly SourceNormalizationArea[]): JobLocation | undefined {
  const area = sourceArea(location, areas);
  if (area) {
    const disclosedDistricts = (area.districtNames ?? []).filter(district => normalized(location.raw).includes(normalized(district)));
    const district = location.district ?? (disclosedDistricts.length === 1 ? disclosedDistricts[0] : undefined);
    const next: JobLocation = { ...location, countryCode: location.countryCode ?? area.countryCode,
      region: location.region ?? area.region, regionId: location.regionId ?? area.regionId,
      ...(location.city || area.city ? { city: location.city ?? area.city } : {}),
      ...(district ? { district } : {}),
      precision: ["unknown", "country", "region"].includes(location.precision) ? area.city ? "city" : "region" : location.precision,
      verification: "unverified", provider: location.provider ?? "source-text:china-catalog",
    };
    return next;
  }
  const intl = internationalSourceArea(location, areas);
  if (!intl) return;
  const next: JobLocation = {
    ...location,
    countryCode: location.countryCode ?? intl.countryCode,
    ...(location.city || intl.city ? { city: location.city ?? intl.city } : {}),
    precision: ["unknown", "country"].includes(location.precision) && (location.city || intl.city)
      ? "city"
      : location.precision === "unknown"
        ? "country"
        : location.precision,
    verification: "unverified",
    provider: location.provider ?? "source-text:global-catalog",
  };
  return next;
}

export function planBackgroundEnrichment(data: AtlasDataset, current: AtlasDataset, jobId: string, areas: readonly SourceNormalizationArea[], index?: BackgroundEnrichmentIndex): BackgroundEnrichmentPlan {
  const job = index ? index.jobs.get(jobId) : data.jobs.find(value => value.id === jobId);
  if (!job) return { locations: [], companies: [] };
  const locations: JobLocation[] = [];
  const jobLocations = index ? pickOrdered(job.locationIds, index.locations) : data.locations.filter(value => job.locationIds.includes(value.id));
  for (const location of jobLocations) {
    const effective = index?.currentLocations ? index.currentLocations.get(location.id) : current.locations.find(value => value.id === location.id);
    if (location.verification === "verified" || effective?.userResolution || effective?.officeResolution || index?.protectedLocationIds?.has(location.id)) continue;
    const next = sourceAreaProposal(location, areas);
    if (next && JSON.stringify(next) !== JSON.stringify(location)) locations.push(next);
  }
  const company = companyCandidate(data, job.companyId, index);
  return { locations, companies: company ? [company] : [] };
}

export function applyBackgroundEnrichment(data: AtlasDataset, plan: BackgroundEnrichmentPlan, index?: BackgroundEnrichmentIndex): AtlasDataset {
  if (!plan.locations.length && !plan.companies.length) return data;
  const locations = new Map(plan.locations.map(value => [value.id, value]));
  const companies = new Map(plan.companies.map(value => [value.id, value]));
  if (index) {
    for (const loc of plan.locations) {
      const existing = index.locations.get(loc.id);
      if (existing) index.locations.set(loc.id, { item: loc, order: existing.order });
    }
    for (const comp of plan.companies) {
      index.companies.set(comp.id, comp);
      index.companyCandidateMemo?.delete(comp.id);
    }
  }
  return {
    ...data,
    locations: plan.locations.length ? data.locations.map(value => locations.get(value.id) ?? value) : data.locations,
    companies: plan.companies.length ? data.companies.map(value => companies.get(value.id) ?? value) : data.companies,
  };
}
