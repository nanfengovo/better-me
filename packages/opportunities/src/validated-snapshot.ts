import type { AtlasDataset } from "./schema.js";

const validatedSnapshots = new WeakSet<AtlasDataset>();

function freezeSnapshotGraph(value: object): void {
  if (Object.isFrozen(value)) return;
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    if (child && typeof child === "object") freezeSnapshotGraph(child);
  }
  Object.freeze(value);
}

/** For repository-owned snapshots assembled from freshly parsed rows or previously frozen graphs,
 * after the caller has validated the snapshot's shape and references. */
export function freezeValidatedAtlasSnapshot(dataset: AtlasDataset): AtlasDataset {
  if (!validatedSnapshots.has(dataset)) {
    freezeSnapshotGraph(dataset);
    validatedSnapshots.add(dataset);
  }
  return dataset;
}

export function isFrozenValidatedAtlasSnapshot(dataset: AtlasDataset): boolean {
  return validatedSnapshots.has(dataset);
}
