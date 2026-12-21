import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap } from "maplibre-gl";
import type { MapBucket } from "@better-me/opportunities";
import { citySummary, groupCities, matchesCity } from "../../city-distribution";
import { watchCamera } from "./camera-sampling";
import { OFFICE_DETAIL_ZOOM } from "./office-clusters";
import type { MapInteractionRuntimeState } from "./wheel-pipeline";

export const CITY_HIT_LAYERS = ["city-reference-halos", "city-reference-labels"];

// Anchor the badge at the largest actual city. Pixel spacing accounts for perspective and
// globe foreshortening, where a geographic radius can still leave a dense strip at the limb.
function clusterCities(map: MapLibreMap, cities: readonly MapBucket[], width: number, height: number) {
  const center = map.getCenter().lng;
  const globe = map.getProjection?.().type === "globe" && map.getZoom() < 6;
  return groupCities(cities, city => {
    const lng = city.longitude + 360 * Math.round((center - city.longitude) / 360);
    const { x, y } = map.project([lng, city.latitude]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || (width && (x < 0 || x > width)) || (height && (y < 0 || y > height))) return;
    // A back-facing city may project onto the same pixel as a visible city on a globe.
    if (globe) {
      const visible = map.unproject([x, y]);
      const dx = (visible.lng - lng) - 360 * Math.round((visible.lng - lng) / 360);
      if (Math.abs(dx) > 0.1 || Math.abs(visible.lat - city.latitude) > 0.1) return;
    }
    return { x, y };
  });
}

/** Keep job IDs on the main thread. A worker tile from the previous selection cannot
 * resolve into a different city while GeoJSONSource.setData runs asynchronously. */
export function createCityReferenceUpdater(map: MapLibreMap, runtime: MapInteractionRuntimeState, isRotationActive: () => boolean) {
  let previous: readonly MapBucket[] | undefined;
  let camera = "";
  // Vector tiles encode a numeric feature ID. Dotted strings such as 2.1
  // and 2.2 collapse to the same ID and share MapLibre's highlight state.
  let nextGroupId = 1;
  let selectedCityId: string | undefined, highlight: string | undefined;
  const active = new Set<number>();
  function paintSelection() {
    const next = new Set<number>();
    for (const [id, members] of runtime.cityGroups ?? []) {
      if ((selectedCityId || highlight) && members.some(city => matchesCity(city, selectedCityId, highlight))) next.add(id);
    }
    for (const id of active) if (!next.has(id)) {
      map.removeFeatureState?.({ source: "city-references", id }, "active");
      active.delete(id);
    }
    for (const id of next) if (!active.has(id)) {
      map.setFeatureState?.({ source: "city-references", id }, { active: true });
      active.add(id);
    }
  }
  const sync = (cities: readonly MapBucket[] | undefined, cityId?: string, job?: string) => {
    if (selectedCityId !== cityId || highlight !== job) {
      selectedCityId = cityId; highlight = job;
      paintSelection();
    }
    if (runtime.stopped || (!cities?.length && !previous?.length)) return;
    const zoom = map.getZoom();
    const center = map.getCenter();
    // Auto-rotation sets a new center every frame. Regroup at most once per degree.
    const lng = zoom < 3.5 && isRotationActive() ? Math.round(center.lng) : center.lng;
    const key = [lng, center.lat, zoom, map.getPitch(), map.getBearing(), map.getProjection?.().type, runtime.hostWidth, runtime.hostHeight].join("/");
    if (previous === cities && (key === camera || (zoom >= OFFICE_DETAIL_ZOOM && !runtime.cityGroups?.size))) return;
    previous = cities;
    camera = key;
    const groups = zoom >= OFFICE_DETAIL_ZOOM ? [] : clusterCities(map, cities ?? [], runtime.hostWidth, runtime.hostHeight);
    const prior = [...(runtime.cityGroups?.values() ?? [])];
    if (prior.length === groups.length && groups.every(({ cities: members }, i) =>
      members.length === prior[i]!.length && members.every((city, j) => prior[i]![j] === city))) return;
    // Unchanged groups keep working while the worker swaps tiles for other
    // groups. Never reuse a hit ID if its anchor or any member has changed.
    const byAnchor = new Map<MapBucket, { id: number; cities: MapBucket[] }>();
    for (const [id, members] of runtime.cityGroups ?? []) {
      if (members[0]) byAnchor.set(members[0], { id, cities: members });
    }
    const index = new Map<number, MapBucket[]>();
    const features = groups.map(({ cities: members }) => {
      const anchor = members[0]!;
      const last = byAnchor.get(anchor);
      const groupId = last && last.cities.length === members.length && members.every((city, j) => last.cities[j] === city)
        ? last.id
        : nextGroupId++;
      index.set(groupId, members);
      const { count: jobCount, label, radius } = citySummary(members);
      const countText = String(jobCount);
      const cityCount = members.length;
      return {
        type: "Feature" as const, id: groupId,
        geometry: { type: "Point" as const, coordinates: [anchor.longitude, anchor.latitude] },
        properties: {
          groupId, jobCount, countText, cityCount, radius, sortKey: -jobCount,
          label,
        },
      };
    });
    runtime.cityGroups = index;
    (map.getSource("city-references") as GeoJSONSource)?.setData({ type: "FeatureCollection", features });
    paintSelection();
  };
  watchCamera(map, () => sync(previous, selectedCityId, highlight), 64, () => !runtime.stopped && Boolean(previous?.length));
  // A projection switch takes effect on the next draw, even if the camera stays put.
  const redraw = () => { camera = ""; sync(previous, selectedCityId, highlight); };
  map.once("render", redraw);
  map.on("projectiontransition", () => { map.once("render", redraw); });
  return sync;
}

export function cityReferenceLayers(light: boolean): LayerSpecification[] {
  const overview = { source: "city-references", maxzoom: OFFICE_DETAIL_ZOOM };
  return [
    {
      ...overview, id: "city-selection-ring", type: "circle",
      paint: {
        "circle-pitch-alignment": "viewport", "circle-pitch-scale": "viewport",
        "circle-radius": ["+", ["get", "radius"], 7],
        "circle-color": "#33e0c4", "circle-opacity": ["case", ["boolean", ["feature-state", "active"], false], .65, 0],
        "circle-stroke-color": light ? "#00574d" : "#a0f7e8", "circle-stroke-width": 1.6,
        "circle-stroke-opacity": ["case", ["boolean", ["feature-state", "active"], false], 1, 0],
      },
    },
    {
      ...overview, id: "city-reference-halos", type: "circle",
      paint: {
        "circle-pitch-alignment": "viewport", "circle-pitch-scale": "viewport",
        "circle-radius": ["get", "radius"],
        "circle-color": ["case", [">", ["get", "cityCount"], 1], "#094c51", "#e5fffa"],
        "circle-stroke-color": ["case", [">", ["get", "cityCount"], 1], "#8de4d9", "#158478"], "circle-stroke-width": 1.8,
      },
    },
    {
      ...overview, id: "city-reference-labels", type: "symbol",
      layout: {
        "text-field": ["get", "label"], "text-size": 12, "text-font": ["Noto Sans Regular"],
        "text-variable-anchor": ["top", "bottom", "left", "right"], "text-radial-offset": ["/", ["+", ["get", "radius"], 5], 12],
        "text-padding": 3, "symbol-sort-key": ["get", "sortKey"], "text-max-width": 9,
      },
      paint: { "text-color": light ? "#143c46" : "#dcfff7", "text-halo-color": light ? "#fffaf0" : "#08121c", "text-halo-width": 2 },
    },
    {
      ...overview, id: "city-reference-counts", type: "symbol",
      layout: {
        "text-field": ["get", "countText"], "text-size": 13, "text-font": ["Noto Sans Regular"],
        "text-allow-overlap": true, "text-padding": 8,
      },
      paint: { "text-color": ["case", [">", ["get", "cityCount"], 1], "#ffffff", "#0c383e"] },
    },
  ];
}
