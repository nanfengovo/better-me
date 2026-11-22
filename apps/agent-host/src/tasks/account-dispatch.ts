import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { privateDirectory } from "../identity/private-json.js";
import { CareerTaskError } from "./evidence.js";

const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const limitSchema = z.number().int().min(0).max(1_000_000).nullable();
export const AccountModelBudgetCommand = z.object({ expectedRevision: z.number().int().nonnegative(), maxCallsPerDay: limitSchema, maxToolCallsPerDay: limitSchema.optional(), consent: z.literal(true) }).strict();
export type AccountModelBudgetSnapshot = {
  day: string;
  revision: number;
  maxCallsPerDay: number | null;
  admittedCalls: number;
  remainingCalls: number | null;
  maxToolCallsPerDay: number | null;
  admittedToolCalls: number;
  remainingToolCalls: number | null;
};

export class AccountModelBudgetError extends CareerTaskError {
  constructor(code: string, status: number) { super(code, status); this.name = "AccountModelBudgetError"; }
}
function deny(code: string, status = 409): never { throw new AccountModelBudgetError(code, status); }

/** Account-wide admission, independent of the task namespaces and telemetry.
 * A reservation is committed before the provider call. Unknown/failed calls are
 * never refunded; changing policy cannot reset the current day's reservations. */
export class AccountModelBudget {
  private database?: DatabaseSync;
  private opening?: Promise<DatabaseSync>;
  private closed = false;
  constructor(private readonly options: { ownerId: string; directory: string; now?: () => Date }) {
    if (!options.ownerId || !path.isAbsolute(options.directory) || path.dirname(options.directory) === options.directory) deny("account_budget_invalid_store", 503);
  }
  private day() { return dayKey(this.options.now?.() ?? new Date()); }
  private async open() {
    if (this.closed) deny("account_budget_closed", 503);
    if (this.database) return this.database;
    this.opening ??= (async () => {
      await privateDirectory(this.options.directory);
      const file = path.join(this.options.directory, "dispatch.sqlite");
      try { const handle = await fs.open(file, "wx", 0o600); await handle.close(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || process.platform !== "win32" && (stat.mode & 0o077)) deny("account_budget_unsafe_store", 503);
      const db = new DatabaseSync(file, { allowExtension: false });
      try {
        db.exec("PRAGMA busy_timeout=1000; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE;");
        db.exec("BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS policy(id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>=0), max_calls INTEGER CHECK(max_calls>=0)); CREATE TABLE IF NOT EXISTS daily(day TEXT PRIMARY KEY, admitted INTEGER NOT NULL CHECK(admitted>=0)); CREATE TABLE IF NOT EXISTS tool_policy(id INTEGER PRIMARY KEY CHECK(id=1), max_calls INTEGER CHECK(max_calls>=0)); CREATE TABLE IF NOT EXISTS daily_tools(day TEXT PRIMARY KEY, admitted INTEGER NOT NULL CHECK(admitted>=0));");
        db.prepare("INSERT OR IGNORE INTO policy VALUES(1,?,0,NULL)").run(this.options.ownerId);
        if (db.prepare("SELECT owner FROM policy WHERE id=1").get()?.owner !== this.options.ownerId) deny("account_budget_owner_mismatch", 403);
        db.exec("INSERT OR IGNORE INTO tool_policy VALUES(1,NULL)");
        db.exec("COMMIT");
        if (this.closed) deny("account_budget_closed", 503);
        this.database = db;
        return db;
      } catch (error) { db.close(); throw error; }
    })();
    try { return await this.opening; }
    catch (error) { if (error instanceof AccountModelBudgetError) throw error; return deny("account_budget_store_unavailable", 503); }
    finally { this.opening = undefined; }
  }
  private read(db: DatabaseSync, day: string): AccountModelBudgetSnapshot {
    const policy = db.prepare("SELECT revision,max_calls FROM policy WHERE id=1 AND owner=?").get(this.options.ownerId);
    const parsed = z.object({ revision: z.number().int().nonnegative(), max_calls: limitSchema }).safeParse(policy);
    const admitted = db.prepare("SELECT admitted FROM daily WHERE day=?").get(day)?.admitted ?? 0;
    const tools = db.prepare("SELECT admitted FROM daily_tools WHERE day=?").get(day)?.admitted ?? 0;
    const toolLimit = limitSchema.safeParse(db.prepare("SELECT max_calls FROM tool_policy WHERE id=1").get()?.max_calls);
    if (!parsed.success || !toolLimit.success || typeof admitted !== "number" || !Number.isSafeInteger(admitted) || admitted < 0 || typeof tools !== "number" || !Number.isSafeInteger(tools) || tools < 0) deny("account_budget_invalid_store", 503);
    const { revision, max_calls: maxCallsPerDay } = parsed.data;
    return { day, revision, maxCallsPerDay, admittedCalls: admitted, remainingCalls: maxCallsPerDay === null ? null : Math.max(0, maxCallsPerDay - admitted),
      maxToolCallsPerDay: toolLimit.data, admittedToolCalls: tools, remainingToolCalls: toolLimit.data === null ? null : Math.max(0, toolLimit.data - tools) };
  }
  private transaction<T>(db: DatabaseSync, run: () => T): T {
    try { db.exec("BEGIN IMMEDIATE"); }
    catch { return deny("account_budget_store_unavailable", 503); }
    try { const result = run(); db.exec("COMMIT"); return result; }
    catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* no dispatch after a failed commit */ }
      if (error instanceof AccountModelBudgetError) throw error;
      return deny("account_budget_store_unavailable", 503);
    }
  }
  async snapshot(): Promise<AccountModelBudgetSnapshot> {
    const db = await this.open();
    return this.transaction(db, () => this.read(db, this.day()));
  }
  async setLimit(raw: z.input<typeof AccountModelBudgetCommand>, valid: () => Promise<boolean>) {
    const command = AccountModelBudgetCommand.parse(raw);
    if (!await valid()) deny("account_budget_access_invalid", 403);
    const db = await this.open();
    if (!await valid() || this.closed) deny("account_budget_access_invalid", 403);
    return this.transaction(db, () => {
      const day = this.day(), current = this.read(db, day);
      if (current.revision !== command.expectedRevision) deny("account_budget_revision_conflict");
      db.prepare("UPDATE policy SET max_calls=?, revision=revision+1 WHERE id=1").run(command.maxCallsPerDay);
      if (command.maxToolCallsPerDay !== undefined) db.prepare("UPDATE tool_policy SET max_calls=? WHERE id=1").run(command.maxToolCallsPerDay);
      return this.read(db, day);
    });
  }
  async reserve(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const db = await this.open();
    signal?.throwIfAborted();
    if (this.closed) deny("account_budget_closed", 503);
    this.transaction(db, () => {
      const day = this.day(), current = this.read(db, day);
      if (current.remainingCalls === 0) deny("account_model_budget_exhausted", 429);
      db.prepare("INSERT INTO daily(day,admitted) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET admitted=admitted+1").run(day);
      // No refund on an unknown outcome or crash; keep the account ceiling hard.
    });
  }
  /** Non-consuming preflight for a task's own reservation. The atomic reserve
   * above remains necessary because another namespace may claim the last slot. */
  async assertAvailable(): Promise<void> {
    if ((await this.snapshot()).remainingCalls === 0) deny("account_model_budget_exhausted", 429);
  }
  /** All three task-kernel namespaces share this admission counter. Domain
   * engines' non-kernel operations retain their own independent budgets. */
  async reserveTool(): Promise<void> {
    const db = await this.open();
    if (this.closed) deny("account_budget_closed", 503);
    this.transaction(db, () => {
      const day = this.day(), current = this.read(db, day);
      if (current.remainingToolCalls === 0) deny("account_tool_budget_exhausted", 429);
      db.prepare("INSERT INTO daily_tools(day,admitted) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET admitted=admitted+1").run(day);
    });
  }
  async close() {
    this.closed = true;
    await this.opening?.catch(() => undefined);
    this.database?.close();
    this.database = undefined;
  }
}
