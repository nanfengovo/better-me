import { createHash } from "node:crypto";
import { deriveEntityId, normalizeSourceUrl, type SourceListing } from "@better-me/opportunities";
import type { OfficialJobClosureEvidence, OfficialJobDiscoveryCandidate } from "@better-me/source-adapters";
import { emptyDelta, OFFICIAL_DISCOVERY_SOURCE_ID } from "./projection.js";
import { configuredOfficialListingIdentity, isOfficialDiscoveryNativeIdentity, officialDiscoveryListingIdentity } from "./official-job-identity.js";
import { RepositoryError, type JobRepository } from "./repository.js";

export type OfficialAvailabilityEvidence = OfficialJobClosureEvidence | (Omit<OfficialJobClosureEvidence, "reason"> & { reason: "availability-restored" });

const observedKey = (evidence: OfficialAvailabilityEvidence) => createHash("sha256").update(JSON.stringify(evidence)).digest("hex");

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
    const candidates = snapshot.listings.filter(listing => listing.canonicalJobId && (
      identity && listingIdentity(listing, snapshot.sources) === identity
      || listing.canonicalUrl === url && listing.sourceId === OFFICIAL_DISCOVERY_SOURCE_ID && !listing.sourceRecordId
        && !snapshot.listings.some(sibling => sibling.canonicalJobId === listing.canonicalJobId
          && isOfficialDiscoveryNativeIdentity(sibling.sourceRecordId) && sibling.sourceRecordId !== identity)
      || !identity && !!job.sourceId && listing.sourceId === job.sourceId && listing.canonicalUrl === url && listing.sourceRecordId === job.jobId
    ));
    const jobIds = new Set(candidates.map(listing => listing.canonicalJobId));
    if (jobIds.size !== 1) return;
    const existing = snapshot.jobs.find(item => jobIds.has(item.id));
    if (!existing) return;
    const delta = emptyDelta(snapshot.revision);
    const matched = new Set(candidates.map(item => item.id));
    const newerEvidence = snapshot.observations.some(item => matched.has(item.listingId) && Date.parse(item.fetchedAt) > time);
    const explicitlyOpenElsewhere = existing.listingIds.some(id => {
      if (matched.has(id)) return false;
      const latest = snapshot.observations.filter(item => item.listingId === id && item.availability !== "unknown")
        .sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt))[0];
      return latest?.availability === "open";
    });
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
    if (!delta.observations.length) return;
    if (!newerEvidence && (availability === "open" || !explicitlyOpenElsewhere) && existing.status !== availability) {
      delta.jobs.push({ ...existing, status: availability, revision: existing.revision + 1,
        updatedAt: Date.parse(existing.updatedAt) > time ? existing.updatedAt : evidence.observedAt });
    }
    check();
    try {
      await repository.importSnapshot(delta, {
        actorScope, requestFingerprint: signature, idempotencyKey: "official-closure:" + signature,
        projectedRevision: snapshot.revision,
      });
      return;
    } catch (error) {
      if (!(error instanceof RepositoryError) || error.code !== "stale-version" || attempt === 4) throw error;
    }
  }
}
