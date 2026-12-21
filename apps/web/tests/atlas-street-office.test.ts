import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Map as MapLibreMap } from "maplibre-gl";
import { PbfWriter } from "pbf";
import { buildArchitecturalChunk } from "../src/components/atlas/prototypes/buildings3d/architectural-chunk-builder.ts";
import { LANDMARKS, landmarkMaterialSeed } from "../src/components/atlas/prototypes/buildings3d/city-landmarks.ts";
import { readStaticMesh, type StaticModels } from "../src/components/atlas/prototypes/buildings3d/landmark-mesh.ts";
import { planDistrict, StreetOfficeUnavailable, type DistrictRequest } from "../src/components/atlas/prototypes/buildings3d/street-district.ts";
import { prepareStreetDistrict, prepareStreetScene } from "../src/components/atlas/prototypes/buildings3d/street-scene.ts";
import { createStreetTileWindow, type StreetFeature, type StreetSource } from "../src/components/atlas/prototypes/buildings3d/street-tiles.ts";
import { officeFootprints, officeVolumeUpdater, volumeFilter, type OfficeVolume } from "../src/components/atlas/prototypes/maplibre/building-depth.ts";
import type { Building3DWorkerRequest } from "../src/components/atlas/prototypes/building-3d-worker.ts";

const cell = { x: 8192, y: 8192, z: 14 };
function coord(u: number, v: number): [number, number] {
  return [(cell.x + u / 4096) / 16384 * 360 - 180,
    Math.atan(Math.sinh(Math.PI * (1 - 2 * (cell.y + v / 4096) / 16384))) * 180 / Math.PI];
}
function rectangle(u: number, v: number, r: number) {
  return [coord(u-r,v-r), coord(u+r,v-r), coord(u+r,v+r), coord(u-r,v+r), coord(u-r,v-r)];
}
function building(u: number, height: number, radius = 16) {
  return { id: u, geometry: { type: "Polygon" as const, coordinates: [rectangle(u, 2048, radius)] },
    properties: { render_height: height } };
}
const [longitude, latitude] = coord(2048, 2048);
const pin = { longitude, latitude };
const office = building(2048, 70), neighbour = building(2190, 14);
const target = officeFootprints(pin, [office]).volume!;
const street: StreetFeature = { id: 6, geometry: { type: "LineString", coordinates: [coord(1948,2240), coord(2148,2240)] },
  properties: { class: "path" } };
const input = { target, bearing: 0, zoom: 13.7, filter: volumeFilter };
function source(features: StreetFeature[]): StreetSource {
  return { querySourceFeatures: (_source, { sourceLayer }) => sourceLayer === "building" ? features : sourceLayer === "transportation" ? [street] : [] };
}

test("a retained 70 m job footprint at z13.7 cannot open a street scene containing only the 14 m neighbour", async () => {
  let zoom = 15;
  let retained: OfficeVolume | null = null;
  const map = { ...source([neighbour]), getZoom: () => zoom, getBearing: () => 0, getPitch: () => 65, getFilter: () => volumeFilter,
    getBounds: () => ({ contains: () => true }), getSource: () => ({ setData() {} }), project: () => [80,80],
    queryRenderedFeatures: () => zoom === 15 ? [office] : [neighbour] } as unknown as MapLibreMap;
  const update = officeVolumeUpdater(map, volume => { retained = volume; });
  const props = { mode: "global" as const, buckets: [], selectedJobId: "synthetic",
    focus: { ...pin, jobId: "synthetic", precision: "address" as const } };
  update(props);
  zoom = 13.7; update(props);
  assert.deepEqual(retained, target);
  await assert.rejects(prepareStreetScene(map, retained!, new AbortController().signal), StreetOfficeUnavailable);
  const replacing = { ...map, ...source([office]), getFilter: () => undefined } as unknown as MapLibreMap;
  await assert.rejects(prepareStreetScene(replacing, retained!, new AbortController().signal), StreetOfficeUnavailable);
});

test("the actual office roof must occur at the verified position and height after filtering", () => {
  assert.equal(planDistrict(source([neighbour, office]), input).features.length, 2);
  const grouped = { id: 8, geometry: { type: "MultiPolygon" as const, coordinates: [building(2180,70).geometry.coordinates, building(2240,70).geometry.coordinates] },
    properties: { render_height: 70 } };
  const hole = { id: 9, geometry: { type: "Polygon" as const, coordinates: [rectangle(2048,2048,16), rectangle(2048,2048,5)] }, properties: { height: 70 } };
  for (const features of [[], [building(2048,14), grouped], [grouped], [hole], [{ ...office, properties: { height: 70, hide_3d: true } }],
    [building(2048,14), { ...office, properties: { render_height: 70, render_min_height: 70 } }]]) {
    assert.throws(() => planDistrict(source(features), input), StreetOfficeUnavailable);
  }
  const base = building(2048,14);
  assert.ok(planDistrict(source([base, { ...office, properties: { render_height: 70, render_min_height: 14 } }]), input));
});

// A real z14 vector tile with one 19 m-wide office and a ground-level footway.
function tileBytes() {
  const pbf = new PbfWriter();
  function layer(name: string, key: string, value: string | number, type: number, geometry: number[]) {
    pbf.writeMessage(3, (_, row) => {
      row.writeVarintField(15, 2); row.writeStringField(1, name); row.writeVarintField(5, 4096);
      row.writeMessage(2, (_feature, f) => {
        f.writeVarintField(1, 7); f.writePackedVarint(2, [0, 0]); f.writeVarintField(3, type); f.writePackedVarint(4, geometry);
      }, null);
      row.writeStringField(3, key);
      row.writeMessage(4, (_value, v) => {
        if (typeof value === "number") v.writeVarintField(5, value);
        else v.writeStringField(1, value);
      }, null);
    }, null);
  }
  layer("building", "render_height", 70, 3, [9,4064,4064,26,64,0,0,64,63,0,15]);
  layer("transportation", "class", "path", 2, [9,3896,4480,10,400,0]);
  return Uint8Array.from(pbf.finish()).buffer;
}

type TileHandler = (e: { data: DistrictRequest }) => void;
let tileHandler: TileHandler | undefined;
async function workers(t: TestContext, models?: StaticModels) {
  const calls: string[] = [];
  type Request = DistrictRequest | Building3DWorkerRequest;
  const scope = { postMessage: (_result: unknown) => {}, onmessage: tileHandler };
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, "self"), oldWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "self", { configurable: true, value: scope });
  t.after(() => {
    if (oldSelf) Object.defineProperty(globalThis, "self", oldSelf); else Reflect.deleteProperty(globalThis, "self");
    if (oldWorker) Object.defineProperty(globalThis, "Worker", oldWorker); else Reflect.deleteProperty(globalThis, "Worker");
  });
  await import("../src/components/atlas/prototypes/buildings3d/street-tile-worker.ts");
  tileHandler = scope.onmessage;
  class LocalWorker {
    onmessage?: (event: { data: unknown }) => void;
    terminate() {}
    postMessage(request: Request) {
      const done = (result: unknown) => this.onmessage?.({ data: result });
      if ("tiles" in request) {
        calls.push("native");
        scope.postMessage = done;
        scope.onmessage!({ data: request });
      } else {
        calls.push("mesh");
        done({ chunk: buildArchitecturalChunk(request.features, request.originLng, request.originLat, request.maxBuildings, models) });
      }
    }
  }
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: LocalWorker });
  t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected network request"); });
  return calls;
}

test("a cached native tile repairs a stale or mesh-clipped office at coarse zoom and obeys the active filter", async t => {
  const calls = await workers(t);
  const owner = new AbortController();
  const cache = createStreetTileWindow(owner.signal);
  const signal = new AbortController().signal;
  const run = (map: StreetSource) => prepareStreetDistrict(map as MapLibreMap, input, signal);
  const coarse = source([neighbour]), clipped = source([building(2048,70,.25), building(2190,70)]);
  cache.attach(coarse); cache.attach(clipped);
  cache.remember("https://tiles.openfreemap.org/planet/synthetic/14/8192/8192.pbf", tileBytes());
  const recovered = await run(coarse);
  assert.deepEqual(calls.splice(0), ["native", "mesh"]);
  assert.ok(recovered.chunk.solidVertexCount > 0);
  assert.equal(recovered.features[0]?.properties?.render_height, 70);
  const shell = { ...office, geometry: { type: "Polygon" as const, coordinates: [rectangle(2048,2048,16), rectangle(2048,2048,6)] } };
  const wing = coord(2048, 2060);
  const wingTarget = officeFootprints({ longitude: wing[0], latitude: wing[1] }, [shell]).volume!;
  assert.ok(wingTarget.streetAnchor);
  assert.ok((await prepareStreetDistrict(source([shell]) as MapLibreMap, { ...input, target: wingTarget }, signal)).chunk.solidVertexCount);
  assert.deepEqual(calls.splice(0), ["mesh"]);
  // The tiny clipped polygon contains the pin, but mesh preparation drops it.
  // A different 70 m roof 85 m away must not certify that first mesh.
  await run(clipped);
  assert.deepEqual(calls.splice(0), ["mesh", "native", "mesh"]);
  await assert.rejects(prepareStreetDistrict(coarse as MapLibreMap, { ...input, filter: ["==", ["get", "render_height"], 14] }, signal), StreetOfficeUnavailable);
  assert.deepEqual(calls.splice(0), ["native"]);
  owner.abort();
  await assert.rejects(run(coarse), StreetOfficeUnavailable);
  assert.deepEqual(calls, []);
});

test("a catalogued tower needs its verified source part and rendered model, even when the axis lies outside that part", async t => {
  const site = LANDMARKS.find(tower => tower.name === "ShanghaiTower")!;
  const degrees = 360 / 40075016.69;
  const point = (east: number, north: number) => [site.longitude + east * degrees / Math.cos(site.latitude * Math.PI / 180), site.latitude + north * degrees];
  const geo = { type: "Polygon" as const, coordinates: [[[5,5],[15,5],[15,15],[5,15],[5,5]].map(([x, y]) => point(x!, y!))] };
  const part = { id: site.parts[0]!, geometry: geo, properties: { render_height: 588 } };
  const path: StreetFeature = { id: 5, geometry: { type: "LineString", coordinates: [point(-6,-850),point(6,-850)] }, properties: { class: "path" } };
  const towerMap = (f: typeof part): StreetSource => ({
    querySourceFeatures: (_source, { sourceLayer }) => sourceLayer === "building" ? [f] : sourceLayer === "transportation" ? [path] : [],
  });
  const towerInput = { ...input, target: { longitude: site.longitude, latitude: site.latitude, height: site.height,
    diameter: Math.hypot(...site.size), landmarkSeed: landmarkMaterialSeed(site) } };
  assert.equal(planDistrict(towerMap(part), towerInput).features[0]?.properties?.render_height, 588);
  assert.throws(() => planDistrict(towerMap({ ...part, id: 107 }), towerInput), StreetOfficeUnavailable);
  const models: StaticModels = new Map();
  await workers(t, models);
  const prepare = () => prepareStreetDistrict(towerMap(part) as MapLibreMap, towerInput, new AbortController().signal);
  await assert.rejects(prepare(), StreetOfficeUnavailable);
  const file = new URL("../src/components/atlas/prototypes/buildings3d/landmarks/ShanghaiTower.glb", import.meta.url);
  models.set(site.name, readStaticMesh(Uint8Array.from(await readFile(file)).buffer));
  const { chunk } = await prepare();
  assert.deepEqual(chunk.landmarkSeeds, [landmarkMaterialSeed(site)]);
  let top = 0;
  for (let i = 2; i < chunk.solidVertices.length; i += 14) top = Math.max(top, chunk.solidVertices[i]!);
  assert.ok(Math.abs(top - 632) < 1);
});

test("a same-height half of the same office cannot certify a lost off-centre address", async t => {
  const calls = await workers(t);
  const signal = new AbortController().signal;
  const lot = (end: number) => ({ id: 65, properties: { render_height: 20 },
    geometry: { type: "Polygon" as const, coordinates: [[coord(1973,2028), coord(end,2028), coord(end,2068), coord(1973,2068), coord(1973,2028)]] } });
  const [lng, lat] = coord(2107, 2048);
  const address = { longitude: lng, latitude: lat };
  const full = lot(2123), west = lot(2056);
  const volume = officeFootprints(address, [full]).volume!;
  assert.ok(Math.abs(volume.longitude - longitude) < 1e-10);
  assert.equal(volume.streetAnchor, undefined, "an ordinary building still frames on its own axis");
  assert.equal(officeFootprints(address, [west]).volume, null);
  const footway = { ...street, geometry: { type: "LineString" as const, coordinates: [coord(1948,2360), coord(2148,2360)] } };
  const run = (features: StreetFeature[]) => {
    const map: StreetSource = { querySourceFeatures: (_, options) => options.sourceLayer === "transportation"
      ? [footway] : source(features).querySourceFeatures(_, options) };
    return prepareStreetDistrict(map as MapLibreMap, { ...input, target: volume }, signal);
  };
  assert.ok((await run([full])).chunk.solidVertexCount);
  assert.deepEqual(calls.splice(0), ["mesh"]);
  await assert.rejects(run([west]), StreetOfficeUnavailable);
  assert.deepEqual(calls, [], "the address is checked before requesting any mesh");
  await assert.rejects(run([west, building(2107, 20, .25)]), StreetOfficeUnavailable);
  assert.deepEqual(calls, ["mesh"], "a dropped sliver must also fail the rendered-roof check");
});
