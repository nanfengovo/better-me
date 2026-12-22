import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import React, { act } from "react";
import { SWRConfig } from "swr";
import { useSystemStatus } from "../src/lib/use-system-status";

test("opening the usage panel reads the catalog while explicit refresh waits for prices", async t => {
  const dom = new Window({ url: "http://pricing-panel.invalid" });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom, document: dom.document, React, IS_REACT_ACT_ENVIRONMENT: true })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("main")));
  const upstream = Promise.withResolvers<void>();
  const pendingUsage = Promise.withResolvers<void>();
  t.after(async () => {
    upstream.resolve();
    pendingUsage.resolve();
    await act(async () => root.unmount());
    await dom.happyDOM.abort();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const now = Date.parse("2026-12-21T09:48:00Z");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const usage = { day: "2026-12-21", since: new Date(now).toISOString(), models: [], active: [] };
  let sourceStatus = "pending";
  let holdUsage = false;
  let offline = false;
  const pricing = () => ({
    rates: [],
    sources: { openai: { provider: "openai", sourceUrl: "", status: sourceStatus, modelsParsed: 0 } },
  });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = new URL(String(input)).pathname;
    if (route.endsWith("/usage")) {
      requests.push(`${init?.method ?? "GET"} usage`);
      if (offline) throw new TypeError("fixture offline");
      const response = Response.json({ ...usage, pricing: pricing() });
      if (holdUsage) await pendingUsage.promise;
      return response;
    }
    if (route.endsWith("/pricing/refresh")) {
      requests.push(`${init?.method ?? "GET"} pricing/refresh`);
      await upstream.promise;
      sourceStatus = "ok";
      return Response.json({ pricing: pricing() });
    }
    return Response.json({});
  });
  let status!: ReturnType<typeof useSystemStatus>;
  function Panel() {
    status = useSystemStatus();
    return null;
  }
  const options = { provider: () => new Map(), revalidateOnMount: false, isVisible: () => true, isOnline: () => true };
  await act(async () => { root.render(<SWRConfig value={options}><Panel/></SWRConfig>); });

  const openPanel = () => status.refreshPricing({ reason: "panel_open" });
  let opening!: Promise<void>;
  await act(async () => { opening = openPanel(); await nextTurn(); });
  assert.deepEqual(requests, ["GET usage"]);
  await opening;
  await act(openPanel);
  assert.deepEqual(requests, ["GET usage"], "rapid reopen shares the cached usage read");
  assert.equal(status.pricing?.sources?.openai?.status, "pending");

  sourceStatus = "failed";
  await act(async () => { t.mock.timers.tick(20_000); await nextTurn(); });
  assert.equal(status.pricing?.sources?.openai?.status, "failed", "regular polling surfaces background failure");
  let earlierRead!: Promise<void>;
  await act(async () => {
    t.mock.timers.tick(2_501);
    holdUsage = true;
    earlierRead = openPanel();
    await nextTurn();
  });
  let manual!: Promise<void>;
  await act(async () => { manual = status.refreshPricing({ force: true, reason: "manual_retry" }); await nextTurn(); });
  assert.equal(status.refreshingPricing, true);
  assert.equal(requests.at(-1), "POST pricing/refresh");
  await act(async () => { upstream.resolve(); await manual; });
  assert.equal(status.pricing?.sources?.openai?.status, "ok");
  await act(async () => { holdUsage = false; pendingUsage.resolve(); await earlierRead; });
  await act(openPanel);
  assert.equal(status.pricing?.sources?.openai?.status, "ok", "reopening keeps the confirmed refresh");
  await act(async () => {
    offline = true;
    t.mock.timers.tick(2_501);
    await assert.doesNotReject(openPanel);
  });
  assert.equal(status.usageState, "stale");
  assert.equal(status.pricing?.sources?.openai?.status, "ok");
});
