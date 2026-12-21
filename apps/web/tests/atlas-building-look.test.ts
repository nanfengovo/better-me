import assert from "node:assert/strict";
import test from "node:test";
import { buildArchitecturalChunk } from "../src/components/atlas/prototypes/buildings3d/architectural-chunk-builder.ts";
import { lngLatToMercatorXY, type BuildingFeatureInput } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";

const outline = [[0, 0], [0.001, 0], [0.001, 0.0004], [0.0007, 0.0004], [0.0007, 0.001], [0, 0.001], [0, 0]];
const courtyard = [[0.0002, 0.0002], [0.0002, 0.0004], [0.0004, 0.0004], [0.0004, 0.0002], [0.0002, 0.0002]];
const building: BuildingFeatureInput = {
  geometry: { type: "Polygon", coordinates: [outline, courtyard] },
  properties: { render_height: 47.5 },
};

test("roof material follows concave outlines and courtyard rims without outlining triangle diagonals", () => {
  const chunk = buildArchitecturalChunk([building], 0, 0);
  const pointKey = (dx: number, dy: number) => [dx, dy].map((v) => Math.round(v / chunk.mercPerMeter * 100)).join(",");
  const edgeKey = (a: string, b: string) => [a, b].sort().join("/");
  const sourceKey = ([lng, lat]: number[]) => {
    const [x, y] = lngLatToMercatorXY(lng!, lat!);
    return pointKey(x - chunk.originX, y - chunk.originY);
  };
  const expected = [outline, courtyard].flatMap((ring) =>
    ring.slice(1).map((p, i) => edgeKey(sourceKey(ring[i]!), sourceKey(p))));
  const actual: string[] = [];
  const vertices = chunk.solidVertices;
  for (let i = 0; i < vertices.length; i += 3 * 14) {
    if (vertices[i + 7] !== 1) continue;
    const mask = vertices[i + 6]! >> 2;
    const points = [0, 1, 2].map((corner) => {
      const start = i + corner * 14;
      assert.equal(vertices[start + 2], 47.5);
      assert.equal(vertices[start + 6], mask * 4 + corner);
      return pointKey(vertices[start]!, vertices[start + 1]!);
    });
    for (let opposite = 0; opposite < 3; opposite++) {
      if (mask & (1 << opposite)) actual.push(edgeKey(points[(opposite + 1) % 3]!, points[(opposite + 2) % 3]!));
    }
  }
  assert.deepEqual(actual.sort(), expected.sort());
});

test("contact shading extends into a grounded courtyard and skips an elevated copy", () => {
  const chunk = buildArchitecturalChunk([building], 0, 0);
  const [west, north] = lngLatToMercatorXY(0.0002, 0.0004);
  const [east, south] = lngLatToMercatorXY(0.0004, 0.0002);
  let courtyardSkirt = 0;
  // The outer vertices of each skirt lie on the receiving ground.
  for (let i = 0; i < chunk.aoVertices.length; i += 3) {
    if (chunk.aoVertices[i + 2] !== 1) continue;
    const x = chunk.originX + chunk.aoVertices[i]!;
    const y = chunk.originY + chunk.aoVertices[i + 1]!;
    const tolerance = chunk.mercPerMeter * 0.001;
    if (x >= west - tolerance && x <= east + tolerance && y >= north - tolerance && y <= south + tolerance) courtyardSkirt++;
  }
  assert.ok(courtyardSkirt > 0);
  const elevated = buildArchitecturalChunk([{ ...building, properties: { render_height: 47.5, render_min_height: 12 } }], 0, 0);
  assert.equal(elevated.aoVertexCount, 0);
  assert.ok(elevated.shadowVertexCount > 0);
});

function rectangle(length: number, width: number, height: number): BuildingFeatureInput {
  const angle = 0.53, c = Math.cos(angle), s = Math.sin(angle), m = 1 / 111319.49;
  const ring = [[0, 0], [length, 0], [length, width], [0, width], [0, 0]]
    .map(([x = 0, y = 0]) => [(x * c - y * s) * m, (x * s + y * c) * m]);
  return { geometry: { type: "Polygon", coordinates: [ring] }, properties: { render_height: height, colour: "#6c9a84" } };
}

test("source dimensions distinguish a narrow block's long and end walls, a broad podium and a tower", () => {
  const cases = [
    { input: rectangle(62, 14, 3), roof: 1, walls: [1, 2] },
    { input: rectangle(62, 14, 32), roof: 1, walls: [1, 2] },
    { input: rectangle(80, 52, 14), roof: 3, walls: [3] },
    { input: rectangle(44, 36, 125), roof: 0, walls: [0] },
  ];
  for (const { input, roof, walls } of cases) {
    const chunk = buildArchitecturalChunk([input], 0, 0);
    assert.equal(chunk.solidVertexCount, 30, "one surveyed quad roof and four walls for every finish");
    const foundWalls = new Set<number>();
    const v = chunk.solidVertices;
    for (let i = 0; i < v.length; i += 14) {
      const family = Math.floor(v[i + 10]! * 8);
      if (v[i + 7] === 1) assert.equal(family, roof);
      else {
        foundWalls.add(family);
        if (walls.length > 1) {
          const normalAlongLength = Math.abs(v[i + 3]! * Math.cos(.53) + v[i + 4]! * Math.sin(.53));
          assert.equal(family, normalAlongLength > .9 ? 2 : 1);
        }
      }
      assert.ok(v[i + 2] === 0 || v[i + 2] === input.properties?.render_height);
      assert.ok(Math.abs(v[i + 11]! - 0x6c / 255) < 1e-6, "source paint survives style encoding");
    }
    assert.deepEqual([...foundWalls].sort(), walls);
  }
});

test("zoom reloads, a new local origin and a different ring start preserve facade bays and roof material", () => {
  const original = rectangle(53, 16, 24);
  original.properties = { render_height: 24 };
  if (original.geometry.type !== "Polygon") assert.fail();
  const ring = original.geometry.coordinates[0]!;
  const rotated = [ring[2]!, ring[1]!, ring[0]!, ring[3]!, ring[2]!];
  const next = { ...original, geometry: { type: "Polygon" as const, coordinates: [rotated] } };
  const capture = (feature: BuildingFeatureInput, lat: number) => {
    const chunk = buildArchitecturalChunk([feature], 0, lat);
    const vertices = chunk.solidVertices;
    const styles = new Set<string>();
    for (let i = 0; i < vertices.length; i += 14) {
      const roof = vertices[i + 7] === 1;
      const metrics = roof ? [vertices[i + 12]!, vertices[i + 13]!] : [vertices[i + 3]!, vertices[i + 4]!, vertices[i + 6]!];
      styles.add([roof, vertices[i + 10], ...metrics.map(n => Math.round(n * 1000))].join("/"));
    }
    return [...styles].sort();
  };
  assert.deepEqual(capture(next, .25), capture(original, 0));
  const refined: BuildingFeatureInput = { ...original, properties: { render_height: 32 } };
  assert.deepEqual(capture(refined, .25), capture(original, 0));
});
