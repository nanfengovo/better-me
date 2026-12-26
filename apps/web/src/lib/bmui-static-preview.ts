import { bmuiStaticProjectionDigest,type AgentExecutionEvent,type ProgramUiOutput } from "@better-me/agent-contracts";
import { captureIdentityLease,currentPrincipal,identityGenerationSnapshot } from "./identity";

export type BmuiStaticEvent=Extract<AgentExecutionEvent,{type:"bmui_static_preview"}>;
export type BmuiTransportScope={
 taskId:string;
 turnRevision:number;
 ownerId:string;
 rootScopeKey:string;
};
type TransportBinding=BmuiTransportScope&{generation:string;signal:AbortSignal;invalidate:()=>void};
type BoundEvent={transport:TransportBinding;integrity:boolean};
// Not a global task/content cache. Only the actual parsed SSE event object
// carries its local, in-memory observation permission; cloned/replayed events
// cannot forge it. The weak association disappears with that event.
const bindings=new WeakMap<BmuiStaticEvent,BoundEvent>();

export function bmuiStaticPreviewExperimentEnabled():boolean{
 return import.meta.env?.DEV===true&&typeof window!=="undefined"&&new URLSearchParams(window.location.search).get("bmuiStaticPreview")==="1";
}
export function beginBmuiStaticTransport(scope:BmuiTransportScope,signal?:AbortSignal){
 const owner=captureIdentityLease();
 if(!scope.taskId||!scope.rootScopeKey||!scope.ownerId||owner.ownerId!==scope.ownerId||
   !Number.isSafeInteger(scope.turnRevision)||scope.turnRevision<1||signal?.aborted||owner.signal.aborted)return;
 const epoch=identityGenerationSnapshot();
 const controller=new AbortController();
 const bound:TransportBinding=Object.freeze({...scope,generation:epoch,signal:AbortSignal.any([controller.signal,owner.signal,...(signal?[signal]:[])]),invalidate:()=>controller.abort()});
 return {
  bind(event:BmuiStaticEvent):boolean{
   if(bound.signal.aborted||event.taskId!==bound.taskId||event.turnRevision!==bound.turnRevision||currentPrincipal()?.id!==bound.ownerId||identityGenerationSnapshot()!==bound.generation)return false;
   const integrity=!event.projection||event.projectionDigest===bmuiStaticProjectionDigest(event.projection);
   bindings.set(event,{transport:bound,integrity});
   return true;
  },
  close:()=>controller.abort(),
 };
}
export function boundBmuiEvent(event:BmuiStaticEvent):BoundEvent|undefined{
 const binding=bindings.get(event);
 if(!binding||binding.transport.signal.aborted||currentPrincipal()?.id!==binding.transport.ownerId||identityGenerationSnapshot()!==binding.transport.generation)return;
 return binding;
}

type Unit={
 unitId:string;
 unitRevision:number;
 status:BmuiStaticEvent["status"];
 projection?:ProgramUiOutput;
};
type Active={
 transport:TransportBinding;
 attemptId:string;
 surfaceId:string;
 responseId:string;
 units:readonly Unit[];
};
export type BmuiPreviewState={
 taskId:string;
 turnRevision:number;
 rootScopeKey:string;
 ownerId:string;
 generation:string;
 active?:Active;
 retired:readonly string[];
 blocked?:true;
};
/** Keep tombstones for the current run even after a boundary is cleared. */
export function retireBmuiPreview(state:BmuiPreviewState|undefined):BmuiPreviewState|undefined{
 if(!state?.active)return state;
 const retired=[...state.retired,state.active.attemptId];
 if(retired.length>128)return {...state,active:undefined,blocked:true};
 return {...state,active:undefined,retired};
}
const same=(state:BmuiPreviewState,scope:TransportBinding)=>state.taskId===scope.taskId&&state.rootScopeKey===scope.rootScopeKey&&
  state.turnRevision===scope.turnRevision&&state.ownerId===scope.ownerId&&state.generation===scope.generation;
const terminalUnit=(status:Unit["status"])=>status==="degraded"||status==="revoked";
export function applyBmuiPreview(state:BmuiPreviewState|undefined,event:BmuiStaticEvent,binding:BoundEvent):BmuiPreviewState|undefined{
 const transport=binding.transport;
 if(state&&!same(state,transport))return retireBmuiPreview(state);
 const current:BmuiPreviewState=state??{
  taskId:transport.taskId,turnRevision:transport.turnRevision,rootScopeKey:transport.rootScopeKey,ownerId:transport.ownerId,generation:transport.generation,retired:[],
 };
 if(current.blocked||current.retired.includes(event.attemptId))return current;
 const sameAttempt=current.active?.attemptId===event.attemptId;
 let base=sameAttempt?current:retireBmuiPreview(current)!;
 if(base.blocked)return base;
 let active=base.active;
 if(active&&(active.surfaceId!==event.surfaceId||active.responseId!==event.responseId))return retireBmuiPreview(base);
 if(!active){
  active={transport,attemptId:event.attemptId,surfaceId:event.surfaceId,responseId:event.responseId,units:[]};
  base={...base,active};
 }
 // A new connection must never restore an old projection just because its
 // receipt is replayed. Only a strictly newer unit revision can supply a new
 // projection. Retain all unit tombstones across reconnects.
 if(active.transport!==transport){
  active={...active,transport,units:active.units.map(({projection:_projection,...unit})=>unit)};
  base={...base,active};
 }
 const prior=active.units.find(unit=>unit.unitId===event.unitId);
 if(prior&&(event.unitRevision<=prior.unitRevision||terminalUnit(prior.status)||prior.status==="sealed"&&event.status!=="revoked"&&event.status!=="degraded"))return base;
 const status=binding.integrity?event.status:"degraded";
 const unit:Unit={unitId:event.unitId,unitRevision:event.unitRevision,status,
  ...(binding.integrity&&(status==="preview"||status==="sealed")&&event.projection?{projection:event.projection}:{}),
 };
 const units=[...active.units.filter(item=>item.unitId!==unit.unitId),unit].sort((a,b)=>Number(a.unitId.slice(5))-Number(b.unitId.slice(5)));
 return {...base,active:{...active,units}};
}
