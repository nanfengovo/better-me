import { DATASET_TABLES } from "./dataset-tables.js";
import type { AtlasDataset } from "./schema.js";

const frozenValidatedSnapshots = new WeakSet<AtlasDataset>();
const validatedAtlasSnapshots = new WeakSet<AtlasDataset>();
const frozenTableArrays = new WeakSet<readonly unknown[]>();
const frozenTableDigests = new WeakMap<readonly unknown[], Uint8Array>();

function freezeSnapshotGraph(value: object): void {
  if (Object.isFrozen(value)) return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const child = value[i] as unknown;
      if (child && typeof child === "object") freezeSnapshotGraph(child);
    }
  } else {
    const keys = Object.keys(value);
    const record = value as Record<string, unknown>;
    for (let i = 0; i < keys.length; i++) {
      const child = record[keys[i]!];
      if (child && typeof child === "object") freezeSnapshotGraph(child);
    }
  }
  Object.freeze(value);
}

export function markValidatedAtlasSnapshot(dataset: AtlasDataset): AtlasDataset {
  validatedAtlasSnapshots.add(dataset);
  return dataset;
}

export function isValidatedAtlasSnapshot(dataset: AtlasDataset): boolean {
  return validatedAtlasSnapshots.has(dataset);
}

/** For repository-owned snapshots assembled from freshly parsed rows or previously frozen graphs,
 * after the caller has validated the snapshot's shape and references. */
export function freezeValidatedAtlasSnapshot(dataset: AtlasDataset): AtlasDataset {
  validatedAtlasSnapshots.add(dataset);
  if (!frozenValidatedSnapshots.has(dataset)) {
    freezeSnapshotGraph(dataset);
    frozenValidatedSnapshots.add(dataset);
    for (const table of DATASET_TABLES) {
      frozenTableArrays.add(dataset[table]);
    }
  }
  return dataset;
}

export function isFrozenValidatedAtlasSnapshot(dataset: AtlasDataset): boolean {
  return frozenValidatedSnapshots.has(dataset);
}

export function isFrozenValidatedTableArray(table: readonly unknown[]): boolean {
  return frozenTableArrays.has(table);
}

export function getFrozenTableDigest(table: readonly unknown[]): Uint8Array | undefined {
  return frozenTableDigests.get(table);
}

export function setFrozenTableDigest(table: readonly unknown[], digest: Uint8Array): void {
  if (frozenTableArrays.has(table)) {
    frozenTableDigests.set(table, digest);
  }
}
