import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { careerRuntimeBinding, FreeChatTaskSchema } from "@better-me/agent-contracts";
import { DeliveryStepSchema } from "../src/kernel/chat-delivery.js";
import { AgentTaskKernel } from "../src/kernel/service.js";

const intent = {
  operation: "对话交互", action: "text", skills: ["grill-me"], question: "",
  count: 0, languages: [], layout: "without_headings", topics: [], criteria: [],
};
const mismatch = {
  ...intent, operation: "直接交付", count: 3, topics: [{ title: "开场", form: "text" }],
};
const plan = { kind: "plan_delivery", count: 3, languages: ["en"], criteria: ["开场", "口语", "写作"] };
const lines = ["I work on test automation.", "Describe a test failure aloud.", "Write an incident report."];
const draft = { items: lines.map(en => ({ content: { en } })) };
const review = { outcome: "delivered", checks: lines.map(quote => ({ met: true, quote })) };

async function exercise(t: TestContext, responses: unknown[], maxModelCalls = 12, content = "帮我准备英文开场和英语口语、写作练习。") {
  const directory = await mkdtemp(join(tmpdir(), "bm-chat-delivery-transition-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const access = { session: "synthetic", valid: async () => true };
  const runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
    provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:11434/v1",
  } });
  const task = FreeChatTaskSchema.parse(await kernel.createTask({
    kind: "free_chat", workspaceKey: "synthetic-workspace", objective: "练习面试沟通",
    runtimeBinding, consent: true, idempotencyKey: "synthetic-transition",
    budget: { maxModelCalls, maxToolCalls: 1, maxActiveMs: 60_000 },
    conversation: {
      messages: [{ id: "user-1", role: "user", uiMode: "auto", content }],
      context: { resumeSummary: { headline: "测试工程师", skills: ["测试自动化"] } },
    },
  }, access));
  const stages: string[] = [];
  await kernel.run(task.id, "start", {
    expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding, consent: true,
  }, {
    supportsChatPlanning: true, runtimeFingerprint: "synthetic-local", readLocalChatWindow: async () => 65536,
    reasoner: async (_prompt, _signal, _phase, _images, _source, contract) => {
      stages.push(contract?.assess ? "plan" : contract?.delivery ? DeliveryStepSchema.parse(contract.delivery).phase : "chat");
      return JSON.stringify(responses.shift() ?? {});
    },
  }, access);
  for (let i = 0; i < 300; i++) {
    const result = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    if (result.status !== "running") return { result, stages };
    await delay(10);
  }
  throw new Error("Synthetic chat did not settle");
}

test("an accepted third-call delivery plan can draft and verify inside the five-call ceiling", async t => {
  const { result, stages } = await exercise(t, [mismatch, intent, plan, draft, review]);
  assert.ok(result.events.some(event => event.detail.includes("delivery_topic_count_mismatch")));
  assert.ok(result.events.some(event => event.detail.includes("Loaded conversation guidance: grill-me")));
  assert.ok(result.events.some(event => event.detail.includes("Recorded delivery criteria for this turn: 3")));
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.deepEqual(stages, ["plan", "plan", "chat", "draft", "review"]);
  assert.equal(result.reply?.content, lines.join("\n\n"));
  assert.equal(result.usage.modelCalls, 5);
  assert.equal(result.usage.toolCalls, 0);
});

test("a rejected third-call plan still stops at the ordinary three-call ceiling", async t => {
  const { result, stages } = await exercise(t, [mismatch, intent, { ...plan, topics: mismatch.topics }, plan]);
  assert.deepEqual(stages, ["plan", "plan", "chat"]);
  assert.equal(result.error, "decision_repair_exhausted");
  assert.equal(result.reply, undefined);
});

test("a counted request still requires a complete draft after a late promise", async t => {
  const request = { ...intent, count: 3, languages: ["en"], criteria: plan.criteria };
  const { result, stages } = await exercise(t, [mismatch, request, { kind: "reply", content: "我会准备练习。" }, draft, review]);
  assert.deepEqual(stages, ["plan", "plan", "chat", "draft", "review"]);
  assert.equal(result.reply?.content, lines.join("\n\n"));
});

test("a third-call card requires review even outside a language task", async t => {
  const label = "核对测试范围";
  const card = { type: "next_steps", title: "发布准备", items: [{ id: "s1", label, prompt: "核对变更对应的用例" }] };
  const { result, stages } = await exercise(t, [
    mismatch, { ...intent, criteria: ["说明下一步"] }, { kind: "reply", content: "先核对范围。", actions: [card] },
    { outcome: "delivered", checks: [{ met: true, quote: label }] },
  ], 12, "发布前应该先做什么？");
  assert.deepEqual(stages, ["plan", "plan", "chat", "review"]);
  assert.equal(result.reply?.actions?.[0]?.type, "next_steps");
});

test("a late transition never resets the five-call ceiling or mislabels an accepted draft as invalid", async t => {
  const { result, stages } = await exercise(t, [mismatch, intent, plan, { items: [] }, draft, review]);
  assert.deepEqual(stages, ["plan", "plan", "chat", "draft", "draft"]);
  assert.equal(result.error, "decision_repair_exhausted");
  assert.equal(result.reply, undefined);
  assert.equal(result.events.filter(event => event.detail.includes("Rejected conversational output:")).length, 2);
});

test("the shared budget can stop verification without publishing unchecked content", async t => {
  const { result, stages } = await exercise(t, [mismatch, intent, plan, draft, review], 4);
  assert.deepEqual(stages, ["plan", "plan", "chat", "draft"]);
  assert.equal(result.error, "model_call_budget");
  assert.equal(result.reply, undefined);
});
