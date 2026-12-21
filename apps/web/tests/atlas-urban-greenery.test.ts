import assert from "node:assert/strict";
import test from "node:test";
import type { Map as MapLibreMap } from "maplibre-gl";
import { collectGreenery, plantCanopies } from "../src/components/atlas/prototypes/buildings3d/urban-greenery.ts";
import { EARTH_CIRCUMFERENCE_M } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";

const degree = 360 / EARTH_CIRCUMFERENCE_M;
const point = (x: number, y: number) => [x * degree, y * degree];
function rectangle(w: number, s: number, e: number, n: number) {
  return [point(w,s), point(e,s), point(e,n), point(w,n), point(w,s)];
}
function polygon(rings: number[][][], kind = "park") {
  return { properties: { class: kind }, geometry: { type: "Polygon" as const, coordinates: rings } };
}
function source(layers: Record<string, unknown[]>, missing = false) {
  const calls: string[] = [];
  const map = { querySourceFeatures(id: string, { sourceLayer }: { sourceLayer: string }) {
    assert.equal(id, "tiles");
    calls.push(sourceLayer);
    if (missing && !layers[sourceLayer]) throw Error("optional layer missing");
    return layers[sourceLayer] ?? [];
  } } as unknown as MapLibreMap;
  return { map, calls };
}

test("plants inside concave green polygons, outside holes, buildings, buffered roads and water", () => {
  const concave = [point(-600,-600), point(600,-600), point(600,0), point(250,0), point(250,600), point(-600,600), point(-600,-600)];
  const { map } = source({
    park: [polygon([concave, rectangle(-110,-100,105,90)])],
    water: [polygon([rectangle(-590,-555,-220,-260)], "lake")],
    transportation: [{ properties: { class: "primary" }, geometry: { type: "LineString", coordinates: [point(150,-650), point(150,650)] } }],
    landuse: [polygon([rectangle(-500,230,-300,480)], "pitch")],
  });
  const input = collectGreenery(map, "tiles", 0, 0, 16)!;
  const trees = plantCanopies(structuredClone(input), [polygon([rectangle(-425,0,-265,210)])]);
  assert.ok(trees.length > 70 && trees.length <= 420);
  for (const tree of trees) {
    const x = tree.longitude / degree, y = tree.latitude / degree, radius = 3.1 * tree.scale;
    assert.ok(x >= -600 && x <= 600 && y >= -600 && y <= 600 && (x <= 250 || y <= 0));
    assert.ok(x < -110 || x > 105 || y < -100 || y > 90);
    for (const [w,s,e,n] of [[-590,-555,-220,-260], [-425,0,-265,210], [-500,230,-300,480]] as const) {
      assert.ok(Math.hypot(Math.max(0,w - x,x - e), Math.max(0,s - y,y - n)) >= radius);
    }
    assert.ok(Math.abs(x - 150) >= 7 + radius);
    assert.ok(tree.scale >= 0.62 && tree.scale <= 1.5 && tree.angle >= 0 && tree.angle < 2 * Math.PI);
  }
});

test("global cells survive source duplication, tile clipping, feature order and a slight camera pan", () => {
  const left = polygon([rectangle(-290,-260,0,260)], "forest"), right = polygon([rectangle(0,-260,290,260)], "forest");
  const whole = polygon([rectangle(-290,-260,290,260)], "forest");
  const sample = (parts: unknown[], shift = 0) => collectGreenery(source({ landuse: parts }, true).map, "tiles", shift * degree, 0, 16)!;
  const original = plantCanopies(sample([whole]), []);
  assert.ok(original.length > 80);
  assert.deepEqual(plantCanopies(sample([left,right,left]), []), original);
  assert.deepEqual(plantCanopies(sample([whole], 112), []), original);
  assert.equal(sample([left,right]).fingerprint, sample([right,left,left], 2).fingerprint);
  assert.equal(new Set(original.map(t => `${t.longitude}/${t.latitude}`)).size, original.length);
});

test("only loaded eligible polygons count and a vast woodland still returns at most 420 local canopies", () => {
  const empty = source({ park: [{ properties: {}, geometry: { type: "Point", coordinates: point(0,0) } }],
    landuse: [polygon([rectangle(-400,-400,400,400)], "school")], landcover: [polygon([rectangle(5_000,5_000,6_000,6_000)], "wood")] }, true);
  assert.equal(collectGreenery(empty.map, "tiles", 0, 0, 14.4), undefined);
  assert.equal(empty.calls.length, 0);
  assert.equal(collectGreenery(empty.map, "tiles", 0, 0, 15), undefined);
  assert.ok(!empty.calls.includes("water"));
  const wood = polygon([rectangle(-6000,-6000,6000,6000)], "wood");
  const parks = source({ landcover: [wood] });
  const trees = plantCanopies(collectGreenery(parks.map, "tiles", 0, 0, 15)!, []);
  assert.equal(trees.length, 420);
  assert.ok(trees.every(t => Math.hypot(t.longitude / degree, t.latitude / degree) <= 700));
  const crowded = source({ landcover: [wood], transportation: [{ properties: { class: "path" }, geometry: {
    type: "LineString", coordinates: Array.from({ length: 18_001 }, (_, i) => point(i / 100 - 90, 0))
  } }] });
  assert.equal(collectGreenery(crowded.map, "tiles", 0, 0, 15), undefined, "an incomplete set of barriers must not be used");
});

test("a dense street network split into 1,100 short source paths keeps every obstruction and its green plots", () => {
  const parcel = polygon([rectangle(-300,-130,300,130)], "grass");
  const path = (w: number, e: number) => ({ properties: { class: "primary" }, geometry: { type: "LineString", coordinates: [point(w,0),point(e,0)] } });
  const survey = (roads: unknown[]) => collectGreenery(source({landcover: [parcel], transportation: roads}).map, "tiles", 0, 0, 16)!;
  const fragments = Array.from({ length: 1100 }, (_, i) => path(-275 + i * 0.5, -275 + (i + 1) * 0.5));
  const grouped = survey(fragments);
  assert.ok(grouped.shapes.length < 30);
  assert.equal(grouped.shapes.reduce((count, shape) => count + (shape.halfWidth >= 0 ? shape.paths.length : 0), 0), 1100);
  const trees = plantCanopies(grouped, []);
  assert.ok(trees.length >= 50);
  assert.deepEqual(trees, plantCanopies(survey([path(-275,275)]), []));
  assert.deepEqual(trees, plantCanopies(survey([...fragments].reverse()), []));
});

test("mapped grass yields a visible group of canopies while woodland remains denser", () => {
  const ring = rectangle(-75,-75,75,75);
  const count = (kind: string) => plantCanopies(collectGreenery(source({landcover: [polygon([ring], kind)]}).map, "tiles", 0, 0, 16)!, []).length;
  const lawn = count("grass");
  assert.ok(lawn >= 18 && lawn < 65);
  assert.ok(count("wood") > lawn * 2);
});

test("a park crossing the date line plants in both adjacent world edges", () => {
  const ring = [[179.997,-0.003], [-179.997,-0.003], [-179.997,0.003], [179.997,0.003], [179.997,-0.003]];
  const { map } = source({ landcover: [polygon([ring], "wood")] });
  const west = collectGreenery(map, "tiles", -180, 0, 16)!;
  const east = collectGreenery(map, "tiles", 180, 0, 16)!;
  const trees = plantCanopies(west, []);
  assert.deepEqual(plantCanopies(east, []), trees);
  assert.ok(trees.some(t => t.longitude > 179.997));
  assert.ok(trees.some(t => t.longitude < -179.997));
  assert.equal(collectGreenery(map, "tiles", 0, 0, 16), undefined);
});

test("separate parts of a MultiPolygon remain separate and optional absent layers may return undefined", () => {
  const map = { querySourceFeatures(_source: string, { sourceLayer }: { sourceLayer: string }) {
    if (sourceLayer === "landcover") return [{ properties: { class: "wood" }, geometry: { type: "MultiPolygon",
      coordinates: [[rectangle(-440,-180,-220,180)], [rectangle(220,-180,440,180)]] } }];
    if (sourceLayer === "transportation") return [{ properties: { class: "path" }, geometry: { type: "MultiLineString",
      coordinates: [[point(-325,-190),point(-325,190)], [point(325,-190),point(325,190)]] } }];
  } } as unknown as MapLibreMap;
  const trees = plantCanopies(collectGreenery(map, "tiles", 0, 0, 17)!, []);
  assert.ok(trees.some(t => t.longitude < 0) && trees.some(t => t.longitude > 0));
  for (const tree of trees) {
    const x = Math.abs(tree.longitude / degree);
    assert.ok(x >= 220 && x <= 440);
    assert.ok(Math.abs(x - 325) >= 1.8 + 3.1 * tree.scale);
  }
});

test("only the district view starts at z14 and a protected or historic designation alone does not seed urban trees", () => {
  const district = { view: "district" } as const, ring = rectangle(-70,-80,120,160);
  const named = source({ park: [polygon([ring], "historic"), polygon([ring], "protected_area")] });
  assert.equal(collectGreenery(named.map, "tiles", 0, 0, 13.99, district), undefined);
  assert.equal(named.calls.length, 0);
  assert.equal(collectGreenery(named.map, "tiles", 0, 0, 14.5, district), undefined);
  const loaded = source({ landcover: [polygon([ring], "grass")] });
  const at14 = collectGreenery(loaded.map, "tiles", 0, 0, 14, district)!;
  assert.equal(at14.view, "district");
  assert.deepEqual(loaded.calls, ["park", "landcover", "landuse", "water", "transportation"]);
  assert.equal(collectGreenery(loaded.map, "tiles", 0, 0, 14.4), undefined);
  const original = collectGreenery(loaded.map, "tiles", 0, 0, 16)!;
  assert.deepEqual(collectGreenery(loaded.map, "tiles", 0, 0, 16, { view: "street" }), original);
  assert.notEqual(at14.fingerprint, original.fingerprint);
  assert.equal(collectGreenery(source({ landcover: [polygon([ring], "wood")], landuse: [], transportation: [] }, true).map,
    "tiles", 0, 0, 14, district), undefined, "an unavailable water barrier cannot be discarded");
});

test("district crowns use the full rotated asset radius around holes, water, buildings, sport surfaces and road edges", () => {
  const plot = rectangle(-370,-300,370,300), hole = rectangle(-95,-120,-12,-20);
  const park = source({ landcover: [polygon([plot,hole], "wood")],
    water: [polygon([rectangle(28,-82,150,27)], "river")], landuse: [polygon([rectangle(-290,32,-130,110)], "track")],
    transportation: [{ properties: { class: "trunk", width: "40 m" }, geometry: { type: "LineString", coordinates: [point(-370,190),point(370,190)] } }],
  });
  const input = collectGreenery(park.map, "tiles", 0, 0, 14.4, { view: "district" })!;
  const buildings = [polygon([rectangle(110,41,245,135)])];
  const trees = plantCanopies(structuredClone(input), buildings);
  assert.equal(trees.length, 520);
  for (const tree of trees) {
    const x = tree.longitude / degree, y = tree.latitude / degree, radius = 4 * tree.scale;
    assert.ok(x >= -370 && x <= 370 && y >= -300 && y <= 300);
    assert.ok(Math.abs(y - 190) >= 20 + radius);
    for (const [w,s,e,n] of [[-95,-120,-12,-20],[28,-82,150,27],[-290,32,-130,110],[110,41,245,135]] as const) {
      assert.ok(Math.hypot(Math.max(0,w - x,x - e), Math.max(0,s - y,y - n)) >= radius);
    }
  }
  assert.deepEqual(plantCanopies(input, [polygon([new Array<number[]>(100_001)])]), []);
});

test("bounded district sampling keeps tight groves and scattered parcels stable across clipped tiles and a camera pan", () => {
  const left = polygon([rectangle(-310,-240,0,240)], "forest"), right = polygon([rectangle(0,-240,310,240)], "forest");
  function sample(parcels: unknown[], shift: number) {
    const input = collectGreenery(source({ landcover: parcels }).map, "tiles", shift * degree, 0, 14.2, { view: "district" })!;
    return plantCanopies(input, []);
  }
  const trees = sample([left,right], 0);
  assert.deepEqual(sample([polygon([rectangle(-310,-240,310,240)], "forest")], 112), trees);
  assert.deepEqual(sample([right,left,left], 0), trees);
  const xy = trees.map(t => [t.longitude / degree,t.latitude / degree] as const);
  const neighbours = xy.filter(([x,y], i) => xy.some(([a,b], j) => i !== j && Math.hypot(x-a,y-b) < 16));
  assert.ok(neighbours.length > trees.length * 0.6);
  for (const east of [-1,1]) for (const north of [-1,1]) assert.ok(xy.filter(([x,y]) => east*x > 0 && north*y > 0).length > 18);
  assert.ok(Math.max(...trees.map(t => t.scale)) - Math.min(...trees.map(t => t.scale)) > 0.52);
});

test("a clipped road tip retains its full buffer without disabling all district trees", () => {
  const plot = [polygon([rectangle(-100, -110, 100, 110)], "wood")];
  const read = (coordinates: number[][]) => collectGreenery(source({ landcover: plot, transportation: [
    { properties: { class: "trunk", width: 54 }, geometry: { type: "LineString", coordinates } }
  ] }).map, "tiles", 0, 0, 15.25, { view: "district" });
  const clipped = read([point(0, 0)]);
  assert.ok(clipped);
  const trees = plantCanopies(clipped, []);
  assert.ok(trees.length > 30);
  for (const t of trees) assert.ok(Math.hypot(t.longitude, t.latitude) / degree >= 27 + t.scale * 4);
  assert.deepEqual(trees, plantCanopies(read([point(0, 0), point(0, 0)])!, []));
  assert.equal(read([]), undefined);
  assert.equal(read([[Number.NaN, 0]]), undefined);
});
