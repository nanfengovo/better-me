import { publicExecutionSummary } from "./public-execution-summary.js";
import type {
  AgentExecutionSummary,
  LocalInferenceTiming,
  AgentMessageReasoningEffort,
} from "@better-me/agent-contracts";
import type { CareerTaskModelOutput } from "../kernel/model-protocol.js";
import type { ProviderTokenUsage } from "./usage-meter.js";

/** Monotonic offsets from the local runner admission, not provider socket or browser paint timings. */
export type NativeDispatchTimeline = Readonly<{
  version:1;
  basis:"local_runner_admission";
  deliveryPolicy:"terminal_only"|"accepted_fragments"|"not_requested";
  firstAcceptedFrameMs:number|null;
  firstProviderStreamFrameMs:number|null;
  firstPreterminalTextFrameMs:number|null;
  terminalFrameMs:number|null;
  runnerReturnedMs:number|null;
  firstHostReplyReleaseMs:number|null;
}>;

/** Host-generated receipt for a completed isolated dispatch, not a reusable
 * provider session or permission. The provider's identifier never leaves the decoder. */
export type NativeDispatchReceipt = Readonly<{
  dispatchId: string;
  mode: "one-shot-isolated"|"one-shot-local-direct";
  providerSessionObserved: boolean;
  adapter?:"codex-public-responses-relay-v1"|"claude-openai-responses-relay-v1"|"claude-google-native-relay-v1"|"claude-google-compatible-relay-v1"|"codex-ollama-responses-relay-v1"|"claude-ollama-messages-relay-v1"|"opencode-ollama-chat-relay-v1"|"gemini-ollama-content-relay-v1"|"osagent-ollama-chat-direct-v1";
  providerModelVerified?:true;
  timeline?:NativeDispatchTimeline;
}>;
export type ProviderObservation = Readonly<{
  wallMs: number;
  localTiming?: LocalInferenceTiming;
  durationMs?: number;
  thoughtTokens?: number;
  effort?: AgentMessageReasoningEffort;
  executionSummary?: AgentExecutionSummary;
  nativeDispatch?: NativeDispatchReceipt;
} & Partial<ProviderTokenUsage>>;
const observations = new WeakMap<object, ProviderObservation>();

/** Only direct chat identity observed at the actual wire adapter. This is
 * a provider's protocol claim, not an attestation of hidden model weights.
 * Raw bounded labels live only in a WeakMap until owner-local cohort HMAC;
 * they never serialize into recent/task journals, model inputs or logs. */
export type DirectProviderDispatchIdentity=Readonly<{
  version:1;executorId:"os-agent";
  adapter:"deepseek-chat-completions-v1"|"openai-compatible-chat-completions-v1";
  transport:"sse"|"json";
  requestedModel:string|null;
  requestedEffort:"none"|"minimal"|"low"|"medium"|"high"|"xhigh"|"max"|"persistent"|null;
  reportedModel:string|null;
  modelEvidence:"protocol_reported"|"not_reported"|"conflicting"|"invalid";
}>;
export type DirectProviderModelReport=Pick<DirectProviderDispatchIdentity,"reportedModel"|"modelEvidence">;
const identities=new WeakMap<object,DirectProviderDispatchIdentity>();
const modelReports=new WeakMap<object,DirectProviderModelReport>();
function safeModelLabel(value:unknown):string|null{
  if(typeof value!=="string"||value.length>120||!value.length||/^(?:sk[-_]|bearer[-_]|AIza|gh[pousr]_|(?:https?|file|ftp|data|mailto|ssh):)/i.test(value))return null;
  // Accept ordinary opaque model slugs (including namespace and tag), never
  // URLs, absolute/relative paths, query strings, whitespace or arbitrary JSON.
  if(!/^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*){0,2}(?::[A-Za-z0-9][A-Za-z0-9_.-]*)?$/.test(value))return null;
  return value;
}
export function modelReportField(value:unknown):DirectProviderModelReport{
  if(value===undefined)return {reportedModel:null,modelEvidence:"not_reported"};
  const safe=safeModelLabel(value);
  return safe?{reportedModel:safe,modelEvidence:"protocol_reported"}:{reportedModel:null,modelEvidence:"invalid"};
}
export function combineModelReports(a:DirectProviderModelReport,b:DirectProviderModelReport):DirectProviderModelReport{
  if(a.modelEvidence==="invalid"||b.modelEvidence==="invalid")return {reportedModel:null,modelEvidence:"invalid"};
  if(a.modelEvidence==="conflicting"||b.modelEvidence==="conflicting")return {reportedModel:null,modelEvidence:"conflicting"};
  if(b.modelEvidence==="not_reported")return a;
  if(a.modelEvidence==="not_reported")return b;
  return a.reportedModel===b.reportedModel?a:{reportedModel:null,modelEvidence:"conflicting"};
}
export function recordDirectProviderModelReport(result:object,report:DirectProviderModelReport){modelReports.set(result,Object.freeze(report));}
export function directProviderModelReport(result:object):DirectProviderModelReport{return modelReports.get(result)??{reportedModel:null,modelEvidence:"not_reported"};}
export function recordDirectProviderDispatch(result:object,input:{
 adapter:DirectProviderDispatchIdentity["adapter"];transport:DirectProviderDispatchIdentity["transport"];requestedModel:unknown;requestedEffort:unknown;report:DirectProviderModelReport;
}){
 const efforts=["none","minimal","low","medium","high","xhigh","max","persistent"] as const;
 const effort=efforts.find(value=>value===input.requestedEffort)??null;
 identities.set(result,Object.freeze({version:1,executorId:"os-agent",adapter:input.adapter,transport:input.transport,
   requestedModel:safeModelLabel(input.requestedModel),requestedEffort:effort,...input.report}));
}
/** Only direct in-process receipt objects have this sidecar. A durable replay
 * or a fabricated model object cannot regain the identity by copying fields. */
export function providerDispatchIdentity(value:unknown):DirectProviderDispatchIdentity|undefined{
 return value!==null&&typeof value==="object"?identities.get(value):undefined;
}

/** The configured adapter records its own response object, before parsing model text. */
export function recordProviderObservation(output: object, observation: ProviderObservation, identitySource?:object) {
  const safe=observation.executionSummary ? {...observation,executionSummary:publicExecutionSummary(observation.executionSummary)} : {...observation};
  const identity=identitySource?providerDispatchIdentity(identitySource):providerDispatchIdentity(output)??providerDispatchIdentity(observations.get(output));
  observations.set(output,safe);
  if(identity)identities.set(safe,identity);
}

export function providerObservation(output: CareerTaskModelOutput) {
  return typeof output === "object" ? observations.get(output) : undefined;
}

export function providerJournalFields(output: CareerTaskModelOutput, providerCallOrdinal: number) {
  const observation = providerObservation(output);
  return observation ? { providerObservation: observation, providerCallOrdinal } : {};
}

/** Keep exact decision/output observations, but never feed Host-only timing,
 * metering or dispatch identifiers back as model evidence. */
export function observationsForModel(rows:unknown[]){
  return rows.map(row=>{
    if(!row||typeof row!=="object"||Array.isArray(row)||!("providerObservation" in row||"providerCallOrdinal" in row||"observedWallMs" in row))return row;
    const {providerObservation:_observation,providerCallOrdinal:_ordinal,observedWallMs:_wallMs,...data}=row as Record<string,unknown>;
    return data;
  });
}
