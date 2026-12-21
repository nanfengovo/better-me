import type { StyleSpecification } from "maplibre-gl";
import { ATLAS_BASEMAPS, attributionHtml, type AtlasBasemapConfig } from "../basemaps";
import { bilingualTextField } from "./basemap-layer-refiner";

type VectorProvider = Extract<AtlasBasemapConfig, { type: "vector-style" }>;

// A slow style document need not remove street and building geometry. Stay on the
// configured provider. Never switch an offline, self-hosted or custom source to a public one.
export function localVectorStyle(provider: VectorProvider, light: boolean): StyleSpecification | undefined {
  if (!ATLAS_BASEMAPS.some(item => item.type === "vector-style" && item.id === provider.id &&
    item.id.startsWith("openfreemap-") && item.styleUrl === provider.styleUrl)) return;
  const source = "openmaptiles";
  return {
    version: 8,
    sources: { [source]: { type: "vector", url: "https://tiles.openfreemap.org/planet", attribution: attributionHtml(provider) } },
    layers: [
      { id: "water", type: "fill", source, "source-layer": "water", paint: { "fill-color": light ? "#93c6eb" : "#092340" } },
      { id: "park", type: "fill", source, "source-layer": "park", paint: { "fill-color": light ? "#cfe6c4" : "#163733" } },
      { id: "building", type: "fill", source, "source-layer": "building", minzoom: 12,
        paint: { "fill-color": light ? "#d7d5ce" : "#24374a" } },
      { id: "highway_minor", type: "line", source, "source-layer": "transportation", minzoom: 7,
        filter: ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": light ? "#ffffff" : "#384c64",
          "line-width": ["interpolate", ["exponential", 1.55], ["zoom"], 7, 0.55,
            14, ["match", ["get", "class"], ["motorway", "trunk", "primary"], 3.8, ["secondary", "tertiary"], 2.7, ["minor", "service", "track"], 1.7, 0.65],
            19, ["match", ["get", "class"], ["motorway", "trunk", "primary"], 30, ["secondary", "tertiary"], 22, "minor", 15, ["service", "track"], 9, 4]] } },
      { id: "highway-name-major", type: "symbol", source, "source-layer": "transportation_name", minzoom: 12,
        layout: { "symbol-placement": "line", "text-field": bilingualTextField(true), "text-size": 12 },
        paint: { "text-color": light ? "#36516a" : "#dce9ef" } },
      { id: "label_city", type: "symbol", source, "source-layer": "place",
        filter: ["match", ["get", "class"], ["city", "town", "suburb"], true, false],
        layout: { "text-field": bilingualTextField(false), "text-size": 14, "text-padding": 12 },
        paint: { "text-color": light ? "#244160" : "#dce9ef" } },
    ],
  };
}

export async function readVectorStyle(provider: VectorProvider, light: boolean, signal: AbortSignal) {
  const fallback = localVectorStyle(provider, light);
  try {
    const response = await fetch(provider.styleUrl, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(fallback ? 2800 : 5000)]), credentials: "omit",
    });
    if (!response.ok) throw new Error("Basemap style unavailable.");
    const style = await response.json() as StyleSpecification;
    if (style.version !== 8 || !style.sources || !Array.isArray(style.layers)) throw new Error("Invalid vector style.");
    return style;
  } catch (error) {
    if (signal.aborted || !fallback) throw error;
    return fallback;
  }
}
