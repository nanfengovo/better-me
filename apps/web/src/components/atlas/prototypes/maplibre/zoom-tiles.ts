// MapLibre checks whether a vector tile is still needed after its async
// request transform. Let tiles crossed during a fling expire before dispatch.
// One deadline per map keeps a long gesture from starving visible parents.
const QUIET_MS = 85;
const MAX_WAIT_MS = 260;
const MAX_FLIGHT_WAIT_MS = 3600;
const STREET_TILE = /^https:\/\/tiles\.openfreemap\.org\/planet\/[^?#]+\.pbf(?:[?#]|$)/;

export function createZoomTileGate(signal: AbortSignal, inFlight: () => boolean = () => false) {
  let lastZoom = -Infinity;
  let started = 0;
  let waiting: Promise<void> | undefined;
  let release: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    release?.();
    release = waiting = undefined;
  };
  const check = () => {
    const now = performance.now();
    // Programmatic flights are bounded. Allow their obsolete requests to expire
    // before dispatch, while a long wheel/pinch gesture still streams parents.
    const remaining = inFlight()
      ? Math.min(100, started + MAX_FLIGHT_WAIT_MS - now)
      : Math.min(started + MAX_WAIT_MS, lastZoom + QUIET_MS) - now;
    if (remaining <= 0 || signal.aborted) flush();
    else timer = setTimeout(check, Math.ceil(remaining));
  };
  signal.addEventListener("abort", flush, { once: true });
  return {
    noteZoom(zoom?: number) {
      // At street scale the children share native z14 parents. The district
      // cache already merges their requests. Waiting here leaves the newly
      // exposed edges blank on a fast zoom out, even on a cache hit.
      if (zoom !== undefined && zoom >= 14 && !inFlight()) {
        lastZoom = -Infinity;
        if (waiting) flush();
        return;
      }
      lastZoom = performance.now();
    },
    transform(url: string, resourceType?: string) {
      if (resourceType !== "Tile" || signal.aborted || !STREET_TILE.test(url)) return;
      const now = performance.now();
      if (now - lastZoom >= QUIET_MS && !inFlight()) return;
      if (!waiting) {
        started = now;
        waiting = new Promise<void>(resolve => { release = resolve; });
        timer = setTimeout(check, inFlight() ? 100 : Math.ceil(lastZoom + QUIET_MS - now));
      }
      return waiting.then(() => ({ url }));
    },
  };
}
