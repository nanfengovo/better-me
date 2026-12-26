/** @jsxRuntime automatic */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { canonicalProgramUiJson, canAppendProgramUiRegion, isProgramUiLocalEventRejection, ProgramUiSnapshotSchema, type ProgramUiBlock, type ProgramUiSnapshot, type ProgramUiLocalSession } from "@better-me/agent-contracts";
import { captureIdentityLease, currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { ProgramUiInteractionError, runOwnedProgramUiEvent, type ProgramUiBinding } from "../../services/program-ui-client";
import { useProgramUiPreviewBridge } from "./ProgramUiPreviewBridge";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { programUiInteractionEnvironment } from "./ProgramUiPresentationEnv";
import { ProgramUiRenderer, type ProgramUiInteractionRequest } from "./ProgramUiRenderer";

const STORAGE_PREFIX="betterme.program-ui.snapshot.v1:";
const MAX_PER_OWNER=8;
function snapshotKey(owner:string,binding:ProgramUiBinding,artifact:ProgramUiBlock["artifact"]){
  return STORAGE_PREFIX+JSON.stringify([owner,binding.taskId,binding.replyId,binding.blockIndex,artifact.artifactId,artifact.revision,artifact.codeHash]);
}
function matchingSnapshot(candidate:ProgramUiSnapshot,initial:ProgramUiSnapshot){
  return candidate.artifactId===initial.artifactId&&candidate.revision===initial.revision&&candidate.codeHash===initial.codeHash&&candidate.sequence>=initial.sequence;
}
function restoredSnapshot(key:string|undefined,initial:ProgramUiSnapshot){
  if(!key)return initial;
  try{
    const value=window.localStorage.getItem(key);
    const parsed=ProgramUiSnapshotSchema.safeParse(value?JSON.parse(value):undefined);
    if(parsed.success&&matchingSnapshot(parsed.data,initial))return parsed.data;
  }catch{/* Corrupt or denied cache is not a Host receipt. */}
  return initial;
}
function saveSnapshot(key:string,owner:string,snapshot:ProgramUiSnapshot):boolean{
  try{
    const storage=window.localStorage;
    const items=Object.keys(storage).filter(candidate=>{
      if(!candidate.startsWith(STORAGE_PREFIX))return false;
      try{return JSON.parse(candidate.slice(STORAGE_PREFIX.length))[0]===owner;}catch{return false;}
    });
    // Remove only this owner's older program snapshots, never other account data.
    // The saved snapshot is a local preference, not server-side CAS history.
    for(const candidate of items.filter(candidate=>candidate!==key).slice(0,Math.max(0,items.length-(items.includes(key)?MAX_PER_OWNER:MAX_PER_OWNER-1))))storage.removeItem(candidate);
    storage.setItem(key,JSON.stringify(snapshot));return true;
  }catch{return false;}
}

export function ProgramUiHostView({block,binding,isDark,interactive,interactiveDisabled,scopeKey}:{block:ProgramUiBlock;binding:ProgramUiBinding;isDark:boolean;interactive:boolean;interactiveDisabled:boolean;scopeKey?:string}){
  const {t}=useUiPreferences();
  const epoch=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const owner=currentPrincipal()?.id;
  if(!owner)return <div className="bm-program-error" role="status">{t("请登录原 BetterMe 账号，未加载程序界面。","Sign in to the original BetterMe account to load this interface.")}</div>;
  const key=snapshotKey(owner,binding,block.artifact);
  return <OwnedProgramUiView key={JSON.stringify([epoch,key,scopeKey])} block={block} binding={binding} isDark={isDark}
    interactive={interactive} interactiveDisabled={interactiveDisabled} storageKey={key} owner={owner} enableLocalRuntime={import.meta.env?.DEV===true&&new URLSearchParams(window.location.search).get("programRuntime")==="local"}/>;
}

/** Internal keyed surface. Exported for isolated lifecycle tests; the public
 * wrapper above alone selects the runtime and current identity key. */
export function OwnedProgramUiView({block,binding,isDark,interactive,interactiveDisabled,storageKey,owner,enableLocalRuntime}:{
  block:ProgramUiBlock;binding:ProgramUiBinding;isDark:boolean;interactive:boolean;interactiveDisabled:boolean;storageKey:string;owner:string;enableLocalRuntime:boolean;
}){
  const {t,locale}=useUiPreferences();
  const reduced=useReducedMotion();
  const [snapshot,setSnapshot]=useState(()=>restoredSnapshot(storageKey,block.snapshot));
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const [blocked,setBlocked]=useState(false);
  const [gestureEpoch,setGestureEpoch]=useState(0);
  const [notPersisted,setNotPersisted]=useState(false);
  const current=useRef(snapshot);current.current=snapshot;
  const flight=useRef<AbortController|null>(null);
  const localSession=useRef<ProgramUiLocalSession|null>(null);
  // Temporary explicit developer opt-in until actual browser/desktop CSP,
  // WASM and lifecycle acceptance is complete. Never silently change the
  // execution mode of existing user artifacts or re-send failed inputs.
  const localMode=useRef(enableLocalRuntime).current;
  const bridge=useProgramUiPreviewBridge();
  const handoff=bridge?.handoff;
  const handoffMatch=handoff?.taskId===binding.taskId&&handoff.replyId===binding.replyId&&handoff.blockIndex===binding.blockIndex&&(handoff.codeHash===block.artifact.codeHash||Boolean(handoff.regionBase&&canAppendProgramUiRegion(handoff.regionBase,block)));
  const [handoffFinished,setHandoffFinished]=useState(false);
  const [handoffNotice,setHandoffNotice]=useState("");
  const [handoffInFlight,setHandoffInFlight]=useState(false);
  const handoffAbort=useRef<AbortController|null>(null);
  const awaitingHandoff=Boolean((handoffMatch||handoffInFlight)&&!handoffFinished);
  const container=useRef<HTMLDivElement|null>(null);
  const lastPersisted=useRef(0);
  const persistAfterFlight=useRef(false);
  const dirtyAccepted=useRef(false);
  const mounted=useRef(true);
  const viewLease=useRef(captureIdentityLease()).current;
  const activeLocalLease=useRef(interactive&&!interactiveDisabled);
  activeLocalLease.current=interactive&&!interactiveDisabled;
  function sameLease(){
    try{viewLease.assert();return currentPrincipal()?.id===owner&&viewLease.ownerId===owner;}
    catch{return false;}
  }
  function persist(value:ProgramUiSnapshot,explicitReset=false){
    if(!mounted.current||!sameLease())return;
    lastPersisted.current=performance.now();
    if(!explicitReset){
      const stored=restoredSnapshot(storageKey,block.snapshot);
      if(stored.sequence>=value.sequence){
        // Preserve a newer (or conflicting equal-sequence) checkpoint rather
        // than silently overwriting another mounted view's accepted state.
        dirtyAccepted.current=false;setNotPersisted(canonicalProgramUiJson(stored)!==canonicalProgramUiJson(value));return;
      }
    }
    const saved=saveSnapshot(storageKey,owner,value);dirtyAccepted.current=!saved;setNotPersisted(!saved);
  }
  function flushDirtyAccepted(){
    if(!dirtyAccepted.current||!localMode||!activeLocalLease.current||!sameLease())return;
    // Losing a scope must not regress a newer or equal-sequence checkpoint
    // held by a different mounted surface. Only acknowledged snapshots can
    // become dirty; a pending runtime call never enters this path.
    const value=current.current,stored=restoredSnapshot(storageKey,block.snapshot);
    if(stored.sequence>=value.sequence){dirtyAccepted.current=false;return;}
    if(saveSnapshot(storageKey,owner,value)){dirtyAccepted.current=false;lastPersisted.current=performance.now();}
  }
  useLayoutEffect(()=>{
    mounted.current=true;
    // A keyed replacement renders before the old view's cleanup. Reread the
    // synchronous checkpoint in this layout phase, before revealing stale UI.
    if(sameLease()){
      const stored=restoredSnapshot(storageKey,block.snapshot);
      if(stored.sequence>current.current.sequence){current.current=stored;setSnapshot(stored);}
    }
    const closeFlights=()=>{handoffAbort.current?.abort();flight.current?.abort();localSession.current?.close();localSession.current=null;};
    const leaving=()=>{flushDirtyAccepted();closeFlights();};
    window.addEventListener("pagehide",leaving);
    return()=>{
      window.removeEventListener("pagehide",leaving);
      flushDirtyAccepted();mounted.current=false;closeFlights();
    };
  },[]); // eslint-disable-line react-hooks/exhaustive-deps -- A keyed owned surface binds immutable storage, artifact and mount identity lease. Cleanup reads refs; no render-churn re-registration.
  useEffect(()=>{
    if(localMode&&!activeLocalLease.current){
      flight.current?.abort();
      localSession.current?.close();
      localSession.current=null;
    }
  },[localMode,interactive,interactiveDisabled]);
  const claim=bridge?.claim;
  useEffect(()=>{
    if(!handoffMatch||handoffFinished||!claim||handoffAbort.current&&!handoffAbort.current.signal.aborted)return;
    const lease=captureIdentityLease(),controller=new AbortController();
    // Never overwrite a previously accepted committed snapshot or an ongoing
    // committed input. The initial surface remains locked during handoff.
    if(current.current.sequence!==0||flight.current){setHandoffFinished(true);return;}
    handoffAbort.current=controller;setHandoffInFlight(true);
    void claim(binding,block,controller.signal).then(next=>{
      lease.assert();
      if(controller.signal.aborted||!mounted.current||current.current.sequence!==0||flight.current)return;
      if(next&&matchingSnapshot(next,block.snapshot)){
        current.current=next;setSnapshot(next);dirtyAccepted.current=true;persist(next);
      }else setHandoffNotice("正式界面已就绪；临时操作未迁移。");
    }).catch(()=>{
      if(!controller.signal.aborted&&mounted.current&&currentPrincipal()?.id===owner)setHandoffNotice("正式界面已就绪；临时操作未迁移。");
    }).finally(()=>{if(!controller.signal.aborted&&mounted.current)setHandoffFinished(true);});
  },[handoffMatch,handoffFinished,claim]); // eslint-disable-line react-hooks/exhaustive-deps -- The keyed owned view binds immutable artifact, reply, owner and storage key; object churn must not restart the one authority handoff.
  async function interact(request:ProgramUiInteractionRequest,rangeContinuous=false){
    if(request.event.type==="drag"&&request.event.origin==="pointer"&&!localMode)return;
    if(!mounted.current||!sameLease()||!interactive||interactiveDisabled||awaitingHandoff||blocked||flight.current||currentPrincipal()?.id!==owner||
      request.artifactId!==current.current.artifactId||request.revision!==current.current.revision||
      request.codeHash!==current.current.codeHash||request.expectedSequence!==current.current.sequence)return;
    const lease=captureIdentityLease();lease.assert();
    const controller=new AbortController();flight.current=controller;setPending(true);setError("");
    const env=programUiInteractionEnvironment(container.current,request,isDark?"dark":"light",locale,reduced);
    try{
      let next:ProgramUiSnapshot;
      if(localMode){
        if(!localSession.current){
          const {createBrowserProgramUiSession}=await import("../../services/program-ui-browser-runtime");
          lease.assert();
          if(!mounted.current||!activeLocalLease.current||controller.signal.aborted||flight.current!==controller)return;
          localSession.current=createBrowserProgramUiSession(block,()=>{
            lease.assert();
            if(!mounted.current||!activeLocalLease.current||currentPrincipal()?.id!==owner)throw Error("program_ui_binding_revoked");
          },current.current);
        }
        next=await localSession.current.dispatch(request.event,env,request.expectedSequence,controller.signal);
      }else next=await runOwnedProgramUiEvent(binding,{...request,env},{signal:controller.signal});
      lease.assert();
      if(!mounted.current||controller.signal.aborted||flight.current!==controller||currentPrincipal()?.id!==owner||(localMode&&!activeLocalLease.current))return;
      current.current=next;setSnapshot(next);dirtyAccepted.current=true;
      // Continuous playback and spatial samples are ephemeral; avoid synchronous storage at frame rate.
      // Explicit seeks and playback end are immediate checkpoints.
      const event=request.event;
      const timeline=event.type==="seek"?next.output.view.nodes.find(n=>n.id===event.target&&n.kind==="timeline"):undefined;
      const continuous=localMode&&rangeContinuous||event.type==="seek"&&event.origin==="playback"||event.type==="drag"&&event.origin==="pointer";
      if(persistAfterFlight.current||!continuous||performance.now()-lastPersisted.current>=1000||timeline?.kind==="timeline"&&timeline.positionMs===timeline.durationMs){persistAfterFlight.current=false;persist(next);}
    }catch(failure){
      if(!mounted.current||controller.signal.aborted||currentPrincipal()?.id!==owner)return;
      const localRejected=localMode&&isProgramUiLocalEventRejection(failure);
      if(localRejected){
        // These failures occur before LocalSession publishes its snapshot. End
        // the active gesture/playback and discard queued samples, without
        // resetting accepted data or submitting a second event.
        if(dirtyAccepted.current)persist(current.current);
        persistAfterFlight.current=false;
        setGestureEpoch(epoch=>epoch+1);
        setError("本次操作超出界面已验证的交互约束，已保留当前状态。可继续其他操作。");
      }else{
        setError(failure instanceof ProgramUiInteractionError?failure.message:"交互未确认，已保留原状态。没有自动重发。");
        // Unknown Host receipts remain blocked. A failed local worker can
        // only be explicitly reopened from the last accepted snapshot.
        setBlocked(true);
      }
    }finally{
      if(flight.current===controller){flight.current=null;if(mounted.current)setPending(false);}
    }
  }
  function checkpointContinuousInteraction(){if(localMode&&mounted.current&&activeLocalLease.current&&sameLease()&&!awaitingHandoff){persistAfterFlight.current=Boolean(flight.current);if(dirtyAccepted.current)persist(current.current);}}
  function restartLocalPreview(){
    if(pending||awaitingHandoff||!sameLease())return;
    // This does not invoke the runtime or claim any Host-side operation was undone.
    localSession.current?.close();localSession.current=null;
    const restore=localMode?current.current:block.snapshot;
    current.current=restore;setSnapshot(restore);dirtyAccepted.current=true;
    persist(restore,true);
    setBlocked(false);setError("");
  }
  return <div ref={container} className="bm-program-host-view" data-program-runtime={localMode?"experimental-local-worker":"host"}>
    <ProgramUiRenderer executionMode={localMode?"local":"host"} key={snapshot.artifactId+":"+snapshot.revision+":"+ (blocked?"blocked":"active")+":"+gestureEpoch} receipt={block.receipt} snapshot={snapshot} isDark={isDark}
      onEvent={interactive&&!blocked?(request,continuous)=>void interact(request,continuous):undefined} pending={pending||awaitingHandoff} interactiveDisabled={interactiveDisabled||awaitingHandoff} onPlaybackStop={checkpointContinuousInteraction} onDragStop={checkpointContinuousInteraction}/>
    {error&&<div className="bm-program-error" role="status">{t(error,blocked?"Interaction was not confirmed; the previous state was retained. No automatic replay.":"This interaction exceeded the verified constraints. Current state retained; other controls remain available.")} {blocked&&<button disabled={pending||interactiveDisabled} type="button" onClick={restartLocalPreview}>{localMode?t("从当前状态恢复","Resume from current state"):t("重新打开初始预览","Reopen initial preview")}</button>}</div>}
    {handoffNotice&&<p className="bm-program-host-status" role="status">{t(handoffNotice,"Final interface is ready; temporary interactions were not transferred.")}</p>}
    {notPersisted&&<p className="bm-program-host-status" role="status">{t("浏览器未能保存本地状态，刷新可能恢复初始视图。","Browser could not save local state; refreshing may restore the initial view.")}</p>}
  </div>;
}
