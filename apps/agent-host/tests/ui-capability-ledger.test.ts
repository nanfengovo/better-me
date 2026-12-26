import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {UiCapabilityLedger} from "../src/tasks/ui-capability-ledger.js";
import {projectUiAttemptTrace,checkedProgramCapabilityTags,shadowUiCohort} from "../src/tasks/ui-capability-observation.js";

const owner="owner-fixture", runtime={source:"resolved-dispatch",executorId:"osagent",actualModelId:"fixture-model",providerLane:"api",location:"cloud",actualEffort:"high",adapterVersion:"adapter-v1",authorProtocolVersion:"reply-v1",catalogVersion:"catalog-v1",verifierVersion:"verifier-v1",runtimeTier:"native-static"} as const;
const base={version:1,taskId:"ct_"+"a".repeat(32),generation:1,turn:1,eventAt:Date.now(),runtime,route:"declarative",routeBasis:"planned",required:["numeric_binding"],experiment:"real_authorized"} as const;
const attempt=(call:number,extra:Record<string,unknown>={})=>({...base,kind:"attempt",call,firstAuthorAttempt:call===1,actualRoute:"declarative",dispatch:"confirmed",transport:"complete",contract:"accepted",coverage:"complete",failureDomain:"none",attributionEvidence:"none",...extra});
const turn=(extra:Record<string,unknown>={})=>({...base,kind:"turn",outcome:"complete",coverage:"complete",attemptCount:1,...extra});

test("existing trace projection matches generation/call/parent receipt, ignores source/user/private strings and overlapping timing",()=>{
 const trace=projectUiAttemptTrace({
  sequence:10,kind:"model",trace:{generation:2,turn:3,call:7,attempt:1,sourceIds:["private-file"]},
 },{sequence:11,kind:"receipt",detail:"secret prose",trace:{generation:2,turn:3,call:7,resultOf:10,outcome:"ok",elapsedMs:100,inputTokens:0}},
 {sequence:12,kind:"decision",detail:"private reason",trace:{generation:2,turn:3,call:7,parentSequence:10,validationOutcome:"partial",
 validationStages:[{stage:"wire_parse",elapsedMs:2,basis:"sync_wall",outcome:"returned"},{stage:"program_probe",elapsedMs:3,basis:"async_probe_wall",outcome:"returned"}],
 programCandidateTiming:{basis:"monotonic_reasoner_interval_v1",disposition:"reused",probeStartedMs:30,probeFinishedMs:48,reasonerReturnedMs:100,finalTakeWaitMs:1}}});
 assert.deepEqual(trace,{transport:"complete",contract:"partial",modelReturnMs:100,inputTokens:0,validationSyncMs:2,validationAsyncMs:3,probeOverlapMs:18,probeFinalWaitMs:1});
 assert.equal(JSON.stringify(trace).includes("private"),false);
 assert.deepEqual(projectUiAttemptTrace({sequence:10,kind:"model",trace:{generation:2,call:7}}, {sequence:11,kind:"receipt",trace:{generation:9,call:7,resultOf:10,outcome:"ok",elapsedMs:99}}),{transport:"unknown",contract:"unknown"});
 assert.deepEqual(checkedProgramCapabilityTags({receipt:{status:"init_checked",timelineChecked:true,dragChecked:true}}),[]);
});

test("owner-scoped persistent ledger deduplicates exact observations, isolates versions/models/experiments and does not retain raw runtime identities",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"ui-capability-fixture-"));
 let ledger=new UiCapabilityLedger(owner,dir);
 try{
  assert.equal(ledger.record(owner,attempt(1,{contract:"rejected",coverage:"unknown",failureDomain:"model_contract",attributionEvidence:"verified_contract_path"})),"recorded");
  assert.equal(ledger.record(owner,attempt(1,{contract:"rejected",coverage:"unknown",failureDomain:"model_contract",attributionEvidence:"verified_contract_path"})),"duplicate");
  assert.throws(()=>ledger.record(owner,attempt(1,{contract:"accepted",coverage:"complete"})),/conflict/);
  assert.throws(()=>ledger.record(owner,attempt(8,{firstAuthorAttempt:true})),/first_author_conflict/);
  assert.equal(ledger.record(owner,attempt(2,{contract:"partial",coverage:"missing_required",failureDomain:"unknown",attributionEvidence:"unknown"})),"recorded");
  assert.equal(ledger.record(owner,turn({outcome:"partial",coverage:"missing_required",attemptCount:2})),"recorded");
  assert.equal(ledger.record(owner,attempt(3,{transport:"failed",contract:"unknown",coverage:"unknown",firstAuthorAttempt:null,failureDomain:"provider_transport",attributionEvidence:"provider_receipt",inputTokens:0})),"recorded");
  assert.equal(ledger.record(owner,attempt(4,{runtime:{...runtime,verifierVersion:"verifier-v2"}})),"recorded");
  assert.equal(ledger.record(owner,attempt(5,{experiment:"synthetic_benchmark"})),"recorded");
  assert.equal(ledger.record(owner,attempt(1,{taskId:"ct_"+"b".repeat(32),contract:"rejected",coverage:"unknown",failureDomain:"harness_route",attributionEvidence:"verified_route_gate",failureStage:"delivery_scope",reasonCode:"requested_action_missing",providerWallMs:55,inputTokens:12,outputTokens:8})),"recorded");
  assert.throws(()=>ledger.record(owner,attempt(6,{contract:"rejected",coverage:"unknown",failureDomain:"model_contract",attributionEvidence:"unknown"})),/invalid/);
  assert.throws(()=>ledger.record("other-owner",attempt(6)),/owner_mismatch/);
  assert.throws(()=>ledger.record(owner,attempt(6,{rawPrompt:"NO-PRIVATE-PROMPT"})),/invalid/);
  const filter={runtime,route:"declarative",routeBasis:"planned",required:["numeric_binding"],experiment:"real_authorized"};
  const score=ledger.shadow(owner,filter);
  assert.equal(score.attempts,4);assert.equal(score.firstContract.successes,0);assert.equal(score.firstContract.evaluated,1);
  assert.equal(score.completeTurns.successes,0);assert.equal(score.completeTurns.evaluated,1);
  assert.equal(score.partialTurns,1);assert.equal(score.transportFailures,1);
  assert.equal(score.failureDomains.harness_route,1);assert.equal(score.measured.providerWallMs.total,55);
  assert.equal(score.measured.inputTokens.reported,2);assert.equal(score.measured.inputTokens.total,12);
  assert.equal(score.firstContract.status,"collecting");assert.equal(score.firstContract.posteriorMean,1/3);
  assert.equal(ledger.shadow(owner,{...filter,runtime:{...runtime,actualModelId:"unknown-model"}}).firstContract.status,"unknown");
  assert.equal(ledger.shadow(owner,{...filter,runtime:{...runtime,verifierVersion:"verifier-v2"}}).attempts,1);
  assert.equal(ledger.shadow(owner,{...filter,experiment:"synthetic_benchmark"}).attempts,1);
  assert.throws(()=>ledger.shadow("other-owner",filter),/owner_mismatch/);
  ledger.close();
  const binary=await readFile(join(dir,"ui-capability.sqlite"));
  for(const forbidden of ["fixture-model","adapter-v1","verifier-v1","ct_"+"a".repeat(32),"NO-PRIVATE-PROMPT"])assert.equal(binary.includes(Buffer.from(forbidden)),false,forbidden);
  assert.throws(()=>new UiCapabilityLedger("other-owner",dir),/owner_mismatch/);
  ledger=new UiCapabilityLedger(owner,dir);
  assert.equal(ledger.shadow(owner,filter).attempts,4);
  assert.equal(ledger.record(owner,attempt(1,{contract:"rejected",coverage:"unknown",failureDomain:"model_contract",attributionEvidence:"verified_contract_path"})),"duplicate");
 }finally{ledger.close();await rm(dir,{recursive:true,force:true});}
});

test("unknown evidence never becomes success; sparse prior is an observation, not visual-quality score",()=>{
 const score=shadowUiCohort([
  {kind:"attempt",firstAuthorAttempt:true,dispatch:"confirmed",transport:"complete",contract:"accepted",coverage:"unknown"},
  {kind:"attempt",firstAuthorAttempt:true,dispatch:"confirmed",transport:"incomplete",contract:"unknown",coverage:"unknown"},
  {kind:"attempt",firstAuthorAttempt:null,dispatch:"unknown",transport:"unknown",contract:"unknown",coverage:"unknown"},
  {kind:"turn",outcome:"partial",coverage:"missing_required"},
 ],false);
 assert.equal(score.firstContract.evaluated,0);assert.equal(score.firstContract.status,"unknown");
 assert.equal(score.completeTurns.evaluated,1);assert.equal(score.completeTurns.successes,0);
 assert.equal(score.motionQuality,"not_observed");
 assert.equal(score.comparable,false);
});

test("route mismatches do not credit planned first author; clear is owner-bound and fences old receipts",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"ui-capability-clear-"));
 let now=base.eventAt, ledger=new UiCapabilityLedger(owner,dir,()=>now);
 const filter={runtime,route:"declarative",routeBasis:"planned",required:["numeric_binding"],experiment:"real_authorized"};
 try{
  assert.equal(ledger.record(owner,attempt(1,{actualRoute:"program"})),"recorded");
  assert.equal(ledger.shadow(owner,filter).firstContract.evaluated,0);
  assert.equal(ledger.shadow(owner,filter).routeMismatch,1);
  assert.throws(()=>ledger.record(owner,attempt(2,{routeBasis:"actual",actualRoute:"program"})),/invalid/);
  const stale=new UiCapabilityLedger(owner,dir,()=>now);
  try{
   assert.throws(()=>ledger.clear("other-owner"),/owner_mismatch/);
   ledger.clear(owner);
   assert.equal(ledger.shadow(owner,filter).attempts,0);
   assert.equal(ledger.record(owner,attempt(1)),"expired");
   assert.throws(()=>stale.record(owner,attempt(2)),/epoch_changed/);
  }finally{stale.close();}
  ledger.close();now++;
  ledger=new UiCapabilityLedger(owner,dir,()=>now);
  assert.equal(ledger.record(owner,attempt(1,{eventAt:now})),"recorded");
  assert.equal(ledger.shadow(owner,filter).firstContract.successes,1);
 }finally{ledger.close();await rm(dir,{recursive:true,force:true});}
});

test("direct adapter sidecar separates dispatch request from reported identity and never credits conflicting or copied receipts",async()=>{
 const {recordDirectProviderDispatch,recordProviderObservation,providerObservation}=await import("../src/tasks/provider-observation.js");
 const {shadowCohortForReceipt}=await import("../src/kernel/ui-capability-shadow.js");
 const make=(report:Parameters<typeof recordDirectProviderDispatch>[1]["report"])=>{
  const output={text:"synthetic"};
  recordDirectProviderDispatch(output,{adapter:"deepseek-chat-completions-v1",transport:"sse",requestedModel:"asked-model",requestedEffort:"high",report});
  recordProviderObservation(output,{wallMs:1,effort:"high"});
  return providerObservation(output)!;
 };
 const confirmed=make({reportedModel:"reported-model",modelEvidence:"protocol_reported"});
 const disputed=make({reportedModel:null,modelEvidence:"conflicting"});
 const absent=make({reportedModel:null,modelEvidence:"not_reported"});
 const c=shadowCohortForReceipt("declarative",confirmed,"synthetic_benchmark");
 const d=shadowCohortForReceipt("declarative",disputed,"synthetic_benchmark");
 const a=shadowCohortForReceipt("declarative",absent,"synthetic_benchmark");
 assert.equal(c.runtime.actualModelId,"reported-model");assert.equal(c.runtime.dispatchModelId,"asked-model");
 assert.equal(c.runtime.authorProtocolVersion,"reply-document-v1.1","changed author contract must not be pooled with earlier attempts");
 assert.equal(c.runtime.actualEffort,"unknown");assert.equal(c.runtime.requestedEffort,"high");
 assert.equal(d.runtime.actualModelId,null);assert.equal(d.runtime.modelEvidence,"conflicting");
 assert.equal(a.runtime.actualModelId,null);assert.equal(a.runtime.modelEvidence,"not_reported");
 assert.equal(shadowCohortForReceipt("declarative",{...confirmed},"synthetic_benchmark").runtime.dispatchModelId,undefined);
 const dir=await mkdtemp(join(tmpdir(),"ui-dispatch-proof-"));
 const ledger=new UiCapabilityLedger(owner,dir);
 try{
  assert.equal(ledger.record(owner,attempt(1,{...c,coverage:"unknown"})),"recorded");
  assert.equal(ledger.record(owner,attempt(2,{...d,coverage:"unknown"})),"recorded");
  assert.equal(ledger.record(owner,attempt(3,{...a,coverage:"unknown"})),"recorded");
  for(const cell of [c,d,a]){const score=ledger.shadow(owner,cell);assert.equal(score.attempts,1);assert.equal(score.firstContract.evaluated,0);}
  assert.throws(()=>ledger.record(owner,attempt(4,{...d,runtime:{...d.runtime,actualModelId:"forged"},coverage:"unknown"})),/invalid/);
  ledger.close();
  const bytes=await readFile(join(dir,"ui-capability.sqlite"));
  assert.equal(bytes.includes(Buffer.from("asked-model")),false);
  assert.equal(bytes.includes(Buffer.from("reported-model")),false);
 }finally{ledger.close();await rm(dir,{recursive:true,force:true});}
});

test("OpenCode successful launch identity is a distinct request-only cohort, not a provider model receipt",async()=>{
 const {recordOpenCodeLaunchIdentity,recordCompletedNativeDispatch}=await import("../src/native-tools/dispatch-observation.js");
 const {shadowCohortForReceipt}=await import("../src/kernel/ui-capability-shadow.js");
 const launch={},nativeDispatch={dispatchId:"fixture-dispatch",mode:"one-shot-isolated",providerSessionObserved:false} as const;
 recordOpenCodeLaunchIdentity(launch,["run","--model","betterme/requested-native-model"],true);
 recordCompletedNativeDispatch(nativeDispatch,launch);
 const obs={wallMs:1,nativeDispatch};
 const filter=shadowCohortForReceipt("program",obs,"synthetic_benchmark");
 assert.equal(filter.runtime.executorId,"opencode");
 assert.equal(filter.runtime.providerLane,"native_cli");
 assert.equal(filter.runtime.adapterVersion,"opencode-openai-responses-v1");
 assert.equal(filter.runtime.dispatchModelId,"requested-native-model");
 assert.equal(filter.runtime.actualModelId,null);
 assert.equal(filter.runtime.modelEvidence,"cli_argument");
 assert.equal(filter.runtime.actualEffort,"unknown");
 assert.equal(shadowCohortForReceipt("program",structuredClone(obs),"synthetic_benchmark").runtime.dispatchModelId,undefined);
 const dir=await mkdtemp(join(tmpdir(),"ui-native-dispatch-proof-"));
 const ledger=new UiCapabilityLedger(owner,dir);
 try{
  assert.equal(ledger.record(owner,attempt(1,{...filter,actualRoute:"program",coverage:"unknown"})),"recorded");
  assert.equal(ledger.shadow(owner,filter).attempts,1);
  assert.equal(ledger.shadow(owner,filter).firstContract.evaluated,0);
  assert.throws(()=>ledger.record(owner,attempt(2,{...filter,runtime:{...filter.runtime,actualModelId:"forged"},actualRoute:"program",coverage:"unknown"})),/invalid/);
  ledger.close();
  const bytes=await readFile(join(dir,"ui-capability.sqlite"));
  assert.equal(bytes.includes(Buffer.from("requested-native-model")),false);
  assert.equal(bytes.includes(Buffer.from("fixture-dispatch")),false);
 }finally{ledger.close();await rm(dir,{recursive:true,force:true});}
});
