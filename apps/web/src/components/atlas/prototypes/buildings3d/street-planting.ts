import { DEG_TO_RAD, EARTH_CIRCUMFERENCE_M, type BuildingFeatureInput } from "./mercator-camera-math";
import type { StreetGround } from "./street-ground";
import type { StreetStand } from "./street-view-plan";

/** Angles rotate from east toward north. Local +X points into the road for a lamp, into the walking area for a bench. */
export type StreetProp = { model: "PlaneTree" | "StreetLamp" | "Bench"; longitude: number; latitude: number; angle: number; scale: number };
type Point = [east: number, north: number];
type Bounds = [number, number, number, number];
type Road = StreetGround["streets"][number];
type Edge = { a: Point; b: Point; road: Road; reversed: boolean };
type Surface = { rings: Point[][]; bounds: Bounds; kind: "green" | "building" | "water" | "asphalt" | "plaza" };
type Site = { model: StreetProp["model"]; x: number; y: number; angle: number; scale: number; score: number };

const RANGE = 160;
const METRES = EARTH_CIRCUMFERENCE_M / 360;
const TREE_SETBACKS = [4.1, 2.15, 1] as const;
const LAMP_SETBACK = [0.95] as const;
const BENCH_DEPTH = 0.39, BENCH_LENGTH = 1.34, BENCH_RADIUS = Math.hypot(BENCH_DEPTH, BENCH_LENGTH);
const PEDESTRIAN = new Set(["footway", "sidewalk", "pedestrian", "path"]);
const wrap = (longitude: number) => longitude - Math.floor((longitude + 180) / 360) * 360;
const intersects = (b: Bounds, west: number, south: number, east: number, north: number) =>
  b[0] <= east && b[2] >= west && b[1] <= north && b[3] >= south;

function distanceSquared(x: number, y: number, a: Point, b: Point) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return (x - a[0] - t * dx) ** 2 + (y - a[1] - t * dy) ** 2;
}

// Small local bins keep a curb sample from inspecting every road and footprint in the district.
class Nearby<T> {
  private bins = new Map<number, T[]>();
  add(w: number, s: number, e: number, n: number, value: T) {
    for (let y = Math.floor(Math.max(-RANGE, s) / 24); y <= Math.floor(Math.min(RANGE, n) / 24); y++) {
      for (let x = Math.floor(Math.max(-RANGE, w) / 24); x <= Math.floor(Math.min(RANGE, e) / 24); x++) {
        const key = y * 32 + x;
        let bin = this.bins.get(key);
        if (!bin) this.bins.set(key, bin = []);
        bin.push(value);
      }
    }
  }
  at(x: number, y: number) { return this.bins.get(Math.floor(y / 24) * 32 + Math.floor(x / 24)) ?? []; }
}

function containsOrTouches(shape: Surface, x: number, y: number, clearance: number) {
  if (!intersects(shape.bounds, x - clearance, y - clearance, x + clearance, y + clearance)) return false;
  let inside = false;
  for (const ring of shape.rings) {
    let a = ring[ring.length - 1]!;
    for (const b of ring) {
      if (clearance && distanceSquared(x, y, a, b) < clearance * clearance) return true;
      if ((a[1] > y) !== (b[1] > y) && x < (a[0] - b[0]) * (y - b[1]) / (a[1] - b[1]) + b[0]) inside = !inside;
      a = b;
    }
  }
  return inside;
}

function behindBuilding(x: number, y: number, buildings: Surface[]) {
  const west = Math.min(0, x), south = Math.min(0, y), east = Math.max(0, x), north = Math.max(0, y);
  for (const shape of buildings) {
    if (!intersects(shape.bounds, west, south, east, north)) continue;
    for (const ring of shape.rings) {
      let a = ring[ring.length - 1]!;
      for (const b of ring) {
        const dx = b[0] - a[0], dy = b[1] - a[1], determinant = x * dy - y * dx;
        if (Math.abs(determinant) > 1e-8) {
          const t = (a[0] * dy - a[1] * dx) / determinant, u = (a[0] * y - a[1] * x) / determinant;
          if (t > 0.001 && t < 0.999 && u >= 0 && u <= 1) return true;
        }
        a = b;
      }
    }
  }
  return false;
}

// Intersect a mapped segment with the bench's full oriented footprint plus its required clearance.
function crossesBench(a: Point, b: Point, x: number, y: number, fx: number, fy: number, pad: number) {
  const ax = a[0] - x, ay = a[1] - y, dx = b[0] - a[0], dy = b[1] - a[1];
  let lo = 0, hi = 1;
  for (const [p, d, limit] of [[ax * fx + ay * fy, dx * fx + dy * fy, BENCH_DEPTH + pad],
    [ay * fx - ax * fy, dy * fx - dx * fy, BENCH_LENGTH + pad]] as const) {
    if (Math.abs(d) < 1e-8) { if (Math.abs(p) > limit) return false; }
    else {
      const s = (-limit - p) / d, t = (limit - p) / d;
      lo = Math.max(lo, Math.min(s, t)); hi = Math.min(hi, Math.max(s, t));
      if (hi < lo) return false;
    }
  }
  return true;
}

function fitsPlaza(plaza: Surface, x: number, y: number) {
  return containsOrTouches(plaza, x, y, 0) && !plaza.rings.some(ring => ring.some((b, i) =>
    distanceSquared(x, y, ring[(i + ring.length - 1) % ring.length]!, b) < (BENCH_RADIUS + 0.22) ** 2));
}

/** Street-level landscaping illustration. Positions come from mapped curbs, with metre-scale
 * clearance for both the canopy and the camera. The individual street furnishings are inferred. */
export function streetPlanting(ground: StreetGround, stand: StreetStand, buildings: readonly BuildingFeatureInput[]): StreetProp[] {
  if (![stand.longitude, stand.latitude, stand.bearing, stand.distance].every(Number.isFinite) || Math.abs(stand.latitude) > 85) return [];
  const east = METRES * Math.cos(stand.latitude * DEG_TO_RAD);
  const project = (p: number[]): Point => [wrap(p[0]! - stand.longitude) * east, (p[1]! - stand.latitude) * METRES];
  const originEast = METRES * Math.cos(ground.origin.latitude * DEG_TO_RAD);
  const cx = wrap(stand.longitude - ground.origin.longitude) * originEast, cy = (stand.latitude - ground.origin.latitude) * METRES;
  const local = (b: Bounds, r: number) => intersects(b, cx - r * originEast / east, cy - r, cx + r * originEast / east, cy + r);
  const surfaces = new Nearby<Surface>(), plazas: Surface[] = [], facades: Surface[] = [];
  let plazaVertices = 0;
  function surface(coords: number[][][], kind: Surface["kind"]) {
    if (!coords[0] || coords[0].length < 3) return;
    const vertices = kind === "plaza" ? coords.reduce((n, ring) => n + ring.length, 0) : 0;
    if (vertices > 1400 || (kind === "plaza" && plazaVertices + vertices > 6500)) return;
    const outer = coords[0].map(project), bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of outer) {
      bounds[0] = Math.min(bounds[0], x); bounds[2] = Math.max(bounds[2], x);
      bounds[1] = Math.min(bounds[1], y); bounds[3] = Math.max(bounds[3], y);
    }
    const r = RANGE + 4;
    if (!intersects(bounds, -r, -r, r, r)) return;
    const rings = [outer, ...coords.slice(1).filter(path => path.length >= 3).map(path => path.map(project))];
    const shape = { rings, bounds, kind };
    if (kind === "plaza") { plazaVertices += vertices; plazas.push(shape); return; }
    surfaces.add(bounds[0] - 4, bounds[1] - 4, bounds[2] + 4, bounds[3] + 4, shape);
    if (kind === "building") facades.push(shape);
  }
  for (const area of ground.areas) {
    if (!local(area.bounds, RANGE + 4)) continue;
    if (area.material === "water") surface(area.rings, "water");
    else if (area.material === "grass" || area.material === "wood") surface(area.rings, "green");
    else if (area.material === "road" || area.material === "minor") surface(area.rings, "asphalt");
    else if (area.material === "plaza") surface(area.rings, "plaza");
  }
  for (const { geometry } of buildings) {
    for (const polygon of geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) surface(polygon, "building");
  }

  const carriageways = new Nearby<Edge>(), edges: Edge[] = [];
  const nodes = new Map<string, { p: Point; directions: Set<number>; width: number }>();
  let segmentCount = 0;
  function addNode(p: Point, other: Point, width: number) {
    if (Math.max(Math.abs(p[0]), Math.abs(p[1])) > RANGE + 25) return;
    const key = Math.round(p[0] * 4) + "," + Math.round(p[1] * 4);
    let node = nodes.get(key);
    if (!node) nodes.set(key, node = { p, directions: new Set(), width });
    node.width = Math.max(node.width, width);
    node.directions.add((Math.round(Math.atan2(other[1] - p[1], other[0] - p[0]) * 36 / Math.PI) + 72) % 72);
  }
  for (const road of ground.streets) {
    if (!local(road.bounds, RANGE + road.halfWidth + 5)) continue;
    for (let i = 1; i < road.path.length; i++) {
      let a = project(road.path[i - 1]!), b = project(road.path[i]!);
      const r = road.halfWidth + 5, w = Math.min(a[0], b[0]), e = Math.max(a[0], b[0]), s = Math.min(a[1], b[1]), n = Math.max(a[1], b[1]);
      if (w - r > RANGE || e + r < -RANGE || s - r > RANGE || n + r < -RANGE || (a[0] === b[0] && a[1] === b[1])) continue;
      if (++segmentCount > 6000) return [];
      // Canonical direction keeps both the cadence and lamp aim when a buffered tile reverses a road.
      const reversed = e - w >= n - s ? a[0] > b[0] : a[1] > b[1];
      if (reversed) [a, b] = [b, a];
      const edge = { a, b, road, reversed };
      carriageways.add(w - r, s - r, e + r, n + r, edge);
      addNode(a, b, road.halfWidth); addNode(b, a, road.halfWidth);
      if (road.stand && road.kind !== "track" && road.kind !== "steps") edges.push(edge);
    }
  }
  const corners = new Nearby<{ p: Point; radius: number }>();
  const benchCorners = new Nearby<{ p: Point; radius: number }>();
  for (const { p, directions, width } of nodes.values()) {
    const radius = width + 4;
    if (directions.size >= 3) corners.add(p[0] - radius, p[1] - radius, p[0] + radius, p[1] + radius, { p, radius });
    const [u,v] = directions, turn = directions.size === 2 ? Math.abs(u! - v!) : 36;
    if (directions.size >= 3 || (directions.size === 2 && Math.min(turn, 72 - turn) < 30)) {
      const clear = radius + BENCH_RADIUS;
      benchCorners.add(p[0] - clear, p[1] - clear, p[0] + clear, p[1] + clear, { p, radius: clear });
    }
  }
  for (const plaza of plazas) {
    const ring = plaza.rings[0]!, first = ring[0]!, last = ring[ring.length - 1]!;
    const count = ring.length - Number(first[0] === last[0] && first[1] === last[1]);
    for (let i = 0; i < count; i++) {
      const a = ring[(i + count - 1) % count]!, p = ring[i]!, b = ring[(i + 1) % count]!;
      const u = [p[0] - a[0],p[1] - a[1]] as const, v = [b[0] - p[0],b[1] - p[1]] as const;
      if (u[0] * v[0] + u[1] * v[1] < 0.866 * Math.hypot(...u) * Math.hypot(...v)) {
        benchCorners.add(p[0] - 4.5, p[1] - 4.5, p[0] + 4.5, p[1] + 4.5, { p, radius: 4.5 });
      }
    }
  }

  const bearing = stand.bearing * DEG_TO_RAD, fx = Math.sin(bearing), fy = Math.cos(bearing);
  const worldX = stand.longitude * METRES * Math.cos(Math.round(stand.latitude) * DEG_TO_RAD), worldY = stand.latitude * METRES;
  const sites: Site[] = [];
  for (const { a, b, road, reversed } of edges) {
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy), nx = -dy / length, ny = dx / length;
    const axis = Math.abs(dx) >= Math.abs(dy) ? 0 : 1, world = axis === 0 ? worldX : worldY;
    const lo = Math.max(a[axis], -RANGE - road.halfWidth - 5), hi = Math.min(b[axis], RANGE + road.halfWidth + 5);
    for (const model of ["PlaneTree", "StreetLamp"] as const) {
      const tree = model === "PlaneTree", period = tree ? 10 : 29, phase = tree ? 0 : 0.48;
      // Sample a world-aligned metre grid on the dominant axis. Splitting an avenue into many
      // short features cannot bunch up the rows or spawn a new pair at every tile boundary.
      for (let k = Math.ceil((world + lo) / period - phase); k <= Math.floor((world + hi) / period - phase); k++) {
        const t = ((k + phase) * period - world - a[axis]) / (b[axis] - a[axis]);
        const centerX = a[0] + t * dx, centerY = a[1] + t * dy;
        for (const side of [-1, 1]) {
          if (!tree && side !== (k % 2 === 0 ? 1 : -1)) continue;
          const sourceSide = side * (reversed ? -1 : 1);
          const noSidewalk = road.sidewalk === "no" || (road.sidewalk === "left" && sourceSide < 0) || (road.sidewalk === "right" && sourceSide > 0);
          const hash = Math.imul(k + side * 13 + (axis ? 0 : 2053), 0x85ebca6b) >>> 0;
          const scale = tree ? 0.88 + 0.22 * hash / 4294967296 : 1;
          const radius = tree ? 3 * scale : 0.75;
          // Prefer a verified grass verge. Where only a curb is mapped, stay close to it and
          // allow a narrower setback only when the full crown still clears the building wall.
          for (const setback of tree ? TREE_SETBACKS : LAMP_SETBACK) {
            const offset = road.halfWidth + setback;
            const x = centerX + side * nx * offset, y = centerY + side * ny * offset;
            const distance = Math.hypot(x, y);
            if (distance > RANGE || distance < (tree ? 8.5 : 6)) continue;
            const ahead = x * fx + y * fy, lateral = Math.abs(x * fy - y * fx);
            if (ahead >= 0 && ahead <= stand.distance + 3 && lateral < radius + 1 + 0.047 * ahead) continue;
            const parcels = surfaces.at(x, y);
            const green = parcels.some(shape => shape.kind === "green" && containsOrTouches(shape, x, y, 0));
            if (!green && (setback > 3 || noSidewalk)) continue;
            if (corners.at(x, y).some(n => Math.hypot(x - n.p[0], y - n.p[1]) < n.radius)) continue;
            if (carriageways.at(x, y).some(e => distanceSquared(x, y, e.a, e.b) < (e.road.halfWidth + 0.48) ** 2)) continue;
            if (parcels.some(shape => shape.kind !== "green" && containsOrTouches(shape, x, y, shape.kind === "asphalt" ? 0.45 : radius + 0.15))) continue;
            const score = distance + (ahead <= 0 ? 72 : lateral > ahead * 0.85 ? 34 : 0)
              + (behindBuilding(x, y, facades) ? 150 : 0) - (tree && green ? 11 : 0);
            sites.push({ model, x, y, scale, angle: tree ? (hash % 65536) * Math.PI / 32768 : Math.atan2(-side * ny, -side * nx), score });
            break;
          }
        }
      }
    }
  }

  sites.sort((a, b) => a.score - b.score || a.x - b.x || a.y - b.y);
  const chosen: Site[] = [];
  // Reserve the much less frequent alternating lamps before pruning trees with overlapping crowns.
  for (const model of ["StreetLamp", "PlaneTree"] as const) {
    let count = 0;
    for (const site of sites) {
      if (site.model !== model || chosen.some(p =>
        Math.hypot(site.x - p.x, site.y - p.y) < (p.model !== model ? 4.2 : model === "StreetLamp" ? 22 : 7.2))) continue;
      chosen.push(site);
      if (++count >= (model === "PlaneTree" ? 48 : 14)) break;
    }
  }
  const benches: Site[] = [], track = stand.track?.points ?? [];
  let benchSamples = 0;
  function benchSide(a: Point, b: Point, road?: Road, plaza?: Surface, reverseTag = false) {
    if (plaza && (Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? a[0] > b[0] : a[1] > b[1])) [a, b] = [b, a];
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    if (length < 0.1 || distanceSquared(0, 0, a, b) > (92 + (road?.halfWidth ?? 0)) ** 2) return;
    const axis = Math.abs(dx) >= Math.abs(dy) ? 0 : 1, world = axis ? worldY : worldX;
    const lo = Math.max(Math.min(a[axis], b[axis]), -116), hi = Math.min(Math.max(a[axis], b[axis]), 116);
    const nx = -dy / length, ny = dx / length;
    for (let k = Math.ceil((world + lo - 3.9) / 6.4); k <= Math.floor((world + hi - 3.9) / 6.4); k++) {
      if (++benchSamples > 3200) return;
      const t = (k * 6.4 + 3.9 - world - a[axis]) / (b[axis] - a[axis]);
      for (const side of [-1,1]) {
        const facing = plaza ? side : -side;
        const vx = facing * nx, vy = facing * ny;
        let offset = 1.88;
        if (road) {
          if (road.walk) {
            // A one-sided seat leaves at least 1.46 m of continuous walking width on a
            // 2.4 m sidewalk. The actual camera track gets its own larger clearance below.
            if (2 * road.halfWidth - 0.55 - BENCH_DEPTH < 1.44) continue;
            offset = road.halfWidth - 0.55;
          } else {
            const tagSide = side * (reverseTag ? -1 : 1) > 0 ? "left" : "right";
            if (!["both", "yes", tagSide].includes(road.sidewalk)) continue;
            offset = road.halfWidth + 2.3;
          }
        }
        const x = a[0] + t * dx + side * nx * offset, y = a[1] + t * dy + side * ny * offset;
        const distance = Math.hypot(x, y), ahead = x * fx + y * fy, lateral = Math.abs(x * fy - y * fx);
        const sightWidth = Math.abs(vx * fy - vy * fx) * BENCH_DEPTH + Math.abs(vx * fx + vy * fy) * BENCH_LENGTH;
        if (distance < 3.6 || distance > 90 || (ahead >= 0 && ahead <= stand.distance + 3 && lateral < sightWidth + 0.85 + ahead * 0.028)) continue;
        // A sidewalk tag confirms its side, but not a furniture bay. Its adjoining space must be
        // supported by a mapped pedestrian polygon. An untagged driving shoulder cannot host seating.
        if (plaza && (!fitsPlaza(plaza, x, y) || !fitsPlaza(plaza, x + 0.85 * vx, y + 0.85 * vy))) continue;
        if (road && !road.walk && !plazas.some(p => fitsPlaza(p, x, y))) continue;
        if (road?.walk) {
          // Verify the seat ends too. The pedestrian surface may end here or continue into a
          // reversed, separately clipped segment. A disconnected gap cannot support a seat.
          const supported = [-BENCH_LENGTH, 0, BENCH_LENGTH].every(along => [-BENCH_DEPTH, BENCH_DEPTH].every(across => {
            const px = x - vy * along + vx * across, py = y + vx * along + vy * across;
            return carriageways.at(px, py).some(e => e.road.stand && PEDESTRIAN.has(e.road.kind)
              && distanceSquared(px, py, e.a, e.b) <= (e.road.halfWidth - 0.06) ** 2);
          }));
          if (!supported) continue;
        }
        // Explicit footways and plazas are paved on top of underlying park land cover, as in
        // drawStreetGround. Their verified footprint may cross a lawn; the lawn alone supplies no site.
        if (surfaces.at(x, y).some(p => p.kind !== "green" && containsOrTouches(p, x, y, BENCH_RADIUS + 0.42))) continue;
        if (benchCorners.at(x, y).some(n => Math.hypot(x - n.p[0], y - n.p[1]) < n.radius)) continue;
        if (carriageways.at(x, y).some(e => {
          let pad = e.road.halfWidth + 0.65;
          if (e.road.walk && PEDESTRIAN.has(e.road.kind)) {
            pad = 0.72;
            const sameLine = road?.walk && road.kind === e.road.kind && road.halfWidth === e.road.halfWidth
              && Math.abs((e.a[0] - a[0]) * nx + (e.a[1] - a[1]) * ny) < 0.12
              && Math.abs((e.b[0] - a[0]) * nx + (e.b[1] - a[1]) * ny) < 0.12;
            if (sameLine) pad = Math.min(pad, road.halfWidth - 1);
          }
          return crossesBench(e.a, e.b, x, y, vx, vy, pad);
        })) continue;
        if (track.some((p, i) => i > 0 && crossesBench(track[i-1]!, p, x, y, vx, vy, 1.05))) continue;
        if (chosen.some(p => Math.hypot(x - p.x,y - p.y) < (p.model === "PlaneTree" ? 3.55 : 2.5)) || behindBuilding(x, y, facades)) continue;
        const score = distance + (ahead <= 0 ? 58 : lateral > ahead * 0.83 ? 21 : 0);
        benches.push({ model: "Bench", x, y, angle: Math.atan2(vy, vx), scale: 1, score });
      }
    }
  }
  for (const edge of edges) {
    if (edge.road.walk ? PEDESTRIAN.has(edge.road.kind) : plazas.length > 0 && ["both","yes","left","right"].includes(edge.road.sidewalk)) {
      benchSide(edge.a, edge.b, edge.road, undefined, edge.reversed);
    }
  }
  for (const plaza of plazas) {
    const outer = plaza.rings[0]!;
    for (let i = 0; i < outer.length; i++) benchSide(outer[i]!, outer[(i + 1) % outer.length]!, undefined, plaza);
  }
  benches.sort((a, b) => a.score - b.score || a.x - b.x || a.y - b.y);
  const seats: Site[] = [];
  for (const site of benchSamples > 3200 ? [] : benches) {
    if (seats.some(p => Math.hypot(site.x - p.x, site.y - p.y) < 25)) continue;
    seats.push(site);
    if (seats.length === 8) break;
  }
  chosen.push(...seats);
  return chosen.map(({ model, x, y, angle, scale }) => ({ model, longitude: wrap(stand.longitude + x / east), latitude: stand.latitude + y / METRES, angle, scale }));
}
