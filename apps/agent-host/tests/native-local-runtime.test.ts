import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {careerRuntimeBinding,FreeChatTaskSchema,NativeLocalRuntimeSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {createCareerTaskRuntimeResolver} from "../src/tasks/runtime.js";
import {NativeAccountTools} from "../src/native-tools/service.js";
import {NativeLocalTools} from "../src/native-tools/native-local-tools.js";
import {RuntimeRegistry,BUILTIN_RUNTIME_DEFINITIONS} from "../src/runtime/registry.js";
import {NativeToolError,type NativeProcessInput,type NativeProcessRunner} from "../src/native-tools/process.js";
import type {AgentRouting} from "../src/routing/service.js";
import {ISOLATED_OLLAMA_ORIGIN,type NativeLocalRelayPlan} from "../src/native-tools/local-ollama-relay.js";
import {nativeFrames} from "./fixtures/native-process.js";
import {providerObservation} from "../src/tasks/provider-observation.js";
import {nativeDispatchIdentity} from "../src/native-tools/dispatch-observation.js";
const model="gemma4:e2b-it-qat",digest="a".repeat(64),fingerprint="b".repeat(64),leaseId="11111111-1111-4111-8111-111111111111",session={session:"fixture-native-local",valid:async()=>true};
const runtime=NativeLocalRuntimeSchema.parse({kind:"native-local",executorId:"codex",leaseId,model});
test("native-local contract no account/key/effort/endpoint or cloud-tag fallback",()=>{
 assert.equal(careerRuntimeBinding(runtime).id,`native-local:codex:${model}`);assert.equal(careerRuntimeBinding(runtime).location,"unknown");
 for(const extra of [{apiKey:"fixture"},{runtimeId:"codex"},{endpoint:"http://other"},{effort:"high"},{executorId:"antigravity"},{model:"gemma4:31b-cloud"}])assert.equal(NativeLocalRuntimeSchema.safeParse({...runtime,...extra}).success,false);
 assert.equal(NativeLocalRuntimeSchema.safeParse({...runtime,executorId:"os-agent"}).success,true);
});
test("real Host kernel natural source-free task goes through native-local only and refuses external source demand",async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-local-runtime-"));
 const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(d=>({...d,command:process.execPath,fallbackCommands:[]}))});await registry.discoverExecutables();
 let calls=0,closes=0,failWire=false;
 const runner:NativeProcessRunner={isolation:async()=>true,async run(input:NativeProcessInput){
  const plan=(input as NativeProcessInput&{localRelay?:NativeLocalRelayPlan}).localRelay;assert.ok(plan);assert.deepEqual(input.hosts,[]);assert.equal(plan.model,model);assert.ok(input.stdin?.includes("fictional"));
  calls++;if(failWire){plan.failure={code:"local_relay_invalid_stream",status:502};throw new NativeToolError("native_provider_error",502);}
  plan.receipt={adapter:"codex-ollama-responses-relay-v1",providerModelVerified:true,model,digest,fingerprint,appliedOutputTokens:4096,finishReason:"stop",timing:{inputTokens:30,outputTokens:6}};
  const output=nativeFrames("codex",'{"kind":"reply","content":"A concise fictional explanation."}');input.onOutput?.(output);return output;
 }};
 const localTools=new NativeLocalTools({ownerId:"fixture-native-local",registry,enabled:true,runner,fixture:{
  listModels:async()=>[{model,digest}],start:async()=>{const controller=new AbortController();return {id:leaseId,model,expiresAt:Date.now()+60_000,async acquire(){return {pin:{model,digest,fingerprint,origin:ISOLATED_OLLAMA_ORIGIN},signal:controller.signal,release(){}};},async close(){closes++;controller.abort();}};}
 }});
 const native=new NativeAccountTools({directory:path.join(root,"native"),registry,runner,localTools});
 const kernel=new AgentTaskKernel({directory:path.join(root,"tasks"),ownerId:"fixture-native-local"});
 const resolve=createCareerTaskRuntimeResolver({nativeTools:native,routing:{policy:async()=>{throw new Error("no fallback policy lookup");}} as unknown as AgentRouting,scan:async()=>{}});
 try{
  await localTools.start({model,expectedDigest:digest,consent:true},session);
  const binding=careerRuntimeBinding(runtime);
  async function create(content:string,id:string){return FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:content,idempotencyKey:id.padEnd(12,"x"),consent:true,runtimeBinding:binding,budget:{maxModelCalls:2,maxToolCalls:1,maxActiveMs:60_000},conversation:{messages:[{id:"u",role:"user",content}]}},session));}
  const denied=await create("请联网查询今天的股票行情","forbidden");
  await assert.rejects(resolve(runtime,session,denied,async()=>{}),/native_local_source_free_only/);
  assert.equal(calls,0);
  const task=await create("Tell me a simple fictional example.","good");
  const selected=await resolve(runtime,session,task,async()=>{});
  const dispatch=selected.reasoner;
  assert.ok(dispatch);
  const receipts:ReturnType<typeof nativeDispatchIdentity>[]=[];
  const observed:typeof dispatch=async(...args)=>{
   const output=await dispatch(...args);
   receipts.push(nativeDispatchIdentity(providerObservation(output)?.nativeDispatch));
   return output;
  };
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},{...selected,reasoner:observed},session);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"awaiting_answer",JSON.stringify({error:done.error,modelCalls:done.usage.modelCalls,toolCalls:done.usage.toolCalls,calls,events:done.events.map(e=>({kind:e.kind,stage:e.trace?.outcome}))}));assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);assert.equal(calls,1);
  assert.equal(done.reply?.content,"A concise fictional explanation.");
  assert.equal(receipts.length,1);
  assert.equal(receipts[0]?.executorId,"codex");
  assert.equal(receipts[0]?.reportedModel,model);
  assert.equal(receipts[0]?.verifiedLocal,true);
  assert.equal(done.reply?.meta?.modelReport,"matched");
  selected.release?.();
  const message={id:"u2",role:"user" as const,content:"Explain the fictional example in one more sentence."};
  const projected={...done,conversation:{...done.conversation,messages:[...done.conversation.messages,message]}};
  const again=await resolve(runtime,session,projected,async()=>{});
  await assert.rejects(again.checkEgress?.([{id:"fixture-grant"} as never])??Promise.reject(new Error("native_local_source_free_only")),/native_local_source_free_only/);
  await kernel.run(done.id,"answer",{expectedRevision:done.revision,sourceFingerprint:done.sourceFingerprint,runtimeBinding:binding,consent:true,message},again,session);
  let follow=FreeChatTaskSchema.parse(await kernel.readTask(done.id));
  for(let i=0;i<300&&follow.status==="running";i++){await new Promise(r=>setTimeout(r,10));follow=FreeChatTaskSchema.parse(await kernel.readTask(done.id));}
  assert.equal(follow.status,"awaiting_answer",JSON.stringify({error:follow.error,usage:follow.usage,calls}));assert.equal(follow.usage.modelCalls,2);assert.equal(follow.usage.toolCalls,0);assert.equal(calls,2);
  again.release?.();
  failWire=true;
  const failure=await create("Tell me another simple fictional example.","failure");
  const failureRuntime=await resolve(runtime,session,failure,async()=>{});
  await kernel.run(failure.id,"start",{expectedRevision:failure.revision,sourceFingerprint:failure.sourceFingerprint,runtimeBinding:binding,consent:true},failureRuntime,session);
  let failed=FreeChatTaskSchema.parse(await kernel.readTask(failure.id));
  for(let i=0;i<300&&failed.status==="running";i++){await new Promise(r=>setTimeout(r,10));failed=FreeChatTaskSchema.parse(await kernel.readTask(failure.id));}
  assert.equal(failed.status,"failed");assert.equal(failed.error,"local_relay_invalid_stream");assert.equal(failed.usage.modelCalls,1);assert.equal(failed.usage.toolCalls,0);assert.equal(calls,3);
  failureRuntime.release?.();
  await native.invalidateSession(session.session);
  await assert.rejects(resolve(runtime,session,task,async()=>{}),/native_local_binding_changed/);
 }finally{await kernel.close();await native.close();await fs.rm(root,{recursive:true,force:true});}
 assert.equal(closes,1);
});
