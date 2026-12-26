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
import { isExplicitSourceFreeReply } from "../src/kernel/presentation-coverage.js";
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
test("only explicitly admitted, action-free invalid output can degrade to meaningful prose; raw protocol never does",()=>{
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

const optionalCases = [
  { title: "partial UI plus verified sibling persists after restart without any redispatch", withSibling: true, invalid: {kind:"unknown"}, request: "Compare A and B; A costs 33 and B costs 44." },
  { title: "a single unusable optional component preserves prose immediately; restart never retries it", withSibling: false, invalid: {kind:"unknown"}, request: "Compare A and B; A costs 33 and B costs 44." },
  { title: "source-free text comparison does not spend a model call repairing optional declarative UI", withSibling: false, invalid: {kind:"composition",root:"root",nodes:[{kind:"stack",id:"root",children:["button"]},{kind:"localButton",id:"button",label:"Reset",updates:[]}]}, request: "Compare A and B in words; A costs 33 and B costs 44. Use only this fictional data. Do not read files, access the web, or invoke tools." },
];
for (const {title,withSibling,invalid,request} of optionalCases) {
  test("kernel: "+title, async () => {
    const flags = ["BETTERME_DIRECT_FREE_CHAT", "BETTERME_NATIVE_CHAT_MESSAGES"] as const;
    const old = flags.map(k => process.env[k]);
    const directory = await mkdtemp(path.join(os.tmpdir(), "bm-ordered-reply-"));
    const ownerId = "partial-contract-fixture";
    const kernel = new AgentTaskKernel({ownerId, directory});
    const content = "A costs less than B.";
    const blocks = withSibling ? [a, invalid] : [invalid];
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
      const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"ordered-test",objective:"Compare fictional costs",idempotencyKey:"partial-test",consent:true,runtimeBinding:careerRuntimeBinding(cfg),conversation:{messages:[{id:"u1",role:"user",content:request}]}},access));
      if(invalid.kind==="composition")assert.equal(isExplicitSourceFreeReply(task),true);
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
      assert.equal(calls,1);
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
        assert.equal(calls,1);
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

test("kernel never discards delivered prose or a closed content-only JSX fence behind a text-only order",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"bm-text-order-loss-"));
  const kernel=new AgentTaskKernel({directory,ownerId:"synthetic-text-order"});
  const access={session:"synthetic-text-order",valid:async()=>true};
  const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
  const request="Give me a fictional handoff message and two questions. Do not use external sources.";
  async function execute(id:string,request:string,wire:unknown){
    const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fictional",idempotencyKey:id,consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content:request}]}},access));
    let calls=0;
    await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},{
      runtimeFingerprint:"synthetic-text-order",supportsChatPlanning:true,reasoner:async()=>{calls++;return {text:JSON.stringify(wire),finishReason:"stop"};},
    },access);
    let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
    assert.equal(calls,1);assert.equal(done.usage.toolCalls,0);
    return done;
  }
  const full="## Handoff\nThe task is queued, not assigned.\n\n1. Which stage is it in?\n2. Is a worker assigned?";
  const jsx=["Explore the example.","```bm-ui","const [n, setN] = useState(1);","return <Stack><Scene viewBox=\"0 0 100 40\" label=\"Position\"><circle cx={n * 12} cy={20} r={5} fill=\"#1278af\" /></Scene><Text text={String(n)}/><Button label=\"Next\" onClick={() => setN(n === 6 ? 1 : n + 1)}/></Stack>;","```"].join("\n");
  try{
    const ordinary=await execute("prose-summary",request,{kind:"reply",content:full,documentOrder:[{kind:"text",text:"The exercise above."}]});
    assert.equal(ordinary.status,"awaiting_answer",ordinary.error);
    assert.ok(ordinary.reply?.content.includes(full),"all original prose must survive");
    assert.ok(ordinary.reply?.content.includes("The exercise above."),"disjoint ordered prose must not be lost either");
    assert.equal(ordinary.reply?.documentOrder,undefined,"do not retain an order that hides the complete Markdown document");
    assert.equal(ordinary.reply?.meta?.completeness,"complete");
    const orderedFull=await execute("long-order",request,{kind:"reply",content:"## Handoff",documentOrder:[{kind:"text",text:full}]});
    assert.equal(orderedFull.reply?.content,full,"preserve additional ordered prose, not just the content summary");
    const surface=await execute("jsx-summary","Create an interactive diagram in this answer. Do not use external sources.",{kind:"reply",content:jsx,documentOrder:[{kind:"text",text:"Interaction above."}]});
    assert.equal(surface.status,"awaiting_answer",surface.error);
    assert.ok(surface.reply?.content.includes(jsx),"accepted JSX must remain in published content");
    assert.equal(surface.reply?.documentOrder,undefined,"content-only JSX should reach the ordinary Markdown renderer");
    assert.equal(surface.reply?.meta?.completeness,"complete");
    const missing=await execute("explicit-missing","Create an interactive diagram in this answer. Do not use external sources.",{kind:"reply",content:"The interaction is ready.",documentOrder:[{kind:"text",text:"Done."}]});
    assert.notEqual(missing.reply?.meta?.completeness,"complete");
    const mixed=await execute("conflicting-layout",request,{kind:"reply",content:jsx,blocks:[a],documentOrder:[{kind:"text",text:"Interaction above."},{kind:"block",index:0}]});
    assert.notEqual(mixed.reply?.meta?.completeness,"complete","a competing order must not silently hide an accepted JSX fence");
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});
