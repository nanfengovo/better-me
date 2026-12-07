import assert from "node:assert/strict";
import test from "node:test";
import type { JobLocation, ToolHandlerContext } from "@better-me/opportunities";
import type { SourceTransport, SourceTransportResponse } from "@better-me/source-adapters";
type SourceTransportRequest = Parameters<SourceTransport["request"]>[0];
import {
  gcj02ToWgs84, parseAmapOfficeCandidates, parseAmapPoiCandidates, createAmapOfficeProvider,
} from "../src/office-address-provider.js";
import { parseJobServiceArgs } from "../src/cli.js";

const context = (): ToolHandlerContext => ({
  requestId: "req-office-amap",
  signal: new AbortController().signal,
  budget: { requests: 10, bytes: 1_000_000, timeoutMs: 5000 },
  actorScope: "test",
  consumeRequests() {},
  consumeBytes() {},
  throwIfCancelled() {},
});

const officeLocation: JobLocation = {
  id: "loc-test-1",
  kind: "office",
  countryCode: "CN",
  raw: "上海市浦东新区张江高科",
  precision: "unknown",
  verification: "unverified",
  evidence: [{ quote: "上海张江", sourceUrl: "https://example.com/job/1", observationId: "obs-1", observedAt: "2026-10-18T00:00:00.000Z" }],
};

test("gcj02ToWgs84 accurately converts GCJ-02 coordinates to WGS-84 in China and leaves foreign points unchanged", () => {
  // Foreign coordinates remain unchanged
  const london = gcj02ToWgs84(-0.1276, 51.5074);
  assert.equal(london.longitude, -0.1276);
  assert.equal(london.latitude, 51.5074);

  // Shanghai coordinates: GCJ-02 (121.603306, 31.200155) -> WGS-84 (~121.5991072, ~31.2023708)
  const shanghai = gcj02ToWgs84(121.603306, 31.200155);
  assert.ok(Math.abs(shanghai.longitude - 121.5991072) < 0.00001);
  assert.ok(Math.abs(shanghai.latitude - 31.2023708) < 0.00001);

  // Beijing coordinates: GCJ-02 (116.397477, 39.908692) -> WGS-84 (~116.3912359, ~39.9072908)
  const beijing = gcj02ToWgs84(116.397477, 39.908692);
  assert.ok(Math.abs(beijing.longitude - 116.3912359) < 0.00001);
  assert.ok(Math.abs(beijing.latitude - 39.9072908) < 0.00001);
});

test("parseAmapOfficeCandidates accepts building/door level points and rejects coarse road/city levels", () => {
  const amapSuccess = {
    status: "1",
    info: "OK",
    infocode: "10000",
    count: "2",
    geocodes: [
      {
        formatted_address: "上海市浦东新区张江高科技园区博云路2号",
        country: "中国",
        province: "上海市",
        city: "上海市",
        district: "浦东新区",
        street: "博云路",
        number: "2号",
        location: "121.603306,31.200155",
        level: "门牌号",
      },
      {
        formatted_address: "上海市浦东新区张江路",
        country: "中国",
        province: "上海市",
        city: "上海市",
        district: "浦东新区",
        street: "张江路",
        location: "121.61,31.21",
        level: "道路",
      },
    ],
  };

  const candidates = parseAmapOfficeCandidates(amapSuccess, "CN");
  // Only the 门牌号 point should be accepted; 道路 should be excluded
  assert.equal(candidates.length, 1);
  const item = candidates[0]!;
  assert.equal(item.providerId, "amap");
  assert.equal(item.proposal.countryCode, "CN");
  assert.equal(item.proposal.streetAddress, "博云路 2号");
  assert.equal(item.proposal.coordinateMeaning, "site");
  assert.equal(item.proposal.coordinates.coordinateSystem, "WGS84");
  assert.ok(Math.abs(item.proposal.coordinates.longitude - 121.5991072) < 0.00001);
  assert.match(item.attribution, /高德开放平台/);

  // Building level should have coordinateMeaning "building"
  const buildingAmap = {
    status: "1",
    info: "OK",
    geocodes: [{
      formatted_address: "上海市浦东新区科技大厦",
      country: "中国",
      province: "上海市",
      city: "上海市",
      district: "浦东新区",
      street: "科苑路",
      number: "88号",
      location: "121.603306,31.200155",
      level: "楼宇",
    }],
  };
  const buildingCandidates = parseAmapOfficeCandidates(buildingAmap, "CN");
  assert.equal(buildingCandidates[0]!.proposal.coordinateMeaning, "building");
});

test("parseAmapOfficeCandidates enforces locality constraints and translates error infocodes", () => {
  const amapSuccess = {
    status: "1",
    info: "OK",
    geocodes: [{
      formatted_address: "北京市海淀区中关村南大街1号",
      country: "中国",
      province: "北京市",
      city: "北京市",
      district: "海淀区",
      street: "中关村南大街",
      number: "1号",
      location: "116.32,39.95",
      level: "门牌号",
    }],
  };

  // Searching with locality "上海" should filter out Beijing
  const filtered = parseAmapOfficeCandidates(amapSuccess, "CN", { locality: "上海" });
  assert.equal(filtered.length, 0);

  // Searching with locality "北京" should retain it
  const retained = parseAmapOfficeCandidates(amapSuccess, "CN", { locality: "北京" });
  assert.equal(retained.length, 1);

  // Infocode 10001 throws needs-auth
  assert.throws(() => parseAmapOfficeCandidates({ status: "0", info: "INVALID_USER_KEY", infocode: "10001" }), (err: any) => err.code === "needs-auth");
  // Infocode 10003 throws rate-limited
  assert.throws(() => parseAmapOfficeCandidates({ status: "0", info: "DAILY_QUERY_OVER_LIMIT", infocode: "10003" }), (err: any) => err.code === "rate-limited");
});

test("createAmapOfficeProvider requires key and executes bounded query with caching", async () => {
  const syntheticTransport: SourceTransport = {
    request: async (req: SourceTransportRequest): Promise<SourceTransportResponse> => {
      assert.match(req.url, /restapi\.amap\.com\/v3\/geocode\/geo/);
      assert.match(req.url, /key=synthetic-test-key/);
      return {
        status: 200,
        url: req.url,
        text: JSON.stringify({
          status: "1",
          info: "OK",
          count: "1",
          geocodes: [{
            formatted_address: "上海市浦东新区张江高科技园区博云路2号",
            country: "中国",
            city: "上海市",
            district: "浦东新区",
            street: "博云路",
            number: "2号",
            location: "121.603306,31.200155",
            level: "门牌号",
          }],
        }),
        headers: { "content-type": "application/json" },
      };
    },
  };

  // Missing key throws needs-auth
  const unconfiguredProvider = createAmapOfficeProvider(syntheticTransport, { key: "" });
  await assert.rejects(
    () => unconfiguredProvider.search({ query: "博云路2号", location: officeLocation }, context()),
    (err: any) => err.code === "needs-auth",
  );

  // Configured provider returns candidates
  const provider = createAmapOfficeProvider(syntheticTransport, { key: "synthetic-test-key" });
  const results = await provider.search({ query: "博云路2号", location: officeLocation, locality: "上海" }, context());
  assert.equal(results.length, 1);
  assert.equal(results[0]!.providerId, "amap");
  assert.equal(results[0]!.proposal.streetAddress, "博云路 2号");

  // Subsequent search within cache window uses cache
  const cached = await provider.search({ query: "博云路2号", location: officeLocation, locality: "上海" }, context());
  assert.equal(cached.length, 1);
  assert.deepEqual(cached[0], results[0]);
});

test("CLI argument parsing accepts --office-geocoder amap and --amap-key", () => {
  const result = parseJobServiceArgs([
    "--data-dir", "/tmp/better-me-test",
    "--origin", "http://localhost:5173",
    "--office-geocoder", "amap",
    "--amap-key", "test-key-12345",
  ]);
  assert.equal(result.help, false);
  if (!result.help) {
    assert.deepEqual(result.config.officeGeocoder, { provider: "amap", key: "test-key-12345" });
  }

  // Reject --amap-key without amap provider
  assert.throws(() => parseJobServiceArgs([
    "--data-dir", "/tmp/better-me-test",
    "--origin", "http://localhost:5173",
    "--office-geocoder", "nominatim",
    "--amap-key", "test-key-12345",
  ]), /--amap-key option requires --office-geocoder amap/);
});

test("parseAmapOfficeCandidates enforces postalCode, supports HK/MO/TW, and rejects foreign items", () => {
  const mkResp = (geocodes: unknown[]) => ({ status: "1", info: "OK", geocodes });
  const shanghaiItem = {
    formatted_address: "上海市浦东新区博云路2号",
    country: "中国",
    province: "上海市",
    city: "上海市",
    district: "浦东新区",
    street: "博云路",
    number: "2号",
    postcode: "201203",
    location: "121.603306,31.200155",
    level: "门牌号",
  };
  assert.equal(parseAmapOfficeCandidates(mkResp([shanghaiItem]), "CN", { postalCode: "201203" }).length, 1);
  assert.equal(parseAmapOfficeCandidates(mkResp([shanghaiItem]), "CN", { postalCode: "100000" }).length, 0);
  assert.equal(parseAmapOfficeCandidates(mkResp([{ ...shanghaiItem, postcode: undefined }]), "CN", { postalCode: "201203" }).length, 0);

  const hkItem = {
    formatted_address: "香港特别行政区中西区金融街8号",
    country: "中国",
    province: "香港特别行政区",
    city: "香港特别行政区",
    street: "金融街",
    number: "8号",
    location: "114.1588,22.2855",
    level: "楼宇",
  };
  const hk = parseAmapOfficeCandidates(mkResp([hkItem]), "HK");
  assert.equal(hk.length, 1);
  assert.equal(hk[0]!.proposal.countryCode, "HK");
  assert.equal(parseAmapOfficeCandidates(mkResp([hkItem]), "CN").length, 0);

  const foreignItem = {
    formatted_address: "1600 Amphitheatre Pkwy",
    country: "US",
    province: "CA",
    city: "Mountain View",
    location: "-122.084,37.422",
    level: "门牌号",
  };
  assert.equal(parseAmapOfficeCandidates(mkResp([foreignItem]), "CN").length, 0);
});

test("parseAmapPoiCandidates converts GCJ-02 POI hits to WGS-84 and createAmapOfficeProvider falls back to POI search when geocode has no building hit", async () => {
  const poiPayload = {
    status: "1",
    info: "OK",
    pois: [
      {
        id: "B00155M777",
        name: "腾讯滨海大厦",
        address: "海天二路33号",
        pname: "广东省",
        cityname: "深圳市",
        adname: "南山区",
        location: "113.934457,22.522807",
      },
    ],
  };
  const parsed = parseAmapPoiCandidates(poiPayload, "CN", { locality: "深圳" });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]!.proposal.coordinateMeaning, "building");
  assert.equal(parsed[0]!.evidenceUrl, "https://ditu.amap.com/place/B00155M777");
  assert.equal(parseAmapPoiCandidates(poiPayload, "CN", { locality: "上海" }).length, 0);

  const requestedUrls: string[] = [];
  const fallbackTransport: SourceTransport = {
    request: async (req: SourceTransportRequest): Promise<SourceTransportResponse> => {
      requestedUrls.push(req.url);
      if (req.url.includes("/v3/geocode/geo")) {
        return {
          status: 200,
          url: req.url,
          text: JSON.stringify({ status: "1", info: "OK", count: "0", geocodes: [] }),
          headers: { "content-type": "application/json" },
        };
      }
      return {
        status: 200,
        url: req.url,
        text: JSON.stringify(poiPayload),
        headers: { "content-type": "application/json" },
      };
    },
  };

  const provider = createAmapOfficeProvider(fallbackTransport, { key: "synthetic-test-key" });
  const results = await provider.search({ query: "腾讯滨海大厦", location: officeLocation, locality: "深圳" }, context());
  assert.equal(results.length, 1);
  assert.equal(requestedUrls.length, 2);
  assert.match(requestedUrls[0]!, /\/v3\/geocode\/geo/);
  assert.match(requestedUrls[1]!, /\/v3\/place\/text/);
});
