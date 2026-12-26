import assert from "node:assert/strict";
import test,{type TestContext} from "node:test";
import {EventEmitter} from "node:events";
import type {IncomingMessage,ServerResponse} from "node:http";
import https from "node:https";
import {Socket} from "node:net";
import {Readable} from "node:stream";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ModelProfileVault } from "../src/model-profiles/vault.js";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import { NativeAccountTools } from "../src/native-tools/service.js";
import {codexRelayHandler,consumeCodexRelayAnswer,createCodexRelayPlan,type CodexRelayPlan} from "../src/native-tools/codex-public-relay.js";
import { RuntimeRegistry, BUILTIN_RUNTIME_DEFINITIONS } from "../src/runtime/registry.js";
import type {NativeProcessInput} from "../src/native-tools/process.js";
import {nativeDispatchIdentity} from "../src/native-tools/dispatch-observation.js";
import { FixtureNativeProcess } from "./fixtures/native-process.js";
const lease={session:"fixture-session",valid:async()=>true};
const config={provider:"openai-compatible" as const,baseUrl:"https://api.openai.com/v1",model:"gpt-6.2-sol",apiKey:"synthetic-vault-only-key",temperature:0.3};

// Exercise the real one-shot relay with in-memory TLS response bytes. No
// public "verified" flag or fixture shortcut may grant a model receipt.
const codexItem=(text:string,id="msg_private_id")=>({id,type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text}]});
const codexTerminal=(items:object[],id="response_private_id")=>({
  type:"response.completed",response:{model:config.model,id,status:"completed",output:items},
});
async function relayFrames(t:TestContext,plan:CodexRelayPlan,events:object[]){
  const wire=events.map(value=>"data: "+JSON.stringify(value)+"\n\n").join("");
  const upstream=Object.assign(Readable.from([Buffer.from(wire)]),{statusCode:200,headers:{"content-type":"text/event-stream"}});
  const request=t.mock.method(https,"request",(_options:unknown,receive:(response:unknown)=>void)=>
    Object.assign(new EventEmitter(),{end:()=>receive(upstream)}));
  const body={model:plan.model,stream:true,store:false,reasoning:{effort:plan.effort},
    input:[{type:"message",role:"user",content:[{type:"input_text",text:"fixture"}]}]};
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{
    method:"POST",url:"http://betterme.invalid/v1/responses",
    headers:{host:"betterme.invalid","content-type":"application/json","proxy-authorization":"Basic fixture",authorization:"Bearer "+plan.nonce},
  });
  let terminal=false;
  const res=Object.assign(new EventEmitter(),{
    headersSent:false,writeHead:()=>{res.headersSent=true;},write:()=>true,destroy:()=>{},
    end:(chunk:string)=>{terminal=chunk.includes("response.completed");},
  });
  try{
    const handler=codexRelayHandler(plan,"Basic fixture",async()=>new Socket());
    await handler(req as unknown as IncomingMessage,res as unknown as ServerResponse);
    assert.equal(request.mock.callCount(),1);
    return terminal;
  }finally{request.mock.restore();}
}

test("Codex relay refuses conflicting response, item and part evidence before forwarding a terminal frame",async t=>{
  const created={type:"response.created",response:{model:config.model,id:"response_private_id",status:"in_progress",output:[]}};
  const first=codexItem("One_private"),second=codexItem("Two_private");
  const scope={item_id:first.id,output_index:0,content_index:0};
  const delta={type:"response.output_text.delta",...scope,delta:"One_private"};
  const done={type:"response.output_item.done",output_index:0,item:first};
  for(const events of [
    [created,codexTerminal([first],"different_id")],
    [created,{type:"response.completed",response:{model:config.model,status:"completed",output:[first]}}],
    [created,{...delta,model:"different_model"},codexTerminal([first])],
    [created,{...delta,response_id:"different_id"},codexTerminal([first])],
    [created,delta,codexTerminal([second])],
    [{type:delta.type,delta:delta.delta},codexTerminal([second])],
    [created,delta,codexTerminal([codexItem(delta.delta,"different_id")])],
    [created,{...delta,content_index:1},codexTerminal([first])],
    [created,delta,{type:"response.output_text.done",...scope,text:"Two_private"},codexTerminal([first])],
    [created,{type:"response.content_part.done",...scope,part:first.content[0]},codexTerminal([second])],
    [created,done,codexTerminal([second])],
    [created,done,codexTerminal([])],
    [created,done,codexTerminal([first,first])],
    [created,codexTerminal([first]),delta],
  ]){
    const plan=createCodexRelayPlan(config.model,undefined,config.apiKey);
    assert.equal(await relayFrames(t,plan,events),false);
    assert.equal(plan.reportedModel,undefined);
    assert.doesNotMatch(JSON.stringify(plan),/private|synthetic-vault/);
  }
  for(const events of [
    [codexTerminal([first])],
    [created,{...delta,delta:"One"},{...delta,delta:"_private"},done,codexTerminal([first])],
    [created,{...delta,output_index:1},codexTerminal([{type:"reasoning",summary:[]},first])],
  ]){
    const plan=createCodexRelayPlan(config.model,undefined,config.apiKey);
    assert.equal(await relayFrames(t,plan,events),true);
    assert.equal(plan.reportedModel,config.model);
    assert.doesNotMatch(JSON.stringify(plan),/private|synthetic-vault/);
    assert.equal(consumeCodexRelayAnswer(plan,delta.delta),true);
    assert.equal(consumeCodexRelayAnswer(plan,delta.delta),false);
    assert.throws(()=>codexRelayHandler(plan,"Basic fixture",async()=>new Socket()),/^Error: invalid_request$/);
  }
});

test("Codex saved profile requires a one-shot relay result matching the CLI, with or without previews",async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"bm-codex-receipt-"));
  const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(d=>({...d,command:process.execPath,fallbackCommands:[]}))});
  await registry.discoverExecutables();
  const vault=new ModelProfileVault({ownerId:"synthetic",directory,encryption:createTestCredentialEncryption()});
  const profile=await vault.save(config);
  const runner=new FixtureNativeProcess();
  const native=new NativeAccountTools({directory:path.join(directory,"native"),registry,runner,modelProfileVault:vault});
  t.after(async()=>{await native.close();await fs.rm(directory,{recursive:true,force:true});});
  await native.authorizeApi("codex",{mode:"saved-model-profile",modelProfileId:profile.id,expectedRevision:profile.revision,consent:true},lease);
  const execute=await native.reasoner("codex",lease);
  const original=runner.run.bind(runner);
  for(const mode of ["forged","wrong-text","wrong-preview","valid"] as const){
    let receipt:unknown,output="";
    runner.text=mode==="valid"?"One_private\n\nTwo_private":"One_private";
    runner.run=async input=>{
      if(input.codexRelay){
        const plan=input.codexRelay;
        if(mode==="forged")plan.reportedModel=plan.model;
        else{
          const items=mode==="valid"?[codexItem("One_private"),codexItem("Two_private","second_id")]:[codexItem("Two_private")];
          assert.ok(await relayFrames(t,plan,[codexTerminal(items)]));
        }
      }
      return original(input);
    };
    const reply=execute("Synthetic input",new AbortController().signal,undefined,r=>{receipt=r;},undefined,
      mode==="wrong-preview"||mode==="valid"?delta=>{output+=delta;}:undefined);
    if(mode==="valid"){
      assert.equal(await reply,runner.text);
      assert.equal(output,runner.text);
      assert.equal(nativeDispatchIdentity(receipt)?.reportedModel,config.model);
      assert.doesNotMatch(JSON.stringify({receipt,identity:nativeDispatchIdentity(receipt)}),/private|synthetic-vault/);
    }else{
      await assert.rejects(reply,(error:unknown)=>error instanceof Error&&error.message==="native_cli_codex_relay_unverified"&&
        !/private|synthetic-vault/.test(JSON.stringify(error)));
      assert.equal(receipt,undefined);
      assert.equal(output,"");
    }
  }
  assert.equal(runner.executions.length,4,"one request per attempt");
});

test("reuse a sealed owner profile only after explicit consent; persist reference, never the copied key",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-profile-"));
  const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(d=>({...d,command:process.execPath,fallbackCommands:[]}))}); await registry.discoverExecutables();
  const encryption=createTestCredentialEncryption(), vault=new ModelProfileVault({ownerId:"alice",directory:dir,encryption});
  const other=new ModelProfileVault({ownerId:"bob",directory:path.join(dir,"other"),encryption});
  // Simulate independent Host relay terminal evidence only when explicitly enabled.
  // Do not infer it from a valid CLI answer.
  class RelayFixture extends FixtureNativeProcess{
    verified=false;
    override async run(input:NativeProcessInput){
      const result=await super.run(input);
      if(this.verified&&input.codexRelay)assert.ok(await relayFrames(t,input.codexRelay,[codexTerminal([codexItem(this.text)])]));
      return result;
    }
  }
  const runner=new RelayFixture();
  const native=new NativeAccountTools({directory:path.join(dir,"native"),registry,runner,modelProfileVault:vault});
  const foreign=new NativeAccountTools({directory:path.join(dir,"foreign"),registry,runner,modelProfileVault:other});
  t.after(async()=>{await native.close();await foreign.close();await fs.rm(dir,{recursive:true,force:true});});
  const profile=await vault.save(config);
  const ref={mode:"saved-model-profile",modelProfileId:profile.id,expectedRevision:profile.revision,consent:true};
  assert.equal((await vault.save(config)).revision,profile.revision,"an identical save must not revoke existing references");
  assert.deepEqual(profile.nativeTargets.map(x=>x.id).sort(),["claude-code","codex","opencode"]);
  await assert.rejects(native.authorizeApi("codex",{...ref,consent:false},lease));
  await assert.rejects(native.authorizeApi("codex",{...ref,apiKey:"must-not-accept"},lease));
  await assert.rejects(native.authorizeApi("gemini-cli",ref,lease));
  await assert.rejects(native.authorizeApi("claude-code",{...ref,consent:false},lease));
  await assert.rejects(foreign.authorizeApi("codex",ref,lease));
  const sameTuple=await other.save({...config,apiKey:"synthetic-foreign-key"});assert.equal(sameTuple.id,profile.id);assert.notEqual(sameTuple.revision,profile.revision);
  await assert.rejects(foreign.authorizeApi("codex",ref,lease));
  await native.authorizeApi("codex",ref,lease);
  assert.equal(runner.executions.length,0);
  let file=await fs.readFile(path.join(dir,"native","codex","connection.json"),"utf8");
  assert.ok(!file.includes(config.apiKey)); assert.ok(file.includes(profile.id));
  const run=await native.reasoner("codex",lease);
  let receipt:unknown;
  await assert.rejects(run("fixture only",new AbortController().signal,undefined,value=>{receipt=value;}),/native_cli_codex_relay_unverified/);
  assert.equal(receipt,undefined,"CLI answer alone cannot attest the upstream model");
  assert.ok(runner.executions[0]!.codexRelay);
  assert.notEqual(runner.executions[0]!.environment?.BETTERME_NATIVE_API_KEY,config.apiKey);
  assert.doesNotMatch(JSON.stringify(runner.executions[0]!.codexRelay),/synthetic-vault-only-key/);
  runner.verified=true;
  await run("fixture only",new AbortController().signal,undefined,value=>{receipt=value;});
  assert.equal((receipt as unknown as {adapter?:string}).adapter,"codex-public-responses-relay-v1");
  assert.equal((receipt as unknown as {providerModelVerified?:boolean}).providerModelVerified,true);
  assert.equal(nativeDispatchIdentity(receipt)?.executorId,"codex");
  assert.equal(nativeDispatchIdentity(receipt)?.adapter,"codex-public-responses-relay-v1");
  assert.equal(nativeDispatchIdentity(receipt)?.reportedModel,config.model);
  assert.equal(nativeDispatchIdentity(receipt)?.modelEvidence,"protocol_reported");
  file=await fs.readFile(path.join(dir,"native","codex","connection.json"),"utf8");
  assert.ok(!file.includes(config.apiKey)); assert.ok(file.includes(profile.id));
  await assert.rejects(native.reasoner("codex",lease,{model:"another-model"}));
  const newer=await vault.save({...config,apiKey:"synthetic-rotated-key"});
  assert.notEqual(profile.revision,newer.revision);
  await assert.rejects(run("stale",new AbortController().signal));
  await assert.rejects(native.authorizeApi("codex",ref,lease));
  assert.equal(runner.executions.length,2);
  assert.equal((await native.capabilities()).find(x=>x.id==="codex")?.authorized,false);
  await native.authorizeApi("codex",{...ref,expectedRevision:newer.revision},lease);
  const changed=await native.reasoner("codex",lease);await changed("fresh",new AbortController().signal);
  assert.notEqual(runner.executions[2]!.environment?.BETTERME_NATIVE_API_KEY,"synthetic-rotated-key");
  assert.notEqual(runner.executions[1]!.environment?.BETTERME_NATIVE_API_KEY,runner.executions[2]!.environment?.BETTERME_NATIVE_API_KEY);
  await native.disconnect("codex",lease); assert.equal((await vault.list()).profiles.length,1);
  assert.equal((await vault.resolve(newer.id)).apiKey,"synthetic-rotated-key");
});

test("saved Gemini and DeepSeek connectors map only known vendor protocols; no fallback or key exposure",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-profile-protocols-"));
 const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(d=>({...d,command:process.execPath,fallbackCommands:[]}))});await registry.discoverExecutables();
 const vault=new ModelProfileVault({ownerId:"alice",directory:dir,encryption:createTestCredentialEncryption()});const runner=new FixtureNativeProcess();const native=new NativeAccountTools({directory:path.join(dir,"native"),registry,runner,modelProfileVault:vault});
 t.after(async()=>{await native.close();await fs.rm(dir,{recursive:true,force:true});});
 const gem=await vault.save({...config,provider:"gemini",baseUrl:"https://generativelanguage.googleapis.com/v1beta/openai/",model:"gemini-2.5-flash",apiKey:"synthetic-gemini-key"});
 const ds=await vault.save({...config,baseUrl:"https://api.deepseek.com",model:"deepseek-chat",apiKey:"synthetic-deepseek-key"});
 const claude=await vault.save({...config,provider:"custom",baseUrl:"https://api.anthropic.com/v1",model:"claude-sonnet-5-5",apiKey:"synthetic-claude-key"});
 assert.deepEqual(claude.nativeTargets,[{id:"claude-code",endpoint:"https://api.anthropic.com"}]);
 const unsafe=await vault.save({...config,baseUrl:"https://unknown.invalid/v1",model:"gpt-6.2-sol"});
 const local=await vault.save({...config,provider:"ollama",baseUrl:"http://127.0.0.1:11434/v1",model:"local-model",apiKey:""});
 const ref=(p:typeof gem)=>({mode:"saved-model-profile",modelProfileId:p.id,expectedRevision:p.revision,consent:true});
 assert.deepEqual(unsafe.nativeTargets,[]);assert.deepEqual(local.nativeTargets,[]);
 await assert.rejects(native.authorizeApi("codex",ref(ds),lease));
 await assert.rejects(native.authorizeApi("opencode",ref(unsafe),lease));
 await native.authorizeApi("gemini-cli",ref(gem),lease);await native.authorizeApi("opencode",ref(ds),lease);await native.authorizeApi("claude-code",ref(claude),lease);
 await (await native.reasoner("gemini-cli",lease))("fixture",new AbortController().signal);
 await (await native.reasoner("opencode",lease))("fixture",new AbortController().signal);
 await (await native.reasoner("claude-code",lease))("fixture",new AbortController().signal);
 const [g,d,c]=runner.executions;
 assert.equal(c!.environment?.ANTHROPIC_API_KEY,"synthetic-claude-key");assert.equal(c!.environment?.ANTHROPIC_BASE_URL,"https://api.anthropic.com");
 assert.equal(g!.environment?.GEMINI_API_KEY,"synthetic-gemini-key");assert.equal(g!.environment?.GOOGLE_GEMINI_BASE_URL,"https://generativelanguage.googleapis.com");
 const parsed=JSON.parse(d!.environment!.OPENCODE_CONFIG_CONTENT!);assert.equal(parsed.provider.betterme.options.baseURL,"https://api.deepseek.com");assert.equal(parsed.provider.betterme.options.apiKey,"synthetic-deepseek-key");
 for(const id of ["gemini-cli","opencode","claude-code"])assert.doesNotMatch(await fs.readFile(path.join(dir,"native",id,"connection.json"),"utf8"),/synthetic-(gemini|deepseek|claude)-key/);
 // A source rotation after dispatch must suppress any late result, and no new dispatch may inherit it.
 let release!:()=>void;runner.gate=new Promise<void>(resolve=>{release=resolve;});const prior=await native.reasoner("opencode",lease);const pending=prior("late fixture",new AbortController().signal);const rejected=assert.rejects(pending);
 try{while(runner.executions.length<4)await new Promise(resolve=>setTimeout(resolve,2));await vault.save({...config,baseUrl:"https://api.deepseek.com",model:"deepseek-chat",apiKey:"synthetic-replacement-key"});}finally{release();}
 await rejected;await assert.rejects(prior("stale again",new AbortController().signal));assert.equal(runner.executions.length,4);
});

test("DeepSeek official Messages target reuses an explicitly pinned saved owner profile for Claude Code only",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-deepseek-messages-"));
 const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(d=>({...d,command:process.execPath,fallbackCommands:[]}))});await registry.discoverExecutables();
 const encryption=createTestCredentialEncryption(),vault=new ModelProfileVault({ownerId:"alice",directory:dir,encryption});
 const foreignVault=new ModelProfileVault({ownerId:"bob",directory:path.join(dir,"other"),encryption});
 const runner=new FixtureNativeProcess(),native=new NativeAccountTools({directory:path.join(dir,"native"),registry,runner,modelProfileVault:vault});
 const foreign=new NativeAccountTools({directory:path.join(dir,"foreign-native"),registry,runner,modelProfileVault:foreignVault});
 t.after(async()=>{await native.close();await foreign.close();await fs.rm(dir,{recursive:true,force:true});});
 const syntheticKey="synthetic-deepseek-messages-only";
 const ds={...config,baseUrl:"https://api.deepseek.com",model:"deepseek-v4-pro",apiKey:syntheticKey};
 const pro=await vault.save(ds),flash=await vault.save({...ds,baseUrl:"https://api.deepseek.com/v1/",model:"deepseek-flash"});
 const ref=(p:typeof pro)=>({mode:"saved-model-profile",modelProfileId:p.id,expectedRevision:p.revision,consent:true});
 assert.deepEqual(pro.nativeTargets,[{id:"opencode",endpoint:"https://api.deepseek.com"},{id:"claude-code",endpoint:"https://api.deepseek.com/anthropic"}]);
 assert.deepEqual(flash.nativeTargets,[{id:"opencode",endpoint:"https://api.deepseek.com/v1"},{id:"claude-code",endpoint:"https://api.deepseek.com/anthropic"}]);
 for(const bad of [
  {...ds,model:"deepseek-chat"},
  {...ds,model:"deepseek-v4-pro-other"},
  {...ds,baseUrl:"https://api.deepseek.com/beta"},
  {...ds,baseUrl:"https://api.deepseek.com/v1/chat/completions"},
  {...ds,baseUrl:"https://api.deepseek.com.evil.invalid/v1"},
  {...ds,baseUrl:"https://api.deepseek.com:444/v1"},
  {...ds,provider:"custom" as const},
 ]){
   const profile=await vault.save(bad);
   assert.ok(!profile.nativeTargets.some(x=>x.id==="claude-code"));
   await assert.rejects(native.authorizeApi("claude-code",ref(profile),lease));
 }
 assert.ok(!JSON.stringify(await vault.list()).includes(syntheticKey));
 await assert.rejects(native.authorizeApi("claude-code",{...ref(pro),consent:false},lease));
 await assert.rejects(native.authorizeApi("claude-code",{...ref(pro),apiKey:syntheticKey},lease));
 await assert.rejects(foreign.authorizeApi("claude-code",ref(pro),lease));
 await assert.rejects(native.authorizeApi("codex",ref(pro),lease));
 assert.equal(runner.executions.length,0);
 await native.authorizeApi("claude-code",ref(pro),lease);
 assert.equal(runner.executions.length,0);
 const file=path.join(dir,"native","claude-code","connection.json");
 const connection=JSON.parse(await fs.readFile(file,"utf8"));
 assert.equal(connection.apiKey,undefined);assert.deepEqual(connection.modelProfile,{id:pro.id,revision:pro.revision});
 assert.equal(connection.endpoint,"https://api.deepseek.com/anthropic");assert.equal(connection.model,"deepseek-v4-pro");
 const run=await native.reasoner("claude-code",lease);
 await run("fixture only",new AbortController().signal);
 const sent=runner.executions[0]!;
 assert.equal(sent.environment?.ANTHROPIC_API_KEY,syntheticKey);
 assert.equal(sent.environment?.ANTHROPIC_BASE_URL,"https://api.deepseek.com/anthropic");
 assert.equal(sent.environment?.ANTHROPIC_MODEL,"deepseek-v4-pro");assert.equal(sent.args[sent.args.indexOf("--model")+1],"deepseek-v4-pro");
 assert.deepEqual(sent.hosts,["api.deepseek.com"]);
 assert.equal(sent.args[sent.args.indexOf("--tools")+1],"");assert.equal(sent.args[sent.args.indexOf("--disallowedTools")+1],"*");
 assert.ok(sent.args.includes("--strict-mcp-config"));assert.ok(sent.args.includes("--no-session-persistence"));assert.ok(sent.args.includes("--no-chrome"));
 assert.doesNotMatch(await fs.readFile(file,"utf8"),/synthetic-deepseek-messages-only/);
 await assert.rejects(native.reasoner("claude-code",lease,{model:"deepseek-flash"}));
 const rotated=await vault.save({...ds,apiKey:"synthetic-deepseek-rotated"});
 assert.notEqual(rotated.revision,pro.revision);
 await assert.rejects(run("stale",new AbortController().signal));
 await assert.rejects(native.authorizeApi("claude-code",ref(pro),lease));
 assert.equal(runner.executions.length,1);
 await native.authorizeApi("claude-code",ref(flash),lease);
 await (await native.reasoner("claude-code",lease))("fixture flash",new AbortController().signal);
 assert.equal(runner.executions[1]!.environment?.ANTHROPIC_MODEL,"deepseek-flash");
 assert.deepEqual(runner.executions[1]!.hosts,["api.deepseek.com"]);
});

test("Claude existing default slot explicitly rebinds sealed OpenAI and Google profiles, never auto binds or claims a CLI-only success",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bm-claude-saved-relay-"));
 const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.map(d=>({...d,command:process.execPath,fallbackCommands:[]}))});await registry.discoverExecutables();
 const vault=new ModelProfileVault({ownerId:"alice",directory:dir,encryption:createTestCredentialEncryption()});
 class RelayFixture extends FixtureNativeProcess{
  verified=false;
  override async run(input:NativeProcessInput){const result=await super.run(input);if(this.verified&&input.claudeRelay)input.claudeRelay.reportedModel=input.claudeRelay.model;return result;}
 }
 const runner=new RelayFixture(),native=new NativeAccountTools({directory:path.join(dir,"native"),registry,runner,modelProfileVault:vault});
 t.after(async()=>{await native.close();await fs.rm(dir,{recursive:true,force:true});});
 const ds=await vault.save({...config,baseUrl:"https://api.deepseek.com",model:"deepseek-v4-pro",apiKey:"synthetic-ds-key"});
 const gpt=await vault.save(config);const google=await vault.save({...config,provider:"gemini",baseUrl:"https://generativelanguage.googleapis.com/v1beta/openai/",model:"gemini-3.1-flash-lite",apiKey:"synthetic-google-key"});
 const ref=(p:typeof ds)=>({mode:"saved-model-profile",modelProfileId:p.id,expectedRevision:p.revision,consent:true});
 await assert.rejects(native.reasoner("claude-code",lease));await native.authorizeApi("claude-code",ref(ds),lease);
 let run=await native.reasoner("claude-code",lease);await run("fixture",new AbortController().signal);
 assert.equal(runner.executions[0]?.claudeRelay,undefined);assert.equal(runner.executions[0]?.environment?.ANTHROPIC_BASE_URL,"https://api.deepseek.com/anthropic");
 for(const [profile,adapter] of [[gpt,"claude-openai-responses-relay-v1"],[google,"claude-google-native-relay-v1"]] as const){
  await assert.rejects(native.authorizeApi("claude-code",{...ref(profile),consent:false},lease));
  await native.authorizeApi("claude-code",ref(profile),lease);
  const state=await native.providerProfilesState("claude-code");
  assert.equal(state.profiles.find(p=>p.isDefault)?.effortMode,profile===google?"provider-default":undefined);
  if(profile===google)await assert.rejects(native.reasoner("claude-code",lease,{effort:"medium"}),/native_cli_claude_effort_unsupported/);
  run=await native.reasoner("claude-code",lease,profile===gpt?{effort:"medium"}:{});
  let receipt:unknown;runner.verified=false;
  await assert.rejects(run("fixture",new AbortController().signal,undefined,value=>{receipt=value;}),/native_cli_claude_relay_unverified/);
  assert.equal(receipt,undefined);runner.verified=true;
  await run("fixture",new AbortController().signal,undefined,value=>{receipt=value;});
  assert.equal(nativeDispatchIdentity(receipt)?.adapter,adapter);assert.equal(nativeDispatchIdentity(receipt)?.reportedModel,profile.model);
  assert.equal((receipt as unknown as {providerModelVerified?:boolean}).providerModelVerified,true);
  const launch=runner.executions.at(-1)!;assert.ok(launch.claudeRelay);assert.equal(launch.claudeRelay.model,profile.model);
  assert.equal(launch.environment?.ANTHROPIC_BASE_URL,"http://betterme.invalid");
  assert.notEqual(launch.environment?.ANTHROPIC_API_KEY,config.apiKey);assert.notEqual(launch.environment?.ANTHROPIC_API_KEY,"synthetic-google-key");
  assert.doesNotMatch(await fs.readFile(path.join(dir,"native","claude-code","connection.json"),"utf8"),/synthetic-(vault-only|google|ds)-key/);
  assert.equal(launch.args.includes("--effort"),profile===gpt);
 }
});
