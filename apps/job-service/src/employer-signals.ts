import { randomUUID } from "node:crypto";
import { ToolError } from "@better-me/opportunities";
import { employerSignalProvider, SourceTransportError } from "@better-me/source-adapters";

/** One opaque revision per application and installed target. Display names can be identical across hosts. */
export function createEmployerSignalBinding(options: Parameters<typeof employerSignalProvider>[0]) {
  const snapshot = () => {
    const { careerWebSearchProvider, employerSignals } = options;
    const target = { careerWebSearchProvider, employerSignals };
    return { target, provider: employerSignalProvider(target), id: careerWebSearchProvider?.metadata?.providerId,
      search: careerWebSearchProvider?.search };
  };
  let active = snapshot(), revision = randomUUID();
  return () => {
    const next = snapshot();
    if (active.target.careerWebSearchProvider !== next.target.careerWebSearchProvider
      || active.target.employerSignals !== next.target.employerSignals
      || active.provider !== next.provider || active.id !== next.id || active.search !== next.search) {
      active = next;
      revision = randomUUID();
    }
    return { capability: { provider: active.provider, revision }, target: active.target };
  };
}

/** One host-controlled search provider per application. Store only timing and fixed error codes. */
export function createEmployerSignalGate(clock: () => number = Date.now) {
  let pending = false;
  let starts: number[] = [];
  let suspended: { until: number; code: "rate-limited" | "needs-auth" | "needs-human-verification" } | undefined;
  return async <T>(read: () => Promise<T>): Promise<T> => {
    const now = clock();
    if (suspended && suspended.until > now) throw new ToolError(suspended.code);
    starts = starts.filter(start => now - start < 60_000);
    if (pending || starts.length >= 6) throw new ToolError("rate-limited");
    starts.push(now);
    pending = true;
    try { return await read(); }
    catch (error) {
      const code = error instanceof SourceTransportError && [401, 403].includes(error.status ?? 0) ? "needs-auth"
        : error instanceof ToolError || error instanceof SourceTransportError ? error.code : undefined;
      if (code === "rate-limited" || code === "needs-auth" || code === "needs-human-verification") {
        const seconds = error instanceof SourceTransportError ? error.retryAfterSeconds : undefined;
        suspended = { until: clock() + Math.max(60, seconds ?? 0) * 1000, code };
        throw new ToolError(code);
      }
      throw error;
    } finally { pending = false; }
  };
}
