import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import { StudioArtifactStore } from "../src/career-studio/storage.js";
import { mkdtemp,realpath,rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { careerRuntimeBinding,MockInterviewTaskSchema,mockInterviewMode,type MockInterviewTask,type MockInterviewTaskCreate,type JdMatchTask } from "@better-me/agent-contracts";
import { digest } from "../src/tasks/evidence.js";
import { interviewPrompt,interviewReceiptText } from "../src/kernel/mock-interview.js";
import { AgentTaskKernel,type CareerTaskRuntime } from "../src/kernel/service.js";
import { readPrivateJson } from "../src/identity/private-json.js";
import { recordProviderObservation } from "../src/tasks/provider-observation.js";

const access={session:"synthetic-interview",valid:async()=>true},binding=careerRuntimeBinding({kind:"native",runtimeId:"codex"});
const focus={question:"请说明接口异常重试的测试边界？",gapItem:"接口异常重试",corePoints:["本人职责","异常覆盖"]};
const command=(task:MockInterviewTask)=>({expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true as const});
async function read(kernel:AgentTaskKernel,id:string){const task=await kernel.readTask(id);assert.equal(task.kind,"mock_interview");return task as MockInterviewTask;}
async function settled(kernel:AgentTaskKernel,id:string){for(let i=0;i<300;i++){const task=await read(kernel,id);if(task.status!=="running")return task;await delay(5);}throw Error("Interview did not settle");}
type Context={phase:string;conversation:{messages:{id:string;role:string;content:string}[]};evidence:{id:string;sourceId:string;excerpt:string;startOffset:number;endOffset:number}[];evidenceManifest:{handle:string;sourceId:string}[];observations:{kind:string;phase?:string;turn?:number;code?:string;recoveryHint?:string}[]};
const context=(prompt:string)=>JSON.parse(prompt.split("\n\n").at(-1)!) as Context;
const question=(state:Context,content=[
  "你如何区分重试成功和重复提交？","你实际验证了哪些返回结果？","还有哪些并发路径未覆盖？",
][state.conversation.messages.filter(message=>message.role==="user").length])=>JSON.stringify({kind:"question",content,evidenceIds:state.evidence.filter(item=>item.sourceId.startsWith("claim:")).map(item=>item.id)});
const receipt=(state:Context)=>({kind:"receipt",receipt:{summary:"仅评估本次合成作答，事实仍待核实。",answers:state.conversation.messages.filter(message=>message.role==="user").map(message=>({answerId:message.id,quote:message.content,assessment:"partial",gap:"需要说明测试观察与未覆盖边界。",improvedExpression:message.content,evidenceIds:state.evidence.filter(item=>item.sourceId===`answer:${message.id}`).map(item=>item.id)})),nextSteps:["补充测试环境中的可核对证据。"]}});
async function fixture(t:test.TestContext){
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-interview-")),kernel=new AgentTaskKernel({ownerId:"synthetic-interview-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});return {directory,kernel};
}
async function parent(kernel:AgentTaskKernel,key="parent",claims:Record<string,string>={"claim-1":"只参与 C# 接口测试，验证异常重试；不负责生产上线。"}){
  return kernel.createTask({kind:"jd_match",workspaceKey:"synthetic-jd",rootScopeKey:"synthetic-career",objective:"核对岗位自述",runtimeBinding:binding,consent:true,idempotencyKey:`synthetic-interview-${key}`,
    matching:{rawJd:"岗位要求\n了解 C# 接口异常重试。",allowedProfileEntryIds:Object.keys(claims),sessionClaims:claims}},access);
}
const input=(parent:JdMatchTask,key="session"):MockInterviewTaskCreate=>({kind:"mock_interview",workspaceKey:"synthetic-workspace",rootScopeKey:"synthetic-career",objective:"针对选定攻防点逐题追问，手动结束后评估。",parentTaskId:parent.id,parentSourceFingerprint:parent.sourceFingerprint,focus,runtimeBinding:binding,consent:true,idempotencyKey:`synthetic-interview-${key}`});

test("a real interview child freezes parent sources, asks multiple turns and only human finish produces a complete receipt under one root",async t=>{
  const {kernel,directory}=await fixture(t),p=await parent(kernel),original=structuredClone(p.matching);let calls=0;
  let task=await kernel.createTask(input(p),access);assert.equal(task.parentTaskId,p.id);assert.equal(task.rootTaskId,p.id);assert.equal(task.status,"ready");assert.equal(task.usage.modelCalls,0);assert.deepEqual(task.conversation.messages,[]);
  assert.equal((await kernel.createTask(input(p),access)).id,task.id);assert.deepEqual(await kernel.list(),[]);
  const runtime:CareerTaskRuntime={runtimeFingerprint:"synthetic-generation",reasoner:async(prompt,_signal,phase)=>{calls++;assert.equal(phase,"mock_interview");assert.ok(prompt.includes("EVERY user answer"));const state=context(prompt);return state.phase==="evaluation"?JSON.stringify(receipt(state)):question(state);}};
  await kernel.run(task.id,"start",command(task),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_answer",task.error);assert.equal(task.interview.receipt,undefined);assert.equal(calls,1);
  for(const [id,content] of [["answer-1","我核对测试环境中的响应，没有验证生产行为。"],["answer-2","我对重复请求检查了返回结果，未验证所有并发路径。"]]){
    await kernel.run(task.id,"answer",{...command(task),interviewAction:"answer",message:{id:id!,role:"user",content:content!}},runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_answer",task.error);
  }
  assert.equal(calls,3);assert.equal(task.interview.receipt,undefined);assert.equal(task.conversation.messages.length,5);
  await kernel.run(task.id,"answer",{...command(task),interviewAction:"finish"},runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"completed",task.error);assert.equal(calls,4);assert.equal(task.rootLedger!.usage.modelCalls,4);assert.equal(task.rootLedger!.memberCount,2);assert.equal(task.usage.toolCalls,0);
  assert.deepEqual(task.interview.receipt!.answers.map(item=>item.answerId),["answer-1","answer-2"]);assert.match(task.reply!.content,/面试攻防评估回执/);assert.ok(task.reply!.content.includes("未验证所有并发路径"));
  assert.deepEqual((await kernel.readTask(p.id) as JdMatchTask).matching,original);assert.ok(!("facts" in task));assert.equal((await kernel.readTask(p.id)).usage.modelCalls,0);
  await assert.rejects(kernel.run(task.id,"answer",{...command(task),interviewAction:"finish"},runtime,access),/task_not_runnable/);assert.equal(calls,4);
  const saved=await readPrivateJson(path.join(directory,`${task.id}.json`)) as {recent:{output?:string}[]};assert.equal(saved.recent.filter(item=>item.output).length,4);
});

test("an approved interview skill and a prior weak point are scoped to practice and can be withdrawn", async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "betterme-interview-memory-")));
  const store = new StudioArtifactStore("interview-owner", path.join(root, "memory"));
  const kernel = new AgentTaskKernel({ ownerId: store.ownerId, directory: path.join(root, "tasks"), correctionMemoryStore: () => store });
  t.after(async () => { await kernel.close(); store.close(); await rm(root, { recursive: true, force: true }); });
  const p = await parent(kernel);
  const markdown = ["---", "name: star-followups", "description: STAR questions", "trigger: mock_interview", "locale: zh",
    "---", "Follow up on missing STAR actions.", "## Counterexamples", "- Claiming team results as individual achievements."].join("\n");
  const [candidate] = await kernel.memorySkill({ action: "import", markdown, consent: true }, access);
  await kernel.memorySkill({ action: "activate", reference: candidate!.reference, expectedGroupRevision: 0, consent: true }, access);
  const start = async (key: string) => kernel.createTask({ ...input(p, key),
    workspaceKey: "interview:" + digest([p.id, key]),
    runtimeBinding: { id: "model:ollama:test", label: "Local", location: "local" } }, access);
  let text = "";
  const runtime: CareerTaskRuntime = { runtimeFingerprint: "test-interview-memory", reasoner: async prompt => {
    text = prompt;
    const state = context(prompt);
    return state.phase === "evaluation" ? JSON.stringify(receipt(state)) : question(state);
  } };
  let task = await start("warmup");
  await kernel.run(task.id, "start", command(task), runtime, access);
  task = await settled(kernel, task.id);
  assert.match(text, /Follow up on missing STAR actions/);
  await kernel.run(task.id, "answer", { ...command(task), interviewAction: "answer",
    message: { id: "ans-1", role: "user", content: "我只参与了接口测试。" } }, runtime, access);
  task = await settled(kernel, task.id);
  await kernel.run(task.id, "answer", { ...command(task), interviewAction: "finish" }, runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "completed", task.error);
  const summary = await kernel.memoryReview({ action: "read" }, access);
  assert.equal(summary.practice?.length, 1);
  const retry = await start("retry");
  await kernel.run(retry.id, "start", command(retry), runtime, access);
  await settled(kernel, retry.id);
  assert.match(text, /需要说明测试观察与未覆盖边界/);
  const activeGap = summary.practice![0]!;
  const muted = await kernel.memoryReview({ action: "practice_state", id: activeGap.id,
    expectedRevision: activeGap.revision!, state: "resolved", consent: true }, access);
  assert.equal(muted.practice![0]?.state, "resolved");
  const next = await start("after-resolution");
  await kernel.run(next.id, "start", command(next), runtime, access);
  await settled(kernel, next.id);
  assert.doesNotMatch(text, /需要说明测试观察与未覆盖边界/);
  const after = await kernel.memoryReview({ action: "forget_practice", id: summary.practice![0]!.id, consent: true }, access);
  assert.deepEqual(after.practice, []);
});

test("wrong parent kind, changed parent snapshot, scope and child budget cannot create fresh interview authority",async t=>{
  const {kernel}=await fixture(t),p=await parent(kernel);
  await assert.rejects(kernel.createTask({...input(p,"changed"),parentSourceFingerprint:"changed"},access),/interview_parent_source_changed/);
  const mixed=await kernel.createTask({...input(p,"runtime"),runtimeBinding:{...binding,id:"other"}},access);assert.equal(mixed.rootTaskId,p.rootTaskId);assert.equal(mixed.runtimeBinding.id,"other");
  await assert.rejects(kernel.createTask({...input(p,"scope"),rootScopeKey:"other-scope"},access),/root_scope_changed/);
  await assert.rejects(kernel.createTask({...input(p,"budget"),budget:{maxModelCalls:500,maxToolCalls:2000,maxActiveMs:600000}},access),/child_budget_must_inherit_root/);
  let task=await kernel.createTask(input(p),access);
  await assert.rejects(kernel.createTask({...input(p,"wrong-kind"),parentTaskId:task.id,parentSourceFingerprint:task.sourceFingerprint},access),/task_kind_not_supported_by_operation/);
  const runtime={runtimeFingerprint:"synthetic-generation",reasoner:async(prompt:string)=>question(context(prompt))};
  await assert.rejects(kernel.run(task.id,"start",{...command(task),interviewAction:"finish"},runtime,access),/interview_action_unexpected/);
  task=await read(kernel,task.id);assert.equal(task.status,"ready");assert.equal(task.usage.modelCalls,0);
});

test("interview defers an evidence read when observed model time cannot fund the next question",async t=>{
  const {kernel}=await fixture(t),created=await parent(kernel,"interview-time-budget"),p=await kernel.budget(created.id,created.revision,{...created.budget,maxActiveMs:60000},access) as JdMatchTask;
  let calls=0,task=await kernel.createTask(input(p,"interview-time"),access);
  const run:CareerTaskRuntime={runtimeFingerprint:"synthetic-generation",reasoner:async prompt=>{
    const state=context(prompt);calls++;if(calls===1){const response={text:JSON.stringify({kind:"read_evidence",handle:state.evidenceManifest[0]!.handle,offset:0,length:20}),finishReason:"stop"};recordProviderObservation(response,{wallMs:120000});return response;}
    assert.equal(state.phase,"interview");assert.match(prompt,/read_deferred/);assert.match(prompt,/"estimatedDecisionMs":120000/);assert.doesNotMatch(prompt,/"providerObservation"|"providerCallOrdinal"|"observedWallMs"/);return question(state);
  }};
  await kernel.run(task.id,"start",command(task),run,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"budget_exhausted");assert.equal(task.error,"active_time_budget_estimate");assert.equal(calls,1);assert.equal(task.usage.toolCalls,0);assert.equal(task.conversation.messages.length,0);assert.equal(task.interview.receipt,undefined);
  const root=await kernel.readTask(p.id);await kernel.budget(p.id,root.revision,{...root.budget,maxActiveMs:240000},access);
  task=await read(kernel,task.id);await kernel.run(task.id,"resume",command(task),run,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_answer",task.error);assert.equal(calls,2);assert.equal(task.usage.toolCalls,0);assert.equal(task.interview.receipt,undefined);
});

test("premature receipts, changed answer quotes and unsupported rewrite metrics are rejected and repairs share the ledger",async t=>{
  const {kernel}=await fixture(t),p=await parent(kernel);let task=await kernel.createTask(input(p),access),calls=0;
  const runtime:CareerTaskRuntime={runtimeFingerprint:"synthetic-generation",reasoner:async prompt=>{
    calls++;const state=context(prompt);
    if(calls===1)return JSON.stringify(receipt(state));
    if(calls===2){
      const rejected=state.observations.find(row=>row.code==="interview_finish_not_authorized");
      assert.equal(rejected?.phase,"interview");assert.equal(rejected?.turn,1);
      assert.match(rejected?.recoveryHint??"",/one focused question.*human to end/i);
    }
    if(state.phase==="interview")return question(state);
    const result=receipt(state);if(calls===4)result.receipt.answers[0]!.quote="原答中不存在";
    if(calls===5){
      const rejected=state.observations.find(row=>row.code==="interview_answer_quote_changed");
      assert.equal(rejected?.phase,"evaluation");
      assert.match(rejected?.recoveryHint??"",/answerId.*exact substring/i);
      result.receipt.answers[0]!.improvedExpression="主导生产上线，提高性能 80%。";
    }
    if(calls===6)assert.match(state.observations.find(row=>row.code==="interview_unsupported_rewrite")?.recoveryHint??"",/remove new metrics.*retain the answer's uncertainty/i);
    return JSON.stringify(result);
  }};
  await kernel.run(task.id,"start",command(task),runtime,access);task=await settled(kernel,task.id);assert.equal(calls,2);assert.equal(task.status,"awaiting_answer");
  await assert.rejects(kernel.run(task.id,"answer",{...command(task),message:{id:"u",role:"user",content:"只有回答，没有明确操作"}},runtime,access),/interview_action_required/);
  await kernel.run(task.id,"answer",{...command(task),interviewAction:"answer",message:{id:"u",role:"user",content:"我只验证测试环境的异常重试。"}},runtime,access);task=await settled(kernel,task.id);
  await assert.rejects(kernel.run(task.id,"answer",{...command(task),interviewAction:"answer",message:{id:"u",role:"user",content:"重复消息"}},runtime,access),/duplicate_message_identity/);
  await kernel.run(task.id,"answer",{...command(task),interviewAction:"finish"},runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"completed",task.error);assert.equal(calls,6);assert.equal(task.rootLedger!.usage.modelCalls,6);assert.doesNotMatch(task.reply!.content,/80%/);
});

test("interview keeps an exact UTF-16 page through repair and releases the pin on the next answer",async t=>{
  const {kernel}=await fixture(t),long="边界😀\r\n"+"完整背景。".repeat(2000)+"稀有异常处理尾部-END";
  const claims=Object.fromEntries(Array.from({length:10},(_,i)=>[`claim-${i}`,i===9?long:"C# 接口异常重试测试。"]));
  const p=await parent(kernel,"paging",claims);let task=await kernel.createTask(input(p),access),calls=0;
  const offset=long.indexOf("稀有异常");
  const runtime:CareerTaskRuntime={runtimeFingerprint:"synthetic-generation",reasoner:async prompt=>{
    calls++;const state=context(prompt);
    if(calls===4){
      assert.equal(state.evidenceManifest.length,11);
      assert.ok(!state.evidence.some(item=>item.sourceId==="claim:claim-9"&&item.startOffset===offset));
      return question(state);
    }
    assert.equal(state.evidenceManifest.length,10);
    if(calls===1){assert.ok(state.evidence.length<=6);assert.ok(!state.evidence.some(item=>item.excerpt.endsWith("尾部-END")));return JSON.stringify({kind:"read_evidence",handle:state.evidenceManifest.find(item=>item.sourceId==="claim:claim-9")!.handle,offset,length:4000});}
    const page=state.evidence.find(item=>item.sourceId==="claim:claim-9"&&item.startOffset===offset);assert.ok(page, "the exact requested passage is still mounted");
    assert.equal(page.excerpt,long.slice(offset));assert.equal(page.endOffset,long.length);
    if(calls===2)return "Malformed reply that needs repair";
    assert.match(state.observations.find(row=>row.code==="invalid_json")?.recoveryHint??"",/one complete JSON object.*required fields/i);
    return JSON.stringify({kind:"question",content:"这段材料中的异常场景，你实际验证了哪些？",evidenceIds:[page.id]});
  }};
  await kernel.run(task.id,"start",command(task),runtime,access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_answer",task.error);assert.equal(calls,3);
  await kernel.run(task.id,"answer",{...command(task),interviewAction:"answer",message:{id:"paging-answer",role:"user",content:"只验证了 C# 接口的异常重试。"}},runtime,access);
  task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_answer",task.error);assert.equal(calls,4);assert.equal(task.usage.toolCalls,1);assert.equal(task.rootLedger!.usage.modelCalls,4);assert.equal(task.matching.sessionClaims["claim-9"],long);
});

test("parent group stop fences late interview output without refund and exhausted root prevents another child",async t=>{
  const {kernel}=await fixture(t);let p=await parent(kernel);await kernel.budget(p.id,p.revision,{maxModelCalls:1,maxToolCalls:2,maxActiveMs:60000},access);p=await kernel.readTask(p.id) as JdMatchTask;
  let task=await kernel.createTask(input(p),access);const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();let calls=0;
  try{
    await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"synthetic-generation",reasoner:async()=>{calls++;entered.resolve();return finish.promise;}},access);await entered.promise;
    p=await kernel.readTask(p.id) as JdMatchTask;await kernel.pauseGroup(p.id,p.revision,access);finish.resolve(JSON.stringify({kind:"question",content:"迟到问题不采用",evidenceIds:[]}));await delay(20);task=await read(kernel,task.id);
    assert.equal(task.status,"paused");assert.equal(task.reply,undefined);assert.equal(task.rootLedger!.usage.modelCalls,1);assert.equal(calls,1);
    await assert.rejects(kernel.createTask(input(p,"another"),access),/model_call_budget/);
  }finally{finish.resolve("late");}
});

test("Host restart, incomplete and oversized interview outputs preserve complete records without replay",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-interview-restart-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-interview-owner",directory}),calls=0;
  const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();
  try{
    const p=await parent(kernel);let task=await kernel.createTask(input(p),access);
    await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"same",reasoner:async()=>{calls++;entered.resolve();return finish.promise;}},access);await entered.promise;
    await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-interview-owner",directory});task=await read(kernel,task.id);assert.equal(task.status,"interrupted");assert.equal(calls,1);
    finish.resolve("late");await delay(20);assert.equal((await read(kernel,task.id)).reply,undefined);
    await kernel.run(task.id,"resume",command(task),{runtimeFingerprint:"same",reasoner:async prompt=>{calls++;return {text:question(context(prompt)),finishReason:"length"};}},access);task=await settled(kernel,task.id);assert.equal(task.status,"paused");assert.equal(task.error,"model_output_incomplete");assert.ok(task.partialOutput!.text.endsWith("}"));assert.equal(task.reply,undefined);
    const output="完整面试输出。".repeat(22000)+"INTERVIEW-END";
    await kernel.run(task.id,"resume",command(task),{runtimeFingerprint:"same",reasoner:async()=>{calls++;return output;}},access);task=await settled(kernel,task.id);assert.equal(task.error,"decision_output_budget");assert.equal((await kernel.readOutput(task.id,task.outputArtifacts![0]!.id)).text,output);assert.equal(calls,3);assert.equal(task.rootLedger!.usage.modelCalls,3);
  }finally{finish.resolve("late");await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("English behavioral sessions get their own identity, English prompt and receipt, while legacy zh/technical stays byte-identical and grounded",async t=>{
  const {kernel}=await fixture(t),p=await parent(kernel);
  const zh=await kernel.createTask(input(p,"mode-zh"),access);
  assert.equal(zh.sourceFingerprint,digest([p.id,p.sourceFingerprint,focus]),"legacy fingerprint formula is unchanged");
  assert.ok(!("interviewLanguage" in zh.interview)&&!("interviewTrack" in zh.interview),"default mode is not persisted");
  const explicitDefault=await kernel.createTask({...input(p,"mode-zh"),interviewLanguage:"zh",interviewTrack:"technical"},access);
  assert.equal(explicitDefault.id,zh.id,"explicit defaults canonicalize to the legacy idempotent input");assert.equal(explicitDefault.sourceFingerprint,zh.sourceFingerprint);
  const legacy=MockInterviewTaskSchema.parse(JSON.parse(JSON.stringify(zh)));assert.deepEqual(mockInterviewMode(legacy.interview),{interviewLanguage:"zh",interviewTrack:"technical"});
  const legacyPrompt=interviewPrompt(legacy,[],[]);
  assert.ok(legacyPrompt.startsWith("You are BetterMe's strict but fair technical mock interviewer. The Host fixes the task phase."));assert.doesNotMatch(legacyPrompt,/LANGUAGE:|STAR|interviewLanguage/);
  assert.match(interviewReceiptText({summary:"s",answers:[],nextSteps:["n"]},legacy.interview),/^# 面试攻防评估回执/);

  let task=await kernel.createTask({...input(p,"mode-en"),interviewLanguage:"en",interviewTrack:"behavioral"},access);
  assert.notEqual(task.sourceFingerprint,zh.sourceFingerprint);assert.notEqual(task.id,zh.id);
  assert.equal(task.sourceFingerprint,digest([p.id,p.sourceFingerprint,focus,{interviewLanguage:"en",interviewTrack:"behavioral"}]));
  assert.equal(task.interview.interviewLanguage,"en");assert.equal(task.interview.interviewTrack,"behavioral");
  const technicalEn=await kernel.createTask({...input(p,"mode-en-tech"),interviewLanguage:"en"},access);
  assert.ok(![zh.sourceFingerprint,task.sourceFingerprint].includes(technicalEn.sourceFingerprint));assert.ok(!("interviewTrack" in technicalEn.interview));
  await assert.rejects(kernel.createTask({...input(p,"mode-en"),interviewLanguage:"en",interviewTrack:"mixed"},access),/idempotency_conflict/);

  let calls=0;const answer="I verified retry behavior only in the test environment; I did not own the production rollout.";
  const runtime:CareerTaskRuntime={runtimeFingerprint:"synthetic-generation",reasoner:async prompt=>{
    calls++;const state=context(prompt) as Context&{interviewLanguage?:string;interviewTrack?:string};
    assert.match(prompt,/strict but fair behavioral \(STAR\) mock interviewer/);assert.match(prompt,/entire interview in natural professional English/);
    assert.match(prompt,/cross-cultural or global team collaboration, conflict resolution, stakeholder management, and failure and learning/);
    assert.match(prompt,/never translate or paraphrase a quote/);assert.match(prompt,/EVERY user answer/);
    assert.equal(state.interviewLanguage,"en");assert.equal(state.interviewTrack,"behavioral");
    if(state.phase==="interview")return question(state,state.conversation.messages.length?"What was your personal action in the test environment?":"Tell me about a time you had to align a stakeholder on test scope. What was the situation and what did you personally do?");
    const result=receipt(state);
    result.receipt.summary="Coaching on this synthetic answer only; facts remain unverified.";
    result.receipt.answers[0]!.gap="The Result is missing: what did you observe after the retry check?";
    result.receipt.nextSteps=["Add one observed outcome from the test environment."];
    if(calls===3)result.receipt.answers[0]!.improvedExpression="I led the production rollout and cut retry failures by 80%.";
    if(calls===4){assert.match(state.observations.find(row=>row.code==="interview_unsupported_rewrite")?.recoveryHint??"",/remove new metrics/i);result.receipt.answers[0]!.improvedExpression=answer;}
    return JSON.stringify(result);
  }};
  await kernel.run(task.id,"start",command(task),runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_answer",task.error);assert.match(task.reply!.content,/^Tell me about a time/);
  await kernel.run(task.id,"answer",{...command(task),interviewAction:"answer",message:{id:"en-answer-1",role:"user",content:answer}},runtime,access);task=await settled(kernel,task.id);
  await kernel.run(task.id,"answer",{...command(task),interviewAction:"finish"},runtime,access);task=await settled(kernel,task.id);
  assert.equal(task.status,"completed",task.error);assert.equal(calls,4,"unsupported English rewrite was rejected and repaired on the same ledger");
  assert.match(task.reply!.content,/^# Mock Interview Assessment Receipt/);assert.match(task.reply!.content,/## Answer en-answer-1 · partial/);assert.match(task.reply!.content,/Quoted answer: I verified retry behavior/);
  assert.match(task.reply!.content,/## Next practice/);assert.doesNotMatch(task.reply!.content,/面试攻防评估回执|80%/);
  assert.equal(task.interview.receipt!.answers[0]!.quote,answer);
  const mixed=MockInterviewTaskSchema.parse({...JSON.parse(JSON.stringify(zh)),interview:{...zh.interview,interviewLanguage:"en",interviewTrack:"mixed"}});
  assert.match(interviewPrompt(mixed,[],[]),/fixed this turn \(1\) as technical/);assert.match(interviewPrompt({...mixed,turn:2},[],[]),/fixed this turn \(2\) as behavioral/);
});
