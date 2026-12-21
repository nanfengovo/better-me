import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import ts from "typescript";
import { Window } from "happy-dom";
import type { AtlasPrototypeProps } from "../src/components/atlas/prototypes/types.ts";
import type { AtlasMapFocus } from "../src/components/atlas/map-focus.ts";

// Exercise the actual renderer's React effects and event subscriptions; only GPU/network APIs are synthetic.
const dom = new Window({ url: "http://synthetic-map-performance.invalid" });
const frames = new Map<number, FrameRequestCallback>(); let frameId = 0, reduced = false;
const flushCameraFrames = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(16)); };
const instances: SyntheticMap[] = [], markerEvents: string[] = [], markers: SyntheticMarker[] = [], workerCounts: number[] = [];
type CityUpload = { features: Array<{ id: number; properties: { groupId: number; label: string; countText: string; cityCount: number; jobCount: number } }> };
class SyntheticMap {
  visibleTiles = [{ canonical: { z: 10, x: 807, y: 435 } }];
  coveringTiles() { return this.visibleTiles; }
  overviewReads = 0;
  sourceReady = true;
  isSourceLoaded() { return this.sourceReady; }
  radarUploads: Array<{ features: Array<{ geometry: { type: string } }> }> = [];
  cityUploads: Array<CityUpload> = [];
  controls: Array<{ options?: { showZoom?: boolean } }> = [];
  handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  canvas = dom.document.createElement("canvas"); moving = false; removed = false; zoom = 1.65; pitch = 0;
  scrollRates: number[] = []; wheelRates: number[] = [];
  scrollZoom = { setZoomRate: (r: number) => this.scrollRates.push(r), setWheelZoomRate: (r: number) => this.wheelRates.push(r) };
  uploads = 0; boundaryUploads = 0; userLocationData: unknown[] = []; nearbyCompaniesData: unknown[] = []; fits = 0; queries = 0; paints = 0; filters: Array<{ id: string; filter: unknown }> = []; flights: unknown[] = []; jumps: unknown[] = []; eases: Array<{ pitch: number; bearing: number; duration: number }> = []; visibility: Array<[string, string, unknown]> = []; projection: unknown;
  addedSources: string[] = []; addedSourceSpecs: Record<string, unknown> = {}; addedLayers: Array<{ id: string; beforeId?: string; layer: Record<string, unknown> }> = []; images = new Set<string>(); terrain: unknown = null; terrainSets: unknown[] = [];
  lights: unknown[] = []; skies: unknown[] = [];
  paintProps: Array<{ id: string; name: string; value: unknown }> = [];
  featureStates: Array<{ target: { source: string; id: string | number }; state: Record<string, unknown> }> = [];
  queryResults: unknown[] = [{ properties: { bucketId: "synthetic-0" } }]; queryArguments: Array<unknown[]> = [];
  projectedPoint: { x: number; y: number } | null = null;
  constructor(readonly options: Record<string, unknown>) { this.canvas.tabIndex = 0; (options.container as unknown as HTMLElement).append(this.canvas as unknown as Node); instances.push(this); }
  on(name: string, callback: (...args: unknown[]) => void) { this.handlers.set(name, [...(this.handlers.get(name) ?? []), callback]); return this; }
  once(name: string, callback: (...args: unknown[]) => void) { const once = (...args: unknown[]) => { this.handlers.set(name, this.handlers.get(name)!.filter(entry => entry !== once)); callback(...args); }; return this.on(name, once); }
  emit(name: string, event: unknown = {}) { for (const handler of [...(this.handlers.get(name) ?? [])]) handler(event); }
  addControl(control: SyntheticMap["controls"][number]) { this.controls.push(control); } getCanvas() { return this.canvas; } getZoom() { return this.zoom; } getPitch() { return this.pitch; } getBearing() { return 0; }
  center = { lng: 104, lat: 26 };
  getCenter() { return this.center; } getBounds() { return { getWest: () => 100, getEast: () => 110, getSouth: () => 20, getNorth: () => 30 }; }
  resizes = 0; pixelRatioChanges: number[] = [];
  isMoving() { return this.moving; } stop() { this.moving = false; } setCenter() {} resize() { this.resizes++; } setPixelRatio(pr: number) { this.pixelRatioChanges.push(pr); this.resize(); } triggerRepaint() {}
  getStyle() { return this.options.style as { layers: Array<{ id: string }>; sources?: Record<string, unknown> }; }
  getLayer(id: string) { return this.getStyle().layers.some(layer => layer.id === id) || this.addedLayers.some(layer => layer.id === id); }
  getSource(id?: string) {
    if (id === "local-overview") this.overviewReads++;
    const sources = this.getStyle().sources ?? {};
    if (id && !Object.prototype.hasOwnProperty.call(sources, id) && !this.addedSources.includes(id)) return undefined;
    return { setData: (data: unknown) => { if (id === "radar-area") this.radarUploads.push(data as (typeof this.radarUploads)[number]); if (id === "city-references") this.cityUploads.push(data as CityUpload); if (id === "buckets") this.uploads++; if (id === "admin-highlight") this.boundaryUploads++; if (id === "user-location") this.userLocationData.push(data); if (id === "nearby-companies") this.nearbyCompaniesData.push(data); } };
  }
  addSource(id: string, spec?: unknown) { this.addedSources.push(id); this.addedSourceSpecs[id] = spec; }
  addLayer(layer: { id: string } & Record<string, unknown>, beforeId?: string) {
    this.addedLayers.push({ id: layer.id, beforeId, layer });
    const layers = this.getStyle().layers;
    if (beforeId) {
      const idx = layers.findIndex(item => item.id === beforeId);
      if (idx >= 0) { layers.splice(idx, 0, layer); return; }
    }
    layers.push(layer);
  }
  hasImage(id: string) { return this.images.has(id); }
  addImage(id: string) { this.images.add(id); }
  setTerrain(value: unknown) { this.terrain = value; this.terrainSets.push(value); }
  getTerrain() { return this.terrain; }
  setProjection(value: unknown) { this.projection = value; }
  setSky(value: unknown) { this.skies.push(value); }
  setLight(value: unknown) { this.lights.push(value); }
  setFeatureState(target: { source: string; id: string | number }, state: Record<string, unknown>) { this.featureStates.push({ target, state }); }
  setLayoutProperty(id: string, name: string, value: unknown) { this.visibility.push([id, name, value]); }
  easeTo(options: { pitch: number; bearing: number; duration: number }) { this.eases.push(options); }
  setFilter(id: string, filter: unknown) { this.filters.push({ id, filter }); }
  setPaintProperty(id: string, name: string, value: unknown) { this.paints++; this.paintProps.push({ id, name, value }); }
  queryRenderedFeatures(...args: unknown[]) { this.queries++; this.queryArguments.push(args); return this.queryResults; }
  project(coordinates: [number, number]) { return this.projectedPoint ?? { x: coordinates[0], y: coordinates[1] }; }
  fitBounds() { this.fits++; }
  jumpTo(options: { zoom?: number }) { if (typeof options.zoom === "number") this.zoom = options.zoom; this.jumps.push(options); }
  flyTo(options: unknown) { this.flights.push(options); } remove() { this.removed = true; }
}
class SyntheticMarker {
  element?: HTMLElement; lngLat?: { lng: number; lat: number };
  constructor(options?: { element?: HTMLElement }) { markerEvents.push("create"); this.element = options?.element; markers.push(this); }
  setLngLat(coords: [number, number]) { this.lngLat = { lng: coords[0], lat: coords[1] }; return this; }
  addTo() { return this; }
  getElement() { return this.element; }
  getLngLat() { return this.lngLat; }
  remove() { markerEvents.push("remove"); }
}
const resizeObservers: Array<{ notify: () => void; disconnected: boolean }> = [];
const globals = { window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
  ResizeObserver: class { disconnected = false; constructor(readonly notify: () => void) { resizeObservers.push(this); } observe() {} disconnect() { this.disconnected = true; } }, requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; }, cancelAnimationFrame: (id: number) => { frames.delete(id); },
  IS_REACT_ACT_ENVIRONMENT: true, __atlasPerformanceMap: SyntheticMap, __atlasPerformanceMarker: SyntheticMarker, __atlasSetWorkerCount: (count: number) => workerCounts.push(count) };
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
Object.defineProperty(dom, "matchMedia", { configurable: true, value: () => ({ get matches() { return reduced; }, addEventListener() {}, removeEventListener() {} }) });
const realFetch = globalThis.fetch;
globalThis.fetch = async input => new Response(JSON.stringify(String(input).endsWith("style.json") ? {
  version: 8, sources: { openmaptiles: { type: "vector", url: "https://synthetic.invalid/planet" } },
  layers: [
    { id: "building", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 12, filter: ["==", ["get", "class"], "building"], paint: { "fill-color": "#123456" } },
    { id: "building-secondary", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 13, filter: ["==", "class", "building-part"], paint: { "fill-color": "#654321" } },
  ],
  glyphs: "https://synthetic.invalid/{fontstack}/{range}.pbf",
} : { type: "FeatureCollection", features: [] }), { headers: { "content-type": "application/json" } });
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "maplibre-gl") return { url: "data:text/javascript,export const Map=globalThis.__atlasPerformanceMap,Marker=globalThis.__atlasPerformanceMarker;export class AttributionControl{};export class NavigationControl{constructor(options){this.options=options}};export class ScaleControl{};export const setWorkerUrl=()=>{};export const setWorkerCount=globalThis.__atlasSetWorkerCount;export const prewarm=()=>{};", shortCircuit: true };
    if (specifier.endsWith("?url")) return { url: "data:text/javascript,export default '/synthetic-local-map-asset';", shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { source: "export {};", format: "module", shortCircuit: true };
    if (url.endsWith("/MapLibrePrototype.tsx")) return { source: ts.transpileModule(readFileSync(new URL(url), "utf8").replaceAll("import.meta.env.BASE_URL", "'/'"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, format: "module", shortCircuit: true };
    return nextLoad(url, context);
  },
});
const React = await import("react"), { createRoot } = await import("react-dom/client");
const { MapLibrePrototype } = await import("../src/components/atlas/prototypes/MapLibrePrototype.tsx");
const { createElement: h, act } = React;
after(() => { hooks.deregister(); globalThis.fetch = realFetch; dom.happyDOM.abort(); for (const [key, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } });

function syntheticCity(label: string, longitude: number, ...jobIds: string[]): AtlasPrototypeProps["buckets"][number] {
  return { id: label, label, longitude, latitude: 30, jobIds, jobCount: jobIds.length, categories: [], locationIds: [], pinCount: 0,
    displayGrade: "city", precision: "city", positionBasis: "city-reference" };
}

test("city references deduplicate jobs and offer every member before any zoom or selection", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const selected: string[] = [];
  const cityReferences = [
    syntheticCity("甲城", 100, "shared", "a"), syntheticCity("乙城", 106, "shared", "b"),
    syntheticCity("丙城", 140, "c"), syntheticCity("无效", Number.NaN, "invalid"),
  ];
  const props: AtlasPrototypeProps = { mode: "global", buckets: [], basemap: null, visual: { autoRotate: false }, cityReferences,
    onPick: () => assert.fail("a city cannot be selected as an office"),
    onActivateBucket: () => assert.fail("a city cannot open office details"),
    onSelectCityReference: id => selected.push(id) };
  try {
    await act(async () => { root.render(h(MapLibrePrototype, props)); for (let i = 0; i < 4; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    map.project = ([longitude]) => ({ x: (longitude - 100) * 2 ** map.zoom + 100, y: 100 });
    await act(async () => { map.emit("load"); map.emit("moveend"); });
    const initial = map.cityUploads.at(-1)!.features;
    assert.equal(initial.length, 2, "nearby cities share one visible marker");
    for (const marker of initial) {
      assert.ok(Number.isSafeInteger(marker.id) && marker.id > 0, "vector tiles require positive integer feature IDs");
      assert.equal(marker.id, marker.properties.groupId);
    }
    assert.equal(new Set(initial.map(feature => feature.id)).size, initial.length);
    const group = initial.find(feature => feature.properties?.cityCount === 2)!;
    assert.equal(group.properties?.countText, "3");
    assert.equal(group.properties?.label, "2 个城市", "a cluster must not assign all jobs to its anchor city");
    assert.equal(JSON.stringify(initial).includes("shared"), false, "worker payloads omit raw job IDs");
    const uploads = map.cityUploads.length;
    await act(async () => map.emit("moveend"));
    assert.equal(map.cityUploads.length, uploads);
    const hit = async (...features: typeof initial) => {
      map.queryResults = features.map(feature => ({ ...feature, layer: { id: "city-reference-halos" } }));
      await act(async () => map.emit("click", { point: { x: 100, y: 100 } }));
    };
    const initialEases = map.eases.length;
    await hit(group, group);
    const members = () => [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-pick-menu-list button")];
    assert.deepEqual(members().map(item => item.title).sort(), ["乙城", "甲城"]);
    assert.equal(dom.document.activeElement, members()[0]);
    await act(async () => { members()[0]!.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    assert.equal(members().length, 0);
    assert.deepEqual(selected, []);
    const getSource = map.getSource.bind(map);
    const query = map.queryRenderedFeatures.bind(map);
    map.getSource = id => id === "office-overview" ? Object.assign(getSource(id)!, { getClusterExpansionZoom: async () => 5 }) : getSource(id);
    const adjacent = { layer: { id: "office-groups" }, properties: { point_count: 2 },
      geometry: { type: "Point", coordinates: [100 + 19 / 2 ** map.zoom, 30] } };
    map.queryRenderedFeatures = (area, filters) => {
      const { layers } = filters as { layers: string[] };
      if (layers.includes("office-groups")) return Array.isArray(area) ? [adjacent] : [];
      return query(area, filters);
    };
    await hit(group);
    assert.equal(members().length, 2, "a nearby office cluster inside touch tolerance must not steal the exact city hit");
    map.queryRenderedFeatures = query;
    map.getSource = getSource;
    await act(async () => members().find(item => item.title === "乙城")!.click());
    assert.deepEqual(selected, ["乙城"]);
    assert.equal(map.eases.length, initialEases, "a city choice must not fly to the badge anchor");
    selected.length = 0;
    map.zoom = 5;
    await act(async () => { map.emit("move"); flushCameraFrames(); });
    assert.equal(map.cityUploads.at(-1)!.features.length, 3, "clusters expand while the gesture is in progress");
    const afterZoom = map.cityUploads.length;
    await act(async () => {
      for (let i = 0; i < 30; i++) { map.zoom = i % 2 ? 4.9 : 1.8; map.emit("move"); }
      flushCameraFrames();
      map.emit("moveend");
    });
    assert.equal(map.cityUploads.length, afterZoom, "a burst with the same final groups avoids repeated worker uploads");
    const expanded = map.cityUploads.at(-1)!.features;
    const a = expanded.find(feature => feature.properties?.label === "甲城")!;
    const b = expanded.find(feature => feature.properties?.label === "乙城")!;
    assert.ok(a && b);
    assert.notEqual(a.id, b.id);
    assert.ok(!expanded.some(feature => feature.id === group.id), "a stale cluster must not select a new marker");
    assert.equal(expanded.find(feature => feature.properties.label === "丙城")?.id,
      initial.find(feature => feature.properties.label === "丙城")?.id, "unaffected cities preserve feature state");
    await hit(a, b, a);
    const choices = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-pick-menu-list button")];
    assert.equal(choices.length, 2, "overlapping hits need an explicit choice without duplicate entries");
    await act(async () => choices.find(item => item.title === "乙城")!.click());
    await hit(a, a);
    assert.deepEqual(selected, ["乙城", "甲城"]);
    await act(async () => root.render(h(MapLibrePrototype, { ...props, cityReferences: [cityReferences[2]!] })));
    await hit(a);
    assert.equal(selected.length, 2, "an old tile cannot select the wrong city after filtering");
    map.zoom = 13;
    await hit(map.cityUploads.at(-1)!.features[0]!);
    assert.equal(selected.length, 2, "city references are inactive at office scale");
    await act(async () => map.emit("moveend"));
    const preset = [...host.querySelectorAll<HTMLButtonElement>(".atlas-zoom-presets button")].find(button => button.textContent === "城市")!;
    await act(async () => preset.click());
    const flight = map.flights.at(-1) as { center: number[]; zoom: number };
    assert.deepEqual(flight.center, [140, 30], "return to the remaining city, not the previous cluster");
    map.zoom = flight.zoom;
    assert.ok(map.zoom < 12);
    await act(async () => map.emit("moveend"));
    await hit(map.cityUploads.at(-1)!.features[0]!);
    assert.equal(selected.at(-1), "丙城", "city preset restores city picks after a street view");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("job view shortcuts respect the explicit location precision even with a city filter", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const props: AtlasPrototypeProps = { mode: "global", basemap: null, buckets: [], onReturnToDistribution() {},
    selectedCityId: "甲城", cityReferences: [syntheticCity("甲城", 100, "a")] };
  const shortcuts = () => [...host.querySelectorAll<HTMLButtonElement>(".atlas-zoom-presets button")];
  try {
    await act(async () => { root.render(h(MapLibrePrototype, props)); for (let i = 0; i < 4; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    await act(async () => map.emit("load"));
    assert.deepEqual(shortcuts().filter(item => !item.hidden).map(item => item.textContent), ["全景", "城市"]);
    for (const precision of ["country", "region", "unknown", "city", "street", "address", "manual"] as const) {
      const focus = { precision, longitude: 121.48, latitude: 31.21, requestId: precision, jobId: "a" };
      await act(async () => root.render(h(MapLibrePrototype, { ...props, selectedJobId: "a", focus })));
      const visible = shortcuts().filter(item => !item.hidden);
      const count = precision === "address" || precision === "manual" ? 4 : precision === "street" ? 3 : precision === "city" ? 2 : 1;
      assert.deepEqual(visible.map(item => item.textContent), ["全景", "城市", "街道", "楼宇"].slice(0, count), precision);
      const flights = map.flights.length;
      await act(async () => shortcuts()[3]!.click());
      assert.equal(map.flights.length, flights + Number(count === 4), "hidden controls cannot force a building zoom");
      if (count === 4) assert.deepEqual((map.flights.at(-1) as {center: number[]}).center, [121.48, 31.21]);
      assert.ok(host.querySelector(".atlas-zoom-slider"), "manual exploration remains available");
    }
    const street = { ...syntheticCity("路口", 110, "a"), positionBasis: undefined, precision: undefined, displayGrade: "street" as const };
    await act(async () => root.render(h(MapLibrePrototype, { ...props, selectedCityId: undefined, selectedBucketId: street.id, buckets: [street] })));
    assert.deepEqual(shortcuts().filter(item => !item.hidden).map(item => item.textContent), ["全景", "城市", "街道"]);
    const building = { ...street, displayGrade: "building" as const };
    const second = { ...building, id: "office2", label: "另一处办公楼", longitude: 115 };
    await act(async () => root.render(h(MapLibrePrototype, { ...props, selectedCityId: undefined, cityReferences: [],
      buckets: [building, second], onActivateBucket: () => assert.fail("the city shortcut must not open job details") })));
    await act(async () => shortcuts()[1]!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[role="option"][title="另一处办公楼"]')!.click());
    assert.deepEqual((map.flights.at(-1) as {center: number[]}).center, [115, 30]);
    assert.equal((map.flights.at(-1) as {zoom: number}).zoom, 11.8);
    assert.equal(host.querySelector(".atlas-map-location-browser"), null);
    for (const selectedBucketId of [undefined, building.id]) {
      await act(async () => root.render(h(MapLibrePrototype, { ...props, selectedCityId: undefined, cityReferences: [],
        buckets: [building], selectedJobId: "unlocated", selectedBucketId })));
      assert.deepEqual(shortcuts().filter(item => !item.hidden).map(item => item.textContent), ["全景"],
        "a different job's only plotted office cannot be used for the selected job");
      const flights = map.flights.length;
      await act(async () => shortcuts()[3]!.click());
      assert.equal(map.flights.length, flights);
    }
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("a new camera command cancels any queued slider frame and ignores an earlier step target", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const props: AtlasPrototypeProps = { mode: "global", buckets: [], basemap: null, visual: { autoRotate: false }, onPick: () => {} };
  try {
    await act(async () => { root.render(h(MapLibrePrototype, props)); for (let i = 0; i < 4; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); flushCameraFrames(); });
    const slider = host.querySelector<HTMLInputElement>(".atlas-zoom-slider")!;
    const zoomIn = host.querySelector<HTMLButtonElement>('button[aria-label="放大地图"]')!;
    const city = [...host.querySelectorAll<HTMLButtonElement>(".atlas-zoom-presets button")].find(b => b.textContent === "城市")!;
    const drag = (value: string) => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(slider, value);
      slider.dispatchEvent(new dom.Event("input", { bubbles: true }));
    };
    map.jumps.length = 0;
    await act(async () => { drag("15.3"); city.click(); flushCameraFrames(); });
    assert.equal(map.jumps.length, 0, "old slider work must not overwrite the new camera");
    map.zoom = 11.8;
    await act(async () => { map.emit("zoom"); map.emit("zoomend"); });
    assert.equal(host.querySelector(".atlas-zoom-telemetry strong")?.textContent, "城市");
    assert.equal(city.getAttribute("aria-pressed"), "true");
    await act(async () => { zoomIn.click(); drag("6.4"); flushCameraFrames(); zoomIn.click(); });
    assert.equal((map.eases.at(-1) as unknown as {zoom: number}).zoom, 7.4, "new nudges use the latest slider position");
    await act(async () => { drag("13.7"); zoomIn.click(); flushCameraFrames(); });
    assert.equal((map.eases.at(-1) as unknown as {zoom: number}).zoom, 14.7, "a step follows even a pending slider value");
    assert.equal(map.jumps.length, 1);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("an explicit distribution request replaces an in-flight preset and any queued slider change", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const props: AtlasPrototypeProps = { mode: "global", basemap: null, bounds: [120, 30, 122, 32],
    buckets: [], framingKey: "first", visual: { viewMode: "flat" } };
  try {
    await act(async () => { root.render(h(MapLibrePrototype, props)); for (let i = 0; i < 4; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); flushCameraFrames(); });
    const slider = host.querySelector<HTMLInputElement>(".atlas-zoom-slider")!;
    const before = map.fits;
    const jumps = map.jumps.length;
    await act(async () => {
      map.emit("zoomstart");
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(slider, "14.6");
      slider.dispatchEvent(new dom.Event("input", { bubbles: true }));
      root.render(h(MapLibrePrototype, { ...props, framingKey: "explicit", reframeRequest: 1 }));
    });
    await act(async () => { flushCameraFrames(); map.emit("zoomend"); });
    assert.equal(map.fits, before + 1);
    assert.equal(map.jumps.length, jumps, "stale slider intent cannot override the fit");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("jumpTo during a slider scrub samples the latest position, a touch without a drag settles it", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const views: number[] = [];
  const props: AtlasPrototypeProps = { mode: "domestic", basemap: null, buckets: [], cityReferences: [syntheticCity("甲城", 110, "a")],
    onViewChange: v => views.push(v.zoom), visual: { viewMode: "flat" } };
  try {
    await act(async () => { root.render(h(MapLibrePrototype, props)); for (let i = 0; i < 4; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); flushCameraFrames(); });
    let projects = 0;
    map.project = () => { projects++; return { x: 150, y: 150 }; };
    const original = map.jumpTo.bind(map);
    map.jumpTo = (opts, data?: unknown) => {
      original(opts);
      for (const event of ["movestart", "move", "zoomstart", "zoom", "zoomend", "moveend"]) map.emit(event, data);
    };
    const slider = host.querySelector<HTMLInputElement>(".atlas-zoom-slider")!;
    await act(async () => {
      for (let n = 0; n < 15; n++) {
        Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(slider, String(4 + n / 10));
        slider.dispatchEvent(new dom.Event("input", { bubbles: true }));
        flushCameraFrames();
      }
      map.emit("touchstart"); flushCameraFrames();
    });
    assert.equal(map.zoom, 5.4);
    assert.ok(projects < 8, "synthetic moveend from every jump must not reproject every frame: " + projects);
    assert.equal(views.at(-1), map.zoom);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("a short horizontal pan reveals a previously off-screen city even at globe zoom", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const props: AtlasPrototypeProps = { mode: "domestic", basemap: null, buckets: [], cityReferences: [syntheticCity("甲城", 34.8, "a")],
    visual: { viewMode: "flat" } };
  try {
    await act(async () => { root.render(h(MapLibrePrototype, props)); for (let i = 0; i < 4; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    map.center.lng = -0.49;
    map.zoom = 3;
    map.project = ([lng]) => ({ x: 400 + (lng - map.center.lng) * 4096 / 360, y: 250 });
    await act(async () => {
      map.emit("load");
      Object.defineProperties(map.options.container, { clientWidth: { value: 800 }, clientHeight: { value: 500 } });
      resizeObservers.at(-1)!.notify();
      flushCameraFrames();
      map.emit("moveend");
    });
    assert.equal(map.cityUploads.at(-1)?.features.length ?? 0, 0);
    await act(async () => { map.center.lng = 0.49; map.emit("moveend"); });
    assert.equal(map.cityUploads.at(-1)?.features.length, 1);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("returning to cached tiles clears the slow preview without a successful network event", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const props: AtlasPrototypeProps = { mode: "domestic", buckets: [], visual: { viewMode: "flat" },
    basemap: { id: "openfreemap-synthetic", name: "Synthetic", maxZoom: 22, type: "vector-style",
      styleUrl: "http://127.0.0.1/style.json", attributions: [{ label: "Synthetic", url: "https://synthetic.invalid" }] } };
  const status = () => host.querySelector(".atlas-map-basemap-warning")?.textContent ?? "";
  try {
    await act(async () => { root.render(h(MapLibrePrototype, props)); for (let i = 0; i < 6; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    map.zoom = 10;
    await act(async () => {
      map.emit("load");
      map.sourceReady = false;
      map.emit("sourcedataloading", { sourceId: "basemap:openmaptiles" });
      await new Promise(resolve => setTimeout(resolve, 1550));
    });
    assert.match(status(), /加载中/);
    const reads = map.overviewReads;
    await act(async () => {
      for (let i = 0; i < 20; i++) {
        map.zoom = 10 + i * 0.08;
        map.emit("move"); map.emit("moveend", { atlasScrub: true }); map.emit("render"); flushCameraFrames();
      }
    });
    assert.ok(map.overviewReads - reads < 8, "stable slow preview cannot bypass camera sampling on render: " + (map.overviewReads - reads));
    await act(async () => { map.sourceReady = true; map.emit("moveend"); map.emit("idle"); flushCameraFrames(); });
    assert.equal(status(), "");
    assert.equal(host.querySelector(".atlas-map-center-label")?.textContent ?? "", "");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("coincident city references remain selectable by touch and through the keyboard location list", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const cityReferences = [syntheticCity("A City", 100, "a"), syntheticCity("B City", 100, "b")];
  let selected: string | undefined;
  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, { mode: "global", buckets: [], basemap: null, cityReferences, onSelectCityReference: id => { selected = id; } }));
      for (let i = 0; i < 4; i++) await nextTurn();
    });
    const map = instances.at(-1)!;
    await act(async () => map.emit("load"));
    map.queryResults = map.cityUploads.at(-1)!.features;
    await act(async () => map.emit("click", { point: { x: 100, y: 30 } }));
    assert.equal(host.querySelectorAll(".atlas-map-pick-menu-list button").length, 2, "zoom cannot separate identical coordinates");
    await act(async () => host.querySelector<HTMLButtonElement>(".atlas-map-pick-menu button")!.click());
    const trigger = host.querySelector<HTMLButtonElement>(".atlas-map-location-trigger")!;
    assert.match(trigger.textContent ?? "", /城市参考/);
    await act(async () => trigger.click());
    const input = host.querySelector(".atlas-map-location-search input")!;
    assert.equal(dom.document.activeElement, input);
    await act(async () => {
      input.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      const queued = [...frames.values()]; frames.clear(); queued.forEach(callback => callback(16));
    });
    const option = dom.document.activeElement as unknown as HTMLButtonElement;
    assert.equal(option.getAttribute("role"), "option");
    assert.doesNotMatch(option.id, /\s/, "city IDs may contain spaces and cannot be raw aria-activedescendant IDs");
    assert.equal(host.querySelector(".atlas-map-location-list")!.getAttribute("aria-activedescendant"), option.id);
    assert.match(option.getAttribute("aria-label") ?? "", /城市参考/);
    await act(async () => option.click());
    assert.equal(selected, option.title);
    assert.equal(dom.document.activeElement, trigger);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("city references exclude the back of the globe and refresh when the same camera finishes its projection change", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const cityReferences = [syntheticCity("East", 179, "e"), syntheticCity("West", -179, "w"), syntheticCity("Behind", 0, "hidden")];
  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, { mode: "global", buckets: [], basemap: null, cityReferences }));
      for (let i = 0; i < 4; i++) await nextTurn();
    });
    const map = instances.at(-1)!;
    map.center.lng = 180;
    map.project = ([longitude]) => ({ x: longitude, y: 30 });
    let globeVisible = false;
    Object.assign(map, { getProjection: () => ({ type: "globe" }),
      unproject: ([x]: number[]) => ({ lng: globeVisible && x === 360 ? 180 : x, lat: 30 }) });
    await act(async () => { map.emit("load"); map.emit("moveend"); });
    globeVisible = true;
    await act(async () => { map.emit("projectiontransition"); map.emit("render"); });
    const visible = map.cityUploads.at(-1)!.features;
    assert.equal(visible.length, 1);
    assert.equal(visible[0]!.properties?.jobCount, 2, "the two sides of the date line must group together without the far side");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("a camera restored from Cesium keeps its frame until the map query changes", async () => {
  const host=dom.document.createElement("div"); dom.document.body.append(host);
  const root=createRoot(host as unknown as HTMLElement);
  const saved={center:[121.34,31.12] as [number,number],zoom:16,pitch:42,bearing:12};
  const props:AtlasPrototypeProps={mode:"domestic",buckets:[],basemap:null,
    bounds:[120,30,122,32],framingKey:"same-search",initialView:saved,restoreInitialView:true,visual:{viewMode:"spatial"}};
  try {
    await act(async()=>{root.render(h(MapLibrePrototype,props));for(let i=0;i<4;i++)await nextTurn();});
    const map=instances.at(-1)!;
    await act(async()=>map.emit("load"));
    assert.equal(map.fits,0);
    assert.ok(map.jumps.some(value=>typeof value==="object"&&value!==null&&"center" in value&&JSON.stringify(value.center)===JSON.stringify(saved.center)));
    await act(async()=>root.render(h(MapLibrePrototype,{...props,framingKey:"new-search",bounds:[112,22,114,24]})));
    assert.equal(map.fits,1);
  } finally { await act(async()=>root.unmount());host.remove(); }
});

test("restoring a street camera with no result bounds survives initial container sizing", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const saved = { center: [121.5, 31.2] as [number, number], zoom: 9.8, pitch: 0, bearing: 0 };
  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, { mode: "global", buckets: [], basemap: null, initialView: saved, restoreInitialView: true, visual: { autoRotate: false } }));
      for (let i = 0; i < 4; i++) await nextTurn();
    });
    const map = instances.at(-1)!;
    map.zoom = saved.zoom;
    await act(async () => map.emit("load"));
    const initialJumps = map.jumps.length;
    Object.defineProperties(map.options.container, { clientWidth: { value: 390 }, clientHeight: { value: 560 } });
    resizeObservers.at(-1)!.notify();
    await act(async () => {
      const queued = [...frames.values()]; frames.clear(); queued.forEach(callback => callback(16));
    });
    assert.equal(map.jumps.length, initialJumps, "resizing must not reset a local view to the whole globe");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("window resizing is frame-coalesced, skips hidden geometry and cancels on unmount", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const flushFrames = () => { const queued = [...frames.values()]; frames.clear(); queued.forEach(callback => callback(16)); };
  try {
    await act(async () => { root.render(h(MapLibrePrototype, { mode: "domestic", buckets: [], basemap: null, visual: { autoRotate: false } })); for (let i = 0; i < 4; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    await act(async () => map.emit("load"));
    const observer = resizeObservers.at(-1)!;
    const element = map.options.container as HTMLElement;
    let width = 700;
    Object.defineProperties(element, { clientWidth: { configurable: true, get: () => width }, clientHeight: { configurable: true, get: () => 500 } });
    const initialResizes = map.resizes;
    assert.equal(map.options.trackResize, false, "Atlas owns the container resize observer");
    observer.notify(); observer.notify(); observer.notify();
    assert.equal(map.resizes, initialResizes, "observer delivery must not synchronously write layout");
    assert.equal(frames.size, 1);
    await act(async () => flushFrames()); assert.equal(map.resizes, initialResizes + 1);
    observer.notify(); await act(async () => flushFrames());
    assert.equal(map.resizes, initialResizes + 1, "an unchanged viewport must not resize the canvas or emit map move events");
    width = 0; observer.notify(); await act(async () => flushFrames()); assert.equal(map.resizes, initialResizes + 1);
    width = 700; observer.notify(); await act(async () => flushFrames()); assert.equal(map.resizes, initialResizes + 2);
    observer.notify(); await act(async () => root.unmount());
    assert.equal(frames.size, 0); assert.equal(observer.disconnected, true); assert.equal(map.removed, true);
  } finally { if (!instances.at(-1)?.removed) await act(async () => root.unmount()); host.remove(); }
});

test("real map effects keep one renderer and unchanged worker data across camera/UI updates, while selection, point changes and office focus remain live", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host); const root = createRoot(host as unknown as HTMLDivElement);
  const basemap = { id: "synthetic", name: "Synthetic", maxZoom: 22, type: "vector-style" as const, styleUrl: "http://127.0.0.1/style.json", attributions: [{ label: "Synthetic", url: "https://synthetic.invalid" }] };
  const buckets = Array.from({ length: 100 }, (_, i) => ({ id: `synthetic-${i}`, label: `Synthetic ${i}`, latitude: i < 2 ? 31 : i < 4 ? 80 : 85, longitude: 121, jobCount: i + 1, displayGrade: "address", categories: [{ color: "#123456", jobCount: i + 1 }] })) as unknown as AtlasPrototypeProps["buckets"];
  let views = 0;
  let picked: string | undefined;
  let props: AtlasPrototypeProps = { mode: "global", buckets, basemap, visual: { autoRotate: false }, onViewChange: () => { views++; }, onPick: bucket => { picked = bucket.id; } };
  const render = async (next: Partial<AtlasPrototypeProps> = {}) => { props = { ...props, ...next }; await act(async () => { root.render(h(MapLibrePrototype, props)); for (let i = 0; i < 4; i++) await nextTurn(); }); };
  try {
    await render(); const map = instances.at(-1)!; assert.ok(map); await act(async () => { map.emit("load"); map.emit("render"); });
    assert.deepEqual(map.projection, { type: "globe" }); assert.equal(map.options.maxZoom, 22); assert.equal(map.uploads, 0);
    // The initial style may already have applied its palette during load.
    // Measure subsequent writes relative to that renderer, including address selection.
    const paintsAfterLoad = map.paints;
    const building3d = (map.options.style as { layers: Array<Record<string, unknown>> }).layers.find(layer => layer.id === "basemap:building:3d");
    assert.ok(building3d, `vector OSM building footprints receive a 3D extrusion layer; got: ${JSON.stringify(((map.options.style as { layers: Array<Record<string, unknown>> }).layers).map(layer => layer.id))}; UI: ${host.textContent}`);
    assert.equal(building3d!.type, "fill-extrusion"); assert.equal(building3d!.source, "basemap:openmaptiles");
    const buildingFilter = building3d!.filter as unknown[];
    assert.deepEqual(buildingFilter.slice(0, 2), ["all", ["any", ["==", ["get", "class"], "building"], ["==", ["get", "class"], "building-part"]]]);
    assert.match(JSON.stringify(buildingFilter[2]), /hide_3d/);
    const paint = building3d!.paint as Record<string, unknown[]>;
    assert.deepEqual(paint["fill-extrusion-height"], ["interpolate", ["linear"], ["zoom"], 13, 0, 15,
      ["to-number", ["coalesce", ["get", "render_height"], ["get", "height"], 0], 0]]);
    assert.deepEqual(paint["fill-extrusion-base"]!.slice(0, 6), ["interpolate", ["linear"], ["zoom"], 13, 0, 15]);
    const styleLayers = (map.options.style as { layers: Array<Record<string, any>> }).layers;
    const buildingEdges = styleLayers.find(layer => layer.id === "basemap:building:3d-edges");
    assert.ok(buildingEdges, "height-backed building extrusions have a fine footprint edge layer");
    assert.deepEqual(buildingEdges!.filter, building3d!.filter, "the same basemap and height filters apply to footprint edges");
    assert.equal(styleLayers.filter(layer => /:3d(?:-edges)?$/.test(layer.id)).length, 2, "duplicate fill styles for one building source do not duplicate 3D volumes");
    assert.ok(styleLayers.findIndex(layer => layer.id === "basemap:building:3d") < styleLayers.findIndex(layer => layer.id === "basemap:building:3d-edges"), "footprint edges render above the building volume");
    const detailedLabels = styleLayers.find(layer => layer.id === "bucket-detail-labels");
    assert.equal(detailedLabels!.minzoom, 11, "complete address labels appear at neighborhood scale rather than crowding the world view");
    assert.deepEqual((detailedLabels!.layout as Record<string, unknown>)["text-field"], ["get", "fullLabel"]);
    const stackLayer = styleLayers.find(layer => layer.id === "bucket-stack-markers");
    assert.ok(stackLayer, "exactly co-located source addresses receive one visible aggregate marker");
    const initialBucketData = (map.options.style as any).sources.buckets.data;
    const stack = initialBucketData.features.find((feature: any) => feature.properties.kind === "stack" && feature.geometry.coordinates[1] === 31);
    assert.deepEqual(stack?.geometry.coordinates, [121, 31]);
    assert.equal(stack?.properties.stackLocationCount, 2);
    assert.equal(stack?.properties.stackJobCount, 3);
    assert.ok(styleLayers.findIndex(layer => layer.id === "admin-highlight-fill") < styleLayers.findIndex(layer => layer.id === "admin-highlight-casing"));
    assert.ok(styleLayers.findIndex(layer => layer.id === "admin-highlight-casing") < styleLayers.findIndex(layer => layer.id === "admin-highlight-stroke"));
    assert.match(host.textContent ?? "", /办公地址100/, "source-backed office points have an explicit address browser even when map labels collide");
    const locationTrigger = host.querySelector<HTMLButtonElement>("[aria-label='查看可点办公地址，共 100 个地点']");
    assert.ok(locationTrigger);
    await act(async () => { locationTrigger!.click(); await nextTurn(); });
    const locationOptions = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-location-list button")];
    assert.equal(locationOptions.length, 100, "the address browser keeps every mappable office location selectable");
    assert.equal(locationOptions[0]!.title, "Synthetic 99", "address options are ordered by job count for quick scanning");
    await act(async () => { locationOptions[0]!.click(); await nextTurn(); });
    assert.equal(picked, "synthetic-99", "address browser selection reaches the same onPick callback as a map click");
    const mounted = instances.length;
    const boundaryUploads = map.boundaryUploads;
    for (let i = 0; i < 30; i++) await render({ initialView: { zoom: 2 + i / 10, center: [104, 26], pitch: 0, bearing: 0 }, visual: { autoRotate: false }, onViewChange: () => { views++; } });
    assert.equal(instances.length, mounted); assert.equal(map.uploads, 0); assert.equal(map.paints, paintsAfterLoad, "camera and UI updates do not repaint the base style"); assert.equal(map.filters.length, 3, "initial boundary filters are initialized once");
    assert.equal(map.boundaryUploads, boundaryUploads, "camera/UI progress does not retransmit unchanged administrative geometry");
    await render({ selectedBucketId: "synthetic-0", selectedRegionId: "CN" });
    assert.equal(map.uploads, 0); assert.equal(map.paints, paintsAfterLoad + 1, "only the selected region is repainted"); assert.equal(map.filters.length, 5);
    assert.equal(map.boundaryUploads, boundaryUploads, "changing a selected job or region only changes highlights, not the unchanged boundary source");
    assert.match(JSON.stringify(map.filters.find(entry => entry.id === "bucket-labels")!.filter), /synthetic-0/);
    const focus: AtlasMapFocus = { jobId: "synthetic-job", locationId: "synthetic-office", longitude: 121.123456, latitude: 31.234567, precision: "address", zoom: 16.5, requestId: "focus-one" };
    const markersBeforeFocus = markerEvents.filter(value => value === "create").length;
    await render({ selectedJobId: "synthetic-job", focus });
    assert.equal(markerEvents.filter(value => value === "create").length, markersBeforeFocus + 1); assert.equal(map.flights.length, 1); assert.equal((map.flights[0] as { zoom: number }).zoom, 16.5);
    for (let i = 0; i < 10; i++) await render({ onViewChange: () => { views++; } });
    assert.equal(markerEvents.filter(value => value === "create").length, markersBeforeFocus + 1); assert.equal(map.uploads, 0); assert.equal(map.flights.length, 1); assert.equal(map.filters.length, 5, "camera/UI rerenders do not rewrite boundary filters");
    await render({ selectedJobId: "another-job" }); assert.equal(markerEvents.at(-1), "remove");
    await render({ buckets: buckets.map((bucket, index) => index ? bucket : { ...bucket, longitude: 120 }) }); assert.equal(map.uploads, 1);
    map.queryResults = [{ properties: { bucketId: "synthetic-0" } }];
    await act(async () => { map.emit("click", { point: { x: 136, y: 31 } }); await nextTurn(); });
    assert.match(host.textContent ?? "", /附近有 2 个地点/, "exactly co-located offices can be opened as an explicit choice");
    assert.deepEqual(map.queryArguments.at(-1)?.[0], [[108, 3], [164, 59]], "click hit test queries a 56px screen-space region for touch-friendly office selection");
    assert.ok((map.queryArguments.at(-1)?.[1] as { layers: string[] }).layers.includes("bucket-stack-markers"), "the aggregate marker itself participates in click hit tests");
    const firstStackChoice = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-pick-menu-list button")].find(button => button.title === "Synthetic 0"); assert.ok(firstStackChoice);
    await act(async () => { firstStackChoice!.click(); await nextTurn(); });
    assert.equal(picked, "synthetic-0", "an exact-coordinate stack still selects an individual source office");
    picked = undefined;
    map.queryResults = [{ properties: { bucketId: "synthetic-99" }, layer: { id: "bucket-detail-labels" } }];
    await act(async () => { map.emit("click", { point: { x: 400, y: 300 } }); await nextTurn(); });
    assert.equal(picked, "synthetic-99", "a visible address label is clickable even though it is offset from its marker");
    assert.ok((map.queryArguments.at(-1)?.[1] as { layers: string[] }).layers.includes("bucket-detail-labels"), "click queries complete address labels as well as the marker layers");
    picked = undefined;
    map.queryResults = [{ properties: { bucketId: "synthetic-0" } }, { properties: { bucketId: "synthetic-1" } }, { properties: { bucketId: "synthetic-1" } }];
    await act(async () => { map.emit("click", { point: { x: 141, y: 31 } }); await nextTurn(); });
    assert.match(host.textContent ?? "", /附近有 2 个地点/, "overlapping buckets are offered as explicit choices");
    const choices = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-pick-menu-list button")];
    assert.equal(choices.length, 2, "core and ring features for one location are deduplicated");
    assert.equal(choices[0]!.title, "Synthetic 1", "the full location remains available when a visible address is clamped");
    assert.match(choices[0]!.getAttribute("aria-label")!, /Synthetic 1.*岗位.*坐标/);
    assert.equal(dom.document.activeElement, choices[0], "opening the overlapping-location picker moves keyboard focus to its first choice");
    await act(async () => { choices[0]!.click(); await nextTurn(); });
    assert.equal(picked, "synthetic-1", "the chosen overlapping location reaches the caller");
    assert.equal(dom.document.activeElement, map.canvas, "choosing a location returns keyboard focus to the map");
    map.queries = 0;
    map.queryResults = [{ properties: { bucketId: "synthetic-99" }, layer: { id: "bucket-labels" } }];
    for (let i = 0; i < 100; i++) map.emit("mousemove", { point: { x: i, y: i } });
    assert.equal(frames.size, 1);
    const queued = [...frames.values()]; frames.clear(); act(() => queued.forEach(callback => callback(performance.now()))); assert.equal(map.queries, 1);
    assert.ok((map.queryArguments.at(-1)?.[1] as { layers: string[] }).layers.includes("bucket-labels"), "hover cursor detects the visible label layer");
    assert.match(host.textContent ?? "", /Synthetic 99/);
    assert.match(host.textContent ?? "", /100 个岗位/);
    assert.match(host.textContent ?? "", /地址级来源坐标/);
    map.queryResults = [{ properties: { bucketId: "synthetic-99" }, layer: { id: "bucket-stack-labels" } }];
    map.emit("mousemove", { point: { x: 121, y: 85 } });
    const stackHover = [...frames.values()]; frames.clear(); act(() => stackHover.forEach(callback => callback(performance.now())));
    assert.match(host.textContent ?? "", /96 个来源地址共用此坐标/);
    assert.match(host.textContent ?? "", /5,040 个岗位 · 点击展开逐个选择/);
    map.moving = true; act(() => map.emit("zoomstart")); for (let i = 0; i < 100; i++) map.emit("mousemove", { point: { x: i, y: i } }); assert.equal(frames.size, 0); assert.equal(map.queries, 2);
    map.zoom = 12; map.moving = false; act(() => { map.emit("zoomend"); map.emit("moveend"); }); assert.equal(views, 2);
    reduced = true; await render({ selectedJobId: "synthetic-job", focus: { ...focus, requestId: "focus-two" } });
    assert.equal((map.flights.at(-1) as { duration: number }).duration, 0); assert.equal(map.uploads, 1);
    await render({ bounds: [120, 30, 122, 32], framingKey: "same-search" });
    const fits = map.fits;
    await render({ bounds: [119, 29, 123, 33], framingKey: "same-search" });
    assert.equal(map.fits, fits, "streaming points in the same search do not commandeer the camera");
    await render({ framingKey: "new-search" });
    assert.equal(map.fits, fits + 1, "a genuinely new search can frame its results");
    reduced = false;
    const beforeToggle = { mounts: instances.length, uploads: map.uploads, boundaryUploads: map.boundaryUploads, fits: map.fits };
    await render({ visual: { viewMode: "flat", animateViewChange: true } });
    assert.equal(host.querySelector("[data-atlas-renderer]")!.getAttribute("data-atlas-view"), "flat");
    assert.ok(host.querySelector('[aria-label^="全球岗位平面地图"]'), "2D is described as a flat map rather than a 3D globe");
    assert.deepEqual(map.projection, { type: "mercator" });
    assert.deepEqual(map.eases.at(-1), { pitch: 0, bearing: 0, duration: 240 });
    assert.ok(map.visibility.some(([id, , value]) => id.endsWith(":3d") && value === "none"), "2D disables height-backed building layers");
    await render({ visual: { viewMode: "spatial", animateViewChange: false } });
    assert.equal(host.querySelector("[data-atlas-renderer]")!.getAttribute("data-atlas-view"), "spatial");
    assert.ok(host.querySelector('[aria-label^="全球岗位三维地球"]'));
    assert.deepEqual(map.projection, { type: "globe" });
    assert.equal(map.eases.at(-1)!.pitch, 48);
    assert.equal(map.eases.at(-1)!.duration, 0, "keyboard activation has no camera tween");
    assert.ok(map.visibility.some(([id, , value]) => id.endsWith(":3d") && value === "visible"));
    reduced = true;
    await render({ visual: { viewMode: "flat", animateViewChange: true } });
    assert.equal(map.eases.at(-1)!.duration, 0, "reduced motion overrides pointer animation requests");
    const easeCount = map.eases.length;
    for (let index = 0; index < 10; index++) await render({ visual: { viewMode: "flat", animateViewChange: true } });
    assert.equal(map.eases.length, easeCount, "progress renders do not restart a view transition");
    assert.deepEqual({ mounts: instances.length, uploads: map.uploads, boundaryUploads: map.boundaryUploads, fits: map.fits }, beforeToggle, "presentation switching reuses the GPU instance and never retransmits or reframes job data");
  } finally { act(() => root.unmount()); host.remove(); reduced = false; }
  assert.equal(instances.at(-1)!.removed, true); assert.equal(frames.size, 0);
});

test("opening in 2D ignores saved tilt and never starts an automatic rotation loop", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLDivElement);
  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, { mode: "global", buckets: [], basemap: null, initialView: { center: [121, 31], zoom: 2, pitch: 48, bearing: 12 }, visual: { viewMode: "flat", autoRotate: true } }));
      for (let index = 0; index < 4; index++) await nextTurn();
    });
    const map = instances.at(-1)!;
    assert.equal(map.options.pitch, 0);
    assert.equal(map.options.bearing, 0);
    await act(async () => { map.emit("load"); map.emit("render"); });
    assert.deepEqual(map.projection, { type: "mercator" });
    assert.equal(frames.size, 0, "a flat map never consumes background animation frames");
  } finally { act(() => root.unmount()); host.remove(); }
});

test("continuous zooming causes zero React re-renders or style-layer storms, defaults to sharp crisp dark vector map, and updates DOM telemetry directly", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLDivElement);
  const originalDpr = Object.getOwnPropertyDescriptor(dom, "devicePixelRatio");
  Object.defineProperty(dom, "devicePixelRatio", { configurable: true, value: 2 });
  let parentRenders = 0;
  const basemap = {
    id: "openfreemap-liberty",
    name: "OpenFreeMap Liberty",
    maxZoom: 22,
    type: "vector-style" as const,
    styleUrl: "http://127.0.0.1/style.json",
    attributions: [{ label: "OpenFreeMap", url: "https://openfreemap.org" }],
  };
  const focus: AtlasMapFocus = {
    requestId: "edge-focus",
    jobId: "j1",
    label: "中关村软件园",
    longitude: 116.29,
    latitude: 40.05,
    precision: "address",
    estimated: false,
    locationLabel: "东北旺西路 8 号",
  };
  function Harness() {
    parentRenders++;
    return h(MapLibrePrototype, {
      mode: "global",
      buckets: [],
      basemap,
      focus,
      selectedJobId: "j1",
      visual: { theme: "dark", autoRotate: false },
    });
  }
  const flushFrames = () => { const queued = [...frames.values()]; frames.clear(); queued.forEach(cb => cb(16)); };
  try {
    await act(async () => { root.render(h(Harness)); for (let i = 0; i < 6; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    assert.ok((workerCounts[0] ?? 0) >= 2, "configures >=2 MapLibre web workers so vector/glyph decoding is parallelized outside Safari");
    assert.equal(map.options.pixelRatio, 2, "default maxDpr supports 2x Retina backing sharpness instead of 1.5x downscaling");
    assert.equal(map.options.cancelPendingTileRequestsWhileZooming, false, "keeps intermediate zoom tiles streaming instead of cancelling on every wheel tick");
    assert.equal(map.options.crossSourceCollisions, false, "disables expensive cross-source collision detection across basemap and job layers");
    assert.equal(map.options.fadeDuration, 1, "eliminates slow 100ms label fade lag while preserving MapLibre's 2ms PauseablePlacement budget");
    assert.equal(map.options.maxTileCacheZoomLevels, 12, "retains visited zoom levels in tile cache across overview-to-street roundtrips");
    assert.equal(map.options.refreshExpiredTiles, false, "avoids mid-zoom expired tile revalidation stalls");
    assert.ok(map.scrollRates.length > 0 && map.wheelRates.length > 0, "tunes trackpad and mouse wheel zoom rates on MapLibre scrollZoom");
    assert.deepEqual(map.options.canvasContextAttributes, { antialias: true, powerPreference: "high-performance" }, "WebGL antialiasing is enabled explicitly");
    assert.equal((map.options.style as { glyphs?: string }).glyphs, undefined, "numeric map badges never wait for a remote font");
    assert.equal(typeof map.options.transformRequest, "function");
    const styleSourcesObj = (map.options.style as { sources: Record<string, Record<string, unknown>> }).sources;
    const styleSources = Object.keys(styleSourcesObj);
    assert.equal(styleSources.includes("basemap:satellite"), false, "default dark theme does not eagerly mount satellite raster tiles");
    assert.equal(styleSources.includes("basemap:terrain"), false, "default dark theme does not eagerly mount AWS terrain DEM tiles");
    assert.equal(styleSourcesObj.boundaries?.maxzoom, 7, "bounds static country/province GeoJSON tiling to overview zooms");
    assert.equal(styleSourcesObj["land-dots"], undefined, "the globe does not fetch a hidden decorative point source");
    assert.ok(!(map.options.style as { layers: { id: string }[] }).layers.some(layer => layer.id === "land-dots"));
    assert.equal(styleSourcesObj.buckets?.maxzoom, 15, "bounds office bucket GeoJSON tiling so deep street zoom scales GPU points without extra tiling");
    await act(async () => { map.emit("load"); });
    const rendersAfterLoad = parentRenders;
    const writesAfterLoad = { paints: map.paints, visibility: map.visibility.length, terrainSets: map.terrainSets.length };

    map.projectedPoint = { x: 400, y: 80 };
    const lastMarker = markers.at(-1);
    assert.ok(lastMarker, "focus marker exists");
    const focusMarkerEl = lastMarker.getElement();
    assert.ok(focusMarkerEl, "focus marker is mounted");
    assert.equal(focusMarkerEl.classList.contains("atlas-focus-marker"), true, "marker uses atlas-focus-marker class");

    for (const z of [2.4, 4.8, 8.9, 12.1, 14.5, 16.4, 17.1]) {
      map.zoom = z;
      map.emit("zoom");
      // Verify 0-frame synchronous HUD + focus-flip update BEFORE flushFrames() runs.
      assert.equal(host.querySelector(".atlas-zoom-telemetry small")?.textContent, `z${z.toFixed(1)}`, "zoom HUD updates synchronously in MapLibre zoom frame without 1-frame rAF delay");
      assert.equal(focusMarkerEl.classList.contains("is-below"), true, "focus label flips synchronously on zoom near top edge without waiting for zoomend");
    }
    map.emit("zoomend");
    flushFrames();
    await nextTurn();

    assert.equal(parentRenders, rendersAfterLoad, "continuous zoom frames must not re-render React");
    assert.equal(map.paints, writesAfterLoad.paints, "zoom and zoomend must not re-paint all style layers");
    assert.equal(map.visibility.length, writesAfterLoad.visibility, "zoom and zoomend must not toggle all layer visibilities");
    assert.equal(map.terrainSets.length, writesAfterLoad.terrainSets, "dark mode must never churn terrain state during zoom");
    assert.equal(host.querySelector(".atlas-zoom-telemetry strong")?.textContent, "楼宇", "zoom HUD updates tier directly in DOM");
    assert.equal(host.querySelector(".atlas-zoom-telemetry small")?.textContent, "z17.1", "zoom HUD updates numeric zoom directly in DOM");
    assert.equal(focusMarkerEl.classList.contains("is-below"), true, "focus popup stays flipped below pin near the top viewport edge");

    map.projectedPoint = { x: 400, y: 260 };
    map.emit("move");
    assert.equal(focusMarkerEl.classList.contains("is-below"), false, "focus popup restores immediately on move before moveend");

    const slider = host.querySelector<HTMLInputElement>(".atlas-zoom-slider")!;
    const setSliderValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!;
    map.jumps.length = 0;
    for (const nextValue of ["4.2", "9.4", "14.5"]) {
      setSliderValue.call(slider, nextValue);
      slider.dispatchEvent(new dom.Event("input", { bubbles: true }));
    }
    assert.equal(map.jumps.length, 0, "rapid slider drag does not invoke synchronous jumpTo per event");
    flushFrames();
    assert.equal(map.jumps.length, 1, "rapid slider ticks coalesce into one jumpTo per animation frame");
    const sliderPose = map.jumps[0] as { zoom: number; pitch: number };
    assert.equal(sliderPose.zoom, 14.5);
    assert.ok(sliderPose.pitch > 32 && sliderPose.pitch < 44, "street zoom and tilt update in the same frame");
    assert.equal(host.querySelector(".atlas-zoom-telemetry strong")?.textContent, "街道");

    const satButton = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-layer-switcher button")].find(b => b.textContent?.includes("卫星实景"))!;
    await act(async () => { satButton.click(); await nextTurn(); });
    assert.equal(map.addedSources.includes("basemap:satellite"), true, "satellite raster source mounts lazily only when switched on");
    assert.equal(map.addedSources.includes("basemap:terrain"), true, "terrain DEM mounts lazily only when switched to satellite");
  } finally {
    if (originalDpr) Object.defineProperty(dom, "devicePixelRatio", originalDpr);
    else Reflect.deleteProperty(dom, "devicePixelRatio");
    await act(async () => root.unmount());
    host.remove();
  }
});

test("bilingual label deduplication strips semicolon repeats and map overlays avoid blurry backdrop-filter haze", () => {
  const mapProtoSource = [
    readFileSync(new URL("../src/components/atlas/prototypes/MapLibrePrototype.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("../src/components/atlas/prototypes/maplibre/basemap-layer-refiner.ts", import.meta.url), "utf8"),
  ].join("\n");
  assert.match(mapProtoSource, /\["in", ";", nonLatinRaw\]/, "bilingual label builder guards against semicolon-joined repeats like 菲律賓;菲律賓");
  assert.match(mapProtoSource, /\["in", "\/", nonLatinRaw\]/, "bilingual label builder guards against slash-joined repeats like 印度尼西亞 / 印度尼西亞");
  assert.match(mapProtoSource, /\["in", ";", latinName\]/, "bilingual label builder guards against semicolon-joined latin suffixes");

  const focusCss = readFileSync(new URL("../src/components/atlas/map-focus.css", import.meta.url), "utf8");
  const interactCss = readFileSync(new URL("../src/components/atlas/map-interactions.css", import.meta.url), "utf8");
  const controlsCss = readFileSync(new URL("../src/components/atlas/atlas-map-controls.css", import.meta.url), "utf8");
  const atlasCss = readFileSync(new URL("../src/components/atlas/atlas.css", import.meta.url), "utf8");
  const desktopCss = readFileSync(new URL("../src/components/desktop/desktop.css", import.meta.url), "utf8");

  assert.equal(/backdrop-filter/i.test(focusCss), false, "focus popup avoids translucent backdrop-filter blur over WebGL canvas");
  assert.equal(/backdrop-filter/i.test(interactCss), false, "zoom HUD and map overlays avoid translucent backdrop-filter blur");
  assert.equal(/backdrop-filter/i.test(controlsCss), false, "map navigation/scale/attribution controls avoid blurry backdrop-filter");
  assert.equal(/\.atlas-map-controls button[^}]*backdrop-filter/i.test(atlasCss), false, "top bar map buttons stay crisp without backdrop-filter");
  assert.match(desktopCss, /\.os-desktop\[data-page="atlas"\] \.os-business-window[^}]*backdrop-filter:\s*none\s*!important/, "atlas desktop window disables window-level wallpaper blur");
  assert.match(focusCss, /\.atlas-focus-label\{[^}]*animation:\s*none/, "focus popup displays without 220ms fade-in lag");
  assert.match(interactCss, /\.atlas-map-hover-card\s*\{[^}]*transition:\s*none/, "hover card appears instantaneously without 140ms transition lag");
  assert.match(interactCss, /\.atlas-map-zoom-hud\s*\{[^}]*contain:\s*layout style[^}]*transition:\s*none/, "zoom HUD isolates layout/style invalidation and updates instantaneously");
  assert.match(interactCss, /\.atlas-zoom-slider::-webkit-slider-thumb\s*\{[^}]*transition:\s*none/, "zoom slider thumb tracks zoom directly without transition lag");
});

test("street labels stay under 3D buildings with height-graded color, street ground blends #bedbe6->#f3f1ec, and focus suppresses duplicate canvas labels", async () => {
  const prevFetch = globalThis.fetch;
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const before = instances.length;

  globalThis.fetch = async input => new Response(JSON.stringify(String(input).endsWith("style.json") ? {
    version: 8, sources: { openmaptiles: { type: "vector", url: "https://synthetic.invalid/planet" } },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#0e1726" } },
      { id: "road_major", type: "line", source: "openmaptiles", "source-layer": "transportation", paint: { "line-color": "#334155" } },
      { id: "building", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 12, filter: ["==", ["get", "class"], "building"], paint: { "fill-color": "#123456" } },
      { id: "road_label", type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", layout: { "text-field": ["get", "name"] } },
    ],
    glyphs: "https://synthetic.invalid/{fontstack}/{range}.pbf",
  } : { type: "FeatureCollection", features: [] }), { headers: { "content-type": "application/json" } });

  const basemap = {
    id: "openfreemap-synthetic",
    name: "Synthetic",
    maxZoom: 22,
    type: "vector-style" as const,
    styleUrl: "http://127.0.0.1/style.json",
    attributions: [{ label: "Synthetic", url: "https://synthetic.invalid" }],
  };
  const buckets = [{
    id: "tencent-hq",
    label: "北京市海淀区西北旺东路10号院西区9号楼腾讯北京总部大楼",
    longitude: 116.28,
    latitude: 40.05,
    jobCount: 8,
    jobIds: ["job-tx"],
    locationIds: ["tencent-hq"],
    pinCount: 8,
    displayGrade: "building",
    categories: [{ id: "eng", label: "Eng", color: "#38bdf8", jobCount: 8 }],
  }] as unknown as NonNullable<AtlasPrototypeProps["buckets"]>;
  const focus: AtlasMapFocus = {
    jobId: "job-tx",
    locationId: "tencent-hq",
    label: "腾讯地图-Agent工程师",
    locationLabel: "北京市海淀区西北旺东路10号院西区9号楼腾讯北京总部大楼",
    longitude: 116.28,
    latitude: 40.05,
    precision: "address",
    estimated: false,
  };

  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "domestic",
        basemap,
        buckets,
        selectedBucketId: "tencent-hq",
        selectedJobId: "job-tx",
        focus,
        visual: { autoRotate: false, viewMode: "spatial" },
      }));
    });
    for (let turn = 0; turn < 6 && instances.length === before; turn++) await nextTurn();
    const map = instances.at(-1)!;
    assert.ok(map);
    await act(async () => { map.emit("load"); await nextTurn(); });

    const style = map.getStyle() as {
      layers: Array<{ id: string; type?: string; paint?: Record<string, unknown>; layout?: Record<string, unknown> }>;
      sources?: Record<string, { promoteId?: string }>;
    };
    assert.equal(style.sources?.buckets?.promoteId, "featureId");

    const roadIdx = style.layers.findIndex(layer => layer.id === "basemap:road_major");
    const extrudeIdx = style.layers.findIndex(layer => layer.id === "basemap:building:3d");
    const edgesIdx = style.layers.findIndex(layer => layer.id === "basemap:building:3d-edges");
    const labelIdx = style.layers.findIndex(layer => layer.id === "basemap:road_label");
    assert.ok(roadIdx >= 0 && extrudeIdx > roadIdx, "3D buildings render above surface roads");
    assert.ok(edgesIdx > extrudeIdx, "3D edge lines render above extrusion fill");
    assert.ok(roadIdx < labelIdx && labelIdx < extrudeIdx, "street names stay on the road beneath 3D facades");

    const extrudeLayer = style.layers[extrudeIdx]!;
    const colorExpr = JSON.stringify(extrudeLayer.paint?.["fill-extrusion-color"]);
    assert.match(colorExpr, /interpolate.*render_height.*height/, "3D buildings use height-interpolated tonal ramp");

    const overviewLabels = style.layers.find(layer => layer.id === "bucket-labels")!;
    const detailLabels = style.layers.find(layer => layer.id === "bucket-detail-labels")!;
    assert.equal((overviewLabels.paint?.["text-opacity"] as unknown[])[0], "interpolate", "bucket-labels keeps zoom interpolate at expression top level");
    assert.equal((detailLabels.paint?.["text-opacity"] as unknown[])[0], "interpolate", "bucket-detail-labels keeps zoom interpolate at expression top level");
    assert.match(JSON.stringify(detailLabels.paint?.["text-opacity"]), /feature-state.*focused/, "focused bucket suppresses duplicate canvas label");
    assert.ok(
      map.featureStates.some(entry => entry.target.source === "buckets" && entry.target.id === "core:tencent-hq" && entry.state.focused === true),
      "focus sets feature-state focused=true on buckets source",
    );

    const status = host.querySelector(".atlas-focus-status");
    assert.ok(status);
    const details = status.closest("details");
    assert.ok(details);
    assert.ok(details.closest(".atlas-map-notices"), "focus shares one corner with basemap notices");
    assert.equal(details.open, false);
    assert.ok(details.querySelector(".atlas-focus-description")?.textContent?.includes("西北旺东路10号院"));
    assert.match(status.textContent!, /腾讯北京总部大楼 · 地址坐标 · 待核实$/);

    const locationTrigger = host.querySelector<HTMLButtonElement>(".atlas-map-location-trigger");
    assert.ok(locationTrigger);
    await act(async () => { locationTrigger.click(); });
    const locationBtn = host.querySelector<HTMLButtonElement>(".atlas-map-location-list button");
    assert.ok(locationBtn);
    assert.equal(locationBtn.title, "北京市海淀区西北旺东路10号院西区9号楼腾讯北京总部大楼");
    assert.equal(locationBtn.querySelector(".atlas-map-location-main strong")?.textContent, "腾讯北京总部大楼");
    assert.equal(locationBtn.querySelector(".atlas-map-location-sub")?.textContent, "北京市海淀区 · 西北旺东路10号院西区9号楼");

    assert.ok(map.lights.length >= 1 && map.skies.length >= 1, "initial load configures camera lighting and sky/fog blend");

    const streetBtn = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-layer-switcher button")].find(btn => /高清街区/.test(btn.textContent ?? ""));
    assert.ok(streetBtn);
    await act(async () => { streetBtn.click(); await nextTurn(); });
    const oceanBgPaint = [...map.paintProps].reverse().find(entry => entry.id === "ocean" && entry.name === "background-color");
    assert.deepEqual(oceanBgPaint?.value, ["interpolate", ["linear"], ["zoom"], 6.4, "#bedbe6", 7.8, "#f3f1ec", 12.5, "#f3f1ec", 15, "#b6b4a9"]);
    assert.ok(map.lights.length >= 2 && map.skies.length >= 2, "switching to street mode updates directional light and sky fog");

    // Clearing focus restores canvas label via feature-state focused=false.
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "domestic",
        basemap,
        buckets,
        focus: undefined,
        visual: { autoRotate: false, viewMode: "spatial" },
      }));
      await nextTurn();
    });
    assert.ok(
      map.featureStates.some(entry => entry.target.source === "buckets" && entry.target.id === "core:tencent-hq" && entry.state.focused === false),
      "clearing focus restores feature-state focused=false",
    );

    // Tile warning offsets focus status instead of overlapping it, ignores aborted tile fetches, and clears when basemap loads.
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "domestic",
        basemap,
        buckets,
        selectedBucketId: "tencent-hq",
        selectedJobId: "job-tx",
        focus,
        visual: { autoRotate: false, viewMode: "spatial" },
      }));
      await nextTurn();
    });
    await act(async () => {
      map.emit("error", { error: Object.assign(new Error("The operation was aborted"), { name: "AbortError" }), sourceId: "basemap:openmaptiles" });
      await nextTurn();
    });
    assert.equal(host.querySelector(".atlas-map-basemap-warning"), null, "aborted in-flight tile fetches do not trigger offline warnings");
    await act(async () => {
      map.emit("error", { error: new Error("Failed to fetch tile"), sourceId: "basemap:openmaptiles" });
      await nextTurn();
    });
    assert.ok(host.querySelector(".atlas-map-basemap-warning"));
    map.zoom = 10;
    await act(async () => { map.emit("moveend"); await nextTurn(); });
    assert.match(host.querySelector(".atlas-map-center-label")?.textContent ?? "", /°N.*°E/, "center context remains visible on the local overview");
    assert.equal(host.querySelector(".atlas-focus-status")?.classList.contains("has-warning"), true);
    await act(async () => {
      map.emit("sourcedata", { sourceId: "basemap:openmaptiles", sourceDataType: "metadata", isSourceLoaded: true });
      map.emit("sourcedata", { sourceId: "basemap:openmaptiles", sourceDataType: "idle", isSourceLoaded: true });
      await nextTurn();
    });
    assert.ok(host.querySelector('button[aria-label="重试加载在线底图"]'), "tile metadata and idle events do not mean that imagery recovered");
    await act(async () => {
      map.emit("sourcedata", { sourceId: "basemap:openmaptiles", isSourceLoaded: true });
      await nextTurn();
    });
    assert.equal(host.querySelector(".atlas-map-basemap-warning"), null, "recovering basemap tiles clears stale offline warnings");
    assert.equal(host.querySelector(".atlas-focus-status")?.classList.contains("has-warning"), false);
    const sourceId = "basemap:openmaptiles";
    const tile = { tileID: { canonical: { z: 10, x: 807, y: 435 } } };
    const other = { tileID: { canonical: { z: 10, x: 807, y: 436 } } };
    const success = { sourceId, sourceDataType: "content", isSourceLoaded: true };
    await act(async () => {
      map.emit("error", { error: new Error("Failed to fetch tile"), sourceId, tile });
      map.emit("sourcedata", { ...success, tile: other });
      map.emit("idle");
    });
    assert.ok(host.querySelector(".atlas-map-basemap-warning"), "an adjacent successful tile cannot conceal a visible failed tile");
    const satellite = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-layer-switcher button")].find(btn => /卫星实景/.test(btn.textContent ?? ""))!;
    await act(async () => { satellite.click(); await nextTurn(); });
    assert.ok(host.querySelector('button[aria-label="重试加载街区图层"]'), "available satellite imagery cannot conceal a vector tile failure");
    await act(async () => { streetBtn.click(); await nextTurn(); });
    await act(async () => map.emit("sourcedata", { ...success, tile }));
    assert.equal(host.querySelector(".atlas-map-basemap-warning"), null);
    await act(async () => {
      map.emit("error", { error: new Error("Failed to fetch tile"), sourceId, tile });
      map.visibleTiles = [other.tileID];
      map.emit("moveend"); map.emit("idle");
    });
    assert.equal(host.querySelector(".atlas-map-basemap-warning"), null, "out-of-view errors should expire");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.fetch = prevFetch;
  }
});

test("map detail clarity enhancements remove low maxzoom caps, keep crisp halos/road casings in order, and support honest browser geolocation", async () => {
  const prevFetch = globalThis.fetch;
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const beforeInstances = instances.length;
  const beforeMarkers = markers.length;

  globalThis.fetch = async (input) => new Response(JSON.stringify(String(input).endsWith("style.json") ? {
    version: 8,
    sources: { openmaptiles: { type: "vector", url: "https://synthetic.invalid/planet" } },
    glyphs: "https://synthetic.invalid/{fontstack}/{range}.pbf",
    sprite: "https://synthetic.invalid/sprite",
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#000000" } },
      { id: "landuse_residential", type: "fill", source: "openmaptiles", "source-layer": "landuse", maxzoom: 9, filter: ["==", ["get", "class"], "residential"], paint: { "fill-color": "#0d0d0d" } },
      { id: "landcover_wood", type: "fill", source: "openmaptiles", "source-layer": "landcover", minzoom: 10, paint: { "fill-color": "rgb(32,32,32)", "fill-pattern": "wood-pattern" } },
      { id: "waterway", type: "line", source: "openmaptiles", "source-layer": "waterway", paint: { "line-color": "#1b1b1d" } },
      { id: "water_name", type: "symbol", source: "openmaptiles", "source-layer": "water_name", layout: { "text-field": ["get", "name"] }, paint: { "text-color": "hsla(0,0%,0%,0.7)" } },
      { id: "highway_minor", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 8, paint: { "line-color": "#181818" } },
      { id: "railway_transit", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 16, paint: { "line-color": "#222" } },
      { id: "building", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 12, filter: ["==", ["get", "class"], "building"], paint: { "fill-color": "#0a0a0a" } },
      { id: "highway_name_other", type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", layout: { "text-field": ["get", "name"], "text-transform": "uppercase", "text-size": 10 }, paint: { "text-halo-blur": 1 } },
      { id: "place_suburb", type: "symbol", source: "openmaptiles", "source-layer": "place", maxzoom: 15, layout: { "text-field": ["get", "name"], "text-transform": "uppercase" }, paint: { "text-halo-blur": 1 } },
    ],
  } : { type: "FeatureCollection", features: [] }), { headers: { "content-type": "application/json" } });

  const basemap = {
    id: "openfreemap-dark",
    name: "Synthetic OpenFreeMap",
    maxZoom: 22,
    type: "vector-style" as const,
    styleUrl: "http://127.0.0.1/style.json",
    attributions: [{ label: "Synthetic", url: "https://synthetic.invalid" }],
  };
  const focus: AtlasMapFocus = {
    jobId: "j-geo",
    locationId: "loc-geo",
    label: "外滩办公点",
    longitude: 121.4900,
    latitude: 31.2397,
    precision: "address",
    estimated: false,
  };

  const geoDescriptor = Object.getOwnPropertyDescriptor(dom.navigator, "geolocation");
  const clearWatchCalls: number[] = [];
  let onGeoSuccess: ((pos: any) => void) | undefined;
  let onGeoError: ((err: any) => void) | undefined;

  const coLocatedBuckets: AtlasPrototypeProps["buckets"] = [
    { id: "stack-a", label: "外滩办公点 A", latitude: 31.2397, longitude: 121.4900, jobIds: ["j-a"], pinCount: 1, jobCount: 4, displayGrade: "address", locationIds: ["loc-geo"], categories: [{ ruleId: "c1", label: "C1", color: "#123456", jobCount: 4 }] },
    { id: "stack-b", label: "外滩办公点 B", latitude: 31.2397, longitude: 121.4900, jobIds: ["j-b"], pinCount: 1, jobCount: 2, displayGrade: "address", locationIds: ["loc-geo-2"], categories: [{ ruleId: "c2", label: "C2", color: "#654321", jobCount: 2 }] },
  ];

  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "domestic",
        basemap,
        buckets: coLocatedBuckets,
        selectedJobId: "j-geo",
        focus,
        visual: { theme: "dark", autoRotate: false },
      }));
    });
    for (let i = 0; i < 6 && instances.length === beforeInstances; i++) await nextTurn();
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); await nextTurn(); });

    const styleLayers = (map.getStyle() as { layers: Array<Record<string, any>> }).layers;
    const byId = (id: string) => styleLayers.find((layer) => layer.id === id);

    // 1. Verify clarity upgrades on refined + supplemented layers.
    assert.equal(byId("basemap:landuse_residential")?.maxzoom, 24, "lifts z9 residential maxzoom cutoff");
    assert.equal(byId("basemap:landcover_wood")?.paint?.["fill-pattern"], undefined, "strips missing wood-pattern sprite so dark forest/hill fill paints cleanly");
    assert.equal(byId("basemap:landcover_wood")?.paint?.["fill-color"], "#0f2e24");
    assert.ok(map.featureStates.some((entry) => String(entry.target.id).startsWith("stack:") && entry.state.focused === true), "marks co-located stack focused so its badge yields to active focus marker");
    assert.ok(JSON.stringify(byId("bucket-stack-labels")?.paint?.["text-opacity"]).includes('"focused"'));
    assert.ok(Array.isArray(byId("basemap:waterway")?.paint?.["line-width"]), "scales river/canal widths across zoom");
    assert.equal(byId("basemap:highway_name_other")?.paint?.["text-halo-blur"], 0, "removes blurry halo smear on street names");
    assert.equal(byId("basemap:highway_name_other")?.layout?.["text-transform"], "none", "preserves mixed-script road capitalization");
    assert.equal(byId("basemap:water_name")?.paint?.["text-color"], "#67e8f9", "fixes black water_name text on dark water");
    assert.ok((byId("basemap:place_suburb")?.maxzoom ?? 0) >= 17.5, "keeps neighborhood/district labels visible at street zoom");
    assert.ok(byId("basemap:inject:highway-minor-casing"), "adds minor road casing so crossing side streets pop");
    assert.ok(byId("basemap:inject:metro-rail"), "surfaces metro corridors from z11 instead of z16");
    assert.ok(byId("basemap:inject:landuse-residential"), "retains residential urban blocks at high zoom");
    assert.equal(byId("basemap:inject:housenumber")?.minzoom, 18.1, "keeps house numbers off the skyline");
    assert.equal(byId("basemap:highway_minor:street-accent")?.minzoom, 13.2, "defers highway street accent overlay until urban road zoom");

    // 2. Verify layer ordering invariants.
    const idx = (id: string) => styleLayers.findIndex((layer) => layer.id === id);
    assert.ok(idx("basemap:inject:highway-minor-casing") < idx("basemap:highway_minor"), "minor road casing renders underneath minor road fill");
    assert.ok(idx("basemap:highway_minor") < idx("basemap:inject:metro-rail"), "metro rail renders above minor surface roads");
    assert.ok(idx("basemap:inject:metro-rail") < idx("basemap:building:3d"), "3D buildings render above metro/road layers");
    assert.ok(idx("user-location-accuracy-fill") < idx("user-location-accuracy-stroke"));
    assert.ok(idx("user-location-accuracy-stroke") < idx("bucket-cores"), "user accuracy circle sits beneath office pins");

    // 3. Unsupported browser geolocation displays honest message instead of fabricating coordinates.
    Object.defineProperty(dom.navigator, "geolocation", { configurable: true, value: undefined });
    const geoBtn = host.querySelector<HTMLButtonElement>(".atlas-map-geolocate-btn")!;
    assert.ok(geoBtn);
    await act(async () => { geoBtn.click(); await nextTurn(); });
    assert.match(host.textContent ?? "", /不支持定位/);
    const dismissBtn = host.querySelector<HTMLButtonElement>(".atlas-geolocate-dismiss")!;
    await act(async () => { dismissBtn.click(); await nextTurn(); });
    assert.doesNotMatch(host.textContent ?? "", /不支持定位/);

    // 4. Active browser geolocation updates GeoJSON source, marker, distance label, and flyTo camera.
    Object.defineProperty(dom.navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition(success: (pos: any) => void, err: (e: any) => void) {
          onGeoSuccess = success;
          onGeoError = err;
        },
        watchPosition(_success: (pos: any) => void) {
          return 42;
        },
        clearWatch(id: number) {
          clearWatchCalls.push(id);
        },
      },
    });
    const flightsBefore = map.flights.length;
    await act(async () => { geoBtn.click(); await nextTurn(); });
    assert.match(geoBtn.textContent ?? "", /定位中/);
    await act(async () => {
      onGeoSuccess?.({
        coords: { longitude: 121.4737, latitude: 31.2304, accuracy: 24, heading: 90, speed: 0 },
        timestamp: Date.now(),
      });
      await nextTurn();
    });
    assert.ok(map.flights.length > flightsBefore, "centers map on user fix after requesting location");
    const lastFlight = map.flights.at(-1) as { center: [number, number]; zoom: number };
    assert.deepEqual(lastFlight.center, [121.4737, 31.2304]);
    assert.ok(lastFlight.zoom >= 15.6);
    assert.ok(map.userLocationData.length >= 1);
    const uploaded = map.userLocationData.at(-1) as { features: Array<{ geometry: { type: string } }> };
    assert.equal(uploaded.features[0]?.geometry.type, "Polygon");
    assert.equal(uploaded.features[1]?.geometry.type, "Point");
    assert.ok(markers.length > beforeMarkers);
    assert.match(geoBtn.textContent ?? "", /我的位置 · 距此/);

    // 5. Permission denial revokes marker and shows honest feedback.
    const hideBtn = host.querySelector<HTMLButtonElement>(".atlas-map-geolocate-clear")!;
    await act(async () => { hideBtn.click(); await nextTurn(); });
    assert.deepEqual(clearWatchCalls, [42]);
    await act(async () => { geoBtn.click(); await nextTurn(); });
    await act(async () => { onGeoError?.({ code: 1, message: "User denied Geolocation" }); await nextTurn(); });
    assert.match(host.textContent ?? "", /未授权位置权限/);

    // 6. Browser geolocation timeouts fall back to standard accuracy, then offer manual map picking instead of dead-ending.
    await act(async () => { hideBtn.click(); await nextTurn(); });
    const geoCalls: Array<{ high: boolean; ok: (pos: any) => void; err: (e: any) => void }> = [];
    Object.defineProperty(dom.navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition(ok: (pos: any) => void, err: (e: any) => void, opts?: PositionOptions) {
          geoCalls.push({ high: Boolean(opts?.enableHighAccuracy), ok, err });
        },
        watchPosition() { return 77; },
        clearWatch(id: number) { clearWatchCalls.push(id); },
      },
    });
    await act(async () => { geoBtn.click(); await nextTurn(); });
    assert.equal(geoCalls.length, 1);
    assert.equal(geoCalls[0]?.high, true);
    await act(async () => { geoCalls[0]?.err({ code: 3, message: "High-accuracy timeout" }); await nextTurn(); });
    assert.equal(geoCalls.length, 2);
    assert.equal(geoCalls[1]?.high, false);
    assert.match(geoBtn.textContent ?? "", /定位中/, "remains locating during standard-accuracy fallback");
    await act(async () => { geoCalls[1]?.err({ code: 3, message: "Standard-accuracy timeout" }); await nextTurn(); });
    assert.match(host.textContent ?? "", /获取当前定位超时/);

    const pickBtn = host.querySelector<HTMLButtonElement>(".atlas-geolocate-pick-btn")!;
    assert.ok(pickBtn, "surfaces 地图点选 recovery button when browser geolocation times out");
    await act(async () => { pickBtn.click(); await nextTurn(); });
    assert.match(host.textContent ?? "", /请在地图上点击你的当前位置/);
    assert.equal(map.getCanvas().style.cursor, "crosshair");

    // Pressing Escape exits manual pick cleanly back to idle.
    await act(async () => {
      dom.window.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape" }) as unknown as Event);
      await nextTurn();
    });
    assert.doesNotMatch(host.textContent ?? "", /请在地图上点击你的当前位置/);

    // Re-enter map pick after retry timeout and click on map to place manual beacon.
    await act(async () => { geoBtn.click(); await nextTurn(); });
    await act(async () => { geoCalls.at(-1)?.err({ code: 3, message: "Timeout" }); await nextTurn(); });
    await act(async () => { geoCalls.at(-1)?.err({ code: 3, message: "Timeout" }); await nextTurn(); });
    await act(async () => { host.querySelector<HTMLButtonElement>(".atlas-geolocate-pick-btn")!.click(); await nextTurn(); });
    const manualFlightsBefore = map.flights.length;
    await act(async () => {
      map.emit("click", { point: { x: 10, y: 10 }, lngLat: { lng: 121.482, lat: 31.235 } });
      await nextTurn();
    });
    assert.ok(map.flights.length > manualFlightsBefore, "flies to manually picked user location");
    const manualUploaded = map.userLocationData.at(-1) as { features: Array<{ geometry: { type: string }; properties?: { label?: string } }> };
    assert.equal(manualUploaded.features.length, 1, "manual pin omits fabricated GPS uncertainty circle");
    assert.equal(manualUploaded.features[0]?.geometry.type, "Point");
    assert.equal(manualUploaded.features[0]?.properties?.label, "我的位置 · 手动标点");
    assert.match(geoBtn.textContent ?? "", /我的位置 · 距此/);
  } finally {
    if (geoDescriptor) Object.defineProperty(dom.navigator, "geolocation", geoDescriptor);
    else Reflect.deleteProperty(dom.navigator, "geolocation");
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.fetch = prevFetch;
  }
});


test("browser timeout automatically recovers via /api/network/geolocate, plots IP fix with city zoom and 地图点选 refine prompt", async () => {
  const prevFetch = globalThis.fetch;
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const beforeInstances = instances.length;

  let geolocateFetches = 0;
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : String((input as { url?: string })?.url ?? input);
    if (url.includes("/api/network/geolocate")) {
      geolocateFetches += 1;
      return new Response(
        JSON.stringify({
          ok: true,
          source: "ip",
          provider: "bilibili-ip",
          longitude: 121.476753,
          latitude: 31.224349,
          accuracyMeters: 5000,
          cityLabel: "上海",
          countryCode: "CN",
          timestamp: 1763218000000,
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    if (url.endsWith("style.json")) {
      return new Response(
        JSON.stringify({
          version: 8,
          sources: { openmaptiles: { type: "vector", url: "https://synthetic.invalid/planet" } },
          layers: [{ id: "background", type: "background", paint: { "background-color": "#000000" } }],
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ type: "FeatureCollection", features: [] }), {
      headers: { "content-type": "application/json" },
    });
  };

  const geoDescriptor = Object.getOwnPropertyDescriptor(dom.navigator, "geolocation");
  const geoCalls: Array<{ high: boolean; err: (e: { code: number; message: string }) => void }> = [];
  Object.defineProperty(dom.navigator, "geolocation", {
    value: {
      getCurrentPosition(_ok: PositionCallback, err?: PositionErrorCallback | null, opts?: PositionOptions) {
        geoCalls.push({
          high: Boolean(opts?.enableHighAccuracy),
          err: (e) => err?.(e as unknown as GeolocationPositionError),
        });
      },
      watchPosition: () => 1,
      clearWatch: () => {},
    },
    configurable: true,
  });

  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "domestic",
        basemap: {
          id: "openfreemap-dark",
          name: "Synthetic OpenFreeMap",
          maxZoom: 22,
          type: "vector-style",
          styleUrl: "http://127.0.0.1/style.json",
          attributions: [{ label: "Synthetic", url: "https://synthetic.invalid" }],
        },
        buckets: [
          {
            id: "pt-sh",
            label: "静安办公点",
            latitude: 31.23,
            longitude: 121.45,
            jobIds: ["j-sh"],
            pinCount: 1,
            jobCount: 1,
            displayGrade: "address",
            locationIds: ["loc-sh"],
            categories: [{ ruleId: "c1", label: "C1", color: "#123456", jobCount: 1 }],
          },
        ],
        selectedJobId: undefined,
        focus: undefined,
        visual: { theme: "dark", autoRotate: false },
      }));
    });
    for (let i = 0; i < 6 && instances.length === beforeInstances; i++) await nextTurn();
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); await nextTurn(); });

    const geoBtn = host.querySelector<HTMLButtonElement>(".atlas-map-geolocate-btn");
    assert.ok(geoBtn, "geolocate button should be rendered");

    const callsBeforeClick = geoCalls.length;
    await act(async () => { geoBtn.click(); await nextTurn(); });
    assert.equal(geoCalls.length, callsBeforeClick + 1);
    assert.equal(geoCalls.at(-1)?.high, true);

    // Exhaust high-accuracy then standard-accuracy browser geolocation with timeouts (code: 3).
    await act(async () => { geoCalls.at(-1)?.err({ code: 3, message: "High-accuracy timeout" }); await nextTurn(); });
    assert.equal(geoCalls.length, callsBeforeClick + 2);
    assert.equal(geoCalls.at(-1)?.high, false);

    await act(async () => {
      geoCalls.at(-1)?.err({ code: 3, message: "Standard-accuracy timeout" });
      await nextTurn();
      await nextTurn();
    });

    assert.equal(geolocateFetches, 1, "falls back cleanly to /api/network/geolocate after browser timeouts");
    assert.equal(geoBtn.textContent, "我的位置 · 城市级");
    assert.match(geoBtn.getAttribute("aria-label") ?? "", /网络定位 · 上海 · ±5\.0km/);
    assert.match(host.textContent ?? "", /上海网络定位（城市级），可微调位置/);
    assert.ok(
      host.querySelector(".atlas-user-location-notice.is-approximate .atlas-geolocate-pick-btn"),
      "surfaces 地图点选 refine button next to city-level IP notice",
    );

    const lastFlight = map.flights.at(-1) as { zoom?: number; center?: [number, number] } | undefined;
    assert.ok(lastFlight && typeof lastFlight.zoom === "number", "flies to IP geolocation fix");
    assert.ok(lastFlight.zoom >= 11.5 && lastFlight.zoom <= 12.8, `expected city zoom ~11.8, got ${lastFlight.zoom}`);

    const uploaded = map.userLocationData.at(-1) as {
      features: Array<{ geometry: { type: string }; properties?: { label?: string } }>;
    };
    assert.equal(uploaded.features.length, 2);
    assert.equal(uploaded.features[0]?.geometry.type, "Polygon");
    assert.equal(uploaded.features[1]?.geometry.type, "Point");
    assert.equal(uploaded.features[1]?.properties?.label, "我的位置 · 网络定位 · 上海 · ±5.0km");

    const dismissBtn = host.querySelector<HTMLButtonElement>(".atlas-user-location-notice.is-approximate .atlas-geolocate-dismiss");
    assert.ok(dismissBtn);
    await act(async () => { dismissBtn.click(); await nextTurn(); });
    assert.doesNotMatch(host.textContent ?? "", /上海网络定位（城市级）/);
  } finally {
    if (geoDescriptor) Object.defineProperty(dom.navigator, "geolocation", geoDescriptor);
    else Reflect.deleteProperty(dom.navigator, "geolocation");
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.fetch = prevFetch;
  }
});

test("supports macOS CoreLocation street fix, inline street search refinement, and reverse-geocoded manual pins", async () => {
  const prevFetch = globalThis.fetch;
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const beforeInstances = instances.length;

  let geolocateCall = 0;
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : String((input as { url?: string })?.url ?? input);
    requestedUrls.push(url);
    if (url.includes("/api/network/geolocate")) {
      geolocateCall += 1;
      if (geolocateCall === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            source: "macos",
            provider: "corelocation",
            longitude: 121.4542,
            latitude: 31.2288,
            accuracyMeters: 25,
            cityLabel: "上海市 · 静安区",
            streetLabel: "静安区 · 南京西路街道 · 南京西路 1266号",
            countryCode: "CN",
            coreLocationStatus: "authorized",
            timestamp: 1763218000000,
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          source: "ip",
          provider: "bilibili-ip",
          longitude: 121.476753,
          latitude: 31.224349,
          accuracyMeters: 5000,
          cityLabel: "上海",
          countryCode: "CN",
          coreLocationStatus: "denied",
          timestamp: 1763218005000,
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    if (url.startsWith("/api/network/search-location")) {
      return new Response(
        JSON.stringify({
          ok: true,
          candidates: [
            {
              id: "nom-1",
              label: "静安区 · 南京西路街道 · 南京西路（上海市静安区）",
              streetLabel: "静安区 · 南京西路街道 · 南京西路",
              cityLabel: "上海市 · 静安区",
              longitude: 121.454,
              latitude: 31.229,
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    if (url.startsWith("/api/network/reverse-geocode")) {
      return new Response(
        JSON.stringify({
          ok: true,
          cityLabel: "上海市 · 黄浦区",
          streetLabel: "黄浦区 · 延安东路街道 · 延安东路",
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    if (url.endsWith("style.json")) {
      return new Response(
        JSON.stringify({
          version: 8,
          sources: { openmaptiles: { type: "vector", url: "https://synthetic.invalid/planet" } },
          layers: [{ id: "background", type: "background", paint: { "background-color": "#000000" } }],
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ type: "FeatureCollection", features: [] }), {
      headers: { "content-type": "application/json" },
    });
  };

  const geoDescriptor = Object.getOwnPropertyDescriptor(dom.navigator, "geolocation");
  Object.defineProperty(dom.navigator, "geolocation", {
    value: undefined,
    configurable: true,
  });

  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "domestic",
        basemap: {
          id: "openfreemap-dark",
          name: "Synthetic OpenFreeMap",
          maxZoom: 22,
          type: "vector-style",
          styleUrl: "http://127.0.0.1/style.json",
          attributions: [{ label: "Synthetic", url: "https://synthetic.invalid" }],
        },
        buckets: [] as AtlasPrototypeProps["buckets"],
        selectedJobId: undefined,
        focus: undefined,
        visual: { theme: "dark", autoRotate: false },
      }));
    });
    for (let i = 0; i < 6 && instances.length === beforeInstances; i++) await nextTurn();
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); await nextTurn(); });

    // 1. macOS CoreLocation auto street fix zooms to z16 and skips IP banner
    const geoBtn = host.querySelector<HTMLButtonElement>(".atlas-map-geolocate-btn")!;
    await act(async () => { geoBtn.click(); await nextTurn(); await nextTurn(); });
    assert.ok(requestedUrls.some((url) => url === "/api/network/geolocate?authorize=1"));
    assert.equal(geoBtn.textContent, "我的位置 · 已定位", "do not disclose addresses on the resting map");
    assert.match(geoBtn.getAttribute("aria-label") ?? "", /静安区 · 南京西路街道 · 南京西路 1266号/);
    assert.equal(host.querySelector(".atlas-user-location-notice.is-approximate"), null);
    const macFlight = map.flights.at(-1) as { zoom?: number } | undefined;
    assert.ok(macFlight && (macFlight.zoom ?? 0) >= 16, `expected street zoom >= 16, got ${macFlight?.zoom}`);

    // 2. Clear and trigger IP fallback (CoreLocation denied), then refine via inline street search
    const clearBtn = host.querySelector<HTMLButtonElement>(".atlas-map-geolocate-clear")!;
    await act(async () => { clearBtn.click(); await nextTurn(); });
    await act(async () => { geoBtn.click(); await nextTurn(); await nextTurn(); });
    assert.match(host.textContent ?? "", /系统定位未授权/);

    const searchInput = host.querySelector<HTMLInputElement>(".atlas-street-search-input")!;
    const searchForm = host.querySelector<HTMLFormElement>(".atlas-street-search-form")!;
    assert.ok(searchInput && searchForm, "renders inline street search form inside IP notice");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(searchInput, "南京西路");
      searchInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      await nextTurn();
    });
    await act(async () => {
      searchForm.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      await nextTurn();
      await nextTurn();
    });
    assert.ok(requestedUrls.some((url) => url.startsWith("/api/network/search-location?q=")));
    const candidateBtn = host.querySelector<HTMLButtonElement>(".atlas-street-candidate-btn")!;
    assert.ok(candidateBtn, "shows street candidates");
    await act(async () => { candidateBtn.click(); await nextTurn(); });
    assert.equal(geoBtn.textContent, "我的位置 · 已定位", "do not disclose addresses on the resting map");
    assert.match(geoBtn.getAttribute("aria-label") ?? "", /静安区 · 南京西路街道 · 南京西路 · 街道定位/);
    const searchFlight = map.flights.at(-1) as { zoom?: number } | undefined;
    assert.ok(searchFlight && (searchFlight.zoom ?? 0) >= 16, `expected street zoom >= 16, got ${searchFlight?.zoom}`);

    // 3. Switching to manual pick automatically reverse-geocodes clicked pin to street name
    await act(async () => { host.querySelector<HTMLButtonElement>(".atlas-map-geolocate-clear")?.click(); await nextTurn(); });
    await act(async () => { geoBtn.click(); await nextTurn(); });
    const pickBtn = host.querySelector<HTMLButtonElement>(".atlas-geolocate-pick-btn")!;
    await act(async () => { pickBtn.click(); await nextTurn(); });
    await act(async () => {
      map.emit("click", { point: { x: 20, y: 20 }, lngLat: { lng: 121.48, lat: 31.23 } });
      await nextTurn();
      await nextTurn();
    });
    assert.ok(requestedUrls.some((url) => url.startsWith("/api/network/reverse-geocode?lon=121.48&lat=31.23")));
    assert.equal(geoBtn.textContent, "我的位置 · 已定位", "do not disclose addresses on the resting map");
    assert.match(geoBtn.getAttribute("aria-label") ?? "", /黄浦区 · 延安东路街道 · 延安东路 · 手动标点/);
  } finally {
    if (geoDescriptor) Object.defineProperty(dom.navigator, "geolocation", geoDescriptor);
    else Reflect.deleteProperty(dom.navigator, "geolocation");
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.fetch = prevFetch;
  }
});

test("renders surrounding job-seeking companies on the map, supports click selection, and triggers company job search actions", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const beforeInstances = instances.length;

  const nearbyCompanies = [
    {
      id: "way-519940304",
      name: "英特尔亚太研发有限公司",
      shortName: "英特尔亚太研发",
      searchKeyword: "英特尔",
      kind: "company" as const,
      longitude: 121.4506,
      latitude: 31.0238,
      distanceMeters: 563,
      streetAddress: "闵行区 · 紫星路",
      ownershipLabel: "外资 / 跨国分支（待核实）",
      ownershipColor: "#76BD8A",
      officeJobs: { companyId: "synthetic-company", jobIds: ["job-1", "job-2", "job-3"], locationIds: ["office"] },
    },
    {
      id: "way-131633574",
      name: "微软",
      shortName: "微软",
      searchKeyword: "微软",
      kind: "company" as const,
      longitude: 121.4463,
      latitude: 31.0209,
      distanceMeters: 1078,
      ownershipLabel: "企业实体（控股待核）",
      ownershipColor: "#38BDF8",
    },
  ];

  const selectedCalls: Array<string | null> = [];
  const searchCalls: string[] = [];

  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "domestic",
        basemap: null,
        buckets: [] as AtlasPrototypeProps["buckets"],
        radarCenter: { longitude: 121.4506, latitude: 31.0238, radiusMeters: 2500, origin: "map-viewport" },
        nearbyCompanies,
        selectedNearbyCompanyId: "way-519940304",
        onSelectNearbyCompany: (c) => selectedCalls.push(c?.id ?? null),
        onSearchNearbyCompanyJobs: (c) => searchCalls.push(c.searchKeyword),
        visual: { theme: "dark", autoRotate: false },
      }));
    });
    for (let i = 0; i < 6 && instances.length === beforeInstances; i++) await nextTurn();
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); await nextTurn(); });

    assert.deepEqual(map.radarUploads.at(-1)?.features.map(feature => feature.geometry.type), ["Polygon", "Point"]);
    assert.ok(map.nearbyCompaniesData.length >= 1, "uploads nearby companies GeoJSON");
    const lastGeoJson = map.nearbyCompaniesData.at(-1) as { features: Array<{ properties: { mapLabel: string; selected: boolean } }> };
    assert.equal(lastGeoJson.features.length, 2);
    assert.equal(lastGeoJson.features[0]?.properties.mapLabel, "英特尔亚太研发 · 3岗在招 · 563m");
    assert.equal(lastGeoJson.features[0]?.properties.selected, true);

    const card = host.querySelector(".atlas-nearby-selected-card");
    assert.ok(card, "renders interactive selected nearby company card on the map");
    assert.match(card.textContent ?? "", /英特尔亚太研发有限公司/);
    assert.match(card.textContent ?? "", /查看此处 3 个在招岗/);

    const primaryBtn = card.querySelector<HTMLButtonElement>(".atlas-nearby-primary-action")!;
    await act(async () => { primaryBtn.click(); await nextTurn(); });
    assert.deepEqual(searchCalls, ["英特尔"]);

    const filterCalls: string[] = [];
    const scannedAreas: Array<{ longitude: number; latitude: number }> = [];
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "domestic",
        basemap: null,
        buckets: [] as AtlasPrototypeProps["buckets"],
        nearbyCompanies,
        selectedNearbyCompanyId: "way-519940304",
        onSelectNearbyCompany: (c) => selectedCalls.push(c?.id ?? null),
        onHarvestNearbyCompanyJobs: (c) => filterCalls.push(c.searchKeyword),
        onSearchNearbyCompanyJobs: (c) => searchCalls.push(c.searchKeyword),
        onScanViewportArea: (area) => scannedAreas.push(area),
        visual: { theme: "dark", autoRotate: false },
      }));
    });
    const secondaryBtn = host.querySelector<HTMLButtonElement>(".atlas-nearby-secondary-action")!;
    assert.ok(secondaryBtn, "exposes full-network secondary harvest button even when indexed jobs exist");
    await act(async () => { secondaryBtn.click(); await nextTurn(); });
    assert.deepEqual(filterCalls, ["英特尔"]);

    assert.deepEqual(map.radarUploads.at(-1)?.features, [], "closing radar removes the area and center from the map");
    // Viewport scan button appears at z >= 11.5 when radarCenter is unset or distant
    map.zoom = 13.4;
    map.center = { lng: 121.4585, lat: 31.0205 };
    await act(async () => { map.emit("moveend"); await nextTurn(); });
    const scanBtn = host.querySelector<HTMLButtonElement>(".atlas-map-scan-area-btn")!;
    assert.ok(scanBtn, "shows viewport nearby company scan pill on street/district zoom");
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: false }), { status: 200 })) as typeof fetch;
    try {
      await act(async () => { scanBtn.click(); await nextTurn(); await nextTurn(); });
    } finally {
      globalThis.fetch = prevFetch;
    }
    assert.equal(scannedAreas.length, 1);
    assert.equal(scannedAreas[0]?.longitude, 121.4585);
    assert.equal(scannedAreas[0]?.latitude, 31.0205);

    // Clicking a rendered nearby-company point emits onSelectNearbyCompany
    map.queryResults = [{ properties: { companyId: "way-131633574" } }];
    await act(async () => {
      map.emit("click", { point: { x: 40, y: 40 }, lngLat: { lng: 121.4463, lat: 31.0209 } });
      await nextTurn();
    });
    assert.equal(selectedCalls.at(-1), "way-131633574");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test("wetland and landuse underlays render beneath basemap:water, and satellite DEM uses {z}/{x}/{y} with tilted-only terrain", async () => {
  const { TERRAIN_DEM_TILES } = await import("../src/components/atlas/prototypes/maplibre-styles.ts");
  assert.ok(TERRAIN_DEM_TILES.every((url) => url.includes("{z}/{x}/{y}.png")), "Mapzen Terrarium DEM URLs must use standard XYZ {z}/{x}/{y} order");

  const prevFetch = globalThis.fetch;
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const beforeInstances = instances.length;

  globalThis.fetch = async (input) => new Response(JSON.stringify(String(input).endsWith("style.json") ? {
    version: 8,
    sources: { openmaptiles: { type: "vector", url: "https://synthetic.invalid/planet" } },
    glyphs: "https://synthetic.invalid/{fontstack}/{range}.pbf",
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#f3f1ec" } },
      { id: "park", type: "fill", source: "openmaptiles", "source-layer": "park", paint: { "fill-color": "#c6e5b5" } },
      { id: "water", type: "fill", source: "openmaptiles", "source-layer": "water", paint: { "fill-color": "#7fc1ec" } },
      { id: "landuse_residential", type: "fill", source: "openmaptiles", "source-layer": "landuse", maxzoom: 12, paint: { "fill-color": "#eae6dc" } },
      { id: "waterway", type: "line", source: "openmaptiles", "source-layer": "waterway", paint: { "line-color": "#6cb6e8" } },
      { id: "building", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 12, paint: { "fill-color": "#e7e3da" } },
    ],
  } : { type: "FeatureCollection", features: [] }), { headers: { "content-type": "application/json" } });

  const basemap = {
    id: "openfreemap-positron",
    name: "Synthetic Positron",
    maxZoom: 22,
    type: "vector-style" as const,
    styleUrl: "http://127.0.0.1/style.json",
    attributions: [{ label: "Synthetic", url: "https://synthetic.invalid" }],
  };

  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "domestic",
        basemap,
        buckets: [] as AtlasPrototypeProps["buckets"],
        visual: { theme: "light", autoRotate: false },
      }));
    });
    for (let i = 0; i < 6 && instances.length === beforeInstances; i++) await nextTurn();
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); await nextTurn(); });
    map.zoom = 12.3;
    map.pitch = 0;

    const layers = (map.getStyle() as { layers: Array<Record<string, any>> }).layers;
    const idx = (id: string) => layers.findIndex((item) => item.id === id);
    const waterIdx = idx("basemap:water");
    assert.ok(waterIdx >= 0, "basemap:water exists");
    for (const underlayId of [
      "basemap:inject:landuse-residential",
      "basemap:inject:landcover-grass",
      "basemap:inject:landcover-wetland",
      "basemap:inject:landcover-wetland-pattern",
      "basemap:inject:landuse-civic",
    ]) {
      const layerIdx = idx(underlayId);
      assert.ok(layerIdx >= 0 && layerIdx < waterIdx, `${underlayId} must render beneath basemap:water so oceans and lakes stay unobstructed`);
    }
    assert.ok(idx("basemap:inject:pedestrian-plaza") > waterIdx, "pedestrian plazas remain above water underlays");

    const grassLayer = layers.find((item) => item.id === "basemap:inject:landcover-grass")!;
    assert.equal(JSON.stringify(grassLayer.filter).includes("wetland"), false, "grass fill does not lump coastal wetlands into lawn green");
    const wetlandLayer = layers.find((item) => item.id === "basemap:inject:landcover-wetland")!;
    assert.equal(JSON.stringify(wetlandLayer.filter).includes("wetland"), true, "wetland gets its own dedicated coastal marsh fill");
    assert.equal(map.images.has("atlas:wetland-hatch-light"), true);
    assert.equal(map.images.has("atlas:wetland-hatch-dark"), true);

    // Switch to satellite while pitch === 0 (flat overhead view): terrain stays disabled to prevent farZ culling.
    const satBtn = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-layer-switcher button")].find((b) => b.textContent?.includes("卫星实景"))!;
    await act(async () => { satBtn.click(); await nextTurn(); });
    assert.equal(map.addedSources.includes("basemap:terrain"), true);
    assert.equal(map.addedSources.includes("basemap:hillshade-dem"), true, "hillshade uses a dedicated DEM source instead of sharing basemap:terrain");
    assert.equal(map.getTerrain(), null, "top-down pitch=0 satellite view does not activate 3D terrain mesh");

    // Tilting to 2.5D activates terrain after pitchend debounce; returning to pitch=0 disables it.
    map.pitch = 32;
    await act(async () => {
      map.emit("pitchend");
      await new Promise((r) => setTimeout(r, 220));
    });
    assert.deepEqual(map.getTerrain(), { source: "basemap:terrain", exaggeration: 1.25 });

    map.pitch = 0;
    await act(async () => {
      map.emit("pitchend");
      await new Promise((r) => setTimeout(r, 220));
    });
    assert.equal(map.getTerrain(), null);

    // Hillshade DEM failure disables hillshade and terrain cleanly without showing basemap offline warning.
    map.pitch = 32;
    await act(async () => {
      map.emit("error", { sourceId: "basemap:hillshade-dem", error: new Error("DEM blocked") });
      await nextTurn();
    });
    assert.equal(host.querySelector(".atlas-map-basemap-warning"), null);
    assert.equal(map.getTerrain(), null);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.fetch = prevFetch;
  }
});

test("Retina drag/wheel/scrub never call setPixelRatio (avoiding MapLibre resize()->stop() drag abort), button-down mousemove skips hover hit-tests, and hover avoids redundant circle geometry scans", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const originalDpr = Object.getOwnPropertyDescriptor(dom, "devicePixelRatio");
  Object.defineProperty(dom, "devicePixelRatio", { configurable: true, value: 2 });
  const beforeInstances = instances.length;

  const coLocatedBuckets: AtlasPrototypeProps["buckets"] = [
    { id: "stack-1", label: "上海市徐汇区云锦路700号腾讯华东总部大厦", latitude: 31.17, longitude: 121.45, jobIds: ["j-1"], pinCount: 1, locationIds: ["loc-1"], jobCount: 5, displayGrade: "building", categories: [{ ruleId: "c1", label: "C1", color: "#38bdf8", jobCount: 5 }] },
    { id: "stack-2", label: "上海市徐汇区云锦路700号西塔", latitude: 31.17, longitude: 121.45, jobIds: ["j-2"], pinCount: 1, locationIds: ["loc-2"], jobCount: 3, displayGrade: "building", categories: [{ ruleId: "c2", label: "C2", color: "#22c55e", jobCount: 3 }] },
  ];

  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "global",
        basemap: null,
        buckets: coLocatedBuckets,
        visual: { theme: "light", autoRotate: false, maxDpr: 2 },
      }));
    });
    for (let i = 0; i < 6 && instances.length === beforeInstances; i++) await nextTurn();
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); await nextTurn(); });

    const initialResizes = map.resizes;
    assert.deepEqual(map.pixelRatioChanges, [], "load keeps constructor pixelRatio without runtime resize");

    // 1. Drag, rotate, wheel, and slider scrub must never invoke setPixelRatio on Retina displays.
    act(() => {
      map.moving = true;
      map.emit("dragstart");
      map.emit("move");
    });
    assert.deepEqual(map.pixelRatioChanges, [], "dragstart must not call setPixelRatio (which triggers MapLibre resize()->stop() and aborts DragHandler)");
    assert.equal(map.resizes, initialResizes, "dragstart must not resize WebGL framebuffer");

    // Mid-drag mousemove must queue zero hover frames even if MapLibre's isMoving() momentarily reports false.
    map.queries = 0;
    map.moving = false;
    for (let i = 0; i < 10; i++) {
      map.emit("mousemove", { point: { x: 100 + i, y: 100 }, originalEvent: { buttons: 1 } });
    }
    assert.equal(frames.size, 0, "interacting / button-down mousemove never schedules hover hit-tests");
    assert.equal(map.queries, 0);

    act(() => {
      map.emit("dragend");
      map.emit("moveend");
    });
    await new Promise((r) => setTimeout(r, 220));
    assert.deepEqual(map.pixelRatioChanges, [], "post-drag settle must not resize WebGL framebuffer");

    // Pre-drag 1-2px mousemove with primary button pressed (before MapLibre's 3px dragstart threshold) also skips hover.
    frames.clear();
    map.queries = 0;
    map.emit("mousemove", { point: { x: 121.45, y: 31.17 }, originalEvent: { buttons: 1 } });
    assert.equal(frames.size, 0, "button-down pre-drag mousemove skips expensive hover queryRenderedFeatures");

    // Wheel zoom and slider scrub also keep pixelRatio stable.
    act(() => { map.emit("wheel"); });
    await new Promise((r) => setTimeout(r, 250));
    assert.deepEqual(map.pixelRatioChanges, [], "trackpad wheel never thrashes pixelRatio");

    // 2. Idle hover omits high-cardinality circle layers (handled by O(1) projectionIndex) while preserving stack hover cards.
    map.zoom = 2.8;
    map.queryResults = [];
    map.projectedPoint = null;
    map.emit("mousemove", { point: { x: 121.45, y: 31.17 }, originalEvent: { buttons: 0 } });
    assert.equal(frames.size, 1);
    const queued = [...frames.values()];
    frames.clear();
    act(() => queued.forEach((cb) => cb(performance.now())));
    assert.equal(map.queries, 1);
    const hoveredLayers = (map.queryArguments.at(-1)?.[1] as { layers: string[] }).layers;
    assert.equal(hoveredLayers.includes("bucket-cores"), false, "hover avoids scanning thousands of circle cores on Globe");
    assert.equal(hoveredLayers.includes("bucket-rings"), false, "hover avoids scanning thousands of category ring circles on Globe");
    assert.equal(hoveredLayers.includes("bucket-stack-markers"), false, "hover resolves co-located stack state from coordinateStackByBucket without scanning stack circles");
    assert.match(host.textContent ?? "", /2 个来源地址共用此坐标/, "hovering a co-located coordinate still renders stack summary card via O(1) stack index");
  } finally {
    if (originalDpr) Object.defineProperty(dom, "devicePixelRatio", originalDpr);
    else Reflect.deleteProperty(dom, "devicePixelRatio");
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test("zooming across z1.6..z17 never snaps projection or re-layouts 3D building visibility mid-zoom, preclassifies wheel/pinch with zero 40ms lag, and uses fine 0.01 slider steps", async () => {
  const prevFetch = globalThis.fetch;
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const beforeInstances = instances.length;

  globalThis.fetch = async (input) => new Response(JSON.stringify(String(input).endsWith("style.json") ? {
    version: 8,
    sources: { openmaptiles: { type: "vector", url: "https://synthetic.invalid/planet" } },
    glyphs: "https://synthetic.invalid/{fontstack}/{range}.pbf",
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#0e1726" } },
      { id: "building", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 12, filter: ["==", ["get", "class"], "building"], paint: { "fill-color": "#123456" } },
    ],
  } : { type: "FeatureCollection", features: [] }), { headers: { "content-type": "application/json" } });

  const basemap = {
    id: "openfreemap-liberty",
    name: "OpenFreeMap Liberty",
    maxZoom: 22,
    type: "vector-style" as const,
    styleUrl: "http://127.0.0.1/style.json",
    attributions: [{ label: "OpenFreeMap", url: "https://openfreemap.org" }],
  };

  try {
    await act(async () => {
      root.render(h(MapLibrePrototype, {
        mode: "global",
        basemap,
        buckets: [],
        visual: { theme: "dark", autoRotate: false },
      }));
      for (let i = 0; i < 6 && instances.length === beforeInstances; i++) await nextTurn();
    });
    const map = instances.at(-1)!;
    const sz = map.scrollZoom as unknown as { _type: string | null; _lastWheelEventTime: number; _timeout: ReturnType<typeof setTimeout> | null };
    sz._type = null;
    sz._lastWheelEventTime = 0;
    sz._timeout = null;

    await act(async () => { map.emit("load"); await nextTurn(); });
    assert.deepEqual(map.projection, { type: "globe" }, "global 3D initializes with MapLibre native globe->mercator morphing projection");

    const skiesAfterLoad = map.skies.length;
    const lightsAfterLoad = map.lights.length;
    const visibilityAfterLoad = map.visibility.length;
    let setProjectionCallsDuringZoom = 0;
    const origSetProj = map.setProjection.bind(map);
    map.setProjection = (val: unknown) => {
      setProjectionCallsDuringZoom++;
      origSetProj(val);
    };

    // 1. Zooming in across z5.5 and back out across z4.8 must never invoke setProjection, setLight, or setSky mid-zoom.
    for (const z of [2.5, 4.9, 5.5, 6.4, 13.5, 5.2, 4.7, 2.8]) {
      map.zoom = z;
      map.emit("zoom");
    }
    map.emit("zoomend");
    assert.equal(setProjectionCallsDuringZoom, 0, "rely on MapLibre native GlobeProjection transition instead of snapping projection at z5.5/z4.8");
    assert.equal(map.lights.length, lightsAfterLoad, "zooming across globe/mercator boundary does not rewrite light");
    assert.equal(map.skies.length, skiesAfterLoad, "atmosphere fades via GPU zoom expression without calling setSky mid-zoom");
    assert.equal(map.visibility.length, visibilityAfterLoad, "zooming does not mutate style layout visibility");

    // 2. Capture-phase wheel preclassification eliminates MapLibre's 40ms _timeout startup lag for pinch, trackpad, and mouse wheel.
    const container = map.options.container as HTMLElement;
    const pinchEvt = Object.assign(new dom.Event("wheel", { bubbles: true, cancelable: true }), { deltaY: -14, deltaMode: 0, ctrlKey: true });
    container.dispatchEvent(pinchEvt);
    assert.equal(sz._type, "trackpad", "trackpad pinch (ctrlKey) immediately classifies as 1:1 trackpad even when |deltaY| >= 4");
    assert.ok(sz._lastWheelEventTime > 0, "seeds _lastWheelEventTime so ScrollZoomHandler skips its 40ms idle timeout");

    const mouseWheelEvt = Object.assign(new dom.Event("wheel", { bubbles: true, cancelable: true }), { deltaY: -120, deltaMode: 0, ctrlKey: false });
    container.dispatchEvent(mouseWheelEvt);
    assert.equal(sz._type, "wheel", "large discrete mouse wheel notches classify immediately as smoothed wheel");

    // Fast two-finger trackpad flicks that start < 24px and accelerate past 80px stay 1:1 finger-locked as trackpad.
    await new Promise((r) => setTimeout(r, 160));
    for (const dy of [-14, -52, -96, -114, -36]) {
      const flickEvt = Object.assign(new dom.Event("wheel", { bubbles: true, cancelable: true }), { deltaY: dy, deltaMode: 0, ctrlKey: false });
      container.dispatchEvent(flickEvt);
      assert.equal(sz._type, "trackpad", `fast trackpad flick deltaY=${dy} stays locked as 1:1 trackpad without mid-gesture wheel flip`);
    }

    // Rapid + button clicks accumulate full integer zoom steps with 140ms ease without losing mid-animation progress.
    map.zoom = 10;
    map.eases.length = 0;
    const plusBtn = host.querySelector<HTMLButtonElement>('button.atlas-zoom-step[aria-label="放大地图"]')!;
    act(() => {
      plusBtn.click();
      plusBtn.click();
      plusBtn.click();
    });
    const lastZoomEase = map.eases.at(-1) as unknown as { zoom: number; duration: number };
    assert.equal(lastZoomEase.zoom, 13, "three rapid + clicks accumulate +3.0 target zoom cleanly");
    assert.equal(lastZoomEase.duration, 140, "button zoom uses snappy 140ms ease curve");

    // 3. Slider uses 0.01 fine step for continuous scrubbing instead of coarse 0.1 jumps.
    const slider = host.querySelector<HTMLInputElement>(".atlas-zoom-slider")!;
    assert.equal(slider.getAttribute("step"), "0.01", "zoom slider uses continuous 0.01 resolution");

    // 4. Surface theme attribute & HUD classes track live layer-mode switches (street vs dark vs satellite),
    //    and globe sky keeps Mercator ground/horizon fog at 0 below z4.8 so upper-hemisphere glare never appears.
    const rendererEl = host.querySelector<HTMLElement>("[data-atlas-renderer='maplibre']")!;
    assert.equal(rendererEl.getAttribute("data-surface-theme"), "dark");
    assert.ok(host.querySelector(".atlas-natural-earth-credit"), "renders Natural Earth credit badge in bottom-left legal lane");
    assert.ok(host.querySelector(".atlas-geolocate-label"), "renders truncatable geolocate label span inside bottom-left pill");

    const streetBtn = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-layer-switcher button")].find(b => b.textContent?.includes("高清街区"))!;
    await act(async () => { streetBtn.click(); await nextTurn(); });
    assert.equal(rendererEl.getAttribute("data-surface-theme"), "light");
    assert.equal(host.querySelector(".atlas-map-zoom-hud")?.classList.contains("light"), true);
    const latestSky = map.skies.at(-1) as Record<string, unknown>;
    assert.ok(map.controls.some(control => control.options?.showZoom === false), "the HUD has the only zoom controls");
    assert.ok((latestSky["atmosphere-blend"] as number[])[4]! <= 0.15, "the street globe needs low atmospheric glare");
    assert.deepEqual((latestSky["fog-ground-blend"] as unknown[])?.slice(0, 5), ["interpolate", ["linear"], ["zoom"], 4.8, 0]);

    const satBtn = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-layer-switcher button")].find(b => b.textContent?.includes("卫星实景"))!;
    await act(async () => { satBtn.click(); await nextTurn(); });
    assert.equal(rendererEl.getAttribute("data-surface-theme"), "dark", "satellite mode switches floating HUDs to dark surface theme");
    assert.equal(host.querySelector(".atlas-map-zoom-hud")?.classList.contains("light"), false);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.fetch = prevFetch;
  }
});

test("work map restores a panned camera and accepts fresh job and company requests across renderer mounts", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const cameraSession: NonNullable<AtlasPrototypeProps["cameraSession"]> = {};
  const focus: AtlasMapFocus = { jobId: "job", requestId: "job-1", latitude: 31.23, longitude: 121.47, zoom: 9 };
  const company = { id: "company", requestId: "company-1", latitude: 30.27, longitude: 120.15 };
  type ReportedView = Parameters<NonNullable<AtlasPrototypeProps["onViewChange"]>>[0];
  const views: ReportedView[] = [];
  let current: AtlasPrototypeProps = { mode: "global", buckets: [], basemap: null, selectedJobId: "job", focus,
    bounds: [110, 20, 123, 34], framingKey: "query", cameraSession, onViewChange: view => views.push(view) };
  async function render(key: number, changes: Partial<AtlasPrototypeProps> = {}) {
    current = { ...current, ...changes };
    await act(async () => {
      root.render(h(MapLibrePrototype, { ...current, key }));
      for (let i = 0; i < 5; i++) await nextTurn();
    });
    return instances.at(-1)!;
  }
  try {
    const first = await render(1);
    await act(async () => first.emit("load"));
    assert.deepEqual((first.flights[0] as { center: number[] }).center, [121.47, 31.23], "an initial explicit request wins over result bounds");
    await render(1, { focusNearbyCompany: company });
    assert.deepEqual((first.flights[1] as { center: number[] }).center, [120.15, 30.27]);
    first.center = { lng: 12.5, lat: 41.9 }; first.zoom = 2.4;
    cameraSession.captureView!();
    const panned = views.at(-1)!;
    assert.deepEqual(panned.center, [12.5, 41.9]);

    const restored = await render(2, { initialView: panned, restoreInitialView: true, focus: { ...focus } });
    await act(async () => restored.emit("load"));
    assert.equal(restored.options.bounds, undefined, "viewport readback bounds must never override the MapLibre constructor camera");
    assert.deepEqual(restored.options.center, panned.center);
    assert.equal(restored.flights.length, 0);
    assert.equal(restored.fits, 0);
    assert.equal(host.querySelector(".atlas-focus-status")?.textContent?.includes("已定位"), true);
    await render(2, { focusNearbyCompany: undefined });
    await render(2, { focusNearbyCompany: { ...company } });
    assert.equal(restored.flights.length, 0, "showing the radar again keeps the panned position");

    const loading = await render(3);
    await render(3, { focus: { ...focus, requestId: "job-2" } });
    await act(async () => loading.emit("load"));
    assert.deepEqual((loading.flights[0] as { center: number[] }).center, [121.47, 31.23], "new request during load takes priority over camera restoration");
    await render(3, { focusNearbyCompany: { ...company, requestId: "company-2" } });
    assert.deepEqual((loading.flights[1] as { center: number[] }).center, [120.15, 30.27]);
    await render(3, { focus: { ...focus, requestId: "job-2", label: "更新后的岗位名称" } });
    assert.equal(loading.flights.length, 2);
    const fits = loading.fits;
    await render(3, { focus: { ...focus, requestId: "job-3", precision: "address", zoom: 16.5 },
      bounds: [33, 40, 35, 42], framingKey: "new-query" });
    assert.equal(loading.fits, fits, "new result bounds cannot start a competing camera move before explicit location");
    assert.deepEqual((loading.flights.at(-1) as {center: number[]}).center, [121.47, 31.23]);
    const jobLast = await render(4, { focusNearbyCompany: { ...company, requestId: "company-3" } });
    await render(4, { focus: { ...focus, requestId: "job-3" } });
    await act(async () => jobLast.emit("load"));
    assert.deepEqual(jobLast.flights.map(flight => (flight as {center: number[]}).center), [[121.47, 31.23]]);
    const companyLast = await render(5, { focus: { ...focus, requestId: "job-4" } });
    await render(5, { focusNearbyCompany: { ...company, requestId: "company-4" } });
    await act(async () => companyLast.emit("load"));
    assert.deepEqual(companyLast.flights.map(flight => (flight as {center: number[]}).center), [[120.15, 30.27]]);

    const overviewLast = await render(6, { bounds: undefined, reframeRequest: 0, focus: { ...focus, requestId: "job-5" } });
    await render(6, { focus: undefined, reframeRequest: 1 });
    await act(async () => overviewLast.emit("load"));
    assert.deepEqual(overviewLast.flights.map(flight => (flight as {center: number[]}).center), [[105, 28]]);
    const afterOverview = await render(7, { reframeRequest: 2 });
    await render(7, { focus: { ...focus, requestId: "job-6" } });
    await act(async () => afterOverview.emit("load"));
    assert.deepEqual(afterOverview.flights.map(flight => (flight as {center: number[]}).center), [[121.47, 31.23]]);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("a requested overview with no result bounds flies home on the existing map and honours reduced motion", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const props: AtlasPrototypeProps = { mode: "global", basemap: null, buckets: [], reframeRequest: 0,
    initialView: {center:[121.5,31.23],zoom:15,pitch:58,bearing:-23} };
  try {
    await act(async () => { root.render(h(MapLibrePrototype, props)); for (let i = 0; i < 4; i++) await nextTurn(); });
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); flushCameraFrames(); });
    map.center = {lng:121.5,lat:31.23};
    map.zoom = 15;
    const jumps = map.jumps.length, flights = map.flights.length;
    await act(async () => root.render(h(MapLibrePrototype, {...props,reframeRequest:1})));
    assert.equal(instances.at(-1),map);
    assert.equal(map.flights.length,flights+1);
    const flight = map.flights.at(-1) as {center:number[]; zoom:number; pitch:number; bearing:number; duration:number};
    assert.deepEqual(flight.center,[105,28]);
    assert.equal(flight.pitch,0); assert.equal(flight.bearing,0);
    assert.ok(flight.zoom<4 && flight.duration>1600);
    await act(async () => root.render(h(MapLibrePrototype, {...props,reframeRequest:1,buckets:[]})));
    assert.equal(map.flights.length,flights+1);
    reduced=true;
    await act(async () => root.render(h(MapLibrePrototype, {...props,reframeRequest:2})));
    assert.equal((map.flights.at(-1) as {duration:number}).duration,0);
    assert.equal(map.jumps.length,jumps);
  } finally { reduced=false; await act(async () => root.unmount()); host.remove(); }
});

test("one overview click during style loading supersedes the saved street view, exactly once", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const cameraSession = {};
  function App({ attempt }: { attempt: number }) {
    const [request, setRequest] = React.useState(4);
    return h(MapLibrePrototype, { key: attempt, mode: "global", basemap: null, buckets: [], cameraSession,
      initialView: { center: [121.5, 31.23], zoom: 15, pitch: 58, bearing: -23 }, restoreInitialView: true,
      framingKey: "empty|" + request, reframeRequest: request, onReturnToDistribution: () => setRequest(n => n + 1) });
  }
  async function mount(attempt: number) {
    await act(async () => {
      root.render(h(App, { attempt }));
      for (let i = 0; i < 5; i++) await nextTurn();
    });
    return instances.at(-1)!;
  }
  try {
    const map = await mount(1);
    const overview = [...host.querySelectorAll("button")].find(b => b.textContent === "全景");
    assert.ok(overview && !overview.hidden && !overview.disabled);
    await act(async () => overview.click());
    await act(async () => { map.emit("load"); flushCameraFrames(); });
    assert.equal(instances.at(-1), map);
    assert.equal(map.flights.length, 1);
    const flight = map.flights[0] as { center: number[]; zoom: number };
    assert.deepEqual(flight.center, [105, 28]);
    assert.ok(flight.zoom < 4);
    const reopened = await mount(2);
    await act(async () => reopened.emit("load"));
    assert.equal(reopened.flights.length, 0, "an already consumed request cannot replay on the next map");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("workspace accents and day/night changes repaint the same map, including changes before load and over satellite", async () => {
  const { getWorkspaceTheme } = await import("../src/themes/workspace-theme.ts");
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLDivElement);
  const props: AtlasPrototypeProps = { mode: "global", buckets: [], selectedRegionId: "CN" };
  const render = async (workspaceThemeId: "atelier" | "plum" | "graphite" | "navy", theme: "light" | "dark") => {
    await act(async () => {
      root.render(h(MapLibrePrototype, { ...props, visual: { workspaceThemeId, theme, entrance: false } }));
      for (let i = 0; i < 4; i++) await nextTurn();
    });
  };
  try {
    await render("atelier", "light");
    const map = instances.at(-1)!;
    const paint = (id: string, name: string) => [...map.paintProps].reverse().find(item => item.id === id && item.name === name)?.value;
    const surface = () => host.querySelector("[data-atlas-renderer=maplibre]")?.getAttribute("data-surface-theme");
    await render("plum", "dark");
    await act(async () => { map.emit("load"); map.emit("render"); });
    assert.equal(instances.at(-1), map);
    assert.equal(paint("city-selection-ring", "circle-color"), getWorkspaceTheme("plum").dark.focus);
    assert.equal(surface(), "dark");
    const uploads = map.uploads, fits = map.fits;
    await render("graphite", "dark");
    assert.equal(paint("office-groups", "circle-color"), getWorkspaceTheme("graphite").dark.action);
    await render("navy", "light");
    assert.equal(surface(), "light");
    assert.equal(paint("bucket-selection", "circle-color"), getWorkspaceTheme("navy").light.accent);
    assert.equal(paint("admin-highlight-casing", "line-color"), getWorkspaceTheme("navy").light.canvas);
    assert.ok(JSON.stringify(paint("bucket-cores", "circle-stroke-color")).includes(getWorkspaceTheme("navy").light.text));
    assert.ok(JSON.stringify(paint("regions", "fill-color")).includes("CN"));
    const satellite = [...host.querySelectorAll<HTMLButtonElement>(".atlas-map-layer-switcher button")].find(b => b.textContent?.includes("卫星"));
    assert.ok(satellite);
    await act(async () => satellite.click());
    await render("atelier", "dark");
    assert.equal(satellite.getAttribute("aria-pressed"), "true");
    assert.equal(map.uploads, uploads);
    assert.equal(map.fits, fits);
    assert.equal(instances.at(-1), map);
    props.basemap = null;
    await render("plum", "light");
    const offline = instances.at(-1)!;
    assert.notEqual(offline, map);
    await act(async () => { offline.emit("load"); offline.emit("render"); });
    assert.equal([...offline.paintProps].reverse().find(entry => entry.id === "city-selection-ring" && entry.name === "circle-color")?.value,
      getWorkspaceTheme("plum").light.focus);
    assert.equal(host.querySelector(".atlas-map-layer-switcher"), null);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("offline 3D light and sky follow the global appearance without a new renderer", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLDivElement);
  const props: AtlasPrototypeProps = { mode: "domestic", buckets: [], basemap: null };
  const render = async (theme: "light" | "dark") => {
    await act(async () => {
      root.render(h(MapLibrePrototype, { ...props, visual: { theme } }));
      for (let i = 0; i < 4; i++) await nextTurn();
    });
  };
  try {
    await render("dark");
    const map = instances.at(-1)!;
    await act(async () => { map.emit("load"); map.emit("render"); });
    const light = map.lights.at(-1), sky = map.skies.at(-1);
    await render("light");
    assert.notDeepEqual(map.lights.at(-1), light);
    assert.notDeepEqual(map.skies.at(-1), sky);
    await render("dark");
    assert.deepEqual(map.lights.at(-1), light);
    assert.deepEqual(map.skies.at(-1), sky);
    assert.equal(instances.at(-1), map);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
