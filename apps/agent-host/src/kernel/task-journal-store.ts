import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { isCareerTask, type AgentTask, type AgentTaskSummary } from "@better-me/agent-contracts";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { CareerTaskError } from "../tasks/evidence.js";
import type { AnyStore } from "./kernel-helpers.js";
import { TaskArchiveIndex, sameTaskFile, statTaskFile, type TaskFileMetadata } from "./task-archive-index.js";
import { instrumentSqliteStatement } from "../telemetry.js";

const nativePrepare = DatabaseSync.prototype.prepare;
export type TaskStorageMode="sqlite"|"legacy-json";
const fail=(code:string,status=503):never=>{throw new CareerTaskError(code,status);};
const sha=(value:string)=>createHash("sha256").update(value).digest("hex");
const rootId=(task:AgentTask)=>task.rootTaskId??task.id;
export const summarizeTask=(task:AgentTask):AgentTaskSummary=>{const kind=task.kind??"resume_tailor";return {id:task.id,kind,title:isCareerTask(task)?task.job.title.slice(0,160):kind,status:task.status,updatedAt:task.updatedAt};};
type Row={id:string;root_id:string;parent_id:string|null;scope_key:string|null;payload_hash:string;mirror_hash:string|null;pending:number};
type Heartbeat={id:string;payload_hash:string;run_generation:number;revision:number;active_ms:number;last_active_at:number};
type CacheEntry={hash:string;store:AnyStore;bytes:number};

/** The owner writer lease is held by the caller. A new namespace is migrated
 * once: identity, history, usage and checkpoint are one SQLite snapshot. The
 * original JSON is retained as a compatibility export, not a second ledger.
 * The durable pending flag handles a crash between commit and export. */
export class TaskJournalStore {
  private readonly legacy:TaskArchiveIndex;
  private db?:DatabaseSync;
  private readonly statements=new Map<string,StatementSync>();
  private directoryStamp?:string;
  private legacyChecked=false;
  private readonly mirrors=new Map<string,TaskFileMetadata>();
  private readonly cache=new Map<string,CacheEntry>();
  private cacheBytes=0;
  private readonly legacyCache=new Map<string,TaskFileMetadata&{store:AnyStore}>();
  constructor(private readonly directory:string,private readonly ownerId:string,private readonly validate:(id:string,raw:unknown)=>AnyStore,readonly mode:TaskStorageMode="sqlite"){
    this.legacy=new TaskArchiveIndex(directory,ownerId,async id=>{const value=await this.readLegacy(id);if(!value)fail("task_archive_missing");return value!.task;});
  }
  private prep(db:DatabaseSync,sql:string):StatementSync{
    if(db.prepare!==nativePrepare)return db.prepare(sql);
    let stmt=this.statements.get(sql);
    if(!stmt){stmt=instrumentSqliteStatement(db.prepare(sql),sql);this.statements.set(sql,stmt);}
    return stmt;
  }
  private file(id:string){if(!/^ct_[a-f0-9]{32}$/.test(id))fail("task_not_found",404);return path.join(this.directory,id+".json");}
  private databaseFile(){return path.join(this.directory,"task-journal-v1","journal.sqlite");}
  private authorityFile(){return path.join(this.directory,"task-journal-authority-v1.json");}
  private async readLegacy(id:string){const raw=await readPrivateJson(this.file(id));return raw===undefined?undefined:this.validate(id,raw);}
  private rememberMirror(id: string, meta: TaskFileMetadata) {
    this.mirrors.delete(id);
    this.mirrors.set(id, meta);
    while (this.mirrors.size > 1024) {
      const oldest = this.mirrors.keys().next().value;
      if (oldest === undefined) break;
      this.mirrors.delete(oldest);
    }
  }
  private rememberLegacyCache(id: string, entry: TaskFileMetadata & { store: AnyStore }) {
    this.legacyCache.delete(id);
    this.legacyCache.set(id, entry);
    while (this.legacyCache.size > 1024) {
      const oldest = this.legacyCache.keys().next().value;
      if (oldest === undefined) break;
      this.legacyCache.delete(oldest);
    }
  }
  private payload(store:AnyStore){const json=JSON.stringify(store),bytes=Buffer.byteLength(json);if(bytes>16*1024*1024)fail("task_storage_budget",413);return {json,bytes,hash:sha(json)};}
  private remember(id:string,hash:string,store:AnyStore,bytes:number){
    const old=this.cache.get(id);if(old){this.cacheBytes-=old.bytes;this.cache.delete(id);}
    const limit=32*1024*1024;if(bytes>limit)return;
    this.cache.set(id,{hash,store:structuredClone(store),bytes});this.cacheBytes+=bytes;
    while(this.cache.size>128||this.cacheBytes>limit){const key=this.cache.keys().next().value!;this.cacheBytes-=this.cache.get(key)!.bytes;this.cache.delete(key);}
  }
  private row(db:DatabaseSync,id:string){return this.prep(db,"SELECT id,root_id,parent_id,scope_key,payload_hash,mirror_hash,pending FROM task_journal WHERE id=?").get(id) as Row|undefined;}
  private verifyIdentity(row:Row,task:AgentTask){if(row.id!==task.id||row.root_id!==rootId(task)||row.parent_id!==(task.parentTaskId??null)||row.scope_key!==(task.rootScopeKey??null))fail("invalid_task_lineage");}
  private decode(db:DatabaseSync,row:Row){
    const cached=this.cache.get(row.id);if(cached?.hash===row.payload_hash){this.verifyIdentity(row,cached.store.task);this.cache.delete(row.id);this.cache.set(row.id,cached);return structuredClone(cached.store);}
    // A warm lease/read only needs the committed hash and identity. Avoid
    // repeatedly copying a potentially multi-MiB payload from SQLite to JS.
    const payload=this.prep(db,"SELECT payload FROM task_journal WHERE id=? AND payload_hash=?").get(row.id,row.payload_hash)?.payload;
    if(typeof payload!=="string"||sha(payload)!==row.payload_hash)fail("invalid_task_journal");
    const store=this.validate(row.id,JSON.parse(payload as string));this.verifyIdentity(row,store.task);this.remember(row.id,row.payload_hash,store,Buffer.byteLength(payload as string));return store;
  }
  /** Activity-only deltas share the authoritative DB and reference the exact
   * committed checkpoint. They cannot introduce a model/tool receipt, change
   * a public revision or move a task to another run. */
  private applyHeartbeat(db:DatabaseSync,row:Row,store:AnyStore){
    const lease=this.prep(db,"SELECT id,payload_hash,run_generation,revision,active_ms,last_active_at FROM task_heartbeat WHERE id=?").get(row.id) as Heartbeat|undefined;
    if(!lease)return store;
    if(row.pending||lease.payload_hash!==row.payload_hash||lease.run_generation!==store.runGeneration||lease.revision!==store.task.revision||store.task.status!=="running"||store.lastActiveAt===undefined||!Number.isSafeInteger(lease.active_ms)||lease.active_ms<store.task.usage.activeMs||lease.active_ms>store.task.budget.maxActiveMs||!Number.isSafeInteger(lease.last_active_at)||lease.last_active_at<0)fail("invalid_task_heartbeat");
    store.task.usage.activeMs=lease.active_ms;store.lastActiveAt=lease.last_active_at;return store;
  }
  private put(db:DatabaseSync,store:AnyStore,payload:string,payloadHash:string,mirrorHash:string|null,pending:number){
    const t=store.task,summary=summarizeTask(t);
    this.prep(db,"INSERT INTO task_journal(id,root_id,parent_id,scope_key,payload,payload_hash,mirror_hash,pending,kind,title,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,payload_hash=excluded.payload_hash,mirror_hash=excluded.mirror_hash,pending=excluded.pending,kind=excluded.kind,title=excluded.title,status=excluded.status,updated_at=excluded.updated_at").run(t.id,rootId(t),t.parentTaskId??null,t.rootScopeKey??null,payload,payloadHash,mirrorHash,pending,summary.kind,summary.title,summary.status,summary.updatedAt);
  }
  private transact(db:DatabaseSync,fn:()=>void){db.exec("BEGIN IMMEDIATE");try{fn();db.exec("COMMIT");}catch(error){try{db.exec("ROLLBACK");}catch{fail("task_journal_transaction_rollback_failed");}throw error;}}
  private async stamp(){const st=await fs.lstat(this.directory,{bigint:true});if(!st.isDirectory()||st.isSymbolicLink())fail("unsafe_private_directory");return `${st.ino}:${st.mtimeNs}:${st.ctimeNs}`;}
  private async checkNamespace(db:DatabaseSync){
    const before=await this.stamp();if(before===this.directoryStamp)return;
    // An older executable may have created a new charged child after a
    // downgrade. Never ignore it and thereby refund the original root.
    const known=new Set(this.prep(db,"SELECT id FROM task_journal").all().map(row=>String(row.id)));
    for(const filename of await fs.readdir(this.directory))if(/^ct_[a-f0-9]{32}\.json$/.test(filename)&&!known.has(filename.slice(0,-5)))fail("task_archive_mirror_diverged");
    if(await this.stamp()!==before)fail("task_archive_changed_during_index");this.directoryStamp=before;
  }

  private async publishMirror(db:DatabaseSync,row:Row,store:AnyStore):Promise<TaskFileMetadata>{
    const filename=this.file(row.id),meta=await statTaskFile(filename);
    const known=this.mirrors.get(row.id);
    if(!row.pending&&sameTaskFile(known,meta))return meta!;
    let hash:string|null;
    if(row.pending&&row.mirror_hash!==null&&meta&&sameTaskFile(known,meta)){
      hash=row.mirror_hash;
    }else{
      const current=await readPrivateJson(filename);
      hash=current===undefined?null:sha(JSON.stringify(current));
    }
    // A cleanly exported mirror altered by an older client (or by hand) must
    // never silently replace or be overwritten by the authoritative journal.
    if(hash!==null&&hash!==row.payload_hash&&(!row.pending||hash!==row.mirror_hash))fail("task_archive_mirror_diverged");
    const written=hash!==row.payload_hash;if(written)await writePrivateJson(filename,store);
    const after=await statTaskFile(filename);if(!after)fail("unsafe_private_task_archive");
    if(row.pending||row.mirror_hash!==row.payload_hash)this.prep(db,"UPDATE task_journal SET mirror_hash=payload_hash,pending=0 WHERE id=? AND payload_hash=?").run(row.id,row.payload_hash);
    this.rememberMirror(row.id,after!);if(written)this.directoryStamp=await this.stamp();return after!;
  }

  private async initialize(){
    if(this.db)return this.db;
    const filename=this.databaseFile(),authority=await readPrivateJson(this.authorityFile()),marker={schema:2,ownerId:this.ownerId,storage:"sqlite"};
    if(authority!==undefined){
      if(!authority||typeof authority!=="object"||![1,2].includes((authority as typeof marker).schema)||(authority as typeof marker).ownerId!==this.ownerId||(authority as typeof marker).storage!=="sqlite")fail("invalid_private_task");
      // The activation marker lives outside the DB folder. A missing or reset
      // authoritative DB must not become an implicit import of stale mirrors.
      try{await fs.lstat(filename);}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")fail("task_journal_missing");throw error;}
      await privateDirectory(path.dirname(filename));
    }else{
      await privateDirectory(path.dirname(filename));
      try{const handle=await fs.open(filename,"wx",0o600);await handle.close();}catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;}
    }
    const stat=await fs.lstat(filename);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||(process.platform!=="win32"&&(stat.mode&0o077)!==0))fail("unsafe_task_journal");
    const db=new DatabaseSync(filename,{allowExtension:false});
    try{
      // Activated journals must not silently create an empty replacement for
      // a missing authority table, even if the database file itself exists.
      if(authority!==undefined){const required=(authority as typeof marker).schema===2?["journal_meta","task_journal","task_heartbeat"]:["journal_meta","task_journal"];
        const table=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?");for(const name of required)if(!table.get(name))fail("task_journal_missing");}
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS journal_meta(id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT NOT NULL,ready INTEGER NOT NULL CHECK(ready IN (0,1))); CREATE TABLE IF NOT EXISTS task_journal(id TEXT PRIMARY KEY,root_id TEXT NOT NULL,parent_id TEXT,scope_key TEXT,payload TEXT NOT NULL,payload_hash TEXT NOT NULL,mirror_hash TEXT,pending INTEGER NOT NULL CHECK(pending IN (0,1)),kind TEXT NOT NULL,title TEXT NOT NULL,status TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS task_journal_root ON task_journal(root_id); CREATE INDEX IF NOT EXISTS task_journal_scope ON task_journal(scope_key); CREATE INDEX IF NOT EXISTS task_journal_pending ON task_journal(pending); CREATE INDEX IF NOT EXISTS task_journal_summary ON task_journal(id,kind,title,status,updated_at);");
      db.exec("CREATE INDEX IF NOT EXISTS task_journal_runs ON task_journal(updated_at DESC,id,kind,title,status)");
      db.function("task_lower", { deterministic: true, directOnly: true }, value => String(value).toLowerCase());
      db.exec("CREATE INDEX IF NOT EXISTS task_journal_workspace_kind ON task_journal(kind,json_extract(payload,'$.task.workspaceKey'))");
      db.exec("CREATE INDEX IF NOT EXISTS task_journal_workspace ON task_journal(json_extract(payload,'$.task.workspaceKey'),kind)");
      db.prepare("INSERT OR IGNORE INTO journal_meta VALUES(1,?,0)").run(this.ownerId);
      const state=db.prepare("SELECT owner,ready FROM journal_meta WHERE id=1").get();if(state?.owner!==this.ownerId)fail("invalid_private_task");
      // The schema marker prevents a snapshot-only executable from ignoring
      // committed activity deltas. Do not recreate a missing delta table in
      // an already activated namespace: doing so could silently refund time.
      const hotSchema=(authority as typeof marker|undefined)?.schema===2;
      db.exec("CREATE TABLE IF NOT EXISTS task_heartbeat(id TEXT PRIMARY KEY,payload_hash TEXT NOT NULL,run_generation INTEGER NOT NULL,revision INTEGER NOT NULL,active_ms INTEGER NOT NULL,last_active_at INTEGER NOT NULL)");
      if(!hotSchema&&db.prepare("SELECT id FROM task_heartbeat LIMIT 1").get())fail("invalid_task_heartbeat");
      if(state!.ready!==1){
        if(authority!==undefined)fail("task_journal_missing");
        const ids=await this.legacy.ids();let bytes=0n;
        for(const id of ids){const meta=await statTaskFile(this.file(id));if(!meta)fail("task_archive_missing");bytes+=meta!.size;}
        const disk=await fs.statfs(this.directory,{bigint:true});if(disk.bavail*disk.bsize<bytes*2n+16n*1024n*1024n)fail("task_journal_insufficient_space");
        // All legacy records and the activation marker commit together. No
        // operation can see this connection before migration has completed.
        db.exec("BEGIN IMMEDIATE");
        try{
          for(const id of ids){const before=await statTaskFile(this.file(id)),store=await this.readLegacy(id);if(!store)fail("task_archive_missing");
            const after=await statTaskFile(this.file(id));if(!sameTaskFile(before,after))fail("task_archive_changed_during_index");
            const {json,hash}=this.payload(store!);this.put(db,store!,json,hash,hash,0);this.rememberMirror(id,after!);
          }
          db.prepare("UPDATE journal_meta SET ready=1 WHERE id=1").run();db.exec("COMMIT");
        }catch(error){try{db.exec("ROLLBACK");}catch{/* preserve the original failure */}throw error;}
      }
      if(!hotSchema)await writePrivateJson(this.authorityFile(),marker);
      this.legacy.close();
      await this.checkNamespace(db);
      for(const {id} of this.prep(db,"SELECT id FROM task_journal WHERE pending=1").all()){const row=this.row(db,String(id))!;await this.publishMirror(db,row,this.decode(db,row));}
      // After an unclean exit, fold committed leases before exposing any
      // snapshot. The normal pending-mirror protocol covers a second failure
      // between folding and the compatibility export.
      for(const {id} of this.prep(db,"SELECT id FROM task_heartbeat").all()){
        const row=this.row(db,String(id));if(!row)fail("invalid_task_heartbeat");
        const base=this.decode(db,row!);await this.publishMirror(db,row!,base);const store=this.applyHeartbeat(db,row!,base),{json,bytes,hash}=this.payload(store);
        this.transact(db,()=>{this.put(db,store,json,hash,row!.payload_hash,1);this.prep(db,"DELETE FROM task_heartbeat WHERE id=?").run(row!.id);});
        this.remember(String(id),hash,store,bytes);await this.publishMirror(db,this.row(db,String(id))!,store);
      }
      this.db=db;return db;
    }catch(error){this.statements.clear();db.close();this.legacy.close();this.directoryStamp=undefined;this.mirrors.clear();this.cache.clear();this.cacheBytes=0;throw error;}
  }
  private async checkLegacy(){if(this.legacyChecked)return;for(const filename of [this.authorityFile(),this.databaseFile()]){try{await fs.lstat(filename);fail("task_journal_already_present");}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}}this.legacyChecked=true;}

  async read(id:string):Promise<AnyStore|undefined>{
    if(this.mode==="legacy-json"){
      await this.checkLegacy();await this.legacy.refresh();const meta=await statTaskFile(this.file(id)),cached=this.legacyCache.get(id);
      if(cached&&sameTaskFile(cached,meta)){this.rememberLegacyCache(id,cached);const store=structuredClone(cached.store);this.legacy.observe(store.task,meta);return store;}
      this.legacyCache.delete(id);const store=await this.readLegacy(id);if(!store){if(this.legacy.known(id))fail("task_archive_missing");return undefined;}
      this.legacy.observe(store.task,meta);if(meta)this.rememberLegacyCache(id,{...meta,store:structuredClone(store)});return store;
    }
    const db=await this.initialize();await this.checkNamespace(db);const row=this.row(db,id);if(!row)return undefined;
    const store=this.decode(db,row);await this.publishMirror(db,row,store);return this.applyHeartbeat(db,row,store);
  }
  /** Only the two lease fields are persisted here. Full checkpoints and all
   * dispatch admissions continue to synchronously export their exact JSON. */
  async heartbeat(store:AnyStore):Promise<void>{
    if(this.mode==="legacy-json"){await this.write(store);return;}
    const db=await this.initialize();await this.checkNamespace(db);const row=this.row(db,store.task.id);if(!row)fail("task_not_found",404);
    const base=this.decode(db,row!);await this.publishMirror(db,row!,base);const previous=this.applyHeartbeat(db,row!,base);
    const time=store.lastActiveAt,active=store.task.usage.activeMs;
    if(previous.task.status!=="running"||store.task.status!=="running"||store.runGeneration!==previous.runGeneration||store.task.revision!==previous.task.revision||store.task.usage.modelCalls!==previous.task.usage.modelCalls||store.task.usage.toolCalls!==previous.task.usage.toolCalls||previous.lastActiveAt===undefined||time===undefined||!Number.isSafeInteger(time)||time<0||!Number.isSafeInteger(active)||active<previous.task.usage.activeMs||active>previous.task.budget.maxActiveMs)fail("invalid_task_heartbeat");
    this.transact(db,()=>{this.prep(db,"INSERT INTO task_heartbeat(id,payload_hash,run_generation,revision,active_ms,last_active_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET active_ms=excluded.active_ms,last_active_at=excluded.last_active_at").run(row!.id,row!.payload_hash,store.runGeneration,store.task.revision,active,time!);});
  }
  async write(store:AnyStore):Promise<TaskFileMetadata|null>{
    const id=store.task.id,filename=this.file(id);
    if(this.mode==="legacy-json"){
      await this.checkLegacy();await this.legacy.prepareWrite(store.task);this.legacyCache.delete(id);await writePrivateJson(filename,store);
      const meta=await statTaskFile(filename);await this.legacy.published(store.task,meta);if(meta)this.rememberLegacyCache(id,{...meta,store:structuredClone(store)});return meta;
    }
    const db=await this.initialize();await this.checkNamespace(db);const previous=this.row(db,id);
    if(previous){const old=this.decode(db,previous);this.verifyIdentity(previous,store.task);await this.publishMirror(db,previous,old);this.applyHeartbeat(db,previous,old);
      if(store.inputHash!==old.inputHash||store.runGeneration<old.runGeneration||store.task.revision<old.task.revision||store.task.usage.modelCalls<old.task.usage.modelCalls||store.task.usage.toolCalls<old.task.usage.toolCalls||store.task.usage.activeMs<old.task.usage.activeMs)fail("task_journal_regression");
    }else if(await readPrivateJson(filename)!==undefined)fail("task_archive_mirror_diverged");
    this.validate(id,store);
    const {json,bytes,hash}=this.payload(store);this.transact(db,()=>{this.put(db,store,json,hash,previous?.payload_hash??null,1);this.prep(db,"DELETE FROM task_heartbeat WHERE id=?").run(id);});
    this.remember(id,hash,store,bytes);
    return this.publishMirror(db,this.row(db,id)!,store);
  }
  private async queryDb(){const db=await this.initialize();await this.checkNamespace(db);return db;}
  /** A view hint only, under the writer lease. Cold, running or recoverable
   * siblings must follow the regular read/repair path. Never cache evidence. */
  async settledChatRevision(root: string): Promise<string | undefined> {
    if (this.mode === "legacy-json") return;
    const db = await this.queryDb();
    const rows = this.prep(db, `SELECT j.id,j.root_id,j.parent_id,j.scope_key,j.payload_hash,j.mirror_hash,j.pending,
      h.id AS heartbeat FROM task_journal j LEFT JOIN task_heartbeat h ON h.id=j.id
      WHERE j.root_id=? ORDER BY j.id LIMIT 129`).all(root) as (Row & { heartbeat: string | null })[];
    if (rows.length < 2 || rows.length > 128) return;
    for (const row of rows) {
      const entry = this.cache.get(row.id);
      if (!entry || entry.hash !== row.payload_hash || row.pending || row.mirror_hash !== entry.hash ||
          row.heartbeat !== null || entry.store.task.kind !== "free_chat" ||
          entry.store.task.status === "running" || entry.store.lastActiveAt !== undefined) return;
      this.verifyIdentity(row, entry.store.task);
    }
    const intact = await Promise.all(rows.map(async row =>
      sameTaskFile(this.mirrors.get(row.id), await statTaskFile(this.file(row.id)))));
    if (intact.every(Boolean)) return sha(JSON.stringify(rows.map(row => [row.id, row.payload_hash])));
  }
  async members(id:string){if(this.mode==="legacy-json"){await this.checkLegacy();return this.legacy.members(id);}const db=await this.queryDb();return this.prep(db,"SELECT id FROM task_journal WHERE root_id=? ORDER BY id").all(id).map(row=>String(row.id));}
  async ids(){if(this.mode==="legacy-json"){await this.checkLegacy();return this.legacy.ids();}const db=await this.queryDb();return this.prep(db,"SELECT id FROM task_journal ORDER BY id").all().map(row=>String(row.id));}
  async careerIds(){
    if(this.mode==="legacy-json")return this.ids();
    const db=await this.queryDb();
    return this.prep(db,"SELECT id FROM task_journal WHERE kind IN ('resume_tailor','interview_prep','application_strategy') ORDER BY id").all().map(row=>String(row.id));
  }
  // Seed only the current writer's detached memo. A changed payload, pending
  // export, recovery or heartbeat must go through the regular read/repair path.
  async warmInvestigationProjects(ids: string[], memo: Map<string, AnyStore>) {
    if (this.mode !== "sqlite" || !ids.length) return;
    const db = await this.queryDb();
    const rows = this.prep(db, `SELECT j.id,j.root_id,j.parent_id,j.scope_key,j.payload_hash,j.mirror_hash,j.pending
      FROM task_journal j WHERE j.id IN (SELECT value FROM json_each(?))
      AND j.kind='project_understanding' AND j.pending=0
      AND NOT EXISTS (SELECT 1 FROM task_heartbeat h WHERE h.id=j.id)`).all(JSON.stringify(ids)) as Row[];
    await Promise.all(rows.map(async row => {
      const entry = this.cache.get(row.id);
      if (!entry || entry.hash !== row.payload_hash || row.mirror_hash !== entry.hash ||
          entry.store.task.kind !== "project_understanding" || entry.store.task.status === "running" ||
          entry.store.lastActiveAt !== undefined || entry.store.lastTracedSequence === undefined) return;
      this.verifyIdentity(row, entry.store.task);
      if (sameTaskFile(this.mirrors.get(row.id), await statTaskFile(this.file(row.id)))) {
        memo.set(row.id, structuredClone(entry.store));
      }
    }));
  }

  async investigationCandidates(workspaceKey: string, rootScopeKey: string): Promise<string[]> {
    if (this.mode === "legacy-json") return this.ids();
    const db = await this.queryDb();
    // Each side can use its own index. A task in both sets must appear only once.
    return this.prep(db, `SELECT id FROM task_journal WHERE kind='project_understanding' AND json_extract(payload,'$.task.workspaceKey')=?
      UNION SELECT id FROM task_journal WHERE kind='project_understanding' AND scope_key=? ORDER BY id`)
      .all(workspaceKey, rootScopeKey).map(row => String(row.id));
  }
  async matchingWorkspace(kind?: string, workspaceKey?: string) {
    if (this.mode === "legacy-json") return this.ids();
    const db = await this.queryDb();
    if (kind !== undefined && workspaceKey !== undefined) {
      return this.prep(db, "SELECT id FROM task_journal WHERE kind=? AND json_extract(payload,'$.task.workspaceKey')=? ORDER BY id")
        .all(kind, workspaceKey).map(row => String(row.id));
    }
    if (kind !== undefined) {
      return this.prep(db, "SELECT id FROM task_journal WHERE kind=? ORDER BY id")
        .all(kind).map(row => String(row.id));
    }
    if (workspaceKey !== undefined) {
      return this.prep(db, "SELECT id FROM task_journal WHERE json_extract(payload,'$.task.workspaceKey')=? ORDER BY id")
        .all(workspaceKey).map(row => String(row.id));
    }
    return this.ids();
  }
  async matchingBaseScope(baseScopeKey: string): Promise<string[]> {
    if (this.mode === "legacy-json") return this.ids();
    const db = await this.queryDb();
    return this.prep(db, "SELECT id FROM task_journal WHERE scope_key = ? OR (scope_key >= ? AND scope_key < ?) ORDER BY id")
      .all(baseScopeKey, `${baseScopeKey}:session:`, `${baseScopeKey}:session;`)
      .map(row => String(row.id));
  }
  async scoped(scope:string){if(this.mode==="legacy-json"){await this.checkLegacy();return this.legacy.scoped(scope);}const db=await this.queryDb();return this.prep(db,"SELECT id FROM task_journal WHERE scope_key=? ORDER BY id").all(scope).map(row=>String(row.id));}
  async legacyRoots(){if(this.mode==="legacy-json"){await this.checkLegacy();return this.legacy.legacyRoots();}const db=await this.queryDb();return this.prep(db,"SELECT id FROM task_journal WHERE root_id=id AND parent_id IS NULL AND scope_key IS NULL ORDER BY id").all().map(row=>String(row.id));}
  /** Warm summary reads only compact committed rows, without acquiring the
   * asynchronous task queue or reading the private snapshot bodies. */
  summaryRows():AgentTaskSummary[]|undefined{return this.db?this.prep(this.db,"SELECT id,kind,title,status,updated_at AS updatedAt FROM task_journal").all() as AgentTaskSummary[]:undefined;}
  /** Keep paging and filtering in the covering index. Only active owner leases
   * distinguish a running task from an interrupted journal after restart. */
  summaryPage(offset: number, needle: string, state: string, live: string[]) {
    const db = this.db;
    if (!db) return;
    const predicates: string[] = [], args: string[] = [];
    if (state === "active") {
      predicates.push("status='running' AND id IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify(live));
    } else if (state === "attention") {
      predicates.push(`(status IN ('failed','paused','interrupted','budget_exhausted','awaiting_review','awaiting_answer')
        OR (status='running' AND id NOT IN (SELECT value FROM json_each(?))))`);
      args.push(JSON.stringify(live));
    }
    if (needle) {
      // IDs and kinds are canonical lowercase ASCII. Titles may contain Unicode.
      predicates.push("(instr(id,?) OR instr(kind,?) OR instr(task_lower(title),?))");
      args.push(needle, needle, needle);
    }
    const where = predicates.length ? " WHERE " + predicates.join(" AND ") : "";
    const total = Number(this.prep(db, "SELECT count(*) AS total FROM task_journal" + where).get(...args)!.total);
    const tasks = this.prep(db, "SELECT id,kind,title,status,updated_at AS updatedAt FROM task_journal" + where +
      " ORDER BY updated_at DESC,id LIMIT 50 OFFSET ?").all(...args, offset) as AgentTaskSummary[];
    const active = new Set(live);
    for (const task of tasks) if (task.status === "running" && !active.has(task.id)) task.status = "interrupted";
    return { total, tasks };
  }
  async prepareSummary(){if(this.mode==="sqlite")await this.initialize();else await this.checkLegacy();}
  close(){this.statements.clear();this.db?.close();this.db=undefined;this.directoryStamp=undefined;this.legacy.close();this.mirrors.clear();this.cache.clear();this.cacheBytes=0;this.legacyCache.clear();}
}
