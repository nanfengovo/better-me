import {providerTokenUsage,type ProviderTokenUsage} from "../tasks/usage-meter.js";
import type {IncomingMessage,ServerResponse} from "node:http";
import https from "node:https";
import tls from "node:tls";
import type net from "node:net";
import {randomBytes} from "node:crypto";
import {inspectCodexFrame} from "./codex-public-relay.js";
import {observeRelayText,ResponsesTextPreview} from "./relay-preview.js";

type Obj=Record<string,unknown>;
const object=(x:unknown):Obj|undefined=>x&&typeof x==="object"&&!Array.isArray(x)?x as Obj:undefined;
const MAX_REQUEST=512*1024,MAX_STREAM=16*1024*1024,MAX_FRAME=1024*1024,MAX_OUTPUT=8192;
const wire="http://betterme.invalid";
export const CLAUDE_RELAY_ENDPOINT=wire;
export type ClaudeRelayProvider="openai-responses"|"google-native";
export const claudeRelayTarget=(provider:ClaudeRelayProvider,model:string)=>provider==="openai-responses"
  ? {host:"api.openai.com",path:"/v1/responses"} : {host:"generativelanguage.googleapis.com",path:"/v1beta/models/"+encodeURIComponent(model)+":streamGenerateContent?alt=sse"};
export type ClaudeRelayPlan={provider:ClaudeRelayProvider;model:string;nonce:string;effort?:string;reportedModel?:string;usage?:ProviderTokenUsage;upstreamStatus?:number;failureCode?:ClaudeRelayFailure};
const keys=new WeakMap<ClaudeRelayPlan,string>();
export function createClaudeRelayPlan(provider:ClaudeRelayProvider,model:string,key:string,effort?:string):ClaudeRelayPlan{
 if(provider==="google-native"&&(!/^gemini-[A-Za-z0-9_.-]{1,110}$/.test(model)||effort!==undefined))throw new RelayError(422);
 const plan={provider,model,nonce:randomBytes(32).toString("hex"),effort};keys.set(plan,key);return plan;
}
type ClaudeRelayFailure="invalid_request"|"upstream_network"|"upstream_sse"|"upstream_model"|"upstream_openai_frame"|"google_envelope"|"google_choice"|"google_delta"|"google_delta_role"|"google_delta_fields"|"google_delta_tool"|"google_delta_optional"|"google_finish"|"google_terminal"|"google_native_envelope"|"google_native_candidate"|"google_native_part"|"google_native_tool"|"google_native_finish"|"google_native_identity"|"google_native_usage"|"google_native_feedback"|"missing_terminal"|"output_mismatch";
class RelayError extends Error{constructor(readonly status=400,readonly code:ClaudeRelayFailure="invalid_request"){super(code);}}
function check(condition:unknown,status=400,code?:ClaudeRelayFailure):asserts condition{if(!condition)throw new RelayError(status,code??(status===400?"invalid_request":"upstream_sse"));}
/** Native GenerateContent SSE shapes from installed @google/genai declarations.
 * Only public text parts become reply. Thought/signature and passive safety or
 * citation metadata are discarded; tools, media and unknown shapes fail closed. */
const nativeEnvelopeFields=new Set(["candidates","createTime","modelVersion","promptFeedback","responseId","usageMetadata"]);
const nativeCandidateFields=new Set(["content","citationMetadata","finishMessage","tokenCount","finishReason","avgLogprobs","index","logprobsResult","safetyRatings","groundingMetadata","urlContextMetadata"]);
export function publicGoogleNativeFrame(raw:unknown,model:string):{reportedModel:boolean;responseId?:string;text:string;terminal:boolean;usage?:ProviderTokenUsage;usageObserved:boolean;hasCandidate:boolean}{
 const frame=object(raw);check(frame&&Object.keys(frame).every(k=>nativeEnvelopeFields.has(k)),502,"google_native_envelope");
 const version=frame.modelVersion;check(version===undefined||version===model,502,"google_native_identity");
 const responseId=frame.responseId;check(responseId===undefined||typeof responseId==="string"&&responseId.length>0&&responseId.length<=256,502,"google_native_identity");
 if(frame.promptFeedback!==undefined){const feedback=object(frame.promptFeedback);check(feedback&&Object.keys(feedback).every(k=>["blockReason","blockReasonMessage","safetyRatings"].includes(k))&&!feedback.blockReason,502,"google_native_feedback");}
 const candidates=frame.candidates;check(candidates===undefined||Array.isArray(candidates)&&candidates.length<=1,502,"google_native_candidate");
 const candidate=Array.isArray(candidates)&&candidates.length?object(candidates[0]):undefined;
 if(Array.isArray(candidates)&&candidates.length)check(candidate,502,"google_native_candidate");
 let text="",terminal=false;
 if(candidate){
  check(Object.keys(candidate).every(k=>nativeCandidateFields.has(k))&&(candidate.index===undefined||candidate.index===0),502,"google_native_candidate");
  check(candidate.groundingMetadata==null&&candidate.urlContextMetadata==null,502,"google_native_tool");
  if(candidate.content!==undefined){
   const content=object(candidate.content);check(content&&Object.keys(content).every(k=>k==="role"||k==="parts")&&(content.role===undefined||content.role==="model")&&(content.parts===undefined||Array.isArray(content.parts)&&content.parts.length<=128),502,"google_native_candidate");
   for(const rawPart of content.parts??[]){
    const part=object(rawPart);check(part,502,"google_native_part");
    if(["functionCall","functionResponse","executableCode","codeExecutionResult","fileData","inlineData","videoMetadata","mediaResolution"].some(k=>part[k]!==undefined&&part[k]!==null))throw new RelayError(502,"google_native_tool");
    check(Object.keys(part).every(k=>["text","thought","thoughtSignature"].includes(k)),502,"google_native_part");
    check((part.thought===undefined||typeof part.thought==="boolean")&&(part.text===undefined||typeof part.text==="string")&&(part.thoughtSignature===undefined||typeof part.thoughtSignature==="string"),502,"google_native_part");
    check(part.text!==undefined||part.thoughtSignature!==undefined,502,"google_native_part");
    if(part.thought!==true&&typeof part.text==="string")text+=part.text;
   }
  }
  const finish=candidate.finishReason;
  if(finish!==undefined&&finish!==null&&finish!=="FINISH_REASON_UNSPECIFIED"){check(finish==="STOP",502,"google_native_finish");terminal=true;}
 }
 let usage:ProviderTokenUsage|undefined;
 // Usage metadata is telemetry, not authority over the reply or execution.
 // Project known coherent numbers only; future fields and malformed values
 // never reject valid model/content/terminal frames or enter the receipt.
 const usageObserved=Object.hasOwn(frame,"usageMetadata");
 const u=object(frame.usageMetadata);
 if(u){
  const count=(x:unknown)=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0?x:undefined;
  const prompt=count(u.promptTokenCount),output=count(u.candidatesTokenCount),thought=count(u.thoughtsTokenCount),total=count(u.totalTokenCount),tool=count(u.toolUsePromptTokenCount),cache=count(u.cachedContentTokenCount);
  const optionalValid=(key:string,x:number|undefined)=>u[key]===undefined||x!==undefined;
  const generated=output===undefined?undefined:output+(thought??0);
  // A nonzero tool telemetry count or inconsistent/malformed number cannot be
  // attributed to this zero-tool request; measure nothing. Actual tool parts
  // still fail closed in the strict candidate decoder above.
  if(prompt!==undefined&&generated!==undefined&&Number.isSafeInteger(generated)&&
     optionalValid("thoughtsTokenCount",thought)&&optionalValid("totalTokenCount",total)&&
     optionalValid("toolUsePromptTokenCount",tool)&&optionalValid("cachedContentTokenCount",cache)&&
     (tool===undefined||tool===0)&&(cache===undefined||cache<=prompt)&&
     (total===undefined||Number.isSafeInteger(prompt+generated)&&prompt+generated===total))
   usage=providerTokenUsage({input_tokens:prompt,output_tokens:generated,cached_input_tokens:cache});
 }
 return {reportedModel:version===model,...(typeof responseId==="string"?{responseId}:{}),text,terminal,usage,usageObserved,hasCandidate:!!candidate};
}
const allowedEfforts=new Set(["minimal","low","medium","high","xhigh","max","persistent"]);
function textParts(value:unknown):string{
 if(typeof value==="string"){check(value.length<=MAX_REQUEST);return value;}
 check(Array.isArray(value)&&value.length<=128&&value.length>0);
 return value.map(raw=>{
  const p=object(raw);check(p&&p.type==="text"&&typeof p.text==="string"&&p.text.length<=MAX_REQUEST);
  check(Object.keys(p).every(k=>["type","text","cache_control"].includes(k)));
  // Per-client billing metadata is not a system instruction for the upstream provider.
  return p.text.startsWith("x-anthropic-billing-header:")?"":p.text;
 }).filter(Boolean).join("\n");
}
export function publicClaudeRequest(raw:unknown,plan:ClaudeRelayPlan):Obj{
 const v=object(raw);check(v&&v.model===plan.model&&v.stream===true&&Array.isArray(v.tools)&&v.tools.length===0);
 check(Object.keys(v).every(k=>["context_management","max_tokens","messages","metadata","model","output_config","stream","system","thinking","tools"].includes(k)));
 check(Array.isArray(v.messages)&&v.messages.length>0&&v.messages.length<=128);
 const messages:{role:string;content:string}[]=[];
 if(v.system!==undefined){const system=textParts(v.system);if(system)messages.push({role:"system",content:system});}
 for(const raw of v.messages){
  const m=object(raw);check(m&&m.role==="user"&&Object.keys(m).every(k=>["role","content"].includes(k)));
  const content=textParts(m.content);check(content.length>0);messages.push({role:"user",content});
 }
 check(messages.some(m=>m.role==="user"));
 const output=object(v.output_config);
 if(plan.effort)check(allowedEfforts.has(plan.effort)&&output?.effort===plan.effort);
 const mapped=plan.provider==="openai-responses"
  ?{model:plan.model,input:messages.map(m=>({role:m.role,content:[{type:"input_text",text:m.content}]})),store:false,stream:true,max_output_tokens:MAX_OUTPUT,...(plan.effort?{reasoning:{effort:plan.effort}}:{})}
  :{contents:messages.filter(m=>m.role==="user").map(m=>({role:"user",parts:[{text:m.content}]})),...(messages.some(m=>m.role==="system")?{systemInstruction:{parts:messages.filter(m=>m.role==="system").map(m=>({text:m.content}))}}:{}),generationConfig:{maxOutputTokens:MAX_OUTPUT,candidateCount:1}};
 check(Buffer.byteLength(JSON.stringify(mapped))<=MAX_REQUEST);
 return mapped;
}
function fail(res:ServerResponse,status:number,code?:string){
 if(res.headersSent){res.destroy();return;}
 res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","Connection":"close"});
 res.end(JSON.stringify({type:"error",error:{type:status===429?"rate_limit_error":status===401?"authentication_error":status>=500?"api_error":"invalid_request_error",message:code??"Controlled relay rejected or failed."}}));
}
function event(name:string,data:unknown){return "event: "+name+"\ndata: "+JSON.stringify(data)+"\n\n";}
type Connector=(signal:AbortSignal)=>Promise<net.Socket>;
export function claudeRelayHandler(plan:ClaudeRelayPlan,proxyAuthorization:string,connect:Connector,signal?:AbortSignal,ca?:string){
 const key=keys.get(plan);check(key);
 const target=claudeRelayTarget(plan.provider,plan.model);
 let dispatched=false;
 return async(req:IncomingMessage,res:ServerResponse)=>{
  if((req.url!==wire+"/v1/messages"&&req.url!==wire+"/v1/messages?beta=true")||req.method!=="POST"||req.headers.host!=="betterme.invalid"||req.headers["proxy-authorization"]!==proxyAuthorization||req.headers["x-api-key"]!==plan.nonce||dispatched||signal?.aborted){req.resume();fail(res,403);return;}
  dispatched=true;
  const abort=new AbortController(),cancel=()=>abort.abort();signal?.addEventListener("abort",cancel,{once:true});res.once("close",cancel);
  const deadline=setTimeout(cancel,120_000);
  let raw:net.Socket|undefined,agent:https.Agent|undefined;
  try{
   check((req.headers["content-type"]??"").startsWith("application/json"));
   let size=0;const chunks:Buffer[]=[];
   for await(const chunk of req){size+=chunk.length;check(size<=MAX_REQUEST);chunks.push(Buffer.from(chunk));}
   let parsed:unknown;try{parsed=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw new RelayError();}
   const body=JSON.stringify(publicClaudeRequest(parsed,plan));abort.signal.throwIfAborted();
   raw=await connect(abort.signal);abort.signal.throwIfAborted();
   const socket=raw;agent=new https.Agent({keepAlive:false});agent.createConnection=()=>tls.connect({socket,servername:target.host,rejectUnauthorized:true,...(ca?{ca}:{})});
   const upstream=await new Promise<IncomingMessage>((resolve,reject)=>{
    const out=https.request({host:target.host,port:443,path:target.path,method:"POST",agent,signal:abort.signal,headers:{...(plan.provider==="google-native"?{"x-goog-api-key":key}:{Authorization:"Bearer "+key}),"Content-Type":"application/json",Accept:"text/event-stream","Content-Length":Buffer.byteLength(body),"Accept-Encoding":"identity"}},resolve);
    out.once("error",reject);out.end(body);
   });
   if(upstream.statusCode!==200){const status=upstream.statusCode??502;upstream.destroy();if(status>=400&&status<=599)plan.upstreamStatus=status;fail(res,status>=400&&status<=599?status:502);return;}
   check((upstream.headers["content-type"]??"").startsWith("text/event-stream"),502);
   const msgId="msg_"+randomBytes(16).toString("hex");
   const preview=new ResponsesTextPreview(plan);
   let googleResponseId:string|undefined,googlePreview=true;
   let started=false,terminal=false,done=false,observedModel=false,hasText=false,total=0,pending="",emittedText="",googleUsageAfterStop=false,googlePreIdentityText="";
   const send=async(data:string)=>{
    if(!res.headersSent)res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-store"});
    if(!res.write(data))await new Promise<void>((resolve,reject)=>{
     const clean=()=>{res.removeListener("drain",drain);abort.signal.removeEventListener("abort",stop);};
     const drain=()=>{clean();resolve();};const stop=()=>{clean();reject(new RelayError(502));};
     if(abort.signal.aborted){stop();return;}res.once("drain",drain);abort.signal.addEventListener("abort",stop,{once:true});
    });
   };
   const start=async()=>{
    if(started)return;started=true;await send(event("message_start",{type:"message_start",message:{id:msgId,type:"message",role:"assistant",model:plan.model,content:[],stop_reason:null,stop_sequence:null,usage:{}}})+event("content_block_start",{type:"content_block_start",index:0,content_block:{type:"text",text:""}}));
   };
   const text=async(value:unknown)=>{
    check(typeof value==="string",502);if(!value.length)return;
    check(observedModel&&!terminal,502);await start();hasText=true;emittedText+=value;await send(event("content_block_delta",{type:"content_block_delta",index:0,delta:{type:"text_delta",text:value}}));
   };
   const utf8=new TextDecoder("utf-8",{fatal:true});
   for await(const chunk of upstream){
    total+=chunk.length;check(total<=MAX_STREAM,502);pending+=utf8.decode(chunk,{stream:true});let boundary:RegExpExecArray|null;
    while((boundary=/\r?\n\r?\n/.exec(pending))){
     const frame=pending.slice(0,boundary.index);pending=pending.slice(boundary.index+boundary[0].length);check(Buffer.byteLength(frame)<=MAX_FRAME,502);
     const lines=frame.split(/\r?\n/).filter(Boolean);check(lines.every(l=>l.startsWith("event:")||l.startsWith("data:")||l.startsWith(":")),502);
     const data=lines.filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trimStart()).join("\n");
     if(!data){check(lines.every(l=>l.startsWith(":")),502);continue;}
     if(data==="[DONE]"){check(plan.provider==="openai-responses"&&terminal&&!done,502);done=true;continue;}
     check(!done&&(!terminal||plan.provider==="google-native"),502);let obj:Obj|undefined;try{obj=object(JSON.parse(data));}catch{throw new RelayError(502);}
     check(obj,502);
     if(plan.provider==="openai-responses"){
      let checked:ReturnType<typeof inspectCodexFrame>;try{checked=inspectCodexFrame(frame,plan.model,preview);}catch{throw new RelayError(502,"upstream_openai_frame");}
      const response=object(obj.response);
      if(response?.model!==undefined){check(response.model===plan.model,502,"upstream_model");observedModel=true;await start();}
      if(obj.type==="response.refusal.delta"||obj.type==="response.refusal.done")throw new RelayError(502);
      if(obj.type==="response.output_text.delta")await text(obj.delta);
      if(checked.terminal){check(observedModel&&Array.isArray(response?.output),502);
       const finalText=response.output.flatMap(item=>{const m=object(item);return m?.type==="message"&&Array.isArray(m.content)?m.content.filter(p=>object(p)?.type==="output_text").map(p=>object(p)?.text):[];}).join("");
       check(finalText===emittedText,502,"output_mismatch");const usage=object(response?.usage);plan.usage=usage?providerTokenUsage({...usage,cached_input_tokens:object(usage.input_tokens_details)?.cached_tokens}):undefined;terminal=true;}
     }else{
      const native=publicGoogleNativeFrame(obj,plan.model);
      if(native.responseId!==undefined){
       check(googleResponseId===undefined||native.responseId===googleResponseId,502,"google_native_identity");
       googleResponseId=native.responseId;
      }
      const first=Array.isArray(obj.candidates)?object(obj.candidates[0]):undefined;
      if(native.text&&(!native.reportedModel||!native.responseId||object(first?.content)?.role!=="model"))googlePreview=false;
      if(terminal){check(!googleUsageAfterStop&&!native.hasCandidate&&native.usageObserved,502,"google_terminal");googleUsageAfterStop=true;plan.usage=native.usage;continue;}
      if(native.usageObserved)plan.usage=native.usage;
      if(native.reportedModel){observedModel=true;await start();}
      if(!observedModel){googlePreIdentityText+=native.text;check(Buffer.byteLength(googlePreIdentityText)<=MAX_FRAME,502,"google_native_identity");}
      else{
       if(googlePreIdentityText){await text(googlePreIdentityText);googlePreIdentityText="";}
       if(native.text)await text(native.text);
       // Only frames with exact protocol-reported identity. A missing
       // identity in a text frame disables previews for the whole response.
       if(googlePreview&&native.text&&!native.terminal)observeRelayText(plan,native.text);
      }
      if(native.terminal)terminal=true;
     }
    }
    check(Buffer.byteLength(pending)<=MAX_FRAME,502);
   }
   pending+=utf8.decode();if(plan.provider==="google-native")check(observedModel,502,"google_native_identity");check(terminal&&observedModel&&hasText&&!pending.trim(),502,"missing_terminal");
   abort.signal.throwIfAborted();plan.reportedModel=plan.model;
   res.end(event("content_block_stop",{type:"content_block_stop",index:0})+event("message_delta",{type:"message_delta",delta:{stop_reason:"end_turn",stop_sequence:null},usage:plan.usage?{input_tokens:plan.usage.inputTokens,output_tokens:plan.usage.outputTokens}:{}})+event("message_stop",{type:"message_stop"}));
  }catch(error){if(!abort.signal.aborted)plan.failureCode=error instanceof RelayError?error.code:"upstream_network";fail(res,error instanceof RelayError?error.status:502);}
  finally{clearTimeout(deadline);signal?.removeEventListener("abort",cancel);agent?.destroy();raw?.destroy();}
 };
}
