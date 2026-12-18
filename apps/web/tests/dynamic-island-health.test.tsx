import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Event as DomEvent, Window } from "happy-dom";
import type { StatusItem, UsageSnapshot } from "../src/services/system-status-client";

test("the island reports current service faults and keeps failed calls, tokens and prices in usage", async (t) => {
  const dom = new Window({ url: "http://island-health.invalid" });
  const React = await import("react");
  for (const [key, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
    React, IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  })) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  Object.defineProperty(dom, "requestIdleCallback", { configurable: true, value: (callback: IdleRequestCallback) => {
    queueMicrotask(() => callback({ didTimeout: false, timeRemaining: () => 10 }));
    return 1;
  } });
  // The only explicit request is the price refresh when the panel opens. Keep it offline too.
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const hooks = registerHooks({ load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    return next(url, context);
  } });
  const { SWRConfig, useSWRConfig } = await import("swr");
  const { createRoot } = await import("react-dom/client");
  const { DynamicIsland, StatusDots } = await import("../src/components/desktop/DynamicIsland");
  const { GLASS_TOAST_EVENT } = await import("../src/components/desktop/DesktopToastStack");
  const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
  const { createElement: h, act } = React;
  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  const root = createRoot(host);
  const toastIds: string[] = [];
  dom.addEventListener(GLASS_TOAST_EVENT, (event: DomEvent) => {
    if (event instanceof dom.CustomEvent) toastIds.push(event.detail.id);
  });
  t.after(async () => {
    await act(async () => root.unmount());
    hooks.deregister();
    await dom.happyDOM.abort();
  });
  const service = (id: string, health: StatusItem["health"]): StatusItem => ({ id, health, label: id, detail: id });
  const cache = new Map();
  const provider = () => cache;
  const at = "2026-12-08T03:00:00Z";
  const usage: UsageSnapshot = { day: at.slice(0, 10), since: at, models: [], active: [] };
  const fallback = {
    "system-status:host": service("host", "ok"),
    "system-status:jobs": service("jobs", "ok"),
    "system-status:proxy": service("proxy", "ok"),
    "system-status:engines": [service("runtime:codex", "ok")],
    "system-status:usage": usage,
  };
  let publish!: ReturnType<typeof useSWRConfig>["mutate"];
  function Island() {
    publish = useSWRConfig().mutate;
    return h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(DynamicIsland), h(StatusDots));
  }
  const update = () => act(async () => {
    await Promise.all(Object.entries(fallback).map(([key, value]) => publish(key, value, { revalidate: false })));
  });
  await act(async () => {
    root.render(h(SWRConfig, { value: { provider, fallback: { ...fallback }, revalidateOnMount: false, isPaused: () => true } },
      h(Island)));
    await nextTurn();
  });
  const pill = () => host.querySelector<HTMLButtonElement>(".os-island-pill")!;
  const health = () => host.querySelector(".os-island")?.getAttribute("data-health");
  const model = { label: "gpt-4o-mini", kind: "model" as const, calls: 1, failures: 1, metered: true, inputTokens: 10_000, outputTokens: 2_000, lastAt: at };
  fallback["system-status:usage"] = { ...usage, models: [model],
    recentCalls: [{ ...model, at, ok: false, durationMs: 120 }] };
  await update();
  assert.equal(health(), "ok", "a failed model call does not turn the system offline");
  assert.equal(host.querySelector(".os-island")?.getAttribute("data-state"), "idle");
  assert.deepEqual(toastIds, []);
  assert.equal(host.querySelector(".os-status-dots .os-island-dot")?.getAttribute("data-health"), "ok");
  assert.match(pill().getAttribute("aria-label") ?? "", /运行正常.*12k tokens.*参考花费/);
  await act(async () => pill().click());
  assert.equal(host.querySelector(".os-island-panel-inner")?.getAttribute("data-view"), "usage");
  assert.equal(host.querySelector(".os-island-back-count")?.textContent, "4/4");
  const aiGroup = [...host.querySelectorAll(".os-island-service-group")].find(group => group.querySelector("h3")?.textContent?.includes("AI"));
  assert.equal(aiGroup?.querySelector("header span")?.textContent, "1/1");
  assert.ok([...host.querySelectorAll(".os-island-row-btn")].some(row => row.textContent?.includes("1 失败")));
  await act(async () => host.querySelector<HTMLButtonElement>('button[id$="-tab-recent"]')!.click());
  assert.equal(host.querySelector(".os-island-recent-name")?.textContent, model.label);
  assert.equal(host.querySelector(".os-island-recent-row .os-island-dot")?.getAttribute("data-health"), "down");
  assert.ok(host.querySelector(".os-island-recent-cost")?.textContent?.includes("$"));

  // A later success leaves the earlier failure in today's aggregate.
  fallback["system-status:usage"] = { ...fallback["system-status:usage"], models: [{ ...model, calls: 2 }] };
  fallback["system-status:engines"] = [service("runtime:codex", "warn")];
  await update();
  assert.equal(health(), "warn");
  assert.match(pill().getAttribute("aria-label") ?? "", /1 项异常.*12k tokens.*参考花费/);
  fallback["system-status:jobs"] = service("jobs", "down");
  await update();
  assert.equal(health(), "down");
  assert.match(pill().getAttribute("aria-label") ?? "", /2 项异常/);
  fallback["system-status:engines"] = [service("runtime:codex", "ok")];
  fallback["system-status:jobs"] = service("jobs", "ok");
  await update();
  assert.equal(health(), "ok");
  assert.match(pill().getAttribute("aria-label") ?? "", /运行正常.*12k tokens.*参考花费/);
  assert.deepEqual(toastIds, ["status-runtime:codex", "status-jobs"]);
});

test("DynamicIsland shows one-click start for unreachable dev services, handles success & failure, and hides it when ok or public", async (t) => {
  const dom = new Window({ url: "http://localhost:5174/" });
  const React = await import("react");
  for (const [key, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
    React, IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  })) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  Object.defineProperty(dom, "requestIdleCallback", { configurable: true, value: (callback: IdleRequestCallback) => {
    queueMicrotask(() => callback({ didTimeout: false, timeRemaining: () => 10 }));
    return 1;
  } });

  let jobHealthy = false;
  let startShouldFail = false;
  let startRequests = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("/__better-me/dev/local-job-index/start")) {
      assert.equal(init?.method, "POST");
      startRequests += 1;
      if (startShouldFail) {
        return new Response(JSON.stringify({ error: "端口 5178 被占用" }), { status: 503, headers: { "content-type": "application/json" } });
      }
      jobHealthy = true;
      return new Response(JSON.stringify({ endpoint: "http://localhost:5174", token: "t".repeat(43) }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.endsWith("/__better-me/dev/local-job-index")) {
      return new Response(JSON.stringify({ endpoint: "http://localhost:5174", token: "t".repeat(43) }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.endsWith("/healthz")) {
      if (!jobHealthy) return new Response(JSON.stringify({ error: "job-service-unreachable" }), { status: 503, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ mode: "local-job-service", status: "ok" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/health")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 503 });
  });

  const hooks = registerHooks({ load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    return next(url, context);
  } });
  const { SWRConfig, useSWRConfig } = await import("swr");
  const { createRoot } = await import("react-dom/client");
  const { DynamicIsland } = await import("../src/components/desktop/DynamicIsland");
  const { GLASS_TOAST_EVENT } = await import("../src/components/desktop/DesktopToastStack");
  const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
  const { createElement: h, act } = React;

  const hostEl = dom.document.createElement("main");
  dom.document.body.append(hostEl);
  const root = createRoot(hostEl);
  const toasts: Array<{ id?: string; tone?: string; body?: string }> = [];
  dom.addEventListener(GLASS_TOAST_EVENT, (event: DomEvent) => {
    if (event instanceof dom.CustomEvent) toasts.push(event.detail);
  });
  t.after(async () => {
    await act(async () => root.unmount());
    hooks.deregister();
    await dom.happyDOM.abort();
  });

  const cache = new Map();
  const provider = () => cache;
  const at = "2026-12-08T03:00:00Z";
  const usage: UsageSnapshot = { day: at.slice(0, 10), since: at, models: [], active: [] };
  const baseJobsDown: StatusItem = {
    id: "jobs",
    label: "岗位服务",
    health: "down",
    detail: "不可达",
    inspector: { kind: "jobs", jobMode: "dev-local", jobEndpoint: "http://127.0.0.1:5178", jobError: "Failed to fetch" },
  };
  const baseHostDown: StatusItem = {
    id: "host",
    label: "Agent 服务",
    health: "down",
    detail: "无法连接本机服务",
    badge: "离线",
    inspector: { kind: "host", hostMode: "dev-local", hostOrigin: "http://localhost:5174", hostError: "无法连接本机 Agent 服务" },
  };
  const fallback = {
    "system-status:host": baseHostDown,
    "system-status:jobs": baseJobsDown,
    "system-status:proxy": { id: "proxy", label: "网络代理", health: "ok", detail: "可连接" } satisfies StatusItem,
    "system-status:engines": [] as StatusItem[],
    "system-status:usage": usage,
  };
  let publish!: ReturnType<typeof useSWRConfig>["mutate"];
  function Island() {
    publish = useSWRConfig().mutate;
    return h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(DynamicIsland));
  }
  await act(async () => {
    root.render(h(SWRConfig, { value: { provider, fallback: { ...fallback }, revalidateOnMount: false, isPaused: () => true } }, h(Island)));
    await nextTurn();
  });

  const findRow = (text: string) => [...hostEl.querySelectorAll<HTMLButtonElement>(".os-island-row-btn")].find((el) => el.textContent?.includes(text));
  const findStartBtn = () => [...hostEl.querySelectorAll<HTMLButtonElement>(".os-island-inspector-actions button")].find((el) => el.textContent?.includes("一键启动"));

  await act(async () => hostEl.querySelector<HTMLButtonElement>(".os-island-pill")!.click());
  await act(async () => findRow("Agent 服务")!.click());
  assert.ok(findStartBtn(), "unreachable dev-local host should show 一键启动");

  await act(async () => findRow("岗位服务")!.click());
  assert.ok(findStartBtn(), "unreachable dev-local jobs should show 一键启动");

  // 1. Failed start shows diagnostic message + rose toast
  startShouldFail = true;
  await act(async () => {
    findStartBtn()!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(startRequests, 1);
  assert.match(hostEl.querySelector(".os-island-inspector")?.textContent ?? "", /端口 5178 被占用/);
  assert.equal(toasts.at(-1)?.tone, "rose");

  // 2. Successful start calls POST start, updates status, and emits emerald toast
  startShouldFail = false;
  await act(async () => {
    findStartBtn()!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(startRequests, 2);
  assert.equal(toasts.at(-1)?.tone, "emerald");

  // 3. When jobs is ok, 一键启动 is hidden
  await act(async () => {
    await publish("system-status:jobs", { ...baseJobsDown, health: "ok", detail: "在线" }, { revalidate: false });
  });
  assert.equal(findStartBtn(), undefined, "healthy jobs should not show 一键启动");

  // 4. When jobMode is public, 一键启动 is hidden even if not ok
  await act(async () => {
    await publish("system-status:jobs", {
      ...baseJobsDown,
      inspector: { kind: "jobs", jobMode: "public", jobError: "公网静态页模式未配置本机岗位服务连接" },
    }, { revalidate: false });
  });
  assert.equal(findStartBtn(), undefined, "public mode must not show 一键启动");

  await act(async () => {
    await publish("system-status:jobs", {
      ...baseJobsDown, inspector: { kind: "jobs", jobMode: "hosted", jobError: "Cloud job service was unavailable" },
    }, { revalidate: false });
    await publish("system-status:host", {
      ...baseHostDown, inspector: { kind: "host", hostMode: "hosted", hostOrigin: "https://betterme-fixture.example" },
    }, { revalidate: false });
  });
  assert.equal(findStartBtn(), undefined, "hosted jobs must not claim a restart action");
  assert.match(hostEl.querySelector(".os-island-inspector")?.textContent ?? "", /重新检测岗位服务/);
  await act(async () => findRow("Agent 服务")!.click());
  assert.equal(findStartBtn(), undefined, "hosted Agent must not claim a restart action");
  assert.match(hostEl.querySelector(".os-island-inspector")?.textContent ?? "", /不会启动服务器/);
  assert.equal(startRequests, 2, "opening cloud service tools never sends a local start request");
});
