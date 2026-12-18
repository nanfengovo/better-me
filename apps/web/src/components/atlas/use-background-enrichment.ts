import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AtlasDataset } from "@better-me/opportunities";
import type { BackgroundEnrichmentStatus } from "../../lib/background-enrichment-client";
import { subscribeBackgroundEnrichment } from "./background-enrichment-poll";
import { readAtlasBrowseSnapshot } from "./client";
import { readRuntimeConnection } from "../../lib/runtime-connection";
import { captureIdentityLease, identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";

export type BackgroundEnrichmentState = {
  status?: BackgroundEnrichmentStatus;
  loading: boolean;
  refreshingSnapshot: boolean;
  error?: string;
};

export type BackgroundEnrichmentInput = {
  endpoint: string;
  token: string;
  enabled: boolean;
  currentRevision: number | undefined;
  onSnapshot: (snapshot: AtlasDataset) => void;
  onError?: (message: string) => void;
};

const EMPTY: BackgroundEnrichmentState = { loading: false, refreshingSnapshot: false };
const statusErrorMessage = () => readRuntimeConnection()?.mode === "docker"
  ? "暂时无法读取云端补全状态。连接恢复前，已加载的岗位仍可查看。"
  : "暂时无法读取后台补全状态，将自动重试。请检查本机服务连接。";
const SNAPSHOT_ERROR = "后台补全后的索引暂未刷新，将自动重试；当前岗位仍可使用。";
const WORKER_ERROR = "后台补全暂不可用，将自动重试。";

/** Observe server-owned tasks. Disposing this hook never cancels server work. */
export function useBackgroundEnrichment(input: BackgroundEnrichmentInput): BackgroundEnrichmentState {
  const { endpoint, token, enabled } = input;
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const connection = useMemo(() => ({ endpoint, token, generation }), [endpoint, token, generation]);
  const latest = useRef(input);
  latest.current = input;
  const [bound, setBound] = useState<{ connection: typeof connection; state: BackgroundEnrichmentState }>();

  useEffect(() => {
    const lease = captureIdentityLease();
    if (!enabled || lease.signal.aborted) return;
    const { endpoint, token } = connection;
    let disposed = false;
    let pageHidden = false;
    let unsubscribe: (() => void) | undefined;
    let snapshotRequest: AbortController | undefined;
    let status: BackgroundEnrichmentStatus | undefined;
    let loading = false;
    let statusError: string | undefined;
    let snapshotError: string | undefined;
    let reportedError: string | undefined;
    let wantedRevision = -1;
    let publishedRevision = -1;

    const visible = () => !disposed && !lease.signal.aborted && !pageHidden && document.visibilityState !== "hidden";
    const currentRevision = () => Math.max(publishedRevision, latest.current.currentRevision ?? -1);

    function publish() {
      if (disposed) return;
      // Foreground ingestion can satisfy the same revision independently of a
      // failed background export. A historical transport error is not current
      // evidence that the displayed index is stale.
      if (wantedRevision <= currentRevision()) snapshotError = undefined;
      const error = statusError ?? snapshotError
        ?? (status?.workerState === "error" || status?.workerError ? WORKER_ERROR : undefined);
      setBound({ connection, state: {
        ...(status ? { status } : {}), loading, refreshingSnapshot: !!snapshotRequest,
        ...(error ? { error } : {}),
      } });
      if (error && error !== reportedError) latest.current.onError?.(error);
      reportedError = error;
    }

    function stopObserving() {
      unsubscribe?.();
      unsubscribe = undefined;
      snapshotRequest?.abort();
      snapshotRequest = undefined;
      loading = false;
      publish();
    }

    function refreshSnapshot() {
      if (!visible() || snapshotRequest || wantedRevision <= currentRevision()) return;
      const controller = new AbortController();
      snapshotRequest = controller;
      const requestedRevision = wantedRevision;
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 30_000);
      const clearDeadline = () => clearTimeout(timeout);
      controller.signal.addEventListener("abort", clearDeadline, { once: true });
      publish();
      void (async () => {
        let succeeded = false;
        try {
          const next = await readAtlasBrowseSnapshot(endpoint, token, { signal: controller.signal });
          if (!visible() || snapshotRequest !== controller || controller.signal.aborted) return;
          if (next.revision < requestedRevision) throw new Error("stale snapshot");
          // A foreground import may have already published a newer revision while
          // this export was in flight. Never return that older data to its owner.
          if (next.revision > currentRevision()) {
            latest.current.onSnapshot(next);
            publishedRevision = next.revision;
          }
          snapshotError = undefined;
          succeeded = true;
        } catch {
          if (!visible() || snapshotRequest !== controller || (controller.signal.aborted && !timedOut)) return;
          snapshotError = wantedRevision > currentRevision() ? SNAPSHOT_ERROR : undefined;
        } finally {
          clearTimeout(timeout);
          controller.signal.removeEventListener("abort", clearDeadline);
          if (snapshotRequest === controller) {
            snapshotRequest = undefined;
            publish();
            // Revisions observed during a slow export collapse to one next read.
            // Failures retry on the next status poll, never in a tight loop.
            if (succeeded) refreshSnapshot();
          }
        }
      })();
    }

    function visibilityChanged() {
      if (!visible()) { stopObserving(); return; }
      if (unsubscribe) return;
      loading = !status;
      publish();
      unsubscribe = subscribeBackgroundEnrichment(endpoint, token, next => {
        if (!visible()) return;
        loading = false;
        if (next) {
          if (!status || next.revision >= status.revision) status = next;
          statusError = undefined;
          wantedRevision = Math.max(wantedRevision, next.revision);
          refreshSnapshot();
        } else statusError = statusErrorMessage();
        publish();
      });
    }
    function pageHide() { pageHidden = true; stopObserving(); }
    function pageShow() { pageHidden = false; visibilityChanged(); }

    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pagehide", pageHide);
    window.addEventListener("pageshow", pageShow);
    lease.signal.addEventListener("abort", stopObserving, { once: true });
    visibilityChanged();
    return () => {
      disposed = true;
      stopObserving();
      lease.signal.removeEventListener("abort", stopObserving);
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("pagehide", pageHide);
      window.removeEventListener("pageshow", pageShow);
    };
  }, [connection, enabled]);

  if (!enabled) return EMPTY;
  return bound?.connection === connection ? bound.state : { ...EMPTY, loading: true };
}
