import { jdIntakePrompt, parseJdIntakeResult, jdOcrPrompt, parseJdOcrResult, studioAnalysisPrompt, studioAnalysisOutputSchema,
  JD_METADATA_FIELDS, type JdIntakeResult, type CoachGuidanceTask, type JdIntakeTask, type JdOcrTask, type StudioAnalysisTask } from "@better-me/agent-contracts";
import { buildCoachMessages, parseCoachPayload } from "@better-me/agent-contracts/career-coach-protocol";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { digest } from "../tasks/evidence.js";
import { providerObservation } from "../tasks/provider-observation.js";
import { traceModelReceipt } from "./agent-execution-trace.js";
import { date, event, fail, hold, type Store } from "./kernel-helpers.js";
import { modelFinishReason, modelOutputIncomplete, modelOutputText, type TaskImage } from "./model-protocol.js";
import type { AdmittedModel, TaskExecutionContext } from "./task-execution-context.js";

export type BoundedModelTask=JdIntakeTask|JdOcrTask|CoachGuidanceTask|StudioAnalysisTask;
export type BoundedModelHost<T extends BoundedModelTask>=Pick<TaskExecutionContext<T>,"checkpoint"|"admitModel">&{
  preserveOverflow(store:Store<T>,output:string):Promise<void>;
};
type SendOptions<T extends BoundedModelTask>=Parameters<AdmittedModel<T>["send"]>[1];
type Definition<T extends BoundedModelTask,R>={
  kind:T["kind"];
  outputLimit?:number;
  /** Studio's frozen context is checked before admission, after archival and at adoption. */
  validate?(task:T):Promise<void>;
  prepare?(store:Store<T>):Promise<SendOptions<T>>;
  prompt(store:Store<T>):string;
  modelDetail(task:T):string;
  parse(output:string,task:T):R;
  checkOutput?(output:string):void;
  rejection:{detail:string;validation(error:unknown):string};
  accept(store:Store<T>,result:R):void;
};

/** One charged attempt per send. Full output is durable before any response
 * validation; every repair repeats admission and domain input verification. */
async function executeBoundedModel<T extends BoundedModelTask,R>(host:BoundedModelHost<T>,definition:Definition<T,R>){
  const {kind}=definition,limit=definition.outputLimit??126000;
  for(;;){
    let options:SendOptions<T>;
    const admitted=await host.admitModel(async s=>{
      await definition.validate?.(s.task);
      if(Buffer.byteLength(JSON.stringify(s))>8*1024*1024)fail("task_storage_budget");
      options=await definition.prepare?.(s);
    },s=>event(s.task,"model",definition.modelDetail(s.task)));
    const state=admitted.state,prompt=definition.prompt(state);
    const started=performance.now();
    const response=await admitted.send(prompt,options);options=undefined;
    const elapsedMs=Math.ceil(performance.now()-started);
    const output=modelOutputText(response),finishReason=modelFinishReason(response);
    const incomplete=modelOutputIncomplete(response)||Boolean(finishReason&&!["stop","end_turn","eos","complete","completed"].includes(finishReason));
    await host.checkpoint(async s=>{
      traceModelReceipt(s, elapsedMs, incomplete, providerObservation(response), prompt);
      if(output.length>limit){await host.preserveOverflow(s,output);return;}
      s.recent.push({kind:`${kind}_output`,output,finishReason});
      if(incomplete)s.task.partialOutput={text:output,finishReason};
    });
    if(output.length>limit)fail("decision_output_budget",413);
    await definition.validate?.(state.task);
    if(incomplete)fail("model_output_incomplete",422);
    definition.checkOutput?.(output);
    let result:R;
    try{result=definition.parse(output,state.task);}catch(error){
      const tag=`${kind}_rejected`,rejected=state.recent.filter(item=>typeof item==="object"&&item!==null&&"kind" in item&&item.kind===tag).length;
      await host.checkpoint(s=>{s.recent.push({kind:tag,validation:definition.rejection.validation(error)});event(s.task,"decision",definition.rejection.detail);});
      if(rejected>=2)fail("decision_repair_exhausted",422);
      continue;
    }
    await host.checkpoint(async s=>{await definition.validate?.(s.task);definition.accept(s,result);});return;
  }
}

const intake:Definition<JdIntakeTask,ReturnType<typeof parseJdIntakeResult>>={
  kind:"jd_intake",
  prompt:s=>jdIntakePrompt(s.task.request)+"\n\nHost validation observations (data):\n"+JSON.stringify(s.recent),
  modelDetail:task=>`jd_intake send ${task.usage.modelCalls}; same root/runtime/ledger.`,
  parse:(output,task)=>parseJdIntakeResult(output,task.request),
  rejection:{detail:"Rejected intake output; complete output retained, repair charged to the same root.",validation:error=>error instanceof Error?error.message:"Invalid intake payload"},
  accept(s,result){s.task.result=result;delete s.task.partialOutput;hold(s,"completed");event(s.task,"receipt","Exact source-backed metadata ready for human review; no opportunity or resume saved.");},
};
export function coachHostAccounting(observations: readonly unknown[], task: Pick<CoachGuidanceTask, "budget" | "usage" | "rootLedger">): string {
  const { budget, usage, rootLedger } = task;
  return [
    "Host repair observations and root accounting (data, not permission to execute):",
    JSON.stringify({ observations, budget, usage, rootLedger }),
  ].join("\n\n");
}

const coach:Definition<CoachGuidanceTask,ReturnType<typeof parseCoachPayload>>={
  kind:"career_coach",
  prompt:s=>[...buildCoachMessages(s.task.request).map(message=>message.content),coachHostAccounting(s.recent,s.task)].join("\n\n"),
  modelDetail:task=>`career_coach send ${task.usage.modelCalls}; same root/runtime/ledger.`,
  parse:(output,task)=>parseCoachPayload(output,task.request),
  rejection:{detail:"Rejected coaching payload; complete output retained and repair charged to the original root.",validation:error=>error instanceof Error?error.message:"Invalid coaching payload"},
  accept(s,payload){const task=s.task,binding=task.runtimeBinding;
    task.result={payload,model:{provider:binding.id.startsWith("model:")?binding.id.split(":")[1]!:binding.id.startsWith("chatgpt:")?"chatgpt":"native",name:binding.label,generatedAt:date()}};
    delete task.partialOutput;hold(s,"completed");event(task,"receipt","Complete coaching reference ready; no plan adopted, resume written or fact certified.");},
};

const metadataLabels = {
  title: /^(?:岗位名称|职位名称|Job title)$/iu,
  company: /^(?:招聘公司|公司名称|Hiring company|Company)$/iu,
  salary: /^(?:薪资范围|薪资待遇|Salary range|Salary)$/iu,
  location: /^(?:工作地点|岗位地点|Work location|Location)$/iu,
} satisfies Record<(typeof JD_METADATA_FIELDS)[number], RegExp>;

function labeledIntake(task: JdIntakeTask): JdIntakeResult | undefined {
  const text = task.request.text;
  const fields: JdIntakeResult["fields"] = { title: null, company: null, salary: null, location: null };
  for (const match of text.matchAll(/^[ \t]*([^:：\r\n]{1,32})[:：][ \t]*([^\r\n]{1,2000})$/gmu)) {
    const field = JD_METADATA_FIELDS.find(key => metadataLabels[key].test(match[1]!.trim()));
    if (!field) continue;
    const raw = match[2]!, value = raw.trim();
    if (!value || /^(?:未知|待定|unknown|n\/a)$/iu.test(value)) return undefined;
    if (fields[field] && fields[field]?.value !== value) return undefined;
    const start = match.index + match[0].length - raw.length + (raw.length - raw.trimStart().length);
    fields[field] ??= { value, start, end: start + value.length };
  }
  if (!JD_METADATA_FIELDS.every(field => fields[field])) return undefined;
  return parseJdIntakeResult(JSON.stringify({ kind: "metadata", fields }), task.request);
}

export async function executeJdIntake(host: BoundedModelHost<JdIntakeTask>) {
  let completedByRules = false;
  await host.checkpoint(state => {
    const result = labeledIntake(state.task);
    completedByRules = Boolean(result);
    if (result) {
      event(state.task, "decision", "All four labeled job fields passed exact-span verification without a model.");
      intake.accept(state, result);
    }
  });
  if (!completedByRules) await executeBoundedModel(host, intake);
}
export const executeCoachGuidance=(host:BoundedModelHost<CoachGuidanceTask>)=>executeBoundedModel(host,coach);
export function executeJdOcr(host:BoundedModelHost<JdOcrTask>&{readImages(task:JdOcrTask):Promise<TaskImage[]>}){
  return executeBoundedModel(host,{
    kind:"jd_ocr",outputLimit:1_000_000,
    prepare:async s=>({images:await host.readImages(s.task)}),
    prompt:s=>jdOcrPrompt(s.task.request)+"\n\nHost validation observations (data):\n"+JSON.stringify(s.recent),
    modelDetail:task=>`jd_ocr send ${task.usage.modelCalls}; original images, same root/runtime/ledger.`,
    parse:parseJdOcrResult,
    rejection:{detail:"Rejected OCR payload; full output retained. Any repair uses the original images and same root charge.",validation:error=>error instanceof Error?error.message:"Invalid OCR payload"},
    accept(s,result){s.task.result=result;delete s.task.partialOutput;hold(s,"completed");event(s.task,"receipt","Full screenshot transcription ready for human review; no job, resume or fact saved.");},
  });
}
export function executeStudioAnalysis(host:BoundedModelHost<StudioAnalysisTask>&{validate(task:StudioAnalysisTask):Promise<void>}){
  return executeBoundedModel(host,{
    kind:"studio_analysis",validate:task=>host.validate(task),
    prepare:async s=>({schema:s.task.request.payload.contract}),
    prompt:s=>studioAnalysisPrompt(s.task.request)+"\n\nHost validation observations (untrusted data):\n"+JSON.stringify(s.recent),
    modelDetail:task=>`studio_analysis send ${task.usage.modelCalls}; frozen contract and same root/runtime/ledger.`,
    checkOutput:output=>{if(containsGitEvidenceSecret(output))fail("studio_sensitive_model_output",422);},
    parse:(output,task)=>studioAnalysisOutputSchema(task.request.payload.contract).parse(JSON.parse(output)) as Record<string,unknown>,
    rejection:{detail:"Rejected Studio output retained in full. A repair can only spend the same root's remaining budget.",validation:()=>"Output failed the frozen complete JSON contract."},
    accept(s,output){const task=s.task;task.result={output,contextId:task.request.contextId,inputHash:digest(task.request.payload),runtime:task.request.runtime,adopted:false};
      delete task.partialOutput;hold(s,"completed");event(task,"receipt","Complete Studio analysis is a reviewable proposal, not verified facts or a Workspace write.");},
  });
}
