import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : nextLoad(url, context);
  },
});
const dom = new Window({ url: "http://127.0.0.1:32741" });
Object.assign(globalThis, {
  window: dom, document: dom.document, HTMLElement: dom.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
});
const React = await import("react");
Object.assign(globalThis, { React });
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { RecruitmentAccountsPanel } = await import("../src/components/atlas/RecruitmentAccountsPanel");
const providers = ["boss", "zhaopin", "liepin", "51job"] as const;
type Provider = typeof providers[number];
type State = "not_connected" | "unchecked" | "connected" | "login_required" | "verification_required" | "unavailable";
type Action = { action: string; provider?: Provider; bounds?: { x: number; y: number; width: number; height: number } };

async function fixture(initial: Partial<Record<Provider, State>>, pending: readonly Provider[] = [], available = true, requested?: Provider,
  options: { saved?: readonly Provider[]; visibleHeight?: number } = {}) {
  const savedFetch = globalThis.fetch;
  const calls: Action[] = [];
  const states = new Map<Provider, State>(providers.map(provider => [provider, initial[provider] ?? "not_connected"]));
  let collected: Provider[] | undefined;
  let closed = 0;
  let continued = 0;
  const opened: string[] = [];
  const oldOpen = dom.open;
  dom.open = ((url: string) => { opened.push(url); return null; }) as unknown as typeof dom.open;
  GlobalBounds.install(options.visibleHeight);
  globalThis.fetch = async (input, init) => {
    assert.equal(input, "/api/jd/embedded-accounts");
    const body = JSON.parse(String(init?.body)) as Action;
    calls.push(body);
    if (!available) return new Response(null, { status: 404 });
    if (body.action === "check" && body.provider) states.set(body.provider, "connected");
    return Response.json({ available: true, accounts: [...states].map(([provider, state]) => ({
      provider, state,
      ...(pending.includes(provider) ? { pending: true } : {}),
      ...(options.saved?.includes(provider) ? { sessionSaved: true } : {}),
    })) });
  };
  const element = dom.document.createElement("main");
  dom.document.body.append(element);
  const root = createRoot(element as unknown as HTMLElement);
  await act(async () => {
    root.render(h(RecruitmentAccountsPanel, {
      onClose: () => { closed++; },
      onCollect: providers => { collected = providers; },
      onImportText: () => {},
      collectable: ["boss", "zhaopin", "liepin"],
      blocked: pending,
      requested,
      ...(pending.length ? { onContinue: () => { continued++; } } : {}),
    }));
  });
  function button(label: string) {
    const value = [...element.querySelectorAll("button")].find(node => node.textContent?.trim() === label || node.getAttribute("aria-label") === label);
    assert.ok(value, `Missing button: ${label}`);
    return value;
  }
  return { element, calls, opened, collected: () => collected, closed: () => closed, continued: () => continued, button,
    click: async (label: string) => { await act(async () => button(label).click()); },
    close: async () => {
      await act(async () => root.unmount());
      element.remove();
      globalThis.fetch = savedFetch;
      dom.open = oldOpen;
      GlobalBounds.restore();
    } };
}

const originalBounds = dom.HTMLElement.prototype.getBoundingClientRect;
const GlobalBounds = {
  install(visibleHeight = 620) {
    dom.HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList.contains("recruitment-accounts-page")) return new dom.DOMRect(200, 180, 800, 460);
      if (this.classList.contains("atlas-settings-dialog-body")) return new dom.DOMRect(160, 80, 880, visibleHeight);
      return originalBounds.call(this);
    };
  },
  restore() { dom.HTMLElement.prototype.getBoundingClientRect = originalBounds; },
};

test("recruitment connection opens only one platform at a time and closes without losing local authorization", async () => {
  const routine = await fixture({});
  try {
    assert.deepEqual(routine.calls.map(call => call.action), ["list"]);
    await routine.click("依次连接平台");
    assert.deepEqual(routine.calls.at(-1), { action: "open", provider: "boss", bounds: { x: 200, y: 180, width: 800, height: 460 } });
    await routine.click("检查登录状态");
    assert.deepEqual(routine.calls.slice(2).map(({ action, provider }) => [action, provider]), [
      ["check", "boss"], ["hide", "boss"], ["open", "zhaopin"],
    ]);
    assert.match(routine.element.textContent ?? "", /已确认登录/);
    await routine.click("关闭招聘账号");
    assert.deepEqual(routine.calls.at(-1), { action: "hide", provider: "zhaopin" });
    assert.equal(routine.closed(), 1);
    assert.deepEqual(routine.opened, []);
  } finally { await routine.close(); }
});

test("only the blocked provider opens for a gate and collection selects eligible sessions", async () => {
  const routine = await fixture({ boss: "verification_required", zhaopin: "connected", liepin: "unchecked", "51job": "connected" }, ["boss"]);
  try {
    await routine.click("处理待验证平台");
    assert.deepEqual(routine.calls.filter(item => item.action === "open").map(item => item.provider), ["boss"]);
    await routine.click("采集所选平台");
    assert.deepEqual(routine.collected(), ["zhaopin", "liepin"]);
    assert.deepEqual(routine.calls.at(-1), { action: "hide", provider: "boss" });
    assert.deepEqual(routine.opened, []);
    assert.equal(routine.continued(), 0);
  } finally { await routine.close(); }
});

test("web users choose official sites without opening or transferring a remote session", async () => {
  const routine = await fixture({}, [], false);
  try {
    assert.match(routine.element.textContent ?? "", /在本机浏览器登录/);
    assert.equal(routine.button("核对岗位草稿").disabled, true);
    assert.deepEqual([...routine.element.querySelectorAll('a[target="_blank"][rel="noopener noreferrer"]')].map(a => new URL(a.getAttribute('href')!).hostname), ["www.zhipin.com", "www.zhaopin.com", "www.liepin.com", "www.51job.com"]);
    assert.deepEqual(routine.calls.map(call => call.action), ["list"]);
    assert.deepEqual(routine.opened, []);
  } finally { await routine.close(); }
});


test("the harvest handoff opens exactly the requested paused provider and resumes separately", async () => {
  const routine = await fixture({ boss: "login_required", liepin: "verification_required" }, ["boss", "liepin"], true, "liepin");
  try {
    assert.deepEqual(routine.calls.map(({ action, provider }) => [action, provider]), [["list", undefined], ["open", "liepin"]]);
    await routine.click("继续待处理采集");
    assert.deepEqual(routine.calls.at(-1), { action: "hide", provider: "liepin" });
    assert.equal(routine.continued(), 1);
    assert.deepEqual(routine.opened, []);
  } finally { await routine.close(); }
});

test("the connection wizard advances on a passive positive check of its only active platform", async () => {
  const routine = await fixture({});
  try {
    await routine.click("依次连接平台");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_050)); });
    assert.deepEqual(routine.calls.map(({ action, provider }) => [action, provider]), [
      ["list", undefined], ["open", "boss"], ["check", "boss"], ["hide", "boss"], ["open", "zhaopin"],
    ]);
    assert.deepEqual(routine.opened, []);
  } finally { await routine.close(); }
});

test("saved platform sessions stay out of the connection queue without hiding an active gate", async () => {
  const routine = await fixture({ boss: "unchecked", zhaopin: "login_required", liepin: "unchecked" }, ["zhaopin"], true, undefined,
    { saved: ["boss", "liepin"] });
  try {
    assert.match(routine.element.textContent ?? "", /本机已保留 2 个平台的登录/);
    assert.equal(routine.element.querySelectorAll('[data-state="unchecked"]').item(0)?.textContent, "本机已保留 · 待确认");
    await routine.click("依次连接平台");
    assert.deepEqual(routine.calls.filter(item => item.action === "open").map(item => item.provider), ["zhaopin"]);
  } finally { await routine.close(); }
});

test("a pending login can open the official login separately and return to the same search slot", async () => {
  const routine = await fixture({ zhaopin: "login_required" }, ["zhaopin"], true, "zhaopin", { visibleHeight: 420 });
  try {
    assert.deepEqual(routine.calls.at(-1), { action: "open", provider: "zhaopin", bounds: { x: 200, y: 180, width: 800, height: 320 } });
    await routine.click("打开官方登录页");
    assert.deepEqual(routine.calls.at(-1), { action: "open-login", provider: "zhaopin", bounds: { x: 200, y: 180, width: 800, height: 320 } });
    await routine.click("返回原搜索页");
    assert.deepEqual(routine.calls.map(({ action }) => action), ["list", "open", "open-login", "open"]);
    assert.deepEqual(routine.opened, []);
  } finally { await routine.close(); }
});
