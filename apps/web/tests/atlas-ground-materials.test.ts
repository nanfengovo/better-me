import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { createExpression, featureFilter, type Feature } from "@maplibre/maplibre-gl-style-spec";
import type { LayerSpecification, Map as MapLibreMap } from "maplibre-gl";
import { ATLAS_BASEMAPS } from "../src/components/atlas/prototypes/basemaps.ts";
import { installGroundDetail } from "../src/components/atlas/prototypes/maplibre/ground-detail.ts";
import { buildOpenMapTilesSupplements } from "../src/components/atlas/prototypes/maplibre/openmaptiles-supplements.ts";
import { compileMapLibreStyleAndSources } from "../src/components/atlas/prototypes/maplibre/style-compiler.ts";
import { localVectorStyle } from "../src/components/atlas/prototypes/maplibre/vector-style.ts";

const source = "openmaptiles";
const provider = ATLAS_BASEMAPS.find(item => item.id === "openfreemap-positron");

test("mapped footways, cycleways and plazas follow their surveyed geometry at grade", () => {
  const supplements = buildOpenMapTilesSupplements(source, [], false, false, true);
  const path = supplements.groundLineLayers.find(layer => layer.id.endsWith(":road-pedestrian"));
  const plaza = supplements.plazaLayers[0];
  assert.ok(path?.type === "line" && plaza?.type === "fill");
  const matches = (layer: Extract<LayerSpecification, { type: "line" | "fill" }>, type: Feature["type"], properties: Feature["properties"]) =>
    featureFilter(layer.filter, layer.id).filter({ zoom: 17 }, { type, properties });
  for (const subclass of ["footway", "sidewalk", "path", "cycleway", "steps"]) {
    assert.ok(matches(path, "MultiLineString", { class: "path", subclass }));
    assert.ok(matches(path, 2, { class: subclass }));
  }
  for (const properties of [
    { class: "minor" }, { class: "path", subclass: "corridor" }, { class: "footway", brunnel: "bridge" },
    { class: "path", brunnel: "tunnel" }, { class: "footway", indoor: true }, { class: "path", level: "-1" }, { class: "path", layer: 1 },
  ]) assert.equal(matches(path, 2, properties), false);
  assert.ok(matches(plaza, "MultiPolygon", { class: "path", subclass: "pedestrian" }));
  assert.equal(matches(plaza, 3, { class: "minor" }), false);
  assert.equal(matches(plaza, 3, { class: "path", subclass: "footway", brunnel: "bridge" }), false);
  assert.equal(matches(plaza, 2, { class: "pedestrian" }), false);
  assert.equal(matches(path, 3, { class: "footway" }), false);
  assert.equal(path.paint?.["line-dasharray"], undefined);
  const opacity = createExpression(path.paint?.["line-opacity"], "line-opacity");
  assert.equal(opacity.result, "success");
  const fade = (z: number) => opacity.value.evaluate({ zoom: z });
  assert.equal(fade(13.5), 0);
  assert.ok(0 < fade(14.5) && fade(14.5) < fade(16.5));
});

test("mapped woodland and playgrounds survive a minimal style or a provider that supplies its own school fill", () => {
  const school: LayerSpecification = { id: "landuse_school", type: "fill", source, "source-layer": "landuse" };
  const woods: LayerSpecification = { id: "landcover_wood", type: "fill", source, "source-layer": "landcover" };
  const minimal = buildOpenMapTilesSupplements(source, [school], false, false, true);
  const forest = minimal.underlayLayers.find(layer => layer.id === "basemap:landcover_wood");
  const civic = minimal.underlayLayers.find(layer => layer.id.endsWith("landuse-civic"));
  assert.ok(forest?.type === "fill" && civic?.type === "fill");
  const uses = (layer: typeof forest, kind: string) => featureFilter(layer.filter, layer.id)
    .filter({ zoom: 17 }, { type: 3, properties: { class: kind } });
  assert.ok(uses(forest, "wood") && !uses(forest, "residential"));
  assert.ok(uses(civic, "playground") && !uses(civic, "school"));
  const provided = buildOpenMapTilesSupplements(source, [woods], false, false, false);
  assert.ok(!provided.underlayLayers.some(layer => layer.id === forest.id));
});

test("residential ground lies beneath mapped greens and courts, and paths lie beneath bridges and facades", async t => {
  assert.ok(provider?.type === "vector-style");
  const layers: LayerSpecification[] = [
    { id: "park", type: "fill", source, "source-layer": "park" },
    { id: "water", type: "fill", source, "source-layer": "water" },
    { id: "landuse_residential", type: "fill", source, "source-layer": "landuse", filter: ["==", ["get", "class"], "residential"] },
    { id: "building", type: "fill", source, "source-layer": "building" },
    { id: "highway_minor", type: "line", source, "source-layer": "transportation" },
    { id: "highway_motorway_bridge_inner", type: "line", source, "source-layer": "transportation" },
  ];
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier.endsWith(".geojson?url") ? { url: "data:text/javascript,export default '/synthetic-boundary'", shortCircuit: true } : next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url === provider.styleUrl
    ? { version: 8, sources: { openmaptiles: { type: "vector", tiles: ["https://synthetic.invalid/{z}/{x}/{y}.pbf"] } }, layers }
    : { type: "FeatureCollection", features: [] }));
  const style = await compileMapLibreStyleAndSources({ provider, mode: "global", light: true, background: "#fff",
    supportsRealImagery: true, initialLayerMode: "street", satelliteBlocked: true, terrainBlocked: true,
    maxDpr: 1, signal: new AbortController().signal, currentProps: { mode: "global", buckets: [] }, onWarnTiles: () => assert.fail() });
  const idx = (id: string) => {
    const index = style.layers.findIndex(layer => layer.id === "basemap:" + id);
    assert.ok(index >= 0, id);
    return index;
  };
  for (const fill of ["park", "inject:landcover-grass", "inject:landuse-civic", "water"]) assert.ok(idx("landuse_residential") < idx(fill));
  assert.ok(idx("highway_minor") < idx("inject:road-pedestrian"));
  assert.ok(idx("inject:road-pedestrian") < idx("highway_motorway_bridge_inner"));
  assert.ok(idx("highway_motorway_bridge_inner") < idx("building:3d"));
  const added: LayerSpecification[] = [];
  const map = { getLayer: (id: string) => style.layers.find(layer => layer.id === id), hasImage: () => true,
    addImage() {}, addLayer: (layer: LayerSpecification) => added.push(layer) } as unknown as MapLibreMap;
  installGroundDetail(map, style.layers, true);
  for (const id of ["landuse_residential", "inject:pedestrian-plaza", "inject:landcover-grass"]) {
    const mask = style.layers[idx(id)];
    const texture = added.find(layer => layer.id === "atlas:ground:basemap:" + id);
    assert.ok(mask?.type === "fill" && texture?.type === "fill");
    assert.equal(texture.filter, mask.filter);
    assert.equal(texture["source-layer"], mask["source-layer"]);
  }
  assert.ok(!added.some(layer => layer.id.endsWith(":water") || layer.id.endsWith(":building")));
});

test("fallback widths distinguish mapped paths, service roads and arterials at street zoom", () => {
  assert.ok(provider?.type === "vector-style");
  const road = localVectorStyle(provider, true)?.layers.find(layer => layer.id === "highway_minor");
  assert.ok(road?.type === "line");
  const width = createExpression(road.paint?.["line-width"], "fallback.line-width");
  assert.equal(width.result, "success");
  const pixels = (z: number, kind: string) => width.value.evaluate({ zoom: z }, { type: 2, properties: { class: kind } });
  for (const z of [14, 16.5, 19]) {
    assert.ok(pixels(z, "path") < pixels(z, "service") && pixels(z, "service") < pixels(z, "primary"));
  }
});
