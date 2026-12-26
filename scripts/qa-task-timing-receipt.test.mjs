import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { project, readOneTask } from "./qa-task-timing-receipt.mjs";

const id="ct_"+"1".repeat(32), stamped=n=>new Date(Date.UTC(2026,11,24)+n).toISOString();
const sentinel="SENSITIVE_DATA_NOT_TO_PRINT";
const e=(sequence,kind,at,trace={},other={})=>({sequence,kind,at:stamped(at),trace:{generation:2,turn:2,...trace},...other});
const store=()=>({runGeneration:2,task:{id,ownerId:sentinel,objective:sentinel,revision:17,turn:2,status:"awaiting_answer",usage:{activeMs:50000,modelCalls:7,toolCalls:0},events:[
  e(1,"model",0,{generation:1,call:5}),e(2,"receipt",40,{generation:1,resultOf:1,elapsedMs:38}),
  e(3,"answer",100),e(4,"started",120),e(5,"model",170,{call:6,attempt:1,phase:"free_chat"}),
  e(6,"receipt",1170,{resultOf:5,call:6,elapsedMs:980,inputTokens:1000,outputTokens:100,outcome:"ok"}, {chatActivity:{stage:"validating"}}),
  e(7,"decision",1195,{outcome:"failed"}, {detail:"Rejected conversational output: requested_surface_relation_failed; "+sentinel,chatActivity:{stage:"retry",reason:"invalid_reply"}}),
  e(8,"model",1215,{call:7,attempt:2,phase:"free_chat"}),
  e(9,"receipt",3215,{resultOf:8,call:7,elapsedMs:1950,inputTokens:1200,outputTokens:200,outcome:"ok"},{chatActivity:{stage:"validating"}}),
  e(10,"decision",3230,{}, {detail:sentinel}),
]},recent:[{output:sentinel,providerCallOrdinal:6,delivery:"plan",finishReason:"stop",providerObservation:{wallMs:960,effort:"high",executionSummary:{thoughtPreview:sentinel},nativeDispatch:{dispatchId:sentinel}}},
  {providerCallOrdinal:7,providerObservation:{wallMs:1920,localTiming:{queuedMs:5,prefillMs:90,decodeMs:1750}}}]});
test("correlated generation counts, exact retries, durable interval vs reasoner",()=>{
 const x=project({store:store(),source:"authoritative_sqlite",lease:null});
 assert.equal(x.modelCallsThisGeneration,2);
 assert.equal(x.modelCallsTotal,7);
 assert.equal(x.completedReasonerMs,2930);
 assert.equal(x.createOrAnswerToStartedMs,20);
 assert.equal(x.startedToFirstAdmissionMs,50);
 assert.equal(x.queueWaitMs,null);
 assert.equal(x.attempts[0].providerReportedWallMs,960);
 assert.equal(x.attempts[0].providerReportedThoughtTokens,null);
 assert.equal(x.attempts[0].returnToDecisionEventMs,25);
 assert.equal(x.attempts[0].validationStatus,"rejected");
 assert.equal(x.retries[0].code,"requested_surface_relation_failed");
 assert.equal(x.retries[0].nextCall,7);
 assert.equal(x.retries[0].toNextAdmissionMs,20);
 assert.equal(x.retries[0].retryNumber,1);
 assert.equal(x.retries[0].retryReasonerElapsedMs,1950);
 assert.equal(x.retries[0].rejectionToNextReturnEventMs,2020);
 assert.equal(x.attempts[1].returnToDecisionEventMs,15);
 assert.equal(x.attempts[1].localTiming.prefillMs,90);
 assert.equal(x.attempts[1].firstDeltaMs,null);
 assert.equal(x.nonModelMsUnattributed,180);
 assert.equal(x.render.requestToInteractiveMs,null);
 assert(!JSON.stringify(x).includes(sentinel));
});
test("provider-reported thought tokens preserve numeric count without estimating or exposing text",()=>{
 const s=store(),summary=s.recent[0].providerObservation.executionSummary;
 summary.thoughtTokens=25;
 let x=project({store:s,source:"authoritative_sqlite"});
 assert.equal(x.attempts[0].providerReportedThoughtTokens,25);
 assert.equal(x.attempts[1].providerReportedThoughtTokens,null);
 assert(!JSON.stringify(x).includes(sentinel));
 summary.thoughtTokens=sentinel;
 x=project({store:s,source:"authoritative_sqlite"});
 assert.equal(x.attempts[0].providerReportedThoughtTokens,null);
 summary.thoughtTokens=0;
 x=project({store:s,source:"authoritative_sqlite"});
 assert.equal(x.attempts[0].providerReportedThoughtTokens,0);
});
test("pending call is not terminal or completed; no residual extrapolation",()=>{
 const s=store();s.task.status="running";s.task.events.splice(-2);
 const x=project({store:s,source:"authoritative_sqlite",lease:{activeMs:51500}});
 assert.equal(x.terminal,false);
 assert.equal(x.allReasonerCallsReturned,false);
 assert.equal(x.attempts[1].hostReasonerElapsedMs,null);
 assert.equal(x.nonModelMsUnattributed,null);
 assert.equal(x.activeMsTotal,51500);
});
test("unknown strings, stream content and invalid render bindings are not exposed",()=>{
 const s=store();s.task.events[6].detail="Rejected conversational output: "+sentinel+"; complete output retained.";
 const stream=[{taskId:id,seq:1,timestamp:stamped(300),type:"thought_delta",text:sentinel},
 {taskId:id,seq:2,timestamp:stamped(350),type:"phase",phase:sentinel,detail:sentinel},
 {taskId:id,seq:3,timestamp:stamped(500),type:"reply_block_progress",status:"ready",blockIndex:0,code:sentinel},
 {taskId:id,seq:4,timestamp:stamped(600),type:"completed",summary:{thoughtPreview:sentinel,durationMs:123,effort:"high",toolCount:0}}];
 const x=project({store:s,source:"authoritative_sqlite"},stream,{taskId:id,generation:2,revision:16,requestToInteractiveMs:100});
 assert.equal(x.retries[0].code,"invalid_reply");
 assert.equal(x.streamEvents.length,3);
 assert.equal(x.streamEvents[0].phase,null);
 assert.equal(x.render.basis,"unmeasured");
 assert(!JSON.stringify(x).includes(sentinel));
 const y=project({store:s,source:"authoritative_sqlite"},[],{taskId:id,generation:2,revision:17,requestToInteractiveMs:1234});
 assert.equal(y.render.requestToInteractiveMs,1234);
});
test("authority missing never falls back to legacy mirror; exact identity and hash checked",()=>{
 const dir=mkdtempSync(path.join(tmpdir(),"qa-receipt-"));
 try {
  const s=store(),payload=JSON.stringify(s);
  writeFileSync(path.join(dir,id+".json"),payload);
  assert.equal(readOneTask(dir,id).source,"legacy_json_no_authority_marker");
  mkdirSync(path.join(dir,"task-journal-v1"));
  const dbfile=path.join(dir,"task-journal-v1","journal.sqlite");
  writeFileSync(path.join(dir,"task-journal-authority-v1.json"),JSON.stringify({schema:2,ownerId:sentinel,storage:"sqlite"}));
  assert.throws(()=>readOneTask(dir,id),/authority_unverified/);
  const db=new DatabaseSync(dbfile);
  db.exec("CREATE TABLE journal_meta(id INTEGER PRIMARY KEY,owner TEXT,ready INTEGER); CREATE TABLE task_journal(id TEXT,payload TEXT,payload_hash TEXT,pending INTEGER); CREATE TABLE task_heartbeat(id TEXT,payload_hash TEXT,run_generation INTEGER,revision INTEGER,active_ms INTEGER,last_active_at INTEGER);");
  db.prepare("INSERT INTO journal_meta VALUES(1,?,1)").run(sentinel);
  db.prepare("INSERT INTO task_journal VALUES(?,?,?,1)").run(id,payload,"incorrect");
  assert.throws(()=>readOneTask(dir,id),/payload_hash_mismatch/);
  db.prepare("UPDATE task_journal SET payload_hash=? WHERE id=?").run(createHash("sha256").update(payload).digest("hex"),id);
  assert.equal(readOneTask(dir,id).source,"authoritative_sqlite");
  assert.equal(readOneTask(dir,id).mirrorPending,true);
  db.close();
 } finally {rmSync(dir,{recursive:true,force:true})}
});

test("first callback timing binds to unique recorder inside exact call bounds",()=>{
 const s=store();
 const f={recorderStartedAt:stamped(200),recorderElapsedMs:950,firstObservedFragmentMs:30,firstObservedTextMs:40,firstObservedProvisionalProseMs:45,firstObservedReplyWireMs:35};
 const stream=[{taskId:id,type:"model_finished",timestamp:stamped(1160),seq:42,ok:true,fragmentTiming:f}];
 let p=project({store:s,source:"authoritative_sqlite"},stream);
 assert.equal(p.attempts[0].firstDeltaMs,30);
 assert.equal(p.attempts[0].firstDeltaBasis,"unique_recorder_within_admission_return_interval");
 assert.equal(p.attempts[1].firstDeltaMs,null);
 p=project({store:s,source:"authoritative_sqlite"},[...stream,{...stream[0],seq:43}]);
 assert.equal(p.attempts[0].firstDeltaMs,null);
 s.recent[0].providerObservation.executionSummary.fragmentTiming=f;
 p=project({store:s,source:"authoritative_sqlite"},stream);
 assert.equal(p.attempts[0].firstDeltaBasis,"provider_call_correlated_recorder");
 assert.equal(p.attempts[0].fragmentTiming.firstObservedProvisionalProseMs,45);
});

test("precise validation stages correlate one decision, preserve sub-ms, and do not echo arbitrary stage metadata",()=>{
 const s=store(),trace=s.task.events[6].trace;
 trace.parentSequence=5;trace.call=6;trace.validationOutcome="rejected";trace.validationStages=[
   {stage:"wire_parse",elapsedMs:0.125,basis:"sync_wall",outcome:"returned",private:sentinel},
   {stage:"presentation_semantics",elapsedMs:1.5,basis:"sync_wall",outcome:"threw"},
   {stage:"program_probe",elapsedMs:4,basis:"async_probe_wall",outcome:"returned"}];
 const p=project({store:s,source:"authoritative_sqlite"});
 assert.equal(p.attempts[0].validationTiming.syncWallMeasuredMs,1.625);
 assert.equal(p.attempts[0].validationTiming.asyncProbeWallMeasuredMs,4);
 assert.equal(p.attempts[0].validationTiming.outcome,"rejected");
 assert(!JSON.stringify(p).includes(sentinel));
 trace.validationStages[0].stage=sentinel;
 const q=project({store:s,source:"authoritative_sqlite"});
 assert.equal(q.attempts[0].validationTiming,null);
 assert(!JSON.stringify(q).includes(sentinel));
});

test("candidate overlap is measured separately, never added to post-return timing or counted as savings",()=>{
 const s=store(),trace=s.task.events[6].trace;
 trace.parentSequence=5;trace.call=6;trace.validationOutcome="accepted";
 trace.validationStages=[{stage:"program_probe",elapsedMs:100,basis:"async_probe_wall",outcome:"returned"}];
 trace.programCandidateTiming={basis:"monotonic_reasoner_interval_v1",disposition:"reused",probeStartedMs:600,probeFinishedMs:1100,reasonerReturnedMs:1000,finalTakeWaitMs:100,source:sentinel};
 let measured=project({store:s,source:"authoritative_sqlite"}).attempts[0].validationTiming;
 assert.deepEqual(measured.programCandidateTiming,{basis:"monotonic_reasoner_interval_v1",disposition:"reused",probeStartedMs:600,probeFinishedMs:1100,reasonerReturnedMs:1000,probeWallMs:500,overlapWithReasonerMs:400,probeAfterReasonerMs:100,finalTakeWaitMs:100});
 assert.equal(measured.asyncProbeWallMeasuredMs,100);
 assert(!JSON.stringify(measured).includes(sentinel));
 trace.programCandidateTiming={...trace.programCandidateTiming,disposition:"discarded",probeFinishedMs:800};
 delete trace.programCandidateTiming.finalTakeWaitMs;
 measured=project({store:s,source:"authoritative_sqlite"}).attempts[0].validationTiming;
 assert.equal(measured.programCandidateTiming.disposition,"discarded");
 assert.equal(measured.programCandidateTiming.overlapWithReasonerMs,200);
 assert.equal(measured.programCandidateTiming.finalTakeWaitMs,null);
 assert.equal(measured.programCandidateTiming.probeAfterReasonerMs,0);
 trace.programCandidateTiming.probeFinishedMs=599;
 measured=project({store:s,source:"authoritative_sqlite"}).attempts[0].validationTiming;
 assert.equal(measured.programCandidateTiming,null);
});

test("native local failure receipt is correlated to exact call and strips unknown values",()=>{
 const s=store(),trace=s.task.events.find(x=>x.trace?.resultOf===5).trace;
 trace.nativeFailure={version:1,executorId:"opencode",reason:"timeout",progress:"none",
   localProcessClose:"observed",localExitSignal:"sigterm",stdoutObserved:false,
   remoteTermination:"unknown",retryable:false,timeoutKind:"no_observed_progress",
   proxyConnect:"tunnel_established",private:sentinel};
 let p=project({store:s,source:"authoritative_sqlite"});
 assert.equal(p.attempts[0].nativeFailure.timeoutKind,"no_observed_progress");
 assert.equal(p.attempts[0].nativeFailure.proxyConnect,"tunnel_established");
 assert.equal(p.attempts[0].nativeFailure.remoteTermination,"unknown");
 assert.equal(p.attempts[1].nativeFailure,null);
 assert(!JSON.stringify(p).includes(sentinel));
 for(const executorId of ["codex","claude-code","gemini-cli"]){
  trace.nativeFailure.executorId=executorId;trace.nativeFailure.progress="session_initialized";
  p=project({store:s,source:"authoritative_sqlite"});
  assert.equal(p.attempts[0].nativeFailure.executorId,executorId);
  assert.equal(p.attempts[0].nativeFailure.progress,"session_initialized");
  assert(!JSON.stringify(p).includes(sentinel));
 }
 for(const progress of ["provider_stream_started","text_frame"]){
  trace.nativeFailure.executorId="claude-code";trace.nativeFailure.progress=progress;
  p=project({store:s,source:"authoritative_sqlite"});
  assert.equal(p.attempts[0].nativeFailure.progress,progress);
  assert.equal(p.attempts[0].nativeFailure.remoteTermination,"unknown");
  assert.equal(p.attempts[1].nativeFailure,null);
  assert(!JSON.stringify(p).includes(sentinel));
 }
 trace.nativeFailure.progress=sentinel;
 assert.equal(project({store:s,source:"authoritative_sqlite"}).attempts[0].nativeFailure,null);
 trace.nativeFailure.progress="text_frame";
 trace.nativeFailure.proxyConnect=sentinel;
 p=project({store:s,source:"authoritative_sqlite"});
 assert.equal(p.attempts[0].nativeFailure,null);
 assert(!JSON.stringify(p).includes(sentinel));
});

test("Claude protocol receipt projects finite event and stage, never raw text",()=>{
 const s=store(),trace=s.task.events.find(x=>x.trace?.resultOf===5).trace;
 trace.nativeProtocolIssue={version:1,executorId:"claude-code",stage:"system_subtype",eventType:"system",systemSubtype:"thinking_tokens",private:sentinel};
 let p=project({store:s,source:"authoritative_sqlite"});
 assert.equal(p.attempts[0].nativeProtocolIssue.systemSubtype,"thinking_tokens");
 assert.equal(p.attempts[1].nativeProtocolIssue,null);
 assert(!JSON.stringify(p).includes(sentinel));
 trace.nativeProtocolIssue={...trace.nativeProtocolIssue,stage:"stream_event",eventType:"stream_event",systemSubtype:"none",rawPayload:sentinel};
 p=project({store:s,source:"authoritative_sqlite"});
 assert.deepEqual(p.attempts[0].nativeProtocolIssue,{version:1,executorId:"claude-code",stage:"stream_event",eventType:"stream_event",systemSubtype:"none"});
 assert.equal(p.attempts[1].nativeProtocolIssue,null);
 assert(!JSON.stringify(p).includes(sentinel));
 for(const stage of ["stream_envelope","stream_payload","stream_replay","stream_sequence","stream_message_id"]){
  trace.nativeProtocolIssue.stage=stage;assert.equal(project({store:s,source:"authoritative_sqlite"}).attempts[0].nativeProtocolIssue.stage,stage);
 }
 trace.nativeProtocolIssue.stage=sentinel;
 assert.equal(project({store:s,source:"authoritative_sqlite"}).attempts[0].nativeProtocolIssue,null);
 trace.nativeProtocolIssue.stage="stream_event";
 trace.nativeProtocolIssue.systemSubtype=sentinel;
 p=project({store:s,source:"authoritative_sqlite"});
 assert.equal(p.attempts[0].nativeProtocolIssue,null);
 assert(!JSON.stringify(p).includes(sentinel));
});

test("native timeline projects only exact bounded milestones, legacy and malformed values are null",()=>{
 const s=store(), native=s.recent[0].providerObservation.nativeDispatch;
 const projectTiming=()=>project({store:s,source:"authoritative_sqlite"}).attempts[0].nativeTimeline;
 assert.equal(projectTiming(),null);
 const timing={version:1,basis:"local_runner_admission",deliveryPolicy:"terminal_only",firstAcceptedFrameMs:20,firstProviderStreamFrameMs:100,firstPreterminalTextFrameMs:200,terminalFrameMs:600,runnerReturnedMs:610,firstHostReplyReleaseMs:620};
 native.timeline=timing;
 assert.deepEqual(projectTiming(),timing);
 const noTerminal={...timing,firstPreterminalTextFrameMs:null,terminalFrameMs:null,runnerReturnedMs:null,firstHostReplyReleaseMs:null};
 native.timeline=noTerminal;assert.deepEqual(projectTiming(),noTerminal);
 for(const patch of [{firstAcceptedFrameMs:sentinel},{firstPreterminalTextFrameMs:-1},{runnerReturnedMs:600_001},{firstHostReplyReleaseMs:599},{basis:sentinel},{rawEvent:sentinel},{deliveryPolicy:"not_requested"}]){
  native.timeline={...timing,...patch};assert.equal(projectTiming(),null);
 }
 assert(!JSON.stringify(project({store:s,source:"authoritative_sqlite"})).includes(sentinel));
});
