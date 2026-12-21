import assert from "node:assert/strict";
import test from "node:test";
import type { MapBucket } from "@better-me/opportunities";
import { atlasBucketData } from "../src/components/atlas/prototypes/map-performance.ts";
import { graticule } from "../src/components/atlas/prototypes/maplibre/local-overview.ts";
import { OFFICE_DETAIL_ZOOM, officeOverviewHit, officeOverviewLayers, officeOverviewSource, overviewPositions } from "../src/components/atlas/prototypes/maplibre/office-clusters.ts";

test("overview counts actual coordinates once and excludes city references and invalid positions", () => {
  const bucket = (id: string): MapBucket => ({
    id, label: id, longitude: 121, latitude: 31, jobCount: 2, jobIds: [id, "shared"],
    pinCount: 2, displayGrade: "address", locationIds: [id],
    categories: [{ ruleId: "synthetic", label: "Synthetic", color: "#123456", jobCount: 2 }],
  } as MapBucket);
  const data = atlasBucketData([
    bucket("A"), bucket("B"), { ...bucket("C"), longitude: 121.00001 },
    { ...bucket("city"), longitude: 120, positionBasis: "city-reference" },
    { ...bucket("invalid"), latitude: Number.NaN },
  ]);
  const positions = overviewPositions(data);
  assert.deepEqual(positions.features.map(f => [f.properties.coordinateKey, f.properties.stackCount]), [["121,31", 2], ["121.00001,31", 1]]);
  const source = officeOverviewSource(data);
  assert.equal(source.type, "geojson");
  assert.equal(source.cluster, true);
  assert.equal(source.clusterMaxZoom, OFFICE_DETAIL_ZOOM - 1);
  assert.ok(officeOverviewLayers(false).every(layer => layer.maxzoom === OFFICE_DETAIL_ZOOM));
});

test("cluster centers are zoom targets only and nearby hidden addresses cannot be picked", () => {
  const features: Parameters<typeof officeOverviewHit>[0] = [
    { layer: { id: "office-groups", type: "circle", source: "office-overview" }, properties: { point_count: 8 }, geometry: { type: "Point", coordinates: [120, 30] } },
    { layer: { id: "office-points", type: "circle", source: "office-overview" }, properties: { coordinateKey: "121,31" }, geometry: { type: "Point", coordinates: [121, 31] } },
  ];
  const project = ([x, y]: [number, number]) => ({ x, y });
  const summary = officeOverviewHit(features, { x: 120, y: 30 }, project, 10);
  assert.deepEqual(summary.group, { center: [120, 30], count: 8 });
  assert.deepEqual([...summary.visible], ["121,31"]);
  assert.equal(officeOverviewHit(features, { x: 121, y: 31 }, project, 10).group, undefined);
});

test("offline graticule is bounded, contains only geographic lines, and skips degenerate bounds", () => {
  const lines = graticule([120, 30, 122, 32]);
  assert.ok(lines.length > 2 && lines.length <= 52);
  for (const { geometry } of lines) {
    assert.equal(geometry.type, "LineString");
    const [[x, y], [u, v]] = geometry.coordinates;
    assert.ok((x === u && y === 30 && v === 32) || (y === v && x === 120 && u === 122));
  }
  assert.deepEqual(graticule([180, 20, 180, 20]), []);
  assert.deepEqual(graticule([-180, -80, 180, 80]), []);
});

test("only transient street tiles wait for a stable zoom, never style, glyph, raster or idle requests", async () => {
  const { createZoomTileGate } = await import("../src/components/atlas/prototypes/maplibre/zoom-tiles.ts");
  const controller = new AbortController();
  const gate = createZoomTileGate(controller.signal);
  const tile = "https://tiles.openfreemap.org/planet/v1/11/20/31.pbf";
  assert.equal(gate.transform(tile, "Tile"), undefined);
  gate.noteZoom();
  assert.equal(gate.transform(tile, "Source"), undefined);
  assert.equal(gate.transform(tile + ".png", "Tile"), undefined);
  assert.equal(gate.transform("https://other.invalid/a.pbf", "Tile"), undefined);
  const queued = gate.transform(tile, "Tile");
  assert.ok(queued instanceof Promise);
  const next = gate.transform(tile + "?test", "Tile");
  controller.abort();
  assert.deepEqual(await queued, { url: tile });
  assert.deepEqual(await next, { url: tile + "?test" });
  assert.equal(gate.transform(tile, "Tile"), undefined);
  const second = createZoomTileGate(new AbortController().signal);
  second.noteZoom();
  assert.deepEqual(await second.transform(tile, "Tile"), { url: tile });
  assert.equal(second.transform(tile, "Tile"), undefined);
});

test("street gestures release parent tiles immediately without bypassing the flight gate", async () => {
  const { createZoomTileGate } = await import("../src/components/atlas/prototypes/maplibre/zoom-tiles.ts");
  const controller = new AbortController();
  let flying = false;
  const gate = createZoomTileGate(controller.signal, () => flying);
  const url = "https://tiles.openfreemap.org/planet/v1/14/13722/6694.pbf";
  gate.noteZoom(13.6);
  const pending = gate.transform(url, "Tile");
  assert.ok(pending instanceof Promise);
  gate.noteZoom(14);
  assert.equal(gate.transform(url, "Tile"), undefined);
  assert.deepEqual(await pending, { url });
  flying = true;
  gate.noteZoom(17.5);
  const flight = gate.transform(url, "Tile");
  assert.ok(flight instanceof Promise);
  controller.abort();
  assert.deepEqual(await flight, { url });
});

test("a long programmed flight does not stream each intermediate zoom on the wheel deadline", async () => {
  const { createZoomTileGate } = await import("../src/components/atlas/prototypes/maplibre/zoom-tiles.ts");
  let flying = true, sent = false;
  const gate = createZoomTileGate(new AbortController().signal, () => flying);
  const url = "https://tiles.openfreemap.org/planet/v1/11/20/31.pbf";
  const request = gate.transform(url, "Tile")!.then(result => { sent = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 290));
  assert.equal(sent, false);
  flying = false;
  assert.deepEqual(await request, { url });
});

test("a buffered local grid survives short pans without uploading on every camera change or extending beyond valid latitude", async () => {
  const { bufferedGrid } = await import("../src/components/atlas/prototypes/maplibre/local-overview.ts");
  const grid = bufferedGrid([110, 24, 111, 24.4]);
  assert.ok(grid && grid.bounds[0] < 110 && grid.bounds[2] > 111);
  assert.deepEqual(bufferedGrid([110.001, 24, 111.001, 24.4]), grid);
  const polar = bufferedGrid([100, 84, 101, 85]);
  assert.ok(polar && polar.bounds[3] <= 85.052);
  assert.equal(bufferedGrid([Number.NaN, 10, 120, 20]), undefined);
  assert.equal(bufferedGrid([121, 42, 121, 42]), undefined);
});

test("grid coordinates stay meaningful at street zoom and flip correctly at the antimeridian", () => {
  const labels = graticule([179.998, -28.004, 180.002, -28]).map(line => String(line.properties?.label));
  assert.ok(labels.includes("179.9980°E"));
  assert.ok(labels.includes("179.9980°W"));
  assert.ok(labels.includes("28.0040°S"));
  assert.ok(labels.every(label => /^\d{1,3}\.\d{4}°[NESW]$/.test(label)));
});

test("the local concept map computes the central region from bundled polygons, excludes holes and distinguishes remote borders", async () => {
  const { locateOverview } = await import("../src/components/atlas/prototypes/maplibre/local-overview.ts");
  const overviewRegionAt = (...args: Parameters<typeof locateOverview>) => locateOverview(...args)?.name ?? "";
  const { readFileSync } = await import("node:fs");
  const regions = JSON.parse(readFileSync(new URL("../src/components/atlas/geo/china-provinces-10m.geojson", import.meta.url), "utf8"));
  assert.match(overviewRegionAt(regions.features, 111.007, 24.6493), /广西/);
  assert.match(overviewRegionAt(regions.features, 111.007 - 360, 24.6493), /广西/);
  assert.equal(overviewRegionAt(regions.features, 0, 0), "");
  const withHole = [{ type: "Feature" as const, properties: { name: "测试区" }, geometry: {
    type: "Polygon", coordinates: [[[1, 1], [6, 1], [6, 6], [1, 6], [1, 1]], [[2, 2], [3, 2], [3, 3], [2, 3], [2, 2]]],
  } }];
  assert.equal(overviewRegionAt(withHole, 2.5, 2.5), "");
  assert.equal(overviewRegionAt(withHole, 4, 5), "测试区");
});

test("the local locator keeps the actual center inside the containing polygon, excluding holes and remote islands", async () => {
  const { locateOverview } = await import("../src/components/atlas/prototypes/maplibre/local-overview.ts");
  const areas = [{ type: "Feature" as const, properties: { name: "测试区" }, geometry: {
    type: "MultiPolygon", coordinates: [
      [[[1, 1], [6, 1], [6, 6], [1, 6], [1, 1]], [[2, 2], [3, 2], [3, 3], [2, 3], [2, 2]]],
      [[[151, 20], [154, 20], [154, 24], [151, 24], [151, 20]]],
    ],
  } }];
  assert.equal(locateOverview(areas, 2.2, 2.1), undefined);
  const nw = locateOverview(areas, 1.5, 5.5)!;
  const se = locateOverview(areas, 5.5 + 360, 1.5)!;
  assert.equal(nw.name, "测试区");
  assert.equal(nw.outline, se.outline);
  assert.equal(nw.outline.split("M").length, 3);
  assert.ok(nw.x < 10 && nw.y < 10 && se.x > 38 && se.y > 38);
  assert.equal(locateOverview(areas, 152, 21)!.outline.split("M").length, 2);
});

test("building zoom tracks the actual split vector tiles, keeping raster coverage unchanged", async () => {
  const { createStreetTileFailures } = await import("../src/components/atlas/prototypes/maplibre/street-tile-failures.ts");
  const canonical = { x: 109401, y: 54000, z: 17 };
  const map = {
    getMaxZoom: () => 22,
    getSource: (id: string) => ({ maxzoom: 14, tileSize: 512, type: id }),
    coveringTiles: ({ maxzoom }: { maxzoom: number }) => {
      return [{ canonical: maxzoom >= 17 ? canonical : { x: 13675, y: 6750, z: 14 } }];
    },
  };
  const failures = createStreetTileFailures(map as unknown as Parameters<typeof createStreetTileFailures>[0]);
  const tile = { tileID: { canonical } };
  failures.track("vector", tile, true);
  failures.prune();
  assert.equal(failures.active, true);
  failures.track("vector", tile, false);
  assert.equal(failures.active, false);
  failures.track("raster", { tileID: { canonical: { x: 13675, y: 6750, z: 14 } } }, true);
  failures.prune();
  assert.equal(failures.active, true);
});
