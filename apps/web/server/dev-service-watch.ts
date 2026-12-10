/** Serial health polling for services attached to Vite; closing cancels future checks. */
export function watchDevService(
  broker: { ensure: () => Promise<unknown>; probeOrigin?: (origin: string) => Promise<boolean>; close: () => Promise<void> },
  origins: readonly string[],
  intervalMs: number,
  onError: (error: unknown) => void,
): { close: () => Promise<void> } {
  let closing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let priorError = "";
  let ready = false;
  let originIndex = 0;
  const check = async () => {
    try {
      // A startup or recovery validates every origin. Steady-state liveness needs one request per tick.
      const origin = origins[originIndex];
      if (!ready || !origin || !broker.probeOrigin || !(await broker.probeOrigin(origin))) {
        if (closing) return;
        await broker.ensure();
      } else {
        originIndex = (originIndex + 1) % origins.length;
      }
      ready = true;
      priorError = "";
    } catch (error) {
      ready = false;
      const key = error instanceof Error ? error.message : String(error);
      if (!closing && key !== priorError) onError(error);
      priorError = key;
    } finally {
      if (!closing) {
        timer = setTimeout(() => { void check(); }, intervalMs);
        timer.unref?.();
      }
    }
  };
  void check();
  return { close: async () => {
    closing = true;
    if (timer) clearTimeout(timer);
    await broker.close();
  } };
}
