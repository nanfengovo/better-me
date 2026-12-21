import type { Map as MapLibreMap } from "maplibre-gl";
import {
  ARCHITECTURAL_LIGHT_PRESETS,
  sunDirectionENU,
  sunShadowMercatorPerMeter,
  type ArchitecturalChunkData,
  type BuildingFeatureInput,
  type BuildingLayerVisualMode,
} from "./mercator-camera-math";
import { nativeStreetTiles } from "./street-tiles";
import { isTourEstimate, tourBuildings, type DistrictHeights } from "./district-heights";
import { inTowerPass } from "./city-landmarks";
import { collectWater } from "./water-geometry";
import { collectGreenery } from "./urban-greenery";
import { buildArchitecturalChunk } from "./architectural-chunk-builder";
import { createBuildingGlState, extractSerializableBuildings } from "./building-gl-resources";
import {
  CUSTOM_BUILDING_SCENE_LAYER_ID,
  CUSTOM_BUILDING_SHADOW_LAYER_ID,
  createBuildingRenderLayers,
} from "./building-render-layers";

export { CUSTOM_BUILDING_SCENE_LAYER_ID, CUSTOM_BUILDING_SHADOW_LAYER_ID };

type BuildingBounds = [number, number, number, number];
type MeshCoverage = { bounds: BuildingBounds | null; tileEpoch: number; maxBuildings: number; towersOnly: boolean; landscape: string };

// A failed module worker must not transfer a whole district to the UI thread.
// Apply the same ring complexity budget as extraction to a small synchronous batch.
function fitsMainThread(features: readonly BuildingFeatureInput[]) {
  let footprints = 0, vertices = 0;
  for (const { geometry } of features) {
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    footprints += polygons.length;
    if (footprints > 100) return false;
    for (const polygon of polygons) for (const ring of polygon) {
      vertices += ring.length;
      if (vertices > 1600) return false;
    }
  }
  return true;
}

function containsBounds(outer: BuildingBounds, inner: BuildingBounds): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

// querySourceFeatures only visits tiles in the current view. The padded
// extraction box is safe for reuse only when its tile rectangle is present.
function verifiedMeshBounds(features: BuildingFeatureInput[], padded?: BuildingBounds, view?: BuildingBounds) {
  if (!padded || !view || padded === view) return padded ?? view ?? null;
  type Tile = { x: number; y: number; z: number };
  const cells = new Set<number>();
  let level: number | undefined;
  for (const item of features) {
    const cell = (item as { tile?: Tile }).tile;
    if (!cell) continue;
    level ??= cell.z;
    if (cell.z !== level) return view;
    cells.add(cell.y * 2 ** level + cell.x);
  }
  if (level === undefined) return padded; // Non-tiled input.
  const n = 2 ** level;
  const column = (lng: number) => Math.floor((lng + 180) / 360 * n);
  const row = (lat: number) => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * n / 2);
  // A corner just over a tile edge should not discard all of the margin.
  // Test these once per mesh, keeping the per-move check constant time.
  for (const amount of [1, 0.5, 0.25, 0.125]) {
    const bounds = view.map((v, i) => v + (padded[i]! - v) * amount) as BuildingBounds;
    const left = column(bounds[0]), right = column(bounds[2]), top = row(bounds[3]), bottom = row(bounds[1]);
    const total = (right - left + 1) * (bottom - top + 1);
    if (total > cells.size) continue;
    let covered = 0;
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      if (cells.has(y * n + x)) covered++;
    }
    if (covered === total) return bounds;
  }
  return view;
}

export interface Building3DController {
  shadowLayerId: string;
  buildingLayerId: string;
  attach: () => void;
  setVisualState: (mode: BuildingLayerVisualMode, flat: boolean) => void;
  setInteracting?: (active: boolean) => void;
  notifyTileData?: (sourceReplaced?: boolean) => void;
  handleContextLost?: () => void;
  handleContextRestored?: () => void;
  scheduleSync: (immediate?: boolean) => void;
  isRenderingCustom: () => boolean;
  hasLandmark?: (seed: number) => boolean;
  stageApproach?: (center: [number, number]) => (() => void) | undefined;
  setTourHeights?: (value?: DistrictHeights) => void;
  setOfficeLandmark?: (seed: number) => void;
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
    evening?: () => boolean;
    onCustomStateChange?: (active: boolean, towersOnly: boolean) => void;
    onOfficeModel?: (active: boolean) => void;
    onVisualStateChange?: () => void;
  },
): Building3DController {
  let disposed = false;
  let visualMode: BuildingLayerVisualMode = options.initialMode;
  let isFlat = options.initialFlat;
  let explicitInteracting = false;
  let customRenderedReported = false;
  let towersOnlyReported = false;
  let officeSeed = -1;
  let officeModelReported = false;
  let allowDistrict = false;
  let districtGrid: DistrictHeights | undefined;
  let layersAttached = false;
  let attachedCanvas: HTMLCanvasElement | null = null;

  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  let chunk: ArchitecturalChunkData | null = null;
  let approach: { mesh?: ArchitecturalChunkData; expiry?: ReturnType<typeof setTimeout> } | undefined;
  // Keep one uploaded mesh while a reverse zoom briefly crosses its edge.
  // It must not suppress native buildings while outside its coverage.
  let suspended = false;
  const visibleMesh = () => suspended ? null : chunk ?? (approach?.mesh && map.getZoom() > 13 ? approach.mesh : null);
  let lastBuiltFingerprint = "";
  let tileDataEpoch = 0;
  let displayedCoverage: MeshCoverage | null = null;
  let workerInstance: Worker | null = null;
  let workerUnavailable = Boolean(options.disableWorker);
  let workerRequestSeq = 0;
  let pendingBuild: { fingerprint: string; coverage: MeshCoverage } | null = null;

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
    // An arrival is a small overlay, sometimes only a handful of towers.
    // Leave both native passes drawing until a verified viewport is adopted.
    const active = Boolean(
      !disposed && !isFlat && !suspended && glState.programsReady && !glState.programsFailed && displayedCoverage && chunk && chunk.solidVertexCount > 0,
    );
    const towersOnly = active && Boolean(displayedCoverage?.towersOnly);
    if (active !== customRenderedReported || towersOnly !== towersOnlyReported) {
      customRenderedReported = active;
      towersOnlyReported = towersOnly;
      options.onCustomStateChange?.(active, towersOnly);
    }
    const officeModel = active && Boolean(chunk?.landmarkSeeds?.includes(officeSeed));
    if (officeModel !== officeModelReported) {
      officeModelReported = officeModel;
      options.onOfficeModel?.(officeModel);
    }
  };

  const clearApproach = () => {
    if (!approach) return;
    clearTimeout(approach.expiry);
    approach = undefined;
    if (!chunk && !disposed) {
      glState.chunkUploaded = false;
      notifyCustomActive();
      map.triggerRepaint?.();
    }
  };

  const disposeWorker = () => {
    if (workerInstance) {
      workerInstance.terminate();
      workerInstance = null;
    }
  };

  const readViewportBounds = (): BuildingBounds | undefined => {
    try {
      const bounds = map.getBounds?.();
      if (bounds) return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
    } catch { /* The map can be unavailable during teardown. */ }
  };

  const clearDisplayedChunk = () => {
    displayedCoverage = null;
    suspended = false;
    if (!chunk) return;
    chunk = null;
    glState.chunkUploaded = false;
    lastBuiltFingerprint = "";
    notifyCustomActive();
    map.triggerRepaint?.();
  };

  const clearChunkIfPresent = () => {
    workerRequestSeq++;
    pendingBuild = null;
    clearApproach();
    clearDisplayedChunk();
  };

  const adoptBuiltChunk = (nextChunk: ArchitecturalChunkData, fingerprint: string, coverage: MeshCoverage) => {
    if (disposed || isFlat) return;
    pendingBuild = null;
    const viewport = coverage.bounds && readViewportBounds();
    if (viewport && coverage.bounds && !containsBounds(coverage.bounds, viewport)) return;
    if (!nextChunk.solidVertexCount) {
      clearDisplayedChunk();
      return;
    }
    suspended = false;
    chunk = nextChunk;
    clearApproach();
    displayedCoverage = coverage;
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
        pendingBuild = null;
        workerUnavailable = true;
        disposeWorker();
        if (!disposed && !isFlat) scheduleSync(true);
      };
      workerInstance = worker;
      return worker;
    } catch {
      workerUnavailable = true;
      return null;
    }
  };

  // Never claim the arrival mesh covers the viewport. A regular sync supersedes
  // it, and a drag or a fresh flight invalidates it even if the provider stalls.
  const stageApproach = ([originLng, originLat]: [number, number]) => {
    if (disposed || isFlat || !layersAttached || !allowDistrict || chunk || pendingBuild) return;
    clearApproach();
    const tiles = nativeStreetTiles(map, originLng, originLat);
    const worker = tiles.length ? ensureWorker() : null;
    if (!worker) return;
    const arrival: NonNullable<typeof approach> = {};
    approach = arrival;
    const requestId = ++workerRequestSeq;
    worker.onmessage = (event: MessageEvent<{ requestId: number; chunk?: ArchitecturalChunkData }>) => {
      const result = event.data;
      if (disposed || isFlat || arrival !== approach || result.requestId !== requestId || requestId !== workerRequestSeq ||
        !result.chunk?.solidVertexCount || chunk) return;
      arrival.mesh = result.chunk;
      glState.chunkUploaded = false;
      map.triggerRepaint?.();
    };
    try {
      worker.postMessage({ requestId, approach: tiles, grid: districtGrid, features: [], originLng, originLat, maxBuildings: 1650 },
        tiles.map(tile => tile.bytes));
    } catch { clearApproach(); return; }
    return () => {
      if (arrival !== approach) return;
      if (map.isMoving?.() || isFlat || map.getZoom() < 13) clearApproach();
      else arrival.expiry = setTimeout(clearApproach, 1200);
    };
  };

  const keepViewportCovered = () => {
    if (approach?.expiry) clearApproach();
    const displayed = displayedCoverage?.bounds;
    const pending = pendingBuild?.coverage.bounds;
    if (!displayed && !pending) return;
    const viewport = readViewportBounds();
    if (!viewport) return;
    if (displayed) {
      const outside = !containsBounds(displayed, viewport);
      const center = map.getCenter();
      if (outside && (map.getZoom() < 10 || center.lng < displayed[0] || center.lng > displayed[2] ||
          center.lat < displayed[1] || center.lat > displayed[3])) {
        clearDisplayedChunk();
      } else if (suspended !== outside) {
        suspended = outside;
        notifyCustomActive();
        map.triggerRepaint?.();
      }
    }
    if (pending && !containsBounds(pending, viewport)) {
      workerRequestSeq++;
      pendingBuild = null;
    }
  };

  const syncGeometry = (preferSync = false) => {
    if (disposed || isFlat || typeof map.querySourceFeatures !== "function") return;
    const zoom = map.getZoom?.() ?? 0;
    if (zoom <= 13) {
      clearChunkIfPresent();
      return;
    }

    const center = map.getCenter?.();
    if (!center) return;
    // Wait for all visible vector tiles before replacing their native extrusion layer.
    if (map.isSourceLoaded?.(options.sourceId) === false) return;
    const maxBuildings = zoom < 13.8 ? 940 : 4500;

    const viewport = readViewportBounds();
    let viewportBounds: BuildingBounds | undefined;
    let cullBounds: BuildingBounds | undefined;
    if (viewport) {
      const [west, south, east, north] = viewport;
      if (viewport.every(Number.isFinite) && east >= west && north >= south && west >= -180 && east <= 180 && east - west <= 180) {
        viewportBounds = viewport;
        const padLng = Math.max(0.0032, (east - west) * 0.28);
        const padLat = Math.max(0.0032, (north - south) * 0.28);
        if (west - padLng >= -180 && east + padLng <= 180) {
          cullBounds = [west - padLng, south - padLat, east + padLng, north + padLat];
        }
      }
    }

    const landscape = zoom < 14 || !allowDistrict ? "" : `${Math.round(center.lng * 360)}:${Math.round(center.lat * 400)}`;
    if (!preferSync && viewportBounds && displayedCoverage?.bounds && displayedCoverage.landscape === landscape &&
        tileDataEpoch === displayedCoverage.tileEpoch && maxBuildings === displayedCoverage.maxBuildings &&
        containsBounds(displayedCoverage.bounds, viewportBounds)) return;

    let rawFeatures: BuildingFeatureInput[];
    try {
      rawFeatures = map.querySourceFeatures(options.sourceId, {
        sourceLayer: "building", filter: ["any", ["has", "render_height"], ["has", "height"]],
      }) as unknown as BuildingFeatureInput[];
    } catch {
      clearChunkIfPresent();
      return;
    }
    if (!rawFeatures.length) {
      clearChunkIfPresent();
      return;
    }
    refreshCanvasClientWidth();

    const rawCoverage = rawFeatures;
    rawFeatures = tourBuildings(rawFeatures, districtGrid);
    const paddedBounds = cullBounds;
    let extraction = extractSerializableBuildings(rawFeatures, center.lng, center.lat, maxBuildings, cullBounds);
    if (!extraction.features.length && cullBounds && viewportBounds) {
      cullBounds = viewportBounds;
      extraction = extractSerializableBuildings(rawFeatures, center.lng, center.lat, maxBuildings, cullBounds);
    }
    let towersOnly = false, meshLimit = maxBuildings;
    if (!extraction.features.length && allowDistrict) {
      // The matching low-rise style layer stays visible. Never drop a building to meet the budget.
      const towers = rawFeatures.filter(f => !isTourEstimate(f) && inTowerPass(f.id, Number(f.properties?.render_height ?? f.properties?.height)));
      // During a landmark tour, show the estimated upper floors of
      // anonymous groups above the provider's native 5 m base.
      const augmented = districtGrid ? rawFeatures.filter(isTourEstimate).map(feature => ({
        ...feature, properties: { ...feature.properties, render_min_height: 5 }
      })) : [];
      // Restoring the padded bounds is important here. Otherwise the first
      // degree of orbit would invalidate the new district in the next frame.
      // Dense grids have many simple rectangular parts. Permit more of
      // those only in the worker's high-rise pass, at the same point budget.
      if (zoom >= 14.6) meshLimit = 6800;
      const skyline = augmented.length ? [...towers, ...augmented] : towers;
      cullBounds = paddedBounds;
      extraction = extractSerializableBuildings(skyline, center.lng, center.lat, meshLimit, cullBounds, maxBuildings * 16);
      if (!extraction.features.length && cullBounds && viewportBounds) {
        cullBounds = viewportBounds;
        extraction = extractSerializableBuildings(skyline, center.lng, center.lat, meshLimit, cullBounds, maxBuildings * 16);
      }
      if (augmented.length && !extraction.features.length) {
        extraction = extractSerializableBuildings(towers, center.lng, center.lat, meshLimit, cullBounds, maxBuildings * 16);
      }
      towersOnly = true;
    }
    const { features } = extraction;
    if (!features.length) {
      clearChunkIfPresent();
      return;
    }
    const greeneryInput = landscape
      ? collectGreenery(map, options.sourceId, center.lng, center.lat, zoom, { view: "district" }) : undefined;
    // Include the native low buildings in tree exclusion zones too. If that
    // exceeds the budget, retain the mapped green surfaces without planting.
    const pad = 0.0075 / Math.max(0.15, Math.cos(center.lat * Math.PI / 180));
    const exclusion = towersOnly && greeneryInput
      ? extractSerializableBuildings(rawFeatures, center.lng, center.lat, 2300,
        [center.lng - pad, center.lat - 0.0075, center.lng + pad, center.lat + 0.0075])
      : undefined;
    const obstructions = exclusion?.features;
    const greenery = obstructions && !obstructions.length ? undefined : greeneryInput;
    const water = landscape ? collectWater(map, options.sourceId, center.lng, center.lat) : undefined;
    const fingerprint = [towersOnly, extraction.fingerprint, exclusion?.fingerprint, greenery?.fingerprint, water?.fingerprint].join(":");
    const coverage = { bounds: verifiedMeshBounds(rawCoverage, cullBounds, viewportBounds), tileEpoch: tileDataEpoch, maxBuildings, towersOnly, landscape };
    if (fingerprint === pendingBuild?.fingerprint) {
      pendingBuild.coverage = coverage;
      return;
    }
    const requestId = ++workerRequestSeq;
    pendingBuild = null;
    if (chunk && fingerprint === lastBuiltFingerprint) {
      displayedCoverage = coverage;
      if (suspended) {
        suspended = false;
        notifyCustomActive();
        map.triggerRepaint?.();
      }
      return;
    }

    // Large first views and restores can include thousands of disjoint building parts.
    const useWorker = allowDistrict || !preferSync || !fitsMainThread(features) || features.some(f => f.geometry.type === "MultiPolygon");
    const worker = useWorker ? ensureWorker() : null;
    if (worker) {
      worker.onmessage = (event: MessageEvent<{ requestId: number; chunk?: ArchitecturalChunkData; error?: string }>) => {
        if (disposed || event.data.requestId !== workerRequestSeq || !pendingBuild) return;
        if (event.data.chunk) adoptBuiltChunk(event.data.chunk, fingerprint, pendingBuild.coverage);
        else clearChunkIfPresent();
      };
      try {
        pendingBuild = { fingerprint, coverage };
        worker.postMessage({ requestId, features, greenery, water, obstructions, originLng: center.lng, originLat: center.lat, maxBuildings: meshLimit });
        return;
      } catch {
        workerUnavailable = true;
        disposeWorker();
      }
    }

    if (useWorker && !fitsMainThread(features)) {
      clearChunkIfPresent();
      return;
    }
    adoptBuiltChunk(buildArchitecturalChunk(features, center.lng, center.lat, maxBuildings), fingerprint, coverage);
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
    }, interacting ? 120 : 82);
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

  const { waterLayer, shadowLayer, architecturalLayer } = createBuildingRenderLayers({
    map,
    glState,
    isDisposed: () => disposed,
    isFlat: () => isFlat,
    getVisualMode: () => visualMode === "street" && options.evening?.() ? "evening" : visualMode,
    getChunk: visibleMesh,
    getOfficeSeed: () => officeSeed,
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

    const styles = map.getStyle?.()?.layers ?? [];
    allowDistrict = styles.some(layer => layer.id.endsWith(":low-rises"));
    const beforeId = styles.find((layer) => layer.id.endsWith(":3d"))?.id;
    try {
      refreshCanvasClientWidth();
      map.on?.("resize", refreshCanvasClientWidth);
      map.on?.("move", keepViewportCovered);
      if (canvas && typeof canvas.addEventListener === "function") {
        attachedCanvas = canvas;
        canvas.addEventListener("webglcontextlost", onCanvasContextLost);
        canvas.addEventListener("webglcontextrestored", onCanvasContextRestored);
      }
      const shore = styles.findIndex(layer => layer.id === "basemap:water");
      if (allowDistrict && shore >= 0 && !map.getLayer?.(waterLayer.id)) {
        map.addLayer(waterLayer as unknown as Parameters<MapLibreMap["addLayer"]>[0], styles[shore + 1]?.id ?? beforeId);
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
    stageApproach,
    hasLandmark: seed => customRenderedReported && Boolean(chunk?.landmarkSeeds?.includes(seed)),
    setVisualState(mode, flat) {
      const changed = visualMode !== mode || isFlat !== flat;
      visualMode = mode;
      const restoring = isFlat && !flat;
      if (flat && !isFlat) {
        clearApproach();
        workerRequestSeq++;
        pendingBuild = null;
      }
      isFlat = flat;
      if (restoring && (!chunk || tileDataEpoch !== displayedCoverage?.tileEpoch)) scheduleSync(false);
      notifyCustomActive();
      if (changed) options.onVisualStateChange?.();
      map.triggerRepaint?.();
    },
    setInteracting(active) {
      if (disposed || explicitInteracting === active) return;
      explicitInteracting = active;
      if (!active && !isFlat && chunk && chunk.solidVertexCount > 0) map.triggerRepaint?.();
    },
    notifyTileData(sourceReplaced) {
      // A source-wide replacement invalidates both pending and cached meshes.
      // Ordinary tile arrivals can still reuse a complete district while moving.
      if (sourceReplaced) clearChunkIfPresent();
      tileDataEpoch += 1;
    },
    handleContextLost,
    handleContextRestored,
    scheduleSync,
    isRenderingCustom: () => customRenderedReported,
    setTourHeights(next) {
      if (disposed || next === districtGrid) return;
      if (districtGrid) clearChunkIfPresent();
      else {
        workerRequestSeq++;
        pendingBuild = null;
      }
      districtGrid = next;
      tileDataEpoch++;
      if (!isFlat) scheduleSync(false);
    },
    setOfficeLandmark(seed) {
      if (officeSeed === seed) return;
      officeSeed = seed;
      notifyCustomActive();
      map.triggerRepaint?.();
    },
    dispose() {
      disposed = true;
      clearApproach();
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = undefined;
      disposeWorker();
      if (attachedCanvas && typeof attachedCanvas.removeEventListener === "function") {
        attachedCanvas.removeEventListener("webglcontextlost", onCanvasContextLost);
        attachedCanvas.removeEventListener("webglcontextrestored", onCanvasContextRestored);
        attachedCanvas = null;
      }
      try {
        map.off?.("resize", refreshCanvasClientWidth);
        map.off?.("move", keepViewportCovered);
        if (map.getLayer?.(waterLayer.id)) map.removeLayer?.(waterLayer.id);
        if (map.getLayer?.(CUSTOM_BUILDING_SCENE_LAYER_ID)) map.removeLayer?.(CUSTOM_BUILDING_SCENE_LAYER_ID);
        if (map.getLayer?.(CUSTOM_BUILDING_SHADOW_LAYER_ID)) map.removeLayer?.(CUSTOM_BUILDING_SHADOW_LAYER_ID);
      } catch {
        // Ignore teardown errors when map is already destroyed.
      }
      glState.disposeGlResources();
    },
  };
}
