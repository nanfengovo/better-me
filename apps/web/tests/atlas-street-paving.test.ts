import assert from "node:assert/strict";
import test from "node:test";
import { streetTangent } from "../src/components/atlas/prototypes/buildings3d/street-paving.ts";
import type { StreetStand } from "../src/components/atlas/prototypes/buildings3d/street-view-plan.ts";

type Point = [east: number, north: number];

function standAt(longitude: number, latitude: number, line: Point[]): StreetStand {
  const metersPerDegree = 40075016.69 / 360;
  const path = line.map(([east, north]) => {
    const lng = longitude + east / (metersPerDegree * Math.cos(latitude * Math.PI / 180));
    return [lng - 360 * Math.floor((lng + 180) / 360), latitude + north / metersPerDegree];
  });
  return { longitude, latitude, road: { kind: "footway", halfWidth: 2, path },
    bearing: 198, pitch: 108, distance: 80, eyeHeight: 1.7 };
}

function close(actual: Point, expected: Point) {
  assert.ok(Math.abs(Math.hypot(...actual) - 1) < 1e-8);
  assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < 1e-7,
    "expected [" + expected.join(", ") + "], received [" + actual.join(", ") + "]");
}

function reversed(stand: StreetStand): StreetStand {
  return { ...stand, road: { ...stand.road, path: [...stand.road.path].reverse() } };
}

test("paving follows the nearest point along the polyline in metres, even when its nearest vertex is on another leg", () => {
  const dir: Point = [.6, .8];
  const along = (s: number, n: number): Point => [dir[0] * s - dir[1] * n, dir[1] * s + dir[0] * n];
  // Last segment passes half a metre from the stand; its endpoints are 40 m away.
  const stand = standAt(12, 63, [along(1, 2), along(1, 8), along(40, 8), along(40, .5), along(-40, .5)]);
  close(streetTangent(stand), dir);
  close(streetTangent(reversed(stand)), dir);
  close(streetTangent({ ...stand, bearing: 77 }), dir);
});

test("reversing the same crossing of the date line leaves the east/north paving axis unchanged", () => {
  const stand = standAt(179.99995, 67, [[-40, 30], [40, -30]]);
  assert.ok(stand.road.path[0]![0]! > 179 && stand.road.path[1]![0]! < -179);
  close(streetTangent(stand), [.8, -.6]);
  close(streetTangent(reversed(stand)), [.8, -.6]);
  const wrappedStand = { ...stand, longitude: stand.longitude - 360 };
  close(streetTangent(wrappedStand), [.8, -.6]);
});

test("at an exact bend the longer adjacent segment wins and equal-length ties survive reversed point order", () => {
  const bend = standAt(0, 0, [[0, -15], [0, 0], [40, 0]]);
  close(streetTangent(bend), [1, 0]);
  close(streetTangent(reversed(bend)), [1, 0]);
  const square = standAt(0, 0, [[0, -20], [0, 0], [20, 0]]);
  const normal = streetTangent(square);
  close(streetTangent(reversed(square)), normal);
});

test("empty, coincident and invalid paths have a finite fallback while valid remaining geometry still supplies its own axis", () => {
  for (const path of [[], [[0, 0]], [[0, 0], [0, 0]], [[NaN, 5], [Infinity, 0]]] as Point[][]) {
    close(streetTangent(standAt(0, 45, path)), [1, 0]);
  }
  const mixed = standAt(0, 45, [[0, 0], [0, 0], [NaN, 4], [2, -5], [2, -5], [2, 12]]);
  close(streetTangent(mixed), [0, 1]);
  close(streetTangent(reversed(mixed)), [0, 1]);
});
