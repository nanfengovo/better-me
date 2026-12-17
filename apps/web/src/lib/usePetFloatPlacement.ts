import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { identityGenerationSnapshot, subscribeIdentityChange } from "./identity";
import { privateKey } from "./private-storage";
import {
  clampPetZoom, petPanelOffset, PET_FLOAT_DEFAULT, placePet, projectPet, readPetPlacement, scalePet,
  type PetPlacement, type Point, type Viewport,
} from "./pet-float-layout";

export { PET_FLOAT_MIN_ZOOM, PET_FLOAT_MAX_ZOOM } from "./pet-float-layout";
const preference = "betterme.pet.placement.v1";
const step = 1.15;

function view(win: Window, telemetry: boolean, workspace?: HTMLElement | null): Viewport {
  const visual = win.visualViewport;
  const left = visual?.offsetLeft ?? 0;
  const width = visual?.width || win.innerWidth;
  const height = visual?.height || win.innerHeight;
  const workspaceRight = workspace && width > 940 && height > 500 ? workspace.getBoundingClientRect().right : 0;
  return { left, top: visual?.offsetTop ?? 0, width: workspaceRight > left ? Math.min(width, workspaceRight - left) : width, height, telemetry };
}

function attachFloat(dock: HTMLElement, button: HTMLButtonElement, key: string, telemetry: boolean, sidebarOpen: boolean, reportZoom: (value: number) => void) {
  const win = dock.ownerDocument.defaultView!;
  const workspace = sidebarOpen ? dock.closest(".agent-layout")?.querySelector<HTMLElement>(".agent-layout-app") : null;
  let viewport = view(win, telemetry, workspace);
  let pose: PetPlacement = { ...PET_FLOAT_DEFAULT };
  try { pose = readPetPlacement(win.localStorage.getItem(key)); } catch { /* Storage is optional. */ }
  let panelSize = { width: 0, height: 0 };
  let frame = 0;
  let suppressClick = false;
  const pointers = new Map<number, Point>();
  let origin = { x: 0, y: 0 };
  let startingPose = pose;
  let initialSpan = 0;
  let tilt = 0, sampledX = 0, sampledAt = 0;
  const systemMotion = win.matchMedia?.("(prefers-reduced-motion: reduce)");
  const reducesMotion = () => dock.dataset.petMotion === "off" || dock.ownerDocument.documentElement.dataset.reducedMotion === "true" || systemMotion?.matches;
  let zoomMotion: { from: number; to: number; start: number; anchor: Point } | undefined;

  function persist() {
    try { win.localStorage.setItem(key, JSON.stringify(pose)); } catch { /* Keep in-memory placement. */ }
  }

  function commit() {
    persist();
    reportZoom(pose.zoom);
  }

  function paint(now = win.performance.now()) {
    const rect = projectPet(pose, viewport);
    const panel = petPanelOffset(rect, panelSize, viewport);
    // Dense workspaces may dock the default pose. A user-placed character always keeps its own coordinates.
    const defaultPosition = pose.x === PET_FLOAT_DEFAULT.x && pose.y === PET_FLOAT_DEFAULT.y && pose.zoom === PET_FLOAT_DEFAULT.zoom;
    if (defaultPosition !== dock.hasAttribute("data-pet-home")) dock.toggleAttribute("data-pet-home", defaultPosition);
    const properties = {
      "--pet-float-x": rect.x, "--pet-float-y": rect.y, "--pet-float-width": rect.width, "--pet-float-height": rect.height,
      "--pet-panel-x": panel.x, "--pet-panel-y": panel.y,
    };
    for (const [name, value] of Object.entries(properties)) {
      const px = value.toFixed(2) + "px";
      if (dock.style.getPropertyValue(name) !== px) dock.style.setProperty(name, px);
    }
    const side = rect.x + rect.width / 2 < viewport.left + viewport.width / 2 ? "left" : "right";
    if (dock.dataset.petFloatSide !== side) dock.dataset.petFloatSide = side;
    const falloff = Math.max(0, 1 - Math.max(0, now - sampledAt) / 160);
    const angle = tilt && !reducesMotion() ? tilt * falloff : 0;
    const rotation = angle.toFixed(2) + "deg";
    if (dock.style.getPropertyValue("--pet-drag-tilt") !== rotation) dock.style.setProperty("--pet-drag-tilt", rotation);
    if (angle && falloff > 0) queue();
  }

  function advanceZoom(now: number) {
    if (zoomMotion) {
      const { from, to, start, anchor } = zoomMotion;
      const progress = Math.min(1, Math.max(0, (now - start) / 160));
      pose = scalePet(pose, viewport, from + (to - from) * (1 - (1 - progress) ** 3), anchor);
      if (progress === 1) {
        zoomMotion = undefined;
        commit();
      }
    }
  }

  function update(now: number) {
    frame = 0;
    advanceZoom(now);
    if (zoomMotion) queue();
    paint(now);
  }

  function queue() { if (!frame) frame = win.requestAnimationFrame(update); }

  function saveInterruptedZoom() {
    if (!zoomMotion) return;
    zoomMotion = undefined;
    commit();
  }

  function resizeBy(factor: number, anchor?: Point, animate = true) {
    if (pointers.size || !Number.isFinite(factor) || factor <= 0) return;
    // Trackpads can send a new delta just before every animation frame. Keep
    // the distance already travelled before retargeting the in-flight tween.
    const now = win.performance.now();
    advanceZoom(now);
    const rect = projectPet(pose, viewport);
    const pivot = anchor ?? { x: rect.x + rect.width / 2, y: rect.y + rect.height };
    const to = clampPetZoom((zoomMotion?.to ?? pose.zoom) * factor);
    if (!animate || reducesMotion()) {
      zoomMotion = undefined;
      pose = scalePet(pose, viewport, to, pivot);
      commit();
    } else zoomMotion = { from: pose.zoom, to, start: now, anchor: pivot };
    queue();
  }

  function pointerFrame() {
    const [a, b] = [...pointers.values()];
    return !b ? { point: a!, span: 0 } : {
      point: { x: (a!.x + b.x) / 2, y: (a!.y + b.y) / 2 }, span: Math.hypot(a!.x - b.x, a!.y - b.y),
    };
  }

  function rebase() {
    const { point, span } = pointerFrame();
    origin = point;
    initialSpan = span;
    startingPose = pose;
    if (dock.hasAttribute("data-pet-home") && dock.closest('[data-desktop-page="atlas"]')) {
      // Start a drag at the visible launcher, even if the default is docked in the toolbar.
      const visible = dock.getBoundingClientRect();
      const full = projectPet(pose, viewport);
      if (visible.width && visible.width < full.width / 2) {
        startingPose = placePet(pose, viewport, { x: point.x - full.width / 2, y: point.y - full.height / 4 });
      }
    }
    tilt = 0;
    sampledX = point.x;
    sampledAt = win.performance.now();
    queue();
  }

  function down(event: PointerEvent) {
    if (event.button !== 0 || pointers.size >= 2 || (pointers.size && event.pointerType !== "touch")) return;
    saveInterruptedZoom();
    if (!pointers.size) suppressClick = false;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    button.setPointerCapture?.(event.pointerId);
    if (pointers.size === 2) {
      suppressClick = true;
      dock.dataset.petDragging = "";
    }
    rebase();
  }

  function move(event: PointerEvent) {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const { point, span } = pointerFrame();
    const dx = point.x - origin.x, dy = point.y - origin.y;
    if (!suppressClick && Math.hypot(dx, dy) < 5) return;
    const scaled = initialSpan > 0 ? scalePet(startingPose, viewport, startingPose.zoom * span / initialSpan, origin) : startingPose;
    const rect = projectPet(scaled, viewport);
    pose = placePet(scaled, viewport, { x: rect.x + dx, y: rect.y + dy });
    if (pointers.size === 1 && !reducesMotion()) {
      const now = win.performance.now();
      const elapsed = Math.max(4, now - sampledAt);
      const speed = (point.x - sampledX) / elapsed;
      const target = Math.min(2.5, Math.max(-2.5, speed * 2));
      const mix = 1 - Math.exp(-elapsed / 36);
      tilt += (target - tilt) * mix;
      sampledX = point.x;
      sampledAt = now;
    }
    suppressClick = true;
    dock.dataset.petDragging = "";
    queue();
  }

  function finish(event: PointerEvent) {
    if (!pointers.has(event.pointerId)) return;
    if (event.type === "pointerup") move(event);
    pointers.delete(event.pointerId);
    if (button.hasPointerCapture?.(event.pointerId)) button.releasePointerCapture(event.pointerId);
    if (pointers.size) rebase();
    else {
      tilt = 0;
      queue();
      delete dock.dataset.petDragging;
      if (suppressClick) commit();
    }
  }

  function click(event: MouseEvent) {
    if (suppressClick && event.detail !== 0) {
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function wheel(event: WheelEvent) {
    if (pointers.size || !event.deltaY) return;
    event.preventDefault();
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1;
    const delta = Math.min(160, Math.max(-160, event.deltaY * units));
    resizeBy(Math.exp(-delta * (event.ctrlKey ? 0.008 : 0.002)), { x: event.clientX, y: event.clientY });
  }

  function reset() {
    if (pointers.size) return;
    zoomMotion = undefined;
    pose = { ...PET_FLOAT_DEFAULT };
    commit();
    queue();
  }

  function keydown(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey || pointers.size) return;
    const distance = event.shiftKey ? 32 : 10;
    const rect = projectPet(pose, viewport);
    const arrows: Record<string, Point> = {
      ArrowLeft: { x: -distance, y: 0 }, ArrowRight: { x: distance, y: 0 },
      ArrowUp: { x: 0, y: -distance }, ArrowDown: { x: 0, y: distance },
    };
    const offset = arrows[event.key];
    if (offset) {
      zoomMotion = undefined;
      pose = placePet(pose, viewport, { x: rect.x + offset.x, y: rect.y + offset.y });
      commit();
      queue();
    } else if (event.key === "+" || event.key === "=") resizeBy(step, undefined, false);
    else if (event.key === "-") resizeBy(1 / step, undefined, false);
    else if (event.key === "0") reset();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function resized() {
    saveInterruptedZoom();
    viewport = view(win, telemetry, workspace);
    if (pointers.size) rebase();
    queue();
  }

  function settle() {
    const changed = Boolean(zoomMotion) || (pointers.size > 0 && suppressClick);
    if (zoomMotion) pose = scalePet(pose, viewport, zoomMotion.to, zoomMotion.anchor);
    zoomMotion = undefined;
    const active = [...pointers.keys()];
    pointers.clear();
    tilt = 0;
    for (const id of active) if (button.hasPointerCapture?.(id)) button.releasePointerCapture(id);
    delete dock.dataset.petDragging;
    if (changed) persist();
  }

  function blurred() {
    settle();
    reportZoom(pose.zoom);
    paint();
  }

  let observer: ResizeObserver | undefined;
  function observePanel(node: HTMLElement | null) {
    observer?.disconnect();
    const measure = () => {
      panelSize = { width: node?.offsetWidth ?? 0, height: node?.offsetHeight ?? 0 };
      paint();
    };
    measure();
    if (node && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(node);
    }
  }

  const events = new AbortController();
  const options = { signal: events.signal };
  button.addEventListener("pointerdown", down, options);
  button.addEventListener("pointermove", move, options);
  button.addEventListener("pointerup", finish, options);
  button.addEventListener("pointercancel", finish, options);
  button.addEventListener("lostpointercapture", finish, options);
  button.addEventListener("click", click, { ...options, capture: true });
  button.addEventListener("wheel", wheel, { ...options, passive: false });
  button.addEventListener("keydown", keydown, options);
  win.addEventListener("resize", resized, options);
  win.addEventListener("blur", blurred, options);
  win.addEventListener("pagehide", blurred, options);
  win.visualViewport?.addEventListener("resize", resized, options);
  win.visualViewport?.addEventListener("scroll", resized, options);
  const workspaceObserver = workspace && typeof ResizeObserver !== "undefined" ? new ResizeObserver(resized) : undefined;
  if (workspace && workspaceObserver) workspaceObserver.observe(workspace);
  reportZoom(pose.zoom);
  paint();

  return {
    resizeBy, reset, observePanel,
    dispose() {
      events.abort();
      observer?.disconnect();
      workspaceObserver?.disconnect();
      if (frame) win.cancelAnimationFrame(frame);
      settle();
      delete dock.dataset.petFloatSide;
      dock.removeAttribute("data-pet-home");
      for (const key of ["x", "y", "width", "height"]) dock.style.removeProperty("--pet-float-" + key);
      for (const key of ["x", "y"]) dock.style.removeProperty("--pet-panel-" + key);
      dock.style.removeProperty("--pet-drag-tilt");
    },
  };
}

export function usePetFloatPlacement(dock: RefObject<HTMLElement | null>, enabled: boolean, telemetry = false, sidebarOpen = false) {
  const scope = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const control = useRef<ReturnType<typeof attachFloat> | undefined>(undefined);
  const panel = useRef<HTMLElement | null>(null);
  const [zoom, setZoom] = useState(1);
  useLayoutEffect(() => {
    const element = dock.current;
    const button = element?.querySelector<HTMLButtonElement>(".agent-sidebar-launcher");
    if (!enabled || !element || !button) return;
    const current = attachFloat(element, button, privateKey(preference), telemetry, sidebarOpen, setZoom);
    control.current = current;
    if (panel.current) current.observePanel(panel.current);
    return () => { control.current = undefined; current.dispose(); };
  }, [dock, enabled, scope, telemetry, sidebarOpen]);

  const panelRef = useCallback((element: HTMLElement | null) => {
    panel.current = element;
    control.current?.observePanel(element);
  }, []);
  return {
    zoom, panelRef,
    zoomBy: (factor: number) => control.current?.resizeBy(factor),
    reset: () => control.current?.reset(),
  };
}
