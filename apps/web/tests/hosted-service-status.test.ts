import assert from "node:assert/strict";
import test from "node:test";
import { listLocalAgentRuntimes } from "../src/services/agent-client";
import { fetchHostHealth, fetchJobServiceHealth, fetchProxyStatus, invalidateSystemStatusCache, startManagedService } from "../src/services/system-status-client";

test("hosted probing distinguishes authorization from outages and never starts a remote process", async t => {
  const origin = "https://betterme-fixture.example";
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(new EventTarget(), { location: new URL(origin),
    __BETTER_ME_RUNTIME__: { mode: "docker", origin, sessionAuth: true } }) });
  t.after(() => {
    invalidateSystemStatusCache();
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let status = 401;
  let errorBody = {};
  const methods: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), origin + "/api/v1/agent/health");
    methods.push(init?.method ?? "GET");
    return Response.json(status === 200 ? { status: "ok", service: "agent-host" } : errorBody, { status });
  });
  invalidateSystemStatusCache();
  const denied = await fetchHostHealth();
  assert.equal(denied.health, "warn");
  assert.equal(denied.detail, "需要重新登录");
  assert.equal(denied.inspector?.hostMode, "hosted");
  status = 503;
  invalidateSystemStatusCache();
  const unavailable = await fetchHostHealth();
  assert.equal(unavailable.health, "down");
  assert.match(unavailable.inspector?.hostError ?? "", /云端/);
  errorBody = { error: "service_recovering" };
  invalidateSystemStatusCache();
  const recovering = await fetchHostHealth();
  assert.equal(recovering.detail, "服务恢复中");
  assert.equal(recovering.health, "down");
  assert.match(recovering.inspector?.hostError ?? "", /不需要退出或重新登录/);
  status = 200;
  const result = await startManagedService("host");
  assert.equal(result.ok, true);
  assert.match(result.ok ? result.message : "", /检测/);
  assert.deepEqual(methods, ["GET", "GET", "GET", "GET"]);
});


test("discovering a CLI does not advertise it as ready on a shared host", async t => {
  const origin = "https://cli-fixture.example";
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    assert.equal(String(url), origin + "/api/v1/agent/runtimes");
    return Response.json({ runtimes: [
      { id: "codex", status: "available", canRun: false, readiness: "unsupported" },
      { id: "local", status: "available", canRun: true, readiness: "ready" },
      { id: "missing", status: "not-installed", canRun: false, readiness: "unsupported" },
    ] });
  });
  const items = await listLocalAgentRuntimes(origin);
  assert.deepEqual(items.map(item => [item.id, item.status]), [
    ["codex", "needs-config"], ["local", "available"], ["missing", "not-installed"],
  ]);
});


test("jobs status uses the configured HTTPS runtime and distinguishes service recovery", async t => {
  const origin = "https://through-relay.example";
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(new EventTarget(), {
    location: new URL(origin),
    __BETTER_ME_RUNTIME__: { mode: "docker", origin, sessionAuth: true },
  }) });
  t.after(() => {
    invalidateSystemStatusCache();
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let healthy = true;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), origin + "/api/v1/jobs/health");
    assert.equal(init?.credentials, "same-origin");
    assert.equal(new Headers(init?.headers).has("Authorization"), false);
    return healthy
      ? Response.json({ status: "ok", mode: "local-job-service", writerReady: true, readers: { ready: 2, total: 2 } })
      : Response.json({ error: "service_recovering" }, { status: 503 });
  });
  invalidateSystemStatusCache();
  const row = await fetchJobServiceHealth();
  assert.equal(row.health, "ok");
  assert.equal(row.detail, "在线");
  assert.equal(row.inspector?.jobMode, "hosted");
  assert.equal(row.inspector?.jobEndpoint, origin);
  healthy = false;
  invalidateSystemStatusCache();
  const unavailable = await fetchJobServiceHealth();
  assert.equal(unavailable.detail, "服务恢复中");
  assert.equal(unavailable.health, "down");
});

test("hosted shell reports deployment-managed egress without requesting the admin-only proxy probe", async t => {
  const origin = "https://hosted-proxy-fixture.example";
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(new EventTarget(), {
    location: new URL(origin),
    __BETTER_ME_RUNTIME__: { mode: "docker", origin, sessionAuth: true },
  }) });
  t.after(() => {
    invalidateSystemStatusCache();
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return Response.json({ error: "admin_required" }, { status: 403 });
  });
  invalidateSystemStatusCache();
  assert.equal((await fetchProxyStatus()).detail, "由部署端管理");
  assert.equal(requests, 0);
});
