import assert from "node:assert/strict";
import test from "node:test";
import { DEG_TO_RAD, EARTH_CIRCUMFERENCE_M } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { planDistrict } from "../src/components/atlas/prototypes/buildings3d/street-district.ts";
import type { StreetFeature, StreetSource } from "../src/components/atlas/prototypes/buildings3d/street-tiles.ts";
import { planStreetTrack, streetStandAt, type StreetTrack } from "../src/components/atlas/prototypes/buildings3d/street-track.ts";
import type { StreetStand, StreetTarget } from "../src/components/atlas/prototypes/buildings3d/street-view-plan.ts";

type Point = [number, number];
type Center = Pick<StreetTarget, "longitude" | "latitude">;
const metres = EARTH_CIRCUMFERENCE_M / 360;
const here = { longitude: 0, latitude: 0 };
const open = () => true;
const wrap = (x: number) => x - 360 * Math.floor((x + 180) / 360);
const close = (a: number, b: number, tolerance = .0001) => assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`);
function coord(x: number, y: number, at: Center = here): Point {
  return [wrap(at.longitude + x / (metres * Math.cos(at.latitude * DEG_TO_RAD))), at.latitude + y / metres];
}
function standing(path: Point[], at = here, bearing = 0): StreetStand {
  return { ...at, bearing, distance: 100, pitch: 105, eyeHeight: 1.7,
    road: { kind: "footway", halfWidth: 1.5, path: path.map(([x, y]) => coord(x, y, at)) } };
}
function sample(track: StreetTrack, offset: number): Point {
  return track.points[(offset - track.min) * 2]!;
}
function sameTrack(forward: StreetTrack | undefined, reversed: StreetTrack | undefined) {
  assert.ok(forward && reversed);
  close(forward.min, reversed.min); close(forward.max, reversed.max);
  for (let i = 0; i < forward.points.length; i++) {
    close(forward.points[i]![0], reversed.points[i]![0]);
    close(forward.points[i]![1], reversed.points[i]![1]);
  }
}

test("missing, collapsed, unwalkable, remote or over-budget polylines keep a stationary view", () => {
  for (const path of [[], [[0, 0]], [[0, 0], [0, 0]], [[0, 0], [2.9, 0]], [[-30, 1], [30, 1]]] as Point[][]) {
    assert.equal(planStreetTrack(standing(path), open), undefined);
  }
  const stand = standing([[-50, 0], [50, 0]]);
  const bad = (path: number[][], kind = "footway") => ({ ...stand, road: { ...stand.road, kind, path } });
  assert.equal(planStreetTrack(bad([...stand.road.path, [NaN, 0]]), open), undefined);
  assert.equal(planStreetTrack(bad(stand.road.path, "motorway"), open), undefined);
  assert.equal(planStreetTrack(bad(Array(20_001).fill([0, 0])), open), undefined);
  assert.equal(planStreetTrack(stand, () => false), undefined);
  assert.equal(planStreetTrack(stand, x => Math.abs(x) < 2.95), undefined);
  const distant = bad([[179.9999, 0], [-179.9999, 0]]);
  assert.equal(planStreetTrack(distant, open), undefined, "a date-line path on the opposite hemisphere cannot run through the stand");
});

test("a track stays within thirty metres each way and stops at the first clearance gap on each side", () => {
  const stand = standing([[-5000, 0], [5000, 0]]);
  let checks = 0;
  const track = planStreetTrack(stand, () => { checks++; return true; })!;
  assert.deepEqual([track.min, track.max, track.points.length], [-30, 30, 121]);
  assert.ok(checks <= 125);
  const clipped = planStreetTrack(stand, x => !(x > 5.1 && x < 9) && !(x < -8.1 && x > -12))!;
  assert.deepEqual([clipped.min, clipped.max], [-8, 5]);
  for (let i = clipped.min; i <= clipped.max; i += .5) {
    const [x, y] = sample(clipped, i);
    close(x, i); close(y, 0);
  }
});

test("a single-sided road exactly on the minimum or maximum length includes its endpoint", () => {
  const origin = { longitude: 1, latitude: 23 };
  for (const length of [3, 30]) {
    const stand = standing([[0, 0], [length, 0]], origin);
    const track = planStreetTrack(stand, open);
    assert.ok(track);
    assert.deepEqual([track.min, track.max], [0, length]);
    close(sample(track, length)[0], length);
  }
});

test("travel follows a road around the corner in either vertex order, including a stand exactly at the bend", () => {
  const path: Point[] = [[-65, 0], [8, 0], [8, 45]];
  const first = planStreetTrack(standing(path), open)!;
  sameTrack(first, planStreetTrack(standing([...path].reverse()), open));
  for (const step of [-18, 2, 8, 9.5, 27.5]) {
    const [x, y] = sample(first, step);
    close(x, Math.min(step, 8)); close(y, Math.max(0, step - 8));
  }
  for (const legs of [[[-15, 0], [0, 0], [0, -15]], [[-14, 0], [0, 0], [0, -24]]] as Point[][]) {
    sameTrack(planStreetTrack(standing(legs), open), planStreetTrack(standing([...legs].reverse()), open));
  }
});

test("a date-line move interpolates arc distance, keeps the wing in view and clamps at both ends", () => {
  const eye = { longitude: 179.99998, latitude: 32 };
  const stand = standing([[-70, 0], [70, 0]], eye);
  const track = planStreetTrack(stand, open)!;
  sameTrack(track, planStreetTrack({ ...stand, road: { ...stand.road, path: [...stand.road.path].reverse() } }, open));
  const tracked = { ...stand, track };
  const [longitude, latitude] = coord(0, 90, eye), [ax, ay] = coord(8, 95, eye);
  const target = { longitude, latitude, diameter: 28, height: 44, streetAnchor: { longitude: ax, latitude: ay } };
  for (const offset of [-125, -9.75, 12.25, 125]) {
    const expected = Math.max(-30, Math.min(30, offset));
    const pose = streetStandAt(target, tracked, offset);
    const [x, y] = coord(expected, 0, eye);
    close(wrap(pose.longitude - x), 0, 1e-10); close(pose.latitude, y, 1e-10);
    const dx = wrap(ax - x) * metres * Math.cos(latitude * DEG_TO_RAD), dy = (ay - y) * metres;
    close(pose.distance, Math.hypot(dx, dy));
    close(wrap(pose.bearing - Math.atan2(dx, dy) / DEG_TO_RAD), 0);
    assert.ok(pose.bearing >= 0 && pose.bearing < 360 && pose.pitch > 90);
    assert.strictEqual(pose.road, stand.road);
  }
  assert.ok(streetStandAt(target, tracked, 12.25).longitude < 0);
  for (const zero of [0, NaN, Infinity]) assert.strictEqual(streetStandAt(target, tracked, zero), tracked);
  assert.strictEqual(streetStandAt(target, stand, 10), stand);
});

const office: StreetTarget = { longitude: 0, latitude: .002, height: 70, diameter: 20 };
const approach = -(office.diameter / 2 + office.height / Math.tan(36 * DEG_TO_RAD));
function ring(at: Center, x0: number, y0: number, x1: number, y1: number) {
  return [coord(x0, y0, at), coord(x1, y0, at), coord(x1, y1, at), coord(x0, y1, at), coord(x0, y0, at)];
}
let featureId = 1000;
function polygon(rings: Point[][], properties: Record<string, string | number>): StreetFeature {
  return { id: featureId++, geometry: { type: "Polygon", coordinates: rings }, properties };
}
function district(target = office, y = approach, options: {
  buildings?: StreetFeature[]; water?: StreetFeature[]; tile?: StreetFeature["tile"]; roadProperties?: StreetFeature["properties"]; path?: Point[]; bank?: number;
} = {}) {
  const buildings = options.buildings ?? [polygon([ring(target, -6, -6, 6, 6)], { render_height: target.height })];
  const path: Point[] = options.path ?? [[-65, y], [0, y], [65, y]];
  const layers: Record<string, StreetFeature[]> = {
    building: options.tile ? buildings.map(building => ({ ...building, tile: options.tile })) : buildings,
    transportation: [{ id: 1, geometry: { type: "LineString", coordinates: path.map(([x, north]) => coord(x, north, target)) },
      properties: options.roadProperties ?? { class: "path", subclass: "footway" } },
      ...(options.bank === undefined ? [] : [{ id: 2, geometry: { type: "LineString" as const,
        coordinates: [-65, 0, 65].map(x => coord(x, options.bank!, target)) }, properties: { class: "path", subclass: "footway" } }])],
    water: options.water ?? [],
  };
  const map: StreetSource = { querySourceFeatures: (_source, { sourceLayer }) => layers[sourceLayer] ?? [] };
  return planDistrict(map, { target, bearing: 0, zoom: 17 }).stand;
}

test("the district stops travel before a nearby building and a separate building blocking the view", () => {
  const full = district().track!;
  assert.deepEqual([full.min, full.max], [-30, 30]);
  const subject = polygon([ring(office, -6, -6, 6, 6)], { render_height: 70 });
  const facade = polygon([ring(office, -16, approach - 4, -12, approach + 3)], { render_height: 6 });
  const across = polygon([ring(office, 7, approach / 2 - 1, 10, approach / 2 + 1)], { render_height: 75 });
  const stand = district(office, approach, { buildings: [subject, facade, across] });
  assert.ok(stand.track);
  close(stand.longitude, office.longitude, 1e-8);
  assert.ok(stand.track.min >= -10.5 && stand.track.min <= -9);
  assert.ok(stand.track.max >= 12 && stand.track.max <= 14.5);
  const broad = district(office, approach, { buildings: [subject, facade], roadProperties: { class: "service", width: 16 } });
  assert.ok(broad.track);
  assert.ok(broad.track.min >= -8 && broad.track.min <= -7.5,
    `the moving eye keeps the service road's four-metre wall clearance: ${broad.track.min}`);
});

test("a rail respects missing tile coverage even when the source carries the entire street polyline", () => {
  const target = { ...office, longitude: -46 / (metres * Math.cos(office.latitude * DEG_TO_RAD)) };
  const track = district(target, approach, { tile: { z: 14, x: 8191, y: 8191 } }).track!;
  assert.equal(track.min, -30);
  assert.ok(track.max >= 13 && track.max <= 14.5, `eastern tile edge has a 32 m safety margin: ${track.max}`);
});

test("standing position skips roads over water or touching the bank, and declines the scene without a dry alternative", () => {
  const dry = approach - 22;
  for (const south of [approach - 8, approach + .8]) {
    const water = [polygon([ring(office, -90, south, 90, approach + 10)], { class: "lake" })];
    const found = district(office, approach, { water, bank: dry });
    close((found.latitude - office.latitude) * metres, dry);
    assert.deepEqual([found.track?.min, found.track?.max], [-30, 30]);
    assert.throws(() => district(office, approach, { water }), /没有视野开阔/);
  }
});

test("native district water stops travel at the bank and lets it continue on an island inside a water polygon", () => {
  const creek = polygon([ring(office, 12, approach - 5, 16, approach + 5)], { class: "river" });
  const bank = district(office, approach, { water: [creek] }).track!;
  assert.equal(bank.min, -30);
  assert.ok(bank.max >= 10.5 && bank.max <= 11);
  const island = polygon([ring(office, -55, approach - 30, 55, approach + 30),
    ring(office, -40, approach - 8, 40, approach + 8)], { class: "lake" });
  const dry = district(office, approach, { water: [island] }).track!;
  assert.deepEqual([dry.min, dry.max], [-30, 30]);
});

test("starting to move toward an offset wing preserves the pitch used when entering street view", () => {
  const [x, y] = coord(0, 32, office);
  const target = { ...office, height: 30, diameter: Math.hypot(80, 80), streetAnchor: { longitude: x, latitude: y } };
  const shell = polygon([ring(target, -40, -40, 40, 40), ring(target, -24, -24, 24, 24)], { render_height: 30 });
  const stand = district(target, -245, { buildings: [shell] });
  assert.ok(stand.track);
  const next = streetStandAt(target, stand, .001);
  close(next.distance, stand.distance, .002); close(next.pitch, stand.pitch, .001);
});

test("moving toward or away from a courtyard wing respects the full building's near and far limits", () => {
  const shell = polygon([ring(office, -40, -40, 40, 40), ring(office, -24, -24, 24, 24)], { render_height: 30 });
  for (const wing of [32, -32]) {
    const [longitude, latitude] = coord(0, wing, office);
    const target = { ...office, height: 30, diameter: Math.hypot(80, 80), streetAnchor: { longitude, latitude } };
    const path: Point[] = wing > 0 ? [[0, -240], [0, -208], [0, -180]] : [[0, -320], [0, -285], [0, -270]];
    const stand = district(target, 0, { buildings: [shell], path });
    assert.ok(stand.track);
    const end = streetStandAt(target, stand, wing > 0 ? 30 : -30);
    const fromCenter = (target.latitude - end.latitude) * metres;
    if (wing > 0) {
      assert.ok(fromCenter >= target.diameter / .56 && fromCenter < target.diameter / .56 + .51);
    } else {
      assert.ok(fromCenter <= target.diameter * 2.6 && fromCenter > target.diameter * 2.6 - .51);
    }
  }
});
