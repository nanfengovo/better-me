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
  cityGroups?: globalThis.Map<number, MapBucketItem[]>;
  hostWidth: number;
  hostHeight: number;
}

// MapLibre applies log2(2 / (1 + exp(-delta * rate))) once per render.
// Invert it for the pending frame so two coalesced notches travel exactly
// as far as two separate ones. Keep extreme deltas below one level.
export function frameZoomRate(pixels: number, levelsPerPixel: number) {
  const levels = Math.min(0.98, pixels * levelsPerPixel);
  return -Math.log(2 ** (1 - levels) - 1) / pixels;
}

export function attachWheelZoomPipeline(
  element: HTMLElement,
  ownedMap: Map,
) {
  const scrollZoomCtrl = (ownedMap as unknown as {
    scrollZoom?: {
      setZoomRate?: (rate: number) => void;
      setWheelZoomRate?: (rate: number) => void;
      _type?: "wheel" | "trackpad" | null;
      _delta?: number;
      _needsRerender?: boolean;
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
  let levelsPerPixel = 0.00325;
  let lastRawWheelTs = -Infinity;
  const preclassifyWheel = (event: WheelEvent) => {
    // MapLibre initializes _delta in its constructor, but creates _type
    // lazily on the first wheel input in production builds.
    if (!scrollZoomCtrl || (!("_delta" in scrollZoomCtrl) && !("_type" in scrollZoomCtrl))) return;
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
      levelsPerPixel = 0.014;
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
      levelsPerPixel = 0.006;
      ensureDefaultZoomRate(TRACKPAD_SCROLL_ZOOM_RATE);
      scrollZoomCtrl._type = "trackpad";
    } else {
      wheelSessionKind = "wheel";
      // Use the device signature, never the size of a coalesced packet.
      const fineWheel = event.deltaMode === 0 && isMouseWheelMultiple;
      levelsPerPixel = fineWheel ? 0.008 : 0.00325;
      ensureWheelZoomRate(fineWheel ? MACOS_WHEEL_ZOOM_RATE : STANDARD_WHEEL_ZOOM_RATE);
      scrollZoomCtrl._type = "wheel";
    }
    scrollZoomCtrl._lastWheelEventTime = now;
  };
  // A busy compositor can batch four or more notches into one render.
  // Carry at most one extra frame into the existing mouse easing cycle.
  // A reversal before that render supersedes the pending remainder.
  let overflow = 0;
  let queued = false;
  const carryWheel = () => {
    queued = false;
    if (!overflow || !scrollZoomCtrl?._needsRerender || scrollZoomCtrl._type !== "wheel" || scrollZoomCtrl._delta !== 0) return;
    scrollZoomCtrl._delta = overflow;
    overflow = 0;
    tuneFrame();
  };
  const tuneFrame = () => {
    overflow = 0;
    if (!scrollZoomCtrl) return;
    const delta = scrollZoomCtrl._delta ?? 0;
    const pixels = Math.abs(delta);
    if (!Number.isFinite(pixels) || !pixels) return;
    if (scrollZoomCtrl._type === "wheel" && pixels * levelsPerPixel > 0.98) {
      const limit = 0.98 / levelsPerPixel;
      overflow = Math.sign(delta) * Math.min(limit, pixels - limit);
      if (!queued) {
        queued = true;
        ownedMap.once("render", carryWheel);
      }
    }
    // Single small ticks follow MapLibre's default-rate branch too.
    const apply = scrollZoomCtrl._type === "wheel" && pixels > 4.000244140625
      ? ensureWheelZoomRate : ensureDefaultZoomRate;
    apply(frameZoomRate(pixels, levelsPerPixel));
  };
  const postWheelLeadIn = () => {
    if (!scrollZoomCtrl || !wheelSessionKind) return;
    tuneFrame();
    if (scrollZoomCtrl._type !== "wheel") return;
    // Prime about one frame of the easing curve on each tick.
    if (typeof scrollZoomCtrl._lastWheelEventTime === "number" && scrollZoomCtrl._lastWheelEventTime > 0) {
      scrollZoomCtrl._lastWheelEventTime = Math.max(1, scrollZoomCtrl._lastWheelEventTime - 22);
    }
  };
  element.addEventListener("wheel", preclassifyWheel, { capture: true, passive: true });
  element.addEventListener("wheel", postWheelLeadIn, { passive: true });
  return () => {
    if (queued) ownedMap.off("render", carryWheel);
    element.removeEventListener("wheel", preclassifyWheel, true);
    element.removeEventListener("wheel", postWheelLeadIn);
  };
}
