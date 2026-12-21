import { strict as assert } from "node:assert";
import { test } from "node:test";
import { LANDMARK_PARTS } from "../src/components/atlas/prototypes/buildings3d/city-landmarks.ts";
import { HEIGHT_WINDOWS, heightWindow, isTourEstimate, sampleHeight, tourBuildings } from "../src/components/atlas/prototypes/buildings3d/district-heights.ts";
import type { BuildingFeatureInput } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { tourHeights } from "../src/components/atlas/prototypes/maplibre/tour-heights.ts";

const [x, y] = HEIGHT_WINDOWS[0];
const dy = 3600 / 40075016.69, dx = dy / Math.cos(y * Math.PI / 180);
const square = (r: number, east = 0, north = 0) => [[-r,-r],[r,-r],[r,r],[-r,r],[-r,-r]].map(
  ([u,v]) => [x + (u! + east) * dx, y + (v! + north) * dy]);
const tiles = (value = 18) => ({ index: 0, metres: new Uint8Array(512 * 512).fill(value) });
const group = (): BuildingFeatureInput => ({
  id: 421, properties: { render_height: 5, relief: true },
  geometry: { type: "MultiPolygon", coordinates: [[square(2)], [square(.6, 6)]] },
});

test("the four tour windows never pull a grid for an unsupported location", async () => {
  HEIGHT_WINDOWS.forEach(([lng,lat],i) => assert.equal(heightWindow(lng,lat), i));
  assert.equal(heightWindow(-73.9857, 40.7484), -1);
  assert.equal(heightWindow(x + dx * 257, y), -1);
  assert.equal(heightWindow(x, y - dy * 257), -1);
  assert.equal(heightWindow(Number.NaN, y), -1);
  assert.equal(await tourHeights(-1), undefined);
  assert.equal(await tourHeights(0), undefined); // No bitmap decoder on the server.
});

test("sample cell centres within the footprint, avoiding tiny, clipped or ambiguous roofs", () => {
  assert.equal(sampleHeight(tiles(), [square(1)]), 18);
  assert.equal(sampleHeight(tiles(), [square(.63)]), undefined);
  assert.equal(sampleHeight(tiles(), [square(2, 255)]), undefined);
  assert.equal(sampleHeight(tiles(), [square(12)]), undefined);
  assert.equal(sampleHeight(tiles(), [square(3),square(2.99)]), undefined);
  assert.equal(sampleHeight(tiles(100), [square(2)]), undefined);
  assert.equal(sampleHeight(tiles(8), [square(2)]), undefined);
  assert.equal(sampleHeight({ ...tiles(), index: 4 }, [square(2)]), undefined);
});

test("use a robust median and require coverage, excluding the courtyard from the sample count", () => {
  const grid = tiles(0);
  for (const row of [254,255,256,257]) {
    grid.metres.set([15,20,0,0],row * 512 + 254);
  }
  assert.equal(sampleHeight(grid, [square(2)]), undefined); // Only half the roof.
  assert.equal(sampleHeight(grid, [square(2),square(1.01,1,1),square(1.01,1,-1)]),15);
  grid.metres.set([36,41],254 * 512 + 256);
  assert.equal(sampleHeight(grid, [square(2)]),20);
  const court = tiles(0);
  for (let row=254; row<=257; row++) court.metres.fill(34,row*512+254,row*512+258);
  assert.equal(sampleHeight(court,[square(2), square(1.8)]),undefined);
});

test("only a temporary copy of anonymous grouped roofs gains height, independent of arbitrary source flags", () => {
  const raw = [group()], before = structuredClone(raw);
  assert.equal(tourBuildings(raw), raw);
  assert.equal(isTourEstimate(raw[0]!),false);
  const result = tourBuildings(raw,tiles());
  assert.deepEqual(raw,before);
  assert.deepEqual(result.map(f => f.properties?.render_height),[18,5]);
  assert.deepEqual(result.map(isTourEstimate),[true,false]);
  assert.deepEqual(result.map(f => f.id),[421,421]);
  assert.equal(result[1]?.properties,raw[0]!.properties);
  assert.equal(isTourEstimate(structuredClone(result[0]!)),false);
  assert.equal(tourBuildings(raw,{index:0,metres:new Uint8Array(2)}),raw);
});

test("a published height, tagged part, landmark or standalone polygon always wins", () => {
  for (const extra of [{height:5},{levels:1},{"building:levels":1},{render_height:9},{render_min_height:2},
    {min_height:2},{hide_3d:true},{colour:"red"},{color:"#731212"}]) {
    const f = group();
    Object.assign(f.properties!,extra);
    assert.equal(tourBuildings([f],tiles())[0],f);
  }
  const landmark = { ...group(), id:LANDMARK_PARTS[0]! };
  const polygon: BuildingFeatureInput = { ...group(), geometry:{ type:"Polygon", coordinates:[square(2)] } };
  const single: BuildingFeatureInput = { ...group(), geometry:{ type:"MultiPolygon", coordinates:[[square(2)]] } };
  for (const f of [landmark,polygon,single]) assert.equal(tourBuildings([f],tiles())[0],f);
});

test("far buffered tile roofs do not consume the local sample budget", () => {
  const far: BuildingFeatureInput = {
    ...group(), geometry:{ type:"MultiPolygon", coordinates:Array(6100).fill([square(2,500)]) },
  };
  const nearby = tourBuildings([far,group()],tiles()).filter(isTourEstimate);
  assert.equal(nearby.length,1);
  assert.equal(nearby[0]!.properties!.render_height,18);
});
