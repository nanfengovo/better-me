import assert from "node:assert/strict";
import test from "node:test";
import type { CustomLayerInterface, Map as AtlasMap } from "maplibre-gl";
import { lngLatToMercatorXY } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { regionalPatch, regionalTexture } from "../src/components/atlas/prototypes/maplibre/regional-ground.ts";
import { createFlightSurface } from "../src/components/atlas/prototypes/maplibre/flight-surface.ts";

test("switching palettes retires queued bitmaps and installed textures, including those fading after landing", t => {
  let now = 400;
  t.mock.method(performance, "now", () => now);
  let selected: "dark" | "street" | "satellite" = "street";
  const transfers: Array<() => void> = [];
  const uploaded: boolean[] = [], closed: boolean[] = [];
  let draws = 0, deletes = 0;
  class FakeWorker {
    onmessage?: (event: { data: unknown }) => void;
    postMessage({ cell, dark }: { cell: string; dark: boolean }) {
      transfers.push(() => this.onmessage?.({ data: { cell, image: { dark, close() { closed.push(dark); } } } }));
    }
    terminate() {}
  }
  for (const [key, value] of [["Worker", FakeWorker], ["OffscreenCanvas", class {}]] as const) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const gl = new Proxy({
    texImage2D(...args: unknown[]) { uploaded.push((args.at(-1) as { dark: boolean }).dark); },
    deleteTexture() { deletes++; },
    drawArrays() { draws++; },
  }, { get: (o, k) => Reflect.get(o, k) ?? (() => true) }) as unknown as WebGL2RenderingContext;
  let layer: CustomLayerInterface;
  const map = {
    getLayer: () => layer, triggerRepaint() {}, getZoom: () => 8, getCenter: () => ({ lng: 0 }),
    isSourceLoaded: () => false,
    addLayer(surface: CustomLayerInterface) { layer = surface; surface.onAdd!(map, gl); },
  } as unknown as AtlasMap;
  const abort = new AbortController();
  t.after(() => abort.abort());
  const start = createFlightSurface(map, "base", () => selected, abort.signal, () => undefined);
  const render = () => {
    now += 150;
    layer.render(gl, { defaultProjectionData: { mainMatrix: new Float32Array(16), projectionTransition: 0 } } as Parameters<CustomLayerInterface["render"]>[1]);
  };
  const day = start([0,0])!;
  day.draw("7/64/64", new ArrayBuffer(1));
  selected = "dark";
  transfers.shift()!();
  render();
  assert.deepEqual(uploaded, []);
  assert.deepEqual(closed, [false]);
  const night = start([0,0])!;
  night.draw("7/64/64", new ArrayBuffer(1));
  transfers.shift()!();
  render();
  assert.deepEqual(uploaded, [true]);
  assert.equal(draws, 1);
  night.finish();
  selected = "street";
  render();
  assert.equal(draws, 1);
  assert.equal(deletes, 1);
  const next = start([0,0])!;
  next.draw("7/64/64", new ArrayBuffer(1));
  transfers.shift()!();
  selected = "satellite";
  render();
  assert.deepEqual(closed, [false,true,false]);
  assert.equal(draws, 1);
  assert.equal(start([0,0]), undefined);

  selected = "street";
  const cells = ["7/127/64", "7/0/63", "7/0/64", "10/0/512", "10/1023/512", "10/0/511"];
  const wrapped = start([180, 0], cells)!;
  const land = (path: string) => { wrapped.draw(path, new ArrayBuffer(1)); transfers.shift()!(); };
  land("7/0/64");
  land("14/0/8192");
  land("12/0/2048");
  assert.ok(wrapped.pace() < .1, "a feathered corner and early fine detail do not cover the city");
  land("7/127/64");
  assert.ok(wrapped.pace() < .1, "still waiting for the north side");
  land("7/0/63");
  assert.equal(wrapped.pace(), 1, "the region is fully visible at z8");
  wrapped.finish();
  assert.equal(wrapped.pace(), 1);

  const ticket = { until: now + 9000 }, target: [number, number] = [1, -1];
  const inward = start(target, ["7/64/64"])!;
  inward.draw("7/64/64", new ArrayBuffer(1), ticket);
  transfers.shift()!();
  render();
  inward.finish();
  const out = start(target, ["7/64/64"], true)!;
  const previous = uploaded.length;
  out.draw("7/64/64", new ArrayBuffer(1), ticket);
  assert.equal(transfers.length, 0, "a fresh matching return does not rasterize the same parent twice");
  render();
  assert.equal(uploaded.length, previous, "the departed texture was transferred, not uploaded twice");
  out.finish();
});

test("regional relief uses Mercator latitude and continuous longitudes without relabeling distant coasts", () => {
  for (const [lng, lat, span, title] of [[117,31,30,"east"],[-74,40.5,22.5,"atlantic"]] as const) {
    const region = regionalPatch(lng,lat)!;
    assert.equal(region.name, title);
    const [u,v] = lngLatToMercatorXY(lng,lat);
    assert.ok(Math.abs(region.x + region.size/2 - u) < 1e-12);
    assert.ok(Math.abs(region.y + region.size/2 - v) < 1e-12);
    assert.equal(region.size, span/360);
    assert.strictEqual(regionalPatch(lng - 360, lat), region);
    assert.strictEqual(regionalPatch(lng + 360, lat), region);
    assert.equal(regionalPatch(lng + span/2 + .001,lat), undefined);
  }
  for (const [x,y] of [[121.501,31.236],[114.054,22.54],[113.943,22.521]] as const) {
    const cell = regionalPatch(x,y)!;
    const [u,v] = lngLatToMercatorXY(x,y);
    const s = (u-cell.x) / cell.size, t = (v-cell.y) / cell.size;
    assert.ok(Math.min(s,t,1-s,1-t) > .15);
  }
  for (const [x,y] of [[NaN,0],[1,86],[-94,42],[0,51],[139.76,35.67]] as const) assert.equal(regionalPatch(x,y), undefined);
});

test("dragging past a regional edge keeps visible pixels, including after world wrap, and decodes only once", t => {
  let now = 700, images = 0, deleted = 0;
  t.mock.method(performance, "now", () => now);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Image");
  t.after(() => { if (previous) Object.defineProperty(globalThis, "Image", previous); else Reflect.deleteProperty(globalThis, "Image"); });
  class FakeImage {
    onload?: () => void;
    set src(_url: string) { images++; this.onload?.(); }
  }
  Object.defineProperty(globalThis, "Image", { configurable: true, value: FakeImage });
  const texture = regionalTexture({ createTexture: () => ({}), deleteTexture: () => { deleted++; } } as unknown as WebGL2RenderingContext, () => {});
  const frame = (longitude: number, latitude = 31) => texture.visible(longitude, latitude, 5.6, () => ({
    getWest: () => longitude - 8.7, getEast: () => longitude + 8.7,
    getNorth: () => latitude + 4, getSouth: () => latitude - 4,
  }));
  texture.prime(121.5, 31.2);
  assert.equal(images, 1, "decode starts before the native camera leaves the globe");
  assert.equal(texture.visible(104, 26, 1.9, undefined, true), undefined);
  assert.equal(texture.visible(93, 35, 4.6, undefined, true), undefined);
  assert.equal(deleted, 0, "keep the in-flight destination hidden until it enters the viewport");
  now += 220;
  const first = frame(131.99999);
  assert.equal(first?.alpha, 1);
  assert.equal(texture.visible(121.5, 31.2, 8.6, undefined, true)?.alpha, 1);
  assert.ok(texture.visible(121.5, 31.2, 11, undefined, true)?.alpha);
  texture.prime(-73, 40);
  assert.equal(images, 1, "a cross-ocean flight does not dispose the visible coast early");
  for (const longitude of [132.00001, 133, 132, 132 - 360, 132 + 360, 131.99999]) {
    const part = frame(longitude);
    assert.equal(part?.alpha, 1);
    assert.strictEqual(part?.texture, first?.texture);
  }
  assert.strictEqual(frame(117, 44)?.texture, first?.texture);
  assert.equal(images, 1);
  assert.equal(deleted, 0);
  assert.ok(!frame(144));
  assert.equal(deleted, 1);
  assert.ok(!frame(117, 55));
  assert.equal(images, 1);
  assert.equal(frame(-73, 40)?.name, "atlantic");
  assert.equal(images, 2);
  texture.dispose();
  assert.equal(deleted, 2);
});
