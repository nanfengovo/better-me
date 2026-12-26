import { conversationStopReason, type AgentTask, type CareerTaskBudget } from "@better-me/agent-contracts";
import {nativeFailureReceipt,type NativeFailureReceipt,nativeProtocolIssueReceipt,type NativeProtocolIssueReceipt} from "../native-tools/dispatch-observation.js";
import { CareerTaskError, safeCode } from "../tasks/evidence.js";
import { activeLeaseMs, charge, event, fail, hold, stage, type AnyStore, type CareerTaskAccess, type CareerTaskRuntime } from "./kernel-helpers.js";

/** A runner can use only its own immutable identity, runtime and abort signal.
 * Timer handles, release ownership and stop single-flight remain private. */
export type Active = {
  readonly token:number;
  readonly startRevision:number;
  readonly session:string;
  readonly controller:AbortController;
  readonly runtime:CareerTaskRuntime;
  readonly access:CareerTaskAccess;
};
type RunEntry={lease:Active;projects?:Map<string, number>;heartbeat?:ReturnType<typeof setInterval>;elapsed?:ReturnType<typeof setTimeout>;ticking:boolean;stopping?:Promise<void>};
type RootClock={members:Map<string,AnyStore>;ledger:{budget:CareerTaskBudget;usage:{activeMs:number}}};
// SQLite rollback-journal readers can briefly block the writer COMMIT.
// Retry only exact SQLITE_BUSY, not arbitrary errors, and re-read the
// authoritative lease before each attempt. Never issue another model call.
function sqliteBusy(error:unknown):boolean{
 const value=error as {code?:unknown;errcode?:unknown}|undefined;
 return !!value&&value.code==="ERR_SQLITE_ERROR"&&typeof value.errcode==="number"&&Number.isInteger(value.errcode)&&(value.errcode&255)===5;
}
const heartbeatRetryDelays=[45,90,180,300] as const;
type HeartbeatStage="writer"|"load"|"persist"|"root";
function heartbeatFailure(error:unknown,stage:HeartbeatStage):string{
 if(error instanceof CareerTaskError)return error.code;
 return sqliteBusy(error)?"task_heartbeat_storage_busy":`task_heartbeat_${stage}_failed`;
}
type StopCommit={store:AnyStore;reason:string;change:()=>void};
type Host={
  serial:<T>(fn:()=>Promise<T>,draining?:boolean)=>Promise<T>;
  load:(id:string)=>Promise<AnyStore>;
  save:(store:AnyStore)=>Promise<void>;
  heartbeat:(store:AnyStore)=>Promise<void>;
  root:(store:AnyStore)=>Promise<RootClock>;
  beforeStop:(store:AnyStore,reason:string)=>void;
  dispose:()=>Promise<void>;
};

function failureStatus(kind:AgentTask["kind"],reason:string):AgentTask["status"]{
  if(reason.includes("budget"))return "budget_exhausted";
  if(kind&&kind!=="resume_tailor"&&kind!=="career_inventory"&&reason==="model_output_incomplete")return "paused";
  if((kind==="free_chat"||kind==="experience_refine")&&reason==="project_context_changed")return "paused";
  if((!kind||kind==="resume_tailor"||kind==="project_understanding")&&["interaction_lease_invalid","source_changed_new_comparison_required"].includes(reason))return "paused";
  if((!kind||kind==="resume_tailor")&&reason==="tool_version_revoked")return "paused";
  return "failed";
}

/** One owner has one live run registry. Durable task state stays in the task
 * journal; all lifecycle mutations run on the owner's existing writer queue. */
export class TaskRunLifecycle {
  private readonly runs=new Map<string,RunEntry>();
  private readonly revoked=new Set<string>();
  private readonly idleWaiters=new Set<()=>void>();
  private closing?:Promise<void>;
  private shuttingDown=false;
  constructor(private readonly host:Host){}
  get closed(){return this.shuttingDown;}
  has(id:string){return this.runs.has(id);}
  get(id:string){return this.runs.get(id)?.lease;}
  entries(){return [...this.runs].map(([id,entry])=>[id,entry.lease] as const);}
  private entry(id:string,a:Active){const entry=this.runs.get(id);return entry?.lease===a?entry:undefined;}
  private assertSession(access?:CareerTaskAccess){if(this.closed||access&&this.revoked.has(access.session))fail("interaction_lease_invalid",403);}
  async assertAccess(access?:CareerTaskAccess){this.assertSession(access);if(access&&!await access.valid())fail("interaction_lease_invalid",403);this.assertSession(access);}
  claim(s:AnyStore,runtime:CareerTaskRuntime,access:CareerTaskAccess){
    this.assertSession(access);const id=s.task.id;if(this.has(id)||s.task.status!=="running")fail("task_not_runnable");
    s.runGeneration++;s.lastActiveAt=Date.now();
    // Budget admission may already be durable when a stop occurs. Fence the
    // actual model invocation too: never dispatch from a cancelled lease even
    // if its caller was awaiting a successful journal export.
    const guardedRuntime:CareerTaskRuntime={...runtime,reasoner:(...args)=>{if(!this.current(id,a)||args[1].aborted)fail("stale_task_turn");return runtime.reasoner(...args);},release:runtime.release?()=>runtime.release?.():undefined};
    const a:Active={token:s.runGeneration,startRevision:s.task.revision+1,session:access.session,controller:new AbortController(),access,runtime:guardedRuntime};
    const refs = s.task.kind === "free_chat" ? s.task.conversation.context?.investigation?.projects : undefined;
    this.runs.set(id,{lease:a,ticking:false,projects: refs && new Map(refs.map(ref => [ref.sessionId,ref.revision]))});return a;
  }
  /** Check after every async admission/review, and again before adoption. */
  current(id:string,a:Active){return !this.closed&&!this.revoked.has(a.session)&&!!this.entry(id,a)&&!a.controller.signal.aborted;}
  owns(s:AnyStore,a:Active,allowFinal=false){return this.current(s.task.id,a)&&s.runGeneration===a.token&&(allowFinal||s.task.status==="running");}
  assertOwned(s:AnyStore,a:Active,allowFinal=false){if(!this.owns(s,a,allowFinal))fail("stale_task_turn");}
  recover(s:AnyStore){
    if(s.task.status!=="running"||this.has(s.task.id))return false;
    // Crash recovery charges only the last leased interval, never all offline time.
    if(s.lastActiveAt!==undefined)s.task.usage.activeMs=Math.min(s.task.budget.maxActiveMs,s.task.usage.activeMs+Math.min(activeLeaseMs,Math.max(0,Date.now()-s.lastActiveAt)));
    delete s.lastActiveAt;stage(s.task,"interrupted","host_restarted");event(s.task,"stopped","Host restarted; previous requests are not replayed. Recheck consent to resume.");return true;
  }
  private clearTimers(entry:RunEntry){clearTimeout(entry.elapsed);clearInterval(entry.heartbeat);entry.elapsed=undefined;entry.heartbeat=undefined;}
  private abort(id:string,a:Active,reason:string){const entry=this.entry(id,a);if(!entry)return;this.clearTimers(entry);a.controller.abort(reason);}
  discard(runtime:CareerTaskRuntime){try{runtime.release?.();}catch{/* cleanup must not mask the original failure */}}
  release(id:string,a:Active){
    const entry=this.entry(id,a);if(!entry)return;
    this.clearTimers(entry);this.runs.delete(id);this.discard(a.runtime);
    if(this.runs.size===0&&this.idleWaiters.size>0){
      const waiters=[...this.idleWaiters];this.idleWaiters.clear();
      for(const notify of waiters)notify();
    }
  }
  /** Wait up to timeoutMs for active runs to settle without setting shuttingDown. */
  async waitForIdle(timeoutMs=25_000):Promise<boolean>{
    if(this.runs.size===0||timeoutMs<=0)return this.runs.size===0;
    return new Promise<boolean>(resolve=>{
      const done=()=>{clearTimeout(timer);this.idleWaiters.delete(onIdle);resolve(this.runs.size===0);};
      const onIdle=()=>{if(this.runs.size===0)done();};
      const timer=setTimeout(done,timeoutMs);timer.unref?.();
      this.idleWaiters.add(onIdle);
    });
  }
  fenceContext(s:AnyStore){const a=this.get(s.task.id);if(a){this.abort(s.task.id,a,"project_context_changed");this.release(s.task.id,a);}charge(s);delete s.lastActiveAt;s.runGeneration++;}

  // Every change to a selected project invalidates the turn's version-bound grant.
  // Stop aborts synchronously. Its durable pause runs after this writer releases.
  fenceProjectReaders(projectId: string, revision: number) {
    for (const [id, entry] of this.runs) {
      const selected = entry.projects?.get(projectId);
      if (selected !== undefined && selected !== revision) {
        void this.stop(id, entry.lease, "paused", "project_context_changed").catch(() => {});
      }
    }
  }

  arm(state:RootClock){
    const running=[...state.members.values()].filter(member=>{const a=this.get(member.task.id);return member.lastActiveAt!==undefined&&member.task.status==="running"&&a&&this.owns(member,a);});
    const remaining=Math.max(1,Math.floor((state.ledger.budget.maxActiveMs-state.ledger.usage.activeMs)/Math.max(1,running.length)));
    for(const member of running){const id=member.task.id,entry=this.runs.get(id)!;clearTimeout(entry.elapsed);
      const timer=setTimeout(()=>{if(entry.elapsed!==timer||!this.current(id,entry.lease))return;void this.stop(id,entry.lease,"budget_exhausted","active_time_budget").catch(()=>{});},remaining);
      entry.elapsed=timer;timer.unref?.();
    }
  }
  launch(id:string,a:Active,kind:AgentTask["kind"],execute:()=>Promise<void>){
    const entry=this.entry(id,a);if(!entry||!this.current(id,a))return;
    entry.heartbeat=setInterval(()=>{
      if(entry.ticking||!this.current(id,a))return;entry.ticking=true;
      void (async()=>{
        for(let attempt=0;;attempt++){
          let stage:HeartbeatStage="writer";
          try{
            await this.host.serial(async()=>{
              if(!this.current(id,a))return;
              stage="load";const s=await this.host.load(id);this.assertOwned(s,a);charge(s);
              stage="persist";await this.host.heartbeat(s);this.assertOwned(s,a);
              stage="root";this.arm(await this.host.root(s));
            });
            return;
          }catch(error){
            if(!this.current(id,a))return;
            const wait=heartbeatRetryDelays[attempt];
            if(!sqliteBusy(error)||wait===undefined){await this.stop(id,a,"failed",heartbeatFailure(error,stage));return;}
            // Do not hold the serial writer queue while waiting for readers.
            // A new checkpoint/cancellation may revoke this lease in between.
            await new Promise<void>(resolve=>{const timer=setTimeout(resolve,wait);timer.unref?.();});
          }
        }
      })().finally(()=>{entry.ticking=false;}).catch(()=>{});
    },activeLeaseMs);entry.heartbeat.unref?.();
    void (async()=>{
      try{await execute();}
      catch(error){if(this.current(id,a)){const code=safeCode(error);await this.stop(id,a,failureStatus(kind,code),code,nativeFailureReceipt(error),nativeProtocolIssueReceipt(error));}}
      finally{if(this.current(id,a))this.release(id,a);}
    })().catch(()=>{});
  }

  /** Caller already owns the writer queue and checked authorization. Fence the
   * entire selection before the first I/O; even a failed export cannot strand
   * an aborted lease or prevent the remaining selected runs from stopping. */
  async commitStops(plans:StopCommit[]){
    const entries=plans.map(plan=>({...plan,lease:this.get(plan.store.task.id)}));
    for(const {store,lease,reason} of entries)if(lease)this.abort(store.task.id,lease,reason);
    const failures:unknown[]=[];
    for(const {store,lease,change} of entries){try{change();await this.host.save(store);}catch(error){failures.push(error);}finally{if(lease)this.release(store.task.id,lease);}}
    if(failures.length)throw failures[0];
  }
  stop(id:string,a:Active,status:AgentTask["status"],reason:string,nativeFailure?:NativeFailureReceipt,nativeProtocolIssue?:NativeProtocolIssueReceipt):Promise<void>{
    const entry=this.entry(id,a);if(!entry)return Promise.resolve();if(entry.stopping)return entry.stopping;
    entry.stopping=Promise.resolve().then(()=>this.host.serial(async()=>{
      if(!this.entry(id,a))return;const s=await this.host.load(id);if(s.task.status!=="running"||s.runGeneration!==a.token)return;
      await this.commitStops([{store:s,reason,change:()=>{this.host.beforeStop(s,reason);hold(s,status,reason);
        event(s.task,"stopped",reason,s.task.kind==="free_chat"?{stage:"stopped",reason:conversationStopReason(reason)}:undefined);
        if(nativeFailure||nativeProtocolIssue)s.task.events.at(-1)!.trace={generation:s.runGeneration,...(nativeFailure?{nativeFailure}:{}),...(nativeProtocolIssue?{nativeProtocolIssue}:{})};}}]);
      this.arm(await this.host.root(s));
    },true)).finally(()=>this.release(id,a));
    this.abort(id,a,reason);return entry.stopping;
  }
  async cancel(id:string,expectedStartRevision?:number){const a=this.get(id);if(a&&(expectedStartRevision===undefined||a.startRevision===expectedStartRevision))await this.stop(id,a,"paused","authorization_changed");}
  async invalidateSession(session:string){this.revoked.add(session);await this.stopAll(this.entries().filter(([,a])=>a.session===session),"paused","interaction_lease_invalid");}
  private async stopAll(entries:ReadonlyArray<readonly [string,Active]>,status:AgentTask["status"],reason:string){const results=await Promise.allSettled(entries.map(([id,a])=>this.stop(id,a,status,reason)));const failure=results.find(result=>result.status==="rejected");if(failure?.status==="rejected")throw failure.reason;}
  close(){
    if(this.closing)return this.closing;this.shuttingDown=true;
    this.closing=Promise.resolve().then(async()=>{try{await this.stopAll(this.entries(),"interrupted","host_stopped");}finally{await this.host.dispose();}});return this.closing;
  }
}
