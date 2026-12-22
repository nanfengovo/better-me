import type { FilterSpecification, Map as MapLibreMap } from "maplibre-gl";
import { lngLatToMercatorXY } from "./mercator-camera-math";

type ResponseMetadata = { cacheControl: string | null; expires: string | null; etag?: string };
type Cell = { x: number; y: number; z: number };
export type StreetTile = Cell & { bytes: ArrayBuffer };
export type StreetFeature = Pick<ReturnType<MapLibreMap["querySourceFeatures"]>[number], "id" | "geometry" | "properties"> & { tile?: Cell };
/** Both the live viewport and the optional native-tile fallback provide
 * the same unprojected WGS84 geometry and apply the style's predicates. */
export type StreetSource = {
  getStyle?: MapLibreMap["getStyle"];
  getSource?: (source: string) => unknown;
  getZoom?: () => number;
  querySourceFeatures: (source: string, options: { sourceLayer: string; filter?: FilterSpecification }) => StreetFeature[];
};

const MAX_BYTES = 6 * 1024 * 1024;
const SIDE = 1 << 14;
const sources = new WeakMap<object, (longitude: number, latitude: number) => StreetTile[]>();
const districtSources = new WeakMap<object, (longitude: number, latitude: number, bounds?: readonly [number, number, number, number]) => StreetTile[]>();
export const nativeStreetTiles = (map: object, longitude: number, latitude: number) =>
  sources.get(map)?.(longitude, latitude) ?? [];
export const districtStreetTiles = (
  map: object,
  longitude: number,
  latitude: number,
  bounds?: readonly [number, number, number, number],
) => districtSources.get(map)?.(longitude, latitude, bounds) ?? nativeStreetTiles(map, longitude, latitude);

/** A deep zoom splits the provider's z14 PBF into small child tiles. Retain
 * only the last few uncut responses already fetched by this map. The window
 * never requests other URLs, persists coordinates, or outlives its owner. */
export function createStreetTileWindow(signal: AbortSignal) {
  const data = new Map<number, StreetTile & { url: string; until: number; response?: ResponseMetadata }>();
  let used = 0, revision = "";
  function clear() { data.clear(); used = 0; }
  signal.addEventListener("abort", clear, { once: true });
  function remember(url: string, bytes: ArrayBuffer, until = Infinity, response?: ResponseMetadata) {
    if (signal.aborted) return;
    const parsed = /\/planet\/([\w.-]+)\/14\/(\d+)\/(\d+)\.pbf(?:\?|$)/.exec(url);
    if (!parsed) return;
    const x = Number(parsed[2]), y = Number(parsed[3]);
    if (!(x < SIDE && y < SIDE)) return;
    const eligible = bytes.byteLength > 0 && bytes.byteLength <= MAX_BYTES && until > performance.now();
    if (parsed[1] !== revision) {
      if (!eligible) return;
      clear();
      revision = parsed[1]!;
    }
    const key = y * SIDE + x;
    used -= data.get(key)?.bytes.byteLength ?? 0;
    data.delete(key);
    if (!eligible) return;
    used += bytes.byteLength;
    data.set(key, { x, y, z: 14, bytes, url, until, response });
    while (used > MAX_BYTES || data.size > 10) {
      const first = data.keys().next().value!;
      used -= data.get(first)!.bytes.byteLength;
      data.delete(first);
    }
  }
  // At most ten entries. Keep the native district bytes as the sole owner.
  function copyResponse(url: string) {
    if (signal.aborted) return;
    const now = performance.now();
    for (const tile of data.values()) {
      if (tile.url !== url || !tile.response || tile.until <= now) continue;
      const remaining = Math.floor((tile.until - now) / 1000);
      const policy = tile.response.cacheControl?.split(",").filter(part => !/^\s*max-age\s*=/i.test(part)) ?? [];
      return { ...tile.response, cacheControl: [...policy, "max-age=" + remaining].join(","),
        data: tile.bytes.slice(0) };
    }
  }
  function nearby(longitude: number, latitude: number) {
    const [x, y] = lngLatToMercatorXY(longitude, latitude);
    const col = Math.floor(x * SIDE), row = Math.floor(y * SIDE);
    const result: StreetTile[] = [];
    const now = performance.now();
    for (const a of [col, col + (x * SIDE - col < .5 ? -1 : 1)]) {
      for (const b of [row, row + (y * SIDE - row < .5 ? -1 : 1)]) {
        const tile = data.get(b * SIDE + ((a % SIDE) + SIDE) % SIDE);
        if (!tile || tile.until <= now) {
          if (!result.length) return [];
          continue;
        }
        result.push({ x: tile.x, y: tile.y, z: tile.z, bytes: tile.bytes.slice(0) });
      }
    }
    return result;
  }
  function withinBounds(
    longitude: number,
    latitude: number,
    bounds?: readonly [number, number, number, number],
  ) {
    if (!bounds) return nearby(longitude, latitude);
    const [cx, cy] = lngLatToMercatorXY(longitude, latitude);
    const centerCol = ((Math.floor(cx * SIDE) % SIDE) + SIDE) % SIDE;
    const centerRow = Math.floor(cy * SIDE);
    const now = performance.now();
    const centerTile = data.get(centerRow * SIDE + centerCol);
    if (!centerTile || centerTile.until <= now) return [];
    const [w0, s0] = lngLatToMercatorXY(bounds[0], Math.max(-85.05, Math.min(85.05, bounds[1])));
    const [e0, n0] = lngLatToMercatorXY(bounds[2], Math.max(-85.05, Math.min(85.05, bounds[3])));
    const left = Math.max(0, Math.floor(w0 * SIDE) - 1);
    const right = Math.min(SIDE - 1, Math.floor(e0 * SIDE) + 1);
    const top = Math.max(0, Math.floor(n0 * SIDE) - 1);
    const bottom = Math.min(SIDE - 1, Math.floor(s0 * SIDE) + 1);
    const result: StreetTile[] = [{ x: centerTile.x, y: centerTile.y, z: centerTile.z, bytes: centerTile.bytes.slice(0) }];
    for (const tile of data.values()) {
      if (tile === centerTile || tile.until <= now) continue;
      if (tile.x >= left && tile.x <= right && tile.y >= top && tile.y <= bottom) {
        result.push({ x: tile.x, y: tile.y, z: tile.z, bytes: tile.bytes.slice(0) });
      }
    }
    return result;
  }
  return {
    clear,
    remember,
    copyResponse,
    attach(map: object) {
      sources.set(map, nearby);
      districtSources.set(map, withinBounds);
    },
  };
}
