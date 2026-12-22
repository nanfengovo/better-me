import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { containerModelBody, createRuntimeGateway } from "../server/runtime-gateway.ts";
import { jdExtractionMiddleware } from "../server/jd-extractor.ts";
import { getNetworkOperation } from "../server/network-proxy.ts";
import { configureDesktopJdBridge, desktopNativeBrowserSelection } from "../server/jd-desktop-bridge.ts";
import { createNativeLiepinBrowser } from "../server/jd-native-liepin-browser.ts";
import { checkCdpRunning, killRealChromeCdp } from "../server/jd-real-chrome-launcher.ts";
import { readRuntimeConnection } from "../src/lib/runtime-connection.ts";
import { parseDevJobIndexBootstrap } from "../src/components/atlas/dev-index-bootstrap.ts";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}
const close = (server: Server) => new Promise<void>((resolve, reject) => { server.closeAllConnections(); server.close(error => error ? reject(error) : resolve()); });

test("an OIDC cross-site redirect may land only on the two top-level return documents", async () => {
  const root = await mkdtemp(join(tmpdir(), "better-me-oidc-landing-"));
  await writeFile(join(root, "index.html"), "<html><head></head><body>fixture</body></html>");
  const origins: string[] = [];
  const gateway = createRuntimeGateway({ root, origins, oidcEnabled: true, agentEndpoint: "http://127.0.0.1:1",
    jobEndpoint: "http://127.0.0.1:1", agentToken: "a".repeat(43), jobToken: "j".repeat(43), health: async () => true });
  const url = await listen(gateway); origins.push(url);
  const visit = (path: string, extra: Record<string, string> = {}) => new Promise<number | undefined>((resolve, reject) => {
    const req = httpRequest(url + path, { headers: { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", ...extra } },
      res => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject); req.end();
  });
  try {
    for (const path of ["/", "/?identity=linked"]) assert.equal(await visit(path), 200);
    for (const path of ["/?identity=linked&extra=1", "/resume", "/__better-me/runtime.js", "/api/v1/agent/identity/session"])
      assert.equal(await visit(path), 403);
    assert.equal(await visit("/", { "Sec-Fetch-Dest": "iframe" }), 403);
    assert.equal(await visit("/", { "Sec-Fetch-Mode": "cors" }), 403);
    assert.equal(await visit("/", { Origin: "https://foreign.invalid" }), 403);
  } finally { await close(gateway); await rm(root, { recursive: true, force: true }); }
});

test("public Docker workspace links accept external top-level navigation without opening private routes", async () => {
  const root = await mkdtemp(join(tmpdir(), "better-me-public-landing-"));
  const publicOrigin = "https://betterme-preview.example";
  const navigation = { Host: new URL(publicOrigin).host, "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" };
  await writeFile(join(root, "index.html"), "<html><head></head><body>public homepage fixture</body></html>");
  let upstreamRequests = 0;
  const backend = createServer((_req, res) => { upstreamRequests++; res.end("unexpected upstream call"); });
  const endpoint = await listen(backend);
  const options = { root, agentEndpoint: endpoint, jobEndpoint: endpoint, agentToken: "a".repeat(43), jobToken: "j".repeat(43), health: async () => true };
  const publicGateway = createRuntimeGateway({ ...options, mode: "docker", origins: [publicOrigin] });
  const desktop = createRuntimeGateway({ ...options, mode: "desktop", origins: [publicOrigin] });
  const localOrigins: string[] = [];
  const local = createRuntimeGateway({ ...options, mode: "docker", origins: localOrigins });
  const tunnelOrigins = [publicOrigin], ambiguousOrigins = [publicOrigin, "https://other-allowed.example"];
  const tunnel = createRuntimeGateway({ ...options, mode: "docker", origins: tunnelOrigins });
  const ambiguous = createRuntimeGateway({ ...options, mode: "docker", origins: ambiguousOrigins });
  const publicUrl = await listen(publicGateway), desktopUrl = await listen(desktop), localUrl = await listen(local);
  const tunnelUrl = await listen(tunnel), ambiguousUrl = await listen(ambiguous);
  localOrigins.push(localUrl);
  tunnelOrigins.push(tunnelUrl);
  ambiguousOrigins.push(ambiguousUrl);
  const visit = (base: string, path: string, headers: Record<string, string> = navigation, method = "GET") =>
    new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const req = httpRequest(base + path, { headers, method }, res => {
        let body = "";
        res.setEncoding("utf8").on("data", chunk => { body += chunk; }).on("end", () => resolve({ status: res.statusCode, body })).on("error", reject);
      });
      req.on("error", reject); req.end();
    });
  try {
    const homepage = await visit(publicUrl, "/");
    assert.equal(homepage.status, 200);
    assert.match(homepage.body, /public homepage fixture/);
    assert.doesNotMatch(homepage.body, /agentToken|jobToken/);
    for (const workspace of ["home", "resume", "opportunities", "resources", "atlas", "agent", "growth", "autopilot"]) {
      const deepLink = await visit(publicUrl, `/?workspace=${workspace}`);
      assert.equal(deepLink.status, 200);
      assert.match(deepLink.body, /public homepage fixture/);
      assert.doesNotMatch(deepLink.body, /agentToken|jobToken/);
    }
    for (const path of ["/?identity=linked", "/?workspace=other", "/?workspace=resume&workspace=agent", "/?workspace=resume&recovery=anything",
      "/?workspace=resume&identity=linked", "/resume", "/__better-me/runtime.js", "/api/v1/agent/tasks", "/api/v1/jobs/search"]) {
      assert.equal((await visit(publicUrl, path)).status, 403, path);
    }
    assert.equal((await visit(publicUrl, "/", { ...navigation, "Sec-Fetch-Dest": "iframe" })).status, 403);
    assert.equal((await visit(publicUrl, "/", { ...navigation, "Sec-Fetch-Mode": "cors" })).status, 403);
    assert.equal((await visit(publicUrl, "/", { ...navigation, Origin: "https://other.example" })).status, 403);
    assert.equal((await visit(publicUrl, "/", { ...navigation, Host: "other.example" })).status, 403);
    assert.equal((await visit(publicUrl, "/", navigation, "POST")).status, 403);
    assert.equal((await visit(publicUrl, "/?workspace=resume", { ...navigation, "Sec-Fetch-Dest": "iframe" })).status, 403);
    assert.equal((await visit(publicUrl, "/?workspace=resume", navigation, "POST")).status, 403);
    assert.equal((await visit(publicUrl, "/api/v1/agent/tasks", { Host: navigation.Host })).status, 401);
    for (const path of ["/", "/?workspace=resume"]) {
      assert.equal((await visit(desktopUrl, path)).status, 403);
      assert.equal((await visit(localUrl, path, { ...navigation, Host: new URL(localUrl).host })).status, 403);
      assert.equal((await visit(ambiguousUrl, path, { ...navigation, Host: new URL(ambiguousUrl).host })).status, 403);
      assert.equal((await visit(tunnelUrl, path, { ...navigation, Host: new URL(tunnelUrl).host })).status, 200);
    }
    const forwarded = { Host: new URL(tunnelUrl).host, "X-Forwarded-Host": "untrusted.example.invalid", "X-Forwarded-Proto": "http" };
    const runtime = await visit(tunnelUrl, "/__better-me/runtime.js", forwarded);
    assert.equal(runtime.status, 200);
    const config = JSON.parse(runtime.body.match(/^window\.__BETTER_ME_RUNTIME__=(.*);$/)?.[1] ?? "null");
    assert.deepEqual(config, { mode: "docker", origin: publicOrigin, sessionAuth: true });
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    try {
      Object.defineProperty(globalThis, "window", { configurable: true, value: { location: new URL(publicOrigin), __BETTER_ME_RUNTIME__: config } });
      assert.deepEqual(readRuntimeConnection(), config);
      assert.equal(parseDevJobIndexBootstrap({ endpoint: publicOrigin, sessionAuth: true })?.ok, true);
      assert.equal(parseDevJobIndexBootstrap({ endpoint: "https://untrusted.example.invalid", sessionAuth: true }), undefined);
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
    assert.equal((await visit(tunnelUrl, "/__better-me/runtime.js", { ...navigation, ...forwarded })).status, 403);
    assert.equal((await visit(tunnelUrl, "/api/v1/agent/tasks", { ...navigation, ...forwarded })).status, 403);
    assert.equal((await visit(tunnelUrl, "/__better-me/runtime.js", { ...forwarded, Host: "untrusted.example.invalid" })).status, 403);
    assert.equal((await visit(tunnelUrl, "/?workspace=resume", { ...navigation, ...forwarded, Origin: "https://untrusted.example.invalid" })).status, 403);
    assert.equal(upstreamRequests, 0, "external navigation never reaches Agent Host or the job service");
  } finally {
    await Promise.all([close(publicGateway), close(desktop), close(local), close(tunnel), close(ambiguous), close(backend)]);
    await rm(root, { recursive: true, force: true });
  }
});

test("Docker gateway serves real static assets, scoped connections and truthful API boundaries", async () => {
  const root = await mkdtemp(join(tmpdir(), "better-me-gateway-"));
  await mkdir(join(root, "assets")); await writeFile(join(root, "index.html"), "<html><head></head><body>synthetic app</body></html>");
  await writeFile(join(root, "assets/main-12345678.js"), "export default 1");
  const seen: string[] = [];
  const backend = createServer((req, res) => {
    if (req.url === "/api/v1/agent/identity/session") {
      res.setHeader("Content-Type", "application/json");
      const cookie = req.headers.cookie ?? "";
      if (cookie.includes("betterme_session=valid-admin")) {
        res.setHeader("X-BetterMe-Admin", "1");
        res.end(JSON.stringify({ principal: { id: "u-admin", username: "admin", displayName: "Admin" } }));
        return;
      }
      if (cookie.includes("betterme_session=valid-member")) {
        res.setHeader("X-BetterMe-Admin", "0");
        res.end(JSON.stringify({ principal: { id: "u-member", username: "member", displayName: "Member" } }));
        return;
      }
      res.end(JSON.stringify({ principal: null }));
      return;
    }
    seen.push(req.url!);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, authorization: req.headers.authorization, userAgent: req.headers["user-agent"], accept: req.headers.accept }));
  });
  const endpoint = await listen(backend), origins: string[] = [], token = "a".repeat(43);
  let health = true;
  const gateway = createRuntimeGateway({ root, origins, agentEndpoint: endpoint, jobEndpoint: endpoint, agentToken: token, jobToken: "j".repeat(43), health: async () => health });
  const url = await listen(gateway); origins.push(url);
  const memberCookie = { Cookie: "betterme_session=valid-member" };
  try {
    const home = await fetch(url); assert.match(await home.text(), /<script defer src="\/__better-me\/runtime\.js">/); assert.match(home.headers.get("cache-control")!, /no-store/);
    assert.match(await (await fetch(url + "/resume/nested")).text(), /synthetic app/);
    const asset = await fetch(url + "/assets/main-12345678.js"); assert.match(asset.headers.get("cache-control")!, /immutable/);
    for (const path of ["/assets/missing.js", "/.env", "/legal/missing", "/%2e%2e%2f.env"]) assert.equal((await fetch(url + path)).status, 404);
    assert.equal((await fetch(url + "/__better-me/runtime.js", { headers: { Origin: "http://evil.invalid" } })).status, 403);
    assert.equal((await fetch(url + "/__better-me/runtime.js", { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
    assert.equal((await fetch(url + "/api/v1/agent/health")).status, 401);
    const reply = await fetch(url + "/api/v1/agent/health", { headers: { Authorization: "Bearer " + token, "User-Agent": "Synthetic MicroMessenger" } });
    const value = await reply.json();
    assert.equal(reply.status, 200); assert.equal(value.authorization, "Bearer " + token);
    assert.equal(value.userAgent, "Synthetic MicroMessenger", "provider context survives the same-origin gateway");
    assert.deepEqual(seen, ["/api/v1/agent/health"]);
    const accept = "application/json; profile=betterme-atlas-compact";
    const atlas = await fetch(url + "/api/v1/atlas/query", { method: "POST",
      headers: { Origin: url, Authorization: "Bearer " + "j".repeat(43), "Content-Type": "application/json", Accept: accept }, body: "{}" });
    assert.equal((await atlas.json()).accept, accept);
    // Session-authenticated requests receive server-injected Bearer tokens without exposing tokens to the browser.
    const sessionReply = await fetch(url + "/api/v1/agent/health", { headers: { ...memberCookie } });
    assert.equal(sessionReply.status, 200);
    assert.equal((await sessionReply.json()).authorization, "Bearer " + token);
    const callback = await fetch(url + "/api/v1/agent/identity/oidc/callback?code=synthetic&state=synthetic", { headers: { "Sec-Fetch-Site": "cross-site", Cookie: "betterme_oidc_browser=synthetic" } });
    assert.equal(callback.status, 200, "only the exact GET OIDC callback reaches its server-side state validator without a transport header");
    for (const path of ["/api/v1/agent/identity/oidc/callback/", "/api/v1/agent/identity/session", "/api/v1/agent/records/continuity"]) {
      assert.equal((await fetch(url + path, { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
    }
    assert.equal((await fetch(url + "/api/v1/jobs/search", { method: "POST", headers: { Authorization: "Bearer " + "j".repeat(43), "Content-Type": "application/json" }, body: "{}" })).status, 403, "writes require an exact browser Origin");
    assert.equal((await fetch(url + "/api/v1/jobs/search", { method: "POST", headers: { Origin: url, Authorization: "Bearer " + "j".repeat(43), "Content-Type": "application/json" }, body: "{}" })).status, 200);
    // P0-2: Unauthenticated runtime.js and local-job-index never leak internal tokens in docker mode.
    const runtime = await fetch(url + "/__better-me/runtime.js"); assert.match(runtime.headers.get("cross-origin-resource-policy")!, /same-origin/);
    const runtimeBody = await runtime.text();
    assert.match(runtimeBody, /"sessionAuth":true/);
    assert.equal(runtimeBody.includes("agentToken"), false, "docker runtime.js must not leak agentToken");
    assert.equal(runtimeBody.includes("jobToken"), false, "docker runtime.js must not leak jobToken");
    assert.equal((await fetch(url + "/__better-me/dev/local-job-index")).status, 401, "unauthenticated local-job-index is blocked in docker mode");
    const bootstrap = await (await fetch(url + "/__better-me/dev/local-job-index", { headers: memberCookie })).json();
    assert.equal(bootstrap.endpoint, url);
    assert.equal(bootstrap.sessionAuth, true);
    assert.equal(bootstrap.token, undefined, "docker local-job-index must not leak raw jobToken");
    assert.equal((await fetch(url + "/api/jd/browser-session")).status, 501);
    // Unauthenticated sidecar endpoints require a validated session in docker mode.
    assert.equal((await fetch(url + "/api/opportunities/source")).status, 401);
    assert.equal((await fetch(url + "/api/network/settings")).status, 401);
    assert.equal((await fetch(url + "/api/opportunities/source", { headers: memberCookie })).status, 405);
    assert.equal((await fetch(url + "/api/network/search-location", { headers: memberCookie })).status, 400);
    assert.equal((await fetch(url + "/api/network/reverse-geocode", { headers: memberCookie })).status, 400);
    assert.equal((await fetch(url + "/api/network/nearby-companies", { headers: memberCookie })).status, 400);
    assert.equal((await fetch(url + "/api/network/geolocate", { method: "POST", headers: { Origin: url, ...memberCookie, "Content-Type": "application/json" }, body: "{}" })).status, 405);
    assert.equal((await fetch(url + "/api/network/settings", { headers: memberCookie })).status, 200);
    assert.equal((await fetch(url + "/api/network/settings", { method: "PUT", headers: { Origin: url, ...memberCookie, "Content-Type": "application/json" }, body: JSON.stringify({ settings: { mode: "direct", proxyUrl: "", bypass: "" } }) })).status, 403, "non-admin cannot mutate global network settings");
    const extract = (mode: string, authed = true) => fetch(url + "/api/jd/extract", { method: "POST", headers: { Origin: url, ...(authed ? memberCookie : {}), "Content-Type": "application/json" }, body: JSON.stringify({ mode, input: "invalid" }) });
    assert.equal((await extract("static", false)).status, 401);
    assert.equal((await extract("static")).status, 422);
    assert.equal((await extract("browser")).status, 501);
    assert.equal((await fetch(url + "/healthz")).status, 200);
    health = false; assert.equal((await fetch(url + "/healthz")).status, 503);
  } finally { await close(gateway); await close(backend); await rm(root, { recursive: true, force: true }); }
});

test("only explicitly local Ollama is translated to the configured container host", () => {
  const make = (baseUrl: string) => Buffer.from(JSON.stringify({ modelSettings: { baseUrl, apiKey: "synthetic" } }));
  const mapped = JSON.parse(containerModelBody(make("http://127.0.0.1:11434/v1"), "http://host.docker.internal:11434").toString());
  assert.equal(mapped.modelSettings.baseUrl, "http://host.docker.internal:11434/v1");
  for (const url of ["https://api.example.invalid/v1", "http://localhost:9999/v1", "http://localhost.evil.invalid:11434/v1"]) assert.deepEqual(containerModelBody(make(url), "http://host.docker.internal:11434"), make(url));
});

test("HTTPS deployment uses its configured public origin, never forwarded request headers", async () => {
  const root = await mkdtemp(join(tmpdir(), "betterme-https-gateway-"));
  const publicOrigin = "https://workspace.example.invalid";
  const sessionBackend = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/v1/agent/identity/session" && req.headers.cookie?.includes("betterme_session=valid-https")) {
      res.setHeader("X-BetterMe-Admin", "1");
      res.end(JSON.stringify({ principal: { id: "u-https", username: "https-user", displayName: "HTTPS User" } }));
      return;
    }
    res.end(JSON.stringify({ principal: null }));
  });
  const agentEndpoint = await listen(sessionBackend);
  const gateway = createRuntimeGateway({ root, origins: [publicOrigin], agentEndpoint, jobEndpoint: "http://127.0.0.1:1", agentToken: "a".repeat(43), jobToken: "j".repeat(43), health: async () => true });
  const url = await listen(gateway);
  try {
    const get = (path: string, headers: Record<string, string>) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(url + path, { headers }, res => {
        const chunks: Buffer[] = []; res.on("data", chunk => chunks.push(Buffer.from(chunk)));
        res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString() }));
      }); req.on("error", reject); req.end();
    });
    const headers = { Host: "workspace.example.invalid", "X-Forwarded-Host": "attacker.invalid", "X-Forwarded-Proto": "http" };
    const authHeaders = { ...headers, Cookie: "betterme_session=valid-https" };
    const script = await get("/__better-me/runtime.js", headers);
    assert.equal(script.status, 200);
    assert.ok(script.body.includes('"origin":"' + publicOrigin + '"'));
    assert.ok(script.body.includes('"sessionAuth":true'));
    assert.equal(script.body.includes("agentToken"), false, "HTTPS runtime.js must never leak internal tokens");
    assert.equal((await get("/__better-me/dev/local-job-index", headers)).status, 401);
    const bootstrap = JSON.parse((await get("/__better-me/dev/local-job-index", authHeaders)).body);
    assert.equal(bootstrap.endpoint, publicOrigin);
    assert.equal(bootstrap.token, undefined);
    assert.equal((await get("/__better-me/runtime.js", { ...headers, Host: "attacker.invalid", "X-Forwarded-Host": "workspace.example.invalid" })).status, 403);
    const postSource = (reqHeaders: Record<string, string>, payload: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(url + "/api/opportunities/source", { method: "POST", headers: reqHeaders }, res => {
        const chunks: Buffer[] = []; res.on("data", chunk => chunks.push(Buffer.from(chunk)));
        res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject); req.end(payload);
    });
    assert.equal((await postSource({ Host: "workspace.example.invalid", Origin: publicOrigin, "Content-Type": "application/json" }, JSON.stringify({ provider: "invalid" }))).status, 401);
    const httpsSourceReply = await postSource({ Host: "workspace.example.invalid", Origin: publicOrigin, Cookie: "betterme_session=valid-https", "Content-Type": "application/json" }, JSON.stringify({ provider: "invalid" }));
    assert.equal(httpsSourceReply.status, 422, "configured HTTPS reverse-proxy origin reaches opportunity-sources handler instead of 403");
    const spoofedHttpOrigin = await postSource({ Host: "workspace.example.invalid", Origin: "http://workspace.example.invalid", Cookie: "betterme_session=valid-https", "Content-Type": "application/json" }, JSON.stringify({ provider: "invalid" }));
    assert.equal(spoofedHttpOrigin.status, 403, "mismatched scheme is still rejected");
    assert.equal((await get("/api/network/settings", { Host: "workspace.example.invalid" })).status, 401, "unauthenticated network settings request is blocked in HTTPS deployment");
    assert.equal((await get("/api/network/settings", { Host: "workspace.example.invalid", Cookie: "betterme_session=valid-https" })).status, 200, "authenticated HTTPS session can read network settings in Docker gateway");
  } finally { await close(gateway); await close(sessionBackend); await rm(root, { recursive: true, force: true }); }
});

test("browser accepts an explicitly injected same-origin HTTPS runtime but never remote HTTP or another origin", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const config = { mode: "docker", origin: "https://workspace.example.invalid", agentToken: "a".repeat(43), jobToken: "j".repeat(43) };
  const win = { location: { origin: config.origin }, __BETTER_ME_RUNTIME__: config };
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  try {
    assert.deepEqual(readRuntimeConnection(), config);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: config.origin, token: config.jobToken })?.ok, true);
    win.__BETTER_ME_RUNTIME__ = { ...config, origin: "https://other.example.invalid" }; assert.equal(readRuntimeConnection(), undefined);
    win.location.origin = "http://workspace.example.invalid"; win.__BETTER_ME_RUNTIME__ = { ...config, origin: win.location.origin }; assert.equal(readRuntimeConnection(), undefined);
  } finally { if (previous) Object.defineProperty(globalThis, "window", previous); else Reflect.deleteProperty(globalThis, "window"); }
});

test("browser runtime and index autoconnection only accept the exact local gateway", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const config = { mode: "docker", origin: "http://127.0.0.1:8080", agentToken: "a".repeat(43), jobToken: "j".repeat(43) };
  const win = { location: { origin: config.origin }, __BETTER_ME_RUNTIME__: config };
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  try {
    assert.deepEqual(readRuntimeConnection(), config);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: config.origin, token: config.jobToken })?.ok, true);
    win.__BETTER_ME_RUNTIME__ = { ...config, origin: "https://evil.invalid" };
    assert.equal(readRuntimeConnection(), undefined);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: "https://evil.invalid", token: config.jobToken }), undefined);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: "http://evil.invalid:8080", token: config.jobToken }), undefined);
  } finally { if (previous) Object.defineProperty(globalThis, "window", previous); else Reflect.deleteProperty(globalThis, "window"); }
});

test("desktop injection preserves the gateway origin and token guards", async () => {
  const root = await mkdtemp(join(tmpdir(), "betterme-desktop-gateway-"));
  const origins: string[] = [];
  const gateway = createRuntimeGateway({
    mode: "desktop",
    root,
    origins,
    agentEndpoint: "http://127.0.0.1:1",
    jobEndpoint: "http://127.0.0.1:1",
    agentToken: "a".repeat(43),
    jobToken: "j".repeat(43),
    networkSettingsFile: join(root, "network-settings.json"),
    jdMiddleware: jdExtractionMiddleware,
    health: async () => true,
  });
  const url = await listen(gateway); origins.push(url);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const config = { mode: "desktop", origin: url, agentToken: "a".repeat(43), jobToken: "j".repeat(43) };
  const win = { location: { origin: url }, __BETTER_ME_RUNTIME__: config };
  try {
    assert.match(await (await fetch(url + "/__better-me/runtime.js")).text(), /"mode":"desktop"/);
    assert.equal((await fetch(url + "/api/network/settings")).status, 200, "desktop exposes network proxy settings");
    const settings = { mode: "manual", proxyUrl: "http://127.0.0.1:18901", bypass: "" };
    assert.equal((await fetch(url + "/api/network/settings", { method: "PUT",
      headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ settings }),
    })).status, 200);
    assert.equal((await getNetworkOperation()).routeFor(new URL("https://fixture.invalid")).proxyUrl, settings.proxyUrl);
    assert.equal((await fetch(url + "/api/opportunities/source")).status, 405, "desktop exposes ATS opportunity sources instead of 501");
    assert.equal((await fetch(url + "/api/jd/browser-session")).status, 403, "desktop routes /api/jd/* to extraction middleware origin guard instead of 501");
    assert.equal((await fetch(url + "/api/jd/extract", { method: "GET", headers: { Origin: url } })).status, 405, "desktop routes /api/jd/extract to method validation instead of 501");
    Object.defineProperty(globalThis, "window", { configurable: true, value: win });
    assert.deepEqual(readRuntimeConnection(), config);
    for (const invalid of [{ origin: url + "/subpath" }, { origin: "http://localhost:1" }, { agentToken: "short" }, { jobToken: "bad token" }, { mode: "arbitrary" }]) {
      win.__BETTER_ME_RUNTIME__ = { ...config, ...invalid };
      assert.equal(readRuntimeConnection(), undefined);
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous); else Reflect.deleteProperty(globalThis, "window");
    await close(gateway); await rm(root, { recursive: true, force: true });
  }
});

test("desktop Windows-style dedicated profiles resolve below the private runtime directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "betterme-desktop-profile-"));
  try {
    await configureDesktopJdBridge(root);
    const inspected: string[] = [];
    for (const platform of ["猎聘", "BOSS直聘", "51JOB"] as const) {
      const browser = createNativeLiepinBrowser({ platform, inspectProfileOccupancy: async profile => {
        inspected.push(profile);
        return "clear";
      } });
      await browser.stop();
    }
    assert.equal(new Set(inspected).size, 3);
    assert.ok(inspected.every(profile => profile.startsWith(join(root, "recruitment-browser"))));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("packaged desktop never attaches to or stops a pre-existing debug listener", async () => {
  const root = await mkdtemp(join(tmpdir(), "betterme-desktop-debug-ownership-"));
  let requests = 0;
  const foreign = createServer((_req, res) => { requests++; res.end("{}"); });
  const port = Number(new URL(await listen(foreign)).port);
  try {
    await configureDesktopJdBridge(root);
    assert.equal(await checkCdpRunning(port), false);
    assert.equal(await killRealChromeCdp(port), true);
    assert.equal(foreign.listening, true);
    assert.equal(requests, 0);
  } finally { await close(foreign); await rm(root, { recursive: true, force: true }); }
});

test("desktop routes paired bridge transfers without opening unrelated APIs and awaits final cleanup", async () => {
  const root = await mkdtemp(join(tmpdir(), "betterme-desktop-bridge-"));
  const origins: string[] = [];
  const cleanupStarted = Promise.withResolvers<void>();
  const cleanupFinished = Promise.withResolvers<void>();
  const gateway = createRuntimeGateway({
    mode: "desktop", root, origins, agentEndpoint: "http://127.0.0.1:1", jobEndpoint: "http://127.0.0.1:1",
    agentToken: "fixture-agent", jobToken: "fixture-jobs", networkSettingsFile: join(root, "network-settings.json"),
    jdMiddleware: jdExtractionMiddleware, health: async () => true,
    onClose: async () => { cleanupStarted.resolve(); await cleanupFinished.promise; },
  });
  const url = await listen(gateway); origins.push(url);
  const sender = "chrome-extension://syntheticfixture";
  const submit = (route: string, origin: string, body: unknown, headers = {}) => fetch(url + "/api/jd/" + route, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  let closing: Promise<void> | undefined;
  try {
    const grant = await submit("bridge-grant", url, { purpose: "job", origin: sender }, { "X-BetterMe-Bridge": "1" });
    assert.equal(grant.status, 200);
    const { token } = await grant.json();
    const preflight = (origin: string) => fetch(url + "/api/jd/sync-extension", {
      method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type", "Sec-Fetch-Site": "cross-site" },
    });
    const permitted = await preflight(sender);
    assert.equal(permitted.status, 204);
    assert.equal(permitted.headers.get("access-control-allow-origin"), sender);
    assert.equal((await preflight("https://other.invalid")).status, 403);
    const job = { title: "Fixture role", company: "Fixture employer", description: "Synthetic job description for bridge verification." };
    const headers = { Authorization: "Bearer " + token, "Sec-Fetch-Site": "cross-site" };
    assert.equal((await submit("sync-extension", sender, job, headers)).status, 200);
    assert.equal((await submit("sync-extension", sender, job, headers)).status, 403);
    assert.equal((await submit("extract", sender, {}, headers)).status, 403);
    assert.equal((await fetch(url + "/api/jd/sync-extension", { headers: { Origin: sender } })).status, 403);

    let closed = false;
    closing = close(gateway).then(() => { closed = true; });
    await cleanupStarted.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(closed, false, "close callback waits for the browser cleanup");
  } finally {
    cleanupFinished.resolve();
    await (closing ?? close(gateway));
    await rm(root, { recursive: true, force: true });
  }
});

test("desktop chooses native Windows engines only for the route attested before first use", async () => {
  const matches = (host: string) => host === "m.liepin.com" || host === "m.zhipin.com";
  const loadNetwork = async () => ({
    fetch: async () => assert.fail("selection must not fetch a recruitment site"),
    routeFor: (url: URL) => ({ mode: "manual" as const, source: "fixture", proxyUrl: matches(url.hostname) ? "http://127.0.0.1:17891" : "http://127.0.0.1:19000" }),
  });
  const checks: Array<string | undefined> = [];
  const verify = async (proxy: string | undefined) => { checks.push(proxy); return proxy === "http://127.0.0.1:17891"; };
  assert.deepEqual(await desktopNativeBrowserSelection("win32", loadNetwork, verify), {
    useNativeLiepin: true, useNativeBoss: true, useNative51Job: false,
  });
  assert.deepEqual(checks, ["http://127.0.0.1:17891", "http://127.0.0.1:19000"]);
  assert.deepEqual(await desktopNativeBrowserSelection("win32", async () => { throw new Error("fixture not configured"); }, verify), {
    useNativeLiepin: false, useNativeBoss: false, useNative51Job: false,
  });
});

test("the desktop managed search and standard JD share the window-specific private profile root", async () => {
  const { getJobBrowserProfileRoot } = await import("../server/jd-browser.ts");
  const root = await mkdtemp(join(tmpdir(), "betterme-desktop-managed-profile-"));
  try {
    await configureDesktopJdBridge(root);
    assert.equal(getJobBrowserProfileRoot(), join(root, "recruitment-browser"));
  } finally { await rm(root, { recursive: true, force: true }); }
});
