import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  careerRuntimeBinding, FREE_CHAT_DEFAULT_BUDGET, taskAgUiInterruptId, type FreeChatTask,
} from "@better-me/agent-contracts";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";
import { createCareerTaskHandler } from "../src/tasks/http.js";
import type { CareerTaskService } from "../src/tasks/service.js";
import { ModelUsageMeter } from "../src/tasks/usage-meter.js";

const id = "ct_" + "a".repeat(32);
const lease = { session: "synthetic", valid: async () => true };

function capture() {
  const lines: string[] = [];
  const done = Promise.withResolvers<void>();
  const res = Object.assign(new EventEmitter(), {
    writableEnded: false, statusCode: 0,
    setHeader() {},
    writeHead(status: number) { this.statusCode = status; },
    write(text: string) { lines.push(text); return true; },
    end() { this.writableEnded = true; done.resolve(); },
  }) as unknown as ServerResponse;
  return { res, done: done.promise, text: () => lines.join("") };
}

test("one managed SSE turn survives several model calls and rejects old completions", () => {
  const hub = new TaskExecutionStreamHub();
  hub.prepareTurn(id, 2);
  const first = capture();
  hub.attachSse({ taskId: id, taskRunning: true, afterSeq: 0, session: lease.session, res: first.res, isValidLease: lease.valid });
  for (let i = 0; i < 3; i++) {
    const log = hub.beginTurn(id);
    log.phase("thinking");
    log.phase("drafting");
    log.complete();
    assert.equal(first.res.writableEnded, false);
  }
  const late = hub.beginTurn(id);
  hub.finishTurn({ id, revision: 6, status: "paused" });
  assert.equal(first.res.writableEnded, true);
  const firstTurn = hub.replay(id);
  assert.equal(firstTurn.events.filter(e => e.type === "model_finished").length, 3);
  assert.equal(firstTurn.events.at(-1)?.type, "error");
  assert.deepEqual(first.text().match(/"seq":\d+/g), firstTurn.events.map(event => '"seq":' + event.seq));
  hub.prepareTurn(id, 7);
  late.thoughtDelta("late");
  late.complete();
  hub.finishTurn({ id, revision: 6, status: "failed" });
  assert.deepEqual(hub.replay(id), { settled: false, latestSeq: firstTurn.latestSeq, events: [] });
  const active = hub.beginTurn(id);
  active.thoughtDelta("private fragment");
  active.thoughtDelta("private continuation");
  assert.deepEqual(hub.replay(id).events.map(event => event.type), ["phase"]);
  // Only public receipts can move the cursor past the replay window.
  for (let n = 0; n < 300; n++) active.phase("drafting", String(n));
  const replay = capture();
  hub.attachSse({ taskId: id, taskRunning: true, afterSeq: firstTurn.latestSeq, session: lease.session, res: replay.res, isValidLease: lease.valid });
  assert.match(replay.text(), /event: history_reset/);
  assert.doesNotMatch(replay.text(), /private fragment|private continuation/);
  assert.equal(hub.replay(id).events.length, 256);
  active.complete();
  hub.finishTurn({ id, revision: 8, status: "awaiting_answer" });
  hub.finishTurn({ id, revision: 9, status: "revoked" });
  assert.equal(replay.res.writableEnded, true);
  assert.equal(hub.replay(id).events.filter(e => e.type === "completed").length, 1);
  hub.close();
});

for (const endpoint of ["ag-ui", "stream"] as const) {
  for (const scenario of ["capacity", "disconnect", "error", "terminal"] as const) {
    test("task stream reservation " + endpoint + " " + scenario, async t => {
      const hub = new TaskExecutionStreamHub();
      const streams = new Set(Array.from({ length: 15 }, () => capture().res));
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      const first = capture(), other = capture();
      t.after(() => { release.resolve(); first.res.emit("close"); other.res.emit("close"); hub.close(); });
      let reads = 0, waits = 0;
      const service = {
        [endpoint === "ag-ui" ? "readForObservation" : "readTask"]: async () => {
          if (++reads === 1) {
            entered.resolve();
            await release.promise;
          }
          if (scenario === "error") throw new Error("synthetic read failure");
          return { id, kind: "jd_intake", status: scenario === "terminal" ? "completed" : "running",
            events: [], revision: 1, usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 } };
        },
        waitForCommit: async (_id: string, _after: number, signal: AbortSignal) => {
          waits++;
          await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
        },
      };
      const handle = createCareerTaskHandler({
        service: service as unknown as CareerTaskService, ownerId: "synthetic", executionStreams: hub,
        getOwnerStreams: () => streams, readBody: async () => null,
        sendJson: (res, status, data) => { res.writeHead(status); res.write(JSON.stringify(data)); res.end(); },
        resolveReasoner: async () => { throw new Error("unexpected dispatch"); },
      });
      const request = (res: ServerResponse, op: string) => {
        const url = "/api/v1/agent/tasks/" + id + "/" + op;
        return handle({ method: "GET", headers: {}, url } as IncomingMessage, res, url, lease);
      };
      const pending = request(first.res, endpoint);
      await entered.promise;
      if (scenario === "capacity") {
        await request(other.res, endpoint === "ag-ui" ? "stream" : "ag-ui");
        assert.equal(other.res.statusCode, 429);
        assert.match(other.text(), /execution_stream_limit/);
        assert.equal(reads, 1);
      } else if (scenario === "disconnect") {
        first.res.destroyed = true;
        first.res.emit("close");
        assert.equal(streams.size, 15);
      }
      release.resolve();
      await pending;
      await new Promise<void>(resolve => setImmediate(resolve));
      if (scenario === "capacity") {
        assert.equal(first.res.statusCode, 200);
        assert.equal(streams.size, 16);
        first.res.emit("finish");
        assert.equal(streams.size, 15, "a finished response immediately frees its slot");
        await new Promise<void>(resolve => setImmediate(resolve));
      } else if (scenario === "disconnect") {
        assert.equal(first.res.statusCode, 0);
        assert.equal(waits, 0);
      } else {
        assert.equal(first.res.statusCode, scenario === "error" ? 500 : 200);
        assert.equal(first.res.writableEnded, true);
      }
      assert.equal(streams.size, 15);
    });
  }
}

test("local Gemma accounting survives mixed providers with the same label and restart", async t => {
  const directory = await mkdtemp(join(tmpdir(), "usage-provenance-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const options = { filePath: join(directory, "usage.json"), now: () => new Date(2026, 5, 1, 12) };
  const meter = new ModelUsageMeter(options);
  const cloud = meter.begin("gemma4:latest", "model", { provider: "gemini", location: "cloud" });
  const local = meter.begin("gemma4:latest", "model", { provider: "ollama", location: "local" });
  const legacy = meter.begin("gemma4:latest", "model");
  assert.deepEqual(meter.snapshot().active.map(row => row.source?.provider), ["gemini", "ollama", undefined]);
  local({ ok: true, usage: { inputTokens: 100, outputTokens: 5 } });
  cloud({ ok: true, usage: { inputTokens: 7, outputTokens: 2 } });
  legacy({ ok: true });
  await meter.flush();
  const restored = new ModelUsageMeter(options).snapshot();
  const groups = restored.history?.at(-1)?.providers;
  assert.equal(groups?.ollama?.inputTokens, 100);
  assert.equal(groups?.gemini?.inputTokens, 7);
  assert.equal(groups?.other?.calls, 1);
  assert.equal(restored.models.length, 3);
  assert.deepEqual(restored.recentCalls?.map(row => row.source?.provider), [undefined, "gemini", "ollama"]);
});

for (const consent of [true, false]) test("AG-UI résumé interrupt binds the exact revision and explicit choice: " + consent, async () => {
  const runtime = { kind: "native", runtimeId: "codex" } as const;
  const runtimeBinding = careerRuntimeBinding(runtime);
  const at = new Date().toISOString();
  const task: FreeChatTask = {
    id, kind: "free_chat", status: "awaiting_answer", revision: 8, turn: 1,
    ownerId: "synthetic", workspaceKey: "synthetic", objective: "synthetic", runtimeBinding,
    sourceFingerprint: "synthetic", createdAt: at, updatedAt: at, budget: FREE_CHAT_DEFAULT_BUDGET,
    events: [], usage: { modelCalls: 1, toolCalls: 0, activeMs: 1 },
    conversation: { messages: [{ id: "ask", role: "user", content: "PRIVATE_REQUEST" }] },
    reply: { id: "reply", role: "assistant", content: "PRIVATE_REPLY", actions: [{
      type: "resume_share_request", title: "PRIVATE_TITLE", reason: "PRIVATE_REASON", continuePrompt: "PRIVATE_PROMPT",
    }] },
  };
  const contextUpdate = consent ? { resumeSummary: { headline: "PRIVATE_FIELD" } } : null;
  let count = 0;
  const service = {
    readTask: async () => task,
    readForObservation: async () => task,
    dispatch: async (_id: string, command: { input: { contextUpdate: unknown } }) => {
      count++;
      assert.deepEqual(command.input.contextUpdate, contextUpdate);
      task.revision++;
      task.reply = { id: "done", role: "assistant", content: "PRIVATE_ANSWER" };
      return task;
    },
  };
  async function request(body?: unknown) {
    const response = capture();
    const handle = createCareerTaskHandler({
      service: service as unknown as CareerTaskService, ownerId: task.ownerId,
      readBody: async () => body,
      sendJson: (res, status, data) => { res.writeHead(status); res.write(JSON.stringify(data)); res.end(); },
      resolveReasoner: async () => ({ runtimeFingerprint: "fixture", reasoner: async () => "{}" }),
    });
    const url = "/api/v1/agent/tasks/" + id + "/ag-ui";
    await handle({ method: body ? "POST" : "GET", url } as IncomingMessage, response.res, url, lease);
    await response.done;
    return { status: response.res.statusCode, text: response.text() };
  }
  const waiting = await request();
  assert.equal(waiting.status, 200);
  assert.doesNotMatch(waiting.text, /PRIVATE_/);
  assert.match(waiting.text, /"action":"answer"/);
  assert.match(waiting.text, /"resumeShare":\{"messageId":"reply"\}/);
  assert.match(waiting.text, /"outcome":\{"type":"interrupt"/);
  const interruptId = taskAgUiInterruptId(task);
  const continuation = (type: string, replyId: string) => ({
    threadId: id, runId: randomUUID(), protocolVersion: "1.0", messages: [],
    resume: [{ interruptId, status: "resolved", payload: {
      type, replyId, message: { id: "answer", role: "user", content: consent ? "同意" : "拒绝" },
    } }],
    forwardedProps: { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint,
      runtimeBinding, runtime, consent: true, contextUpdate },
  });
  const valid = continuation("resume_share_answer", "reply");
  assert.equal((await request(continuation("resume_share_answer", "stale"))).status, 409);
  assert.equal((await request(continuation("clarification_answer", "reply"))).status, 409);
  assert.equal((await request({ ...valid, forwardedProps: { ...valid.forwardedProps, contextUpdate: undefined } })).status, 400);
  assert.equal(count, 0);
  const result = await request(valid);
  assert.equal(result.status, 200);
  assert.doesNotMatch(result.text, /PRIVATE_/);
  assert.match(result.text, /"outcome":\{"type":"success"/);
  assert.equal((await request(valid)).status, 409);
  assert.equal(count, 1);
});
