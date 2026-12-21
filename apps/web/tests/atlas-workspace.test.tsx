import { mockLegacyAtlasFetch } from "./atlas-legacy-fetch";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach, mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { AtlasDatasetSchema, GeocodingRequestSchema, GeocodingResultSchema, applyOfficeAddressConfirmation, type AddressEnrichmentPlan, type AtlasDataset, type GeocodingRequest } from "@better-me/opportunities";
import type { ProjectedResume, FactBase } from "@better-me/core";
import { createOpportunity, OPPORTUNITY_STORAGE_KEY } from "../src/lib/opportunities.ts";
import { createAtlasDemo } from "../src/components/atlas/demo.ts";
import type { AtlasPrototypeProps } from "../src/components/atlas/prototypes/types.ts";
import type { AtlasJobDetailProps } from "../src/components/atlas/AtlasJobDetail.tsx";
import type { AtlasOfficeAddressConfirmationProps } from "../src/components/atlas/AtlasOfficeAddressConfirmation.tsx";
import type { AtlasSourcesPanelProps } from "../src/components/atlas/AtlasSourcesPanel.tsx";
import { AtlasClientError, queryAtlasPage, readAtlasSnapshot } from "../src/components/atlas/client.ts";
import { syntheticAtlas } from "../../job-service/tests/synthetic-atlas.ts";
import { officeProposal, officeAt } from "./fixtures/atlas-office-address.ts";
import { createMapReferenceFixture } from "./fixtures/atlas-map-references.ts";
import type { HarvestCheckpoint, HarvestCheckpointSnapshot, HarvestJournal, HarvestRunInput } from "../src/components/atlas/harvest-checkpoint.ts";

// Exercise the real React workspace and shared queries. The map probe only replaces WebGL/network rendering.
const dom = new Window({ url: "http://atlas-workspace-fixture.invalid" });
// This fixture substitutes the healthy MapLibre renderer in a DOM without a GPU.
Object.defineProperty(dom, "WebGL2RenderingContext", { configurable: true, value: class {} });
// Layout scrolling is supplied by the real browser; keep this fixture local to happy-dom.
Object.defineProperty(dom.HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true, value: () => {} });
const React = await import("react");
const { createElement: h, act, useEffect } = React;
let mapProps: AtlasPrototypeProps | undefined;
let mapMounts = 0;
let detailData: AtlasDataset | undefined;
let officeProps: AtlasOfficeAddressConfirmationProps | undefined;
let pauseRecovery: undefined | ((signal: AbortSignal) => Promise<void>);
let pauseSnapshotQuery: undefined | ((data: AtlasDataset, signal: AbortSignal, query: Parameters<typeof queryAtlasPage>[1]) => Promise<void>);
let sourcePanelProps: AtlasSourcesPanelProps | undefined;
let backgroundStatusReply: ((init?: RequestInit) => Response | Promise<Response>) | undefined;
let baselineReadFixture: typeof readAtlasSnapshot | undefined;
function workspaceRead(...args: Parameters<typeof readAtlasSnapshot>) { return (baselineReadFixture ?? readAtlasSnapshot)(...args); }
let recoveryFixture: ReturnType<typeof checkpointFixture> | undefined;
let recoveryLocked = false;
function checkpointFixture(input: HarvestRunInput) {
  const saved: HarvestCheckpointSnapshot = { run: { schemaVersion: 1, id: `synthetic-${crypto.randomUUID()}`, scope: "synthetic-scope", input,
    state: "running", createdAt: "2026-10-28T00:00:00.000Z", updatedAt: "2026-10-28T00:00:00.000Z" }, batches: [], providers: [] };
  const checkpoint: HarvestCheckpoint = { id: saved.run.id, read: async () => structuredClone(saved),
    resume: async () => { saved.run.state = "running"; },
    initialize: async (terms, providers) => { saved.run.queryTerms = [...terms]; saved.run.providers = [...providers]; },
    capture: async batch => { saved.batches.push(structuredClone(batch)); },
    prepare: async (id, command) => { saved.batches.find(batch => batch.id === id)!.command = structuredClone(command); },
    confirm: async (id, receipt) => { saved.batches.find(batch => batch.id === id)!.receipt = structuredClone(receipt); },
    recordProvider: async value => { saved.providers = [...saved.providers.filter(previous => previous.term !== value.term || previous.result.provider !== value.result.provider), structuredClone(value)]; },
    settle: async state => { saved.run.state = state; },
  };
  return { saved, checkpoint };
}
const recoveryJournal: HarvestJournal = { scope: "synthetic-scope",
  findResumable: async () => recoveryFixture?.saved.run.state === "running" ? recoveryFixture.checkpoint : undefined,
  findRecoverable: async () => recoveryFixture && ["running", "cancelled", "needs-attention"].includes(recoveryFixture.saved.run.state) ? recoveryFixture.checkpoint : undefined,
  create: async input => { recoveryFixture = checkpointFixture(input); return recoveryFixture.checkpoint; }, close() {},
};
const recoveryIO = {
  openHarvestJournal: async () => recoveryJournal,
  acquireHarvestLease: async () => {
    if (recoveryLocked) return undefined;
    recoveryLocked = true; return { release: () => { recoveryLocked = false; } };
  },
};
async function workspacePage(...args: Parameters<typeof queryAtlasPage>) {
  if (pauseSnapshotQuery && args[3]?.signal) await pauseSnapshotQuery(args[0], args[3].signal, args[1]);
  if (args[1].page?.limit === 1 && args[3]?.selectedJobIds && pauseRecovery) await pauseRecovery(args[3].signal!);
  return queryAtlasPage(...args);
}
function OfficeProbe(props: AtlasOfficeAddressConfirmationProps) { officeProps = props; return h("p", { "data-office-probe": true }, "Synthetic office review"); }
function SourcesProbe(props: AtlasSourcesPanelProps) { sourcePanelProps = props; return h("p", null, "Synthetic source panel"); }
function MapProbe(props: AtlasPrototypeProps) {
  mapProps = props;
  useEffect(() => { mapMounts++; }, []);
  return h("div", { "data-map-probe": true });
}
// Keep the real pane and its handlers, observing only the canonical data passed into it.
function DetailProbe(props: AtlasJobDetailProps) {
  detailData = props.data;
  return h(RealAtlasJobDetail, props);
}
const globals = { window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true,
  __atlasMapProbe: MapProbe, __atlasDetailProbe: DetailProbe, __atlasOfficeProbe: OfficeProbe, __atlasWorkspacePage: workspacePage, __atlasWorkspaceRead: workspaceRead, __atlasSourcesProbe: SourcesProbe, __atlasRecoveryIO: recoveryIO };
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes("MapLibrePrototype")) return { url: "data:text/javascript,export default globalThis.__atlasMapProbe", shortCircuit: true };
    if (specifier === "./harvest-journal" || specifier === "../harvest-journal") return { url: "data:text/javascript,export const openHarvestJournal=(...args)=>globalThis.__atlasRecoveryIO.openHarvestJournal(...args);export const acquireHarvestLease=(...args)=>globalThis.__atlasRecoveryIO.acquireHarvestLease(...args)", shortCircuit: true };
    if (specifier === "./atlas/AtlasSourcesPanel" || specifier === "../AtlasSourcesPanel") return { url: "data:text/javascript,export const AtlasSourcesPanel = globalThis.__atlasSourcesProbe", shortCircuit: true };
    if (specifier === "./atlas/AtlasJobDetail" || specifier === "./AtlasJobDetail" || specifier === "../AtlasJobDetail") return { url: "data:text/javascript,export const AtlasJobDetail = globalThis.__atlasDetailProbe", shortCircuit: true };
    if (specifier === "./atlas/AtlasOfficeAddressConfirmation" || specifier === "./AtlasOfficeAddressConfirmation" || specifier === "../AtlasOfficeAddressConfirmation") return { url: "data:text/javascript,export const AtlasOfficeAddressConfirmation = globalThis.__atlasOfficeProbe", shortCircuit: true };
    if (specifier === "./atlas/client" || (specifier === "../client" && context.parentURL?.includes("/components/atlas/workspace/"))) return { url: `data:text/javascript,export {buildAtlasJobAction} from ${JSON.stringify(new URL("../src/components/atlas/client.ts", import.meta.url).href)};export const readAtlasSnapshot=globalThis.__atlasWorkspaceRead;export const readAtlasBrowseSnapshot=globalThis.__atlasWorkspaceRead;export const queryAtlasPage=globalThis.__atlasWorkspacePage`, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { source: "export {};", format: "module", shortCircuit: true };
    return nextLoad(url, context);
  },
});
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { AtlasJobDetail: RealAtlasJobDetail } = await import("../src/components/atlas/AtlasJobDetail.tsx");
const { default: AtlasWorkspace } = await import("../src/components/AtlasWorkspace.tsx");
let root: ReturnType<typeof createRoot> | undefined;
const noAction = () => {};

test("paged first-entry previews keep search/list/map usable, disclose partial coverage and preserve the list page on completion", async () => {
  const prefix = { ...syntheticAtlas(64), revision: 1 }, complete = { ...syntheticAtlas(240), revision: 1 };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  baselineReadFixture = async (_endpoint, _token, options = {}) => {
    await options.onProgress?.(prefix, { loadedJobs: 64, totalJobs: 240, pages: 2, complete: false });
    await gate; options.signal?.throwIfAborted(); return complete;
  };
  const calls: string[] = [];
  installWorkspaceFetch(async input => { calls.push(String(input)); return sourceResponse({}); });
  try {
    await render(true, false);
    await flush(() => button("连接本机服务").click());
    await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('input[type="password"]')!, "synthetic-fixture-token"));
    await act(async () => { button("连接并读取索引").click(); });
    await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 30, "first baseline prefix cards");
    assert.match(dom.document.querySelector('[aria-label="首次岗位基线加载"]')!.textContent!, /64 \/ 240/);
    assert.match(dom.document.querySelector('[aria-label="首次岗位基线加载"]')!.textContent!, /不代表全库结果/);
    assert.equal(dom.document.querySelector('[aria-label="首次岗位基线加载"]')!.closest("details"), null, "partial-index disclosure cannot be hidden by advanced options");
    assert.ok(mapProps!.buckets!.length > 0);
    const search = dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!;
    assert.equal(search.disabled, false);
    await act(async () => { changeInput(search, "TypeScript"); });
    await waitFor(() => resultsHeading().includes("32") && mapProps!.buckets!.length === 0, "keyword search within partial baseline");
    await act(async () => { changeInput(search, "C#"); });
    await waitFor(() => resultsHeading().includes("32") && mapProps!.buckets!.length > 0, "C# list and real-coordinate map");
    await act(async () => { button("下一页").click(); });
    await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 2, "second prefix list page");
    assert.equal(calls.some(path => /dataset\/import|enrichment\/status|locations\/map-references/.test(path)), false, "a prefix cannot enable background writes/recovery or full-baseline actions");
    await act(async () => { release(); });
    await waitFor(() => !dom.document.querySelector('[aria-label="首次岗位基线加载"]') && dom.document.querySelectorAll(".atlas-job-card").length === 30, "completed baseline with preserved second page");
    assert.match(resultsHeading(), /120/);
  } finally { release(); }
});
test("a failed initial baseline retains read-only prefix cards and offers retry without claiming complete coverage", async () => {
  let reject!: (error: Error) => void;
  const gate = new Promise<never>((_resolve, fail) => { reject = fail; });
  baselineReadFixture = async (_endpoint, _token, options = {}) => {
    await options.onProgress?.({ ...syntheticAtlas(64), revision: 1 }, { loadedJobs: 64, totalJobs: 240, pages: 2, complete: false });
    return gate;
  };
  await render(true, false);
  await flush(() => button("连接本机服务").click());
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('input[type="password"]')!, "synthetic-fixture-token"));
  await act(async () => { button("连接并读取索引").click(); });
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 30, "prefix before failure");
  await act(async () => { reject(new Error("Synthetic interrupted baseline")); });
  await waitFor(() => Boolean(dom.document.querySelector('[aria-label="首次岗位基线加载"]')?.textContent?.includes("未完成")), "truthful interrupted baseline status");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 30);
  assert.equal(button("重试读取索引").disabled, false);
  await act(async () => button("连接详情").click());
  assert.match(dom.document.querySelector('dialog[open] [role="alert"]')!.textContent!, /Synthetic interrupted baseline/);
});
async function waitFor(condition: () => boolean, description: string) {
  const deadline = performance.now() + 15_000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, `Timed out waiting for ${description}: ${dom.document.querySelector(".atlas-workspace")?.textContent?.slice(-1500)}`);
    await act(async () => { await delay(20); });
  }
}
async function flush(action: () => void = () => {}) {
  await act(async () => { action(); });
  await waitFor(() => Boolean(dom.document.querySelector(".atlas-results-heading"))
    && !dom.document.querySelector(".atlas-workspace .animate-spin")
    && !dom.document.querySelector<HTMLButtonElement>(".atlas-load-more")?.disabled,
  "the current query, connection or next-page request to finish");
}
async function render(active = true, demo = true, resume?: ProjectedResume | null, factBase?: FactBase | null, waitForIdle = true) {
  const firstRender = !root;
  if (!root) { dom.document.body.innerHTML = "<main></main>"; root = createRoot(dom.document.querySelector("main")! as unknown as Element); }
  const update = () => root!.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" },
    children: h(AtlasWorkspace, { active, onSaveOpportunity: noAction, onAnalyze: noAction, resume, factBase }) }));
  if (waitForIdle) await flush(update);
  else await act(async () => update());
  if (firstRender && demo) await flush(() => {
    const dataView = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位数据视图"]')!;
    assert.equal(dataView.value, "local", "real local data must be the default");
    dataView.value = "demo"; dataView.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
  if (firstRender && demo) await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 22,
    "the initial synthetic query's 22 job cards");
}
function button(text: string) {
  const found = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === text);
  assert.ok(found, `Missing button ${text}`); return found;
}
async function openCollection() { await act(async () => button("采集新岗位").click()); }
function resultsHeading() { return dom.document.querySelector(".atlas-results-heading h2")!.textContent!; }
async function renderOfficeMap() {
  const data = createAtlasDemo();
  const location = data.locations.find(item => data.jobs[0]!.locationIds.includes(item.id))!;
  Object.assign(location, { kind: "office", precision: "address" });
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  await waitFor(() => mapProps?.buckets.some(entry => entry.locationIds.includes(location.id)) === true, "address bucket in the current query");
  return mapProps!.buckets.find(entry => entry.locationIds.includes(location.id))!;
}
function changeInput(element: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new dom.Event("input", { bubbles: true }));
}
async function connectFixture() {
  await flush(() => button("连接本机服务").click());
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('input[type="password"]')!, "synthetic-fixture-token"));
  await flush(() => button("连接并读取索引").click());
}
function searchFixture(empty = false): AtlasDataset {
  const data = createAtlasDemo();
  data.revision = empty ? 1 : 2;
  data.sources[0] = { ...data.sources[0]!, name: "Synthetic keyword source", attribution: { label: "合成关键词来源", usage: "metadata", requiresAttribution: true },
    adapterId: "synthetic-keyword", enabled: true, status: "active", capabilities: ["list-jobs"], remoteFilters: ["roles"], entryUrl: "https://example.invalid/jobs",
    refreshPolicy: { mode: "manual", minIntervalSeconds: 60, maxRecords: 9, maxPages: 1, requestsPerMinute: 1 } };
  if (empty) {
    for (const group of ["companies", "jobs", "locations", "compensations", "listings", "observations", "snapshots"] as const) data[group] = [];
  } else {
    data.jobs.forEach((job, index) => { job.title.value = index < 3 ? `C# 合成工程师 ${index}` : "C++ 合成工程师"; job.description = job.title.value; job.compensationIds = []; });
    data.compensations = [];
    data.locations.forEach((location) => { delete location.coordinates; delete location.regionId; delete location.region; location.precision = "unknown"; location.kind = "unknown"; });
    delete data.locations[2]!.countryCode;
    for (const company of data.companies) company.ultimateControllers = { value: [], evidence: [], method: "manual", verification: "unknown", revision: 0 };
  }
  return AtlasDatasetSchema.parse(data);
}
const sourceResponse = (value: unknown) => new Response(JSON.stringify({ ok: true, requestId: "synthetic-workspace-source-request", value }));
// Existing scenarios return an explicit unresolved projection; city-reference scenarios supply their own response.
function installWorkspaceFetch(handler: typeof fetch, mapReply?: (input: { expectedRevision: number }, init?: RequestInit) => Response | Promise<Response>, batch = "not-configured") {
  let latest: AtlasDataset | undefined;
  return mockLegacyAtlasFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url), dom.location.href).pathname;
    if (path === "/api/jd/search-session" && init?.method === "POST" && init.body) {
      const { action } = JSON.parse(String(init.body));
      if (action === "capabilities") return Response.json({ batch, dedicated: true });
      if (action === "harvest-visual-status") return Response.json({ configured: false, ocr: false, model: "gpt-6.1-sol", maxCalls: 4, maxOutputTokensPerCall: 1200 });
    }
    if (path === "/api/v1/enrichment/status") return backgroundStatusReply?.(init)
      ?? sourceResponse({ revision: latest?.revision ?? 0, pending: 0, running: 0, completed: 0, failed: 0 });
    if (path === "/api/v1/locations/map-references") {
      const input = JSON.parse(String(init!.body));
      if (mapReply) return mapReply(input, init);
      const locations = latest?.locations ?? [];
      return sourceResponse({ schemaVersion: 1, snapshotRevision: input.expectedRevision, providerId: "synthetic-unresolved-map",
        places: [], references: [], unresolved: locations.map(location => ({ locationId: location.id, reason: location.coordinates ? "existing-coordinate" : "no-exact-match" })),
        totalLocations: locations.length, processedLocations: locations.length, truncated: false, warnings: ["No synthetic city reference in this scenario."] });
    }
    const response = await handler(url, init);
    if (path === "/api/v1/dataset/export" && response.ok) {
      try { const payload = await response.clone().json(); latest = payload.value; } catch { /* Failure fixtures remain failures. */ }
    }
    return response;
  });
}
const sourceReceipt = (scope: unknown): {
  run: { runId: string; sourceId: string; actorScope: string; generation: number; scope: Record<string, unknown>; status: string; startedAt: string; summary: { records: number; pages: number; partial: boolean } };
  localFilters: unknown;
  warnings: string[];
  sourceError?: { code: string };
} => ({ run: { runId: "synthetic-main-search-run", sourceId: "atlas-demo", actorScope: "local-owner", generation: 1,
  scope: {}, status: "partial", startedAt: "2026-10-18T12:00:00.000Z", summary: { records: 9, pages: 1, partial: true } }, localFilters: scope, warnings: ["Synthetic bounded fixture, not real recruitment coverage"] });
function pointerClick(card: HTMLButtonElement, detail: number) {
  card.dispatchEvent(new dom.MouseEvent("click", { bubbles: true, detail, button: 0 }));
}
function pointerDoubleClick(card: HTMLButtonElement) {
  pointerClick(card, 1); pointerClick(card, 2);
  card.dispatchEvent(new dom.MouseEvent("dblclick", { bubbles: true, detail: 2, button: 0 }));
}
function jobCard(title: string) {
  const card = [...dom.document.querySelectorAll<HTMLButtonElement>(".atlas-job-card")].find((entry) => entry.textContent?.includes(title));
  assert.ok(card, `Missing synthetic job card ${title}`); return card;
}

test("double-clicking a job with multiple workplaces asks for a location and focuses only the chosen office", async () => {
  const data = createAtlasDemo();
  const first = data.jobs[0]!, original = data.locations.find(location => location.id === first.locationIds[0])!;
  const second = { ...structuredClone(original), id: "synthetic-second-office", raw: "Synthetic second office address", city: "Synthetic city", precision: "address" as const,
    coordinates: { coordinateSystem: "WGS84" as const, latitude: 40, longitude: 116 } };
  data.locations.push(second); first.locationIds.push(second.id);
  data.listings[0]!.locationIds = [...first.locationIds];
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  await flush(() => pointerDoubleClick(jobCard(first.title.value)));
  assert.ok(dom.document.querySelector('[aria-label="选择要定位的工作地点"]'));
  assert.equal(mapProps?.focus, undefined, "no arbitrary first-office focus");
  await flush(() => button(second.raw).click());
  const focus = (mapProps as AtlasPrototypeProps | undefined)?.focus;
  assert.equal(focus?.locationId, second.id); assert.equal(focus?.latitude, 40);
  assert.equal(focus?.zoom, 16.5); assert.deepEqual(focus?.viewportOffset, [0, 0]);
});
function cityCandidates(request: GeocodingRequest) {
  return GeocodingResultSchema.parse({
    schemaVersion: 1, providerId: "synthetic-workspace-gazetteer", request,
    status: "candidates", reason: "ambiguous-place-name", totalCandidates: 2, truncated: false, requiresConfirmation: true,
    searchedCountryCodes: [request.countryCodes[0] ?? "CN"], datasetVersion: "synthetic-v1", warnings: ["Synthetic test candidates, not real employer offices."],
    candidates: [1, 2].map((index) => ({ id: `candidate.synthetic${index}`, providerId: "synthetic-workspace-gazetteer", matchedName: request.raw, match: "exact-alias", countryBiasMatched: false,
      precision: "city", estimated: true, coordinateMeaning: "populated-place-reference-point", verification: "unverified",
      place: { id: `place.synthetic${index}`, name: `Synthetic place ${index}`, aliases: [request.raw], sourceRecordUrl: `https://places.example.invalid/${index}`,
        countryCode: request.countryCodes[0] ?? "CN", alternateCountryCodes: [], administrativeCodes: { admin1: `synthetic-region-${index}` },
        coordinates: { latitude: 31 + index / 10, longitude: 121 + index / 10, coordinateSystem: "WGS84" }, featureCode: "PPL", population: 20000, sourceModifiedDate: "2026-10-19" },
      evidence: { shardSha256: "b".repeat(64), sourceRecordUrl: `https://places.example.invalid/${index}`, provenance: {
        datasetId: "synthetic", version: "synthetic-v1", sourceUrl: "https://places.example.invalid/data.zip", sourceArchiveSha256: "a".repeat(64),
        retrievedAt: "2026-10-19T00:00:00Z", license: "CC-BY-4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        attribution: "Synthetic workspace candidate fixture", coordinateSystem: "WGS84", coverage: "Finite synthetic city points.",
      } },
    })),
  });
}
function unresolvedOfficeFixture() {
  const data = searchFixture();
  data.locations.forEach((location) => { location.kind = "office"; });
  return AtlasDatasetSchema.parse(data);
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; mapProps = undefined; detailData = undefined; officeProps = undefined; pauseRecovery = undefined; pauseSnapshotQuery = undefined; sourcePanelProps = undefined; backgroundStatusReply = undefined; baselineReadFixture = undefined; recoveryFixture = undefined; recoveryLocked = false; dom.localStorage.clear(); dom.sessionStorage.clear(); mock.restoreAll(); });

function changeMarket(mode: "global" | "domestic") {
  const markets = dom.document.querySelectorAll<HTMLSelectElement>('select[aria-label="工作市场"]');
  assert.equal(markets.length, 1, "the search bar owns the only market selector");
  const market = markets[0]!;
  market.value = mode;
  market.dispatchEvent(new dom.Event("change", { bubbles: true }));
}

async function enableComparison() {
  const menu = dom.document.querySelector<HTMLDetailsElement>(".atlas-layout-menu")!;
  menu.open = true;
  await act(async () => button("并排比较列表与详情").click());
}

test("presentation-only controls do not reformat unchanged country options and job content", async () => {
  await render();
  const formatRegion = Intl.DisplayNames.prototype.of;
  let repeatedFormats = 0;
  mock.method(Intl.DisplayNames.prototype, "of", function (this: Intl.DisplayNames, code: string) {
    repeatedFormats++;
    return formatRegion.call(this, code);
  });
  const before = [...dom.document.querySelectorAll(".atlas-job-card")].map(card => card.textContent);
  await act(async () => { button("展开筛选").click(); });
  await act(async () => { button("收起筛选").click(); });
  await act(async () => { dom.document.querySelector<HTMLButtonElement>('[aria-label="平面视角 2D"]')!.click(); });
  assert.deepEqual([...dom.document.querySelectorAll(".atlas-job-card")].map(card => card.textContent), before);
  assert.equal(repeatedFormats, 0, "unrelated control state must not rebuild country option labels or static job-card content");
});
after(() => {
  hooks.deregister(); dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
});

test("experience controls hide inactive filters, clear search immediately and switch presentation without rebuilding the map", async () => {
  await render();
  const filters = dom.document.querySelector<HTMLElement>("#atlas-quick-filters")!;
  assert.equal(filters.hidden, true, "collapsed filters are absent from keyboard navigation, not just visually clipped");
  assert.equal(button("展开筛选").getAttribute("aria-expanded"), "false");
  assert.equal(button("展开筛选").getAttribute("aria-controls"), filters.id);
  await act(async () => { button("展开筛选").click(); });
  assert.equal(filters.hidden, false);
  await act(async () => { button("收起筛选").click(); });
  assert.equal(filters.hidden, true);
  const mounts = mapMounts;
  const buckets = mapProps!.buckets;
  await act(async () => { dom.document.querySelector<HTMLButtonElement>('[aria-label="平面视角 2D"]')!.click(); });
  assert.equal(mapProps!.visual!.viewMode, "flat");
  assert.equal(mapProps!.visual!.animateViewChange, false, "keyboard/programmatic clicks have no animation request");
  assert.equal(mapProps!.buckets, buckets, "visual controls do not requery or change job geometry");
  await act(async () => { dom.document.querySelector<HTMLButtonElement>('[aria-label="空间视角 3D"]')!.dispatchEvent(new dom.MouseEvent("click", { bubbles: true, detail: 1 })); });
  assert.equal(mapProps!.visual!.viewMode, "spatial");
  assert.equal(mapProps!.visual!.animateViewChange, true);
  assert.equal(mapMounts, mounts);
  const search = dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!;
  await flush(() => changeInput(search, "C#"));
  assert.ok(dom.document.querySelector('[aria-label="清除岗位关键词"]'));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="清除岗位关键词"]')!.click());
  assert.equal(search.value, "");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22);
  assert.equal(mapMounts, mounts);
  assert.equal(dom.document.querySelectorAll('[aria-label="岗位工作区并行状态"] [data-lane]').length, 4);
});

test("settings show one task at a time while preserving filter state and focus", async () => {
  await render();
  const mounts = mapMounts;
  await act(async () => { button("筛选与设置").focus(); button("筛选与设置").click(); });
  const dialog = dom.document.querySelector<HTMLDialogElement>("dialog#atlas-settings-dialog[open]")!;
  const filters = dialog.querySelector("#atlas-settings-filters")!;
  assert.equal(dialog.id, button("筛选与设置").getAttribute("aria-controls"));
  assert.equal(dom.document.activeElement, filters);
  assert.equal(filters.querySelector('[aria-label="筛选关键词"]')?.closest("dialog"), dialog);
  assert.ok(filters.querySelector('[aria-label="设置中的工作国家或地区"]'));
  assert.ok(filters.querySelector(".atlas-filters"));
  assert.equal(filters.hasAttribute("hidden"), false);
  assert.equal(dialog.querySelector("#atlas-settings-status")?.hasAttribute("hidden"), true);
  assert.equal(dialog.querySelector("#atlas-settings-platforms")?.hasAttribute("hidden"), true);
  assert.ok(dialog.querySelector('[aria-controls="atlas-settings-status"]'));
  assert.ok(dialog.querySelector('[aria-controls="atlas-settings-platforms"]'));
  await flush(() => changeInput(filters.querySelector<HTMLInputElement>('[aria-label="筛选关键词"]')!, "C#"));
  assert.equal(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')?.value, "C#");
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-controls="atlas-settings-platforms"]')!.click());
  assert.equal((dom.document.activeElement as { id?: string } | null)?.id, "atlas-settings-platforms");
  assert.equal(filters.hasAttribute("hidden"), true, "the inactive filter form is not a second visible pane");
  assert.equal(dialog.querySelector("#atlas-settings-platforms")?.hasAttribute("hidden"), false);
  assert.ok(dialog.querySelector("#atlas-settings-platforms .atlas-platform-search-inline"));
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-controls="atlas-settings-filters"]')!.click());
  assert.equal((dom.document.activeElement as { id?: string } | null)?.id, "atlas-settings-filters");
  assert.equal(dialog.querySelector<HTMLInputElement>('#atlas-settings-filters [aria-label="筛选关键词"]')?.value, "C#");
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="关闭筛选与设置"]')!.click());
  assert.equal(button("筛选与设置").getAttribute("aria-expanded"), "false");
  assert.equal(dom.document.activeElement, button("筛选与设置"));
  assert.equal(mapMounts, mounts);
});


test("settings use a modal surface without remounting the map or clearing the current search", async () => {
  await render();
  const input = dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!;
  await flush(() => changeInput(input, "C#"));
  const map = dom.document.querySelector("[data-map-probe]");
  const mounts = mapMounts;
  const opener = button("地图服务");
  await act(async () => { opener.focus(); opener.click(); });
  const dialog = dom.document.querySelector("dialog.atlas-settings[open]")!;
  assert.equal(Boolean(dialog.closest("details")), false, "native settings must not inherit a closed disclosure's visibility");
  assert.ok(dialog.hasAttribute("open"));
  assert.equal(dialog.querySelector("h2")?.textContent, "地图与街道底图");
  assert.equal(dialog.querySelectorAll("h2").length, 1);
  assert.equal(dom.document.activeElement?.getAttribute("aria-label"), "关闭地图设置");
  await act(async () => {
    dialog.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  assert.equal(dom.document.querySelector("dialog.atlas-settings[open]"), null);
  assert.equal(input.value, "C#");
  assert.equal(dom.document.querySelector("[data-map-probe]"), map);
  assert.equal(mapMounts, mounts);
  await act(async () => { button("地图服务").click(); });
  await render(false);
  assert.equal(dom.document.querySelector("dialog.atlas-settings[open]"), null, "leaving Atlas cannot strand a modal over another workspace");
});

test("failed index reads stay unknown and offer a direct retry without losing the original diagnostic", async () => {
  let shouldFail = true;
  installWorkspaceFetch(async () => shouldFail
    ? new Response(JSON.stringify({ ok: false, error: { code: "validation_error", message: "合成连接异常：服务返回 422，请核对 Origin。" } }), { status: 422, headers: { "content-type": "application/json" } })
    : sourceResponse(searchFixture()));
  await render(true, false);
  await connectFixture();
  const banner = dom.document.querySelector(".atlas-data-banner")!;
  assert.equal(banner.getAttribute("data-state"), "attention");
  assert.match(banner.textContent!, /索引尚未读取/);
  assert.doesNotMatch(banner.textContent!, /0 个来源岗位/);
  assert.match(resultsHeading(), /—/);
  const precision = dom.document.querySelector('[aria-label="办公地点定位精度"]')!;
  assert.equal(precision.querySelector('[aria-live="polite"]')?.textContent, "等待读取");
  assert.deepEqual([...precision.querySelectorAll("button b")].map(node => node.textContent), ["—", "—", "—", "—"]);
  assert.match(dom.document.querySelector('dialog.atlas-settings [role="alert"]')!.textContent!, /422/, "a failed manual connection is visible inside its modal");
  const alert = dom.document.querySelector(".atlas-connection-alert")!;
  assert.equal(alert.getAttribute("role"), "alert");
  assert.match(alert.textContent!, /连接详情/);
  assert.doesNotMatch(alert.textContent!, /422/, "raw diagnostics stay in connection details, not a second full-width warning");
  assert.ok(button("重试连接"));
  await act(async () => { dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭地图设置"]')!.click(); });
  shouldFail = false;
  await flush(() => button("重试连接").click());
  assert.equal(dom.document.querySelector(".atlas-connection-alert"), null);
  assert.equal(banner.getAttribute("data-state"), "ready");
  assert.match(banner.textContent!, /22 个来源岗位/);
});

test("a failed refresh retains confirmed indexed jobs instead of presenting an empty successful index", async () => {
  let shouldFail = false;
  installWorkspaceFetch(async () => shouldFail
    ? new Response(JSON.stringify({ ok: false, error: { code: "unavailable", message: "合成索引读取暂不可用" } }), { status: 503, headers: { "content-type": "application/json" } })
    : sourceResponse(searchFixture()));
  await render(true, false); await connectFixture();
  const cards = dom.document.querySelectorAll(".atlas-job-card").length;
  shouldFail = true;
  await flush(() => button("重新读取索引").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, cards);
  assert.match(dom.document.querySelector(".atlas-data-banner")!.textContent!, /显示上次已读数据/);
  assert.match(dom.document.querySelector(".atlas-connection-alert")!.textContent!, /保留上次已读岗位/);
  assert.equal(dom.document.querySelector('.atlas-activity-rail [data-lane="index"]')?.getAttribute("data-state"), "attention");
});

test("the toolbar and zero-match shortcuts open the same platform section", async () => {
  await render();
  await act(async () => button("全网平台").click());
  const dialog = () => dom.document.querySelector<HTMLDialogElement>("dialog#atlas-settings-dialog[open]")!;
  const close = () => dialog().querySelector<HTMLButtonElement>('[aria-label="关闭筛选与设置"]')!.click();
  assert.equal((dom.document.activeElement as { id?: string } | null)?.id, "atlas-settings-platforms");
  assert.ok(dialog().querySelector("#atlas-settings-filters[hidden] .atlas-filters"));
  assert.ok(dialog().querySelector("#atlas-settings-status[hidden]"));
  assert.ok(dialog().querySelector('[aria-controls="atlas-settings-platforms"][aria-pressed="true"]'));
  await act(async () => button("运行详情").click());
  assert.ok(dialog().querySelector("#atlas-settings-platforms[hidden]"));
  assert.ok(dialog().querySelector('#atlas-settings-status:not([hidden]) .atlas-activity-rail'));
  await act(async () => button("筛选岗位").click());
  assert.ok(dialog().querySelector('#atlas-settings-filters:not([hidden]) .atlas-filters'));
  await act(async () => close());
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "no-test-match-489-058"));
  await waitFor(() => Boolean(dom.document.querySelector(".atlas-live-quick-search button")), "zero-match platform actions");
  await act(async () => {
    const action = dom.document.querySelector<HTMLButtonElement>(".atlas-live-quick-search .atlas-live-btn-batch-secondary");
    assert.ok(action);
    assert.match(action.textContent!, /打开采集面板|查看原站搜索/);
    action.click();
  });
  assert.equal((dom.document.activeElement as { id?: string } | null)?.id, "atlas-settings-platforms");
  assert.match(dialog().querySelector(".atlas-platform-search-scope")?.textContent ?? "", /no-test-match-489-058/);
});


test("hosted keyword results route the refresh shortcut to platform links instead of unavailable budgets", async () => {
  await render();
  const previousUrl = dom.location.href;
  dom.happyDOM.setURL("https://atlas-workspace-fixture.invalid");
  Object.assign(dom, { __BETTER_ME_RUNTIME__: { mode: "docker", origin: dom.location.origin, sessionAuth: true } });
  try {
    await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "synthetic-hosted-no-match"));
    const refresh = dom.document.querySelector<HTMLButtonElement>(".atlas-local-cache-btn")!;
    assert.ok(refresh);
    assert.doesNotMatch(refresh.textContent!, /全网重新抓取/);
    await act(async () => refresh.click());
    assert.ok(dom.document.querySelector("dialog#atlas-settings-dialog[open] #atlas-settings-platforms"));
    assert.equal(dom.document.querySelector("dialog.atlas-collection-dialog[open]"), null);
  } finally {
    Reflect.deleteProperty(dom, "__BETTER_ME_RUNTIME__");
    dom.happyDOM.setURL(previousUrl);
  }
});

test("selecting an exact map location filters its jobs while the map keeps the complete search", async () => {
  const location = await renderOfficeMap();
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22);
  assert.equal(mapProps!.buckets.length, 1, "only the source-backed office enters the map");
  const originalBucketIds = mapProps!.buckets.map(bucket => bucket.id);
  await flush(() => mapProps!.onPick!(location));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  assert.ok(resultsHeading().startsWith(location.label));
  assert.deepEqual(mapProps!.buckets.map(bucket => bucket.id), originalBucketIds, "a selected address filters the list without narrowing map geometry");
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="取消位置选择"]')!.click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22);
});

test("domestic mode exposes only province-city-district controls and never invents a district for a city-only job", async () => {
  await render();
  await flush(() => changeMarket("domestic"));
  assert.equal(dom.document.querySelector('[aria-label="工作国家或地区"]'), null);
  assert.equal(dom.document.querySelector('[aria-label="工作城市或地区关键词"]'), null);
  const province = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作省份"]')!;
  const city = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作城市"]')!;
  const district = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作区县"]')!;
  assert.equal(province.disabled, false); assert.equal(city.disabled, true); assert.equal(district.disabled, true);
  assert.ok([...province.options].some((option) => option.value === "44"));
  assert.ok(![...province.options].some((option) => option.value === "US"));
  await flush(() => { province.value = "44"; province.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(city.disabled, false); assert.equal(district.disabled, true);
  assert.ok([...city.options].some((option) => option.value === "4403"));
  await flush(() => { city.value = "4403"; city.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  assert.equal(district.disabled, false);
  await flush(() => { district.value = "440305"; district.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0, "unknown district is not a match");
  await flush(() => { province.value = "11"; province.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(city.value, ""); assert.equal(district.value, ""); assert.equal(district.disabled, true);
  assert.ok(![...city.options].some((option) => option.value === "4403"));
  await flush(() => changeMarket("global"));
  assert.ok(dom.document.querySelector('[aria-label="工作国家或地区"]'));
  assert.equal(dom.document.querySelector('[aria-label="国内省市区筛选"]'), null);
});

test("switching workspace active state preserves search inputs and selected city", async () => {
  const location = await renderOfficeMap();
  await flush(() => mapProps!.onPick!(location));
  const before = mapMounts;
  await render(false); await render(true);
  assert.ok(mapMounts >= before);
  assert.ok(resultsHeading().startsWith(location.label));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
});

test("sorting within a selected office location keeps the location selection", async () => {
  const location = await renderOfficeMap();
  await flush(() => mapProps!.onPick!(location));
  const select = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位排序"]')!;
  await flush(() => { select.value = "salary"; select.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.ok(resultsHeading().startsWith(location.label), resultsHeading());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
});

test("resetting the map clears a previous explicit job focus", async () => {
  await render();
  await flush(() => dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!.click());
  await flush(() => button("地图定位").click());
  assert.ok(mapProps!.focus);
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="重置地图视角"]')!.click());
  assert.equal(mapProps!.focus, undefined);
});

test("changing from an overseas location to domestic mode clears the foreign focus", async () => {
  await render();
  const card = [...dom.document.querySelectorAll<HTMLButtonElement>(".atlas-job-card")].find((node) => node.textContent?.includes("西雅图"))!;
  await flush(() => card.click());
  await flush(() => button("地图定位").click());
  assert.equal(mapProps!.focus!.longitude, -122.33);
  await flush(() => changeMarket("domestic"));
  assert.equal(mapProps!.mode, "domestic");
  assert.equal(mapProps!.focus, undefined);
});

test("the last street camera is passed back after workspace deactivation and does not discard a location selection", async () => {
  const location = await renderOfficeMap();
  await flush(() => mapProps!.onPick!(location));
  const view = { center: [121.47, 31.23] as [number, number], zoom: 13.4, bearing: 24, pitch: 42, bounds: [121.4, 31.2, 121.5, 31.3] as [number, number, number, number] };
  await flush(() => mapProps!.onViewChange!(view));
  const before = mapMounts;
  await render(false); await render(true);
  assert.ok(mapMounts > before);
  assert.deepEqual(mapProps!.initialView, view);
  assert.ok(resultsHeading().startsWith(location.label));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
});

test("live snapshot list loads beyond the first page and keeps loaded jobs after leaving and returning", async () => {
  const base = createAtlasDemo();
  const groups = ["companies", "jobs", "locations", "compensations", "listings", "observations", "snapshots"] as const;
  const data = structuredClone(base);
  for (const group of groups) data[group] = [];
  for (let n = 0; n < 3; n++) {
    const renamed = new Map(groups.flatMap((group) => base[group].map((entity) => [entity.id, `${entity.id}-copy${n}`])));
    const copy = JSON.parse(JSON.stringify(base, (_key, value: unknown) => typeof value === "string" && renamed.has(value) ? renamed.get(value) : value)) as AtlasDataset;
    for (const group of groups) (data[group] as unknown[]).push(...copy[group]);
  }
  const corrected = data.companies[0]!;
  corrected.manualOverrides.push({ id: "controller-correction", field: "ultimateControllers", basedOnRevision: 0,
    at: "2026-10-18T08:00:00.000Z", reason: "合成来源证据校正，用于验证有效控股来源筛选。",
    value: { ...corrected.ultimateControllers, revision: 1, method: "manual", verification: "verified",
      value: [{ name: "合成瑞士控股方", jurisdictionCode: "CH", kind: "private" }] } });
  installWorkspaceFetch(async () => new Response(JSON.stringify({ ok: true, requestId: "workspace-live-fixture", value: AtlasDatasetSchema.parse(data) })));
  await render();
  await flush(() => button("连接本机服务").click());
  const token = dom.document.querySelector('input[type="password"]')!;
  await flush(() => { Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(token, "synthetic-fixture-token"); token.dispatchEvent(new dom.Event("input", { bubbles: true })); });
  await flush(() => button("连接并读取索引").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 30);
  await flush(() => button("筛选与设置").click());
  const origin = [...dom.document.querySelectorAll<HTMLSelectElement>(".atlas-filters select")].find((node) => node.parentElement?.textContent?.startsWith("控股方国家 / 地区"))!;
  assert.ok([...origin.options].some((option) => option.value === "CH"), "manual controller origin must be selectable even when absent from raw controllers");
  await flush(() => { origin.value = "CH"; origin.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, data.jobs.filter((job) => job.companyId === corrected.id).length);
  const selectedCard = dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!;
  await flush(() => pointerClick(selectedCard, 0));
  const originTerm = [...dom.document.querySelectorAll(".atlas-job-detail dt")].find(node => node.textContent === "控股来源");
  assert.match(originTerm?.nextElementSibling?.textContent ?? "", /瑞士/, "controller origin remains available in the reading detail");
  await flush(() => { origin.value = ""; origin.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 30);
  await flush(() => button("下一页").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 30, "page 2 replaces page 1");
  await render(false); await render(true);
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 30, "the current page stays after leaving");
  await flush(() => button("下一页").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 6);
  assert.equal(dom.document.querySelector<HTMLButtonElement>(".atlas-pager button:last-child")!.disabled, true);
});

function pagedOfficeFixture() {
  const base = createAtlasDemo(), data = structuredClone(base);
  const groups = ["companies", "jobs", "locations", "compensations", "listings", "observations", "snapshots"] as const;
  for (const group of groups) data[group] = [];
  for (let n = 0; n < 3; n++) {
    const renamed = new Map(groups.flatMap(group => base[group].map(entity => [entity.id, `${entity.id}-page${n}`])));
    const copy = JSON.parse(JSON.stringify(base, (_key, value: unknown) => typeof value === "string" && renamed.has(value) ? renamed.get(value) : value)) as AtlasDataset;
    for (const group of groups) (data[group] as unknown[]).push(...copy[group]);
  }
  data.jobs.forEach((job, index) => { job.title.value = `Synthetic office role ${String(index).padStart(2, "0")}`; job.workMode = "on-site"; });
  data.locations.forEach(location => { location.kind = "office"; location.countryCode = "CN"; location.city = "Shanghai"; location.precision = "city"; delete location.coordinates; });
  for (const job of data.jobs) {
    const reference = { ...structuredClone(data.locations.find(location => location.id === job.locationIds[0])!), id: `${job.id}-reference-office` };
    data.locations.push(reference); job.locationIds.push(reference.id);
    const listing = data.listings.find(value => value.id === job.listingIds[0])!; listing.locationIds = [...job.locationIds];
  }
  return AtlasDatasetSchema.parse(data);
}

test("the first pending page keeps loading controls until its cards and totals are available", async () => {
  const data = pagedOfficeFixture();
  installWorkspaceFetch(async () => sourceResponse(data));
  await render(true, false);
  await flush(() => button("连接本机服务").click());
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('input[type="password"]')!, "synthetic-fixture-token"));
  let release: (() => void) | undefined;
  pauseSnapshotQuery = snapshot => snapshot.jobs.length ? new Promise<void>(resolve => { release = resolve; }) : Promise.resolve();
  await act(async () => button("连接并读取索引").click());
  await waitFor(() => Boolean(release), "the first index query");
  const inserted: string[] = [];
  const observer = new dom.MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof dom.HTMLElement) inserted.push(node.className);
      }
    }
  });
  observer.observe(dom.document.querySelector(".atlas-job-list")!, { childList: true });
  try {
    assert.equal(dom.document.querySelector(".atlas-job-list")?.getAttribute("aria-busy"), "true");
    assert.ok(dom.document.querySelector(".atlas-job-list .atlas-results-loading"));
    assert.equal(dom.document.querySelector(".atlas-job-list .atlas-empty, .atlas-pager, .atlas-list-note"), null);
  } finally {
    pauseSnapshotQuery = undefined;
    await act(async () => release!());
  }
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 30, "the populated first page");
  await waitFor(() => inserted.includes("atlas-pager"), "the first pager insertion");
  observer.disconnect();
  const firstRow = inserted.findIndex(name => name.split(" ").includes("atlas-job-card-row"));
  assert.ok(firstRow >= 0 && firstRow < inserted.indexOf("atlas-pager"), "the pager never paints above an empty first batch");
  assert.ok(dom.document.querySelector(".atlas-pager"));
  assert.ok(dom.document.querySelector(".atlas-list-note"));
});

test("background snapshot refresh keeps the current map, selected detail and page readable until the new query is ready", async () => {
  const data = pagedOfficeFixture();
  data.locations.forEach((location, index) => { location.precision = "address"; location.coordinates = { coordinateSystem: "WGS84", latitude: 31 + index / 1000, longitude: 121 }; });
  installWorkspaceFetch(async () => sourceResponse(data));
  await render(true, false); await connectFixture();
  await flush(() => button("来源工具").click());
  await waitFor(() => !!sourcePanelProps, "the source snapshot callback");
  await flush(() => button("下一页").click());
  const card = dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!;
  await flush(() => pointerClick(card, 0));
  const selectedId = mapProps!.selectedJobId;
  const oldBuckets = mapProps!.buckets;
  const list = dom.document.querySelector<HTMLElement>(".atlas-job-list")!;
  list.scrollTop = 97;
  const refreshed = { ...structuredClone(data), revision: data.revision + 1 };
  let release: (() => void) | undefined;
  pauseSnapshotQuery = async snapshot => {
    if (snapshot.revision === refreshed.revision) await new Promise<void>(resolve => { release = resolve; });
  };
  await act(async () => sourcePanelProps!.onSnapshot(refreshed));
  await waitFor(() => !!release, "the pending refreshed query");
  try {
    assert.ok(mapProps!.buckets === oldBuckets, "background commits must not blank the old map");
    assert.equal(mapProps!.selectedJobId, selectedId, "reading a job survives unrelated background commits");
    assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'));
    assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 30);
  } finally {
    pauseSnapshotQuery = undefined;
    await act(async () => release!());
  }
  await flush();
  assert.match(dom.document.querySelector(".atlas-pager")!.textContent!, /第 31–60 条/);
  assert.equal(mapProps!.selectedJobId, selectedId);
  assert.equal(list.scrollTop, 97);
  assert.equal(detailData!.revision, refreshed.revision);
});

test("changing the selected office hides the old list scope while its query is pending", async () => {
  const data = createAtlasDemo();
  data.locations.forEach(location => { location.kind = "office"; location.precision = "address"; });
  installWorkspaceFetch(async () => sourceResponse(data));
  await render(true, false); await connectFixture();
  const oldBuckets = mapProps!.buckets;
  const target = oldBuckets[0]!;
  let release: (() => void) | undefined;
  pauseSnapshotQuery = async () => new Promise<void>(resolve => { release = resolve; });
  await act(async () => mapProps!.onPick!(target));
  await waitFor(() => !!release, "the selected-office query");
  try {
    assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0, "old all-jobs rows are not actionable in the new office scope");
    assert.ok(mapProps!.buckets === oldBuckets, "the map still summarizes the complete base query");
  } finally {
    pauseSnapshotQuery = undefined;
    await act(async () => release!());
  }
  await flush();
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, target.jobCount);
});

test("a selected job pushed off the current page by background additions stays open after a scoped recheck", async () => {
  const data = pagedOfficeFixture();
  installWorkspaceFetch(async () => sourceResponse(data));
  await render(true, false); await connectFixture();
  await flush(() => button("来源工具").click());
  await waitFor(() => !!sourcePanelProps, "the source snapshot callback");
  await flush(() => pointerClick(dom.document.querySelectorAll<HTMLButtonElement>(".atlas-job-card")[29]!, 0));
  const selectedId = mapProps!.selectedJobId;
  const groups = ["companies", "jobs", "locations", "compensations", "listings", "observations", "snapshots"] as const;
  const renamed = new Map(groups.flatMap(group => data[group].map(entity => [entity.id, `aaa-${entity.id}`])));
  const copy = JSON.parse(JSON.stringify(data, (_key, value: unknown) => typeof value === "string" && renamed.has(value) ? renamed.get(value) : value)) as AtlasDataset;
  const refreshed = structuredClone(data); refreshed.revision++;
  for (const group of groups) (refreshed[group] as unknown[]).push(...copy[group]);
  await act(async () => sourcePanelProps!.onSnapshot(AtlasDatasetSchema.parse(refreshed)));
  await flush();
  await waitFor(() => detailData?.revision === refreshed.revision && mapProps?.selectedJobId === selectedId, "the retained selection's new revision");
  assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'));
  assert.ok([...dom.document.querySelectorAll(".atlas-job-card")].every(card => card.getAttribute("aria-pressed") !== "true"), "selection can remain open independently of the visible page");
});
async function saveSecondPageOffice(data: AtlasDataset, mutate?: (saved: AtlasDataset) => void) {
  await render(true, false); await connectFixture();
  await flush(() => button("下一页").click());
  const card = dom.document.querySelectorAll<HTMLButtonElement>(".atlas-job-card")[10]!;
  await flush(() => pointerClick(card, 0)); await flush(() => button("核对办公地址").click());
  await waitFor(() => Boolean(officeProps), "synthetic office panel callback");
  const props = officeProps!, saved = structuredClone(data); saved.revision++;
  const job = saved.jobs.find(value => value.id === props.jobId)!, source = saved.locations.find(value => value.id === props.location.id)!;
  const confirmed = applyOfficeAddressConfirmation(source, { id: "synthetic-page2-office", kind: "confirm", jobId: job.id, listingId: job.listingIds[0]!,
    locationId: source.id, actorScope: "synthetic-owner", at: officeAt, revision: saved.revision, reason: "Synthetic explicit office review", sourceLocation: source, proposal: officeProposal });
  saved.locations[saved.locations.indexOf(source)] = confirmed; mutate?.(saved);
  await act(async () => props.onSnapshot(AtlasDatasetSchema.parse(saved)));
  return { saved, jobId: job.id, locationId: source.id };
}

test("saved second-page office is rechecked outside pagination, remains selected after late city references, and focuses exactly once", async () => {
  const data = pagedOfficeFixture();
  const pending: Array<{ revision: number; resolve: (response: Response) => void }> = [];
  installWorkspaceFetch(async () => sourceResponse(data), async input => input.expectedRevision === data.revision ? sourceResponse(await createMapReferenceFixture(data)) : new Promise(resolve => pending.push({ revision: input.expectedRevision, resolve })));
  const saved = await saveSecondPageOffice(data);
  await waitFor(() => mapProps?.focus?.locationId === saved.locationId, "the saved second-page office focus");
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 30 && detailData?.revision === saved.saved.revision,
    "the new snapshot's current page and coherent detail");
  assert.match(dom.document.querySelector(".atlas-pager")!.textContent!, /第 31–60 条/, "saving an address keeps the current reading page");
  assert.equal(mapProps!.selectedJobId, saved.jobId); assert.equal(mapProps!.focus!.positionBasis, "office-confirmation");
  assert.equal(detailData!.revision, saved.saved.revision); const firstRequest = mapProps!.focus!.requestId;
  await waitFor(() => pending.some(value => value.revision === saved.saved.revision), "the new snapshot's city projection");
  const batch = await createMapReferenceFixture(saved.saved);
  await act(async () => pending.find(value => value.revision === saved.saved.revision)!.resolve(sourceResponse(batch)));
  await flush();
  assert.equal(mapProps!.buckets.some(bucket => bucket.positionBasis === "city-reference"), false, "city estimates are not plotted as job locations");
  await flush(); assert.equal(mapProps!.selectedJobId, saved.jobId); assert.equal(mapProps!.focus!.requestId, firstRequest);
  assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'));
  const recoveredCard = dom.document.querySelectorAll<HTMLButtonElement>(".atlas-job-card")[10]!;
  assert.match(recoveredCard.querySelector(".atlas-job-meta")!.textContent!, /Synthetic Example Road 10, Shanghai/);
});

test("source-disclosed office street is shown directly in the job card", async () => {
  const data = createAtlasDemo(); data.locations[0]!.streetAddress = "Synthetic source street 10";
  installWorkspaceFetch(async () => sourceResponse(data)); await render(true, false); await connectFixture();
  assert.match(jobCard(data.jobs[0]!.title.value).querySelector(".atlas-job-meta")!.textContent!, /Synthetic source street 10/);
});

test("map coverage separates job totals, source addresses, and shared exact coordinates", async () => {
  const data = searchFixture();
  const selected: Array<{ jobId: string; locationId: string }> = [];
  for (const job of data.jobs) {
    const locationId = job.locationIds.find(id => !selected.some(value => value.locationId === id));
    if (!locationId) continue;
    const location = data.locations.find(value => value.id === locationId)!;
    if (location.kind === "remote-region") continue;
    selected.push({ jobId: job.id, locationId });
    if (selected.length === 2) break;
  }
  assert.equal(selected.length, 2);
  for (const { jobId, locationId } of selected) {
    const job = data.jobs.find(value => value.id === jobId)!;
    const location = data.locations.find(value => value.id === locationId)!;
    job.workMode = "on-site";
    Object.assign(location, { kind: "office", countryCode: "CN", city: "Shanghai", streetAddress: `Synthetic source address ${locationId}`,
      precision: "address", coordinates: { coordinateSystem: "WGS84", latitude: 31.23, longitude: 121.47 } });
  }
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  assert.equal(mapProps!.buckets.length, 2);
  assert.equal(new Set(mapProps!.buckets.map(bucket => `${bucket.longitude},${bucket.latitude}`)).size, 1);
  assert.match(dom.document.querySelector('[aria-label="地图坐标统计"]')!.textContent!, /1 个办公坐标 · 2 个地点 · 覆盖 2 岗/);
  assert.match(dom.document.querySelector('[aria-label="岗位上图范围"]')!.textContent!, /办公点\s*2/);
  assert.match(dom.document.querySelector(".atlas-precision")!.textContent!, /2 \/ 22 岗已定位.*无办公坐标20.*地址级.*街道级.*楼宇级/);
  assert.match(dom.document.querySelector('[aria-label="地图地址覆盖"]')!.textContent!, /20 个岗位缺少办公坐标/);
  assert.equal(dom.document.querySelector('.atlas-map-empty-overlay'), null);
  const grade = dom.document.querySelector<HTMLButtonElement>('.atlas-precision button:has([data-grade="address"])')!;
  await flush(() => grade.click());
  assert.equal(dom.document.querySelectorAll('.atlas-job-card').length, 2);
  await flush(() => grade.click());
  assert.equal(dom.document.querySelectorAll('.atlas-job-card').length, 22);
});

test("a saved job which no longer matches the active filters is never recovered", async () => {
  const data = pagedOfficeFixture(); installWorkspaceFetch(async () => sourceResponse(data));
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Synthetic office role"));
  const saved = await saveSecondPageOffice(data, snapshot => { snapshot.jobs.find(job => job.id === officeProps!.jobId)!.title.value = "No longer matches"; snapshot.jobs.find(job => job.id === officeProps!.jobId)!.description = "Unrelated"; });
  await flush(); assert.equal(mapProps!.focus, undefined); assert.notEqual(mapProps!.selectedJobId, saved.jobId);
  assert.equal(dom.document.querySelector('[aria-label="地图岗位详情"]'), null);
});

for (const action of ["filter", "identity", "inactive", "different-job", "close"] as const) test(`late saved office query is cancelled after ${action}`, async () => {
  const data = pagedOfficeFixture(); installWorkspaceFetch(async () => sourceResponse(data));
  let signal: AbortSignal | undefined, release: (() => void) | undefined;
  pauseRecovery = async value => { signal = value; await new Promise<void>(resolve => { release = resolve; }); };
  const saved = await saveSecondPageOffice(data);
  await waitFor(() => Boolean(release), "independent office query to start");
  if (action === "filter") await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "No match anywhere"));
  if (action === "identity") { await flush(() => button("连接本机服务").click()); await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('input[type="password"]')!, "different-synthetic-token")); }
  if (action === "inactive") await render(false, false);
  if (action === "different-job") { await flush(); await flush(() => pointerClick(dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!, 0)); }
  if (action === "close") {
    // Explicitly opening and closing another card cancels the pending focus,
    // independently of the reading pane retained across background revisions.
    await flush(); await flush(() => pointerClick(dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!, 0));
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭岗位详情"]')!.click());
  }
  assert.equal(signal!.aborted, true);
  const selectionBeforeRelease = mapProps?.selectedJobId;
  await act(async () => release!()); await flush();
  if (action === "inactive") assert.equal(mapProps?.selectedJobId, selectionBeforeRelease, "an inactive pane retains its old selection without accepting a late recovery");
  else assert.notEqual(mapProps?.selectedJobId, saved.jobId);
  assert.notEqual(mapProps?.focus?.locationId, saved.locationId);
});

for (const kind of ["remote", "unknown"] as const) test(`${kind} location facts cannot become an office focus or office choice`, async () => {
  const data = createAtlasDemo(), job = data.jobs[0]!, location = data.locations.find(value => value.id === job.locationIds[0])!;
  job.workMode = kind === "remote" ? "remote" : "on-site";
  location.kind = kind === "unknown" ? "unknown" : "office"; location.precision = "address";
  location.coordinates = { latitude: 31, longitude: 121, coordinateSystem: "WGS84" };
  installWorkspaceFetch(async () => sourceResponse(data)); await render(true, false); await connectFixture();
  await flush(() => pointerDoubleClick(jobCard(job.title.value)));
  assert.equal(mapProps!.focus, undefined); assert.equal(dom.document.querySelector('[aria-label="选择要定位的工作地点"]'), null);
  assert.match(dom.document.querySelector('[aria-label="城市定位候选"]')!.textContent!, /不能将远程资格或未知地点标成办公地址/);
  assert.equal(dom.document.querySelector(".atlas-office-context, .atlas-job-detail .atlas-living-env-card"), null);
});


test("default view shows only saved real-source records with separate source/publication badges and never changes the private library", async () => {
  const published = createOpportunity({ company: "合成测试雇主", title: "本地来源测试岗", description: "合成测试正文", sourcePlatform: "51JOB", sourceUrl: "https://jobs.51job.com/shanghai/123456789.html", sourcePublishedAt: "2025-01-01T10:00:00+08:00", collectedAt: "2026-10-18T00:00:00Z" });
  const unknown = createOpportunity({ company: "合成测试雇主", title: "未知发布时间测试岗", description: "合成测试正文", sourcePlatform: "BOSS直聘", sourceUrl: "https://www.zhipin.com/job_detail/synthetic.html", collectedAt: "2026-10-18T00:00:00Z" });
  published.application.notes = "private fixture must stay in old library";
  const raw = JSON.stringify({ schemaVersion: 1, revision: 8, updatedAt: "2026-10-18T00:00:00Z", jobs: [published, unknown] });
  dom.localStorage.setItem(OPPORTUNITY_STORAGE_KEY, raw);
  await render(true, false);
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 2, "real-source projection");
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位数据视图"]')!.value, "local");
  const cards = [...dom.document.querySelectorAll(".atlas-job-card")];
  const old = cards.find((card) => card.textContent!.includes("本地来源测试岗"))!;
  assert.ok(old.querySelector('[data-publication-status="older"]')!.textContent!.includes("2025-01-01"));
  const noDate = cards.find((card) => card.textContent!.includes("未知发布时间测试岗"))!;
  assert.equal(noDate.querySelector('[data-publication-status="unknown"]')!.textContent, "发布时间未知");
  assert.notEqual(old.querySelector(".job-source-badge")!.getAttribute("style"), noDate.querySelector(".job-source-badge")!.getAttribute("style"));
  assert.equal(mapProps!.buckets.length, 0, "raw city labels cannot acquire invented coordinates");
  assert.equal(dom.localStorage.getItem(OPPORTUNITY_STORAGE_KEY), raw);
  assert.ok(!dom.document.querySelector(".atlas-workspace")!.textContent!.includes(published.application.notes));
});


test("leaving demo mode hides all synthetic results before the real-source query completes", async () => {
  await render();
  await flush(() => dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!.click());
  const dataView = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位数据视图"]')!;
  await act(async () => { dataView.value = "local"; dataView.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0);
  assert.equal(dom.document.querySelector('[aria-label="地图岗位详情"]'), null);
  assert.equal(mapProps!.buckets.length, 0);
});

function confirmedAreaFixture(confirmed: boolean): AtlasDataset {
  const data = createAtlasDemo(), job = data.jobs[0]!, location = data.locations[0]!;
  data.revision = confirmed ? 25 : 26;
  data.jobs = [job]; data.companies = data.companies.filter(company => company.id === job.companyId);
  data.locations = [{ id: location.id, raw: "上海-浦东新区（合成来源）", kind: "unknown", precision: "unknown", verification: "unverified", evidence: location.evidence,
    ...(confirmed ? { countryCode: "CN", regionId: "CN-SH", region: "上海市", city: "上海市", district: "浦东新区", precision: "city" as const,
      userResolution: { decisionId: "synthetic-active-area", method: "explicit-user-confirmation" as const, at: "2026-10-19T12:00:00.000Z", originalLocationId: location.id,
        basis: { kind: "china-catalog" as const, datasetId: "synthetic-region-catalog", version: "2023", provinceCode: "31", cityCode: "3101", districtCode: "310115" } } } : {}) }];
  data.compensations = data.compensations.filter(compensation => job.compensationIds.includes(compensation.id));
  data.listings = data.listings.filter(listing => job.listingIds.includes(listing.id));
  data.observations = data.observations.filter(observation => data.listings.some(listing => listing.id === observation.listingId));
  data.snapshots = data.snapshots.filter(snapshot => data.listings.some(listing => listing.id === snapshot.listingId));
  return AtlasDatasetSchema.parse(data);
}

async function selectConfirmedDomesticCard() {
  await render(true, false); await connectFixture(); await flush(() => changeMarket("domestic"));
  const province = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作省份"]')!;
  const city = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作城市"]')!;
  const district = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作区县"]')!;
  await flush(() => { province.value = "31"; province.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => { city.value = "3101"; city.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => { district.value = "310115"; district.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  await flush(() => pointerClick(dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!, 0));
  const detail = dom.document.querySelector('[aria-label="地图岗位详情"]'); assert.ok(detail);
  assert.match(detail.textContent!, /本机记录的行政范围.*浦东新区/);
  assert.equal(mapProps!.buckets.length, 0, "a confirmed administrative area still has no office point");
}

test("refreshing a live index after area revocation removes the domestic result and closes its cached detail", async () => {
  let revoked = false, reads = 0;
  installWorkspaceFetch(async (url: RequestInfo | URL) => {
    assert.equal(new URL(String(url)).pathname, "/api/v1/dataset/export"); reads++;
    return sourceResponse(confirmedAreaFixture(!revoked));
  });
  await selectConfirmedDomesticCard(); revoked = true;
  await flush(() => button("重新读取索引").click());
  assert.equal(reads, 2); assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0);
  assert.match(resultsHeading(), /0/); assert.match(dom.document.querySelector(".atlas-data-banner")!.textContent!, /索引版本 26/);
  assert.equal(dom.document.querySelector('[aria-label="地图岗位详情"]'), null);
  assert.equal(mapProps!.selectedJobId, ""); assert.equal(mapProps!.focus, undefined);
});

test("revoking the selected area closes a now-excluded domestic detail and retains the saved outcome outside the pane", async () => {
  let revoked = false; const writes: Array<{ body: Record<string, unknown>; key: string | null }> = [];
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(confirmedAreaFixture(!revoked));
    assert.equal(path, "/api/v1/locations/confirmations/revoke");
    writes.push({ body: JSON.parse(String(init!.body)), key: new Headers(init?.headers).get("Idempotency-Key") }); revoked = true;
    const data = confirmedAreaFixture(false);
    return sourceResponse({ ok: true, revision: 26, jobId: data.jobs[0]!.id, locationId: data.locations[0]!.id,
      decisionId: "synthetic-area-revocation", location: data.locations[0] });
  });
  await selectConfirmedDomesticCard();
  await flush(() => button("核对并保存地区").click());
  await waitFor(() => Boolean(dom.document.querySelector('[aria-label="地区核对说明"]')), "the lazy area confirmation panel");
  await act(async () => {
    const reason = dom.document.querySelector('[aria-label="地区核对说明"]')!;
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(reason, "合成原文无法确认国家，撤销本人地区选择。");
    reason.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  await act(async () => dom.document.querySelector<HTMLInputElement>('.atlas-location-revoke input[type="checkbox"]')!.click());
  await flush(() => button("撤销当前地区确认").click());
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 0, "the revoked source to leave domestic search");
  assert.equal(writes.length, 1); assert.deepEqual(writes[0]!.body, { jobId: "demo-0", locationId: "demo-0-location", decisionId: "synthetic-active-area", expectedRevision: 25,
    reason: "合成原文无法确认国家，撤销本人地区选择。", reviewed: true });
  assert.match(writes[0]!.key!, /^location-revoke-/); assert.match(resultsHeading(), /0/);
  assert.equal(Boolean(dom.document.querySelector('[aria-label="地图岗位详情"]')), false, "cached selectedCard must not retain the revoked confirmation after its current query excludes the job");
  assert.equal(dom.document.querySelector('.atlas-job-card[aria-expanded="true"]'), null); assert.equal(mapProps!.selectedJobId, "");
  assert.match(dom.document.querySelector(".atlas-search-notice")!.textContent!, /已读取地区记录.*索引版本 26/);
  await flush(() => changeMarket("global"));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1, "the real source record still exists globally");
  await flush(() => pointerClick(dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!, 0));
  const freshDetail = dom.document.querySelector('[aria-label="地图岗位详情"]'); assert.ok(freshDetail);
  assert.doesNotMatch(freshDetail.textContent!, /本机记录的行政范围/); assert.equal(detailData!.revision, 26);
});

test("background enrichment publishes its newer snapshot without manual actions or blocking search", async () => {
  let data = searchFixture();
  let reads = 0;
  backgroundStatusReply = () => { reads++; return sourceResponse({ revision: data.revision, pending: 1, running: 0, completed: 0, failed: 0 }); };
  installWorkspaceFetch(async () => sourceResponse(data));
  await render(true, false); await connectFixture();
  assert.ok(reads > 0, "connecting must automatically discover background work");
  assert.ok(dom.document.querySelector('[data-workbench-pane="jobs"] .atlas-job-list .atlas-background-enrichment'));
  assert.equal(dom.document.querySelector(".atlas-list-status .atlas-background-enrichment"), null);
  await flush(() => pointerClick(jobCard(data.jobs[0]!.title.value), 0));
  const selectedJobId = mapProps!.selectedJobId;
  assert.equal(dom.document.querySelector<HTMLButtonElement>('.atlas-searchbar .atlas-source-search')?.disabled, false,
    "pending enrichment must not borrow the foreground search busy state");
  data = { ...structuredClone(data), revision: data.revision + 1 };
  await waitFor(() => detailData?.revision === data.revision, "automatic background snapshot publication");
  assert.equal(mapProps!.selectedJobId, selectedJobId);
  assert.equal(dom.document.querySelector<HTMLButtonElement>('.atlas-searchbar .atlas-source-search')?.disabled, false);
});

test("same-identity reconnect cannot roll back a newer background snapshot", async () => {
  const initial = { ...searchFixture(), revision: 10 };
  const stale = structuredClone(initial); stale.revision = 11;
  stale.jobs[0]!.title.value = "C# 合成旧版重连岗位";
  stale.jobs[0]!.description = stale.jobs[0]!.title.value;
  const fresh = structuredClone(initial); fresh.revision = 12;
  fresh.jobs[0]!.title.value = "C# 合成后台新版岗位";
  fresh.jobs[0]!.description = fresh.jobs[0]!.title.value;
  let statusRevision = initial.revision, exports = 0;
  let releaseReconnect: ((response: Response) => void) | undefined;
  backgroundStatusReply = () => sourceResponse({ revision: statusRevision, pending: 1, running: 0, completed: 0, failed: 0 });
  installWorkspaceFetch(async (url: RequestInfo | URL) => {
    assert.equal(new URL(String(url)).pathname, "/api/v1/dataset/export");
    exports++;
    if (exports === 1) return sourceResponse(initial);
    if (exports === 2) return new Promise<Response>(resolve => { releaseReconnect = resolve; });
    return sourceResponse(fresh);
  });
  await render(true, false); await connectFixture();
  await flush(() => pointerClick(jobCard(initial.jobs[0]!.title.value), 0));
  assert.equal(detailData?.revision, 10);
  // Keep the same endpoint/token: the manual read starts before the worker's
  // newer status, but its response deliberately completes after that update.
  await act(async () => button("重新读取索引").click());
  await waitFor(() => Boolean(releaseReconnect), "the slow same-identity reconnect export");
  try {
    statusRevision = 12;
    await waitFor(() => detailData?.revision === 12, "background revision 12 to publish while reconnect revision 11 is pending");
    assert.ok(jobCard(fresh.jobs[0]!.title.value));
    assert.equal(exports, 3, "initial read, held reconnect and one newer background export");
    await flush(() => releaseReconnect!(sourceResponse(stale)));
    assert.match(dom.document.querySelector(".atlas-data-banner")!.textContent!, /索引版本 12/);
    assert.equal([...dom.document.querySelectorAll(".atlas-job-card")].some(card => card.textContent?.includes(stale.jobs[0]!.title.value)), false);
    await flush(() => pointerClick(jobCard(fresh.jobs[0]!.title.value), 0));
    assert.equal(detailData?.revision, 12, "the final job detail receives the newer dataset, not just a retained counter label");
  } finally {
    releaseReconnect?.(sourceResponse(stale));
  }
});

test("source region alignment remains automatic when the current filters hide every saved job", async () => {
  let statusReads = 0;
  backgroundStatusReply = () => { statusReads++; return sourceResponse({ revision: 0, pending: 1, running: 0, completed: 0, failed: 0 }); };
  installWorkspaceFetch(async () => sourceResponse(searchFixture()));
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "没有匹配的合成技能"));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0);
  assert.ok(statusReads > 0, "background region alignment must not require a matching job to already exist");
  assert.equal([...dom.document.querySelectorAll("button")].some(node => node.textContent?.includes("按来源对齐地区与企业性质")), false,
    "the foreground manual enrichment gate is replaced by automatic tasks");
  assert.equal(button("补全当前页办公地点").disabled, true,
    "the empty current page must not start an unscoped office lookup");
});

test("main search without a connection opens connection settings and never sends a source or snapshot request", async () => {
  const fetcher = installWorkspaceFetch(async () => { throw new Error("An unconnected search must never request a service"); });
  await render(true, false);
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "C#"));
  await openCollection(); await flush(() => button("连接岗位索引").click());
  assert.equal(fetcher.mock.calls.length, 0);
  assert.equal(dom.document.querySelector(".atlas-settings h2")!.textContent, "连接你的本机岗位索引");
  assert.equal(dom.document.querySelector('#atlas-collection-channel'), null);
  assert.equal(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!.value, "C#");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0);
});

test("Enter, keyword chips and cancelled collection only filter the index; acquisition needs explicit confirmation", async () => {
  const fetcher = installWorkspaceFetch(async () => { throw new Error("Local filtering cannot call a source"); });
  await render(true, false);
  const input = dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!;
  await flush(() => changeInput(input, "C#"));
  await flush(() => input.closest("form")!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(fetcher.mock.calls.length, 0);
  await openCollection();
  assert.equal(dom.document.querySelector("dialog")?.getAttribute("aria-modal"), "true");
  assert.match(dom.document.querySelector(".atlas-collection-scope")!.textContent!, /C#.*地区.*来源/s);
  assert.equal(dom.document.querySelector(".atlas-collection-budgets"), null, "an unconnected index must not show collection budgets");
  assert.equal(dom.document.querySelectorAll(".atlas-collection-actions [data-primary=true]").length, 1);
  assert.equal(fetcher.mock.calls.length, 0);
  await flush(() => button("暂不采集").click());
  assert.equal(dom.document.querySelector("dialog"), null);
  assert.equal(fetcher.mock.calls.length, 0);
  assert.equal(input.value, "C#");
});

test("AI penetration counts follow Shanghai and overseas filters and include matching jobs without coordinates", async () => {
  const data = createAtlasDemo();
  data.jobs.forEach(job => { job.title.value = "合成人力资源岗位"; job.description = "负责合成招聘流程与人力资源事务。"; });
  const implicitIndexes = [0, 1, 3, 16, 17];
  for (const index of implicitIndexes) {
    data.jobs[index]!.title.value = `合成软件工程师 ${index}`;
    data.jobs[index]!.description = "任职要求：熟练掌握 C# 和 ASP.NET Core，开发企业业务系统。";
  }
  data.jobs[2]!.title.value = "C# 合成标题直接命中岗位";
  data.jobs[2]!.description = "任职要求：熟练掌握 C#。";
  for (const index of [0, 1, 2]) {
    Object.assign(data.locations[index]!, { countryCode: "CN", regionId: "CN-SH", city: "上海", raw: "上海（合成地点）" });
  }
  Object.assign(data.locations[3]!, { countryCode: "CN", regionId: "CN-BJ", city: "北京", raw: "北京（合成地点）" });
  for (const index of [1, 17]) {
    delete data.locations[index]!.coordinates;
    data.locations[index]!.precision = "unknown";
  }
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "C#"));
  const penetrationCount = () => Number(dom.document.querySelector(".atlas-ai-banner-headline strong")?.textContent ?? 0);
  await waitFor(() => penetrationCount() === 5, "all five synthetic implicit matches in the global scope");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 6, "title matches remain distinct from implicit JD matches");

  await flush(() => changeMarket("domestic"));
  const province = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作省份"]')!;
  await flush(() => { province.value = "31"; province.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await waitFor(() => penetrationCount() === 2, "only Shanghai implicit matches, including its unlocated job");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 3);
  assert.match(dom.document.querySelector(".atlas-ai-banner-headline")!.textContent!, /当前筛选内.*2/);
  await flush(() => button("仅看关键词规则命中 (2)").click());
  assert.equal(mapProps!.buckets.some(bucket => bucket.jobIds.includes(data.jobs[2]!.id)), false,
    "the title-only match is excluded from the map as well as the list");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 2);
  assert.ok(jobCard("合成软件工程师 1"), "Shanghai's unlocated match must remain in the AI-filtered list");

  await flush(() => button("恢复全部岗位").click());
  await flush(() => changeMarket("global"));
  const country = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!;
  await flush(() => { country.value = "US"; country.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await waitFor(() => penetrationCount() === 2, "only the two US implicit matches");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 2);
  assert.ok(jobCard("合成软件工程师 16")); assert.ok(jobCard("合成软件工程师 17"));

  const city = dom.document.querySelector<HTMLInputElement>('[aria-label="工作城市或地区关键词"]')!;
  await flush(() => changeInput(city, "纽约"));
  await waitFor(() => penetrationCount() === 1, "the unlocated New York job in the current overseas scope");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  assert.ok(jobCard("合成软件工程师 17"));
  assert.equal(mapProps!.buckets.length, 0, "absence of an office point must not remove a matching job from the count");
  await flush(() => changeInput(city, "没有匹配的合成城市"));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0);
  assert.equal(dom.document.querySelector(".atlas-ai-penetration-banner"), null, "an empty geographic scope must not show the whole-library AI count");
});

for (const savedState of ["running", "cancelled", "needs-attention"] as const) test(`${savedState === "running" ? "reconnecting automatically" : "explicit continuation"} restores saved filters and only harvests unfinished providers (${savedState})`, async () => {
  const data = searchFixture();
  const providers = ["liepin", "51job", "boss", "linkedin"] as const;
  const platform = { liepin: "猎聘", "51job": "51JOB", boss: "BOSS直聘", linkedin: "LinkedIn" } as const;
  const urls = { liepin: "https://www.liepin.com/zhaopin/?key=Rust", "51job": "https://we.51job.com/pc/search", boss: "https://www.zhipin.com/web/geek/job", linkedin: "https://www.linkedin.com/jobs/search/" };
  const empty = (provider: typeof providers[number]) => ({ provider, platform: platform[provider], pageUrl: urls[provider],
    status: "empty" as const, cards: [], rawCardCount: 0, warnings: [],
    coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 1, cardLimit: 500, stopReason: "exhausted" as const, partial: false } });
  recoveryFixture = checkpointFixture({ keyword: "Rust", region: "上海市", depth: "quick", maxPages: 5,
    chinaSelection: { provinceCode: "31" }, view: { mode: "domestic", country: "CN", region: "", regionText: "" } });
  recoveryFixture.saved.run.queryTerms = ["Rust"];
  recoveryFixture.saved.run.state = savedState;
  recoveryFixture.saved.run.providers = [...providers];
  recoveryFixture.saved.providers = [{ term: "Rust", capturedAt: "2026-10-28T00:00:00.000Z", result: empty("liepin") }];
  const runId = recoveryFixture.saved.run.id;
  let captures = 0;
  installWorkspaceFetch(async (request, init) => {
    const path = new URL(String(request), dom.location.href).pathname;
    if (path === "/api/jd/search-session") {
      const body = JSON.parse(String(init?.body)); captures++;
      assert.equal(body.action, "live-batch-search-stream");
      assert.equal(body.input.keyword, "Rust");
      assert.equal(body.input.regionId, "上海市");
      assert.deepEqual(body.input.providers, ["51job", "boss", "linkedin"]);
      const events = [
        ...(["51job", "boss", "linkedin"] as const).map(provider => ({ type: "provider-result", result: empty(provider) })),
        { type: "complete", capturedAt: "2026-10-28T00:01:00.000Z", providers: ["51job", "boss", "linkedin"] },
      ];
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
    }
    assert.equal(path, "/api/v1/dataset/export"); return sourceResponse(data);
  });
  await render(true, false); await connectFixture();
  if (savedState !== "running") {
    assert.equal(captures, 0, "stopped or failed work cannot silently restart after refresh");
    await waitFor(() => Boolean(dom.document.querySelector(".atlas-harvest-progress")?.textContent?.includes("可继续上次采集")), "retained checkpoint shown before a new search");
    assert.ok(button("后台核对并继续").closest(".atlas-workbench-pane:not([hidden])"));
    await act(async () => button("后台核对并继续").click());
  }
  await waitFor(() => recoveryFixture?.saved.run.state === "completed", "the recovered bounded run to finish without a manual search");
  assert.equal(captures, 1);
  assert.equal(recoveryFixture.saved.run.id, runId);
  assert.equal(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!.value, "Rust");
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="工作省份"]')!.value, "31");
  assert.equal(dom.document.querySelector<HTMLButtonElement>('.atlas-searchbar .atlas-source-search')!.disabled, false);
  await act(async () => root!.unmount()); root = undefined;
  await render(true, false);
  assert.equal(captures, 1, "a subsequent page reload does not restart an already settled run");
});

for (const change of ["country", "market mode"] as const) test(`a live harvest receipt is not reused after the ${change} changes`, async () => {
  const data = createAtlasDemo();
  const pageUrl = "https://www.liepin.com/zhaopin/?key=Rust";
  const url = "https://www.liepin.com/job/123456789.shtml";
  const title = "Synthetic live Rust role";
  const company = "Synthetic live employer";
  let captures = 0;
  installWorkspaceFetch(async (request, init) => {
    const path = new URL(String(request), dom.location.href).pathname;
    if (path === "/api/jd/search-session") {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.action, "live-batch-search-stream");
      captures++;
      const result = {
        provider: "liepin", platform: "猎聘", pageUrl, status: "ready", rawCardCount: 1, warnings: [],
        cards: [{ platform: "猎聘", url, title, company, locationText: "United States", cardText: `${title} ${company} United States`,
          evidence: { pageUrl, cardSelector: ".synthetic-card", fields: [
            { field: "url", selector: "a", text: url }, { field: "title", selector: ".title", text: title },
            { field: "company", selector: ".company", text: company },
          ] } }],
        coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500,
          stopReason: "exhausted", partial: false },
      };
      const streamEvents = [
        { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
        { type: "provider-start", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
        { type: "provider-progress", provider: "liepin", platform: "猎聘", pagesVisited: 1, scrollSteps: 0, cardsCaptured: 1, pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
        { type: "provider-result", result },
        { type: "complete", capturedAt: "2026-10-26T00:00:00.000Z", providers: ["liepin"] },
      ];
      return new Response(streamEvents.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    }
    if (path === "/api/v1/jobs/reviewed-cards/preview") {
      // A live receipt remains visible even when this isolated fixture declines
      // local indexing. No source/job repository is accessed by this UI test.
      return Response.json({ ok: false, requestId: "synthetic-import-declined",
        error: { code: "invalid-input", message: "Synthetic fixture does not import cards." } }, { status: 422 });
    }
    assert.equal(path, "/api/v1/dataset/export");
    return sourceResponse(data);
  }, undefined, "ready");
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Rust"));
  const country = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!;
  await flush(() => { country.value = "US"; country.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => button("全网重新抓取").click());
  await flush(() => button("暂不采集").click());
  assert.equal(captures, 0, "cancelling does not fetch or persist platform cards");
  await flush(() => button("全网重新抓取").click());
  assert.equal(dom.document.querySelector<HTMLSelectElement>("#atlas-collection-channel")!.value, "platforms");
  assert.equal(captures, 0, "the platform shortcut only previews the scope");
  await flush(() => button("确认开始采集").click());
  assert.equal(captures, 1);
  assert.match(dom.document.querySelector(".atlas-results-heading h2")!.textContent!, /原站实时岗位.*1/);
  assert.equal(dom.document.querySelector('.atlas-results [aria-controls="atlas-quick-filters"]'), null,
    "live-only receipts should not offer an index-only filter panel");
  assert.match(dom.document.querySelector(".atlas-live-harvest-card h4")!.textContent!, /Synthetic live Rust role/);
  assert.match(dom.document.querySelector(".atlas-harvest-progress")!.textContent!, /本轮采集未完成/,
    "the workspace should surface the reviewed-card import failure in its real progress panel");
  assert.equal(dom.document.querySelector(".atlas-live-harvest-progress-bar"), null,
    "stage number divided by stage count is not a measured collection percentage");

  if (change === "country") {
    await flush(() => { country.value = "DE"; country.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  } else {
    await flush(() => changeMarket("domestic"));
  }
  assert.equal(captures, 1, "changing scope does not silently launch another external search");
  assert.equal(Boolean(dom.document.querySelector(".atlas-live-harvest-results")), false,
    "a live receipt from the previous country or market must not be presented under the new search scope");
});

test("a full page budget keeps limited coverage visible without claiming a platform failure or offering the same recovery", async () => {
  installWorkspaceFetch(async (request, init) => {
    if (new URL(String(request), dom.location.href).pathname !== "/api/jd/search-session") return sourceResponse(createAtlasDemo());
    const providers = JSON.parse(String(init?.body)).input.providers as string[];
    const names: Record<string, string> = { liepin: "猎聘", boss: "BOSS直聘", "51job": "51JOB", linkedin: "LinkedIn" };
    const events = providers.map(provider => ({ type: "provider-result", result: {
      provider, platform: names[provider], pageUrl: "https://example.invalid/synthetic", status: "empty", cards: [], rawCardCount: 0, warnings: [],
      coverage: { pagesVisited: 1, pageLimit: 1, scrollLimit: 0, scrollSteps: 0, cardLimit: 50,
        stopReason: provider === "linkedin" ? "page_limit" : "exhausted", partial: provider === "linkedin" },
    }}));
    return new Response([...events, { type: "complete", providers, capturedAt: "2026-10-28T00:00:00Z" }]
      .map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
  }, undefined, "ready");
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Rust"));
  await flush(() => button("全网重新抓取").click());
  await flush(() => button("确认开始采集").click());
  const progress = dom.document.querySelector(".atlas-harvest-progress")!.textContent!;
  assert.match(progress, /本轮仅覆盖部分来源/);
  assert.doesNotMatch(progress, /本轮采集未完成|后台核对并继续|平台未返回具体原因/);
  assert.match(progress, /达到本轮页数上限/);
  const list = dom.document.querySelector(".atlas-live-harvest-results")!.textContent!;
  assert.doesNotMatch(list, /需关注|请按来源处理/);
  assert.match(list, /已达读取上限/);
});

test("cold-start recovery checks keep the scope open until the confirmed platform run can start", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  mock.method(recoveryJournal, "findResumable", async () => { await pending; return undefined; });
  const data = createAtlasDemo();
  let requests = 0;
  installWorkspaceFetch(async (request) => {
    if (new URL(String(request), dom.location.href).pathname === "/api/jd/search-session") {
      requests++;
      return new Response("", { status: 503 });
    }
    return sourceResponse(data);
  }, undefined, "ready");
  try {
    await render(true, false); await connectFixture();
    await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Rust"));
    await flush(() => button("全网重新抓取").click());
    assert.ok(button("确认开始采集").disabled);
    assert.match(dom.document.querySelector("dialog[open]")!.textContent!, /正在检查上次采集进度/);
    assert.equal(requests, 0);
    finish();
    await waitFor(() => !button("确认开始采集").disabled, "cold-start recovery read");
    assert.equal(requests, 0, "checking a checkpoint cannot consume the confirmation");
    await flush(() => button("确认开始采集").click());
    assert.equal(requests, 1);
    assert.doesNotMatch(dom.document.body.textContent!, /本轮采集尚未结束/);
  } finally { finish(); }
});

async function renderFailedSourceHarvest(failSecondStream = false) {
  const data = createAtlasDemo();
  let captures = 0;
  const requests: string[][] = [];
  installWorkspaceFetch(async (request, init) => {
    const path = new URL(String(request), dom.location.href).pathname;
    if (path === "/api/jd/search-session") {
      assert.equal(JSON.parse(String(init?.body)).action, "live-batch-search-stream");
      requests.push(JSON.parse(String(init?.body)).input.providers);
      captures++;
      if (failSecondStream && captures === 2) throw new Error("Synthetic stream disconnected before headers");
      const result = {
        provider: "liepin", platform: "猎聘", pageUrl: "https://www.liepin.com/zhaopin/?key=Rust",
        status: "unknown_layout", cards: [], rawCardCount: 0, warnings: [], error: "Synthetic source list was not recognized",
        coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: "error", partial: true },
      };
      const events = [
        { type: "provider-result", result },
        { type: "complete", capturedAt: "2026-10-28T00:00:00.000Z", providers: ["liepin"] },
      ];
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
    }
    assert.equal(path, "/api/v1/dataset/export");
    return sourceResponse(data);
  }, undefined, "ready");
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Rust"));
  const country = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!;
  await flush(() => { country.value = "US"; country.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => button("全网重新抓取").click());
  assert.equal(captures, 0, "the platform shortcut only previews the scope");
  await flush(() => button("确认开始采集").click());
  assert.equal(captures, 1);
  assert.match(dom.document.querySelector(".atlas-harvest-progress")!.textContent!, /本轮采集未完成/);
  return { country, captures: () => captures, requests };
}

test("changing the index identity removes the previous connection's collection results and diagnostic state", async () => {
  const fixture = await renderFailedSourceHarvest();
  assert.match(dom.document.body.textContent!, /Synthetic source list was not recognized/);
  await flush(() => button("连接本机服务").click());
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('input[type="password"]')!, "synthetic-second-token"));
  assert.equal(dom.document.querySelector(".atlas-live-harvest-results"), null);
  assert.doesNotMatch(dom.document.body.textContent!, /Synthetic source list was not recognized|本轮采集未完成/);
  await flush(() => button("连接并读取索引").click());
  assert.doesNotMatch(dom.document.body.textContent!, /Synthetic source list was not recognized|本轮采集未完成/);
  assert.equal(fixture.captures(), 1);
});

test("a connected demo first switches to the live index and checks recovery before a platform run", async () => {
  const fixture = await renderFailedSourceHarvest();
  const dataMode = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位数据视图"]')!;
  await flush(() => { dataMode.value = "demo"; dataMode.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Rust"));
  await openCollection();
  assert.doesNotMatch(dom.document.querySelector("dialog[open]")!.textContent!, /确认开始采集/);
  await flush(() => button("切换到本机采集索引").click());
  await waitFor(() => !button("确认开始采集").disabled, "ready to run from the live index");
  assert.equal(fixture.captures(), 1);
  assert.match(dom.document.querySelector(".atlas-collection-scope")!.textContent!, /Rust/);
  await flush(() => button("确认开始采集").click());
  assert.equal(fixture.captures(), 2);
  assert.doesNotMatch(dom.document.body.textContent!, /尚未连接可保存采集断点/);
});

test("an empty live index scope settles without waiting on queries against the entire historical index", async () => {
  let emptyQueries = 0;
  pauseSnapshotQuery = async (_data, _signal, query) => {
    if (query.jobIds?.length === 0) emptyQueries++;
  };
  await renderFailedSourceHarvest();
  assert.equal(emptyQueries, 0);
  assert.match(dom.document.querySelector('[aria-label="本轮与地图关联口径"]')!.textContent!, /本轮尚无已关联的地图岗位/);
  assert.equal(dom.document.querySelector(".atlas-query-progress-slot svg"), null);
  assert.deepEqual(mapProps?.buckets, []);
  await flush(() => button("查看索引").click());
  assert.equal(dom.document.querySelector('[aria-label="本轮与地图关联口径"]'), null);
});

test("retrying a single failed provider waits for confirmation and never broadens the next refresh", async () => {
  const fixture = await renderFailedSourceHarvest();
  assert.equal(dom.document.querySelector(".atlas-results-heading .animate-spin"), null);
  assert.doesNotMatch(dom.document.querySelector('[aria-label="本轮与地图关联口径"]')!.textContent!, /同步中/);
  const retry = dom.document.querySelector<HTMLButtonElement>('[aria-label="仅重试 猎聘"]');
  assert.ok(retry && !retry.disabled);
  await flush(() => retry.click());
  assert.equal(fixture.captures(), 1);
  assert.equal(dom.document.querySelector("#atlas-collection-channel"), null, "single-provider confirmation has no way to widen its scope");
  assert.match(dom.document.querySelector(".atlas-collection-scope")!.textContent!, /猎聘/);
  assert.doesNotMatch(dom.document.querySelector(".atlas-collection-scope")!.textContent!, /BOSS|LinkedIn|51JOB|4 源并发/);
  await flush(() => button("暂不采集").click());
  assert.equal(fixture.captures(), 1);
  await flush(() => retry.click());
  await flush(() => button("确认开始采集").click());
  assert.deepEqual(fixture.requests[1], ["liepin"]);
  await flush(() => button("重新实时抓取").click());
  assert.equal(fixture.captures(), 2);
  assert.equal(dom.document.querySelector("#atlas-collection-channel"), null, "single-provider confirmation has no way to widen its scope");
  await flush(() => button("确认开始采集").click());
  assert.deepEqual(fixture.requests, [["liepin", "51job", "boss", "linkedin"], ["liepin"], ["liepin"]]);
});

test("a transport failure before the first event keeps the confirmed single platform on banner retry", async () => {
  const fixture = await renderFailedSourceHarvest(true);
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="仅重试 猎聘"]')!.click());
  await flush(() => button("确认开始采集").click());
  const retry = dom.document.querySelector<HTMLButtonElement>(".atlas-source-status-btn.is-retry");
  assert.ok(retry && !retry.disabled);
  await flush(() => retry.click());
  assert.equal(fixture.captures(), 2);
  assert.doesNotMatch(dom.document.querySelector(".atlas-collection-scope")!.textContent!, /BOSS|LinkedIn|51JOB/);
  await flush(() => button("确认开始采集").click());
  assert.deepEqual(fixture.requests[2], ["liepin"]);
});

test("failed source explanations remain visible when viewing the index or changing the search text", async () => {
  const fixture = await renderFailedSourceHarvest();
  const assertSourceReason = () => {
    const issue = [...dom.document.querySelectorAll(".atlas-harvest-issues .atlas-harvest-issue")]
      .find(node => node.querySelector(".atlas-harvest-issue-source")?.textContent === "猎聘");
    assert.ok(issue, "the task card must retain the actual source receipt independently of result-list mode");
    assert.match(issue.textContent!, /未识别到可读取列表/);
    assert.doesNotMatch(issue.textContent!, /Synthetic source list was not recognized/, "原始诊断不再挤进顶部摘要");
    assert.match(dom.document.querySelector(".atlas-harvest-progress-details")!.textContent!, /Synthetic source list was not recognized/, "逐源原始诊断仍可展开核对");
    assert.doesNotMatch(issue.textContent!, /平台未返回具体原因/);
  };
  assertSourceReason();
  await flush(() => button("查看索引").click());
  assert.equal(dom.document.querySelector(".atlas-live-harvest-results"), null);
  assertSourceReason();
  await flush(() => button("查看实时结果").click());
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Synthetic different query"));
  assert.equal(dom.document.querySelector(".atlas-live-harvest-results"), null);
  assertSourceReason();
  assert.equal(fixture.captures(), 1, "view and query changes must not silently re-run collection");
});

test("changing country after a failed harvest clears failure flags instead of showing a false placeholder error", async () => {
  const fixture = await renderFailedSourceHarvest();
  assert.ok(dom.document.querySelector(".atlas-harvest-issues"));
  await flush(() => { fixture.country.value = "DE"; fixture.country.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(fixture.country.value, "DE");
  assert.equal(dom.document.querySelector(".atlas-live-harvest-results"), null);
  const progress = dom.document.querySelector(".atlas-harvest-progress")?.textContent ?? "";
  assert.doesNotMatch(progress, /本轮采集未完成|已请求停止本轮采集/,
    "the new scope's intent placeholder must not inherit the previous run's failed or cancelled flags");
  assert.match(progress, /可继续上次采集/,
    "changing scope should still leave the actual saved checkpoint available");
  assert.equal(fixture.captures(), 1, "changing country alone does not start another collection");
});

for (const action of ["stop", "reload"] as const) {
test(`stopping an in-flight live harvest settles platform UI and keeps verified cards via ${action}`, async () => {
  const data = createAtlasDemo();
  const pageUrl = "https://www.liepin.com/zhaopin/?key=Rust";
  const url = "https://www.liepin.com/job/987654321.shtml";
  let captures = 0;
  const capture: { signal: AbortSignal | null } = { signal: null };
  let readingRevision = false;
  backgroundStatusReply = (init) => {
    if (!capture.signal || !init?.signal) return sourceResponse({ revision: data.revision, pending: 0, running: 0, completed: 0, failed: 0 });
    readingRevision = true;
    return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  };
  installWorkspaceFetch(async (request, init) => {
    const path = new URL(String(request), dom.location.href).pathname;
    if (path === "/api/jd/search-session") {
      assert.equal(JSON.parse(String(init?.body)).action, "live-batch-search-stream");
      captures++;
      capture.signal = init?.signal ?? null;
      const card = { platform: "猎聘", url, title: "Synthetic live Rust role", company: "Synthetic employer",
        locationText: "United States", cardText: "Synthetic live Rust role · Synthetic employer · United States",
        evidence: { pageUrl, cardSelector: ".synthetic-card", fields: [
          { field: "url", selector: "a", text: url }, { field: "title", selector: ".title", text: "Synthetic live Rust role" },
          { field: "company", selector: ".company", text: "Synthetic employer" },
        ] } };
      const events = [
        { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
        { type: "provider-start", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
        { type: "provider-progress", provider: "liepin", platform: "猎聘", pagesVisited: 1, scrollSteps: 0, cardsCaptured: 1, pageLimit: 5, scrollLimit: 0, cardLimit: 500, cards: [card] },
      ];
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("")));
          capture.signal?.addEventListener("abort", () => controller.close(), { once: true });
        },
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
    }
    assert.equal(path, "/api/v1/dataset/export");
    return sourceResponse(data);
  }, undefined, "ready");
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Rust"));
  const country = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!;
  await flush(() => { country.value = "US"; country.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => button("全网重新抓取").click());
  assert.equal(captures, 0, "refresh waits for confirmation");
  await act(async () => button("确认开始采集").click());
  await waitFor(() => Boolean(dom.document.querySelector(".atlas-live-harvest-card h4")), "the first source-verified card before final platform receipts");
  assert.equal(captures, 1);
  assert.equal(dom.document.querySelector(".atlas-live-harvest-results")!.getAttribute("aria-busy"), "true");
  assert.match(dom.document.querySelector(".atlas-live-harvest-card h4")!.textContent!, /Synthetic live Rust role/);

  await render(false, false, undefined, undefined, false);
  assert.ok(capture.signal);
  assert.equal(capture.signal.aborted, false, "switching the main workspace tab must keep an owned capture alive");
  await render(true, false, undefined, undefined, false);
  assert.equal(captures, 1, "returning to the workspace does not restart the active capture");
  await waitFor(() => readingRevision && Boolean(dom.document.querySelector(".atlas-harvest-progress")?.textContent?.includes("待处理卡片1")), "one verified card waiting for an index revision");
  assert.equal(dom.document.querySelector('[aria-label="搜索原始来源"]'), null, "a running collection does not expose a hidden source switch");
  assert.ok(button("采集新岗位").disabled, "stop or finish the current collection before changing its scope");
  await act(async () => {
    if (action === "stop") button("停止采集").click();
    if (action === "reload") button("重新读取索引").click();
  });
  await waitFor(() => dom.document.querySelector(".atlas-live-harvest-results")?.getAttribute("aria-busy") === "false", "cancelled platform rows to settle immediately");
  assert.equal(capture.signal.aborted, true, "the stop action must propagate an AbortSignal to the live SSE request");
  assert.equal(dom.document.querySelectorAll(".atlas-live-harvest-card").length, 1, "a verified card remains visible after cancellation");
  assert.match(dom.document.querySelector(".atlas-harvest-progress")!.textContent!, /已请求停止本轮采集/);
  assert.doesNotMatch(dom.document.querySelector(".atlas-live-harvest-coverage")!.textContent!, /继续读取/);
  assert.match(dom.document.querySelector(".atlas-live-harvest-coverage")!.textContent!, /已取消/);
  await waitFor(() => recoveryFixture?.saved.run.state === "cancelled", "cancelled journal");
  const report = dom.document.querySelector(".atlas-harvest-progress")!.textContent!;
  assert.match(report, /待处理批次0待处理卡片0/);
  assert.match(report, /取消前未提交1/);
  assert.doesNotMatch(report, /仍有卡片待处理|尚有 1 张卡片待处理|入库回执待核对|入库待核对/);
  assert.doesNotMatch(report, /猎聘读取中/);
});
}

test("empty collection offers official discovery without starting an empty harvest", async () => {
  const data = searchFixture(true);
  data.sources = [];
  installWorkspaceFetch(async () => sourceResponse(data));
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "C#"));
  await openCollection();
  assert.ok(button("配置岗位来源"));
  assert.ok(![...dom.document.querySelectorAll('button')].some(item => item.textContent === '确认开始采集'));
  await flush(() => button("查找官网岗位").click());
  await waitFor(() => Boolean(dom.document.querySelector('.atlas-resume-discovery')), 'official discovery to open');
  assert.ok([...dom.document.querySelectorAll<HTMLInputElement>('.atlas-resume-discovery input')].some(input => input.value === 'C#'));
});

test("connected main search calls the selected source with exact C# and bounded limits, then rebuilds real coverage and filters", async () => {
  const initial = searchFixture(true), updated = searchFixture();
  for (const data of [initial, updated]) data.sources.unshift({ ...data.sources[0]!, sourceId: "synthetic-other-source", attribution: { ...data.sources[0]!.attribution, label: "另一个合成来源" } });
  const requests: Array<{ path: string; body?: any; init?: RequestInit }> = [];
  let synced = false;
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname, body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ path, body, init });
    if (path === "/api/v1/sources/atlas-demo/sync") { synced = true; return sourceResponse(sourceReceipt(body.scope)); }
    assert.equal(path, "/api/v1/dataset/export");
    return sourceResponse(synced ? updated : initial);
  });
  await render(true, false); await connectFixture();
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0);
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!.disabled, false);
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "  C#  "));
  await openCollection();
  const advanced = dom.document.querySelector<HTMLDetailsElement>(".atlas-collection-advanced")!;
  assert.equal(advanced.open, false, "source tuning is opt-in");
  await flush(() => { advanced.open = true; });
  const selectedSource = advanced.querySelector<HTMLSelectElement>('[aria-label="搜索原始来源"]')!;
  assert.equal(selectedSource.value, "", "all enabled sources are the default");
  await flush(() => { selectedSource.value = "atlas-demo"; selectedSource.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => button("确认开始采集").click());
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 3, "source snapshot to replace the empty index and apply C# filtering");
  assert.deepEqual(requests.map((request) => request.path), ["/api/v1/dataset/export", "/api/v1/sources/atlas-demo/sync", "/api/v1/dataset/export"]);
  const request = requests[1]!;
  assert.deepEqual(request.body, { scope: { roles: ["C#"], regions: [], companyNames: [] }, maxRecords: 9, maxPages: 1 });
  const headers = new Headers(request.init!.headers);
  assert.equal(headers.get("Authorization"), "Bearer synthetic-fixture-token"); assert.ok(headers.get("Idempotency-Key"));
  assert.equal(request.init!.method, "POST");
  assert.match(dom.document.querySelector('[aria-label="真实来源读取进度"]')!.textContent!, /合成关键词来源/);
  assert.match(dom.document.querySelector(".atlas-search-notice")!.textContent!, /1\/1 个来源返回回执，原始返回 9 条/);
  assert.match(dom.document.querySelector(".atlas-search-notice")!.textContent!, /原始条数不代表匹配岗位数/);
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 3, "C++ jobs must not match C#");
  assert.ok([...dom.document.querySelectorAll(".atlas-job-card strong")].every((title) => title.textContent!.startsWith("C#")));
  assert.match(dom.document.querySelector('[aria-label="当前索引筛选覆盖"]')!.textContent!, /当前视图 22 岗/);
  assert.match(dom.document.querySelector('[aria-label="当前索引筛选覆盖"]')!.textContent!, /可比较年薪 0 岗可计算距离 0 岗已核实企业性质 0 岗已定位 0 岗/);
  assert.equal(mapProps!.buckets.length, 0);
  const sort = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位排序"]')!;
  assert.equal([...sort.options].find((option) => option.value === "salary")!.disabled, true);
  assert.equal([...sort.options].find((option) => option.value === "distance")!.disabled, true);
  await flush(() => button("筛选与设置").click());
  const numeric = [...dom.document.querySelectorAll<HTMLInputElement>('.atlas-filters input[type="number"]')];
  assert.equal(numeric.length, 3); assert.ok(numeric.every((input) => input.disabled));
  const ownership = dom.document.querySelector<HTMLSelectElement>('[aria-label="筛选企业性质"]')!;
  assert.ok([...ownership.options].filter((option) => ["private", "state", "joint", "dispersed"].includes(option.value)).every((option) => option.disabled));
  assert.equal([...ownership.options].find((option) => option.value === "unknown")!.disabled, false);
  const origin = [...dom.document.querySelectorAll<HTMLSelectElement>(".atlas-filters select")].find((select) => select.parentElement!.textContent!.startsWith("控股方国家 / 地区"))!;
  assert.deepEqual([...origin.options].map((option) => option.value), ["", "unknown"], "missing controller evidence never creates selectable countries");
  const region = dom.document.querySelector<HTMLSelectElement>('[aria-label="筛选工作地区"]')!;
  assert.equal(region.disabled, false); assert.ok([...region.options].some((option) => option.value === "上海"));
  await flush(() => { region.value = "上海"; region.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1, "saved city text really filters without pretending it has coordinates");
  assert.match(dom.document.querySelector(".atlas-job-card")!.textContent!, /上海/);
  await flush(() => { region.value = ""; region.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => changeMarket("domestic"));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 2, "unknown country is excluded from domestic by default");
  const unknown = dom.document.querySelector<HTMLInputElement>('.atlas-unknown-toggle input[type="checkbox"]')!;
  assert.equal(unknown.checked, false);
  await flush(() => unknown.click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 3);
  await flush(() => unknown.click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 2);
});

test("concurrent configured source receipts share an up-to-date index read instead of queueing one export per source", async () => {
  const data = searchFixture(true);
  for (const suffix of [1, 2, 3]) data.sources.push({ ...data.sources[0]!, sourceId: "synthetic-source-" + suffix });
  let synced = 0, reads = 0;
  installWorkspaceFetch(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/sync")) {
      synced++;
      const receipt = sourceReceipt(JSON.parse(String(init?.body)).scope);
      receipt.run.sourceId = path.split("/").at(-2)!;
      return sourceResponse(receipt);
    }
    assert.equal(path, "/api/v1/dataset/export");
    if (synced) reads++;
    return sourceResponse(data);
  });
  await render(true, false); await connectFixture();
  await openCollection(); await flush(() => button("确认开始采集").click());
  await waitFor(() => !button("采集新岗位").disabled, "the configured source batch");
  assert.equal(synced, 4);
  assert.ok(reads > 0 && reads <= 2, `unexpected export count ${reads} for four simultaneous receipts`);
});

for (const [label, refreshRecovers, twoSources, sourceFails] of [
  ["clears a recovered warning", true, false, false],
  ["retains a still-failing warning", false, false, false],
  ["accepts a later receipt refresh without an extra export", true, true, false],
  ["preserves an actual source failure beside a refresh failure", false, false, true],
] as const) {
  test(`source refresh rechecks failed receipt notifications and ${label}`, async () => {
    const initial = searchFixture(true), updated = searchFixture();
    if (twoSources) for (const data of [initial, updated]) data.sources.push({ ...data.sources[0]!, sourceId: "synthetic-second-source" });
    let synced = false, refreshReads = 0, syncWrites = 0;
    installWorkspaceFetch(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/sync")) {
        synced = true;
        syncWrites++;
        const receipt = sourceReceipt(JSON.parse(String(init?.body)).scope);
        receipt.run.sourceId = path.includes("synthetic-second-source") ? "synthetic-second-source" : "atlas-demo";
        if (sourceFails) { receipt.run.status = "failed"; receipt.sourceError = { code: "synthetic-source-unavailable" }; }
        return sourceResponse(receipt);
      }
      assert.equal(path, "/api/v1/dataset/export");
      if (!synced) return sourceResponse(initial);
      refreshReads++;
      if (refreshReads === 1 || !refreshRecovers) throw new Error("Synthetic early snapshot failure");
      return sourceResponse(updated);
    });
    await render(true, false); await connectFixture();
    await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "C#"));
    await openCollection();
    const selected = dom.document.querySelector<HTMLSelectElement>('[aria-label="搜索原始来源"]');
    if (twoSources) assert.equal(selected?.value, "", "both enabled sources are selected by default");
    else assert.equal(selected, null, "a single configured source needs no additional selection");
    assert.equal(syncWrites, 0, "opening the collection dialog must not dispatch");
    await flush(() => button("确认开始采集").click());
    await waitFor(() => !button("采集新岗位").disabled, "the source run and bounded final snapshot recheck");
    assert.equal(refreshReads, 2, "one failed receipt export permits one final read, never another collection write");
    assert.equal(syncWrites, twoSources ? 2 : 1, "index reconciliation must not repeat source dispatch");
    const errors = [...dom.document.querySelectorAll('[role="alert"]')].map(node => node.textContent).join(" ");
    if (refreshRecovers) {
      assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 3);
      assert.doesNotMatch(errors, /索引刷新未完成/);
    } else assert.match(errors, /索引刷新未完成/);
    if (sourceFails) assert.match(errors, /synthetic-source-unavailable/, "the display warning must not overwrite the source failure");
  });
}

test("source review opens without rereading and a new search closes candidates bound to the previous query", async () => {
  let previews = 0;
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(searchFixture());
    if (path.endsWith("/preview")) { previews++; throw new Error("Opening review must not automatically reread"); }
    assert.equal(path, "/api/v1/sources/atlas-demo/sync");
    const receipt = sourceReceipt(JSON.parse(String(init!.body)).scope);
    return sourceResponse({ ...receipt, run: { ...receipt.run, summary: { ...receipt.run.summary, needsHuman: 2 } } });
  });
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "C#"));
  await openCollection(); await flush(() => button("确认开始采集").click());
  await flush(() => button("查看 合成关键词来源 未核对候选").click());
  await waitFor(() => Boolean(dom.document.querySelector(".atlas-source-review")), "lazy candidate review");
  assert.equal(previews, 0);
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Java"));
  await openCollection(); await flush(() => button("确认开始采集").click());
  assert.equal(dom.document.querySelector(".atlas-source-review"), null, "C# candidates cannot appear as Java results");
  assert.equal(previews, 0);
});

test("an unknown main-search response retries the same write key and a completed refresh starts a fresh bounded request", async () => {
  const initial = searchFixture(true), updated = searchFixture();
  for (const data of [initial, updated]) { data.sources[0]!.refreshPolicy.maxRecords = 100; data.sources[0]!.refreshPolicy.maxPages = 10; }
  const writes: Array<{ body: any; key: string | null }> = []; let snapshots = 0;
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/dataset/export") { snapshots++; return sourceResponse(writes.length >= 2 ? updated : initial); }
    assert.equal(path, "/api/v1/sources/atlas-demo/sync");
    const body = JSON.parse(String(init!.body)); writes.push({ body, key: new Headers(init!.headers).get("Idempotency-Key") });
    if (writes.length === 1) throw new TypeError("Synthetic connection lost after source accepted the request");
    return sourceResponse(sourceReceipt(body.scope));
  });
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "C#"));
  await openCollection(); await flush(() => button("确认开始采集").click());
  assert.equal(writes.length, 1); assert.equal(snapshots, 1);
  assert.match(dom.document.querySelector('[role="alert"]')!.textContent!, /未收到本机服务回执/);
  assert.deepEqual(writes[0]!.body, { scope: { roles: ["C#"], regions: [], companyNames: [] }, maxRecords: 100, maxPages: 10 });
  assert.ok(writes[0]!.key);
  await openCollection(); await flush(() => button("确认开始采集").click());
  assert.equal(writes.length, 2); assert.deepEqual(writes[1], writes[0]); assert.equal(snapshots, 2);
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 3, "the successful retry snapshot query");
  await openCollection(); await flush(() => button("确认开始采集").click());
  assert.equal(writes.length, 3); assert.equal(snapshots, 3);
  assert.deepEqual(writes[2]!.body, writes[1]!.body); assert.notEqual(writes[2]!.key, writes[1]!.key);
  assert.equal(dom.document.querySelector('[role="alert"]'), null);
});

test("searching the configured employer enumerates that company and sends the selected country code unchanged", async () => {
  const data = searchFixture();
  data.sources[0]!.options = { companyName: "UniqueEmployerOnly" };
  data.companies[0]!.names = ["UniqueEmployerOnly"];
  data.locations[0]!.countryCode = "US";
  data.sources.unshift({ ...data.sources[0]!, sourceId: "synthetic-different-employer", options: { companyName: "DifferentEmployer" } });
  const writes: Array<{ scope: unknown }> = [];
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(data);
    assert.equal(path, "/api/v1/sources/atlas-demo/sync");
    const body = JSON.parse(String(init!.body)); writes.push(body); return sourceResponse(sourceReceipt(body.scope));
  });
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "  uniqueemployeronly  "));
  const country = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!;
  await flush(() => { country.value = "US"; country.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  await openCollection();
  await flush(() => { dom.document.querySelector<HTMLDetailsElement>(".atlas-collection-advanced")!.open = true; });
  await flush(() => { const selectedSource = dom.document.querySelector<HTMLSelectElement>('[aria-label="搜索原始来源"]')!; selectedSource.value = "atlas-demo"; selectedSource.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => button("确认开始采集").click());
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]!.scope, { roles: [], regions: ["US"], countryCodes: ["US"], companyNames: ["UniqueEmployerOnly"] });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
});

test("empty index allows country and city preselection and preserves the same-location scope through fetch", async () => {
  const initial = searchFixture(true), updated = searchFixture();
  updated.locations.forEach((location) => { location.countryCode = "US"; location.city = "北京"; location.raw = "北京"; });
  updated.locations[0]!.countryCode = "CN";
  const writes: any[] = []; let synced = false;
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(synced ? updated : initial);
    assert.equal(path, "/api/v1/sources/atlas-demo/sync");
    const body = JSON.parse(String(init!.body)); writes.push(body); synced = true; return sourceResponse(sourceReceipt(body.scope));
  });
  await render(true, false);
  const country = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!;
  const city = dom.document.querySelector<HTMLInputElement>('[aria-label="工作城市或地区关键词"]')!;
  assert.equal(country.disabled, false); assert.equal(city.disabled, false);
  assert.ok([...country.options].some((entry) => entry.value === "DE"), "unindexed countries remain searchable");
  await flush(() => { country.value = "CN"; country.dispatchEvent(new dom.Event("change", { bubbles: true })); changeInput(city, "北京"); });
  await connectFixture();
  assert.equal(country.value, "CN"); assert.equal(city.value, "北京");
  await openCollection(); await flush(() => button("确认开始采集").click());
  assert.deepEqual(writes[0].scope, { roles: [], regions: ["北京"], countryCodes: ["CN"], companyNames: [] });
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 1, "country AND city result");
  assert.equal(city.value, "北京");
  await flush(() => button("筛选与设置").click());
  await flush(() => button("清除筛选").click());
  assert.equal(city.value, "");
});

test("switching data view during a source request prevents its late response from replacing the chosen view", async () => {
  const data = searchFixture();
  let releaseSync: ((response: Response) => void) | undefined;
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(data);
    assert.equal(path, "/api/v1/sources/atlas-demo/sync"); assert.ok(init?.signal);
    return new Promise<Response>((resolve) => { releaseSync = resolve; });
  });
  await render(true, false); await connectFixture();
  await openCollection(); await act(async () => button("确认开始采集").click());
  await waitFor(() => Boolean(releaseSync), "the deferred source request");
  const view = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位数据视图"]')!;
  await act(async () => { view.value = "local"; view.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(view.value, "local");
  await act(async () => releaseSync!(sourceResponse(sourceReceipt({ roles: [], regions: [], companyNames: [] }))));
  await flush();
  assert.equal(view.value, "local", "a request started in live mode must not override an explicit later view choice");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0);
  assert.equal(dom.document.querySelector(".atlas-data-banner strong")!.textContent, "真实来源 · 当前机会库");
});


test("opt-in comparison keeps the list, map instance and keyboard focus available in three panes", async () => {
  await render();
  await enableComparison();
  const card = dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!;
  const grid = dom.document.querySelector(".atlas-main-grid")!;
  await waitFor(() => Boolean(grid.querySelector("[data-map-probe]")), "the deferred map mount");
  const map = grid.querySelector("[data-map-probe]");
  const list = grid.querySelector(".atlas-results");
  const before = mapMounts;
  card.focus();
  await act(async () => pointerClick(card, 0));
  const detail = dom.document.querySelector('[aria-label="地图岗位详情"]')!;
  assert.ok(detail.closest('[data-workbench-pane="detail"]')?.parentElement === grid, "the reading pane must stay inline instead of floating over the map");
  assert.deepEqual([...grid.querySelectorAll<HTMLElement>('[data-workbench-pane]:not([hidden])')].map(element => element.dataset.workbenchPane), ["map", "jobs", "detail"]);
  assert.equal(grid.classList.contains("has-detail"), true);
  assert.ok(grid.querySelector("[data-map-probe]") === map, "the map DOM instance stays present"); assert.ok(grid.querySelector(".atlas-results") === list, "the list DOM instance stays present");
  assert.equal(mapMounts, before, "opening the right column resizes the existing map without remounting its camera");
  assert.equal(dom.document.activeElement, card, "the job card retains keyboard focus");
  await act(async () => pointerDoubleClick(card));
  assert.ok(mapProps!.focus?.requestId); assert.equal(mapProps!.selectedJobId, mapProps!.focus?.jobId);
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape" })));
  assert.equal(grid.classList.contains("has-detail"), false); assert.equal(grid.querySelectorAll('[data-workbench-pane]:not([hidden])').length, 2);
  assert.ok(grid.querySelector("[data-map-probe]") === map, "the map DOM instance stays present");
  assert.equal(dom.document.activeElement, card, "the job card retains keyboard focus");
});

test("desktop keeps the reading pane collapsed until a job is selected", async () => {
  mock.method(dom.HTMLElement.prototype, "getBoundingClientRect", () => new dom.DOMRect(0, 0, 1000, 600));
  await render();
  assert.equal(dom.document.querySelector(".atlas-workspace")!.getAttribute("data-pane-layout"), "wide");
  const grid = dom.document.querySelector(".atlas-main-grid")!, map = grid.querySelector("[data-map-probe]"), list = grid.querySelector(".atlas-results");
  const [first, second] = [...dom.document.querySelectorAll<HTMLButtonElement>(".atlas-job-card")];
  assert.deepEqual([...grid.querySelectorAll<HTMLElement>('[data-workbench-pane]:not([hidden])')].map(element => element.dataset.workbenchPane), ["map", "jobs"]);
  const mounts = mapMounts; first!.focus();
  const before = grid.getAttribute("style");
  await act(async () => pointerClick(first!, 0));
  assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'), "keyboard reading opens immediately");
  assert.equal(grid.querySelectorAll('[data-workbench-pane]:not([hidden])').length, 2); assert.equal(grid.querySelector("[data-map-probe]"), map); assert.equal(grid.querySelector(".atlas-results"), list);
  const back = grid.querySelector<HTMLButtonElement>(".atlas-return-jobs")!;
  assert.equal(dom.document.activeElement, back);
  assert.equal(grid.querySelector<HTMLElement>('[data-workbench-pane="jobs"]')!.hidden, true);
  assert.equal(mapProps!.focus, undefined);
  assert.equal(grid.getAttribute("style"), before, "the JD inherits the list's column width");
  await act(async () => back.click());
  assert.equal(dom.document.activeElement, first);
  assert.equal(dom.document.querySelector(".atlas-job-card"), first);
  assert.equal(mapMounts, mounts);
  await act(async () => pointerClick(second!, 1));
  assert.equal(second!.getAttribute("aria-expanded"), "true"); assert.equal(first!.getAttribute("aria-expanded"), "false");
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape" })));
  assert.deepEqual([...grid.querySelectorAll<HTMLElement>('[data-workbench-pane]:not([hidden])')].map(element => element.dataset.workbenchPane), ["map", "jobs"]);
  assert.equal(grid.querySelector("[data-map-probe]"), map); assert.equal(grid.querySelector(".atlas-results"), list); assert.equal(mapMounts, mounts);
});

for (const width of [1000, 750, 390]) test(`${width}px layout opens pointer and keyboard activation immediately`, async (t) => {
  mock.method(dom.HTMLElement.prototype, "getBoundingClientRect", () => new dom.DOMRect(0, 0, width, 600));
  await render();
  assert.equal(dom.document.querySelector(".atlas-detail-placeholder"), null, "smaller layouts must not reserve a desktop reading column");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const card = dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!;
  await act(async () => pointerClick(card, 1));
  assert.equal(card.getAttribute("aria-expanded"), "true");
  assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'));
  assert.equal(mapProps!.focus, undefined, "single click opens reading only");
  await act(async () => dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭岗位详情"]')!.click());
  await act(async () => pointerClick(card, 0));
  assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'), "keyboard/assistive click is not delayed");
});

test("double-click leaves a visible map in place and scrolls to it only when the map is outside the viewport", async () => {
  mock.method(dom.HTMLElement.prototype, "getBoundingClientRect", () => new dom.DOMRect(0, 0, 1000, 600));
  const scrolling = mock.method(dom.HTMLElement.prototype, "scrollIntoView");
  await render();
  const scene = dom.document.querySelector<HTMLElement>(".atlas-scene")!, card = dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!;
  const rect = mock.method(scene, "getBoundingClientRect", () => new dom.DOMRect(10, 50, 500, 400));
  await act(async () => pointerDoubleClick(card));
  assert.ok(mapProps!.focus); assert.equal(scrolling.mock.callCount(), 0, "the desktop selection must not move a visible map and list");
  rect.mock.mockImplementation(() => new dom.DOMRect(10, 2000, 500, 400));
  await act(async () => pointerDoubleClick(card));
  assert.equal(scrolling.mock.callCount(), 1); assert.equal(scrolling.mock.calls[0]!.this, scene);
  assert.deepEqual(scrolling.mock.calls[0]!.arguments, [{ block: "center", behavior: "smooth" }]);
});

test("a map inside the browser viewport still scrolls into view when clipped by the workspace scrollport", async () => {
  mock.method(dom.HTMLElement.prototype, "getBoundingClientRect", () => new dom.DOMRect(0, 0, 1000, 600));
  const scrolling = mock.method(dom.HTMLElement.prototype, "scrollIntoView");
  await render();
  const workspace = dom.document.querySelector<HTMLElement>(".atlas-workspace")!, scene = dom.document.querySelector<HTMLElement>(".atlas-scene")!;
  const card = dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!;
  mock.method(workspace, "getBoundingClientRect", () => new dom.DOMRect(100, 100, 900, 500));
  const rect = mock.method(scene, "getBoundingClientRect", () => new dom.DOMRect(120, 10, 500, 50));
  const clipped = [new dom.DOMRect(120, 10, 500, 50), new dom.DOMRect(120, 650, 500, 30),
    new dom.DOMRect(10, 120, 50, 400), new dom.DOMRect(1005, 120, 10, 400)];
  for (const [index, bounds] of clipped.entries()) {
    rect.mock.mockImplementation(() => bounds);
    await act(async () => pointerDoubleClick(card));
    assert.equal(scrolling.mock.callCount(), index + 1, "a window intersection must not hide workspace clipping on any edge");
    assert.equal(scrolling.mock.calls[index]!.this, scene);
  }
  rect.mock.mockImplementation(() => new dom.DOMRect(120, 50, 500, 100));
  await act(async () => pointerDoubleClick(card));
  assert.equal(scrolling.mock.callCount(), clipped.length, "a map still partly visible inside both rectangles keeps the user's scroll position");
});

for (const position of ["city-reference", "city-coordinate", "address"] as const) test(`published street takes priority over ${position} during live job location`, async () => {
  const data = unresolvedOfficeFixture(), location = data.locations[0]!;
  location.streetAddress = "Synthetic published office street 10";
  if (position !== "city-reference") {
    location.coordinates = { latitude: 31.2, longitude: 121.4, coordinateSystem: "WGS84" };
    location.precision = position === "address" ? "address" : "city";
  }
  const references = await createMapReferenceFixture(data), before = structuredClone(data), routes: string[] = [];
  installWorkspaceFetch(async (url: RequestInfo | URL) => { const path = new URL(String(url)).pathname; routes.push(path);
    assert.equal(path, "/api/v1/dataset/export", "locating a source address must not guess an office point or write to the index"); return sourceResponse(data);
  }, () => sourceResponse(references));
  await render(true, false); await connectFixture();
  await flush(() => pointerDoubleClick(jobCard(data.jobs[0]!.title.value)));
  if (position === "address") {
    assert.equal(officeProps, undefined, "a usable address point can be focused directly");
    assert.equal(mapProps!.focus!.locationId, location.id); assert.equal(mapProps!.focus!.zoom, 16.5);
  } else {
    await waitFor(() => Boolean(officeProps), "the published street to open office review instead of a coarse focus");
    assert.equal(officeProps!.location.streetAddress, location.streetAddress); assert.equal(mapProps!.focus, undefined);
  }
  assert.deepEqual(routes, ["/api/v1/dataset/export"]); assert.deepEqual(data, before);
});

test("a detail=1, detail=2 and dblclick event sequence focuses once and never reopens after closing", async (t) => {
  await render();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const card = dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!;
  await act(async () => pointerClick(card, 1));
  await act(async () => t.mock.timers.tick(200));
  assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'), "the first click already opens reading; double-click is only an optional location shortcut");
  await act(async () => { pointerClick(card, 2); card.dispatchEvent(new dom.MouseEvent("dblclick", { bubbles: true, detail: 2 })); });
  assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'), "the second click must not toggle details shut");
  assert.equal(mapProps!.selectedJobId, mapProps!.focus?.jobId);
  assert.ok(mapProps!.focus?.requestId);
  const previousRequest = mapProps!.focus!.requestId;
  await act(async () => pointerDoubleClick(card));
  assert.notEqual(mapProps!.focus!.requestId, previousRequest, "repeat double click can re-focus the same job");
  await act(async () => dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭岗位详情"]')!.click());
  await act(async () => t.mock.timers.tick(1000));
  assert.equal(dom.document.querySelector('[aria-label="地图岗位详情"]'), null, "a leftover first-click task cannot reopen the pane");
  assert.equal(mapProps!.selectedJobId, ""); assert.equal(mapProps!.focus, undefined);
});

test("closing the newly selected card cannot be undone by a delayed first click", async (t) => {
  await render();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const [first, second] = [...dom.document.querySelectorAll<HTMLButtonElement>(".atlas-job-card")];
  await act(async () => pointerClick(first!, 0));
  await act(async () => pointerClick(second!, 1));
  await act(async () => dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭岗位详情"]')!.click());
  await act(async () => t.mock.timers.tick(600));
  assert.equal(dom.document.querySelector('[aria-label="地图岗位详情"]'), null);
  assert.equal(mapProps!.selectedJobId, "");
});

for (const cancellation of ["filter", "data-mode"] as const) {
  test(`${cancellation} clears the selected card without any delayed stale selection`, async (t) => {
    await render();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const card = dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!;
    await act(async () => pointerClick(card, 1));
    if (cancellation === "filter") await act(async () => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "NO_SYNTHETIC_JOB_SHOULD_MATCH"));
    else if (cancellation === "data-mode") await act(async () => {
      const view = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位数据视图"]')!;
      view.value = "local"; view.dispatchEvent(new dom.Event("change", { bubbles: true }));
    });
    await act(async () => t.mock.timers.tick(600));
    assert.equal(dom.document.querySelector('[aria-label="地图岗位详情"]'), null);
    assert.equal(dom.document.querySelector('.atlas-job-card[aria-expanded="true"]'), null);
    assert.equal(mapProps!.selectedJobId, "");
  });
}

test("pointer selection schedules no delayed reading intent that can outlive unmount", async (t) => {
  await render();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scheduled = t.mock.method(globalThis, "setTimeout");
  await act(async () => pointerClick(dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!, 1));
  const pending = scheduled.mock.calls.find((call) => call.arguments[1] === 520);
  assert.equal(pending, undefined, "single-click reading must have no 520ms timer");
  await act(async () => root!.unmount()); root = undefined;
  await act(async () => t.mock.timers.tick(600));
  assert.equal(dom.document.querySelector(".atlas-workspace"), null);
});

test("unresolved office double-click queries once, requires explicit city choice and never changes the canonical dataset", async () => {
  const data = unresolvedOfficeFixture(); const requests: GeocodingRequest[] = [];
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(data);
    assert.equal(path, "/api/v1/locations/geocode-candidates", "candidate browsing performs no source or location write");
    const request = GeocodingRequestSchema.parse(JSON.parse(String(init!.body))); requests.push(request);
    return sourceResponse(cityCandidates(request));
  });
  await render(true, false); await connectFixture();
  await flush(() => pointerDoubleClick(jobCard("C# 合成工程师 0")));
  assert.equal(requests.length, 1, "click2 and dblclick must not both query geocoding");
  assert.equal(requests[0]!.raw, "上海"); assert.deepEqual(requests[0]!.countryCodes, ["CN"]); assert.equal(requests[0]!.kind, "office");
  assert.equal(mapProps!.focus, undefined, "even a returned candidate cannot automatically become an office point");
  const candidates = dom.document.querySelector('[aria-label="城市定位候选"]')!;
  assert.ok(candidates); assert.match(candidates.textContent!, /仅用于本次地图浏览.*不会写入岗位地址/);
  const choices = candidates.querySelectorAll<HTMLButtonElement>("button"); assert.equal(choices.length, 2);
  assert.match(choices[1]!.textContent!, /城市估算.*非办公地址/);
  assert.ok(detailData); const canonical = structuredClone(detailData);
  await flush(() => choices[1]!.click());
  assert.equal(mapProps!.focus!.jobId, data.jobs[0]!.id); assert.equal(mapProps!.focus!.locationId, data.locations[0]!.id);
  assert.equal(mapProps!.focus!.latitude, 31.2); assert.equal(mapProps!.focus!.longitude, 121.2);
  assert.equal(mapProps!.focus!.precision, "city"); assert.equal(mapProps!.focus!.estimated, true); assert.equal(mapProps!.focus!.verification, "unverified");
  const workplace = dom.document.querySelector('[aria-label="所选工作地点"]');
  assert.match(workplace?.textContent ?? "", /核对办公坐标后/);
  assert.equal(workplace?.querySelector(".atlas-office-comparisons, .atlas-living-env-card, .atlas-office-neighbors"), null);
  assert.deepEqual(detailData, canonical, "transient choice must not alter coordinates, precision, evidence or other canonical facts");
  assert.equal(mapProps!.buckets.length, 0, "an estimated focus is not an indexed job marker");
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="重置地图视角"]')!.click());
  assert.equal(mapProps!.focus, undefined); assert.deepEqual(detailData, canonical);
});

test("live city distribution references share the real filters and bucket selection, and double-click focuses at city precision without a geocoding request", async () => {
  const data = searchFixture(), before = structuredClone(data), batch = await createMapReferenceFixture(data);
  let mapReads = 0; const routes: string[] = [];
  installWorkspaceFetch(async (url: RequestInfo | URL) => {
    const path = new URL(String(url)).pathname; routes.push(path); assert.equal(path, "/api/v1/dataset/export"); return sourceResponse(data);
  }, input => { mapReads++; assert.equal(input.expectedRevision, data.revision); return sourceResponse(batch); });
  await render(true, false); await connectFixture();
  assert.equal(mapReads, 1); assert.equal(mapProps!.buckets.some(bucket => bucket.positionBasis === "city-reference"), false);
  const city = mapProps!.cityReferences?.[0]; assert.ok(city);
  await flush(() => mapProps!.onSelectCityReference!(city.id));
  assert.equal(dom.document.querySelectorAll('.atlas-job-card').length, city.jobCount);
  await flush(() => mapProps!.onSelectCityReference!(city.id));
  assert.match(dom.document.querySelector('[aria-label="地图位置口径"]')!.textContent!, /城市估算不作为办公地址落点/);
  assert.match(dom.document.querySelector(".atlas-map-footer")!.textContent!, /无办公坐标.*地址级.*街道级.*楼宇级/);
  const keyword = dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]'); assert.ok(keyword);
  await flush(() => changeInput(keyword, "C#"));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 3); assert.equal(mapReads, 1, "filters reuse this snapshot's projection");
  assert.equal(mapProps!.buckets.reduce((count, bucket) => count + bucket.jobCount, 0), 0);
  assert.match(dom.document.querySelector('[aria-label="地图位置口径"]')!.textContent!, /城市估算不作为办公地址落点/);
  await flush(() => pointerDoubleClick(jobCard("C# 合成工程师 0")));
  assert.equal(mapProps!.focus!.positionBasis, "city-reference"); assert.equal(mapProps!.focus!.precision, "city"); assert.equal(mapProps!.focus!.zoom, 9);
  assert.match(dom.document.querySelector('[aria-label="地图岗位详情"]')!.textContent!, /城市估算，非办公地址；不用于离家距离.*地名数据出处/s);
  assert.deepEqual(routes, ["/api/v1/dataset/export"]); assert.deepEqual(detailData, before);
  assert.equal(mapProps!.buckets.find(bucket => bucket.positionBasis === "city-reference"), undefined);
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 3);
  assert.equal(mapReads, 1); assert.deepEqual(data, before);
  await render(false, false); await render(true, false);
  assert.equal(mapReads, 1, "completed references reuse the same snapshot cache after activation");
  assert.equal(mapProps!.selectedBucketId, undefined); assert.equal(mapProps!.focus, undefined);
  assert.equal(mapProps!.selectedJobId, data.jobs[0]!.id, "suspending city estimates does not discard the selected JD");
  assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 3, "a retired city-reference bucket must not continue filtering the list");
});

test("city-reference errors preserve the live list and explicit retry adds estimates without reconnecting or writing jobs", async () => {
  const data = unresolvedOfficeFixture(), batch = await createMapReferenceFixture(data); let reads = 0, snapshots = 0;
  installWorkspaceFetch(async (url: RequestInfo | URL) => {
    assert.equal(new URL(String(url)).pathname, "/api/v1/dataset/export"); snapshots++; return sourceResponse(data);
  }, () => ++reads === 1 ? new Response(JSON.stringify({ ok: false, requestId: "synthetic-missing-map-route", error: { code: "not-found", message: "Private service text" } }), { status: 404 }) : sourceResponse(batch));
  await render(true, false); await connectFixture();
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22); assert.equal(mapProps!.buckets.length, 0);
  assert.match(dom.document.body.textContent!, /尚不支持城市分布参考.*更新并重启/); assert.doesNotMatch(dom.document.body.textContent!, /Private service text/);
  await flush(() => button("重新读取城市参考").click()); assert.equal(reads, 2); assert.equal(snapshots, 1);
  assert.equal(mapProps!.buckets.some(bucket => bucket.positionBasis === "city-reference"), false);
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22);
});

test("switching jobs and closing details abort geocoding and suppress both late responses", async () => {
  const data = unresolvedOfficeFixture();
  const pending: Array<{ request: GeocodingRequest; signal: AbortSignal; resolve: (response: Response) => void }> = [];
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(data);
    assert.equal(path, "/api/v1/locations/geocode-candidates");
    const request = GeocodingRequestSchema.parse(JSON.parse(String(init!.body)));
    return new Promise<Response>((resolve) => pending.push({ request, signal: init!.signal as AbortSignal, resolve }));
  });
  await render(true, false); await connectFixture();
  await act(async () => pointerDoubleClick(jobCard("C# 合成工程师 0")));
  await waitFor(() => pending.length === 1, "the first city request");
  assert.equal(pending[0]!.signal.aborted, false);
  await act(async () => pointerClick(jobCard("C# 合成工程师 1"), 0));
  assert.equal(pending[0]!.signal.aborted, true);
  assert.match(dom.document.querySelector(".atlas-job-detail h2")!.textContent!, /合成工程师 1/);
  await act(async () => pending[0]!.resolve(sourceResponse(cityCandidates(pending[0]!.request))));
  assert.equal(dom.document.querySelector('[aria-label="城市定位候选"]'), null, "the old response cannot appear in another job's pane");
  assert.equal(mapProps!.focus, undefined);
  await act(async () => button("查找城市位置").click());
  await waitFor(() => pending.length === 2, "the replacement city's request");
  await act(async () => dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭岗位详情"]')!.click());
  assert.equal(pending[1]!.signal.aborted, true);
  await act(async () => pending[1]!.resolve(sourceResponse(cityCandidates(pending[1]!.request))));
  assert.equal(dom.document.querySelector('[aria-label="地图岗位详情"]'), null);
  assert.equal(dom.document.querySelector('[aria-label="城市定位候选"]'), null);
  assert.equal(mapProps!.focus, undefined); assert.equal(mapProps!.selectedJobId, "");
});

test("default aggregate search exposes fast source results before a slow source returns, and cancellation preserves them", async () => {
  const initial = searchFixture(true), updated = searchFixture();
  for (const dataset of [initial, updated]) dataset.sources.unshift({ ...dataset.sources[0]!, sourceId: "synthetic-slow", attribution: { ...dataset.sources[0]!.attribution, label: "慢速合成来源" } });
  const writes: string[] = []; let synced = false;
  installWorkspaceFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(synced ? updated : initial);
    writes.push(path);
    if (path === "/api/v1/sources/synthetic-slow/sync") return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
    assert.equal(path, "/api/v1/sources/atlas-demo/sync"); synced = true;
    return sourceResponse(sourceReceipt({ roles: [], regions: [], companyNames: [] }));
  });
  await render(true, false); await connectFixture();
  await openCollection(); await act(async () => button("确认开始采集").click());
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 22, "the fast source to publish while the slow source is pending");
  assert.equal(writes.length, 2); assert.equal(button("采集新岗位").disabled, true);
  assert.ok(dom.document.querySelector('[aria-busy="true"]'));
  await flush(() => button("取消等待").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22, "cancel must keep confirmed results");
  assert.match(dom.document.querySelector(".atlas-search-notice")!.textContent!, /已停止等待/);
});


test("an empty real opportunity library offers acquisition instead of a vacant reading column or clear-only loop", async () => {
  const external = mockLegacyAtlasFetch(async () => { throw new Error("No external request before explicit connection"); });
  await render(true, false);
  await waitFor(() => !!dom.document.querySelector(".atlas-main-grid.is-empty-index"), "empty local projection");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0);
  assert.equal(dom.document.querySelector(".atlas-detail-placeholder"), null);
  assert.match(dom.document.querySelector(".atlas-empty")!.textContent!, /还没有已收录的岗位/);
  assert.ok(button("查看招聘来源"));
  assert.equal([...dom.document.querySelectorAll(".atlas-empty button")].some(node => node.textContent === "清除筛选"), false);
  await openCollection();
  const collection = dom.document.querySelector("dialog.atlas-settings[open]")!;
  assert.equal(collection.querySelector("h2")?.textContent, "采集新岗位");
  assert.ok(![...collection.querySelectorAll("button")].some(item => item.textContent === "确认开始采集"));
  await flush(() => button("连接岗位索引").click());
  assert.ok(dom.document.querySelector("dialog.atlas-settings[open] input[type=password]"));
  assert.equal(external.mock.calls.length, 0, "opening connection never collects or fabricates jobs");
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位数据视图"]')!.value, "local");
});

test("the live index is selectable before connecting and opens connection settings without network requests", async () => {
  const external = mockLegacyAtlasFetch(async () => { throw new Error("Unexpected external request"); });
  await render(true, false);
  const view = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位数据视图"]')!;
  assert.ok([...view.options].some(option => option.value === "live"));
  await flush(() => { view.value = "live"; view.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.ok(dom.document.querySelector(".atlas-settings input[type=password]"));
  assert.equal(external.mock.callCount(), 0);
  assert.match(dom.document.querySelector(".atlas-empty")!.textContent!, /暂未连接本机岗位索引/);
});

test("desktop batches occupy only the reading column and leave the card's native single and double click targets stable", async () => {
  mock.method(dom.HTMLElement.prototype, "getBoundingClientRect", () => new dom.DOMRect(0, 0, 1100, 650));
  const routes: string[] = [], data = createAtlasDemo();
  installWorkspaceFetch(async url => { routes.push(new URL(String(url)).pathname); return sourceResponse(data); });
  await render(true, false); await connectFixture();
  const grid = dom.document.querySelector(".atlas-main-grid")!, map = grid.querySelector("[data-map-probe]");
  const list = grid.querySelector<HTMLElement>(".atlas-job-list")!, listPane = grid.querySelector(".atlas-results");
  const first = dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!, mounts = mapMounts;
  await enableComparison();
  const readCount = routes.length; list.scrollTop = 87;
  await flush(() => button("补全当前页办公地点").click());
  await waitFor(() => !!dom.document.querySelector('[aria-label="关闭批量地址核对"]'), "batch reading column");
  const pane = dom.document.querySelector('[aria-label="岗位办公地点批量核对面板"]')!;
  assert.equal(pane.closest('[data-workbench-pane="detail"]')?.parentElement, grid); assert.equal(pane.id, "atlas-job-detail");
  assert.deepEqual([...grid.querySelectorAll<HTMLElement>('[data-workbench-pane]')].filter(element=>!element.hidden).map(element => element.dataset.workbenchPane), ["map", "jobs", "detail"]);
  assert.equal(grid.querySelector("[data-map-probe]"), map); assert.equal(grid.querySelector(".atlas-results"), listPane);
  assert.equal(list.scrollTop, 87); assert.equal(mapMounts, mounts);
  assert.equal(routes.length, readCount, "opening the review is inert until explicit source reading");
  assert.equal(dom.document.querySelector('[aria-label="地图岗位详情"]'), null);
  assert.equal(dom.document.querySelector('.atlas-detail-placeholder'), null);
  first.focus(); await act(async () => pointerClick(first, 1));
  assert.equal(dom.document.querySelector('[aria-label="岗位办公地点批量核对面板"]'), null);
  assert.ok(dom.document.querySelector('[aria-label="地图岗位详情"]'));
  assert.equal(dom.document.querySelector(".atlas-job-card"), first); assert.equal(dom.document.activeElement, first);
  await act(async () => { pointerClick(first, 2); first.dispatchEvent(new dom.MouseEvent("dblclick", { bubbles: true, detail: 2 })); });
  assert.ok(mapProps!.focus?.requestId); assert.equal(mapProps!.selectedJobId, mapProps!.focus!.jobId);
  assert.equal(grid.querySelector("[data-map-probe]"), map); assert.equal(grid.querySelector(".atlas-results"), listPane);
  assert.equal(list.scrollTop, 87); assert.equal(mapMounts, mounts);
});

test("batch Escape and explicit close restore the two-pane desktop workspace without remounting the map", async () => {
  mock.method(dom.HTMLElement.prototype, "getBoundingClientRect", () => new dom.DOMRect(0, 0, 1100, 650));
  installWorkspaceFetch(async () => sourceResponse(createAtlasDemo()));
  await render(true, false); await connectFixture();
  const grid = dom.document.querySelector(".atlas-main-grid")!, map = grid.querySelector("[data-map-probe]"), mounts = mapMounts;
  await flush(() => button("补全当前页办公地点").click());
  await waitFor(() => !!dom.document.querySelector('[aria-label="关闭批量地址核对"]'), "batch close action");
  const consumed = new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true }); consumed.preventDefault();
  await act(async () => dom.dispatchEvent(consumed));
  assert.ok(dom.document.querySelector('[aria-label="岗位办公地点批量核对面板"]'), "an inner control can consume Escape");
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", isComposing: true })));
  assert.ok(dom.document.querySelector('[aria-label="岗位办公地点批量核对面板"]'), "IME cancellation keeps the pane");
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape" })));
  assert.equal(dom.document.querySelector('[aria-label="岗位办公地点批量核对面板"]'), null);
  assert.equal(grid.querySelector(".atlas-detail-placeholder"), null); assert.equal(grid.querySelectorAll('[data-workbench-pane]:not([hidden])').length, 2);
  await flush(() => button("补全当前页办公地点").click());
  await waitFor(() => !!dom.document.querySelector('[aria-label="关闭批量地址核对"]'), "batch reopen");
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭批量地址核对"]')!.click());
  assert.equal(grid.querySelector(".atlas-detail-placeholder"), null); assert.equal(grid.querySelectorAll('[data-workbench-pane]:not([hidden])').length, 2);
  assert.equal(grid.querySelector("[data-map-probe]"), map); assert.equal(mapMounts, mounts);
});

test("entering a batch cancels an earlier in-flight office focus instead of moving its map after review begins", async () => {
  const data = pagedOfficeFixture(); installWorkspaceFetch(async () => sourceResponse(data));
  let signal: AbortSignal | undefined, release: (() => void) | undefined;
  pauseRecovery = async value => { signal = value; await new Promise<void>(resolve => { release = resolve; }); };
  const saved = await saveSecondPageOffice(data);
  await waitFor(() => Boolean(release), "earlier independent office focus query");
  await flush();
  await flush(() => button("补全当前页办公地点").click());
  await waitFor(() => !!dom.document.querySelector('[aria-label="关闭批量地址核对"]'), "next batch review");
  assert.equal(signal!.aborted, true, "the explicit next review supersedes a prior pending focus");
  await act(async () => release!()); await flush();
  assert.notEqual(mapProps?.focus?.locationId, saved.locationId);
  assert.ok(dom.document.querySelector('[aria-label="岗位办公地点批量核对面板"]'));
});

test("a batch's exact saved office is rechecked and highlighted while its reading column and map stay mounted", async () => {
  mock.method(dom.HTMLElement.prototype, "getBoundingClientRect", () => new dom.DOMRect(0, 0, 1100, 650));
  const data = createAtlasDemo();
  data.jobs.forEach(job => { job.workMode = "on-site"; });
  data.locations.forEach((location, index) => { location.kind = "office"; location.precision = "address";
    location.coordinates = { latitude: 31 + index / 1000, longitude: 121 + index / 1000, coordinateSystem: "WGS84" }; });
  installWorkspaceFetch(async (url, init) => {
    if (new URL(String(url)).pathname !== "/api/v1/jobs/address-enrichment/plan") return sourceResponse(data);
    const input = JSON.parse(String(init!.body)) as { jobIds: string[]; expectedRevision: number };
    const items = input.jobIds.map(id => {
      const job = data.jobs.find(value => value.id === id)!, company = data.companies.find(value => value.id === job.companyId)!;
      return { jobId: id, title: job.title.value, companyId: company.id, companyName: company.names[0]!, status: "office-ready" as const,
        currentOffice: data.locations.filter(location => job.locationIds.includes(location.id)), pendingLocationIds: [], sourceStreetTargets: [],
        exactPlatformTargets: [], ownedOfficialTargets: [], companyLookup: { companyName: company.names[0]!, association: "unverified" as const, strength: "weak" as const },
        truncated: false, warnings: [] };
    });
    const plan: AddressEnrichmentPlan = { schemaVersion: 1, snapshotRevision: input.expectedRevision, requestedJobs: items.length,
      processedJobs: items.length, truncated: false, items, warnings: [] };
    return sourceResponse(plan);
  });
  await render(true, false); await connectFixture();
  const grid = dom.document.querySelector(".atlas-main-grid")!, map = grid.querySelector("[data-map-probe]"), mounts = mapMounts;
  await flush(() => button("核对当前页办公地点").click());
  await waitFor(() => !!dom.document.querySelector('[aria-label="关闭批量地址核对"]'), "batch reading");
  await flush(() => button("读取所选岗位的办公地点").click());
  await flush(() => button("核对具体办公点").click());
  await waitFor(() => Boolean(officeProps), "batch nested office review");
  const props = officeProps!, saved = structuredClone(data); saved.revision++;
  const job = saved.jobs.find(value => value.id === props.jobId)!, source = saved.locations.find(value => value.id === props.location.id)!;
  saved.locations[saved.locations.indexOf(source)] = applyOfficeAddressConfirmation(source, { id: "synthetic-batch-office-save", kind: "confirm",
    jobId: job.id, listingId: job.listingIds[0]!, locationId: source.id, actorScope: "synthetic-owner", at: officeAt, revision: saved.revision,
    reason: "Synthetic batch explicit office review", sourceLocation: source, proposal: officeProposal });
  await act(async () => props.onSnapshot(AtlasDatasetSchema.parse(saved)));
  await waitFor(() => mapProps?.focus?.locationId === source.id, "batch saved office focus");
  assert.equal(mapProps!.focus!.jobId, job.id); assert.equal(mapProps!.focus!.zoom, 16.5);
  assert.equal(mapProps!.focus!.positionBasis, "office-confirmation"); assert.equal(mapProps!.selectedJobId, job.id);
  assert.equal(mapProps!.focus!.latitude, officeProposal.coordinates.latitude);
  assert.equal(mapProps!.focus!.longitude, officeProposal.coordinates.longitude);
  assert.ok(dom.document.querySelector('[aria-label="岗位办公地点批量核对面板"]'));
  assert.equal(grid.querySelector("[data-map-probe]"), map); assert.equal(mapMounts, mounts); assert.equal(grid.querySelectorAll('[data-workbench-pane]:not([hidden])').length, 2);
});

test("resume prefill bar displays smart keywords from active resume and pre-fills search criteria", async () => {
  const fetcher = installWorkspaceFetch(async () => { throw new Error("A résumé keyword chip cannot start collection"); });
  const mockResume: ProjectedResume = {
    locale: "zh",
    templateId: "zh-classic",
    profile: {
      displayName: "测试候选人",
      headline: "全栈技术专家",
      education: "本科",
      location: "北京市海淀区",
      email: "test@example.com",
      phone: "13800000000",
      links: [],
      targetRoles: ["全栈技术专家"],
      traits: [],
    },
    skills: ["全栈技术专家", "React", "Next.js", "TypeScript"],
    experiences: [],
  };

  await render(true, true, mockResume);
  await act(async () => { button("筛选与设置").click(); });
  const dialog = dom.document.querySelector("dialog.atlas-workspace-controls[open]")!;
  const requestsBeforePrefill = fetcher.mock.callCount();
  const prefillBar = dialog.querySelector(".atlas-resume-prefill-bar")!;
  assert.ok(prefillBar, "Resume prefill is reachable in the settings dialog");

  const prefillBtn = prefillBar.querySelector<HTMLButtonElement>(".atlas-prefill-btn");
  assert.ok(prefillBtn, "Prefill button exists");
  await flush(() => prefillBtn!.click());

  const searchInput = dom.document.querySelector<HTMLInputElement>('input[aria-label="搜索地图岗位"]')!;
  assert.equal(searchInput.value, "全栈技术专家");
  assert.match(prefillBar.querySelector('[role="status"]')?.textContent ?? "", /全栈技术专家/);

  const provinceSelect = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作省份"]')!;
  assert.equal(provinceSelect.value, "11");

  const chipButtons = [...dom.document.querySelectorAll<HTMLButtonElement>(".atlas-chip-btn")];
  assert.ok(chipButtons.length >= 2, "Expected at least 2 recommendation chips");
  assert.equal(chipButtons.filter(chip => chip.textContent?.trim() === "全栈技术专家").length, 1);

  const reactChip = chipButtons.find(btn => btn.textContent?.includes("React"));
  assert.ok(reactChip, "React chip found");
  assert.equal(reactChip.getAttribute("aria-pressed"), "false");
  await flush(() => reactChip!.click());
  assert.equal(searchInput.value, "React");
  assert.equal(reactChip.getAttribute("aria-pressed"), "true");
  assert.equal(fetcher.mock.callCount(), requestsBeforePrefill, "prefill and skill chips are local filters only");
});

test("the command area can fold while keeping map mounted and restoring the same search criteria", async () => {
  await render();
  assert.equal(dom.document.querySelector('dialog.atlas-workspace-controls'), null);
  assert.equal(dom.document.querySelector<HTMLElement>('.atlas-workspace-controls')?.hidden, true);
  const input = dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!;
  await flush(() => changeInput(input, "C#"));
  const mounted = mapMounts;
  await act(async () => { button("筛选与设置").click(); });
  const controls = dom.document.querySelector<HTMLDialogElement>('dialog.atlas-workspace-controls')!;
  assert.equal(controls.open, true);
  assert.equal(controls.querySelector(".atlas-resume-prefill-bar"), null, "there is no prefill section without résumé data");
  assert.deepEqual([...controls.querySelectorAll(".atlas-data-controls summary")].map(summary => summary.textContent?.trim()), ["索引工具", "地图与连接"]);
  assert.equal(mapMounts, mounted);
  await act(async () => { controls.querySelector<HTMLButtonElement>('[aria-label="关闭筛选与设置"]')!.click(); });
  assert.equal(dom.document.querySelector('dialog.atlas-workspace-controls'), null);
  assert.equal(dom.document.querySelector<HTMLElement>('.atlas-workspace-controls')?.hidden, true);
  assert.equal(input.value, "C#");
});

test("a live index with no exact office coordinates shows the coverage gap and an address action inside the visible pane", async () => {
  const data = searchFixture();
  installWorkspaceFetch(async () => new Response(JSON.stringify({ ok: true, requestId: "address-gap-fixture", value: data })));
  await render();
  await connectFixture();
  const coverage = dom.document.querySelector('[aria-label="地图地址覆盖"]');
  assert.ok(coverage);
  assert.ok(coverage.closest(".atlas-workbench-pane:not([hidden])"));
  assert.match(coverage.textContent!, /22 个岗位/);
  assert.match(coverage.textContent!, /缺少办公坐标/);
  assert.ok(coverage.querySelector("button")?.textContent?.includes("核对本页地址"));
});

test("publication filters the full index before pagination and maps only matched jobs", async () => {
  const data = syntheticAtlas(40, "MapReview");
  const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
  data.jobs.forEach((job,index) => { job.title.value = `Synthetic visibility ${index}`; job.updatedAt = index === 39 ? old : recent; });
  data.observations.forEach((obs,index) => { obs.sourcePublishedAt = index === 39 ? recent : old; });
  Object.assign(data.locations[39]!, { precision: "address", countryCode: "CN",
    coordinates: { latitude: 31.25, longitude: 121.45, coordinateSystem: "WGS84" } });
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 30, "first page of synthetic jobs");
  const sort = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位排序"]')!;
  await flush(() => { sort.value = "updated"; sort.dispatchEvent(new dom.Event("change", { bubbles: true })); });

  await flush(() => button("3天内").click());
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 1, "filtered index page");
  assert.ok(jobCard("Synthetic visibility 39"));
  assert.deepEqual(new Set(mapProps!.buckets.flatMap(bucket => bucket.jobIds)), new Set([data.jobs[39]!.id]));
  assert.equal(dom.document.querySelector(".atlas-pager"), null);
  const precision = dom.document.querySelector('[aria-label="办公地点定位精度"]')!;
  assert.equal(precision.querySelector('[aria-live="polite"]')?.textContent, "1 / 1 岗已定位");
  assert.equal(precision.querySelector('[data-grade="address"]')?.closest("button")?.querySelector("b")?.textContent, "1");
});

test("live collection keeps office points when index is sorted by distance", async () => {
  const data = createAtlasDemo();
  const pageUrl = "https://www.liepin.com/zhaopin/?key=Rust";
  const url = "https://www.liepin.com/job/123456789.shtml";
  const title = "Synthetic live Rust role";

  const job = data.jobs.find(job=>job.locationIds.some(id=>data.locations.find(loc=>loc.id===id)?.countryCode==="US"))!;
  const company = data.companies.find(entry => entry.id === job.companyId)!.names[0]!;
  const loc = data.locations.find(loc=>job.locationIds.includes(loc.id))!;
  loc.precision="address"; loc.coordinates={latitude:40.7,longitude:-74.,coordinateSystem:"WGS84"};
  job.title.value=title;
  const listing = data.listings.find(row=>job.listingIds.includes(row.id))!;
  listing.canonicalUrl=url;
  dom.localStorage.setItem("better-me:atlas-anchor:v1",JSON.stringify({ref:"synth-anchor",latitude:40.68,longitude:-74.,coordinateSystem:"WGS84"}));
  let captures = 0;
  installWorkspaceFetch(async (request, init) => {
    const path = new URL(String(request), dom.location.href).pathname;
    if (path === "/api/jd/search-session") {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.action, "live-batch-search-stream");
      captures++;
      const result = {
        provider: "liepin", platform: "猎聘", pageUrl, status: "ready", rawCardCount: 1, warnings: [],
        cards: [{ platform: "猎聘", url, title, company, locationText: "United States", cardText: `${title} ${company} United States`,
          evidence: { pageUrl, cardSelector: ".synthetic-card", fields: [
            { field: "url", selector: "a", text: url }, { field: "title", selector: ".title", text: title },
            { field: "company", selector: ".company", text: company },
          ] } }],
        coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500,
          stopReason: "exhausted", partial: false },
      };
      const streamEvents = [
        { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
        { type: "provider-start", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
        { type: "provider-progress", provider: "liepin", platform: "猎聘", pagesVisited: 1, scrollSteps: 0, cardsCaptured: 1, pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
        { type: "provider-result", result },
        { type: "complete", capturedAt: "2026-10-26T00:00:00.000Z", providers: ["liepin"] },
      ];
      return new Response(streamEvents.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    }
    if (path === "/api/v1/jobs/reviewed-cards/preview") {
      // A live receipt remains visible even when this isolated fixture declines
      // local indexing. No source/job repository is accessed by this UI test.
      return Response.json({ ok: false, requestId: "synthetic-import-declined",
        error: { code: "invalid-input", message: "Synthetic fixture does not import cards." } }, { status: 422 });
    }
    assert.equal(path, "/api/v1/dataset/export");
    return sourceResponse(data);
  }, undefined, "ready");
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Rust"));
  const country = dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!;
  await flush(() => { country.value = "US"; country.dispatchEvent(new dom.Event("change", { bubbles: true })); });

  const sort = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位排序"]')!;
  await flush(() => { sort.value="distance"; sort.dispatchEvent(new dom.Event("change",{bubbles:true})); });
  assert.equal(mapProps!.buckets.length,1);
  await flush(() => button("全网重新抓取").click());
  assert.equal(captures, 0, "the platform shortcut only previews the scope");
  await flush(() => button("确认开始采集").click());
  await waitFor(() => Boolean(dom.document.querySelector(".atlas-live-harvest-results") && mapProps!.buckets.length === 1), "live receipt and original mapped job");
  assert.doesNotMatch(dom.document.body.textContent!, /请先设置本次查询的本地距离参照点/);
  assert.equal(captures, 1);
  assert.match(dom.document.querySelector(".atlas-results-heading h2")!.textContent!, /本轮已入库岗位.*1/);
  assert.match(dom.document.querySelector(".atlas-job-card")?.textContent ?? "", /Synthetic live Rust role/);
  const originalCards = dom.document.querySelector<HTMLDetailsElement>(".atlas-live-card-fold");
  assert.ok(originalCards && !originalCards.open, "source cards remain a separate, collapsed receipt");
  await flush(() => button("查看原站卡片").click());
  assert.equal(originalCards.open, true);
  assert.match(dom.document.querySelector(".atlas-live-harvest-card h4")!.textContent!, /Synthetic live Rust role/);
});

test("after platforms settle a slow configured source can be stopped without cancelling the platform report", async () => {
  const before = searchFixture(true);
  let stopped = false;
  let captures = 0, configuredWrites = 0;
  installWorkspaceFetch(async (url, init) => {
    const path = new URL(String(url), dom.location.href).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(before);
    if (path === "/api/v1/sources/atlas-demo/sync") {
      configuredWrites++;
      return new Promise((_, reject) => {
        init!.signal!.addEventListener("abort", () => { stopped = true; reject(init!.signal!.reason); }, { once: true });
      });
    }
    assert.equal(path, "/api/jd/search-session");
    captures++;
    const result = { provider: "liepin", platform: "猎聘", pageUrl: "https://www.liepin.com/zhaopin/?key=Rust",
      status: "verification_required", cards: [], rawCardCount: 0, warnings: [],
      coverage: { pagesVisited: 0, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: "gate", partial: true, failureKind: "verification" } };
    const events = [{ type: "provider-result", result }, { type: "complete", capturedAt: "2026-11-25T01:00:00.000Z", providers: ["liepin"] }];
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
  }, undefined, "ready");
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Rust"));
  await openCollection();
  await waitFor(() => dom.document.querySelector<HTMLSelectElement>("#atlas-collection-channel")?.value === "both", "both collection channels");
  assert.equal(captures + configuredWrites, 0, "confirming is the first action allowed to dispatch");
  await act(async () => button("确认开始采集").click());
  await waitFor(() => Boolean(dom.document.querySelector(".atlas-harvest-progress.is-settled")?.textContent?.includes("需要安全验证")), "platform finishes before the other source");
  assert.match(dom.document.querySelector(".atlas-acquisition.is-inline")!.textContent!, /已返回 0 \/ 1 个来源回执/);
  await flush(() => button("停止采集").click());
  assert.ok(stopped);
  assert.equal(captures, 1);
  assert.equal(configuredWrites, 1);
  assert.equal(button("重新实时抓取").disabled, false);
  assert.match(dom.document.querySelector(".atlas-harvest-progress")!.textContent!, /需要安全验证/);
  assert.doesNotMatch(dom.document.querySelector(".atlas-harvest-progress")!.textContent!, /已请求停止本轮采集/);
});

test("platform-only retry after disconnect never adds configured sources or retains a previous login gate", async () => {
  const before = searchFixture(true);
  let calls = 0;
  installWorkspaceFetch(async (url) => {
    const path = new URL(String(url), dom.location.href).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(before);
    assert.equal(path, "/api/jd/search-session");
    if (++calls > 1) throw new Error("Synthetic stream disconnected");
    const result = { provider: "liepin", platform: "猎聘", pageUrl: "https://www.liepin.com/zhaopin/?key=Rust",
      status: "login_required", cards: [], rawCardCount: 0, warnings: [],
      coverage: { pagesVisited: 0, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: "gate", partial: true, failureKind: "login" } };
    const events = [{ type: "provider-result", result }, { type: "complete", capturedAt: "2026-10-28T00:00:00.000Z", providers: ["liepin"] }];
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
  }, undefined, "ready");
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Rust"));
  await flush(() => button("全网重新抓取").click());
  await flush(() => button("确认开始采集").click());
  assert.ok(dom.document.querySelector(".atlas-intervene-banner"));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="处理猎聘登录"]')!.click());
  assert.equal(dom.document.activeElement?.getAttribute("data-platform-search"), "liepin");
  assert.equal(calls, 1, "review must not revisit the source");
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭筛选与设置"]')!.click());
  await flush(() => button("重新实时抓取").click());
  await flush(() => button("确认开始采集").click());
  assert.equal(calls, 2);
  assert.ok(!dom.document.querySelector(".atlas-intervene-banner"), "discard the previous login prompt");
  await flush(() => dom.document.querySelector<HTMLButtonElement>(".atlas-source-status-btn.is-retry")!.click());
  assert.equal(dom.document.querySelector<HTMLSelectElement>("#atlas-collection-channel")?.value, "platforms");
  assert.equal(calls, 2);
});

test("a mixed collection preserves confirmed official jobs in the default map and list when a platform needs login", async () => {
  const before = searchFixture(true);
  const after = syntheticAtlas(1, "official-mixed");
  after.revision = 2;
  after.sources = [before.sources[0]!];
  after.listings[0]!.sourceId = after.sources[0]!.sourceId;
  const jobId = after.jobs[0]!.id;
  let syncs = 0, captures = 0, accountChecks = 0;
  installWorkspaceFetch(async (url, init) => {
    const path = new URL(String(url), dom.location.href).pathname;
    if (path === "/api/v1/dataset/export") return sourceResponse(syncs ? after : before);
    if (path === "/api/v1/sources/atlas-demo/sync") {
      syncs++;
      const receipt = sourceReceipt(JSON.parse(String(init?.body)).scope);
      return sourceResponse({ ...receipt, run: { ...receipt.run, status: "completed",
        summary: { records: 1, added: 1, changed: 0, unchanged: 0, pages: 1, partial: false, confirmedJobIds: [jobId] } } });
    }
    if (path === "/api/jd/embedded-accounts") {
      assert.deepEqual(JSON.parse(String(init?.body)), { action: "list" });
      accountChecks++;
      return new Response(null, { status: 501 });
    }
    assert.equal(path, "/api/jd/search-session");
    assert.equal(JSON.parse(String(init?.body)).action, "live-batch-search-stream");
    captures++;
    const result = { provider: "liepin", platform: "猎聘", pageUrl: "https://www.liepin.com/zhaopin/?key=C%23",
      status: "login_required", cards: [], rawCardCount: 0, warnings: [],
      coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 1, cardLimit: 500, stopReason: "gate", partial: true, failureKind: "login" } };
    const events = [{ type: "provider-result", result }, { type: "complete", capturedAt: "2026-11-25T01:00:00.000Z", providers: ["liepin"] }];
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
  }, undefined, "ready");
  await render(true, false); await connectFixture();
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "C#"));
  await openCollection();
  await waitFor(() => dom.document.querySelector<HTMLSelectElement>("#atlas-collection-channel")?.value === "both", "both collection channels");
  await flush(() => button("确认开始采集").click());
  await waitFor(() => !button("采集新岗位").disabled && Boolean(dom.document.querySelector(".atlas-job-card")), "official job in the default collection list");
  assert.equal(syncs, 1);
  assert.ok(captures > 0);
  assert.match(dom.document.querySelector(".atlas-results-heading h2")!.textContent!, /本轮已入库岗位.*1/);
  assert.deepEqual(mapProps?.buckets.flatMap(bucket => bucket.jobIds), [jobId]);
  assert.match(dom.document.querySelector(".atlas-harvest-progress")!.textContent!, /登录/);
  const gate = dom.document.querySelector(".atlas-intervene-banner")!;
  assert.match(gate.textContent!, /后台采集已暂停.*BetterMe 桌面版/);
  assert.doesNotMatch(gate.textContent!, /置顶本轮招聘窗口|已完成，继续上次采集/);
  await flush(() => button("手动导入岗位").click());
  await waitFor(() => Boolean(dom.document.querySelector(".recruitment-accounts-dialog")), "manual import stays in the workspace");
  assert.equal(accountChecks, 1);
});

test("an office selection disappears with its pin after a newer index removes its coordinates", async () => {
  const before = syntheticAtlas(5, "retired-office");
  before.revision = 21;
  before.locations[0]!.raw = "上海浦东办公园区（合成旧址）";
  const after = structuredClone(before);
  after.revision = 22;
  after.locations[0]!.raw = "上海（仅有城市）";
  delete after.locations[0]!.coordinates;
  after.locations[0]!.precision = "city";
  let latest = before;
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(latest)));
  await render(true, false); await connectFixture();
  await waitFor(() => mapProps?.buckets.length === 2, "two office pins");
  const selected = mapProps!.buckets.find(bucket => bucket.jobIds.includes(before.jobs[0]!.id))!;
  await flush(() => mapProps!.onPick!(selected));
  assert.match(resultsHeading(), /浦东办公园区/);
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);

  latest = after;
  await flush(() => button("重新读取索引").click());
  await waitFor(() => mapProps?.buckets.length === 1 && dom.document.querySelectorAll(".atlas-job-card").length === 5, "new revision and unscoped list");
  assert.equal(mapProps!.selectedBucketId, undefined);
  assert.doesNotMatch(resultsHeading(), /浦东办公园区/);
});

test("a selected office ties pay, saved rentals, nearby hiring and transport to the same workplace", async () => {
  const data = syntheticAtlas(5, "decision"), job = data.jobs[0]!, first = data.locations[0]!;
  first.streetAddress = "合成园区东门";
  const second = { ...structuredClone(first), id: "decision-west", streetAddress: "合成园区西址",
    coordinates: { latitude: 39.9, longitude: 116.4, coordinateSystem: "WGS84" as const } };
  data.locations.push(second);
  job.locationIds.push(second.id);
  const listing = data.listings[0]!;
  listing.locationIds = [...job.locationIds];
  const basePay = createAtlasDemo().compensations[0]!;
  data.compensations = [first, second].map((office, index) => ({ ...basePay, id: `decision-pay-${index}`,
    raw: `合成薪资记录 ${index}`, evidence: first.evidence, locationIds: [office.id] }));
  job.compensationIds = data.compensations.map(pay => pay.id);
  listing.compensationIds = [...job.compensationIds];
  const neighbor = data.jobs[4]!;
  neighbor.status = "open";
  data.companies[4]!.names = ["合成近邻企业"];
  Object.assign(data.observations[4]!, { availability: "open", availabilityMethod: "detail-explicit", availabilityVerifiedAt: neighbor.updatedAt });
  dom.localStorage.setItem("better-me:atlas-anchor:v1", JSON.stringify({ ref: "synthetic-home", ...first.coordinates }));
  dom.localStorage.setItem("better-me:atlas-housing-shortlist:v1", JSON.stringify([
    { id: "east", title: "东房源", communityName: "东房源", coordinates: first.coordinates, monthlyRentCny: 5100, createdAt: job.updatedAt, updatedAt: job.updatedAt },
    { id: "west", title: "西房源", communityName: "西房源", coordinates: second.coordinates, monthlyRentCny: 6200, createdAt: job.updatedAt, updatedAt: job.updatedAt },
    { id: "missing", title: "无坐标房源", communityName: "无坐标房源", monthlyRentCny: 1, createdAt: job.updatedAt, updatedAt: job.updatedAt },
  ]));
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  const context = () => dom.document.querySelector<HTMLElement>('[aria-label="所选工作地点"]');
  const openOffice = async (locationId: string) => {
    const bucket = mapProps!.buckets.find(entry => entry.locationIds.includes(locationId))!;
    await flush(() => { mapProps!.onPick!(bucket); mapProps!.onActivateBucket!(bucket); });
    await waitFor(() => context()?.querySelector("h3")?.textContent === bucket.label, "matching office decision details");
  };
  const nearby = async () => {
    const details = context()!.querySelector<HTMLDetailsElement>(".atlas-office-neighbors")!;
    await flush(() => { details.open = true; details.dispatchEvent(new dom.Event("toggle")); });
    return details.textContent!;
  };
  await openOffice(first.id);
  assert.match(context()!.textContent!, /当前筛选 1 个岗位.*我的住处.*直线 0 m.*东房源.*5,100/);
  assert.doesNotMatch(context()!.textContent!, /无坐标房源|西房源|6,200/);
  assert.match(dom.document.querySelector(".atlas-job-detail-opening")!.textContent!, /合成薪资记录 0/);
  assert.doesNotMatch(dom.document.querySelector(".atlas-job-detail-opening")!.textContent!, /合成薪资记录 1/);
  assert.match(await nearby(), /合成近邻企业/);
  assert.ok(context()!.querySelector('[aria-label="查看公共交通与生活配套"]'));
  await openOffice(second.id);
  assert.match(context()!.textContent!, /西房源.*6,200/);
  assert.doesNotMatch(context()!.textContent!, /东房源|5,100/);
  assert.match(dom.document.querySelector(".atlas-job-detail-opening")!.textContent!, /合成薪资记录 1/);
  assert.doesNotMatch(dom.document.querySelector(".atlas-job-detail-opening")!.textContent!, /合成薪资记录 0/);
  assert.doesNotMatch(await nearby(), /合成近邻企业/);
});

test("a nearby company's open-office action scopes the query to confirmed job and location IDs", async () => {
  const data = syntheticAtlas(4, "nearby-office");
  const office = data.locations[0]!;
  const company = data.companies[0]!;
  const job = data.jobs[0]!;
  office.streetAddress = "浦东合成路88号";
  job.status = "open";
  Object.assign(data.observations[0]!, { availability: "open", availabilityMethod: "detail-explicit",
    availabilityVerifiedAt: data.observations[0]!.fetchedAt });
  job.title.value = "合成办公点开发岗";
  const remoteOffice = data.locations[1]!;
  Object.assign(remoteOffice, { countryCode: "CN", city: "北京", precision: "address",
    coordinates: { latitude: 39.9, longitude: 116.4, coordinateSystem: "WGS84" } });
  job.locationIds.push(remoteOffice.id);

  const otherOfficeJob = data.jobs[2]!;
  otherOfficeJob.companyId = company.id;
  otherOfficeJob.status = "open";
  otherOfficeJob.locationIds = [remoteOffice.id];
  data.listings[2]!.locationIds = [remoteOffice.id];
  Object.assign(data.observations[2]!, { availability: "open", availabilityMethod: "detail-explicit",
    availabilityVerifiedAt: data.observations[2]!.fetchedAt });
  const unresolved = data.jobs[3]!;
  unresolved.companyId = company.id;
  unresolved.locationIds = [office.id];

  installWorkspaceFetch(async input => {
    if (new URL(String(input), dom.location.href).pathname === "/api/network/nearby-companies") {
      return Response.json({ ok: true, companies: [{
        id: "synthetic-nearby-poi", name: company.names[0], longitude: office.coordinates!.longitude,
        latitude: office.coordinates!.latitude, streetAddress: office.streetAddress,
      }] });
    }
    return sourceResponse(AtlasDatasetSchema.parse(data));
  });
  await render(true, false); await connectFixture();
  await flush(() => mapProps!.onScanViewportArea!({ latitude: office.coordinates!.latitude, longitude: office.coordinates!.longitude }));
  await waitFor(() => mapProps?.nearbyCompanies?.some(item => item.id === "synthetic-nearby-poi" && item.officeJobs?.jobIds[0] === job.id) === true, "office evidence at the nearby POI");

  const found = mapProps!.nearbyCompanies!.find(row => row.id === "synthetic-nearby-poi")!;
  const beforeSearch = dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!;
  for (const request of [
    () => mapProps!.onHarvestNearbyCompanyJobs!(found),
    () => mapProps!.onSearchNearbyCompanyJobs!({ ...found, officeJobs: undefined }),
  ]) {
    await flush(request);
    const modal = dom.document.querySelector("dialog.atlas-settings[open]")!;
    assert.equal(modal.querySelector("h2")?.textContent, "采集新岗位");
    assert.equal(modal.querySelector(".atlas-collection-scope dd")?.textContent, found.searchKeyword);
    assert.equal(beforeSearch.value, "", "a company preview cannot replace the current search");
    await flush(() => button("暂不采集").click());
    assert.equal(beforeSearch.value, "");
    assert.equal(button("采集新岗位").disabled, false);
  }

  await flush(() => button("查看此处 1 个在招岗").click());
  await waitFor(() => mapProps?.buckets.length === 1 && dom.document.querySelectorAll(".atlas-job-card").length === 1, "the nearby office query");
  assert.deepEqual(mapProps!.buckets[0]!.jobIds, [job.id]);
  assert.deepEqual(mapProps!.buckets[0]!.locationIds, [office.id]);
  assert.ok(jobCard(job.title.value));
  assert.equal(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')?.value, "");
});

test("the cold results pane uses the same wrapping MNC toolbar when detailed filters wake up", async () => {
  await render(false, false, undefined, undefined, false);
  const toolbar = dom.document.querySelector(".atlas-mnc-views");
  assert.ok(toolbar);
  const buttons = [...toolbar.querySelectorAll("button")];
  assert.deepEqual(buttons.map(item => item.textContent?.trim()), ["在华外企", "可远程 APAC", "海外岗位"]);
  assert.equal(dom.document.querySelector(".atlas-quick-filters-inner"), null);

  await render(true, false, undefined, undefined, false);
  await waitFor(() => Boolean(dom.document.querySelector(".atlas-quick-filters-inner")), "deferred filters");
  assert.equal(dom.document.querySelector(".atlas-mnc-views"), toolbar);
  buttons.forEach((item, index) => assert.equal(toolbar.querySelectorAll("button")[index], item));
});

test("MNC views, persistent region/country sub-filters, signal filters and honest empty controller state work end to end", async () => {
  const data = createAtlasDemo();
  // Enrich a subset of jobs with explicit foreign decision signals and APAC remote eligibility.
  const shanghaiSe = data.jobs[0]!; // SE controller, CN-SH
  shanghaiSe.description += "\nFull-time, permanent role. Hybrid 3 days in office. Report directly to a global manager at our Shanghai R&D center.";
  const shenzhenUs = data.jobs[2]!; // US controller, CN-GD
  shenzhenUs.title.value = "AI 平台工程师（外包）";
  shenzhenUs.description += "\n本岗位性质为人力外包，驻场办公。";
  const singaporeSg = data.jobs[11]!; // SG controller, SG
  singaporeSg.workMode = "remote";
  singaporeSg.remoteEligibleRegions = ["China", "APAC"];
  singaporeSg.description += "\nPermanent remote role collaborating daily with global teams.";
  const seattleUs = data.jobs[16]!; // US controller, US
  seattleUs.workMode = "remote";
  seattleUs.remoteEligibleRegions = ["US Only"];

  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false);
  await connectFixture();

  // 1. 在华外企 view: domestic locations AND verified non-mainland controllers (SE, US, DE, FR, HK in China + HK).
  await flush(() => button("在华外企").click());
  const chinaMncCount = dom.document.querySelectorAll(".atlas-job-card").length;
  assert.equal(chinaMncCount, 6, "5 mainland foreign-controller jobs + 1 HK foreign-controller job in domestic market");
  assert.ok(dom.document.querySelector('[aria-label="外企控股地区"]'), "region group sub-filters appear under 在华外企");

  // 2. Clicking a region group (欧企) narrows results AND keeps region + country pills visible!
  await flush(() => button("欧企").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 3, "SE, DE, FR in China");
  assert.ok(button("美企"), "region pills must stay visible after selecting a region group");
  assert.ok(button("欧企").classList.contains("active"));
  assert.ok(button("德国"), "country pills must stay visible after selecting a region group");

  // 3. Clicking a specific country (德国) keeps BOTH region group and country pills visible (fixes disappearing quirk).
  await flush(() => button("德国").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  assert.ok(button("德国").classList.contains("active"));
  assert.ok(button("欧企"), "region pills stay visible after selecting a specific country");
  assert.ok(button("美国"), "other country pills stay visible after selecting a specific country");

  // Toggle 德国 off returns to all 在华外企 without closing sub-filter bar.
  await flush(() => button("德国").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 6);

  // 4. Signal quick-filters inside #atlas-quick-filters.
  const toggleFilters = () => dom.document.querySelector<HTMLButtonElement>('[aria-controls="atlas-quick-filters"]')!;
  await act(async () => { toggleFilters().click(); });
  await flush(() => button("排除外包").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 5, "excludes contractor role");
  await flush(() => button("仅正编").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1, "matches only explicit FTE in 在华外企");
  await flush(() => button("JD 明示混合办公").click());
  await flush(() => button("英文环境").click());
  await flush(() => button("研发中心").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  assert.match(dom.document.querySelector(".atlas-job-card")!.textContent!, /混合·3天到岗/);

  // Collapsed summary shows active filter pills and resets cleanly.
  await act(async () => { toggleFilters().click(); });
  assert.match(dom.document.querySelector(".atlas-collapsed-filter-summary")!.textContent!, /仅正编/);
  assert.match(dom.document.querySelector(".atlas-collapsed-filter-summary")!.textContent!, /JD 明示混合办公/);
  await flush(() => button("重置").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22);

  // 5. 可远程 APAC view: foreign controller + remote + China/APAC eligibility (excludes US-only remote).
  await flush(() => button("可远程 APAC").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  assert.match(dom.document.querySelector(".atlas-job-card")!.textContent!, /Platform Engineer/);

  // 6. 海外岗位 view: overseas work locations only.
  await flush(() => button("海外岗位").click());
  const overseasCount = dom.document.querySelectorAll(".atlas-job-card").length;
  assert.equal(overseasCount, 11, "11 overseas jobs outside CN/HK/MO/TW");
  await flush(() => button("海外岗位").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22);
});

test("MNC view shows honest missing-evidence copy when snapshot has zero verified controllers", async () => {
  const data = searchFixture(false); // all companies have verification: "unknown"
  installWorkspaceFetch(async () => sourceResponse(data));
  await render(true, false);
  await connectFixture();
  await flush(() => button("在华外企").click());
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 0);
  assert.match(
    dom.document.querySelector(".atlas-mnc-empty-note")?.textContent ?? "",
    /缺控股来源证据，不能按品牌或工作地点猜测/,
  );
  assert.match(
    dom.document.querySelector(".atlas-empty-controller-evidence")?.textContent ?? "",
    /缺控股来源证据，不能按品牌或工作地点猜测/,
  );
});

test("map coverage distinguishes city coordinates, unmapped text, and remote workplaces", async () => {
  const data = syntheticAtlas(4, "map-basis");
  const coordinates = data.locations[0]!.coordinates!;
  Object.assign(data.locations[0]!, { precision: "city", city: "上海" });
  Object.assign(data.locations[1]!, { streetAddress: "合成路 11 号", precision: "address" });
  Object.assign(data.locations[2]!, { precision: "address", coordinates });
  Object.assign(data.locations[3]!, { precision: "region", coordinates });
  data.jobs[2]!.workMode = "remote";
  dom.localStorage.setItem("better-me:atlas-anchor:v1", JSON.stringify({ ref: "synthetic", latitude: 31.21, longitude: 121.41, coordinateSystem: "WGS84" }));
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 4, "four synthetic roles");
  assert.equal(mapProps!.buckets.length, 0);
  assert.deepEqual(mapProps!.cityReferences?.flatMap(it => it.jobIds), [data.jobs[0]!.id]);
  const summary = dom.document.querySelector('[aria-label="岗位上图范围"]')!;
  assert.match(summary.textContent!, /办公点\s*0.*仅城市\s*1.*未上图\s*3/);
  assert.match(dom.document.querySelector('[aria-label="地图地址覆盖"]')!.textContent!, /1 岗有街道地址待定位/);
  const sort = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位排序"]')!;
  assert.equal(sort.querySelector<HTMLOptionElement>('option[value="distance"]')!.disabled, true);
  await flush(() => mapProps!.onSelectCityReference!(mapProps!.cityReferences![0]!.id));
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 1, "city selection narrows the list");
  await flush(() => dom.document.querySelector<HTMLButtonElement>(".atlas-job-card")!.click());
  await flush(() => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape" })));
  assert.equal(mapProps!.selectedCityId, mapProps!.cityReferences![0]!.id);
  assert.equal(dom.document.querySelector('[aria-label="地图岗位详情"]'), null);
  await flush(() => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape" })));
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 4, "second Escape restores the full set");
  await flush(() => mapProps!.onSelectCityReference!(mapProps!.cityReferences![0]!.id));
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 1, "source city reference opens its jobs");
  await flush(() => { sort.value = "updated"; sort.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  await flush(() => summary.querySelector<HTMLButtonElement>('[data-grade="unmapped"]')!.click());
  await waitFor(() => dom.document.querySelectorAll(".atlas-job-card").length === 3, "only unmapped roles");
});

test("job discovery defaults to company variety, ranks keywords and keeps explicit recency", async () => {
  await render();
  const sort = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位排序"]')!;
  assert.equal(sort.value, "companies");
  const input = dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!;
  await flush(() => changeInput(input, "C#"));
  assert.equal(sort.value, "relevance");
  await flush(() => { sort.value = "updated"; sort.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await flush(() => changeInput(input, ""));
  assert.equal(sort.value, "updated");
});

test("distance sorting follows the current results, including the precision filter", async () => {
  const data = syntheticAtlas(3, "map-distance");
  dom.localStorage.setItem("better-me:atlas-anchor:v1", JSON.stringify({ ref: "synthetic", latitude: 31.21, longitude: 121.41, coordinateSystem: "WGS84" }));
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  await waitFor(() => mapProps?.buckets.length === 1, "one office");
  const sort = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位排序"]')!;
  const distanceOption = () => sort.querySelector<HTMLOptionElement>('option[value="distance"]')!;
  assert.equal(distanceOption().disabled, false);
  await flush(() => { sort.value = "distance"; sort.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(sort.value, "distance");
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="岗位上图范围"] [data-grade="unmapped"]')!.click());
  await waitFor(() => sort.value === "companies" && distanceOption().disabled, "distance must turn off when no locations remain");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 2);
});

test("radar distance is temporary and never replaces home or mutates saved commute anchors", async () => {
  const data = syntheticAtlas(5, "map-ephemeral");
  dom.localStorage.setItem("better-me:atlas-anchor:v1", JSON.stringify({ ref: "synthetic", latitude: 30.83, longitude: 121.1, coordinateSystem: "WGS84" }));
  installWorkspaceFetch(async input => new URL(String(input), dom.location.href).pathname === "/api/network/nearby-companies"
    ? Response.json({ ok: true, companies: [] }) : sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  await waitFor(() => mapProps?.buckets.length === 2, "two eligible workplaces");
  const stored = () => ["anchor","anchors","active-anchor-id"].map(name => dom.localStorage.getItem(`better-me:atlas-${name}:v1`));
  const original = stored();
  assert.ok(original[0]);
  await flush(() => mapProps!.onScanViewportArea!({ latitude: 31.204, longitude: 121.404 }));
  const scanBounds = mapProps!.bounds!;
  assert.ok(scanBounds && scanBounds[0] < 121.38 && scanBounds[2] > 121.428 && scanBounds[2] - scanBounds[0] < 0.06, "2.5km scan frames the radius, not just office pins");
  assert.equal(mapProps!.radarCenter?.radiusMeters, 2500);
  await flush(() => button("5km").click());
  assert.equal(mapProps!.radarCenter?.radiusMeters, 5000);
  assert.ok(mapProps!.bounds![2] - mapProps!.bounds![0] > 0.10);
  await flush(() => button("按距此排序岗位").click());
  assert.deepEqual(stored(), original);
  const sort = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位排序"]')!;
  assert.equal(sort.value, "distance");
  assert.match(dom.document.querySelector('.atlas-job-card-row')!.textContent!, /map-ephemeral-4/);
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="收起周边企业列表"]')!.click());
  assert.equal(mapProps!.radarCenter, undefined);
  assert.equal(mapProps!.nearbyCompanies, undefined);
  assert.notDeepEqual(mapProps!.bounds, scanBounds);
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="展开周边企业列表"]')!.click());
  assert.ok(mapProps!.radarCenter);
  await flush(() => button("岗位分布").click());
  assert.equal(mapProps!.radarCenter, undefined, "a deliberate reframe exits the radar without changing the search");
  const resultKey = mapProps!.framingKey;
  await flush(() => button("岗位分布").click());
  assert.notEqual(mapProps!.framingKey, resultKey, "manual panning can be undone even with an unchanged search");
  assert.equal(sort.value, "distance");
  await flush(() => button("结束临时排序").click());
  assert.deepEqual(stored(), original);
  assert.equal(sort.value, "companies");
  await flush(() => { sort.value = "distance"; sort.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.match(dom.document.querySelector('.atlas-job-card-row')!.textContent!, /map-ephemeral-0/);
});

test("a selection failure retains the map and waits for manual retry without showing zero matches", async () => {
  const target = await renderOfficeMap();
  const before = mapProps!.buckets;
  let calls = 0;
  pauseSnapshotQuery = async () => {
    if (++calls === 1) throw new Error("synthetic selected page unavailable");
  };
  await flush(() => mapProps!.onPick!(target));
  assert.strictEqual(mapProps!.buckets, before);
  assert.ok(resultsHeading().startsWith(target.label));
  assert.equal(calls, 1);
  assert.match(dom.document.querySelector(".atlas-job-list [role=alert]")?.textContent ?? "", /synthetic selected page unavailable/);
  assert.equal(dom.document.querySelector(".atlas-job-list .atlas-empty"), null);
  await flush(() => button("重试岗位查询").click());
  assert.equal(calls, 2);
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  assert.equal(dom.document.querySelector(".atlas-job-list [role=alert]"), null);
});

test("precision filters clear on reset and never reappear after a different map pick", async () => {
  const point = await renderOfficeMap();
  const cities = () => dom.document.querySelector<HTMLButtonElement>('[aria-label="岗位上图范围"] [data-grade="cityOnly"]')!;
  await flush(() => cities().click());
  assert.equal(cities().getAttribute("aria-pressed"), "true");
  await flush(() => mapProps!.onPick!(point));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="取消位置选择"]')!.click());
  assert.equal(cities().getAttribute("aria-pressed"), "false");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22);
  await flush(() => cities().click());
  await flush(() => button("筛选与设置").click());
  await flush(() => button("清除筛选").click());
  assert.equal(cities().getAttribute("aria-pressed"), "false");
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 22);
});

test("city reference selection excludes distance from a different office on the same posting", async () => {
  const data = syntheticAtlas(1, "atlas-multi-city");
  const city = { ...data.locations[0]!, id: "synthetic-city-ref", raw: "苏州市", city: "苏州市", precision: "city" as const,
    coordinates: { latitude: 31.3, longitude: 120.58, coordinateSystem: "WGS84" as const } };
  data.locations.push(city);
  data.jobs[0]!.locationIds.push(city.id);
  data.listings[0]!.locationIds!.push(city.id);
  dom.localStorage.setItem("better-me:atlas-anchor:v1", JSON.stringify({ ref: "synthetic", latitude: 31.21, longitude: 121.41, coordinateSystem: "WGS84" }));
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  const distance = () => dom.document.querySelector<HTMLOptionElement>('[aria-label="岗位排序"] option[value="distance"]')!;
  await waitFor(() => mapProps?.cityReferences?.length === 1 && !distance().disabled, "both placements of a multi-office job");
  const summary = dom.document.querySelector('[aria-label="岗位上图范围"]')!;
  assert.match(summary.textContent!, /办公点\s*1.*仅城市\s*0.*未上图\s*0/);
  const referenceId = mapProps!.cityReferences![0]!.id;
  await flush(() => mapProps!.onSelectCityReference!(referenceId));
  assert.equal(distance().disabled, true, dom.document.querySelector(".atlas-results")!.textContent!.slice(0,700));
  assert.match(dom.document.querySelector(".atlas-job-card")!.textContent!, /直线距离未知/);
  assert.doesNotMatch(dom.document.querySelector(".atlas-job-card")!.textContent!, /[0-9]\s*(?:米|公里|km)/);
  assert.match(dom.document.querySelector(".atlas-job-card")!.textContent!, /苏州市/);
  assert.equal(mapProps!.buckets.length, 1);
  await flush(() => mapProps!.onPick!(mapProps!.buckets[0]!));
  assert.equal(distance().disabled, false);
  assert.doesNotMatch(dom.document.querySelector(".atlas-job-card")!.textContent!, /苏州市/);
});

test("query recovery switches unsupported company sort once and keeps the chosen office when trying again", async () => {
  const target = await renderOfficeMap();
  let calls = 0;
  pauseSnapshotQuery = async () => {
    if (++calls === 1) throw new AtlasClientError("query-rejected", "查询条件不兼容");
  };
  await flush(() => mapProps!.onPick!(target));
  const sort = dom.document.querySelector<HTMLSelectElement>('[aria-label="岗位排序"]')!;
  assert.equal(sort.value, "updated");
  assert.ok(resultsHeading().startsWith(target.label));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  assert.match(dom.document.querySelector(".atlas-query-recovered")?.textContent ?? "", /最近更新/);
  await flush(() => button("重试企业交错").click());
  assert.equal(sort.value, "companies");
  assert.ok(resultsHeading().startsWith(target.label));
  assert.equal(dom.document.querySelectorAll(".atlas-job-card").length, 1);
  assert.equal(dom.document.querySelector(".atlas-query-recovered"), null);
});

test("query recovery bounds repeated rejections and offers fresh index and reset without a page reload", async () => {
  const target = await renderOfficeMap();
  let calls = 0;
  pauseSnapshotQuery = async () => {
    calls++;
    throw new AtlasClientError("query-rejected", "查询条件不兼容");
  };
  await flush(() => mapProps!.onPick!(target));
  assert.equal(calls, 2);
  const issue = dom.document.querySelector(".atlas-query-failure")!;
  assert.match(issue.textContent!, /重新读取索引/);
  assert.match(issue.textContent!, /重置筛选并查询/);
  assert.doesNotMatch(issue.textContent!, /已恢复/);
  pauseSnapshotQuery = undefined;
  await flush(() => button("重置筛选并查询").click());
  assert.equal(dom.document.querySelector(".atlas-query-failure"), null);
  assert.ok(dom.document.querySelectorAll(".atlas-job-card").length > 1);
});

async function renderCombinedFilterFixture() {
  const data = createAtlasDemo();
  // A US-controlled job lists both Seattle and Shanghai. A different US job is New York only.
  const mixed = data.jobs[16]!;
  mixed.title.value = "合成跨国岗位";
  const office = { ...data.locations[0]!, id: "shanghai-other-office", city: "Shanghai", raw: "Shanghai · Pudong" };
  data.locations.push(office);
  mixed.locationIds.push(office.id);
  data.listings[16]!.locationIds = [...mixed.locationIds];
  data.companies[0]!.ultimateControllers.value[0]!.kind = "joint";
  const remote = data.jobs[11]!;
  remote.workMode = "remote";
  remote.remoteEligibleRegions = ["APAC"];
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false);
  await connectFixture();
}

const combinedCards = () => [...dom.document.querySelectorAll(".atlas-job-card")];
const combinedCity = () => dom.document.querySelector<HTMLInputElement>('[aria-label="工作城市或地区关键词"]')!;
async function chooseCombinedField(label: string, value: string) {
  const select = dom.document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  assert.ok([...select.options].some(option => option.value === value && !option.disabled), `${label} · ${value}`);
  await flush(() => { select.value = value; select.dispatchEvent(new dom.Event("change", { bubbles: true })); });
}

test("combined filters keep a typed city before a China view, isolate offices and preserve explicit US control on removal", async () => {
  await renderCombinedFilterFixture();
  await flush(() => changeInput(combinedCity(), "上海"));
  await flush(() => button("在华外企").click());
  assert.equal(combinedCity().value, "上海");
  await flush(() => button("美企").click());
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /合成跨国岗位.*Shanghai/);
  assert.doesNotMatch(combinedCards()[0]!.textContent!, /西雅图|纽约|深圳/);
  await flush(() => button("在华外企").click());
  assert.equal(button("美企").getAttribute("aria-pressed"), "true");
  assert.equal(combinedCards().length, 1);
  await flush(() => changeInput(combinedCity(), ""));
  assert.equal(combinedCards().length, 3);
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="清除控股来源 · 美企"]')!.click());
  assert.equal(combinedCards().length, 22);
});

test("combined filters intersect country and city after US control and retain the exact scope on sort recovery", async () => {
  await renderCombinedFilterFixture();
  await flush(() => button("在华外企").click());
  await flush(() => button("美企").click());
  assert.equal(combinedCards().length, 2);
  assert.doesNotMatch(combinedCards().map(card => card.textContent).join(""), /西雅图|纽约/);
  await chooseCombinedField("工作国家或地区", "US");
  assert.equal(combinedCards().length, 0, "US offices cannot be in the China view");
  await chooseCombinedField("工作国家或地区", "CN");
  let requests = 0;
  pauseSnapshotQuery = async () => {
    if (++requests === 1) throw new AtlasClientError("query-rejected", "查询条件不兼容");
  };
  await flush(() => changeInput(combinedCity(), "Shenzhen"));
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /深圳/);
  assert.match(dom.document.querySelector(".atlas-query-recovered")?.textContent ?? "", /最近更新/);
  assert.equal(button("美企").getAttribute("aria-pressed"), "true");
  await flush(() => changeInput(combinedCity(), "北京"));
  assert.equal(combinedCards().length, 0);
});

test("combined filters retain selected country and region before MNC views and drop only implicit foreign scope", async () => {
  await renderCombinedFilterFixture();
  await chooseCombinedField("工作国家或地区", "CN");
  await flush(() => button("筛选与设置").click());
  await chooseCombinedField("筛选工作地区", "CN-GD");
  await flush(() => button("在华外企").click());
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!.value, "CN");
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="筛选工作地区"]')!.value, "CN-GD");
  assert.equal(combinedCards().length, 2);
  await flush(() => button("美企").click());
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /深圳/);
  await flush(() => button("美企").click());
  await flush(() => button("在华外企").click());
  assert.equal(dom.document.querySelector('[aria-label="外企控股地区"]'), null);
  assert.equal(combinedCards().length, 2);
});

test("combined filters apply the domestic hierarchy in either order and do not discard a province for overseas jobs", async () => {
  await renderCombinedFilterFixture();
  await flush(() => button("在华外企").click());
  await flush(() => button("美企").click());
  await flush(() => changeMarket("domestic"));
  assert.equal(button("在华外企").getAttribute("aria-pressed"), "true");
  await chooseCombinedField("工作省份", "44");
  await chooseCombinedField("工作城市", "4403");
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /深圳/);
  await flush(() => button("海外岗位").click());
  assert.equal(combinedCards().length, 0);
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="工作城市"]')!.value, "4403");
  await flush(() => button("在华外企").click());
  assert.equal(combinedCards().length, 1);
  assert.equal(button("美企").getAttribute("aria-pressed"), "true");
});

test("combined filters show separate controller and ownership pills and clear only the chosen constraint", async () => {
  await renderCombinedFilterFixture();
  await flush(() => button("在华外企").click());
  await flush(() => button("美企").click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-controls="atlas-settings-dialog"]')!.click());
  await chooseCombinedField("筛选企业性质", "joint");
  assert.equal(combinedCards().length, 0);
  const clear = (label: string) => dom.document.querySelector<HTMLButtonElement>(`[aria-label="清除${label}"]`)!;
  assert.ok(clear("企业性质 · 合资"));
  assert.ok(clear("控股来源 · 美企"));
  await flush(() => clear("控股来源 · 美企").click());
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /北欧工业/);
  await flush(() => button("美企").click());
  assert.equal(combinedCards().length, 0, "selecting control after ownership preserves the latter");
  await flush(() => clear("企业性质 · 合资").click());
  assert.equal(combinedCards().length, 2);
  assert.equal(button("美企").getAttribute("aria-pressed"), "true");
});

test("combined filters keep remote APAC eligibility separate from disclosed locations", async () => {
  await renderCombinedFilterFixture();
  await chooseCombinedField("工作国家或地区", "CN");
  await flush(() => button("可远程 APAC").click());
  assert.equal(combinedCards().length, 0, "APAC eligibility alone does not disclose a Chinese office");
  await chooseCombinedField("工作国家或地区", "SG");
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /平台工程师/);
  await flush(() => changeInput(combinedCity(), "深圳"));
  assert.equal(combinedCards().length, 0);
});

async function openCustomConditions() {
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-controls="atlas-settings-dialog"]')!.click());
  assert.ok(dom.document.querySelector(".atlas-custom-conditions"));
}
async function chooseCustomOption(label: string) {
  await flush(() => dom.document.querySelector<HTMLButtonElement>(`.atlas-custom-conditions button[aria-label="${label}"]`)!.click());
}

test("custom conditions use all indexed titles and company aliases and support literal, comma-separated inclusion and exclusion", async () => {
  const data = syntheticAtlas(45, "custom");
  for (const index of [1, 2, 3, 43]) {
    data.jobs[index]!.title.value = index === 2 ? "C++ 实习" : "C++ 架构师 " + index;
    data.companies[index]!.names.push(index === 1 ? "Independent" : index === 3 ? "ACME [Lab] Outsource" : "ACME [Lab]");
  }
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  assert.ok(!combinedCards().some(item => item.textContent?.includes("C++ 架构师 43")));
  await openCustomConditions();
  const type = (label: string, text: string) => flush(() => changeInput(
    dom.document.querySelector<HTMLInputElement>(`.atlas-custom-conditions input[aria-label="${label}"]`)!, text));
  await type("岗位名包含任一", "不存在， c++ , ");
  assert.equal(combinedCards().length, 4);
  await type("岗位名排除", "实习,兼职");
  await type("企业名包含任一", "其他公司,[lab]");
  await type("企业名排除", "outsource");
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /C\+\+ 架构师 43/);
  await type("岗位名排除", "架构师，实习");
  assert.equal(combinedCards().length, 0);
  await flush(() => button("重置自定义条件").click());
  assert.equal(combinedCards().length, 30);
});

test("custom conditions combine work modes, hiring types and availability, with explicit control over closed jobs", async () => {
  const data = syntheticAtlas(5, "custom-fields");
  data.jobs[0]!.workMode = "hybrid";
  data.jobs[0]!.status = "open";
  data.jobs[1]!.workMode = "remote";
  data.jobs[1]!.employmentType = "campus";
  data.jobs[1]!.status = "closed";
  data.jobs[2]!.workMode = "remote";
  data.jobs[2]!.employmentType = "internship";
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  assert.equal(combinedCards().length, 4);
  await openCustomConditions();
  await chooseCustomOption("工作方式 · 混合办公");
  assert.equal(combinedCards().length, 1);
  await chooseCustomOption("工作方式 · 远程");
  assert.equal(combinedCards().length, 2);
  await chooseCustomOption("招聘类型 · 校招");
  assert.equal(combinedCards().length, 0);
  await chooseCustomOption("岗位状态 · 已关闭");
  assert.equal(combinedCards().length, 1);
  await chooseCustomOption("招聘类型 · 实习");
  await chooseCustomOption("岗位状态 · 待核实");
  assert.equal(combinedCards().length, 2);
  await flush(() => button("清除筛选").click());
  assert.equal(combinedCards().length, 4);
});

test("custom conditions keep APAC eligibility and keyword matching separate from optional work modes", async () => {
  await renderCombinedFilterFixture();
  await flush(() => button("可远程 APAC").click());
  await openCustomConditions();
  await chooseCustomOption("工作方式 · 现场办公");
  assert.equal(combinedCards().length, 0);
  await chooseCustomOption("工作方式 · 远程");
  assert.equal(combinedCards().length, 1);
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, "Platfrm"));
  assert.equal(combinedCards().length, 1);
  await chooseCustomOption("关键词匹配 · 精确");
  assert.equal(combinedCards().length, 0);
  await chooseCustomOption("关键词匹配 · 模糊");
  assert.equal(combinedCards().length, 1);
});

test("custom conditions in quick filters share the current location, ignore blank terms, and clear independently", async () => {
  await renderCombinedFilterFixture();
  await chooseCombinedField("工作国家或地区", "CN");
  const toggle = () => dom.document.querySelector<HTMLButtonElement>('[aria-controls="atlas-quick-filters"]')!.click();
  await flush(toggle);
  const field = dom.document.querySelector<HTMLInputElement>('#atlas-quick-filters input[aria-label="企业名包含任一"]')!;
  assert.equal(field.maxLength, 120);
  const initial = combinedCards().length;
  await flush(() => changeInput(field, "，,  ，"));
  assert.equal(combinedCards().length, initial);
  await flush(() => changeInput(field, "美国研发"));
  assert.equal(combinedCards().length, 2);
  await flush(toggle);
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="清除企业名包含任一 · 美国研发"]')!.click());
  assert.equal(combinedCards().length, initial);
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="工作国家或地区"]')!.value, "CN");
});

const widerButtons = () => [...dom.document.querySelectorAll<HTMLButtonElement>(".atlas-live-broader-btn")];
const changeWorkspaceKeyword = (value: string) => flush(() => changeInput(
  dom.document.querySelector<HTMLInputElement>('[aria-label="搜索地图岗位"]')!, value));

test("broader area counts honor Platfrm exact mode, public title conditions and job statuses", async () => {
  const data = createAtlasDemo();
  data.jobs[11]!.status = "open";
  data.jobs[16]!.title.value = "Platform Developer";
  data.jobs[17]!.title.value = "Platform Engineer US";
  data.jobs[17]!.status = "closed";
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  await chooseCombinedField("工作国家或地区", "CN");
  await openCustomConditions();
  await chooseCustomOption("关键词匹配 · 精确");
  await chooseCustomOption("岗位状态 · 在招");
  await chooseCustomOption("岗位状态 · 待核实");
  await flush(() => changeInput(dom.document.querySelector<HTMLInputElement>('[aria-label="岗位名包含任一"]')!, "Engineer"));
  await changeWorkspaceKeyword("Platfrm");
  assert.equal(combinedCards().length, 0);
  await waitFor(() => Boolean(dom.document.querySelector(".atlas-live-quick-search")), "exact no-result state");
  await flush();
  assert.equal(widerButtons().length, 0, "an exact miss must not offer fuzzy matches");
  await chooseCustomOption("关键词匹配 · 模糊");
  await waitFor(() => widerButtons().length > 0, "broader matches for the same fuzzy query");
  assert.deepEqual(widerButtons().map(node => node.textContent?.trim()), ["查看全球「Platfrm」岗位（1 岗）"]);
  await flush(() => widerButtons()[0]!.click());
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /新加坡/);
  assert.equal(dom.document.querySelector<HTMLInputElement>('[aria-label="岗位名包含任一"]')!.value, "Engineer");
});

test("broader area counts retain salary and controller, and never offer a market conflicting with China or overseas views", async () => {
  await renderCombinedFilterFixture();
  await flush(() => button("在华外企").click());
  await flush(() => button("美企").click());
  await openCustomConditions();
  const minimum = [...dom.document.querySelectorAll<HTMLInputElement>(".atlas-filters input")].find(field =>
    field.parentElement?.textContent?.includes("最低年薪"))!;
  await flush(() => changeInput(minimum, "40"));
  await flush(() => changeInput(combinedCity(), "北京"));
  await changeWorkspaceKeyword("工程师");
  await waitFor(() => widerButtons().length > 0, "domestic matches without the city");
  assert.deepEqual(widerButtons().map(node => node.textContent?.trim()), ["查看全国「工程师」岗位（1 岗）"]);
  await flush(() => widerButtons()[0]!.click());
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /深圳/);
  assert.equal(minimum.value, "40");
  assert.equal(button("美企").getAttribute("aria-pressed"), "true");
  await chooseCombinedField("工作省份", "44");
  await flush(() => button("海外岗位").click());
  assert.equal(combinedCards().length, 0);
  assert.equal(widerButtons().length, 0);
});

test("city name matching prioritizes the disclosed city over a road and distinguishes Hangzhou from Changzhou", async () => {
  const data = createAtlasDemo();
  const samples = [
    ["南京市", "南京市鼓楼区上海路 10 号", "CN-JS"],
    ["上海市", "上海市浦东新区", "CN-SH"],
    [undefined, "Shanghai", undefined],
    ["Changzhou", "Changzhou, Jiangsu", "CN-JS"],
    [undefined, "Changzhou, Jiangsu", undefined],
    ["Hangzhou", "Hangzhou, Zhejiang", "CN-ZJ"],
  ] as const;
  samples.forEach(([city, raw, regionId], i) => {
    data.jobs[i]!.companyId = data.jobs[2]!.companyId;
    Object.assign(data.locations[i]!, { city, raw, regionId, countryCode: "CN", coordinates: undefined, precision: "unknown" });
  });
  installWorkspaceFetch(async () => sourceResponse(AtlasDatasetSchema.parse(data)));
  await render(true, false); await connectFixture();
  await flush(() => button("在华外企").click());
  await flush(() => button("美企").click());
  await flush(() => changeInput(combinedCity(), "Shanghai"));
  assert.equal(combinedCards().length, 2);
  assert.doesNotMatch(combinedCards().map(node => node.textContent).join(""), /上海路/);
  await flush(() => changeInput(combinedCity(), "Hangzhou"));
  assert.equal(combinedCards().length, 1);
  assert.match(combinedCards()[0]!.textContent!, /Hangzhou, Zhejiang/);
  await flush(() => changeInput(combinedCity(), "上海路"));
  assert.equal(combinedCards().length, 1, "free-form disclosed address search remains literal");
  assert.match(combinedCards()[0]!.textContent!, /南京市鼓楼区上海路/);
  await flush(() => changeMarket("domestic"));
  await chooseCombinedField("工作省份", "31");
  assert.equal(combinedCards().length, 2, "the municipality uses the same city evidence as the global city input");
  assert.doesNotMatch(combinedCards().map(node => node.textContent).join(""), /上海路/);
});
