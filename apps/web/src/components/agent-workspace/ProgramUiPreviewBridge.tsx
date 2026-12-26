/** @jsxRuntime automatic */
import {createContext,useCallback,useContext,useEffect,useRef,useState,useSyncExternalStore,type ReactNode} from "react";
import {canonicalProgramUiJson,canAppendProgramUiRegion,isProgramUiLocalEventRejection,type ProgramUiBlock,type ProgramUiPreviewIdentity,type ProgramUiSnapshot,type TaskAgUiProjection} from "@better-me/agent-contracts";
import {currentPrincipal,identityGenerationSnapshot,subscribeIdentityChange} from "../../lib/identity";
import {defaultFreeChatTaskClient} from "../../services/free-chat-task-client";
import {ProgramUiPreviewController} from "../../services/program-ui-preview-controller";
import type {ProgramUiBinding} from "../../services/program-ui-client";
import type {AgentExecutionState} from "../agent-visualizer/execution-state";
import {useReducedMotion,useUiPreferences} from "../../lib/ui-preferences";
import {programUiInteractionEnvironment} from "./ProgramUiPresentationEnv";
import {ProgramUiRenderer,type ProgramUiInteractionRequest} from "./ProgramUiRenderer";

type Candidate={taskId:string;attemptId:string;blockIndex:number;candidateDigest:string;regionCount?:number};
type Final={taskId:string;replyId:string};
type RegionTransition={fromCodeHash:string;toCodeHash:string;sequence:number};
type Slot={key:string;candidate:Candidate;scope:string;userId:string;owner:string;epoch:string;
  abort:AbortController;controller?:ProgramUiPreviewController;identity?:ProgramUiPreviewIdentity;block?:ProgramUiBlock;snapshot?:ProgramUiSnapshot;
  pending:boolean;error?:string;blocked?:boolean;gestureEpoch?:number;claimed:boolean;stagingKey?:string;rejectedKey?:string;transition?:RegionTransition;handoffTimer?:ReturnType<typeof setTimeout>;
  promotion?:Promise<ProgramUiSnapshot|undefined>;promotionReplyId?:string};
type ContextValue={
 live?:{candidate:Candidate;block:ProgramUiBlock;snapshot:ProgramUiSnapshot;pending:boolean;error?:string;blocked?:boolean;gestureEpoch?:number;staging?:boolean;transition?:RegionTransition};
 dispatch:(request:ProgramUiInteractionRequest,env:unknown)=>Promise<void>;
 handoff? : Final & {blockIndex:number;codeHash:string;regionBase?:ProgramUiBlock};
 claim:(binding:ProgramUiBinding,block:ProgramUiBlock,signal:AbortSignal)=>Promise<ProgramUiSnapshot|undefined>;
};
const Context=createContext<ContextValue|undefined>(undefined);
export const useProgramUiPreviewBridge=()=>useContext(Context);

function sameProgram(a:ProgramUiBlock,b:ProgramUiBlock){
  return canonicalProgramUiJson([a.artifact,a.snapshot,a.receipt])===canonicalProgramUiJson([b.artifact,b.snapshot,b.receipt]);
}
function sameRegionSeries(a:Candidate,b:Candidate){return a.regionCount!==undefined&&b.regionCount!==undefined&&a.taskId===b.taskId&&a.attemptId===b.attemptId&&a.blockIndex===b.blockIndex;}
function newerRegion(a:Candidate,b:Candidate){return sameRegionSeries(a,b)&&b.regionCount!>a.regionCount!&&a.candidateDigest!==b.candidateDigest;}
function previewKey(c:Candidate,turn:number){return {taskId:c.taskId,attemptId:c.attemptId,blockIndex:c.blockIndex,candidateDigest:c.candidateDigest,turn};}
function candidateKey(c:Candidate){return JSON.stringify([c.taskId,c.attemptId,c.blockIndex,c.candidateDigest]);}
function experimentEnabled(){return import.meta.env?.DEV===true&&typeof window!=="undefined"&&new URLSearchParams(window.location.search).get("programRuntime")==="local";}
type Options={scopeKey?:string;latestUserId?:string;stream?:AgentExecutionState|null;progress?:TaskAgUiProjection;
  generating:boolean;final?:Final;children:ReactNode};
/** The conversation owns one volatile program. No cross-conversation transfer,
 * global slots, speculative writes, or automatic model actions. */
export function ProgramUiPreviewBridge({children,...options}:Options){
 return experimentEnabled()?<ActiveBridge {...options}>{children}</ActiveBridge>:<>{children}</>;
}

/** Exported for isolated React lifecycle testing; the application only mounts
 * via the explicit developer switch above. */
export function ActiveBridge({scopeKey,latestUserId,stream,progress,generating,final,children}:Options){
 const epoch=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
 const owner=currentPrincipal()?.id;
 const receipt=owner&&stream&&generating&&progress?.status==="running"&&progress.taskId===stream?.taskId&&
   stream?.previewPrincipalId===owner&&stream.previewIdentityGeneration===epoch
   ?stream.progressiveBlocks?.find(e=>e.taskId===stream.taskId&&e.status==="awaiting_commit"&&e.programCandidateDigest):undefined;
 const candidate:Candidate|undefined=receipt?.taskId&&receipt.programCandidateDigest?{
   taskId:receipt.taskId,attemptId:receipt.attemptId,blockIndex:receipt.blockIndex,candidateDigest:receipt.programCandidateDigest,regionCount:receipt.programRegionCount}:undefined;
 const key=candidate&&candidateKey(candidate);
 const slotRef=useRef<Slot|undefined>(undefined);
 const attemptedInitial=useRef<string|undefined>(undefined);
 const latest=useRef({scopeKey,latestUserId,owner,epoch,key,candidate,progress,final,generating});
 latest.current={scopeKey,latestUserId,owner,epoch,key,candidate,progress,final,generating};
 const [renderEpoch,render]=useState(0);
 function changed(){render(n=>n+1);}
 function allowed(slot:Slot){
   const now=latest.current;
   if(slotRef.current!==slot||slot.abort.signal.aborted||now.scopeKey!==slot.scope||now.latestUserId!==slot.userId||
     now.owner!==slot.owner||now.epoch!==slot.epoch)return false;
   if(now.key)return now.key===slot.key||Boolean(slot.snapshot&&now.candidate&&newerRegion(slot.candidate,now.candidate));
   if(now.progress?.taskId===slot.candidate.taskId&&now.progress.status!=="awaiting_answer")return false;
   // A terminal receipt can precede the persisted message mount. Retain an
   // existing candidate only for this exact task's successful transition.
   return now.progress?.taskId===slot.candidate.taskId&&now.progress.status==="awaiting_answer"||
     !now.generating&&now.final?.taskId===slot.candidate.taskId;
 }
 function dispose(slot:Slot){
   slot.abort.abort();slot.controller?.close();if(slot.handoffTimer)clearTimeout(slot.handoffTimer);
   if(slotRef.current===slot){slotRef.current=undefined;changed();}
 }
 useEffect(()=>()=>{attemptedInitial.current=undefined;const slot=slotRef.current;if(slot){slot.abort.abort();slot.controller?.close();if(slot.handoffTimer)clearTimeout(slot.handoffTimer);slotRef.current=undefined;}},[]);
 useEffect(()=>{
   const previous=slotRef.current;
   if(previous&&!allowed(previous))dispose(previous);
   const present=slotRef.current;
   if(!key||!candidate||!owner||!scopeKey||!latestUserId){
     if(present&&!present.handoffTimer)present.handoffTimer=setTimeout(()=>dispose(present),6_000);
     return;
   }
   if(present){
     if(present.handoffTimer){clearTimeout(present.handoffTimer);present.handoffTimer=undefined;}
     if(!present.snapshot||!present.identity||!present.controller||!newerRegion(present.candidate,candidate)||
       present.pending||present.claimed||present.stagingKey||present.rejectedKey===key)return;
     // A newer verified prefix is available. Keep the previous surface and
     // its confirmed state visible, stop active gestures, and stage a fresh
     // worker. One migration, no replay, no speculative persistence.
     present.stagingKey=key;present.pending=true;
     changed();
     void (async()=>{
       try{
         const signal=AbortSignal.any([present.abort.signal,AbortSignal.timeout(5000)]);
         const before=present.snapshot!;
         const next=await present.controller!.append(previewKey(candidate,present.identity!.turn),candidate.regionCount!,signal);
         if(!allowed(present))return;
         present.key=key;present.candidate=candidate;present.block=next.block;present.identity=next.identity;
         present.snapshot=present.controller!.read();present.transition={fromCodeHash:before.codeHash,toCodeHash:present.snapshot.codeHash,sequence:before.sequence};present.blocked=false;present.error=undefined;
       }catch{
         if(allowed(present)){
           present.rejectedKey=key;
           present.error="新增区域未通过状态迁移，已保留已确认的界面与操作。";
         }
       }finally{
         present.stagingKey=undefined;present.pending=false;if(allowed(present))changed();
       }
     })();
     return;
   }
   const initialAttempt=JSON.stringify([owner,epoch,scopeKey,latestUserId,key]);
   if(attemptedInitial.current===initialAttempt)return;
   attemptedInitial.current=initialAttempt;
   const slot:Slot={key,candidate,scope:scopeKey,userId:latestUserId,owner,epoch,abort:new AbortController(),pending:false,claimed:false};
   slotRef.current=slot;
   const check=()=>{if(!allowed(slot))throw Error("preview_superseded");};
   void (async()=>{
     try{
       const signal=AbortSignal.any([slot.abort.signal,AbortSignal.timeout(5000)]);
       const task=await defaultFreeChatTaskClient.get(candidate.taskId,signal);check();signal.throwIfAborted();
       const user=task.conversation.messages.at(-1);
       if(task.status!=="running"||task.id!==candidate.taskId||task.ownerId!==owner||
         task.rootScopeKey!==scopeKey||user?.role!=="user"||user.id!==latestUserId)return;
       const {createBrowserProgramUiEvaluator}=await import("../../services/program-ui-browser-runtime");check();
       const controller=new ProgramUiPreviewController({scopeKey,assertCurrent:check,createEvaluator:createBrowserProgramUiEvaluator});
       slot.controller=controller;
       // Bounded availability checks, never a tool/model retry. No polling
       // starts without a live matching candidate and authenticated task.
       for(let n=0;n<6;n++){
         signal.throwIfAborted();check();
         if(latest.current.key!==slot.key)return;
         const preview=await controller.load(previewKey(candidate,task.turn),signal);check();
         if(preview){
           if(candidate.regionCount!==undefined&&preview.block.artifact.regionManifest?.regions.length!==candidate.regionCount)throw Error("program_ui_region_count_mismatch");
           slot.identity=preview.identity;slot.block=preview.block;slot.snapshot=controller.read();changed();return;
         }
         await new Promise<void>(resolve=>setTimeout(resolve,250+n*100));
       }
     }catch{/* Missing or rejected precommit preview stays inert. No retry on failure. */}
     finally{if(!slot.snapshot&&slotRef.current===slot)dispose(slot);}
   })();
 },[key,owner,epoch,scopeKey,latestUserId,progress?.taskId,progress?.status,generating,final?.taskId,final?.replyId,renderEpoch]); // eslint-disable-line react-hooks/exhaustive-deps -- candidate is represented by the exact content key; disposal reads the conversation slot rather than callback identity.
 const dispatch=useCallback(async(request:ProgramUiInteractionRequest,env:unknown)=>{
   const slot=slotRef.current;
   if(!slot||!allowed(slot)||!latest.current.key||!slot.snapshot||!slot.controller||slot.pending||slot.claimed||slot.blocked||
      request.artifactId!==slot.snapshot.artifactId||request.revision!==slot.snapshot.revision||request.codeHash!==slot.snapshot.codeHash||
      request.expectedSequence!==slot.snapshot.sequence)return;
   slot.pending=true;slot.error=undefined;changed();
   try{
     const next=await slot.controller.dispatch(request.event,env,request.expectedSequence,slot.abort.signal);
     if(allowed(slot))slot.snapshot=next;
   }catch(error){if(allowed(slot)){
     const rejected=isProgramUiLocalEventRejection(error);
     slot.gestureEpoch=(slot.gestureEpoch??0)+1;
     slot.blocked=!rejected;
     slot.error=rejected?"本次操作超出界面已验证的交互约束，已保留当前状态。可继续其他操作。":"本地交互未确认，已保留原状态。请等待正式回复。";
   }}
   finally{slot.pending=false;if(allowed(slot))changed();}
 },[]);
 const claim=useCallback(async(binding:ProgramUiBinding,block:ProgramUiBlock,signal:AbortSignal)=>{
   const slot=slotRef.current;
   if(!slot||!allowed(slot)||!slot.controller||!slot.block||!slot.snapshot||
      latest.current.generating||latest.current.final?.taskId!==binding.taskId||latest.current.final.replyId!==binding.replyId||
      slot.candidate.taskId!==binding.taskId||slot.candidate.blockIndex!==binding.blockIndex||
      slot.snapshot.sequence===0||(!sameProgram(slot.block,block)&&!canAppendProgramUiRegion(slot.block,block)))return;
   // TypingReply and static ReplyDocument can mount in succession while
   // the authoritative GET is in flight. One conversation owns that read,
   // not the transient renderer. A caller's abort only abandons its waiter.
   // Keep the verified result in memory for the bounded same-reply handoff.
   if(!slot.promotion){
     slot.claimed=true;slot.promotionReplyId=binding.replyId;
     slot.promotion=(async()=>{
       try{
         for(let n=0;slot.pending&&n<100;n++){
           slot.abort.signal.throwIfAborted();if(!allowed(slot))return;
           await new Promise(r=>setTimeout(r,50));
         }
         if(slot.pending||!allowed(slot))return;
         const result=await slot.controller!.promote(binding.replyId,slot.abort.signal);
         if(!allowed(slot)||!sameProgram(result.block,block))return;
         return result.snapshot;
       }finally{
         slot.controller?.close();
         // Do not dispose the slot here: the final renderer may be remounting.
         // Existing conversation/owner revocation and the 6s handoff lease
         // still dispose it, and subsequent claims reuse the same read.
         if(allowed(slot))changed();
       }
     })();
   }
   if(slot.promotionReplyId!==binding.replyId)return;
   const snapshot=await slot.promotion;
   if(!allowed(slot)||signal.aborted||!snapshot)return;
   return structuredClone(snapshot);
 },[]);
 const slot=slotRef.current;
 const live=slot&&allowed(slot)&&key&&slot.block&&slot.snapshot?{
   candidate:slot.candidate,block:slot.block,snapshot:slot.snapshot,pending:slot.pending,error:slot.error,blocked:slot.blocked,gestureEpoch:slot.gestureEpoch,staging:Boolean(slot.stagingKey),transition:slot.transition}:undefined;
 const handoff=slot&&allowed(slot)&&!generating&&final?.taskId===slot.candidate.taskId&&slot.identity&&
   slot.snapshot&&slot.snapshot.sequence>0?{...final,blockIndex:slot.identity.blockIndex,codeHash:slot.identity.codeHash,...(slot.block?.artifact.regionManifest?{regionBase:slot.block}:{})}:undefined;
 return <Context.Provider value={{live,dispatch,claim,handoff}}>{children}</Context.Provider>;
}

/** A verified but uncommitted program has only this local renderer. All other
 * preview blocks remain inert, and no persistent action is available here. */
export function ProgramUiLiveCandidate({candidate,isDark}:{candidate:Candidate;isDark:boolean}){
 const {t,locale}=useUiPreferences();
 const reduced=useReducedMotion();
 const context=useProgramUiPreviewBridge(),container=useRef<HTMLDivElement>(null);
 const live=context?.live;
 if(!context||!live||candidateKey(live.candidate)!==candidateKey(candidate))return null;
 return <div ref={container} data-testid="program-local-live-preview">
   <p className="bm-program-host-status">{live.staging?t("正在加入新区域…","Adding verified region…"):t("可提前操作 · 回复仍在生成","Ready to interact · reply still generating")}</p>
   <ProgramUiRenderer key={live.gestureEpoch??0} executionMode="local" interactiveDisabled={live.blocked||live.staging} acceptedRegionTransition={live.transition} receipt={live.block.receipt} snapshot={live.snapshot} isDark={isDark} pending={live.pending}
     onEvent={live.blocked?undefined:request=>{
       const env=programUiInteractionEnvironment(container.current,request,isDark?"dark":"light",locale,reduced);
       void context.dispatch(request,env);
     }}/>
   {live.error&&<p className="bm-program-error" role="status">{t(live.error,live.error.startsWith("新增区域")?"New region failed state migration; confirmed interface and edits retained.":live.blocked?"Local interaction was not confirmed; previous state retained. Wait for the final reply.":"This interaction exceeded verified constraints. Current state retained; other controls remain available.")}</p>}
 </div>;
}
