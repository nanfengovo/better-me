import assert from "node:assert/strict";
import fs from "node:fs/promises";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { createAgentServer } from "../src/server.js";
import { createRuntimeTelemetryCollector, recordSqliteQuery } from "../src/telemetry.js";
import { registerTestIdentity } from "./fixtures/identity.js";

describe("agent-host Round 2 Server-Timing & /api/v1/agent/perf telemetry", () => {
  let localServer: http.Server;
  let publicServer: http.Server;
  let localDir: string;
  let publicDir: string;
  let localUrl: string;
  let publicUrl: string;
  let identityHeaders: Record<string, string>;
  const token = "test-round2-agent-telemetry-token";

  before(async () => {
    localDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-r2-local-perf-"));
    publicDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-r2-public-perf-"));

    localServer = createAgentServer({
      port: 0,
      host: "127.0.0.1",
      allowedOrigins: ["http://localhost:5173", "http://127.0.0.1:5173"],
      authToken: token,
      checkpointer: new MemorySaver() as never,
      runsDirectory: localDir,
    });
    await new Promise((resolve) => localServer.once("listening", resolve));
    localUrl = `http://127.0.0.1:${(localServer.address() as AddressInfo).port}`;
    identityHeaders = (await registerTestIdentity(localUrl, token)).headers;

    publicServer = createAgentServer({
      port: 0,
      host: "127.0.0.1",
      allowedOrigins: ["https://workspace.example.invalid"],
      authToken: token,
      checkpointer: new MemorySaver() as never,
      runsDirectory: publicDir,
    });
    await new Promise((resolve) => publicServer.once("listening", resolve));
    publicUrl = `http://127.0.0.1:${(publicServer.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise((resolve) => localServer.close(resolve));
    await new Promise((resolve) => publicServer.close(resolve));
    await fs.rm(localDir, { recursive: true, force: true });
    await fs.rm(publicDir, { recursive: true, force: true });
  });

  it("attaches Server-Timing and Access-Control-Expose-Headers on API responses", async () => {
    const res = await fetch(`${localUrl}/api/v1/agent/tasks/summary`, {
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        Origin: "http://localhost:5173",
      },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("server-timing") ?? "", /app;dur=\d+(\.\d+)?/);
    assert.match(res.headers.get("access-control-expose-headers") ?? "", /Server-Timing/i);
  });

  it("serves /api/v1/agent/perf on loopback dev mode while rejecting invalid tokens, cross-site requests, and unauthenticated non-loopback configs", async () => {
    recordSqliteQuery("SELECT id,payload FROM synthetic_agent_journal", 28.4);

    // Works out-of-the-box on loopback dev without Bearer header (e.g. Vite proxy / curl)
    const devRes = await fetch(`${localUrl}/api/v1/agent/perf`, {
      headers: { Origin: "http://localhost:5173" },
    });
    assert.equal(devRes.status, 200);
    assert.match(devRes.headers.get("server-timing") ?? "", /app;dur=/);
    const perf = (await devRes.json()) as {
      service: string;
      uptimeSec: number;
      memory: { rssMB: number; heapUsedMB: number };
      eventLoop: { minMs: number; p50Ms: number; p95Ms: number; p99Ms: number; maxMs: number };
      routes: Array<{ route: string; count: number; p95Ms: number }>;
      sqliteSlowQueries: Array<{ label: string; durationMs: number }>;
    };
    assert.equal(perf.service, "agent-host");
    assert.ok(perf.memory.rssMB > 0);
    assert.ok(perf.eventLoop.minMs >= 0);
    assert.ok(perf.routes.some((r) => r.route === "GET /api/v1/agent/tasks/summary"));
    assert.ok(perf.sqliteSlowQueries.some((q) => q.label.includes("synthetic_agent_journal")));

    // Rejects explicitly supplied wrong Bearer token even in loopback dev mode
    const wrongToken = await fetch(`${localUrl}/api/v1/agent/perf`, {
      headers: { Authorization: "Bearer wrong-token" },
    });
    assert.equal(wrongToken.status, 401);

    // Rejects cross-site browser requests
    const crossSite = await fetch(`${localUrl}/api/v1/agent/perf`, {
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    assert.equal(crossSite.status, 403);

    // Non-loopback configured origin requires explicit Bearer authentication
    const unauthPublic = await fetch(`${publicUrl}/api/v1/agent/perf`);
    assert.equal(unauthPublic.status, 401);
    const authPublic = await fetch(`${publicUrl}/api/v1/agent/perf`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(authPublic.status, 200);
  });
});

it("event-loop telemetry reports lag beyond the 20ms sampling resolution, so an idle loop reads near zero", async () => {
  const collector = createRuntimeTelemetryCollector("agent-host");
  try {
    await new Promise(resolve => setTimeout(resolve, 400));
    const idle = collector.snapshot().eventLoop;
    assert.ok(idle.p50Ms < 10, `idle p50 should exclude the timer resolution, got ${idle.p50Ms}ms`);
    const busyUntil = Date.now() + 120;
    while (Date.now() < busyUntil) { /* block the loop */ }
    await new Promise(resolve => setTimeout(resolve, 60));
    const busy = collector.snapshot().eventLoop;
    assert.ok(busy.maxMs >= 80, `a 120ms block must still surface as lag, got ${busy.maxMs}ms`);
  } finally {
    collector.close();
  }
});
