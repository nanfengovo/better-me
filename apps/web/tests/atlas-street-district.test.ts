import assert from "node:assert/strict";
import test from "node:test";
import { EARTH_CIRCUMFERENCE_M } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { planDistrict } from "../src/components/atlas/prototypes/buildings3d/street-district.ts";
import type { StreetSource } from "../src/components/atlas/prototypes/buildings3d/street-tiles.ts";
import { officeFootprints, officeFrame } from "../src/components/atlas/prototypes/maplibre/building-depth.ts";

test("a confirmed office wing opens the street district and keeps road geometry relative to the building frame", () => {
  const degrees = 360 / EARTH_CIRCUMFERENCE_M;
  const coord = (east: number, north: number) => [east * degrees, north * degrees];
  const shell = [[-40,-40],[40,-40],[40,40],[24,40],[24,-24],[-24,-24],[-24,40],[-40,40],[-40,-40]]
    .map(([x, y]) => coord(x!, y!));
  const building = { id: 7, geometry: { type: "Polygon" as const, coordinates: [shell] }, properties: { render_height: 30 } };
  const street = { id: 8, geometry: { type: "LineString" as const, coordinates: [coord(0,-245), coord(6,-245)] },
    properties: { class: "path", subclass: "footway" } };
  const source: StreetSource = { querySourceFeatures: (_source, { sourceLayer }) =>
    sourceLayer === "building" ? [building] : sourceLayer === "transportation" ? [street] : [] };
  const pin = { longitude: 10 * degrees, latitude: -32 * degrees, jobId: "synthetic" };
  const hit = officeFootprints(pin, [building]).volume;
  assert.ok(hit);
  const input = structuredClone({ target: officeFrame(hit), bearing: 3, zoom: 17 });
  const result = planDistrict(source, input);
  assert.equal(result.stand.road.kind, "footway");
  assert.ok(Math.abs(result.stand.distance - 213.23) < .02);
  assert.deepEqual(result.ground.origin, { longitude: 0, latitude: 0 });
  assert.deepEqual(result.stand.road.path, street.geometry.coordinates);
  assert.equal(result.features.length, 1);
  assert.throws(() => planDistrict(source, { ...input, target: { ...input.target, streetAnchor: undefined, officePin: undefined } }), /所选办公楼/);
});
