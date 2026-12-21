import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { activeMapFocus } from "../../map-focus";
import { mapBucketGrade } from "../../map-frame";
import { buildingElevations, lngLatToMercatorXY, type BuildingFeatureInput } from "../buildings3d/mercator-camera-math";
import { landmarkForPolygon, landmarkMaterialSeed } from "../buildings3d/city-landmarks";
import { BUILDING_HEIGHT_EXPR } from "../maplibre-styles";
import type { AtlasPrototypeProps } from "../types";
import { MIN_OFFICE_FRAME_ZOOM, officeFrame, type OfficePoint, type OfficeVolume } from "./office-frame";

export { officeFrame, type OfficePoint, type OfficeVolume } from "./office-frame";

export const OFFICE_VOLUME = "atlas-office-volume";
export const OFFICE_GROUND = "atlas-office-ground";
const rawBase: ExpressionSpecification = ["to-number", ["coalesce", ["get", "render_min_height"], ["get", "min_height"], 0], 0];
const base: ExpressionSpecification = ["max", 0, rawBase];
export const volumeFilter: FilterSpecification = ["all",
  ["any", ["has", "render_height"], ["has", "height"]],
  ["!", ["match", ["to-string", ["get", "hide_3d"]], ["true", "1"], true, false]],
  [">", BUILDING_HEIGHT_EXPR, base],
];

// Zoom must be the outer interpolate input. Scale podiums and suspended sections together.
function reveal(value: ExpressionSpecification): ExpressionSpecification {
  return ["interpolate", ["linear"], ["zoom"], 13, 0, 15, value];
}
export const volumeBase = reveal(base);
export const volumeHeight = reveal(BUILDING_HEIGHT_EXPR);
export const selectionHeight = reveal(["+", BUILDING_HEIGHT_EXPR, 0.25]);

export function officePoint(props: AtlasPrototypeProps): OfficePoint | undefined {
  if (props.visual?.viewMode === "flat") return;
  const focus = activeMapFocus(props.focus, props.selectedJobId);
  if (focus) {
    if (!focus.jobId || focus.positionBasis === "city-reference") return;
    return focus.precision === "manual" || focus.precision === "address" ? focus : undefined;
  }
  if (!props.selectedBucketId) return;
  const bucket = props.buckets.find(item => item.id === props.selectedBucketId);
  if (!bucket || bucket.positionBasis === "city-reference" || bucket.precision === "city" ||
    (props.selectedJobId && !bucket.jobIds?.includes(props.selectedJobId))) return;
  if (["address", "building"].includes(mapBucketGrade(bucket))) return bucket;
}

function inRing({ longitude: x, latitude: y }: OfficePoint, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    const ax = a[0]!, ay = a[1]!, bx = b[0]!, by = b[1]!;
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function inFootprint(point: OfficePoint, rings: number[][][]) {
  if (!rings[0] || !inRing(point, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) if (inRing(point, rings[i]!)) return false;
  return true;
}

// An OMT feature can pack unrelated buildings with the same height into a MultiPolygon.
// Do not colour its neighbours, a courtyard, or an approximate nearest address.
export function officeFootprints(point: OfficePoint, buildings: BuildingFeatureInput[]) {
  const seen = new Set<string>();
  const features = [];
  let height = 0;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  let landmarkSeed = -1;
  for (const { id, geometry, properties } of buildings) {
    const elevation = buildingElevations(properties);
    if (!elevation) continue;
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const coordinates of polygons) {
      if (!inFootprint(point, coordinates)) continue;
      const { top, bottom } = elevation;
      const outer = coordinates[0]!;
      const asset = landmarkForPolygon(id, outer);
      if (asset) landmarkSeed = landmarkMaterialSeed(asset);
      const key = JSON.stringify([top, bottom, coordinates]);
      if (seen.has(key)) continue;
      seen.add(key);
      for (const vertex of outer) {
        west = Math.min(west, vertex[0]!);
        east = Math.max(east, vertex[0]!);
        south = Math.min(south, vertex[1]!);
        north = Math.max(north, vertex[1]!);
      }
      features.push({ type: "Feature" as const, properties: { height: top, min_height: bottom },
        geometry: { type: "Polygon" as const, coordinates } });
      height = Math.max(height, top);
    }
  }
  const latitude = (north + south) / 2;
  const diameter = Math.hypot((east - west) * Math.cos(latitude * Math.PI / 180), north - south) * 40075016.69 / 360;
  const center = { longitude: (west + east) / 2, latitude };
  // A courtyard or the gap between wings is a valid framing centre but not a point on the office.
  const needsAnchor = landmarkSeed < 0 && features.some(feature => !inFootprint(center, feature.geometry.coordinates));
  const officePin = { longitude: point.longitude, latitude: point.latitude };
  const volume: OfficeVolume | null = height ? { ...center, height, diameter, ...(landmarkSeed > 1 ? { landmarkSeed } : { officePin }),
    ...(needsAnchor ? { streetAnchor: officePin } : {}) } : null;
  return { volume, landmarkSeed, data: { type: "FeatureCollection" as const, features } };
}

export function fitOfficeZoom(volume: OfficeVolume, width: number, viewportHeight: number) {
  const { latitude, height, diameter } = officeFrame(volume);
  const metres = 40075016.69 * Math.cos(latitude * Math.PI / 180);
  // The camera targets the base. Reserve room above it for the roof, and fit the
  // footprint at every bearing, including a long, low building seen on a phone.
  const pxPerMetre = Math.min(width * 0.68 / diameter, viewportHeight * 0.33 / (height + diameter / 2));
  const fit = Math.log2(metres * pxPerMetre / 512);
  return Math.min(17.2, Math.max(MIN_OFFICE_FRAME_ZOOM, fit));
}

/** At grazing angles MapLibre may miss the transparent ground fill. Test
 * only loaded tiles containing the point, with the exact style predicate.
 * Never use the visible roof in front of the pin as an address. */
function officeSourceHits(map: MapLibreMap, point: OfficePoint): BuildingFeatureInput[] {
  const filter = map.getFilter?.(OFFICE_GROUND);
  if (filter === undefined || !map.getSource("basemap:openmaptiles")) return [];
  const [x, y] = lngLatToMercatorXY(point.longitude, point.latitude);
  const hits = map.querySourceFeatures("basemap:openmaptiles", { sourceLayer: "building", filter });
  return hits.filter(hit => {
    const tile = (hit as { tile?: { x: number; y: number; z: number } }).tile;
    if (tile) {
      const count = 2 ** tile.z;
      const dx = Math.abs(x * count - tile.x - 0.5);
      if (Math.min(dx, count - dx) > .50001 || Math.abs(y * count - tile.y - .5) > .50001) return false;
    }
    return hit.geometry.type === "Polygon" || hit.geometry.type === "MultiPolygon";
  }) as BuildingFeatureInput[];
}

export function officeVolumeUpdater(map: MapLibreMap, report: (value: OfficeVolume | null) => void,
  markModel?: (seed: number) => void) {
  let previous = "";
  let confirmedSelection: string | undefined;
  let confirmedInDetail = false;
  return (props: AtlasPrototypeProps) => {
    const source = map.getSource<GeoJSONSource>(OFFICE_VOLUME);
    const zoom = map.getZoom(), point = officePoint(props);
    const selection = point && JSON.stringify([props.selectedJobId, props.selectedBucketId, props.focus?.jobId, point.longitude, point.latitude]);
    const visible = source && point && zoom >= 13 && map.getBounds().contains([point.longitude, point.latitude]);
    const sameOffice = visible && selection === confirmedSelection;
    // A short viewport can frame a tower at a coarser tile level which omits
    // its crown or entire footprint. Retain only an exact, still-visible selection.
    if (sameOffice && zoom < 14 && confirmedInDetail) return;
    let match: ReturnType<typeof officeFootprints> | undefined;
    if (visible && zoom >= 13.5) {
      // Query the ground fill, never whatever roof happens to occlude the marker in perspective.
      const hits = map.queryRenderedFeatures(map.project([point.longitude, point.latitude]), { layers: [OFFICE_GROUND] })
        .filter(hit => hit.geometry.type === "Polygon" || hit.geometry.type === "MultiPolygon") as BuildingFeatureInput[];
      match = officeFootprints(point, hits);
      if (!match.volume && map.getPitch() >= 60) match = officeFootprints(point, officeSourceHits(map, point));
    }
    if (!match?.volume && sameOffice && (zoom < 14 || map.isSourceLoaded?.("basemap:openmaptiles") === false)) return;
    confirmedSelection = match?.volume ? selection : undefined;
    confirmedInDetail = Boolean(match?.volume) && zoom >= 14;
    const key = match?.volume ? match.landmarkSeed + JSON.stringify(match.data) : "";
    if (previous === key) {
      if (!sameOffice && match?.volume) report(match.volume);
      return; // A new pin can hit the same outline. setData would schedule another idle event.
    }
    previous = key;
    markModel?.(match ? match.landmarkSeed : -1);
    source?.setData(match?.data ?? { type: "FeatureCollection", features: [] });
    report(match?.volume ?? null);
  };
}
