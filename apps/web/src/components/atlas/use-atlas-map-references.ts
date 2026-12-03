import { useEffect, useMemo, useRef, useState } from "react";
import { mergeMapReferences, prepareCityMapReferences, type AtlasDataset, type MapReferencesResult } from "@better-me/opportunities";
import type { AtlasDataMode } from "./connection-session";
import { atlasCompute, atlasComputeAvailable } from "./compute-client";
import { AtlasSourceServiceError, createAtlasSourceClient } from "./service-client";
import { SESSION_AUTH_TOKEN } from "../../lib/runtime-connection";

const MAP_REFERENCE_BATCH_SIZE = 1000;

export type AtlasMapReferencesInput = {
  active: boolean; dataMode: AtlasDataMode; connected: boolean;
  endpoint: string; token: string; snapshot: AtlasDataset | null;
  deferCommit?: (commit: () => void) => void;
};

function hasEligibleMapReferenceLocations(snapshot: AtlasDataset | null): boolean {
  if (!snapshot || !snapshot.locations.length || !snapshot.jobs.length) return false;
  const referenced = new Set<string>();
  for (let i = 0; i < snapshot.jobs.length; i++) {
    const job = snapshot.jobs[i]!;
    if (job.workMode === "remote") continue;
    for (let j = 0; j < job.locationIds.length; j++) referenced.add(job.locationIds[j]!);
  }
  if (!referenced.size) return false;
  for (let i = 0; i < snapshot.locations.length; i++) {
    const location = snapshot.locations[i]!;
    if (
      referenced.has(location.id)
      && location.kind !== "remote-region"
      && !location.coordinates
      && Boolean(location.countryCode)
      && Boolean(location.city)
      && location.verification !== "conflicting"
    ) {
      return true;
    }
  }
  return false;
}

function asSourceServiceError(error: unknown): { code?: string; status?: number } | null {
  if (error instanceof AtlasSourceServiceError) return error;
  if (error instanceof Error && error.name === "AtlasSourceServiceError") {
    return error as Error & { code?: string; status?: number };
  }
  return null;
}

/** A disposable display projection. Credentials, derived city points and errors never enter storage. */
export function useAtlasMapReferences({ active, dataMode, connected, endpoint, token, snapshot, deferCommit }: AtlasMapReferencesInput) {
  const binding = useMemo(() => ({ endpoint, token, snapshot }), [endpoint, token, snapshot]);
  const offloadToWorker = atlasComputeAvailable() && token !== SESSION_AUTH_TOKEN;
  const deferCommitRef = useRef(deferCommit);
  deferCommitRef.current = deferCommit;
  const eligibleIds = useMemo(() => {
    if (!snapshot || offloadToWorker) return [];
    const referenced = new Set(snapshot.jobs.filter(job => job.workMode !== "remote").flatMap(job => job.locationIds));
    return snapshot.locations
      .filter(location => referenced.has(location.id) && location.kind !== "remote-region"
        && !location.coordinates && !!location.countryCode && !!location.city && location.verification !== "conflicting")
      .map(location => location.id)
      .sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  }, [snapshot, offloadToWorker]);
  const eligible = useMemo(
    () => (offloadToWorker ? hasEligibleMapReferenceLocations(snapshot) : eligibleIds.length > 0),
    [offloadToWorker, snapshot, eligibleIds.length],
  );
  const enabled = active && dataMode === "live" && connected && eligible;
  const [attempt, setAttempt] = useState(0);
  type State = { binding: typeof binding; attempt: number; loading: boolean; result?: MapReferencesResult; error?: string; stale?: boolean };
  const [state, setState] = useState<State>();
  const cached = useRef<State | undefined>(undefined);
  const current = useRef<{ binding: typeof binding; controller: AbortController } | undefined>(undefined);
  useEffect(() => {
    if (!enabled || !binding.snapshot) return;
    if (cached.current?.binding === binding && cached.current.attempt === attempt) { setState(cached.current); return; }
    const operation = { binding, controller: new AbortController() }; current.current = operation;
    setState({ binding, attempt, loading: true });
    const snapshotData = binding.snapshot;
    const chunked = snapshotData.locations.length > MAP_REFERENCE_BATCH_SIZE;
    const estimatedEligibleCount = offloadToWorker ? snapshotData.locations.length : eligibleIds.length;
    const batchCount = chunked ? Math.ceil(estimatedEligibleCount / MAP_REFERENCE_BATCH_SIZE) : 1;
    const timeoutMs = chunked ? Math.max(20_000, batchCount * 15_000) : 20_000;
    const timer = setTimeout(() => operation.controller.abort(), timeoutMs);
    const run = async (): Promise<MapReferencesResult | undefined> => {
      if (offloadToWorker) {
        return atlasCompute.mapReferences(snapshotData, binding.endpoint, binding.token, operation.controller.signal);
      }
      const client = createAtlasSourceClient(binding.endpoint, binding.token);
      const result = !chunked
        ? await client.mapReferences({ expectedRevision: snapshotData.revision }, { signal: operation.controller.signal })
        : mergeMapReferences(
            await (async () => {
              const batches: MapReferencesResult[] = [];
              for (let offset = 0; offset < eligibleIds.length; offset += MAP_REFERENCE_BATCH_SIZE) {
                operation.controller.signal.throwIfAborted();
                const chunk = eligibleIds.slice(offset, offset + MAP_REFERENCE_BATCH_SIZE);
                batches.push(await client.mapReferences(
                  { expectedRevision: snapshotData.revision, locationIds: chunk },
                  { signal: operation.controller.signal },
                ));
              }
              return batches;
            })(),
            eligibleIds.length,
          );
      try { await prepareCityMapReferences(snapshotData, result); }
      catch { throw new AtlasSourceServiceError("invalid-response", "城市分布参考与当前索引地点不一致，请重新读取；岗位列表仍可使用。"); }
      return result;
    };
    void run().then(result => {
      if (current.current !== operation || operation.controller.signal.aborted) return;
      const next = { binding, attempt, loading: false, ...(result ? { result } : {}) };
      cached.current = next;
      const commit = () => {
        if (current.current !== operation || operation.controller.signal.aborted) return;
        setState(next);
      };
      if (deferCommitRef.current) deferCommitRef.current(commit);
      else commit();
    }).catch((error: unknown) => {
      if (current.current !== operation) return;
      const serviceErr = asSourceServiceError(error);
      const stale = Boolean(serviceErr && (serviceErr.status === 409 || serviceErr.code === "stale-version"));
      const nextState: State = {
        binding,
        attempt,
        loading: false,
        stale,
        error: operation.controller.signal.aborted
          ? "城市分布参考读取已取消或超时，可重试；岗位列表仍可使用。"
          : serviceErr && serviceErr.status === 404
            ? "本机服务尚不支持城市分布参考。请更新并重启岗位服务后重试；岗位列表仍可使用。"
            : stale
              ? "索引版本已更新，正在等待最新快照或可点击重试城市参考；岗位列表仍可使用。"
              : error instanceof Error ? error.message : "城市分布参考暂不可用；岗位列表仍可使用。",
      };
      const commitError = () => {
        if (current.current !== operation) return;
        setState(nextState);
      };
      if (deferCommitRef.current && !operation.controller.signal.aborted) deferCommitRef.current(commitError);
      else commitError();
    }).finally(() => clearTimeout(timer));
    return () => { if (current.current === operation) current.current = undefined; operation.controller.abort(); clearTimeout(timer); };
  }, [binding, enabled, attempt, eligibleIds, offloadToWorker]);
  const bound = enabled && state?.binding === binding && state.attempt === attempt ? state : undefined;
  function cancel() {
    const operation = current.current;
    if (!operation || operation.binding !== binding) return;
    current.current = undefined; operation.controller.abort();
    setState({ binding, attempt, loading: false, error: "已取消城市分布参考读取；岗位列表仍可使用。" });
  }
  return { result: bound?.result, loading: enabled && (!bound || bound.loading), error: bound?.error, stale: bound?.stale ?? false,
    eligible: dataMode === "live" && connected && eligible, retry: () => setAttempt(value => value + 1), cancel };
}
