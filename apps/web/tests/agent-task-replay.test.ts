import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FreeChatTaskSchema } from "@better-me/agent-contracts";
import { MemorySaver } from "../../agent-host/tests/fixtures/checkpointer";
import { createAgentServer } from "../../agent-host/src/server";
import { registerTestIdentity } from "../../agent-host/tests/fixtures/identity";
import { completeMetadataText, metadataPromptRequest, metadataResult } from "../../agent-host/tests/fixtures/jd-intake";
import { activatePrincipal } from "../src/lib/identity";
import { createFreeChatTaskClient } from "../src/services/free-chat-task-client";
import { createJdIntakeTaskClient } from "../src/services/jd-intake-task-client";
import { agentReplayPlan, replayAgentTask } from "../src/services/agent-task-replay";

test("historical chat nodes branch at the selected input, keep root usage and continue independently over HTTP", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-replay-"));
  const prompts: string[] = [];
  const token = "synthetic-replay";
  const server = createAgentServer({
    host: "127.0.0.1", port: 0, authToken: token, allowedOrigins: [], runtimeDefinitions: [],
    identityDirectory: path.join(directory, "identity"), runsDirectory: path.join(directory, "runs"),
    understandingDirectory: path.join(directory, "understanding"), checkpointer: new MemorySaver() as never,
    careerTaskReasoner: async () => async (prompt, _signal, phase) => {
      prompts.push(prompt);
      if (phase === "jd_intake") return JSON.stringify(metadataResult(metadataPromptRequest(prompt).text));
      return { text: JSON.stringify({ kind: "reply", content: "合成回答 " + prompts.length }), finishReason: "stop" };
    },
  });
  t.after(async () => {
    activatePrincipal(undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = "http://127.0.0.1:" + address.port;
  const identity = await registerTestIdentity(baseUrl, token, "synthetic-replay-owner");
  activatePrincipal(identity.principal);
  const fetcher: typeof fetch = (url, init) => {
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(identity.headers)) headers.set(key, value);
    headers.set("Authorization", "Bearer " + token);
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl, fetch: fetcher, pollMs: 5 };
  const client = createFreeChatTaskClient(options);
  const runtime = { kind: "model" as const, modelSettings: { provider: "ollama" as const, model: "synthetic", baseUrl: "http://127.0.0.1:1/v1" } };
  const rootScopeKey = "replay-root";
  const request = { workspaceKey: "companion:replay-root", rootScopeKey, runtime };
  const user = { id: "original-user", role: "user" as const, content: "第一轮合成输入" };
  const first = await client.send({ ...request, messages: [user] });
  const reply = { ...first, meta: undefined };
  const second = await client.send({ ...request, messages: [user, reply, { id: "next", role: "user", content: "第二轮私有内容" }] });
  const task = await client.get(second.meta!.taskId!);
  const eventSequence = task.events.find(row => row.kind === "model")!.sequence;
  assert.equal(agentReplayPlan(task, eventSequence).turn, 1);
  const input = { task, rootScopeKey, eventSequence, idempotencyKey: "restore-first-turn", mode: "restore" as const };
  const restored = FreeChatTaskSchema.parse(await replayAgentTask(input, options));
  assert.equal(restored.parentTaskId, task.id);
  assert.equal(restored.rootTaskId, task.id);
  assert.equal(restored.status, "awaiting_answer");
  assert.deepEqual(restored.conversation.messages, task.conversation.messages.slice(0, 2));
  assert.equal(prompts.length, 2);
  assert.equal((await client.find(task.workspaceKey, user.id))?.id, task.id);
  const replay = { ...input, mode: "rerun" as const, runtime, idempotencyKey: "rerun-first-turn" };
  const branch = FreeChatTaskSchema.parse(await replayAgentTask(replay, options));
  assert.equal(branch.reply?.content, "合成回答 3");
  assert.equal(branch.rootLedger?.usage.modelCalls, 3);
  assert.equal(branch.usage.modelCalls, 1);
  assert.doesNotMatch(prompts.at(-1)!, /第二轮私有内容|合成回答 1/);
  assert.equal((await replayAgentTask(replay, options)).id, branch.id);
  assert.equal(prompts.length, 3);
  await assert.rejects(replayAgentTask({ ...replay, eventSequence: task.events.at(-1)!.sequence }, options), /幂等|409/);
  await assert.rejects(replayAgentTask({ ...replay, rootScopeKey: "other" }, options), /另一工作区/);
  assert.equal((await client.get(task.id)).conversation.messages.length, 4);
  const mapped = { ...first, meta: { ...first.meta!, taskId: restored.id,
    providerLabel: first.meta!.providerLabel ?? "Agent Host", observedAt: first.meta!.observedAt ?? restored.updatedAt } };
  const continuation = await client.send({ ...request, messages: [user, mapped, { id: "follow", role: "user", content: "从分支继续" }] });
  assert.equal(continuation.meta?.taskId, restored.id);
  assert.doesNotMatch(prompts.at(-1)!, /第二轮私有内容/);
  const changed = await client.get(restored.id);
  assert.equal(changed.rootLedger?.usage.modelCalls, 4);
  assert.equal((await client.get(task.id)).revision, task.revision);
  const intake = createJdIntakeTaskClient(options);
  const intakeParams = { ...request, workspaceKey: "intake:replay", consent: true as const,
    request: { mode: "metadata" as const, text: completeMetadataText } };
  const initial = await intake.generate(intakeParams);
  const specialist = { task: initial, eventSequence: initial.events.find(row => row.kind === "model")!.sequence,
    rootScopeKey, runtime, idempotencyKey: "replay-job-import", mode: "rerun" as const };
  const fresh = await replayAgentTask(specialist, options);
  assert.equal(fresh.kind, "jd_intake");
  assert.equal(fresh.parentTaskId, initial.id);
  assert.equal(fresh.rootTaskId, task.id);
  assert.equal(fresh.rootLedger?.usage.modelCalls, 6);
  assert.deepEqual(fresh.result, initial.result);
  assert.equal((await intake.generate(intakeParams)).id, initial.id, "replay does not shadow a business operation's recovery key");
  assert.equal(prompts.length, 6);
  const latest = await client.send({ ...request, allowContextUpdate: true, context: { resumeSummary: { headline: "新版授权" } },
    messages: [...task.conversation.messages.map(message => ({ ...message, meta: undefined })), { id: "third", role: "user", content: "新的共享资料" }] });
  const updated = await client.get(latest.meta!.taskId!);
  assert.equal(agentReplayPlan(updated, eventSequence).canRerun, false);
  await assert.rejects(replayAgentTask({ ...replay, task: updated }, options), /共享资料已变更/);
  const rejected = await fetcher(baseUrl + "/api/v1/agent/tasks/" + updated.id + "/replay-node", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ eventSequence, mode: "rerun", expectedRevision: updated.revision,
      sourceFingerprint: updated.sourceFingerprint, rootScopeKey, idempotencyKey: "denied-after-change", consent: true }),
  });
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).error, "replay_node_unavailable");
  assert.equal(prompts.length, 7);
});
