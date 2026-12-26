/** Opt-in installed CLI, production account dispatch, isolated TLS on
 * loopback only. No user account, actual model, cloud traffic or API key. */
import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import net from "node:net";
import { promisify } from "node:util";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import { ModelProfileVault } from "../src/model-profiles/vault.js";
import { NativeAccountTools } from "../src/native-tools/service.js";
import { IsolatedNativeProcess } from "../src/native-tools/process.js";
import { RuntimeRegistry, BUILTIN_RUNTIME_DEFINITIONS } from "../src/runtime/registry.js";
import type { NativeDispatchReceipt } from "../src/tasks/provider-observation.js";

const first = "The first line is ready.\n", last = "The final line.";
const lease = {session:"synthetic-only",valid:async()=>true};
const event = (type: string, fields: object) => "event: "+type+"\ndata: "+JSON.stringify({type,...fields})+"\n\n";
const data = (fields: object) => "data: "+JSON.stringify(fields)+"\n\n";

function frames(host: string, model: string): [string, string] {
  if (host === "api.deepseek.com") {
    const delta = (text: string) => event("content_block_delta", {index:1,delta:{type:"text_delta",text}});
    return [
      event("message_start",{message:{id:"msg_fixture",type:"message",role:"assistant",content:[],model,stop_reason:null,usage:{input_tokens:10,output_tokens:0}}})
        +event("content_block_start",{index:0,content_block:{type:"thinking",thinking:""}})
        +event("content_block_delta",{index:0,delta:{type:"thinking_delta",thinking:"synthetic-private\n"}})
        +event("content_block_stop",{index:0})
        +event("content_block_start",{index:1,content_block:{type:"text",text:""}})
        +delta(first.slice(0,8))+delta(first.slice(8)),
      delta(last)+event("content_block_stop",{index:1})
        +event("message_delta",{delta:{stop_reason:"end_turn",stop_sequence:null},usage:{output_tokens:8}})
        +event("message_stop",{}),
    ];
  }
  if (host === "generativelanguage.googleapis.com") {
    const common = {modelVersion:model,responseId:"synthetic-google-id"};
    const chunk = (text:string, thought=false) => data({...common,candidates:[{index:0,content:{role:"model",parts:[{text,thought}]}}]});
    return [
      chunk("synthetic-private\n",true)+chunk(first.slice(0,8))+chunk(first.slice(8)),
      chunk(last)+data({...common,candidates:[{index:0,finishReason:"STOP"}],usageMetadata:{promptTokenCount:12,candidatesTokenCount:8}}),
    ];
  }
  const part = {type:"output_text",text:first+last,annotations:[]};
  const item = {id:"msg_fixture",type:"message",role:"assistant",status:"completed",content:[part]};
  const response = {id:"resp_fixture",object:"response",created_at:1,model};
  const scope = {item_id:item.id,output_index:0,content_index:0};
  const delta = (value:string) => event("response.output_text.delta",{...scope,delta:value});
  return [
    event("response.created",{response:{...response,status:"in_progress",output:[]}})
      +event("response.output_item.added",{output_index:0,item:{...item,status:"in_progress",content:[]}})
      +event("response.content_part.added",{...scope,part:{...part,text:""}})
      +delta(first.slice(0,8))+delta(first.slice(8)),
    delta(last)+event("response.output_text.done",{...scope,text:part.text})
      +event("response.content_part.done",{...scope,part})
      +event("response.output_item.done",{output_index:0,item})
      +event("response.completed",{response:{...response,status:"completed",output:[item],usage:{input_tokens:12,output_tokens:8,total_tokens:20}}}),
  ];
}

for (const [id,host,model,route] of [
  ["codex","api.openai.com","gpt-6.3-astra","/v1/responses"],
  ["claude-code","api.openai.com","gpt-6.2-sol","/v1/responses"],
  ["claude-code","generativelanguage.googleapis.com","gemini-3.1-flash-lite","/v1beta/models/gemini-3.1-flash-lite:streamGenerateContent?alt=sse"],
  ["claude-code","api.deepseek.com","deepseek-v4-pro","/anthropic/v1/messages"],
] as const) test(id+" / "+host+" releases a checked line before the provider finishes", {
  skip:process.platform!=="darwin", timeout:60_000,
}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-progress-tls-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const key=path.join(root,"key.pem"),cert=path.join(root,"cert.pem");
  await promisify(execFile)("/usr/bin/openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN="+host,"-addext","subjectAltName=DNS:"+host]);
  let calls=0,terminalSent=false,early=false,release:(()=>void)|undefined;
  const server=https.createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},async(req,res)=>{
    try {
      calls++;
      assert.equal(calls,1);
      assert.equal(req.method,"POST");
      assert.equal(req.url?.split("?")[0],route.split("?")[0]);
      const chunks:Buffer[]=[];
      for await (const c of req) chunks.push(Buffer.from(c));
      const body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if(host!=="generativelanguage.googleapis.com") assert.equal(body.model,model);
      assert.ok(body.tools===undefined||body.tools.length===0);
      const [start,end]=frames(host,model);
      res.setHeader("Content-Type","text/event-stream");
      res.write(start);
      await new Promise<void>(resolve=>{
        const timeout=setTimeout(resolve,5000);
        release=()=>{clearTimeout(timeout);resolve();};
      });
      terminalSent=true;
      res.end(end);
    }catch{res.destroy();}
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const registry=new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.filter(d=>d.id===id)});
  await registry.discoverExecutables();
  const runner=new IsolatedNativeProcess({relayCa:await fs.readFile(cert,"utf8"),connectProvider:async requested=>{
    assert.equal(requested,host);
    return net.connect({host:"127.0.0.1",port:address.port});
  }});
  if(host==="api.deepseek.com"){
    const run=runner.run.bind(runner);
    runner.run=async input=>{
      if(!input.args.includes("--print"))return run(input);
      const ca=path.join(input.directory,"fixture-ca.pem");
      await fs.copyFile(cert,ca);
      return run({...input,environment:{...input.environment,SSL_CERT_FILE:ca,NODE_EXTRA_CA_CERTS:ca}});
    };
  }
  const vault=new ModelProfileVault({ownerId:"synthetic",directory:root,encryption:createTestCredentialEncryption()});
  const service=new NativeAccountTools({directory:path.join(root,"native"),registry,runner,modelProfileVault:vault});
  try {
    const google=host==="generativelanguage.googleapis.com";
    const profile=await vault.save({provider:google?"gemini":"openai-compatible",
      baseUrl:google?"https://"+host+"/v1beta/openai/":"https://"+host+(host==="api.openai.com"?"/v1":""),
      model,apiKey:"synthetic-pinned-credential-only",temperature:0.3});
    await service.authorizeApi(id,{mode:"saved-model-profile",modelProfileId:profile.id,expectedRevision:profile.revision,consent:true},lease);
    const dispatch=await service.reasoner(id,lease);
    let receipt:NativeDispatchReceipt|undefined,observed="";
    const result=await dispatch("Synthetic fixture, two lines only.",new AbortController().signal,undefined,r=>{receipt=r;},undefined,delta=>{
      observed+=delta;
      if(!terminalSent&&observed===first){early=true;release?.();}
    });
    t.diagnostic(JSON.stringify({early,calls,timeline:receipt?.timeline}));
    assert.equal(calls,1);
    assert.ok(early,"Host must see the verified first line while terminal frames are blocked");
    assert.equal(result,first+last);
    assert.equal(observed,result);
    assert.equal(receipt?.timeline?.deliveryPolicy,"accepted_fragments");
    if(host!=="api.deepseek.com")assert.equal(receipt?.providerModelVerified,true);
  } finally {
    release?.();
    await service.close();
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});
