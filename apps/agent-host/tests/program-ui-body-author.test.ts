import assert from "node:assert/strict";
import test from "node:test";
import * as contracts from "@better-me/agent-contracts";
import * as profile from "../src/kernel/cloud-ui-author-profile.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { verifyProgramUiDraft,runProgramUiEvent } from "../src/capabilities/program-ui.js";
import { canAuthorProgramUi, sealProgramReplyBlocks } from "../src/kernel/program-reply.js";
import { validateReplyDocumentCandidate } from "../src/kernel/reply-document-acceptance.js";
import { shadowCohortForReceipt } from "../src/kernel/ui-capability-shadow.js";

const runtime=contracts.careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
const task={id:"body-author-qa",turn:1,kind:"free_chat",runtimeBinding:runtime,conversation:{messages:[{id:"u",role:"user",content:"请设计一个能在回答中直接操作的交互式可视化，调整虚构库存数值并显示余额。初始5，范围0至10。不读取简历、不读取个人记忆、不联网、不调用工具。"}]}} as contracts.FreeChatTask;
const env=contracts.ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:0,viewport:{width:480,height:360,pixelRatio:1},theme:"light"});
const authored=(body:string,initialStateJson="{}")=>({kind:"program",runtime:"quickjs-ui-v1",body,initialStateJson});
const reply=(block:unknown)=>({kind:"reply",content:"Synthetic example.",blocks:[block]});
const basic="return {state,view:{root:'x',nodes:[{id:'x',kind:'text',text:'OK'}]},draw:[]};";
const signal=new AbortController().signal;
const compile=(value:unknown)=>contracts.compileProgramUiBodyDraft(value);
async function seal(block:unknown){
 const wire=profile.lowerProgramBodyReply(reply(block));
 return sealProgramReplyBlocks(wire,task,signal);
}

test("body author profile is separately negotiated, scoped, versioned and strict",()=>{
 const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile:"program-body-experiment"});
 assert.equal(profile.selectCloudUiAuthorProfile(task,true,"program-body-experiment"),"program-body-experiment");
 assert.equal(profile.selectCloudUiAuthorProfile(task,false,"program-body-experiment"),undefined);
 assert.equal(profile.selectCloudUiAuthorProfile({...task,conversation:{messages:[...task.conversation.messages,...task.conversation.messages]}},true,"program-body-experiment"),undefined);
 assert.match(protocol.instructions,/function body/i);
 assert.doesNotMatch(protocol.instructions,/source is one synchronous/);
 assert.ok(protocol.schema.safeParse(reply(authored(basic))).success);
 for(const invalid of [{...authored(basic),source:"()=>({})"},{...authored(basic),receipt:{}},{...authored(basic),body:" "},{...authored(basic),body:"中".repeat(5000)}])
  assert.equal(protocol.schema.safeParse(reply(invalid)).success,false);
 assert.equal(compile({...authored(basic),source:"()=>({})"}),undefined);
 assert.equal(compile({...authored(basic),body:"中".repeat(5000)}),undefined);
 assert.equal(compile({...authored(basic),body:" ".repeat(contracts.PROGRAM_UI_LIMITS.sourceBytes-1)+"x"}),undefined);
 const legacy=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile:"program-experiment"});
 assert.equal(legacy.schema.safeParse(reply(authored(basic))).success,false);
 const version=profile.authorProtocolVersion("program-body-experiment");
 assert.notEqual(shadowCohortForReceipt("program",undefined,"synthetic_benchmark",version).runtime.authorProtocolVersion,profile.authorProtocolVersion("program-experiment"));
});

test("explicit local delivery remains admitted across ordinary delivery verbs, not a domain-specific phrase",()=>{
 for(const content of [
  "请在回答中直接提供能操作的交互式可视化，用按钮和滑块调整谢尔宾斯基三角形递归层数（0–3层），图形与数量实时联动。数据为虚构教学示例，不读取简历、不读取个人记忆、不联网、不调用工具。",
  "Provide an interactive visualization in this answer. Adjust the fictional queue from 0 to 10. Do not read files or invoke tools.",
  "请在这次回答中创建可操作的图形，可以改变虚构数值。不联网、不调用工具。"
 ]){
  const candidate={...task,conversation:{messages:[{id:"u",role:"user" as const,content}]}};
  assert.equal(canAuthorProgramUi(candidate),true,content);
  assert.equal(profile.selectCloudUiAuthorProfile(candidate,true,"program-body-experiment"),"program-body-experiment",content);
 }
 for(const content of [
  "请在回答中提供可操作的交互式可视化，但读取我的简历后再生成。",
  "Provide an interactive visualization in this answer, but access my files. Do not invoke tools.",
  "请只用文字解释交互式界面如何设计。不联网、不调用工具。",
  "Please provide text only, no UI. Do not invoke tools."
 ]){
  const candidate={...task,conversation:{messages:[{id:"u",role:"user" as const,content}]}};
  assert.equal(canAuthorProgramUi(candidate),false,content);
  assert.equal(profile.selectCloudUiAuthorProfile(candidate,canAuthorProgramUi(candidate),"program-body-experiment"),undefined,content);
 }
});

test("closed author frame lowers identically for preview and final; old profile cannot parse it",()=>{
 const block=authored(basic),wire=JSON.stringify(reply(block));
 const expected=compile(block);assert.ok(expected);
 const observed:unknown[]=[];
 const scanner=new contracts.ProgressiveReplyScanner(task.id,(_index,draft)=>observed.push(draft),"body-v1");
 const updates=[...scanner.push(wire.slice(0,-2)),...scanner.push(wire.slice(-2))];
 assert.deepEqual(observed,[expected]);assert.equal(updates.at(-1)?.programCandidateDigest,contracts.programUiModelCandidateDigest(task.id,expected));
 const old=new contracts.ProgressiveReplyScanner(task.id,()=>assert.fail("unadmitted body observer"));
 assert.equal(old.push(wire).at(-1)?.status,"degraded");
 assert.deepEqual((profile.lowerProgramBodyReply(reply(block)) as {blocks:unknown[]}).blocks,[expected]);
});

test("returned function gets an actionable fixed diagnostic; never executed; malformed or forged data still fails",async()=>{
 for(const body of ["return ()=>{while(true){}};", "return function(){throw Error('private-fixture');};"]){
  const compiled=compile(authored(body))!;
  await assert.rejects(verifyProgramUiDraft({...compiled,initialState:{},resources:[],capabilities:[],initialStateJson:undefined}, {artifactId:"fixture",revision:1}),/program_ui_invalid_draft/); // canonical verifier rejects author-only fields
  const wire=await seal(authored(body));
  assert.throws(()=>validateReplyDocumentCandidate(wire),e=>{assert.match(String((e as {feedback:string}).feedback),/return.*plain.*object.*not.*function/i);assert.doesNotMatch(String((e as {feedback:string}).feedback),/private-fixture/);return true;});
 }
 for(const body of ["return undefined;","return {state:{x:()=>1},view:{root:'x',nodes:[]},draw:[]};","return fetch('https://example.invalid');","return '!program_ui_returned_function';","return {state,view:{root:'x',nodes:[]},draw:[]};","return {}; } ); (()=>({state:{},view:{root:'x',nodes:[{id:'x',kind:'text',text:'escape'}]},draw:[]}))"]){
  const wire=await seal(authored(body));assert.throws(()=>validateReplyDocumentCandidate(wire));
 }
 for(const block of [{...authored(basic),body:undefined,source:"()=>({})"},{...authored(basic),artifact:{}},{kind:"composition",root:"x",nodes:[]}]){
  assert.throws(()=>validateReplyDocumentCandidate(profile.lowerProgramBodyReply(reply(block))));
 }
});

test("three unrelated body-authored programs verify and respond to events identically to canonical function sources",async()=>{
 const fixtures=[
 {name:"inventory",state:'{"n":3}',body:"const n=event.type==='input'?event.value:state.n;return {state:{n},view:{root:'r',nodes:[{id:'r',kind:'stack',direction:'column',children:['s','m']},{id:'s',kind:'slider',label:'Quantity',min:0,max:10,step:1,value:n},{id:'m',kind:'metric',label:'Cost',value:String(n*7)}]},draw:[]};",event:{type:"input",target:"s",value:8},expected:{n:8},proof:"sliderChanged"},
 {name:"network queue",state:'{"n":0}',body:"const n=event.type==='press'?state.n+1:state.n;return {state:{n},view:{root:'r',nodes:[{id:'r',kind:'stack',direction:'column',children:['b','m']},{id:'b',kind:'button',label:'Enqueue'},{id:'m',kind:'metric',label:'Queued',value:String(n)}]},draw:[]};",event:{type:"press",target:"b"},expected:{n:1},proof:"buttonChanged"},
 {name:"orbital phase clock",state:'{"ms":0}',body:"const ms=event.type==='seek'?event.positionMs:state.ms;return {state:{ms},view:{root:'r',nodes:[{id:'r',kind:'stack',direction:'column',children:['t','d']},{id:'t',kind:'timeline',label:'Phase',durationMs:1000,positionMs:ms},{id:'d',kind:'scene',label:'Clock'}]},draw:[{sceneId:'d',viewBox:[0,0,100,100],commands:[{id:'dot',kind:'circle',cx:10+ms/20,cy:50,r:3,fill:'#abc'}]}]};",event:{type:"seek",target:"t",positionMs:500,origin:"manual"},expected:{ms:500},proof:"timelineChecked"}
 ] as const;
 for(const f of fixtures){
  const block=authored(f.body,f.state),compiled=compile(block)!;
  assert.ok(compiled,f.name);
  const wire=await seal(block) as {blocks:contracts.ProgramUiBlock[]};validateReplyDocumentCandidate(wire);
  const checked=wire.blocks[0]!;
  assert.equal(checked.receipt[f.proof],true,f.name);
  const legacy=await verifyProgramUiDraft({kind:"program",runtime:"quickjs-ui-v1",source:"({state,event})=>{"+f.body+"}",initialState:JSON.parse(f.state),resources:[],capabilities:[]},{artifactId:"legacy",revision:1});
  assert.deepEqual(checked.snapshot.output,legacy.snapshot.output,f.name);
  const next=await runProgramUiEvent(checked.artifact,checked.snapshot,f.event,env,{expectedSequence:0});
  const old=await runProgramUiEvent(legacy.artifact,legacy.snapshot,f.event,env,{expectedSequence:0});
  assert.deepEqual(next.output,old.output,f.name);assert.deepEqual(next.output.state,f.expected,f.name);
 }
});
