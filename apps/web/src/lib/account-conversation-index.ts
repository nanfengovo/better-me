import type { AccountConversationThread } from "../services/account-conversations";
import type { ChatThreadSnapshot } from "./advisor-recovery";
import type { ChatMessage } from "../services/agent-client";
export function lastHostThreadTask(messages:readonly ChatMessage[]):string|undefined {
  return [...messages].reverse().map(m=>m.hostTaskId??m.meta?.taskId).find(Boolean);
}
export type AccountThreadRow=Readonly<{key:string;id:string;title:string;updatedAt:string;messageCount:number;local?:ChatThreadSnapshot;remote?:AccountConversationThread;conflict?:boolean}>;
export function mergeAccountThreadIndex(local:readonly ChatThreadSnapshot[],remote:readonly AccountConversationThread[],activeId:string|undefined,current:readonly ChatMessage[],legacyCandidates:readonly LegacyImportCandidate[]=[]):AccountThreadRow[]{
  const active=activeId??"legacy";
  const rows:AccountThreadRow[]=local.filter(t=>t.scopeTag==="companion"&&(t.id!==active||current.length===0)).map(t=>({key:"local:"+t.id,id:t.id,title:t.title,updatedAt:t.updatedAt,messageCount:t.messages.length,local:t}));
  for(const t of remote){
    const legacyMatch=t.source==="legacy"?legacyCandidates.find(candidate=>candidate.record.id===t.id&&candidate.contentHash===t.contentHash):undefined;
    const rawId=t.source==="host"?t.sessionId:legacyMatch?.localId??t.id;
    const matchesKnown=(messages:readonly ChatMessage[])=>{const task=lastHostThreadTask(messages);return Boolean(task&&t.taskIds?.includes(task));};
    const live=(rawId===active||t.id===active)&&current.length>0&&(t.source==="host"?matchesKnown(current):Boolean(legacyMatch));
    const localIndex=rows.findIndex(r=>(r.id===rawId||r.id===t.id)&&(t.source==="legacy"||matchesKnown(r.local!.messages)));
    const prior=live?current:localIndex>=0?rows[localIndex]!.local!.messages:undefined;
    const priorTask=prior&&lastHostThreadTask(prior);
    const matchesHost=prior&&t.source==="host"&&priorTask&&t.taskIds?.includes(priorTask);
    // Same display identifier is insufficient evidence of matching a local
    // legacy thread. Keep both if not proven equal; no silent overwrite.
    const matchesLegacy=prior&&t.source==="legacy"&&!priorTask&&(Boolean(legacyMatch)||!t.truncatedMessages&&t.messages.length===prior.length&&sameMessagePrefix(prior,t.messages));
    const count=t.messageCount??t.messages.length;
    if(live&&(matchesHost||matchesLegacy))continue;
    if(localIndex>=0&&(matchesHost||matchesLegacy)){
      const row=rows[localIndex]!;
      rows[localIndex]={...row,remote:t,updatedAt:row.updatedAt>t.updatedAt?row.updatedAt:t.updatedAt,messageCount:Math.max(row.messageCount,count),...(t.conflict?{conflict:true}:{})};
    } else rows.push({key:"account:"+t.id,id:t.id,title:t.restricted?"受保护会话":t.title,updatedAt:t.updatedAt,messageCount:count,remote:t,...((t.conflict||rawId===active&&current.length>0||rows.some(row=>row.id===rawId))?{conflict:true}:{})});
  }
  return rows.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
}
export function countUnmatchedLocalThreads(rows:readonly AccountThreadRow[],remote:readonly AccountConversationThread[],activeId:string|undefined,current:readonly ChatMessage[],legacyCandidates:readonly LegacyImportCandidate[]=[]):number{
  const active=activeId??"legacy";
  const activeTask=lastHostThreadTask(current);
  const activeMatched=remote.some(r=>r.source==="host"?(r.sessionId===active||r.id===active)&&Boolean(activeTask&&r.taskIds?.includes(activeTask))
    :legacyCandidates.some(candidate=>candidate.localId===active&&candidate.record.id===r.id&&candidate.contentHash===r.contentHash));
  return rows.filter(row=>row.local&&!row.remote).length+(current.length&&!activeMatched?1:0);
}
export function sameMessagePrefix(local:readonly Pick<ChatMessage,"id"|"role"|"content">[],host:readonly Pick<ChatMessage,"id"|"role"|"content">[]):boolean{
  return local.length<=host.length&&local.every((message,index)=>{
    const other=host[index];return other&&other.id===message.id&&other.role===message.role&&other.content===message.content;
  });
}
/** Import only a verified Host extension; no text-only projection becomes
 * writable history. Local drafts stay in their originating snapshot. */
export function extendLocalAccountThread(local:ChatThreadSnapshot|undefined,authoritative:ChatThreadSnapshot):ChatThreadSnapshot|null{
  if(!local)return authoritative;
  if(local.id!==authoritative.id||local.scopeTag!=="companion"||!sameMessagePrefix(local.messages,authoritative.messages))return null;
  // Local-only variants must not silently be overwritten. Verified Host
  // semantic content can extend a compatible local prefix, but existing
  // presentation and reference-bearing differences require explicit review.
  const fields=(m:ChatMessage)=>[m.blocks,m.documentOrder,m.documentFailure,m.attachments,m.references,m.actions,m.a2ui,m.interviewBriefing,m.requestedAction];
  if(local.messages.some((m,i)=>JSON.stringify(fields(m))!==JSON.stringify(fields(authoritative.messages[i]!))))return null;
  const messages=authoritative.messages.map((m,i)=>{
    const prior=local.messages[i];
    return prior?{...prior,...m}:m;
  });
  return {...local,updatedAt:local.updatedAt>authoritative.updatedAt?local.updatedAt:authoritative.updatedAt,messages};
}

/** Mirror the Host conservative protection gate after an exact GET, because
 * restriction/status may change between directory read and opening a thread. */
export function isAccountTaskSafeToRestore(task:import("@better-me/agent-contracts").FreeChatTask,entry:AccountConversationThread,workspaceKey:string,baseScopeKey:string,ownerId:string):boolean{
  if(entry.source!=="host"||entry.restricted||entry.conflict||entry.identityVerified===false||!entry.taskId||!entry.sessionId||!entry.taskIds?.includes(entry.taskId)||task.replay||task.responseContract||task.status!=="awaiting_answer"||task.ownerId!==ownerId||task.id!==entry.taskId||task.updatedAt!==entry.updatedAt)return false;
  const id=entry.sessionId==="legacy"?undefined:entry.sessionId;
  if(task.workspaceKey!==("companion:"+workspaceKey+(id?":"+id:""))||task.rootScopeKey!==(baseScopeKey+(id?":session:"+id:"")))return false;
  const context=task.conversation.context;
  if(context&&Object.keys(context).some(key=>key!=="workspaceSignals")||context?.workspaceSignals?.localMarketNote)return false;
  if(task.conversation.messages.some(m=>m.meta?.localInvestigation||m.attachments?.length||m.references?.length||m.a2ui||m.interviewBriefing||m.requestedAction||m.actions?.length))return false;
  // Older journal protection decisions did not annotate every assistant reply.
  if(task.events.some(event=>event.kind==="decision"&&["已完成本轮只读核对，未写入档案或简历。","本轮缺少可核对的证据，未验证结论。"].includes(event.detail)))return false;
  return Boolean(task.reply&&task.reply.id===task.conversation.messages.at(-1)?.id&&task.reply.role==="assistant"&&task.reply.meta?.source==="agent-host"&&task.reply.meta?.status==="ready");
}

type CompanionRecovery=import("zod").infer<typeof import("./advisor-recovery").CompanionRecoverySchema>;
export function reconcileOpenAccountThread(local:CompanionRecovery,saved:CompanionRecovery,authoritative:ChatThreadSnapshot):CompanionRecovery{
  // Browser CAS winner changed independently. Do not use a directory download
  // as consent to replace another window's draft or transcript.
  if(local!==saved&&JSON.stringify(local)!==JSON.stringify(saved))throw Error("另一窗口已更新记录，请先核对本机副本；未覆盖任何会话。");
  if(local.pending)throw Error("原任务尚未核对，请先恢复或暂停原任务。");
  const active=local.activeThreadId??"legacy";
  const outgoing:ChatThreadSnapshot={id:active,scopeTag:"companion",title:local.messages.find(m=>m.role==="user")?.content.replace(/\s+/g," ").slice(0,28)||"伴写对话",updatedAt:new Date().toISOString(),messages:local.messages,inputMessage:local.draft,pendingAction:local.pendingAction,pendingReferences:local.references,pendingAttachments:local.attachments};
  const currentHasContent=outgoing.messages.length||outgoing.inputMessage||outgoing.pendingAction||outgoing.pendingReferences.length||outgoing.pendingAttachments.length;
  const targetLocal=authoritative.id===active&&currentHasContent?outgoing:local.threads.find(t=>t.scopeTag==="companion"&&t.id===authoritative.id);
  const target=extendLocalAccountThread(targetLocal,authoritative);
  if(!target)throw Error("同一会话存在不同记录；保留本机原稿，请先核对账号会话。");
  const threads=local.threads.filter(t=>!(t.scopeTag==="companion"&&t.id===authoritative.id));
  if(authoritative.id!==active&&currentHasContent){
    if(threads.some(t=>t.scopeTag==="companion"&&t.id===active))throw Error("当前会话与已有归档冲突，未覆盖原稿。");
    threads.unshift(outgoing);
  }
  // No eviction, and never carry unsent data from outgoing to imported thread.
  return {...local,activeThreadId:target.id==="legacy"?undefined:target.id,messages:target.messages,draft:target.inputMessage,pendingAction:target.pendingAction,references:target.pendingReferences,attachments:target.pendingAttachments,pending:false,threads};
}

export interface LegacyImportCandidate {localId:string;contentHash:string;record:{id:string;title:string;updatedAt:string;messages:Array<{id:string;role:"user"|"assistant";content:string;createdAt?:string}>}}
/** No inference of consent or completion from message text. Older unverified
 * journals remain visible locally and cannot be silently imported. */
export async function prepareLegacyImport(thread:ChatThreadSnapshot):Promise<LegacyImportCandidate|undefined>{
  if(thread.scopeTag!=="companion"||thread.id.startsWith("replay:")||thread.pendingAction||thread.pendingReferences.length||thread.pendingAttachments.length||thread.messages.length<2||thread.messages.length>200||thread.messages.length%2!==0)return;
  if(thread.messages.some((m,index)=>m.role!==(index%2===0?"user":"assistant")||!m.id||m.id.length>300||!m.content.trim()||m.content.length>128000||m.hostTaskId||m.meta?.taskId||m.phoneCollectionSessionId||m.attachments?.length||m.references?.length||m.interviewBriefing||m.requestedAction||m.a2ui||m.submittedA2ui||m.actions?.length||m.blocks?.length||m.documentOrder||m.documentFailure||m.meta?.localInvestigation||m.meta?.runTrace||m.meta?.executionSummary||m.meta?.warning||m.role==="assistant"&&(m.meta?.source!=="browser-direct"||m.meta.status!=="ready"||m.meta.completeness&&m.meta.completeness!=="complete")))return;
  if(new Set(thread.messages.map(m=>m.id)).size!==thread.messages.length)return;
  if(!Number.isFinite(Date.parse(thread.updatedAt)))return;
  const messages=thread.messages.map(m=>({id:m.id,role:m.role as "user"|"assistant",content:m.content,...(m.createdAt&&Number.isFinite(Date.parse(m.createdAt))?{createdAt:m.createdAt}:{})}));
  // Deterministic IDs prevent collisions between old browsers sharing "legacy".
  const {sha256Json}=await import("../services/agent-task-transport");
  const id="import:"+await sha256Json([thread.id,messages[0]!.id]);
  const contentHash=await sha256Json(messages);
  const record={id,title:thread.title.trim().slice(0,200)||"本机旧对话",updatedAt:thread.updatedAt,messages};
  if(new TextEncoder().encode(JSON.stringify(record)).byteLength>256*1024)return;
  return {localId:thread.id,contentHash,record};
}
