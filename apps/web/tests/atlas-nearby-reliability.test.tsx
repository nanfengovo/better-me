import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AtlasNearbyRadar } from "../src/components/atlas/AtlasNearbyRadar";
import { requestNearbyCompanies, type NearbyCompanyHit, type UserGeolocationFix } from "../src/components/atlas/prototypes/user-location";

const css = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".css")) return { url: "data:text/javascript,export default ''", shortCircuit: true };
    return next(specifier, context);
  },
});
const { useAtlasNearbyRadarController } = await import("../src/components/atlas/workspace/useAtlasNearbyRadarController");
css.deregister();
const { act, createElement: h } = React;
const dom = new Window({ url: "https://radar.example.test" });
const globals = { window: dom, document: dom.document, React, IS_REACT_ACT_ENVIRONMENT: true };
const original = Object.getOwnPropertyDescriptors(globalThis);
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
const { createRoot } = await import("react-dom/client");
after(async () => {
  for (const key of Object.keys(globals)) {
    if (original[key]) Object.defineProperty(globalThis, key, original[key]);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

const fix: UserGeolocationFix = {
  longitude: 121, latitude: 31, source: "manual",
  accuracyMeters: 15, heading: null, speedMps: null, timestamp: 1,
};
const poi: NearbyCompanyHit = {
  id: "office", name: "合成研发公司", shortName: "合成", searchKeyword: "合成",
  longitude: 121, latitude: 31, kind: "company", distanceMeters: 0,
  ownershipLabel: "待核实", ownershipColor: "#abcdef",
};
const noop = () => {};
function radar(patch: Partial<React.ComponentProps<typeof AtlasNearbyRadar>>) {
  return renderToStaticMarkup(h(AtlasNearbyRadar, {
    radarCenter: { ...fix, source: fix.source, origin: "user-location", label: "合成位置" },
    hasUserFix: true, companies: [], nearbyBuckets: [], radiusMeters: 2500, loading: false,
    error: "", warning: "", collapsed: false, anchorSyncedToFix: true, connected: true,
    busyHarvesting: false, sortByDistanceActive: true, distanceJobCount: 0,
    onToggleCollapsed: noop, onChangeRadius: noop, onRefresh: noop, onUseFixAsJobAnchor: noop,
    onSelectCompany: noop, onFilterCompanyJobs: noop, onHarvestCompanyJobs: noop, onSelectIndexedBucket: noop, ...patch,
  }));
}

test("nearby search distinguishes a valid empty response from failed, malformed, aborted and timed out requests", async () => {
  const query = (fetchImpl: Parameters<typeof requestNearbyCompanies>[3], signal?: AbortSignal) =>
    requestNearbyCompanies(121, 31, 2500, fetchImpl, signal, 30);
  assert.deepEqual(await query(async () => Response.json({ ok: true, companies: [] })), []);
  await assert.rejects(query(async () => new Response("error", { status: 503 })), /失败/);
  await assert.rejects(query(async () => { throw new TypeError("offline"); }), /失败/);
  await assert.rejects(query(async () => Response.json({ ok: false, companies: [] })), /失败/);
  await assert.rejects(query(async () => Response.json({ ok: false, failure: "timeout", companies: [] })), /超时/);
  await assert.rejects(query(async () => Response.json({ ok: false, failure: "format", companies: [] })), /格式/);
  await assert.rejects(query(async () => Response.json({ ok: true, companies: [{ name: "缺坐标" }] })), /格式/);
  await assert.rejects(query(async () => Response.json({ ok: true, companies: null })), /格式/);
  await assert.rejects(query(async () => new Response("broken json")), /格式/);
  await assert.rejects(query(async () => Response.json({ ok: true, companies: [poi] }), AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(query(async (_url, init) => new Promise((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  })), /超时/);
});

test("radar never labels loading, collapsed, degraded or failed public searches as zero hits", () => {
  for (const state of [{ collapsed: true }, { loading: true }, { error: "合成失败" }, { warning: "合成降级" }]) {
    assert.doesNotMatch(radar(state), /0 家企业|暂未检索到|未找到/);
  }
  assert.match(radar({ warning: "合成降级" }), /合成降级/);
  assert.match(radar({}), /暂未检索到/);
  assert.doesNotMatch(radar({ collapsed: true }), /按距此排序/);
  assert.match(radar({}), /disabled=""[^>]*>.*缺少岗位坐标/);
  assert.doesNotMatch(radar({}), /已按距此排序/);
  assert.match(radar({ distanceJobCount: 2 }), /已按距此排序/);
  const parts = radar({ companies: [poi, { ...poi, id: "park", kind: "park" }, {
    ...poi, sourceTag: "atlas-index", id: "local", officeJobs: { companyId: "one", jobIds: ["j1"], locationIds: ["loc1"] },
  }] });
  assert.match(parts, /公开企业 1 家/);
  assert.match(parts, /园区 1 处/);
  assert.match(parts, /同址在招 1 岗/);
  const indexed = radar({ companies: [{ ...poi, sourceTag: "atlas-index" }] });
  assert.doesNotMatch(indexed, /暂未检索到|公开企业 1 家/);
  assert.match(indexed, /库内办公点 1 处/);
});

test("explicit expansion, scan, radius and account changes isolate the current radar request and gate distance sorting", async t => {
  type Request = {url: string; signal: AbortSignal; resolve: (value: Response) => void};
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => new Promise<Response>(resolve => {
    requests.push({ url, signal: init.signal!, resolve });
  }));
  const root = createRoot(dom.document.createElement("div") as unknown as HTMLDivElement);
  t.after(async () => { await act(async () => root.unmount()); });
  let current!: ReturnType<typeof useAtlasNearbyRadarController>;
  let sortCalls = 0;
  const scope = {};
  function Probe({ owner, count }: {owner: object; count: number}) {
    const [userLocationFix, setUserLocationFix] = React.useState<UserGeolocationFix | null>(fix);
    const [nearbyRawCompanies, setNearbyRawCompanies] = React.useState<NearbyCompanyHit[]>([]);
    const [nearbyRadiusMeters, setNearbyRadiusMeters] = React.useState(2500);
    const [scannedViewportCenter, setScannedViewportCenter] = React.useState<Parameters<typeof useAtlasNearbyRadarController>[0]["scannedViewportCenter"]>(null);
    current = useAtlasNearbyRadarController({
      active: true, connected: true, data: null, displayedData: null, locatedBuckets: [], anchor: undefined, setAnchor: noop,
      setSort: () => sortCalls++, setDirection: noop, setBucket: noop,
      setPreferLiveResults: noop, setCommandSection: noop, clearNarrowRoleFilters: noop, searchSourceJobs: async () => {},
      activateMapBucket: noop, userLocationFix, setUserLocationFix, nearbySelection: undefined, setNearbySelection: noop,
      nearbyRawCompanies, setNearbyRawCompanies, nearbyRadiusMeters, setNearbyRadiusMeters, scannedViewportCenter, setScannedViewportCenter,
      radarScopeKey: owner, distanceJobCount: count,
    });
    return null;
  }
  const mount = (owner: object, count = 0) => act(async () => root.render(h(Probe, { owner, count })));
  const finish = (n: number, payload: unknown) => act(async () => requests[n]!.resolve(Response.json(payload)));
  await mount(scope);
  assert.equal(requests.length, 0);
  assert.equal(current.nearbyRadarCollapsed, true);
  await act(async () => current.setNearbyRadarCollapsed(false));
  assert.equal(requests.length, 1);
  const expandedScan = current.handleScanViewportArea;
  assert.equal(current.nearbyLoading, true);
  current.useUserLocationAsJobAnchor();
  assert.equal(sortCalls, 0);
  await finish(0, { ok: true, coverage: "partial", companies: [poi] });
  assert.ok(current.nearbyWarning);
  assert.equal(current.nearbyCompanies.length, 1);
  await act(async () => current.setNearbyRefreshSeq(n => n + 1));
  assert.match(requests[1]!.url, /refresh=1/);
  assert.equal(current.nearbyCompanies.length, 0);
  await act(async () => current.setNearbyRadiusMeters(5000));
  assert.equal(requests[1]!.signal.aborted, true);
  assert.match(requests[2]!.url, /radius=5000/);
  await finish(2, { ok: false });
  assert.ok(current.nearbyError);
  await finish(1, { ok: true, companies: [poi] });
  assert.equal(current.nearbyCompanies.length, 0);
  await mount(scope, 2);
  current.useUserLocationAsJobAnchor();
  assert.equal(sortCalls, 1);
  await act(async () => current.setNearbyRadarCollapsed(true));
  assert.notEqual(current.handleScanViewportArea, expandedScan);
  await act(async () => expandedScan({ longitude: 135, latitude: 35 }));
  assert.equal(current.nearbyRadarCollapsed, true);
  assert.equal(requests.length, 3);
  await act(async () => current.handleScanViewportArea({ longitude: 140, latitude: 40 }));
  assert.equal(current.nearbyRadarCollapsed, false);
  assert.match(requests[3]!.url, /lon=140/);
  await mount({});
  assert.equal(current.nearbyRadarCollapsed, true);
  assert.equal(requests[3]!.signal.aborted, true);
  await finish(3, { ok: true, companies: [{...poi, longitude: 140, latitude: 40}] });
  assert.equal(current.nearbyCompanies.length, 0);
  assert.equal(requests.length, 4);
  await act(async () => current.handleScanViewportArea({ longitude: 130, latitude: 35 }));
  assert.match(requests[4]!.url, /lon=130/);
  await act(async () => current.handleUserLocationFixChange(fix));
  assert.equal(requests[4]!.signal.aborted, true);
  assert.match(requests[5]!.url, /lon=121/);
  await finish(5, { ok: true, companies: [poi, { ...poi, id: "remote", longitude: 132 }] });
  assert.deepEqual(current.nearbyCompanies.map(company => company.id), [poi.id]);
  await act(async () => current.handleUserLocationFixChange({ ...fix, source: "ip" }));
  assert.equal(requests.length, 6);
  assert.deepEqual(current.nearbyCompanies, []);
});

test("city, region, country and approximate user fixes do not advertise a precise distance", async () => {
  const { distanceToMapFocusMeters } = await import("../src/components/atlas/prototypes/user-location");
  const point = { longitude: 121.001, latitude: 31 };
  for (const precision of ["country", "region", "city", "unknown"] as const) {
    assert.equal(distanceToMapFocusMeters(fix, { ...point, precision }), null);
  }
  assert.equal(distanceToMapFocusMeters(fix, { ...point, positionBasis: "city-reference" }), null);
  assert.equal(distanceToMapFocusMeters({ ...fix, source: "ip" }, point), null);
  for (const precision of [undefined, "address", "manual", "street"] as const) {
    assert.ok((distanceToMapFocusMeters(fix, { ...point, precision }) ?? 0) > 0);
  }
});

test("revoked browser watch clears workspace location and cancels reverse lookup and queued position fixes", async t => {
  const { useMapUserLocationController } = await import("../src/components/atlas/prototypes/maplibre/useMapUserLocationController");
  const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const fixes: Array<UserGeolocationFix | null> = [];
  let success!: (pos: unknown) => void, watch!: (pos: unknown) => void, denied!: (error: {code: number}) => void;
  const cleared: number[] = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { geolocation: {
    getCurrentPosition(next: typeof success) { success = next; },
    watchPosition(next: typeof watch, error: typeof denied) { watch = next; denied = error; return 8; },
    clearWatch(id: number) { cleared.push(id); },
  } } });
  let reverse!: AbortSignal;
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    reverse = init.signal!;
    return new Promise<Response>(() => {});
  });
  let current!: ReturnType<typeof useMapUserLocationController>;
  function Probe() {
    current = useMapUserLocationController({
      latest: { current: { mode: "global", buckets: [], onUserLocationChange: value => fixes.push(value) } },
      mapInstanceRef: { current: null }, mapLoadedRef: { current: false }, layerModeRef: { current: "street" },
      light: true, supportsRealImagery: false, basemapMaxZoom: undefined, commutePickingMode: undefined,
      setPickMenu: noop, setHoverCard: noop,
    });
    return null;
  }
  const root = createRoot(dom.document.createElement("div") as unknown as HTMLDivElement);
  t.after(async () => {
    await act(async () => root.unmount());
    if (previous) Object.defineProperty(globalThis, "navigator", previous);
    else Reflect.deleteProperty(globalThis, "navigator");
  });
  await act(async () => root.render(h(Probe)));
  await act(async () => current.handleLocateUser());
  await act(async () => success({ coords: { ...fix, accuracy: 8 } }));
  assert.equal(fixes[0]?.longitude, fix.longitude);
  await act(async () => denied({ code: 1 }));
  assert.equal(fixes.at(-1), null);
  assert.equal(reverse.aborted, true);
  assert.deepEqual(cleared, [8]);
  await act(async () => watch({ coords: { ...fix, longitude: 140, accuracy: 9 } }));
  assert.equal(current.userFixRef.current, null);
  assert.equal(fixes.length, 2);
});

test("pending viewport scans are cancelled after a new scan, owner or panel change, or unmount", async t => {
  const { useMapUserLocationController } = await import("../src/components/atlas/prototypes/maplibre/useMapUserLocationController");
  type Options = Parameters<typeof useMapUserLocationController>[0];
  type Scan = NonNullable<Options["latest"]["current"]["onScanViewportArea"]>;
  const requests: { signal: AbortSignal; resolve: (response: Response) => void }[] = [];
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => new Promise<Response>(resolve => {
    requests.push({ signal: init.signal!, resolve });
  }));
  const root = createRoot(dom.document.createElement("div") as unknown as HTMLDivElement);
  let current!: ReturnType<typeof useMapUserLocationController>;
  const map = { getCenter: () => ({ lng: 121.4, lat: 31.2 }) } as unknown as Options["mapInstanceRef"]["current"];
  function Probe({ scan }: { scan: Scan }) {
    const latest = React.useRef<Options["latest"]["current"]>({ mode: "global", buckets: [] });
    latest.current = { mode: "global", buckets: [], onScanViewportArea: scan };
    current = useMapUserLocationController({
      latest, mapInstanceRef: { current: map }, mapLoadedRef: { current: true }, layerModeRef: { current: "street" },
      light: true, supportsRealImagery: false, basemapMaxZoom: undefined, commutePickingMode: undefined,
      setPickMenu: noop, setHoverCard: noop,
    });
    return null;
  }
  const received: string[] = [];
  const mount = (name: string) => act(async () => root.render(h(Probe, { scan: () => { received.push(name); } })));
  const scan = () => act(async () => { void current.handleScanViewportArea(); });
  const finish = (idx: number) => act(async () => requests[idx]!.resolve(Response.json({ ok: true, streetLabel: "合成街道" })));
  await mount("original");
  await scan();
  await scan();
  assert.equal(requests[0]!.signal.aborted, true);
  await finish(0);
  assert.equal(current.scanningViewportArea, true);
  await mount("new scope");
  assert.equal(requests[1]!.signal.aborted, true);
  await finish(1);
  assert.deepEqual(received, []);
  assert.equal(current.scanningViewportArea, false);
  await scan();
  await finish(2);
  assert.deepEqual(received, ["new scope"]);
  await scan();
  await act(async () => root.unmount());
  assert.equal(requests[3]!.signal.aborted, true);
  await finish(3);
  assert.deepEqual(received, ["new scope"]);
});
