import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { AddProtocolAction } from "maplibre-gl";
import { ATLAS_BASEMAPS, DEFAULT_ATLAS_BASEMAP } from "../src/components/atlas/prototypes/basemaps.ts";
import { nativeStreetTiles } from "../src/components/atlas/prototypes/buildings3d/street-tiles.ts";
import { flightTiles, prepareFlightTiles, registerFlightTiles } from "../src/components/atlas/prototypes/maplibre/flight-tiles.ts";
import { installOpenFreeMapRequests } from "../src/components/atlas/prototypes/maplibre/openfreemap-requests.ts";

const manifest = "https://tiles.openfreemap.org/planet";
const tile = (path: string, revision = "test-a") => manifest + "/" + revision + "/" + path + ".pbf";
const tileJSON = (revision = "test-a") => Response.json({ tiles: [tile("{z}/{x}/{y}", revision)] });
const body = (byte = 42, headers?: HeadersInit) => new Response(Uint8Array.of(byte), { headers });
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
type Coordinates = [number, number];
function center(z: number, x: number, y: number): Coordinates {
  const side = 2 ** z;
  return [(x + .5) / side * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + .5) / side))) * 180 / Math.PI];
}

function transport(t: TestContext, respond: (url: string, signal: AbortSignal) => Response | Promise<Response>, online = () => true) {
  const owner = new AbortController(), map = {};
  const protocols = new Map<string, AddProtocolAction>(), requests: string[] = [];
  const draws: { path: string; byte: number }[] = [];
  const adapter = installOpenFreeMapRequests(DEFAULT_ATLAS_BASEMAP, owner.signal, {
    addProtocol: (id, load) => { protocols.set(id, load); }, removeProtocol: id => { protocols.delete(id); },
  }, { async fetcher(input, init) { const url = String(input); requests.push(url); return respond(url, init!.signal!); },
    online, delayMs: 1 })!;
  t.after(() => owner.abort());
  adapter.attach(map, () => ({ pace: () => .7, draw(path, data) { draws.push({ path, byte: new Uint8Array(data)[0]! }); }, finish() {} }));
  const load = [...protocols.values()][0]!;
  const transform = (url: string) => {
    const params = adapter.transform(url, url === manifest ? "Source" : "Tile");
    assert.ok(params);
    return params;
  };
  return { map, owner, protocols, adapter, requests, draws, transform,
    read: (url: string, reader = new AbortController()) => load(transform(url), reader) };
}

function returnPreview(f: ReturnType<typeof transport>, point: Coordinates) {
  const length = f.draws.length;
  const finish = prepareFlightTiles(f.map, [0, 0], 16, 2, { lng: point[0], lat: point[1] });
  finish?.();
  return f.draws.slice(length);
}

test("flight planning bounds native levels and request count, prioritises centre tiles, and wraps at the date line", () => {
  assert.deepEqual(flightTiles([1, 2], 16, 2), []);
  assert.deepEqual(flightTiles([1, 2], 13.8, 14.1), []);
  assert.deepEqual(flightTiles([1, 2], 1, 6), []);
  assert.deepEqual(flightTiles([NaN, 2], 2, 17), []);
  const paths = flightTiles([180, 0], 1, 17);
  assert.equal(paths.length, 12);
  assert.equal(new Set(paths).size, paths.length);
  assert.deepEqual(paths.slice(0, 4), ["7/0/64", "10/0/512", "12/0/2048", "14/0/8192"]);
  const shanghai = flightTiles([121.50,31.24], 1.9, 15.1);
  assert.ok(shanghai.some(path => path.startsWith("5/")));
  assert.ok(shanghai.length <= 12 && shanghai.some(path => path.startsWith("14/")));
  assert.equal(flightTiles([121.5,31.24], 6, 15).some(path => path.startsWith("5/")), false);
  const seam = flightTiles([-180, 0], 13, 16);
  assert.deepEqual(seam, flightTiles([180, 0], 13, 16));
  assert.deepEqual(new Set(seam), new Set(["14/0/8192", "14/0/8191", "14/16383/8192", "14/16383/8191"]));
  for (const path of flightTiles([0, 90], 2, 18)) {
    const [z, x, y] = path.split("/").map(Number);
    assert.ok(x! >= 0 && y! >= 0 && x! < 2 ** z! && y! < 2 ** z!);
  }
});

test("an opted-in map keeps the replacement registration when the previous provider is disposed", () => {
  const map = {}, former = new AbortController(), current = new AbortController();
  const calls: string[] = [];
  registerFlightTiles(map, () => { calls.push("old"); }, former.signal);
  registerFlightTiles(map, (levels, _end, _center, departure) => {
    assert.ok(levels.length && departure.length);
    assert.ok(departure.every(path => !path.startsWith("14/") && !levels.includes(path)));
    calls.push("current");
  }, current.signal);
  former.abort();
  const go = (target: object) => prepareFlightTiles(target, [4, 24], 2, 17, { lng: -42, lat: -18 }, 16);
  go({}); go(map); current.abort(); go(map);
  registerFlightTiles(map, () => { calls.push("already disposed"); }, AbortSignal.abort()); go(map);
  assert.deepEqual(calls, ["current"]);
});

test("disabled, raster and third-party maps never register; offline and replaced TileJSON cannot launch a landing request", async t => {
  const registered: string[] = [];
  const registry = { addProtocol: (id: string) => { registered.push(id); }, removeProtocol() {} };
  const signal = new AbortController().signal;
  const vector = ATLAS_BASEMAPS.find(source => source.type === "vector-style")!;
  assert.ok(vector.type === "vector-style");
  for (const source of [null, ATLAS_BASEMAPS.find(source => source.type === "raster")!,
    { ...vector, id: "another-vector" }, { ...vector, styleUrl: "https://other.invalid/styles/custom" }]) {
    assert.equal(installOpenFreeMapRequests(source, signal, registry, { fetcher: async () => assert.fail("unexpected request") }), undefined);
  }
  assert.deepEqual(registered, []);
  let online = false, template = tile("{z}/{x}/{y}");
  const f = transport(t, () => Response.json({ tiles: [template] }), () => online);
  const go = () => prepareFlightTiles(f.map, [0, 0], 4, 17);
  assert.equal(go(), undefined);
  await f.read(manifest);
  assert.equal(go(), undefined);
  online = true;
  template = "https://other.invalid/planet/test-a/{z}/{x}/{y}.pbf";
  await f.read(manifest);
  assert.equal(go(), undefined);
  assert.deepEqual(f.requests, [manifest, manifest]);
});

test("on approach the native parent and its overzoomed children resume near the destination and reuse transferable bytes", async t => {
  const landing = center(14, 9202, 7416), path = "14/9202/7416", url = tile(path);
  const f = transport(t, u => u === manifest ? tileJSON() : body(17));
  await f.read(manifest);
  const finish = prepareFlightTiles(f.map, landing, 13, 16.7);
  assert.ok(finish);
  await tick();
  const here = f.transform(url).url;
  const child = f.transform(tile("16/36809/29666")).url;
  assert.equal(f.adapter.approaching(here, 15.9), false);
  assert.equal(f.adapter.approaching(here, 16.5), true);
  assert.equal(f.adapter.approaching(child, 16.5), true);
  assert.equal(f.adapter.approaching(f.transform(tile("16/36812/29666")).url, 16.5), false);
  assert.equal(f.adapter.approaching("https://other.invalid/14/9202/7416.pbf", 17), false);
  assert.deepEqual(f.draws, [{ path, byte: 17 }]);
  assert.equal(finish.pace?.(), .7);
  const before = f.requests.length;
  const [one, two] = await Promise.all([f.read(url), f.read(url)]);
  structuredClone(one.data, { transfer: [one.data as ArrayBuffer] });
  assert.deepEqual(new Uint8Array(two.data as ArrayBuffer), Uint8Array.of(17));
  assert.equal(f.requests.length, before);
  finish();
  assert.equal(f.adapter.approaching(child, 17), false);
  await f.read(url);
  assert.equal(f.requests.length, before + 1);
});

test("cancelling one visible reader is prompt, and the last reader cancels the shared download", async t => {
  const reads: { signal: AbortSignal; reply: ReturnType<typeof Promise.withResolvers<Response>> }[] = [];
  const f = transport(t, (_url, signal) => {
    const reply = Promise.withResolvers<Response>();
    signal.addEventListener("abort", () => reply.reject(signal.reason), { once: true });
    reads.push({ signal, reply });
    return reply.promise;
  });
  const url = tile("14/1/2"), first = new AbortController(), second = new AbortController();
  let cancelled = false;
  const a = assert.rejects(f.read(url, first), { name: "AbortError" }).then(() => { cancelled = true; });
  const b = f.read(url, second);
  assert.equal(reads.length, 1);
  first.abort(); await tick();
  const promptlyReleased = cancelled;
  assert.equal(reads[0]!.signal.aborted, false);
  reads[0]!.reply.resolve(body(3));
  await a; assert.deepEqual(new Uint8Array((await b).data as ArrayBuffer), Uint8Array.of(3));
  const last = new AbortController();
  const c = assert.rejects(f.read(url, last), { name: "AbortError" });
  last.abort(); await c;
  assert.equal(reads[1]!.signal.aborted, true);
  const retry = f.read(url);
  reads[2]!.reply.resolve(body(7));
  assert.deepEqual(new Uint8Array((await retry).data as ArrayBuffer), Uint8Array.of(7));
  assert.equal(promptlyReleased, true, "the cancelled reader must not wait for another reader's stalled body");
});

test("an obsolete flight's late finish leaves the replacement's landing bytes and overzoom gate intact", async t => {
  const old = center(14, 9000, 7000), next = center(14, 9100, 7600);
  const pending = Promise.withResolvers<Response>();
  const f = transport(t, (u, signal) => {
    if (u === manifest) return tileJSON();
    if (u !== tile("14/9000/7000")) return body(9);
    signal.addEventListener("abort", () => pending.reject(signal.reason), { once: true });
    return pending.promise;
  });
  await f.read(manifest);
  const stopOld = prepareFlightTiles(f.map, old, 13, 17);
  const stopNext = prepareFlightTiles(f.map, next, 13, 17);
  assert.ok(stopOld && stopNext);
  await tick();
  stopOld();
  const nextUrl = tile("14/9100/7600");
  assert.equal(f.adapter.approaching(f.transform(nextUrl).url, 17), true);
  const count = f.requests.length;
  assert.deepEqual(new Uint8Array((await f.read(nextUrl)).data as ArrayBuffer), Uint8Array.of(9));
  assert.equal(f.requests.length, count);
  stopNext();
});

test("finishing an approach cancels its unused download while the same URL remains available to a visible reader", async t => {
  const pending = new Map<string, { reply: ReturnType<typeof Promise.withResolvers<Response>>; signal: AbortSignal }>();
  const f = transport(t, (u, signal) => {
    if (u === manifest) return tileJSON();
    const reply = Promise.withResolvers<Response>();
    signal.addEventListener("abort", () => reply.reject(signal.reason), { once: true });
    pending.set(u, { reply, signal });
    return reply.promise;
  });
  await f.read(manifest);
  const stop = prepareFlightTiles(f.map, [0, 0], 13, 16);
  assert.ok(stop);
  const selected = tile("14/8192/8192");
  const visible = f.read(selected);
  stop();
  assert.equal(pending.get(selected)!.signal.aborted, false);
  assert.ok([...pending.entries()].some(([u, r]) => u !== selected && r.signal.aborted));
  pending.get(selected)!.reply.resolve(body(5));
  assert.deepEqual(new Uint8Array((await visible).data as ArrayBuffer), Uint8Array.of(5));
  assert.equal(f.requests.filter(u => u === selected).length, 1);
  assert.equal(f.adapter.approaching(f.transform(selected).url, 16), false);
});

test("return previews reuse recent coarse bytes, respect HTTP storage directives and expire at the earlier deadline", async t => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const at = center(12, 900, 1200), path = "12/900/1200", url = tile(path);
  let headers = { "cache-control": "max-age=2" };
  const f = transport(t, u => u === manifest ? tileJSON() : body(21, headers));
  await f.read(manifest);
  const workerCopy = (await f.read(url)).data as ArrayBuffer;
  structuredClone(workerCopy, { transfer: [workerCopy] });
  now += 1999;
  assert.deepEqual(returnPreview(f, at), [{ path, byte: 21 }]);
  now++;
  assert.deepEqual(returnPreview(f, at), []);
  headers = { "cache-control": "max-age=3600" }; await f.read(url);
  now += 90_000; assert.deepEqual(returnPreview(f, at), []);
  for (const directive of ["no-store", "no-cache", "max-age=0"]) {
    headers = { "cache-control": directive }; await f.read(url);
    assert.deepEqual(returnPreview(f, at), []);
  }
  assert.deepEqual(f.requests, [manifest, url, url, url, url, url], "returning never downloads a missing departure tile");
});

test("the ten-parent limit evicts the oldest return preview and rejects a single coarse body over 384 KiB", async t => {
  const row = 1670, start = 1300;
  const f = transport(t, u => u === manifest ? tileJSON() : u === tile("12/3100/1670")
    ? new Response(new Uint8Array(384 * 1024 + 1)) : body(22));
  await f.read(manifest);
  for (let i = 0; i < 11; i++) await f.read(tile("12/" + (start + i * 10) + "/" + row));
  assert.deepEqual(returnPreview(f, center(12, start, row)), []);
  assert.deepEqual(returnPreview(f, center(12, start + 10, row)), [{ path: "12/1310/1670", byte: 22 }]);
  await f.read(tile("12/3100/1670"));
  assert.deepEqual(returnPreview(f, center(12, 3100, row)), []);
});

test("a landing response beyond the five MiB warm budget is fetched again for the native view", async t => {
  const at = center(14, 9400, 7000), url = tile("14/9400/7000");
  const excess = new Uint8Array(5 * 1024 * 1024 + 1);
  const f = transport(t, u => u === manifest ? tileJSON() : new Response(excess));
  await f.read(manifest);
  const finish = prepareFlightTiles(f.map, at, 13, 17);
  assert.ok(finish);
  await tick();
  await f.read(url);
  assert.equal(f.requests.filter(u => u === url).length, 2);
  finish();
});

test("a no-store z14 response drops any previous street fallback and cannot be reused as warm landing data", async t => {
  const at = center(14, 7900, 6900), url = tile("14/7900/6900");
  let store = true;
  const f = transport(t, u => u === manifest ? tileJSON() : body(store ? 1 : 2, { "cache-control": store ? "max-age=60" : "no-store" }));
  await f.read(manifest); await f.read(url);
  assert.equal(new Uint8Array(nativeStreetTiles(f.map, ...at)[0]!.bytes)[0], 1);
  store = false;
  const finish = prepareFlightTiles(f.map, at, 13, 17);
  assert.ok(finish);
  await tick();
  const before = f.requests.length;
  const shown = await f.read(url);
  assert.deepEqual(new Uint8Array(shown.data as ArrayBuffer), Uint8Array.of(2), "the live viewer can consume the response");
  assert.deepEqual(nativeStreetTiles(f.map, ...at), []);
  assert.equal(f.requests.length, before + 1, "the live viewer cannot be served from a retained no-store body");
  finish();
});

test("a late response from the previous TileJSON revision cannot evict current native street geometry", async t => {
  const at = center(14, 9600, 7200), path = "14/9600/7200";
  const late = Promise.withResolvers<Response>();
  let revision = "old";
  const f = transport(t, u => u === manifest ? tileJSON(revision) : u === tile(path, "old") ? late.promise : body(2));
  await f.read(manifest);
  const previous = f.read(tile(path, "old")).catch(() => undefined);
  revision = "new";
  await f.read(manifest); await f.read(tile(path, "new"));
  assert.equal(new Uint8Array(nativeStreetTiles(f.map, ...at)[0]!.bytes)[0], 2);
  late.resolve(body(1)); await previous;
  assert.equal(new Uint8Array(nativeStreetTiles(f.map, ...at)[0]!.bytes)[0], 2);
});

test("remaining HTTP freshness is shared by the street window and warm flight bytes, with no real-time waits", async t => {
  let now = 10_000;
  const epoch = Date.UTC(2030, 0, 1), at = center(14, 8200, 7600), url = tile("14/8200/7600");
  t.mock.method(performance, "now", () => now);
  t.mock.method(Date, "now", () => epoch + now);
  let headers: HeadersInit = {}, delivered = 0;
  const f = transport(t, u => u === manifest ? tileJSON() : body(++delivered, headers));
  await f.read(manifest);
  for (const ttl of [2000, 3000]) {
    headers = ttl === 2000 ? { "cache-control": 'public, max-age="10"', age: "8" }
      : { expires: new Date(epoch + now + ttl).toUTCString() };
    const finish = prepareFlightTiles(f.map, at, 13, 17);
    assert.ok(finish);
    await tick();
    const first = delivered;
    now += ttl - 1;
    assert.equal(new Uint8Array(nativeStreetTiles(f.map, ...at)[0]!.bytes)[0], first);
    assert.equal(new Uint8Array((await f.read(url)).data as ArrayBuffer)[0], first);
    assert.equal(delivered, first);
    now++;
    assert.deepEqual(nativeStreetTiles(f.map, ...at), []);
    assert.equal(new Uint8Array((await f.read(url)).data as ArrayBuffer)[0], first + 1);
    finish();
  }
});

test("out-of-order TileJSON completions cannot switch landing requests back to an older revision", async t => {
  const at = center(14, 9800, 7300), path = "14/9800/7300";
  const late = Promise.withResolvers<Response>();
  let manifests = 0;
  const f = transport(t, u => u === manifest ? (++manifests === 1 ? late.promise : tileJSON("new")) : body());
  const previous = f.read(manifest).catch(() => undefined);
  await f.read(manifest);
  late.resolve(tileJSON("old")); await previous;
  const finish = prepareFlightTiles(f.map, at, 13, 17);
  assert.ok(finish);
  await tick();
  assert.deepEqual(f.requests.filter(u => u !== manifest), [tile(path, "new")]);
  finish();
});

test("larger regional parents share the existing memory budget and still respect a per-item cap", async t => {
  const f = transport(t, url => url === manifest ? tileJSON() :
    new Response(new Uint8Array(512 * 1024 + (url === tile("5/27/13") ? 1 : 0))));
  await f.read(manifest);
  for (let i = 0; i < 8; i++) await f.read(tile("5/" + (i+4) + "/13"));
  assert.deepEqual(returnPreview(f, center(5,4,13)),[]);
  assert.deepEqual(returnPreview(f, center(5,5,13)),[{path:"5/5/13",byte:0}]);
  await f.read(tile("5/27/13"));
  assert.deepEqual(returnPreview(f, center(5,27,13)),[]);
});

test("dropping offline keeps only the leased departure images without downloading landing data", async t => {
  let connected = true, now = 1000;
  t.mock.method(performance, "now", () => now);
  const f = transport(t, u => u === manifest ? tileJSON() : body(14, { "cache-control": "max-age=5" }), () => connected);
  const paths = ["7/107/52", "10/857/418", "12/3430/1673"];
  await f.read(manifest);
  for (const path of paths) await f.read(tile(path));
  connected = false;
  const point: Coordinates = [121.501,31.236];
  assert.deepEqual(returnPreview(f, point), paths.map(path => ({path, byte:14})));
  assert.equal(prepareFlightTiles(f.map, point, 1.9, 15.4), undefined);
  now += 5000;
  assert.deepEqual(returnPreview(f, point), []);
  assert.deepEqual(f.requests, [manifest, ...paths.map(path => tile(path))]);
});
