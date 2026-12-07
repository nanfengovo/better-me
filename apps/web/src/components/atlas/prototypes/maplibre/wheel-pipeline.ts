import type { Map } from "maplibre-gl";
import type { AtlasPrototypeProps, BoundaryFeature } from "../types";
import type { NearbyCompanyHit } from "../user-location";

export const MAP_HIT_RADIUS_PX = 28;

export function featureBounds(feature: BoundaryFeature): [number, number, number, number] {
  const positions = feature.geometry.type === "Polygon" ? feature.geometry.coordinates.flat() : feature.geometry.coordinates.flat(2);
  const longitudes = [...new Set(positions.map((point) => (point[0] + 360) % 360))].sort((a, b) => a - b);
  let start = 0;
  let largestGap = -1;
  longitudes.forEach((longitude, index) => {
    const gap = (longitudes[(index + 1) % longitudes.length]! + (index === longitudes.length - 1 ? 360 : 0)) - longitude;
    if (gap > largestGap) {
      largestGap = gap;
      start = (index + 1) % longitudes.length;
    }
  });
  const west = longitudes[start]!;
  const east = west + 360 - largestGap;
  return [
    west > 180 ? west - 360 : west,
    Math.min(...positions.map((point) => point[1])),
    east > 180 && west > 180 ? east - 360 : east,
    Math.max(...positions.map((point) => point[1])),
  ];
}

/** Globe diameter at zoom z is 512·2^z / π. Fit the disk to the stage so the overview is a globe, not an empty ocean crop. */
export function globeFillZoom(width: number, height: number) {
  const safeW = width > 40 ? width : 480;
  const safeH = height > 40 ? height : 420;
  const diameter = Math.min(safeW, safeH) * 0.98;
  const zoom = Math.log2((diameter * Math.PI) / 512);
  return Math.max(1.2, Math.min(1.9, zoom));
}

export function wideGlobeBounds(target: [number, number, number, number]) {
  return Math.abs(target[2] - target[0]) > 50 || Math.abs(target[3] - target[1]) > 35;
}

export function smoothZoomEase(t: number): number {
  return 1 - Math.pow(1 - t, 3.1);
}

export type MapBucketItem = NonNullable<AtlasPrototypeProps["buckets"]>[number];
export interface MapPickMenuState {
  left: number;
  top: number;
  candidates: MapBucketItem[];
}
export interface MapHoverCardState {
  left: number;
  top: number;
  bucket: MapBucketItem;
  stack?: { locationCount: number; jobCount: number };
}
export interface MapHoverNearbyCardState {
  left: number;
  top: number;
  company: NearbyCompanyHit;
}

export interface MapInteractionRuntimeState {
  stopped: boolean;
  interacting: boolean;
  gestureActive: boolean;
  userMoved: boolean;
  userMovedForSearch: string | undefined;
  wheelSettleTimer: ReturnType<typeof setTimeout> | undefined;
  rotationResume: ReturnType<typeof setTimeout> | undefined;
  focusedFeatureIds: string[];
  hostWidth: number;
  hostHeight: number;
}

export function attachWheelAndNavZoomPipeline(
  element: HTMLElement,
  ownedMap: Map,
  onNudgeZoom: (delta: number) => void,
) {
  const scrollZoomCtrl = (ownedMap as unknown as {
    scrollZoom?: {
      setZoomRate?: (rate: number) => void;
      setWheelZoomRate?: (rate: number) => void;
      _type?: "wheel" | "trackpad" | null;
      _lastWheelEventTime?: number;
      _timeout?: ReturnType<typeof setTimeout> | null;
    };
  }).scrollZoom;
  const TRACKPAD_PINCH_ZOOM_RATE = 1 / 42;
  const TRACKPAD_SCROLL_ZOOM_RATE = 1 / 105;
  const MACOS_WHEEL_ZOOM_RATE = 1 / 58;
  const STANDARD_WHEEL_ZOOM_RATE = 1 / 115;
  let appliedDefaultRate = TRACKPAD_PINCH_ZOOM_RATE;
  let appliedWheelRate = STANDARD_WHEEL_ZOOM_RATE;
  scrollZoomCtrl?.setZoomRate?.(appliedDefaultRate);
  scrollZoomCtrl?.setWheelZoomRate?.(appliedWheelRate);
  const ensureDefaultZoomRate = (rate: number) => {
    if (appliedDefaultRate !== rate) {
      appliedDefaultRate = rate;
      scrollZoomCtrl?.setZoomRate?.(rate);
    }
  };
  const ensureWheelZoomRate = (rate: number) => {
    if (appliedWheelRate !== rate) {
      appliedWheelRate = rate;
      scrollZoomCtrl?.setWheelZoomRate?.(rate);
    }
  };
  let wheelSessionKind: "pinch" | "trackpad" | "wheel" | null = null;
  let lastRawWheelTs = -Infinity;
  const preclassifyWheel = (event: WheelEvent) => {
    if (!scrollZoomCtrl || !("_type" in scrollZoomCtrl)) return;
    if (scrollZoomCtrl._timeout) {
      clearTimeout(scrollZoomCtrl._timeout);
      scrollZoomCtrl._timeout = null;
    }
    const now = performance.now();
    const gapMs = now - lastRawWheelTs;
    lastRawWheelTs = now;
    const absDelta = Math.abs(event.deltaY);
    const isMouseWheelMultiple = absDelta > 0 && (absDelta % 4.000244140625) === 0;
    if (event.ctrlKey) {
      wheelSessionKind = "pinch";
      ensureDefaultZoomRate(TRACKPAD_PINCH_ZOOM_RATE);
      scrollZoomCtrl._type = "trackpad";
    } else if (
      event.deltaMode === 0
      && !isMouseWheelMultiple
      && (
        (wheelSessionKind === "trackpad" && gapMs < 140)
        || absDelta < 24
        || !Number.isInteger(event.deltaY)
        || (typeof event.deltaX === "number" && event.deltaX !== 0)
      )
    ) {
      wheelSessionKind = "trackpad";
      ensureDefaultZoomRate(TRACKPAD_SCROLL_ZOOM_RATE);
      scrollZoomCtrl._type = "trackpad";
    } else {
      wheelSessionKind = "wheel";
      ensureWheelZoomRate(absDelta > 0 && absDelta < 64 ? MACOS_WHEEL_ZOOM_RATE : STANDARD_WHEEL_ZOOM_RATE);
      scrollZoomCtrl._type = "wheel";
    }
    scrollZoomCtrl._lastWheelEventTime = now;
  };
  const postWheelLeadIn = () => {
    if (!scrollZoomCtrl || scrollZoomCtrl._type !== "wheel") return;
    if (typeof scrollZoomCtrl._lastWheelEventTime === "number" && scrollZoomCtrl._lastWheelEventTime > 0) {
      scrollZoomCtrl._lastWheelEventTime = Math.max(1, scrollZoomCtrl._lastWheelEventTime - 68);
    }
  };
  const interceptNavControlZoom = (event: MouseEvent) => {
    const target = event.target;
    if (!target || typeof (target as Element).closest !== "function") return;
    const zoomInBtn = (target as Element).closest(".maplibregl-ctrl-zoom-in");
    if (zoomInBtn) {
      event.preventDefault();
      event.stopPropagation();
      onNudgeZoom(1);
      return;
    }
    const zoomOutBtn = (target as Element).closest(".maplibregl-ctrl-zoom-out");
    if (zoomOutBtn) {
      event.preventDefault();
      event.stopPropagation();
      onNudgeZoom(-1);
    }
  };
  element.addEventListener("wheel", preclassifyWheel, { capture: true, passive: true });
  element.addEventListener("wheel", postWheelLeadIn, { passive: true });
  element.addEventListener("click", interceptNavControlZoom, true);
  return () => {
    element.removeEventListener("wheel", preclassifyWheel, true);
    element.removeEventListener("wheel", postWheelLeadIn);
    element.removeEventListener("click", interceptNavControlZoom, true);
  };
}
