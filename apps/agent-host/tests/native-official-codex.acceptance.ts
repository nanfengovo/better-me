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
import {IsolatedNativeProcess,NativeToolError} from "../src/native-tools/process.js";
const answer="285";
const event=(name:string,data:unknown)=>`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
test("actual Codex official Responses wire and sanitized failure, exclusively through local TLS", {skip:process.platform!=="darwin",timeout:65000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"bm-official-codex-"));
 const key=path.join(root,"key.pem"),cert=path.join(root,"cert.pem");
 await promisify(execFile)("/usr/bin/openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=api.openai.com","-addext","subjectAltName=DNS:api.openai.com"]);
 let mode:"success"|"specific"|"known_message"|"known_code"|"generic"="success"; const requests:Array<{url:string,body:Record<string,unknown>}>=[];
 const server=https.createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},async(req,res)=>{
   const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));
   const input=JSON.parse(Buffer.concat(chunks).toString()||"{}");
   requests.push({url:req.url??"",body:input});
   if(req.url!=="/v1/responses"){res.writeHead(400);res.end("{}");return;}
   if(mode!=="success"){res.writeHead(400,{"Content-Type":"application/json"});res.end(JSON.stringify({error:{type:"invalid_request_error",code:mode==="generic"?null:"unsupported_parameter",param:mode==="specific"?"temperature":null,message:mode==="known_message"?"Unsupported parameter: 'client_metadata' is not supported with this model.":"synthetic private message"}}));return;}
   res.setHeader("Content-Type","text/event-stream");
      const item = { id: "msg_fixture", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: answer, annotations: [] }] };
      const response = { id: "resp_fixture", object: "response", created_at: 1, model: input.model, status: "completed", output: [item], usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 } };
      res.end(event("response.created", { type: "response.created", response: { ...response, status: "in_progress", output: [] } })
        + event("response.output_item.added", { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } })
        + event("response.content_part.added", { type: "response.content_part.added", item_id: item.id, output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } })
        + event("response.output_text.delta", { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: answer })
        + event("response.output_text.done", { type: "response.output_text.done", item_id: item.id, output_index: 0, content_index: 0, text: answer })
        + event("response.content_part.done", { type: "response.content_part.done", item_id: item.id, output_index: 0, content_index: 0, part: item.content[0] })
        + event("response.output_item.done", { type: "response.output_item.done", output_index: 0, item })
        + event("response.completed", { type: "response.completed", response })); return;

 });
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 const address=server.address();assert.ok(address&&typeof address!=="string");
 const runner=new IsolatedNativeProcess({connectProvider:async host=>{assert.equal(host,"api.openai.com");return net.connect({host:"127.0.0.1",port:address.port});}});
 try{
  assert.equal(await runner.isolation(),true);
  const registry=new RuntimeRegistry();await registry.discoverExecutables();const command=registry.get("codex")?.resolvedCommand;assert.ok(command);
  for(const trial of ["success","specific","known_message","known_code","generic"] as const){
   mode=trial;const fail=trial!=="success";const before=requests.length;const own=path.join(root,trial);await fs.mkdir(own);
   const ca=path.join(own,"fixture-ca.pem");await fs.copyFile(cert,ca);
   const launch=await nativeLaunch("codex",{generation:"synthetic",mode:"api-key",model:"gpt-6.2-sol",apiKey:"synthetic-only",endpoint:"https://api.openai.com/v1"},own,{effort:"medium"});
   const decoder=new NativeOutput("codex");
   let lineBuffer="";let observedErrorEnvelope: { eventType:string; prefixed:boolean; trailingFields:boolean }|undefined;
   function decode(chunk:string){
    lineBuffer+=chunk;const lines=lineBuffer.split(/\r?\n/);lineBuffer=lines.pop()??"";
    for(const line of lines){if(!line.trim())continue;const frame=JSON.parse(line) as {type:string;message?:string;error?:{message?:string}};
      const message=frame.type==="error"?frame.message:frame.type==="turn.failed"?frame.error?.message:undefined;
      if(typeof message==="string")observedErrorEnvelope={eventType:frame.type,prefixed:/^(?:unexpected status|HTTP(?: status)?)\s+400\b/i.test(message),trailingFields:/}\s*,\s*(?:url|request_id):/i.test(message)};
    } decoder.feed(chunk);
   }
   {
    const run=runner.run({command,...launch,directory:own,environment:{...launch.environment,SSL_CERT_FILE:ca,NODE_EXTRA_CA_CERTS:ca},stdin:"Synthetic fixture, answer 285 only.",timeoutMs:25000,onOutput:decode});
    if(fail){await assert.rejects(run,(e:unknown)=>e instanceof NativeToolError&&e.code===(trial==="specific"?"model_provider_400_temperature":trial==="known_message"?"model_provider_400_client_metadata":trial==="known_code"?"model_provider_400_unsupported_parameter":"native_cli_codex_request_400")&&e.status===400&&!String(e).includes("synthetic private message"));
      assert.ok(observedErrorEnvelope);t.diagnostic(JSON.stringify({errorEnvelope:observedErrorEnvelope}));
    }
    else{await run;assert.equal(decoder.finish(),answer);}
   }
   const observed=requests.slice(before);t.diagnostic(JSON.stringify(observed.map(r=>({path:r.url,fields:Object.keys(r.body).sort()}))));assert.equal(observed.filter(r=>r.url==="/v1/responses").length,1);assert.ok(observed.every(r=>r.url==="/v1/responses"||/^\/v1\/models\?client_version=[0-9.]+$/.test(r.url)),"only catalog discovery and one actual inference are allowed");
   const body=observed.find(r=>r.url==="/v1/responses")!.body;assert.equal(body.model,"gpt-6.2-sol");assert.equal(body.stream,true);assert.equal(body.max_tokens,undefined);assert.equal(body.temperature,undefined);
   assert.equal((body.reasoning as {effort?:string}|undefined)?.effort,"medium");
   const toolMetadata=(body.tools as Array<{type?:string;name?:string}>|undefined)?.map(tool=>({type:tool.type,name:tool.name}))??[];
   assert.ok(toolMetadata.every(tool=>tool.type==="function"&&tool.name==="request_user_input"));
   t.diagnostic(JSON.stringify({requestFields:Object.keys(body).sort(),model:body.model,stream:body.stream,reasoningEffort:(body.reasoning as {effort?:string}|undefined)?.effort,tools:toolMetadata}));
  }
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await fs.rm(root,{recursive:true,force:true});}
});
