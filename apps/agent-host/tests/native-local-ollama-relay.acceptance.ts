/** Opt-in installed CLI fixture. No real Ollama, network, account, or source.
 * Uses the exact production seatbelt profile + executable plan + clean env;
 * the one-run loopback HTTP proxy below is an explicit synthetic protocol
 * test seam (not the production process runner, which is not yet wired). */
import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {randomBytes} from "node:crypto";
import {spawn} from "node:child_process";
import {RuntimeRegistry} from "../src/runtime/registry.js";
import {nativeLaunch,NativeOutput, type NativeId} from "../src/native-tools/adapters.js";
import {nativeSandboxProfile,nativeEnvironment,executablePlan,NativeToolError} from "../src/native-tools/process.js";
import {createLocalOllamaVerifier} from "../src/sources/egress-policy.js";
import {createGeminiLocalConnect,createNativeLocalRelay,LOCAL_OLLAMA_ORIGIN,type LocalNativeProtocol} from "../src/native-tools/local-ollama-relay.js";

const model="gemma4:e2b-it-qat",digest="a".repeat(64),answer="285",sentinel="http://betterme.invalid";
const protocols:LocalNativeProtocol[]=["opencode","codex","claude-code","gemini-cli"];
const endpoint=(protocol:LocalNativeProtocol)=>protocol==="opencode"||protocol==="codex"?sentinel+"/v1":sentinel;
function targetUrl(raw:string):URL|undefined{
 try{const u=new URL(raw,sentinel);return u.origin===sentinel&&!u.username&&!u.password&&!u.hash?u:undefined;}catch{return undefined;}
}
const requestTarget=(protocol:LocalNativeProtocol,raw:string)=>{
 const url=targetUrl(raw);if(!url)return false;
 const path=url.pathname+url.search;
 return protocol==="codex"?path==="/v1/responses":
 protocol==="opencode"?path==="/v1/chat/completions":
 protocol==="claude-code"?path==="/v1/messages"||path==="/v1/messages?beta=true":
 path==="/v1beta/models/"+model+":streamGenerateContent?alt=sse"||
 path==="/v1beta/models/"+encodeURIComponent(model)+":streamGenerateContent?alt=sse";
};
function kill(child:ReturnType<typeof spawn>){if(child.pid)try{process.kill(-child.pid,"SIGKILL");}catch{/* already exited */}}
test("installed native CLIs use exact local model via isolated synthetic translator, no real inference", {skip:process.platform!=="darwin",timeout:150_000},async t=>{
 const registry=new RuntimeRegistry();await registry.discoverExecutables();
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-local-acceptance-"));
 try{
  for(const protocol of protocols)await t.test(protocol,{timeout:35000},async ctx=>{
   const command=registry.get(protocol as NativeId)?.resolvedCommand;
   if(!command){ctx.skip("installed CLI unavailable");return;}
   const own=path.join(root,protocol);await fs.mkdir(own);
   for(const name of ["tmp","config","cache","data","state","codex","claude",".gemini"])await fs.mkdir(path.join(own,name),{recursive:true,mode:0o700});
   const nonce=randomBytes(32).toString("hex"),proxyNonce=randomBytes(32).toString("hex");
   const proxyAuthorization="Basic "+Buffer.from("betterme:"+proxyNonce).toString("base64");
   let calls=0,receiptModel:string|undefined,routeRequests=0,blocked=0,blockedConnect=0,relayProblem:string|undefined;
   const deniedTargets:string[]=[];
   const inspectDaemonCloudDisabled=async()=>({confirmed:true as const,source:"local_daemon_env" as const});
   const fetchImpl:typeof fetch=async(input,init)=>{
    const url=new URL(String(input));assert.equal(url.origin,LOCAL_OLLAMA_ORIGIN);
    const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{"Content-Type":"application/json"}});
    if(url.pathname==="/api/version")return json({version:"0.40.25"});
    if(url.pathname==="/api/tags")return json({models:[{name:model,size:3_000_000_000,digest}]});
    if(url.pathname==="/api/show")return json({details:{format:"gguf"},modelfile:"FROM /synthetic/weights.gguf"});
    assert.equal(url.pathname,"/api/chat");assert.equal(init?.method,"POST");calls++;
    const body=JSON.parse(String(init?.body));assert.equal(body.model,model);assert.equal(body.think,false);assert.equal(body.truncate,false);assert.equal(body.shift,false);assert.equal(body.tools,undefined);
    return new Response([
     {model,message:{role:"assistant",content:answer},done:false},
     {model,message:{role:"assistant",content:""},done:true,done_reason:"stop",prompt_eval_count:12,eval_count:3}
    ].map(x=>JSON.stringify(x)).join("\n")+"\n",{headers:{"Content-Type":"application/x-ndjson"}});
   };
   const proof=await createLocalOllamaVerifier({fetchImpl,inspectDaemonCloudDisabled})({origin:LOCAL_OLLAMA_ORIGIN,model});
   assert.ok(proof.verifiedLocal);
   const relay=createNativeLocalRelay(protocol,{...proof,origin:LOCAL_OLLAMA_ORIGIN},{fixture:{fetchImpl,inspectDaemonCloudDisabled}});
   const server=http.createServer(async(req,res)=>{
    req.on("error",()=>{});res.on("error",()=>{});
    const auth=protocol==="claude-code"?req.headers["x-api-key"]===nonce:protocol==="gemini-cli"?req.headers["x-goog-api-key"]===nonce:req.headers.authorization===`Bearer ${nonce}`;
    const url=req.url??"";
    if(req.method!=="POST"||!requestTarget(protocol,url)||!auth||req.headers["proxy-authorization"]!==proxyAuthorization||req.headers.host!=="betterme.invalid"){
     blocked++;ctx.diagnostic(JSON.stringify({blocked:true,method:req.method,hostIsSentinel:req.headers.host==="betterme.invalid",sentinelPath:targetUrl(url)?.pathname,sentinelQueryKeys:targetUrl(url)?[...targetUrl(url)!.searchParams.keys()]:undefined,requestForm:url.startsWith("http:")?"absolute-http":url.startsWith("/")?"origin":"other",targetMatched:requestTarget(protocol,url),syntheticAuthMatched:auth,proxyAuthMatched:req.headers["proxy-authorization"]===proxyAuthorization}));
     req.resume();res.writeHead(403,{"Content-Type":"application/json",Connection:"close"});res.end("{}");return;
    }
    routeRequests++;
    const chunks:Buffer[]=[];let bytes=0;const cancel=new AbortController();res.once("close",()=>cancel.abort());
    try{
     for await(const chunk of req){bytes+=chunk.length;assert.ok(bytes<=512*1024);chunks.push(Buffer.from(chunk));}
     const raw=JSON.parse(Buffer.concat(chunks).toString("utf8"));ctx.diagnostic(JSON.stringify({modelMatched:raw.model===model||protocol==="gemini-cli"&&raw.model===undefined,fields:Object.keys(raw).sort(),messageKinds:Array.isArray(raw.input)?raw.input.map((x:Record<string,unknown>)=>x.type):undefined,geminiConfigFields:raw.generationConfig?Object.keys(raw.generationConfig):undefined,geminiSystemRole:raw.systemInstruction?.role,tools:Array.isArray(raw.tools)?raw.tools.map((x:Record<string,unknown>)=>({keys:Object.keys(x),count:Array.isArray(x.functionDeclarations)?x.functionDeclarations.length:undefined})):undefined}));
     const receipt=await relay.dispatch(raw,cancel.signal,fragment=>{if(!res.headersSent)res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-store"});res.write(fragment);});
     receiptModel=receipt.model;res.end();
    }catch(error){
     relayProblem=error instanceof Error&&/^local_relay_[a-z_]+$/.test(error.message)?error.message:"fixture_error";
     if(res.headersSent){res.destroy();return;}
     res.writeHead(400,{"Content-Type":"application/json",Connection:"close"});res.end(JSON.stringify({error:{message:"Synthetic relay rejected request"}}));
    }
   });
   server.on("connection",socket=>socket.on("error",()=>socket.destroy()));
   server.on("clientError",(_error,socket)=>socket.destroy());
   const localConnect=createGeminiLocalConnect(protocol,proxyAuthorization,(req,res)=>server.emit("request",req,res));
   server.on("connect",(req,socket,head)=>{if(localConnect(req,socket,head))return;blockedConnect++;deniedTargets.push(req.url??"unknown");ctx.diagnostic(JSON.stringify({blockedConnectTarget:/^(?:[a-z0-9.-]+):443$/i.test(req.url??"")?req.url:"unknown",externalConnectionEstablished:false}));socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");});
   await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));const address=server.address();assert.ok(address&&typeof address!=="string");
   try{
    const launch=await nativeLaunch(protocol as NativeId,{generation:"synthetic",mode:"api-key",model,apiKey:nonce,endpoint:endpoint(protocol)},own);
    if(protocol==="codex")launch.args.splice(launch.args.length-1,0,"--no-subagents","-c","analytics.enabled=false","-c","features.statsig_gates=false","-c","model_providers.betterme.supports_websockets=false");
    if(protocol==="gemini-cli"){
     const settingsPath=launch.environment.GEMINI_CLI_SYSTEM_SETTINGS_PATH!;
     const settings=JSON.parse(await fs.readFile(settingsPath,"utf8"));
     settings.general={...settings.general,maxAttempts:1,retryFetchErrors:false,plan:{modelRouting:false},enableAutoUpdateNotification:false};settings.privacy={usageStatisticsEnabled:false};settings.experimental={...settings.experimental,extensionManagement:false,extensionConfig:false,extensionRegistry:false};
     await fs.writeFile(settingsPath,JSON.stringify(settings),{mode:0o600});
    }
    const plan=await executablePlan(command),proxy=`http://betterme:${proxyNonce}@127.0.0.1:${address.port}`;
    const dir=await fs.realpath(own),decoder=new NativeOutput(protocol as NativeId);
    const child=spawn("/usr/bin/sandbox-exec",["-p",nativeSandboxProfile(dir,plan.readable,address.port,false,launch.codexManagedPreferences),plan.command,...plan.prefix,...launch.args],{cwd:dir,env:{...nativeEnvironment(dir),...launch.environment,HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy,NO_PROXY:""},shell:false,detached:true,stdio:"pipe"});
    let error:unknown,exit:number|null=null,stdoutBytes=0;const timer=setTimeout(()=>{error=new Error("fixture_timeout");kill(child);},25_000);
    child.stdout.on("data",(chunk:Buffer)=>{stdoutBytes+=chunk.length;if(stdoutBytes>1_000_000){error=new Error("fixture_output_limit");kill(child);return;}try{decoder.feed(chunk.toString());}catch(e){error=e;kill(child);}});
    child.stderr.resume();child.stdin.on("error",()=>{});child.stdin.end("Synthetic fixture, answer 285 only.");
    try{exit=await new Promise<number|null>((resolve,reject)=>{child.once("error",reject);child.once("close",code=>resolve(code));});}
    finally{clearTimeout(timer);kill(child);}
    ctx.diagnostic(JSON.stringify({calls,routeRequests,blocked,blockedConnect,receiptModelMatched:receiptModel===model,exit,relayProblem,error:error instanceof NativeToolError?error.code:error instanceof Error&&/^fixture_[a-z_]+$/.test(error.message)?error.message:error===undefined?undefined:"native_decoder_error"}));
    assert.equal(error,undefined);assert.equal(exit,0);assert.equal(decoder.finish(),answer);
    assert.equal(calls,1);assert.equal(routeRequests,1);assert.equal(receiptModel,model);assert.equal(blocked,0);
    // These two installed CLIs may attempt non-inference startup access even
    // with the documented settings disabled. The handler never tunnels a
    // CONNECT. Permit only known observed DENIALS; new targets/retries fail.
    const startupDenial=protocol==="opencode"?"registry.npmjs.org:443":protocol==="gemini-cli"?"github.com:443":undefined;
    assert.ok(deniedTargets.length<=(startupDenial?1:0)&&deniedTargets.every(target=>target===startupDenial));
    ctx.diagnostic(JSON.stringify({cleanStartup:deniedTargets.length===0,blockedStartupAttempts:deniedTargets.length,permittedExternalConnections:0}));
   }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  });
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
