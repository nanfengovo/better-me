import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { FreeChatTaskCreateSchema, FreeChatTaskSchema } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";

const binding = { id: "native:search-comparison-test", label: "Synthetic", location: "local" as const };
const access = { session: "isolated-comparison-contract", valid: async () => true };
const request = FreeChatTaskCreateSchema.parse({
  kind: "free_chat", workspaceKey: "isolated-direction", rootScopeKey: "isolated-root", objective: "Generate a QA comparison",
  responseContract: "job_search_comparison_v1", runtimeBinding: binding, consent: true, idempotencyKey: "comparison-schema-fixture",
  conversation: { messages: [{ id: "comparison-1", role: "user", content: "Synthetic instruction without real candidate rows." }] },
});

test("the one-shot comparison model protocol only grants a standalone text instruction", () => {
  assert.equal(FreeChatTaskCreateSchema.safeParse({ ...request, conversation: { ...request.conversation, context: { currentJob: { title: "fixture" } } } }).success, false);
  assert.equal(FreeChatTaskCreateSchema.safeParse({ ...request, conversation: { messages: [...request.conversation.messages, { role: "user", id: "2", content: "extra" }] } }).success, false);
  assert.equal(careerTaskProtocol("free_chat").schema.safeParse({ kind: "reply", content: "unchanged" }).success, true);
});

for (const accept of [true, false]) test("comparison " + (accept ? "accepts the isolated source object in one call" : "rejects a prose reply without redispatch"), async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "comparison-model-contract-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-comparison", directory: folder });
  const output = accept ? JSON.stringify({ source: "rows => ({rows: rows.map(row => ({id:row.id,evidence:[]}))})" })
    : JSON.stringify({ kind: "reply", content: "Sorting complete" });
  try {
    let task = await kernel.createTask(request, access);
    const runtime = { runtimeFingerprint: "synthetic-comparison", reasoner: async (text: string, _signal: AbortSignal, phase: Parameters<typeof careerTaskProtocol>[0]) => {
      assert.equal(phase, "job_search_comparison"); assert.equal(text, request.conversation.messages[0]!.content);
      const protocol = careerTaskProtocol(phase);
      assert.equal(protocol.name, "job_search_comparison"); assert.deepEqual(protocol.jsonSchema?.required, ["source"]);
      return output;
    } };
    await kernel.run(task.id, "start", { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding: binding, consent: true }, runtime, access);
    for (let i = 0; i < 300; i++) {
      task = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      if (task.status !== "running") break;
      await delay(10);
    }
    assert.equal(task.kind, "free_chat");
    if (task.kind !== "free_chat") throw Error("wrong task");
    assert.equal(task.usage.modelCalls, 1); assert.equal(task.usage.toolCalls, 0);
    assert.equal(task.rootScopeKey, request.rootScopeKey);
    if (!accept) {
      assert.equal(task.error, "invalid_job_search_comparison"); assert.equal(task.reply, undefined); return;
    }
    assert.equal(task.reply?.content, output);
    await assert.rejects(kernel.run(task.id, "answer", { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding: binding,
      consent: true, message: { id: "2", role: "user", content: "append a job description" } }, runtime, access), /task_kind_not_supported/);
  } finally { await kernel.close(); await rm(folder, { recursive: true, force: true }); }
});
