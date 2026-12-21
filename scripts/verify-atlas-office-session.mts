// Run with node --import tsx scripts/verify-atlas-office-session.mts [path/to/Contents/Resources].
// Only synthetic data and loopback servers. No provider calls or installed profile access.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { createAgentServer } from "../apps/agent-host/src/server.ts";
import { MemorySaver } from "../apps/agent-host/tests/fixtures/checkpointer.ts";
import { startJobApplicationRuntime } from "../apps/job-service/src/application-runtime.ts";
import { createJobHttpServer } from "../apps/job-service/src/http.ts";
import { openJobRepository } from "../apps/job-service/src/repository.ts";
import { createRuntimeGateway } from "../apps/web/server/runtime-gateway.ts";
import { activatePrincipal, currentPrincipal } from "../apps/web/src/lib/identity.ts";
import { SESSION_AUTH_TOKEN } from "../apps/web/src/lib/runtime-connection.ts";
import { queryAtlasPageDirect } from "../apps/web/src/components/atlas/client.ts";
import { createAtlasSourceClient } from "../apps/web/src/components/atlas/service-client.ts";
import { confirmReversedOfficeCandidate } from "../apps/web/src/components/atlas/reverse-office-lookup.ts";
import { syntheticAtlas } from "../packages/opportunities/tests/synthetic-atlas.ts";

function origin(server: Server) {
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return "http://127.0.0.1:" + address.port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function seed(databasePath: string) {
  const data = syntheticAtlas(1, "atlas-review");
  const { id, evidence } = data.locations[0]!;
  data.locations[0] = { id, evidence, kind: "unknown", precision: "city", verification: "unverified",
    raw: "Shanghai", city: "Shanghai", countryCode: "CN" };
  data.jobs[0]!.workMode = "on-site";
  data.listings[0]!.locationIds = [id];
  const repository = openJobRepository(databasePath);
  try {
    await repository.importSnapshot(data, { actorScope: "local-owner", idempotencyKey: "seed", expectedRevision: 0 });
    const preview = repository.backfillAreas({ preview: true });
    assert.equal(preview.changed, 1);
    const saved = repository.backfillAreas();
    assert.equal(saved.revision, preview.revision + 1);
    assert.equal(saved.changed, 1);
    const replay = repository.backfillAreas();
    assert.deepEqual([replay.changed, replay.revision], [0, saved.revision]);
  } finally { repository.close(); }
  return { jobId: data.jobs[0]!.id, locationId: id };
}

// Bundled workers resolve config relative to the archive. Keep the installed app read-only.
async function packagedWorker(root: string, resources: string) {
  const desktop = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
  const builder = createRequire(desktop.resolve("electron-builder"));
  const packager = createRequire(builder.resolve("app-builder-lib"));
  const asar = packager("@electron/asar");
  const archive = join(root, "app.asar");
  asar.extractAll(resolve(resources, "app.asar"), archive);
  await cp(resolve(resources, "config/geography"), join(root, "config/geography"), { recursive: true });
  return pathToFileURL(join(archive, "dist/runtime/application-runtime-worker.js"));
}

for (const mode of ["docker", "desktop"] as const) {
  const resources = mode === "desktop" ? process.argv[2] : undefined;
  test(mode + (resources ? " (packaged worker)" : " (source worker)") + " | signed-in office review, owner isolation, re-login and separate revocations", { timeout: 60_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "betterme-office-session-"));
    const cleanup: Array<() => Promise<unknown>> = [];
    t.after(async () => {
      const errors: unknown[] = [];
      for (const dispose of cleanup.reverse()) {
        try { await dispose(); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, "Session fixture cleanup failed");
    });
    cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    const databasePath = join(root, "jobs.sqlite"), target = await seed(databasePath);
    const desktop = mode === "desktop";
    const worker = resources ? await packagedWorker(root, resources) : undefined;
    const runtime = await startJobApplicationRuntime({ databasePath, config: {
      dataDirectory: root, port: 0, host: "127.0.0.1", allowedOrigins: [],
    } }, worker ? (_, options) => new Worker(worker, options).on("error", error => console.error(error.message)) : undefined);
    cleanup.push(() => runtime.shutdown());
    // The job server snapshots allowed origins at construction. Reserve its UI port first.
    const reservation = createServer();
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const endpoint = origin(reservation);
    await close(reservation);
    const origins = [endpoint], agentToken = randomBytes(32).toString("base64url"), jobToken = randomBytes(32).toString("base64url");
    const agent = createAgentServer({ host: "127.0.0.1", port: 0, authToken: agentToken, allowedOrigins: origins,
      runtimeDefinitions: [], identityDirectory: join(root, "identity"), runsDirectory: join(root, "runs"),
      checkpointer: new MemorySaver() as never, pricingSyncEnabled: false });
    cleanup.push(() => close(agent));
    const jobs = createJobHttpServer({ port: 0, token: jobToken, allowedOrigins: origins, registry: runtime.registry });
    cleanup.push(() => jobs.close());
    const transport = globalThis.fetch, location = Object.getOwnPropertyDescriptor(globalThis, "location");
    cleanup.push(async () => {
      activatePrincipal(undefined);
      globalThis.fetch = transport;
      if (location) Object.defineProperty(globalThis, "location", location);
      else Reflect.deleteProperty(globalThis, "location");
    });
    await once(agent, "listening");
    const gateway = createRuntimeGateway({ mode, root, origins, agentToken, jobToken,
      agentEndpoint: origin(agent), jobEndpoint: (await jobs.listen()).url,
      networkSettingsFile: join(root, "network.json"), health: async () => true });
    gateway.listen(Number(new URL(endpoint).port), "127.0.0.1");
    await once(gateway, "listening");
    cleanup.push(() => close(gateway));
    assert.equal(origin(gateway), endpoint);
    const token = desktop ? jobToken : SESSION_AUTH_TOKEN;
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL(endpoint) });

    // Node fetch has no cookie jar. Only supply the session on its actual paths.
    const jar = new Map<string, string>();
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init), url = new URL(request.url);
      if (url.origin !== endpoint) return transport(input, init);
      if (request.method === "POST") request.headers.set("Origin", endpoint);
      if (request.credentials !== "omit") for (const [path, cookie] of jar) {
        if (url.pathname.startsWith(path + "/") || url.pathname === path) request.headers.set("Cookie", cookie);
      }
      const response = await transport(request);
      for (const cookie of response.headers.getSetCookie()) {
        const path = /;\s*Path=([^;]+)/i.exec(cookie)?.[1];
        if (!path || !cookie.startsWith("betterme_session=")) continue;
        if (/;\s*Max-Age=0(?:;|$)/i.test(cookie)) jar.delete(path);
        else jar.set(path, cookie.split(";")[0]!);
      }
      return response;
    };
    async function identity(route: string, username?: string) {
      const owner = currentPrincipal()?.id;
      const response = await fetch(endpoint + "/api/v1/agent/identity/" + route, {
        method: "POST", headers: { "Content-Type": "application/json",
          ...(desktop && { Authorization: "Bearer " + agentToken }), ...(owner && { "X-BetterMe-Owner": owner }) },
        body: JSON.stringify(username ? { username, password: "synthetic-only-password" } : {}),
      });
      assert.equal(response.status, 200, route);
      const result = await response.json();
      if (username) assert.ok(result.principal?.id);
      activatePrincipal(username ? result.principal : undefined);
    }
    const connect = () => createAtlasSourceClient(endpoint, token);
    if (!desktop) await assert.rejects(connect().browseSnapshot(), /401/);
    await identity("register", "reviewer-a");
    const client = connect(), before = await client.browseSnapshot();
    const pins = async (snapshot: typeof before) => (await queryAtlasPageDirect(snapshot, { mapLevel: "location" }))
      .summary.mapBuckets.filter(bucket => bucket.displayGrade === "building");
    assert.equal(before.locations[0]?.kind, "unknown");
    assert.ok(before.locations[0]?.region);
    assert.equal((await pins(before)).length, 0);
    const saved = await confirmReversedOfficeCandidate({ endpoint, token, ...target, client, expectedRevision: before.revision,
      candidate: { id: "synthetic", tier: "jd-text", tierLabel: "JD", providerId: "nominatim", confidence: "high",
        attribution: "Synthetic", matchReasons: [], score: 1, verification: "unverified", countryCode: "CN",
        formattedAddress: "Synthetic Road 10, Shanghai", streetAddress: "Synthetic Road 10", district: "Pudong",
        coordinates: { latitude: 31.24, longitude: 121.51, coordinateSystem: "WGS84" }, coordinateMeaning: "building",
        evidenceUrl: "https://careers.example.test/jobs/review" } });
    assert.equal(saved.revision, before.revision + 2);
    assert.equal((await pins(saved.snapshot)).length, 1);
    const office = saved.location.officeResolution!.decisionId, area = saved.location.userResolution!.decisionId;
    await identity("sign-out");
    await identity("register", "reviewer-b");
    await assert.rejects(async () => client.browseSnapshot(), { name: "AbortError" });
    const other = await connect().browseSnapshot();
    assert.deepEqual(other.locations[0], before.locations[0]);
    assert.equal((await pins(other)).length, 0);
    const revoke = { ...target, reviewed: true as const, reason: "Undo synthetic review" };
    await assert.rejects(connect().revokeOfficeAddress({ ...revoke, expectedRevision: other.revision, decisionId: office },
      { idempotencyKey: "denied-undo" }), { code: "not-authorized" });
    await identity("sign-out");
    await identity("sign-in", "reviewer-a");
    const resumed = connect(), restored = await resumed.browseSnapshot();
    assert.equal(restored.locations[0]?.officeResolution?.decisionId, office);
    assert.equal((await pins(restored)).length, 1);
    const undone = await resumed.revokeOfficeAddress({ ...revoke, expectedRevision: restored.revision, decisionId: office },
      { idempotencyKey: "undo-office" });
    assert.equal(undone.location.userResolution?.decisionId, area);
    assert.equal(undone.location.district, "Pudong");
    assert.equal((await pins(await resumed.browseSnapshot())).length, 0);
    await resumed.revokeLocationConfirmation({ ...revoke, expectedRevision: undone.revision, decisionId: area },
      { idempotencyKey: "undo-area" });
    assert.deepEqual((await resumed.browseSnapshot()).locations[0], before.locations[0]);
    await identity("sign-out");
  });
}
