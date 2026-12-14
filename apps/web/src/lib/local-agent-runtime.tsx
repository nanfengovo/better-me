import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import useSWR, { SWRConfig } from "swr";
import { listLocalAgentRuntimes, scanLocalAgentRuntimes, type LocalRuntimeInfo } from "../services/agent-client";

const EMPTY_RUNTIMES: LocalRuntimeInfo[] = [];

function useRuntimeState(enabled: boolean) {
  const { data, error, isLoading, mutate } = useSWR(enabled ? "betterme/local-agent-runtimes" : null, () => listLocalAgentRuntimes(), {
    refreshInterval: 30_000, shouldRetryOnError: false,
  });
  const [preferredId, setPreferredId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [scanFailed, setScanFailed] = useState(false);
  const runtimes = data ?? EMPTY_RUNTIMES;
  const selectedRuntime = preferredId === null
    ? runtimes.find(runtime => runtime.status === "available")
    : runtimes.find(runtime => runtime.id === preferredId);
  const selectedRuntimeId = preferredId ?? selectedRuntime?.id ?? "";
  const online = error || scanFailed ? false : data ? true : null;
  const ready = online === true && selectedRuntime?.status === "available";
  const setSelectedRuntimeId = useCallback((id: string) => {
    if (id === "" || runtimes.some(runtime => runtime.id === id && runtime.status === "available")) setPreferredId(id);
  }, [runtimes]);
  // A shared SWR request can outlive its observer. Only the latest refresh of
  // this mounted scope may update its local progress or failure state.
  const refreshGeneration = useRef(0);
  useEffect(() => () => { refreshGeneration.current++; }, [enabled]);
  const refresh = useCallback(async (forceScan = false) => {
    const generation = ++refreshGeneration.current;
    setRefreshing(true);
    try {
      if (forceScan) await mutate(scanLocalAgentRuntimes(), { revalidate: false });
      else await mutate();
      if (generation === refreshGeneration.current) setScanFailed(false);
    } catch {
      if (generation === refreshGeneration.current) setScanFailed(true);
    } finally {
      if (generation === refreshGeneration.current) setRefreshing(false);
    }
  }, [mutate]);
  return { runtimes, selectedRuntime, selectedRuntimeId, setSelectedRuntimeId, online, ready, loading: isLoading, refreshing, refresh };
}

const Context = createContext<ReturnType<typeof useRuntimeState> | null>(null);
function RuntimeScope({ children, deferInitialProbe = false }: { children: ReactNode; deferInitialProbe?: boolean }) {
  const [probeReady, setProbeReady] = useState(
    () => !deferInitialProbe || typeof window === "undefined" || typeof window.requestIdleCallback !== "function",
  );
  useEffect(() => {
    if (probeReady) return;
    const idleId = window.requestIdleCallback(() => setProbeReady(true), { timeout: 600 });
    return () => window.cancelIdleCallback(idleId);
  }, [probeReady]);
  const state = useRuntimeState(probeReady);
  return <Context.Provider value={state}>{children}</Context.Provider>;
}

export function LocalAgentRuntimeProvider({ children, deferInitialProbe = false }: { children: ReactNode; deferInitialProbe?: boolean }) {
  const [cache] = useState(() => new Map());
  return <SWRConfig value={{ provider: () => cache }}><RuntimeScope deferInitialProbe={deferInitialProbe}>{children}</RuntimeScope></SWRConfig>;
}

export function useLocalAgentRuntime() {
  const shared = useContext(Context);
  // Standalone surfaces retain their existing behavior; the app shares one scoped provider.
  const standalone = useRuntimeState(!shared);
  return shared ?? standalone;
}
