import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { canContinueStoppedFreeChat, careerRuntimeBinding, FreeChatTaskSchema } from "@better-me/agent-contracts";
import { AgentTaskKernel, type CareerTaskRuntime } from "../src/kernel/service.js";

test("a rejected adaptive turn accepts a revised question on the same task without replaying the bad output", async t => {
  const directory = await mkdtemp(join(tmpdir(), "bm-adaptive-continue-"));
  const kernel = new AgentTaskKernel({ ownerId: "fixture", directory });
  t.after(async () => {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  });
  const access = { session: "synthetic", valid: async () => true };
  const runtimeBinding = careerRuntimeBinding({
    kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:1/v1" },
  });
  const first = { id: "first", role: "user", content: "帮我准备英文自我介绍和口语训练", adaptiveUi: true, uiMode: "auto" } as const;
  const revised = { ...first, id: "revised", content: "先练习用英语介绍我的项目贡献" };
  const task = FreeChatTaskSchema.parse(await kernel.createTask({
    kind: "free_chat", workspaceKey: "fixture", objective: first.content, consent: true, idempotencyKey: "fixture-continue",
    runtimeBinding, conversation: { messages: [first], context: { resumeSummary: { headline: "Software engineer" } } },
  }, access));
  const rejected = "I saved your draft.";
  const accepted = "I build software for test automation.";
  const prompts: string[] = [];
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "fixture", supportsChatPlanning: true, directFreeChatFastPath: true, readLocalChatWindow: async () => 8192,
    reasoner: async (prompt, _signal, _phase, _images, _context, contract) => {
      assert.equal(contract?.adaptive, true);
      prompts.push(prompt);
      return JSON.stringify({ blocks: prompts.length === 1
        ? [{ type: "text", text: rejected }] : [{ type: "speech", lang: "en-US", text: accepted }] });
    },
  };
  const command = { runtimeBinding, expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, consent: true } as const;
  await kernel.run(task.id, "start", command, runtime, access);
  assert.equal(await kernel.waitForIdle(), true);
  const failed = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "invalid_plain_chat_reply");
  assert.equal(failed.reply, undefined);
  assert.equal(failed.usage.modelCalls, 1);
  assert.equal(prompts.length, 1);
  assert.equal(canContinueStoppedFreeChat(failed), true);
  assert.equal(canContinueStoppedFreeChat({ ...failed, responseContract: "resume_replacement_v1" }), false);
  assert.equal(canContinueStoppedFreeChat({ ...failed, error: "invalid_free_chat_reply" }), false);
  assert.equal(canContinueStoppedFreeChat({ ...failed, conversation: { messages: [{ ...first, adaptiveUi: undefined }] } }), false);
  assert.equal(canContinueStoppedFreeChat({ ...failed, conversation: { messages: [first, { ...revised, role: "assistant" }] } }), false);

  await kernel.run(task.id, "answer", { ...command, expectedRevision: failed.revision, message: revised }, runtime, access);
  assert.equal(await kernel.waitForIdle(), true);
  const completed = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  assert.equal(completed.status, "awaiting_answer", completed.error);
  assert.equal(completed.reply?.meta?.taskId, failed.id);
  assert.equal(completed.reply?.content, accepted);
  assert.equal(completed.usage.modelCalls, 2);
  assert.equal(completed.usage.toolCalls, 0);
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1]!.includes(revised.content));
  assert.ok(!prompts[1]!.includes(rejected));
  assert.deepEqual(completed.conversation.messages.map(m => m.content), [first.content, revised.content, accepted]);
});
