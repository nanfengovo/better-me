import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
import React, { act, createElement as h, Suspense } from "react";

test("a fresh workspace skips the watch inbox until an owned record, user intent or desktop bridge needs it", async t => {
  const dom = new Window({ url: "http://synthetic.invalid" });
  const globals = { window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Element: dom.Element, React, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  let imports = 0;
  const hooks = registerHooks({ load(url, context, nextLoad) {
    if (url.endsWith("/components/BackgroundJobWatch.tsx")) {
      imports++;
      return { format: "module", source: 'export const BackgroundJobWatchCenter = ({target}) => target?.name ?? "inbox"', shortCircuit: true };
    }
    return nextLoad(url, context);
  } });
  t.after(() => {
    hooks.deregister();
    dom.happyDOM.abort();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const { createRoot } = await import("react-dom/client");
  const { activateStorageOwner, privateKey } = await import("../src/lib/private-storage");
  const { BACKGROUND_WATCH_KEY, hasSavedBackgroundWatches } = await import("../src/lib/background-watch-presence");
  const { DeferredBackgroundJobWatch } = await import("../src/app-shell/DeferredBackgroundJobWatch");
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  const render = (key: string, open = false) => act(async () => {
    root.render(h(Suspense, { fallback: "loading" }, h(DeferredBackgroundJobWatch, {
      key, onCloseTarget() {}, onOpenMap() {},
      target: open ? { name: "selected", scopeKey: "fixture", defaults: { targetRole: "role", skills: [] } } : undefined,
    })));
  });
  try {
    activateStorageOwner("fixture-a");
    const other = privateKey(BACKGROUND_WATCH_KEY + ":one");
    localStorage.setItem(other, "{}");
    activateStorageOwner("fixture-b");
    assert.equal(hasSavedBackgroundWatches(), false);
    await render("fresh");
    await act(async () => { dom.dispatchEvent(new dom.StorageEvent("storage", { key: other })); });
    assert.equal(imports, 0);
    assert.equal(host.textContent, "");
    const owned = privateKey(BACKGROUND_WATCH_KEY + ":two");
    localStorage.setItem(owned, "{}");
    await act(async () => { dom.dispatchEvent(new dom.StorageEvent("storage", { key: owned })); });
    assert.equal(host.textContent, "inbox");
    assert.equal(imports, 1);
    localStorage.removeItem(owned);
    await render("open");
    assert.equal(host.textContent, "");
    await render("open", true);
    assert.equal(host.textContent, "selected");
    await render("open");
    assert.equal(host.textContent, "inbox", "the inbox remains subscribed after dismissing a watch");
    localStorage.setItem(privateKey(BACKGROUND_WATCH_KEY), "[]");
    await render("legacy");
    assert.equal(host.textContent, "inbox");
    localStorage.clear();
    Object.defineProperty(dom, "desktopApi", { value: { onJobWatchNotice() {} } });
    await render("desktop");
    assert.equal(host.textContent, "inbox");
    assert.equal(imports, 1);
  } finally {
    await act(async () => root.unmount());
    activateStorageOwner(undefined);
  }
});
