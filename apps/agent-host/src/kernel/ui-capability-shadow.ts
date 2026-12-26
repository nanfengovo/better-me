import type { AuthorExperimentVersion } from "./cloud-ui-author-profile.js";
import { nativeDispatchIdentity } from "../native-tools/dispatch-observation.js";
import type { AnyStore } from "./kernel-helpers.js";
import { lastMatching } from "./career-execution-trace.js";
import { providerDispatchIdentity, type ProviderObservation } from "../tasks/provider-observation.js";
import { UiCapabilityLedger } from "../tasks/ui-capability-ledger.js";
import { checkedProgramCapabilityTags, projectUiAttemptTrace, type UiCohortInput } from "../tasks/ui-capability-observation.js";

export type ShadowCandidateRoute="program"|"declarative"|"unknown";
export type ShadowAuthorReceipt={call:number;first:boolean;route:ShadowCandidateRoute;observation?:ProviderObservation;code?:string;terminal?:"complete"|"partial"|"failed";attemptCount:number;authorProtocolVersion?:AuthorExperimentVersion;};
export function candidateUiRoute(wire:unknown):ShadowCandidateRoute{
 if(!wire||typeof wire!=="object"||!("blocks" in wire)||!Array.isArray(wire.blocks))return "unknown";
 const kinds=new Set(wire.blocks.map(b=>b&&typeof b==="object"&&"kind" in b?b.kind:undefined));
 if(kinds.has("program")&&kinds.has("composition"))return "unknown";
 return kinds.has("program")?"program":kinds.has("composition")?"declarative":"unknown";
}
export function shadowCohortForReceipt(route:ShadowCandidateRoute, observation:ProviderObservation|undefined,experiment:UiCohortInput["experiment"],authorProtocolVersion?:AuthorExperimentVersion):UiCohortInput{
 const direct=providerDispatchIdentity(observation);
 const native=nativeDispatchIdentity(observation?.nativeDispatch);
 const identity=direct&&native?undefined:direct??native;
 return {route,routeBasis:route==="unknown"?"unknown":"actual",required:null,experiment,
  runtime:{source:"resolved-dispatch",executorId:identity?.executorId??null,
   actualModelId:identity?identity.modelEvidence==="protocol_reported"?identity.reportedModel:null:direct&&native?null:observation?.executionSummary?.model??null,
   ...(identity?{dispatchModelId:identity.requestedModel,modelEvidence:identity.modelEvidence,requestedEffort:identity.requestedEffort,...("transport" in identity?{adapterTransport:identity.transport}:{})}:{}),
   providerLane:identity?native?native.executorId==="os-agent"?"local_model":"native_cli":"api":"unknown",location:native&&"verifiedLocal" in native&&native.verifiedLocal?"local":"unknown",
   // Existing observation.effort is often request intent, not actual execution.
   actualEffort:"unknown",
   adapterVersion:identity?.adapter??null,authorProtocolVersion:authorProtocolVersion??"reply-document-v1.1",catalogVersion:null,verifierVersion:null,runtimeTier:"unknown"}};
}
/** Called only after a checked owner/lease transaction returns. A missing
 * committed correlation means no observation. No task text, fingerprint,
 * model-selected label or raw result leaves the projector. */
export function recordCommittedUiShadow(directory:string,owner:string,store:AnyStore,receipt:ShadowAuthorReceipt,experiment:UiCohortInput["experiment"]){
 try{
  const task=store.task;
  if(task.kind!=="free_chat"||task.ownerId!==owner)return;
  const model=lastMatching(task.events,e=>e.kind==="model"&&e.trace?.generation===store.runGeneration&&e.trace?.call===receipt.call);
  if(!model)return;
  const returned=task.events.find(e=>e.kind==="receipt"&&e.trace?.resultOf===model.sequence);
  const validation=lastMatching(task.events,e=>e.kind==="decision"&&e.trace?.parentSequence===model.sequence&&Boolean(e.trace?.validationOutcome));
  if(!returned||!validation)return;
  const metrics=projectUiAttemptTrace(model,returned,validation);
  if(metrics.transport!=="complete"||metrics.contract==="unknown")return;
  const base={version:1 as const,taskId:task.id,generation:store.runGeneration,turn:task.turn,
   eventAt:Date.parse(validation.at),...shadowCohortForReceipt(receipt.route,receipt.observation,experiment,receipt.authorProtocolVersion)};
  const programTags=metrics.contract==="accepted"||metrics.contract==="partial"
   ? [...new Set(task.reply?.blocks?.flatMap(checkedProgramCapabilityTags)??[])]:[];
  const stage=lastMatching(validation.trace?.validationStages??[],s=>s.outcome==="threw")?.stage;
  const verifiedContract=metrics.contract==="rejected"&&receipt.route!=="unknown"&&["document_candidate","document_order","reply_schema","free_chat_wire","program_probe","presentation_semantics"].includes(stage??"");
  const failureDomain=metrics.contract==="accepted"?"none":verifiedContract?"model_contract":"unknown";
  const code=receipt.code;
  const reasonCode=code==="requested_action_missing"||code==="invalid_reply_document_blocks"||code==="invalid_reply_document_wire"||code==="invalid_program_output"?code:code?"unknown":"none";
  const ledger=new UiCapabilityLedger(owner,directory);
  try{
   if(!receipt.terminal||metrics.contract!=="rejected"){
    ledger.record(owner,{...base,kind:"attempt",call:receipt.call,firstAuthorAttempt:receipt.first,actualRoute:receipt.route,
     dispatch:"confirmed",...metrics,coverage:"unknown",failureDomain,
     attributionEvidence:failureDomain==="none"?"none":verifiedContract?"verified_contract_path":"unknown",reasonCode,
     ...(receipt.observation?{providerWallMs:receipt.observation.wallMs}:{}),checkedProgramTags:programTags});
   }
   if(receipt.terminal){
    ledger.record(owner,{...base,kind:"turn",outcome:receipt.terminal,coverage:"unknown",attemptCount:receipt.attemptCount});
   }
  }finally{ledger.close();}
 }catch{/* Optional shadow telemetry cannot affect the user task. */}
}
