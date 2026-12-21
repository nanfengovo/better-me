import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import {
  Window,
  type HTMLAnchorElement,
  type HTMLButtonElement,
  type HTMLInputElement,
  type HTMLSelectElement,
  type HTMLTextAreaElement,
} from "happy-dom";
import {
  computeHousingSweetSpots,
  estimateCoordinateCommuteL1,
  normalizeCompensation,
  queryJobPage,
  type JobLocation,
  type JobSearchItem,
  type CommuteMode,
  type CommuteRouteQuote,
  type DepartureSlot,
  type HousingCandidate,
  type PersonalAnchor,
} from "@better-me/opportunities";
import { syntheticAtlas, SYNTHETIC_AT } from "../../../packages/opportunities/tests/synthetic-atlas";
import type { AtlasMapFocus } from "../src/components/atlas/map-focus";

const dom = new Window({ url: "http://atlas-commute-housing.invalid" });
const React = await import("react");
const { act, createElement: h, useState } = React;

const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
};

const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return { source: "export {};", format: "module", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { createRoot } = await import("react-dom/client");
const { activatePrincipal, privateStorage } = await import("../src/lib/identity.ts");
const storage = await import("../src/components/atlas/commute-housing-storage.ts");
const { AtlasLivingEnvCard } = await import("../src/components/atlas/AtlasLivingEnvCard.tsx");
const { AtlasCommuteHousingPanel } = await import("../src/components/atlas/AtlasCommuteHousingPanel.tsx");
const { useAtlasCommuteHousing, useAtlasCommuteState } = await import("../src/components/atlas/use-atlas-commute-housing");
type PanelProps = import("../src/components/atlas/AtlasCommuteHousingPanel.tsx").AtlasCommuteHousingPanelProps;

let root: ReturnType<typeof createRoot> | undefined;

function mountContainer(): Element {
  dom.document.body.innerHTML = "<main></main>";
  return dom.document.querySelector("main")! as unknown as Element;
}

function findButton(labelPart: string): HTMLButtonElement {
  const btn = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find((el) =>
    el.textContent?.includes(labelPart),
  );
  assert.ok(btn, `Expected button matching "${labelPart}"`);
  return btn;
}

function setReactInputValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el.tagName === "TEXTAREA"
      ? dom.HTMLTextAreaElement.prototype
      : el.tagName === "SELECT"
        ? dom.HTMLSelectElement.prototype
        : dom.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new dom.Event("input", { bubbles: true }));
  el.dispatchEvent(new dom.Event("change", { bubbles: true }));
}

const SAMPLE_JOBS: PanelProps["mappableJobs"] = [
  {
    jobId: "job-caohejing",
    title: "高级前端工程师",
    companyName: "漕河泾星云科技",
    annualGrossCny: 420_000,
    workMode: "onsite",
    locationId: "loc-caohejing",
    locationLabel: "上海徐汇漕河泾",
    coordinates: { latitude: 31.1704, longitude: 121.3976, coordinateSystem: "WGS84" },
  },
  {
    jobId: "job-xujiahui",
    title: "AI 产品工程师",
    companyName: "徐家汇智算",
    annualGrossCny: 480_000,
    workMode: "hybrid",
    locationId: "loc-xujiahui",
    locationLabel: "上海徐家汇",
    coordinates: { latitude: 31.1948, longitude: 121.4368, coordinateSystem: "WGS84" },
  },
  {
    jobId: "job-zhangjiang",
    title: "基础架构研发",
    companyName: "张江芯脉",
    annualGrossCny: 360_000,
    workMode: "onsite",
    locationId: "loc-zhangjiang",
    locationLabel: "上海浦东张江",
    coordinates: { latitude: 31.2018, longitude: 121.5877, coordinateSystem: "WGS84" },
  },
];

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
  dom.localStorage.clear();
  activatePrincipal(undefined);
  storage.clearCommuteHousingClientCache();
});

after(() => {
  hooks.deregister();
  void dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("map focus, route choice, housing analysis and office precision use the same destination", async () => {
  const data = syntheticAtlas(5, "commute-ui");
  const template = (await queryJobPage(data, {}, { now: SYNTHETIC_AT })).page.items[0]!;
  const coordinates = { latitude: 31.23, longitude: 121.47, coordinateSystem: "WGS84" as const };
  const near: JobLocation = { ...data.locations[0]!, id: "building", raw: "示例 A 楼", kind: "office", precision: "address", coordinates };
  const street: JobLocation = { ...near, id: "street", raw: "示例 B 路", precision: "street", coordinates: { ...coordinates, longitude: 121.52 } };
  const city: JobLocation = { ...near, id: "city", raw: "示例城市", precision: "city" };
  const conflict: JobLocation = { ...near, id: "conflict", raw: "冲突办公点", verification: "conflicting" };
  const pay = normalizeCompensation({ id: "building-only-pay", raw: "合成 A 楼固定年薪 31 万元", currency: "CNY", period: "year",
    min: 310000, tax: "gross", kind: "base", verification: "verified", evidence: near.evidence, locationIds: [near.id] }, { now: SYNTHETIC_AT });
  const item: JobSearchItem = { ...template, job: { ...template.job, workMode: "on-site", locationIds: [near.id, street.id, city.id, conflict.id] },
    salary: pay, salaryCandidates: [pay], salarySelection: "single", locations: [near, street, city, conflict] };
  const noop = () => {};
  const initialAnchor: PersonalAnchor = { id: "home-a", label: "合成住处", kind: "home", coordinates, updatedAt: SYNTHETIC_AT };
  storage.saveAnchors([initialAnchor]);
  const mapRequests: { target: AtlasMapFocus; job?: JobSearchItem }[] = [];
  const requestFocus = (target: AtlasMapFocus, job?: JobSearchItem) => { mapRequests.push({ target, job }); };
  let model!: ReturnType<typeof useAtlasCommuteHousing>;
  function Harness({ job, focus }: { job: JobSearchItem; focus?: { requestId: string; locationId: string } }) {
    const state = useAtlasCommuteState();
    model = useAtlasCommuteHousing({ state, active: false, locale: "zh", anchor: undefined,
      setAnchor: noop, setLatitude: noop, setLongitude: noop, visibleItems: [job], selectedJob: job, focusedOffice: focus,
      data, onFocusCoordinate: requestFocus });
    if (model.lens === "jobs") return null;
    return h(AtlasCommuteHousingPanel, { ...model, lens: model.lens,
      activeRouteJobTitle: job.job.title.value, onChangeLens: model.setLens, onChangeMode: model.setMode,
      onChangeDepartureSlot: model.setDepartureSlot, onChangeMaxCommuteMinutes: model.setMaxCommuteMinutes,
      onToggleIsochrones: model.setShowIsochrones, onToggleSortByCommute: model.toggleSortByCommute,
      onUpsertAnchor: model.handleUpsertAnchor, onDeleteAnchor: model.handleDeleteAnchor, onSelectAnchor: model.handleSelectAnchor,
      onSelectSweetSpot: model.handleSelectSweetSpot, onChangeSweetSpotJobIds: model.setSelectedSweetSpotJobIds,
      onTogglePartnerInSweetSpot: model.setIncludePartnerInSweetSpot, onSelectHousingCandidate: model.handleSelectHousingCandidate,
      onDeleteHousingCandidate: model.handleDeleteHousingCandidate, onUpsertHousingCandidate: model.handleUpsertHousingCandidate,
      onRequestMapPick: model.setPickingMode });
  }
  root = createRoot(mountContainer());
  const render = async (job: JobSearchItem, focus?: { requestId: string; locationId: string }) =>
    act(async () => root!.render(h(Harness, { job, focus })));
  await render(item);
  await act(async () => model.setLens("commute"));
  assert.equal(model.activeRoute, null);
  assert.match(dom.document.body.textContent!, /请选择本次通勤的办公地点/);
  const picker = dom.document.querySelector<HTMLSelectElement>(".atlas-ch-office-picker select")!;
  assert.equal(picker.querySelector('option[value="city"]')?.hasAttribute("disabled"), true);
  assert.equal(picker.querySelector('option[value="conflict"]')?.hasAttribute("disabled"), true);
  await act(async () => {
    model.destination.select(item.job.id, city.id);
    model.destination.select(item.job.id, conflict.id);
  });
  assert.equal(mapRequests.length, 0);
  await act(async () => setReactInputValue(picker, "street"));
  const currentRoute = () => model.activeRoute;
  assert.equal(currentRoute()?.destinationId, street.id);
  assert.match(dom.document.querySelector(".atlas-ch-route-endpoints")!.textContent!, /B 路街道级估算/);
  assert.equal(model.commuteOverlay.activeRoute?.precision, "street-approx");
  const streetTarget = mapRequests[0]!.target;
  assert.equal(mapRequests[0]!.job, item);
  assert.equal(streetTarget.jobId, item.job.id);
  assert.equal(streetTarget.locationId, street.id);
  assert.equal(streetTarget.longitude, street.coordinates!.longitude);
  assert.equal(streetTarget.precision, "street");
  assert.equal(streetTarget.estimated, true);
  await render(item, { requestId: streetTarget.requestId!, locationId: street.id });
  assert.equal(mapRequests.length, 1, "applying a camera request must not reissue it");
  await render(item, { requestId: "new-map-request", locationId: near.id });
  assert.equal(currentRoute()?.destinationId, near.id);
  await render(item);
  assert.equal(currentRoute()?.destinationId, near.id, "moving the map away preserves the selected office");
  await render(item, { requestId: "new-map-request", locationId: near.id });
  await act(async () => setReactInputValue(picker, "street"));
  assert.equal(currentRoute()?.destinationId, street.id, "a later panel choice takes precedence");
  await act(async () => model.setLens("housing"));
  assert.deepEqual(model.mappableJobs.map(job => job.locationId), [street.id]);
  assert.equal(model.mappableJobs[0]!.routePrecision, "street-approx");
  assert.equal(model.mappableJobs[0]!.annualGrossCny, undefined, "housing at B must not use the annual pay published only for A");
  await render(item, { requestId: "housing-at-building", locationId: near.id });
  assert.equal(model.mappableJobs[0]!.annualGrossCny, 310000);
  await render(item, { requestId: "housing-at-street", locationId: street.id });
  await act(async () => model.handleSelectSweetSpot(model.sweetSpots[0]!));
  const zoneTarget = mapRequests.at(-1)!.target;
  assert.deepEqual([zoneTarget.positionBasis, zoneTarget.precision, zoneTarget.estimated, zoneTarget.verification, zoneTarget.jobId],
    ["housing-zone", "region", true, "unverified", undefined]);
  await act(async () => findButton("候选房源本").click());
  assert.equal(dom.document.querySelector<HTMLSelectElement>(".atlas-ch-office-picker select")?.value, street.id);
  const other = { ...street, coordinates: { ...coordinates, latitude: 40 } };
  await render({ ...item, locations: [other, city] });
  await act(async () => model.setLens("commute"));
  assert.equal(model.activeRoute, null);
  assert.match(dom.document.body.textContent!, /跨城/);
  await render({ ...item, locations: [city, conflict] });
  assert.equal(model.activeRoute, null);
  assert.match(dom.document.body.textContent!, /核对办公地址/);
  const remote = { ...item, job: { ...item.job, workMode: "remote" as const } };
  await render(remote);
  assert.equal(model.activeRoute, null);
  assert.match(dom.document.body.textContent!, /无需日常通勤/);
  await act(async () => model.setLens("housing"));
  assert.deepEqual(model.sweetSpots, []);
  assert.deepEqual(model.destination.remoteHousingJobs?.map(r => r.jobId), [item.job.id]);
});

test("route quotes expire when the selected office or origin moves under the same ID", async () => {
  const data = syntheticAtlas(1, "route-cache");
  const item = (await queryJobPage(data, {}, { now: SYNTHETIC_AT })).page.items[0]!;
  const office = item.locations[0]!;
  const origin: PersonalAnchor = { id: "home", kind: "home", label: "合成住处", updatedAt: SYNTHETIC_AT,
    coordinates: { ...office.coordinates!, longitude: office.coordinates!.longitude + 0.02 } };
  storage.saveAnchors([origin]);
  const noop = () => {};
  let model!: ReturnType<typeof useAtlasCommuteHousing>;
  function Harness({ job }: { job: JobSearchItem }) {
    const state = useAtlasCommuteState();
    const visibleItems = React.useMemo(() => [job], [job]);
    model = useAtlasCommuteHousing({ state, active: true, locale: "zh", setAnchor: noop, setLatitude: noop,
      setLongitude: noop, anchor: undefined, visibleItems, selectedJob: job, data: null, onFocusCoordinate: noop });
    return null;
  }
  const originalFetch = globalThis.fetch;
  let routes = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url) === "/api/network/amap-key") return Response.json({ configured: false });
    assert.equal(String(url), "/api/network/commute-routes");
    const req: import("@better-me/opportunities").CommuteBatchRequest = JSON.parse(String(init!.body));
    const dest = req.destinations[0]!;
    const quote = estimateCoordinateCommuteL1(req.origin, dest.coordinates, dest.id, req.mode, { departureSlot: req.departureSlot });
    routes++;
    return Response.json({ ok: true, amapAvailable: false, originGridKey: "synthetic", mode: req.mode,
      departureSlot: req.departureSlot, warnings: [], quotes: [{ ...quote, provider: "osrm", confidence: "road-network" }] });
  };
  const waitForQuote = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 280)); });
  try {
    root = createRoot(mountContainer());
    await act(async () => root!.render(h(Harness, { job: item })));
    await act(async () => model.setLens("commute"));
    await waitForQuote();
    assert.equal(model.activeRoute?.provider, "osrm");
    const moved = { ...office, coordinates: { ...office.coordinates!, longitude: office.coordinates!.longitude + 0.04 } };
    await act(async () => root!.render(h(Harness, { job: { ...item, locations: [moved] } })));
    assert.notEqual(model.activeRoute?.provider, "osrm");
    await waitForQuote();
    assert.equal(model.activeRoute?.provider, "osrm");
    await act(async () => model.handleUpsertAnchor({ ...origin, coordinates: { ...origin.coordinates, latitude: origin.coordinates.latitude + 0.03 } }));
    assert.notEqual(model.activeRoute?.provider, "osrm");
    await act(async () => root!.render(h(Harness, { job: { ...item, job: { ...item.job, workMode: "remote" } } })));
    await waitForQuote();
    assert.equal(routes, 2);
    assert.equal(model.activeRoute, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("legacy better-me:atlas-anchor:v1 migrates into PersonalAnchor[] without deleting legacy key and respects account scope", () => {
  const legacyAnchor = {
    ref: "legacy-home-ref-99",
    latitude: 31.2304,
    longitude: 121.4737,
    coordinateSystem: "WGS84",
  };
  privateStorage.setItem(storage.ATLAS_LEGACY_ANCHOR_STORAGE_KEY, JSON.stringify(legacyAnchor));

  const anchors = storage.loadAnchors();
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0]!.id, "legacy-home-ref-99");
  assert.equal(anchors[0]!.label, "我的住处");
  assert.equal(anchors[0]!.kind, "home");
  assert.deepEqual(anchors[0]!.coordinates, {
    latitude: 31.2304,
    longitude: 121.4737,
    coordinateSystem: "WGS84",
  });

  // Legacy key must remain intact for backwards compatibility
  assert.ok(privateStorage.getItem(storage.ATLAS_LEGACY_ANCHOR_STORAGE_KEY));
  assert.equal(storage.loadActiveAnchorId(anchors), "legacy-home-ref-99");

  // Account isolation: another user never inherits migrated anchors
  activatePrincipal({ id: "11111111-1111-4111-8111-111111111111", username: "bob", displayName: "Bob" });
  assert.deepEqual(storage.loadAnchors(), []);

  // Prefs & housing shortlist round-trip cleanly
  const prefs = storage.saveCommutePrefs({
    mode: "cycling",
    departureSlot: "evening-peak",
    maxCommuteMinutes: 45,
    showIsochrones: false,
    sweetSpotTargetJobIds: ["job-caohejing"],
    sweetSpotIncludePartner: false,
  });
  assert.equal(prefs.mode, "cycling");
  assert.deepEqual(storage.loadCommutePrefs(), prefs);
});

test("fetchCommuteRoutesBatch validates inputs, caches by quantized 100m grid, and tolerates network failure", async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async (input, init) => {
    calls += 1;
    assert.equal(String(input), "/api/network/commute-routes");
    assert.equal(init?.method, "POST");
    return new dom.Response(
      JSON.stringify({
        ok: true,
        originGridKey: "31.230,121.474",
        mode: "transit",
        departureSlot: "morning-peak",
        amapAvailable: true,
        quotes: [
          {
            destinationId: "loc-1",
            mode: "transit",
            departureSlot: "morning-peak",
            durationMinutes: 28,
            distanceMeters: 8400,
            transfersCount: 1,
            walkingMeters: 520,
            transitCostCny: 4,
            confidence: "exact-route",
            provider: "amap",
            precision: "exact-office",
            legs: [
              {
                kind: "metro",
                label: "2号线（人民广场 → 徐家汇）",
                lineColor: "#82C341",
                durationMinutes: 18,
                distanceMeters: 7200,
                stopsCount: 5,
                coordinates: [
                  [121.4752, 31.2328],
                  [121.4368, 31.1948],
                ],
              },
            ],
            polyline: [
              [121.4752, 31.2328],
              [121.4368, 31.1948],
            ],
            observedAt: "2026-11-28T08:00:00Z",
          },
        ],
        warnings: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ) as unknown as Response;
  };

  const req = {
    origin: { latitude: 31.2304, longitude: 121.4737, coordinateSystem: "WGS84" as const },
    destinations: [
      {
        id: "loc-1",
        coordinates: { latitude: 31.1948, longitude: 121.4368, coordinateSystem: "WGS84" as const },
        precision: "address" as const,
      },
    ],
    mode: "transit" as const,
    departureSlot: "morning-peak" as const,
    forceRefresh: false,
  };

  const first = await storage.fetchCommuteRoutesBatch(req, { fetchImpl: mockFetch });
  const second = await storage.fetchCommuteRoutesBatch(req, { fetchImpl: mockFetch });
  assert.equal(calls, 1);
  assert.equal(first?.quotes[0]?.durationMinutes, 28);
  assert.equal(second?.quotes[0]?.provider, "amap");

  const failFetch: typeof fetch = async () => new dom.Response("err", { status: 503 }) as unknown as Response;
  const failed = await storage.fetchCommuteRoutesBatch(req, { fetchImpl: failFetch });
  assert.equal(failed, null);
});

test("commute lens switches modes, max minutes filter, anchors, and renders route leg breakdown", async () => {
  const initialAnchor: PersonalAnchor = {
    id: "anchor-home",
    label: "静安住处",
    kind: "home",
    coordinates: { latitude: 31.2236, longitude: 121.4465, coordinateSystem: "WGS84" },
    city: "上海",
    district: "静安区",
    updatedAt: "2026-11-28T08:00:00Z",
  };
  const secondAnchor: PersonalAnchor = {
    id: "anchor-partner",
    label: "伴侣公司",
    kind: "partner-work",
    coordinates: { latitude: 31.2382, longitude: 121.5015, coordinateSystem: "WGS84" },
    city: "上海",
    updatedAt: "2026-11-28T08:00:00Z",
  };

  const sampleRoute: CommuteRouteQuote = estimateCoordinateCommuteL1(
    initialAnchor.coordinates,
    SAMPLE_JOBS[0]!.coordinates,
    SAMPLE_JOBS[0]!.locationId,
    "transit",
  );

  let latestMode: CommuteMode = "transit";
  let latestMax: number | undefined;
  let latestActiveAnchorId = initialAnchor.id;
  let latestAnchors: PersonalAnchor[] = [initialAnchor, secondAnchor];

  function Harness() {
    const [anchors, setAnchors] = useState<PersonalAnchor[]>([initialAnchor, secondAnchor]);
    const [activeId, setActiveId] = useState<string>(initialAnchor.id);
    const [mode, setMode] = useState<CommuteMode>("transit");
    const [slot, setSlot] = useState<DepartureSlot>("morning-peak");
    const [maxMin, setMaxMin] = useState<number | undefined>(undefined);
    const [showIso, setShowIso] = useState(true);
    const [sortCommute, setSortCommute] = useState(false);

    latestMode = mode;
    latestMax = maxMin;
    latestActiveAnchorId = activeId;
    latestAnchors = anchors;

    return h(AtlasCommuteHousingPanel, {
      lens: "commute",
      onChangeLens: () => {},
      anchors,
      activeAnchor: anchors.find((a) => a.id === activeId),
      onUpsertAnchor: (anchor, makeActive) => {
        setAnchors((prev) => [...prev.filter((a) => a.id !== anchor.id), anchor]);
        if (makeActive) setActiveId(anchor.id);
      },
      onDeleteAnchor: (id) => setAnchors((prev) => prev.filter((a) => a.id !== id)),
      onSelectAnchor: (id) => setActiveId(id),
      mode,
      onChangeMode: setMode,
      departureSlot: slot,
      onChangeDepartureSlot: setSlot,
      maxCommuteMinutes: maxMin,
      onChangeMaxCommuteMinutes: setMaxMin,
      showIsochrones: showIso,
      onToggleIsochrones: setShowIso,
      sortByCommute: sortCommute,
      onToggleSortByCommute: () => setSortCommute((v) => !v),
      activeRouteJobTitle: `${SAMPLE_JOBS[0]!.companyName} · ${SAMPLE_JOBS[0]!.title}`,
      activeRoute: sampleRoute,
      amapConfigured: false,
      mappableJobs: SAMPLE_JOBS,
      selectedSweetSpotJobIds: [SAMPLE_JOBS[0]!.jobId],
      onChangeSweetSpotJobIds: () => {},
      includePartnerInSweetSpot: true,
      onTogglePartnerInSweetSpot: () => {},
      sweetSpots: [],
      onSelectSweetSpot: () => {},
      housingCandidates: [],
      onSelectHousingCandidate: () => {},
      onUpsertHousingCandidate: () => {},
      onDeleteHousingCandidate: () => {},
      pickingMode: null,
      onRequestMapPick: () => {},
    });
  }

  root = createRoot(mountContainer());
  await act(async () => {
    root!.render(h(Harness));
  });

  // Switch commute mode to cycling
  await act(async () => findButton("骑行").click());
  assert.equal(latestMode, "cycling");
  assert.equal(findButton("骑行").getAttribute("aria-pressed"), "true");

  // Switch max minutes filter
  await act(async () => findButton("≤30m").click());
  assert.equal(latestMax, 30);
  assert.equal(findButton("≤30m").getAttribute("aria-pressed"), "true");

  // Select second anchor
  await act(async () => findButton("伴侣公司").click());
  assert.equal(latestActiveAnchorId, "anchor-partner");

  // Add a hub anchor via inline drawer quick-fill
  await act(async () => findButton("新增锚点").click());
  await act(async () => findButton("徐家汇").click());
  await act(async () => findButton("保存锚点").click());
  assert.equal(latestAnchors.length, 3);
  assert.ok(latestAnchors.some((a) => a.label === "徐家汇"));

  // Verify route breakdown and isochrone legend render
  const text = dom.document.body.textContent ?? "";
  assert.match(text, /漕河泾星云科技/);
  assert.match(text, /分钟/);
  assert.match(text, /15m/);
  assert.match(text, /60m/);
});

test("housing clipper parses rental snippet, saves HousingCandidate with coordinates, toggles checklist, and computes Worklife Economics matrix", async () => {
  let savedCandidates: HousingCandidate[] = [];
  let promotedAnchor: PersonalAnchor | undefined;

  const mockSearchFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("/api/network/search-location")) {
      return new dom.Response(
        JSON.stringify({
          ok: true,
          candidates: [
            {
              id: "hit-tianlin",
              label: "田林新村",
              streetLabel: "徐汇区田林路140号",
              cityLabel: "上海",
              longitude: 121.4196,
              latitude: 31.1722,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ) as unknown as Response;
    }
    return new dom.Response(
      JSON.stringify({
        ok: true,
        center: { longitude: 121.4196, latitude: 31.1722, radiusMeters: 800, gridKey: "31.172,121.420" },
        counts: { transit: 2, dining: 18, groceries: 6, fitnessPark: 3, medical: 4 },
        nearestMetro: { name: "桂林路", distanceMeters: 340 },
        highlights: [],
        envSignals: [],
        provider: "osm",
        attribution: "© OpenStreetMap",
        cached: false,
        warnings: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ) as unknown as Response;
  };

  function HousingHarness() {
    const [candidates, setCandidates] = useState<HousingCandidate[]>([]);
    const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
    savedCandidates = candidates;

    return h(AtlasCommuteHousingPanel, {
      lens: "housing",
      onChangeLens: () => {},
      anchors: [],
      activeAnchor: undefined,
      onUpsertAnchor: (anchor) => {
        promotedAnchor = anchor;
      },
      onDeleteAnchor: () => {},
      onSelectAnchor: () => {},
      mode: "transit",
      onChangeMode: () => {},
      departureSlot: "morning-peak",
      onChangeDepartureSlot: () => {},
      maxCommuteMinutes: undefined,
      onChangeMaxCommuteMinutes: () => {},
      showIsochrones: true,
      onToggleIsochrones: () => {},
      sortByCommute: false,
      onToggleSortByCommute: () => {},
      mappableJobs: SAMPLE_JOBS,
      selectedSweetSpotJobIds: SAMPLE_JOBS.map((j) => j.jobId),
      onChangeSweetSpotJobIds: () => {},
      includePartnerInSweetSpot: false,
      onTogglePartnerInSweetSpot: () => {},
      sweetSpots: [],
      onSelectSweetSpot: () => {},
      housingCandidates: candidates,
      selectedHousingId: selectedId,
      onSelectHousingCandidate: setSelectedId,
      onUpsertHousingCandidate: (cand) => {
        setCandidates((prev) => [...prev.filter((c) => c.id !== cand.id), cand]);
      },
      onDeleteHousingCandidate: (id) => {
        setCandidates((prev) => prev.filter((c) => c.id !== id));
      },
      pickingMode: null,
      onRequestMapPick: () => {},
      fetchImpl: mockSearchFetch,
    });
  }

  root = createRoot(mountContainer());
  await act(async () => {
    root!.render(h(HousingHarness));
  });

  // Switch to housing shortlist sub-tab
  await act(async () => findButton("候选房源本").click());

  // Paste rental clip snippet into textarea
  const textarea = dom.document.querySelector<HTMLTextAreaElement>("textarea")!;
  assert.ok(textarea);
  await act(async () => {
    setReactInputValue(
      textarea,
      "整租 · 田林新村 2室1厅 62㎡ 月租 5800元/月 物业费120元 民水民电 近9号线桂林路站350m",
    );
  });

  // Verify parsed fields populated
  const communityInput = [...dom.document.querySelectorAll<HTMLInputElement>("input")].find(
    (el) => el.placeholder.includes("田林新村"),
  )!;
  assert.equal(communityInput.value, "田林新村");

  const rentInput = [...dom.document.querySelectorAll<HTMLInputElement>("input")].find(
    (el) => el.placeholder === "4800",
  )!;
  assert.equal(rentInput.value, "5800");

  // Search address and select coordinate hit
  const locInput = dom.document.querySelector<HTMLInputElement>('input[aria-label="搜索小区位置"]')!;
  await act(async () => {
    setReactInputValue(locInput, "田林新村");
  });
  await act(async () => {
    findButton("定位").click();
  });
  await act(async () => {
    findButton("徐汇区田林路140号").click();
  });

  // Save housing candidate
  await act(async () => {
    findButton("保存到房源本").click();
  });

  assert.equal(savedCandidates.length, 1);
  const saved = savedCandidates[0]!;
  assert.equal(saved.communityName, "田林新村");
  assert.equal(saved.monthlyRentCny, 5800);
  assert.equal(saved.managementFeeCny, 120);
  assert.equal(saved.utilitiesType, "civil");
  assert.equal(saved.coordinates?.latitude, 31.1722);
  assert.equal(saved.coordinates?.longitude, 121.4196);

  // Cycle 6-item checklist on selected card
  await act(async () => {
    findButton("隔音").click();
  });
  assert.equal(savedCandidates[0]!.checklist.quietEnvironment, "pass");
  await act(async () => {
    findButton("隔音").click();
  });
  assert.equal(savedCandidates[0]!.checklist.quietEnvironment, "warn");

  // Promote housing candidate as commute anchor
  await act(async () => {
    findButton("设为通勤参照点").click();
  });
  assert.equal(promotedAnchor?.kind, "rental-candidate");
  assert.equal(promotedAnchor?.label, "田林新村");

  // Verify Worklife Economics matrix rows rendered for mappable jobs
  const tableText = dom.document.querySelector(".atlas-ch-matrix")?.textContent ?? "";
  assert.match(tableText, /漕河泾星云科技/);
  assert.match(tableText, /徐家汇智算/);
  assert.match(tableText, /张江芯脉/);
  assert.match(tableText, /¥6,100/); // 5800 + 120 + 180 civil utilities
  assert.match(tableText, /\/h/);
});

test("sweet spot cards render ranked zones, external Beike/Lianjia/Ziroom links, and partner anchor toggle", async () => {
  const sweetSpots = computeHousingSweetSpots(
    SAMPLE_JOBS.map((j) => ({
      id: j.jobId,
      label: j.locationLabel,
      companyName: j.companyName,
      coordinates: j.coordinates,
      weight: 1,
      weeklyOnsiteDays: 5,
    })),
    { mode: "transit", departureSlot: "morning-peak", maxMinutesLimit: 45, topK: 3 },
  );
  // Inject one unsafe link to confirm safeHref filtering blocks it
  sweetSpots[0]!.externalSearchLinks.push({
    platform: "beike",
    label: "恶意链接",
    url: "javascript:alert(1)",
  });

  let partnerChecked = true;
  let selectedSpotId: string | undefined;

  const partnerAnchor: PersonalAnchor = {
    id: "partner-1",
    label: "伴侣静安寺",
    kind: "partner-work",
    coordinates: { latitude: 31.2236, longitude: 121.4465, coordinateSystem: "WGS84" },
    updatedAt: "2026-11-28T08:00:00Z",
  };

  function SweetSpotHarness() {
    const [jobIds, setJobIds] = useState<string[]>([SAMPLE_JOBS[0]!.jobId]);
    const [includePartner, setIncludePartner] = useState(true);
    const [spotId, setSpotId] = useState<string | undefined>(undefined);
    partnerChecked = includePartner;
    selectedSpotId = spotId;

    return h(AtlasCommuteHousingPanel, {
      lens: "housing",
      onChangeLens: () => {},
      anchors: [partnerAnchor],
      activeAnchor: partnerAnchor,
      onUpsertAnchor: () => {},
      onDeleteAnchor: () => {},
      onSelectAnchor: () => {},
      mode: "transit",
      onChangeMode: () => {},
      departureSlot: "morning-peak",
      onChangeDepartureSlot: () => {},
      maxCommuteMinutes: undefined,
      onChangeMaxCommuteMinutes: () => {},
      showIsochrones: true,
      onToggleIsochrones: () => {},
      sortByCommute: false,
      onToggleSortByCommute: () => {},
      mappableJobs: SAMPLE_JOBS,
      selectedSweetSpotJobIds: jobIds,
      onChangeSweetSpotJobIds: setJobIds,
      includePartnerInSweetSpot: includePartner,
      onTogglePartnerInSweetSpot: setIncludePartner,
      sweetSpots,
      selectedSweetSpotId: spotId,
      onSelectSweetSpot: (zone) => setSpotId(zone?.id),
      housingCandidates: [],
      onSelectHousingCandidate: () => {},
      onUpsertHousingCandidate: () => {},
      onDeleteHousingCandidate: () => {},
      pickingMode: null,
      onRequestMapPick: () => {},
    });
  }

  root = createRoot(mountContainer());
  await act(async () => {
    root!.render(h(SweetSpotHarness));
  });

  // Partner anchor checkbox is shown and toggleable
  const checkbox = dom.document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  assert.ok(checkbox);
  assert.equal(checkbox.checked, true);
  await act(async () => {
    checkbox.click();
  });
  assert.equal(partnerChecked, false);

  // Select top 3 jobs button works
  await act(async () => findButton("全选前 3 岗").click());
  assert.equal(
    dom.document.querySelectorAll('.atlas-ch-job-chip[aria-pressed="true"]').length,
    3,
  );

  // Verify ranked card, external links, and javascript: block
  const bodyText = dom.document.body.textContent ?? "";
  assert.match(bodyText, /TOP 1/);
  assert.match(bodyText, /最长 \d+m · 平均 \d+m/);

  const links = [...dom.document.querySelectorAll<HTMLAnchorElement>("a.atlas-ch-ext-link")];
  assert.ok(links.some((a) => a.textContent?.includes("贝壳租房") && a.rel === "noopener noreferrer"));
  assert.ok(links.some((a) => a.textContent?.includes("链家租房")));
  assert.ok(links.some((a) => a.textContent?.includes("自如找房")));
  assert.equal(links.some((a) => a.getAttribute("href")?.startsWith("javascript:")), false);

  // Selecting a sweet spot card triggers onSelectSweetSpot
  const firstZoneBtn = dom.document.querySelector<HTMLButtonElement>(".atlas-ch-card-title-btn")!;
  await act(async () => firstZoneBtn.click());
  assert.equal(selectedSpotId, sweetSpots[0]!.id);
});

test("AtlasLivingEnvCard stays zero-overhead when collapsed, lazy-loads on expand, and updates radius", async () => {
  const requestedUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    const radius = Number(new URL(url, "http://localhost").searchParams.get("radius") ?? "800");
    return new dom.Response(
      JSON.stringify({
        ok: true,
        center: { longitude: 121.4182, latitude: 31.1752, radiusMeters: radius, gridKey: "31.175,121.418" },
        counts: {
          transit: radius >= 1200 ? 4 : 2,
          dining: radius >= 1200 ? 42 : 24,
          groceries: 9,
          fitnessPark: 3,
          medical: 5,
        },
        nearestMetro: { name: "桂林路", distanceMeters: 210 },
        highlights: [
          {
            id: "poi-1",
            name: "桂林公园",
            category: "fitnessPark",
            subLabel: "公园",
            distanceMeters: 430,
            longitude: 121.419,
            latitude: 31.171,
          },
        ],
        envSignals:
          radius >= 1200
            ? [
                {
                  id: "sig-hwy",
                  kind: "highway",
                  distanceMeters: 165,
                  name: "中环高架",
                  note: "距城市快速路约 165m，低楼层临路侧建议实地听噪",
                },
              ]
            : [],
        provider: "osm-overpass",
        attribution: "© OpenStreetMap contributors",
        cached: false,
        warnings: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ) as unknown as Response;
  };

  root = createRoot(mountContainer());
  await act(async () => {
    root!.render(
      h(AtlasLivingEnvCard, {
        title: "桂林路微环境探测",
        longitude: 121.4182,
        latitude: 31.1752,
        fetchImpl: mockFetch,
      }),
    );
  });

  // Zero network requests while collapsed
  assert.equal(requestedUrls.length, 0);

  // Expand card -> triggers 800m lookup
  await act(async () => findButton("桂林路微环境探测").click());
  assert.equal(requestedUrls.length, 1);
  assert.match(requestedUrls[0]!, /radius=800/);

  let text = dom.document.body.textContent ?? "";
  assert.match(text, /桂林路 \(210m\)/);
  assert.match(text, /餐饮 24/);
  assert.match(text, /商超便利 9/);
  assert.match(text, /公园健身 3/);
  assert.match(text, /医疗药店 5/);
  assert.match(text, /未检出紧邻高架\/铁路\/施工要素/);
  assert.match(text, /© OpenStreetMap contributors/);

  // Switch radius to 1.2km -> fetches 1200m and renders highway signal
  await act(async () => findButton("1.2km").click());
  assert.equal(requestedUrls.length, 2);
  assert.match(requestedUrls[1]!, /radius=1200/);

  text = dom.document.body.textContent ?? "";
  assert.match(text, /餐饮 42/);
  assert.match(text, /中环高架/);
  assert.match(text, /距 165m/);
});


test("amenities distinguish counted transport stops from named rail stations and suppress offline coverage gaps", async () => {
  const mockFetch: typeof fetch = async input => {
    const radius = Number(new URL(String(input), "http://localhost").searchParams.get("radius"));
    return Response.json({ ok: true, center: { longitude: 121.4, latitude: 31.2, radiusMeters: radius, gridKey: "fixture" },
      counts: { transit: 3, dining: 0, groceries: 0, fitnessPark: 0, medical: 0 }, highlights: [], envSignals: [],
      ...(radius === 500 ? { nearestMetro: { name: "半径外的合成站", distanceMeters: 600 } } : {}),
      provider: radius === 500 ? "offline-metro-only" : "osm-overpass", cached: false, attribution: "Synthetic map", warnings: [] });
  };
  root = createRoot(mountContainer());
  await act(async () => root!.render(h(AtlasLivingEnvCard, { longitude: 121.4, latitude: 31.2, defaultExpanded: true, fetchImpl: mockFetch })));
  assert.match(dom.document.body.textContent!, /公共交通点 3 处/);
  assert.doesNotMatch(dom.document.body.textContent!, /最近地铁|3 轨交/);
  await act(async () => findButton("500m").click());
  assert.match(dom.document.body.textContent!, /离线轨道站点记录 3 处/);
  assert.doesNotMatch(dom.document.body.textContent!, /半径外的合成站|餐饮 0|未检出紧邻/);
});

test("a single advertised workplace keeps job-wide pay and merged postings retain their own office disclosures", async () => {
  const { compensationAtOffice } = await import("../src/components/atlas/office-compensation.ts");
  const data = syntheticAtlas(2, "office-pay");
  const first = data.locations[0]!, second = data.locations[1]!, job = data.jobs[0]!;
  const listing = data.listings[0]!, extra = data.listings[1]!;
  const pay = normalizeCompensation({ id: "flat-pay", currency: "CNY", raw: "合成年薪 20 万", period: "year", min: 200000,
    tax: "gross", kind: "base", verification: "verified", evidence: first.evidence }, { now: SYNTHETIC_AT });
  const template = (await queryJobPage(data, { jobIds: [job.id] }, { now: SYNTHETIC_AT })).page.items[0]!;
  const item = { ...template, salary: pay, salaryCandidates: [pay] };
  assert.equal(compensationAtOffice(item, first, data).pay?.cnyAnnual?.min, 200000);

  extra.canonicalJobId = job.id;
  listing.compensationIds = [pay.compensationId];
  extra.compensationIds = [];
  const merged = { ...item, job: { ...job, locationIds: [first.id, second.id], listingIds: [listing.id, extra.id] },
    locations: [first, second], sources: [...item.sources, { listingId: extra.id, sourceId: extra.sourceId, label: "第二个来源" }] };
  assert.equal(compensationAtOffice(merged, first, data).pay?.compensationId, pay.compensationId);
  assert.deepEqual(compensationAtOffice(merged, second, data).candidates, []);
  assert.equal(compensationAtOffice(merged, second, data).pay, undefined);
  listing.locationIds = [first.id, second.id];
  assert.equal(compensationAtOffice(merged, first, data).pay, undefined, "one amount shared by multiple offices is not a location-specific offer");

  const { AtlasJobDetail } = await import("../src/components/atlas/AtlasJobDetail.tsx");
  const foreign = normalizeCompensation({ id: "foreign-office-pay", raw: "USD 100,000", currency: "USD", period: "year",
    min: 100000, tax: "gross", kind: "base", verification: "verified", evidence: first.evidence, locationIds: [first.id] }, {
    now: SYNTHETIC_AT, fx: { id: "fx-test", date: "2026-10-28", provider: "Synthetic FX", ratesToCny: { USD: 2 } } });
  const domestic = { ...pay, locationIds: [second.id] };
  const equivalent = { ...merged, salary: foreign, salarySelection: "equivalent" as const, salaryCandidates: [foreign, domestic] };
  const noop = () => {};
  root = createRoot(mountContainer());
  const showOffice = async (location: JobLocation) => {
    await act(async () => root!.render(h(AtlasJobDetail, { item: equivalent, data, active: false, demo: false, originalCurrency: false,
      presentations: [], onSave: noop, onAnalyze: noop, onClose: noop, onLocate: noop,
      officeContext: { location, companyId: job.companyId, dataset: data, housing: [], onSetOrigin: noop } })));
    return dom.document.querySelector(".atlas-job-detail-opening")!.textContent!;
  };
  assert.match(await showOffice(first), /Synthetic FX \/ 2026-10-28/);
  assert.doesNotMatch(await showOffice(second), /Synthetic FX|汇率/);
});
