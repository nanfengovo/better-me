import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";
import { isValidLngLat } from "../user-location";
import type { AtlasPrototypeProps, BoundaryFeature } from "../types";
import { WATERWAY_WIDTH_EXPR } from "../maplibre-styles";

export const MAP_HIT_RADIUS_PX = 28;

export function featureBounds(feature: BoundaryFeature): [number, number, number, number] {
  const positions = feature.geometry.type === "Polygon" ? feature.geometry.coordinates.flat() : feature.geometry.coordinates.flat(2);
  const longitudes = [...new Set(positions.map((point) => (point[0] + 360) % 360))].sort((a, b) => a - b);
  let start = 0;
  let largestGap = -1;
  longitudes.forEach((longitude, index) => {
    const gap = (longitudes[(index + 1) % longitudes.length]! + (index === longitudes.length - 1 ? 360 : 0)) - longitude;
    if (gap > largestGap) {
      largestGap = gap;
      start = (index + 1) % longitudes.length;
    }
  });
  const west = longitudes[start]!;
  const east = west + 360 - largestGap;
  return [
    west > 180 ? west - 360 : west,
    Math.min(...positions.map((point) => point[1])),
    east > 180 && west > 180 ? east - 360 : east,
    Math.max(...positions.map((point) => point[1])),
  ];
}

/** Globe diameter at zoom z is 512·2^z / π. Fit the disk to the stage so the overview is a globe, not an empty ocean crop. */
export function globeFillZoom(width: number, height: number) {
  const safeW = width > 40 ? width : 480;
  const safeH = height > 40 ? height : 420;
  const diameter = Math.min(safeW, safeH) * 0.98;
  const zoom = Math.log2((diameter * Math.PI) / 512);
  return Math.max(1.2, Math.min(1.9, zoom));
}

export function wideGlobeBounds(target: [number, number, number, number]) {
  return Math.abs(target[2] - target[0]) > 50 || Math.abs(target[3] - target[1]) > 35;
}

/** Normalize OpenMapTiles multilingual fields and strip concatenated semicolon/slash duplicates (e.g. "菲律賓;菲律賓"). */
export function bilingualTextField(inline = false): ExpressionSpecification {
  const nonLatinRaw: unknown = ["coalesce", ["get", "name:nonlatin"], ""];
  const latinName: unknown = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"], ""];
  const zhName: unknown = [
    "case",
    ["all", ["has", "name:zh-Hans"], ["!=", ["get", "name:zh-Hans"], ""]], ["get", "name:zh-Hans"],
    ["all", ["has", "name:zh"], ["!=", ["get", "name:zh"], ""]], ["get", "name:zh"],
    "",
  ];
  const hasCleanNonLatin: unknown = [
    "all",
    ["!=", nonLatinRaw, ""],
    ["!", ["in", ";", nonLatinRaw]],
    ["!", ["in", "/", nonLatinRaw]],
  ];
  const hasCleanLatin: unknown = [
    "all",
    ["!=", latinName, ""],
    ["!", ["in", ";", latinName]],
  ];
  const primary: unknown = [
    "case",
    ["!=", zhName, ""], zhName,
    hasCleanNonLatin, nonLatinRaw,
    latinName,
  ];
  if (!inline) return primary as unknown as ExpressionSpecification;
  return [
    "case",
    ["all", ["!=", primary, ""], hasCleanLatin, ["!=", primary, latinName]],
    ["concat", primary, " ", latinName],
    primary,
  ] as unknown as ExpressionSpecification;
}

export const DARK_BASEMAP_PAINT: Record<string, Record<string, unknown>> = {
  water: { "fill-color": "#0a2f4f" },
  waterway: { "line-color": "#1d6fa3", "line-width": WATERWAY_WIDTH_EXPR },
  landuse_park: { "fill-color": "#0e332a", "fill-opacity": 0.82 },
  landcover_wood: { "fill-color": "#0f2e24", "fill-opacity": 0.72 },
  landuse_residential: { "fill-color": "#122030", "fill-opacity": 0.66 },
  building: { "fill-color": "#152538", "fill-outline-color": "#2b4b6e", "fill-opacity": 0.92 },
  "aeroway-area": { "fill-color": "#152436" },
  "aeroway-runway": { "line-color": "#4b7499", "line-opacity": 0.9 },
  highway_path: { "line-color": "#335678", "line-opacity": 0.92, "line-width": ["interpolate", ["exponential", 1.2], ["zoom"], 13, 1.25, 16, 2.4, 20, 6.5] },
  highway_minor: { "line-color": "#2c4b6b", "line-opacity": 0.98 },
  highway_major_subtle: { "line-color": "#34597d" },
  highway_major_casing: { "line-color": "#050b12" },
  highway_major_inner: { "line-color": "#3e6c96" },
  highway_motorway_subtle: { "line-color": "#3f75a6" },
  highway_motorway_casing: { "line-color": "#07101b" },
  highway_motorway_inner: { "line-color": "#4f92c9" },
  railway: { "line-color": "#38bdf8", "line-opacity": 0.65 },
  railway_dashline: { "line-color": "#bae6fd", "line-opacity": 0.56 },
  railway_transit: { "line-color": "#22d3ee", "line-opacity": 0.74 },
  boundary_state: { "line-color": "#446c8f", "line-opacity": 0.85 },
  "boundary_country_z0-4": { "line-color": "#4e7fa8", "line-opacity": 0.9 },
  "boundary_country_z5-": { "line-color": "#4e7fa8", "line-opacity": 0.9 },
};

export function refineBasemapLayer(
  layer: LayerSpecification,
  minzoom: number,
  source: string | undefined,
  light: boolean,
): LayerSpecification {
  const sourceLayer = "source-layer" in layer ? layer["source-layer"] : undefined;
  const effectiveMinzoom = layer.type === "symbol" && (sourceLayer === "place" || sourceLayer === "water_name")
    ? (layer.minzoom ?? 0)
    : layer.id === "railway_transit" || layer.id === "railway_transit_dashline"
      ? Math.min(layer.minzoom ?? 16, 12)
      : minzoom;
  const effectiveMaxzoom = layer.id === "landuse_residential"
    ? 24
    : layer.id === "place_suburb"
      ? Math.max(layer.maxzoom ?? 15, 17.5)
      : layer.id === "place_town"
        ? Math.max(layer.maxzoom ?? 15, 16.8)
        : layer.id === "place_village" || layer.id === "place_other"
          ? Math.max(layer.maxzoom ?? 14, 16.5)
          : layer.maxzoom;
  const base = {
    ...layer,
    id: `basemap:${layer.id}`,
    minzoom: effectiveMinzoom,
    ...(effectiveMaxzoom !== undefined ? { maxzoom: effectiveMaxzoom } : {}),
    ...(source ? { source } : {}),
  } as LayerSpecification;

  if (layer.type === "symbol" && sourceLayer === "transportation_name") {
    const isMotorway = layer.id.includes("motorway") || layer.id.includes("shield");
    return {
      ...base,
      layout: {
        ...layer.layout,
        "text-field": isMotorway ? layer.layout?.["text-field"] : bilingualTextField(true),
        "text-transform": "none",
        "symbol-spacing": 240,
        "text-max-angle": 42,
        "text-padding": 3,
        ...(isMotorway
          ? { "text-size": ["interpolate", ["linear"], ["zoom"], 10, 11, 16, 13] }
          : { "text-size": ["interpolate", ["linear"], ["zoom"], 12.2, 11, 15.5, 13, 18.5, 14.5] }),
      },
      paint: {
        ...layer.paint,
        ...(light
          ? { "text-color": isMotorway ? "#92400e" : "#0f172a" }
          : { "text-color": isMotorway ? "#fde68a" : "#e2eef8" }),
        "text-halo-color": light ? "rgba(255,255,255,0.96)" : "rgba(6,14,22,0.96)",
        "text-halo-width": 2.0,
        "text-halo-blur": 0,
      },
    } as LayerSpecification;
  }

  if (layer.type === "symbol" && (sourceLayer === "place" || sourceLayer === "water_name")) {
    const rawIcon = layer.layout && "icon-image" in layer.layout ? layer.layout["icon-image"] : undefined;
    const fixedIcon = Array.isArray(rawIcon)
      ? rawIcon.map((item) => (item === "circle-11" ? "circle_11" : item))
      : rawIcon === "circle-11" ? "circle_11" : rawIcon;
    const darkTextColor = sourceLayer === "water_name"
      ? "#67e8f9"
      : layer.id === "place_country_major" || layer.id === "place_city_large"
        ? "#f8fafc"
        : layer.id === "place_state"
          ? "#7dd3fc"
          : layer.id === "place_city" || layer.id === "place_country_minor"
            ? "#f1f5f9"
            : layer.id === "place_suburb"
              ? "#bae6fd"
              : "#e2e8f0";
    const lightTextColor = sourceLayer === "water_name"
      ? "#0369a1"
      : layer.id === "place_suburb" || layer.id === "place_town"
        ? "#1e293b"
        : undefined;
    const placeTextSize = layer.id === "place_suburb"
      ? ["interpolate", ["linear"], ["zoom"], 10, 11, 14, 13, 17, 14]
      : layer.id === "place_town" || layer.id === "place_village"
        ? ["interpolate", ["linear"], ["zoom"], 9, 10.5, 13, 12, 16, 13]
        : sourceLayer === "water_name"
          ? ["interpolate", ["linear"], ["zoom"], 9, 11.5, 15, 13.5]
          : undefined;
    return {
      ...base,
      layout: {
        ...layer.layout,
        ...(fixedIcon !== undefined ? { "icon-image": fixedIcon } : {}),
        "text-field": bilingualTextField(sourceLayer === "water_name"),
        "text-transform": "none",
        ...(placeTextSize ? { "text-size": placeTextSize } : {}),
      },
      paint: {
        ...layer.paint,
        ...(light ? (lightTextColor ? { "text-color": lightTextColor } : {}) : { "text-color": darkTextColor }),
        "text-halo-color": light ? "rgba(255,255,255,0.96)" : "rgba(6,14,22,0.95)",
        "text-halo-width": 1.9,
        "text-halo-blur": 0,
      },
    } as LayerSpecification;
  }

  if (layer.type === "raster" && layer.id.includes("ne2")) {
    return {
      ...base,
      paint: {
        ...(layer.paint ?? {}),
        "raster-opacity": light
          ? ["interpolate", ["linear"], ["zoom"], 0, 0.54, 4.2, 0.40, 6, 0]
          : ["interpolate", ["linear"], ["zoom"], 0, 0.34, 4.5, 0.22, 6, 0],
        "raster-brightness-max": light ? 0.84 : 0.34,
        "raster-contrast": light ? 0.14 : 0.20,
        "raster-saturation": light ? 0.06 : -0.35,
      },
    } as LayerSpecification;
  }

  if (light && layer.type === "line" && layer.id === "waterway") {
    return {
      ...base,
      paint: { ...(layer.paint ?? {}), "line-color": "#6cb6e8", "line-width": WATERWAY_WIDTH_EXPR },
    } as LayerSpecification;
  }

  const darkOverride = !light ? DARK_BASEMAP_PAINT[layer.id] : undefined;
  if (darkOverride) {
    const nextPaint: Record<string, unknown> = { ...(layer.paint ?? {}), ...darkOverride };
    if (layer.id === "landcover_wood") delete nextPaint["fill-pattern"];
    return { ...base, paint: nextPaint } as LayerSpecification;
  }
  if (layer.id === "landcover_wood" && layer.paint && "fill-pattern" in layer.paint) {
    const nextPaint: Record<string, unknown> = { ...layer.paint };
    delete nextPaint["fill-pattern"];
    return { ...base, paint: nextPaint } as LayerSpecification;
  }
  return base;
}

export const EMPTY_CITY_REFERENCES_GEOJSON = {
  type: "FeatureCollection" as const,
  features: [] as Array<{
    type: "Feature";
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: {
      cityId: string;
      label: string;
      countText: string;
      radius: number;
      jobCount: number;
    };
  }>,
};

export function buildCityReferencesGeoJson(cityReferences: readonly NonNullable<AtlasPrototypeProps["cityReferences"]>[number][]) {
  if (!cityReferences.length) return EMPTY_CITY_REFERENCES_GEOJSON;
  return {
    type: "FeatureCollection" as const,
    features: cityReferences
      .filter((city) => isValidLngLat(city.longitude, city.latitude) && city.jobCount > 0)
      .slice()
      .sort((a, b) => b.jobCount - a.jobCount || a.id.localeCompare(b.id))
      .map((city) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [city.longitude, city.latitude] as [number, number] },
        properties: {
          cityId: city.id,
          label: `${city.label} · 城市参考`,
          countText: String(city.jobCount),
          radius: Math.min(32, 14 + Math.sqrt(city.jobCount) * 1.4),
          jobCount: city.jobCount,
          sortKey: -city.jobCount,
        },
      })),
  };
}

export function smoothZoomEase(t: number): number {
  return 1 - Math.pow(1 - t, 3.1);
}
