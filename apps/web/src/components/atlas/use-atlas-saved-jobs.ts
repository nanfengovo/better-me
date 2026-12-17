import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AtlasDataset, JobSearchItem } from "@better-me/opportunities";
import { captureIdentityLease, identityGenerationSnapshot, privateStorageEvent, subscribeIdentityChange } from "../../lib/identity";
import { OPPORTUNITY_STORAGE_KEY, peekOpportunityLibrary } from "../../lib/opportunities";
import { subscribeShellEvent } from "../../lib/shell-bus";
import { indexAtlasSavedJobs, setAtlasJobStarred } from "./atlas-saved-jobs";
import type { AtlasDataMode } from "./connection-session";

type Snapshot = Pick<ReturnType<typeof peekOpportunityLibrary>, "library" | "error"> & { generation: string; request: object };

/** Read on activation and on scoped changes only. Never read local storage per result row. */
export function useAtlasOpportunitySnapshot(enabled: boolean, reload = 0) {
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const request = useMemo(() => ({ enabled, generation, reload }), [enabled, generation, reload]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  useLayoutEffect(() => {
    const lease = captureIdentityLease();
    if (!request.enabled || lease.signal.aborted) return;
    const refresh = () => {
      if (lease.signal.aborted) return;
      const { library, error } = peekOpportunityLibrary();
      setSnapshot({ request, generation: request.generation, library, error });
    };
    const onStorage = (event: StorageEvent) => {
      const change = privateStorageEvent(event);
      if (change && (change.key === OPPORTUNITY_STORAGE_KEY || change.key === null)) refresh();
    };
    const unsubscribe = subscribeShellEvent("betterme:opportunities-updated", refresh);
    window.addEventListener("storage", onStorage);
    refresh();
    return () => { unsubscribe(); window.removeEventListener("storage", onStorage); };
  }, [request]);
  return { generation, snapshot: snapshot?.generation === generation ? snapshot : undefined, ready: enabled && snapshot?.request === request };
}

export function useAtlasSavedJobs({ active, data, dataMode }: {
  active: boolean; data: AtlasDataset | null; dataMode: AtlasDataMode;
}) {
  const { generation, snapshot, ready } = useAtlasOpportunitySnapshot(active && dataMode !== "demo");
  const library = snapshot?.library;
  const index = useMemo(() => indexAtlasSavedJobs(data, dataMode, library?.jobs ?? []), [data, dataMode, library]);
  const scope = useMemo(() => ({ active, data, dataMode, generation: snapshot?.generation, lease: captureIdentityLease() }), [active, data, dataMode, snapshot?.generation]);
  const current = useRef<typeof scope | null>(null);
  useLayoutEffect(() => {
    current.current = scope;
    return () => { current.current = null; };
  }, [scope]);
  const setStarred = useCallback((item: JobSearchItem, evidence: AtlasDataset, starred: boolean) => {
    scope.lease.assert();
    if (scope.dataMode === "demo") throw Error("演示岗位无法收藏。");
    if (!scope.active || current.current !== scope || !scope.data || !ready || !snapshot || snapshot.error) {
      throw Error(snapshot?.error ?? "岗位视图已变化，请重新打开详情后再试。");
    }
    return setAtlasJobStarred(scope.data, scope.dataMode, snapshot.library, item, evidence, starred);
  }, [scope, ready, snapshot]);

  return useMemo(() => ({
    identity: generation, forAnalysis: index.forAnalysis,
    savedJobIds: index.savedJobIds, lookup: index.lookup, linkedJobIds: index.linkedJobIds, setStarred,
    ready: active && !!data && (dataMode === "demo" || ready && (dataMode !== "local" || !!snapshot?.error || data.revision === library?.revision)),
    error: dataMode === "demo" ? undefined : snapshot?.error,
  }), [index, setStarred, active, data, dataMode, ready, library, snapshot?.error, generation]);
}
