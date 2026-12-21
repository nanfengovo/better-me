import type { FilterSpecification, LayerSpecification } from "maplibre-gl";
import {
  MINOR_ROAD_CASING_WIDTH_EXPR,
  buildCivicLanduseColorExpr,
  buildPoiColorExpr,
} from "../maplibre-styles";
import { bilingualTextField } from "./basemap-layer-refiner";

// OMT commonly stores a sidewalk as class=path, subclass=footway. The line
// already follows the surveyed path, including offsets from the carriageway.
const walkingLines = ["pedestrian", "footway", "sidewalk", "path", "steps", "cycleway"];
const walkingAreas = ["pedestrian", "footway", "sidewalk", "square", "plaza"];
const atGrade: FilterSpecification = ["all",
  ["!", ["match", ["get", "brunnel"], ["bridge", "tunnel", "ford"], true, false]],
  ["==", ["to-number", ["get", "layer"], 0], 0],
  ["==", ["to-number", ["get", "level"], 0], 0],
  ["!", ["match", ["to-string", ["get", "indoor"]], ["yes", "true", "1"], true, false]],
];

export function buildOpenMapTilesSupplements(
  source: string,
  existingLayers: LayerSpecification[],
  hasGlyphs: boolean,
  hasSprite: boolean,
  light: boolean,
) {
  const hasLayer = (id: string, sourceLayer?: string) =>
    existingLayers.some((layer) => layer.id === id || (sourceLayer && "source-layer" in layer && layer["source-layer"] === sourceLayer));
  const underlayLayers: LayerSpecification[] = [];
  const plazaLayers: LayerSpecification[] = [];
  const minorRoadCasingLayers: LayerSpecification[] = [];
  const groundLineLayers: LayerSpecification[] = [];
  const overlaySymbolLayers: LayerSpecification[] = [];
  const haloColor = light ? "rgba(255,255,255,0.96)" : "rgba(6,14,22,0.96)";

  const existingRes = existingLayers.find((layer) => layer.id === "landuse_residential");
  if (!existingRes || (existingRes.maxzoom !== undefined && existingRes.maxzoom <= 12)) {
    underlayLayers.push({
      id: "basemap:inject:landuse-residential",
      type: "fill",
      source,
      "source-layer": "landuse",
      minzoom: 9,
      filter: ["all", ["match", ["geometry-type"], ["MultiPolygon", "Polygon"], true, false], ["==", ["get", "class"], "residential"]],
      paint: {
        "fill-color": light ? "#eae6dc" : "#122030",
        "fill-opacity": light ? 0.65 : 0.66,
      },
    } as LayerSpecification);
  }

  if (!hasLayer("landcover_grass")) {
    underlayLayers.push({
      id: "basemap:inject:landcover-grass",
      type: "fill",
      source,
      "source-layer": "landcover",
      minzoom: 10.2,
      filter: ["all", ["match", ["geometry-type"], ["MultiPolygon", "Polygon"], true, false], ["match", ["get", "class"], ["grass", "meadow"], true, false]],
      paint: {
        "fill-color": light ? "#cfe8bd" : "#0c2b22",
        "fill-opacity": light ? 0.72 : 0.68,
      },
    } as LayerSpecification);
  }

  if (!hasLayer("landcover_wood")) {
    underlayLayers.push({
      id: "basemap:landcover_wood", type: "fill", source, "source-layer": "landcover",
      minzoom: 10,
      filter: ["all", ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], true, false],
        ["match", ["get", "class"], ["wood", "forest"], true, false]],
      paint: { "fill-color": light ? "#b8dca6" : "#0f2e24", "fill-opacity": 0.76 },
    });
  }

  if (!hasLayer("landcover_wetland")) {
    underlayLayers.push({
      id: "basemap:inject:landcover-wetland",
      type: "fill",
      source,
      "source-layer": "landcover",
      minzoom: 8,
      filter: ["all", ["match", ["geometry-type"], ["MultiPolygon", "Polygon"], true, false], ["==", ["get", "class"], "wetland"]],
      paint: {
        "fill-color": light ? "#d2e8ee" : "#0b2738",
        "fill-opacity": light ? 0.78 : 0.74,
      },
    } as LayerSpecification);
  }

  const education = ["school", "university", "college", "kindergarten"];
  const civicClasses = [...(hasLayer("landuse_school") ? [] : education), "hospital", "commercial", "retail",
    "industrial", "parking", "recreation_ground", "pitch", "track", "playground", "stadium", "cemetery"]
    .filter(kind => !hasLayer("landuse_" + kind));
  if (civicClasses.length) {
    underlayLayers.push({
      id: "basemap:inject:landuse-civic",
      type: "fill",
      source,
      "source-layer": "landuse",
      minzoom: 10.8,
      filter: ["match", ["get", "class"], civicClasses, true, false],
      paint: {
        "fill-color": buildCivicLanduseColorExpr(light),
        "fill-opacity": light ? 0.68 : 0.88,
      },
    } as LayerSpecification);
  }

  if (!hasLayer("park", "park")) {
    underlayLayers.push({
      id: "basemap:inject:park",
      type: "fill",
      source,
      "source-layer": "park",
      minzoom: 8,
      filter: ["match", ["geometry-type"], ["MultiPolygon", "Polygon"], true, false],
      paint: {
        "fill-color": light ? "#c6e5b5" : "#0e332a",
        "fill-opacity": light ? 0.8 : 0.82,
      },
    } as LayerSpecification);
  }

  if (!hasLayer("park_outline")) {
    underlayLayers.push({
      id: "basemap:inject:park-outline",
      type: "line",
      source,
      "source-layer": "park",
      minzoom: 10.5,
      filter: ["match", ["geometry-type"], ["MultiPolygon", "Polygon"], true, false],
      paint: {
        "line-color": light ? "#84bd7f" : "#1f5e4d",
        "line-width": ["interpolate", ["linear"], ["zoom"], 10.5, 0.6, 15, 1.3],
        "line-opacity": 0.72,
      },
    } as LayerSpecification);
  }

  if (!hasLayer("road_area_pattern")) {
    plazaLayers.push({
      id: "basemap:inject:pedestrian-plaza",
      type: "fill",
      source,
      "source-layer": "transportation",
      minzoom: 13.5,
      filter: ["all", atGrade, ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], true, false],
        ["match", ["coalesce", ["get", "subclass"], ["get", "class"]], walkingAreas, true, false]],
      paint: {
        "fill-color": light ? "#e3ddd1" : "#17293c",
        "fill-opacity": light ? 0.84 : 0.82,
      },
    } as LayerSpecification);
  }

  if (!hasLayer("road_minor_casing")) {
    minorRoadCasingLayers.push({
      id: "basemap:inject:highway-minor-casing",
      type: "line",
      source,
      "source-layer": "transportation",
      minzoom: 12.2,
      filter: ["all", ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false], ["match", ["get", "class"], ["minor", "service", "track"], true, false]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": light ? "#b4c1cf" : "#050b12",
        "line-width": MINOR_ROAD_CASING_WIDTH_EXPR,
        "line-opacity": 0.9,
      },
    } as LayerSpecification);
  }

  if (!hasLayer("road_path_pedestrian")) {
    groundLineLayers.push({
      id: "basemap:inject:road-pedestrian",
      type: "line",
      source,
      "source-layer": "transportation",
      minzoom: 13.5,
      filter: ["all", atGrade, ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false],
        ["match", ["coalesce", ["get", "subclass"], ["get", "class"]], walkingLines, true, false]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": light ? "#cbd5e1" : "#355a7d",
        "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 13.5, 0.7, 15.5, 1.3, 17.5, 3.2, 19, 7],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 13.5, 0, 15, 0.5, 16.5, 0.92],
        "line-blur": 0.2,
      },
    } as LayerSpecification);
  }

  const existingTransit = existingLayers.find((layer) => layer.id === "railway_transit");
  if (!existingTransit || (existingTransit.minzoom ?? 0) > 13) {
    groundLineLayers.push({
      id: "basemap:inject:metro-rail",
      type: "line",
      source,
      "source-layer": "transportation",
      minzoom: 11,
      maxzoom: existingTransit?.minzoom ?? 16,
      filter: ["all", ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false], ["match", ["get", "class"], ["transit", "subway", "light_rail"], true, false]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": light ? "#0284c7" : "#22d3ee",
        "line-dasharray": [3, 2],
        "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.1, 14, 2.0, 16, 2.8],
        "line-opacity": light ? 0.72 : 0.74,
      },
    } as LayerSpecification);
  }

  if (!hasGlyphs) return { underlayLayers, plazaLayers, minorRoadCasingLayers, groundLineLayers, overlaySymbolLayers };

  if (!hasLayer("waterway_line_label")) {
    overlaySymbolLayers.push({
      id: "basemap:inject:waterway-label",
      type: "symbol",
      source,
      "source-layer": "waterway",
      minzoom: 10.5,
      filter: ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false],
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 260,
        "text-field": bilingualTextField(true),
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 10.5, 11, 16, 13.5],
        "text-max-width": 8,
      },
      paint: {
        "text-color": light ? "#0369a1" : "#67e8f9",
        "text-halo-color": haloColor,
        "text-halo-width": 1.9,
        "text-halo-blur": 0,
      },
    } as LayerSpecification);
  }

  if (hasSprite && !hasLayer("airport", "aerodrome_label")) {
    overlaySymbolLayers.push({
      id: "basemap:inject:airport",
      type: "symbol",
      source,
      "source-layer": "aerodrome_label",
      minzoom: 9.5,
      filter: ["has", "iata"],
      layout: {
        "icon-image": "airport_11",
        "icon-size": 1.05,
        "text-anchor": "top",
        "text-offset": [0, 0.55],
        "text-field": bilingualTextField(false),
        "text-font": ["Noto Sans Regular"],
        "text-size": 12,
        "text-optional": true,
        "text-padding": 3,
      },
      paint: {
        "text-color": light ? "#0f766e" : "#7dd3fc",
        "text-halo-color": haloColor,
        "text-halo-width": 1.9,
        "text-halo-blur": 0,
      },
    } as LayerSpecification);
  }

  if (!hasLayer("poi_transit") && !hasLayer("poi_r1")) {
    const transitIconLayout = hasSprite
      ? {
          "icon-image": [
            "match",
            ["coalesce", ["get", "subclass"], ["get", "class"]],
            ["subway", "metro"], "railway_metro",
            ["tram", "light_rail"], "railway_light",
            ["bus", "bus_station", "bus_stop"], "bus",
            ["ferry", "ferry_terminal"], "ferry",
            ["airport", "aerodrome"], "airport_11",
            "railway",
          ],
          "icon-size": 1.0,
          "text-anchor": "left",
          "text-offset": [0.75, 0],
        }
      : { "text-anchor": "center" };

    overlaySymbolLayers.push({
      id: "basemap:inject:poi-transit",
      type: "symbol",
      source,
      "source-layer": "poi",
      minzoom: 11,
      filter: ["any",
        ["match", ["get", "class"], ["airport", "rail", "subway", "railway", "ferry"], true, false],
        ["all", [">=", ["zoom"], 17], ["==", ["get", "class"], "bus"]],
      ],
      layout: {
        ...transitIconLayout,
        "text-field": bilingualTextField(false),
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 11, 11, 15.5, 13],
        "text-max-width": 9,
        "text-padding": 9,
      },
      paint: {
        "text-color": light ? "#0369a1" : "#67e8f9",
        "text-halo-color": haloColor,
        "text-halo-width": 1.9,
        "text-halo-blur": 0,
      },
    } as LayerSpecification);

    const poiColorExpr = buildPoiColorExpr(light);
    const poiIconLayout = hasSprite
      ? {
          "icon-image": [
            "match",
            ["coalesce", ["get", "subclass"], ["get", "class"]],
            ["university", "college"], "college",
            "school", "school",
            ["hospital", "clinic"], "hospital",
            "library", "library",
            ["museum", "gallery"], "museum",
            ["park", "national_park", "reserve"], "park",
            "garden", "garden",
            ["cafe", "coffee"], "cafe",
            ["restaurant", "food_court"], "restaurant",
            "fast_food", "fast_food",
            ["hotel", "motel", "hostel", "lodging"], "lodging",
            ["bank", "atm"], "bank",
            ["townhall", "town_hall", "government"], "town_hall",
            ["shop", "mall", "supermarket", "department_store"], "shop",
            ["parking", "underground"], "parking",
            ["commercial", "office"], "building",
            "circle_11",
          ],
          "icon-size": 0.9,
          "text-anchor": "top",
          "text-offset": [0, 0.55],
        }
      : { "text-anchor": "center" };

    overlaySymbolLayers.push({
      id: "basemap:inject:poi-major",
      type: "symbol",
      source,
      "source-layer": "poi",
      minzoom: 16,
      filter: [
        "all",
        ["match", ["geometry-type"], ["MultiPoint", "Point"], true, false],
        ["!", ["match", ["get", "class"], ["airport", "bus", "rail", "subway", "railway", "ferry"], true, false]],
        ["<", ["coalesce", ["get", "rank"], 99], 8],
      ],
      layout: {
        ...poiIconLayout,
        "text-field": bilingualTextField(false),
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 12.5, 11, 16.5, 13],
        "text-max-width": 9,
        "text-padding": 3.5,
      },
      paint: {
        "text-opacity": ["interpolate", ["linear"], ["zoom"], 16, 0, 16.6, 0.94],
        "icon-opacity": ["interpolate", ["linear"], ["zoom"], 16, 0, 16.6, 0.94],
        "text-color": poiColorExpr,
        "text-halo-color": haloColor,
        "text-halo-width": 1.9,
        "text-halo-blur": 0,
      },
    } as LayerSpecification);

    overlaySymbolLayers.push({
      id: "basemap:inject:poi-local",
      type: "symbol",
      source,
      "source-layer": "poi",
      minzoom: 17.4,
      filter: [
        "all",
        ["match", ["geometry-type"], ["MultiPoint", "Point"], true, false],
        ["!", ["match", ["get", "class"], ["airport", "bus", "rail", "subway", "railway", "ferry"], true, false]],
        [">=", ["coalesce", ["get", "rank"], 99], 8],
      ],
      layout: {
        ...poiIconLayout,
        "text-field": bilingualTextField(false),
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 14.2, 10.5, 17, 12.2],
        "text-max-width": 8.5,
        "text-padding": 4,
      },
      paint: {
        "text-opacity": ["interpolate", ["linear"], ["zoom"], 17.4, 0, 18.0, 0.94],
        "icon-opacity": ["interpolate", ["linear"], ["zoom"], 17.4, 0, 18.0, 0.94],
        "text-color": poiColorExpr,
        "text-halo-color": haloColor,
        "text-halo-width": 1.8,
        "text-halo-blur": 0,
      },
    } as LayerSpecification);
  }

  if (!hasLayer("housenumber", "housenumber")) {
    overlaySymbolLayers.push({
      id: "basemap:inject:housenumber",
      type: "symbol",
      source,
      "source-layer": "housenumber",
      minzoom: 18.1,
      layout: {
        "text-field": ["to-string", ["get", "housenumber"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 15.2, 10.5, 18.5, 12.5],
        "text-padding": 3,
      },
      paint: {
        "text-opacity": ["interpolate", ["linear"], ["zoom"], 18.1, 0, 18.7, 0.94],
        "text-color": light ? "#334155" : "#bae6fd",
        "text-halo-color": haloColor,
        "text-halo-width": 1.8,
        "text-halo-blur": 0,
      },
    } as LayerSpecification);
  }

  return { underlayLayers, plazaLayers, minorRoadCasingLayers, groundLineLayers, overlaySymbolLayers };
}
