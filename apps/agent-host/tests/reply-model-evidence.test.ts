import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { careerRuntimeBinding, FreeChatTaskSchema } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";

test("a model selection, the actual transport and its protocol evidence remain distinct on a stored reply", async t => {
  const directory = await mkdtemp(join(tmpdir(), "bm-provider-evidence-"));
  const kernel = new AgentTaskKernel({ directory, ownerId: "synthetic" });
  const lease = { session: "fixture", valid: async () => true };
  const hub = new TaskExecutionStreamHub();
  const resolve = createCareerTaskRuntimeResolver({
    nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: async () => {}, executionStreams: hub,
  });
  const model = "selected-cloud";
  const config = { kind: "model" as const, modelSettings: {
    provider: "openai-compatible" as const, model, baseUrl: "http://127.0.0.1:45321/v1", apiKey: "fixture",
  }};
  const binding = careerRuntimeBinding(config);
  let first: string | undefined, last: string | undefined, calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    assert.equal(JSON.parse(String(init?.body)).model, model);
    calls++;
    const frame = (name: string | undefined, content: string, end: boolean) => "data: " + JSON.stringify({
      model: name, choices: [{ index: 0, delta: { content }, finish_reason: end ? "stop" : null }],
    }) + "\n\n";
    return new Response(frame(first, "Hello from the exercise.", false) + frame(last, "", true) + "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } });
  });
  try {
    for (const [a, b, evidence] of [
      [model, model, "matched"], ["resolved-alias", "resolved-alias", "different"],
      [model, "resolved-alias", "conflicting"], [undefined, undefined, "not_reported"],
      ["https://private.invalid/account", model, "invalid"],
    ] as const) {
      first = a;
      last = b;
      const prompt = "用一句话问好。";
      const task = FreeChatTaskSchema.parse(await kernel.createTask({
        kind: "free_chat", workspaceKey: "synthetic", idempotencyKey: "evidence-" + evidence, consent: true,
        objective: prompt, runtimeBinding: binding, budget: { maxModelCalls: 1, maxToolCalls: 1, maxActiveMs: 60_000 },
        conversation: { messages: [{ id: "u", role: "user", content: prompt, uiMode: "auto" }] },
      }, lease));
      hub.prepareTurn(task.id, 1, task);
      const runtime = await resolve(config, lease, task, async () => {});
      const before = calls;
      await kernel.run(task.id, "start", {
        expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding: binding, consent: true,
      }, runtime, lease);
      assert.ok(await kernel.waitForIdle(60_000));
      const done = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      assert.equal(calls - before, 1);
      assert.equal(done.status, "awaiting_answer", done.error);
      assert.equal(done.reply?.content, "Hello from the exercise.");
      assert.equal(done.reply?.meta?.provider, "openai-compatible");
      assert.equal(done.reply?.meta?.model, model);
      assert.equal(done.reply?.meta?.modelReport, evidence);
      assert.doesNotMatch(JSON.stringify(done.reply), /resolved-alias|private\.invalid/);
      await runtime.release?.();
    }
  } finally {
    resolve.close();
    hub.close();
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});
