import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { instrumentSqliteStatement } from "../telemetry.js";
import {
  EvalCaseResultSchema,
  EvalRunDetailSchema,
  EvalRunSummarySchema,
  type EvalCaseResult,
  type EvalRunDetail,
  type EvalRunSummary,
} from "@better-me/agent-contracts";

function checkStoreFile(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || (process.platform !== "win32" && (stat.mode & 0o077) !== 0))) {
    throw new Error("unsafe_eval_store");
  }
}

export function defaultEvalDbPath(): string {
  const override = process.env.AGENT_EVAL_DB_PATH?.trim();
  if (override) return path.resolve(override);
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "BetterMe", "agent", "eval-runs.sqlite");
  }
  if (process.platform === "win32") {
    const base = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(base, "BetterMe", "agent", "eval-runs.sqlite");
  }
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(base, "better-me", "agent", "eval-runs.sqlite");
}

const nativePrepare = DatabaseSync.prototype.prepare;

export class SqliteEvalStore {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private closed = false;

  private prep(sql: string): StatementSync {
    if (this.db.prepare !== nativePrepare) return this.db.prepare(sql);
    let stmt = this.statements.get(sql);
    if (!stmt) {
      stmt = instrumentSqliteStatement(this.db.prepare(sql), sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
  }

  constructor(readonly filePath: string = defaultEvalDbPath()) {
    const resolved = path.resolve(filePath);
    const absolute = process.platform === "darwin" && /^\/(?:tmp|var)(?:\/|$)/.test(resolved)
      ? `/private${resolved}`
      : resolved;
    const directory = path.dirname(absolute);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory) {
      throw new Error("unsafe_eval_store");
    }
    for (const suffix of ["", "-wal", "-shm", "-journal"]) checkStoreFile(absolute + suffix);
    try {
      fs.closeSync(fs.openSync(absolute, "wx", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      checkStoreFile(absolute);
    }

    this.db = new DatabaseSync(absolute, { allowExtension: false });
    try {
      this.db.exec(`
        PRAGMA busy_timeout=3000;
        PRAGMA trusted_schema=OFF;
        PRAGMA foreign_keys=ON;
        PRAGMA journal_mode=WAL;
        PRAGMA journal_size_limit=4194304;
        PRAGMA synchronous=NORMAL;
        PRAGMA temp_store=MEMORY;
        PRAGMA cache_size=-16000;
        CREATE TABLE IF NOT EXISTS eval_runs (
          id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          finished_at TEXT NOT NULL,
          label TEXT,
          status TEXT NOT NULL,
          target_kind TEXT NOT NULL,
          target_label TEXT NOT NULL,
          target_model TEXT NOT NULL,
          target_json TEXT NOT NULL,
          suites_json TEXT NOT NULL,
          summary_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_eval_runs_created ON eval_runs(created_at DESC);
        CREATE TABLE IF NOT EXISTS eval_case_results (
          run_id TEXT NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE,
          case_id TEXT NOT NULL,
          suite TEXT NOT NULL,
          status TEXT NOT NULL,
          hard_gate_passed INTEGER NOT NULL,
          domain_score REAL NOT NULL,
          latency_ms REAL NOT NULL,
          result_json TEXT NOT NULL,
          PRIMARY KEY (run_id, case_id)
        );
        CREATE INDEX IF NOT EXISTS idx_eval_case_results_run ON eval_case_results(run_id);
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private assertOpen() {
    if (this.closed) throw new Error("eval_store_closed");
  }

  saveRun(detail: EvalRunDetail): EvalRunDetail {
    this.assertOpen();
    const validated = EvalRunDetailSchema.parse(detail);
    const { cases, ...summary } = validated;
    const insertRun = this.prep(`
      INSERT OR REPLACE INTO eval_runs (
        id, created_at, finished_at, label, status, target_kind, target_label, target_model, target_json, suites_json, summary_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const deleteCases = this.prep("DELETE FROM eval_case_results WHERE run_id = ?");
    const insertCase = this.prep(`
      INSERT INTO eval_case_results (
        run_id, case_id, suite, status, hard_gate_passed, domain_score, latency_ms, result_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      insertRun.run(
        summary.id,
        summary.createdAt,
        summary.finishedAt,
        summary.label ?? null,
        summary.status,
        summary.target.kind,
        summary.target.label,
        summary.target.model,
        JSON.stringify(summary.target),
        JSON.stringify(summary.suites),
        JSON.stringify(summary),
      );
      deleteCases.run(summary.id);
      for (const item of cases) {
        insertCase.run(
          summary.id,
          item.caseId,
          item.suite,
          item.status,
          item.hardGatePassed ? 1 : 0,
          item.domainScore,
          item.latencyMs,
          JSON.stringify(item),
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return validated;
  }

  listRuns(limit = 50): EvalRunSummary[] {
    this.assertOpen();
    const bounded = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this
      .prep("SELECT summary_json AS summaryJson FROM eval_runs ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(bounded) as Array<{ summaryJson: string }>;
    const results: EvalRunSummary[] = [];
    for (const row of rows) {
      const parsed = EvalRunSummarySchema.safeParse(JSON.parse(row.summaryJson));
      if (parsed.success) results.push(parsed.data);
    }
    return results;
  }

  getRun(id: string): EvalRunDetail | undefined {
    this.assertOpen();
    const row = this
      .prep("SELECT summary_json AS summaryJson FROM eval_runs WHERE id = ?")
      .get(id) as { summaryJson: string } | undefined;
    if (!row) return undefined;
    const summary = EvalRunSummarySchema.parse(JSON.parse(row.summaryJson));
    const caseRows = this
      .prep("SELECT result_json AS resultJson FROM eval_case_results WHERE run_id = ? ORDER BY rowid ASC")
      .all(id) as Array<{ resultJson: string }>;
    const cases: EvalCaseResult[] = caseRows.map(item => EvalCaseResultSchema.parse(JSON.parse(item.resultJson)));
    return EvalRunDetailSchema.parse({ ...summary, cases });
  }

  deleteRun(id: string): boolean {
    this.assertOpen();
    const result = this.prep("DELETE FROM eval_runs WHERE id = ?").run(id);
    return Number(result.changes ?? 0) > 0;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.statements.clear();
    this.db.close();
  }
}
