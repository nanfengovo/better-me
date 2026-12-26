import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import OpenAI from "openai";
import {careerRuntimeBinding,FreeChatTaskSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {TaskExecutionStreamHub} from "../src/tasks/execution-stream.js";
import {createCareerTaskRuntimeResolver} from "../src/tasks/runtime.js";
import {CareerTaskError} from "../src/tasks/evidence.js";
import type {CareerTaskReasoner} from "../src/kernel/model-protocol.js";

const secret="PRIVATE_PROVIDER_FIXTURE";
const input="请解释虚构的英文学习案例，不读取简历、不读取个人记忆、不联网、不调用工具。";
const config={kind:"model" as const,modelSettings:{provider:"custom" as const,model:"synthetic-cloud",apiKey:"synthetic-only",baseUrl:"https://api.deepseek.com"}};
const access={session:"provider-safe-session",valid:async()=>true};
const binding=careerRuntimeBinding(config);
const openError=(code:string)=>Object.assign(new Error(secret),{code});
const nested=(code:string)=>new Error(secret,{cause:new Error(secret,{cause:openError(code)})});

test("runtime and stream recorder classify real SDK types and bounded nested transport faults without raw data",async()=>{
 const cycle=new Error(secret);cycle.cause=cycle;
 let deep:Error=openError("ETIMEDOUT");for(let i=0;i<6;i++)deep=new Error(secret,{cause:deep});
 const cases=[
  {error:new OpenAI.APIConnectionTimeoutError({message:secret}),code:"model_provider_timeout",status:504},
  {error:new OpenAI.APIConnectionError({message:secret,cause:new Error(secret)}),code:"model_provider_network",status:502},
  {error:new OpenAI.APIConnectionError({cause:nested("UND_ERR_BODY_TIMEOUT")}),code:"model_provider_timeout",status:504},
  {error:nested("ECONNRESET"),code:"model_provider_network",status:502},
  {error:new OpenAI.APIError(429,{message:secret},secret,new Headers()),code:"model_provider_429",status:429},
  {error:new OpenAI.APIError(401,{message:secret},secret,new Headers()),code:"model_provider_401",status:401},
  {error:new OpenAI.APIError(503,{message:secret},secret,new Headers()),code:"model_provider_503",status:503},
  {error:new CareerTaskError("interaction_lease_invalid",409),code:"interaction_lease_invalid",status:409},
  {error:new Error(secret),code:"model_provider_unclassified",status:502},
  {error:cycle,code:"model_provider_unclassified",status:502},
  {error:deep,code:"model_provider_unclassified",status:502},
 ];
 const directory=await mkdtemp(join(tmpdir(),"bm-provider-safe-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"provider-safe"}),hub=new TaskExecutionStreamHub();
 let failure:unknown,dispatches=0;
 const cancelled=Promise.withResolvers<void>(),abortStarted=Promise.withResolvers<void>();
 let waitAbort=false;
 const reasoner:CareerTaskReasoner=async(_prompt,signal)=>{dispatches++;if(waitAbort){abortStarted.resolve();await cancelled.promise;signal.throwIfAborted();}throw failure;};
 const resolver=createCareerTaskRuntimeResolver({nativeTools:{} as never,routing:{} as never,scan:async()=>{},executionStreams:hub,reasoner:async()=>reasoner});
 try{
  for(const [i,fixture] of cases.entries()){
   failure=fixture.error;
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"provider-safe",objective:"synthetic",idempotencyKey:"provider-safe-"+i,consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content:input}]}},access));
   const runtime=await resolver(config,access,task,async()=>{});
   try{
    await assert.rejects(runtime.reasoner(input,new AbortController().signal,"free_chat"),(e:unknown)=>e instanceof CareerTaskError&&e.code===fixture.code&&e.status===fixture.status&&!String(e).includes(secret));
    const events=hub.replay(task.id).events;
    assert.equal(events.filter(e=>e.type==="error").at(-1)?.code,fixture.code);
    assert.doesNotMatch(JSON.stringify(events),new RegExp(secret));
   }finally{runtime.release?.();}
  }
  waitAbort=true;
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"provider-safe",objective:"synthetic",idempotencyKey:"provider-safe-abort",consent:true,runtimeBinding:binding,conversation:{messages:[{id:"u",role:"user",content:input}]}},access));
  const runtime=await resolver(config,access,task,async()=>{});
  try{
    const ctl=new AbortController();
    const pending=runtime.reasoner(input,ctl.signal,"free_chat");
    await abortStarted.promise;ctl.abort();cancelled.resolve();
    await assert.rejects(pending,{name:"AbortError"});
    assert.ok(hub.replay(task.id).events.some(e=>e.type==="phase"&&e.phase==="cancelled"));
  }finally{runtime.release?.();}
  assert.equal(dispatches,cases.length+1);
 }finally{hub.close();await kernel.close();await resolver.close();await rm(directory,{recursive:true,force:true});}
});

test("actual DeepSeek SDK HTTP non-SSE decoder failure stops task once with same stream and durable code",async t=>{
 let calls=0;
 t.mock.method(globalThis,"fetch",async()=>{calls++;return new Response("<html>"+secret+"</html>",{headers:{"Content-Type":"text/html"}});});
 const directory=await mkdtemp(join(tmpdir(),"bm-provider-http-safe-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"provider-http-safe"}),hub=new TaskExecutionStreamHub();
 const resolver=createCareerTaskRuntimeResolver({nativeTools:{} as never,routing:{} as never,scan:async()=>{},executionStreams:hub});
 try{
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"provider-safe",objective:"synthetic",idempotencyKey:"provider-http-safe",consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content:input}]}},access));
  hub.prepareTurn(task.id,1);
  const runtime=await resolver(config,access,task,async()=>{});
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  for(let i=0;i<200&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"failed");
  assert.equal(done.error,"invalid_model_stream");
  assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);assert.equal(calls,1);
  assert.ok(hub.replay(task.id).events.some(e=>e.type==="model_finished"&&!e.ok));
  hub.finishTurn(done);
  assert.equal(hub.replay(task.id).events.filter(e=>e.type==="error").at(-1)?.code,"invalid_model_stream");
  assert.doesNotMatch(JSON.stringify(done),new RegExp(secret));
 }finally{hub.close();await kernel.close();await resolver.close();await rm(directory,{recursive:true,force:true});}
});
