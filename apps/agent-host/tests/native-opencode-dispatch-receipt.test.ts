import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {careerRuntimeBinding,FreeChatTaskSchema,CareerTaskEventTraceSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {createCareerTaskRuntimeResolver} from "../src/tasks/runtime.js";
import type {AgentRouting} from "../src/routing/service.js";
import {RuntimeRegistry,BUILTIN_RUNTIME_DEFINITIONS} from "../src/runtime/registry.js";
import {NativeAccountTools} from "../src/native-tools/service.js";
import {IsolatedNativeProcess,NativeToolError,type NativeProcessInput,type NativeProcessRunner} from "../src/native-tools/process.js";
import {nativeDispatchIdentity,nativeFailureReceipt,nativeProcessStopReceipt,recordNativeProcessStop} from "../src/native-tools/dispatch-observation.js";
import {nativeDefaults,type NativeId} from "../src/native-tools/adapters.js";
import {nativeFrames} from "./fixtures/native-process.js";

const lease={session:"fixture-receipt",valid:async()=>true};
async function setup(id:NativeId="opencode"){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"bm-opencode-receipt-"));
 const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(definition=>({...definition,command:process.execPath,fallbackCommands:[]}))});
 await registry.discoverExecutables();
 let mode:"ok"|"timeout-no-progress"|"timeout-progress"|"cancelled"="ok";const calls:NativeProcessInput[]=[];
 const runner:NativeProcessRunner={
  async isolation(){return true;},
  async run(input){
   if(input.args.includes("--help"))return nativeDefaults[id].flags.join(" ");
   if(input.environment?.["BETTERME_NATIVE_API_KEY"]==="betterme-offline-preflight-only"){assert.deepEqual(input.hosts,[]);input.onOutput?.('{"type":"thread.started"}\n');return "";}
   calls.push(input);
   if(mode==="ok"){const result=nativeFrames(id,'{"model":"untrusted-body"}');input.onOutput?.(result);return result;}
   if(mode==="timeout-progress"){input.onOutput?.('{"type":"step_start"}\n{"type":"reasoning"}\n{"type":"text","part":{"text":"synthetic"}}\n');}
   const error=new NativeToolError(mode==="cancelled"?"cancelled":"timeout",mode==="cancelled"?409:408);
   // In-process fixture represents one observed process close, not provider cancellation.
   if(mode==="timeout-progress")recordNativeProcessStop(error,{version:1,reason:"timeout",localProcessClose:"observed",localExitSignal:"sigterm",stdoutObserved:true,remoteTermination:"unknown",retryable:false,timeoutKind:"hard_deadline",proxyConnect:"tunnel_established"});
   if(mode==="timeout-no-progress")recordNativeProcessStop(error,{version:1,reason:"timeout",localProcessClose:"observed",localExitSignal:"sigterm",stdoutObserved:false,remoteTermination:"unknown",retryable:false,timeoutKind:"no_observed_progress",proxyConnect:"no_connect_observed"});
   throw error;
  }
 };
 const native=new NativeAccountTools({directory:path.join(root,"account"),registry,runner});
 await native.authorizeApi(id,{mode:"api-key",apiKey:"synthetic-only-key",model:"base-fixture",consent:true},lease);
 return {native,mode:(value:typeof mode)=>{mode=value;},calls:()=>calls,async close(){await native.close();await fs.rm(root,{recursive:true,force:true});}};
}

test("OpenCode completed receipt retains actual launch-request identity only, not reply claiming a model",async()=>{
 const f=await setup();
 try{
  const run=await f.native.reasoner("opencode",lease,{model:"gpt-6.2-sol"});
  let receipt:unknown;const result=await run("Fixture",new AbortController().signal,undefined,value=>{receipt=value;});
  assert.equal(result,'{"model":"untrusted-body"}');assert.equal(f.calls().length,1);
  const launch=f.calls()[0]!;assert.equal(launch.args[launch.args.indexOf("--model")+1],"betterme/gpt-6.2-sol");
  assert.deepEqual(nativeDispatchIdentity(receipt),{version:1,executorId:"opencode",adapter:"opencode-openai-responses-v1",requestedModel:"gpt-6.2-sol",requestedEffort:null,reportedModel:null,modelEvidence:"cli_argument"});
  assert.doesNotMatch(JSON.stringify(receipt),/gpt-6.2-sol|synthetic-only-key|https:|untrusted-body/);
  assert.equal(nativeDispatchIdentity(structuredClone(receipt)),undefined);
 }finally{await f.close();}
});
test("OpenCode timeout and cancel receipts distinguish no observed progress, validated partial progress, and unknown local/remote termination",async()=>{
 const f=await setup();
 try{
  const run=await f.native.reasoner("opencode",lease);let successful=0;
  for(const [mode,expected] of [["timeout-no-progress","none"],["timeout-progress","answer_fragment"],["cancelled","none"]] as const){
   f.mode(mode);await assert.rejects(run("Fixture",new AbortController().signal,undefined,()=>{successful++;}),error=>{
    assert.ok(error instanceof NativeToolError);assert.equal(error.code,mode==="cancelled"?"cancelled":"timeout");
    const receipt=nativeFailureReceipt(error);assert.ok(receipt);assert.equal(receipt.progress,expected);
    assert.equal(receipt.remoteTermination,"unknown");assert.equal(receipt.retryable,false);
    assert.equal(receipt.localProcessClose,mode!=="cancelled"?"observed":"unknown");
    assert.equal(nativeDispatchIdentity(error),undefined,"failed invocation cannot become a successful dispatch identity");
    return true;
   });
  }
  assert.equal(successful,0);assert.equal(f.calls().length,3,"no automatic retries");
 }finally{await f.close();}
});

test("native local no-progress deadline and safe terminal receipt apply to every supported CLI",async()=>{
 for(const id of ["codex","claude-code","gemini-cli","opencode"] as const){
  const f=await setup(id);
  try{
   const run=await f.native.reasoner(id,lease);f.mode("timeout-no-progress");
   await assert.rejects(run("Fixture",new AbortController().signal),error=>{
    const receipt=nativeFailureReceipt(error);assert.ok(receipt);assert.equal(receipt.executorId,id);
    assert.equal(receipt.progress,"none");assert.equal(receipt.timeoutKind,"no_observed_progress");
    assert.equal(receipt.remoteTermination,"unknown");assert.equal(receipt.retryable,false);return true;
   });
   assert.equal(f.calls().length,1);assert.equal(f.calls()[0]?.noProgressTimeoutMs,60_000);
  }finally{await f.close();}
 }
});

test("real isolated synthetic Node timeout and abort record local OS close, never remote termination",{skip:process.platform!=="darwin",timeout:12_000},async t=>{
 const runner=new IsolatedNativeProcess();
 if(!await runner.isolation()){t.skip("OS sandbox unavailable; no unisolated fallback");return;}
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-local-stop-"));
 try{
  const input={command:process.execPath,args:["--max-old-space-size=64","-e","process.stdout.write('synthetic start\\n');setInterval(()=>{},1000)"],directory,hosts:[]};
  await assert.rejects(runner.run({...input,timeoutMs:100}),error=>{
   assert.ok(error instanceof NativeToolError);assert.equal(error.code,"timeout");
   const receipt=nativeProcessStopReceipt(error);assert.ok(receipt);assert.equal(receipt.localProcessClose,"observed");
   assert.equal(receipt.remoteTermination,"unknown");assert.equal(receipt.retryable,false);return true;
  });
  const controller=new AbortController();
  await assert.rejects(runner.run({...input,timeoutMs:1500,signal:controller.signal,onOutput:()=>controller.abort()}),error=>{
   assert.ok(error instanceof NativeToolError);assert.equal(error.code,"cancelled");
   const receipt=nativeProcessStopReceipt(error);assert.ok(receipt);assert.equal(receipt.stdoutObserved,true);assert.equal(receipt.localProcessClose,"observed");
   assert.equal(receipt.remoteTermination,"unknown");assert.equal(receipt.retryable,false);return true;
  });
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test("OpenCode inference supplies a no-progress deadline driven by validated CLI frames",async()=>{
 const f=await setup();
 try{
  const run=await f.native.reasoner("opencode",lease);await run("Fixture",new AbortController().signal);
  const launch=f.calls()[0]!;assert.equal(launch.noProgressTimeoutMs,60_000);assert.equal(typeof launch.progressVersion,"function");
  assert.ok(launch.progressVersion!()>0);
 }finally{await f.close();}
});

test("real no-progress watchdog ignores stdout noise and leaves hard deadline independent",{skip:process.platform!=="darwin",timeout:12_000},async t=>{
 const runner=new IsolatedNativeProcess();
 if(!await runner.isolation()){t.skip("OS sandbox unavailable; no unisolated fallback");return;}
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-progress-stop-"));
 try{
  const input={command:process.execPath,args:["--max-old-space-size=64","-e","process.stdout.write('noise\\n');setInterval(()=>process.stdout.write('noise\\n'),30)"],directory,hosts:[]};
  await assert.rejects(runner.run({...input,timeoutMs:4_000,noProgressTimeoutMs:1_500,progressVersion:()=>0}),error=>{
   const receipt=nativeProcessStopReceipt(error);assert.ok(receipt);assert.equal(receipt.timeoutKind,"no_observed_progress");
   assert.equal(receipt.stdoutObserved,true);assert.equal(receipt.remoteTermination,"unknown");assert.equal(receipt.retryable,false);return true;
  });
  let progress=0;
  await assert.rejects(runner.run({...input,timeoutMs:3_000,noProgressTimeoutMs:1_800,progressVersion:()=>progress,onOutput:()=>{progress++;}}),error=>{
   const receipt=nativeProcessStopReceipt(error);assert.ok(receipt);assert.equal(receipt.timeoutKind,"hard_deadline");
   assert.ok(progress>0);assert.equal(receipt.remoteTermination,"unknown");return true;
  });
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test("native timeout receipts survive runtime conversion into correlated terminal trace, without remote-success or retry claim",async()=>{
 const f=await setup();const directory=await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-terminal-trace-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"fixture-native"});const resolve=createCareerTaskRuntimeResolver({nativeTools:f.native,routing:{} as AgentRouting,scan:async()=>{}});
 const releases:(()=>void)[]=[];
 try{
  for(const [mode,code,timeoutKind,proxyConnect] of [["timeout-no-progress","native_cli_no_progress_timeout","no_observed_progress","no_connect_observed"],["timeout-progress","native_cli_hard_timeout","hard_deadline","tunnel_established"]] as const){
   f.mode(mode);const selected={kind:"native" as const,runtimeId:"opencode"};const binding=careerRuntimeBinding(selected);
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fixture",idempotencyKey:"fixture-native-"+mode,consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60_000},conversation:{messages:[{id:"u",role:"user",content:"解释虚构原理。不需要联网或读取任何文件。"}]}},lease));
   const runtime=await resolve(selected,lease,task,async()=>{});if(runtime.release)releases.push(runtime.release);
   await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,lease);
   let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
   assert.equal(done.status,"failed");assert.equal(done.error,code);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);
   const terminal=done.events.at(-1)!;assert.equal(terminal.kind,"stopped");assert.ok(terminal.trace?.resultOf);
   const receipt=terminal.trace?.nativeFailure;assert.ok(receipt);assert.equal(receipt.timeoutKind,timeoutKind);assert.equal(receipt.proxyConnect,proxyConnect);
   assert.equal(receipt.remoteTermination,"unknown");assert.equal(receipt.retryable,false);
   assert.equal(CareerTaskEventTraceSchema.safeParse({...terminal.trace,nativeFailure:{...receipt,rawPayload:"synthetic-secret"}}).success,false);
  }
  assert.equal(f.calls().length,2);
 }finally{for(const release of releases)release();await kernel.close();await f.close();await fs.rm(directory,{recursive:true,force:true});}
});
