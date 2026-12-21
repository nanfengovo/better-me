import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { ATLAS_BASEMAPS } from "../src/components/atlas/prototypes/basemaps.ts";
import { streetLabelsBelowBuildings } from "../src/components/atlas/prototypes/maplibre/basemap-layer-refiner.ts";
import { OFFICE_VOLUME } from "../src/components/atlas/prototypes/maplibre/building-depth.ts";
import { compileMapLibreStyleAndSources } from "../src/components/atlas/prototypes/maplibre/style-compiler.ts";

const source = "openmaptiles";
const providerStyle: StyleSpecification = {
  version: 8, sources: { [source]: { type: "vector", tiles: ["https://synthetic.invalid/{z}/{x}/{y}.pbf"] } },
  layers: [
    { id: "surface", type: "line", source, "source-layer": "transportation" },
    { id: "tunnel", type: "line", source, "source-layer": "transportation", filter: ["==", ["get", "brunnel"], "tunnel"] },
    { id: "building", type: "fill", source, "source-layer": "building" },
    { id: "arterial", type: "symbol", source, "source-layer": "transportation_name", layout: { "symbol-placement": "line", "text-field": ["get", "name"] } },
    { id: "places", type: "symbol", source, "source-layer": "place", layout: { "text-field": ["get", "name"] } },
    { id: "route-number", type: "symbol", source, "source-layer": "transportation", layout: { "text-field": ["get", "ref"] } },
  ],
};

for (const available of [true, false]) {
  test(`${available ? "downloaded" : "fallback"} style keeps road names on the road beneath facades and office highlights`, async t => {
    const provider = ATLAS_BASEMAPS.find(item => item.id === "openfreemap-positron");
    assert.ok(provider?.type === "vector-style");
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (specifier.endsWith(".geojson?url")) return { url: "data:text/javascript,export default '/synthetic-boundary'", shortCircuit: true };
        return next(specifier, context);
      },
    });
    t.after(() => hooks.deregister());
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (url === provider.styleUrl) {
        if (!available) throw new Error("Style unavailable");
        return Response.json(providerStyle);
      }
      assert.equal(url, "/synthetic-boundary");
      return Response.json({ type: "FeatureCollection", features: [] });
    });
    const { layers, reliefLayers } = await compileMapLibreStyleAndSources({
      provider, mode: "global", light: true, background: "#ffffff", supportsRealImagery: true, initialLayerMode: "street",
      satelliteBlocked: true, terrainBlocked: true, maxDpr: 1, signal: new AbortController().signal,
      currentProps: { mode: "global", buckets: [] }, onWarnTiles: () => assert.fail("no vector layers compiled"),
    });
    const ids = layers.map(layer => layer.id);
    const building = ids.indexOf("basemap:building:3d");
    const office = ids.indexOf(OFFICE_VOLUME);
    const names = available ? ["basemap:arterial", "basemap:route-number"] : ["basemap:highway-name-major"];
    const roads = layers.filter(layer => layer.type === "line" && layer["source-layer"] === "transportation");
    assert.ok(roads.length > 0 && building >= 0 && building < office);
    const lastRoad = Math.max(...roads.map(road => ids.indexOf(road.id)));
    for (const id of names) {
      const name = ids.indexOf(id);
      assert.ok(name > lastRoad && name < building, id);
      const label = layers[name];
      assert.ok(label?.type === "symbol" && label.layout?.["text-field"]);
      assert.notEqual(label.layout.visibility, "none");
      assert.ok(!reliefLayers.some(layer => layer.id === id), "flat view preserves the street name");
    }
    assert.ok(ids.indexOf(available ? "basemap:places" : "basemap:label_city") > office);
    if (available) {
      const tunnel = layers.find(layer => layer.id === "basemap:tunnel");
      assert.ok(tunnel?.type === "line");
      assert.deepEqual(tunnel.filter, ["==", ["get", "brunnel"], "tunnel"]);
    }
  });
}

test("provider layers retain their order and declarations when buildings do not cover the road labels", () => {
  const ground = providerStyle.layers.slice(0, 4);
  assert.equal(streetLabelsBelowBuildings(ground), ground);
  const building: LayerSpecification = { id: "facade", type: "fill-extrusion", source, "source-layer": "building" };
  const ordered = [...ground, building];
  assert.equal(streetLabelsBelowBuildings(ordered), ordered);
});
