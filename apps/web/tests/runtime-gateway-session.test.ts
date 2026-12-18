import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseCookie } from "undici";
import { IdentityService } from "../../agent-host/src/identity/service";
import { createAgentServer } from "../../agent-host/src/server";
import { MemorySaver } from "../../agent-host/tests/fixtures/checkpointer";
import { createJobHttpServer } from "../../job-service/src/http";
import { createRuntimeGateway } from "../server/runtime-gateway";

const agentToken = "a".repeat(43), jobToken = "j".repeat(43);
const health = "/api/v1/jobs/health", bootstrap = "/__better-me/dev/local-job-index";
const signInPath = "/api/v1/agent/identity/sign-in";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

function close(server: Server) {
  server.closeAllConnections();
  return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

test("registration and sign-in grant path-scoped access to jobs and network until sign-out", async t => {
  const root = await mkdtemp(join(tmpdir(), "betterme-gateway-session-"));
  const origins: string[] = [];
  const agent = createAgentServer({ host: "127.0.0.1", port: 0, authToken: agentToken, allowedOrigins: origins,
    runtimeDefinitions: [], identityDirectory: join(root, "identity"), runsDirectory: join(root, "runs"),
    checkpointer: new MemorySaver() as never, pricingSyncEnabled: false });
  await once(agent, "listening");
  const address = agent.address();
  assert.ok(address && typeof address !== "string");
  const jobs = createJobHttpServer({ port: 0, token: jobToken, allowedOrigins: [], registry: { execute: async () => assert.fail("health must not query jobs") } });
  const observed: Array<{ cookie?: string; owner?: string | string[] }> = [];
  jobs.server.prependListener("request", (req, res) => {
    observed.push({ cookie: req.headers.cookie, owner: req.headers["x-betterme-owner"] });
    res.setHeader("Set-Cookie", "betterme_session=untrusted; Path=/api");
  });
  const options = { root, origins, agentToken, jobToken,
    agentEndpoint: `http://127.0.0.1:${address.port}`, jobEndpoint: (await jobs.listen()).url,
    networkSettingsFile: join(root, "network.json"), health: async () => true };
  const gateway = createRuntimeGateway({ mode: "docker", ...options });
  const origin = await listen(gateway);
  origins.push(origin);
  const publicOrigin = "https://workspace.example.invalid";
  const tunnelOrigins = [publicOrigin];
  const tunnel = createRuntimeGateway({ ...options, mode: "docker", origins: tunnelOrigins });
  const tunnelBackend = await listen(tunnel);
  tunnelOrigins.push(tunnelBackend);
  t.after(async () => {
    await Promise.all([close(gateway), close(tunnel), close(agent), jobs.close()]);
    await rm(root, { recursive: true, force: true });
  });

  // Node fetch has no browser cookie jar. Apply Path and deletion instead of
  // manually attaching the login cookie to unrelated URLs.
  const jar = new Map<string, string>();
  const cookies = (path: string) => [...jar].filter(([scope]) => path === scope || path.startsWith(scope + "/"))
    .map(([, pair]) => pair).join("; ");
  async function visit(path: string, body?: unknown, desktopOrigin?: string, owner?: string) {
    const headers = new Headers();
    const base = desktopOrigin ?? origin;
    if (desktopOrigin) headers.set("Authorization", `Bearer ${agentToken}`);
    if (owner) headers.set("X-BetterMe-Owner", owner);
    if (cookies(path)) headers.set("Cookie", cookies(path));
    if (body) { headers.set("Origin", base); headers.set("Content-Type", "application/json"); }
    const response = await fetch(base + path, { headers, method: body ? "POST" : "GET", body: JSON.stringify(body) });
    for (const raw of response.headers.getSetCookie()) {
      const cookie = parseCookie(raw);
      assert.ok(cookie?.path && cookie.name === "betterme_session");
      if (cookie.maxAge === 0) jar.delete(cookie.path);
      else jar.set(cookie.path, `${cookie.name}=${cookie.value}`);
    }
    return response;
  }
  const protectedPaths = [health, bootstrap, "/api/network/settings"];
  for (const path of protectedPaths) assert.equal((await visit(path)).status, 401);
  const credentials = { username: "session-fixture", password: "synthetic-test-password" };
  for (const route of ["register", "sign-in"]) {
    jar.set("/api/v1/agent", "betterme_session=legacy");
    const login = await visit(`/api/v1/agent/identity/${route}`, credentials);
    assert.equal(login.status, 200);
    const { principal } = await login.json();
    const probe = await visit(health);
    assert.equal(probe.status, 200, `${route} should authenticate the jobs probe`);
    assert.equal((await probe.json()).mode, "local-job-service");
    assert.deepEqual(probe.headers.getSetCookie(), []);
    assert.deepEqual(observed.at(-1), { cookie: undefined, owner: principal.id });
    assert.deepEqual([...jar.keys()].sort(), [bootstrap, "/api"]);
    assert.deepEqual(await (await visit(bootstrap)).json(), { endpoint: origin, sessionAuth: true });
    assert.equal((await visit("/api/network/settings")).status, 200);
    const session = await visit("/api/v1/agent/identity/session");
    assert.deepEqual((await session.json()).principal, principal);
    assert.deepEqual(session.headers.getSetCookie(), [], "reading a session must not reissue it");
    const previous = cookies(health);
    assert.equal((await visit("/api/v1/agent/identity/sign-out", {})).status, 200);
    assert.equal(jar.size, 0);
    for (const path of protectedPaths) assert.equal((await visit(path)).status, 401);
    assert.equal((await fetch(origin + health, { headers: { Cookie: previous } })).status, 401);
  }

  // Browser cookies share a hostname across ports. Switching to desktop
  // must not leave two session values on the next authenticated Host call.
  const signIn = await visit(signInPath, credentials);
  assert.equal(signIn.status, 200);
  const { principal: signedInPrincipal } = await signIn.json();
  assert.equal((await fetch(tunnelBackend + bootstrap)).status, 401);
  const tunnelIndex = await fetch(tunnelBackend + bootstrap, {
    headers: { Cookie: cookies(bootstrap), "X-Forwarded-Host": "untrusted.example.invalid", "X-Forwarded-Proto": "http" },
  });
  assert.equal(tunnelIndex.status, 200);
  assert.deepEqual(await tunnelIndex.json(), { endpoint: publicOrigin, sessionAuth: true });
  const tunneledHealth = await fetch(tunnelBackend + health, { headers: { Cookie: cookies(health), "X-BetterMe-Expected-Owner": signedInPrincipal.id } });
  assert.equal(tunneledHealth.status, 200);
  assert.deepEqual(observed.at(-1), { cookie: undefined, owner: signedInPrincipal.id });
  assert.equal((await fetch(tunnelBackend + health, { headers: { Cookie: cookies(health), "X-BetterMe-Expected-Owner": "other-owner" } })).status, 409);
  assert.equal((await fetch(tunnelBackend + signInPath, {
    method: "POST", headers: { Origin: publicOrigin, Cookie: cookies(signInPath), "Sec-Fetch-Site": "cross-site" },
  })).status, 403, "canonical bootstrap origin never changes the cross-site write policy");
  const desktop = createRuntimeGateway({ mode: "desktop", ...options });
  const desktopOrigin = await listen(desktop);
  origins.push(desktopOrigin);
  try {
    const login = await visit("/api/v1/agent/identity/sign-in", credentials, desktopOrigin);
    assert.equal(login.status, 200);
    const { principal } = await login.json();
    const session = await visit("/api/v1/agent/identity/session", undefined, desktopOrigin);
    assert.deepEqual((await session.json()).principal, principal);
    assert.deepEqual([...jar.keys()], ["/api/v1/agent"]);
    assert.equal((await visit("/api/v1/agent/identity/sign-out", {}, desktopOrigin)).status, 409, "desktop still requires the active owner");
    const logout = await visit("/api/v1/agent/identity/sign-out", {}, desktopOrigin, principal.id);
    assert.equal(logout.status, 200);
    assert.deepEqual(logout.headers.getSetCookie().map(line => parseCookie(line)?.path).sort(), [bootstrap, "/api", "/api/v1/agent"]);
    assert.equal(jar.size, 0);
    for (const path of protectedPaths) assert.equal((await visit(path)).status, 401);
  } finally { await close(desktop); }
});

test("hosted requests fail closed during an identity outage without invalidating the browser session", async t => {
  const root = await mkdtemp(join(tmpdir(), "betterme-gateway-outage-"));
  const sessionPath = "/api/v1/agent/identity/session";
  const signOutPath = "/api/v1/agent/identity/sign-out";
  const cookie = "betterme_session=synthetic-account";
  const principal = { id: "7aa1cd5e-90fb-4a30-9a13-0848d871b2b6", username: "fixture", displayName: "Fixture" };
  const received: Array<{ path: string; method: string | undefined; owner: string | string[] | undefined }> = [];
  let mode: "ready" | "unavailable" | "bad-json" | "missing-principal" | "incomplete-principal" | "invalid-host-token" | "transport-closed" = "ready";
  let signedOut = false;
  const backend = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === sessionPath) {
      switch (mode) {
        case "unavailable": res.writeHead(500); res.end('{"error":"fixture_host_error"}'); return;
        case "bad-json": res.end("truncated"); return;
        case "missing-principal": res.end("{}"); return;
        case "incomplete-principal": res.end('{"principal":{"id":"incomplete"}}'); return;
        case "invalid-host-token": res.writeHead(401); res.end('{"error":"unauthorized"}'); return;
        case "transport-closed": req.socket.destroy(); return;
        case "ready": res.end(JSON.stringify({ principal: !signedOut && req.headers.cookie === cookie ? principal : null })); return;
      }
    }
    received.push({ path: req.url ?? "", method: req.method, owner: req.headers["x-betterme-owner"] });
    if (req.url === signOutPath) {
      signedOut = true;
      res.setHeader("Set-Cookie", "betterme_session=; Path=/api/v1/agent; HttpOnly; SameSite=Strict; Max-Age=0");
    }
    res.end('{"ok":true}');
  });
  const endpoint = await listen(backend), origins: string[] = [];
  const gateway = createRuntimeGateway({ mode: "docker", root, origins, agentToken, jobToken,
    agentEndpoint: endpoint, jobEndpoint: endpoint, networkSettingsFile: join(root, "network.json"), health: async () => true });
  const origin = await listen(gateway);
  origins.push(origin);
  t.after(async () => {
    await Promise.all([close(gateway), close(backend)]);
    await rm(root, { recursive: true, force: true });
  });
  const visit = (path: string, method = "GET", authenticated = true) => fetch(origin + path, {
    method, headers: { Origin: origin, ...(authenticated ? { Cookie: cookie, "X-BetterMe-Owner": principal.id } : {}) },
  });
  const privateReads = [health, bootstrap, "/api/v1/agent/tasks/summary", "/api/opportunities/source", "/api/network/settings"];
  assert.equal((await visit(health)).status, 200);
  const beforeOutage = received.length;

  for (mode of ["unavailable", "bad-json", "missing-principal", "incomplete-principal", "invalid-host-token", "transport-closed"] as const) {
    // The old validation must not authorize a new request after the Host stops confirming identity.
    const replies = await Promise.all([
      ...privateReads.map(path => visit(path)),
      visit(sessionPath), visit("/api/v1/agent/tasks", "POST"), visit("/api/jd/extract", "POST"),
      visit(signOutPath, "POST"),
    ]);
    for (const reply of replies) {
      assert.equal(reply.status, 503, `${mode}: ${reply.url}`);
      assert.equal((await reply.json()).error, "service_recovering");
      assert.equal(reply.headers.get("set-cookie"), null, "temporary failure must not revoke the browser cookie");
      assert.equal(reply.headers.get("cache-control"), "no-store");
    }
    assert.equal(received.length, beforeOutage, "the gateway must not forward protected reads or writes during the outage");
    assert.equal((await visit(health, "GET", false)).status, 401, "no credential is still an auth denial");
  }

  mode = "ready";
  const recoveredSession = await visit(sessionPath);
  assert.equal(recoveredSession.status, 200);
  assert.deepEqual(await recoveredSession.json(), { principal });
  assert.equal((await visit(health)).status, 200);
  assert.deepEqual(received.at(-1), { path: health, method: "GET", owner: principal.id });
  const signOut = await visit(signOutPath, "POST");
  assert.equal(signOut.status, 200);
  assert.match(signOut.headers.get("set-cookie") ?? "", /Max-Age=0/);
  assert.deepEqual(await (await visit(sessionPath)).json(), { principal: null });
  assert.equal((await visit(health)).status, 401);
});

test("OIDC preserves cookie attributes and desktop bearer mode retains Host cookie scope", async t => {
  const root = await mkdtemp(join(tmpdir(), "betterme-gateway-oidc-cookie-"));
  const session = new IdentityService(root).cookie("s".repeat(43), true);
  const browser = "betterme_oidc_browser=fixture; Path=/api/v1/agent/identity; HttpOnly; SameSite=Lax; Secure";
  const backend = createServer((_req, res) => {
    res.setHeader("Set-Cookie", [session, browser]);
    res.end();
  });
  const endpoint = await listen(backend);
  t.after(async () => { await close(backend); await rm(root, { recursive: true, force: true }); });
  for (const oidcEnabled of [true, false]) {
    const origins: string[] = [];
    const gateway = createRuntimeGateway({ mode: "desktop", oidcEnabled, root, origins, agentToken, jobToken,
      agentEndpoint: endpoint, jobEndpoint: endpoint, networkSettingsFile: join(root, "network.json"), health: async () => true });
    const origin = await listen(gateway);
    try {
      const callback = await fetch(origin + "/api/v1/agent/identity/oidc/callback?code=fixture");
      assert.equal(callback.status, 200);
      const lines = callback.headers.getSetCookie();
      if (oidcEnabled) {
        assert.ok(lines.includes(browser));
        for (const path of ["/api", bootstrap]) assert.ok(lines.includes(session.replace("Path=/api/v1/agent;", `Path=${path};`)));
        assert.equal((await fetch(origin + health, { headers: { Authorization: `Bearer ${jobToken}` } })).status, 401);
      } else {
        assert.ok(lines.includes(session) && lines.includes(browser));
        for (const path of ["/api", bootstrap]) {
          assert.ok(lines.some(line => line.includes(`Path=${path};`) && line.includes("Max-Age=0")));
        }
        assert.equal((await fetch(origin + health)).status, 401);
        assert.equal((await fetch(origin + health, { headers: { Authorization: `Bearer ${jobToken}` } })).status, 200);
      }
    } finally { await close(gateway); }
  }
});

test("a late Host session lookup cannot restore access after sign-out", { timeout: 10_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "betterme-gateway-signout-"));
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let signedOut = false;
  const backend = createServer(async (req, res) => {
    if (req.url === "/api/v1/agent/identity/session") {
      const principal = signedOut ? null : { id: "fixture-owner", username: "fixture", displayName: "Fixture" };
      if (req.headers.cookie?.includes("slow=1")) {
        started.resolve();
        await release.promise;
      }
      res.end(JSON.stringify({ principal }));
      return;
    }
    if (req.url === "/api/v1/agent/identity/sign-out") {
      signedOut = true;
      res.setHeader("Set-Cookie", new IdentityService(root).clearCookie());
    }
    res.end("{}");
  });
  const endpoint = await listen(backend), origins: string[] = [];
  const gateway = createRuntimeGateway({ mode: "docker", root, origins, agentToken, jobToken,
    agentEndpoint: endpoint, jobEndpoint: endpoint, networkSettingsFile: join(root, "network.json"), health: async () => true });
  const origin = await listen(gateway);
  origins.push(origin);
  t.after(async () => {
    release.resolve();
    await Promise.all([close(gateway), close(backend)]);
    await rm(root, { recursive: true, force: true });
  });
  const cookie = "betterme_session=synthetic";
  // The same session can carry different additional cookies at different paths.
  const probe = () => fetch(origin + health, { headers: { Cookie: cookie + "; slow=1" } });
  const pending = probe();
  await started.promise;
  const logout = await fetch(origin + "/api/v1/agent/identity/sign-out", {
    method: "POST", headers: { Origin: origin, Cookie: cookie },
  });
  assert.equal(logout.status, 200);
  release.resolve();
  assert.equal((await pending).status, 401);
  assert.equal((await probe()).status, 401);
});
