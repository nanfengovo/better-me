import {
  FreeChatTaskSchema, freeChatAgUiProjection, ProgramUiProvisionalSession, ProgramUiEnvSchema, exactProgramUiPreview,
  migrateProgramUiRegion, canAppendProgramUiRegion, matchesCommittedReplyManifest,
  type ProgramUiBlock, type ProgramUiPreviewIdentity, type ProgramUiLocalEvaluator, type ProgramUiEnv,
} from "@better-me/agent-contracts";
import { captureIdentityLease } from "../lib/identity";
import { readOwnedProgramUiPreview, type ProgramUiPreviewKey } from "./program-ui-client";
import { defaultFreeChatTaskClient } from "./free-chat-task-client";

type ControllerOptions={
  scopeKey:string;
  /** The owning conversation must reject any superseded task, turn, attempt
   * or scope, including during the handoff from streaming to final reply. */
  assertCurrent:()=>void;
  createEvaluator:()=>ProgramUiLocalEvaluator;
  fetcher?:typeof fetch;
  readTask?:typeof defaultFreeChatTaskClient.get;
};
type Preview={identity:ProgramUiPreviewIdentity;block:ProgramUiBlock};

/** One conversation-scoped controller, never a global cache or a persistence
 * service. The owning view retains it only across the exact reply transition.
 * No code or state is written until it independently reads a committed task. */
export class ProgramUiPreviewController {
  private readonly lease=captureIdentityLease();
  private readonly lifetime=new AbortController();
  private current?:{preview:Preview;session:ProgramUiProvisionalSession};
  // Match the Host init verification environment until a real accepted
  // user event supplies its own bounded environment. Migration reprojects
  // with that last accepted environment, not a new clock or random seed.
  private lastEnv:ProgramUiEnv=ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:0,viewport:{width:480,height:360,pixelRatio:1},theme:"light"});
  private loading=false;
  private dispatching=false;
  private promoting=false;
  private committedReplyId?:string;
  private closed=false;
  private readonly revoke=()=>this.close();
  constructor(private readonly options:ControllerOptions){
    this.check();
    this.lease.signal.addEventListener("abort",this.revoke,{once:true});
  }
  private check(){
    this.lease.assert();
    if(!this.lease.ownerId||this.closed||!this.options.scopeKey)throw Error("program_ui_preview_scope_revoked");
    this.lifetime.signal.throwIfAborted();
    this.options.assertCurrent();
  }
  async load(key:ProgramUiPreviewKey,signal?:AbortSignal):Promise<Preview|undefined>{
    this.check();
    if(this.current||this.loading||this.promoting)throw Error("program_ui_preview_already_owned");
    this.loading=true;
    const active=signal?AbortSignal.any([this.lifetime.signal,signal]):this.lifetime.signal;
    try{
      const preview=await readOwnedProgramUiPreview(key,{assertCurrent:()=>this.check(),signal:active,fetcher:this.options.fetcher});
      this.check();active.throwIfAborted();
      if(!preview)return;
      this.current={preview,session:this.sessionFor(preview,this.options.createEvaluator())};
      return structuredClone(preview);
    }finally{this.loading=false;}
  }
  private sessionFor(preview:Preview,evaluator:ProgramUiLocalEvaluator,initialSnapshot?:import("@better-me/agent-contracts").ProgramUiSnapshot){
    return new ProgramUiProvisionalSession(preview.identity,preview.block,{
      assertPreviewCurrent:()=>this.check(),
      assertCommittedCurrent:(taskId,turn,replyId)=>{
        this.check();
        if(taskId!==preview.identity.taskId||turn!==preview.identity.turn||this.committedReplyId!==replyId)throw Error("program_ui_preview_commit_mismatch");
      },
      evaluator,initialSnapshot,
    });
  }

  /** Only a bounded verified append of the same task/attempt is eligible.
   * Reproject the last accepted state in a fresh worker before swapping
   * sessions; if staging fails the existing worker and snapshot remain. */
  private async stageAppend(preview:Preview,signal:AbortSignal){
    const old=this.current;
    if(!old||this.dispatching||old.preview.identity.taskId!==preview.identity.taskId||
      old.preview.identity.turn!==preview.identity.turn||old.preview.identity.attemptId!==preview.identity.attemptId||
      old.preview.identity.blockIndex!==preview.identity.blockIndex||!canAppendProgramUiRegion(old.preview.block,preview.block))
      throw Error("program_ui_region_incompatible");
    const evaluator=this.options.createEvaluator();
    let adopted=false;
    try{
      const snapshot=await migrateProgramUiRegion(old.preview.block,old.session.read(),preview.block,evaluator,this.lastEnv,signal);
      this.check();signal.throwIfAborted();
      if(this.current!==old)throw Error("program_ui_preview_superseded");
      const session=this.sessionFor(preview,evaluator,snapshot);
      this.current={preview,session};adopted=true;
      try{old.session.close();}catch{/* Cleanup failure cannot undo an acknowledged atomic adoption. */}
      return structuredClone(preview);
    }finally{if(!adopted)evaluator.close();}
  }
  async append(key:ProgramUiPreviewKey,expectedRegionCount:number,signal?:AbortSignal){
    this.check();
    if(!this.current||this.loading||this.promoting||this.dispatching||this.committedReplyId)throw Error("program_ui_preview_not_ready");
    this.loading=true;
    const active=signal?AbortSignal.any([this.lifetime.signal,signal]):this.lifetime.signal;
    try{
      const preview=await readOwnedProgramUiPreview(key,{assertCurrent:()=>this.check(),signal:active,fetcher:this.options.fetcher});
      this.check();active.throwIfAborted();
      if(!preview||preview.block.artifact.regionManifest?.regions.length!==expectedRegionCount)throw Error("program_ui_region_unavailable");
      return await this.stageAppend(preview,active);
    }finally{this.loading=false;}
  }
  read(){
    this.check();
    if(!this.current)throw Error("program_ui_preview_not_ready");
    return this.current.session.read();
  }
  async dispatch(event:unknown,env:unknown,sequence:number,signal?:AbortSignal){
    this.check();
    if(this.promoting||this.loading||this.dispatching||this.committedReplyId||!this.current)throw Error("program_ui_preview_not_ready");
    const active=signal?AbortSignal.any([this.lifetime.signal,signal]):this.lifetime.signal;
    const acceptedEnv=ProgramUiEnvSchema.parse(env);
    this.dispatching=true;
    try{
      const next=await this.current.session.dispatch(event,acceptedEnv,sequence,active);
      this.check();active.throwIfAborted();this.lastEnv=acceptedEnv;
      return next;
    }finally{this.dispatching=false;}
  }
  /** The stream and the caller's visible reply ID are only hints. A fresh
   * account-bound GET must establish the durable reply and matching manifest.
   * Returns a copy of state that the caller MAY store under the existing
   * committed key. On failure there is no state migration or retry. */
  async promote(replyId:string,signal?:AbortSignal){
    this.check();
    let current=this.current;
    if(!current||this.promoting||this.loading||this.dispatching||this.committedReplyId)throw Error("program_ui_preview_not_ready");
    this.promoting=true;
    const active=signal?AbortSignal.any([this.lifetime.signal,signal]):this.lifetime.signal;
    try{
      const {identity}=current.preview;
      const task=FreeChatTaskSchema.parse(await (this.options.readTask??defaultFreeChatTaskClient.get)(identity.taskId,active));
      this.check();active.throwIfAborted();
      if(task.ownerId!==this.lease.ownerId||task.rootScopeKey!==this.options.scopeKey||task.id!==identity.taskId||
        task.turn!==identity.turn||task.status!=="awaiting_answer"||task.reply?.id!==replyId)
        throw Error("program_ui_preview_commit_mismatch");
      const manifest=freeChatAgUiProjection(task).presentation;
      if(!manifest?.manifest||!matchesCommittedReplyManifest(manifest,task.id,task.turn,task.reply))throw Error("program_ui_preview_commit_mismatch");
      const finalBlock=task.reply.blocks?.[identity.blockIndex];
      if(finalBlock?.kind==="program"&&finalBlock.artifact.codeHash!==current.preview.block.artifact.codeHash){
        if(!canAppendProgramUiRegion(current.preview.block,finalBlock)||!finalBlock.artifact.modelDraftDigest)
          throw Error("program_ui_preview_commit_mismatch");
        const finalIdentity={...identity,codeHash:finalBlock.artifact.codeHash,candidateDigest:finalBlock.artifact.modelDraftDigest};
        const verified=exactProgramUiPreview(finalIdentity,finalBlock);
        await this.stageAppend({identity:finalIdentity,block:verified},active);
        this.check();active.throwIfAborted();current=this.current!;
      }
      this.committedReplyId=replyId;
      try{
        const snapshot=current.session.promote(manifest,task.reply);
        return {binding:{taskId:task.id,replyId,blockIndex:identity.blockIndex},block:structuredClone(task.reply.blocks![identity.blockIndex] as ProgramUiBlock),snapshot};
      }catch(error){this.committedReplyId=undefined;throw error;}
    }finally{this.promoting=false;}
  }
  close(){
    if(this.closed)return;
    this.closed=true;this.lifetime.abort();
    this.lease.signal.removeEventListener("abort",this.revoke);
    this.current?.session.close();this.current=undefined;
  }
}
