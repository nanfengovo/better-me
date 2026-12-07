import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { CareerTaskSchema, careerRuntimeBinding, type CareerTaskCreate, type CareerTaskDecision } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { assessScopedCapability } from "../src/kernel/capability-discovery.js";
import { careerDecisionState, reusableCareerObservation } from "../src/kernel/career-decision.js";
import type { Store } from "../src/kernel/kernel-helpers.js";
import { recordProviderObservation } from "../src/tasks/provider-observation.js";

const access={session:"synthetic-decision-owner",valid:async()=>true};
const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"ollama",model:"offline-fixture",baseUrl:"http://127.0.0.1:11434/v1"}});
const input:CareerTaskCreate={workspaceKey:"synthetic-decision",idempotencyKey:"decision-reuse",consent:true,runtimeBinding:binding,objective:"核对合成岗位与原简历",job:{title:"测试工程师",company:"虚构",description:"协助测试。"},resume:{id:"r",name:"合成",sourceFingerprint:"v1",fields:[{id:"f",originalText:"参与测试。",targetRef:{kind:"profile_headline",locale:"zh"}}]},budget:{maxModelCalls:4,maxToolCalls:3,maxActiveMs:60_000}};
const readJob={kind:"tool",tool:"read_job"} as const;
const readResume={kind:"tool",tool:"read_resume",id:"f"} as const;
const draft={kind:"draft",patches:[],unknowns:["个人贡献尚未确认。"]};
async function settled(kernel:AgentTaskKernel,id:string){
  for(let n=0;n<500;n++){const task=CareerTaskSchema.parse(await kernel.readTask(id));if(task.status!=="running")return task;await delay(8);}
  throw Error("task_not_settled");
}

test("career decision state gives rejection-specific corrections for draft and authorized file errors", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-recovery-hints-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const task = await kernel.createTask(input, access);
  const store: Store = { schema: 1, task, grants: [], inputHash: "synthetic", recent: [], runGeneration: 1 };
  const discovery = assessScopedCapability(task, { versions: [], blocked: [] }, { modelCalls: 2, toolCalls: 1, activeMs: 60_000 });
  assert.equal(careerDecisionState(store, discovery).recoveryHint, null);

  const cases = [
    ["one_sentence_change_per_patch", /one sentence.*verbatim/i],
    ["unsupported_technology_or_entity", /remove the unsupported technology.*cite the exact/i],
    ["unsupported_number", /original number, unit, and attribution/i],
    ["unsupported_scope", /responsibility, environment, and outcomes/i],
    ["unsupported_scope_upgrade", /responsibility, environment, and outcomes/i],
    ["review_requires_observed_jd_decomposition", /decompose_job.*requirementId.*review_evidence/i, "review_evidence"],
    ["path_denied", /grant-relative path returned by list_directory/i, "read_file"],
    ["range_invalid", /1-based line range.*UTF-16 offset/i, "read_file"],
    ["file_type_denied", /different allowlisted source or text file/i, "read_file"],
    ["sensitive_content", /different authorized, non-sensitive source/i, "read_file"],
    ["file_too_large", /smaller authorized source file.*before paging/i, "read_file"],
  ] as const;
  for (const [code, expected, tool] of cases) {
    const observation = tool
      ? { runGeneration: 1, status: "observed", tool, call: 1, result: { error: code } }
      : { runGeneration: 1, decisionRejected: code, modelCall: 1 };
    const state = careerDecisionState({ ...store, recent: [observation] }, discovery);
    assert.equal(state.lastFailure?.code, code);
    assert.match(state.recoveryHint ?? "", expected, code);
  }
});
test("ordinary career investigation preserves its final decision against a sibling on the shared root",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-career-shared-closing-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  t.after(async()=>{release.resolve();await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask({kind:"free_chat",workspaceKey:input.workspaceKey,objective:"合成共享任务",conversation:{messages:[{id:"u1",role:"user",content:"核对资料"}]},runtimeBinding:binding,consent:true,idempotencyKey:"shared-closing-root",budget:{maxModelCalls:3,maxToolCalls:5,maxActiveMs:60_000}},access);
  let task=await kernel.createTask({...input,parentTaskId:root.id,budget:undefined,idempotencyKey:"shared-closing-child"},access),calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"shared-closing",reasoner:async()=>{
    if(++calls===1)return JSON.stringify(readJob);
    if(calls===2){entered.resolve();await release.promise;return JSON.stringify(readResume);}
    return JSON.stringify(draft);
  }},access);
  await entered.promise;
  const ready=await kernel.readTask(root.id);
  try{
    await assert.rejects(kernel.run(root.id,"start",{expectedRevision:ready.revision,sourceFingerprint:root.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"shared-closing",reasoner:async()=>"{}"},access),/model_call_budget/);
  }finally{release.resolve();}
  task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.rootLedger?.usage.modelCalls,3);
});
test("observed decision latency stops an unaffordable next send without losing collected evidence",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-career-time-budget-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=await kernel.createTask({...input,idempotencyKey:"career-time-budget",budget:{maxModelCalls:4,maxToolCalls:5,maxActiveMs:10_000}},access),calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"time-budget-fixture",reasoner:async()=>{
    const output={text:JSON.stringify([readJob,readResume,draft][calls++])};
    recordProviderObservation(output,{wallMs:12_000});return output;
  }},access);task=await settled(kernel,task.id);
  assert.equal(task.status,"budget_exhausted",task.error??task.status);assert.equal(task.error,"career_closing_budget");assert.equal(calls,1);
  assert.ok(task.events.some(item=>item.kind==="budget"&&item.detail.includes("Estimated next decision 12000ms")));
  assert.equal(task.usage.modelCalls,1);assert.equal(task.evidence.some(item=>item.kind==="job"),true);
});
test("closing decision refuses costly exploration, keeps evidence, and explicitly resumes immutable observations after restart",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-career-closure-"));
  let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const config={...input,idempotencyKey:"closing-resume",materials:[{id:"notes",label:"合成说明",kind:"user_statement" as const,text:"本人参与测试。"}],budget:{maxModelCalls:3,maxToolCalls:4,maxActiveMs:60_000}};
  let task=CareerTaskSchema.parse(await kernel.createTask(config,access)),calls=0;
  const runtimeFingerprint="closing-resume-fixture";
  const request=()=>({expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,consent:true as const,runtimeBinding:binding});
  await kernel.run(task.id,"start",request(),{runtimeFingerprint,reasoner:async prompt=>{
    const ctx=JSON.parse(prompt.split("\n\n").at(-1)!);calls++;
    if(calls===3){assert.equal(ctx.decisionState.closingPlan.closingOnly,true);assert.equal(ctx.decisionState.groundingInputs.minimumPresent,true);}
    return JSON.stringify([readJob,readResume,{kind:"tool",tool:"read_material",id:"notes"}][calls-1]);
  }},access);
  task=await settled(kernel,task.id);assert.equal(task.status,"budget_exhausted");assert.equal(task.error,"career_closing_budget");assert.equal(task.usage.toolCalls,2);assert.equal(task.draft,undefined);
  const before=task.evidence.map(e=>e.id);await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  task=CareerTaskSchema.parse(await kernel.readTask(task.id));task=CareerTaskSchema.parse(await kernel.budget(task.id,task.revision,{...config.budget,maxModelCalls:5},access));
  let resumed=0;await kernel.run(task.id,"resume",request(),{runtimeFingerprint,reasoner:async prompt=>{
    const ctx=JSON.parse(prompt.split("\n\n").at(-1)!);if(++resumed===1)return JSON.stringify(readJob);
    assert.equal(ctx.decisionState.thisRun.reusedExactReads,1);assert.equal(ctx.usage.toolCalls,2);assert.equal(ctx.decisionState.closingPlan.closingOnly,true);return JSON.stringify(draft);
  }},access);task=await settled(kernel,task.id);
  assert.equal(task.status,"awaiting_review",task.error);assert.deepEqual(task.evidence.map(e=>e.id),before);assert.equal(task.usage.modelCalls,5);assert.equal(task.usage.toolCalls,2);
  assert.equal(task.resume.fields[0]!.originalText,"参与测试。");
});
test("a capability build is deferred before generation if it would consume the finishing decision",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-career-closure-build-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=CareerTaskSchema.parse(await kernel.createTask({...input,idempotencyKey:"closing-build",materials:[{id:"m",label:"合成",kind:"source",text:"alpha\nbeta"}],toolPolicy:{allowBuild:true,installedVersionIds:[]},budget:{maxModelCalls:4,maxToolCalls:20,maxActiveMs:60_000}},access)),calls=0,builds=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,consent:true,runtimeBinding:binding},{runtimeFingerprint:"closing-build",reasoner:async prompt=>{
    if(prompt.includes("BETTERME_TOOL_BUILD_V1")){builds++;throw Error("generation_not_expected");}
    const ctx=JSON.parse(prompt.split("\n\n").at(-1)!);calls++;
    if(calls===4){assert.equal(ctx.decisionState.lastFailure.code,"career_closing_budget");assert.equal(ctx.decisionState.closingPlan.closingOnly,true);}
    return JSON.stringify([readJob,readResume,{kind:"tool",tool:"build_tool",id:"material-lines-v1"},draft][calls-1]);
  }},access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.usage.toolCalls,2);assert.equal(builds,0);assert.equal(calls,4);assert.deepEqual(task.tools,[]);
});
test("a failed source generation cannot take the final career decision as a repair attempt",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-career-closure-repair-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=CareerTaskSchema.parse(await kernel.createTask({...input,idempotencyKey:"closing-repair",materials:[{id:"m",label:"合成",kind:"source",text:"alpha\nbeta"}],toolPolicy:{allowBuild:true,installedVersionIds:[]},budget:{maxModelCalls:5,maxToolCalls:20,maxActiveMs:60_000}},access)),decisions=0,builds=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,consent:true,runtimeBinding:binding},{runtimeFingerprint:"closing-repair",reasoner:async prompt=>{
    if(prompt.includes("BETTERME_TOOL_BUILD_V1")){builds++;return "invalid result";}
    const ctx=JSON.parse(prompt.split("\n\n").at(-1)!);decisions++;
    if(decisions===3)assert.equal(ctx.decisionState.capabilityActionBudget.canBuildAndFinish,true);
    if(decisions===4){assert.equal(ctx.decisionState.lastFailure.code,"career_closing_budget");assert.equal(ctx.decisionState.closingPlan.closingOnly,true);}
    return JSON.stringify([readJob,readResume,{kind:"tool",tool:"build_tool",id:"material-lines-v1"},draft][decisions-1]);
  }},access);task=await settled(kernel,task.id);assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.usage.modelCalls,5);assert.equal(task.usage.toolCalls,3);assert.equal(builds,1);assert.equal(decisions,4);assert.deepEqual(task.tools,[]);
});
test("exact fixed reads reuse one receipt; model decides how to finish with its actual remaining budget",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-career-decision-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=await kernel.createTask(input,access),calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,consent:true,runtimeBinding:binding},{runtimeFingerprint:"synthetic-decision",reasoner:async prompt=>{
    const state=JSON.parse(prompt.split("\n\n").at(-1)!);calls++;
    assert.ok(state.recentObservations.every((row:{kind?:string})=>row.kind!=="career_model_receipt"&&row.kind!=="career_internal_tool_result"));
    if(calls===3){
      const reused=state.recentObservations.at(-1),original=state.recentObservations.find((row:{call?:number})=>row.call===reused.originalCall);
      assert.equal(reused.kind,"career_observation_reuse");assert.equal(reused.originalCall,1);
      assert.deepEqual(reused.evidenceIds,original.evidenceIds);assert.equal(state.decisionState.thisRun.reusedExactReads,1);
      assert.equal(state.usage.toolCalls,1);
      assert.equal(state.decisionState.noProgress.originalCall,1);
      assert.match(state.decisionState.noProgress.hint,/different/i);
    }
    if(calls===4){assert.equal(state.decisionState.remainingAfterDecision.modelCalls,0);assert.equal(state.decisionState.groundingInputs.minimumPresent,true);
      assert.equal(state.fieldManifest[0].sourceStatus,"complete");assert.equal(state.fieldManifest[0].readAction,undefined);
      assert.equal(state.decisionState.noProgress,null);}
    const output={text:JSON.stringify([readJob,readJob,readResume,draft][calls-1])};
    recordProviderObservation(output,{wallMs:2,inputTokens:100,outputTokens:10});
    return output;
  }},access);
  for(let n=0;n<500;n++){task=CareerTaskSchema.parse(await kernel.readTask(task.id));if(task.status!=="running")break;await delay(8);}
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.usage.modelCalls,4);assert.equal(task.usage.toolCalls,2);assert.equal(task.evidence.length,2);
  const archived=JSON.parse(await readFile(path.join(directory,task.id+".json"),"utf8")) as Store;
  const rows=archived.recent as Record<string,unknown>[],receipts=rows.filter(row=>row.kind==="career_model_receipt");
  assert.deepEqual(receipts.map(row=>[row.modelCall,row.disposition]),[[1,"tool_dispatched"],[2,"reused"],[3,"tool_dispatched"],[4,"draft"]]);
  assert.ok(receipts.every(row=>row.late===false&&row.providerCallOrdinal===row.modelCall&&!Object.hasOwn(row,"output")));
  assert.equal(reusableCareerObservation(archived,readJob)?.originalCall,1);
  assert.equal(reusableCareerObservation({...archived,runGeneration:archived.runGeneration+1},readJob),undefined);
  assert.equal(reusableCareerObservation(archived,{...readJob,startLine:2}),undefined);
  assert.equal(reusableCareerObservation(archived,{kind:"tool",tool:"read_file",id:"dir",path:"a.txt"} as Extract<CareerTaskDecision,{kind:"tool"}>),undefined);
  const changed=structuredClone(archived);changed.task.evidence.find(row=>row.sourceId==="job")!.excerpt="different";
  assert.equal(reusableCareerObservation(changed,readJob),undefined);
  const duplicate=structuredClone(archived);duplicate.recent.push(rows.find(row=>row.call===1));
  assert.equal(reusableCareerObservation(duplicate,readJob),undefined);
});

test("a rejected field read and premature draft expose exact scoped recovery choices without automatically dispatching",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-career-recovery-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const personal={id:"notes",label:"合成本人说明",kind:"user_statement" as const,text:"本人参与回执测试。"};
  let task=await kernel.createTask({...input,idempotencyKey:"recovery",materials:[personal],budget:{maxModelCalls:6,maxToolCalls:4,maxActiveMs:60_000}},access),calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,consent:true,runtimeBinding:binding},{runtimeFingerprint:"synthetic-recovery",reasoner:async prompt=>{
    const ctx=JSON.parse(prompt.split("\n\n").at(-1)!),state=ctx.decisionState;calls++;
    const allResume={kind:"tool",tool:"read_resume"};
    if(calls===1){
      assert.deepEqual(state.missingRequiredReads,[readJob,allResume]);
      assert.deepEqual(ctx.fieldManifest[0].readAction,readResume);
      assert.equal(ctx.fieldManifest[0].draftAnchorId,undefined,"an unread field is not a draft anchor");
      assert.deepEqual(ctx.materialManifest[0].readAction,{kind:"tool",tool:"read_material",id:"notes"});
      return JSON.stringify(readJob);
    }
    if(calls===2)return JSON.stringify({kind:"tool",tool:"read_resume",id:"profile_headline"});
    if(calls===3){
      assert.equal(state.lastFailure.code,"field_not_granted");assert.equal(state.lastFailure.tool,"read_resume");
      assert.deepEqual(state.missingRequiredReads,[allResume]);
      assert.equal(ctx.usage.toolCalls,2,"Host has not dispatched a correction");
      return JSON.stringify(draft);
    }
    if(calls===4){
      assert.equal(state.lastFailure.code,"read_job_and_resume_first");
      assert.deepEqual(state.missingRequiredReads,[allResume]);
      assert.equal(ctx.usage.toolCalls,2,"premature draft did not automatically read or modify anything");
      return JSON.stringify(ctx.fieldManifest[0].readAction);
    }
    if(calls===5){
      assert.equal(state.lastFailure,null);assert.deepEqual(state.missingRequiredReads,[]);
      assert.equal(ctx.fieldManifest[0].sourceStatus,"complete");assert.equal(ctx.fieldManifest[0].readAction,undefined);
      assert.deepEqual(state.unreadMaterials,[{id:"notes",kind:"user_statement"}]);
      return JSON.stringify(ctx.materialManifest[0].readAction);
    }
    assert.equal(state.groundingInputs.minimumPresent,true);assert.ok(ctx.evidence.some((e:{sourceId:string})=>e.sourceId==="material:notes"));
    assert.deepEqual(state.unreadMaterials,[]);assert.equal(ctx.materialManifest[0].sourceStatus,"complete");
    const original=ctx.evidence.find((e:{sourceId:string})=>e.sourceId==="resume:f");
    const personal=ctx.evidence.find((e:{sourceId:string})=>e.sourceId==="material:notes");
    assert.equal(ctx.fieldManifest[0].draftAnchorId,original.id);
    const anchor={fieldId:"f",targetRef:ctx.fieldManifest[0].targetRef,originalText:original.excerpt,evidenceIds:[original.id]};
    assert.deepEqual(state.personalEvidenceIds,[personal.id]);
    const evidenceIds=[...anchor.evidenceIds,personal.id];
    return JSON.stringify({kind:"draft",patches:[{...anchor,proposedText:"本人参与回执测试。",evidenceIds,rationale:"经本人材料核对",sentences:[{text:"本人参与回执测试。",evidenceIds}]}],unknowns:[]});
  }},access);
  for(let n=0;n<500;n++){task=CareerTaskSchema.parse(await kernel.readTask(task.id));if(task.status!=="running")break;await delay(8);}
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,6);assert.equal(task.usage.toolCalls,4);assert.equal(task.evidence.length,3);
  const archived=JSON.parse(await readFile(path.join(directory,task.id+".json"),"utf8"));
  const attempts=archived.recent.filter((row:{request?:unknown})=>row.request);
  assert.deepEqual(attempts.map((row:{request:unknown})=>row.request),[readJob,{kind:"tool",tool:"read_resume",id:"profile_headline"},readResume,{kind:"tool",tool:"read_material",id:"notes"}]);
  assert.equal(attempts[1].result.error,"field_not_granted");
  assert.ok(archived.recent.some((row:{decisionRejected?:string})=>row.decisionRejected==="read_job_and_resume_first"));
  assert.equal(task.resume.fields[0]!.originalText,input.resume.fields[0]!.originalText);
  assert.equal(task.draft!.patches[0]!.proposedText,"本人参与回执测试。");
});

test("ordinary Agent can explicitly select a mounted whole-field anchor; wrong anchors and invented supporting IDs do not authorize a draft",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-anchored-decision-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const personal={id:"notes",label:"合成本人说明",kind:"user_statement" as const,text:"本人参与回执测试。"};
  let task=await kernel.createTask({...input,idempotencyKey:"anchored",materials:[personal],budget:{maxModelCalls:6,maxToolCalls:3,maxActiveMs:60_000}},access),calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,consent:true,runtimeBinding:binding},{runtimeFingerprint:"synthetic-anchored",reasoner:async prompt=>{
    const ctx=JSON.parse(prompt.split("\n\n").at(-1)!);calls++;
    if(calls===1){assert.equal(ctx.fieldManifest[0].draftAnchorId,undefined);return JSON.stringify(readJob);}
    if(calls===2)return JSON.stringify(readResume);
    if(calls===3)return JSON.stringify({kind:"tool",tool:"read_material",id:"notes"});
    const original=ctx.evidence.find((e:{sourceId:string})=>e.sourceId==="resume:f"),personal=ctx.evidence.find((e:{sourceId:string})=>e.sourceId==="material:notes");
    assert.equal(ctx.fieldManifest[0].draftAnchorId,original.id);
    if(calls===5)assert.equal(ctx.decisionState.lastFailure.code,"draft_anchor_unavailable");
    if(calls===6)assert.equal(ctx.decisionState.lastFailure.code,"unknown_evidence");
    return JSON.stringify({kind:"draft_from_anchor",patches:[{anchorEvidenceId:calls===4?personal.id:original.id,proposedText:"本人参与回执测试。",supportingEvidenceIds:[calls===5?"ev_not_observed":personal.id],rationale:"经本人说明核对"}],unknowns:[]});
  }},access);
  for(let n=0;n<500;n++){task=CareerTaskSchema.parse(await kernel.readTask(task.id));if(task.status!=="running")break;await delay(8);}
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,6);assert.equal(task.usage.toolCalls,3);
  const patch=task.draft!.patches[0]!,original=task.evidence.find(e=>e.sourceId==="resume:f")!,personalEvidence=task.evidence.find(e=>e.sourceId==="material:notes")!;
  assert.deepEqual({fieldId:patch.fieldId,targetRef:patch.targetRef,originalText:patch.originalText,proposedText:patch.proposedText,evidenceIds:patch.evidenceIds},
    {fieldId:"f",targetRef:input.resume.fields[0]!.targetRef,originalText:"参与测试。",proposedText:"本人参与回执测试。",evidenceIds:[original.id,personalEvidence.id]});
  assert.deepEqual(patch.sentences,[{text:"本人参与回执测试。",evidenceIds:[original.id,personalEvidence.id]}]);
  assert.equal(task.resume.fields[0]!.originalText,"参与测试。");
  const archive=JSON.parse(await readFile(path.join(directory,task.id+".json"),"utf8"));
  assert.deepEqual(archive.recent.filter((r:{decisionRejected?:string})=>r.decisionRejected).map((r:{decisionRejected:string})=>r.decisionRejected),["draft_anchor_unavailable","unknown_evidence"]);
});
