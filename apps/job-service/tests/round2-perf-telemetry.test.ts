import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { startJobApplicationRuntime } from "../src/application-runtime.js";
import { createJobApplication } from "../src/application.js";
import { createJobHttpServer } from "../src/http.js";
import { openJobRepository } from "../src/repository.js";
import { recordSqliteQuery } from "../src/telemetry.js";
import { syntheticAtlas } from "./synthetic-atlas.js";

function rawHttpPost(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; rawBody: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      url,
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Length": String(Buffer.byteLength(body)),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            rawBody: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

test("atlas/browse serves valid RFC 7932 Brotli suffix-cached responses, falls back to gzip, and exposes Server-Timing + /api/v1/perf", async () => {
  const repository = openJobRepository(":memory:");
  const app = createJobApplication({ repository, backgroundEnrichment: false });
  const token = "synthetic-round2-browse-perf-token-1234567890";
  const origin = "http://localhost:5173";
  const server = createJobHttpServer({ registry: app.registry, health: app.health, token, allowedOrigins: [origin], port: 0 });

  try {
    const seed = syntheticAtlas(48);
    for (const job of seed.jobs) {
      job.description += "\n" + "Distributed TypeScript systems engineering ".repeat(120);
    }
    for (const snapshot of seed.snapshots) {
      snapshot.text = seed.jobs.find((job) => job.selectedSnapshotId === snapshot.id)!.description;
      snapshot.contentHash = createHash("sha256").update(snapshot.text).digest("hex");
      const observation = seed.observations.find((row) => row.id === snapshot.observationId)!;
      observation.contentHash = snapshot.contentHash;
      observation.rawText = snapshot.text;
    }
    await repository.importSnapshot(seed, { actorScope: "synthetic", idempotencyKey: "seed-r2" });

    const { url } = await server.listen();
    const baseHeaders = {
      Authorization: `Bearer ${token}`,
      Origin: origin,
      "Content-Type": "application/json",
    };

    // 1. Verify raw Brotli decompression across cold + warm hits with min, UUID, and max-length requestIds
    const requestIds = [
      "a",
      "550e8400-e29b-41d4-a716-446655440000",
      "req_" + "z".repeat(146),
    ];
    let baselineSnapshotId = "";
    for (const reqId of requestIds) {
      const res = await rawHttpPost(
        `${url}/api/v1/atlas/browse`,
        { ...baseHeaders, "Accept-Encoding": "br, gzip", "X-Request-Id": reqId },
        "{}",
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers["content-encoding"], "br");
      assert.equal(Number(res.headers["content-length"]), res.rawBody.byteLength);
      const serverTiming = String(res.headers["server-timing"] ?? "");
      assert.match(serverTiming, /app;dur=\d+(\.\d+)?/);
      assert.match(String(res.headers["access-control-expose-headers"] ?? ""), /Server-Timing/i);

      const decompressed = brotliDecompressSync(res.rawBody).toString("utf8");
      const parsed = JSON.parse(decompressed) as {
        ok: boolean;
        requestId: string;
        value: { kind: string; snapshot: string; dataset: { jobs: unknown[] } };
      };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.requestId, reqId);
      assert.equal(parsed.value.kind, "view");
      assert.equal(parsed.value.dataset.jobs.length, 48);
      if (!baselineSnapshotId) baselineSnapshotId = parsed.value.snapshot;
      else assert.equal(parsed.value.snapshot, baselineSnapshotId);
    }

    // 2. Verify native fetch() transparent Brotli decompression
    const nativeFetchRes = await fetch(`${url}/api/v1/atlas/browse`, {
      method: "POST",
      headers: { ...baseHeaders, "X-Request-Id": "native-fetch-check" },
      body: "{}",
    });
    assert.equal(nativeFetchRes.status, 200);
    assert.match(nativeFetchRes.headers.get("server-timing") ?? "", /app;dur=/);
    const nativeJson = (await nativeFetchRes.json()) as { ok: boolean; requestId: string; value: { snapshot: string } };
    assert.equal(nativeJson.ok, true);
    assert.equal(nativeJson.requestId, "native-fetch-check");
    assert.equal(nativeJson.value.snapshot, baselineSnapshotId);

    // 3. Verify gzip fallback when client only accepts gzip
    const gzipRes = await rawHttpPost(
      `${url}/api/v1/atlas/browse`,
      { ...baseHeaders, "Accept-Encoding": "gzip", "X-Request-Id": "gzip-fallback-id" },
      "{}",
    );
    assert.equal(gzipRes.status, 200);
    assert.equal(gzipRes.headers["content-encoding"], "gzip");
    const gzipParsed = JSON.parse(gunzipSync(gzipRes.rawBody).toString("utf8")) as { requestId: string; value: { snapshot: string } };
    assert.equal(gzipParsed.requestId, "gzip-fallback-id");
    assert.equal(gzipParsed.value.snapshot, baselineSnapshotId);

    // 4. Record a synthetic >20ms slow SQLite query and verify /api/v1/perf telemetry contract & auth
    recordSqliteQuery("SELECT id,document FROM synthetic_slow_scan", 34.56);
    assert.equal((await fetch(`${url}/api/v1/perf`, { headers: { Origin: origin } })).status, 401);

    const perfRes = await fetch(`${url}/api/v1/perf`, {
      headers: { Authorization: `Bearer ${token}`, Origin: origin },
    });
    assert.equal(perfRes.status, 200);
    assert.match(perfRes.headers.get("server-timing") ?? "", /app;dur=/);
    const perf = (await perfRes.json()) as {
      service: string;
      timestamp: string;
      uptimeSec: number;
      memory: { rssMB: number; heapUsedMB: number; heapTotalMB: number; externalMB: number };
      eventLoop: { minMs: number; p50Ms: number; p95Ms: number; p99Ms: number; maxMs: number };
      routes: Array<{ route: string; count: number; p50Ms: number; p95Ms: number; p99Ms: number; maxMs: number; avgBytes: number; errors: number }>;
      sqliteSlowQueries: Array<{ label: string; durationMs: number; timestamp: string }>;
    };
    assert.equal(perf.service, "job-service");
    assert.ok(Number.isFinite(Date.parse(perf.timestamp)));
    assert.ok(perf.uptimeSec >= 0);
    assert.ok(perf.memory.rssMB > 0 && perf.memory.heapUsedMB > 0);
    assert.ok(perf.eventLoop.minMs >= 0 && perf.eventLoop.maxMs >= perf.eventLoop.minMs);
    const browseRoute = perf.routes.find((r) => r.route === "POST /api/v1/atlas/browse");
    assert.ok(browseRoute, "expected POST /api/v1/atlas/browse in telemetry routes");
    assert.ok(browseRoute.count >= 5);
    assert.ok(browseRoute.avgBytes > 0);
    assert.ok(perf.sqliteSlowQueries.some((q) => q.label.includes("synthetic_slow_scan") && q.durationMs >= 34));
  } finally {
    await server.close();
    await app.shutdown();
    repository.close();
  }
});

test("worker-lane startJobApplicationRuntime fast-paths warm atlas/browse hits without re-transferring full JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-r2-worker-browse-"));
  const dbPath = join(dir, "jobs.sqlite");
  const seedRepo = openJobRepository(dbPath);
  const seed = syntheticAtlas(32);
  for (const job of seed.jobs) job.description += "\n" + "Worker lane zero-copy suffix test ".repeat(80);
  for (const snapshot of seed.snapshots) {
    snapshot.text = seed.jobs.find((job) => job.selectedSnapshotId === snapshot.id)!.description;
    snapshot.contentHash = createHash("sha256").update(snapshot.text).digest("hex");
    const observation = seed.observations.find((row) => row.id === snapshot.observationId)!;
    observation.contentHash = snapshot.contentHash;
    observation.rawText = snapshot.text;
  }
  await seedRepo.importSnapshot(seed, { actorScope: "synthetic", idempotencyKey: "seed-worker" });
  seedRepo.close();

  const runtime = await startJobApplicationRuntime({
    databasePath: dbPath,
    config: { dataDirectory: dir, host: "127.0.0.1", port: 0, allowedOrigins: ["http://localhost:5173"] },
  });
  const token = "synthetic-round2-worker-token-1234567890";
  const origin = "http://localhost:5173";
  const server = createJobHttpServer({ registry: runtime.registry, health: runtime.health, token, allowedOrigins: [origin], port: 0 });
  const { url } = await server.listen();
  const baseHeaders = { Authorization: `Bearer ${token}`, Origin: origin, "Content-Type": "application/json" };
  try {
    const cold = await rawHttpPost(`${url}/api/v1/atlas/browse`, { ...baseHeaders, "Accept-Encoding": "br, gzip", "X-Request-Id": "w-cold" }, "{}");
    assert.equal(cold.status, 200);
    assert.equal(cold.headers["content-encoding"], "br");
    const coldData = JSON.parse(brotliDecompressSync(cold.rawBody).toString("utf8")) as { requestId: string; value: { snapshot: string; dataset: { jobs: unknown[] } } };
    assert.equal(coldData.requestId, "w-cold");
    assert.equal(coldData.value.dataset.jobs.length, 32);

    const warm = await rawHttpPost(`${url}/api/v1/atlas/browse`, { ...baseHeaders, "Accept-Encoding": "br, gzip", "X-Request-Id": "w-warm-fast" }, "{}");
    assert.equal(warm.status, 200);
    assert.equal(warm.headers["content-encoding"], "br");
    const warmData = JSON.parse(brotliDecompressSync(warm.rawBody).toString("utf8")) as { requestId: string; value: { snapshot: string; dataset: { jobs: unknown[] } } };
    assert.equal(warmData.requestId, "w-warm-fast");
    assert.equal(warmData.value.snapshot, coldData.value.snapshot);
    assert.equal(warmData.value.dataset.jobs.length, 32);
  } finally {
    await server.close();
    await runtime.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});
