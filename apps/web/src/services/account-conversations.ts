import { z } from "zod";
import { CareerTaskStatusSchema } from "@better-me/agent-contracts";
import { agentOrigin,captureIdentityLease,ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";

const opaqueId=z.string().min(1).max(512);
const taskId=z.string().regex(/^ct_[a-f0-9]{32}$/);
const projectionMessage=z.object({id:opaqueId,role:z.enum(["user","assistant"]),content:z.string().max(256*1024),createdAt:z.string().optional(),hostTaskId:taskId.optional(),meta:z.unknown().optional()});
export const AccountConversationThreadSchema=z.object({
  id:opaqueId,scopeTag:z.literal("companion"),title:z.string().max(400),updatedAt:z.string(),
  source:z.enum(["host","legacy"]),taskId:taskId.optional(),sessionId:opaqueId.optional(),taskIds:z.array(taskId).optional(),conflict:z.boolean().optional(),identityVerified:z.boolean().optional(),status:CareerTaskStatusSchema.optional(),
  restricted:z.boolean(),messages:z.array(projectionMessage).max(200),
  messageCount:z.number().int().nonnegative().optional(),contentHash:z.string().regex(/^[a-f0-9]{64}$/).optional(),truncatedMessages:z.boolean().optional(),
  inputMessage:z.literal(""),pendingReferences:z.array(z.never()).max(0),pendingAttachments:z.array(z.never()).max(0),
}).superRefine((thread,ctx)=>{
  if(thread.restricted&&thread.messages.length)ctx.addIssue({code:"custom",message:"Restricted content in sync response"});
  if(thread.source==="host"){
    const lineage=thread.id.match(/^replay:(ct_[a-f0-9]{32}):(.+)$/u);
    if(!thread.taskId||!thread.status||!thread.sessionId||!thread.taskIds?.includes(thread.taskId)||thread.identityVerified===undefined||thread.conflict===undefined||
      !lineage||lineage[2]!==thread.sessionId||!thread.taskIds.includes(lineage[1]!))
      ctx.addIssue({code:"custom",message:"Missing authoritative task identity"});
  }
  if(thread.source==="legacy"&&thread.taskId)ctx.addIssue({code:"custom",message:"Legacy must not bind a Host task"});
});
const pageSchema=z.object({ownerId:opaqueId,revision:z.number().int().nonnegative(),viewRevision:z.string().min(1).max(256),
  summaryOnly:z.boolean(),total:z.number().int().nonnegative(),nextOffset:z.number().int().nonnegative().nullable(),
  threads:z.array(AccountConversationThreadSchema).max(30),deletedIds:z.array(opaqueId)});
export type AccountConversationThread=z.infer<typeof AccountConversationThreadSchema>;
export type AccountConversationPage=z.infer<typeof pageSchema>;
export type ConversationDirectory={threads:AccountConversationThread[];deletedIds:string[];revision:number;viewRevision:string;total:number;nextOffset:number|null;summaryOnly:boolean};
export class ConversationSyncConflict extends Error {
  constructor(message="账号会话在同步过程中已变化；本机记录未覆盖，请重新同步。"){super(message);this.name="ConversationSyncConflict";}
}
export function appendAccountConversationPage(previous:ConversationDirectory|undefined,raw:unknown,owner:string,offset:number):ConversationDirectory{
  const page=pageSchema.parse(raw);
  if(page.ownerId!==owner)throw new ConversationSyncConflict("当前账号已变化，未采用账号会话。");
  if(previous&&(previous.nextOffset!==offset||previous.viewRevision!==page.viewRevision||previous.revision!==page.revision||previous.total!==page.total||previous.summaryOnly!==page.summaryOnly))throw new ConversationSyncConflict();
  if(!previous&&offset!==0)throw new ConversationSyncConflict();
  const threads=[...(previous?.threads??[]),...page.threads];
  const ids=new Set(threads.map(t=>t.id));
  if(ids.size!==threads.length||threads.length>page.total||page.nextOffset!==null&&(page.nextOffset<=offset||page.nextOffset!==offset+page.threads.length)||page.nextOffset===null&&threads.length!==page.total)throw new ConversationSyncConflict("账号会话分页回执不一致，未覆盖本机历史。");
  return {threads,deletedIds:page.deletedIds,revision:page.revision,viewRevision:page.viewRevision,total:page.total,nextOffset:page.nextOffset,summaryOnly:page.summaryOnly};
}
export async function readAccountConversationPage({workspaceKey,baseScopeKey,offset=0,limit=30,signal,fetcher=fetch,summary=true}:{workspaceKey:string;baseScopeKey:string;offset?:number;limit?:number;signal?:AbortSignal;fetcher?:typeof fetch;summary?:boolean}):Promise<unknown>{
  const lease=captureIdentityLease();lease.assert();
  if(!lease.ownerId)throw new ConversationSyncConflict("请先登录当前 BetterMe 账号。");
  const qs=new URLSearchParams({workspaceKey,baseScopeKey,offset:String(offset),limit:String(limit),summary:summary?"1":"0"});
  const response=await ownedFetch(`${agentOrigin()}/api/v1/agent/conversations?${qs.toString()}`,{
    method:"GET",headers:{Authorization:`Bearer ${readRuntimeConnection()?.agentToken??"better-me-agent-token"}`},
    signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15_000)]):AbortSignal.timeout(15_000)
  },fetcher);
  lease.assert();
  if(!response.ok)throw new ConversationSyncConflict("账号会话暂时不可读取；本机记录保持不变。");
  const parsed=pageSchema.parse(await response.json());lease.assert();
  if(parsed.ownerId!==lease.ownerId)throw new ConversationSyncConflict("账号会话身份不匹配，未采用。");
  return parsed;
}
/** Explicit view only. Never returned to the model or imported as a writable thread. */
export async function readAccountConversationProjection(directory:ConversationDirectory,id:string,workspaceKey:string,baseScopeKey:string,signal?:AbortSignal):Promise<AccountConversationThread>{
  const index=directory.threads.findIndex(thread=>thread.id===id);
  if(index<0)throw new ConversationSyncConflict("账号目录未核对，请刷新后重试。");
  const owner=captureIdentityLease();owner.assert();
  const offset=index;
  const page=pageSchema.parse(await readAccountConversationPage({workspaceKey,baseScopeKey,offset,limit:1,signal,summary:false}));
  owner.assert();
  const thread=page.threads[0];
  if(page.ownerId!==owner.ownerId||page.revision!==directory.revision||page.viewRevision!==directory.viewRevision||page.summaryOnly||thread?.id!==id)throw new ConversationSyncConflict();
  return thread;
}

export async function importAccountConversationBatch({workspaceKey,baseScopeKey,expectedRevision,imports,signal}:{workspaceKey:string;baseScopeKey:string;expectedRevision:number;imports:readonly import("../lib/account-conversation-index").LegacyImportCandidate["record"][];signal?:AbortSignal}):Promise<number>{
  if(!imports.length||imports.length>20)throw new ConversationSyncConflict("导入批次超过安全上限。");
  const lease=captureIdentityLease();lease.assert();if(!lease.ownerId)throw new ConversationSyncConflict("请先登录账号。");
  const qs=new URLSearchParams({workspaceKey,baseScopeKey});
  const response=await ownedFetch(`${agentOrigin()}/api/v1/agent/conversations?${qs.toString()}`,{
    method:"POST",headers:{Authorization:`Bearer ${readRuntimeConnection()?.agentToken??"better-me-agent-token"}`,"Content-Type":"application/json"},
    body:JSON.stringify({expectedRevision,imports,deleteIds:[]}),
    signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15_000)]):AbortSignal.timeout(15_000),
  });
  lease.assert();
  if(response.status===409)throw new ConversationSyncConflict("账号会话已有变更或冲突；本机原记录保留，请重新同步确认。");
  if(!response.ok)throw new ConversationSyncConflict("导入未确认；保留本机原记录，不自动重发。");
  const result=z.object({ownerId:z.literal(lease.ownerId),revision:z.number().int().nonnegative()}).parse(await response.json());
  lease.assert();if(result.revision<expectedRevision||result.revision>expectedRevision+1)throw new ConversationSyncConflict("导入版本回执无法核对。");
  return result.revision;
}
