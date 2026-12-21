import { DEG_TO_RAD, lngLatToMercatorXY, mercatorUnitsPerMeterAtLat } from "./mercator-camera-math";
import type { StreetStand, StreetTarget } from "./street-view-plan";

export type StreetPose = { east: number; north: number; altitude: number; pitch: number; bearing: number; fov: number };
type Location = Pick<StreetTarget, "longitude" | "latitude">;
const radians = DEG_TO_RAD;
const clamp = (t: number) => Math.min(1, Math.max(0, t));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => { const x = clamp(t); return x * x * (3 - 2 * x); };
const turn = (a: number, b: number, t: number) => a + Math.atan2(Math.sin((b - a) * radians),
  Math.cos((b - a) * radians)) / radians * t;

function local(center: Location, point: Location) {
  const [x, y] = lngLatToMercatorXY(center.longitude, center.latitude);
  const [px, py] = lngLatToMercatorXY(point.longitude, point.latitude);
  const units = mercatorUnitsPerMeterAtLat(center.latitude);
  return { east: (px - x - Math.round(px - x)) / units, north: (y - py) / units };
}

/** Same metre/pixel ratio and perspective as the Mercator camera. */
export function mapPose(origin: Location, center: Location, height: number,
  zoom: number, pitch: number, bearing: number, fov: number): StreetPose {
  const focus = local(origin, center);
  const distance = height / (2 * Math.tan(radians * fov * .5) * 512 * 2 ** zoom * mercatorUnitsPerMeterAtLat(origin.latitude));
  const flat = Math.sin(pitch * radians) * distance;
  return {
    east: focus.east - Math.sin(bearing * radians) * flat,
    north: focus.north - Math.cos(bearing * radians) * flat,
    altitude: Math.cos(pitch * radians) * distance,
    bearing, pitch, fov,
  };
}

export function streetPose(origin: StreetTarget, stand: StreetStand, aspect: number): StreetPose {
  const position = local(origin, stand);
  const centerDistance = origin.streetAnchor ? Math.hypot(position.east, position.north) : stand.distance;
  const nearFace = Math.max(1, Math.min(stand.distance, centerDistance) - origin.diameter / 2);
  const vertical = (stand.pitch - 90) * 2 + 4 * Math.atan2(stand.eyeHeight, nearFace) / radians;
  const pitch = stand.pitch - Math.min(3.3, Math.max(0, (55 - vertical) * .3));
  const tilt = (pitch - 90) * radians, radius = origin.diameter * .5;
  // Ground-level corners lose some eye-space depth to the upward tilt.
  const eyeShift = stand.eyeHeight * Math.tan(tilt);
  const distance = origin.streetAnchor ? centerDistance : stand.distance - eyeShift;
  const floorRadius = origin.streetAnchor ? radius + Math.abs(eyeShift) : radius;
  let halfAngle = Math.atan2(floorRadius, Math.sqrt(Math.max(1, distance * distance - floorRadius * floorRadius)));
  let bearing = stand.bearing;
  if (origin.streetAnchor) {
    // Keep the selected wing in view. A narrow screen at the 90° lens limit may
    // require aiming slightly nearer the centre to include the opposite corner.
    const center = Math.atan2(-position.east, -position.north) / radians;
    const offset = (turn(center, bearing, 1) - center) * radians;
    const room = Math.max(0, Math.atan(Math.cos(tilt) * aspect / 1.06) - halfAngle);
    const framed = Math.max(-room, Math.min(room, offset));
    bearing += (framed - offset) / radians;
    halfAngle += Math.abs(framed);
  }
  const horizontalFit = 2 * Math.atan2(1.06 * Math.tan(halfAngle), Math.cos(tilt) * aspect) / radians;
  return {
    ...position, altitude: stand.eyeHeight, pitch, bearing,
    fov: Math.min(90, Math.max(50, Math.min(65, vertical * 1.31), horizontalFit)),
  };
}

/** Cross-fade over the exact same projection. If the street camera moves
 * while the stationary basemap is still visible, the tower has two edges.
 * The same overlap plays backwards on the climb back to the map. */
export function streetHandoff(progress: number) {
  const overlap = .065;
  return { opacity: smooth(progress / overlap), travel: clamp((progress - overlap) / (1 - overlap)) };
}

/** Begin losing altitude while the camera is still circling, but never
 * cross a roof until directly over the footway. Both curves share a slope
 * at the end of the orbit. Arrive at pedestrian height with zero velocity. */
function flightHeight(start: number, end: number, roof: number, t: number) {
  const excess = start - roof, drop = roof - end;
  const speed = Math.max(0, Math.min(1.65 * excess / .53, 1.5 * drop / .47));
  if (t <= .53) {
    if (excess < 0) return mix(start, roof, smooth(t / .18));
    const a = t / .53;
    return mix(start, roof, smooth(a)) + speed * .53 * a * a * (1-a);
  }
  const b = (t - .53) / .47;
  return end + (1-b) ** 3 * (drop * (1 + 3*b) - speed * .47 * b);
}

/** Aim midway between the apparent roof and foot, not at a fixed height
 * in metres. Near the skyline the two directions change at different rates. */
function framingPitch(altitude: number, range: number, height: number) {
  return 90 + (Math.atan2(height - altitude, range) - Math.atan2(altitude, range)) / (2 * radians);
}

export function descend(start: StreetPose, end: StreetPose, highest: number, t: number, targetHeight = highest): StreetPose {
  if (t <= 0) return start;
  if (t >= 1) return end;
  const startRange = Math.hypot(start.east, start.north);
  const endRange = Math.hypot(end.east, end.north);
  const roof = highest + 44;
  const climb = start.altitude < roof ? .18 : 0;
  const arc = smooth((t - climb) / (.53 - climb));
  const drop = smooth((t - .53) / .47);
  const initialBearing = startRange > .0001 ? Math.atan2(-start.east, -start.north) / radians : start.bearing;
  const streetAzimuth = endRange > 0 ? Math.atan2(-end.east, -end.north) / radians : end.bearing;
  const orbit = turn(initialBearing, streetAzimuth, arc);
  const distance = mix(startRange, endRange, arc);
  const altitude = flightHeight(start.altitude, end.altitude, roof, t);
  const aim = framingPitch(altitude, distance, targetHeight);
  const finish = framingPitch(end.altitude, endRange, targetHeight);
  const yaw = turn(initialBearing, start.bearing, 1) - initialBearing;
  return {
    east: -Math.sin(orbit * radians) * distance, north: -Math.cos(orbit * radians) * distance, altitude,
    pitch: mix(start.pitch, aim, smooth(t / .40)) + (end.pitch - finish) * smooth((t - .65) / .35),
    bearing: turn(orbit + yaw * (1 - smooth(t / .48)), end.bearing, drop),
    fov: mix(start.fov, end.fov, smooth(t / .79)),
  };
}

/** Column-major camera transform. The chunk stores Mercator dx/dy and
 * physical z, whereas the lighting and camera use east/north/up metres. */
export function streetProjection(pose: StreetPose, aspect: number, units: number) {
  const b = pose.bearing * radians, p = pose.pitch * radians;
  const x = Math.sin(b), y = Math.cos(b), s = Math.sin(p), c = Math.cos(p);
  const v = 1 / Math.tan(.5 * pose.fov * radians);
  const near = Math.min(4, Math.max(.16, pose.altitude * .01)), far = 24000;
  const depth = (far + near) / (far - near);
  const m = new Float32Array(16);
  const row = (i: number, e: number, n: number, z: number, scale: number, offset = 0) => {
    m[i] = e * scale / units;
    m[i + 4] = -n * scale / units;
    m[i + 8] = z * scale;
    m[i + 12] = offset - (e * pose.east + n * pose.north + z * pose.altitude) * scale;
  };
  row(0, y, -x, 0, v / aspect);
  row(1, x * c, y * c, s, v);
  row(2, x * s, y * s, -c, depth, -2 * far * near / (far - near));
  row(3, x * s, y * s, -c, 1);
  return m;
}

/** Respect the same quality cap as the working map and limit the extra
 * framebuffer on ultra-wide displays, regardless of the native pixel ratio. */
export function streetCanvasSize(w: number, h: number, ratio: number, maxDpr: number) {
  const scale = Math.min(2, ratio, maxDpr, Math.sqrt(2_900_000 / (w * h)));
  return { width: Math.max(1, Math.floor(w * scale)), height: Math.max(1, Math.floor(h * scale)) };
}
