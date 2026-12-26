import hash from "hash.js";
import {
 PROGRAM_UI_LIMITS, PROGRAM_UI_RUNTIME, PROGRAM_UI_GUEST_JSON_DEPTH, ProgramUiVerifiedArtifactSchema, ProgramUiSnapshotSchema,
 ProgramUiEventSchema, ProgramUiEnvSchema, ProgramUiOutputSchema, programUiPointInBox, programUiDragBox,
 type ProgramUiDraft, type ProgramUiModelDraft, type ProgramUiVerifiedArtifact, type ProgramUiSnapshot, type ProgramUiEvent, type ProgramUiEnv, type ProgramUiOutput,
} from "./program-ui.js";

/** Shared pure execution contract. This module DOES NOT evaluate code. The
 * guest wrapper is input data exclusively for a bounded QuickJS isolate. */
export function canonicalProgramUiJson(value:unknown):string {
  if(value===null||typeof value!=="object")return JSON.stringify(value)??"null";
  if(Array.isArray(value))return "["+value.map(canonicalProgramUiJson).join(",")+"]";
  const record=value as Record<string,unknown>;
  return "{"+Object.keys(record).filter(key=>record[key]!==undefined).sort().map(key=>JSON.stringify(key)+":"+canonicalProgramUiJson(record[key])).join(",")+"}";
}
/** Identity of a closed model draft, scoped to the task. This digest only
 * correlates a preview with later verification, never grants execution. */
export function programUiModelCandidateDigest(taskId:string,draft:ProgramUiModelDraft):string {
 return hash.sha256().update(canonicalProgramUiJson(["program-candidate-v1",taskId,draft])).digest("hex");
}
export function programUiArtifactDigest(draft:ProgramUiDraft,identity:{artifactId:string;revision:number}):string{
  return hash.sha256().update(canonicalProgramUiJson({profile:PROGRAM_UI_RUNTIME,...identity,draft})).digest("hex");
}

// Only this trusted wrapper enters the preexisting JSON-only Worker. The model
// expression is a quoted data string, evaluated solely inside a fresh QuickJS
// context. Capture trusted intrinsics before evaluating any untrusted code.
// The wrapper serializes plain JSON itself so NaN/getters/toJSON cannot silently
// become valid values in the generic worker's outer JSON.stringify.
// A raw marker is outside the JSON serializer's output language. It can only
// classify rejected output, never authorize data or run a returned function.
export const PROGRAM_UI_RETURNED_FUNCTION="!program_ui_returned_function" as const;
/** JSON string emitted by the trusted region aggregate when the reducer has
 * no result. It is only a rejection diagnostic, never a valid projection. */
export const PROGRAM_UI_REGION_REDUCER_UNDEFINED="!program_ui_region_reducer_return_undefined" as const;
export const programUiGuestWrapper=(source:string)=>`(input)=>{
 const _ev=eval,_apply=Reflect.apply,_describe=Function.prototype.toString,_trim=String.prototype.trim;
 const _own=Reflect.ownKeys,_desc=Object.getOwnPropertyDescriptor,_proto=Object.getPrototypeOf,_objectProto=Object.prototype,_arrayProto=Array.prototype,_array=Array.isArray,_finite=Number.isFinite,_string=JSON.stringify,_def=Object.defineProperty,_Error=Error,_has=Object.prototype.hasOwnProperty;
 const _err=()=>{throw new _Error("invalid_program_json")};
 const _src=${JSON.stringify(source)};
 const _trimmed=_apply(_trim,_src,[]);
 for(const k of ["Date","Promise","setTimeout","clearTimeout","setInterval","clearInterval","queueMicrotask","performance","crypto","fetch","WebSocket","XMLHttpRequest","window","document","localStorage","sessionStorage","Worker","SharedWorker","ServiceWorker","require","process","Buffer","navigator","console","postMessage","MessageChannel","Deno","Bun","WebAssembly","SharedArrayBuffer","Atomics"]){
   _def(globalThis,k,{value:undefined,writable:false,configurable:false});
 }
 _def(Math,"random",{value:()=>{throw new _Error("ambient_random_disabled")},writable:false,configurable:false});
 const guest=_ev('"use strict";('+_src+'\\n)');
 if(typeof guest!=="function")_err();
 const _actual=_apply(_describe,guest,[]);
 if(_actual!==_trimmed&&_trimmed!=="("+_actual+")")_err();
 const output=_apply(guest,undefined,[input]);
 if(typeof output==="function")return ${JSON.stringify(PROGRAM_UI_RETURNED_FUNCTION)};
 let count=0;
 function json(v,depth){
   if(++count>32768||depth>${PROGRAM_UI_GUEST_JSON_DEPTH})_err();
   if(v===null||typeof v==="boolean")return _string(v);
   if(typeof v==="number"){if(!_finite(v))_err();return _string(v);}
   if(typeof v==="string"){if(v.length>8192)_err();return _string(v);}
   if(typeof v!=="object")_err();
   const arr=_array(v), keys=_own(v), proto=_proto(v);
   if(arr ? proto!==_arrayProto||keys.length!==v.length+1||v.length>4096 : proto!==_objectProto&&proto!==null||keys.length>4096)_err();
   let result=arr?"[":"{",sep="";
   for(let i=0;i<keys.length;i++){
     const k=keys[i];if(typeof k!=="string"||k==="__proto__"||k==="constructor"||k==="prototype"||k.length>128)_err();
     if(arr&&k==="length")continue;
     if(arr&&k!==""+(result==="["?0:i))_err();
     const d=_desc(v,k);if(!d||!d.enumerable||!_apply(_has,d,["value"]))_err();
     result+=sep+(arr?"":_string(k)+":")+json(d.value,depth+1);sep=",";
     if(result.length>${PROGRAM_UI_LIMITS.outputBytes})_err();
   }
   return result+(arr?"]":"}");
 }
 return json(output,0);
}`;

/** These errors occur before a bounded local session commits a snapshot.
 * Do not apply this classifier to a remote Host operation: its receipt may
 * be missing after a commit. */
export function isProgramUiLocalEventRejection(error:unknown):boolean{
 return error instanceof Error&&["program_ui_drag_mismatch","program_ui_slider_mismatch","program_ui_timeline_mismatch","program_ui_toggle_mismatch","program_ui_choice_mismatch","program_ui_event_not_allowed"].includes(error.message);
}

export function assertProgramUiEvent(snapshot:ProgramUiSnapshot,event:ProgramUiEvent){
  if(event.type==="init")throw new Error("program_ui_event_not_allowed");
  if(event.type==="reset"||event.type==="tick")return;
  const node=snapshot.output.view.nodes.find(n=>n.id===event.target);
  if(event.type==="press"&&node?.kind==="button"&&!node.disabled&&node.selected!==true)return;
  if(event.type==="toggle"&&node?.kind==="toggle"&&!node.disabled&&node.checked!==event.checked)return;
  if(event.type==="input"&&node?.kind==="slider"&&!node.disabled&&event.value>=node.min&&event.value<=node.max){
    const steps=(event.value-node.min)/node.step;
    if(Math.abs(steps-Math.round(steps))<1e-6)return;
  }
  if(event.type==="seek"&&node?.kind==="timeline"&&!node.disabled&&event.positionMs<=node.durationMs)return;
  if(event.type==="drag"&&node?.kind==="scene"){
    const draw=snapshot.output.draw.find(d=>d.sceneId===node.id);
    if(draw?.drag?.shapeId===event.shapeId&&!draw.drag.disabled&&programUiPointInBox(programUiDragBox(draw),event.x,event.y))return;
  }
  if(event.type==="pointer"&&node?.kind==="scene"){
    const box=snapshot.output.draw.find(d=>d.sceneId===node.id)?.viewBox;
    if(box&&event.x>=box[0]&&event.y>=box[1]&&event.x<=box[0]+box[2]&&event.y<=box[1]+box[3])return;
  }
  throw new Error("program_ui_event_not_allowed");
}


export interface PreparedProgramUiEvent {
 artifact: ProgramUiVerifiedArtifact;
 snapshot: ProgramUiSnapshot;
 event: ProgramUiEvent;
 env: ProgramUiEnv;
 state: ProgramUiDraft["initialState"];
}
export function prepareProgramUiEvent(rawArtifact:unknown,rawSnapshot:unknown,rawEvent:unknown,rawEnv:unknown,expectedSequence:number):PreparedProgramUiEvent {
 const artifact=ProgramUiVerifiedArtifactSchema.safeParse(rawArtifact);
 if(!artifact.success)throw new Error("program_ui_artifact_invalid");
 const {artifactId,revision,codeHash,...draft}=artifact.data;
 if(programUiArtifactDigest(draft,{artifactId,revision})!==codeHash)throw new Error("program_ui_artifact_integrity");
 const snapshot=ProgramUiSnapshotSchema.safeParse(rawSnapshot);
 if(!snapshot.success||snapshot.data.artifactId!==artifactId||snapshot.data.revision!==revision||snapshot.data.codeHash!==codeHash)throw new Error("program_ui_binding_mismatch");
 if(!Number.isSafeInteger(expectedSequence)||snapshot.data.sequence!==expectedSequence||snapshot.data.sequence>=Number.MAX_SAFE_INTEGER)throw new Error("program_ui_stale_sequence");
 const event=ProgramUiEventSchema.safeParse(rawEvent),env=ProgramUiEnvSchema.safeParse(rawEnv);
 if(!event.success||!env.success)throw new Error("program_ui_event_invalid");
 assertProgramUiEvent(snapshot.data,event.data);
 return {artifact:artifact.data,snapshot:snapshot.data,event:event.data,env:env.data,state:event.data.type==="reset"?artifact.data.initialState:snapshot.data.output.state};
}
export function finalizeProgramUiEvent(prepared:PreparedProgramUiEvent,rawOutput:unknown):ProgramUiSnapshot {
 const output:ProgramUiOutput=ProgramUiOutputSchema.parse(rawOutput);
 if(prepared.event.type==="press"){
   const target=prepared.event.target;
   const before=prepared.snapshot.output.view.nodes;
   const old=before.find(n=>n.id===target);
   if(old?.kind==="button"&&old.selected!==undefined){
     const group=before.find(n=>n.kind==="stack"&&n.role==="choice"&&n.children.includes(target));
     const nextGroup=output.view.nodes.find(n=>n.id===group?.id);
     const next=output.view.nodes.find(n=>n.id===target);
     // Choosing a radio must confirm that exact option in the same group.
     // Navigation and submit remain independent, ordinary press actions.
     if(nextGroup?.kind!=="stack"||nextGroup.role!=="choice"||!nextGroup.children.includes(target)||
       next?.kind!=="button"||next.selected!==true)throw Error("program_ui_choice_mismatch");
   }
 }
 if(prepared.event.type==="seek"){
   const e=prepared.event;
   const old=prepared.snapshot.output.view.nodes.find(n=>n.id===e.target);
   const next=output.view.nodes.find(n=>n.id===e.target);
   if(old?.kind!=="timeline"||next?.kind!=="timeline"||old.durationMs!==next.durationMs||next.positionMs!==e.positionMs||next.disabled)throw Error("program_ui_timeline_mismatch");
 }
 if(prepared.event.type==="input"){
   const e=prepared.event,next=output.view.nodes.find(n=>n.id===e.target);
   if(next?.kind!=="slider"||Math.abs(next.value-e.value)>Math.max(1,Math.abs(next.value),Math.abs(e.value))*Number.EPSILON*8)throw Error("program_ui_slider_mismatch");
 }
 if(prepared.event.type==="toggle"){
   const e=prepared.event,next=output.view.nodes.find(n=>n.id===e.target);
   if(next?.kind!=="toggle"||next.checked!==e.checked)throw Error("program_ui_toggle_mismatch");
 }
 if(prepared.event.type==="drag"){
   const e=prepared.event,old=prepared.snapshot.output.draw.find(d=>d.sceneId===e.target),next=output.draw.find(d=>d.sceneId===e.target);
   const oldShape=old?.commands.find(shape=>shape.id===e.shapeId),nextShape=next?.commands.find(shape=>shape.id===e.shapeId);
   // A pointer transaction must acknowledge the exact absolute position and
   // retain its scene coordinate system; a reducer cannot redirect a drag.
   if(!old||!next||!oldShape||!nextShape||oldShape.kind!==nextShape.kind||next.drag?.shapeId!==e.shapeId||next.drag.disabled||
      next.drag.x!==e.x||next.drag.y!==e.y||old.viewBox.some((value,index)=>next.viewBox[index]!==value)||canonicalProgramUiJson(old.drag?.bounds??null)!==canonicalProgramUiJson(next.drag.bounds??null))throw Error("program_ui_drag_mismatch");
 }
 const {artifactId,revision,codeHash}=prepared.artifact;
 return ProgramUiSnapshotSchema.parse({artifactId,revision,codeHash,sequence:prepared.snapshot.sequence+1,output});
}
