import { hash } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { StatementSync } from "node:sqlite";
import {
  AtlasDatasetObjectSchema, DATASET_ENTITY_LIMITS, DATASET_TABLES, freezeValidatedAtlasSnapshot,
  DATASET_SYNC_PROTOCOL, DatasetUpsertsSchema, MAX_DELTA_ENTITIES, MAX_DELTA_BYTES, SYNC_REVISION_WINDOW,
  applyDatasetDelta, emptyDatasetUpserts, emptyDatasetDeletes, type DatasetCursor,
  markValidatedAtlasSnapshot, validateAtlasDatasetReferences, type AtlasDataset, type DatasetTable,
} from "@better-me/opportunities";
import { checked, compareIds, emptyDataset, RepositoryError, sourceIdOrId, verifyContentHashes } from "./repository-types.js";
import { recordSqliteQuery } from "./telemetry.js";

// One bounded generation per read-only SQLite connection. Neither an ID nor
// a revision proves a row is unchanged (e.g. a restored database).
const MAX_DOCUMENT_ROWS = 250_000;
type CachedTable = { hashes: string[]; lengths: number[]; rows: unknown[] };
type RowCache = Map<DatasetTable, CachedTable>;

/** Must run inside the same WAL transaction as the caller's revision read.
 * Reuse only identical, deeply frozen storage rows. Owner projections never
 * enter this cache. Recheck all cross-table links and content hashes together. */
export function createSnapshotReader(prepare: (sql: string) => StatementSync, readOnly: boolean) {
  let previous: RowCache | undefined;
  function documents(table: DatasetTable, source: DatasetTable | "base_jobs" | "base_locations" = table) {
    const sql = `SELECT id,document FROM ${source} AS snapshot_rows`;
    const statement = prepare(sql);
    statement.setReturnArrays(true);
    const entries: Array<[string, string]> = [];
    const start = performance.now();
    // Sequential reads avoid random lookups through SQLite's ID index.
    for (const entry of statement.iterate() as unknown as Iterable<[string, string]>) {
      if (entries.length >= DATASET_ENTITY_LIMITS[table]) throw new RepositoryError("invalid-data");
      entries.push(entry);
    }
    recordSqliteQuery(sql, performance.now() - start);
    entries.sort((a, b) => compareIds(a[0], b[0]));
    return entries;
  }

  // Fetch the original rows independently of the current user's projection.
  // The materialized table is only a cache hit if both key and bytes match.
  function baseRows<T extends "jobs" | "locations">(table: T): AtlasDataset[T] {
    const entries = documents(table, table === "jobs" ? "base_jobs" : "base_locations");
    return parseTable(table, entries, previous?.get(table), 0).rows as AtlasDataset[T];
  }

  function snapshot(revision: number): AtlasDataset {
    const dataset = emptyDataset(checked(AtlasDatasetObjectSchema.shape.revision, revision));
    const next: RowCache | undefined = readOnly ? new Map() : undefined;
    const hadSnapshotsAndObservations = Boolean(previous?.has("snapshots") && previous?.has("observations"));
    let changedSnapshots: unknown[] = [];
    let changedObservations: unknown[] = [];
    let retained = 0;
    for (const table of DATASET_TABLES) {
      const entries = documents(table);

      // Validate one table at a time to avoid holding a second full graph
      // while the schema constructs its normalized output.
      const known = previous?.get(table);
      const retainLimit = next && retained <= MAX_DOCUMENT_ROWS ? Math.min(entries.length, MAX_DOCUMENT_ROWS - retained) : 0;
      const parsed = parseTable(table, entries, known, next ? retainLimit : -1);
      (dataset[table] as unknown[]) = parsed.rows;
      if (table === "snapshots") changedSnapshots = parsed.changedRows;
      else if (table === "observations") changedObservations = parsed.changedRows;
      if (next && (retained < MAX_DOCUMENT_ROWS || entries.length === 0)) {
        retained += retainLimit;
        next.set(table, { hashes: parsed.hashes, lengths: parsed.lengths, rows: parsed.rows });
      }
    }

    if (validateAtlasDatasetReferences(dataset).length) throw new RepositoryError("invalid-data");
    if (hadSnapshotsAndObservations) {
      if (changedSnapshots.length > 0) {
        const changedSnapshotIds = new Set((changedSnapshots as AtlasDataset["snapshots"]).map(s => s.id));
        const changedObservationSet = new Set(changedObservations as AtlasDataset["observations"]);
        const observationsToVerify = dataset.observations.filter(
          obs => changedObservationSet.has(obs) || (obs.snapshotId !== undefined && changedSnapshotIds.has(obs.snapshotId)),
        );
        verifyContentHashes({ ...dataset, observations: observationsToVerify }, "invalid-data", changedSnapshots as AtlasDataset["snapshots"]);
      } else if (changedObservations.length > 0) {
        verifyContentHashes({ ...dataset, observations: changedObservations as AtlasDataset["observations"] }, "invalid-data", []);
      }
    } else {
      verifyContentHashes(dataset);
    }
    if (!readOnly) return markValidatedAtlasSnapshot(dataset);
    freezeValidatedAtlasSnapshot(dataset);
    previous = next;
    return dataset;
  }
  /** Only for a validated frozen base in the current epoch. Re-read base job
   * versions, since canonical updatedAt and revision can differ on import. */
  function advanceBase(previousBase: AtlasDataset, to: DatasetCursor): AtlasDataset | undefined {
    const floor = Number(prepare("SELECT value FROM metadata WHERE key='sync_floor'").get()?.value);
    const revision = previousBase.revision;
    if (!readOnly || !Number.isSafeInteger(floor) || revision < Math.max(floor, to.revision - SYNC_REVISION_WINDOW)) return;
    const changes = prepare("SELECT table_name,entity_id,deleted FROM dataset_changes WHERE revision>? ORDER BY revision LIMIT ?")
      .all(revision, MAX_DELTA_ENTITIES + 1) as { table_name: DatasetTable; entity_id: string; deleted: number }[];
    if (changes.length > MAX_DELTA_ENTITIES) return;
    const rows = emptyDatasetUpserts();
    let bytes = 0;
    for (const { table_name: table, entity_id: id, deleted } of changes) {
      if (deleted || !DATASET_TABLES.includes(table)) return;
      const source = table === "jobs" ? "base_jobs" : table === "locations" ? "base_locations" : table;
      const document = prepare(`SELECT document FROM ${source} WHERE id=?`).get(id)?.document;
      if (typeof document !== "string" || (bytes += Buffer.byteLength(document)) > MAX_DELTA_BYTES) return;
      const row = JSON.parse(document);
      if (sourceIdOrId(table, row) !== id) throw new RepositoryError("invalid-data");
      (rows[table] as unknown[]).push(row);
    }
    const upserts = checked(DatasetUpsertsSchema, rows);
    const from = { ...to, revision };
    const next = applyDatasetDelta(previousBase, from, {
      protocol: DATASET_SYNC_PROTOCOL, kind: "delta", schemaVersion: 1, from, to, upserts, deletes: emptyDatasetDeletes(),
    }, false);
    if (DATASET_TABLES.some(table => next[table].length > DATASET_ENTITY_LIMITS[table]) ||
        validateAtlasDatasetReferences(next).length) throw new RepositoryError("invalid-data");
    // Immutable evidence can reference a snapshot from an earlier generation.
    // Check every changed observation against the full snapshot index while
    // hashing only freshly parsed texts.
    verifyContentHashes({ ...next, observations: upserts.observations }, "invalid-data", upserts.snapshots);
    return next;
  }
  /** Advance a validated frozen public read snapshot across bounded delta revisions. */
  function advanceRead(previousRead: AtlasDataset, to: DatasetCursor): AtlasDataset | undefined {
    const floor = Number(prepare("SELECT value FROM metadata WHERE key='sync_floor'").get()?.value);
    const revision = previousRead.revision;
    if (!readOnly || !Number.isSafeInteger(floor) || revision < Math.max(floor, to.revision - SYNC_REVISION_WINDOW)) return;
    const changes = prepare("SELECT table_name,entity_id,deleted FROM dataset_changes WHERE revision>? ORDER BY revision LIMIT ?")
      .all(revision, MAX_DELTA_ENTITIES + 1) as { table_name: DatasetTable; entity_id: string; deleted: number }[];
    if (changes.length > MAX_DELTA_ENTITIES) return;
    const rows = emptyDatasetUpserts();
    let bytes = 0;
    for (const { table_name: table, entity_id: id, deleted } of changes) {
      if (deleted || !DATASET_TABLES.includes(table)) return;
      const document = prepare(`SELECT document FROM ${table} WHERE id=?`).get(id)?.document;
      if (typeof document !== "string" || (bytes += Buffer.byteLength(document)) > MAX_DELTA_BYTES) return;
      const row = JSON.parse(document);
      if (sourceIdOrId(table, row) !== id) throw new RepositoryError("invalid-data");
      (rows[table] as unknown[]).push(row);
    }
    const upserts = checked(DatasetUpsertsSchema, rows);
    const from = { ...to, revision };
    const next = applyDatasetDelta(previousRead, from, {
      protocol: DATASET_SYNC_PROTOCOL, kind: "delta", schemaVersion: 1, from, to, upserts, deletes: emptyDatasetDeletes(),
    }, false);
    if (DATASET_TABLES.some(table => next[table].length > DATASET_ENTITY_LIMITS[table]) ||
        validateAtlasDatasetReferences(next).length) throw new RepositoryError("invalid-data");
    verifyContentHashes({ ...next, observations: upserts.observations }, "invalid-data", upserts.snapshots);
    return freezeValidatedAtlasSnapshot(next);
  }
  return { snapshot, baseRows, advanceBase, advanceRead };
}

function parseTable(table: DatasetTable, entries: [string, string][], previous?: CachedTable, retainLimit = -1): {
  rows: unknown[];
  changedRows: unknown[];
  hashes: string[];
  lengths: number[];
} {
  const schema = AtlasDatasetObjectSchema.shape[table];
  const computeHashes = retainLimit >= 0;
  const count = computeHashes ? Math.min(entries.length, retainLimit) : 0;
  if (!previous) {
    const rows = checked<unknown[]>(schema, entries.map(entry => JSON.parse(entry[1])));
    const hashes = computeHashes ? new Array<string>(count) : [];
    const lengths = computeHashes ? new Array<number>(count) : [];
    for (let i = 0; i < rows.length; i++) {
      if (sourceIdOrId(table, rows[i]) !== entries[i]![0]) throw new RepositoryError("invalid-data");
      if (i < count) {
        const document = entries[i]![1];
        hashes[i] = hash("sha256", document, "base64");
        lengths[i] = document.length;
      }
    }
    return { rows, changedRows: rows, hashes, lengths };
  }

  // Both generations are ID-ordered. A merge walk needs no per-entity
  // lookup map and survives insertions and deletions anywhere in the table.
  const rows: unknown[] = new Array(entries.length);
  const changed: unknown[] = [], positions: number[] = [];
  const hashes = computeHashes ? new Array<string>(count) : [];
  const lengths = computeHashes ? new Array<number>(count) : [];
  let prior = 0;
  for (let i = 0; i < entries.length; i++) {
    const [id, document] = entries[i]!;
    while (prior < previous.hashes.length && sourceIdOrId(table, previous.rows[prior]) < id) prior++;
    let matched = false;
    let digest: string | undefined;
    if (prior < previous.hashes.length && previous.lengths[prior] === document.length && sourceIdOrId(table, previous.rows[prior]) === id) {
      digest = hash("sha256", document, "base64");
      if (previous.hashes[prior] === digest) {
        rows[i] = previous.rows[prior++];
        matched = true;
      }
    }
    if (!matched) {
      positions.push(i);
      changed.push(JSON.parse(document));
    }
    if (i < count) {
      hashes[i] = digest ?? hash("sha256", document, "base64");
      lengths[i] = document.length;
    }
  }
  let changedRows: unknown[] = [];
  if (changed.length) {
    const parsed = checked<unknown[]>(schema, changed);
    for (let i = 0; i < parsed.length; i++) {
      const position = positions[i]!;
      if (sourceIdOrId(table, parsed[i]) !== entries[position]![0]) throw new RepositoryError("invalid-data");
      rows[position] = parsed[i];
    }
    changedRows = parsed;
  }
  return { rows, changedRows, hashes, lengths };
}
