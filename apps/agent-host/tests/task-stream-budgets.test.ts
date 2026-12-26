import assert from "node:assert/strict";
import test from "node:test";
import {boundedReplyText,readOpenAiTaskStream,readTaskStream} from "../src/tasks/task-reply-stream.js";
import {sendOllamaBudgetedChat} from "../src/tasks/local-chat-runtime.js";

const encoder=new TextEncoder();
const signal=()=>new AbortController().signal;
const sse=(delta:string,extra={})=>"data: "+JSON.stringify({choices:[{index:0,delta:{content:delta},...extra}]})+"\n\n";
const response=(chunks:(string|Uint8Array)[],type="text/event-stream",cancel=()=>{})=>new Response(new ReadableStream<Uint8Array>({
 pull(c){const v=chunks.shift();if(v===undefined)c.close();else c.enqueue(typeof v==="string"?encoder.encode(v):v);},cancel,
}),{headers:{"content-type":type}});
const code=(reason:string)=>(error:unknown)=>error instanceof Error && "code" in error && error.code===reason && "status" in error && error.status===413;

test("many small SSE envelopes totaling over 1 MB carry a bounded normal completion without a second request",async()=>{
 const chunk="data: "+JSON.stringify({id:"id".repeat(90),object:"chat.completion.chunk",choices:[{delta:{content:"甲"},index:0}]})+"\r\n\r\n";
 assert.ok(Buffer.byteLength(chunk)*6000>1_000_000);
 const chunks=[...Array<string>(60).fill(chunk.repeat(100)),sse("。",{finish_reason:"stop"}),"data: [DONE]\n\n"];
 const deltas:string[]=[];
 const got=await readOpenAiTaskStream(response(chunks),signal(),s=>deltas.push(s));
 assert.equal(got.text,"甲".repeat(6000)+"。");assert.equal(got.finishReason,"stop");assert.equal(deltas.join(""),got.text);
});

test("oversized unterminated lines, multiline SSE events and accumulated UTF8 output have independent hard bounds",async()=>{
 for(const type of ["sse","ndjson"] as const){
  await assert.rejects(readTaskStream(response(["x".repeat(600_000),"x".repeat(400_001)]),signal(),type,()=>assert.fail("no oversized line may dispatch")),code("model_stream_frame_budget"));
 }
 await assert.rejects(readTaskStream(response(Array<string>(20).fill("data: "+" ".repeat(56_000)+"\n")),signal(),"sse",()=>assert.fail("no oversized event may dispatch")),code("model_stream_frame_budget"));
 const delivered:string[]=[];const value="界".repeat(90_000);
 await assert.rejects(readOpenAiTaskStream(response([...Array<string>(4).fill(sse(value)),sse("",{finish_reason:"stop"})]),signal(),v=>delivered.push(v)),code("model_stream_output_budget"));
 assert.equal(delivered.length,3);
});

test("wire budget is finite even for comment-only SSE traffic; abort cancels before trailing frames are delivered",async()=>{
 const heartbeat=":"+" ".repeat(65_500)+"\n\n";
 let cancelled=0;
 await assert.rejects(readTaskStream(response(Array<string>(150).fill(heartbeat),"text/event-stream",()=>{cancelled++}),signal(),"sse",()=>assert.fail("no content")),code("model_stream_budget"));
 assert.equal(cancelled,1);
 const ctl=new AbortController(),seen:string[]=[];
 await assert.rejects(readOpenAiTaskStream(response([sse("first")+sse("later",{finish_reason:"stop"})+"data: [DONE]\n\n"]),ctl.signal,v=>{seen.push(v);ctl.abort();}),{name:"AbortError"});
 assert.deepEqual(seen,["first"]);
});

test("NDJSON keeps the same output budget and accepts a single request with verbose envelopes",async(t)=>{
 const frame=(s:string)=>JSON.stringify({model:"fixture-"+("n".repeat(180)),message:{content:s},done:false})+"\n";
 const end=JSON.stringify({done:true,done_reason:"stop",message:{content:""},eval_count:27})+"\n";
 const wrong="界".repeat(90_000);
 const rows=[response([...Array<string>(60).fill(frame("a").repeat(100)),end],"application/x-ndjson"),response([...Array<string>(4).fill(frame(wrong)),end],"application/x-ndjson")];
 const fetch=t.mock.method(globalThis,"fetch",async()=>{const next=rows.shift();assert.ok(next,"unexpected retry");return next;});
 const seen:string[]=[];const params={origin:"http://localhost",model:"fixture",window:4096,reply:768,temperature:0,think:false,messages:[],schema:{},signal:signal(),onReplyDelta:(s:string)=>seen.push(s)};
 const got=await sendOllamaBudgetedChat(params);assert.equal(got.message.content,"a".repeat(6000));assert.equal(got.eval_count,27);assert.equal(fetch.mock.callCount(),1);seen.length=0;
 await assert.rejects(sendOllamaBudgetedChat(params),code("model_stream_output_budget"));assert.equal(fetch.mock.callCount(),2);assert.equal(seen.length,3);
});

test("semantic output measures exact UTF8 bytes across escaped surrogate halves, including the boundary",()=>{
 const text=boundedReplyText();
 text.append("x".repeat(999_996));text.append("\uD83D");text.append("\uDE42");
 assert.equal(Buffer.byteLength(text.value,"utf8"),1_000_000);
 assert.throws(()=>text.append("x"),code("model_stream_output_budget"));assert.ok(text.value.endsWith("🙂"));
});
test("reasoning-only traffic counts as framing, not as publishable output, and NDJSON still has the same total cap",async()=>{
 const meta="data: "+JSON.stringify({choices:[{delta:{reasoning_content:"fixture metadata".repeat(4000)}}]})+"\n\n";
 const seen:string[]=[];
 const got=await readOpenAiTaskStream(response([...Array<string>(20).fill(meta),sse("ok",{finish_reason:"stop"})]),signal(),delta=>seen.push(delta));
 assert.deepEqual(seen,["ok"]);assert.equal(got.text,"ok");
 const line=JSON.stringify({metadata:".".repeat(65_500)})+"\n";
 await assert.rejects(readTaskStream(response(Array<string>(140).fill(line),"application/x-ndjson"),signal(),"ndjson",()=>{}),code("model_stream_budget"));
});
test("framing respects split UTF8, split CRLF and multiple data lines",async()=>{
 const msg='data: {"choices":\r\ndata: [{"delta":{"content":"🙂好"},"finish_reason":"stop"}]}\r\n\r\ndata: [DONE]\n\n';
 const chunks=Array.from(encoder.encode(msg),byte=>Uint8Array.of(byte));
 const got=await readOpenAiTaskStream(response(chunks),signal(),()=>{});assert.equal(got.text,"🙂好");assert.equal(got.finishReason,"stop");
});
