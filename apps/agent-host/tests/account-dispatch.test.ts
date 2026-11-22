import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import os from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { careerRuntimeBinding, ProjectUnderstandingTaskSchema } from "@better-me/agent-contracts";
import { AccountModelBudget } from "../src/tasks/account-dispatch.js";
import { ModelUsageMeter } from "../src/tasks/usage-meter.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import { meteredCloudPrivacyAdapter, meteredCodingGenerator, meteredLocalOllamaClient, meteredToolBuilder, meteredTrainingAuthor, meteredTranslationEngine } from "../src/tasks/metered-adapters.js";
import { AgentTaskKernel } from "../src/kernel/service.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";
import type { UnderstandingRuntime } from "../src/understanding/http.js";

const ownerId="synthetic-owner", access={session:"fixture",valid:async()=>true};
const runtime={kind:"model",modelSettings:{provider:"custom",model:"fixture-model",baseUrl:"http://127.0.0.1:1/v1"}} as const satisfies UnderstandingRuntime;
const binding=careerRuntimeBinding(runtime), signal=new AbortController().signal, none=async()=>{};
const command=(revision:number,limit:number|null)=>({expectedRevision:revision,maxCallsPerDay:limit,consent:true as const});
const denied=/account_model_budget_exhausted/;

test("one durable account limit is atomic across owners' namespace facades, revisions and restart",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-dispatch-"));let now=new Date(2026,10,22,12);
  const first=new AccountModelBudget({ownerId,directory,now:()=>now}), second=new AccountModelBudget({ownerId,directory,now:()=>now});
  let reopened:AccountModelBudget|undefined;t.after(async()=>{await first.close();await second.close();await reopened?.close();await rm(directory,{recursive:true,force:true});});
  assert.equal((await first.snapshot()).maxCallsPerDay,null);
  await assert.rejects(first.setLimit(command(0,2),async()=>false),/account_budget_access_invalid/);
  assert.equal((await first.setLimit({...command(0,2),maxToolCallsPerDay:1},access.valid)).remainingCalls,2);
  await assert.rejects(second.setLimit(command(0,null),access.valid),/account_budget_revision_conflict/);
  const results=await Promise.allSettled([first.reserve(),second.reserve(),first.reserve()]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,2);
  assert.equal(results.filter(r=>r.status==="rejected"&&denied.test(String(r.reason))).length,1);
  assert.equal((await second.snapshot()).admittedCalls,2);
  const tools=await Promise.allSettled([first.reserveTool(),second.reserveTool()]);
  assert.equal(tools.filter(r=>r.status==="fulfilled").length,1);assert.equal(tools.filter(r=>r.status==="rejected"&&/account_tool_budget_exhausted/.test(String(r.reason))).length,1);
  await first.close();await second.close();
  reopened=new AccountModelBudget({ownerId,directory,now:()=>now});assert.equal((await reopened.snapshot()).remainingCalls,0);
  const lowered=await reopened.setLimit(command(1,1),access.valid);assert.equal(lowered.admittedCalls,2,"lowering the limit cannot erase admissions");assert.equal(lowered.maxToolCallsPerDay,1);assert.equal(lowered.admittedToolCalls,1);
  await assert.rejects(reopened.reserve(),denied);
  now=new Date(2026,10,23,1);assert.equal((await reopened.snapshot()).admittedCalls,0);assert.equal((await reopened.snapshot()).admittedToolCalls,0);assert.equal((await reopened.snapshot()).revision,2);
  const controller=new AbortController();controller.abort();await assert.rejects(reopened.reserve(controller.signal));assert.equal((await reopened.snapshot()).admittedCalls,0);
  await reopened.reserve();now=new Date(2026,10,22,12);assert.equal((await reopened.snapshot()).admittedCalls,2,"returning to a prior day does not create a fresh allowance");
  const other=new AccountModelBudget({ownerId:"other-owner",directory,now:()=>now});try{await assert.rejects(other.snapshot(),/account_budget_owner_mismatch/);}finally{await other.close();}
});

test("runtime, training, coding, capability, translation and privacy adapters share the same hard admission",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-adapters-"));const account=new AccountModelBudget({ownerId,directory});
  const meter=new ModelUsageMeter({accountBudget:account});let actual=0;
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none,usage:meter,reasoner:async()=>async()=>{actual++;return '{}';}});
  t.after(async()=>{resolve.close();await account.close();await rm(directory,{recursive:true,force:true});});
  await account.setLimit(command(0,1),access.valid);
  const agent=await resolve(runtime,access,{id:"fixture-career-task",runtimeBinding:binding},none);
  await agent.reasoner("authorized fixture",signal,"free_chat");
  const never=async()=>{actual++;throw new Error("unexpected provider send");};
  const coding=meteredCodingGenerator(meter,never), capability=meteredToolBuilder(meter,never);
  const training=meteredTrainingAuthor(meter,{pin:async()=>"pin",diagnose:never,design:never,program:never});
  const local=meteredLocalOllamaClient(meter,{binding:never,complete:never,embed:never},"local","embed");
  const cloud=meteredCloudPrivacyAdapter(meter,{binding:never,dispatch:never})!;
  const translation=meteredTranslationEngine(meter,{backend:never,run:async input=>{await input.modelCall("fixture",never);return {mono:new Uint8Array([1])};}})!;
  await assert.rejects(coding({goal:"fixture",model:"local",modelDigest:"b".repeat(64),cases:[],targetCaseId:"fixture",previousChecks:[]},signal),denied);
  await assert.rejects(capability(undefined,signal),denied);
  await assert.rejects(training.diagnose("local","pin","goal","evidence",signal),denied);
  const localBudget={maxInputBytes:100,maxOutputBytes:100,maxActiveMs:1000};
  await assert.rejects(local.complete({prompt:"fixture",signal,budget:localBudget}),denied);
  await assert.rejects(local.embed!({texts:["fixture"],signal,budget:localBudget}),denied);
  await assert.rejects(cloud.dispatch({protocol:"betterme.disclosure.v1",taskId:"t",operationId:"o",model:"fixture",summary:{},sources:[]},signal),denied);
  await assert.rejects(translation.run({request:{requestId:"req-1",consent:true,materialId:"m1",materialHash:"a".repeat(64),materialRevision:1,backendId:"pdf2zh-local-v1",model:{name:"local",digest:"b".repeat(64)},sourceLanguage:"zh",targetLanguage:"en",bilingual:false,glossary:[]},source:new Uint8Array([1]),signal,progress:async()=>{},modelCall:async(_p,complete)=>complete(signal)}),denied);
  assert.equal(actual,1);assert.equal((await account.snapshot()).admittedCalls,1);assert.equal(meter.snapshot().models.reduce((n,item)=>n+item.calls,0),1,"denied requests never enter provider telemetry");
  await account.setLimit(command(1,2),access.valid);
  await assert.rejects(meter.dispatch("failed-wire","model",signal,async()=>{actual++;throw Error("wire failure");}),/wire failure/);
  assert.equal(actual,2);assert.equal((await account.snapshot()).remainingCalls,0,"provider failures do not refund durable admissions");
});

test("project task pauses without spending a root model reservation when the account is already exhausted, then resumes the same goal",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-project-"));const account=new AccountModelBudget({ownerId,directory:path.join(directory,"account")}), meter=new ModelUsageMeter({accountBudget:account});
  const kernel=new AgentTaskKernel({ownerId,directory:path.join(directory,"tasks"),accountBudget:account});let calls=0;
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,usage:meter,scan:none,reasoner:async()=>async()=>{calls++;return JSON.stringify({kind:"reply",message:"根据已提供内容，等待本人核对。",understanding:{summary:"合成项目背景",terms:[],boundaries:[],claims:[],unknowns:["实际部署未知"]},readyForConfirmation:true});}});
  t.after(async()=>{await kernel.close();resolve.close();await account.close();await rm(directory,{recursive:true,force:true});});
  await account.setLimit(command(0,0),access.valid);
  let task=await kernel.createTask({kind:"project_understanding",workspaceKey:"fixture-workspace",objective:"核对项目背景",project:{projectKey:"fixture-project",label:"fixture",sourceText:"合成资料"},runtimeBinding:binding,budget:{maxModelCalls:3,maxToolCalls:8,maxActiveMs:60000},consent:true,idempotencyKey:"account-project-task"},access);
  const settle=async()=>{for(let i=0;i<200;i++){const next=ProjectUnderstandingTaskSchema.parse(await kernel.readTask(task.id));if(next.status!=="running")return next;await delay(5);}throw Error("project did not settle");};
  const start=(key:string)=>({expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true as const,projectTurn:{expectedRevision:task.revision,idempotencyKey:key,answer:"",selectedOptionIds:[],consentToSend:true as const}});
  await kernel.run(task.id,"start",start("account-project-start"),await resolve(runtime,access,task,none),access);task=await settle();
  assert.equal(task.status,"budget_exhausted",task.error);assert.equal(task.error,"account_model_budget_exhausted");assert.equal(task.usage.modelCalls,0);assert.equal(task.project.checkpoint?.modelOutcomeUnknown,false);assert.equal(calls,0);
  await account.setLimit(command(1,1),access.valid);const resumed=start("account-project-resume");
  await kernel.run(task.id,"resume",{...resumed,projectTurn:{...resumed.projectTurn,resumeCheckpoint:{turn:1,mode:"continue"}}},await resolve(runtime,access,task,none),access);task=await settle();
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.project.turnCount,1);assert.equal(task.usage.modelCalls,1);assert.equal(calls,1);assert.equal((await account.snapshot()).admittedCalls,1);
});

test("account tool quota bounds a project batch, preserves its confirmation, and is visible to a second kernel namespace",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-tool-plan-"));const account=new AccountModelBudget({ownerId,directory:path.join(directory,"account")}), meter=new ModelUsageMeter({accountBudget:account});
  const one=new AgentTaskKernel({ownerId,directory:path.join(directory,"career"),accountBudget:account}),two=new AgentTaskKernel({ownerId,directory:path.join(directory,"learning"),accountBudget:account});
  const material=path.join(directory,"Entry.cs");await writeFile(material,"class Entry {}\n");let grantId="",calls=0;
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,usage:meter,scan:none,reasoner:async()=>async prompt=>{
    calls++;if(calls===1)return JSON.stringify({kind:"read",requests:[{grantId,operation:"read",path:"Entry.cs"}]});
    assert.ok(prompt.includes("SYNTHESIS_ONLY"));return JSON.stringify({kind:"reply",message:"合成结论，待核对。",understanding:{summary:"合成背景",terms:[],boundaries:[],claims:[],unknowns:["生产未知"]},readyForConfirmation:true});
  }});
  t.after(async()=>{await one.close();await two.close();resolve.close();await account.close();await rm(directory,{recursive:true,force:true});});
  await account.setLimit({...command(0,10),maxToolCallsPerDay:3},access.valid);
  async function create(kernel:AgentTaskKernel,key:string){return kernel.createTask({kind:"project_understanding",workspaceKey:key,objective:"核对项目",project:{projectKey:key,label:"fixture",sourceText:"合成资料"},runtimeBinding:binding,budget:{maxModelCalls:8,maxToolCalls:20,maxActiveMs:60000},consent:true,idempotencyKey:key},access);}
  async function run(kernel:AgentTaskKernel,task:Awaited<ReturnType<typeof create>>,key:string){await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true,projectTurn:{expectedRevision:task.revision,idempotencyKey:key,answer:"",selectedOptionIds:[],consentToSend:true}},await resolve(runtime,access,task,none),access);for(let i=0;i<200;i++){const next=ProjectUnderstandingTaskSchema.parse(await kernel.readTask(task.id));if(next.status!=="running")return next;await delay(5);}throw Error("project did not settle");}
  let task=await create(one,"account-tool-first");task=ProjectUnderstandingTaskSchema.parse(await one.grantProject(task.id,task.revision,material,access));grantId=task.project.grants[0]!.id;task=await run(one,task,"account-tool-first-turn");
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.usage.toolCalls,2);task=ProjectUnderstandingTaskSchema.parse(await one.confirmProject(task.id,task.revision,task.project.summaryHash!,access));assert.equal(task.usage.toolCalls,3);assert.equal((await account.snapshot()).remainingToolCalls,0);
  const next=await run(two,await create(two,"account-tool-second"),"account-tool-second-turn");assert.equal(next.status,"awaiting_review",next.error);assert.equal(next.usage.toolCalls,0);assert.equal((await account.snapshot()).admittedToolCalls,3);
});
