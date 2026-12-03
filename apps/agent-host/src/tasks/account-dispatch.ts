import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { z } from "zod";
import { privateDirectory } from "../identity/private-json.js";
import { CareerTaskError } from "./evidence.js";

const nativePrepare = DatabaseSync.prototype.prepare;
const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const limitSchema = z.number().int().min(0).max(1_000_000).nullable();
const policyRowSchema = z.object({ revision: z.number().int().nonnegative(), max_calls: limitSchema });
const closingSlotsSchema = z.object({modelCalls:z.number().int().min(0).max(500),toolCalls:z.number().int().min(0).max(2000)}).strict();
const closingLeaseMs = 30_000;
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
  private readonly statements = new Map<string, StatementSync>();
  private opening?: Promise<DatabaseSync>;
  private closed = false;
  private cachedSnapshot?: { day: string; dataVersion: number; value: AccountModelBudgetSnapshot };
  constructor(private readonly options: { ownerId: string; directory: string; now?: () => Date }) {
    if (!options.ownerId || !path.isAbsolute(options.directory) || path.dirname(options.directory) === options.directory) deny("account_budget_invalid_store", 503);
  }
  private prep(db: DatabaseSync, sql: string): StatementSync {
    if (db.prepare !== nativePrepare) return db.prepare(sql);
    let stmt = this.statements.get(sql);
    if (!stmt) {
      stmt = db.prepare(sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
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
        db.exec("CREATE TABLE IF NOT EXISTS closing_holds(id TEXT PRIMARY KEY, day TEXT NOT NULL, model_slots INTEGER NOT NULL CHECK(model_slots>=0), tool_slots INTEGER NOT NULL CHECK(tool_slots>=0), expires_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS closing_holds_expires ON closing_holds(expires_at); CREATE INDEX IF NOT EXISTS closing_holds_day ON closing_holds(day, id);");
        db.prepare("INSERT OR IGNORE INTO policy VALUES(1,?,0,NULL)").run(this.options.ownerId);
        if (db.prepare("SELECT owner FROM policy WHERE id=1").get()?.owner !== this.options.ownerId) deny("account_budget_owner_mismatch", 403);
        db.exec("INSERT OR IGNORE INTO tool_policy VALUES(1,NULL)");
        db.exec("COMMIT");
        if (this.closed) deny("account_budget_closed", 503);
        this.database = db;
        return db;
      } catch (error) { this.statements.clear(); db.close(); throw error; }
    })();
    try { return await this.opening; }
    catch (error) { if (error instanceof AccountModelBudgetError) throw error; return deny("account_budget_store_unavailable", 503); }
    finally { this.opening = undefined; }
  }
  private read(db: DatabaseSync, day: string): AccountModelBudgetSnapshot {
    const policy = this.prep(db, "SELECT revision,max_calls FROM policy WHERE id=1 AND owner=?").get(this.options.ownerId);
    const parsed = policyRowSchema.safeParse(policy);
    const admitted = this.prep(db, "SELECT admitted FROM daily WHERE day=?").get(day)?.admitted ?? 0;
    const tools = this.prep(db, "SELECT admitted FROM daily_tools WHERE day=?").get(day)?.admitted ?? 0;
    const toolLimit = limitSchema.safeParse(this.prep(db, "SELECT max_calls FROM tool_policy WHERE id=1").get()?.max_calls);
    if (!parsed.success || !toolLimit.success || typeof admitted !== "number" || !Number.isSafeInteger(admitted) || admitted < 0 || typeof tools !== "number" || !Number.isSafeInteger(tools) || tools < 0) deny("account_budget_invalid_store", 503);
    const { revision, max_calls: maxCallsPerDay } = parsed.data;
    return { day, revision, maxCallsPerDay, admittedCalls: admitted, remainingCalls: maxCallsPerDay === null ? null : Math.max(0, maxCallsPerDay - admitted),
      maxToolCallsPerDay: toolLimit.data, admittedToolCalls: tools, remainingToolCalls: toolLimit.data === null ? null : Math.max(0, toolLimit.data - tools) };
  }
  private transaction<T>(db: DatabaseSync, run: () => T): T {
    try { db.exec("BEGIN IMMEDIATE"); }
    catch { return deny("account_budget_store_unavailable", 503); }
    try { const result = run(); db.exec("COMMIT"); this.cachedSnapshot = undefined; return result; }
    catch (error) {
      this.cachedSnapshot = undefined;
      try { db.exec("ROLLBACK"); } catch { /* no dispatch after a failed commit */ }
      if (error instanceof AccountModelBudgetError) throw error;
      return deny("account_budget_store_unavailable", 503);
    }
  }
  private readTransaction<T>(db: DatabaseSync, run: () => T): T {
    try { db.exec("BEGIN"); }
    catch { return deny("account_budget_store_unavailable", 503); }
    try { const result = run(); db.exec("COMMIT"); return result; }
    catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* ignore rollback error on read failure */ }
      if (error instanceof AccountModelBudgetError) throw error;
      return deny("account_budget_store_unavailable", 503);
    }
  }
  private nowMs(){return (this.options.now?.()??new Date()).getTime();}
  /** Holds are not usage. Only physical admission increments the daily counters.
   * Exclude the caller's own hold, while all other consumers see protected slots. */
  private availableSnapshot(db:DatabaseSync,day:string,id?:string):AccountModelBudgetSnapshot{
    const current=this.read(db,day), now=this.nowMs();
    this.prep(db,"DELETE FROM closing_holds WHERE expires_at<=?").run(now);
    const held=this.prep(db,"SELECT COALESCE(SUM(model_slots),0) AS models, COALESCE(SUM(tool_slots),0) AS tools FROM closing_holds WHERE day=? AND id<>?").get(day,id??"");
    const models=Number(held?.models??0),tools=Number(held?.tools??0);
    return {...current,remainingCalls:current.remainingCalls===null?null:Math.max(0,current.remainingCalls-models),remainingToolCalls:current.remainingToolCalls===null?null:Math.max(0,current.remainingToolCalls-tools)};
  }
  async available(id?:string):Promise<AccountModelBudgetSnapshot>{const db=await this.open();return this.transaction(db,()=>this.availableSnapshot(db,this.day(),id));}
  /** Atomically replace a run's short-lived closing reservation. Heartbeats
   * refresh it; expiry makes abandoned process holds recoverable without refunding sends. */
  async holdClosing(id:string,slots:z.infer<typeof closingSlotsSchema>):Promise<void>{
    if(!id||id.length>300)deny("account_budget_invalid_reservation",422);
    const wanted=closingSlotsSchema.parse(slots),db=await this.open();
    this.transaction(db,()=>{const day=this.day(),current=this.availableSnapshot(db,day,id);
      if(current.remainingCalls!==null&&current.remainingCalls<wanted.modelCalls)deny("account_model_budget_exhausted",429);
      if(current.remainingToolCalls!==null&&current.remainingToolCalls<wanted.toolCalls)deny("account_tool_budget_exhausted",429);
      this.prep(db,"INSERT INTO closing_holds VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET day=excluded.day,model_slots=excluded.model_slots,tool_slots=excluded.tool_slots,expires_at=excluded.expires_at").run(id,day,wanted.modelCalls,wanted.toolCalls,this.nowMs()+closingLeaseMs);
    });
  }
  async refreshClosing(id:string):Promise<void>{const db=await this.open();this.transaction(db,()=>{const now=this.nowMs();this.prep(db,"UPDATE closing_holds SET expires_at=? WHERE id=? AND day=? AND expires_at>?").run(now+closingLeaseMs,id,this.day(),now);});}
  async releaseClosing(id:string):Promise<void>{const db=await this.open();this.transaction(db,()=>{this.prep(db,"DELETE FROM closing_holds WHERE id=?").run(id);});}
  async snapshot(): Promise<AccountModelBudgetSnapshot> {
    const db = await this.open();
    const day = this.day();
    const dataVersion = Number(this.prep(db, "PRAGMA data_version").get()?.data_version ?? -1);
    if (
      this.cachedSnapshot &&
      this.cachedSnapshot.day === day &&
      this.cachedSnapshot.dataVersion === dataVersion
    ) {
      return { ...this.cachedSnapshot.value };
    }
    const value = this.readTransaction(db, () => this.read(db, day));
    this.cachedSnapshot = { day, dataVersion, value };
    return { ...value };
  }
  async setLimit(raw: z.input<typeof AccountModelBudgetCommand>, valid: () => Promise<boolean>) {
    const command = AccountModelBudgetCommand.parse(raw);
    if (!await valid()) deny("account_budget_access_invalid", 403);
    const db = await this.open();
    if (!await valid() || this.closed) deny("account_budget_access_invalid", 403);
    return this.transaction(db, () => {
      const day = this.day(), current = this.read(db, day);
      if (current.revision !== command.expectedRevision) deny("account_budget_revision_conflict");
      this.prep(db, "UPDATE policy SET max_calls=?, revision=revision+1 WHERE id=1").run(command.maxCallsPerDay);
      if (command.maxToolCallsPerDay !== undefined) this.prep(db, "UPDATE tool_policy SET max_calls=? WHERE id=1").run(command.maxToolCallsPerDay);
      return this.read(db, day);
    });
  }
  async reserve(signal?: AbortSignal, closingId?:string): Promise<void> {
    signal?.throwIfAborted();
    const db = await this.open();
    signal?.throwIfAborted();
    if (this.closed) deny("account_budget_closed", 503);
    this.transaction(db, () => {
      const day = this.day(), current = this.availableSnapshot(db, day, closingId);
      if (current.remainingCalls === 0) deny("account_model_budget_exhausted", 429);
      this.prep(db, "INSERT INTO daily(day,admitted) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET admitted=admitted+1").run(day);
      if(closingId)this.prep(db,"UPDATE closing_holds SET model_slots=MAX(0,model_slots-1) WHERE id=? AND day=?").run(closingId,day);
      // No refund on an unknown outcome or crash; keep the account ceiling hard.
    });
  }
  /** Non-consuming preflight for a task's own reservation. The atomic reserve
   * above remains necessary because another namespace may claim the last slot. */
  async assertAvailable(closingId?:string): Promise<void> {
    if ((await this.available(closingId)).remainingCalls === 0) deny("account_model_budget_exhausted", 429);
  }
  /** All three task-kernel namespaces share this admission counter. Domain
   * engines' non-kernel operations retain their own independent budgets. */
  async reserveTool(closingId?:string): Promise<void> {
    const db = await this.open();
    if (this.closed) deny("account_budget_closed", 503);
    this.transaction(db, () => {
      const day = this.day(), current = this.availableSnapshot(db, day, closingId);
      if (current.remainingToolCalls === 0) deny("account_tool_budget_exhausted", 429);
      this.prep(db, "INSERT INTO daily_tools(day,admitted) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET admitted=admitted+1").run(day);
      if(closingId)this.prep(db,"UPDATE closing_holds SET tool_slots=MAX(0,tool_slots-1) WHERE id=? AND day=?").run(closingId,day);
    });
  }
  async close() {
    this.closed = true;
    this.cachedSnapshot = undefined;
    await this.opening?.catch(() => undefined);
    this.statements.clear();
    this.database?.close();
    this.database = undefined;
  }
}
