import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { StreetExplorer, type StreetVisit } from "./maplibre/StreetExplorer";
import { AtlasMapOverlays } from "./maplibre/AtlasMapOverlays";
import { mappableCities } from "../city-distribution";
import { applyAtlasAppearance, mapPalette } from "./maplibre/workspace-palette";
import type { BasemapStatus } from "./maplibre/local-overview";
import { useLandmarkTour, type LandmarkPicker } from "./maplibre/LandmarkTour";
import { useMapLibreEngine } from "./maplibre/useMapLibreEngine";
import type { OfficeVolume } from "./maplibre/building-depth";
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

/** One WGS84 camera follows the globe, vector streets and detailed buildings. */
export function MapLibrePrototype(props: AtlasPrototypeProps & { landmarkPicker?: LandmarkPicker }) {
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
  const [officeVolume, setOfficeVolume] = useState<OfficeVolume | null>(null);
  const [visit, setVisit] = useState<StreetVisit | null>(null);
  const syncOffice = useRef<(() => void) | null>(null);
  const [retryCamera, setRetryCamera] = useState<AtlasCamera>();
  const [pickMenu, setPickMenu] = useState<MapPickMenuState | null>(null);
  const [hoverCard, setHoverCard] = useState<MapHoverCardState | null>(null);
  const [hoverNearbyCard, setHoverNearbyCard] = useState<MapHoverNearbyCardState | null>(null);
  const [locationBrowserOpen, setLocationBrowserOpen] = useState(false);
  const [locationSearch, setLocationSearch] = useState("");
  const [locationCursor, setLocationCursor] = useState(0);
  const mapInstanceRef = useRef<Map | null>(null);
  const building3dRef = useRef<Building3DController | null>(null);
  const activeOverlayRef = useRef({ pick: false, hover: false, hoverNearby: false });

  const mode = props.mode;
  const light = props.visual?.theme === "light";
  const palette = mapPalette(props.visual);
  const background = props.visual?.background ?? palette.canvas;
  const maxDpr = Math.min(2, Math.max(1, props.visual?.maxDpr ?? 2));
  const maxDprRef = useRef(maxDpr);
  maxDprRef.current = maxDpr;
  const entrance = props.visual?.entrance !== false;
  // Both default styles use the same vector tiles. Only a provider change needs a new map.
  const [autoProvider] = useState(() => light ? ATLAS_BASEMAPS.find(item => item.id === "openfreemap-positron")! : DEFAULT_ATLAS_BASEMAP);
  const basemap = props.basemap === null ? null : parseAtlasBasemap(props.basemap ?? autoProvider);
  const basemapKey = JSON.stringify(basemap);
  const supportsRealImagery = Boolean(basemap?.type === "vector-style" && basemap.id.startsWith("openfreemap"));
  const initialZoomValue = props.initialView?.zoom ?? (mode === "global" ? 1.65 : 3.1);
  const flatViewMode = props.visual?.viewMode === "flat";
  const initialPitchValue = flatViewMode ? 0 : (props.initialView?.pitch ?? (mode === "domestic" ? 46 : 0));
  const minSliderZoom = mode === "global" ? 1.0 : 1.2;
  const maxSliderZoom = Math.min(18.5, basemap?.maxZoom ?? 18.5);

  const [layerMode, setLayerMode] = useState<MapLayerMode>(
    () => props.visual?.layerMode ?? (light ? "street" : "dark"),
  );
  const [evening, setEvening] = useState(false);
  const eveningRef = useRef(false);
  const layerModeRef = useRef<MapLayerMode>(layerMode);
  layerModeRef.current = layerMode;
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

  const switchLayerMode = (nextMode: MapLayerMode, atSunset = false) => {
    eveningRef.current = atSunset;
    setEvening(atSunset);
    layerModeRef.current = nextMode;
    setLayerMode(nextMode);
    latest.current.onLayerModeChange?.(nextMode);
    const ownedMap = mapInstanceRef.current;
    if (ownedMap && mapLoadedRef.current) {
      const effectiveMode: MapLayerMode = nextMode === "satellite" && satelliteBlockedRef.current
        ? (light ? "street" : "dark")
        : nextMode;
      const flat = latest.current.visual?.viewMode === "flat";
      building3dRef.current?.setVisualState(effectiveMode, flat);
      applyAtlasAppearance(ownedMap, latest.current, effectiveMode, supportsRealImagery, terrainBlockedRef.current,
        satelliteBlockedRef.current, building3dRef.current?.isRenderingCustom() ?? false);
      if (userLoc.userFixRef.current) {
        userLoc.syncUserLocationOnMap(ownedMap, userLoc.userFixRef.current, activeMapFocus(latest.current.focus, latest.current.selectedJobId));
      }
    }
  };

  const themeKey = `${props.visual?.workspaceThemeId}:${light}`;
  const appliedTheme = useRef(themeKey);
  useEffect(() => {
    const layer = layerModeRef.current;
    const desired = light ? "street" : "dark";
    const unsupportedPreview = !supportsRealImagery && (layer !== desired || eveningRef.current);
    if (appliedTheme.current === themeKey && !unsupportedPreview) return;
    appliedTheme.current = themeKey;
    // Keep explicitly selected imagery. Day/night previews follow the next global change.
    switchLayerMode(layer === "satellite" && supportsRealImagery && !satelliteBlockedRef.current ? "satellite" : desired);
  });

  const [district, setDistrict] = useState(-1);
  const resumeSatellite = useRef(false);
  const tour = useLandmarkTour(supportsRealImagery ? props.landmarkPicker : undefined, mode, mapInstanceRef,
    mapLoadedRef, building3dRef, first => {
      // The gallery also opens from the toolbar above an active street view.
      // Release the previous ground camera when the user picks a new target.
      setVisit(null);
      setLocationBrowserOpen(false);
      setPickMenu(null);
      setHoverCard(null);
      setHoverNearbyCard(null);
      if (first) resumeSatellite.current = false;
      if (layerModeRef.current === "satellite") {
        resumeSatellite.current = true;
        switchLayerMode(light ? "street" : "dark");
      }
    }, () => {
      if (resumeSatellite.current && supportsRealImagery && !satelliteBlockedRef.current) switchLayerMode("satellite");
      resumeSatellite.current = false;
    }, enterStreet, !flatViewMode && layerMode !== "satellite" && !props.focus && !props.selectedBucketId &&
      !props.selectedJobId && !props.commuteOverlay?.pickingMode ? district : -1);
  const { clear: clearTour } = tour;
  const clearScene = useCallback(() => {
    setVisit(null);
    clearTour();
  }, [clearTour]);
  const framingVolume = tour.site?.volume ?? officeVolume;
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
    eveningRef,
    terrainBlockedRef,
    satelliteBlockedRef,
    maxDprRef,
    officeBucketsRef,
    coordinateStackByBucket,
    pickReturnFocusRef,
    activeOverlayRef,
    retryCamera,
    setBasemapWarning,
    setOfficeVolume,
    onMapRelease: clearScene,
    setDistrict,
    syncOffice,
    setFailure,
    setPickMenu,
    setHoverCard,
    setHoverNearbyCard,
    mode,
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
    syncOffice.current?.();
    if (userFixRef.current && mapInstanceRef.current && mapLoadedRef.current) {
      syncUserLocationRef.current(mapInstanceRef.current, userFixRef.current, activeMapFocus(props.focus, props.selectedJobId));
    }
  }, [props.buckets, props.geometry, props.cityReferences, props.selectedCityId, props.highlightedJobId, props.selectedBucketId, props.selectedRegionId, props.focus, props.selectedJobId, themeKey, props.visual?.autoRotate, props.visual?.viewMode, props.visual?.animateViewChange, props.adminBoundary, props.radarCenter, props.nearbyCompanies, props.selectedNearbyCompanyId, props.commuteOverlay, userFixRef, syncUserLocationRef]);

  useEffect(() => { handle.current?.fit(props.bounds); }, [props.bounds, props.boundsMaxZoom, props.framingKey, props.reframeRequest]);
  useEffect(() => {
    handle.current?.syncFocus(latest.current);
  }, [props.focus, props.selectedJobId, props.focusNearbyCompany, props.reframeRequest]);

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
    if (!props.selectedNearbyCompanyId || tour.site || props.landmarkPicker?.open || visit || pickMenu || locationBrowserOpen || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onSelectNearbyCompany?.(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [props.selectedNearbyCompanyId, tour.site, props.landmarkPicker?.open, visit, pickMenu, locationBrowserOpen]);

  useEffect(() => { clearScene(); }, [props.visual?.viewMode, props.selectedJobId, props.selectedBucketId, props.focus?.longitude,
    props.focus?.latitude, props.focus?.requestId, props.focusNearbyCompany?.requestId, props.mode, basemapKey,
    props.selectedCityId, props.reframeRequest, props.framingKey, props.commuteOverlay?.pickingMode?.kind, clearScene]);
  const visibleFocus = activeMapFocus(props.focus, props.selectedJobId);
  function enterStreet() {
    tour.stopLanding();
    const map = mapInstanceRef.current;
    if (!map || !framingVolume || flatViewMode || layerMode === "satellite") return;
    map.stop();
    setVisit({ map, maxDpr, volume: framingVolume, grid: tour.grid, light: layerMode === "street" && evening ? "evening" : layerMode,
      address: tour.site ? tour.site.city + " · " + tour.site.name : visibleFocus?.locationLabel || visibleFocus?.label || props.buckets.find(item => item.id === props.selectedBucketId)?.label || "" });
  }
  const initialTelemetry = resolveZoomTelemetry(zoomHud.zoomStateRef.current.zoom, minSliderZoom, maxSliderZoom, flatViewMode);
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
      style={{ ...prototypeFrameStyle, background: mode === "global" && !flatViewMode && !props.visual?.background
        ? `radial-gradient(ellipse at 47% 40%, ${palette.accentSoft}, ${palette.canvas} 70%)` : background, ...props.style }}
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
        title={`${NATURAL_EARTH_CREDIT} · NASA 地球影像 · CNBH 周边楼高估算 · 街区与建筑来源`}
      >
        {tour.grid ? "背景楼高估算 · CNBH 2020 · Natural Earth" : NATURAL_EARTH_CREDIT}
      </a>
      {tour.gallery}
      {visit && <StreetExplorer visit={visit} themeKey={themeKey} day={light} onClose={() => setVisit(null)} />}
      <AtlasMapOverlays
        enterStreet={enterStreet}
        props={props}
        latest={latest}
        mode={mode}
        light={light}
        surfaceLight={surfaceLight}
        flatViewMode={flatViewMode}
        supportsRealImagery={supportsRealImagery}
        layerMode={layerMode}
        evening={evening && !flatViewMode && layerMode === "street"}
        switchLayerMode={(next, sunset) => {
          resumeSatellite.current = false;
          switchLayerMode(next, sunset);
        }}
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
        tour={tour.site ? { notice: tour.notice, ready: tour.streetReady, close: tour.clear, frame: tour.frame } : undefined}
        visibleFocus={tour.site ? undefined : visibleFocus}
        officeVolume={framingVolume}
        basemapWarning={basemapWarning}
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
