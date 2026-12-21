import { DEG_TO_RAD, EARTH_CIRCUMFERENCE_M, type BuildingFeatureInput } from "./mercator-camera-math";
import { STREET_FAR_METRES, STREET_NEAR_METRES } from "./street-edge";
import type { StreetGround } from "./street-ground";
import type { CanopyPlacement } from "./place-model";
import type { StreetProp } from "./street-planting";
import type { StreetStand, StreetTarget } from "./street-view-plan";

type Point = [east: number, south: number];
type Line = [Point, Point];
type Bounds = [number, number, number, number];
type Edge = { a: Point; b: Point; dx: number; dy: number; length: number; road: StreetGround["streets"][number] };
type Mask = { rings: Point[][]; bounds: Bounds; water: boolean };
type Contact = { x: number; y: number; radius: number; tree: boolean; bedAngle?: number; benchAngle?: number };
const METRES = EARTH_CIRCUMFERENCE_M / 360, EXTENT = 164;
const wrap = (degrees: number) => degrees - Math.floor((degrees + 180) / 360) * 360;
const eastAt = (lat: number) => METRES * Math.cos(lat * DEG_TO_RAD);
const intersects = (b: Bounds, x: number, y: number, pad: number) =>
  b[0] <= x + pad && b[1] <= y + pad && b[2] >= x - pad && b[3] >= y - pad;

function segmentDistance(x: number, y: number, a: Point, b: Point) {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}

function inMask(mask: Mask, x: number, y: number, pad: number) {
  if (!intersects(mask.bounds, x, y, pad)) return false;
  let inside = false;
  for (const ring of mask.rings) {
    let a = ring[ring.length - 1]!;
    for (const b of ring) {
      if (segmentDistance(x, y, a, b) < pad) return true;
      if ((a[1] > y) !== (b[1] > y) && x < (a[0] - b[0]) * (y - b[1]) / (a[1] - b[1]) + b[0]) inside = !inside;
      a = b;
    }
  }
  return inside;
}

function subtract(ctx: CanvasRenderingContext2D, mask: Mask) {
  // Clip each polygon separately. Buffered OMT tiles can contain overlapping water shapes.
  ctx.beginPath();
  ctx.rect(-EXTENT, -EXTENT, EXTENT * 2, EXTENT * 2);
  for (const ring of mask.rings) {
    ctx.moveTo(...ring[0]!);
    for (let i = 1; i < ring.length; i++) ctx.lineTo(...ring[i]!);
    ctx.closePath();
  }
  ctx.clip("evenodd");
}

function linePath(ctx: CanvasRenderingContext2D, lines: Line[]) {
  ctx.beginPath();
  for (const [a, b] of lines) { ctx.moveTo(...a); ctx.lineTo(...b); }
}

/** Bake contact occlusion in the same metric frames as drawStreetGround.
 * The near texture is centred on the eye, the far texture on the target. */
export function shadeStreetGround(near: HTMLCanvasElement, far: HTMLCanvasElement, ground: StreetGround,
  stand: StreetStand, target: StreetTarget, street: StreetProp[], features: BuildingFeatureInput[],
  grove: readonly CanopyPlacement[] = []): void {
  if (![stand.longitude, stand.latitude, target.longitude, target.latitude].every(Number.isFinite) || Math.abs(stand.latitude) > 85 || Math.abs(target.latitude) > 85) return;
  const east = eastAt(stand.latitude);
  const project = (p: number[]): Point => [wrap(p[0]! - stand.longitude) * east, (stand.latitude - p[1]!) * METRES];
  const originEast = eastAt(ground.origin.latitude), cx = wrap(stand.longitude - ground.origin.longitude) * originEast, cy = (stand.latitude - ground.origin.latitude) * METRES;
  const local = (b: Bounds, r: number) => b[0] <= cx + r * originEast / east && b[2] >= cx - r * originEast / east && b[1] <= cy + r && b[3] >= cy - r;
  const masks: Mask[] = [];
  let maskPoints = 0;
  for (const shape of ground.areas) {
    if (shape.material !== "water" && shape.material !== "grass" && shape.material !== "wood" && shape.material !== "road" && shape.material !== "minor") continue;
    if (!local(shape.bounds, EXTENT + 2)) continue;
    maskPoints += shape.rings.reduce((sum, ring) => sum + ring.length, 0);
    if (maskPoints > 18_000) return;
    const rings = shape.rings.filter(r => r.length > 2).map(r => r.map(project));
    if (!rings.length) continue;
    masks.push({ rings, water: shape.material === "water", bounds: [
      (shape.bounds[0] - cx) * east / originEast, cy - shape.bounds[3], (shape.bounds[2] - cx) * east / originEast, cy - shape.bounds[1],
    ] });
  }

  const walls: Line[] = [];
  let inspected = 0;
  footprints: for (const { geometry, properties } of features) {
    const hidden = properties?.hide_3d;
    if (Number(properties?.render_min_height ?? properties?.min_height ?? 0) > 0.5 || hidden === true || hidden === 1 || hidden === "1" || hidden === "true") continue;
    for (const polygon of geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) for (const ring of polygon) {
      if (ring.length < 3 || ring.length > 20_000) continue;
      inspected += ring.length;
      if (inspected > 90_000) break footprints;
      let a = project(ring[ring.length - 1]!);
      for (const position of ring) {
        const b = project(position);
        if ((a[0] !== b[0] || a[1] !== b[1]) && Math.min(a[0], b[0]) < 105 && Math.max(a[0], b[0]) > -105
          && Math.min(a[1], b[1]) < 105 && Math.max(a[1], b[1]) > -105) walls.push([a, b]);
        if (walls.length >= 6000) break footprints;
        a = b;
      }
    }
  }

  const edges: Edge[] = [], bins = new Map<number, Edge[]>();
  const bin = (x: number, y: number) => 32 * Math.floor(y / 24) + Math.floor(x / 24);
  for (const road of ground.streets) {
    if (!local(road.bounds, EXTENT + road.halfWidth + 5)) continue;
    for (let i = 1; i < road.path.length; i++) {
      const a = project(road.path[i - 1]!), b = project(road.path[i]!), dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
      if (length < 0.05 || segmentDistance(0, 0, a, b) > EXTENT + road.halfWidth + 8) continue;
      if (edges.length >= 4500) return;
      const edge = { a, b, dx, dy, length, road }, r = road.halfWidth + 6;
      edges.push(edge);
      const x0 = Math.floor(Math.max(-EXTENT, Math.min(a[0], b[0]) - r) / 24), x1 = Math.floor(Math.min(EXTENT, Math.max(a[0], b[0]) + r) / 24);
      const y0 = Math.floor(Math.max(-EXTENT, Math.min(a[1], b[1]) - r) / 24), y1 = Math.floor(Math.min(EXTENT, Math.max(a[1], b[1]) + r) / 24);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const key = y * 32 + x;
        let cell = bins.get(key);
        if (!cell) bins.set(key, cell = []);
        cell.push(edge);
      }
    }
  }

  const joints: Line[] = [];
  const eastPhase = stand.longitude * eastAt(Math.round(stand.latitude)), southPhase = -stand.latitude * METRES;
  // Short cuts cross the mapped kerb strip only. Motor traffic and crossing paths take precedence.
  for (const edge of edges) {
    const { a, dx, dy, length, road } = edge;
    if (road.walk || !road.stand || road.halfWidth < 2 || segmentDistance(0, 0, a, edge.b) > 83 + road.halfWidth) continue;
    const ux = dx / length, uy = dy / length, foot = -(a[0] * ux + a[1] * uy);
    const first = Math.max(0, foot - 116), last = Math.min(length, foot + 116);
    if (first >= last) continue;
    const eastward = Math.abs(ux) >= Math.abs(uy), slope = eastward ? ux : uy;
    const phase = eastward ? a[0] + eastPhase : a[1] + southPhase;
    const u = phase + slope * first, v = phase + slope * last;
    // Keep kerbstones aligned when the same road crosses a buffered or reversed tile fragment.
    const start = Math.ceil((Math.min(u, v) - 0.63) / 2.4), end = Math.floor((Math.max(u, v) - 0.63) / 2.4);
    for (let k = start; k <= end && joints.length < 1600; k++) for (const side of [-1, 1]) {
      const t = (k * 2.4 + 0.63 - phase) / slope;
      const left = side > 0, sidewalk = road.sidewalk === "both" || road.sidewalk === "yes" || road.sidewalk === (left ? "left" : "right");
      const width = sidewalk ? 1.39 : road.sidewalk === "no" ? 0 : 0.42;
      if (!width) continue;
      const nx = side * uy, ny = -side * ux, x = a[0] + t * ux + nx * (road.halfWidth + 0.065), y = a[1] + t * uy + ny * (road.halfWidth + 0.065);
      if (Math.abs(x) > 79 || Math.abs(y) > 79) continue;
      const m = x + nx * width / 2, n = y + ny * width / 2;
      if (bins.get(bin(m, n))?.some(other => other !== edge && segmentDistance(m, n, other.a, other.b) < other.road.halfWidth + width / 2 + 0.05)) continue;
      joints.push([[x, y], [x + width * nx, y + width * ny]]);
    }
  }

  const contacts: Contact[] = [];
  for (const prop of street.slice(0, 80)) {
    const [x, y] = project([prop.longitude, prop.latitude]);
    if (!Number.isFinite(x + y + prop.scale) || Math.hypot(x, y) > 161) continue;
    if (prop.model === "Bench") {
      if (Number.isFinite(prop.angle)) contacts.push({ x, y, tree: false, radius: 1.84, benchAngle: prop.angle });
      continue;
    }
    const tree = prop.model === "PlaneTree", scale = Math.min(1.3, Math.max(0.7, prop.scale));
    const contact: Contact = { x, y, radius: (tree ? 1.65 : 0.56) * scale, tree };
    if (tree && !masks.some(shape => inMask(shape, x, y, 1.1))) {
      let nearest = Infinity;
      for (const edge of bins.get(bin(x, y)) ?? []) {
        const clearance = segmentDistance(x, y, edge.a, edge.b) - edge.road.halfWidth;
        if (clearance < nearest) {
          nearest = clearance;
          contact.bedAngle = edge.road.stand ? Math.atan2(edge.dy, edge.dx) : undefined;
        }
      }
      if (nearest < 1.1 || nearest > 4.6) contact.bedAngle = undefined;
    }
    contacts.push(contact);
  }
  // These plants are inside mapped green polygons. Neither pavement
  // grates nor a second street placement belong under them.
  for (const tree of grove) {
    const [x, y] = project([tree.longitude, tree.latitude]);
    if (Number.isFinite(x + y + tree.scale) && Math.hypot(x, y) < 160) {
      contacts.push({x, y, radius: 2.25 * tree.scale, tree: true});
    }
  }
  if (!contacts.length && !walls.length && !joints.length) return;

  function paint(canvas: HTMLCanvasElement, center: StreetStand | StreetTarget, span: number, detail: boolean) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const sx = canvas.width / span, sy = canvas.height / span, eastCenter = eastAt(center.latitude);
    ctx.save();
    ctx.setTransform(sx * eastCenter / east, 0, 0, sy, canvas.width / 2 + sx * wrap(stand.longitude - center.longitude) * eastCenter,
      canvas.height / 2 + sy * (center.latitude - stand.latitude) * METRES);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.rect(-EXTENT, -EXTENT, 2 * EXTENT, 2 * EXTENT); ctx.clip();
    for (const mask of masks) if (mask.water) subtract(ctx, mask);
    if (detail && joints.length) {
      ctx.save();
      for (const mask of masks) if (!mask.water && intersects(mask.bounds, 0, 0, 81)) subtract(ctx, mask);
      linePath(ctx, joints);
      ctx.strokeStyle = "rgba(53,52,47,0.36)"; ctx.lineWidth = 0.07; ctx.lineCap = "butt"; ctx.stroke();
      ctx.restore();
    }
    if (walls.length) {
      linePath(ctx, walls);
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      // One stroke per width prevents tiled and adjoining building parts from stacking their opacity.
      for (const [width, alpha] of [[3.5, 0.045], [1.75, 0.075], [0.64, 0.13]] as const) {
        ctx.strokeStyle = `rgba(34,38,40,${alpha})`; ctx.lineWidth = width; ctx.stroke();
      }
    }
    for (const { x, y, radius, tree, bedAngle, benchAngle } of contacts) {
      if (detail && (Math.abs(x) > 80 + radius || Math.abs(y) > 80 + radius)) continue;
      if (benchAngle !== undefined) {
        // +X is the seat depth, +Y the 2.68 m long side. Canvas north points up.
        ctx.save(); ctx.translate(x, y); ctx.rotate(-benchAngle); ctx.scale(0.76, radius);
        const shade = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        shade.addColorStop(0, "rgba(35,37,32,0.31)"); shade.addColorStop(0.48, "rgba(36,39,34,0.23)");
        shade.addColorStop(0.78, "rgba(39,41,36,0.08)"); shade.addColorStop(1, "rgba(39,41,36,0)");
        ctx.fillStyle = shade; ctx.fillRect(-1, -1, 2, 2); ctx.restore();
        continue;
      }
      if (bedAngle !== undefined) {
        ctx.save(); ctx.translate(x, y); ctx.rotate(bedAngle);
        ctx.fillStyle = "#878371"; ctx.fillRect(-0.86, -0.66, 1.72, 1.32);
        ctx.fillStyle = "#514c40"; ctx.fillRect(-0.74, -0.54, 1.48, 1.08);
        if (detail) {
          // Cast-iron slats around the root opening, only on paved verges.
          ctx.fillStyle = "#727368";
          for (let i = 0; i < 5; i++) {
            const y = -.49 + .212 * i, length = i === 0 || i === 4 ? .74 : .41;
            ctx.fillRect(-.74, y, length, .11);
            ctx.fillRect(.74 - length, y, length, .11);
          }
        }
        ctx.restore();
      }
      const shade = ctx.createRadialGradient(x, y, 0, x, y, radius);
      shade.addColorStop(0, tree ? "rgba(22,29,22,0.68)" : "rgba(24,32,36,0.54)");
      shade.addColorStop(0.27, "rgba(29,35,26,0.34)"); shade.addColorStop(0.68, "rgba(37,42,31,0.11)");
      shade.addColorStop(1, "rgba(40,43,38,0)");
      ctx.fillStyle = shade;
      ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
    }
    ctx.restore();
  }
  paint(near, stand, STREET_NEAR_METRES, true);
  paint(far, target, STREET_FAR_METRES, false);
}
