import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Map as AtlasMap } from "maplibre-gl";
import { followStreetArrival } from "../src/components/atlas/prototypes/maplibre/street-arrival.ts";

const target = { longitude: 121, latitude: 31, height: 600, diameter: 90, landmarkSeed: 4 };

function harness(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const host = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: host });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "window", previous); else Reflect.deleteProperty(globalThis, "window"); });
  const canvas = new EventTarget();
  const events = new Map<string, () => void>();
  const status = { moving: true, building: true, zoom: 15, visible: true, roads: true };
  const map = {
    getCanvas: () => canvas, getZoom: () => status.zoom, isMoving: () => status.moving,
    getBounds: () => ({ contains: () => status.visible }), isSourceLoaded: () => status.roads,
    on: (name: string, fn: () => void) => events.set(name, fn),
    off: (name: string, fn: () => void) => { if (events.get(name) === fn) events.delete(name); },
  } as unknown as AtlasMap;
  const results: string[] = [];
  const start = () => followStreetArrival(map, target, 15, () => status.building, result => results.push(result));
  return { start, canvas, host, events, status, results, render: () => events.get("render")?.() };
}

test("a ground arrival waits for the actual tower and the road layer, including a no-motion flight", async t => {
  const h = harness(t);
  h.start();
  h.render();
  h.status.moving = false;
  h.status.building = false;
  h.render();
  h.status.roads = false;
  h.status.building = true;
  h.render();
  assert.deepEqual(h.results, []);
  h.status.roads = true;
  h.render(); h.render();
  await Promise.resolve();
  assert.deepEqual(h.results, ["ready"]);
  assert.equal(h.events.size, 0);
  h.start();
  await Promise.resolve();
  assert.deepEqual(h.results, ["ready", "ready"]);
  assert.equal(h.events.size, 0);
});

test("no late descent after panning, pointer input, Escape, changing selection or camera release", async t => {
  const h = harness(t);
  const escape = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
  const actions = [() => h.events.get("movestart")?.(), () => h.host.dispatchEvent(escape),
    ...["touchstart","pointerdown","wheel","keydown"].map(name => () => h.canvas.dispatchEvent(new Event(name)))];
  for (const cancel of actions) {
    const dispose = h.start();
    const stale = h.events.get("render");
    cancel(); dispose();
    h.status.moving = false;
    stale?.();
    await Promise.resolve();
    assert.equal(h.events.size, 0);
    assert.deepEqual(h.results.splice(0), ["cancel"]);
    h.status.moving = true;
  }
  assert.ok(escape.defaultPrevented);
  h.start()();
  h.status.moving = false;
  await Promise.resolve();
  assert.deepEqual(h.results, []);
  for (const state of [{ zoom: 14.8, visible: true }, { zoom: 15, visible: false }]) {
    Object.assign(h.status, state);
    h.start();
    await Promise.resolve();
    assert.deepEqual(h.results.splice(0), ["cancel"]);
  }
});

test("a missing model leaves the map in place and a late response cannot restart the camera", t => {
  const h = harness(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  h.status.building = false;
  h.status.moving = false;
  h.start();
  t.mock.timers.tick(15_000);
  assert.deepEqual(h.results, ["unavailable"]);
  assert.equal(h.events.size, 0);
  h.status.building = true;
  h.render();
  assert.equal(h.results.length, 1);
});

test("leaving the map for search or a dialog releases keyboard focus and never steals Escape", async t => {
  const h = harness(t);
  const doc = Object.assign(new EventTarget(), {
    activeElement: null as object | null, body: {}, querySelector: (): boolean => doc.dialog, dialog: false,
  });
  Object.assign(h.canvas, { ownerDocument: doc, contains: (node: unknown) => node === h.canvas });
  h.status.building = false;
  h.start();
  doc.activeElement = {};
  h.render();
  assert.deepEqual(h.results.splice(0), ["cancel"]);
  doc.activeElement = null;
  h.start();
  doc.dialog = true;
  const escape = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
  h.host.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, false);
  assert.deepEqual(h.results.splice(0), ["cancel"]);
  doc.dialog = false;
  h.start();
  doc.dispatchEvent(new Event("pointerdown"));
  h.status.moving = false;
  h.status.building = true;
  h.render();
  await Promise.resolve();
  assert.deepEqual(h.results, ["cancel"]);
  assert.equal(h.events.size, 0);
});
