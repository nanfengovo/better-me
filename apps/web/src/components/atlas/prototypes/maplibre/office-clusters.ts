import type { LayerSpecification, MapGeoJSONFeature, SourceSpecification } from "maplibre-gl";
import type { BucketGeoJSON } from "../map-performance";

/** The summary counts distinct marked positions, never rings, repeated addresses or invented jobs. */
export { CITY_DETAIL_ZOOM as OFFICE_DETAIL_ZOOM } from "../../city-distribution";
import { CITY_DETAIL_ZOOM as OFFICE_DETAIL_ZOOM } from "../../city-distribution";
export const OFFICE_OVERVIEW = "office-overview";
export const OFFICE_HIT_LAYERS = ["office-groups", "office-points"];

export function overviewPositions(data: BucketGeoJSON) {
  const positions = new Map<string, { type: "Feature"; geometry: BucketGeoJSON["features"][number]["geometry"]; properties: {
    coordinateKey: string; color: string; stackCount: number;
  } }>();
  for (const { geometry, properties: point } of data.features) {
    if (point.kind !== "core" && point.kind !== "stack") continue;
    const coordinateKey = geometry.coordinates.join(",");
    if (point.kind === "core" && positions.has(coordinateKey)) continue;
    positions.set(coordinateKey, { type: "Feature", geometry, properties: {
      coordinateKey, color: point.color, stackCount: point.stackLocationCount ?? 1,
    } });
  }
  return { type: "FeatureCollection" as const, features: [...positions.values()] };
}

export function officeOverviewSource(data: BucketGeoJSON): SourceSpecification {
  return {
    type: "geojson", data: overviewPositions(data), cluster: true, clusterRadius: 70,
    clusterMaxZoom: OFFICE_DETAIL_ZOOM - 1, maxzoom: OFFICE_DETAIL_ZOOM, buffer: 80,
  };
}

export function officeOverviewLayers(light: boolean): LayerSpecification[] {
  const overview = { source: OFFICE_OVERVIEW, maxzoom: OFFICE_DETAIL_ZOOM };
  const ink = light ? "#155b70" : "#123f56";
  const rim = light ? "#ffffff" : "#99e9dd";
  return [
    {
      ...overview, id: "office-points", type: "circle", filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-pitch-alignment": "viewport",
        "circle-color": ["case", [">", ["get", "stackCount"], 1], "#0f766e", ["get", "color"]],
        "circle-radius": ["case", [">", ["get", "stackCount"], 1], 12, 6],
        "circle-stroke-color": rim, "circle-stroke-width": 1.6,
      },
    },
    {
      ...overview, id: "office-groups", type: "circle", filter: ["has", "point_count"],
      paint: {
        "circle-pitch-alignment": "viewport",
        "circle-color": ink, "circle-stroke-color": rim, "circle-stroke-width": 2,
        "circle-radius": ["step", ["get", "point_count"], 14, 10, 16, 100, 18, 1000, 21],
      },
    },
    {
      ...overview, id: "office-group-counts", type: "symbol",
      filter: ["any", ["has", "point_count"], [">", ["get", "stackCount"], 1]],
      layout: {
        "text-field": ["to-string", ["coalesce", ["get", "point_count"], ["get", "stackCount"]]],
        "text-font": ["Noto Sans Regular"], "text-size": 12,
        "text-anchor": "center", "text-allow-overlap": true, "text-ignore-placement": true,
      },
      paint: { "text-color": "#ffffff", "text-halo-width": 0.35, "text-halo-color": "#ffffff" },
    },
  ];
}

/** Only intersect visible positions below the split zoom. The cluster center is for zooming only. */
export function officeOverviewHit(features: readonly Pick<MapGeoJSONFeature, "geometry" | "properties" | "layer">[],
  pointer: { x: number; y: number }, project: (point: [number, number]) => { x: number; y: number }, radius: number) {
  const visible = new Set<string>();
  let group: { center: [number, number]; count: number } | undefined;
  let closest = radius;
  for (const hit of features) {
    if (!OFFICE_HIT_LAYERS.includes(hit.layer?.id) || hit.geometry?.type !== "Point") continue;
    const center = hit.geometry.coordinates as [number, number];
    const { x, y } = project(center);
    const distance = Math.hypot(x - pointer.x, y - pointer.y);
    if (hit.layer.id === "office-points" && typeof hit.properties.coordinateKey === "string") {
      visible.add(hit.properties.coordinateKey);
    }
    if (distance <= closest) {
      closest = distance;
      group = hit.layer.id === "office-groups" ? { center, count: Number(hit.properties.point_count) } : undefined;
    }
  }
  return { visible, group };
}
