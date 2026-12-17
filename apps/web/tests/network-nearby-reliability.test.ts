import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearNearbyCompaniesCache, closeNearbyAtlasHandle, discoverNearbyCompanies } from "../server/nearby-companies";
import { createNetworkRuntime, setDefaultNetworkRuntime } from "../server/network-proxy";
import { handleLocalLocationRoute } from "../server/network-geolocate";
import type { GeocoderFetch } from "../server/street-geocoder";

const longitude = 121.1, latitude = 31.1;
const employer = (name: string) => ({
  osm_type: "node", osm_id: 100, category: "office", type: "company", name,
  lon: longitude, lat: latitude,
});
const mockSources = (name?: string): GeocoderFetch => async (url) => {
  if (url.includes("map.json")) return Response.json({ elements: [] });
  if (url.includes("photon.")) return Response.json({ features: [] });
  if (url.includes("/search?")) return Response.json(name ? [employer(name)] : []);
  return Response.json({});
};
const scan = (fetchImpl: GeocoderFetch, bypassCache = true) =>
  discoverNearbyCompanies(longitude, latitude, { fetchImpl, bypassCache });

test("only successful POI responses can report an empty area", async () => {
  const clean = await scan(mockSources());
  assert.equal(clean.ok, true);
  assert.equal(clean.coverage, "complete");
  assert.deepEqual(clean.companies, []);
  for (const fail of [
    async () => new Response("offline", { status: 503 }),
    async () => { throw new TypeError("disconnected"); },
    async () => Response.json({ invalid: true }),
  ]) {
    const unavailable = await scan(fail);
    assert.equal(unavailable.ok, false);
    assert.equal(unavailable.coverage, "unavailable");
    assert.equal(unavailable.cached, false);
    assert.ok(unavailable.failedSources?.includes("nominatim"));
  }
});

test("nearby provider timeout and malformed responses stay distinct even when transport ignores abort", async () => {
  const invalid = await scan(async () => Response.json({ invalid: true }));
  assert.equal(invalid.failure, "format");
  const stalled: GeocoderFetch = () => new Promise(() => {});
  const expired = await discoverNearbyCompanies(longitude, latitude, {
    fetchImpl: stalled, bypassCache: true, timeoutMs: 120,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.failure, "timeout");
  const mixed = await discoverNearbyCompanies(longitude, latitude, {
    fetchImpl: url => url.includes("photon.") ? stalled(url) : mockSources("合成制造有限公司")(url),
    bypassCache: true, timeoutMs: 120,
  });
  assert.equal(mixed.coverage, "partial");
  assert.equal(mixed.companies[0]?.name, "合成制造有限公司");
});

test("partial POI failures retain successful searches, do not claim zero, and permit a fresh retry", async () => {
  const source = mockSources("合成工程有限公司");
  const partial = await scan(async url =>
    url.includes("photon.") || url.includes("map.json") ? Response.json({ invalid: true }) : source(url));
  assert.equal(partial.ok, true);
  assert.equal(partial.coverage, "partial");
  assert.equal(partial.companies[0]?.name, "合成工程有限公司");
  assert.deepEqual(partial.failedSources?.sort(), ["osm", "photon"]);
  const empty = await scan(async url => url.includes("photon.") ? new Response("", { status: 429 }) : mockSources()(url));
  assert.equal(empty.coverage, "partial");
  assert.equal(empty.companies.length, 0);
  const mixed = await scan(async url => {
    if (!url.includes("photon.")) return mockSources()(url);
    if (new URL(url).searchParams.get("q") === "公司") return new Response("", { status: 503 });
    return Response.json({ features: [{
      geometry: { coordinates: [longitude, latitude] }, properties: { name: "合成制造有限公司", osm_id: 300 },
    }] });
  });
  assert.equal(mixed.coverage, "partial");
  assert.equal(mixed.companies[0]?.name, "合成制造有限公司");
});

test("a malformed row cannot erase valid neighbors or turn a broken source into zero hits", async () => {
  const bad = { ...employer("缺坐标有限公司"), lat: null };
  const result = await scan(async url => url.includes("/search?")
    ? Response.json([bad, employer("合成研发有限公司")])
    : mockSources()(url));
  assert.equal(result.coverage, "partial");
  assert.deepEqual(result.failedSources, ["nominatim"]);
  assert.equal(result.companies[0]?.name, "合成研发有限公司");
  const broken = await discoverNearbyCompanies(longitude, latitude, {
    bypassCache: true, amapKey: "synthetic",
    fetchImpl: async url => {
      if (url.includes("map.json")) return Response.json({ elements: [{ type: "node", id: 12 }] });
      if (url.includes("photon.")) return Response.json({ features: [{ geometry: { coordinates: [null, 22] } }] });
      if (url.includes("amap.")) return Response.json({ status: "1", pois: [{}] });
      return Response.json([bad]);
    },
  });
  assert.equal(broken.ok, false);
  assert.equal(broken.failure, "format");
});

test("explicit refresh supersedes both completed and in-flight old scans in the same scope", async () => {
  clearNearbyCompaniesCache();
  await scan(mockSources("原始结果有限公司"));
  const cached = await scan(mockSources(), false);
  assert.equal(cached.cached, true);
  let forwarded = false;
  const fresh = await handleLocalLocationRoute("/api/network/nearby-companies",
    new URLSearchParams({ lon: String(longitude), lat: String(latitude), refresh: "1" }), "GET", {
      nearbyCompanies: async (lon, lat, options) => {
        forwarded = options?.bypassCache === true;
        return discoverNearbyCompanies(lon, lat, { ...options, fetchImpl: mockSources("刷新结果有限公司") });
      },
    });
  assert.equal(forwarded, true);
  assert.equal(fresh?.status, 200);
  assert.equal((await scan(mockSources(), false)).companies[0]?.name, "刷新结果有限公司");
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const old = scan(async url => { await pending; return mockSources("较早结果有限公司")(url); });
  await scan(mockSources("最新结果有限公司"));
  release();
  await old;
  assert.equal((await scan(mockSources(), false)).companies[0]?.name, "最新结果有限公司");
  await scan(mockSources());
  assert.deepEqual((await scan(mockSources(), false)).companies, []);
});

test("cache does not reuse another owner or a nearby but different center or search hint", async () => {
  clearNearbyCompaniesCache();
  const opts = { ownerId: "isolated-owner", streetHints: { city: "甲" }, fetchImpl: mockSources() };
  await discoverNearbyCompanies(longitude, latitude, { ...opts, fetchImpl: mockSources("范围甲有限公司") });
  for (const result of [
    await discoverNearbyCompanies(longitude, latitude, { ...opts, ownerId: "another-owner" }),
    await discoverNearbyCompanies(longitude + 0.0001, latitude, opts),
    await discoverNearbyCompanies(longitude, latitude, { ...opts, radiusMeters: 2420 }),
    await discoverNearbyCompanies(longitude, latitude, { ...opts, streetHints: { city: "乙" } }),
  ]) {
    assert.equal(result.cached, false);
    assert.deepEqual(result.companies, []);
  }
  clearNearbyCompaniesCache();
});

test("public discovery and its cache cannot expose raw SQLite offices or hide a same-name public place", async t => {
  const dir = await mkdtemp(join(tmpdir(), "isolated-nearby-"));
  const previousDir = process.env.BETTERME_JOB_DATA_DIR;
  const previousNative = process.env.BETTERME_DISABLE_MAPKIT_GEO;
  const runtime = createNetworkRuntime({ settingsFile: join(dir, "network.json") });
  t.after(async () => {
    closeNearbyAtlasHandle();
    clearNearbyCompaniesCache();
    if (previousDir === undefined) delete process.env.BETTERME_JOB_DATA_DIR;
    else process.env.BETTERME_JOB_DATA_DIR = previousDir;
    if (previousNative === undefined) delete process.env.BETTERME_DISABLE_MAPKIT_GEO;
    else process.env.BETTERME_DISABLE_MAPKIT_GEO = previousNative;
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  });
  process.env.BETTERME_JOB_DATA_DIR = dir;
  process.env.BETTERME_DISABLE_MAPKIT_GEO = "1";
  const publicName = "合成公开研发有限公司";
  t.mock.method(runtime, "getFetch", async () => mockSources(publicName));
  setDefaultNetworkRuntime(runtime);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dir, "jobs.sqlite"));
  try {
    db.exec(`
      CREATE TABLE companies (id TEXT, document TEXT);
      CREATE TABLE locations (id TEXT, latitude REAL, longitude REAL, document TEXT);
      CREATE TABLE jobs (id TEXT, company_id TEXT, owner_id TEXT, document TEXT);
      CREATE TABLE job_locations (job_id TEXT, location_id TEXT);
    `);
    for (const name of [publicName, "历史撤销私有有限公司"]) {
      db.prepare("INSERT INTO companies VALUES (?, ?)").run(name, JSON.stringify({ names: [name] }));
      db.prepare("INSERT INTO jobs VALUES (?, ?, 'isolated', '{}')").run(name, name);
      db.prepare("INSERT INTO job_locations VALUES (?, ?)").run(name, name);
      db.prepare("INSERT INTO locations VALUES (?, ?, ?, ?)").run(name, latitude, longitude,
        JSON.stringify({ kind: "office", precision: "address", streetAddress: "旧地址", officeResolution: { decisionId: "revoked" } }));
    }
  } finally {
    db.close();
  }
  const query = () => discoverNearbyCompanies(longitude, latitude, { ownerId: "isolated", amapKey: "" });
  const first = await query();
  const cached = await query();
  assert.equal(cached.cached, true);
  for (const response of [first, cached]) {
    assert.deepEqual(response.companies.map(item => [item.name, item.sourceTag]), [[publicName, "osm-map"]]);
  }
});
