import { hasOfficePoint, type AtlasDataset, type JobQueryResult, type MapBucket } from "@better-me/opportunities";
import { getDatasetIndex } from "./dataset-index";
import { isMappableOfficeBucket } from "./prototypes/map-performance";

export const mapScopeLabels = { located: "有办公点", cityOnly: "仅城市", unmapped: "未上图" } as const;
export type MapScope = keyof typeof mapScopeLabels;

/** Project the full location-level query, not just its visible page. Keep source
 * records intact: a supplied city centroid is as approximate as an offline one. */
export function buildAtlasMapCoverage(data: AtlasDataset | null, result: JobQueryResult | null) {
  const index = data && result ? getDatasetIndex(data) : undefined;
  const jobs = index?.getJobs();
  const locations = index?.getLocations();
  const locatedBuckets: MapBucket[] = [];
  const cityReferences: MapBucket[] = [];
  const mappableJobIds = new Set<string>();
  const cityReferenceJobIds = new Set<string>();
  const locationIds = new Set<string>();
  const coordinates = new Set<string>();
  const suppliedCities = new Map<string, { sample: MapBucket; jobs: Set<string>; locations: Set<string>; pins: number }>();
  let geometryUnchanged = true;
  for (const entry of result?.mapBuckets ?? []) {
    if (!Number.isFinite(entry.latitude) || !Number.isFinite(entry.longitude)) continue;
    if (entry.positionBasis === "city-reference") {
      cityReferences.push(entry);
      for (const id of entry.jobIds) cityReferenceJobIds.add(id);
      continue;
    }
    // mapLevel=location gives one source location per bucket. A coarser
    // regional aggregate is insufficient evidence of any single workplace.
    const loc = entry.locationIds.length === 1 ? locations?.get(entry.locationIds[0]!) : undefined;
    const office = isMappableOfficeBucket(entry);
    if (!loc || loc.verification === "conflicting" || loc.kind === "remote-region" || (office ? !hasOfficePoint(loc) : loc.precision !== "city")) {
      if (office) geometryUnchanged = false;
      continue;
    }
    const ids = entry.jobIds.filter(id => {
      const job = jobs?.get(id);
      return job && job.workMode !== "remote";
    });
    if (office) {
      if (ids.length !== entry.jobIds.length) geometryUnchanged = false;
      if (!ids.length) continue;
      if (ids.length === entry.jobIds.length) locatedBuckets.push(entry);
      else {
        // A location can be shared by remote and on-site roles. Recount the
        // color segments from the same filtered IDs instead of leaking remote roles.
        const categories = entry.categories.length === 1
          ? [{ ...entry.categories[0]!, jobCount: ids.length }] : [];
        locatedBuckets.push({ ...entry, jobIds: ids, jobCount: ids.length, pinCount: ids.length, categories });
      }
      coordinates.add(`${entry.longitude},${entry.latitude}`);
      locationIds.add(loc.id);
      for (const id of ids) mappableJobIds.add(id);
    } else if (ids.length) {
      const label = loc.city?.trim() || entry.label;
      const key = JSON.stringify(["source-city", loc.countryCode, loc.regionId ?? loc.region, label, entry.longitude, entry.latitude]);
      let group = suppliedCities.get(key);
      if (!group) {
        group = { sample: { ...entry, id: key, label }, jobs: new Set(), locations: new Set(), pins: 0 };
        suppliedCities.set(key, group);
      }
      group.locations.add(loc.id);
      group.pins += ids.length;
      for (const id of ids) {
        cityReferenceJobIds.add(id);
        group.jobs.add(id);
      }
    }
  }
  for (const group of suppliedCities.values()) {
    cityReferences.push({ ...group.sample, displayGrade: "city", positionBasis: "city-reference", precision: "city", estimated: true,
      jobIds: [...group.jobs].sort(), locationIds: [...group.locations].sort(), jobCount: group.jobs.size, pinCount: group.pins, categories: [] });
  }
  const cityOnlyJobIds = new Set([...cityReferenceJobIds].filter(id => !mappableJobIds.has(id)));
  const noPreciseLocationJobCount = Math.max(0, (result?.totalJobs ?? 0) - mappableJobIds.size);
  return {
    locatedBuckets, cityReferences, geometryUnchanged, mappableJobIds, cityOnlyJobIds, noPreciseLocationJobCount,
    mappableJobCount: mappableJobIds.size, mappableCoordinateCount: coordinates.size, mappableLocationCount: locationIds.size,
    cityReferenceJobCount: cityReferenceJobIds.size, unmappedJobCount: Math.max(0, noPreciseLocationJobCount - cityOnlyJobIds.size),
  };
}
