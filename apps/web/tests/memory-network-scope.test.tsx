import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";

test("memory pins stay with the owner and workspace and the network closes on a scope change", async () => {
  const css = registerHooks({ load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  } });
  const dom = new Window({ url: "https://memory-network.invalid" });
  const React = await import("react");
  const globals = { React, window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
    localStorage: dom.localStorage, Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async () => { throw Error("No external requests allowed"); } };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const { createRoot } = await import("react-dom/client");
  const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
  const { activatePrincipal } = await import("../src/lib/identity");
  const { emitShellEvent } = await import("../src/lib/shell-bus");
  const { defaultCareerTaskClient } = await import("../src/services/career-task-client");
  const { MemoryNetworkHost } = await import("../src/components/memory-network/MemoryNetworkHost");
  const originalClient = { ...defaultCareerTaskClient };
  const now = new Date().toISOString();
  Object.assign(defaultCareerTaskClient, {
    listCorrections: async () => [], projectMemory: async () => [], memorySkill: async () => [],
    memoryReview: async () => ({ revision: 1, status: "ready", suggestions: [] }),
    memoryPreferences: async () => ({ revision: 1, effectiveAt: now, knownAt: now, history: [],
      current: [{ topic: "role", value: "synthetic", effectiveAt: now, recordedAt: now }] }),
  });
  const root = createRoot(document.body);
  const render = (workspaceKey: string) => React.act(async () => {
    root.render(<UiPreferencesProvider><MemoryNetworkHost workspaceKey={workspaceKey} /></UiPreferencesProvider>);
  });
  const login = (id: string) => React.act(async () => { activatePrincipal({ id, username: "test", displayName: "test" }); });
  async function open(pinned: boolean) {
    assert.equal(document.querySelector(".mn"), null);
    await React.act(async () => { emitShellEvent("betterme:open-memory-network"); });
    assert.ok(document.querySelector('[data-node="preference:role"]'));
    assert.equal(Boolean(document.querySelector(".mn-pin")), pinned);
  }
  const alice = "11111111-1111-4111-8111-111111111111";
  try {
    localStorage.setItem("bm.memoryPins", '["preference:role"]');
    await login(alice);
    await render("one");
    await open(false);
    await React.act(async () => { document.querySelector('[data-node="preference:role"]')!.dispatchEvent(new dom.MouseEvent("click", { bubbles: true }) as unknown as Event); });
    await React.act(async () => { document.querySelector<HTMLButtonElement>(".mn-pin-btn")!.click(); });
    assert.ok(document.querySelector(".mn-pin"));
    await render("two");
    await open(false);
    await render("one");
    await open(true);
    await login("22222222-2222-4222-8222-222222222222");
    await open(false);
    await login(alice);
    await open(true);
  } finally {
    await React.act(async () => root.unmount());
    Object.assign(defaultCareerTaskClient, originalClient);
    activatePrincipal(undefined);
    css.deregister();
    await dom.happyDOM.abort();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
