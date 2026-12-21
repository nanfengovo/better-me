import { lngLatToMercatorXY } from "../buildings3d/mercator-camera-math";

const unit = (x: number) => Math.min(1, Math.max(0, x));

/** Shared with the draw pass. An early street tile is still invisible
 * during the regional part of the flight. */
export function tileReveal(level: number, zoom: number) {
  if (zoom > level + 5) return 0;
  return level === 5 ? unit((zoom - 5.05) / 1.3) : unit((zoom - level + .54) / 1.16);
}

function slowBy(distance: number, span = 1.8, floor = .06) {
  const f = unit(distance / span);
  return 1 - (1 - floor) * f * f * (3 - 2 * f);
}

/** Watch only tiles from this approach. The outer quarter of each
 * unpaired edge feathers out, so an address on a seam needs both sides.
 * The renderer tests the four axial neighbours, including world wrap. */
export function flightPreview(center: [number, number], cells: readonly string[], departing: boolean, start = 15.4) {
  const [u, v] = lngLatToMercatorXY(...center);
  const centres = new Set<string>();
  const bandFor = (z: number) => {
    const n = 2 ** z, x = u * n, y = Math.max(0, Math.min(n - 1e-8, v * n));
    const i = Math.floor(x), j = Math.floor(y);
    const key = (a: number, b: number) => z + "/" + ((a % n + n) % n) + "/" + b;
    centres.add(key(i, j));
    const pending = new Set([key(i, j)]);
    if (x - i < .12) pending.add(key(i - 1, j));
    if (x - i > .88) pending.add(key(i + 1, j));
    if (y - j < .12 && j > 0) pending.add(key(i, j - 1));
    if (y - j > .88 && j + 1 < n) pending.add(key(i, j + 1));
    return { z, pending, requested: [...pending].every(path => cells.includes(path)), ready: Infinity };
  };
  const region = bandFor(7), city = bandFor(10), district = bandFor(12);
  const bands = [region, city, district];
  const waiting = (band: typeof region) => band.requested && band.pending.size > 0;
  const visible = (band: typeof region, zoom: number) => !band.pending.size && tileReveal(band.z, zoom) >= .4;

  return {
    isCentre: (cell: string) => centres.has(cell),
    accept(cell: string, now: number) {
      for (const band of bands) {
        if (band.pending.delete(cell) && !band.pending.size) band.ready = now;
      }
    },
    tint(zoom: number, now: number) {
      let detail = 0;
      for (const { z, ready } of bands) detail = Math.max(detail, tileReveal(z, zoom) * unit((now - ready) / 200));
      return .5 + .5 * detail;
    },
    pace(zoom: number) {
      if (departing) {
        // Reuse only cached parents on the way out. Give their worker
        // time to redraw before the native streets shrink out of view.
        // Native coverage at the edges can run out in under one zoom
        // level. Leave the city only once its wider parent can fill in.
        if (waiting(city) || waiting(district) || (!city.requested && !district.requested && waiting(region))) {
          return slowBy(Math.min(start - .16, 15.25) - zoom, .52, .018);
        }
        if (waiting(region)) return slowBy(11.8 - zoom);
        return 1;
      }
      if (visible(district, zoom)) return 1;
      if (waiting(region) && !visible(city, zoom)) return slowBy(zoom - 5.7);
      if (waiting(city)) return slowBy(zoom - 8.7);
      return 1;
    },
  };
}
