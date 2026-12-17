import type { Map as MapLibreMap } from "maplibre-gl";

/** Sample the current camera once per interval during a gesture and flush the
 * exact final view. Never replay queued coordinates after a reversal. */
export function watchCamera(map: MapLibreMap, refresh: () => void, interval: number, enabled = () => true) {
  let frame: number | undefined;
  let tail: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (tail !== undefined) clearTimeout(tail);
    frame = tail = undefined;
  };
  const sample = () => {
    if (frame !== undefined || tail !== undefined) return;
    const remaining = interval - (performance.now() - last);
    if (remaining > 0) {
      tail = setTimeout(() => { tail = undefined; sample(); }, remaining);
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = undefined;
      last = performance.now();
      refresh();
    });
  };
  map.on("move", () => { if (enabled()) sample(); });
  const finish = () => {
    cancel();
    refresh();
  };
  // jumpTo emits a complete move/moveend cycle for every slider frame.
  // Keep its trailing sample, even when the stream stops between frames.
  map.on("moveend", event => {
    if ((event as { atlasScrub?: boolean }).atlasScrub) sample();
    else finish();
  });
  map.on("resize", finish);
  map.on("remove", cancel);
}
