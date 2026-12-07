import assert from "node:assert/strict";
import test from "node:test";
import type {
  CommuteRouteQuote,
  HousingCandidate,
  PersonalAnchor,
  SweetSpotZone,
} from "@better-me/opportunities";
import {
  buildCommuteHousingMapLibreLayers,
  buildCommuteRouteGeoJson,
  buildHousingCandidatesGeoJson,
  buildPersonalAnchorsGeoJson,
  buildSweetSpotsGeoJson,
  EMPTY_FEATURE_COLLECTION,
} from "../src/components/atlas/prototypes/commute-housing-layers.ts";

test("EMPTY_FEATURE_COLLECTION is a valid empty GeoJSON FeatureCollection", () => {
  assert.deepEqual(EMPTY_FEATURE_COLLECTION, { type: "FeatureCollection", features: [] });
});

test("buildCommuteRouteGeoJson emits dashed walk legs, colored transit/cycle/drive legs, deduplicated stops, and polyline fallback", () => {
  assert.deepEqual(buildCommuteRouteGeoJson(null), EMPTY_FEATURE_COLLECTION);
  assert.deepEqual(buildCommuteRouteGeoJson(undefined), EMPTY_FEATURE_COLLECTION);

  const transitRoute: CommuteRouteQuote = {
    destinationId: "job-loc-1",
    mode: "transit",
    departureSlot: "morning-peak",
    durationMinutes: 32,
    distanceMeters: 11200,
    transfersCount: 1,
    walkingMeters: 620,
    confidence: "offline-metro",
    provider: "offline-metro",
    precision: "exact-office",
    legs: [
      {
        kind: "walk",
        label: "步行前往世纪大道站",
        durationMinutes: 5,
        distanceMeters: 350,
        fromStop: "住处",
        toStop: "世纪大道",
        coordinates: [
          [121.525, 31.227],
          [121.527, 31.229],
        ],
      },
      {
        kind: "metro",
        label: "2号线",
        lineColor: "#82C341",
        durationMinutes: 20,
        distanceMeters: 10500,
        stopsCount: 5,
        fromStop: "世纪大道",
        toStop: "张江高科",
        coordinates: [
          [121.527, 31.229],
          [121.560, 31.210],
          [121.588, 31.202],
        ],
      },
      {
        kind: "walk",
        label: "步行到达园区",
        durationMinutes: 7,
        distanceMeters: 270,
        fromStop: "张江高科",
        toStop: "办公室",
        coordinates: [
          [121.588, 31.202],
          [121.591, 31.204],
        ],
      },
    ],
    polyline: [
      [121.525, 31.227],
      [121.527, 31.229],
      [121.588, 31.202],
      [121.591, 31.204],
    ],
    observedAt: "2026-11-28T00:00:00Z",
  };

  const geo = buildCommuteRouteGeoJson(transitRoute);
  const legFeatures = geo.features.filter((f): f is Extract<(typeof geo.features)[number], { properties: { kind: "leg" } }> => f.properties.kind === "leg");
  const stopFeatures = geo.features.filter((f) => f.properties.kind === "stop");

  assert.equal(legFeatures.length, 3);
  assert.equal(legFeatures[0]?.properties.isWalk, true);
  assert.equal(legFeatures[0]?.properties.color, "#64748B");
  assert.equal(legFeatures[1]?.properties.isWalk, false);
  assert.equal(legFeatures[1]?.properties.legKind, "metro");
  assert.equal(legFeatures[1]?.properties.color, "#82C341");
  assert.equal(legFeatures[2]?.properties.isWalk, true);

  // Overlapping transfer stops ("世纪大道", "张江高科") should be deduplicated
  assert.equal(stopFeatures.length, 4);
  assert.deepEqual(
    stopFeatures.map((s) => s.properties.label),
    ["住处", "世纪大道", "张江高科", "办公室"],
  );

  // Fallback to polyline when legs have no multi-point coordinates
  const fallbackRoute: CommuteRouteQuote = {
    destinationId: "job-loc-2",
    mode: "cycling",
    departureSlot: "daytime",
    durationMinutes: 18,
    distanceMeters: 4200,
    confidence: "offline-circuity",
    provider: "offline-circuity",
    precision: "street-approx",
    legs: [
      {
        kind: "cycle",
        label: "骑行",
        durationMinutes: 18,
        distanceMeters: 4200,
        coordinates: [],
      },
    ],
    polyline: [
      [121.45, 31.22],
      [Number.NaN, 31.23],
      [121.48, 31.24],
    ],
    observedAt: "2026-11-28T00:00:00Z",
  };

  const fallbackGeo = buildCommuteRouteGeoJson(fallbackRoute);
  assert.equal(fallbackGeo.features.length, 1);
  assert.equal(fallbackGeo.features[0]?.geometry.type, "LineString");
  assert.deepEqual(fallbackGeo.features[0]?.geometry.coordinates, [
    [121.45, 31.22],
    [121.48, 31.24],
  ]);
  assert.equal(fallbackGeo.features[0]?.properties.color, "#10B981");
  assert.equal((fallbackGeo.features[0]?.properties as { isWalk?: boolean }).isWalk, false);
});

test("buildPersonalAnchorsGeoJson emits badgeText, active flag, and skips invalid coordinates", () => {
  const anchors: PersonalAnchor[] = [
    {
      id: "a-home",
      label: "联洋新苑",
      kind: "home",
      coordinates: { latitude: 31.228, longitude: 121.552, coordinateSystem: "WGS84" },
      updatedAt: "2026-11-28T00:00:00Z",
    },
    {
      id: "a-rental",
      label: "陆家嘴公寓",
      kind: "rental-candidate",
      coordinates: { latitude: 31.238, longitude: 121.501, coordinateSystem: "WGS84" },
      updatedAt: "2026-11-28T00:00:00Z",
    },
    {
      id: "a-partner",
      label: "漕河泾",
      kind: "partner-work",
      coordinates: { latitude: 31.170, longitude: 121.401, coordinateSystem: "WGS84" },
      updatedAt: "2026-11-28T00:00:00Z",
    },
    {
      id: "a-custom",
      label: "人民广场",
      kind: "custom",
      coordinates: { latitude: 31.232, longitude: 121.475, coordinateSystem: "WGS84" },
      updatedAt: "2026-11-28T00:00:00Z",
    },
    {
      id: "a-invalid",
      label: "越界点",
      kind: "custom",
      coordinates: { latitude: 95, longitude: 200, coordinateSystem: "WGS84" },
      updatedAt: "2026-11-28T00:00:00Z",
    },
  ];

  const geo = buildPersonalAnchorsGeoJson(anchors, "a-partner");
  assert.equal(geo.features.length, 4);
  assert.equal(geo.features[0]?.properties.badgeText, "🏠 住处");
  assert.equal(geo.features[0]?.properties.active, false);
  assert.equal(geo.features[1]?.properties.badgeText, "🔑 备选房");
  assert.equal(geo.features[2]?.properties.badgeText, "💼 伴侣工作地");
  assert.equal(geo.features[2]?.properties.active, true);
  assert.equal(geo.features[3]?.properties.badgeText, "📍 参照点");
});

test("buildSweetSpotsGeoJson emits closed geodesic polygon rings and center summary points", () => {
  const zones: SweetSpotZone[] = [
    {
      id: "sweet-sh-century-ave",
      rank: 1,
      name: "世纪大道 · 2号线/4号线",
      city: "上海",
      district: "浦东新区",
      lines: ["2号线", "4号线"],
      kind: "metro-hub",
      coordinates: { latitude: 31.229, longitude: 121.527, coordinateSystem: "WGS84" },
      radiusMeters: 1100,
      maxCommuteMinutes: 28,
      avgCommuteMinutes: 22,
      withinTargetLimit: true,
      perTarget: [],
      externalSearchLinks: [],
    },
  ];

  const geo = buildSweetSpotsGeoJson(zones, "sweet-sh-century-ave");
  assert.equal(geo.features.length, 2);

  const ringFeature = geo.features[0]!;
  const centerFeature = geo.features[1]!;

  assert.equal(ringFeature.geometry.type, "Polygon");
  assert.equal(ringFeature.properties.featureKind, "zone-ring");
  assert.equal(ringFeature.properties.radiusMeters, 1100);
  assert.equal(ringFeature.properties.selected, true);
  assert.equal(ringFeature.properties.withinTargetLimit, true);

  const ring = ringFeature.geometry.coordinates[0]!;
  assert.ok(ring.length >= 16);
  assert.deepEqual(ring[0], ring[ring.length - 1], "sweet spot ring polygon must be closed");

  assert.equal(centerFeature.geometry.type, "Point");
  assert.equal(centerFeature.properties.featureKind, "zone-center");
  assert.equal(centerFeature.properties.summaryLabel, "TOP1 世纪大道 · ≤28m");
  assert.equal(centerFeature.properties.selected, true);
});

test("buildHousingCandidatesGeoJson filters invalid coordinates and maps status colors", () => {
  const baseChecklist = {
    quietEnvironment: "unchecked" as const,
    daylightVentilation: "unchecked" as const,
    plumbingWaterPressure: "unchecked" as const,
    cellWifiSignal: "unchecked" as const,
    elevatorSecurity: "unchecked" as const,
    contractClear: "unchecked" as const,
  };
  const items: HousingCandidate[] = [
    {
      id: "h-signed",
      title: "仁恒河滨城两居",
      communityName: "仁恒河滨城",
      coordinates: { latitude: 31.23, longitude: 121.55, coordinateSystem: "WGS84" },
      monthlyRentCny: 8500,
      managementFeeCny: 0,
      utilitiesType: "civil",
      leaseType: "entire",
      status: "signed",
      checklist: baseChecklist,
      createdAt: "2026-11-28T00:00:00Z",
      updatedAt: "2026-11-28T00:00:00Z",
    },
    {
      id: "h-visited",
      title: "张江汤臣豪园",
      communityName: "汤臣豪园",
      coordinates: { latitude: 31.21, longitude: 121.58, coordinateSystem: "WGS84" },
      monthlyRentCny: 6200,
      managementFeeCny: 0,
      utilitiesType: "civil",
      leaseType: "entire",
      status: "visited",
      checklist: baseChecklist,
      createdAt: "2026-11-28T00:00:00Z",
      updatedAt: "2026-11-28T00:00:00Z",
    },
    {
      id: "h-eliminated",
      title: "老破小",
      communityName: "东陆新村",
      coordinates: { latitude: 31.26, longitude: 121.59, coordinateSystem: "WGS84" },
      monthlyRentCny: 4200,
      managementFeeCny: 0,
      utilitiesType: "civil",
      leaseType: "entire",
      status: "eliminated",
      checklist: baseChecklist,
      createdAt: "2026-11-28T00:00:00Z",
      updatedAt: "2026-11-28T00:00:00Z",
    },
    {
      id: "h-shortlisted",
      title: "联洋精装一居",
      communityName: "御景园",
      coordinates: { latitude: 31.225, longitude: 121.558, coordinateSystem: "WGS84" },
      monthlyRentCny: 6800,
      managementFeeCny: 0,
      utilitiesType: "civil",
      leaseType: "entire",
      status: "shortlisted",
      checklist: baseChecklist,
      createdAt: "2026-11-28T00:00:00Z",
      updatedAt: "2026-11-28T00:00:00Z",
    },
    {
      id: "h-no-coords",
      title: "无坐标房源",
      communityName: "未知小区",
      monthlyRentCny: 5000,
      managementFeeCny: 0,
      utilitiesType: "unknown",
      leaseType: "entire",
      status: "shortlisted",
      checklist: baseChecklist,
      createdAt: "2026-11-28T00:00:00Z",
      updatedAt: "2026-11-28T00:00:00Z",
    },
  ];

  const geo = buildHousingCandidatesGeoJson(items, "h-visited");
  assert.equal(geo.features.length, 4, "omits candidate without valid coordinates");

  const byId = new Map(geo.features.map((f) => [f.properties.housingId, f.properties]));
  assert.equal(byId.get("h-signed")?.color, "#10B981");
  assert.equal(byId.get("h-visited")?.color, "#F59E0B");
  assert.equal(byId.get("h-visited")?.selected, true);
  assert.equal(byId.get("h-eliminated")?.color, "#94A3B8");
  assert.equal(byId.get("h-shortlisted")?.color, "#EC4899");
  assert.equal(byId.get("h-shortlisted")?.rentLabel, "¥6800/月");
  assert.equal(byId.get("h-shortlisted")?.mapLabel, "御景园 · ¥6800");
});

test("buildCommuteHousingMapLibreLayers separates underlays, solid/dashed route lines, and glyph-gated symbol labels", () => {
  const withGlyphs = buildCommuteHousingMapLibreLayers({
    light: false,
    background: "#080f18",
    hasGlyphs: true,
  });
  assert.deepEqual(
    withGlyphs.underlayLayers.map((l) => l.id),
    [
      "commute-isochrone-fill",
      "commute-isochrone-stroke",
      "housing-sweet-spot-fill",
      "housing-sweet-spot-stroke",
    ],
  );

  const solidLine = withGlyphs.overlayLayers.find((l) => l.id === "commute-route-line") as any;
  const walkLine = withGlyphs.overlayLayers.find((l) => l.id === "commute-route-walk-line") as any;
  assert.ok(solidLine);
  assert.ok(walkLine);
  assert.deepEqual(solidLine.filter, ["all", ["==", ["get", "kind"], "leg"], ["!=", ["get", "isWalk"], true]]);
  assert.deepEqual(walkLine.filter, ["==", ["get", "isWalk"], true]);
  assert.ok(Array.isArray(walkLine.paint?.["line-dasharray"]), "walk leg renders with dashed pattern");
  assert.equal(solidLine.paint?.["line-dasharray"], undefined, "solid transit/cycle/drive leg has no dasharray");

  const symbolLayers = withGlyphs.overlayLayers.filter((l) => l.type === "symbol");
  assert.equal(symbolLayers.length, 4);

  const withoutGlyphs = buildCommuteHousingMapLibreLayers({
    light: true,
    background: "#f5f6f4",
    hasGlyphs: false,
  });
  assert.equal(withoutGlyphs.overlayLayers.filter((l) => l.type === "symbol").length, 0);
});
