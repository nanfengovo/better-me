import { STREET_FAR_METRES } from "./street-edge";
import type { StreetSource } from "./street-tiles";
import { DEG_TO_RAD, EARTH_CIRCUMFERENCE_M, lngLatToMercatorXY, mercatorUnitsPerMeterAtLat } from "./mercator-camera-math";
import { ROAD_HALF_WIDTHS as widths, GREEN_DENSITY, PAVED_PLAZAS, sourceHalfWidth } from "./street-surfaces";
import type { StreetRoad } from "./street-view-plan";

type Center = { longitude: number; latitude: number };
type Point = [number, number];
type Bounds = [number, number, number, number];
type Material = "ground" | "road" | "minor" | "path" | "plaza" | "grass" | "wood" | "water";
type Road = StreetRoad & { bounds: Bounds; distance: number; lanes: number; oneWay: boolean; walk: boolean; stand: boolean; sidewalk: string };
type Area = { rings: number[][][]; bounds: Bounds; material: Material };
export type StreetGround = { origin: Center; roads: StreetRoad[]; streets: Road[]; areas: Area[] };

const DEG_M = EARTH_CIRCUMFERENCE_M / 360;
const HALF_COVER = STREET_FAR_METRES / 2 + 50; // Include kerbs of roads centred just outside the texture.
const walkKinds = new Set(["path", "footway", "sidewalk", "pedestrian", "cycleway", "steps", "track"]);
const wrap = (n: number) => n - 360 * Math.floor((n + 180) / 360);
const eastScale = (lat: number) => DEG_M * Math.cos(lat * DEG_TO_RAD);
const remote = (b: Bounds, x: number, y: number, r: number) => b[0] > x + r || b[2] < x - r || b[1] > y + r || b[3] < y - r;
const numberTag = (n: unknown) => typeof n === "number" || (typeof n === "string" && /^-?\d+(\.\d+)?(\s*m)?$/.test(n)) ? Number.parseFloat(String(n)) : NaN;
const yes = (n: unknown) => n === true || n === 1 || n === "1" || n === "yes" || n === "true";
const structure = (n: unknown) => n != null && !["", "no", "false", "0"].includes(String(n).toLowerCase());
const nodeKey = (p: number[]) => Math.round(wrap(p[0]!) * 1e6) + "," + Math.round(p[1]! * 1e6);
const validCenter = (p: Center) => Number.isFinite(p.longitude) && Number.isFinite(p.latitude) && Math.abs(p.latitude) <= 85;

function preparePath(raw: number[][], origin: Center, east: number) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 20_000) return;
  const path: number[][] = [], bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  let distance = Infinity, previous: Point | undefined, lon = origin.longitude;
  for (const pos of raw) {
    if (!Array.isArray(pos)) return;
    const [lng, lat] = pos;
    if (lng === undefined || lat === undefined || !Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90) return;
    lon += wrap(lng - lon);
    const x = (lon - origin.longitude) * east, y = (lat - origin.latitude) * DEG_M;
    if (previous && x === previous[0] && y === previous[1]) continue;
    if (previous) {
      const dx = x - previous[0], dy = y - previous[1], t = Math.max(0, Math.min(1, -(dx * previous[0] + dy * previous[1]) / (dx * dx + dy * dy)));
      distance = Math.min(distance, Math.hypot(previous[0] + t * dx, previous[1] + t * dy));
    }
    previous = [x, y];
    path.push([lng, lat]);
    bounds[0] = Math.min(bounds[0], x);
    bounds[2] = Math.max(bounds[2], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[3] = Math.max(bounds[3], y);
  }
  if (path.length > 1 && !remote(bounds, 0, 0, HALF_COVER)) return { path, bounds, distance };
}

function areaMaterial(layer: string, kind: string): Material | undefined {
  if (layer === "water") return "water";
  if (layer === "transportation") {
    if (["pedestrian", "footway", "sidewalk", "path"].includes(kind)) return "plaza";
    const width = widths.get(kind);
    return width && !walkKinds.has(kind) ? (width < 4 ? "minor" : "road") : undefined;
  }
  if (kind === "wood" || kind === "forest") return "wood";
  if (GREEN_DENSITY.has(kind)) return "grass";
  if (PAVED_PLAZAS.includes(kind)) return "plaza";
}

/** Collect only loaded ground-level geometry. The returned paths and areas are plain WGS84 arrays. */
export function collectStreetGround(map: StreetSource, center: Center): StreetGround | null {
  if (!validCenter(center) || typeof map.querySourceFeatures !== "function") return null;
  // Geometry is decoded lazily by MapLibre. A detached or malformed tile can fail during iteration.
  try { return collectLoadedGround(map, center); } catch { return null; }
}

function collectLoadedGround(map: StreetSource, center: Center): StreetGround | null {
  const known = "basemap:openmaptiles";
  let source = known;
  try {
    if (map.getSource && !map.getSource(known)) {
      const layer = map.getStyle?.().layers?.find(l => "source-layer" in l && l["source-layer"] === "transportation" && "source" in l);
      if (!layer || !("source" in layer) || typeof layer.source !== "string" || !map.getSource(layer.source)) return null;
      source = layer.source;
    }
  } catch { return null; }
  const east = eastScale(center.latitude), [worldX, worldY] = lngLatToMercatorXY(center.longitude, center.latitude);
  const radiusWorld = HALF_COVER * mercatorUnitsPerMeterAtLat(center.latitude);
  const streets: Road[] = [], areas: Area[] = [], seen = new Set<string>(), edges = new Set<string>();
  let surfacePoints = 0;
  for (const layer of ["transportation", "park", "landuse", "landcover", "water"]) {
    let features: ReturnType<StreetSource["querySourceFeatures"]>;
    try { features = map.querySourceFeatures(source, { sourceLayer: layer }) ?? []; }
    catch {
      if (layer === "transportation") return null;
      continue;
    }
    for (const feature of features) {
      const tile = (feature as { tile?: { x: number; y: number; z: number } }).tile;
      if (tile && Number.isFinite(tile.z)) {
        const count = 2 ** tile.z, dx = Math.abs(worldX * count - tile.x - 0.5), limit = 0.75 + radiusWorld * count;
        if (Math.min(dx, count - dx) > limit || Math.abs(worldY * count - tile.y - 0.5) > limit) continue;
      }
      const props = feature.properties ?? {}, cls = String(props.class ?? ""), sub = String(props.subclass ?? "");
      if (layer === "water" && (props.brunnel === "tunnel" || yes(props.covered))) continue;
      if (layer === "transportation" && (props.brunnel === "tunnel" || props.brunnel === "bridge" || props.brunnel === "ford" ||
        structure(props.tunnel) || structure(props.bridge) || structure(props.indoor) || Number(props.layer) || Number(props.level))) continue;
      const material = areaMaterial(layer, cls);
      if (layer !== "transportation" && !material) continue;
      const geo = feature.geometry;
      if (!geo) continue;
      if (layer === "transportation" && (geo.type === "LineString" || geo.type === "MultiLineString")) {
        const kind = cls === "path" && widths.has(sub) ? sub : cls, defaultWidth = widths.get(kind);
        if (!defaultWidth || sub === "crossing") continue;
        const oneWay = yes(props.oneway) || Number(props.oneway) === -1;
        const measured = sourceHalfWidth(props.width), taggedLanes = numberTag(props.lanes);
        const nominal = oneWay && defaultWidth >= 4 ? defaultWidth * 0.7 : defaultWidth;
        const halfWidth = measured ? Math.min(21, Math.max(0.65, measured)) : nominal;
        const walk = walkKinds.has(kind);
        const nominalLanes = walk || halfWidth < 2.5 ? 1 : oneWay ? Math.max(1, Math.round(2 * halfWidth / 3.45)) : Math.max(2, 2 * Math.round(halfWidth / 3.45));
        const lanes = taggedLanes >= 1 ? Math.min(8, Math.round(taggedLanes)) : Math.min(6, nominalLanes);
        const stand = !(kind === "motorway" || kind === "trunk" || kind === "steps" || yes(props.ramp) || yes(props.expressway) ||
          props.foot === "no" || props.access === "private" || props.access === "no" || sub === "motorway_link" || sub === "trunk_link");
        const parts: number[][][] = geo.type === "LineString" ? [geo.coordinates] : geo.coordinates;
        for (const part of parts) {
          const prepared = preparePath(part, center, east);
          if (!prepared) continue;
          // Buffered tiles can repeat only part of a road. Retain each undirected edge once,
          // preserving gaps; disconnected remainders must never become a fictitious shortcut.
          const prefix = kind + "|" + halfWidth + "|" + oneWay + "|" + stand + "|", ids = prepared.path.map(nodeKey);
          const add = (start: number, end: number) => {
            if (end - start < 2) return;
            const segment = start === 0 && end === prepared.path.length ? prepared : preparePath(prepared.path.slice(start, end), center, east);
            if (segment) streets.push({ ...segment, kind, halfWidth, walk, stand, oneWay, lanes, sidewalk: String(props.sidewalk ?? "") });
          };
          let start = 0;
          for (let i = 1; i < ids.length; i++) {
            const a = ids[i - 1]!, b = ids[i]!, key = prefix + (a < b ? a + "/" + b : b + "/" + a);
            if (a === b || edges.has(key)) {
              add(start, i);
              start = i;
            }
            else edges.add(key);
          }
          add(start, ids.length);
          if (edges.size > 300_000) return null;
          if (streets.length > 13_000) {
            streets.sort((a, b) => a.distance - b.distance);
            streets.length = 6500;
          }
        }
      } else if (material && (geo.type === "Polygon" || geo.type === "MultiPolygon")) {
        const polygons: number[][][][] = geo.type === "Polygon" ? [geo.coordinates] : geo.coordinates;
        for (const polygon of polygons) {
          if (!polygon[0]) continue;
          const outer = preparePath(polygon[0], center, east);
          if (!outer || outer.path.length < 3) continue;
          const rings = [outer.path];
          let valid = true;
          for (const hole of polygon.slice(1)) {
            // A hole outside the collected rectangle has no effect on either texture.
            const prepared = preparePath(hole, center, east);
            if (prepared && prepared.path.length >= 3) rings.push(prepared.path);
            if (hole.length < 3 || hole.length > 20_000 || (!prepared && hole.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || Math.abs(p[1]!) > 90))) {
              valid = false;
              break;
            }
          }
          if (!valid) continue;
          const key = material + "|" + rings.map(r => r.map(nodeKey).join("/")).join("|");
          if (seen.has(key)) continue;
          surfacePoints += rings.reduce((sum, ring) => sum + ring.length, 0);
          if (surfacePoints > 320_000) return null;
          seen.add(key);
          areas.push({ rings, bounds: outer.bounds, material });
          if (seen.size > 9000) return null;
        }
      }
    }
    if (layer === "transportation" && !streets.some(s => s.stand && s.distance <= 1120)) return null;
  }
  // Keep close roads first when a dense city loads many clipped tile fragments.
  streets.sort((a, b) => a.distance - b.distance);
  const kept: Road[] = [];
  let roadPoints = 0;
  for (const road of streets) {
    if (kept.length >= 6500) break;
    if (roadPoints + road.path.length > 90_000) continue;
    roadPoints += road.path.length;
    kept.push(road);
  }
  const roads = kept.filter(r => r.stand && r.distance <= 1120).map(({ kind, path, halfWidth }) => ({ kind, path, halfWidth }));
  if (!roads.length) return null;
  const separation = (b: Bounds) => Math.hypot(Math.max(0, b[0], -b[2]), Math.max(0, b[1], -b[3]));
  areas.sort((a, b) => separation(a.bounds) - separation(b.bounds));
  let areaPoints = 0;
  const selected = areas.slice(0, 2000).filter(a => {
    const n = a.rings.reduce((sum, r) => sum + r.length, 0);
    if (areaPoints + n > 70_000) return false;
    areaPoints += n;
    return true;
  });
  return { origin: { ...center }, roads, streets: kept, areas: selected };
}

const palette: Record<Material, [number, number, number]> = {
  ground: [186, 181, 168], road: [99, 103, 104], minor: [111, 114, 112], path: [181, 175, 160],
  plaza: [205, 200, 186], grass: [129, 158, 99], wood: [76, 111, 74], water: [61, 118, 123],
};

function pigment(x: number, y: number) {
  let k = Math.imul(x + 13, 0x85ebca6b) ^ Math.imul(y + 97, 0xc2b2ae35);
  k = Math.imul(k ^ (k >>> 16), 0x45d9f3b);
  return ((k ^ (k >>> 16)) >>> 0) / 4294967296;
}

/** A small seamless aggregate/stone/planting texture; its dimensions are in metres in both detail levels. */
function swatch(ctx: CanvasRenderingContext2D, material: Material, scale: number, phaseX: number, phaseY: number) {
  const [r, g, b] = palette[material], fallback = `rgb(${r},${g},${b})`;
  const tile = document.createElement("canvas"), size = scale >= 2 ? 128 : 24, period = 18;
  tile.width = tile.height = size;
  const paint = tile.getContext("2d");
  if (!paint) return fallback;
  const pixels = paint.createImageData(size, size), road = material === "road" || material === "minor";
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size, a = 2 * Math.PI, grain = pigment(x, y) - 0.5;
    let tint = grain * (scale >= 2 ? (road ? 16 : 10) : 4) + 2.1 * Math.sin(a * (2 * u + v)) * Math.cos(a * (u - 2 * v));
    if (material === "path" || material === "plaza") {
      const row = Math.floor(v * 18), col = Math.floor(u * 12 + (row % 2) * 0.5);
      tint += 3 * (pigment(col % 12, row) - 0.5);
      if (scale >= 2 && ((v * 18) % 1 < 0.105 || (u * 12 + (row % 2) * 0.5) % 1 < 0.08)) tint -= 10;
    } else if (material === "grass" || material === "wood") tint += 4 * Math.sin(a * (u + 2 * v)) * Math.sin(a * (3 * u - v));
    else if (material === "water") tint = 2.8 * Math.sin(a * (u + 6 * v) + 0.8 * Math.sin(a * 2 * u)) + grain * 2;
    const i = (y * size + x) * 4;
    pixels.data[i] = r + tint;
    pixels.data[i + 1] = g + tint;
    pixels.data[i + 2] = b + tint;
    pixels.data[i + 3] = 255;
  }
  paint.putImageData(pixels, 0, 0);
  const pattern = ctx.createPattern(tile, "repeat");
  pattern?.setTransform({ a: period / size, d: period / size, e: -phaseX % period, f: -phaseY % period });
  return pattern ?? fallback;
}

function trace(ctx: CanvasRenderingContext2D, points: Point[], close = false) {
  ctx.moveTo(points[0]![0], points[0]![1]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i]![0], points[i]![1]);
  if (close) ctx.closePath();
}

function offsetPath(points: Point[], offset: number): Point[] {
  if (!offset) return points;
  return points.map((p, i) => {
    const a = points[Math.max(0, i - 1)]!, b = points[Math.min(points.length - 1, i + 1)]!;
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy) || 1;
    return [p[0] - dy * offset / length, p[1] + dx * offset / length];
  });
}

function strip(ctx: CanvasRenderingContext2D, points: Point[], width: number, paint: string | CanvasPattern) {
  ctx.beginPath();
  trace(ctx, points);
  ctx.strokeStyle = paint;
  ctx.lineWidth = width;
  ctx.stroke();
}

type Junction = { degree: number; clearance: number };

function markingSections(road: Road, points: Point[], junctions: ReadonlyMap<string, Junction>): Point[][] {
  const lengthAt = [0], intervals: Point[] = [];
  let start = 0;
  for (let i = 0; i < points.length; i++) {
    if (i) {
      const p = points[i]!, a = points[i - 1]!;
      lengthAt.push(lengthAt[i - 1]! + Math.hypot(p[0] - a[0], p[1] - a[1]));
    }
    const node = junctions.get(nodeKey(road.path[i]!));
    if (!node || node.degree < 3) continue;
    const distance = lengthAt[i]!, margin = node.clearance + 1;
    if (distance - margin > start) intervals.push([start, distance - margin]);
    start = Math.max(start, distance + margin);
  }
  const total = lengthAt[lengthAt.length - 1]!;
  if (start < total) intervals.push([start, total]);
  const sections: Point[][] = [];
  let edge = 0;
  const at = (distance: number): Point => {
    const a = points[edge]!, b = points[edge + 1]!;
    const t = (distance - lengthAt[edge]!) / (lengthAt[edge + 1]! - lengthAt[edge]!);
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  };
  for (const [from, to] of intervals) {
    while (edge + 2 < points.length && lengthAt[edge + 1]! <= from) edge++;
    const section = [at(from)];
    while (edge + 2 < points.length && lengthAt[edge + 1]! < to) section.push(points[++edge]!);
    section.push(at(to));
    sections.push(section);
  }
  return sections;
}

/** A north-up, metre-scaled albedo texture. Caller owns GPU upload, lighting and shadowing. */
export function drawStreetGround(data: StreetGround, center: Center, span: number, pixels: number): HTMLCanvasElement {
  if (!validCenter(center) || !Number.isFinite(span) || span <= 0 || !Number.isFinite(pixels) || pixels < 1 || pixels > 4096) throw RangeError("Invalid street texture extent");
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.round(pixels);
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw Error("2D street texture unavailable");
  const scale = canvas.width / span, east = eastScale(center.latitude), radius = span / 2;
  const cx = wrap(center.longitude - data.origin.longitude) * eastScale(data.origin.latitude), cy = (center.latitude - data.origin.latitude) * DEG_M;
  const project = (path: number[][]): Point[] => path.map(p => [wrap(p[0]! - center.longitude) * east, (center.latitude - p[1]!) * DEG_M]);
  ctx.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2);
  const materials = new Map<Material, string | CanvasPattern>();
  const paint = (m: Material) => {
    let value = materials.get(m);
    if (!value) {
      value = swatch(ctx, m, scale, center.longitude * eastScale(Math.round(center.latitude)), -center.latitude * DEG_M);
      materials.set(m, value);
    }
    return value;
  };
  ctx.fillStyle = paint("ground");
  ctx.fillRect(-radius, -radius, span, span);
  const areaOrder: Material[] = ["grass", "wood", "plaza", "minor", "road"];
  const areas = data.areas.filter(a => !remote(a.bounds, cx, cy, radius + 2));
  const fillArea = (material: Material) => {
    const matches = areas.filter(a => a.material === material);
    if (!matches.length) return;
    ctx.fillStyle = paint(material);
    for (const a of matches) {
      ctx.beginPath();
      for (const ring of a.rings) trace(ctx, project(ring), true);
      ctx.fill("evenodd");
    }
  };
  for (const material of areaOrder) fillArea(material);
  const roads = data.streets.filter(s => !remote(s.bounds, cx, cy, radius + s.halfWidth + 3)).map(s => ({ road: s, points: project(s.path) }));
  roads.sort((a, b) => a.road.halfWidth - b.road.halfWidth);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Kerbs and separately mapped footways sit below all carriageways at intersections.
  for (const { road, points } of roads) {
    if (road.walk) {
      strip(ctx, points, road.halfWidth * 2, paint("path"));
      continue;
    }
    const shoulder = road.sidewalk === "both" || road.sidewalk === "yes" ? 1.7 : road.sidewalk === "no" ? 0.22 : 0.52;
    strip(ctx, points, 2 * (road.halfWidth + shoulder), paint("path"));
    if (road.sidewalk === "left" || road.sidewalk === "right") strip(ctx, offsetPath(points, (road.sidewalk === "right" ? 1 : -1) * (road.halfWidth + 0.72)), 1.45, paint("path"));
  }
  const drive = roads.filter(({ road }) => !road.walk);
  for (const { road, points } of drive) strip(ctx, points, road.halfWidth * 2, paint(road.halfWidth < 4 ? "minor" : "road"));
  if (scale >= 1) {
    const junctions = new Map<string, Junction>();
    for (const { road } of drive) for (let i = 0; i < road.path.length; i++) {
      const key = nodeKey(road.path[i]!);
      const previous = junctions.get(key);
      junctions.set(key, { degree: (previous?.degree ?? 0) + (i === 0 || i === road.path.length - 1 ? 1 : 2),
        clearance: Math.max(previous?.clearance ?? 0, road.halfWidth) });
    }
    ctx.lineCap = "butt";
    for (const { road, points } of drive) {
      if (road.halfWidth < 4 || road.lanes < 2) continue;
      for (const line of markingSections(road, points, junctions)) {
        ctx.setLineDash([]);
        for (const sign of [-1, 1]) strip(ctx, offsetPath(line, sign * (road.halfWidth - 0.26)), 0.13, "#c9c9c0");
        for (let lane = 1; lane < road.lanes; lane++) {
          const middle = !road.oneWay && lane === Math.floor(road.lanes / 2);
          ctx.setLineDash(middle && road.halfWidth >= 6 ? [] : [3.4, 5.1]);
          strip(ctx, offsetPath(line, road.halfWidth * (2 * lane / road.lanes - 1)), middle ? 0.16 : 0.12, middle ? "#c6b580" : "#cdcfc7");
        }
      }
    }
    ctx.setLineDash([]);
  }
  fillArea("water");
  return canvas;
}
