import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { SWRConfig } from "swr";
import { useAgentPetTelemetry } from "../src/lib/use-agent-pet-telemetry";
import { activatePrincipal } from "../src/lib/identity";

test("the desktop meter clears a lost sample and recovers while only the overlay is visible", async t => {
  const win = new Window({ url: "http://synthetic.invalid" });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: win, document: win.document, React, IS_REACT_ACT_ENVIRONMENT: true })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  t.after(async () => {
    await act(async () => root.unmount());
    activatePrincipal(undefined);
    win.happyDOM.abort();
    for (const [key, value] of originals) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  activatePrincipal({ id: "11111111-1111-4111-8111-111111111111", username: "tester", displayName: "Tester" });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (!url.endsWith("/companion/network")) return Response.json({ models: [], active: [], since: "now" });
    if (++calls === 2) throw new DOMException("timeout", "TimeoutError");
    return Response.json({ download: calls, upload: 42 });
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cache = new Map();
  let mainVisible = true;
  const options = { provider: () => cache, isVisible: () => mainVisible };
  function Meter({ desktop }: { desktop: boolean }) {
    const reading = useAgentPetTelemetry(true, undefined, undefined, desktop);
    return <output>{reading.download ?? "unknown"}</output>;
  }
  const render = (desktop: boolean) => act(async () => {
    root.render(<SWRConfig value={options}><Meter desktop={desktop}/></SWRConfig>);
  });
  const tick = (ms: number) => act(async () => { t.mock.timers.tick(ms); });
  await render(true);
  assert.equal(container.textContent, "1");
  await tick(2500);
  assert.equal(container.textContent, "unknown");
  mainVisible = false;
  await tick(2500);
  assert.equal(calls, 2);
  await tick(7500);
  assert.equal(container.textContent, "3");
  await render(false);
  await tick(10000);
  assert.equal(calls, 3);
});
