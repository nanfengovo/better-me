import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { featureFilter } from "@maplibre/maplibre-gl-style-spec";
import { planDistrict, StreetOfficeUnavailable, type DistrictRequest } from "./street-district";
import type { StreetFeature, StreetSource } from "./street-tiles";

// Only needed on a tightly cropped viewport without a usable viewpoint.
// Keep parsing, projection, line-of-sight tests and filtering off the UI thread.
function plan(request: DistrictRequest) {
  const tiles = request.tiles.map(({ x, y, z, bytes }) => ({
    cell: { x, y, z }, layers: new VectorTile(new PbfReader(new Uint8Array(bytes))).layers,
  }));
  const querySourceFeatures: StreetSource["querySourceFeatures"] = (_, { sourceLayer, filter }) => {
    const test = featureFilter(filter, "filter");
    if (test.needGeometry) throw new Error("Unsupported geographic predicate");
    const out: StreetFeature[] = [];
    for (const { layers, cell } of tiles) {
      const rows = layers[sourceLayer];
      if (!rows) continue;
      if (rows.length + out.length > 30000) throw new Error("District exceeds feature budget");
      for (let i = 0; i < rows.length; i++) {
        const item = rows.feature(i);
        if (item.type < 2 || !test.filter({ zoom: request.zoom }, item)) continue;
        const feature = item.toGeoJSON(cell.x, cell.y, cell.z);
        out.push({ id: item.id, geometry: feature.geometry, properties: item.properties, tile: cell });
      }
    }
    return out;
  };
  return planDistrict({ querySourceFeatures, getZoom: () => request.zoom }, request);
}

self.onmessage = (event: MessageEvent<DistrictRequest>) => {
  try { self.postMessage(plan(event.data)); }
  catch (error) { self.postMessage(error instanceof StreetOfficeUnavailable ? { missingOffice: true } : null); }
};
