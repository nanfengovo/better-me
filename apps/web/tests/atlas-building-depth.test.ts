import assert from "node:assert/strict";
import test from "node:test";
import { ATLAS_BASEMAPS } from "../src/components/atlas/prototypes/basemaps.ts";
import { LANDMARKS, landmarkMaterialSeed } from "../src/components/atlas/prototypes/buildings3d/city-landmarks.ts";
import { fitOfficeZoom, officeFrame, officeFootprints, officePoint, officeVolumeUpdater, volumeFilter, type OfficeVolume } from "../src/components/atlas/prototypes/maplibre/building-depth.ts";
import { localVectorStyle, readVectorStyle } from "../src/components/atlas/prototypes/maplibre/vector-style.ts";
import type { AtlasPrototypeProps } from "../src/components/atlas/prototypes/types.ts";

const point = { longitude: 0.002, latitude: 0.002 };
const ring = (a: number, b: number) => [[a,a],[b,a],[b,b],[a,b],[a,a]];
const geometry = { type: "MultiPolygon" as const, coordinates: [[ring(0,0.005), ring(0.003,0.004)], [ring(1,2)]] };

test("only the containing volume and its elevated parts are highlighted, never adjacent courtyards", () => {
  const podium = { geometry, properties: { render_height: 24 } };
  const group = [podium, podium, { geometry, properties: { height: 60, min_height: 24 } },
    { geometry, properties: { height: 200, hide_3d: true } }, { geometry, properties: { height: 90, min_height: 95 } }];
  const match = officeFootprints(point, group);
  assert.equal(match.data.features.length, 2);
  assert.equal(match.volume?.height, 60);
  assert.equal(match.volume?.longitude, 0.0025);
  assert.deepEqual(match.data.features[0]!.geometry.coordinates, geometry.coordinates[0]);
  assert.equal(officeFootprints({ longitude: 0.0035, latitude: 0.0035 }, group).volume, null);
  assert.equal(officeFootprints({ longitude: -0.00001, latitude: 0.002 }, group).volume, null);
});

test("courtyard offices keep their framing centre and expose only a verified interior position to the street planner", () => {
  const pin = { longitude: .0001, latitude: -.0003, jobId: "synthetic", label: "private label" };
  const courtyard = { type: "Polygon" as const, coordinates: [ring(-.0004, .0004), ring(-.0002, .0002)] };
  const hit = { geometry: courtyard, properties: { height: 30 } };
  const center = { longitude: 0, latitude: 0 };
  const { volume, data } = officeFootprints(pin, [hit]);
  assert.ok(volume);
  assert.equal(volume.longitude, 0);
  assert.equal(volume.latitude, 0);
  assert.deepEqual(volume.streetAnchor, { longitude: pin.longitude, latitude: pin.latitude });
  assert.strictEqual(officeFrame(volume), volume);
  assert.equal(fitOfficeZoom(volume, 360, 600), fitOfficeZoom({ ...volume, streetAnchor: undefined }, 360, 600));
  assert.equal(officeFootprints(center, [hit]).volume, null);
  assert.deepEqual(data.features, [{ type: "Feature", properties: { height: 30, min_height: 0 }, geometry: courtyard }]);
  assert.equal(officeFootprints(pin, [{ ...hit, geometry: { ...courtyard, coordinates: [courtyard.coordinates[0]!] } }]).volume?.streetAnchor,
    undefined, "a centre already inside the office needs no pin coordinates");
});

test("moving the selected pin to another wing reports the new anchor without reloading the same outline", () => {
  const courtyard = { type: "Polygon", coordinates: [ring(-.0004, .0004), ring(-.0002, .0002)] };
  let writes = 0;
  const reports: Array<OfficeVolume | null> = [];
  const map = {
    getZoom: () => 16, getBounds: () => ({ contains: () => true }), project: () => [100, 100],
    getSource: () => ({ setData() { writes++; } }),
    queryRenderedFeatures: () => [{ geometry: courtyard, properties: { height: 30 } }],
  } as unknown as Parameters<typeof officeVolumeUpdater>[0];
  const sync = officeVolumeUpdater(map, volume => reports.push(volume));
  const select = (latitude: number) => sync({ mode: "global", buckets: [], selectedJobId: "j",
    focus: { jobId: "j", precision: "address", longitude: .0001, latitude } });
  select(-.0003); select(.0003); select(.0003);
  assert.deepEqual(reports.map(volume => volume?.streetAnchor?.latitude), [-.0003, .0003]);
  assert.equal(writes, 1);
});

test("office selection honours precision, job identity, non-office recommendations and flat mode", () => {
  const selection: AtlasPrototypeProps = { mode: "global", buckets: [], selectedJobId: "j",
    focus: { ...point, jobId: "j", precision: "address" } };
  assert.equal(officePoint(selection), selection.focus);
  assert.equal(officePoint({ ...selection, selectedJobId: "different" }), undefined);
  assert.equal(officePoint({ ...selection, visual: { viewMode: "flat" } }), undefined);
  for (const precision of ["street", "city", "region", "unknown"] as const) {
    assert.equal(officePoint({ ...selection, focus: { ...point, jobId: "j", precision } }), undefined);
  }
  assert.equal(officePoint({ ...selection, focus: { ...point, precision: "manual" } }), undefined);
});

test("skyline ground misses use the same style predicate and only a footprint that contains the pin", () => {
  let pitch = 78, queries = 0;
  let height: number | undefined;
  const map = {
    getZoom: () => 15, getPitch: () => pitch, getBounds: () => ({ contains: () => true }),
    getFilter: () => volumeFilter, project: () => [200, 120],
    getSource: () => ({ setData() {} }), queryRenderedFeatures: () => [],
    querySourceFeatures: (source: string, options: unknown) => {
      assert.equal(source, "basemap:openmaptiles");
      assert.deepEqual(options, { sourceLayer: "building", filter: volumeFilter });
      queries++;
      return [{ geometry, properties: { render_height: 60 } },
        { geometry, properties: { render_height: 150 }, tile: { x: 0, y: 0, z: 14 } }];
    },
  } as unknown as Parameters<typeof officeVolumeUpdater>[0];
  const sync = officeVolumeUpdater(map, hit => { height = hit?.height; });
  const props: AtlasPrototypeProps = { mode: "global", buckets: [], selectedJobId: "j",
    focus: { ...point, jobId: "j", precision: "address" } };
  sync(props);
  assert.equal(height, 60);
  sync({ ...props, focus: { ...props.focus!, longitude: .0035, latitude: .0035 } });
  assert.equal(height, undefined);
  pitch = 20;
  sync(props);
  assert.equal(queries, 2);
  assert.equal(height, undefined);
});

test("whole-building fit accounts for tall towers and long buildings on narrow phones", () => {
  const office = { ...point, latitude: 31, diameter: 40, height: 22 };
  assert.equal(fitOfficeZoom(office, 1240, 760), 17.2);
  assert.ok(fitOfficeZoom({ ...office, height: 630 }, 1240, 760) < 15);
  assert.ok(fitOfficeZoom({ ...office, diameter: 500 }, 320, 400) < 15);
});

test("the measured office keeps its source height while framing the full landmark at its model axis", () => {
  const tower = LANDMARKS.find(site => site.name === "ShanghaiTower")!;
  const x = tower.longitude + 0.00015, y = tower.latitude - 0.0001, r = 0.00005;
  const volume = officeFootprints({ longitude: x, latitude: y }, [{
    id: tower.parts[0], properties: { render_height: 588 },
    geometry: { type: "Polygon", coordinates: [[[x-r,y-r], [x+r,y-r], [x+r,y+r], [x-r,y+r], [x-r,y-r]]] },
  }]).volume!;
  const framed = officeFrame(volume);
  assert.equal(volume.height, 588);
  assert.equal(volume.longitude, x);
  assert.deepEqual(framed, { longitude: tower.longitude, latitude: tower.latitude, height: 632,
    diameter: Math.hypot(119, 116), landmarkSeed: landmarkMaterialSeed(tower) });
  const measuredOnly = { ...volume, landmarkSeed: undefined };
  assert.strictEqual(officeFrame(measuredOnly), measuredOnly);
  assert.ok(fitOfficeZoom(volume, 420, 720) < fitOfficeZoom(measuredOnly, 420, 720));
  assert.equal(fitOfficeZoom(volume, 420, 720), fitOfficeZoom(framed, 420, 720));
});

test("a verified selection survives coarser and loading tiles and clears on a changed office or flat view", () => {
  const props: AtlasPrototypeProps = { mode: "global", buckets: [], selectedJobId: "first",
    focus: { ...point, jobId: "first", precision: "address" } };
  let zoom = 15, sourceLoaded = true, towerHeight = 60, visible = true, queries = 0;
  const reports: Array<number | null> = [];
  const map = {
    getZoom: () => zoom, getPitch: () => 49, getBounds: () => ({ contains: () => visible }),
    getSource: () => ({ setData() {} }), isSourceLoaded: () => sourceLoaded, project: () => [0, 0],
    queryRenderedFeatures: () => { queries++; return towerHeight ? [{ geometry, properties: { height: towerHeight } }] : []; },
  } as unknown as Parameters<typeof officeVolumeUpdater>[0];
  const sync = officeVolumeUpdater(map, volume => reports.push(volume?.height ?? null));
  sync(props);
  zoom = 13.7; towerHeight = 12; sync(props);
  zoom = 13.2; sync(props);
  assert.deepEqual(reports, [60]);
  assert.equal(queries, 1, "a coarse podium cannot replace the previously measured full tower");
  zoom = 15; sourceLoaded = false; towerHeight = 0; sync(props);
  assert.deepEqual(reports, [60]);
  zoom = 13.2;
  sync({ ...props, selectedJobId: "second", focus: { ...props.focus!, jobId: "second" } });
  assert.deepEqual(reports, [60, null], "another job at the same coordinates needs its own confirmation");
  zoom = 15; sourceLoaded = true; towerHeight = 60; sync(props);
  zoom = 13.2; sync({ ...props, visual: { viewMode: "flat" } }); sync(props);
  assert.deepEqual(reports, [60, null, 60, null], "returning from flat view cannot resurrect the old match");
  zoom = 15; sync(props);
  zoom = 13.2; sync({ ...props, selectedJobId: undefined });
  assert.equal(reports.at(-1), null, "clearing the selection invalidates its cached geometry even if focus is still present");
  zoom = 15; sync(props);
  zoom = 13.2; visible = false; sync(props);
  assert.equal(reports.at(-1), null, "a building panned off screen does not leave its controls behind");
});

test("a style failure retains OMT geometry for the registered service only and respects abort", async t => {
  const provider = ATLAS_BASEMAPS.find(item => item.id === "openfreemap-positron")!;
  assert.ok(provider.type === "vector-style");
  t.mock.method(globalThis, "fetch", async () => { throw new Error("timeout"); });
  const signal = new AbortController().signal;
  const style = await readVectorStyle(provider, true, signal);
  assert.equal(style.sources.openmaptiles?.type, "vector");
  assert.ok(style.layers.some(layer => layer.id === "building"));
  const custom = { ...provider, styleUrl: "https://example.invalid/custom" };
  assert.equal(localVectorStyle(custom, false), undefined);
  await assert.rejects(readVectorStyle(custom, true, signal), /timeout/);
  await assert.rejects(readVectorStyle(provider, true, AbortSignal.abort()), /timeout/);
});
