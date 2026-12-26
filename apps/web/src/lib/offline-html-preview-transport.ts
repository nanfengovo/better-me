import {canonicalProgramUiJson,type AgentExecutionEvent,type OfflineHtmlPreviewReadIdentity} from "@better-me/agent-contracts";
import {captureIdentityLease,currentPrincipal,identityGenerationSnapshot} from "./identity";

type ReadyEvent=Extract<AgentExecutionEvent,{type:"offline_html_preview"}>;
export type OfflineHtmlTransportScope={taskId:string;turn:number;ownerId:string;rootScopeKey:string;latestUserId:string};
type TransportBinding=OfflineHtmlTransportScope&{generation:string;signal:AbortSignal};
const bindings=new WeakMap<ReadyEvent,TransportBinding>();

export function offlineHtmlPreviewExperimentEnabled():boolean{
  return import.meta.env?.DEV===true&&typeof window!=="undefined"&&window.location.protocol==="http:"&&
    ["localhost","127.0.0.1","[::1]"].includes(window.location.hostname)&&new URLSearchParams(window.location.search).get("offlineHtmlPreview")==="static";
}
const matching=(identity:OfflineHtmlPreviewReadIdentity,transport:TransportBinding)=>
  identity.ownerId===transport.ownerId&&identity.taskId===transport.taskId&&identity.turn===transport.turn&&identity.scopeKey===transport.rootScopeKey&&identity.sourceFree===true;

/** Only the actual authenticated SSE parser can attach a local connection
 * lifetime. Serialized/replayed metadata cannot construct this permission. */
export function beginOfflineHtmlPreviewTransport(scope:OfflineHtmlTransportScope,signal?:AbortSignal){
  const lease=captureIdentityLease();
  if(!scope.taskId||!scope.rootScopeKey||!scope.latestUserId||!scope.ownerId||scope.ownerId!==lease.ownerId||
     !Number.isSafeInteger(scope.turn)||scope.turn<1||signal?.aborted||lease.signal.aborted)return;
  const controller=new AbortController();
  const bound:TransportBinding=Object.freeze({...scope,generation:identityGenerationSnapshot(),signal:AbortSignal.any([lease.signal,controller.signal,...(signal?[signal]:[])])});
  return {
    bind(event:ReadyEvent):boolean{
      if(bound.signal.aborted||event.taskId!==bound.taskId||currentPrincipal()?.id!==bound.ownerId||identityGenerationSnapshot()!==bound.generation||
         event.identity&&!matching(event.identity,bound))return false;
      bindings.set(event,bound);return true;
    },
    close:()=>controller.abort(),
  };
}
export function boundOfflineHtmlPreviewEvent(event:ReadyEvent){
  const transport=bindings.get(event);
  if(!transport||transport.signal.aborted||currentPrincipal()?.id!==transport.ownerId||identityGenerationSnapshot()!==transport.generation)return;
  return transport;
}

export type OfflineHtmlPreviewState={
  scope:OfflineHtmlTransportScope;generation:string;
  active?:{identity:OfflineHtmlPreviewReadIdentity;transport:TransportBinding};
  retired:readonly string[];blocked?:true;
};
export function retireOfflineHtmlPreview(state:OfflineHtmlPreviewState|undefined,attemptId?:string):OfflineHtmlPreviewState|undefined{
  if(!state)return;
  const retired=[...new Set([...state.retired,...(state.active?[state.active.identity.attemptId]:[]),...(attemptId?[attemptId]:[])])];
  if(retired.length>128)return {...state,active:undefined,blocked:true};
  return {...state,active:undefined,retired};
}
const sameScope=(scope:OfflineHtmlTransportScope,transport:TransportBinding)=>
  scope.taskId===transport.taskId&&scope.ownerId===transport.ownerId&&scope.turn===transport.turn&&scope.rootScopeKey===transport.rootScopeKey&&scope.latestUserId===transport.latestUserId;

export function applyOfflineHtmlPreview(state:OfflineHtmlPreviewState|undefined,event:ReadyEvent,transport:TransportBinding):OfflineHtmlPreviewState|undefined{
  if(state&&(!sameScope(state.scope,transport)||state.generation!==transport.generation))return retireOfflineHtmlPreview(state);
  const {taskId,turn,ownerId,rootScopeKey,latestUserId,generation}=transport;
  const base:OfflineHtmlPreviewState=state??{scope:{taskId,turn,ownerId,rootScopeKey,latestUserId},generation,retired:[]};
  if(event.status==="revoked"||!event.identity)return retireOfflineHtmlPreview(base,event.identity?.attemptId);
  if(base.blocked||base.retired.includes(event.identity.attemptId))return base;
  if(event.identity.expiresAt<=Date.now())return retireOfflineHtmlPreview(base,event.identity.attemptId);
  if(base.active?.identity.attemptId===event.identity.attemptId){
    // A disconnected stream, a conflicting identity or a replay must never
    // grant the previous attempt anew.
    return base.active.transport===transport&&canonicalProgramUiJson(base.active.identity)===canonicalProgramUiJson(event.identity)
      ?base:retireOfflineHtmlPreview(base,event.identity.attemptId);
  }
  const prior=retireOfflineHtmlPreview(base)!;
  if(prior.blocked)return prior;
  return {...prior,active:{transport,identity:event.identity}};
}
