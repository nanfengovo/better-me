import assert from "node:assert/strict";
import test from "node:test";
import {appendAccountConversationPage,AccountConversationThreadSchema} from "../src/services/account-conversations";
import {mergeAccountThreadIndex,countUnmatchedLocalThreads,reconcileOpenAccountThread,extendLocalAccountThread} from "../src/lib/account-conversation-index";
import {CompanionRecoverySchema,reconcileCompanionNewThread} from "../src/lib/advisor-recovery";
import type {ChatThreadSnapshot} from "../src/lib/advisor-recovery";
import type {ChatMessage} from "../src/services/agent-client";
const taskId=(n:number)=>"ct_"+n.toString(16).padStart(32,"0");
const now="2026-12-24T00:00:00Z";
const row=(n:number,sessionId="thread-"+n)=>AccountConversationThreadSchema.parse({id:"replay:"+taskId(n)+":"+sessionId,scopeTag:"companion",title:"Thread "+n,updatedAt:now,source:"host",taskId:taskId(n),taskIds:[taskId(n)],sessionId,conflict:false,identityVerified:true,status:"awaiting_answer",restricted:false,messages:[],messageCount:2,inputMessage:"",pendingReferences:[],pendingAttachments:[]});
const local=(n:number,sessionId="thread-"+n):ChatThreadSnapshot=>({id:sessionId,scopeTag:"companion",title:"Local "+n,updatedAt:now,messages:[{id:"u"+n,role:"user",content:"Synthetic "+n,hostTaskId:taskId(n)},{id:"a"+n,role:"assistant",content:"Answer "+n}],inputMessage:"draft "+n,pendingReferences:[],pendingAttachments:[]});
const page=(threads:unknown[],total:number,nextOffset:number|null)=>({ownerId:"fixture-owner",revision:1,viewRevision:"fixture-view",summaryOnly:true,total,nextOffset,threads,deletedIds:[]});
test("same owner 4/31 local/Host union deduplicates known lineage; conflicting raw id keeps both",()=>{
 const remote=Array.from({length:31},(_,i)=>row(i+1));
 const a=appendAccountConversationPage(undefined,page(remote.slice(0,30),31,30),"fixture-owner",0);
 const b=appendAccountConversationPage(a,page(remote.slice(30),31,null),"fixture-owner",30);
 assert.equal(b.threads.length,31);
 const existing=[local(1),local(2),local(3)];const current=local(4);
 assert.equal(mergeAccountThreadIndex(existing,b.threads,current.id,current.messages).length+1,31);
 assert.equal(countUnmatchedLocalThreads(mergeAccountThreadIndex(existing,b.threads,current.id,current.messages),b.threads,current.id,current.messages),0);
 const extra=[...existing,local(99)];
 assert.equal(countUnmatchedLocalThreads(mergeAccountThreadIndex(extra,b.threads,current.id,current.messages),b.threads,current.id,current.messages),1);
 assert.equal(b.total,31,"account count is independent of local extras");
 const conflict=mergeAccountThreadIndex([local(99,"thread-1")],b.threads,"fresh",[]);
 assert.equal(conflict.length,32);
 assert.ok(conflict.some(r=>r.conflict&&r.remote?.sessionId==="thread-1"));
 assert.throws(()=>appendAccountConversationPage(a,{...page(remote.slice(30),31,null),viewRevision:"other"},"fixture-owner",30));
 assert.throws(()=>appendAccountConversationPage(undefined,page(remote.slice(0,30),31,30),"other-owner",0));
 assert.throws(()=>appendAccountConversationPage(a,page([remote[0]],31,null),"fixture-owner",30),"duplicate page");
});
test("explicit exact Host extension preserves outgoing and target local drafts; rejects divergent original",()=>{
 const old=local(1),target=local(2),authoritative={...target,messages:[...target.messages,{id:"u3",role:"user",content:"New"},{id:"a3",role:"assistant",content:"New answer"}] as ChatMessage[],inputMessage:""};
 const state=CompanionRecoverySchema.parse({messages:old.messages,draft:old.inputMessage,references:[],attachments:[],prompt:"",pending:false,activeThreadId:old.id,threads:[target]});
 const next=reconcileOpenAccountThread(state,state,authoritative);
 assert.equal(next.activeThreadId,target.id);assert.equal(next.draft,target.inputMessage);assert.equal(next.messages.length,4);assert.equal(next.threads[0]?.inputMessage,old.inputMessage);
 assert.equal(state.messages.length,2);
 assert.throws(()=>reconcileOpenAccountThread(state,{...state,draft:"another window"},authoritative));
 assert.throws(()=>reconcileOpenAccountThread({...state,pending:true},{...state,pending:true},authoritative));
 assert.equal(extendLocalAccountThread({...target,messages:[{...target.messages[0]!,content:"Conflict"},target.messages[1]!]},authoritative),null);
});
test("companion archive preserves more than former 30 threads",()=>{
 const threads=Array.from({length:31},(_,i)=>local(i+1));const outgoing=local(99);
 const state=CompanionRecoverySchema.parse({messages:outgoing.messages,draft:outgoing.inputMessage,references:[],attachments:[],prompt:"",pending:false,activeThreadId:outgoing.id,threads});
 const next=reconcileCompanionNewThread(state,state,{preserveDraft:true});
 assert.equal(next.threads.length,32);assert.equal(next.draft,outgoing.inputMessage);
});

test("legacy candidate is explicit verified completed plain text, stable ID, no scope mix or draft export",async()=>{
 const {prepareLegacyImport}=await import("../src/lib/account-conversation-index");
 const base:ChatThreadSnapshot={id:"legacy",scopeTag:"companion",title:"Old",updatedAt:now,messages:[{id:"first-1",role:"user",content:"Old question"},{id:"a-1",role:"assistant",content:"Old answer",meta:{source:"browser-direct",status:"ready",provider:"custom",providerLabel:"Fixture",model:"Fixture",observedAt:now}}],inputMessage:"private next draft",pendingReferences:[],pendingAttachments:[]};
 const candidate=await prepareLegacyImport(base);assert.ok(candidate);
 assert.match(candidate.record.id,/^import:[a-f0-9]{64}$/);
 assert.doesNotMatch(JSON.stringify(candidate.record),/private next draft|providerLabel|source|taskId/);
 assert.deepEqual(await prepareLegacyImport(base),candidate);
 const other=await prepareLegacyImport({...base,messages:[{...base.messages[0]!,id:"first-2"},base.messages[1]!]});
 assert.notEqual(candidate.record.id,other?.record.id);
 const divergent=await prepareLegacyImport({...base,messages:[base.messages[0]!,{...base.messages[1]!,content:"Different answer"}]});
 assert.equal(candidate.record.id,divergent?.record.id);assert.notEqual(candidate.contentHash,divergent?.contentHash);
 const remote=AccountConversationThreadSchema.parse({...candidate.record,scopeTag:"companion",source:"legacy",restricted:false,messages:[],messageCount:2,contentHash:candidate.contentHash,inputMessage:"",pendingReferences:[],pendingAttachments:[]});
 assert.equal(mergeAccountThreadIndex([base],[remote],"new",[],[candidate]).length,1);
 assert.equal(mergeAccountThreadIndex([base],[remote],"new",[],[divergent!]).length,2,"hash mismatch never deduplicates");
 for(const invalid of [
   {...base,messages:[base.messages[0]!]},
   {...base,messages:[base.messages[0]!,{...base.messages[1]!,meta:undefined}]},
   {...base,messages:[{...base.messages[0]!,hostTaskId:taskId(1)},base.messages[1]!]},
   {...base,messages:[{...base.messages[0]!,attachments:[{name:"private",mimeType:"image/png",dataUrl:"private"}]},base.messages[1]!]},
   {...base,messages:[base.messages[0]!,{...base.messages[1]!,meta:{...base.messages[1]!.meta!,localInvestigation:true as const}}]},
 ])assert.equal(await prepareLegacyImport(invalid),undefined);
});
test("exact Host restore refuses conflict, changed revision, protected history, foreign owner and running task",async()=>{
 const {isAccountTaskSafeToRestore}=await import("../src/lib/account-conversation-index");
 const entry=row(4,"session");
 const reply={id:"a",role:"assistant",content:"Fictitious answer",meta:{source:"agent-host",status:"ready",taskId:entry.taskId}};
 const task={id:entry.taskId,kind:"free_chat",ownerId:"owner",workspaceKey:"companion:workspace:session",rootScopeKey:"base:session:session",updatedAt:now,status:"awaiting_answer",events:[],conversation:{messages:[{id:"q",role:"user",content:"Fixture"},reply]},reply} as unknown as import("@better-me/agent-contracts").FreeChatTask;
 assert.equal(isAccountTaskSafeToRestore(task,entry,"workspace","base","owner"),true);
 assert.equal(isAccountTaskSafeToRestore(task,{...entry,conflict:true},"workspace","base","owner"),false);
 assert.equal(isAccountTaskSafeToRestore({...task,status:"running"},entry,"workspace","base","owner"),false);
 assert.equal(isAccountTaskSafeToRestore({...task,updatedAt:"2026-12-25T00:00:00Z"},entry,"workspace","base","owner"),false);
 assert.equal(isAccountTaskSafeToRestore(task,entry,"workspace","base","other"),false);
 assert.equal(isAccountTaskSafeToRestore({...task,rootScopeKey:"other"},entry,"workspace","base","owner"),false);
 assert.equal(isAccountTaskSafeToRestore({...task,conversation:{...task.conversation,context:{sharedMemory:"private"}}},entry,"workspace","base","owner"),false);
});

test("Web import projection and actual Host CAS/summary hash agree; missing hash does not imply synchronization",async t=>{
 const {prepareLegacyImport}=await import("../src/lib/account-conversation-index");
 const {ConversationIndex}=await import("../../agent-host/src/identity/conversation-index");
 const {OwnedStore}=await import("../../agent-host/src/identity/owned-store");
 const fs=await import("node:fs/promises"),os=await import("node:os"),path=await import("node:path");
 const owner="11111111-1111-4111-8111-111111111111",scope={workspaceKey:"fixture",baseScopeKey:"fixture"};
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bm-web-index-contract-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const base:ChatThreadSnapshot={id:"legacy",scopeTag:"companion",title:"Old",updatedAt:now,messages:[{id:"u",role:"user",content:"Pure text",createdAt:now},{id:"a",role:"assistant",content:"Completed",meta:{source:"browser-direct",status:"ready",provider:"custom",providerLabel:"Fixture",model:"Fixture",observedAt:now}}],inputMessage:"unsent",pendingReferences:[],pendingAttachments:[]};
 const candidate=await prepareLegacyImport(base);assert.ok(candidate);
 const index=new ConversationIndex(new OwnedStore(dir,owner),owner,async()=>[],async()=>true);
 const imported=await index.change(scope,{expectedRevision:0,imports:[candidate.record],deleteIds:[]});assert.equal(imported.revision,1);
 await assert.rejects(index.change(scope,{expectedRevision:0,imports:[candidate.record],deleteIds:[]}),/record_revision_conflict/);
 const summary=appendAccountConversationPage(undefined,await index.list(scope,0,30,true),owner,0);
 const full=appendAccountConversationPage(undefined,await index.list(scope,0,30,false),owner,0);
 assert.equal(summary.threads[0]?.contentHash,candidate.contentHash);assert.equal(full.threads[0]?.contentHash,candidate.contentHash);assert.equal(summary.threads[0]?.messages.length,0);
 assert.doesNotMatch(JSON.stringify(full),/unsent/);
 assert.equal(mergeAccountThreadIndex([base],summary.threads,"other",[],[candidate]).length,1);
 const noHash=[{...summary.threads[0]!,contentHash:undefined}];
 assert.equal(mergeAccountThreadIndex([base],noHash,"other",[],[candidate]).length,2,"old running Host lacking hash must stay distinct/unsynced");
});

test("independent device-local histories share canonical account totals; local-only counts stay device-specific",()=>{
 const remote=Array.from({length:31},(_,i)=>row(i+1));
 const first=()=>appendAccountConversationPage(
   appendAccountConversationPage(undefined,page(remote.slice(0,30),31,30),"fixture-owner",0),page(remote.slice(30),31,null),"fixture-owner",30
 );
 const chrome=first(),iab=first();
 const chromeLocal=[local(1),local(2),local(99)],iabLocal=[...Array.from({length:30},(_,i)=>local(i+1)),local(98),local(97)];
 const chromeActive=local(3),iabActive=local(31);
 const deviceRowsA=mergeAccountThreadIndex(chromeLocal,chrome.threads,chromeActive.id,chromeActive.messages);
 const deviceRowsB=mergeAccountThreadIndex(iabLocal,iab.threads,iabActive.id,iabActive.messages);
 assert.equal(chrome.total,31);assert.equal(iab.total,31);
 assert.deepEqual(chrome.threads.map(t=>t.id),iab.threads.map(t=>t.id));
 assert.equal(countUnmatchedLocalThreads(deviceRowsA,chrome.threads,chromeActive.id,chromeActive.messages),1);
 assert.equal(countUnmatchedLocalThreads(deviceRowsB,iab.threads,iabActive.id,iabActive.messages),2);
 assert.equal(deviceRowsA.length+1,32);assert.equal(deviceRowsB.length+1,33);
});
