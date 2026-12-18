import { createHash } from "node:crypto";
import {
  AtlasDatasetObjectSchema, deriveEntityId, normalizeSourceUrl, ToolError, type AtlasDataset,
  type CanonicalJob, type EvidenceRef, type SourceDefinition, type SourceListing,
} from "@better-me/opportunities";
import { SourceJobRecordSchema, type SourceJobRecord, type SourcePage, type ReviewedCardCompanyConflict } from "@better-me/source-adapters";
import { configuredOfficialListingIdentity, isOfficialDiscoveryNativeIdentity } from "./official-job-identity.js";
import type { ProjectionSelection } from "./projection-slice.js";

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, stableValue(item)]));
  return value;
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(stableValue(value))).digest("hex");
const unique = <T>(values: readonly T[]) => [...new Set(values)];
export const OFFICIAL_DISCOVERY_SOURCE_ID = "official-job-discovery";
function savedDiscoveryIdentities(source: SourceDefinition, record: { url?: string; sourceRecordId?: string }): string[] {
  if (source.adapterId === "official-job-detail") return [];
  const native = configuredOfficialListingIdentity(source, record);
  const fallback = record.url && (["greenhouse", "lever", "ashby", "workable", "tencent", "smartrecruiters", "jobposting-jsonld", "eightfold-pcs"].includes(source.adapterId))
    ? normalizeSourceUrl(record.url) : undefined;
  return [...new Set([native, fallback].filter((value): value is string => Boolean(value)))];
}
export function emptyDelta(revision = 0): AtlasDataset {
  return { schemaVersion: 1, revision, sources: [], companies: [], jobs: [], locations: [], compensations: [], listings: [], observations: [], snapshots: [] };
}
export type ProjectedLead = { id: string; sourceId: string; observedAt: string; record: SourceJobRecord };
export type SourceProjection = { delta: AtlasDataset; leads: ProjectedLead[]; unchangedJobs: number; conflicts?: ReviewedCardCompanyConflict[] };
/** Host-selected provenance; source records and tool arguments cannot elevate their own trust. */
export type SourceProjectionOptions = {
  mode?: "source" | "user-reviewed-browser";
  isolateCompanyConflicts?: boolean;
  officialDetailJobId?: string;
  /** Per-record observation time for reviewed batches captured across multiple frames. */
  reviewedCardTimes?: ReadonlyMap<string, string>;
  reviewedCardRawRecords?: ReadonlyMap<string, SourceJobRecord>;
  reviewedCardConfirmedLocations?: ReadonlySet<string>;
};
const completenessRank = { lead: 0, excerpt: 1, detail: 2 } as const;

function followsSameReviewedSummary(snapshot: AtlasDataset, listing: SourceListing, cardLocationText: string) {
  const locationIds = new Set(listing.locationIds);
  const activeOffices = snapshot.locations.filter(location => locationIds.has(location.id) && location.kind === "office" && location.streetAddress);
  if (!activeOffices.length) return false;
  const observations = new Map(snapshot.observations.filter(observation => observation.listingId === listing.id)
    .map(observation => [observation.id, observation]));
  const detailIds = new Set(activeOffices.flatMap(location => location.evidence.map(ref => ref.observationId)));
  const detail = [...listing.observationIds].reverse().find(id => {
    const observation = observations.get(id);
    return detailIds.has(id) && observation?.detailFetchedAt && !observation.feedFetchedAt && observation.rawText && !observation.snapshotId;
  });
  if (!detail) return false;
  const previousCards = new Set(listing.observationIds.slice(0, listing.observationIds.indexOf(detail))
    .filter(id => observations.get(id)?.feedFetchedAt && observations.get(id)?.completeness === "excerpt"));
  // New detail captures retain the same listing's current summary evidence.
  if (activeOffices.some(location => location.evidence.some(ref => previousCards.has(ref.observationId) && ref.quote === cardLocationText))) return true;
  // Older captures did not retain their summary refs. A historical location
  // only proves compatibility if the immediately preceding card disclosed it.
  const previousCard = [...previousCards].at(-1);
  return Boolean(previousCard && snapshot.locations.some(location => location.evidence.some(ref =>
    ref.observationId === previousCard && ref.quote === cardLocationText)));
}

/** Stable source identities needed before projection; never selects a whole source library. */
export async function sourceProjectionSelection(source: SourceDefinition, page: Pick<SourcePage, "records">): Promise<ProjectionSelection> {
  const listings = new Set<string>(), companies = new Set<string>(), locations = new Set<string>(), compensations = new Set<string>();
  for (const input of page.records) {
    const record = SourceJobRecordSchema.parse(input);
    const identity = record.sourceRecordId ?? normalizeSourceUrl(record.url!);
    const listingId = await deriveEntityId("listing", [source.sourceId, identity]);
    listings.add(listingId);
    for (const discovery of savedDiscoveryIdentities(source, record)) {
      listings.add(await deriveEntityId("listing", [OFFICIAL_DISCOVERY_SOURCE_ID, discovery]));
    }
    if (record.companyName) companies.add(await deriveEntityId("company", [source.sourceId, record.companyName.normalize("NFKC").trim().toLowerCase()]));
    for (const location of record.locations) for (const kind of ["office", "remote-region"]) {
      const fields = { raw: location.raw, countryCode: location.countryCode, region: location.region, city: location.city };
      locations.add(await deriveEntityId("location", [listingId, kind, digest(fields)]));
      if (location.streetAddress || location.postalCode) locations.add(await deriveEntityId("location", [listingId, kind, digest({ ...fields,
        streetAddress: location.streetAddress, postalCode: location.postalCode, addressIdentityVersion: 1 })]));
    }
    for (const compensation of record.compensations) compensations.add(await deriveEntityId("compensation", [listingId, digest(compensation)]));
  }
  return { sources: [source.sourceId], listings: [...listings], companies: [...companies], locations: [...locations], compensations: [...compensations] };
}

/** Pure projection. External claims never become personal facts or inferred company ownership. */
export async function projectSourcePage(snapshot: AtlasDataset, source: SourceDefinition, page: SourcePage, runId: string, options: SourceProjectionOptions = {}): Promise<SourceProjection> {
  const reviewedBrowser = options.mode === "user-reviewed-browser";
  // Confirming adoption of a parsed card is not a manual title override.
  const titleMethod = reviewedBrowser ? "parser" : "source-structured";
  const extractionMethod = reviewedBrowser ? "browser" : "source-structured";
  const delta = emptyDelta(snapshot.revision);
  delta.sources.push(source);
  const leads: ProjectedLead[] = [];
  const conflicts: ReviewedCardCompanyConflict[] = [];
  const seen = new Map<string, string>();
  const snapshotListingsById = new Map(snapshot.listings.map(item => [item.id, item]));
  const snapshotNativeOfficialJobs = new Set<string>();
  for (const item of snapshot.listings) {
    if (item.canonicalJobId && item.sourceId === OFFICIAL_DISCOVERY_SOURCE_ID && isOfficialDiscoveryNativeIdentity(item.sourceRecordId)) {
      snapshotNativeOfficialJobs.add(item.canonicalJobId);
    }
  }
  const snapshotJobsById = new Map(snapshot.jobs.map(item => [item.id, item]));
  const snapshotCompaniesById = new Map(snapshot.companies.map(item => [item.id, item]));
  const snapshotObservationIds = new Set(snapshot.observations.map(item => item.id));
  const snapshotLocationsById = new Map(snapshot.locations.map(item => [item.id, item]));
  const snapshotCompensationIds = new Set(snapshot.compensations.map(item => item.id));
  const snapshotSnapshotsById = new Map(snapshot.snapshots.map(item => [item.id, item]));
  const snapshotSnapshotsByListing = new Map<string, AtlasDataset["snapshots"]>();
  for (const item of snapshot.snapshots) {
    const list = snapshotSnapshotsByListing.get(item.listingId);
    if (list) list.push(item); else snapshotSnapshotsByListing.set(item.listingId, [item]);
  }
  const deltaCompanyIds = new Set<string>();
  const deltaLocationsById = new Map<string, number>();
  const deltaCompensationIds = new Set<string>();
  const deltaSnapshotIds = new Set<string>();
  const normalizeName = (name: string) => name.normalize("NFKC").trim().toLowerCase();
  let unchangedJobs = 0;
  for (const input of page.records) {
    const record = SourceJobRecordSchema.parse(input);
    const identity = record.sourceRecordId ?? normalizeSourceUrl(record.url!);
    const listingId = await deriveEntityId("listing", [source.sourceId, identity]);
    const observedAt = (reviewedBrowser ? options.reviewedCardTimes?.get(identity) : undefined) ?? page.observedAt;
    const rawRecord = reviewedBrowser ? options.reviewedCardRawRecords?.get(identity) : undefined;
    // The same observed card retains its identity when parsers learn to interpret more fields.
    const signature = reviewedBrowser
      ? digest({ record: rawRecord ? SourceJobRecordSchema.parse(rawRecord) : record, mode: "user-reviewed-browser" })
      : digest(record);
    if (seen.has(listingId)) {
      if (seen.get(listingId) !== signature) throw new Error("conflicting-source-record");
      continue;
    }
    seen.set(listingId, signature);
    // Campaigns, directories and incomplete employer identities remain discoverable leads.
    if (record.entityType !== "job-posting" || !record.companyName) {
      leads.push({ id: await deriveEntityId("lead", [source.sourceId, identity]), sourceId: source.sourceId, observedAt,
        record: { ...record, entityType: record.entityType === "recruitment-campaign" ? "recruitment-campaign" : "discovery-lead", completeness: "lead" } });
      continue;
    }
    const oldListing = snapshotListingsById.get(listingId);
    // A saved posting and the first refresh of its employer board share one canonical job.
    const discoveredIds = oldListing ? [] : await Promise.all(savedDiscoveryIdentities(source, record)
      .map(identity => deriveEntityId("listing", [OFFICIAL_DISCOVERY_SOURCE_ID, identity])));
    const normalizedRecordUrl = discoveredIds.length && record.url ? normalizeSourceUrl(record.url) : undefined;
    const previouslySaved = discoveredIds.map(id => {
      const item = snapshotListingsById.get(id);
      if (!item || item.sourceId !== OFFICIAL_DISCOVERY_SOURCE_ID) return undefined;
      if (isOfficialDiscoveryNativeIdentity(item.sourceRecordId)) return item;
      if (item.canonicalUrl === normalizedRecordUrl && !(item.canonicalJobId && snapshotNativeOfficialJobs.has(item.canonicalJobId))) return item;
      return undefined;
    }).find(Boolean);
    const reviewedOfficialJobId = source.sourceId === OFFICIAL_DISCOVERY_SOURCE_ID ? options.officialDetailJobId : undefined;
    const jobId = oldListing?.canonicalJobId ?? reviewedOfficialJobId ?? previouslySaved?.canonicalJobId ?? await deriveEntityId("job", [source.sourceId, identity]);
    const oldJob = snapshotJobsById.get(jobId);
    const companyId = oldJob?.companyId ?? await deriveEntityId("company", [source.sourceId, record.companyName.normalize("NFKC").trim().toLowerCase()]);
    const oldCompany = snapshotCompaniesById.get(companyId);
    if (oldCompany && !oldCompany.names.some((name) => normalizeName(name) === normalizeName(record.companyName!))) {
      if (!reviewedBrowser || !options.isolateCompanyConflicts) throw new ToolError("source-changed");
      // Reject before projecting any fields, observations, locations or employer
      // entities for this card. Only this explicit conflict is isolatable.
      conflicts.push({ reason: "company-ownership-conflict", sourceId: source.sourceId, sourceRecordId: identity,
        jobId, listingId, url: record.url!, title: record.title, company: record.companyName,
        existingCompanyId: oldCompany.id, existingCompanyNames: [...oldCompany.names],
        pageUrl: record.evidence[0]!.sourceUrl, capturedAt: observedAt });
      continue;
    }
    // Cursor overlap is common. Replaying an identical record in one run must not conflict
    // with its immutable observation, while changed content gets a separate observation.
    const observationId = await deriveEntityId("observation", [listingId, runId, signature]);
    if (snapshotObservationIds.has(observationId)) { unchangedJobs++; continue; }
    const evidence = (field: string, quote?: string): EvidenceRef[] => {
      const entries = record.evidence.filter(entry => {
        if (field === "locations" && /^locations\.\d+(?:\.|$)/u.test(entry.field)) return false;
        return entry.field === field || entry.field.startsWith(`${field}.`);
      });
      if (entries.length) return entries.slice(0, 200).map(({ sourceUrl, selector, quote }) => ({ observationId, sourceUrl, observedAt, ...(selector ? { selector } : {}), ...(quote ? { quote } : {}) }));
      return record.url && quote ? [{ observationId, sourceUrl: record.url, observedAt, quote: quote.slice(0, 20_000) }] : [];
    };
    if (!snapshotCompaniesById.has(companyId) && !deltaCompanyIds.has(companyId)) {
      deltaCompanyIds.add(companyId);
      delta.companies.push({ id: companyId, names: [record.companyName], domains: [], parentCompanyIds: [], manualOverrides: [], ultimateControllers: { value: [], evidence: [], method: "source-structured", verification: "unknown", revision: 0 } });
    }
    const selectedSnapshot = oldJob?.selectedSnapshotId ? snapshotSnapshotsById.get(oldJob.selectedSnapshotId) : undefined;
    const retainDescription = Boolean(selectedSnapshot && completenessRank[selectedSnapshot.completeness] > completenessRank[record.completeness]);
    const preferDetailedFields = reviewedBrowser && retainDescription;
    const workMode = oldJob && (record.workMode === "unknown" || preferDetailedFields && oldJob.workMode !== "unknown")
      ? oldJob.workMode : record.workMode;
    const employmentType = oldJob && (record.employmentType === "unknown" || preferDetailedFields && oldJob.employmentType !== "unknown")
      ? oldJob.employmentType : record.employmentType;
    const cardLocationText = rawRecord?.locations[0]?.raw;
    const previousLocations = oldListing?.locationIds ?? [];
    const keepReviewedLocation = cardLocationText && (previousLocations.some(id => {
      if (!options.reviewedCardConfirmedLocations?.has(id)) return false;
      const prior = snapshotLocationsById.get(id);
      return prior?.raw === cardLocationText || (record.workMode !== "remote" || !prior?.streetAddress)
        && prior?.evidence.some(ref => ref.quote === cardLocationText);
    }) || (record.workMode !== "remote" && oldListing && followsSameReviewedSummary(snapshot, oldListing, cardLocationText)));
    const locationIds: string[] = keepReviewedLocation ? [...previousLocations] : [];
    const findLocation = (id: string) => {
      const queuedIdx = deltaLocationsById.get(id);
      return queuedIdx !== undefined ? delta.locations[queuedIdx] : snapshotLocationsById.get(id);
    };
    for (const [locationIndex, location] of (keepReviewedLocation ? [] : record.locations).entries()) {
      const indexed = "locations." + locationIndex;
      const specificEvidence = record.evidence.some(entry => entry.field === indexed || entry.field.startsWith(indexed + "."));
      const locationField = specificEvidence ? indexed : "locations";
      const kind = workMode === "remote" ? "remote-region" : "office";
      // The pre-address identity stays compatible. Explicit address changes instead
      // identify a new source place; omitted fields cannot be spliced from the old office.
      const identityFields = { raw: location.raw, countryCode: location.countryCode, region: location.region, city: location.city };
      const identityDigest = digest(identityFields);
      const legacyId = await deriveEntityId("location", [listingId, kind, identityDigest]);
      const samePlace = (item: NonNullable<ReturnType<typeof findLocation>>) => item.kind === kind
        && digest({ raw: item.raw, countryCode: item.countryCode, region: item.region, city: item.city }) === identityDigest;
      const conflicts = (item: NonNullable<ReturnType<typeof findLocation>>) => (["streetAddress", "postalCode"] as const)
        .some(field => location[field] && item[field] && location[field] !== item[field]);
      // Prefer this listing's current contribution over historical locations with
      // the same label, so a sparse refresh after a move cannot restore its old street.
      const current = unique([...(oldListing?.locationIds ?? []), ...locationIds]).map(findLocation)
        .filter((item): item is NonNullable<typeof item> => Boolean(item && samePlace(item)));
      if (current.some(item => item.userResolution || item.officeResolution)) throw new ToolError("source-changed");
      const compatible = current.filter(item => !conflicts(item));
      if (compatible.length > 1 && !location.streetAddress && !location.postalCode) {
        locationIds.push(...compatible.map(item => item.id));
        continue;
      }
      let existing = compatible.length === 1 ? compatible[0] : undefined;
      let id = existing?.id ?? legacyId, supplied = location, locationEvidence = evidence(locationField, location.raw);
      const legacy = findLocation(legacyId);
      const previous = existing;
      const additions = previous && (["streetAddress", "postalCode"] as const).some(field => location[field] && !previous[field]);
      const replacement = !existing && (current.length > 0 || !!legacy?.streetAddress || !!legacy?.postalCode);
      if (replacement || additions && id !== legacyId) {
        // An address-specific ID is immutable. Compatible additive disclosures can
        // retain the explicitly known counterpart, but an actual move starts only
        // from this response's fields, even when a previous postcode was present.
        if (existing) {
          supplied = { ...(existing.streetAddress ? { streetAddress: existing.streetAddress } : {}),
            ...(existing.postalCode ? { postalCode: existing.postalCode } : {}), ...location };
          locationEvidence = [...new Map([...existing.evidence, ...locationEvidence].map(ref => [digest(ref), ref])).values()].slice(0, 200);
        }
        id = await deriveEntityId("location", [listingId, kind, digest({ ...identityFields,
          streetAddress: supplied.streetAddress, postalCode: supplied.postalCode, addressIdentityVersion: 1 })]);
        existing = findLocation(id);
      } else if (!existing) existing = legacy;
      if (existing?.userResolution || existing?.officeResolution) throw new ToolError("source-changed");
      locationIds.push(id);
      const queued = deltaLocationsById.get(id);
      if (!existing) {
        deltaLocationsById.set(id, delta.locations.length);
        delta.locations.push({ id, ...supplied, kind, precision: location.city ? "city" : location.region ? "region" : location.countryCode ? "country" : "unknown", evidence: locationEvidence, verification: "unverified" });
      } else {
        const additions: { streetAddress?: string; postalCode?: string } = {};
        for (const field of ["streetAddress", "postalCode"] as const) {
          const supplied = location[field], prior = existing[field];
          // A changed address is not a compatible enrichment of the legacy identity.
          if (supplied && prior && supplied !== prior) throw new ToolError("source-changed");
          if (supplied && !prior) additions[field] = supplied;
        }
        if (Object.keys(additions).length) {
          // Source projection is fed the repository's base snapshot. Do not import
          // a user overlay if a caller accidentally supplies the visible snapshot.
          if (existing.userResolution || existing.officeResolution) throw new ToolError("source-changed");
          const refs = [...new Map([...existing.evidence, ...evidence(locationField, location.raw)].map(ref => [digest(ref), ref])).values()].slice(0, 200);
          const enhanced = { ...existing, ...additions, evidence: refs };
          if (queued !== undefined) delta.locations[queued] = enhanced;
          else { deltaLocationsById.set(id, delta.locations.length); delta.locations.push(enhanced); }
        }
      }
    }
    // No disclosed value is not evidence that a former address or salary was removed.
    if (!keepReviewedLocation && !record.locations.length) {
      const disclosedRemote = record.workMode === "remote" && workMode === "remote";
      locationIds.push(...(oldListing?.locationIds ?? []).filter((id) => !disclosedRemote || snapshotLocationsById.get(id)?.kind === "remote-region"));
    }
    const compensationIds: string[] = [];
    for (const compensation of record.compensations) {
      const id = await deriveEntityId("compensation", [listingId, digest(compensation)]);
      compensationIds.push(id);
      if (!snapshotCompensationIds.has(id) && !deltaCompensationIds.has(id)) {
        deltaCompensationIds.add(id);
        delta.compensations.push({ id, ...compensation, evidence: evidence("compensations", compensation.raw), verification: "unverified" });
      }
    }
    if (!record.compensations.length) compensationIds.push(...(oldListing?.compensationIds ?? []));
    // A blank payload is absence of JD evidence, not a newer authoritative version.
    // Keep nonblank source bytes untouched for snapshot identity and provenance.
    const description = record.description?.trim() ? record.description : undefined;
    const contentHash = createHash("sha256").update(description ?? "").digest("hex");
    const observedCompleteness = record.completeness === "detail" && record.description !== undefined && !description ? "excerpt" : record.completeness;
    // Reuse legacy IDs when their content and provenance match, while keeping a card
    // excerpt distinct from a later complete JD or another extraction method.
    const oldSnapshot = snapshotSnapshotsByListing.get(listingId)?.find((item) => item.contentHash === contentHash && item.text === description
      && item.completeness === record.completeness && item.extractionMethod === extractionMethod);
    const snapshotId = description ? oldSnapshot?.id ?? await deriveEntityId("snapshot", [listingId, contentHash, record.completeness, extractionMethod]) : undefined;
    if (description && snapshotId && !oldSnapshot && !deltaSnapshotIds.has(snapshotId)) {
      deltaSnapshotIds.add(snapshotId);
      delta.snapshots.push({ id: snapshotId, listingId, observationId, text: description, contentHash, createdAt: observedAt, ...(record.url ? { sourceUrl: record.url } : {}), extractionMethod, completeness: record.completeness });
    }
    const keepOther = (current: string[], oldContribution: string[] | undefined) => oldJob && (oldJob.listingIds.length > 1 || previouslySaved || reviewedOfficialJobId) ? current.filter((id) => !oldContribution?.includes(id)) : [];
    const title: CanonicalJob["title"] = oldJob?.title.value === record.title || oldJob?.title.method === "manual" ? oldJob.title : { value: record.title, evidence: evidence("title", record.title), method: titleMethod, verification: "unverified", revision: (oldJob?.title.revision ?? -1) + 1 };
    const next: CanonicalJob = {
      ...oldJob, id: jobId, companyId, title, description: retainDescription ? oldJob!.description : description ?? oldJob?.description ?? "",
      locationIds: unique([...keepOther(oldJob?.locationIds ?? [], oldListing?.locationIds), ...locationIds]),
      compensationIds: unique([...keepOther(oldJob?.compensationIds ?? [], oldListing?.compensationIds), ...compensationIds]),
      listingIds: unique([...(oldJob?.listingIds ?? []), listingId]),
      ...(snapshotId && !retainDescription ? { selectedSnapshotId: snapshotId } : {}), workMode, employmentType,
      remoteEligibleRegions: unique(record.remoteEligibleRegions.length ? record.remoteEligibleRegions : oldJob?.remoteEligibleRegions ?? []), status: record.availability === "unknown" ? oldJob?.status ?? "unknown" : record.availability,
      revision: oldJob?.revision ?? 0, updatedAt: oldJob?.updatedAt ?? observedAt,
    };
    const changed = !oldJob || digest(next) !== digest(oldJob);
    if (changed && oldJob) { next.revision++; next.updatedAt = observedAt; }
    if (!changed) unchangedJobs++;
    delta.jobs.push(next);
    delta.listings.push({
      ...oldListing, id: listingId, sourceId: source.sourceId, ...(record.sourceRecordId ? { sourceRecordId: record.sourceRecordId } : {}),
      ...(record.url ? { canonicalUrl: normalizeSourceUrl(record.url) } : {}), ...(record.applicationUrl ? { applicationUrl: record.applicationUrl } : {}),
      canonicalJobId: jobId, locationIds: unique(locationIds), compensationIds: unique(compensationIds), observationIds: unique([...(oldListing?.observationIds ?? []), observationId]),
      firstDiscoveredAt: oldListing?.firstDiscoveredAt ?? observedAt, recordLastSeenAt: observedAt,
    });
    delta.observations.push({ id: observationId, listingId, fetchedAt: observedAt, feedFetchedAt: observedAt,
      result: observedCompleteness === "detail" ? "read" : "partial", availability: record.availability,
      ...(record.availability !== "unknown" && record.availabilityBasis ? { availabilityMethod: record.availabilityBasis, availabilityVerifiedAt: observedAt } : {}),
      ...(snapshotId ? { snapshotId, contentHash } : {}), completeness: observedCompleteness,
      ...(record.sourcePublishedRaw ? { sourcePublishedRaw: record.sourcePublishedRaw } : {}), ...(record.sourcePublishedAt ? { sourcePublishedAt: record.sourcePublishedAt } : {}),
      ...(record.sourceUpdatedRaw ? { sourceUpdatedRaw: record.sourceUpdatedRaw } : {}), ...(record.sourceUpdatedAt ? { sourceUpdatedAt: record.sourceUpdatedAt } : {}), warnings: record.warnings,
    });
  }
  return { delta: AtlasDatasetObjectSchema.parse(delta), leads, unchangedJobs, ...(conflicts.length ? { conflicts } : {}) };
}
