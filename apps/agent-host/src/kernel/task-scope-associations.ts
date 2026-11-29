import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { TaskScopeAssociationSchema, type AgentTask, type TaskScopeAssociation } from "@better-me/agent-contracts";
import { readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { CareerTaskError } from "../tasks/evidence.js";

const registrySchema=z.object({schema:z.literal(1),ownerId:z.string().min(1),associations:z.array(TaskScopeAssociationSchema)}).strict();
type Registry=z.infer<typeof registrySchema>;
type FileMeta={ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint}|"missing";
const invalid=():never=>{throw new CareerTaskError("invalid_task_scope_associations",503);};

/** One atomic metadata file; original task journals remain the only usage ledger.
 * Every call is made under the kernel's existing owner writer lock. */
export class TaskScopeAssociations {
  private readonly file:string;
  private cached?:{meta:FileMeta;registry:Registry};
  constructor(directory:string,private ownerId:string){this.file=path.join(directory,"task-scope-associations-v1.json");}
  private async statMeta():Promise<FileMeta>{
    try{
      const st=await fs.lstat(this.file,{bigint:true});
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>16n*1024n*1024n||(process.platform!=="win32"&&(st.mode&0o077n)!==0n))invalid();
      return {ino:st.ino,size:st.size,mtimeNs:st.mtimeNs,ctimeNs:st.ctimeNs};
    }catch(error){
      if(error instanceof CareerTaskError)throw error;
      if((error as NodeJS.ErrnoException).code==="ENOENT")return "missing";
      return invalid();
    }
  }
  private sameMeta(a:FileMeta,b:FileMeta):boolean{
    if(a==="missing"||b==="missing")return a===b;
    return a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
  }
  async read():Promise<Registry>{
    const meta=await this.statMeta();
    if(this.cached&&this.sameMeta(this.cached.meta,meta))return this.cached.registry;
    this.cached=undefined;
    if(meta==="missing"){
      const empty:Registry={schema:1,ownerId:this.ownerId,associations:[]};
      this.cached={meta,registry:empty};
      return empty;
    }
    let raw:unknown;
    try{raw=await readPrivateJson(this.file);}catch{invalid();}
    if(raw===undefined)return {schema:1,ownerId:this.ownerId,associations:[]};
    const parsed=registrySchema.safeParse(raw);if(!parsed.success||parsed.data.ownerId!==this.ownerId)invalid();
    const registry=parsed.data!,roots=new Set<string>(),scopes=new Set<string>(),members=new Set<string>();
    for(const entry of registry.associations){
      if(entry.ownerId!==this.ownerId||roots.has(entry.rootTaskId)||scopes.has(entry.rootScopeKey)||!entry.memberIds.includes(entry.rootTaskId))invalid();
      roots.add(entry.rootTaskId);scopes.add(entry.rootScopeKey);
      for(const id of entry.memberIds){if(members.has(id))invalid();members.add(id);}
    }
    this.cached={meta,registry};
    return registry;
  }
  scope(task:AgentTask,registry:Registry):string|undefined{
    const entry=registry.associations.find(item=>item.rootTaskId===(task.rootTaskId??task.id));
    if(!entry)return task.rootScopeKey;
    // Only explicitly confirmed original members may retain an absent raw scope.
    // Newly created descendants must persist the effective scope themselves.
    if(task.rootScopeKey===undefined&&!entry.memberIds.includes(task.id)||task.rootScopeKey!==undefined&&task.rootScopeKey!==entry.rootScopeKey)invalid();
    return entry.rootScopeKey;
  }
  async append(registry:Registry,association:TaskScopeAssociation){
    if(registry.associations.some(item=>item.rootTaskId===association.rootTaskId||item.rootScopeKey===association.rootScopeKey))invalid();
    this.cached=undefined;
    const next:Registry={...registry,associations:[...registry.associations,association]};
    await writePrivateJson(this.file,next);
    const meta=await this.statMeta();
    this.cached={meta,registry:next};
  }
}
