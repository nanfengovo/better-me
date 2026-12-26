import type { IncomingMessage, ServerResponse } from "node:http";
import https from "node:https";
import tls from "node:tls";
import type net from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { TextDecoder } from "node:util";
import { ResponsesTextPreview } from "./relay-preview.js";

/** Explicit one-shot compatibility provider, NOT TLS interception. The CLI
 * gets only a per-run synthetic bearer; Host alone owns the pinned key. */
export const CODEX_PUBLIC_ENDPOINT="https://api.openai.com/v1";
export const CODEX_RELAY_ENDPOINT="http://betterme.invalid/v1";
const HOST="api.openai.com", PATH="/v1/responses", URL=CODEX_RELAY_ENDPOINT+"/responses";
const MAX_REQUEST=512*1024, MAX_FRAME=1024*1024, MAX_STREAM=16*1024*1024;
const MAX_OUTPUT_TOKENS=8192;
const EFFORTS=new Set(["none","minimal","low","medium","high","xhigh","max","persistent"]);
type Obj=Record<string,unknown>;
const obj=(x:unknown):Obj|undefined=>x&&typeof x==="object"&&!Array.isArray(x)?x as Obj:undefined;
class RelayError extends Error {
 constructor(readonly code:"invalid_request"|"invalid_stream"|"model_mismatch"|"network_failure",readonly status=400){super(code)}
}
function guard(condition:unknown):asserts condition{if(!condition)throw new RelayError("invalid_request");}
function streamGuard(condition:unknown):asserts condition{if(!condition)throw new RelayError("invalid_stream",502);}
export type CodexRelayPlan={model:string;effort?:string;nonce:string;reportedModel?:string};
const relayKeys=new WeakMap<CodexRelayPlan,string>();
// Keep the terminal answer binding private and single-use. Never attach
// provider IDs, text or its digest to a plan, error or dispatch receipt.
const terminalAnswers=new WeakMap<CodexRelayPlan,{model:string;digest:string}>();
const fingerprint=(answer:string)=>createHash("sha256").update(answer,"utf16le").digest("hex");
export function consumeCodexRelayAnswer(plan:CodexRelayPlan,answer:string):boolean{
 const proof=terminalAnswers.get(plan);
 terminalAnswers.delete(plan);
 if(proof&&proof.model===plan.model&&proof.model===plan.reportedModel&&proof.digest===fingerprint(answer))return true;
 delete plan.reportedModel;
 return false;
}
export function createCodexRelayPlan(model:string,effort:string|undefined,apiKey:string):CodexRelayPlan{
 const plan={model,effort,nonce:randomBytes(32).toString("hex")};
 relayKeys.set(plan,apiKey);return plan;
}

/** Only this bounded public API representation reaches the provider; no
 * arbitrary CLI fields, tool schemas, client IDs or experimental headers. */
export function publicCodexRequest(value:unknown,model:string,effort?:string):Obj{
 const v=obj(value);guard(v&&v.model===model&&v.stream===true&&v.store===false&&Array.isArray(v.input));
 guard(v.input.length>0&&v.input.length<=128);
 const input:Obj[]=[];
 for(const candidate of v.input){
  const item=obj(candidate);guard(item);
  if(item.type==="additional_tools"){
   // Only the recognized inert Codex catalog item is discarded.
   guard(item.role==="developer"&&Array.isArray(item.tools)&&Object.keys(item).every(k=>["type","role","id","tools"].includes(k)));continue;
  }
  guard(item.type==="message"&&["developer","system","user"].includes(String(item.role))&&Array.isArray(item.content));
  guard(item.content.length>0&&item.content.length<=128);
  const content=item.content.map(candidate=>{
   const part=obj(candidate);guard(part&&part.type==="input_text"&&typeof part.text==="string"&&part.text.length<=MAX_REQUEST);
   guard(Object.keys(part).every(k=>k==="type"||k==="text"));
   return {type:"input_text",text:part.text};
  });
  guard(Object.keys(item).every(k=>["type","role","id","content"].includes(k)));
  input.push({role:item.role,content});
 }
 guard(input.length>0&&input.some(i=>i.role==="user"));
 const reasoning=obj(v.reasoning);
 if(effort!==undefined)guard(reasoning?.effort===effort&&EFFORTS.has(effort));
 if(reasoning?.effort!==undefined)guard(typeof reasoning.effort==="string"&&EFFORTS.has(reasoning.effort));
 const text=obj(v.text);
 const verbosity=text?.verbosity;
 guard(verbosity===undefined||["low","medium","high"].includes(String(verbosity)));
 const result:Obj={model,input,store:false,stream:true,max_output_tokens:MAX_OUTPUT_TOKENS, ...(reasoning?.effort!==undefined?{reasoning:{effort:reasoning.effort,...(reasoning.context==="all_turns"?{context:"all_turns"}:{})}}:{}),...(verbosity!==undefined?{text:{verbosity}}:{})};
 guard(Buffer.byteLength(JSON.stringify(result))<=MAX_REQUEST);
 return result;
}
const events=new Set(["response.created","response.in_progress","response.completed","response.output_item.added","response.output_item.done","response.content_part.added","response.content_part.done","response.output_text.delta","response.output_text.done","response.refusal.delta","response.refusal.done"]);
function textPartValid(candidate:unknown):boolean{
 const p=obj(candidate);return !!p&&(["output_text","refusal"].includes(String(p.type)));
}
function outputItemValid(candidate:unknown):boolean{
 const item=obj(candidate);if(!item)return false;
 if(item.type==="reasoning")return Array.isArray(item.summary)&&item.summary.length===0&&(!item.content||Array.isArray(item.content)&&item.content.length===0);
 return item.type==="message"&&item.role==="assistant"&&Array.isArray(item.content)&&item.content.every(textPartValid);
}
type PartEvidence={type:string;text:string;delta:boolean;done:boolean};
type ItemEvidence={type:string;id?:string;phase?:string;size?:number;parts:Map<number,PartEvidence>};
function ordinal(value:unknown):number{
 if(value===undefined)return 0;
 streamGuard(typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<MAX_FRAME);
 return value;
}
function bindId(known:string|undefined,value:unknown){
 if(value===undefined)return known;
 streamGuard(typeof value==="string"&&value.length>0&&value.length<=256&&value.trim()===value&&(!known||known===value));
 return value;
}
/** Independent of the optional preview. Even a terminal-only consumer must
 * reject a different response or output from the one the CLI was sent. */
class CodexOutputEvidence {
 private responseId?:string;
 private readonly items=new Map<number,ItemEvidence>();
 private readonly indices=new Map<string,number>();
 digest?:string;
 constructor(private readonly model:string){}

 private slot(index:number,type:string,id:unknown):ItemEvidence{
  const item:ItemEvidence=this.items.get(index)??{type,parts:new Map()};
  streamGuard(item.type===type);
  item.id=bindId(item.id,id);
  if(item.id){
   const prior=this.indices.get(item.id);
   streamGuard(prior===undefined||prior===index);
   this.indices.set(item.id,index);
  }
  this.items.set(index,item);
  return item;
 }

 private part(item:ItemEvidence,index:number,type:unknown,text:unknown,stage:"initial"|"delta"|"done"){
  streamGuard((type==="output_text"||type==="refusal")&&typeof text==="string"&&(item.size===undefined||index<item.size));
  const part=item.parts.get(index)??{type,text:"",delta:false,done:false};
  streamGuard(part.type===type);
  if(stage==="delta"){
   streamGuard(!part.done);
   part.delta=true;part.text+=text;
  }else{
   streamGuard(part.done||part.delta?part.text===text:text.startsWith(part.text));
   part.text=text;
   if(stage==="done")part.done=true;
  }
  item.parts.set(index,part);
  return type==="output_text"?text:"";
 }

 private snapshot(value:Obj,index:number,complete:boolean,terminal=false):string{
  const item=this.slot(index,String(value.type),value.id);
  if(terminal&&item.id)streamGuard(value.id===item.id);
  if(value.phase!=null)item.phase=bindId(item.phase,value.phase);
  if(item.type==="reasoning")return "";
  if(complete&&value.status!==undefined)streamGuard(value.status==="completed");
  const content=value.content as Obj[];
  let text="";
  content.forEach((part,i)=>{
   text+=this.part(item,i,part.type,part.type==="refusal"?part.refusal:part.text,complete?"done":"initial");
  });
  if(complete){
   streamGuard(item.parts.size===content.length);
   item.size=content.length;
  }
  return text;
 }

 accept=(frame:Obj):void=>{
  const type=String(frame.type),response=obj(frame.response);
  streamGuard((frame.model===undefined||frame.model===this.model)&&(response?.model===undefined||response.model===this.model));
  this.responseId=bindId(bindId(this.responseId,frame.response_id),response?.id);
  if(type==="response.created"||type==="response.in_progress"||type==="response.completed"){
   const terminal=type==="response.completed";
   streamGuard(response&&Array.isArray(response.output));
   if(terminal&&this.responseId)streamGuard(response.id===this.responseId);
   let answer="";
   response.output.forEach((value:Obj,index:number)=>{
    const text=this.snapshot(value,index,terminal,terminal);
    // NativeOutput separates successive agent_message items with two newlines.
    if(terminal&&value.type==="message")answer+=(answer?"\n\n":"")+text;
   });
   if(terminal){
    streamGuard(this.items.size===response.output.length&&answer.trim());
    this.digest=fingerprint(answer);
   }
   return;
  }
  const index=ordinal(frame.output_index);
  const done=type.endsWith(".done");
  if(type.startsWith("response.output_item.")){
   const item=frame.item as Obj;
   this.slot(index,String(item.type),frame.item_id);
   this.snapshot(item,index,done);
   return;
  }
  const item=this.slot(index,"message",frame.item_id);
  const part=type.startsWith("response.content_part.")?frame.part as Obj:undefined;
  const kind=part?part.type:type.startsWith("response.refusal.")?"refusal":"output_text";
  const source=part??frame;
  const text=type.endsWith(".delta")?frame.delta:kind==="refusal"?source.refusal:source.text;
  this.part(item,ordinal(frame.content_index),kind,text,done?"done":part?"initial":"delta");
 };
}
/** Validate each SSE frame before forwarding. Ignore neither tool calls nor
 * unknown protocol events. Exact terminal model evidence is mandatory. */
export function inspectCodexFrame(frame:string,model:string,preview?:ResponsesTextPreview,observe?:(value:Obj)=>void):{terminal:boolean}{
 const lines=frame.split(/\r?\n/).filter(Boolean);
 const event=lines.find(l=>l.startsWith("event:"))?.slice(6).trim();
 const data=lines.filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trimStart()).join("\n");
 streamGuard(lines.every(l=>l.startsWith("event:")||l.startsWith("data:")||l.startsWith(":")));
 if(!data){streamGuard(!event);return {terminal:false}}
 let value:Obj|undefined;try{value=obj(JSON.parse(data));}catch{throw new RelayError("invalid_stream",502)}
 streamGuard(value&&typeof value.type==="string"&&events.has(value.type)&&(!event||event===value.type));
 const type=value.type;
 if(type==="response.output_item.added"||type==="response.output_item.done")streamGuard(outputItemValid(value.item));
 if(type==="response.content_part.added"||type==="response.content_part.done")streamGuard(textPartValid(value.part));
 if(type==="response.created"||type==="response.in_progress"||type==="response.completed"){
  const resp=obj(value.response);streamGuard(resp&&Array.isArray(resp.output)&&resp.output.every(outputItemValid));
  if(resp.model!==undefined&&resp.model!==model)throw new RelayError("model_mismatch",502);
  if(type==="response.completed"){
   streamGuard(resp.status==="completed"&&resp.model===model);
   observe?.(value);
   return {terminal:true};
  }
 }
 observe?.(value);
 preview?.accept(value);
 return {terminal:false};
}
const safeErrorCodes=new Set(["unsupported_parameter","unknown_parameter","unsupported_value","missing_required_parameter","invalid_value","invalid_request_error","invalid_api_key","rate_limit_exceeded","insufficient_quota","model_not_found"]);
const safeErrorParams=new Set(["model","input","reasoning","reasoning.effort","reasoning.context","text","text.verbosity","max_output_tokens","stream","store"]);
export function publicCodexError(value:unknown):{code:string|null;param:string|null}{
 const e=obj(obj(value)?.error);
 return {code:typeof e?.code==="string"&&safeErrorCodes.has(e.code)?e.code:null,param:typeof e?.param==="string"&&safeErrorParams.has(e.param)?e.param:null};
}
function fail(res:ServerResponse,status:number,fields:{code:string|null;param:string|null}={code:null,param:null}):void{
 if(res.headersSent){res.destroy();return;}
 res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store",Connection:"close"});
 res.end(JSON.stringify({error:{type:"invalid_request_error",...fields,message:"Controlled public Responses relay rejected or failed."}}));
}
type Connector=(signal:AbortSignal)=>Promise<net.Socket>;
export function codexRelayHandler(plan:CodexRelayPlan,proxyAuthorization:string,connect:Connector,signal?:AbortSignal,ca?:string){
 const apiKey=relayKeys.get(plan);
 if(!apiKey)throw new RelayError("invalid_request");
 relayKeys.delete(plan);
 const model=plan.model;
 let dispatched=false;
 return async (req:IncomingMessage,res:ServerResponse):Promise<void>=>{
  if(req.url!==URL||req.method!=="POST"||req.headers.host!=="betterme.invalid"||req.headers["proxy-authorization"]!==proxyAuthorization||req.headers.authorization!==`Bearer ${plan.nonce}`||dispatched||signal?.aborted){req.resume();fail(res,403);return;}
  dispatched=true; // No retries, even if local parsing/upstream fails.
  const abort=new AbortController();
  const cancel=()=>abort.abort();signal?.addEventListener("abort",cancel,{once:true});res.once("close",cancel);
  const deadline=setTimeout(cancel,300_000);
  let agent:https.Agent|undefined, raw:net.Socket|undefined;
  try{
   guard((req.headers["content-type"]??"").startsWith("application/json"));
   const chunks:Buffer[]=[];let size=0;
   for await(const chunk of req){size+=chunk.length;guard(size<=MAX_REQUEST);chunks.push(Buffer.from(chunk));}
   abort.signal.throwIfAborted();
   let parsed:unknown;try{parsed=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw new RelayError("invalid_request");}
   const body=JSON.stringify(publicCodexRequest(parsed,model,plan.effort));
   raw=await connect(abort.signal);abort.signal.throwIfAborted();
   agent=new https.Agent({keepAlive:false});
   const socket=raw;
   agent.createConnection=()=>tls.connect({socket,servername:HOST,rejectUnauthorized:true,...(ca?{ca}:{})});
   const upstream=await new Promise<IncomingMessage>((resolve,reject)=>{
    const out=https.request({host:HOST,port:443,path:PATH,method:"POST",agent,signal:abort.signal,
     headers:{Authorization:`Bearer ${apiKey}`,"Content-Type":"application/json",Accept:"text/event-stream","Content-Length":Buffer.byteLength(body),"Accept-Encoding":"identity"}},resolve);
    out.once("error",reject);out.end(body);
   });
   if(upstream.statusCode!==200){
    let fields={code:null,param:null} as {code:string|null;param:string|null};
    const status=upstream.statusCode??502;
    if(status>=400&&status<=599){
     try{
      const errors:Buffer[]=[];let bytes=0;
      for await(const chunk of upstream){bytes+=chunk.length;if(bytes>8192){upstream.destroy();break;}errors.push(Buffer.from(chunk));}
      if(bytes<=8192)fields=publicCodexError(JSON.parse(Buffer.concat(errors).toString("utf8")));
     }catch{/* Only finite known fields are returned. */}
    }
    upstream.destroy();fail(res,status>=400&&status<=599?status:502,fields);return;
   }
   streamGuard((upstream.headers["content-type"]??"").startsWith("text/event-stream"));
   const preview=new ResponsesTextPreview(plan);
   const evidence=new CodexOutputEvidence(model);
   const utf8=new TextDecoder("utf-8",{fatal:true});let pending="",total=0,terminalFrame:string|undefined;
   for await(const chunk of upstream){
    total+=chunk.length;streamGuard(total<=MAX_STREAM);pending+=utf8.decode(chunk,{stream:true});let boundary;
    while((boundary=/\r?\n\r?\n/.exec(pending))){
     const frame=pending.slice(0,boundary.index);pending=pending.slice(boundary.index+boundary[0].length);
     streamGuard(Buffer.byteLength(frame)<=MAX_FRAME);
     if(terminalFrame){
      streamGuard(frame.split(/\r?\n/).every(line=>!line.trim()||line.startsWith(":")||line.trim()==="data: [DONE]"));continue;
     }
     if(frame.split(/\r?\n/).every(line=>!line.trim()||line.startsWith(":")))continue;
     const checked=inspectCodexFrame(frame,model,preview,evidence.accept);
     if(checked.terminal){terminalFrame=frame;continue;}
     if(!res.headersSent)res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-store"});
     if(!res.write(frame+"\n\n"))await new Promise<void>((resolve,reject)=>{
      const stopped=()=>{res.removeListener("drain",drained);reject(new RelayError("network_failure",502));};
      const drained=()=>{abort.signal.removeEventListener("abort",stopped);resolve();};
      if(abort.signal.aborted){stopped();return;}
      abort.signal.addEventListener("abort",stopped,{once:true});res.once("drain",drained);
     });
    }
    streamGuard(Buffer.byteLength(pending)<=MAX_FRAME);
   }
   pending+=utf8.decode();streamGuard(terminalFrame&&evidence.digest&&!pending.trim());abort.signal.throwIfAborted();
   if(!res.headersSent)res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-store"});
   terminalAnswers.set(plan,{model,digest:evidence.digest});
   plan.reportedModel=model;
   res.end(terminalFrame+"\n\n");
  }catch(error){
   terminalAnswers.delete(plan);delete plan.reportedModel;
   fail(res,error instanceof RelayError?error.status:502);
  }
  finally{clearTimeout(deadline);signal?.removeEventListener("abort",cancel);agent?.destroy();raw?.destroy();}
 };
}
