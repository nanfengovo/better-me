import assert from "node:assert/strict";
import test from "node:test";
import {createServer} from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {
 careerRuntimeBinding,FreeChatTaskSchema,OfflineHtmlPreviewDiscoverySchema,OfflineHtmlPreviewReadResponseSchema,
} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import type {CareerTaskService} from "../src/tasks/service.js";
import {createCareerTaskHandler} from "../src/tasks/http.js";
import {TaskExecutionStreamHub} from "../src/tasks/execution-stream.js";
import {TaskExecutionJournal} from "../src/tasks/execution-journal.js";
import {createOfflineHtmlAuthorMode} from "../src/tasks/offline-html-author-attempt.js";

const ownerId="synthetic-offline-owner";
const access={session:"synthetic-session",valid:async()=>true};
const brief="用虚构数据生成一个当前对话可操作的教学可视化。不读简历，不联网，不调用工具。";
const draft={kind:"offline_html_app",version:"offline-html-app-v1",title:"Synthetic isolated preview",
 html:'<!DOCTYPE html><html><body><h1>Independent sample</h1><script><![CDATA[const NEVER_SERIALIZE_PRIVATE_FIXTURE = 1;]]></script></body></html>'};
const deferred=()=>{let open!:()=>void;const promise=new Promise<void>(resolve=>{open=resolve;});return {promise,open};};
const paramsFor=(turn:number,revision:number)=>new URLSearchParams({turn:String(turn),revision:String(revision)});
async function until(check:()=>Promise<boolean>){
 for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,10));}
 throw Error("synthetic task timeout");
}

test("actual loopback HTTP route + real kernel running task + dedicated synthetic adapter deliver only public static projection",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"bm-offline-html-route-"));
 let offset=0;
 const journal=new TaskExecutionJournal(ownerId,join(dir,"execution-journal"));
 const hub=new TaskExecutionStreamHub({offlineHtmlAuthorDevOwner:ownerId,now:()=>new Date(Date.now()+offset),journal});
 let startRevision:number|undefined;
 const kernel=new AgentTaskKernel({directory:dir,ownerId,onTurnStarted:t=>{startRevision=t.revision;hub.prepareTurn(t.id,t.revision,t);},onTurnSettled:t=>hub.finishTurn(t)});
 const admitted=deferred(),release=deferred();
 let lastFence:{entered:ReturnType<typeof deferred>;release:ReturnType<typeof deferred>}|undefined;
 let recorder:ReturnType<typeof hub.beginTurn>|undefined;
 let providerError:unknown;
 const handler=createCareerTaskHandler({ownerId,service:kernel as unknown as CareerTaskService,
   executionStreams:hub,offlineHtmlAuthorDevEnabled:true,
   readBody:async()=>{throw Error("GET cannot read user body");},
   sendJson:(res,status,data)=>{res.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(data));},
   resolveReasoner:async()=>{throw Error("read cannot invoke model");}});
 const server=createServer((req,res)=>{
   // The production authentication/owner routing precedes createCareerTaskHandler.
   // This isolated loopback fixture supplies synthetic leases; no real account.
   const session=req.headers["x-fixture-session"];
   if(typeof session!=="string"){res.writeHead(401);res.end();return;}
   const path=new URL(req.url!,"http://127.0.0.1").pathname;
   let validityChecks=0;
   void handler(req,res,path,{session,valid:async()=>{
     if(req.headers["x-fixture-hold-fence"]==="1"&&++validityChecks===5&&lastFence){
       const fence=lastFence;fence.entered.open();await fence.release.promise;
     }
     return req.headers["x-fixture-revoked"]!=="1";
   }}).catch(()=>{res.writeHead(500);res.end();});
 });
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 try{
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"offline-html-qa",rootScopeKey:"offline-html-qa:session:synthetic",
     objective:"Synthetic isolated presentation",idempotencyKey:"offline-static-qa",consent:true,
     runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content:brief}]}},access));
   const run=kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,
     runtimeBinding:task.runtimeBinding,consent:true},{
     runtimeFingerprint:"synthetic-offline-author",supportsChatPlanning:false,
     reasoner:async()=>{
       try{
         const running=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
         assert.equal(running.status,"running");
         assert.ok(running.revision>(startRevision??0),"actual billing/usage persists a new revision inside the same task turn");
         const mode=createOfflineHtmlAuthorMode(running,{localDevOptIn:true,runtimeCapability:"dedicated-static-preview"});
         assert.ok(mode,"actual source-free running task should admit dedicated mode");
         recorder=hub.beginTurn(task.id,{previewLease:access,offlineHtmlAuthor:mode});
         assert.equal(await recorder.admitOfflineHtmlDraft(JSON.stringify(draft)),true,`startRevision=${startRevision}, runningRevision=${running.revision}, runningTurn=${running.turn}`);
         assert.equal(await recorder.admitOfflineHtmlDraft(JSON.stringify(draft)),false,"one draft budget");
       }catch(error){providerError=error;}
       finally{admitted.open();}
       await release.promise;
       // Dedicated author channel never returns the raw draft as reasoner prose.
       return JSON.stringify({kind:"reply",content:"Synthetic task completed."});
     },
   },access);
   let timeout:ReturnType<typeof setTimeout>|undefined;
   try{await Promise.race([admitted.promise,new Promise<void>((_,reject)=>{timeout=setTimeout(()=>reject(Error("synthetic adapter did not start")),15000);timeout.unref();})]);}
   finally{if(timeout)clearTimeout(timeout);}
   assert.ifError(providerError);
   const running=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
   const address=server.address();assert.ok(address&&typeof address!=="string");
   const route="http://127.0.0.1:"+address.port+"/api/v1/agent/tasks/"+task.id+"/offline-html-preview";
   const q=paramsFor(running.turn,running.revision);
   const headers={origin:"http://localhost:5173","x-betterme-local-offline-html":"dev","x-fixture-session":access.session};
   async function get(query:URLSearchParams=q,override:Record<string,string|null>={}){
     const h=new Headers(headers);for(const [k,v] of Object.entries(override)){if(v===null)h.delete(k);else h.set(k,v);}
     const response=await fetch(route+"?"+query,{headers:h,signal:AbortSignal.timeout(5000)});
     const body=await response.text();
     assert.doesNotMatch(body,/NEVER_SERIALIZE_PRIVATE_FIXTURE|<script|initialStateJson/u);
     return {response,body:body?JSON.parse(body):null};
   }
   assert.equal((await get(paramsFor(running.turn,startRevision!))).response.status,404,"old run-start revision cannot read current projection");
   const discovered=await get();assert.equal(discovered.response.status,200);
   assert.match(discovered.response.headers.get("cache-control")??"",/no-store/);
   assert.equal(discovered.response.headers.get("x-content-type-options"),"nosniff");
   const {identity}=OfflineHtmlPreviewDiscoverySchema.parse(discovered.body);
   assert.equal(identity.ownerId,ownerId);assert.equal(identity.scopeKey,running.rootScopeKey);assert.equal(identity.taskId,task.id);
   assert.equal(identity.turn,running.turn);assert.equal(identity.revision,running.revision);
   assert.ok(!("block" in discovered.body));
   async function readReady(session:string){
     const signal=AbortSignal.timeout(5000);
     const response=await fetch(route.replace(/offline-html-preview$/,"stream"),{headers:{"x-fixture-session":session},signal});
     assert.equal(response.status,200);
     const reader=response.body!.getReader();let data="";
     try{
       while(!data.includes('"type":"offline_html_preview"')){
         const frame=await reader.read();if(frame.done)throw Error("live stream ended before readiness");
         data+=new TextDecoder().decode(frame.value);
       }
       assert.doesNotMatch(data,/NEVER_SERIALIZE_PRIVATE_FIXTURE|<script|initialStateJson/u);
       return JSON.parse(data.split("\n").find(line=>line.startsWith("data: ")&&line.includes('"type":"offline_html_preview"'))!.slice(6));
     }finally{await reader.cancel();}
   }
   assert.deepEqual((await readReady(access.session)).identity,identity,"authenticated same-session SSE readiness");
   assert.equal((await readReady("other")).identity,undefined,"different-session SSE carries no identity");
   assert.equal(journal.restore(task.id)?.events.some(e=>e.type==="offline_html_preview"),false,"readiness is never persisted to the journal");
   for(const key of ["attemptId","artifactId","codeHash","previewHash"] as const)q.set(key,identity[key]);
   const exact=await get();assert.equal(exact.response.status,200);
   const projection=OfflineHtmlPreviewReadResponseSchema.parse(exact.body);
   assert.deepEqual(projection.authority,identity);
   assert.equal(Object.hasOwn(projection.block.artifact,"html"),false);
   assert.equal(projection.block.receipt.execution,"blocked_pending_isolation");
   assert.equal((await get(q,{"x-fixture-session":"other"})).response.status,404);
   assert.equal((await get(q,{"x-fixture-revoked":"1"})).response.status,403);
   assert.equal((await get(q,{"x-betterme-local-offline-html":null})).response.status,404);
   assert.equal((await get(q,{origin:"https://preview.example.invalid"})).response.status,404);
   assert.equal((await get(q,{"x-forwarded-for":"192.0.2.1"})).response.status,404);
   const wrongAttempt=new URLSearchParams(q);wrongAttempt.set("attemptId","stale-attempt");assert.equal((await get(wrongAttempt)).response.status,404);
   const mismatch=new URLSearchParams(q);mismatch.set("previewHash","0".repeat(64));assert.equal((await get(mismatch)).response.status,404);
   mismatch.delete("previewHash");assert.equal((await get(mismatch)).response.status,400);
   const duplicate=new URLSearchParams(q);duplicate.append("turn","1");assert.equal((await get(duplicate)).response.status,400);
   assert.doesNotMatch(JSON.stringify(hub.replay(task.id)),/NEVER_SERIALIZE_PRIVATE_FIXTURE|offline_html_app/u);
   assert.doesNotMatch(JSON.stringify(running),/NEVER_SERIALIZE_PRIVATE_FIXTURE/u);
   // Deliberately suspend the LAST request lease check after exact read.
   const holdFence=async()=>{
     lastFence={entered:deferred(),release:deferred()};
     const pending=get(q,{"x-fixture-hold-fence":"1"});
     const fence=lastFence;
     await Promise.race([fence.entered.promise,pending.then(()=>{throw Error("last validity fence not reached");})]);
     return {pending,fence};
   };
   const retry=await holdFence();
   const replacementMode=createOfflineHtmlAuthorMode(running,{localDevOptIn:true,runtimeCapability:"dedicated-static-preview"});assert.ok(replacementMode);
   const replacement=hub.beginTurn(task.id,{previewLease:access,offlineHtmlAuthor:replacementMode});
   assert.equal(await replacement.admitOfflineHtmlDraft(JSON.stringify(draft)),true);
   retry.fence.release.open();
   assert.equal((await retry.pending).response.status,404,"old clone cannot escape after retry during last await");
   const fresh=OfflineHtmlPreviewDiscoverySchema.parse((await get(paramsFor(running.turn,running.revision))).body).identity;
   for(const key of ["attemptId","artifactId","codeHash","previewHash"] as const)q.set(key,fresh[key]);
   const expiry=await holdFence();offset=31_000;expiry.fence.release.open();
   assert.equal((await expiry.pending).response.status,404,"expired clone cannot escape after last await");
   offset=0;assert.equal(await replacement.admitOfflineHtmlDraft(JSON.stringify(draft)),false,"expired attempt cannot revive");
   const final=hub.beginTurn(task.id,{previewLease:access,offlineHtmlAuthor:replacementMode});
   assert.equal(await final.admitOfflineHtmlDraft(JSON.stringify(draft)),true);
   const last=OfflineHtmlPreviewDiscoverySchema.parse((await get(paramsFor(running.turn,running.revision))).body).identity;
   for(const key of ["attemptId","artifactId","codeHash","previewHash"] as const)q.set(key,last[key]);
   const finish=await holdFence();
   release.open();await run;await until(async()=> (await kernel.readTask(task.id)).status!=="running");
   finish.fence.release.open();
   assert.equal((await finish.pending).response.status,404,"terminal clone cannot escape after last await");
   const done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
   assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);
   assert.doesNotMatch(JSON.stringify(done),/NEVER_SERIALIZE_PRIVATE_FIXTURE|offline_html_app/u);
   assert.equal((await get()).response.status,404,"terminal receipt never grants historical preview");
 }finally{lastFence?.release.open();release.open();await kernel.close();hub.close();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(dir,{recursive:true,force:true});}
});
test("unbranded/raw mode, disabled hub, superseded attempt and original lease loss never authorize static preview",async()=>{
 const task= {id:"ct_"+"b".repeat(32),ownerId,rootScopeKey:"root",kind:"free_chat",status:"running",turn:1,revision:2,
    conversation:{messages:[{role:"user",content:brief}]}} as unknown as import("@better-me/agent-contracts").FreeChatTask;
 const mode=createOfflineHtmlAuthorMode(task,{localDevOptIn:true,runtimeCapability:"dedicated-static-preview"});assert.ok(mode);
 const disabled=new TaskExecutionStreamHub();
 disabled.prepareTurn(task.id,task.revision,task);assert.equal(await disabled.beginTurn(task.id,{previewLease:access,offlineHtmlAuthor:mode}).admitOfflineHtmlDraft(JSON.stringify(draft)),false);disabled.close();
 const hub=new TaskExecutionStreamHub({offlineHtmlAuthorDevOwner:ownerId});
 try{
  hub.prepareTurn(task.id,task.revision,task);
  const forged={kind:"offline_html_author_v1",task,localDevOptIn:true} as unknown as NonNullable<typeof mode>;
  assert.equal(await hub.beginTurn(task.id,{previewLease:access,offlineHtmlAuthor:forged}).admitOfflineHtmlDraft(JSON.stringify(draft)),false);
  const otherTurn=createOfflineHtmlAuthorMode({...task,turn:task.turn+1,revision:task.revision+1},{localDevOptIn:true,runtimeCapability:"dedicated-static-preview"});assert.ok(otherTurn);
  assert.equal(await hub.beginTurn(task.id,{previewLease:access,offlineHtmlAuthor:otherTurn}).admitOfflineHtmlDraft(JSON.stringify(draft)),false,"different task turn cannot borrow a live run");
  const bad=hub.beginTurn(task.id,{previewLease:access,offlineHtmlAuthor:mode});
  assert.equal(await bad.admitOfflineHtmlDraft("x".repeat(100*1024)),false);
  assert.equal(await bad.admitOfflineHtmlDraft(JSON.stringify(draft)),false,"oversize wire consumes attempt without retry");
  const lease={session:access.session,valid:async()=>true};const a=hub.beginTurn(task.id,{previewLease:lease,offlineHtmlAuthor:mode});
  assert.equal(await a.admitOfflineHtmlDraft(JSON.stringify(draft)),true);
  const publicReady=hub.replay(task.id).events.filter(e=>e.type==="offline_html_preview");
  assert.equal(publicReady.at(-1)?.status,"ready");
  assert.equal(publicReady.at(-1)?.identity,undefined,"public replay cannot disclose volatile identity");
  assert.equal(hub.publish(task.id,{type:"offline_html_preview",status:"ready"}),undefined,"generic event producer cannot forge readiness");
  const key={taskId:task.id,turn:task.turn,revision:task.revision};
  const admitted=await hub.readOfflineHtmlPreview(key,access.session);assert.ok(admitted);
  const previous={...key,attemptId:admitted.authority.attemptId,artifactId:admitted.authority.artifactId,
   codeHash:admitted.authority.codeHash,previewHash:admitted.authority.previewHash};
  const b=hub.beginTurn(task.id,{previewLease:lease,offlineHtmlAuthor:mode});
  assert.equal(await hub.readOfflineHtmlPreview(key,access.session),undefined);
  assert.equal(hub.replay(task.id).events.filter(e=>e.type==="offline_html_preview").at(-1)?.status,"revoked");
  assert.equal(await a.admitOfflineHtmlDraft(JSON.stringify(draft)),false);
  assert.equal(await b.admitOfflineHtmlDraft(JSON.stringify(draft)),true);
  assert.equal(await hub.readOfflineHtmlPreview(previous,access.session),undefined,"superseded exact attempt/hash cannot read replacement");
  hub.invalidateSession(lease.session);
  assert.equal(await hub.readOfflineHtmlPreview(key,access.session),undefined);
  assert.equal(await b.admitOfflineHtmlDraft(JSON.stringify(draft)),false);
 }finally{hub.close();}
});
