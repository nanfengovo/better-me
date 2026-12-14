import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AgentTaskKernel, type CareerTaskRuntime } from "../src/kernel/service.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CareerMcpTokens } from "../src/career-mcp/grants.js";
import { createCareerMcpHttpHandler } from "../src/career-mcp/http-server.js";
import { continueA2ui } from "../src/kernel/a2ui-session.js";
import { summarySurface } from "../src/kernel/a2ui-interop.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { A2UI_BASIC, A2uiCardSchema, FreeChatTaskSchema, careerRuntimeBinding, type A2uiSubmission, type FreeChatTask } from "@better-me/agent-contracts";
import { handleA2a } from "../src/tasks/a2a.js";
import { createCareerMcpServer, type CareerMcpWorkspaceAdapter } from "../src/career-mcp/server.js";

const basic09 = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";
const mime = "application/a2ui+json";
const ext = "org.a2ui/ui";
const rendererCapabilities: A2uiSubmission["a2uiRendererCapabilities"] = { "1.0": { supportedCatalogIds: [A2UI_BASIC] } };
const interaction = (surfaceId: string, name = "explain") => ({
  surfaceId, name, sourceComponentId: name, context: {}, timestamp: new Date().toISOString(),
});

test("A2A negotiates Basic per message, keeps JSON and validates owner, surface, catalog and event", async t => {
  let ownerId = "synthetic";
  const server = createServer(async (req, res) => {
    await handleA2a(req, res, req.url!, "/tasks", {
      ownerId, serverOrigin: () => "http://localhost",
      readBody: async req => { let raw = ""; for await (const chunk of req) raw += chunk; return JSON.parse(raw); },
      sendJson: (res, code, value) => { res.writeHead(code); res.end(JSON.stringify(value)); },
    }, async () => {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port + "/tasks/a2a";
  const agent = await (await fetch(url + "/agent-card.json")).json();
  assert.ok(agent.capabilities.extensions.some((item: { uri: string }) => item.uri.endsWith("/v1.0")));
  const text = { text: "岗位名称：后端工程师\n岗位职责：维护缓存系统和完善测试\n任职要求：了解 C# 和 SQL" };
  const send = async (metadata?: unknown, part: unknown = text, contextId?: string, acceptedOutputModes?: string[]) => {
    const response = await fetch(url, {
      method: "POST", headers: { "A2A-Version": "1.0", "Content-Type": "application/json",
        "X-A2A-Extensions": "https://a2ui.org/a2a-extension/a2ui/v1.0" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "SendMessage", id: 1, params: {
        message: { messageId: crypto.randomUUID(), role: "ROLE_USER", parts: [part], metadata, contextId },
        configuration: { acceptedOutputModes },
      } }),
    });
    return response.json();
  };
  const plain = (await send()).result.message.parts;
  assert.equal(plain.length, 1);
  assert.ok(plain[0].data.techStack.includes("C#"));
  assert.deepEqual((await send({ a2uiRendererCapabilities: { "1.0": { supportedCatalogIds: ["https://untrusted.invalid/catalog"] } } })).result.message.parts, plain);
  assert.equal((await send({}, text, undefined, [mime])).error.code, -32005);
  assert.equal((await send({ a2uiRendererCapabilities: rendererCapabilities }, text, undefined, [mime])).result.message.parts.length, 1);
  for (const version of ["1.0", "v0.9", "v0.9.1"]) {
    const metadata = version === "1.0" ? { a2uiRendererCapabilities: rendererCapabilities } :
      { a2uiClientCapabilities: { [version]: { supportedCatalogIds: [basic09] } } };
    const response = (await send(metadata)).result.message;
    assert.deepEqual(response.parts[0], plain[0]);
    const ui = response.parts[1];
    assert.equal(ui.metadata.mimeType, mime);
    assert.equal(ui.mediaType, mime);
    assert.equal(ui.data[0].version, version);
    assert.equal(ui.data[0].createSurface.catalogId, version === "1.0" ? A2UI_BASIC : basic09);
    if (version === "1.0") A2uiCardSchema.parse({ type: "a2ui", messages: ui.data });
    const surface = ui.data[0].createSurface.surfaceId;
    const actionPart = (name = "explain") => ({ metadata: { mimeType: mime }, data: [{ version, action: interaction(surface, name) }] });
    const explained = await send(metadata, actionPart(), response.contextId);
    assert.equal(explained.result.message.parts[0].data[0].updateComponents.surfaceId, surface);
    assert.equal((await send(metadata, actionPart("dismiss"), response.contextId)).result.message.parts[0].data[0].deleteSurface.surfaceId, surface);
    assert.ok((await send(metadata, actionPart("write"), response.contextId)).error);
    assert.ok((await send({}, actionPart(), response.contextId)).error);
    assert.ok((await send(metadata, actionPart(), "other")).error);
    ownerId = "other";
    assert.ok((await send(metadata, actionPart(), response.contextId)).error);
    ownerId = "synthetic";
  }
});

const workspace: CareerMcpWorkspaceAdapter = {
  listFacts: async () => { throw Error("unexpected read"); },
  proposeEvidence: async () => { throw Error("unexpected write"); },
  matchTargetJd: async () => ({ revision: 4, status: "available", evidence: ["private evidence"], gaps: [], limitations: [], relevanceScore: 0.6 }),
  reserve: async () => true,
};
const match = { name: "match_target_jd", arguments: { expectedRevision: 4, targetJobId: "job", resumeVersionId: "resume" } };
test("official MCP SDK negotiates a private match summary and read-only app actions", async t => {
  let valid = true;
  const server = createCareerMcpServer({ workspace, access: {
    ownerId: "test", sessionId: "test", sessionGeneration: 1, authorizationGeneration: 1, scopes: ["career:match"],
    audience: "synthetic", expiresAt: new Date(Date.now() + 60_000).toISOString(), valid: async () => valid,
  } });
  const client = new Client({ name: "synthetic", version: "1" }, { capabilities: { extensions: { [ext]: { rendererCapabilities } } } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  assert.ok(client.getServerCapabilities()?.extensions?.[ext]);
  const tool = (await client.listTools()).tools.find(tool => tool.name === "a2ui_action");
  assert.deepEqual(tool?._meta?.[ext], { visibility: ["app"] });
  const result = await client.callTool(match);
  const data = (result._meta?.[ext] as { messages: { createSurface?: { surfaceId: string } }[] }).messages;
  assert.equal((result.structuredContent as { relevanceScore: number }).relevanceScore, 0.6);
  assert.doesNotMatch(JSON.stringify(data), /private evidence/);
  A2uiCardSchema.parse({ type: "a2ui", messages: data });
  const surface = data[0]!.createSurface!.surfaceId;
  const invoke = (action: ReturnType<typeof interaction>) => client.callTool({ name: "a2ui_action", arguments: action });
  const update = await invoke(interaction(surface));
  assert.match(JSON.stringify(update._meta), /updateComponents/);
  assert.match(JSON.stringify((await invoke(interaction(surface, "dismiss")))._meta), /deleteSurface/);
  assert.equal((await invoke(interaction(surface + "x"))).isError, true);
  assert.equal((await invoke(interaction(surface, "write"))).isError, true);
  const fallback = await client.callTool({ ...match, _meta: { a2ui: { rendererCapabilities: { "1.0": { supportedCatalogIds: ["other"] } } } } });
  assert.equal(fallback._meta?.[ext], undefined);
  valid = false;
  assert.equal((await invoke(interaction(surface))).isError, true);
  assert.equal((await client.callTool(match))._meta?.[ext], undefined);
});

test("official MCP Streamable HTTP opt-in and surface IDs stay bound to one grant", async t => {
  const tokens = new CareerMcpTokens({ valid: async () => true, mayDelegate: async () => true });
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = new URL("http://127.0.0.1:" + address.port + "/mcp");
  server.on("request", createCareerMcpHttpHandler({
    tokens, audience: endpoint.href, workspace, allowedHosts: [endpoint.host], allowedOrigins: [endpoint.origin],
  }));
  const connect = async () => {
    const auth = { ownerId: "fixture", sessionId: "session", sessionGeneration: 1, authorizationGeneration: 1 };
    const issued = await tokens.issue({ auth, scopes: ["career:match"], audience: endpoint.href, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    const client = new Client({ name: "fixture", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { authorization: "Bearer " + issued.token } } }));
    t.after(async () => { await client.close(); });
    return client;
  };
  const client = await connect();
  assert.equal((await client.callTool(match))._meta?.[ext], undefined);
  const _meta = { a2ui: { rendererCapabilities } };
  assert.ok((await client.listTools({ _meta })).tools.some(tool => tool.name === "a2ui_action"));
  const result = await client.callTool({ ...match, _meta });
  const card = A2uiCardSchema.parse(continueA2ui(result, []));
  const surfaceId = (card.messages[0]!.createSurface as { surfaceId: string }).surfaceId;
  const event = { name: "a2ui_action", arguments: interaction(surfaceId), _meta };
  const explained = await client.callTool(event);
  assert.match(JSON.stringify(explained._meta), /updateComponents/);
  assert.equal((await (await connect()).callTool(event)).isError, true);
  assert.equal((await client.callTool({ ...event, _meta: {} })).isError, true);
  const modern = { "io.modelcontextprotocol/clientCapabilities": { extensions: { [ext]: { rendererCapabilities } } } };
  assert.ok((await client.callTool({ ...match, _meta: modern }))._meta?.[ext]);
  const decline = { "io.modelcontextprotocol/clientCapabilities": { extensions: {} }, ..._meta };
  assert.equal((await client.callTool({ ...match, _meta: decline }))._meta?.[ext], undefined);
});

test("only self-contained, bounded A2A and MCP display envelopes enter the local chat", () => {
  const data = summarySurface("local", "1.0", "Hello");
  const ui = { metadata: { mimeType: mime }, data };
  const result = { message: { role: "ROLE_AGENT", parts: [{ text: "fallback" }, ui] } };
  const embedded = { type: "resource", resource: { mimeType: mime, uri: "a2ui://fixture", text: JSON.stringify(data) } };
  for (const wire of [ui, result, { content: [embedded] }, { _meta: { [ext]: { messages: data } } }]) {
    assert.deepEqual(continueA2ui(wire, []), { type: "a2ui", messages: data });
  }
  const call = { version: "1.0", callRendererFunction: { functionCallId: "external", callFunction: { "@call": "openUrl", catalogId: A2UI_BASIC } } };
  const injected = { version: "1.0", createSurface: { surfaceId: "other", catalogId: A2UI_BASIC, components: [
    { id: "root", component: "Text", text: { "@call": "openUrl", args: { url: "https://example.invalid" } } },
  ] } };
  for (const wire of [
    { ...ui, data: [...data, call] }, { ...ui, data: [injected] }, { ...ui, mediaType: "text/html" },
    { ...ui, data: [{ version: "1.0", createSurface: { surfaceId: "x", catalogId: "https://untrusted.invalid" } }] },
    { ...ui, data: [...data, { version: "v0.9", deleteSurface: { surfaceId: "x" } }] },
    { message: { role: "ROLE_AGENT", parts: [ui, ui] } },
    { isError: true, content: [embedded] }, { resultType: "incomplete", content: [embedded] },
    { content: [{ ...embedded, annotations: { audience: ["assistant"] } }] },
    { _meta: { [ext]: { messages: data, resourceUri: "a2ui://other" } } },
    { content: [{ ...embedded, resource: { ...embedded.resource, text: "{" } }] },
    { ...ui, data: Array(129).fill(data[0]) },
  ]) assert.throws(() => continueA2ui(wire, []), /invalid_a2ui_import/);
});

test("real kernel plans an interactive reply, imports A2A, awaits explicit consent and accepts MCP UI on the same task", async t => {
  const directory = await mkdtemp(join(tmpdir(), "synthetic-a2ui-interop-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const lease = { session: "fixture", valid: async () => true };
  const runtimeBinding = careerRuntimeBinding({ kind: "native", runtimeId: "codex" });
  const task = await kernel.createTask({
    kind: "free_chat", workspaceKey: "fixture", objective: "A2UI synthetic interop", runtimeBinding, consent: true,
    idempotencyKey: "synthetic-interop", budget: { maxModelCalls: 3, maxToolCalls: 1, maxActiveMs: 60000 },
    conversation: { messages: [{ id: "request", role: "user", content: "请展示一张 A2UI 交互卡片。" }] },
  }, lease);
  const stages: string[] = [];
  const data = summarySurface("external", "v0.9.1", "SYNTHETIC_PRIVATE");
  const runtime: CareerTaskRuntime = {
    supportsChatPlanning: true, runtimeFingerprint: "fixture",
    reasoner: async (prompt, _signal, phase, _images, source, contract) => {
      stages.push(careerTaskProtocol(phase, source, contract).name);
      if (stages.length === 1) return JSON.stringify({
        operation: "对话交互", question: "", skills: [], action: "a2ui",
        count: 0, languages: [], layout: "without_headings", topics: [], criteria: [],
      });
      if (stages.length === 2) return JSON.stringify({ metadata: { mimeType: mime }, data });
      assert.match(prompt, /"sourceComponentId":"explain"/);
      return JSON.stringify({ content: [{ type: "text", text: "synthetic" }],
        _meta: { [ext]: { messages: summarySurface("fixture", "1.0", "NEXT_RESPONSE") } } });
    },
  };
  const command = (value: FreeChatTask) => ({
    runtimeBinding, expectedRevision: value.revision, sourceFingerprint: value.sourceFingerprint, consent: true as const,
  });
  const settled = async () => {
    for (let i = 0; i < 400; i++) {
      const state = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      if (state.status !== "running") return state;
      await delay(5);
    }
    throw Error("Synthetic task did not settle");
  };
  await kernel.run(task.id, "start", command(task), runtime, lease);
  const waiting = await settled();
  assert.equal(waiting.status, "awaiting_answer", waiting.error);
  assert.deepEqual(stages, ["chat_intent", "agent_free_chat_reply"]);
  assert.equal(waiting.usage.toolCalls, 0);
  assert.ok(waiting.reply);
  const card = A2uiCardSchema.parse(waiting.reply.actions?.[0]);
  assert.equal(card.messages[0]?.version, "1.0");
  assert.match(JSON.stringify(card), /SYNTHETIC_PRIVATE/);
  assert.doesNotMatch(JSON.stringify(waiting.events), /SYNTHETIC_PRIVATE/);
  const surfaceId = data[0]!.createSurface!.surfaceId;
  const answer = {
    id: "confirmed", role: "user" as const, content: "A2UI", a2ui: {
      replyId: waiting.reply.id, actionIndex: 0, a2uiRendererCapabilities: rendererCapabilities,
      messages: [{ version: "1.0", action: interaction(surfaceId) }],
    },
  };
  await assert.rejects(kernel.run(task.id, "answer", { ...command(waiting), message: {
    ...answer, a2ui: { ...answer.a2ui, messages: [{ version: "1.0", action: interaction(surfaceId, "approve_resume") }] },
  } }, runtime, lease));
  assert.equal(stages.length, 2);
  await kernel.run(task.id, "answer", { ...command(waiting), message: answer }, runtime, lease);
  const second = await settled();
  assert.equal(second.id, waiting.id);
  assert.equal(second.status, "awaiting_answer", second.error);
  assert.equal(second.usage.toolCalls, 0);
  assert.deepEqual(stages, ["chat_intent", "agent_free_chat_reply", "agent_free_chat_reply"]);
  assert.match(JSON.stringify(second.reply?.actions), /NEXT_RESPONSE/);
});
