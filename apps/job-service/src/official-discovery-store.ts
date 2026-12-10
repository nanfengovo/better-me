import type { DatabaseSync } from "node:sqlite";
import { ToolError } from "@better-me/opportunities";
import {
  OfficialJobCriteriaSchema, OfficialJobDiscoveryCandidateSchema,
  type DiscoverOfficialJobsInput, type OfficialJobDiscoveryCandidate, type WebJobDiscoveryState,
} from "@better-me/source-adapters";
import { decodeCursor, encodeCursor } from "./web-discovery-cursor.js";

type Evidence = { id: string; observedAt: string; job: OfficialJobDiscoveryCandidate };
type Checkpoint = {
  actorScope: string;
  id: string;
  revision: number;
  now: number;
  expiresAt: number;
  criteria: DiscoverOfficialJobsInput;
  state: WebJobDiscoveryState;
  evidence: Evidence[];
};
type SessionRow = { revision: number; criteria: string; cursor: string };
const sessionLimit = 12, evidenceLimit = 800;
const maxCursorBytes = 32 * 1024 * 1024;

/** These rows are short-lived private search state, outside published Atlas
 * datasets, revisions, imports and synchronization. */
export function createOfficialDiscoveryStore(db: DatabaseSync, readOnly: boolean) {
  let initialized = false;
  function ensureTables() {
    if (initialized) return;
    if (readOnly) throw new ToolError("unsupported-capability");
    db.exec(`
      CREATE TABLE IF NOT EXISTS official_discovery_sessions (
        id TEXT PRIMARY KEY, actor_scope TEXT NOT NULL, revision INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, criteria TEXT NOT NULL, cursor TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS official_discovery_sessions_expiry ON official_discovery_sessions(expires_at);
      CREATE INDEX IF NOT EXISTS official_discovery_sessions_actor ON official_discovery_sessions(actor_scope, expires_at, id);
      CREATE TABLE IF NOT EXISTS official_discovery_evidence (
        id TEXT PRIMARY KEY, actor_scope TEXT NOT NULL, expires_at INTEGER NOT NULL,
        observed_at TEXT NOT NULL, job TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS official_discovery_evidence_expiry ON official_discovery_evidence(expires_at);
      CREATE INDEX IF NOT EXISTS official_discovery_evidence_actor ON official_discovery_evidence(actor_scope, expires_at, id);
    `);
    initialized = true;
  }

  function readSession(id: string, actorScope: string, now: number) {
    ensureTables();
    const row = db.prepare("SELECT revision,criteria,cursor FROM official_discovery_sessions WHERE id=? AND actor_scope=? AND expires_at>?")
      .get(id, actorScope, now) as SessionRow | undefined;
    if (!row) return;
    return { revision: row.revision, criteria: OfficialJobCriteriaSchema.parse(JSON.parse(row.criteria)), state: decodeCursor(row.cursor) };
  }

  function readEvidence(id: string, actorScope: string, now: number) {
    ensureTables();
    const row = db.prepare("SELECT observed_at,job FROM official_discovery_evidence WHERE id=? AND actor_scope=? AND expires_at>?")
      .get(id, actorScope, now) as { observed_at: string; job: string } | undefined;
    if (row) return { observedAt: row.observed_at, job: OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(row.job)) };
  }

  function checkpoint(input: Checkpoint) {
    ensureTables();
    const cursor = encodeCursor(input.state);
    if (Buffer.byteLength(cursor) > maxCursorBytes) throw new ToolError("budget-exceeded");
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM official_discovery_sessions WHERE expires_at<=?").run(input.now);
      db.prepare("DELETE FROM official_discovery_evidence WHERE expires_at<=?").run(input.now);
      if (input.revision === 0) {
        db.prepare("DELETE FROM official_discovery_sessions WHERE id IN (SELECT id FROM official_discovery_sessions WHERE actor_scope=? ORDER BY expires_at DESC,id DESC LIMIT -1 OFFSET ?)")
          .run(input.actorScope, sessionLimit - 1);
        db.prepare("INSERT INTO official_discovery_sessions VALUES(?,?,1,?,?,?)")
          .run(input.id, input.actorScope, input.expiresAt, JSON.stringify(input.criteria), cursor);
      } else if (!db.prepare("UPDATE official_discovery_sessions SET revision=revision+1,expires_at=?,cursor=? WHERE id=? AND actor_scope=? AND revision=?")
        .run(input.expiresAt, cursor, input.id, input.actorScope, input.revision).changes) {
        throw new ToolError("stale-version");
      }
      db.prepare("DELETE FROM official_discovery_evidence WHERE id IN (SELECT id FROM official_discovery_evidence WHERE actor_scope=? ORDER BY expires_at DESC,id DESC LIMIT -1 OFFSET ?)")
        .run(input.actorScope, evidenceLimit - input.evidence.length);
      const insert = db.prepare("INSERT INTO official_discovery_evidence VALUES(?,?,?,?,?)");
      for (const entry of input.evidence) insert.run(entry.id, input.actorScope, input.expiresAt, entry.observedAt, JSON.stringify(entry.job));
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* preserve the original error */ }
      throw error;
    }
  }

  return { readSession, readEvidence, checkpoint };
}
