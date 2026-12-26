import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {careerRuntimeBinding,FreeChatTaskSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";

test("natural Region is optional and cannot spend an automatic repair call",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-natural-region-recovery-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"natural-region-fixture"});
 const access={session:"fixture",valid:async()=>true};
 const flags=["BETTERME_CLOUD_UI_AUTHOR_PROFILE","BETTERME_CLOUD_UI_AUTHOR_REQUIRE_PROFILE","BETTERME_DIRECT_FREE_CHAT"] as const;
 const previous=flags.map(key=>process.env[key]);
 process.env.BETTERME_CLOUD_UI_AUTHOR_PROFILE="program-region-experiment";
 process.env.BETTERME_CLOUD_UI_AUTHOR_REQUIRE_PROFILE="1";
 delete process.env.BETTERME_DIRECT_FREE_CHAT;
 const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 const prose="We can begin by practising a short technical handoff in your own words.";
 try{
  for(const [index,output,expected] of [
   [0,JSON.stringify({kind:"reply",content:prose}),"complete"],
   [1,JSON.stringify({kind:"reply",content:prose,blocks:[{kind:"programRegionRoot",key:"r",runtime:"quickjs-ui-v1",initialStateJson:'{}',reducer:"return state;",view:"return <unsupported/>;"}]}),"partial"],
   [2,"invalid JSON","partial"],
  ] as const){
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fixture",idempotencyKey:"natural-"+index,consent:true,runtimeBinding:binding,conversation:{messages:[{id:"u",role:"user",content:"帮我练习职场英语。"}]}},access));
   let calls=0;
   await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{runtimeFingerprint:"fixture",supportsChatPlanning:true,directFreeChatFastPath:false,reasoner:async(_p,_s,_ph,_i,_c,contract)=>{calls++;assert.equal(contract?.authorProfile,"program-region-experiment");return output;}},access);
   let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let j=0;j<200&&done.status==="running";j++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
   assert.equal(done.status,"awaiting_answer",done.error);
   assert.equal(calls,1);
   assert.equal(done.usage.modelCalls,1);
   assert.equal(done.usage.toolCalls,0);
   assert.equal(done.reply?.blocks?.length??0,0);
   if(expected==="partial")assert.equal(done.reply?.meta?.completeness,"partial");
   else assert.notEqual(done.reply?.meta?.completeness,"partial");
   if(index<2)assert.equal(done.reply?.content,prose);
  }
 }finally{
  flags.forEach((key,i)=>{if(previous[i]===undefined)delete process.env[key];else process.env[key]=previous[i];});
  await kernel.close();await rm(directory,{recursive:true,force:true});
 }
});
