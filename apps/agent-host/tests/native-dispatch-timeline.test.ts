import assert from "node:assert/strict";
import test from "node:test";
import {NativeOutput} from "../src/native-tools/adapters.js";
import {NativeDispatchClock} from "../src/native-tools/dispatch-timeline.js";

const line=(v:unknown)=>JSON.stringify(v)+"\n";
test("Claude accepted-frame timeline distinguishes preterminal text from actual terminal/release, even in one stdout chunk",()=>{
 let ms=100;
 const clock=new NativeDispatchClock("terminal_only",()=>ms);
 const output=new NativeOutput("claude-code",{onAcceptedFrame:progress=>clock.observeFrame(progress)});
 const envelope=(uuid:string,event:unknown)=>({type:"stream_event",session_id:"fixture-session",uuid,api_message_id:"fixture-message",parent_tool_use_id:null,event});
 clock.start(); ms=105;
 output.feed(line({type:"system",subtype:"init",tools:[],mcp_servers:[],session_id:"fixture-session"}));
 ms=110;output.feed(line(envelope("1",{type:"message_start",message:{id:"fixture-message",type:"message",role:"assistant",content:[],model:"fiction",stop_reason:null,usage:{}}})));
 ms=120;output.feed(line(envelope("2",{type:"content_block_start",index:0,content_block:{type:"thinking",thinking:"private-fixture"}}))+line(envelope("3",{type:"content_block_stop",index:0})));
 assert.equal(clock.snapshot().firstPreterminalTextFrameMs,null);
 ms=145;output.feed(line(envelope("4",{type:"content_block_start",index:1,content_block:{type:"text",text:""}}))+line(envelope("5",{type:"content_block_delta",index:1,delta:{type:"text_delta",text:"synthetic-fixture"}}))+line(envelope("6",{type:"content_block_stop",index:1}))+line(envelope("7",{type:"message_delta",delta:{stop_reason:"end_turn",stop_sequence:null},usage:{}}))+line(envelope("8",{type:"message_stop"})));
 assert.equal(output.acceptedReply,"");assert.equal(clock.snapshot().firstHostReplyReleaseMs,null);assert.equal(clock.snapshot().terminalFrameMs,null);
 ms=151;output.feed(line({type:"result",subtype:"success",is_error:false,result:"synthetic-fixture"}));
 ms=165;clock.runnerReturned();ms=170;clock.hostReplyReleased();
 assert.equal(output.finish(),"synthetic-fixture");
 assert.deepEqual(clock.snapshot(),{version:1,basis:"local_runner_admission",deliveryPolicy:"terminal_only",firstAcceptedFrameMs:5,firstProviderStreamFrameMs:10,firstPreterminalTextFrameMs:45,terminalFrameMs:51,runnerReturnedMs:65,firstHostReplyReleaseMs:70});
 assert.doesNotMatch(JSON.stringify(clock.snapshot()),/fixture|private|synthetic/);
});
test("Codex completed message, not reasoning or partial item.updated, is first accepted preterminal text; missing terminal stays null",()=>{
 let ms=0;const clock=new NativeDispatchClock("not_requested",()=>ms);const output=new NativeOutput("codex",{onAcceptedFrame:progress=>clock.observeFrame(progress)});
 clock.start();output.feed(line({type:"thread.started"})+line({type:"turn.started"}));
 ms=5;output.feed(line({type:"item.updated",item:{type:"reasoning",text:"private-fixture"}})+line({type:"item.updated",item:{type:"agent_message",text:"partial-fixture"}}));
 assert.equal(clock.snapshot().firstPreterminalTextFrameMs,null);
 ms=10;output.feed(line({type:"item.completed",item:{type:"agent_message",text:"complete-fixture"}}));
 clock.runnerReturned();assert.throws(()=>output.finish(),/missing_terminal/);
 assert.equal(clock.snapshot().firstPreterminalTextFrameMs,10);assert.equal(clock.snapshot().firstProviderStreamFrameMs,null);assert.equal(clock.snapshot().terminalFrameMs,null);assert.equal(clock.snapshot().firstHostReplyReleaseMs,null);
});
