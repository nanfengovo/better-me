import { DEG_TO_RAD, EARTH_CIRCUMFERENCE_M } from "./mercator-camera-math";
import type { StreetStand, StreetTarget } from "./street-view-plan";

type Point = [east: number, north: number];
type Test = (east: number, north: number) => boolean;
export type StreetTrack = { points: Point[]; min: number; max: number };
const RANGE = 30;
const METRES = EARTH_CIRCUMFERENCE_M / 360;
const eastScale = (lat: number) => METRES * Math.cos(lat * DEG_TO_RAD);
const wrap = (degrees: number) => degrees - Math.floor((degrees + 180) / 360) * 360;

/** Project successive vertices relative to the previous longitude. A
 * path across the date line must never traverse the opposite hemisphere.
 * At a bend, prefer the longer side then the same unoriented tangent in
 * either ordering. Both the paving and rail need this reference. */
export function roadAtStand(stand: StreetStand) {
  const east = eastScale(stand.latitude);
  let previous = 0, valid = Number.isFinite(stand.latitude) && Math.abs(stand.latitude) <= 85;
  const points = stand.road.path.map(([x,y]): Point => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(y!) > 90) {
      valid = false;
      previous = 0;
      return [NaN, NaN];
    }
    previous += wrap(x! - stand.longitude - previous);
    return [previous * east, (y! - stand.latitude) * METRES];
  });
  const angle = stand.bearing * DEG_TO_RAD, c = Math.cos(angle), s = Math.sin(angle);
  let nearest = Infinity, segment = 0, direction = 1, longest = 0;
  let tangent: Point = [1,0];
  const tolerance = 1e-6;
  for (let i = 1; i < points.length; i++) {
    const [x,y] = points[i-1]!, [a,b] = points[i]!;
    const dx = a - x, dy = b - y, length = Math.hypot(dx,dy);
    if (!Number.isFinite(length) || length < .001) continue;
    const t = Math.min(1, Math.max(0, -(x * dx + y * dy) / (length * length)));
    const distance = Math.hypot(x + t * dx,y + t * dy);
    if (!Number.isFinite(distance) || distance > nearest + tolerance) continue;
    const sign = dx < 0 || (dx === 0 && dy < 0) ? -1 : 1;
    const u = sign * dx / length || 0, v = sign * dy / length || 0;
    if (Math.abs(distance - nearest) <= tolerance && (length < longest - tolerance ||
        (Math.abs(length - longest) <= tolerance && (u < tangent[0] || (u === tangent[0] && v <= tangent[1]))))) continue;
    nearest = distance;
    longest = length;
    segment = i;
    tangent = [u,v];
    const lateral = c * dx - s * dy, forward = s * dx + c * dy;
    direction = Math.sign(Math.abs(lateral) + tolerance >= Math.abs(forward) ? lateral : forward);
  }
  return { points, nearest, segment, direction, tangent, valid };
}

/** Clip a camera rail to the very same open polyline used to choose the
 * stand. Never join two tile fragments, cross a gap or infer a route.
 * Each half-metre is checked against the eye clearance and sightline. */
export function planStreetTrack(stand: StreetStand, clear: Test): StreetTrack | undefined {
  const { path, kind } = stand.road;
  if (!/^(footway|path|pedestrian|sidewalk|living_street|service|residential|minor)$/.test(kind)
      || path.length < 2 || path.length > 20000 || !clear(0, 0)) return;
  const { points, nearest, segment, direction, valid } = roadAtStand(stand);
  if (!valid || !segment || !direction || nearest > .2) return;
  const trace = (step: number) => {
    const result: Point[] = [];
    let x = 0, y = 0, travelled = 0;
    for (let i = segment - (step < 0 ? 1 : 0); i >= 0 && i < points.length; i += step) {
      const [u,v] = points[i]!, dx = u - x, dy = v - y, length = Math.hypot(dx,dy);
      if (length < .001) continue;
      // WGS84 roundoff can shorten an exact half-metre endpoint by a few nanometres.
      while ((result.length + 1) / 2 <= travelled + length + 1e-7) {
        const t = Math.min(1, ((result.length + 1) / 2 - travelled) / length);
        const a = x + t * dx, b = y + t * dy;
        if (!clear(a,b)) return result;
        result.push([a,b]);
        if (result.length >= RANGE * 2) return result;
      }
      travelled += length;
      x = u; y = v;
    }
    return result;
  };
  const before = trace(-direction), after = trace(direction);
  if (Math.max(before.length,after.length) < 6) return;
  return { min: -before.length / 2 || 0, max: after.length / 2, points: [...before.reverse(),[0,0],...after] };
}

export function streetVerticalAngles(height: number, eyeHeight: number, nearFace: number) {
  const roof = Math.atan2(height - eyeHeight, nearFace) / DEG_TO_RAD;
  const base = Math.atan2(-eyeHeight, nearFace) / DEG_TO_RAD;
  return { pitch: 90 + (roof + base) / 2, span: roof - base };
}

/** Update the gaze as well as the position so the selected building
 * remains framed. Offsets for drag and zoom are applied afterwards. */
export function streetStandAt(target: StreetTarget, stand: StreetStand, metres: number): StreetStand {
  const track = stand.track;
  if (!track || metres === 0 || !Number.isFinite(metres)) return stand;
  const index = (Math.max(track.min, Math.min(track.max, metres)) - track.min) * 2;
  const i = Math.floor(index), p = track.points[i]!, q = track.points[i + 1] ?? p;
  const x = p[0] + (q[0] - p[0]) * (index - i);
  const y = p[1] + (q[1] - p[1]) * (index - i);
  const longitude = wrap(stand.longitude + x / eastScale(stand.latitude));
  const latitude = stand.latitude + y / METRES;
  const aim = target.streetAnchor ?? target;
  const scale = eastScale(target.latitude);
  const dx = wrap(aim.longitude - longitude) * scale, dy = (aim.latitude - latitude) * METRES;
  const distance = Math.hypot(dx,dy);
  const centerDistance = target.streetAnchor
    ? Math.hypot(wrap(target.longitude - longitude) * scale, (target.latitude - latitude) * METRES) : distance;
  const near = Math.max(1, Math.min(distance, centerDistance) - target.diameter / 2);
  const { pitch } = streetVerticalAngles(target.height, stand.eyeHeight, near);
  const bearing = (Math.atan2(dx,dy) / DEG_TO_RAD + 360) % 360;
  return { ...stand, latitude, longitude, distance, bearing, pitch };
}
