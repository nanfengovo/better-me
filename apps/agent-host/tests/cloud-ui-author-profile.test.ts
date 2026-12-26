import assert from "node:assert/strict";
import test from "node:test";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { buildCompactUiCatalogPrompt, careerRuntimeBinding, type FreeChatTask } from "@better-me/agent-contracts";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { selectCloudUiAuthorProfile } from "../src/kernel/cloud-ui-author-profile.js";
import { canAuthorProgramUi } from "../src/kernel/program-reply.js";
import { shadowCohortForReceipt } from "../src/kernel/ui-capability-shadow.js";
const request="请设计一个能在回答中直接操作的交互式可视化，调整虚构库存数值并显示余额。初始5，范围0至10。不读取简历、不读取个人记忆、不联网、不调用工具。";
const runtime=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
const task=(content=request)=>({kind:"free_chat",runtimeBinding:runtime,conversation:{messages:[{id:"u",role:"user",content}]}} as FreeChatTask);
const draft={kind:"reply",content:"Adjust the quantity.",blocks:[{kind:"program",runtime:"quickjs-ui-v1",initialStateJson:"{}",source:"({state})=>({state,view:{root:'r',nodes:[{id:'r',kind:'text',text:'Example'}]},draw:[]})"}]};
test("explicit isolated program author profile is a much smaller advertisement of the existing draft, not a new runtime",()=>{
 const control=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true});
 const candidate=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile:"program-experiment"});
 const a=JSON.stringify(toJsonSchema(control.schema));const b=JSON.stringify(toJsonSchema(candidate.schema));
 assert.ok(b.length<a.length/5);assert.ok(candidate.instructions.length<control.instructions.length);
 for(const protocol of [control,candidate]){assert.ok(protocol.schema.safeParse(draft).success);assert.ok(protocol.schema.safeParse({kind:"reply",content:"A limitation"}).success);assert.equal(protocol.schema.safeParse({...draft,actions:[]}).success,false);assert.equal(protocol.schema.safeParse({...draft,blocks:[{...draft.blocks[0],receipt:{}}]}).success,false);}
 assert.doesNotMatch(b,/boundChart|textInsert|boundPath/);assert.match(candidate.instructions,/No DOM, network, files/);
 assert.throws(()=>careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:false,authorProfile:"program-experiment"}));
 console.log({controlSchema:a.length,candidateSchema:b.length,controlGuidance:control.instructions.length,candidateGuidance:candidate.instructions.length});
});
test("experiment stays opt-in, only authorized fresh direct explicit UI, never ordinary/private or local routes",()=>{
 assert.equal(canAuthorProgramUi(task()),true);
 assert.equal(selectCloudUiAuthorProfile(task(),true,undefined),undefined);
 assert.equal(selectCloudUiAuthorProfile(task(),true,"program-experiment"),"program-experiment");
 assert.equal(selectCloudUiAuthorProfile(task(),false,"program-experiment"),undefined);
 assert.equal(selectCloudUiAuthorProfile(task("解释一个概念。不联网、不调用工具。"),true,"program-experiment"),undefined);
 assert.equal(selectCloudUiAuthorProfile(task(request+"但读取我的简历。"),true,"program-experiment"),undefined);
 assert.equal(selectCloudUiAuthorProfile({...task(),runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"})},true,"program-experiment"),undefined);
 assert.equal(selectCloudUiAuthorProfile({...task(),conversation:{messages:[{id:"u",role:"user",content:request},{id:"a",role:"assistant",content:"x"},{id:"u2",role:"user",content:request}]}},true,"program-experiment"),undefined);
});
test("opt-in region admits short ordinary practice only with original read-free authority",()=>{
 const practice=task("帮我练英语");
 assert.equal(canAuthorProgramUi(practice),true);
 assert.equal(selectCloudUiAuthorProfile(practice,true,"program-region-experiment"),"program-region-experiment");
 assert.equal(selectCloudUiAuthorProfile(practice,true,undefined),undefined);
 for(const flag of ["program-experiment","program-body-experiment","program-tree-experiment","program-jsx-experiment"])
  assert.equal(selectCloudUiAuthorProfile(practice,true,flag),undefined);
 assert.equal(selectCloudUiAuthorProfile(task("你好"),true,"program-region-experiment"),undefined);
 assert.equal(selectCloudUiAuthorProfile(task("帮我练英语，先读取我的简历。"),true,"program-region-experiment"),undefined);
 assert.equal(selectCloudUiAuthorProfile({...practice,conversation:{...practice.conversation,context:{sharedMemory:"PRIVATE"}}},true,"program-region-experiment"),undefined);
 assert.equal(selectCloudUiAuthorProfile({...practice,conversation:{messages:[{id:"prior",role:"user",content:"你好"},...practice.conversation.messages]}},true,"program-region-experiment"),undefined);
});
test("author profile evidence does not merge with the full-contract control cohort",()=>{
 const control=shadowCohortForReceipt("program",undefined,"synthetic_benchmark");
 const candidate=shadowCohortForReceipt("program",undefined,"synthetic_benchmark","program-author-experiment-v1");
 assert.notEqual(control.runtime.authorProtocolVersion,candidate.runtime.authorProtocolVersion);
});

test("scene formula failures name the actual contract category without echoing authored identifiers or values",async()=>{
 const {validateReplyDocumentCandidate,ReplyDocumentValidationError}=await import("../src/kernel/reply-document-acceptance.js");
 const wire={kind:"reply",content:"Synthetic",blocks:[{kind:"composition",root:"s",inputs:[{id:"x",label:"X",min:0,max:10,defaultValue:2}],nodes:[{kind:"scene",id:"s",shapes:[{kind:"circle",id:"a",cx:"PRIVATE_UNKNOWN_COORD+1",cy:2,r:1}]}]}]};
 assert.throws(()=>validateReplyDocumentCandidate(wire),e=>{
  assert.ok(e instanceof ReplyDocumentValidationError);
  assert.match(e.feedback,/scene formulas.*declared root.*input/i);assert.doesNotMatch(e.feedback,/PRIVATE_UNKNOWN_COORD|composition tree/);return true;
 });
});

for(const authorProfile of ["program-experiment","program-body-experiment"] as const)test("actual isolated Host selects experimental author profile, seals the existing program and records its own cohort: "+authorProfile,async()=>{
 const {mkdtemp,rm}=await import("node:fs/promises");const {tmpdir}=await import("node:os");const {join}=await import("node:path");
 const {AgentTaskKernel}=await import("../src/kernel/service.js");const {FreeChatTaskSchema}=await import("@better-me/agent-contracts");const {UiCapabilityLedger}=await import("../src/tasks/ui-capability-ledger.js");
 const directory=await mkdtemp(join(tmpdir(),"bm-program-author-profile-"));const owner="synthetic-program-profile";
 const kernel=new AgentTaskKernel({directory,ownerId:owner,uiCapabilityExperiment:"synthetic_benchmark"});
 const access={session:"fixture",valid:async()=>true};const prev=process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE;
 const source=`({state,event})=>{const n=event.type==='input'?event.value:event.type==='reset'?5:state.n;return {state:{n},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['scene','control','metric']},{id:'scene',kind:'scene',label:'Inventory'},{id:'control',kind:'slider',label:'Quantity',min:0,max:10,step:1,value:n},{id:'metric',kind:'metric',label:'Balance',value:String(n)}]},draw:[{sceneId:'scene',viewBox:[0,0,20,10],commands:[{id:'p',kind:'circle',cx:2+n,cy:5,r:1,fill:'#369'}]}]}}`;
 const response={kind:"reply",content:"虚构数据，调节库存量。",blocks:[{kind:"program",title:"Inventory",runtime:"quickjs-ui-v1",...(authorProfile==="program-body-experiment"?{body:source.slice(source.indexOf("=>{")+3,-1)}:{source}),initialStateJson:'{"n":5}'}]};
 try{
  process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE=authorProfile;
  const created=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"Synthetic",idempotencyKey:"profile-fixture",consent:true,runtimeBinding:runtime,conversation:{messages:[{id:"u",role:"user",content:request}]}},access));let calls=0;
  await kernel.run(created.id,"start",{expectedRevision:created.revision,sourceFingerprint:created.sourceFingerprint,runtimeBinding:runtime,consent:true},{runtimeFingerprint:"fixture",supportsChatPlanning:true,directFreeChatFastPath:false,reasoner:async(_prompt,_signal,_phase,_images,_candidate,contract)=>{calls++;assert.deepEqual(contract,{mode:"cloud_presentation",program:true,authorProfile});assert.ok(careerTaskProtocol("free_chat",undefined,contract).schema.safeParse(response).success);return JSON.stringify(response);}},access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(created.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(created.id));}
  assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.reply?.blocks?.[0]?.kind,"program");assert.equal(done.reply?.documentFailure,undefined);assert.equal(calls,1);assert.equal(done.usage.toolCalls,0);
  const ledger=new UiCapabilityLedger(owner,join(directory,"ui-capability-v1"));try{assert.equal(ledger.shadow(owner,shadowCohortForReceipt("program",undefined,"synthetic_benchmark",authorProfile==="program-body-experiment"?"program-body-author-experiment-v1":"program-author-experiment-v1")).publishedTurns,1);assert.equal(ledger.shadow(owner,shadowCohortForReceipt("program",undefined,"synthetic_benchmark")).attempts,0);}finally{ledger.close();}
  const failure=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"Synthetic",idempotencyKey:"profile-failure",consent:true,runtimeBinding:runtime,conversation:{messages:[{id:"u",role:"user",content:request}]}},access));let rejectedCalls=0;
  await kernel.run(failure.id,"start",{expectedRevision:failure.revision,sourceFingerprint:failure.sourceFingerprint,runtimeBinding:runtime,consent:true},{runtimeFingerprint:"fixture",supportsChatPlanning:true,directFreeChatFastPath:false,reasoner:async()=>{rejectedCalls++;return JSON.stringify({...response,blocks:[{...response.blocks[0],...(authorProfile==="program-body-experiment"?{body:"return ()=>{throw Error('PRIVATE_BODY_SOURCE')};"}:{initialStateJson:"not JSON"})}]});}},access);
  let failed=FreeChatTaskSchema.parse(await kernel.readTask(failure.id));for(let i=0;i<300&&failed.status==="running";i++){await new Promise(r=>setTimeout(r,10));failed=FreeChatTaskSchema.parse(await kernel.readTask(failure.id));}
  assert.equal(rejectedCalls,1,"experimental first-pass sample must not spend a second model call");assert.equal(failed.reply?.meta?.completeness,"partial");assert.equal(failed.usage.toolCalls,0);
  assert.equal(failed.reply?.blocks?.length??0,0);
  if(authorProfile==="program-body-experiment"){
    const events=JSON.stringify(failed.events);
    assert.doesNotMatch(events,/PRIVATE_BODY_SOURCE/);
  }
 }finally{if(prev===undefined)delete process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE;else process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE=prev;await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("same resolved direct adapter sends a smaller actual author request without new tools or provider changes",async t=>{
 const {createCareerTaskRuntimeResolver}=await import("../src/tasks/runtime.js");
 const sent:Array<{messages:Array<{role:string;content:string}>;tools?:unknown;model?:string}>=[];
 t.mock.method(globalThis,"fetch",async (_url:unknown,init?:{body?:unknown})=>{
  sent.push(JSON.parse(String(init?.body)));
  return Response.json({id:"fixture",object:"chat.completion",model:"fixture",choices:[{index:0,message:{role:"assistant",content:JSON.stringify(draft)},finish_reason:"stop"}]});
 });
 const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as import("../src/native-tools/service.js").NativeAccountTools,routing:{} as import("../src/routing/service.js").AgentRouting,scan:async()=>{}});t.after(()=>resolve.close());
 const cfg={kind:"model" as const,modelSettings:{provider:"custom" as const,model:"fixture",baseUrl:"https://api.deepseek.com",apiKey:"synthetic-not-a-real-key"}};
 const selected=await resolve(cfg,{session:"fixture",valid:async()=>true},{id:"synthetic",runtimeBinding:careerRuntimeBinding(cfg)} as import("@better-me/agent-contracts").CareerTask,async()=>{});
 for(const authorProfile of [undefined,"program-experiment"]){
  const contract={mode:"cloud_presentation",program:true,...(authorProfile?{authorProfile}:{})};
  await selected.reasoner(request,new AbortController().signal,"free_chat",undefined,undefined,contract,undefined,undefined,undefined,false,[{role:"user",content:request}]);
 }
 assert.equal(sent.length,2);assert.equal(sent[0]!.model,sent[1]!.model);
 for(const call of sent){assert.equal(call.tools,undefined);assert.equal(call.messages.find(m=>m.role==="user")?.content,request);}
 const control=sent[0]!.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");const candidate=sent[1]!.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
 assert.ok(control.includes(buildCompactUiCatalogPrompt("auto")));assert.ok(!candidate.includes(buildCompactUiCatalogPrompt("auto")));assert.ok(candidate.length<control.length/3);assert.doesNotMatch(candidate,/boundChart|textInsert|boundPath/);assert.match(candidate,/QuickJS|quickjs-ui-v1/);
 console.log({actualAdapterSystemChars:{control:control.length,candidate:candidate.length},userPromptEqual:true});
});
