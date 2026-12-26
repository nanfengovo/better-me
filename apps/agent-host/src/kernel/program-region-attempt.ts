import {ProgramUiTreeCompiledDraftSchema,ProgramCandidateTimingSchema,canonicalProgramUiJson,programUiModelCandidateDigest,isProgramUiRegionAppend,canAppendProgramUiRegion,type ConversationTask,type ProgramUiModelDraft,type ProgramUiBlock,type ClosedProgramCandidateObserver,type ProgramCandidateTiming} from "@better-me/agent-contracts";
import {verifyProgramUiDraft,ProgramUiOutputValidationError} from "../capabilities/program-ui.js";
import {canAuthorProgramUi} from "./program-reply.js";
import {compileProgramUiRegionPrefixResult,PROGRAM_REGION_LIMIT} from "./program-region-author.js";
import {rejectedProgramBlock} from "./program-rejection.js";

type CandidateResult={ok:true;block:ProgramUiBlock}|{ok:false;feedback?:string;code:"region_probe_failed"|"region_probe_insufficient"|"region_prefix_changed"|"region_output_invalid"|"region_sandbox_deadline"|"region_sandbox_failed"};
type Job={draft:ProgramUiModelDraft;digest:string;result:Promise<CandidateResult>};
const identity=(task:ConversationTask)=>({artifactId:`program:${task.id}:${task.turn}:0`,revision:task.turn});

/** Both outputs are independently verified at exactly the same initial state.
 * Compare actual projected prefix, not model claims or declared hashes alone. */
function preservesInitialPrefix(before:ProgramUiBlock,after:ProgramUiBlock):boolean{
 if(!canAppendProgramUiRegion(before,after))return false;
 const a=before.snapshot.output,b=after.snapshot.output;
 const equal=(x:unknown,y:unknown)=>canonicalProgramUiJson(x)===canonicalProgramUiJson(y);
 const oldRoot=a.view.nodes[0],newRoot=b.view.nodes[0];
 return equal(a.state,b.state)&&a.view.root===b.view.root&&oldRoot?.kind==="stack"&&newRoot?.kind==="stack"&&
   oldRoot.id===a.view.root&&newRoot.id===b.view.root&&oldRoot.children.length<newRoot.children.length&&
   equal(oldRoot,{...newRoot,children:oldRoot.children})&&equal(oldRoot.children,newRoot.children.slice(0,oldRoot.children.length))&&
   a.view.nodes.length<b.view.nodes.length&&a.view.nodes.slice(1).every((n,i)=>equal(n,b.view.nodes[i+1]))&&
   a.draw.length<=b.draw.length&&a.draw.every((d,i)=>equal(d,b.draw[i]));
}

/** One bounded sequence of prefix verification jobs for the exact negotiated
 * author attempt. A failed append cannot rewrite/skip a region or create a
 * second model request. No unverified block escapes this object. */
export class ProgramRegionCandidateAttempt{
 private readonly controller=new AbortController();
 private readonly jobs:Job[]=[];
 private closed=false;
 private readonly origin=performance.now();
 private started?:number;
 private finished?:number;
 private returned?:number;
 private finalWait?:number;
 private disposition:ProgramCandidateTiming["disposition"]="discarded";
 private readonly abort=()=>this.close();
 constructor(private readonly authority:ConversationTask,private readonly signal:AbortSignal,
   private readonly verify:typeof verifyProgramUiDraft=verifyProgramUiDraft){
  signal.addEventListener("abort",this.abort,{once:true});
  if(signal.aborted||!canAuthorProgramUi(authority))this.close();
 }
 private elapsed(){return performance.now()-this.origin;}
 markReasonerReturned(){this.returned??=this.elapsed();}
 timing():ProgramCandidateTiming|undefined{
  const val=ProgramCandidateTimingSchema.safeParse({basis:"monotonic_reasoner_interval_v1",disposition:this.disposition,
    probeStartedMs:this.started,probeFinishedMs:this.finished,reasonerReturnedMs:this.returned,
    ...(this.finalWait===undefined?{}:{finalTakeWaitMs:this.finalWait})});
  return val.success?val.data:undefined;
 }
 readonly observe:ClosedProgramCandidateObserver=(index,raw,onVerified)=>{
  if(this.closed||this.signal.aborted||index!==0||this.jobs.length>=PROGRAM_REGION_LIMIT)return;
  const parsed=ProgramUiTreeCompiledDraftSchema.safeParse(raw);
  if(!parsed.success||!parsed.data.regionManifest)return;
  const draft=parsed.data,manifest=parsed.data.regionManifest;
  const digest=programUiModelCandidateDigest(this.authority.id,draft);
  const previous=this.jobs.at(-1);
  if(previous?.digest===digest)return;
  if(manifest.regions.length!==this.jobs.length+1||
    previous&&(!previous.draft.regionManifest||!isProgramUiRegionAppend(previous.draft.regionManifest,manifest)))return;
  const result=Promise.resolve(previous?.result).then(async(prior):Promise<CandidateResult>=>{
   if(this.controller.signal.aborted)return {ok:false,code:"region_probe_failed"};
   if(prior&&!prior.ok)return prior;
   this.started??=this.elapsed();
   try{
     const {initialStateJson,...compiled}=draft;
     const probeFeedback:string[]=[];
     const verified=await this.verify({...compiled,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[],modelDraftDigest:digest},
       identity(this.authority),this.controller.signal,feedback=>probeFeedback.push(feedback));
     if((verified.receipt.failedEvents??0)>0||!verified.receipt.interactionChecked)return {ok:false,code:"region_probe_insufficient",...(probeFeedback.length?{feedback:probeFeedback.join("; ").slice(0,640)}:{})};
     if(prior?.ok&&!preservesInitialPrefix(prior.block,verified))return {ok:false,code:"region_prefix_changed"};
     return {ok:true,block:verified};
   }catch(error){
     const code=error instanceof ProgramUiOutputValidationError?"region_output_invalid":
       error instanceof Error&&error.message==="sandbox_deadline"?"region_sandbox_deadline":
       error instanceof Error&&["sandbox_execution_failed","sandbox_memory_limit"].includes(error.message)?"region_sandbox_failed":"region_probe_failed";
     return {ok:false,code,...(error instanceof ProgramUiOutputValidationError?{feedback:error.safeFeedback}:{})};
   }
   finally{this.finished=this.elapsed();}
  });
  this.jobs.push({draft,digest,result});
  if(onVerified)void result.then(outcome=>{
    if(outcome.ok&&!this.closed&&!this.signal.aborted)onVerified(outcome.block,this.controller.signal);
  }).catch(()=>{/* optional volatile preview */});
 };
 /** Final wire must contain the exact same prefix bytes/manifest. A malformed
  * appendix keeps only the verified exact preceding prefix. No raw partial
  * JSON, changed root, stale source, unexpected envelope fields or unknown
  * author output is recovered as a verified program. */
 async seal(wire:unknown,task:ConversationTask,options:{preserveOptionalProse?:boolean}={}):Promise<{wire:unknown;partial:boolean;acceptedCount:number;failureCode?:string;failureFeedback?:string}>{
  this.signal.throwIfAborted();
  const bad=(code="region_invalid_envelope",feedback?:string)=>({wire:{kind:"reply",content:"Program regions could not be validated.",blocks:[rejectedProgramBlock("program_ui_invalid_draft: "+code+(feedback?": "+feedback:"")+"; return one interactive region root and up to three append-only read-only regions; no changed root, extra fields, or unsafe code.")]},partial:false,acceptedCount:0,failureCode:code,...(feedback?{failureFeedback:feedback}:{})});
  if(this.closed||task!==this.authority||!canAuthorProgramUi(task))return bad();
  if(!wire||typeof wire!=="object"||Array.isArray(wire)||!("kind" in wire)||wire.kind!=="reply")return bad();
  if(Object.keys(wire).some(k=>!["kind","content","blocks"].includes(k))||!("content" in wire)||typeof wire.content!=="string"||!wire.content.trim())return bad();
  if(!("blocks" in wire)||wire.blocks===undefined)return {wire,partial:false,acceptedCount:0};
  if(!Array.isArray(wire.blocks))return bad();
  if(!wire.blocks.length)return {wire,partial:false,acceptedCount:0};
  const speculativeCount=this.jobs.length,wait=this.elapsed();
  let accepted:ProgramUiBlock|undefined,acceptedCount=0;
  let failureFeedback:string|undefined;
  let failureCode=wire.blocks.length>PROGRAM_REGION_LIMIT?"region_frame_limit":"region_final_mismatch";
  for(let i=0;i<Math.min(wire.blocks.length,PROGRAM_REGION_LIMIT);i++){
   const compiled=compileProgramUiRegionPrefixResult(wire.blocks.slice(0,i+1));
   if(!compiled.ok){
    failureCode=compiled.code;
    if(compiled.code==="region_compiled_source_too_large")failureFeedback=`${compiled.actualBytes} UTF-8 compiled bytes / ${compiled.maxBytes} maximum`;
    else if(compiled.code==="region_invalid_data")failureFeedback="dataJson must contain one bounded JSON object with safe keys, no code, and at most 4KiB; keep mutable fields in initialStateJson/state.";

    break;
   }
   const draft=compiled.draft;
   const digest=programUiModelCandidateDigest(task.id,draft);
   const prior=this.jobs[i];
   if(prior&&prior.digest!==digest)break;
   if(!prior)this.observe(0,draft);
   const job=this.jobs[i];if(!job||job.digest!==digest)break;
   const result=await job.result;
   this.signal.throwIfAborted();if(this.closed)break;
   if(!result.ok){failureCode=result.code;failureFeedback=result.feedback;break;}
   accepted=result.block;acceptedCount=i+1;
  }
  const complete=acceptedCount===wire.blocks.length&&acceptedCount>=speculativeCount;
  if(speculativeCount){
    this.disposition=complete&&acceptedCount<=speculativeCount?"reused":complete?"discarded":"rejected";
    if(this.disposition!=="discarded")this.finalWait=this.elapsed()-wait;
  }
  if(!accepted){
   const rejected=bad(failureCode,failureFeedback);
   // Optional presentation may keep an ordinary prose answer from an exact
   // action-free envelope. Only the safe rejected marker survives: do not
   // expose the original unverified code, grant anything from the draft, or
   // reconstruct malformed/unauthorized envelopes. The caller still applies
   // the checked partial-document, source and reply gates.
   if(options.preserveOptionalProse&&wire.content.trim().length>=8&&
      !/(?:^\s*[[{]|`{3}|~{3}|^\s*<|"(?:blocks|kind|documentOrder)"\s*:)/m.test(wire.content))
     return {...rejected,wire:{...rejected.wire,content:wire.content}};
   return rejected;
  }
  return {wire:{kind:"reply",content:wire.content,blocks:[accepted]},partial:!complete,acceptedCount,...(!complete?{failureCode,...(failureFeedback?{failureFeedback}:{})}:{})};
 }
 close(){
  if(this.closed)return;
  this.closed=true;this.signal.removeEventListener("abort",this.abort);this.controller.abort();
 }
 async dispose(){this.close();await Promise.all(this.jobs.map(job=>job.result));}
}
