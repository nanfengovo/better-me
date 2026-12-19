import { DatabaseSync } from "node:sqlite";
import { normalizeSearchText, OfficeAddressDecisionSchema, type CanonicalJob, type Company } from "@better-me/opportunities";
import {
  APPEND_ONLY_TRIGGERS,
  DEFAULT_OWNER_ID,
  LOCATION_DECISION_TRIGGERS,
  OFFICE_DECISION_TRIGGERS,
  OWNER_SCOPED_TABLES,
  RECONCILIATION_TRIGGERS,
  REPOSITORY_MIGRATION_V1,
  REPOSITORY_MIGRATION_V2,
  REPOSITORY_MIGRATION_V3,
  REPOSITORY_MIGRATION_V4,
  REPOSITORY_MIGRATION_V5,
  REPOSITORY_MIGRATION_V6,
  REPOSITORY_MIGRATION_V7,
  REPOSITORY_MIGRATION_V8,
  REPOSITORY_OWNER_INDEXES,
  REPOSITORY_SCHEMA_VERSION,
  type OwnerScopedTable,
} from "./repository-schema.js";
import { extractCjkTokens, RepositoryError } from "./repository-types.js";

/** Ensure owner_id columns exist on all 6 owner-scoped tables BEFORE creating owner_id indexes. */
export function ensureOwnerIdColumns(
  db: DatabaseSync,
  readOnly: boolean,
  hasOwnerId: Map<OwnerScopedTable, boolean>,
): void {
  for (const table of OWNER_SCOPED_TABLES) {
    const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(col => col.name);
    if (!columns.includes("owner_id")) {
      if (!readOnly) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN owner_id TEXT NOT NULL DEFAULT '${DEFAULT_OWNER_ID}';`);
        hasOwnerId.set(table, true);
      } else {
        hasOwnerId.set(table, false);
      }
    } else {
      hasOwnerId.set(table, true);
    }
    if (!readOnly) {
      db.exec(`CREATE INDEX IF NOT EXISTS ${table}_owner ON ${table}(owner_id);`);
    }
  }
}

/**
 * Older imports projected default-owner office confirmations, but stored their
 * invalidation under the collecting account. Rehome only the unmistakable
 * legacy shape, without touching job data, other owners or decision IDs.
 */
function repairMisplacedOfficeInvalidations(db: DatabaseSync) {
  const misplaced = db.prepare(`SELECT id, document FROM office_decisions
    WHERE owner_id <> ? AND json_extract(document,'$.kind')='invalidate'
    ORDER BY revision`);
  if (!misplaced.get(DEFAULT_OWNER_ID)) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const original = db.prepare("SELECT owner_id, revision, document FROM office_decisions WHERE id=?");
    const competing = db.prepare(`SELECT 1 FROM office_decisions WHERE owner_id=?1 AND (
      (revision < ?2 AND json_extract(document,'$.kind')='revoke' AND json_extract(document,'$.targetDecisionId')=?3)
      OR (json_extract(document,'$.kind')='invalidate' AND
        EXISTS (SELECT 1 FROM json_each(document,'$.targetDecisionIds') WHERE value=?3))
    ) LIMIT 1`);
    const move = db.prepare("UPDATE office_decisions SET owner_id=?, document=? WHERE id=?");
    let changed = false;
    for (const row of misplaced.all(DEFAULT_OWNER_ID) as Array<{ id: string; document: string }>) {
      const parsed = OfficeAddressDecisionSchema.safeParse(JSON.parse(row.document));
      if (!parsed.success || parsed.data.kind !== "invalidate" || parsed.data.id !== row.id) continue;
      const decision = parsed.data;
      if (!decision.targetDecisionIds.every(id => {
        const target = original.get(id) as { owner_id: string; revision: number; document: string } | undefined;
        if (!target || target.owner_id !== DEFAULT_OWNER_ID || target.revision >= decision.revision) return false;
        const value = OfficeAddressDecisionSchema.safeParse(JSON.parse(target.document));
        return value.success && value.data.kind === "confirm" && value.data.id === id
          && !competing.get(DEFAULT_OWNER_ID, decision.revision, id);
      })) continue;
      if (!changed) {
        db.exec("DROP TRIGGER office_decisions_no_update; DROP TRIGGER office_decisions_no_delete;");
        changed = true;
      }
      move.run(DEFAULT_OWNER_ID, JSON.stringify({ ...decision, actorScope: "local-owner" }), row.id);
    }
    if (changed) db.exec(OFFICE_DECISION_TRIGGERS);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

export function openAndMigrateRepositoryDatabase(
  path: string,
  options: { readOnly?: boolean } = {},
): { db: DatabaseSync; hasOwnerId: Map<OwnerScopedTable, boolean> } {
  if (typeof path !== "string" || !path || path.includes("\0")) throw new RepositoryError("invalid-data");
  let db: DatabaseSync;
  try { db = new DatabaseSync(path, { readOnly: options.readOnly ?? false }); } catch { throw new RepositoryError("storage-error"); }
  const hasOwnerId = new Map<OwnerScopedTable, boolean>();
  const readOnly = Boolean(options.readOnly);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version > REPOSITORY_SCHEMA_VERSION) throw new RepositoryError("unsupported-schema");
    if (readOnly && version !== REPOSITORY_SCHEMA_VERSION) throw new RepositoryError("unsupported-schema");
    if (version === 0) {
      const tables = db.prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all();
      if (tables.length) throw new RepositoryError("unsupported-schema");
      db.exec("BEGIN IMMEDIATE");
      try { db.exec(REPOSITORY_MIGRATION_V1); db.exec(APPEND_ONLY_TRIGGERS); db.exec("PRAGMA user_version=1; COMMIT;"); }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    if (version < 2) {
      db.exec("BEGIN IMMEDIATE");
      try { db.exec(REPOSITORY_MIGRATION_V2); db.exec(RECONCILIATION_TRIGGERS); db.exec("PRAGMA user_version=2; COMMIT;"); }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    if (version < 3) {
      db.exec("BEGIN IMMEDIATE");
      try { db.exec(REPOSITORY_MIGRATION_V3); db.exec(LOCATION_DECISION_TRIGGERS); db.exec("PRAGMA user_version=3; COMMIT;"); }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    if (version < 4) {
      db.exec("BEGIN IMMEDIATE");
      try { db.exec(REPOSITORY_MIGRATION_V4); db.exec(OFFICE_DECISION_TRIGGERS); db.exec("PRAGMA user_version=4; COMMIT;"); }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    if (version < 5) {
      db.exec("BEGIN IMMEDIATE");
      try { db.exec(REPOSITORY_MIGRATION_V5); db.exec("PRAGMA user_version=5; COMMIT;"); }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    if (version < 6) {
      db.exec("BEGIN IMMEDIATE");
      try { db.exec(REPOSITORY_MIGRATION_V6); db.exec("PRAGMA user_version=6; COMMIT;"); }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    if (version < 7) {
      db.exec("BEGIN IMMEDIATE");
      try { db.exec(REPOSITORY_MIGRATION_V7); db.exec("PRAGMA user_version=7; COMMIT;"); }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    if (version < 8) {
      db.exec("BEGIN IMMEDIATE");
      try {
        // Pre-A1 V7 databases lack owner_id columns; add them BEFORE creating (owner_id, revision) indexes.
        ensureOwnerIdColumns(db, false, hasOwnerId);
        db.exec(REPOSITORY_MIGRATION_V8);
        db.exec(REPOSITORY_OWNER_INDEXES);
        db.exec("PRAGMA user_version=8; COMMIT;");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    } else {
      ensureOwnerIdColumns(db, readOnly, hasOwnerId);
      if (!readOnly) {
        // Idempotently ensure lookup-only secondary indexes on existing V8 databases without changing user_version or facts.
        db.exec(REPOSITORY_MIGRATION_V8);
        db.exec(REPOSITORY_OWNER_INDEXES);
      }
    }
    if (!readOnly) {
      repairMisplacedOfficeInvalidations(db);
      const jobCount = (db.prepare("SELECT COUNT(*) AS count FROM jobs").get() as { count: number }).count;
      const ftsCount = (db.prepare("SELECT COUNT(*) AS count FROM jobs_fts").get() as { count: number }).count;
      if (jobCount > 0 && ftsCount === 0) {
        db.exec("BEGIN IMMEDIATE");
        try {
          const companies = new Map(
            (db.prepare("SELECT id,document FROM companies").all() as Array<{ id: string; document: string }>)
              .map(row => [row.id, (JSON.parse(row.document) as Company).names.join(" ")]),
          );
          const insertFts = db.prepare("INSERT INTO jobs_fts(job_id,title,company,description,cjk) VALUES (?,?,?,?,?)");
          for (const row of db.prepare("SELECT document FROM jobs").all() as Array<{ document: string }>) {
            const job = JSON.parse(row.document) as CanonicalJob;
            const company = companies.get(job.companyId) ?? "";
            insertFts.run(
              job.id,
              normalizeSearchText(job.title.value),
              normalizeSearchText(company),
              normalizeSearchText(job.description),
              extractCjkTokens([job.title.value, company, job.description].join(" ")).join(" "),
            );
          }
          db.exec("COMMIT");
        } catch (error) { db.exec("ROLLBACK"); throw error; }
      }
    }
    return { db, hasOwnerId };
  } catch (error) {
    db.close();
    throw error instanceof RepositoryError ? error : new RepositoryError("storage-error");
  }
}
