import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { extractSerializableBuildings } from "./building-gl-resources";
import { isTourEstimate, tourBuildings, type DistrictHeights } from "./district-heights";
import { inTowerPass } from "./city-landmarks";
import { buildingElevations, type BuildingFeatureInput } from "./mercator-camera-math";
import type { StreetTile } from "./street-tiles";

export type TiledBuildingFeature = BuildingFeatureInput & { tile?: { x: number; y: number; z: number } };
export type SupplementBounds = [number, number, number, number];

const Z14_SIDE = 1 << 14;

export function decodeStreetTiles(tiles: readonly StreetTile[]): {
  features: TiledBuildingFeature[];
  coveredZ14: Set<number>;
} {
  const features: TiledBuildingFeature[] = [];
  const coveredZ14 = new Set<number>();
  for (const { z, x, y, bytes } of tiles) {
    if (!bytes || bytes.byteLength <= 64) continue;
    let vt: VectorTile;
    try {
      vt = new VectorTile(new PbfReader(new Uint8Array(bytes)));
    } catch {
      continue;
    }
    const layerNames = Object.keys(vt.layers);
    if (!layerNames.length) continue;
    if (z === 14) coveredZ14.add(y * Z14_SIDE + x);
    const layer = vt.layers.building;
    if (!layer || layer.length > 25_000) continue;
    const coord = { x, y, z };
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      if (feature.type !== 3 || !buildingElevations(feature.properties)) continue;
      const { geometry } = feature.toGeoJSON(x, y, z);
      if (geometry.type === "Polygon" || geometry.type === "MultiPolygon") {
        features.push({ id: feature.id, geometry, properties: feature.properties, tile: coord });
      }
    }
  }
  return { features, coveredZ14 };
}

/** Use the provider's uncut z14 geometry while its overzoomed children are
 * still loading. A partial approach never becomes permanent map coverage. */
export function approachBuildings(tiles: StreetTile[], lng: number, lat: number, limit: number, grid?: DistrictHeights) {
  const { features: raw } = decodeStreetTiles(tiles);
  const radius = .013, span = radius / Math.max(.1, Math.cos(lat * Math.PI / 180));
  const bounds = [lng - span, lat - radius, lng + span, lat + radius] as const;
  const district = extractSerializableBuildings(tourBuildings(raw, grid), lng, lat, limit, bounds);
  if (district.features.length) return district.features;
  const towers = raw.filter(item => inTowerPass(item.id, buildingElevations(item.properties)!.top));
  return extractSerializableBuildings(towers, lng, lat, limit, bounds).features;
}

function lerpBounds(inner: SupplementBounds, outer: SupplementBounds, t: number): SupplementBounds {
  return [
    inner[0] + (outer[0] - inner[0]) * t,
    inner[1] + (outer[1] - inner[1]) * t,
    inner[2] + (outer[2] - inner[2]) * t,
    inner[3] + (outer[3] - inner[3]) * t,
  ];
}

/** Merge uncut z14 district PBFs with live viewport features off-thread and select
 * the widest complete building envelope without dropping low-rise neighbours. */
export function selectSupplementedDistrict(options: {
  primary: readonly TiledBuildingFeature[];
  supplement: readonly StreetTile[];
  grid?: DistrictHeights;
  originLng: number;
  originLat: number;
  zoom?: number;
  maxBuildings: number;
  allowDistrict: boolean;
  viewportBounds?: SupplementBounds;
  verifiedBounds?: SupplementBounds;
  needObstructions: boolean;
}): {
  features: BuildingFeatureInput[];
  obstructions?: BuildingFeatureInput[];
  bounds: SupplementBounds | null;
  towersOnly: boolean;
  meshLimit: number;
} {
  const {
    primary,
    supplement,
    grid,
    originLng,
    originLat,
    maxBuildings,
    allowDistrict,
    viewportBounds,
    verifiedBounds,
    needObstructions,
  } = options;
  const { features: suppRaw, coveredZ14 } = decodeStreetTiles(supplement);
  const merged: BuildingFeatureInput[] = [];
  if (coveredZ14.size > 0) {
    for (const item of primary) {
      const cell = item.tile;
      if (cell && cell.z >= 14) {
        const shift = cell.z - 14;
        const x14 = cell.x >> shift;
        const y14 = cell.y >> shift;
        if (coveredZ14.has(y14 * Z14_SIDE + x14)) continue;
      }
      merged.push(item);
    }
    for (const item of suppRaw) merged.push(item);
  } else {
    for (const item of primary) merged.push(item);
  }

  const rawFeatures = tourBuildings(merged, grid);
  const pointBudget = maxBuildings * 18;
  let chosenBounds: SupplementBounds | undefined = verifiedBounds ?? viewportBounds;
  let extraction: { features: BuildingFeatureInput[]; fingerprint: string } = { features: [], fingerprint: "" };

  if (viewportBounds && verifiedBounds) {
    for (const scale of [1, 0.7, 0.45, 0.25, 0]) {
      const candidate = scale === 1 ? verifiedBounds : scale === 0 ? viewportBounds : lerpBounds(viewportBounds, verifiedBounds, scale);
      const attempt = extractSerializableBuildings(rawFeatures, originLng, originLat, maxBuildings, candidate, pointBudget);
      if (attempt.features.length > 0) {
        extraction = attempt;
        chosenBounds = candidate;
        break;
      }
    }
  } else {
    extraction = extractSerializableBuildings(rawFeatures, originLng, originLat, maxBuildings, chosenBounds, pointBudget);
  }

  let towersOnly = false;
  let meshLimit = maxBuildings;
  if (!extraction.features.length && allowDistrict) {
    const towers = rawFeatures.filter(f => !isTourEstimate(f) && inTowerPass(f.id, Number(f.properties?.render_height ?? f.properties?.height)));
    const augmented = grid ? rawFeatures.filter(isTourEstimate).map(feature => ({
      ...feature, properties: { ...feature.properties, render_min_height: 5 },
    })) : [];
    meshLimit = Math.max(maxBuildings, 6800);
    const towerPointBudget = meshLimit * 20;
    const skyline = augmented.length ? [...towers, ...augmented] : towers;
    chosenBounds = verifiedBounds ?? viewportBounds;
    extraction = extractSerializableBuildings(skyline, originLng, originLat, meshLimit, chosenBounds, towerPointBudget);
    if (!extraction.features.length && chosenBounds && viewportBounds && chosenBounds !== viewportBounds) {
      chosenBounds = viewportBounds;
      extraction = extractSerializableBuildings(skyline, originLng, originLat, meshLimit, chosenBounds, towerPointBudget);
    }
    if (augmented.length && !extraction.features.length) {
      chosenBounds = verifiedBounds ?? viewportBounds;
      extraction = extractSerializableBuildings(towers, originLng, originLat, meshLimit, chosenBounds, towerPointBudget);
      if (!extraction.features.length && chosenBounds && viewportBounds && chosenBounds !== viewportBounds) {
        chosenBounds = viewportBounds;
        extraction = extractSerializableBuildings(towers, originLng, originLat, meshLimit, chosenBounds, towerPointBudget);
      }
    }
    towersOnly = true;
  }

  let obstructions: BuildingFeatureInput[] | undefined;
  if (towersOnly && needObstructions && extraction.features.length > 0) {
    const pad = 0.0075 / Math.max(0.15, Math.cos(originLat * Math.PI / 180));
    obstructions = extractSerializableBuildings(
      rawFeatures,
      originLng,
      originLat,
      2300,
      [originLng - pad, originLat - 0.0075, originLng + pad, originLat + 0.0075],
    ).features;
  }

  return {
    features: extraction.features,
    obstructions,
    bounds: chosenBounds ?? null,
    towersOnly,
    meshLimit,
  };
}
