import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRuntimeGateway } from "../server/runtime-gateway";
import { activatePrincipal, IdentityBoundaryError } from "../src/lib/identity";
import { SESSION_AUTH_TOKEN } from "../src/lib/runtime-connection";
import { previewAndImportPhoneJobs, type PhoneCollectedJob } from "../src/services/phone-use-client";

const first = { id: "d323ebef-68d7-45b9-a275-29d862559c8a", username: "fixture", displayName: "Fixture" };
const second = { ...first, id: "ff06576f-0c43-4680-b6ba-eb9b82df63b4" };
const job: PhoneCollectedJob = {
  id: "synthetic", platform: "boss", title: "Test position", company: "Sample company", tags: [],
  cardText: "Sample company · Test position", screenshotHash: "a".repeat(64), capturedAt: "2026-12-10T00:00:00Z",
};

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return "http://127.0.0.1:" + address.port;
}

test("a new login in another tab between phone job preview and import never writes to the new account", async t => {
  const root = await mkdtemp(join(tmpdir(), "betterme-phone-owner-"));
  const seen: string[] = [];
  const backend = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url?.endsWith("/identity/session")) {
      res.end(JSON.stringify({ principal: req.headers.cookie?.includes("first") ? first : second }));
      return;
    }
    seen.push(req.url!);
    res.end(JSON.stringify({ previewFingerprint: "fixture", revision: 1 }));
  });
  const endpoint = await listen(backend);
  const origins: string[] = [];
  const gateway = createRuntimeGateway({ root, origins, agentEndpoint: endpoint, jobEndpoint: endpoint,
    agentToken: "a".repeat(43), jobToken: "j".repeat(43), health: async () => true,
    networkSettingsFile: join(root, "network.json") });
  const origin = await listen(gateway);
  origins.push(origin);
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(async () => {
    activatePrincipal(undefined);
    if (old) Object.defineProperty(globalThis, "window", old);
    else Reflect.deleteProperty(globalThis, "window");
    await Promise.all([gateway, backend].map(server => new Promise<void>(resolve => {
      server.close(() => resolve()); server.closeAllConnections();
    })));
    await rm(root, { recursive: true, force: true });
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: { origin }, __BETTER_ME_RUNTIME__: { mode: "docker", origin, sessionAuth: true },
  } });
  activatePrincipal(first);
  const statuses: number[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("Origin", origin);
    headers.set("Cookie", "betterme_session=" + (String(input).endsWith("/import") ? "second" : "first"));
    const response = await fetch(input, { ...init, headers });
    statuses.push(response.status);
    return response;
  };
  await assert.rejects(previewAndImportPhoneJobs("boss", [job], { endpoint: origin, token: SESSION_AUTH_TOKEN, fetcher }), IdentityBoundaryError);
  assert.deepEqual(statuses, [200, 200, 409]);
  assert.deepEqual(seen, ["/api/v1/enrichment/status", "/api/v1/jobs/phone-cards/preview"]);
});

test("a local account switch during preview cancels the pending phone selection even if the transport ignores abort", async t => {
  activatePrincipal(first);
  t.after(() => activatePrincipal(undefined));
  const calls: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(new URL(String(input)).pathname);
    assert.equal(new Headers(init?.headers).has("X-BetterMe-Expected-Owner"), false);
    activatePrincipal(second);
    return Response.json({ previewFingerprint: "fixture", revision: 1 });
  };
  await assert.rejects(previewAndImportPhoneJobs("boss", [job], {
    expectedRevision: 1, endpoint: "http://127.0.0.1:5178", token: "fixture", fetcher,
  }));
  assert.deepEqual(calls, ["/api/v1/jobs/phone-cards/preview"]);
});
