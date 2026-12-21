import assert from "node:assert/strict";
import test from "node:test";
import type { Map as MapLibreMap } from "maplibre-gl";
import { EARTH_CIRCUMFERENCE_M, type BuildingFeatureInput } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { collectStreetGround } from "../src/components/atlas/prototypes/buildings3d/street-ground.ts";
import { streetPlanting, type StreetProp } from "../src/components/atlas/prototypes/buildings3d/street-planting.ts";
import type { StreetStand } from "../src/components/atlas/prototypes/buildings3d/street-view-plan.ts";

const metres = EARTH_CIRCUMFERENCE_M / 360, center = { longitude: 0, latitude: 0 };
const pt = (x: number, y: number) => [x / metres, y / metres];
const xy = (p: StreetProp) => [p.longitude * metres, p.latitude * metres] as const;
const rect = (w: number, s: number, e: number, n: number) => [pt(w, s), pt(e, s), pt(e, n), pt(w, n), pt(w, s)];
const line = (path: number[][], width = 12, kind = "primary") => ({
  properties: { class: kind, width }, geometry: { type: "LineString", coordinates: path },
});
const way = line([pt(-220, 0), pt(220, 0)]);
const stand: StreetStand = { ...center, pitch: 106, bearing: 90, eyeHeight: 3, distance: 550,
  road: { kind: "primary", halfWidth: 6, path: way.geometry.coordinates } };
function ground(roads = [way], water: number[][][][] = [], grass: number[][][][] = [], plazas: number[][][][] = []) {
  const map = { querySourceFeatures: (_: string, { sourceLayer }: { sourceLayer: string }) => {
    if (sourceLayer === "transportation") return roads;
    if (sourceLayer === "water") return water.map(rings => ({ properties: { class: "lake" }, geometry: { type: "Polygon", coordinates: rings } }));
    if (sourceLayer === "landcover") return grass.map(rings => ({ properties: { class: "grass" }, geometry: { type: "Polygon", coordinates: rings } }));
    if (sourceLayer === "landuse") return plazas.map(rings => ({ properties: { class: "square" }, geometry: { type: "Polygon", coordinates: rings } }));
    return [];
  } } as unknown as MapLibreMap;
  return collectStreetGround(map, center)!;
}

test("a mapped avenue has metre-spaced curb rows and lamps aimed across the curb; the eye and subject axis stay clear", () => {
  const props = streetPlanting(ground(), stand, []);
  const trees = props.filter(p => p.model === "PlaneTree"), lamps = props.filter(p => p.model === "StreetLamp");
  assert.ok(trees.length >= 24 && trees.length <= 48);
  assert.ok(lamps.length >= 4 && lamps.length <= 18);
  for (const side of [-1, 1]) assert.ok(trees.filter(tree => Math.sign(tree.latitude) === side).length > 8);
  for (const prop of props) {
    const [x, y] = xy(prop), tree = prop.model === "PlaneTree";
    assert.ok(Math.hypot(x, y) <= 160.000001);
    assert.ok(Math.hypot(x, y) >= (tree ? 8.5 : 6) - 0.000001);
    const verge = Math.abs(y) - 6;
    assert.ok(verge >= 0.9 && verge <= 2.2);
    if (x > 0) assert.ok(Math.abs(y) >= (tree ? prop.scale * 3 : 0.75) + 1 + 0.047 * x - 1e-7);
    if (!tree) assert.ok(-Math.sign(y) * Math.sin(prop.angle) > 0.99999);
  }
  for (let i = 0; i < trees.length; i++) {
    for (const other of trees.slice(i + 1)) {
      const [x, y] = xy(trees[i]!), [u, v] = xy(other);
      assert.ok(Math.hypot(x - u, y - v) >= 7.2 - 1e-7);
    }
  }
});

test("reversed and split source features give identical street positions, sizes and lamp orientations", () => {
  const whole = streetPlanting(ground(), stand, []);
  const split = ground([line([pt(220, 0), pt(0, 0)]), line([pt(0, 0), pt(-220, 0)])]);
  const round = (props: StreetProp[]) => props.map(p => [p.model, ...xy(p).map(n => n.toFixed(4)), p.scale.toFixed(8),
    Math.sin(p.angle).toFixed(5), Math.cos(p.angle).toFixed(5)].join(",")).sort();
  assert.deepEqual(round(streetPlanting(structuredClone(split), { ...stand }, [])), round(whole));
});

test("intersections, cross streets, water and building footprints exclude props and enclosed courtyards stay usable", () => {
  const road = line([pt(-220, 0), pt(28, 0), pt(220, 0)]);
  const cross = line([pt(28, -210), pt(28, 0), pt(28, 210)], 10);
  const data = ground([road, cross], [[rect(-100, 3, -35, 25)]]);
  const building: BuildingFeatureInput = { geometry: { type: "MultiPolygon", coordinates: [
    [rect(-155, -31, -51, -2), rect(-135, -19, -92, -3.5)], [rect(70, 4, 110, 44)],
  ] } };
  const props = streetPlanting(data, { ...stand, bearing: 0 }, [building]);
  assert.ok(props.length >= 24);
  for (const p of props) {
    const [x, y] = xy(p), radius = p.model === "PlaneTree" ? p.scale * 3 : 0.75;
    assert.ok(Math.hypot(x - 28, y) >= 10 - 1e-6);
    assert.ok(Math.abs(y) > 6 && Math.abs(x - 28) > 5);
    assert.ok(x < -100 - radius || x > -35 + radius || y < 3 - radius || y > 25 + radius);
    assert.ok(x < 70 - radius || x > 110 + radius || y < 4 - radius || y > 44 + radius);
  }
  const courtyard: BuildingFeatureInput = { geometry: { type: "Polygon", coordinates: [
    rect(-202, -30, -35, 32), rect(-142, -21, -89, 20),
  ] } };
  const inside = streetPlanting(ground([line([pt(-185, 0), pt(-46, 0)])]), stand, [courtyard]);
  assert.ok(inside.length >= 3);
  for (const p of inside) {
    const [x, y] = xy(p);
    assert.ok(x > -142 && x < -89 && y > -21 && y < 20);
  }
});

test("no curb is invented for an inundated block, an empty source or an ineligible road", () => {
  const flooded = ground([way], [[rect(-240, -240, 240, 240)]]);
  assert.deepEqual(streetPlanting(flooded, stand, []), []);
  assert.deepEqual(streetPlanting({ ...flooded, areas: [], streets: [], roads: [] }, stand, []), []);
  const roads = ground([way, line([pt(-150, 40), pt(150, 40)], 20, "motorway")]);
  assert.ok(streetPlanting(roads, stand, []).every(p => Math.abs(xy(p)[1]) < 10));
});

test("trees prefer a mapped grass verge and fit a narrower opposite curb only when the crown clears the facade", () => {
  const data = ground([way], [], [[rect(-180, 9, 180, 18)]]);
  const frontage: BuildingFeatureInput = { geometry: { type: "Polygon", coordinates: [rect(-170, -28, 170, -10.7)] } };
  const trees = streetPlanting(data, stand, [frontage]).filter(p => p.model === "PlaneTree");
  assert.ok(trees.some(p => xy(p)[1] > 9));
  assert.ok(trees.some(p => Math.abs(xy(p)[1] + 7) < 1e-6));
  for (const tree of trees) {
    const y = xy(tree)[1];
    if (y < 0) assert.ok(y - 3 * tree.scale >= -10.55 - 1e-6);
  }
});

test("a mapped one-sided sidewalk stays on its source side when the polyline runs west", () => {
  const data = ground([line([pt(200, 0), pt(-200, 0)])]);
  for (const street of data.streets) street.sidewalk = "left";
  const props = streetPlanting(data, stand, []);
  assert.ok(props.length > 10);
  assert.ok(props.every(p => p.latitude < 0));
});

test("sparse full-sized benches face into a wide mapped footway and retain passage, furniture and camera-rail clearance", () => {
  const walk = line([pt(-125, 0), pt(125, 0)], 7, "pedestrian");
  const scene = ground([walk]), props = streetPlanting(scene, stand, []), benches = props.filter(p => p.model === "Bench");
  assert.ok(benches.length >= 2 && benches.length <= 8);
  assert.ok(benches.some(p => { const [x,y] = xy(p); return x > 0 && Math.abs(y) < 0.85*x && Math.hypot(x,y) < 8; }));
  const sameSeats = (p: StreetProp[]) => p.filter(p => p.model === "Bench").map(s => [s.longitude,s.latitude,s.angle].map(v => v.toFixed(7)).join("/")).sort();
  assert.deepEqual(sameSeats(streetPlanting(ground([line([pt(125,0),pt(0,0)], 7,"pedestrian"),line([pt(0,0),pt(-125,0)], 7,"pedestrian")]), stand, [])), sameSeats(props));
  for (const [i, bench] of benches.entries()) {
    const [x,y] = xy(bench);
    assert.equal(bench.scale, 1);
    assert.ok(Math.hypot(x,y) >= 3.6 && Math.hypot(x,y) <= 90.001);
    assert.ok(Math.abs(y) + 0.39 < 3.5 && Math.abs(y) - 0.39 > 0.72);
    assert.ok(Math.sin(bench.angle) * Math.sign(y) < -0.9999);
    for (const p of [...props.filter(p => p.model !== "Bench"), ...benches.slice(i + 1)]) {
      const [u,v] = xy(p);
      assert.ok(Math.hypot(u-x,v-y) >= (p.model === "Bench" ? 25 : p.model === "PlaneTree" ? 3.55 : 2.5) - 1e-6);
    }
  }
  const [x,y] = xy(benches[0]!);
  const rail: StreetStand = { ...stand, track: { min: 0, max: 10, points: [[0,0],[x,y]] } };
  for (const p of streetPlanting(scene, rail, []).filter(p => p.model === "Bench")) {
    const [a,b] = xy(p), t = Math.min(1, Math.max(0, (a*x+b*y)/(x*x+y*y)));
    assert.ok(Math.hypot(a-t*x,b-t*y) >= 1.44 - 1e-6);
  }
});

test("whole plaza seats stay on dry pavement, clear of corners, buildings and holes, with their fronts toward the square", () => {
  const water = rect(17,9,75,20), hole = rect(-23,16,-8,29), shell = rect(-76,9,76,42);
  const scene = ground([way], [[water]], [], [[shell,hole]]);
  const building: BuildingFeatureInput = { geometry: { type: "Polygon", coordinates: [rect(-42,30,-24,46)] } };
  const benches = streetPlanting(scene, stand, [building]).filter(s => s.model === "Bench");
  assert.ok(benches.length > 0);
  const reversed = ground([way], [[water]], [], [[[...shell].reverse(),[...hole].reverse()]]);
  assert.deepEqual(streetPlanting(reversed, stand, [building]).filter(s => s.model === "Bench"), benches);
  for (const bench of benches) {
    const [x,y] = xy(bench), fx = Math.cos(bench.angle), fy = Math.sin(bench.angle);
    for (const [u,v] of [[-76,9],[-76,42],[76,9],[76,42]]) assert.ok(Math.hypot(x-u!,y-v!) > 4.49);
    for (const along of [-1.34,1.34]) for (const front of [-0.39,0.39,1.5]) {
      const a = x - fy*along + fx*front, b = y + fx*along + fy*front;
      assert.ok(a > -76 && a < 76 && b > 9 && b < 42);
      assert.ok(a < -23 || a > -8 || b < 16 || b > 29);
      assert.ok(a < 17 || a > 75 || b < 9 || b > 20);
      assert.ok(a < -42 || a > -24 || b < 30 || b > 46);
    }
  }
});

test("ordinary shoulders, narrow or cycle-only ways and sidewalks without space for furniture get no bench", () => {
  for (const [kind, width] of [["footway",1.8],["minor",12],["cycleway",7]] as const) {
    const g = ground([line([pt(-130,0),pt(130,0)],width,kind)]);
    for (const road of g.streets) road.sidewalk = "both";
    assert.ok(streetPlanting(g, stand, []).every(p => p.model !== "Bench"), kind);
  }
  const sidewalk = ground([line([pt(-75,8),pt(75,8)], 2.4, "sidewalk")]);
  const seats = streetPlanting(sidewalk, { ...stand, bearing: 0 }, []).filter(p => p.model === "Bench");
  assert.ok(seats.length > 0);
  for (const p of seats) {
    const fromAxis = Math.abs(xy(p)[1] - 8);
    assert.ok(1.2 + fromAxis - 0.39 >= 1.44 && fromAxis + 0.39 <= 1.2);
  }
  const lawn = [[rect(-130,-45,130,45)]];
  assert.ok(streetPlanting(ground([way], [], lawn), stand, []).every(p => p.model !== "Bench"));
  const parkPath = ground([line([pt(-90,8),pt(90,8)],4.8,"pedestrian")], [], lawn);
  assert.ok(streetPlanting(parkPath, stand, []).some(p => p.model === "Bench"));
});
