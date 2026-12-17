import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  GROWTH_PRACTICE_RUNTIME, GROWTH_PRACTICE_SOURCE_ID, GROWTH_PRACTICE_STARTER_SOURCE, GrowthPracticeTaskSchema,
  careerRuntimeBinding, type FreeChatTask, type FreeChatTaskCreate, type GrowthPracticeTask,
} from "@better-me/agent-contracts";
import { AgentTaskKernel, type CareerTaskRuntime } from "../src/kernel/service.js";

const access = { session: "synthetic-admission", valid: async () => true };
const runtimeBinding = careerRuntimeBinding({ kind: "native", runtimeId: "codex" });
const runtimeFingerprint = "synthetic-admission-runtime";
const reply = JSON.stringify({ kind: "reply", content: "合成测试已完成。" });
const capacity = { code: "root_task_capacity", status: 422 };
const input = (key: string, parentTaskId?: string): FreeChatTaskCreate => ({
  kind: "free_chat", workspaceKey: key, objective: "验证合成任务并发", parentTaskId,
  runtimeBinding, consent: true, idempotencyKey: `synthetic-admission-${key}`,
  conversation: { messages: [{ id: "u1", role: "user", content: "只参与测试。" }] },
});
const command = (task: FreeChatTask) => ({
  expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding, consent: true as const,
});

async function fixture(t: TestContext) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-admission-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  const gates = Array.from({ length: 17 }, () => Promise.withResolvers<string>());
  let calls = 0;
  let releases = 0;
  t.after(async () => {
    gates.forEach(gate => gate.resolve(reply));
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  });
  const root = await kernel.createTask(input("root"), access);
  const children = await Promise.all(gates.map((_, i) => kernel.createTask(input(`child-${i}`, root.id), access)));
  assert.ok(children.every(child => child.status === "ready" && child.rootTaskId === root.id));
  const start = (child: FreeChatTask, i: number) => kernel.run(child.id, "start", command(child), {
    runtimeFingerprint,
    // An already dispatched provider may ignore AbortSignal and reply late.
    reasoner: async () => { calls++; return gates[i]!.promise; },
    release: () => releases++,
  }, access);
  async function settled(id: string) {
    for (let i = 0; i < 300; i++) {
      const task = await kernel.readTask(id);
      assert.equal(task.kind, "free_chat");
      if (task.status !== "running") return task;
      await delay(5);
    }
    throw Error("synthetic chat did not settle");
  }
  async function waitForCalls(n: number) {
    for (let i = 0; i < 500 && calls < n; i++) await delay(10);
    assert.equal(calls, n);
  }
  return { kernel, root, children, gates, start, settled, waitForCalls, releases: () => releases };
}

test("only 16 of 17 ready siblings may dispatch; denial costs nothing and leaves other roots independent", async t => {
  const { kernel, root, children, gates, start, settled, waitForCalls, releases } = await fixture(t);
  const attempts = await Promise.allSettled(children.map(start));
  const admitted = attempts.filter(result => result.status === "fulfilled").length;
  await waitForCalls(admitted);
  assert.equal(admitted, 16);
  const rejected = attempts.findIndex(result => result.status === "rejected");
  const denial = attempts[rejected]!;
  assert.equal(denial.status, "rejected");
  assert.equal(denial.reason.code, capacity.code);
  assert.equal(denial.reason.status, capacity.status);
  const extra = children[rejected]!;
  const unchanged = await settled(extra.id);
  assert.equal(unchanged.status, "ready");
  assert.equal(unchanged.revision, extra.revision);
  assert.equal(unchanged.usage.modelCalls, 0);
  assert.equal((await kernel.readTask(root.id)).rootLedger!.usage.modelCalls, 16);
  assert.equal(releases(), 1);
  const other = await kernel.createTask(input("other-root"), access);
  await kernel.run(other.id, "start", command(other), { runtimeFingerprint, reasoner: async () => reply }, access);
  assert.equal((await settled(other.id)).status, "awaiting_answer");
  const first = attempts.findIndex(result => result.status === "fulfilled");
  gates[first]!.resolve(reply);
  assert.equal((await settled(children[first]!.id)).status, "awaiting_answer");
  await start(extra, rejected);
  await waitForCalls(17);
});

test("answer and resume share the limit, including cancelled generations still executing", async t => {
  const { kernel, root, children, gates, start, settled, waitForCalls } = await fixture(t);
  const runtime: CareerTaskRuntime = { runtimeFingerprint, reasoner: async () => reply };
  await kernel.run(root.id, "start", command(root), runtime, access);
  const waiting = await settled(root.id);
  assert.equal(waiting.status, "awaiting_answer");
  const answer = () => kernel.run(root.id, "answer", {
    ...command(waiting), message: { id: "u2", role: "user", content: "继续。" },
  }, runtime, access);
  await Promise.all(children.slice(0, 16).map(start));
  await waitForCalls(16);
  await assert.rejects(answer(), capacity);
  assert.equal((await settled(root.id)).conversation.messages.length, waiting.conversation.messages.length);
  const first = children[0]!;
  await kernel.cancelActive(first.id);
  const paused = await settled(first.id);
  assert.equal(paused.status, "paused");
  const resume = () => kernel.run(first.id, "resume", command(paused), {
    runtimeFingerprint, reasoner: async () => gates[16]!.promise,
  }, access);
  await assert.rejects(resume(), capacity);
  assert.equal((await settled(first.id)).revision, paused.revision);
  gates[1]!.resolve(reply);
  await settled(children[1]!.id);
  await resume();
  await assert.rejects(answer(), capacity, "the old attempt and the new generation each use one slot");
  gates[0]!.resolve(reply);
  // Let the old executor discard its late output before admitting another turn.
  for (let i = 0; ; i++) {
    try { await answer(); break; }
    catch (error) {
      if (i >= 50 || !(error instanceof Error) || error.message !== capacity.code) throw error;
      await delay(5);
    }
  }
  assert.equal((await settled(root.id)).status, "awaiting_answer");
  assert.equal((await kernel.readTask(first.id)).status, "running", "late output cannot settle the replacement");
});


test("the explicit QuickJS verification step must acquire another slot before consuming a saved lookup", async t => {
  const { kernel, root, children, gates, start, settled, waitForCalls, releases } = await fixture(t);
  const sourceText = "检查点保存已完成的查找。恢复时读取已保存的结果。";
  const practice = (key: string) => kernel.createTask({
    kind: "growth_practice", workspaceKey: key, objective: "验证合成练习并发", parentTaskId: root.id,
    request: {
      sourceId: GROWTH_PRACTICE_SOURCE_ID,
      sourceText,
      sourceHash: createHash("sha256").update(sourceText).digest("hex"),
      sourceCode: GROWTH_PRACTICE_STARTER_SOURCE,
      answer: "读取检查点。",
      explanation: "保存过的结果不重复查找。",
    },
    runtimeBinding: GROWTH_PRACTICE_RUNTIME, consent: true, idempotencyKey: `synthetic-admission-${key}`,
  }, access);
  const step = (task: GrowthPracticeTask) => kernel.stepGrowthPractice(task.id, {
    expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, consent: true,
  }, access);
  const ready = await practice("ready-practice");
  const prepared = await step(await practice("prepared-practice"));
  assert.equal(prepared.status, "awaiting_review");
  assert.equal(prepared.practice.phase, "lookup_saved");
  assert.equal(prepared.usage.toolCalls, 2);
  await kernel.budget(root.id, root.revision, { ...root.budget, maxModelCalls: 16 }, access);
  await Promise.all(children.slice(0, 16).map(start));
  await waitForCalls(16);
  await assert.rejects(step(ready), capacity);
  await assert.rejects(step(prepared), capacity);
  const unchanged = GrowthPracticeTaskSchema.parse(await kernel.readTask(prepared.id));
  assert.equal(unchanged.revision, prepared.revision);
  assert.equal(unchanged.status, prepared.status);
  assert.deepEqual(unchanged.usage, prepared.usage);
  assert.deepEqual(unchanged.practice, prepared.practice);
  gates[0]!.resolve(reply);
  await settled(children[0]!.id);
  for (let i = 0; i < 200 && releases() < 1; i++) await delay(5);
  assert.equal(releases(), 1);
  const verified = await step(prepared);
  assert.equal(verified.status, "completed");
  assert.equal(verified.usage.modelCalls, 0);
  assert.equal(verified.practice.checkpoint?.lookupCalls, 1);
  assert.equal(verified.practice.verification?.passed, 4);
});
