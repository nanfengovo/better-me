import type { WorkspaceThemeId } from "../../../themes/workspace-theme";
import type { CSSProperties } from "react";
import type {
  CommuteRouteQuote,
  HousingCandidate,
  IsochroneFeatureCollection,
  MapBucket,
  PersonalAnchor,
  SweetSpotZone,
} from "@better-me/opportunities";
import type { AtlasBasemapConfig } from "./basemaps";
import type { AtlasCameraSession } from "./camera-session";
import type { AtlasMapFocus } from "../map-focus";
import type { AdminBoundaryHighlight } from "../admin-boundary-service";
import type { AtlasMapGeometry } from "./map-performance";
import type { NearbyCompanyHit, UserGeolocationFix } from "./user-location";

export type AtlasMode = "global" | "domestic";
export type AtlasRegionSelection = { id: string; name: string; countryCode?: string };
export type AtlasCamera = { zoom: number; center: [longitude: number, latitude: number]; pitch: number; bearing: number };
export type AtlasMapLens = "jobs" | "commute" | "housing";

export type AtlasCommuteHousingOverlay = {
  lens: AtlasMapLens;
  isochrones?: IsochroneFeatureCollection | null;
  activeRoute?: CommuteRouteQuote | null;
  anchors?: readonly PersonalAnchor[];
  activeAnchorId?: string;
  sweetSpots?: readonly SweetSpotZone[];
  selectedSweetSpotId?: string;
  housingCandidates?: readonly HousingCandidate[];
  selectedHousingId?: string;
  pickingMode?: { kind: "anchor" | "housing"; label: string } | null;
};

export type AtlasPrototypeProps = {
  mode: AtlasMode;
  buckets: readonly MapBucket[];
  cityReferences?: readonly MapBucket[];
  selectedCityId?: string;
  highlightedJobId?: string;
  onPreviewCities?: (cities?: readonly MapBucket[]) => void;
  onReturnToDistribution?: () => void;
  onSelectCityReference?: (id: string) => void;
  /** Same-version compute projection, never synthesized coordinates. */
  geometry?: AtlasMapGeometry;
  selectedBucketId?: string;
  selectedJobId?: string;
  selectedRegionId?: string;
  adminBoundary?: AdminBoundaryHighlight | null;
  bounds?: readonly [west: number, south: number, east: number, north: number];
  /** Caps fitBounds so a city estimate cannot zoom to building scale. */
  boundsMaxZoom?: number;
  /** Auto-frame at most once per search, so background batches never move a reading user's camera. */
  framingKey?: string;
  /** Explicit request for job bounds, even when another camera animation is running. */
  reframeRequest?: number;
  /** Explicit user reset, independent of incremental data and renderer lifetime. */
  resetRevision?: number;
  /** Undefined uses the registered default. Null explicitly selects local overview geometry only. */
  basemap?: AtlasBasemapConfig | null;
  focus?: AtlasMapFocus;
  /** Live user street/browser location emitted back to Atlas workspace for nearby job radar. */
  onUserLocationChange?: (fix: UserGeolocationFix | null) => void;
  /** Surrounding real companies discovered near active street or scanned viewport center. */
  nearbyCompanies?: readonly NearbyCompanyHit[];
  selectedNearbyCompanyId?: string;
  radarCenter?: {
    radiusMeters?: number;
    longitude: number;
    latitude: number;
    label?: string;
    origin?: "user-location" | "map-viewport";
  };
  /** Focus request triggered by clicking a company card in the nearby radar list. */
  focusNearbyCompany?: { id: string; requestId: string; longitude: number; latitude: number };
  onSelectNearbyCompany?: (company: NearbyCompanyHit | null) => void;
  onHarvestNearbyCompanyJobs?: (company: NearbyCompanyHit) => void;
  onSearchNearbyCompanyJobs?: (company: NearbyCompanyHit) => void;
  onScanViewportArea?: (target: {
    longitude: number;
    latitude: number;
    placeLabel?: string;
    streetLabel?: string;
    road?: string;
    district?: string;
    subdistrict?: string;
  }) => void;
  /** Restore the camera when the GPU instance is rebuilt; this is not a live fly-to command. */
  initialView?: AtlasCamera;
  /** A renderer switch within the same query retains the already-framed camera. */
  restoreInitialView?: boolean;
  /** Shared by the viewport's mounted renderer and its successor for a camera handoff. */
  cameraSession?: AtlasCameraSession;
  onViewChange?: (view: AtlasCamera & { bounds: [west: number, south: number, east: number, north: number] }) => void;
  onLayerModeChange?: (mode: "satellite" | "street" | "dark") => void;
  onPick?: (bucket: MapBucket) => void;
  /** Called after a real map interaction selects an address, so the host can open its first matching job. */
  onActivateBucket?: (bucket: MapBucket) => void;
  onCountry?: (region: AtlasRegionSelection) => void;
  commuteOverlay?: AtlasCommuteHousingOverlay;
  onPickMapCoordinate?: (picked: {
    longitude: number;
    latitude: number;
    streetLabel?: string;
    cityLabel?: string;
    district?: string;
    pickId?: string;
    kind?: "anchor" | "housing";
    isEnrichment?: boolean;
  }) => void;
  onSelectHousingCandidate?: (id: string) => void;
  onSelectSweetSpot?: (id: string) => void;
  onError?: (error: Error) => void;
  onReady?: () => void;
  className?: string;
  style?: CSSProperties;
  visual?: {
    theme?: "light" | "dark";
    workspaceThemeId?: WorkspaceThemeId;
    pedestal?: boolean;
    entrance?: boolean;
    autoRotate?: boolean;
    /** A presentation-only camera/projection preference; never changes job geometry. */
    viewMode?: "flat" | "spatial";
    /** Optional initial/restored basemap layer palette ("satellite" | "street" | "dark"). */
    layerMode?: "satellite" | "street" | "dark";
    /** Keyboard activation changes the camera immediately. Reduced motion always wins. */
    animateViewChange?: boolean;
    maxDpr?: number;
    /** Three.js scene units. MapLibre uses its own physically scaled equivalent. */
    extrusion?: number;
    background?: string;
  };
};
export type Coordinate = [longitude: number, latitude: number];
export type BoundaryGeometry = { type: "Polygon"; coordinates: Coordinate[][] } | { type: "MultiPolygon"; coordinates: Coordinate[][][] };
export type BoundaryProperties = {
  id: string; name: string; nameZh: string; labelPoint: Coordinate;
  countryCode?: string | null; sourceAdm0A3?: string | string[]; sourceAdm1Codes?: string[];
};
export type BoundaryFeature = { type: "Feature"; id: string; properties: BoundaryProperties; geometry: BoundaryGeometry };
export type BoundaryCollection = { type: "FeatureCollection"; features: BoundaryFeature[] };
export type PrototypeHandle = {
  update: (props: AtlasPrototypeProps) => void;
  fit: (bounds?: AtlasPrototypeProps["bounds"]) => void;
  syncFocus: (props: AtlasPrototypeProps) => void;
  dispose: () => void;
};

export const NATURAL_EARTH_CREDIT = "Made with Natural Earth · 概略边界";
export const CHINA_BOUNDS = [73.602256, 15.775377, 134.772579, 53.569444] as const;
export const PROTOTYPE_BACKGROUND = "#081723";
export const DEFAULT_EXTRUSION = 0.16;

export function validBuckets(buckets: readonly MapBucket[]): MapBucket[] {
  return buckets.filter((bucket) => Number.isFinite(bucket.latitude) && Number.isFinite(bucket.longitude)
    && bucket.latitude >= -90 && bucket.latitude <= 90 && bucket.longitude >= -180 && bucket.longitude <= 180 && bucket.jobCount > 0);
}
export function bucketRadius(bucket: MapBucket): number { return 6 + Math.min(11, Math.log2(1 + bucket.jobCount) * 1.5); }
export function categories(bucket: MapBucket) {
  return bucket.categories.filter((category) => category.jobCount > 0 && /^#[a-fA-F0-9]{6}$/.test(category.color));
}
export function regionSelection(feature: BoundaryFeature): AtlasRegionSelection {
  return { id: feature.id, name: feature.properties.nameZh || feature.properties.name,
    ...(feature.properties.countryCode ? { countryCode: feature.properties.countryCode } : {}) };
}
const boundaryCache = new Map<string, BoundaryCollection>();

function createBoundaryAbortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  return typeof DOMException === "function"
    ? new DOMException("The operation was aborted.", "AbortError")
    : Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
}

export async function loadBoundary(mode: AtlasMode, signal: AbortSignal): Promise<BoundaryCollection> {
  if (signal.aborted) throw createBoundaryAbortError(signal);
  const asset = mode === "global" ? await import("../geo/world-countries-110m.geojson?url") : await import("../geo/china-provinces-10m.geojson?url");
  if (signal.aborted) throw createBoundaryAbortError(signal);
  const assetUrl = asset.default;
  const cacheable = !assetUrl.startsWith("/synthetic");
  const cacheKey = `${mode}:${assetUrl}`;
  if (cacheable) {
    const cached = boundaryCache.get(cacheKey);
    if (cached) return cached;
  }
  const response = await fetch(assetUrl, { signal });
  if (!response.ok) throw new Error("Local atlas boundary asset could not be loaded.");
  const value: unknown = await response.json();
  if (!value || typeof value !== "object" || !("type" in value) || value.type !== "FeatureCollection" || !("features" in value) || !Array.isArray(value.features)) throw new Error("Invalid local atlas boundary asset.");
  const collection = value as BoundaryCollection;
  if (cacheable && !signal.aborted) boundaryCache.set(cacheKey, collection);
  return collection;
}
export const prototypeFrameStyle: CSSProperties = { position: "relative", width: "100%", height: "100%", minHeight: 0, overflow: "hidden", isolation: "isolate", borderRadius: 20, background: PROTOTYPE_BACKGROUND };
export const canvasHostStyle: CSSProperties = { position: "absolute", inset: 0 };
export const creditStyle: CSSProperties = { position: "absolute", left: 18, bottom: 12, zIndex: 2, font: "10px/1.4 system-ui,sans-serif", color: "#9ab1bb", letterSpacing: ".04em", pointerEvents: "none" };
export const errorStyle: CSSProperties = { position: "absolute", inset: 0, display: "grid", placeItems: "center", padding: 32, color: "#d5e6e9", textAlign: "center", font: "13px/1.7 system-ui,sans-serif", background: "#091925e8" };
