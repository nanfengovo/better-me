import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createToolRegistry } from "@better-me/opportunities";
import { discoverBoutiqueAtsJobs, type SourceTransport } from "@better-me/source-adapters";
import { createBackgroundJobWatch } from "../../job-service/src/background-job-watch";
import { createJobApplication } from "../../job-service/src/application";
import { startLocalJobService } from "../../job-service/src/lifecycle";
import { openJobRepository } from "../../job-service/src/repository";
import { createRuntimeGateway } from "../server/runtime-gateway";
import { hostedJobSources, installHostedJobSources } from "../server/hosted-job-sources";

const id = "reviewed-hudl-official";
const sourceUrl = "https://boards-api.greenhouse.io/v1/boards/hudl/jobs?content=true";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return "http://127.0.0.1:" + address.port;
}

test("hosted job boards are opt-in, fixed, secret-free and cannot replace another configured source", async t => {
  assert.deepEqual(hostedJobSources(undefined), []);
  assert.deepEqual(hostedJobSources(" "), []);
  for (const raw of ["https://example.invalid", "unknown", id + ",unknown", "abb-official-structured-jobs"])
    assert.throws(() => hostedJobSources(raw), /BETTER_ME_HOSTED_SOURCE_IDS/u);
  const sources = hostedJobSources(id + ", " + id + ",reviewed-linear-official");
  assert.equal(sources.length, 2);
  assert.equal(sources[0]!.entryUrl, sourceUrl);
  assert.ok(sources.every(source => source.enabled && source.status === "active" && !source.secretRef && !source.remoteFilters.length));
  const repository = openJobRepository(":memory:");
  t.after(() => repository.close());
  const custom = { ...sources[0]!, entryUrl: "https://example.invalid/custom" };
  await repository.registerSource(custom, { actorScope: "local-owner", idempotencyKey: "existing" });
  await assert.rejects(installHostedJobSources(repository, sources.toReversed()), /conflict/u);
  assert.deepEqual(await repository.readSourceDefinitions(), [custom]);
});

test("public session can preview, sync and query an approved board; source writes and another owner's runs stay private", async t => {
  const root = await mkdtemp(join(tmpdir(), "betterme-hosted-sources-"));
  const origins: string[] = ["https://betterme.example.invalid"];
  const agent = createServer((req, res) => {
    assert.equal(req.url, "/api/v1/agent/identity/session");
    const user = req.headers.cookie === "betterme_session=alice" ? "alice" : req.headers.cookie === "betterme_session=bob" ? "bob" : undefined;
    res.end(JSON.stringify({ principal: user ? { id: user, username: user, displayName: user } : null }));
  });
  const agentEndpoint = await listen(agent);

  const boards = hostedJobSources(id);
  const outbound: string[] = [];
  const jobs = await startLocalJobService({ dataDirectory: join(root, "jobs"), allowedOrigins: origins, port: 0, hostedSourceIds: [id] }, {
    initializeRepository: repository => installHostedJobSources(repository, boards),
    createApplication: ({ repository }) => createJobApplication({
      repository, backgroundEnrichment: false, transport: { request: async ({ url }) => {
        outbound.push(url);
        assert.equal(url, sourceUrl);
        return { url, status: 200, headers: { "content-type": "application/json" }, text: JSON.stringify({ jobs: [
          { id: 101, title: "Fixture Software Engineer", content: "Build services.", absolute_url: "https://example.invalid/101" },
          { id: 102, title: "Fixture Accountant", content: "Manage expenses.", absolute_url: "https://example.invalid/102" },
        ] }) };
      } },
    }),
  });

  const gateway = createRuntimeGateway({ root, origins, mode: "docker", agentEndpoint, agentToken: "a".repeat(43),
    jobEndpoint: jobs.url, jobToken: (await readFile(jobs.tokenPath, "utf8")).trim(), hostedSourceIds: [id],
    networkSettingsFile: join(root, "network.json"), health: async () => true });
  const base = await listen(gateway);
  origins.push(base);
  t.after(async () => {
    gateway.closeAllConnections(); gateway.close();
    agent.closeAllConnections(); agent.close();
    await jobs.close();
    await rm(root, { recursive: true, force: true });
  });
  const call = (path: string, payload?: unknown, actor = "alice", key?: string) => new Promise<Response>((resolve, reject) => {
    const req = request(base + "/api/v1/" + path, {
      headers: { ...(actor ? { Cookie: "betterme_session=" + actor } : {}), "Content-Type": "application/json",
        Host: new URL(origins[0]!).host, ...(key ? { "Idempotency-Key": key } : {}), Origin: origins[0]!, "X-BetterMe-Owner": "spoofed" },
      method: payload ? "POST" : "GET",
    }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
    });
    req.on("error", reject);
    req.end(JSON.stringify(payload));
  });
  const runtime = await (await fetch(base + "/__better-me/runtime.js")).text();
  assert.match(runtime, /"hostedSourceIds":\["reviewed-hudl-official"\]/u);
  assert.doesNotMatch(runtime, /jobToken|agentToken/u);
  const sync = "sources/" + id + "/sync";
  const scope = { scope: { roles: ["Engineer"], regions: [], companyNames: [] }, maxRecords: 2 };
  assert.equal((await call(sync, scope, "")).status, 401);
  assert.equal((await call("sources", { source: boards[0] })).status, 403);
  assert.equal((await call("dataset/import", {})).status, 403);
  assert.equal((await call("sources/unauthorized/preview", scope)).status, 403);
  assert.equal((await call("sources/unauthorized/sync", scope)).status, 403);
  assert.equal((await call(sync, { ...scope, entryUrl: "https://example.invalid" }, "alice", "malformed")).status, 400);
  assert.equal(outbound.length, 0);
  const list = await (await call("sources")).json();
  assert.equal(list.value.sources[0].sourceId, id);
  const preview = await (await call("sources/" + id + "/preview", scope)).json();
  assert.equal(preview.value.localMatchedRecords, 1);
  assert.equal((await (await call("atlas/browse", {})).json()).value.dataset.jobs.length, 0);
  const result = await (await call(sync, scope, "alice", "genuine-sync")).json();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.value.run.summary.added, 1);
  assert.equal(result.value.run.actorScope, "owner:alice");
  assert.equal((await (await call(sync, scope, "alice", "genuine-sync")).json()).value.run.runId, result.value.run.runId);
  assert.deepEqual(outbound, [sourceUrl, sourceUrl]);
  const view = (await (await call("atlas/browse", {})).json()).value;
  const query = await (await call("atlas/query", { snapshot: view.snapshot, query: { page: { limit: 10 } } })).json();
  assert.equal(query.value.summary.totalJobs, 1);
  assert.equal(view.dataset.jobs[0].title.value, "Fixture Software Engineer");
  assert.equal((await (await call("runs")).json()).value.length, 1);
  assert.deepEqual((await (await call("runs", undefined, "bob")).json()).value, []);
  await jobs.close();
  const reader = openJobRepository(jobs.databasePath);
  try {
    const snapshot = await reader.readSnapshot();
    assert.equal(snapshot.jobs.length, 1);
    assert.equal(snapshot.snapshots.length, 1);
    await installHostedJobSources(reader, boards);
    assert.equal((await reader.readSnapshot()).revision, snapshot.revision);
  } finally { reader.close(); }
  // A later deployment can revoke the board without deleting accepted evidence.
  const restricted = await startLocalJobService({ dataDirectory: jobs.dataDirectory, allowedOrigins: origins, port: 0, hostedSourceIds: [] });
  try {
    const headers = { Authorization: "Bearer " + (await readFile(restricted.tokenPath, "utf8")).trim(), "Content-Type": "application/json" };
    const sources = await (await fetch(restricted.url + "/api/v1/sources", { headers })).json();
    assert.deepEqual(sources.value.sources, []);
    const history = await (await fetch(restricted.url + "/api/v1/atlas/browse", { headers, method: "POST", body: "{}" })).json();
    assert.equal(history.value.dataset.jobs.length, 1);
    assert.equal(history.value.dataset.sources[0].sourceId, id);
  } finally { await restricted.close(); }
});


test("revoked boards no longer enter background watch requests; local installations keep their selection", async () => {
  const root = await mkdtemp(join(tmpdir(), "betterme-watch-revocation-"));
  const database = join(root, "index.sqlite");
  const setup = openJobRepository(database);
  try { await installHostedJobSources(setup, hostedJobSources(id)); } finally { setup.close(); }
  try {
    for (const hostedSourceIds of [undefined, []]) {
      const repository = openJobRepository(database, { hostedSourceIds });
      const requested: string[] = [];
      const transport: SourceTransport = { request: async ({ url }) => {
        requested.push(url);
        return { url, status: 200, headers: { "content-type": "application/json" }, text: '{"jobs":[]}' };
      } };
      let rounds = 0;
      const watch = createBackgroundJobWatch({
        databasePath: join(root, randomUUID() + ".sqlite"), repository, transport, detailTransport: transport,
        autoStart: false, seed: async (criteria, execution) => {
          rounds++;
          return discoverBoutiqueAtsJobs(criteria, execution);
        },
      });
      try {
        const registry = createToolRegistry([...watch.definitions]);
        const started = await registry.execute("jobs.watch-start", {
          watchId: randomUUID(), watchKey: randomUUID(), config: { criteria: { role: "Software Engineer", skills: [] }, intervalMinutes: 30 },
        }, { requestId: randomUUID(), actorScope: "owner:alice", idempotencyKey: randomUUID(),
          allowedEffects: ["read-index", "local-write"], budget: { requests: 0, bytes: 1_000_000, timeoutMs: 5000 }, signal: new AbortController().signal });
        assert.ok(started.ok);
        await watch.runDue();
        assert.equal(rounds, 1);
        assert.deepEqual(requested, hostedSourceIds ? [] : [sourceUrl]);
      } finally { await watch.stop(); repository.close(); }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
