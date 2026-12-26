import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {buildCompactUiCatalogPrompt,careerRuntimeBinding,FreeChatTaskSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {admitsCloudPresentation} from "../src/kernel/conversation-preparation.js";
import {isBoundSourceFreeNativeReply} from "../src/kernel/source-free-native-capability.js";
import {createCareerTaskRuntimeResolver} from "../src/tasks/runtime.js";
import {NativeAccountTools} from "../src/native-tools/service.js";
import {RuntimeRegistry, BUILTIN_RUNTIME_DEFINITIONS} from "../src/runtime/registry.js";
import {FixtureNativeProcess} from "./fixtures/native-process.js";
import type {AgentRouting} from "../src/routing/service.js";

test("resolved native OpenCode JSON capability admits scope-first reply without asserting cloud location",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-native-sourcefree-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"synthetic-native"});
 const access={session:"synthetic-session",valid:async()=>true};
 let calls=0, authorized=true;let lastPrompt="";
 const nativeTools={authorizationFingerprint:async()=>{if(!authorized)throw Error("synthetic revoked");return "synthetic-pin";},reasoner:async()=>async(prompt:string)=>{calls++;lastPrompt=prompt;return JSON.stringify({kind:"reply",content:"纯虚构说明。"});},watchTurn:()=>()=>{}} as unknown as NativeAccountTools;
 const resolve=createCareerTaskRuntimeResolver({nativeTools,routing:{} as AgentRouting,scan:async()=>{}});
 const before=process.env.BETTERME_DIRECT_FREE_CHAT;delete process.env.BETTERME_DIRECT_FREE_CHAT;
 const selected={kind:"native" as const,runtimeId:"opencode",model:"synthetic"};
 const binding=careerRuntimeBinding(selected);
 const releases:(()=>void)[]=[];
 try{
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic-native",objective:"synthetic",idempotencyKey:"synthetic-native-reply",consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content:"解释虚构原理。不需要联网或读取任何文件。"}]}},access));
  assert.equal(binding.location,"unknown");assert.equal(admitsCloudPresentation(task,undefined,undefined),false);
  const runtime=await resolve(selected,access,task,async()=>{});if(runtime.release)releases.push(runtime.release);
  const capability=runtime.sourceFreeNativeReply;assert.deepEqual(capability,{kind:"opencode-json-oneshot-v1",bindingId:binding.id});
  assert.equal(admitsCloudPresentation(task,undefined,undefined,capability),true);
  assert.equal(admitsCloudPresentation(task,undefined,"0",capability),false);
  assert.equal(admitsCloudPresentation({...task,runtimeBinding:{...binding,id:"other-model"}},undefined,undefined,capability),false);
  assert.equal(admitsCloudPresentation({...task,runtimeBinding:{...binding,location:"local"}},undefined,undefined,capability),false);
  assert.equal(admitsCloudPresentation({...task,conversation:{...task.conversation,context:{currentJob:{title:"PRIVATE"}}}},undefined,undefined,capability),false);
  for(const content of ["普通说明。","无需联网，但是实际投递简历。","输出2份报告。无需联网。"]){assert.equal(admitsCloudPresentation({...task,conversation:{messages:[{id:"u",role:"user",content}]}},undefined,undefined,capability),false);}
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);assert.equal(calls,1);assert.equal(done.runtimeBinding.location,"unknown");assert.match(lastPrompt,/No forced block for ordinary text/);
  assert.ok(lastPrompt.includes(buildCompactUiCatalogPrompt("auto")));
  assert.match(lastPrompt,/choose exactly one/i);
  for(const runtimeId of ["unknown-adapter"]){const config={kind:"native" as const,runtimeId};const other=await resolve(config,access,{id:"other-"+runtimeId,runtimeBinding:careerRuntimeBinding(config)},async()=>{});if(other.release)releases.push(other.release);assert.equal(other.sourceFreeNativeReply,undefined);}
  authorized=false;await assert.rejects(resolve(selected,access,{id:"revoked",runtimeBinding:binding},async()=>{}),/synthetic revoked/);assert.equal(calls,1);
 }finally{if(before===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=before;for(const release of releases)release();await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("resolved Codex account runs explicit source-free reply through actual native service, decoder and kernel in one call",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-codex-sourcefree-"));
 const kernel=new AgentTaskKernel({directory:join(directory,"kernel"),ownerId:"synthetic-codex"});
 const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(definition=>({...definition,command:process.execPath,fallbackCommands:[]}))});
 await registry.discoverExecutables();
 const runner=new FixtureNativeProcess();runner.text=JSON.stringify({kind:"reply",content:"纯虚构说明。"});
 const nativeTools=new NativeAccountTools({directory:join(directory,"accounts"),registry,runner});
 const access={session:"synthetic-codex-session",valid:async()=>true};
 const resolve=createCareerTaskRuntimeResolver({nativeTools,routing:{} as AgentRouting,scan:async()=>{}});
 const before=process.env.BETTERME_DIRECT_FREE_CHAT;delete process.env.BETTERME_DIRECT_FREE_CHAT;
 let release:(()=>void)|undefined;
 try{
  await nativeTools.authorizeApi("codex",{mode:"api-key",apiKey:"synthetic-fixture-key",model:"gpt-6.2-sol",consent:true},access);
  const selected={kind:"native" as const,runtimeId:"codex",model:"gpt-6.2-sol",effort:"medium" as const};
  const binding=careerRuntimeBinding(selected);
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fixture",idempotencyKey:"fixture-codex-sourcefree",consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60_000},conversation:{messages:[{id:"u",role:"user",content:"解释虚构原理。不需要联网或读取任何文件。"}]}},access));
  const runtime=await resolve(selected,access,task,async()=>{});release=runtime.release;
  const capability=runtime.sourceFreeNativeReply;assert.deepEqual(capability,{kind:"codex-json-oneshot-v1",bindingId:binding.id});
  assert.equal(admitsCloudPresentation(task,undefined,undefined,capability),true);
  assert.equal(admitsCloudPresentation({...task,conversation:{messages:[{id:"u",role:"user",content:"普通说明。"}]}},undefined,undefined,capability),false);
  assert.equal(admitsCloudPresentation({...task,conversation:{...task.conversation,context:{currentJob:{title:"PRIVATE"}}}},undefined,undefined,capability),false);
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"awaiting_answer",done.error);assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);assert.equal(runner.executions.length,1);
  assert.equal(done.runtimeBinding.location,"unknown");
  const launch=runner.executions[0]!;assert.ok(launch.args.includes('model_reasoning_effort="medium"'));
  assert.match(launch.stdin!,/No forced block for ordinary text/);assert.match(launch.stdin!,/Host output schema:/);
 }finally{if(before===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=before;release?.();await kernel.close();await nativeTools.close();await rm(directory,{recursive:true,force:true});}
});

test("verified native direct reply keeps ordinary Markdown in one call but never hides invalid protocol or missing presentation",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-native-markdown-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"synthetic-native-markdown"});
 const access={session:"synthetic-session",valid:async()=>true};
 const selected={kind:"native" as const,runtimeId:"opencode",model:"synthetic"};
 const binding=careerRuntimeBinding(selected);
 const before=process.env.BETTERME_DIRECT_FREE_CHAT;delete process.env.BETTERME_DIRECT_FREE_CHAT;
 const ordinary="Help me practice workplace English. Do not use any external sources.";
 const prose="## Quick practice\n\nData: fictional examples.\n\n**Choose a natural phrase:**\n\n- A. Could you clarify the deadline?\n- B. What deadline you mean?\n\nTry A or B, then tell me why.";
 async function run(id:string,content:string,output:string|{text:string;finishReason:string},approved=true){
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fixture",idempotencyKey:id,consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content}]}},access));
  let calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},{
   runtimeFingerprint:"synthetic-native-markdown",
   supportsChatPlanning:true,
   ...(approved?{sourceFreeNativeReply:{kind:"opencode-json-oneshot-v1" as const,bindingId:binding.id}}:{}),
   reasoner:async()=>{calls++;return output;},
  },access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(calls,1,id);assert.equal(done.usage.modelCalls,1,id);assert.equal(done.usage.toolCalls,0,id);
  return done;
 }
 try{
  const text=await run("natural-markdown",ordinary,{text:prose,finishReason:"stop"});
  assert.equal(text.status,"awaiting_answer",text.error);
  assert.equal(text.reply?.content,prose);
  assert.equal(text.reply?.actions?.length??0,0);
  assert.equal(text.reply?.blocks?.length??0,0);
  assert.equal(text.reply?.meta?.completeness,"complete");
  assert.ok(!text.events.some(e=>e.chatActivity?.stage==="retry"));
  const invalids=[
   {id:"malformed-json",output:'{"kind":"reply","content":"Partial text.'},
   {id:"embedded-wire",output:'Here is a result. {"kind":"reply","content":"unsealed"}'},
   {id:"yaml-wire",output:'kind: reply\ncontent: incomplete protocol'},
   {id:"fenced-wire",output:'```json\n{"kind":"reply","content":"unfinished"\n```'},
   {id:"tool-expression",output:"read_file('/fixture/private')"},
   {id:"truncated-tool-tag",output:"Result preview. <tool_call"},
   {id:"reserved-wire-token",output:"Next step: load_skills"},
   {id:"embedded-array",output:"Result: [1, 2, 3]"},
   {id:"embedded-string-array",output:'Result: ["unsealed"]'},
   {id:"private-claim",output:"I have read your private files and saved the changes."},
   {id:"claimed-send",output:"我已发送邮件。"},
   {id:"action-json",output:JSON.stringify({kind:"reply",content:"A",actions:[{type:"resume_share_request",title:"Private"}]})},
  ];
  for(const fixture of invalids){
   const rejected=await run(fixture.id,ordinary,fixture.output);
   assert.notEqual(rejected.reply?.content,fixture.output,fixture.id);
   assert.notEqual(rejected.reply?.meta?.completeness,"complete",fixture.id);
  }
  const explicit=await run("missing-surface","Provide an interactive diagram in this answer. Do not use any external sources.",prose);
  assert.notEqual(explicit.reply?.content,prose);
  assert.notEqual(explicit.reply?.meta?.completeness,"complete");
  const unknown=await run("unverified-native",ordinary,prose,false);
  assert.notEqual(unknown.reply?.content,prose);
  assert.notEqual(unknown.reply?.meta?.completeness,"complete");
  const clipped=await run("incomplete",ordinary,{text:prose,finishReason:"length"});
  assert.notEqual(clipped.reply?.meta?.completeness,"complete");
 }finally{if(before===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=before;await kernel.close();await rm(directory,{recursive:true,force:true});}
});

for(const [runtimeId,model,kind] of [
 ["gemini-cli","gemini-4-flash-lite","gemini-cli-json-oneshot-v1"],
 ["claude-code","claude-sonnet-5","claude-code-json-oneshot-v1"],
] as const)test("resolved isolated "+runtimeId+" answers a source-free turn in one native dispatch",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-"+runtimeId+"-sourcefree-"));
 const kernel=new AgentTaskKernel({directory:join(directory,"kernel"),ownerId:"synthetic-"+runtimeId});
 const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(definition=>({...definition,command:process.execPath,fallbackCommands:[]}))});
 await registry.discoverExecutables();
 const runner=new FixtureNativeProcess();
 const prose="## Practice\n\nChoose the natural phrase.\n\n- Could you clarify the deadline?\n- What deadline you mean?";
 runner.text=prose;
 const nativeTools=new NativeAccountTools({directory:join(directory,"accounts"),registry,runner});
 const access={session:"synthetic-"+runtimeId+"-session",valid:async()=>true};
 const resolve=createCareerTaskRuntimeResolver({nativeTools,routing:{} as AgentRouting,scan:async()=>{}});
 const before=process.env.BETTERME_DIRECT_FREE_CHAT;delete process.env.BETTERME_DIRECT_FREE_CHAT;
 let release:(()=>void)|undefined;
 try{
  await nativeTools.authorizeApi(runtimeId,{mode:"api-key",apiKey:"synthetic-fixture-key",model,consent:true},access);
  const selected={kind:"native" as const,runtimeId,model};
  const binding=careerRuntimeBinding(selected);
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fixture",idempotencyKey:"fixture-"+runtimeId+"-sourcefree",consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60_000},conversation:{messages:[{id:"u",role:"user",content:"Help me practice workplace English. Do not use any external sources."}]}},access));
  const runtime=await resolve(selected,access,task,async()=>{});release=runtime.release;
  const capability=runtime.sourceFreeNativeReply;assert.deepEqual(capability,{kind,bindingId:binding.id});
  assert.equal(admitsCloudPresentation(task,undefined,undefined,capability),true);
  assert.equal(admitsCloudPresentation(task,undefined,undefined,{kind:"codex-json-oneshot-v1",bindingId:binding.id}),false,"a different native adapter cannot borrow this binding");
  assert.equal(admitsCloudPresentation({...task,runtimeBinding:{...binding,id:"native:"+runtimeId+":different-model"}},undefined,undefined,capability),false);
  assert.equal(isBoundSourceFreeNativeReply(capability,{...binding,location:"cloud"}),false);
  assert.equal(isBoundSourceFreeNativeReply(capability,{...binding,id:"unified:"+runtimeId+":1"}),false);
  assert.equal(admitsCloudPresentation({...task,conversation:{messages:[{id:"u",role:"user",content:"Plain reply, no explicit scope statement."}]}},undefined,undefined,capability),false);
  assert.equal(admitsCloudPresentation({...task,conversation:{...task.conversation,context:{sharedMemory:"SYNTHETIC PRIVATE"}}},undefined,undefined,capability),false);
  assert.equal(admitsCloudPresentation({...task,conversation:{messages:[{id:"u",role:"user",content:"Do not use external tools, but read my files."}]}},undefined,undefined,capability),false);
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},runtime,access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"awaiting_answer",done.error);
  assert.equal(done.reply?.content,prose);
  assert.equal(done.reply?.actions?.length??0,0);
  assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);assert.equal(runner.executions.length,1);
  assert.equal(done.runtimeBinding.location,"unknown");
  const launch=runner.executions[0]!;
  assert.match(launch.stdin!,/No forced block for ordinary text/);
  assert.match(launch.stdin!,/Host output schema:/);
  assert.ok(launch.stdin!.includes(buildCompactUiCatalogPrompt("auto")));
  if(runtimeId==="gemini-cli"){assert.ok(launch.args.includes("--policy"));assert.ok(launch.args.includes("stream-json"));}
  else{assert.ok(launch.args.includes("--tools"));assert.ok(launch.args.includes("--strict-mcp-config"));assert.ok(launch.args.includes("--no-session-persistence"));}
 }finally{if(before===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=before;release?.();await kernel.close();await nativeTools.close();await rm(directory,{recursive:true,force:true});}
});
