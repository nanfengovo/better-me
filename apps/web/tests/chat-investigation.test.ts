import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ChatInvestigationSchema } from "@better-me/agent-contracts";
import { createAgentServer } from "../../agent-host/src/server";
import { MemorySaver } from "../../agent-host/tests/fixtures/checkpointer";
import { registerTestIdentity } from "../../agent-host/tests/fixtures/identity";
import { activatePrincipal } from "../src/lib/identity";
import { createFreeChatTaskClient } from "../src/services/free-chat-task-client";
import { grantInvestigationFolder, investigationForMessage, listInvestigationFolders, localInvestigationBinding, revokeInvestigationFolder } from "../src/services/chat-investigation";

const runtime = { kind: "model" as const, modelSettings: {
  provider: "ollama" as const, model: "synthetic", baseUrl: "http://127.0.0.1:1/v1",
} };
const cloud = { ...runtime, modelSettings: { ...runtime.modelSettings, model: "fixture-cloud" } };
const scope = { workspaceKey: "companion:synthetic-work", rootScopeKey: "synthetic-work" };

test("one turn carries versioned project IDs only and rejects cloud, handoff and mismatched turn before transport", async t => {
  activatePrincipal({ id: crypto.randomUUID(), username: "fixture", displayName: "Fixture" });
  t.after(() => activatePrincipal(undefined));
  assert.equal(localInvestigationBinding(cloud), undefined);
  assert.equal(localInvestigationBinding({ ...runtime, modelSettings: { ...runtime.modelSettings, baseUrl: "https://example.invalid" } }), undefined);
  const folder = { sessionId: "ct_" + "a".repeat(32), revision: 2, grantId: "grant_x",
    path: "/fixture/not-for-chat", label: "sensitive", project: "sensitive", selectable: true };
  assert.equal(investigationForMessage("user-2", []), undefined);
  assert.throws(() => investigationForMessage("user-2", [folder, { ...folder, revision: 3 }]), /重新选择/);
  assert.throws(() => investigationForMessage("user-2", [{ ...folder, selectable: false }]), /重新选择/);
  const investigation = investigationForMessage("user-1", [folder, folder, { ...folder, grantId: "grant_y" }])!;
  assert.deepEqual(ChatInvestigationSchema.parse(investigation), { messageId: "user-1",
    projects: [{ sessionId: folder.sessionId, revision: 2, grantIds: ["grant_x", "grant_y"] }] });
  let calls = 0;
  const client = createFreeChatTaskClient({ fetch: async () => { calls++; throw new Error("unexpected request"); } });
  const user = { id: investigation.messageId, role: "user" as const, content: "合成问题" };
  const params = { ...scope, messages: [user], context: { investigation }, runtime };
  await assert.rejects(client.send({ ...params, runtime: cloud }), /仅限本轮/);
  await assert.rejects(client.send({ ...params, handoffTaskId: folder.sessionId }), /仅限本轮/);
  await assert.rejects(client.send({ ...params, messages: [{ ...user, requestedAction: "visual_artifact" }] }), /只支持文字/);
  await assert.rejects(client.send({ ...params, messages: [{ ...user, id: "user-2" }] }), /仅限本轮/);
  const reply = { id: "reply-1", role: "assistant" as const, content: "PRIVATE",
    meta: { provider: "ollama" as const, providerLabel: "Fixture", model: "synthetic", source: "agent-host" as const,
      status: "ready" as const, observedAt: new Date().toISOString(), localInvestigation: true as const } };
  await assert.rejects(client.send({ ...scope, messages: [reply, user], runtime: cloud }), /仅限本轮/);
  assert.equal(calls, 0);
});

test("authenticated folder grants bind to the current scope without invoking a model, undo file mistakes and support revocation", async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "betterme-synthetic-turn-")));
  const first = path.join(directory, "rcs");
  const second = path.join(directory, "dispatch");
  await mkdir(first);
  await mkdir(second);
  const file = path.join(first, "synthetic.ts");
  await writeFile(file, "export const example = true;");
  let models = 0;
  const authToken = "synthetic-project-token";
  const server = createAgentServer({ host: "127.0.0.1", port: 0, authToken, allowedOrigins: [], runtimeDefinitions: [],
    identityDirectory: path.join(directory, "identity"), runsDirectory: path.join(directory, "runs"),
    understandingDirectory: path.join(directory, "understanding"), checkpointer: new MemorySaver() as never,
    careerTaskReasoner: async () => { models++; throw new Error("must not start a model"); },
  });
  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    activatePrincipal(undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = "http://127.0.0.1:" + address.port;
  const account = await registerTestIdentity(baseUrl, authToken, "synthetic-grants");
  activatePrincipal(account.principal);
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.ok(url.pathname.startsWith("/api/v1/agent/tasks"));
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(account.headers)) headers.set(key, value);
    headers.set("Authorization", "Bearer " + authToken);
    const response = await originalFetch(baseUrl + url.pathname + url.search, { ...init, headers });
    if (url.searchParams.get("view") === "investigation-folders") {
      const page = await response.clone().json();
      assert.deepEqual(Object.keys(page).sort(), ["folders", "ownerId"]);
      assert.doesNotMatch(JSON.stringify(page), /sourceText|evidence|messages|rootLedger/);
      if (url.searchParams.get("rootScopeKey") === "different") assert.deepEqual(page.folders, []);
    }
    return response;
  };
  const signal = new AbortController().signal;
  const binding = localInvestigationBinding(runtime)!;
  assert.deepEqual(await listInvestigationFolders(scope, signal), []);
  const a = await grantInvestigationFolder(scope, binding, first, signal);
  const b = await grantInvestigationFolder(scope, binding, second, signal);
  assert.ok(a?.selectable && b?.selectable && a.sessionId === b.sessionId);
  assert.equal(b.revision, a.revision + 1);
  assert.equal((await listInvestigationFolders(scope, signal)).length, 2);
  assert.deepEqual(await listInvestigationFolders({ workspaceKey: "elsewhere", rootScopeKey: "different" }, signal), []);
  assert.equal((await listInvestigationFolders({ ...scope, workspaceKey: "advisor:synthetic" }, signal)).length, 2);
  await assert.rejects(grantInvestigationFolder(scope, binding, file, signal), /已撤销/);
  const listed = await listInvestigationFolders(scope, signal);
  assert.equal(listed.length, 2);
  assert.equal(listed[0].revision, listed[1].revision);
  assert.equal(investigationForMessage("u", listed)?.projects[0].grantIds.length, 2);
  await assert.rejects(revokeInvestigationFolder(a, signal), /已变化/);
  await revokeInvestigationFolder(listed.find(f => f.grantId === a.grantId)!, signal);
  assert.deepEqual((await listInvestigationFolders(scope, signal)).map(f => f.path), [second]);
  assert.equal(models, 0);
});
