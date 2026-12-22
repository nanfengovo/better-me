import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { AddProtocolAction } from "maplibre-gl";
import {
  createMapTileCacheMiddleware,
  createMapTileCacheStore,
  isAllowedMapCacheUrl,
} from "../server/map-tile-cache.ts";
import { createRuntimeGateway } from "../server/runtime-gateway.ts";
import { DEFAULT_ATLAS_BASEMAP } from "../src/components/atlas/prototypes/basemaps.ts";
import {
  createBrowserMapTileCache,
  installCachedMapAssetProtocol,
} from "../src/components/atlas/prototypes/maplibre/map-tile-cache.ts";
import { installOpenFreeMapRequests } from "../src/components/atlas/prototypes/maplibre/openfreemap-requests.ts";
import { readVectorStyle } from "../src/components/atlas/prototypes/maplibre/vector-style.ts";

function createMemoryCacheStorage(): CacheStorage {
  const buckets = new Map<string, Map<string, Response>>();
  const keyOf = (input: RequestInfo | URL) =>
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return {
    async open(name: string) {
      let bucket = buckets.get(name);
      if (!bucket) {
        bucket = new Map();
        buckets.set(name, bucket);
      }
      const cache: Cache = {
        async match(request: RequestInfo | URL) {
          const hit = bucket!.get(keyOf(request));
          return hit ? hit.clone() : undefined;
        },
        async put(request: RequestInfo | URL, response: Response) {
          bucket!.set(keyOf(request), response.clone());
        },
        async delete(request: RequestInfo | URL) {
          return bucket!.delete(keyOf(request));
        },
        async keys() {
          return [...bucket!.keys()].map((url) => new Request(url));
        },
        async add() {},
        async addAll() {},
        async matchAll() { return []; },
      };
      return cache;
    },
    async has(name: string) { return buckets.has(name); },
    async delete(name: string) { return buckets.delete(name); },
    async keys() { return [...buckets.keys()]; },
    async match() { return undefined; },
  };
}

test("server map tile cache enforces strict public map allowlist and rejects SSRF targets", () => {
  assert.equal(isAllowedMapCacheUrl("https://tiles.openfreemap.org/planet"), true);
  assert.equal(isAllowedMapCacheUrl("https://tiles.openfreemap.org/styles/positron"), true);
  assert.equal(isAllowedMapCacheUrl("https://tiles.openfreemap.org/planet/20261214_190122_pt/14/13720/6694.pbf"), true);
  assert.equal(isAllowedMapCacheUrl("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/10/418/857"), true);
  assert.equal(isAllowedMapCacheUrl("https://s3.amazonaws.com/elevation-tiles-prod/terrarium/8/214/104.png"), true);
  assert.equal(isAllowedMapCacheUrl("https://tile.openstreetmap.org/12/3430/1673.png"), true);

  for (const unsafe of [
    "http://tiles.openfreemap.org/planet",
    "https://127.0.0.1/planet",
    "https://user:pass@tiles.openfreemap.org/planet",
    "https://tiles.openfreemap.org/planet?token=secret",
    "https://tiles.openfreemap.org/styles/../../etc/passwd",
    "https://evil.example.com/1/2/3.pbf",
  ]) {
    assert.equal(isAllowedMapCacheUrl(unsafe), false, `expected disallowed URL: ${unsafe}`);
  }
});

test("server map tile cache persists tiles on disk across restarts, coalesces in-flight fetches, and serves stale on upstream failure", async (t: TestContext) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-map-cache-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const tileUrl = "https://tiles.openfreemap.org/planet/20261214_190122_pt/14/13720/6694.pbf";
  let upstreamCalls = 0;
  let upstreamShouldFail = false;

  const mockFetch: typeof fetch = async () => {
    upstreamCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (upstreamShouldFail) return new Response(null, { status: 503 });
    return new Response(Uint8Array.of(9, 8, 7, 6), {
      status: 200,
      headers: { "content-type": "application/x-protobuf", "cache-control": "public, max-age=3600", etag: '"tile-v1"' },
    });
  };

  const store1 = createMapTileCacheStore({ directory: dir, getFetch: async () => mockFetch });
  const [a, b] = await Promise.all([store1.resolve(tileUrl), store1.resolve(tileUrl)]);
  assert.equal(upstreamCalls, 1, "concurrent misses coalesce into one upstream request");
  assert.equal(a?.cacheState, "MISS");
  assert.equal(b?.cacheState, "MISS");
  assert.deepEqual([...a!.body], [9, 8, 7, 6]);

  // Reopen a brand-new store pointing at the same disk directory -> instant HIT with 0 upstream calls.
  const store2 = createMapTileCacheStore({ directory: dir, getFetch: async () => mockFetch });
  const hit = await store2.resolve(tileUrl);
  assert.equal(hit?.cacheState, "HIT");
  assert.equal(upstreamCalls, 1);
  assert.deepEqual([...hit!.body], [9, 8, 7, 6]);

  // Forced refresh during upstream 503 falls back cleanly to cached STALE bytes.
  upstreamShouldFail = true;
  const stale = await store2.resolve(tileUrl, { bypassFresh: true });
  assert.equal(stale?.cacheState, "STALE");
  assert.equal(upstreamCalls, 2);
  assert.deepEqual([...stale!.body], [9, 8, 7, 6]);
});

test("browser persistent map cache accelerates style, OpenFreeMap tiles, and raster assets across map rebuilds with stale-if-error recovery", async () => {
  assert.equal(DEFAULT_ATLAS_BASEMAP.type, "vector-style");
  const vectorBasemap = DEFAULT_ATLAS_BASEMAP;
  const cacheStorage = createMemoryCacheStorage();
  const manifestUrl = "https://tiles.openfreemap.org/planet";
  const tileUrl = "https://tiles.openfreemap.org/planet/20261214_190122_pt/14/13720/6694.pbf";
  const satUrl = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/10/418/857";
  let currentNow = 1_700_000_000_000;
  let failUpstream = false;
  const calls: string[] = [];

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (failUpstream) throw new TypeError("offline");
    if (url === vectorBasemap.styleUrl) {
      return Response.json({
        version: 8,
        sources: { openmaptiles: { type: "vector", url: manifestUrl } },
        layers: [{ id: "water", type: "fill", source: "openmaptiles", "source-layer": "water" }],
      }, { headers: { "cache-control": "public, max-age=3600" } });
    }
    if (url === manifestUrl) {
      return Response.json({ tiles: ["https://tiles.openfreemap.org/planet/20261214_190122_pt/{z}/{x}/{y}.pbf"] });
    }
    if (url === tileUrl) {
      return new Response(Uint8Array.of(1, 2, 3, 4), { headers: { "cache-control": "public, max-age=3600" } });
    }
    if (url === satUrl) {
      return new Response(Uint8Array.of(5, 6, 7), { headers: { "content-type": "image/jpeg" } });
    }
    return new Response(null, { status: 404 });
  };

  const browserCache = createBrowserMapTileCache({
    cacheStorage,
    fetcher: mockFetch,
    useLocalProxy: false,
    now: () => currentNow,
  });

  // 1. Style JSON is cached across reloads.
  const style1 = await readVectorStyle(vectorBasemap, false, new AbortController().signal, browserCache);
  assert.equal(style1.layers.length, 1);
  assert.equal(calls.length, 1);
  const style2 = await readVectorStyle(vectorBasemap, false, new AbortController().signal, browserCache);
  assert.equal(style2.layers.length, 1);
  assert.equal(calls.length, 1, "second style load hits persistent cache with zero network requests");

  // 2. OpenFreeMap manifest + vector tile survive full map disposal and rebuild.
  const mountOpenFreeMap = () => {
    const mapAbort = new AbortController();
    const handlers = new Map<string, AddProtocolAction>();
    const adapter = installOpenFreeMapRequests(vectorBasemap, mapAbort.signal, {
      addProtocol: (name, fn) => handlers.set(name, fn),
      removeProtocol: (name) => handlers.delete(name),
    }, { fetcher: mockFetch, persistentCache: browserCache, delayMs: 1 })!;
    const load = [...handlers.values()][0]!;
    return { mapAbort, adapter, load };
  };

  const m1 = mountOpenFreeMap();
  await m1.load(m1.adapter.transform(manifestUrl, "Source")!, new AbortController());
  const t1 = await m1.load(m1.adapter.transform(tileUrl, "Tile")!, new AbortController());
  assert.deepEqual([...new Uint8Array(t1.data as ArrayBuffer)], [1, 2, 3, 4]);
  m1.mapAbort.abort();
  const callsAfterWarm = calls.length;

  // Rebuild a fresh map -> manifest & tile hit persistent Cache API with zero network calls.
  const m2 = mountOpenFreeMap();
  await m2.load(m2.adapter.transform(manifestUrl, "Source")!, new AbortController());
  const t2 = await m2.load(m2.adapter.transform(tileUrl, "Tile")!, new AbortController());
  assert.deepEqual([...new Uint8Array(t2.data as ArrayBuffer)], [1, 2, 3, 4]);
  assert.equal(calls.length, callsAfterWarm, "rebuilt map serves manifest and tile from persistent cache");

  // Advance clock past soft freshness (15 days) and simulate offline -> stale-if-error still serves tile cleanly!
  currentNow += 15 * 24 * 60 * 60 * 1000;
  failUpstream = true;
  const staleTile = await m2.load(m2.adapter.transform(tileUrl, "Tile")!, new AbortController());
  assert.deepEqual([...new Uint8Array(staleTile.data as ArrayBuffer)], [1, 2, 3, 4]);
  m2.mapAbort.abort();

  // 3. Cached asset protocol caches satellite imagery and rejects non-allowlisted URLs.
  failUpstream = false;
  const assetAbort = new AbortController();
  const assetHandlers = new Map<string, AddProtocolAction>();
  const assets = installCachedMapAssetProtocol(assetAbort.signal, {
    addProtocol: (name, fn) => assetHandlers.set(name, fn),
    removeProtocol: (name) => assetHandlers.delete(name),
  }, { cache: browserCache })!;
  assert.equal(assets.transform("https://untrusted.example/tile.png", "Tile"), undefined);
  const satReq = assets.transform(satUrl, "Tile")!;
  assert.ok(satReq);
  const assetLoad = [...assetHandlers.values()][0]!;
  const beforeSat = calls.length;
  const sat1 = await assetLoad(satReq, new AbortController());
  assert.deepEqual([...new Uint8Array(sat1.data as ArrayBuffer)], [5, 6, 7]);
  assert.equal(calls.length, beforeSat + 1);
  const sat2 = await assetLoad(satReq, new AbortController());
  assert.deepEqual([...new Uint8Array(sat2.data as ArrayBuffer)], [5, 6, 7]);
  assert.equal(calls.length, beforeSat + 1, "second satellite tile read hits persistent cache");
  assetAbort.abort();
});

test("HTTP map cache middleware and runtime gateway enforce auth, allowlist, and ETag 304 caching", async (t: TestContext) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-map-http-"));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-map-gw-root-"));
  await fs.writeFile(path.join(root, "index.html"), "<html></html>");
  const listen = async (server: Server) => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  };
  const close = (server: Server) => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((err) => (err ? reject(err) : resolve()));
  });

  const tileUrl = "https://tiles.openfreemap.org/planet/20261214_190122_pt/14/13720/6694.pbf";
  let upstreamCalls = 0;
  const middleware = createMapTileCacheMiddleware({
    directory: dir,
    skipTrustCheck: true,
    getFetch: async () => async () => {
      upstreamCalls += 1;
      return new Response(Uint8Array.of(42, 43, 44), {
        status: 200,
        headers: {
          "content-type": "application/x-protobuf",
          "cache-control": "public, max-age=3600",
          etag: '"v1-etag"',
        },
      });
    },
  });
  const mwServer = createServer((req, res) => {
    void middleware(req, res, () => {
      res.writeHead(404);
      res.end();
    });
  });
  const mwOrigin = await listen(mwServer);

  const origins: string[] = [];
  const dockerGateway = createRuntimeGateway({
    mode: "docker",
    root,
    origins,
    agentEndpoint: "http://127.0.0.1:1",
    jobEndpoint: "http://127.0.0.1:1",
    agentToken: "a".repeat(43),
    jobToken: "j".repeat(43),
    mapCacheDir: dir,
    health: async () => true,
  });
  const desktopOrigins: string[] = [];
  const desktopGateway = createRuntimeGateway({
    mode: "desktop",
    root,
    origins: desktopOrigins,
    agentEndpoint: "http://127.0.0.1:1",
    jobEndpoint: "http://127.0.0.1:1",
    agentToken: "a".repeat(43),
    jobToken: "j".repeat(43),
    mapCacheDir: dir,
    health: async () => true,
  });
  const dockerOrigin = await listen(dockerGateway);
  const desktopOrigin = await listen(desktopGateway);
  origins.push(dockerOrigin);
  desktopOrigins.push(desktopOrigin);

  t.after(async () => {
    await close(mwServer);
    await close(dockerGateway);
    await close(desktopGateway);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const get = (base: string, pathname: string, headers: Record<string, string> = {}, method = "GET") =>
    new Promise<{ status: number | undefined; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
      const req = httpRequest(base + pathname, { method, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end();
    });

  // 1. Middleware MISS -> HIT -> 304 ETag -> 400 SSRF -> 405 POST
  const r1 = await get(mwOrigin, `/api/map-cache?url=${encodeURIComponent(tileUrl)}`);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers["x-betterme-map-cache"], "MISS");
  assert.deepEqual([...r1.body], [42, 43, 44]);
  assert.equal(upstreamCalls, 1);

  const r2 = await get(mwOrigin, `/api/map-cache?url=${encodeURIComponent(tileUrl)}`);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers["x-betterme-map-cache"], "HIT");
  assert.equal(upstreamCalls, 1);

  const r3 = await get(mwOrigin, `/api/map-cache?url=${encodeURIComponent(tileUrl)}`, { "If-None-Match": '"v1-etag"' });
  assert.equal(r3.status, 304);
  assert.equal(r3.headers["x-betterme-map-cache"], "HIT");

  const rSsrf = await get(mwOrigin, `/api/map-cache?url=${encodeURIComponent("http://127.0.0.1/secret")}`);
  assert.equal(rSsrf.status, 400);

  const rPost = await get(mwOrigin, `/api/map-cache?url=${encodeURIComponent(tileUrl)}`, {}, "POST");
  assert.equal(rPost.status, 405);

  // 2. Runtime gateway enforces 401 in docker/session mode and serves cached disk HIT + 400 SSRF in desktop mode.
  const dockerUnauth = await get(dockerOrigin, `/api/map-cache?url=${encodeURIComponent(tileUrl)}`, { Host: new URL(dockerOrigin).host });
  assert.equal(dockerUnauth.status, 401);

  const desktopHit = await get(desktopOrigin, `/api/map-cache?url=${encodeURIComponent(tileUrl)}`, { Host: new URL(desktopOrigin).host });
  assert.equal(desktopHit.status, 200);
  assert.equal(desktopHit.headers["x-betterme-map-cache"], "HIT");
  assert.deepEqual([...desktopHit.body], [42, 43, 44]);

  const desktopSsrf = await get(desktopOrigin, `/api/map-cache?url=${encodeURIComponent("https://evil.invalid/1/2/3.pbf")}`, { Host: new URL(desktopOrigin).host });
  assert.equal(desktopSsrf.status, 400);
});
