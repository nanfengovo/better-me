import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentTask } from "@better-me/agent-contracts";
import { privateDirectory } from "../identity/private-json.js";
import { CareerTaskError } from "../tasks/evidence.js";

export type TaskFileMetadata = { ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };
export function sameTaskFile(a: TaskFileMetadata | null | undefined, b: TaskFileMetadata | null | undefined): boolean {
  return !!a && !!b && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
export async function statTaskFile(filename:string):Promise<TaskFileMetadata|null>{
  try{
    const st=await fs.lstat(filename,{bigint:true});
    return st.isFile()&&!st.isSymbolicLink()&&st.nlink===1n&&st.size<=16n*1024n*1024n
      &&(process.platform==="win32"||(st.mode&0o077n)===0n)
      ?{ino:st.ino,size:st.size,mtimeNs:st.mtimeNs,ctimeNs:st.ctimeNs}:null;
  }catch{return null;}
}

const fail=(code:string):never=>{throw new CareerTaskError(code,503);};
const archiveName=/^ct_[a-f0-9]{32}\.json$/;
type Identity={id:string;root_id:string;parent_id:string|null;scope_key:string|null};
const identity=(task:AgentTask):Identity=>({id:task.id,root_id:task.rootTaskId??task.id,parent_id:task.parentTaskId??null,scope_key:task.rootScopeKey??null});

/** Derived catalog only. The original immutable lineage and charged usage are
 * still validated from private JSON; the catalog never grants or spends budget.
 * All calls run under the kernel's existing owner writer lease. SQLite lives in
 * a subdirectory so its own transactions cannot invalidate the archive stamp. */
export class TaskArchiveIndex {
  private db?:DatabaseSync;
  private directoryStamp?:string;
  private readonly signatures=new Map<string,TaskFileMetadata>();
  constructor(private readonly directory:string,private readonly ownerId:string,private readonly readArchive:(id:string)=>Promise<AgentTask>){ }

  private async open(){
    if(this.db)return this.db;
    const folder=path.join(this.directory,"task-index-v1");await privateDirectory(folder);
    const filename=path.join(folder,"index.sqlite");
    try{const handle=await fs.open(filename,"wx",0o600);await handle.close();}catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;}
    const st=await fs.lstat(filename);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||process.platform!=="win32"&&(st.mode&0o077)!==0)fail("unsafe_task_index");
    const db=new DatabaseSync(filename,{allowExtension:false});
    try{
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS catalog_owner(id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT NOT NULL); CREATE TABLE IF NOT EXISTS task_identity(id TEXT PRIMARY KEY,root_id TEXT NOT NULL,parent_id TEXT,scope_key TEXT); CREATE INDEX IF NOT EXISTS task_identity_root ON task_identity(root_id); CREATE INDEX IF NOT EXISTS task_identity_scope ON task_identity(scope_key);");
      db.prepare("INSERT OR IGNORE INTO catalog_owner VALUES(1,?)").run(this.ownerId);
      if(db.prepare("SELECT owner FROM catalog_owner WHERE id=1").get()?.owner!==this.ownerId)fail("invalid_private_task");
      this.db=db;return db;
    }catch(error){db.close();throw error;}
  }
  private async stamp(){
    const st=await fs.lstat(this.directory,{bigint:true});
    if(!st.isDirectory()||st.isSymbolicLink())fail("unsafe_private_directory");
    // Atomic JSON publications change the parent directory, in-place edits of
    // known archives are instead validated on targeted load.
    return `${st.ino}:${st.mtimeNs}:${st.ctimeNs}`;
  }
  private existing(db:DatabaseSync,id:string):Identity|undefined{return db.prepare("SELECT id,root_id,parent_id,scope_key FROM task_identity WHERE id=?").get(id) as Identity|undefined;}
  private verify(db:DatabaseSync,row:Identity){
    const old=this.existing(db,row.id);
    if(old&&(old.root_id!==row.root_id||old.parent_id!==row.parent_id||old.scope_key!==row.scope_key))fail("invalid_task_lineage");
    return old;
  }
  private insert(db:DatabaseSync,row:Identity){
    if(!this.verify(db,row))db.prepare("INSERT INTO task_identity VALUES(?,?,?,?)").run(row.id,row.root_id,row.parent_id,row.scope_key);
  }

  /** Reconcile on first use after every restart or an unexpected directory
   * mutation. Previously known missing members deliberately stay indexed:
   * removing an archive cannot silently refund its charged ancestor budget. */
  async refresh():Promise<void>{
    const db=await this.open();let before=await this.stamp();
    if(before===this.directoryStamp)return;
    for(let attempt=0;attempt<2;attempt++){
      const names=(await fs.readdir(this.directory)).filter(name=>archiveName.test(name)),seen=new Map<string,TaskFileMetadata>(),discovered:Identity[]=[];
      for(const name of names){
        const id=name.slice(0,-5),filename=path.join(this.directory,name),meta=await statTaskFile(filename);
        if(!meta)fail("unsafe_private_task_archive");
        if(!sameTaskFile(this.signatures.get(id),meta)){
          const task=await this.readArchive(id);
          const after=await statTaskFile(filename);if(!sameTaskFile(meta,after))fail("task_archive_changed_during_index");
          discovered.push(identity(task));
        }
        seen.set(id,meta!);
      }
      const after=await this.stamp();if(before!==after){before=after;continue;}
      db.exec("BEGIN IMMEDIATE");
      try{for(const row of discovered)this.insert(db,row);db.exec("COMMIT");}catch(error){db.exec("ROLLBACK");throw error;}
      this.signatures.clear();for(const [id,meta] of seen)this.signatures.set(id,meta);
      this.directoryStamp=after;return;
    }
    fail("task_archive_changed_during_index");
  }
  async prepareWrite(task:AgentTask):Promise<void>{
    await this.refresh();const db=this.db!,old=this.verify(db,identity(task));
    // An idempotent create after a missing archive must not resurrect a fresh
    // zero-charge task under the same deterministic ID.
    if(old&&!await statTaskFile(path.join(this.directory,task.id+".json")))fail("task_archive_missing");
  }
  async published(task:AgentTask,meta:TaskFileMetadata|null):Promise<void>{
    if(!meta)fail("unsafe_private_task_archive");const db=this.db!;
    this.insert(db,identity(task));this.signatures.set(task.id,meta!);
    // The one writer just performed this atomic replacement. If the process
    // crashes between JSON and catalog commit, the next startup re-imports it.
    this.directoryStamp=await this.stamp();
  }
  observe(task:AgentTask,meta:TaskFileMetadata|null){
    if(!meta)fail("unsafe_private_task_archive");
    this.insert(this.db!,identity(task));this.signatures.set(task.id,meta!);
  }
  known(id:string){return !!this.existing(this.db!,id);}
  async members(rootId:string):Promise<string[]>{await this.refresh();return this.db!.prepare("SELECT id FROM task_identity WHERE root_id=? ORDER BY id").all(rootId).map(row=>String(row.id));}
  async ids():Promise<string[]>{await this.refresh();return this.db!.prepare("SELECT id FROM task_identity ORDER BY id").all().map(row=>String(row.id));}
  async scoped(scope:string):Promise<string[]>{await this.refresh();return this.db!.prepare("SELECT id FROM task_identity WHERE scope_key=? ORDER BY id").all(scope).map(row=>String(row.id));}
  async legacyRoots():Promise<string[]>{await this.refresh();return this.db!.prepare("SELECT id FROM task_identity WHERE root_id=id AND parent_id IS NULL AND scope_key IS NULL ORDER BY id").all().map(row=>String(row.id));}
  close(){this.db?.close();this.db=undefined;this.directoryStamp=undefined;this.signatures.clear();}
}
