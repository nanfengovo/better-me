import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { createAgentServer } from "../src/server.js";
import { TrustedIntranetRegistry } from "../src/sources/intranet-registry.js";
import { EvidenceBroker } from "../src/understanding/evidence-broker.js";
import { registerTestIdentity } from "./fixtures/identity.js";

const filesystemDenied = "host_filesystem_unavailable";

test("a hosted broker cannot reopen a desktop grant for list, read, search, or version validation", async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "betterme-hosted-broker-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "Fixture.ts");
  await writeFile(file, "export const marker = 'synthetic-host-evidence';\n");
  const desktop = new EvidenceBroker();
  const directoryGrant = await desktop.grant(directory);
  const exactFileGrant = await desktop.grant(file);
  const read = { operation: "read" as const, path: "Fixture.ts", startLine: 1, endLine: 1 };
  assert.match((await desktop.execute(exactFileGrant, read)).evidence[0]?.excerpt ?? "", /synthetic-host-evidence/);
  assert.ok(await desktop.directoryVersion(directoryGrant));

  const hosted = new EvidenceBroker({ hostFilesystemAccess: "hosted" });
  const error = { code: filesystemDenied, status: 403 };
  await assert.rejects(hosted.grant(file), error);
  await assert.rejects(hosted.grant(path.join(directory, "arbitrary-nonexistent-only.ts")), error);
  await assert.rejects(hosted.execute(exactFileGrant, read), error);
  await assert.rejects(hosted.execute(directoryGrant, { operation: "list" }), error);
  await assert.rejects(hosted.execute(directoryGrant, { operation: "search", query: "synthetic" }), error);
  await assert.rejects(hosted.directoryVersion(directoryGrant), error);
  await assert.rejects(hosted.directoryVersion(exactFileGrant), error);
});

test("a prior desktop intranet registration does not convey trust in hosted mode", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "betterme-hosted-intranet-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const opts = { ownerId: "synthetic-intranet-owner", directory };
  const desktopRegistry = new TrustedIntranetRegistry(opts);
  const origin = "https://intranet.fixture.invalid";
  const entry = await desktopRegistry.register({ label: "Synthetic intranet", origin, provider: "gitlab" });
  assert.equal((await desktopRegistry.matchUrl(origin, entry.id))?.id, entry.id);
  const hostedRegistry = new TrustedIntranetRegistry({ ...opts, allowPrivateNetwork: false });
  assert.equal((await hostedRegistry.list())[0]?.id, entry.id, "existing owner data remains available");
  assert.equal(await hostedRegistry.matchUrl(origin), undefined);
  assert.equal(await hostedRegistry.matchUrl(origin, entry.id), undefined);
});

for (const profile of ["hosted", "local"] as const) {
  test(profile + " Agent Host applies the source policy across grant and harvester routes", async t => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "betterme-hosted-source-http-")));
    const sourceDir = path.join(root, "project");
    await mkdir(sourceDir);
    const source = path.join(sourceDir, "Fixture.ts");
    await writeFile(source, "export const snapshotFixture = true;\n");
    let outboundCalls = 0;
    const token = "source-policy-fixture-transport";
    const server = createAgentServer({
      port: 0, host: "127.0.0.1", allowedOrigins: ["http://fixture.invalid"], authToken: token,
      identityDirectory: path.join(root, "accounts"), checkpointer: new MemorySaver() as never,
      allowedLocalRepoRoot: root, hostFilesystemAccess: profile, pricingSyncEnabled: false, runtimeDefinitions: [],
      sourceTransportResolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
      sourceTransportSend: async req => {
        outboundCalls++;
        const body = req.url.pathname.endsWith("/branches/main")
          ? { commit: { sha: "a".repeat(40) } }
          : req.url.pathname.endsWith("/branches") ? [{ name: "main" }] : { default_branch: "main", private: false };
        return { status: 200, headers: { "content-type": "application/json" }, bytes: Buffer.from(JSON.stringify(body)) };
      },
    });
    t.after(async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    });
    if (!server.listening) await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = "http://127.0.0.1:" + address.port;
    const identity = await registerTestIdentity(origin, token, "fixture-source-user", "http://fixture.invalid");
    const call = (route: string, body: unknown) => fetch(origin + "/api/v1/agent" + route, {
      method: "POST", headers: { ...identity.headers, Authorization: "Bearer " + token, "Content-Type": "application/json", Origin: "http://fixture.invalid" },
      body: JSON.stringify(body),
    });
    const project = { projectKey: "fixture-source", label: "Fixture", sourceText: "An explicitly pasted owner source." };
    const sessionRes = await call("/understanding/sessions", { workspaceKey: "fixture", ...project });
    assert.equal(sessionRes.status, 201);
    const session = await sessionRes.json();
    const grants = await call("/understanding/sessions/" + session.id + "/grants", { path: source });
    const scan = await call("/evidence-harvester/scan-local-dir", { directoryPath: sourceDir });
    if (profile === "local") {
      assert.equal(grants.status, 200);
      assert.equal((await grants.json()).grants.length, 1);
      assert.equal(scan.status, 200);
      return;
    }
    const taskRes = await call("/tasks", {
      kind: "project_understanding", workspaceKey: "fixture", objective: "Check a synthetic project", project,
      runtimeBinding: { id: "model", label: "Fixture model", location: "local" }, consent: true, idempotencyKey: "fixture-host-policy",
    });
    assert.equal(taskRes.status, 201, await taskRes.clone().text());
    const { task } = await taskRes.json();
    const taskGrant = await call("/tasks/" + task.id + "/project/grants", { path: source, expectedRevision: task.revision });
    const git = await call("/career-studio/harvest/preview", { root: sourceDir });
    for (const response of [grants, scan, taskGrant, git]) {
      assert.equal(response.status, 403, await response.clone().text());
      const issue = await response.json();
      assert.equal(issue.error, filesystemDenied);
      assert.doesNotMatch(JSON.stringify(issue), /Fixture\.ts|synthetic-host-evidence/);
    }
    const intranet = await call("/sources/instances", { label: "Synthetic intranet", origin: "https://intranet.fixture.invalid", provider: "gitlab" });
    assert.equal(intranet.status, 403);
    assert.equal((await intranet.json()).error, "host_intranet_unavailable");
    assert.equal(outboundCalls, 0);
    // Controlled public transport is still available; this fixture never touches the internet.
    const remote = await call("/sources/inspect", { url: "https://github.com/fixture-hosted/example" });
    assert.equal(remote.status, 200, await remote.clone().text());
    assert.ok(outboundCalls > 0);
  });
}
