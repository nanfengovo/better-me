import { ProjectIndex } from "../memory/project-index.js";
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
  private static readonly MAX_ROW_CACHE_ENTRIES = 512;
  private static readonly MAX_ROW_CACHE_CHARS = 16 * 1024 * 1024;
  private readonly statements = new Map<string, StatementSync>();
  private readonly rowCache = new Map<string, { revision: number; hash: string; payload: string; updatedAt: string; value: unknown }>();
  private rowCacheChars = 0;
  private closed = false;
  private memoryIndex?: ProjectIndex;
  projectIndex() {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    return this.memoryIndex ??= new ProjectIndex(this.db, this.ownerId);
  }
  unindexedProjectReferences<T>(workspace: string, projectKey?: string) {
    this.projectIndex();
    return this.prep(`SELECT a.id,a.revision,a.hash,a.payload,a.updated_at FROM artifacts a
      LEFT JOIN memory_vectors v ON v.account_id=? AND v.ref=a.id
      WHERE a.kind='project-source-memory' AND v.ref IS NULL AND json_extract(a.payload,'$.status')='active'
      AND (json_extract(a.payload,'$.scope.workspaceKey')=? OR
        (? IS NULL AND substr(json_extract(a.payload,'$.scope.workspaceKey'),1,length(?))=?))
      AND (? IS NULL OR json_extract(a.payload,'$.scope.projectKey')=?)`)
      .all(this.ownerId, workspace, projectKey ?? null, workspace, workspace, projectKey ?? null, projectKey ?? null)
      .map(row => this.decodeRow<T>("project-source-memory", keySchema.parse(row["id"]), row));
  }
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
      this.db.exec(`CREATE TABLE IF NOT EXISTS memory_notes (
        account_id TEXT NOT NULL, kind TEXT NOT NULL, source_ref TEXT NOT NULL, revision INTEGER NOT NULL,
        scope_id TEXT NOT NULL, epistemic_status TEXT NOT NULL, outbound_policy TEXT NOT NULL,
        valid_from TEXT NOT NULL, valid_until TEXT, recorded_at TEXT NOT NULL,
        PRIMARY KEY(account_id,kind,source_ref,revision));
        CREATE INDEX IF NOT EXISTS active_notes_by_scope ON memory_notes(account_id,kind,scope_id,valid_until);
        CREATE INDEX IF NOT EXISTS artifact_memory_scope ON artifacts(kind,json_extract(payload,'$.scope.workspaceKey'),json_extract(payload,'$.scope.resumeId'));`);
      this.db.prepare("INSERT OR IGNORE INTO studio_owner(id,owner) VALUES(1,?)").run(ownerId);
      if (this.db.prepare("SELECT owner FROM studio_owner WHERE id=1").get()?.["owner"] !== ownerId) throw new StudioError("studio_owner_mismatch", 403);
    } catch (error) { this.db.close(); throw error; }
  }
  private trackNote<T>(record: StudioRecord<T>) {
    const { kind, id, revision, updatedAt } = record;
    if (!["resume-correction-memory", "project-source-memory", "interview-practice-gaps"].includes(kind)) return;
    const value = record.value as { scope?: unknown; projectId?: string; status?: string; withdrawn?: boolean; workspace?: string };
    const scope = studioHash([value.scope ?? value.workspace, value.projectId]);
    const epistemic = kind === "interview-practice-gaps" ? "hypothesis" : value.status === "active" ? "user_confirmed" : "transcript_verified";
    this.prep("UPDATE memory_notes SET valid_until=? WHERE account_id=? AND kind=? AND source_ref=? AND valid_until IS NULL")
      .run(updatedAt, this.ownerId, kind, id);
    if (value.status === "revoked" || value.withdrawn) return;
    this.prep("INSERT INTO memory_notes VALUES (?,?,?,?,?,?,?,?,NULL,?)")
      .run(this.ownerId, kind, id, revision, scope, epistemic, "local_only", updatedAt, updatedAt);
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
  private deleteCachedRow(cacheKey: string): void {
    const existing = this.rowCache.get(cacheKey);
    if (existing) {
      this.rowCacheChars -= existing.payload.length;
      this.rowCache.delete(cacheKey);
    }
  }
  private rememberRow(kind: string, id: string, revision: number, hash: string, payload: string, updatedAt: string, value: unknown): void {
    const cacheKey = `${kind}\0${id}`;
    this.deleteCachedRow(cacheKey);
    if (payload.length <= 262_144) {
      const cloned = structuredClone(value);
      while (
        this.rowCache.size >= StudioArtifactStore.MAX_ROW_CACHE_ENTRIES ||
        (this.rowCache.size > 0 && this.rowCacheChars + payload.length > StudioArtifactStore.MAX_ROW_CACHE_CHARS)
      ) {
        const oldest = this.rowCache.keys().next().value;
        if (oldest === undefined) break;
        this.deleteCachedRow(oldest);
      }
      this.rowCache.set(cacheKey, { revision, hash, payload, updatedAt, value: cloned });
      this.rowCacheChars += payload.length;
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
      this.rowCache.delete(cacheKey);
      this.rowCache.set(cacheKey, cached);
      return { kind, id, revision, hash, value: structuredClone(cached.value) as T, updatedAt };
    }
    const value = JSON.parse(payload) as T;
    if (sha256(payload) !== hash && studioHash(value) !== hash) throw new StudioError("studio_artifact_hash_mismatch", 503);
    this.rememberRow(kind, id, revision, hash, payload, updatedAt, value);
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
  practiceReferences<T>(scope?: string) {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    const kind = "interview-practice-gaps";
    const rows = this.prep(`SELECT id,revision,hash,payload,updated_at FROM artifacts
      WHERE kind=? AND json_extract(payload,'$.withdrawn') IS NOT 1
      AND (? IS NULL OR json_extract(payload,'$.practiceScope')=?
        OR json_type(payload,'$.practiceScope') IS NULL)
      ORDER BY updated_at DESC,id`).all(kind, scope ?? null, scope ?? null);
    return rows.map(row => this.decodeRow<T>(kind, keySchema.parse(row["id"]), row));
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
  correctionMemories<T>(kind: string, scope: { workspaceKey: string; resumeId: string; sourceFingerprint?: string }) {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    keySchema.parse(kind);
    const rows = this.prep(`SELECT id,revision,hash,payload,updated_at FROM artifacts
      WHERE kind=? AND json_extract(payload,'$.status') <> 'revoked'
        AND json_extract(payload,'$.scope.workspaceKey')=? AND json_extract(payload,'$.scope.resumeId')=?
        AND (? IS NULL OR json_extract(payload,'$.scope.sourceFingerprint')=?) ORDER BY updated_at DESC,id LIMIT 1000`)
      .all(kind, scope.workspaceKey, scope.resumeId, scope.sourceFingerprint ?? null, scope.sourceFingerprint ?? null);
    return rows.map(row => this.decodeRow<T>(kind, keySchema.parse(row["id"]), row));
  }
  activeProjectCorrections<T>(workspace: string, resumeId: string, projectIds: string[]) {
    if (!projectIds.length) return [];
    const rows = this.prep(`SELECT a.id,a.revision,a.hash,a.payload,a.updated_at FROM artifacts a
      LEFT JOIN memory_notes n ON n.account_id=? AND n.kind=a.kind AND n.source_ref=a.id AND n.revision=a.revision
      WHERE a.kind='resume-correction-memory' AND json_extract(a.payload,'$.status')='active'
        AND json_extract(a.payload,'$.scope.workspaceKey')=? AND json_extract(a.payload,'$.scope.resumeId')=?
        AND (n.source_ref IS NULL OR (n.valid_until IS NULL AND n.epistemic_status='user_confirmed'))
        AND (json_extract(a.payload,'$.projectId') IS NULL OR json_extract(a.payload,'$.projectId') IN (SELECT value FROM json_each(?)))
      ORDER BY a.updated_at DESC,a.id LIMIT 1000`).all(this.ownerId, workspace, resumeId, JSON.stringify(projectIds));
    return rows.map(row => this.decodeRow<T>("resume-correction-memory", keySchema.parse(row["id"]), row));
  }
  projectMemories<T>(kind: string, scope: { workspaceKey: string; projectKey: string }) {
    if (this.closed) throw new StudioError("studio_store_closed", 503);
    keySchema.parse(kind);
    return this.prep(`SELECT id,revision,hash,payload,updated_at FROM artifacts
      WHERE kind=? AND json_extract(payload,'$.status')='active'
        AND json_extract(payload,'$.scope.workspaceKey')=? AND json_extract(payload,'$.scope.projectKey')=?
      ORDER BY updated_at DESC,id LIMIT 5000`).all(kind, scope.workspaceKey, scope.projectKey)
      .map(row => this.decodeRow<T>(kind, keySchema.parse(row["id"]), row));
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
      if (record.kind === "project-source-memory") this.memoryIndex?.invalidate();
      this.trackNote(record);
      this.db.exec("COMMIT");
      this.rememberRow(kind, id, record.revision, record.hash, payload, record.updatedAt, record.value);
      return record;
    } catch (error) { try { this.db.exec("ROLLBACK"); } catch { /* BEGIN failure owns no transaction */ } throw error; }
  }
  close() { if (!this.closed) { this.rowCache.clear(); this.rowCacheChars = 0; this.statements.clear(); this.db.close(); this.closed = true; } }
}
