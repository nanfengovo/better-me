import assert from "node:assert/strict";
import test from "node:test";
import {
  HousingCandidateSchema,
  buildCommuteIsochroneGeoJson,
  buildExternalRentalSearchLinks,
  computeHousingSweetSpots,
  evaluateJobCommute,
  evaluateLocationCommuteL1,
  evaluateWorklifeEconomics,
  gcj02ToWgs84Coord,
  parseHousingClipText,
  quantizeOriginGrid100m,
  wgs84ToGcj02,
  type JobLocation,
} from "../src/index.ts";

test("wgs84ToGcj02 and gcj02ToWgs84Coord round-trip within sub-meter precision in China and leave overseas coordinates untouched", () => {
  const shanghaiWgs = { longitude: 121.4737, latitude: 31.2304 };
  const gcj = wgs84ToGcj02(shanghaiWgs.longitude, shanghaiWgs.latitude);
  assert.notEqual(gcj.longitude, shanghaiWgs.longitude);
  assert.notEqual(gcj.latitude, shanghaiWgs.latitude);
  const back = gcj02ToWgs84Coord(gcj.longitude, gcj.latitude);
  assert.ok(Math.abs(back.longitude - shanghaiWgs.longitude) < 1e-5);
  assert.ok(Math.abs(back.latitude - shanghaiWgs.latitude) < 1e-5);

  const berlinWgs = { longitude: 13.405, latitude: 52.52 };
  assert.deepEqual(wgs84ToGcj02(berlinWgs.longitude, berlinWgs.latitude), berlinWgs);
  assert.deepEqual(gcj02ToWgs84Coord(berlinWgs.longitude, berlinWgs.latitude), berlinWgs);
});

test("quantizeOriginGrid100m snaps exact home coordinates to 0.001 degree lattice", () => {
  const res = quantizeOriginGrid100m({
    latitude: 31.23049,
    longitude: 121.47374,
    coordinateSystem: "WGS84",
  });
  assert.equal(res.gridKey, "31.230,121.474");
  assert.equal(res.snapped.latitude, 31.23);
  assert.equal(res.snapped.longitude, 121.474);
});

test("evaluateLocationCommuteL1 enforces precision guardrails for city centroids and remote regions while routing confirmed offices via metro", () => {
  const home = { latitude: 31.2328, longitude: 121.4752, coordinateSystem: "WGS84" as const }; // People's Square

  const remoteLoc: JobLocation = {
    id: "loc.remote",
    raw: "Remote - China",
    countryCode: "CN",
    kind: "remote-region",
    precision: "country",
    verification: "verified",
    evidence: [],
  };
  const remoteRes = evaluateLocationCommuteL1(home, remoteLoc, "transit");
  assert.equal(remoteRes.status, "remote");

  const cityLoc: JobLocation = {
    id: "loc.city",
    raw: "上海",
    countryCode: "CN",
    city: "上海",
    kind: "office",
    precision: "city",
    coordinates: { latitude: 31.2304, longitude: 121.4737, coordinateSystem: "WGS84" },
    verification: "unverified",
    evidence: [],
  };
  const cityRes = evaluateLocationCommuteL1(home, cityLoc, "transit");
  assert.equal(cityRes.status, "needs-office-lookup");

  const zhangjiangOffice: JobLocation = {
    id: "loc.zj",
    raw: "上海浦东新区张江高科科苑路88号",
    countryCode: "CN",
    city: "上海",
    streetAddress: "科苑路88号",
    kind: "office",
    precision: "address",
    coordinates: { latitude: 31.2025, longitude: 121.5882, coordinateSystem: "WGS84" },
    verification: "verified",
    evidence: [],
  };
  const officeRes = evaluateLocationCommuteL1(home, zhangjiangOffice, "transit");
  assert.equal(officeRes.status, "available");
  assert.equal(officeRes.quote.provider, "offline-metro");
  assert.ok(officeRes.quote.durationMinutes >= 20 && officeRes.quote.durationMinutes <= 48);
  assert.ok(officeRes.quote.legs.some((leg) => leg.kind === "metro" && leg.label.includes("2号线")));

  const summary = evaluateJobCommute(home, [cityLoc, zhangjiangOffice], "transit", { workMode: "hybrid" });
  assert.equal(summary.status, "available");
  assert.equal(summary.bestLocationId, "loc.zj");
  assert.equal(summary.weeklyOnsiteDays, 3);
  assert.equal(summary.weeklyCommuteMinutes, summary.quote.durationMinutes * 6);
});

test("buildCommuteIsochroneGeoJson produces closed outer-to-inner polygons and stretches along metro corridors", () => {
  const origin = { latitude: 31.2289, longitude: 121.5272, coordinateSystem: "WGS84" as const }; // Century Ave
  const geo = buildCommuteIsochroneGeoJson(origin, "transit", [15, 30, 45]);
  assert.equal(geo.features.length, 3);
  assert.deepEqual(
    geo.features.map((f) => f.properties.minutes),
    [45, 30, 15],
  );
  for (const feature of geo.features) {
    const ring = feature.geometry.coordinates[0]!;
    assert.ok(ring.length > 36);
    assert.deepEqual(ring[0], ring[ring.length - 1]);
  }
});

test("computeHousingSweetSpots finds balanced metro hubs between Zhangjiang and Caohejing", () => {
  const zones = computeHousingSweetSpots(
    [
      {
        id: "job-zj",
        label: "张江研发中心",
        companyName: "外企A",
        coordinates: { latitude: 31.2018, longitude: 121.5877, coordinateSystem: "WGS84" },
        weight: 1,
        weeklyOnsiteDays: 5,
      },
      {
        id: "job-chj",
        label: "漕河泾总部",
        companyName: "外企B",
        coordinates: { latitude: 31.1704, longitude: 121.3976, coordinateSystem: "WGS84" },
        weight: 1,
        weeklyOnsiteDays: 5,
      },
    ],
    { mode: "transit", maxMinutesLimit: 45, topK: 4 },
  );
  assert.equal(zones.length, 4);
  assert.equal(zones[0]!.rank, 1);
  assert.equal(zones[0]!.perTarget.length, 2);
  assert.ok(zones[0]!.maxCommuteMinutes <= 45);
  assert.ok(zones[0]!.externalSearchLinks.some((link) => link.platform === "beike" && link.url.startsWith("https://sh.zu.ke.com/")));
});

test("parseHousingClipText extracts structured unverified proposal and evaluateWorklifeEconomics computes disposable net pay", () => {
  const clip = parseHousingClipText(
    "【整租·张江汤臣豪园】2室1厅1卫 68㎡ 高楼层有电梯，月租 5200元/月，押一付三，物业费150元，民水民电，近2号线张江高科站步行400米，采光极好",
    "https://sh.zu.ke.com/zufang/SH123456.html",
  );
  assert.equal(clip.verification, "unverified");
  assert.equal(clip.leaseType, "entire");
  assert.equal(clip.monthlyRentCny, 5200);
  assert.equal(clip.managementFeeCny, 150);
  assert.equal(clip.utilitiesType, "civil");
  assert.equal(clip.paymentTerms, "押一付三");
  assert.equal(clip.areaSqm, 68);
  assert.equal(clip.hasElevator, true);
  assert.ok(clip.communityName.includes("汤臣豪园"));

  const econ = evaluateWorklifeEconomics({
    annualGrossCny: 360_000,
    monthlyRentCny: 5200,
    managementFeeCny: 150,
    utilitiesType: "civil",
    oneWayCommuteMinutes: 25,
    oneWayTransitCostCny: 4,
    weeklyOnsiteDays: 5,
    dailyWorkHours: 8,
  });
  assert.equal(econ.estimated, true);
  assert.ok(econ.estimatedMonthlyNetPayCny! > 20_000 && econ.estimatedMonthlyNetPayCny! < 28_000);
  assert.ok(econ.monthlyNetDisposableCny! > 14_000);
  assert.ok(econ.effectiveHourlyDisposableCny! > 75);
});

test("buildExternalRentalSearchLinks never falls back overseas or unknown cities to Shanghai, and HousingCandidateSchema enforces http(s) sourceUrl", () => {
  assert.deepEqual(buildExternalRentalSearchLinks("Berlin", "Mitte"), []);
  assert.deepEqual(buildExternalRentalSearchLinks("Tokyo", "Shibuya"), []);
  assert.deepEqual(buildExternalRentalSearchLinks(undefined, "Central"), []);
  assert.ok(buildExternalRentalSearchLinks("上海市", "张江").some((link) => link.url.startsWith("https://sh.zu.ke.com/")));
  assert.ok(buildExternalRentalSearchLinks("Beijing", "Wangjing").some((link) => link.url.startsWith("https://bj.zu.ke.com/")));

  const berlinZones = computeHousingSweetSpots(
    [
      {
        id: "job-berlin",
        label: "Berlin Mitte Office",
        coordinates: { latitude: 52.52, longitude: 13.405, coordinateSystem: "WGS84" },
        weight: 1,
        weeklyOnsiteDays: 5,
      },
    ],
    { mode: "transit", topK: 2 },
  );
  assert.ok(berlinZones.length > 0);
  for (const zone of berlinZones) {
    assert.deepEqual(zone.externalSearchLinks, []);
  }

  const baseCandidate = {
    id: "house-1",
    title: "Synthetic Apartment",
    communityName: "Synthetic Residence",
    monthlyRentCny: 5000,
    createdAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-28T00:00:00.000Z",
  };
  assert.equal(HousingCandidateSchema.safeParse({ ...baseCandidate, sourceUrl: "https://example.test/listing/1" }).success, true);
  for (const badUrl of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,<script>1</script>"]) {
    assert.equal(HousingCandidateSchema.safeParse({ ...baseCandidate, sourceUrl: badUrl }).success, false, badUrl);
  }
});
