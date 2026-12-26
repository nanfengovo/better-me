import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp,readFile,rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentExecutionEventSchema,BMUI_GRAMMAR_VERSION,BMUI_CATALOG_VERSION,type AgentExecutionEvent,type TaskAgUiProjection } from "@better-me/agent-contracts";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";
import { TaskExecutionJournal } from "../src/tasks/execution-journal.js";
import { attachAgUiObservation } from "../src/tasks/ag-ui-stream.js";

const taskId="synthetic-bmui-task";
const mode={source:"model-presentation",sourceFree:true,grammarVersion:BMUI_GRAMMAR_VERSION,catalogVersion:BMUI_CATALOG_VERSION} as const;
const validLease={session:"origin",valid:async()=>true};
const prefix='\x60\x60\x60bmui-view\n<Stack key="root"><Heading text="author-only-🌱"/>';
const suffix='</Stack>\n\x60\x60\x60\n';
const full=prefix+suffix;
const authorFrames=(hub:TaskExecutionStreamHub)=>hub.replay(taskId).events.filter(event=>event.type==="bmui_static_preview");
const begin=(hub:TaskExecutionStreamHub,lease=validLease)=>hub.beginTurn(taskId,{authorPresentation:mode,previewLease:lease});

test("explicit dedicated author adapter and managed turn + lease are required; generic wire and generic publish cannot produce static preview",async()=>{
 const hub=new TaskExecutionStreamHub();
 try{
  const unmanaged=begin(hub);
  assert.equal(await unmanaged.observeAuthorPresentation(full),false);
  hub.prepareTurn(taskId,1);
  assert.equal(await hub.beginTurn(taskId,{previewLease:validLease}).observeAuthorPresentation(full),false);
  assert.equal(await hub.beginTurn(taskId,{authorPresentation:mode}).observeAuthorPresentation(full),false);
  assert.equal(await hub.beginTurn(taskId,{previewLease:validLease,authorPresentation:{...mode,sourceFree:false} as never}).observeAuthorPresentation(full),false);
  const active=begin(hub);
  active.observeReplyWire(full);
  active.textDelta(full);
  active.thoughtDelta(full);
  assert.equal(authorFrames(hub).length,0);
  assert.equal(await active.observeAuthorPresentation(prefix),true);
  const ev=authorFrames(hub)[0]!;
  assert.equal(ev.status,"preview");
  assert.equal(ev.projection,undefined,"ordinary hub replay is metadata only");
  const {seq:_seq,taskId:_task,timestamp:_time,...payload}=ev;
  assert.equal(hub.publish(taskId,payload),undefined);
 }finally{hub.close();}
});

test("exact final model wire is lexical reconciliation only; mismatches, truncation, retries, failures and task terminals retract",async()=>{
 const hub=new TaskExecutionStreamHub();
 try{
  hub.prepareTurn(taskId,4);
  const rec=begin(hub);
  const split=prefix.indexOf("🌱")+1;
  await rec.observeAuthorPresentation(prefix.slice(0,split));await rec.observeAuthorPresentation(prefix.slice(split));
  await rec.observeAuthorPresentation(suffix);
  assert.equal(await rec.finishAuthorPresentation(full),true);
  const sealed=authorFrames(hub).at(-1)!;
  assert.equal(sealed.status,"sealed");assert.equal(sealed.turnRevision,4);
  assert.equal(await rec.observeAuthorPresentation("late"),false);
  rec.complete();
  const withdrawn=authorFrames(hub).at(-1)!;
  assert.equal(withdrawn.status,"revoked");assert.equal(withdrawn.reason,"model_finished");
  assert.equal(withdrawn.attemptId,sealed.attemptId);assert.equal(withdrawn.unitRevision,sealed.unitRevision+1);
  const retry=begin(hub);
  await retry.observeAuthorPresentation(full);
  assert.equal(await retry.finishAuthorPresentation(full+"different"),false);
  assert.equal(authorFrames(hub).at(-1)?.reason,"final_mismatch");
  const truncated=begin(hub);await truncated.observeAuthorPresentation(prefix);
  assert.equal(await truncated.finishAuthorPresentation(prefix),false);
  assert.equal(authorFrames(hub).at(-1)?.status,"degraded");
  const stale=begin(hub);await stale.observeAuthorPresentation(prefix);
  const current=begin(hub);assert.equal(authorFrames(hub).at(-1)?.reason,"superseded");
  assert.equal(await stale.observeAuthorPresentation(suffix),false);assert.equal(await stale.finishAuthorPresentation(full),false);
  await current.observeAuthorPresentation(full);
  current.fail("fixture","synthetic");
  assert.equal(authorFrames(hub).at(-1)?.reason,"provider_error");
  const taskTerminal=begin(hub);await taskTerminal.observeAuthorPresentation(full);
  hub.finishTurn({id:taskId,revision:5,status:"completed"});
  assert.equal(authorFrames(hub).at(-1)?.reason,"task_finished");
  assert.equal(await taskTerminal.observeAuthorPresentation(full),false);
 }finally{hub.close();}
});

test("lease check is re-evaluated per fragment; delayed old lease result cannot publish after a new attempt",async()=>{
 const hub=new TaskExecutionStreamHub();
 try{
  hub.prepareTurn(taskId,1);
  let release!: (value:boolean)=>void;
  const old=begin(hub,{session:"origin",valid:()=>new Promise(resolve=>{release=resolve;})});
  const waiting=old.observeAuthorPresentation(prefix);
  const fresh=begin(hub);
  release(true);
  assert.equal(await waiting,false);
  assert.equal(authorFrames(hub).length,0);
  await fresh.observeAuthorPresentation(prefix);
  hub.invalidateSession("origin");
  assert.equal(authorFrames(hub).at(-1)?.reason,"lease_invalid");
  assert.equal(await fresh.observeAuthorPresentation(suffix),false);
  let valid=true;
  const lost=begin(hub,{session:"other",valid:async()=>valid});
  await lost.observeAuthorPresentation(prefix);valid=false;
  assert.equal(await lost.observeAuthorPresentation(suffix),false);
  assert.equal(authorFrames(hub).at(-1)?.reason,"lease_invalid");
 }finally{hub.close();}
});

const frames=(raw:string)=>raw.split("\n").filter(line=>line.startsWith("data: ")).map(line=>JSON.parse(line.slice(6)) as Record<string,unknown>);
async function readUntil(res:Response,predicate:(events:Record<string,unknown>[])=>boolean){
 const reader=res.body!.getReader(),decoder=new TextDecoder();
 let text="";
 try{
  for(;;){
   const chunk=await reader.read();
   if(chunk.done)return text;
   text+=decoder.decode(chunk.value,{stream:true});
   if(predicate(frames(text)))return text;
  }
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
const hasStatus=(status:string)=>(events:Record<string,unknown>[])=>events.some(event=>event.type==="bmui_static_preview"&&event.status===status);

test("real owner-scoped execution SSE delivers only newest static projection to current origin session; AG-UI remains metadata-only and revoked replay has no content",async t=>{
 const directory=await mkdtemp(join(tmpdir(),"bmui-author-sse-"));
 const journal=new TaskExecutionJournal("owner-a",directory);
 const hub=new TaskExecutionStreamHub({journal});
 const unrelated=new TaskExecutionStreamHub();
 let running=true,originValid=true,leaseReads=0;
 const state:TaskAgUiProjection={taskId,status:"running",revision:1,cursor:0,action:null,usage:{modelCalls:0,toolCalls:0,activeMs:0}};
 const server=http.createServer((req,res)=>{
  const session=req.headers["x-fixture-session"];
  const owner=req.headers["x-fixture-owner"];
  const leaseCheck=async()=>{leaseReads++;return session==="alternate"||(session==="origin"&&originValid);};
  // This mirrors the production task route's authenticated per-owner hub
  // and lease check; fixtures are not actual account credentials.
  if(owner!=="owner-a"||typeof session!=="string"){res.writeHead(403).end();return;}
  if(req.url==="/engine-reconnect"){
   hub.attachSse({taskId,res,taskRunning:running,afterSeq:0,session,isValidLease:leaseCheck});
   return;
  }
  void leaseCheck().then(valid=>{
   if(!valid){res.writeHead(403).end();return;}
   if(req.url==="/ag-ui"){
    const read=()=>({state:{...state},events:[]});
    void attachAgUiObservation({res,first:read(),read,isValidLease:leaseCheck,replySource:hub});
   }else hub.attachSse({taskId,res,taskRunning:running,afterSeq:0,session,isValidLease:leaseCheck});
  });
 });
 t.after(async()=>{
  hub.close();unrelated.close();server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  await rm(directory,{recursive:true,force:true});
 });
 server.listen(0,"127.0.0.1");await once(server,"listening");
 const address=server.address();assert.ok(address&&typeof address==="object");
 const base="http://127.0.0.1:"+address.port;
 const request=(session:string,path="/stream",owner="owner-a")=>fetch(base+path,{headers:{"x-fixture-session":session,"x-fixture-owner":owner},signal:AbortSignal.timeout(6000)});
 hub.prepareTurn(taskId,1);
 const rec=begin(hub,{session:"origin",valid:async()=>originValid});
 await rec.observeAuthorPresentation(prefix);
 const current=authorFrames(hub).at(-1)!;
 const first=await readUntil(await request("origin"),hasStatus("preview"));
 assert.match(first,/author-only-🌱/);assert.match(first,/"projection":/);assert.equal(running,true);
 assert.equal(leaseReads,2,"route and current preview reconnect rechecked lease");
 const other=await readUntil(await request("alternate"),hasStatus("preview"));
 assert.doesNotMatch(other,/author-only|"projection":/);assert.match(other,/"projectionDigest":/);
 assert.equal((await request("origin","/stream","owner-b")).status,403);
 assert.equal(unrelated.replay(taskId).events.length,0);
 const ag=await readUntil(await request("origin","/ag-ui"),events=>events.some(e=>e.name==="betterme.reply.author_progress"));
 assert.doesNotMatch(ag,/author-only|"projection":/);assert.match(ag,/betterme.reply.author_progress/);
 await rec.observeAuthorPresentation('<Metric label="metric" value="2"/>'+suffix);
 const sealed=authorFrames(hub).at(-1)!;
 const resumed=await readUntil(await request("origin"),hasStatus("sealed"));
 const events=frames(resumed).filter(e=>e.type==="bmui_static_preview");
 assert.equal(events.find(e=>e.unitRevision===current.unitRevision)?.projection,undefined);
 assert.equal(events.find(e=>e.unitRevision===sealed.unitRevision)?.status,"sealed");
 assert.ok(events.find(e=>e.unitRevision===sealed.unitRevision)?.projection);
 assert.equal(await rec.finishAuthorPresentation(prefix+'<Metric label="metric" value="2"/>'+suffix),true);
 // The authenticated route can observe a durable terminal snapshot just before
 // the hub receives finishTurn; the transient preview must already be hidden.
 running=false;
 assert.doesNotMatch(await (await request("origin")).text(),/author-only|"projection":/);
 running=true;
 originValid=false;
 assert.equal((await request("origin","/engine-reconnect")).status,403);
 hub.invalidateSession("origin");
 assert.equal((await request("origin")).status,403);
 originValid=true;
 const reconnected=await readUntil(await request("origin"),hasStatus("revoked"));
 assert.doesNotMatch(reconnected,/author-only|"projection":/);
 rec.complete();running=false;state.status="completed";state.revision++;
 hub.finishTurn({id:taskId,revision:2,status:"completed"});
 const terminal=await (await request("origin")).text();
 assert.doesNotMatch(terminal,/author-only|"projection":/);
 assert.ok(frames(terminal).some(e=>e.status==="revoked"));
 assert.equal(journal.restore(taskId)?.events.some(e=>e.type==="bmui_static_preview"),false);
 const db=await readFile(join(directory,"events.sqlite"));
 assert.equal(db.includes(Buffer.from("author-only")),false);
});

test("static event contract rejects executable controls, draw/state and fabricated projection states",async()=>{
 const hub=new TaskExecutionStreamHub();try{
  hub.prepareTurn(taskId,1);const rec=begin(hub);await rec.observeAuthorPresentation(prefix);
  const event=authorFrames(hub)[0]! as Extract<AgentExecutionEvent,{type:"bmui_static_preview"}>;
  for(const projection of [
   {state:null,view:{root:"btn",nodes:[{id:"btn",kind:"button",label:"unsafe"}]},draw:[]},
   {state:{x:1},view:{root:"txt",nodes:[{id:"txt",kind:"text",text:"safe",variant:"body"}]},draw:[]},
  ]){
   assert.equal(AgentExecutionEventSchema.safeParse({...event,projection}).success,false);
  }
  assert.equal(AgentExecutionEventSchema.safeParse({...event,status:"revoked"}).success,false);
 }finally{hub.close();}
});
