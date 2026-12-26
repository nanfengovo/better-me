/** Opt-in actual Codex binary, synthetic official-host TLS fixture. No real provider calls. */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import net from "node:net";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {RuntimeRegistry} from "../src/runtime/registry.js";
import {nativeLaunch,NativeOutput} from "../src/native-tools/adapters.js";
import {IsolatedNativeProcess} from "../src/native-tools/process.js";
const answer="285";
const event=(name:string,data:unknown)=>`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
test("actual Codex explicit public compatibility bridge, local TLS only", {skip:process.platform!=="darwin",timeout:65000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"bm-official-codex-"));
 const key=path.join(root,"key.pem"),cert=path.join(root,"cert.pem");
 await promisify(execFile)("/usr/bin/openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=api.openai.com","-addext","subjectAltName=DNS:api.openai.com"]);
 let mode:"success"|"postterminal"|"provider-400"|"model-mismatch"="success";
 const requests:Array<{url:string,body:Record<string,unknown>; headers:Record<string,unknown>}>=[];
 const server=https.createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},async(req,res)=>{
   const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));
   const input=JSON.parse(Buffer.concat(chunks).toString()||"{}");
   requests.push({url:req.url??"",body:input,headers:req.headers});
   if(req.url!=="/v1/responses"){res.writeHead(400);res.end("{}");return;}
   if(mode==="provider-400"){res.writeHead(400,{"Content-Type":"application/json"});res.end(JSON.stringify({error:{type:"invalid_request_error",code:"unsupported_parameter",param:"reasoning.context",message:"PRIVATE FIXTURE"}}));return;}
   res.setHeader("Content-Type","text/event-stream");
      const item = { id: "msg_fixture", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: answer, annotations: [] }] };
      const response = { id: "resp_fixture", object: "response", created_at: 1, model: mode==="model-mismatch"?"fixture-other-model":input.model, status: "completed", output: [item], usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 } };
      res.end(event("response.created", { type: "response.created", response: { ...response, status: "in_progress", output: [] } })
        + event("response.output_item.added", { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } })
        + event("response.content_part.added", { type: "response.content_part.added", item_id: item.id, output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } })
        + event("response.output_text.delta", { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: answer })
        + event("response.output_text.done", { type: "response.output_text.done", item_id: item.id, output_index: 0, content_index: 0, text: answer })
        + event("response.content_part.done", { type: "response.content_part.done", item_id: item.id, output_index: 0, content_index: 0, part: item.content[0] })
        + event("response.output_item.done", { type: "response.output_item.done", output_index: 0, item })
        + event("response.completed", { type: "response.completed", response })+"\n: heartbeat\n\ndata: [DONE]\n\n"+(mode==="postterminal"?event("response.output_item.added",{type:"response.output_item.added",output_index:1,item:{type:"function_call",name:"unsafe_tool"}}):"")); return;

 });
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 const address=server.address();assert.ok(address&&typeof address!=="string");
 const runner=new IsolatedNativeProcess({relayCa:await fs.readFile(cert,"utf8"),connectProvider:async host=>{assert.equal(host,"api.openai.com");return net.connect({host:"127.0.0.1",port:address.port});}});
 try{
  assert.equal(await runner.isolation(),true);
  const registry=new RuntimeRegistry();await registry.discoverExecutables();const command=registry.get("codex")?.resolvedCommand;assert.ok(command);
  for(const trial of ["gpt-6.2-sol","gpt-6.3-astra"] as const){
   const before=requests.length;const own=path.join(root,trial);await fs.mkdir(own);
      const launch=await nativeLaunch("codex",{generation:"synthetic",mode:"api-key",model:trial,apiKey:"synthetic-owner-key",endpoint:"https://api.openai.com/v1",modelProfile:{id:"12345678-1234-4123-8123-123456789abc",revision:"a".repeat(64)}},own,{effort:"medium",officialCodexPublicRelay:true});
   assert.ok(launch.codexRelay);assert.deepEqual(launch.hosts,[]);assert.ok(!JSON.stringify(launch.environment).includes("synthetic-owner-key"));assert.ok(!JSON.stringify(launch.args).includes("synthetic-owner-key"));assert.ok(!JSON.stringify(launch.codexRelay).includes("synthetic-owner-key"));
   const decoder=new NativeOutput("codex");
   await runner.run({command,...launch,directory:own,stdin:"Synthetic fixture, answer 285 only.",timeoutMs:25000,onOutput:decoder.feed.bind(decoder)});
   assert.equal(decoder.finish(),answer);
   assert.equal(launch.codexRelay.reportedModel,trial);
   const observed=requests.slice(before);t.diagnostic(JSON.stringify(observed.map(r=>({path:r.url,fields:Object.keys(r.body).sort()}))));assert.equal(observed.filter(r=>r.url==="/v1/responses").length,1);assert.ok(observed.every(r=>r.url==="/v1/responses"||/^\/v1\/models\?client_version=[0-9.]+$/.test(r.url)),"only catalog discovery and one actual inference are allowed");
   const body=observed.find(r=>r.url==="/v1/responses")!.body;assert.equal(body.model,trial);assert.equal(body.stream,true);assert.equal(body.max_tokens,undefined);assert.equal(body.temperature,undefined);
   assert.equal((body.reasoning as {effort?:string}|undefined)?.effort,"medium");
   const toolMetadata=(body.tools as Array<{type?:string;name?:string}>|undefined)?.map(tool=>({type:tool.type,name:tool.name}))??[];
   assert.deepEqual(toolMetadata,[]);assert.equal(body.client_metadata,undefined);assert.equal(body.prompt_cache_key,undefined);
   assert.ok(Array.isArray(body.input)&&body.input.every(i=>i.role&&Array.isArray(i.content)&&Object.keys(i).sort().join(",")==="content,role"));
   assert.equal(observed.length,1);
   const headers=observed[0]!.headers;assert.equal(headers.authorization,"Bearer synthetic-owner-key");assert.ok(Object.keys(headers).every(k=>!k.startsWith("x-codex")&&!k.startsWith("x-openai-internal")));
   t.diagnostic(JSON.stringify({requestFields:Object.keys(body).sort(),model:body.model,stream:body.stream,reasoningEffort:(body.reasoning as {effort?:string}|undefined)?.effort,tools:toolMetadata}));
  }
  for(const bad of ["postterminal","provider-400","model-mismatch"] as const){
   mode=bad;const before=requests.length;const own=path.join(root,bad);await fs.mkdir(own);
   const launch=await nativeLaunch("codex",{generation:"synthetic",mode:"api-key",model:"gpt-6.2-sol",apiKey:"synthetic-owner-key",endpoint:"https://api.openai.com/v1",modelProfile:{id:"12345678-1234-4123-8123-123456789abc",revision:"a".repeat(64)}},own,{effort:"medium",officialCodexPublicRelay:true});
   const decoder=new NativeOutput("codex");
   await assert.rejects(async()=>{await runner.run({command,...launch,directory:own,stdin:"Synthetic fixture, answer 285 only.",timeoutMs:25000,onOutput:decoder.feed.bind(decoder)});decoder.finish();},(error:unknown)=>{
    assert.ok(!String(error).includes("PRIVATE FIXTURE"));
    if(bad==="provider-400")assert.ok(String(error).includes("model_provider_400_reasoning"));
    return true;
   });
   assert.equal(launch.codexRelay?.reportedModel,undefined);
   assert.equal(requests.length-before,1);
  }
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await fs.rm(root,{recursive:true,force:true});}
});
