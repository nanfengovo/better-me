import type { AtlasDataset, JobLocation, MapBucket, SourceObservation } from "@better-me/opportunities";
import { haversineDistanceMeters, type NearbyCompanyHit, type NearbyOfficeJobs, type UserGeolocationFix } from "./prototypes/user-location";

export type NearbyIndexedBucket = {
  bucket: MapBucket;
  distanceMeters: number;
  /** True when present in local dataset across all roles, even if hidden by current active search filter. */
  outsideCurrentFilter?: boolean;
};

export type NearbyRadarTargetPoint = {
  longitude: number;
  latitude: number;
  source?: UserGeolocationFix["source"] | "viewport";
};

const officeMatchToleranceMeters = 40;

function normalizeIdentity(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[\s,，·]+/gu, "");
}

function officeWithinRadius(location: JobLocation, target: NearbyRadarTargetPoint, radiusMeters: number): number | undefined {
  if (location.kind !== "office" || !location.coordinates || location.verification === "conflicting"
    || !["street", "address", "manual"].includes(location.precision) || !location.evidence.length) return;
  const distance = haversineDistanceMeters(target, location.coordinates);
  return distance !== null && distance <= radiusMeters ? distance : undefined;
}

type OpenOffice = {
  id: string;
  match: NearbyOfficeJobs;
  address: string;
  distance: number;
  latitude: number;
  longitude: number;
  names: string[];
};

function findOpenOffices(dataset: AtlasDataset, target: NearbyRadarTargetPoint, radiusMeters: number): OpenOffice[] {
  const locations = new Map(dataset.locations.flatMap(location => {
    const distance = officeWithinRadius(location, target, radiusMeters);
    if (distance === undefined || location.precision === "street") return [];
    const address = location.officeResolution?.formattedAddress ?? location.streetAddress ?? location.raw;
    return [[location.id, { address, distance, coordinates: location.coordinates! }]] as const;
  }));
  if (!locations.size) return [];
  const availability = new Map<string, SourceObservation>();
  for (const observation of dataset.observations) {
    if (!observation.availabilityVerifiedAt || !observation.availabilityMethod || observation.availability === "unknown") continue;
    const previous = availability.get(observation.listingId);
    const order = previous ? Date.parse(observation.availabilityVerifiedAt) - Date.parse(previous.availabilityVerifiedAt!) : 1;
    if (order > 0 || (order === 0 && observation.availability === "closed")) availability.set(observation.listingId, observation);
  }
  const openListings = new Map(dataset.listings.filter(listing => availability.get(listing.id)?.availability === "open")
    .map(listing => [listing.id, listing]));
  const names = new Map(dataset.companies.map(company => [company.id, company.names]));
  const offices = new Map<string, Omit<OpenOffice, "match" | "id"> & { companyId: string; jobIds: Set<string>; locationIds: Set<string> }>();
  for (const job of dataset.jobs) {
    if (job.status !== "open" || job.workMode === "remote") continue;
    const employerNames = names.get(job.companyId);
    if (!employerNames?.length) continue;
    const currentOpenLocations = new Set(job.listingIds.flatMap(id => {
      const listing = openListings.get(id);
      return listing?.canonicalJobId === job.id ? listing.locationIds ?? [] : [];
    }));
    for (const id of job.locationIds) {
      if (!currentOpenLocations.has(id)) continue;
      const location = locations.get(id);
      if (!location) continue;
      const { address, coordinates, distance } = location;
      const { latitude, longitude } = coordinates;
      const key = JSON.stringify([job.companyId, normalizeIdentity(address), latitude, longitude]);
      const office = offices.get(key) ?? {
        companyId: job.companyId, jobIds: new Set<string>(), locationIds: new Set<string>(),
        names: employerNames, address, distance, latitude, longitude,
      };
      office.jobIds.add(job.id);
      office.locationIds.add(id);
      offices.set(key, office);
    }
  }
  return [...offices].map(([id, { companyId, jobIds, locationIds, ...office }]) => ({
    ...office, id, match: { companyId, jobIds: [...jobIds], locationIds: [...locationIds] },
  }));
}

/** A place pin can claim openings only with the legal name, office address and a nearby office coordinate. */
export function enrichNearbyCompaniesWithIndex(
  companies: readonly NearbyCompanyHit[],
  dataset: AtlasDataset | null | undefined,
  target?: NearbyRadarTargetPoint | null,
  radiusMeters = 2_500,
): NearbyCompanyHit[] {
  if (!target || target.source === "ip") return [];
  const offices = dataset ? findOpenOffices(dataset, target, radiusMeters) : [];
  const covered = new Set<OpenOffice>();
  const enriched = companies.flatMap((company): NearbyCompanyHit[] => {
    // Older hosts may return unprojected or revoked database rows alongside public POIs.
    if (company.sourceTag === "atlas-index") return [];
    const distance = haversineDistanceMeters(target, company);
    if (distance === null || distance > radiusMeters) return [];
    const { officeJobs: _previous, ...place } = company;
    if (!company.streetAddress || company.kind === "park") return [place];
    const address = normalizeIdentity(company.streetAddress);
    const name = normalizeIdentity(company.name);
    const matching = offices.filter(office => normalizeIdentity(office.address) === address
      && office.names.some(value => normalizeIdentity(value) === name)
      && (haversineDistanceMeters(company, office) ?? Infinity) <= officeMatchToleranceMeters);
    // Ambiguous company or address evidence cannot make a claim on a public POI.
    if (matching.length !== 1) return [place];
    covered.add(matching[0]!);
    return [{ ...place, officeJobs: matching[0]!.match }];
  });
  const indexed: NearbyCompanyHit[] = offices.filter(office => !covered.has(office))
    .sort((a, b) => a.distance - b.distance)
    .map(office => {
      const name = office.names[0]!;
      return {
        id: `indexed-office:${office.id}`,
        sourceTag: "atlas-index",
        name, shortName: name, searchKeyword: name, kind: "company",
        latitude: office.latitude, longitude: office.longitude, distanceMeters: Math.round(office.distance),
        streetAddress: office.address, ownershipLabel: "库内岗位办公点", ownershipColor: "#38BDF8", officeJobs: office.match,
      };
    });
  return [...enriched, ...indexed];
}

/** Use the current snapshot and the current radius when reopening a radar office. */
export function resolveNearbyOfficeScope(
  dataset: AtlasDataset | null,
  target: NearbyRadarTargetPoint | null,
  radiusMeters: number,
  locationId: string,
): { jobIds: string[]; locationIds: string[] } | undefined {
  if (!dataset || !target || target.source === "ip") return;
  const location = dataset.locations.find(entry => entry.id === locationId);
  if (!location || officeWithinRadius(location, target, radiusMeters) === undefined) return;
  return {
    locationIds: [locationId],
    jobIds: dataset.jobs.filter(job => job.status !== "closed" && job.workMode !== "remote" && job.locationIds.includes(locationId)).map(job => job.id),
  };
}

/**
 * Returns geocoded job office buckets from the user's local index sorted by proximity
 * within `maxRadiusMeters` of a radar center, decoupling surrounding all-role coverage
 * from narrow role keyword filters when `dataset` is provided.
 */
export function findNearbyIndexedOfficeBuckets(
  filteredBuckets: readonly MapBucket[],
  target: NearbyRadarTargetPoint | null | undefined,
  maxRadiusMeters = 8_000,
  dataset?: AtlasDataset | null,
): NearbyIndexedBucket[] {
  if (!target || target.source === "ip") return [];
  const matches: NearbyIndexedBucket[] = [];
  const seenLocationIds = new Set<string>();

  const activeJobIdsByLocation = new Map<string, { jobIds: string[]; companyNames: Set<string> }>();
  const currentOffices = new Map<string, JobLocation>();
  if (dataset) {
    for (const location of dataset.locations) {
      if (officeWithinRadius(location, target, maxRadiusMeters) !== undefined) currentOffices.set(location.id, location);
    }
    if (!currentOffices.size) return [];
    const companyNameById = new Map<string, string>();
    for (const company of dataset.companies ?? []) {
      const primary = company.names?.[0]?.trim();
      if (primary) companyNameById.set(company.id, primary);
    }
    for (const job of dataset.jobs) {
      if (job.status === "closed" || job.workMode === "remote") continue;
      const companyName = companyNameById.get(job.companyId);
      for (const locId of job.locationIds ?? []) {
        if (!currentOffices.has(locId)) continue;
        let entry = activeJobIdsByLocation.get(locId);
        if (!entry) {
          entry = { jobIds: [], companyNames: new Set() };
          activeJobIdsByLocation.set(locId, entry);
        }
        entry.jobIds.push(job.id);
        if (companyName) entry.companyNames.add(companyName);
      }
    }
  }

  for (const bucket of filteredBuckets) {
    if (bucket.positionBasis === "city-reference" || bucket.precision === "city" || bucket.displayGrade === "city" || bucket.jobCount <= 0) continue;
    const distanceMeters = haversineDistanceMeters(target, bucket);
    if (distanceMeters === null || distanceMeters > maxRadiusMeters) continue;
    if (dataset) {
      // A map query can outlive a projection revision. Rebuild stale or mixed buckets below.
      const eligible = new Set<string>();
      const current = bucket.locationIds.every(id => {
        const office = currentOffices.get(id);
        const linked = activeJobIdsByLocation.get(id);
        if (!office?.coordinates || !linked || (haversineDistanceMeters(office.coordinates, bucket) ?? Infinity) > officeMatchToleranceMeters) return false;
        for (const jobId of linked.jobIds) eligible.add(jobId);
        return true;
      });
      if (!current || !bucket.jobIds.length || !bucket.jobIds.every(id => eligible.has(id))) continue;
    }
    for (const locId of bucket.locationIds) seenLocationIds.add(locId);
    matches.push({ bucket, distanceMeters });
  }

  if (dataset) {
    for (const loc of currentOffices.values()) {
      if (seenLocationIds.has(loc.id)) continue;
      const dist = officeWithinRadius(loc, target, maxRadiusMeters);
      if (dist === undefined || !loc.coordinates) continue;
      const linked = activeJobIdsByLocation.get(loc.id);
      if (!linked || linked.jobIds.length === 0) continue;
      const companyTitle = [...linked.companyNames][0];
      const addrLabel = loc.officeResolution?.formattedAddress || loc.streetAddress || loc.raw;
      const label = companyTitle && addrLabel && !addrLabel.includes(companyTitle)
        ? `${companyTitle} · ${addrLabel}`
        : addrLabel || companyTitle || "附近已采办公点";
      matches.push({
        bucket: {
          id: `allrole:${loc.id}`,
          label,
          latitude: loc.coordinates.latitude,
          longitude: loc.coordinates.longitude,
          jobIds: linked.jobIds,
          locationIds: [loc.id],
          jobCount: linked.jobIds.length,
          pinCount: linked.jobIds.length,
          displayGrade: loc.officeResolution ? "building" : loc.precision === "address" ? "address" : "street",
          categories: [{ ruleId: "nearby-allrole", label: "全部职能", color: "#38BDF8", jobCount: linked.jobIds.length }],
        },
        distanceMeters: dist,
        outsideCurrentFilter: true,
      });
    }
  }

  matches.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return matches.slice(0, 12);
}
