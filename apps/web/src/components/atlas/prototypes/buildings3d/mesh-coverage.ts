import type { Map as MapLibreMap } from "maplibre-gl";
import type { BuildingFeatureInput } from "./mercator-camera-math";

export type BuildingBounds = [number, number, number, number];
export type TileCell = { x: number; y: number; z: number };

export const Z14_SIDE = 1 << 14;

export function containsBounds(outer: BuildingBounds, inner: BuildingBounds): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

export function boundsOverlapRatio(covered: BuildingBounds, view: BuildingBounds): number {
  const vw = view[2] - view[0];
  const vh = view[3] - view[1];
  if (vw <= 0 || vh <= 0) return 1;
  const ow = Math.min(covered[2], view[2]) - Math.max(covered[0], view[0]);
  const oh = Math.min(covered[3], view[3]) - Math.max(covered[1], view[1]);
  if (ow <= 0 || oh <= 0) return 0;
  return (ow * oh) / (vw * vh);
}

export function tilesCoverZ14Point(tiles: readonly TileCell[], lng: number, lat: number): boolean {
  const clampLng = Math.max(-180, Math.min(180 - 1e-9, lng));
  const clampLat = Math.max(-85.051128, Math.min(85.051128, lat));
  const col = Math.floor((clampLng + 180) / 360 * Z14_SIDE);
  const row = Math.floor((1 - Math.asinh(Math.tan(clampLat * Math.PI / 180)) / Math.PI) * Z14_SIDE / 2);
  for (const t of tiles) {
    if (t.z === 14 && t.x === col && t.y === row) return true;
  }
  return false;
}

/**
 * At steep inclinations (48°–78° skyline), `map.getBounds()` shoots 10–35 km to
 * the horizon into coarse z8–z12 tiles where 3D extrusions are faded out.
 * Clamp the active 3D building envelope to the near/mid-field around `center`.
 */
export function readBuildingViewportBounds(map: MapLibreMap): BuildingBounds | undefined {
  try {
    const bounds = map.getBounds?.();
    if (!bounds) return undefined;
    const raw: BuildingBounds = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
    const pitch = map.getPitch?.() ?? 0;
    if (pitch <= 5 || !raw.every(Number.isFinite)) return raw;
    const center = map.getCenter?.();
    const zoom = map.getZoom?.() ?? 0;
    if (!center || zoom <= 13) return raw;
    const canvas = map.getCanvas?.();
    const w = Math.max(360, canvas?.clientWidth || 640);
    const h = Math.max(360, canvas?.clientHeight || 540);
    const worldDegPerPx = 360 / (512 * 2 ** zoom);
    const cosLat = Math.max(0.15, Math.cos(center.lat * Math.PI / 180));
    // Permit ~1.9x flat half-span for tilted perspective foreshortening, bounded to a ~2.2 km district radius.
    const maxHalfLng = Math.min(0.022 / cosLat, Math.max(0.0042, (w * 0.5) * worldDegPerPx * 1.9));
    const maxHalfLat = Math.min(0.020, Math.max(0.0038, (h * 0.5) * worldDegPerPx * cosLat * 1.9));
    return [
      Math.max(raw[0], center.lng - maxHalfLng),
      Math.max(raw[1], center.lat - maxHalfLat),
      Math.min(raw[2], center.lng + maxHalfLng),
      Math.min(raw[3], center.lat + maxHalfLat),
    ];
  } catch {
    return undefined;
  }
}

export function tilesCoverZ14Rect(tiles: readonly TileCell[], bounds: BuildingBounds): boolean {
  const z14 = new Set<number>();
  for (const t of tiles) {
    if (t.z === 14) z14.add(t.y * Z14_SIDE + t.x);
  }
  if (!z14.size) return false;
  const clampLng = (lng: number) => Math.max(-180, Math.min(180 - 1e-9, lng));
  const clampLat = (lat: number) => Math.max(-85.051128, Math.min(85.051128, lat));
  const col = (lng: number) => Math.floor((clampLng(lng) + 180) / 360 * Z14_SIDE);
  const row = (lat: number) => Math.floor((1 - Math.asinh(Math.tan(clampLat(lat) * Math.PI / 180)) / Math.PI) * Z14_SIDE / 2);
  const left = col(bounds[0]), right = col(bounds[2]), top = row(bounds[3]), bottom = row(bounds[1]);
  if (right < left || bottom < top || (right - left + 1) * (bottom - top + 1) > 64) return false;
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (!z14.has(y * Z14_SIDE + x)) return false;
    }
  }
  return true;
}

export function collectMapCoveringTiles(map: MapLibreMap, sourceId: string): TileCell[] {
  try {
    if (map.isSourceLoaded?.(sourceId) === false || typeof map.coveringTiles !== "function") return [];
    const source = map.getSource?.(sourceId) as {
      type?: string;
      tileSize?: number;
      minzoom?: number;
      maxzoom?: number;
      roundZoom?: boolean;
    } | undefined;
    if (!source || typeof source.maxzoom !== "number") return [];
    const maxzoom = source.type === "vector" && typeof map.getMaxZoom === "function"
      ? Math.max(source.maxzoom, map.getMaxZoom() - 4)
      : source.maxzoom;
    const ids = map.coveringTiles({
      tileSize: source.tileSize ?? 512,
      ...(source.minzoom !== undefined ? { minzoom: source.minzoom } : {}),
      maxzoom,
      ...(source.roundZoom !== undefined ? { roundZoom: source.roundZoom } : {}),
    });
    const out: TileCell[] = [];
    for (const id of ids) {
      const c = (id as { canonical?: TileCell } | undefined)?.canonical;
      if (c && Number.isInteger(c.z) && Number.isInteger(c.x) && Number.isInteger(c.y)) out.push(c);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Certify padded mesh coverage across multi-zoom frustum tiles (e.g. z16/z17
 * foreground + z13/z14 horizon) and uncut z14 supplement PBF extents.
 */
export function verifiedMeshBounds(
  features: readonly BuildingFeatureInput[],
  padded?: BuildingBounds,
  view?: BuildingBounds,
  extraTiles?: readonly TileCell[],
): BuildingBounds | null {
  if (!padded || !view || padded === view) return padded ?? view ?? null;
  const byZoom = new Map<number, Set<string>>();
  let minZ = Infinity;
  let maxZ = -Infinity;
  const addCell = (cell?: TileCell) => {
    if (!cell || !Number.isInteger(cell.z) || cell.z < 0 || cell.z > 24) return;
    let set = byZoom.get(cell.z);
    if (!set) {
      set = new Set<string>();
      byZoom.set(cell.z, set);
    }
    set.add(`${cell.x}/${cell.y}`);
    if (cell.z < minZ) minZ = cell.z;
    if (cell.z > maxZ) maxZ = cell.z;
  };
  for (const item of features) addCell((item as { tile?: TileCell }).tile);
  if (extraTiles) for (const cell of extraTiles) addCell(cell);
  if (!byZoom.size) return padded; // Non-tiled input.

  const checkZ = Math.min(16, maxZ);
  const effectiveMinZ = Math.min(minZ, checkZ);
  const n = 2 ** checkZ;
  const clampLng = (lng: number) => Math.max(-180, Math.min(180 - 1e-9, lng));
  const clampLat = (lat: number) => Math.max(-85.051128, Math.min(85.051128, lat));
  const column = (lng: number) => Math.floor((clampLng(lng) + 180) / 360 * n);
  const row = (lat: number) => Math.floor((1 - Math.asinh(Math.tan(clampLat(lat) * Math.PI / 180)) / Math.PI) * n / 2);

  const cellCovered = (x: number, y: number): boolean => {
    for (let pz = checkZ; pz >= effectiveMinZ; pz--) {
      const set = byZoom.get(pz);
      if (!set) continue;
      const shift = checkZ - pz;
      if (set.has(`${x >> shift}/${y >> shift}`)) return true;
    }
    return false;
  };

  const rectCovered = (bounds: BuildingBounds): boolean => {
    const left = column(bounds[0]);
    const right = column(bounds[2]);
    const top = row(bounds[3]);
    const bottom = row(bounds[1]);
    if (right < left || bottom < top || (right - left + 1) * (bottom - top + 1) > 4096) return false;
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        if (!cellCovered(x, y)) return false;
      }
    }
    return true;
  };

  let best: BuildingBounds = [...view];
  for (const amount of [1, 0.75, 0.5, 0.25, 0.125]) {
    const candidate = view.map((v, i) => v + (padded[i]! - v) * amount) as BuildingBounds;
    if (rectCovered(candidate)) {
      best = candidate;
      if (amount === 1) return best;
      break;
    }
  }

  // Expand each cardinal side independently so one uncached edge or horizon tile
  // never discards verified padding on the other three sides.
  for (const side of [0, 1, 2, 3] as const) {
    const target = padded[side]!;
    const origin = view[side]!;
    if (best[side] === target) continue;
    for (const amount of [1, 0.75, 0.5, 0.25, 0.125]) {
      const edge = origin + (target - origin) * amount;
      if ((side < 2 && edge >= best[side]!) || (side >= 2 && edge <= best[side]!)) break;
      const strip: BuildingBounds = side === 0
        ? [edge, best[1], best[0], best[3]]
        : side === 1
          ? [best[0], edge, best[2], best[1]]
          : side === 2
            ? [best[2], best[1], edge, best[3]]
            : [best[0], best[3], best[2], edge];
      if (rectCovered(strip)) {
        best[side] = edge;
        break;
      }
    }
  }
  return best;
}
