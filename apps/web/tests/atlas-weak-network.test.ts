import assert from "node:assert/strict";
import test from "node:test";
import type { AddProtocolAction, RequestParameters } from "maplibre-gl";
import { DEFAULT_ATLAS_BASEMAP } from "../src/components/atlas/prototypes/basemaps.ts";
import { installOpenFreeMapRequests } from "../src/components/atlas/prototypes/maplibre/openfreemap-requests.ts";
import { createStreetTileFailures } from "../src/components/atlas/prototypes/maplibre/street-tile-failures.ts";

const manifest = "https://tiles.openfreemap.org/planet";
const tile = manifest + "/20261214_190122_pt/14/13720/6694.pbf";
const provider = DEFAULT_ATLAS_BASEMAP;
const registry = () => {
  const handlers = new Map<string, AddProtocolAction>();
  return {
    handlers,
    addProtocol: (name: string, load: AddProtocolAction) => { handlers.set(name, load); },
    removeProtocol: (name: string) => { handlers.delete(name); },
  };
};
type Options = NonNullable<Parameters<typeof installOpenFreeMapRequests>[3]>;
function fixture(options: Options) {
  const map = new AbortController(), protocols = registry();
  const { transform, retryPending } = installOpenFreeMapRequests(provider, map.signal, protocols, { delayMs: 1, ...options })!;
  const load = [...protocols.handlers.values()][0]!;
  return { map, protocols, transform, retryPending, load: (url: string, type: string, owner = new AbortController(), params: Partial<RequestParameters> = {}) =>
    load({ ...transform(url, type)!, ...params }, owner) };
}

test("only the selected public provider's own manifest and street tiles use recovery", () => {
  const other = registry(), controller = new AbortController();
  assert.equal(installOpenFreeMapRequests(null, controller.signal, other), undefined);
  assert.equal(installOpenFreeMapRequests({ ...provider, type: "vector-style", styleUrl: "https://private.invalid/style" }, controller.signal, other), undefined);
  assert.equal(other.handlers.size, 0);
  const f = fixture({});
  assert.equal(f.transform(manifest, "Tile"), undefined);
  assert.equal(f.transform(tile, "Source"), undefined);
  assert.equal(f.transform(tile.replace("tiles.openfreemap.org", "tiles.openfreemap.org.other.invalid"), "Tile"), undefined);
  assert.equal(f.transform("https://tile.openstreetmap.org/4/2/1.png", "Tile"), undefined);
  assert.ok(f.transform(tile, "Tile"));
  f.map.abort();
  assert.equal(f.protocols.handlers.size, 0);
});

test("a closed first TileJSON request recovers from the same HTTPS URL and retains provider cache information", async () => {
  const calls: string[] = [];
  const f = fixture({ fetcher: async (url, init) => {
    calls.push(String(url));
    assert.equal(init?.credentials, "omit");
    if (calls.length === 1) throw new TypeError("connection closed");
    return Response.json({ tiles: [tile] }, { headers: { "cache-control": "max-age=60", etag: "v1" } });
  } });
  const result = await f.load(manifest, "Source");
  assert.deepEqual(result.data, { tiles: [tile] });
  assert.deepEqual(calls, [manifest, manifest]);
  assert.equal(result.etag, "v1");
  assert.equal(result.cacheControl, "max-age=60");
  f.map.abort();
});

test("a stalled tile body reaches its deadline and recovers without replacing healthy neighbors", async () => {
  const calls: string[] = [];
  let timeouts = 0;
  const neighbor = tile.replace("6694.pbf", "6693.pbf");
  const f = fixture({ deadlineMs: 18, fetcher: async (url, init) => {
    calls.push(String(url));
    if (url === tile && calls.filter(item => item === tile).length === 1) {
      return new Response(new ReadableStream({ start(stream) {
        init!.signal!.addEventListener("abort", () => { timeouts++; stream.error(init!.signal!.reason); }, { once: true });
      } }));
    }
    return new Response(Uint8Array.of(4, 2));
  } });
  const keepAlive = setTimeout(() => {}, 500);
  try {
    const [retried, healthy] = await Promise.all([f.load(tile, "Tile"), f.load(neighbor, "Tile")]);
    assert.deepEqual(new Uint8Array(retried.data as ArrayBuffer), Uint8Array.of(4, 2));
    assert.deepEqual(healthy.data, retried.data);
    assert.deepEqual(calls, [tile, neighbor, tile]);
    assert.equal(timeouts, 1);
  } finally { clearTimeout(keepAlive); f.map.abort(); }
});

test("permission, coverage and rate responses are terminal and offline failures do not schedule work", async () => {
  for (const status of [401, 403, 404, 429, 503]) {
    let calls = 0;
    const f = fixture({ fetcher: async () => { calls++; return new Response(null, { status,
      headers: status === 503 ? { "retry-after": "120" } : undefined }); } });
    await assert.rejects(f.load(tile, "Tile"), new RegExp(String(status)));
    assert.equal(calls, 1);
    f.map.abort();
  }
  let calls = 0;
  const f = fixture({ online: () => false, fetcher: async () => { calls++; throw new TypeError("offline"); } });
  await assert.rejects(f.load(tile, "Tile"), /offline/);
  assert.equal(calls, 1);
  f.map.abort();
});

test("an outage admits at most four concurrent retries, with one repeat per request", async () => {
  const counts = new Map<string, number>();
  const f = fixture({ fetcher: async url => {
    counts.set(String(url), (counts.get(String(url)) ?? 0) + 1);
    return new Response(null, { status: 502 });
  } });
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => f.load(tile.replace("6694.pbf", i + ".pbf"), "Tile")));
  assert.ok(results.every(result => result.status === "rejected"));
  assert.deepEqual([...counts.values()].sort(), [1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2]);
  f.map.abort();
});

test("cancelled cameras and disposed maps cannot replay a failure or deliver a late success", async () => {
  for (const target of ["camera", "map"]) {
    const owner = new AbortController();
    let release!: (value: Response) => void;
    let calls = 0;
    const f = fixture({ fetcher: () => { calls++; return new Promise(resolve => { release = resolve; }); } });
    const work = f.load(tile, "Tile", owner);
    (target === "camera" ? owner : f.map).abort();
    release(new Response(Uint8Array.of(1)));
    await assert.rejects(work, { name: "AbortError" });
    assert.equal(calls, 1);
    f.map.abort();
  }
  const owner = new AbortController();
  let calls = 0;
  const f = fixture({ delayMs: 100, fetcher: async () => { calls++; throw new TypeError("reset"); } });
  const work = f.load(tile, "Tile", owner);
  await new Promise(resolve => setTimeout(resolve, 1));
  owner.abort();
  await assert.rejects(work, { name: "AbortError" });
  assert.equal(calls, 1);
  f.map.abort();
});

test("a visible partial area retains good tiles, refreshes just missing coordinates and expires prior views", () => {
  const good = { canonical: { x: 1, y: 1, z: 2 } }, bad = { canonical: { x: 2, y: 1, z: 2 } };
  let visible = [good, bad];
  const refreshes: unknown[] = [];
  const map = { getMaxZoom: () => 22, getSource: () => ({ type: "vector", maxzoom: 14, tileSize: 512 }),
    coveringTiles: () => visible, refreshTiles: (id: string, ids: unknown) => refreshes.push([id, ids]) };
  const tracker = createStreetTileFailures(map as unknown as Parameters<typeof createStreetTileFailures>[0]);
  const source = "basemap:openmaptiles";
  tracker.track(source, { tileID: good }, false);
  tracker.track(source, { tileID: bad }, true);
  assert.ok(tracker.active && tracker.hasVisibleContent());
  tracker.retryVisible();
  tracker.retryVisible();
  assert.deepEqual(refreshes, [[source, [bad.canonical]]]);
  visible = [bad];
  assert.equal(tracker.hasVisibleContent(), false);
  visible = [good];
  tracker.retryVisible();
  assert.equal(tracker.active, false);
  assert.equal(refreshes.length, 1);
});


test("manual retry expedites one stalled request, and double clicks reuse its retry allowance", async () => {
  let calls = 0;
  const f = fixture({ fetcher: async (_url, init) => {
    if (++calls === 1) return new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
    });
    return new Response(Uint8Array.of(7));
  } });
  const work = f.load(tile, "Tile");
  f.retryPending();
  f.retryPending();
  assert.deepEqual(new Uint8Array((await work).data as ArrayBuffer), Uint8Array.of(7));
  assert.equal(calls, 2);
  f.map.abort();
});

test("invalid TileJSON reports unavailable data without issuing a tile request", async () => {
  let calls = 0;
  const f = fixture({ fetcher: async () => { calls++; return Response.json({ tiles: [] }); } });
  await assert.rejects(f.load(manifest, "Source"), /no tile templates/);
  assert.equal(calls, 1);
  f.map.abort();
});


test("a missing PBF is reported to the view, while a successful empty tile stays valid", async () => {
  const missing = fixture({ fetcher: async () => new Response(null, { status: 404 }) });
  await assert.rejects(missing.load(tile, "Tile"), error => {
    const resource = error as Error & { status?: number; httpStatus?: number };
    return resource.httpStatus === 404 && resource.status !== 404;
  });
  missing.map.abort();
  const empty = fixture({ fetcher: async () => new Response(null, { status: 204 }) });
  assert.equal(((await empty.load(tile, "Tile")).data as ArrayBuffer).byteLength, 0);
  empty.map.abort();
});

test("overzoomed children share a single transfer but retain independent buffers and cancellation", async () => {
  const cancelled = new AbortController();
  let calls = 0;
  const f = fixture({ fetcher: async () => ++calls === 1
    ? new Response(null, { status: 503 })
    : new Response(Uint8Array.of(4, 2)) });
  const a = f.load(tile, "Tile", cancelled);
  const b = f.load(tile, "Tile");
  const c = f.load(tile, "Tile");
  cancelled.abort();
  await assert.rejects(a, { name: "AbortError" });
  const [one, two] = await Promise.all([b, c]);
  assert.equal(calls, 2);
  assert.notEqual(one.data, two.data);
  structuredClone(one.data, { transfer: [one.data as ArrayBuffer] });
  assert.deepEqual(new Uint8Array(two.data as ArrayBuffer), Uint8Array.of(4, 2));
  f.map.abort();
});


const template = tile.replace(/14\/13720\/6694\.pbf$/, "{z}/{x}/{y}.pbf");

test("returning to an already downloaded street tile reuses the district bytes with just their remaining HTTP freshness", async t => {
  let now = 1000, tiles = 0;
  t.mock.method(performance, "now", () => now);
  const f = fixture({ fetcher: async url => url === manifest ? Response.json({ tiles: [template] }) :
    new Response(Uint8Array.of(++tiles), { headers: { "cache-control": "public, max-age=10", age: "6", etag: "street" } }) });
  await f.load(manifest, "Source");
  const first = (await f.load(tile, "Tile")).data as ArrayBuffer;
  structuredClone(first, { transfer: [first] });
  now += 2100;
  for (let i = 0; i < 5; i++) {
    const again = await f.load(tile, "Tile");
    assert.deepEqual(new Uint8Array(again.data as ArrayBuffer), Uint8Array.of(1));
    assert.equal(again.etag, "street");
    assert.match(again.cacheControl!, /max-age=1$/);
    structuredClone(again.data, { transfer: [again.data as ArrayBuffer] });
  }
  assert.equal(tiles, 1);
  const cancelled = new AbortController();
  const waiting = f.load(tile, "Tile", cancelled);
  cancelled.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  now += 1900;
  assert.deepEqual(new Uint8Array((await f.load(tile, "Tile")).data as ArrayBuffer), Uint8Array.of(2));
  const last = f.load(tile, "Tile");
  f.map.abort();
  await assert.rejects(last, { name: "AbortError" });
});

test("completed street lookups distinguish the exact URL, dataset revision and explicit revalidation", async () => {
  let current = template, tiles = 0, policy = "max-age=60";
  const f = fixture({ fetcher: async url => url === manifest ? Response.json({ tiles: [current] }) :
    new Response(Uint8Array.of(++tiles), { headers: { "cache-control": policy } }) });
  const read = async (url: string, cache?: RequestCache) =>
    new Uint8Array((await f.load(url, "Tile", undefined, { cache })).data as ArrayBuffer)[0];
  await f.load(manifest, "Source");
  assert.equal(await read(tile), 1);
  assert.equal(await read(tile + "?v=other"), 2);
  assert.equal(await read(tile + "?v=other"), 2);
  assert.equal(await read(tile), 3);
  policy = "no-store";
  assert.equal(await read(tile, "reload"), 4);
  assert.equal(await read(tile), 5);
  policy = "max-age=60";
  current = template.replace("20261214_190122_pt", "new-data");
  await f.load(manifest, "Source");
  const next = tile.replace("20261214_190122_pt", "new-data");
  assert.equal(await read(next), 6);
  assert.equal(await read(tile), 7);
  assert.equal(await read(next), 6);
  f.map.abort();
});

test("live PBF replay requires explicit freshness and a matching representation", async () => {
  for (const headers of [{}, { "cache-control": "max-age=30", vary: "*" }, { "cache-control": "no-cache, max-age=60" },
    { "cache-control": "max-age=10", age: "14" },
    { "cache-control": "max-age=20", date: new Date(Date.now() - 60_000).toUTCString() }]) {
    let requests = 0;
    const f = fixture({ fetcher: async url => url === manifest ? Response.json({ tiles: [template] }) :
      new Response(Uint8Array.of(++requests), { headers: headers as HeadersInit }) });
    await f.load(manifest, "Source");
    await f.load(tile, "Tile"); await f.load(tile, "Tile");
    assert.equal(requests, 2);
    f.map.abort();
  }
});
