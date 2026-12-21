import { lngLatToMercatorXY } from "../buildings3d/mercator-camera-math";

/** The optional probe follows the lifetime of a single flight and its worker. */
export type FinishApproach = (() => void) & { pace?: () => number };
type Approach = (levels: readonly string[], end: number, center: [number, number], departure: readonly string[]) => void | FinishApproach;
const flights = new WeakMap<object, { prepare: Approach }>();

/** Only the active vector provider can opt its own map into approach tiles. */
export function registerFlightTiles(map: object, prepare: Approach, signal: AbortSignal) {
  if (signal.aborted) return;
  const owner = { prepare };
  flights.set(map, owner);
  signal.addEventListener("abort", () => { if (flights.get(map) === owner) flights.delete(map); }, { once: true });
}

/** A small corridor around the landing point, independent of screen resolution.
 * Prefer a coarser, reusable parent over downloading every crossed level.
 * A point by a tile seam also needs its neighbour on the other side. */
export function flightTiles(center: readonly [number, number], start: number, end: number) {
  if (end - start < 1.5 || end < 7 || ![...center, start, end].every(Number.isFinite)) return [];
  const [u, v] = lngLatToMercatorXY(...center);
  const centerTiles: string[] = [], sides: string[] = [], corners: string[] = [];
  // Add regional coastline/landcover beneath the city as the orbital
  // texture fades. Preserve landing priorities and the overall tile cap.
  const region: string[] = [];
  for (const z of [7, 10, 12, 14, 5]) {
    if (z <= start || z > end) continue;
    const side = 2 ** z;
    const x = u * side, y = Math.max(0, Math.min(side - 1e-8, v * side));
    const i = Math.floor(x), j = Math.floor(y);
    const radius = z === 14 ? .38 : z === 5 ? .35 : .29;
    const dx = x - i < radius ? -1 : x - i > 1 - radius ? 1 : 0;
    const dy = y - j < radius ? -1 : y - j > 1 - radius ? 1 : 0;
    for (const a of dx ? [i, i + dx] : [i]) {
      for (const b of dy ? [j, j + dy] : [j]) {
        const group = z === 5 ? region : a === i && b === j ? centerTiles : a === i || b === j ? sides : corners;
        if (b >= 0 && b < side) group.push(z + "/" + ((a % side + side) % side) + "/" + b);
      }
    }
  }
  const rim = [...sides, ...corners.reverse()];
  // Protect the nearest building parts at seams. Also reserve the regional
  // centre when the remaining levels all happen to cross a tile boundary.
  return [...centerTiles, ...rim.filter(key => key.startsWith("14/")), ...region.slice(0, 1),
    ...rim.filter(key => !key.startsWith("14/")), ...region.slice(1)].slice(0, 12);
}

export function prepareFlightTiles(map: object, center: [number, number], start: number, end: number,
  from?: { lng: number; lat: number }, departureZoom = start) {
  const prepare = flights.get(map)?.prepare;
  if (!prepare) return;
  const tiles = flightTiles(center, start, end);
  const departure = from ? flightTiles([from.lng, from.lat], Math.min(start, end), departureZoom)
    .filter(cell => !cell.startsWith("14/") && !tiles.includes(cell)) : [];
  if (tiles.length || departure.length) return prepare(tiles, end, center, departure);
}
