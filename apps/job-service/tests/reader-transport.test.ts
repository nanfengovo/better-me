import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { startJobApplicationRuntime } from "../src/application-runtime.ts";
import { openJobRepository } from "../src/repository.ts";
import { createJobHttpServer } from "../src/http.ts";
import { syntheticAtlas } from "./synthetic-atlas.ts";

const context = (id: string, actorScope = "local-owner") => ({
  requestId: id, actorScope, signal: new AbortController().signal,
  budget: { requests: 0, bytes: 64 * 1024 * 1024, timeoutMs: 30_000 },
  allowedEffects: ["read-index", "local-write"] as const,
});

test("non-default owner sync calls stay on the baseline reader even with overlapping requests", async t => {
  const dir = await mkdtemp(join(tmpdir(), "bm-owner-affinity-"));
  const targets = new Map<string, Worker>();
  const runtime = await startJobApplicationRuntime({
    databasePath: join(dir, "jobs.sqlite"), config: { dataDirectory: dir, allowedOrigins: [] },
  }, (url, opts) => {
    const worker = new Worker(url, opts);
    const post = worker.postMessage.bind(worker);
    worker.postMessage = message => {
      if (message.type === "execute") targets.set(message.context.requestId, worker);
      post(message);
    };
    return worker;
  });
  t.after(async () => {
    await runtime.shutdown();
    await rm(dir, { recursive: true, force: true });
  });
  const tools = ["jobs.browse", "jobs.sync-public", "jobs.sync-pages", "jobs.sync-public"];
  const results = await Promise.all(tools.map((tool, i) => runtime.registry.execute(tool, {}, context("r"+i, "owner:synthetic"))));
  assert.ok(results.every(r => r.ok));
  assert.equal(targets.size, 4);
  assert.equal(new Set(targets.values()).size, 1);
  await Promise.all([0, 1].map(i => runtime.registry.execute("jobs.sync-public", {}, context("local"+i))));
  assert.notEqual(targets.get("local0"), targets.get("local1"));
});

test("a warm compressed browse view returned through a real worker retains its payload and a fresh envelope", async t => {
  const dir = await mkdtemp(join(tmpdir(), "bm-worker-browse-"));
  const token = "synthetic-reader-compression-123456";
  const repo = openJobRepository(join(dir, "jobs.sqlite"));
  try {
    await repo.importSnapshot(syntheticAtlas(40), { actorScope: "local-owner", idempotencyKey: "seed" });
    for (let i=0; i<6; i++) if (!(await repo.processEnrichmentBatch({ actorScope: "local-owner", limit: 16 })).processed) break;
  } finally { repo.close(); }
  const runtime = await startJobApplicationRuntime({
    databasePath: join(dir, "jobs.sqlite"), config: { dataDirectory: dir, allowedOrigins: [] },
  });
  const transfers: number[] = [];
  const registry = {
    ...runtime.registry,
    async executeSerialized(...args: Parameters<typeof runtime.registry.executeSerialized>) {
      const result = await runtime.registry.executeSerialized(...args);
      transfers.push(result.json.length);
      return result;
    },
  };
  const server = createJobHttpServer({ registry, port: 0, token, allowedOrigins: [] });
  t.after(async () => {
    await server.close();
    await runtime.shutdown();
    await rm(dir, { recursive: true, force: true });
  });
  const { url } = await server.listen();
  for (const encoding of ["gzip", "br"]) {
    const read = async () => {
      const response = await fetch(url + "/api/v1/atlas/browse", { method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Accept-Encoding": encoding }, body: "{}" });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-encoding"), encoding);
      return response.json();
    };
    const first = await read();
    const second = await read();
    assert.equal(first.value.dataset.jobs.length, 40);
    assert.deepEqual(second.value, first.value);
    assert.notEqual(second.requestId, first.requestId);
    assert.ok(transfers.at(-2)! > 1024);
    assert.equal(transfers.at(-1), 0, "only the per-request envelope should cross the worker boundary on a cache hit");
  }
});

test("an in-flight cache hit retains the negotiated bytes even after five other browse revisions", async () => {
  const token = "synthetic-cache-eviction-1234567890";
  let announce!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { announce = resolve; });
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const registry: Parameters<typeof createJobHttpServer>[0]["registry"] = {
    async execute() { throw new Error("unexpected fallback"); },
    async executeSerialized(_name, _input, ctx, options) {
      const snapshot = (ctx.requestId === "pending" ? "1" : ctx.requestId).padStart(32, "0");
      const prefix = JSON.stringify({ ok: true, requestId: ctx.requestId }).slice(0, -1);
      if (ctx.requestId === "pending") {
        assert.ok(options?.knownBrowseSnapshots?.includes(snapshot));
        announce();
        await wait;
        return { ok: true, json: new Uint8Array(), browseViewHit: { snapshotId: snapshot, prefix: Buffer.from(prefix) } };
      }
      const value = { protocol: "better-me/atlas-browse-v1", kind: "view", snapshot, body: "合成".repeat(2500) };
      return { ok: true, json: JSON.stringify({ ok: true, requestId: ctx.requestId, value }) };
    },
  };
  const server = createJobHttpServer({ registry, port: 0, token, allowedOrigins: [] });
  const { url } = await server.listen();
  try {
    const read = async (id: string) => (await fetch(url + "/api/v1/atlas/browse", { method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Accept-Encoding": "gzip", "X-Request-Id": id },
      body: "{}", signal: AbortSignal.timeout(8000) })).json();
    const first = await read("1");
    const pending = read("pending");
    await Promise.race([started, pending.then(() => assert.fail("request did not use its cache"))]);
    for (let i=2; i<=6; i++) await read(String(i));
    resume();
    assert.deepEqual(await pending, { ...first, requestId: "pending" });
  } finally { resume(); await server.close(); }
});

test("a large export respects disabled encodings and delivers bounded streamed bytes", async () => {
  const token = "synthetic-transport-test-1234567890";
  const body = Buffer.from(JSON.stringify({ ok: true, value: "合成数据".repeat(300000) }));
  const server = createJobHttpServer({ registry: {
    async execute() { throw new Error("unexpected fallback"); },
    async executeSerialized() { return { ok: true, json: body }; },
  }, token, port: 0, allowedOrigins: [] });
  const { url } = await server.listen();
  try {
    for (const [accepted, expected] of [["br;q=0, gzip;q=1", "gzip"], ["gzip;q=0, br;q=0", null], ["br, gzip;q=0.5", "br"]] as const) {
      const result = await fetch(url + "/api/v1/dataset/export", {
        headers: { Authorization: "Bearer " + token, "Accept-Encoding": accepted },
      });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("content-encoding"), expected);
      if (expected) assert.equal(result.headers.get("transfer-encoding"), "chunked");
      assert.ok(body.equals(new Uint8Array(await result.arrayBuffer())));
    }
  } finally { await server.close(); }
});
