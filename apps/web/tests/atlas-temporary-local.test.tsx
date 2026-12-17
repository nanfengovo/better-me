import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { AtlasDataset } from "@better-me/opportunities";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { syntheticAtlas } from "../../job-service/tests/synthetic-atlas";
import { ATLAS_CONNECTION_SESSION_KEY, writeAtlasConnectionSession } from "../src/components/atlas/connection-session";
import type { readAtlasBrowseSnapshot } from "../src/components/atlas/client";
import { activatePrincipal, privateKey } from "../src/lib/identity";
import { addOpportunity, emptyOpportunityLibrary, OPPORTUNITY_STORAGE_KEY, saveOpportunityLibrary } from "../src/lib/opportunities";
import { emitShellEvent } from "../src/lib/shell-bus";

const dom = new Window({ url: "https://temporary-atlas.example.test" });
type Pending = {
  options: NonNullable<Parameters<typeof readAtlasBrowseSnapshot>[2]>;
  finish: (dataset: AtlasDataset) => void;
  fail: (error: Error) => void;
};
const requests: Pending[] = [];
const globals = {
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => { throw new Error("network access disabled for temporary view tests"); },
  __atlasTemporaryRead: (_endpoint: string, _token: string, options: Pending["options"]) =>
    new Promise<AtlasDataset>((finish, fail) => requests.push({ options, finish, fail })),
};
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "../client" && context.parentURL?.endsWith("/useAtlasIndexConnection.ts")) {
      return { shortCircuit: true, url: "data:text/javascript,export const readAtlasBrowseSnapshot=globalThis.__atlasTemporaryRead" };
    }
    return nextResolve(specifier, context);
  },
});
const { createRoot } = await import("react-dom/client");
const { useAtlasIndexConnection } = await import("../src/components/atlas/workspace/useAtlasIndexConnection.ts");
let root: ReturnType<typeof createRoot> | undefined;
let conn: ReturnType<typeof useAtlasIndexConnection>;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  requests.length = 0;
  dom.localStorage.clear();
  dom.sessionStorage.clear();
  activatePrincipal(undefined);
});
after(async () => {
  hooks.deregister();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

function seed(title: string) {
  return saveOpportunityLibrary(addOpportunity(emptyOpportunityLibrary(), { title, company: "Synthetic" }).library);
}
const session = () => dom.sessionStorage.getItem(ATLAS_CONNECTION_SESSION_KEY);
function fixture(mode: "live" | "demo") {
  assert.equal(writeAtlasConnectionSession(mode === "live"
    ? { schemaVersion: 1, dataMode: "live", endpoint: "http://127.0.0.1:65534", token: "fixture-only" }
    : { schemaVersion: 1, dataMode: "demo" }), true);
  const original = session();
  const resets: string[] = [];
  const shared = {
    activeRef: { current: true }, mapInteractingRef: { current: false }, deferredMapIdleTasksRef: { current: new Map() },
    runWhenMapIdle: (_name: string, task: () => void) => task(),
    searchAbort: { current: null as AbortController | null }, locationAbort: { current: null as AbortController | null },
    onResetConnectionPanels: () => resets.push("panels"), onConnectedCleanup: () => resets.push("connected"),
    onOpenConnectionSettings: () => resets.push("settings"), onResetFilters: () => resets.push("filters"),
  };
  function Probe({ active, temporaryLocal }: { active: boolean; temporaryLocal: boolean }) {
    conn = useAtlasIndexConnection({ ...shared, active, temporaryLocal });
    return null;
  }
  root = createRoot(dom.document.createElement("div") as unknown as Element);
  const render = async (temporaryLocal: boolean, active = true) => {
    shared.activeRef.current = active;
    await act(async () => root!.render(createElement(Probe, { active, temporaryLocal })));
    assert.equal(session(), original);
  };
  return { render, resets, shared };
}
async function waitForLocal() {
  const deadline = performance.now() + 5000;
  while (conn.dataLoading) {
    assert.ok(performance.now() < deadline, "temporary local projection did not settle");
    await act(async () => { await delay(5); });
  }
  assert.equal(conn.indexError, "");
  assert.equal(conn.indexState, "ready");
  assert.equal(conn.dataMode, "local");
  assert.ok(conn.localData && conn.data === conn.localData);
  return conn.localData;
}

test("temporary local view preserves the live connection, active harvest, filters and latest baseline", async () => {
  seed("Personal opening");
  const { render, resets, shared } = fixture("live");
  await render(false);
  const initial = syntheticAtlas(2);
  await act(async () => requests[0]!.finish(initial));
  assert.equal(conn.connected, true);
  const harvest = new AbortController();
  shared.searchAbort.current = harvest;
  await render(true);
  await waitForLocal();
  assert.equal(conn.data?.jobs[0]?.title.value, "Personal opening");
  assert.equal(conn.baseDataMode, "live");
  assert.equal(conn.baseData, initial);
  assert.equal(conn.connected, true);
  const newer = { ...syntheticAtlas(3), revision: 2 };
  await act(async () => conn.publishLiveSnapshot(newer));
  assert.equal(conn.baseData, newer);
  assert.notEqual(conn.data, newer);
  await render(false);
  assert.equal(conn.dataMode, "live");
  assert.equal(conn.data, newer);
  assert.equal(conn.connected, true);
  assert.equal(conn.localData, null);
  assert.equal(conn.localLoading, false);
  assert.equal(harvest.signal.aborted, false);
  assert.deepEqual(resets, ["panels", "connected"]);
  assert.equal(requests.length, 1);
});

test("local status is independent of a pending baseline and its later error, both restored on return", async () => {
  const { render } = fixture("live");
  await render(false);
  const preview = syntheticAtlas(1);
  const request = requests[0]!;
  await act(async () => {
    await request.options.onProgress?.(preview, { loadedJobs: 1, totalJobs: 3, pages: 1, complete: false });
  });
  assert.ok(conn.hasBaselinePreview && conn.dataLoading);
  await render(true);
  await waitForLocal();
  assert.equal(conn.emptyIndex, true);
  assert.equal(conn.hasBaselinePreview, false);
  assert.equal(conn.preview, undefined);
  assert.equal(conn.baseData, preview);
  assert.equal(conn.connecting, true);
  assert.equal(request.options.signal?.aborted, false);
  await act(async () => request.fail(new Error("fixture interrupted")));
  assert.equal(conn.indexError, "");
  assert.equal(conn.indexState, "ready");
  await render(false);
  assert.equal(conn.hasBaselinePreview, true);
  assert.equal(conn.data, preview);
  assert.equal(conn.emptyIndex, false);
  assert.match(conn.indexError, /fixture interrupted/);
  assert.equal(conn.indexState, "attention");
});

test("temporary demo fallback rereads on activation and never reuses another owner's same-revision local data", async () => {
  const owner = () => ({ id: crypto.randomUUID(), username: "test", displayName: "Test" });
  activatePrincipal(owner());
  const before = seed("Role one");
  const { render, resets } = fixture("demo");
  await render(false);
  const demo = conn.data;
  await render(true);
  await waitForLocal();
  assert.equal(conn.data?.jobs[0]?.title.value, "Role one");
  await render(true, false);
  assert.equal(conn.localLoading, false);
  await act(async () => activatePrincipal(owner()));
  assert.equal(conn.data, null);
  const next = seed("Role two");
  assert.equal(before.revision, next.revision);
  await render(true);
  const activeProjection = await waitForLocal();
  assert.equal(activeProjection.jobs[0]?.title.value, "Role two");
  assert.equal(conn.baseDataMode, "demo");
  assert.equal(conn.baseData, demo);
  dom.localStorage.setItem(privateKey(OPPORTUNITY_STORAGE_KEY), "broken");
  await act(async () => emitShellEvent("betterme:opportunities-updated"));
  assert.equal(conn.data, null);
  assert.equal(conn.indexState, "attention");
  assert.match(conn.indexError, /读取失败/);
  await render(false);
  assert.equal(conn.dataMode, "demo");
  assert.equal(conn.data, demo);
  assert.equal(conn.indexError, "");
  assert.equal(conn.localError, "");
  assert.equal(conn.indexState, "ready");
  assert.equal(requests.length, 0);
  assert.deepEqual(resets, []);
});
