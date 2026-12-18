import assert from "node:assert/strict";
import test from "node:test";
import { frameOverview, groupOverviewPoints, moveOverview, overviewPath, pixelsPerDegree,
  projectY, unprojectY, zoomOverview, type OverviewPoint } from "../src/components/atlas/svg-overview.ts";
import type { Coordinate } from "../src/components/atlas/prototypes/types.ts";

test("2D overview keeps the geographic cursor anchor while zooming and bounds panning", () => {
  const view = { x: 104.1, y: projectY(30.6), zoom: 5 };
  const dx = 76, dy = -49;
  for (const step of [-.02, -.6, .01, 1, 9]) {
    const next = zoomOverview(view, step, dx, dy);
    assert.ok(Math.abs(next.x + dx / pixelsPerDegree(next.zoom) - (view.x + dx / pixelsPerDegree(view.zoom))) < 1e-9);
    assert.ok(Math.abs(next.y + dy / pixelsPerDegree(next.zoom) - (view.y + dy / pixelsPerDegree(view.zoom))) < 1e-9);
  }
  assert.deepEqual(moveOverview(view, 1e8, -1e8), { x: 180, y: -180, zoom: 5 });
  for (const latitude of [-85, -40, 0, 31.2, 85]) assert.ok(Math.abs(unprojectY(projectY(latitude)) - latitude) < 1e-8);
  for (const pole of [-90, 90]) assert.ok(Number.isFinite(projectY(pole)));
  assert.equal(zoomOverview(view, 100).zoom, 16);
  assert.equal(zoomOverview(view, -100).zoom, -2);
});

test("overview projection keeps islands and holes as separate closed subpaths", () => {
  const ring: Coordinate[] = [[0, 0], [4, 0], [4, 4], [0, 0]];
  const hole: Coordinate[] = [[1, .1], [2, 1], [2, .1], [1, .1]];
  const island: Coordinate[] = [[10, 0], [11, 0], [11, 1], [10, 0]];
  const path = overviewPath({ type: "Feature", id: "region", properties: { id: "region", name: "example", nameZh: "示例", labelPoint: [2, .5] },
    geometry: { type: "MultiPolygon", coordinates: [[ring, hole], [island]] } });
  assert.equal(path.match(/M/g)?.length, 3);
  assert.equal(path.match(/Z/g)?.length, 3);
  assert.doesNotMatch(path, /NaN|Infinity/);
});

test("dense coordinates stay on real anchors and do not turn into thousands of overlapping markers", () => {
  const size = { width: 390, height: 410 };
  const point = (id: string, x: number): OverviewPoint => ({
    x, y: projectY(30), city: false, bucket: { id, label: id, longitude: x, latitude: 30,
      jobIds: [id], locationIds: [id], pinCount: 1, jobCount: 1, categories: [] },
  });
  const view = frameOverview("domestic", size, [100, 29, 120, 31]);
  const points = Array.from({ length: 5000 }, (_, i) => point(String(i), i % 2 ? 100 : 120));
  const groups = groupOverviewPoints([...points, point("outside", -90)], view, size);
  assert.equal(groups.length, 2);
  assert.equal(groups[0]?.points.length, 2500);
  assert.equal(groups[1]?.points.length, 2500);
  assert.ok(groups.every(group => group.x > 44 && group.x < size.width - 44));
  assert.ok(groups.every(group => Math.abs(view.x + (group.x - size.width / 2) / pixelsPerDegree(view.zoom) - group.points[0]!.x) < 1e-8));
});
