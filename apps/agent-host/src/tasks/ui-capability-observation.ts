import {z} from "zod";
import {CareerTaskEventTraceSchema,ProgramUiBlockSchema,programUiArtifactDigest} from "@better-me/agent-contracts";

/** Shadow telemetry only. No dispatch, permission, model selection or UI
 * admission may depend on this module's output in the first slice. */
export const UiCapabilityTagSchema=z.enum(["read_only","numeric_binding","discrete_controls","toggle_state","vector_geometry","geometry_relation","timeline_seek","bounded_playback","pause_step_speed","direct_manipulation","layer_toggle","draft_edit","cross_round_edit","custom_visual","incremental_ready"]);
export type UiCapabilityTag=z.infer<typeof UiCapabilityTagSchema>;
const tags=z.array(UiCapabilityTagSchema).max(16).refine(v=>new Set(v).size===v.length).nullable();
const identifier=z.string().trim().min(1).max(160);
const version=z.string().trim().min(1).max(80).nullable();
const whole=z.number().int().nonnegative().safe();
const positive=whole.min(1);
const ms=z.number().finite().nonnegative().max(24*60*60_000);
const opaque=z.string().regex(/^[a-f0-9]{64}$/u);
/** Raw labels may come only from resolved, actual dispatch metadata; never
 * pass chosen UI label, whole binding/fingerprint, provider identifier,
 * URL, request or settings. The ledger HMACs these labels before storage. */
export const UiResolvedRuntimeSchema=z.object({
 source:z.literal("resolved-dispatch"),executorId:identifier.nullable(),actualModelId:identifier.nullable(),
 // New direct-adapter provenance is separate from effective model/effort.
 dispatchModelId:identifier.nullable().optional(),
 modelEvidence:z.enum(["protocol_reported","not_reported","conflicting","invalid","cli_argument"]).optional(),
 requestedEffort:z.enum(["none","minimal","low","medium","high","xhigh","max","persistent"]).nullable().optional(),
 adapterTransport:z.enum(["sse","json"]).optional(),
 providerLane:z.enum(["api","local_model","native_cli","subscription","unknown"]),
 location:z.enum(["local","cloud","unknown"]),
 actualEffort:z.enum(["low","medium","high","xhigh","max","persistent","unknown"]),
 adapterVersion:version,authorProtocolVersion:version,catalogVersion:version,verifierVersion:version,
 runtimeTier:z.enum(["native-static","headless-local","headless-host","opaque-static","isolated-dynamic","unknown"]),
}).strict().refine(v=>v.modelEvidence===undefined||
 (v.modelEvidence==="protocol_reported"?v.actualModelId!==null:v.actualModelId===null));
export type UiResolvedRuntime=z.infer<typeof UiResolvedRuntimeSchema>;
const route=z.enum(["plain","declarative","program","bmui_static","offline_html_static","offline_html_dynamic","mcp_app","unknown"]);
const fields={
 route,
 routeBasis:z.enum(["planned","actual","unknown"]),
 required:tags,
 experiment:z.enum(["real_authorized","synthetic_benchmark","isolated_replay"]),
};
const coherentRoute=<T extends {route:string;routeBasis:string}>(v:T)=>(v.route==="unknown")===(v.routeBasis==="unknown");
export const UiCohortInputSchema=z.object({runtime:UiResolvedRuntimeSchema,...fields}).strict().refine(coherentRoute);
export type UiCohortInput=z.infer<typeof UiCohortInputSchema>;

const attempt={
 kind:z.literal("attempt"),
 call:positive,
 // The existing trace attempt ordinal can include intent/repair and is NOT
 // sufficient to infer whether this was the first AUTHOR dispatch.
 firstAuthorAttempt:z.boolean().nullable(),
 actualRoute:route,
 dispatch:z.enum(["confirmed","unknown","not_sent"]),
 transport:z.enum(["complete","incomplete","failed","unknown","cancelled"]),
 contract:z.enum(["accepted","rejected","partial","unknown"]),
 coverage:z.enum(["complete","missing_required","unknown"]),
 failureDomain:z.enum(["none","model_contract","harness_route","provider_transport","security","unknown"]),
 attributionEvidence:z.enum(["none","verified_contract_path","verified_route_gate","provider_receipt","authorization_receipt","unknown"]),
 failureStage:z.enum(["none","intent","delivery_scope","wire","schema","semantic","program_probe","authority","transport","unknown"]).optional(),
 reasonCode:z.enum(["none","requested_action_missing","invalid_reply_document_blocks","invalid_reply_document_wire","invalid_program_output","model_output_incomplete","rate_limited","transport_failed","lease_invalid","permission_denied","unknown"]).optional(),
 modelReturnMs:ms.optional(),providerWallMs:ms.optional(),inputTokens:whole.optional(),outputTokens:whole.optional(),
 validationSyncMs:ms.optional(),validationAsyncMs:ms.optional(),probeOverlapMs:ms.optional(),probeFinalWaitMs:ms.optional(),
 // Proven capabilities are Host probe receipts only. Browser cadence or
 // visual quality never follows from a QuickJS proof.
 checkedProgramTags:z.array(UiCapabilityTagSchema).max(16).refine(v=>new Set(v).size===v.length).optional(),
};
const turn={
 kind:z.literal("turn"),
 outcome:z.enum(["complete","partial","failed","cancelled","unknown"]),
 coverage:z.enum(["complete","missing_required","unknown"]),
 attemptCount:whole,
};
const inputBase={version:z.literal(1),taskId:z.string().regex(/^ct_[a-f0-9]{32}$/u),generation:positive,turn:positive,eventAt:whole,runtime:UiResolvedRuntimeSchema,...fields};
const storedBase={version:z.literal(1),runKey:opaque,cohortKey:opaque,identityKnown:z.boolean(),eventAt:whole,...fields};
type AttemptConsistency={
 kind:"attempt";route:string;routeBasis:string;actualRoute:string;failureDomain:string;attributionEvidence:string;dispatch:string;transport:string;contract:string;coverage:string
};
function coherentAttempt(v:AttemptConsistency){
 if(v.routeBasis==="actual"&&v.route!==v.actualRoute)return false;
 const support:Record<string,string>={none:"none",model_contract:"verified_contract_path",harness_route:"verified_route_gate",provider_transport:"provider_receipt",security:"authorization_receipt",unknown:"unknown"};
 if(support[v.failureDomain]!==v.attributionEvidence)return false;
 if(v.dispatch!=="confirmed"&&v.transport==="complete")return false;
 if(v.transport!=="complete"&&v.contract==="accepted")return false;
 if(v.coverage==="complete"&&v.contract!=="accepted")return false;
 if(v.failureDomain==="none"&&(v.transport==="failed"||v.transport==="incomplete"||v.contract==="rejected"||v.contract==="partial"||v.coverage==="missing_required"))return false;
 if(v.failureDomain==="model_contract"&&(v.transport!=="complete"||!(v.contract==="rejected"||v.contract==="partial"||v.coverage==="missing_required")))return false;
 if(v.failureDomain==="provider_transport"&&v.transport==="complete")return false;
 return true;
}
const coherent=<T extends {route:string;routeBasis:string;required:unknown;kind:"attempt"|"turn";coverage:string}>(v:T)=>coherentRoute(v)&&
 !(v.required===null&&v.coverage==="complete")&&(v.kind==="attempt"?coherentAttempt(v as T&AttemptConsistency):
  (v as T&{outcome:string}).outcome!=="complete"||v.coverage!=="missing_required");
export const UiObservationInputSchema=z.discriminatedUnion("kind",[
 z.object({...inputBase,...attempt}).strict(),
 z.object({...inputBase,...turn}).strict(),
]).refine(coherent);
export const UiStoredObservationSchema=z.discriminatedUnion("kind",[
 z.object({...storedBase,...attempt}).strict(),
 z.object({...storedBase,...turn}).strict(),
]).refine(coherent);
export type UiObservationInput=z.infer<typeof UiObservationInputSchema>;
export type UiStoredObservation=z.infer<typeof UiStoredObservationSchema>;
export type UiStoredAttempt=Extract<UiStoredObservation,{kind:"attempt"}>;

const traceProjection=CareerTaskEventTraceSchema.pick({generation:true,turn:true,call:true,parentSequence:true,resultOf:true,outcome:true,elapsedMs:true,inputTokens:true,outputTokens:true,validationOutcome:true,validationStages:true,programCandidateTiming:true});
const eventProjection=z.object({sequence:positive,kind:z.enum(["model","receipt","decision"]),trace:traceProjection}).strip();
type TraceMetrics=Pick<UiStoredAttempt,"transport"|"contract"|"modelReturnMs"|"inputTokens"|"outputTokens"|"validationSyncMs"|"validationAsyncMs"|"probeOverlapMs"|"probeFinalWaitMs">;
/** Take only the same Host model event's receipt/validation projection. Never
 * infer route, author ordinal, failure domain or coverage from raw detail. */
export function projectUiAttemptTrace(rawStart:unknown,rawReceipt?:unknown,rawDecision?:unknown):TraceMetrics{
 const result:TraceMetrics={transport:"unknown",contract:"unknown"};
 const start=eventProjection.safeParse(rawStart);
 if(!start.success||start.data.kind!=="model"||start.data.trace.call===undefined)return result;
 const s=start.data;
 const same=(candidate:z.infer<typeof eventProjection>)=>candidate.sequence>s.sequence&&candidate.trace.generation===s.trace.generation&&candidate.trace.call===s.trace.call&&
  (candidate.trace.turn===undefined||s.trace.turn===undefined||candidate.trace.turn===s.trace.turn);
 const receipt=eventProjection.safeParse(rawReceipt);
 if(receipt.success&&receipt.data.kind==="receipt"&&same(receipt.data)&&receipt.data.trace.resultOf===s.sequence){
  const r=receipt.data.trace;
  result.transport=r.outcome==="ok"?"complete":r.outcome==="incomplete"?"incomplete":r.outcome==="failed"?"failed":"unknown";
  if(r.elapsedMs!==undefined&&ms.safeParse(r.elapsedMs).success)result.modelReturnMs=r.elapsedMs;
  if(r.inputTokens!==undefined)result.inputTokens=r.inputTokens;
  if(r.outputTokens!==undefined)result.outputTokens=r.outputTokens;
 }
 const decision=eventProjection.safeParse(rawDecision);
 if(decision.success&&decision.data.kind==="decision"&&same(decision.data)&&decision.data.trace.parentSequence===s.sequence){
  const d=decision.data.trace;
  result.contract=d.validationOutcome??"unknown";
  for(const basis of ["sync_wall","async_probe_wall"] as const){
   const rows=d.validationStages?.filter(row=>row.basis===basis);
   if(rows?.length){
    const sum=rows.reduce((n,row)=>n+row.elapsedMs,0);
    if(ms.safeParse(sum).success)result[basis==="sync_wall"?"validationSyncMs":"validationAsyncMs"]=sum;
   }
  }
  const probe=d.programCandidateTiming;
  if(probe){
   // Distinct observed intervals; overlap must not be added to wall time.
   const overlap=Math.max(0,Math.min(probe.probeFinishedMs,probe.reasonerReturnedMs)-probe.probeStartedMs);
   if(ms.safeParse(overlap).success)result.probeOverlapMs=overlap;
   if(probe.finalTakeWaitMs!==undefined&&ms.safeParse(probe.finalTakeWaitMs).success)result.probeFinalWaitMs=probe.finalTakeWaitMs;
  }
 }
 return result;
}

/** Caller must supply a Host-verified committed/candidate block from the
 * existing admission path, not model wire. Contract+digest validation is
 * defense in depth, not authentication. Never infer actual playback, semantic
 * numeric accuracy or geometry relationships from sampled state changes. */
export function checkedProgramCapabilityTags(block:unknown):UiCapabilityTag[]{
 const parsed=ProgramUiBlockSchema.safeParse(block);
 if(!parsed.success)return [];
 const {artifact,receipt}=parsed.data,{codeHash,artifactId,revision,...draft}=artifact;
 if(programUiArtifactDigest(draft,{artifactId,revision})!==codeHash)return [];
 const proven:UiCapabilityTag[]=[];
 if(receipt.buttonChanged)proven.push("discrete_controls");
 if(receipt.sliderChanged)proven.push("numeric_binding");
 if(receipt.toggleIds?.length)proven.push("toggle_state");
 if(receipt.timelineChecked)proven.push("timeline_seek");
 if(receipt.dragChecked)proven.push("direct_manipulation");
 if(receipt.geometryChanged&&receipt.scenePresent)proven.push("vector_geometry");
 return proven;
}

type ScoreRow=Pick<UiStoredAttempt,"kind"|"firstAuthorAttempt"|"dispatch"|"transport"|"contract"|"coverage">&Partial<Pick<UiStoredAttempt,"route"|"routeBasis"|"actualRoute"|"failureDomain"|"checkedProgramTags"|"modelReturnMs"|"providerWallMs"|"inputTokens"|"outputTokens">>|{kind:"turn";outcome:string;coverage:string};
type Rate={successes:number;evaluated:number;status:"unknown"|"collecting"|"tentative"|"observed";observedRate?:number;posteriorMean?:number;wilson95?:readonly[number,number]};
const summarize=(yes:number,no:number,known:boolean):Rate=>{
 const evaluated=known?yes+no:0;
 if(!evaluated)return {successes:0,evaluated:0,status:"unknown" as const};
 const p=yes/evaluated,z=1.96,denominator=1+z*z/evaluated,center=(p+z*z/(2*evaluated))/denominator;
 const error=z*Math.sqrt(p*(1-p)/evaluated+z*z/(4*evaluated*evaluated))/denominator;
 return {successes:yes,evaluated,status:evaluated<10?"collecting" as const:evaluated<30?"tentative" as const:"observed" as const,
  observedRate:p,posteriorMean:(yes+1)/(evaluated+2),wilson95:[Math.max(0,center-error),Math.min(1,center+error)] as const};
};
/** Conservative shadow statistics, no cross-version pooling or routing.
 * Contract success alone is not full capability success. Count model-specific
 * failures only with verified model contract attribution; other failures
 * retain cost and outcome but do not poison this rate. */
export function shadowUiCohort(rows:readonly ScoreRow[],identityKnown:boolean){
 const attempts=rows.filter((r):r is Extract<ScoreRow,{kind:"attempt"}>=>r.kind==="attempt");
 const turns=rows.filter((r):r is Extract<ScoreRow,{kind:"turn"}>=>r.kind==="turn");
 const first=attempts.filter(row=>row.dispatch==="confirmed"&&row.firstAuthorAttempt===true);
 const yes=first.filter(row=>row.route!==undefined&&row.route!=="unknown"&&row.actualRoute===row.route&&row.transport==="complete"&&row.contract==="accepted"&&row.coverage==="complete"&&row.failureDomain==="none").length;
 const no=first.filter(row=>(row.actualRoute===row.route||row.actualRoute==="unknown")&&row.transport==="complete"&&row.failureDomain==="model_contract"&&(row.contract==="rejected"||row.contract==="partial"||row.coverage==="missing_required")).length;
 const finished=turns.filter(row=>row.outcome==="complete"||row.outcome==="partial"||row.outcome==="failed");
 const complete=finished.filter(row=>row.outcome==="complete"&&row.coverage==="complete").length;
 const failed=finished.filter(row=>row.outcome==="partial"||row.outcome==="failed").length;
 const firstContract=summarize(yes,no,identityKnown);
 const domains={model_contract:0,harness_route:0,provider_transport:0,security:0,unknown:0};
 for(const a of attempts)if(a.failureDomain&&a.failureDomain!=="none")domains[a.failureDomain]++;
 const hostProbeCounts:Partial<Record<UiCapabilityTag,number>>={};
 for(const a of attempts)for(const tag of a.checkedProgramTags??[])hostProbeCounts[tag]=(hostProbeCounts[tag]??0)+1;
 const numeric=(key:"modelReturnMs"|"providerWallMs"|"inputTokens"|"outputTokens")=>{
  const measured=attempts.flatMap(a=>typeof a[key]==="number"?[a[key]]:[]).sort((a,b)=>a-b);
  return {reported:measured.length,unknown:attempts.length-measured.length,...(measured.length?{
   total:measured.reduce((a,b)=>a+b,0),p50:measured[Math.ceil(measured.length*.5)-1],p95:measured[Math.ceil(measured.length*.95)-1],
  }:{})};
 };
 return {attempts:attempts.length,transportFailures:attempts.filter(row=>row.transport==="failed").length,transportIncomplete:attempts.filter(row=>row.transport==="incomplete").length,
  transportUnknown:attempts.filter(row=>row.transport==="unknown").length,cancelledAttempts:attempts.filter(row=>row.transport==="cancelled").length,
  routeMismatch:attempts.filter(row=>row.actualRoute!==undefined&&row.actualRoute!=="unknown"&&row.route!==undefined&&row.route!=="unknown"&&row.actualRoute!==row.route).length,
  firstUnknown:first.length-(identityKnown?yes+no:0),firstContract,completeTurns:summarize(complete,failed,true),
  publishedTurns:turns.filter(row=>row.outcome==="complete").length,
  partialTurns:turns.filter(row=>row.outcome==="partial").length,cancelledTurns:turns.filter(row=>row.outcome==="cancelled").length,unknownTurns:turns.filter(row=>row.outcome==="unknown"||row.outcome==="complete"&&row.coverage!=="complete").length,
  failureDomains:domains,hostProbeCounts,
  measured:{modelReturnMs:numeric("modelReturnMs"),providerWallMs:numeric("providerWallMs"),inputTokens:numeric("inputTokens"),outputTokens:numeric("outputTokens"),costUsd:"not_observed" as const},
  motionQuality:"not_observed" as const,visualQuality:"not_observed" as const,
  // Experiment match and independent task diversity still need additional
  // validation. Even a dense cell is not automatically comparable.
  comparable:false as const};
}
