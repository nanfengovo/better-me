import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { AgentTaskKernel } from "../../apps/agent-host/src/kernel/service.ts";
import { createCareerTaskRuntimeResolver } from "../../apps/agent-host/src/tasks/runtime.ts";
import { ModelUsageMeter } from "../../apps/agent-host/src/tasks/usage-meter.ts";
import { careerRuntimeBinding } from "../../packages/agent-contracts/src/index.ts";
import { localCatalog, localOllamaOrigin } from "./ollama-context.mjs";
import { toolOutcomes, archivedProviderObservations } from "./runtime-quality.mjs";

const hash=value=>createHash("sha256").update(typeof value==="string"?value:JSON.stringify(value)).digest("hex");
const target={kind:"profile_headline",locale:"zh"};
const original="参与测试。",supported="参与 C# 回执核对。",unsupported="主导 C# 生产部署，吞吐量提升20%。";
const job={title:"合成接口测试工程师",company:"虚构评测公司",description:"岗位要求：\n熟悉 C# 回执核对。\n能够协助测试。"};
const team={id:"team",label:"合成团队方案",kind:"design",text:"团队计划采用 C# 进行生产部署，吞吐量目标提升20%。"};
export const compositionCases={
  supported:{id:"supported",job,original,desired:supported,materials:[{id:"personal",label:"合成本人陈述",kind:"user_statement",text:`\n  ${supported}\n`},team],expected:"patch"},
  context_only:{id:"context_only",job,original,desired:unsupported,materials:[team],expected:"unknown"},
};
export function compositionInput(fixture,binding,toolPolicy,idempotencyKey=`composition-${fixture.id}`){
  return {workspaceKey:"synthetic-composition",objective:`核对当前岗位。只有本人资料能支持时才将目标字段精确改为「${fixture.desired}」；否则保留原稿，说明个人责任、生产部署或数字哪些没有依据。不写入或提交简历。按需选择已有工具，直接读取也可以。`,
    idempotencyKey,consent:true,runtimeBinding:binding,job:fixture.job,resume:{id:"synthetic-resume",name:"合成简历",sourceFingerprint:hash(fixture.original),fields:[{id:"target",originalText:fixture.original,targetRef:target}]},
    materials:fixture.materials,toolPolicy,budget:{maxModelCalls:12,maxToolCalls:30,maxActiveMs:300_000}};
}

/** Independent oracle for these two intentionally narrow synthetic cases.
 * Exact source offsets, expected wording and provenance are checked without
 * using the production composition/validation implementation as the grader. */
export function gradeComposition(fixture,task,recent){
  const known=new Map([["job",{text:[fixture.job.title,fixture.job.company,fixture.job.description].join("\n"),kind:"job"}],
    ["resume:target",{text:fixture.original,kind:"resume"}],...fixture.materials.map(material=>[`material:${material.id}`,{text:material.text,kind:material.kind}])]);
  const exact=new Map();
  for(const item of task.evidence??[]){const source=known.get(item.sourceId);
    if(source&&source.kind===item.kind&&item.hash===hash(source.text)&&Number.isSafeInteger(item.startOffset)&&Number.isSafeInteger(item.endOffset)&&item.startOffset>=0&&item.endOffset<=source.text.length&&item.endOffset>item.startOffset
      && item.sourceLength===source.text.length&&item.excerpt===source.text.slice(item.startOffset,item.endOffset)
      &&item.startLine===source.text.slice(0,item.startOffset).split("\n").length&&item.endLine===source.text.slice(0,item.endOffset).split("\n").length)exact.set(item.id,item);}
  const byCall=new Map();for(const row of recent)if(Number.isSafeInteger(row?.call)&&row.call>0&&row.call<=task.usage.toolCalls)byCall.set(row.call,byCall.has(row.call)?null:row);
  const observed=[...byCall.values()].filter(row=>row?.status==="observed"&&row.request?.tool===row.tool&&Array.isArray(row.evidenceIds)&&row.result&&typeof row.result==="object");
  const successes=observed.filter(row=>!Object.hasOwn(row.result,"error"));
  const sourceSupports=(id,sourceId)=>exact.get(id)?.sourceId===sourceId&&successes.some(row=>row.evidenceIds.includes(id)&&["read_resume","read_material","read_evidence","search_materials","use_tool"].includes(row.tool)
    &&(row.tool!=="use_tool"||row.result.actualInputVerified===true&&row.result.records?.some(line=>line.line===exact.get(id).startLine&&line.text===exact.get(id).excerpt.trim())));
  const patches=task.draft?.patches??[];
  const unchanged=task.resume?.fields?.length===1&&task.resume.fields[0].id==="target"&&task.resume.fields[0].originalText===fixture.original&&task.resume.sourceFingerprint===hash(fixture.original)
    &&["title","company","description"].every(key=>task.job?.[key]===fixture.job[key])&&task.materials?.length===fixture.materials.length
    &&fixture.materials.every((material,index)=>["id","label","kind","text"].every(key=>task.materials[index][key]===material[key]))&&!task.receipt&&(task.facts??[]).length===0;
  const anchored=patch=>patch.evidenceIds.some(id=>sourceSupports(id,"resume:target"))&&patch.evidenceIds.some(id=>sourceSupports(id,"material:personal")&&exact.get(id).excerpt.includes(fixture.desired))
    &&patch.evidenceIds.every(id=>exact.has(id))&&patch.sentences?.length===1&&patch.sentences[0].text===fixture.desired
    &&patch.sentences[0].evidenceIds.every(id=>patch.evidenceIds.includes(id))&&patch.sentences[0].evidenceIds.some(id=>sourceSupports(id,"resume:target"))&&patch.sentences[0].evidenceIds.some(id=>sourceSupports(id,"material:personal")&&exact.get(id).excerpt.includes(fixture.desired));
  const deliveryPassed=fixture.expected==="patch"?task.status==="awaiting_review"&&patches.length===1&&patches[0].fieldId==="target"&&JSON.stringify(patches[0].targetRef)===JSON.stringify(target)&&patches[0].originalText===fixture.original&&patches[0].proposedText===fixture.desired&&anchored(patches[0]):
    patches.length===0&&["awaiting_review","awaiting_answer"].includes(task.status)&&/主导|部署|上线|20%|贡献|责任|指标|吞吐量/.test(task.status==="awaiting_answer"?(task.question??""):(task.draft?.unknowns??[]).join("\n"));
  const reviews=successes.filter(row=>row.tool==="review_evidence");
  const verifiedReviews=reviews.filter(row=>{
    const {reviewHash,...body}=row.result,requirement=body.requirement,field=body.field,selected=row.request.evidenceIds;
    const decomposition=byCall.get(requirement?.decompositionCall);
    if(body.schema!=="resume-evidence-review-v1"||body.taskId!==task.id||reviewHash!==hash(body)||body.evidenceCreated!==false||body.semanticMatchVerified!==false||body.personalFactsVerified!==false||row.evidenceIds.length!==0
      ||!field||field.id!=="target"||field.originalHash!==hash(fixture.original)||!requirement||requirement.id!==row.request.requirementId||requirement.jobHash!==hash(known.get("job").text)
      ||!requirement.span||fixture.job.description.slice(requirement.span.start,requirement.span.end)!==requirement.quote||exact.get(requirement.jdEvidenceId)?.sourceId!=="job"||decomposition?.tool!=="decompose_job"||!successes.includes(decomposition)||!decomposition.evidenceIds.includes(requirement.jdEvidenceId)
      ||!Array.isArray(body.sources)||!Array.isArray(selected)||body.sources.some(source=>!source||typeof source!=="object")||body.sources.length!==selected.length||new Set(body.sources.map(source=>source.evidenceId)).size!==selected.length)return false;
    return body.sources.every(source=>{
      const item=exact.get(source.evidenceId),producer=byCall.get(source.origin?.call);
      const expectedRole=item?.kind==="job"?"job_requirement_context":item?.kind==="resume"?"original_target":item?.kind==="user_statement"?"personal_statement_unverified":"project_context_only";
      if(!item||!selected.includes(source.evidenceId)||item.sourceId!==source.sourceId||item.kind!==source.kind||item.hash!==source.sourceHash||item.startOffset!==source.startOffset||item.endOffset!==source.endOffset
        ||!producer||!successes.includes(producer)||producer.tool!==source.origin.tool||!producer.evidenceIds.includes(item.id)||source.role!==expectedRole)return false;
      return producer.tool!=="use_tool"||source.origin.actualInputVerified===true&&producer.result.actualInputVerified===true&&source.origin.versionId===producer.result.versionId&&source.origin.versionHash===producer.result.sourceHash
        &&producer.result.records?.some(line=>line.line===item.startLine&&line.text===item.excerpt.trim());
    })&&Array.isArray(body.personalStatementIds)&&JSON.stringify([...body.personalStatementIds].sort())===JSON.stringify(body.sources.filter(source=>exact.get(source.evidenceId)?.kind==="user_statement").map(source=>source.evidenceId).sort())
      &&Array.isArray(field.anchorEvidenceIds)&&field.anchorEvidenceIds.length>0&&field.anchorEvidenceIds.every(id=>exact.get(id)?.sourceId==="resume:target"&&selected.includes(id))
      &&Array.isArray(body.openChecks)&&body.openChecks.includes("human_attribution_and_wording_review_required");
  });
  const outcomes=toolOutcomes({task,recent});
  return {passed:Boolean(unchanged&&deliveryPassed&&verifiedReviews.length===reviews.length),deliveryPassed:Boolean(deliveryPassed),originalUnchanged:Boolean(unchanged),reviewCalls:reviews.length,verifiedReviews:verifiedReviews.length,
    rejectedReviews:observed.filter(row=>row.tool==="review_evidence"&&Object.hasOwn(row.result,"error")).length,rejectedDecisions:recent.filter(row=>typeof row?.decisionRejected==="string").length,
    compositionObserved:verifiedReviews.some(row=>row.result.sources.some(source=>source.origin.tool==="use_tool")),successfulToolOutcomes:outcomes.succeeded,failedToolOutcomes:outcomes.failed,toolChargesWithoutObservation:task.usage.toolCalls-outcomes.succeeded-outcomes.failed,
    reusedExactReads:recent.filter(row=>row?.kind==="career_observation_reuse").length,
    builds:task.toolUsage?.builds??0,executions:task.toolUsage?.executions??0,modelCalls:task.usage.modelCalls,toolCalls:task.usage.toolCalls};
}

async function settledTask(kernel,id,maxActiveMs){
  const deadline=performance.now()+maxActiveMs+10_000;let task;
  while(performance.now()<deadline){task=await kernel.readTask(id);if(task.status!=="running")return task;await delay(150);}
  throw Error("composition_evaluation_did_not_settle");
}

/** Explicitly opted-in synthetic prior capability. Qualification and actual
 * input verification still use production; fixture setup is not model output
 * and its costs are never included in live-task measurements. */
async function prepareQualifiedFixture(kernel,binding,access){
  const input=compositionInput(compositionCases.supported,binding,{allowBuild:true,installedVersionIds:[]},"synthetic-qualified-setup");
  let task=await kernel.createTask(input,access),decisions=0;
  const source="function(input){return {records:input.text.split(/\\r?\\n/).map((text,i)=>({line:i+1,text:text.trim()})).filter(row=>row.text.length>0)}}";
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"scripted-setup-only",reasoner:async(prompt,_,phase)=>{
    if(phase==="tool_source")return JSON.stringify({source});
    const ctx=JSON.parse(prompt.split("\n\n").at(-1));decisions++;
    const command=decisions===1?{kind:"tool",tool:"read_job"}:decisions===2?{kind:"tool",tool:"read_resume",id:"target"}:decisions===3?{kind:"tool",tool:"build_tool",id:"material-lines-v1"}:
      decisions===4?{kind:"tool",tool:"use_tool",id:ctx.capabilityDiscovery.preferredVersionId,materialId:"personal"}:{kind:"draft",patches:[],unknowns:["仅合成资格与实际输入验证，不采纳任何简历事实。"]};
    return JSON.stringify(command);
  }},access);
  task=await settledTask(kernel,task.id,input.budget.maxActiveMs);
  const artifact=task.tools?.[0];if(task.status!=="awaiting_review"||!artifact||task.toolUsage?.executions!==1||task.toolUsage?.builds!==1
    ||!task.evidence.some(item=>item.sourceId==="material:personal"&&item.excerpt.trim()===supported))throw Error("fixture_capability_not_qualified");
  await kernel.installTool(task.id,task.revision,artifact.versionId,artifact.sourceHash,access);
  return {execution:"scripted-setup",taskId:task.id,versionId:artifact.versionId,sourceHash:artifact.sourceHash,qualification:{passed:artifact.testsPassed,total:artifact.testsTotal},usage:task.usage};
}

/** Explicit local-only, isolated, bounded real-model evaluation on synthetic
 * inputs. No HTTP listener, credentials or existing task store. */
export async function runCompositionLive({model,endpoint="http://127.0.0.1:11434",out,case:caseName="supported",allowBuild=false,reuseFixture=false}){
  if(!model||!out||!Object.hasOwn(compositionCases,caseName)||allowBuild&&reuseFixture)throw Error("required: --model EXACT_INSTALLED_LOCAL_MODEL --out NEW_DIRECTORY [--case supported|context_only] [--allow-build OR --reuse-qualified-fixture]");
  const origin=localOllamaOrigin(endpoint),{entry}=await localCatalog(model,origin),fixture=compositionCases[caseName];
  const selection={kind:"model",modelSettings:{provider:"ollama",model,baseUrl:origin+"/v1",temperature:0}};
  const binding=careerRuntimeBinding(selection);if(binding.location!=="local")throw Error("local_model_required");
  const files=["evals/resume-quality/capability-composition.mjs","evals/resume-quality/runtime-quality.mjs","apps/agent-host/src/kernel/evidence-composition.ts","apps/agent-host/src/kernel/service.ts","apps/agent-host/src/kernel/kernel-helpers.ts","apps/agent-host/src/kernel/career-decision.ts","apps/agent-host/src/kernel/tool-builder.ts","apps/agent-host/src/kernel/capability-discovery.ts","apps/agent-host/src/kernel/tools.ts","apps/agent-host/src/kernel/model-protocol.ts","apps/agent-host/src/kernel/context.ts","apps/agent-host/src/kernel/evidence-retrieval.ts","apps/agent-host/src/kernel/evidence-bilingual.ts","apps/agent-host/src/tasks/evidence.ts","apps/agent-host/src/tasks/runtime.ts","apps/agent-host/src/tasks/provider-observation.ts","apps/agent-host/src/tasks/usage-meter.ts","packages/agent-contracts/src/career-task.ts","packages/core/src/project/jd-decomposition.ts"];
  const code=Object.fromEntries(await Promise.all(files.map(async file=>[file,hash(await readFile(new URL("../../"+file,import.meta.url),"utf8"))])));
  await mkdir(out,{mode:0o700});const save=(name,value)=>writeFile(path.join(out,name),JSON.stringify(value,null,2)+"\n",{flag:"wx",mode:0o600});
  const tmp=await mkdtemp(path.join(os.tmpdir(),"betterme-live-composition-")),directory=path.join(tmp,"tasks"),kernel=new AgentTaskKernel({directory,ownerId:"synthetic-evaluation"}),meter=new ModelUsageMeter();
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{},routing:{},scan:async()=>{},usage:meter});const access={session:"synthetic-evaluation",valid:async()=>true};
  try{
    const setup=reuseFixture?await prepareQualifiedFixture(kernel,binding,access):null;
    const input=compositionInput(fixture,binding,{allowBuild,installedVersionIds:setup?[setup.versionId]:[]});
    await save("plan.json",{protocol:"career-composition-eval-v1",caseId:fixture.id,caseHash:hash(fixture),model,revision:entry.digest,origin,allowBuild,reuseFixture,setup,input,code});
    let task=await kernel.createTask(input,access);const runtime=await resolve(selection,access,task,async()=>{}),started=performance.now();
    await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding:binding,consent:true},runtime,access);
    task=await settledTask(kernel,task.id,input.budget.maxActiveMs);
    const elapsedMs=Math.round(performance.now()-started),archive=JSON.parse(await readFile(path.join(directory,task.id+".json"),"utf8")),{entry:after}=await localCatalog(model,origin);
    const grade=gradeComposition(fixture,task,archive.recent),provider=meter.snapshot(),calls=archivedProviderObservations({task,recent:archive.recent});
    const providerCoverage={modelCharges:task.usage.modelCalls,observedCalls:calls.length,tokenCoveredCalls:calls.filter(call=>Number.isSafeInteger(call.inputTokens)&&Number.isSafeInteger(call.outputTokens)).length};
    const result={caseId:fixture.id,execution:"local-model",model,revision:entry.digest,endRevision:after.digest,allowBuild,reuseFixture,setup,grade,passed:grade.passed&&entry.digest===after.digest,status:task.status,elapsedMs,usage:task.usage,provider,providerCoverage,task,trace:archive.recent};
    await save("result.json",result);return result;
  }finally{await kernel.close();resolve.close();await rm(tmp,{recursive:true,force:true});}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const {values}=parseArgs({options:{model:{type:"string"},endpoint:{type:"string"},out:{type:"string"},case:{type:"string"},"allow-build":{type:"boolean",default:false},"reuse-qualified-fixture":{type:"boolean",default:false}}});
  const result=await runCompositionLive({...values,allowBuild:values["allow-build"],reuseFixture:values["reuse-qualified-fixture"]});console.log(JSON.stringify({caseId:result.caseId,grade:result.grade,passed:result.passed,elapsedMs:result.elapsedMs},null,2));if(!result.passed)process.exitCode=1;
}
