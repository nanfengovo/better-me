import assert from "node:assert/strict";
import test from "node:test";
import { createStreetTileWindow, nativeStreetTiles } from "../src/components/atlas/prototypes/buildings3d/street-tiles.ts";

const side = 2 ** 14, mib = 1024 * 1024;
const url = (x: number, y: number, revision = "test-a") =>
  "https://tiles.openfreemap.org/planet/" + revision + "/14/" + x + "/" + y + ".pbf";
const bytes = (value: number) => Uint8Array.of(value).buffer;

// A point inside the named tile, including either side of the date line.
function point(x: number, y: number, fx = .25, fy = .25): [number, number] {
  return [(x + fx) / side * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + fy) / side))) * 180 / Math.PI];
}

test("a street view requires its own tile and receives only the nearest four native cells", () => {
  const owner = new AbortController(), map = {}, window = createStreetTileWindow(owner.signal);
  window.attach(map);
  const x = 8000, y = 7500;
  for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
    if (dx || dy) window.remember(url(x + dx, y + dy), bytes(1));
  }
  assert.deepEqual(nativeStreetTiles(map, ...point(x, y)), [], "neighbouring geometry cannot stand in for the target tile");
  window.remember(url(x, y), bytes(42));
  for (const offset of [-1, 1]) {
    const part = offset === -1 ? .25 : .75;
    const area = nativeStreetTiles(map, ...point(x, y, part, part));
    assert.deepEqual(area.map(tile => [tile.x, tile.y, tile.z]), [
      [x, y, 14], [x, y + offset, 14], [x + offset, y, 14], [x + offset, y + offset, 14],
    ]);
    assert.equal(new Uint8Array(area[0]!.bytes)[0], 42);
    structuredClone(area[0]!.bytes, { transfer: [area[0]!.bytes] });
  }
  assert.deepEqual(nativeStreetTiles({}, ...point(x, y)), []);
  owner.abort();
  assert.deepEqual(nativeStreetTiles(map, ...point(x, y)), []);
  window.remember(url(x, y), bytes(43));
  assert.deepEqual(nativeStreetTiles(map, ...point(x, y)), []);
});

test("street neighbours wrap longitude at the world seam and do not wrap latitude", () => {
  const map = {}, window = createStreetTileWindow(new AbortController().signal);
  window.attach(map);
  for (const x of [0, side - 1]) for (const y of [0, side - 1]) window.remember(url(x, y), bytes(1));
  const area = nativeStreetTiles(map, ...point(0, 0));
  assert.deepEqual(area.map(({ x, y }) => [x, y]), [[0, 0], [side - 1, 0]]);
  assert.deepEqual(nativeStreetTiles(map, ...point(side - 1, side - 1, .75, .75)).map(({ x, y }) => [x, y]),
    [[side - 1, side - 1], [0, side - 1]]);
});

test("a different dataset revision replaces previous cells; invalid cells and empty bytes cannot evict them", () => {
  const map = {}, window = createStreetTileWindow(new AbortController().signal);
  window.attach(map);
  window.remember(url(200, 300), bytes(11));
  window.remember(url(201, 300), bytes(12));
  for (const invalid of [url(side, 300, "wrong"), url(200, side, "wrong"), url(200, -1, "wrong"),
    url(200, 300, "wrong").replace("/14/", "/13/"), url(200, 300, "wrong").replace(".pbf", ".png")]) {
    window.remember(invalid, bytes(99));
  }
  window.remember(url(200, 300, "wrong"), new ArrayBuffer(0));
  assert.equal(new Uint8Array(nativeStreetTiles(map, ...point(200, 300))[0]!.bytes)[0], 11);
  window.remember(url(200, 300, "test-b") + "?v=2", bytes(24));
  assert.equal(new Uint8Array(nativeStreetTiles(map, ...point(200, 300))[0]!.bytes)[0], 24);
  assert.deepEqual(nativeStreetTiles(map, ...point(201, 300)), []);
});

test("the ten most recently received cells are retained and replacing one refreshes its position", () => {
  const map = {}, window = createStreetTileWindow(new AbortController().signal);
  window.attach(map);
  for (let x = 100; x < 110; x++) window.remember(url(x, 100), bytes(x));
  window.remember(url(100, 100), bytes(77));
  window.remember(url(110, 100), bytes(110));
  assert.deepEqual(nativeStreetTiles(map, ...point(101, 100)), []);
  for (const x of [100, 102, 109, 110]) {
    const tile = nativeStreetTiles(map, ...point(x, 100))[0]!;
    assert.equal(new Uint8Array(tile.bytes)[0], x === 100 ? 77 : x);
  }
});

test("the six MiB byte budget accounts for replacements and rejects a single oversized tile", () => {
  const map = {}, window = createStreetTileWindow(new AbortController().signal);
  window.attach(map);
  const chunk = new ArrayBuffer(3 * mib);
  window.remember(url(200, 100), chunk);
  window.remember(url(300, 100), chunk);
  window.remember(url(200, 100), bytes(20));
  window.remember(url(400, 100), new ArrayBuffer(3 * mib - 1));
  window.remember(url(500, 100, "oversized"), new ArrayBuffer(6 * mib + 1));
  assert.equal(nativeStreetTiles(map, ...point(300, 100))[0]!.bytes.byteLength, 3 * mib);
  assert.deepEqual(nativeStreetTiles(map, ...point(500, 100)), []);
  window.remember(url(600, 100), bytes(60));
  assert.deepEqual(nativeStreetTiles(map, ...point(300, 100)), [], "exceeding the byte budget by one evicts the oldest cell");
  assert.equal(new Uint8Array(nativeStreetTiles(map, ...point(200, 100))[0]!.bytes)[0], 20);
  assert.equal(nativeStreetTiles(map, ...point(400, 100))[0]!.bytes.byteLength, 3 * mib - 1);
});

test("disposing the old map source leaves its replacement's street window intact", () => {
  const map = {}, old = new AbortController(), fresh = new AbortController();
  const first = createStreetTileWindow(old.signal), second = createStreetTileWindow(fresh.signal);
  first.attach(map); first.remember(url(100, 200), bytes(1));
  second.attach(map); second.remember(url(100, 200, "fresh"), bytes(2));
  old.abort();
  assert.equal(new Uint8Array(nativeStreetTiles(map, ...point(100, 200))[0]!.bytes)[0], 2);
  fresh.abort();
  assert.deepEqual(nativeStreetTiles(map, ...point(100, 200)), []);
});

test("a new empty body or oversized no-store response for the same cell invalidates its old geometry", () => {
  const map = {}, window = createStreetTileWindow(new AbortController().signal), cell = url(700, 600);
  window.attach(map);
  window.remember(cell, bytes(1));
  window.remember(cell, new ArrayBuffer(0));
  assert.deepEqual(nativeStreetTiles(map, ...point(700, 600)), [], "a valid empty vector tile supersedes previous buildings");
  window.remember(cell, bytes(2));
  window.remember(cell, new ArrayBuffer(6 * mib + 1), 0);
  assert.deepEqual(nativeStreetTiles(map, ...point(700, 600)), []);
});
