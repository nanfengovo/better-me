import { CITY_DETAIL_ZOOM } from "../../city-distribution";
import { useEffect, useRef, type MutableRefObject } from "react";
import type { Map } from "maplibre-gl";
import type { Building3DController } from "../building-3d-scene";
import { writeFrameText } from "../map-performance";
import { resolveZoomTelemetry, type MapLayerMode } from "../maplibre-styles";
import type { AtlasPrototypeProps } from "../types";
import type { OverviewLocator } from "./local-overview";
import { syncTerrainForLayerState } from "./layer-mode-controller";
import { smoothZoomEase } from "./wheel-and-picking";
import { atlasZoomPitch, finishAtlasWheelZoom, interruptAtlasFlight, isAtlasSkyline, leaveAtlasSkyline, moveAtlasCamera, rememberAtlasPitch, toggleAtlasSkyline } from "./camera-transition";
import type { OfficeVolume } from "./building-depth";

export interface UseMapZoomHudOptions {
  initialZoomValue: number;
  initialPitchValue: number;
  minSliderZoom: number;
  maxSliderZoom: number;
  flatViewMode: boolean;
  basemapMaxZoom: number | undefined;
  supportsRealImagery: boolean;
  latest: MutableRefObject<AtlasPrototypeProps>;
  mapInstanceRef: MutableRefObject<Map | null>;
  building3dRef: MutableRefObject<Building3DController | null>;
  layerModeRef: MutableRefObject<MapLayerMode>;
  terrainBlockedRef: MutableRefObject<boolean>;
}

export function useMapZoomHudController(options: UseMapZoomHudOptions) {
  const {
    initialZoomValue,
    initialPitchValue,
    minSliderZoom,
    maxSliderZoom,
    flatViewMode,
    basemapMaxZoom,
    supportsRealImagery,
    latest,
    mapInstanceRef,
    building3dRef,
    layerModeRef,
    terrainBlockedRef,
  } = options;

  const zoomStateRef = useRef({ zoom: initialZoomValue, pitch: initialPitchValue, zooming: false });
  const zoomHudElRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = () => Boolean(zoomHudElRef.current?.closest('[data-reduce-motion="true"], [data-reduced-motion="true"]'))
    || (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true);
  const zoomTierRef = useRef<HTMLElement>(null);
  const zoomValueRef = useRef<HTMLElement>(null);
  const zoomDetailRef = useRef<HTMLSpanElement>(null);
  const localContext = useRef<{ text: string; place?: OverviewLocator; node?: HTMLDivElement | null }>({ text: "" });
  const showOverviewCenter = (text: string, place?: OverviewLocator) => {
    const context = localContext.current;
    const { node } = context;
    if (node) {
      if (context.text !== text) writeFrameText(node.querySelector<HTMLElement>(".atlas-map-center-label"), text);
      if (place?.outline !== context.place?.outline) {
        node.classList.toggle("has-locator", Boolean(place?.outline));
        node.querySelector("path")?.setAttribute("d", place?.outline ?? "");
      }
      if (place && (context.place?.x !== place.x || context.place.y !== place.y)) {
        const point = node.querySelector("circle");
        point?.setAttribute("cx", String(place.x));
        point?.setAttribute("cy", String(place.y));
      }
    }
    context.text = text;
    context.place = place;
  };
  const bindOverviewCenter = (node: HTMLDivElement | null) => {
    const { text, place } = localContext.current;
    localContext.current = { node, text: "" };
    showOverviewCenter(text, place);
  };
  const zoomPitchBtnRef = useRef<HTMLButtonElement>(null);
  const zoomSliderRef = useRef<HTMLInputElement>(null);
  const zoomPresetsRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);
  const scrubTargetRef = useRef<number | null>(null);
  const scrubFrameRef = useRef(0);
  const scrubSettleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nudgeTargetRef = useRef<{ zoom: number; expiresAt: number } | null>(null);
  const userForcedOverheadRef = useRef(false);
  const lastHudCacheRef = useRef({
    zooming: false,
    tier: "",
    zoomText: "",
    hint: "",
    clampedStr: "",
    progressPct: "",
    tilted: false,
    pitchText: "",
    presetIndex: -1,
  });

  const syncZoomHudDomRef = useRef<(zoom: number, pitch: number, zooming: boolean) => void>(() => {});
  syncZoomHudDomRef.current = (zoom: number, pitch: number, zooming: boolean) => {
    zoomStateRef.current = { zoom, pitch, zooming };
    const telemetry = resolveZoomTelemetry(zoom, minSliderZoom, maxSliderZoom, flatViewMode);
    const { hint, clamped, progress, presetIndex } = telemetry;
    const tier = latest.current.mode === "domestic" && telemetry.tier === "全球" ? "全国" : telemetry.tier;
    const hud = zoomHudElRef.current;
    if (hud && hud.dataset.detail !== String(zoom >= CITY_DETAIL_ZOOM)) hud.dataset.detail = String(zoom >= CITY_DETAIL_ZOOM);
    const streetscape = String(!flatViewMode && supportsRealImagery && zoom >= 12.5);
    if (hud && hud.dataset.streetscape !== streetscape) hud.dataset.streetscape = streetscape;
    const skyline = !flatViewMode && mapInstanceRef.current && isAtlasSkyline(mapInstanceRef.current);
    const skylinePressed = String(Boolean(skyline));
    if (hud && hud.dataset.skyline !== skylinePressed) {
      hud.dataset.skyline = skylinePressed;
      const button = hud.querySelector<HTMLButtonElement>('[data-atlas-camera="skyline"]');
      if (button) {
        button.setAttribute("aria-pressed", skylinePressed);
        button.classList.toggle("is-tilted", Boolean(skyline));
        button.title = skyline ? "退出天际线，回到俯视" : "在当前地图中心观看天际线";
      }
    }
    const orbit = latest.current.mode === "global" && !flatViewMode && zoom < 4.5;
    if (hud && hud.dataset.orbit !== String(orbit)) hud.dataset.orbit = String(orbit);
    const cache = lastHudCacheRef.current;
    if (zoomHudElRef.current && cache.zooming !== zooming) {
      cache.zooming = zooming;
      zoomHudElRef.current.classList.toggle("is-zooming", zooming);
    }
    if (zoomTierRef.current && cache.tier !== tier) {
      cache.tier = tier;
      writeFrameText(zoomTierRef.current, tier);
    }
    const zoomText = `z${zoom.toFixed(1)}`;
    if (zoomValueRef.current && cache.zoomText !== zoomText) {
      cache.zoomText = zoomText;
      writeFrameText(zoomValueRef.current, zoomText);
    }
    if (zoomDetailRef.current && cache.hint !== hint) {
      cache.hint = hint;
      writeFrameText(zoomDetailRef.current, hint);
    }
    if (zoomSliderRef.current) {
      const clampedVal = zooming && !scrubbingRef.current ? Math.round(clamped * 10) / 10 : clamped;
      const clampedStr = clampedVal.toFixed(2);
      if (!scrubbingRef.current && cache.clampedStr !== clampedStr) {
        cache.clampedStr = clampedStr;
        zoomSliderRef.current.value = clampedStr;
      }
      const progressPct = zooming && !scrubbingRef.current ? `${Math.round(progress)}%` : `${progress.toFixed(1)}%`;
      if (cache.progressPct !== progressPct) {
        cache.progressPct = progressPct;
        zoomSliderRef.current.style.setProperty("--zoom-progress", progressPct);
      }
    }
    const isFlat = latest.current.visual?.viewMode === "flat";
    if (zoomPitchBtnRef.current) {
      const tilted = !isFlat && pitch > 12;
      if (cache.tilted !== tilted) {
        cache.tilted = tilted;
        zoomPitchBtnRef.current.classList.toggle("is-tilted", tilted);
        zoomPitchBtnRef.current.setAttribute("aria-pressed", String(tilted));
      }
      const pitchText = isFlat ? "平面" : tilted ? "斜视" : "俯视";
      if (cache.pitchText !== pitchText) {
        cache.pitchText = pitchText;
        writeFrameText(zoomPitchBtnRef.current, pitchText);
      }
    }
    if (zoomPresetsRef.current && cache.presetIndex !== presetIndex) {
      cache.presetIndex = presetIndex;
      const buttons = zoomPresetsRef.current.children;
      for (let i = 0; i < buttons.length; i++) {
        buttons[i]?.classList.toggle("is-active", i === presetIndex);
        buttons[i]?.setAttribute("aria-pressed", String(i === presetIndex));
      }
    }
  };

  useEffect(() => {
    if (flatViewMode && mapInstanceRef.current) leaveAtlasSkyline(mapInstanceRef.current);
    syncZoomHudDomRef.current(zoomStateRef.current.zoom, flatViewMode ? 0 : zoomStateRef.current.pitch, zoomStateRef.current.zooming);
  }, [flatViewMode, mapInstanceRef]);

  const cleanupZoomScrub = () => {
    if (scrubFrameRef.current) {
      cancelAnimationFrame(scrubFrameRef.current);
      scrubFrameRef.current = 0;
    }
    if (scrubSettleTimerRef.current) {
      clearTimeout(scrubSettleTimerRef.current);
      scrubSettleTimerRef.current = undefined;
    }
    scrubbingRef.current = false;
    scrubTargetRef.current = null;
  };

  const flyToZoomPreset = (
    targetZoom: number,
    targetPitch: number,
    visibleFocus: { longitude: number; latitude: number } | undefined,
  ) => {
    const ownedMap = mapInstanceRef.current;
    if (!ownedMap) return;
    const reduced = prefersReducedMotion();
    cleanupZoomScrub();
    nudgeTargetRef.current = null;
    const maxZoom = basemapMaxZoom ?? 22;
    const clampedTargetZoom = Math.min(maxZoom, targetZoom);
    const curCenter = ownedMap.getCenter();
    const center = visibleFocus
      ? ([visibleFocus.longitude, visibleFocus.latitude] as [number, number])
      : ([curCenter.lng, curCenter.lat] as [number, number]);
    building3dRef.current?.setInteracting?.(true);
    moveAtlasCamera(ownedMap, { center, zoom: clampedTargetZoom, pitch: targetPitch }, flatViewMode, reduced);
  };

  const finishZoomScrub = () => {
    if (!scrubbingRef.current) return;
    cleanupZoomScrub();
    const ownedMap = mapInstanceRef.current;
    if (!ownedMap) return;
    building3dRef.current?.setInteracting?.(false);
    if (ownedMap.getZoom() >= 13.1) building3dRef.current?.scheduleSync();
    syncZoomHudDomRef.current(ownedMap.getZoom(), ownedMap.getPitch(), false);
    const center = ownedMap.getCenter();
    const bounds = ownedMap.getBounds();
    latest.current.onViewChange?.({
      zoom: ownedMap.getZoom(),
      center: [center.lng, center.lat],
      pitch: ownedMap.getPitch(),
      bearing: ownedMap.getBearing(),
      bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
    });
    if (supportsRealImagery && layerModeRef.current === "satellite" && !flatViewMode && !terrainBlockedRef.current) {
      syncTerrainForLayerState(ownedMap, layerModeRef.current, flatViewMode, terrainBlockedRef.current);
    }
  };

  const scrubZoom = (nextZoom: number) => {
    const ownedMap = mapInstanceRef.current;
    if (!ownedMap) return;
    const targetZoom = Math.max(minSliderZoom, Math.min(maxSliderZoom, nextZoom));
    nudgeTargetRef.current = null;
    const wasScrubbing = scrubbingRef.current;
    scrubbingRef.current = true;
    building3dRef.current?.setInteracting?.(true);
    if (!wasScrubbing) { finishAtlasWheelZoom(ownedMap); interruptAtlasFlight(ownedMap); ownedMap.stop(); }
    scrubTargetRef.current = targetZoom;
    syncZoomHudDomRef.current(targetZoom, zoomStateRef.current.pitch, true);
    const applyScrub = () => {
      scrubFrameRef.current = 0;
      const queuedZoom = scrubTargetRef.current;
      scrubTargetRef.current = null;
      if (queuedZoom === null || mapInstanceRef.current !== ownedMap) return;
      ownedMap.jumpTo({ zoom: queuedZoom, pitch: atlasZoomPitch(ownedMap, queuedZoom, flatViewMode) }, { atlasScrub: true });
    };
    if (!scrubFrameRef.current) {
      if (typeof requestAnimationFrame === "function") scrubFrameRef.current = requestAnimationFrame(applyScrub);
      else applyScrub();
    }
    if (scrubSettleTimerRef.current) clearTimeout(scrubSettleTimerRef.current);
    scrubSettleTimerRef.current = setTimeout(() => {
      if (mapInstanceRef.current !== ownedMap) return;
      if (scrubFrameRef.current) {
        cancelAnimationFrame(scrubFrameRef.current);
        applyScrub();
      }
      finishZoomScrub();
    }, 160);
  };

  const nudgeZoom = (delta: number) => {
    const ownedMap = mapInstanceRef.current;
    if (!ownedMap) return;
    const reduced = prefersReducedMotion();
    const now = performance.now();
    const sliderZoom = scrubTargetRef.current;
    cleanupZoomScrub();
    const baseZoom = nudgeTargetRef.current && nudgeTargetRef.current.expiresAt > now
      ? nudgeTargetRef.current.zoom
      : sliderZoom ?? ownedMap.getZoom();
    const targetZoom = Math.max(minSliderZoom, Math.min(maxSliderZoom, baseZoom + delta));
    interruptAtlasFlight(ownedMap);
    finishAtlasWheelZoom(ownedMap);
    const duration = reduced ? 0 : 140;
    nudgeTargetRef.current = duration > 0 ? { zoom: targetZoom, expiresAt: now + duration + 60 } : null;
    building3dRef.current?.setInteracting?.(true);
    syncZoomHudDomRef.current(targetZoom, zoomStateRef.current.pitch, true);
    ownedMap.easeTo({ zoom: targetZoom, pitch: atlasZoomPitch(ownedMap, targetZoom, flatViewMode), duration, easing: smoothZoomEase });
  };

  const togglePitch = (mode?: "skyline", office?: OfficeVolume | null) => {
    const ownedMap = mapInstanceRef.current;
    if (!ownedMap || flatViewMode) return;
    const reduced = prefersReducedMotion();
    cleanupZoomScrub();
    nudgeTargetRef.current = null;
    if (mode === "skyline") {
      userForcedOverheadRef.current = false;
      building3dRef.current?.setInteracting?.(true);
      const sync = () => {
        if (mapInstanceRef.current === ownedMap) syncZoomHudDomRef.current(ownedMap.getZoom(), ownedMap.getPitch(), false);
      };
      toggleAtlasSkyline(ownedMap, flatViewMode, reduced, office, sync);
      sync();
      return;
    }
    const tilted = isAtlasSkyline(ownedMap) || ownedMap.getPitch() > 12;
    userForcedOverheadRef.current = tilted;
    const nextPitch = tilted ? 0 : ownedMap.getZoom() >= 14.5 ? 46 : 38;
    rememberAtlasPitch(ownedMap, nextPitch);
    ownedMap.stop();
    ownedMap.easeTo({ pitch: nextPitch, duration: reduced ? 0 : 320 });
  };

  return {
    zoomStateRef,
    zoomHudElRef,
    zoomTierRef,
    zoomValueRef,
    zoomDetailRef,
    showOverviewCenter,
    bindOverviewCenter,
    zoomPitchBtnRef,
    zoomSliderRef,
    zoomPresetsRef,
    scrubbingRef,
    nudgeTargetRef,
    userForcedOverheadRef,
    syncZoomHudDomRef,
    flyToZoomPreset,
    scrubZoom,
    nudgeZoom,
    togglePitch,
    cleanupZoomScrub,
    finishZoomScrub,
  };
}
