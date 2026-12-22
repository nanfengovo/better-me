import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import * as MapLibre from "maplibre-gl";
import type { Map, Marker } from "maplibre-gl";
import { activeMapFocus } from "../../map-focus";
import { observeCameraRequests, type AtlasCameraSession } from "../camera-session";
import { attributionHtml, parseAtlasBasemap } from "../basemaps";
import { createBuilding3DController, type Building3DController } from "../building-3d-scene";
import { settleScaleControlUpdates } from "../map-performance";
import type { MapLayerMode } from "../maplibre-styles";
import type { AtlasCamera, AtlasPrototypeProps, PrototypeHandle } from "../types";
import { applyAtlasAppearance, mapPalette } from "./workspace-palette";
import { ensureWetlandHatchPatterns, syncNative3dExtrusionLayers, syncTerrainForLayerState } from "./layer-mode-controller";
import { watchCamera } from "./camera-sampling";
import { approachingAtlasView, leaveAtlasSkyline } from "./camera-transition";
import { createStreetTileFailures, VECTOR_OVERSCALE_LEVELS } from "./street-tile-failures";
import { installOpenFreeMapRequests } from "./openfreemap-requests";
import { installCachedMapAssetProtocol } from "./map-tile-cache";
import { createFlightSurface } from "./flight-surface";
import { heightWindow } from "../buildings3d/district-heights";
import { createZoomTileGate } from "./zoom-tiles";
import { createLocalOverview, type BasemapStatus } from "./local-overview";
import { mountMapLibreHandleAndInitialFrame } from "./map-handle-updater";
import { perspectiveLabels } from "./city-surfaces";
import { installGroundDetail } from "./ground-detail";
import { compileMapLibreStyleAndSources } from "./style-compiler";
import { OFFICE_VOLUME, officeVolumeUpdater, type OfficeVolume } from "./building-depth";
import type { useMapUserLocationController } from "./useMapUserLocationController";
import type { useMapZoomHudController } from "./useMapZoomHudController";
import {
  attachMapInteractions,
  globeFillZoom,
  wideGlobeBounds,
  type MapBucketItem,
  type MapHoverCardState,
  type MapHoverNearbyCardState,
  type MapInteractionRuntimeState,
  type MapPickMenuState,
} from "./wheel-and-picking";

export interface UseMapLibreEngineOptions {
  host: RefObject<HTMLDivElement | null>;
  latest: MutableRefObject<AtlasPrototypeProps>;
  handle: MutableRefObject<PrototypeHandle | null>;
  mapInstanceRef: MutableRefObject<Map | null>;
  mapLoadedRef: MutableRefObject<boolean>;
  building3dRef: MutableRefObject<Building3DController | null>;
  layerModeRef: MutableRefObject<MapLayerMode>;
  setLayerMode: Dispatch<SetStateAction<MapLayerMode>>;
  eveningRef: MutableRefObject<boolean>;
  terrainBlockedRef: MutableRefObject<boolean>;
  satelliteBlockedRef: MutableRefObject<boolean>;
  maxDprRef: MutableRefObject<number>;
  officeBucketsRef: MutableRefObject<MapBucketItem[]>;
  coordinateStackByBucket: MutableRefObject<globalThis.Map<string, { locationCount: number; jobCount: number }>>;
  pickReturnFocusRef: MutableRefObject<HTMLElement | null>;
  activeOverlayRef: MutableRefObject<{ pick: boolean; hover: boolean; hoverNearby: boolean }>;
  retryCamera?: AtlasCamera;
  setBasemapWarning: Dispatch<SetStateAction<BasemapStatus>>;
  onMapRelease: () => void;
  setDistrict: (index: number) => void;
  setOfficeVolume: (volume: OfficeVolume | null) => void;
  syncOffice: MutableRefObject<(() => void) | null>;
  setFailure: Dispatch<SetStateAction<string | null>>;
  setPickMenu: Dispatch<SetStateAction<MapPickMenuState | null>>;
  setHoverCard: Dispatch<SetStateAction<MapHoverCardState | null>>;
  setHoverNearbyCard: Dispatch<SetStateAction<MapHoverNearbyCardState | null>>;
  mode: "global" | "domestic";
  entrance: boolean;
  basemapKey: string;
  supportsRealImagery: boolean;
  zoomHud: ReturnType<typeof useMapZoomHudController>;
  userLoc: ReturnType<typeof useMapUserLocationController>;
}

export function useMapLibreEngine(options: UseMapLibreEngineOptions) {
  const {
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
    onMapRelease,
    setDistrict,
    setOfficeVolume,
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
  } = options;

  const retryInPlace = useRef<(() => boolean) | undefined>(undefined);
  const [rebuildCamera, setRebuildCamera] = useState<AtlasCamera>();
  useEffect(() => {
    if (retryCamera && !retryInPlace.current?.()) setRebuildCamera(retryCamera);
  }, [retryCamera]);
  const lastRetry = useRef<AtlasCamera | undefined>(undefined);
  const localCameraSession = useRef<AtlasCameraSession>({});
  useEffect(() => {
    observeCameraRequests(latest.current.cameraSession ?? localCameraSession.current, latest.current);
  });
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const cameraSession = latest.current.cameraSession ?? localCameraSession.current;
    let captureView: (() => void) | undefined;
    const openingFramingKey = latest.current.framingKey;
    const retry = rebuildCamera !== lastRetry.current ? rebuildCamera : undefined;
    lastRetry.current = rebuildCamera;
    const restoreOpeningView = Boolean(retry) || latest.current.restoreInitialView;
    const provider = basemapKey === "null" ? null : parseAtlasBasemap(JSON.parse(basemapKey));
    let map: Map | undefined;
    let observer: ResizeObserver | undefined;
    let rotationFrame = 0;
    let resizeFrame = 0;
    let volumeFrame = 0;
    const runtime: MapInteractionRuntimeState = {
      stopped: false,
      interacting: false,
      gestureActive: false,
      userMoved: false,
      userMovedForSearch: undefined,
      wheelSettleTimer: undefined,
      rotationResume: undefined,
      focusedFeatureIds: [],
      hostWidth: 0,
      hostHeight: 0,
    };
    let cancelHover = () => {};
    let focusMarker: Marker | undefined;
    let terrainSyncTimer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const report = (error: unknown) => {
      if (runtime.stopped || abort.signal.aborted) return;
      setFailure("三维地图暂不可用，仍可通过岗位列表浏览与选择。");
      latest.current.onError?.(error instanceof Error ? error : new Error("Map renderer unavailable."));
    };
    let failed = false;
    let slow = false;
    let slowTimer: ReturnType<typeof setTimeout> | undefined;
    let updateOverview: (stateOnly?: boolean) => void = () => {};
    const warnTiles = () => {
      if (runtime.stopped || failed) return;
      failed = true;
      updateOverview();
    };
    const stopRotation = () => {
      if (rotationFrame) cancelAnimationFrame(rotationFrame);
      rotationFrame = 0;
    };
    const rotate = () => {
      stopRotation();
      if (!map || runtime.stopped || runtime.interacting || document.hidden || motion.matches || latest.current.visual?.viewMode === "flat" || latest.current.visual?.autoRotate !== true || mode !== "global" || map.getZoom() >= 3.5 || map.isMoving()) return;
      let previous = performance.now();
      const tick = (now: number) => {
        if (runtime.stopped || runtime.interacting || document.hidden || motion.matches || latest.current.visual?.viewMode === "flat" || latest.current.visual?.autoRotate !== true || !map || map.getZoom() >= 3.5 || map.isMoving()) {
          rotationFrame = 0;
          return;
        }
        map.setCenter([map.getCenter().lng + Math.min(50, now - previous) * 0.0016, map.getCenter().lat]);
        previous = now;
        rotationFrame = requestAnimationFrame(tick);
      };
      rotationFrame = requestAnimationFrame(tick);
    };
    const visibility = () => { if (document.hidden) { stopRotation(); map?.stop(); } else rotate(); };
    const motionChange = () => { if (motion.matches) map?.stop(); rotate(); };
    document.addEventListener("visibilitychange", visibility);
    motion.addEventListener("change", motionChange);
    setFailure(null);
    setBasemapWarning("");

    void (async () => {
      const compiled = await compileMapLibreStyleAndSources({
        mode,
        light: latest.current.visual?.theme === "light",
        background: latest.current.visual?.background ?? mapPalette(latest.current.visual).canvas,
        provider,
        supportsRealImagery,
        initialLayerMode: layerModeRef.current,
        satelliteBlocked: satelliteBlockedRef.current,
        terrainBlocked: terrainBlockedRef.current,
        maxDpr: maxDprRef.current,
        currentProps: latest.current,
        signal: abort.signal,
        onWarnTiles: warnTiles,
      });
      if (runtime.stopped) return;
      const { boundary, initialBuckets, initialGeometry, initialBucketData, initialCommuteOverlay, sources, remote, remoteLayers, layers, reliefLayers } = compiled;

      const previousView = retry ?? latest.current.initialView;
      // A reported view also carries visible bounds. MapLibre would fit them over the saved camera.
      const savedView = previousView && { center: previousView.center, zoom: previousView.zoom,
        pitch: previousView.pitch, bearing: previousView.bearing };
      const flatView = () => latest.current.visual?.viewMode === "flat";
      const projection = () => ({ type: mode === "global" && !flatView() ? ("globe" as const) : ("mercator" as const) });
      const perspective = (detail = false) => {
        if (flatView()) return { pitch: 0, bearing: 0 };
        if (mode === "domestic") return { pitch: 38, bearing: -12 };
        const streetView = (detail && latest.current.visual?.viewMode === "spatial") || (map?.getZoom() ?? 0) >= 3.5;
        return { pitch: streetView ? 48 : 0, bearing: 0 };
      };
      if (flatView()) for (const layer of reliefLayers) layer.layout = { ...layer.layout, visibility: "none" };
      const lowPowerRender = maxDprRef.current <= 1;
      const basePixelRatio = Math.min(window.devicePixelRatio || 1, maxDprRef.current);
      runtime.hostWidth = element.clientWidth;
      runtime.hostHeight = element.clientHeight;
      const zoomTiles = createZoomTileGate(abort.signal, () => map?.cancelPendingTileRequestsWhileZooming === true);
      const streetRequest = installOpenFreeMapRequests(provider, abort.signal, MapLibre);
      const cachedAssets = installCachedMapAssetProtocol(abort.signal, MapLibre);
      map = new MapLibre.Map({
        transformRequest(url, type) {
          const request = streetRequest?.transform(url, type) ?? cachedAssets?.transform(url, type);
          if (request && streetRequest?.approaching(request.url, map?.getZoom() ?? 0)) return request;
          const queued = zoomTiles.transform(url, type);
          return queued ? queued.then(original => request ?? original) : request;
        },
        container: element,
        center: mode === "global" ? [104, 26] : [104, 35],
        zoom: mode === "global" ? 1.65 : 3.1,
        pitch: mode === "domestic" ? 38 : 0,
        bearing: mode === "domestic" ? -12 : 0,
        ...savedView,
        ...(flatView() ? { pitch: 0, bearing: 0 } : {}),
        maxZoom: provider?.maxZoom ?? 22,
        minZoom: mode === "global" ? 1.0 : 1.2,
        maxPitch: 80,
        pixelRatio: basePixelRatio,
        canvasContextAttributes: { antialias: !lowPowerRender, powerPreference: "high-performance" },
        fadeDuration: 1,
        crossSourceCollisions: false,
        zoomLevelsToOverscale: VECTOR_OVERSCALE_LEVELS,
        maxTileCacheSize: 256,
        maxTileCacheZoomLevels: 12,
        refreshExpiredTiles: false,
        attributionControl: false,
        trackResize: false, // Atlas coalesces container resizes and globe framing in one observer.
        cancelPendingTileRequestsWhileZooming: false,
        style: { version: 8, ...remote, projection: projection(), sources, layers },
      });
      const ownedMap = map;
      const firstBasemapLayer = remoteLayers[0]?.id;
      streetRequest?.attach(ownedMap, firstBasemapLayer && sources["basemap:openmaptiles"]
        ? createFlightSurface(ownedMap, firstBasemapLayer, () => layerModeRef.current, abort.signal,
          center => building3dRef.current?.stageApproach?.(center), () => !flatView()) : undefined);
      const takeOverCamera = () => {
        zoomHud.finishZoomScrub();
        zoomHud.nudgeTargetRef.current = null;
      };
      ownedMap.on("wheel", takeOverCamera);
      ownedMap.on("dragstart", takeOverCamera);
      ownedMap.on("touchstart", takeOverCamera);
      ownedMap.on("dblclick", takeOverCamera);
      mapInstanceRef.current = ownedMap;
      const localOverview = createLocalOverview(ownedMap, abort.signal, boundary, zoomHud.showOverviewCenter);
      const streetSources = Object.keys(sources).filter(id => id.startsWith("basemap:") &&
        !["basemap:satellite", "basemap:terrain", "basemap:hillshade-dem"].includes(id));
      let retryAfterOffline = false;
      const failedSources = new Set<string>();
      const retryingSources = new Set<string>();
      const tileFailures = createStreetTileFailures(ownedMap);
      const waitingForTiles = () => streetSources.some(id => ownedMap.isSourceLoaded?.(id) === false);
      let previousStatus: BasemapStatus | undefined;
      let previewVisible = false;
      updateOverview = (stateOnly = false) => {
        if (!mapLoadedRef.current || runtime.stopped) return;
        const unavailable = failed || failedSources.size > 0 || tileFailures.active;
        const status = !provider ? "offline" : (unavailable || slow) && tileFailures.hasVisibleContent() ? "partial"
          : unavailable ? "failed" : slow ? "loading" : "";
        const visible = Boolean(status) || waitingForTiles();
        if (stateOnly && previewVisible === visible && status === previousStatus) return;
        previewVisible = visible;
        if (status !== previousStatus) {
          previousStatus = status;
          setBasemapWarning(status);
        }
        // Paint a local preview immediately, but only surface the loading
        // message for a slow connection. Clear it on real tile recovery.
        localOverview(visible);
      };
      watchCamera(ownedMap, updateOverview, 100, () =>
        mapLoadedRef.current && !runtime.stopped && ownedMap.getZoom() >= 5 &&
        (Boolean(previousStatus) || Boolean(slowTimer)));
      const checkLoading = () => {
        if (failed || tileFailures.active || slow || runtime.stopped || !streetSources.length) return;
        // A long flight intentionally cancels intermediate tile requests.
        // Start timing the landing at moveend, without hiding actual errors.
        if (approachingAtlasView(ownedMap)) {
          if (slowTimer) clearTimeout(slowTimer);
          slowTimer = undefined;
          updateOverview(true);
          return;
        }
        if (slowTimer) return;
        updateOverview();
        slowTimer = setTimeout(() => {
          slowTimer = undefined;
          if (!runtime.stopped && !failed && !approachingAtlasView(ownedMap)) {
            slow = waitingForTiles();
            updateOverview();
          }
        }, 1500);
      };
      const settleTiles = () => {
        if (runtime.stopped || !mapLoadedRef.current) return;
        if (ownedMap.getZoom() > 13 && !building3dRef.current?.isRenderingCustom()) {
          building3dRef.current?.scheduleSync();
        }
        if (!slowTimer && !slow && !tileFailures.active && !previousStatus && !previewVisible) return;
        tileFailures.prune();
        if (!waitingForTiles()) {
          if (slowTimer) clearTimeout(slowTimer);
          slowTimer = undefined;
          slow = false;
        }
        updateOverview(true);
      };
      ownedMap.on("idle", settleTiles);
      // Tile managers update on render, after moveend. Also handle an old
      // request being aborted when the new view is entirely cache hits.
      let pendingCheck = false;
      const checkAfterRender = () => {
        if (pendingCheck || (!slow && !slowTimer && !tileFailures.active && !previewVisible)) return;
        pendingCheck = true;
        ownedMap.once("render", () => { pendingCheck = false; settleTiles(); });
      };
      ownedMap.on("moveend", checkAfterRender);
      ownedMap.on("dataabort", checkAfterRender);
      ownedMap.on("sourcedataloading", event => {
        if (!streetSources.includes(event.sourceId)) return;
        tileFailures.forgetLoading(event.sourceId, event.tile);
        checkLoading();
      });
      const retryStreet = () => {
        if (!streetRequest || failed || !streetSources.length || runtime.stopped || !mapLoadedRef.current) return false;
        if (navigator.onLine === false) return true;
        for (const id of failedSources) {
          if (retryingSources.has(id)) continue;
          const spec = sources[id];
          const source = ownedMap.getSource<MapLibre.VectorTileSource>(id);
          if (spec?.type !== "vector" || !spec.url || !source?.setUrl) return false;
          retryingSources.add(id);
          source.setUrl(spec.url);
        }
        if (tileFailures.active) tileFailures.retryVisible();
        else if (!failedSources.size && waitingForTiles()) streetRequest.retryPending();
        return true;
      };
      retryInPlace.current = retryStreet;
      const reconnected = () => {
        if (!retryAfterOffline) return;
        retryAfterOffline = false;
        retryStreet();
      };
      window.addEventListener("online", reconnected);
      abort.signal.addEventListener("abort", () => window.removeEventListener("online", reconnected), { once: true });

      let lastFocusLabelBelow: boolean | null = null;
      let lastFocusProjKey = "";
      const updateFocusLabelPlacement = (force = false) => {
        if (!focusMarker) { lastFocusLabelBelow = null; lastFocusProjKey = ""; return; }
        const markerEl = focusMarker.getElement?.();
        const lngLat = focusMarker.getLngLat?.();
        if (!markerEl || !lngLat) return;
        const center = ownedMap.getCenter?.();
        const synthProj = (ownedMap as unknown as { projectedPoint?: { x: number; y: number } | null }).projectedPoint;
        const projKey = center
          ? `${ownedMap.getZoom().toFixed(3)}:${center.lng.toFixed(5)}:${center.lat.toFixed(5)}:${(ownedMap.getPitch?.() ?? 0).toFixed(1)}:${(ownedMap.getBearing?.() ?? 0).toFixed(1)}:${lngLat.lng}:${lngLat.lat}:${synthProj ? `${synthProj.x},${synthProj.y}` : ""}`
          : "";
        if (!force && projKey && projKey === lastFocusProjKey) return;
        lastFocusProjKey = projKey;
        const projected = ownedMap.project([lngLat.lng, lngLat.lat]);
        const nextBelow = projected.y < 145;
        if (nextBelow !== lastFocusLabelBelow) {
          lastFocusLabelBelow = nextBelow;
          markerEl.classList.toggle("is-below", nextBelow);
        }
      };
      const syncZoomHud = (zooming: boolean) => {
        if (!runtime.stopped) zoomHud.syncZoomHudDomRef.current(ownedMap.getZoom(), ownedMap.getPitch(), zooming);
      };
      const scheduleSatelliteTerrainSync = () => {
        if (terrainSyncTimer) clearTimeout(terrainSyncTimer);
        if (!supportsRealImagery || layerModeRef.current !== "satellite") return;
        terrainSyncTimer = setTimeout(() => {
          terrainSyncTimer = undefined;
          if (!runtime.stopped && !zoomHud.scrubbingRef.current) syncTerrainForLayerState(ownedMap, layerModeRef.current, flatView(), terrainBlockedRef.current);
        }, 160);
      };
      const motionMap = ownedMap as unknown as { isMoving?: () => boolean; isZooming?: () => boolean; isRotating?: () => boolean };
      const settleBuildingInteraction = () => {
        if (!runtime.gestureActive && !zoomHud.scrubbingRef.current && !runtime.wheelSettleTimer && !motionMap.isMoving?.() && !motionMap.isZooming?.() && !motionMap.isRotating?.()) {
          building3dRef.current?.setInteracting?.(false);
        }
      };

      ownedMap.on("move", () => { if (!zoomHud.scrubbingRef.current) updateFocusLabelPlacement(false); });
      ownedMap.on("zoom", () => {
        const z = ownedMap.getZoom();
        zoomTiles.noteZoom(z);
        const activelyZooming = Boolean(zoomHud.scrubbingRef.current || runtime.wheelSettleTimer || motionMap.isZooming?.()) || Math.abs(z - zoomHud.zoomStateRef.current.zoom) >= 0.02;
        syncZoomHud(activelyZooming);
        if (!zoomHud.scrubbingRef.current) updateFocusLabelPlacement();
      });
      ownedMap.on("zoomend", () => {
        if (zoomHud.scrubbingRef.current) return;
        const z = ownedMap.getZoom();
        syncZoomHud(false);
        updateFocusLabelPlacement(true);
        scheduleSatelliteTerrainSync();
        settleBuildingInteraction();
        if (z >= 13.1 && !runtime.wheelSettleTimer) building3dRef.current?.scheduleSync();
      });
      ownedMap.on("pitch", () => syncZoomHud(false));
      ownedMap.on("pitchend", () => { syncZoomHud(false); scheduleSatelliteTerrainSync(); });

      ownedMap.addControl(new MapLibre.NavigationControl({ visualizePitch: true, showZoom: false }), "top-right");
      const scaleControl = new MapLibre.ScaleControl({ maxWidth: 82, unit: "metric" });
      ownedMap.addControl(scaleControl, "bottom-left");
      settleScaleControlUpdates(ownedMap, scaleControl);
      if (provider) {
        const hasInlineSourceAttribution = Object.values(sources).some(
          (src) => typeof (src as { attribution?: unknown }).attribution === "string" && Boolean((src as { attribution?: string }).attribution?.trim()),
        );
        const remoteTileJsonProvidesAttribution = provider.type === "vector-style" && provider.id.startsWith("openfreemap") && remoteLayers.length > 0;
        ownedMap.addControl(
          new MapLibre.AttributionControl({
            compact: false,
            ...(hasInlineSourceAttribution || remoteTileJsonProvidesAttribution ? {} : { customAttribution: attributionHtml(provider) }),
          }),
          "bottom-right",
        );
      }

      const lost = (event: Event) => {
        event.preventDefault();
        stopRotation();
        building3dRef.current?.handleContextLost?.();
        report(new Error("MapLibre WebGL context lost."));
      };
      const restored = () => {
        if (!runtime.stopped) {
          setFailure(null);
          building3dRef.current?.handleContextRestored?.();
          ownedMap.triggerRepaint();
          rotate();
        }
      };
      ownedMap.getCanvas().addEventListener("webglcontextlost", lost);
      ownedMap.getCanvas().addEventListener("webglcontextrestored", restored);

      ownedMap.on("error", (event) => {
        const sourceId = (event as { sourceId?: string }).sourceId;
        if (sourceId === "basemap:terrain" || sourceId === "basemap:hillshade-dem") {
          terrainBlockedRef.current = true;
          if (supportsRealImagery) {
            if (ownedMap.getLayer?.("basemap:hillshade-layer")) ownedMap.setLayoutProperty("basemap:hillshade-layer", "visibility", "none");
            syncTerrainForLayerState(ownedMap, layerModeRef.current, flatView(), true);
          }
          return;
        }
        if (sourceId === "basemap:satellite") {
          satelliteBlockedRef.current = true;
          const fallbackMode: MapLayerMode = latest.current.visual?.theme === "light" ? "street" : "dark";
          layerModeRef.current = fallbackMode;
          setLayerMode(fallbackMode);
          building3dRef.current?.setVisualState(fallbackMode, flatView());
          if (supportsRealImagery && mapLoadedRef.current) applyAtlasAppearance(ownedMap, latest.current, fallbackMode, supportsRealImagery, terrainBlockedRef.current, true, building3dRef.current?.isRenderingCustom() ?? false);
          return;
        }
        const errName = event.error && "name" in event.error ? String((event.error as { name?: unknown }).name) : "";
        if (errName === "AbortError" || /\babort(?:ed)?\b/i.test(event.error?.message ?? "")) return;
        const httpError = event.error as { status?: number; httpStatus?: number };
        if (sourceId && streetSources.includes(sourceId) && navigator.onLine === false &&
          !(httpError.httpStatus || httpError.status)) retryAfterOffline = true;
        if (sourceId && streetSources.includes(sourceId) && tileFailures.track(sourceId, (event as { tile?: unknown }).tile, true)) {
          // The last tile can settle with an error, so no final sourcedata event
          // will wake the mesher. It still checks isSourceLoaded before replacing native layers.
          if (sourceId === "basemap:openmaptiles" && ownedMap.getZoom() > 13) building3dRef.current?.scheduleSync();
          updateOverview();
          checkAfterRender();
          return;
        }
        if (sourceId && streetSources.includes(sourceId)) {
          retryingSources.delete(sourceId);
          failedSources.add(sourceId);
          updateOverview();
          return;
        }
        if (sourceId?.startsWith("basemap:") || /(?:tile|glyph|sprite|fetch|network|status|AJAX|HTTP)/i.test(event.error.message)) warnTiles();
        else report(event.error);
      });

      ownedMap.on("sourcedata", (event) => {
        if (runtime.stopped) return;
        const ev = event as { sourceId?: string; isSourceLoaded?: boolean; dataType?: string; sourceDataType?: string; tile?: unknown };
        const sourceId = ev.sourceId;
        const loaded = ev.isSourceLoaded === true;
        if (sourceId && sourceId.startsWith("basemap:") && sourceId !== "basemap:satellite" && sourceId !== "basemap:terrain" && sourceId !== "basemap:hillshade-dem") {
          const content = ev.tile && ev.dataType !== "metadata" && (!ev.sourceDataType || ev.sourceDataType === "content");
          // MapLibre emits metadata and idle for the same tile set. Only
          // actual building data should invalidate the geometry fingerprint.
          if (sourceId === "basemap:openmaptiles" && (content || ev.sourceDataType === "content" || ev.sourceDataType === "idle")) {
            if (content || ev.sourceDataType === "content") {
              building3dRef.current?.notifyTileData?.(!ev.tile && ev.sourceDataType === "content");
            }
            const cameraIdle = !runtime.gestureActive && !zoomHud.scrubbingRef.current && !runtime.wheelSettleTimer && !motionMap.isMoving?.() && !motionMap.isZooming?.() && !motionMap.isRotating?.();
            if (cameraIdle && ownedMap.getZoom() >= 13.1) building3dRef.current?.scheduleSync();
            if (cameraIdle && ownedMap.getZoom() >= 13.5 && !volumeFrame) {
              volumeFrame = requestAnimationFrame(() => { volumeFrame = 0; syncOffice.current?.(); });
            }
          }
          if (content) {
            tileFailures.track(sourceId, ev.tile, false);
            failedSources.delete(sourceId);
            retryingSources.delete(sourceId);
            if (slow || tileFailures.active) updateOverview(true);
          }
          // At globe scale there may be no street tiles to confirm a retried
          // TileJSON request. Its metadata resolves only the source failure.
          if (ev.sourceDataType === "metadata" && retryingSources.delete(sourceId)) {
            failedSources.delete(sourceId);
            settleTiles();
          }
          // Metadata and idle events can report isSourceLoaded even after a tile failed.
          if (loaded && (!ev.sourceDataType || (ev.sourceDataType === "content" && ev.tile)) && ev.dataType !== "metadata" && !waitingForTiles()) {
            if (slowTimer) clearTimeout(slowTimer);
            slowTimer = undefined;
            failedSources.delete(sourceId);
            retryingSources.delete(sourceId);
            failed = slow = false;
            updateOverview(true);
          }
        }
      });

      const reportView = () => {
        const center = ownedMap.getCenter();
        const bounds = ownedMap.getBounds();
        latest.current.onViewChange?.({ zoom: ownedMap.getZoom(), center: [center.lng, center.lat],
          pitch: ownedMap.getPitch(), bearing: ownedMap.getBearing(),
          bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()] });
      };
      const viewChanged = () => {
        if (!mapLoadedRef.current) return;
        if (waitingForTiles()) checkLoading();
        updateFocusLabelPlacement(true);
        settleBuildingInteraction();
        if (ownedMap.getZoom() >= 13.1 && !runtime.wheelSettleTimer) building3dRef.current?.scheduleSync();
        if (zoomHud.scrubbingRef.current) return;
        if (rotationFrame && ownedMap.getZoom() < 3.5) return;
        if (!runtime.wheelSettleTimer) userLoc.syncViewportScanCenter(ownedMap);
        reportView();
      };
      ownedMap.on("moveend", viewChanged);
      mapLoadedRef.current = false;

      const onMapReady = () => {
        if (runtime.stopped || mapLoadedRef.current) return;
        mapLoadedRef.current = true;
        captureView = reportView;
        cameraSession.captureView = captureView;
        updateOverview();
        const nextProjection = projection();
        if (ownedMap.getProjection?.().type !== nextProjection.type) ownedMap.setProjection(nextProjection);
        if (sources["basemap:openmaptiles"]) {
          const resolveEffectiveMode = (): MapLayerMode => {
            const active = layerModeRef.current;
            return active === "satellite" && (!supportsRealImagery || satelliteBlockedRef.current) ? (latest.current.visual?.theme === "light" ? "street" : "dark") : active;
          };
          ensureWetlandHatchPatterns(ownedMap, resolveEffectiveMode());
          installGroundDetail(ownedMap, remoteLayers, !flatView() && resolveEffectiveMode() === "street");
          const syncLabels = perspectiveLabels(ownedMap, remoteLayers,
            () => flatView() || resolveEffectiveMode() === "satellite",
            () => building3dRef.current?.isRenderingCustom() ?? false);
          ownedMap.on("move", syncLabels);
          ownedMap.on("moveend", syncLabels);
          syncLabels();
          const controller = createBuilding3DController(ownedMap, {
            sourceId: "basemap:openmaptiles",
            initialMode: resolveEffectiveMode(),
            initialFlat: flatView(),
            evening: () => eveningRef.current,
            onVisualStateChange: syncLabels,
            onCustomStateChange: (active, towers) => {
              if (runtime.stopped) return;
              syncNative3dExtrusionLayers(ownedMap, resolveEffectiveMode(), flatView(), active, towers);
              syncLabels();
            },
            onOfficeModel: (active) => {
              if (!runtime.stopped && ownedMap.getLayer(OFFICE_VOLUME)) {
                ownedMap.setPaintProperty(OFFICE_VOLUME, "fill-extrusion-opacity", active ? 0 :
                  ["interpolate", ["linear"], ["zoom"], 13.5, 0, 14.5, resolveEffectiveMode() === "street" ? 0.13 : 0.19]);
              }
            },
          });
          building3dRef.current = controller;
          controller.attach();
          // Consult only the four bundled 2020 raster windows. Never request a
          // location or change the source geometry used by the office picker.
          const selectDistrict = () => {
            if (runtime.stopped) return;
            const { lng, lat } = ownedMap.getCenter();
            setDistrict(ownedMap.getZoom() > 13 ? heightWindow(lng, lat) : -1);
          };
          ownedMap.on("moveend", selectDistrict);
          selectDistrict();
          if (sources[OFFICE_VOLUME]) {
            const updateVolume = officeVolumeUpdater(ownedMap, setOfficeVolume, controller.setOfficeLandmark);
            const sync = () => { if (!runtime.stopped) updateVolume(latest.current); };
            syncOffice.current = sync;
            ownedMap.on("idle", sync);
            ownedMap.on("moveend", sync);
          }
        }
        applyAtlasAppearance(ownedMap, latest.current, layerModeRef.current, supportsRealImagery,
          terrainBlockedRef.current, satelliteBlockedRef.current, building3dRef.current?.isRenderingCustom() ?? false);
        if (userLoc.userFixRef.current) userLoc.syncUserLocationRef.current(ownedMap, userLoc.userFixRef.current, activeMapFocus(latest.current.focus, latest.current.selectedJobId));
        zoomHud.syncZoomHudDomRef.current(ownedMap.getZoom(), ownedMap.getPitch(), false);

        handle.current = mountMapLibreHandleAndInitialFrame({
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
          initialGeometrySignature: initialGeometry?.signature,
          initialCommuteOverlay,
          reliefLayers,
          coordinateStackByBucket,
          layerModeRef,
          terrainBlockedRef,
          satelliteBlockedRef,
          building3dRef,
          userFixRef: userLoc.userFixRef,
          pickUserLocationRef: userLoc.pickUserLocationRef,
          userLocationMarkerRef: userLoc.userLocationMarkerRef,
          flatView,
          projection,
          perspective,
          stopRotation,
          takeOverCamera: () => {
            leaveAtlasSkyline(ownedMap);
            takeOverCamera();
          },
          isRotationActive: () => Boolean(rotationFrame),
          rotate,
          onFocusMarkerChanged: (marker) => { focusMarker = marker; },
          updateFocusLabelPlacement,
          onContextLostListener: lost,
          onContextRestoredListener: restored,
        });

        userLoc.maybeStartGrantedGeolocation(() => runtime.stopped);
        let initialContainerFrame = true;
        observer = new ResizeObserver(() => {
          if (resizeFrame) cancelAnimationFrame(resizeFrame);
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0;
            if (runtime.stopped) return;
            const width = element.clientWidth;
            const height = element.clientHeight;
            const sizeChanged = width !== runtime.hostWidth || height !== runtime.hostHeight;
            runtime.hostWidth = width;
            runtime.hostHeight = height;
            if (width <= 0 || height <= 0 || (!sizeChanged && !initialContainerFrame)) return;
            const restoredInitialScale = initialContainerFrame && savedView && restoreOpeningView && latest.current.framingKey === openingFramingKey;
            initialContainerFrame = false;
            if (sizeChanged) ownedMap.resize();
            // An empty result scope has no bounds. A retry must still keep the saved street camera.
            if (restoredInitialScale || runtime.userMoved || mode !== "global" || ownedMap.getZoom() >= 3.5) return;
            const target = latest.current.bounds;
            if (target && !wideGlobeBounds([target[0], target[1], target[2], target[3]])) return;
            const zoom = globeFillZoom(runtime.hostWidth, runtime.hostHeight);
            if (Math.abs(ownedMap.getZoom() - zoom) > 0.08) ownedMap.jumpTo({ center: ownedMap.getCenter().toArray() as [number, number], zoom });
          });
        });
        observer.observe(element);
        ownedMap.once("render", () => { if (!runtime.stopped) { latest.current.onReady?.(); viewChanged(); } });
        rotate();
      };

      ownedMap.on("style.load", onMapReady);
      ownedMap.on("load", onMapReady);

      cancelHover = attachMapInteractions({
        element,
        ownedMap,
        boundary,
        mode,
        motion,
        signal: abort.signal,
        runtime,
        latest,
        officeBucketsRef,
        coordinateStackByBucket,
        pickUserLocationRef: userLoc.pickUserLocationRef,
        pickReturnFocusRef,
        activeOverlayRef,
        scrubbingRef: zoomHud.scrubbingRef,
        nudgeTargetRef: zoomHud.nudgeTargetRef,
        userForcedOverheadRef: zoomHud.userForcedOverheadRef,
        building3dRef,
        isRotationActive: () => Boolean(rotationFrame),
        stopRotation,
        rotate,
        flatView,
        settleBuildingInteraction,
        syncViewportScanCenter: () => userLoc.syncViewportScanCenter(ownedMap),
        applyUserLocationFix: (fix, flyToFix) => userLoc.applyUserLocationFixRef.current(fix, flyToFix),
        cancelManualPickMode: userLoc.cancelManualPickMode,
        setPickMenu,
        setHoverCard,
        setHoverNearbyCard,
      });
    })().catch(report);

    return () => {
      runtime.stopped = true;
      retryInPlace.current = undefined;
      if (volumeFrame) cancelAnimationFrame(volumeFrame);
      syncOffice.current = null;
      setOfficeVolume(null);
      if (cameraSession.captureView === captureView) delete cameraSession.captureView;
      abort.abort();
      stopRotation();
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      if (runtime.rotationResume) clearTimeout(runtime.rotationResume);
      if (terrainSyncTimer) clearTimeout(terrainSyncTimer);
      if (slowTimer) clearTimeout(slowTimer);
      zoomHud.cleanupZoomScrub();
      cancelHover();
      observer?.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      motion.removeEventListener("change", motionChange);
      handle.current?.dispose();
      handle.current = null;
      mapInstanceRef.current = null;
      mapLoadedRef.current = false;
      userLoc.pickUserLocationRef.current = false;
      userLoc.stopGeolocationTracking();
      userLoc.cancelStreetAssist();
      // A tour or street canvas is tied to this exact map/controller.
      // Release it after clearing the refs so layer restore cannot draw on a dead map.
      if (map) { setDistrict(-1); onMapRelease(); }
      map?.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- map instance lifecycle intentionally depends only on renderer/basemap identity; refs and state setters are stable.
  }, [mode, entrance, basemapKey, supportsRealImagery, rebuildCamera]);
}
