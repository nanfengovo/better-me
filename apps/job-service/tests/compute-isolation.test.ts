import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { openJobRepository, RepositoryError } from "../src/repository.ts";
import { startJobApplicationRuntime } from "../src/application-runtime.ts";
import { createAtlasBrowse } from "../src/browse.ts";
import { createJobHttpServer } from "../src/http.ts";
import { syntheticAtlas } from "./synthetic-atlas.ts";

test("WAL read-only lane reads a coherent committed snapshot while the writer holds its transaction", async () => {
  const directory = await mkdtemp(join(tmpdir(), "better-me-wal-reader-"));
  const path = join(directory, "jobs.sqlite");
  const writer = openJobRepository(path);
  let reader: ReturnType<typeof openJobRepository> | undefined, raw: DatabaseSync | undefined;
  try {
    await writer.importSnapshot(syntheticAtlas(3), { actorScope: "synthetic", idempotencyKey: "seed" });
    reader = openJobRepository(path, { readOnly: true });
    raw = new DatabaseSync(path); raw.exec("BEGIN IMMEDIATE; UPDATE metadata SET value='2' WHERE key='revision';");
    assert.equal((await reader.readSnapshot()).revision, 1);
    raw.exec("COMMIT");
    assert.equal((await reader.readSnapshot()).revision, 2);
    await assert.rejects(reader.importSnapshot(syntheticAtlas(1, "forbidden"), { actorScope: "synthetic", idempotencyKey: "forbidden" }), error => error instanceof RepositoryError);
    assert.equal((await writer.readSnapshot()).jobs.length, 3);
  } finally { raw?.close(); reader?.close(); writer.close(); await rm(directory, { recursive: true, force: true }); }
});

test("browse captures its epoch, revision and rows together while a separate WAL writer keeps committing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "better-me-browse-commits-"));
  const path = join(directory, "jobs.sqlite"), writer = openJobRepository(path);
  const reader = openJobRepository(path, { readOnly: true });
  const sql = new DatabaseSync(path);
  try {
    await writer.importSnapshot(syntheticAtlas(3), { actorScope: "synthetic", idempotencyKey: "seed" });
    let captures = 0;
    const browse = createAtlasBrowse({
      ...reader,
      async syncSnapshot(input, paged) {
        const before = await reader.syncSnapshot(input, paged);
        sql.exec("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'");
        return before;
      },
      async captureBrowseSnapshot(filter) {
        captures++;
        const captured = await reader.captureBrowseSnapshot(filter);
        assert.equal(captured.source.revision, captured.cursor.revision);
        return captured;
      },
    });
    const first = await browse.read({});
    assert.equal(first.kind, "view");
    if (first.kind !== "view") return;
    assert.equal(first.dataset.revision, 2);
    assert.equal(first.dataset.jobs.length, 3);
    await writer.importSnapshot(syntheticAtlas(1, "next"), { actorScope: "synthetic", idempotencyKey: "next" });
    const next = await browse.read({ snapshot: first.snapshot });
    assert.equal(next.kind, "delta");
    if (next.kind === "delta") {
      assert.equal(next.revision, 4);
      assert.equal(next.upserts.jobs.length, 1);
    }
    assert.equal(captures, 2);
  } finally { sql.close(); reader.close(); writer.close(); await rm(directory, { recursive: true, force: true }); }
});

test("a one-job import writes only its changed base origins and leaves other source evidence intact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "better-me-incremental-origins-"));
  const path = join(directory, "jobs.sqlite"), repository = openJobRepository(path);
  try {
    await repository.importSnapshot(syntheticAtlas(30), { actorScope: "synthetic", idempotencyKey: "seed" });
    const before = await repository.readProjectionSnapshot();
    const raw = new DatabaseSync(path);
    raw.exec("CREATE TRIGGER unrelated_base_job BEFORE UPDATE ON base_jobs WHEN OLD.id LIKE 'job-scale-%' BEGIN SELECT RAISE(ABORT, 'unrelated base job rewritten'); END; CREATE TRIGGER unrelated_base_location BEFORE UPDATE ON base_locations WHEN OLD.id LIKE 'location-scale-%' BEGIN SELECT RAISE(ABORT, 'unrelated base location rewritten'); END;");
    raw.close();
    await repository.importSnapshot(syntheticAtlas(1, "new"), { actorScope: "synthetic", idempotencyKey: "delta", expectedRevision: 1 });
    const after = await repository.readProjectionSnapshot();
    assert.equal(after.jobs.length, 31);
    for (const table of ["jobs", "locations", "observations", "snapshots"] as const) assert.deepEqual(after[table].filter(value => before[table].some(previous => previous.id === value.id)), before[table]);
  } finally { repository.close(); await rm(directory, { recursive: true, force: true }); }
});

test("isolated runtime preserves CAS, exact idempotent receipts, cancellation and shutdown gating", async () => {
  const directory = await mkdtemp(join(tmpdir(), "better-me-runtime-"));
  const runtime = await startJobApplicationRuntime({ databasePath: join(directory, "jobs.sqlite"), config: { dataDirectory: directory, allowedOrigins: ["http://localhost:5296"] } });
  const context = (key: string) => ({ requestId: key, actorScope: "synthetic-owner", signal: new AbortController().signal, budget: { requests: 0, bytes: 64 * 1024 * 1024, timeoutMs: 30_000 }, allowedEffects: ["read-index", "local-write"] as const, idempotencyKey: key });
  try {
    const input = { dataset: syntheticAtlas(3), expectedRevision: 0 };
    const first = await runtime.registry.execute("jobs.import-public", input, context("write"));
    assert.equal(first.ok, true);
    assert.deepEqual(await runtime.registry.execute("jobs.import-public", input, context("write")), first);
    const stale = await runtime.registry.execute("jobs.import-public", { dataset: syntheticAtlas(1, "stale"), expectedRevision: 0 }, context("stale"));
    assert.equal(stale.ok, false); if (!stale.ok) assert.equal(stale.error.code, "stale-version");
    const cancelled = new AbortController(); cancelled.abort();
    const aborted = await runtime.registry.execute("jobs.import-public", { dataset: syntheticAtlas(1, "cancelled"), expectedRevision: 1 }, { ...context("cancelled"), signal: cancelled.signal });
    assert.equal(aborted.ok, false); if (!aborted.ok) assert.equal(aborted.error.code, "cancelled");
    const read = await runtime.registry.execute<{ jobs: unknown[] }>("jobs.export-public", {}, context("read"));
    assert.equal(read.ok, true); if (read.ok) assert.equal(read.value.jobs.length, 3);
    const views = await Promise.all(Array.from({ length: 4 }, (_, index) => runtime.registry.execute<{ snapshot: string }>("jobs.browse", {}, context(`browse-${index}`))));
    assert.ok(views.every(view => view.ok));
    const snapshot = views[0]!.ok ? views[0]!.value.snapshot : "";
    assert.ok(views.every(view => view.ok && view.value.snapshot === snapshot), "concurrent readers share a captured browse identity");
    const pages = await Promise.all(Array.from({ length: 4 }, (_, index) => runtime.registry.execute<{ summary: { totalJobs: number } }>("jobs.browse-query", { snapshot, query: {} }, context(`page-${index}`))));
    assert.ok(pages.every(page => page.ok && page.value.summary.totalJobs === 3), "parallel browse calls must stay on their owning read lane");
    await runtime.shutdown();
    assert.equal((await runtime.registry.execute("jobs.export-public", {}, context("closed"))).ok, false);
  } finally { await runtime.shutdown(); await rm(directory, { recursive: true, force: true }); }
});

test("runtime startup failure fails closed rather than opening an unisolated fallback", async () => {
  const directory = await mkdtemp(join(tmpdir(), "better-me-runtime-failure-"));
  try {
    await assert.rejects(startJobApplicationRuntime({ databasePath: join(directory, "missing", "jobs.sqlite"), config: { dataDirectory: directory, allowedOrigins: ["http://localhost:5296"] } }));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("read worker failure degrades health, preserves the writer and replaces old snapshot handles", async () => {
  const directory = await mkdtemp(join(tmpdir(), "better-me-reader-recovery-"));
  const readers: Worker[] = [];
  const warmup: boolean[] = [];
  const replacementPermit = new Int32Array(new SharedArrayBuffer(4));
  const token = "synthetic-reader-failure-token-1234567890";
  const allowedOrigins = ["http://localhost:5296"];
  const runtime = await startJobApplicationRuntime({ databasePath: join(directory, "jobs.sqlite"), config: { dataDirectory: directory, allowedOrigins } }, (entry, options) => {
    const readOnly = options.workerData.readOnly;
    const replacing = readOnly && readers.length >= 2;
    const wrapper = "import { workerData } from 'node:worker_threads'; "
      + "Atomics.wait(workerData.replacementPermit, 0, 0, 30_000); "
      + `await import(${JSON.stringify(entry.href)});`;
    const worker = replacing
      ? new Worker(new URL(`data:text/javascript,${encodeURIComponent(wrapper)}`), { ...options, workerData: { ...options.workerData, replacementPermit } })
      : new Worker(entry, options);
    if (readOnly) { readers.push(worker); warmup.push(options.workerData.warmSnapshotWhenIdle); }
    return worker;
  });
  const http = createJobHttpServer({ ...runtime, token, allowedOrigins, port: 0 });
  const { url } = await http.listen();
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const get = (path: string) => fetch(url + path, { headers });
  const post = (path: string, body: object, key?: string) => fetch(url + path, {
    method: "POST", body: JSON.stringify(body), headers: { ...headers, ...(key ? { "Idempotency-Key": key } : {}) },
  });
  const allowReplacement = () => { Atomics.store(replacementPermit, 0, 1); Atomics.notify(replacementPermit, 0); };
  try {
    assert.deepEqual(warmup, [true, false]);
    const firstImport = { dataset: syntheticAtlas(3), expectedRevision: 0 };
    const initial = await post("/api/v1/dataset/import", firstImport, "reader-recovery-seed");
    assert.equal(initial.status, 200);
    const receipt = await initial.json();
    const browse = await post("/api/v1/atlas/browse", {});
    assert.equal(browse.status, 200);
    const { snapshot } = (await browse.json()).value;
    const baseline = await post("/api/v1/dataset/baseline", {});
    assert.equal(baseline.status, 200);
    const { next: baselinePage } = (await baseline.json()).value;
    assert.ok(baselinePage);

    await readers[0]!.terminate();
    const degraded = await get("/healthz");
    const state = await degraded.json();
    assert.equal(degraded.status, 503);
    assert.equal(state.status, "degraded");
    assert.equal(state.writerReady, true);
    assert.deepEqual(state.readers, { ready: 1, total: 2 });
    const failedOverQuery = await post("/api/v1/atlas/query", { snapshot, query: {} });
    assert.equal(failedOverQuery.status, 409);
    assert.equal((await failedOverQuery.json()).error.code, "stale-version");
    const failedOverBrowse = await post("/api/v1/atlas/browse", {});
    assert.equal(failedOverBrowse.status, 200);
    assert.equal((await failedOverBrowse.json()).value.dataset.jobs.length, 3);
    const healthyReader = await get("/api/v1/dataset/export");
    assert.equal(healthyReader.status, 200);
    assert.equal((await healthyReader.json()).value.jobs.length, 3);
    const replay = await post("/api/v1/dataset/import", firstImport, "reader-recovery-seed");
    assert.equal(replay.status, 200);
    assert.deepEqual((await replay.json()).value, receipt.value);
    const newWrite = await post("/api/v1/dataset/import", { dataset: syntheticAtlas(1, "new") }, "reader-recovery-new");
    assert.equal(newWrite.status, 200);

    allowReplacement();
    const deadline = performance.now() + 15_000;
    let healthy = false;
    do {
      const response = await get("/healthz");
      healthy = response.ok;
      await response.body?.cancel();
      if (!healthy) await delay(25);
    } while (!healthy && performance.now() < deadline);
    assert.ok(healthy, "the replacement reader becomes ready");
    assert.equal(readers.length, 3);
    const stale = await post("/api/v1/atlas/query", { snapshot, query: {} });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error.code, "stale-version");
    const expired = await post("/api/v1/dataset/baseline", { page: baselinePage });
    assert.equal(expired.status, 200);
    assert.equal((await expired.json()).value.kind, "expired");
    const refreshed = await post("/api/v1/atlas/browse", { snapshot });
    assert.equal(refreshed.status, 200);
    const { value } = await refreshed.json();
    assert.equal(value.kind, "view");
    assert.notEqual(value.snapshot, snapshot);
    assert.equal(value.dataset.jobs.length, 4);
  } finally {
    allowReplacement();
    await Promise.all([http.close(), runtime.shutdown()]);
    await rm(directory, { recursive: true, force: true });
  }
});
