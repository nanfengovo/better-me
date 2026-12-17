import { useEffect, useMemo, useRef, useState } from "react";
import { prewarm, setWorkerCount, setWorkerUrl, type Map } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import "../map-focus.css";
import { mapBucketGrade } from "../map-frame";
import { activeMapFocus } from "../map-focus";
import "../map-interactions.css";
import { ATLAS_BASEMAPS, DEFAULT_ATLAS_BASEMAP, parseAtlasBasemap } from "./basemaps";
import type { Building3DController } from "./building-3d-scene";
import { atlasCoordinateStacks, mappableOfficeBuckets } from "./map-performance";
import { resolveZoomTelemetry, type MapLayerMode } from "./maplibre-styles";
import { AtlasMapOverlays } from "./maplibre/AtlasMapOverlays";
import { mappableCities } from "./maplibre/city-clusters";
import { applyMapLayerMode } from "./maplibre/layer-mode-controller";
import type { BasemapStatus } from "./maplibre/local-overview";
import { useMapLibreEngine } from "./maplibre/useMapLibreEngine";
import { useMapUserLocationController } from "./maplibre/useMapUserLocationController";
import { useMapZoomHudController } from "./maplibre/useMapZoomHudController";
import type { MapBucketItem, MapHoverCardState, MapHoverNearbyCardState, MapPickMenuState } from "./maplibre/wheel-and-picking";
import { canvasHostStyle, NATURAL_EARTH_CREDIT, prototypeFrameStyle, type AtlasCamera, type AtlasPrototypeProps, type PrototypeHandle } from "./types";

// Vite's optimized module URL does not preserve the upstream worker's sibling path.
setWorkerUrl(maplibreWorkerUrl);
// MapLibre defaults to a single worker outside Safari, serializing vector tile & glyph decoding on zoom.
setWorkerCount?.(typeof navigator !== "undefined"
  ? Math.min(4, Math.max(2, Math.floor((navigator.hardwareConcurrency || 4) / 2)))
  : 2);
if (typeof window !== "undefined") prewarm?.();

/** One continuous WGS84 camera: dotted globe → countries → vector streets/buildings. */
export function MapLibrePrototype(props: AtlasPrototypeProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const cities = useMemo(() => mappableCities(props.cityReferences), [props.cityReferences]);
  latest.current = { ...props, cityReferences: cities };
  const handle = useRef<PrototypeHandle | null>(null);
  const firstPickRef = useRef<HTMLButtonElement>(null);
  const pickReturnFocusRef = useRef<HTMLElement | null>(null);
  const locationTriggerRef = useRef<HTMLButtonElement>(null);
  const locationSearchRef = useRef<HTMLInputElement>(null);
  const locationListRef = useRef<HTMLDivElement>(null);
  const locationWasOpen = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [basemapWarning, setBasemapWarning] = useState<BasemapStatus>("");
  const [retryCamera, setRetryCamera] = useState<AtlasCamera>();
  const [pickMenu, setPickMenu] = useState<MapPickMenuState | null>(null);
  const [hoverCard, setHoverCard] = useState<MapHoverCardState | null>(null);
  const [hoverNearbyCard, setHoverNearbyCard] = useState<MapHoverNearbyCardState | null>(null);
  const [locationBrowserOpen, setLocationBrowserOpen] = useState(false);
  const [locationSearch, setLocationSearch] = useState("");
  const [locationCursor, setLocationCursor] = useState(0);
  const mapInstanceRef = useRef<Map | null>(null);
  const building3dRef = useRef<Building3DController | null>(null);
  const lastFocusedCompanyReqRef = useRef<string | null>(null);
  const activeOverlayRef = useRef({ pick: false, hover: false, hoverNearby: false });

  const mode = props.mode;
  const light = props.visual?.theme === "light";
  const background = props.visual?.background ?? (light ? "#f5f6f4" : "#080f18");
  const maxDpr = Math.min(2, Math.max(1, props.visual?.maxDpr ?? 2));
  const maxDprRef = useRef(maxDpr);
  maxDprRef.current = maxDpr;
  const entrance = props.visual?.entrance !== false;
  const basemap = props.basemap === null ? null : parseAtlasBasemap(props.basemap ?? (light ? ATLAS_BASEMAPS.find((item) => item.id === "openfreemap-positron") : DEFAULT_ATLAS_BASEMAP));
  const basemapKey = JSON.stringify(basemap);
  const supportsRealImagery = Boolean(basemap?.type === "vector-style" && basemap.id.startsWith("openfreemap"));
  const initialZoomValue = props.initialView?.zoom ?? (mode === "global" ? 1.65 : 3.1);
  const flatViewMode = props.visual?.viewMode === "flat";
  const initialPitchValue = flatViewMode ? 0 : (props.initialView?.pitch ?? (mode === "domestic" ? 46 : 0));
  const minSliderZoom = mode === "global" ? 1.0 : 1.2;
  const maxSliderZoom = Math.min(18.5, basemap?.maxZoom ?? 18.5);

  const [layerMode, setLayerMode] = useState<MapLayerMode>(light ? "street" : "dark");
  const layerModeRef = useRef<MapLayerMode>(layerMode);
  layerModeRef.current = layerMode;
  useEffect(() => {
    if (layerModeRef.current === "satellite") return;
    const desired: MapLayerMode = light ? "street" : "dark";
    if (layerModeRef.current === desired) return;
    layerModeRef.current = desired;
    setLayerMode(desired);
  }, [light]);

  const terrainBlockedRef = useRef(false);
  const satelliteBlockedRef = useRef(false);
  const mapLoadedRef = useRef(false);

  const zoomHud = useMapZoomHudController({
    initialZoomValue,
    initialPitchValue,
    minSliderZoom,
    maxSliderZoom,
    flatViewMode,
    basemapMaxZoom: basemap?.maxZoom,
    supportsRealImagery,
    latest,
    mapInstanceRef,
    building3dRef,
    layerModeRef,
    terrainBlockedRef,
  });

  const userLoc = useMapUserLocationController({
    light,
    supportsRealImagery,
    basemapMaxZoom: basemap?.maxZoom,
    commutePickingMode: props.commuteOverlay?.pickingMode,
    latest,
    mapInstanceRef,
    mapLoadedRef,
    layerModeRef,
    setPickMenu,
    setHoverCard,
  });

  const switchLayerMode = (nextMode: MapLayerMode) => {
    layerModeRef.current = nextMode;
    setLayerMode(nextMode);
    const ownedMap = mapInstanceRef.current;
    if (ownedMap && supportsRealImagery && mapLoadedRef.current) {
      const effectiveMode: MapLayerMode = nextMode === "satellite" && satelliteBlockedRef.current
        ? (light ? "street" : "dark")
        : nextMode;
      const flat = latest.current.visual?.viewMode === "flat";
      building3dRef.current?.setVisualState(effectiveMode, flat);
      applyMapLayerMode(
        ownedMap,
        nextMode,
        mode,
        flat,
        terrainBlockedRef.current,
        satelliteBlockedRef.current,
        building3dRef.current?.isRenderingCustom() ?? false,
      );
      if (userLoc.userFixRef.current) {
        userLoc.syncUserLocationOnMap(ownedMap, userLoc.userFixRef.current, activeMapFocus(latest.current.focus, latest.current.selectedJobId));
      }
    }
  };

  const officeBuckets = useMemo(() => {
    if (!props.geometry) return mappableOfficeBuckets(props.buckets);
    const byId = new globalThis.Map(props.buckets.map((bucket) => [bucket.id, bucket]));
    return props.geometry.officeBucketIds.flatMap((id) => (byId.get(id) ? [byId.get(id)!] : []));
  }, [props.buckets, props.geometry]);
  const officeBucketsRef = useRef(officeBuckets);
  officeBucketsRef.current = officeBuckets;
  const coordinateStacks = useMemo(() => props.geometry?.coordinateStacks ?? atlasCoordinateStacks(officeBuckets), [officeBuckets, props.geometry]);
  const coordinateStackByBucket = useRef(new globalThis.Map<string, { locationCount: number; jobCount: number }>());
  const stackIndex = useMemo(() => new globalThis.Map(coordinateStacks.flatMap((stack) => stack.bucketIds.map((id) => [id, stack] as const))), [coordinateStacks]);
  coordinateStackByBucket.current = stackIndex;
  const locations = useMemo(() => cities.length ? [...cities, ...officeBuckets] : officeBuckets, [cities, officeBuckets]);
  const visibleLocations = useMemo(() => {
    const query = locationSearch.trim().toLocaleLowerCase("zh-CN");
    if (!query) return locations;
    return locations.filter((bucket) => bucket.label.toLocaleLowerCase("zh-CN").includes(query));
  }, [locationSearch, locations]);
  const chooseLocation = (bucket: MapBucketItem) => {
    setPickMenu(null);
    setLocationBrowserOpen(false);
    setLocationSearch("");
    if (mapBucketGrade(bucket) === "city") {
      latest.current.onSelectCityReference?.(bucket.id);
      return;
    }
    latest.current.onPick?.(bucket);
    latest.current.onActivateBucket?.(bucket);
  };
  const focusLocationOption = (index: number) => {
    const next = Math.max(0, Math.min(visibleLocations.length - 1, index));
    setLocationCursor(next);
    requestAnimationFrame(() => locationListRef.current?.querySelector<HTMLButtonElement>(`[data-location-index="${next}"]`)?.focus());
  };

  useMapLibreEngine({
    host,
    latest,
    handle,
    mapInstanceRef,
    mapLoadedRef,
    building3dRef,
    layerModeRef,
    setLayerMode,
    terrainBlockedRef,
    satelliteBlockedRef,
    maxDprRef,
    officeBucketsRef,
    coordinateStackByBucket,
    pickReturnFocusRef,
    activeOverlayRef,
    retryCamera,
    setBasemapWarning,
    setFailure,
    setPickMenu,
    setHoverCard,
    setHoverNearbyCard,
    mode,
    light,
    background,
    entrance,
    basemapKey,
    supportsRealImagery,
    zoomHud,
    userLoc,
  });

  useEffect(() => {
    const ownedMap = mapInstanceRef.current as (Map & { setPixelRatio?: (ratio: number) => void }) | null;
    if (!ownedMap || typeof ownedMap.setPixelRatio !== "function") return;
    ownedMap.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
  }, [maxDpr]);

  const { userFixRef, syncUserLocationRef } = userLoc;
  useEffect(() => {
    handle.current?.update(latest.current);
    if (userFixRef.current && mapInstanceRef.current && mapLoadedRef.current) {
      syncUserLocationRef.current(mapInstanceRef.current, userFixRef.current, activeMapFocus(props.focus, props.selectedJobId));
    }
  }, [props.buckets, props.geometry, props.cityReferences, props.selectedBucketId, props.selectedRegionId, props.focus, props.selectedJobId, props.visual?.autoRotate, props.visual?.viewMode, props.visual?.animateViewChange, props.adminBoundary, props.radarCenter, props.nearbyCompanies, props.selectedNearbyCompanyId, props.commuteOverlay, userFixRef, syncUserLocationRef]);

  useEffect(() => { handle.current?.fit(props.bounds); }, [props.bounds, props.boundsMaxZoom, props.framingKey, props.reframeRequest]);
  useEffect(() => { if (props.focus) handle.current?.focus?.(props.focus); }, [props.focus]);
  useEffect(() => {
    const target = props.focusNearbyCompany;
    const ownedMap = mapInstanceRef.current;
    if (!target || !ownedMap || target.requestId === lastFocusedCompanyReqRef.current) return;
    lastFocusedCompanyReqRef.current = target.requestId;
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const maxZoom = basemap?.maxZoom ?? 22;
    const targetZoom = Math.min(maxZoom, Math.max(ownedMap.getZoom?.() ?? 0, 16.2));
    ownedMap.stop();
    ownedMap.flyTo({ center: [target.longitude, target.latitude], zoom: targetZoom, pitch: flatViewMode ? 0 : 44, curve: 1.35, duration: reduced ? 0 : 650 });
  }, [props.focusNearbyCompany, basemap?.maxZoom, flatViewMode]);

  useEffect(() => {
    if (pickMenu) { firstPickRef.current?.focus(); return; }
    pickReturnFocusRef.current?.focus({ preventScroll: true });
    pickReturnFocusRef.current = null;
  }, [pickMenu]);

  useEffect(() => {
    if (locationBrowserOpen) {
      locationWasOpen.current = true;
      setLocationCursor(0);
      locationSearchRef.current?.focus();
      return;
    }
    if (locationWasOpen.current) {
      locationWasOpen.current = false;
      locationTriggerRef.current?.focus({ preventScroll: true });
    }
  }, [locationBrowserOpen]);

  useEffect(() => { setLocationCursor((current) => Math.max(0, Math.min(current, visibleLocations.length - 1))); }, [visibleLocations.length]);
  useEffect(() => { if (!locations.length) setLocationBrowserOpen(false); }, [locations.length]);
  useEffect(() => { setPickMenu(null); setHoverCard(null); }, [props.buckets, props.cityReferences, props.selectedBucketId]);
  useEffect(() => {
    if (!props.selectedNearbyCompanyId || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onSelectNearbyCompany?.(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [props.selectedNearbyCompanyId]);

  const visibleFocus = activeMapFocus(props.focus, props.selectedJobId);
  const initialTelemetry = resolveZoomTelemetry(zoomHud.zoomStateRef.current.zoom, minSliderZoom, maxSliderZoom);
  const surfaceLight = supportsRealImagery ? layerMode === "street" : light;

  return (
    <div
      className={props.className}
      data-atlas-renderer="maplibre"
      data-atlas-mode={mode}
      data-atlas-view={props.visual?.viewMode ?? "spatial"}
      data-atlas-basemap={basemap?.id ?? "offline"}
      data-surface-theme={surfaceLight ? "light" : "dark"}
      data-atlas-office-controls={locations.length > 0}
      style={{ ...prototypeFrameStyle, background, ...props.style }}
    >
      <div
        ref={host}
        style={canvasHostStyle}
        aria-label={`${mode === "global" ? "全球岗位" : "国内岗位"}${props.visual?.viewMode === "flat" ? "平面地图" : mode === "global" ? "三维地球" : "三维省域地图"}，可连续缩放到街道，拖拽与方向键移动`}
      />
      <a
        className={`atlas-natural-earth-credit${surfaceLight ? " light" : ""}`}
        href={`${import.meta.env.BASE_URL}legal/geography/`}
        target="_blank"
        rel="noopener noreferrer"
        title={NATURAL_EARTH_CREDIT}
      >
        {NATURAL_EARTH_CREDIT}
      </a>
      <AtlasMapOverlays
        props={props}
        latest={latest}
        mode={mode}
        light={light}
        surfaceLight={surfaceLight}
        flatViewMode={flatViewMode}
        supportsRealImagery={supportsRealImagery}
        layerMode={layerMode}
        switchLayerMode={switchLayerMode}
        locations={locations}
        cityCount={cities.length}
        visibleLocations={visibleLocations}
        locationBrowserOpen={locationBrowserOpen}
        setLocationBrowserOpen={setLocationBrowserOpen}
        locationSearch={locationSearch}
        setLocationSearch={setLocationSearch}
        locationCursor={locationCursor}
        setLocationCursor={setLocationCursor}
        locationTriggerRef={locationTriggerRef}
        locationSearchRef={locationSearchRef}
        locationListRef={locationListRef}
        focusLocationOption={focusLocationOption}
        chooseLocation={chooseLocation}
        hoverCard={hoverCard}
        hoverNearbyCard={hoverNearbyCard}
        pickMenu={pickMenu}
        setPickMenu={setPickMenu}
        firstPickRef={firstPickRef}
        visibleFocus={visibleFocus}
        basemapWarning={layerMode === "satellite" && !satelliteBlockedRef.current ? "" : basemapWarning}
        retryBasemap={() => {
          const map = mapInstanceRef.current;
          if (!map) return;
          const { lng, lat } = map.getCenter();
          setRetryCamera({ center: [lng, lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() });
        }}
        failure={failure}
        userLocation={userLoc.userLocation}
        ipRefineNoticeDismissed={userLoc.ipRefineNoticeDismissed}
        setIpRefineNoticeDismissed={userLoc.setIpRefineNoticeDismissed}
        streetQuery={userLoc.streetQuery}
        setStreetQuery={userLoc.setStreetQuery}
        streetCandidates={userLoc.streetCandidates}
        setStreetCandidates={userLoc.setStreetCandidates}
        streetSearching={userLoc.streetSearching}
        streetSearchedEmpty={userLoc.streetSearchedEmpty}
        setStreetSearchedEmpty={userLoc.setStreetSearchedEmpty}
        handleStreetSearchSubmit={userLoc.handleStreetSearchSubmit}
        selectStreetCandidate={userLoc.selectStreetCandidate}
        resetStreetSearchUi={userLoc.resetStreetSearchUi}
        enterManualPickMode={userLoc.enterManualPickMode}
        cancelManualPickMode={userLoc.cancelManualPickMode}
        retryPrecisionLocate={userLoc.retryPrecisionLocate}
        handleLocateUser={userLoc.handleLocateUser}
        clearUserLocation={userLoc.clearUserLocation}
        viewportScanCenter={userLoc.viewportScanCenter}
        scanningViewportArea={userLoc.scanningViewportArea}
        handleScanViewportArea={userLoc.handleScanViewportArea}
        minSliderZoom={minSliderZoom}
        maxSliderZoom={maxSliderZoom}
        initialTelemetry={initialTelemetry}
        currentZoom={zoomHud.zoomStateRef.current.zoom}
        currentPitch={zoomHud.zoomStateRef.current.pitch}
        zoomHudElRef={zoomHud.zoomHudElRef}
        zoomTierRef={zoomHud.zoomTierRef}
        zoomValueRef={zoomHud.zoomValueRef}
        zoomDetailRef={zoomHud.zoomDetailRef}
        bindOverviewCenter={zoomHud.bindOverviewCenter}
        zoomPitchBtnRef={zoomHud.zoomPitchBtnRef}
        zoomSliderRef={zoomHud.zoomSliderRef}
        zoomPresetsRef={zoomHud.zoomPresetsRef}
        togglePitch={zoomHud.togglePitch}
        nudgeZoom={zoomHud.nudgeZoom}
        scrubZoom={zoomHud.scrubZoom}
        flyToZoomPreset={zoomHud.flyToZoomPreset}
      />
    </div>
  );
}

export default MapLibrePrototype;
