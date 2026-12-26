import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { NativeOutput, type NativeId } from "../src/native-tools/adapters.js";
import { NativeAccountTools } from "../src/native-tools/service.js";
import type { NativeDispatchReceipt } from "../src/tasks/provider-observation.js";
import { assertNativeReplySafe } from "../src/native-tools/reply-observation.js";
import { RuntimeRegistry, BUILTIN_RUNTIME_DEFINITIONS } from "../src/runtime/registry.js";
import { FixtureNativeProcess, nativeFrames } from "./fixtures/native-process.js";
import type { NativeProcessInput } from "../src/native-tools/process.js";

const key = "synthetic-progress-secret-123456";
const reply = JSON.stringify({ kind:"reply", content:"Fixture", blocks:[{kind:"calculator", title:"Synthetic", inputs:[{id:"n",label:"N",min:1,max:10,defaultValue:3}], outputs:[{label:"Total",formula:"n*2"}]}] });
const line = (event: unknown) => JSON.stringify(event) + "\n";
const lease = { session:"fixture-session", valid:async()=>true };
const select = (input: NativeProcessInput): NativeId => input.args[0]==="exec" ? "codex" : input.args[0]==="run" ? "opencode" : input.args.includes("--print") ? "claude-code" : "gemini-cli";

class StagedRunner extends FixtureNativeProcess {
  entered = Promise.withResolvers<void>();
  release = Promise.withResolvers<void>();
  override async run(input: NativeProcessInput) {
    if (input.args.includes("--help") || input.environment?.["BETTERME_NATIVE_API_KEY"]==="betterme-offline-preflight-only" || input.args.includes("--device-auth")) return super.run(input);
    this.executions.push(input);
    const id = select(input);
    const frames = nativeFrames(id, this.text).trimEnd().split("\n");
    const before = frames.slice(0,-1).join("\n")+"\n";
    input.onOutput?.(before);
    this.entered.resolve();
    await this.release.promise;
    input.onOutput?.(frames.at(-1)!+"\n");
    return before+frames.at(-1)!+"\n";
  }
}

async function setup() {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"betterme-native-progress-"));
  const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(definition=>({...definition,command:process.execPath,fallbackCommands:[]}))});
  await registry.discoverExecutables();
  const runner=new StagedRunner(); runner.text=reply;
  const service=new NativeAccountTools({directory, registry, runner});
  return { runner, service, async close(){runner.release.resolve();await service.close();await fs.rm(directory,{recursive:true,force:true});}};
}

for(const id of ["codex","opencode","gemini-cli","claude-code"] as const) {
  test(id+" sends only accepted answer frames, with Claude waiting for the genuine result", {timeout:10_000}, async()=>{
    const f=await setup();
    try {
      await f.service.authorizeApi(id,{mode:"api-key",model:"synthetic",apiKey:key,consent:true},lease);
      const reason=await f.service.reasoner(id,lease);
      const observed:string[]=[];
      let receipt:NativeDispatchReceipt|undefined;
      const answer=reason("fixture",new AbortController().signal,undefined,r=>{receipt=r;},undefined,delta=>observed.push(delta));
      await f.runner.entered.promise;
      for(let i=0;i<100 && id!=="claude-code" && !observed.length;i++)await delay(2);
      if(id==="claude-code") assert.deepEqual(observed,[]);
      else assert.equal(observed.join(""),reply,"already accepted frame is observed before terminal frame");
      f.runner.release.resolve();
      assert.equal(await answer,reply);
      assert.equal(observed.join(""),reply,"no duplicate or artificial character stream");
      assert.equal(f.runner.executions.length,1);
      assert.equal(f.runner.executions[0]?.noProgressTimeoutMs,60_000);
      assert.ok((f.runner.executions[0]?.progressVersion?.()??0)>0);
      const timing=receipt?.timeline;
      assert.ok(timing);
      assert.equal(timing.deliveryPolicy,id==="claude-code"?"terminal_only":"accepted_fragments");
      assert.equal(timing.basis,"local_runner_admission");
      assert.ok(timing.runnerReturnedMs!==null&&timing.terminalFrameMs!==null&&timing.firstHostReplyReleaseMs!==null);
      if(id==="claude-code"){assert.equal(timing.firstPreterminalTextFrameMs,null);assert.ok(timing.firstHostReplyReleaseMs>=timing.runnerReturnedMs);}
      else assert.ok(timing.firstPreterminalTextFrameMs!==null&&timing.firstHostReplyReleaseMs<=timing.terminalFrameMs);
      assert.doesNotMatch(JSON.stringify(timing),/synthetic|fixture|secret/);
    } finally { await f.close(); }
  });
}

test("native watchdog advances only on accepted milestones, not raw fragments, echoes or Claude metadata",()=>{
  const codex=new NativeOutput("codex");codex.feed(line({type:"thread.started"})+line({type:"turn.started"}));
  assert.equal(codex.observedProgress,"step_started");const c0=codex.progressVersion;
  const reasoning={type:"item.updated",item:{type:"reasoning",text:"synthetic private"}};
  codex.feed(line(reasoning).slice(0,-1));assert.equal(codex.progressVersion,c0);codex.feed("\n");assert.equal(codex.progressVersion,c0+1);
  codex.feed(line(reasoning));assert.equal(codex.progressVersion,c0+1);assert.equal(codex.acceptedReply,"");assert.equal(codex.observedProgress,"reasoning_frame");
  const claude=new NativeOutput("claude-code");const metadata={type:"system",subtype:"thinking_tokens",session_id:"synthetic",uuid:"synthetic",estimated_tokens:10,estimated_tokens_delta:10};
  claude.feed(line({type:"system",subtype:"init",tools:[],mcp_servers:[],plugins:[],session_id:"synthetic"}));
  const a0=claude.progressVersion;claude.feed(line(metadata));assert.equal(claude.progressVersion,a0);assert.equal(claude.observedProgress,"session_initialized");
  const assistant={type:"assistant",message:{content:[{type:"thinking",thinking:"synthetic private"}]}};
  claude.feed(line(assistant)+line(assistant)+line(metadata));assert.equal(claude.progressVersion,a0+1);
  assert.equal(claude.observedProgress,"assistant_frame");assert.equal(claude.acceptedReply,"");assert.throws(()=>claude.feed(line({type:"assistant",message:{content:[{type:"tool_use"}]}})),/native_tools_denied/);
  const gemini=new NativeOutput("gemini-cli");gemini.feed(line({type:"init"}));const g0=gemini.progressVersion;
  gemini.feed(line({type:"message",role:"user",content:"echo"})+line({type:"message",role:"assistant",content:""}));assert.equal(gemini.progressVersion,g0);
  gemini.feed(line({type:"message",role:"assistant",content:"fixture"}));assert.equal(gemini.progressVersion,g0+1);assert.equal(gemini.observedProgress,"answer_fragment");
});

test("escaped secrets, private reasoning and denied tool frames are not accepted as previews",()=>{
  const escaped = key.split("").map(char=>"\\u"+char.charCodeAt(0).toString(16).padStart(4,"0")).join("");
  assert.throws(()=>assertNativeReplySafe('{"kind":"reply","content":"'+escaped+'"}',[key]),/sensitive_output/);
  const output=new NativeOutput("codex");
  output.feed(line({type:"thread.started"})+line({type:"turn.started"})+line({type:"item.completed",item:{type:"reasoning",text:key}}));
  assert.equal(output.acceptedReply,"");
  assert.throws(()=>output.feed(line({type:"item.completed",item:{type:"command_execution",command:"fixture"}})),/native_tools_denied/);
});

test("lease revoked before asynchronous observation drops the preview and rejects the caller",{timeout:10_000},async()=>{
  const f=await setup();
  let valid=true;
  const scoped={session:"revoked-fixture",valid:async()=>valid};
  try {
    await f.service.authorizeApi("opencode",{mode:"api-key",model:"synthetic",apiKey:key,consent:true},scoped);
    const reason=await f.service.reasoner("opencode",scoped);
    let calls=0;
    // Synchronous runner emits an accepted frame, immediately revokes the lease,
    // and only then returns control to the queued observation check.
    const original=f.runner.run.bind(f.runner);
    f.runner.run=async input=>{
      if (input.args[0]!=="run" || input.args.includes("--help")) return original(input);
      const frames=nativeFrames("opencode",reply);
      valid=false; input.onOutput?.(frames); return frames;
    };
    await assert.rejects(reason("fixture",new AbortController().signal,undefined,undefined,undefined,()=>calls++),/identity_changed/);
    assert.equal(calls,0);
  } finally { await f.close(); }
});

test("native OAuth refresh token is checked before the first callback or committed reply",{timeout:10_000},async()=>{
  const f=await setup(), refreshed="synthetic-refreshed-token-0123456789";
  try {
    await f.service.startDeviceLogin(lease);
    for(let i=0;i<100&&(await f.service.loginStatus(lease)).state==="pending";i++)await delay(2);
    assert.equal((await f.service.loginStatus(lease)).state,"complete");
    const reason=await f.service.reasoner("codex",lease);
    const original=f.runner.run.bind(f.runner);
    f.runner.run=async input=>{
      if(input.args[0]!=="exec"||input.args.includes("--help"))return original(input);
      const text=JSON.stringify({kind:"reply",content:refreshed});
      const wire=nativeFrames("codex",text);
      input.onOutput?.(wire);
      // New token did not exist at process start.
      await fs.writeFile(path.join(input.directory,"codex","auth.json"),JSON.stringify({auth_mode:"chatgpt",tokens:{access_token:refreshed,refresh_token:"synthetic-refreshed-other-token"}}),{mode:0o600});
      return wire;
    };
    let callbacks=0;
    await assert.rejects(reason("fixture",new AbortController().signal,undefined,undefined,undefined,()=>callbacks++),/sensitive_output/);
    assert.equal(callbacks,0);
  }finally{await f.close();}
});

test("OpenCode incomplete results classify the missing protocol milestone without persisting provider content",()=>{
  const start=line({type:"step_start"}), finish=line({type:"step_finish",part:{reason:"stop"}});
  const privateReasoning="synthetic-private-reasoning";
  const cases=[
    {wire:"",code:"incomplete_result_missing_initialization"},
    {wire:start+line({type:"text",part:{text:"synthetic-preview"}}),code:"incomplete_result_missing_terminal"},
    {wire:start+line({type:"reasoning",part:{text:privateReasoning}})+finish,code:"incomplete_result_empty_answer"},
  ];
  for(const {wire,code} of cases){
    const output=new NativeOutput("opencode");
    output.feed(wire);
    assert.throws(()=>output.finish(), error => error instanceof Error && error.message===code && !error.message.includes(privateReasoning));
  }
  const complete=new NativeOutput("opencode");
  complete.feed(start+line({type:"text",part:{text:reply}})+finish);
  assert.equal(complete.finish(),reply);
});
