import { beginVerifiedReplyRender, browserReplyRenderClock, type ReplyRenderBinding, type ReplyRenderClock } from "./reply-render-perf";
type Probe = NonNullable<ReturnType<typeof beginVerifiedReplyRender>>;
export type LiveReplyRender = Probe & { readonly binding: ReplyRenderBinding; isCurrent:()=>boolean };
export type LiveReplyAttachment = Readonly<{probe:LiveReplyRender;scope:string;controller:AbortSignal}>;
type AuthenticatedLease = { ownerId?: string; signal:AbortSignal; assert:()=>void };
type Receipt = { taskId:string; replyId:string };
type MessageIdentity = { id:string; role:string; meta?: {taskId?:string; source?:string; status?:string} };
// Attachment is owned by the sending component, not stored on a message.
// Recovery validation deliberately clones messages; object identity is not a receipt.
export function shouldMeasureReplyRender() {
  // Development uses the real product surface for QA; production remains opt-in.
  return typeof window !== "undefined" && (import.meta.env?.DEV === true || new URL(window.location.href).searchParams.get("replyRenderPerf") === "1");
}
export function createLiveReplyRender(receipt:Receipt, lease:AuthenticatedLease, generation:string, currentGeneration:()=>string, clock?:ReplyRenderClock):LiveReplyRender|null {
  const split = generation.indexOf(":");
  const epoch = Number(generation.slice(0,split));
  if(split<1 || !lease.ownerId || generation.slice(split+1)!==lease.ownerId) return null;
  const binding = Object.freeze({...receipt,generation:epoch});
  let disposed=false;
  const isCurrent=()=>{try { lease.assert();return !disposed&&!lease.signal.aborted&&currentGeneration()===generation; }catch{return false;}};
  const probe = beginVerifiedReplyRender({binding,lease:{
    authenticated:true,signal:lease.signal,isCurrent,
  },clock:clock??browserReplyRenderClock(),enabled:true,liveVerified:true});
  return probe ? {...probe,binding,isCurrent,dispose:()=>{disposed=true;probe.dispose();}} : null;
}
function matches(message:MessageIdentity, probe:LiveReplyRender) {
  return message.role==="assistant" && message.id===probe.binding.replyId &&
    message.meta?.taskId===probe.binding.taskId && message.meta.source==="agent-host" && message.meta.status==="ready";
}
/** Only the active sender may create this attachment after the matching live
 * authenticated receipt. This capability is never journaled or recreated from
 * history, even if historical metadata has the same IDs. */
export function attachLiveReplyRender(message:MessageIdentity,probe:LiveReplyRender,scope:string,controller:AbortSignal):LiveReplyAttachment|undefined {
  return !controller.aborted&&probe.isCurrent()&&matches(message,probe)?Object.freeze({probe,scope,controller}):undefined;
}
export function replyRenderForMessage(message:MessageIdentity,attachment:LiveReplyAttachment|undefined,scope:string,eligible:boolean):LiveReplyRender|undefined {
  return eligible&&attachment&&attachment.scope===scope&&!attachment.controller.aborted&&attachment.probe.isCurrent()&&matches(message,attachment.probe)
    ? attachment.probe : undefined;
}
