import { decomposeJdText } from "@better-me/core";
import type { CareerTask, CareerTaskDecision, CareerTaskEvidence } from "@better-me/agent-contracts";
import { CareerTaskError, digest, requireEvidence, type Observation } from "../tasks/evidence.js";
import type { ScopedCapabilityVersion } from "./capability-discovery.js";

type Tool = Extract<CareerTaskDecision,{kind:"tool"}>;
type RecordValue = Record<string,unknown>;
const record=(value:unknown):RecordValue|undefined=>value&&typeof value==="object"&&!Array.isArray(value)?value as RecordValue:undefined;
const fail=(code:string,status=422):never=>{throw new CareerTaskError(code,status);};

/** Independent, read-only composition of already observed career snapshots.
 * A report links existing receipts; it never publishes evidence or a fact. */
export function reviewCareerEvidence(task:CareerTask,recent:readonly unknown[],exposed:readonly string[],statements:Record<string,string>,versions:readonly ScopedCapabilityVersion[],request:Tool):Observation {
  if(request.tool!=="review_evidence"||!request.id||!request.requirementId||!request.evidenceIds?.length||new Set(request.evidenceIds).size!==request.evidenceIds.length
    ||Object.keys(request).some(key=>!["kind","tool","id","requirementId","evidenceIds"].includes(key)))fail("invalid_evidence_review_request");
  const field=task.resume.fields.find(item=>item.id===request.id);if(!field)fail("field_not_granted",403);
  const refs=requireEvidence(task,request.evidenceIds!,[...exposed]);
  const counts=new Map<number,number>();
  for(const row of recent){const call=record(row)?.call;if(typeof call==="number"&&Number.isSafeInteger(call))counts.set(call,(counts.get(call)??0)+1);}
  const observed=recent.flatMap(row=>{
    const value=record(row),request=record(value?.request),result=record(value?.result),call=value?.call;
    if(value?.status!=="observed"||request?.kind!=="tool"||request.tool!==value.tool||!result||Object.hasOwn(result,"error")||!Array.isArray(value.evidenceIds)
      ||typeof call!=="number"||!Number.isSafeInteger(call)||call<1||call>task.usage.toolCalls||counts.get(call)!==1)return [];
    return [{call,tool:String(value.tool),request,result,evidenceIds:value.evidenceIds as unknown[]}];
  });
  const jobText=[task.job.title,task.job.company,task.job.description].join("\n"),jobHash=digest(jobText);
  const decomposition=decomposeJdText(task.job.description),items=[...decomposition.responsibilities,...decomposition.hardRequirements,...decomposition.preferredQualifications,...decomposition.constraints];
  const requirement=items.find(item=>item.id===request.requirementId),span=requirement?.sourceSpan;
  if(!requirement||!span||task.job.description.slice(span.start,span.end)!==requirement.originalQuote)fail("unknown_review_requirement");
  const prefix=jobText.length-task.job.description.length;
  const jd=refs.find(ref=>ref.kind==="job"&&ref.sourceId==="job"&&ref.hash===jobHash&&ref.startOffset!==undefined&&ref.endOffset!==undefined&&ref.startOffset<=prefix+span!.start&&ref.endOffset>=prefix+span!.end
    &&observed.some(row=>row.tool==="decompose_job"&&row.evidenceIds.includes(ref.id)&&row.result.derived===true&&record(row.result.requirements)&&digest(row.result.requirements)===digest(decomposition)));
  if(!jd)fail("review_requires_observed_jd_decomposition");
  const decompositionCall=observed.find(row=>row.tool==="decompose_job"&&row.evidenceIds.includes(jd!.id)&&row.result.derived===true&&record(row.result.requirements)&&digest(row.result.requirements)===digest(decomposition))!.call;

  const verifiedSpan=(ref:CareerTaskEvidence,full:string)=>{
    if(ref.hash!==digest(full)||ref.startOffset===undefined||ref.endOffset===undefined||ref.sourceLength!==full.length||!Number.isSafeInteger(ref.startOffset)||!Number.isSafeInteger(ref.endOffset)
      ||ref.startOffset<0||ref.endOffset>full.length||ref.endOffset<=ref.startOffset||ref.excerpt!==full.slice(ref.startOffset,ref.endOffset)
      ||ref.startLine!==full.slice(0,ref.startOffset).split("\n").length||ref.endLine!==full.slice(0,ref.endOffset).split("\n").length)fail("review_exact_span_required");
  };
  const sources=refs.map(ref=>{
    let full:string|undefined,role:string|undefined;
    if(ref.kind==="job"&&ref.sourceId==="job"){full=jobText;role="job_requirement_context";}
    else if(ref.kind==="resume"&&ref.sourceId.startsWith("resume:")){
      const original=task.resume.fields.find(item=>`resume:${item.id}`===ref.sourceId);full=original?.originalText;role=original?.id===field!.id?"original_target":"other_resume_field";
    }else if(ref.sourceId.startsWith("material:")){
      const material=task.materials.find(item=>`material:${item.id}`===ref.sourceId);
      if(material?.kind===ref.kind){full=material.text;role=ref.kind==="user_statement"?"personal_statement_unverified":"project_context_only";}
    }else if(ref.kind==="user_statement"&&ref.sourceId.startsWith("answer:")&&Object.hasOwn(statements,ref.sourceId)){
      full=statements[ref.sourceId];role="personal_statement_unverified";
    }
    if(full===undefined||!role)fail("review_source_outside_snapshot",403);
    verifiedSpan(ref,full!);
    const rows=observed.filter(row=>row.evidenceIds.includes(ref.id));
    // Prefer an actual verified material-line invocation when the exact
    // version remains in scope. A revoked or merely qualified tool is not
    // proof of an execution; another ordinary observation may suffice.
    const invocation=rows.find(row=>row.tool==="use_tool"&&row.request.materialId===ref.sourceId.slice("material:".length)
      &&ref.sourceId.startsWith("material:")&&row.request.id===row.result.versionId&&row.result.actualInputVerified===true
      &&versions.some(version=>version.versionId===row.result.versionId&&version.sourceHash===row.result.sourceHash)
      &&Array.isArray(row.result.records)&&row.result.records.some(value=>{const line=record(value);return !!line&&ref.startLine===ref.endLine&&line.line===ref.startLine&&line.text===ref.excerpt.trim();}));
    const plain=rows.find(row=>row.tool==="read_evidence"||row.tool==="decompose_job"&&ref.sourceId==="job"||row.tool==="read_job"&&ref.sourceId==="job"
      ||row.tool==="read_resume"&&ref.kind==="resume"||["read_material","search_materials"].includes(row.tool)&&ref.sourceId.startsWith("material:"));
    const answer=ref.sourceId.startsWith("answer:")&&recent.some(row=>record(row)?.answerEvidence===ref.id);
    const origin=invocation?{tool:"use_tool",call:invocation.call,versionId:invocation.result.versionId,versionHash:invocation.result.sourceHash,actualInputVerified:true}
      :plain?{tool:plain.tool,call:plain.call}:answer?{tool:"user_answer"}:undefined;
    if(!origin)fail("review_requires_observed_source");
    return {evidenceId:ref.id,sourceId:ref.sourceId,kind:ref.kind,role,sourceHash:ref.hash,startOffset:ref.startOffset!,endOffset:ref.endOffset!,origin};
  });
  const anchors=sources.filter(item=>item.role==="original_target");
  if(!anchors.length)fail("review_requires_target_evidence");
  const fullAnchor=anchors.some(item=>item.startOffset===0&&item.endOffset===field!.originalText.length);
  const personalIds=sources.filter(item=>item.role==="personal_statement_unverified").map(item=>item.evidenceId);
  const result={schema:"resume-evidence-review-v1",taskId:task.id,requirement:{id:requirement!.id,quote:requirement!.originalQuote,span:span!,jobHash,jdEvidenceId:jd!.id,decompositionCall},
    field:{id:field!.id,originalHash:digest(field!.originalText),fullAnchor,anchorEvidenceIds:anchors.map(item=>item.evidenceId)},sources,
    personalStatementIds:personalIds,openChecks:[...(!fullAnchor?["original_field_not_fully_observed"]:[]),...(!personalIds.length?["no_additional_personal_statement"]:[]),"human_attribution_and_wording_review_required"],
    evidenceCreated:false,semanticMatchVerified:false,personalFactsVerified:false};
  return {evidence:[],detail:{...result,reviewHash:digest(result)}};
}
