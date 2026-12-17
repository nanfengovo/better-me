import { startTransition, useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { AtlasDataset, BaselineProgress } from "@better-me/opportunities";
import { useAtlasOpportunitySnapshot } from "../use-atlas-saved-jobs";
import { readAtlasBrowseSnapshot as readAtlasSnapshot } from "../client";
import { shouldAutoReconnectAtlas } from "../connection-recovery";
import {
  clearAtlasConnectionSession,
  DEFAULT_ATLAS_ENDPOINT,
  readAtlasConnectionSession,
  writeAtlasConnectionSession,
  type AtlasConnectionIdentity,
  type AtlasDataMode,
} from "../connection-session";
import {
  readAtlasDevAutoConnectSuppressed,
  writeAtlasDevAutoConnectSuppressed,
  type DevJobIndexBootstrap,
} from "../dev-index-bootstrap";
import { createAtlasDemo } from "../demo";
import { projectCurrentOpportunities } from "../local-opportunities";

export interface UseAtlasIndexConnectionOptions {
  active: boolean;
  /** A saved opportunity may be absent from the current index. Reveal its local entry without switching the underlying source. */
  temporaryLocal?: boolean;
  devJobIndex?: (signal: AbortSignal) => Promise<DevJobIndexBootstrap | undefined>;
  activeRef: MutableRefObject<boolean>;
  mapInteractingRef: MutableRefObject<boolean>;
  deferredMapIdleTasksRef: MutableRefObject<Map<string, () => void>>;
  runWhenMapIdle: (slot: string, task: () => void) => void;
  searchAbort?: MutableRefObject<AbortController | null>;
  locationAbort: MutableRefObject<AbortController | null>;
  onResetConnectionPanels: () => void;
  onConnectedCleanup: () => void;
  onOpenConnectionSettings: () => void;
  onResetFilters: () => void;
}

export function useAtlasIndexConnection(options: UseAtlasIndexConnectionOptions) {
  const {
    active,
    temporaryLocal = false,
    devJobIndex,
    activeRef,
    mapInteractingRef,
    deferredMapIdleTasksRef,
    runWhenMapIdle,
    searchAbort,
    locationAbort,
    onResetConnectionPanels,
    onConnectedCleanup,
    onOpenConnectionSettings,
    onResetFilters,
  } = options;

  const [demo] = useState(createAtlasDemo);
  const [initialConnection] = useState(readAtlasConnectionSession);
  const restoreConnection = useRef(initialConnection?.dataMode === "live");
  const [liveData, setLiveData] = useState<AtlasDataset | null>(null);
  const [baselinePreview, setBaselinePreview] = useState<{
    dataset: AtlasDataset;
    progress: BaselineProgress;
    endpoint: string;
    token: string;
  }>();
  const [baseDataMode, setDataMode] = useState<AtlasDataMode>(initialConnection?.dataMode ?? "local");
  const dataMode = temporaryLocal ? "local" : baseDataMode;
  const [localProjection, setLocalProjection] = useState<{ generation: string; dataset: AtlasDataset; warnings: number }>();
  const [projectionFailure, setProjectionFailure] = useState<{ request: object; revision: number; error: string }>();
  const [publicationNow, setPublicationNow] = useState(() => new Date().toISOString());
  const [localReload, setLocalReload] = useState(0);

  const [endpoint, setEndpoint] = useState(
    initialConnection?.dataMode === "live" ? initialConnection.endpoint : DEFAULT_ATLAS_ENDPOINT,
  );
  const [token, setToken] = useState(initialConnection?.dataMode === "live" ? initialConnection.token : "");
  const [connecting, setConnecting] = useState(false);
  const connectionAbort = useRef<AbortController | null>(null);
  const devBootstrapAbort = useRef<AbortController | null>(null);
  const devAutoConnectSuppressed = useRef(readAtlasDevAutoConnectSuppressed());
  const connectedIdentity = useRef<{ endpoint: string; token: string } | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [autoReconnect, setAutoReconnect] = useState(false);
  const reconnectAttempts = useRef(0);
  const [connectionNotice, setConnectionNotice] = useState("");

  const publishLiveSnapshot = useCallback((snapshot: AtlasDataset) => {
    runWhenMapIdle("publishLiveSnapshot", () => {
      setLiveData((current) => (current && current.revision >= snapshot.revision ? current : snapshot));
    });
  }, [runWhenMapIdle]);

  useEffect(() => {
    if (!active) return;
    setPublicationNow((prev) => {
      const parsed = Date.parse(prev);
      return Number.isFinite(parsed) && Date.now() - parsed < 60_000 ? prev : new Date().toISOString();
    });
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      setPublicationNow(new Date().toISOString());
    }, 60000);
    return () => clearInterval(timer);
  }, [active]);

  const { snapshot: localSnapshot, ready: localReady } = useAtlasOpportunitySnapshot(active && dataMode === "local", localReload);
  // Keep this owner's selection stable while a new revision projects. The saved-job
  // bridge and local writes independently require the latest library revision.
  const projection = dataMode === "local" && localSnapshot && !localSnapshot.error && localSnapshot.generation === localProjection?.generation
    ? localProjection : undefined;
  const localData = projection?.dataset ?? null;
  const localCurrent = !!localData && localData.revision === localSnapshot?.library.revision;
  const localWarnings = projection?.warnings ?? 0;
  const localError = localReady && localSnapshot
    ? localSnapshot.error || (projectionFailure?.request === localSnapshot.request && projectionFailure.revision === localSnapshot.library.revision
      ? projectionFailure.error : "")
    : "";
  const localLoading = active && dataMode === "local" && (!localReady || (!localCurrent && !localError));
  useEffect(() => {
    if (!localReady || !localSnapshot || localCurrent) return;
    setProjectionFailure(undefined);
    if (localSnapshot.error) {
      setLocalProjection(undefined);
      return;
    }
    const abort = new AbortController();
    void projectCurrentOpportunities(localSnapshot.library, abort.signal).then(
      ({ dataset, warnings }) => {
        if (!abort.signal.aborted) setLocalProjection({ generation: localSnapshot.generation, dataset, warnings: warnings.length });
      },
      (error: unknown) => {
        if (!abort.signal.aborted) {
          setLocalProjection(undefined);
          setProjectionFailure({
            request: localSnapshot.request,
            revision: localSnapshot.library.revision,
            error: error instanceof Error ? error.message : "无法读取当前机会库。",
          });
        }
      },
    );
    return () => abort.abort();
  }, [localReady, localSnapshot, localCurrent]);

  const callbacksRef = useRef({
    onResetConnectionPanels,
    onConnectedCleanup,
    onOpenConnectionSettings,
    onResetFilters,
  });
  callbacksRef.current = {
    onResetConnectionPanels,
    onConnectedCleanup,
    onOpenConnectionSettings,
    onResetFilters,
  };

  const connect = useCallback(async (identity: AtlasConnectionIdentity, remember: boolean) => {
    searchAbort?.current?.abort();
    locationAbort.current?.abort();
    locationAbort.current = null;
    connectionAbort.current?.abort();
    deferredMapIdleTasksRef.current.delete("baselinePreview");
    deferredMapIdleTasksRef.current.delete("connectSnapshot");
    const abort = new AbortController();
    connectionAbort.current = abort;
    callbacksRef.current.onResetConnectionPanels();
    setBaselinePreview((current) => (current?.endpoint === identity.endpoint && current.token === identity.token ? current : undefined));
    setConnecting(true);
    setConnectionError("");
    setConnectionNotice("");
    setDataMode("live");
    setAutoReconnect(false);
    const timeout = setTimeout(() => abort.abort(), 120_000);
    let emittedInitialPreview = false;
    let pendingPreview: { dataset: AtlasDataset; progress: BaselineProgress } | undefined;
    let previewThrottleTimer: ReturnType<typeof setTimeout> | undefined;
    const clearPreviewThrottle = () => {
      if (previewThrottleTimer !== undefined) {
        clearTimeout(previewThrottleTimer);
        previewThrottleTimer = undefined;
      }
      pendingPreview = undefined;
    };
    try {
      const snapshot = await readAtlasSnapshot(identity.endpoint, identity.token, {
        signal: abort.signal,
        onProgress: (dataset, progress) => {
          if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
          if (!emittedInitialPreview) {
            emittedInitialPreview = true;
            runWhenMapIdle("baselinePreview", () => {
              if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
              setBaselinePreview({ dataset, progress, ...identity });
            });
            return;
          }
          pendingPreview = { dataset, progress };
          if (previewThrottleTimer === undefined) {
            previewThrottleTimer = setTimeout(() => {
              previewThrottleTimer = undefined;
              const nextPreview = pendingPreview;
              pendingPreview = undefined;
              if (!nextPreview || connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
              runWhenMapIdle("baselinePreview", () => {
                if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
                startTransition(() => {
                  setBaselinePreview({ ...nextPreview, ...identity });
                });
              });
            }, 520);
          }
        },
      });
      clearPreviewThrottle();
      deferredMapIdleTasksRef.current.delete("baselinePreview");
      if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
      restoreConnection.current = false;
      const sameConnection = connectedIdentity.current?.endpoint === identity.endpoint && connectedIdentity.current?.token === identity.token;
      connectedIdentity.current = identity;
      reconnectAttempts.current = 0;
      if (remember && !writeAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", ...identity })) {
        setConnectionNotice("本次已连接；浏览器未允许保存标签页会话，刷新后需要重新连接。");
      }
      const commitConnectedSnapshot = () => {
        if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
        setLiveData((current) => (sameConnection && current && current.revision > snapshot.revision ? current : snapshot));
        setBaselinePreview(undefined);
        setDataMode("live");
        callbacksRef.current.onConnectedCleanup();
      };
      if (!activeRef.current || mapInteractingRef.current) {
        runWhenMapIdle("connectSnapshot", commitConnectedSnapshot);
      } else {
        deferredMapIdleTasksRef.current.delete("connectSnapshot");
        commitConnectedSnapshot();
      }
    } catch (error) {
      clearPreviewThrottle();
      if (connectionAbort.current === abort) {
        restoreConnection.current = false;
        const retry = Boolean(devJobIndex) && shouldAutoReconnectAtlas(error, abort.signal.aborted);
        setAutoReconnect(retry);
        setConnectionError(`${remember ? "" : "未能恢复本机索引连接，仍保留本机索引视图；请重试或检查连接设置。"}${abort.signal.aborted ? "连接超时或已取消。请确认本机岗位服务正在运行。" : error instanceof Error ? error.message : "无法连接本机服务。"}${retry ? " 服务恢复后将自动重连。" : ""}`);
      }
    } finally {
      clearPreviewThrottle();
      clearTimeout(timeout);
      if (connectionAbort.current === abort) setConnecting(false);
    }
  }, [activeRef, deferredMapIdleTasksRef, devJobIndex, locationAbort, mapInteractingRef, runWhenMapIdle, searchAbort]);

  useEffect(() => {
    if (!active || !restoreConnection.current || initialConnection?.dataMode !== "live") return;
    void connect(initialConnection, false);
    const abort = connectionAbort.current;
    return () => {
      if (connectionAbort.current === abort) {
        connectionAbort.current = null;
        abort?.abort();
        setConnecting(false);
      }
    };
  }, [active, initialConnection, connect]);

  const bootstrapDevIndex = useCallback(async (signal?: AbortSignal) => {
    if (!devJobIndex || devAutoConnectSuppressed.current || readAtlasDevAutoConnectSuppressed()) return;
    const abort = new AbortController();
    const stop = () => abort.abort();
    signal?.addEventListener("abort", stop, { once: true });
    devBootstrapAbort.current = abort;
    setDataMode("live");
    setConnecting(true);
    setAutoReconnect(false);
    setConnectionError("");
    setConnectionNotice("正在准备本机岗位索引…");
    try {
      const result = await devJobIndex(abort.signal);
      if (abort.signal.aborted || devAutoConnectSuppressed.current) {
        if (!connectedIdentity.current && devBootstrapAbort.current === abort) setConnecting(false);
        return;
      }
      if (!result?.ok) {
        setConnecting(false);
        setConnectionNotice("");
        const retry = !result || !/令牌|来源|Origin|拒绝|占用/.test(result.error);
        setAutoReconnect(retry);
        setConnectionError(`${result ? result.error : "本地开发服务没有返回岗位索引连接。请确认当前页面由本机开发服务打开。"}${retry ? " 服务恢复后将自动重连。" : ""}`);
        return;
      }
      setEndpoint(result.endpoint);
      setToken(result.token);
      await connect({ endpoint: result.endpoint, token: result.token }, true);
    } catch (error) {
      if (abort.signal.aborted || devAutoConnectSuppressed.current) {
        if (!connectedIdentity.current && devBootstrapAbort.current === abort) setConnecting(false);
        return;
      }
      setConnecting(false);
      setConnectionNotice("");
      const retry = error instanceof TypeError;
      setAutoReconnect(retry);
      setConnectionError(`${error instanceof Error && error.message ? error.message : "无法准备本机岗位索引。"}${retry ? " 服务恢复后将自动重连。" : ""}`);
    } finally {
      signal?.removeEventListener("abort", stop);
      if (devBootstrapAbort.current === abort) devBootstrapAbort.current = null;
    }
  }, [connect, devJobIndex]);

  useEffect(() => {
    if (!active || !devJobIndex || !autoReconnect || connecting || devAutoConnectSuppressed.current || readAtlasDevAutoConnectSuppressed()) return;
    const delay = Math.min(3_000 * 2 ** Math.min(reconnectAttempts.current++, 4), 48_000);
    const timer = setTimeout(() => { void bootstrapDevIndex(); }, delay);
    return () => clearTimeout(timer);
  }, [active, autoReconnect, connecting, devJobIndex, bootstrapDevIndex]);

  const devBootstrapMountedAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    devBootstrapMountedAbortRef.current?.abort();
    devBootstrapMountedAbortRef.current = null;
    connectionAbort.current?.abort();
    devBootstrapAbort.current?.abort();
  }, []);

  useEffect(() => {
    const bootstrapInFlight = Boolean(devBootstrapAbort.current && !devBootstrapAbort.current.signal.aborted);
    if (!active || !devJobIndex || initialConnection || connectedIdentity.current || bootstrapInFlight || devAutoConnectSuppressed.current || readAtlasDevAutoConnectSuppressed()) return;
    if (!devBootstrapMountedAbortRef.current || devBootstrapMountedAbortRef.current.signal.aborted) {
      devBootstrapMountedAbortRef.current = new AbortController();
    }
    void bootstrapDevIndex(devBootstrapMountedAbortRef.current.signal);
  }, [active, devJobIndex, initialConnection, bootstrapDevIndex]);

  const cancelConnection = useCallback((onExtraReset?: () => void) => {
    setAutoReconnect(false);
    reconnectAttempts.current = 0;
    restoreConnection.current = false;
    deferredMapIdleTasksRef.current.delete("baselinePreview");
    deferredMapIdleTasksRef.current.delete("connectSnapshot");
    deferredMapIdleTasksRef.current.delete("publishLiveSnapshot");
    const abort = connectionAbort.current;
    connectionAbort.current = null;
    abort?.abort();
    searchAbort?.current?.abort();
    setConnecting(false);
    setBaselinePreview(undefined);
    locationAbort.current?.abort();
    locationAbort.current = null;
    callbacksRef.current.onResetConnectionPanels();
    onExtraReset?.();
  }, [deferredMapIdleTasksRef, locationAbort, searchAbort]);

  function changeConnection(field: "endpoint" | "token", value: string, onExtraReset?: () => void) {
    cancelConnection(onExtraReset);
    clearAtlasConnectionSession();
    connectedIdentity.current = null;
    setLiveData(null);
    setConnectionError("");
    setConnectionNotice("连接资料已更改，请重新连接并读取索引。");
    if (field === "endpoint") setEndpoint(value);
    else setToken(value);
  }

  function chooseDataMode(next: AtlasDataMode, onExtraReset?: () => void) {
    cancelConnection(onExtraReset);
    setDataMode(next);
    setConnectionError("");
    setConnectionNotice("");
    callbacksRef.current.onResetFilters();
    if (next === "live" && connectedIdentity.current) {
      writeAtlasConnectionSession({ schemaVersion: 1, dataMode: next, ...connectedIdentity.current });
    } else if (next !== "live") {
      writeAtlasConnectionSession({ schemaVersion: 1, dataMode: next });
    } else {
      clearAtlasConnectionSession();
      callbacksRef.current.onOpenConnectionSettings();
    }
  }

  function disconnect(onExtraReset?: () => void) {
    devAutoConnectSuppressed.current = true;
    writeAtlasDevAutoConnectSuppressed();
    devBootstrapAbort.current?.abort();
    cancelConnection(onExtraReset);
    clearAtlasConnectionSession();
    connectedIdentity.current = null;
    setToken("");
    setLiveData(null);
    setDataMode("local");
    setConnectionError("");
    setConnectionNotice("已断开本机索引，并清除当前标签页的会话连接。");
  }

  function retryIndexConnection() {
    restoreConnection.current = false;
    if (devJobIndex && !token.trim() && !devAutoConnectSuppressed.current) void bootstrapDevIndex();
    else void connect({ endpoint, token }, true);
  }

  const basePreview = baselinePreview?.endpoint === endpoint && baselinePreview.token === token ? baselinePreview : undefined;
  const baseData = baseDataMode === "demo" ? demo : baseDataMode === "live" ? liveData ?? basePreview?.dataset ?? null : localData;
  const data = temporaryLocal ? localData : baseData;
  const preview = dataMode === "live" ? basePreview : undefined;
  const hasBaselinePreview = Boolean(preview && !liveData);
  const connected = Boolean(liveData && connectedIdentity.current?.endpoint === endpoint && connectedIdentity.current.token === token);
  const emptyIndex = !!data && !data.jobs.length;
  const dataLoading = dataMode === "live" ? connecting : localLoading;
  const indexError = dataMode === "live" ? connectionError : dataMode === "local" ? localError : "";
  const indexState: "attention" | "working" | "ready" | "idle" = indexError ? "attention" : dataLoading ? "working" : data ? "ready" : "idle";

  return {
    liveData,
    setLiveData: setLiveData as Dispatch<SetStateAction<AtlasDataset | null>>,
    dataMode,
    baseDataMode,
    baseData,
    setDataMode,
    localData,
    localError,
    localWarnings,
    localLoading,
    setLocalReload,
    publicationNow,
    endpoint,
    token,
    connecting,
    connectionError,
    connectionNotice,
    devAutoConnectSuppressed,
    restoreConnection,
    publishLiveSnapshot,
    connect,
    changeConnection,
    chooseDataMode,
    disconnect,
    retryIndexConnection,
    preview,
    hasBaselinePreview,
    data,
    connected,
    emptyIndex,
    dataLoading,
    indexError,
    indexState,
  };
}
