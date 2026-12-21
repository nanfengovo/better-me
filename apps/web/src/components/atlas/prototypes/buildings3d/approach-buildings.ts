import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { extractSerializableBuildings } from "./building-gl-resources";
import { tourBuildings, type DistrictHeights } from "./district-heights";
import { inTowerPass } from "./city-landmarks";
import { buildingElevations, type BuildingFeatureInput } from "./mercator-camera-math";
import type { StreetTile } from "./street-tiles";

/** Use the provider's uncut z14 geometry while its overzoomed children are
 * still loading. A partial approach never becomes permanent map coverage. */
export function approachBuildings(tiles: StreetTile[], lng: number, lat: number, limit: number, grid?: DistrictHeights) {
  const raw: BuildingFeatureInput[] = [];
  for (const { z, x, y, bytes } of tiles) {
    const layer = new VectorTile(new PbfReader(new Uint8Array(bytes))).layers.building;
    if (!layer || layer.length > 20_000) continue;
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      if (feature.type !== 3 || !buildingElevations(feature.properties)) continue;
      const { geometry } = feature.toGeoJSON(x, y, z);
      if (geometry.type === "Polygon" || geometry.type === "MultiPolygon") {
        raw.push({ id: feature.id, geometry, properties: feature.properties });
      }
    }
  }
  const radius = .013, span = radius / Math.max(.1, Math.cos(lat * Math.PI / 180));
  const bounds = [lng - span, lat - radius, lng + span, lat + radius] as const;
  const district = extractSerializableBuildings(tourBuildings(raw, grid), lng, lat, limit, bounds);
  if (district.features.length) return district.features;
  const towers = raw.filter(item => inTowerPass(item.id, buildingElevations(item.properties)!.top));
  return extractSerializableBuildings(towers, lng, lat, limit, bounds).features;
}
