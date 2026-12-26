import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { careerRuntimeBinding, freeChatAgUiProjection, FreeChatReplyDecisionSchema, FreeChatTaskSchema } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { shouldUseDirectFreeChat } from "../src/kernel/conversation-preparation.js";
import { freeChatMaterial, parseFreeChatWire, verifyReplyDocumentScope } from "../src/kernel/free-chat.js";
import { decideChatStep } from "../src/kernel/chat-decision.js";
import { intentInstructions, resumeIntentInstructions } from "../src/kernel/chat-delivery.js";
import { buildNativeFreeChatMessages } from "../src/kernel/native-chat-messages.js";
import { presentationReplyGuidance } from "../src/kernel/reply-document-acceptance.js";
import { careerTaskProtocol, PlainChatReplySchema } from "../src/kernel/model-protocol.js";
import { createCareerTaskRuntimeResolver, directFreeChatEnabled, nativeChatMessagesEnabled } from "../src/tasks/runtime.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";

const block = { kind: "comparison" as const, title: "Synthetic comparison", columns: [{ key: "cost", label: "Cost" }], rows: [{ label: "Synthetic A", values: { cost: 33 } }, { label: "Synthetic B", values: { cost: 44 } }] };
const reply = { kind: "reply" as const, content: "A costs less.", blocks: [block] };

test("declarative blocks are optional, bounded and do not widen the permitted action contract", () => {
  assert.deepEqual(parseFreeChatWire(reply), reply);
  assert.ok(PlainChatReplySchema.safeParse(reply).success);
  assert.ok(PlainChatReplySchema.safeParse({ kind: "reply", content: "plain" }).success);
  assert.equal(PlainChatReplySchema.safeParse({ ...reply, actions: [] }).success, false);
  assert.equal(FreeChatReplyDecisionSchema.safeParse({ ...reply, blocks: [{ ...block, script: "alert(1)" }] }).success, false);
  assert.equal(FreeChatReplyDecisionSchema.safeParse({ ...reply, blocks: Array(7).fill(block) }).success, false);
  assert.throws(() => parseFreeChatWire(JSON.parse('{"kind":"reply","content":"answer","blocks":[{"kind":"comparison","columns":[{"key":"constructor","label":"C"}],"rows":[{"label":"R","values":{"__proto__": "unsafe"}}]}]}')));
  assert.throws(() => parseFreeChatWire({ ...reply, blocks: [{ ...block, rows: Array(64).fill({ label: "A", values: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`col${i}`, "x".repeat(240)])) }) }] }));
  assert.ok(careerTaskProtocol("free_chat").schema.safeParse(reply).success);
  assert.equal(directFreeChatEnabled("local", undefined), true);
  assert.equal(directFreeChatEnabled("local", "0"), false);
  assert.equal(directFreeChatEnabled("cloud", undefined), false);
  assert.equal(directFreeChatEnabled("cloud", "1"), true);
  assert.equal(nativeChatMessagesEnabled("local", undefined, true), true);
  assert.equal(nativeChatMessagesEnabled("local", undefined, false), false);
  assert.equal(nativeChatMessagesEnabled("local", "0", true), false);
  assert.equal(nativeChatMessagesEnabled("cloud", undefined, true), false);
  assert.equal(nativeChatMessagesEnabled("cloud", "1", false), true);
});

test("loopback model returns a native structured reply, Host persists it, and next model history is redacted", async () => {
  const prevFast = process.env.BETTERME_DIRECT_FREE_CHAT;
  const prevNative = process.env.BETTERME_NATIVE_CHAT_MESSAGES;
  process.env.BETTERME_DIRECT_FREE_CHAT = "1";
  process.env.BETTERME_NATIVE_CHAT_MESSAGES = "1";
  const dir = await mkdtemp(path.join(os.tmpdir(), "bm-structured-ui-"));
  const kernel = new AgentTaskKernel({ ownerId: "fixture-owner", directory: dir });
  let requests = 0;
  const bodies: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests++;
    bodies.push(body);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ id: "structured-fixture", object: "chat.completion", model: "fixture", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ ...reply, blocks: [{ ...block, blockId: "model-owned" }] }) } }] }));
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const cfg = { kind: "model" as const, modelSettings: { provider: "openai-compatible" as const, model: "fixture", apiKey: "synthetic", baseUrl: `http://127.0.0.1:${addr.port}/v1` } };
    const access = { session: "structured-fixture", valid: async () => true };
    const task = FreeChatTaskSchema.parse(await kernel.createTask({ kind: "free_chat", workspaceKey: "structured", objective: "Compare synthetic costs", idempotencyKey: "structured-fixture-1", consent: true, runtimeBinding: careerRuntimeBinding(cfg), conversation: { messages: [{ id: "u1", role: "user", content: "Compare A and B; A costs 33 and B costs 44." }] } }, access));
    const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: async () => {} });
    const runtime = await resolve(cfg, access, task, async () => {});
    await kernel.run(task.id, "start", { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding: task.runtimeBinding, consent: true }, runtime, access);
    let done = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    for (let i = 0; i < 300 && done.status === "running"; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
      done = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    }
    assert.equal(done.status, "awaiting_answer", done.error);
    assert.equal(requests, 1);
    const variant = (content: string) => ({ ...task, conversation: { messages: [{ id: "variant", role: "user" as const, content }] } });
    const examples = variant("Give me three suggestions");
    assert.equal(shouldUseDirectFreeChat(examples, examples.conversation.messages[0], undefined), false);
    const counted = variant("给我三条建议");
    assert.equal(shouldUseDirectFreeChat(counted, counted.conversation.messages[0], undefined), false);
    const two = variant("Compare two offers using a chart");
    assert.equal(shouldUseDirectFreeChat(two, two.conversation.messages[0], undefined), true);
    const withJob = { ...two, conversation: { ...two.conversation, context: { currentJob: { title: "Synthetic" } } } };
    assert.equal(shouldUseDirectFreeChat(withJob, withJob.conversation.messages[0], undefined), false);
    const evidenceTask = { ...done, conversation: { ...done.conversation, messages: [{ id: "chart-u", role: "user" as const, content: "画我的技能雷达图", requestedAction: "visual_artifact" as const }] } };
    assert.throws(() => verifyReplyDocumentScope(evidenceTask, reply), /reply_document_evidence_chart_requires_artifact/);
    assert.doesNotThrow(() => verifyReplyDocumentScope(done, reply));
    assert.match(bodies[0]!, /blocks/);
    for (const guidance of [intentInstructions, resumeIntentInstructions]) {
      assert.match(guidance, /ReplyDocument/);
      assert.match(guidance, /action=text、count=0/);
      assert.match(guidance, /个人简历证据统计图仍用 visual_artifact/);
    }
    const classified = decideChatStep(task, { operation: "对话交互", action: "text", skills: [], count: 0, languages: ["en"], criteria: [], topics: [], layout: "literal", question: "" }, { loaded: [], canLoad: false });
    assert.equal(classified.next?.kind, "chat_conversation");
    assert.equal(classified.next?.kind === "chat_conversation" && classified.next.action, undefined);
    assert.deepEqual(done.reply?.blocks, [block]);
    assert.deepEqual(done.conversation.messages.at(-1)?.blocks, [block]);
    const receipt = freeChatAgUiProjection(done).presentation;
    assert.deepEqual(receipt, { version: 1, phase: "committed", replyId: done.reply!.id, documentRevision: done.turn,
      sequence: done.events.at(-1)!.sequence, blockCount: 1, manifest: receipt?.manifest });
    assert.equal(receipt?.manifest?.blocks.length, 1);
    assert.match(receipt!.manifest!.documentDigest, /^[a-f0-9]{64}$/);
    assert.equal(freeChatAgUiProjection({...done, reply:{...done.reply!,content:"different document"}}).presentation, undefined);
    assert.equal(freeChatAgUiProjection({...done, conversation:{...done.conversation,messages:[...done.conversation.messages,done.reply!]}}).presentation, undefined);
    assert.doesNotMatch(JSON.stringify(receipt), /Synthetic|costs|model-owned/);
    assert.equal(freeChatAgUiProjection({ ...done, status: "running" }).presentation, undefined);
    const partial = { ...done.reply!, blocks: undefined, documentFailure: { kind: "partial" as const, rejected: [0] } };
    const partialTask = { ...done, reply: partial, conversation: { ...done.conversation, messages: [...done.conversation.messages.slice(0, -1), partial] } };
    const partialReceipt=freeChatAgUiProjection(partialTask).presentation;
    assert.deepEqual(partialReceipt, { ...receipt, blockCount: 0, partial: true, manifest:partialReceipt?.manifest });
    assert.deepEqual(partialReceipt?.manifest?.blocks, []);
    assert.notEqual(partialReceipt?.manifest?.documentDigest,receipt?.manifest?.documentDigest);
    const nextTask = { ...done, turn: 2, conversation: { ...done.conversation, messages: [...done.conversation.messages, { id: "u2", role: "user" as const, content: "hello" }] } };
    assert.doesNotMatch(JSON.stringify(freeChatMaterial(nextTask).conversation), /Synthetic comparison/);
    assert.match(JSON.stringify(freeChatMaterial(nextTask).conversation), /A costs less/);
    assert.doesNotMatch(JSON.stringify(buildNativeFreeChatMessages({ task: nextTask })), /Synthetic comparison/);
    await kernel.close();
    const reopened = new AgentTaskKernel({ ownerId: "fixture-owner", directory: dir });
    try {
      const recovered = FreeChatTaskSchema.parse(await reopened.readTask(task.id));
      assert.deepEqual(recovered.reply?.blocks, [block]);
      assert.deepEqual(freeChatAgUiProjection(recovered).presentation, receipt);
      assert.equal(requests, 1, "reading a recovered presentation never redispatches a model");
    }
    finally { await reopened.close(); }
  } finally {
    if (prevFast === undefined) delete process.env.BETTERME_DIRECT_FREE_CHAT; else process.env.BETTERME_DIRECT_FREE_CHAT = prevFast;
    if (prevNative === undefined) delete process.env.BETTERME_NATIVE_CHAT_MESSAGES; else process.env.BETTERME_NATIVE_CHAT_MESSAGES = prevNative;
    await kernel.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("measured 4K and 8K local runners default to native direct replies without relaxing generation budgets", async () => {
  const prevFast = process.env.BETTERME_DIRECT_FREE_CHAT;
  const prevNative = process.env.BETTERME_NATIVE_CHAT_MESSAGES;
  delete process.env.BETTERME_DIRECT_FREE_CHAT;
  delete process.env.BETTERME_NATIVE_CHAT_MESSAGES;
  const dir = await mkdtemp(path.join(os.tmpdir(), "bm-structured-local-default-"));
  const kernel = new AgentTaskKernel({ ownerId: "fixture-owner", directory: dir });
  let runnerWindow = 4096;
  let generated: unknown=reply;
  const wires: Array<{ messages: Array<{ role: string; content: string }>; format: { properties: Record<string, unknown> }; options: Record<string, number>; shift: boolean; truncate: boolean; think: boolean }> = [];
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/ps") {
      res.end(JSON.stringify({ models: runnerWindow ? [{ name: "synthetic-local", context_length: runnerWindow }] : [] }));
      return;
    }
    if (req.url !== "/api/chat") { res.writeHead(404).end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    wires.push(JSON.parse(body));
    res.end(JSON.stringify({ done: true, done_reason: "stop", message: { content: JSON.stringify(generated) }, prompt_eval_count: 600, eval_count: 70 }));
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const cfg = { kind: "model" as const, modelSettings: { provider: "ollama" as const, model: "synthetic-local", apiKey: "", baseUrl: `http://127.0.0.1:${addr.port}/v1` } };
    const access = { session: "structured-default", valid: async () => true };
    const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: async () => {} });
    for (const window of [4096, 8192]) {
      runnerWindow = window;
      const task = FreeChatTaskSchema.parse(await kernel.createTask({ kind: "free_chat", workspaceKey: `default-${window}`, objective: "Compare synthetic costs", idempotencyKey: `structured-default-${window}`, consent: true, runtimeBinding: careerRuntimeBinding(cfg), conversation: { messages: [{ id: "u1", role: "user", content: "Compare A and B; A costs 33 and B costs 44." }] } }, access));
      const before = wires.length;
      const runtime = await resolve(cfg, access, task, async () => {});
      await kernel.run(task.id, "start", { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding: task.runtimeBinding, consent: true }, runtime, access);
      let done = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      for (let i = 0; i < 300 && done.status === "running"; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        done = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      }
      assert.equal(done.status, "awaiting_answer", done.error);
      assert.equal(wires.length - before, 1, "measured local default must dispatch once");
      const wire = wires.at(-1)!;
      assert.deepEqual(wire.options, { temperature: 0, num_ctx: window, num_predict: 768 });
      assert.equal(wire.shift, false);
      assert.equal(wire.truncate, false);
      assert.equal(wire.think, false);
      assert.equal(wire.format.properties.operation, undefined);
      assert.ok(wire.format.properties.blocks);
      assert.deepEqual(wire.messages.map(m => m.role), ["system", "user", "user"]);
      assert.match(wire.messages[0]?.content ?? "", /ReplyDocument|bm-ui/);
      assert.deepEqual(done.reply?.blocks, [block]);
      assert.equal(done.usage.modelCalls, 1);
      assert.equal(done.reply?.meta?.runTrace?.contextBudget?.windowTokens, window);
    }
    const sim={kind:"simulation",steps:8,assumptions:"Fictional model.",inputs:[{id:"x",label:"increment",min:1,max:5,defaultValue:2}],state:[{id:"s",initial:"3",next:"s+x"}],metrics:[{id:"m",label:"Total",formula:"s"}],scene:[{id:"r",kind:"rect",x:1,y:20,width:"s",height:10}]};
    generated={kind:"reply",content:"Displays the fictional accumulation.",blocks:[sim]};
    for(const available of [0,1024]) {
      runnerWindow=available;
      const text="生成一个可播放的交互模拟：虚构计数器初始3，每轮增加2，可调1至5，共8轮。";
      const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"cold-"+available,objective:"Fictional simulator",idempotencyKey:"cold-simulation-"+available,consent:true,runtimeBinding:careerRuntimeBinding(cfg),conversation:{messages:[{id:"u1",role:"user",content:text}]}},access));
      if(available===0){
        const counted:string[]=[];
        const tooLarge=buildNativeFreeChatMessages({task,presentation:"simulation",windowTokens:4096,count(text){counted.push(text);return text.includes(presentationReplyGuidance("simulation"))?2200:256;}});
        assert.equal(tooLarge,undefined,"all profiles must reject a full prompt over 2304 input tokens");
        assert.ok(counted.some(s=>s.includes(presentationReplyGuidance("simulation"))&&s.includes('put "kind" first')&&s.includes("Host-selected presentation")));
      }
      const before=wires.length;const runtime=await resolve(cfg,access,task,async()=>{});
      await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
      let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      for(let i=0;i<400&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
      if(available===0){
        assert.equal(done.status,"awaiting_answer",done.error);assert.equal(wires.length-before,1);
        const wire=wires[before]!;assert.deepEqual(wire.options,{temperature:0,num_ctx:4096,num_predict:1536});assert.ok(wire.format.properties.blocks);assert.equal(wire.format.properties.operation,undefined);
        assert.match(wire.messages[0]!.content,/simulation/i);assert.equal(wire.truncate,false);assert.equal(wire.shift,false);
        assert.deepEqual(wire.messages.map(m=>m.role),["system","user","user"]);
        assert.equal(done.reply?.blocks?.[0]?.kind,"simulation");
      }else{
        assert.ok(wires.slice(before).every(w=>!(w.format.properties.blocks && !w.format.properties.operation && w.messages[0]?.content.includes("Host-selected presentation schema"))),"no narrow projection into a 1K context");
      }
    }
  } finally {
    if (prevFast === undefined) delete process.env.BETTERME_DIRECT_FREE_CHAT; else process.env.BETTERME_DIRECT_FREE_CHAT = prevFast;
    if (prevNative === undefined) delete process.env.BETTERME_NATIVE_CHAT_MESSAGES; else process.env.BETTERME_NATIVE_CHAT_MESSAGES = prevNative;
    await kernel.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
