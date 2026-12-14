import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
import test from "node:test";
import { CAREER_TASK_DEFAULT_BUDGET, type JdIntakeTask } from "@better-me/agent-contracts";
import { StudioArtifactStore } from "../src/career-studio/storage.js";
import { ControlledRemoteTransport, type RawRemoteSender } from "../src/sources/remote-transport.js";
import { createA2aDelegationHandler } from "../src/tasks/a2a-delegation.js";
import { createCareerTaskHandler } from "../src/tasks/http.js";
import type { CareerTaskService } from "../src/tasks/service.js";

test("authenticated AG-UI observation and A2A JD parsing use the production HTTP handler", async t => {
  const id = `ct_${"a".repeat(32)}`;
  let reads = 0;
  let accepted = 0;
  const directory = await mkdtemp(join(await realpath(tmpdir()), "betterme-a2a-fixture-"));
  let store = new StudioArtifactStore("owner-fixture", directory);
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const task: JdIntakeTask = {
    id, kind: "jd_intake", status: "running", revision: 2, turn: 1,
    usage: { modelCalls: 2, toolCalls: 1, activeMs: 300 },
    objective: "synthetic-private-note", events: [], workspaceKey: "fixture", ownerId: "owner-fixture",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), sourceFingerprint: "fixture",
    runtimeBinding: { id: "fixture", label: "fixture", location: "local" },
    budget: CAREER_TASK_DEFAULT_BUDGET,
    request: { mode: "metadata", text: "Synthetic job description for protocol observation" },
  };
  let acceptedTask: JdIntakeTask | undefined;
  const read = async (): Promise<JdIntakeTask> => {
    reads++;
    return acceptedTask ?? { ...task, status: reads === 1 ? "running" : "awaiting_answer" };
  };
  const service = {
    waitForCommit: async (taskId: string, after: number, signal: AbortSignal) => {
      assert.equal(taskId, id);
      assert.equal(after, task.revision);
      signal.throwIfAborted();
    },
    readTask: read,
    readForObservation: read,
    dispatch: async (_id: string, command: { kind: string; input: { answer?: string } }, revision: number) => {
      assert.equal(command.kind, "answer");
      assert.equal(command.input.answer, "Synthetic user confirmation");
      assert.equal(revision, 2);
      accepted++;
      return acceptedTask = { ...task, revision: 3, status: "completed" };
    },
  };
  let sends = 0, polls = 0, redirects = 0;
  let respond: "task" | "redirect" | "timeout" | "rejected" | "wrong-id" | "internal" = "task";
  const peer = { id: "fixture-peer", endpoint: "https://peer.betterme-fixture.org/a2a" };
  const remoteTask = { id: "synthetic-remote-task", contextId: "synthetic-context", status: { state: "TASK_STATE_SUBMITTED" } };
  const transport = new ControlledRemoteTransport({
    resolveDns: async () => [{ family: 4, address: "93.184.216.34" }],
    send: async (req): ReturnType<RawRemoteSender> => {
      if (req.url.href !== peer.endpoint) redirects++;
      assert.equal(req.url.href, peer.endpoint);
      assert.equal(req.method, "POST");
      assert.equal(req.headers["A2A-Version"], "1.0");
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers.Authorization, undefined);
      const rpc = JSON.parse(req.body!);
      if (rpc.method === "GetTask") {
        polls++;
        assert.deepEqual(rpc.params, { id: remoteTask.id, historyLength: 0 });
        return { status: 200, headers: {}, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: rpc.id,
          result: { ...remoteTask, status: { state: "TASK_STATE_COMPLETED" } } })) };
      }
      sends++;
      assert.equal(rpc.method, "SendMessage");
      assert.deepEqual(Object.keys(rpc.params.message).sort(), ["messageId", "parts", "role"]);
      assert.equal(rpc.params.message.parts[0].mediaType, "text/plain");
      if (respond === "redirect") return { status: 307, headers: { location: "https://other.betterme-fixture.org/a2a" }, bytes: Buffer.alloc(0) };
      if (respond === "rejected" || respond === "wrong-id" || respond === "internal") {
        return { status: 200, headers: {}, bytes: Buffer.from(JSON.stringify({
          jsonrpc: "2.0", id: respond === "wrong-id" ? randomUUID() : rpc.id,
          error: { code: respond === "internal" ? -32603 : -32005, message: "peer-private-error", data: { field: "remote-private-data" } },
        })) };
      }
      if (respond === "timeout") throw new Error("fixture remote outcome unknown");
      return { status: 200, headers: {}, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { task: remoteTask } })) };
    },
  });
  const io = {
    readBody: async (req: import("node:http").IncomingMessage) => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString()); },
    sendJson: (res: import("node:http").ServerResponse, code: number, data: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); },
  };
  const handler = createCareerTaskHandler({
    ownerId: "owner-fixture", service: service as unknown as CareerTaskService,
    ...io,
    a2aPeerTool: createA2aDelegationHandler({ ...io, peers: async () => [peer], transport, store: () => store }),
    resolveReasoner: async () => ({ runtimeFingerprint: "fixture", reasoner: async () => "fixture" }),
    serverOrigin: () => origin,
    a2aDelegations: () => store,
  });
  const server = createServer((req, res) => {
    void handler(req, res, new URL(req.url!, origin).pathname,
      { session: "fixture", valid: async () => req.headers.authorization === "Bearer synthetic" });
  });
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const endpoint = `${origin}/api/v1/agent/tasks`;
  const headers = { authorization: "Bearer synthetic" };
  const forbidden = await fetch(`${endpoint}/${id}/ag-ui`);
  assert.equal(forbidden.status, 403);
  assert.equal(reads, 0);
  const stream = await fetch(`${endpoint}/${id}/ag-ui`, { headers, signal: AbortSignal.timeout(5000) });
  const sse = await stream.text();
  assert.equal(sse.includes(task.objective), false);
  const events = sse.split("\n\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
  assert.deepEqual(events.map(event => event.type), ["RUN_STARTED", "STATE_SNAPSHOT", "STATE_DELTA", "RUN_FINISHED"]);
  assert.equal(events[0].runId, events[3].runId);
  assert.equal(events[3].outcome.type, "interrupt");
  assert.equal(events[3].outcome.interrupts[0].reason, "awaiting_answer");
  assert.equal(events[2].delta[0].value.action, "answer");

  const card = await fetch(`${endpoint}/a2a/agent-card.json`, { headers });
  assert.equal((await card.json()).supportedInterfaces[0].url, `${endpoint}/a2a`);
  const request = (version: string, part: unknown) => fetch(`${endpoint}/a2a`, {
    method: "POST", headers: { ...headers, "A2A-Version": version, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: {
      message: { role: "ROLE_USER", messageId: "fixture", parts: [part] },
    } }),
  });
  const part = { text: "岗位名称：后端工程师\n岗位职责：维护缓存系统和完善测试\n任职要求：了解 C# 和 SQL" };
  const result = await (await request("1.0", part)).json();
  assert.equal(result.result.message.role, "ROLE_AGENT");
  assert.ok(result.result.message.parts[0].data.techStack.includes("C#"));
  assert.ok(result.result.message.parts[0].data.qualifications.some((text: string) => text.includes("SQL")));
  assert.equal((await (await request("0.3", part)).json()).error.code, -32009);
  assert.equal((await (await request("1.0", { url: "https://example.com/job" })).json()).error.code, -32602);
  assert.equal(reads, 2);
  const interruptId = events[3].outcome.interrupts[0].id;
  const continuation = (threadId: string, revisionInterrupt: string, headersForRequest = headers) => fetch(`${endpoint}/${id}/ag-ui`, {
    method: "POST", headers: { ...headersForRequest, "Content-Type": "application/json" },
    body: JSON.stringify({
      threadId, runId: "90dcc441-1a41-4bf8-91b6-11cf3ddb46dc", protocolVersion: "1.0", messages: [],
      resume: [{ interruptId: revisionInterrupt, status: "resolved", payload: "Synthetic user confirmation" }],
      forwardedProps: { expectedRevision: 2, sourceFingerprint: "fixture", runtimeBinding: task.runtimeBinding,
        runtime: { kind: "native", runtimeId: "codex" }, consent: true },
    }),
  });
  assert.equal((await continuation("different-thread", interruptId)).status, 404);
  assert.equal((await continuation(id, interruptId + "-old")).status, 409);
  assert.equal(accepted, 0);
  const acceptedStream = await continuation(id, interruptId);
  assert.equal(acceptedStream.status, 200);
  const continued = await acceptedStream.text();
  assert.match(continued, /"runId":"90dcc441-1a41-4bf8-91b6-11cf3ddb46dc"/);
  assert.match(continued, /"status":"completed"/);
  assert.equal((await continuation(id, interruptId)).status, 409);
  assert.equal(accepted, 1);

  const rpc = async (method: string, params: unknown) => (await fetch(`${endpoint}/a2a`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json", "A2A-Version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
  })).json();
  const delegation = {
    message: { role: "ROLE_USER", messageId: "durable-fixture", parts: [part] },
    configuration: { returnImmediately: true },
  };
  const delegated = (await rpc("SendMessage", delegation)).result.task;
  assert.equal(delegated.status.state, "TASK_STATE_COMPLETED");
  assert.ok(delegated.artifacts[0].parts[0].data.techStack.includes("C#"));
  store.close();
  store = new StudioArtifactStore("owner-fixture", directory);
  assert.deepEqual((await rpc("GetTask", { id: delegated.id })).result, delegated);
  assert.deepEqual((await rpc("SendMessage", delegation)).result.task, delegated);
  assert.equal((await rpc("CancelTask", { id: delegated.id })).error.code, -32002);
  assert.equal((await rpc("SendMessage", {
    ...delegation, message: { ...delegation.message, parts: [{ text: part.text + "\nAnother role" }] },
  })).error.code, -32602);

  const peers = await fetch(`${endpoint}/a2a/peers`, { headers });
  assert.deepEqual((await peers.json()).peers, [peer]);
  const outbound = (body: unknown) => fetch(`${endpoint}/a2a/delegate`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const outboundArgs = { peerId: peer.id, messageId: randomUUID(), publicJd: part.text, consent: true };
  assert.equal((await outbound({ ...outboundArgs, consent: false })).status, 400);
  assert.equal((await outbound({ ...outboundArgs, publicJd: `Confidential NDA
${part.text}` })).status, 422);
  assert.equal(sends, 0);
  const received = await outbound(outboundArgs);
  assert.equal(received.status, 200);
  assert.equal((await received.json()).result.task.status.state, "TASK_STATE_SUBMITTED");
  store.close();
  store = new StudioArtifactStore("owner-fixture", directory);
  const statusUrl = `${endpoint}/a2a/delegations?id=${outboundArgs.messageId}`;
  assert.equal((await (await fetch(statusUrl, { headers })).json()).trust, "external_untrusted");
  assert.equal((await fetch(statusUrl)).status, 403);
  const completed = await fetch(statusUrl, { method: "POST", headers });
  assert.equal((await completed.json()).result.task.status.state, "TASK_STATE_COMPLETED");
  await fetch(statusUrl, { method: "POST", headers });
  assert.equal(polls, 1);
  assert.equal((await outbound(outboundArgs)).status, 200);
  assert.equal((await outbound({ ...outboundArgs, publicJd: part.text + " 其他职责" })).status, 409);
  assert.equal(sends, 1);
  respond = "rejected";
  const rejected = { ...outboundArgs, messageId: randomUUID() };
  const refusal = await outbound(rejected);
  assert.equal(refusal.status, 200);
  const refusalResult = await refusal.json();
  assert.equal(refusalResult.status, "rejected");
  assert.equal(refusalResult.errorCode, -32005);
  assert.doesNotMatch(JSON.stringify(refusalResult), /peer-private|remote-private/);
  store.close();
  store = new StudioArtifactStore("owner-fixture", directory);
  assert.deepEqual(await (await outbound(rejected)).json(), refusalResult);
  assert.deepEqual(await (await fetch(`${endpoint}/a2a/delegations?id=${rejected.messageId}`, { headers })).json(), refusalResult);
  assert.equal(sends, 2);
  for (const failure of ["redirect", "timeout", "wrong-id", "internal"] as const) {
    respond = failure;
    const ambiguous = { ...outboundArgs, messageId: randomUUID() };
    const unknown = await outbound(ambiguous);
    assert.equal(unknown.status, 202);
    assert.equal((await unknown.json()).status, "outcome_unknown");
    assert.equal((await outbound(ambiguous)).status, 202);
  }
  assert.equal(sends, 6);
  assert.equal(redirects, 0);
});
