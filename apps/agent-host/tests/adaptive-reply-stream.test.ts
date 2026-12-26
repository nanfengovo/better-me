import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ServerResponse } from "node:http";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { careerRuntimeBinding, type AgentExecutionEvent, type CareerTask } from "@better-me/agent-contracts";
import type { AntigravitySpawnFn } from "../src/antigravity/client.js";
import { AntigravityAcpService } from "../src/antigravity/service.js";
import { TaskExecutionJournal } from "../src/tasks/execution-journal.js";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";

const id = "ct_" + "f".repeat(32);
const lease = {session:"synthetic",valid:async()=>true};
const first = '{"blocks":[{"type":"text","text":"Safe synthetic rehearsal."}';
const second = ',{"type":"text","text":"Next step."}]}';
const wire = first + second;
function subscribe(hub: TaskExecutionStreamHub, session=lease.session) {
  const events: AgentExecutionEvent[] = [];
  const emitter = new EventEmitter();
  const res = Object.assign(emitter, {
    writeHead() { return this; }, end() { emitter.emit("finish"); }, writableLength:0,
    write(chunk:string) {
      if(chunk.startsWith("event: execution")) events.push(JSON.parse(chunk.split("data: ")[1]!));
      return true;
    },
  });
  hub.attachSse({taskId:id,taskRunning:true,session,res:res as unknown as ServerResponse,afterSeq:0,isValidLease:lease.valid});
  return events;
}
const blocks = (events:AgentExecutionEvent[])=>events.filter(event=>event.type==="reply_block_progress");

test("adaptive JSON, one byte per frame, declares first and emits data only to the live owner after closure", async t=>{
  const hub=new TaskExecutionStreamHub();t.after(()=>hub.close());hub.prepareTurn(id,1);
  const run=hub.beginTurn(id,{previewLease:lease,adaptiveUserId:"user-1"});
  const live=subscribe(hub), other=subscribe(hub,"other");
  await flush();
  for(const c of first.slice(0,-1))run.observeAdaptiveReplyWire(c,true);
  assert.deepEqual(blocks(live).map(e=>[e.status,e.adaptiveType]),[["declared","text"]]);
  assert.doesNotMatch(JSON.stringify(live),/Safe synthetic/);
  run.observeAdaptiveReplyWire("}",true);
  await flush();
  assert.deepEqual(blocks(live).at(-1)?.adaptive,{type:"text",text:"Safe synthetic rehearsal."});
  run.observeAdaptiveReplyWire(second,true);
  assert.equal(await run.reconcileAdaptiveReplyWire(wire),true);
  assert.deepEqual(blocks(live).filter(e=>e.status==="ready").map(e=>e.blockIndex),[0,1]);
  assert.doesNotMatch(JSON.stringify([other,hub.publicReply(id),hub.replay(id)]),/Safe synthetic|Next step/);
  run.fail("synthetic_failure","failed");
  assert.equal(live.findLast(e=>e.type==="model_finished")?.ok,false);
  const replay=subscribe(hub);await flush();
  assert.doesNotMatch(JSON.stringify(replay),/Safe synthetic/);
});

test("private adaptive data, tools, code, unverified receipts and malformed frames never cross the stream", async t=>{
  const hub=new TaskExecutionStreamHub();t.after(()=>hub.close());
  for(const [index,text] of [
    wire, '{"blocks":[{"type":"app","title":"Sample","source":"PRIVATE"}]}',
    '{"blocks":[{"type":"text","text":"I saved your draft."}]}',
    '{"blocks":[{"type":"text","text":"<script>PRIVATE</script>"}]}',
    '{"actions":[],"blocks":[{"type":"text","text":"PRIVATE"}]}',
    '{"blocks":[{"type":"text","text":"PRIVATE","actions":[]}]}',
    '{"blocks":[{"type":"text","text":"PRIVATE"', '{"blocks":[{"type":"unknown","text":"PRIVATE"}]}',
    '{"blocks":[{"type":"text","text":"PRIVATE","text":"duplicate"}]}',
    JSON.stringify({blocks:[{type:"text",text:'{"kind":"PRIVATE"}'}]}),
    JSON.stringify({blocks:[{type:"text",text:'alert("PRIVATE")'}]}),
    JSON.stringify({blocks:[{type:"text",text:"\\\x60\\\x60\\\x60bm-ui PRIVATE"}]}),
    JSON.stringify({blocks:[{type:"text",text:"<think>PRIVATE</think>"}]}),
  ].entries()){
    hub.prepareTurn(id,index+1);
    const run=hub.beginTurn(id,{previewLease:lease,adaptiveUserId:"user-1"});
    const live=subscribe(hub);await flush();
    run.observeAdaptiveReplyWire(text,index!==0);await flush();
    assert.doesNotMatch(JSON.stringify(live),/PRIVATE|duplicate|saved your draft|Safe synthetic|Next step/);
    assert.ok(!live.some(e=>e.type==="text_delta"));
    if(!index)assert.deepEqual(blocks(live).filter(e=>e.status==="awaiting_commit").map(e=>e.adaptiveType),["text","text"]);
    if(index===1)assert.ok(blocks(live).some(e=>e.adaptiveType==="app"));
    assert.equal(await run.reconcileAdaptiveReplyWire(text+"mismatch"),false);
    run.fail("invalid","invalid");
    hub.finishTurn({id,status:"failed",revision:index+2});
  }
});

test("configured Ollama streams blocks before done, respects digest pins and never reuses the previous message id", async t=>{
  const config={kind:"model" as const, modelSettings:{provider:"ollama" as const,
    baseUrl:"http://127.0.0.1:11434/v1",apiKey:"",model:"gemma4:fixture",temperature:0.3}};
  const hub=new TaskExecutionStreamHub(); t.after(()=>hub.close());
  const runtime=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,
    routing:{} as AgentRouting,scan:async()=>{},executionStreams:hub});
  t.after(()=>runtime.close());
  const task={id,runtimeBinding:careerRuntimeBinding(config)} as CareerTask;
  const digest="a".repeat(64);
  const resolved=await runtime(config,lease,task,async()=>{});
  const pinned=await runtime(config,lease,{...task,localModelDigest:digest},async()=>{});
  let sent=Promise.withResolvers<void>(), resume=Promise.withResolvers<void>();
  let requests=0, checks=0;
  t.mock.method(globalThis,"fetch",async(url:unknown,init?:RequestInit)=>{
    const path=new URL(String(url)).pathname;
    if(path==="/api/version") return Response.json({version:"0.5.11"});
    if(path==="/api/tags"){
      checks++;
      return Response.json({models:[{name:config.modelSettings.model,digest}]});
    }
    assert.equal(path,"/api/chat");
    const body=JSON.parse(String(init?.body));
    assert.equal(body.stream,true);
    assert.ok(body.format.properties.blocks);
    assert.equal(body.options.temperature,0);
    assert.equal(config.modelSettings.temperature,0.3);
    assert.doesNotMatch(body.messages[0].content,/For a reply object, put "kind"/);
    requests++;
    const frame=(content:string,done=false)=>new TextEncoder().encode(
      JSON.stringify({done,done_reason:done?"stop":undefined,message:{content,thinking:"HIDDEN_THOUGHT"}})+"\n");
    return new Response(new ReadableStream({
      async start(controller){
        controller.enqueue(frame(first)); sent.resolve();
        await resume.promise;
        controller.enqueue(frame(second,true)); controller.close();
      }
    }),{headers:{"Content-Type":"application/x-ndjson"}});
  });
  for(const [i,adapter] of [resolved,resolved,pinned,resolved].entries()){
    sent=Promise.withResolvers<void>();resume=Promise.withResolvers<void>();
    const adaptiveUserId="user-"+i;
    hub.prepareTurn(id,i+1);
    const events=subscribe(hub);
    const pending=adapter.reasoner("Synthetic prompt",new AbortController().signal,"free_chat",undefined,undefined,{
      mode:"local_free_chat_budget", adaptive:true, adaptiveUserId, retry:false, replyOnly:true,
      plainReply:true, nativeWindow:8192,replyTokens:768,...(i===3?{adaptivePrivate:true}:{}),
    },undefined,undefined,undefined,i!==1);
    try{
      await Promise.race([sent.promise,pending]); await flush();
      assert.ok(!events.some(e=>e.type==="model_finished"));
      assert.deepEqual(blocks(events).map(e=>[e.adaptiveUserId,e.adaptiveType,e.status]),
        [[adaptiveUserId,"text","declared"],[adaptiveUserId,"text",i===0?"ready":"awaiting_commit"]]);
      assert.equal(blocks(events).at(-1)?.adaptive?.type,i===0?"text":undefined);
    }finally{resume.resolve();}
    const result=await pending;
    assert.equal(typeof result==="string"?result:result.text,wire);
    assert.ok(events.some(e=>e.type==="model_finished"&&e.ok));
    assert.ok(!events.some(e=>e.type==="text_delta"));
    assert.doesNotMatch(JSON.stringify(events),/HIDDEN_THOUGHT/);
    if(i)assert.doesNotMatch(JSON.stringify(events),/Safe synthetic|Next step/);
    hub.finishTurn({id,status:"failed",revision:i+2});
  }
  assert.equal(requests,4);
  assert.equal(checks,2);
});

test("ACP exposes approved adaptive chunks before prompt completion and withholds private data",async t=>{
  const directory=await mkdtemp(join(tmpdir(),"betterme-adaptive-acp-"));
  const model="gemini-4-neon";
  const hub=new TaskExecutionStreamHub();
  let sent=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  const spawnProcess:AntigravitySpawnFn=()=>{
    const stdin=new PassThrough(),stdout=new PassThrough(),stderr=new PassThrough();
    const proc=Object.assign(new EventEmitter(),{pid:undefined,stdin,stdout,stderr,kill:()=>{
      stdin.end();stdout.end();stderr.end();proc.emit("close",0,null);return true;
    }});
    const configOptions=Object.entries({model,thought_level:"high",mode:"plan"}).map(([id,currentValue])=>({
      id,name:id,category:id,type:"select",currentValue,options:[{name:currentValue,value:currentValue}],
    }));
    const sessionId="fixture-session";
    const write=(value:object)=>stdout.write(JSON.stringify({jsonrpc:"2.0",...value})+"\n");
    stdin.on("data",async chunk=>{
      const {id,method}=JSON.parse(chunk.toString());
      if(method==="initialize")write({id,result:{protocolVersion:1,agentInfo:{name:"agy",version:"1.5.18"},agentCapabilities:{},authMethods:[]}});
      else if(method==="session/new")write({id,result:{sessionId,configOptions,
        models:{currentModelId:model+"-high",availableModels:[{modelId:model+"-high",name:model}]},
        modes:{currentModeId:"plan",availableModes:[{id:"plan",name:"Plan"}]}}});
      else if(method==="session/prompt"){
        const emit=(sessionUpdate:string,text:string,annotations?:object)=>write({method:"session/update",
          params:{sessionId,update:{sessionUpdate,content:{type:"text",text,annotations}}}});
        emit("agent_thought_chunk","PRIVATE_THOUGHT");
        emit("agent_message_chunk","PRIVATE_AUDIENCE",{audience:["assistant"]});
        emit("agent_message_chunk",first);
        sent.resolve();
        await resume.promise;
        emit("agent_message_chunk",second);
        write({id,result:{stopReason:"end_turn"}});
      }else write({id,result:{configOptions}});
    });
    return proc as unknown as ReturnType<AntigravitySpawnFn>;
  };
  const service=new AntigravityAcpService({directory,ownerId:"synthetic",spawnProcess,binaryPath:"/fake/agy",homeDirectory:directory});
  const runtime=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,antigravity:service,
    routing:{} as AgentRouting,scan:async()=>{},executionStreams:hub});
  t.after(async()=>{resume.resolve();runtime.close();await service.close();hub.close();await rm(directory,{recursive:true,force:true});});
  const config={kind:"antigravity" as const,model,permissionMode:"plan" as const,effort:"high" as const};
  const resolved=await runtime(config,lease,{id,runtimeBinding:careerRuntimeBinding(config)},async()=>{});
  for(const [i,allowProvisionalReply] of [true,false].entries()){
    sent=Promise.withResolvers<void>();resume=Promise.withResolvers<void>();
    hub.prepareTurn(id,i+1);
    const events=subscribe(hub);
    const pending=resolved.reasoner("Synthetic prompt",AbortSignal.timeout(5000),"free_chat",undefined,undefined,{
      mode:"adaptive_reply",adaptive:true,adaptiveUserId:"current-"+i,...(i?{adaptivePrivate:true}:{}),
    },undefined,undefined,undefined,allowProvisionalReply);
    try{
      await Promise.race([sent.promise,pending]);await flush();
      assert.equal(blocks(events).at(-1)?.status,allowProvisionalReply?"ready":"awaiting_commit");
      assert.equal(blocks(events).at(-1)?.adaptiveUserId,"current-"+i);
      assert.ok(!events.some(e=>e.type==="model_finished"));
      assert.doesNotMatch(JSON.stringify(events),/PRIVATE_/);
      if(!allowProvisionalReply)assert.doesNotMatch(JSON.stringify(events),/Safe synthetic/);
    }finally{resume.resolve();}
    const result=await pending;
    assert.equal(typeof result==="string"?result:result.text,wire);
    assert.ok(!events.some(e=>e.type==="text_delta"));
    assert.ok(events.some(e=>e.type==="model_finished" && e.ok));
    hub.finishTurn({id,status:"failed",revision:i+2});
  }
});

test("a rejected slot does not hide the next usable block and no nested field bypasses admission",async t=>{
  const hub=new TaskExecutionStreamHub();t.after(()=>hub.close());hub.prepareTurn(id,1);
  const run=hub.beginTurn(id,{previewLease:lease,adaptiveUserId:"current"});
  const live=subscribe(hub);
  const value=JSON.stringify({blocks:[
    {type:"draft",label:"Invalid",hint:"<script>PRIVATE</script>"},
    {type:"checklist",title:"Private",items:["I updated your file."]},
    {type:"speech",text:'A sentence with a quote " and a brace }.',lang:"en-US"},
    {type:"app",source:"PRIVATE",title:"Private"},
  ]});
  for(const c of value)run.observeAdaptiveReplyWire(c,true);
  assert.equal(await run.reconcileAdaptiveReplyWire(value),true);
  assert.deepEqual(blocks(live).filter(e=>e.status!=="declared").map(e=>[e.blockIndex,e.adaptiveType,e.status]).sort(),[
    [0,"draft","degraded"],[1,"checklist","awaiting_commit"],[2,"speech","ready"],[3,"app","awaiting_commit"],
  ]);
  assert.doesNotMatch(JSON.stringify(live),/PRIVATE|updated your file/);
});

test("pending checks cannot resurrect previews after supersession, denial, cancellation or forged publication",async t=>{
  const hub=new TaskExecutionStreamHub();t.after(()=>hub.close());hub.prepareTurn(id,1);
  const gate=Promise.withResolvers<boolean>();
  const active=subscribe(hub);
  const old=hub.beginTurn(id,{previewLease:{session:lease.session,valid:()=>gate.promise},adaptiveUserId:"old"});
  old.observeAdaptiveReplyWire(first,true);
  const next=hub.beginTurn(id,{previewLease:{session:lease.session,valid:async()=>false},adaptiveUserId:"next"});
  next.observeAdaptiveReplyWire(wire,true);
  gate.resolve(true);await flush();
  assert.ok(!blocks(active).some(e=>e.status==="ready"));
  assert.equal(hub.publish(id,{type:"reply_block_progress",attemptId:blocks(active)[0]!.attemptId,
    adaptiveUserId:"old",blockIndex:0,adaptiveType:"text",status:"ready",adaptive:{type:"text",text:"LEAK"}}),undefined);
  const controller=new AbortController();
  const aborting=hub.beginTurn(id,{previewLease:lease,adaptiveUserId:"aborting",previewSignal:controller.signal});
  aborting.observeAdaptiveReplyWire(wire,true);
  controller.abort();await flush();
  assert.equal(await aborting.reconcileAdaptiveReplyWire(wire),false);
  assert.ok(!blocks(active).some(e=>e.status==="ready"));
  const final=hub.beginTurn(id,{previewLease:lease,adaptiveUserId:"final"});
  final.observeAdaptiveReplyWire(wire,true);
  hub.invalidateSession(lease.session);
  await flush();
  assert.doesNotMatch(JSON.stringify([active,hub.replay(id)]),/Safe synthetic|Next step|LEAK/);
});

test("owner reconnect can see only live checked data, never after commit or journal recovery",async t=>{
  const directory=await mkdtemp(join(tmpdir(),"betterme-adaptive-journal-"));
  const journal=new TaskExecutionJournal("fixture",directory);
  const hub=new TaskExecutionStreamHub({journal});
  t.after(async()=>{hub.close();await rm(directory,{recursive:true,force:true});});
  hub.prepareTurn(id,1);
  const recorder=hub.beginTurn(id,{previewLease:lease,adaptiveUserId:"current"});
  recorder.observeAdaptiveReplyWire(wire,true);
  assert.equal(await recorder.reconcileAdaptiveReplyWire(wire),true);
  const live=subscribe(hub);await flush();
  assert.match(JSON.stringify(live),/Safe synthetic/);
  assert.doesNotMatch(JSON.stringify(journal.restore(id)),/Safe synthetic|Next step|current/);
  recorder.complete("end_turn");
  hub.finishTurn({id,revision:2,status:"completed"});
  const late=subscribe(hub);await flush();
  assert.doesNotMatch(JSON.stringify(late),/Safe synthetic|Next step/);
});

test("terminal reconciliation is not held up by a stale preview lease", {timeout:1500}, async t=>{
  const hub=new TaskExecutionStreamHub();t.after(()=>hub.close());hub.prepareTurn(id,1);
  const gate=Promise.withResolvers<boolean>();t.after(()=>gate.resolve(true));
  const active=subscribe(hub);
  const run=hub.beginTurn(id,{previewLease:{session:lease.session,valid:()=>gate.promise},adaptiveUserId:"old"});
  run.observeAdaptiveReplyWire(wire,true);
  assert.equal(await run.reconcileAdaptiveReplyWire(wire),true);
  run.complete();
  gate.resolve(true);await flush();
  assert.ok(!blocks(active).some(e=>e.status==="ready"));
});
