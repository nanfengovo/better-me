import assert from "node:assert/strict";
import test from "node:test";
import * as c from "@better-me/agent-contracts";
import * as profiles from "../src/kernel/cloud-ui-author-profile.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { runProgramUiEvent } from "../src/capabilities/program-ui.js";
import { sealProgramReplyBlocks } from "../src/kernel/program-reply.js";
import { validateReplyDocumentCandidate } from "../src/kernel/reply-document-acceptance.js";
import { executeTransform } from "../src/capabilities/sandbox.js";
const runtime=c.careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
const task={id:"tree-author-qa",turn:1,kind:"free_chat",runtimeBinding:runtime,conversation:{messages:[{id:"u",role:"user",content:"请设计一个能在回答中直接操作的交互式可视化，调整虚构库存数值并显示余额。初始5，范围0至10。不读取简历、不读取个人记忆、不联网、不调用工具。"}]}} as c.FreeChatTask;
const env=c.ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:0,viewport:{width:480,height:360,pixelRatio:1},theme:"light"});
const signal=new AbortController().signal;
const raw=(tree:unknown,state:unknown={})=>({state,tree});
const text=(value="note")=>({kind:"text",variant:"body",text:value});
const stack=(...children:unknown[])=>({kind:"stack",direction:"column",children});
const metric=(value="0")=>({kind:"metric",label:"Balance",value});
const slider={kind:"slider",key:"qty",label:"Quantity",min:0,max:10,step:1,value:5};
const scene=(commands:unknown[],drag?:unknown)=>({kind:"scene",key:"plot",label:"Drawing",draw:{viewBox:[0,0,100,100],commands,...(drag?{drag}:{})}});
const dot={kind:"circle",key:"point",cx:10,cy:10,r:2,fill:"#abc"};
const auth=(body:string,initialStateJson="{}")=>({kind:"program",runtime:"quickjs-ui-v1",body,initialStateJson});
const reply=(block:unknown)=>({kind:"reply",content:"Synthetic local example.",blocks:[block]});
const body="const n=event.type==='input'&&event.target==='qty'?event.value:state.n;const total=n*7;return {state:{n},tree:{kind:'stack',direction:'column',children:[{kind:'slider',key:'qty',label:'Quantity',min:0,max:10,step:1,value:n},...(n>6?[{kind:'text',variant:'body',text:'Above six'}]:[]),{kind:'metric',label:'Total',value:String(total)},{kind:'scene',key:'plot',label:'Cost',draw:{viewBox:[0,0,100,100],commands:[{kind:'circle',cx:total,cy:50,r:2,fill:'#abc'}]}}]}};";
const draft=auth(body,'{"n":5}');
test("pure lowering emits canonical nodes, stable interactive keys, inline scene and automatic structural IDs",()=>{
 const tree=stack(text(),slider,metric("35"),scene([dot,{kind:"line",x1:0,y1:0,x2:40,y2:40,stroke:"#123"}]));
 const output=c.lowerProgramUiTree(raw(tree,{n:5}));
 assert.ok(output);assert.equal(output.view.root,"auto:0");assert.deepEqual(output.view.nodes[0],{kind:"stack",direction:"column",id:"auto:0",children:["auto:0_0","qty","auto:0_2","plot"]});
 assert.equal(output.draw[0]?.sceneId,"plot");assert.deepEqual(output.draw[0]?.commands.map(s=>s.id),["point","auto:1"]);
 assert.deepEqual(c.lowerProgramUiTree(raw(tree,{n:5})),output);
 const next=c.lowerProgramUiTree(raw(stack(metric(),scene([dot]),slider),{n:5}));
 assert.ok(next.view.nodes.some(n=>n.id==="qty"));assert.ok(next.draw.some(d=>d.sceneId==="plot"));
 assert.ok(c.ProgramUiOutputSchema.safeParse(output).success);
});
test("invalid author structure, unknown props, keys, drag refs, graph and budgets are rejected, never silently normalized",()=>{
 const bad=[
  raw(stack({...slider,key:undefined})),raw(stack(slider,slider)),raw(stack({...slider,key:"auto:0"})),
  raw(stack({...text(),id:"x"})),raw(stack({...text(),onClick:"script"})),raw(stack({...text(),children:[]})),
  raw(stack(scene([{...dot,key:"auto:0"}]))),raw(stack(scene([dot,dot]))),
  raw(stack(scene([dot],{shapeId:"auto:0",label:"Move",x:10,y:10}))),
  raw(stack(scene([dot],{shapeId:"missing",label:"Move",x:10,y:10}))),
  raw(stack({...scene([dot]),draw:{viewBox:[0,0,100,100],commands:[{...dot,fill:"url(https://example.invalid)"}]}})),
  raw(stack(...Array.from({length:65},()=>text()))),raw(stack(...Array.from({length:5},()=>stack(...Array.from({length:60},()=>text()))))),
  raw([...Array(1)]),{...raw(text()),draw:[]},{...raw(text()),view:{root:"r",nodes:[]}},
 ];
 let deep:unknown=text();for(let i=0;i<20;i++)deep=stack(deep);bad.push(raw(deep));
 for(const v of bad)assert.throws(()=>c.lowerProgramUiTree(v),/program_ui_tree_/);
 assert.throws(()=>c.lowerProgramUiTree(raw(scene([{...dot,cx:Infinity}]))));
});
test("new layout author profile is explicit, strips duplicated graph syntax and never accepts the trusted projection marker on model wire",()=>{
 const contract={mode:"cloud_presentation",program:true,authorProfile:"program-tree-experiment"};
 const protocol=careerTaskProtocol("free_chat",undefined,contract);
 assert.ok(protocol.schema.safeParse(reply(draft)).success);
 assert.match(protocol.instructions,/nested tree/i);assert.doesNotMatch(protocol.instructions,/view=\{root/);
 assert.equal(protocol.schema.safeParse(reply({...draft,projection:"tree-v1"})).success,false);
 assert.equal(profiles.selectCloudUiAuthorProfile(task,true,"program-tree-experiment"),"program-tree-experiment");
 assert.equal(profiles.selectCloudUiAuthorProfile(task,false,"program-tree-experiment"),undefined);
 assert.notEqual(profiles.authorProtocolVersion("program-tree-experiment"),profiles.authorProtocolVersion("program-body-experiment"));
 const lowered=c.compileProgramUiTreeDraft(draft)!;
 assert.equal(lowered.projection,"tree-v1");assert.equal(c.ProgramUiModelDraftSchema.safeParse(lowered).success,false);
 const frames:unknown[]=[];const scanner=new c.ProgressiveReplyScanner(task.id,(_i,d)=>frames.push(d),"tree-v1");
 const wire=JSON.stringify(reply(draft));const observed=[...scanner.push(wire.slice(0,-3)),...scanner.push(wire.slice(-3))];
 assert.deepEqual(frames,[lowered]);assert.equal(observed.at(-1)?.programCandidateDigest,c.programUiModelCandidateDigest(task.id,lowered));
 assert.notEqual(c.programUiModelCandidateDigest(task.id,lowered),c.programUiModelCandidateDigest(task.id,c.compileProgramUiBodyDraft(draft)!));
 const other={kind:"calculator",title:"unadvertised",inputs:[{id:"n",label:"Quantity",min:0,max:10,defaultValue:1}],outputs:[{label:"Total",formula:"n*2"}]};
 for(const format of ["body-v1","tree-v1"] as const){
  const guarded=new c.ProgressiveReplyScanner(task.id,()=>assert.fail("unexpected candidate"),format);
  assert.equal(guarded.push(JSON.stringify(reply(other))).at(-1)?.status,"degraded");
 }
 const denied=awaitSeal(reply(lowered),false);return denied.then(w=>assert.throws(()=>validateReplyDocumentCandidate(w)));
});
function awaitSeal(wire:unknown,tree:boolean){return sealProgramReplyBlocks(wire,task,signal,undefined,tree);}
test("same bounded Host and browser Worker compile after guest JSON, stable controls across conditional layout, shared computed value",async()=>{
 const lowered=profiles.lowerProgramBodyReply(reply(draft),"tree-v1");
 const wire=await awaitSeal(lowered,true) as {blocks:c.ProgramUiBlock[]};validateReplyDocumentCandidate(wire);
 const block=wire.blocks[0]!;assert.equal(block.artifact.projection,"tree-v1");assert.equal(block.receipt.sliderChanged,true);assert.equal(block.receipt.geometryChanged,true);
 const event={type:"input",target:"qty",value:8} as const;
 const host=await runProgramUiEvent(block.artifact,block.snapshot,event,env,{expectedSequence:0});
 assert.deepEqual(host.output.state,{n:8});assert.equal(host.output.view.nodes.find(n=>n.kind==="metric")?.value,"56");
 const command=host.output.draw[0]?.commands[0];assert.equal(command?.kind==="circle"&&command.cx,56);
 assert.ok(host.output.view.nodes.some(n=>n.id==="qty"&&n.kind==="slider"&&n.value===8));
 const worker=await c.handleProgramUiWorkerInvocation({id:1,input:{artifact:block.artifact,state:block.snapshot.output.state,event,env}},async(wrapper,input)=>executeTransform(wrapper,input));
 assert.ok(worker?.ok);assert.deepEqual(worker.output,host.output);
 const {projection:_,...unmarked}=block.artifact;
 await assert.rejects(runProgramUiEvent(unmarked,block.snapshot,event,env,{expectedSequence:0}),/program_ui_artifact_integrity/);
 const wrong=await c.handleProgramUiWorkerInvocation({id:1,input:{artifact:unmarked,state:block.snapshot.output.state,event,env}},async(wrapper,input)=>executeTransform(wrapper,input));
 assert.equal(wrong?.ok,false);
});
test("other independent domains, keyed button and timeline work without domain templates",async()=>{
 const cases=[
  {initial:'{"n":0}',body:"const n=event.type==='press'?state.n+1:state.n;return {state:{n},tree:{kind:'stack',direction:'row',children:[{kind:'button',key:'add',label:'Enqueue'},{kind:'metric',label:'Queued',value:String(n)}]}};",event:{type:"press",target:"add"},proof:"buttonChanged",expected:1},
  {initial:'{"n":0}',body:"const n=event.type==='seek'?event.positionMs:state.n;return {state:{n},tree:{kind:'stack',direction:'column',children:[{kind:'timeline',key:'t',label:'Phase',durationMs:1000,positionMs:n},{kind:'scene',key:'p',label:'Clock',draw:{viewBox:[0,0,100,100],commands:[{kind:'circle',cx:10+n/20,cy:30,r:2,fill:'#abc'}]}}]}};",event:{type:"seek",target:"t",positionMs:500,origin:"manual"},proof:"timelineChecked",expected:500}
 ] as const;
 for(const f of cases){
  const out=await awaitSeal(profiles.lowerProgramBodyReply(reply(auth(f.body,f.initial)),"tree-v1"),true) as {blocks:c.ProgramUiBlock[]};
  validateReplyDocumentCandidate(out);const block=out.blocks[0]!;
  assert.equal(block.receipt[f.proof],true);
  const next=await runProgramUiEvent(block.artifact,block.snapshot,f.event,env,{expectedSequence:0});assert.deepEqual(next.output.state,{n:f.expected});
 }
});
test("no hidden function, malformed tree or fabricated canonical projection can pass the tree-author path",async()=>{
 for(const source of ["return ()=>({state,tree:{kind:'text',variant:'body',text:'ok'}});","return {state,view:{root:'x',nodes:[{id:'x',kind:'text',variant:'body',text:'ok'}]},draw:[]};","return {state,tree:{kind:'button',label:'Missing key'}};","return {state,tree:{kind:'text',variant:'body',get text(){throw Error('private source')}}};"]){
  const result=await awaitSeal(profiles.lowerProgramBodyReply(reply(auth(source)),"tree-v1"),true);
  assert.throws(()=>validateReplyDocumentCandidate(result));
 }
});

test("toggle and dragged shape retain semantic identity when static geometry is inserted",async()=>{
 const source="const show=event.type==='toggle'?event.checked:state.show;const x=event.type==='drag'?event.x:state.x;const y=event.type==='drag'?event.y:state.y;return {state:{show,x,y},tree:{kind:'stack',direction:'column',children:[{kind:'toggle',key:'show',label:'Show axis',checked:show},{kind:'scene',key:'plot',label:'Point',draw:{viewBox:[0,0,100,100],commands:[...(show?[{kind:'line',x1:0,y1:50,x2:100,y2:50,stroke:'#aaa'}]:[]),{kind:'circle',key:'dot',cx:x,cy:y,r:3,fill:'#abc'}],drag:{shapeId:'dot',label:'Move point',x,y}}}]}};";
 const out=await awaitSeal(profiles.lowerProgramBodyReply(reply(auth(source,'{"show":false,"x":10,"y":10}')),"tree-v1"),true) as {blocks:c.ProgramUiBlock[]};
 validateReplyDocumentCandidate(out);const block=out.blocks[0]!;
 assert.deepEqual(block.receipt.toggleIds,["show"]);assert.equal(block.receipt.dragChecked,true);assert.equal(block.receipt.dragShapeId,"dot");
 const toggled=await runProgramUiEvent(block.artifact,block.snapshot,{type:"toggle",target:"show",checked:true},env,{expectedSequence:0});
 assert.deepEqual(toggled.output.draw[0]?.commands.map(v=>v.id),["auto:0","dot"]);
 const dragged=await runProgramUiEvent(block.artifact,toggled,{type:"drag",target:"plot",shapeId:"dot",x:50,y:70,origin:"pointer"},env,{expectedSequence:1});
 assert.deepEqual(dragged.output.state,{show:true,x:50,y:70});
 const dot=dragged.output.draw[0]?.commands.find(v=>v.id==="dot");assert.ok(dot?.kind==="circle"&&dot.cx===50&&dot.cy===70);
});

test("opt-in JSX is syntax only; closed candidate and final canonical digest agree, shared state works",async()=>{
 const {compileProgramUiJsxDraft}=await import("../src/kernel/program-jsx-author.js");
 const authored={...draft,body:`const n=event.type==="input"?event.value:state.n;const total=n*7;return {state:{n},tree:<stack direction="column"><slider key="qty" label="Quantity" min={0} max={10} step={1} value={n}/>{n>6?<text text="Above six" variant="body"/>:null}<metric label="Total" value={String(total)}/><scene key="plot" label="Balance" draw={{viewBox:[0,0,100,100],commands:[{kind:"circle",cx:total,cy:50,r:2,fill:"#abc"}]}}/></stack>};`};
 const compiled=compileProgramUiJsxDraft(authored);assert.ok(compiled);assert.equal(compiled.projection,"tree-v1");
 assert.equal(c.ProgramUiModelDraftSchema.safeParse(compiled).success,false);
 const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile:"program-jsx-experiment"});
 assert.match(protocol.instructions,/lowercase catalog JSX/);assert.ok(protocol.schema.safeParse(reply(authored)).success);
 assert.equal(profiles.selectCloudUiAuthorProfile(task,true,"program-jsx-experiment"),"program-jsx-experiment");
 assert.notEqual(profiles.authorProtocolVersion("program-jsx-experiment"),profiles.authorProtocolVersion("program-tree-experiment"));
 const seen:c.ProgramUiModelDraft[]=[];const scanner=new c.ProgressiveReplyScanner(task.id,(_i,d)=>seen.push(d),"jsx-v1",compileProgramUiJsxDraft);
 const raw=JSON.stringify(reply(authored)),cut=raw.indexOf("</stack>");assert.ok(cut>0);scanner.push(raw.slice(0,cut));assert.equal(seen.length,0);
 const updates=scanner.push(raw.slice(cut));assert.deepEqual(seen,[compiled]);assert.equal(updates.at(-1)?.programCandidateDigest,c.programUiModelCandidateDigest(task.id,compiled));
 const wire=await awaitSeal(profiles.lowerProgramBodyReply(reply(authored),"jsx-v1"),true) as {blocks:c.ProgramUiBlock[]};validateReplyDocumentCandidate(wire);
 const block=wire.blocks[0]!,event={type:"input",target:"qty",value:8} as const;
 const next=await runProgramUiEvent(block.artifact,block.snapshot,event,env,{expectedSequence:0});
 assert.deepEqual(next.output.state,{n:8});assert.equal(next.output.view.nodes.find(n=>n.kind==="metric")?.value,"56");assert.ok(next.output.view.nodes.some(n=>n.kind==="text"&&n.text==="Above six"));
 const worker=await c.handleProgramUiWorkerInvocation({id:1,input:{artifact:block.artifact,state:block.snapshot.output.state,event,env}},async(w,i)=>executeTransform(w,i));
 assert.ok(worker?.ok);assert.deepEqual(worker.output,next.output);
 assert.equal(compileProgramUiJsxDraft({...authored,body:"return {state,tree:<stack>};"}),undefined);
 for(const bad of ['<iframe src="https://example.invalid"/>','<button onClick={()=>1} key="a" label="Bad"/>','<stack direction="column"><button label="Missing key"/></stack>']){
  const invalid=await awaitSeal(profiles.lowerProgramBodyReply(reply({...authored,body:"return {state,tree:"+bad+"};"}),"jsx-v1"),true);
  assert.throws(()=>validateReplyDocumentCandidate(invalid));
 }
});

test("JSX layout whitespace and bounded visual aliases normalize only to canonical design tokens",async()=>{
 const {compileProgramUiJsxDraft}=await import("../src/kernel/program-jsx-author.js");
 const authored={...draft,body:`const n=event.type==="input"?event.value:state.n;return {state:{n},tree:<stack direction="column" gap={16}> <slider key="qty" label="Quantity" min={0} max={10} step={1} value={n}/> <grid columns={2} gap={8}> <metric label="Balance" value={String(n*7)} emphasis={true}/> <text text="Note" variant="body" tone="muted"/> </grid> </stack>};`};
 const lowered=compileProgramUiJsxDraft(authored)!;
 const wire=await awaitSeal(reply(lowered),true) as {blocks:c.ProgramUiBlock[]};validateReplyDocumentCandidate(wire);
 const block=wire.blocks[0]!;
 assert.equal(block.snapshot.output.view.nodes.find(n=>n.kind==="stack")?.gap,"normal");
 assert.equal(block.snapshot.output.view.nodes.find(n=>n.kind==="grid")?.gap,"compact");
 assert.equal(block.snapshot.output.view.nodes.find(n=>n.kind==="metric")?.emphasis,"strong");
 assert.equal(block.snapshot.output.view.nodes.find(n=>n.kind==="text")?.tone,"neutral");
 for(const bad of [authored.body.replace("gap={16}","gap={999}"),authored.body.replace('tone="muted"','tone="arbitrary-css"'),authored.body.replace(" <slider"," raw text <slider")]){
   const candidate=compileProgramUiJsxDraft({...authored,body:bad})!;
   const rejected=await awaitSeal(reply(candidate),true);
   assert.throws(()=>validateReplyDocumentCandidate(rejected));
 }
});
