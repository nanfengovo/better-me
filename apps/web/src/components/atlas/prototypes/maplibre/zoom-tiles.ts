// MapLibre checks whether a vector tile is still needed after its async
// request transform. Let tiles crossed during a fling expire before dispatch.
// One deadline per map keeps a long gesture from starving visible parents.
const QUIET_MS = 85;
const MAX_WAIT_MS = 260;
const STREET_TILE = /^https:\/\/tiles\.openfreemap\.org\/planet\/[^?#]+\.pbf(?:[?#]|$)/;

export function createZoomTileGate(signal: AbortSignal) {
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
    const remaining = Math.min(started + MAX_WAIT_MS, lastZoom + QUIET_MS) - now;
    if (remaining <= 0 || signal.aborted) flush();
    else timer = setTimeout(check, Math.ceil(remaining));
  };
  signal.addEventListener("abort", flush, { once: true });
  return {
    noteZoom() { lastZoom = performance.now(); },
    transform(url: string, resourceType?: string) {
      if (resourceType !== "Tile" || signal.aborted || !STREET_TILE.test(url)) return;
      const now = performance.now();
      if (now - lastZoom >= QUIET_MS) return;
      if (!waiting) {
        started = now;
        waiting = new Promise<void>(resolve => { release = resolve; });
        timer = setTimeout(check, Math.ceil(lastZoom + QUIET_MS - now));
      }
      return waiting.then(() => ({ url }));
    },
  };
}
