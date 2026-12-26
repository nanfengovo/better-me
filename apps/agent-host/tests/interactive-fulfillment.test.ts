import assert from "node:assert/strict";
import test from "node:test";
import { CompositionBlockSchema } from "@better-me/agent-contracts";
import { validateExplicitPresentation } from "../src/kernel/reply-document-acceptance.js";

const request="用一个可交互图形解释以下虚构数据：参数3，改变参数时图形联动。";
const make=(geometry:string,metric="v",updates="min(10,v+1)")=>CompositionBlockSchema.parse({kind:"composition",root:"layout",inputs:[{id:"v",label:"Value",min:1,max:10,defaultValue:3,step:1}],nodes:[
  {id:"layout",kind:"stack",children:["control","scene","metric"]},
  {id:"control",kind:"localButton",label:"Next",updates:[{input:"v",formula:updates}]},
  {id:"scene",kind:"scene",shapes:[{id:"shape",kind:"circle",cx:geometry,cy:30,r:3},{id:"caption",kind:"text",x:5,y:5,text:"Value",value:"v"}]},
  {id:"metric",kind:"metric",label:"Value",formula:metric},
]});
const reply=(block:ReturnType<typeof make>)=>({content:"Illustration",blocks:[block]});
test("an interactive diagram must actually change visible geometry, not just numeric labels",()=>{
  assert.doesNotThrow(()=>validateExplicitPresentation(request,reply(make("v*5"))));
  assert.throws(()=>validateExplicitPresentation(request,reply(make("25"))),/requested_surface_geometry_missing/);
  assert.throws(()=>validateExplicitPresentation(request,reply(make("25+v-v"))),/requested_surface_geometry_missing/);
});
test("static charts and tables are not an open interactive control surface",()=>{
  assert.throws(()=>validateExplicitPresentation("设计一个交互画布，给我参数3到10。",{content:"Result",blocks:[{kind:"chart",chartType:"line",series:[{name:"Static",data:[{label:"A",value:3}]}]}]}),/requested_presentation_missing/);
});
test("a dead button cannot satisfy local control even if the visible scene references its input",()=>{
  assert.throws(()=>validateExplicitPresentation(request+"本地按钮。",reply(make("v*5","v","v"))),/requested_surface_control_missing/);
});
test("sampled interaction must not produce impossible geometry or nonfinite metrics",()=>{
  const block=make("v*5","1/(v-4)");
  assert.throws(()=>validateExplicitPresentation(request,reply(block)),/requested_surface_invalid_state/);
});

test("kernel: repeated unfulfilled local canvas publishes an explicitly incomplete Host reply, without redispatch or fake static success",async()=>{
  const {mkdtemp,rm}=await import("node:fs/promises");const {tmpdir}=await import("node:os");const {join}=await import("node:path");
  const {careerRuntimeBinding,FreeChatTaskSchema}=await import("@better-me/agent-contracts");
  const {AgentTaskKernel}=await import("../src/kernel/service.js");
  const directory=await mkdtemp(join(tmpdir(),"bm-canvas-gap-"));
  const kernel=new AgentTaskKernel({directory,ownerId:"synthetic-canvas-gap"});
  const access={session:"synthetic",valid:async()=>true};
  let calls=0;
  const runtime={runtimeFingerprint:"synthetic-canvas-gap",supportsChatPlanning:true,directFreeChatFastPath:true,
    reasoner:async()=>{calls++;return JSON.stringify({kind:"reply",content:"交互已经全部完成。",blocks:[{kind:"chart",chartType:"line",series:[{name:"Static",data:[{label:"A",value:3}]}]}]});}};
  try{
    const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
    const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:"synthetic canvas",idempotencyKey:"synthetic-canvas-gap",consent:true,runtimeBinding:binding,conversation:{messages:[{id:"u",role:"user",content:"设计一个交互画布，使用虚构参数默认3、范围1至10。"}]}},access));
    await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
    let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    for(let i=0;i<250&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
    assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.reply?.meta?.completeness,"partial");
    assert.equal(done.reply?.blocks?.length??0,0);assert.ok(done.reply?.documentFailure);assert.doesNotMatch(done.reply?.content??"",/全部完成/);
    assert.equal(done.usage.toolCalls,0);assert.equal(calls,2);
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("independent relation oracle evaluates real projected coordinates, not correct-looking metric labels",async()=>{
  const {verifyCompositionRelationSamples}=await import("../src/kernel/interactive-fulfillment.js");
  const samples=[{state:{v:3},left:{kind:"coordinate",node:"scene",shape:"shape",field:"cx"},right:{kind:"constant",value:15},op:"eq"},{state:{v:7},left:{kind:"coordinate",node:"scene",shape:"shape",field:"cx"},right:{kind:"constant",value:35},op:"eq"}] as const;
  assert.deepEqual(verifyCompositionRelationSamples(make("5*v"),samples),{status:"passed",checked:2});
  assert.deepEqual(verifyCompositionRelationSamples(make("15"),samples),{status:"failed",checked:2});
  assert.deepEqual(verifyCompositionRelationSamples(make("7*v"),[]),{status:"unverified",checked:0});
});

test("declared geometric relations are measured against actual visible shapes in sampled states",()=>{
  const candidate=(cx:string,cy:string,visible?:string)=>CompositionBlockSchema.parse({kind:"composition",root:"root",inputs:[{id:"q",label:"Position",min:1,max:9,defaultValue:3,step:1}],nodes:[
    {id:"root",kind:"stack",children:["control","scene"]},{id:"control",kind:"slider",input:"q"},
    {id:"scene",kind:"scene",shapes:[{id:"track",kind:"line",x1:0,y1:0,x2:90,y2:90},{id:"marker",kind:"circle",cx,cy,r:3,...(visible===undefined?{}:{visible})}],relations:[{kind:"pointOnSegment",point:"marker",segment:"track",tolerance:0.01},{kind:"insideViewBox",shape:"marker"}]}
  ]});
  assert.doesNotThrow(()=>validateExplicitPresentation(request,reply(candidate("q*10","q*10"))));
  // Default matches, but a reachable input changes the circle off the line.
  assert.throws(()=>validateExplicitPresentation(request,reply(candidate("q*10","30"))),/requested_surface_relation_failed/);
  assert.throws(()=>validateExplicitPresentation(request,reply(candidate("q*10","q*10","0"))),/requested_surface_relation_unobserved/);
});

test("relations use admitted shape IDs, finite segment distance and bounded tolerance, including hidden and absent operands",async()=>{
  const {checkCompositionSceneRelations,projectCompositionScene,replyDocumentSemanticIssues}=await import("@better-me/agent-contracts");
  const block=make("v*5");const scene=block.nodes.find(n=>n.kind==="scene")!;assert.equal(scene.kind,"scene");
  const build=(x:number,relation:unknown,visible?:string)=>CompositionBlockSchema.parse({...block,nodes:block.nodes.map(n=>n===scene?{...scene,shapes:[
    {id:"edge",kind:"line",x1:0,y1:10,x2:10,y2:10},{id:"marker",kind:"circle",cx:x,cy:10,r:1,...(visible===undefined?{}:{visible})},
    {id:"triangle",kind:"polygon",points:[[0,10],[10,10],[0,20]]}],relations:[relation]}:n)});
  const relation={kind:"pointOnSegment",point:"marker",segment:"edge"};
  for(const [x,rule,expected,visible] of [[5,relation,"checked",undefined],[15,relation,"failed",undefined],[5,{...relation,segment:"marker"},"invalid",undefined],[5,relation,"skipped","0"],[5,{kind:"pointOnPolygonEdge",point:"marker",polygon:"triangle"},"checked",undefined]] as const){
    const parsed=build(x,rule,visible);const node=parsed.nodes.find(n=>n.kind==="scene")!;assert.equal(node.kind,"scene");
    const projection=projectCompositionScene(node,{v:3});assert.ok(projection);assert.deepEqual(checkCompositionSceneRelations(node,projection),[expected]);
    if(expected==="failed"||expected==="invalid")assert.match(replyDocumentSemanticIssues([parsed]).join(" "),/relations/);
  }
  assert.throws(()=>build(5,{...relation,tolerance:999}));
});

test("program can satisfy open interactive canvas only from real sampled visible change, not successful init",async()=>{
  const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
  const create=(moves:boolean,updates:boolean)=>verifyProgramUiDraft({kind:"program",runtime:"quickjs-ui-v1",initialState:{v:3},resources:[],capabilities:[],source:`({state,event})=>{const v=event.type==='input'?event.value:state.v;return {state:{v},view:{root:'root',nodes:[{kind:'stack',id:'root',direction:'column',children:['slider','reading','scene']},{kind:'slider',id:'slider',min:1,max:9,step:1,value:v,label:'Value'},{kind:'metric',id:'reading',label:'Value',value:String(${updates?'v':'3'})},{kind:'scene',id:'scene',label:'Drawing'}]},draw:[{sceneId:'scene',viewBox:[0,0,100,100],commands:[{kind:'circle',id:'marker',cx:${moves?'10*v':'30'},cy:20,r:3,fill:'#abc'}]}]}}`},{artifactId:"interaction-test",revision:1});
  const staticBlock=await create(false,false),textOnly=await create(false,true),moving=await create(true,true);
  assert.throws(()=>validateExplicitPresentation(request,{content:"Result",blocks:[staticBlock]}),/requested_surface_geometry_missing|requested_presentation_missing/);
  assert.throws(()=>validateExplicitPresentation(request,{content:"Result",blocks:[textOnly]}),/requested_surface_geometry_missing/);
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"Result",blocks:[moving]}));
});

test("canvas fallback calculator must change an output when a legal input changes",()=>{
  const prompt="设计一个交互画布，虚构参数默认3、范围1至9。";
  const block={kind:"calculator" as const,inputs:[{id:"q",label:"Input",min:1,max:9,defaultValue:3}],outputs:[{label:"Value",formula:"q-q"}]};
  assert.throws(()=>validateExplicitPresentation(prompt,{content:"Result",blocks:[block]}),/requested_presentation_missing/);
  assert.doesNotThrow(()=>validateExplicitPresentation(prompt,{content:"Result",blocks:[{...block,outputs:[{label:"Value",formula:"2*q"}]}]}));
});

test("program with working slider and inert button cannot satisfy an explicit button requirement",async()=>{
  const {verifyProgramUiDraft}=await import("../src/capabilities/program-ui.js");
  const source=(buttonWorks:boolean)=>`({state,event})=>{const v=event.type==='input'?event.value:${buttonWorks?'event.type===\'press\'?Math.min(9,state.v+1):state.v':'state.v'};return {state:{v},view:{root:'root',nodes:[{kind:'stack',id:'root',direction:'column',children:['slider','button','scene']},{kind:'slider',id:'slider',min:1,max:9,step:1,value:v,label:'Value'},{kind:'button',id:'button',label:'Next'},{kind:'scene',id:'scene',label:'Drawing'}]},draw:[{sceneId:'scene',viewBox:[0,0,100,100],commands:[{kind:'circle',id:'marker',cx:10*v,cy:20,r:3,fill:'#abc'}]}]}}`;
  const create=(works:boolean)=>verifyProgramUiDraft({kind:"program",runtime:"quickjs-ui-v1",initialState:{v:3},resources:[],capabilities:[],source:source(works)},{artifactId:"button-test",revision:1});
  const dead=await create(false),working=await create(true);
  assert.equal(dead.receipt.sliderChanged,true);assert.equal(dead.receipt.buttonChanged,undefined);assert.equal(working.receipt.buttonChanged,true);
  assert.throws(()=>validateExplicitPresentation(request+"本地按钮。",{content:"Result",blocks:[dead]}),/requested_surface_control_missing/);
  assert.doesNotThrow(()=>validateExplicitPresentation(request+"本地按钮。",{content:"Result",blocks:[working]}));
});
