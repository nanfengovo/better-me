import * as C from "cesium";
import { getWorkspaceTheme, type WorkspacePalette } from "../../../themes/workspace-theme";
import { createSceneSymbols } from "./scene-symbols";
import { attachCityLayer } from "./city-layer";
import type { MapBucket } from "@better-me/opportunities";
import type { AtlasPrototypeProps } from "../prototypes/types";
import { loadBoundary } from "../prototypes/types";
import { ATLAS_BASEMAPS, attributionHtml } from "../prototypes/basemaps";
import { haversineDistanceMeters } from "../prototypes/user-location";
import { activeMapFocus } from "../map-focus";
import { takeCameraRequests } from "../prototypes/camera-session";
import { createSceneReconciler, isSceneOffice, sceneDetailForZoom, type SceneDetail, type SceneMarker } from "./scene-model";
import { boundaryRings } from "./boundary-lines";
import { SCENE_QUALITY, describeSceneFailure, globeOverviewRange, heightToZoom, validateSceneSource, zoomToHeight, type SceneFailure, type SceneQuality, type SceneSource, type SceneSurface, type SceneSurfaceStatus } from "./config";

export type NativeSceneCamera = { position: C.Cartesian3; heading: number; pitch: number; roll: number };
export type SceneStatus = { phase: "loading" | "ready" | "error"; rootRequests: number; failure?: SceneFailure; tiles?: { pending: number; processing: number; visible: boolean } };
export type SceneStats = { detail: SceneDetail; markers: number; coordinates: number; nearby: number; canScan: boolean };
export type CesiumAtlasHandle = { update: (props: AtlasPrototypeProps) => void; source: (source: SceneSource) => void; surface: (surface: SceneSurface) => void; quality: (quality: SceneQuality) => void; navigate: (action: "in" | "out" | "north" | "overhead" | "tilt") => void; fitBuckets: (ids: readonly string[]) => void; scanViewport: () => void; dispose: () => void };
type Callbacks = { chooseCities?: (cities: MapBucket[]) => void; status: (status: SceneStatus) => void; pick: (ids: string[]) => void; camera: (view: NativeSceneCamera) => void; stats?: (stats: SceneStats) => void; surfaceStatus?: (status: SceneSurfaceStatus) => void; initialCamera?: NativeSceneCamera };
function scenePalette(visual: AtlasPrototypeProps["visual"]) {
  return getWorkspaceTheme(visual?.workspaceThemeId)[visual?.theme ?? "dark"];
}
function anchorKindColor(kind: string, colors: WorkspacePalette) {
  if (kind === "rental-candidate") return colors.warning;
  if (kind === "partner-work") return colors.accent;
  if (kind === "custom") return colors.textSecondary;
  return colors.info;
}
function routeModeColor(mode: NonNullable<NonNullable<AtlasPrototypeProps["commuteOverlay"]>["activeRoute"]>["mode"], colors: WorkspacePalette) {
  if (mode === "cycling") return colors.accent;
  if (mode === "driving") return colors.action;
  if (mode === "walking") return colors.textMuted;
  return colors.info;
}
function housingStatusColor(status: string, colors: WorkspacePalette) {
  if (status === "signed") return colors.accent;
  if (status === "visited") return colors.warning;
  if (status === "eliminated") return colors.textMuted;
  return colors.danger;
}
function validPosition(latitude: number, longitude: number) {
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}
const countMarkerImageCache = new Map<string, string>();
const MAX_COUNT_MARKER_CACHE = 512;

function countMarkerImage(count: number) {
  const label = count > 999 ? "999+" : String(count);
  const cached = countMarkerImageCache.get(label);
  if (cached) return cached;
  const uri = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="29" fill="white" stroke="#191919" stroke-width="3"/><circle cx="32" cy="32" r="24" fill="none" stroke="#292929" stroke-opacity=".45" stroke-width="1.5"/><text x="32" y="34" dominant-baseline="middle" text-anchor="middle" font-family="Arial,sans-serif" font-weight="700" font-size="${label.length > 3 ? 19 : 24}" fill="#111111">${label}</text></svg>`)}`;
  if (countMarkerImageCache.size >= MAX_COUNT_MARKER_CACHE) {
    const oldestKey = countMarkerImageCache.keys().next().value;
    if (oldestKey !== undefined) countMarkerImageCache.delete(oldestKey);
  }
  countMarkerImageCache.set(label, uri);
  return uri;
}

/** One CesiumWidget owns the scene. Source, quality, data and theme updates never reconstruct it. */
export function createCesiumAtlas(element: HTMLElement, initial: AtlasPrototypeProps, callbacks: Callbacks): CesiumAtlasHandle {
  const viewer = new C.CesiumWidget(element, {
    baseLayer: false, terrainProvider: new C.EllipsoidTerrainProvider(),
    scene3DOnly: true, requestRenderMode: true, maximumRenderTimeChange: Infinity,
    useBrowserRecommendedResolution: true,
    shouldAnimate: false, shadows: false, skyBox: false, showRenderLoopErrors: false,
  });
  const { scene, camera } = viewer;
  const cleanup: Array<() => void> = [];
  try {
  let colors = scenePalette(initial.visual);
  let symbols = createSceneSymbols(colors);
  const boundaryInk = new C.ConstantProperty();
  const boundaryMaterial = new C.ColorMaterialProperty(boundaryInk);
  let groupInk = new C.Color();
  function paintGlobe() {
    scene.backgroundColor = C.Color.fromCssColorString(colors.canvas);
    scene.globe.baseColor = C.Color.lerp(C.Color.fromCssColorString(colors.rail), C.Color.fromCssColorString(colors.accent), .26, new C.Color());
    boundaryInk.setValue(C.Color.fromCssColorString(colors.railMarker).withAlpha(.50));
    // One neutral texture per count stays in the atlas across theme changes.
    groupInk = C.Color.lerp(C.Color.fromCssColorString(colors.accent), C.Color.fromCssColorString(colors.railMarker), .62, new C.Color());
  }
  paintGlobe();
  // A fixed diffuse key keeps all hemispheres legible without a real-time night side.
  scene.globe.enableLighting = true;
  scene.globe.lambertDiffuseMultiplier = 0.68;
  scene.light = new C.DirectionalLight({ direction: new C.Cartesian3(-0.22, -0.62, -0.75), intensity: 1.6 });
  scene.globe.showGroundAtmosphere = true;
  scene.globe.atmosphereLightIntensity = 8.8;
  scene.globe.tileCacheSize = 256;
  scene.globe.preloadSiblings = true;
  if (scene.skyAtmosphere) {
    scene.skyAtmosphere.show = true;
    scene.skyAtmosphere.hueShift = -0.02;
    scene.skyAtmosphere.saturationShift = 0.04;
    scene.skyAtmosphere.brightnessShift = -0.05;
  }
  if (scene.fog) {
    scene.fog.enabled = true;
    scene.fog.density = 0.00015;
  }
  if (scene.postProcessStages?.fxaa) scene.postProcessStages.fxaa.enabled = false;
  scene.screenSpaceCameraController.minimumZoomDistance = 40;
  scene.screenSpaceCameraController.maximumZoomDistance = 30_000_000;
  scene.screenSpaceCameraController.zoomFactor = 7.5;
  scene.screenSpaceCameraController.inertiaSpin = 0.88;
  scene.screenSpaceCameraController.inertiaTranslate = 0.88;
  scene.screenSpaceCameraController.inertiaZoom = 0.66;
  // Keep SDK copyright and dynamic tileset credits in the normal, visible credit area.
  const sourceCredit = new C.Credit("BetterMe · Natural Earth 概略边界 · 岗位坐标来自独立来源", true);
  viewer.creditDisplay.addStaticCredit(sourceCredit);
  const billboards = scene.primitives.add(new C.BillboardCollection({ scene })) as C.BillboardCollection;
  const points = new Map<string, C.Billboard>();
  const nearbyPoints = new Map<string, C.Billboard>();
  const housingPoints = new Map<string, C.Billboard>();
  const sweetSpotPoints = new Map<string, C.Billboard>();
  const anchorPoints = new Map<string, C.Billboard>();
  let commutePolylines: C.PolylineCollection | undefined;
  let isochronePolylines: C.PolylineCollection | undefined;
  const uncoloredIsochrones: C.Polyline[] = [];
  let lastCommuteOverlay: AtlasPrototypeProps["commuteOverlay"] | undefined;
  cleanup.push(() => {
    for (const point of housingPoints.values()) billboards.remove(point);
    housingPoints.clear();
    for (const point of sweetSpotPoints.values()) billboards.remove(point);
    sweetSpotPoints.clear();
    for (const point of anchorPoints.values()) billboards.remove(point);
    anchorPoints.clear();
    if (commutePolylines) {
      commutePolylines.removeAll();
      scene.primitives.remove(commutePolylines);
      commutePolylines = undefined;
    }
    if (isochronePolylines) {
      isochronePolylines.removeAll();
      scene.primitives.remove(isochronePolylines);
      isochronePolylines = undefined;
    }
  });
  let props = initial, disposed = false, renderFailed = false, quality: SceneQuality = "balanced", moving = false;
  let currentSource: SceneSource = { kind: "globe" };
  let tileset: C.Cesium3DTileset | undefined;
  let boundary: C.GeoJsonDataSource | undefined, highlight: C.GeoJsonDataSource | undefined;
  let highlightInput: AtlasPrototypeProps["adminBoundary"];
  let highlightGeneration = 0, sourceGeneration = 0, rootRequests = 0;
  let customCredit: C.Credit | undefined;
  const cameraSession = initial.cameraSession ?? {};
  let hasFramed = Boolean(callbacks.initialCamera || initial.initialView);
  let framed = hasFramed ? initial.framingKey : undefined;
  let pickedMarker: string | undefined;
  let resetRevision = initial.resetRevision;
  let boundaryMode: string | undefined;
  let boundaryAbort: AbortController | undefined;
  let sourceCleanup: (() => void) | undefined;
  let tilesProgress: SceneStatus["tiles"];
  let surface: SceneSurface = "local";
  let streetLayer: C.ImageryLayer | undefined, streetCleanup: (() => void) | undefined, streetFailed = false;
  const nativeView = callbacks.initialCamera;
  const requestRender = () => { if (!disposed) scene.requestRender(); };
  const status = (phase: SceneStatus["phase"], failure?: SceneFailure) => { if (!disposed && (!renderFailed || phase === "error")) callbacks.status({ phase, rootRequests, ...(failure ? { failure } : {}), ...(tilesProgress ? { tiles: { ...tilesProgress } } : {}) }); };

  const activeHeightReference = () =>
    currentSource.kind === "globe" ? C.HeightReference.NONE : C.HeightReference.CLAMP_TO_GROUND;
  function syncBillboardHeightReferences() {
    const targetRef = activeHeightReference();
    for (const point of points.values()) point.heightReference = targetRef;
    for (const point of nearbyPoints.values()) point.heightReference = targetRef;
    for (const point of housingPoints.values()) point.heightReference = targetRef;
    for (const point of sweetSpotPoints.values()) point.heightReference = targetRef;
    for (const point of anchorPoints.values()) point.heightReference = targetRef;
    if (radarPoint) radarPoint.heightReference = targetRef;
  }

  function setSelected(id?: string) {
    if (pickedMarker && points.has(pickedMarker)) { points.get(pickedMarker)!.scale = 1; }
    if (id && points.has(id)) points.get(id)!.scale = 1.45;
    pickedMarker = id;
  }
  function paintOffice(point: C.Billboard, marker: SceneMarker) {
    const counted = marker.coordinateCount > 1 || marker.jobCount > 1;
    const image = counted ? countMarkerImage(marker.jobCount) : symbols("office", marker.color ?? colors.accent);
    const tint = counted ? groupInk : C.Color.WHITE;
    if (point.image !== image) point.image = image;
    if (!C.Color.equals(point.color, tint)) point.color = tint;
  }
  const reconcile = createSceneReconciler({
    upsert(marker: SceneMarker) {
      const counted = marker.coordinateCount > 1 || marker.jobCount > 1;
      const size = counted ? 37 : 23;
      const position = C.Cartesian3.fromDegrees(marker.longitude, marker.latitude);
      let point = points.get(marker.id);
      if (!point) {
        point = billboards.add({ id: { atlasMarker: marker.id },
          position,
          heightReference: activeHeightReference(), width: size, height: size,
          scaleByDistance: new C.NearFarScalar(150, 1.12, 24_000_000, .82),
          pixelOffset: new C.Cartesian2(0, -4), verticalOrigin: C.VerticalOrigin.BOTTOM,
        });
        points.set(marker.id, point);
        paintOffice(point, marker);
        return;
      }
      if (!C.Cartesian3.equals(point.position, position)) point.position = position;
      paintOffice(point, marker);
      if (point.width !== size) point.width = size;
      if (point.height !== size) point.height = size;
    },
    remove(id) { const point = points.get(id); if (point) billboards.remove(point); points.delete(id); },
    select: setSelected, render: requestRender,
  });
  let markers = new Map<string, SceneMarker>();
  let detail: SceneDetail | undefined;
  let nearbyInput: AtlasPrototypeProps["nearbyCompanies"];
  let radarKey: string | undefined;
  let nearbySelection: string | undefined;
  let radarVisible = false, radarPoint: C.Billboard | undefined, canScan = false;
  let stats: SceneStats | undefined;
  function syncNearby(paletteChanged: boolean) {
    const visible = detail === "exact" || (typeof detail === "number" && detail >= 10);
    const radarInput = props.radarCenter;
    const nextRadarKey = radarInput ? `${radarInput.longitude},${radarInput.latitude}` : undefined;
    if (!paletteChanged && visible === radarVisible && nearbyInput === props.nearbyCompanies && radarKey === nextRadarKey && nearbySelection === props.selectedNearbyCompanyId) return;
    radarVisible = visible; nearbyInput = props.nearbyCompanies; radarKey = nextRadarKey; nearbySelection = props.selectedNearbyCompanyId;
    const companies = visible ? (nearbyInput ?? []).filter(company => validPosition(company.latitude, company.longitude)) : [];
    const nextIds = new Set(companies.map(company => company.id));
    for (const [id, point] of nearbyPoints) if (!nextIds.has(id)) { billboards.remove(point); nearbyPoints.delete(id); }
    for (const company of companies) {
      let point = nearbyPoints.get(company.id);
      const position = C.Cartesian3.fromDegrees(company.longitude, company.latitude);
      const image = symbols("nearby", /^#[a-f\d]{6}$/i.test(company.ownershipColor) ? company.ownershipColor : colors.warning);
      const nextScale = company.id === nearbySelection ? 1.45 : 1;
      if (!point) {
        point = billboards.add({ id: { atlasNearbyCompany: company.id }, image, position,
          heightReference: activeHeightReference(), width: 25, height: 25,
          scale: nextScale,
          verticalOrigin: C.VerticalOrigin.BOTTOM, pixelOffset: new C.Cartesian2(0, -3) });
        nearbyPoints.set(company.id, point);
      } else {
        if (!C.Cartesian3.equals(point.position, position)) point.position = position;
        if (point.image !== image) point.image = image;
        if (point.scale !== nextScale) point.scale = nextScale;
      }
    }
    if (visible && radarInput && validPosition(radarInput.latitude, radarInput.longitude)) {
      const position = C.Cartesian3.fromDegrees(radarInput.longitude, radarInput.latitude);
      const image = symbols("radar", colors.info);
      if (!radarPoint) radarPoint = billboards.add({ image, position, width: 29, height: 29, heightReference: activeHeightReference() });
      else {
        if (!C.Cartesian3.equals(radarPoint.position, position)) radarPoint.position = position;
        if (radarPoint.image !== image) radarPoint.image = image;
      }
    } else if (radarPoint) { billboards.remove(radarPoint); radarPoint = undefined; }
    requestRender();
  }
  function paintCommuteOverlay(overlay: AtlasPrototypeProps["commuteOverlay"]) {
    for (const item of overlay?.housingCandidates ?? []) {
      const point = housingPoints.get(item.id);
      if (point) point.image = symbols("housing", housingStatusColor(item.status, colors));
    }
    for (const zone of overlay?.sweetSpots ?? []) {
      const point = sweetSpotPoints.get(zone.id);
      if (point) point.image = symbols("sweetSpot", zone.withinTargetLimit ? colors.accent : colors.warning);
    }
    for (const item of overlay?.anchors ?? []) {
      const point = anchorPoints.get(item.id);
      if (point) point.image = symbols("anchor", anchorKindColor(item.kind, colors));
    }
    if (overlay?.activeRoute && commutePolylines?.length) {
      commutePolylines.get(0).material.uniforms.color = C.Color.fromCssColorString(routeModeColor(overlay.activeRoute.mode, colors));
    }
    for (const line of uncoloredIsochrones) line.material.uniforms.color = C.Color.fromCssColorString(colors.info).withAlpha(0.85);
  }
  function syncCommuteOverlay(paletteChanged: boolean) {
    const overlay = props.commuteOverlay;
    if (overlay === lastCommuteOverlay) {
      if (paletteChanged) paintCommuteOverlay(overlay);
      return;
    }
    lastCommuteOverlay = overlay;

    const route = overlay?.activeRoute;
    const validPolyline = route?.polyline.filter(
      (pt): pt is [number, number] => Array.isArray(pt) && pt.length >= 2 && validPosition(pt[1], pt[0]),
    ) ?? [];
    if (route && validPolyline.length >= 2) {
      if (!commutePolylines) {
        commutePolylines = scene.primitives.add(new C.PolylineCollection()) as C.PolylineCollection;
      }
      commutePolylines.removeAll();
      const flatDegrees = validPolyline.flatMap(([lng, lat]) => [lng, lat, 12]);
      commutePolylines.add({
        positions: C.Cartesian3.fromDegreesArrayHeights(flatDegrees),
        width: 4,
        material: C.Material.fromType("Color", {
          color: C.Color.fromCssColorString(routeModeColor(route.mode, colors)),
        }),
      });
    } else if (commutePolylines) {
      commutePolylines.removeAll();
    }

    const housings = (overlay?.housingCandidates ?? []).filter(
      item => item.coordinates && validPosition(item.coordinates.latitude, item.coordinates.longitude),
    );
    const nextHousingIds = new Set(housings.map(item => item.id));
    for (const [id, point] of housingPoints) {
      if (!nextHousingIds.has(id)) {
        billboards.remove(point);
        housingPoints.delete(id);
      }
    }
    for (const item of housings) {
      const coords = item.coordinates!;
      const position = C.Cartesian3.fromDegrees(coords.longitude, coords.latitude);
      let point = housingPoints.get(item.id);
      if (!point) {
        point = billboards.add({
          id: { atlasHousingCandidate: item.id },
          position,
          heightReference: activeHeightReference(),
          width: 26,
          height: 26,
          verticalOrigin: C.VerticalOrigin.BOTTOM,
          pixelOffset: new C.Cartesian2(0, -3),
        });
        housingPoints.set(item.id, point);
      } else if (!C.Cartesian3.equals(point.position, position)) {
        point.position = position;
      }
      point.scale = item.id === overlay?.selectedHousingId ? 1.4 : 1;
    }

    const sweetSpots = (overlay?.sweetSpots ?? []).filter(
      zone => validPosition(zone.coordinates.latitude, zone.coordinates.longitude),
    );
    const nextSweetIds = new Set(sweetSpots.map(zone => zone.id));
    for (const [id, point] of sweetSpotPoints) {
      if (!nextSweetIds.has(id)) {
        billboards.remove(point);
        sweetSpotPoints.delete(id);
      }
    }
    for (const zone of sweetSpots) {
      const position = C.Cartesian3.fromDegrees(zone.coordinates.longitude, zone.coordinates.latitude);
      let point = sweetSpotPoints.get(zone.id);
      if (!point) {
        point = billboards.add({
          id: { atlasSweetSpot: zone.id },
          position,
          heightReference: activeHeightReference(),
          width: 28,
          height: 28,
          verticalOrigin: C.VerticalOrigin.CENTER,
        });
        sweetSpotPoints.set(zone.id, point);
      } else if (!C.Cartesian3.equals(point.position, position)) {
        point.position = position;
      }
      point.scale = zone.id === overlay?.selectedSweetSpotId ? 1.4 : 1;
    }

    const anchors = (overlay?.anchors ?? []).filter(
      item => validPosition(item.coordinates.latitude, item.coordinates.longitude),
    );
    const nextAnchorIds = new Set(anchors.map(item => item.id));
    for (const [id, point] of anchorPoints) {
      if (!nextAnchorIds.has(id)) {
        billboards.remove(point);
        anchorPoints.delete(id);
      }
    }
    for (const item of anchors) {
      const position = C.Cartesian3.fromDegrees(item.coordinates.longitude, item.coordinates.latitude);
      let point = anchorPoints.get(item.id);
      if (!point) {
        point = billboards.add({
          id: { atlasPersonalAnchor: item.id },
          position,
          heightReference: activeHeightReference(),
          width: 26,
          height: 26,
          verticalOrigin: C.VerticalOrigin.CENTER,
        });
        anchorPoints.set(item.id, point);
      } else if (!C.Cartesian3.equals(point.position, position)) {
        point.position = position;
      }
      point.scale = item.id === overlay?.activeAnchorId ? 1.35 : 1;
    }

    const isoFeatures = overlay?.isochrones?.features ?? [];
    uncoloredIsochrones.length = 0;
    if (isoFeatures.length > 0) {
      if (!isochronePolylines) {
        isochronePolylines = scene.primitives.add(new C.PolylineCollection()) as C.PolylineCollection;
      }
      isochronePolylines.removeAll();
      for (const feature of isoFeatures) {
        const ring = feature.geometry?.coordinates?.[0];
        if (!Array.isArray(ring) || ring.length < 3) continue;
        const validRing = ring.filter(
          (pt): pt is [number, number] => Array.isArray(pt) && pt.length >= 2 && validPosition(pt[1], pt[0]),
        );
        if (validRing.length < 3) continue;
        const flatDegrees = validRing.flatMap(([lng, lat]) => [lng, lat, 8]);
        const strokeHex = feature.properties?.strokeColor;
        const line = isochronePolylines.add({
          positions: C.Cartesian3.fromDegreesArrayHeights(flatDegrees),
          width: 2,
          material: C.Material.fromType("Color", {
            color: C.Color.fromCssColorString(strokeHex || colors.info).withAlpha(0.85),
          }),
        });
        if (!strokeHex) uncoloredIsochrones.push(line);
      }
    } else if (isochronePolylines) {
      isochronePolylines.removeAll();
    }

    paintCommuteOverlay(overlay);
    requestRender();
  }
  function syncMarkers(zoom?: number, paletteChanged = false) {
    const nextDetail = zoom === undefined && detail !== undefined ? detail : sceneDetailForZoom(zoom ?? projectedCamera().zoom, detail);
    const next = reconcile(props.buckets, props.selectedBucketId, nextDetail);
    const coordinates = next !== markers ? [...next.values()].reduce((sum, marker) => sum + marker.coordinateCount, 0) : stats?.coordinates ?? 0;
    markers = next; detail = nextDetail;
    const nextRadarKey = props.radarCenter ? `${props.radarCenter.longitude},${props.radarCenter.latitude}` : undefined;
    if (zoom !== undefined || !stats || radarKey !== nextRadarKey) {
      canScan = Boolean(scanTarget());
    }
    if (paletteChanged) {
      for (const marker of markers.values()) {
        const point = points.get(marker.id);
        if (point) paintOffice(point, marker);
      }
    }
    syncNearby(paletteChanged);
    const current = { detail, markers: markers.size, coordinates, nearby: nearbyPoints.size, canScan };
    if (!stats || stats.detail !== current.detail || stats.markers !== current.markers || stats.coordinates !== current.coordinates || stats.nearby !== current.nearby || stats.canScan !== current.canScan) {
      stats = current; callbacks.stats?.(current);
    }
  }
  // SDK-bundled Natural Earth imagery is local and needs neither ion nor Google.
  // Avoid tessellating every country's filled polygon just to draw an overview.
  void C.TileMapServiceImageryProvider.fromUrl(C.buildModuleUrl("Assets/Textures/NaturalEarthII")).then(provider => {
    if (!disposed) {
      const image = viewer.imageryLayers.addImageryProvider(provider, 0);
      image.saturation = .45;
      image.contrast = 1.18;
      image.brightness = .9;
      image.gamma = .92;
      requestRender();
    }
  }).catch(() => { /* Local outline/point navigation remains usable if an overview image is absent. */ });

  function removeStreetLayer() {
    streetCleanup?.(); streetCleanup = undefined;
    if (streetLayer) viewer.imageryLayers.remove(streetLayer, true);
    streetLayer = undefined;
  }
  function updateSurface() {
    if (surface !== "streets" || currentSource.kind === "google" || props.basemap === null) {
      removeStreetLayer(); callbacks.surfaceStatus?.("local"); requestRender(); return;
    }
    if (streetFailed || streetLayer) return;
    const provider = props.basemap?.type === "raster" ? props.basemap : ATLAS_BASEMAPS.find(item => item.id === "osm-standard");
    if (!provider || provider.type !== "raster") return;
    // Use the existing licensed raster catalog. This layer is explicitly
    // enabled by the viewer and only requests the standard interactive tiles.
    const imagery = new C.UrlTemplateImageryProvider({
      url: provider.tiles[0]!, maximumLevel: provider.maxNativeZoom,
      tilingScheme: new C.WebMercatorTilingScheme(), credit: new C.Credit(attributionHtml(provider), true),
    });
    streetLayer = viewer.imageryLayers.addImageryProvider(imagery);
    streetCleanup = imagery.errorEvent.addEventListener(error => {
      if (disposed || !streetLayer) return;
      error.retry = false; streetFailed = true;
      removeStreetLayer(); callbacks.surfaceStatus?.("unavailable"); requestRender();
    });
    callbacks.surfaceStatus?.("streets"); requestRender();
  }
  function setSurface(next: SceneSurface) {
    if (next === surface) return;
    surface = next; streetFailed = false; updateSurface();
  }

  function centerTarget() {
    const center = new C.Cartesian2(element.clientWidth / 2, element.clientHeight / 2);
    const ray = camera.getPickRay(center);
    return (ray && scene.globe.pick(ray, scene)) || camera.pickEllipsoid(center);
  }
  function projectedCamera() {
    const carto = camera.positionCartographic;
    const target = centerTarget();
    const center = target ? C.Cartographic.fromCartesian(target) : carto;
    const longitude = C.Math.toDegrees(center.longitude), latitude = C.Math.toDegrees(center.latitude);
    const range = target ? C.Cartesian3.distance(camera.positionWC, target) : carto.height;
    return { center: [longitude, latitude] as [number, number], zoom: heightToZoom(range, latitude), pitch: 90 + C.Math.toDegrees(camera.pitch), bearing: C.Math.toDegrees(camera.heading) };
  }
  function scanTarget() {
    if (!props.onScanViewportArea) return;
    const target = centerTarget();
    if (!target) return;
    const center = C.Cartographic.fromCartesian(target);
    const longitude = C.Math.toDegrees(center.longitude), latitude = C.Math.toDegrees(center.latitude);
    const zoom = heightToZoom(C.Cartesian3.distance(camera.positionWC, target), latitude);
    if (!validPosition(latitude, longitude) || zoom < 10.8) return;
    const coordinates = { longitude, latitude };
    if (props.radarCenter && (haversineDistanceMeters(coordinates, props.radarCenter) ?? 999) <= (zoom >= 14 ? 260 : 600)) return;
    return coordinates;
  }
  function look(longitude: number, latitude: number, zoom: number, animate = false, bearing = 0, pitch = zoom >= 11 ? 44 : zoom >= 5 ? 30 : 16) {
    const target = C.Cartesian3.fromDegrees(longitude, latitude);
    const wholeGlobe = initial.mode === "global" && zoom <= 2.15 && currentSource.kind === "globe" && surface === "local";
    const range = wholeGlobe ? globeOverviewRange(scene.canvas.clientWidth, scene.canvas.clientHeight) : zoomToHeight(zoom, latitude);
    const angle = wholeGlobe ? 0 : Math.min(80, Math.max(0, pitch));
    const offset = new C.HeadingPitchRange(C.Math.toRadians(bearing), C.Math.toRadians(angle - 90), range);
    if (animate && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) camera.flyToBoundingSphere(new C.BoundingSphere(target, 1), { offset, duration: .65 });
    else { camera.lookAt(target, offset); camera.lookAtTransform(C.Matrix4.IDENTITY); }
    requestRender();
  }
  if (nativeView) camera.setView({ destination: nativeView.position, orientation: nativeView });
  else if (initial.initialView) {
    const pullBackOverview = !initial.restoreInitialView && !activeMapFocus(initial.focus, initial.selectedJobId) &&
      !initial.selectedBucketId && !initial.selectedCityId && currentSource.kind === "globe" &&
      surface === "local" && initial.initialView.zoom > 10.5;
    look(
      ...initial.initialView.center,
      pullBackOverview ? (initial.mode === "domestic" ? 3.8 : 2.15) : initial.initialView.zoom,
      false,
      pullBackOverview ? 0 : initial.initialView.bearing,
      pullBackOverview ? (initial.mode === "domestic" ? 32 : 16) : initial.initialView.pitch,
    );
  }
  else look(initial.mode === "domestic" ? 104 : 105, initial.mode === "domestic" ? 35 : 28, initial.mode === "domestic" ? 3.4 : 1.85, false, initial.mode === "domestic" ? -8 : 0, initial.mode === "domestic" ? 34 : 18);

  // Cesium's safe range clamps close-up views. Retain the original work camera
  // for a round trip until the globe's camera has actually moved.
  let entry = initial.restoreInitialView && initial.initialView ? {
    view: initial.initialView, position: C.Cartesian3.clone(camera.positionWC),
    heading: camera.heading, pitch: camera.pitch, roll: camera.roll,
  } : undefined;

  if (callbacks.chooseCities) {
    cleanup.push(attachCityLayer(element, scene, () => props, () => projectedCamera().zoom, callbacks.chooseCities));
  }
  const input = new C.ScreenSpaceEventHandler(scene.canvas);
  cleanup.push(() => input.destroy());
  input.setInputAction((event: { position: C.Cartesian2 }) => {
    const activePick = props.commuteOverlay?.pickingMode;
    if (activePick) {
      const ray = camera.getPickRay(event.position);
      const pickedCartesian = (ray && scene.globe.pick(ray, scene)) || camera.pickEllipsoid(event.position);
      if (pickedCartesian) {
        const carto = C.Cartographic.fromCartesian(pickedCartesian);
        const longitude = Number(C.Math.toDegrees(carto.longitude).toFixed(6));
        const latitude = Number(C.Math.toDegrees(carto.latitude).toFixed(6));
        if (validPosition(latitude, longitude)) {
          props.onPickMapCoordinate?.({
            longitude,
            latitude,
            pickId: `cesium-pick-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            kind: activePick.kind,
            isEnrichment: false,
          });
        }
      }
      return;
    }
    const hits = scene.drillPick(event.position, 20, 44, 44) as Array<{ id?: { atlasMarker?: string; atlasNearbyCompany?: string; atlasHousingCandidate?: string; atlasSweetSpot?: string; properties?: C.PropertyBag; id?: string } }>;
    const closest = hits.find(hit => hit.id?.atlasHousingCandidate || hit.id?.atlasSweetSpot || hit.id?.atlasMarker || hit.id?.atlasNearbyCompany);
    if (closest?.id?.atlasHousingCandidate) {
      if (housingPoints.has(closest.id.atlasHousingCandidate)) props.onSelectHousingCandidate?.(closest.id.atlasHousingCandidate);
      return;
    }
    if (closest?.id?.atlasSweetSpot) {
      if (sweetSpotPoints.has(closest.id.atlasSweetSpot)) props.onSelectSweetSpot?.(closest.id.atlasSweetSpot);
      return;
    }
    if (closest?.id?.atlasNearbyCompany) {
      const company = props.nearbyCompanies?.find(item => item.id === closest.id?.atlasNearbyCompany);
      if (company && nearbyPoints.has(company.id)) props.onSelectNearbyCompany?.(company);
      return;
    }
    const ids = [...new Set(hits.flatMap(hit => hit.id?.atlasMarker ? markers.get(hit.id.atlasMarker)?.bucketIds ?? [] : []))];
    if (ids.length) callbacks.pick(ids);
    else {
      const region = hits.find(hit => hit.id?.properties)?.id;
      const properties = region?.properties?.getValue(viewer.clock.currentTime);
      if (properties?.id && (properties.countryCode || props.mode === "domestic")) props.onCountry?.({ id: String(properties.id), name: String(properties.nameZh || properties.name || properties.id), ...(properties.countryCode ? { countryCode: String(properties.countryCode) } : {}) });
    }
  }, C.ScreenSpaceEventType.LEFT_CLICK);
  // Disable Cesium's default double-click tracking; the application owns job selection/focus.
  viewer.screenSpaceEventHandler.removeInputAction(C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  let rotationFrame = 0, previousFrame = 0, rotationActive = false, interactionUntil = 0;
  let orbit: { target: C.Cartesian3; heading: number; pitch: number; range: number } | undefined;
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  function rotate(now: number) {
    rotationFrame = 0;
    if (!rotationActive || disposed) return;
    const elapsed = previousFrame ? Math.min(50, now - previousFrame) : 0; previousFrame = now;
    if (now >= interactionUntil) {
      if (!orbit) {
        const target = centerTarget();
        if (target) orbit = { target, heading: camera.heading, pitch: camera.pitch, range: C.Cartesian3.distance(camera.positionWC, target) };
      }
      if (orbit) { orbit.heading += elapsed * .000025; camera.lookAt(orbit.target, new C.HeadingPitchRange(orbit.heading, orbit.pitch, orbit.range)); camera.lookAtTransform(C.Matrix4.IDENTITY); requestRender(); }
    }
    rotationFrame = requestAnimationFrame(rotate);
  }
  function syncRotation() {
    const enabled = Boolean(props.visual?.autoRotate && !motion?.matches && document.visibilityState === "visible");
    if (rotationActive === enabled) return;
    rotationActive = enabled; cancelAnimationFrame(rotationFrame); rotationFrame = 0; orbit = undefined; previousFrame = 0;
    if (enabled) rotationFrame = requestAnimationFrame(rotate);
  }
  const interacted = () => { framed = props.framingKey; hasFramed = true; interactionUntil = performance.now() + 2000; orbit = undefined; };
  scene.canvas.addEventListener("pointerdown", interacted, { passive: true });
  const drag = (event: PointerEvent) => { if (event.buttons) interacted(); };
  scene.canvas.addEventListener("pointermove", drag, { passive: true });
  scene.canvas.addEventListener("wheel", interacted, { passive: true });
  document.addEventListener("visibilitychange", syncRotation); motion?.addEventListener("change", syncRotation);
  cleanup.push(() => { rotationActive = false; cancelAnimationFrame(rotationFrame); document.removeEventListener("visibilitychange", syncRotation); motion?.removeEventListener("change", syncRotation); scene.canvas.removeEventListener("pointerdown", interacted); scene.canvas.removeEventListener("pointermove", drag); scene.canvas.removeEventListener("wheel", interacted); });
  cleanup.push(camera.moveStart.addEventListener(() => {
    if (!disposed && !moving) { moving = true; applyQuality(); }
  }));
  function reportView() {
    callbacks.camera({ position: C.Cartesian3.clone(camera.positionWC), heading: camera.heading, pitch: camera.pitch, roll: camera.roll });
    const rectangle = camera.computeViewRectangle();
    if (entry && (C.Cartesian3.distance(camera.positionWC, entry.position) > .001 ||
      Math.abs(camera.pitch - entry.pitch) > 1e-7 || Math.abs(camera.heading - entry.heading) > 1e-7 ||
      Math.abs(camera.roll - entry.roll) > 1e-7)) entry = undefined;
    const view = entry?.view ?? projectedCamera();
    props.onViewChange?.({ ...view,
      bounds: rectangle ? [rectangle.west, rectangle.south, rectangle.east, rectangle.north].map(C.Math.toDegrees) as [number, number, number, number] : [-180, -90, 180, 90] });
    return view;
  }
  const captureView = () => { if (!disposed && !renderFailed) reportView(); };
  cameraSession.captureView = captureView;
  cleanup.push(() => { if (cameraSession.captureView === captureView) delete cameraSession.captureView; });
  const moveEnd = camera.moveEnd.addEventListener(() => {
    if (disposed) return;
    if (moving) { moving = false; applyQuality(); }
    syncMarkers(reportView().zoom);
  });
  cleanup.push(moveEnd);
  const lost = (event: Event) => { event.preventDefault(); renderFailed = true; status("error", describeSceneFailure("WebGL context lost")); };
  scene.canvas.addEventListener("webglcontextlost", lost);
  cleanup.push(() => scene.canvas.removeEventListener("webglcontextlost", lost));
  const renderError = scene.renderError.addEventListener((_scene: C.Scene, error: unknown) => { renderFailed = true; status("error", describeSceneFailure(error)); });
  cleanup.push(renderError);
  const observer = new ResizeObserver(() => { if (!disposed) { viewer.resize(); requestRender(); } });
  observer.observe(element);
  cleanup.push(() => observer.disconnect());

  async function localBoundary(mode: AtlasPrototypeProps["mode"]) {
    if (boundaryMode === mode) return;
    boundaryMode = mode;
    boundaryAbort?.abort(); const abort = new AbortController(); boundaryAbort = abort;
    try {
      const data = await loadBoundary(mode, abort.signal);
      if (disposed || abort.signal.aborted) return;
      const lines = { type: "FeatureCollection", features: data.features.map(feature => ({type:"Feature", id:feature.id, properties:feature.properties,
        geometry:{type:"MultiLineString",coordinates:boundaryRings(feature).map(ring => Array.from({length:ring.length / 2},(_,i)=>[ring[i*2],ring[i*2+1]]))} })) };
      const loaded = await C.GeoJsonDataSource.load(lines, { stroke: boundaryInk.getValue(), strokeWidth: 1, clampToGround: false });
      if (disposed || abort.signal.aborted) return;
      for (const entity of loaded.entities.values) if (entity.polyline) {
        entity.polyline.arcType = new C.ConstantProperty(C.ArcType.GEODESIC);
        entity.polyline.material = boundaryMaterial;
      }
      if (boundary) viewer.dataSources.remove(boundary, true);
      boundary = loaded; boundary.show = currentSource.kind === "globe";
      await viewer.dataSources.add(loaded); requestRender();
    } catch { /* Boundaries are a local overview aid, never a prerequisite for job points. */ }
  }
  function addGroundOutlines(data: C.GeoJsonDataSource, geoJson: unknown, color: string, width: number) {
    // Cesium polygon outlines cannot be ground-clamped. Explicit ground polylines
    // keep the original rings visible on both the ellipsoid and 3D Tiles surfaces.
    for (const entity of data.entities.values) {
      if (entity.polygon) { entity.polygon.fill = new C.ConstantProperty(false); entity.polygon.outline = new C.ConstantProperty(false); entity.polygon.arcType = new C.ConstantProperty(C.ArcType.GEODESIC); }
      if (entity.polyline) entity.polyline.arcType = new C.ConstantProperty(C.ArcType.GEODESIC);
    }
    for (const positions of boundaryRings(geoJson)) data.entities.add({ polyline: { positions: C.Cartesian3.fromDegreesArray(positions), clampToGround: true, width, material: C.Color.fromCssColorString(color) } });
  }
  async function updateHighlight(next: AtlasPrototypeProps["adminBoundary"]) {
    if (highlightInput === next) return;
    highlightInput = next; const generation = ++highlightGeneration;
    if (highlight) viewer.dataSources.remove(highlight, true); highlight = undefined;
    if (!next) { requestRender(); return; }
    try {
      const loaded = await C.GeoJsonDataSource.load(next.geoJson, { stroke: C.Color.fromCssColorString(next.color), fill: C.Color.TRANSPARENT, strokeWidth: 2, clampToGround: true });
      if (disposed || generation !== highlightGeneration) return;
      addGroundOutlines(loaded, next.geoJson, next.color, 2);
      highlight = loaded; await viewer.dataSources.add(loaded); requestRender();
    } catch { /* Never replace verified point coordinates to compensate for a boundary failure. */ }
  }
  function update(next: AtlasPrototypeProps) {
    if (disposed) return;
    if (props.cityReferences !== next.cityReferences || props.selectedCityId !== next.selectedCityId ||
        props.highlightedJobId !== next.highlightedJobId || props.selectedJobId !== next.selectedJobId ||
        props.commuteOverlay?.pickingMode !== next.commuteOverlay?.pickingMode) requestRender();
    const oldBasemap = props.basemap;
    props = next;
    const nextColors = scenePalette(next.visual);
    const paletteChanged = nextColors !== colors;
    if (paletteChanged) {
      colors = nextColors;
      symbols = createSceneSymbols(colors);
      paintGlobe();
      requestRender();
    }
    if (oldBasemap?.id !== next.basemap?.id || (oldBasemap === null) !== (next.basemap === null)) {
      removeStreetLayer(); streetFailed = false; updateSurface();
    }
    let cameraChanged = false;
    syncRotation();
    const reset = resetRevision !== next.resetRevision;
    const { job, company, overview: requested } = takeCameraRequests(cameraSession, next);
    if (reset || (requested && !next.bounds)) {
      resetRevision = next.resetRevision;
      orbit = undefined;
      hasFramed = false;
      framed = undefined;
      camera.cancelFlight?.();
      if (!next.bounds) {
        look(next.mode === "domestic" ? 104 : 105, next.mode === "domestic" ? 35 : 28, next.mode === "domestic" ? 3.1 : 1.65, requested);
        cameraChanged = true;
      }
    }
    void localBoundary(next.mode); void updateHighlight(next.adminBoundary);
    const focus = activeMapFocus(next.focus, next.selectedJobId);
    const target = company ?? job;
    const explicitFit = requested && Boolean(next.bounds);
    if (target && !explicitFit) {
      hasFramed = true;
      framed = next.framingKey;
      look(target.longitude, target.latitude, company ? 16 : job?.zoom ?? 14, next.visual?.animateViewChange);
      cameraChanged = true;
    }
    const shouldFrameQuery = !focus && !moving && (!hasFramed || next.framingKey !== framed);
    if (next.bounds && (explicitFit || (reset && !target) || shouldFrameQuery)) {
      if (requested) {
        orbit = undefined;
        camera.cancelFlight?.();
      }
      hasFramed = true; framed = next.framingKey;
      const [west, south, east, north] = next.bounds;
      if ([west, south, east, north].every(Number.isFinite) && east > west && north > south) {
        const rectangle = C.Rectangle.fromDegrees(west, south, east, north);
        const fitted = camera.getRectangleCameraCoordinates(rectangle);
        if (fitted) {
          const location = C.Cartographic.fromCartesian(fitted);
          location.height = Math.max(location.height, zoomToHeight(next.boundsMaxZoom ?? 22, C.Math.toDegrees(location.latitude)));
          camera.setView({ destination: C.Cartographic.toCartesian(location), orientation: {heading:0,pitch:-C.Math.PI_OVER_TWO,roll:0} });
          cameraChanged = true;
        }
        requestRender();
      }
    }
    if (cameraChanged) entry = undefined;
    syncMarkers(cameraChanged ? projectedCamera().zoom : undefined, paletteChanged);
    syncCommuteOverlay(paletteChanged);
  }
  function applyQuality() {
    const profile = SCENE_QUALITY[quality];
    if (scene.postProcessStages?.fxaa) scene.postProcessStages.fxaa.enabled = quality !== "economy";
    const nativeDpr = window.devicePixelRatio || 1;
    // Keep resolutionScale constant across moveStart/moveEnd so Cesium never
    // destroys and reallocates its WebGL SceneFramebuffer & GlobeDepth on Frame 1 of drag.
    const baseScale = Math.min(nativeDpr, profile.maxDpr);
    viewer.useBrowserRecommendedResolution = true;
    if (viewer.resolutionScale !== baseScale) viewer.resolutionScale = baseScale;
    scene.globe.maximumScreenSpaceError = moving ? 3 : 2;
    if (tileset) {
      tileset.maximumScreenSpaceError = profile.maximumScreenSpaceError * (moving ? 1.5 : 1);
      tileset.cacheBytes = profile.cacheBytes;
      tileset.maximumCacheOverflowBytes = profile.maximumCacheOverflowBytes;
    }
    requestRender();
  }
  function setQuality(next: SceneQuality) { quality = next; applyQuality(); }
  function setSource(raw: SceneSource) {
    if (disposed) return;
    const source = validateSceneSource(raw);
    if (JSON.stringify(source) === JSON.stringify(currentSource)) return;
    currentSource = source; const generation = ++sourceGeneration;
    syncBillboardHeightReferences();
    updateSurface();
    sourceCleanup?.(); sourceCleanup = undefined;
    if (tileset) scene.primitives.remove(tileset); tileset = undefined;
    if (customCredit) viewer.creditDisplay.removeStaticCredit(customCredit); customCredit = undefined;
    tilesProgress = undefined;
    scene.globe.show = true;
    if (boundary) boundary.show = source.kind === "globe";
    if (source.kind === "globe") { status("ready"); requestRender(); return; }
    rootRequests++; status("loading");
    const profile = SCENE_QUALITY[quality];
    const options = { maximumScreenSpaceError: profile.maximumScreenSpaceError, cacheBytes: profile.cacheBytes, maximumCacheOverflowBytes: profile.maximumCacheOverflowBytes, showCreditsOnScreen: true, enableCollision: true };
    const pending = source.kind === "google"
      ? C.createGooglePhotorealistic3DTileset({ key: source.apiKey }, options)
      : C.Cesium3DTileset.fromUrl(source.url, options);
    // Watchdog reports a slow request, but never labels a city as unsupported.
    const timer = setTimeout(() => { if (!disposed && generation === sourceGeneration) status("error", describeSceneFailure("network timeout")); }, 25_000);
    sourceCleanup = () => clearTimeout(timer);
    pending.then(loaded => {
      clearTimeout(timer);
      if (disposed || generation !== sourceGeneration) { loaded.destroy(); return; }
      tileset = loaded; scene.primitives.add(loaded);
      tilesProgress = { pending: 0, processing: 0, visible: false };
      if (source.kind === "tileset") { customCredit = new C.Credit(source.attribution.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!), true); viewer.creditDisplay.addStaticCredit(customCredit); }
      let failure: SceneFailure | undefined;
      const active = () => !disposed && generation === sourceGeneration;
      const reportTiles = () => status(failure ? "error" : "ready", failure);
      const failed = loaded.tileFailed.addEventListener((error: unknown) => {
        if (!active()) return;
        failure = describeSceneFailure(error);
        scene.globe.show = true;
        reportTiles(); requestRender();
      });
      const progress = loaded.loadProgress.addEventListener((pending: number, processing: number) => {
        if (!active() || !tilesProgress || (pending === tilesProgress.pending && processing === tilesProgress.processing)) return;
        tilesProgress = { ...tilesProgress, pending, processing }; reportTiles();
      });
      const visible = loaded.tileVisible.addEventListener(() => {
        if (!active() || !tilesProgress || tilesProgress.visible) return;
        tilesProgress = { ...tilesProgress, visible: true };
        // Keep the ellipsoid as context for local/regional datasets. Google's
        // world mesh replaces it only after the renderer has observed a tile.
        if (source.kind === "google" && !failure) scene.globe.show = false;
        reportTiles(); requestRender();
      });
      sourceCleanup = () => { failed(); progress(); visible(); };
      setQuality(quality); status("ready"); requestRender();
    }).catch(error => { clearTimeout(timer); if (!disposed && generation === sourceGeneration) { scene.globe.show = true; status("error", describeSceneFailure(error)); requestRender(); } });
  }
  setQuality(quality); update(initial); status("ready"); callbacks.surfaceStatus?.("local"); initial.onReady?.();
  return { update, source: setSource, surface: setSurface, quality: setQuality, scanViewport() {
    if (disposed) return;
    const target = scanTarget();
    if (target) props.onScanViewportArea?.(target);
  }, fitBuckets(ids) {
    if (disposed || !ids.length) return;
    const requested = new Set(ids);
    const coordinates = props.buckets.filter(bucket => requested.has(bucket.id) && isSceneOffice(bucket));
    if (!coordinates.length) return;
    interacted();
    if (coordinates.every(bucket => bucket.longitude === coordinates[0]!.longitude && bucket.latitude === coordinates[0]!.latitude)) {
      look(coordinates[0]!.longitude, coordinates[0]!.latitude, 16, props.visual?.animateViewChange);
      return;
    }
    const rectangle = C.Rectangle.fromCartographicArray(coordinates.map(bucket => C.Cartographic.fromDegrees(bucket.longitude, bucket.latitude)));
    const fitted = camera.getRectangleCameraCoordinates(rectangle);
    if (fitted) {
      const location = C.Cartographic.fromCartesian(fitted);
      location.height = Math.max(location.height, zoomToHeight(17, C.Math.toDegrees(location.latitude)));
      camera.setView({ destination: C.Cartographic.toCartesian(location), orientation: {heading:0,pitch:-C.Math.PI_OVER_TWO,roll:0} });
      requestRender();
    }
  }, navigate(action) {
    if (disposed) return;
    interacted();
    if (action === "in") camera.zoomIn(Math.max(20, camera.positionCartographic.height * .4));
    else if (action === "out") camera.zoomOut(Math.max(20, camera.positionCartographic.height * .6));
    else {
      const heading = action === "north" ? 0 : camera.heading;
      const pitch = action === "overhead" ? -C.Math.PI_OVER_TWO : action === "tilt" ? C.Math.toRadians(-45) : camera.pitch;
      const target = centerTarget();
      if (target) {
        camera.lookAt(target, new C.HeadingPitchRange(heading, pitch, C.Cartesian3.distance(camera.positionWC, target)));
        camera.lookAtTransform(C.Matrix4.IDENTITY);
      } else camera.setView({ orientation: { heading, pitch, roll: 0 } });
    }
    requestRender();
  }, dispose() {
    if (disposed) return;
    callbacks.camera({ position: C.Cartesian3.clone(camera.positionWC), heading: camera.heading, pitch: camera.pitch, roll: camera.roll });
    disposed = true; sourceGeneration++; highlightGeneration++; boundaryAbort?.abort(); sourceCleanup?.();
    removeStreetLayer();
    cleanup.reverse().forEach(dispose => dispose()); viewer.destroy();
  } };
  } catch (error) {
    cleanup.reverse().forEach(dispose => dispose());
    if (!viewer.isDestroyed()) viewer.destroy();
    throw error;
  }
}
