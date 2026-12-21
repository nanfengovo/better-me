import { Marker, type FilterSpecification, type GeoJSONSource, type LayerSpecification, type Map } from "maplibre-gl";
import { activeMapFocus, createMapFocusMarker, mapFocusCameraOptions } from "../../map-focus";
import { takeCameraRequests, type AtlasCameraSession } from "../camera-session";
import { atlasFlightDuration, moveAtlasCamera } from "./camera-transition";
import type { AtlasBasemapConfig } from "../basemaps";
import type { Building3DController } from "../building-3d-scene";
import {
  EMPTY_FEATURE_COLLECTION,
  buildCommuteRouteGeoJson,
  buildHousingCandidatesGeoJson,
  buildPersonalAnchorsGeoJson,
  buildSweetSpotsGeoJson,
} from "../commute-housing-layers";
import { OFFICE_OVERVIEW, overviewPositions } from "./office-clusters";
import { createAtlasMapUpdates } from "../map-performance";
import type { MapLayerMode } from "../maplibre-styles";
import type { AtlasPrototypeProps, PrototypeHandle } from "../types";
import { radarArea } from "../radar-area";
import { buildNearbyCompaniesGeoJson, type UserGeolocationFix } from "../user-location";
import { createCityReferenceUpdater } from "./city-clusters";
import { applyAtlasAppearance, paintRegion } from "./workspace-palette";
import { globeFillZoom, wideGlobeBounds, type MapInteractionRuntimeState } from "./wheel-and-picking";
import type { MutableRefObject } from "react";

export interface CreateMapLibreHandleOptions {
  ownedMap: Map;
  mode: "global" | "domestic";
  entrance: boolean;
  provider: AtlasBasemapConfig | null;
  supportsRealImagery: boolean;
  motion: MediaQueryList;
  runtime: MapInteractionRuntimeState;
  latest: MutableRefObject<AtlasPrototypeProps>;
  cameraSession: AtlasCameraSession;
  openingFramingKey: string | undefined;
  restoreOpeningView: boolean | undefined;
  savedView: AtlasPrototypeProps["initialView"];
  initialBuckets: AtlasPrototypeProps["buckets"];
  initialBucketData: Parameters<typeof createAtlasMapUpdates>[1];
  initialGeometrySignature: string | undefined;
  initialCommuteOverlay: AtlasPrototypeProps["commuteOverlay"];
  reliefLayers: LayerSpecification[];
  coordinateStackByBucket: MutableRefObject<globalThis.Map<string, { locationCount: number; jobCount: number }>>;
  layerModeRef: MutableRefObject<MapLayerMode>;
  terrainBlockedRef: MutableRefObject<boolean>;
  satelliteBlockedRef: MutableRefObject<boolean>;
  building3dRef: MutableRefObject<Building3DController | null>;
  userFixRef: MutableRefObject<UserGeolocationFix | null>;
  pickUserLocationRef: MutableRefObject<boolean>;
  userLocationMarkerRef: MutableRefObject<Marker | null>;
  flatView: () => boolean;
  projection: () => { type: "globe" | "mercator" };
  perspective: (detail?: boolean) => { pitch: number; bearing: number };
  takeOverCamera: () => void;
  isRotationActive: () => boolean;
  stopRotation: () => void;
  rotate: () => void;
  onFocusMarkerChanged: (marker: Marker | undefined) => void;
  updateFocusLabelPlacement: (force?: boolean) => void;
  onContextLostListener: (event: Event) => void;
  onContextRestoredListener: () => void;
}

export function mountMapLibreHandleAndInitialFrame(options: CreateMapLibreHandleOptions): PrototypeHandle {
  const {
    ownedMap,
    mode,
    entrance,
    provider,
    supportsRealImagery,
    motion,
    runtime,
    latest,
    cameraSession,
    openingFramingKey,
    restoreOpeningView,
    savedView,
    initialBuckets,
    initialBucketData,
    initialGeometrySignature,
    initialCommuteOverlay,
    reliefLayers,
    coordinateStackByBucket,
    layerModeRef,
    terrainBlockedRef,
    satelliteBlockedRef,
    building3dRef,
    userFixRef,
    pickUserLocationRef,
    userLocationMarkerRef,
    flatView,
    projection,
    perspective,
    stopRotation,
    rotate,
    onFocusMarkerChanged,
    updateFocusLabelPlacement,
    onContextLostListener,
    onContextRestoredListener,
  } = options;

  let focusMarker: Marker | undefined;
  let markerSignature = "";

  const frameWideGlobe = (target?: [number, number, number, number], animate = false) => {
    const zoom = globeFillZoom(runtime.hostWidth, runtime.hostHeight);
    const center: [number, number] = target
      ? [(target[0] + target[2]) / 2, Math.max(-46, Math.min(52, (target[1] + target[3]) / 2))]
      : [105, 28];
    if (animate) moveAtlasCamera(ownedMap, { center, zoom, pitch: 0, bearing: 0 }, flatView(), motion.matches);
    else { ownedMap.stop(); ownedMap.jumpTo({ center, zoom, pitch: 0, bearing: 0 }); }
  };
  const keepInitialFrame = Boolean(savedView && restoreOpeningView && latest.current.framingKey === openingFramingKey);
  let framedSearch: string | undefined = keepInitialFrame ? openingFramingKey : undefined;
  let lastFitSignature = "";
  const fit = (bounds = latest.current.bounds, requested = false) => {
    const search = latest.current.framingKey;
    const searchToken = search ?? "__default__";
    if (runtime.userMovedForSearch !== undefined && runtime.userMovedForSearch !== searchToken) {
      runtime.userMovedForSearch = undefined;
    }
    // The overview button is also available when there are no mapped
    // results. Keep that explicit return on this camera, even after a pan.
    if (requested) {
      stopRotation();
      options.takeOverCamera();
      runtime.userMovedForSearch = undefined;
    } else if (cameraSession.pending || runtime.gestureActive || runtime.userMovedForSearch === searchToken || (search !== undefined && framedSearch === search)) {
      return;
    }
    const fitSignature = `${searchToken}|${bounds ? `${bounds[0]},${bounds[1]},${bounds[2]},${bounds[3]}` : "none"}|${latest.current.boundsMaxZoom ?? ""}`;
    if (!requested && fitSignature === lastFitSignature) return;
    lastFitSignature = fitSignature;
    if (bounds) framedSearch = search;
    if (!bounds) {
      if (!requested && userFixRef.current && userFixRef.current.source !== "ip") return;
      if (mode === "domestic") {
        const view = { center: [104, 35] as [number, number], zoom: 3.1, ...perspective() };
        if (requested) moveAtlasCamera(ownedMap, view, flatView(), motion.matches);
        else { ownedMap.stop(); ownedMap.jumpTo(view); }
      } else frameWideGlobe(undefined, requested);
      return;
    }
    const cap = Number.isFinite(latest.current.boundsMaxZoom) ? latest.current.boundsMaxZoom! : 16;
    const mutableBounds: [number, number, number, number] = [bounds[0], bounds[1], bounds[2], bounds[3]];
    if (mode === "global" && !flatView() && wideGlobeBounds(mutableBounds)) { frameWideGlobe(mutableBounds, requested); return; }
    let duration = 900;
    if (requested) {
      const c = ownedMap.getCenter();
      const center: [number, number] = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
      const pose = ownedMap.cameraForBounds?.([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { maxZoom: cap });
      if (pose?.zoom !== undefined) duration = atlasFlightDuration(ownedMap.getZoom(), pose.zoom, [c.lng, c.lat], center);
    }
    ownedMap.stop();
    ownedMap.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { padding: { top: 76, bottom: 78, left: 42, right: 48 }, duration: motion.matches || !entrance && !requested ? 0 : duration, maxZoom: Math.min(16, Math.max(1, cap)), ...perspective(true) });
  };
  const focus = (target: NonNullable<AtlasPrototypeProps["focus"]>) => {
    const camOpts = mapFocusCameraOptions(target, provider?.maxZoom ?? 22, motion.matches);
    if (!camOpts) return;
    stopRotation();
    options.takeOverCamera();
    moveAtlasCamera(ownedMap, { center: camOpts.center, zoom: camOpts.zoom, offset: camOpts.offset }, flatView(), motion.matches);
  };
  let focusedSinceMount = false;
  const syncFocus = (current: AtlasPrototypeProps) => {
    const { job, company, overview } = takeCameraRequests(cameraSession, current);
    if (!job && !company && !overview) return;
    focusedSinceMount = true;
    if (overview) { fit(current.bounds, true); return; }
    framedSearch = current.framingKey;
    if (company) {
      stopRotation();
      options.takeOverCamera();
      const zoom = Math.min(provider?.maxZoom ?? 22, Math.max(ownedMap.getZoom(), 16.2));
      moveAtlasCamera(ownedMap, { center: [company.longitude, company.latitude], zoom }, flatView(), motion.matches);
    } else if (job) focus(job);
  };
  const syncFocusedBucketLabels = (target: ReturnType<typeof activeMapFocus>, current: AtlasPrototypeProps) => {
    const setter = (ownedMap as { setFeatureState?: (feature: { source: string; id: string }, state: Record<string, unknown>) => void }).setFeatureState;
    if (!setter) return;
    for (const id of runtime.focusedFeatureIds) { try { setter.call(ownedMap, { source: "buckets", id }, { focused: false }); } catch { /* Ignore */ } }
    runtime.focusedFeatureIds = [];
    if (!target) return;
    const matchingBuckets = current.buckets.filter(
      (bucket) => (target.locationId && bucket.locationIds?.includes(target.locationId)) || (Math.abs(bucket.longitude - target.longitude) < 1e-4 && Math.abs(bucket.latitude - target.latitude) < 1e-4),
    );
    const matchingIds = new Set<string>();
    for (const bucket of matchingBuckets) {
      matchingIds.add(`core:${bucket.id}`);
      if (coordinateStackByBucket.current.has(bucket.id)) matchingIds.add(`stack:${bucket.longitude},${bucket.latitude}`);
    }
    for (const id of matchingIds) { try { setter.call(ownedMap, { source: "buckets", id }, { focused: true }); runtime.focusedFeatureIds.push(id); } catch { /* Ignore */ } }
  };
  const highlight = (current: AtlasPrototypeProps) => {
    const target = activeMapFocus(current.focus, current.selectedJobId);
    const signature = target ? JSON.stringify([target, current.visual?.theme]) : "";
    syncFocusedBucketLabels(target, current);
    if (signature === markerSignature) return;
    focusMarker?.remove();
    focusMarker = undefined;
    markerSignature = signature;
    if (target) {
      focusMarker = new Marker({ element: createMapFocusMarker(document, target, current.visual?.theme === "light"), anchor: "center", pitchAlignment: "viewport", rotationAlignment: "viewport" })
        .setLngLat([target.longitude, target.latitude]).addTo(ownedMap);
    }
    onFocusMarkerChanged(focusMarker);
    if (target) updateFocusLabelPlacement();
  };
  const updateFacts = createAtlasMapUpdates(initialBuckets, initialBucketData, {
    buckets: (data) => {
      (ownedMap.getSource("buckets") as GeoJSONSource).setData(data);
      (ownedMap.getSource(OFFICE_OVERVIEW) as GeoJSONSource).setData(overviewPositions(data));
    },
    bucketSelection: (id) => {
      ownedMap.setFilter("bucket-selection", ["all", ["==", ["get", "kind"], "core"], ["==", ["get", "bucketId"], id]]);
      if (ownedMap.getLayer("bucket-labels")) ownedMap.setFilter("bucket-labels", ["all", ["==", ["get", "kind"], "core"], ["any", ["==", ["get", "labelVisible"], true], ["==", ["get", "bucketId"], id]]]);
    },
    regionSelection: (id) => paintRegion(ownedMap, latest.current, layerModeRef.current, id),
  }, initialGeometrySignature);

  let rotating = latest.current.visual?.autoRotate === true;
  let viewMode = latest.current.visual?.viewMode ?? "spatial";
  let boundaryFilterSignature: string | null = null;
  let boundaryGeometry: unknown;
  let lastRadarCenter: AtlasPrototypeProps["radarCenter"];
  let lastNearbyCompaniesRef: AtlasPrototypeProps["nearbyCompanies"];
  let lastSelectedNearbyId: string | undefined;
  const updateCityReferences = createCityReferenceUpdater(ownedMap, runtime, options.isRotationActive);
  let lastIsochronesRef = initialCommuteOverlay?.isochrones;
  let lastActiveRouteRef = initialCommuteOverlay?.activeRoute;
  let lastSweetSpotsRef = initialCommuteOverlay?.sweetSpots;
  let lastSelectedSweetSpotId = initialCommuteOverlay?.selectedSweetSpotId;
  let lastHousingCandidatesRef = initialCommuteOverlay?.housingCandidates;
  let lastSelectedHousingId = initialCommuteOverlay?.selectedHousingId;
  let lastAnchorsRef = initialCommuteOverlay?.anchors;
  let lastActiveAnchorId = initialCommuteOverlay?.activeAnchorId;
  let lastOverlayPickingActive = Boolean(initialCommuteOverlay?.pickingMode);

  const update = (current: AtlasPrototypeProps) => {
    updateFacts(current);
    highlight(current);
    if (current.radarCenter !== lastRadarCenter) {
      lastRadarCenter = current.radarCenter;
      const source = ownedMap.getSource?.("radar-area") as GeoJSONSource | undefined;
      source?.setData(radarArea(current.radarCenter)?.data ?? { type: "FeatureCollection", features: [] });
    }
    if (current.nearbyCompanies !== lastNearbyCompaniesRef || current.selectedNearbyCompanyId !== lastSelectedNearbyId) {
      lastNearbyCompaniesRef = current.nearbyCompanies;
      lastSelectedNearbyId = current.selectedNearbyCompanyId;
      (ownedMap.getSource?.("nearby-companies") as GeoJSONSource | undefined)?.setData(buildNearbyCompaniesGeoJson(current.nearbyCompanies ?? [], current.selectedNearbyCompanyId) as Parameters<GeoJSONSource["setData"]>[0]);
    }
    const overlay = current.commuteOverlay;
    if (overlay?.isochrones !== lastIsochronesRef) {
      lastIsochronesRef = overlay?.isochrones;
      (ownedMap.getSource?.("commute-isochrones") as GeoJSONSource | undefined)?.setData((overlay?.isochrones ?? EMPTY_FEATURE_COLLECTION) as Parameters<GeoJSONSource["setData"]>[0]);
    }
    if (overlay?.activeRoute !== lastActiveRouteRef) {
      lastActiveRouteRef = overlay?.activeRoute;
      (ownedMap.getSource?.("commute-route") as GeoJSONSource | undefined)?.setData(buildCommuteRouteGeoJson(overlay?.activeRoute) as Parameters<GeoJSONSource["setData"]>[0]);
    }
    if (overlay?.sweetSpots !== lastSweetSpotsRef || overlay?.selectedSweetSpotId !== lastSelectedSweetSpotId) {
      lastSweetSpotsRef = overlay?.sweetSpots;
      lastSelectedSweetSpotId = overlay?.selectedSweetSpotId;
      (ownedMap.getSource?.("housing-sweet-spots") as GeoJSONSource | undefined)?.setData(buildSweetSpotsGeoJson(overlay?.sweetSpots, overlay?.selectedSweetSpotId) as Parameters<GeoJSONSource["setData"]>[0]);
    }
    if (overlay?.housingCandidates !== lastHousingCandidatesRef || overlay?.selectedHousingId !== lastSelectedHousingId) {
      lastHousingCandidatesRef = overlay?.housingCandidates;
      lastSelectedHousingId = overlay?.selectedHousingId;
      (ownedMap.getSource?.("housing-candidates") as GeoJSONSource | undefined)?.setData(buildHousingCandidatesGeoJson(overlay?.housingCandidates, overlay?.selectedHousingId) as Parameters<GeoJSONSource["setData"]>[0]);
    }
    if (overlay?.anchors !== lastAnchorsRef || overlay?.activeAnchorId !== lastActiveAnchorId) {
      lastAnchorsRef = overlay?.anchors;
      lastActiveAnchorId = overlay?.activeAnchorId;
      (ownedMap.getSource?.("personal-anchors") as GeoJSONSource | undefined)?.setData(buildPersonalAnchorsGeoJson(overlay?.anchors, overlay?.activeAnchorId) as Parameters<GeoJSONSource["setData"]>[0]);
    }
    const nextOverlayPickingActive = Boolean(overlay?.pickingMode);
    if (nextOverlayPickingActive !== lastOverlayPickingActive) {
      lastOverlayPickingActive = nextOverlayPickingActive;
      const canvas = ownedMap.getCanvas?.();
      if (canvas) canvas.style.cursor = nextOverlayPickingActive || pickUserLocationRef.current ? "crosshair" : "grab";
    }
    const nextViewMode = current.visual?.viewMode ?? "spatial";
    if (nextViewMode !== viewMode) {
      viewMode = nextViewMode;
      stopRotation();
      ownedMap.stop();
      ownedMap.setProjection(projection());
      for (const layer of reliefLayers) ownedMap.setLayoutProperty(layer.id, "visibility", flatView() ? "none" : "visible");
      const activeMode = layerModeRef.current === "satellite" && (!supportsRealImagery || satelliteBlockedRef.current) ? (current.visual?.theme === "light" ? "street" : "dark") : layerModeRef.current;
      building3dRef.current?.setVisualState(activeMode, flatView());
      if (!flatView()) building3dRef.current?.scheduleSync(true);
      applyAtlasAppearance(ownedMap, current, activeMode, supportsRealImagery, terrainBlockedRef.current,
        satelliteBlockedRef.current, building3dRef.current?.isRenderingCustom() ?? false);
      ownedMap.easeTo({ ...perspective(), duration: motion.matches || current.visual?.animateViewChange !== true ? 0 : 240 });
    }
    updateCityReferences(current.cityReferences, current.selectedCityId, current.highlightedJobId || current.selectedJobId);
    const highlightSource = ownedMap.getSource("admin-highlight") as GeoJSONSource | undefined;
    const nextBoundaryGeometry = current.adminBoundary?.geoJson ?? null;
    if (highlightSource && boundaryGeometry !== nextBoundaryGeometry) {
      highlightSource.setData((nextBoundaryGeometry ?? { type: "FeatureCollection", features: [] }) as Parameters<GeoJSONSource["setData"]>[0]);
      boundaryGeometry = nextBoundaryGeometry;
    }
    const boundaryFilter = current.adminBoundary && current.selectedRegionId ? current.selectedRegionId : "";
    if (boundaryFilter !== boundaryFilterSignature) {
      const filter: FilterSpecification | null = boundaryFilter ? ["!=", ["get", "id"], boundaryFilter] : null;
      if (ownedMap.getLayer("boundaries")) ownedMap.setFilter("boundaries", filter);
      if (ownedMap.getLayer("boundary-casing")) ownedMap.setFilter("boundary-casing", filter);
      if (ownedMap.getLayer("regions")) ownedMap.setFilter("regions", filter);
      boundaryFilterSignature = boundaryFilter;
    }
    if (rotating !== (current.visual?.autoRotate === true)) { rotating = current.visual?.autoRotate === true; rotate(); }
  };

  let initialSyncTimer: ReturnType<typeof setTimeout> | undefined;
  let initialFitTimer: ReturnType<typeof setTimeout> | undefined;
  let initialCityTimer: ReturnType<typeof setTimeout> | undefined;
  const runInitialFit = () => {
    if (runtime.stopped) return;
    syncFocus(latest.current);
    if (focusedSinceMount || runtime.userMoved) return;
    if (keepInitialFrame && savedView) ownedMap.jumpTo({ ...savedView, ...(flatView() ? { pitch: 0, bearing: 0 } : {}) });
    else if (latest.current.bounds) fit();
    else if (savedView) ownedMap.jumpTo({ ...savedView, ...(flatView() ? { pitch: 0, bearing: 0 } : {}) });
    else fit();
  };
  if (latest.current.buckets.length > 300) {
    initialSyncTimer = setTimeout(() => {
      initialSyncTimer = undefined;
      if (runtime.stopped) return;
      const current = latest.current;
      const cityRefs = current.cityReferences;
      if (cityRefs && cityRefs.length > 50) {
        update({ ...current, cityReferences: undefined });
        initialCityTimer = setTimeout(() => { initialCityTimer = undefined; if (!runtime.stopped) update(latest.current); }, 16);
      } else update(current);
      initialFitTimer = setTimeout(() => { initialFitTimer = undefined; runInitialFit(); }, 32);
    }, 0);
  } else {
    update(latest.current);
    runInitialFit();
  }

  return {
    fit,
    update,
    syncFocus,
    dispose: () => {
      if (initialSyncTimer !== undefined) { clearTimeout(initialSyncTimer); initialSyncTimer = undefined; }
      if (initialFitTimer !== undefined) { clearTimeout(initialFitTimer); initialFitTimer = undefined; }
      if (initialCityTimer !== undefined) { clearTimeout(initialCityTimer); initialCityTimer = undefined; }
      building3dRef.current?.dispose();
      building3dRef.current = null;
      focusMarker?.remove();
      onFocusMarkerChanged(undefined);
      userLocationMarkerRef.current?.remove();
      userLocationMarkerRef.current = null;
      ownedMap.getCanvas().removeEventListener("webglcontextlost", onContextLostListener);
      ownedMap.getCanvas().removeEventListener("webglcontextrestored", onContextRestoredListener);
    },
  };
}
