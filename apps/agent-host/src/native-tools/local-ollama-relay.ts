/** Isolated, not yet routed. Only a fixed local Ollama daemon with verified,
 * owner-pinned digest and daemon fingerprint may serve a native CLI. */
import http,{type IncomingMessage,type ServerResponse} from "node:http";
import { Readable, type Duplex } from "node:stream";
import { randomBytes,randomUUID } from "node:crypto";
import { createLocalOllamaVerifier,inspectLoopbackOllamaDaemon,type LocalOllamaVerifier,type OllamaDaemonCloudCheckResult,type VerifiedLocalOllamaProof } from "../sources/egress-policy.js";
import { CareerTaskError } from "../tasks/evidence.js";
import { readTaskStream } from "../tasks/task-reply-stream.js";
import { observeRelayText } from "./relay-preview.js";

export const LOCAL_OLLAMA_ORIGIN="http://127.0.0.1:11434";
export const ISOLATED_OLLAMA_ORIGIN="http://127.0.0.1:11435";
type NativeLocalOrigin=typeof LOCAL_OLLAMA_ORIGIN|typeof ISOLATED_OLLAMA_ORIGIN;
function supportedOrigin(value:unknown):value is NativeLocalOrigin{return value===LOCAL_OLLAMA_ORIGIN||value===ISOLATED_OLLAMA_ORIGIN;}
const inspectActualDaemon=(origin:string,signal?:AbortSignal)=>inspectLoopbackOllamaDaemon(origin,signal,{env:{}});

const MAX_INPUT_BYTES=48*1024, MAX_OUTPUT_BYTES=256*1024, MAX_OUTPUT_TOKENS=4096, MAX_CONTEXT_TOKENS=16384, MAX_ACTIVE_MS=180_000;
type Obj=Record<string,unknown>;
const obj=(x:unknown):Obj|undefined=>x&&typeof x==="object"&&!Array.isArray(x)?x as Obj:undefined;
const localFailureCodes=["local_relay_invalid_request","local_relay_unverified_model","local_relay_binding_changed","local_relay_invalid_stream","local_relay_reused","local_relay_output_limit","local_relay_cancelled","local_relay_transport_failed",
 "local_relay_proof_timeout","local_relay_proof_listener_unverified","local_relay_proof_cloud_not_disabled","local_relay_proof_remote_model","local_relay_proof_metadata_unverified","local_relay_binding_changed_model","local_relay_binding_changed_digest","local_relay_binding_changed_fingerprint"] as const;
type Code=typeof localFailureCodes[number];
export type LocalRelayFailure=Readonly<{code:Code;status:number}>;
export function isLocalRelayFailureCode(code:string):code is Code{return localFailureCodes.includes(code as Code);}
function guard(value:unknown,code:Code="local_relay_invalid_request",status=422):asserts value{if(!value)throw new CareerTaskError(code,status);}
function exactModel(value:unknown):value is string{return typeof value==="string"&&/^[A-Za-z0-9_.:/-]{1,120}$/.test(value)&&!/(?:-cloud|:cloud)(?:$|[:/])/i.test(value)&&value.includes(":")&&!value.includes("..")&&!value.startsWith("/")&&!value.endsWith(":");}
function digest(value:unknown):value is string{return typeof value==="string"&&/^[a-f0-9]{64}$/i.test(value);}
function safeInt(value:unknown,max:number):value is number{return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=max;}
type Message={role:"system"|"user";content:string};
type LocalBody={model:string;stream:true;think:false;truncate:false;shift:false;messages:Message[];options:{num_ctx:number;num_predict:number;temperature:number;top_p?:number;top_k?:number}};
export type LocalPinnedProof=Pick<VerifiedLocalOllamaProof,"model"|"digest"|"fingerprint">&{origin:NativeLocalOrigin};
export type LocalLimits={contextTokens:number;outputTokens:number;maxActiveMs:number};
const defaults:LocalLimits={contextTokens:MAX_CONTEXT_TOKENS,outputTokens:MAX_OUTPUT_TOKENS,maxActiveMs:MAX_ACTIVE_MS};

/** Host only. Explicit direct socket, never global HTTP(S)_PROXY and no DNS.
 * Routes are fixed and redirects never followed. Fixture injection is trusted,
 * not selectable by a CLI or an HTTP caller. */
function directLocalFetch(origin:NativeLocalOrigin):typeof fetch{
 guard(supportedOrigin(origin));
 const port=origin===LOCAL_OLLAMA_ORIGIN?11434:11435;
 return async(input,init={})=>{
 const target=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url);
 const method=(init.method??"GET").toUpperCase();
 guard(target.origin===origin&&!target.search&&!target.hash&&!target.username&&!target.password&&(
  method==="GET"&&["/api/version","/api/tags"].includes(target.pathname)||
  method==="POST"&&["/api/show","/api/chat"].includes(target.pathname)
 ));
 guard(method==="GET"?init.body==null:typeof init.body==="string"&&Buffer.byteLength(init.body)<=MAX_INPUT_BYTES);
 const body=typeof init.body==="string"?init.body:undefined;
 init.signal?.throwIfAborted();
 return new Promise<Response>((resolve,reject)=>{
  const req=http.request({host:"127.0.0.1",port,path:target.pathname,method,agent:false,signal:init.signal??undefined,
   headers:{Accept:"application/json, application/x-ndjson",...(body?{"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}:{})}},res=>{
   const headers=new Headers();for(const [key,value] of Object.entries(res.headers))if(typeof value==="string")headers.set(key,value);
   if((res.statusCode??0)>=300&&(res.statusCode??0)<400){res.destroy();reject(new CareerTaskError("local_relay_transport_failed",502));return;}
   const status=res.statusCode??502;
   if(status<200||status>599||[204,205,304].includes(status)){res.destroy();reject(new CareerTaskError("local_relay_transport_failed",502));return;}
   try{resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>,{status,headers}));}
   catch{res.destroy();reject(new CareerTaskError("local_relay_transport_failed",502));}
  });
  req.once("error",()=>reject(new CareerTaskError("local_relay_transport_failed",502)));req.end(body);
 });
 };
}

/** For future profile admission, not automatic binding or acquisition. Call
 * with exact installed name only; caller must explicitly persist the result
 * for the owner/revision and re-resolve it before each dispatch. */
export async function proveLocalOllamaNativeModel(model:string,signal?:AbortSignal,origin:NativeLocalOrigin=LOCAL_OLLAMA_ORIGIN):Promise<VerifiedLocalOllamaProof&{origin:NativeLocalOrigin}>{
 guard(exactModel(model)&&supportedOrigin(origin),"local_relay_unverified_model",403);
 const verifier=createLocalOllamaVerifier({fetchImpl:directLocalFetch(origin),inspectDaemonCloudDisabled:inspectActualDaemon});
 const proof=await verifier({origin,model,signal});
 guard(proof.verifiedLocal&&proof.model===model&&digest(proof.digest)&&digest(proof.fingerprint)&&proof.cloudDisabledSource,"local_relay_unverified_model",403);
 return {...proof,origin};
}

/** Strict OpenCode compatible Chat Completions subset (single source-free
 * text turn). Translate into one bounded native Ollama chat request with
 * no tools, media, arbitrary options or hidden fallback. */
export function translateOpenCodeLocalChat(input:unknown,pin:LocalPinnedProof,limits:LocalLimits=defaults):LocalBody{
 const x=obj(input);
 guard(exactModel(pin.model)&&digest(pin.digest)&&digest(pin.fingerprint)&&supportedOrigin(pin.origin));
 guard(safeInt(limits.contextTokens,MAX_CONTEXT_TOKENS)&&limits.contextTokens>=1024&&safeInt(limits.outputTokens,MAX_OUTPUT_TOKENS)&&limits.outputTokens>=1&&limits.outputTokens<=limits.contextTokens-512&&safeInt(limits.maxActiveMs,MAX_ACTIVE_MS)&&limits.maxActiveMs>=1);
 guard(x&&x.model===pin.model&&x.stream===true&&Array.isArray(x.messages)&&x.messages.length>=1&&x.messages.length<=64);
 const allowed=new Set(["model","messages","stream","max_tokens","max_completion_tokens","temperature","tools","tool_choice","parallel_tool_calls","stream_options","n"]);
 guard(Object.keys(x).every(k=>allowed.has(k)));
 guard(x.n===undefined||x.n===1);
 guard(x.tools===undefined||Array.isArray(x.tools)&&x.tools.length===0);
 guard(x.tool_choice===undefined||x.tool_choice==="none"||x.tool_choice==="auto");
 guard(x.parallel_tool_calls===undefined||x.parallel_tool_calls===false);
 if(x.stream_options!==undefined){const streamOptions=obj(x.stream_options);guard(streamOptions&&Object.keys(streamOptions).every(k=>k==="include_usage")&&(streamOptions.include_usage===undefined||typeof streamOptions.include_usage==="boolean"));}
 guard(x.max_tokens===undefined||safeInt(x.max_tokens,262144)&&x.max_tokens>=1);
 guard(x.max_completion_tokens===undefined||safeInt(x.max_completion_tokens,262144)&&x.max_completion_tokens>=1);
 guard(x.max_tokens===undefined||x.max_completion_tokens===undefined||x.max_tokens===x.max_completion_tokens);
 const requested=x.max_completion_tokens??x.max_tokens;
 const num_predict=typeof requested==="number"?Math.min(limits.outputTokens,requested):limits.outputTokens;
 guard(x.temperature===undefined||typeof x.temperature==="number"&&Number.isFinite(x.temperature)&&x.temperature>=0&&x.temperature<=2);
 const messages:Message[]=x.messages.map(raw=>{
  const msg=obj(raw);guard(msg&&["system","developer","user"].includes(String(msg.role))&&Object.keys(msg).every(k=>k==="role"||k==="content"));
  let content:string;
  if(typeof msg.content==="string")content=msg.content;
  else{
   guard(Array.isArray(msg.content)&&msg.content.length>=1&&msg.content.length<=32);
   content=msg.content.map(raw=>{
    const part=obj(raw);guard(part&&part.type==="text"&&typeof part.text==="string"&&Object.keys(part).every(k=>k==="type"||k==="text"));return part.text;
   }).join("");
  }
  guard(content.trim()&&Buffer.byteLength(content)<=MAX_INPUT_BYTES);
  return {role:msg.role==="user"?"user":"system",content};
 });
 guard(messages.some(m=>m.role==="user"));
 const body:LocalBody={model:pin.model,stream:true,think:false,truncate:false,shift:false,messages,options:{num_ctx:limits.contextTokens,num_predict,temperature:typeof x.temperature==="number"?x.temperature:0}};
 guard(Buffer.byteLength(JSON.stringify(body))<=MAX_INPUT_BYTES);
 return body;
}

/** Provider-specific adapters use the same bounded, source-free message
 * lowering, never pass actual provider tool declarations to Ollama. */
function lowerMessages(pin:LocalPinnedProof,limits:LocalLimits,messages:Message[],options:{maxTokens?:unknown;temperature?:unknown;topP?:unknown;topK?:unknown}={}):LocalBody{
 const body=translateOpenCodeLocalChat({model:pin.model,messages,stream:true,...(options.maxTokens!==undefined?{max_tokens:options.maxTokens}:{}),...(options.temperature!==undefined?{temperature:options.temperature}:{})},pin,limits);
 guard(options.topP===undefined||typeof options.topP==="number"&&Number.isFinite(options.topP)&&options.topP>=0&&options.topP<=1);
 guard(options.topK===undefined||safeInt(options.topK,1024)&&options.topK>=1);
 if(typeof options.topP==="number")body.options.top_p=options.topP;
 if(typeof options.topK==="number")body.options.top_k=options.topK;
 return body;
}
function textParts(content:unknown,kind:"input_text"|"text",allowCache=false,stripBilling=false):string{
 if(typeof content==="string"){guard(kind==="text");return content;}
 guard(Array.isArray(content)&&content.length>=1&&content.length<=128);
 return content.map(raw=>{
  const part=obj(raw);guard(part&&part.type===kind&&typeof part.text==="string"&&Object.keys(part).every(k=>k==="type"||k==="text"||allowCache&&k==="cache_control"));
  return stripBilling&&part.text.startsWith("x-anthropic-billing-header:")?"":part.text;
 }).filter(Boolean).join(kind==="input_text"?"":"\n");
}
export function translateCodexLocalChat(raw:unknown,pin:LocalPinnedProof,limits:LocalLimits=defaults):LocalBody{
 const v=obj(raw);guard(v&&v.model===pin.model&&v.stream===true&&v.store===false&&Array.isArray(v.input)&&v.input.length>=1&&v.input.length<=128);
 guard(Object.keys(v).every(k=>["client_metadata","include","input","model","parallel_tool_calls","prompt_cache_key","reasoning","store","stream","text","tool_choice","tools","max_output_tokens"].includes(k)));
 // Codex may advertise built-ins in both forms. Discard only declarations;
 // no invocation/result/assistant/tool message is ever admitted.
 guard(v.tools===undefined||Array.isArray(v.tools));
 guard(v.tool_choice===undefined||v.tool_choice==="auto"||v.tool_choice==="none");
 guard(v.parallel_tool_calls===undefined||typeof v.parallel_tool_calls==="boolean");
 const messages:Message[]=[];
 for(const candidate of v.input){
  const item=obj(candidate);guard(item);
  if(item.type==="additional_tools"){
   guard(item.role==="developer"&&Array.isArray(item.tools)&&Object.keys(item).every(k=>["type","role","id","tools"].includes(k)));continue;
  }
  guard(item.type==="message"&&["developer","system","user"].includes(String(item.role))&&Object.keys(item).every(k=>["type","id","role","content"].includes(k)));
  messages.push({role:item.role==="user"?"user":"system",content:textParts(item.content,"input_text")});
 }
 // Native default reasoning metadata is not an applied local effort. Explicit
 // effort selection is rejected separately by the Host relay options.
 return lowerMessages(pin,limits,messages,{maxTokens:v.max_output_tokens});
}
export function translateClaudeLocalChat(raw:unknown,pin:LocalPinnedProof,limits:LocalLimits=defaults):LocalBody{
 const v=obj(raw);guard(v&&v.model===pin.model&&v.stream===true&&Array.isArray(v.messages)&&v.messages.length>=1&&v.messages.length<=128);
 guard(v.tools===undefined||Array.isArray(v.tools)&&v.tools.length===0);
 guard(v.tool_choice===undefined);
 guard(Object.keys(v).every(k=>["context_management","max_tokens","messages","metadata","model","output_config","stream","system","thinking","tools","temperature"].includes(k)));
 const messages:Message[]=[];
 if(v.system!==undefined){const content=textParts(v.system,"text",true,true);if(content.trim())messages.push({role:"system",content});}
 for(const raw of v.messages){
  const msg=obj(raw);guard(msg&&msg.role==="user"&&Object.keys(msg).every(k=>k==="role"||k==="content"));
  messages.push({role:"user",content:textParts(msg.content,"text",true)});
 }
 return lowerMessages(pin,limits,messages,{maxTokens:v.max_tokens,temperature:v.temperature});
}
function geminiTextParts(value:unknown):string{
 guard(Array.isArray(value)&&value.length>=1&&value.length<=128);
 return value.map(raw=>{const part=obj(raw);guard(part&&typeof part.text==="string"&&Object.keys(part).every(k=>k==="text"));return part.text;}).join("");
}
export function translateGeminiLocalChat(raw:unknown,pin:LocalPinnedProof,limits:LocalLimits=defaults):LocalBody{
 const v=obj(raw);guard(v&&Array.isArray(v.contents)&&v.contents.length>=1&&v.contents.length<=128);
 // Exact model is validated by the authenticated sentinel path, not body data.
 guard(v.model===undefined||v.model===pin.model);
 guard(Object.keys(v).every(k=>["contents","systemInstruction","generationConfig","tools","toolConfig","safetySettings","model"].includes(k)));
 guard(v.tools===undefined||Array.isArray(v.tools)&&v.tools.every(raw=>{const t=obj(raw);return t&&Object.keys(t).every(k=>k==="functionDeclarations")&&Array.isArray(t.functionDeclarations)&&t.functionDeclarations.length===0;}));
 if(v.toolConfig!==undefined){const t=obj(v.toolConfig),f=obj(t?.functionCallingConfig);guard(t&&f&&Object.keys(t).every(k=>k==="functionCallingConfig")&&Object.keys(f).every(k=>k==="mode")&&["NONE","AUTO"].includes(String(f.mode)));}
 guard(v.safetySettings===undefined||Array.isArray(v.safetySettings)&&v.safetySettings.length===0);
 const cfg=v.generationConfig===undefined?{}:obj(v.generationConfig);
 guard(cfg&&Object.keys(cfg).every(k=>["maxOutputTokens","temperature","candidateCount","thinkingConfig","topP","topK"].includes(k))&&(cfg.candidateCount===undefined||cfg.candidateCount===1));
 const messages:Message[]=[];
 if(v.systemInstruction!==undefined){const i=obj(v.systemInstruction);guard(i&&Object.keys(i).every(k=>k==="role"||k==="parts")&&(i.role===undefined||i.role==="system"||i.role==="user"));messages.push({role:"system",content:geminiTextParts(i.parts)});}
 for(const raw of v.contents){const msg=obj(raw);guard(msg&&msg.role==="user"&&Object.keys(msg).every(k=>k==="role"||k==="parts"));messages.push({role:"user",content:geminiTextParts(msg.parts)});}
 return lowerMessages(pin,limits,messages,{maxTokens:cfg.maxOutputTokens,temperature:cfg.temperature,topP:cfg.topP,topK:cfg.topK});
}
export type LocalNativeProtocol="opencode"|"codex"|"claude-code"|"gemini-cli";
export type LocalExecutionProtocol=LocalNativeProtocol|"os-agent";
const adapters={opencode:"opencode-ollama-chat-relay-v1",codex:"codex-ollama-responses-relay-v1","claude-code":"claude-ollama-messages-relay-v1","gemini-cli":"gemini-ollama-content-relay-v1","os-agent":"osagent-ollama-chat-direct-v1"} as const satisfies Record<LocalExecutionProtocol,string>;
const translate={opencode:translateOpenCodeLocalChat,codex:translateCodexLocalChat,"claude-code":translateClaudeLocalChat,"gemini-cli":translateGeminiLocalChat,"os-agent":translateOpenCodeLocalChat};
type Finish={reason:"stop"|"length";timing:Timing};
function createWire(protocol:LocalExecutionProtocol,model:string,emit:(data:string)=>void){
 const id="resp_"+randomUUID(),itemId="msg_"+randomUUID(),created=Math.floor(Date.now()/1000);
 let text="",started=false;
 const data=(value:unknown)=>emit("data: "+JSON.stringify(value)+"\n\n");
 const event=(type:string,fields:Obj)=>emit("event: "+type+"\ndata: "+JSON.stringify({type,...fields})+"\n\n");
 const chat=(delta:Obj,finish:string|null,usage?:Obj)=>data({id:"chatcmpl-"+id,object:"chat.completion.chunk",created,model,choices:usage?[]:[{index:0,delta,finish_reason:finish}],...(usage?{usage}:{})});
 const item=(status:string)=>({id:itemId,type:"message",role:"assistant",status,content:[{type:"output_text",text,annotations:[]}]});
 const resp=(status:string,output:Obj[],usage?:Obj)=>({id,object:"response",created_at:created,model,status,output,...(usage?{usage}:{})});
 function start(){
  if(started)return;started=true;
  if(protocol==="opencode")chat({role:"assistant"},null);
  if(protocol==="codex"){
   event("response.created",{response:resp("in_progress",[])});
   event("response.output_item.added",{output_index:0,item:{...item("in_progress"),content:[]}});
   event("response.content_part.added",{item_id:itemId,output_index:0,content_index:0,part:{type:"output_text",text:"",annotations:[]}});
  }
  if(protocol==="claude-code"){
   event("message_start",{message:{id:itemId,type:"message",role:"assistant",model,content:[],stop_reason:null,stop_sequence:null,usage:{}}});
   event("content_block_start",{index:0,content_block:{type:"text",text:""}});
  }
 }
 return {
  delta(value:string){start();if(!value)return;
   if(protocol==="os-agent")emit(value);
   if(protocol==="opencode")chat({content:value},null);
   if(protocol==="codex"){text+=value;event("response.output_text.delta",{item_id:itemId,output_index:0,content_index:0,delta:value});}
   if(protocol==="claude-code")event("content_block_delta",{index:0,delta:{type:"text_delta",text:value}});
   if(protocol==="gemini-cli")data({modelVersion:model,candidates:[{index:0,content:{role:"model",parts:[{text:value}]}}]});
  },
  finish({reason,timing}:Finish){start();
   const input=timing.inputTokens,output=timing.outputTokens,total=input+output;
   if(protocol==="opencode"){chat({},reason);chat({},null,{prompt_tokens:input,completion_tokens:output,total_tokens:total});emit("data: [DONE]\n\n");}
   if(protocol==="codex"){
    event("response.output_text.done",{item_id:itemId,output_index:0,content_index:0,text});
    event("response.content_part.done",{item_id:itemId,output_index:0,content_index:0,part:{type:"output_text",text,annotations:[]}});
    const status=reason==="stop"?"completed":"incomplete";
    event("response.output_item.done",{output_index:0,item:item(status)});
    event(reason==="stop"?"response.completed":"response.incomplete",{response:{...resp(status,[item(status)],{input_tokens:input,output_tokens:output,total_tokens:total}),...(reason==="length"?{incomplete_details:{reason:"max_output_tokens"}}:{})}});
   }
   if(protocol==="claude-code"){
    event("content_block_stop",{index:0});
    event("message_delta",{delta:{stop_reason:reason==="stop"?"end_turn":"max_tokens",stop_sequence:null},usage:{input_tokens:input,output_tokens:output}});
    event("message_stop",{});
   }
   if(protocol==="gemini-cli")data({modelVersion:model,candidates:[{index:0,finishReason:reason==="stop"?"STOP":"MAX_TOKENS"}],usageMetadata:{promptTokenCount:input,candidatesTokenCount:output,totalTokenCount:total}});
  }
 };
}


/** Catalog is metadata-only from the primary service; remote aliases/stubs
 * are never offered. This is NOT an execution-location proof. The separately
 * cloud-disabled daemon must verify its own pinned name/digest before use. */
export async function listInstalledLocalOllamaModels(signal?:AbortSignal):Promise<Array<{model:string;digest:string}>>{
 const combined=AbortSignal.any([signal??new AbortController().signal,AbortSignal.timeout(2500)]);
 const response=await directLocalFetch(LOCAL_OLLAMA_ORIGIN)(LOCAL_OLLAMA_ORIGIN+"/api/tags",{method:"GET",redirect:"error",signal:combined});
 guard(response.ok&&response.body,"local_relay_unverified_model",403);
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 try{while(true){combined.throwIfAborted();const next=await reader.read();if(next.done)break;size+=next.value.byteLength;guard(size<=1_000_000,"local_relay_unverified_model",403);chunks.push(next.value);}}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 let parsed:Obj|undefined;try{parsed=obj(JSON.parse(Buffer.concat(chunks).toString("utf8")));}catch{parsed=undefined;}
 guard(parsed&&Array.isArray(parsed.models)&&parsed.models.length<=2000,"local_relay_unverified_model",403);
 const models=new Map<string,string>();
 for(const raw of parsed.models){
  const m=obj(raw),name=m?.name,hash=typeof m?.digest==="string"?m.digest.replace(/^sha256:/,""):undefined;
  if(!m||!exactModel(name)||!digest(hash)||(m.model!==undefined&&m.model!==name)||m.remote_host!==undefined||m.remote_model!==undefined||typeof m.size!=="number"||!Number.isFinite(m.size)||m.size<1048576)continue;
  const old=models.get(name);guard(!old||old===hash,"local_relay_unverified_model",403);models.set(name,hash);
 }
 return [...models].map(([model,digest])=>({model,digest})).sort((a,b)=>a.model.localeCompare(b.model));
}

type Timing={inputTokens:number;outputTokens:number;loadMs?:number;prefillMs?:number;decodeMs?:number};
export type LocalRelayReceipt={adapter:typeof adapters[LocalExecutionProtocol];providerModelVerified:true;model:string;digest:string;fingerprint:string;appliedOutputTokens:number;finishReason:"stop"|"length";timing:Timing};
/** One dispatch per object. A terminal OpenAI-compatible SSE finish frame is
 * emitted only after full Ollama EOF and post-call identity proof. */
export type LocalRelayOptions={limits?:LocalLimits;requestedEffort?:string;fixture?:{fetchImpl:typeof fetch;inspectDaemonCloudDisabled:(origin:string,signal?:AbortSignal)=>Promise<OllamaDaemonCloudCheckResult>}};
export function createOpenCodeLocalRelay(pin:LocalPinnedProof,options:LocalRelayOptions={}){return createNativeLocalRelay("opencode",pin,options);}
export function createNativeLocalRelay(protocol:LocalExecutionProtocol,pin:LocalPinnedProof,options:LocalRelayOptions={}){
 const pinned=Object.freeze({...pin}),limits=Object.freeze({...options.limits??defaults});
 guard(supportedOrigin(pinned.origin)&&Object.hasOwn(adapters,protocol),"local_relay_unverified_model",403);
 guard(options.requestedEffort===undefined||options.requestedEffort==="none");
 const fetchFn=options.fixture?.fetchImpl??directLocalFetch(pinned.origin);
 const verify:LocalOllamaVerifier=createLocalOllamaVerifier({fetchImpl:fetchFn,inspectDaemonCloudDisabled:options.fixture?.inspectDaemonCloudDisabled??inspectActualDaemon});
 let used=false;
 async function checkProof(signal:AbortSignal,after:boolean){
  signal.throwIfAborted();
  let proof=await verify({origin:pinned.origin,model:pinned.model,signal});
  signal.throwIfAborted();
  const isTimeout=(reason:string)=>reason==="ollama_listener_inspection_timeout"||reason==="ollama_verification_timeout";
  if(!proof.verifiedLocal&&isTimeout(proof.reason)){
   // The first timed-out read produced no identity proof. Re-run a fresh,
   // complete read-only verification once, never re-run /api/chat. Explicit
   // mismatches or security rejection remain final. The run deadline and
   // cancellation still apply to both attempts.
   proof=await verify({origin:pinned.origin,model:pinned.model,signal});
   signal.throwIfAborted();
  }
  if(!proof.verifiedLocal){
   const reason=proof.reason;
   const code:Code=isTimeout(reason)?"local_relay_proof_timeout"
    :reason==="ollama_cloud_not_disabled"?"local_relay_proof_cloud_not_disabled"
    :["ollama_listener_not_found","ollama_listener_not_ollama_binary","ollama_listener_inspection_failed"].includes(reason)?"local_relay_proof_listener_unverified"
    :["ollama_remote_proxied_model","ollama_cloud_tagged_model","ollama_modelfile_cloud_reference"].includes(reason)?"local_relay_proof_remote_model"
    :"local_relay_proof_metadata_unverified";
   throw new CareerTaskError(code,403);
  }
  guard(proof.cloudDisabledSource,after?"local_relay_binding_changed":"local_relay_unverified_model",403);
  guard(proof.model===pinned.model,"local_relay_binding_changed_model",403);
  guard(proof.digest===pinned.digest,"local_relay_binding_changed_digest",403);
  guard(proof.fingerprint===pinned.fingerprint,"local_relay_binding_changed_fingerprint",403);
 }
 return {dispatch:async(raw:unknown,signal:AbortSignal,emit:(data:string)=>void,onVerifiedText?:(delta:string)=>void):Promise<LocalRelayReceipt>=>{
  guard(!used,"local_relay_reused",409);used=true;
  const body=translate[protocol](raw,pinned,limits);
  const combined=AbortSignal.any([signal,AbortSignal.timeout(limits.maxActiveMs)]);
  const wire=createWire(protocol,pinned.model,emit);
  try{
   await checkProof(combined,false);
   const response=await fetchFn(pinned.origin+"/api/chat",{method:"POST",redirect:"error",signal:combined,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   if(!response.ok){await response.body?.cancel().catch(()=>{});throw new CareerTaskError("local_relay_transport_failed",502);}
   if(!response.headers.get("content-type")?.toLowerCase().includes("ndjson")){await response.body?.cancel().catch(()=>{});throw new CareerTaskError("local_relay_invalid_stream",502);}
   let bytes=0,terminal:{reason:"stop"|"length";timing:Timing}|undefined;
   await readTaskStream(response,combined,"ndjson",value=>{
    const frame=obj(value),msg=obj(frame?.message);
    guard(!terminal&&frame&&frame.model===pinned.model&&typeof frame.done==="boolean"&&frame.error==null&&msg&&msg.role==="assistant"&&typeof msg.content==="string","local_relay_invalid_stream",502);
    guard(Object.keys(frame).every(k=>["model","created_at","done","done_reason","message","error","total_duration","load_duration","prompt_eval_count","prompt_eval_duration","eval_count","eval_duration","prompt_eval_cached_count"].includes(k)),"local_relay_invalid_stream",502);
    guard(Object.keys(msg).every(k=>["role","content","thinking","tool_calls"].includes(k))&&(msg.thinking===undefined||msg.thinking==="")&&(msg.tool_calls===undefined||Array.isArray(msg.tool_calls)&&msg.tool_calls.length===0),"local_relay_invalid_stream",502);
    bytes+=Buffer.byteLength(msg.content);guard(bytes<=MAX_OUTPUT_BYTES,"local_relay_output_limit",413);
    if(frame.done){
     guard(frame.done_reason==="stop"||frame.done_reason==="length","local_relay_invalid_stream",502);
     guard(safeInt(frame.prompt_eval_count,limits.contextTokens)&&safeInt(frame.eval_count,body.options.num_predict)&&frame.prompt_eval_count+frame.eval_count<=limits.contextTokens,"local_relay_invalid_stream",502);
     const timing:Timing={inputTokens:frame.prompt_eval_count,outputTokens:frame.eval_count};
     for(const [from,to] of [["load_duration","loadMs"],["prompt_eval_duration","prefillMs"],["eval_duration","decodeMs"]] as const){
      if(frame[from]!==undefined){const ns=frame[from];guard(typeof ns==="number"&&Number.isFinite(ns)&&ns>=0&&ns<=600_000_000_000,"local_relay_invalid_stream",502);timing[to]=Math.round(ns/1e6);}
     }
     terminal={reason:frame.done_reason,timing};
    }
    wire.delta(msg.content);
    // Only independently checked assistant content, never translated
    // provider frames, tool arguments or the daemon's identity proof.
    if(msg.content&&!frame.done)onVerifiedText?.(msg.content);
   });
   guard(terminal&&bytes>0,"local_relay_invalid_stream",502);
   await checkProof(combined,true);
   const finish=terminal as {reason:"stop"|"length";timing:Timing};
   wire.finish(finish);
   return {adapter:adapters[protocol],providerModelVerified:true,model:pinned.model,digest:pinned.digest,fingerprint:pinned.fingerprint,appliedOutputTokens:body.options.num_predict,finishReason:finish.reason,timing:finish.timing};
  }catch(error){
   if(combined.aborted)throw new CareerTaskError("local_relay_cancelled",409);
   if(error instanceof CareerTaskError)throw error;
   throw new CareerTaskError("local_relay_transport_failed",502);
  }
 }};
}

/** Explicit sentinel plan for the existing private per-process proxy. Only
 * nonce + model reach CLI args/env; pin stays in Host. No external destination. */
const SENTINEL="http://betterme.invalid";
export type NativeLocalRelayPlan=Readonly<{protocol:LocalNativeProtocol;model:string;nonce:string;pin:LocalPinnedProof;limits?:LocalLimits}>&{receipt?:LocalRelayReceipt;failure?:LocalRelayFailure};
export function createNativeLocalRelayPlan(protocol:LocalNativeProtocol,pin:LocalPinnedProof,limits?:LocalLimits):NativeLocalRelayPlan{
 guard(["opencode","codex","claude-code","gemini-cli"].includes(protocol)&&supportedOrigin(pin.origin)&&exactModel(pin.model)&&digest(pin.digest)&&digest(pin.fingerprint));
 return {protocol,model:pin.model,nonce:randomBytes(32).toString("hex"),pin:Object.freeze({...pin}),...(limits?{limits:Object.freeze({...limits})}:{})};
}
export function nativeLocalRelayEndpoint(protocol:LocalNativeProtocol){return protocol==="codex"||protocol==="opencode"?SENTINEL+"/v1":SENTINEL;}

/** Some Gemini CLI / Node combinations use an authenticated CONNECT even
 * for plain HTTP. Terminate that request in this process. The private
 * parser never listens or opens a socket, and can serve just one POST
 * through the same nonce, model, path and one-shot relay checks. */
export function createGeminiLocalConnect(
 protocol:LocalNativeProtocol,proxyAuthorization:string,
 handle:(req:IncomingMessage,res:ServerResponse)=>void,signal?:AbortSignal,
){
 let admitted=false;
 return (req:IncomingMessage,client:Duplex,head:Buffer):boolean=>{
  if(admitted||signal?.aborted||protocol!=="gemini-cli"||req.method!=="CONNECT"||
    req.url!=="betterme.invalid:80"||req.headers.host!=="betterme.invalid"||
    !proxyAuthorization||req.headers["proxy-authorization"]!==proxyAuthorization||
    req.headersDistinct.host?.length!==1||req.headersDistinct["proxy-authorization"]?.length!==1||
    head.length||req.headers["transfer-encoding"]!==undefined||req.headers["content-length"]!==undefined)return false;
  admitted=true;
  const destroy=()=>{client.destroy();};
  const parser=http.createServer({joinDuplicateHeaders:true},(inner,res)=>{
   if(signal?.aborted||inner.headers["proxy-authorization"]!==undefined||
     inner.headers.host!=="betterme.invalid"||inner.method!=="POST"||!inner.url?.startsWith("/")){
    inner.resume();res.writeHead(403,{Connection:"close"});res.end();return;
   }
   // Only the CONNECT carries proxy credentials. The origin request still
   // has to prove knowledge of the separate one-run Gemini API nonce.
   inner.headers["proxy-authorization"]=proxyAuthorization;
   handle(inner,res);
  });
  parser.maxRequestsPerSocket=1;
  parser.on("clientError",destroy).on("connect",destroy).on("upgrade",destroy).on("checkContinue",destroy);
  signal?.addEventListener("abort",destroy,{once:true});
  client.once("close",()=>signal?.removeEventListener("abort",destroy));
  client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  parser.emit("connection",client);
  return true;
 };
}

function localRelayTarget(plan:NativeLocalRelayPlan,raw:string){
 const paths=plan.protocol==="codex"?["/v1/responses"]:plan.protocol==="opencode"?["/v1/chat/completions"]:plan.protocol==="claude-code"?["/v1/messages","/v1/messages?beta=true"]:[
  "/v1beta/models/"+plan.model+":streamGenerateContent?alt=sse",
  "/v1beta/models/"+encodeURIComponent(plan.model)+":streamGenerateContent?alt=sse"];
 return paths.some(p=>raw===SENTINEL+p||raw===SENTINEL+":80"+p||raw===p);
}
export function nativeLocalRelayHandler(plan:NativeLocalRelayPlan,proxyAuthorization:string,signal?:AbortSignal,fixture?:LocalRelayOptions["fixture"]){
 let used=false;const relay=createNativeLocalRelay(plan.protocol,plan.pin,{fixture,limits:plan.limits});
 const fail=(res:ServerResponse,status:number)=>{if(res.headersSent){res.destroy();return;}res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store",Connection:"close"});res.end(JSON.stringify({error:{type:"invalid_request_error",message:"Controlled local relay rejected or failed."}}));};
 return async(req:IncomingMessage,res:ServerResponse)=>{
  const clientAuth=plan.protocol==="claude-code"?req.headers["x-api-key"]===plan.nonce:plan.protocol==="gemini-cli"?req.headers["x-goog-api-key"]===plan.nonce:req.headers.authorization===`Bearer ${plan.nonce}`;
  if(used||signal?.aborted||req.method!=="POST"||req.headers.host!=="betterme.invalid"||req.headers["proxy-authorization"]!==proxyAuthorization||!clientAuth||!localRelayTarget(plan,req.url??"")){req.resume();fail(res,403);return;}
  used=true;
  const abort=new AbortController(),cancel=()=>abort.abort();
  signal?.addEventListener("abort",cancel,{once:true});res.once("close",cancel);
  try{
   guard((req.headers["content-type"]??"").startsWith("application/json")&&(req.headers["content-encoding"]===undefined||req.headers["content-encoding"]==="identity"));
   const chunks:Buffer[]=[];let size=0;
   for await(const chunk of req){abort.signal.throwIfAborted();size+=chunk.length;guard(size<=512*1024);chunks.push(Buffer.from(chunk));}
   abort.signal.throwIfAborted();
   const raw=JSON.parse(Buffer.concat(chunks).toString("utf8"));let wire=0;
   const receipt=await relay.dispatch(raw,abort.signal,fragment=>{
    abort.signal.throwIfAborted();wire+=Buffer.byteLength(fragment);guard(wire<=4*1024*1024&&res.writableLength<=256*1024,"local_relay_output_limit",413);
    if(!res.headersSent)res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-store"});
    res.write(fragment);
   },delta=>observeRelayText(plan,delta));
   abort.signal.throwIfAborted();plan.receipt=receipt;res.end();
  }catch(error){
   // Internal, finite classification only for the already authenticated one-shot
   // request. Never retain malformed request bodies, provider text or nonce.
   const known=error instanceof CareerTaskError&&isLocalRelayFailureCode(error.code);
   const failure:LocalRelayFailure=known?{code:error.code as Code,status:error.status}:abort.signal.aborted?{code:"local_relay_cancelled",status:409}:{code:"local_relay_invalid_request",status:422};
   plan.failure=Object.freeze(failure);fail(res,failure.status);
  }
  finally{signal?.removeEventListener("abort",cancel);}
 };
}
