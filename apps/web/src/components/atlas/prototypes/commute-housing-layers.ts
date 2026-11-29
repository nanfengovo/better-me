import type {
  CommuteLegKind,
  CommuteMode,
  CommuteRouteQuote,
  HousingCandidate,
  HousingCandidateStatus,
  PersonalAnchor,
  PersonalAnchorKind,
  SweetSpotZone,
} from "@better-me/opportunities";
import type { LayerSpecification } from "maplibre-gl";
import { isValidLngLat } from "./user-location";

export type GeoJsonPointGeometry = {
  type: "Point";
  coordinates: [number, number];
};

export type GeoJsonLineStringGeometry = {
  type: "LineString";
  coordinates: [number, number][];
};

export type GeoJsonPolygonGeometry = {
  type: "Polygon";
  coordinates: [number, number][][];
};

export type CommuteRouteLegFeature = {
  type: "Feature";
  properties: {
    kind: "leg";
    legKind: CommuteLegKind;
    label: string;
    color: string;
    isWalk: boolean;
    durationMinutes: number;
    distanceMeters: number;
  };
  geometry: GeoJsonLineStringGeometry;
};

export type CommuteRouteStopFeature = {
  type: "Feature";
  properties: {
    kind: "stop";
    label: string;
    color: string;
    legKind: CommuteLegKind;
  };
  geometry: GeoJsonPointGeometry;
};

export type CommuteRouteFeatureCollection = {
  type: "FeatureCollection";
  features: Array<CommuteRouteLegFeature | CommuteRouteStopFeature>;
};

export type PersonalAnchorFeature = {
  type: "Feature";
  id: string;
  properties: {
    anchorId: string;
    label: string;
    kind: PersonalAnchorKind;
    active: boolean;
    badgeText: string;
    mapLabel: string;
    color: string;
  };
  geometry: GeoJsonPointGeometry;
};

export type PersonalAnchorsFeatureCollection = {
  type: "FeatureCollection";
  features: PersonalAnchorFeature[];
};

export type SweetSpotRingFeature = {
  type: "Feature";
  properties: {
    featureKind: "zone-ring";
    zoneId: string;
    radiusMeters: number;
    selected: boolean;
    withinTargetLimit: boolean;
  };
  geometry: GeoJsonPolygonGeometry;
};

export type SweetSpotCenterFeature = {
  type: "Feature";
  id: string;
  properties: {
    featureKind: "zone-center";
    zoneId: string;
    rank: number;
    name: string;
    summaryLabel: string;
    selected: boolean;
    withinTargetLimit: boolean;
  };
  geometry: GeoJsonPointGeometry;
};

export type SweetSpotsFeatureCollection = {
  type: "FeatureCollection";
  features: Array<SweetSpotRingFeature | SweetSpotCenterFeature>;
};

export type HousingCandidateFeature = {
  type: "Feature";
  id: string;
  properties: {
    housingId: string;
    title: string;
    communityName: string;
    rentLabel: string;
    mapLabel: string;
    status: HousingCandidateStatus;
    selected: boolean;
    color: string;
    sortKey: number;
  };
  geometry: GeoJsonPointGeometry;
};

export type HousingCandidatesFeatureCollection = {
  type: "FeatureCollection";
  features: HousingCandidateFeature[];
};

export const EMPTY_FEATURE_COLLECTION: {
  type: "FeatureCollection";
  features: never[];
} = {
  type: "FeatureCollection",
  features: [],
};

const EARTH_RADIUS_METERS = 6_378_137;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const LEG_KIND_COLORS: Readonly<Record<CommuteLegKind, string>> = {
  walk: "#64748B",
  metro: "#0EA5E9",
  bus: "#0EA5E9",
  cycle: "#10B981",
  drive: "#6366F1",
};

const MODE_FALLBACK_LEG: Readonly<Record<CommuteMode, { legKind: CommuteLegKind; color: string; isWalk: boolean }>> = {
  transit: { legKind: "metro", color: "#0EA5E9", isWalk: false },
  cycling: { legKind: "cycle", color: "#10B981", isWalk: false },
  driving: { legKind: "drive", color: "#6366F1", isWalk: false },
  walking: { legKind: "walk", color: "#64748B", isWalk: true },
};

const ANCHOR_KIND_STYLES: Readonly<Record<PersonalAnchorKind, { badgeText: string; color: string }>> = {
  home: { badgeText: "🏠 住处", color: "#38BDF8" },
  "rental-candidate": { badgeText: "🔑 备选房", color: "#F59E0B" },
  "partner-work": { badgeText: "💼 伴侣工作地", color: "#A855F7" },
  custom: { badgeText: "📍 参照点", color: "#14B8A6" },
};

const HOUSING_STATUS_COLORS: Readonly<Record<HousingCandidateStatus, string>> = {
  signed: "#10B981",
  visited: "#F59E0B",
  eliminated: "#94A3B8",
  shortlisted: "#EC4899",
};

function sanitizeCoordinates(coords: readonly [number, number][] | undefined): [number, number][] {
  if (!coords?.length) return [];
  const valid: [number, number][] = [];
  for (const pt of coords) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const lng = pt[0];
    const lat = pt[1];
    if (isValidLngLat(lng, lat)) {
      valid.push([lng, lat]);
    }
  }
  return valid;
}

function buildGeodesicRing(
  longitude: number,
  latitude: number,
  radiusMeters: number,
  steps = 48,
): [number, number][] {
  if (!isValidLngLat(longitude, latitude)) return [];
  const safeRadius = Math.max(100, Math.min(20_000, Number.isFinite(radiusMeters) ? radiusMeters : 1000));
  const safeSteps = Math.max(16, Math.min(96, Math.floor(steps)));
  const latRad = latitude * DEG_TO_RAD;
  const cosLat = Math.max(0.05, Math.cos(latRad));
  const dLat = (safeRadius / EARTH_RADIUS_METERS) * RAD_TO_DEG;
  const dLng = (safeRadius / (EARTH_RADIUS_METERS * cosLat)) * RAD_TO_DEG;
  const ring: [number, number][] = [];
  for (let index = 0; index < safeSteps; index++) {
    const theta = (index / safeSteps) * Math.PI * 2;
    const lng = Math.max(-180, Math.min(180, longitude + dLng * Math.cos(theta)));
    const lat = Math.max(-85, Math.min(85, latitude + dLat * Math.sin(theta)));
    ring.push([Number(lng.toFixed(7)), Number(lat.toFixed(7))]);
  }
  if (ring.length < 3) return [];
  ring.push([ring[0]![0], ring[0]![1]]);
  return ring;
}

export function buildCommuteRouteGeoJson(
  route: CommuteRouteQuote | null | undefined,
): CommuteRouteFeatureCollection {
  if (!route) return EMPTY_FEATURE_COLLECTION;
  const features: CommuteRouteFeatureCollection["features"] = [];
  const seenStops = new Set<string>();
  let emittedLeg = false;

  const pushStop = (labelRaw: string | undefined, coord: [number, number] | undefined, color: string, legKind: CommuteLegKind) => {
    const label = labelRaw?.trim();
    if (!label || !coord) return;
    const key = `${label}:${coord[0].toFixed(5)},${coord[1].toFixed(5)}`;
    if (seenStops.has(key)) return;
    seenStops.add(key);
    features.push({
      type: "Feature",
      properties: {
        kind: "stop",
        label,
        color,
        legKind,
      },
      geometry: {
        type: "Point",
        coordinates: coord,
      },
    });
  };

  for (const leg of route.legs) {
    const coords = sanitizeCoordinates(leg.coordinates);
    if (coords.length < 2) continue;
    emittedLeg = true;
    const color = leg.lineColor && HEX_COLOR_RE.test(leg.lineColor)
      ? leg.lineColor
      : LEG_KIND_COLORS[leg.kind];
    features.push({
      type: "Feature",
      properties: {
        kind: "leg",
        legKind: leg.kind,
        label: leg.label,
        color,
        isWalk: leg.kind === "walk",
        durationMinutes: leg.durationMinutes,
        distanceMeters: leg.distanceMeters,
      },
      geometry: {
        type: "LineString",
        coordinates: coords,
      },
    });
    pushStop(leg.fromStop, coords[0], color, leg.kind);
    pushStop(leg.toStop, coords[coords.length - 1], color, leg.kind);
  }

  if (!emittedLeg) {
    const polylineCoords = sanitizeCoordinates(route.polyline);
    if (polylineCoords.length >= 2) {
      const fallback = MODE_FALLBACK_LEG[route.mode];
      features.push({
        type: "Feature",
        properties: {
          kind: "leg",
          legKind: fallback.legKind,
          label: route.mode,
          color: fallback.color,
          isWalk: fallback.isWalk,
          durationMinutes: route.durationMinutes,
          distanceMeters: route.distanceMeters,
        },
        geometry: {
          type: "LineString",
          coordinates: polylineCoords,
        },
      });
    }
  }

  return { type: "FeatureCollection", features };
}

export function buildPersonalAnchorsGeoJson(
  anchors: readonly PersonalAnchor[] | undefined,
  activeAnchorId?: string,
): PersonalAnchorsFeatureCollection {
  if (!anchors?.length) return EMPTY_FEATURE_COLLECTION;
  const features: PersonalAnchorFeature[] = [];
  for (const anchor of anchors) {
    const { longitude, latitude } = anchor.coordinates;
    if (!isValidLngLat(longitude, latitude)) continue;
    const style = ANCHOR_KIND_STYLES[anchor.kind] ?? ANCHOR_KIND_STYLES.custom;
    const trimmedLabel = anchor.label.trim();
    features.push({
      type: "Feature",
      id: anchor.id,
      properties: {
        anchorId: anchor.id,
        label: anchor.label,
        kind: anchor.kind,
        active: Boolean(activeAnchorId && anchor.id === activeAnchorId),
        badgeText: style.badgeText,
        mapLabel: trimmedLabel ? `${style.badgeText} · ${trimmedLabel}` : style.badgeText,
        color: style.color,
      },
      geometry: {
        type: "Point",
        coordinates: [longitude, latitude],
      },
    });
  }
  return { type: "FeatureCollection", features };
}

export function buildSweetSpotsGeoJson(
  zones: readonly SweetSpotZone[] | undefined,
  selectedId?: string,
): SweetSpotsFeatureCollection {
  if (!zones?.length) return EMPTY_FEATURE_COLLECTION;
  const features: SweetSpotsFeatureCollection["features"] = [];
  for (const zone of zones) {
    const { longitude, latitude } = zone.coordinates;
    if (!isValidLngLat(longitude, latitude)) continue;
    const selected = Boolean(selectedId && zone.id === selectedId);
    const ring = buildGeodesicRing(longitude, latitude, zone.radiusMeters);
    if (ring.length >= 4) {
      features.push({
        type: "Feature",
        properties: {
          featureKind: "zone-ring",
          zoneId: zone.id,
          radiusMeters: zone.radiusMeters,
          selected,
          withinTargetLimit: zone.withinTargetLimit,
        },
        geometry: {
          type: "Polygon",
          coordinates: [ring],
        },
      });
    }
    const shortName = zone.name.split(" · ")[0] ?? zone.name;
    features.push({
      type: "Feature",
      id: zone.id,
      properties: {
        featureKind: "zone-center",
        zoneId: zone.id,
        rank: zone.rank,
        name: zone.name,
        summaryLabel: `TOP${zone.rank} ${shortName} · ≤${zone.maxCommuteMinutes}m`,
        selected,
        withinTargetLimit: zone.withinTargetLimit,
      },
      geometry: {
        type: "Point",
        coordinates: [longitude, latitude],
      },
    });
  }
  return { type: "FeatureCollection", features };
}

export function buildHousingCandidatesGeoJson(
  items: readonly HousingCandidate[] | undefined,
  selectedId?: string,
): HousingCandidatesFeatureCollection {
  if (!items?.length) return EMPTY_FEATURE_COLLECTION;
  const features: HousingCandidateFeature[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    if (!item.coordinates) continue;
    const { longitude, latitude } = item.coordinates;
    if (!isValidLngLat(longitude, latitude)) continue;
    const selected = Boolean(selectedId && item.id === selectedId);
    const color = HOUSING_STATUS_COLORS[item.status] ?? HOUSING_STATUS_COLORS.shortlisted;
    const statusPriority = item.status === "signed"
      ? -10_000
      : item.status === "visited"
        ? -5_000
        : item.status === "eliminated"
          ? 5_000
          : 0;
    features.push({
      type: "Feature",
      id: item.id,
      properties: {
        housingId: item.id,
        title: item.title,
        communityName: item.communityName,
        rentLabel: `¥${item.monthlyRentCny}/月`,
        mapLabel: `${item.communityName} · ¥${item.monthlyRentCny}`,
        status: item.status,
        selected,
        color,
        sortKey: (selected ? -100_000 : 0) + statusPriority + index,
      },
      geometry: {
        type: "Point",
        coordinates: [longitude, latitude],
      },
    });
  }
  return { type: "FeatureCollection", features };
}

export function buildCommuteHousingMapLibreLayers(options: {
  light: boolean;
  background: string;
  hasGlyphs: boolean;
}): { underlayLayers: LayerSpecification[]; overlayLayers: LayerSpecification[] } {
  const { light, background, hasGlyphs } = options;

  const underlayLayers: LayerSpecification[] = [
    {
      id: "commute-isochrone-fill",
      type: "fill",
      source: "commute-isochrones",
      paint: {
        "fill-color": ["coalesce", ["get", "fillColor"], "#0EA5E9"],
        "fill-opacity": ["coalesce", ["get", "fillOpacity"], 0.14],
      },
    },
    {
      id: "commute-isochrone-stroke",
      type: "line",
      source: "commute-isochrones",
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": ["coalesce", ["get", "strokeColor"], "#0284C7"],
        "line-width": 1.5,
        "line-dasharray": [3, 2],
        "line-opacity": 0.78,
      },
    },
    {
      id: "housing-sweet-spot-fill",
      type: "fill",
      source: "housing-sweet-spots",
      filter: ["==", ["get", "featureKind"], "zone-ring"],
      paint: {
        "fill-color": ["case", ["boolean", ["get", "withinTargetLimit"], true], "#10B981", "#F59E0B"],
        "fill-opacity": ["case", ["boolean", ["get", "selected"], false], 0.24, 0.12],
      },
    },
    {
      id: "housing-sweet-spot-stroke",
      type: "line",
      source: "housing-sweet-spots",
      filter: ["==", ["get", "featureKind"], "zone-ring"],
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": [
          "case",
          ["boolean", ["get", "withinTargetLimit"], true],
          light ? "#059669" : "#34D399",
          light ? "#D97706" : "#FBBF24",
        ],
        "line-width": ["case", ["boolean", ["get", "selected"], false], 2.5, 1.6],
        "line-dasharray": [4, 2.5],
        "line-opacity": ["case", ["boolean", ["get", "selected"], false], 0.95, 0.78],
      },
    },
  ];

  const overlayLayers: LayerSpecification[] = [
    {
      id: "commute-route-casing",
      type: "line",
      source: "commute-route",
      filter: ["==", ["get", "kind"], "leg"],
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": light ? "#ffffff" : "#07131e",
        "line-width": ["case", ["boolean", ["get", "isWalk"], false], 5, 7.5],
        "line-opacity": 0.88,
      },
    },
    {
      id: "commute-route-line",
      type: "line",
      source: "commute-route",
      filter: ["all", ["==", ["get", "kind"], "leg"], ["!=", ["get", "isWalk"], true]],
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": ["coalesce", ["get", "color"], "#0EA5E9"],
        "line-width": 4.5,
        "line-opacity": 0.96,
      },
    },
    {
      id: "commute-route-walk-line",
      type: "line",
      source: "commute-route",
      filter: ["==", ["get", "isWalk"], true],
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": ["coalesce", ["get", "color"], "#64748B"],
        "line-width": 3,
        "line-dasharray": [1.8, 1.8],
        "line-opacity": 0.94,
      },
    },
    {
      id: "commute-route-stops",
      type: "circle",
      source: "commute-route",
      filter: ["==", ["get", "kind"], "stop"],
      paint: {
        "circle-radius": 5,
        "circle-color": "#ffffff",
        "circle-stroke-color": ["coalesce", ["get", "color"], "#0EA5E9"],
        "circle-stroke-width": 2.4,
        "circle-pitch-alignment": "viewport",
      },
    },
    ...(hasGlyphs
      ? [
          {
            id: "commute-route-stop-labels",
            type: "symbol" as const,
            source: "commute-route",
            minzoom: 11.2,
            filter: ["==", ["get", "kind"], "stop"],
            layout: {
              "text-field": ["get", "label"],
              "text-size": 10.5,
              "text-font": ["Noto Sans Regular"],
              "text-offset": [0, 1.05],
              "text-anchor": "top",
              "text-padding": 4,
              "text-optional": true,
            },
            paint: {
              "text-color": light ? "#0f172a" : "#e2f3ff",
              "text-halo-color": background,
              "text-halo-width": 2,
            },
          } as LayerSpecification,
        ]
      : []),
    {
      id: "housing-sweet-spot-points",
      type: "circle",
      source: "housing-sweet-spots",
      filter: ["==", ["get", "featureKind"], "zone-center"],
      paint: {
        "circle-radius": ["case", ["boolean", ["get", "selected"], false], 10, 7.5],
        "circle-color": ["case", ["boolean", ["get", "withinTargetLimit"], true], "#10B981", "#F59E0B"],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": ["case", ["boolean", ["get", "selected"], false], 2.5, 1.8],
        "circle-opacity": 0.96,
        "circle-pitch-alignment": "viewport",
      },
    },
    ...(hasGlyphs
      ? [
          {
            id: "housing-sweet-spot-labels",
            type: "symbol" as const,
            source: "housing-sweet-spots",
            filter: ["==", ["get", "featureKind"], "zone-center"],
            layout: {
              "text-field": ["get", "summaryLabel"],
              "text-size": 11,
              "text-font": ["Noto Sans Regular"],
              "text-offset": [0, 1.25],
              "text-anchor": "top",
              "text-padding": 5,
              "text-max-width": 14,
              "text-optional": true,
            },
            paint: {
              "text-color": light ? "#065f46" : "#a7f3d0",
              "text-halo-color": background,
              "text-halo-width": 2.1,
            },
          } as LayerSpecification,
        ]
      : []),
    {
      id: "housing-candidate-halos",
      type: "circle",
      source: "housing-candidates",
      paint: {
        "circle-radius": ["case", ["boolean", ["get", "selected"], false], 16, 11.5],
        "circle-color": ["get", "color"],
        "circle-opacity": ["case", ["boolean", ["get", "selected"], false], 0.28, 0.14],
        "circle-stroke-color": ["get", "color"],
        "circle-stroke-width": ["case", ["boolean", ["get", "selected"], false], 2, 1],
        "circle-stroke-opacity": 0.78,
        "circle-pitch-alignment": "viewport",
      },
    },
    {
      id: "housing-candidate-points",
      type: "circle",
      source: "housing-candidates",
      paint: {
        "circle-radius": ["case", ["boolean", ["get", "selected"], false], 8.5, 6.5],
        "circle-color": ["get", "color"],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": ["case", ["boolean", ["get", "selected"], false], 2.4, 1.6],
        "circle-opacity": ["case", ["==", ["get", "status"], "eliminated"], 0.65, 0.98],
        "circle-pitch-alignment": "viewport",
      },
    },
    ...(hasGlyphs
      ? [
          {
            id: "housing-candidate-labels",
            type: "symbol" as const,
            source: "housing-candidates",
            minzoom: 10.5,
            layout: {
              "text-field": ["get", "mapLabel"],
              "text-size": 11,
              "text-font": ["Noto Sans Regular"],
              "text-offset": [0, 1.15],
              "text-anchor": "top",
              "text-padding": 5,
              "text-max-width": 14,
              "symbol-sort-key": ["get", "sortKey"],
              "text-optional": true,
            },
            paint: {
              "text-color": light ? "#831843" : "#fbcfe8",
              "text-halo-color": background,
              "text-halo-width": 2.1,
            },
          } as LayerSpecification,
        ]
      : []),
    {
      id: "personal-anchor-halos",
      type: "circle",
      source: "personal-anchors",
      paint: {
        "circle-radius": ["case", ["boolean", ["get", "active"], false], 17, 12],
        "circle-color": ["coalesce", ["get", "color"], "#38BDF8"],
        "circle-opacity": ["case", ["boolean", ["get", "active"], false], 0.30, 0.16],
        "circle-stroke-color": ["coalesce", ["get", "color"], "#38BDF8"],
        "circle-stroke-width": ["case", ["boolean", ["get", "active"], false], 2, 1.2],
        "circle-stroke-opacity": 0.85,
        "circle-pitch-alignment": "viewport",
      },
    },
    {
      id: "personal-anchor-points",
      type: "circle",
      source: "personal-anchors",
      paint: {
        "circle-radius": ["case", ["boolean", ["get", "active"], false], 9, 7],
        "circle-color": ["coalesce", ["get", "color"], "#38BDF8"],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2.2,
        "circle-opacity": 0.98,
        "circle-pitch-alignment": "viewport",
      },
    },
    ...(hasGlyphs
      ? [
          {
            id: "personal-anchor-labels",
            type: "symbol" as const,
            source: "personal-anchors",
            layout: {
              "text-field": ["coalesce", ["get", "mapLabel"], ["get", "badgeText"]],
              "text-size": 11.5,
              "text-font": ["Noto Sans Regular"],
              "text-offset": [0, 1.25],
              "text-anchor": "top",
              "text-padding": 4,
              "text-max-width": 14,
              "text-optional": true,
            },
            paint: {
              "text-color": light ? "#0c4a6e" : "#e0f2fe",
              "text-halo-color": background,
              "text-halo-width": 2.2,
            },
          } as LayerSpecification,
        ]
      : []),
  ];

  return { underlayLayers, overlayLayers };
}
