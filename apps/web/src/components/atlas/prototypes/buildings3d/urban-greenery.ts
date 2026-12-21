import type { FilterSpecification } from "maplibre-gl";
import { GREEN_DENSITY, PAVED_PLAZAS, ROAD_HALF_WIDTHS, sourceHalfWidth } from "./street-surfaces";
import type { StreetSource } from "./street-tiles";
import { DEG_TO_RAD, EARTH_CIRCUMFERENCE_M, lngLatToMercatorXY, mercatorUnitsPerMeterAtLat, type BuildingFeatureInput } from "./mercator-camera-math";

type Point = [number, number];
type Bounds = [number, number, number, number];
type Shape = { paths: Point[][]; bounds: Bounds; density: number; halfWidth: number };
export type GreeneryInput = { longitude: number; latitude: number; shapes: Shape[]; fingerprint: string; view?: "district" };
type Canopy = { longitude: number; latitude: number; scale: number; angle: number };

const METRES_PER_DEGREE = EARTH_CIRCUMFERENCE_M / 360;
const RADIUS = 700;
const CELL = 12;
const BIN = 100;
const MAX_SHAPES = 900;
const MAX_POINTS = 18_000;
const MAX_TREES = 420;
const DISTRICT_CELL = 9;
const MAX_DISTRICT_TREES = 520;
// The current Canopy.glb reaches 3.954 m from its trunk axis before instance scaling.
const CROWN_RADIUS = 4;
const MAX_BUFFER = 28;
const HARD_SURFACES = ["pitch", "playground", "stadium", "parking", "railway", "industrial", "track", "construction",
  "quarry", "bus_station", "reservoir", "basin", ...PAVED_PLAZAS];
const LAND_CLASSES = [...GREEN_DENSITY.keys(), ...HARD_SURFACES];
const outside = (b: Bounds, extent: number) => b[0] > extent || b[1] > extent || b[2] < -extent || b[3] < -extent;
const wrap = (degrees: number) => degrees - 360 * Math.floor((degrees + 180) / 360);
const lonScale = (latitude: number) => METRES_PER_DEGREE * Math.cos(latitude * DEG_TO_RAD);

// Keep all rings, including holes. Unwrap each part before culling so an antimeridian park stays local.
function projectedShape(paths: number[][][], origin: GreeneryInput, density: number, halfWidth: number): Shape | null | undefined {
  if (!paths[0]?.length) return null;
  const east = lonScale(origin.latitude);
  const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  const projected: Point[][] = [];
  for (const path of paths) {
    // A line clipped to a tile corner can contain one vertex. nearPath treats
    // it as a disk, retaining the road clearance without cancelling the grove.
    if (path.length < (halfWidth < 0 ? 3 : 1)) return null;
    const points: Point[] = [];
    let lon = origin.longitude;
    for (const coordinate of path) {
      const [x, y] = coordinate;
      if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(y) > 90) return null;
      lon += wrap(x - lon);
      const px = (lon - origin.longitude) * east, py = (y - origin.latitude) * METRES_PER_DEGREE;
      points.push([px, py]);
      bounds[0] = Math.min(bounds[0], px); bounds[2] = Math.max(bounds[2], px);
      bounds[1] = Math.min(bounds[1], py); bounds[3] = Math.max(bounds[3], py);
    }
    if (!projected.length && outside(bounds, RADIUS + Math.max(MAX_BUFFER, halfWidth + 7))) return;
    projected.push(points);
  }
  return { paths: projected, bounds, density, halfWidth };
}

function roadHalfWidth(kind: string): number {
  if (kind === "motorway" || kind === "trunk") return 12;
  if (kind === "primary" || kind === "secondary" || kind === "rail") return 7;
  if (kind === "path" || kind === "footway" || kind === "cycleway" || kind === "steps") return 1.8;
  return kind === "service" || kind === "track" ? 3 : 4.5;
}

/** Read only the loaded vector tiles. Neither MapLibre wrappers nor arbitrary source properties leave this thread. */
export function collectGreenery(map: StreetSource, source: string, longitude: number, latitude: number, zoom: number,
  options?: { view?: "district" | "street" }): GreeneryInput | undefined {
  const district = options?.view === "district";
  if (!source || !Number.isFinite(zoom) || zoom < (district ? 14 : 14.5) || !Number.isFinite(longitude) || !Number.isFinite(latitude)
    || Math.abs(latitude) > 85 || !map.querySourceFeatures || (map.getSource && !map.getSource(source))) return;
  // A moving camera inside this 96 m cell reuses the same local selection and cache key.
  const lat = Math.round(latitude * METRES_PER_DEGREE / 96) * 96 / METRES_PER_DEGREE;
  const columns = Math.round(360 * lonScale(lat) / 96);
  const lng = wrap(Math.round(wrap(longitude) / 360 * columns) * 360 / columns);
  const input: GreeneryInput = { longitude: lng, latitude: lat, shapes: [], fingerprint: "" };
  if (district) input.view = "district";
  const [worldX, worldY] = lngLatToMercatorXY(lng, lat);
  const units = mercatorUnitsPerMeterAtLat(lat);
  const seen = new Set<string>();
  const hashes: number[] = [];
  const greenBounds: Bounds[] = [];
  const roadGroups = new Map<string, Shape>();
  let pointCount = 0, hasGreen = false;
  for (const layer of ["park", "landcover", "landuse", "water", "transportation"]) {
    if (layer === "water" && !hasGreen) return;
    const classes = layer === "landcover" || layer === "landuse" || layer === "park" ? LAND_CLASSES : undefined;
    const filter: FilterSpecification | undefined = classes ? ["match", ["get", "class"], classes, true, false] : undefined;
    let rows: ReturnType<StreetSource["querySourceFeatures"]> | undefined;
    try { rows = map.querySourceFeatures(source, { sourceLayer: layer, filter }); }
    catch { /* The vector source can detach while the style switches. */ }
    if (!Array.isArray(rows)) {
      if (district && (layer === "water" || layer === "transportation" || layer === "landuse")) return;
      continue;
    }
    for (const feature of rows) {
      const measuredWidth = layer === "transportation" ? sourceHalfWidth(feature.properties?.width) : 0;
      const buffer = Math.max(MAX_BUFFER, measuredWidth + 7);
      // MapLibre attaches the canonical tile to query results. Reject distant tiles before decoding geometry.
      const tile = (feature as { tile?: { x: number; y: number; z: number } }).tile;
      if (tile && Number.isFinite(tile.z)) {
        const tiles = 2 ** tile.z;
        const dx = Math.abs(worldX * tiles - tile.x - 0.5);
        const margin = 0.75 + (RADIUS + buffer) * units * tiles;
        if (Math.min(dx, tiles - dx) > margin || Math.abs(worldY * tiles - tile.y - 0.5) > margin) continue;
      }
      const kind = String(feature.properties?.class ?? "");
      // A park designation can cover entire paved districts. Only an actual
      // green parcel can seed trees, even when viewed at pedestrian height.
      const density = classes ? GREEN_DENSITY.get(kind) ?? 0 : 0;
      if (classes && !density && !HARD_SURFACES.includes(kind)) continue;
      if (layer === "transportation" && kind === "ferry") continue;
      let geometry: typeof feature.geometry;
      try { geometry = feature.geometry; }
      catch {
        if (district && !density) return;
        continue;
      }
      if (!geometry) continue;
      const lines = layer === "transportation" && (geometry.type === "LineString" || geometry.type === "MultiLineString");
      const road = kind === "path" ? String(feature.properties?.subclass ?? "") : kind;
      const exclusion = lines ? Math.max(measuredWidth, ROAD_HALF_WIDTHS.get(road) ?? 0, roadHalfWidth(kind)) : -1;
      let parts: number[][][][];
      if (geometry.type === "Polygon") parts = [geometry.coordinates];
      else if (geometry.type === "MultiPolygon") parts = geometry.coordinates;
      else if (lines && geometry.type === "LineString") parts = [[geometry.coordinates]];
      else if (lines && geometry.type === "MultiLineString") parts = geometry.coordinates.map((path: number[][]) => [path]);
      else continue;
      for (const paths of parts) {
        if (paths.reduce((count, path) => count + path.length, 0) > MAX_POINTS) {
          if (density) continue;
          return;
        }
        const shape = projectedShape(paths, input, density, exclusion);
        if (district && !density && shape === null) return;
        if (!shape) continue;
        const [w, s, e, n] = shape.bounds;
        if ((layer === "water" || layer === "transportation") && !greenBounds.some(g =>
          w <= g[2] + buffer && e >= g[0] - buffer && s <= g[3] + buffer && n >= g[1] - buffer)) continue;
        const key = JSON.stringify([shape.density, shape.halfWidth, paths]);
        if (seen.has(key)) continue;
        seen.add(key);
        pointCount += shape.paths.reduce((count, path) => count + path.length, 0);
        if (pointCount > MAX_POINTS) return;
        let hash = 2166136261;
        for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
        hashes.push(hash >>> 0);
        // OMT frequently tiles footways as many short segments. Bundle local lines at the same
        // width, retaining each path and every vertex for exact distance checks in the worker.
        const groupKey = lines && e - w <= BIN * 2 && n - s <= BIN * 2
          ? `${shape.halfWidth}:${Math.floor((w + e) / (2 * BIN))}:${Math.floor((s + n) / (2 * BIN))}` : undefined;
        const group = groupKey ? roadGroups.get(groupKey) : undefined;
        if (group) {
          group.paths.push(...shape.paths);
          group.bounds[0] = Math.min(group.bounds[0], w); group.bounds[2] = Math.max(group.bounds[2], e);
          group.bounds[1] = Math.min(group.bounds[1], s); group.bounds[3] = Math.max(group.bounds[3], n);
          continue;
        }
        // A partial set of water, road or building barriers could put trees on occupied ground.
        if (input.shapes.length >= MAX_SHAPES) return;
        if (groupKey) roadGroups.set(groupKey, shape);
        if (density) greenBounds.push(shape.bounds);
        input.shapes.push(shape);
        hasGreen ||= density > 0;
      }
    }
  }
  const digest = hashes.sort((a, b) => a - b).reduce((hash, part) => Math.imul(hash ^ part, 16777619), 2166136261);
  input.fingerprint = `${district ? "district:" : ""}${lng.toFixed(7)},${lat.toFixed(7)}:${hashes.length}:${digest >>> 0}`;
  return hasGreen ? input : undefined;
}

function insideRing(x: number, y: number, path: Point[]): boolean {
  let inside = false, a = path[path.length - 1]!;
  for (const b of path) {
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    a = b;
  }
  return inside;
}

function nearPath(x: number, y: number, path: Point[], closed: boolean, buffer: number): boolean {
  let a = closed ? path[path.length - 1]! : path[0]!;
  for (const b of path) {
    const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
    const t = length2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / length2)) : 0;
    if ((x - a[0] - t * dx) ** 2 + (y - a[1] - t * dy) ** 2 <= buffer * buffer) return true;
    a = b;
  }
  return false;
}

function densityAt(x: number, y: number, shapes: readonly Shape[], canopyRadius: number, minimum: number): number {
  let density = 0;
  for (const { bounds: [w, s, e, n], halfWidth, paths, density: parcelDensity } of shapes) {
    // Bin construction puts all eligible parcels before any obstacles. Most cells in a green
    // parcel's bounding rectangle miss the polygon; avoid scanning nearby road geometry for them.
    if (!parcelDensity && density <= minimum) return 0;
    const margin = parcelDensity ? 0 : Math.max(0, halfWidth) + canopyRadius;
    if (x < w - margin || x > e + margin || y < s - margin || y > n + margin) continue;
    const polygon = halfWidth < 0;
    const inside = polygon && insideRing(x, y, paths[0]!) && !paths.some((path, i) => i > 0 && insideRing(x, y, path));
    if (!parcelDensity && (inside || paths.some(path => nearPath(x, y, path, polygon, margin)))) return 0;
    if (inside && !paths.some((path, i) => i > 0 && nearPath(x, y, path, true, canopyRadius))) density = Math.max(density, parcelDensity);
  }
  return density;
}

// Integer noise is addressed by a global grid cell rather than the camera, tile or feature ID.
function noise(x: number, y: number, salt: number) {
  let hash = Math.imul(x, 0x85ebca6b) ^ Math.imul(y, 0xc2b2ae35) ^ salt;
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// A low-frequency geographic noise field. The two adjacent latitude bands have independent
// column counts and wrap at the date line. Tile IDs, the camera and polygon splits never set the phase.
function groveAtRow(latitude: number) {
  const size = 42, y = latitude * METRES_PER_DEGREE / size, row = Math.floor(y), fraction = smooth(y - row);
  const count = (band: number) => Math.round(360 * lonScale(band * size / METRES_PER_DEGREE) / size);
  const low = count(row), high = count(row + 1);
  const bandValue = (longitude: number, band: number, cols: number) => {
    const x = (longitude + 180) * cols / 360, col = Math.floor(x);
    return mix(noise(col % cols, band, 113), noise((col + 1) % cols, band, 113), smooth(x - col));
  };
  return (longitude: number) => mix(bandValue(longitude, row, low), bandValue(longitude, row + 1, high), fraction);
}

/** Plant once per global cell in the union of eligible polygons. Density differs between woods and open lawns. */
export function plantCanopies(input: GreeneryInput, buildings: readonly BuildingFeatureInput[]): Canopy[] {
  const district = input.view === "district", cell = district ? DISTRICT_CELL : CELL;
  const bins = new Map<number, Shape[]>();
  const binKey = (x: number, y: number) => (x + 10) * 32 + y + 10;
  const index = (shape: Shape) => {
    const b = shape.bounds, pad = shape.density ? 0 : Math.max(0, shape.halfWidth) + 7;
    const low = (v: number) => Math.floor(Math.max(-RADIUS, v - pad) / BIN);
    const high = (v: number) => Math.floor(Math.min(RADIUS, v + pad) / BIN);
    for (let x = low(b[0]); x <= high(b[2]); x++) for (let y = low(b[1]); y <= high(b[3]); y++) {
      const key = binKey(x, y), bucket = bins.get(key);
      if (bucket) bucket.push(shape);
      else if (shape.density > 0) bins.set(key, [shape]);
    }
  };
  let highestDensity = 0;
  for (const shape of input.shapes) if (shape.density > 0) {
    highestDensity = Math.max(highestDensity, shape.density);
    index(shape);
  }
  if (!highestDensity) return [];
  for (const shape of input.shapes) if (shape.density === 0) index(shape);
  let obstructionVertices = 0;
  for (const { geometry } of buildings) {
    for (const paths of geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) {
      if (district) {
        obstructionVertices += paths.reduce((count, path) => count + path.length, 0);
        if (obstructionVertices > 100_000) return [];
      }
      const building = projectedShape(paths, input, 0, -1);
      if (district && building === null) return [];
      if (building) index(building);
    }
  }
  const candidates: { tree: Canopy; rank: number; groveRank: number }[] = [];
  const centerY = input.latitude * METRES_PER_DEGREE, east = lonScale(input.latitude);
  for (let row = Math.floor((centerY - RADIUS) / cell); row <= Math.floor((centerY + RADIUS) / cell); row++) {
    const rowLat = (row + 0.5) * cell / METRES_PER_DEGREE;
    const groveValue = district ? groveAtRow(rowLat) : undefined;
    const cols = Math.round(360 * lonScale(rowLat) / cell);
    const min = Math.floor((input.longitude + 180 - RADIUS / east) * cols / 360);
    const max = Math.floor((input.longitude + 180 + RADIUS / east) * cols / 360);
    for (let i = min; i <= max; i++) {
      const col = (i % cols + cols) % cols;
      const latitude = (row + 0.2 + 0.6 * noise(col, row, 11)) * cell / METRES_PER_DEGREE;
      const longitude = (col + 0.2 + 0.6 * noise(col, row, 23)) * 360 / cols - 180;
      const x = wrap(longitude - input.longitude) * east, y = (latitude - input.latitude) * METRES_PER_DEGREE;
      if (x * x + y * y > RADIUS * RADIUS) continue;
      const shapes = bins.get(binKey(Math.floor(x / BIN), Math.floor(y / BIN)));
      if (!shapes) continue;
      const grove = groveValue?.(longitude) ?? 0;
      const weight = district ? 0.28 + 1.9 * smooth(grove) : 1;
      const chance = noise(col, row, 41) / weight;
      if (chance >= highestDensity) continue;
      const variation = noise(col, row, 37);
      const scale = district ? 0.73 + 0.51 * variation + 0.41 * grove : 0.62 + 0.88 * variation;
      if (chance >= densityAt(x, y, shapes, CROWN_RADIUS * scale, chance)) continue;
      const rank = noise(col, row, 71);
      candidates.push({ tree: { longitude, latitude, scale, angle: noise(col, row, 53) * 2 * Math.PI }, rank, groveRank: 0.7 * (1 - grove) + 0.3 * rank });
    }
  }
  candidates.sort((a, b) => a.rank - b.rank);
  if (!district) return candidates.slice(0, MAX_TREES).map(candidate => candidate.tree);
  if (candidates.length <= MAX_DISTRICT_TREES) return candidates.map(candidate => candidate.tree);
  // Retain some isolated parcels even when a woodland fills the budget. Most of the remaining
  // crowns stay in coherent stands instead of being uniformly thinned into single distant dots.
  const scattered = Math.floor(MAX_DISTRICT_TREES * 0.22);
  const groves = candidates.slice(scattered).sort((a, b) => a.groveRank - b.groveRank);
  return [...candidates.slice(0, scattered), ...groves.slice(0, MAX_DISTRICT_TREES - scattered)].map(candidate => candidate.tree);
}
