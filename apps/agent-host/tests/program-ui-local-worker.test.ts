import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import { ProgramUiBlockSchema, ProgramUiEnvSchema, type ProgramUiDraft } from "../../../packages/agent-contracts/src/program-ui.js";
import { ProgramUiLocalSession } from "../../../packages/agent-contracts/src/program-ui-local-session.js";
import { ProgramUiWorkerEvaluator } from "../../../packages/agent-contracts/src/program-ui-worker-protocol.js";
import { programUiArtifactDigest } from "../../../packages/agent-contracts/src/program-ui-execution.js";

const env=ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:1,viewport:{width:480,height:360,pixelRatio:1},theme:"dark"});
const identity={artifactId:"local-synthetic",revision:1};
const view=(value:number)=>({root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:["value","input"]},{id:"value",kind:"metric",label:"Value",value:String(value)},{id:"input",kind:"slider",label:"Input",min:0,max:100,step:1,value}]});
function block(source:string) {
 const draft:ProgramUiDraft={kind:"program",runtime:"quickjs-ui-v1",initialState:{value:0},source,resources:[],capabilities:[]};
 const codeHash=programUiArtifactDigest(draft,identity);
 return ProgramUiBlockSchema.parse({kind:"program",artifact:{...draft,...identity,codeHash},snapshot:{...identity,codeHash,sequence:0,output:{state:{value:0},view:view(0),draw:[]}},receipt:{...identity,codeHash,runtime:"quickjs-ui-v1",status:"init_checked"}});
}
const source=`({state,event})=>{if(event.value===99)throw Error("model controlled content");const value=event.type==="input"?event.value:state.value;const result={state:{value},view:{root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:["value","input"]},{id:"value",kind:"metric",label:"Value",value:String(value)},{id:"input",kind:"slider",label:"Input",min:0,max:100,step:1,value}]},draw:[]};if(typeof fetch!=="undefined"||typeof process!=="undefined"||typeof document!=="undefined")throw Error("ambient host");return result;}`;
function evaluator(){
 const worker=new Worker(new URL("./fixtures/program-ui-local-worker.ts",import.meta.url),{execArgv:["--import","tsx"],env:{}});
 return new ProgramUiWorkerEvaluator({
  postMessage:message=>worker.postMessage(message),
  listen:(message,failed)=>{worker.on("message",message);worker.on("error",failed);worker.on("exit",failed);return()=>{worker.off("message",message);worker.off("error",failed);worker.off("exit",failed);};},
  terminate:()=>{void worker.terminate();},
 });
}
test("warm isolated worker processes independent slider events locally, preserves last valid result and refuses stale or changed leases",async t=>{
 let current=true;
 const session=new ProgramUiLocalSession(block(source),{assertCurrent:()=>{if(!current)throw Error("lease_revoked");},evaluator:evaluator()});
 try{
  const samples:number[]=[];
  for(let i=0;i<100;i++){
   const value=(i+1)%98,start=performance.now();
   const next=await session.dispatch({type:"input",target:"input",value},env,i);
   samples.push(performance.now()-start);
   assert.equal(next.sequence,i+1);assert.deepEqual(next.output.state,{value});
  }
  const warm=samples.slice(1).sort((a,b)=>a-b);
  t.diagnostic("100 isolated local interactions; cold="+samples[0]!.toFixed(2)+"ms warm p50="+warm[Math.floor(warm.length*.5)]!.toFixed(2)+"ms p95="+warm[Math.floor(warm.length*.95)]!.toFixed(2)+"ms (Node worker, no browser/paint)");
  await assert.rejects(session.dispatch({type:"input",target:"input",value:5},env,1),/stale_sequence/);
  await assert.rejects(session.dispatch({type:"input",target:"input",value:99},env,100),/worker_failed/);
  assert.deepEqual(session.read().output.state,{value:2});
  const mutable=session.read();mutable.output.state={value:999};
  assert.deepEqual(session.read().output.state,{value:2});
  current=false;
  await assert.rejects(session.dispatch({type:"input",target:"input",value:5},env,100),/lease_revoked/);
 }finally{session.close();}
});
test("nonterminating model code never changes the local snapshot",async()=>{
 const session=new ProgramUiLocalSession(block("()=>{while(true){}}"),{assertCurrent:()=>{},evaluator:evaluator()});
 try{
  await assert.rejects(session.dispatch({type:"input",target:"input",value:1},env,0),/worker_failed|worker_deadline/);
  assert.equal(session.read().sequence,0);
 }finally{session.close();}
});
test("contract hash matches original Node SHA-256 canonical representation",()=>{
 const draft=block(source).artifact;const {artifactId,revision,codeHash,...payload}=draft;
 const canonical=(v:unknown):string=>v===null||typeof v!=="object"?(JSON.stringify(v)??"null"):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).filter(k=>(v as Record<string,unknown>)[k]!==undefined).sort().map(k=>JSON.stringify(k)+":"+canonical((v as Record<string,unknown>)[k])).join(",")+"}";
 assert.equal(codeHash,createHash("sha256").update(canonical({profile:"quickjs-ui-v1",artifactId,revision,draft:payload})).digest("hex"));
});

test("worker transport rejects unexpected frames, aborts outstanding calls and never replays",async()=>{
 for(const mode of ["wrong-id","cancel","deadline"] as const){
  let receive:(raw:unknown)=>void=()=>{};
  let sent=0,terminated=0;
  const e=new ProgramUiWorkerEvaluator({
    postMessage:()=>{sent++;},
    listen:message=>{receive=message;return()=>{};},
    terminate:()=>{terminated++;},
  },20);
  const testBlock=block(source);
  const session=new ProgramUiLocalSession(testBlock,{assertCurrent:()=>{},evaluator:e});
  const controller=new AbortController();
  const inflight=session.dispatch({type:"input",target:"input",value:1},env,0,controller.signal);
  if(mode==="wrong-id")receive({id:9,ok:true,output:testBlock.snapshot.output});
  if(mode==="cancel")controller.abort();
  await assert.rejects(inflight,/worker_(closed|cancelled|deadline)/);
  assert.equal(session.read().sequence,0);
  await assert.rejects(session.dispatch({type:"input",target:"input",value:3},env,0),/worker_closed/);
  assert.equal(sent,1);assert.equal(terminated,1);
  session.close();assert.equal(terminated,1);
 }
});

test("revision preserves 90 percent across layout/default changes, restart, replay; rejects incompatible semantics and old epoch",async()=>{
 const {ProgramUiRevisionController}=await import("../../../packages/agent-contracts/src/program-ui-revision.js");
 function rev(revision:number,unit:string,defaultValue:number,leading:boolean){
  const id={artifactId:"same-surface",revision};
  const makeView=(value:number)=>({root:"root",nodes:[
   {id:"root",kind:"stack",direction:"column",children:leading?["intro","metric","slider"]:["slider","metric"]},
   ...(leading?[{id:"intro",kind:"text",variant:"body",text:"New layout"}]:[]),
   {id:"slider",kind:"slider",label:`Value (${unit})`,min:0,max:100,step:1,value},
   {id:"metric",kind:"metric",label:"Derived",value:String(value*2)},
  ]});
  const slots=[{id:"user-value",semanticKey:unit==="percent"?"target-ratio":"duration",unit,nodeId:"slider",stateKey:"value"}];
  const draft:ProgramUiDraft={kind:"program",runtime:"quickjs-ui-v1",initialState:{value:defaultValue},resources:[],capabilities:[],stateSlots:slots,
   source:`({state,event})=>{const value=event.type==="input"?event.value:state.value;return {state:{value},view:{root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:${JSON.stringify(leading?["intro","metric","slider"]:["slider","metric"])}},${leading?'{id:"intro",kind:"text",variant:"body",text:"New layout"},':""}{id:"slider",kind:"slider",label:${JSON.stringify("Value ("+unit+")")},min:0,max:100,step:1,value},{id:"metric",kind:"metric",label:"Derived",value:String(value*2)}]},draw:[]}}`};
  const codeHash=programUiArtifactDigest(draft,id);
  return {block:ProgramUiBlockSchema.parse({kind:"program",artifact:{...id,...draft,codeHash},snapshot:{...id,codeHash,sequence:0,output:{state:{value:defaultValue},view:makeView(defaultValue),draw:[]}},receipt:{...id,codeHash,runtime:"quickjs-ui-v1",status:"init_checked"}}),
   slots};
 }
 const first=rev(1,"percent",25,false),second=rev(2,"percent",25,true),third=rev(3,"seconds",12,true);
 let calls=0,hold=false;
 const gate=Promise.withResolvers<void>(),entered=Promise.withResolvers<void>();
 const makeEvaluator=()=>{
  const base=evaluator();return {close:()=>base.close(),evaluate:async(input:Parameters<typeof base.evaluate>[0],signal:AbortSignal)=>{
   calls++;const output=await base.evaluate(input,signal);
   if(hold){entered.resolve();await gate.promise;}return output;
  }};
 };
 let controller=new ProgramUiRevisionController(first,{assertCurrent:()=>{},createEvaluator:makeEvaluator});
 try{
  const edited=await controller.dispatch({type:"input",target:"slider",value:90},env,0);
  assert.deepEqual(edited.output.state,{value:90});
  const migrated=await controller.replace(second,env);
  assert.deepEqual(migrated.output.state,{value:90});
  assert.equal(migrated.output.view.nodes.find(n=>n.kind==="metric")?.value,"180");
  assert.equal(migrated.output.view.nodes.find(n=>n.kind==="slider")?.value,90);
  assert.deepEqual(migrated.output.view.nodes.find(n=>n.kind==="stack")?.children,["intro","metric","slider"]);
  const after=calls;assert.equal(after,2);
  await assert.rejects(controller.replace({...second,slots:[{...second.slots[0]!,unit:"seconds"}]},env),/slot_unsealed/);
  assert.deepEqual(await controller.replace(second,env),migrated);assert.equal(calls,after);
  const checkpoint=controller.checkpoint();controller.close();
  controller=new ProgramUiRevisionController(second,{assertCurrent:()=>{},createEvaluator:makeEvaluator,checkpoint});
  assert.deepEqual(controller.read(),migrated);assert.equal(calls,after);
  // Let an actual old-worker event finish inside the evaluator, withhold
  // its result until the next revision has already been installed.
  hold=true;
  const delayed=controller.dispatch({type:"input",target:"slider",value:42},env,migrated.sequence).then(()=>false,()=>true);
  await entered.promise;
  hold=false;
  const changed=await controller.replace(third,env);
  assert.deepEqual(changed.output.state,{value:12});assert.equal(changed.sequence,0);
  gate.resolve();assert.equal(await delayed,true);
  assert.deepEqual(controller.read(),changed);
  assert.equal(controller.checkpoint().edits.length,0);
  assert.equal(calls,3);
  await assert.rejects(controller.replace(first,env),/revision_identity/);
 }finally{gate.resolve();controller.close();}
});

test("locally edited provisional snapshot can persist only after exact authoritative commit, no replay or extra evaluation",async()=>{
 const {ProgramUiProvisionalSession}=await import("../../../packages/agent-contracts/src/program-ui-provisional.js");
 const {committedReplyManifest}=await import("../../../packages/agent-contracts/src/reply-presentation-runtime.js");
 const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
 const taskId="ct_"+"a".repeat(32),turn=1,blockIndex=0,candidateDigest="a".repeat(64),attemptId="00000000-0000-4000-8000-000000000001";
 const real=await verifyProgramUiDraft({kind:"program",runtime:"quickjs-ui-v1",source,initialState:{value:25},resources:[],capabilities:[],modelDraftDigest:candidateDigest},{artifactId:`program:${taskId}:${turn}:${blockIndex}`,revision:turn});
 assert.equal(real.receipt.interactionChecked,true);
 const handle={taskId,turn,blockIndex,candidateDigest,attemptId,codeHash:real.artifact.codeHash};
 let currentPreview=true,currentCommitted=false,events=0,closes=0;
 const runner=evaluator();
 const session=new ProgramUiProvisionalSession(handle,real,{
   assertPreviewCurrent:id=>{if(!currentPreview||id.attemptId!==attemptId)throw Error("stale_preview");},
   assertCommittedCurrent:(id,revision,reply)=>{if(!currentCommitted||id!==taskId||revision!==turn||reply!=="fixture-final")throw Error("stale_commit");},
   evaluator:{evaluate:(...args)=>{events++;return runner.evaluate(...args);},close:()=>{closes++;runner.close();}},
 });
 try{
   const snapshot=await session.dispatch({type:"input",target:"input",value:90},env,0);
   assert.deepEqual(snapshot.output.state,{value:90});assert.equal(events,1);
   assert.equal(session.committedSnapshot(),undefined);
   const reply={id:"fixture-final",role:"assistant",content:"Synthetic",blocks:[real]};
   const receipt={version:1,phase:"committed",replyId:reply.id,documentRevision:turn,sequence:3,blockCount:1,manifest:committedReplyManifest(taskId,turn,reply)};
   assert.throws(()=>session.promote(receipt,reply),/stale_commit/);
   currentCommitted=true;
   const changed=structuredClone(reply);changed.blocks[0]!.snapshot.output.state={value:99};
   const wrong={...receipt,manifest:committedReplyManifest(taskId,turn,changed)};
   assert.throws(()=>session.promote(wrong,changed),/program_ui_preview_commit_mismatch/);
   assert.equal(session.committedSnapshot(),undefined);
   assert.deepEqual(session.promote(receipt,reply),snapshot);
   currentPreview=false;assert.deepEqual(session.committedSnapshot(),snapshot);
   assert.deepEqual(session.promote(receipt,reply),snapshot);assert.equal(events,1);
   currentCommitted=false;assert.throws(()=>session.read(),/stale_commit/);
 }finally{session.close();}
 assert.equal(closes,1);
});

test("provisional admission rejects forged or unvalidated identity; old local event cannot finish after lease change",async()=>{
 const {ProgramUiProvisionalSession}=await import("../../../packages/agent-contracts/src/program-ui-provisional.js");
 const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
 const {committedReplyManifest}=await import("../../../packages/agent-contracts/src/reply-presentation-runtime.js");
 const taskId="ct_"+"b".repeat(32),turn=1,blockIndex=0,candidateDigest="b".repeat(64),attemptId="00000000-0000-4000-8000-000000000002";
 const real=await verifyProgramUiDraft({kind:"program",runtime:"quickjs-ui-v1",source,initialState:{value:25},resources:[],capabilities:[],modelDraftDigest:candidateDigest},{artifactId:`program:${taskId}:${turn}:${blockIndex}`,revision:turn});
 const identity={taskId,turn,blockIndex,candidateDigest,attemptId,codeHash:real.artifact.codeHash};
 let closed=0,allowed=true;
 const committed=true;
 const barrier=Promise.withResolvers<unknown>();
 const makeOptions=()=>({
   assertPreviewCurrent:()=>{if(!allowed)throw Error("old_attempt");},
   assertCommittedCurrent:()=>{if(!committed)throw Error("wrong_owner");},
   evaluator:{evaluate:async()=>barrier.promise,close:()=>{closed++;}},
 });
 assert.throws(()=>new ProgramUiProvisionalSession({...identity,candidateDigest:"c".repeat(64)},real,makeOptions()),/program_ui_preview_identity/);
 assert.equal(closed,1);
 const invalid=structuredClone(real);delete invalid.receipt.interactionChecked;delete invalid.receipt.sliderChanged;
 assert.throws(()=>new ProgramUiProvisionalSession(identity,invalid,makeOptions()),/program_ui_preview_not_interactive/);
 assert.equal(closed,2);
 const live=new ProgramUiProvisionalSession(identity,real,makeOptions());
 try{
   const pending=live.dispatch({type:"input",target:"input",value:90},env,0);
   const reply={id:"fixture",role:"assistant",content:"Fixture",blocks:[real]};
   const receipt={version:1,phase:"committed",replyId:reply.id,documentRevision:turn,sequence:3,blockCount:1,manifest:committedReplyManifest(taskId,turn,reply)};
   assert.throws(()=>live.promote(receipt,reply),/program_ui_preview_busy/);
   allowed=false;barrier.resolve(real.snapshot.output);
   await assert.rejects(pending,/old_attempt/);
   assert.throws(()=>live.read(),/old_attempt/);
   assert.equal(live.committedSnapshot(),undefined);
 }finally{live.close();}
 assert.equal(closed,3);
});

test("actual isolated warm worker advances an unfamiliar clock-driven scene for 100 acknowledged frames, no network or model",async t=>{
 const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
 const clockSource=`({state,event})=>{const ms=event.type==='seek'?event.positionMs:state.ms;if(typeof setTimeout!=='undefined'||typeof fetch!=='undefined')throw Error('ambient');return {state:{ms},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['time','wave']},{id:'time',kind:'timeline',label:'Oscillator',durationMs:5000,positionMs:ms},{id:'wave',kind:'scene',label:'Sinusoid'}]},draw:[{sceneId:'wave',viewBox:[0,0,100,100],commands:[{id:'p',kind:'circle',cx:ms/50,cy:50+30*Math.sin(ms/500),r:3,fill:'#0a7'}]}]}}`;
 const checked=await verifyProgramUiDraft({kind:'program',runtime:'quickjs-ui-v1',source:clockSource,initialState:{ms:0},resources:[],capabilities:[]},identity);
 assert.equal(checked.receipt.timelineChecked,true);assert.equal(checked.receipt.timelineId,'time');
 let live=true;const session=new ProgramUiLocalSession(checked,{assertCurrent:()=>{if(!live)throw Error('revoked');},evaluator:evaluator()});
 try{
  const wall:number[]=[];
  for(let i=1;i<=100;i++){
   const ms=i*50,start=performance.now();const next=await session.dispatch({type:'seek',target:'time',positionMs:ms,origin:'playback'},env,i-1);wall.push(performance.now()-start);
   assert.equal(next.sequence,i);assert.deepEqual(next.output.state,{ms});const shape=next.output.draw[0]!.commands[0]!;assert.equal(shape.kind==='circle'&&shape.cx,i);assert.ok(shape.kind==='circle'&&Math.abs(shape.cy-(50+30*Math.sin(ms/500)))<1e-9);
  }
  const warm=wall.slice(1).sort((a,b)=>a-b);t.diagnostic(`100 timeline worker frames: cold ${wall[0]!.toFixed(2)} ms, warm p50 ${warm[Math.floor(warm.length*.5)]!.toFixed(2)} ms, p95 ${warm[Math.floor(warm.length*.95)]!.toFixed(2)} ms; no DOM/paint measured`);
  await assert.rejects(session.dispatch({type:'seek',target:'time',positionMs:5001,origin:'playback'},env,100),/program_ui_event/);assert.equal(session.read().sequence,100);
  live=false;await assert.rejects(session.dispatch({type:'seek',target:'time',positionMs:0,origin:'manual'},env,100),/revoked/);
 }finally{session.close();}
});

test("generic drag cannot bypass exact receipt authority even when another control was sampled",async()=>{
 const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
 const source=`({state,event})=>{if(typeof fetch!=='undefined'||typeof setTimeout!=='undefined')throw Error('ambient');const x=event.type==='drag'?event.x:state.x,y=event.type==='drag'?event.y:state.y,n=event.type==='press'?state.n+1:state.n;return {state:{x,y,n},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['position','scene','step']},{id:'position',kind:'metric',label:'Count',value:String(n)},{id:'scene',kind:'scene',label:'Marker space'},{id:'step',kind:'button',label:'Increment'}]},draw:[{sceneId:'scene',viewBox:[0,0,100,100],drag:{shapeId:'point',label:'Move point',x,y},commands:[{id:'point',kind:'circle',cx:x,cy:y,r:2,fill:'#a70'}]}]}}`;
 const real=await verifyProgramUiDraft({kind:'program',runtime:'quickjs-ui-v1',source,initialState:{x:20,y:20,n:0},resources:[],capabilities:[]},identity);
 assert.equal(real.receipt.dragChecked,true);assert.equal(real.receipt.buttonChanged,true);
 const invalid=structuredClone(real);delete invalid.receipt.dragChecked;delete invalid.receipt.dragSceneId;delete invalid.receipt.dragShapeId;
 let evaluated=0;const noProof=new ProgramUiLocalSession(invalid,{assertCurrent:()=>{},evaluator:{close(){},async evaluate(){evaluated++;throw Error('unexpected dispatch');}}});
 try{
  for(const origin of ['pointer','manual'])await assert.rejects(noProof.dispatch({type:'drag',target:'scene',shapeId:'point',x:30,y:40,origin},env,0),/program_ui_drag_unverified/);
  assert.equal(evaluated,0);assert.equal(noProof.read().sequence,0);
 }finally{noProof.close();}
 const session=new ProgramUiLocalSession(real,{assertCurrent:()=>{},evaluator:evaluator()});
 try{
  const first=session.dispatch({type:'drag',target:'scene',shapeId:'point',x:25,y:26,origin:'pointer'},env,0);
  await assert.rejects(session.dispatch({type:'drag',target:'scene',shapeId:'point',x:30,y:40,origin:'pointer'},env,0),/session_busy/);
  const committed=await first;assert.equal(committed.sequence,1);assert.deepEqual(committed.output.state,{x:25,y:26,n:0});
  for(let seq=1;seq<20;seq++){
    const x=25+seq/2,y=26+seq/4;
    const next=await session.dispatch({type:'drag',target:'scene',shapeId:'point',x,y,origin:'pointer'},env,seq);
    assert.equal(next.sequence,seq+1);assert.equal(next.output.draw[0]!.drag!.x,x);assert.equal(next.output.draw[0]!.drag!.y,y);
  }
  await assert.rejects(session.dispatch({type:'drag',target:'scene',shapeId:'point',x:101,y:20,origin:'manual'},env,20),/program_ui_event/);
  await assert.rejects(session.dispatch({type:'drag',target:'scene',shapeId:'wrong',x:30,y:40,origin:'manual'},env,20),/program_ui_event/);
  assert.equal(session.read().sequence,20);
 }finally{session.close();}
 // Hold an actual worker evaluation after it finishes, then cancel before
 // publication. A late valid result must not change the committed snapshot.
 const active=evaluator(),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const held=new ProgramUiLocalSession(real,{assertCurrent:()=>{},evaluator:{
  close(){active.close();},
  async evaluate(input,signal){const output=await active.evaluate(input,signal);entered.resolve();await release.promise;return output;}
 }});
 try{
  const controller=new AbortController();
  const pending=held.dispatch({type:'drag',target:'scene',shapeId:'point',x:80,y:90,origin:'pointer'},env,0,controller.signal);
  await entered.promise;controller.abort();release.resolve();
  await assert.rejects(pending,{name:'AbortError'});assert.equal(held.read().sequence,0);assert.deepEqual(held.read().output.state,{x:20,y:20,n:0});
 }finally{release.resolve();held.close();}
});

test("generic toggle local Worker binds proof by exact id and never dispatches decorative switches",async()=>{
 const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
 const source=`({state,event})=>{if(typeof fetch!=='undefined'||typeof setTimeout!=='undefined')throw Error('ambient');const show=event.type==='toggle'&&event.target==='show'?event.checked:state.show,fake=event.type==='toggle'&&event.target==='fake'?event.checked:state.fake;return {state:{show,fake},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['show','fake','scene']},{id:'show',kind:'toggle',label:'Show connections',checked:show},{id:'fake',kind:'toggle',label:fake?'Dummy active':'Dummy inactive',checked:fake},{id:'scene',kind:'scene',label:'Spatial relation'}]},draw:[{sceneId:'scene',viewBox:[0,0,10,10],commands:[{id:'p',kind:'circle',cx:2,cy:3,r:1,fill:'#abc'},...(show?[{id:'connection',kind:'line',x1:2,y1:3,x2:8,y2:9,stroke:'#abc'}]:[])]}]}}`;
 const real=await verifyProgramUiDraft({kind:'program',runtime:'quickjs-ui-v1',source,initialState:{show:false,fake:false},resources:[],capabilities:[]},identity);
 assert.deepEqual(real.receipt.toggleIds,['show']);
 let current=true,evaluated=0;const active=evaluator();
 const session=new ProgramUiLocalSession(real,{assertCurrent:()=>{if(!current)throw Error('lease_revoked');},evaluator:{close(){active.close();},evaluate(input,signal){evaluated++;return active.evaluate(input,signal);}}});
 try{
  await assert.rejects(session.dispatch({type:'toggle',target:'fake',checked:true},env,0),/toggle_unverified/);assert.equal(evaluated,0);
  const on=await session.dispatch({type:'toggle',target:'show',checked:true},env,0);assert.equal(on.sequence,1);assert.equal(on.output.draw[0]!.commands.length,2);
  await assert.rejects(session.dispatch({type:'toggle',target:'show',checked:true},env,1),/program_ui_event/);assert.equal(evaluated,1);
  const off=await session.dispatch({type:'toggle',target:'show',checked:false},env,1);assert.equal(off.sequence,2);assert.equal(off.output.draw[0]!.commands.length,1);
  current=false;await assert.rejects(session.dispatch({type:'toggle',target:'show',checked:true},env,2),/lease_revoked/);assert.equal(evaluated,2);
 }finally{session.close();}
});
