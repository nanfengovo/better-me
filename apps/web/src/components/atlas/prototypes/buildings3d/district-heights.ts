import type { BuildingFeatureInput } from "./mercator-camera-math";
import { LANDMARK_PARTS } from "./city-landmarks";

// Fixed public windows match scripts/atlas-blender/height_map.py.
// Single-channel metres. Zero is "no estimate". Never sample a home,
// commute or office to request external data.
export const HEIGHT_WINDOWS = [
  [121.500, 31.239], [114.054, 22.542], [114.105, 22.547], [113.942, 22.521],
] as const;
const N = 512;
const degrees = 10 * 360 / 40075016.69;
const parts = new Set(LANDMARK_PARTS);
// A source may have arbitrary user attributes. Mark only our own ephemeral
// objects, never trust a feature property as evidence of an estimate.
const estimates = new WeakSet<BuildingFeatureInput>();
export const isTourEstimate = (feature: BuildingFeatureInput) => estimates.has(feature);
export type DistrictHeights = { index: number; metres: Uint8Array };
export function heightWindow(longitude: number, latitude: number) {
  return HEIGHT_WINDOWS.findIndex(([x, y]) => Math.abs(latitude - y) < degrees * N / 2 &&
    Math.abs(longitude - x) * Math.cos(y * Math.PI / 180) < degrees * N / 2);
}

function contains(x: number, y: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a[1]! > y) !== (b[1]! > y) && x < (b[0]! - a[0]!) * (y - a[1]!) / (b[1]! - a[1]!) + a[0]!) inside = !inside;
  }
  return inside;
}

// Angular lookup at 10 m cell centres. Do not borrow a nearby tower's
// height for a small roof, a thin wall, a courtyard or a clipped fragment.
export function sampleHeight(grid: DistrictHeights, polygon: number[][][]) {
  const center = HEIGHT_WINDOWS[grid.index], ring = polygon[0];
  if (!center || !ring || ring.length < 4 || ring.length > 96 || polygon.length > 8 ||
      polygon.some(loop => loop.length > 96 || loop.length < 4)) return;
  const [cx, cy] = center;
  const dx = degrees / Math.cos(cy * Math.PI / 180);
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const pos of ring) {
    w = Math.min(w, pos[0]!); e = Math.max(e, pos[0]!);
    s = Math.min(s, pos[1]!); n = Math.max(n, pos[1]!);
  }
  if (!(e - w >= 1.5 * dx && n - s >= 1.5 * degrees) || e - w > dx * 21 || n - s > degrees * 21) return;
  const left = Math.floor((w - cx) / dx + N / 2), right = Math.floor((e - cx) / dx + N / 2);
  const top = Math.floor((cy - n) / degrees + N / 2), bottom = Math.floor((cy - s) / degrees + N / 2);
  if (left < 0 || top < 0 || right >= N || bottom >= N) return;
  const step = Math.max(1, Math.ceil(Math.max(right - left, bottom - top) / 5));
  let count = 0;
  const values: number[] = [];
  for (let v = top; v <= bottom; v += step) {
    const y = cy - (v + .5 - N / 2) * degrees;
    for (let u = left; u <= right; u += step) {
      const x = cx + (u + .5 - N / 2) * dx;
      if (!contains(x, y, ring) || polygon.some((hole, i) => i > 0 && contains(x, y, hole))) continue;
      count++;
      const z = grid.metres[v * N + u]!;
      if (z >= 9 && z <= 45) values.push(z);
    }
  }
  if (values.length < 4 || values.length < count * .60) return;
  values.sort((a, b) => a - b);
  return values[Math.floor((values.length - 1) * .5)];
}

/** OpenMapTiles coalesces unrelated roofs into one MultiPolygon at the
 * fallback 5 m height. Only enrich anonymous background groups in a
 * separate rendering copy. Keep standalone geometry, annotated
 * heights, model parts and the original source used for job selection. */
export function tourBuildings(input: BuildingFeatureInput[], grid?: DistrictHeights) {
  if (!grid || grid.metres.length !== N * N) return input;
  const center = HEIGHT_WINDOWS[grid.index];
  if (!center) return input;
  const maxY = degrees * (N / 2 + 21), maxX = maxY / Math.cos(center[1] * Math.PI / 180);
  const result: BuildingFeatureInput[] = [];
  let budget = 6000;
  for (const feature of input) {
    const p = feature.properties;
    if (!p || p.render_height !== 5 || p.height != null || p.levels != null || p["building:levels"] != null ||
        p.colour || p.color || p.hide_3d || p.render_min_height || p.min_height || parts.has(Number(feature.id)) ||
        feature.geometry.type !== "MultiPolygon" || feature.geometry.coordinates.length < 2) {
      result.push(feature);
      continue;
    }
    const groups = new Map<number, number[][][][]>();
    for (const polygon of feature.geometry.coordinates) {
      // Buffered vector tiles can extend well beyond the four windows.
      // Unrelated blocks should not spend the district's sampling budget.
      const point = polygon[0]?.[0];
      const near = budget > 0 && point && Math.abs(point[0]! - center[0]) < maxX && Math.abs(point[1]! - center[1]) < maxY;
      const height = near ? sampleHeight(grid, polygon) ?? 5 : 5;
      if (near) budget--;
      const group = groups.get(height);
      if (group) group.push(polygon);
      else groups.set(height, [polygon]);
    }
    if (!groups.size || (groups.size === 1 && groups.has(5))) {
      result.push(feature);
      continue;
    }
    for (const [height, coordinates] of groups) {
      const copy: BuildingFeatureInput = { id: feature.id, geometry: { type: "MultiPolygon", coordinates },
        properties: height === 5 ? p : { ...p, render_height: height } };
      if (height !== 5) estimates.add(copy);
      result.push(copy);
    }
  }
  return result;
}
