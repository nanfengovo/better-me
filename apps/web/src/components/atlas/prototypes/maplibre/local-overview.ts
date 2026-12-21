import type { GeoJSONSource, LayerSpecification, Map as MapLibre } from "maplibre-gl";
import { CHINA_BOUNDS, loadBoundary, type BoundaryCollection } from "../types";
import { normalizeBoundaryGeometry, type GeoJsonFeature, type GeoJsonFeatureCollection } from "../../boundary-geometry-normalization";

/** A graticule and bundled administrative ranges, never a substitute for roads or a geocoder.
 * The extents only control which local files are needed, not region membership. */
const areas = [
  { bounds: [120.7, 30.5, 122.3, 32], load: () => import("../../geo/shanghai-districts.geojson?url") },
  { bounds: [115.3, 39.3, 117.6, 41.1], load: () => import("../../geo/beijing-districts.geojson?url") },
  { bounds: [116.1, 30.6, 122.1, 35.3], load: () => import("../../geo/jiangsu-cities.geojson?url") },
  { bounds: [118, 27, 123.1, 31.3], load: () => import("../../geo/zhejiang-cities.geojson?url") },
  { bounds: [109.5, 20, 117.4, 25.6], load: () => import("../../geo/guangdong-cities.geojson?url") },
] as const;
type Area = typeof areas[number];
type Bounds = [number, number, number, number];

const cache = new Map<Area, Promise<GeoJsonFeature[]>>();
async function loadArea(area: Area) {
  const asset = await area.load();
  const response = await fetch(asset.default);
  if (!response.ok) throw Error("Local map range unavailable");
  const raw: GeoJsonFeatureCollection = await response.json();
  const { geoJson } = normalizeBoundaryGeometry({ geoJson: raw, coordinateSystem: "GCJ-02" });
  return geoJson.features.flatMap(({ geometry, properties }) => {
    const position = properties?.centroid ?? properties?.center;
    const features: GeoJsonFeature[] = [{ type: "Feature", geometry, properties: { kind: "area", name: properties?.name } }];
    if (Array.isArray(position) && properties?.name) {
      features.push({ type: "Feature", geometry: { type: "Point", coordinates: position }, properties: { kind: "name", label: properties.name } });
    }
    return features;
  });
}

export type BasemapStatus = "" | "failed" | "partial" | "loading" | "offline";
export const LOCAL_REGIONS = "local-regions";
export const LOCAL_OVERVIEW = "local-overview";
export const EMPTY_OVERVIEW = { type: "FeatureCollection" as const, features: [] };
export function localOverviewLayers(light: boolean): LayerSpecification[] {
  const common = { source: LOCAL_REGIONS, minzoom: 5 };
  const ink = light ? "#235975" : "#88cee4";
  return [
    { source: LOCAL_OVERVIEW, minzoom: 6, id: "local-grid", type: "line", filter: ["==", ["get", "kind"], "grid"],
      paint: { "line-color": ink, "line-dasharray": [2, 4], "line-opacity": 0.19, "line-width": 1 } },
    { source: LOCAL_OVERVIEW, minzoom: 8, id: "local-grid-coordinates", type: "symbol",
      filter: ["==", ["get", "major"], true],
      layout: { "symbol-placement": "line", "symbol-spacing": 420, "text-field": ["get", "label"],
        "text-font": ["Noto Sans Regular"], "text-size": 10, "text-padding": 16, "text-rotation-alignment": "viewport",
        "text-pitch-alignment": "viewport", "text-offset": [0, -0.9] },
      paint: { "text-color": ink, "text-opacity": 0.65, "text-halo-width": 1, "text-halo-color": light ? "#f5fafb" : "#0a202e" } },
    { ...common, id: "local-area", type: "fill", filter: ["==", ["get", "kind"], "area"], maxzoom: 12.5,
      paint: { "fill-color": light ? "#6399ae" : "#277d91", "fill-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0.05, 8, light ? 0.12 : 0.23, 11.2, 0.08, 12.5, 0] } },
    { ...common, id: "local-border", type: "line", filter: ["==", ["get", "kind"], "area"], maxzoom: 12.5,
      paint: { "line-color": ink, "line-width": 1, "line-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0.28, 8, 0.52, 11.5, 0.36, 12.5, 0] } },
    { ...common, id: "local-name", type: "symbol", filter: ["==", ["get", "kind"], "name"], maxzoom: 12.5,
      layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-padding": 8 },
      paint: { "text-color": light ? "#41657a" : "#c0dce9", "text-halo-width": 2, "text-halo-color": light ? "#f5fafb" : "#0a202e" } },
  ];
}

export function graticule([west, south, east, north]: Bounds) {
  const span = Math.max(east - west, north - south);
  if (!Number.isFinite(span) || span < 1e-8 || span >= 180) return [];
  const unit = 10 ** Math.floor(Math.log10(span / 10));
  const step = unit * (span / unit < 20 ? 1 : span / unit < 50 ? 2 : 5);
  const lines: GeoJsonFeature[] = [];
  const digits = Math.max(0, -Math.floor(Math.log10(unit)));
  const line = (index: number, longitude: boolean) => {
    const value = index * step;
    const axis = longitude ? wrap(value) : value;
    const label = Math.abs(axis).toFixed(digits) + "°" + (longitude ? (axis < 0 ? "W" : "E") : (axis < 0 ? "S" : "N"));
    const coordinates = longitude ? [[value, south], [value, north]] : [[west, value], [east, value]];
    lines.push({ type: "Feature", properties: { kind: "grid", major: index % 2 === 0, label }, geometry: { type: "LineString", coordinates } });
  };
  for (let x = Math.ceil(west / step); x <= Math.floor(east / step); x++) line(x, true);
  for (let y = Math.ceil(south / step); y <= Math.floor(north / step); y++) line(y, false);
  return lines;
}

/** Quantize the coverage, not the visible camera, so short pans can keep the
 * previous grid. Keep room for movement in every direction. */
export function bufferedGrid(view: Bounds) {
  const [w, s, e, n] = view;
  const span = Math.max(e - w, n - s);
  if (!view.every(Number.isFinite) || span < 1e-8 || span >= 90 || e <= w || n <= s) return;
  const step = 2 ** Math.floor(Math.log2(span / 2));
  const x = Math.round((w + e) / 2 / step) * step;
  const y = Math.round((s + n) / 2 / step) * step;
  const pad = step * 3;
  const bounds: Bounds = [x - pad, Math.max(-85.05113, y - pad), x + pad, Math.min(85.05113, y + pad)];
  return { bounds, key: bounds.join("/") };
}

function inRing(ring: number[][], x: number, y: number) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a[1]! > y) !== (b[1]! > y) && x < (b[0]! - a[0]!) * (y - a[1]!) / (b[1]! - a[1]!) + a[0]!) inside = !inside;
  }
  return inside;
}

function wrap(lng: number) {
  return lng - 360 * Math.floor((lng + 180) / 360);
}

// A north-up locator for the land area under the screen center. The outline
// stays in a 48-unit viewBox and is reused as the user pans within that area.
export type OverviewLocator = { name: string; outline: string; x: number; y: number };
type Polygon = number[][][];
const outlines = new WeakMap<Polygon, ReturnType<typeof makeOutline>>();
function makeOutline(polygon: Polygon) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of polygon[0]!) {
    w = Math.min(w, x!); e = Math.max(e, x!);
    s = Math.min(s, y!); n = Math.max(n, y!);
  }
  const cos = Math.cos((s + n) * Math.PI / 360);
  const scale = 40 / Math.max(1e-9, (e - w) * cos, n - s);
  const px = (x: number) => Math.round(24 + (x - (w + e) / 2) * cos * scale);
  const py = (y: number) => Math.round(24 - (y - (s + n) / 2) * scale);
  let outline: string | undefined;
  return (x: number, y: number) => {
    if (x < w || x > e || y < s || y > n || !inRing(polygon[0]!, x, y)) return;
    if (polygon.some((ring, i) => i > 0 && inRing(ring, x, y))) return;
    outline ??= polygon.map(ring => {
      const points = ring.map(([a, b]) => px(a!) + "," + py(b!)).filter((p, i, all) => !i || p !== all[i - 1]);
      return points.length > 2 ? "M" + points.join("L") + "Z" : "";
    }).join("");
    return { x: px(x), y: py(y), outline };
  };
}

/** Context only. Never used to assign jobs or resolve addresses. */
export function locateOverview(features: GeoJsonFeature[], lng: number, lat: number): OverviewLocator | undefined {
  const x = wrap(lng);
  for (const { geometry, properties } of features) {
    if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") continue;
    const polygons: Polygon[] = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const polygon of polygons) {
      if (!polygon[0]?.length) continue;
      let locate = outlines.get(polygon);
      if (!locate) { locate = makeOutline(polygon); outlines.set(polygon, locate); }
      const result = locate(x, lat);
      if (result) return { ...result, name: String(properties?.nameZh || properties?.name || "") };
    }
  }
}

function provinces(collection: BoundaryCollection) {
  return collection.features.flatMap(({ geometry, properties }) => {
    const name = properties.nameZh || properties.name;
    const features: GeoJsonFeature[] = [{ type: "Feature", geometry, properties: { kind: "area", name } }];
    if (properties.labelPoint) features.push({
      type: "Feature", geometry: { type: "Point", coordinates: properties.labelPoint }, properties: { kind: "name", label: name },
    });
    return features;
  });
}

export function createLocalOverview(map: MapLibre, signal: AbortSignal, boundary: BoundaryCollection,
  showCenter: (label: string, locator?: OverviewLocator) => void) {
  let gridKey = "", regionKey = "";
  let local: GeoJsonFeature[] = [];
  let provinceData: Promise<GeoJsonFeature[]> | undefined;
  const describe = () => {
    const c = map.getCenter();
    const place = locateOverview(local, c.lng, c.lat) ?? locateOverview(boundary.features, c.lng, c.lat);
    const digits = map.getZoom() >= 13 ? 3 : 2;
    const longitude = wrap(c.lng);
    const position = `${Math.abs(c.lat).toFixed(digits)}°${c.lat >= 0 ? "N" : "S"} · ${Math.abs(longitude).toFixed(digits)}°${longitude >= 0 ? "E" : "W"}`;
    showCenter(place?.name ? `中心附近 · ${place.name} · ${position}` : `视野中心 · ${position}`, map.getZoom() >= 8 ? place : undefined);
  };
  return (visible: boolean) => {
    if (signal.aborted) return;
    const zoom = map.getZoom();
    const grid = map.getSource(LOCAL_OVERVIEW) as GeoJSONSource | undefined;
    const regions = map.getSource(LOCAL_REGIONS) as GeoJSONSource | undefined;
    if (!visible || zoom < 5) {
      if (gridKey) grid?.setData(EMPTY_OVERVIEW);
      if (regionKey) regions?.setData(EMPTY_OVERVIEW);
      if (regionKey) showCenter("");
      gridKey = regionKey = "";
      local = [];
      return;
    }

    const box = map.getBounds();
    const center = map.getCenter().lng;
    const shift = center - wrap(center);
    const viewport: Bounds = [box.getWest() - shift, box.getSouth(), box.getEast() - shift, box.getNorth()];
    const coverage = zoom >= 6 ? bufferedGrid(viewport) : undefined;
    if ((coverage?.key ?? "") !== gridKey) {
      gridKey = coverage?.key ?? "";
      const features = coverage ? graticule(coverage.bounds) : [];
      grid?.setData({ type: "FeatureCollection", features } as Parameters<GeoJSONSource["setData"]>[0]);
    }
    const intersects = ([west, south, east, north]: readonly number[]) =>
      east! >= viewport[0] && west! <= viewport[2] && north! >= viewport[1] && south! <= viewport[3];
    const matches = zoom >= 6.5 ? areas.filter(area => intersects(area.bounds)) : [];
    const china = intersects(CHINA_BOUNDS);
    const next = [china, ...matches.map(area => areas.indexOf(area))].join("/");
    if (next === regionKey) { describe(); return; }
    regionKey = next;
    local = [];
    describe();
    const layers = matches.map(area => {
      if (!cache.has(area)) cache.set(area, loadArea(area).catch(() => { cache.delete(area); return []; }));
      return cache.get(area)!;
    });
    if (china) {
      provinceData ??= loadBoundary("domestic", signal).then(provinces).catch(() => []);
      layers.push(provinceData);
    }
    void Promise.all(layers).then(ranges => {
      if (regionKey !== next || signal.aborted) return;
      local = ranges.flat();
      regions?.setData({ type: "FeatureCollection", features: local } as Parameters<GeoJSONSource["setData"]>[0]);
      describe();
    });
  };
}
