import type { ExpressionSpecification, Map } from "maplibre-gl";

export const ZOOM_PRESET_SPECS = [
  { key: "overview", label: "全景", domesticZoom: 3.2, globalZoom: 1.75, pitch: 0 },
  { key: "city", label: "城市", domesticZoom: 11.8, globalZoom: 11.8, pitch: 24 },
  { key: "street", label: "街道", domesticZoom: 15.2, globalZoom: 15.2, pitch: 38 },
  { key: "building", label: "楼宇", domesticZoom: 17.2, globalZoom: 17.2, pitch: 44 },
] as const;

export function resolveZoomTelemetry(zoom: number, minZoom: number, maxZoom: number, flat = false) {
  const tier = zoom >= 16 ? "楼宇" : zoom >= 14.2 ? "街道" : zoom >= 12 ? "街区" : zoom >= 8 ? "城市" : zoom >= 4 ? "省域" : "全球";
  const hint = zoom >= 16
    ? (flat ? "建筑轮廓与门牌" : "3D 建筑与门牌")
    : zoom >= 14.2
      ? "街巷路名与门店"
      : zoom >= 12
        ? "地铁站点与校区"
        : zoom >= 8
          ? "城区干道与水域"
          : zoom >= 4
            ? "省市廓线与枢纽"
            : "全球航路与国界";
  const clamped = Math.max(minZoom, Math.min(maxZoom, Number(zoom.toFixed(1))));
  const progress = Math.max(0, Math.min(100, ((clamped - minZoom) / Math.max(0.1, maxZoom - minZoom)) * 100));
  const presetIndex = zoom < 8 ? 0 : zoom < 14.2 ? 1 : zoom < 16 ? 2 : 3;
  return { tier, hint, clamped, progress, presetIndex };
}

export type MapLayerMode = "satellite" | "street" | "dark";

export const SATELLITE_IMAGERY_TILES = ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"];
// Mapzen/AWS Terrarium uses standard XYZ ({z}/{x}/{y}), unlike Esri ArcGIS ({z}/{y}/{x}).
export const TERRAIN_DEM_TILES = ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"];

export function buildPoiColorExpr(daylight: boolean): ExpressionSpecification {
  return [
    "match",
    ["get", "class"],
    ["park", "garden", "campsite"], daylight ? "#15803d" : "#6ee7b7",
    ["hospital", "doctors"], daylight ? "#be123c" : "#fda4af",
    ["college", "university", "school", "library", "museum"], daylight ? "#1d4ed8" : "#93c5fd",
    ["cafe", "restaurant", "fast_food", "bakery"], daylight ? "#b45309" : "#fcd34d",
    ["shop", "mall", "commercial", "lodging"], daylight ? "#334155" : "#f1f5f9",
    daylight ? "#334155" : "#e2e8f0",
  ] as unknown as ExpressionSpecification;
}

export const BUILDING_HEIGHT_EXPR = [
  "to-number", ["coalesce", ["get", "render_height"], ["get", "height"], 0], 0,
] as unknown as ExpressionSpecification;

export function buildBuildingColorExpr(mode: MapLayerMode): ExpressionSpecification {
  if (mode === "street") {
    return [
      "interpolate", ["linear"], BUILDING_HEIGHT_EXPR,
      0, "#e6e2da",
      10, "#d8dee6",
      28, "#bccbe0",
      65, "#94b0d0",
      140, "#6d92bd",
    ] as unknown as ExpressionSpecification;
  }
  if (mode === "satellite") {
    return [
      "interpolate", ["linear"], BUILDING_HEIGHT_EXPR,
      0, "#cbd5e1",
      24, "#93c5fd",
      80, "#60a5fa",
    ] as unknown as ExpressionSpecification;
  }
  return [
    "interpolate", ["linear"], BUILDING_HEIGHT_EXPR,
    0, "#1d3550",
    12, "#2b5278",
    30, "#3d72a4",
    68, "#5698cf",
    145, "#7ec8f5",
  ] as unknown as ExpressionSpecification;
}

export function buildBuildingEdgePaint(mode: MapLayerMode) {
  if (mode === "street") return { color: "#7c90a6", opacity: 0.48 };
  if (mode === "satellite") return { color: "#e0f2fe", opacity: 0.58 };
  return { color: "#7cc4f2", opacity: 0.52 };
}

export function buildStreetBackgroundPaint(mode: MapLayerMode, globe = false, streetscape = false): unknown {
  const pavement = streetscape ? [12.5, "#f3f1ec", 15, "#b6b4a9"] : [];
  if (mode === "street" && globe) return ["interpolate", ["linear"], ["zoom"], 3.5, "#102b47", 5.8, "#bedbe6", 7.8, "#f3f1ec", ...pavement];
  if (mode === "street") return ["interpolate", ["linear"], ["zoom"], 6.4, "#bedbe6", 7.8, "#f3f1ec", ...pavement];
  if (mode === "satellite") return "#030914";
  return ["interpolate", ["linear"], ["zoom"], 6.4, "#050d17", 7.8, "#0b141f"];
}

export function buildCivicLanduseColorExpr(daylight: boolean): ExpressionSpecification {
  return [
    "match",
    ["get", "class"],
    "hospital", daylight ? "#fce4ec" : "rgba(244,63,94,0.14)",
    ["school", "university", "college"], daylight ? "#e5ebfb" : "rgba(99,102,241,0.14)",
    ["commercial", "retail"], daylight ? "#f3ede2" : "rgba(56,189,248,0.09)",
    "industrial", daylight ? "#e1e5eb" : "rgba(71,85,105,0.19)",
    "parking", daylight ? "#e6e8ec" : "rgba(100,116,139,0.16)",
    ["recreation_ground", "pitch", "stadium", "cemetery"], daylight ? "#d6e9c6" : "rgba(16,185,129,0.16)",
    daylight ? "#dcebd0" : "rgba(16,185,129,0.15)",
  ] as unknown as ExpressionSpecification;
}

export function applyCameraLightAndSky(ownedMap: Map, mode: MapLayerMode, scopeMode: "global" | "domestic") {
  const street = mode === "street";
  const showSat = mode === "satellite";
  ownedMap.setLight?.(
    street
      ? { anchor: "viewport", color: "#fffaf0", intensity: 0.76, position: [1.42, 218, 54] }
      : showSat
        ? { anchor: "viewport", color: "#f0f9ff", intensity: 0.76, position: [1.4, 210, 50] }
        : { anchor: "viewport", color: "#dbeafe", intensity: 0.86, position: [1.45, 208, 54] },
  );
  const atmosphereExpr = (globalPeak: number, cityLevel: number) =>
    (scopeMode === "global"
      ? ["interpolate", ["linear"], ["zoom"], 3.5, globalPeak, 6.2, cityLevel]
      : cityLevel) as unknown as number;
  // Keep flat-plane ground & horizon fog at 0 while the 3D Globe curvature is active (`z <= 4.8`)
  // so MapLibre's Mercator fog plane never slices a bright ring across the upper hemisphere.
  const fogGroundExpr = (cityFog: number) =>
    (scopeMode === "global"
      ? ["interpolate", ["linear"], ["zoom"], 4.8, 0, 7.0, cityFog]
      : cityFog) as unknown as number;
  const horizonFogExpr = (cityHorizon: number) =>
    (scopeMode === "global"
      ? ["interpolate", ["linear"], ["zoom"], 4.8, 0, 7.0, cityHorizon]
      : cityHorizon) as unknown as number;
  ownedMap.setSky?.(
    street
      ? {
          "sky-color": scopeMode === "global" ? "#0a1c32" : "#b8d9f8",
          "horizon-color": "#93c5fd",
          "fog-color": "#f3f1ec",
          "fog-ground-blend": fogGroundExpr(0.32),
          "horizon-fog-blend": horizonFogExpr(0.46),
          "sky-horizon-blend": 0.52,
          "atmosphere-blend": atmosphereExpr(0.14, 0.16),
        }
      : showSat
        ? {
            "sky-color": "#020611",
            "horizon-color": "#1e5688",
            "fog-color": "#06101d",
            "fog-ground-blend": fogGroundExpr(0.34),
            "horizon-fog-blend": horizonFogExpr(0.54),
            "sky-horizon-blend": 0.48,
            "atmosphere-blend": atmosphereExpr(0.88, 0.26),
          }
        : {
            "sky-color": "#040a14",
            "horizon-color": "#1b4368",
            "fog-color": "#0a131f",
            "fog-ground-blend": fogGroundExpr(0.38),
            "horizon-fog-blend": horizonFogExpr(0.56),
            "sky-horizon-blend": 0.50,
            "atmosphere-blend": atmosphereExpr(0.86, 0.22),
          },
  );
}

export const STREET_FILL_COLORS: Record<string, string> = {
  water: "#7fc1ec",
  park: "#c6e5b5",
  landuse_park: "#c6e5b5",
  landcover_wood: "#b8dca6",
  landuse_residential: "#eae6dc",
  "aeroway-area": "#dfe3e8",
};

export const WATERWAY_WIDTH_EXPR = ["interpolate", ["linear"], ["zoom"], 8, 0.9, 12, 1.9, 15, 3.4, 18, 6.4] as unknown as ExpressionSpecification;
export const MINOR_ROAD_CASING_WIDTH_EXPR = ["interpolate", ["exponential", 1.55], ["zoom"], 12.2, 2.2, 14, 4.2, 17, 10.5, 20, 23] as unknown as ExpressionSpecification;

export const SATELLITE_ROAD_PAINTS: Record<string, Record<string, unknown>> = {
  highway_motorway_inner: { "line-color": "#fbbf24", "line-opacity": 0.92 },
  highway_motorway_subtle: { "line-color": "#fbbf24", "line-opacity": 0.78 },
  highway_motorway_casing: { "line-color": "rgba(4,9,16,0.82)" },
  highway_major_inner: { "line-color": "#fde68a", "line-opacity": 0.86 },
  highway_major_subtle: { "line-color": "#fde68a", "line-opacity": 0.68 },
  highway_major_casing: { "line-color": "rgba(4,9,16,0.76)" },
  highway_minor: { "line-color": "rgba(255,255,255,0.68)", "line-opacity": 0.94 },
  highway_path: { "line-color": "rgba(241,245,249,0.52)", "line-opacity": 0.88 },
  railway: { "line-color": "#38bdf8", "line-opacity": 0.76 },
  railway_dashline: { "line-color": "#e0f2fe", "line-opacity": 0.62 },
  railway_transit: { "line-color": "#22d3ee", "line-opacity": 0.82 },
  waterway: { "line-color": "#38bdf8", "line-opacity": 0.45, "line-width": WATERWAY_WIDTH_EXPR },
};

export const STREET_ROAD_PAINTS: Record<string, Record<string, unknown>> = {
  highway_motorway_inner: { "line-color": "#fbbf24", "line-opacity": 1 },
  highway_motorway_subtle: { "line-color": "#fcd34d", "line-opacity": 0.92 },
  highway_motorway_casing: { "line-color": "#b45309" },
  highway_major_inner: { "line-color": "#ffffff", "line-opacity": 1 },
  highway_major_subtle: { "line-color": "#f8fafc", "line-opacity": 0.94 },
  highway_major_casing: { "line-color": "#94a3b8" },
  highway_minor: { "line-color": "#ffffff", "line-opacity": 1 },
  highway_path: { "line-color": "#cbd5e1", "line-opacity": 0.96 },
  railway: { "line-color": "#475569", "line-opacity": 0.84 },
  railway_dashline: { "line-color": "#f8fafc", "line-opacity": 0.86 },
  railway_transit: { "line-color": "#0284c7", "line-opacity": 0.78 },
  waterway: { "line-color": "#6cb6e8", "line-opacity": 0.95, "line-width": WATERWAY_WIDTH_EXPR },
};
