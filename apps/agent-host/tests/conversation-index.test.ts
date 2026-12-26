import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FreeChatTask } from "@better-me/agent-contracts";
import { OwnedStore } from "../src/identity/owned-store.js";
import { ConversationIndex } from "../src/identity/conversation-index.js";
const owner="11111111-1111-4111-8111-111111111111",other="22222222-2222-4222-8222-222222222222";
const scope={workspaceKey:"workspace",baseScopeKey:"base"};
const stamp="2026-12-24T01:00:00.000Z";
const messages=[{id:"q",role:"user" as const,content:"synthetic user"},{id:"a",role:"assistant" as const,content:"synthetic reply"}];
function task(id:string,session:string,overrides:Partial<FreeChatTask>={}):FreeChatTask{return {kind:"free_chat",id:`ct_${id.repeat(32)}`,ownerId:owner,workspaceKey:`companion:workspace:${session}`,rootScopeKey:`base:session:${session}`,revision:3,status:"awaiting_answer",turn:1,updatedAt:stamp,conversation:{messages},events:[],...overrides} as FreeChatTask;}
const hostRow=(id:string,session:string)=>`replay:ct_${id.repeat(32)}:${session}`;
const imported={id:"local-old",title:"old",updatedAt:stamp,messages};
async function fixture(t:import("node:test").TestContext){const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bm-conversation-index-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const store=new OwnedStore(dir,owner);return {dir,store};}
test("account index discovers exact owner/scope histories, no protected content, deterministic pagination",async t=>{
 const {store}=await fixture(t);const tasks=[task("a","one"),task("b","two"),task("c","foreign",{ownerId:other}),task("d","bad",{rootScopeKey:"base:session:wrong"}),task("e","restricted",{conversation:{messages:[messages[0]!,{...messages[1]!,meta:{localInvestigation:true}}]} as FreeChatTask["conversation"]})];
 const service=new ConversationIndex(store,owner,async()=>tasks,async()=>true);const first=await service.list(scope,0,1),second=await service.list(scope,1,2);
 assert.equal(first.total,3);assert.equal(first.nextOffset,1);assert.equal(second.nextOffset,null);assert.equal(first.viewRevision,second.viewRevision);
 const rows=[...first.threads,...second.threads];assert.deepEqual(rows.map(r=>r.id).sort(),[hostRow("a","one"),hostRow("b","two"),hostRow("e","restricted")].sort());assert.equal(rows.find(r=>r.id===hostRow("e","restricted"))?.messages.length,0);
 const row=rows.find(r=>r.id===hostRow("a","one"))!;assert.equal(row.messages[0]!.content,"synthetic user");assert.equal(row.inputMessage,"");assert.ok(!("attachments" in row.messages[0]!));
});
test("legacy merge CAS, no host overwrite or tombstone resurrection, persistent across service reconstruction",async t=>{
 const {dir,store}=await fixture(t);const tasks=[task("a","one")];const service=new ConversationIndex(store,owner,async()=>tasks,async()=>true);
 assert.equal((await service.change(scope,{expectedRevision:0,imports:[imported],deleteIds:[]})).revision,1);
 await assert.rejects(service.change(scope,{expectedRevision:0,imports:[],deleteIds:[]}),/record_revision_conflict/);
 assert.equal((await service.change(scope,{expectedRevision:1,imports:[imported],deleteIds:[]})).revision,1);
 await assert.rejects(service.change(scope,{expectedRevision:1,imports:[{...imported,messages:[messages[0]!,{...messages[1]!,content:"different"}]}],deleteIds:[]}),/conversation_import_conflict/);
 await assert.rejects(service.change(scope,{expectedRevision:1,imports:[{...imported,id:hostRow("a","one")}],deleteIds:[]}),/legacy_history_not_completed|conversation_host_authoritative/);
 await assert.rejects(service.change(scope,{expectedRevision:1,imports:[],deleteIds:["not-found"]}),/conversation_not_found/);
 assert.equal((await service.change(scope,{expectedRevision:1,imports:[],deleteIds:[hostRow("a","one"),imported.id]})).revision,2);
 const restarted=new ConversationIndex(new OwnedStore(dir,owner),owner,async()=>tasks,async()=>true);
 assert.equal((await restarted.change(scope,{expectedRevision:2,imports:[imported],deleteIds:[]})).revision,2);
 const result=await restarted.list(scope,0,30);assert.equal(result.total,0);assert.deepEqual(result.deletedIds,["local-old",hostRow("a","one")]);assert.equal(tasks.length,1);
});
test("strict input refuses drafts, unverified task identity, open turns; revoked identity cannot read or write",async t=>{
 const {store}=await fixture(t);let valid=true;const service=new ConversationIndex(store,owner,async()=>[],async()=>valid);
 for(const unsafe of [{...imported,inputMessage:"draft"},{...imported,messages:[{...messages[0]!,hostTaskId:"forged"},messages[1]!]}, {...imported,messages:[messages[0]!]}])await assert.rejects(service.change(scope,{expectedRevision:0,imports:[unsafe],deleteIds:[]}));
 valid=false;await assert.rejects(service.list(scope,0,30),/conversation_access_revoked/);await assert.rejects(service.change(scope,{expectedRevision:0,imports:[imported],deleteIds:[]}),/conversation_access_revoked/);
});

test("lineage IDs do not drift when independent roots appear or update and tombstones survive restart",async t=>{
 const {dir,store}=await fixture(t);const tasks=[task("a","same")];const service=new ConversationIndex(store,owner,async()=>tasks,async()=>true);
 const first=await service.list(scope,0,30);assert.equal(first.threads[0]?.id,hostRow("a","same"));
 tasks.push(task("b","same",{updatedAt:"2026-12-25T01:00:00.000Z"}));
 const two=await service.list(scope,0,30);assert.equal(two.total,2);assert.ok(two.threads.every(r=>"conflict" in r&&r.conflict));assert.deepEqual(two.threads.map(r=>r.id).sort(),[hostRow("a","same"),hostRow("b","same")]);
 await service.change(scope,{expectedRevision:0,imports:[],deleteIds:[hostRow("a","same")]});
 tasks[1]={...tasks[1]!,updatedAt:"2026-12-26T01:00:00.000Z"};
 const restarted=new ConversationIndex(new OwnedStore(dir,owner),owner,async()=>tasks,async()=>true);const after=await restarted.list(scope,0,30);assert.deepEqual(after.threads.map(r=>r.id),[hostRow("b","same")]);
 assert.deepEqual(after.deletedIds,[hostRow("a","same")]);
});

test("unproven handoff is restricted, non-deletable and never merged with another history",async t=>{
 const {store}=await fixture(t);const first=task("a","same"),broken=task("b","same",{parentTaskId:first.id,handoffHistoryCount:2,conversation:{messages:[{...messages[0]!,content:"altered"},messages[1]!,{id:"new",role:"user",content:"next"}]}});
 const service=new ConversationIndex(store,owner,async()=>[first,broken],async()=>true);
 const result=await service.list(scope,0,30);assert.equal(result.total,2);
 const row=result.threads.find(t=>t.id===hostRow("b","same"))!;
 assert.ok("identityVerified" in row&&!row.identityVerified);assert.ok(row.restricted);assert.equal(row.messages.length,0);
 await assert.rejects(service.change(scope,{expectedRevision:0,imports:[],deleteIds:[row.id]}),/conversation_lineage_unverified/);
});

test("a proven handoff changes latest task, not canonical lineage identity; summary omits all message bodies",async t=>{
 const {store}=await fixture(t);const first=task("a","same"),next=task("b","same",{parentTaskId:first.id,handoffHistoryCount:2,conversation:{messages:[...messages,{id:"new",role:"user",content:"next"}]},events:[{kind:"receipt",detail:"Continued existing conversation on a newly selected model. Only confirmed chat text and the new user text were carried."}] as FreeChatTask["events"]});
 const tasks=[first],service=new ConversationIndex(store,owner,async()=>tasks,async()=>true);
 const original=await service.list(scope,0,30,true);assert.equal(original.threads[0]?.messages.length,0);assert.equal(original.threads[0]?.messageCount,2);
 tasks.push(next);const after=await service.list(scope,0,30,true);assert.equal(after.total,1);const row=after.threads[0]!;
 assert.equal(row.id,original.threads[0]!.id);assert.ok("taskId" in row&&row.taskId===next.id&&row.identityVerified&&!row.conflict);
 assert.equal(row.messageCount,3);assert.equal(row.messages.length,0);assert.notEqual(original.viewRevision,after.viewRevision);
});

test("legacy content hash matches canonical strict message projection, summary and detail, never protected Host data",async t=>{
 const {store}=await fixture(t);const denied=task("f","restricted",{conversation:{messages:[messages[0]!,{...messages[1]!,meta:{localInvestigation:true}}]} as FreeChatTask["conversation"]});
 const service=new ConversationIndex(store,owner,async()=>[denied],async()=>true);
 const reordered={...imported,messages:messages.map(m=>({content:m.content,role:m.role,id:m.id}))};
 await service.change(scope,{expectedRevision:0,imports:[reordered,{...imported,id:"different",messages:[messages[0]!,{...messages[1]!,content:"changed"}]}],deleteIds:[]});
 const summary=await service.list(scope,0,30,true),detail=await service.list(scope,0,30);
 const a=summary.threads.find(row=>row.id===imported.id)!,b=detail.threads.find(row=>row.id===imported.id)!,other=summary.threads.find(row=>row.id==="different")!;
 assert.ok("contentHash" in a&&"contentHash" in b&&"contentHash" in other);
 assert.equal(a.contentHash,createHash("sha256").update(JSON.stringify(messages)).digest("hex"));assert.equal(a.contentHash,b.contentHash);assert.notEqual(a.contentHash,other.contentHash);assert.deepEqual(a.messages,[]);
 for(const list of [summary,detail]){const row=list.threads.find(value=>value.id===hostRow("f","restricted"))!;assert.equal(row.restricted,true);assert.equal(row.messages.length,0);assert.equal("contentHash" in row,false);}
});
