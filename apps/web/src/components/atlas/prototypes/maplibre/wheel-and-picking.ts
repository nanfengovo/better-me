import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { pickedGround } from "./ground-pick";
import { CITY_HIT_LAYERS } from "./city-clusters";
import { OFFICE_DETAIL_ZOOM, OFFICE_HIT_LAYERS, OFFICE_OVERVIEW, officeOverviewHit } from "./office-clusters";
import type { GeoJSONSource, Map } from "maplibre-gl";
import type { Building3DController } from "../building-3d-scene";
import { createAtlasHover, createAtlasProjectionIndex, positionMapPickMenu } from "../map-performance";
import { regionSelection, type AtlasPrototypeProps, type BoundaryCollection } from "../types";
import { isValidLngLat, requestReverseGeocode, type UserGeolocationFix } from "../user-location";
import { attachAtlasPinchZoom, beginAtlasWheelZoom, finishAtlasWheelZoom, interruptAtlasFlight, rememberAtlasPitch } from "./camera-transition";
import {
  MAP_HIT_RADIUS_PX,
  attachWheelZoomPipeline,
  featureBounds,
  type MapBucketItem,
  type MapHoverCardState,
  type MapHoverNearbyCardState,
  type MapInteractionRuntimeState,
  type MapPickMenuState,
} from "./wheel-pipeline";

export {
  MAP_HIT_RADIUS_PX,
  attachWheelZoomPipeline,
  featureBounds,
  globeFillZoom,
  smoothZoomEase,
  wideGlobeBounds,
  type MapBucketItem,
  type MapHoverCardState,
  type MapHoverNearbyCardState,
  type MapInteractionRuntimeState,
  type MapPickMenuState,
} from "./wheel-pipeline";

export interface AttachMapInteractionsOptions {
  element: HTMLElement;
  ownedMap: Map;
  boundary: BoundaryCollection;
  mode: "global" | "domestic";
  motion: MediaQueryList;
  signal: AbortSignal;
  runtime: MapInteractionRuntimeState;
  latest: MutableRefObject<AtlasPrototypeProps>;
  officeBucketsRef: MutableRefObject<MapBucketItem[]>;
  coordinateStackByBucket: MutableRefObject<globalThis.Map<string, { locationCount: number; jobCount: number }>>;
  pickUserLocationRef: MutableRefObject<boolean>;
  pickReturnFocusRef: MutableRefObject<HTMLElement | null>;
  activeOverlayRef: MutableRefObject<{ pick: boolean; hover: boolean; hoverNearby: boolean }>;
  scrubbingRef: MutableRefObject<boolean>;
  nudgeTargetRef: MutableRefObject<{ zoom: number; expiresAt: number } | null>;
  userForcedOverheadRef: MutableRefObject<boolean>;
  building3dRef: MutableRefObject<Building3DController | null>;
  isRotationActive: () => boolean;
  stopRotation: () => void;
  rotate: () => void;
  flatView: () => boolean;
  settleBuildingInteraction: () => void;
  syncViewportScanCenter: () => void;
  applyUserLocationFix: (fix: UserGeolocationFix, flyToFix: boolean) => void;
  cancelManualPickMode: () => void;
  setPickMenu: Dispatch<SetStateAction<MapPickMenuState | null>>;
  setHoverCard: Dispatch<SetStateAction<MapHoverCardState | null>>;
  setHoverNearbyCard: Dispatch<SetStateAction<MapHoverNearbyCardState | null>>;
}

export function attachMapInteractions(options: AttachMapInteractionsOptions): () => void {
  const {
    element,
    ownedMap,
    boundary,
    mode,
    motion,
    signal,
    runtime,
    latest,
    officeBucketsRef,
    coordinateStackByBucket,
    pickUserLocationRef,
    pickReturnFocusRef,
    activeOverlayRef,
    scrubbingRef,
    nudgeTargetRef,
    userForcedOverheadRef,
    building3dRef,
    isRotationActive,
    stopRotation,
    rotate,
    flatView,
    settleBuildingInteraction,
    syncViewportScanCenter,
    applyUserLocationFix,
    cancelManualPickMode,
    setPickMenu,
    setHoverCard,
    setHoverNearbyCard,
  } = options;

  const detachWheelPipeline = attachWheelZoomPipeline(element, ownedMap);
  const motionMap = ownedMap as unknown as { isMoving?: () => boolean; isZooming?: () => boolean };
  const projectionIndex = createAtlasProjectionIndex();
  const projectLngLat = (coords: [number, number]) => ownedMap.project(coords);
  const usingOverview = () => ownedMap.getZoom() < OFFICE_DETAIL_ZOOM
    && typeof (ownedMap.getSource(OFFICE_OVERVIEW) as GeoJSONSource | undefined)?.getClusterExpansionZoom === "function";
  const buildCameraProjectionKey = () => {
    const c = ownedMap.getCenter?.();
    const synthProj = (ownedMap as unknown as { projectedPoint?: { x: number; y: number } | null }).projectedPoint;
    return `${ownedMap.getZoom()}:${c?.lng ?? 0}:${c?.lat ?? 0}:${ownedMap.getPitch?.() ?? 0}:${ownedMap.getBearing?.() ?? 0}:${runtime.hostWidth}x${runtime.hostHeight}:${synthProj ? `${synthProj.x},${synthProj.y}` : ""}`;
  };

  ownedMap.on("click", (event) => {
    if (pickUserLocationRef.current) {
      pickUserLocationRef.current = false;
      const canvas = ownedMap.getCanvas();
      if (canvas) canvas.style.cursor = "grab";
      const lngLat = pickedGround(ownedMap, event);
      if (lngLat && isValidLngLat(lngLat.lng, lngLat.lat)) {
        applyUserLocationFix({
          longitude: Number(lngLat.lng.toFixed(6)),
          latitude: Number(lngLat.lat.toFixed(6)),
          accuracyMeters: 0,
          heading: null,
          speedMps: null,
          timestamp: Date.now(),
          source: "manual",
        }, true);
      } else {
        cancelManualPickMode();
      }
      return;
    }
    const activeCommutePick = latest.current.commuteOverlay?.pickingMode;
    if (activeCommutePick) {
      const lngLat = pickedGround(ownedMap, event);
      if (lngLat && isValidLngLat(lngLat.lng, lngLat.lat)) {
        const longitude = Number(lngLat.lng.toFixed(6));
        const latitude = Number(lngLat.lat.toFixed(6));
        const pickId = `map-pick-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const kind = activeCommutePick.kind;
        latest.current.onPickMapCoordinate?.({ longitude, latitude, pickId, kind, isEnrichment: false });
        void requestReverseGeocode(longitude, latitude, undefined, signal).then((resolved) => {
          if (runtime.stopped || signal.aborted || !resolved) return;
          if (!resolved.streetLabel && !resolved.cityLabel && !resolved.district) return;
          latest.current.onPickMapCoordinate?.({
            longitude,
            latitude,
            pickId,
            kind,
            isEnrichment: true,
            ...(resolved.streetLabel ? { streetLabel: resolved.streetLabel } : {}),
            ...(resolved.cityLabel ? { cityLabel: resolved.cityLabel } : {}),
            ...(resolved.district ? { district: resolved.district } : {}),
          });
        });
      }
      return;
    }
    if (!ownedMap.getLayer("bucket-cores")) return;
    setHoverCard(null);
    setHoverNearbyCard(null);
    const { x, y } = event.point;
    const radius = MAP_HIT_RADIUS_PX;
    const box: [[number, number], [number, number]] = [[x - radius, y - radius], [x + radius, y + radius]];
    const showChoices = (candidates: MapBucketItem[]) => {
      const canvas = ownedMap.getCanvas();
      if (canvas.tabIndex < 0) canvas.tabIndex = 0;
      pickReturnFocusRef.current = canvas;
      const position = positionMapPickMenu(event.point, { width: runtime.hostWidth, height: runtime.hostHeight });
      activeOverlayRef.current.pick = true;
      setPickMenu({ ...position, candidates });
    };
    const housingLayers = [
      ...(ownedMap.getLayer?.("housing-candidate-points") ? ["housing-candidate-points"] : []),
      ...(ownedMap.getLayer?.("housing-candidate-halos") ? ["housing-candidate-halos"] : []),
    ];
    if (housingLayers.length > 0 && (latest.current.commuteOverlay?.housingCandidates?.length ?? 0) > 0) {
      const housingHits = ownedMap.queryRenderedFeatures(box, { layers: housingLayers });
      const housingId = String((housingHits[0]?.properties as { housingId?: unknown } | undefined)?.housingId ?? "");
      if (housingId) {
        setPickMenu(null);
        latest.current.onSelectHousingCandidate?.(housingId);
        return;
      }
    }
    if (ownedMap.getLayer?.("housing-sweet-spot-points") && (latest.current.commuteOverlay?.sweetSpots?.length ?? 0) > 0) {
      const sweetHits = ownedMap.queryRenderedFeatures(box, { layers: ["housing-sweet-spot-points"] });
      const zoneId = String((sweetHits[0]?.properties as { zoneId?: unknown } | undefined)?.zoneId ?? "");
      if (zoneId) {
        setPickMenu(null);
        latest.current.onSelectSweetSpot?.(zoneId);
        return;
      }
    }
    const overview = usingOverview();
    const hitLayers = [
      ...(overview ? OFFICE_HIT_LAYERS : []),
      "bucket-cores",
      "bucket-rings",
      ...(ownedMap.getLayer("bucket-stack-markers") ? ["bucket-stack-markers"] : []),
      ...(ownedMap.getLayer("bucket-labels") ? ["bucket-labels"] : []),
      ...(ownedMap.getLayer("bucket-detail-labels") ? ["bucket-detail-labels"] : []),
      ...(ownedMap.getLayer("bucket-stack-labels") ? ["bucket-stack-labels"] : []),
    ];
    // The minimum city badge diameter is 30 px. Add touch slop without grabbing
    // an unrelated office from the much larger proximity search.
    const direct: typeof box = [[x - 7, y - 7], [x + 7, y + 7]];
    const hasCities = ownedMap.getZoom() < OFFICE_DETAIL_ZOOM && runtime.cityGroups?.size;
    const exactCities = hasCities ? ownedMap.queryRenderedFeatures(event.point, { layers: CITY_HIT_LAYERS }) : [];
    const cityHits = hasCities && !exactCities.length
      ? ownedMap.queryRenderedFeatures(direct, { layers: CITY_HIT_LAYERS }) : exactCities;
    // An adjacent office's touch tolerance must never steal a direct city hit.
    const searchArea = exactCities.length ? event.point : cityHits.length ? direct : box;
    const points = ownedMap.queryRenderedFeatures(searchArea, { layers: hitLayers });
    const summary = overview ? officeOverviewHit(points, event.point, projectLngLat, radius) : undefined;
    if (summary?.group) {
      setPickMenu(null);
      stopRotation();
      ownedMap.easeTo({
        center: summary.group.center, zoom: Math.min(OFFICE_DETAIL_ZOOM + 0.75, ownedMap.getZoom() + 2.4),
        duration: motion.matches ? 0 : 380,
      });
      return;
    }
    const candidates = projectionIndex.rankHits(points, officeBucketsRef.current, buildCameraProjectionKey(), event.point, projectLngLat, MAP_HIT_RADIUS_PX)
      .filter(bucket => !summary || summary.visible.has(`${bucket.longitude},${bucket.latitude}`));
    if (candidates.length === 1) {
      setPickMenu(null);
      latest.current.onPick?.(candidates[0]!);
      latest.current.onActivateBucket?.(candidates[0]!);
      return;
    }
    if (candidates.length > 1) {
      showChoices(candidates);
      return;
    }
    const nearbyLayers = [
      ...(ownedMap.getLayer?.("nearby-company-cores") ? ["nearby-company-cores"] : []),
      ...(ownedMap.getLayer?.("nearby-company-labels") ? ["nearby-company-labels"] : []),
    ];
    if (nearbyLayers.length > 0 && (latest.current.nearbyCompanies?.length ?? 0) > 0) {
      const nearbyHits = ownedMap.queryRenderedFeatures(searchArea, { layers: nearbyLayers });
      const hitId = String((nearbyHits[0]?.properties as { companyId?: unknown } | undefined)?.companyId ?? "");
      const matchedCompany = hitId ? latest.current.nearbyCompanies?.find((item) => item.id === hitId) : undefined;
      if (matchedCompany) {
        setPickMenu(null);
        latest.current.onSelectNearbyCompany?.(matchedCompany);
        return;
      }
    }
    latest.current.onSelectNearbyCompany?.(null);
    setPickMenu(null);
    if (cityHits.length) {
      const groups = new Set<MapBucketItem[]>();
      for (const hit of cityHits) {
        const group = runtime.cityGroups?.get(hit.properties?.groupId);
        if (group) groups.add(group);
      }
      const cities = [...groups].flat();
      const anchor = cities[0];
      if (!anchor) return;
      stopRotation();
      if (cities.length === 1) {
        latest.current.onSelectCityReference?.(anchor.id);
      } else {
        // The anchor only positions the badge. Let the user choose a city before moving.
        showChoices(cities);
      }
      return;
    }
    if (ownedMap.getZoom() > 6.5) return;
    const region = ownedMap.queryRenderedFeatures(event.point, { layers: ["regions", "overview-land"] })[0];
    const feature = boundary.features.find((item) => item.id === String(region?.id ?? ""));
    if (feature) {
      latest.current.onCountry?.(regionSelection(feature));
      const bounds = featureBounds(feature);
      stopRotation();
      ownedMap.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], {
        padding: 65,
        maxZoom: 9,
        duration: motion.matches ? 0 : 1200,
        pitch: flatView() ? 0 : mode === "domestic" ? 40 : 15,
      });
    }
  });

  let hoverResumeTimer: ReturnType<typeof setTimeout> | undefined;
  let pointerPressed = false;
  let previewId: number | undefined;
  function preview(id?: number) {
    if (previewId === id) return;
    previewId = id;
    latest.current.onPreviewCities?.(id ? runtime.cityGroups?.get(id) : undefined);
  }
  const hover = createAtlasHover<Parameters<Map["queryRenderedFeatures"]>[0]>({
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (id) => cancelAnimationFrame(id),
    moving: () =>
      runtime.stopped
      || pointerPressed
      || runtime.gestureActive
      || scrubbingRef.current
      || Boolean(runtime.wheelSettleTimer)
      || ownedMap.isMoving()
      || Boolean(motionMap.isZooming?.())
      || isRotationActive(),
    hit: (point) => {
      if (pickUserLocationRef.current || latest.current.commuteOverlay?.pickingMode) {
        preview();
        if (ownedMap.getCanvas().style.cursor !== "crosshair") ownedMap.getCanvas().style.cursor = "crosshair";
        if (activeOverlayRef.current.hover) { activeOverlayRef.current.hover = false; setHoverCard(null); }
        if (activeOverlayRef.current.hoverNearby) { activeOverlayRef.current.hoverNearby = false; setHoverNearbyCard(null); }
        return;
      }
      if (!ownedMap.getLayer("bucket-cores")) return;
      const { x, y } = point as { x: number; y: number };
      const currentZoom = ownedMap.getZoom();
      const hasNearby = (latest.current.nearbyCompanies?.length ?? 0) > 0;
      const hasHousing = (latest.current.commuteOverlay?.housingCandidates?.length ?? 0) > 0;
      const hasSweetSpots = (latest.current.commuteOverlay?.sweetSpots?.length ?? 0) > 0;
      const hasCityRefs = currentZoom < OFFICE_DETAIL_ZOOM && runtime.cityGroups?.size;
      const overview = usingOverview();
      const hoverQueryLayers: string[] = [
        ...(overview ? OFFICE_HIT_LAYERS : []),
        ...(ownedMap.getLayer("bucket-labels") ? ["bucket-labels"] : []),
        ...(currentZoom >= 11 && ownedMap.getLayer("bucket-detail-labels") ? ["bucket-detail-labels"] : []),
        ...(currentZoom < 15 && ownedMap.getLayer("bucket-stack-labels") ? ["bucket-stack-labels"] : []),
        ...(hasNearby && ownedMap.getLayer?.("nearby-company-cores") ? ["nearby-company-cores"] : []),
        ...(hasNearby && ownedMap.getLayer?.("nearby-company-rings") ? ["nearby-company-rings"] : []),
        ...(hasNearby && ownedMap.getLayer?.("nearby-company-labels") ? ["nearby-company-labels"] : []),
        ...(hasHousing && ownedMap.getLayer?.("housing-candidate-points") ? ["housing-candidate-points"] : []),
        ...(hasHousing && ownedMap.getLayer?.("housing-candidate-halos") ? ["housing-candidate-halos"] : []),
        ...(hasSweetSpots && ownedMap.getLayer?.("housing-sweet-spot-points") ? ["housing-sweet-spot-points"] : []),
        ...(hasCityRefs ? CITY_HIT_LAYERS : []),
        ...(currentZoom <= 6.5 && ownedMap.getLayer?.("regions") ? ["regions"] : []),
      ];
      const hits = hoverQueryLayers.length > 0
        ? ownedMap.queryRenderedFeatures([[x - 18, y - 18], [x + 18, y + 18]], { layers: hoverQueryLayers })
        : [];
      const camKey = buildCameraProjectionKey();
      const activeOfficeBuckets = officeBucketsRef.current;
      const summary = overview ? officeOverviewHit(hits, { x, y }, projectLngLat, MAP_HIT_RADIUS_PX) : undefined;
      const target = summary?.group ? undefined : projectionIndex.rankHits(hits, activeOfficeBuckets, camKey, { x, y }, projectLngLat, MAP_HIT_RADIUS_PX)
        .find(bucket => !summary || summary.visible.has(`${bucket.longitude},${bucket.latitude}`));

      const individualLabelHit = Boolean(
        target
        && hits.some(
          (feature) =>
            (feature.layer?.id === "bucket-labels" || feature.layer?.id === "bucket-detail-labels")
            && (feature.properties as { bucketId?: unknown } | undefined)?.bucketId === target.id,
        ),
      );
      let stackHit = Boolean(
        target
        && !individualLabelHit
        && currentZoom < 15
        && coordinateStackByBucket.current.has(target.id)
        && !runtime.focusedFeatureIds.includes(`stack:${target.longitude},${target.latitude}`),
      );
      let nearbyCompanyId = "";
      let housingHoverHit = false;
      let sweetSpotHoverHit = false;
      let cityRefHit: number | undefined;
      let regionHit = false;
      for (let i = 0; i < hits.length; i++) {
        const feature = hits[i]!;
        const layerId = feature.layer?.id;
        if (layerId === "bucket-stack-markers" || layerId === "bucket-stack-labels") {
          stackHit = true;
        } else if (layerId === "regions") {
          regionHit = true;
        } else if (!target) {
          if (!nearbyCompanyId && (layerId === "nearby-company-cores" || layerId === "nearby-company-rings" || layerId === "nearby-company-labels" || (hasNearby && !layerId))) {
            const rawCompanyId = (feature.properties as { companyId?: unknown } | undefined)?.companyId;
            if (typeof rawCompanyId === "string" && rawCompanyId) nearbyCompanyId = rawCompanyId;
          } else if (layerId === "housing-candidate-points" || layerId === "housing-candidate-halos") {
            housingHoverHit = true;
          } else if (layerId === "housing-sweet-spot-points") {
            sweetSpotHoverHit = true;
          } else if (CITY_HIT_LAYERS.includes(layerId)) {
            cityRefHit ??= feature.properties?.groupId as number | undefined;
          }
        }
      }
      preview(cityRefHit);
      const nearbyTarget = !target && nearbyCompanyId
        ? latest.current.nearbyCompanies?.find((item) => item.id === nearbyCompanyId) ?? null
        : null;
      const cursor = summary?.group ? "zoom-in" : target || nearbyTarget || housingHoverHit || sweetSpotHoverHit || cityRefHit || regionHit ? "pointer" : "grab";
      if (ownedMap.getCanvas().style.cursor !== cursor) ownedMap.getCanvas().style.cursor = cursor;
      activeOverlayRef.current.hover = Boolean(target);
      setHoverCard((current) => {
        if (!target) return null;
        const stack = stackHit ? coordinateStackByBucket.current.get(target.id) : undefined;
        if (current?.bucket.id === target.id && Boolean(current.stack) === Boolean(stack)) return current;
        const projected = projectionIndex.projectBucket(target, activeOfficeBuckets, camKey, projectLngLat);
        return {
          bucket: target,
          ...(stack ? { stack } : {}),
          left: Math.max(12, Math.min(projected.x + 14, runtime.hostWidth - 296)),
          top: Math.max(12, Math.min(projected.y + 12, runtime.hostHeight - 108)),
        };
      });
      activeOverlayRef.current.hoverNearby = Boolean(nearbyTarget);
      setHoverNearbyCard((current) => {
        if (!nearbyTarget) return null;
        if (current?.company.id === nearbyTarget.id) return current;
        const projected = ownedMap.project([nearbyTarget.longitude, nearbyTarget.latitude]);
        return {
          company: nearbyTarget,
          left: Math.max(12, Math.min(projected.x + 14, runtime.hostWidth - 276)),
          top: Math.max(12, Math.min(projected.y + 12, runtime.hostHeight - 96)),
        };
      });
    },
  });

  let lastPointer: Parameters<Map["queryRenderedFeatures"]>[0] | null = null;
  const onCanvasPointerDown = (event: MouseEvent | PointerEvent) => {
    interruptAtlasFlight(ownedMap);
    if (event.button !== 0) return;
    pointerPressed = true;
    if (hoverResumeTimer) { clearTimeout(hoverResumeTimer); hoverResumeTimer = undefined; }
    hover.cancel();
  };
  const onWindowPointerRelease = () => {
    pointerPressed = false;
  };
  ownedMap.getCanvas().addEventListener("pointerdown", onCanvasPointerDown, { passive: true });
  ownedMap.getCanvas().addEventListener("mousedown", onCanvasPointerDown, { passive: true });
  window.addEventListener("pointerup", onWindowPointerRelease, { passive: true });
  window.addEventListener("mouseup", onWindowPointerRelease, { passive: true });
  window.addEventListener("pointercancel", onWindowPointerRelease, { passive: true });
  window.addEventListener("blur", onWindowPointerRelease);
  ownedMap.on("mousemove", (event) => {
    lastPointer = event.point;
    const buttons = (event as { originalEvent?: { buttons?: number } }).originalEvent?.buttons ?? 0;
    if (pointerPressed || buttons !== 0 || runtime.gestureActive || scrubbingRef.current || runtime.wheelSettleTimer) {
      if (pointerPressed || buttons !== 0) hover.cancel();
      return;
    }
    hover.queue(event.point);
  });
  const leave = () => {
    preview();
    lastPointer = null;
    if (hoverResumeTimer) { clearTimeout(hoverResumeTimer); hoverResumeTimer = undefined; }
    hover.cancel();
    ownedMap.getCanvas().style.cursor = "";
    if (activeOverlayRef.current.hover) { activeOverlayRef.current.hover = false; setHoverCard(null); }
    if (activeOverlayRef.current.hoverNearby) { activeOverlayRef.current.hoverNearby = false; setHoverNearbyCard(null); }
  };
  ownedMap.getCanvas().addEventListener("mouseleave", leave);

  const clearInteractiveOverlays = () => {
    preview();
    if (activeOverlayRef.current.pick) { activeOverlayRef.current.pick = false; setPickMenu(null); }
    if (activeOverlayRef.current.hover) { activeOverlayRef.current.hover = false; setHoverCard(null); }
    if (activeOverlayRef.current.hoverNearby) { activeOverlayRef.current.hoverNearby = false; setHoverNearbyCard(null); }
  };
  const pauseInteraction = (isDrag = false) => {
    runtime.interacting = true;
    runtime.gestureActive = true;
    building3dRef.current?.setInteracting?.(true);
    if (runtime.rotationResume) { clearTimeout(runtime.rotationResume); runtime.rotationResume = undefined; }
    if (hoverResumeTimer) { clearTimeout(hoverResumeTimer); hoverResumeTimer = undefined; }
    stopRotation();
    hover.cancel();
    clearInteractiveOverlays();
    if (isDrag && ownedMap.getCanvas().style.cursor !== "grabbing") ownedMap.getCanvas().style.cursor = "grabbing";
  };
  const resumeInteraction = (isDrag = false) => {
    runtime.gestureActive = false;
    if (scrubbingRef.current) return;
    if (runtime.rotationResume) clearTimeout(runtime.rotationResume);
    if (isDrag) {
      const nextCursor = pickUserLocationRef.current || latest.current.commuteOverlay?.pickingMode ? "crosshair" : "grab";
      if (ownedMap.getCanvas().style.cursor !== nextCursor) ownedMap.getCanvas().style.cursor = nextCursor;
    }
    settleBuildingInteraction();
    if (lastPointer) {
      if (hoverResumeTimer) clearTimeout(hoverResumeTimer);
      hoverResumeTimer = setTimeout(() => {
        hoverResumeTimer = undefined;
        if (!runtime.stopped && !pointerPressed && !runtime.gestureActive && !scrubbingRef.current && !runtime.wheelSettleTimer && lastPointer) {
          hover.queue(lastPointer);
        }
      }, 180);
    }
    runtime.rotationResume = setTimeout(() => {
      runtime.rotationResume = undefined;
      runtime.interacting = false;
      rotate();
    }, 700);
  };
  const markUserMovedCamera = () => {
    runtime.userMoved = true;
    runtime.userMovedForSearch = latest.current.framingKey ?? "__default__";
  };
  const detachPinch = attachAtlasPinchZoom(ownedMap, () => flatView() || motion.matches || userForcedOverheadRef.current, () => {
    markUserMovedCamera();
    nudgeTargetRef.current = null;
  });
  ownedMap.on("dragstart", () => { markUserMovedCamera(); pauseInteraction(true); });
  ownedMap.on("wheel", () => {
    markUserMovedCamera();
    beginAtlasWheelZoom(ownedMap, flatView(), motion.matches || userForcedOverheadRef.current);
    nudgeTargetRef.current = null;
    stopRotation();
    if (hoverResumeTimer) { clearTimeout(hoverResumeTimer); hoverResumeTimer = undefined; }
    hover.cancel();
    clearInteractiveOverlays();
    building3dRef.current?.setInteracting?.(true);
    if (runtime.wheelSettleTimer) clearTimeout(runtime.wheelSettleTimer);
    runtime.wheelSettleTimer = setTimeout(() => {
      runtime.wheelSettleTimer = undefined;
      settleBuildingInteraction();
      syncViewportScanCenter();
      if (ownedMap.getZoom() >= 13.1) building3dRef.current?.scheduleSync();
      if (!motionMap.isZooming?.() && !motionMap.isMoving?.()) finishAtlasWheelZoom(ownedMap);
      if (!runtime.stopped && !pointerPressed && !runtime.gestureActive && !scrubbingRef.current && lastPointer) hover.queue(lastPointer);
    }, 125);
  });
  ownedMap.on("dragend", () => resumeInteraction(true));
  ownedMap.on("zoomstart", () => { if (!scrubbingRef.current) pauseInteraction(false); });
  ownedMap.on("zoomend", () => resumeInteraction(false));
  ownedMap.on("rotatestart", e => { if (e.originalEvent) markUserMovedCamera(); pauseInteraction(true); });
  ownedMap.on("rotateend", () => resumeInteraction(true));
  let manualPitchGesture = false;
  ownedMap.on("pitchstart", e => {
    manualPitchGesture = Boolean(e.originalEvent);
    if (manualPitchGesture) { markUserMovedCamera(); finishAtlasWheelZoom(ownedMap); }
    pauseInteraction(false);
  });
  ownedMap.on("pitchend", e => {
    if ((manualPitchGesture || e.originalEvent) && !flatView()) {
      rememberAtlasPitch(ownedMap, ownedMap.getPitch());
      userForcedOverheadRef.current = ownedMap.getPitch() < 1;
    }
    manualPitchGesture = false;
    resumeInteraction(false);
  });
  ownedMap.on("movestart", () => {
    if (scrubbingRef.current) return;
    building3dRef.current?.setInteracting?.(true);
    clearInteractiveOverlays();
  });

  signal.addEventListener("abort", () => {
    preview();
    if (runtime.wheelSettleTimer) { clearTimeout(runtime.wheelSettleTimer); runtime.wheelSettleTimer = undefined; }
    finishAtlasWheelZoom(ownedMap);
    if (hoverResumeTimer) { clearTimeout(hoverResumeTimer); hoverResumeTimer = undefined; }
    projectionIndex.clear();
    detachPinch();
    detachWheelPipeline();
    ownedMap.getCanvas().removeEventListener("pointerdown", onCanvasPointerDown);
    ownedMap.getCanvas().removeEventListener("mousedown", onCanvasPointerDown);
    ownedMap.getCanvas().removeEventListener("mouseleave", leave);
    window.removeEventListener("pointerup", onWindowPointerRelease);
    window.removeEventListener("mouseup", onWindowPointerRelease);
    window.removeEventListener("pointercancel", onWindowPointerRelease);
    window.removeEventListener("blur", onWindowPointerRelease);
  }, { once: true });

  return hover.cancel;
}
