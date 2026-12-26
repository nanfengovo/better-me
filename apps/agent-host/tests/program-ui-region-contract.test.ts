import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import {
  ProgramUiBlockSchema, ProgramUiModelDraftSchema, ProgramUiTreeCompiledDraftSchema,
  ProgramUiEnvSchema, ProgramUiDraftSchema, type ProgramUiBlock, type ProgramUiDraft,
  type ProgramUiRegionManifest,
} from "../../../packages/agent-contracts/src/program-ui.js";
import { ProgramUiLocalSession, type ProgramUiLocalEvaluator } from "../../../packages/agent-contracts/src/program-ui-local-session.js";
import { ProgramUiProvisionalSession } from "../../../packages/agent-contracts/src/program-ui-provisional.js";
import { ProgramUiWorkerEvaluator } from "../../../packages/agent-contracts/src/program-ui-worker-protocol.js";
import { programUiArtifactDigest, programUiModelCandidateDigest } from "../../../packages/agent-contracts/src/program-ui-execution.js";
import { canAppendProgramUiRegion, isProgramUiRegionAppend, migrateProgramUiRegion } from "../../../packages/agent-contracts/src/program-ui-region.js";
import { verifyProgramUiDraft } from "../src/capabilities/program-ui.js";

const env=ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:1,viewport:{width:480,height:360,pixelRatio:1},theme:"light"});
const taskId="ct_"+"a".repeat(32),turn=1,attemptId="00000000-0000-4000-8000-000000000001",blockIndex=0;
const identity={artifactId:`program:${taskId}:${turn}:${blockIndex}`,revision:turn};
const manifest:ProgramUiRegionManifest={coreHash:"1".repeat(64),regions:[{key:"region:base",hash:"2".repeat(64)}]};
const extended:ProgramUiRegionManifest={...manifest,regions:[...manifest.regions,{key:"region:details",hash:"3".repeat(64)}]};
function body(append:boolean){
 return `({state,event})=>{const value=event.type==="input"?event.value:state.value;return {state:{value},tree:{kind:"stack",key:"root",direction:"column",children:[{kind:"metric",key:"meter",label:"Value",value:String(value)},{kind:"slider",key:"input",label:"Value",min:0,max:100,step:1,value},{kind:"scene",key:"old-scene",label:"Current",draw:{viewBox:[0,0,100,100],commands:[{kind:"circle",key:"dot",cx:value,cy:50,r:2,fill:"#123"}]}}${append?',{kind:"text",key:"details",text:"Shared value "+value,variant:"body"},{kind:"scene",key:"new-scene",label:"Other",draw:{viewBox:[0,0,100,100],commands:[{kind:"circle",key:"other",cx:value,cy:55,r:2,fill:"#123"}]}}':""}]}}}`;
}
function worker(){
 const worker=new Worker(new URL("./fixtures/program-ui-local-worker.ts",import.meta.url),{execArgv:["--import","tsx"],env:{}});
 return new ProgramUiWorkerEvaluator({
  postMessage:message=>worker.postMessage(message),
  listen:(message,failed)=>{worker.on("message",message);worker.on("error",failed);worker.on("exit",failed);return()=>{worker.off("message",message);worker.off("error",failed);worker.off("exit",failed);};},
  terminate:()=>{void worker.terminate();},
 });
}
function previewHandle(block:ProgramUiBlock){
 const candidateDigest=block.artifact.modelDraftDigest!;
 return {taskId,turn,attemptId,blockIndex,candidateDigest,codeHash:block.artifact.codeHash};
}
async function build(append:boolean){
 const draft={kind:"program" as const,runtime:"quickjs-ui-v1" as const,source:body(append),initialStateJson:'{"value":20}',projection:"tree-v1" as const,regionManifest:append?extended:manifest};
 const modelDraftDigest=programUiModelCandidateDigest(taskId,draft);
 const {initialStateJson,...compiled}=ProgramUiTreeCompiledDraftSchema.parse(draft);
 return verifyProgramUiDraft({...compiled,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[],modelDraftDigest},identity);
}
function alterArtifact(block:ProgramUiBlock,patch:Partial<ProgramUiDraft>,newIdentity=identity){
 const draft={...block.artifact,...patch};
 const {artifactId:_artifactId,revision:_revision,codeHash:_codeHash,...payload}=draft;
 const codeHash=programUiArtifactDigest(payload,newIdentity);
 return ProgramUiBlockSchema.parse({...block,artifact:{...payload,...newIdentity,codeHash},snapshot:{...block.snapshot,...newIdentity,codeHash},receipt:{...block.receipt,...newIdentity,codeHash}});
}

test("region manifest is strictly bounded, unique and compiler-only; digest covers appended content",()=>{
 const raw={kind:"program" as const,runtime:"quickjs-ui-v1" as const,source:body(false),initialStateJson:'{"value":20}'};
 assert.equal(ProgramUiModelDraftSchema.safeParse({...raw,regionManifest:manifest}).success,false);
 assert.equal(ProgramUiTreeCompiledDraftSchema.safeParse({...raw,projection:"tree-v1",regionManifest:manifest}).success,true);
 assert.equal(ProgramUiTreeCompiledDraftSchema.safeParse({...raw,projection:"tree-v1",regionManifest:extended}).success,true);
 for(const invalid of [{...manifest,coreHash:"bad"},{...manifest,regions:[]},{...manifest,regions:[...manifest.regions,...manifest.regions]},
  {...manifest,regions:[{key:"__proto__",hash:"a".repeat(64)}]},{...manifest,regions:[{key:"region:base",hash:"bad"}]},
  {...manifest,regions:Array.from({length:5},(_,i)=>({key:"r"+i,hash:"a".repeat(64)}))},{...manifest,injected:true}]){
  assert.equal(ProgramUiTreeCompiledDraftSchema.safeParse({...raw,projection:"tree-v1",regionManifest:invalid}).success,false);
  assert.equal(ProgramUiDraftSchema.safeParse({kind:"program",runtime:"quickjs-ui-v1",source:body(false),initialState:{value:20},resources:[],capabilities:[],projection:"tree-v1",regionManifest:invalid}).success,false);
 }
 assert.notEqual(programUiModelCandidateDigest(taskId,{...raw,regionManifest:manifest}),programUiModelCandidateDigest(taskId,{...raw,regionManifest:extended}));
 assert.equal(isProgramUiRegionAppend(manifest,extended),true);
 assert.equal(isProgramUiRegionAppend(extended,manifest),false);
 assert.equal(isProgramUiRegionAppend(manifest,manifest),false);
});

test("actual fresh bounded worker migrates local state, appends regions, leaves old snapshot and sequence intact without replay",async()=>{
 const prev=await build(false),next=await build(true);
 assert.equal(canAppendProgramUiRegion(prev,next),true);
 const oldSession=new ProgramUiLocalSession(prev,{assertCurrent:()=>{},evaluator:worker()});
 const runner=worker();const events:unknown[]=[];
 const evaluator:ProgramUiLocalEvaluator={evaluate(input,signal){events.push(input.event);return runner.evaluate(input,signal);},close(){runner.close();}};
 let session:ProgramUiProvisionalSession|undefined;
 try{
  const old=await oldSession.dispatch({type:"input",target:"input",value:90},env,0);
  const migrated=await migrateProgramUiRegion(prev,old,next,evaluator,env,new AbortController().signal);
  assert.equal(migrated.sequence,1);assert.equal(migrated.codeHash,next.artifact.codeHash);
  assert.deepEqual(migrated.output.state,{value:90});assert.deepEqual(events,[{type:"init"}]);
  assert.deepEqual(migrated.output.draw[0],old.output.draw[0]);
  assert.equal(migrated.output.view.nodes.find(n=>n.id==="details")?.kind,"text");
  assert.equal(migrated.output.draw.length,2);
  assert.deepEqual(oldSession.read(),old);
  session=new ProgramUiProvisionalSession(previewHandle(next),next,{assertPreviewCurrent:()=>{},assertCommittedCurrent:()=>{},evaluator,initialSnapshot:migrated});
  assert.deepEqual(session.read(),migrated);
  const edited=await session.dispatch({type:"input",target:"input",value:70},env,1);
  assert.equal(edited.sequence,2);assert.deepEqual(edited.output.state,{value:70});
  assert.deepEqual(events,[{type:"init"},{type:"input",target:"input",value:70}]);
 }finally{oldSession.close();if(session)session.close();else evaluator.close();}
});

test("invalid lineage, digest or previous binding is rejected before evaluation",async()=>{
 const prev=await build(false),next=await build(true);
 const old=prev.snapshot;
 let evaluated=0;
 const evaluator:ProgramUiLocalEvaluator={evaluate:async()=>{evaluated++;return next.snapshot.output;},close:()=>{}};
 const wrongBinding={...old,codeHash:"f".repeat(64)};
 for(const [prior,snapshot,candidate] of [
  [prev,wrongBinding,next],
  [prev,old,alterArtifact(next,{}, {...identity,revision:2})],
  [prev,old,alterArtifact(next,{}, {...identity,artifactId:"different-task"})],
  [prev,old,alterArtifact(next,{regionManifest:{...extended,coreHash:"f".repeat(64)}})],
  [prev,old,alterArtifact(next,{regionManifest:{...extended,regions:[extended.regions[1]!,extended.regions[0]!]}})],
  [prev,old,alterArtifact(next,{regionManifest:{...extended,regions:[{...manifest.regions[0]!,hash:"f".repeat(64)},extended.regions[1]!]}})],
  [prev,old,alterArtifact(next,{regionManifest:manifest})],
  [prev,old,alterArtifact(next,{regionManifest:undefined})],
  [prev,old,{...next,artifact:{...next.artifact,source:body(false)}}],
  [{...prev,artifact:{...prev.artifact,source:body(true)}},old,next],
  [prev,old,alterArtifact(next,{initialState:{value:1}})],
 ] as const){
  if(snapshot!==wrongBinding)assert.equal(canAppendProgramUiRegion(prior,candidate),false);
  await assert.rejects(migrateProgramUiRegion(prior,snapshot,candidate,evaluator,env,new AbortController().signal),/program_ui_region/);
 }
 assert.equal(evaluated,0);
 assert.equal(canAppendProgramUiRegion(null,next),false);
 assert.equal(canAppendProgramUiRegion(prev,{get artifact(){throw Error("untrusted getter");}}),false);
});

test("migration fails closed on prior state/tree/draw changes, cancellation or bad explicit provisional state",async()=>{
 const prev=await build(false),next=await build(true);
 const old=prev.snapshot;
 for(const change of ["state","old text","root reorder","draw","delete appended","abort"] as const){
  const controller=new AbortController();
  const evaluator:ProgramUiLocalEvaluator={evaluate:async()=>{
   const changed=structuredClone(next.snapshot.output);
   const root=changed.view.nodes[0]!,metric=changed.view.nodes[1]!;
   if(change==="state")changed.state={value:42};
   if(change==="old text"&&metric.kind==="metric")metric.value="77";
   if(change==="root reorder"&&root.kind==="stack")root.children.reverse();
   if(change==="draw"){const shape=changed.draw[0]?.commands[0];if(shape?.kind==="circle")shape.cx=99;}
   if(change==="delete appended")return prev.snapshot.output;
   if(change==="abort")controller.abort();
   return changed;
  },close:()=>{}};
  await assert.rejects(migrateProgramUiRegion(prev,old,next,evaluator,env,controller.signal));
  assert.deepEqual(old,prev.snapshot);
 }
 let closed=0;
 const evaluator:ProgramUiLocalEvaluator={evaluate:async()=>next.snapshot.output,close:()=>{closed++;}};
 assert.throws(()=>new ProgramUiProvisionalSession(previewHandle(next),next,{assertPreviewCurrent:()=>{},assertCommittedCurrent:()=>{},evaluator,initialSnapshot:old}),/program_ui_region|program_ui_preview/);
 assert.equal(closed,1);
});
