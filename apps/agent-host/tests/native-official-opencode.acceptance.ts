/** Opt-in actual OpenCode binary, synthetic official-host TLS fixture. No real provider calls. */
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
test("actual OpenCode official reasoning route and sanitized failure, exclusively through local TLS", {skip:process.platform!=="darwin",timeout:65000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"bm-official-open-"));
 const key=path.join(root,"key.pem"),cert=path.join(root,"cert.pem");
 await promisify(execFile)("/usr/bin/openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=api.openai.com","-addext","subjectAltName=DNS:api.openai.com"]);
 let shouldFail=false; const requests:Array<{url:string,body:Record<string,unknown>}>=[];
 const server=https.createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},async(req,res)=>{
   const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));
   const input=JSON.parse(Buffer.concat(chunks).toString()||"{}");
   requests.push({url:req.url??"",body:input});
   if(req.url!=="/v1/responses"){res.writeHead(400);res.end("{}");return;}
   if(shouldFail){res.writeHead(400,{"Content-Type":"application/json"});res.end(JSON.stringify({error:{type:"invalid_request_error",code:"unsupported_parameter",param:"temperature",message:"synthetic private message"}}));return;}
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
  const registry=new RuntimeRegistry();await registry.discoverExecutables();const command=registry.get("opencode")?.resolvedCommand;assert.ok(command);
  for(const fail of [false,true]){
   shouldFail=fail;const before=requests.length;const own=path.join(root,String(fail));await fs.mkdir(own);
   const ca=path.join(own,"fixture-ca.pem");await fs.copyFile(cert,ca);
   const launch=await nativeLaunch("opencode",{generation:"synthetic",mode:"api-key",model:"gpt-6.2-sol",apiKey:"synthetic-only",endpoint:"https://api.openai.com/v1"},own);
   const decoder=new NativeOutput("opencode");let frames="";
   try{
    const run=runner.run({command,...launch,directory:own,environment:{...launch.environment,SSL_CERT_FILE:ca,NODE_EXTRA_CA_CERTS:ca},stdin:"Synthetic fixture, answer 285 only.",timeoutMs:25000,onOutput:c=>{frames+=c;decoder.feed(c);}});
    if(fail)await assert.rejects(run,(e:unknown)=>e instanceof NativeToolError&&e.code==="model_provider_400_temperature");
    else{await run;assert.equal(decoder.finish(),answer);}
   }catch(e){t.diagnostic(frames.slice(-2000));throw e;}
   const observed=requests.slice(before);assert.equal(observed.length,1);assert.equal(observed[0]?.url,"/v1/responses");
   const body=observed[0]!.body;assert.equal(body.max_output_tokens,32000);assert.equal(body.max_tokens,undefined);assert.equal(body.temperature,undefined);assert.equal((body.tools as unknown[]|undefined)?.length??0,0);
  }
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await fs.rm(root,{recursive:true,force:true});}
});
