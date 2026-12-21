import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import ts from "typescript";
import type { AtlasCamera, AtlasMode, AtlasPrototypeProps } from "../src/components/atlas/prototypes/types.ts";

const dom = new Window({ url: "http://synthetic-landmark-tour.invalid" });
Object.defineProperty(dom, "WebGL2RenderingContext", { configurable: true, value: class {} });
Object.defineProperty(dom, "matchMedia", { value: (query: string) => ({ matches: query.includes("prefers-reduced-motion"), addEventListener() {}, removeEventListener() {} }) });
const origin: AtlasCamera = { center: [112.81, 23.17], zoom: 10.75, pitch: 21, bearing: 73 };

class TourMap {
  camera = structuredClone(origin);
  flights = 0;
  satellite?: string;
  getCenter() { return { lng: this.camera.center[0], lat: this.camera.center[1] }; }
  getZoom() { return this.camera.zoom; }
  getPitch() { return this.camera.pitch; }
  getBearing() { return this.camera.bearing; }
  getCanvas() { return { clientWidth: 800, clientHeight: 600 }; }
  getBounds() { return { contains: () => true }; }
  isMoving() { return false; }
  stop() {}
  released?: () => void;
  listeners = new Set<() => void>();
  on(name: string, fn: () => void) { if (name === "render") this.listeners.add(fn); }
  off(name: string, fn: () => void) { if (name === "render") this.listeners.delete(fn); }
  flyTo({ center, pitch, zoom, bearing }: AtlasCamera) { this.camera = { center, pitch, zoom, bearing }; this.flights++; }
  easeTo(camera: AtlasCamera) { this.flyTo(camera); }
  getLayer(id: string) { return id === "basemap:satellite-layer" ? { id } : undefined; }
  setLayoutProperty(id: string, prop: string, value: string) { if (id === "basemap:satellite-layer" && prop === "visibility") this.satellite = value; }
  setPaintProperty() {}
}
let map = new TourMap();
const globals = { window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
  fetch() { throw new Error("Unexpected network in isolated landmark tour"); },
  Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true,
  __atlasTourEngine(options: { mapInstanceRef: { current: TourMap | null }; mapLoadedRef: { current: boolean }; onMapRelease?: () => void }) {
    options.mapInstanceRef.current = map;
    options.mapLoadedRef.current = true;
    map.released = () => {
      options.mapInstanceRef.current = null;
      options.mapLoadedRef.current = false;
      options.onMapRelease?.();
    };
  },
};
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const virtual = (code: string) => ({ url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true });
const hooks = registerHooks({
  resolve(spec, context, next) {
    if (spec.endsWith("/useMapLibreEngine")) return virtual("export const useMapLibreEngine = globalThis.__atlasTourEngine;");
    if (spec === "maplibre-gl") return virtual("export const setWorkerUrl=()=>{}, setWorkerCount=()=>{}, prewarm=()=>{}; export class Marker{};");
    if (spec.endsWith("?url")) return virtual("export default '/synthetic-map-asset';");
    return next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { source: "export {};", format: "module", shortCircuit: true };
    if (url.endsWith("/MapLibrePrototype.tsx")) {
      const source = readFileSync(new URL(url), "utf8").replaceAll("import.meta.env.BASE_URL", "'/'");
      return { source: ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, format: "module", shortCircuit: true };
    }
    return next(url, context);
  },
});
const { act, createElement } = await import("react"), { createRoot } = await import("react-dom/client");
await import("../src/components/atlas/prototypes/MapLibrePrototype.tsx");
const { MapWindowSession } = await import("../src/components/atlas/MapWindowButton.tsx");
const { default: Viewport } = await import("../src/components/atlas/AtlasMapViewport.tsx");
after(async () => {
  hooks.deregister();
  await dom.happyDOM.abort();
  for (const [key, old] of descriptors) { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); }
});

function atLandmark(longitude: number, latitude: number) {
  const [x, y] = map.camera.center;
  assert.ok(Math.abs(x - longitude) < 0.0004 && Math.abs(y - latitude) < 0.0004, "Camera missed the selected landmark");
}

async function mount(mode: AtlasMode) {
  map = new TourMap();
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const picks: string[] = [];
  const props: AtlasPrototypeProps = { mode, buckets: [], visual: { theme: "light", viewMode: "spatial" }, onPick: bucket => picks.push(bucket.id) };
  const render = (mode: AtlasMode, { expandable, ...overrides }: Partial<AtlasPrototypeProps & { expandable: boolean }> = {}) =>
    act(async () => root.render(createElement(MapWindowSession.Provider, { value: expandable ? "active" : null },
      createElement(Viewport, { ...props, mode, ...overrides }))));
  const button = (label: string) => {
    const b = [...host.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === label || b.getAttribute("title") === label || b.textContent?.trim() === label);
    assert.ok(b, "Missing button: " + label); return b;
  };
  const click = (label: string) => act(async () => { button(label).click(); });
  async function open() {
    assert.ok(!button("地标漫游").closest("details"),"the tour must be discoverable in the toolbar");
    await click("地标漫游");
  }
  await render(mode);
  return { host, picks, render, open, click, button, close: async () => { await act(async () => root.unmount()); host.remove(); } };
}

test("empty domestic and global maps offer eight and nine landmarks; cancelling leaves the camera and job selection alone", async () => {
  const ui = await mount("domestic");
  try {
    await ui.open();
    const locations = () => [...ui.host.querySelectorAll('dialog[open] button[aria-label^="飞往"]')].map(b => b.getAttribute("aria-label")!);
    const domestic = locations();
    assert.equal(domestic.length, 8);
    assert.equal(domestic.filter(name => name.includes("深圳")).length, 4);
    assert.equal(domestic.filter(name => name.includes("上海")).length, 4);
    const dialog = ui.host.querySelector("dialog[open]")!;
    await act(async () => { dialog.dispatchEvent(new dom.Event("cancel", { cancelable: true })); });
    assert.equal(ui.host.querySelector("dialog[open]"), null);
    assert.equal(map.flights, 0);
    await ui.render("global"); await ui.open();
    assert.deepEqual(locations().sort(), [...domestic, "飞往纽约 · 帝国大厦"].sort());
    await ui.click("飞往纽约 · 帝国大厦");
    atLandmark(-73.98567, 40.74842);
    assert.deepEqual(ui.picks, []);
  } finally { await ui.close(); }
});

test("switching landmarks preserves the first camera and satellite layer, and returning honours a later manual layer choice", async () => {
  const ui = await mount("global");
  try {
    await ui.click("卫星实景");
    assert.equal(map.satellite, "visible");
    await ui.open(); await ui.click("飞往上海 · 上海中心大厦");
    assert.equal(map.satellite, "none");
    assert.equal(ui.button("高清街区").getAttribute("aria-pressed"), "true");
    atLandmark(121.50127, 31.23555);
    await ui.click("切换地标");
    assert.equal(ui.button("飞往上海 · 上海中心大厦").getAttribute("aria-current"), "location");
    await ui.click("飞往深圳 · 春笋");
    atLandmark(113.94161, 22.51779);
    await ui.click("返回原视角");
    assert.deepEqual(map.camera, origin);
    assert.equal(map.satellite, "visible");
    assert.equal(ui.button("卫星实景").getAttribute("aria-pressed"), "true");

    await ui.open(); await ui.click("飞往上海 · 金茂大厦");
    await ui.click("深色雷达");
    await ui.click("切换地标"); await ui.click("飞往深圳 · 市民中心");
    await ui.click("返回原视角");
    assert.equal(ui.button("深色雷达").getAttribute("aria-pressed"), "true");
    assert.equal(map.satellite, "none");
    assert.deepEqual(map.camera, origin);
    assert.deepEqual(ui.picks, []);
  } finally { await ui.close(); }
});

test("a job selection releases temporary imagery without initiating a return flight", async () => {
  const ui = await mount("global");
  try {
    await ui.click("卫星实景");
    await ui.open(); await ui.click("飞往上海 · 上海中心大厦");
    const flights = map.flights;
    await ui.render("global", { selectedJobId: "fixture-office" });
    assert.equal(ui.host.querySelector(".atlas-tour-controls"),null);
    assert.equal(ui.button("卫星实景").getAttribute("aria-pressed"),"true");
    assert.equal(map.satellite,"visible");
    assert.equal(map.flights,flights);

    await ui.open(); await ui.click("飞往上海 · 金茂大厦");
    await ui.click("深色雷达");
    await ui.render("global", { selectedJobId: "fixture-second" });
    assert.equal(ui.button("深色雷达").getAttribute("aria-pressed"),"true");
    assert.equal(map.satellite,"none");
  } finally { await ui.close(); }
});

test("engine replacement drops the previous tour, its listener and the back action before a fresh visit", async () => {
  const ui = await mount("global");
  try {
    await ui.open(); await ui.click("飞往上海 · 上海中心大厦");
    const removed = map;
    assert.equal(removed.listeners.size, 1);
    await act(async () => { map = new TourMap(); removed.released!(); });
    assert.equal(removed.listeners.size, 0);
    assert.equal(ui.host.querySelector(".atlas-tour-controls"), null);
    assert.equal(map.flights, 0);
    await ui.open(); await ui.click("飞往深圳 · 春笋");
    atLandmark(113.94161, 22.51779);
    assert.equal(map.listeners.size, 1);
    await ui.click("返回原视角");
    assert.deepEqual(map.camera, origin);
    assert.equal(map.listeners.size, 0);
    assert.deepEqual(ui.picks, []);
  } finally { await ui.close(); }
});

test("a public tour keeps the previous radar selection private until the visitor returns", async () => {
  const ui = await mount("global");
  const hits: string[] = [];
  try {
    await ui.render("global", { selectedNearbyCompanyId: "shenzhen", nearbyCompanies: [
      { id: "shenzhen", kind: "company", name: "合成深圳企业", shortName: "合成", searchKeyword: "合成", longitude: 114, latitude: 22.5,
        ownershipLabel: "合成", ownershipColor: "#fff", distanceMeters: 563, streetAddress: "合成路六号" },
    ], onSelectNearbyCompany: () => hits.push("changed"), onSearchNearbyCompanyJobs: item => hits.push(item.id) });
    const card = () => ui.host.querySelector(".atlas-nearby-selected-card");
    const escape = () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    assert.ok(card());
    await ui.open();
    escape();
    await ui.click("飞往上海 · 上海中心大厦");
    assert.ok(!card(), "the old radar card is still visible");
    assert.ok(!ui.host.textContent?.includes("合成路六号"));
    escape();
    assert.deepEqual(hits, []);
    await ui.click("返回原视角");
    assert.ok(card());
    await ui.click("搜索「合成」的岗位");
    assert.deepEqual(hits, ["shenzhen"]);
  } finally { await ui.close(); }
});

test("filling the window keeps the same tour and releases only the focus constraints it owns", async t => {
  const prototype = dom.HTMLElement.prototype;
  const show = Object.getOwnPropertyDescriptor(prototype, "showPopover");
  Object.defineProperty(prototype, "showPopover", { configurable: true, value() {} });
  t.after(() => { if (show) Object.defineProperty(prototype, "showPopover", show); else Reflect.deleteProperty(prototype, "showPopover"); });
  const ui = await mount("global");
  const results = dom.document.createElement("section"), inactive = dom.document.createElement("section");
  inactive.inert = true;
  const escape = () => act(async () => { dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
  try {
    await ui.render("global", { expandable: true, buckets: [{
      label: "合成地点", longitude: 121.5, latitude: 31.2, id: "office", displayGrade: "building",
      jobIds: ["test"], locationIds: ["location"], jobCount: 1, pinCount: 1, categories: [],
    }] });
    ui.host.append(results, inactive);
    const shell = ui.host.querySelector(".atlas-map-viewport")!;
    const trigger = ui.button("地图铺满窗口");
    await ui.click("地图铺满窗口");
    assert.equal(shell.getAttribute("aria-modal"), "true");
    assert.ok(results.inert && inactive.inert);
    const list = ui.host.querySelector("button.atlas-map-location-trigger")!;
    await act(async () => { list.click(); });
    const dismiss = ui.host.querySelector(".atlas-map-location-heading button")!;
    await act(async () => {
      dismiss.focus();
      dismiss.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
    });
    assert.ok(!ui.host.querySelector("#atlas-map-location-browser"));
    assert.ok(Object.is(dom.document.activeElement, list));
    assert.equal(shell.getAttribute("aria-modal"), "true");
    await ui.open();
    await escape();
    assert.equal(shell.getAttribute("role"), "dialog");
    await ui.click("飞往深圳 · 平安金融中心");
    const current = structuredClone(map.camera);
    await escape();
    assert.ok(!results.inert && inactive.inert);
    assert.ok(Object.is(dom.document.activeElement, trigger));
    assert.ok(shell === ui.host.querySelector(".atlas-map-viewport"));
    assert.deepEqual(map.camera, current);
    assert.equal(map.listeners.size, 1);
    await ui.click("地图铺满窗口");
    assert.ok(results.inert);
  } finally { await ui.close(); }
  assert.ok(!results.inert && inactive.inert);
});
