import { createHash } from "node:crypto";
import { deriveEntityId, normalizeSourceUrl, type SourceListing, type SourceObservation } from "@better-me/opportunities";
import type { OfficialJobClosureEvidence, OfficialJobDiscoveryCandidate } from "@better-me/source-adapters";
import { emptyDelta, OFFICIAL_DISCOVERY_SOURCE_ID } from "./projection.js";
import { configuredOfficialListingIdentity, isOfficialDiscoveryNativeIdentity, officialDiscoveryListingIdentity } from "./official-job-identity.js";
import { RepositoryError, type JobRepository } from "./repository.js";

export type OfficialAvailabilityEvidence = OfficialJobClosureEvidence | (Omit<OfficialJobClosureEvidence, "reason"> & { reason: "availability-restored" });

const observedKey = (evidence: OfficialAvailabilityEvidence) => createHash("sha256").update(JSON.stringify(evidence)).digest("hex");

function latestKnownByListing(observations: SourceObservation[]): Map<string, SourceObservation> {
  const latest = new Map<string, SourceObservation>();
  for (const item of observations) {
    if (item.availability === "unknown") continue;
    const current = latest.get(item.listingId);
    const ordering = current && (Date.parse(item.availabilityVerifiedAt ?? item.fetchedAt) - Date.parse(current.availabilityVerifiedAt ?? current.fetchedAt)
      || Number(item.availabilityMethod === "detail-explicit") - Number(current.availabilityMethod === "detail-explicit")
      || Number(item.availability === "closed") - Number(current.availability === "closed"));
    if (ordering === undefined || ordering > 0) latest.set(item.listingId, item);
  }
  return latest;
}

/** Append publisher evidence to already indexed listings. This never creates a job. */
export async function applyOfficialJobAvailability(
  repository: JobRepository, job: OfficialJobDiscoveryCandidate, evidence: OfficialAvailabilityEvidence,
  actorScope: string, check: () => void,
) {
  const url = normalizeSourceUrl(job.url);
  const sourceId = job.sourceId ?? job.sourceProposal?.sourceId;
  const identity = officialDiscoveryListingIdentity(url, job.jobId, sourceId);
  const availability = evidence.reason === "availability-restored" ? "open" : "closed";
  const listingIds = await Promise.all([
    deriveEntityId("listing", [OFFICIAL_DISCOVERY_SOURCE_ID, identity ?? url]),
    ...(sourceId && job.jobId ? [deriveEntityId("listing", [sourceId, job.jobId])] : []),
  ]);
  const signature = observedKey(evidence);
  const time = Date.parse(evidence.observedAt);
  const listingIdentity = (listing: SourceListing, sources: Awaited<ReturnType<JobRepository["readSourceDefinitions"]>>) => {
    if (listing.sourceId === OFFICIAL_DISCOVERY_SOURCE_ID) return listing.sourceRecordId;
    const configured = sources.find(source => source.sourceId === listing.sourceId);
    return configured && configuredOfficialListingIdentity(configured, { url: listing.canonicalUrl, sourceRecordId: listing.sourceRecordId });
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    check();
    const snapshot = await repository.readProjectionSnapshot({ listings: listingIds }, url);
    const scoped = snapshot.listings.filter(listing => listing.canonicalJobId && identity
      && listingIdentity(listing, snapshot.sources) === identity);
    const scopedOwners = new Set(scoped.map(listing => listing.canonicalJobId));
    const legacy = snapshot.listings.filter(listing => listing.canonicalJobId && listing.canonicalUrl === url
      && listing.sourceId === OFFICIAL_DISCOVERY_SOURCE_ID && !listing.sourceRecordId
      && !snapshot.listings.some(sibling => sibling.canonicalJobId === listing.canonicalJobId
        && isOfficialDiscoveryNativeIdentity(sibling.sourceRecordId) && sibling.sourceRecordId !== identity));
    const fallback = !identity && job.sourceId ? snapshot.listings.filter(listing =>
      listing.canonicalJobId && listing.sourceId === job.sourceId && listing.canonicalUrl === url && listing.sourceRecordId === job.jobId) : [];
    const weak = [...legacy.filter(listing => !scopedOwners.size || scopedOwners.has(listing.canonicalJobId)), ...fallback];
    if (!scoped.length && new Set(weak.map(listing => listing.canonicalJobId)).size > 1) return "ambiguous" as const;
    const candidates = [...scoped, ...weak];
    const jobIds = new Set(candidates.map(listing => listing.canonicalJobId));
    if (!jobIds.size) return "not-indexed" as const;
    const delta = emptyDelta(snapshot.revision);
    for (const listing of candidates) {
      const observationId = await deriveEntityId("observation", [listing.id, "official-closure", signature]);
      if (snapshot.observations.some(item => item.id === observationId)) continue;
      delta.observations.push({
        id: observationId, listingId: listing.id, fetchedAt: evidence.observedAt, detailFetchedAt: evidence.observedAt,
        result: "read", availability, availabilityMethod: evidence.reason === "repeated-not-found" ? "source-explicit" : "detail-explicit", availabilityVerifiedAt: evidence.observedAt,
        completeness: "excerpt", warnings: [`Official job availability · ${evidence.reason}`], rawText: evidence.evidenceUrl,
      });
      delta.listings.push({ ...listing, observationIds: [...listing.observationIds, observationId] });
    }
    if (!delta.observations.length) return "applied" as const;
    const latest = latestKnownByListing([...snapshot.observations, ...delta.observations]);
    for (const existing of snapshot.jobs) {
      if (!jobIds.has(existing.id)) continue;
      const statuses = existing.listingIds.map(id => latest.get(id)?.availability);
      const status = statuses.includes("open") ? "open" : statuses.includes("closed") ? "closed" : existing.status;
      if (existing.status !== status) delta.jobs.push({ ...existing, status, revision: existing.revision + 1,
        updatedAt: Date.parse(existing.updatedAt) > time ? existing.updatedAt : evidence.observedAt });
    }
    check();
    try {
      // The same publisher evidence can reach a listing first indexed later.
      // Observation IDs stay tied to the original evidence and listing; receipts
      // bind this write only to the still-pending set.
      const writeFingerprint = createHash("sha256").update(JSON.stringify([signature, delta.listings.map(listing => listing.id).sort()])).digest("hex");
      await repository.importSnapshot(delta, {
        actorScope, requestFingerprint: writeFingerprint, idempotencyKey: "official-closure:" + writeFingerprint,
        projectedRevision: snapshot.revision,
      });
      return "applied" as const;
    } catch (error) {
      if (!(error instanceof RepositoryError) || error.code !== "stale-version" || attempt === 4) throw error;
    }
  }
}
