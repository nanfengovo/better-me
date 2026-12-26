import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import {NativeOutput} from "../src/native-tools/adapters.js";
import {nativeProtocolIssueReceipt,nativeProcessStopReceipt} from "../src/native-tools/dispatch-observation.js";
import {IsolatedNativeProcess} from "../src/native-tools/process.js";

const line=(v:unknown)=>JSON.stringify(v)+"\n";
const session="fixture-session",apiId="fixture-message";
const init={type:"system",subtype:"init",tools:[],mcp_servers:[],plugins:[],session_id:session};
let n=0;
const frame=(event:unknown,overrides:Record<string,unknown>={})=>({type:"stream_event",session_id:session,uuid:"e"+(++n),api_message_id:apiId,parent_tool_use_id:null,event,...overrides});
const start=()=>frame({type:"message_start",message:{id:apiId,type:"message",role:"assistant",content:[],model:"fiction",stop_reason:null,usage:{input_tokens:1,output_tokens:0}}});
const block=(index:number,type:"text"|"thinking")=>frame({type:"content_block_start",index,content_block:type==="text"?{type,text:""}:{type,thinking:""}});
const text=(index:number,value="fixture")=>frame({type:"content_block_delta",index,delta:{type:"text_delta",text:value}});
const end=(index:number)=>frame({type:"content_block_stop",index});
const thinking=()=>frame({type:"content_block_delta",index:0,delta:{type:"thinking_delta",thinking:"synthetic-private-text"}});
const stop=()=>frame({type:"message_stop"});
const delta=()=>frame({type:"message_delta",delta:{stop_reason:"end_turn",stop_sequence:null},usage:{output_tokens:8}});
const result={type:"result",subtype:"success",is_error:false,result:"genuine terminal result"};
const status={type:"system",subtype:"status",status:"requesting",uuid:"state",session_id:session};
const count={type:"system",subtype:"thinking_tokens",estimated_tokens:12,estimated_tokens_delta:1,uuid:"count",session_id:session};
function decoder(){const d=new NativeOutput("claude-code");d.feed(line(init));return d;}

test("Claude stream milestones and actual text only reset idle; terminal result remains authoritative",()=>{
 const d=decoder(),i=d.progressVersion;
 d.feed(line(status)+line(status));assert.equal(d.progressVersion,i);
 d.feed(line(start()));assert.equal(d.observedProgress,"provider_stream_started");assert.equal(d.progressVersion,i+1);
 d.feed(line(block(0,"thinking"))+line(thinking())+line(thinking())+line(count)+line(count)+line(end(0)));
 assert.equal(d.progressVersion,i+1);assert.equal(d.acceptedReply,"");
 d.feed(line(block(1,"text"))+line(text(1,""))+line(text(1)));
 assert.equal(d.progressVersion,i+2);assert.equal(d.observedProgress,"text_frame");assert.equal(d.acceptedReply,"");
 d.feed(line(text(1,"another"))+line(end(1))+line(delta())+line(stop()));assert.equal(d.progressVersion,i+3);
 assert.equal(d.acceptedReply,"");assert.throws(()=>d.finish(),/missing_terminal/);
 d.feed(line(result));assert.equal(d.finish(),result.result);assert.equal(d.observedProgress,"terminal_frame");
});

test("Claude stream rejects tool blocks, child frames, mismatched ids, duplicate and out-of-order event, premature terminal",()=>{
 const tool=frame({type:"content_block_start",index:0,content_block:{type:"tool_use",name:"shell",input:{}}});
 const cases:[unknown[],unknown][]=[
  [[],frame({type:"message_stop"})],
  [[],frame({type:"message_start",message:{}},{parent_tool_use_id:"synthetic-child"})],
  [[start()],tool],
  [[start()],frame({type:"content_block_start",index:0,content_block:{type:"text",text:""}},{api_message_id:"wrong"})],
  [[start()],block(1,"text")],
  [[start(),block(0,"thinking")],text(0)],
  [[start(),block(0,"text")],thinking()],
  [[start(),block(0,"text")],frame({type:"content_block_delta",index:0,delta:{type:"input_json_delta",partial_json:"{}"}})],
  [[start(),block(0,"text")],frame({type:"content_block_delta",index:0,delta:{type:"text_delta",text:"fixture",tool:{}}})],
  [[start(),block(0,"text")],result],
 ];
 const duplicate=start();cases.push([[duplicate],duplicate]);
 for(const [prefix,invalid] of cases){const d=decoder();for(const f of prefix)d.feed(line(f));assert.throws(()=>d.feed(line(invalid)),error=>{const issue=nativeProtocolIssueReceipt(error);assert.ok(issue);assert.ok(["stream_event","stream_envelope","stream_payload","stream_replay","stream_sequence","stream_message_id","final_result"].includes(issue.stage));assert.doesNotMatch(JSON.stringify(issue),/synthetic-child|fixture-session|wrong|shell/);return true;});assert.equal(d.acceptedReply,"");}
});

test("actual local watchdog survives delayed text but ignores continuous thinking/count noise", {skip:process.platform!=="darwin",timeout:15000},async t=>{
 const runner=new IsolatedNativeProcess();if(!await runner.isolation()){t.skip("OS sandbox unavailable");return;}
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),"bm-claude-stream-watchdog-"));
 try{
  const run=async(events:{delay:number,frame:unknown}[],hard:number,idle:number)=>{
   const d=new NativeOutput("claude-code");
   const source="const events="+JSON.stringify(events)+";for(const e of events)setTimeout(()=>process.stdout.write(JSON.stringify(e.frame)+'\\n'),e.delay);setTimeout(()=>{}, "+(Math.max(...events.map(e=>e.delay))+100)+");";
   await runner.run({command:process.execPath,args:["-e",source],directory,hosts:[],timeoutMs:hard,noProgressTimeoutMs:idle,progressVersion:()=>d.progressVersion,onOutput:chunk=>d.feed(chunk)});
   return d.finish();
  };
  const seq=[{delay:0,frame:init},{delay:10,frame:start()},{delay:20,frame:block(0,"text")},{delay:700,frame:text(0)},{delay:1400,frame:text(0)},{delay:1500,frame:end(0)},{delay:1505,frame:delta()},{delay:1510,frame:stop()},{delay:1520,frame:result}];
  assert.equal(await run(seq,5_000,1_000),result.result);
  const noise=[{delay:0,frame:init},{delay:10,frame:start()},{delay:20,frame:block(0,"thinking")},...Array.from({length:12},(_,i)=>({delay:100+i*100,frame:i%2?count:thinking()}))];
  await assert.rejects(run(noise,5_000,800),e=>nativeProcessStopReceipt(e)?.timeoutKind==="no_observed_progress");
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});
