import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Box3, Mesh, MeshStandardMaterial, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { buildArchitecturalChunk } from "../src/components/atlas/prototypes/buildings3d/architectural-chunk-builder.ts";
import { LANDMARKS, landmarkForPolygon } from "../src/components/atlas/prototypes/buildings3d/city-landmarks.ts";
import { loadVisibleModels, readStaticMesh, type StaticModels } from "../src/components/atlas/prototypes/buildings3d/landmark-mesh.ts";
import { lngLatToMercatorXY, mercatorUnitsPerMeterAtLat, type BuildingFeatureInput } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { appendModel } from "../src/components/atlas/prototypes/buildings3d/place-model.ts";
import { Float32Builder } from "../src/components/atlas/prototypes/buildings3d/polygon-triangulator.ts";

const directory = new URL("../src/components/atlas/prototypes/buildings3d/landmarks/", import.meta.url);
// Approximate tip height and map-aligned footprint spans in metres, independent of the registry.
const dimensions: Record<string, [number, number, number]> = {
  PingAn: [599, 76, 76], KK100: [442, 59, 48], SpringBamboo: [392.5, 73, 73],
  CivicCenter: [90, 490, 154], ShanghaiTower: [632, 105, 98], WorldFinancialCenter: [492, 68, 75],
  JinMao: [421, 78, 78], OrientalPearl: [468, 99, 90], EmpireState: [443.2, 140, 115], Canopy: [8.65, 6, 6],
  PlaneTree: [9.97, 6.38, 5.69], StreetLamp: [7.33, 2.33, .48], Bench: [.95, .78, 2.68],
};
const roles: Record<string, number> = { Glass: 2, Metal: 3, Stone: 4, Roof: 5, Light: 6, Leaf: 7, Wood: 8, Foliage: 9 };
const bytes = async (name: string) => Uint8Array.from(await readFile(new URL(name + ".glb", directory))).buffer;

test("all nine buildings, street furniture and trees have metre-scale, bounded, indexed material geometry in both loaders", async () => {
  assert.deepEqual([...LANDMARKS.map(x => x.name), "Canopy", "PlaneTree", "StreetLamp", "Bench"].sort(), Object.keys(dimensions).sort());
  for (const [name, [height, width, depth]] of Object.entries(dimensions)) {
    const buffer = await bytes(name), parts = readStaticMesh(buffer);
    const { scene } = await new GLTFLoader().parseAsync(buffer, "");
    const meshes: Mesh[] = [];
    scene.traverse(obj => { if (obj instanceof Mesh) meshes.push(obj); });
    assert.equal(parts.length, meshes.length, name);
    const box = new Box3().setFromObject(scene, true), span = box.getSize(new Vector3());
    assert.ok(Math.abs(box.min.y) < 2 && Math.abs(box.max.y - height) < 2, name + " elevation");
    assert.ok(Math.abs(span.x / width - 1) < 0.22 && Math.abs(span.z / depth - 1) < 0.22, name + " footprint");
    if (name === "Bench") {
      assert.ok(Math.abs(box.min.y) < .001 && Math.abs(box.max.y - height) < .001);
      assert.ok(Math.abs(span.x - width) < .01 && Math.abs(span.z - depth) < .01);
    }
    let faces = 0;
    for (const [i, part] of parts.entries()) {
      const { geometry, material } = meshes[i]!;
      assert.ok(material instanceof MeshStandardMaterial, name);
      assert.equal(part.role, roles[material.name.split(" ")[0]!], name);
      assert.deepEqual(part.color, material.color.toArray(), name);
      assert.deepEqual(part.positions, geometry.getAttribute("position").array, name);
      assert.deepEqual(part.normals, geometry.getAttribute("normal").array, name);
      assert.deepEqual(part.meters, geometry.getAttribute("uv").array, name);
      assert.deepEqual(part.indices, geometry.getIndex()?.array, name);
      assert.ok(part.indices.length % 3 === 0 && part.indices.every(k => k * 3 < part.positions.length), name);
      faces += part.indices.length / 3;
    }
    assert.ok(faces >= 40 && faces <= 10_000 && new Set(parts.map(p => p.role)).size >= 2, name);
  }
});

function polygon(x: number, y: number) {
  const d = 0.000035;
  return [[[x-d,y-d],[x+d,y-d],[x+d,y+d],[x-d,y+d],[x-d,y-d]]];
}
const civic = LANDMARKS.find(site => site.name === "CivicCenter")!;
const near = polygon(civic.longitude, civic.latitude), far = polygon(114.054475, 22.549222);
function feature(id: number, coordinates: number[][][][]): BuildingFeatureInput {
  return { id, geometry: { type: "MultiPolygon", coordinates }, properties: { render_height: 19 } };
}

test("one matching component replaces the landmark once while unrelated polygons retain their vector geometry", async () => {
  const shared = 108379750, ordinary = feature(17, [polygon(civic.longitude + 0.00015, civic.latitude)]);
  const inputs = [feature(shared, [near, near, far]), ordinary];
  assert.equal(landmarkForPolygon(String(shared), near[0])?.name, "CivicCenter");
  assert.equal(landmarkForPolygon(shared, far[0]), undefined);
  assert.equal(landmarkForPolygon(17, near[0]), undefined);
  const build = (features: BuildingFeatureInput[], models?: StaticModels) =>
    buildArchitecturalChunk(features, civic.longitude, civic.latitude, 10, models);
  const parts = readStaticMesh(await bytes("CivicCenter")), ready = build(inputs, new Map([["CivicCenter", parts]]));
  const vectors = build([feature(shared, [far]), ordinary]), fallback = build(inputs);
  assert.deepEqual(ready.solidVertices.subarray(0, vectors.solidVertices.length), vectors.solidVertices);
  assert.equal(ready.featureCount, vectors.featureCount + 1);
  const vertices = parts.reduce((total, part) => total + part.indices.length, 0);
  assert.equal(ready.solidVertexCount, vectors.solidVertexCount + vertices);
  assert.equal(ready.shadowVertexCount, vectors.shadowVertexCount + vertices);
  assert.equal(fallback.featureCount, 3);
  assert.deepEqual(fallback.solidVertices, build(inputs, new Map([["CivicCenter", []]])).solidVertices);
  assert.deepEqual(fallback.landmarkSeeds, []);
});

test("street shadows reuse the exact solid mesh and skip map-only shadow geometry", async () => {
  const inputs = [feature(108379750, [near, far]), feature(17, [polygon(civic.longitude + .00015, civic.latitude)])];
  const models = new Map([["CivicCenter", readStaticMesh(await bytes("CivicCenter"))]]);
  const map = buildArchitecturalChunk(inputs, civic.longitude, civic.latitude, 10, models);
  const street = buildArchitecturalChunk(inputs, civic.longitude, civic.latitude, 10, models, [], [], "street");
  assert.ok(map.shadowVertexCount > 0 && map.aoVertexCount > 0);
  assert.deepEqual(street.solidVertices, map.solidVertices);
  assert.deepEqual(street.landmarkSeeds, map.landmarkSeeds);
  assert.equal(street.shadowVertexCount + street.aoVertexCount, 0);
  assert.equal(street.shadowVertices.byteLength + street.aoVertices.byteLength, 0);
  assert.doesNotThrow(() => structuredClone(street, { transfer: [
    street.solidVertices.buffer, street.shadowVertices.buffer, street.aoVertices.buffer,
  ] }));
});

test("failed model parsing keeps vector geometry and other models available, then retries only the failed asset", async t => {
  const kk = LANDMARKS.find(x => x.name === "KK100")!;
  const inputs = [feature(6169886012, [near]), feature(7811665722, [polygon(kk.longitude, kk.latitude)])];
  let corrupt = true;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: URL) => {
    const name = /\/([A-Za-z0-9]+)\.glb$/.exec(String(input))![1]!;
    calls.push(name);
    return new Response(corrupt && name === "KK100" ? new ArrayBuffer(32) : await bytes(name));
  });
  const partial = await loadVisibleModels(inputs, true);
  assert.deepEqual([...partial.keys()].sort(), ["Canopy", "CivicCenter"]);
  const tree = { longitude: civic.longitude, latitude: civic.latitude, angle: 0.2, scale: 1 };
  const chunk = buildArchitecturalChunk(inputs, civic.longitude, civic.latitude, 10, partial, [tree]);
  assert.equal(chunk.treeCount, 1);
  assert.equal(chunk.featureCount, 2);
  assert.equal(chunk.landmarkSeeds?.length, 1);
  assert.ok(chunk.solidVertices.some((value, i) => i % 14 === 7 && value === 1), "missing tower keeps vector roof");
  corrupt = false;
  calls.length = 0;
  assert.deepEqual([...(await loadVisibleModels(inputs, true)).keys()].sort(), ["Canopy", "CivicCenter", "KK100"]);
  assert.deepEqual(calls, ["KK100"]);
  calls.length = 0;
  const seating = [{ ...tree, model: "Bench" as const }, { ...tree, longitude: tree.longitude + .0001, model: "Bench" as const }];
  const meshes = await loadVisibleModels([], false, seating);
  assert.deepEqual(calls, ["Bench"]);
  const scene = buildArchitecturalChunk([], civic.longitude, civic.latitude, 10, meshes, [], seating);
  assert.deepEqual(scene.streetModels, ["Bench"]);
  assert.equal(scene.solidVertexCount, meshes.get("Bench")!.reduce((n, mesh) => n + mesh.indices.length, 0) * 2);
});

test("model placement rotates east into north, scales in metres, and submits identical indexed shadow triangles", () => {
  const solid = new Float32Builder(42), shadow = new Float32Builder(12);
  const part = { positions: Float32Array.of(0,2,0, 3,1,0, 0,1,4), normals: Float32Array.of(1,0,0, 1,0,0, 1,0,0),
    indices: Uint16Array.of(1,2,0), meters: new Float32Array(6), role: 7, color: [0,1,0] as [number,number,number] };
  const [x,y] = lngLatToMercatorXY(121,31), units = mercatorUnitsPerMeterAtLat(31);
  appendModel(solid, shadow, [part], x,y, 121,31, 4,9, Math.PI / 2, 2);
  const vertices = solid.finish(), shadows = shadow.finish();
  const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-5);
  close(vertices[0]! / units, 0); close(vertices[1]! / units, -6);
  close(vertices[14]! / units, 8); close(vertices[4]!, 1);
  assert.deepEqual([vertices[2], vertices[16], vertices[30]], [2, 2, 4]);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(shadows.slice(i*4, i*4+3), vertices.slice(i*14, i*14+3));
  }
});
