/** @jsxRuntime automatic */
import { useCallback,useLayoutEffect,useMemo,useRef,useSyncExternalStore,type CSSProperties,type ReactNode } from "react";
import { ProgramUiOutputSchema,type ProgramUiOutput,type TaskAgUiProjection } from "@better-me/agent-contracts";
import { currentPrincipal,identityGenerationSnapshot,subscribeIdentityChange } from "../../lib/identity";
import type { BmuiPreviewState } from "../../lib/bmui-static-preview";
import type { UiTranslator } from "../../lib/ui-preferences";
import "./bmui-static-preview.css";

type UnitView={unitId:string;unitRevision:number;projection:ProgramUiOutput};
type Options={
 state?:BmuiPreviewState;
 scopeKey?:string;
 taskId?:string;
 progress?:TaskAgUiProjection;
 ownerId?:string;
 identityGeneration?:string;
};
export function useBmuiStaticPreview({state,scopeKey,taskId,progress,ownerId,identityGeneration}:Options):readonly UnitView[]{
 const epoch=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
 const signal=state?.active?.transport.signal;
 const subscribe=useCallback((notify:()=>void)=>{
  signal?.addEventListener("abort",notify);
  return ()=>signal?.removeEventListener("abort",notify);
 },[signal]);
 const read=useCallback(()=>Boolean(signal&&!signal.aborted),[signal]);
 const live=useSyncExternalStore(subscribe,read,()=>false);
 // A durable terminal task snapshot may beat the execution terminal frame.
 // Its same-scope authority immediately invalidates this transient transport.
 const active=state?.active;
 const terminalScopes=useRef(new Set<string>());
 const authorityKey=active&&JSON.stringify([active.transport.ownerId,active.transport.generation,active.transport.rootScopeKey,active.transport.taskId,active.transport.turnRevision]);
 useLayoutEffect(()=>{
  if(active&&authorityKey&&scopeKey===active.transport.rootScopeKey&&taskId===active.transport.taskId&&
    ownerId===active.transport.ownerId&&active.transport.generation===epoch&&progress&&progress.taskId===taskId&&
    progress.revision>=active.transport.turnRevision&&progress.status!=="running"){
    if(terminalScopes.current.size<128)terminalScopes.current.add(authorityKey);
    active.transport.invalidate();
  }
 },[active,authorityKey,scopeKey,taskId,ownerId,epoch,progress]);
 if(!authorityKey||terminalScopes.current.size>=128||terminalScopes.current.has(authorityKey)||!live||!state?.active||!scopeKey||scopeKey!==state.rootScopeKey||!taskId||taskId!==state.taskId||
   !progress||progress.status!=="running"||progress.taskId!==state.taskId||progress.revision<state.turnRevision||
   !ownerId||ownerId!==state.ownerId||ownerId!==currentPrincipal()?.id||identityGeneration!==epoch||state.generation!==epoch||
   state.active.transport.taskId!==state.taskId||state.active.transport.turnRevision!==state.turnRevision||state.active.transport.rootScopeKey!==state.rootScopeKey||
   state.active.transport.ownerId!==state.ownerId||state.active.transport.generation!==state.generation)return [];
 return state.active.units.flatMap(unit=>unit.projection&&(unit.status==="preview"||unit.status==="sealed")
  ?[{unitId:unit.unitId,unitRevision:unit.unitRevision,projection:unit.projection}]:[]);
}

/** Literal-only original native renderer. No executable widgets, synthetic
 * ProgramUiReceipt, HTML interpretation, or action callback. */
function StaticTree({projection}:{projection:ProgramUiOutput}){
 const validated=useMemo(()=>{
  const parsed=ProgramUiOutputSchema.safeParse(projection);
  if(!parsed.success||parsed.data.state!==null||parsed.data.draw.length||parsed.data.view.nodes.some(node=>!["stack","grid","text","metric"].includes(node.kind)))return;
  return parsed.data;
 },[projection]);
 if(!validated)return null;
 const nodes=new Map(validated.view.nodes.map(node=>[node.id,node]));
 function render(id:string):ReactNode{
  const node=nodes.get(id);
  if(!node)return null;
  switch(node.kind){
   case "stack":return <div key={id} data-bmui-node={id} className={"bm-bmui-stack "+(node.direction==="row"?"is-row":"")}>{node.children.map(render)}</div>;
   case "grid":return <div key={id} data-bmui-node={id} className="bm-bmui-grid" data-columns={node.columns} style={{"--bmui-columns":node.columns} as CSSProperties}>{node.children.map(render)}</div>;
   case "text":return node.variant==="heading"
    ?<h3 key={id} data-bmui-node={id} className="bm-bmui-heading">{node.text}</h3>
    :<p key={id} data-bmui-node={id} className={"bm-bmui-text"+(node.variant==="caption"?" is-caption":"")}>{node.text}</p>;
   case "metric":return <dl key={id} data-bmui-node={id} className="bm-bmui-metric"><dt>{node.label}</dt><dd>{node.value}</dd></dl>;
   default:return null;
  }
 }
 return render(validated.view.root);
}
export function BmuiStaticPreview({units,t,isDark}:{
 units:readonly UnitView[];t:UiTranslator;isDark:boolean;
}){
 if(!units.length)return null;
 return <section className={"bm-bmui-static-preview"+(isDark?" is-dark":"")} data-testid="bmui-static-preview" aria-label={t("正在生成 · 静态预览","Generating · static preview")} aria-live="off">
  <div className="bm-bmui-preview-label">{t("正在生成 · 静态预览","Generating · static preview")}</div>
  {units.map(unit=><div key={unit.unitId} className="bm-bmui-unit" data-bmui-unit={unit.unitId} data-bmui-revision={unit.unitRevision}><StaticTree projection={unit.projection}/></div>)}
 </section>;
}
