import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { AtlasDataset } from "@better-me/opportunities";
import { DEFAULT_OWNER_ID, resolveOwnerId } from "./repository-schema.js";
import { BASELINE_PROTOCOL, BASELINE_MAX_BYTES, BASELINE_MAX_ENTITIES, BASELINE_MAX_ROW_BYTES,
  type BaselinePage, type BaselineRequest, type BaselineResponse } from "./dataset-baseline-contract.js";
import { DATASET_TABLES, datasetEntityId, emptyDatasetUpserts, type DatasetCursor, type DatasetTable } from "./dataset-sync-contract.js";
import { createPublicSyncProjection } from "./public-sync-projection.js";
import { datasetReferences } from "./dataset-references.js";

type PageSource = {
  cursor: DatasetCursor;
  totalJobs: number;
  scan(table: DatasetTable, after: string, limit: number): string[];
  get(table: DatasetTable, id: string): unknown;
  close(): void;
};
type Session = {
  source?: PageSource; cursor: DatasetCursor;
  totalJobs: number; loadedJobs: number; owner: string; created: number; touched: number; sequence: number;
  seen: Map<DatasetTable, Set<string>>; queued: Set<string>; queue: Array<[DatasetTable, string]>; head: number;
  jobAfter: string; jobsDone: boolean; tableIndex: number; tableAfter: string;
  last?: BaselinePage;
};
const expired = (): BaselineResponse => ({ protocol: BASELINE_PROTOCOL, kind: "expired" });

// A non-local overlay can merge or split jobs and rewrite listing references.
// Pin the same validated projection as jobs.export-public, and retain only
// per-table keys and row references for the lifetime of this page session.
function projectedSource({ cursor, dataset }: { cursor: DatasetCursor; dataset: AtlasDataset }): PageSource {
  if (cursor.revision !== dataset.revision) throw new Error("baseline-version-mismatch");
  const tables = new Map(DATASET_TABLES.map(table => {
    const rows = new Map<string, unknown>();
    for (const row of dataset[table]) rows.set(datasetEntityId(table, row), row);
    return [table, { rows, ids: [...rows.keys()].sort() }] as const;
  }));
  return {
    cursor, totalJobs: dataset.jobs.length,
    scan(table, after, limit) {
      const { ids } = tables.get(table)!;
      let low = 0, high = ids.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (ids[mid]! <= after) low = mid + 1;
        else high = mid;
      }
      return ids.slice(low, low + limit);
    },
    get(table, id) {
      const row = tables.get(table)!.rows.get(id);
      if (!row) throw new Error("baseline-reference-missing");
      return structuredClone(row);
    },
    close() { tables.clear(); },
  };
}

/** Bounded keyset traversal of a pinned WAL view or an owner-specific projection.
 * Pages may end mid-graph; only checkpoints are safe to query. Shared evidence cycles
 * are drained before publishing. Every public row (including unreferenced history) is sent once.
 */
export function createDatasetBaselineStore(path: string, options: {
  now?: () => number; idleMs?: number; lifetimeMs?: number; maxSessions?: number;
  readProjection?: (ownerId: string) => { cursor: DatasetCursor; dataset: AtlasDataset };
} = {}) {
  const sessions = new Map<string, Session>();
  const now = options.now ?? Date.now, idleMs = options.idleMs ?? 30_000, lifetimeMs = options.lifetimeMs ?? 120_000;
  function release(session: Session) { session.source?.close(); session.source = undefined; }
  function remove(id: string) { const value = sessions.get(id); if (value) release(value); sessions.delete(id); }
  function prune() { for (const [id, value] of sessions) if (now() - value.touched >= idleMs || now() - value.created >= lifetimeMs) remove(id); }
  const timer = setInterval(prune, Math.min(idleMs, 5000)); timer.unref();
  const queueKey = (table: DatasetTable, id: string) => `${table}:${id}`;
  function enqueue(session: Session, table: DatasetTable, id: string) {
    if (session.seen.get(table)!.has(id) || session.queued.has(queueKey(table, id))) return;
    session.queued.add(queueKey(table, id)); session.queue.push([table, id]);
  }
  function openSource(owner: string): PageSource {
    const ownerId = resolveOwnerId(owner);
    if (ownerId !== DEFAULT_OWNER_ID) {
      if (!options.readProjection) throw new Error("baseline-projection-required");
      return projectedSource(options.readProjection(ownerId));
    }
    // Production uses a caller-selected WAL file. Do not hold the writer's own
    // :memory: connection across requests or materialize a hidden whole snapshot.
    if (path === ":memory:") throw new Error("baseline-file-required");
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN;");
      const metadata = (key: string) => (db.prepare("SELECT value FROM metadata WHERE key=?").get(key) as { value: string }).value;
      const cursor = { epoch: metadata("sync_epoch"), revision: Number(metadata("revision")) };
      const project = createPublicSyncProjection(db);
      const documents = new Map(DATASET_TABLES.map(table => [table, db.prepare(`SELECT document FROM ${table} WHERE id=?`)]));
      const scans = new Map(DATASET_TABLES.map(table => [table, db.prepare(`SELECT id FROM ${table} WHERE id>? ORDER BY id LIMIT ?`)]));
      return {
        cursor, totalJobs: (db.prepare("SELECT COUNT(*) AS count FROM jobs").get() as { count: number }).count,
        scan(table, after, limit) {
          return (scans.get(table)!.all(after, limit) as { id: string }[]).map(row => row.id);
        },
        get(table, id) {
          const document = documents.get(table)!.get(id) as { document: string } | undefined;
          if (!document) throw new Error("baseline-reference-missing");
          const fragment = emptyDatasetUpserts();
          (fragment[table] as unknown[]).push(JSON.parse(document.document));
          return project(fragment)[table][0]!;
        },
        close() { try { db.exec("ROLLBACK"); } finally { db.close(); } },
      };
    } catch (error) { db.close(); throw error; }
  }
  function start(owner: string): [string, Session] {
    prune();
    // Completed pages retain a bounded replay cache, not active WAL ownership.
    for (const [id, value] of sessions) if (!value.source) remove(id);
    if (sessions.size >= (options.maxSessions ?? 4)) throw new Error("baseline-capacity");
    const source = openSource(owner);
    const timestamp = now();
    const session: Session = { source, cursor: source.cursor, totalJobs: source.totalJobs,
      loadedJobs: 0, owner, created: timestamp, touched: timestamp, sequence: 0, seen: new Map(DATASET_TABLES.map(table => [table, new Set<string>()])),
      queued: new Set(), queue: [], head: 0, jobAfter: "", jobsDone: false, tableIndex: 0, tableAfter: "",
    };
    const id = randomBytes(16).toString("hex"); sessions.set(id, session); return [id, session];
  }
  function seed(session: Session) {
    if (!session.jobsDone) {
      const jobs = session.source!.scan("jobs", session.jobAfter, session.loadedJobs ? 256 : 64);
      if (jobs.length) { session.jobAfter = jobs.at(-1)!; for (const id of jobs) enqueue(session, "jobs", id); return; }
      session.jobsDone = true;
    }
    // Keyset scans cover orphan companies, disabled sources and immutable history
    // too. No OFFSET, no all-document read, no silent omission of detached rows.
    let scanned = 0;
    while (session.tableIndex < DATASET_TABLES.length && !session.queue.length && scanned < 2048) {
      const table = DATASET_TABLES[session.tableIndex]!;
      const rows = session.source!.scan(table, session.tableAfter, BASELINE_MAX_ENTITIES);
      if (!rows.length) { session.tableIndex++; session.tableAfter = ""; continue; }
      session.tableAfter = rows.at(-1)!;
      scanned += rows.length;
      for (const id of rows) enqueue(session, table, id);
      // Amortize already-delivered keysets, but cap ID work even for a library
      // containing nothing detached. Never read every document in a late page.
    }
  }
  return {
    read(input: BaselineRequest, owner: string): BaselineResponse {
      prune();
      const found = input.page ? [input.page.session, sessions.get(input.page.session)] as const : start(owner);
      const [id, session] = found;
      if (!session || session.owner !== owner) return expired();
      session.touched = now();
      if (input.page && session.last?.sequence === input.page.sequence) return session.last;
      if ((input.page?.sequence ?? 0) !== session.sequence || !session.source) return expired();
      try {
        if (!session.queue.length) seed(session);
        const rows = emptyDatasetUpserts(); let entities = 0, bytes = 1024;
        while (session.head < session.queue.length && entities < BASELINE_MAX_ENTITIES) {
          const [table, entityId] = session.queue[session.head]!;
          const row = session.source.get(table, entityId);
          const size = Buffer.byteLength(JSON.stringify(row), "utf8") + 1;
          if (size > BASELINE_MAX_ROW_BYTES) throw new Error("baseline-row-too-large");
          if (entities && bytes + size > BASELINE_MAX_BYTES) break;
          session.head++; entities++; bytes += size;
          session.queued.delete(queueKey(table, entityId)); session.seen.get(table)!.add(entityId);
          if (datasetEntityId(table, row) !== entityId) throw new Error("baseline-identity-mismatch");
          (rows[table] as unknown[]).push(row); if (table === "jobs") session.loadedJobs++;
          for (const [target, dependency] of datasetReferences(table, row)) enqueue(session, target, dependency);
        }
        const checkpoint = session.head === session.queue.length;
        if (checkpoint) { session.queue = []; session.head = 0; }
        const complete = checkpoint && session.jobsDone && session.tableIndex === DATASET_TABLES.length;
        const page: BaselinePage = { protocol: BASELINE_PROTOCOL, kind: "page", cursor: session.cursor, session: id, sequence: session.sequence,
          ...(!complete ? { next: { session: id, sequence: session.sequence + 1 } } : {}), totalJobs: session.totalJobs, loadedJobs: session.loadedJobs, checkpoint, complete, rows };
        session.last = page; session.sequence++;
        if (complete) release(session);
        return page;
      } catch (error) { remove(id); throw error; }
    },
    closeSession(session: string, owner: string) { if (sessions.get(session)?.owner === owner) remove(session); return { closed: true as const }; },
    close() { clearInterval(timer); for (const id of sessions.keys()) remove(id); },
  };
}
