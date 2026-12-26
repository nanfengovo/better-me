import assert from "node:assert/strict";
import test from "node:test";
import type http from "node:http";
import {createUnderstandingHandler} from "../src/understanding/http.js";
import type {ProjectUnderstandingService} from "../src/understanding/service.js";
import {NativeLocalTools} from "../src/native-tools/native-local-tools.js";
import {RuntimeRegistry,BUILTIN_RUNTIME_DEFINITIONS} from "../src/runtime/registry.js";
import {nativeFrames} from "./fixtures/native-process.js";
import {NativeToolError,type NativeProcessInput,type NativeProcessRunner} from "../src/native-tools/process.js";
import {ISOLATED_OLLAMA_ORIGIN,type NativeLocalRelayPlan} from "../src/native-tools/local-ollama-relay.js";
const model="gemma4:e2b-it-qat",digest="a".repeat(64),fingerprint="b".repeat(64),leaseId="11111111-1111-4111-8111-111111111111",session={session:"fixture-owner-session",valid:async()=>true};
const target={kind:"native-local" as const,executorId:"codex" as const,leaseId,model};
function fixture(){
 const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(d=>({...d,command:process.execPath,fallbackCommands:[]}))});
 let starts=0,closes=0,verify=false,relayFailure=false;const calls:Array<NativeProcessInput&{localRelay?:NativeLocalRelayPlan}>=[];
 const runner:NativeProcessRunner={
  isolation:async()=>true,
  async run(input){
   const actual=input as NativeProcessInput&{localRelay?:NativeLocalRelayPlan};calls.push(actual);
   if(relayFailure&&actual.localRelay){actual.localRelay.failure={code:"local_relay_invalid_request",status:422};throw new NativeToolError("native_provider_error",502);}
   if(verify&&actual.localRelay)actual.localRelay.receipt={adapter:"codex-ollama-responses-relay-v1",providerModelVerified:true,model,digest,fingerprint,appliedOutputTokens:4096,finishReason:"stop",timing:{inputTokens:12,outputTokens:3}};
   const text=nativeFrames("codex","285");input.onOutput?.(text);return text;
  }
 };
 const service=new NativeLocalTools({ownerId:"fixture-owner",registry,enabled:true,runner,fixture:{
  listModels:async()=>[{model,digest}],
  start:async(input)=>{
   assert.equal(input.owner.ownerId,"fixture-owner");assert.equal(input.owner.sessionId,session.session);assert.equal(input.model,model);assert.equal(input.expectedDigest,digest);assert.equal(input.consent,true);starts++;
   const controller=new AbortController();
   return {id:leaseId,model,expiresAt:Date.now()+60_000,async acquire(owner,requested){assert.equal(owner.ownerId,"fixture-owner");assert.equal(requested,model);return {pin:{model,digest,fingerprint,origin:ISOLATED_OLLAMA_ORIGIN},signal:controller.signal,release(){}};},async close(){controller.abort();closes++;}};
  }
 }});
 return {service,ready:()=>registry.discoverExecutables(),calls,starts:()=>starts,closes:()=>closes,verify:()=>{verify=true;},failRelay:()=>{relayFailure=true;}};
}
test("native-local session requires explicit selected digest, no cloud slot or credential",async()=>{
 const f=fixture();await f.ready();
 try{
  assert.deepEqual(await f.service.status(session),{available:true,models:[{model,digest}]});
  await assert.rejects(f.service.start({model,expectedDigest:"c".repeat(64),consent:true},session),/native_local_model_changed/);
  await assert.rejects(f.service.start({model,expectedDigest:digest,consent:false} as unknown as {model:string;expectedDigest:string;consent:true},session),/native_local_invalid_selection/);
  assert.equal(f.starts(),0);await f.service.start({model,expectedDigest:digest,consent:true},session);assert.equal(f.starts(),1);
  await assert.rejects(f.service.start({model,expectedDigest:"c".repeat(64),consent:true},session),/native_local_model_changed/);
  const other={session:"foreign",valid:async()=>true};
  assert.equal((await f.service.status(other)).lease,undefined);
  await assert.rejects(f.service.start({model,expectedDigest:digest,consent:true},other),/isolated_ollama_busy/);
  await assert.rejects(f.service.dispatch(target,other,"synthetic",new AbortController().signal),/native_local_binding_changed/);
  await f.service.stop(other);assert.equal(f.closes(),0);
  await f.service.stop(session);assert.equal(f.closes(),1);assert.equal(f.calls.length,0);
 }finally{await f.service.close();}
});
test("CLI terminal alone never passes native-local, independently verified daemon receipt required",async()=>{
 const f=fixture();await f.ready();await f.service.start({model,expectedDigest:digest,consent:true},session);
 try{
  await assert.rejects(f.service.dispatch(target,session,"synthetic",new AbortController().signal),/native_local_relay_unverified/);
  assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0]!.hosts,[]);const plan=f.calls[0]!.localRelay;assert.ok(plan);assert.equal(f.calls[0]!.environment?.BETTERME_NATIVE_API_KEY,plan.nonce);
  assert.equal(plan.model,model);assert.equal(plan.pin.origin,ISOLATED_OLLAMA_ORIGIN);
  f.verify();const result=await f.service.dispatch(target,session,"synthetic",new AbortController().signal);
  assert.equal(result.text,"285");assert.equal(result.relayReceipt.providerModelVerified,true);assert.equal(result.relayReceipt.model,model);assert.equal(result.finishReason,"stop");
  assert.equal(f.calls.length,2);
  await f.service.invalidateSession(session.session);await assert.rejects(f.service.dispatch(target,session,"synthetic",new AbortController().signal),/native_local_binding_changed/);
 }finally{await f.service.close();}
});

test("real understanding HTTP route binds explicit owner session, rejects fake keys and hosted unavailable start",async()=>{
 const f=fixture();await f.ready();
 let requestBody:unknown,response:{status:number;body:unknown}|undefined;
 const prefix="/api/v1/agent/understanding/native-local";
 const options={service:{} as ProjectUnderstandingService,registry:{} as RuntimeRegistry,ensureRuntimeScan:async()=>{},readBody:async()=>requestBody,sendJson:(_res:http.ServerResponse,status:number,body:unknown)=>{response={status,body};}};
 const handler=createUnderstandingHandler({...options,nativeLocalTools:f.service});
 const hosted=createUnderstandingHandler(options);
 const request=async(method:string,suffix="",body?:unknown,owner:typeof session|undefined=session,fn=handler)=>{
  requestBody=body;response=undefined;
  const handled=await fn({method} as http.IncomingMessage,{setHeader(){}} as unknown as http.ServerResponse,prefix+suffix,owner);
  assert.equal(handled,true);assert.ok(response);return response as {status:number;body:any};
 };
 try{
  assert.deepEqual(await request("GET"),{status:200,body:{available:true,models:[{model,digest}]}});
  assert.deepEqual(await request("GET","",undefined,session,hosted),{status:200,body:{available:false,models:[]}});
  assert.equal((await request("POST","/start",{model,expectedDigest:digest,consent:true},session,hosted)).status,503);
  assert.equal((await request("POST","/start",{model,expectedDigest:digest,consent:true,apiKey:"fake"})).status,400);
  assert.equal((await request("POST","/start",{model,expectedDigest:digest,consent:false})).status,400);
  assert.equal(f.starts(),0);
  const started=await request("POST","/start",{model,expectedDigest:digest,consent:true});assert.equal(started.status,200);assert.equal(started.body.lease.id,leaseId);
  const foreign={session:"foreign",valid:async()=>true};
  assert.equal((await request("GET","",undefined,foreign)).body.lease,undefined);
  assert.equal((await request("POST","/start",{model,expectedDigest:digest,consent:true},foreign)).status,409);
  assert.equal((await request("DELETE","",undefined,foreign)).status,200);assert.equal(f.closes(),0);
  assert.equal((await request("DELETE")).status,200);assert.equal(f.closes(),1);assert.equal(f.calls.length,0);
 }finally{await f.service.close();}
});

test("trusted authenticated relay rejection survives CLI wrapper and observation failures are finite",async()=>{
 const f=fixture();await f.ready();await f.service.start({model,expectedDigest:digest,consent:true},session);
 try{
  f.verify();await assert.rejects(f.service.dispatch(target,session,"synthetic",new AbortController().signal,()=>{throw new Error("fixture arbitrary callback secret");}),/native_local_progress_observation_failed/);
  f.failRelay();await assert.rejects(f.service.dispatch(target,session,"synthetic",new AbortController().signal),/local_relay_invalid_request/);assert.equal(f.calls.length,2);
 }finally{await f.service.close();}
});
