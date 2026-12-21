import assert from "node:assert/strict";
import test from "node:test";
import type { Map as AtlasMap } from "maplibre-gl";
import { pickedGround, rememberGroundFrame } from "../src/components/atlas/prototypes/maplibre/ground-pick";

function example(horizontal = 1) {
  const width = 1200, height = 800, d = Math.PI / 180, scale = 100;
  const sphere = new Float64Array(16), flat = new Float64Array(16);
  sphere[0] = sphere[5] = scale;
  sphere[15] = flat[15] = 1;
  flat[0] = 2 * Math.PI * scale * horizontal;
  flat[5] = -2 * Math.PI * scale;
  flat[12] = -Math.PI * scale * horizontal + .005;
  flat[13] = Math.PI * scale - .003;
  const host = { clientWidth: width, clientHeight: height };
  const camera = { zoom: 11.5, pitch: 48, terrain: false, calls: 0 };
  const unproject = ([x, y]: [number, number]) => {
    camera.calls++;
    const b = Math.asin((1 - 2 * y / height) / scale);
    return { lng: Math.asin((2 * x / width - 1) / (scale * Math.cos(b))) / d, lat: b / d };
  };
  const map = {
    getProjection: () => ({ type: "globe" }), getTerrain: () => camera.terrain,
    getContainer: () => host, getCenter: () => ({ lng: 0, lat: 0 }),
    getBearing: () => 0, getPitch: () => camera.pitch, getZoom: () => camera.zoom, unproject,
  } as unknown as AtlasMap;
  const projection = { mainMatrix: sphere, fallbackMatrix: flat, projectionTransition: .5, clippingPlane: [0, 0, 1, 0] } as unknown as
    NonNullable<Parameters<typeof rememberGroundFrame>[1]>;
  // Independent analytic forward projection of an off-centre point.
  const target = { lng: -.27, lat: .18 }, a = d * target.lng, b = d * target.lat;
  const x = width / 2 * (1 + .5 * (scale * (Math.sin(a) * Math.cos(b) + horizontal * a) + .005));
  const y = height / 2 * (1 - .5 * (scale * (Math.sin(b) + Math.asinh(Math.tan(b))) - .003));
  const event = { point: { x, y }, lngLat: unproject([x, y]) } as Parameters<typeof pickedGround>[1];
  camera.calls = 0;
  return { camera, map, projection, event, target, host, sphere };
}

test("manual and commute ground picks follow the blended rendered pixel instead of the unblended inverse", () => {
  const { camera, map, projection, event, target, sphere } = example();
  assert.ok(Math.abs(event.lngLat.lng - target.lng) > .001);
  rememberGroundFrame(map, projection);
  sphere.fill(0); // The renderer can recycle its matrix after every pass.
  const result = pickedGround(map, event);
  assert.ok(Math.abs(result.lng - target.lng) < 1e-7 && Math.abs(result.lat - target.lat) < 1e-7);
  assert.equal(camera.calls, 0, "a spherical inverse cannot solve the blended image alone");
  assert.ok(Math.abs(event.lngLat.lng - target.lng) > .001, "native events remain unchanged");
  rememberGroundFrame(map);
  assert.equal(pickedGround(map, event), event.lngLat);
});

test("ground close to the horizon is selected even if the native inverse clamps to the sky", () => {
  const { map, projection, event, target } = example(.4);
  map.unproject = () => { throw new Error("sky"); };
  event.lngLat.lng += .4;
  event.lngLat.lat += .71;
  rememberGroundFrame(map, projection);
  const result = pickedGround(map, event);
  assert.ok(Math.abs(result.lng - target.lng) < 1e-7 && Math.abs(result.lat - target.lat) < 1e-7);
});

test("flat, spherical, terrain, resized and stale cameras retain native point selection", () => {
  for (const reason of ["flat", "globe", "terrain", "resized", "moved", "other"]) {
    const { camera, map, projection, event, host } = example();
    rememberGroundFrame(map, projection);
    if (reason === "flat" || reason === "globe") rememberGroundFrame(map, { ...projection, projectionTransition: reason === "flat" ? 0 : 1 });
    if (reason === "terrain") camera.terrain = true;
    if (reason === "resized") host.clientWidth++;
    if (reason === "moved") camera.pitch++;
    assert.equal(pickedGround(reason === "other" ? example().map : map, event), event.lngLat);
    assert.equal(camera.calls, 0);
  }
});

test("backside, singular or invalid projections cannot persist an outlier", () => {
  for (const reason of ["back", "singular", "behind-camera", "invalid"]) {
    const { map, projection, event, sphere } = example();
    if (reason === "back") projection.clippingPlane[3] = -2;
    if (reason === "singular") {
      sphere.fill(0);
      sphere[15] = 1;
      projection.fallbackMatrix = projection.mainMatrix;
    }
    if (reason === "behind-camera") sphere[15] = -2;
    if (reason === "invalid") event.point.x = NaN;
    rememberGroundFrame(map, projection);
    assert.equal(pickedGround(map, event), event.lngLat);
  }
});

test("Shanghai near the horizon follows the visible ground when the globe alone misses it", () => {
  // MapLibre 6.15 projection data captured from a 1200 × 800 browser at z11.99.
  const map = {
    getProjection: () => ({ type: "globe" }), getTerrain: () => null,
    getContainer: () => ({ clientWidth: 1200, clientHeight: 800 }),
    getCenter: () => ({ lng: 121.5, lat: 31.23 }),
    getZoom: () => 11.99, getPitch: () => 78, getBearing: () => 0,
  } as unknown as AtlasMap;
  rememberGroundFrame(map, {
    mainMatrix: new Float64Array([
      -405080.6875, 722451.4375, -226380.046875, -226379.75,
      0, 796513.375, 282437.375, 282437.03125,
      -661031.625, -442718.8125, 138725.875, 138725.6875,
      0, -1137501.75, 81793.59375, 81794.4921875,
    ]),
    fallbackMatrix: new Float64Array([
      4165331.825981542, 0, 0, 0,
      0, -1299031.7741352704, -2037157.289513124, -2037154.6659220036,
      0, 6111463.99776601, -433011.1490399312, -433010.5913784234,
      -3488465.4042595415, 530790.9094052779, 833591.7049658209, 833591.6314085074,
    ]),
    clippingPlane: [0.7304209550747848, 0.5158848682692276, -0.4476025369437499, -0.9993522121921964],
    projectionTransition: 0.009999999999999787,
  } as unknown as NonNullable<Parameters<typeof rememberGroundFrame>[1]>);
  const result = pickedGround(map, {
    point: { x: 1155.16532, y: 184.30565 },
    lngLat: { lng: 122.51860610608855, lat: 32.929430517059814 },
  } as Parameters<typeof pickedGround>[1]);
  assert.ok(Math.hypot((result.lng - 122.12359203) * 95_100, (result.lat - 32.22160228) * 111_320) < 1);
});
