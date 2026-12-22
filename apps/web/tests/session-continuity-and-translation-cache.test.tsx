import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";
import { queryJobs } from "@better-me/opportunities";
import { createAtlasDemo } from "../src/components/atlas/demo.ts";
import { buildAtlasListingPresentations } from "../src/components/atlas/presentation.ts";
import type { AtlasJobDetailProps } from "../src/components/atlas/AtlasJobDetail.tsx";

const dom = new Window({ url: "http://127.0.0.1:5173/" });
const React = await import("react");
const { act, createElement: h } = React;
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  PopStateEvent: dom.PopStateEvent,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
};
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { source: "export {};", format: "module", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const { createRoot } = await import("react-dom/client");
const { activatePrincipal } = await import("../src/lib/identity.ts");
const {
  flushSessionContinuity,
  hydrateSessionContinuity,
  patchSessionContinuity,
  readSessionContinuity,
  resetSessionContinuityMemoryForTests,
} = await import("../src/lib/session-continuity.ts");
const { useWorkspaceNavigation } = await import("../src/lib/workspace-navigation.ts");
const { AtlasJobDetail } = await import("../src/components/atlas/AtlasJobDetail.tsx");
const { resetJdTranslationCacheMemoryForTests } = await import("../src/components/atlas/jd-translation-cache.ts");

const ALICE = { id: "11111111-1111-4111-8111-111111111111", username: "alice", displayName: "Alice" };
const BOB = { id: "22222222-2222-4222-8222-222222222222", username: "bob", displayName: "Bob" };

let root: ReturnType<typeof createRoot> | undefined;

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = undefined;
  }
  dom.document.body.innerHTML = "";
  dom.localStorage.clear();
  dom.history.replaceState(null, "", "/");
  resetSessionContinuityMemoryForTests();
  resetJdTranslationCacheMemoryForTests();
  activatePrincipal(undefined);
});

after(() => {
  hooks.deregister();
  void dom.happyDOM.abort();
  for (const [key, desc] of descriptors) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("session continuity isolates accounts, syncs to L2 continuity store, and restores across browser clears and relogins", async (t) => {
  const serverStore = new Map<string, { revision: number; value: unknown }>();
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const owner = new Headers(init?.headers).get("X-BetterMe-Owner") ?? "anon";
    if (url.pathname === "/api/v1/agent/records/continuity") {
      const storeKey = `${owner}:${url.searchParams.get("key")}`;
      if ((init?.method ?? "GET").toUpperCase() === "GET") {
        const record = serverStore.get(storeKey);
        return Response.json({ ownerId: owner, revision: record?.revision ?? 0, value: record?.value ?? null });
      }
      const body = JSON.parse(String(init?.body)) as { expectedRevision: number; value: unknown };
      const current = serverStore.get(storeKey)?.revision ?? 0;
      if (body.expectedRevision !== current) return Response.json({ error: "record_revision_conflict" }, { status: 409 });
      serverStore.set(storeKey, { revision: current + 1, value: body.value });
      return Response.json({ ownerId: owner, revision: current + 1 });
    }
    return new Response(null, { status: 404 });
  });

  // Account A works in Atlas on Polymer Capital Management with flat street view and an open job.
  activatePrincipal(ALICE);
  patchSessionContinuity("navigation", { page: "atlas", workspaceTab: "content", agentMode: "advisor" });
  patchSessionContinuity("atlas", {
    filters: { mode: "global", text: "Polymer Capital Management" },
    mapPresentationMode: "flat",
    layerMode: "street",
    camera: { center: [121.02, 30.5], zoom: 9.2, pitch: 0, bearing: 0 },
    selectedId: "job-polymer-1",
    pageIndex: 1,
    detailScrollTop: 240,
  });
  await flushSessionContinuity();

  // Switch to Account B -> sees clean empty state, never leaks Account A's checkpoint.
  activatePrincipal(BOB);
  assert.equal(readSessionContinuity(), undefined);
  await hydrateSessionContinuity();
  assert.equal(readSessionContinuity(), undefined);

  // Clear localStorage completely (simulating new browser or Desktop <-> Web switch), then re-login as Account A.
  dom.localStorage.clear();
  resetSessionContinuityMemoryForTests();
  activatePrincipal(ALICE);
  assert.equal(readSessionContinuity(), undefined);
  const restored = await hydrateSessionContinuity();
  assert.equal(restored?.navigation?.page, "atlas");
  assert.equal(restored?.atlas?.filters?.text, "Polymer Capital Management");
  assert.equal(restored?.atlas?.mapPresentationMode, "flat");
  assert.equal(restored?.atlas?.layerMode, "street");
  assert.equal(restored?.atlas?.selectedId, "job-polymer-1");
  assert.equal(restored?.atlas?.detailScrollTop, 240);

  // Mounting useWorkspaceNavigation at "/" immediately restores Alice's "atlas" page and syncs URL.
  let nav!: ReturnType<typeof useWorkspaceNavigation>;
  function NavProbe() {
    nav = useWorkspaceNavigation();
    return h("output", null, nav.page);
  }
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await act(async () => root!.render(h(NavProbe)));
  assert.equal(nav.page, "atlas");
  assert.equal(new URLSearchParams(dom.location.search).get("workspace"), "atlas");
});

test("translated JDs are cached per account so reopening renders Chinese directly without re-translating, and invalidates on text or account change", async (t) => {
  const remoteTranslations = new Map<string, Record<string, unknown>>();
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const owner = new Headers(init?.headers).get("X-BetterMe-Owner") ?? "anon";
    if (url.pathname === "/api/v1/agent/atlas/translations") {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET") {
        const key = url.searchParams.get("key") ?? "";
        return Response.json({ entry: remoteTranslations.get(`${owner}:${key}`) ?? null });
      }
      if (method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const entry = { version: 1, ownerId: owner, ...body, updatedAt: Date.now() };
        remoteTranslations.set(`${owner}:${String(body.key)}`, entry);
        return Response.json({ ok: true, entry });
      }
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { key: string; preferredView: string };
        const existing = remoteTranslations.get(`${owner}:${body.key}`);
        if (existing) existing.preferredView = body.preferredView;
        return Response.json({ ok: true, entry: existing ?? null });
      }
    }
    return new Response(null, { status: 404 });
  });

  const translateCalls: string[] = [];
  const translatorApi = {
    availability: async () => "available",
    create: async () => ({
      translate: async (text: string) => {
        translateCalls.push(text);
        return text
          .replace("Full Stack Developer - Analyst", "全栈开发人员 - 分析师")
          .replace("Maintain high-quality code through peer reviews.", "通过同行评审保持高质量代码。");
      },
      destroy() {},
    }),
  };
  for (const target of [globalThis, dom]) {
    const orig = Object.getOwnPropertyDescriptor(target, "Translator");
    Object.defineProperty(target, "Translator", { value: translatorApi, configurable: true });
    t.after(() => {
      if (orig) Object.defineProperty(target, "Translator", orig);
      else Reflect.deleteProperty(target, "Translator");
    });
  }

  async function makeProps(description = "Maintain high-quality code through peer reviews.", snapshotId = "snap-1"): Promise<AtlasJobDetailProps> {
    const data = createAtlasDemo();
    const item = (await queryJobs(data, { jobIds: [data.jobs[0]!.id] }, { now: "2026-10-19T00:00:00Z" })).items[0]!;
    item.job.title.value = "Full Stack Developer - Analyst";
    item.job.description = description;
    const obs = data.observations.find((e) => e.listingId === item.sources[0]!.listingId)!;
    item.job.selectedSnapshotId = snapshotId;
    obs.snapshotId = snapshotId;
    obs.completeness = "detail";
    data.snapshots.push({
      id: snapshotId,
      listingId: obs.listingId,
      observationId: obs.id,
      text: description,
      contentHash: "a".repeat(64),
      createdAt: "2026-10-19T00:00:00Z",
      extractionMethod: "manual",
      completeness: "detail",
    });
    return {
      item,
      data,
      demo: false,
      originalCurrency: false,
      presentations: buildAtlasListingPresentations(data, item, { now: "2026-10-19T00:00:00Z" }),
      onClose: () => {},
      onLocate: () => {},
      onSave: () => {},
      onAnalyze: () => {},
    };
  }

  const mountDetail = async (props: AtlasJobDetailProps) => {
    if (root) await act(async () => root!.unmount());
    dom.document.body.innerHTML = "<main></main>";
    root = createRoot(dom.document.querySelector("main")! as unknown as Element);
    await act(async () => root!.render(h(AtlasJobDetail, props)));
    return dom.document.querySelector(".atlas-job-detail")!;
  };
  const button = (label: string) =>
    [...dom.document.querySelectorAll<HTMLButtonElement>(".atlas-job-detail button")].find((b) => b.textContent?.trim() === label);

  // 1. Alice translates the JD once.
  activatePrincipal(ALICE);
  const props = await makeProps();
  let pane = await mountDetail(props);
  assert.equal(pane.querySelector("h2")!.textContent, "Full Stack Developer - Analyst");
  await act(async () => {
    button("翻译为中文")!.click();
    await new Promise((r) => setTimeout(r, 15));
  });
  assert.equal(pane.querySelector("h2")!.textContent, "全栈开发人员 - 分析师");
  assert.ok(button("查看原文"));
  const initialCalls = translateCalls.length;
  assert.ok(initialCalls > 0);

  // 2. Unmount and remount (simulating closing/reopening job or reloading app) -> immediately shows Chinese with 0 calls!
  pane = await mountDetail(await makeProps());
  assert.equal(pane.querySelector("h2")!.textContent, "全栈开发人员 - 分析师");
  assert.ok(button("查看原文"));
  assert.equal(translateCalls.length, initialCalls);

  // 3. Clearing browser memory + localStorage still hydrates from Alice's remote L2 store with 0 translator calls!
  dom.localStorage.clear();
  resetJdTranslationCacheMemoryForTests();
  pane = await mountDetail(await makeProps());
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  assert.equal(pane.querySelector("h2")!.textContent, "全栈开发人员 - 分析师");
  assert.equal(translateCalls.length, initialCalls);

  // 4. Toggling back to original remembers preference; clicking translate again is instant from cache.
  await act(async () => { button("查看原文")!.click(); });
  assert.equal(pane.querySelector("h2")!.textContent, "Full Stack Developer - Analyst");
  pane = await mountDetail(await makeProps());
  assert.equal(pane.querySelector("h2")!.textContent, "Full Stack Developer - Analyst");
  await act(async () => { button("翻译为中文")!.click(); });
  assert.equal(pane.querySelector("h2")!.textContent, "全栈开发人员 - 分析师");
  assert.equal(translateCalls.length, initialCalls);

  // 5. Modified description invalidates cache cleanly.
  pane = await mountDetail(await makeProps("Different job requirements.", "snap-2"));
  assert.equal(pane.querySelector("h2")!.textContent, "Full Stack Developer - Analyst");
  assert.ok(button("翻译为中文"));

  // 6. Account B does not receive Alice's cached translation.
  activatePrincipal(BOB);
  pane = await mountDetail(await makeProps());
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  assert.equal(pane.querySelector("h2")!.textContent, "Full Stack Developer - Analyst");
  assert.ok(button("翻译为中文"));
});
