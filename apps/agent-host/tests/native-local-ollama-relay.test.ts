import test from "node:test";
import http from "node:http";
import {getEventListeners,once} from "node:events";
import type {Socket} from "node:net";
import {createGeminiLocalConnect} from "../src/native-tools/local-ollama-relay.js";
import assert from "node:assert/strict";
import {createLocalOllamaVerifier} from "../src/sources/egress-policy.js";
import {createOpenCodeLocalRelay,createNativeLocalRelay,createNativeLocalRelayPlan,nativeLocalRelayHandler,translateOpenCodeLocalChat,translateCodexLocalChat,translateClaudeLocalChat,translateGeminiLocalChat,LOCAL_OLLAMA_ORIGIN,ISOLATED_OLLAMA_ORIGIN} from "../src/native-tools/local-ollama-relay.js";
const model="gemma4:e2b-it-qat",digest="a".repeat(64);
const request={model,stream:true,tools:[],tool_choice:"auto",max_tokens:32000,messages:[{role:"system",content:"synthetic fixture"},{role:"user",content:[{type:"text",text:"hello"}]}]};
const frame=(content:string,done=false)=>({model,created_at:"fixture",message:{role:"assistant",content},done,...(done?{done_reason:"stop",prompt_eval_count:12,eval_count:2,load_duration:1000000,prompt_eval_duration:2000000,eval_duration:3000000}:{})});
function fixture(origin:typeof LOCAL_OLLAMA_ORIGIN|typeof ISOLATED_OLLAMA_ORIGIN=LOCAL_OLLAMA_ORIGIN){
 let cloudDisabled=true,remote=false,nextDigest=digest,driftAfterCall=false,mode:"normal"|"bad-model"|"tools"|"truncated"|"after-terminal"|"cancel"="normal";
 let calls=0,inspections=0,postTimeouts=0;const records:Array<{path:string;method:string;body?:unknown}>=[];
 const inspectDaemonCloudDisabled=async()=>{
  inspections++;if(calls>0&&postTimeouts>0){postTimeouts--;return {confirmed:false as const,reason:"ollama_listener_inspection_timeout"};}
  return cloudDisabled?{confirmed:true as const,source:"local_daemon_env" as const}:{confirmed:false as const,reason:"ollama_cloud_not_disabled"};
 };
 const fetchImpl:typeof fetch=async(input,init)=>{
  const url=new URL(String(input));assert.equal(url.origin,origin);assert.equal(init?.redirect,"error");
  const body=typeof init?.body==="string"?JSON.parse(init.body):undefined;
  records.push({path:url.pathname,method:init?.method??"GET",body});
  const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{"Content-Type":"application/json"}});
  if(url.pathname==="/api/version")return json({version:"0.40.25"});
  if(url.pathname==="/api/tags")return json({models:[{name:model,size:3_000_000_000,digest:nextDigest,...(remote?{remote_host:"fixture"}:{})}]});
  if(url.pathname==="/api/show")return json({details:{format:"gguf"},modelfile:"FROM /fixture/weights.gguf"});
  assert.equal(url.pathname,"/api/chat");assert.equal(init?.method,"POST");calls++;
  if(driftAfterCall)nextDigest="b".repeat(64);
  const first=frame("喵",false),last=frame("!",true);
  const sequence=mode==="bad-model"?[{...first,model:"other:latest"},last]:mode==="tools"?[{...first,message:{...first.message,tool_calls:[{function:{name:"unsafe"}}]}},last]:mode==="truncated"?[first]:mode==="after-terminal"?[first,last,first]:[first,last];
  const encoded=new TextEncoder().encode(sequence.map(v=>JSON.stringify(v)).join("\n")+"\n");
  const stream=new ReadableStream<Uint8Array>({
   start(c){
    if(mode==="cancel"){init?.signal?.addEventListener("abort",()=>c.error(new Error("cancelled")),{once:true});return;}
    for(let i=0;i<encoded.length;i+=7)c.enqueue(encoded.slice(i,i+7));c.close();
   }
  });
  return new Response(stream,{headers:{"Content-Type":"application/x-ndjson"}});
 };
 return {options:{fixture:{fetchImpl,inspectDaemonCloudDisabled}},records,async pin(){
  const proof=await createLocalOllamaVerifier({fetchImpl,inspectDaemonCloudDisabled})({origin,model});assert.ok(proof.verifiedLocal);return {...proof,origin};
 },calls:()=>calls,mode:(v:typeof mode)=>{mode=v;},cloud:(v:boolean)=>{cloudDisabled=v;},remote:(v:boolean)=>{remote=v;},digest:(v:string)=>{nextDigest=v;},drift:()=>{driftAfterCall=true;},postTimeouts:(count:number)=>{postTimeouts=count;},inspections:()=>inspections};
}
test("strict local chat translation preserves exact model, messages and finite local options; unsupported input never enters Ollama",async()=>{
 const f=fixture(),pin=await f.pin();
 assert.deepEqual(translateOpenCodeLocalChat(request,pin),{model,stream:true,think:false,truncate:false,shift:false,messages:[{role:"system",content:"synthetic fixture"},{role:"user",content:"hello"}],options:{num_ctx:16384,num_predict:4096,temperature:0}});
 for(const bad of [{...request,model:"other:latest"},{...request,stream:false},{...request,tools:[{type:"function"}]},{...request,tool_choice:"required"},{...request,parallel_tool_calls:true},{...request,messages:[{role:"tool",content:"result"}]},{...request,messages:[{role:"user",content:[{type:"image_url",image_url:"https://other"}]}]},{...request,messages:[{role:"user",content:"x".repeat(60000)}]},{...request,options:{num_ctx:900000}},{...request,n:2}]){
  assert.throws(()=>translateOpenCodeLocalChat(bad,pin));
 }
 assert.equal(f.calls(),0);
});
test("exact pinned daemon proof and one native Ollama call, stream content, usage and terminal only after proof",async()=>{
 const f=fixture(),pin=await f.pin(),relay=createOpenCodeLocalRelay(pin,f.options),frames:string[]=[];
 const receipt=await relay.dispatch(request,new AbortController().signal,v=>frames.push(v));
 assert.equal(f.calls(),1);
 assert.equal(receipt.adapter,"opencode-ollama-chat-relay-v1");assert.equal(receipt.model,model);assert.equal(receipt.digest,digest);assert.equal(receipt.providerModelVerified,true);assert.equal(receipt.appliedOutputTokens,4096);assert.deepEqual(receipt.timing,{inputTokens:12,outputTokens:2,loadMs:1,prefillMs:2,decodeMs:3});
 const chatIndex=f.records.findIndex(r=>r.path==="/api/chat");
 assert.deepEqual(f.records.slice(chatIndex-3,chatIndex).map(x=>x.path),["/api/version","/api/tags","/api/show"]);
 assert.deepEqual(f.records.slice(chatIndex+1).map(x=>x.path),["/api/version","/api/tags","/api/show"]);
 assert.ok(frames.join("").includes("喵"));assert.equal(frames.at(-1),"data: [DONE]\n\n");
 await assert.rejects(relay.dispatch(request,new AbortController().signal,()=>{}),/local_relay_reused/);assert.equal(f.calls(),1);
});
test("cloud-disabled proof, remote flag, digest and fingerprint changes fail closed before/after dispatch",async()=>{
 for(const type of ["cloud","remote","digest","post-drift"] as const){
  const f=fixture(),pin=await f.pin(),relay=createOpenCodeLocalRelay(pin,f.options),frames:string[]=[];
  if(type==="cloud")f.cloud(false);if(type==="remote")f.remote(true);if(type==="digest")f.digest("c".repeat(64));if(type==="post-drift")f.drift();
  await assert.rejects(relay.dispatch(request,new AbortController().signal,v=>frames.push(v)),type==="cloud"?/local_relay_proof_cloud_not_disabled/:type==="remote"?/local_relay_proof_remote_model/:/local_relay_binding_changed_digest/);
  assert.equal(f.calls(),type==="post-drift"?1:0);assert.ok(!frames.includes("data: [DONE]\n\n"));
 }
});
test("malicious tools, wrong model, premature EOF and extra post-terminal frame never produce a terminal SSE event",async()=>{
 for(const mode of ["bad-model","tools","truncated","after-terminal"] as const){
  const f=fixture(),pin=await f.pin(),relay=createOpenCodeLocalRelay(pin,f.options),frames:string[]=[];f.mode(mode);
  await assert.rejects(relay.dispatch(request,new AbortController().signal,v=>frames.push(v)),/local_relay_invalid_stream/);
  assert.equal(f.calls(),1);assert.ok(!frames.includes("data: [DONE]\n\n"));
 }
});
test("cancellation stops a single dispatch, no retry or completion",async()=>{
 const f=fixture(),pin=await f.pin(),relay=createOpenCodeLocalRelay(pin,f.options),controller=new AbortController(),frames:string[]=[];f.mode("cancel");
 const pending=relay.dispatch(request,controller.signal,v=>frames.push(v));
 while(!f.calls())await new Promise(r=>setTimeout(r,1));controller.abort();
 await assert.rejects(pending,/local_relay_cancelled/);assert.equal(f.calls(),1);assert.equal(frames.length,0);
});

test("separately approved alternate daemon pin is exact; cannot change port or reuse origin fingerprint",async()=>{
 const original=fixture(),originalPin=await original.pin(),alternate=fixture(ISOLATED_OLLAMA_ORIGIN),alternatePin=await alternate.pin();
 assert.notEqual(originalPin.fingerprint,alternatePin.fingerprint);
 assert.throws(()=>createOpenCodeLocalRelay({...originalPin,origin:"http://127.0.0.1:1234"} as unknown as typeof originalPin,original.options),/local_relay_unverified_model/);
 const drift=createOpenCodeLocalRelay({...originalPin,origin:ISOLATED_OLLAMA_ORIGIN},alternate.options);
 await assert.rejects(drift.dispatch(request,new AbortController().signal,()=>{}),/local_relay_binding_changed_fingerprint/);assert.equal(alternate.calls(),0);
 const valid=createOpenCodeLocalRelay(alternatePin,alternate.options);
 await valid.dispatch(request,new AbortController().signal,()=>{});assert.equal(alternate.calls(),1);
});

const codexRequest={model,stream:true,store:false,input:[{id:"catalog",type:"additional_tools",role:"developer",tools:[{type:"namespace"}]},{id:"system",type:"message",role:"developer",content:[{type:"input_text",text:"synthetic fixture"}]},{id:"user",type:"message",role:"user",content:[{type:"input_text",text:"hello"}]}],tools:[{type:"function",name:"unused"}],tool_choice:"auto",reasoning:{effort:"medium"}};
const claudeRequest={model,stream:true,tools:[],max_tokens:32000,system:[{type:"text",text:"x-anthropic-billing-header: synthetic ignored"},{type:"text",text:"synthetic fixture"}],messages:[{role:"user",content:[{type:"text",text:"hello"}]}]};
const geminiRequest={contents:[{role:"user",parts:[{text:"hello"}]}],systemInstruction:{parts:[{text:"synthetic fixture"}]},tools:[{functionDeclarations:[]}],generationConfig:{maxOutputTokens:32000}};
test("native protocol text-only lowering and one terminal actual local identity without provider tools",async()=>{
 for(const [protocol,raw,translate,terminal] of [
  ["codex",codexRequest,translateCodexLocalChat,"response.completed"],
  ["claude-code",claudeRequest,translateClaudeLocalChat,"message_stop"],
  ["gemini-cli",geminiRequest,translateGeminiLocalChat,'"finishReason":"STOP"']
 ] as const){
  const f=fixture(),pin=await f.pin(),wire:string[]=[];
  const translated=translate(raw,pin);assert.deepEqual(translated.messages,[{role:"system",content:"synthetic fixture"},{role:"user",content:"hello"}]);assert.equal(translated.model,model);assert.equal(translated.options.num_predict,4096);assert.equal(translated.think,false);
  const relay=createNativeLocalRelay(protocol,pin,f.options);
  const receipt=await relay.dispatch(raw,new AbortController().signal,value=>wire.push(value));
  assert.equal(f.calls(),1);assert.equal(receipt.model,model);assert.equal(receipt.providerModelVerified,true);assert.equal(receipt.timing.inputTokens,12);assert.ok(receipt.adapter.startsWith(protocol==="claude-code"?"claude-":protocol==="gemini-cli"?"gemini-":protocol+"-"));
  const joined=wire.join("");assert.ok(joined.includes(terminal));assert.ok(joined.includes("喵"));assert.ok(joined.includes(model));assert.ok(!joined.includes("x-anthropic-billing-header")&&!joined.includes("unused"));
  assert.ok(!f.records.some(record=>record.path==="/api/chat"&&JSON.stringify(record.body).includes("tools")));
  await assert.rejects(relay.dispatch(raw,new AbortController().signal,()=>{}),/local_relay_reused/);
 }
});
test("every protocol rejects unsupported input and cannot deliver terminal if Ollama tool or identity changes",async()=>{
 const f=fixture(),pin=await f.pin();
 assert.throws(()=>translateCodexLocalChat({...codexRequest,input:[{type:"function_call_output",output:"unsafe"}]},pin));
 assert.throws(()=>translateClaudeLocalChat({...claudeRequest,messages:[{role:"user",content:[{type:"tool_result",content:"unsafe"}]}]},pin));
 assert.throws(()=>translateGeminiLocalChat({...geminiRequest,contents:[{role:"user",parts:[{functionResponse:{name:"unsafe"}}]}]},pin));
 assert.throws(()=>createNativeLocalRelay("codex",pin,{...f.options,requestedEffort:"persistent"}));
 for(const [protocol,raw,terminal] of [["codex",codexRequest,"response.completed"],["claude-code",claudeRequest,"message_stop"],["gemini-cli",geminiRequest,'"finishReason":"STOP"']] as const){
  for(const failure of ["tools","bad-model","truncated","after-terminal"] as const){
   const f=fixture(),pin=await f.pin(),wire:string[]=[];f.mode(failure);
   await assert.rejects(createNativeLocalRelay(protocol,pin,f.options).dispatch(raw,new AbortController().signal,value=>wire.push(value)),/local_relay_invalid_stream/);
   assert.equal(f.calls(),1);assert.ok(!wire.join("").includes(terminal));
  }
 }
});

test("authenticated exact local sentinel rejects mismatched host/path/key and replay; zero hidden upstream calls",async()=>{
 for(const [protocol,raw,path] of [
  ["opencode",request,"http://betterme.invalid:80/v1/chat/completions"],
  ["codex",codexRequest,"http://betterme.invalid/v1/responses"],
  ["claude-code",claudeRequest,"http://betterme.invalid/v1/messages?beta=true"],
  ["gemini-cli",geminiRequest,"http://betterme.invalid/v1beta/models/"+model+":streamGenerateContent?alt=sse"]
 ] as const){
  const f=fixture(),pin=await f.pin(),plan=createNativeLocalRelayPlan(protocol,pin),handler=nativeLocalRelayHandler(plan,"Basic fixture",undefined,f.options.fixture);
  const key=protocol==="claude-code"?"x-api-key":protocol==="gemini-cli"?"x-goog-api-key":"authorization";
  const auth=key==="authorization"?`Bearer ${plan.nonce}`:plan.nonce;
  const server=http.createServer((req,res)=>{void handler(req,res);});await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));const address=server.address();assert.ok(address&&typeof address!=="string");
  const post=(override:http.RequestOptions={})=>new Promise<{status:number;body:string}>((resolve,reject)=>{
   const data=JSON.stringify(raw);
   const req=http.request({host:"127.0.0.1",port:address.port,method:"POST",agent:false,path,headers:{Host:"betterme.invalid","proxy-authorization":"Basic fixture",[key]:auth,"content-type":"application/json","content-length":Buffer.byteLength(data)},...override},res=>{let body="";res.on("data",c=>body+=c);res.on("end",()=>resolve({status:res.statusCode!,body}));});
   req.on("error",reject);req.end(data);
  });
  try{
   assert.equal((await post({path:"http://other.invalid/v1/responses"})).status,403);
   assert.equal((await post({path:path+"?arbitrary=1"})).status,403);
   assert.equal((await post({headers:{Host:"betterme.invalid","proxy-authorization":"Basic fixture",[key]:"wrong","content-type":"application/json","content-length":Buffer.byteLength(JSON.stringify(raw))}})).status,403);
   assert.equal(f.calls(),0);
   assert.equal((await post()).status,200);assert.equal(f.calls(),1);assert.ok(plan.receipt?.providerModelVerified);
   assert.equal((await post()).status,403);assert.equal(f.calls(),1);
  }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
 }
});

test("local Gemini CONNECT terminates in process, authenticates each layer and never admits another request", {timeout:20_000}, async()=>{
 for(const scenario of ["ok","wrong-nonce","wrong-model","inner-proxy","inner-host","malformed","abort","other-cli"] as const){
  const f=fixture(ISOLATED_OLLAMA_ORIGIN),controller=new AbortController();
  const plan=createNativeLocalRelayPlan(scenario==="other-cli"?"codex":"gemini-cli",await f.pin());
  const auth="Basic synthetic-only";
  const handler=nativeLocalRelayHandler(plan,auth,controller.signal,f.options.fixture);
  const accept=createGeminiLocalConnect(plan.protocol,auth,handler,controller.signal);
  const server=http.createServer((_req,res)=>res.destroy());
  const sockets=new Set<Socket>();
  server.on("connection",socket=>{sockets.add(socket);socket.on("error",()=>socket.destroy());socket.once("close",()=>sockets.delete(socket));});
  server.on("connect",(req,client,head)=>{
   if(!accept(req,client,head))client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const connect=async(target="betterme.invalid:80",proxy=auth,host="betterme.invalid")=>{
   const req=http.request({host:"127.0.0.1",port:address.port,method:"CONNECT",agent:false,path:target,headers:{Host:host,"Proxy-Authorization":proxy}});
   const reply=once(req,"connect");req.end();
   const [res,socket]=await reply as [http.IncomingMessage,Socket];
   socket.on("error",()=>socket.destroy());
   if(res.statusCode!==200)socket.destroy();
   return {status:res.statusCode,socket};
  };
  try{
   assert.equal((await connect("example.invalid:80")).status,403);
   assert.equal((await connect("betterme.invalid:443")).status,403);
   assert.equal((await connect(undefined,"Basic other")).status,403);
   assert.equal((await connect(undefined,undefined,"other.invalid")).status,403);
   const {status,socket}=await connect();
   if(scenario==="other-cli"){assert.equal(status,403);continue;}
   assert.equal(status,200);
   const closed=once(socket,"close");
   let reply="";socket.on("data",data=>{reply+=data.toString();});
   if(scenario==="abort")controller.abort();
   else if(scenario==="malformed")socket.write("not HTTP\r\n\r\n");
   else{
    const name=scenario==="wrong-model"?"other:latest":model;
    const key=scenario==="wrong-nonce"?"different":plan.nonce;
    const body=JSON.stringify(geminiRequest);
    const request=[
     "POST /v1beta/models/"+name+":streamGenerateContent?alt=sse HTTP/1.1",
     "Host: "+(scenario==="inner-host"?"other.invalid":"betterme.invalid"),
     "X-Goog-Api-Key: "+key,"Content-Type: application/json","Content-Length: "+Buffer.byteLength(body),
     ...(scenario==="inner-proxy"?["Proxy-Authorization: "+auth]:[]),"Connection: close","","",
    ].join("\r\n")+body;
    socket.write(request);
   }
   await closed;
   assert.equal((await connect()).status,403,"a second CONNECT is always denied");
   assert.equal(f.calls(),scenario==="ok"?1:0);
   assert.equal(Boolean(plan.receipt),scenario==="ok");
   if(scenario==="ok")assert.match(reply,/^HTTP\/1.1 200 /);
   else if(scenario!=="abort"&&scenario!=="malformed")assert.match(reply,/^HTTP\/1.1 403 /);
   assert.equal(getEventListeners(controller.signal,"abort").length,0);
  }finally{
   controller.abort();
   for(const socket of sockets)socket.destroy();
   await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
 }
});

test("authenticated local relay retains finite rejection and never retries malformed requests",async()=>{
 const f=fixture(),plan=createNativeLocalRelayPlan("opencode",await f.pin());
 const server=http.createServer(nativeLocalRelayHandler(plan,"Basic fixture",undefined,f.options.fixture));
 await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));const address=server.address();assert.ok(address&&typeof address!=="string");
 const post=(nonce:string)=>new Promise<{status:number;body:string}>((resolve,reject)=>{
  const data=JSON.stringify({...request,unknownPrivateInput:"fixture-secret-marker"});
  const req=http.request({host:"127.0.0.1",port:address.port,method:"POST",agent:false,path:"http://betterme.invalid/v1/chat/completions",headers:{Host:"betterme.invalid","proxy-authorization":"Basic fixture",authorization:`Bearer ${nonce}`,"content-type":"application/json","content-length":Buffer.byteLength(data)}},res=>{let body="";res.on("data",c=>body+=c);res.on("end",()=>resolve({status:res.statusCode!,body}));});req.on("error",reject);req.end(data);
 });
 try{
  assert.equal((await post("wrong")).status,403);assert.equal(plan.failure,undefined);
  const result=await post(plan.nonce);assert.equal(result.status,422);assert.deepEqual(plan.failure,{code:"local_relay_invalid_request",status:422});assert.ok(!result.body.includes("fixture-secret-marker"));assert.equal(f.calls(),0);
  assert.equal((await post(plan.nonce)).status,403);assert.equal(f.calls(),0);assert.equal(plan.receipt,undefined);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});

test("post-terminal proof timeout rechecks metadata only once; explicit identity drift stays final",async()=>{
 for(const attempts of [1,2] as const){
  const f=fixture(),pin=await f.pin(),relay=createOpenCodeLocalRelay(pin,f.options),frames:string[]=[];f.postTimeouts(attempts);const before=f.inspections();
  if(attempts===1){const receipt=await relay.dispatch(request,new AbortController().signal,v=>frames.push(v));assert.equal(receipt.providerModelVerified,true);assert.equal(frames.at(-1),"data: [DONE]\n\n");}
  else{await assert.rejects(relay.dispatch(request,new AbortController().signal,v=>frames.push(v)),/local_relay_proof_timeout/);assert.ok(!frames.includes("data: [DONE]\n\n"));}
  assert.equal(f.calls(),1);assert.equal(f.inspections()-before,3);
 }
 const f=fixture(),pin=await f.pin(),before=f.inspections();f.drift();
 await assert.rejects(createOpenCodeLocalRelay(pin,f.options).dispatch(request,new AbortController().signal,()=>{}),/local_relay_binding_changed_digest/);assert.equal(f.calls(),1);assert.equal(f.inspections()-before,2);
});
