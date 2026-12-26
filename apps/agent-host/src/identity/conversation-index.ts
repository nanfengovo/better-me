import { createHash } from "node:crypto";
import { z } from "zod";
import type { AgentTask, FreeChatTask } from "@better-me/agent-contracts";
import { protectedInvestigationReplyIds } from "../kernel/chat-history.js";
import type { OwnedStore } from "./owned-store.js";
import { IdentityError } from "./service.js";

const scopeSchema=z.object({workspaceKey:z.string().min(1).max(400),baseScopeKey:z.string().min(1).max(400)}).strict();
export type ConversationScope=z.infer<typeof scopeSchema>;
const printableId=(id:string)=>Array.from(id).every(char=>char.charCodeAt(0)>=32);
const threadId=z.string().min(1).max(400).refine(printableId);
const canonicalThreadId=z.string().min(1).max(512).refine(printableId);
const date=z.string().min(1).max(100).refine(value=>Number.isFinite(Date.parse(value)));
const plainMessage=z.object({id:z.string().min(1).max(300),role:z.enum(["user","assistant"]),content:z.string().max(128000),createdAt:date.optional()}).strict();
const legacyThread=z.object({id:threadId,title:z.string().min(1).max(200),updatedAt:date,messages:z.array(plainMessage).min(2).max(200)}).strict().superRefine((thread,ctx)=>{
  if(thread.messages.length%2!==0||thread.messages.some((m,i)=>m.role!==(i%2===0?"user":"assistant"))||new Set(thread.messages.map(m=>m.id)).size!==thread.messages.length||thread.id.startsWith("replay:"))ctx.addIssue({code:"custom",message:"legacy_history_not_completed"});
  if(Buffer.byteLength(JSON.stringify(thread))>256*1024)ctx.addIssue({code:"custom",message:"legacy_history_too_large"});
});
const stateSchema=z.object({workspaceKey:z.string(),ownerId:z.string().uuid(),revision:z.number().int().nonnegative(),scope:scopeSchema,imports:z.array(legacyThread).max(250),deletedIds:z.array(canonicalThreadId).max(5000)}).strict();
const changeSchema=z.object({expectedRevision:z.number().int().nonnegative(),imports:z.array(legacyThread).max(20),deleteIds:z.array(canonicalThreadId).max(50)}).strict();
const hash=(data:unknown)=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
const scopeKey=(scope:ConversationScope)=>`conversation-index-v1:${hash([scope.workspaceKey,scope.baseScopeKey])}`;
const plain=(message:FreeChatTask["conversation"]["messages"][number])=>({id:message.id,role:message.role as "user"|"assistant",content:message.content,...(message.createdAt?{createdAt:message.createdAt}:{})});
function sessionOf(task:FreeChatTask,scope:ConversationScope){
  const prefix=`companion:${scope.workspaceKey}`;
  if(task.workspaceKey===prefix&&task.rootScopeKey===scope.baseScopeKey)return "legacy";
  if(!task.workspaceKey.startsWith(`${prefix}:`))return;
  const id=task.workspaceKey.slice(prefix.length+1);
  if(!id||id==="legacy"||id.startsWith("replay:")||!threadId.safeParse(id).success||task.rootScopeKey!==`${scope.baseScopeKey}:session:${id}`)return;
  return id;
}
function threadTitle(task:FreeChatTask){const text=task.conversation.messages.find(m=>m.role==="user")?.content.replace(/\s+/g," ").trim();return text?Array.from(text).slice(0,28).join(""):"对话";}
/** Rich recovery may reopen UI controls; restrict cases that relied on source
 * grants, private form data, attachments or action authorization. */
export function conversationTaskRestricted(task:FreeChatTask){
  const context=task.conversation.context;
  return Boolean(protectedInvestigationReplyIds(task).size||context&&Object.keys(context).some(key=>key!=="workspaceSignals")||context?.workspaceSignals?.localMarketNote||
    task.conversation.messages.some(m=>m.attachments?.length||m.references?.length||m.a2ui||m.interviewBriefing||m.requestedAction||m.actions?.length));
}
function projectTask(task:FreeChatTask,id:string,sessionId:string,conflict:boolean,identityVerified:boolean,restricted:boolean,taskIds:string[],summary=false){
  const messages:({id:string;role:"user"|"assistant";content:string;createdAt?:string;hostTaskId?:string})[]=[];
  let bytes=0,truncatedMessages=false;
  if(!restricted&&!summary)for(const m of task.conversation.messages){
    if(m.role==="system")continue;
    const projected={...plain(m),...(m.role==="user"?{hostTaskId:task.id}:{})};
    const size=Buffer.byteLength(JSON.stringify(projected));
    if(messages.length>=200||bytes+size>256*1024){truncatedMessages=true;break;}
    bytes+=size;messages.push(projected);
  }
  return {id,scopeTag:"companion" as const,title:restricted?"受保护的本机对话":conflict?"同会话独立记录（只读）":threadTitle(task),updatedAt:task.updatedAt,source:"host" as const,taskId:task.id,taskIds,sessionId,conflict,identityVerified,status:task.status,restricted,truncatedMessages,messageCount:restricted?0:task.conversation.messages.filter(m=>m.role!=="system").length,messages,inputMessage:"",pendingReferences:[],pendingAttachments:[]};
}
function matchingTasks(tasks:readonly AgentTask[],ownerId:string,scope:ConversationScope){
  const groups=new Map<string,FreeChatTask[]>();
  for(const task of tasks){
    if(task.ownerId!==ownerId||task.kind!=="free_chat"||task.replay||task.responseContract)continue;
    const id=sessionOf(task,scope);if(!id)continue;
    const group=groups.get(id)??[];group.push(task);groups.set(id,group);
  }
  return [...groups.entries()].flatMap(([session,group])=>{
    // Canonical identity is ALWAYS lineage-root-based, even for a currently
    // unique session. A future independent root or updated timestamp cannot
    // change an existing row's ID or undo a tombstone.
    const byId=new Map(group.map(task=>[task.id,task]));
    const rootOf=(task:FreeChatTask)=>{
      const visited=new Set<string>();let cursor=task,broken=false;
      while(cursor.handoffHistoryCount!==undefined){
        if(visited.has(cursor.id)){broken=true;break;}visited.add(cursor.id);
        const parent=cursor.parentTaskId?byId.get(cursor.parentTaskId):undefined;
        const count=cursor.handoffHistoryCount;
        if(!parent||count>=cursor.conversation.messages.length||!cursor.events.some(event=>event.kind==="receipt"&&event.detail==="Continued existing conversation on a newly selected model. Only confirmed chat text and the new user text were carried.")){broken=true;break;}
        let seen=0;
        for(const carried of cursor.conversation.messages.slice(0,count)){
          const index=parent.conversation.messages.findIndex((source,i)=>i>=seen&&source.id===carried.id&&source.role===carried.role&&source.content===carried.content);
          if(index<0){broken=true;break;}seen=index+1;
        }
        if(broken)break;cursor=parent;
      }
      return broken?{id:task.id,broken}:{id:cursor.id,broken};
    };
    const lineages=new Map<string,{members:FreeChatTask[];broken:boolean}>();
    for(const task of group){const root=rootOf(task);const row=lineages.get(root.id)??{members:[],broken:false};row.members.push(task);row.broken||=root.broken;lineages.set(root.id,row);}
    return [...lineages.entries()].map(([rootId,{members,broken}])=>{
      const consumed=new Set(members.flatMap(task=>task.parentTaskId&&task.handoffHistoryCount!==undefined?[task.parentTaskId]:[]));
      const leaves=members.filter(task=>!consumed.has(task.id));
      const candidates=leaves.length?leaves:members;
      candidates.sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt)||a.id.localeCompare(b.id));
      const conflict=broken||lineages.size!==1||leaves.length!==1;
      return {task:candidates[0]!,id:`replay:${rootId}:${session}`,sessionId:session,conflict,identityVerified:!broken,restricted:broken||members.some(conversationTaskRestricted),taskIds:members.map(m=>m.id).sort(),lineageRevision:hash(members.map(m=>[m.id,m.revision,m.status,m.updatedAt]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))))};
    });
  });
}
export class ConversationIndex {
  constructor(private store:OwnedStore,private ownerId:string,private listTasks:(baseScopeKey:string)=>Promise<readonly AgentTask[]>,private authorized:()=>Promise<boolean>){}
  private async check(){if(!await this.authorized())throw new IdentityError(403,"conversation_access_revoked");}
  private async read(scope:ConversationScope){
    const workspaceKey=scopeKey(scope);const record=await this.store.read("conversation-index",workspaceKey);
    if(!record)return stateSchema.parse({workspaceKey,ownerId:this.ownerId,revision:0,scope,imports:[],deletedIds:[]});
    const value=stateSchema.parse(record.value);
    if(value.ownerId!==this.ownerId||value.workspaceKey!==workspaceKey||value.revision!==record.revision||value.scope.workspaceKey!==scope.workspaceKey||value.scope.baseScopeKey!==scope.baseScopeKey)throw new IdentityError(409,"conversation_scope_mismatch");
    return value;
  }
  async list(rawScope:unknown,offset:number,limit:number,summary=false){
    const scope=scopeSchema.parse(rawScope);z.number().int().nonnegative().max(100000).parse(offset);z.number().int().min(1).max(30).parse(limit);
    await this.check();const state=await this.read(scope),tasks=matchingTasks(await this.listTasks(scope.baseScopeKey),this.ownerId,scope);await this.check();
    const deleted=new Set(state.deletedIds),hostIds=new Set(tasks.map(t=>t.id));
    const rows=[...tasks.filter(row=>!deleted.has(row.id)).map(row=>({...row,updatedAt:row.task.updatedAt})),
      ...state.imports.filter(row=>!deleted.has(row.id)&&!hostIds.has(row.id)).map(row=>({id:row.id,updatedAt:row.updatedAt,legacy:row}))];
    rows.sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt)||a.id.localeCompare(b.id));
    const viewRevision=hash([state.revision,rows.map(row=>[row.id,row.updatedAt,"task" in row?row.task.revision:null,"task" in row?row.task.status:null,"task" in row?row.taskIds:null,"task" in row?row.conflict:null,"task" in row?row.restricted:null,"task" in row?row.identityVerified:null,"task" in row?row.lineageRevision:null])]);
    const threads=rows.slice(offset,offset+limit).map(row=>"task" in row?projectTask(row.task,row.id,row.sessionId,row.conflict,row.identityVerified,row.restricted,row.taskIds,summary):{...row.legacy,messages:summary?[]:row.legacy.messages,messageCount:row.legacy.messages.length,contentHash:hash(row.legacy.messages),scopeTag:"companion" as const,source:"legacy" as const,restricted:false,truncatedMessages:false,inputMessage:"",pendingReferences:[],pendingAttachments:[]});
    return {ownerId:this.ownerId,revision:state.revision,viewRevision,summaryOnly:summary,total:rows.length,nextOffset:offset+threads.length<rows.length?offset+threads.length:null,threads,deletedIds:state.deletedIds};
  }
  async change(rawScope:unknown,raw:unknown){
    const scope=scopeSchema.parse(rawScope),change=changeSchema.parse(raw);await this.check();const state=await this.read(scope);
    if(state.revision!==change.expectedRevision)throw new IdentityError(409,"record_revision_conflict");
    const tasks=matchingTasks(await this.listTasks(scope.baseScopeKey),this.ownerId,scope);await this.check();
    const hostIds=new Set(tasks.map(t=>t.id)),deleted=new Set(state.deletedIds),imports=new Map(state.imports.map(t=>[t.id,t]));
    for(const id of change.deleteIds){if(!deleted.has(id)&&!hostIds.has(id)&&!imports.has(id))throw new IdentityError(404,"conversation_not_found");if(tasks.some(row=>row.id===id&&!row.identityVerified))throw new IdentityError(409,"conversation_lineage_unverified");deleted.add(id);imports.delete(id);}
    // Only already-completed, explicitly projected text is accepted. Stable IDs
    // preserve identity; conflicts are never resolved by timestamp or overwrite.
    for(const item of change.imports){
      if(deleted.has(item.id))continue;
      if(hostIds.has(item.id))throw new IdentityError(409,"conversation_host_authoritative");
      const old=imports.get(item.id);
      if(old){
        if(hash(old.messages)!==hash(item.messages))throw new IdentityError(409,"conversation_import_conflict");
        continue;
      }
      imports.set(item.id,item);
    }
    const nextImports=[...imports.values()],nextDeleted=[...deleted].sort();
    if(hash(nextImports)===hash(state.imports)&&hash(nextDeleted)===hash(state.deletedIds))return {ownerId:this.ownerId,revision:state.revision};
    const next=stateSchema.parse({...state,revision:state.revision+1,imports:nextImports,deletedIds:nextDeleted});
    await this.store.write("conversation-index",state.workspaceKey,state.revision,next,this.authorized);
    await this.check();
    return {ownerId:this.ownerId,revision:next.revision};
  }
}
