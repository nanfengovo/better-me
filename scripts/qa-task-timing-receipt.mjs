// QA-only: read one explicitly authorized fictional task, emit a numeric/enum
// projection. Never print a raw task, prompt, provider payload, thought, key,
// owner id, paths, arbitrary model names, source ids, tool content or reply.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const taskIdPattern = /^ct_[a-f0-9]{32}$/u;
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const ms = v => typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
const time = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(v) && Number.isFinite(Date.parse(v)) ? v : null;
const gap = (a,b) => a && b && Date.parse(b) >= Date.parse(a) ? Date.parse(b)-Date.parse(a) : null;
const oneOf = (v, xs) => xs.includes(v) ? v : null;
const sha = v => createHash("sha256").update(v).digest("hex");
const codes = new Set([
  "invalid_json","invalid_plain_chat_reply","invalid_free_chat_reply","invalid_reply_document","invalid_reply_document_shape",
  "invalid_reply_document_block","invalid_reply_document_order","invalid_presentation_layout","requested_interaction_missing",
  "requested_presentation_missing","requested_composition_missing","requested_chart_missing","requested_composition_control_missing",
  "requested_program_missing","program_ui_not_available","invalid_delivery_item","unverified_delivery_evidence","invalid_delivery_plan",
  "invalid_delivery_criteria","invalid_delivery_review","invalid_reply_document_geometry","invalid_reply_document_formula",
  "invalid_reply_document_expression","invalid_reply_document_reference","decision_repair_exhausted","chat_delivery_retry_exhausted",
  "model_output_incomplete","active_time_budget","model_call_budget","model_output_budget","decision_output_budget",
  "local_chat_context_limit","runtime_binding_changed","provider_unavailable","operation_failed","host_restarted","host_stopped",
  "resume_source_excluded","presentation_unrelated_resume_request","presentation_requires_reply_document",
  "invalid_simulation_draft","invalid_comparison_cells","invalid_reply_document_blocks","invalid_reply_document_semantics",
  "comparison_source_coverage","duplicate_presentation_view","simulation_step_count","requested_presentation_count",
  "requested_presentation_order_missing","requested_surface_relation_failed","requested_surface_relation_unobserved",
  "requested_surface_invalid_state","requested_surface_control_missing","requested_surface_geometry_missing",
  "requested_text_editor_structured_required","requested_text_editor_missing","requested_text_editor_independent_count",
  "requested_text_group_reset_missing","requested_text_control_missing","invalid_text_review","requested_action_missing",
  "simulation_source_benchmark","simulation_source_capacity","simulation_source_initial_state","simulation_source_series",
  "simulation_source_input","simulation_source_transition","chat_skill_lookup_unavailable","delivery_input_required",
  "invalid_experience_reply","invalid_employer_discovery","invalid_job_search_comparison","invalid_resume_replacement",
  "invalid_resume_candidate","candidate_source_attribution_conflict","candidate_current_work_omitted",
]);
const safeReason = (detail,activity) => {
  const raw = typeof detail === "string" ? /^(?:Rejected conversational output|Rejected decision): ([a-z0-9_-]{1,90})(?=[;. ]|$)/u.exec(detail)?.[1] ?? detail : null;
  if (codes.has(raw)) return raw;
  // No free-form validation detail; only a coarse Host-supplied category.
  return oneOf(activity?.reason,["invalid_reply","incomplete","budget","cancelled","interrupted","provider"]) ?? "unclassified";
};
// Exact finite receipt fields only. A local TLS tunnel does not establish
// provider acceptance, and remote termination remains unknown.
function nativeTimelineProjection(value) {
  if(!value||typeof value!=="object"||Array.isArray(value)||value.version!==1||value.basis!=="local_runner_admission")return null;
  const deliveryPolicy=oneOf(value.deliveryPolicy,["terminal_only","accepted_fragments","not_requested"]);
  const fields=["firstAcceptedFrameMs","firstProviderStreamFrameMs","firstPreterminalTextFrameMs","terminalFrameMs","runnerReturnedMs","firstHostReplyReleaseMs"];
  if(!deliveryPolicy||Object.keys(value).length!==fields.length+3||fields.some(field=>value[field]!==null&&(!Number.isSafeInteger(value[field])||value[field]<0||value[field]>600_000)))return null;
  const out=Object.fromEntries(fields.map(field=>[field,value[field]]));
  const {firstAcceptedFrameMs:first,firstProviderStreamFrameMs:provider,firstPreterminalTextFrameMs:text,terminalFrameMs:terminal,runnerReturnedMs:returned,firstHostReplyReleaseMs:release}=out;
  if([provider,text,terminal,release].some(v=>v!==null&&(first===null||v<first))||
    (provider!==null&&text!==null&&text<provider)||(terminal!==null&&text!==null&&terminal<text)||
    (release!==null&&(deliveryPolicy==="not_requested"||deliveryPolicy==="terminal_only"&&(terminal===null||returned===null||release<terminal||release<returned))))return null;
  return {version:1,basis:"local_runner_admission",deliveryPolicy,...out};
}
function nativeFailureProjection(value) {
  if (!value || value.version !== 1 || !["opencode","codex","claude-code","gemini-cli"].includes(value.executorId)
      || value.remoteTermination !== "unknown" || value.retryable !== false
      || ![true,false,null].includes(value.stdoutObserved)) return null;
  const reason=oneOf(value.reason,["timeout","cancelled"]);
  const progress=oneOf(value.progress,["none","session_initialized","step_started","provider_stream_started","reasoning_frame","assistant_frame","text_frame","answer_fragment","terminal_frame"]);
  const localProcessClose=oneOf(value.localProcessClose,["observed","unknown"]);
  const localExitSignal=oneOf(value.localExitSignal,["sigterm","sigkill","other","none","unknown"]);
  const timeoutKind=oneOf(value.timeoutKind,["hard_deadline","no_observed_progress"]);
  const proxyConnect=oneOf(value.proxyConnect,["no_connect_observed","connect_requested","tunnel_established","blocked_non_public","connection_failed"]);
  if (!reason || !progress || !localProcessClose || !localExitSignal
      || (value.timeoutKind!==undefined&&!timeoutKind) || (value.proxyConnect!==undefined&&!proxyConnect)) return null;
  return {version:1,executorId:value.executorId,reason,progress,localProcessClose,localExitSignal,
    stdoutObserved:value.stdoutObserved,remoteTermination:"unknown",retryable:false,timeoutKind,proxyConnect};
}
function nativeProtocolIssueProjection(value){
  if(value?.version!==1||value.executorId!=="claude-code")return null;
  const stage=oneOf(value.stage,["invalid_json","postterminal","invalid_session","startup_metadata","duplicate_init","init_tools","init_mcp","init_plugins","preinit_event","rate_limit_metadata","stream_event","stream_envelope","stream_payload","stream_replay","stream_sequence","stream_message_id","assistant_content","user_result","system_subtype","final_result","unknown_event","missing_initialization","missing_terminal","empty_answer"]);
  const eventType=oneOf(value.eventType,["system","assistant","user","result","rate_limit_event","stream_event","unknown","none"]);
  const systemSubtype=oneOf(value.systemSubtype,["init","ui_invalidate","thinking_tokens","status","compact_boundary","unknown","none"]);
  return stage&&eventType&&systemSubtype?{version:1,executorId:"claude-code",stage,eventType,systemSubtype}:null;
}
const validationStages = new Set([
  "wire_parse","source_binding","text_patch_anchor","program_probe","partial_document","draft_normalize","document_candidate",
  "document_order","reply_schema","intent_decision","resume_read_validation","delivery_verify","delivery_draft","delivery_plan",
  "free_chat_wire","resume_scope","authority_scope","presentation_semantics","business_contract","chat_cards",
]);
// The speculative sandbox span overlaps model dispatch. Keep its work and
// final await separate from the post-return validation-stage sum.
function candidateTimingProjection(t) {
  if(t?.basis!=="monotonic_reasoner_interval_v1"||!["reused","rejected","discarded"].includes(t.disposition))return null;
  const numbers=[t.probeStartedMs,t.probeFinishedMs,t.reasonerReturnedMs];
  if(numbers.some(n=>typeof n!=="number"||!Number.isFinite(n)||n<0)||t.probeFinishedMs<t.probeStartedMs)return null;
  if(t.disposition==="discarded"?t.finalTakeWaitMs!==undefined:typeof t.finalTakeWaitMs!=="number"||!Number.isFinite(t.finalTakeWaitMs)||t.finalTakeWaitMs<0)return null;
  const round=n=>Math.round(n*1000)/1000;
  const wall=t.probeFinishedMs-t.probeStartedMs;
  const overlap=Math.max(0,Math.min(t.probeFinishedMs,t.reasonerReturnedMs)-t.probeStartedMs);
  return {basis:t.basis,disposition:t.disposition,
    probeStartedMs:t.probeStartedMs,probeFinishedMs:t.probeFinishedMs,reasonerReturnedMs:t.reasonerReturnedMs,
    probeWallMs:round(wall),overlapWithReasonerMs:round(overlap),
    probeAfterReasonerMs:round(wall-overlap),finalTakeWaitMs:t.finalTakeWaitMs??null};
}
function validationProjection(trace) {
  if(!Array.isArray(trace?.validationStages)||trace.validationStages.length>24)return null;
  const stages=trace.validationStages.flatMap(row => {
    if(!validationStages.has(row?.stage)||!["sync_wall","async_probe_wall"].includes(row?.basis)||!["returned","threw"].includes(row?.outcome)
      ||typeof row.elapsedMs!=="number"||!Number.isFinite(row.elapsedMs)||row.elapsedMs<0)return [];
    return [{stage:row.stage,elapsedMs:row.elapsedMs,basis:row.basis,outcome:row.outcome}];
  });
  if(stages.length!==trace.validationStages.length)return null;
  const total=basis=>{
    const matched=stages.filter(row=>row.basis===basis);
    return matched.length?Math.round(matched.reduce((sum,row)=>sum+row.elapsedMs,0)*1000)/1000:null;
  };
  return {basis:"monotonic_call_site_wall",outcome:oneOf(trace.validationOutcome,["accepted","rejected","partial"]),stages,
    syncWallMeasuredMs:total("sync_wall"),asyncProbeWallMeasuredMs:total("async_probe_wall"),
    programCandidateTiming:candidateTimingProjection(trace.programCandidateTiming)};
}
const visiblePhase = v=>oneOf(v,["idle","thinking","reading","searching","executing","subagent","drafting","completed","failed","cancelled"]);
const effort = v=>oneOf(v,["low","medium","high","xhigh","max","ultra","persistent","minimal","none"]);
const status = v=>oneOf(v,["ready","running","awaiting_answer","awaiting_review","paused","interrupted","budget_exhausted","failed","revoked","completed"]);
const phase = v=>oneOf(v,["resume_text_plan","resume_text_draft","resume_sentence_target","resume_sentence_polish","decision","tool_source","tool","verify","free_chat","experience_refine","job_search_comparison","employer_discovery","resume_replacement","resume_candidate","resume_candidate_bound","project_understanding","jd_match","mock_interview","career_coach","jd_intake","jd_ocr","studio_analysis","studio_committee","career_inventory","growth_practice"]);
const knownOutcome = v=>oneOf(v,["ok","failed","incomplete"]);
const finishReason = v=>oneOf(v,["stop","length","tool_calls","content_filter","cancelled","error","incomplete","unknown"]);
const numericProjection = (o, fields)=>Object.fromEntries(fields.map(k=>[k,ms(o?.[k])]));
const localTiming = o=>o ? numericProjection(o,["queuedMs","loadMs","prefillMs","decodeMs","cachedTokens"]) : null;
function fragmentTiming(o) {
  const recorderStartedAt=time(o?.recorderStartedAt), recorderElapsedMs=ms(o?.recorderElapsedMs);
  if(recorderStartedAt===null||recorderElapsedMs===null)return null;
  const fields=numericProjection(o,["firstObservedFragmentMs","firstObservedTextMs","firstObservedProvisionalProseMs","firstObservedReplyWireMs","firstObservedThoughtMs"]);
  // Impossible durations are unknown rather than a plausible-looking number.
  for(const k of Object.keys(fields))if(fields[k]!==null&&fields[k]>recorderElapsedMs)fields[k]=null;
  return {recorderStartedAt,recorderElapsedMs,...fields};
}
function safeDb(file) {
  const stat=lstatSync(file); if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error("unsafe_file");
  return new DatabaseSync(file,{readOnly:true,allowExtension:false,timeout:500});
}
export function readOneTask(taskDir,id) {
  if(!taskIdPattern.test(id))throw Error("invalid_task_id");
  const file=path.join(taskDir,"task-journal-v1","journal.sqlite");
  const marker=path.join(taskDir,"task-journal-authority-v1.json");
  if(existsSync(file)||existsSync(marker)) {
    // Never allow compatibility mirror to stand in for an activated DB.
    if(!existsSync(file)||!existsSync(marker))throw Error("authority_unverified");
    const mark=JSON.parse(readFileSync(marker,"utf8"));
    const db=safeDb(file);
    try {
      const meta=db.prepare("SELECT owner,ready FROM journal_meta WHERE id=1").get();
      if(mark.storage!=="sqlite"||![1,2].includes(mark.schema)||meta?.ready!==1||meta.owner!==mark.ownerId)throw Error("authority_unverified");
      const row=db.prepare("SELECT payload,payload_hash,pending FROM task_journal WHERE id=?").get(id);
      if(!row)return undefined;
      if(sha(row.payload)!==row.payload_hash)throw Error("payload_hash_mismatch");
      const store=JSON.parse(row.payload);
      if(store.task?.id!==id||store.task?.ownerId!==mark.ownerId)throw Error("identity_mismatch");
      let lease=null;
      if(mark.schema===2) {
        const h=db.prepare("SELECT payload_hash,run_generation,revision,active_ms,last_active_at FROM task_heartbeat WHERE id=?").get(id);
        if(h&&h.payload_hash===row.payload_hash&&h.run_generation===store.runGeneration&&h.revision===store.task.revision
             &&store.task.status==="running"&&count(h.active_ms)!==null&&h.active_ms>=store.task.usage.activeMs)
          lease={activeMs:h.active_ms,lastActiveAt:new Date(h.last_active_at).toISOString()};
      }
      return {store,source:"authoritative_sqlite",mirrorPending:row.pending===1,lease};
    } finally {db.close();}
  }
  const legacy=path.join(taskDir,id+".json");
  if(!existsSync(legacy))return undefined;
  const stat=lstatSync(legacy);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error("unsafe_file");
  const store=JSON.parse(readFileSync(legacy,"utf8"));
  if(store.task?.id!==id)throw Error("identity_mismatch");
  return {store,source:"legacy_json_no_authority_marker",mirrorPending:null,lease:null};
}
function readStream(taskDir,id) {
  const file=path.join(taskDir,"..","task-execution-observations-v1","events.sqlite");
  if(!existsSync(file))return [];
  const db=safeDb(file);
  try {
    // The producer has bounded and already reduced these observation rows; the
    // projection below still never echoes their payload or raw IDs.
    const cur=db.prepare("SELECT first_seq FROM cursors WHERE id=?").get(id);
    if(!cur)return [];
    return db.prepare("SELECT body FROM observations WHERE task_id=? AND seq>=? ORDER BY seq").all(id,cur.first_seq)
      .map(x=>JSON.parse(x.body));
  } finally {db.close();}
}
export function project(receipt, stream=[], renderReceipt=null) {
  const {store,source,mirrorPending,lease}=receipt,t=store.task;
  if(!taskIdPattern.test(t?.id??""))throw Error("invalid_task_id");
  const rows=Array.isArray(t.events)?t.events:[];
  const turn=count(t.turn);
  // Legacy tasks may have no turn. In that case group by generation, not by
  // guessing a missing turn. For a live turn use current generation only.
  const generation=count(store.runGeneration);
  const events=rows.filter(e=>e.trace?.generation===generation);
  const started=events.find(e=>e.kind==="started");
  const latest=events.at(-1);
  const calls=events.filter(e=>e.kind==="model");
  const prevCreatedOrAnswer=[...rows].reverse().find(e=>(e.kind==="created"||e.kind==="answer")&&started&&e.sequence<started.sequence);
  const observations=Array.isArray(store.recent)?store.recent:[];
  const retried=[];
  const attempts=calls.map((e,index)=>{
    const tr=e.trace??{}, next=calls[index+1];
    const observed=observations.findLast(x=>x?.providerCallOrdinal===tr.call);
    const o=observed?.providerObservation;
    const result=events.find(x=>x.trace?.resultOf===e.sequence);
    const inBetween=events.filter(x=>x.sequence>e.sequence&&(!next||x.sequence<next.sequence));
    const failed=inBetween.find(x=>x.kind==="decision"&&(x.trace?.outcome==="failed"||x.chatActivity?.stage==="retry"));
    const decision=inBetween.find(x=>x.kind==="decision");
    const hasValidate=result?.chatActivity?.stage==="validating";
    let reject=null;
    if(failed) {
      reject={at:time(failed.at),sequence:count(failed.sequence),code:safeReason(failed.detail,failed.chatActivity),nextCall:count(next?.trace?.call),toNextAdmissionMs:gap(time(failed.at),time(next?.at))};
      retried.push({rejectedCall:count(tr.call),...reject});
    }
    const resultAt=time(result?.at), nextAt=time(next?.at);
    const terminalDecision=decision&&result&&decision.sequence>=result.sequence;
    const validationComplete=hasValidate&&terminalDecision?gap(resultAt,time(decision.at)):null;
    const admittedAt=time(e.at);
    const fragments=stream.filter(x=>x?.taskId===t.id&&x.type==="model_finished"&&time(x.timestamp)&&admittedAt&&resultAt
      &&gap(admittedAt,time(x.fragmentTiming?.recorderStartedAt))!==null&&gap(time(x.timestamp),resultAt)!==null
      &&gap(time(x.fragmentTiming?.recorderStartedAt),time(x.timestamp))!==null);
    const directFragment=fragmentTiming(o?.executionSummary?.fragmentTiming);
    const streamFragment=fragments.length===1?fragmentTiming(fragments[0].fragmentTiming):null;
    const measuredFragments=directFragment??streamFragment;
    const validators=inBetween.filter(row=>row.kind==="decision"&&row.trace?.parentSequence===e.sequence&&row.trace?.call===tr.call&&Array.isArray(row.trace?.validationStages));
    const validationTiming=validators.length===1?validationProjection(validators[0].trace):null;
    const stage=oneOf(observed?.delivery,["plan","draft","review","resume_reading"])??oneOf(e.chatActivity?.delivery,["plan","draft","review"]);
    return {call:count(tr.call),attempt:count(tr.attempt),startSequence:count(e.sequence),phase:phase(tr.phase),deliveryStage:stage,admittedAt,
      returnedAt:resultAt,returnSequence:count(result?.sequence),outcome:knownOutcome(result?.trace?.outcome),finishReason:finishReason(observed?.finishReason),
      hostReasonerElapsedMs:ms(result?.trace?.elapsedMs),providerReportedWallMs:ms(o?.wallMs),
      providerReportedDurationMs:ms(o?.durationMs),providerEffort:effort(o?.effort),firstDeltaMs:measuredFragments?.firstObservedFragmentMs??null,
      firstDeltaBasis:directFragment?"provider_call_correlated_recorder":streamFragment?"unique_recorder_within_admission_return_interval":"unmeasured",
      fragmentTiming:measuredFragments,
      providerReportedInputTokens:count(result?.trace?.inputTokens??o?.inputTokens),providerReportedOutputTokens:count(result?.trace?.outputTokens??o?.outputTokens),
      // Provider-reported count, never infer it from text, wall time or total output.
      providerReportedThoughtTokens:count(o?.executionSummary?.thoughtTokens),
      localTiming:localTiming(result?.trace?.localTiming??o?.localTiming),providerCachedInputTokens:count(o?.cachedInputTokens),
      nativeTimeline:nativeTimelineProjection(o?.nativeDispatch?.timeline),
      nativeFailure:nativeFailureProjection(result?.trace?.nativeFailure),
      nativeProtocolIssue:nativeProtocolIssueProjection(result?.trace?.nativeProtocolIssue),
      admittedToReturnEventMs:gap(time(e.at),resultAt),
      returnToDecisionEventMs:validationComplete,validationStatus:validationTiming?.outcome??(failed?"rejected":validationComplete!==null?"decision_observed":"unmeasured"),
      validationTiming,
      returnToNextAdmissionMs:gap(resultAt,nextAt),rejected:reject};
  });
  let retryOrdinal=0;
  const retries=retried.map(row=>{
    const next=attempts.find(a=>a.call!==null&&a.call===row.nextCall);
    // The rejection exists even if a follow-up admission has not occurred.
    // Report its timing separately; do not infer that another call ran.
    return {...row,retryNumber:next?++retryOrdinal:null,retryAdmitted:!!next,
      retryCallAttempt:next?.attempt??null,retryReasonerElapsedMs:next?.hostReasonerElapsedMs??null,
      retryProviderWallMs:next?.providerReportedWallMs??null,
      retryReturnToDecisionEventMs:next?.returnToDecisionEventMs??null,retryValidationTiming:next?.validationTiming??null,
      retryOutcome:next?.outcome??null,
      rejectionToNextReturnEventMs:gap(row.at,next?.returnedAt)};
  });
  // Only observation types and closed enums. No provider IDs or freeform
  // execution summary text, even if a malformed producer puts it in a row.
  const since=time(started?.at);
  const streamEvents=stream.filter(e=>e?.taskId===t.id&&time(e.timestamp)&&since&&Date.parse(e.timestamp)>=Date.parse(since)).flatMap(e=>{
    const base={seq:count(e.seq),at:time(e.timestamp)};
    switch(e.type){
      case "phase":return [{...base,type:"phase",phase:visiblePhase(e.phase)}];
      case "effort_applied":return [{...base,type:"effort_applied",effort:effort(e.effort)}];
      case "model_finished":return [{...base,type:"model_finished",ok:e.ok===true?true:e.ok===false?false:null,fragmentTiming:fragmentTiming(e.fragmentTiming)}];
      case "reply_block_progress":return [{...base,type:"reply_block_progress",blockIndex:count(e.blockIndex),status:oneOf(e.status,["declared","ready","degraded","awaiting_commit"])}];
      case "completed":return [{...base,type:"completed",durationMs:ms(e.summary?.durationMs),effort:effort(e.summary?.effort),toolCount:count(e.summary?.toolCount)}];
      default:return [];
    }
  });
  // Render timestamps are deliberately absent unless captured externally on
  // the exact same tested turn/revision; no Host elapsed proxy.
  const render=renderReceipt&&renderReceipt.taskId===t.id&&renderReceipt.generation===generation&&renderReceipt.revision===t.revision
    ? {basis:"operator_captured_browser_receipt",...numericProjection(renderReceipt,["requestToFirstProvisionalMs","requestToFirstCommittedMs","requestToInteractiveMs","firstCommittedToInteractiveMs","interactionEventToFrameMs","reactCommitMs"])}
    : {basis:"unmeasured",requestToFirstProvisionalMs:null,requestToFirstCommittedMs:null,requestToInteractiveMs:null,firstCommittedToInteractiveMs:null,interactionEventToFrameMs:null,reactCommitMs:null};
  const modelMs=attempts.reduce((sum,a)=>sum+(a.hostReasonerElapsedMs??0),0);
  const completed=attempts.filter(a=>a.hostReasonerElapsedMs!==null).length;
  const state=status(t.status);
  const span=gap(since,time(latest?.at));
  return {schema:"qa-timing-receipt-v1",taskId:t.id,source,mirrorPending,revision:count(t.revision),generation,turn,status:state,
    terminal:state!==null&&!["ready","running","created"].includes(state),observedAt:new Date().toISOString(),
    activeMsTotal:count(lease?.activeMs??t.usage?.activeMs),activeMsBasis:lease?"matching_durable_heartbeat":"last_durable_task_snapshot",
    modelCallsTotal:count(t.usage?.modelCalls),toolCallsTotal:count(t.usage?.toolCalls),modelCallsThisGeneration:calls.length,
    previousEventAt:time(prevCreatedOrAnswer?.at),startedAt:since,lastEventAt:time(latest?.at),
    createOrAnswerToStartedMs:gap(time(prevCreatedOrAnswer?.at),since),queueWaitMs:null,
    startedToFirstAdmissionMs:gap(since,time(calls[0]?.at)),recordedGenerationSpanMs:span,completedReasonerMs:modelMs,
    nonModelMsUnattributed:span!==null&&completed===attempts.length&&span>=modelMs?span-modelMs:null,
    allReasonerCallsReturned:completed===attempts.length,attempts,retries,render,streamEvents,
    limitations:["Host admission and durable receipt timestamps include writer/checkpoint scheduling; not exact transport timing.","Return-to-decision is a measured event interval, not pure validation CPU time.","Older stream journals do not retain first-fragment metadata. New recorder callbacks measure Host observation, not provider socket TTFT or browser paint.","Native timeline offsets start at local runner admission; provider-stream/text milestones are accepted CLI frames, and Host release is the callback boundary, never socket TTFT or browser paint.","Queue admission versus user delay is not separately measured; create/answer-to-start is not queue wait.","Current generation only; task usage is cumulative across turns/resumes."]};
}
function findTask(owners,id) {
  const matches=[];
  for(const ent of readdirSync(owners,{withFileTypes:true})) {
    if(!ent.isDirectory()||ent.isSymbolicLink())continue;
    const dir=path.join(owners,ent.name,"career-tasks-v1");
    if(!existsSync(dir))continue;
    const row=readOneTask(dir,id);
    if(row)matches.push({dir,...row});
  }
  if(matches.length!==1)throw Error(matches.length?"ambiguous_task":"task_not_found");
  return matches[0];
}
async function main() {
  const a=process.argv.slice(2),id=a[0];
  if(!taskIdPattern.test(id??"")||!a.includes("--confirmed-fictional-task"))throw Error("explicit_fictional_task_required");
  const opt=name=>{const ix=a.indexOf(name);return ix<0?undefined:a[ix+1];};
  const owners=opt("--owners-dir")??path.join(homedir(),"Library/Application Support/BetterMe/agent/accounts-v1/owners");
  const taskDir=opt("--task-dir"),watch=opt("--watch-seconds");
  const seconds=watch===undefined?0:Number(watch);
  if(!Number.isFinite(seconds)||seconds<0||seconds>600)throw Error("invalid_watch_seconds");
  const renderFile=opt("--render-receipt");
  const until=Date.now()+seconds*1000;
  let last="";
  do {
    const row=taskDir?{dir:taskDir,...readOneTask(taskDir,id)}:findTask(owners,id);
    if(!row.store)throw Error("task_not_found");
    let s=[],render=null;
    try{s=readStream(row.dir,id);}catch{/* telemetry auxiliary; never create/repair journal */}
    if(renderFile)render=JSON.parse(readFileSync(renderFile,"utf8"));
    const report=project(row,s,render);
    const {observedAt:_,...comparison}=report,serialized=JSON.stringify(comparison);
    if(last!==serialized){console.log(JSON.stringify(report));last=serialized;}
    if(!watch||report.terminal||Date.now()>=until)return;
    await new Promise(resolve=>setTimeout(resolve,750));
  }while(true);
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)main().catch(e=>{
  // Generic error text only to avoid leaking paths/provider content.
  const safe=new Set(["explicit_fictional_task_required","invalid_watch_seconds","invalid_task_id","authority_unverified","unsafe_file","payload_hash_mismatch","identity_mismatch","task_not_found","ambiguous_task"]);
  console.error(JSON.stringify({error:safe.has(e?.message)?e.message:"receipt_read_failed"}));process.exitCode=1;
});
