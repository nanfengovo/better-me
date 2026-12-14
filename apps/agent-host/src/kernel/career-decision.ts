import { CareerTaskDecisionSchema, CareerTaskPatchSchema, type CareerTaskDecision } from "@better-me/agent-contracts";
import { z } from "zod";
import { decomposeJdText } from "@better-me/core";
import { CareerTaskError, digest, evidence } from "../tasks/evidence.js";
import type { assembleDecisionPrompt, Store } from "./kernel-helpers.js";
import type { ScopedCapabilityDiscovery } from "./capability-discovery.js";
import { careerClosingPlan, decisionTimeEstimate, careerSourceVersions, careerToolAllowance } from "./budget-controller.js";

type Tool=Extract<CareerTaskDecision,{kind:"tool"}>;
const anchorId=z.string().trim().min(1).max(300);
const supportingIds=z.array(anchorId).max(39);
const anchoredPatch=CareerTaskPatchSchema.pick({proposedText:true,rationale:true}).extend({
  anchorEvidenceId:anchorId,supportingEvidenceIds:supportingIds,
  sentences:z.array(z.object({text:z.string().min(1).max(12000),supportingEvidenceIds:supportingIds}).strict()).max(80).optional(),
}).strict();
export const CareerAnchoredDraftSchema=z.object({kind:z.literal("draft_from_anchor"),patches:z.array(anchoredPatch).max(100),unknowns:z.array(z.string().min(1).max(2000)).max(60)}).strict();
export const CareerOrdinaryDecisionSchema=z.discriminatedUnion("kind",[CareerTaskDecisionSchema.options[0],CareerTaskDecisionSchema.options[1],CareerAnchoredDraftSchema]);
// The ordinary model protocol advertises only the compact draft action. Explicit
// legacy full proposals remain accepted through the same validation for existing
// adapters and replay; they are never silently repaired or rebound.
export const CareerOrdinaryDecisionInputSchema=z.discriminatedUnion("kind",[...CareerOrdinaryDecisionSchema.options,CareerTaskDecisionSchema.options[2]]);

const requiredRead = z.enum(["read_job", "read_resume"]);
export const LocalDecisionScopeSchema = z.object({
  missing: z.array(requiredRead).max(2),
  fields: z.array(anchorId).max(300),
  citable: z.array(anchorId).max(1000),
  anchors: z.array(anchorId).max(300),
}).strict();
export type LocalDecisionScope = z.infer<typeof LocalDecisionScopeSchema>;

/** Project the same authorization and observation state used to build the
 * prompt. Nothing here executes a read or selects a model response. */
export function localDecisionScope(s: Store, assembly: ReturnType<typeof assembleDecisionPrompt>): LocalDecisionScope {
  const { decisionState, availableTools, fieldManifest } = assembly;
  const allowed = new Set(availableTools.map(item => item.tool));
  const missing = decisionState.missingRequiredReads.map(request => requiredRead.parse(request.tool));
  if (missing.length && !decisionState.canDispatchRead) throw new CareerTaskError("tool_call_budget", 409);
  if (missing.some(tool => !allowed.has(tool))) throw new CareerTaskError("tool_not_granted", 403);
  const mayRead = allowed.has("read_resume") && decisionState.canDispatchRead && !decisionState.closingPlan.closingOnly;
  const fields = mayRead || missing.includes("read_resume")
    ? fieldManifest.filter(field => field.readAction).map(field => field.id) : [];
  const mounted = new Set(s.exposedEvidenceIds ?? []);
  const citable = s.task.evidence.filter(item => !item.revokedSource && mounted.has(item.id)).map(item => item.id);
  const anchors = fieldManifest.flatMap(field => field.draftAnchorId && citable.includes(field.draftAnchorId) ? [field.draftAnchorId] : []);
  return { missing, fields, citable, anchors };
}

export function localDecisionSchema(scope: LocalDecisionScope) {
  if (scope.missing.length) {
    const required = z.object({ kind: z.literal("tool"), tool: z.enum(scope.missing) }).strict();
    if (scope.fields.length <= 1 || !scope.missing.includes("read_resume")) return required;
    const readField = required.extend({ tool: z.literal("read_resume"), id: z.enum(scope.fields) });
    return z.union([required, readField]);
  }
  const ids = scope.citable.length ? z.array(z.enum(scope.citable)) : z.array(anchorId).max(0);
  const question = CareerTaskDecisionSchema.options[1].extend({ evidenceIds: ids.max(40).optional() });
  const choices: z.ZodType[] = [question];
  if (scope.anchors.length) {
    const supportingEvidenceIds = ids.max(39);
    const patch = anchoredPatch.extend({
      anchorEvidenceId: z.enum(scope.anchors), supportingEvidenceIds,
      sentences: z.array(z.object({ text: z.string().min(1).max(12000), supportingEvidenceIds }).strict()).max(80).optional(),
    });
    choices.push(CareerAnchoredDraftSchema.extend({ patches: z.array(patch).max(Math.min(scope.anchors.length, 100)) }));
  }
  if (scope.fields.length) choices.push(z.object({
    kind: z.literal("tool"), tool: z.literal("read_resume"), id: z.enum(scope.fields),
  }).strict());
  return choices.length === 1 ? question : z.union(choices);
}

/** Resolve only an explicitly selected, mounted, exact whole-field observation.
 * Immutable metadata and its original citation are mechanically bound; the
 * model still authors the candidate and chooses every additional citation. */
export function bindCareerAnchoredDraft(s:Store,decision:z.infer<typeof CareerAnchoredDraftSchema>):Extract<CareerTaskDecision,{kind:"draft"}>{
  const mounted=new Set(s.exposedEvidenceIds??[]);
  const patches=decision.patches.map(p=>{
    const observed=s.task.evidence.find(item=>item.id===p.anchorEvidenceId&&item.kind==="resume"&&mounted.has(item.id));
    const field=observed&&s.task.resume.fields.find(f=>observed.sourceId===`resume:${f.id}`);
    if(!field||!observed)throw new CareerTaskError("draft_anchor_unavailable",422);
    const expected=evidence("resume",`resume:${field.id}`,field.id,field.originalText);
    if(Object.entries(expected).some(([key,value])=>observed[key as keyof typeof observed]!==value))throw new CareerTaskError("draft_anchor_unavailable",422);
    const citations=(ids:string[])=>[...new Set([expected.id,...ids])];
    return {fieldId:field.id,targetRef:field.targetRef,originalText:field.originalText,proposedText:p.proposedText,rationale:p.rationale,evidenceIds:citations(p.supportingEvidenceIds),
      ...(p.sentences?{sentences:p.sentences.map(sentence=>({text:sentence.text,evidenceIds:citations(sentence.supportingEvidenceIds)}))}:{})};
  });
  return CareerTaskDecisionSchema.options[2].parse({kind:"draft",patches,unknowns:decision.unknowns});
}
/** Only immutable task snapshots, exact request and current run (or an explicit
 * consent-checked resume of this same task). Never reuse
 * directory reads, searches, generated execution, discovery or evidence pages. */
export function reusableCareerObservation(s:Store,request:Tool) {
  if(!["read_job","read_resume","read_material","decompose_job"].includes(request.tool))return;
  const rows=s.recent.filter(row=>row&&typeof row==="object") as {kind?:string;runGeneration?:number;call?:number;status?:string;tool?:string;request?:unknown;evidenceIds?:string[];result?:Record<string,unknown>}[];
  const matched=rows.slice().reverse().find(row=>(row.runGeneration===s.runGeneration||s.careerResumeHistory===true&&Number.isSafeInteger(row.runGeneration)&&row.runGeneration!<s.runGeneration)&&row.status==="observed"&&row.tool===request.tool&&row.request!==undefined&&digest(row.request)===digest(request));
  if(!matched||!Number.isSafeInteger(matched.call)||matched.call!<1||matched.call!>s.task.usage.toolCalls||rows.filter(row=>row.call===matched.call).length!==1
    ||!matched.result||Object.hasOwn(matched.result,"error")||matched.result.truncated===true||!Array.isArray(matched.evidenceIds)||!matched.evidenceIds.length)return;
  try {
    const task=s.task,start=request.startLine??1,end=request.endLine,offset=request.offset,length=request.length;
    const jobText=[task.job.title,task.job.company,task.job.description].join("\n");
    const expected=request.tool==="read_job"?[evidence("job","job",task.job.title,jobText,start,end,offset,length)]:
      request.tool==="decompose_job"?[evidence("job","job",task.job.title,jobText)]:
      request.tool==="read_resume"?task.resume.fields.filter(field=>!request.id||field.id===request.id).map(field=>evidence("resume",`resume:${field.id}`,field.id,field.originalText,start,end,offset,length)):
      task.materials.filter(material=>material.id===request.id).map(material=>evidence(material.kind,`material:${material.id}`,material.label,material.text,start,end,offset,length));
    if(!expected.length||digest(expected.map(item=>item.id))!==digest(matched.evidenceIds))return;
    if(expected.some(item=>{const stored=task.evidence.find(value=>value.id===item.id);return !stored||Object.entries(item).some(([key,value])=>stored[key as keyof typeof stored]!==value);}))return;
    const fields=task.resume.fields.filter(field=>!request.id||field.id===request.id);
    const expectedDetail=request.tool==="read_job"?{revision:task.job.version??null}:request.tool==="decompose_job"?{requirements:decomposeJdText(task.job.description),derived:true}:
      request.tool==="read_resume"?{fields:fields.map(field=>({id:field.id,targetRef:field.targetRef})),omitted:!request.id&&fields.length<task.resume.fields.length}:
      {sourceType:task.materials.find(material=>material.id===request.id)?.kind};
    if(digest(expectedDetail)!==digest(matched.result))return;
    return {originalCall:matched.call!,evidenceIds:matched.evidenceIds};
  }catch{return;}
}

/** Distinguish a mounted exact whole source from a partial or unread one.
 * A complete read is not a semantic or personal-fact verification. */
export function careerSourceManifests(s:Store){
  const mounted=new Set(s.exposedEvidenceIds??[]);
  const status=(sourceId:string,text:string)=>{
    const rows=s.task.evidence.filter(item=>item.sourceId===sourceId&&mounted.has(item.id));
    if(!rows.length)return {sourceStatus:"unread" as const};
    const hash=digest(text),exact=rows.filter(item=>item.hash===hash&&item.sourceLength===text.length&&item.startOffset!==undefined&&item.endOffset!==undefined&&item.excerpt===text.slice(item.startOffset,item.endOffset));
    const complete=exact.find(item=>item.startOffset===0&&item.endOffset===text.length);
    return {sourceStatus:complete?"complete" as const:exact.length?"partial" as const:"unread" as const,complete};
  };
  const fieldManifest=s.task.resume.fields.map(field=>{
    const {sourceStatus,complete}=status(`resume:${field.id}`,field.originalText);
    return {id:field.id,targetRef:field.targetRef,sourceStatus,...(sourceStatus!=="complete"?{readAction:{kind:"tool",tool:"read_resume",id:field.id} as const}:{}),
      ...(complete?{draftAnchorId:complete.id}:{})};
  });
  const materialManifest=s.task.materials.map(material=>{
    const {sourceStatus}=status(`material:${material.id}`,material.text);
    return {id:material.id,label:material.label,kind:material.kind,sourceStatus,...(sourceStatus!=="complete"?{readAction:{kind:"tool",tool:"read_material",id:material.id} as const}:{})};
  });
  return {fieldManifest,materialManifest};
}

const anchorRecoveryHint = "Select the exact fieldManifest.draftAnchorId from a complete observed resume field in draft_from_anchor. Proposed text must differ from originalText.";
const scopeRecoveryHint = "Preserve the responsibility, environment, and outcomes in the cited personal sources. Remove unsupported upgrades to scope or ownership.";
const careerRecoveryHints: Readonly<Record<string, string>> = {
  field_not_granted: "The attempted field ID did not match a granted field. Copy fieldManifest.readAction (not targetRef.kind), or read_resume without id.",
  material_not_granted: "Copy an actual materialManifest.readAction. Do not invent a material ID.",
  read_job_and_resume_first: "The draft or question was rejected. Read missing required inputs before trying it again.",
  source_field_mismatch: anchorRecoveryHint,
  no_editorial_change: "Make a substantive editorial change that preserves the facts, or explicitly keep the source.",
  metric_subject_mismatch: "Keep each measurement with its exact original subject and environment.",
  draft_anchor_unavailable: anchorRecoveryHint,
  original_resume_evidence_required: "Use draft_from_anchor with the exact fieldManifest.draftAnchorId; select real supporting evidence IDs separately.",
  career_closing_budget: "The action would consume capacity needed for the next verified decision. Choose a cheaper authorized action or finish with a supported draft/question.",
  one_sentence_change_per_patch: "Change only one sentence in the target field. Copy every other sentence verbatim in its original order.",
  unsupported_technology_or_entity: "Remove the unsupported technology or entity, or cite the exact target-field or user-statement evidence that names it.",
  unsupported_number: "Use the original number, unit, and attribution from cited personal evidence. Remove numbers you cannot support.",
  unsupported_scope: scopeRecoveryHint,
  unsupported_scope_upgrade: scopeRecoveryHint,
  review_requires_observed_jd_decomposition: "Call decompose_job on the pinned JD, then use its requirementId and mounted decomposition evidence ID in review_evidence.",
  path_denied: "Use a grant-relative path returned by list_directory, or the exact granted filename. Choose another authorized source if the path is unavailable.",
  range_invalid: "Use an ordered, 1-based line range within the source, or an in-source UTF-16 offset with a length of 1–4000.",
  file_type_denied: "Choose a different allowlisted source or text file from the authorized directory.",
  sensitive_content: "Choose a different authorized, non-sensitive source. Record the fact as unknown if no permissible source supports it.",
  file_too_large: "Choose a smaller authorized source file or use already mounted evidence. The file size limit applies before paging.",
};

export function careerToolError(code: string) {
  const hint = Object.hasOwn(careerRecoveryHints, code) ? careerRecoveryHints[code]! :
    "Check the task's granted tools and exact source IDs. Change the request, use an authorized alternative, or ask the user.";
  return { ok: false as const, error: code, error_type: code.toUpperCase(), reason: code, recovery_hint: hint };
}


export function careerDecisionState(s:Store,discovery:ScopedCapabilityDiscovery,manifests=careerSourceManifests(s)){
  const rows=s.recent.filter(row=>row&&typeof row==="object") as {kind?:string;runGeneration?:number;status?:string;call?:number;tool?:string;decisionRejected?:string;modelCall?:number;originalCall?:number;result?:{error?:unknown}}[];
  const current=rows.filter(row=>row.runGeneration===s.runGeneration);
  const mounted=new Set(s.exposedEvidenceIds??[]),observed=s.task.evidence.filter(item=>mounted.has(item.id));
  const hasJob=observed.some(item=>item.kind==="job"&&item.sourceId==="job"),hasResume=observed.some(item=>item.kind==="resume"&&item.sourceId.startsWith("resume:"));
  // These are existing read-only choices, not a planned sequence or a receipt.
  const missingRequiredReads:Tool[]=[];
  if(!hasJob)missingRequiredReads.push({kind:"tool",tool:"read_job"});
  if(!hasResume)missingRequiredReads.push({kind:"tool",tool:"read_resume"});
  const lastAction=current.slice().reverse().find(row=>typeof row.decisionRejected==="string"||row.kind==="career_observation_reuse"||row.status==="observed"&&row.kind!=="career_internal_tool_result");
  const lastFailure=typeof lastAction?.decisionRejected==="string"?{code:lastAction.decisionRejected,modelCall:lastAction.modelCall}:
    typeof lastAction?.result?.error==="string"?{code:lastAction.result.error,tool:lastAction.tool,call:lastAction.call}:null;
  const recoveryHint = lastFailure
    ? Object.hasOwn(careerRecoveryHints, lastFailure.code)
      ? careerRecoveryHints[lastFailure.code]!
      : "Do not repeat the same failed action unchanged. Examine the actual result, choose an authorized alternative, or preserve unknowns."
    : null;
  const unreadMaterials=manifests.materialManifest.filter(item=>item.sourceStatus==="unread").map(({id,kind})=>({id,kind}));
  const noProgress=lastAction?.kind==="career_observation_reuse"?{originalCall:lastAction.originalCall,hint:"The exact earlier result was reused; no new evidence. Choose a different useful action or finish if grounded. Do not repeat the same read again."}:null;
  const sourceVersions=careerSourceVersions(s.task.evidence);
  const estimatedModelMs=decisionTimeEstimate(s.recent),planningRemaining={...discovery.available,activeMs:Math.max(0,discovery.available.activeMs-(estimatedModelMs??0))};
  const closingPlan=careerClosingPlan(planningRemaining,sourceVersions,estimatedModelMs);
  const capabilityActionBudget={
    canBuildAndFinish:discovery.assessment==="gap"&&careerToolAllowance(planningRemaining,sourceVersions,discovery.capability.buildCost,0,estimatedModelMs),
    canUseAndFinish:discovery.assessment==="ready"&&careerToolAllowance(planningRemaining,sourceVersions,discovery.capability.reuseCost,0,estimatedModelMs),
    basis:"One subsequent model decision and all current external source rechecks; not a reservation or authorization. Additional build retries must fit separately.",
  };
  return {remainingAfterDecision:discovery.available,closingPlan,timeEstimate:estimatedModelMs===undefined?null:{observedDecisionMs:estimatedModelMs,estimatedRemainingAfterCurrentMs:planningRemaining.activeMs,basis:"Maximum of up to three recent completed decision durations; estimates are not guarantees."},capabilityActionBudget,groundingInputs:{jobObserved:hasJob,resumeObserved:hasResume,minimumPresent:hasJob&&hasResume},
    missingRequiredReads,canDispatchRead:discovery.available.toolCalls>0&&discovery.available.activeMs>0,lastFailure,recoveryHint,
    unreadMaterials,unreadPersonalReadActions:manifests.materialManifest.filter(item=>item.kind==="user_statement"&&item.readAction).map(item=>item.readAction),noProgress,personalEvidenceIds:observed.filter(item=>item.kind==="user_statement").map(item=>item.id),
    thisRun:{observedToolRequests:current.filter(row=>row.status==="observed"&&row.kind!=="career_internal_tool_result").length,
      failedToolRequests:current.filter(row=>row.status==="observed"&&row.kind!=="career_internal_tool_result"&&row.result?.error!==undefined).length,
      reusedExactReads:current.filter(row=>row.kind==="career_observation_reuse").length},
    closingHint:discovery.available.modelCalls<=1||closingPlan.closingOnly?"Little or no capacity remains for investigation and synthesis. If minimum inputs are present, prefer a grounded draft or specific question; preserve unknowns. If insufficient, do not invent a draft. A remaining read may preserve necessary progress for explicit resumption.":"Prefer direct reads if sufficient; use a verified version only when it adds value. Reuse exact observations instead of requesting them again. Read relevant authorized materials (especially personal statements) before asking for facts they may already contain. Ask or draft once the goal can be met safely.",
    limitation:"Counts and remaining budget are a Host snapshot, not semantic sufficiency, permission or a reservation."};
}
