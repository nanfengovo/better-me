import assert from "node:assert/strict";
import test from "node:test";
import { beginVerifiedReplyRender,type ReplyRenderClock,type ReplyRenderBinding } from "../src/lib/reply-render-perf";
const binding:ReplyRenderBinding={taskId:"ct_"+"a".repeat(32),replyId:"msg_"+"b".repeat(28),generation:3};
function fixture(){
  let time=100,visible=true,current=true,serial=0;
  const raf=new Map<number,()=>void>();const listeners=new Set<()=>void>();const abort=new AbortController();
  const clock:ReplyRenderClock={now:()=>time,visible:()=>visible,requestFrame:cb=>{const id=++serial;raf.set(id,cb);return id;},cancelFrame:id=>raf.delete(id),onVisibilityChange:cb=>{listeners.add(cb);return()=>{listeners.delete(cb);};}};
  const lease={authenticated:true,signal:abort.signal,isCurrent:(candidate:ReplyRenderBinding)=>current&&candidate.taskId===binding.taskId&&candidate.replyId===binding.replyId&&candidate.generation===binding.generation};
  function frame(ms=16){time+=ms;const batch=[...raf.entries()];for(const [id,cb] of batch)if(raf.delete(id))cb();}
  return {clock,lease,raf,listeners,abort,advance:(ms:number)=>{time+=ms;},frame,setVisible:(value:boolean)=>{visible=value;for(const cb of listeners)cb();},setCurrent:(value:boolean)=>{current=value;},start:()=>beginVerifiedReplyRender({binding,clock,lease,liveVerified:true,enabled:true})!};
}
const mounted=()=>true;
test("reply probe is opt-in, live verified, authenticated, valid and exact identity-bound",()=>{
  const f=fixture();const args={binding,clock:f.clock,lease:f.lease,liveVerified:true,enabled:true};
  assert.equal(beginVerifiedReplyRender({...args,enabled:false}),null);
  assert.equal(beginVerifiedReplyRender({...args,liveVerified:false}),null);
  assert.equal(beginVerifiedReplyRender({...args,lease:{...f.lease,authenticated:false}}),null);
  assert.equal(beginVerifiedReplyRender({...args,binding:{...binding,taskId:"private user text"}}),null);
  assert.equal(beginVerifiedReplyRender({...args,binding:{...binding,generation:4}}),null);
  assert.equal(f.listeners.size,0);assert.equal(f.raf.size,0);
});
test("first verified DOM commit, two RAF approximation, and React actualDuration remain separate",()=>{
  const f=fixture(),probe=f.start();f.advance(12);
  probe.markProfiler("mount",8,14,112);
  probe.markReplyDomCommit(()=>false);assert.equal(probe.snapshot().length,1);
  probe.markReplyDomCommit(mounted);probe.markReplyDomCommit(mounted);
  assert.deepEqual(probe.snapshot(),[
    {...binding,kind:"profiler-render-commit",phase:"mount",actualDurationMs:8,baseDurationMs:14,receiptToCommitClockMs:12},
    {...binding,kind:"reply-dom-commit",receiptToDomMs:12,visibilityInterrupted:0},
  ]);
  f.frame();assert.equal(probe.snapshot().length,2);f.frame();
  assert.deepEqual(probe.snapshot().at(-1),{...binding,kind:"reply-two-raf-approx",receiptToApproxMs:44,domToApproxMs:32});
  probe.dispose();assert.equal(f.listeners.size,0);assert.deepEqual(probe.snapshot(),[]);
});
test("hidden intervals invalidate RAF estimates even if visible before the next callback",()=>{
  const f=fixture(),probe=f.start();f.advance(3);probe.markReplyDomCommit(mounted);f.frame();f.setVisible(false);f.setVisible(true);f.frame();
  assert.equal(probe.snapshot().length,1);assert.equal(f.raf.size,0);
  f.setVisible(false);const token=probe.beginInteraction("local")!;f.advance(10);f.setVisible(true);probe.markInteractionDomCommit(token,mounted);f.frame();f.frame();
  assert.deepEqual(probe.snapshot().at(-1),{...binding,kind:"interaction-dom-commit",interaction:"local",ordinal:1,eventToDomMs:10,visibilityInterrupted:1});probe.dispose();
});
test("local interactions measure only accepted result commit, superseded and unmounted callbacks cannot claim frames",()=>{
  const f=fixture(),probe=f.start();probe.markReplyDomCommit(mounted);f.frame();f.frame();
  const stale=probe.beginInteraction("local")!;f.advance(2);const token=probe.beginInteraction("local")!;
  probe.markInteractionDomCommit(stale,mounted);f.advance(7);probe.markInteractionDomCommit(token,mounted);f.frame();f.frame();
  assert.deepEqual(probe.snapshot().slice(-2),[
    {...binding,kind:"interaction-dom-commit",interaction:"local",ordinal:2,eventToDomMs:7,visibilityInterrupted:0},
    {...binding,kind:"interaction-two-raf-approx",interaction:"local",ordinal:2,eventToApproxMs:39,domToApproxMs:32},
  ]);
  let alive=true;const other=probe.beginInteraction("local")!;probe.markInteractionDomCommit(other,()=>alive);f.frame();alive=false;f.frame();assert.equal(probe.snapshot().at(-1)?.kind,"interaction-dom-commit");
  const superseded=probe.beginInteraction("local")!;probe.markInteractionDomCommit(superseded,mounted);assert.equal(f.raf.size,1);probe.beginInteraction("local");assert.equal(f.raf.size,0);probe.dispose();
});
test("Host dispatch wait is not client rendering; spinner and unverified/late result are not successful commit",()=>{
  const f=fixture(),probe=f.start();probe.markReplyDomCommit(mounted);f.frame();f.frame();
  const token=probe.beginInteraction("host")!;f.advance(3);probe.markHostDispatched(token);probe.markInteractionDomCommit(token,mounted);
  assert.equal(probe.snapshot().length,2);f.advance(120);probe.markHostReceipt(token);f.advance(5);probe.markInteractionDomCommit(token,mounted);f.frame();f.frame();
  assert.deepEqual(probe.snapshot().slice(-2),[
    {...binding,kind:"interaction-dom-commit",interaction:"host",ordinal:1,eventToDomMs:128,visibilityInterrupted:0,eventToDispatchMs:3,dispatchToHostReceiptMs:120,hostReceiptToDomMs:5},
    {...binding,kind:"interaction-two-raf-approx",interaction:"host",ordinal:1,eventToApproxMs:160,domToApproxMs:32,hostReceiptToApproxMs:37},
  ]);
  const unresolved=probe.beginInteraction("host")!;probe.markHostDispatched(unresolved);probe.cancelInteraction(unresolved);probe.markHostReceipt(unresolved);probe.markInteractionDomCommit(unresolved,mounted);assert.equal(probe.snapshot().length,4);probe.dispose();
});
test("owner/reply identity change and auth abort clear pending frames and existing private diagnostic records",()=>{
  const f=fixture(),probe=f.start();probe.markReplyDomCommit(mounted);assert.equal(f.raf.size,1);f.setCurrent(false);f.frame();assert.equal(f.raf.size,0);assert.deepEqual(probe.snapshot(),[]);assert.equal(f.listeners.size,0);
  const g=fixture(),second=g.start();second.markReplyDomCommit(mounted);g.abort.abort();assert.equal(g.raf.size,0);assert.deepEqual(second.snapshot(),[]);assert.equal(g.listeners.size,0);
});
test("records bounded, malformed Profiler times rejected; only approved IDs/enums/numbers leave local snapshot",()=>{
  const f=fixture(),probe=f.start();probe.markReplyDomCommit(mounted);f.frame();f.frame();const before=probe.snapshot().length;
  for(const invalid of [NaN,Infinity,-1])probe.markProfiler("mount",invalid,10,132);probe.markProfiler("update",3,5,13000);
  assert.equal(probe.snapshot().length,before);
  for(let i=0;i<200;i++)probe.markProfiler("update",2,4,132);
  const rows=probe.snapshot();assert.equal(rows.length,48);assert.ok(rows.every(row=>row.kind==="profiler-render-commit"&&row.generation===3));
  assert.ok(rows.every(row=>Object.keys(row).every(key=>["kind","phase","taskId","replyId","generation","actualDurationMs","baseDurationMs","receiptToCommitClockMs"].includes(key))));
  probe.dispose();
});


test("unavailable browser scheduling or stale ref does not break the real UI or create a paint receipt",()=>{
  const f=fixture();const probe=beginVerifiedReplyRender({binding,lease:f.lease,clock:{...f.clock,requestFrame:()=>{throw Error("scheduler disabled");}},liveVerified:true,enabled:true})!;
  assert.doesNotThrow(()=>probe.markReplyDomCommit(()=>{throw Error("stale node");}));assert.equal(probe.snapshot().length,0);
  assert.doesNotThrow(()=>probe.markReplyDomCommit(mounted));assert.equal(probe.snapshot().length,1);assert.equal(probe.snapshot()[0]?.kind,"reply-dom-commit");probe.dispose();
  const missing=beginVerifiedReplyRender({binding,lease:f.lease,clock:{...f.clock,now:()=>{throw Error("clock unavailable");}},liveVerified:true,enabled:true});assert.equal(missing,null);
});
