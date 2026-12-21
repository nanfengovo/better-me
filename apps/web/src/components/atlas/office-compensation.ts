import type { AtlasDataset, JobLocation, JobSearchItem } from "@better-me/opportunities";
import { getDatasetIndex } from "./dataset-index";

/** Reuse the query's source-filtered disclosures. A posting-wide amount can identify a single workplace. */
export function compensationAtOffice(item: JobSearchItem, office: JobLocation | undefined, data: AtlasDataset | null) {
  const all = item.salaryCandidates.length || !item.salary ? item.salaryCandidates : [item.salary];
  const original = { pay: item.salary, candidates: all, ambiguous: item.salarySelection === "ambiguous" };
  if (!office || !all.length) return original;
  const index = data && getDatasetIndex(data);
  const workplaceIds = item.job.locationIds.filter(id => index?.getLocations().get(id)?.kind !== "remote-region");
  const candidates = all.filter(candidate => {
    if (candidate.locationIds?.length) return candidate.locationIds.includes(office.id);
    if (workplaceIds.length === 1 && workplaceIds[0] === office.id) return true;
    return item.sources.some(source => {
      const listing = index?.getListings().get(source.listingId);
      if (!listing || listing.sourceId !== source.sourceId || (listing.canonicalJobId && listing.canonicalJobId !== item.job.id)) return false;
      const hasPay = listing.compensationIds?.includes(candidate.compensationId) ?? candidate.evidence.some(ref => listing.observationIds.includes(ref.observationId));
      if (!hasPay) return false;
      const places = listing.locationIds ?? workplaceIds.filter(id =>
        index?.getLocations().get(id)?.evidence.some(ref => listing.observationIds.includes(ref.observationId)));
      return places.includes(office.id) && !places.some(id => id !== office.id && workplaceIds.includes(id));
    });
  });
  if (candidates.length === all.length) return original;
  const pay = candidates.length === 1 ? candidates[0] : candidates.find(candidate => candidate.compensationId === item.salary?.compensationId);
  return { pay, candidates, ambiguous: !pay && candidates.length > 1 };
}
