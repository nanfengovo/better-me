import { localInterviewTurn } from "./local-interview.js";
import { localJdTurn } from "./local-jd-match.js";
import { randomUUID } from "node:crypto";
import type { CareerTaskEvidence, JdMatchTask, MockInterviewTask } from "@better-me/agent-contracts";
import { CareerTaskError } from "../tasks/evidence.js";
import { providerJournalFields } from "../tasks/provider-observation.js";
import { traceModelReturn } from "./agent-execution-trace.js";
import type { DecisionBudgetHint } from "./budget-controller.js";
import { jdMatchContext, jdMatchDecision, jdMatchPrompt, readJdMatchEvidence } from "./jd-match.js";
import { interviewContext, interviewDecision, interviewPrompt, interviewReceiptText, readInterviewEvidence } from "./mock-interview.js";
import { date, event, fail, hold, type Store } from "./kernel-helpers.js";
import { modelFinishReason, modelOutputIncomplete, modelOutputText } from "./model-protocol.js";
import type { TaskExecutionContext } from "./task-execution-context.js";

type PagedTask=JdMatchTask|MockInterviewTask;
type Decision=ReturnType<typeof jdMatchDecision>|ReturnType<typeof interviewDecision>;
type PageRequest=Extract<Decision,{kind:"read_evidence"}>;
type Delivery=Exclude<Decision,{kind:"read_evidence"}>;
export type PageAdmission="read"|"retry"|"stop";

export type PagedDecisionHost<T extends PagedTask>=Pick<TaskExecutionContext<T>,"checkpoint"|"admitModel">&{
  localWindow?:()=>Promise<number|undefined>;
  planDecision(store:Store<T>):Promise<DecisionBudgetHint>;
  admitPage(request:PageRequest,detail:string):Promise<PageAdmission>;
  preserveOverflow(store:Store<T>,output:string,providerFields:ReturnType<typeof providerJournalFields>):Promise<void>;
};

type Definition<T extends PagedTask,D extends Delivery>={
  kind:T["kind"];
  context(task:T,recent:unknown[]):{evidence:CareerTaskEvidence[]};
  prompt(task:T,recent:unknown[],exposedIds:string[],budget:DecisionBudgetHint):string;
  parse(task:T,output:string,exposedIds:string[]):PageRequest|D;
  read(task:T,handle:string,offset:number,length:number):CareerTaskEvidence;
  scope(task:T):Record<string,unknown>;
  invalidCode:string;
  rejectionDetail(code:string):string;
  modelDetail(task:T):string;
  readDetail:string;
  pageDetail(item:CareerTaskEvidence):string;
  accept(store:Store<T>,result:D):void;
};

function pagedRecoveryHint(code: string): string {
  switch (code) {
    case "invalid_json":
    case "invalid_jd_match_output":
    case "invalid_interview_output":
      return "Return one complete JSON object that matches an allowed decision schema. Check required fields, quoting, and commas.";
    case "jd_original_requirement_changed":
      return "Copy each jdItem verbatim from requiredItems and use each item exactly once.";
    case "jd_requirement_coverage_incomplete":
      return "Include one proposal for every requiredItem. Use a gap proposal for each item with insufficient evidence.";
    case "jd_gap_must_not_claim_evidence":
      return "For a gap, omit profileEntryId, set evidenceIds to [], and ask for the missing fact.";
    case "jd_evidence_not_mounted":
    case "jd_evidence_not_granted":
      return "Cite matching IDs from citableEvidenceIds, or use read_evidence on a granted manifest handle before citing its returned ID. Use a gap when evidence is unavailable.";
    case "jd_profile_reference_not_grounded":
      return "Use profileEntryId only for an allowed claim backed by its own mounted citation. Otherwise omit profileEntryId.";
    case "jd_unsupported_personal_claim":
    case "jd_unsupported_report_claim":
      return "When a citation does not support the required mechanism or qualification, use gap. Remove unsupported numbers, ownership, and production scope. Keep all cited test environment qualifiers verbatim; never add a technology from the job description.";
    case "jd_full_report_required":
      return "Include the complete report object alongside all proposals in the same match decision.";
    case "interview_answer_quote_changed":
      return "Use the recorded answerId and copy a nonempty, exact substring of that answer. Include each answerId once.";
    case "interview_answer_coverage_incomplete":
      return "Include one receipt.answers entry for every recorded user answer, even if the answer is incomplete.";
    case "interview_answer_evidence_required":
      return "Cite a mounted evidence ID from the same answer. If needed, page its granted answer handle before citing it.";
    case "interview_evidence_not_mounted":
      return "Use IDs from citableEvidenceIds. Page a granted source if more evidence is needed, or ask a gap question without citations.";
    case "interview_question_repeated":
      return "Ask one NEW question about a missing detail of the latest answer. Do not repeat a prior question.";
    case "interview_unsupported_question":
      return "Do not assume ownership, production use or outcomes. Ask a neutral question about what the candidate personally did. Cite only a supporting source.";
    case "interview_unsupported_rewrite":
      return "Rewrite only what the answer and citations support. Remove new metrics, ownership, or production scope and retain the answer's uncertainty.";
    case "interview_receipt_required":
      return "The human has ended the interview. Return a receipt covering every recorded answer.";
    case "interview_finish_not_authorized":
      return "Return one focused question. Wait for the human to end the interview before issuing a receipt.";
    default:
      return "Correct the rejected decision using the current phase, mounted evidence, and the required output schema.";
  }
}

/** One shared autonomous decision loop. The domain defines what a valid
 * result or immutable page means; the Host owns all budgets and writes. */
async function executePagedDecision<T extends PagedTask,D extends Delivery>(host:PagedDecisionHost<T>,definition:Definition<T,D>){
  const kind=definition.kind;
  for(;;){
    let executionBudget!:DecisionBudgetHint;
    const window = await host.localWindow?.();
    let compact:ReturnType<typeof localJdTurn|typeof localInterviewTurn>|undefined;
    const admission=await host.admitModel(async s=>{
      if(Buffer.byteLength(JSON.stringify(s))>8*1024*1024)fail("task_storage_budget");
      executionBudget=await host.planDecision(s);
      compact=!window ? undefined : s.task.kind==="jd_match" ? localJdTurn(s.task,s.recent,executionBudget,window)
        : localInterviewTurn(s.task,s.recent,executionBudget,window);
      const context=compact??definition.context(s.task,s.recent);
      for(const item of context.evidence)if(!s.task.evidence.some(previous=>previous.id===item.id))s.task.evidence.push(item);
      if(s.task.evidence.length>2000)fail("task_evidence_budget");
      s.exposedEvidenceIds=[...new Set([...(s.exposedEvidenceIds??[]),...context.evidence.map(item=>item.id)])];
    },s=>event(s.task,"model",definition.modelDetail(s.task)));
    const state=admission.state;
    const prompt=compact?.prompt??definition.prompt(state.task,state.recent,state.exposedEvidenceIds??[],executionBudget);
    const started=performance.now();
    const response=await admission.send(prompt,compact?{schema:compact.schema}:undefined);
    const output=modelOutputText(response),finishReason=modelFinishReason(response),observedWallMs=Math.max(1,Math.ceil(performance.now()-started)),providerFields=providerJournalFields(response,state.task.usage.modelCalls);
    await host.checkpoint(async s=>{
      traceModelReturn(s, observedWallMs, response, prompt);
      if(output.length>126000){await host.preserveOverflow(s,output,providerFields);return;}
      s.recent.push({kind:`${kind}_output`,...definition.scope(s.task),output,finishReason,observedWallMs,...providerFields});
      if(modelOutputIncomplete(response))s.task.partialOutput={text:output,finishReason};
    });
    if(output.length>126000)fail("decision_output_budget",413);
    if(modelOutputIncomplete(response))fail("model_output_incomplete",422);
    let decision:PageRequest|D;
    try{decision=definition.parse(state.task,compact?compact.decode(output):output,state.exposedEvidenceIds??[]);}
    catch(error){
      const code=error instanceof SyntaxError?"invalid_json":error instanceof CareerTaskError?error.code:definition.invalidCode;
      const tag=`${kind}_rejected`,scope=definition.scope(state.task);
      const rejected=state.recent.filter(item=>item!==null&&typeof item==="object"&&"kind" in item&&item.kind===tag&&Object.entries(scope).every(([key,value])=>(item as Record<string,unknown>)[key]===value)).length;
      await host.checkpoint(s=>{s.recent.push({kind:tag,...scope,code,recoveryHint:pagedRecoveryHint(code)});event(s.task,"decision",definition.rejectionDetail(code));});
      if(rejected>=2)fail("decision_repair_exhausted",422);
      continue;
    }
    if(decision.kind==="read_evidence"){
      const request=decision;
      const disposition=await host.admitPage(request,definition.readDetail);
      if(disposition==="stop")return;if(disposition==="retry")continue;
      // The admitted request is charged even when its exact frozen handle is
      // invalid. A read cannot expand scope or touch a filesystem path.
      await host.checkpoint(s=>{
        const item=definition.read(s.task,request.handle,request.offset,request.length);
        if(!s.task.evidence.some(previous=>previous.id===item.id))s.task.evidence.push(item);
        if(s.task.evidence.length>2000)fail("task_evidence_budget");
        s.recent.push({kind:`${kind}_read`,evidenceId:item.id,requested:request,actual:{startOffset:item.startOffset,endOffset:item.endOffset,sourceLength:item.sourceLength}});
        event(s.task,"tool_result",definition.pageDetail(item));
        if (/^ev_[a-f0-9]{28}$/.test(item.id)) s.task.events.at(-1)!.trace = { generation: s.runGeneration, sourceIds: [item.id] };
      });continue;
    }
    const result=decision;
    await host.checkpoint(s=>definition.accept(s,result));return;
  }
}

const jdMatch:Definition<JdMatchTask,Exclude<ReturnType<typeof jdMatchDecision>,PageRequest>>={
  kind:"jd_match",context:jdMatchContext,prompt:jdMatchPrompt,parse:jdMatchDecision,read:readJdMatchEvidence,scope:()=>({}),
  invalidCode:"invalid_jd_match_output",rejectionDetail:code=>`Rejected JD output: ${code}; complete output retained.`,
  modelDetail:task=>`jd_match send ${task.usage.modelCalls}/${task.budget.maxModelCalls}; same root/runtime/ledger.`,
  readDetail:"Read an exact frozen JD-match evidence page.",pageDetail:item=>`Exact page retained: ${item.id}`,
  accept(s,result){s.task.result={proposals:result.proposals,...(result.report?{report:result.report}:{})};delete s.task.partialOutput;hold(s,"awaiting_review");
    event(s.task,"decision","All original JD items matched for human review; self-report is not independent verification. No automatic adoption or business write.");},
};
const mockInterview:Definition<MockInterviewTask,Exclude<ReturnType<typeof interviewDecision>,PageRequest>>={
  kind:"mock_interview",context:interviewContext,prompt:interviewPrompt,parse:interviewDecision,read:readInterviewEvidence,scope:task=>({turn:task.turn,phase:task.interview.phase}),
  invalidCode:"invalid_interview_output",rejectionDetail:code=>`Rejected interview output: ${code}; full output retained.`,
  modelDetail:task=>`mock_interview ${task.interview.phase} send ${task.usage.modelCalls}; same parent root/runtime/ledger.`,
  readDetail:"Read one exact frozen parent/answer evidence page for this interview.",pageDetail:item=>`Exact interview evidence page retained: ${item.id}`,
  accept(s,result){const task=s.task,reply={id:`msg_${randomUUID()}`,role:"assistant" as const,content:result.kind==="question"?result.content:interviewReceiptText(result.receipt,task.interview),createdAt:date()};
    task.conversation.messages.push(reply);task.reply=reply;delete task.partialOutput;
    if(result.kind==="question"){hold(s,"awaiting_answer");event(task,"question","One interview question is ready; next answer or finish requires a new explicit human action.");}
    else{task.interview.receipt=result.receipt;hold(s,"completed");event(task,"receipt","Human-ended interview receipt covers all recorded answers; no ability certification, automatic resume edit or FactBase write.");}},
};

export const executeJdMatch=(host:PagedDecisionHost<JdMatchTask>)=>executePagedDecision(host,jdMatch);
export const executeMockInterview=(host:PagedDecisionHost<MockInterviewTask>)=>executePagedDecision(host,mockInterview);
