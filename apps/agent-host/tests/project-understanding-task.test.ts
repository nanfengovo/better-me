import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import {mkdir,mkdtemp,rm,writeFile,readFile,rename} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {careerRuntimeBinding,ProjectUnderstandingTaskSchema,type ProjectUnderstandingTask,type ProjectUnderstandingTaskCreate} from "@better-me/agent-contracts";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import {AgentTaskKernel,type CareerTaskRuntime} from "../src/kernel/service.js";
import {EvidenceBroker} from "../src/understanding/evidence-broker.js";
import {recordProviderObservation} from "../src/tasks/provider-observation.js";
const access={session:"synthetic-project-session",valid:async()=>true},binding=careerRuntimeBinding({kind:"native",runtimeId:"codex"});
const input=(key="synthetic-project-task"):ProjectUnderstandingTaskCreate=>({kind:"project_understanding",workspaceKey:"synthetic-project",objective:"建立可确认的项目共识",project:{projectKey:"synthetic-project-field",label:"合成协调项目",sourceText:"参与任务回执接口。"},runtimeBinding:binding,consent:true,idempotencyKey:key,budget:{maxModelCalls:8,maxToolCalls:20,maxActiveMs:60000}});
const command=(task:ProjectUnderstandingTask,key:string,answer="",selectedOptionIds:string[]=[])=>({expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true as const,projectTurn:{expectedRevision:task.revision,idempotencyKey:key,answer,selectedOptionIds,consentToSend:true as const}});
async function read(kernel:AgentTaskKernel,id:string){return ProjectUnderstandingTaskSchema.parse(await kernel.readTask(id));}
async function settled(kernel:AgentTaskKernel,id:string){for(let i=0;i<500;i++){const task=await read(kernel,id);if(task.status!=="running")return task;await delay(5);}throw Error("project did not settle");}
function context(prompt:string){const json=prompt.split("\n\n").find(part=>part.startsWith('{"project":'));assert.ok(json);return JSON.parse(json);}
function reply(prompt:string,ready=true,sourceId?:string){const ctx=context(prompt),user=ctx.context.messages.filter((message:{role:string})=>message.role==="user").at(-1);return JSON.stringify({kind:"reply",message:"合成项目共识，待本人核对。",understanding:{summary:"该项目处理任务回执；不证明个人完成或生产采用。",terms:[],boundaries:["源码不证明本人贡献"],claims:[{id:"scope",text:sourceId?"代码中有回执处理入口。":"本人说明参与任务回执接口。",kind:sourceId?"source":"user",evidenceIds:[sourceId??user.id]}],unknowns:["上线情况未确认"]},readyForConfirmation:ready,...(!ready?{question:{id:"meaning",text:"回执代表哪一步完成？",why:"确定业务完成语义",options:[{id:"accepted",label:"设备接受任务"},{id:"done",label:"设备完成动作"}],allowMultiple:false}}:{})});}
async function fixture(){const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-project-kernel-"));return {directory,kernel:new AgentTaskKernel({ownerId:"synthetic-owner",directory:path.join(directory,"tasks")})};}

test("a project can prepare read-only access before model selection and bind a different model on first inference without resetting shared usage",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask({kind:"free_chat",workspaceKey:"old-chat",rootScopeKey:"shared-workspace",objective:"旧模型任务",conversation:{messages:[{id:"u1",role:"user",content:"合成输入"}]},runtimeBinding:binding,budget:{maxModelCalls:2,maxToolCalls:10,maxActiveMs:60000},consent:true,idempotencyKey:"old-workspace-model"},access);
  const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();t.after(()=>finish.resolve(JSON.stringify({kind:"reply",content:"old"})));
  await kernel.run(root.id,"start",{expectedRevision:root.revision,sourceFingerprint:root.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"old-model-grant",reasoner:async()=>{entered.resolve();return finish.promise;}},access);await entered.promise;
  let draft=await kernel.createTask({...input("prepare-without-model"),workspaceKey:"new-project",rootScopeKey:"shared-workspace",runtimeBinding:undefined,budget:undefined},access);
  assert.equal(draft.rootTaskId,root.id);assert.equal(draft.runtimeBinding.id,"project:unbound");
  const file=path.join(directory,"Fixture.cs");await writeFile(file,"class Fixture {}\n");draft=await kernel.grantProject(draft.id,draft.revision,file,access) as ProjectUnderstandingTask;
  assert.equal(draft.project.grants.length,1);assert.equal(draft.usage.modelCalls,0);assert.equal(draft.rootLedger!.usage.modelCalls,1);
  const replacement=careerRuntimeBinding({kind:"native",runtimeId:"claude-code"});
  await kernel.run(draft.id,"start",{...command(draft,"first-selected-model"),runtimeBinding:replacement},{runtimeFingerprint:"new-model-grant",reasoner:async prompt=>reply(prompt)},access);
  draft=await settled(kernel,draft.id);assert.deepEqual(draft.runtimeBinding,replacement);assert.equal(draft.rootLedger!.usage.modelCalls,2);assert.equal(draft.project.grants.length,1);
  assert.equal((await kernel.readTask(root.id)).status,"running");assert.deepEqual((await kernel.readTask(root.id)).runtimeBinding,binding);
  finish.resolve(JSON.stringify({kind:"reply",content:"old"}));
  const second=await kernel.createTask({...input("prepare-after-budget"),workspaceKey:"another-project",rootScopeKey:"shared-workspace",runtimeBinding:undefined,budget:undefined},access);
  const granted=await kernel.grantProject(second.id,second.revision,file,access) as ProjectUnderstandingTask;assert.equal(granted.project.grants.length,1);
  await assert.rejects(kernel.run(granted.id,"start",{...command(granted,"cannot-reset-budget"),runtimeBinding:replacement},{runtimeFingerprint:"new-grant",reasoner:async()=>{throw Error("must not dispatch");}},access),/model_call_budget/);
  assert.equal((await kernel.readTask(root.id)).rootLedger!.usage.modelCalls,2);
});

test("project synthesis respects the last observed decision duration before spending another model call",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const file=path.join(directory,"Entry.cs");await writeFile(file,"class Entry {}\n");
  let task=await kernel.createTask({...input("project-time-estimate"),budget:{maxModelCalls:4,maxToolCalls:10,maxActiveMs:10_000}},access);task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,file,access));
  let calls=0;const grantId=task.project.grants[0]!.id;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"project-time-estimate",reasoner:async prompt=>{
    const output={text:++calls===1?JSON.stringify({kind:"read",requests:[{grantId,operation:"read",path:"Entry.cs"}]}):reply(prompt)};
    recordProviderObservation(output,{wallMs:12_000});return output;
  }};
  await kernel.run(task.id,"start",command(task,"project-time-estimate-turn"),runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"budget_exhausted",task.error??task.status);assert.equal(task.error,"active_time_budget_estimate");assert.equal(task.usage.modelCalls,1);assert.equal(calls,1);assert.ok(task.project.evidence.some(item=>item.path==="Entry.cs"));
});

test("oversized mandatory project context stops before a model reservation and can resume the same original user turn",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=await kernel.createTask(input("context-budget-task"),access),calls=0;
  const answer="   本人原样提供项目背景😀\r\n   ";
  const runtime:CareerTaskRuntime={runtimeFingerprint:"context-budget-fixture",projectContextBudget:{maxTextBytes:100,maxEstimatedInputTokens:100,maxJournalReceipts:2},reasoner:async prompt=>{calls++;return reply(prompt);}};
  await kernel.run(task.id,"start",command(task,"context-budget-turn",answer),runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"budget_exhausted",task.error);assert.equal(task.error,"project_context_budget_exhausted");assert.equal(task.usage.modelCalls,0);assert.equal(calls,0);assert.equal(task.project.checkpoint?.modelOutcomeUnknown,false);assert.equal(task.project.messages.filter(message=>message.text===answer).length,1);
  const original=JSON.parse(await readFile(path.join(directory,"tasks",`${task.id}.json`),"utf8"));assert.ok(original.recent.some((row:{kind?:string;planned?:boolean;fits?:boolean})=>row.kind==="project_context_receipt"&&row.planned===false&&row.fits===false));
  const resumed=command(task,"context-budget-resume");
  await kernel.run(task.id,"resume",{...resumed,projectTurn:{...resumed.projectTurn,resumeCheckpoint:{turn:1,mode:"continue"}}},{...runtime,projectContextBudget:undefined,reasoner:async prompt=>{calls++;assert.ok(context(prompt).context.messages.some((message:{text:string})=>message.text===answer));return reply(prompt);}},access);task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.project.turnCount,1);assert.equal(task.usage.modelCalls,1);assert.equal(calls,1);assert.equal(task.project.messages.filter(message=>message.text===answer).length,1);
});

test("project agent revises its evidence focus from observations without restarting exploration or inventing tool charges",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const notes=path.join(directory,"notes");await mkdir(notes);await writeFile(path.join(notes,"Entry.cs"),"class Entry { void Dispatch() {} }");await writeFile(path.join(notes,"Receipt.cs"),"class Receipt { void Complete() {} }");
  let task=await kernel.createTask({...input("goal-directed-investigation"),objective:"理解派发与回执的真实边界"},access);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,notes,access));const grantId=task.project.grants[0]!.id;
  const list={grantId,operation:"list",path:""},entry={grantId,operation:"read",path:"Entry.cs"},receipt={grantId,operation:"read",path:"Receipt.cs"};let calls=0;
  const readWithFocus=(question:string,expectedEvidence:string,requests:unknown[])=>JSON.stringify({kind:"read",focus:{question,expectedEvidence},requests});
  const runtime:CareerTaskRuntime={runtimeFingerprint:"goal-directed-investigation",reasoner:async prompt=>{
    const state=JSON.parse(prompt.split("\n\n").find(part=>part.startsWith('{"taskId":'))!).investigation;calls++;
    assert.equal(state.objective,"理解派发与回执的真实边界");assert.equal(state.latestRequest,"请找出派发及完成的职责边界");
    if(calls===1){assert.equal(state.observations.completedReads,0);return readWithFocus("入口在哪里？","实际资料目录",[list]);}
    if(calls===2){assert.equal(state.previousFocus.question,"入口在哪里？");assert.equal(state.observations.completedReads,1);assert.equal(state.observations.reusedObservations,0);assert.ok(prompt.includes("Entry.cs"));return readWithFocus("谁发起任务？","派发入口代码",[list,entry]);}
    if(calls===3){assert.equal(state.previousFocus.question,"谁发起任务？");assert.equal(state.observations.completedReads,2);assert.equal(state.observations.reusedObservations,1);assert.equal(state.observations.activeEvidenceCount,1);return readWithFocus("完成回执的行为是什么？","回执处理实现",[entry,receipt]);}
    assert.equal(state.previousFocus.question,"完成回执的行为是什么？");assert.equal(state.observations.completedReads,3);assert.equal(state.observations.reusedObservations,2);assert.equal(state.observations.turnEvidenceIds.length,2);return reply(prompt,true,context(prompt).context.evidence[0].id);
  }};
  await kernel.run(task.id,"start",command(task,"goal-directed-turn","请找出派发及完成的职责边界"),runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,4);assert.equal(task.usage.toolCalls,6,"3 actual exploratory operations + 3 version checks; no reuse charges");
  assert.equal(task.events.filter(e=>e.kind==="decision"&&e.detail.includes("调查重点（计划，非事实）")).length,3);
  assert.equal(task.events.filter(e=>e.kind==="decision"&&e.detail.includes("复用本轮已提交")).length,2);
  assert.equal(task.events.filter(e=>e.kind==="tool_call"&&e.detail==="project read: Entry.cs").length,1);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(task.id,task.revision,task.project.summaryHash!,access));assert.equal(task.usage.toolCalls,8,"confirmation still rereads both source versions");
});

test("failed read observations are not reused as successful results",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const notes=path.join(directory,"notes");await mkdir(notes);let task=await kernel.createTask(input("goal-directed-retry"),access);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,notes,access));const request={grantId:task.project.grants[0]!.id,operation:"read",path:"Missing.cs"};let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"goal-directed-retry",reasoner:async prompt=>{const state=JSON.parse(prompt.split("\n\n").find(part=>part.startsWith('{"taskId":'))!).investigation;calls++;
    if(calls<=2){assert.equal(state.observations.failedReads,calls-1);return JSON.stringify({kind:"read",requests:[request]});}
    assert.equal(state.observations.failedReads,2);assert.equal(state.observations.reusedObservations,0);return reply(prompt);}};
  await kernel.run(task.id,"start",command(task,"goal-retry-turn"),runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,3);assert.equal(task.usage.toolCalls,2);
});

test("a new user objective can revisit an earlier source without being treated as a stalled investigation",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const notes=path.join(directory,"notes");await mkdir(notes);await writeFile(path.join(notes,"Entry.cs"),"class Entry {}");await writeFile(path.join(notes,"Receipt.cs"),"class Receipt {}");
  let task=await kernel.createTask(input("goal-new-turn-task"),access);task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,notes,access));const grantId=task.project.grants[0]!.id;let calls=0;
  const decision=(path:string)=>JSON.stringify({kind:"read",requests:[{grantId,operation:"read",path}]});
  const runtime:CareerTaskRuntime={runtimeFingerprint:"goal-new-turn",reasoner:async prompt=>{calls++;
    if(calls===1||calls===3)return decision("Entry.cs");
    if(calls===4){assert.ok(!prompt.includes("SYNTHESIS_ONLY"),"a prior turn's observation is not a duplicate in this investigation");return decision("Receipt.cs");}
    return reply(prompt);
  }};
  await kernel.run(task.id,"start",command(task,"goal-old-turn"),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);
  await kernel.run(task.id,"resume",command(task,"goal-new-turn","请重新核对入口与完成回执的关系"),runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,5);assert.equal(task.events.filter(e=>e.kind==="tool_call"&&e.detail==="project read: Entry.cs").length,2);assert.ok(task.project.evidence.some(item=>item.path==="Receipt.cs"));
});

test("batch admission leaves enough calls for synthesis and confirmation instead of exhausting the root",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const notes=path.join(directory,"notes");await mkdir(notes);for(let i=1;i<=5;i++)await writeFile(path.join(notes,`task${i}.cs`),`class Task${i} { void Receipt() {} }`);
  let task=await kernel.createTask({...input("adaptive-budget-batch"),budget:{maxModelCalls:5,maxToolCalls:8,maxActiveMs:60000}},access);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,notes,access));const grantId=task.project.grants[0]!.id;let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"adaptive-budget",reasoner:async prompt=>{calls++;if(calls===1)return JSON.stringify({kind:"read",requests:Array.from({length:5},(_,i)=>({grantId,operation:"read",path:`task${i+1}.cs`}))});assert.ok(prompt.includes("SYNTHESIS_ONLY"));return reply(prompt);}};
  await kernel.run(task.id,"start",command(task,"adaptive-budget-turn"),runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,2);assert.equal(task.project.checkpoint?.status,"complete");assert.equal(task.project.checkpoint?.pendingSteps,0);
  assert.equal(task.usage.toolCalls,4);assert.equal(task.project.evidence.length,2);assert.equal(task.project.checkpoint?.deferredSteps,3);assert.ok(task.events.some(e=>e.kind==="budget"&&e.detail.includes("停止剩余 3 项")));
  task=ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(task.id,task.revision,task.project.summaryHash!,access));assert.equal(task.status,"completed");assert.equal(task.usage.toolCalls,6);
});

test("search bounds its distinct result files to the available closure allowance",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const notes=path.join(directory,"notes");await mkdir(notes);for(let i=0;i<8;i++)await writeFile(path.join(notes,`task${i}.md`),`Task ${i} receipt`);
  let task=await kernel.createTask({...input("adaptive-search-budget"),budget:{maxModelCalls:3,maxToolCalls:7,maxActiveMs:60000}},access);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,notes,access));const grantId=task.project.grants[0]!.id;let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"adaptive-search",reasoner:async prompt=>++calls===1?JSON.stringify({kind:"read",requests:[{grantId,operation:"search",path:"",query:"receipt"}]}):reply(prompt)};
  await kernel.run(task.id,"start",command(task,"adaptive-search-turn"),runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.project.evidence.length,3);assert.equal(task.usage.toolCalls,4);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(task.id,task.revision,task.project.summaryHash!,access));assert.equal(task.status,"completed");assert.equal(task.usage.toolCalls,7);
});

test("restart resumes the saved batch cursor without duplicating the completed read or user turn",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-project-budget-resume-")),tasks=path.join(directory,"tasks"),notes=path.join(directory,"notes");await mkdir(notes);
  await writeFile(path.join(notes,"one.cs"),"class One {}");await writeFile(path.join(notes,"two.cs"),"class Two {}");
  const broker=new EvidenceBroker({forbiddenRoots:[tasks]}),execute=broker.execute.bind(broker),entered=Promise.withResolvers<void>();
  broker.execute=async(grant,request,signal)=>{if(request.operation==="read"&&request.path==="two.cs"){entered.resolve();await new Promise<void>((_resolve,reject)=>{signal?.addEventListener("abort",()=>reject(signal.reason),{once:true});});}return execute(grant,request,signal);};
  let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory:tasks,broker});t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=await kernel.createTask(input("adaptive-resume-task"),access);task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,notes,access));const grantId=task.project.grants[0]!.id;let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"adaptive-resume",reasoner:async prompt=>{calls++;return calls===1?JSON.stringify({kind:"read",requests:[{grantId,operation:"read",path:"one.cs"},{grantId,operation:"read",path:"two.cs"}]}):reply(prompt);}};
  await kernel.run(task.id,"start",command(task,"adaptive-first-turn","合成补充一次"),runtime,access);await entered.promise;await kernel.close();
  const mirror=path.join(tasks,task.id+".json"),backup=path.join(directory,"checkpoint-compatibility-backup.json");await rename(mirror,backup);
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory:tasks});task=await read(kernel,task.id);
  assert.equal(await readFile(mirror,"utf8"),await readFile(backup,"utf8"));
  assert.equal(task.status,"interrupted");assert.equal(task.project.turnCount,1);assert.equal(task.project.checkpoint?.pendingSteps,1);assert.equal(task.usage.toolCalls,2);assert.equal(task.project.evidence.length,1);
  const resume={...command(task,"adaptive-resume-once"),projectTurn:{...command(task,"adaptive-resume-once").projectTurn,resumeCheckpoint:{turn:1,mode:"continue" as const}}};
  await kernel.run(task.id,"resume",resume,runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,2);assert.equal(task.project.turnCount,1);
  assert.equal(task.project.messages.filter(m=>m.role==="user"&&m.text==="合成补充一次").length,1);assert.equal(task.project.evidence.length,2);
  assert.equal(task.events.filter(e=>e.kind==="tool_call"&&e.detail==="project read: one.cs").length,1);assert.equal(task.events.filter(e=>e.kind==="tool_call"&&e.detail==="project read: two.cs").length,2);
  await kernel.run(task.id,"resume",resume,runtime,access);assert.equal(calls,2,"duplicate recovery receipt cannot dispatch another model");
});

test("unknown model outcome requires explicit new synthesis rather than replaying the pending request",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=await kernel.createTask(input("adaptive-unknown-model"),access);const entered=Promise.withResolvers<void>(),done=Promise.withResolvers<string>();let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"adaptive-model-unknown",reasoner:async prompt=>{calls++;if(calls===1){entered.resolve();return done.promise;}assert.ok(prompt.includes("SYNTHESIS_ONLY"));return reply(prompt);}};
  await kernel.run(task.id,"start",command(task,"adaptive-unknown-start"),runtime,access);await entered.promise;
  task=ProjectUnderstandingTaskSchema.parse(await kernel.cancelProject(task.id,1,access));done.resolve("late data");assert.equal(task.project.checkpoint?.modelOutcomeUnknown,true);
  const resume=(mode:"continue"|"summarize")=>{const base=command(task,`adaptive-model-${mode}`);return {...base,projectTurn:{...base.projectTurn,resumeCheckpoint:{turn:1,mode}}};};
  await assert.rejects(kernel.run(task.id,"resume",resume("continue"),runtime,access),/project_model_outcome_unknown/);assert.equal(calls,1);
  await kernel.run(task.id,"resume",resume("summarize"),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.project.turnCount,1);assert.equal(calls,2);
});

test("shared root prevents another task from taking the in-progress project's final model call",async t=>{
  const {directory,kernel}=await fixture();const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();t.after(async()=>{release.resolve();await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask({kind:"free_chat",workspaceKey:"adaptive-root",objective:"合成共享预算",conversation:{messages:[{id:"u1",role:"user",content:"核对材料"}]},runtimeBinding:binding,consent:true,idempotencyKey:"adaptive-root-task",budget:{maxModelCalls:3,maxToolCalls:30,maxActiveMs:60000}},access);
  let task=await kernel.createTask({...input("adaptive-root-child"),parentTaskId:root.id,budget:undefined},access);const file=path.join(directory,"Evidence.cs");await writeFile(file,"class Evidence {}");task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,file,access));const grantId=task.project.grants[0]!.id;let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"adaptive-root-runtime",reasoner:async prompt=>{calls++;if(calls===1)return JSON.stringify({kind:"read",requests:[{grantId,operation:"read",path:"Evidence.cs"}]});entered.resolve();await release.promise;return reply(prompt);}};
  await kernel.run(task.id,"start",command(task,"adaptive-root-turn"),runtime,access);await entered.promise;
  const current=await kernel.readTask(root.id);let siblingCalls=0;
  await assert.rejects(kernel.run(root.id,"start",{expectedRevision:current.revision,sourceFingerprint:root.sourceFingerprint,runtimeBinding:root.runtimeBinding,consent:true},{runtimeFingerprint:"adaptive-root-runtime",reasoner:async()=>{siblingCalls++;return "{}";}},access),/model_call_budget/);
  assert.equal(siblingCalls,0);release.resolve();task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.rootLedger?.usage.modelCalls,2);
});

test("project-understanding is a real root-linked kind; reads, two turns, exact options and confirmation share one ledger",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic-root",objective:"合成父对话",conversation:{messages:[{id:"u1",role:"user",content:"建立项目理解"}]},runtimeBinding:binding,consent:true,idempotencyKey:"project-parent-task",budget:{maxModelCalls:3,maxToolCalls:10,maxActiveMs:60000}},access);
  let task=await kernel.createTask({...input(),parentTaskId:root.id,budget:undefined},access);assert.equal(task.rootTaskId,root.id);assert.equal(task.usage.modelCalls,0);assert.equal(task.project.id,task.id);assert.equal(task.project.revision,task.revision);assert.deepEqual(await kernel.list(),[]);
  const file=path.join(directory,"Task.cs");await writeFile(file,"class Task {\r\n  void Receipt() {}\r\n}\r\n");task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,file,access));const grant=task.project.grants[0]!;let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"one-project-runtime",reasoner:async(prompt,_signal,phase)=>{assert.equal(phase,"project_understanding");calls++;const ctx=context(prompt);
    if(calls===1)return JSON.stringify({kind:"read",requests:[{grantId:grant.id,operation:"read",path:"Task.cs"}]});
    const item=ctx.context.evidence[0];assert.ok(item);assert.equal(item.excerpt,"class Task {\r\n  void Receipt() {}\r\n}\r\n");assert.equal(item.startOffset,0);assert.equal(item.endOffset,item.excerpt.length);assert.ok(ctx.citableEvidenceIds.includes(item.id));
    if(calls===3){assert.ok(prompt.includes("  本人只排查回执。  "));assert.ok(prompt.includes("设备完成动作"));}
    const output = { text: reply(prompt,calls===3,item.id) };
    recordProviderObservation(output, { wallMs: 125, inputTokens: 1500, outputTokens: 120, cachedInputTokens: 1024 });
    return output;
  }};
  const first=command(task,"project-first-turn");await kernel.run(task.id,"start",first,runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_answer",task.error);assert.equal(task.usage.modelCalls,2);assert.equal(task.usage.toolCalls,2);
  assert.ok(task.events.some(event=>event.kind==="tool_call"&&event.detail.includes("Task.cs")),"journal identifies the actual file sent to the broker");
  assert.ok(task.events.some(event=>event.kind==="tool_result"&&event.detail.includes("Task.cs:1–")),"journal identifies the actual returned evidence coordinates");
  assert.ok(task.events.some(event=>event.kind==="model"&&event.detail.includes("有效消息")),"model dispatch records the real prepared context count");
  const saved = JSON.parse(await readFile(path.join(directory, "tasks", `${task.id}.json`), "utf8"));
  const contextReceipts = saved.recent.filter((row: { kind?: string }) => row.kind === "project_context_receipt");
  assert.equal(contextReceipts[0].hostInputPrefixBytes, undefined);
  assert.ok(contextReceipts[1].hostInputPrefixBytes > 400);
  assert.ok(task.events.some(event => event.kind === "receipt" && event.detail.includes("供应方缓存命中 1024")));
  assert.equal((await kernel.run(task.id,"start",first,runtime,access)).id,task.id);assert.equal(calls,2,"same receipt never replays even with old revision");
  await assert.rejects(kernel.run(task.id,"answer",command(task,"invalid-option-key","",["forged"]),runtime,access),error=>(error as {code?:string}).code==="invalid_input");assert.equal(calls,2);
  await kernel.run(task.id,"answer",command(task,"project-second-turn","  本人只排查回执。  ",["done"]),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.usage.modelCalls,3);assert.equal(task.rootLedger!.usage.modelCalls,3);assert.equal(task.project.confirmation,undefined);
  await assert.rejects(kernel.confirmProject(task.id,task.revision,"wrong",access),/project_confirmation_changed/);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(task.id,task.revision,task.project.summaryHash!,access));assert.equal(task.status,"completed");assert.equal(task.project.phase,"confirmed");assert.equal(task.project.confirmation!.revision,task.revision);assert.equal(task.usage.toolCalls,4,"confirmation revalidation is charged even when model ceiling is reached");assert.equal(calls,3);
});

test("a new project turn advertises the remaining root tools alongside its fresh checkpoint", async t => {
  const { directory, kernel } = await fixture();
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("project-prompt-remaining-tools");
  data.budget = { maxModelCalls: 5, maxToolCalls: 7, maxActiveMs: 60000 };
  let task = await kernel.createTask(data, access), calls = 0;
  const runtime: CareerTaskRuntime = { runtimeFingerprint: "one-project-runtime", reasoner: async prompt => {
    if (++calls === 1) return JSON.stringify({ kind: "read", requests: [{ grantId: "conversation", operation: "list", path: "" }] });
    if (calls === 2) return reply(prompt, false);
    assert.equal(context(prompt).checkpoint.used, 0);
    assert.match(prompt, /Reading budget: 6 operations left\./);
    const { rootLedger } = JSON.parse(prompt.split("\n\n").find(part => part.startsWith('{"taskId":'))!);
    assert.equal(rootLedger.budget.maxToolCalls, 7);
    assert.equal(rootLedger.usage.toolCalls, 1);
    return reply(prompt);
  } };
  await kernel.run(task.id, "start", command(task, "project-budget-first-turn"), runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_answer", task.error);
  assert.equal(task.usage.toolCalls, 1);
  await kernel.run(task.id, "answer", command(task, "project-budget-second-turn", "记录设备回执。"), runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_review", task.error);
  assert.equal(calls, 3);
});

test("changing a confirmed project root ceiling retains its full understanding and charges but requires exact human reconfirmation",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});let calls=0;
  let task=await kernel.createTask({...input("project-budget-reconfirm"),rootScopeKey:"synthetic-project-root-scope"},access);
  await kernel.run(task.id,"start",command(task,"budget-first-turn"),{runtimeFingerprint:"one-project-runtime",reasoner:async prompt=>{calls++;return reply(prompt);}},access);
  task=await settled(kernel,task.id);task=ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(task.id,task.revision,task.project.summaryHash!,access));
  const confirmed=structuredClone(task),understanding=structuredClone(task.project.understanding),messages=structuredClone(task.project.messages),hash=task.project.summaryHash!;
  task=ProjectUnderstandingTaskSchema.parse(await kernel.budget(task.id,task.revision,{...task.budget,maxModelCalls:9},access));
  assert.equal(task.status,"awaiting_review");assert.equal(task.project.phase,"awaiting-confirmation");assert.equal(task.project.confirmation,undefined);
  assert.deepEqual(task.project.understanding,understanding);assert.deepEqual(task.project.messages,messages);assert.equal(task.project.summaryHash,hash);assert.equal(task.rootLedger!.usage.modelCalls,1);assert.equal(calls,1);
  await assert.rejects(kernel.confirmProject(task.id,confirmed.revision,hash,access),/task_revision_conflict/);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(task.id,task.revision,hash,access));assert.equal(task.status,"completed");assert.equal(task.project.confirmation!.revision,task.revision);assert.equal(task.rootLedger!.usage.modelCalls,1);assert.equal(calls,1,"metadata changes and manual reconfirmation never dispatch a model");
});

test("Top-K project passages keep exact UTF-16/CRLF coordinates and manifest pages, not unmounted claim authority",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const text=Array.from({length:40},(_,index)=>`// section ${index} ${index===39?"任务回执":"other"} 😀\r\n${"code ".repeat(100)}\r\n\r\n`).join("");
  const file=path.join(directory,"Large.cs");await writeFile(file,text);let task=await kernel.createTask(input("project-top-k-task"),access);task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,file,access));let calls=0,expectedPage="";
  const runtime:CareerTaskRuntime={runtimeFingerprint:"one-project-runtime",reasoner:async(prompt)=>{calls++;const ctx=context(prompt);
    if(calls===1)return JSON.stringify({kind:"read",requests:[{grantId:task.project.grants[0]!.id,operation:"read",path:"Large.cs"}]});
    if(calls===2){assert.equal(ctx.context.evidence.length,6);assert.ok(ctx.retrieval.totalPassages>6);for(const e of ctx.context.evidence)assert.equal(e.excerpt,text.slice(e.startOffset,e.endOffset));const full=ctx.evidenceManifest.find((e:{startOffset:number;endOffset:number})=>e.startOffset===0&&e.endOffset===text.length);assert.ok(full);const fullId=ctx.recentToolResults.find((item:{operation?:string})=>item.operation==="read").evidenceIds[0];assert.ok(fullId);assert.ok(!ctx.citableEvidenceIds.includes(fullId));return reply(prompt,true,fullId);}
    if(calls===3){assert.ok(prompt.includes("unknown_evidence"),"unmounted full records cannot substantiate a claim");const full=ctx.evidenceManifest.find((e:{startOffset:number;endOffset:number})=>e.startOffset===0&&e.endOffset===text.length);expectedPage=text.slice(6000,6123);return JSON.stringify({kind:"read",requests:[{grantId:"evidence",operation:"read_evidence",path:full.handle,offset:6000,length:123}]});}
    const page=ctx.context.evidence.find((e:{startOffset:number;endOffset:number})=>e.startOffset===6000&&e.endOffset===6123);assert.equal(page?.excerpt,expectedPage);assert.ok(ctx.retrieval.requestedPageEvidenceIds.includes(page.id));return reply(prompt,true,page.id);
  }};
  await kernel.run(task.id,"start",command(task,"top-k-first-turn"),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,4);assert.ok(task.project.evidence.some(item=>item.excerpt===text));assert.ok(task.project.evidence.some(item=>item.excerpt===expectedPage));
  const raw=JSON.parse(await readFile(path.join(directory,"tasks",`${task.id}.json`),"utf8"));assert.ok(raw.recent.some((item:{output?:string})=>item.output?.includes("read_evidence")));
});

test("revocation retains the private full audit but excludes revoked excerpts and derived prose from later model input",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const marker="UNIQUE_REVOKED_SOURCE_FRAGMENT",file=path.join(directory,"Scope.cs");await writeFile(file,`class ${marker} {}`);let task=await kernel.createTask(input("project-revoke-task"),access);task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,file,access));const grant=task.project.grants[0]!.id;let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"one-project-runtime",reasoner:async(prompt)=>{calls++;if(calls===1)return JSON.stringify({kind:"read",requests:[{grantId:grant,operation:"read",path:"Scope.cs"}]});if(calls===2){const result=JSON.parse(reply(prompt));result.message=marker;return JSON.stringify(result);}assert.ok(!prompt.includes(marker));assert.ok(prompt.includes("本人纠正：仅接口排查"));return reply(prompt);}};
  await kernel.run(task.id,"start",command(task,"revoke-first-turn"),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);task=ProjectUnderstandingTaskSchema.parse(await kernel.revokeProjectGrant(task.id,task.revision,grant,access));assert.equal(task.project.understanding,undefined);assert.ok(task.project.evidence.some(item=>item.excerpt.includes(marker)));assert.ok(task.project.messages.some(message=>message.text===marker));
  await kernel.run(task.id,"start",command(task,"revoke-second-turn","本人纠正：仅接口排查"),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.usage.modelCalls,3);
});

test("clearing revoked excerpts excludes linked historical quotes and preserves unrelated context", async t => {
  const { directory, kernel } = await fixture();
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const file = path.join(directory, "Example.cs");
  const shortLine = "颜色7";
  const longestLine = "class ExampleReceiptFixture {}";
  const excerpt = [longestLine, shortLine, "class ExampleWindow {}"].join("\r\n");
  await writeFile(file, excerpt);
  let task = await kernel.createTask(input("project-clear-excerpts"), access);
  task = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id, task.revision, file, access));
  const grantId = task.project.grants[0]!.id;
  let calls = 0;
  let quotedMessageId = "";
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "clear-excerpts-fixture",
    reasoner: async prompt => {
      calls++;
      if (calls === 1) return JSON.stringify({ kind: "read", requests: [{ grantId, operation: "read", path: "Example.cs" }] });
      if (calls === 2) return reply(prompt, false);
      if (calls === 3) {
        quotedMessageId = context(prompt).context.messages.at(-1).id;
      }
      if (calls >= 5) {
        const current = context(prompt);
        const messages = current.context.messages as { id: string; text: string }[];
        assert.ok(messages.some(message => message.text === "只核对回执。"));
        assert.ok(messages.some(message => message.text === "继续整理本人说明。"));
        assert.match(messages.find(message => message.id === quotedMessageId)?.text ?? "", /本人负责核对回执/);
        assert.ok(!prompt.includes(longestLine));
        assert.ok(!prompt.includes(shortLine));
      }
      if (calls === 3 || calls === 5) return JSON.stringify({ kind: "read", requests: [{ grantId: "conversation", operation: "read", path: quotedMessageId }] });
      if (calls === 6) assert.ok(context(prompt).context.evidence.some((item: { path: string; excerpt: string }) => item.path === quotedMessageId && item.excerpt.includes("本人负责核对回执")));
      return reply(prompt);
    },
  };
  await kernel.run(task.id, "start", command(task, "clear-excerpts-first", "只核对回执。"), runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_answer", task.error);
  const answer = `本人负责核对回执。样例一：${shortLine}。样例二：${excerpt.replaceAll("\r\n", "\n")}`;
  await kernel.run(task.id, "answer", command(task, "clear-excerpts-answer", answer), runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_review", task.error);
  task = ProjectUnderstandingTaskSchema.parse(await kernel.revokeProjectGrant(task.id, task.revision, grantId, access, { purgeExcerpts: true }));
  assert.equal(task.project.evidence.find(item => item.grantId === grantId)?.excerpt, "");
  assert.equal(task.project.messages.find(item => item.id === quotedMessageId)?.text, answer, "the complete audit stays local");
  await kernel.run(task.id, "start", command(task, "clear-excerpts-continue", "继续整理本人说明。"), runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_review", task.error);
  assert.equal(calls, 6);
});

test("cleaning a grant of a revoked project preserves the terminal status", async t => {
  const { directory, kernel } = await fixture();
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const file = path.join(directory, "Cleanup.cs");
  await writeFile(file, "class CleanupFixture {}");
  let task = await kernel.createTask(input("revoked-project-cleanup"), access);
  task = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id, task.revision, file, access));
  const grant = task.project.grants[0]!.id;
  task = ProjectUnderstandingTaskSchema.parse(await kernel.stop(task.id, task.revision, true, access));
  assert.equal(task.status, "revoked");
  task = ProjectUnderstandingTaskSchema.parse(await kernel.revokeProjectGrant(task.id, task.revision, grant, access, { purgeExcerpts: true }));
  assert.equal(task.status, "revoked");
  assert.ok(task.project.grants[0]?.purgedAt);
  assert.equal((await read(kernel, task.id)).status, "revoked");
  assert.equal(task.usage.modelCalls, 0);
});

test("source changes before a send or confirmation pause instead of confirming stale implementation",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const file=path.join(directory,"Changed.cs");await writeFile(file,"class Before {}");let task=await kernel.createTask(input("project-changed-task"),access);task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,file,access));let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"one-project-runtime",reasoner:async(prompt)=>{calls++;if(calls===1)return JSON.stringify({kind:"read",requests:[{grantId:task.project.grants[0]!.id,operation:"read",path:"Changed.cs"}]});return reply(prompt);}};
  await kernel.run(task.id,"start",command(task,"changed-first-turn"),runtime,access);task=await settled(kernel,task.id);await writeFile(file,"class After {}");
  await assert.rejects(kernel.confirmProject(task.id,task.revision,task.project.summaryHash!,access),/source_changed_new_comparison_required/);task=await read(kernel,task.id);assert.equal(task.status,"paused");assert.equal(task.project.confirmation,undefined);assert.equal(task.project.understanding,undefined);const callsBefore=calls;
  await kernel.run(task.id,"resume",command(task,"changed-second-turn","重新核对"),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"paused");assert.equal(task.error,"source_changed_new_comparison_required");assert.equal(calls,callsBefore,"no model send with stale source");
});

test("manual stop fences late output; restart and explicit source update retain history and charges without replay",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-project-restart-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const entered=Promise.withResolvers<void>(),done=Promise.withResolvers<string>();t.after(async()=>{done.resolve("{}");await kernel.close();await rm(directory,{recursive:true,force:true});});let task=await kernel.createTask(input("project-restart-task"),access),calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"one-project-runtime",reasoner:async()=>{calls++;entered.resolve();return done.promise;}};
  await kernel.run(task.id,"start",command(task,"restart-first-turn"),runtime,access);await entered.promise;task=await read(kernel,task.id);task=ProjectUnderstandingTaskSchema.parse(await kernel.cancelProject(task.id,task.project.turnCount,access));done.resolve("late-full-output");await delay(20);task=await read(kernel,task.id);assert.equal(task.status,"paused");assert.equal(task.project.understanding,undefined);
  await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});task=await read(kernel,task.id);assert.equal(calls,1);assert.equal(task.usage.modelCalls,1);
  const previousFingerprint=task.sourceFingerprint;task=ProjectUnderstandingTaskSchema.parse(await kernel.updateProjectSource(task.id,task.revision,"本人更正后的完整原文。",access));assert.equal(task.status,"ready");assert.notEqual(task.sourceFingerprint,previousFingerprint);assert.equal(task.usage.modelCalls,1);assert.ok(task.project.messages.some(message=>message.text==="参与任务回执接口。"));
  const other=new AgentTaskKernel({ownerId:"another-owner",directory:path.join(directory,"other")});await assert.rejects(other.createTask({...input("cross-owner-child"),parentTaskId:task.id},access),/task_not_found/);await other.close();
});

test("incomplete and oversized project outputs stay complete, paused and private; reopening never retries",async t=>{
  const {directory,kernel}=await fixture();t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});let task=await kernel.createTask(input("project-incomplete-task"),access),calls=0;
  const partial="完整传输但结束标记为 length 的部分 JSON😀";await kernel.run(task.id,"start",command(task,"incomplete-first-turn"),{runtimeFingerprint:"one-project-runtime",reasoner:async()=>{calls++;return {text:partial,finishReason:"length"};}},access);task=await settled(kernel,task.id);assert.equal(task.status,"paused");assert.equal(task.partialOutput?.text,partial);assert.equal(task.project.understanding,undefined);assert.equal(calls,1);
  const overflow="完整超额输出😀".repeat(25000);let second=await kernel.createTask(input("project-overflow-task"),access);await kernel.run(second.id,"start",command(second,"overflow-first-turn"),{runtimeFingerprint:"one-project-runtime",reasoner:async()=>{calls++;return overflow;}},access);second=await settled(kernel,second.id);assert.equal(second.error,"decision_output_budget");assert.equal(second.project.understanding,undefined);assert.equal(second.outputArtifacts?.length,1);assert.equal((await kernel.readOutput(second.id,second.outputArtifacts![0]!.id)).text,overflow);assert.equal((await read(kernel,second.id)).usage.modelCalls,1);assert.equal(calls,2);
});

test("refinement consumes confirmed kernel context only while its exact revision and source authority stay valid",async t=>{
  const {directory,kernel}=await fixture(),entered=Promise.withResolvers<void>(),done=Promise.withResolvers<string>();t.after(async()=>{done.resolve("{}");await kernel.close();await rm(directory,{recursive:true,force:true});});
  let project=await kernel.createTask(input("project-refinement-context"),access);const runtime:CareerTaskRuntime={runtimeFingerprint:"one-project-runtime",reasoner:async prompt=>reply(prompt)};
  await kernel.run(project.id,"start",command(project,"context-first-turn"),runtime,access);project=await settled(kernel,project.id);project=ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(project.id,project.revision,project.project.summaryHash!,access));
  const context={sessionId:project.id,revision:project.revision,summaryHash:project.project.summaryHash!,understanding:project.project.understanding!},source={targetRef:{kind:"profile_headline" as const,locale:"zh" as const},text:"参与任务回执接口。",label:"合成原文"};
  let refine=await kernel.createTask({kind:"experience_refine",parentTaskId:project.id,workspaceKey:"synthetic-refine-child",objective:"只核对本人动作",refinement:{source,projectContext:context},conversation:{messages:[{id:"supp-1",role:"user",content:""}]},runtimeBinding:binding,consent:true,supplementConfirmed:true,idempotencyKey:"project-refine-child"},access);
  const raw=JSON.stringify({questions:["本人做了哪一步？"],rationale:"缺事实先问。",evidenceQuotes:[]});
  await kernel.run(refine.id,"start",{expectedRevision:refine.revision,sourceFingerprint:refine.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"one-project-runtime",reasoner:async()=>{entered.resolve();return done.promise;}},access);await entered.promise;
  await kernel.updateProjectSource(project.id,project.revision,"本人明确更正了项目原文。",access);done.resolve(raw);
  for(let i=0;i<200;i++){const task=await kernel.readTask(refine.id);assert.equal(task.kind,"experience_refine");if(task.kind==="experience_refine")refine=task;if(refine.status!=="running")break;await delay(5);}
  assert.equal(refine.status,"paused");assert.equal(refine.error,"project_context_changed");assert.equal(refine.refinementReply,undefined);assert.equal(refine.usage.modelCalls,1);assert.equal(refine.rootLedger!.usage.modelCalls,2);
  const stored=JSON.parse(await readFile(path.join(directory,"tasks",`${refine.id}.json`),"utf8"));assert.ok(stored.recent.some((item:{output?:string})=>item.output===raw),"late authority rejection never discards the complete transport output");
});

test("warehouse project retrieves citable history, keeps inferences and unknowns distinct, and retires replaced sources across restart", async t => {
  const golden: { id: string; query: string; sources: { id: string; text: string }[]; expectedFacts: { sourceId: string; quote: string }[]; expectedInterpretation: string; expectedProductionBenefit: string } =
    JSON.parse(await readFile(new URL("../../../evals/resume-quality/gold/warehouse-replay-v1.json", import.meta.url), "utf8"));
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-warehouse-memory-"));
  const options = { ownerId: "synthetic-warehouse-owner", directory: path.join(directory, "tasks") };
  const materials = path.join(directory, "notes");
  await mkdir(materials);
  for (const source of golden.sources) await writeFile(path.join(materials, source.id + ".md"), "历史项目材料\n" + source.text);
  let kernel = new AgentTaskKernel(options);
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const priorText = "仓储早期草稿：将投产写进了本人职责。";
  const correctedText = "我只核对了仓储联调记录，未提供上线收益。";
  const independentAnswer = "我保留了联调用例的编号。";
  const base = input("warehouse-knowledge-fixture");
  let task = await kernel.createTask({ ...base, objective: golden.query,
    project: { projectKey: "warehouse", label: "仓储项目", sourceText: priorText },
    budget: { maxModelCalls: 8, maxToolCalls: 40, maxActiveMs: 60000 } }, access);
  task = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id, task.revision, materials, access));
  const initialMessageId = task.project.messages[0]!.id;
  const initialRevision = task.revision;
  const receipts: { paths: string[]; ids: string[] }[] = [];
  type Excerpt = ProjectUnderstandingTask["project"]["evidence"][number];
  const reviewed = (prompt: string) => {
    const ctx = context(prompt);
    const facts = golden.expectedFacts.map(expected => {
      const file = expected.sourceId + ".md";
      const source: Excerpt | undefined = ctx.context.evidence.find((item: Excerpt) => item.path === file && item.excerpt === expected.quote);
      assert.ok(source, file); assert.ok(ctx.citableEvidenceIds.includes(source.id));
      assert.equal(source.startLine, 2); assert.equal(source.endLine, 2);
      assert.equal(source.excerpt, ("历史项目材料\n" + expected.quote).slice(source.startOffset, source.endOffset));
      return { id: expected.sourceId, text: "材料记录：" + source.excerpt, kind: "documentation", evidenceIds: [source.id] };
    });
    receipts.push({ paths: facts.map(fact => fact.id), ids: facts.map(fact => fact.evidenceIds[0]!) });
    return { kind: "reply", message: "请核对仓储项目资料。", readyForConfirmation: true,
      understanding: { summary: "材料记录了去重和 Redis 回放。", terms: [], boundaries: ["联调记录的适用范围是测试环境。"],
        claims: [...facts, { id: "interpretation", kind: "inference", text: "按编号去重可能避免重复处理。", evidenceIds: [facts[0]!.evidenceIds[0]!] },
          { id: "production", kind: "unknown", text: "上线收益未知。", evidenceIds: [] }], unknowns: ["上线收益"] } };
  };
  let calls = 0;
  const runtime: CareerTaskRuntime = { runtimeFingerprint: "synthetic-warehouse-runtime", reasoner: async prompt => {
    if (++calls === 1) return JSON.stringify({ kind: "read", requests: golden.sources.map(source => ({
      grantId: task.project.grants[0]!.id, operation: "read", path: source.id + ".md", startLine: 2, endLine: 2 })) });
    return JSON.stringify(reviewed(prompt));
  } };
  await kernel.run(task.id, "start", command(task, "warehouse-first-turn", independentAnswer), runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_review", task.error);
  assert.deepEqual(task.project.understanding!.claims.map(claim => claim.kind), ["documentation", "documentation", golden.expectedInterpretation, golden.expectedProductionBenefit]);
  task = ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(task.id, task.revision, task.project.summaryHash!, access));
  const confirmed = task.project.confirmation!;
  await kernel.close(); kernel = new AgentTaskKernel(options);
  task = await read(kernel, task.id);
  assert.deepEqual(task.project.confirmation, confirmed);
  const other = new AgentTaskKernel({ ownerId: "synthetic-other", directory: path.join(directory, "other") });
  try { await assert.rejects(other.readTask(task.id), /task_not_found/); } finally { await other.close(); }
  await assert.rejects(kernel.updateProjectSource(task.id, initialRevision, correctedText, access), /task_revision_conflict/);
  task = ProjectUnderstandingTaskSchema.parse(await kernel.updateProjectSource(task.id, task.revision, correctedText, access));
  assert.equal(task.project.confirmation, undefined);
  assert.equal(task.project.messages.at(-1)?.supersedesSourceId, initialMessageId);
  assert.equal(task.project.messages[0]?.text, priorText);
  await kernel.close(); kernel = new AgentTaskKernel(options);
  let correctionCalls = 0;
  await kernel.run(task.id, "start", command(task, "warehouse-corrected-turn"), { ...runtime, reasoner: async prompt => {
    correctionCalls++;
    const ctx = context(prompt);
    assert.ok(!ctx.context.messages.some((message: { id: string }) => message.id === initialMessageId));
    assert.ok(!prompt.includes(priorText)); assert.ok(prompt.includes(correctedText)); assert.ok(prompt.includes(independentAnswer));
    const reply = reviewed(prompt);
    if (correctionCalls === 1) reply.understanding.claims.push({ id: "stale", kind: "user", text: "引用旧版个人表述", evidenceIds: [initialMessageId] });
    return JSON.stringify(reply);
  } }, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_review", task.error);
  assert.equal(correctionCalls, 2);
  assert.ok(task.events.some(event => event.detail.includes("unknown_evidence")));
  assert.deepEqual(receipts.at(0), receipts.at(-1), "unchanged source citations survive a correction and restart");
  t.diagnostic(JSON.stringify({
    golden: golden.id, model: "scripted", taskKind: task.kind, query: golden.query,
    claims: task.project.understanding!.claims.map(claim => ({
      text: claim.text, kind: claim.kind, sources: claim.evidenceIds.map(id => {
        const evidence = task.project.evidence.find(item => item.id === id)!;
        return { path: evidence.path, sha256: evidence.hash, lines: [evidence.startLine, evidence.endLine], quote: evidence.excerpt };
      }),
    })),
    correction: { supersedes: task.project.messages.find(message => message.supersedesSourceId)?.supersedesSourceId,
      rejectedOldReference: task.events.some(event => event.detail.includes("unknown_evidence")), attempts: correctionCalls, confirmation: task.project.phase },
  }));
});

test("a repeated read of the same evidence switches the project model to the reply schema and fences further tool reads", async t => {
  const { directory, kernel } = await fixture();
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  let task = await kernel.createTask(input("project-read-progress"), access);
  const file = path.join(directory, "history.md");
  await writeFile(file, "仓储项目联调记录。");
  task = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id, task.revision, file, access));
  const readRequest = JSON.stringify({ kind: "read", requests: [{ grantId: task.project.grants[0]!.id, operation: "read", path: "history.md" }] });
  let calls = 0;
  const runtime: CareerTaskRuntime = { runtimeFingerprint: "project-repeat-fixture", reasoner: async (prompt, _signal, phase, _images, _source, mode) => {
    const schema = careerTaskProtocol(phase, undefined, mode).schema;
    calls++;
    if (calls <= 2) {
      assert.ok(schema.safeParse(JSON.parse(readRequest)).success);
      const page = {kind:"read",requests:[{grantId:"evidence",operation:"read_evidence",path:"ref_synthetic",offset:0,length:20}]};
      assert.equal(schema.safeParse(page).success,calls===2,"paging becomes available only after material has a manifest");
      return readRequest;
    }
    assert.ok(prompt.includes("SYNTHESIS_ONLY"));
    assert.ok(!prompt.includes("stable-id"),"the final reply does not receive an example claim to copy");
    assert.equal(schema.safeParse(JSON.parse(readRequest)).success, false);
    const inventedCitation = JSON.parse(reply(prompt));
    inventedCitation.understanding.claims[0].evidenceIds = ["ev_unmounted"];
    assert.equal(schema.safeParse(inventedCitation).success, false);
    assert.ok(schema.safeParse(JSON.parse(reply(prompt))).success);
    if (calls === 3) return readRequest;
    return reply(prompt);
  } };
  await kernel.run(task.id, "start", command(task, "project-repeat-turn"), runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_review", task.error);
  assert.equal(calls, 4);
  assert.ok(task.events.some(event => event.detail.includes("project_synthesis_required")));
  assert.equal(task.events.filter(event => event.kind === "tool_result" && event.detail.startsWith("project read:")).length, 1);
  assert.equal(task.events.filter(event => event.kind === "decision" && event.detail.includes("复用本轮已提交")).length, 1);
});

test("the final reserved model call can report unknowns without spending tools on unreadable future results", async t => {
  const { directory, kernel } = await fixture();
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const base = input("project-last-call");
  let task = await kernel.createTask({ ...base, budget: { maxModelCalls: 1, maxToolCalls: 8, maxActiveMs: 60_000 } }, access);
  await kernel.run(task.id, "start", command(task, "last-project-turn"), { runtimeFingerprint: "synthetic-one-call", reasoner: async (prompt, _signal, phase, _images, _source, mode) => {
    assert.ok(prompt.includes("SYNTHESIS_ONLY"));
    assert.equal(careerTaskProtocol(phase, undefined, mode).name, "agent_project_understanding_reply");
    return reply(prompt);
  } }, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_review", task.error);
  assert.equal(task.usage.toolCalls, 0);
  assert.deepEqual(task.project.understanding?.unknowns, ["上线情况未确认"]);
});

test("explicit quotation review visits remaining files, keeps confirmed history and adopts only verified source spans", async t => {
  const {directory,kernel}=await fixture();
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const notes=path.join(directory,"notes"); await mkdir(notes);
  await writeFile(path.join(notes,"one.md"),"项目说明\r\n仅在联调环境验证。\r\n");
  await writeFile(path.join(notes,"two.md"),"测试说明\n使用本机记录回放。\n");
  let task=await kernel.createTask({...input("quote-existing-history"),budget:{maxModelCalls:9,maxToolCalls:40,maxActiveMs:60000}},access);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,notes,access));
  const fingerprint="quote-history-model";
  await kernel.run(task.id,"start",command(task,"old-project-turn"),{runtimeFingerprint:fingerprint,reasoner:async prompt=>reply(prompt)},access);
  task=await settled(kernel,task.id);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(task.id,task.revision,task.project.summaryHash!,access));
  const old=structuredClone(task.project.understanding!);
  let calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:fingerprint,reasoner:async(prompt,_signal,_phase,_images,_source,mode)=>{
    calls++;
    if(calls<=2){
      assert.equal(mode?.mode,"project_quote_sources");
      const pending=mode!.files as string[];
      assert.deepEqual(pending,calls===1?["one.md","two.md"]:["two.md"]);
      return JSON.stringify({kind:"read",requests:[{operation:"read",path:pending[0],grantId:task.project.grants[0]!.id}]});
    }
    assert.equal(mode?.mode,"project_quote_review");
    const {material}=JSON.parse(prompt.split("\n\n").at(-1)!);
    const selected=material.filter((row:{line:number})=>row.line===2).map((row:{id:string})=>row.id);
    assert.equal(selected.length,2);
    return JSON.stringify({kind:"quote_review",facts:selected,inferences:[{text:calls===3?"能否复用记录？":"这种方法可能用于复用已有的测试记录。",basis:[selected[0]]}],unknowns:["是否已投产？"]});
  }};
  await kernel.run(task.id,"resume",command(task,"read-historical-notes","请逐字引用 one.md、two.md 的联调和回放记录。"),runtime,access);
  task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_review",task.error);
  assert.equal(calls,4);
  assert.equal(task.project.confirmation,undefined);
  assert.equal(task.project.understanding!.summary,old.summary);
  assert.ok(task.project.understanding!.claims.some(claim=>claim.id===old.claims[0]!.id&&claim.text===old.claims[0]!.text));
  const quoted=task.project.understanding!.claims.filter(claim=>claim.kind==="documentation");
  assert.deepEqual(new Set(quoted.map(claim=>claim.text)),new Set(["仅在联调环境验证。","使用本机记录回放。"]));
  for(const claim of quoted){
    const evidence=task.project.evidence.find(item=>item.id===claim.evidenceIds[0])!;
    assert.equal(evidence.excerpt,claim.text); assert.equal(evidence.startLine,2);
  }
  assert.ok(task.project.understanding!.claims.some(claim=>claim.kind==="unknown"&&claim.text.includes("无法确认")));
  assert.ok(task.events.some(event=>event.detail.includes("project_quote_inference_requires_statement")));
});

for (const change of ["replace","revoke"] as const) test(`quote selections lose authority if the cited source changes during dispatch (${change})`, async t=>{
  const {directory,kernel}=await fixture();
  const release=Promise.withResolvers<void>(), entered=Promise.withResolvers<void>();
  t.after(async()=>{release.resolve();await kernel.close();await rm(directory,{recursive:true,force:true});});
  const file=path.join(directory,"audit.md"); await writeFile(file,"仅在联调环境复测。");
  let task=await kernel.createTask(input("quote-lease-"+change),access);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,file,access));
  const runtime:CareerTaskRuntime={runtimeFingerprint:"quote-race",reasoner:async(prompt,_signal,_phase,_images,_source,mode)=>{
    if(mode?.mode==="project_quote_sources")return JSON.stringify({kind:"read",requests:[{operation:"read",path:"audit.md",grantId:task.project.grants[0]!.id}]});
    const {material}=JSON.parse(prompt.split("\n\n").at(-1)!);
    entered.resolve(); await release.promise;
    return JSON.stringify({kind:"quote_review",facts:[material[0].id],inferences:[],unknowns:[]});
  }};
  await kernel.run(task.id,"start",command(task,"quote-race-turn","请逐字引用 audit.md 的记录。"),runtime,access);
  await entered.promise;
  task=await read(kernel,task.id);
  if(change==="replace")await writeFile(file,"来源发生变化。");
  else await kernel.revokeProjectGrant(task.id,task.revision,task.project.grants[0]!.id,access);
  release.resolve();
  task=await settled(kernel,task.id);
  assert.equal(task.project.understanding,undefined);
  if(change==="replace") {
    assert.equal(task.status,"paused"); assert.equal(task.error,"source_changed_new_comparison_required");
    const state=JSON.parse(await readFile(path.join(directory,"tasks",task.id+".json"),"utf8"));
    assert.ok(state.recent.some((row:{kind?:string;check?:string;result?:{error?:{code:string}}})=>row.kind==="project_verification_result"&&row.check==="selected_quote"&&row.result?.error?.code==="source_changed_new_comparison_required"));
  }
  else assert.ok(task.project.grants[0]!.revokedAt);
});

test("quote review can cite every explicitly requested file beyond the general retrieval limit", async t=>{
  const {directory,kernel}=await fixture();
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const notes=path.join(directory,"notes");await mkdir(notes);
  const names=Array.from({length:8},(_,index)=>`note-${index+1}.md`);
  const texts=names.map((_,index)=>`合成测试记录编号 ${index+1} 已核对。`);
  await Promise.all(names.map((name,index)=>writeFile(path.join(notes,name),texts[index]!)));
  let task=await kernel.createTask({...input("quote-eight-files"),budget:{maxModelCalls:4,maxToolCalls:40,maxActiveMs:60000}},access);
  task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,notes,access));
  const grantId=task.project.grants[0]!.id;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"eight-files-model",reasoner:async(prompt,_signal,_phase,_images,_source,mode)=>{
    if(mode?.mode==="project_quote_sources")return JSON.stringify({kind:"read",requests:names.map(path=>({operation:"read",path,grantId}))});
    assert.equal(mode?.mode,"project_quote_review");
    const {material,unavailable}=JSON.parse(prompt.split("\n\n").at(-1)!);
    assert.deepEqual(unavailable,[]);
    assert.deepEqual(new Set(material.map((row:{file:string})=>row.file)),new Set(names));
    return JSON.stringify({kind:"quote_review",facts:material.map((row:{id:string})=>row.id),inferences:[],unknowns:[]});
  }};
  await kernel.run(task.id,"start",command(task,"eight-quote-turn",`请逐字引用 ${names.join("、")} 的每份测试记录。`),runtime,access);
  task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_review",task.error);
  const claims=task.project.understanding!.claims;
  assert.deepEqual(new Set(claims.map(claim=>claim.text)),new Set(texts));
  for(const claim of claims){
    const cite=task.project.evidence.find(item=>item.id===claim.evidenceIds[0]);
    assert.ok(cite&&cite.excerpt===claim.text&&cite.grantId===grantId&&names.includes(cite.path));
  }
  task=ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(task.id,task.revision,task.project.summaryHash!,access));
  assert.equal(task.status,"completed");
  const saved=JSON.parse(await readFile(path.join(directory,"tasks",task.id+".json"),"utf8"));
  const outcomes=saved.recent.filter((row:{call?:number;result?:unknown})=>row.call!==undefined&&row.result!==undefined);
  assert.deepEqual(outcomes.map((row:{call:number})=>row.call),Array.from({length:task.usage.toolCalls},(_,index)=>index+1));
  assert.equal(task.usage.toolCalls,32);
  assert.equal(outcomes.filter((row:{check?:string})=>row.check==="human_confirmation").length,8);
  assert.ok(outcomes.every((row:{result:{error?:unknown}})=>!row.result.error));
});

test("two projects with the same label and filename keep their grants and citations independent across restart", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-project-label-isolation-"));
  const options = { ownerId: "synthetic-owner", directory: path.join(directory, "tasks") };
  let kernel = new AgentTaskKernel(options);
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });

  const sameLabel = "合成协调项目";
  const files = ["alpha", "beta"].map(name => path.join(directory, name, "Task.cs"));
  const texts = ["class Task { void ReceiptAlpha() {} }\n", "class Task { void ReceiptBeta() {} }\n"];
  for (const [index, file] of files.entries()) {
    await mkdir(path.dirname(file));
    await writeFile(file, texts[index]!);
  }
  const create = async (index: number) => {
    const projectKey = `independent-project-${index}`;
    const task = await kernel.createTask({ ...input(projectKey), project: { projectKey, label: sameLabel, sourceText: "参与任务回执接口。" } }, access);
    return ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id, task.revision, files[index]!, access));
  };
  const readRequest = (grantId: string) => JSON.stringify({ kind: "read", requests: [{ grantId, operation: "read", path: "Task.cs" }] });
  let first = await create(0), second = await create(1);
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.sourceFingerprint, second.sourceFingerprint);
  let calls = 0;
  await kernel.run(first.id, "start", command(first, "same-label-first"), {
    runtimeFingerprint: "same-label-isolation",
    reasoner: async prompt => {
      if (++calls === 1) return readRequest(first.project.grants[0]!.id);
      const item = context(prompt).context.evidence[0];
      assert.equal(item.excerpt, texts[0]);
      assert.ok(!prompt.includes(texts[1]!));
      return reply(prompt, true, item.id);
    },
  }, access);
  first = await settled(kernel, first.id);
  assert.equal(first.status, "awaiting_review", first.error);
  first = ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(first.id, first.revision, first.project.summaryHash!, access));
  const foreignGrant = first.project.grants[0]!.id, foreignEvidence = first.project.evidence[0]!.id;

  calls = 0;
  await kernel.run(second.id, "start", command(second, "same-label-second"), {
    runtimeFingerprint: "same-label-isolation",
    reasoner: async prompt => {
      assert.ok(!prompt.includes(texts[0]!));
      switch (++calls) {
        case 1: return readRequest(foreignGrant);
        case 2:
          assert.ok(prompt.includes("grant_unavailable"));
          return readRequest(second.project.grants[0]!.id);
        case 3: return reply(prompt, true, foreignEvidence);
        default: {
          const ctx = context(prompt);
          assert.ok(!ctx.citableEvidenceIds.includes(foreignEvidence));
          assert.ok(prompt.includes("unknown_evidence"));
          const item = ctx.context.evidence[0];
          assert.equal(item.excerpt, texts[1]);
          return reply(prompt, true, item.id);
        }
      }
    },
  }, access);
  second = await settled(kernel, second.id);
  assert.equal(second.status, "awaiting_review", second.error);
  assert.equal(calls, 4);
  assert.equal(second.events.filter(event=>event.kind==="tool_call"&&event.detail==="project read: Task.cs").length,1,"foreign grant is rejected as a model decision before a tool dispatch");
  second = ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(second.id, second.revision, second.project.summaryHash!, access));
  await kernel.close();
  kernel = new AgentTaskKernel(options);
  for (const [index, task] of [first, second].entries()) {
    const saved = await read(kernel, task.id);
    assert.equal(saved.status, "completed");
    assert.equal(saved.project.label, sameLabel);
    assert.deepEqual(saved.project.evidence.map(item => item.excerpt), [texts[index]]);
    assert.deepEqual(saved.project.understanding!.claims[0]!.evidenceIds, [saved.project.evidence[0]!.id]);
    assert.equal(saved.project.summaryHash, task.project.summaryHash);
  }
});
