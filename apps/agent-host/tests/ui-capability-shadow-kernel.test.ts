import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {careerRuntimeBinding,FreeChatTaskSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {UiCapabilityLedger} from "../src/tasks/ui-capability-ledger.js";
import {shadowCohortForReceipt} from "../src/kernel/ui-capability-shadow.js";
const prompt="仅用虚构且完整的参数，在当前对话中设计可操作的交互图形。小圆沿水平轴移动，位置默认3、范围1至10。改变参数时真实图形联动。无需读取简历或调用外部工具。";
const block={kind:"composition",root:"layout",inputs:[{id:"v",label:"Value",min:1,max:10,defaultValue:3,step:1}],nodes:[
 {id:"layout",kind:"stack",children:["control","scene","metric"]},{id:"control",kind:"slider",input:"v"},
 {id:"scene",kind:"scene",shapes:[{id:"shape",kind:"circle",cx:"v*5",cy:30,r:3}]},{id:"metric",kind:"metric",label:"Value",formula:"v"}]};
const reply={kind:"reply",content:"虚构示例，可滑动控制圆点位置。",blocks:[block]};
test("actual isolated kernel records post-commit author outcomes without changing dispatches or crossing owners",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"ui-shadow-real-kernel-"));
 const ownerId="synthetic-shadow-owner";
 const kernel=new AgentTaskKernel({directory,ownerId,uiCapabilityExperiment:"synthetic_benchmark"});
 const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"not-an-actual-receipt",baseUrl:"https://example.invalid/v1"}});
 const access={session:"synthetic",valid:async()=>true};
 async function run(id:string,output:unknown){
  const task=await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",idempotencyKey:"shadow-"+id,objective:"Synthetic GUI",runtimeBinding:binding,consent:true,conversation:{messages:[{id:"u",role:"user",content:prompt}]}},access);
  let calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"synth-runtime",supportsChatPlanning:false,reasoner:async()=>{calls++;return JSON.stringify(output);}},access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  for(let i=0;i<400&&done.status==="running";i++){await new Promise(r=>setTimeout(r,5));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  // Wait for owning executor's optional post-commit observer, not a second model dispatch.
  await new Promise(r=>setTimeout(r,20));
  assert.equal(done.usage.modelCalls,calls);assert.equal(done.usage.toolCalls,0);
  return {done,calls};
 }
 try{
  const result=await run("accepted",reply);
  assert.equal(result.done.status,"awaiting_answer",result.done.error);
  assert.equal(result.calls,1);
  const rejected=await run("partial",{...reply,blocks:[{...block,root:"missing-root"}]});
  assert.equal(rejected.done.status,"awaiting_answer",rejected.done.error);
  assert.equal(rejected.done.reply?.documentFailure?.kind,"partial");
  assert.ok(rejected.calls>=2);
  const ledger=new UiCapabilityLedger(ownerId,join(directory,"ui-capability-v1"));
  try{
   const filter=shadowCohortForReceipt("declarative",undefined,"synthetic_benchmark");
   const score=ledger.shadow(ownerId,filter);
   assert.equal(score.publishedTurns,1);assert.equal(score.partialTurns,1);
   assert.equal(score.attempts,1+rejected.calls);
   assert.equal(score.firstContract.evaluated,0,"unknown actual runtime/requirements cannot form success rate");
   assert.equal(ledger.shadow(ownerId,{...filter,experiment:"real_authorized"}).attempts,0);
   assert.throws(()=>ledger.shadow("other-owner",filter),/owner_mismatch/);
  }finally{ledger.close();}
 }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});
