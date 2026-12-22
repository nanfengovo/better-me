import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import {
  createRuntimeGateway,
  isLoopbackRemoteAddress,
  trustedRuntimeRequest,
} from "../server/runtime-gateway.ts";
import {
  ControlledEgressError,
  guardedFetchText,
  readResponseTextBounded,
} from "../server/controlled-egress.ts";
import { parseJobLocationHints, reverseLookupJobOffice } from "../server/office-reverse-lookup.ts";
import { lookupCompanyIntelligence } from "../server/company-intelligence.ts";
import { closeNearbyAtlasHandle, fetchLocalIndexedNearbyEmployers } from "../server/nearby-companies.ts";
import { fetchLinkedInDirect } from "../server/jd-live-batch-search.ts";
import { createPersistentJobBrowser } from "../server/jd-persistent-browser.ts";
import { allowedBrowserResource } from "../server/jd-browser.ts";
import {
  configureDesktopJdBridge,
  handleDesktopJdRequest,
  stopDesktopJdBrowser,
} from "../server/jd-desktop-bridge.ts";
import {
  checkCdpRunning,
  connectRealChromeCdp,
  injectPlatformCookies,
} from "../server/jd-real-chrome-launcher.ts";
import { createJobSessionRouter, type JobSessionBackend } from "../server/jd-session-router.ts";
import { resolveMacSwiftBinary } from "../server/jd-harvest-visual-runtime.ts";
import { readRuntimeConnection, SESSION_AUTH_TOKEN } from "../src/lib/runtime-connection.ts";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolveClose, rejectClose) =>
    server.close((err) => (err ? rejectClose(err) : resolveClose())),
  );
}

test("P0-2 topology matrix: Docker/OIDC mode hides tokens, injects Bearer server-side per session, gates admin mutations; desktop mode enforces loopback socket address", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "betterme-p02-matrix-"));
  const upstreamHeaders: Array<{ url: string; auth?: string; owner?: string | string[] }> = [];
  const backend = createServer((req, res) => {
    if (req.url === "/api/v1/agent/identity/session") {
      res.setHeader("Content-Type", "application/json");
      const cookie = req.headers.cookie ?? "";
      if (cookie.includes("betterme_session=admin-tok")) {
        res.setHeader("X-BetterMe-Admin", "1");
        res.end(JSON.stringify({ principal: { id: "u-admin", username: "admin", displayName: "Admin" } }));
        return;
      }
      if (cookie.includes("betterme_session=user-tok")) {
        res.setHeader("X-BetterMe-Admin", "0");
        res.end(JSON.stringify({ principal: { id: "u-user", username: "user", displayName: "User" } }));
        return;
      }
      res.end(JSON.stringify({ principal: null }));
      return;
    }
    upstreamHeaders.push({ url: req.url ?? "", auth: req.headers.authorization, owner: req.headers["x-betterme-owner"] });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });
  const endpoint = await listen(backend);
  const origins: string[] = [];
  const agentToken = "a".repeat(48);
  const jobToken = "j".repeat(48);
  const gateway = createRuntimeGateway({
    mode: "docker",
    oidcEnabled: true,
    root,
    origins,
    agentEndpoint: endpoint,
    jobEndpoint: endpoint,
    agentToken,
    jobToken,
    networkSettingsFile: join(root, "net.json"),
    health: async () => true,
  });
  const url = await listen(gateway);
  origins.push(url);
  t.after(async () => {
    await closeServer(gateway);
    await closeServer(backend);
    await rm(root, { recursive: true, force: true });
  });

  // 1. Unauthenticated runtime.js leaks zero tokens.
  const runtimeJs = await (await fetch(url + "/__better-me/runtime.js")).text();
  assert.equal(runtimeJs.includes(agentToken), false);
  assert.equal(runtimeJs.includes(jobToken), false);
  assert.match(runtimeJs, /"sessionAuth":true/);

  // 2. Unauthenticated local-job-index, /api/network/*, /api/v1/* are rejected with 401.
  for (const path of ["/__better-me/dev/local-job-index", "/api/network/settings", "/api/v1/agent/tasks", "/api/v1/jobs/search"]) {
    assert.equal((await fetch(url + path)).status, 401, `expected 401 on anonymous ${path}`);
  }

  // 3. Validated session cookie triggers server-side Bearer injection for both agent and job APIs,
  //    and unconditionally overwrites X-BetterMe-Owner on BOTH agent-host and job-service routes (spoofed or omitted),
  //    while stripping spoofed X-BetterMe-Owner on unauthenticated public bootstrap routes.
  const publicBootstrapSpoofed = await fetch(url + "/api/v1/agent/identity/providers", {
    headers: { "X-BetterMe-Owner": "u-admin-spoofed" },
  });
  assert.equal(publicBootstrapSpoofed.status, 200);
  const userAgentSpoofedOwner = await fetch(url + "/api/v1/agent/tasks", {
    headers: { Cookie: "betterme_session=user-tok", "X-BetterMe-Owner": "u-admin-spoofed" },
  });
  assert.equal(userAgentSpoofedOwner.status, 200);
  const userAgentOmittedOwner = await fetch(url + "/api/v1/agent/tasks", {
    headers: { Cookie: "betterme_session=user-tok" },
  });
  assert.equal(userAgentOmittedOwner.status, 200);
  const userJobOmittedOwner = await fetch(url + "/api/v1/jobs/search", {
    method: "POST",
    headers: { Origin: url, Cookie: "betterme_session=user-tok", "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(userJobOmittedOwner.status, 200);
  const userJobSpoofedOwner = await fetch(url + "/api/v1/jobs/search", {
    method: "POST",
    headers: {
      Origin: url,
      Cookie: "betterme_session=user-tok",
      "X-BetterMe-Owner": "u-admin-spoofed",
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  assert.equal(userJobSpoofedOwner.status, 200);
  const staleTab = await fetch(url + "/api/v1/dataset/sync-page", {
    method: "POST", headers: { Origin: url, Cookie: "betterme_session=user-tok", "Content-Type": "application/json",
      "X-BetterMe-Expected-Owner": "other-user" }, body: "{}",
  });
  assert.equal(staleTab.status, 409);
  assert.deepEqual(await staleTab.json(), { error: "identity_changed" });
  for (const taskPath of ["/api/v1/agent/tasks", "/api/v1/agent/tasks/employer-openai", "/api/v1/agent/career-tasks/ct_old/start"]) {
    const staleOwner = await fetch(url + taskPath, {
      method: "POST", headers: { Origin: url, Cookie: "betterme_session=user-tok", "Content-Type": "application/json",
        "X-BetterMe-Owner": "previous-owner" }, body: "{}",
    });
    assert.equal(staleOwner.status, 409);
    assert.deepEqual(await staleOwner.json(), { error: "identity_changed" });
  }
  const userRunsSpoofedOwner = await fetch(url + "/api/v1/runs", {
    headers: { Cookie: "betterme_session=user-tok", "X-BetterMe-Owner": "u-admin-spoofed" },
  });
  assert.equal(userRunsSpoofedOwner.status, 200);
  assert.deepEqual(upstreamHeaders, [
    { url: "/api/v1/agent/identity/providers", auth: `Bearer ${agentToken}`, owner: undefined },
    { url: "/api/v1/agent/tasks", auth: `Bearer ${agentToken}`, owner: "u-user" },
    { url: "/api/v1/agent/tasks", auth: `Bearer ${agentToken}`, owner: "u-user" },
    { url: "/api/v1/jobs/search", auth: `Bearer ${jobToken}`, owner: "u-user" },
    { url: "/api/v1/jobs/search", auth: `Bearer ${jobToken}`, owner: "u-user" },
    { url: "/api/v1/runs", auth: `Bearer ${jobToken}`, owner: "u-user" },
  ]);

  // 4. Non-admin session cannot mutate global network settings or invoke proxy SSRF/detection endpoints;
  //    even admin session cannot probe loopback or RFC1918 proxy targets via POST /api/network/test.
  const putSettings = (cookie: string) =>
    fetch(url + "/api/network/settings", {
      method: "PUT",
      headers: { Origin: url, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { mode: "direct", proxyUrl: "", bypass: "" } }),
    });
  assert.equal((await putSettings("betterme_session=user-tok")).status, 403);
  assert.equal((await putSettings("betterme_session=admin-tok")).status, 200);

  assert.equal(
    (await fetch(url + "/api/network/detect", { headers: { Cookie: "betterme_session=user-tok" } })).status,
    403,
    "non-admin must be blocked from host proxy port detection",
  );
  const postProxyTest = (cookie: string, proxyUrl: string) =>
    fetch(url + "/api/network/test", {
      method: "POST",
      headers: { Origin: url, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { mode: "manual", proxyUrl, bypass: "" }, target: "51job" }),
    });
  assert.equal((await postProxyTest("betterme_session=user-tok", "http://93.184.216.34:8080")).status, 403);
  for (const internalProxy of [
    "http://127.0.0.1:6379",
    "http://localhost:8080",
    "http://10.0.0.5:8080",
    "http://172.16.4.2:2375",
    "http://192.168.1.1:8080",
    "http://169.254.169.254:80",
  ]) {
    const ssrfRes = await postProxyTest("betterme_session=admin-tok", internalProxy);
    assert.equal(ssrfRes.status, 400, `expected 400 SSRF block for internal proxy ${internalProxy}`);
  }

  // 5. Desktop loopback socket remoteAddress verification rejects LAN/remote peers.
  assert.equal(isLoopbackRemoteAddress("127.0.0.1"), true);
  assert.equal(isLoopbackRemoteAddress("::1"), true);
  assert.equal(isLoopbackRemoteAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackRemoteAddress("192.168.1.50"), false);
  assert.equal(isLoopbackRemoteAddress("10.0.0.9"), false);

  const fakeReq = (remoteAddress: string): IncomingMessage =>
    ({
      method: "GET",
      headers: { host: "127.0.0.1:5173" },
      socket: { remoteAddress },
    }) as unknown as IncomingMessage;
  assert.equal(trustedRuntimeRequest(fakeReq("127.0.0.1"), ["http://127.0.0.1:5173"], { requireLoopbackSocket: true }), true);
  assert.equal(trustedRuntimeRequest(fakeReq("192.168.1.50"), ["http://127.0.0.1:5173"], { requireLoopbackSocket: true }), false);
});

test("S1 & S2: controlled-egress, office-reverse-lookup Tier 1B, and fetchLinkedInDirect enforce SSRF, redirect, DNS rebinding, streaming byte cap, and final URL authwall detection", async () => {
  // 1. controlled-egress SSRF + redirect + streaming cap matrix.
  for (const blockedUrl of [
    "http://127.0.0.1/secret",
    "https://127.0.0.1/secret",
    "https://10.0.0.1/internal",
    "https://169.254.169.254/latest/meta-data/",
    "https://localhost/admin",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://evil.example.com/job/1",
  ]) {
    await assert.rejects(
      guardedFetchText(blockedUrl, {
        allowedDomains: ["zhipin.com", "linkedin.com"],
        resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
        fetcher: async () => {
          throw new Error("fetcher must never be called for blocked URL");
        },
      }),
      (err: unknown) => err instanceof ControlledEgressError,
      `expected ${blockedUrl} to be blocked`,
    );
  }

  // DNS rebinding to metadata/private IP is blocked before fetcher runs.
  await assert.rejects(
    guardedFetchText("https://www.zhipin.com/job_detail/rebind.html", {
      allowedDomains: ["zhipin.com"],
      resolveDns: async () => [{ address: "169.254.169.254", family: 4 }],
      fetcher: async () => {
        throw new Error("fetcher must never run when DNS resolves to metadata IP");
      },
    }),
    (err: unknown) => err instanceof ControlledEgressError && err.code === "ssrf_blocked_private_ip",
  );

  // Redirect hop to private IP or disallowed domain is blocked with redirect: "manual".
  await assert.rejects(
    guardedFetchText("https://www.zhipin.com/job_detail/redirect.html", {
      allowedDomains: ["zhipin.com"],
      resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
      fetcher: async (_url, init) => {
        assert.equal(init?.redirect, "manual");
        return new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
      },
    }),
    (err: unknown) => err instanceof ControlledEgressError,
  );

  // Manual redirect within allowed domain preserves final post-redirect URL.
  const redirectedText = await guardedFetchText("https://www.linkedin.com/jobs/search?keywords=C%23", {
    allowedDomains: ["linkedin.com"],
    resolveDns: async () => [{ address: "13.107.42.14", family: 4 }],
    fetcher: async (u, init) => {
      assert.equal(init?.redirect, "manual");
      if (u.includes("/jobs/search")) {
        return new Response("", { status: 302, headers: { location: "https://www.linkedin.com/authwall?trk=gf" } });
      }
      return new Response("<html><body>Sign in</body></html>", { status: 200 });
    },
  });
  assert.equal(redirectedText.url, "https://www.linkedin.com/authwall?trk=gf");

  // Streaming byte cap rejects oversized body BEFORE full decode.
  let chunksRead = 0;
  const oversizedStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksRead++;
      controller.enqueue(new Uint8Array(1024).fill(65));
      if (chunksRead > 20) controller.close();
    },
  });
  await assert.rejects(
    readResponseTextBounded(new Response(oversizedStream, { status: 200 }), 2048),
    (err: unknown) => err instanceof ControlledEgressError && err.code === "response_too_large",
  );
  assert.ok(chunksRead <= 4, `stream must abort early instead of reading full body (read ${chunksRead} chunks)`);

  // 2. office-reverse-lookup Tier 1B refuses SSRF listingUrl without calling raw fetcher.
  const calledUrls: string[] = [];
  const ssrfLookup = await reverseLookupJobOffice(
    {
      jobId: "job-ssrf-1",
      companyName: "未知测试企业",
      jobTitle: "工程师",
      locationRaw: "上海·浦东新区",
      listingUrl: "http://169.254.169.254/latest/meta-data/",
      allowDetailFetch: true,
      allowWebSearch: false,
    },
    {
      amapKey: "",
      disableCache: true,
      fetch: async (u) => {
        calledUrls.push(u);
        return new Response("[]", { status: 200 });
      },
    },
  );
  assert.equal(calledUrls.some((u) => u.includes("169.254.169.254")), false, "Tier 1B must never fetch metadata URL");
  assert.ok(ssrfLookup.steps.some((s) => s.stage === "detail-extract" && s.detail.includes("安全出站校验")));

  // 3. fetchLinkedInDirect uses final post-redirect response.url (not initial pageUrls[i]) for /authwall detection.
  const linkedinRes = await fetchLinkedInDirect(
    { provider: "linkedin", platform: "LinkedIn", url: "https://www.linkedin.com/jobs/search?keywords=C%23" },
    "C#",
    undefined,
    "quick",
    1,
    undefined,
    [
      async () => {
        const res = new Response("<html><body><h1>Sign in to LinkedIn</h1><p>Please sign in to view jobs.</p></body></html>", { status: 200 });
        Object.defineProperty(res, "url", { value: "https://www.linkedin.com/authwall?trk=gf" });
        return res;
      },
    ],
  );
  assert.equal(linkedinRes.status, "login_required", "authwall redirect must be detected via final post-redirect URL");
  assert.equal(linkedinRes.coverage.failureKind, "login");
});

test("S3: createPersistentJobBrowser blocks serviceWorkers and WebSockets in production (not just isTestLaunch)", async (t) => {
  const userDataDir = await mkdtemp(join(tmpdir(), "betterme-s3-browser-"));
  t.after(() => rm(userDataDir, { recursive: true, force: true }));

  let capturedLaunchOptions: Record<string, unknown> | undefined;
  let wsHandlerRegistered = false;
  let wsClosed = false;

  const makeMockPage = () => {
    let closed = false;
    return Object.assign(new EventEmitter(), {
      isClosed: () => closed,
      url: () => "https://www.zhipin.com/",
      route: async () => undefined,
      goto: async () => undefined,
      addInitScript: async () => undefined,
      setDefaultTimeout: () => undefined,
      close: async () => {
        closed = true;
      },
    }) as unknown as Page;
  };

  const initialPage = makeMockPage();
  let contextClosed = false;
  const context = Object.assign(new EventEmitter(), {
    pages: () => [initialPage],
    newPage: async () => makeMockPage(),
    route: async () => undefined,
    routeWebSocket: async (_pattern: unknown, handler: (ws: { close: () => Promise<void> }) => unknown) => {
      wsHandlerRegistered = true;
      await handler({
        close: async () => {
          wsClosed = true;
        },
      });
    },
    isClosed: () => contextClosed,
    close: async () => {
      contextClosed = true;
    },
  }) as unknown as BrowserContext;

  const browser = createPersistentJobBrowser({
    rootDirectory: userDataDir,
    allowedResource: () => true,
    inspectProfileOccupancy: async () => "clear",
    launch: async (_dir, opts) => {
      capturedLaunchOptions = opts as unknown as Record<string, unknown>;
      return context;
    },
  });
  const lease = await browser.acquire("BOSS直聘", {
    fetch,
    routeFor: () => ({ mode: "direct", source: "fixture" }),
  });
  try {
    assert.equal(capturedLaunchOptions?.serviceWorkers, "block");
    assert.equal(wsHandlerRegistered, true);
    assert.equal(wsClosed, true);
  } finally {
    await lease.release();
    await browser.stop();
  }
});

test("S4: allowedBrowserResource anchors registrable domains strictly (no substring bypass)", () => {
  assert.equal(allowedBrowserResource("https://www.seek.com.au/job/123", "Seek", "document"), true);
  assert.equal(allowedBrowserResource("https://au.indeed.com/viewjob?jk=1", "Indeed", "document"), true);
  assert.equal(allowedBrowserResource("https://au.gradconnection.com/job/1", "GradConnection", "document"), true);
  assert.equal(allowedBrowserResource("https://www.jora.com/job/1", "Seek", "document"), true);

  for (const [url, platform] of [
    ["https://evil-seek.attacker.com/job/1", "Seek"],
    ["https://seek.com.au.evil.org/job/1", "Seek"],
    ["https://fakeindeed.example/job/1", "Indeed"],
    ["https://notgradconnection.evil.org/job/1", "GradConnection"],
    ["https://myjora.evil.com/job/1", "Seek"],
    ["https://www.zhipin.com.evil.org/job/1", "BOSS直聘"],
  ] as const) {
    assert.equal(allowedBrowserResource(url, platform, "document"), false, `${url} must be rejected for ${platform}`);
  }
});

test("S5: handleDesktopJdRequest default-denies all /api/jd/* endpoints without x-betterme-recruitment-window token", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-s5-bridge-"));
  const windowToken = "w".repeat(64);
  await configureDesktopJdBridge(dir, {
    windowToken,
    request: async () => ({ ok: true }),
  });
  const server = createServer((req, res) => {
    void handleDesktopJdRequest(req, res, () => {
      res.writeHead(404).end();
    });
  });
  const url = await listen(server);
  t.after(async () => {
    await stopDesktopJdBrowser();
    await closeServer(server);
    await rm(dir, { recursive: true, force: true });
  });

  for (const [method, path] of [
    ["POST", "/api/jd/real-chrome"],
    ["POST", "/api/jd/bridge-grant"],
    ["GET", "/api/jd/sync-extension"],
    ["POST", "/api/jd/embedded-accounts"],
    ["POST", "/api/jd/unknown-future-route"],
  ] as const) {
    const res = await fetch(url + path, {
      method,
      headers: { Origin: url, "Content-Type": "application/json" },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    assert.equal(res.status, 403, `expected 403 without window token on ${method} ${path}`);
  }
});

test("S7: real-chrome launcher refuses unowned local debug listeners and never defaults unknown domain-less cookies to .zhipin.com", async (t) => {
  // Foreign port listener with no BetterMe ownership marker must be refused even without configureDesktopChrome.
  let hits = 0;
  const foreign = createServer((_req, res) => {
    hits++;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ Browser: "Chrome/131.0" }));
  });
  const foreignUrl = await listen(foreign);
  const foreignPort = Number(new URL(foreignUrl).port);
  t.after(() => closeServer(foreign));

  assert.equal(await checkCdpRunning(foreignPort), false, "unowned CDP port must report false");
  await assert.rejects(connectRealChromeCdp(foreignPort), /拒绝附着|未归属/);
  assert.equal(hits, 0, "must not probe or hijack an unowned debug listener");

  // Unknown domain-less cookie is skipped (not injected under .zhipin.com).
  const res = await injectPlatformCookies(
    [{ name: "mystery_cookie", value: "abc" }],
    { port: foreignPort },
  );
  assert.equal(res.success, false);
  assert.equal(res.count, 0);
});

test("T7, T8, S6, S11, S12: static & unit checks for runtime-server definitions, macOS swift shim avoidance, Vite origin safety, and clean scripts", async () => {
  const repoRoot = resolve(import.meta.dirname, "..", "..", "..");

  // T7: runtime-server uses BUILTIN_RUNTIME_DEFINITIONS rather than empty array.
  const runtimeServerSrc = await readFile(join(repoRoot, "apps/web/server/runtime-server.ts"), "utf8");
  assert.match(runtimeServerSrc, /BUILTIN_RUNTIME_DEFINITIONS/);
  assert.doesNotMatch(runtimeServerSrc, /runtimeDefinitions:\s*\[\s*\]/);

  // T8: selectSearch honors useNative* flags (false by default).
  const makeBackend = (name: string): JobSessionBackend => ({
    start: async (_o, input) => ({ sessionId: name, platform: "51JOB", url: input, expiresAt: new Date().toISOString() }),
    startSearch: async (_o, input) => ({ sessionId: name, platform: input.provider === "boss" ? "BOSS直聘" : "51JOB", url: "https://www.zhipin.com", expiresAt: new Date().toISOString() }),
    read: async () => ({ text: name, method: "fixture", provenance: { kind: "link", platform: "51JOB", url: "https://www.zhipin.com", observedAt: new Date().toISOString() } }),
    inspect: async () => ({ snapshotState: "ready", pageState: "original_job", pageLoad: { readyState: "complete", content: "visible_text", visibleFrames: 0 }, scriptErrors: 0, mainDocument: { state: "response", status: 200 }, mainDocumentRequests: 1, resources: [], truncated: false, blockedPopups: 0, blockedSockets: 0 }),
    focus: async () => ({ activationRequested: true }),
    close: async () => ({ closed: true }),
    closeAll: async () => undefined,
    stopBrowser: async () => undefined,
    owns: () => false,
    hasSession: () => false,
  });
  const router = createJobSessionRouter(makeBackend("standard"), makeBackend("native-liepin"), {
    nativeBoss: makeBackend("native-boss"),
    native51Job: makeBackend("native-51job"),
  });
  const bossSearch = await router.startSearch("owner", { provider: "boss", keyword: "Rust" });
  assert.equal(bossSearch.sessionId, "standard", "selectSearch must route to standard when useNativeBoss is not enabled");

  // T8: resolveMacSwiftBinary never returns /usr/bin/swift stub and returns null on non-darwin.
  assert.equal(resolveMacSwiftBinary("linux"), null);
  assert.equal(resolveMacSwiftBinary("win32"), null);
  const darwinSwift = resolveMacSwiftBinary("darwin");
  assert.notEqual(darwinSwift, "/usr/bin/swift", "must never execute /usr/bin/swift shim that pops macOS CLT GUI dialog");

  // S6: vite.config.ts must not unconditionally allow any https:// origin.
  const viteSrc = await readFile(join(repoRoot, "apps/web/vite.config.ts"), "utf8");
  assert.doesNotMatch(viteSrc, /startsWith\(["']https:\/\/["']\)/);

  // S11: scripts/clean-and-sync-real-atlas.ts contains no hardcoded AMap key and refuses unconfirmed invocation.
  const cleanScriptSrc = await readFile(join(repoRoot, "scripts/clean-and-sync-real-atlas.ts"), "utf8");
  assert.equal(cleanScriptSrc.includes("c4d8e7b2a1f94082e6d5a3b7c8e9f012"), false, "hardcoded AMap key must be removed");
  assert.match(cleanScriptSrc, /--confirm/);
  const cleanMod = await import("../../../scripts/clean-and-sync-real-atlas.ts");
  await assert.rejects(cleanMod.cleanAndSyncRealAtlas(), /--confirm/);

  // S12: alignment fixture script uses synthetic persona fields and .invalid email domain (zero real PII literals in repo or tests).
  const alignScriptPath = join(repoRoot, "scripts/test-jd-alignment-zhanghaidong.mjs");
  try {
    const alignScriptSrc = await readFile(alignScriptPath, "utf8");
    assert.match(alignScriptSrc, /示例候选人A/);
    assert.match(alignScriptSrc, /@example\.invalid/);
    assert.doesNotMatch(alignScriptSrc, /@(?:gmail|163|qq|outlook|hotmail)\.com/i);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
});

test("Server domain & tenant hygiene: overseas countryCode non-fabrication, unknown JV jurisdiction non-fabrication, and nearby-companies owner_id scoping", async (t) => {
  // 1. parseJobLocationHints preserves empty countryCode for non-CJK overseas hints instead of forcing "CN".
  assert.equal(parseJobLocationHints({ locationRaw: "London · Canary Wharf" }).countryCode, "");
  assert.equal(parseJobLocationHints({ locationRaw: "New York, NY" }).countryCode, "");
  assert.equal(parseJobLocationHints({ locationRaw: "上海·徐汇区" }).countryCode, "CN");
  assert.equal(parseJobLocationHints({ locationRaw: "Hong Kong" }).countryCode, "HK");

  // 2. lookupCompanyIntelligence never fabricates "US" when a joint venture's foreign partner country is undisclosed.
  const unknownJv = await lookupCompanyIntelligence({
    companyName: "示例联合智造合资有限公司",
    jobTexts: ["企业性质：中外合资企业"],
    enableWebSearch: false,
  });
  const foreignController = unknownJv.controllers.find((c) => c.jurisdictionCode !== "CN");
  assert.equal(foreignController?.jurisdictionCode, "UNKNOWN");

  // 3. fetchLocalIndexedNearbyEmployers isolates SQLite indexed employers by ownerId.
  const tmpDir = await mkdtemp(join(tmpdir(), "betterme-nearby-tenant-"));
  t.after(async () => {
    closeNearbyAtlasHandle();
    await rm(tmpDir, { recursive: true, force: true });
  });
  const dbPath = join(tmpDir, "jobs.sqlite");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE companies (id TEXT PRIMARY KEY, document TEXT NOT NULL);
    CREATE TABLE locations (id TEXT PRIMARY KEY, latitude REAL, longitude REAL, document TEXT NOT NULL);
    CREATE TABLE jobs (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, document TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT 'local');
    CREATE TABLE job_locations (job_id TEXT NOT NULL, location_id TEXT NOT NULL, PRIMARY KEY(job_id, location_id));
  `);
  db.prepare("INSERT INTO companies(id, document) VALUES (?, ?)").run("c-a", JSON.stringify({ names: ["租户A私密研发有限公司"] }));
  db.prepare("INSERT INTO companies(id, document) VALUES (?, ?)").run("c-b", JSON.stringify({ names: ["租户B独立科技有限公司"] }));
  db.prepare("INSERT INTO locations(id, latitude, longitude, document) VALUES (?, ?, ?, ?)").run(
    "loc-a",
    31.2,
    121.6,
    JSON.stringify({ precision: "address", streetAddress: "科苑路88号" }),
  );
  db.prepare("INSERT INTO locations(id, latitude, longitude, document) VALUES (?, ?, ?, ?)").run(
    "loc-b",
    31.201,
    121.601,
    JSON.stringify({ precision: "address", streetAddress: "祖冲之路100号" }),
  );
  db.prepare("INSERT INTO jobs(id, company_id, document, owner_id) VALUES (?, ?, ?, ?)").run("j-a", "c-a", "{}", "owner-a");
  db.prepare("INSERT INTO jobs(id, company_id, document, owner_id) VALUES (?, ?, ?, ?)").run("j-b", "c-b", "{}", "owner-b");
  db.prepare("INSERT INTO job_locations(job_id, location_id) VALUES (?, ?)").run("j-a", "loc-a");
  db.prepare("INSERT INTO job_locations(job_id, location_id) VALUES (?, ?)").run("j-b", "loc-b");
  db.close();

  const ownerAResults = await fetchLocalIndexedNearbyEmployers(121.6, 31.2, 2_000, { ownerId: "owner-a", dbFile: dbPath });
  const ownerBResults = await fetchLocalIndexedNearbyEmployers(121.6, 31.2, 2_000, { ownerId: "owner-b", dbFile: dbPath });
  const ownerCResults = await fetchLocalIndexedNearbyEmployers(121.6, 31.2, 2_000, { ownerId: "owner-c", dbFile: dbPath });
  assert.deepEqual(ownerAResults.map((r) => r.name), ["租户A私密研发有限公司"]);
  assert.deepEqual(ownerBResults.map((r) => r.name), ["租户B独立科技有限公司"]);
  assert.deepEqual(ownerCResults, []);
});

test("P1 integration: readRuntimeConnection accepts valid sessionAuth:true configs, exports SESSION_AUTH_TOKEN, and rejects malformed configs", () => {
  assert.equal(SESSION_AUTH_TOKEN, "__better_me_session_auth__");
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const httpsOrigin = "https://workspace.example.invalid";
  const localOrigin = "http://127.0.0.1:8080";
  const win: { location: { origin: string }; __BETTER_ME_RUNTIME__: unknown } = {
    location: { origin: httpsOrigin },
    __BETTER_ME_RUNTIME__: undefined,
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  try {
    // Valid HTTPS Docker sessionAuth: true config (no raw tokens).
    const validHttps = { mode: "docker", origin: httpsOrigin, sessionAuth: true } as const;
    win.__BETTER_ME_RUNTIME__ = validHttps;
    assert.deepEqual(readRuntimeConnection(), validHttps);

    // Valid loopback HTTP sessionAuth: true config.
    win.location.origin = localOrigin;
    const validLocal = { mode: "docker", origin: localOrigin, sessionAuth: true } as const;
    win.__BETTER_ME_RUNTIME__ = validLocal;
    assert.deepEqual(readRuntimeConnection(), validLocal);

    const validDesktopSession = { mode: "desktop", origin: localOrigin, sessionAuth: true } as const;
    win.__BETTER_ME_RUNTIME__ = validDesktopSession;
    assert.deepEqual(readRuntimeConnection(), validDesktopSession);

    // Rejects tokens alongside sessionAuth: true, mismatched origin, subpath, remote HTTP, invalid mode, non-boolean sessionAuth.
    for (const invalid of [
      { mode: "docker", origin: localOrigin, sessionAuth: true, agentToken: "a".repeat(43) },
      { mode: "docker", origin: localOrigin, sessionAuth: true, jobToken: "j".repeat(43) },
      { mode: "docker", origin: localOrigin + "/subpath", sessionAuth: true },
      { mode: "docker", origin: "https://other.example.invalid", sessionAuth: true },
      { mode: "arbitrary", origin: localOrigin, sessionAuth: true },
      { mode: "docker", origin: localOrigin, sessionAuth: "true" },
      { mode: "docker", origin: localOrigin, sessionAuth: false },
    ]) {
      win.__BETTER_ME_RUNTIME__ = invalid;
      assert.equal(readRuntimeConnection(), undefined, `expected invalid config rejected: ${JSON.stringify(invalid)}`);
    }

    // Remote plain HTTP rejected even with sessionAuth: true.
    win.location.origin = "http://workspace.example.invalid";
    win.__BETTER_ME_RUNTIME__ = { mode: "docker", origin: "http://workspace.example.invalid", sessionAuth: true };
    assert.equal(readRuntimeConnection(), undefined);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
