import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {careerRuntimeBinding,FreeChatTaskSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {parseSourceFreeMarkdownReply,stripLeadingMarkdownReasoning} from "../src/kernel/markdown-reply-wire.js";
import {normalizeControlWire} from "../src/kernel/response-controls.js";
import {careerTaskProtocol,careerProtocolInstructions} from "../src/kernel/model-protocol.js";
import {createCareerTaskRuntimeResolver} from "../src/tasks/runtime.js";
import {NativeAccountTools} from "../src/native-tools/service.js";
import {RuntimeRegistry,BUILTIN_RUNTIME_DEFINITIONS} from "../src/runtime/registry.js";
import {FixtureNativeProcess} from "./fixtures/native-process.js";
import type {AgentRouting} from "../src/routing/service.js";

test("a channel marker inside an example cannot turn a nested draft into a live field",()=>{
  const inner='<channel|>\nReview this.\n\x60\x60\x60bm-form\n{"label":"Review"}';
  for(const outer of ["~~~markdown","~~~~text","\x60\x60\x60\x60markdown"]){
    const raw=outer+"\n"+inner;
    const stripped=stripLeadingMarkdownReasoning(raw);
    assert.equal(stripped,raw);
    assert.equal(normalizeControlWire(stripped,"draft","stop"),raw);
  }
  assert.equal(stripLeadingMarkdownReasoning("internal<channel|>\nVisible only.\n~~~text\nExample\n~~~"),"Visible only.\n~~~text\nExample\n~~~");
});
const raw="# Interactive practice\n\nChoose a value.\n\n```bm-ui\nconst [v,setV]=useState(2); return <Stack><Text text={v}/><Button label=\"Next\" onClick={()=>setV(v+1)}/></Stack>;\n```";
const html="# Example\n\n```bm-html\n<!doctype html><html><body><button>Test</button></body></html>\n```";
test("raw Markdown and advertised JSX/HTML are canonical reply text; malformed structure and unsafe fences never downgrade",()=>{
 for(const text of [raw,html,"# Heading\n\nOrdinary **Markdown**.","A code sample:\n```cs\nvar a = new { Value=1 };\n```"]){assert.equal(parseSourceFreeMarkdownReply(text).content,text);}
 assert.equal(parseSourceFreeMarkdownReply("<think>plan silently...</think>\n\n"+raw).content,raw);
 assert.equal(parseSourceFreeMarkdownReply("thought draft<channel|>\n"+raw).content,raw);
 for(const text of [raw.slice(0,-3),"<think>unclosed secret","{\"kind\":\"reply\",\"content\":\"partial",'```bm-ui\n{"kind":"reply"}\n```','```bm-ui\nreturn <Stack>;\n```','```bm-html\n<html><img src="https://example.invalid/x"></html>\n```',"I accessed your private files.","<script>alert(1)</script>","kind: tool"]){assert.throws(()=>parseSourceFreeMarkdownReply(text),/invalid_plain_chat_reply/,text.slice(0,90));}
});
test("Markdown mode only applies to explicitly negotiated auto/interactive source-free protocol",()=>{
 for(const uiMode of ["auto","interactive"]){const p=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:false,uiMode});assert.equal(p.wireFormat,"markdown");assert.doesNotMatch(careerProtocolInstructions(p),/Host output schema/);}
 for(const p of [careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:false,uiMode:"text"}),careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,uiMode:"auto",authorProfile:"program-region-experiment"}),careerTaskProtocol("resume_text_draft")]){assert.equal(p.wireFormat,undefined);assert.match(careerProtocolInstructions(p),/Host output schema/);}
});
test("real configured model resolver + Host Kernel direct Markdown and old JSON; incomplete and malformed remain non-delivered",async t=>{
 const folder=await mkdtemp(join(tmpdir(),"bm-markdown-wire-"));const kernel=new AgentTaskKernel({directory:folder,ownerId:"synthetic-markdown"});
 const access={session:"synthetic",valid:async()=>true};const config={kind:"model" as const,modelSettings:{provider:"openai-compatible" as const,model:"fixture",baseUrl:"https://example.invalid/v1",apiKey:"fixture"}};const binding=careerRuntimeBinding(config);
 const resolver=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:async()=>{}});
 let output=raw,finishReason="stop",sent=0;
 t.mock.method(globalThis,"fetch",async(_url:unknown,init?:RequestInit)=>{const request=JSON.parse(String(init?.body));sent++;assert.equal(request.response_format,undefined);assert.doesNotMatch(JSON.stringify(request.messages),/Host output schema/);return Response.json({id:"synthetic",object:"chat.completion",model:"fixture",choices:[{index:0,message:{role:"assistant",content:output},finish_reason:finishReason}]});});
 try{
  for(const [id,wire,finish,success] of [["raw",raw,"stop",true],["legacy",JSON.stringify({kind:"reply",content:raw}),"stop",true],["bad",raw.slice(0,-3),"stop",false],["truncated",raw,"length",false]] as const){
   output=wire;finishReason=finish;const content="请用虚构示例展示一个可交互的练习，不需要任何外部资料。";
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:content,idempotencyKey:"markdown-wire-"+id,consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content,uiMode:"interactive"}]}},access));
   const runtime=await resolver(config,access,task,async()=>{});const before=sent;
   // Resolver's streaming path expects SSE, so turn off provisional callback
   // only in this fixture; the production reasoner and acceptance stay real.
   const reasoner=runtime.reasoner;runtime.reasoner=(...args)=>{args[9]=false;return reasoner(...args);};
   await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},runtime,access);
   let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
   assert.equal(sent-before,1);assert.equal(done.usage.toolCalls,0);
   if(success){assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.reply?.content,raw);}else{assert.notEqual(done.status,"awaiting_answer");assert.equal(done.reply,undefined);}
  }
 }finally{resolver.close();await kernel.close();await rm(folder,{recursive:true,force:true});}
});

test("real native service/decoder/Host Kernel uses raw Markdown instruction without schema for all four admitted CLI adapters",async()=>{
 const folder=await mkdtemp(join(tmpdir(),"bm-native-markdown-wire-"));const kernel=new AgentTaskKernel({directory:join(folder,"tasks"),ownerId:"synthetic-native-markdown"});
 const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(d=>({...d,command:process.execPath,fallbackCommands:[]}))});await registry.discoverExecutables();
 const runner=new FixtureNativeProcess();runner.text=raw;const nativeTools=new NativeAccountTools({directory:join(folder,"accounts"),registry,runner});
 const access={session:"synthetic-native-markdown",valid:async()=>true};const resolver=createCareerTaskRuntimeResolver({nativeTools,routing:{} as AgentRouting,scan:async()=>{}});
 try{
  for(const [runtimeId,model] of [["opencode","fixture-model"],["codex","gpt-6.2-sol"],["claude-code","claude-sonnet-5"],["gemini-cli","gemini-4-flash-lite"]] as const){
   await nativeTools.authorizeApi(runtimeId,{mode:"api-key",apiKey:"fixture-only",model,consent:true},access);
   const config={kind:"native" as const,runtimeId,model};const binding=careerRuntimeBinding(config);const content="请用虚构示例展示一个可交互的练习，不需要联网或读取任何文件。";
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:content,idempotencyKey:"markdown-wire-"+runtimeId,consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content,uiMode:"interactive"}]}},access));
   const runtime=await resolver(config,access,task,async()=>{});const before=runner.executions.length;
   await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},runtime,access);let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
   assert.equal(done.status,"awaiting_answer",`${runtimeId}: ${done.error}`);assert.equal(done.reply?.content,raw);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);assert.equal(runner.executions.length-before,1);
   assert.doesNotMatch(runner.executions.at(-1)!.stdin!,/Host output schema/);assert.match(runner.executions.at(-1)!.stdin!,/ordinary Markdown directly/);runtime.release?.();
  }
 }finally{resolver.close();await kernel.close();await nativeTools.close();await rm(folder,{recursive:true,force:true});}
});

test("legacy JSON envelope with unescaped prose quotes repairs cleanly under markdownWire mode",async()=>{
 const folder=await mkdtemp(join(tmpdir(),"bm-markdown-json-repair-"));const kernel=new AgentTaskKernel({directory:folder,ownerId:"synthetic-json-repair"});
 const access={session:"synthetic",valid:async()=>true};const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 const unescaped='{"kind":"reply","content":"Review note:\n**Original:** "The release was postpone."\n\nSay "hello", then finish."}';
 try{
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:"rewrite",idempotencyKey:"json-repair-md",consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content:"帮我练习改写这段虚构英文句子，不需要任何外部资料。",uiMode:"auto"}]}},access));
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"fixture-json-repair",supportsChatPlanning:true,directFreeChatFastPath:true,reasoner:async()=>({text:unescaped,finishReason:"stop"})},access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"awaiting_answer",done.error);
  assert.match(done.reply?.content??"",/"The release was postpone\."/);
 }finally{await kernel.close();await rm(folder,{recursive:true,force:true});}
});

test("graceful waitForIdle lets in-flight free_chat finish cleanly while timeout interrupts cleanly",async()=>{
 const folder=await mkdtemp(join(tmpdir(),"bm-graceful-drain-"));const kernel=new AgentTaskKernel({directory:folder,ownerId:"synthetic-drain"});
 const access={session:"synthetic",valid:async()=>true};const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 try{
  const task1=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:"drain",idempotencyKey:"drain-ok",consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content:"模拟一次英文每日站会，无需读取任何资料。",uiMode:"auto"}]}},access));
  await kernel.run(task1.id,"start",{expectedRevision:task1.revision,sourceFingerprint:task1.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"fixture-drain",supportsChatPlanning:true,directFreeChatFastPath:true,reasoner:async()=>{await new Promise(r=>setTimeout(r,180));return {text:"Hi! How did the caching fix go yesterday?",finishReason:"stop"};}},access);
  const drained=await kernel.waitForIdle(2_000);
  assert.equal(drained,true);
  const done1=FreeChatTaskSchema.parse(await kernel.readTask(task1.id));
  assert.equal(done1.status,"awaiting_answer",done1.error);

  const task2=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:"timeout",idempotencyKey:"drain-timeout",consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u2",role:"user",content:"模拟另一次英文每日站会，无需读取任何资料。",uiMode:"auto"}]}},access));
  await kernel.run(task2.id,"start",{expectedRevision:task2.revision,sourceFingerprint:task2.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"fixture-drain",supportsChatPlanning:true,directFreeChatFastPath:true,reasoner:async(_p,signal)=>{await new Promise<void>(resolve=>{const t=setTimeout(resolve,500);signal.addEventListener("abort",()=>{clearTimeout(t);resolve();},{once:true});});return {text:"late",finishReason:"stop"};}},access);
  const timedOut=await kernel.waitForIdle(20);
  assert.equal(timedOut,false);
  await kernel.close();
  const reopened=new AgentTaskKernel({directory:folder,ownerId:"synthetic-drain"});
  try{
   const done2=FreeChatTaskSchema.parse(await reopened.readTask(task2.id));
   assert.equal(done2.status,"interrupted");
   assert.equal(done2.error,"host_stopped");
  }finally{await reopened.close();}
 }finally{await kernel.close();await rm(folder,{recursive:true,force:true});}
});

test("raw UI failure keeps safe text with an explicit partial receipt and never replays a turn even with available budget",async()=>{
 const folder=await mkdtemp(join(tmpdir(),"bm-markdown-partial-"));const kernel=new AgentTaskKernel({directory:folder,ownerId:"synthetic-markdown-partial"});
 const access={session:"synthetic",valid:async()=>true};const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 const safeText="## Reading practice\n\nRead the fictional handoff message and identify its main point.";
 const cases=[
  {id:"empty",raw:safeText+"\n\n```bm-ui fence\n```",partial:true},
  {id:"missing-editor",raw:safeText+"\n\n```bm-ui\nreturn <Text text=\"Static content\"/>;\n```",partial:true},
  {id:"unsafe-fence",raw:safeText+"\n\n```bm-html\n<script>fetch('https://example.invalid/PRIVATE_MARKER')</script>\n```",partial:true},
  {id:"unsafe-prose",raw:"I accessed your private files. PRIVATE_MARKER\n\n```bm-ui fence\n```",partial:false},
  {id:"unclosed",raw:safeText+"\n\n```bm-ui\nconst privateMarker='PRIVATE_MARKER';",partial:false},
  {id:"truncated",raw:safeText+"\n\n```bm-ui fence\n```",finishReason:"length",partial:false},
 ] as const;
 try{
  for(const item of cases){
   const content=item.id==="missing-editor"?"请设计可直接输入英文原稿的编辑器，可修改并重置本地草稿，无需任何外部信息。":"请设计可直接操作的虚构英文读写练习，无需任何外部信息。";
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:content,idempotencyKey:"markdown-partial-"+item.id,consent:true,runtimeBinding:binding,budget:{maxModelCalls:3,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content,uiMode:"interactive"}]}},access));let sent=0;
   await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"fixture-markdown",supportsChatPlanning:true,directFreeChatFastPath:true,reasoner:async()=>{sent++;return {text:item.raw,finishReason:"finishReason" in item?item.finishReason:"stop"};}},access);
   let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
   assert.equal(sent,1,item.id);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);
   if(item.partial){assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.reply?.meta?.completeness,"partial");assert.deepEqual(done.reply?.documentFailure,{kind:"partial",rejected:[0]});assert.match(done.reply?.content??"",/已停止自动重试/);assert.ok(done.reply?.content.endsWith(safeText));assert.equal(done.reply?.blocks?.length??0,0);assert.doesNotMatch(done.reply?.content??"",/PRIVATE_MARKER|```|<script>/);}
   else{assert.notEqual(done.status,"awaiting_answer");assert.equal(done.reply,undefined);}
  }
 }finally{await kernel.close();await rm(folder,{recursive:true,force:true});}
});
