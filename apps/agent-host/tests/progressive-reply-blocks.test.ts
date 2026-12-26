import assert from "node:assert/strict";
import test from "node:test";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";
const local = {kind:"calculator",title:"fixture",inputs:[{id:"x",label:"X",min:0,max:10,defaultValue:2}],outputs:[{label:"Y",formula:"x*2"}]};
test("closed independent block receives exactly one readiness receipt before remainder; action, invalid and nested blocks never do",()=>{
 const hub=new TaskExecutionStreamHub();const id="synthetic-task";hub.prepareTurn(id,1);
 const r=hub.beginTurn(id);const receipts=()=>hub.replay(id).events.filter(e=>e.type==="reply_block_progress"&&e.status==="ready");
 r.observeReplyWire('{"kind":"reply","content":"answer","blocks":['+JSON.stringify(local).slice(0,-1));
 assert.equal(receipts().length,0);
 r.observeReplyWire('},');
 assert.equal(receipts().length,1);
 r.observeReplyWire(JSON.stringify({...local,actionPromptTemplate:"Send {{x}}"})+','+JSON.stringify({...local,outputs:[{label:"invalid",formula:"unknown*2"}]})+','+JSON.stringify(local)+']}');
 assert.equal(receipts().length,2);
 assert.deepEqual(receipts().map(e=>e.type==="reply_block_progress"&&e.blockIndex),[0,3]);
 r.complete("end_turn");
 const second=hub.beginTurn(id);
 second.observeReplyWire(JSON.stringify({kind:"plan_delivery",blocks:[local]}));
 assert.equal(receipts().length,2);
 hub.close();
});

test("durable receipt omits provisional code; active replay retains it and restoration never invents content",async()=>{
 const {mkdtemp,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");
 const {join}=await import("node:path");
 const {TaskExecutionJournal}=await import("../src/tasks/execution-journal.js");
 const directory=await mkdtemp(join(tmpdir(),"bm-progressive-journal-"));
 const journal=new TaskExecutionJournal("isolated-fixture",directory);
 try{
  const hub=new TaskExecutionStreamHub({journal});hub.prepareTurn("fixture",1);const r=hub.beginTurn("fixture");
  r.observeReplyWire('{"kind":"reply","content":"answer","blocks":[');
  assert.equal(hub.replay("fixture").events.find(e=>e.type==="reply_block_progress")?.type,"reply_block_progress");
  r.observeReplyWire(JSON.stringify(local)+']}');
  const live=hub.replay("fixture").events.filter(e=>e.type==="reply_block_progress");
  assert.deepEqual(live.map(e=>e.status),["declared","ready"]);
  assert.ok(live[1]?.code?.includes("fixture"));
  assert.ok(!JSON.stringify(hub.publicReply("fixture")).includes("calculator"));
  const restored=journal.restore("fixture")!.events.filter(e=>e.type==="reply_block_progress");
  assert.deepEqual(restored.map(e=>[e.status,e.code]),[["declared",undefined],["ready",undefined]]);
  hub.close();
 }finally{journal.close();await rm(directory,{recursive:true,force:true});}
});

test("superseded attempt cannot emit readiness or settle the active attempt, even within same turn",()=>{
 const hub=new TaskExecutionStreamHub();const id="same-turn";hub.prepareTurn(id,1);
 const first=hub.beginTurn(id);first.observeReplyWire('{"kind":"reply","blocks":[');
 const second=hub.beginTurn(id);second.phase("thinking");
 const cursor=hub.replay(id).latestSeq;
 first.observeReplyWire(JSON.stringify(local)+']}');first.complete();
 assert.equal(hub.replay(id).latestSeq,cursor);
 second.observeReplyWire(JSON.stringify({kind:"reply",blocks:[local]}));
 assert.equal(hub.replay(id).events.filter(e=>e.type==="reply_block_progress"&&e.status==="ready").length,1);
 hub.close();
});
test("private reasoning text and legacy summary projection never enter live or replay events",async()=>{
 const {publicExecutionSummary,redactTaskPrivateThought}=await import("../src/tasks/public-execution-summary.js");
 const secret="private-reasoning-sentinel";
 const legacy={thoughtPreview:secret,thoughtSummary:secret,thoughtNodeCount:7,thoughtDurationMs:100,thoughtTokens:9,toolCount:0,toolCalls:[]};
 const projected=publicExecutionSummary(legacy);
 assert.equal(projected.thoughtPreview,undefined);assert.equal(projected.thoughtNodeCount,undefined);
 assert.equal(projected.thoughtTokens,9);assert.ok(!JSON.stringify(projected).includes(secret));
 const message={meta:{executionSummary:legacy}};
 const fixture={kind:"free_chat",conversation:{messages:[message]},reply:{meta:{executionSummary:legacy}}};
 redactTaskPrivateThought(fixture as never);
 assert.ok(!JSON.stringify(fixture).includes(secret));assert.equal(legacy.thoughtPreview,secret,"legacy source object is not mutated");
 const hub=new TaskExecutionStreamHub();const id="fixture";hub.prepareTurn(id,1);
 const recorder=hub.beginTurn(id);recorder.thoughtDelta(secret);
 recorder.planUpdate([{content:"Public plan",status:"pending"}]);recorder.usageUpdate({usedTokens:9,contextWindow:100,thoughtTokens:9});
 const summary=recorder.complete();hub.finishTurn({id,revision:2,status:"completed"});
 assert.ok(summary.fragmentTiming?.firstObservedThoughtMs!==undefined);
 assert.equal(summary.thoughtTokens,9);
 const events=hub.replay(id).events;
 assert.ok(events.some(e=>e.type==="plan_update"));assert.ok(!JSON.stringify(events).includes(secret));
 assert.ok(!events.some(e=>e.type==="thought_delta"));
 assert.ok(!JSON.stringify(hub.publicReply(id)).includes(secret));
 hub.close();
});

test("program candidate metadata survives journal replay without source and cannot advertise provisional code",async()=>{
 const {mkdtemp,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");
 const {join}=await import("node:path");
 const {TaskExecutionJournal}=await import("../src/tasks/execution-journal.js");
 const {AgentExecutionEventSchema}=await import("@better-me/agent-contracts");
 const directory=await mkdtemp(join(tmpdir(),"bm-program-candidate-journal-"));
 const journal=new TaskExecutionJournal("owner-fixture",directory);
 const hub=new TaskExecutionStreamHub({journal});
 try{
  const id="program-fixture";
  hub.prepareTurn(id,1);const recorder=hub.beginTurn(id);
  recorder.observeReplyWire(JSON.stringify({kind:"reply",blocks:[{kind:"program",runtime:"quickjs-ui-v1",source:"()=>{return 'do-not-expose-source'}",initialStateJson:"{}"}]}));
  const live=hub.replay(id).events.find(e=>e.type==="reply_block_progress");
  if(live?.type!=="reply_block_progress")throw Error("missing candidate");
  assert.equal(live.status,"awaiting_commit"); assert.match(live.programCandidateDigest??"",/^[a-f0-9]{64}$/);
  assert.equal(AgentExecutionEventSchema.safeParse({...live,status:"ready",code:"{}"}).success,false);
  const restored=journal.restore(id)!.events.find(e=>e.type==="reply_block_progress");
  assert.deepEqual(restored,live);
  assert.doesNotMatch(JSON.stringify(restored),/do-not-expose-source|initialStateJson/);
 }finally{hub.close();journal.close();await rm(directory,{recursive:true,force:true});}
});

test("incremental scanner matches complete projection for arbitrarily split nested strings, fenced reply and blocks",async()=>{
 const {ProgressiveReplyScanner,progressiveReplyBlocks}=await import("@better-me/agent-contracts");
 const id="scanner";
 const program={kind:"program",runtime:"quickjs-ui-v1",source:"()=>({state:{text:"+JSON.stringify("[{}] nested brackets") + "}})",initialStateJson:"{}"};
 const wire="```json\n"+JSON.stringify({kind:"reply",content:'A fake "blocks": [ { escaped \\ " } ] inside text',blocks:[local,program]})+"\n```";
 const expected=progressiveReplyBlocks(wire,id);
 for(const step of [1,2,3,7,19,128,4096]){
  const scanner=new ProgressiveReplyScanner(id);const observed=[];
  for(let offset=0;offset<wire.length;offset+=step)observed.push(...scanner.push(wire.slice(offset,offset+step)));
  assert.deepEqual(observed.filter(e=>e.status!=="declared"),expected);
  assert.ok(observed.filter(e=>e.status==="declared").length<=2);
 }
 const invalid=new ProgressiveReplyScanner(id);
 assert.deepEqual(invalid.push(JSON.stringify({kind:"plan_delivery",blocks:[local]})),[]);
 const pending=new ProgressiveReplyScanner(id);
 assert.deepEqual(pending.push('{"kind":"reply","blocks":[{"kind":"program","source":"()=>{'),[{blockIndex:0,status:"declared"}]);
 assert.equal(pending.push("x".repeat(260_000)).length,0);
 assert.equal(pending.push('}"}]}').length,0);
});
