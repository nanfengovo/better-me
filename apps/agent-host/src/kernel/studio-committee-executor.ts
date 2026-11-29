import type { StudioCommitteeTask } from "@better-me/agent-contracts";
import type { StudioContext } from "@better-me/agent-contracts/career-studio";
import { CommitteeReportSchema, validateCommitteeSnapshot, runHiringCommittee } from "@better-me/core/career-intelligence";
import type { EvidenceBroker } from "../understanding/evidence-broker.js";
import { committeeModelRequest } from "../career-studio/committee-model.js";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { digest } from "../tasks/evidence.js";
import { providerJournalFields } from "../tasks/provider-observation.js";
import { committeeDecisionCost, type ClosingReservation } from "./budget-controller.js";
import { event, fail, hold, type Store } from "./kernel-helpers.js";
import { modelOutputText, modelOutputIncomplete, modelFinishReason, RejectedTaskModelOutput, type CareerTaskModelOutput } from "./model-protocol.js";
import { prepareCommitteeTask, revalidateCommitteeSources } from "./studio-committee.js";
import type { TaskExecutionContext } from "./task-execution-context.js";

export type CommitteeReturnedOutput = {
  key:string;output:string;finishReason:ReturnType<typeof modelFinishReason>;
  observedWallMs:number;providerFields:ReturnType<typeof providerJournalFields>;
  rejected:boolean;signal:AbortSignal;incomplete:boolean;
};
export type CommitteeRunHost = TaskExecutionContext<StudioCommitteeTask>&{
  broker:EvidenceBroker;
  validate(task:StudioCommitteeTask):Promise<StudioContext>;
  planRequired(s:Store<StudioCommitteeTask>,minimum:ClosingReservation,withExploration?:ClosingReservation):Promise<{
    available:{modelCalls:number;toolCalls:number;activeMs:number};estimate?:number;explore:boolean;
  }>;
  /** Only the Host can archive returned bytes without reactivating a stopped run. */
  archiveReturned(receipt:CommitteeReturnedOutput):Promise<void>;
};

const frozenReadDetail = "Read frozen committee evidence ";

function legacyAdmittedPages(task:StudioCommitteeTask,modelDetail:string){
  // Old checkpoints can recover admissions between the original dispatch and the next run or model call.
  let pages=0;
  for(let index=task.events.length-1;index>=0;index--){
    const row=task.events[index]!;
    if(row.kind==="model"&&row.detail.startsWith(modelDetail))return pages;
    if(row.kind==="started"||row.kind==="model")pages=0;
    else if(row.kind==="tool_call"&&row.detail.startsWith(frozenReadDetail))pages++;
  }
  return 0;
}

/** Domain orchestration and deterministic wire replay, without access to the
 * writer, root ledger or unmetered provider runtime. */
export async function executeStudioCommittee(host:CommitteeRunHost){
  let fatal:unknown;
  const guarded=async<T>(work:()=>Promise<T>):Promise<T>=>{if(fatal)throw fatal;try{return await work();}catch(error){fatal=error;throw error;}};
  const validate=()=>guarded(async()=>{
    const state=await host.checkpoint(async s=>{await host.validate(s.task);});
    return state;
  });
  const tool=(detail:string,minimum?:ClosingReservation,record?: (s:Store<StudioCommitteeTask>)=>void)=>guarded(async()=>{await host.admitTool(async s=>{
    await host.validate(s.task);if(minimum)await host.planRequired(s,minimum);
    record?.(s);
  },detail);});
  let state=await validate();const task=state.task;
  if(!state.committeeState){
    const files=task.request.code.reduce((count,source)=>count+source.files.length,0),pages=Math.min(8,task.request.statements.length+files),first=committeeDecisionCost(files,pages);
    // Do not spend setup/revalidation on a new committee whose mandatory
    // first page/assessment pair cannot fit even at minimum cost.
    await host.checkpoint(s=>host.planRequired(s,{modelCalls:first.modelCalls,toolCalls:first.toolCalls+task.request.code.length+2*files}).then(()=>{}));
    const context=await host.validate(task),prepared=await prepareCommitteeTask(task,context,host.broker,host.signal,tool);
    state=await host.checkpoint(async s=>{await host.validate(task);s.committeeState=prepared;event(s.task,"tool_result","Complete selected committee snapshot frozen with exact source versions; no model judgment yet.");});
  }
  const prepared=state.committeeState!;
  await validateCommitteeSnapshot(prepared.snapshot);
  if(prepared.snapshot.binding.ownerId!==task.ownerId||prepared.snapshot.binding.workspaceId!==task.rootScopeKey||prepared.snapshot.authorization.grantId!==task.id)fail("invalid_committee_checkpoint",503);
  const cached=prepared.completed.slice(),files=prepared.sources.length,pages=Math.min(8,prepared.snapshot.evidence.filter(item=>prepared.snapshot.authorization.evidenceIds.includes(item.id)).length);
  let cursor=0,remainingPages=0,pagesToReplay=0,finalRole=false,replayingCached=false;
  const pageCount=(output:string)=>{if(output.length>126000)return 0;try{const raw=JSON.parse(output);return raw?.kind==="request_evidence"&&Array.isArray(raw.requests)&&raw.requests.length<=8?raw.requests.length:0;}catch{return 0;}};
  const sources=()=>guarded(()=>revalidateCommitteeSources(prepared.sources,host.broker,host.signal,tool));
  await sources();
  const report=await runHiringCommittee(prepared.snapshot,{
    signal:host.signal,
    // These are protocol bounds, never a second allowance. Every actual
    // effect below reserves the authoritative (possibly smaller) root first.
    budget:{maxModelCalls:100,maxToolCalls:500,maxTurnsPerRole:4,maxCrossRounds:1,maxDurationMs:3_600_000,maxOutputCharacters:2_000_000},
    isCurrent:async()=>{await validate();return true;},
    beforeEvidenceRead:async request=>{
      if(replayingCached&&pagesToReplay>0)pagesToReplay--;
      else {
        // A paused wire can still have unadmitted pages. Charge them atomically
        // with the replay checkpoint, leaving room for the assessment and checks.
        const minimum={modelCalls:1,toolCalls:Math.max(1,remainingPages)+2*files+(finalRole?files:0)};
        await tool(`${frozenReadDetail}${request.evidenceId}:${request.startLine}-${request.endLine}; admitted invalid requests are charged too.`,minimum,s=>{
          const turn=s.committeeState!.completed.at(-1)!;
          turn.admittedPages=pageCount(turn.output)-remainingPages+1;
        });
      }
      remainingPages=Math.max(0,remainingPages-1);
    },
    reasoner:async(request,signal)=>guarded(async()=>{
      const wire=committeeModelRequest(request,prepared.snapshot,{allowEvidencePaging:true}),key=digest([request.role,request.stage,request.round,request.turn,wire]);
      finalRole=request.stage==="final";
      const modelDetail=`Committee ${request.role}/${request.stage}/${request.turn};`;
      if(cursor<cached.length){
        const previous=cached[cursor++]!;if(previous.key!==key)fail("committee_resume_checkpoint_mismatch");
        replayingCached=true;remainingPages=pageCount(previous.output);
        // A following cached decision proves this wire's entire page batch ran.
        pagesToReplay=previous.admittedPages??(cursor<cached.length?remainingPages:Math.min(remainingPages,legacyAdmittedPages(state.task,modelDetail)));
        return previous.output;
      }
      replayingCached=false;
      const mandatoryPages=request.turn===1?pages:0,minimum=committeeDecisionCost(files,mandatoryPages,finalRole);
      let actualPrompt=wire.prompt;
      await host.checkpoint(async s=>{
        const plan=await host.planRequired(s,minimum,mandatoryPages?undefined:{modelCalls:2,toolCalls:minimum.toolCalls+2*files+1});
        const budgetHint={mode:mandatoryPages?"required_pages_then_assessment":plan.explore?"explore":"closing",minimum,estimatedDecisionMs:plan.estimate,remainingModelCalls:plan.available.modelCalls,remainingToolCalls:plan.available.toolCalls,remainingActiveMs:plan.available.activeMs};
        // The replay key is the original canonical role wire. The actual
        // dispatched prompt (including this runtime budget hint) is audited.
        actualPrompt+=`\nHOST_EXECUTION_BUDGET=${JSON.stringify(budgetHint)}\n${!mandatoryPages&&!plan.explore?"Closing mode: finish the current role's assessment using only available evidence. Preserve unknowns; do not request another page or skip required roles.":"The Host reserves the current role's minimum required calls and enforces all evidence and time limits."}`;
      });
      await sources();
      const admitted=await host.admitModel(async s=>{
        await host.validate(task);if(Buffer.byteLength(JSON.stringify(s))>8*1024*1024)fail("task_storage_budget");
      },s=>{
        s.recent.push({kind:"studio_committee_request",key,role:request.role,stage:request.stage,round:request.round,turn:request.turn,...wire,prompt:actualPrompt});
        event(s.task,"model",`${modelDetail} actual send ${s.task.usage.modelCalls}, original root/runtime.`);
      });
      const started=performance.now();let response:CareerTaskModelOutput,rejected:RejectedTaskModelOutput|undefined;
      try{response=await admitted.send(actualPrompt,{signal,schema:wire.jsonSchema});}
      catch(error){if(!(error instanceof RejectedTaskModelOutput))throw error;response=error.output;rejected=error;}
      const output=modelOutputText(response),finishReason=modelFinishReason(response),observedWallMs=Math.max(1,Math.ceil(performance.now()-started)),providerFields=providerJournalFields(response,admitted.state.task.usage.modelCalls);remainingPages=pageCount(output);
      const incomplete=modelOutputIncomplete(response)||Boolean(finishReason&&!["stop","end_turn","eos","complete","completed"].includes(finishReason));
      // Archiving is not execution/adoption. A stopped or revoked turn may
      // still return bytes; preserve them in its owner's private journal,
      // tagged with the original generation, without reviving that turn.
      await host.archiveReturned({key,output,finishReason,observedWallMs,providerFields,rejected:!!rejected,signal,incomplete});
      if(rejected)throw rejected;
      if(signal.aborted)fail("stale_task_turn");
      if(output.length>126000)fail("decision_output_budget",413);
      await validate();if(incomplete)fail("model_output_incomplete",422);
      if(containsGitEvidenceSecret(output))fail("studio_sensitive_model_output",422);
      await sources();
      // Replay only complete, version-checked wire responses on explicit
      // resume. Pending/partial/failed sends are retried and charged anew.
      await host.checkpoint(s=>{if(signal.aborted)fail("stale_task_turn");s.committeeState!.completed.push({key,output,admittedPages:0});});
      return output;
    }),
  });
  if(report.status!=="completed")await host.checkpoint(s=>{s.task.result=CommitteeReportSchema.parse(report);});
  if(fatal)throw fatal;
  if(report.status!=="completed")fail(report.stopReason??"committee_review_incomplete",422);
  if(files)await host.checkpoint(s=>host.planRequired(s,{modelCalls:0,toolCalls:files}).then(()=>{}));
  await sources();await validate();
  await host.checkpoint(s=>{const current=s.task;current.result=CommitteeReportSchema.parse(report);delete current.partialOutput;hold(s,"completed");event(s.task,"receipt","Complete multirole committee report retained for human review; no publication, FactBase or resume write.");});
}
