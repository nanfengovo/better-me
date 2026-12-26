import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {careerRuntimeBinding,FreeChatTaskSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";

// QA-only strict negotiated author cohort: a route mismatch must not spend a
// provider request or run a business planner, even when a normal host could.
test("required author cohort fails closed before paid dispatch, independent of prompt domain",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-required-author-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"author-admission-fixture"});
 const access={session:"fixture-session",valid:async()=>true};
 const old={profile:process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE,required:process.env.BETTERME_CLOUD_UI_AUTHOR_REQUIRE_PROFILE,direct:process.env.BETTERME_DIRECT_FREE_CHAT};
 process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE="program-region-experiment";
 process.env.BETTERME_CLOUD_UI_AUTHOR_REQUIRE_PROFILE="1";delete process.env.BETTERME_DIRECT_FREE_CHAT;
 const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 try{
  const cases=["在回答中设计可操作的阅读练习。需要读取我的本地文件。","写一段普通说明。","设计在回答中可直接操作的交互页面，不读取简历、不联网、不调用工具，但是查询实际网络状态。"];
  for(let i=0;i<cases.length;i++){
   const initial=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fixture",idempotencyKey:"cohort-"+i,consent:true,runtimeBinding:binding,conversation:{messages:[{id:"u",role:"user",content:cases[i]!}]}},access));
   let calls=0;
   await kernel.run(initial.id,"start",{expectedRevision:initial.revision,sourceFingerprint:initial.sourceFingerprint,runtimeBinding:initial.runtimeBinding,consent:true},{runtimeFingerprint:"fixture",supportsChatPlanning:true,directFreeChatFastPath:false,reasoner:async()=>{calls++;return JSON.stringify({kind:"reply",content:"fixture"});}},access);
   let done=FreeChatTaskSchema.parse(await kernel.readTask(initial.id));for(let j=0;j<200&&done.status==="running";j++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(initial.id));}
   assert.equal(done.status,"failed");assert.equal(done.error,"ui_author_cohort_not_admitted");assert.equal(calls,0);assert.equal(done.usage.modelCalls,0);assert.equal(done.usage.toolCalls,0);
  }
  const eligible=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fixture",idempotencyKey:"cohort-approved",consent:true,runtimeBinding:binding,conversation:{messages:[{id:"u",role:"user",content:"在回答中设计可直接操作的交互可视化，按钮切换虚构状态。不要读取简历，不读取个人记忆，不联网，不调用工具。"}]}},access));
  let calls=0;
  const region={kind:"programRegionRoot",key:"primary",runtime:"quickjs-ui-v1",initialStateJson:'{"n":0}',reducer:'return {n:event.type==="press"?state.n+1:state.n};',view:'return <stack direction="column"><metric key="n" label="Count" value={String(state.n)}/><button key="next" label="Next"/></stack>;'};
  await kernel.run(eligible.id,"start",{expectedRevision:eligible.revision,sourceFingerprint:eligible.sourceFingerprint,runtimeBinding:eligible.runtimeBinding,consent:true},{runtimeFingerprint:"fixture",supportsChatPlanning:true,directFreeChatFastPath:false,reasoner:async(_p,_s,_ph,_i,_c,contract)=>{calls++;assert.equal(contract?.authorProfile,"program-region-experiment");return JSON.stringify({kind:"reply",blocks:[region],content:"Synthetic count."});}},access);
  let accepted=FreeChatTaskSchema.parse(await kernel.readTask(eligible.id));for(let j=0;j<200&&accepted.status==="running";j++){await new Promise(r=>setTimeout(r,10));accepted=FreeChatTaskSchema.parse(await kernel.readTask(eligible.id));}
  assert.equal(accepted.status,"awaiting_answer",accepted.error);assert.equal(calls,1);assert.equal(accepted.usage.modelCalls,1);assert.equal(accepted.usage.toolCalls,0);assert.equal(accepted.reply?.blocks?.[0]?.kind,"program");assert.notEqual(accepted.reply?.meta?.completeness,"partial");
 }finally{
  for(const [key,value] of [["BETTERME_CLOUD_UI_AUTHOR_PROFILE",old.profile],["BETTERME_CLOUD_UI_AUTHOR_REQUIRE_PROFILE",old.required],["BETTERME_DIRECT_FREE_CHAT",old.direct]] as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  await kernel.close();await rm(directory,{recursive:true,force:true});
 }
});
