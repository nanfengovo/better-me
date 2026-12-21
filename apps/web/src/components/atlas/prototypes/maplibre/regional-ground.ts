import type { LngLatBounds } from "maplibre-gl";
import { cityTexture } from "../buildings3d/city-texture";
import { lngLatToMercatorXY } from "../buildings3d/mercator-camera-math";

// The two Web Mercator squares are baked by scripts/atlas-blender/regions.py.
// Their exterior 15% blends into the normal overview. No camera coordinate
// is ever sent to a separate service to fill an in-flight gap.
const regions = [
  { name: "east", center: [117, 31], degrees: 30, url: () => new URL("./orbital-east.webp", import.meta.url) },
  { name: "atlantic", center: [-74, 40.5], degrees: 22.5, url: () => new URL("./orbital-atlantic.webp", import.meta.url) },
].map(({ name, center, degrees, url }) => {
  const [u, v] = lngLatToMercatorXY(center[0]!, center[1]!);
  const size = degrees / 360;
  return { name, url, size, x: u - size / 2, y: v - size / 2 };
});

export function regionalPatch(lng: number, lat: number) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 85) return;
  const [u,v] = lngLatToMercatorXY(lng, lat);
  return regions.find(({ x, y, size }) => {
    const east = u - x - Math.round(u - x), north = v - y;
    return east >= 0 && east <= size && north >= 0 && north <= size;
  });
}

type ViewBounds = Pick<LngLatBounds, "getWest" | "getEast" | "getNorth" | "getSouth">;

// Only ask MapLibre for the projected bounds once the centre leaves the
// patch. At z5.6 its centre can be 8° beyond the coast with land still visible.
function visibleRegion(lng: number, lat: number, bounds?: () => ViewBounds) {
  const hit = regionalPatch(lng, lat);
  if (hit || !bounds) return hit;
  const view = bounds();
  const [west, north] = lngLatToMercatorXY(view.getWest(), Math.min(85, view.getNorth()));
  const [east, south] = lngLatToMercatorXY(view.getEast(), Math.max(-85, view.getSouth()));
  const width = east < west ? east - west + 1 : east - west;
  const middle = west + width / 2;
  // Start decode just off-screen, with a small buffer against subpixel jitter.
  const margin = .5 / 360;
  return regions.find(({ x, y, size }) => {
    const dx = middle - x - size / 2;
    return Math.abs(dx - Math.round(dx)) <= (width + size) / 2 + margin &&
      y <= south + margin && y + size >= north - margin;
  });
}

export function regionalTexture(gl: WebGL2RenderingContext, repaint: () => void) {
  let patch: typeof regions[number] | undefined;
  let texture: ReturnType<typeof cityTexture> | undefined;
  let loaded = 0;
  function dispose() {
    texture?.dispose(false);
    texture = patch = undefined;
    loaded = 0;
  }
  function select(next: typeof patch) {
    if (next === patch) return;
    dispose();
    if (next) {
      patch = next;
      texture = cityTexture(gl, () => { loaded = performance.now(); repaint(); }, next.url(), 0);
    }
  }
  // Start the local decode when the user chooses a destination, before
  // the first orbital frame. Never evict a visible region for a later one.
  function prime(lng: number, lat: number) {
    if (!patch && typeof Image !== "undefined") select(regionalPatch(lng, lat));
  }
  function visible(lng: number, lat: number, zoom: number, bounds?: () => ViewBounds, flying = false) {
    const fadeEnd = flying ? 12 : 10.5;
    const next = zoom > 3.8 && zoom < fadeEnd && typeof Image !== "undefined" ? visibleRegion(lng, lat, bounds) : undefined;
    if (!next && flying) return;
    select(next);
    if (!patch || !texture || !loaded || zoom <= 4.35) return;
    const age = Math.max(0, (performance.now() - loaded) / 155);
    if (age < 1) repaint();
    return { ...patch, texture, alpha: Math.min(age, 1, (zoom - 4.35) / .92, (fadeEnd - zoom) / 1.68) };
  }
  return { prime, visible, dispose };
}

// Separate ocean from land in the Blue Marble composite. Retain vegetation
// and the urban footprint as the high-frequency vector network arrives.
export const REGIONAL_COLOR = /* glsl */ `
uniform vec2 regional;
vec3 terrainTint(vec3 rgb) {
  float phase=regional.x;
  float land=smoothstep(.017,.065,dot(rgb,vec3(.52,.63,-.85)));
  float luma=dot(rgb,vec3(.265,.61,.125));
  float tone=clamp(luma*1.55,.0,.65);
  vec3 sea=mix(vec3(.112,.31,.459),vec3(.53,.73,.84),phase)+vec3(.15,.20,.16)*tone;
  vec3 natural=vec3(.17,.20,.179)+rgb*1.25;
  vec3 dry=mix(natural,vec3(.818,.812,.751)+tone*.29,phase);
  if (regional.y>.5) {
    sea=vec3(.028,.103,.182)+vec3(.076,.14,.165)*tone;
    dry=vec3(.073,.14,.202)+rgb*vec3(.37,.365,.35);
  }
  return mix(sea,dry,land);
}`;
