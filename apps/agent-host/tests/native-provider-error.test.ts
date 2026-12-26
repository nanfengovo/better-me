import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {NativeOutput,nativeLaunch} from "../src/native-tools/adapters.js";
import {NativeToolError} from "../src/native-tools/process.js";
const line=(v:unknown)=>JSON.stringify(v)+"\n";
const secret="synthetic-secret-never-record";
test("observed real CLI error envelope shapes preserve only safe provider classifications, never raw body",()=>{
 const body=JSON.stringify({error:{type:"invalid_request_error",code:"unsupported_parameter",param:"max_tokens",message:secret}});
 const codex=new NativeOutput("codex");codex.feed(line({type:"thread.started"})+line({type:"turn.started"}));
 assert.throws(()=>codex.feed(line({type:"error",message:body})),(e:unknown)=>e instanceof NativeToolError&&e.code==="model_provider_400_max_tokens"&&!String(e).includes(secret)&&e.status===400);
 const opencode=new NativeOutput("opencode");
 assert.throws(()=>opencode.feed(line({type:"error",sessionID:"fixture",error:{name:"APIError",data:{statusCode:400,responseBody:body,message:secret}}})),(e:unknown)=>e instanceof NativeToolError&&e.code==="model_provider_400_max_tokens"&&!String(e).includes(secret)&&e.status===400);
 const codexInput=new NativeOutput("codex");
 codexInput.feed(line({type:"thread.started"})+line({type:"turn.started"}));
 assert.throws(()=>codexInput.feed(line({type:"error",message:JSON.stringify({error:{type:"invalid_request_error",code:"invalid_value",param:"input[0].type",message:secret}})})),(e:unknown)=>e instanceof NativeToolError&&e.code==="model_provider_400_input"&&!String(e).includes(secret));
 const codexMetadata=new NativeOutput("codex");
 codexMetadata.feed(line({type:"thread.started"})+line({type:"turn.started"}));
 assert.throws(()=>codexMetadata.feed(line({type:"error",message:JSON.stringify({error:{type:"invalid_request_error",code:"unknown_parameter",param:"client_metadata",message:secret}})})),(e:unknown)=>e instanceof NativeToolError&&e.code==="model_provider_400_client_metadata"&&!String(e).includes(secret));
 const privateParam=new NativeOutput("codex");
 privateParam.feed(line({type:"thread.started"})+line({type:"turn.started"}));
 assert.throws(()=>privateParam.feed(line({type:"error",message:JSON.stringify({error:{type:"invalid_request_error",param:secret,message:secret}})})),(e:unknown)=>e instanceof NativeToolError&&e.code==="native_cli_codex_request_400"&&!String(e).includes(secret));
 const limit=new NativeOutput("opencode");assert.throws(()=>limit.feed(line({type:"error",error:{name:"APIError",data:{statusCode:429,message:secret}}})),(e:unknown)=>e instanceof NativeToolError&&e.code==="rate_limited"&&e.status===429);
 const unknown=new NativeOutput("opencode");assert.throws(()=>unknown.feed(line({type:"error",error:{name:"unknown",data:{message:secret}}})),(e:unknown)=>e instanceof NativeToolError&&e.code==="native_provider_error"&&!String(e).includes(secret));
 assert.throws(()=>new NativeOutput("opencode").feed(line({type:"tool_use",part:{name:"shell"}})),/protocol_violation/);
});
test("Codex turn.failed structured errors retain only finite provider categories and tightly matched known parameter roots",()=>{
 const verify=(error:Record<string,unknown>,expected:string)=>{
   const decoder=new NativeOutput("codex");
   decoder.feed(line({type:"thread.started"})+line({type:"turn.started"}));
   assert.throws(()=>decoder.feed(line({type:"turn.failed",error:{message:JSON.stringify({error})}})),(e:unknown)=>e instanceof NativeToolError&&e.code===expected&&e.status===400&&!String(e).includes(secret));
 };
 verify({type:"invalid_request_error",code:"unsupported_parameter",param:null,message:"Unsupported parameter: 'client_metadata' is not supported with this model."},"model_provider_400_client_metadata");
 verify({type:"invalid_request_error",code:"unknown_parameter",param:null,message:"Unknown parameter: 'include'."},"model_provider_400_include");
 verify({type:"invalid_request_error",code:"missing_required_parameter",param:null,message:"Missing required parameter: 'input[0].type'."},"model_provider_400_input");
 verify({type:"invalid_request_error",code:"invalid_value",param:null,message:"Invalid value for 'reasoning.effort': "+secret},"model_provider_400_reasoning");
 verify({type:"invalid_request_error",code:"unsupported_parameter",param:null,message:secret},"model_provider_400_unsupported_parameter");
 verify({type:"invalid_request_error",code:"unsupported_value",param:null,message:secret},"model_provider_400_unsupported_value");
 verify({type:"invalid_request_error",code:"unknown_parameter",param:null,message:"Unknown parameter: '"+secret+"'."},"model_provider_400_unknown_parameter");
 verify({type:"invalid_request_error",code:"unsupported_parameter",param:secret,message:"Unsupported parameter: 'model'."},"model_provider_400_unsupported_parameter");
 verify({type:"invalid_request_error",code:secret,param:null,message:"Unknown parameter: 'model'."},"native_cli_codex_request_400");
 verify({type:"invalid_request_error",code:"unknown_parameter",param:null,message:"User prompt contains Unknown parameter: 'model'."},"model_provider_400_unknown_parameter");
 verify({type:"invalid_request_error",code:"invalid_value",param:"input[0]."+secret,message:secret},"model_provider_400_invalid_value");
});

test("OpenCode selects official Responses adapter only for official reasoning models; other providers remain compatible",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bm-opencode-official-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const settings={generation:"synthetic",mode:"api-key" as const,apiKey:secret,model:"gpt-6.2-sol",endpoint:"https://api.openai.com/v1"};
 const official=await nativeLaunch("opencode",settings,dir);const config=JSON.parse(official.environment.OPENCODE_CONFIG_CONTENT!);
 assert.equal(config.provider.betterme.npm,"@ai-sdk/openai");assert.equal(config.provider.betterme.models[settings.model].reasoning,true);assert.deepEqual(config.permission,{"*":"deny"}); assert.deepEqual(config.tools,{"*":false}); assert.equal(config.agent.title.disable,true); assert.equal(config.agent.summary.disable,true);
 const compat=JSON.parse((await nativeLaunch("opencode",{...settings,endpoint:"https://fixture.invalid/v1"},dir)).environment.OPENCODE_CONFIG_CONTENT!);assert.equal(compat.provider.betterme.npm,"@ai-sdk/openai-compatible");
});

test("Codex API-key launch disables both transport retry classes in the effective argv",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bm-codex-retries-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const launch=await nativeLaunch("codex",{generation:"synthetic",mode:"api-key",apiKey:secret,model:"gpt-6.2-sol"},dir);
 assert.ok(launch.args.includes("--ignore-user-config"));
 assert.ok(launch.args.includes("model_providers.betterme.request_max_retries=0"));
 assert.ok(launch.args.includes("model_providers.betterme.stream_max_retries=0"));
});
