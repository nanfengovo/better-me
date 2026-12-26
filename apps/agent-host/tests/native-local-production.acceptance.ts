/** Opt-in actual installed CLI + production process runner + NativeLocalTools
 * service, synthetic daemon only. No actual local inference or egress. */
import assert from "node:assert/strict";
import test from "node:test";
import {RuntimeRegistry} from "../src/runtime/registry.js";
import {NativeLocalTools} from "../src/native-tools/native-local-tools.js";
import {IsolatedNativeProcess} from "../src/native-tools/process.js";
import {createLocalOllamaVerifier} from "../src/sources/egress-policy.js";
import {ISOLATED_OLLAMA_ORIGIN,type LocalExecutionProtocol} from "../src/native-tools/local-ollama-relay.js";

const model="gemma4:e2b-it-qat",digest="a".repeat(64),leaseId="11111111-1111-4111-8111-111111111111",session={session:"fixture-owner",valid:async()=>true};
test("production native-local lane executes five explicit transports with one synthetic Ollama call each",{skip:process.platform!=="darwin",timeout:100_000},async t=>{
 const registry=new RuntimeRegistry();await registry.discoverExecutables();
 let calls=0,connected=0,starts=0,closes=0;
 const first="First line.\n",last="285";
 let release:(()=>void)|undefined,terminalSent=false,early=false;
 const inspectDaemonCloudDisabled=async()=>({confirmed:true as const,source:"local_daemon_env" as const});
 const fetchImpl:typeof fetch=async(input,init)=>{
  const url=new URL(String(input));assert.equal(url.origin,ISOLATED_OLLAMA_ORIGIN);
  const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{"Content-Type":"application/json"}});
  if(url.pathname==="/api/version")return json({version:"0.40.25"});
  if(url.pathname==="/api/tags")return json({models:[{name:model,size:3_000_000_000,digest}]});
  if(url.pathname==="/api/show")return json({details:{format:"gguf"},modelfile:"FROM /synthetic/weights.gguf"});
  assert.equal(url.pathname,"/api/chat");assert.equal(init?.method,"POST");calls++;
  const body=JSON.parse(String(init?.body));assert.equal(body.model,model);assert.equal(body.think,false);assert.equal(body.tools,undefined);assert.equal(body.truncate,false);assert.equal(body.shift,false);
  const encode=(x:unknown)=>new TextEncoder().encode(JSON.stringify(x)+"\n");
  return new Response(new ReadableStream<Uint8Array>({async start(controller){
   const gate=new Promise<void>(resolve=>{
    const timer=setTimeout(resolve,3000);
    release=()=>{clearTimeout(timer);resolve();};
   });
   controller.enqueue(encode({model,message:{role:"assistant",content:first},done:false}));
   await gate;
   terminalSent=true;
   controller.enqueue(encode({model,message:{role:"assistant",content:last},done:false}));
   controller.enqueue(encode({model,message:{role:"assistant",content:""},done:true,done_reason:"stop",prompt_eval_count:12,eval_count:3}));
   controller.close();
  }}),{headers:{"Content-Type":"application/x-ndjson"}});
 };
 const fixture={fetchImpl,inspectDaemonCloudDisabled};
 const proof=await createLocalOllamaVerifier(fixture)({origin:ISOLATED_OLLAMA_ORIGIN,model});assert.ok(proof.verifiedLocal);
 const pin={...proof,origin:ISOLATED_OLLAMA_ORIGIN} as const;
 const runner=new IsolatedNativeProcess({localRelayFixture:fixture,connectProvider:async()=>{connected++;throw new Error("unexpected external connector");}});
 const service=new NativeLocalTools({ownerId:"fixture-owner",registry,enabled:true,runner,fixture:{
  listModels:async()=>[{model,digest}],directRelayFixture:fixture,
  start:async input=>{starts++;assert.equal(input.consent,true);const controller=new AbortController();return {id:leaseId,model,expiresAt:Date.now()+120_000,async acquire(){return {pin,signal:controller.signal,release(){}};},async close(){closes++;controller.abort();}};}
 }});
 try{
  await service.start({model,expectedDigest:digest,consent:true},session);
  for(const executorId of ["os-agent","opencode","codex","claude-code","gemini-cli"] as LocalExecutionProtocol[])await t.test(executorId,async ctx=>{
   if(executorId!=="os-agent"&&!registry.get(executorId)?.resolvedCommand){ctx.skip("installed CLI unavailable");return;}
   terminalSent=false;early=false;release=undefined;
   const count=calls;let observed="";
   const result=await service.dispatch({kind:"native-local",executorId,leaseId,model},session,"Synthetic fixture; two lines.",new AbortController().signal,delta=>{
    observed+=delta;
    if(!terminalSent&&observed===first){early=true;release?.();}
   });
   ctx.diagnostic(JSON.stringify({timeline:result.timeline,early,executorId}));
   assert.equal(early,true,"first line must reach Host before the second line exists");
   assert.equal(observed,first+last);assert.equal(result.text,first+last);assert.equal(result.relayReceipt.model,model);assert.equal(result.relayReceipt.providerModelVerified,true);assert.equal(result.finishReason,"stop");assert.equal(result.relayReceipt.timing.inputTokens,12);assert.equal(calls-count,1);assert.equal(connected,0);
   assert.equal(result.timeline?.deliveryPolicy,"accepted_fragments");
   assert.ok(result.timeline&&result.timeline.firstHostReplyReleaseMs!==null&&result.timeline.terminalFrameMs!==null&&result.timeline.firstHostReplyReleaseMs<=result.timeline.terminalFrameMs);
   if(executorId==="os-agent")assert.equal(result.providerSessionObserved,false);
   ctx.diagnostic(JSON.stringify({executorId,adapter:result.relayReceipt.adapter,oneSyntheticOllamaCall:true,verifiedModel:true,externalConnections:connected}));
  });
  assert.equal(starts,1);assert.equal(connected,0);
 }finally{await service.close();}
 assert.equal(closes,1);
});
