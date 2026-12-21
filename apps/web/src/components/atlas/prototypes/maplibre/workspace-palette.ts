import type { Map } from "maplibre-gl";
import { getWorkspaceTheme } from "../../../../themes/workspace-theme";
import type { AtlasPrototypeProps } from "../types";
import { applyCameraLightAndSky, type MapLayerMode } from "../maplibre-styles";
import { OFFICE_VOLUME } from "./building-depth";
import { applyCommutePalette, applyMapLayerMode, applyOverviewPalette } from "./layer-mode-controller";

export function mapPalette(visual: AtlasPrototypeProps["visual"], light = visual?.theme === "light") {
  return getWorkspaceTheme(visual?.workspaceThemeId)[light ? "light" : "dark"];
}

export function paintRegion(map: Map, props: AtlasPrototypeProps, layer: MapLayerMode, id: string) {
  const global = props.mode === "global";
  const colors = mapPalette(props.visual, layer === "street");
  const base = global ? colors.borderStrong : colors.surfaceSoft;
  if (map.getLayer?.("regions")) map.setPaintProperty("regions", global ? "fill-color" : "fill-extrusion-color",
    id ? ["case", ["==", ["get", "id"], id], colors.accent, base] : base);
}

/** Repaint the existing style. Camera, loaded tiles, custom models and feature state stay owned by the current map. */
export function applyAtlasAppearance(map: Map, props: AtlasPrototypeProps, layer: MapLayerMode,
  realImagery: boolean, terrainBlocked: boolean, satelliteBlocked: boolean, customBuildings: boolean) {
  const flat = props.visual?.viewMode === "flat";
  const day = layer === "street";
  if (realImagery) applyMapLayerMode(map, layer, props.mode, flat, terrainBlocked, satelliteBlocked, customBuildings);
  else {
    if (!props.visual?.background) applyOverviewPalette(map, props.mode, flat, day);
    else applyCommutePalette(map, day);
    applyCameraLightAndSky(map, layer, props.mode);
  }
  const colors = mapPalette(props.visual, day);
  const paint = (id: string, name: string, value: unknown) => {
    if (map.getLayer?.(id)) map.setPaintProperty(id, name as Parameters<Map["setPaintProperty"]>[1], value as Parameters<Map["setPaintProperty"]>[2]);
  };
  // Data-driven grade, route, and housing colors carry their own meanings.
  const group = [">", ["get", "cityCount"], 1];
  paint("city-reference-halos", "circle-color", ["case", group, colors.action, colors.accentSoft]);
  paint("city-reference-halos", "circle-stroke-color", ["case", group, colors.railMarker, colors.accent]);
  paint("city-reference-counts", "text-color", ["case", group, colors.onAction, colors.accent]);
  paint("city-selection-ring", "circle-color", colors.focus);
  paint("city-selection-ring", "circle-stroke-color", colors.railMarker);
  paint("office-groups", "circle-color", colors.action);
  paint("office-groups", "circle-stroke-color", colors.railMarker);
  paint("office-group-counts", "text-color", colors.onAction);
  paint("office-points", "circle-color", ["case", [">", ["get", "stackCount"], 1], colors.action, ["get", "color"]]);
  paint("bucket-stack-markers", "circle-color", colors.action);
  paint("bucket-stack-markers", "circle-stroke-color", colors.railMarker);
  paint("bucket-stack-glow", "circle-color", colors.accent);
  paint("bucket-selection", "circle-color", colors.accent);
  paint("bucket-selection", "circle-stroke-color", colors.accent);
  paint("bucket-stack-labels", "text-color", colors.onAction);
  paint("bucket-stack-labels", "text-halo-color", colors.action);
  for (const id of ["bucket-labels", "bucket-detail-labels", "local-name", "local-grid-coordinates"]) {
    paint(id, "text-color", colors.text);
    paint(id, "text-halo-color", colors.surface);
  }
  paint("local-border", "line-color", colors.textMuted);
  paint("local-area", "fill-color", colors.accent);
  paint("bucket-cores", "circle-stroke-color", ["match", ["get", "grade"], "building", colors.text, day ? colors.surface : colors.railMarker]);
  paint("bucket-glow", "circle-opacity", day ? 0.18 : 0.30);
  paint("bucket-stack-glow", "circle-opacity", ["interpolate", ["linear"], ["zoom"], 1, day ? 0.14 : 0.24, 12.5, day ? 0.18 : 0.30, 15, 0.02]);
  paint("admin-highlight-casing", "line-color", colors.canvas);
  paint("admin-highlight-stroke", "line-color", ["coalesce", ["get", "color"], colors.accent]);
  paint("admin-highlight-fill", "fill-color", ["coalesce", ["get", "fillColor"], day ? "rgba(2,132,199,0.06)" : "rgba(0,240,255,0.08)"]);
  paint("radar-radius", "fill-color", colors.accent);
  paint("radar-edge", "line-color", colors.accent);
  paint(OFFICE_VOLUME, "fill-extrusion-color", colors.accent);
  paintRegion(map, props, layer, props.selectedRegionId ?? "");
}
