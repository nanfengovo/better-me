import assert from "node:assert/strict";
import test from "node:test";
import { buildCompanionTaskGuidance } from "../src/lib/agent-guidance";
import { describeTaskIssue } from "../src/services/agent-task-transport";
import { createFreeChatTaskClient, FreeChatTaskError } from "../src/services/free-chat-task-client";
import { chatHost } from "./fixtures/free-chat-host";

const code = "invalid_plain_chat_reply";

test("a single rejected reply offers editing in the same chat without a blind resend", () => {
  const error = new Error("Agent stopped", { cause: new FreeChatTaskError("Rejected", code, "task-one") });
  const zh = buildCompanionTaskGuidance(error, text => text);
  assert.ok(zh);
  assert.equal(zh.taskId, "task-one");
  assert.equal(zh.code, code);
  assert.match(zh.detail, /未自动重试/);
  assert.match(zh.detail, /修改.*原对话/);
  assert.ok(zh.actions.includes("sync_task"));
  assert.ok(!zh.actions.some(action => action === "resume_task" || action === "retry_send"));
  const english = (_zh: string, en: string) => en;
  const en = buildCompanionTaskGuidance(new Error(code), english);
  assert.ok(en);
  assert.equal(en.code, code);
  assert.equal(en.detail, describeTaskIssue(code, english));
  assert.match(en.detail, /edit.*same conversation/i);
  assert.ok(!en.actions.includes("sync_task"));
});

test("a failed first turn can be read again and revised on the original Web task", async t => {
  let calls = 0;
  const host = await chatHost(t, async (_prompt, _signal, _phase, _images, _context, contract) => {
    assert.equal(contract?.adaptive, true);
    calls++;
    return calls === 1 ? "Malformed reply" : JSON.stringify({ blocks: [{ type: "text", text: "周长等于四条边长之和。" }] });
  });
  // The shared in-process fixture has no provider. Advertise the same
  // capabilities as a local runner while leaving the Web and Host paths intact.
  const run = host.kernel.run.bind(host.kernel);
  t.mock.method(host.kernel, "run", (...args: Parameters<typeof run>) => {
    args[3] = { ...args[3], supportsChatPlanning: true, directFreeChatFastPath: true, readLocalChatWindow: async () => 8192 };
    return run(...args);
  });
  const client = createFreeChatTaskClient({ fetch: host.fetch, pollMs: 1 });
  const params = {
    workspaceKey: "advisor:fixture-continue",
    runtime: { kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:1/v1" } },
  } as const;
  const first = { id: "first", role: "user", content: "帮我理解长方形周长", adaptiveUi: true, uiMode: "auto" } as const;
  await assert.rejects(client.send({ ...params, messages: [first] }), error =>
    error instanceof FreeChatTaskError && error.code === code && error.message === describeTaskIssue(code));
  const failed = await host.task();
  const saved = { ...first, hostTaskId: failed.id };
  await assert.rejects(client.send({ ...params, messages: [saved] }), { code, taskId: failed.id });
  assert.equal(calls, 1);

  const revised = { ...first, id: "revised", content: "先讲清楚周长是什么意思" };
  const reply = await client.send({ ...params, messages: [saved, revised] });
  assert.equal(reply.meta?.taskId, failed.id);
  assert.equal(reply.content, "周长等于四条边长之和。");
  assert.equal(calls, 2);
  assert.equal((await host.task()).usage.modelCalls, 2);
  const requests = host.requests.filter(r => r.body).map(r => r.path);
  const path = "/api/v1/agent/tasks";
  assert.deepEqual(requests, [path, path + "/" + failed.id + "/start", path + "/" + failed.id + "/answer"]);
});
