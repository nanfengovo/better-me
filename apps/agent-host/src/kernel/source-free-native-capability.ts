import { parseNativeRuntimeSlot, type CareerRuntimeBinding } from "@better-me/agent-contracts";

/** Trusted resolver capability, not an egress grant or a user-selected inference
 * location. Only the four known isolated no-tool CLI adapters qualify. */
export type SourceFreeNativeReplyCapability={
  kind:"opencode-json-oneshot-v1"|"codex-json-oneshot-v1"|"gemini-cli-json-oneshot-v1"|"claude-code-json-oneshot-v1"|"osagent-local-json-oneshot-v1";
  bindingId:string;
};

function capabilityKind(providerId:string|undefined):SourceFreeNativeReplyCapability["kind"]|undefined {
  switch(providerId){
    case "os-agent":return "osagent-local-json-oneshot-v1";
    case "opencode":return "opencode-json-oneshot-v1";
    case "codex":return "codex-json-oneshot-v1";
    case "gemini-cli":return "gemini-cli-json-oneshot-v1";
    case "claude-code":return "claude-code-json-oneshot-v1";
  }
}

function boundProvider(binding:CareerRuntimeBinding):string|undefined {
  if(binding.location!=="unknown")return;
  const local=/^native-local:(codex|opencode|claude-code|gemini-cli|os-agent):/u.exec(binding.id)?.[1];
  if(local)return local;
  const slot=/^native:([^:]+)(?::|$)/u.exec(binding.id)?.[1];
  return slot?parseNativeRuntimeSlot(slot)?.providerId:undefined;
}

/** Issue only after the explicit native adapter has been resolved, its
 * authorization pinned, and its task-local watcher acquired by the resolver. */
export function resolvedSourceFreeNativeCapability(providerId:string|undefined,binding:CareerRuntimeBinding):SourceFreeNativeReplyCapability|undefined{
  const kind=capabilityKind(providerId);
  if(!kind||boundProvider(binding)!==providerId)return;
  return {kind,bindingId:binding.id};
}

/** The same binding test is used by admission and terminal prose recovery. A
 * capability for another provider, slot, model or unified route cannot be reused. */
export function isBoundSourceFreeNativeReply(cap:SourceFreeNativeReplyCapability|undefined,binding:CareerRuntimeBinding):boolean{
  const expected=capabilityKind(boundProvider(binding));
  return Boolean(expected&&cap?.kind===expected&&cap.bindingId===binding.id);
}
