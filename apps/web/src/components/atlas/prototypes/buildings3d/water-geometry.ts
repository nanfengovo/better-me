import type { StreetSource } from "./street-tiles";
import { Earcut } from "three/src/extras/Earcut.js";
import { lngLatToMercatorXY, mercatorUnitsPerMeterAtLat } from "./mercator-camera-math";

type Point = [number, number];
type Rect = [number, number, number, number];
type Shape = { rings: Point[][]; clip: Rect };
export type WaterInput = {
  x: number; y: number; unit: number;
  water: Shape[]; bridges: Shape[]; fingerprint: string;
};

const RADIUS = 2400, MAX_POINTS = 16_000, MAX_SHAPES = 420;
const cover: Rect = [-RADIUS, -RADIUS, RADIUS, RADIUS];
const overlap = (a: Rect, b: Rect) => a[2] > b[0] && b[2] > a[0] && a[3] > b[1] && b[3] > a[1];
const intersection = (a: Rect, b: Rect): Rect => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const area2 = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function extent(points: Point[]): Rect {
  const rect: Rect = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    rect[0] = Math.min(rect[0], x); rect[2] = Math.max(rect[2], x);
    rect[1] = Math.min(rect[1], y); rect[3] = Math.max(rect[3], y);
  }
  return rect;
}

// Source features can contain tile buffers or repeat at a world wrap. Only draw each canonical tile's interior.
function tileClip(tile: { x: number; y: number; z: number } | undefined, input: WaterInput): Rect {
  if (!tile || !Number.isInteger(tile.z) || tile.z < 0 || tile.z > 30) return cover;
  const n = 2 ** tile.z;
  const left = tile.x / n + Math.round(input.x - (tile.x + 0.5) / n);
  return intersection(cover, [(left - input.x) / input.unit, (tile.y / n - input.y) / input.unit,
    (left + 1 / n - input.x) / input.unit, ((tile.y + 1) / n - input.y) / input.unit]);
}

function projectPath(raw: number[][], input: WaterInput, closed: boolean): Point[] | undefined {
  const out: Point[] = [];
  let lastX = input.x;
  for (const [lng, lat] of raw) {
    if (lng === undefined || lat === undefined || !Number.isFinite(lng + lat) || Math.abs(lat) > 85.1) return;
    const [x, y] = lngLatToMercatorXY(lng, lat);
    lastX = x + Math.round(lastX - x);
    const p: Point = [(lastX - input.x) / input.unit, (y - input.y) / input.unit];
    if (!out.length || out.at(-1)![0] !== p[0] || out.at(-1)![1] !== p[1]) out.push(p);
  }
  if (closed && out.length && out.at(-1)![0] === out[0]![0] && out.at(-1)![1] === out[0]![1]) out.pop();
  return out.length >= (closed ? 3 : 2) ? out : undefined;
}

function bridgeWidth(value: unknown) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\s*\d+(?:\.\d+)?\s*m?\s*$/.test(value))) return 0;
  const width = Number.parseFloat(String(value));
  return width > 0 && width <= 150 ? width : 0;
}

/** Read loaded OMT water. A 1/262144-world origin cell keeps the fingerprint stable under small camera changes. */
export function collectWater(map: StreetSource, sourceId: string, longitude: number, latitude: number): WaterInput | undefined {
  if (!sourceId || !Number.isFinite(longitude + latitude) || Math.abs(latitude) > 85 || !map.querySourceFeatures ||
      (map.getZoom?.() ?? 16) <= 13 || (map.getSource && !map.getSource(sourceId))) return;
  const [cx, cy] = lngLatToMercatorXY(longitude, latitude);
  const grid = 262144;
  const x = Math.round(cx * grid) / grid, y = Math.round(cy * grid) / grid;
  const anchorLatitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
  const input: WaterInput = { x, y, unit: mercatorUnitsPerMeterAtLat(anchorLatitude), water: [], bridges: [], fingerprint: "" };
  let points = 0;
  const keys = new Set<string>();
  const add = (target: Shape[], rings: Point[][], clip: Rect) => {
    if (!overlap(extent(rings[0]!), clip)) return true;
    let hash = 2166136261;
    const mix = (v: number) => { hash = Math.imul(hash ^ Math.round(v * 100), 16777619); };
    for (const v of clip) mix(v);
    let count = 0;
    for (const ring of rings) {
      mix(ring.length);
      count += ring.length;
      for (const [px, py] of ring) { mix(px); mix(py); }
    }
    const key = (target === input.water ? "w" : "b") + count + "/" + (hash >>> 0);
    if (keys.has(key)) return true;
    keys.add(key);
    points += count;
    if (points > MAX_POINTS || keys.size > MAX_SHAPES) return false;
    target.push({ rings, clip });
    return true;
  };

  for (const layer of ["water", "transportation"] as const) {
    if (layer === "transportation" && !input.water.length) return;
    let features: ReturnType<StreetSource["querySourceFeatures"]>;
    try {
      features = map.querySourceFeatures(sourceId, layer === "water" ? { sourceLayer: layer } : {
        sourceLayer: layer, filter: ["any", ["==", ["get", "brunnel"], "bridge"], ["has", "bridge"]],
      });
    } catch {
      if (layer === "water") return;
      break; // The style still paints its bridge lines over this layer.
    }
    if (!Array.isArray(features)) continue;
    for (const f of features) {
      const props = f.properties ?? {};
      if (layer === "water" && (props.brunnel === "tunnel" || props.brunnel === "bridge" ||
        [true, 1, "1", "yes", "true"].includes(props.intermittent))) continue;
      if (layer === "transportation" && (props.class === "ferry" ||
        (props.brunnel !== "bridge" && (!props.bridge || ["0", "false", "no"].includes(String(props.bridge)))))) continue;
      const clip = tileClip((f as { tile?: { x: number; y: number; z: number } }).tile, input);
      if (clip[0] >= clip[2] || clip[1] >= clip[3]) continue;
      const g = f.geometry;
      if (!g) continue;
      if (g.type === "Polygon" || g.type === "MultiPolygon") {
        const polygons: number[][][][] = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
        for (const polygon of polygons) {
          if (!polygon.length || polygon.reduce((n, r) => n + r.length, 0) > MAX_POINTS) return;
          const rings = polygon.map(ring => projectPath(ring, input, true));
          // Keep all holes or omit the polygon. A malformed island must not be flooded.
          if (rings.every((ring): ring is Point[] => ring !== undefined) &&
              !add(layer === "water" ? input.water : input.bridges, rings, clip)) return;
        }
      } else if (layer === "transportation" && (g.type === "LineString" || g.type === "MultiLineString")) {
        const half = bridgeWidth(props.width) / 2;
        if (!half) continue; // A centreline carries no surveyed deck width. The native road layer supplies it.
        for (const path of g.type === "LineString" ? [g.coordinates] : g.coordinates) {
          if (path.length > MAX_POINTS) return;
          const line = projectPath(path, input, false);
          if (!line) continue;
          for (let i = 1; i < line.length; i++) {
            const a = line[i - 1]!, b = line[i]!;
            const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
            const nx = -dy * half / length, ny = dx * half / length;
            if (!add(input.bridges, [[[a[0]+nx,a[1]+ny], [b[0]+nx,b[1]+ny], [b[0]-nx,b[1]-ny], [a[0]-nx,a[1]-ny]]], clip)) return;
          }
        }
      }
    }
  }
  if (!input.water.length) return;
  input.fingerprint = x + "/" + y + "/" + [...keys].sort().join(",");
  return input;
}

/** Split convex polygons at a directed line. Left includes the line to keep shared boundaries watertight. */
function halfPlane(poly: Point[], a: Point, b: Point, left: boolean): Point[] {
  const out: Point[] = [];
  let previous = poly.at(-1)!;
  let d0 = area2(a, b, previous);
  for (const p of poly) {
    const d1 = area2(a, b, p);
    if ((d0 < 0) !== (d1 < 0)) {
      const t = d0 / (d0 - d1);
      out.push([previous[0] + t * (p[0] - previous[0]), previous[1] + t * (p[1] - previous[1])]);
    }
    if ((d1 >= 0) === left) out.push(p);
    previous = p; d0 = d1;
  }
  return out;
}

function clipRect(poly: Point[], rect: Rect): Point[] {
  const [x0,y0,x1,y1] = rect;
  const corners: Point[] = [[x0,y0],[x1,y0],[x1,y1],[x0,y1]];
  for (let i = 0; i < 4 && poly.length; i++) poly = halfPlane(poly, corners[i]!, corners[(i+1)%4]!, true);
  return poly;
}

function clippedPolygons(shape: Shape): Point[][] {
  const coordinates: number[] = [], holes: number[] = [], points: Point[] = [];
  for (const ring of shape.rings) {
    if (points.length) holes.push(points.length);
    for (const p of ring) { points.push(p); coordinates.push(p[0], p[1]); }
  }
  const indices = Earcut.triangulate(coordinates, holes);
  const output: Point[][] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const polygon = [points[indices[i]!]!, points[indices[i+1]!]!, points[indices[i+2]!]!];
    if (area2(polygon[0]!,polygon[1]!,polygon[2]!) < 0) polygon.reverse();
    const bounds = extent(polygon);
    if (!overlap(bounds, shape.clip)) continue;
    const clipped = bounds[0] >= shape.clip[0] && bounds[1] >= shape.clip[1] && bounds[2] <= shape.clip[2] && bounds[3] <= shape.clip[3]
      ? polygon : clipRect(polygon, shape.clip);
    if (clipped.length >= 3) output.push(clipped);
  }
  return output;
}

function subtractConvex(poly: Point[], mask: Point[]): Point[][] {
  const outside: Point[][] = [];
  let inside = poly;
  for (let i = 0; i < mask.length && inside.length >= 3; i++) {
    const a = mask[i]!, b = mask[(i+1) % mask.length]!;
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const piece = halfPlane(inside, a, b, false);
    if (piece.length >= 3) outside.push(piece);
    inside = halfPlane(inside, a, b, true);
  }
  return outside;
}

/** Worker path. Triangulate before clipping to retain concave shores, islands and deck openings. */
export function triangulateWater(input: WaterInput, originX: number, originY: number, mercPerMeter: number): Float32Array {
  if (!Number.isFinite(originX + originY + mercPerMeter) || mercPerMeter <= 0) return new Float32Array();
  const masks = input.bridges.flatMap(shape => clippedPolygons(shape).map(poly => ({ poly, bounds: extent(poly) })));
  const vertices: number[] = [];
  let comparisons = 0;
  const dx = input.x + Math.round(originX - input.x) - originX, dy = input.y - originY;
  for (const shape of input.water) {
    for (const polygon of clippedPolygons(shape)) {
      const bounds = extent(polygon);
      let pieces = [polygon];
      for (const mask of masks) {
        if (++comparisons > 240_000) return new Float32Array();
        if (!overlap(bounds, mask.bounds)) continue;
        pieces = pieces.flatMap(p => overlap(extent(p), mask.bounds) ? subtractConvex(p, mask.poly) : [p]);
        if (!pieces.length) break;
        if (pieces.length > 256) return new Float32Array();
      }
      for (const p of pieces) {
        for (let j = 1; j < p.length - 1; j++) {
          const a = p[0]!, b = p[j]!, c = p[j+1]!;
          if (Math.abs(area2(a,b,c)) < 0.0001) continue;
          for (const q of [a,b,c]) vertices.push(dx + q[0] * input.unit, dy + q[1] * input.unit);
        }
      }
      if (vertices.length > 180_000) return new Float32Array();
    }
  }
  return Float32Array.from(vertices);
}
