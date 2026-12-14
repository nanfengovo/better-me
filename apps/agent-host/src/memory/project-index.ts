import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { evidenceTerms, expandBilingualQuery } from "../kernel/evidence-retrieval.js";
import { embedTextDeterministic, quantizeVectorToInt8, int8CosineSimilarity,
  HYBRID_RRF_K, HYBRID_RRF_LEX_WEIGHT, HYBRID_RRF_VEC_WEIGHT } from "../kernel/hybrid-vector-index.js";

const key = (term: string) => createHash("sha256").update(term).digest("hex").slice(0, 32);
const vector = (text: string) => quantizeVectorToInt8(embedTextDeterministic(text)).data;
export const projectIndexKey = (workspace: string, resume: string, project: string) => key(JSON.stringify([workspace, resume, project]));

/** Private derived data in the same owner DB. Only hashed search terms, int8
 * features and opaque IDs survive shutdown. Source authority is rechecked on use. */
export class ProjectIndex {
  constructor(private db: DatabaseSync, private owner: string) {
    db.exec("CREATE TABLE IF NOT EXISTS memory_vectors (account_id TEXT NOT NULL,project_id TEXT NOT NULL,scope_id TEXT NOT NULL,ref TEXT NOT NULL,task_id TEXT NOT NULL,features BLOB NOT NULL,PRIMARY KEY(account_id,ref));" +
      "CREATE INDEX IF NOT EXISTS memory_scope ON memory_vectors(account_id,project_id,scope_id);" +
      "CREATE INDEX IF NOT EXISTS memory_producer ON memory_vectors(account_id,task_id);");
    try {
      db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS memory_terms USING fts5(terms)");
    } catch (error) {
      if (!(error instanceof Error && /no such module: fts5/i.test(error.message))) throw error;
      this.fts = false;
    }
  }
  private fts = true;
  // Cache only prefiltered, quantized features. SQLite data_version fences writes
  // from another connection; this connection invalidates on every source change.
  private readonly projections = new Map<string, { ref: string; data: Int8Array }[]>();
  private dataVersion = -1;

  invalidate() {
    this.projections.clear();
  }

  private features(project: string, scope: string | undefined, sql: string, params: (string | null)[]) {
    const version = Number(this.db.prepare("PRAGMA data_version").get()!.data_version);
    if (version !== this.dataVersion) {
      this.invalidate();
      this.dataVersion = version;
    }
    const id = JSON.stringify([project, scope]);
    const cached = this.projections.get(id);
    if (cached) return cached;
    const values = this.db.prepare(sql).all(...params).map(row => ({
      ref: String(row.ref), data: new Int8Array(row.features as Uint8Array),
    }));
    if (this.projections.size >= 8) this.projections.delete(this.projections.keys().next().value!);
    this.projections.set(id, values);
    return values;
  }

  add(ref: string, project: string, scope: string, task: string, excerpt: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const added = this.db.prepare("INSERT OR IGNORE INTO memory_vectors VALUES(?,?,?,?,?,?)")
        .run(this.owner, project, scope, ref, task, vector(excerpt));
      if (added.changes) this.invalidate();
      if (added.changes && this.fts) {
        this.db.prepare("INSERT INTO memory_terms(rowid,terms) VALUES(?,?)")
          .run(added.lastInsertRowid, evidenceTerms(excerpt).map(key).join(" "));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  remove(ref: string) {
    this.invalidate();
    const params = [this.owner, ref];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.fts) this.db.prepare("DELETE FROM memory_terms WHERE rowid IN (SELECT rowid FROM memory_vectors WHERE account_id=? AND ref=?)").run(...params);
      this.db.prepare("DELETE FROM memory_vectors WHERE account_id=? AND ref=?").run(...params);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  removeStale(task: string, keep: Set<string>) {
    for (const row of this.db.prepare("SELECT ref FROM memory_vectors WHERE account_id=? AND task_id=?").all(this.owner, task)) {
      if (!keep.has(String(row.ref))) this.remove(String(row.ref));
    }
  }

  rank(project: string, query: string, scope?: string, limit = 12) {
    const filter = "v.account_id=? AND v.project_id=? AND (? IS NULL OR v.scope_id=?) AND json_extract(a.payload,'$.status')='active'";
    const params = [this.owner, project, scope ?? null, scope ?? null];
    const join = " FROM memory_vectors v JOIN artifacts a ON a.kind='project-source-memory' AND a.id=v.ref ";
    if (!query) return this.db.prepare("SELECT v.ref" + join + "WHERE " + filter + " ORDER BY a.updated_at DESC, v.ref LIMIT ?")
      .all(...params, limit).map(row => String(row.ref));
    const { bridges } = expandBilingualQuery(query, evidenceTerms);
    const expanded = [query, ...bridges.flatMap(b => b.targetAliases.map(alias => alias.tokens.join(" ")))].join(" ");
    const terms = [...new Set(evidenceTerms(expanded).map(key))].slice(0, 32).join(" OR ");
    const scores = new Map<string, number>();
    if (this.fts && terms) {
      const rows = this.db.prepare("SELECT v.ref" + join + "JOIN memory_terms f ON f.rowid=v.rowid WHERE " + filter +
        " AND memory_terms MATCH ? ORDER BY bm25(memory_terms),v.ref LIMIT 40").all(...params, terms);
      rows.forEach((row, i) => scores.set(String(row.ref), HYBRID_RRF_LEX_WEIGHT / (HYBRID_RRF_K + i + 1)));
    }
    const q = vector(expanded);
    const candidates = this.features(project, scope, "SELECT v.ref,v.features" + join + "WHERE " + filter, params)
      .map(row => ({ ref: row.ref, cosine: int8CosineSimilarity(q, row.data) }))
      .filter(hit => hit.cosine > 0).sort((a, b) => b.cosine - a.cosine || a.ref.localeCompare(b.ref));
    candidates.slice(0, 40).forEach(({ ref }, i) => scores.set(ref, (scores.get(ref) ?? 0) + HYBRID_RRF_VEC_WEIGHT / (HYBRID_RRF_K + i + 1)));
    return [...scores].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, limit).map(([ref]) => ref);
  }
}
