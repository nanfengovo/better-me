import { buildAccuracyCircleRing } from "./user-location";
import type { AtlasPrototypeProps } from "./types";

/** The search radius is independent of the browser's reported GPS accuracy. */
export function radarArea(center: AtlasPrototypeProps["radarCenter"]) {
  if (!center?.radiusMeters || !Number.isFinite(center.radiusMeters) || center.radiusMeters <= 0 || center.radiusMeters > 5000) return;
  const { longitude, latitude, radiusMeters } = center;
  const ring = buildAccuracyCircleRing(longitude, latitude, radiusMeters);
  if (!ring.length) return;
  const lons = ring.map(([lng]) => lng);
  const lats = ring.map(([, lat]) => lat);
  const bounds: [number, number, number, number] = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  const features = [
    { type: "Feature" as const, properties: { kind: "area" }, geometry: { type: "Polygon" as const, coordinates: [ring] } },
    { type: "Feature" as const, properties: { kind: "center" }, geometry: { type: "Point" as const, coordinates: [longitude, latitude] } },
  ];
  return { bounds, data: { type: "FeatureCollection" as const, features } };
}
