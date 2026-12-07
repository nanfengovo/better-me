import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import { createDemoFactBase, createDefaultResumeView } from "@better-me/core";
import type { PersonalAnchor, QueryOptions } from "@better-me/opportunities";

const hooks = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "export {};", shortCircuit: true } : next(url, context);
  },
});

const React = await import("react");
const dom = new Window({ url: "http://127.0.0.1:5173" });
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
  React,
};
const originals = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
for (const [k, v] of Object.entries(globals)) {
  Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
}

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { activatePrincipal } = await import("../src/lib/identity.ts");
const {
  classifyEnterpriseOwnershipAndOrigin,
  resolveEnterpriseOfficeAddress,
} = await import("../src/components/atlas/company-intelligence-catalog.ts");
const { useBackgroundEnrichment } = await import("../src/components/atlas/use-background-enrichment.ts");
const {
  useAtlasCommuteState,
  useAtlasCommuteHousing,
} = await import("../src/components/atlas/use-atlas-commute-housing.ts");
const { loadAnchors } = await import("../src/components/atlas/commute-housing-storage.ts");
const { activateAtsEnglishPreset, deactivateAtsEnglishPreset } = await import("../src/lib/ats-english-preset.ts");

let root: ReturnType<typeof createRoot> | undefined;
const originalFetch = globalThis.fetch;

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
      await nextTurn();
    });
    root = undefined;
  }
  activatePrincipal(undefined);
  dom.localStorage.clear();
  dom.sessionStorage.clear();
  dom.document.body.innerHTML = "";
  globalThis.fetch = originalFetch;
});

after(async () => {
  hooks.deregister();
  await dom.happyDOM.close();
  for (const [k, d] of originals) {
    if (d) Object.defineProperty(globalThis, k, d);
    else Reflect.deleteProperty(globalThis, k);
  }
});

test("resolveEnterpriseOfficeAddress anchors province/city before street names (prevents chimeric Beijing/Shanghai centroids)", () => {
  const guangzhou = resolveEnterpriseOfficeAddress({
    companyId: "c-gz",
    companyName: "广州云原生科技有限公司",
    rawLocation: "广州市越秀区北京路100号",
  });
  assert.ok(guangzhou);
  assert.match(guangzhou.formattedAddress, /^广州市/);
  assert.equal(guangzhou.district, "越秀区");
  assert.ok(guangzhou.latitude < 25, `expected Guangzhou latitude (~23.1), got ${guangzhou.latitude}`);

  const wuhan = resolveEnterpriseOfficeAddress({
    companyId: "c-wh",
    companyName: "武汉数智软件有限公司",
    rawLocation: "武汉市江岸区上海路15号",
  });
  assert.ok(wuhan);
  assert.match(wuhan.formattedAddress, /^武汉市/);
  assert.equal(wuhan.district, "江岸区");
  assert.ok(wuhan.longitude < 116, `expected Wuhan longitude (~114.3), got ${wuhan.longitude}`);

  const qingdao = resolveEnterpriseOfficeAddress({
    companyId: "c-qd",
    companyName: "青岛海云技术有限公司",
    rawLocation: "青岛市市南区南京路88号",
  });
  assert.ok(qingdao);
  assert.match(qingdao.formattedAddress, /^青岛市/);
  assert.equal(qingdao.district, "市南区");
});

test("classifyEnterpriseOwnershipAndOrigin does not misclassify private firms serving SOE customers as SOE", () => {
  const privateVendor = classifyEnterpriseOwnershipAndOrigin({
    companyName: "上海云曜智算软件有限公司",
    jobTexts: ["负责面向央企、国企、银行及政府大客户交付云原生数据平台，服务国家电网与中石化项目。"],
  });
  assert.notEqual(privateVendor.controllers[0]?.kind, "state");
  assert.match(privateVendor.categoryLabel, /民营/);

  const realCentralSoe = classifyEnterpriseOwnershipAndOrigin({
    companyName: "中国电信股份有限公司上海分公司",
    jobTexts: ["负责云网融合核心调度研发"],
  });
  assert.equal(realCentralSoe.controllers[0]?.kind, "state");
  assert.match(realCentralSoe.categoryLabel, /央企/);

  const disclosedMunicipalSoe = classifyEnterpriseOwnershipAndOrigin({
    companyName: "上海某产业创新发展有限公司",
    jobTexts: ["企业性质：国有企业"],
  });
  assert.equal(disclosedMunicipalSoe.controllers[0]?.kind, "state");
});

test("useBackgroundEnrichment guards invalid nextRetryAt without entering a 0ms infinite poll loop", async () => {
  let statusFetches = 0;
  const observedDelays: number[] = [];
  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (typeof ms === "number") observedDelays.push(ms);
    return origSetTimeout(fn, Math.max(ms ?? 0, 50), ...args);
  }) as typeof setTimeout;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/enrichment/status")) {
      statusFetches += 1;
      return Response.json({
        workerState: "running",
        running: true,
        pendingCount: 3,
        completedCount: 1,
        failedCount: 0,
        datasetRevision: 1,
        nextRetryAt: "not-a-valid-date-string",
        updatedAt: "2026-06-01T00:00:00.000Z",
      });
    }
    return Response.json({});
  }) as typeof fetch;

  function Probe() {
    useBackgroundEnrichment({
      endpoint: "http://127.0.0.1:15999",
      token: "t".repeat(32),
      enabled: true,
      currentRevision: 1,
      onSnapshot: () => {},
    });
    return null;
  }

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host as unknown as Element);
    await act(async () => {
      root!.render(h(Probe));
      await nextTurn();
      await nextTurn();
    });

    assert.equal(statusFetches, 1, "must perform initial poll once without tight 0ms recursion");
    assert.ok(observedDelays.length >= 1, "must schedule next retry timer");
    for (const d of observedDelays) {
      assert.ok(Number.isFinite(d) && d >= 1_500, `poll delay must be finite and >= 1500ms, got ${d}`);
    }
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test("useAtlasCommuteHousing and ats-english-preset isolate state across A -> B -> C account switches without cross-writing", async () => {
  const principalA = { id: "11111111-1111-4111-8111-111111111111", username: "alice", displayName: "Alice" };
  const principalB = { id: "22222222-2222-4222-8222-222222222222", username: "bob", displayName: "Bob" };
  const principalC = { id: "33333333-3333-4333-8333-333333333333", username: "carol", displayName: "Carol" };

  activatePrincipal(principalA);

  // 1. ATS English preset snapshot isolated per principal
  const facts = createDemoFactBase("2026-01-01T00:00:00.000Z");
  const view = { ...createDefaultResumeView(facts, facts.updatedAt), id: "shared-view-id", templateId: "editorial" };
  const presetView = activateAtsEnglishPreset(view);
  assert.equal(presetView.resumePreset, "ats-en");
  assert.equal(presetView.templateId, "en-ats");

  activatePrincipal(principalB);
  const bobRestore = deactivateAtsEnglishPreset(presetView);
  assert.equal(bobRestore.templateId, "zh-classic", "Bob must not read Alice's pre-preset 'editorial' snapshot");

  activatePrincipal(principalA);
  const aliceRestore = deactivateAtsEnglishPreset(presetView);
  assert.equal(aliceRestore.templateId, "editorial", "Alice restores her own pre-preset 'editorial' templateId");

  // 2. Commute anchors re-hydrate across A -> B -> C without leaking Alice's home coordinates into Bob's storage
  let latestAnchors: PersonalAnchor[] = [];
  let upsertFn!: (candidate: PersonalAnchor, makeActive?: boolean) => void;

  function CommuteHarness() {
    const [workspaceAnchor, setWorkspaceAnchor] = React.useState<QueryOptions["anchor"]>(undefined);
    const [, setLat] = React.useState("");
    const [, setLon] = React.useState("");
    const state = useAtlasCommuteState();
    const housing = useAtlasCommuteHousing({
      state,
      active: false,
      locale: "zh",
      anchor: workspaceAnchor,
      setAnchor: setWorkspaceAnchor,
      setLatitude: setLat,
      setLongitude: setLon,
      visibleItems: [],
      selectedJob: undefined,
      data: null,
      onFocusCoordinate: () => {},
    });
    latestAnchors = state.anchors;
    upsertFn = housing.handleUpsertAnchor;
    return null;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await act(async () => {
    root!.render(h(CommuteHarness));
    await nextTurn();
  });

  await act(async () => {
    upsertFn({
      id: "home-alice",
      label: "Alice住处",
      kind: "home",
      coordinates: { latitude: 31.22, longitude: 121.46, coordinateSystem: "WGS84" },
      updatedAt: "2026-06-01T00:00:00.000Z",
    });
    await nextTurn();
  });
  assert.equal(latestAnchors.length, 1);
  assert.equal(latestAnchors[0]?.id, "home-alice");

  // Switch A -> B
  await act(async () => {
    activatePrincipal(principalB);
    await nextTurn();
    await nextTurn();
  });
  assert.deepEqual(latestAnchors as typeof latestAnchors, [], "Bob must start with empty commute anchors");
  assert.deepEqual(loadAnchors(), [], "Alice's workspace anchor must NOT be persisted into Bob's privateStorage");

  await act(async () => {
    upsertFn({
      id: "home-bob",
      label: "Bob住处",
      kind: "home",
      coordinates: { latitude: 30.27, longitude: 120.15, coordinateSystem: "WGS84" },
      updatedAt: "2026-06-01T00:00:00.000Z",
    });
    await nextTurn();
  });
  assert.equal(latestAnchors[0]?.id, "home-bob");

  // Switch B -> C (verifies 2nd+ identity switch lease re-binding)
  await act(async () => {
    activatePrincipal(principalC);
    await nextTurn();
    await nextTurn();
  });
  assert.deepEqual(latestAnchors, [], "Carol must start with empty commute anchors after B -> C switch");
  assert.deepEqual(loadAnchors(), []);
});

test("OpportunityHarvestChainedClientPipeline streams SSE commits with streamCommits: true even without onLiveProgress, while preserving non-streaming default", async () => {
  const { OpportunityHarvestChainedClientPipeline } = await import("../src/components/atlas/harvest-pipeline");
  const { createAtlasDemo } = await import("../src/components/atlas/demo");
  type SourceClient = ReturnType<typeof import("../src/components/atlas/service-client").createAtlasSourceClient>;
  type CardItem = import("../src/lib/platform-search-client").LiveBatchProviderResultClient["cards"][number];

  const data = createAtlasDemo();
  const sampleCard: CardItem = {
    platform: "猎聘",
    url: "https://www.liepin.com/job/200001.shtml",
    title: "TypeScript Engineer",
    company: "Synthetic Cloud Co",
    cardText: "TypeScript Engineer Synthetic Cloud Co",
    evidence: {
      pageUrl: "https://www.liepin.com/zhaopin/?key=TypeScript&currentPage=0",
      cardSelector: ".job-card",
      fields: [
        { field: "url", selector: "a", text: "https://www.liepin.com/job/200001.shtml" },
        { field: "title", selector: ".title", text: "TypeScript Engineer" },
        { field: "company", selector: ".company", text: "Synthetic Cloud Co" },
      ],
    },
  };
  const coverage = { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: "exhausted" as const, partial: false };
  const providerResult = {
    provider: "liepin" as const,
    platform: "猎聘",
    pageUrl: "https://www.liepin.com/zhaopin/?key=TypeScript",
    status: "ready" as const,
    cards: [sampleCard],
    rawCardCount: 1,
    warnings: [],
    coverage,
  };

  const actions: string[] = [];
  let streamImports = 0;
  const mockClient = {
    snapshot: async () => ({ ...data, revision: data.revision + streamImports }),
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => {
      streamImports += 1;
      return { revision: data.revision + streamImports, jobIds: ["job-stream-1"], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } };
    },
  } as unknown as SourceClient;

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body ?? "{}"));
    if (req.action === "release-live-search-tabs") {
      return Response.json({ ok: true, released: true });
    }
    actions.push(String(req.action));
    if (req.action === "live-batch-search-stream") {
      const sseBody = [
        { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
        { type: "provider-progress", provider: "liepin", platform: "猎聘", pagesVisited: 1, scrollSteps: 0, cardsCaptured: 1, pageLimit: 5, scrollLimit: 0, cardLimit: 500, cards: [sampleCard] },
        { type: "provider-result", result: providerResult },
        { type: "complete", capturedAt: "2026-10-27T00:00:00.000Z", collectionSessionId: req.input?.collectionSessionId, providers: ["liepin"] },
      ].map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join("");
      return new Response(sseBody, { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({
      capturedAt: "2026-10-27T00:00:00.000Z",
      collectionSessionId: req.input?.collectionSessionId ?? "session-1",
      results: [providerResult],
    });
  }) as typeof fetch;

  // 1. Explicit streamCommits: true without onLiveProgress uses SSE streaming & commits incremental batches
  const committedSnapshots: number[] = [];
  const streamingSummary = await new OpportunityHarvestChainedClientPipeline({
    client: mockClient,
    keyword: "UniqueNonSynonymTokenXYZ",
    providers: ["liepin"],
    depth: "quick",
    enrichAfterCommit: false,
    streamCommits: true,
    onCardsCommitted: (snap) => { committedSnapshots.push(snap.revision); },
  }).execute();
  assert.deepEqual(actions, ["live-batch-search-stream"]);
  assert.equal(streamingSummary.totalAdded, 1);
  assert.equal(committedSnapshots.length, 1);

  // 2. Omitting both streamCommits and onLiveProgress preserves non-streaming live-batch-search contract
  actions.length = 0;
  const nonStreamingSummary = await new OpportunityHarvestChainedClientPipeline({
    client: mockClient,
    keyword: "UniqueNonSynonymTokenXYZ",
    providers: ["liepin"],
    depth: "quick",
    enrichAfterCommit: false,
  }).execute();
  assert.deepEqual(actions, ["live-batch-search"]);
  assert.equal(nonStreamingSummary.totalAdded, 1);
});
