import assert from "node:assert/strict";
import test from "node:test";
import { CareerTaskEventSchema, FreeChatTaskSchema, careerRuntimeBinding, projectTaskProgress } from "@better-me/agent-contracts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { ConversationValidationTiming, decisionSequence } from "../src/kernel/conversation-validation-timing.js";
import type { AnyStore } from "../src/kernel/kernel-helpers.js";

const stamp = "2026-12-24T01:00:00.000Z";
const base = () => ({
  runGeneration: 7,
  lastTracedSequence: 2,
  task: { events: [
    { kind: "model", sequence: 1, at: stamp, detail: "private fixture source",
      trace: { generation: 7, call: 2, attempt: 1, phase: "free_chat" } },
    { kind: "receipt", sequence: 2, at: stamp, detail: "private fixture observation",
      trace: { generation: 7, call: 2, resultOf: 1, outcome: "ok" } },
  ] },
}) as unknown as AnyStore;

test("actual sync and separate sandbox wall intervals attach to the fresh committed decision", async () => {
  const s=base(); let clock=0;
  const timing=new ConversationValidationTiming(7,2,()=>clock);
  timing.sync("wire_parse",()=>{clock+=1.25;return true;});
  await timing.probe("program_probe",async()=>{await Promise.resolve();clock+=17;return "probe payload";});
  assert.throws(()=>timing.sync("presentation_semantics",()=>{clock+=3.5;throw Error("fixture private content");}),/fixture private content/);
  const before=decisionSequence(s);
  s.task.events.push({kind:"decision",sequence:3,at:stamp,detail:"Rejected conversational output: invalid_reply_document_blocks; complete output retained.",trace:{generation:7,outcome:"failed"}});
  timing.record(s,before,"rejected");
  const last=CareerTaskEventSchema.parse(s.task.events.at(-1));
  assert.equal(last.trace?.call,2);
  assert.equal(last.trace?.attempt,1);
  assert.equal(last.trace?.parentSequence,1);
  assert.equal(last.trace?.resultOf,undefined);
  assert.equal(last.trace?.outcome,"failed");
  assert.equal(last.trace?.validationOutcome,"rejected");
  assert.deepEqual(last.trace?.validationStages,[
    {stage:"wire_parse",elapsedMs:1.25,basis:"sync_wall",outcome:"returned"},
    {stage:"program_probe",elapsedMs:17,basis:"async_probe_wall",outcome:"returned"},
    {stage:"presentation_semantics",elapsedMs:3.5,basis:"sync_wall",outcome:"threw"},
  ]);
  assert(!JSON.stringify(last.trace).includes("fixture private content"));
  const projected=projectTaskProgress("ct_validation_fixture",last);
  assert.deepEqual(projected.trace?.validationStages,last.trace?.validationStages);
  assert(!JSON.stringify(projected).includes("fixture private content"));
  assert.equal(s.task.events[1].trace?.validationStages,undefined,"old committed receipt unchanged");
});
test("a successful continuation without a decision writes only one neutral decision, never a second model receipt",()=>{
  const s=base(); let t=0;
  const timing=new ConversationValidationTiming(7,2,()=>t);
  timing.sync("intent_decision",()=>{t+=4;});
  timing.record(s,2,"accepted");
  assert.equal(s.task.events.length,3);
  assert.equal(s.task.events.at(-1)?.kind,"decision");
  assert.equal(s.task.events.at(-1)?.trace?.outcome,undefined,"does not mutate Agent repair logic");
  assert.equal(s.task.events.at(-1)?.trace?.validationOutcome,"accepted");
  timing.record(s,2,"accepted");
  assert.equal(s.task.events.length,3);
  assert.equal(s.task.events.filter(e=>e.trace?.resultOf===1).length,1);
});
test("stale generation or missing correlated model receipt writes nothing",()=>{
  const s=base();
  const stale=new ConversationValidationTiming(8,2,()=>0);
  stale.sync("wire_parse",()=>{});
  stale.record(s,2,"accepted");
  assert.equal(s.task.events.length,2);
  s.task.events.pop();
  const current=new ConversationValidationTiming(7,2,()=>0);
  current.sync("wire_parse",()=>{});
  current.record(s,1,"rejected");
  assert.equal(s.task.events.length,1);
});

test("actual isolated kernel persists rejected and accepted stages across one repair without redispatch",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"betterme-validation-timing-"));
  const ownerId="synthetic-validation-owner";
  let kernel=new AgentTaskKernel({ownerId,directory});
  try {
    const runtimeBinding=careerRuntimeBinding({kind:"native",runtimeId:"codex"});
    const access={session:"synthetic",valid:async()=>true};
    const task=await kernel.createTask({
      kind:"free_chat",workspaceKey:"synthetic-timing",objective:"假数据 2+3，不需要读取材料",
      runtimeBinding,consent:true,idempotencyKey:"timing-2-call",
      conversation:{messages:[{id:"u1",role:"user",content:"只回答虚构算式2+3，不调用工具。"}]},
    },access);
    let calls=0;
    await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding,consent:true},
      {runtimeFingerprint:"synthetic-runtime",supportsChatPlanning:false,reasoner:async()=>++calls===1?"{ malformed synthetic":JSON.stringify({kind:"reply",content:"5"})},
      access);
    let settled=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    for(let i=0;i<300&&settled.status==="running";i++){await delay(5);settled=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
    assert.equal(settled.status,"awaiting_answer",settled.error);
    assert.equal(calls,2);assert.equal(settled.usage.modelCalls,2);assert.equal(settled.usage.toolCalls,0);
    const models=settled.events.filter(e=>e.kind==="model");
    const stages=settled.events.filter(e=>e.trace?.validationStages);
    assert.equal(models.length,2);assert.equal(stages.length,2);
    assert.equal(stages[0]?.trace?.parentSequence,models[0]?.sequence);
    assert.equal(stages[0]?.trace?.validationOutcome,"rejected");
    assert.equal(stages[0]?.trace?.validationStages?.find(stage=>stage.stage==="wire_parse")?.outcome,"threw");
    assert.match(stages[0]!.detail,/invalid_json/);
    assert.equal(stages[1]?.trace?.parentSequence,models[1]?.sequence);
    assert.equal(stages[1]?.trace?.validationOutcome,"accepted");
    assert.equal(stages[1]?.trace?.validationStages?.find(stage=>stage.stage==="wire_parse")?.outcome,"returned");
    assert(stages.every(e=>e.trace?.resultOf===undefined));
    assert.equal(settled.events.filter(e=>e.kind==="receipt"&&e.trace?.resultOf===models[0]?.sequence).length,1);
    assert.equal(settled.events.filter(e=>e.kind==="receipt"&&e.trace?.resultOf===models[1]?.sequence).length,1);
    await kernel.close();kernel=new AgentTaskKernel({ownerId,directory});
    const restored=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    assert.deepEqual(restored.events.filter(e=>e.trace?.validationStages),JSON.parse(JSON.stringify(stages)));
    assert.equal(restored.usage.modelCalls,2);assert.equal(calls,2);
  } finally {await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("speculative program span remains separately correlated to the decision and survives projection",async()=>{
 const {ProgramCandidateTimingSchema}=await import("@better-me/agent-contracts");
 const s=base();let clock=0;
 const timing=new ConversationValidationTiming(7,2,()=>clock);
 const candidate={basis:"monotonic_reasoner_interval_v1",disposition:"reused",probeStartedMs:600,probeFinishedMs:1100,reasonerReturnedMs:1000,finalTakeWaitMs:100} as const;
 timing.noteProgramCandidate(ProgramCandidateTimingSchema.parse(candidate));
 await timing.probe("program_probe",async()=>{clock+=100;});
 timing.record(s,2,"accepted");
 const last=CareerTaskEventSchema.parse(s.task.events.at(-1));
 assert.deepEqual(last.trace?.programCandidateTiming,candidate);
 assert.deepEqual(projectTaskProgress("ct_validation_fixture",last).trace?.programCandidateTiming,candidate);
 assert.equal(last.trace?.validationStages?.[0]?.elapsedMs,100);
 assert.equal(ProgramCandidateTimingSchema.safeParse({...candidate,disposition:"discarded"}).success,false);
 assert.equal(ProgramCandidateTimingSchema.safeParse({...candidate,probeFinishedMs:599}).success,false);
 assert.equal(ProgramCandidateTimingSchema.safeParse({...candidate,source:"private"}).success,false);
});
