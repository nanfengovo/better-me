import type { LayerSpecification, Map as MapLibreMap } from "maplibre-gl";

// Blend the cartographic palette into pavement, kerbs and planting beds
// as the projection reaches the street. Flat maps retain their full contrast.
const surfaces: Record<string, string> = {
  water: "#427e83", waterway: "#52888a",
  park: "#639057", landuse_park: "#658f5b", landcover_wood: "#426e49", landcover_grass: "#819c70",
  "inject:park": "#628d51", "inject:park-outline": "#557a44",
  "inject:landcover-grass": "#819c70", "inject:landcover-wetland": "#619486",
  "inject:landuse-residential": "#b3b4aa", landuse_residential: "#aeb3a7",
  "inject:pedestrian-plaza": "#cccabc", road_area_pier: "#a9a49a",
  "inject:highway-minor-casing": "#ded8c9",
  "inject:metro-rail": "#297f87", railway_transit: "#4e737d",
  highway_major_casing: "#d8d2c5", highway_motorway_casing: "#d2cbb9",
  highway_major_inner: "#64696c", highway_major_subtle: "#747876",
  highway_motorway_inner: "#595e62", highway_motorway_subtle: "#636a6d",
  highway_minor: "#777a79", highway_path: "#aea89a",
  building: "#a49d8e",
};

const civic = ["match", ["get", "class"],
  "hospital", "#c2b2a9", ["school", "university", "college", "kindergarten"], "#bdb7a7",
  ["commercial", "retail"], "#bbb7ae", "industrial", "#a3a5a6", "parking", "#888d8d",
  "track", "#ac806d", "playground", "#bfab83", ["recreation_ground", "pitch", "stadium"], "#62865d", "cemetery", "#798f66", "#c9c2b4"];

const blend = (start: unknown, end: unknown, streetZoom = 15) =>
  ["interpolate", ["linear"], ["zoom"], 12.5, start, streetZoom, end];
const underground = ["==", ["get", "brunnel"], "tunnel"];
const roofLevel = 13.35;

export function citySurface(id: string, property: string, value: unknown, day = true) {
  if (!id.startsWith("basemap:")) return value;
  const key = id.slice(8);
  // Never nest a zoom expression from the style (e.g. the separate street-accent pass).
  if (property === "line-opacity" && typeof value === "number") {
    if (key === "boundary_3" || /^tunnel_motorway_(inner|casing)$/.test(key)) return blend(value, 0, roofLevel);
    if (key === "waterway") return blend(value, ["case", ["==", ["get", "class"], "river"], 0, value], roofLevel);
    if (key === "inject:metro-rail" || /^railway(_transit)?(_dashline)?$/.test(key)) {
      return blend(value, ["case", underground, 0, .26], roofLevel);
    }
  }
  if (property !== "fill-color" && property !== "line-color") return value;
  if (property === "line-color" && key === "inject:road-pedestrian") {
    const surface = ["get", "surface"];
    return blend(value, ["case",
      ["match", surface, ["unpaved", "dirt", "earth", "sand", "gravel", "fine_gravel"], true, false], day ? "#ab9275" : "#776858",
      ["==", ["coalesce", ["get", "subclass"], ["get", "class"]], "cycleway"], day ? "#90a49a" : "#62827e",
      day ? "#d0c6b1" : "#7c8693"], 16.5);
  }
  const color = day ? (key === "inject:landuse-civic" ? civic : surfaces[key]) : value;
  if (!color || (!day && typeof value !== "string")) return value;
  // Tunnels in the source can cross a river. Fade both the casing and
  // centreline under the surface, while keeping bridges legible.
  const road = property === "line-color" && (key.startsWith("highway_") || key.startsWith("inject:highway-"));
  if (!day && !road) return value;
  if (road && typeof value === "string") {
    // A narrow map can fit a whole skyscraper as early as z14. Finish
    // hiding tunnel lines before that, keeping surface streets and bridges.
    const openAir = (tone: string) => ["case", underground, "rgba(0,0,0,0)", tone];
    return ["interpolate", ["linear"], ["zoom"], 12.5, value,
      roofLevel, openAir(value), 15, openAir(String(color))];
  }
  return blend(value, color);
}

/** Only change the provider's labels when crossing an angle threshold.
 * Office, commute and personal labels are outside the provider layers. */
export function perspectiveLabels(map: MapLibreMap, layers: readonly LayerSpecification[], flat: () => boolean,
  hasScene: () => boolean = () => true) {
  const labels = layers.flatMap(layer => {
    if (layer.type !== "symbol" || !layer.id.startsWith("basemap:")) return [];
    const street = layer["source-layer"] === "transportation_name" && !layer.id.includes("shield");
    return [{ id: layer.id, street, text: layer.paint?.["text-opacity"] ?? 1,
      icon: layer.layout?.["icon-image"] ? layer.paint?.["icon-opacity"] ?? 1 : undefined }];
  });
  let previous = 0;
  return () => {
    const pitch = map.getPitch();
    // Hold the current label density during a transient mesh hand-off.
    const visible = hasScene() || (previous > 0 && map.isMoving?.());
    const level = flat() || !visible || map.getZoom() < 13.2 || pitch < 41 ? 0 : pitch < 55 ? 1 : 2;
    if (level === previous) return;
    for (const { id, street, text, icon } of labels) {
      const threshold = street ? 2 : 1;
      if ((level >= threshold) === (previous >= threshold) || !map.getLayer(id)) continue;
      map.setPaintProperty(id, "text-opacity", level >= threshold ? 0 : text);
      if (icon !== undefined) map.setPaintProperty(id, "icon-opacity", level >= threshold ? 0 : icon);
    }
    previous = level;
  };
}
