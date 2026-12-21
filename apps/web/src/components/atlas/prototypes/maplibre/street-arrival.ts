import type { Map as AtlasMap } from "maplibre-gl";
import type { OfficeVolume } from "./office-frame";

type Arrival = "ready" | "cancel" | "unavailable";

/** One handoff from the native camera to the road camera, owned by this
 * flight only. A later manual pan must never unexpectedly take the user
 * down to street level, even when the missing tiles finally arrive. */
export function followStreetArrival(map: AtlasMap, volume: OfficeVolume, zoom: number, hasModel: () => boolean,
  finish: (result: Arrival) => void) {
  const owner = new AbortController();
  const { signal } = owner;
  let check: ReturnType<typeof setTimeout> | undefined;
  let settled: number | undefined;
  const deadline = setTimeout(() => end("unavailable"), 15_000);
  const canvas = map.getCanvas();
  const controls = canvas.closest?.(".atlas-map-viewport") ?? canvas;
  function dispose() {
    if (signal.aborted) return;
    owner.abort();
    clearTimeout(deadline);
    clearTimeout(check);
    map.off("render", update);
    map.off("movestart", cancel);
  }
  function end(result: Arrival) {
    if (signal.aborted) return;
    dispose();
    finish(result);
  }
  function cancel() { end("cancel"); }
  // A direct descent is an explicit action, not a claim on the next
  // interaction elsewhere in the workspace. The gallery initially returns
  // focus to a control inside this panel.
  function interrupted() {
    const doc = canvas.ownerDocument;
    const focused = doc?.activeElement;
    return canvas.isConnected === false || !!canvas.closest?.("[hidden], [inert]") ||
      !!doc?.querySelector("dialog[open]") ||
      !!(focused && focused !== doc.body && !controls.contains(focused));
  }
  function update() {
    if (signal.aborted) return;
    if (interrupted()) { cancel(); return; }
    if (map.isMoving()) return;
    if (Math.abs(map.getZoom() - zoom) > .08 || !map.getBounds().contains([volume.longitude, volume.latitude])) {
      cancel();
      return;
    }
    if (!hasModel()) return;
    // The landmark can be ready one or two frames before the road tiles.
    // Give the remaining requests a bounded chance to complete. The street
    // builder still verifies the actual mesh, road and coverage.
    settled ??= performance.now();
    if (map.isSourceLoaded("basemap:openmaptiles") || performance.now() - settled >= 800) end("ready");
    else check ??= setTimeout(() => { check = undefined; update(); }, 810);
  }
  function escape(event: KeyboardEvent) {
    if (interrupted()) { cancel(); return; }
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }
  const input = { signal, passive: true, capture: true };
  for (const name of ["pointerdown", "wheel", "touchstart"]) {
    (canvas.ownerDocument ?? controls).addEventListener(name, cancel, input);
  }
  controls.addEventListener("keydown", cancel, input);
  canvas.ownerDocument?.addEventListener("focusin", event => {
    if (event.target instanceof Node && !controls.contains(event.target)) cancel();
  }, input);
  window.addEventListener("keydown", escape, { capture: true, signal });
  map.on("movestart", cancel);
  map.on("render", update);
  // Let React finish committing the gallery and its focus restoration first.
  queueMicrotask(update);
  return dispose;
}
