import assert from "node:assert/strict";
import test from "node:test";
import {CompanionRecoverySchema} from "../src/lib/advisor-recovery";
import {createLiveReplyRender,attachLiveReplyRender,replyRenderForMessage} from "../src/lib/reply-render-binding";
import type {ReplyRenderClock} from "../src/lib/reply-render-perf";
const taskId="ct_"+"a".repeat(32),replyId="msg_"+"b".repeat(28);
const fixture=()=>{
  let now=5; const ctrl=new AbortController(); let current="7:fictional-owner";
  let id=0;const pending=new Map<number,()=>void>();
  const clock:ReplyRenderClock={now:()=>now,visible:()=>true,requestFrame:cb=>{pending.set(++id,cb);return id;},cancelFrame:i=>{pending.delete(i);},onVisibilityChange:()=>()=>{}};
  const probe=createLiveReplyRender({taskId,replyId},{ownerId:"fictional-owner",signal:ctrl.signal,assert:()=>{if(ctrl.signal.aborted)throw Error("stale");}},current,()=>current,clock)!;
  const message={id:replyId,role:"assistant",meta:{taskId,source:"agent-host",status:"ready"}};
  return {probe,message,ctrl,changeGeneration:()=>{current="8:other";},tick:(ms:number)=>{now+=ms;const jobs=[...pending.values()];pending.clear();jobs.forEach(cb=>cb());}};
};
test("actual recovery Zod clone retains only an explicit current live attachment",()=>{
 const f=fixture();
 const outgoing={...f.message,role:"assistant" as const,content:"fictional",meta:{...f.message.meta,provider:"custom",providerLabel:"Test",model:"fictional",observedAt:"2026-12-24T00:00:00Z"}};
 // The exact schema used by useWorkspaceRecovery.parseRecoveryIncrementally.
 const parsed=CompanionRecoverySchema.shape.messages.parse([outgoing])[0]!;
 assert.notEqual(parsed,outgoing);
 const scope="test-thread";
 const controller=new AbortController();
 assert.equal(attachLiveReplyRender({...outgoing,meta:{...outgoing.meta,taskId:"ct_"+"c".repeat(32)}},f.probe,scope,controller.signal),undefined);
 const attachment=attachLiveReplyRender(outgoing,f.probe,scope,controller.signal);
 assert.ok(attachment);
 assert.equal(replyRenderForMessage(parsed,attachment,scope,true),f.probe);
 assert.equal(replyRenderForMessage(parsed,undefined,scope,true),undefined); // restored/history, no capability
 assert.equal(replyRenderForMessage(parsed,attachment,scope,false),undefined); // recovery or inactive
 assert.equal(replyRenderForMessage(parsed,attachment,"other-thread",true),undefined);
 assert.equal(replyRenderForMessage({...parsed,id:"msg_"+"c".repeat(28)},attachment,scope,true),undefined);
 controller.abort();
 assert.equal(replyRenderForMessage(parsed,attachment,scope,true),undefined);
 assert.equal(attachLiveReplyRender(parsed,f.probe,scope,controller.signal),undefined);
});
test("same-account reauthentication or different generation clears samples",()=>{
 const f=fixture();const attachment=attachLiveReplyRender(f.message,f.probe,"scope",f.ctrl.signal);
 f.tick(10);f.probe.markReplyDomCommit(()=>true);assert.equal(f.probe.snapshot().length,1);
 f.changeGeneration();f.tick(16);f.tick(16);assert.deepEqual(f.probe.snapshot(),[]);
 assert.equal(replyRenderForMessage(f.message,attachment,"scope",true),undefined);
});
test("identity abort clears even already collected samples",()=>{
 const f=fixture();f.tick(10);f.probe.markReplyDomCommit(()=>true);f.tick(16);f.tick(16);
 assert.equal(f.probe.snapshot().length,2);f.ctrl.abort();assert.deepEqual(f.probe.snapshot(),[]);
});
