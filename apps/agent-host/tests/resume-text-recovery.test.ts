import assert from "node:assert/strict";
import test from "node:test";
import fs, { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CareerTaskSchema, careerRuntimeBinding } from "@better-me/agent-contracts";
import { setTimeout as delay } from "node:timers/promises";
import { CareerTaskService, CareerTaskError } from "../src/tasks/service.js";
import { RejectedTaskModelOutput } from "../src/kernel/model-protocol.js";

for(const mode of ["returned","fenced"] as const)test(`text ${mode} late response remains private after pause, without adopting or replaying`,{timeout:30_000},async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-text-late-")),service=new CareerTaskService({ownerId:"synthetic",directory});
  const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"ollama",model:"fixture",baseUrl:"http://127.0.0.1:1/v1"}}),access={session:"synthetic",valid:async()=>true};
  const entered=Promise.withResolvers<void>(),done=Promise.withResolvers<void>(),archiving=Promise.withResolvers<void>(),flush=Promise.withResolvers<void>(),durable=Promise.withResolvers<void>(),output="  完整迟到文本😀\r\n"+"合成完整输出，不得裁剪或采用。".repeat(300)+"\r\nTAIL  ";let calls=0;
  try{
    let task=await service.create({workflow:"text_v1",workspaceKey:"synthetic",idempotencyKey:`synthetic-late-${mode}`,objective:"合成暂停边界",consent:true,runtimeBinding:binding,budget:{maxModelCalls:2,maxToolCalls:1,maxActiveMs:300000},job:{title:"合成岗位",company:"",description:"缓存测试。"},resume:{id:"r",name:"合成",sourceFingerprint:"s1",fields:[{id:"f",targetRef:{kind:"profile_headline",locale:"zh"},originalText:"维护缓存测试。"}]}},access);
    task=CareerTaskSchema.parse(await service.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"fixture",reasoner:async()=>{calls++;entered.resolve();await done.promise;if(mode==="fenced")throw new RejectedTaskModelOutput({text:output,finishReason:"stop"},new CareerTaskError("stale_task_turn"));return {text:output,finishReason:"stop"};}},access));
    await entered.promise;task=CareerTaskSchema.parse(await service.stop(task.id,task.revision));
    const pausedRevision=task.revision;
    const journal=path.join(directory,`${task.id}.json`),rename=fs.rename;
    t.mock.method(fs,"rename",async(...args:Parameters<typeof fs.rename>)=>{
      if(String(args[1])!==journal)return rename(...args);
      const pending=JSON.parse(await readFile(args[0],"utf8"));
      if(!pending.recent.some((row:{output?:string;late?:boolean})=>row.output===output&&row.late===true))return rename(...args);
      archiving.resolve();await flush.promise;await rename(...args);durable.resolve();
    });
    done.resolve();await archiving.promise;
    const containsWire=(stored:{recent:{output?:string;late?:boolean}[]})=>stored.recent.some(row=>row.output===output&&row.late===true);
    // Hold the real atomic rename: a slow durable write is not lost output.
    // Wait for that exact commit, not 200 scheduler-dependent ten-ms polls.
    assert.equal(containsWire(JSON.parse(await readFile(journal,"utf8"))),false);
    flush.resolve();await durable.promise;
    assert.equal(containsWire(JSON.parse(await readFile(journal,"utf8"))),true,"complete already-returned wire must remain in the original owner's private journal");
    for(let i=0;i<3;i++)task=await service.get(task.id);
    assert.equal(task.status,"paused");assert.equal(task.writingPlan,undefined);assert.equal(task.draft,undefined);assert.equal(task.usage.modelCalls,1);assert.equal(calls,1);assert.ok(!JSON.stringify(task).includes("TAIL"));
    assert.equal(task.revision,pausedRevision);
    await service.run(task.id,"resume",{expectedRevision:pausedRevision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"fixture",reasoner:async()=>'{"kind":"field_plan","selections":[],"questions":[]}'},access);
    for(let i=0;i<300;i++){task=await service.get(task.id);if(task.status!=="running")break;await delay(5);}
    assert.equal(task.status,"awaiting_answer",task.error);assert.ok(task.writingPlan);assert.equal(task.usage.modelCalls,2);
  }finally{done.resolve();flush.resolve();await service.close();await fs.rm(directory,{recursive:true,force:true});}
});

test("an exhausted model context leaves an auditable manual plan and an exact confirmed field draft", async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-text-truncated-")),service=new CareerTaskService({ownerId:"synthetic",directory});
  t.after(async()=>{await service.close();await fs.rm(directory,{recursive:true,force:true});});
  const runtimeBinding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"ollama",model:"fixture",baseUrl:"http://127.0.0.1:1/v1"}});
  const access={session:"synthetic",valid:async()=>true},original="维护缓存测试。",supplement="我在本地复测缓存失效流程。";
  let task=await service.create({workflow:"text_v1",workspaceKey:"synthetic",idempotencyKey:"synthetic-truncated",objective:"仅补缓存测试",consent:true,runtimeBinding,budget:{maxModelCalls:2,maxToolCalls:1,maxActiveMs:60000},job:{title:"测试",company:"",description:"缓存测试。"},resume:{id:"r",name:"合成",sourceFingerprint:"s1",fields:[
    {id:"f",targetRef:{kind:"profile_headline",locale:"zh"},originalText:original},{id:"g",targetRef:{kind:"claim_text",experienceId:"e",claimId:"g",locale:"zh"},originalText:"整理旧记录。"},
  ]}},access);
  let calls=0;
  const partial='{"kind":"partial';
  const runtime={runtimeFingerprint:"truncated-fixture",reasoner:async()=>{calls++;return {text:partial,finishReason:"length"};}};
  const command=()=>({expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding,consent:true as const});
  async function settled(){for(let i=0;i<400;i++){task=await service.get(task.id);if(task.status!=="running")return;await delay(5);}throw Error("Text task did not settle");}
  await service.run(task.id,"start",command(),runtime,access);await settled();
  assert.equal(task.status,"awaiting_answer");assert.deepEqual(task.writingPlan!.selections.map(item=>[item.fieldId,item.include]),[["f",false],["g",false]]);
  const confirmation={planHash:task.writingPlan!.hash,selectedFieldIds:["f"],confirmed:true,answers:task.writingPlan!.questions.map(question=>({questionId:question.id,text:question.fieldId==="f"?supplement:"保留原文"}))};
  await service.run(task.id,"answer",{...command(),answer:JSON.stringify(confirmation)},runtime,access);await settled();
  assert.equal(task.status,"awaiting_review");assert.equal(task.draft!.patches.length,1);
  assert.equal(task.draft!.patches[0]!.proposedText,original+"\n"+supplement);assert.equal(task.draft!.patches[0]!.fieldId,"f");
  assert.equal(calls,2);assert.equal(task.usage.modelCalls,2);assert.equal(task.receipt,undefined);
  const stored=JSON.parse(await readFile(path.join(directory,task.id+".json"),"utf8"));
  assert.equal(stored.recent.filter((row:{finishReason?:string;output?:string})=>row.finishReason==="length"&&row.output===partial).length,2);
  assert.equal(stored.recent.filter((row:{kind?:string})=>row.kind==="writing_fallback").length,2);
});
