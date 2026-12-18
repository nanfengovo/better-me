import type { MapBucket } from "@better-me/opportunities";
import { CHINA_BOUNDS, type AtlasMode, type BoundaryFeature, type Coordinate } from "./prototypes/types";

export type OverviewView = { x: number; y: number; zoom: number };
export type OverviewSize = { width: number; height: number };
export type OverviewBounds = readonly [number, number, number, number];
export type OverviewPoint = { bucket: MapBucket; city: boolean; x: number; y: number };
export type OverviewGroup = { x: number; y: number; points: OverviewPoint[] };

const rad = Math.PI / 180;
const clamp = (n: number, span: number) => Math.max(-span, Math.min(span, n));
export const pixelsPerDegree = (zoom: number) => 512 * 2 ** zoom / 360;
export const limitZoom = (zoom: number) => Math.max(-2, Math.min(16, zoom));
/** Web Mercator in units of longitude. Never modify, re-geocode or persist a source coordinate. */
export const projectY = (lat: number) => -Math.asinh(Math.tan(clamp(lat, 85.05112878) * rad)) / rad;
export const unprojectY = (y: number) => -Math.atan(Math.sinh(clamp(y, 180) * rad)) / rad;

export function frameOverview(mode: AtlasMode, size: OverviewSize, bounds?: OverviewBounds, maxZoom = 9): OverviewView {
  const [west, south, east, north] = bounds?.every(Number.isFinite) && bounds[0] <= bounds[2] && bounds[1] <= bounds[3]
    ? bounds : mode === "domestic" ? CHINA_BOUNDS : [-180, -82, 180, 82];
  const top = projectY(north), bottom = projectY(south);
  const ratio = Math.min(Math.max(64, size.width - 120) / Math.max(.0001, east - west),
    Math.max(64, size.height - 132) / Math.max(.0001, bottom - top));
  return { x: (east + west) / 2, y: (top + bottom) / 2, zoom: limitZoom(Math.min(maxZoom, Math.log2(ratio / pixelsPerDegree(0)))) };
}

export function moveOverview(view: OverviewView, dx: number, dy: number): OverviewView {
  return { x: clamp(view.x + dx / pixelsPerDegree(view.zoom), 180), y: clamp(view.y + dy / pixelsPerDegree(view.zoom), 180), zoom: view.zoom };
}

export function zoomOverview(view: OverviewView, step: number, offsetX = 0, offsetY = 0): OverviewView {
  const zoom = limitZoom(view.zoom + step);
  const ratio = 2 ** (zoom - view.zoom) - 1;
  return moveOverview({ ...view, zoom }, offsetX * ratio, offsetY * ratio);
}

/** One stable path per feature. Fill even-odd so inner rings remain holes. */
export function overviewPath(feature: BoundaryFeature) {
  const geometry = feature.geometry;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons.map(polygon => polygon.map(ring => {
    const vertex = ([lng, lat]: Coordinate) => lng + "," + projectY(lat).toFixed(6);
    return "M" + ring.map(vertex).join("L") + "Z";
  }).join("")).join("");
}

/** Collapse close screen positions around a real location, not an invented centroid.
 * A group opens a selector; its position is never used as an address. */
export function groupOverviewPoints(points: readonly OverviewPoint[], view: OverviewView, size: OverviewSize) {
  const groups: OverviewGroup[] = [], cells = new Map<string, OverviewGroup[]>();
  const scale = pixelsPerDegree(view.zoom);
  const spacing = 36;
  for (const point of points) {
    const x = (point.x - view.x) * scale + size.width / 2;
    const y = (point.y - view.y) * scale + size.height / 2;
    if (x < 0 || y < 0 || x > size.width || y > size.height) continue;
    const col = Math.floor(x / spacing), row = Math.floor(y / spacing);
    let hit: OverviewGroup | undefined;
    for (let i = col - 1; !hit && i <= col + 1; i++) for (let j = row - 1; !hit && j <= row + 1; j++) {
      hit = cells.get(i + "/" + j)?.find(g => (g.x - x) ** 2 + (g.y - y) ** 2 < spacing ** 2);
    }
    if (hit) hit.points.push(point);
    else {
      const group = { x, y, points: [point] }, key = col + "/" + row;
      groups.push(group);
      cells.set(key, [...(cells.get(key) ?? []), group]);
    }
  }
  return groups;
}
