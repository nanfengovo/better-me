import type { Map as MapLibreMap } from "maplibre-gl";
import { buildingHeightScale, type BuildingLayerVisualMode } from "./mercator-camera-math";
import { descend, mapPose, streetCanvasSize, streetHandoff, streetPose, type StreetPose } from "./street-lens";
import { streetStandAt } from "./street-track";
import { createStreetRenderer } from "./street-renderer";
import type { StreetScene } from "./street-scene";

const limit = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
export type StreetPhase = "loading" | "enter" | "look" | "leave" | "error";

export async function streetFlight(map: MapLibreMap, canvas: HTMLCanvasElement, scene: StreetScene, initialMode: BuildingLayerVisualMode,
  phase: (value: StreetPhase) => void, close: () => void, fail: (message: string) => void, maxDpr: number,
  onTravel: (metres: number, distance: number) => void, signal: AbortSignal) {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  let progress = reduced ? 1 : 0, motion = 1, mode = initialMode;
  let frame = 0, last = 0, disposed = false, looking = false;
  let offsetX = 0, offsetY = 0, zoom = 1, aspect = 1;
  let distance = Math.round(scene.stand.distance);
  let position = 0, destination = 0, previous = 0, started = 0, duration = 0;
  let center: { x: number; y: number; zoom: number; at: number } | undefined;
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const { track } = scene.stand;
  const startScale = buildingHeightScale(map.getZoom());
  const events = new AbortController();
  const pointers = new Map<number, [number, number]>();
  const options = { signal: events.signal };
  let start: StreetPose, aim: StreetPose;
  let ready = false;
  const render = await createStreetRenderer(map, canvas, scene, redraw, maxDpr <= 1, signal);
  if (signal.aborted) { render.dispose(); signal.throwIfAborted(); }
  ready = true;

  function resize() {
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    const { width, height } = streetCanvasSize(w, h, window.devicePixelRatio || 1, maxDpr);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const center = map.getCenter();
    start = mapPose(scene.target, { longitude: center.lng, latitude: center.lat }, h,
      map.getZoom(), map.getPitch(), map.getBearing(), map.getVerticalFieldOfView());
    aspect = w / h;
    aim = streetPose(scene.target, streetStandAt(scene.target, scene.stand, position), aspect);
    redraw();
  }

  function paint(now: number) {
    frame = 0;
    if (disposed) return;
    if (motion) {
      const dt = last ? Math.min(120, now - last) : 0;
      last = now;
      progress = limit(progress + dt * motion / (motion > 0 ? 3250 : 2150), 0, 1);
      if (motion < 0 && progress === 0) { close(); return; }
    }
    if (looking && position !== destination) {
      const t = duration ? limit((now - started) / duration, 0, 1) : 1;
      position = t >= 1 ? destination : previous + (destination - previous) * smooth(t);
      const stand = streetStandAt(scene.target, scene.stand, position);
      aim = streetPose(scene.target, stand, aspect);
      if (Math.round(stand.distance) !== distance) {
        distance = Math.round(stand.distance);
        onTravel(destination, distance);
      }
    }
    if (looking && center) {
      const weight = reduced ? 0 : 1 - smooth(limit((now - center.at) / 460, 0, 1));
      offsetX = center.x * weight;
      offsetY = center.y * weight;
      zoom = 1 + (center.zoom - 1) * weight;
      if (!weight) center = undefined;
    }
    const { travel, opacity } = streetHandoff(progress);
    const pose = { ...descend(start, aim, scene.highest, travel, scene.target.height) };
    const weight = limit((travel - .73) / .27, 0, 1);
    pose.bearing += offsetX * weight;
    pose.pitch = limit(pose.pitch + offsetY * weight, 0, 157);
    pose.fov = limit(pose.fov * (1 + (zoom - 1) * weight), 18, Math.max(82, aim.fov));
    const reveal = limit(travel * 4, 0, 1);
    try { render.draw(pose, mode, startScale + (1 - startScale) * reveal); }
    catch { fail("图形资源暂不可用，返回地图后可重试"); return; }
    canvas.style.opacity = String(opacity);
    if (motion === 1 && progress >= 1) {
      motion = 0;
      looking = true;
      phase("look");
    }
    if (motion || (looking && (position !== destination || center))) redraw();
  }

  function redraw() {
    if (ready && !disposed && !frame) frame = requestAnimationFrame(paint);
  }
  function look(x: number, y: number, scale = 1) {
    if (!looking) return;
    center = undefined;
    offsetX = (offsetX + x + 540) % 360 - 180;
    offsetY = limit(aim.pitch + offsetY + y, 48, 154) - aim.pitch;
    zoom = limit(zoom * scale, 18 / aim.fov, Math.max(1, 82 / aim.fov));
    redraw();
  }
  function moveTo(metres: number, scrub = false) {
    if (!looking || !track || !Number.isFinite(metres)) return;
    const target = limit(Math.round(metres * 2) / 2, track.min, track.max);
    if (target === destination && (!scrub || position === target)) return;
    previous = position;
    destination = target;
    duration = reduced || scrub ? 0 : Math.min(2400, 270 + 95 * Math.abs(destination - previous));
    started = performance.now();
    onTravel(destination, distance);
    redraw();
  }
  function stepBy(direction: number) { moveTo(destination + direction * 6); }
  function reset() {
    if (!looking) return;
    center = { x: offsetX, y: offsetY, zoom, at: performance.now() };
    moveTo(0);
    redraw();
  }
  function leave() {
    if (motion < 0 || reduced || progress < .1) { close(); return; }
    looking = false;
    last = 0;
    phase("leave");
    motion = -1;
    redraw();
  }
  const separation = () => {
    const [a, b] = pointers.values();
    return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0;
  };
  canvas.addEventListener("pointerdown", event => {
    if (!looking || pointers.size >= 2) return;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
  }, options);
  canvas.addEventListener("pointermove", event => {
    const prev = pointers.get(event.pointerId);
    if (!prev) return;
    const span = separation();
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    if (pointers.size === 2) {
      const distance = separation();
      if (span && distance) look(0, 0, span / distance);
      return;
    }
    const step = (aim.fov * zoom) / Math.max(200, canvas.clientHeight);
    look((prev[0] - event.clientX) * step, (event.clientY - prev[1]) * step);
  }, options);
  const lift = (e: PointerEvent) => { pointers.delete(e.pointerId); };
  canvas.addEventListener("pointerup", lift, options);
  canvas.addEventListener("pointercancel", lift, options);
  canvas.addEventListener("lostpointercapture", lift, options);
  canvas.addEventListener("contextmenu", event => event.preventDefault(), options);
  canvas.addEventListener("wheel", event => {
    event.preventDefault();
    event.stopPropagation();
    const pixels = event.deltaY * (event.deltaMode ? 16 : 1);
    look(0, 0, Math.exp(limit(pixels * .0018, -.4, .4)));
  }, { ...options, passive: false });
  canvas.addEventListener("keydown", e => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.shiftKey ? 18 : 6;
    switch (e.key) {
      case "a": case "A": if (!track) return; stepBy(-1); break;
      case "d": case "D": if (!track) return; stepBy(1); break;
      case "ArrowLeft": look(-step, 0); break;
      case "ArrowRight": look(step, 0); break;
      case "ArrowUp": look(0, step); break;
      case "ArrowDown": look(0, -step); break;
      case "+": case "=": look(0, 0, .84); break;
      case "-": look(0, 0, 1.18); break;
      case "0": case "Home": reset(); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  }, options);
  canvas.addEventListener("webglcontextlost", () => {
    if (!disposed) fail("图形资源已释放，返回地图后可重试");
  }, options);
  const size = new ResizeObserver(resize);
  size.observe(canvas);
  resize();
  phase("enter");
  return {
    leave, reset, look, moveTo, stepBy,
    setMode(next: BuildingLayerVisualMode) { mode = next; redraw(); },
    dispose() {
      disposed = true;
      events.abort();
      size.disconnect();
      cancelAnimationFrame(frame);
      render.dispose();
    },
  };
}
