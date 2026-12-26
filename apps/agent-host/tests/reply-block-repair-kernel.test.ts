import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {careerRuntimeBinding,FreeChatTaskSchema,type FreeChatTask,type CareerTask} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {createCareerTaskRuntimeResolver} from "../src/tasks/runtime.js";
import type {NativeAccountTools} from "../src/native-tools/service.js";
import type {AgentRouting} from "../src/routing/service.js";
import {toJsonSchema} from "@langchain/core/utils/json_schema";
import {UiCapabilityLedger} from "../src/tasks/ui-capability-ledger.js";
import {shadowCohortForReceipt} from "../src/kernel/ui-capability-shadow.js";
import {CareerTaskError} from "../src/tasks/evidence.js";
import {careerTaskProtocol} from "../src/kernel/model-protocol.js";

const original="请制作可交互的小工具，调节数字x从1到10，初值3，显示x乘2。仅使用给定虚构数据，不联网，不读取任何文件。";
const bad={kind:"composition",root:"root",nodes:[{kind:"stack",id:"root",children:["button"]},{kind:"localButton",id:"button",label:"PRIVATE_SENTINEL",updates:[]}]};
const chart={kind:"chart",chartType:"bar",series:[{name:"PRIVATE_SENTINEL",data:[{label:"A",value:3}]}]};
const repaired={kind:"composition",root:"root",inputs:[{id:"x",label:"x",min:1,max:10,defaultValue:3}],nodes:[{kind:"stack",id:"root",children:["slider","metric"]},{kind:"slider",id:"slider",input:"x"},{kind:"metric",id:"metric",label:"Double",formula:"x*2"}]};

test("real isolated cloud direct kernel replaces exactly rejected display slots, no tools or third call",async t=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-repair-kernel-"));const kernel=new AgentTaskKernel({directory,ownerId:"fixture-owner",uiCapabilityExperiment:"synthetic_benchmark"});
 const access={session:"fixture-session",valid:async()=>true};
 const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 const prior=process.env.BETTERME_DIRECT_FREE_CHAT;delete process.env.BETTERME_DIRECT_FREE_CHAT;
 const nativeNow=performance.now.bind(performance);let elapsedOffset=0;
 t.mock.method(performance,"now",()=>nativeNow()+elapsedOffset);
 async function run(name:string,blocks:unknown[],maxModelCalls=3,badPatch=false,context?:FreeChatTask["conversation"]["context"],firstMs=0,request=original,maxActiveMs=120000,runtime=binding,failure?:CareerTaskError,repairFailure?:CareerTaskError,mutatePatch?:(patch:{replacements:{index:number;block:unknown}[]})=>unknown, revokeRepair=false){
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fixture",idempotencyKey:"fixture-"+name,consent:true,runtimeBinding:runtime,budget:{maxModelCalls,maxToolCalls:1,maxActiveMs},conversation:{messages:[{id:"u",role:"user",content:request}],...(context?{context}:{})}},access));
  const calls:string[]=[];
  let live=true;
  const runAccess={...access,valid:async()=>live};
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{runtimeFingerprint:"fixture",supportsChatPlanning:true,directFreeChatFastPath:false,...(runtime.id.startsWith("native:opencode")?{sourceFreeNativeReply:{kind:"opencode-json-oneshot-v1" as const,bindingId:runtime.id}}:{}),reasoner:async(p,_s,_ph,_im,_cand,contract)=>{
   calls.push(String(contract?.mode));
   if(contract?.mode==="reply_block_repair"){
    if(repairFailure)throw repairFailure;
    const parsed=JSON.parse(p) as {originalRequest:string;repair:{rejected:{index:number}[]}};
    assert.equal(parsed.originalRequest,original);assert.doesNotMatch(p,/PRIVATE_SENTINEL|repairId/);
    const patch={replacements:parsed.repair.rejected.map(slot=>({index:slot.index,block:badPatch?bad:repaired}))};
    const protocol=careerTaskProtocol("free_chat",undefined,contract);assert.equal(protocol.name,"agent_reply_block_repair");
    if(!badPatch)assert.ok(protocol.schema.safeParse(patch).success);
    assert.equal(protocol.schema.safeParse({...patch,actions:[]}).success,false);
    assert.equal(protocol.schema.safeParse({...patch,repairId:"1".repeat(64)}).success,false);
    if(revokeRepair)live=false;
    return JSON.stringify(mutatePatch?mutatePatch(patch):patch);
   }
   if(calls.length===1)elapsedOffset+=firstMs;
   if(failure)throw failure;
   if(request!==original)return calls.length===1?'{"kind":"reply","content":12}':JSON.stringify({kind:"reply",content:"四。"});
   return JSON.stringify({kind:"reply",content:"PRIVATE_SENTINEL original draft",blocks});
  }},runAccess);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<400&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  await new Promise(r=>setTimeout(r,20));
  assert.equal(done.usage.modelCalls,calls.length);assert.equal(done.usage.toolCalls,0);
  const stored=JSON.parse(await readFile(join(directory,task.id+".json"),"utf8")) as {recent:Array<Record<string,unknown>>};
  return {done,calls,recent:stored.recent};
 }
 try{
  const mixed=await run("mixed",[chart,bad]);assert.deepEqual(mixed.calls,["cloud_presentation","reply_block_repair"]);assert.equal(mixed.done.usage.toolCalls,0);assert.equal(mixed.done.reply?.blocks?.length,2);assert.deepEqual(mixed.done.reply?.blocks?.[0],chart);assert.equal(mixed.done.reply?.documentFailure,undefined);
  const modelEvents=mixed.done.events.filter(e=>e.kind==="model");assert.equal(modelEvents.length,2);
  assert.deepEqual(modelEvents.map(model=>mixed.done.events.find(e=>e.kind==="decision"&&e.trace?.parentSequence===model.sequence&&e.trace.validationOutcome)?.trace?.validationOutcome),["rejected","accepted"]);
  assert.ok(modelEvents.every(model=>mixed.done.events.filter(e=>e.kind==="receipt"&&e.trace?.resultOf===model.sequence).length===1));
  const ledger=new UiCapabilityLedger("fixture-owner",join(directory,"ui-capability-v1"));
  try{const score=ledger.shadow("fixture-owner",shadowCohortForReceipt("declarative",undefined,"synthetic_benchmark"));assert.equal(score.attempts,2);assert.equal(score.publishedTurns,1);}finally{ledger.close();}
  const zero=await run("zero",[bad]);assert.deepEqual(zero.calls,["cloud_presentation","reply_block_repair"]);assert.equal(zero.done.reply?.blocks?.[0]?.kind,"composition");
  const invalid=await run("invalid",[bad],3,true);assert.deepEqual(invalid.calls,["cloud_presentation","reply_block_repair"]);assert.equal(invalid.done.reply?.blocks?.length??0,0);assert.doesNotMatch(invalid.done.reply?.content??"",/PRIVATE_SENTINEL/);
  const initialReject=invalid.recent.find(row=>row.repairStage==="initial");
  const patchReject=invalid.recent.find(row=>row.repairStage==="patch");
  assert.ok(initialReject);assert.match(JSON.stringify(initialReject),/nodes.*updates.*too_small/);
  assert.ok(patchReject);assert.equal(patchReject.code,"repair_validation_failed");assert.match(JSON.stringify(patchReject),/nodes.*updates.*too_small/);
  assert.doesNotMatch(JSON.stringify([initialReject,patchReject]),/PRIVATE_SENTINEL/);
  // Advancing only the monotonic author clock makes a deterministic long
  // provider call without waiting a minute or touching wall-clock leases.
  const slow=await run("slow",[chart,bad],3,false,undefined,65000);
  assert.deepEqual(slow.calls,["cloud_presentation"]);assert.equal(slow.done.reply?.blocks?.length,1);
  assert.deepEqual(slow.done.reply?.blocks?.[0],chart);assert.equal(slow.done.reply?.meta?.completeness,"partial");
  assert.ok(slow.done.events.some(e=>e.kind==="decision"&&e.detail.includes("interactive_retry_time_budget")));
  const rootBudget=await run("root-budget",[bad],3,false,undefined,6000,original,5000);
  assert.deepEqual(rootBudget.calls,["cloud_presentation"]);assert.equal(rootBudget.done.reply?.meta?.completeness,"partial");
  assert.ok(rootBudget.done.events.some(e=>e.kind==="decision"&&e.detail.includes("interactive_retry_time_budget")));
  const ordinary=await run("ordinary",[],3,false,undefined,238000,"请告诉我2+2是多少。仅使用给定虚构信息，不联网，不读取任何文件。");
  assert.deepEqual(ordinary.calls,["cloud_presentation","cloud_presentation"]);assert.equal(ordinary.done.reply?.content,"四。");
  const slowProgram=await run("slow-program",[{kind:"program",runtime:"quickjs-ui-v1",initialStateJson:"{}"}],3,false,undefined,238000);
  assert.deepEqual(slowProgram.calls,["cloud_presentation"]);assert.equal(slowProgram.done.reply?.meta?.completeness,"partial");assert.equal(slowProgram.done.reply?.blocks?.length??0,0);
  assert.ok(slowProgram.done.events.some(e=>e.kind==="decision"&&e.detail.includes("interactive_retry_time_budget")));
  // The short invalid program still has an opportunity to repair using
  // the existing structured author feedback; this is not a global ban.
  const shortProgram=await run("short-program",[{kind:"program",runtime:"quickjs-ui-v1",initialStateJson:"{}"}],3);
  assert.equal(shortProgram.calls.length,2);
  assert.ok(shortProgram.done.events.some(e=>e.kind==="decision"&&e.detail.includes("interactive_retry_attempt_limit")));
  for(const runtime of [
    careerRuntimeBinding({kind:"antigravity",model:"synthetic"}),
    careerRuntimeBinding({kind:"native",runtimeId:"opencode",model:"synthetic"})
  ]){
    const native=await run("slow-native-"+runtime.id,[{kind:"program",runtime:"quickjs-ui-v1",initialStateJson:"{}"}],3,false,undefined,238000,original,120000,runtime);
    assert.deepEqual(native.calls,["cloud_presentation"]);assert.equal(native.done.reply?.meta?.completeness,"partial");
    assert.ok(native.done.events.some(e=>e.kind==="decision"&&e.detail.includes("interactive_retry_time_budget")));
  }
  for(const [code,status] of [["model_provider_402",402],["model_provider_429",429],["model_provider_timeout",504]] as const){
    const transport=await run("transport-"+code,[bad],3,false,undefined,0,original,120000,binding,new CareerTaskError(code,status));
    assert.deepEqual(transport.calls,["cloud_presentation"]);assert.equal(transport.done.error,code);
  }
  const uncertainRepair=await run("repair-transport",[bad],3,false,undefined,0,original,120000,binding,undefined,new CareerTaskError("model_provider_timeout",504));
  assert.deepEqual(uncertainRepair.calls,["cloud_presentation","reply_block_repair"]);assert.equal(uncertainRepair.done.error,"model_provider_timeout");

  const forgedPatch=await run("forged-patch-id",[bad],3,false,undefined,0,original,120000,binding,undefined,undefined,p=>({...p,repairId:"a".repeat(64)}));
  assert.deepEqual(forgedPatch.calls,["cloud_presentation","reply_block_repair"]);assert.equal(forgedPatch.done.reply?.meta?.completeness,"partial");
  assert.equal(forgedPatch.recent.find(row=>row.repairStage==="patch")?.validationCode,"invalid_repair_patch_schema");
  const staleReply=await run("revoked-repair",[bad],3,false,undefined,0,original,120000,binding,undefined,undefined,undefined,true);
  assert.deepEqual(staleReply.calls,["cloud_presentation","reply_block_repair"]);
  assert.equal(staleReply.done.reply,undefined);assert.notEqual(staleReply.done.status,"awaiting_answer");
  const budget=await run("budget",[bad],1);assert.deepEqual(budget.calls,["cloud_presentation"]);assert.equal(budget.done.reply?.blocks?.length??0,0);assert.doesNotMatch(budget.done.reply?.content??"",/PRIVATE_SENTINEL/);
  const privateSource=await run("private",[bad],1,false,{currentJob:{title:"private fixture"}});assert.ok(!privateSource.calls.includes("reply_block_repair"));
 }finally{if(prior===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=prior;await kernel.close();await rm(directory,{recursive:true,force:true});}
});


test("actual direct cloud SDK adapter receives only the repair schema and approved prompt, without dispatching a real model",async t=>{
 const requests:Array<{messages:Array<{role:string;content:string}>;response_format?:unknown;tools?:unknown}>=[];
 t.mock.method(globalThis,"fetch",async (_url:unknown,init?:{body?:unknown})=>{
  requests.push(JSON.parse(String(init?.body)));
  return Response.json({id:"fixture",object:"chat.completion",model:"fixture",choices:[{index:0,message:{role:"assistant",content:JSON.stringify({replacements:[{index:0,block:repaired}]})},finish_reason:"stop"}]});
 });
 const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:async()=>{}});t.after(()=>resolve.close());
 const runtime={kind:"model" as const,modelSettings:{provider:"custom" as const,model:"fixture",baseUrl:"https://api.deepseek.com",apiKey:"never-a-real-key"}};
 const selected=await resolve(runtime,{session:"fixture",valid:async()=>true},{id:"synthetic",runtimeBinding:careerRuntimeBinding(runtime)} as CareerTask,async()=>{});
 const contract={mode:"reply_block_repair"};const prompt=JSON.stringify({originalRequest:original,repair:{rejected:[{index:0,kind:"composition",code:"invalid_reply_document_blocks",feedback:"updates must be nonempty"}]}});
 const modelOutput=await selected.reasoner(prompt,new AbortController().signal,"free_chat",undefined,undefined,contract);
 assert.ok(careerTaskProtocol("free_chat",undefined,contract).schema.safeParse(JSON.parse(typeof modelOutput==="string"?modelOutput:modelOutput.text)).success);
 assert.equal(requests.length,1);assert.equal(requests[0]!.response_format,undefined); // existing free-chat provider format; Host validates strict patch
 assert.equal(requests[0]!.tools,undefined);
 const system=requests[0]!.messages.find(m=>m.role==="system")!.content;const marker="Host output schema: ";
 const protocol=careerTaskProtocol("free_chat",undefined,contract);
 assert.deepEqual(JSON.parse(system.slice(system.indexOf(marker)+marker.length)),toJsonSchema(protocol.schema));
 assert.equal(requests[0]!.messages.find(m=>m.role==="user")!.content,prompt);
 assert.doesNotMatch(requests[0]!.messages.find(m=>m.role==="user")!.content,/repairId/);
 assert.doesNotMatch(system.slice(system.indexOf(marker)+marker.length),/"repairId"/);
 assert.doesNotMatch(system,/Return one raw JSON reply: kind=reply/);
 assert.match(system,/pointOnSegment.*circle.*line/i);
 assert.match(system,/optional.*relation.*not required/i);
 const author=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true}).instructions;
 assert.match(author,/Path, boundPath and text shapes cannot participate/);
 assert.match(author,/required geometry or behavior cannot fit composition, use a program only when the schema explicitly allows it/);

});
