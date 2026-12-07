import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import os from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { careerRuntimeBinding, CareerTaskSchema, ProjectUnderstandingTaskSchema } from "@better-me/agent-contracts";
import { AccountModelBudget } from "../src/tasks/account-dispatch.js";
import { ModelUsageMeter } from "../src/tasks/usage-meter.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import { meteredCloudPrivacyAdapter, meteredCodingGenerator, meteredLocalOllamaClient, meteredToolBuilder, meteredTrainingAuthor, meteredTranslationEngine } from "../src/tasks/metered-adapters.js";
import { AgentTaskKernel } from "../src/kernel/service.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";
import type { UnderstandingRuntime } from "../src/understanding/http.js";

const ownerId="synthetic-owner", access={session:"fixture",valid:async()=>true};
const runtime={kind:"model",modelSettings:{provider:"custom",model:"fixture-model",baseUrl:"http://127.0.0.1:1/v1",apiKey:"fixture-key"}} as const satisfies UnderstandingRuntime;
const binding=careerRuntimeBinding(runtime), signal=new AbortController().signal, none=async()=>{};
const command=(revision:number,limit:number|null)=>({expectedRevision:revision,maxCallsPerDay:limit,consent:true as const});
const denied=/account_model_budget_exhausted/;

test("an active JD match protects its closing model slot from both root siblings and independent account consumers",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-jd-closing-")),account=new AccountModelBudget({ownerId,directory:path.join(directory,"account")}),meter=new ModelUsageMeter({accountBudget:account}),competing=new AccountModelBudget({ownerId,directory:path.join(directory,"account")}),otherMeter=new ModelUsageMeter({accountBudget:competing});
  const kernel=new AgentTaskKernel({ownerId,directory:path.join(directory,"tasks"),accountBudget:account}),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let calls=0;
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none,usage:meter,reasoner:async()=>async(prompt)=>{
    const state=JSON.parse(prompt.split("\n\n").at(-1)!);if(++calls===1){assert.equal(state.executionBudget.mode,"explore");entered.resolve();await release.promise;return JSON.stringify({kind:"read_evidence",handle:state.evidenceManifest[0].handle,offset:0,length:20});}
    assert.equal(state.executionBudget.mode,"closing");return JSON.stringify({kind:"match",proposals:state.requiredItems.map((jdItem:string)=>({jdItem,evidenceType:"gap",suggestion:"请补充个人职责。",rationale:"现有资料不足。",evidenceIds:[]}))});
  }});
  t.after(async()=>{release.resolve();await kernel.close();resolve.close();await account.close();await competing.close();await rm(directory,{recursive:true,force:true});});
  await account.setLimit({...command(0,2),maxToolCallsPerDay:1},access.valid);
  const task=await kernel.createTask({kind:"jd_match",workspaceKey:"fixture-jd",objective:"逐条核对资料",matching:{rawJd:"维护 C# 工具。",allowedProfileEntryIds:["claim-1"],sessionClaims:{"claim-1":"参与测试。"}},runtimeBinding:binding,consent:true,idempotencyKey:"jd-closing",budget:{maxModelCalls:2,maxToolCalls:3,maxActiveMs:60000}},access);
  const sibling=await kernel.createTask({kind:"free_chat",workspaceKey:"fixture-chat",parentTaskId:task.id,objective:"合成竞争任务",conversation:{messages:[{id:"u1",role:"user",content:"合成问题"}]},runtimeBinding:binding,consent:true,idempotencyKey:"jd-closing-sibling"},access);
  const activeRuntime=await resolve(runtime,access,task,none);await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},activeRuntime,access);await entered.promise;
  try{await assert.rejects(otherMeter.dispatch("unrelated","model",signal,async()=>"not dispatched"),denied);
    await assert.rejects(kernel.run(sibling.id,"start",{expectedRevision:sibling.revision,sourceFingerprint:sibling.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:activeRuntime.runtimeFingerprint,reasoner:async()=>{throw Error("must not dispatch");}},access),/model_call_budget/);
  }finally{release.resolve();}
  let completed=await kernel.readTask(task.id);for(let i=0;i<300&&completed.status==="running";i++){await delay(8);completed=await kernel.readTask(task.id);}
  assert.equal(completed.status,"awaiting_review",completed.error);assert.equal(completed.usage.modelCalls,2);assert.equal(completed.usage.toolCalls,1);assert.equal(calls,2);assert.equal((await account.snapshot()).admittedCalls,2);assert.equal((await account.snapshot()).admittedToolCalls,1);
});

test("a running career task keeps its account finishing slot across independent dispatch consumers",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-closing-"));
  const account=new AccountModelBudget({ownerId,directory:path.join(directory,"account")}),meter=new ModelUsageMeter({accountBudget:account});
  const competing=new AccountModelBudget({ownerId,directory:path.join(directory,"account")}),otherMeter=new ModelUsageMeter({accountBudget:competing});
  const kernel=new AgentTaskKernel({ownerId,directory:path.join(directory,"tasks"),accountBudget:account});
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let calls=0;
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none,usage:meter,reasoner:async()=>async()=>{
    if(++calls===1)return JSON.stringify({kind:"tool",tool:"read_job"});
    if(calls===2){entered.resolve();await release.promise;return JSON.stringify({kind:"tool",tool:"read_resume",id:"f"});}
    return JSON.stringify({kind:"draft",patches:[],unknowns:["个人贡献未知"]});
  }});
  t.after(async()=>{release.resolve();await kernel.close();resolve.close();await account.close();await competing.close();await rm(directory,{recursive:true,force:true});});
  await account.setLimit(command(0,3),access.valid);
  let task=CareerTaskSchema.parse(await kernel.createTask({workspaceKey:"fixture",idempotencyKey:"account-closing-career",objective:"核对材料",job:{title:"测试",company:"虚构",description:"测试"},resume:{id:"r",name:"合成",sourceFingerprint:"v1",fields:[{id:"f",originalText:"参与测试",targetRef:{kind:"profile_headline",locale:"zh"}}]},runtimeBinding:binding,budget:{maxModelCalls:3,maxToolCalls:5,maxActiveMs:60000},consent:true},access));
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding:binding,consent:true},await resolve(runtime,access,task,none),access);
  await entered.promise;
  try{await assert.rejects(otherMeter.dispatch("unrelated", "model", signal, async()=>"not dispatched"),denied);}finally{release.resolve();}
  for(let n=0;n<300;n++){task=CareerTaskSchema.parse(await kernel.readTask(task.id));if(task.status!=="running")break;await delay(8);}
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,3);assert.equal((await account.snapshot()).admittedCalls,3);
});

test("an active project investigation protects the next account synthesis call across namespaces",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-project-closing-")),account=new AccountModelBudget({ownerId,directory:path.join(directory,"account")}),meter=new ModelUsageMeter({accountBudget:account});
  const kernel=new AgentTaskKernel({ownerId,directory:path.join(directory,"tasks"),accountBudget:account}),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let calls=0,grantId="";
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none,usage:meter,reasoner:async()=>async()=>{
    if(++calls===1){entered.resolve();await release.promise;return JSON.stringify({kind:"read",requests:[{grantId,operation:"read",path:"Entry.cs"}]});}
    return JSON.stringify({kind:"reply",message:"根据合成资料，等待核对。",understanding:{summary:"合成背景",terms:[],boundaries:[],claims:[],unknowns:["实际部署未知"]},readyForConfirmation:true});
  }});
  t.after(async()=>{release.resolve();await kernel.close();resolve.close();await account.close();await rm(directory,{recursive:true,force:true});});
  await account.setLimit(command(0,2),access.valid);
  const file=path.join(directory,"Entry.cs");await writeFile(file,"class Entry {}\n");
  let task=await kernel.createTask({kind:"project_understanding",workspaceKey:"fixture",objective:"核对项目",project:{projectKey:"fixture",label:"fixture",sourceText:"合成资料"},runtimeBinding:binding,budget:{maxModelCalls:4,maxToolCalls:10,maxActiveMs:60000},consent:true,idempotencyKey:"account-project-closing"},access);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,file,access));grantId=task.project.grants[0]!.id;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true,projectTurn:{expectedRevision:task.revision,idempotencyKey:"account-project-closing-turn",answer:"",selectedOptionIds:[],consentToSend:true}},await resolve(runtime,access,task,none),access);
  await entered.promise;try{await assert.rejects(meter.dispatch("unrelated","model",signal,async()=>"not dispatched"),denied);}finally{release.resolve();}
  for(let n=0;n<300;n++){task=ProjectUnderstandingTaskSchema.parse(await kernel.readTask(task.id));if(task.status!=="running")break;await delay(8);}
  assert.equal(task.status,"awaiting_review",task.error??task.status);assert.equal(calls,2);assert.equal((await account.snapshot()).admittedCalls,2);
});

test("paused career releases its unused account hold, not its already admitted model call",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-pause-closing-")),account=new AccountModelBudget({ownerId,directory:path.join(directory,"account")}),meter=new ModelUsageMeter({accountBudget:account});
  const kernel=new AgentTaskKernel({ownerId,directory:path.join(directory,"tasks"),accountBudget:account}),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none,usage:meter,reasoner:async()=>async()=>{entered.resolve();await release.promise;return JSON.stringify({kind:"tool",tool:"read_job"});}});
  t.after(async()=>{release.resolve();await kernel.close();resolve.close();await account.close();await rm(directory,{recursive:true,force:true});});
  await account.setLimit(command(0,2),access.valid);
  const task=await kernel.createTask({workspaceKey:"fixture",idempotencyKey:"account-pause-career",objective:"核对材料",job:{title:"测试",company:"虚构",description:"测试"},resume:{id:"r",name:"合成",sourceFingerprint:"v1",fields:[{id:"f",originalText:"参与测试",targetRef:{kind:"profile_headline",locale:"zh"}}]},runtimeBinding:binding,budget:{maxModelCalls:4,maxToolCalls:5,maxActiveMs:60000},consent:true},access);
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding:binding,consent:true},await resolve(runtime,access,task,none),access);
  await entered.promise;
  await assert.rejects(meter.dispatch("unrelated","model",signal,async()=>"not dispatched"),denied);
  const current=await kernel.readTask(task.id);await kernel.stop(task.id,current.revision,false,access);
  assert.equal((await account.snapshot()).admittedCalls,1);
  assert.equal(await meter.dispatch("unrelated","model",signal,async()=>"admitted"),"admitted");
  release.resolve();const paused=CareerTaskSchema.parse(await kernel.readTask(task.id));assert.equal(paused.status,"paused");assert.equal(paused.evidence.length,0);assert.equal((await account.snapshot()).admittedCalls,2);
});

test("closing leases survive facade restart and expire without refunding actual admissions",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-expiring-closing-"));let now=new Date(2026,10,22,12);
  const first=new AccountModelBudget({ownerId,directory,now:()=>now}),second=new AccountModelBudget({ownerId,directory,now:()=>now});
  t.after(async()=>{await first.close();await second.close();await rm(directory,{recursive:true,force:true});});
  await first.setLimit({...command(0,2),maxToolCallsPerDay:1},access.valid);
  await first.holdClosing("fixture-run",{modelCalls:2,toolCalls:1});await first.reserve(signal,"fixture-run");await first.close();
  await assert.rejects(second.reserve(),denied);await assert.rejects(second.reserveTool(),/account_tool_budget_exhausted/);
  assert.equal((await second.snapshot()).admittedCalls,1);assert.equal((await second.snapshot()).admittedToolCalls,0);
  now=new Date(now.getTime()+31_000);await second.reserve();await second.reserveTool();
  assert.equal((await second.snapshot()).admittedCalls,2);assert.equal((await second.snapshot()).admittedToolCalls,1);
});

test("one durable account limit is atomic across owners' namespace facades, revisions and restart",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-dispatch-"));let now=new Date(2026,10,22,12);
  const first=new AccountModelBudget({ownerId,directory,now:()=>now}), second=new AccountModelBudget({ownerId,directory,now:()=>now});
  const holder:{reopened?:AccountModelBudget}={};t.after(async()=>{await first.close();await second.close();await holder.reopened?.close();await rm(directory,{recursive:true,force:true});});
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
  const reopened=holder.reopened=new AccountModelBudget({ownerId,directory,now:()=>now});assert.equal((await reopened.snapshot()).remainingCalls,0);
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

test("AccountModelBudget.snapshot caches reads cleanly across repeated calls and invalidates on local or cross-connection mutations",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-account-snapshot-cache-"));
  const first=new AccountModelBudget({ownerId,directory:path.join(directory,"account")});
  const second=new AccountModelBudget({ownerId,directory:path.join(directory,"account")});
  t.after(async()=>{await first.close();await second.close();await rm(directory,{recursive:true,force:true});});

  await first.setLimit({...command(0,5),maxToolCallsPerDay:4},access.valid);
  const initialFirst=await first.snapshot();
  const repeatedFirst=await first.snapshot();
  assert.deepEqual(repeatedFirst,initialFirst);
  assert.equal(repeatedFirst.maxCallsPerDay,5);

  const initialSecond=await second.snapshot();
  assert.equal(initialSecond.maxCallsPerDay,5);
  assert.equal(initialSecond.admittedCalls,0);

  await second.reserve(signal);
  assert.equal((await second.snapshot()).admittedCalls,1);
  assert.equal((await first.snapshot()).admittedCalls,1);
});
