import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { careerRuntimeBinding, FreeChatTaskSchema } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";
import { parseFreeChatWire } from "../src/kernel/free-chat.js";
import { preparePartialReplyDocument, stripTrailingPresentationFragment } from "../src/kernel/ordered-reply.js";

const a={kind:"timeline",items:[{period:"1",title:"Start"}]};
const b={kind:"timeline",items:[{period:"2",title:"End"}]};
const wire=(order:unknown)=>({kind:"reply",content:"A B",blocks:[a,b],documentOrder:order});
test("ordered prose may surround approved blocks; duplicates, missing and out-of-bounds references fail",()=>{
  const order=[{kind:"text",text:"A"},{kind:"block",index:1},{kind:"text",text:"B"},{kind:"block",index:0}];
  assert.deepEqual((parseFreeChatWire(wire(order)) as {documentOrder:unknown}).documentOrder,order);
  for(const bad of [order.slice(0,-1),[...order,{kind:"block",index:0}],order.map(part=>part.index===0?{kind:"block",index:2}:part)])assert.throws(()=>parseFreeChatWire(wire(bad)));
});
test("an invalid middle block does not drop or rebind surviving verified siblings, and never repairs actions",()=>{
 const broken={kind:"reply",content:"Summary",blocks:[a,{kind:"unknown"},b],documentOrder:[{kind:"block",index:2},{kind:"text",text:"Summary"},{kind:"block",index:1},{kind:"block",index:0}]};
 const result=preparePartialReplyDocument(broken);
 assert.deepEqual(result?.rejected,[1]); assert.deepEqual(result?.wire.blocks,[a,b]);
 assert.deepEqual(result?.wire.documentOrder,[{kind:"block",index:1},{kind:"text",text:"Summary"},{kind:"block",index:0}]);
 assert.equal(preparePartialReplyDocument({...broken,actions:[{type:"foo"}]}),undefined);
});
test("only exhausted, action-free invalid output can degrade to meaningful prose; raw protocol never does",()=>{
 const failed={kind:"reply",content:"The totals are unverified; review the input.",blocks:[{kind:"unknown"}]};
 assert.equal(preparePartialReplyDocument(failed),undefined);
 assert.deepEqual(preparePartialReplyDocument(failed,{allowTextOnly:true})?.rejected,[0]);
 assert.equal(preparePartialReplyDocument({...failed,content:'{"kind":"chart"}'},{allowTextOnly:true}),undefined);
});
test("remove only a demonstrably unfinished presentation envelope, not requested source code",()=>{
 const prose="Here is the chart.\n\n```json\n[{";
 assert.equal(stripTrailingPresentationFragment(prose,"展示柱状图"),"Here is the chart.");
 assert.equal(stripTrailingPresentationFragment(prose,"展示柱状图及 JSON 源码"),prose);
 assert.equal(stripTrailingPresentationFragment("Example\n```json\n{\"x\":1}\n```","展示柱状图"),"Example\n```json\n{\"x\":1}\n```");
});

for (const withSibling of [true, false]) {
  test(withSibling ? "kernel: partial UI plus verified sibling persists after restart without any redispatch"
    : "kernel: a single unusable component preserves prose after bounded repair; restart never retries it", async () => {
    const flags = ["BETTERME_DIRECT_FREE_CHAT", "BETTERME_NATIVE_CHAT_MESSAGES"] as const;
    const old = flags.map(k => process.env[k]);
    const directory = await mkdtemp(path.join(os.tmpdir(), "bm-ordered-reply-"));
    const ownerId = "partial-contract-fixture";
    const kernel = new AgentTaskKernel({ownerId, directory});
    const content = "A costs less than B.";
    const blocks = withSibling ? [a, {kind:"unknown"}] : [{kind:"unknown"}];
    const order = [{kind:"text",text:content}, ...blocks.map((_,i)=>({kind:"block",index:i}))];
    let calls = 0;
    const server = createServer(async (req,res) => {
      for await (const chunk of req) { void chunk; }
      calls++;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({id:"reply-fixture",object:"chat.completion",model:"fixture",choices:[{
        index:0,finish_reason:"stop",message:{role:"assistant",content:JSON.stringify({kind:"reply",content,blocks,documentOrder:order})}
      }]}));
    });
    try {
      for (const key of flags) process.env[key]="1";
      server.listen(0,"127.0.0.1");
      await once(server,"listening");
      const addr=server.address(); assert.ok(addr&&typeof addr==="object");
      const cfg={kind:"model" as const,modelSettings:{provider:"openai-compatible" as const,model:"fixture",apiKey:"synthetic",baseUrl:`http://127.0.0.1:${addr.port}/v1`}};
      const access={session:"partial-contract",valid:async()=>true};
      const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"ordered-test",objective:"Compare fictional costs",idempotencyKey:"partial-test",consent:true,runtimeBinding:careerRuntimeBinding(cfg),conversation:{messages:[{id:"u1",role:"user",content:"Compare A and B; A costs 33 and B costs 44."}]}},access));
      const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:async()=>{}});
      const runtime=await resolve(cfg,access,task,async()=>{});
      await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
      let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      for(let i=0;i<500 && done.status==="running";i++) {
        await new Promise(r=>setTimeout(r,20)); done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      }
      assert.equal(done.status,"awaiting_answer",done.error);
      const expectedFailure={kind:"partial",rejected:[withSibling?1:0]};
      assert.deepEqual(done.reply?.documentFailure,expectedFailure);
      assert.equal(done.reply?.content,content);
      assert.equal(done.reply?.meta?.completeness,"partial");
      assert.deepEqual(done.reply?.blocks??[],withSibling?[a]:[]);
      assert.deepEqual(done.reply?.documentOrder,order.slice(0,-1));
      assert.equal(calls,withSibling?1:3);
      await kernel.close();
      const reopened=new AgentTaskKernel({ownerId,directory});
      try {
        const recovered=FreeChatTaskSchema.parse(await reopened.readTask(task.id));
        assert.equal(recovered.reply?.id,done.reply?.id);
        assert.equal(recovered.reply?.content,content);
        assert.deepEqual(recovered.reply?.blocks??[],withSibling?[a]:[]);
        assert.deepEqual(recovered.reply?.documentOrder,order.slice(0,-1));
        assert.deepEqual(recovered.reply?.documentFailure,expectedFailure);
        assert.equal(recovered.reply?.meta?.completeness,"partial");
        assert.deepEqual(recovered.conversation.messages.at(-1)?.documentFailure,expectedFailure);
        assert.equal(calls,withSibling?1:3);
      } finally { await reopened.close(); }
    } finally {
      for (const [i,key] of flags.entries()) {
        if(old[i]===undefined) delete process.env[key]; else process.env[key]=old[i];
      }
      try { await kernel.close(); } finally {
        if(server.listening) await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
        await rm(directory,{recursive:true,force:true});
      }
    }
  });
}
