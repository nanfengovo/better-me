import assert from "node:assert/strict";
import test from "node:test";
import type { Map as MapLibreMap } from "maplibre-gl";
import { collectStreetGround, drawStreetGround } from "../src/components/atlas/prototypes/buildings3d/street-ground.ts";
import { EARTH_CIRCUMFERENCE_M } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";

const origin = { longitude: 0, latitude: 0 }, degrees = 360 / EARTH_CIRCUMFERENCE_M;
const pt = (x: number, y: number) => [x * degrees, y * degrees];
const path = (points: number[][], properties: Record<string, unknown> = {}) => ({
  geometry: { type: "LineString", coordinates: points }, properties: { class: "minor", ...properties },
});
const poly = (rings: number[][][], kind: string) => ({ geometry: { type: "Polygon", coordinates: rings }, properties: { class: kind } });
const square = (x: number, y: number, size: number) => [pt(x, y), pt(x + size, y), pt(x + size, y + size), pt(x, y + size), pt(x, y)];
function source(layers: Record<string, unknown[]>) {
  return {
    querySourceFeatures(id: string, { sourceLayer }: { sourceLayer: string }) {
      assert.equal(id, "basemap:openmaptiles");
      return layers[sourceLayer] ?? [];
    }
  } as unknown as MapLibreMap;
}

test("only eligible ground-level roads within 1120m enter street-standing candidates", () => {
  const line = [pt(-1600, 20), pt(1600, 20)];
  const fixtures = [{ brunnel: "tunnel" }, { brunnel: "bridge" }, { layer: 1 }, { bridge: "viaduct" }, { indoor: "yes" },
  { class: "transit" }, { class: "motorway" }, { class: "trunk" }, { ramp: 1 }, { access: "private" }, { foot: "no" }];
  const data = collectStreetGround(source({
    transportation: [path(line, { width: "12 m", lanes: 4 }),
    path([pt(1500, 0), pt(1650, 0)]), ...fixtures.map((props, i) => path([pt(i, 40 + i), pt(40 + i, 42 + i)], props))]
  }), origin)!;
  assert.deepEqual(data.roads, [{ kind: "minor", path: line, halfWidth: 6 }]);
  assert.equal(data.streets.find(r => r.halfWidth === 6)?.lanes, 4);
  assert.ok(data.streets.some(r => r.distance > 1120));
  assert.deepEqual(structuredClone(data), data);
  assert.equal(collectStreetGround(source({ transportation: [path(line, { brunnel: "tunnel" })] }), origin), null);
  assert.equal(collectStreetGround(source({}), origin), null);
  const broken = { querySourceFeatures: () => [{ get geometry() { throw Error("tile unloaded"); } }] } as unknown as MapLibreMap;
  assert.equal(collectStreetGround(broken, origin), null);
});

test("opposite directions and overlapping tile fragments never double roads or bridge disconnected edges", () => {
  const a = pt(0, 0), b = pt(42, 10), c = pt(70, 10), d = pt(110, 20);
  const data = collectStreetGround(source({ transportation: [path([a, b, c]), path([c, b, a]), path([b, c, d])] }), origin)!;
  assert.deepEqual(data.roads.map(r => r.path), [[a, b, c], [c, d]]);
  const map = source({ transportation: [path([[179.998, 0], [-179.998, 0]], { class: "path", subclass: "footway" })] });
  assert.equal(collectStreetGround(map, { longitude: 180, latitude: 0 })!.roads[0]!.kind, "footway");
  assert.equal(collectStreetGround(map, origin), null);
});

test("ground polygons retain water holes and mapped plazas; buildings, points and remote layers add no surfaces", () => {
  const lake = square(15, 10, 45), island = square(25, 22, 8);
  const data = collectStreetGround(source({
    transportation: [path([pt(-40, -15), pt(80, -15)]), poly([square(-60, 20, 35)], "pedestrian"), poly([square(-10, 75, 8)], "minor")],
    water: [poly([lake, island], "lake"), poly([square(5000, 5000, 5)], "lake")], landcover: [poly([square(-30, -60, 20)], "wood")],
    landuse: [poly([square(-60, 0, 14)], "commercial")], park: [{ geometry: { type: "Point", coordinates: pt(0, 0) }, properties: {} }]
  }), origin)!;
  assert.deepEqual(data.areas.map(a => a.material).sort(), ["minor", "plaza", "water", "wood"]);
  assert.deepEqual(data.areas.find(a => a.material === "water")!.rings, [lake, island]);
  assert.throws(() => drawStreetGround(data, origin, 0, 1024), RangeError);
});

test("drawing projects north up and east right in metres and keeps intersections clear of lane markings", () => {
  const buffers: Array<{ points: number[][]; width: number; paint: unknown }> = [], transforms: number[][] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  const cssPattern = { setTransform() { } };
  const context = {
    points: [] as number[][], lineWidth: 0, strokeStyle: undefined as unknown,
    setTransform(...v: number[]) { transforms.push(v); }, setLineDash() { }, beginPath() { this.points = []; }, closePath() { },
    moveTo(x: number, y: number) { this.points.push([x, y]); }, lineTo(x: number, y: number) { this.points.push([x, y]); },
    stroke() { buffers.push({ points: this.points, width: this.lineWidth, paint: this.strokeStyle }); },
    fill() { }, fillRect() { }, putImageData() { }, createPattern() { return cssPattern; },
    createImageData(w: number, h: number) { return { data: new Uint8ClampedArray(w * h * 4) }; }
  };
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement() { return { getContext: () => context, width: 0, height: 0 }; } } });
  try {
    const cross = [
      path([pt(-60, 0), pt(-2, 0), pt(0, 0), pt(2, 0), pt(60, 0)], { class: "primary", width: 12, lanes: 2 }),
      path([pt(0, 0), pt(0, 1), pt(0, 3), pt(0, 60)], { class: "tertiary", width: 8, lanes: 2 }),
    ];
    const data = collectStreetGround(source({ transportation: cross }), origin)!;
    const canvas = drawStreetGround(data, origin, 158, 1024);
    assert.equal(canvas.width, 1024);
    assert.deepEqual(transforms[0], [1024 / 158, 0, 0, 1024 / 158, 512, 512]);
    assert.ok(buffers.some(s => s.points.some(([x, y]) => Math.abs(x!) < 0.001 && Math.abs(y! + 60) < 0.001)));
    assert.ok(buffers.some(s => s.points.some(([x, y]) => Math.abs(x! - 60) < 0.001 && Math.abs(y!) < 0.001)));
    const marking = buffers.filter(s => typeof s.paint === "string" && s.width < 0.2);
    assert.ok(marking.length > 2);
    for (const s of marking) for (const p of s.points) assert.ok(Math.hypot(p[0]!, p[1]!) >= 6.99);
  } finally { if (previous) Object.defineProperty(globalThis, "document", previous); else Reflect.deleteProperty(globalThis, "document"); }
});
