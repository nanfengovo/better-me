import type { JobLocation, JobSearchItem } from "@better-me/opportunities";

export type OfficeScope = { jobId: string; locationIds: string[] }[];
export function needsOfficeLookup(loc: JobLocation) {
  return loc.kind !== "remote-region" && loc.evidence.length > 0 &&
    !(loc.coordinates && ["address", "manual"].includes(loc.precision) && loc.verification !== "conflicting");
}

/** Freeze only the locations in each matched row. Never expand job.locationIds here. */
export function captureOfficeScope(items: Pick<JobSearchItem, "job" | "locations">[], includeLocated: boolean): OfficeScope {
  return items.flatMap(({job, locations}) => {
    if (job.workMode === "remote") return [];
    const locationIds = locations.filter(loc => loc.kind !== "remote-region" && (includeLocated || needsOfficeLookup(loc))).map(l => l.id);
    return locationIds.length ? [{jobId: job.id, locationIds}] : [];
  });
}
