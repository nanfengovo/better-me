import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import { mkdtemp,rm,writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { ExperienceRefineTaskCreateSchema,ProjectUnderstandingTaskSchema,careerRuntimeBinding,type ExperienceRefineTask,type ExperienceRefineTaskCreate } from "@better-me/agent-contracts";
import { AgentTaskKernel,type CareerTaskRuntime } from "../src/kernel/service.js";
import { readPrivateJson } from "../src/identity/private-json.js";
import { recordProviderObservation } from "../src/tasks/provider-observation.js";

/** Telemetry stays content-free. Owner-visible digests are checked separately. */
const telemetry = (trace: unknown) => { const { digest: _d, memory: _m, compaction: _c, ...rest } = (trace ?? {}) as Record<string, unknown>; return rest; };
const digestSecrets = /apiKey|sourceFingerprint|providerObservation|providerCallOrdinal|Authorization|Bearer /u;


const access={session:"synthetic-refine-session",valid:async()=>true};
const source={targetRef:{kind:"claim_text" as const,experienceId:"synthetic-exp",claimId:"synthetic-claim",locale:"zh" as const},text:"参与设备联调。",label:"合成经历"};
const input=(key="synthetic-refine-task"):ExperienceRefineTaskCreate=>({kind:"experience_refine",workspaceKey:"synthetic-writing",objective:"只打磨当前字段，不编造。",refinement:{source},
  conversation:{messages:[{id:"supp-1",role:"user",content:""}]},consent:true,supplementConfirmed:true,idempotencyKey:key,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),budget:{maxModelCalls:4,maxToolCalls:4,maxActiveMs:60000}});
const command=(t:Pick<ExperienceRefineTask,"revision"|"sourceFingerprint"|"runtimeBinding">)=>({expectedRevision:t.revision,sourceFingerprint:t.sourceFingerprint,runtimeBinding:t.runtimeBinding,consent:true as const});
async function read(kernel:AgentTaskKernel,id:string){const task=await kernel.readTask(id);assert.equal(task.kind,"experience_refine");return task as ExperienceRefineTask;}
async function settled(kernel:AgentTaskKernel,id:string){for(let i=0;i<300;i++){const task=await read(kernel,id);if(task.status!=="running")return task;await delay(5);}throw Error("refine did not settle");}
const json=(proposedText?:string,evidenceQuotes:string[]=[])=>JSON.stringify({questions:proposedText?[]:["你本人具体做了哪一步？"],rationale:"按本人材料核对。",evidenceQuotes,...(proposedText?{proposedText}:{})});

test("experience_refine has a frozen exact source and explicit supplement consent, no fake JD or write grants",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-refine-contract-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const data=input(),task=await kernel.createTask(data,access);assert.equal(task.kind,"experience_refine");assert.equal(task.usage.modelCalls,0);assert.ok(!("job" in task));assert.ok(!("resume" in task));
  assert.equal((await kernel.createTask(data,access)).id,task.id);assert.deepEqual(await kernel.list(),[]);
  assert.equal(ExperienceRefineTaskCreateSchema.safeParse({...data,supplementConfirmed:false}).success,false);
  assert.equal(ExperienceRefineTaskCreateSchema.safeParse({...data,refinement:{source:{...source,quote:{exact:"不存在",prefix:"",suffix:"",start:0,end:3}}}}).success,false);
  await assert.rejects(kernel.fact(task.id,task.revision,"not allowed",[],access),/task_kind_not_supported_by_operation/);
});

test("questions, confirmed corrections and fact/JSON repairs share the same counted task and complete history",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-refine-turns-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=await kernel.createTask(input(),access),calls=0;const supplement="本人按任务编号关联日志，定位设备回执问题。",invalid=json("降低错误率80%",[source.text]);
  const runtime:CareerTaskRuntime={runtimeFingerprint:"same-refine-runtime",reasoner:async(prompt,_signal,phase)=>{assert.equal(phase,"experience_refine");calls++;
    if(calls===1)return json("未确认也不能采纳的候选",[source.text]);
    assert.ok(prompt.includes(supplement));if(calls===2){
      const observed={text:invalid,finishReason:"stop"};recordProviderObservation(observed,{wallMs:35,inputTokens:180,outputTokens:30});return observed;
    }
    assert.ok(prompt.includes("invalid_experience_reply"));assert.ok(prompt.includes("80%"));assert.doesNotMatch(prompt,/"providerObservation"|"providerCallOrdinal"|"observedWallMs"/);
    return {text:json("按任务编号关联日志，定位设备回执问题。",[supplement]),finishReason:"stop"};}};
  await kernel.run(task.id,"start",command(task),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_answer",task.error);assert.equal(task.refinementReply?.proposedText,undefined);assert.ok(task.refinementReply?.questions.length);
  await assert.rejects(kernel.run(task.id,"answer",{...command(task),message:{id:"supp-2",role:"user",content:supplement}},runtime,access),/confirmed_supplement_required/);
  await kernel.run(task.id,"answer",{...command(task),supplementConfirmed:true,message:{id:"supp-2",role:"user",content:supplement}},runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.usage.modelCalls,3);assert.equal(task.usage.toolCalls,0);assert.equal(task.turn,2);assert.equal(task.conversation.messages.length,4);assert.equal(task.refinementReply?.proposedText,"按任务编号关联日志，定位设备回执问题。");
  const stored=await readPrivateJson(path.join(directory,`${task.id}.json`)) as {recent:{output?:string;providerObservation?:unknown;providerCallOrdinal?:number}[]};
  const rejected=stored.recent.find(item=>item.output===invalid);assert.deepEqual(rejected?.providerObservation,{wallMs:35,inputTokens:180,outputTokens:30});assert.equal(rejected?.providerCallOrdinal,2);
  const sends = task.events.filter(item => item.kind === "model");
  assert.deepEqual(sends.map(item => item.trace?.turn), [1, 2, 2]);
  assert.deepEqual(sends.map(item => item.trace?.attempt), [1, 1, 2]);
  const receipt = task.events.find(item => item.trace?.resultOf === sends[1]!.sequence)!;
  assert.equal(receipt.trace?.phase, "experience_refine");
  assert.equal(receipt.trace?.inputTokens, 180);
  assert.equal(receipt.trace?.outputTokens, 30);
  const context = sends[1]!.trace?.context ?? receipt.trace?.context;
  assert.ok(context?.parts.some(item => item.kind === "resume" && item.afterBytes > 0));
  assert.doesNotMatch(JSON.stringify(task.events.map(item => telemetry(item.trace))), /设备联调|任务编号|80%|synthetic-claim/);
  assert.doesNotMatch(JSON.stringify(task.events.map(item => item.trace)), digestSecrets);
  await assert.rejects(kernel.run(task.id,"answer",{...command(task),sourceFingerprint:"changed",supplementConfirmed:true,message:{id:"supp-3",role:"user",content:"新补充"}},runtime,access),/source_changed_new_comparison_required/);assert.equal(calls,3);
});

test("refinement needs enough shared tool budget for both sides of a confirmed project recheck", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-refine-project-budget-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory: path.join(directory, "tasks") });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const file = path.join(directory, "Task.cs"), runtimeBinding = input().runtimeBinding;
  await writeFile(file, "class Task { void Receipt() {} }\n");
  let project = await kernel.createTask({ kind: "project_understanding", workspaceKey: "synthetic-project", objective: "核对回执源码",
    project: { projectKey: "fixture-project", label: "合成项目", sourceText: "参与回执测试。" }, runtimeBinding, consent: true,
    idempotencyKey: "refine-project-budget", budget: { maxModelCalls: 5, maxToolCalls: 4, maxActiveMs: 60000 } }, access);
  project = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(project.id, project.revision, file, access));
  const grantId = project.project.grants[0]!.id, runtimeFingerprint = "same-refine-runtime";
  let calls = 0;
  await kernel.run(project.id, "start", { ...command(project), projectTurn: { expectedRevision: project.revision,
    idempotencyKey: "collect-fixture-project", answer: "", selectedOptionIds: [], consentToSend: true } }, {
    runtimeFingerprint, reasoner: async prompt => {
      if (++calls === 1) return JSON.stringify({ kind: "read", requests: [{ grantId, operation: "read", path: "Task.cs" }] });
      const { context } = JSON.parse(prompt.split("\n\n").find(part => part.startsWith('{"project":'))!);
      return JSON.stringify({ kind: "reply", message: "请核对合成项目。", readyForConfirmation: true,
        understanding: { summary: "源码包含回执入口。", terms: [], boundaries: [], unknowns: [],
          claims: [{ id: "receipt", kind: "source", text: "源码包含回执入口。", evidenceIds: [context.evidence[0].id] }] } });
    },
  }, access);
  for (let i = 0; i < 300; i++) {
    project = ProjectUnderstandingTaskSchema.parse(await kernel.readTask(project.id));
    if (project.status !== "running") break;
    await delay(5);
  }
  assert.equal(project.status, "awaiting_review", project.error);
  project = ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(project.id, project.revision, project.project.summaryHash!, access));
  assert.equal(project.usage.toolCalls, 3);

  const refine = await kernel.createTask({ ...input("refine-with-insufficient-tools"), budget: undefined, parentTaskId: project.id,
    refinement: { source, projectContext: { sessionId: project.id, revision: project.revision,
      summaryHash: project.project.summaryHash!, understanding: project.project.understanding! } } }, access);
  let modelCalls = 0;
  const refinementRuntime = { runtimeFingerprint, reasoner: async () => { modelCalls++; return json(); } };
  await kernel.run(refine.id, "start", command(refine), refinementRuntime, access);
  const stopped = await settled(kernel, refine.id);
  assert.equal(stopped.status, "budget_exhausted");
  assert.equal(stopped.error, "tool_call_budget");
  assert.equal(modelCalls, 0);
  assert.equal(stopped.usage.modelCalls, 0);
  assert.equal(stopped.usage.toolCalls, 0);
  assert.equal(stopped.rootLedger!.usage.toolCalls, 3);

  const exact = await kernel.createTask({ ...input("refine-with-exact-tool-budget"), refinement: refine.refinement,
    budget: { maxModelCalls: 4, maxToolCalls: 2, maxActiveMs: 60000 } }, access);
  await kernel.run(exact.id, "start", command(exact), refinementRuntime, access);
  const verified = await settled(kernel, exact.id);
  assert.equal(verified.status, "awaiting_answer", verified.error);
  assert.equal(modelCalls, 1);
  assert.equal(verified.usage.toolCalls, 2);
});

test("length-limited output stays paused across restart; explicit resume retains usage and original full output",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-refine-restart-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=await kernel.createTask(input(),access),calls=0;const output=json();
  const runtime:CareerTaskRuntime={runtimeFingerprint:"same-refine-runtime",reasoner:async()=>{calls++;return {text:output,finishReason:calls===1?"length":"stop"};}};
  await kernel.run(task.id,"start",command(task),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"paused");assert.equal(task.partialOutput?.text,output);assert.equal(task.refinementReply,undefined);
  await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});task=await read(kernel,task.id);assert.equal(calls,1);assert.equal(task.usage.modelCalls,1);
  await kernel.run(task.id,"resume",command(task),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_answer",task.error);assert.equal(task.usage.modelCalls,2);assert.equal(calls,2);
});

test("explicit pause fences late refinement output without discarding source or refunding a model call",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-refine-pause-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const entered=Promise.withResolvers<void>(),done=Promise.withResolvers<string>();
  t.after(async()=>{done.resolve(json());await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=await kernel.createTask(input(),access);await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"same-refine-runtime",reasoner:async()=>{entered.resolve();return done.promise;}},access);
  await entered.promise;task=await read(kernel,task.id);await kernel.stop(task.id,task.revision,false,access);done.resolve(json());await delay(20);task=await read(kernel,task.id);
  assert.equal(task.status,"paused");assert.equal(task.refinementReply,undefined);assert.equal(task.conversation.messages.length,1);assert.equal(task.usage.modelCalls,1);assert.equal(task.refinement.source.text,source.text);
});
