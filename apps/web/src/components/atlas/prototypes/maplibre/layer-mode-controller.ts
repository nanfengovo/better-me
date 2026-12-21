import type { ExpressionSpecification, LayerSpecification, Map } from "maplibre-gl";
import {
  SATELLITE_IMAGERY_TILES,
  SATELLITE_ROAD_PAINTS,
  STREET_FILL_COLORS,
  STREET_ROAD_PAINTS,
  TERRAIN_DEM_TILES,
  applyCameraLightAndSky,
  buildBuildingColorExpr,
  buildBuildingEdgePaint,
  buildCivicLanduseColorExpr,
  buildPoiColorExpr,
  buildStreetBackgroundPaint,
  type MapLayerMode,
} from "../maplibre-styles";
import { citySurface } from "./city-surfaces";
import { isGroundDetail } from "./ground-detail";
import { localOverviewLayers } from "./local-overview";
import { GLOBE_LIGHT_ID, globeLightLayer } from "./globe-light";
import { cityReferenceLayers } from "./city-clusters";
import { officeOverviewLayers } from "./office-clusters";
import { DARK_BASEMAP_PAINT } from "./basemap-layer-refiner";

export const WETLAND_HATCH_LIGHT_ID = "atlas:wetland-hatch-light";
export const WETLAND_HATCH_DARK_ID = "atlas:wetland-hatch-dark";
const nativeLowRoofs = new WeakSet<Map>();
// Atlas replaces the map when the provider changes. Satellite and terrain
// additions never alter the small set of extrusion and edge layers.
const nativeBuildingLayers = new WeakMap<Map, string[]>();

function buildWetlandHatchImage(rgba: readonly [number, number, number, number]) {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  const paintDash = (yStart: number, xStart: number, length: number) => {
    for (let dy = 0; dy < 2; dy++) {
      const y = (yStart + dy) % size;
      for (let dx = 0; dx < length; dx++) {
        const x = (xStart + dx) % size;
        const offset = (y * size + x) * 4;
        data[offset] = rgba[0];
        data[offset + 1] = rgba[1];
        data[offset + 2] = rgba[2];
        data[offset + 3] = rgba[3];
      }
    }
  };
  paintDash(6, 2, 10);
  paintDash(14, 15, 7);
  paintDash(22, 18, 10);
  paintDash(28, 5, 6);
  return { width: size, height: size, data };
}

export function ensureWetlandHatchPatterns(ownedMap: Map, initialMode: MapLayerMode) {
  try {
    const mapWithImages = ownedMap as unknown as {
      hasImage?: (id: string) => boolean;
      addImage?: (id: string, image: { width: number; height: number; data: Uint8Array }, options?: { pixelRatio?: number }) => void;
    };
    if (typeof mapWithImages.addImage !== "function") return;
    if (!mapWithImages.hasImage?.(WETLAND_HATCH_LIGHT_ID)) {
      mapWithImages.addImage(WETLAND_HATCH_LIGHT_ID, buildWetlandHatchImage([66, 146, 198, 110]), { pixelRatio: 2 });
    }
    if (!mapWithImages.hasImage?.(WETLAND_HATCH_DARK_ID)) {
      mapWithImages.addImage(WETLAND_HATCH_DARK_ID, buildWetlandHatchImage([56, 189, 248, 64]), { pixelRatio: 2 });
    }
    if (!ownedMap.getSource?.("basemap:openmaptiles") || ownedMap.getLayer?.("basemap:inject:landcover-wetland-pattern")) return;
    const beforeId = ownedMap.getLayer?.("basemap:water") ? "basemap:water" : undefined;
    const isStreet = initialMode === "street";
    ownedMap.addLayer?.({
      id: "basemap:inject:landcover-wetland-pattern",
      type: "fill",
      source: "basemap:openmaptiles",
      "source-layer": "landcover",
      minzoom: 9.5,
      filter: ["all", ["match", ["geometry-type"], ["MultiPolygon", "Polygon"], true, false], ["==", ["get", "class"], "wetland"]],
      layout: { visibility: initialMode === "satellite" ? "none" : "visible" },
      paint: {
        "fill-pattern": isStreet ? WETLAND_HATCH_LIGHT_ID : WETLAND_HATCH_DARK_ID,
        "fill-opacity": isStreet ? 0.92 : 0.86,
      },
    } as LayerSpecification, beforeId);
  } catch { /* Graceful no-op on synthetic test stubs */ }
}

export function ensureSatelliteAndTerrain(
  ownedMap: Map,
  nextMode: MapLayerMode,
  terrainBlocked: boolean,
  satelliteBlocked: boolean,
) {
  if (nextMode !== "satellite") return;
  try {
    if (!satelliteBlocked && !ownedMap.getSource?.("basemap:satellite")) {
      ownedMap.addSource?.("basemap:satellite", {
        type: "raster",
        tiles: SATELLITE_IMAGERY_TILES,
        tileSize: 256,
        maxzoom: 18,
        attribution: "© Esri",
      });
    }
    if (!terrainBlocked && !ownedMap.getSource?.("basemap:terrain")) {
      ownedMap.addSource?.("basemap:terrain", {
        type: "raster-dem",
        tiles: TERRAIN_DEM_TILES,
        tileSize: 256,
        maxzoom: 15,
        encoding: "terrarium",
        attribution: "© Mapzen",
      });
    }
    if (!terrainBlocked && !ownedMap.getSource?.("basemap:hillshade-dem")) {
      ownedMap.addSource?.("basemap:hillshade-dem", {
        type: "raster-dem",
        tiles: TERRAIN_DEM_TILES,
        tileSize: 256,
        maxzoom: 15,
        encoding: "terrarium",
        attribution: "© Mapzen",
      });
    }
    const layers = ownedMap.getStyle?.()?.layers ?? [];
    const beforeId = layers.find((layer) => layer.id !== "ocean" && layer.id !== "overview-land")?.id;
    if (!satelliteBlocked && ownedMap.getSource?.("basemap:satellite") && !ownedMap.getLayer?.("basemap:satellite-layer")) {
      ownedMap.addLayer?.({
        id: "basemap:satellite-layer",
        type: "raster",
        source: "basemap:satellite",
        layout: { visibility: "visible" },
        paint: { "raster-fade-duration": 120, "raster-resampling": "linear", "raster-contrast": 0.12, "raster-saturation": 0.1, "raster-brightness-min": 0.02 },
      }, beforeId);
    }
    if (!terrainBlocked && ownedMap.getSource?.("basemap:hillshade-dem") && !ownedMap.getLayer?.("basemap:hillshade-layer")) {
      ownedMap.addLayer?.({
        id: "basemap:hillshade-layer",
        type: "hillshade",
        source: "basemap:hillshade-dem",
        minzoom: 5,
        maxzoom: 16,
        layout: { visibility: "visible" },
        paint: { "hillshade-exaggeration": 0.42, "hillshade-shadow-color": "#0b1929", "hillshade-highlight-color": "#ffffff", "hillshade-accent-color": "#1e3a5f", "hillshade-illumination-anchor": "map" },
      }, beforeId);
    }
  } catch { /* Graceful no-op on synthetic test stubs */ }
}

export function syncTerrainForLayerState(
  ownedMap: Map,
  nextMode: MapLayerMode,
  flat: boolean,
  terrainBlocked: boolean,
) {
  const zoom = ownedMap.getZoom?.() ?? 0;
  const pitch = ownedMap.getPitch?.() ?? 0;
  const shouldEnableTerrain = !terrainBlocked && !flat && nextMode === "satellite" && pitch > 1 && zoom >= 6.5 && zoom < 13.1;
  try {
    if (ownedMap.getSource?.("basemap:terrain")) {
      const hasTerrain = Boolean(ownedMap.getTerrain?.());
      if (shouldEnableTerrain && !hasTerrain) ownedMap.setTerrain?.({ source: "basemap:terrain", exaggeration: 1.25 });
      else if (!shouldEnableTerrain && hasTerrain) ownedMap.setTerrain?.(null);
    }
  } catch { /* Graceful no-op on synthetic test stubs */ }
}

export function syncNative3dExtrusionLayers(
  ownedMap: Map,
  effectiveMode: MapLayerMode,
  flat: boolean,
  custom3dActive: boolean,
  towersOnly = false,
) {
  if (custom3dActive && towersOnly) nativeLowRoofs.add(ownedMap);
  else nativeLowRoofs.delete(ownedMap);
  const showSat = effectiveMode === "satellite";
  const street = effectiveMode === "street";
  const hideNative = flat || custom3dActive;
  const edgePaint = buildBuildingEdgePaint(effectiveMode);
  let ids = nativeBuildingLayers.get(ownedMap);
  if (!ids) {
    ids = (ownedMap.getStyle?.()?.layers ?? []).map(layer => layer.id)
      .filter(id => id.endsWith(":3d") || id.endsWith(":low-rises") || id.endsWith(":3d-edges"));
    if (ids.length) nativeBuildingLayers.set(ownedMap, ids);
  }
  const getLayout = (ownedMap as unknown as { getLayoutProperty?: (id: string, name: string) => unknown }).getLayoutProperty;
  for (const id of ids) {
    if (id.endsWith(":3d") || id.endsWith(":low-rises")) {
      if (ownedMap.getLayer?.(id)) {
        const desiredVis = flat ? "none" : "visible";
        if (typeof getLayout !== "function" ? flat : getLayout.call(ownedMap, id, "visibility") !== desiredVis) {
          ownedMap.setLayoutProperty(id, "visibility", desiredVis);
        }
        const lowRoofs = id.endsWith(":low-rises") && nativeLowRoofs.has(ownedMap);
        ownedMap.setPaintProperty(id, "fill-extrusion-opacity", (flat ? 0 : lowRoofs ? 1 : hideNative
          ? 0
          : ["interpolate", ["linear"], ["zoom"], 13.0, 0, 14.0, showSat ? 0.56 : street ? 0.94 : 0.96]) as ExpressionSpecification | number);
      }
    } else if (id.endsWith(":3d-edges")) {
      if (ownedMap.getLayer?.(id)) {
        const desiredVis = flat ? "none" : "visible";
        if (typeof getLayout !== "function" ? flat : getLayout.call(ownedMap, id, "visibility") !== desiredVis) {
          ownedMap.setLayoutProperty(id, "visibility", desiredVis);
        }
        ownedMap.setPaintProperty(id, "line-opacity", (hideNative
          ? 0
          : ["interpolate", ["linear"], ["zoom"], 13.0, 0, 14.0, edgePaint.opacity]) as ExpressionSpecification | number);
      }
    }
  }
}

function layerWriters(ownedMap: Map, streetscape = false, day = true) {
  const setVis = (id: string, visible: boolean) => {
    if (ownedMap.getLayer?.(id)) ownedMap.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
  };
  const setPaint = (id: string, prop: string, value: unknown) => {
    if (ownedMap.getLayer?.(id)) ownedMap.setPaintProperty(id, prop as Parameters<Map["setPaintProperty"]>[1], (streetscape ? citySurface(id, prop, value, day) : value) as Parameters<Map["setPaintProperty"]>[2]);
  };

  return { setVis, setPaint };
}

/** Local boundaries and online streets share projection colors. The local path
 * must never register satellite or terrain sources just to update its paint. */
export function applyOverviewPalette(ownedMap: Map, scopeMode: "global" | "domestic", flat: boolean, street: boolean, showSat = false) {
  const { setVis, setPaint } = layerWriters(ownedMap);
  const globe = scopeMode === "global" && !flat && street;
  if (scopeMode === "global" && !flat && !ownedMap.getLayer?.(GLOBE_LIGHT_ID)) {
    ownedMap.addLayer?.(globeLightLayer(ownedMap), "admin-highlight-fill");
  }
  setPaint("ocean", "background-color", buildStreetBackgroundPaint(showSat ? "satellite" : street ? "street" : "dark", globe, !flat && !!ownedMap.getSource?.("basemap:openmaptiles")));
  setVis("overview-land", !showSat);
  const localLayers = localOverviewLayers(street);
  for (const layer of localLayers) setVis(layer.id, !showSat);
  for (const layer of [...localLayers, ...officeOverviewLayers(street), ...cityReferenceLayers(street)]) {
    for (const [name, value] of Object.entries(layer.paint ?? {})) {
      if (name.endsWith("-color")) setPaint(layer.id, name, value);
    }
  }
  if (globe) {
    // The light street palette is used again as the globe flattens into street view.
    setPaint("city-reference-labels", "text-color", ["interpolate", ["linear"], ["zoom"], 3.5, "#eaffff", 5.8, "#143c46"]);
    setPaint("city-reference-labels", "text-halo-color", ["interpolate", ["linear"], ["zoom"], 3.5, "#102b47", 5.8, "#ffffff"]);
  }
  if (!showSat) {
    setPaint("overview-land", "fill-color", globe ? ["interpolate", ["linear"], ["zoom"], 3.5, "#416885", 5.8, "#f2f1eb"] : street ? "#f2f1eb" : scopeMode === "global" ? "#3a5b6e" : "#173a50");
    setPaint("overview-land", "fill-opacity", street ? 0.94 : scopeMode === "global" ? 0.24 : 0.85);
  }
  if (scopeMode === "domestic") {
    setVis("regions", !showSat && !flat);
    if (!showSat && !flat) {
      setPaint("regions", "fill-extrusion-color", street ? "#dde2da" : "#184864");
      setPaint("regions", "fill-extrusion-opacity", street
        ? ["interpolate", ["linear"], ["zoom"], 3, 0.58, 4.6, 0.52, 6.5, 0]
        : ["interpolate", ["linear"], ["zoom"], 3, 0.80, 4.6, 0.74, 6.5, 0]);
    }
  } else {
    setPaint("regions", "fill-color", globe ? "#6898ae" : street ? "#e4dfd3" : showSat ? "#38bdf8" : "#6b9aad");
    setPaint("regions", "fill-opacity", showSat
      ? ["interpolate", ["linear"], ["zoom"], 0, 0.015, 3, 0.03, 6, 0]
      : street
        ? ["interpolate", ["linear"], ["zoom"], 0, 0.08, 3, 0.12, 6, 0]
        : ["interpolate", ["linear"], ["zoom"], 0, 0.03, 3, 0.06, 6, 0]);
  }
  setPaint("boundaries", "line-color", globe ? "#96b6c9" : street ? "#8295a3" : showSat ? "#38bdf8" : "#7dd3fc");
  setPaint("boundary-casing", "line-color", globe ? "#263f5c" : street ? "#f8fafc" : "#06131c");
  applyCommutePalette(ownedMap, street);
}

export function applyCommutePalette(ownedMap: Map, street: boolean) {
  const { setPaint } = layerWriters(ownedMap);
  const overlayHalo = street ? "#f5f6f4" : "#08111b";
  setPaint("commute-route-casing", "line-color", street ? "#ffffff" : "#07131e");
  setPaint("commute-route-stop-labels", "text-color", street ? "#0f172a" : "#e2f3ff");
  setPaint("commute-route-stop-labels", "text-halo-color", overlayHalo);
  setPaint("housing-sweet-spot-stroke", "line-color", [
    "case",
    ["boolean", ["get", "withinTargetLimit"], true],
    street ? "#059669" : "#34D399",
    street ? "#D97706" : "#FBBF24",
  ]);
  setPaint("housing-sweet-spot-labels", "text-color", street ? "#065f46" : "#a7f3d0");
  setPaint("housing-sweet-spot-labels", "text-halo-color", overlayHalo);
  setPaint("housing-candidate-labels", "text-color", street ? "#831843" : "#fbcfe8");
  setPaint("housing-candidate-labels", "text-halo-color", overlayHalo);
  setPaint("personal-anchor-labels", "text-color", street ? "#0c4a6e" : "#e0f2fe");
  setPaint("personal-anchor-labels", "text-halo-color", overlayHalo);
}

export function applyMapLayerMode(
  ownedMap: Map,
  nextMode: MapLayerMode,
  scopeMode: "global" | "domestic",
  flat: boolean,
  terrainBlocked: boolean,
  satelliteBlocked: boolean,
  custom3dActive = false,
) {
  ensureSatelliteAndTerrain(ownedMap, nextMode, terrainBlocked, satelliteBlocked);
  const showSat = nextMode === "satellite" && !satelliteBlocked;
  const street = nextMode === "street";
  const { setVis, setPaint } = layerWriters(ownedMap, !showSat && !flat, street);
  setVis("basemap:satellite-layer", showSat);
  setVis("basemap:hillshade-layer", !terrainBlocked && showSat);
  applyOverviewPalette(ownedMap, scopeMode, flat, street, showSat);

  const effectiveMode: MapLayerMode = showSat ? "satellite" : street ? "street" : "dark";
  const buildingColorExpr = buildBuildingColorExpr(effectiveMode);
  const edgePaint = buildBuildingEdgePaint(effectiveMode);
  const halo = street ? "rgba(255,255,255,0.96)" : showSat ? "rgba(4,9,16,0.98)" : "rgba(6,13,22,0.96)";
  const styleLayers = ownedMap.getStyle?.()?.layers ?? [];
  for (const layer of styleLayers) {
    const id = layer.id;
    if (isGroundDetail(id)) {
      setVis(id, street && !flat);
      continue;
    }
    if (id.endsWith(":3d") || id.endsWith(":low-rises")) {
      setVis(id, !flat);
      setPaint(id, "fill-extrusion-color", buildingColorExpr);
      const lowRoofs = id.endsWith(":low-rises") && nativeLowRoofs.has(ownedMap);
      setPaint(id, "fill-extrusion-opacity", flat ? 0 : lowRoofs ? 1 : custom3dActive
        ? 0
        : ["interpolate", ["linear"], ["zoom"], 13.0, 0, 14.0, showSat ? 0.56 : street ? 0.94 : 0.96]);
      continue;
    }
    if (id.endsWith(":3d-edges")) {
      setVis(id, !flat);
      setPaint(id, "line-color", edgePaint.color);
      setPaint(id, "line-opacity", flat || custom3dActive
        ? 0
        : ["interpolate", ["linear"], ["zoom"], 13.0, 0, 14.0, edgePaint.opacity]);
      continue;
    }
    if (id.endsWith(":street-accent")) {
      setPaint(id, "line-color", street ? (flat ? "#0284c7" : "#fff0c5") : "#38bdf8");
      setPaint(id, "line-opacity", ["interpolate", ["linear"], ["zoom"], 13.2, 0, 15.2, showSat ? 0.14 : street ? (flat ? 0.07 : 0.32) : 0.14, 18, showSat ? 0.22 : street ? (flat ? 0.11 : 0.64) : 0.2]);
      continue;
    }
    if (id === "user-location-accuracy-fill") {
      setPaint(id, "fill-color", street ? "#2563eb" : "#38bdf8");
      setPaint(id, "fill-opacity", showSat ? 0.18 : street ? 0.12 : 0.15);
      continue;
    }
    if (id === "user-location-accuracy-stroke") {
      setPaint(id, "line-color", street ? "#1d4ed8" : "#7dd3fc");
      continue;
    }
    if (id === "nearby-company-labels") {
      setPaint(id, "text-color", street ? "#0f172a" : "#e2f3ff");
      setPaint(id, "text-halo-color", street ? "#ffffff" : "#07131e");
      continue;
    }
    if (!id.startsWith("basemap:") || id === "basemap:satellite-layer" || id === "basemap:hillshade-layer") continue;
    const rawId = id.slice("basemap:".length);
    if (layer.type === "raster" && rawId.includes("ne2")) {
      setVis(id, !showSat);
      if (!showSat) {
        setPaint(id, "raster-opacity", street
          ? ["interpolate", ["linear"], ["zoom"], 0, 0.54, 4.2, 0.40, 6, 0]
          : ["interpolate", ["linear"], ["zoom"], 0, 0.34, 4.5, 0.22, 6, 0]);
        setPaint(id, "raster-brightness-max", street ? 0.84 : 0.34);
        setPaint(id, "raster-contrast", street ? 0.14 : 0.20);
        setPaint(id, "raster-saturation", street ? 0.06 : -0.35);
      }
      continue;
    }
    if (layer.type === "fill") {
      setVis(id, !showSat);
      if (!showSat) {
        if (street) {
          if (rawId === "building") {
            setPaint(id, "fill-color", "#e7e3da");
            setPaint(id, "fill-outline-color", "#c3bdb0");
            setPaint(id, "fill-opacity", 0.88);
          } else if (rawId === "inject:park") {
            setPaint(id, "fill-color", "#c6e5b5");
            setPaint(id, "fill-opacity", 0.8);
          } else if (rawId === "inject:landcover-grass") {
            setPaint(id, "fill-color", "#cfe8bd");
            setPaint(id, "fill-opacity", 0.72);
          } else if (rawId === "inject:landcover-wetland") {
            setPaint(id, "fill-color", "#d2e8ee");
            setPaint(id, "fill-opacity", 0.78);
          } else if (rawId === "inject:landcover-wetland-pattern") {
            setPaint(id, "fill-pattern", WETLAND_HATCH_LIGHT_ID);
            setPaint(id, "fill-opacity", 0.92);
          } else if (rawId === "inject:landuse-residential") {
            setPaint(id, "fill-color", "#eae6dc");
            setPaint(id, "fill-opacity", 0.65);
          } else if (rawId === "inject:pedestrian-plaza") {
            setPaint(id, "fill-color", "#e3ddd1");
            setPaint(id, "fill-opacity", 0.84);
          } else if (rawId === "inject:landuse-civic") {
            setPaint(id, "fill-color", buildCivicLanduseColorExpr(true));
            setPaint(id, "fill-opacity", 0.68);
          } else if (rawId === "road_area_pier") {
            setPaint(id, "fill-color", "#f2eee9");
          } else if (STREET_FILL_COLORS[rawId]) {
            setPaint(id, "fill-color", STREET_FILL_COLORS[rawId]);
          }
        } else {
          if (rawId === "building") {
            setPaint(id, "fill-color", "#152538");
            setPaint(id, "fill-outline-color", "#2b4b6e");
            setPaint(id, "fill-opacity", 0.92);
          } else if (rawId === "inject:park") {
            setPaint(id, "fill-color", "#0e332a");
            setPaint(id, "fill-opacity", 0.82);
          } else if (rawId === "inject:landcover-grass") {
            setPaint(id, "fill-color", "#0c2b22");
            setPaint(id, "fill-opacity", 0.68);
          } else if (rawId === "inject:landcover-wetland") {
            setPaint(id, "fill-color", "#0b2738");
            setPaint(id, "fill-opacity", 0.74);
          } else if (rawId === "inject:landcover-wetland-pattern") {
            setPaint(id, "fill-pattern", WETLAND_HATCH_DARK_ID);
            setPaint(id, "fill-opacity", 0.86);
          } else if (rawId === "inject:landuse-residential") {
            setPaint(id, "fill-color", "#122030");
            setPaint(id, "fill-opacity", 0.66);
          } else if (rawId === "inject:pedestrian-plaza") {
            setPaint(id, "fill-color", "#17293c");
            setPaint(id, "fill-opacity", 0.82);
          } else if (rawId === "inject:landuse-civic") {
            setPaint(id, "fill-color", buildCivicLanduseColorExpr(false));
            setPaint(id, "fill-opacity", 0.88);
          } else if (DARK_BASEMAP_PAINT[rawId]) {
            Object.entries(DARK_BASEMAP_PAINT[rawId]!).forEach(([k, v]) => setPaint(id, k, v));
          }
        }
      }
      continue;
    }
    if (layer.type === "line") {
      if (rawId === "inject:park-outline") {
        setVis(id, !showSat);
        setPaint(id, "line-color", street ? "#84bd7f" : "#1f5e4d");
        continue;
      }
      if (rawId === "inject:highway-minor-casing") {
        setPaint(id, "line-color", showSat ? "rgba(4,9,16,0.72)" : street ? "#b4c1cf" : "#050b12");
        continue;
      }
      if (rawId === "inject:road-pedestrian") {
        setPaint(id, "line-color", showSat ? "rgba(241,245,249,0.52)" : street ? "#cbd5e1" : "#355a7d");
        continue;
      }
      if (rawId === "inject:metro-rail") {
        setPaint(id, "line-color", showSat ? "#38bdf8" : street ? "#0284c7" : "#22d3ee");
        setPaint(id, "line-opacity", showSat ? 0.82 : street ? 0.72 : 0.74);
        continue;
      }
      if (rawId === "boundary_3" || rawId === "railway_transit_dashline" || rawId === "tunnel_motorway_inner" || rawId === "tunnel_motorway_casing") {
        setPaint(id, "line-opacity", 1);
      }
      const roadMap = showSat ? SATELLITE_ROAD_PAINTS[rawId] : street ? STREET_ROAD_PAINTS[rawId] : DARK_BASEMAP_PAINT[rawId];
      if (roadMap) Object.entries(roadMap).forEach(([k, v]) => setPaint(id, k, v));
      continue;
    }
    if (layer.type === "symbol") {
      setPaint(id, "text-halo-color", halo);
      setPaint(id, "text-halo-blur", 0);
      setPaint(id, "text-halo-width", showSat ? 2.1 : 1.9);
      if (rawId === "inject:poi-major" || rawId === "inject:poi-local") {
        setPaint(id, "text-color", buildPoiColorExpr(street && !showSat));
      } else if (rawId === "inject:poi-transit") {
        setPaint(id, "text-color", street ? "#0369a1" : "#67e8f9");
      } else if (rawId === "inject:waterway-label" || rawId.startsWith("water_name")) {
        setPaint(id, "text-color", street ? "#0369a1" : "#67e8f9");
      } else if (rawId === "inject:airport") {
        setPaint(id, "text-color", street ? "#0f766e" : "#7dd3fc");
      } else if (rawId === "inject:housenumber") {
        setPaint(id, "text-color", street ? "#334155" : "#bae6fd");
      } else if (rawId.includes("motorway")) {
        setPaint(id, "text-color", street ? "#92400e" : "#fde68a");
      } else if (rawId.includes("state")) {
        setPaint(id, "text-color", street ? "#475569" : "#7dd3fc");
      } else {
        setPaint(id, "text-color", street ? "#0f172a" : "#f1f5f9");
      }
    }
  }

  applyCameraLightAndSky(ownedMap, effectiveMode, scopeMode);
  syncTerrainForLayerState(ownedMap, nextMode, flat, terrainBlocked);
}
