import type { FilterSpecification, GeoJSONSource, LayerSpecification, SourceSpecification, StyleSpecification } from "maplibre-gl";
import { attributionHtml, type AtlasBasemapConfig } from "../basemaps";
import {
  EMPTY_FEATURE_COLLECTION,
  buildCommuteHousingMapLibreLayers,
  buildCommuteRouteGeoJson,
  buildHousingCandidatesGeoJson,
  buildPersonalAnchorsGeoJson,
  buildSweetSpotsGeoJson,
} from "../commute-housing-layers";
import { atlasBucketData } from "../map-performance";
import {
  BUILDING_HEIGHT_EXPR,
  SATELLITE_IMAGERY_TILES,
  TERRAIN_DEM_TILES,
  buildBuildingColorExpr,
  buildBuildingEdgePaint,
  type MapLayerMode,
} from "../maplibre-styles";
import { loadBoundary, type AtlasPrototypeProps } from "../types";
import { EMPTY_NEARBY_COMPANIES_GEOJSON, EMPTY_USER_LOCATION_GEOJSON } from "../user-location";
import { buildCityReferencesGeoJson, refineBasemapLayer } from "./basemap-layer-refiner";
import { buildOpenMapTilesSupplements } from "./openmaptiles-supplements";

export interface CompileMapLibreStyleOptions {
  mode: "global" | "domestic";
  light: boolean;
  background: string;
  provider: AtlasBasemapConfig | null;
  supportsRealImagery: boolean;
  initialLayerMode: MapLayerMode;
  satelliteBlocked: boolean;
  terrainBlocked: boolean;
  maxDpr: number;
  currentProps: AtlasPrototypeProps;
  signal: AbortSignal;
  onWarnTiles: () => void;
}

export async function compileMapLibreStyleAndSources(options: CompileMapLibreStyleOptions) {
  const {
    mode,
    light,
    background,
    provider,
    supportsRealImagery,
    initialLayerMode,
    satelliteBlocked,
    terrainBlocked,
    maxDpr,
    currentProps,
    signal,
    onWarnTiles,
  } = options;

  const boundary = await loadBoundary(mode, signal);
  const initialBuckets = currentProps.buckets;
  const initialGeometry = currentProps.geometry;
  const initialBucketData = initialGeometry?.data ?? atlasBucketData(initialBuckets);
  const initialAdminBoundary = currentProps.adminBoundary?.geoJson ?? { type: "FeatureCollection", features: [] };
  const initialCommuteOverlay = currentProps.commuteOverlay;
  type GeoJsonData = Parameters<GeoJSONSource["setData"]>[0];

  const sources: Record<string, SourceSpecification> = {
    boundaries: { type: "geojson", data: boundary, maxzoom: 7, tolerance: 0.5 },
    buckets: { type: "geojson", data: initialBucketData, maxzoom: 15, tolerance: 0.5, buffer: 64, promoteId: "featureId" },
    "city-references": { type: "geojson", data: buildCityReferencesGeoJson(currentProps.cityReferences ?? []) as GeoJsonData, maxzoom: 11, tolerance: 0.5, buffer: 64 },
    "admin-highlight": { type: "geojson", data: initialAdminBoundary as GeoJsonData, maxzoom: 13, tolerance: 0.5, buffer: 64 },
    "user-location": { type: "geojson", data: EMPTY_USER_LOCATION_GEOJSON as GeoJsonData },
    "nearby-companies": { type: "geojson", data: EMPTY_NEARBY_COMPANIES_GEOJSON as GeoJsonData, tolerance: 0.5, buffer: 64 },
    "commute-isochrones": { type: "geojson", data: (initialCommuteOverlay?.isochrones ?? EMPTY_FEATURE_COLLECTION) as GeoJsonData },
    "commute-route": { type: "geojson", data: buildCommuteRouteGeoJson(initialCommuteOverlay?.activeRoute) as GeoJsonData },
    "housing-sweet-spots": { type: "geojson", data: buildSweetSpotsGeoJson(initialCommuteOverlay?.sweetSpots, initialCommuteOverlay?.selectedSweetSpotId) as GeoJsonData },
    "housing-candidates": { type: "geojson", data: buildHousingCandidatesGeoJson(initialCommuteOverlay?.housingCandidates, initialCommuteOverlay?.selectedHousingId) as GeoJsonData },
    "personal-anchors": { type: "geojson", data: buildPersonalAnchorsGeoJson(initialCommuteOverlay?.anchors, initialCommuteOverlay?.activeAnchorId) as GeoJsonData },
  };

  const remoteLayers: LayerSpecification[] = [];
  let remote: Partial<StyleSpecification> = {};

  if (provider?.type === "vector-style") {
    try {
      const response = await fetch(provider.styleUrl, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), credentials: "omit" });
      if (!response.ok) throw new Error("Basemap style unavailable.");
      const style = (await response.json()) as StyleSpecification;
      if (style.version !== 8 || !style.sources || !Array.isArray(style.layers)) throw new Error("Invalid vector style.");
      remote = { ...(style.glyphs ? { glyphs: style.glyphs } : {}), ...(style.sprite ? { sprite: style.sprite } : {}) };
      Object.entries(style.sources).forEach(([id, source]) => {
        sources[`basemap:${id}`] = source;
      });
      const renderedBuildingLayers = new Set<string>();
      const renderedStreetAccent = new Set<string>();
      const extrudedBuildingLayers: LayerSpecification[] = [];
      const initialVisualMode: MapLayerMode = light ? "street" : "dark";
      const initialBuildingColor = buildBuildingColorExpr(initialVisualMode);
      const initialEdgePaint = buildBuildingEdgePaint(initialVisualMode);
      const buildingVisibilityFilters = new globalThis.Map<string, { filters: unknown[]; hasUnfilteredLayer: boolean }>();

      for (const layer of style.layers) {
        if (layer.type !== "fill" || !("source" in layer) || !("source-layer" in layer) || layer["source-layer"] !== "building") continue;
        const key = `basemap:${layer.source}\u0000${layer["source-layer"]}`;
        const entry = buildingVisibilityFilters.get(key) ?? { filters: [], hasUnfilteredLayer: false };
        if (layer.filter) entry.filters.push(layer.filter);
        else entry.hasUnfilteredLayer = true;
        buildingVisibilityFilters.set(key, entry);
      }

      style.layers.forEach((layer) => {
        if (layer.type === "background") return;
        const source = "source" in layer ? `basemap:${layer.source}` : undefined;
        const sourceLayer = "source-layer" in layer ? layer["source-layer"] : undefined;
        const minzoom = Math.max(layer.minzoom ?? 0, mode === "global" ? 2.4 : 0);
        remoteLayers.push(refineBasemapLayer(layer as LayerSpecification, minzoom, source, light));
        if (layer.type === "line" && source && sourceLayer === "transportation" && !renderedStreetAccent.has(source)) {
          renderedStreetAccent.add(source);
          remoteLayers.push({
            id: `basemap:${layer.id}:street-accent`,
            type: "line",
            source,
            "source-layer": sourceLayer,
            minzoom: Math.max(minzoom, 13.2),
            filter: ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary"], true, false],
            layout: { "line-join": "miter", "line-cap": "butt" },
            paint: {
              "line-color": light ? "#0284c7" : "#38bdf8",
              "line-width": ["interpolate", ["linear"], ["zoom"], 13.2, 0.3, 15.5, 0.85, 19, 1.4],
              "line-opacity": ["interpolate", ["linear"], ["zoom"], 13.2, 0, 15.2, light ? 0.07 : 0.14, 18, light ? 0.11 : 0.2],
            },
          } as LayerSpecification);
        }
        const buildingKey = source && sourceLayer === "building" ? `${source}\u0000${sourceLayer}` : "";
        if (layer.type === "fill" && source && sourceLayer === "building" && !renderedBuildingLayers.has(buildingKey)) {
          renderedBuildingLayers.add(buildingKey);
          const heightFilter = ["any", ["has", "render_height"], ["has", "height"]];
          const visibility = buildingVisibilityFilters.get(buildingKey);
          const styleFilter = visibility?.hasUnfilteredLayer || !visibility?.filters.length
            ? undefined
            : visibility.filters.length === 1 ? visibility.filters[0] : ["any", ...visibility.filters];
          const buildingFilter = (styleFilter ? ["all", styleFilter, heightFilter] : heightFilter) as FilterSpecification;
          extrudedBuildingLayers.push({
            id: `basemap:${layer.id}:3d`,
            type: "fill-extrusion",
            source,
            "source-layer": sourceLayer,
            minzoom: Math.max(minzoom, 13.0),
            ...(layer.maxzoom !== undefined ? { maxzoom: layer.maxzoom } : {}),
            filter: buildingFilter,
            paint: {
              "fill-extrusion-color": initialBuildingColor,
              "fill-extrusion-height": BUILDING_HEIGHT_EXPR,
              "fill-extrusion-base": ["case", ["has", "render_min_height"], ["to-number", ["get", "render_min_height"], 0], ["to-number", ["get", "min_height"], 0]],
              "fill-extrusion-opacity": ["interpolate", ["linear"], ["zoom"], 13.0, 0, 14.0, light ? 0.94 : 0.96],
              "fill-extrusion-vertical-gradient": true,
            },
          } as LayerSpecification);
          extrudedBuildingLayers.push({
            id: `basemap:${layer.id}:3d-edges`,
            type: "line",
            source,
            "source-layer": sourceLayer,
            minzoom: Math.max(minzoom, 13.0),
            ...(layer.maxzoom !== undefined ? { maxzoom: layer.maxzoom } : {}),
            filter: buildingFilter,
            layout: { "line-join": "miter", "line-cap": "butt" },
            paint: {
              "line-color": initialEdgePaint.color,
              "line-width": ["interpolate", ["linear"], ["zoom"], 13.0, 0.3, 16, 0.65, 20, 1.05],
              "line-opacity": ["interpolate", ["linear"], ["zoom"], 13.0, 0, 14.0, initialEdgePaint.opacity],
            },
          } as LayerSpecification);
        }
      });

      if (extrudedBuildingLayers.length) {
        let lastRoadIdx = -1;
        remoteLayers.forEach((item, idx) => {
          if (item.type === "line" && "source-layer" in item && item["source-layer"] === "transportation") lastRoadIdx = idx;
        });
        const insertBuildingAt = remoteLayers.findIndex((item, idx) => item.type === "symbol" && idx > lastRoadIdx);
        if (insertBuildingAt >= 0) remoteLayers.splice(insertBuildingAt, 0, ...extrudedBuildingLayers);
        else remoteLayers.push(...extrudedBuildingLayers);
      }

      if (sources["basemap:openmaptiles"]) {
        const { underlayLayers, plazaLayers, minorRoadCasingLayers, transitLayers, overlaySymbolLayers } = buildOpenMapTilesSupplements(
          "basemap:openmaptiles",
          style.layers as LayerSpecification[],
          Boolean(remote.glyphs),
          Boolean(remote.sprite),
          light,
        );
        let waterIndexAfterUnderlay = -1;
        if (underlayLayers.length) {
          const waterIdx = remoteLayers.findIndex((item) => item.id === "basemap:water");
          const insertAt = waterIdx >= 0 ? waterIdx : remoteLayers.findIndex((item) => item.type !== "fill");
          if (insertAt >= 0) {
            remoteLayers.splice(insertAt, 0, ...underlayLayers);
            if (waterIdx >= 0) waterIndexAfterUnderlay = waterIdx + underlayLayers.length;
          } else {
            remoteLayers.unshift(...underlayLayers);
          }
        } else {
          waterIndexAfterUnderlay = remoteLayers.findIndex((item) => item.id === "basemap:water");
        }
        if (plazaLayers.length) {
          const insertAfter = remoteLayers.findIndex((item, idx) => idx > waterIndexAfterUnderlay && item.type !== "fill");
          if (insertAfter >= 0) remoteLayers.splice(insertAfter, 0, ...plazaLayers);
          else remoteLayers.push(...plazaLayers);
        }
        if (minorRoadCasingLayers.length) {
          const minorIndex = remoteLayers.findIndex((item) => item.id === "basemap:highway_minor");
          const fallbackRoadIdx = remoteLayers.findIndex((item) => item.type === "line");
          const insertAt = minorIndex >= 0 ? minorIndex : fallbackRoadIdx;
          if (insertAt >= 0) remoteLayers.splice(insertAt, 0, ...minorRoadCasingLayers);
          else remoteLayers.push(...minorRoadCasingLayers);
        }
        if (transitLayers.length) {
          let lastRoadIdx = -1;
          remoteLayers.forEach((item, idx) => {
            if (item.type === "line" && "source-layer" in item && item["source-layer"] === "transportation") lastRoadIdx = idx;
          });
          const buildingIdx = remoteLayers.findIndex((item) => item.id.endsWith(":3d"));
          const insertTransitAt = buildingIdx >= 0
            ? buildingIdx
            : lastRoadIdx >= 0
              ? lastRoadIdx + 1
              : remoteLayers.findIndex((item, idx) => item.type === "symbol" && idx > lastRoadIdx);
          if (insertTransitAt >= 0) remoteLayers.splice(insertTransitAt, 0, ...transitLayers);
          else remoteLayers.push(...transitLayers);
        }
        if (overlaySymbolLayers.length) remoteLayers.push(...overlaySymbolLayers);
      }
    } catch (error) {
      if (signal.aborted) throw error;
      onWarnTiles();
    }
  } else if (provider?.type === "raster") {
    sources["basemap:raster"] = { type: "raster", tiles: provider.tiles, tileSize: provider.tileSize, maxzoom: provider.maxNativeZoom, attribution: attributionHtml(provider) };
    remoteLayers.push({ id: "basemap:raster", type: "raster", source: "basemap:raster", minzoom: mode === "global" ? 2.4 : 0, paint: { "raster-fade-duration": 180 } });
  }

  const initialSatVisible = supportsRealImagery && initialLayerMode === "satellite" && !satelliteBlocked;
  if (initialSatVisible && provider?.type === "vector-style" && provider.id.startsWith("openfreemap")) {
    sources["basemap:satellite"] = { type: "raster", tiles: SATELLITE_IMAGERY_TILES, tileSize: 256, maxzoom: 18, attribution: "© Esri" };
    sources["basemap:terrain"] = { type: "raster-dem", tiles: TERRAIN_DEM_TILES, tileSize: 256, maxzoom: 15, encoding: "terrarium", attribution: "© Mapzen" };
    sources["basemap:hillshade-dem"] = { type: "raster-dem", tiles: TERRAIN_DEM_TILES, tileSize: 256, maxzoom: 15, encoding: "terrarium", attribution: "© Mapzen" };
  }
  if (mode === "global") {
    const dots = await import("../../geo/world-land-dots.geojson?url");
    sources["land-dots"] = { type: "geojson", data: dots.default, maxzoom: 4, tolerance: 0.75 };
  }

  const imageryUnderlayLayers: LayerSpecification[] = initialSatVisible
    ? [
        {
          id: "basemap:satellite-layer",
          type: "raster",
          source: "basemap:satellite",
          layout: { visibility: "visible" },
          paint: { "raster-fade-duration": 180, "raster-resampling": "linear", "raster-contrast": 0.08, "raster-saturation": 0.12 },
        },
        {
          id: "basemap:hillshade-layer",
          type: "hillshade",
          source: "basemap:hillshade-dem",
          minzoom: 5,
          maxzoom: 16,
          layout: { visibility: !terrainBlocked ? "visible" : "none" },
          paint: { "hillshade-exaggeration": 0.42, "hillshade-shadow-color": "#0b1929", "hillshade-highlight-color": "#ffffff", "hillshade-accent-color": "#1e3a5f", "hillshade-illumination-anchor": "map" },
        },
      ]
    : [];

  const { underlayLayers: commuteUnderlayLayers, overlayLayers: commuteOverlayLayers } = buildCommuteHousingMapLibreLayers({
    light,
    background,
    hasGlyphs: Boolean(remote.glyphs),
  });

  const layers: LayerSpecification[] = [
    { id: "ocean", type: "background", paint: { "background-color": background } },
    { id: "overview-land", type: "fill", source: "boundaries", ...(remoteLayers.length ? { maxzoom: 7 } : {}), layout: { visibility: initialSatVisible ? "none" : "visible" }, paint: { "fill-color": mode === "global" ? (light ? "#b4c3c1" : "#3a5b6e") : (light ? "#b8cace" : "#173a50"), "fill-opacity": mode === "global" ? (light ? 0.22 : 0.24) : 0.85 } },
    ...imageryUnderlayLayers,
    ...remoteLayers,
    ...(mode === "global" && maxDpr > 1 ? [{ id: "land-dots", type: "circle" as const, source: "land-dots", maxzoom: 3.7, paint: { "circle-color": light ? "#455459" : "#9ec6d6", "circle-radius": ["interpolate", ["linear"], ["zoom"], 0, 0.65, 3, 1.15], "circle-opacity": ["interpolate", ["linear"], ["zoom"], 0, 0.72, 2.7, 0.72, 3.6, 0], "circle-pitch-alignment": "map" } } as LayerSpecification] : []),
    ...(mode === "global"
      ? [{ id: "regions", type: "fill" as const, source: "boundaries", paint: { "fill-color": light ? "#769696" : "#6b9aad", "fill-opacity": ["interpolate", ["linear"], ["zoom"], 0, 0.03, 3, 0.06, 6, 0] } } as LayerSpecification]
      : [{ id: "regions", type: "fill-extrusion" as const, source: "boundaries", maxzoom: 6.6, paint: { "fill-extrusion-color": light ? "#c8d4d9" : "#184864", "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 3, 18_000, 4.6, 16_000, 6.5, 0], "fill-extrusion-base": 0, "fill-extrusion-opacity": ["interpolate", ["linear"], ["zoom"], 3, light ? 0.62 : 0.80, 4.6, light ? 0.56 : 0.74, 6.5, 0], "fill-extrusion-vertical-gradient": true } } as LayerSpecification]),
    { id: "boundary-casing", type: "line", source: "boundaries", maxzoom: 7, layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": light ? "#f1f7f5" : "#06131c", "line-width": ["interpolate", ["linear"], ["zoom"], 0, mode === "global" ? 0.85 : 1, 4.5, mode === "global" ? 1.5 : 1.85, 6.5, 1.05], "line-opacity": ["interpolate", ["linear"], ["zoom"], 0, mode === "global" ? 0.32 : 0.42, 4.5, 0.5, 6.5, 0.18] } },
    { id: "boundaries", type: "line", source: "boundaries", maxzoom: 7, layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": light ? "#497885" : "#7dd3fc", "line-width": ["interpolate", ["linear"], ["zoom"], 0, mode === "global" ? 0.45 : 0.55, 4.5, mode === "global" ? 0.82 : 1.02, 6.5, 0.62], "line-opacity": ["interpolate", ["linear"], ["zoom"], 0, mode === "global" ? 0.30 : 0.58, 4.5, mode === "global" ? 0.42 : 0.68, 6.5, 0] } },
    { id: "admin-highlight-fill", type: "fill", source: "admin-highlight", paint: { "fill-color": ["coalesce", ["get", "fillColor"], light ? "rgba(2,132,199,0.06)" : "rgba(0,240,255,0.08)"], "fill-opacity": 0.75 } },
    { id: "admin-highlight-casing", type: "line", source: "admin-highlight", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": light ? "#f5fbfa" : "#06141d", "line-width": ["interpolate", ["linear"], ["zoom"], 4, 2.2, 8, 3.4, 12, 4.6], "line-opacity": 0.62 } },
    { id: "admin-highlight-glow", type: "line", source: "admin-highlight", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": ["coalesce", ["get", "glowColor"], "#38bdf8"], "line-width": ["interpolate", ["linear"], ["zoom"], 4, 2.0, 8, 3.2, 12, 4.2], "line-opacity": 0.24 } },
    { id: "admin-highlight-stroke", type: "line", source: "admin-highlight", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": ["coalesce", ["get", "color"], light ? "#0284c7" : "#00f0ff"], "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.9, 8, 1.35, 12, 1.85], "line-opacity": 0.9 } },
    { id: "user-location-accuracy-fill", type: "fill", source: "user-location", filter: ["==", ["get", "kind"], "accuracy"], paint: { "fill-color": light ? "#2563eb" : "#38bdf8", "fill-opacity": light ? 0.12 : 0.15 } },
    { id: "user-location-accuracy-stroke", type: "line", source: "user-location", filter: ["==", ["get", "kind"], "accuracy"], paint: { "line-color": light ? "#1d4ed8" : "#7dd3fc", "line-width": 1.5, "line-opacity": 0.72 } },
    { id: "nearby-company-rings", type: "circle", source: "nearby-companies", minzoom: 11.2, paint: { "circle-radius": ["case", ["boolean", ["get", "selected"], false], 15, [">", ["get", "indexedJobCount"], 0], 11.5, 9], "circle-color": ["get", "ownershipColor"], "circle-opacity": ["interpolate", ["linear"], ["zoom"], 11.2, 0, 12.2, ["case", ["boolean", ["get", "selected"], false], 0.28, 0.14]], "circle-stroke-color": ["get", "ownershipColor"], "circle-stroke-width": ["case", ["boolean", ["get", "selected"], false], 2, 1], "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 11.2, 0, 12.2, 0.75], "circle-pitch-alignment": "viewport" } },
    { id: "nearby-company-cores", type: "circle", source: "nearby-companies", minzoom: 11.2, paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 11.5, 4.5, 15, ["case", ["boolean", ["get", "selected"], false], 8, 6.2], 17, ["case", ["boolean", ["get", "selected"], false], 9.5, 7.2]], "circle-color": ["get", "ownershipColor"], "circle-stroke-color": "#ffffff", "circle-stroke-width": ["case", ["boolean", ["get", "selected"], false], 2.2, 1.5], "circle-opacity": ["interpolate", ["linear"], ["zoom"], 11.2, 0, 12.0, 0.96], "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 11.2, 0, 12.0, 0.96], "circle-pitch-alignment": "viewport" } },
    ...(remote.glyphs ? [{ id: "nearby-company-labels", type: "symbol" as const, source: "nearby-companies", minzoom: 11.8, layout: { "text-field": ["get", "mapLabel"], "text-size": ["interpolate", ["linear"], ["zoom"], 12.0, 10.5, 16.5, 12], "text-font": ["Noto Sans Regular"], "text-offset": [0, 1.05], "text-anchor": "top", "text-padding": 5, "text-max-width": 13, "symbol-sort-key": ["get", "sortKey"], "text-optional": true }, paint: { "text-color": light ? "#0f172a" : "#e2f3ff", "text-halo-color": background, "text-halo-width": 2.1, "text-opacity": ["interpolate", ["linear"], ["zoom"], 11.8, 0, 12.6, 1] } } as LayerSpecification] : []),
    { id: "city-reference-halos", type: "circle", source: "city-references", maxzoom: 11, paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 1.5, ["max", 6, ["*", ["get", "radius"], 0.42]], 4.5, ["max", 10, ["*", ["get", "radius"], 0.72]], 8, ["get", "radius"]], "circle-color": light ? "#fffdf3" : "#1c2a24", "circle-opacity": ["interpolate", ["linear"], ["zoom"], 9.5, 0.88, 10.9, 0], "circle-stroke-color": light ? "#896312" : "#f5d07a", "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 1.5, 1.4, 5, 2], "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 9.5, 0.92, 10.9, 0], "circle-pitch-alignment": "viewport" } },
    ...(remote.glyphs ? [{ id: "city-reference-counts", type: "symbol" as const, source: "city-references", maxzoom: 11, layout: { "text-field": ["get", "countText"], "text-size": ["interpolate", ["linear"], ["zoom"], 1.5, 9, 5, 11, 8, 12], "text-font": ["Noto Sans Regular"], "text-anchor": "center", "text-padding": 1, "symbol-sort-key": ["get", "sortKey"], "text-allow-overlap": false }, paint: { "text-color": light ? "#43330e" : "#fff8db", "text-opacity": ["interpolate", ["linear"], ["zoom"], 9.5, 1, 10.9, 0] } } as LayerSpecification] : []),
    ...(remote.glyphs ? [{ id: "city-reference-labels", type: "symbol" as const, source: "city-references", maxzoom: 11, layout: { "text-field": ["get", "label"], "text-size": 11, "text-font": ["Noto Sans Regular"], "text-anchor": "top", "text-offset": [0, 1.85], "text-padding": 4, "symbol-sort-key": ["get", "sortKey"], "text-optional": true }, paint: { "text-color": light ? "#43330e" : "#fde68a", "text-halo-color": light ? "#fffdf3" : "#08121c", "text-halo-width": 1.8, "text-opacity": ["interpolate", ["linear"], ["zoom"], 3.0, 0, 4.0, 0.96, 9.5, 0.96, 10.9, 0] } } as LayerSpecification] : []),
    ...commuteUnderlayLayers,
    { id: "bucket-glow", type: "circle", source: "buckets", ...(maxDpr <= 1 ? { minzoom: 5 } : {}), filter: ["==", ["get", "kind"], "core"], paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, ["+", ["max", 4, ["*", ["get", "radius"], 0.48]], 2.5], 10, ["+", ["get", "radius"], 5], 16, ["+", ["get", "radius"], 6]], "circle-color": ["get", "color"], "circle-blur": maxDpr <= 1 ? 0.25 : 0.85, "circle-opacity": light ? 0.18 : 0.30, "circle-pitch-alignment": "viewport" } },
    { id: "bucket-selection", type: "circle", source: "buckets", filter: ["all", ["==", ["get", "kind"], "core"], ["==", ["get", "bucketId"], ""]], paint: { "circle-radius": ["+", ["get", "radius"], 10], "circle-color": light ? "#0f766e" : "#5eead4", "circle-opacity": 0.18, "circle-stroke-color": light ? "#0f766e" : "#5eead4", "circle-stroke-width": 2, "circle-pitch-alignment": "map" } },
    { id: "bucket-rings", type: "circle", source: "buckets", minzoom: 6, filter: ["==", ["get", "kind"], "category"], paint: { "circle-radius": ["get", "radius"], "circle-color": "#ffffff", "circle-opacity": 0, "circle-stroke-color": ["get", "color"], "circle-stroke-width": 1.4, "circle-stroke-opacity": 0.9, "circle-pitch-alignment": "viewport" } },
    { id: "bucket-cores", type: "circle", source: "buckets", filter: ["==", ["get", "kind"], "core"], paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, ["max", 4, ["*", ["get", "radius"], 0.48]], 14, ["max", 6, ["*", ["get", "radius"], 0.68]], 17, ["max", 8.5, ["*", ["get", "radius"], 0.85]]], "circle-color": ["get", "color"], "circle-stroke-color": ["match", ["get", "grade"], "building", light ? "#0f4c42" : "#ffffff", light ? "#ffffff" : "#cceee6"], "circle-stroke-width": ["match", ["get", "grade"], "building", 1.9, "street", 1.4, "address", 1.15, 0.85], "circle-opacity": ["match", ["get", "grade"], "street", 0.86, 0.98], "circle-pitch-alignment": "viewport" } },
    { id: "bucket-stack-glow", type: "circle", source: "buckets", ...(maxDpr <= 1 ? { minzoom: 5 } : {}), filter: ["==", ["get", "kind"], "stack"], paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 8.5, 6, 14, 11, ["+", ["min", 18, ["get", "radius"]], 5], 16, ["+", ["get", "radius"], 2]], "circle-color": light ? "#0f766e" : "#2dd4bf", "circle-blur": maxDpr <= 1 ? 0.25 : 0.85, "circle-opacity": ["interpolate", ["linear"], ["zoom"], 1, light ? 0.14 : 0.24, 12.5, light ? 0.18 : 0.30, 15.0, 0.02], "circle-pitch-alignment": "viewport" } },
    { id: "bucket-stack-markers", type: "circle", source: "buckets", filter: ["==", ["get", "kind"], "stack"], paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, ["min", 11, ["max", 8, ["*", ["get", "radius"], 0.46]]], 6, ["min", 14.5, ["max", 10, ["*", ["get", "radius"], 0.62]]], 11, ["min", 18, ["get", "radius"]], 16, ["max", 7, ["*", ["get", "radius"], 0.48]]], "circle-color": light ? "#0f766e" : "#115e59", "circle-opacity": ["interpolate", ["linear"], ["zoom"], 12.5, ["case", ["boolean", ["feature-state", "focused"], false], 0, 0.96], 15.0, ["case", ["boolean", ["feature-state", "focused"], false], 0, 0.14]], "circle-stroke-color": light ? "#ffffff" : "#5eead4", "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 1, 1.5, 10, 1.85], "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 12.5, ["case", ["boolean", ["feature-state", "focused"], false], 0, 1], 15.0, ["case", ["boolean", ["feature-state", "focused"], false], 0, 0.24]], "circle-pitch-alignment": "viewport" } },
    ...(remote.glyphs ? [{ id: "bucket-labels", type: "symbol" as const, source: "buckets", filter: ["all", ["==", ["get", "kind"], "core"], ["==", ["get", "labelVisible"], true]], layout: { "text-field": ["get", "label"], "text-size": 11, "text-font": ["Noto Sans Regular"], "text-offset": [0, 1.5], "text-anchor": "top", "text-padding": 8, "text-max-width": 10 }, paint: { "text-color": light ? "#1e293b" : "#f0f7fa", "text-halo-color": background, "text-halo-width": 2, "text-opacity": ["interpolate", ["linear"], ["zoom"], 5.2, 0, 6.4, ["case", ["boolean", ["feature-state", "focused"], false], 0, 1], 11.2, ["case", ["boolean", ["feature-state", "focused"], false], 0, 1], 12.2, ["case", ["boolean", ["feature-state", "focused"], false], 0, ["match", ["get", "grade"], ["building", "street", "address"], 0, 1]]] } } as LayerSpecification] : []),
    ...(remote.glyphs ? [{ id: "bucket-detail-labels", type: "symbol" as const, source: "buckets", minzoom: 11, filter: ["all", ["==", ["get", "kind"], "core"], ["match", ["get", "grade"], ["building", "street", "address"], true, false]], layout: { "text-field": ["get", "fullLabel"], "text-size": ["interpolate", ["linear"], ["zoom"], 11, 10, 16.5, 11.5], "text-font": ["Noto Sans Regular"], "text-offset": [0, 1.25], "text-anchor": "top", "text-padding": 12, "text-max-width": 11, "symbol-sort-key": ["*", -1, ["coalesce", ["get", "jobCount"], 1]], "text-optional": true }, paint: { "text-color": light ? "#1e293b" : "#f0f7fa", "text-halo-color": background, "text-halo-width": 2.2, "text-opacity": ["interpolate", ["linear"], ["zoom"], 11.4, 0, 12.6, ["case", ["boolean", ["feature-state", "focused"], false], 0, 1]] } } as LayerSpecification] : []),
    ...(remote.glyphs ? [{ id: "bucket-stack-labels", type: "symbol" as const, source: "buckets", filter: ["==", ["get", "kind"], "stack"], layout: { "text-field": ["step", ["zoom"], ["to-string", ["coalesce", ["get", "stackJobCount"], ["get", "stackLocationCount"], ""]], 10.5, ["get", "stackLabel"]], "text-size": ["interpolate", ["linear"], ["zoom"], 1, 9.5, 10.5, 10], "text-font": ["Noto Sans Regular"], "text-anchor": "center", "text-padding": 2, "symbol-sort-key": ["*", -1, ["coalesce", ["get", "stackJobCount"], 1]], "text-optional": true }, paint: { "text-color": "#ffffff", "text-halo-color": light ? "#0b4f4a" : "#072629", "text-halo-width": 1.2, "text-opacity": ["interpolate", ["linear"], ["zoom"], 13.5, ["case", ["boolean", ["feature-state", "focused"], false], 0, 1], 15.0, 0] } } as LayerSpecification] : []),
    ...commuteOverlayLayers,
  ];

  const reliefLayers = layers.filter(
    (layer) => (layer.type === "fill-extrusion" && (layer.id === "regions" || layer.id.endsWith(":3d"))) || layer.id.endsWith(":3d-edges"),
  );

  return {
    boundary,
    initialBuckets,
    initialGeometry,
    initialBucketData,
    initialCommuteOverlay,
    sources,
    remote,
    remoteLayers,
    layers,
    reliefLayers,
  };
}
