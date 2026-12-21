import type { Map as AtlasMap, MapEventType } from "maplibre-gl";
import { prepareFlightTiles, type FinishApproach } from "./flight-tiles";
import { ease, flightTiming } from "./flight-timing";
import { MIN_OFFICE_FRAME_ZOOM, officeFrame, type OfficeVolume } from "./office-frame";

type Center = [longitude: number, latitude: number];
type FlightTarget = { center: Center; zoom: number; pitch?: number; bearing?: number; offset?: [number, number] };
type ZoomInput = "wheel" | "pinch";
type SkylineView = { zoom: number; pitch: number; onExit?: () => void };
type PitchControl = { manual?: number; skyline?: SkylineView; movement?: { kind: "flight" | ZoomInput; constrained: boolean; finish: () => void; endApproach?: FinishApproach; restoreTiles?: boolean } };
const controls = new WeakMap<AtlasMap, PitchControl>();
function control(map: AtlasMap) {
  let value = controls.get(map);
  if (!value) { value = {}; controls.set(map, value); }
  return value;
}
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

/** Camera inclination in degrees for a top-down overview, a city, a street and a building. */
export function pitchForAtlasZoom(zoom: number) {
  const t = clamp((zoom - 4) / 13.2, 0, 1);
  return 44 * ease(t);
}

function angularDistance(a: Center, b: Center) {
  const rad = Math.PI / 180;
  const h = Math.sin((a[1] - b[1]) * rad / 2) ** 2 +
    Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin((a[0] - b[0]) * rad / 2) ** 2;
  return 2 * Math.asin(Math.sqrt(clamp(h, 0, 1)));
}

/** Travel is measured in tiles at the wider of the two scales, including paths across the date line. */
export function atlasFlightDuration(startZoom: number, endZoom: number, from: Center, to: Center) {
  const tiles = (angularDistance(from, to) / (2 * Math.PI)) * 2 ** Math.min(startZoom, endZoom);
  // Give a transcontinental descent time to reveal the river, streets and
  // rising skyline without slowing down a one-step zoom or a touch gesture.
  const descent = 720 * ease(clamp((endZoom - startZoom - 5) / 10, 0, 1));
  return Math.round(Math.min(3400, 300 + 152 * Math.abs(endZoom - startZoom) + descent + 190 * Math.log2(1 + tiles)));
}

function release(map: AtlasMap) {
  const state = control(map);
  if (state.movement) map.off?.("moveend", state.movement.finish);
  if (state.movement?.constrained) map.setTransformCameraUpdate(null);
  if (state.movement?.restoreTiles !== undefined) map.cancelPendingTileRequestsWhileZooming = state.movement.restoreTiles;
  state.movement?.endApproach?.();
  state.movement = undefined;
}

/** A real gesture takes ownership immediately. Leave native wheel and touch handlers alone after that. */
export function interruptAtlasFlight(map: AtlasMap) {
  if (control(map).movement?.kind !== "flight") return;
  release(map);
  map.stop();
}

/** Pending tiles along a programmatic zoom are intentionally disposable. */
export function approachingAtlasView(map: AtlasMap) {
  return controls.get(map)?.movement?.kind === "flight" && Boolean(map.isMoving?.());
}

export function rememberAtlasPitch(map: AtlasMap, pitch: number) {
  release(map);
  control(map).manual = pitch;
  clearSkyline(map);
}

/** Change pitch on the same native camera frames as zoom. Never start a second ease from a zoom event. */
function followZoom(map: AtlasMap, kind: ZoomInput | "flight", pitchAt?: (zoom: number, pitch: number) => number | undefined) {
  release(map);
  const state = control(map);
  const movement = { kind, constrained: Boolean(pitchAt && map.setTransformCameraUpdate),
    finish: () => { if (state.movement === movement) release(map); } };
  state.movement = movement;
  if (movement.constrained && pitchAt) map.setTransformCameraUpdate(next => {
    const pitch = pitchAt(next.zoom, next.pitch);
    return pitch === undefined ? {} : { pitch };
  });
  map.on("moveend", movement.finish);
}

function followFlight(map: AtlasMap, center: Center, zoomDelta: number, pitchAt?: (zoom: number, pitch: number) => number, route = map.getZoom()) {
  followZoom(map, "flight", pitchAt);
  // Keep just the parents of the landing point, leaving unrelated intermediate tiles cancellable.
  const flight = control(map).movement;
  const end = map.getZoom() + zoomDelta;
  if (flight && (Math.abs(zoomDelta) >= 1.5 || end - route >= 1.5)) {
    flight.endApproach = prepareFlightTiles(map, center, route, end, map.getCenter(), map.getZoom()) || undefined;
    flight.restoreTiles = map.cancelPendingTileRequestsWhileZooming;
    map.cancelPendingTileRequestsWhileZooming = true;
  }
}

function cameraTiming(map: AtlasMap, duration: number, zoomSpan: number) {
  const state = control(map), flight = state.movement;
  return flightTiming(duration, zoomSpan, () => {
    // A move listener may have started another trip, or a gesture may
    // already have taken ownership by the time this microtask runs.
    if (flight?.kind === "flight" && state.movement === flight) map.stop();
  }, flight?.endApproach?.pace);
}

function beginZoomInput(map: AtlasMap, kind: ZoomInput, disabled: boolean) {
  interruptAtlasFlight(map);
  const state = control(map);
  if (disabled || state.manual !== undefined || state.movement || !map.setTransformCameraUpdate) return;
  const startZoom = map.getZoom(), startPitch = map.getPitch();
  const shift = startPitch - atlasZoomPitch(map, startZoom, false);
  let zoomChanged = false;
  followZoom(map, kind, zoom => {
    if (kind === "pinch") {
      // Two fingers can also pan, rotate or explicitly tilt. Let MapLibre handle those frames.
      if (map.touchPitch?.isActive() || (!zoomChanged && zoom === startZoom)) return undefined;
      zoomChanged = true;
    }
    const base = atlasZoomPitch(map, zoom, false);
    return clamp(base + shift * Math.exp(-Math.abs(zoom - startZoom)), 0, Math.max(58, startPitch, base));
  });
}

export function beginAtlasWheelZoom(map: AtlasMap, flat: boolean, reduced: boolean) {
  beginZoomInput(map, "wheel", flat || reduced);
}

/** Native pinch commits its first camera frame before zoomstart. Arm the transform on the second contact. */
export function attachAtlasPinchZoom(map: AtlasMap, disabled: () => boolean, onPinch: () => void) {
  let pairDown = false;
  const start = (e: MapEventType["touchstart"]) => {
    if ((e.originalEvent?.touches?.length ?? 0) < 2 || pairDown) return;
    pairDown = true;
    beginZoomInput(map, "pinch", disabled());
  };
  const zoomStart = (e: MapEventType["zoomstart"]) => {
    if (!e.originalEvent || !("touches" in e.originalEvent) || e.originalEvent.touches.length < 2) return;
    beginZoomInput(map, "pinch", disabled());
    onPinch();
  };
  const cancel = () => {
    pairDown = false;
    if (control(map).movement?.kind === "pinch") release(map);
  };
  const end = (e: MapEventType["touchend"]) => {
    if (!pairDown || (e.originalEvent?.touches?.length ?? 0) >= 2) return;
    pairDown = false;
    // Inertia shares the pinch transform until moveend. A two-finger tap has no movement event.
    if (!map.touchZoomRotate?.isActive() && !map.isZooming?.()) cancel();
  };
  map.on("touchstart", start);
  map.on("zoomstart", zoomStart);
  map.on("touchend", end);
  map.on("touchcancel", cancel);
  return () => {
    cancel();
    map.off?.("touchstart", start);
    map.off?.("zoomstart", zoomStart);
    map.off?.("touchend", end);
    map.off?.("touchcancel", cancel);
  };
}

export function finishAtlasWheelZoom(map: AtlasMap) {
  const kind = control(map).movement?.kind;
  if (kind === "wheel" || kind === "pinch") release(map);
}

export function atlasZoomPitch(map: AtlasMap, zoom: number, flat: boolean) {
  if (flat) return 0;
  const { manual, skyline } = control(map);
  const normal = manual ?? pitchForAtlasZoom(zoom);
  if (!skyline) return normal;
  // Restore the overhead overview when backing out and lift the eye when zooming in past street scale.
  const distance = zoom - skyline.zoom;
  const blend = ease(clamp(distance < 0 ? 1 + distance / 5 : 1 - distance / 2, 0, 1));
  return normal + (skyline.pitch - normal) * blend;
}

export function isAtlasSkyline(map: AtlasMap) {
  return Boolean(control(map).skyline);
}

function clearSkyline(map: AtlasMap) {
  const state = control(map), previous = state.skyline;
  state.skyline = undefined;
  previous?.onExit?.();
}

export function leaveAtlasSkyline(map: AtlasMap) {
  if (!isAtlasSkyline(map)) return;
  clearSkyline(map);
  interruptAtlasFlight(map);
}

function skylineView(map: AtlasMap, center: Center, office?: OfficeVolume | null): SkylineView {
  const pitch = Math.min(78, map.getMaxPitch?.() ?? 78);
  const viewport = map.getContainer?.();
  const height = viewport?.clientHeight || 480, width = viewport?.clientWidth || 320;
  const rad = Math.PI / 180;
  const focalLength = height / (2 * Math.tan((map.getVerticalFieldOfView?.() || 36.87) * rad / 2));
  const frame = office && officeFrame(office);
  const nearby = frame && angularDistance(center, [frame.longitude, frame.latitude]) * 6371008.8 <= 700 ? frame : null;
  const metresPerWorld = 40075016.69 * Math.cos(clamp(center[1], -85, 85) * rad);
  const deltaLng = nearby ? nearby.longitude - center[0] : 0;
  const east = (deltaLng - 360 * Math.round(deltaLng / 360)) * metresPerWorld / 360;
  const north = nearby ? (nearby.latitude - center[1]) * 40075016.69 / 360 : 0;
  const heading = map.getBearing() * rad;
  const across = east * Math.cos(heading) - north * Math.sin(heading);
  const ahead = east * Math.sin(heading) + north * Math.cos(heading);
  // Reserve enough sky for a 120 m roof even where only the map center is known.
  const roof = Math.max(120, nearby?.height ?? 0), radius = (nearby?.diameter ?? 0) / 2;
  const sinPitch = Math.sin(pitch * rad), cosPitch = Math.cos(pitch * rad);
  const baseY = ahead * cosPitch;
  const vertical = Math.max(Math.abs(baseY), Math.abs(baseY + roof * sinPitch)) + radius * cosPitch;
  const horizontal = Math.abs(across) + radius;
  // Account for the nearest face's perspective magnification at the current
  // bearing. Framing changes only zoom, so looking away never translates the user.
  const extent = Math.max(vertical / (height * 0.32), horizontal / (width * 0.34));
  const distance = radius - ahead * sinPitch + roof * cosPitch + focalLength * extent;
  const zoom = Math.log2(metresPerWorld * focalLength / (512 * Math.max(1, distance)));
  const minZoom = Math.max(MIN_OFFICE_FRAME_ZOOM, map.getMinZoom?.() ?? 0);
  return { pitch, zoom: Math.min(map.getMaxZoom?.() ?? 22, Math.max(minZoom, Math.min(15.9, zoom))) };
}

/** Change only scale and inclination. Keeping center and bearing fixed avoids orbiting through neighboring buildings. */
export function toggleAtlasSkyline(map: AtlasMap, flat: boolean, reduced: boolean, office?: OfficeVolume | null, onExit?: () => void) {
  if (flat) return;
  release(map);
  map.stop();
  const state = control(map), startingZoom = map.getZoom(), startingPitch = map.getPitch();
  const { lng, lat } = map.getCenter();
  const target = state.skyline ? { zoom: startingZoom, pitch: 0 } : skylineView(map, [lng, lat], office);
  state.manual = undefined;
  if (state.skyline) clearSkyline(map);
  else state.skyline = { ...target, onExit };
  const zoomDelta = target.zoom - startingZoom;
  const duration = reduced ? 0 : Math.min(3200, 400 + 150 * Math.abs(zoomDelta) + 3 * Math.abs(target.pitch - startingPitch));
  if (duration) {
    const skyline = state.skyline;
    // At close range back away before tilting. From a wider view, reveal the horizon as the city comes into view.
    const fromWide = zoomDelta > 0;
    const turnAt = Math.max(startingZoom, target.zoom - 3);
    const pitchAt = skyline && Math.abs(zoomDelta) > 0.5 ? (zoom: number) => {
      const t = clamp((zoom - startingZoom) / zoomDelta, 0, 1);
      if (!fromWide) return startingPitch + (target.pitch - startingPitch) * t ** 2;
      const normal = pitchForAtlasZoom(zoom) + (startingPitch - pitchForAtlasZoom(startingZoom)) * (1 - t);
      return normal + (target.pitch - normal) * ease(clamp((zoom - turnAt) / (target.zoom - turnAt), 0, 1));
    } : undefined;
    followFlight(map, [lng, lat], zoomDelta, pitchAt);
  }
  map.easeTo({ zoom: target.zoom, pitch: target.pitch, ...cameraTiming(map, duration, Math.abs(zoomDelta)), essential: false });
}

export function moveAtlasCamera(map: AtlasMap, target: FlightTarget, flat: boolean, reduced: boolean) {
  release(map);
  map.stop();
  clearSkyline(map);
  const center = map.getCenter(), from: Center = [center.lng, center.lat];
  const z0 = map.getZoom(), z1 = target.zoom, p0 = map.getPitch();
  // A fully framed view (the landmark picker or its return pose) carries
  // its own bearing and pitch. Ordinary job jumps keep the manual tilt.
  const manual = target.bearing === undefined ? control(map).manual : undefined;
  const pitch = flat ? 0 : manual ?? target.pitch ?? pitchForAtlasZoom(z1);
  const angle = angularDistance(from, target.center);
  // flyTo also pulls back on long lateral moves between two nearby zoom levels.
  const route = Math.min(z0, z1, Math.log2(2 * Math.PI / Math.max(angle, 1e-9)));
  const arc = Math.min(z0, z1) - route;
  const duration = reduced ? 0 : Math.min(3400, atlasFlightDuration(z0, z1, from, target.center) + Math.round(arc * 145));
  if (duration) {
    let pitchAt: ((z: number, native: number) => number) | undefined;
    if (!flat && manual === undefined && arc > 2) {
      pitchAt = (z, native) => native * ease(clamp((z - route) / arc, 0, 1));
    } else if (!flat && manual === undefined && Math.abs(z1 - z0) > 1) {
      // Match the starting and ending tilt exactly, even when the initial view was restored.
      const startOffset = p0 - pitchForAtlasZoom(z0), endOffset = pitch - pitchForAtlasZoom(z1);
      pitchAt = z => {
        const t = clamp((z - z0) / (z1 - z0), 0, 1);
        return clamp(pitchForAtlasZoom(z) + startOffset * (1 - t) + endOffset * t, 0, Math.max(58, p0, pitch));
      };
    }
    followFlight(map, target.center, z1 - z0, pitchAt, route);
  }
  const options = { center: target.center, zoom: z1, pitch, bearing: flat ? 0 : target.bearing ?? map.getBearing(),
    ...cameraTiming(map, duration, z0 + z1 - 2 * route), essential: false, ...(target.offset ? { offset: target.offset } : {}) };
  if (angle < 0.00015) map.easeTo(options);
  else map.flyTo({ ...options, curve: 1.35 });
}
