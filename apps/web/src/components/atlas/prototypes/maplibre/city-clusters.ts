import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap } from "maplibre-gl";
import type { MapBucket } from "@better-me/opportunities";
import { isValidLngLat } from "../user-location";
import { watchCamera } from "./camera-sampling";
import { OFFICE_DETAIL_ZOOM } from "./office-clusters";
import type { MapInteractionRuntimeState } from "./wheel-pipeline";

export const CITY_HIT_LAYERS = ["city-reference-halos", "city-reference-labels"];

export function mappableCities(cities: readonly MapBucket[] = []) {
  return cities.filter(city => city.jobCount > 0 && isValidLngLat(city.longitude, city.latitude))
    .sort((a, b) => b.jobCount - a.jobCount || a.id.localeCompare(b.id));
}

type Group = { x: number; y: number; cities: MapBucket[] };

// Anchor the badge at the largest actual city. Pixel spacing accounts for perspective and
// globe foreshortening, where a geographic radius can still leave a dense strip at the limb.
function clusterCities(map: MapLibreMap, cities: readonly MapBucket[], width: number, height: number) {
  const spacing = 76;
  const cells = new Map<string, Group[]>();
  const groups: Group[] = [];
  const center = map.getCenter().lng;
  const globe = map.getProjection?.().type === "globe" && map.getZoom() < 6;
  for (const city of cities) {
    const lng = city.longitude + 360 * Math.round((center - city.longitude) / 360);
    const { x, y } = map.project([lng, city.latitude]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || (width && (x < 0 || x > width)) || (height && (y < 0 || y > height))) continue;
    // A back-facing city may project onto the same pixel as a visible city on a globe.
    if (globe) {
      const visible = map.unproject([x, y]);
      const dx = (visible.lng - lng) - 360 * Math.round((visible.lng - lng) / 360);
      if (Math.abs(dx) > 0.1 || Math.abs(visible.lat - city.latitude) > 0.1) continue;
    }
    const col = Math.floor(x / spacing);
    const row = Math.floor(y / spacing);
    let nearest: Group | undefined;
    let distance = spacing;
    for (let i = col - 1; i <= col + 1; i++) {
      for (let j = row - 1; j <= row + 1; j++) {
        for (const group of cells.get(`${i},${j}`) ?? []) {
          const gap = Math.hypot(group.x - x, group.y - y);
          if (gap < distance) { nearest = group; distance = gap; }
        }
      }
    }
    if (nearest) {
      nearest.cities.push(city);
    } else {
      const group = { x, y, cities: [city] };
      const cell = `${col},${row}`;
      cells.set(cell, [...(cells.get(cell) ?? []), group]);
      groups.push(group);
    }
  }
  return groups;
}

/** Keep job IDs on the main thread. A worker tile from the previous selection cannot
 * resolve into a different city while GeoJSONSource.setData runs asynchronously. */
export function createCityReferenceUpdater(map: MapLibreMap, runtime: MapInteractionRuntimeState, isRotationActive: () => boolean) {
  let previous: readonly MapBucket[] | undefined;
  let camera = "";
  let revision = 0;
  const sync = (cities: readonly MapBucket[] | undefined) => {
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
    const byAnchor = new Map<MapBucket, { id: string; cities: MapBucket[] }>();
    for (const [id, members] of runtime.cityGroups ?? []) {
      if (members[0]) byAnchor.set(members[0], { id, cities: members });
    }
    const index = new Map<string, MapBucket[]>();
    revision++;
    const features = groups.map(({ cities: members }, i) => {
      const anchor = members[0]!;
      const last = byAnchor.get(anchor);
      const groupId = last && last.cities.length === members.length && members.every((city, j) => last.cities[j] === city)
        ? last.id
        : `${revision}.${i}`;
      index.set(groupId, members);
      const jobs = new Set<string>();
      for (const member of members) for (const id of member.jobIds) jobs.add(id);
      const jobCount = jobs.size;
      const countText = String(jobCount);
      const cityCount = members.length;
      const radius = Math.max(15, countText.length * 4 + 7);
      return {
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [anchor.longitude, anchor.latitude] },
        properties: {
          groupId, jobCount, countText, cityCount, radius, sortKey: -jobCount,
          label: cityCount > 1 ? `${anchor.label}等 ${cityCount} 处` : anchor.label,
        },
      };
    });
    runtime.cityGroups = index;
    (map.getSource("city-references") as GeoJSONSource)?.setData({ type: "FeatureCollection", features });
  };
  watchCamera(map, () => sync(previous), 64, () => !runtime.stopped && Boolean(previous?.length));
  // A projection switch takes effect on the next draw, even if the camera stays put.
  const redraw = () => { camera = ""; sync(previous); };
  map.once("render", redraw);
  map.on("projectiontransition", () => { map.once("render", redraw); });
  return sync;
}

export function cityReferenceLayers(light: boolean): LayerSpecification[] {
  const overview = { source: "city-references", maxzoom: OFFICE_DETAIL_ZOOM };
  return [
    {
      ...overview, id: "city-reference-halos", type: "circle",
      paint: {
        "circle-pitch-alignment": "viewport", "circle-pitch-scale": "viewport",
        "circle-radius": ["get", "radius"],
        "circle-color": ["case", [">", ["get", "cityCount"], 1], "#ffc14d", "#ffe5a4"],
        "circle-stroke-color": light ? "#85520e" : "#fff3cd", "circle-stroke-width": 1.7,
      },
    },
    {
      ...overview, id: "city-reference-labels", type: "symbol",
      layout: {
        "text-field": ["get", "label"], "text-size": 12, "text-font": ["Noto Sans Regular"],
        "text-variable-anchor": ["top", "bottom", "left", "right"], "text-radial-offset": ["/", ["+", ["get", "radius"], 5], 12],
        "text-padding": 3, "symbol-sort-key": ["get", "sortKey"], "text-max-width": 9,
      },
      paint: { "text-color": light ? "#533308" : "#ffeaaf", "text-halo-color": light ? "#fffaf0" : "#08121c", "text-halo-width": 2 },
    },
    {
      ...overview, id: "city-reference-counts", type: "symbol",
      layout: {
        "text-field": ["get", "countText"], "text-size": 13, "text-font": ["Noto Sans Regular"],
        "text-allow-overlap": true, "text-padding": 8,
      },
      paint: { "text-color": "#372004" },
    },
  ];
}
