import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { createAgentServer } from "../src/server.js";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import { registerTestIdentity } from "./fixtures/identity.js";

test("HTTP API end-to-end: /api/v1/agent/sources/{inspect,credentials,instances,library} and project remote grant/check/rebuild/revoke", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-sources-http-"));
  const checkpointer = SqliteSaver.fromConnString(path.join(dir, "cp.sqlite"));
  const server = createAgentServer({
    port: 0,
    host: "127.0.0.1",
    allowedOrigins: ["http://localhost:5173"],
    authToken: "test-token",
    checkpointer,
    identityDirectory: path.join(dir, "identity"),
    pricingSyncEnabled: false,
    sourceCredentialEncryption: createTestCredentialEncryption(),
    sourceTransportResolveDns: async host =>
      host === "gitlab.company.internal"
        ? [{ address: "10.0.0.5", family: 4 }]
        : [{ address: "93.184.216.34", family: 4 }],
    sourceTransportSend: async req => {
      if (req.url.hostname === "api.github.com" && req.url.pathname === "/repos/nanfengovo/better-me") {
        return { status: 200, headers: { "content-type": "application/json" }, bytes: Buffer.from(JSON.stringify({ default_branch: "main", private: false })) };
      }
      if (req.url.hostname === "api.github.com" && req.url.pathname === "/repos/nanfengovo/better-me/branches/agent-os") {
        return { status: 200, headers: { "content-type": "application/json" }, bytes: Buffer.from(JSON.stringify({ commit: { sha: "a".repeat(40) } })) };
      }
      if (req.url.hostname === "api.github.com" && req.url.pathname === "/repos/nanfengovo/better-me/branches") {
        return { status: 200, headers: { "content-type": "application/json" }, bytes: Buffer.from(JSON.stringify([{ name: "main" }, { name: "agent-os" }])) };
      }
      return { status: 404, headers: { "content-type": "application/json" }, bytes: Buffer.from("{}") };
    },
  });

  await new Promise<void>(resolve => {
    if (server.listening) resolve();
    else server.once("listening", () => resolve());
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    checkpointer.db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const identity = await registerTestIdentity(baseUrl, "test-token", "tester_remote");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: "Bearer test-token",
    ...identity.headers,
  };

  // 1. Register trusted intranet instance
  const regInst = await fetch(`${baseUrl}/api/v1/agent/sources/instances`, {
    method: "POST",
    headers,
    body: JSON.stringify({ label: "Corp GitLab", provider: "gitlab", origin: "https://gitlab.company.internal:8443" }),
  });
  assert.equal(regInst.status, 201);
  const instBody = await regInst.json() as { instance: { id: string; port: number } };
  assert.equal(instBody.instance.port, 8443);

  // 2. Save OS-encrypted read-only PAT (summary never exposes plaintext!)
  const saveCred = await fetch(`${baseUrl}/api/v1/agent/sources/credentials`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      label: "GH ReadOnly",
      platform: "github",
      instanceOrigin: "https://github.com",
      platformAccountLogin: "nanfengovo",
      token: "github_pat_plaintext_must_not_leak",
    }),
  });
  assert.equal(saveCred.status, 201);
  const credBody = await saveCred.json() as { credential: { id: string; tokenHint: string } };
  assert.ok(!JSON.stringify(credBody).includes("plaintext_must_not_leak"));

  // 3. Inspect GitHub repo on non-default branch `agent-os`
  const inspectRes = await fetch(`${baseUrl}/api/v1/agent/sources/inspect`, {
    method: "POST",
    headers,
    body: JSON.stringify({ url: "https://github.com/nanfengovo/better-me", branch: "agent-os", credentialRefId: credBody.credential.id }),
  });
  assert.equal(inspectRes.status, 200);
  const preview = (await inspectRes.json() as { preview: { pinnedCommitSha: string; branches: string[] } }).preview;
  assert.equal(preview.pinnedCommitSha, "a".repeat(40));
  assert.ok(preview.branches.includes("agent-os"));

  // 4. Save to Account Source Library
  const saveLib = await fetch(`${baseUrl}/api/v1/agent/sources/library`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      label: "BetterMe (agent-os)",
      url: "https://github.com/nanfengovo/better-me",
      sourceKind: "git_repo",
      provider: "github",
      visibility: "public",
      scope: { url: "https://github.com/nanfengovo/better-me", branch: "agent-os", pinnedCommitSha: "a".repeat(40) },
    }),
  });
  assert.equal(saveLib.status, 201);

  // 5. Create project task -> attach remote grant -> online check remote latest -> revoke with purgeExcerpts
  const createTask = await fetch(`${baseUrl}/api/v1/agent/tasks`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      kind: "project_understanding",
      workspaceKey: "ws-http",
      objective: "理解 BetterMe",
      project: { projectKey: "p1", label: "BetterMe", sourceText: "主导 BetterMe Agent OS" },
      consent: true,
      idempotencyKey: "http-remote-e2e-task-1",
    }),
  });
  assert.equal(createTask.status, 201);
  let task = (await createTask.json() as { task: { id: string; revision: number; project: { grants: Array<{ id: string; lastOnlineCheckedAt?: string; purgedAt?: string }> } } }).task;

  const grantRes = await fetch(`${baseUrl}/api/v1/agent/tasks/${task.id}/project/grants`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      expectedRevision: task.revision,
      remote: { url: "https://github.com/nanfengovo/better-me", branch: "agent-os" },
    }),
  });
  assert.equal(grantRes.status, 200);
  task = (await grantRes.json() as typeof task & { task: typeof task }).task;
  const grantId = task.project.grants[0]!.id;

  const checkRes = await fetch(`${baseUrl}/api/v1/agent/tasks/${task.id}/project/check-grant-latest`, {
    method: "POST",
    headers,
    body: JSON.stringify({ expectedRevision: task.revision, grantId }),
  });
  assert.equal(checkRes.status, 200);
  const checked = await checkRes.json() as { task: typeof task; check: { verificationBasis: string; upToDate: boolean } };
  assert.equal(checked.check.verificationBasis, "remote_live");
  assert.equal(checked.check.upToDate, true);
  assert.ok(checked.task.project.grants[0]!.lastOnlineCheckedAt);
  task = checked.task;

  const revokeRes = await fetch(`${baseUrl}/api/v1/agent/tasks/${task.id}/project/revoke-grant`, {
    method: "POST",
    headers,
    body: JSON.stringify({ expectedRevision: task.revision, grantId, purgeExcerpts: true }),
  });
  assert.equal(revokeRes.status, 200);
  const revoked = (await revokeRes.json() as { task: typeof task }).task;
  assert.ok(revoked.project.grants[0]!.purgedAt);

  // Malformed JSON request body returns 400 instead of 500
  const badJsonRes = await fetch(`${baseUrl}/api/v1/agent/sources/instances`, {
    method: "POST",
    headers,
    body: "{not-valid-json",
  });
  assert.equal(badJsonRes.status, 400);
});
