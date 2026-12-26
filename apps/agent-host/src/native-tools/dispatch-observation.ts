import type {LocalExecutionProtocol,LocalRelayReceipt} from "./local-ollama-relay.js";
import type {ClaudeRelayPlan} from "./claude-public-relay.js";
import {NativeCliFailureReceiptSchema,type NativeCliFailureReceipt,NativeCliProtocolIssueReceiptSchema,type NativeCliProtocolIssueReceipt} from "@better-me/agent-contracts";
import type {CodexRelayPlan} from "./codex-public-relay.js";
import {modelReportField} from "../tasks/provider-observation.js";

/** A local CLI launch argument is not a provider's model report. No raw
 * credentials, endpoint, profile/slot/session id, process environment or
 * authored response is included in this transient identity. */
export type NativeDispatchIdentity=Readonly<{
  version:1;executorId:"opencode";adapter:"opencode-openai-responses-v1"|"opencode-openai-compatible-v1";
  requestedModel:string|null;requestedEffort:null;reportedModel:null;modelEvidence:"cli_argument";
}>|Readonly<{version:1;executorId:"codex"|"claude-code";adapter:"codex-public-responses-relay-v1"|"claude-openai-responses-relay-v1"|"claude-google-native-relay-v1";requestedModel:string|null;requestedEffort:"none"|"minimal"|"low"|"medium"|"high"|"xhigh"|"max"|"persistent"|null;reportedModel:string|null;modelEvidence:"cli_argument"|"protocol_reported";transport:"sse"}>|Readonly<{version:1;executorId:LocalExecutionProtocol;adapter:LocalRelayReceipt["adapter"];requestedModel:string|null;requestedEffort:null;reportedModel:string|null;modelEvidence:"protocol_reported";transport:"sse";verifiedLocal:true}>;
const launchIdentities=new WeakMap<object,NativeDispatchIdentity>();
const completedIdentities=new WeakMap<object,NativeDispatchIdentity>();
export function recordOpenCodeLaunchIdentity(launch:object,actualArgs:readonly string[],responsesAdapter:boolean){
  const index=actualArgs.indexOf("--model");
  const modelArg=index>=0?actualArgs[index+1]:undefined;
  const requestedModel=modelArg?.startsWith("betterme/")?modelReportField(modelArg.slice("betterme/".length)).reportedModel:null;
  launchIdentities.set(launch,Object.freeze({version:1,executorId:"opencode",adapter:responsesAdapter?"opencode-openai-responses-v1":"opencode-openai-compatible-v1",
    requestedModel,requestedEffort:null,reportedModel:null,modelEvidence:"cli_argument"}));
}
export function recordCompletedNativeDispatch(receipt:object,actualLaunch:object){
  const relay=(actualLaunch as {codexRelay?:CodexRelayPlan}).codexRelay;
  if(relay){
    const requestedModel=modelReportField(relay.model).reportedModel;
    const reportedModel=relay.reportedModel===relay.model?requestedModel:null;
    const effort=relay.effort;
    const requestedEffort=effort&&["none","minimal","low","medium","high","xhigh","max","persistent"].includes(effort)?effort as Extract<NativeDispatchIdentity,{executorId:"codex"|"claude-code"}>["requestedEffort"]:null;
    completedIdentities.set(receipt,Object.freeze({version:1,executorId:"codex",adapter:"codex-public-responses-relay-v1",requestedModel,requestedEffort,reportedModel,modelEvidence:reportedModel?"protocol_reported":"cli_argument",transport:"sse"}));
    return;
  }
  const claude=(actualLaunch as {claudeRelay?:ClaudeRelayPlan}).claudeRelay;
  if(claude){
    const requestedModel=modelReportField(claude.model).reportedModel;
    const reportedModel=claude.reportedModel===claude.model?requestedModel:null;
    const effort=claude.effort;
    const requestedEffort=effort&&["none","minimal","low","medium","high","xhigh","max","persistent"].includes(effort)?effort as Extract<NativeDispatchIdentity,{executorId:"codex"|"claude-code"}>["requestedEffort"]:null;
    completedIdentities.set(receipt,Object.freeze({version:1,executorId:"claude-code",adapter:claude.provider==="openai-responses"?"claude-openai-responses-relay-v1":"claude-google-native-relay-v1",requestedModel,requestedEffort,reportedModel,modelEvidence:reportedModel?"protocol_reported":"cli_argument",transport:"sse"}));
    return;
  }
  const identity=launchIdentities.get(actualLaunch);
  if(identity)completedIdentities.set(receipt,identity);
}
export function recordNativeLocalDispatch(receipt:object,executorId:LocalExecutionProtocol,actual:LocalRelayReceipt){
  const model=modelReportField(actual.model).reportedModel;
  if(!actual.providerModelVerified||!model)return;
  completedIdentities.set(receipt,Object.freeze({version:1,executorId,adapter:actual.adapter,requestedModel:model,requestedEffort:null,reportedModel:model,modelEvidence:"protocol_reported",transport:"sse",verifiedLocal:true}));
}
export function nativeDispatchIdentity(receipt:unknown):NativeDispatchIdentity|undefined{
  return receipt&&typeof receipt==="object"?completedIdentities.get(receipt):undefined;
}

/** The OS runner sees local close/exit only. Provider completion/cancellation
 * is never inferred from SIGTERM/SIGKILL or absent stdout. */
export type NativeProcessStopReceipt=Readonly<{
  version:1;reason:"timeout"|"cancelled";localProcessClose:"observed"|"unknown";
  localExitSignal:"sigterm"|"sigkill"|"other"|"none"|"unknown";
  stdoutObserved:boolean|null;remoteTermination:"unknown";retryable:false;
  timeoutKind?:"hard_deadline"|"no_observed_progress";
  proxyConnect?:NativeCliFailureReceipt["proxyConnect"];
}>;
export type NativeObservedProgress=NativeCliFailureReceipt["progress"];
export type NativeFailureReceipt=Readonly<NativeCliFailureReceipt>;
const processStops=new WeakMap<object,NativeProcessStopReceipt>();
const failureReceipts=new WeakMap<object,NativeFailureReceipt>();
export function recordNativeProcessStop(error:object,receipt:NativeProcessStopReceipt){processStops.set(error,Object.freeze(receipt));}
export function nativeProcessStopReceipt(error:unknown):NativeProcessStopReceipt|undefined{
  return error&&typeof error==="object"?processStops.get(error):undefined;
}
export function recordNativeFailure(error:object,executorId:NativeCliFailureReceipt["executorId"],reason:NativeProcessStopReceipt["reason"],progress:NativeObservedProgress){
  const local=processStops.get(error);
  // An embedding or failure before OS close observation cannot claim close.
  const receipt:NativeFailureReceipt={version:1,reason,executorId,progress,
    localProcessClose:local?.localProcessClose??"unknown",localExitSignal:local?.localExitSignal??"unknown",
    stdoutObserved:local?.stdoutObserved??(progress==="none"?null:true),remoteTermination:"unknown",retryable:false,
    ...(local?.timeoutKind?{timeoutKind:local.timeoutKind}:{}),...(local?.proxyConnect?{proxyConnect:local.proxyConnect}:{})};
  failureReceipts.set(error,Object.freeze(receipt));
}
export function nativeFailureReceipt(error:unknown):NativeFailureReceipt|undefined{
  return error&&typeof error==="object"?failureReceipts.get(error):undefined;
}

/** Copy only the finite validated public envelope across trusted error wrappers. */
export function preserveNativeFailureReceipt(source:unknown,target:object){
  const parsed=NativeCliFailureReceiptSchema.safeParse(nativeFailureReceipt(source));
  if(parsed.success)failureReceipts.set(target,Object.freeze(parsed.data));
}
export function nativeFailureCode(error:unknown,fallback:string):string{
  const receipt=nativeFailureReceipt(error);
  if(receipt?.reason!=="timeout")return fallback;
  if(receipt.proxyConnect==="blocked_non_public")return "native_cli_proxy_blocked";
  if(receipt.timeoutKind==="no_observed_progress")return "native_cli_no_progress_timeout";
  if(receipt.timeoutKind==="hard_deadline")return "native_cli_hard_timeout";
  return "native_cli_timeout_unconfirmed";
}

export type NativeProtocolIssueReceipt=Readonly<NativeCliProtocolIssueReceipt>;
const protocolIssues=new WeakMap<object,NativeProtocolIssueReceipt>();
export function recordNativeProtocolIssue(error:object,receipt:NativeProtocolIssueReceipt){
 const parsed=NativeCliProtocolIssueReceiptSchema.safeParse(receipt);
 if(parsed.success)protocolIssues.set(error,Object.freeze(parsed.data));
}
export function nativeProtocolIssueReceipt(error:unknown):NativeProtocolIssueReceipt|undefined{
 return error&&typeof error==="object"?protocolIssues.get(error):undefined;
}
export function preserveNativeProtocolIssueReceipt(source:unknown,target:object){
 const issue=nativeProtocolIssueReceipt(source);if(issue)recordNativeProtocolIssue(target,issue);
}
