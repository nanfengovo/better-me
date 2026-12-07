import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { IDBFactory } from "fake-indexeddb";
import { openJobRepository } from "../../job-service/src/repository.ts";
import { startLocalJobService } from "../../job-service/src/lifecycle.ts";
import { syntheticAtlas } from "../../job-service/tests/synthetic-atlas.ts";
import { createAtlasBrowseReader } from "../src/components/atlas/browse-reader.ts";
import {
  ATLAS_BROWSE_CACHE_DB,
  ATLAS_BROWSE_CACHE_STORE,
  createAtlasBrowseIdbCache,
} from "../src/components/atlas/browse-idb-cache.ts";

async function readAllRawIdbRecords(idbFactory: IDBFactory): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const req = idbFactory.open(ATLAS_BROWSE_CACHE_DB, 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ATLAS_BROWSE_CACHE_STORE)) {
        db.close();
        resolve([]);
        return;
      }
      const tx = db.transaction(ATLAS_BROWSE_CACHE_STORE, "readonly");
      const getAll = tx.objectStore(ATLAS_BROWSE_CACHE_STORE).getAll();
      getAll.onerror = () => {
        db.close();
        reject(getAll.error);
      };
      getAll.onsuccess = () => {
        db.close();
        resolve((getAll.result ?? []) as Record<string, unknown>[]);
      };
    };
  });
}

async function waitForIdbRecord(
  idbFactory: IDBFactory,
  predicate: (records: Record<string, unknown>[]) => boolean,
): Promise<Record<string, unknown>[]> {
  const deadline = Date.now() + 2_500;
  while (Date.now() < deadline) {
    const records = await readAllRawIdbRecords(idbFactory);
    if (predicate(records)) return records;
    await delay(15);
  }
  return readAllRawIdbRecords(idbFactory);
}

test(
  "browse-reader IndexedDB cache: hits ~120B unchanged across reloads, applies delta/view fallbacks, and never persists bearer tokens",
  { timeout: 30_000 },
  async () => {
    const dirA = await mkdtemp(join(tmpdir(), "better-me-idb-browse-a-"));
    const dirB = await mkdtemp(join(tmpdir(), "better-me-idb-browse-b-"));
    let serviceA: Awaited<ReturnType<typeof startLocalJobService>> | undefined;
    let serviceB: Awaited<ReturnType<typeof startLocalJobService>> | undefined;
    const idbFactory = new IDBFactory();

    const browseNetworkLog: Array<{ requestBody: string; responseBytes: number; kind?: string }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const response = await originalFetch(input, init);
      if (url.endsWith("/api/v1/atlas/browse")) {
        const clone = response.clone();
        const text = await clone.text();
        let kind: string | undefined;
        try {
          const parsed = JSON.parse(text) as { kind?: string; value?: { kind?: string } };
          kind = parsed.value?.kind ?? parsed.kind;
        } catch {
          kind = undefined;
        }
        browseNetworkLog.push({
          requestBody: typeof init?.body === "string" ? init.body : "",
          responseBytes: Buffer.byteLength(text, "utf8"),
          kind,
        });
      }
      return response;
    };

    try {
      const seed = syntheticAtlas(24);
      const repoA = openJobRepository(join(dirA, "jobs.sqlite"));
      await repoA.importSnapshot(seed, { actorScope: "synthetic", idempotencyKey: "seed-a" });
      repoA.close();

      serviceA = await startLocalJobService({
        dataDirectory: dirA,
        port: 0,
        allowedOrigins: ["http://localhost:5173"],
      });
      const tokenA = (await readFile(serviceA.tokenPath, "utf8")).trim();
      assert.ok(tokenA.length >= 16, "service bearer token must be non-trivial");

      // 1. Cold session: downloads full `view` and writes snapshot to IndexedDB off the critical path
      const session1 = createAtlasBrowseReader({ idbFactory });
      const cold = (await session1.read(serviceA.url, tokenA, { view: "browse" }))!;
      assert.equal(cold.dataset.jobs.length, 24);
      assert.equal(browseNetworkLog.at(-1)?.kind, "view");
      assert.equal(browseNetworkLog.at(-1)?.requestBody, "{}");

      const savedAfterCold = await waitForIdbRecord(idbFactory, (rows) => rows.length === 1);
      assert.equal(savedAfterCold.length, 1);
      const rawRecord = savedAfterCold[0]!;
      assert.equal("token" in rawRecord, false, "raw IDB record must never include a token field");
      assert.equal(
        JSON.stringify(rawRecord).includes(tokenA),
        false,
        "serialized IndexedDB snapshot must never contain the bearer token anywhere",
      );

      // 2. Simulated page reload (brand-new reader with empty in-memory Map, sharing IndexedDB):
      // sends `{ snapshot }` and gets ~120 B `kind: "unchanged"` with working server bindings!
      browseNetworkLog.length = 0;
      const session2 = createAtlasBrowseReader({ idbFactory });
      const warm = (await session2.read(serviceA.url, tokenA, { view: "browse" }))!;
      assert.equal(warm.dataset.jobs.length, 24);
      assert.equal(browseNetworkLog.length, 1);
      assert.equal(browseNetworkLog[0]!.kind, "unchanged");
      assert.ok(
        browseNetworkLog[0]!.responseBytes < 256,
        `expected ~120B unchanged payload on warm reload, got ${browseNetworkLog[0]!.responseBytes}B`,
      );
      assert.match(browseNetworkLog[0]!.requestBody, /"snapshot":"[0-9a-f]{32}"/);

      // Verify hydrated dataset binding supports server-backed query & detail calls
      const pageRes = await session2.query(warm.dataset, { mapLevel: "location", page: { limit: 10 } }, {}, {});
      assert.equal(pageRes.summary.totalJobs, 24);
      assert.equal(pageRes.page.items.length, 10);
      const evidence = await session2.detail(warm.dataset, seed.jobs[0]!.id);
      assert.equal(evidence?.job.id, seed.jobs[0]!.id);

      // 3. Background ingestion while tab was closed -> reload receives compact `kind: "delta"` and updates IDB
      const importRes = await originalFetch(`${serviceA.url}/api/v1/dataset/import`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenA}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "delta-ingest",
        },
        body: JSON.stringify({ dataset: syntheticAtlas(3, "delta") }),
      });
      assert.equal(importRes.status, 200);

      browseNetworkLog.length = 0;
      const session3 = createAtlasBrowseReader({ idbFactory });
      const afterDelta = (await session3.read(serviceA.url, tokenA, { view: "browse" }))!;
      assert.equal(browseNetworkLog.at(-1)?.kind, "delta");
      assert.equal(afterDelta.dataset.jobs.length, 27);

      await waitForIdbRecord(
        idbFactory,
        (rows) => (rows[0]?.dataset as { jobs?: unknown[] } | undefined)?.jobs?.length === 27,
      );

      // 4. Server restart with a brand-new unknown snapshot ID -> gracefully falls back to `kind: "view"`
      const portA = new URL(serviceA.url).port;
      await serviceA.close();
      serviceA = undefined;

      const repoB = openJobRepository(join(dirB, "jobs.sqlite"));
      await repoB.importSnapshot(syntheticAtlas(9, "restarted"), {
        actorScope: "synthetic",
        idempotencyKey: "seed-b",
      });
      repoB.close();
      serviceB = await startLocalJobService({
        dataDirectory: dirB,
        port: Number(portA),
        allowedOrigins: ["http://localhost:5173"],
      });
      const tokenB = (await readFile(serviceB.tokenPath, "utf8")).trim();

      browseNetworkLog.length = 0;
      const session4 = createAtlasBrowseReader({ idbFactory });
      const afterRestart = (await session4.read(serviceB.url, tokenB, { view: "browse" }))!;
      assert.equal(browseNetworkLog.at(-1)?.kind, "view");
      assert.equal(afterRestart.dataset.jobs.length, 9);
      const savedAfterRestart = await waitForIdbRecord(
        idbFactory,
        (rows) => (rows[0]?.dataset as { jobs?: unknown[] } | undefined)?.jobs?.length === 9,
      );
      assert.equal(JSON.stringify(savedAfterRestart).includes(tokenB), false);

      // 5. Disabled IndexedDB (`idbFactory: null`) falls back cleanly without throwing
      const sessionNoIdb = createAtlasBrowseReader({ idbFactory: null });
      const fallbackResult = (await sessionNoIdb.read(serviceB.url, tokenB, { view: "browse" }))!;
      assert.equal(fallbackResult.dataset.jobs.length, 9);
    } finally {
      globalThis.fetch = originalFetch;
      await serviceA?.close();
      await serviceB?.close();
      await rm(dirA, { recursive: true, force: true });
      await rm(dirB, { recursive: true, force: true });
    }
  },
);

test("browse-idb-cache: enforces max-2 LRU eviction by endpoint and evicts corrupted records", async () => {
  const idbFactory = new IDBFactory();
  const cache = createAtlasBrowseIdbCache(idbFactory);
  const sample = await (async () => {
    const dir = await mkdtemp(join(tmpdir(), "better-me-idb-lru-"));
    let svc: Awaited<ReturnType<typeof startLocalJobService>> | undefined;
    try {
      const repo = openJobRepository(join(dir, "jobs.sqlite"));
      await repo.importSnapshot(syntheticAtlas(2), { actorScope: "synthetic", idempotencyKey: "lru" });
      repo.close();
      svc = await startLocalJobService({ dataDirectory: dir, port: 0, allowedOrigins: ["http://localhost:5173"] });
      const tok = (await readFile(svc.tokenPath, "utf8")).trim();
      const reader = createAtlasBrowseReader({ idbFactory: null });
      return (await reader.read(svc.url, tok, { view: "browse" }))!.dataset;
    } finally {
      await svc?.close();
      await rm(dir, { recursive: true, force: true });
    }
  })();

  await cache.write({ endpoint: "http://127.0.0.1:15101", snapshot: "1".repeat(32), epoch: "a".repeat(32), savedAt: 1000, bytes: 512, dataset: sample });
  await delay(5);
  await cache.write({ endpoint: "http://127.0.0.1:15102", snapshot: "2".repeat(32), epoch: "b".repeat(32), savedAt: 2000, bytes: 512, dataset: sample });
  await delay(5);
  await cache.write({ endpoint: "http://127.0.0.1:15103", snapshot: "3".repeat(32), epoch: "c".repeat(32), savedAt: 3000, bytes: 512, dataset: sample });

  const rawRows = await readAllRawIdbRecords(idbFactory);
  assert.equal(rawRows.length, 2, "LRU cap must retain at most 2 endpoint entries");
  assert.equal(await cache.read("http://127.0.0.1:15101"), undefined, "oldest endpoint must be evicted");
  assert.equal((await cache.read("http://127.0.0.1:15102"))?.snapshot, "2".repeat(32));
  assert.equal((await cache.read("http://127.0.0.1:15103"))?.snapshot, "3".repeat(32));

  // Inject an unexpected `token` property directly into IDB and confirm read() rejects & purges it
  await new Promise<void>((resolve, reject) => {
    const req = idbFactory.open(ATLAS_BROWSE_CACHE_DB, 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(ATLAS_BROWSE_CACHE_STORE, "readwrite");
      tx.objectStore(ATLAS_BROWSE_CACHE_STORE).put({
        endpoint: "http://127.0.0.1:15102",
        snapshot: "2".repeat(32),
        epoch: "b".repeat(32),
        savedAt: Date.now(),
        bytes: 512,
        dataset: sample,
        token: "leaked-secret",
      });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });

  assert.equal(await cache.read("http://127.0.0.1:15102"), undefined, "tainted record with extra keys must be rejected");
  await waitForIdbRecord(idbFactory, (rows) => rows.length === 1);
  const remaining = await readAllRawIdbRecords(idbFactory);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]?.endpoint, "http://127.0.0.1:15103");
});

test("browse-idb-cache: isolates cached snapshots and LRU eviction strictly per ownerId", async () => {
  const idbFactory = new IDBFactory();
  const cache = createAtlasBrowseIdbCache(idbFactory);
  const sample = await (async () => {
    const dir = await mkdtemp(join(tmpdir(), "better-me-idb-owner-"));
    let svc: Awaited<ReturnType<typeof startLocalJobService>> | undefined;
    try {
      const repo = openJobRepository(join(dir, "jobs.sqlite"));
      await repo.importSnapshot(syntheticAtlas(2), { actorScope: "synthetic", idempotencyKey: "owner-iso" });
      repo.close();
      svc = await startLocalJobService({ dataDirectory: dir, port: 0, allowedOrigins: ["http://localhost:5173"] });
      const tok = (await readFile(svc.tokenPath, "utf8")).trim();
      const reader = createAtlasBrowseReader({ idbFactory: null });
      return (await reader.read(svc.url, tok, { view: "browse" }))!.dataset;
    } finally {
      await svc?.close();
      await rm(dir, { recursive: true, force: true });
    }
  })();

  const sharedEndpoint = "http://127.0.0.1:15201";
  await cache.write({
    endpoint: sharedEndpoint,
    ownerId: "user-alice",
    snapshot: "a".repeat(32),
    epoch: "1".repeat(32),
    savedAt: 1000,
    bytes: 512,
    dataset: sample,
  });

  // User Bob reading the exact same endpoint must NOT see Alice's cached snapshot
  assert.equal(await cache.read(sharedEndpoint, "user-bob"), undefined);
  assert.equal(await cache.read(sharedEndpoint), undefined);
  assert.equal((await cache.read(sharedEndpoint, "user-alice"))?.snapshot, "a".repeat(32));

  // Bob writing 3 endpoints triggers Bob's per-owner max-2 LRU without evicting Alice's entry
  await cache.write({ endpoint: "http://127.0.0.1:15201", ownerId: "user-bob", snapshot: "b".repeat(32), epoch: "2".repeat(32), savedAt: 2000, bytes: 512, dataset: sample });
  await cache.write({ endpoint: "http://127.0.0.1:15202", ownerId: "user-bob", snapshot: "c".repeat(32), epoch: "3".repeat(32), savedAt: 3000, bytes: 512, dataset: sample });
  await cache.write({ endpoint: "http://127.0.0.1:15203", ownerId: "user-bob", snapshot: "d".repeat(32), epoch: "4".repeat(32), savedAt: 4000, bytes: 512, dataset: sample });

  assert.equal((await cache.read(sharedEndpoint, "user-alice"))?.snapshot, "a".repeat(32), "Alice's cache entry must survive Bob's LRU eviction");
  assert.equal(await cache.read("http://127.0.0.1:15201", "user-bob"), undefined, "Bob's oldest endpoint must be evicted");
  assert.equal((await cache.read("http://127.0.0.1:15203", "user-bob"))?.snapshot, "d".repeat(32));
});
