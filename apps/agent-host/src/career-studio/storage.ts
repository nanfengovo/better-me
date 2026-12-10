import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { z } from "zod";

const nativePrepare = DatabaseSync.prototype.prepare;
const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
export class StudioError extends Error { constructor(readonly code: string, readonly status = 409) { super(code); this.name = "StudioError"; } }
export const studioHash = (value: unknown): string => sha256(JSON.stringify(value));
const keySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,239}$/);
export type InterviewSourceScope = {
  workspaceKey: string; resumeId: string; versionId: string; contentHash: string; claims: Array<{ id: string; hash: string }>;
};
export type StudioRecord<T = unknown> = { kind: string; id: string; revision: number; hash: string; value: T; updatedAt: string };

/** Private, owner-bound derived artifacts. This is not a second Fact/Resume/Job
 * database or a task scheduler. Source and business writes remain elsewhere.
 * No MemorySaver fallback: failure to open/persist is explicitly unavailable. */
export class StudioArtifactStore {
  private db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private readonly rowCache = new Map<string, { revision: number; hash: string; payload: string; updatedAt: string }>();
  private closed = false;
  constructor(readonly ownerId: string, directory: string) {
    if (!ownerId || ownerId.length > 240 || !path.isAbsolute(directory)) throw new StudioError("invalid_studio_store", 503);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const directoryStat = fs.lstatSync(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || fs.realpathSync(directory) !== path.normalize(directory)) throw new StudioError("unsafe_studio_store", 503);
    const file = path.join(directory, "artifacts.sqlite");
    if (!fs.existsSync(file)) fs.closeSync(fs.openSync(file, "wx", 0o600));
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) throw new StudioError("unsafe_studio_store", 503);
    this.db = new DatabaseSync(file, { allowExtension: false });
    try {
      this.db.exec("PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA journal_size_limit=4194304; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000; CREATE TABLE IF NOT EXISTS studio_owner(id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL); CREATE TABLE IF NOT EXISTS artifacts(kind TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,hash TEXT NOT NULL,payload TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(kind,id)); CREATE INDEX IF NOT EXISTS artifacts_kind_updated ON artifacts(kind,updated_at DESC,id);");
      this.db.prepare("INSERT OR IGNORE INTO studio_owner(id,owner) VALUES(1,?)").run(ownerId);
      if (this.db.prepare("SELECT owner FROM studio_owner WHERE id=1").get()?.["owner"] !== ownerId) throw new StudioError("studio_owner_mismatch", 403);
    } catch (error) { this.db.close(); throw error; }
  }
  private prep(sql: string): StatementSync {
    if (this.db.prepare !== nativePrepare) return this.db.prepare(sql);
    let stmt = this.statements.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
  }
  private rememberRow(kind: string, id: string, revision: number, hash: string, payload: string, updatedAt: string): void {
    const cacheKey = `${kind}\0${id}`;
    this.rowCache.delete(cacheKey);
    if (payload.length <= 262_144) {
      if (this.rowCache.size >= 512) {
        const oldest = this.rowCache.keys().next().value;
        if (oldest !== undefined) this.rowCache.delete(oldest);
      }
      this.rowCache.set(cacheKey, { revision, hash, payload, updatedAt });
    }
  }
  private decodeRow<T>(kind: string, id: string, row: Record<string, unknown>): StudioRecord<T> {
    if (typeof row["payload"] !== "string" || typeof row["revision"] !== "number" || typeof row["hash"] !== "string" || typeof row["updated_at"] !== "string") throw new StudioError("invalid_studio_artifact", 503);
    const payload = row["payload"];
    const hash = row["hash"];
    const revision = row["revision"];
    const updatedAt = row["updated_at"];
    const cacheKey = `${kind}\0${id}`;
    const cached = this.rowCache.get(cacheKey);
    if (cached && cached.revision === revision && cached.hash === hash && cached.payload === payload && cached.updatedAt === updatedAt) {
      return { kind, id, revision, hash, value: JSON.parse(payload) as T, updatedAt };
    }
    const value = JSON.parse(payload) as T;
    if (sha256(payload) !== hash && studioHash(value) !== hash) throw new StudioError("studio_artifact_hash_mismatch", 503);
    this.rememberRow(kind, id, revision, hash, payload, updatedAt);
    return { kind, id, revision, hash, value, updatedAt };
  }
  get<T = unknown>(kind: string, id: string): StudioRecord<T> | undefined {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    keySchema.parse(kind); keySchema.parse(id);
    const row = this.prep("SELECT revision,hash,payload,updated_at FROM artifacts WHERE kind=? AND id=?").get(kind, id);
    if (!row) return;
    return this.decodeRow<T>(kind, id, row);
  }
  list<T = unknown>(kind: string, limit = 200): StudioRecord<T>[] {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    keySchema.parse(kind);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new StudioError("invalid_studio_list_limit", 400);
    const rows = this.prep("SELECT id,revision,hash,payload,updated_at FROM artifacts WHERE kind=? ORDER BY updated_at DESC,id LIMIT ?").all(kind, limit);
    return rows.map(row => {
      const id = String(row["id"]);
      keySchema.parse(id);
      return this.decodeRow<T>(kind, id, row);
    });
  }
  activeMemoryReferences(kind: string, scope: { workspaceKey: string; resumeId: string; sourceFingerprint: string }) {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    keySchema.parse(kind);
    const rows = this.prep(`SELECT id,revision,hash,payload,updated_at FROM artifacts
      WHERE kind=? AND json_extract(payload,'$.revoked')=0
        AND json_extract(payload,'$.scope.workspaceKey')=? AND json_extract(payload,'$.scope.resumeId')=?
        AND json_extract(payload,'$.scope.sourceFingerprint')=? ORDER BY updated_at DESC,id`)
      .all(kind, scope.workspaceKey, scope.resumeId, scope.sourceFingerprint);
    return rows.map(row => {
      const { id, revision } = this.decodeRow(kind, keySchema.parse(row["id"]), row);
      return { id, revision };
    });
  }
  interviewSources(scope: InterviewSourceScope, limit: number, offset: number) {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    return this.prep(`WITH allowed AS MATERIALIZED (
        SELECT json_extract(value,'$.id') id,json_extract(value,'$.hash') hash FROM json_each(?))
      SELECT a.id AS feedbackId, n.key AS noteIndex, s.key AS segmentIndex
      FROM artifacts a, json_each(a.payload, '$.snapshot.notes') n, json_each(n.value, '$.segments') s
      WHERE a.kind='outcome-feedback' AND json_extract(a.payload, '$.snapshot.binding.workspaceId')=?
        AND EXISTS (SELECT 1 FROM json_each(a.payload,'$.snapshot.resumes') r
          WHERE json_extract(r.value,'$.resumeId')=? AND json_extract(r.value,'$.versionId')=? AND json_extract(r.value,'$.contentHash')=?)
        AND json_extract(n.value, '$.resumeVersionId')=? AND json_extract(n.value, '$.resumeContentHash')=?
        AND EXISTS (SELECT 1 FROM json_each(n.value, '$.claimLinks') l
          WHERE json_extract(l.value, '$.segmentId')=json_extract(s.value, '$.id')
          AND json_extract(l.value, '$.confirmedByUser')=1 AND json_extract(l.value, '$.kind') IN ('questioned','clarify'))
        AND NOT EXISTS (SELECT 1 FROM json_each(n.value, '$.claimLinks') l
          WHERE json_extract(l.value, '$.segmentId')=json_extract(s.value, '$.id')
          AND NOT EXISTS (SELECT 1 FROM allowed WHERE allowed.id=json_extract(l.value,'$.claimId') AND allowed.hash=json_extract(l.value,'$.claimHash')))
      ORDER BY json_extract(n.value, '$.happenedAt') DESC, a.id, n.key, s.key LIMIT ? OFFSET ?`)
      .all(JSON.stringify(scope.claims), scope.workspaceKey, scope.resumeId, scope.versionId, scope.contentHash, scope.versionId, scope.contentHash, limit, offset)
      .map(row => ({ feedbackId: String(row.feedbackId), noteIndex: Number(row.noteIndex), segmentIndex: Number(row.segmentIndex) }));
  }
  /** Monotone within a kind (artifacts are never deleted). Read under a write
   * transaction when it guards a cross-record publication decision. */
  kindRevision(kind: string): number {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    keySchema.parse(kind);
    const revision = Number(this.prep("SELECT COALESCE(SUM(revision),0) AS revision FROM artifacts WHERE kind=?").get(kind)?.["revision"]);
    if (!Number.isSafeInteger(revision) || revision < 0) throw new StudioError("invalid_studio_kind_revision", 503);
    return revision;
  }
  put<T>(kind: string, id: string, expectedRevision: number, value: T, guards: readonly { kind: string; revision: number }[] = []): StudioRecord<T> {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    keySchema.parse(kind); keySchema.parse(id);
    if (guards.length > 8 || guards.some(guard => !keySchema.safeParse(guard.kind).success || !Number.isSafeInteger(guard.revision) || guard.revision < 0)) throw new StudioError("invalid_studio_write_guard", 400);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new StudioError("invalid_studio_revision", 400);
    const payload = JSON.stringify(value);
    if (!payload || Buffer.byteLength(payload) > 8_000_000) throw new StudioError("studio_artifact_too_large", 413);
    const record = { kind, id, revision: expectedRevision + 1, hash: sha256(payload), value: JSON.parse(payload) as T, updatedAt: new Date().toISOString() };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const guard of guards) if (this.kindRevision(guard.kind) !== guard.revision) throw new StudioError("studio_guard_revision_conflict");
      const prevRow = this.prep("SELECT revision,hash,payload,updated_at FROM artifacts WHERE kind=? AND id=?").get(kind, id) as
        | { revision: number; hash: string; payload: string; updated_at: string }
        | undefined;
      let previousRevision = 0;
      if (prevRow) {
        const cacheHit = this.rowCache.get(`${kind}\0${id}`);
        if (
          cacheHit &&
          cacheHit.revision === prevRow.revision &&
          cacheHit.hash === prevRow.hash &&
          cacheHit.payload === prevRow.payload &&
          cacheHit.updatedAt === prevRow.updated_at
        ) {
          previousRevision = prevRow.revision;
        } else {
          previousRevision = this.decodeRow(kind, id, prevRow).revision;
        }
      }
      if (previousRevision !== expectedRevision) throw new StudioError("studio_revision_conflict");
      if (!prevRow && Number(this.prep("SELECT count(*) AS count FROM artifacts").get()?.["count"]) >= 10_000) throw new StudioError("studio_store_capacity", 413);
      this.prep("INSERT INTO artifacts(kind,id,revision,hash,payload,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET revision=excluded.revision,hash=excluded.hash,payload=excluded.payload,updated_at=excluded.updated_at").run(kind, id, record.revision, record.hash, payload, record.updatedAt);
      this.db.exec("COMMIT");
      this.rememberRow(kind, id, record.revision, record.hash, payload, record.updatedAt);
      return record;
    } catch (error) { try { this.db.exec("ROLLBACK"); } catch { /* BEGIN failure owns no transaction */ } throw error; }
  }
  close() { if (!this.closed) { this.rowCache.clear(); this.statements.clear(); this.db.close(); this.closed = true; } }
}
