import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { haversineKm, quantizeOriginGrid100m, wgs84ToGcj02 } from "@better-me/opportunities";
import { resolveCommuteRoutesBatch } from "../server/commute-router.ts";
import { queryLivingAmenities } from "../server/living-amenities.ts";
import { createNetworkMiddleware } from "../server/network-proxy.ts";

type NetworkRuntime = Parameters<typeof createNetworkMiddleware>[0];

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function requestHttp(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

test("resolveCommuteRoutesBatch parses Amap transit & cycling routes and round-trips GCJ-02 polylines to WGS-84", async () => {
  const dataDir = makeTempDir("commute-amap-");
  try {
    const rawOrigin = { latitude: 31.23049, longitude: 121.47374, coordinateSystem: "WGS84" as const };
    const dest = {
      id: "job-zhangjiang",
      coordinates: { latitude: 31.2044, longitude: 121.6022, coordinateSystem: "WGS84" as const },
      precision: "address" as const,
      cityHint: "上海",
    };
    const snapped = quantizeOriginGrid100m(rawOrigin).snapped;
    const oGcj = wgs84ToGcj02(snapped.longitude, snapped.latitude);
    const midWgs = { latitude: 31.2289, longitude: 121.5272, coordinateSystem: "WGS84" as const };
    const midGcj = wgs84ToGcj02(midWgs.longitude, midWgs.latitude);
    const dGcj = wgs84ToGcj02(dest.coordinates.longitude, dest.coordinates.latitude);

    const seenUrls: string[] = [];
    const mockFetch = async (url: string): Promise<Response> => {
      seenUrls.push(url);
      if (url.includes("/v3/direction/transit/integrated")) {
        return jsonResponse({
          status: "1",
          infocode: "10000",
          route: {
            transits: [
              {
                duration: "2160",
                distance: "14500",
                walking_distance: "620",
                cost: "4",
                segments: [
                  {
                    walking: {
                      duration: "300",
                      distance: "360",
                      steps: [
                        { polyline: `${oGcj.longitude},${oGcj.latitude};${midGcj.longitude},${midGcj.latitude}` },
                      ],
                    },
                    bus: {
                      buslines: [
                        {
                          name: "地铁2号线(徐泾东--浦东国际机场)",
                          type: "地铁线路",
                          duration: "1560",
                          distance: "13880",
                          via_num: "6",
                          departure_stop: { name: "人民广场" },
                          arrival_stop: { name: "金科路" },
                          polyline: `${midGcj.longitude},${midGcj.latitude};${dGcj.longitude},${dGcj.latitude}`,
                        },
                      ],
                    },
                  },
                  {
                    walking: {
                      duration: "240",
                      distance: "260",
                      steps: [{ polyline: `${dGcj.longitude},${dGcj.latitude}` }],
                    },
                  },
                ],
              },
            ],
          },
        });
      }
      if (url.includes("/v4/direction/bicycling")) {
        return jsonResponse({
          errcode: 0,
          errmsg: "OK",
          data: {
            paths: [
              {
                distance: 13200,
                duration: 2700,
                steps: [
                  { polyline: `${oGcj.longitude},${oGcj.latitude};${midGcj.longitude},${midGcj.latitude};${dGcj.longitude},${dGcj.latitude}` },
                ],
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const transitRes = await resolveCommuteRoutesBatch(
      {
        origin: rawOrigin,
        originCityHint: "上海",
        destinations: [dest],
        mode: "transit",
        departureSlot: "morning-peak",
      },
      { fetch: mockFetch, amapKey: "test-amap-valid-key-1234", dataDirectory: dataDir },
    );

    assert.equal(transitRes.ok, true);
    assert.equal(transitRes.originGridKey, "31.230,121.474");
    assert.equal(transitRes.amapAvailable, true);
    assert.equal(transitRes.quotes.length, 1);
    const transitQuote = transitRes.quotes[0]!;
    assert.equal(transitQuote.provider, "amap");
    assert.equal(transitQuote.confidence, "exact-route");
    assert.equal(transitQuote.durationMinutes, 36);
    assert.equal(transitQuote.distanceMeters, 14500);
    assert.equal(transitQuote.walkingMeters, 620);
    assert.equal(transitQuote.transitCostCny, 4);
    assert.equal(transitQuote.transfersCount, 0);

    const metroLeg = transitQuote.legs.find((l) => l.kind === "metro");
    assert.ok(metroLeg);
    assert.equal(metroLeg.lineColor, "#82C341");
    assert.equal(metroLeg.stopsCount, 7);
    assert.equal(metroLeg.fromStop, "人民广场");
    assert.equal(metroLeg.toStop, "金科路");

    // Verify GCJ-02 -> WGS-84 round-trip accuracy (< 2 meters)
    const firstPoly = transitQuote.polyline[0]!;
    const roundTripKm = haversineKm(snapped, {
      longitude: firstPoly[0],
      latitude: firstPoly[1],
      coordinateSystem: "WGS84",
    });
    assert.ok(roundTripKm !== undefined && roundTripKm * 1000 < 2, `Expected < 2m error, got ${roundTripKm}`);

    // Verify outbound URL did NOT leak exact 31.23049 / 121.47374 (used snapped GCJ-02)
    assert.equal(seenUrls.length, 1);
    const outboundUrl = new URL(seenUrls[0]!);
    assert.equal(outboundUrl.searchParams.get("origin"), `${oGcj.longitude.toFixed(6)},${oGcj.latitude.toFixed(6)}`);

    const cyclingRes = await resolveCommuteRoutesBatch(
      {
        origin: rawOrigin,
        destinations: [dest],
        mode: "cycling",
      },
      { fetch: mockFetch, amapKey: "test-amap-valid-key-1234", dataDirectory: dataDir },
    );
    const cyclingQuote = cyclingRes.quotes[0]!;
    assert.equal(cyclingQuote.provider, "amap");
    assert.equal(cyclingQuote.durationMinutes, 45);
    assert.equal(cyclingQuote.distanceMeters, 13200);
    assert.equal(cyclingQuote.legs[0]?.kind, "cycle");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("resolveCommuteRoutesBatch trips Amap 10001 invalid-key circuit breaker and falls back to OSRM / L1 without throwing", async () => {
  const dataDir = makeTempDir("commute-breaker-");
  try {
    let amapCalls = 0;
    let osrmCalls = 0;
    const nowMs = 1_760_000_000_000;
    const origin = { latitude: 31.23049, longitude: 121.47374, coordinateSystem: "WGS84" as const };
    const dest = {
      id: "job-xujiahui",
      coordinates: { latitude: 31.1948, longitude: 121.4368, coordinateSystem: "WGS84" as const },
      precision: "address" as const,
      cityHint: "上海",
    };

    const mockFetch = async (url: string): Promise<Response> => {
      if (url.includes("restapi.amap.com")) {
        amapCalls += 1;
        return jsonResponse({ status: "0", infocode: "10001", info: "INVALID_USER_KEY" });
      }
      if (url.includes("router.project-osrm.org/route/v1/bike/")) {
        osrmCalls += 1;
        // Simulate OSRM demo server returning unrealistically fast car duration (180s for 5.2km)
        return jsonResponse({
          code: "Ok",
          routes: [
            {
              distance: 5200,
              duration: 180,
              geometry: {
                type: "LineString",
                coordinates: [
                  [121.474, 31.23],
                  [121.455, 31.212],
                  [121.4368, 31.1948],
                ],
              },
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const badKey = "invalid-amap-key-10001";

    // 1. Transit with invalid key -> trips circuit breaker, falls back to L1 offline-metro
    const first = await resolveCommuteRoutesBatch(
      { origin, destinations: [dest], mode: "transit" },
      { fetch: mockFetch, amapKey: badKey, dataDirectory: dataDir, now: () => nowMs },
    );
    assert.equal(amapCalls, 1);
    assert.equal(first.amapAvailable, false);
    assert.equal(first.amapInvalidKey, true);
    assert.ok(first.warnings.some((w) => w.includes("10001")));
    assert.equal(first.quotes[0]?.provider, "offline-metro");

    // 2. Subsequent cycling request within 5 mins skips Amap completely & uses OSRM with <= 19 km/h speed cap
    const second = await resolveCommuteRoutesBatch(
      { origin, destinations: [dest], mode: "cycling" },
      { fetch: mockFetch, amapKey: badKey, dataDirectory: dataDir, now: () => nowMs + 60_000 },
    );
    assert.equal(amapCalls, 1, "Circuit breaker should suppress Amap calls for 5 minutes");
    assert.equal(osrmCalls, 1);
    assert.equal(second.amapInvalidKey, true);
    const osrmQuote = second.quotes[0]!;
    assert.equal(osrmQuote.provider, "osrm");
    assert.equal(osrmQuote.confidence, "road-network");
    // 5.2km at <= 19 km/h must be >= 16 mins (5.2/19*60 = 16.42 -> 16)
    assert.ok(osrmQuote.durationMinutes >= 16, `Expected >= 16 mins, got ${osrmQuote.durationMinutes}`);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("resolveCommuteRoutesBatch enforces 100m privacy quantization in OSRM URLs and persistent 0o600 cache", async () => {
  const dataDir = makeTempDir("commute-privacy-");
  try {
    const requestedUrls: string[] = [];
    const mockFetch = async (url: string): Promise<Response> => {
      requestedUrls.push(url);
      return jsonResponse({
        code: "Ok",
        routes: [
          {
            distance: 3200,
            duration: 600,
            geometry: {
              type: "LineString",
              coordinates: [
                [121.474, 31.23],
                [121.4465, 31.2236],
              ],
            },
          },
        ],
      });
    };

    const exactOrigin = { latitude: 31.23049, longitude: 121.47374, coordinateSystem: "WGS84" as const };
    const dest = {
      id: "job-jingansi",
      coordinates: { latitude: 31.2236, longitude: 121.4465, coordinateSystem: "WGS84" as const },
      precision: "address" as const,
    };

    const res1 = await resolveCommuteRoutesBatch(
      { origin: exactOrigin, destinations: [dest], mode: "driving" },
      { fetch: mockFetch, amapKey: "", dataDirectory: dataDir },
    );
    assert.equal(res1.originGridKey, "31.230,121.474");
    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0]!.includes("121.474,31.23;"), `Expected quantized origin in URL: ${requestedUrls[0]}`);
    assert.ok(!requestedUrls[0]!.includes("121.47374") && !requestedUrls[0]!.includes("31.23049"));

    // Cache file should exist with 0o600 permissions and quantized gridKey
    const cacheFile = join(dataDir, "commute-routes-cache.json");
    if (process.platform !== "win32") {
      const modeBits = statSync(cacheFile).mode & 0o777;
      assert.equal(modeBits, 0o600);
    }
    const cacheJson = JSON.parse(readFileSync(cacheFile, "utf8")) as Record<string, unknown>;
    const cacheKeys = Object.keys(cacheJson);
    assert.equal(cacheKeys.length, 1);
    assert.ok(cacheKeys[0]!.startsWith("31.230,121.474|job-jingansi|"));

    // Slightly different raw origin within same 100m grid hits cache without network call
    const nearbyOrigin = { latitude: 31.23011, longitude: 121.47429, coordinateSystem: "WGS84" as const };
    const res2 = await resolveCommuteRoutesBatch(
      { origin: nearbyOrigin, destinations: [dest], mode: "driving" },
      { fetch: mockFetch, amapKey: "", dataDirectory: dataDir },
    );
    assert.equal(requestedUrls.length, 1, "Same 100m grid cell should reuse cached route");
    assert.equal(res2.quotes[0]?.distanceMeters, 3200);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("queryLivingAmenities parses Overpass POIs, nearest metro, objective risk signals, and offline fallback", async () => {
  const dataDir = makeTempDir("amenities-");
  try {
    let seenBody = "";
    const mockFetch = async (_url: string, init?: RequestInit): Promise<Response> => {
      seenBody = decodeURIComponent(String(init?.body ?? ""));
      return jsonResponse({
        elements: [
          { type: "node", id: 1, lat: 31.2328, lon: 121.4752, tags: { railway: "station", station: "subway", name: "人民广场站" } },
          { type: "node", id: 2, lat: 31.2305, lon: 121.4745, tags: { highway: "bus_stop", name: "延安东路站" } },
          { type: "node", id: 3, lat: 31.2308, lon: 121.4741, tags: { amenity: "cafe", name: "Manner Coffee" } },
          { type: "node", id: 4, lat: 31.2310, lon: 121.4742, tags: { amenity: "restaurant", name: "本帮菜馆" } },
          { type: "node", id: 5, lat: 31.2312, lon: 121.4738, tags: { shop: "convenience", name: "全家便利店" } },
          { type: "way", id: 6, center: { lat: 31.2295, lon: 121.4760 }, tags: { leisure: "park", name: "人民公园" } },
          { type: "node", id: 7, lat: 31.2315, lon: 121.4750, tags: { amenity: "pharmacy", name: "第一医药" } },
          { type: "way", id: 8, center: { lat: 31.2306, lon: 121.4743 }, tags: { highway: "trunk", name: "延安高架路" } },
          { type: "way", id: 9, center: { lat: 31.2311, lon: 121.4746 }, tags: { railway: "rail", name: "沪宁铁路联络线" } },
          { type: "node", id: 10, lat: 31.2302, lon: 121.4748, tags: { power: "substation", name: "110kV 变电站" } },
          { type: "way", id: 11, center: { lat: 31.2309, lon: 121.4736 }, tags: { landuse: "construction", name: "市政管网改造工地" } },
        ],
      });
    };

    const res = await queryLivingAmenities(121.47374, 31.23049, 800, {
      fetch: mockFetch,
      dataDirectory: dataDir,
    });

    assert.equal(res.ok, true);
    assert.equal(res.provider, "osm-overpass");
    assert.equal(res.cached, false);
    assert.equal(res.center.gridKey, "31.230,121.474");
    assert.ok(seenBody.includes("31.2300,121.4740"), "Overpass query must use quantized 100m grid");
    assert.deepEqual(res.counts, {
      transit: 2,
      dining: 2,
      groceries: 1,
      fitnessPark: 1,
      medical: 1,
    });
    assert.equal(res.nearestMetro?.name, "人民广场站");
    assert.ok(res.nearestMetro && res.nearestMetro.distanceMeters > 0 && res.nearestMetro.distanceMeters < 450);

    const riskKinds = new Set(res.envSignals.map((s) => s.kind));
    assert.deepEqual(riskKinds, new Set(["highway", "railway", "substation", "construction"]));
    assert.ok(res.envSignals.some((s) => s.kind === "highway" && s.note.includes("高架")));

    // Second call hits 24h disk cache
    const cachedRes = await queryLivingAmenities(121.4739, 31.2302, 800, {
      fetch: async () => { throw new Error("Should not hit network on cache hit"); },
      dataDirectory: dataDir,
    });
    assert.equal(cachedRes.cached, true);
    assert.equal(cachedRes.counts.dining, 2);

    // Offline fallback when Overpass fails (using a fresh radius to bypass cache)
    const offlineRes = await queryLivingAmenities(121.47374, 31.23049, 1000, {
      fetch: async () => { throw new Error("Network unreachable"); },
      dataDirectory: dataDir,
    });
    assert.equal(offlineRes.provider, "offline-metro-only");
    assert.equal(offlineRes.nearestMetro?.name, "人民广场站");
    assert.ok(offlineRes.warnings.length > 0);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("createNetworkMiddleware serves POST /api/network/commute-routes and GET /api/network/living-amenities on loopback", async () => {
  const stubRuntime = {} as NetworkRuntime;
  const middleware = createNetworkMiddleware(stubRuntime, {
    commuteRoutes: async (rawInput) => resolveCommuteRoutesBatch(rawInput, {
      disableCache: true,
      amapKey: "",
      fetch: async () => { throw new Error("offline"); },
    }),
    livingAmenities: async (lon, lat, radius) => queryLivingAmenities(lon, lat, radius, {
      disableCache: true,
      fetch: async () => { throw new Error("offline"); },
    }),
  });

  const server = createServer((req, res) => {
    void middleware(req, res, () => {
      res.statusCode = 404;
      res.end("not found");
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. POST /api/network/commute-routes valid request
    const commuteOk = await requestHttp(`${baseUrl}/api/network/commute-routes`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        origin: { latitude: 31.23049, longitude: 121.47374, coordinateSystem: "WGS84" },
        destinations: [
          { id: "d1", coordinates: { latitude: 31.2018, longitude: 121.5877, coordinateSystem: "WGS84" }, precision: "address" },
        ],
        mode: "transit",
      }),
    });
    assert.equal(commuteOk.status, 200);
    assert.equal(commuteOk.body.ok, true);
    assert.equal(commuteOk.body.originGridKey, "31.230,121.474");
    assert.equal(commuteOk.body.quotes.length, 1);

    // 1b. POST /api/network/commute-routes cross-city (>1000km) & overseas (>8000km) return 200 OK (never 400 ZodError)
    //     and localhost <-> 127.0.0.1 loopback origin alias on same port is accepted
    const commuteDistant = await requestHttp(`${baseUrl}/api/network/commute-routes`, {
      method: "POST",
      headers: {
        Origin: `http://localhost:${address.port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        origin: { latitude: 31.23049, longitude: 121.47374, coordinateSystem: "WGS84" },
        destinations: [
          { id: "bj-1074km", coordinates: { latitude: 39.9042, longitude: 116.4074, coordinateSystem: "WGS84" }, precision: "address" },
          { id: "berlin-8000km", coordinates: { latitude: 52.52, longitude: 13.405, coordinateSystem: "WGS84" }, precision: "address" },
        ],
        mode: "transit",
      }),
    });
    assert.equal(commuteDistant.status, 200);
    assert.equal(commuteDistant.body.ok, true);
    assert.equal(commuteDistant.body.quotes.length, 2);
    for (const q of commuteDistant.body.quotes) {
      assert.ok(q.durationMinutes >= 1 && q.durationMinutes <= 1440);
      assert.ok(q.distanceMeters >= 0 && q.distanceMeters <= 20_000_000);
    }

    // 2. POST /api/network/commute-routes invalid body -> 400
    const commuteBad = await requestHttp(`${baseUrl}/api/network/commute-routes`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ origin: { latitude: 999, longitude: 121 } }),
    });
    assert.equal(commuteBad.status, 400);

    // 3. Untrusted origin -> 403
    const untrusted = await requestHttp(`${baseUrl}/api/network/living-amenities?lon=121.47374&lat=31.23049`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(untrusted.status, 403);

    // 4. GET /api/network/living-amenities valid request
    const amenitiesOk = await requestHttp(`${baseUrl}/api/network/living-amenities?lon=121.47374&lat=31.23049&radius=900`, {
      headers: { Origin: baseUrl },
    });
    assert.equal(amenitiesOk.status, 200);
    assert.equal(amenitiesOk.body.ok, true);
    assert.equal(amenitiesOk.body.center.radiusMeters, 900);
    assert.equal(amenitiesOk.body.center.gridKey, "31.230,121.474");

    // 5. GET /api/network/living-amenities (0,0) or bad coordinates -> 400
    const amenitiesZero = await requestHttp(`${baseUrl}/api/network/living-amenities?lon=0&lat=0`, {
      headers: { Origin: baseUrl },
    });
    assert.equal(amenitiesZero.status, 400);

    const amenitiesBad = await requestHttp(`${baseUrl}/api/network/living-amenities?lon=abc&lat=31.23`, {
      headers: { Origin: baseUrl },
    });
    assert.equal(amenitiesBad.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
