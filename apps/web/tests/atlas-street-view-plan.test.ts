import assert from "node:assert/strict";
import test from "node:test";
import { chooseStreetStand, type StreetRoad, type StreetTarget } from "../src/components/atlas/prototypes/buildings3d/street-view-plan";
import { DEG_TO_RAD, EARTH_CIRCUMFERENCE_M, type BuildingFeatureInput } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math";

const target: StreetTarget = { longitude: 114, latitude: 23, height: 75, diameter: 24 };
function point(x: number, y: number, t = target) {
  const lng = t.longitude + x * 360 / (EARTH_CIRCUMFERENCE_M * Math.cos(t.latitude * DEG_TO_RAD));
  return [lng - 360 * Math.floor((lng + 180) / 360), t.latitude + y * 360 / EARTH_CIRCUMFERENCE_M];
}
function road(x: number, y: number, t = target, kind = "footway"): StreetRoad {
  return { kind, halfWidth: 2, path: [point(x - 3, y, t), point(x + 3, y, t)] };
}
function rectangle(x0: number, y0: number, x1: number, y1: number, t = target) {
  return [[x0,y0],[x1,y0],[x1,y1],[x0,y1],[x0,y0]].map(([x,y]) => point(x!,y!,t));
}
function polygon(rings: number[][][], height?: number): BuildingFeatureInput {
  return { geometry: { type: "Polygon", coordinates: rings }, properties: { render_height: height } };
}
const subject = polygon([rectangle(-9,-9,9,9)], 75);

test("choose an actual street centerline with a stable heading, human eye height and room for the roof", () => {
  const south = road(0,-120), north = road(0,120);
  const s = chooseStreetStand(target,[north,south],[subject],359);
  const n = chooseStreetStand(target,[south,north],[subject],180);
  assert.ok(s && n);
  assert.equal(s.road, south);
  assert.equal(s.latitude, south.path[0]![1]);
  assert.ok(s.bearing < 3 || s.bearing > 357);
  assert.equal(n.road, north);
  assert.ok(Math.abs(n.bearing - 180) < 3);
  assert.equal(s.eyeHeight, 1.7);
  const face = s.distance - target.diameter / 2;
  const roof = 90 + Math.atan2(target.height - s.eyeHeight, face) / DEG_TO_RAD;
  const base = 90 + Math.atan2(-s.eyeHeight, face) / DEG_TO_RAD;
  assert.ok(roof < s.pitch + 32.5 && base > s.pitch - 32.5);
  assert.ok(Math.abs((roof + base) / 2 - s.pitch) < 0.001);
  const lane = { ...south, kind: "tertiary", halfWidth: 8 };
  assert.equal(chooseStreetStand(target,[lane,south],[subject],0)?.road,south);
});

test("a thin blocking wall outweighs preferred bearing, unknown towers occlude and solid footprints exclude the eye", () => {
  const south = road(0,-120), north = road(0,120), wall = rectangle(-12,-60.2,12,-60);
  assert.equal(chooseStreetStand(target,[south,north],[subject,polygon([wall],65)],0)?.road,north);
  assert.equal(chooseStreetStand(target,[south],[subject,polygon([wall])],0),null);
  assert.equal(chooseStreetStand(target,[south],[subject,polygon([rectangle(-15,-128,15,-110)],8)],0),null);
  assert.equal(chooseStreetStand(target,[south],[subject,polygon([rectangle(-15,-121.5,15,-120.8)],8)],0),null);
  assert.equal(chooseStreetStand(target,[south],[subject,polygon([wall],5)],0)?.road,south);
});

test("preserve courtyards and test each MultiPolygon part independently", () => {
  const yard = rectangle(-150,-150,150,150), shell = rectangle(-205,-205,205,205);
  const footprint: BuildingFeatureInput = { geometry: { type:"MultiPolygon",
    coordinates:[[shell,yard],[rectangle(265,220,272,235)]] },properties:{render_height:40} };
  const open = road(0,-120);
  assert.equal(chooseStreetStand(target,[open],[subject,footprint],0)?.road,open);
  assert.equal(chooseStreetStand(target,[road(0,-168)],[subject,footprint],0),null);
});

test("a street can face a selected wing when the envelope centre lies in an open or enclosed courtyard", () => {
  const frame = { ...target, height: 30, diameter: Math.hypot(80, 80) };
  const [lng, lat] = point(10, -32, frame);
  const office = { ...frame, streetAnchor: { longitude: lng!, latitude: lat! } };
  const south = road(3, -245, frame);
  const u = [[-40,-40],[40,-40],[40,40],[24,40],[24,-24],[-24,-24],[-24,40],[-40,40],[-40,-40]]
    .map(([x, y]) => point(x!, y!, frame));
  const courtyard = [rectangle(-40, -40, 40, 40, frame), rectangle(-24, -24, 24, 24, frame)];
  for (const rings of [[u], courtyard]) {
    const building = polygon(rings, 30);
    assert.equal(chooseStreetStand(frame, [south], [building], 3), null, "the empty envelope centre misses the selected office");
    const stand = chooseStreetStand(office, [south], [building], 3, (x, y) => Math.abs(y + 245) < .01 && x >= -.01);
    assert.ok(stand);
    assert.equal(stand.road, south);
    assert.ok(Math.abs(stand.distance - 213.23) < .02);
    assert.ok(Math.abs(stand.bearing - 2.69) < .02);
    assert.ok(Math.abs(stand.longitude - south.path[0]![0]!) < 1e-9 && Math.abs(stand.latitude - south.path[0]![1]!) < 1e-9);
    assert.equal(chooseStreetStand(office, [south], [building], 3, (_x, y) => y > -220), null,
      "tile coverage must reject the actual road even when the target wing is closer");
    const nextDoor = rectangle(-12, -145, 18, -135, frame);
    const grouped: BuildingFeatureInput = { id: 9, properties: { height: 30 },
      geometry: { type: "MultiPolygon", coordinates: [rings, [nextDoor]] } };
    assert.equal(chooseStreetStand(office, [south], [grouped], 3), null, "another part with the same feature ID still blocks the street");
  }
  const north = road(0, 245, frame);
  const shell = polygon(courtyard, 30);
  assert.equal(chooseStreetStand(office, [north], [shell], 180)?.road, north);
  assert.equal(chooseStreetStand(office, [north], [shell, polygon([rectangle(-15,-15,15,15,frame)], 30)], 180), null,
    "an unrelated pavilion inside the courtyard is an occluder");
  assert.equal(chooseStreetStand(office, [south], [], 3), null, "a missing selected footprint cannot confirm the wing");
});

test("respect the range and field-of-view limits, reject plazas and avoid inventing a missing street", () => {
  const tower = { ...target, height:599.1, diameter:88 };
  assert.ok(chooseStreetStand(tower,[road(0,-710,tower)],[],0));
  assert.equal(chooseStreetStand(tower,[road(0,-320,tower)],[],0),null);
  assert.equal(chooseStreetStand(tower,[road(0,-1121,tower)],[],0),null);
  assert.equal(chooseStreetStand(target,[road(0,-120,target,"plaza")],[subject],0),null);
  assert.equal(chooseStreetStand(target,[{ ...road(0,-120),halfWidth:48 }],[subject],0),null);
  assert.equal(chooseStreetStand(target,[],[],0),null);
  assert.equal(chooseStreetStand({ ...target,longitude:NaN },[road(0,-120)],[],0),null);
  assert.equal(chooseStreetStand(target,[{kind:"path",halfWidth:1,path:[point(0,-125),[NaN,12],point(0,-95)]}],[],0),null);
});

test("clip long road segments at the search radius and unwrap geometries at the date line", () => {
  const t = { ...target,longitude:179.9998,latitude:32 };
  const crossing = { kind:"minor",halfWidth:3,path:[point(-4000,-120,t),point(4000,-120,t)] };
  const s = chooseStreetStand(t,[crossing],[polygon([rectangle(-12,-12,12,12,t)],75)],0);
  assert.ok(s && s.road===crossing);
  assert.ok(s.distance>=119 && s.distance<130);
  const east = road(130,0,t);
  const across = chooseStreetStand(t,[east],[],270);
  assert.ok(across && across.longitude<0 && Math.abs(across.bearing-270)<0.01);
});

test("a mapped spire's narrow source part cannot put the eye inside its wider rendered landmark", () => {
  const tower = { ...target,longitude:114.050355,latitude:22.53664 };
  const other = { ...target,longitude:tower.longitude,latitude:point(0,135,tower)[1]! };
  const part: BuildingFeatureInput = { ...polygon([rectangle(-3,-3,3,3,tower)],600),id:14724660962 };
  const underModel = road(24,0,tower);
  assert.ok(chooseStreetStand(other,[underModel],[{ ...part,id:1 }],0));
  assert.equal(chooseStreetStand(other,[underModel],[part],0),null);
});

test("verified source parts of the viewed tower cannot occlude one another", () => {
  const tower = {longitude:114.050355,latitude:22.53664,height:599.1,diameter:124.5};
  const shell = { ...polygon([rectangle(-3,-3,3,3,tower)],600),id:14724660962 };
  const facade = { ...polygon([rectangle(-18,-40,18,-24,tower)],480),id:14724660562 };
  const approach = road(0,-890,tower);
  assert.equal(chooseStreetStand(tower,[approach],[facade,shell],0)?.road,approach);
  assert.equal(chooseStreetStand(tower,[approach],[{...facade,id:123},shell],0),null);
});

test("a clear spire does not outrank an unobstructed facade on the opposite street", () => {
  const tower = { ...target, height: 180, diameter: 80 };
  const shape = polygon([rectangle(-30, -30, 30, 30, tower)], tower.height);
  const south = road(0, -280, tower), north = road(0, 280, tower);
  // The middle sightline passes a gap. A tower just to its side hides most of
  // one vertical edge, even though it lies outside the axis's five-degree sector.
  for (const sign of [-1, 1]) {
    const x0 = sign < 0 ? -24 : 15, x1 = sign < 0 ? -15 : 24;
    const wall = rectangle(x0, -47, x1, -39, tower);
    assert.equal(chooseStreetStand(tower, [south, north], [shape, polygon([wall], 145)], 0)?.road, north);
    assert.equal(chooseStreetStand(tower, [south, north], [shape, polygon([wall], 6)], 0)?.road, south);
    assert.equal(chooseStreetStand(tower, [south], [shape, polygon([wall], 145)], 0)?.road, south,
      "one partly hidden edge can still be used when there is no clearer public street");
  }
  const centralWall = polygon([rectangle(-7, -65, 7, -60, tower)], 145);
  assert.equal(chooseStreetStand(tower, [south, north], [shape, centralWall], 0, (_x, y) => y < 0), null,
    "an uncovered street or central obstruction cannot become a fallback");
});

test("an end-on narrow building does not borrow the full diagonal as its facade width", () => {
  const building = { ...target, height: 95, diameter: 90 };
  const thin = polygon([rectangle(-4, -44, 4, 44, building)], building.height);
  const south = road(0, -200, building), north = road(0, 200, building);
  const nextDoor = polygon([rectangle(12, -65, 25, -58, building)], 90);
  assert.equal(chooseStreetStand(building, [south, north], [thin, nextDoor], 0)?.road, south);
});

test("long approaches to broad towers favour a higher roof angle while slimmer and shorter towers retain a street view", () => {
  for (const [height, diameter, expected] of [[630, 165, 43], [600, 124, 36], [390, 113, 36]] as const) {
    const tower = { ...target, height, diameter };
    const distanceAt = (angle: number) => tower.diameter / 2 + (tower.height - 1.7) / Math.tan(angle * DEG_TO_RAD);
    const streets = [road(0, -distanceAt(36), tower), road(0, -distanceAt(43), tower)];
    const stand = chooseStreetStand(tower, streets, [], 0);
    assert.ok(stand);
    const angle = Math.atan2(tower.height - stand.eyeHeight, stand.distance - tower.diameter / 2) / DEG_TO_RAD;
    assert.ok(Math.abs(angle - expected) < 0.2);
    assert.equal(stand.eyeHeight, 1.7);
  }
});
