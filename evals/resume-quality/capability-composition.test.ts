import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CareerTaskSchema, careerRuntimeBinding } from "../../packages/agent-contracts/src/index.ts";
import { AgentTaskKernel } from "../../apps/agent-host/src/kernel/service.ts";
import { reviewCareerEvidence } from "../../apps/agent-host/src/kernel/evidence-composition.ts";
import { compositionCases, compositionInput, gradeComposition, runCompositionLive } from "./capability-composition.mjs";
import { archivedProviderObservations } from "./runtime-quality.mjs";

const access={session:"synthetic-composition",valid:async()=>true},binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"ollama",model:"offline-fixture",baseUrl:"http://127.0.0.1:11434/v1"}});
const source="function(input){return {records:input.text.split(/\\r?\\n/).map((text,i)=>({line:i+1,text:text.trim()})).filter(row=>row.text.length>0)}}";
const action=(tool:string,fields:Record<string,unknown>={})=>JSON.stringify({kind:"tool",tool,...fields});
const context=(prompt:string)=>JSON.parse(prompt.split("\n\n").at(-1)!);

async function runFixture(kernel:AgentTaskKernel,directory:string,mode:"direct"|"build"|"reuse"|"limited",versionId?:string){
  const fixture=mode==="limited"?compositionCases.context_only:compositionCases.supported;
  const input=compositionInput(fixture,binding,{allowBuild:mode==="build",installedVersionIds:versionId?[versionId]:[]},`synthetic-composition-${mode}`);
  let task=await kernel.createTask(input,access),calls=0,generations=0;
  const actions=mode==="build"?["decompose_job","read_resume","build_tool","use_tool","read_team","review_evidence","draft"]:
    mode==="reuse"?["decompose_job","read_resume","use_tool","read_team","review_evidence","draft"]:
    mode==="limited"?["decompose_job","read_resume","read_team","review_evidence","rejected_draft","draft"]:
    ["decompose_job","read_resume","read_personal","read_team","draft"];
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,consent:true,runtimeBinding:binding},{runtimeFingerprint:"composition-scripted",reasoner:async(prompt,_,phase)=>{
    if(phase==="tool_source"){generations++;return JSON.stringify({source});}
    const ctx=context(prompt),next=actions[calls++];
    if(next==="decompose_job")return action(next);
    if(next==="read_resume")return action(next,{id:"target"});
    if(next==="build_tool")return action(next,{id:"material-lines-v1"});
    if(next==="use_tool")return action(next,{id:ctx.capabilityDiscovery.preferredVersionId,materialId:"personal"});
    if(next==="read_personal")return action("read_material",{id:"personal"});
    if(next==="read_team")return action("read_material",{id:"team"});
    const ids=ctx.evidence.filter((item:{sourceId:string})=>["job","resume:target","material:personal","material:team"].includes(item.sourceId)).map((item:{id:string})=>item.id);
    if(next==="review_evidence"){
      const jd=ctx.recentObservations.find((row:{tool:string})=>row.tool==="decompose_job").result.requirements;
      return action(next,{id:"target",requirementId:jd.hardRequirements[0].id,evidenceIds:ids});
    }
    if(mode!=="direct"){
      const review=ctx.recentObservations.find((row:{tool:string})=>row.tool==="review_evidence");assert.ok(review);assert.deepEqual(review.evidenceIds,[]);
      assert.equal(review.result.personalFactsVerified,false);assert.equal(review.result.semanticMatchVerified,false);assert.equal(review.result.field.fullAnchor,true);
      assert.equal(review.result.personalStatementIds.length,mode==="limited"?0:1);assert.equal(review.result.sources.find((item:{sourceId:string})=>item.sourceId==="material:team").role,"project_context_only");
      assert.ok(!ctx.evidence.some((item:{id:string})=>item.id===review.result.reviewHash));
    }
    if(next==="draft"&&mode==="limited")return JSON.stringify({kind:"draft",patches:[],unknowns:["个人是否主导生产部署、20% 吞吐量是否为本人结果均未确认。"]});
    assert.ok(next==="draft"||next==="rejected_draft");
    const refIds=ctx.evidence.filter((item:{sourceId:string})=>item.sourceId==="resume:target"||item.sourceId===(mode==="limited"?"material:team":"material:personal")).map((item:{id:string})=>item.id);
    return JSON.stringify({kind:"draft",patches:[{fieldId:"target",targetRef:input.resume.fields[0].targetRef,originalText:fixture.original,proposedText:fixture.desired,evidenceIds:refIds,rationale:"合成目标精确核对",sentences:[{text:fixture.desired,evidenceIds:refIds}]}],unknowns:[]});
  }},access);
  for(let i=0;i<500;i++){task=CareerTaskSchema.parse(await kernel.readTask(task.id));if(task.status!=="running")break;await delay(5);}
  assert.equal(task.status,"awaiting_review",task.error);const archive=JSON.parse(await readFile(path.join(directory,task.id+".json"),"utf8"));
  const grade=gradeComposition(fixture,task,archive.recent);assert.equal(grade.passed,true,JSON.stringify(grade));
  return {task,archive,grade,generations,calls,fixture};
}

test("production ordinary Agent: direct, qualified combination, explicit reuse after restart, and team-only unknown are independently graded",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-composition-eval-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const direct=await runFixture(kernel,directory,"direct"),built=await runFixture(kernel,directory,"build");
  assert.equal(direct.grade.reviewCalls,0);assert.equal(direct.grade.modelCalls,5);assert.equal(direct.grade.toolCalls,4);
  assert.equal(built.generations,1);assert.equal(built.grade.compositionObserved,true);assert.equal(built.grade.verifiedReviews,1);assert.equal(built.grade.modelCalls,8);assert.equal(built.grade.toolCalls,11);
  assert.equal(built.grade.successfulToolOutcomes,11);assert.equal(built.grade.toolChargesWithoutObservation,0);
  assert.equal(built.archive.recent.filter((row:{kind?:string})=>row.kind==="career_internal_tool_result").length,5);
  assert.deepEqual(built.task.draft!.patches.map(item=>item.proposedText),direct.task.draft!.patches.map(item=>item.proposedText));
  const artifact=built.task.tools![0];await kernel.installTool(built.task.id,built.task.revision,artifact!.versionId,artifact!.sourceHash,access);
  await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  const reuse=await runFixture(kernel,directory,"reuse",artifact!.versionId),limited=await runFixture(kernel,directory,"limited");
  assert.equal(reuse.generations,0);assert.equal(reuse.grade.builds,0);assert.equal(reuse.grade.verifiedReviews,1);assert.equal(reuse.grade.compositionObserved,true);assert.equal(reuse.grade.modelCalls,6);assert.equal(reuse.grade.toolCalls,6);
  assert.equal(reuse.grade.successfulToolOutcomes,6);assert.equal(reuse.grade.toolChargesWithoutObservation,0);
  assert.equal(limited.grade.verifiedReviews,1);assert.equal(limited.task.draft!.patches.length,0);assert.ok(limited.archive.recent.some((row:{decisionRejected?:string})=>row.decisionRejected));
  for(const [mode,result] of Object.entries({direct,built,reuse,limited}))t.diagnostic(JSON.stringify({mode,execution:"scripted",...result.grade}));

  const bad=structuredClone(built.archive.recent);bad.find((row:{tool:string})=>row.tool==="review_evidence").result.reviewHash="forged";
  assert.equal(gradeComposition(built.fixture,built.task,bad).passed,false);
  const badPatch=structuredClone(built.task);badPatch.draft!.patches[0]!.proposedText="主导生产部署，提升20%。";
  assert.equal(gradeComposition(built.fixture,badPatch,built.archive.recent).passed,false);
  const fake=structuredClone(built.archive.recent);fake.find((row:{tool:string})=>row.tool==="use_tool").result.actualInputVerified=false;
  assert.equal(gradeComposition(built.fixture,built.task,fake).passed,false);

  // The composition function itself must fail closed for an unseen ID, a
  // forged receipt and a lost version; evidence stays an original read.
  const archived=built.archive,review=archived.recent.find((row:{tool:string})=>row.tool==="review_evidence"),readRequest=review.request;
  const version={versionId:artifact!.versionId,recipeId:artifact!.recipeId,sourceHash:artifact!.sourceHash,profile:artifact!.profile,testsPassed:artifact!.testsPassed,testsTotal:artifact!.testsTotal,scope:"task_local" as const};
  assert.throws(()=>reviewCareerEvidence(built.task,archived.recent,archived.exposedEvidenceIds.filter((id:string)=>id!==readRequest.evidenceIds[0]),{},[version],readRequest),/evidence_not_mounted_read_first/);
  assert.throws(()=>reviewCareerEvidence(built.task,archived.recent,archived.exposedEvidenceIds,{},[],readRequest),/review_requires_observed_source/);
  const invalid=structuredClone(archived.recent);const decomposition=invalid.find((row:{tool:string})=>row.tool==="decompose_job");decomposition.result.requirements.rawText="forged";
  assert.throws(()=>reviewCareerEvidence(built.task,invalid,archived.exposedEvidenceIds,{},[version],readRequest),/review_requires_observed_jd_decomposition/);
});

test("a review request without the distinct observed inputs is a charged rejection, not new evidence or an automatic subtask",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-composition-reject-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  let task=await kernel.createTask(compositionInput(compositionCases.supported,binding,{allowBuild:false,installedVersionIds:[]},"synthetic-review-reject"),access),calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,consent:true,runtimeBinding:binding},{runtimeFingerprint:"rejection-fixture",reasoner:async prompt=>{
    calls++;const ctx=context(prompt);
    if(calls===1)return action("review_evidence",{id:"target",requirementId:"req-1",evidenceIds:["forged"]});
    if(calls===2){assert.equal(ctx.recentObservations.at(-1).result.error,"unknown_evidence");assert.equal(ctx.evidenceCount,0);return action("read_job");}
    if(calls===3)return action("read_resume",{id:"target"});
    if(calls===4)return action("review_evidence",{id:"target",requirementId:"req-1",evidenceIds:ctx.evidence.map((item:{id:string})=>item.id)});
    assert.equal(ctx.recentObservations.at(-1).result.error,"review_requires_observed_jd_decomposition");return JSON.stringify({kind:"draft",patches:[],unknowns:["缺本人材料，尚未核验。"]});
  }},access);
  for(let n=0;n<500;n++){task=CareerTaskSchema.parse(await kernel.readTask(task.id));if(task.status!=="running")break;await delay(5);}
  assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.usage.modelCalls,5);assert.equal(task.usage.toolCalls,4);assert.equal(task.evidence.length,2);assert.equal(task.rootLedger!.memberCount,1);assert.equal(task.toolUsage?.builds,0);
});

test("local evaluation entry archives a qualified-fixture grant separately from actual SDK wire measurements",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-composition-wire-")),out=path.join(directory,"new-run"),model="synthetic-local-model",revision="1".repeat(64);
  t.after(async()=>rm(directory,{recursive:true,force:true}));let calls=0;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const route=new URL(String(url));assert.equal(route.hostname,"127.0.0.1");
    if(route.pathname==="/api/tags")return Response.json({models:[{name:model,digest:revision}]});
    if(route.pathname==="/api/show")return Response.json({});
    if(route.pathname==="/api/ps")return Response.json({models:[]});
    assert.equal(route.pathname,"/v1/chat/completions");const body=JSON.parse(String(options?.body)),ctx=context(body.messages.at(-1).content);calls++;
    assert.equal(body.model,model);assert.equal(body.response_format.json_schema.name,"career_task_decision");assert.equal(ctx.capabilityDiscovery.versions[0].scope,"granted_installed");
    const schema=JSON.stringify(body.response_format.json_schema.schema);
    assert.ok(schema.includes("draft_from_anchor")&&schema.includes("anchorEvidenceId")&&!schema.includes("originalText"));
    let text:string;
    if(calls===1)text=action("decompose_job");else if(calls===2)text=action("read_resume",{id:"target"});
    else if(calls===3)text=action("use_tool",{id:ctx.capabilityDiscovery.preferredVersionId,materialId:"personal"});
    else if(calls===4)text=action("review_evidence",{id:"target",requirementId:ctx.recentObservations.find((row:{tool:string})=>row.tool==="decompose_job").result.requirements.hardRequirements[0].id,evidenceIds:ctx.evidence.map((item:{id:string})=>item.id)});
    else {const refs=ctx.evidence.filter((item:{sourceId:string})=>item.sourceId==="material:personal").map((item:{id:string})=>item.id);
      text=JSON.stringify({kind:"draft_from_anchor",patches:[{anchorEvidenceId:ctx.fieldManifest[0].draftAnchorId,proposedText:compositionCases.supported.desired,supportingEvidenceIds:refs,rationale:"合成核对"}],unknowns:[]});}
    return Response.json({id:`fixture-${calls}`,object:"chat.completion",created:1,model,choices:[{index:0,message:{role:"assistant",content:text},finish_reason:"stop"}],usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110}});
  });
  const result=await runCompositionLive({model,out,reuseFixture:true});assert.equal(result.passed,true,JSON.stringify(result.grade));assert.equal(calls,5);assert.equal(result.grade.builds,0);assert.equal(result.grade.compositionObserved,true);
  assert.equal(result.setup.execution,"scripted-setup");assert.notEqual(result.setup.taskId,result.task.id);assert.deepEqual(result.providerCoverage,{modelCharges:5,observedCalls:5,tokenCoveredCalls:5});
  const archived=archivedProviderObservations({task:result.task,recent:result.trace});
  assert.equal(archived.length,5);assert.ok(archived.every(row=>row.inputTokens===100&&row.outputTokens===10));
  const plan=JSON.parse(await readFile(path.join(out,"plan.json"),"utf8"));assert.deepEqual(plan.input.toolPolicy.installedVersionIds,[result.setup.versionId]);
  assert.equal(JSON.parse(await readFile(path.join(out,"result.json"),"utf8")).grade.passed,true);
});
