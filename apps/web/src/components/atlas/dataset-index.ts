import type { AtlasDataset } from "@better-me/opportunities";

export interface DatasetEntityIndex {
  getJobs: () => ReadonlyMap<string, AtlasDataset["jobs"][number]>;
  getCompanies: () => ReadonlyMap<string, AtlasDataset["companies"][number]>;
  getLocations: () => ReadonlyMap<string, AtlasDataset["locations"][number]>;
  getCompensations: () => ReadonlyMap<string, AtlasDataset["compensations"][number]>;
  getListings: () => ReadonlyMap<string, AtlasDataset["listings"][number]>;
  getObservations: () => ReadonlyMap<string, AtlasDataset["observations"][number]>;
  getSnapshots: () => ReadonlyMap<string, AtlasDataset["snapshots"][number]>;
  getSources: () => ReadonlyMap<string, AtlasDataset["sources"][number]>;
}

type CachedEntry = {
  revision: number;
  lengths: readonly number[];
  index: DatasetEntityIndex;
};

const datasetIndexCache = new WeakMap<AtlasDataset, CachedEntry>();

function snapshotLengths(data: AtlasDataset): readonly number[] {
  return [
    data.jobs.length,
    data.companies.length,
    data.locations.length,
    data.compensations.length,
    data.listings.length,
    data.observations.length,
    data.snapshots.length,
    data.sources.length,
  ];
}

function sameLengths(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function buildMapById<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    map.set(row.id, row);
  }
  return map;
}

/**
 * Returns lazy, WeakMap-cached O(1) lookup maps for an AtlasDataset snapshot.
 * Checks revision + table lengths so in-place array mutations in tests also invalidate safely.
 */
export function getDatasetIndex(data: AtlasDataset): DatasetEntityIndex {
  const lengths = snapshotLengths(data);
  const cached = datasetIndexCache.get(data);
  if (cached && cached.revision === data.revision && sameLengths(cached.lengths, lengths)) {
    return cached.index;
  }

  let jobsMap: Map<string, AtlasDataset["jobs"][number]> | null = null;
  let companiesMap: Map<string, AtlasDataset["companies"][number]> | null = null;
  let locationsMap: Map<string, AtlasDataset["locations"][number]> | null = null;
  let compensationsMap: Map<string, AtlasDataset["compensations"][number]> | null = null;
  let listingsMap: Map<string, AtlasDataset["listings"][number]> | null = null;
  let observationsMap: Map<string, AtlasDataset["observations"][number]> | null = null;
  let snapshotsMap: Map<string, AtlasDataset["snapshots"][number]> | null = null;
  let sourcesMap: Map<string, AtlasDataset["sources"][number]> | null = null;

  const index: DatasetEntityIndex = {
    getJobs: () => (jobsMap ??= buildMapById(data.jobs)),
    getCompanies: () => (companiesMap ??= buildMapById(data.companies)),
    getLocations: () => (locationsMap ??= buildMapById(data.locations)),
    getCompensations: () => (compensationsMap ??= buildMapById(data.compensations)),
    getListings: () => (listingsMap ??= buildMapById(data.listings)),
    getObservations: () => (observationsMap ??= buildMapById(data.observations)),
    getSnapshots: () => (snapshotsMap ??= buildMapById(data.snapshots)),
    getSources: () => {
      if (!sourcesMap) {
        sourcesMap = new Map();
        for (let i = 0; i < data.sources.length; i++) {
          const source = data.sources[i]!;
          sourcesMap.set(source.sourceId, source);
        }
      }
      return sourcesMap;
    },
  };

  datasetIndexCache.set(data, { revision: data.revision, lengths, index });
  return index;
}
