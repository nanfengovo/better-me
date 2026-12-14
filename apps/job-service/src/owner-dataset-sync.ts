import { hash, randomBytes } from "node:crypto";
import { isFrozenValidatedAtlasSnapshot, type AtlasDataset } from "@better-me/opportunities";
import {
  DATASET_SYNC_PROTOCOL, DATASET_TABLES, MAX_DELTA_BYTES, MAX_DELTA_ENTITIES,
  datasetEntityId, emptyDatasetDeletes, emptyDatasetUpserts,
  type DatasetCursor, type DatasetDelta, type DatasetSyncRequest, type DatasetSyncResponse, type DatasetTable,
} from "./dataset-sync-contract.js";

// Per reader. Retain at most the latest two versions per owner, including a
// retry base. Keep row IDs and digests, never prior job descriptions or JDs.
const MAX_OWNERS = 8;
const MAX_TOTAL_CHARS = 48 * 1024 * 1024;
const MAX_INDEX_CHARS = MAX_TOTAL_CHARS / 2;

// Dense parallel arrays avoid one retained Map entry per row. Count both
// references against the budget as well as the ASCII ID and SHA-256 digest.
type TableIndex = { ids: string[]; hashes: string[]; chars: number };
type Index = { tables: Map<DatasetTable, TableIndex>; chars: number };

function ordered(dataset: AtlasDataset, table: DatasetTable): readonly object[] {
  const rows: readonly object[] = dataset[table];
  for (let i = 1; i < rows.length; i++) {
    if (datasetEntityId(table, rows[i - 1]) > datasetEntityId(table, rows[i])) {
      return [...rows].sort((a, b) => datasetEntityId(table, a) < datasetEntityId(table, b) ? -1 : 1);
    }
  }
  return rows;
}
type Version = { revision: number; index?: Index; source?: WeakRef<AtlasDataset> };
type History = { storeEpoch: string; epoch: string; recent: Version[] };
type ResetReason = Extract<DatasetSyncResponse, { kind: "snapshot" }>["reason"];
export type OwnerProjection = { ownerId: string; snapshot: () => AtlasDataset };

function sameIndex(a: Index, b: Index) {
  for (const table of DATASET_TABLES) {
    const old = a.tables.get(table)!, current = b.tables.get(table)!;
    if (old === current) continue;
    if (old.chars !== current.chars || old.ids.length !== current.ids.length) return false;
    for (let i = 0; i < old.ids.length; ++i) {
      if (old.ids[i] !== current.ids[i] || old.hashes[i] !== current.hashes[i]) return false;
    }
  }
  return true;
}

function diff(from: DatasetCursor, to: DatasetCursor, previous: Index, current: Index, dataset: AtlasDataset): DatasetDelta | undefined {
  const delta: DatasetDelta = { protocol: DATASET_SYNC_PROTOCOL, kind: "delta", schemaVersion: 1, from, to,
    upserts: emptyDatasetUpserts(), deletes: emptyDatasetDeletes() };
  let count = 0, bytes = Buffer.byteLength(JSON.stringify(delta));
  function append(target: unknown[], value: unknown) {
    if (++count > MAX_DELTA_ENTITIES) return false;
    bytes += Buffer.byteLength(JSON.stringify(value)) + (target.length ? 1 : 0);
    if (bytes > MAX_DELTA_BYTES) return false;
    target.push(value);
    return true;
  }
  for (const table of DATASET_TABLES) {
    const before = previous.tables.get(table)!, after = current.tables.get(table)!;
    if (before === after) continue;
    let prior = 0;
    const rows = ordered(dataset, table);
    for (let i = 0; i < after.ids.length; i++) {
      const id = after.ids[i]!;
      while (prior < before.ids.length && before.ids[prior]! < id) {
        if (!append(delta.deletes[table], before.ids[prior++])) return undefined;
      }
      const old = before.ids[prior] === id ? before.hashes[prior++] : undefined;
      if (old !== after.hashes[i] && !append(delta.upserts[table], rows[i])) return undefined;
    }
    while (prior < before.ids.length) if (!append(delta.deletes[table], before.ids[prior++])) return undefined;
  }
  return delta;
}

/** SQL change markers represent only the default projection. Compare exactly
 * what this owner saw, including canonical listing rewrites and revocations.
 * All captures occur inside the same repository read transaction as the cursor. */
export function createOwnerDatasetSync() {
  const owners = new Map<string, History>();
  const digests = new WeakMap<object, string>();
  function history(ownerId: string, storeEpoch: string) {
    const previous = owners.get(ownerId);
    // A lost reader or evicted history must never accept an old cursor for
    // a different projection, even if it has the same numeric revision.
    const state: History = previous?.storeEpoch === storeEpoch ? previous
      : { storeEpoch, epoch: randomBytes(16).toString("hex"), recent: [] };
    owners.delete(ownerId);
    owners.set(ownerId, state);
    if (owners.size > MAX_OWNERS) owners.delete(owners.keys().next().value!);
    return state;
  }
  function trim() {
    const refCounts = new Map<TableIndex, number>();
    let chars = 0;
    for (const state of owners.values()) {
      for (const version of state.recent) {
        if (!version.index) continue;
        for (const tableIndex of version.index.tables.values()) {
          const prev = refCounts.get(tableIndex) ?? 0;
          if (prev === 0) chars += tableIndex.chars;
          refCounts.set(tableIndex, prev + 1);
        }
      }
    }
    for (const [id, state] of owners) {
      if (chars <= MAX_TOTAL_CHARS) break;
      owners.delete(id);
      for (const version of state.recent) {
        if (!version.index) continue;
        for (const tableIndex of version.index.tables.values()) {
          const next = (refCounts.get(tableIndex) ?? 0) - 1;
          if (next <= 0) {
            refCounts.delete(tableIndex);
            chars -= tableIndex.chars;
          } else {
            refCounts.set(tableIndex, next);
          }
        }
      }
    }
  }
  const tableIndexes = new WeakMap<object, TableIndex>();
  const sharedTableIndexes = new WeakSet<TableIndex>();
  function indexRows(dataset: AtlasDataset, frozen: boolean): Index | undefined {
    const tables: Index["tables"] = new Map();
    let chars = 0;
    for (const table of DATASET_TABLES) {
      let fingerprints = frozen ? tableIndexes.get(dataset[table]) : undefined;
      if (fingerprints) {
        sharedTableIndexes.add(fingerprints);
      } else {
        fingerprints = { ids: [], hashes: [], chars: 0 };
        for (const row of ordered(dataset, table)) {
          const id = datasetEntityId(table, row);
          let digest = frozen ? digests.get(row) : undefined;
          if (digest === undefined) {
            digest = hash("sha256", JSON.stringify(row), "base64");
            if (frozen) digests.set(row, digest);
          }
          fingerprints.chars += id.length + digest.length + 16;
          if (chars + fingerprints.chars > MAX_INDEX_CHARS) return undefined;
          fingerprints.ids.push(id);
          fingerprints.hashes.push(digest);
        }
        if (frozen) tableIndexes.set(dataset[table], fingerprints);
      }
      if (!sharedTableIndexes.has(fingerprints)) {
        chars += fingerprints.chars;
        if (chars > MAX_INDEX_CHARS) return undefined;
      }
      tables.set(table, fingerprints);
    }
    return { tables, chars };
  }
  function capture(state: History, revision: number, dataset: AtlasDataset) {
    if (dataset.revision !== revision) throw new Error("owner-sync-version-mismatch");
    const previous = state.recent[0];
    if (previous?.source?.deref() === dataset) return previous;
    const frozen = isFrozenValidatedAtlasSnapshot(dataset);
    const version: Version = { revision, index: indexRows(dataset, frozen), source: frozen ? new WeakRef(dataset) : undefined };
    if (previous && revision <= previous.revision) {
      // Rechecking a same-revision WAL change must never replace a cursor's
      // contents in place. A non-entity write can safely reuse the epoch.
      if (revision === previous.revision && previous.index && version.index && sameIndex(previous.index, version.index)) {
        state.recent[0] = version;
        return version;
      }
      state.epoch = randomBytes(16).toString("hex");
      state.recent = [];
    }
    state.recent.unshift(version);
    state.recent.length = Math.min(state.recent.length, 2);
    trim();
    return version;
  }
  return {
    baseline(raw: DatasetCursor, projection: OwnerProjection) {
      const state = history(projection.ownerId, raw.epoch);
      const dataset = projection.snapshot();
      capture(state, raw.revision, dataset);
      return { cursor: { epoch: state.epoch, revision: raw.revision }, dataset };
    },
    read(input: DatasetSyncRequest, paged: boolean, projection: OwnerProjection, raw: DatasetCursor, floor: number): DatasetSyncResponse {
      const state = history(projection.ownerId, raw.epoch);
      const cursor = () => ({ epoch: state.epoch, revision: raw.revision });
      let dataset: AtlasDataset | undefined;
      function reset(reason: ResetReason): DatasetSyncResponse {
        if (paged) return { protocol: DATASET_SYNC_PROTOCOL, kind: "baseline-required", reason, cursor: cursor() };
        if (!dataset) {
          dataset = projection.snapshot();
          capture(state, raw.revision, dataset);
        }
        return { protocol: DATASET_SYNC_PROTOCOL, kind: "snapshot", reason, cursor: cursor(), dataset };
      }
      const from = input.cursor;
      if (!from) return reset("initial");
      if (from.epoch !== state.epoch) return reset("store-changed");
      if (from.revision > raw.revision) return reset("cursor-ahead");
      if (from.revision < floor) return reset("cursor-expired");
      const previous = state.recent.find(entry => entry.revision === from.revision);
      if (!previous) return reset("cursor-expired");
      dataset = projection.snapshot();
      const current = capture(state, raw.revision, dataset);
      if (from.epoch !== state.epoch) return reset("store-changed");
      if (from.revision === raw.revision) return { protocol: DATASET_SYNC_PROTOCOL, kind: "unchanged", cursor: cursor() };
      if (!previous.index || !current.index) return reset("delta-too-large");
      return diff(from, cursor(), previous.index, current.index, dataset) ?? reset("delta-too-large");
    },
  };
}
