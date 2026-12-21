export const ease = (t: number) => t * t * (3 - 2 * t);

/** MapLibre advances its native path by wall time. A long GPU upload or a
 * shader link can otherwise consume the entire city in one missed frame.
 * Budget a bounded amount of stalled time without scheduling another path.
 * At normal frame rates the camera reaches its endpoint at the nominal time.
 * The native deadline still completes the route after a suspended tab. */
export function flightTiming(duration: number, zoomSpan: number, finish: () => void, pace?: () => number) {
  if (!duration || zoomSpan < 5) return { duration, easing: ease };
  const reserve = Math.min(2500, duration);
  const deadline = duration + reserve;
  let last = 0, shown = 0, rate = 1, complete = false;
  const easing = (t: number) => {
    if (complete || t >= 1) return 1;
    const now = Math.max(last, t * deadline);
    const step = Math.min(64, now - last);
    if (pace) {
      // Share the existing time budget with stall recovery. Ease back to
      // cruise speed as data arrives or as the remaining budget runs out.
      const remaining = reserve - (last - shown);
      const weight = ease(Math.min(1, Math.max(0, remaining / 500)));
      const desired = 1 - weight * (1 - pace());
      rate = Math.min(desired, rate + step / 180);
    }
    // A network wait followed by a shader stall can exhaust the spare
    // time. Spread the remaining distance across all remaining frames
    // instead of jumping to the wall clock on the first frame back.
    const behind = last - shown > reserve;
    const speed = behind ? (duration - shown) / (deadline - now + step) : rate;
    shown += step * speed;
    last = now;
    if (shown < duration - 1e-6) return ease(shown / duration);
    complete = true;
    // First let MapLibre apply k=1 and publish the actual destination.
    queueMicrotask(finish);
    return 1;
  };
  return { duration: deadline, easing };
}
