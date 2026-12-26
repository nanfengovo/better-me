import assert from "node:assert/strict";
import test from "node:test";
import { ProgramUiOutputSchema, ProgramUiEnvSchema, ProgramUiEventRequestSchema, ProgramUiDrawCommandSchema, programUiPathData } from "../../../packages/agent-contracts/src/program-ui.js";
import { verifyProgramUiDraft, runProgramUiEvent } from "../src/capabilities/program-ui.js";

const env=ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:51,viewport:{width:480,height:360,pixelRatio:1},theme:"light"});
const source=`({state,event})=> {
  let n=state.n;
  if(event.type==="press") n++;
  if(event.type==="input") n=event.value;
  if(event.type==="reset") n=0;
  return {state:{n},view:{root:"root",nodes:[
    {id:"root",kind:"stack",direction:"column",children:["metric","add","range","drawing"]},
    {id:"metric",kind:"metric",label:"Value",value:String(n)},
    {id:"add",kind:"button",label:"Increment",disabled:n>=8},
    {id:"range",kind:"slider",label:"Value",min:0,max:8,step:2,value:n},
    {id:"drawing",kind:"scene",label:"Display"}
  ]},draw:[{sceneId:"drawing",viewBox:[0,0,10,10],commands:[{id:"mark",kind:"circle",cx:n,cy:5,r:1,fill:"#abc"}]}]};
}`;
const draft=(s=source)=>({kind:"program",runtime:"quickjs-ui-v1",source:s,initialState:{n:0},resources:[],capabilities:[]});
const identity={artifactId:"program-qa",revision:1};
test("cold-start receipt and independent reducer events produce checked state and drawings",async()=>{
  const {artifact,snapshot,receipt}=await verifyProgramUiDraft(draft(),identity);
  assert.equal(snapshot.sequence,0);assert.equal(receipt.status,"init_checked");assert.equal(receipt.codeHash,artifact.codeHash);assert.equal(receipt.interactionChecked,true);assert.equal(receipt.geometryChanged,true);assert.equal(receipt.scenePresent,true);assert.equal(receipt.testedEvents,2);assert.equal(receipt.buttonChanged,true);assert.equal(receipt.sliderChanged,true);
  const next=await runProgramUiEvent(artifact,snapshot,{type:"input",target:"range",value:4},env,{expectedSequence:0});
  assert.deepEqual(next.output.state,{n:4});assert.equal(next.sequence,1);
  const mark=next.output.draw[0]!.commands[0]!;
  assert.equal(mark.kind==="circle"&&mark.cx,4);
  const reset=await runProgramUiEvent(artifact,next,{type:"reset"},env,{expectedSequence:1});assert.deepEqual(reset.output.state,{n:0});
});
test("state, identity, stale sequence, malformed event and disabled or unknown target fail closed",async()=>{
  const {artifact,snapshot}=await verifyProgramUiDraft(draft(),identity);
  for(const invalid of [{...snapshot,revision:2},{...snapshot,codeHash:"a".repeat(64)},{...snapshot,artifactId:"other"}]){
    await assert.rejects(runProgramUiEvent(artifact,invalid,{type:"reset"},env,{expectedSequence:0}),/program_ui_(binding|artifact)/);
  }
  await assert.rejects(runProgramUiEvent(artifact,snapshot,{type:"reset"},env,{expectedSequence:1}),/program_ui_stale/);
  await assert.rejects(runProgramUiEvent(artifact,snapshot,{type:"input",target:"range",value:3},env,{expectedSequence:0}),/program_ui_event/);
  await assert.rejects(runProgramUiEvent(artifact,snapshot,{type:"input",target:"range",value:9},env,{expectedSequence:0}),/program_ui_event/);
  await assert.rejects(runProgramUiEvent(artifact,snapshot,{type:"press",target:"ghost"},env,{expectedSequence:0}),/program_ui_event/);
  await assert.rejects(runProgramUiEvent({...artifact,source:"()=>({})"},snapshot,{type:"reset"},env,{expectedSequence:0}),/program_ui_artifact/);
  assert.deepEqual(snapshot.output.state,{n:0});
});
test("strict output rejects graph cycles, unknown refs, unsafe strings and original invalid state",()=>{
  const base={state:{},view:{root:"a",nodes:[{kind:"text",id:"a",text:"hello",variant:"body"}]},draw:[]};
  assert.ok(ProgramUiOutputSchema.safeParse(base).success);
  for(const state of [JSON.parse('{"__proto__":{"attack":true}}'),{bad:Infinity},{bad:undefined},{bad:()=>1}]){
    assert.equal(ProgramUiOutputSchema.safeParse({...base,state}).success,false);
  }
  assert.equal(ProgramUiOutputSchema.safeParse({...base,view:{root:"a",nodes:[{kind:"stack",id:"a",direction:"row",children:["a"]}]}}).success,false);
  assert.equal(ProgramUiOutputSchema.safeParse({...base,view:{root:"a",nodes:[{kind:"scene",id:"a",label:"scene"}]},draw:[{sceneId:"a",viewBox:[0,0,10,10],commands:[{kind:"rect",id:"r",x:0,y:0,width:5,height:5,fill:"url(https://example.invalid)"}]}]}).success,false);
});
const simple=(expression:string)=>`()=>({state:{result:${expression}},view:{root:"a",nodes:[{kind:"text",id:"a",variant:"body",text:"result"}]},draw:[]})`;
test("host APIs and nondeterministic sources are absent; each call uses fresh realm",async()=>{
  const result=await verifyProgramUiDraft(draft(simple("[typeof process,typeof fetch,typeof window,typeof localStorage,typeof require,typeof Date,typeof Promise,typeof setTimeout]")),identity);
  assert.deepEqual((result.snapshot.output.state as {result:unknown}).result,Array(8).fill("undefined"));
  await assert.rejects(verifyProgramUiDraft(draft(simple("Math.random()")),identity),/sandbox_execution_failed/);
  await assert.rejects(verifyProgramUiDraft(draft(simple("fetch('https://example.invalid')")),identity),/sandbox_execution_failed/);
  await assert.rejects(verifyProgramUiDraft(draft(simple("NaN")),identity),/sandbox_execution_failed/);
  await assert.rejects(verifyProgramUiDraft(draft(simple("undefined")),identity),/sandbox_execution_failed/);
  await assert.rejects(verifyProgramUiDraft(draft(simple("({get x(){return 1}})")),identity),/sandbox_execution_failed/);
  await assert.rejects(verifyProgramUiDraft(draft(simple("Object.assign(Object.create(null),{constructor:1})")),identity),/sandbox_execution_failed/);
  await assert.rejects(verifyProgramUiDraft(draft("async ()=>({})"),identity),/sandbox_execution_failed/);
  const fresh=await verifyProgramUiDraft(draft(`({event})=>{const before=typeof globalThis.__test;globalThis.__test=1;return {state:{before},view:{root:"a",nodes:[{kind:"text",id:"a",variant:"body",text:before}]},draw:[]}}`),identity);
  const next=await runProgramUiEvent(fresh.artifact,fresh.snapshot,{type:"tick"},env,{expectedSequence:0});
  assert.deepEqual(next.output.state,{before:"undefined"});
});
test("cancel active guest and reject oversized source or resources",async()=>{
  const abort=new AbortController();const running=verifyProgramUiDraft(draft("()=>{while(true){}}"),identity,abort.signal);
  setTimeout(()=>abort.abort(),60);await assert.rejects(running,/cancelled/);
  await assert.rejects(verifyProgramUiDraft({...draft(),resources:["untrusted"]},identity),/program_ui_invalid_draft/);
  await assert.rejects(verifyProgramUiDraft(draft("()=>"+ "x".repeat(66000)),identity),/program_ui_invalid_draft/);
});

test("event payload never carries source and local identity claims must match",async()=>{
  const {artifact,snapshot}=await verifyProgramUiDraft(draft(),identity);
  const req={artifactId:artifact.artifactId,revision:artifact.revision,codeHash:artifact.codeHash,expectedSequence:0,snapshot,event:{type:"reset"},env};
  assert.equal(ProgramUiEventRequestSchema.safeParse(req).success,true);
  assert.equal(ProgramUiEventRequestSchema.safeParse({...req,source:"()=>({})"}).success,false);
  assert.equal(ProgramUiEventRequestSchema.safeParse({...req,expectedSequence:1}).success,false);
  assert.equal(ProgramUiEventRequestSchema.safeParse({...req,artifactId:"other"}).success,false);
});
test("guest output serialization cannot be rewritten and source escape is rejected",async()=>{
  const protectedState=await verifyProgramUiDraft(draft(`()=>{Object.prototype.toJSON=()=>({forged:true}); JSON.stringify=()=>'{"forged":true}'; return {state:{safe:true},view:{root:"a",nodes:[{id:"a",kind:"text",text:"ok",variant:"body"}]},draw:[]}}`),identity);
  assert.deepEqual(protectedState.snapshot.output.state,{safe:true});
  await assert.rejects(verifyProgramUiDraft(draft("()=>1); (()=>2"),identity),/sandbox_execution_failed/);
  await assert.rejects(verifyProgramUiDraft(draft(simple("new Array(8*1024*1024).fill(0)")),identity),/sandbox_memory_limit/);
  await assert.rejects(verifyProgramUiDraft(draft(simple("'x'.repeat(5000)")),identity),/program_ui_invalid_output/);
  await assert.rejects(verifyProgramUiDraft(draft("()=>{while(true){}}"),identity),/sandbox_deadline/);
});

test("independent probe excludes state-only and slider-thumb-only changes, preserving initial state",async()=>{
  const noEffect=draft(`({state,event})=>{const n=event.type==="input"?event.value:(event.type==="press"?2:state.n);return {state:{n},view:{root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:["slider","button"]},{id:"slider",kind:"slider",label:"Input",min:0,max:8,step:2,value:n},{id:"button",kind:"button",label:"No visual effect"}]},draw:[]}}`);
  const {receipt,snapshot}=await verifyProgramUiDraft(noEffect,identity);
  assert.equal(receipt.testedEvents,2);assert.equal(receipt.changedEvents,0);assert.equal(receipt.interactionChecked,undefined);assert.equal(receipt.geometryChanged,undefined);
  assert.deepEqual(snapshot.output.state,{n:0});
});
test("probe records invalid reducers as failures, not successful interaction",async()=>{
  const fail=draft(`({state,event})=>{if(event.type==="press")throw Error("cannot use");return {state,view:{root:"a",nodes:[{id:"a",kind:"button",label:"Broken"}]},draw:[]}}`);
  const {receipt}=await verifyProgramUiDraft(fail,identity);
  assert.equal(receipt.testedEvents,1);assert.equal(receipt.failedEvents,1);assert.equal(receipt.interactionChecked,undefined);
});


test("bounded program geometry accepts absolute curves and rejects malformed or untrusted SVG input",()=>{
  const path={id:"curve",kind:"path",segments:[["M",0,0],["C",1,2,3,4,5,6],["Q",7,8,9,10],["H",2],["V",3],["Z"]],strokeWidth:3,stroke:"#aabbcc"};
  const parsed=ProgramUiDrawCommandSchema.parse(path);
  assert.equal(parsed.kind,"path");
  if(parsed.kind==="path")assert.equal(programUiPathData(parsed.segments),"M 0 0 C 1 2 3 4 5 6 Q 7 8 9 10 H 2 V 3 Z");
  for(const segments of ["M 0 0 L 1 1",[["m",0,0],["L",1,1]],[["L",0,0],["M",1,1]],[["M",0,0],["Z"]],[["M",0,0],["C",1,2,3]],[["M",0,0],["L",1,2,3]],[["M",0,0],["L",Infinity,2]],[["M",0,0],["L",1000001,2]],[["M",0,0],["L","1 onload=image()",2]],[["M",0,0],...Array.from({length:128},()=>["L",1,2])]]){
    assert.equal(ProgramUiDrawCommandSchema.safeParse({...path,segments}).success,false);
  }
  for(const strokeWidth of [0,0.24,8.01,Infinity,"4",null])assert.equal(ProgramUiDrawCommandSchema.safeParse({...path,strokeWidth}).success,false);
  for(const injection of [{d:"M0 0 L 10 10"},{href:"https://invalid.example"},{style:"stroke:url(https://invalid.example)"},{fill:"url(https://invalid.example)"},{onload:"alert(1)"}])assert.equal(ProgramUiDrawCommandSchema.safeParse({...path,...injection}).success,false);
  const rect={id:"round",kind:"rect",x:0,y:0,width:40,height:20,cornerRadius:10};
  assert.equal(ProgramUiDrawCommandSchema.safeParse(rect).success,true);
  for(const cornerRadius of [-1,10.01,Infinity,"8"])assert.equal(ProgramUiDrawCommandSchema.safeParse({...rect,cornerRadius}).success,false);
  const scene={state:null,view:{root:"scene",nodes:[{id:"scene",kind:"scene",label:"curve"}]},draw:[{sceneId:"scene",viewBox:[0,0,20,20],commands:[path,rect]}]};
  assert.equal(ProgramUiOutputSchema.safeParse(scene).success,true);
  assert.equal(ProgramUiOutputSchema.safeParse({...scene,draw:[{...scene.draw[0],commands:Array.from({length:100},(_,i)=>({...path,id:"p"+i,segments:[["M",0,0],...Array.from({length:100},()=>["C",1,2,3,4,5,6])]}))}]}).success,false);
});

test("actual QuickJS curved geometry goes through output verification and explicit event sequence",async()=>{
  const curvedSource=`({state,event})=>{
    const n=event.type==="press"?state.n+1:state.n;
    return {state:{n},view:{root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:["add","curve"]},{id:"add",kind:"button",label:"Change"},{id:"curve",kind:"scene",label:"Curve"}]},draw:[{sceneId:"curve",viewBox:[0,0,20,20],commands:[{id:"wave",kind:"path",segments:[["M",0,0],["C",1,2,3,4,5+n,6]],stroke:"#234567",strokeWidth:2},{id:"base",kind:"rect",x:0,y:10,width:15,height:8,cornerRadius:3,fill:"#ddd"}]}]};
  }`;
  const {artifact,snapshot,receipt}=await verifyProgramUiDraft(draft(curvedSource),identity);
  assert.equal(receipt.geometryChanged,true);assert.deepEqual(snapshot.output.state,{n:0});
  const next=await runProgramUiEvent(artifact,snapshot,{type:"press",target:"add"},env,{expectedSequence:0});
  assert.equal(next.sequence,1);assert.deepEqual(next.output.state,{n:1});
  const path=next.output.draw[0]?.commands[0];assert.equal(path?.kind,"path");
  if(path?.kind==="path")assert.equal(programUiPathData(path.segments),"M 0 0 C 1 2 3 4 6 6");
  const hiddenSource=curvedSource.replace('stroke:"#234567",strokeWidth:2','stroke:"none",strokeWidth:2');
  const hidden=await verifyProgramUiDraft(draft(hiddenSource),identity);
  assert.equal(hidden.receipt.geometryChanged,undefined);assert.equal(hidden.receipt.changedEvents,0);
  const defaultOutlineSource=curvedSource.replace('stroke:"#234567",strokeWidth:2','fill:"none",strokeWidth:2');
  const defaultOutline=await verifyProgramUiDraft(draft(defaultOutlineSource),identity);
  assert.equal(defaultOutline.receipt.geometryChanged,true);
  const invalidSource=curvedSource.replace('["C",1,2,3,4,5+n,6]','["C",1,2,"PRIVATE_FAILURE_MARKER"]');
  await assert.rejects(verifyProgramUiDraft(draft(invalidSource),identity),error=>{
    const metadata=error as Error&{safeFeedback?:string};
    return metadata.message==="program_ui_invalid_output"&&typeof metadata.safeFeedback==="string"&&!metadata.safeFeedback.includes("PRIVATE_FAILURE_MARKER");
  });
});

test("only Host-trusted validated state slots are sealed into program identity; model cannot claim migration authority",async()=>{
  const {ProgramUiModelDraftSchema}=await import("../../../packages/agent-contracts/src/program-ui.js");
  const slot={id:"level",semanticKey:"level-ratio",unit:"percent",nodeId:"range",stateKey:"n"};
  const {artifact}=await verifyProgramUiDraft({...draft(),stateSlots:[slot]},identity);
  assert.deepEqual(artifact.stateSlots,[slot]);
  await assert.rejects(verifyProgramUiDraft({...draft(),stateSlots:[{...slot,nodeId:"ghost"}]},identity),/program_ui_slot_invalid/);
  assert.equal(ProgramUiModelDraftSchema.safeParse({kind:"program",runtime:"quickjs-ui-v1",source,initialStateJson:"{\"n\":0}",stateSlots:[slot]}).success,false);
});

test("generic timeline admits bounded absolute seeks only when the guest projects the requested time",async()=>{
 const moving=draft(`({state,event})=>{const n=event.type==='seek'?event.positionMs:state.n;return {state:{n},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['time','scene']},{id:'time',kind:'timeline',label:'Motion',durationMs:1000,positionMs:n},{id:'scene',kind:'scene',label:'Geometric movement'}]},draw:[{sceneId:'scene',viewBox:[0,0,1000,10],commands:[{id:'dot',kind:'circle',cx:n,cy:5,r:1,fill:'#abc'}]}]}}`);
 const {artifact,snapshot,receipt}=await verifyProgramUiDraft(moving,identity);
 assert.equal((receipt as {timelineChecked?:boolean}).timelineChecked,true);
 assert.equal(receipt.geometryChanged,true);
 const next=await runProgramUiEvent(artifact,snapshot,{type:'seek',target:'time',positionMs:450,origin:'manual'},env,{expectedSequence:0});
 assert.equal(next.sequence,1);assert.equal(next.output.draw[0]?.commands[0]?.kind==='circle'&&next.output.draw[0]?.commands[0]?.cx,450);
 for(const event of [{type:'seek',target:'time',positionMs:1001,origin:'manual'},{type:'seek',target:'scene',positionMs:1,origin:'manual'},{type:'seek',target:'time',positionMs:-1,origin:'playback'},{type:'seek',target:'time',positionMs:1.5,origin:'playback'}])await assert.rejects(runProgramUiEvent(artifact,snapshot,event,env,{expectedSequence:0}),/program_ui_event/);
 const noMotion=await verifyProgramUiDraft({...moving,source:moving.source.replace('cx:n','cx:0')},identity);
 assert.equal((noMotion.receipt as {timelineChecked?:boolean}).timelineChecked,undefined,"moving only the time control does not prove visible animation");
 const wrong=await verifyProgramUiDraft({...moving,source:moving.source.replace("event.positionMs:state.n","event.positionMs/2:state.n")},identity);
 assert.equal((wrong.receipt as {timelineChecked?:boolean}).timelineChecked,undefined);assert.ok(wrong.receipt.failedEvents);
 await assert.rejects(runProgramUiEvent(wrong.artifact,wrong.snapshot,{type:'seek',target:'time',positionMs:500,origin:'manual'},env,{expectedSequence:0}),/program_ui_timeline_mismatch/);
});

test("generic drag verifies exact visible target geometry and bounded absolute transactions",async()=>{
 const {ProgramUiBlockSchema,ProgramUiReceiptSchema}=await import("../../../packages/agent-contracts/src/program-ui.js");
 // The shape represents an arbitrary draggable user-defined vector control.
 const moving={...draft(`({state,event})=>{const x=event.type==='drag'?event.x:state.x,y=event.type==='drag'?event.y:state.y;return {state:{x,y},view:{root:'scene',nodes:[{id:'scene',kind:'scene',label:'Vector space'}]},draw:[{sceneId:'scene',viewBox:[-20,-10,100,80],drag:{shapeId:'vector',label:'Move vector',x,y},commands:[{id:'vector',kind:'line',x1:0,y1:0,x2:x,y2:y,stroke:'#abc'},{id:'other',kind:'circle',cx:x,cy:y,r:1,fill:'#123'}]}]}}`),initialState:{x:20,y:30}};
 const {artifact,snapshot,receipt}=await verifyProgramUiDraft(moving,identity);
 assert.equal(receipt.dragChecked,true);assert.equal(receipt.dragSceneId,'scene');assert.equal(receipt.dragShapeId,'vector');assert.equal(receipt.geometryChanged,true);
 const next=await runProgramUiEvent(artifact,snapshot,{type:'drag',target:'scene',shapeId:'vector',x:35.5,y:14.25,origin:'manual'},env,{expectedSequence:0});
 assert.equal(next.sequence,1);assert.deepEqual(next.output.state,{x:35.5,y:14.25});
 assert.equal(next.output.draw[0]!.drag!.x,35.5);assert.equal(next.output.draw[0]!.drag!.y,14.25);
 for(const event of [
  {type:'drag',target:'scene',shapeId:'other',x:2,y:3,origin:'manual'},
  {type:'drag',target:'wrong',shapeId:'vector',x:2,y:3,origin:'manual'},
  {type:'drag',target:'scene',shapeId:'vector',x:-21,y:3,origin:'pointer'},
  {type:'drag',target:'scene',shapeId:'vector',x:81,y:3,origin:'manual'},
  {type:'drag',target:'scene',shapeId:'vector',x:2,y:71,origin:'manual'},
  {type:'drag',target:'scene',shapeId:'vector',x:2,y:Number.NaN,origin:'pointer'},
  {type:'drag',target:'scene',shapeId:'vector',x:2,y:3,origin:'other'}
 ])await assert.rejects(runProgramUiEvent(artifact,snapshot,event,env,{expectedSequence:0}),/program_ui_event/);
 const disabled=structuredClone(snapshot);disabled.output.draw[0]!.drag!.disabled=true;
 await assert.rejects(runProgramUiEvent(artifact,disabled,{type:'drag',target:'scene',shapeId:'vector',x:2,y:3,origin:'manual'},env,{expectedSequence:0}),/program_ui_event/);

 const wrongReceipt={...receipt,dragShapeId:'other'};
 assert.equal(ProgramUiReceiptSchema.safeParse({...receipt,dragSceneId:undefined}).success,false);
 assert.equal(ProgramUiBlockSchema.safeParse({kind:'program',artifact,snapshot,receipt:wrongReceipt}).success,false);
 const bad=structuredClone(snapshot.output);bad.draw[0]!.drag!.shapeId='missing';
 assert.equal(ProgramUiOutputSchema.safeParse(bad).success,false);
 const box=structuredClone(snapshot.output);box.draw[0]!.drag!.x=200;
 assert.equal(ProgramUiOutputSchema.safeParse(box).success,false);
 const hidden=structuredClone(snapshot.output);const first=hidden.draw[0]!.commands[0]!;
 assert.equal(first.kind,'line');if(first.kind==='line')first.stroke='none';
 assert.equal(ProgramUiOutputSchema.safeParse(hidden).success,false);
 const multiple=structuredClone(snapshot.output);multiple.view={root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['scene','second']},...multiple.view.nodes,{id:'second',kind:'scene',label:'Another scene'}]};multiple.draw.push({...structuredClone(multiple.draw[0]!),sceneId:'second'});
 assert.equal(ProgramUiOutputSchema.safeParse(multiple).success,false);
 const noDrag=structuredClone(snapshot);delete noDrag.output.draw[0]!.drag;
 assert.equal(ProgramUiBlockSchema.safeParse({kind:'program',artifact,snapshot:noDrag,receipt}).success,false);
 const payload:{source:string;expected:string}[]=[
  {source:moving.source.replace('x2:x,y2:y','x2:20,y2:30'),expected:'changing another shape or only an anchor does not verify the target'},
  {source:moving.source.replace('x2:x,y2:y','x2:20,y2:30').replace("cx:x,cy:y","cx:20,cy:30"),expected:'only anchor does not count'},
  {source:moving.source.replace('x2:x,y2:y','x2:20,y2:30').replace("stroke:'#abc'","stroke:event.type==='drag'?'#def':'#abc'"),expected:'paint color alone does not prove geometry'},
 ];
 for(const noProof of payload){const result=await verifyProgramUiDraft({...moving,source:noProof.source},identity);assert.equal(result.receipt.dragChecked,undefined,noProof.expected);}
 const wrong=await verifyProgramUiDraft({...moving,source:moving.source.replace("label:'Move vector',x,y","label:'Move vector',x:20,y:30")},identity);
 assert.equal(wrong.receipt.dragChecked,undefined);assert.equal(wrong.receipt.failedEvents,1);
 await assert.rejects(runProgramUiEvent(wrong.artifact,wrong.snapshot,{type:'drag',target:'scene',shapeId:'vector',x:2,y:3,origin:'manual'},env,{expectedSequence:0}),/program_ui_drag_mismatch/);
 const changedBox=await verifyProgramUiDraft({...moving,source:moving.source.replace("viewBox:[-20,-10,100,80]","viewBox:[-20,-10,event.type==='drag'?110:100,80]")},identity);
 assert.equal(changedBox.receipt.dragChecked,undefined);assert.equal(changedBox.receipt.failedEvents,1);
});

test("generic toggle independently proves four visible layer controls without displacing timeline and drag",async t=>{
 const {ProgramUiBlockSchema,ProgramUiReceiptSchema}=await import("../../../packages/agent-contracts/src/program-ui.js");
 const layerSource=`({state,event})=>{let {a,b,c,d,n,ms,x,y}=state;
   if(event.type==='toggle'){if(event.target==='a')a=event.checked;if(event.target==='b')b=event.checked;if(event.target==='c')c=event.checked;if(event.target==='d')d=event.checked;}
   if(event.type==='input')n=event.value;if(event.type==='press')n++;if(event.type==='seek')ms=event.positionMs;if(event.type==='drag'){x=event.x;y=event.y;}
   return {state:{a,b,c,d,n,ms,x,y},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['a','b','c','d','scene','time','number','count','plus']},
   {id:'a',kind:'toggle',label:'Regions',checked:a},{id:'b',kind:'toggle',label:'Connections',checked:b},{id:'c',kind:'toggle',label:'Data labels',checked:c},{id:'d',kind:'toggle',label:'Trace',checked:d},
   {id:'scene',kind:'scene',label:'Synthetic spatial model'},{id:'time',kind:'timeline',label:'Trace time',positionMs:ms,durationMs:1000},
   {id:'number',kind:'slider',label:'Scale',min:0,max:10,step:1,value:n},{id:'count',kind:'metric',label:'Scale',value:String(n)},{id:'plus',kind:'button',label:'Increase'}]},
   draw:[{sceneId:'scene',viewBox:[0,0,100,100],drag:{shapeId:'point',label:'Reference point',x,y},commands:[{id:'point',kind:'circle',cx:x,cy:y,r:2,fill:'#369'},{id:'moving',kind:'circle',cx:ms/10,cy:60,r:2,fill:'#123'},
   ...(a?[{id:'area',kind:'rect',x:10,y:10,width:15,height:8,fill:'#abc'}]:[]),...(b?[{id:'connection',kind:'line',x1:10,y1:10,x2:55,y2:80,stroke:'#444'}]:[]),
   ...(c?[{id:'annotation',kind:'text',x:30,y:30,text:'Example data label'}]:[]),...(d?[{id:'trace',kind:'path',segments:[['M',0,80],['Q',50,20,100,80]],stroke:'#abc'}]:[])]}]};}`;
 const fixture={...draft(layerSource),initialState:{a:true,b:false,c:true,d:false,n:5,ms:0,x:20,y:20}};
 const start=performance.now();
 const {artifact,snapshot,receipt}=await verifyProgramUiDraft(fixture,identity);
 t.diagnostic('mixed program initialization plus eight sampled interactions: '+(performance.now()-start).toFixed(2)+' ms (real QuickJS Host; not frontend paint)');
 assert.deepEqual(receipt.toggleIds,['a','b','c','d']);assert.equal(receipt.timelineChecked,true);assert.equal(receipt.dragChecked,true);assert.equal(receipt.testedEvents,8);assert.equal(receipt.changedEvents,8);
 const next=await runProgramUiEvent(artifact,snapshot,{type:'toggle',target:'a',checked:false},env,{expectedSequence:0});
 assert.equal(next.sequence,1);assert.equal(next.output.draw[0]!.commands.some(shape=>shape.id==='area'),false);
 assert.equal(next.output.draw[0]!.commands.some(shape=>shape.id==='annotation'),true);
 const next2=await runProgramUiEvent(artifact,next,{type:'toggle',target:'d',checked:true},env,{expectedSequence:1});
 assert.equal(next2.sequence,2);assert.equal(next2.output.draw[0]!.commands.some(shape=>shape.id==='trace'),true);
 for(const event of [
   {type:'toggle',target:'a',checked:true}, // already true
   {type:'toggle',target:'plus',checked:false},{type:'toggle',target:'missing',checked:false},
   {type:'toggle',target:'a',checked:'false'},{type:'toggle',target:'a',checked:false,source:'x'}
 ])await assert.rejects(runProgramUiEvent(artifact,snapshot,event,env,{expectedSequence:0}),/program_ui_event/);
 const disabled=structuredClone(snapshot);const a=disabled.output.view.nodes.find(n=>n.id==='a');
 if(a?.kind==='toggle')a.disabled=true;
 await assert.rejects(runProgramUiEvent(artifact,disabled,{type:'toggle',target:'a',checked:false},env,{expectedSequence:0}),/program_ui_event/);
 assert.equal(ProgramUiReceiptSchema.safeParse({...receipt,toggleIds:['a','a']}).success,false);
 assert.equal(ProgramUiReceiptSchema.safeParse({...receipt,toggleIds:[]}).success,false);
 assert.equal(ProgramUiReceiptSchema.safeParse({...receipt,changedEvents:3,toggleIds:['a','b','c','d']}).success,false);
 assert.equal(ProgramUiReceiptSchema.safeParse({...receipt,changedEvents:4}).success,false,'a toggle proof cannot recycle another control receipt');
 assert.equal(ProgramUiBlockSchema.safeParse({kind:'program',artifact,snapshot,receipt:{...receipt,toggleIds:['plus']}}).success,false);
 const tooMany=structuredClone(snapshot.output);const root=tooMany.view.nodes.find(n=>n.id==='root');if(root?.kind==='stack')root.children.push('fifth');
 tooMany.view.nodes.push({id:'fifth',kind:'toggle',label:'Extra',checked:true});
 assert.equal(ProgramUiOutputSchema.safeParse(tooMany).success,false);
});

test("generic toggle proof requires meaningful visible change, not its checkbox, label or raw state",async()=>{
 const contentSource=`({state,event})=>{const details=event.type==='toggle'?event.checked:state.details;return {state:{details},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['switch','content']},{id:'switch',kind:'toggle',label:details?'Hide explanation':'Show explanation',checked:details},{id:'content',kind:'text',variant:'body',text:details?'Detailed interpretation':'Summary'}]},draw:[]}}`;
 const educational={...draft(contentSource),initialState:{details:false}};
 const verified=await verifyProgramUiDraft(educational,identity);
 assert.deepEqual(verified.receipt.toggleIds,['switch']);
 const next=await runProgramUiEvent(verified.artifact,verified.snapshot,{type:'toggle',target:'switch',checked:true},env,{expectedSequence:0});
 const content=next.output.view.nodes.find(n=>n.id==='content');assert.equal(content?.kind==='text'&&content.text,'Detailed interpretation');
 const onlyLabel=await verifyProgramUiDraft({...educational,source:contentSource.replace("details?'Detailed interpretation':'Summary'","'Summary'")},identity);
 assert.equal(onlyLabel.receipt.toggleIds,undefined);assert.equal(onlyLabel.receipt.interactionChecked,undefined);assert.equal(onlyLabel.receipt.changedEvents,0);
 const wrong=await verifyProgramUiDraft({...educational,source:contentSource.replace("checked:details","checked:false")},identity);
 assert.equal(wrong.receipt.toggleIds,undefined);assert.equal(wrong.receipt.failedEvents,1);
 await assert.rejects(runProgramUiEvent(wrong.artifact,wrong.snapshot,{type:'toggle',target:'switch',checked:true},env,{expectedSequence:0}),/program_ui_toggle_mismatch/);
});

test("generic design intent supports unfamiliar authored compositions and preserves explicit environment-independent user state",async()=>{
 const {PresentationEnvironmentSchema,createPresentationEnvironment,presentationContainerClass}=await import("../../../packages/agent-contracts/src/program-ui.js");
 const contentSource=`({state,event,env})=>{const parcels=event.type==='input'?event.value:state.parcels;
 return {state:{parcels},view:{root:'root',nodes:[
 {id:'root',kind:'stack',direction:'column',gap:env.presentation?.density==='compact'?'compact':'spacious',align:'stretch',role:'section',children:['title','main','controls']},
 {id:'title',kind:'text',variant:'section',tone:'accent',text:'Synthetic parcel flow'},
 {id:'main',kind:'grid',columns:2,layout:env.presentation?.container==='compact'?'balanced':'feature',gap:'normal',children:['map','metric']},
 {id:'map',kind:'scene',label:'Parcel route'},
 {id:'metric',kind:'metric',label:'Travel',value:String(parcels*2),unit:'m',tone:env.presentation?.theme==='dark'?'accent':'neutral',emphasis:'strong'},
 {id:'controls',kind:'stack',direction:'row',gap:'compact',align:'center',role:'toolbar',children:['range','formula']},
 {id:'range',kind:'slider',label:'Parcel count',min:1,max:9,step:1,value:parcels},
 {id:'formula',kind:'text',variant:'formula',text:'d = 2 × count'}
 ]},draw:[{sceneId:'map',viewBox:[0,0,100,100],commands:[{id:'point',kind:'circle',cx:parcels*10,cy:50,r:2,fill:'#abc'}]}]}}`;
 const {artifact,snapshot,receipt}=await verifyProgramUiDraft({...draft(contentSource),initialState:{parcels:2}},identity);
 assert.equal(receipt.sliderChanged,true);assert.equal(receipt.geometryChanged,true);
 const grid=snapshot.output.view.nodes.find(n=>n.id==='main');assert.equal(grid?.kind==='grid'&&grid.layout,'feature');
 const plain=ProgramUiEnvSchema.parse(env);assert.equal(plain.presentation,undefined);
 for(const [width,sizeClass] of [[320,'compact'],[480,'compact'],[481,'medium'],[640,'medium'],[641,'wide'],[1280,'wide']] as const){
  assert.equal(presentationContainerClass(width),sizeClass);
  const presentation=createPresentationEnvironment({width,theme:'dark',chromeLocale:'en',motion:'reduced'});
  assert.equal(presentation.version,'1.0');assert.equal(presentation.container,sizeClass);assert.equal(presentation.density,sizeClass==='compact'?'compact':'comfortable');
  assert.equal(PresentationEnvironmentSchema.safeParse(presentation).success,true);
  assert.equal(ProgramUiEnvSchema.safeParse({...env,theme:'dark',viewport:{...env.viewport,width},presentation}).success,true);
 }
 const presentation=createPresentationEnvironment({width:320,theme:'dark',chromeLocale:'en',motion:'reduced'});
 assert.equal(ProgramUiEnvSchema.safeParse({...env,viewport:{...env.viewport,width:320},presentation}).success,false,'theme must agree');
 assert.equal(ProgramUiEnvSchema.safeParse({...env,theme:'dark',viewport:{...env.viewport,width:800},presentation}).success,false,'size class must derive from viewport');
 assert.equal(PresentationEnvironmentSchema.safeParse({...presentation,css:{color:'red'}}).success,false);
 assert.equal(PresentationEnvironmentSchema.safeParse({...presentation,chromeLocale:'fr'}).success,false);
 assert.equal(PresentationEnvironmentSchema.safeParse({...presentation,version:'2.0'}).success,false);
 const next=await runProgramUiEvent(artifact,snapshot,{type:'input',target:'range',value:6},{...env,theme:'dark',viewport:{...env.viewport,width:320},presentation},{expectedSequence:0});
 assert.equal(next.sequence,1);assert.deepEqual(next.output.state,{parcels:6});
 const distance=next.output.view.nodes.find(n=>n.id==='metric');assert.equal(distance?.kind==='metric'&&distance.value,'12');assert.equal(distance?.kind==='metric'&&distance.unit,'m');assert.equal(distance?.kind==='metric'&&distance.tone,'accent');
 const narrowGrid=next.output.view.nodes.find(n=>n.id==='main');assert.equal(narrowGrid?.kind==='grid'&&narrowGrid.layout,'balanced');
 const title=next.output.view.nodes.find(n=>n.id==='title');assert.equal(title?.kind==='text'&&title.text,'Synthetic parcel flow','authored text is not translated or rewritten by chrome locale');
 const changed=await runProgramUiEvent(artifact,next,{type:'input',target:'range',value:7},{...env,theme:'light',viewport:{...env.viewport,width:900},presentation:createPresentationEnvironment({width:900,theme:'light',chromeLocale:'zh',motion:'full'})},{expectedSequence:1});
 assert.equal(changed.sequence,2);assert.deepEqual(changed.output.state,{parcels:7});
 const wideGrid=changed.output.view.nodes.find(n=>n.id==='main');assert.equal(wideGrid?.kind==='grid'&&wideGrid.layout,'feature');
 // A new presentation style changes no author state by itself: only these
 // explicit events incremented the sequence.
 assert.equal(snapshot.sequence,0);assert.deepEqual(snapshot.output.state,{parcels:2});
 const bad=structuredClone(snapshot.output),bgrid=bad.view.nodes.find(n=>n.id==='main');
 if(bgrid?.kind==='grid')bgrid.columns=3;
 assert.equal(ProgramUiOutputSchema.safeParse(bad).success,false,'feature layout requires two columns');
 const css=structuredClone(snapshot.output);Object.assign(css.view.nodes[0]!,{style:{color:'red'}});
 assert.equal(ProgramUiOutputSchema.safeParse(css).success,false);
 const arbitrary=structuredClone(snapshot.output);Object.assign(arbitrary.view.nodes[0]!,{gap:'10px'});
 assert.equal(ProgramUiOutputSchema.safeParse(arbitrary).success,false);
 const invalidMetric=structuredClone(snapshot.output);Object.assign(invalidMetric.view.nodes.find(n=>n.id==='metric')!,{unit:'a'.repeat(25)});
 assert.equal(ProgramUiOutputSchema.safeParse(invalidMetric).success,false);
});

test("generic design style and layout alone never count as meaningful interaction observation",async()=>{
 const cardSource=`({state,event})=>{const on=event.type==='toggle'?event.checked:state.on;return {state:{on},view:{root:'root',nodes:[
 on?{id:'root',kind:'grid',columns:2,layout:'feature',gap:'spacious',children:['title','metric','switch']}:{id:'root',kind:'stack',direction:'column',role:'section',align:'start',gap:'compact',children:['wrapper','switch']},
 ...(!on?[{id:'wrapper',kind:'stack',direction:'row',role:'cluster',children:['title','metric']}]:[]),
 {id:'title',kind:'text',variant:on?'heading':'section',tone:on?'accent':'neutral',text:'Synthetic water usage'},
 {id:'metric',kind:'metric',label:'Volume',value:'12',unit:'L',emphasis:on?'strong':'normal',tone:on?'success':'neutral'},
 {id:'switch',kind:'toggle',label:on?'Compact off':'Compact on',checked:on}]
 },draw:[]}}`;
 const styleOnly=await verifyProgramUiDraft({...draft(cardSource),initialState:{on:false}},identity);
 assert.equal(styleOnly.receipt.changedEvents,0);assert.equal(styleOnly.receipt.interactionChecked,undefined);assert.equal(styleOnly.receipt.toggleIds,undefined);
 const meaningful=await verifyProgramUiDraft({...draft(cardSource.replace("value:'12'","value:on?'24':'12'")),initialState:{on:false}},identity);
 assert.deepEqual(meaningful.receipt.toggleIds,['switch']);assert.equal(meaningful.receipt.changedEvents,1);
 const next=await runProgramUiEvent(meaningful.artifact,meaningful.snapshot,{type:'toggle',target:'switch',checked:true},env,{expectedSequence:0});
 const metric=next.output.view.nodes.find(n=>n.id==='metric');assert.equal(metric?.kind==='metric'&&metric.value,'24');
 const old=await verifyProgramUiDraft(draft(),identity);
 assert.equal(old.receipt.testedEvents,2);assert.equal(old.receipt.buttonChanged,true);assert.equal(old.receipt.sliderChanged,true);
 assert.equal(old.snapshot.output.view.nodes.some(n=>'gap' in n||'role' in n||'layout' in n),false,'old projection not rewritten');
});

test("generic design styling cannot certify timeline, drag or toggle when their meaningful projections stay fixed",async()=>{
 const source=`({state,event})=>{const n=event.type==='seek'?event.positionMs:state.n,x=event.type==='drag'?event.x:state.x,y=event.type==='drag'?event.y:state.y,toggle=event.type==='toggle'?event.checked:state.toggle,style=event.type!=='init';
 return {state:{n,x,y,toggle},view:{root:'root',nodes:[
 {id:'root',kind:'stack',direction:style?'row':'column',gap:style?'spacious':'compact',align:style?'center':'start',role:style?'cluster':'section',children:['time','scene','text','metric','switch']},
 {id:'time',kind:'timeline',label:'Time',durationMs:1000,positionMs:n},
 {id:'scene',kind:'scene',label:'Diagram'},
 {id:'text',kind:'text',variant:style?'heading':'caption',tone:style?'accent':'neutral',text:'Unchanged'},
 {id:'metric',kind:'metric',label:'Value',value:'5',unit:'cm',emphasis:style?'strong':'normal',tone:style?'warning':'neutral'},
 {id:'switch',kind:'toggle',label:style?'Expanded':'Compact',checked:toggle}
 ]},draw:[{sceneId:'scene',viewBox:[0,0,100,100],drag:{shapeId:'point',label:'Marker',x,y},commands:[{id:'point',kind:'circle',cx:20,cy:20,r:2,fill:'#abc'}]}]}}`;
 const result=await verifyProgramUiDraft({...draft(source),initialState:{n:0,x:20,y:20,toggle:false}},identity);
 assert.equal(result.receipt.testedEvents,3);assert.equal(result.receipt.failedEvents,0);assert.equal(result.receipt.changedEvents,0);
 assert.equal(result.receipt.timelineChecked,undefined);assert.equal(result.receipt.dragChecked,undefined);assert.equal(result.receipt.toggleIds,undefined);
 assert.equal(result.receipt.geometryChanged,undefined);assert.equal(result.receipt.interactionChecked,undefined);
});

test("declared drag rectangle verifies all corners, rejects outside and changing bounds",async()=>{
 const moving={...draft(`({state,event})=>{const x=event.type==='drag'?event.x:state.x,y=event.type==='drag'?event.y:state.y;return {state:{x,y},view:{root:'scene',nodes:[{id:'scene',kind:'scene',label:'Point editor'}]},draw:[{sceneId:'scene',viewBox:[0,0,100,100],drag:{shapeId:'dot',label:'Move point',x,y,bounds:[10,20,60,50]},commands:[{id:'dot',kind:'circle',cx:x,cy:y,r:1,fill:'#123'}]}]}}`),initialState:{x:40,y:40}};
 const {artifact,snapshot,receipt}=await verifyProgramUiDraft(moving,identity);
 assert.equal(receipt.dragChecked,true);assert.equal(receipt.testedEvents,5);assert.equal(receipt.changedEvents,5);
 let current=snapshot;
 for(const [x,y] of [[10,20],[70,20],[70,70],[10,70],[28.125,43.875]]){
   current=await runProgramUiEvent(artifact,current,{type:'drag',target:'scene',shapeId:'dot',x:x!,y:y!,origin:'pointer'},env,{expectedSequence:current.sequence});
   assert.deepEqual(current.output.state,{x,y});
 }
 for(const [x,y] of [[9,20],[70.001,30],[20,19],[20,71]]){
   await assert.rejects(runProgramUiEvent(artifact,current,{type:'drag',target:'scene',shapeId:'dot',x:x!,y:y!,origin:'pointer'},env,{expectedSequence:current.sequence}),/program_ui_event_not_allowed/);
 }
 const invalid=structuredClone(snapshot.output);invalid.draw[0]!.drag!.bounds=[-1,0,100,100];
 assert.equal(ProgramUiOutputSchema.safeParse(invalid).success,false);
 const lying=await verifyProgramUiDraft({...moving,source:moving.source.replace("event.x:state.x","Math.max(11,event.x):state.x")},identity);
 assert.equal(lying.receipt.dragChecked,undefined);assert.ok(lying.receipt.failedEvents);
 const changing=await verifyProgramUiDraft({...moving,source:moving.source.replace("bounds:[10,20,60,50]","bounds:[10,20,event.type==='drag'?61:60,50]")},identity);
 assert.equal(changing.receipt.dragChecked,undefined);
});

test("slider transactions acknowledge the requested control, not merely changed output",async()=>{
 const {artifact,snapshot,receipt}=await verifyProgramUiDraft(draft(source.replace("n=event.value","n=event.value/2")),identity);
 assert.equal(receipt.sliderChanged,undefined);
 await assert.rejects(runProgramUiEvent(artifact,snapshot,{type:"input",target:"range",value:8},env,{expectedSequence:0}),/program_ui_slider_mismatch/);
 assert.equal(snapshot.sequence,0);
 const next=await runProgramUiEvent(artifact,snapshot,{type:"press",target:"add"},env,{expectedSequence:0});
 assert.equal(next.sequence,1);assert.deepEqual(next.output.state,{n:1});
});
