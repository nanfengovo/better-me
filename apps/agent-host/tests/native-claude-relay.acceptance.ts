/** Installed Claude CLI; synthetic local TLS, no real provider or key. */
import {resolveExecutable} from "../src/runtime/registry.js";
import assert from "node:assert/strict";import test from "node:test";import fs from "node:fs/promises";import os from "node:os";import path from "node:path";import https from "node:https";import net from "node:net";import {execFile} from "node:child_process";import {promisify} from "node:util";
import {nativeLaunch,NativeOutput} from "../src/native-tools/adapters.js";
import {IsolatedNativeProcess,NativeToolError} from "../src/native-tools/process.js";
import {claudeRelayTarget,publicClaudeRequest,publicGoogleNativeFrame,createClaudeRelayPlan,type ClaudeRelayProvider} from "../src/native-tools/claude-public-relay.js";
const answer="synthetic reply";
const e=(name:string,data:unknown)=>"event: "+name+"\ndata: "+JSON.stringify(data)+"\n\n";
const stream=(provider:ClaudeRelayProvider,model:string,bad:boolean)=>{
 if(provider==="openai-responses"){
  const output=[{type:"message",role:"assistant",content:[{type:"output_text",text:answer}]}];
  return e("response.created",{type:"response.created",response:{model,output:[]}})
   +e("response.output_text.delta",{type:"response.output_text.delta",delta:answer})
   +(bad?e("response.output_item.added",{type:"response.output_item.added",item:{type:"function_call"}}):e("response.completed",{type:"response.completed",response:{model,status:"completed",output,usage:{input_tokens:12,output_tokens:8}}}));
 }
 const chunk=(data:unknown)=>"data: "+JSON.stringify(data)+"\n\n";
 const base={modelVersion:model,responseId:"fixture-gemini-response"};
 return chunk({...base,candidates:[{index:0,content:{role:"model",parts:[{thought:true,text:"synthetic-private-thought",thoughtSignature:"synthetic-signature"}]}}]})
  +[...answer].map(text=>chunk({...base,candidates:[{index:0,content:{role:"model",parts:[{text,thought:false}]}}]})).join("")
  +(bad?chunk({...base,candidates:[{index:0,content:{role:"model",parts:[{functionCall:{name:"synthetic",args:{}}}]}}]}):chunk({...base,candidates:[{index:0,finishReason:"STOP"}],usageMetadata:{promptTokenCount:12,candidatesTokenCount:8,totalTokenCount:20,futureTelemetry:{synthetic:"private-value"}}}));
};
test("Gemini native response only exposes verified public text, never tool/opaque thought/signature",()=>{
 const model="gemini-fixture",frame=(parts:unknown[])=>({modelVersion:model,responseId:"fixture",candidates:[{content:{role:"model",parts}}]});
 const safe=publicGoogleNativeFrame(frame([{text:"private",thought:true,thoughtSignature:"opaque"},{text:"fixture",thought:false},{thoughtSignature:"opaque"}]),model);
 assert.equal(safe.text,"fixture");assert.equal(safe.reportedModel,true);assert.equal(safe.terminal,false);
 const complete=publicGoogleNativeFrame({modelVersion:model,candidates:[{finishReason:"STOP"}],usageMetadata:{promptTokenCount:12,candidatesTokenCount:5,thoughtsTokenCount:3,totalTokenCount:20}},model);
 assert.equal(complete.terminal,true);assert.deepEqual(complete.usage,{inputTokens:12,outputTokens:8});
 for(const unsafe of [{functionCall:{}},{functionResponse:{}},{executableCode:{}},{inlineData:{}},{fileData:{}},{unexpected:null},{thought:"false",text:"private"}])assert.throws(()=>publicGoogleNativeFrame(frame([unsafe]),model));
 assert.throws(()=>publicGoogleNativeFrame({...frame([{text:"fixture"}]),modelVersion:"gemini-other"},model),/google_native_identity/);
 assert.throws(()=>publicGoogleNativeFrame({modelVersion:model,candidates:[{finishReason:"MAX_TOKENS"}]},model),/google_native_finish/);
 assert.equal(publicGoogleNativeFrame({candidates:[{content:{parts:[{text:"unverified"}]}}]},model).reportedModel,false);
 assert.equal(publicGoogleNativeFrame({modelVersion:model,candidates:[{finishReason:"STOP"}],usageMetadata:{promptTokenCount:12,candidatesTokenCount:5,totalTokenCount:20}},model).usage,undefined);
 const fresh=publicGoogleNativeFrame({modelVersion:model,candidates:[{finishReason:"STOP"}],usageMetadata:{promptTokenCount:12,candidatesTokenCount:5,thoughtsTokenCount:3,totalTokenCount:20,futureTelemetry:{private:"synthetic-secret"}}},model);
 assert.deepEqual(fresh.usage,{inputTokens:12,outputTokens:8});assert.doesNotMatch(JSON.stringify(fresh),/synthetic-secret|futureTelemetry/);
 for(const usageMetadata of [null,{},[],"bad",{promptTokenCount:12,candidatesTokenCount:8,thoughtsTokenCount:"bad"},{promptTokenCount:12,candidatesTokenCount:8,totalTokenCount:"bad"},{promptTokenCount:12,candidatesTokenCount:8,toolUsePromptTokenCount:2},{promptTokenCount:12,candidatesTokenCount:8,cachedContentTokenCount:13}]){
  const complete=publicGoogleNativeFrame({modelVersion:model,candidates:[{finishReason:"STOP"}],usageMetadata},model);
  assert.equal(complete.terminal,true);assert.equal(complete.reportedModel,true);assert.equal(complete.usage,undefined);assert.equal(complete.usageObserved,true);
 }
});

test("Claude relay maps only root text, pinned target model and zero tools",()=>{
 const plan=createClaudeRelayPlan("openai-responses","gpt-fixture","synthetic-key","medium");
 const v={model:plan.model,stream:true,tools:[],system:[{type:"text",text:"x-anthropic-billing-header: synthetic"}, {type:"text",text:"system"}],messages:[{role:"user",content:[{type:"text",text:"fixture"}]}],output_config:{effort:"medium"}};
 const mapped=publicClaudeRequest(v,plan);assert.equal(mapped.model,plan.model);assert.doesNotMatch(JSON.stringify(mapped),/billing|synthetic-key|nonce/);
 const nativePlan=createClaudeRelayPlan("google-native","gemini-fixture","synthetic-key");const mappedNative=publicClaudeRequest({...v,model:nativePlan.model},nativePlan);assert.deepEqual(mappedNative,{contents:[{role:"user",parts:[{text:"fixture"}]}],systemInstruction:{parts:[{text:"system"}]},generationConfig:{maxOutputTokens:8192,candidateCount:1}});
 assert.throws(()=>publicClaudeRequest({...v,model:"different"},plan));assert.throws(()=>publicClaudeRequest({...v,tools:[{}]},plan));
 assert.throws(()=>publicClaudeRequest({...v,messages:[{role:"user",content:[{type:"tool_result",content:"fixture"}]}]},plan));
});
test("installed Claude relay uses same-vendor official wire with one call and rejects tool streams",{skip:process.platform!=="darwin",timeout:45_000},async()=>{
 const command=await resolveExecutable("claude");assert.ok(command,"Claude Code CLI required for native acceptance");
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"bm-claude-relay-"));try{
 for(const provider of ["openai-responses","google-native"] as const){
  const model=provider==="openai-responses"?"gpt-6.2-sol":"gemini-3.1-flash-lite",target=claudeRelayTarget(provider,model);
  const key=path.join(root,provider+".key"),cert=path.join(root,provider+".pem");
  await promisify(execFile)("/usr/bin/openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN="+target.host,"-addext","subjectAltName=DNS:"+target.host]);
  let bad=false,hang=false,rateLimited=false,mismatch=false,missing=false,malformedUsage=false,requests=0,requestSeen:(()=>void)|undefined;const realKey="synthetic-fixture-vault-key";
  const server=https.createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},async(req,res)=>{
   try{
    requests++;assert.equal(req.url,target.path);assert.equal(req.method,"POST");if(provider==="openai-responses"){assert.equal(req.headers.authorization,"Bearer "+realKey);assert.equal(req.headers["x-goog-api-key"],undefined);}else{assert.equal(req.headers["x-goog-api-key"],realKey);assert.equal(req.headers.authorization,undefined);}
    const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));const body=JSON.parse(Buffer.concat(chunks).toString());
    if(provider==="openai-responses"){assert.equal(body.model,model);assert.equal(body.stream,true);}else{assert.ok(Array.isArray(body.contents));assert.equal(body.model,undefined);assert.equal(body.stream,undefined);assert.equal(body.generationConfig.candidateCount,1);assert.equal(body.generationConfig.thinkingConfig,undefined);}
    assert.equal(body.tools,undefined);
    if(rateLimited){res.writeHead(429,{"Content-Type":"application/json"});res.end(JSON.stringify({error:{message:"synthetic private error"}}));return;}
    res.setHeader("Content-Type","text/event-stream");if(hang){requestSeen?.();res.flushHeaders();return;}res.end(malformedUsage?stream(provider,model,false)+"data: "+JSON.stringify({modelVersion:model,usageMetadata:{promptTokenCount:"synthetic-bad"}})+"\n\n":mismatch?stream(provider,model+"-other",false):missing?"data: "+JSON.stringify({modelVersion:model,candidates:[{content:{parts:[{text:answer}]}}]})+"\n\n":stream(provider,model,bad));
   }catch{res.writeHead(500);res.end("{}");}
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));const address=server.address();assert.ok(address&&typeof address!=="string");
  const runner=new IsolatedNativeProcess({relayCa:await fs.readFile(cert,"utf8"),connectProvider:async host=>{assert.equal(host,target.host);return net.connect({host:"127.0.0.1",port:address.port});}});
  try{
   for(const trial of (provider==="google-native"?["success","tool","cancel","rate-limit","mismatch","missing-terminal","malformed-usage"]:["success","tool","cancel","rate-limit"]) ){
    bad=trial==="tool";hang=trial==="cancel";rateLimited=trial==="rate-limit";mismatch=trial==="mismatch";missing=trial==="missing-terminal";malformedUsage=trial==="malformed-usage";const directory=path.join(root,provider+"-"+trial);await fs.mkdir(directory);
    const endpoint=provider==="openai-responses"?"https://api.openai.com/v1":"https://generativelanguage.googleapis.com/v1beta/openai/";
    const launch=await nativeLaunch("claude-code",{generation:"synthetic",mode:"api-key",apiKey:realKey,model,endpoint,modelProfile:{id:"mp_"+"0".repeat(32),revision:"0".repeat(64)}},directory,{officialClaudePublicRelay:true,effort:"medium"});
    assert.ok(launch.claudeRelay);assert.deepEqual(launch.hosts,[]);assert.notEqual(launch.environment.ANTHROPIC_API_KEY,realKey);
    assert.doesNotMatch(JSON.stringify(launch.claudeRelay),/synthetic-fixture-vault-key/);
    const decoder=new NativeOutput("claude-code"),before=requests;
    const controller=new AbortController();const work=async()=>{await runner.run({command,...launch,directory,stdin:"Synthetic fixture answer only.",signal:controller.signal,timeoutMs:12_000,noProgressTimeoutMs:7_000,progressVersion:()=>decoder.progressVersion,onOutput:chunk=>decoder.feed(chunk)});return decoder.finish();};
    if(hang){
     const seen=Promise.withResolvers<void>();requestSeen=()=>seen.resolve();const pending=work();await seen.promise;controller.abort();
     await assert.rejects(pending,e=>e instanceof NativeToolError&&e.code==="cancelled");assert.equal(launch.claudeRelay.reportedModel,undefined);requestSeen=undefined;
    }else if(rateLimited){await assert.rejects(work);assert.equal(launch.claudeRelay.upstreamStatus,429);assert.equal(launch.claudeRelay.reportedModel,undefined);}
    else if(mismatch||missing){await assert.rejects(work);assert.equal(launch.claudeRelay.reportedModel,undefined);assert.equal(launch.claudeRelay.failureCode,mismatch?"google_native_identity":"missing_terminal");}
    else if(bad){await assert.rejects(work);assert.equal(launch.claudeRelay.reportedModel,undefined);assert.equal(launch.claudeRelay.failureCode,provider==="openai-responses"?"upstream_openai_frame":"google_native_tool");}else{assert.equal(await work(),answer);assert.equal(launch.claudeRelay.reportedModel,model);assert.deepEqual(launch.claudeRelay.usage,malformedUsage?undefined:{inputTokens:12,outputTokens:8});}
    assert.equal(requests-before,1);
   }
  }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
 }
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
