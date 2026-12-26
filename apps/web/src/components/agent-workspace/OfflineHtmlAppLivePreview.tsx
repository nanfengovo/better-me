/** @jsxRuntime automatic */
import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from "react";
import type {OfflineHtmlPreviewReadResponse,TaskAgUiProjection} from "@better-me/agent-contracts";
import {captureIdentityLease,currentPrincipal,identityGenerationSnapshot,subscribeIdentityChange} from "../../lib/identity";
import type {AgentExecutionState} from "../agent-visualizer/execution-state";
import {offlineHtmlPreviewExperimentEnabled} from "../../lib/offline-html-preview-transport";
import {readOwnedOfflineHtmlPreview} from "../../services/offline-html-preview-client";
import {OfflineHtmlAppPreviewSurface} from "./OfflineHtmlAppPreview";

type Props={scopeKey?:string;latestUserId?:string;stream?:AgentExecutionState|null;progress?:TaskAgUiProjection;generating:boolean};

function candidateFor({scopeKey,latestUserId,stream,progress,generating}:Props,owner:string|undefined,epoch:string){
  const active=stream?.offlineHtmlPreview?.active;
  if(!active||!generating||!owner||!scopeKey||!latestUserId||progress?.status!=="running"||
     !stream?.taskId||stream.taskId!==progress.taskId||stream.previewPrincipalId!==owner||stream.previewIdentityGeneration!==epoch||
     ["completed","failed","cancelled"].includes(stream.phase)||progress.chatStage==="stopped"||progress.chatStage==="ready"||progress.chatStage==="retry")return;
  const {identity,transport}=active;
  if(transport.signal.aborted||transport.ownerId!==owner||transport.generation!==epoch||transport.rootScopeKey!==scopeKey||transport.latestUserId!==latestUserId||
     identity.taskId!==stream.taskId||identity.ownerId!==owner||identity.scopeKey!==scopeKey||identity.turn!==transport.turn||
     identity.revision!==progress.revision||identity.expiresAt<=Date.now())return;
  return active;
}
function candidateKey(active:NonNullable<ReturnType<typeof candidateFor>>){
  const {identity,transport}=active;
  return JSON.stringify([identity.taskId,identity.turn,identity.revision,identity.attemptId,identity.artifactId,identity.codeHash,identity.previewHash,transport.rootScopeKey,transport.ownerId,transport.generation,transport.latestUserId]);
}

/** Only authenticated live ready metadata can mount this opt-in dev surface.
 * Ordinary chats, historical replies, and untrusted model text never query it. */
export function OfflineHtmlAppLivePreview(props:Props){
  return offlineHtmlPreviewExperimentEnabled()?<OfflineHtmlAppLiveSurface {...props}/>:null;
}

/** Internal dev-only live surface; also used for isolated lifecycle tests. */
export function OfflineHtmlAppLiveSurface(props:Props){
  const epoch=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const signal=props.stream?.offlineHtmlPreview?.active?.transport.signal;
  const subscribe=useCallback((notify:()=>void)=>{signal?.addEventListener("abort",notify);return()=>signal?.removeEventListener("abort",notify);},[signal]);
  const connected=useCallback(()=>Boolean(signal&&!signal.aborted),[signal]);
  const connectionCurrent=useSyncExternalStore(subscribe,connected,()=>false);
  const c=connectionCurrent?candidateFor(props,currentPrincipal()?.id,epoch):undefined;
  const key=c&&candidateKey(c);
  const current=useRef(c);current.current=c;
  const [authorized,setAuthorized]=useState<{key:string;preview:OfflineHtmlPreviewReadResponse}|undefined>(undefined);
  const retired=useRef(new Set<string>());
  const started=useRef(new Set<string>());
  const visible=authorized&&key===authorized.key&&authorized.preview.authority.expiresAt>Date.now()&&!retired.current.has(authorized.key);
  if(authorized&&!visible)retired.current.add(authorized.key);
  useEffect(()=>{
    if(!key||retired.current.has(key)||started.current.has(key))return;
    const selected=current.current;
    if(!selected||candidateKey(selected)!==key)return;
    const controller=new AbortController(),lease=captureIdentityLease();
    const readSignal=AbortSignal.any([controller.signal,lease.signal,selected.transport.signal]);
    const exact=()=>{
      lease.assert();readSignal.throwIfAborted();
      const active=current.current;
      if(!active||candidateKey(active)!==key||active.transport!==selected.transport)throw Error("offline_html_preview_superseded");
    };
    // StrictMode's discarded setup must not issue a GET.
    queueMicrotask(()=>{void(async()=>{
      if(readSignal.aborted||started.current.has(key))return;
      started.current.add(key);
      try{
        exact();
        const {identity}=selected;
        const preview=await readOwnedOfflineHtmlPreview({taskId:identity.taskId,turn:identity.turn,revision:identity.revision,scopeKey:identity.scopeKey},
          {signal:readSignal,assertCurrent:exact,expectedIdentity:identity});
        exact();
        if(preview)setAuthorized({key,preview});
      }catch{/* No retries on missing/stale/denied metadata, no model call. */}
    })();});
    return()=>controller.abort();
  },[key]);
  useEffect(()=>{
    if(!authorized||!visible)return;
    const ttl=Math.max(0,Math.min(30_000,authorized.preview.authority.expiresAt-Date.now()));
    const timer=setTimeout(()=>{retired.current.add(authorized.key);setAuthorized(undefined);},ttl);
    return()=>clearTimeout(timer);
  },[authorized,visible]);
  if(!visible||!authorized)return null;
  const {block,authority}=authorized.preview;
  return <div className="bm-offline-live-preview" data-testid="offline-html-live-preview">
    <p className="bm-program-host-status">生成中 · 临时安全静态预览，未提交，结束后收回</p>
    <OfflineHtmlAppPreviewSurface key={authorized.key} block={block} authority={authority} active devEnabled/>
  </div>;
}
