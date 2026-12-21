import type { CustomLayerInterface, Map as AtlasMap, MapMouseEvent } from "maplibre-gl";
import { DEG_TO_RAD, lngLatToMercatorXY } from "../buildings3d/mercator-camera-math";

type Projection = Parameters<CustomLayerInterface["render"]>[1]["defaultProjectionData"];
type GroundFrame = {
  weight: number; sphere: Float64Array; flat: Float64Array; horizon: Float64Array;
  lng: number; lat: number; zoom: number; bearing: number; pitch: number;
  width: number; height: number;
};
const frames = new WeakMap<AtlasMap, GroundFrame>();

/** The native globe shader blends clip-space positions, but map.unproject
 * follows the sphere until the last frame. Retain the two actual matrices
 * only during that blend. Terrain elevation has its own native hit test. */
export function rememberGroundFrame(map: AtlasMap, projection?: Projection) {
  const weight = projection?.projectionTransition;
  if (!projection || !weight || weight >= .999 || !projection.fallbackMatrix || !projection.clippingPlane || map.getTerrain?.()) {
    frames.delete(map);
    return;
  }
  const { lng, lat } = map.getCenter(), previous = frames.get(map);
  const sphere = previous?.sphere ?? new Float64Array(16), flat = previous?.flat ?? new Float64Array(16);
  const horizon = previous?.horizon ?? new Float64Array(4);
  horizon.set(projection.clippingPlane);
  sphere.set(projection.mainMatrix);
  flat.set(projection.fallbackMatrix);
  const host = map.getContainer();
  frames.set(map, { sphere, flat, horizon, weight, lng, lat, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(),
    width: host.clientWidth, height: host.clientHeight });
}

function projectGround(frame: GroundFrame, lng: number, lat: number) {
  if (!Number.isFinite(lng + lat) || Math.abs(lat) > 85) return;
  const { weight, flat, sphere, horizon } = frame;
  const [u, v] = lngLatToMercatorXY(lng, lat);
  const a = lng * DEG_TO_RAD, b = lat * DEG_TO_RAD;
  const x = Math.sin(a) * Math.cos(b), y = Math.sin(b), z = Math.cos(a) * Math.cos(b);
  const worldX = u + Math.round((frame.lng - lng) / 360);
  const clip = (i: number) =>
    weight * (sphere[i]! * x + sphere[i + 4]! * y + sphere[i + 8]! * z + sphere[i + 12]!) +
    (1 - weight) * (flat[i]! * worldX + flat[i + 4]! * v + flat[i + 12]!);
  const w = clip(3);
  if (!(w > 0)) return;
  const visible = x * horizon[0]! + y * horizon[1]! + z * horizon[2]! + horizon[3]! >= 0;
  return { visible, x: frame.width * .5 * (1 + clip(0) / w), y: frame.height * .5 * (1 - clip(1) / w) };
}

/** Correct only an explicit ground pick. No camera mutation, GL readback
 * or per-job iteration. On a stale frame or a horizon singularity retain
 * the engine's result rather than recording an unstable coordinate. */
export function pickedGround(map: AtlasMap, { point, lngLat }: Pick<MapMouseEvent, "point" | "lngLat">) {
  const frame = frames.get(map);
  if (!frame || !point || !lngLat || map.getTerrain?.() || map.getProjection?.()?.type !== "globe") return lngLat;
  const center = map.getCenter(), host = map.getContainer();
  if (!frame.width || !frame.height || host.clientWidth !== frame.width || host.clientHeight !== frame.height ||
      frame.zoom !== map.getZoom() || frame.bearing !== map.getBearing() || frame.pitch !== map.getPitch() ||
      frame.lng !== center.lng || frame.lat !== center.lat) return lngLat;

  // Near the horizon, the spherical inverse can hit the sky even when
  // the blended image contains ground. Solve the two screen coordinates
  // together, using a local Jacobian of the renderer's forward projection.
  let { lng, lat } = lngLat;
  const h = 1e-5;
  for (let i = 0; i <= 8; i++) {
    const p = projectGround(frame, lng, lat);
    if (!p) break;
    const dx = point.x - p.x, dy = point.y - p.y, error = Math.hypot(dx, dy);
    if (error < 1e-6) {
      if (!p.visible) break;
      return { lng: lng - 360 * Math.floor((lng + 180) / 360), lat };
    }
    if (i === 8) break;
    const east = projectGround(frame, lng + h, lat), north = projectGround(frame, lng, lat + h);
    if (!east || !north) break;
    const ex = east.x - p.x, ey = east.y - p.y, nx = north.x - p.x, ny = north.y - p.y;
    const det = ex * ny - ey * nx;
    if (Math.abs(det) < 1e-13) break;
    const dLng = h * (dx * ny - dy * nx) / det;
    const dLat = h * (ex * dy - ey * dx) / det;
    // Cap the step to one degree and backtrack at a grazing angle.
    let scale = 1 / Math.max(1, Math.hypot(dLng, dLat)), accepted = false;
    for (let j = 0; j < 6; j++, scale *= .5) {
      const a = lng + dLng * scale, b = lat + dLat * scale;
      const next = projectGround(frame, a, b);
      if (next && Math.hypot(point.x - next.x, point.y - next.y) < error) {
        lng = a; lat = b; accepted = true;
        break;
      }
    }
    if (!accepted) break;
  }
  return lngLat;
}
