import assert from "node:assert/strict";
import test from "node:test";
import type { Map as MapLibreMap } from "maplibre-gl";
import { EARTH_CIRCUMFERENCE_M, type BuildingFeatureInput } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { collectStreetGround } from "../src/components/atlas/prototypes/buildings3d/street-ground.ts";
import type { StreetProp } from "../src/components/atlas/prototypes/buildings3d/street-planting.ts";
import { STREET_FAR_METRES } from "../src/components/atlas/prototypes/buildings3d/street-edge.ts";
import { pavingFilter } from "../src/components/atlas/prototypes/buildings3d/street-paving.ts";
import { shadeStreetGround } from "../src/components/atlas/prototypes/buildings3d/street-shading.ts";
import type { StreetStand, StreetTarget } from "../src/components/atlas/prototypes/buildings3d/street-view-plan.ts";

const metres = EARTH_CIRCUMFERENCE_M / 360, origin = { longitude: 179.999, latitude: 32.1 };
const east = metres * Math.cos(origin.latitude * Math.PI / 180);
const pt = (x: number, y: number) => [((origin.longitude + x / east + 540) % 360) - 180, origin.latitude + y / metres];
const rect = (w: number, s: number, e: number, n: number) => [pt(w, s), pt(e, s), pt(e, n), pt(w, n), pt(w, s)];
const target: StreetTarget = { longitude: pt(310, 220)[0]!, latitude: pt(310, 220)[1]!, diameter: 40, height: 220 };
const stand: StreetStand = { ...origin, road: { kind: "minor", path: [pt(-150, 0), pt(150, 0)], halfWidth: 6 },
  bearing: 56, pitch: 102, distance: 375, eyeHeight: 3 };
function prop(model: StreetProp["model"], x: number, y: number): StreetProp {
  const [longitude, latitude] = pt(x, y);
  return { model, longitude: longitude!, latitude: latitude!, scale: 1, angle: 0 };
}
function ground() {
  const poly = (kind: string, rings: number[][][]) => ({ properties: { class: kind }, geometry: { type: "Polygon", coordinates: rings } });
  const layers: Record<string, unknown[]> = {
    transportation: [{ properties: { class: "minor", width: 12, sidewalk: "both" }, geometry: { type: "LineString", coordinates: stand.road.path } }],
    landcover: [poly("grass", [rect(30, 6, 50, 20)])],
    water: [poly("lake", [rect(55, 4, 85, 45), rect(66, 14, 80, 35)]), poly("river", [rect(76, 28, 94, 60)])],
  };
  const map = { querySourceFeatures: (_: string, { sourceLayer }: { sourceLayer: string }) => layers[sourceLayer] ?? [] } as unknown as MapLibreMap;
  return collectStreetGround(map, origin)!;
}

type PathPart = { op: string; values: number[] };
function capture(size: number) {
  const transforms: number[][] = [], gradients: number[][] = [], scales: number[][] = [], fills: { paint: unknown; box: number[] }[] = [];
  const strokes: { width: number; path: PathPart[] }[] = [], clips: { rule?: string; path: PathPart[] }[] = [], rotations: number[] = [];
  let path: PathPart[] = [], saved = 0;
  const context = {
    fillStyle: undefined as unknown, lineWidth: 0,
    save() { saved++; }, restore() { saved--; }, setLineDash() {}, translate() {},
    rotate(n: number) { rotations.push(n); }, scale(...v: number[]) { scales.push(v); }, setTransform(...v: number[]) { transforms.push(v); },
    createRadialGradient(...v: number[]) { gradients.push(v); return { addColorStop() {} }; },
    fillRect(...v: number[]) { fills.push({ paint: this.fillStyle, box: v }); },
    beginPath() { path = []; }, closePath() {}, rect(...values: number[]) { path.push({ op: "rect", values }); },
    moveTo(...values: number[]) { path.push({ op: "move", values }); }, lineTo(...values: number[]) { path.push({ op: "line", values }); },
    clip(rule?: string) { clips.push({ rule, path: path.slice() }); }, stroke() { strokes.push({ width: this.lineWidth, path: path.slice() }); }
  };
  const canvas = { width: size, height: size, getContext: () => context } as unknown as HTMLCanvasElement;
  return { canvas, transforms, gradients, fills, strokes, clips, rotations, scales, saved: () => saved };
}
const approx = (value: number, expected: number, tolerance = 1e-5) => assert.ok(Math.abs(value - expected) < tolerance, `${value} ~= ${expected}`);

test("local contacts align across the date line in the eye-centred and target-centred textures", () => {
  const near = capture(1024), far = capture(2048);
  shadeStreetGround(near.canvas, far.canvas, ground(), stand, target, [prop("PlaneTree", 12, 8.15), prop("StreetLamp", 120, -7)], []);
  assert.equal(near.gradients.length, 1);
  assert.equal(far.gradients.length, 2);
  approx(near.gradients[0]![0]!, 12); approx(near.gradients[0]![1]!, -8.15);
  approx(near.gradients[0]![5]!, 1.65); approx(far.gradients[1]![5]!, 0.56);
  const ratio = Math.cos(target.latitude * Math.PI / 180) / Math.cos(stand.latitude * Math.PI / 180);
  approx(near.transforms[0]![4]!, 512); approx(near.transforms[0]![5]!, 512);
  approx(far.transforms[0]![0]!, 2048 / STREET_FAR_METRES * ratio);
  approx(far.transforms[0]![4]!, 1024 - 310 * 2048 / STREET_FAR_METRES * ratio);
  approx(far.transforms[0]![5]!, 1024 + 220 * 2048 / STREET_FAR_METRES);
  assert.equal(near.saved(), 0); assert.equal(far.saved(), 0);
});

test("tree beds occur on clear mapped kerbs; grass, water, travel lanes and isolated open ground get no bed", () => {
  const near = capture(1024), far = capture(2048);
  const sites = [prop("PlaneTree", 10, 8.15), prop("PlaneTree", 40, 8.15), prop("PlaneTree", 60, 8.15),
    prop("PlaneTree", -25, 4.9), prop("PlaneTree", -30, 42), prop("StreetLamp", -15, -7)];
  shadeStreetGround(near.canvas, far.canvas, ground(), stand, target, sites, []);
  assert.equal(near.rotations.length, 1); approx(near.rotations[0]!, 0);
  assert.equal(far.rotations.length, 1);
  assert.equal(near.gradients.length, 6);
  const grates = (c: ReturnType<typeof capture>) => c.fills.filter(f => f.box[3] === .11);
  assert.equal(grates(near).length, 10);
  assert.equal(grates(far).length, 0);
  assert.equal(grates(near).filter(f => f.box[2] === .41).length, 6);
  assert.ok(near.fills.every(f => f.box[2]! <= 3.3 && f.box[3]! <= 3.3));
  assert.equal(near.clips.filter(c => c.rule === "evenodd").length, 3);
  assert.equal(far.clips.filter(c => c.rule === "evenodd").length, 2);
  assert.ok(far.clips.some(c => c.path.filter(p => p.op === "move").length === 2));
  const kerb = near.strokes.find(s => s.width === 0.07)!;
  assert.ok(kerb.path.length > 20);
  assert.ok(kerb.path.every(p => Math.abs(p.values[1]!) > 6 && Math.abs(p.values[1]!) < 7.7));
  assert.ok(!far.strokes.some(s => s.width === 0.07));
});

test("facade shading follows only nearby ground-floor walls, and very large or distant outlines do not fill the texture", () => {
  const near = capture(1024), far = capture(2048);
  const building = (rings: number[][][], props: Record<string, unknown> = {}): BuildingFeatureInput =>
    ({ properties: props, geometry: { type: "Polygon", coordinates: rings } });
  const buildings = [building([rect(-40, 24, -30, 38)], { render_height: 28 }),
    building([rect(8, 32, 28, 50)], { render_height: 36, render_min_height: 4 }),
    building([rect(6, -50, 23, -20)], { hide_3d: true }), building([rect(1900, 1200, 2000, 1280)]),
    building([new Array<number[]>(1_000_001)])];
  shadeStreetGround(near.canvas, far.canvas, ground(), stand, target, [], buildings);
  for (const canvas of [near, far]) {
    const bands = canvas.strokes.filter(s => s.width >= 0.6);
    assert.deepEqual(bands.map(s => s.width), [3.5, 1.75, 0.64]);
    assert.equal(bands[0]!.path.length, 8);
    assert.ok(bands.every(s => s.path.every(p => p.values[0]! < -29 && p.values[1]! < -23)));
    assert.deepEqual(canvas.gradients, []); assert.deepEqual(canvas.fills, []);
  }
});

test("bench occlusion uses its long lateral axis and a softly enlarged footprint in both metric frames", () => {
  const near = capture(1024), far = capture(2048);
  const bench = { ...prop("Bench", 12, -9), angle: Math.PI / 3 };
  shadeStreetGround(near.canvas, far.canvas, ground(), stand, target, [bench], []);
  for (const view of [near,far]) {
    assert.deepEqual(view.rotations, [-bench.angle]);
    assert.deepEqual(view.scales, [[0.76,1.84]]);
    assert.deepEqual(view.gradients, [[0,0,0,0,0,1]]);
    assert.equal(view.fills.length, 1);
    assert.ok(view.clips.some(c => c.rule === "evenodd"));
    assert.equal(view.saved(), 0);
  }
});

test("street textures use bounded anisotropy and retain standard mip filtering when unsupported", () => {
  for (const [limit, lowPower, expected] of [[null, false, 0], [NaN, false, 0], [1, false, 0], [4, false, 4],
    [16, false, 8], [16, true, 2]] as const) {
    const calls: number[][] = [];
    let probes = 0;
    const gl = {
      TEXTURE_2D: 1,
      getExtension(name: string) {
        assert.equal(name, "EXT_texture_filter_anisotropic");
        probes++;
        return limit === null ? null : { TEXTURE_MAX_ANISOTROPY_EXT: 2, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 3 };
      },
      getParameter(param: number) { assert.equal(param, 3); return limit; },
      texParameterf(...values: number[]) { calls.push(values); }
    } as unknown as WebGL2RenderingContext;
    const apply = pavingFilter(gl, lowPower);
    apply();
    apply();
    assert.equal(probes, 1);
    assert.deepEqual(calls, expected ? [[1, 2, expected], [1, 2, expected]] : []);
  }
});
