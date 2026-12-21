import { planStreetTrack, streetVerticalAngles, type StreetTrack } from "./street-track";
import { landmarkForPolygon, type CityLandmark } from "./city-landmarks";
import { buildingElevations, DEG_TO_RAD, EARTH_CIRCUMFERENCE_M, MAX_MERCATOR_LAT, type BuildingFeatureInput } from "./mercator-camera-math";
import type { OfficePoint } from "../maplibre/office-frame";

export type StreetRoad = { kind: string; path: number[][]; halfWidth: number };
export type StreetTarget = OfficePoint & { height: number; diameter: number; streetAnchor?: OfficePoint };
export type StreetStand = {
  track?: StreetTrack;
  longitude: number; latitude: number; bearing: number; pitch: number; distance: number; eyeHeight: number; road: StreetRoad;
};

type Point = [east: number, north: number];
type Bounds = [west: number, south: number, east: number, north: number];
type Shore = { bounds: Bounds; rings: number[][][] };
type Footprint = { rings: Point[][]; bounds: Bounds; height: number; subject: boolean };
type Candidate = { point: Point; road: StreetRoad; bearing: number; pitch: number; distance: number; score: number };
type Project = (position: number[]) => Point | null;
const METRES_PER_DEGREE = EARTH_CIRCUMFERENCE_M / 360;
const MAX_RANGE = 1120;
const SECTORS = 72;
const BIN_ANGLE = 2 * Math.PI / SECTORS;
const FACADE_SAMPLE = 0.65;
const ORIGIN: Point = [0, 0];
const unit = (value: number) => Math.max(0, Math.min(1, value));
const wrap = (degrees: number) => degrees - 360 * Math.floor((degrees + 180) / 360);
const bin = (angle: number) => (Math.floor(angle / BIN_ANGLE) % SECTORS + SECTORS) % SECTORS;
const wallClearance = (road: StreetRoad) => Math.max(1.5, Math.min(4, 1 + road.halfWidth * .45));

function inside(point: Point, ring: Point[]) {
  let found = false, previous = ring[ring.length - 1]!;
  for (const current of ring) {
    if ((current[1] > point[1]) !== (previous[1] > point[1])
      && point[0] < (previous[0] - current[0]) * (point[1] - current[1]) / (previous[1] - current[1]) + current[0]) found = !found;
    previous = current;
  }
  return found;
}

function inBuilding(point: Point, rings: Point[][]) {
  if (!inside(point, rings[0]!)) return false;
  for (let i = 1; i < rings.length; i++) if (inside(point, rings[i]!)) return false;
  return true;
}

function wallDistanceSquared(point: Point, a: Point, b: Point) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length)) : 0;
  return (point[0] - a[0] - t * dx) ** 2 + (point[1] - a[1] - t * dy) ** 2;
}

// Ground polygons are bounded in metres from the framing centre. The
// projected points, like the sightline, use the selected wing as their origin.
// Reuse both between candidate selection and the half-metre walk samples.
function shoreline(water: readonly Shore[], project: Project, dx: number, dy: number) {
  const rows = new Map<number, Shore[]>();
  const shapes = new Map<Shore, Point[][]>();
  let budget = 4_000_000;
  return (point: Point) => {
    const x = point[0] + dx, y = point[1] + dy;
    const row = Math.floor(y / 32);
    let nearby = rows.get(row);
    if (!nearby) {
      nearby = water.filter(({ bounds: [, s, , n] }) => n >= row * 32 - 1 && s <= (row + 1) * 32 + 1);
      rows.set(row, nearby);
    }
    for (const area of nearby) {
      const [w, s, e, n] = area.bounds;
      if (x < w - 1 || x > e + 1 || y < s - 1 || y > n + 1) continue;
      let shape = shapes.get(area);
      if (!shape) {
        shape = [];
        for (const loop of area.rings) {
          const path = loop.map(project);
          if (path.length < 3 || !path.every((p): p is Point => p !== null)) return false;
          shape.push(path);
        }
        shapes.set(area, shape);
      }
      // Bound work on pathological coastlines. An unverified position inside
      // the bounding box cannot outrank a known dry stand farther inland.
      for (const loop of shape) budget -= loop.length;
      if (budget < 0 || !shape.length || inBuilding(point, shape)) return false;
      for (const loop of shape) {
        let last = loop[loop.length - 1]!;
        for (const p of loop) {
          if (wallDistanceSquared(point, p, last) < 1) return false;
          last = p;
        }
      }
    }
    return true;
  };
}

/** First intersection of a wall with the sightline, as a fraction of its length. */
function wallIntersection(eye: Point, vx: number, vy: number, a: Point, b: Point) {
  const ex = b[0] - a[0], ey = b[1] - a[1];
  const ax = a[0] - eye[0], ay = a[1] - eye[1], determinant = vx * ey - vy * ex;
  if (Math.abs(determinant) < 1e-9) {
    if (Math.abs(ax * vy - ay * vx) > 1e-7) return Infinity;
    const d = vx * vx + vy * vy;
    const t1 = (ax * vx + ay * vy) / d, t2 = t1 + (ex * vx + ey * vy) / d;
    return Math.max(t1, t2) >= 0 && Math.min(t1, t2) < 1 ? Math.max(0, Math.min(t1, t2)) : Infinity;
  }
  const t = (ax * ey - ay * ex) / determinant, u = (ax * vy - ay * vx) / determinant;
  return t >= 0 && t < 1 && u >= 0 && u <= 1 ? t : Infinity;
}

/** Index the corridor between the stand and both sides of the subject, not just its central axis. */
function indexBuildings(buildings: readonly BuildingFeatureInput[], project: Project, eastScale: number, range: number,
  targetRadius: number, requireSubject: boolean) {
  const bins = Array.from({ length: SECTORS }, () => [] as Footprint[]);
  const landmarks = new Map<CityLandmark, Footprint[]>();
  function add(rings: Point[][], height: number) {
    const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of rings[0]!) {
      bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
    }
    if (bounds[0] > range + 5 || bounds[1] > range + 5 || bounds[2] < -range - 5 || bounds[3] < -range - 5) return;
    const item = { rings, bounds, height, subject: inBuilding(ORIGIN, rings) };
    const x = (bounds[0] + bounds[2]) / 2, y = (bounds[1] + bounds[3]) / 2;
    const distance = Math.hypot(x, y), radius = Math.hypot(bounds[2] - x, bounds[3] - y) + Math.max(5, targetRadius * FACADE_SAMPLE);
    if (distance <= radius) { for (const sector of bins) sector.push(item); return item; }
    const angle = Math.atan2(y, x), spread = Math.asin(radius / distance);
    const first = Math.floor((angle - spread) / BIN_ANGLE), last = Math.floor((angle + spread) / BIN_ANGLE);
    for (let i = first; i <= last; i++) bins[(i + SECTORS) % SECTORS]!.push(item);
    return item;
  }
  for (const { id, geometry, properties } of buildings) {
    const hidden = properties?.hide_3d;
    const height = hidden === true || hidden === 1 || hidden === "1" || hidden === "true" ? 0 : buildingElevations(properties)?.top ?? Infinity;
    for (const polygon of geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) {
      if (!polygon[0] || polygon[0].length < 3) continue;
      const rings: Point[][] = [];
      for (const coordinates of polygon) {
        const ring: Point[] = [];
        for (const coordinate of coordinates) {
          const point = project(coordinate);
          if (!point) return null;
          const previous = ring[ring.length - 1];
          if (previous && Math.abs(point[0] - previous[0]) > 180 * eastScale) {
            point[0] = previous[0] + wrap((point[0] - previous[0]) / eastScale) * eastScale;
          }
          ring.push(point);
        }
        if (ring.length >= 3) rings.push(ring);
      }
      if (!rings.length) continue;
      const item = add(rings, height);
      const landmark = item && landmarkForPolygon(id, polygon[0]);
      if (item && landmark) {
        if (!landmarks.has(landmark)) landmarks.set(landmark, []);
        landmarks.get(landmark)!.push(item);
      }
    }
  }
  // A checked-in mesh can be wider than the single source part containing its spire.
  for (const [landmark, parts] of landmarks) {
    const [x, y] = project([landmark.longitude, landmark.latitude])!;
    const w = landmark.size[0] / 2, h = landmark.size[1] / 2;
    const envelope = add([[[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]]], landmark.height);
    const subject = parts.some(part => part.subject) || Math.hypot(x, y) <= 1.5;
    if (envelope) envelope.subject = subject;
    if (subject) for (const part of parts) part.subject = true;
  }
  // Project the actual footprint (including a verified model envelope) onto the
  // horizontal screen axis. An end-on long building can have a very narrow facade.
  const subject = bins[0]!.filter(item => item.subject);
  if (requireSubject && !subject.length) return null;
  return bins.map((shapes, sector) => {
    const angle = (sector + 0.5) * BIN_ANGLE, nx = -Math.sin(angle), ny = Math.cos(angle);
    let left = subject.length ? 0 : targetRadius, right = left;
    for (const item of subject) for (const [x, y] of item.rings[0]!) {
      const across = x * nx + y * ny;
      left = Math.max(left, -across); right = Math.max(right, across);
    }
    return { shapes, left: Math.min(left, targetRadius) * FACADE_SAMPLE, right: Math.min(right, targetRadius) * FACADE_SAMPLE };
  });
}

function blockedFraction(eye: Point, target: Point, shapes: Footprint[], eyeHeight: number, targetHeight: number, clearance = 0) {
  const vx = target[0] - eye[0], vy = target[1] - eye[1];
  const minX = Math.min(target[0], eye[0]), maxX = Math.max(target[0], eye[0]);
  const minY = Math.min(target[1], eye[1]), maxY = Math.max(target[1], eye[1]);
  const absX = Math.abs(vx), absY = Math.abs(vy);
  const normalOffset = 2 * (vx * eye[1] - vy * eye[0]);
  let fraction = 0;
  for (const { rings, bounds: [west, south, east, north], height, subject } of shapes) {
    const near = clearance > 0 && eye[0] >= west - clearance && eye[0] <= east + clearance && eye[1] >= south - clearance && eye[1] <= north + clearance;
    // Project the box onto the sightline normal to reject off-axis buildings before testing their walls.
    const crosses = !subject && height > eyeHeight && west <= maxX && east >= minX && south <= maxY && north >= minY
      && Math.abs(vx * (north + south) - vy * (east + west) - normalOffset) <= absX * (north - south) + absY * (east - west) + 1e-8;
    if (!near && !crosses) continue;
    if (near && inBuilding(eye, rings)) return Infinity;
    for (const ring of rings) {
      let a = ring[ring.length - 1]!;
      for (const b of ring) {
        if (near && wallDistanceSquared(eye, a, b) <= clearance * clearance) return Infinity;
        if (crosses) {
          const t = wallIntersection(eye, vx, vy, a, b);
          if (t !== Infinity) {
            fraction = Math.max(fraction, (eyeHeight + (height - eyeHeight) / t) / targetHeight);
            if (clearance > 0 && fraction > 0.36) return Infinity;
            if (fraction >= 1) return 1;
          }
        }
        a = b;
      }
    }
  }
  return fraction;
}

/** All distances are metres. The incoming and returned bearings look toward the subject, clockwise from north. */
export function chooseStreetStand(target: StreetTarget, roads: readonly StreetRoad[], buildings: readonly BuildingFeatureInput[], bearing: number,
  covered?: (east: number, north: number) => boolean, water?: readonly Shore[]): StreetStand | null {
  const { longitude, latitude, height, diameter } = target;
  if (![longitude, latitude, height, diameter, bearing].every(Number.isFinite) || Math.abs(latitude) > MAX_MERCATOR_LAT
    || Math.abs(longitude) > 180 || height <= 0 || diameter < 0) return null;
  const eastScale = METRES_PER_DEGREE * Math.cos(latitude * DEG_TO_RAD);
  const aim = target.streetAnchor ?? target;
  const offsetX = wrap(aim.longitude - longitude) * eastScale, offsetY = (aim.latitude - latitude) * METRES_PER_DEGREE;
  const radius = diameter / 2, eyeHeight = 1.7;
  if (target.streetAnchor && (!Number.isFinite(offsetX) || !Number.isFinite(offsetY) || Math.abs(aim.longitude) > 180
    || Math.abs(aim.latitude) > MAX_MERCATOR_LAT || Math.hypot(offsetX, offsetY) > radius + 0.01)) return null;
  const project: Project = position => {
    const [lng, lat] = position;
    return lng !== undefined && lat !== undefined && Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lat) <= 90
      ? [wrap(lng - aim.longitude) * eastScale, (lat - aim.latitude) * METRES_PER_DEGREE] : null;
  };
  const streetDistance = radius + height / Math.tan(36 * DEG_TO_RAD);
  // Bring a broad tower closer when the usual street perspective would put
  // the viewer several blocks away. Keep the street foreground around slimmer towers.
  const longApproach = unit((streetDistance / MAX_RANGE - 0.55) / 0.25);
  const broadTower = unit((diameter / height - 0.215) / 0.055);
  const roofAngle = 36 + 8 * longApproach * broadTower;
  const preferred = Math.min(MAX_RANGE, Math.max(24, radius + height / Math.tan(roofAngle * DEG_TO_RAD), diameter * 2));
  const range = Math.min(MAX_RANGE, Math.max(52, height * 3 + radius, diameter * 2.6));
  function framedPitch([x, y]: Point, distance: number) {
    const centerDistance = target.streetAnchor ? Math.hypot(x + offsetX, y + offsetY) : distance;
    const nearer = Math.min(distance, centerDistance), nearFace = nearer - radius;
    if (nearFace < 8 || distance > range || centerDistance > range || radius > .28 * nearer) return;
    const { pitch, span } = streetVerticalAngles(height, eyeHeight, nearFace);
    // Keep vertical breathing room at every stop, including along a moving view.
    if (span <= 54) return pitch;
  }
  const step = Math.max(4, Math.min(28, preferred / 12));
  const candidates: Candidate[] = [];
  for (const road of roads) {
    if (!(road.halfWidth > 0 && road.halfWidth <= 22) || /^(plaza|square|pedestrian_area|area:highway)$/i.test(road.kind)) continue;
    let previous: Point | null = null;
    const footway = /^(path|footway|pedestrian|sidewalk|living_street)$/i.test(road.kind);
    for (const position of road.path) {
      const a: Point | null = previous, b = project(position);
      previous = b;
      if (!a || !b) continue;
      if (Math.abs(b[0] - a[0]) > 180 * eastScale) b[0] = a[0] + wrap((b[0] - a[0]) / eastScale) * eastScale;
      const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
      if (length < 0.01) continue;
      // Clip even a long road segment to the search circle before sampling it.
      const foot = -(a[0] * dx + a[1] * dy) / (length * length);
      const squaredOffset = (a[0] + foot * dx) ** 2 + (a[1] + foot * dy) ** 2;
      if (squaredOffset > range * range) continue;
      const span = Math.sqrt(range * range - squaredOffset) / length;
      const start = Math.max(0, foot - span), end = Math.min(1, foot + span);
      if (end < start) continue;
      const steps = Math.max(1, Math.ceil((end - start) * length / step));
      for (let i = 0; i <= steps; i++) {
        const t = start + (end - start) * i / steps;
        const point: Point = [a[0] + dx * t, a[1] + dy * t], distance = Math.hypot(...point);
        const pitch = framedPitch(point, distance);
        if (pitch === undefined) continue;
        const viewBearing = (Math.atan2(-point[0], -point[1]) / DEG_TO_RAD + 360) % 360;
        const score = Math.abs(Math.log(distance / preferred)) * 0.4 + (1 - Math.cos((viewBearing - bearing) * DEG_TO_RAD)) * 0.18
          + (footway ? 0 : 0.045) + Math.max(0, road.halfWidth - 5) * 0.012;
        candidates.push({ point, road, distance, bearing: viewBearing, pitch, score });
      }
    }
  }
  if (!candidates.length) return null;
  const bins = indexBuildings(buildings, project, eastScale, range, radius, target.streetAnchor !== undefined);
  if (!bins) return null;
  const dry = water?.length ? shoreline(water, project, offsetX, offsetY) : undefined;
  candidates.sort((a, b) => a.score - b.score || a.point[0] - b.point[0] || a.point[1] - b.point[1]);
  let best: Candidate | null = null, bestScore = Infinity;
  for (const candidate of candidates) {
    if (candidate.score >= bestScore) break;
    const [x, y] = candidate.point;
    // District bounds and tile coverage use the framing centre, even when sightlines aim at a wing.
    if (covered && !covered(x + offsetX, y + offsetY)) continue;
    if (dry && !dry(candidate.point)) continue;
    const { shapes, left, right } = bins[bin(Math.atan2(y, x))]!;
    const axis = blockedFraction(candidate.point, ORIGIN, shapes, eyeHeight, height, wallClearance(candidate.road));
    let score = candidate.score + 2 * axis;
    if (score >= bestScore) continue;
    const nx = -y / candidate.distance, ny = x / candidate.distance;
    const wing = (offset: number) => offset === 0 ? 0 :
      Math.max(0, blockedFraction(candidate.point, [nx * offset, ny * offset], shapes, eyeHeight, height) - axis - 0.08);
    const a = wing(-left), b = wing(right);
    // Allow low shopfronts. A tall facade hiding one half of the tower matters
    // even when the spire is perfectly aligned with a gap in the street.
    score += 0.9 * Math.max(a, b) + 0.4 * Math.min(a, b);
    if (score < bestScore) { best = candidate; bestScore = score; }
  }
  if (!best) return null;
  const stand: StreetStand = { longitude: wrap(aim.longitude + best.point[0] / eastScale), latitude: aim.latitude + best.point[1] / METRES_PER_DEGREE,
    bearing: best.bearing, pitch: best.pitch, distance: best.distance, eyeHeight, road: best.road };
  if (water) {
    const [x,y] = best.point;
    const ratio = eastScale / (METRES_PER_DEGREE * Math.cos(stand.latitude * DEG_TO_RAD));
    const clearance = wallClearance(stand.road);
    const track = planStreetTrack(stand, (e,n) => {
      const eye: Point = [x + e * ratio, y + n];
      if (framedPitch(eye, Math.hypot(...eye)) === undefined || (covered && !covered(eye[0]+offsetX, eye[1]+offsetY))) return false;
      if (dry && !dry(eye)) return false;
      const sector = bins[bin(Math.atan2(eye[1],eye[0]))]!;
      return blockedFraction(eye, ORIGIN, sector.shapes, eyeHeight, height, clearance) <= .36;
    });
    if (track) stand.track = track;
  }
  return stand;
}
