import type { Map as MapLibreMap } from "maplibre-gl";
import {
  ARCHITECTURAL_LIGHT_PRESETS,
  sunDirectionENU,
  sunShadowMercatorPerMeter,
  type ArchitecturalChunkData,
  type BuildingFeatureInput,
  type BuildingLayerVisualMode,
} from "./mercator-camera-math";
import { buildArchitecturalChunk } from "./architectural-chunk-builder";
import { createBuildingGlState, extractSerializableBuildings } from "./building-gl-resources";
import {
  CUSTOM_BUILDING_SCENE_LAYER_ID,
  CUSTOM_BUILDING_SHADOW_LAYER_ID,
  createBuildingRenderLayers,
} from "./building-render-layers";

export { CUSTOM_BUILDING_SCENE_LAYER_ID, CUSTOM_BUILDING_SHADOW_LAYER_ID };

export interface Building3DController {
  shadowLayerId: string;
  buildingLayerId: string;
  attach: () => void;
  setVisualState: (mode: BuildingLayerVisualMode, flat: boolean) => void;
  setInteracting?: (active: boolean) => void;
  notifyTileData?: () => void;
  handleContextLost?: () => void;
  handleContextRestored?: () => void;
  scheduleSync: (immediate?: boolean) => void;
  isRenderingCustom: () => boolean;
  dispose: () => void;
}

/**
 * Attach WebGL2 directional shadow / contact AO and procedural architectural facade layers
 * to a MapLibre map while preserving native `basemap:building:3d` layers as a fallback.
 */
export function createBuilding3DController(
  map: MapLibreMap,
  options: {
    sourceId: string;
    initialMode: BuildingLayerVisualMode;
    initialFlat: boolean;
    disableWorker?: boolean;
    onCustomStateChange?: (active: boolean) => void;
  },
): Building3DController {
  let disposed = false;
  let visualMode: BuildingLayerVisualMode = options.initialMode;
  let isFlat = options.initialFlat;
  let explicitInteracting = false;
  let customRenderedReported = false;
  let layersAttached = false;
  let attachedCanvas: HTMLCanvasElement | null = null;

  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  let chunk: ArchitecturalChunkData | null = null;
  let lastBuiltFingerprint = "";
  let tileDataEpoch = 0;
  let lastSyncedTileEpoch = -1;
  let lastSyncedBounds: [number, number, number, number] | null = null;
  let lastSyncedLowZoomFilter = false;
  let workerInstance: Worker | null = null;
  let workerUnavailable = Boolean(options.disableWorker);
  let workerRequestSeq = 0;

  const glState = createBuildingGlState();
  let cachedClientWidth = 0;
  let cachedSunMode: BuildingLayerVisualMode | null = null;
  let cachedSunDir: [number, number, number] = [0, 0, 1];
  let cachedShadowKey = "";
  let cachedShadowProj: [number, number] = [0, 0];

  const refreshCanvasClientWidth = () => {
    try {
      const w = map.getCanvas?.()?.clientWidth ?? 0;
      if (w > 0) cachedClientWidth = w;
    } catch {
      /* Ignore synthetic canvas stubs */
    }
  };

  const isMapInteracting = () => {
    if (explicitInteracting) return true;
    const motionMap = map as unknown as { isMoving?: () => boolean; isZooming?: () => boolean; isRotating?: () => boolean };
    return Boolean(motionMap.isMoving?.() || motionMap.isZooming?.() || motionMap.isRotating?.());
  };

  const getCachedSunDir = (mode: BuildingLayerVisualMode): [number, number, number] => {
    if (cachedSunMode !== mode) {
      cachedSunMode = mode;
      const preset = ARCHITECTURAL_LIGHT_PRESETS[mode];
      cachedSunDir = sunDirectionENU(preset.sunAzimuthDeg, preset.sunElevationDeg);
    }
    return cachedSunDir;
  };

  const getCachedShadowProj = (mode: BuildingLayerVisualMode, mercPerMeter: number): [number, number] => {
    const key = `${mode}:${mercPerMeter}`;
    if (cachedShadowKey !== key) {
      cachedShadowKey = key;
      const preset = ARCHITECTURAL_LIGHT_PRESETS[mode];
      cachedShadowProj = sunShadowMercatorPerMeter(preset.sunAzimuthDeg, preset.sunElevationDeg, mercPerMeter);
    }
    return cachedShadowProj;
  };

  const notifyCustomActive = () => {
    const active = Boolean(
      !disposed && !isFlat && glState.programsReady && !glState.programsFailed && chunk && chunk.solidVertexCount > 0,
    );
    if (active !== customRenderedReported) {
      customRenderedReported = active;
      options.onCustomStateChange?.(active);
    }
  };

  const disposeWorker = () => {
    if (workerInstance) {
      workerInstance.terminate();
      workerInstance = null;
    }
  };

  const adoptBuiltChunk = (nextChunk: ArchitecturalChunkData, fingerprint: string) => {
    if (disposed || isFlat || !nextChunk.solidVertexCount) return;
    if (
      chunk &&
      chunk.signature === nextChunk.signature &&
      Math.abs(chunk.originX - nextChunk.originX) < 0.002 &&
      Math.abs(chunk.originY - nextChunk.originY) < 0.002
    ) {
      lastBuiltFingerprint = fingerprint;
      return;
    }
    chunk = nextChunk;
    glState.chunkUploaded = false;
    lastBuiltFingerprint = fingerprint;
    notifyCustomActive();
    map.triggerRepaint?.();
  };

  const ensureWorker = (): Worker | null => {
    if (workerUnavailable || disposed) return null;
    if (workerInstance) return workerInstance;
    if (typeof Worker !== "function") {
      workerUnavailable = true;
      return null;
    }
    try {
      const worker = new Worker(new URL("../building-3d-worker.ts", import.meta.url), { type: "module" });
      worker.onerror = () => {
        workerUnavailable = true;
        disposeWorker();
      };
      workerInstance = worker;
      return worker;
    } catch {
      workerUnavailable = true;
      return null;
    }
  };

  const clearChunkIfPresent = () => {
    lastSyncedBounds = null;
    if (chunk && chunk.featureCount > 0) {
      chunk = null;
      glState.chunkUploaded = false;
      lastBuiltFingerprint = "";
      notifyCustomActive();
    }
  };

  const syncGeometry = (preferSync = false) => {
    if (disposed || isFlat || typeof map.querySourceFeatures !== "function") return;
    const zoom = map.getZoom?.() ?? 0;
    if (zoom < 13.1) {
      clearChunkIfPresent();
      return;
    }

    const center = map.getCenter?.();
    if (!center) return;
    const lowZoomFilter = zoom < 13.8;
    const maxBuildings = lowZoomFilter ? 940 : 1280;

    let viewportBounds: [number, number, number, number] | undefined;
    let cullBounds: [number, number, number, number] | undefined;
    try {
      const rawBounds = (map as unknown as {
        getBounds?: () => { getWest: () => number; getSouth: () => number; getEast: () => number; getNorth: () => number };
      }).getBounds?.();
      if (rawBounds && typeof rawBounds.getWest === "function") {
        const west = rawBounds.getWest();
        const south = rawBounds.getSouth();
        const east = rawBounds.getEast();
        const north = rawBounds.getNorth();
        if (
          Number.isFinite(west) && Number.isFinite(south) && Number.isFinite(east) && Number.isFinite(north) &&
          east >= west && north >= south && west >= -180 && east <= 180 && (east - west) <= 180
        ) {
          viewportBounds = [west, south, east, north];
          const padLng = Math.max(0.0032, (east - west) * 0.28);
          const padLat = Math.max(0.0032, (north - south) * 0.28);
          if (west - padLng >= -180 && east + padLng <= 180) {
            cullBounds = [west - padLng, south - padLat, east + padLng, north + padLat];
          }
        }
      }
    } catch {
      viewportBounds = undefined;
      cullBounds = undefined;
    }

    if (
      !preferSync && chunk && chunk.featureCount > 0 && viewportBounds && lastSyncedBounds &&
      tileDataEpoch === lastSyncedTileEpoch && lowZoomFilter === lastSyncedLowZoomFilter &&
      viewportBounds[0] >= lastSyncedBounds[0] && viewportBounds[1] >= lastSyncedBounds[1] &&
      viewportBounds[2] <= lastSyncedBounds[2] && viewportBounds[3] <= lastSyncedBounds[3]
    ) {
      return;
    }

    let rawFeatures: BuildingFeatureInput[];
    try {
      const queryOptions = (lowZoomFilter
        ? { sourceLayer: "building", filter: [">=", ["to-number", ["coalesce", ["get", "render_height"], ["get", "height"]], 0], 4.5] }
        : { sourceLayer: "building", filter: ["any", ["has", "render_height"], ["has", "height"]] }) as unknown as Parameters<MapLibreMap["querySourceFeatures"]>[1];
      rawFeatures = map.querySourceFeatures(options.sourceId, queryOptions) as unknown as BuildingFeatureInput[];
    } catch {
      return;
    }
    if (!rawFeatures.length) {
      clearChunkIfPresent();
      return;
    }
    refreshCanvasClientWidth();

    const { features, fingerprint } = extractSerializableBuildings(rawFeatures, center.lng, center.lat, maxBuildings, cullBounds);
    if (!features.length) {
      clearChunkIfPresent();
      return;
    }
    lastSyncedBounds = cullBounds ?? null;
    lastSyncedTileEpoch = tileDataEpoch;
    lastSyncedLowZoomFilter = lowZoomFilter;
    if (chunk && fingerprint === lastBuiltFingerprint) return;

    const worker = preferSync ? null : ensureWorker();
    if (worker) {
      const requestId = ++workerRequestSeq;
      worker.onmessage = (event: MessageEvent<{ requestId: number; chunk?: ArchitecturalChunkData; error?: string }>) => {
        if (disposed || event.data.requestId !== workerRequestSeq) return;
        if (event.data.chunk) adoptBuiltChunk(event.data.chunk, fingerprint);
      };
      try {
        worker.postMessage({ requestId, features, originLng: center.lng, originLat: center.lat, maxBuildings });
        return;
      } catch {
        workerUnavailable = true;
        disposeWorker();
      }
    }

    adoptBuiltChunk(buildArchitecturalChunk(features, center.lng, center.lat, maxBuildings), fingerprint);
  };

  const scheduleSync = (immediate = false) => {
    if (disposed) return;
    if (syncTimer) clearTimeout(syncTimer);
    if (immediate) {
      syncTimer = undefined;
      syncGeometry(true);
      return;
    }
    const interacting = isMapInteracting();
    syncTimer = setTimeout(() => {
      syncTimer = undefined;
      if (disposed) return;
      if (isMapInteracting()) {
        scheduleSync(false);
        return;
      }
      syncGeometry(false);
    }, interacting ? 220 : 160);
  };

  const handleContextLost = () => {
    if (disposed) return;
    glState.resetLostContext(null);
    notifyCustomActive();
  };

  const handleContextRestored = () => {
    if (disposed) return;
    let nextGl: WebGL2RenderingContext | null = null;
    try {
      const canvas = map.getCanvas?.();
      if (canvas && typeof canvas.getContext === "function") nextGl = canvas.getContext("webgl2");
    } catch {
      nextGl = null;
    }
    glState.resetLostContext(nextGl);
    if (nextGl && glState.ensurePrograms(nextGl)) {
      glState.uploadChunkIfNeeded(nextGl, chunk);
    }
    notifyCustomActive();
    map.triggerRepaint?.();
  };

  const onCanvasContextLost = (event: Event) => {
    event.preventDefault?.();
    handleContextLost();
  };

  const onCanvasContextRestored = () => {
    handleContextRestored();
  };

  const { shadowLayer, architecturalLayer } = createBuildingRenderLayers({
    map,
    glState,
    isDisposed: () => disposed,
    isFlat: () => isFlat,
    getVisualMode: () => visualMode,
    getChunk: () => chunk,
    getCachedClientWidth: () => cachedClientWidth,
    refreshCanvasClientWidth,
    isMapInteracting,
    notifyCustomActive,
    getCachedSunDir,
    getCachedShadowProj,
  });

  const attach = () => {
    if (disposed || layersAttached || typeof map.addLayer !== "function" || typeof map.getStyle !== "function") return;
    let canvas: HTMLCanvasElement | undefined;
    try {
      canvas = map.getCanvas?.();
      if (!canvas || typeof canvas.getContext !== "function") return;
      const probeGl = canvas.getContext("webgl2");
      if (!probeGl || !glState.ensurePrograms(probeGl)) return;
    } catch {
      return;
    }

    const beforeId = (map.getStyle?.()?.layers ?? []).find((layer) => layer.id.endsWith(":3d"))?.id;
    try {
      refreshCanvasClientWidth();
      (map as unknown as { on?: (event: string, listener: () => void) => void }).on?.("resize", refreshCanvasClientWidth);
      if (canvas && typeof canvas.addEventListener === "function") {
        attachedCanvas = canvas;
        canvas.addEventListener("webglcontextlost", onCanvasContextLost);
        canvas.addEventListener("webglcontextrestored", onCanvasContextRestored);
      }
      if (!map.getLayer?.(CUSTOM_BUILDING_SHADOW_LAYER_ID)) {
        map.addLayer(shadowLayer as unknown as Parameters<MapLibreMap["addLayer"]>[0], beforeId);
      }
      if (!map.getLayer?.(CUSTOM_BUILDING_SCENE_LAYER_ID)) {
        map.addLayer(architecturalLayer as unknown as Parameters<MapLibreMap["addLayer"]>[0], beforeId);
      }
      layersAttached = true;
      scheduleSync(true);
    } catch {
      // Leave native fill-extrusion intact on unsupported runtimes.
    }
  };

  return {
    shadowLayerId: CUSTOM_BUILDING_SHADOW_LAYER_ID,
    buildingLayerId: CUSTOM_BUILDING_SCENE_LAYER_ID,
    attach,
    setVisualState(mode, flat) {
      visualMode = mode;
      isFlat = flat;
      notifyCustomActive();
      map.triggerRepaint?.();
    },
    setInteracting(active) {
      if (disposed || explicitInteracting === active) return;
      explicitInteracting = active;
      if (!active && !isFlat && chunk && chunk.solidVertexCount > 0) map.triggerRepaint?.();
    },
    notifyTileData() {
      tileDataEpoch += 1;
    },
    handleContextLost,
    handleContextRestored,
    scheduleSync,
    isRenderingCustom: () => customRenderedReported,
    dispose() {
      disposed = true;
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = undefined;
      disposeWorker();
      if (attachedCanvas && typeof attachedCanvas.removeEventListener === "function") {
        attachedCanvas.removeEventListener("webglcontextlost", onCanvasContextLost);
        attachedCanvas.removeEventListener("webglcontextrestored", onCanvasContextRestored);
        attachedCanvas = null;
      }
      try {
        (map as unknown as { off?: (event: string, listener: () => void) => void }).off?.("resize", refreshCanvasClientWidth);
        if (map.getLayer?.(CUSTOM_BUILDING_SCENE_LAYER_ID)) map.removeLayer?.(CUSTOM_BUILDING_SCENE_LAYER_ID);
        if (map.getLayer?.(CUSTOM_BUILDING_SHADOW_LAYER_ID)) map.removeLayer?.(CUSTOM_BUILDING_SHADOW_LAYER_ID);
      } catch {
        // Ignore teardown errors when map is already destroyed.
      }
      glState.disposeGlResources();
    },
  };
}
