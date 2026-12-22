import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Maximize2,
  Minimize2,
  Pin,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { requestDevJobIndex } from "../components/atlas/dev-index-bootstrap";
import {
  readWallpaperLivePlay,
  WALLPAPER_LIVE_CHANGED_EVENT,
  WALLPAPER_LIVE_PLAY_KEY,
  writeWallpaperLivePlay,
} from "../lib/desktop-wallpaper";
import { agentOrigin } from "../lib/identity";
import {
  visiblePaintTimings,
  clearPerfBaseline,
  closePerfMonitor,
  getPerfSnapshot,
  getPublishedHudSnapshot,
  PERF_GUARDRAIL_BUDGETS,
  pinPerfBaseline,
  resetPerfCounters,
  subscribePerfMonitor,
  type FrontendPerfSnapshot,
  type PerfBudgetAlert,
  type ServerTimingMetric,
} from "../lib/perf-monitor";
import {
  derivePerfRecommendations,
  dispatchAtlasDowngrade,
  enablePerfLiteMode,
  evaluateAutoGuardSample,
  getPerfRemediationState,
  restoreStandardPerfMode,
  setPerfAutoGuard,
  subscribePerfRemediation,
  type PerfRecommendationId,
} from "../lib/perf-remediation";
import { readRuntimeConnection, SESSION_AUTH_TOKEN } from "../lib/runtime-connection";
import { isStaticPublicPreview } from "../lib/runtime-mode";
import { useUiPreferences } from "../lib/ui-preferences";
import { PerfBottleneckEvidence, type PerfEvidenceRoute } from "./PerfBottleneckEvidence";
import "./perf-monitor.css";

interface BackendRouteStat {
  route: string;
  count: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms?: number;
  maxMs: number;
  avgBytes?: number;
  errors: number;
}

interface SqliteSlowQuery {
  label: string;
  durationMs: number;
  timestamp: string;
}

interface BackendPerfPayload {
  service: string;
  timestamp: string;
  uptimeSec: number;
  memory: {
    rssMB: number;
    heapUsedMB: number;
    heapTotalMB: number;
    externalMB?: number;
  };
  eventLoop: {
    minMs: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms?: number;
    maxMs: number;
  };
  routes: BackendRouteStat[];
  sqliteSlowQueries: SqliteSlowQuery[];
}

interface CachedDevJobsConn {
  ok: true;
  endpoint: string;
  token: string;
}

type Rating = "good" | "needs-improvement" | "poor" | "neutral";
type DeltaTone = "better" | "worse" | "neutral";

interface FormattedDelta {
  label: string;
  tone: DeltaTone;
}

function rateMetric(value: number | null, goodMax: number, needsMax: number): Rating {
  if (value === null || !Number.isFinite(value)) return "neutral";
  if (value <= goodMax) return "good";
  if (value <= needsMax) return "needs-improvement";
  return "poor";
}

function rateFps(fps: number, active: boolean): Rating {
  if (!active || !Number.isFinite(fps) || fps <= 0) return "neutral";
  if (fps >= 52) return "good";
  if (fps >= 30) return "needs-improvement";
  return "poor";
}

function ratingLabel(rating: Rating, t: (zh: string, en: string) => string): string {
  switch (rating) {
    case "good":
      return t("优", "Good");
    case "needs-improvement":
      return t("良", "Warn");
    case "poor":
      return t("慢", "Poor");
    default:
      return "—";
  }
}

function formatMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value >= 100 ? `${Math.round(value)}ms` : `${value.toFixed(1)}ms`;
}

function formatBaselineDelta(
  current: number | null | undefined,
  baseline: number | null | undefined,
  unit: "ms" | "int" | "mb",
): FormattedDelta | null {
  if (
    current === null ||
    current === undefined ||
    baseline === null ||
    baseline === undefined ||
    !Number.isFinite(current) ||
    !Number.isFinite(baseline)
  ) {
    return null;
  }
  const diff = current - baseline;
  if (unit === "mb") {
    if (Math.abs(diff) < 0.05) {
      return { label: "Δ 0.0MB", tone: "neutral" };
    }
    const sign = diff > 0 ? "+" : "";
    return {
      label: `Δ ${sign}${diff.toFixed(1)}MB`,
      tone: diff < 0 ? "better" : "worse",
    };
  }
  const rounded = Math.round(diff);
  const suffix = unit === "ms" ? "ms" : "";
  if (rounded === 0) {
    return { label: `Δ 0${suffix}`, tone: "neutral" };
  }
  const sign = rounded > 0 ? "+" : "";
  return {
    label: `Δ ${sign}${rounded}${suffix}`,
    tone: rounded < 0 ? "better" : "worse",
  };
}

function formatAlertSummary(alert: PerfBudgetAlert): string {
  if (alert.id === "cls") {
    return `${alert.metric} ${alert.value.toFixed(3)} > ${alert.budget.toFixed(2)}`;
  }
  const comparator = alert.id === "inp" || alert.id === "slow-api" ? ">" : "≥";
  return `${alert.metric} ${Math.round(alert.value)}ms ${comparator} ${alert.budget}ms`;
}

function formatServerTiming(metrics: ServerTimingMetric[]): string {
  if (!metrics.length) return "—";
  return metrics
    .slice(0, 2)
    .map(m => (m.durMs !== null ? `${m.name}:${m.durMs.toFixed(1)}ms` : m.name))
    .join(" · ");
}

function isValidBackendPerf(raw: unknown): raw is BackendPerfPayload {
  if (!raw || typeof raw !== "object") return false;
  const candidate = raw as Partial<BackendPerfPayload>;
  return Boolean(
    typeof candidate.service === "string" &&
      candidate.memory &&
      typeof candidate.memory.rssMB === "number" &&
      candidate.eventLoop &&
      typeof candidate.eventLoop.p95Ms === "number" &&
      Array.isArray(candidate.routes),
  );
}

type HudPosition = { x: number; y: number };

function positionHud(element: HTMLElement | null, position: HudPosition | null) {
  if (!element) return;
  element.style.left = position ? "0px" : "";
  element.style.top = position ? "0px" : "";
  element.style.translate = position ? `${position.x}px ${position.y}px` : "";
  element.style.right = position ? "auto" : "";
}

type CachedDevJobsEntry = CachedDevJobsConn | { unavailableUntil: number } | null;

const MemoBackendTelemetrySection = memo(
  function MemoBackendTelemetrySection({
    t,
    pollIntervalMs,
    selectedService,
    onSelectService,
    onRefresh,
    pollingBackend,
    activeBackend,
    topRoutes,
    eventLoopRating,
  }: {
    t: (zh: string, en: string) => string;
    pollIntervalMs: number;
    selectedService: "agent" | "jobs";
    onSelectService: (service: "agent" | "jobs") => void;
    onRefresh: () => void;
    pollingBackend: boolean;
    activeBackend: BackendPerfPayload | null;
    topRoutes: BackendRouteStat[];
    eventLoopRating: Rating;
  }) {
    return (
      <section className="bm-perf-section" aria-label={t("后端运行时健康度", "Backend Runtime Health")}>
        <div className="bm-perf-section-head">
          <span className="bm-perf-section-title">
            <Server size={12} aria-hidden="true" />
            {t(
              `后端运行时遥测 (${Math.round(pollIntervalMs / 1000)}s)`,
              `Backend Runtime Health (${Math.round(pollIntervalMs / 1000)}s)`,
            )}
          </span>
          <div className="bm-perf-section-meta">
            <div className="bm-perf-service-tabs" role="tablist" aria-label={t("后端服务", "Backend service")}>
              <button
                type="button"
                role="tab"
                className="bm-perf-service-tab"
                aria-selected={selectedService === "agent"}
                onClick={() => onSelectService("agent")}
              >
                agent-host
              </button>
              <button
                type="button"
                role="tab"
                className="bm-perf-service-tab"
                aria-selected={selectedService === "jobs"}
                onClick={() => onSelectService("jobs")}
              >
                job-service
              </button>
            </div>
            <button
              type="button"
              className="bm-perf-btn bm-perf-btn-icon"
              aria-label={t("立即刷新后端遥测", "Refresh backend telemetry")}
              onClick={onRefresh}
              disabled={pollingBackend}
            >
              <RefreshCw size={11} aria-hidden="true" />
            </button>
          </div>
        </div>

        {activeBackend ? (
          <div className="bm-perf-backend-body">
            <div className="bm-perf-kv-row">
              <div className="bm-perf-kv">
                <span>
                  Event Loop{" "}
                  <b className="bm-perf-badge" data-rating={eventLoopRating}>
                    {ratingLabel(eventLoopRating, t)}
                  </b>
                </span>
                <strong>
                  P50 {activeBackend.eventLoop.p50Ms.toFixed(1)} · P95 {activeBackend.eventLoop.p95Ms.toFixed(1)}ms
                </strong>
              </div>
              <div className="bm-perf-kv">
                <span>{t("事件循环峰值", "Loop Max")}</span>
                <strong>{activeBackend.eventLoop.maxMs.toFixed(1)}ms</strong>
              </div>
              <div className="bm-perf-kv">
                <span>{t("进程内存 RSS / Heap", "Memory RSS / Heap")}</span>
                <strong>
                  {Math.round(activeBackend.memory.rssMB)} / {Math.round(activeBackend.memory.heapUsedMB)} MB
                </strong>
              </div>
            </div>

            {topRoutes.length > 0 && (
              <table className="bm-perf-table">
                <thead>
                  <tr>
                    <th>{t("后端路由", "Route")}</th>
                    <th className="is-num">N</th>
                    <th className="is-num">P50</th>
                    <th className="is-num">P95</th>
                  </tr>
                </thead>
                <tbody>
                  {topRoutes.map(route => (
                    <tr key={route.route}>
                      <td title={route.route}>{route.route}</td>
                      <td className="is-num">{route.count}</td>
                      <td className="is-num">{route.p50Ms.toFixed(1)}ms</td>
                      <td className="is-num">{route.p95Ms.toFixed(1)}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <div className="bm-perf-sql-list">
              <div className="bm-perf-section-meta">
                <Database size={11} aria-hidden="true" />
                <span>
                  {activeBackend.sqliteSlowQueries?.length
                    ? t(
                        `SQLite 慢查询 (>20ms): ${activeBackend.sqliteSlowQueries.length} 条`,
                        `Slow SQLite (>20ms): ${activeBackend.sqliteSlowQueries.length}`,
                      )
                    : t("SQLite 慢查询 (>20ms): 0 条", "Slow SQLite (>20ms): 0")}
                </span>
              </div>
              {/* Each read-only row displays a rank in the rolling sample. */}
              {activeBackend.sqliteSlowQueries?.slice(0, 3).map((q, rank) => (
                <div key={rank} className="bm-perf-sql-item">
                  <span title={q.label}>{q.label}</span>
                  <strong>{q.durationMs.toFixed(1)}ms</strong>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="bm-perf-empty">
            {pollingBackend
              ? t("正在读取本机服务遥测…", "Loading backend telemetry…")
              : t(
                  "当前运行进程尚未加载 /perf 遥测端点或处于离线静态模式；点击右上角刷新重试。",
                  "Backend /perf telemetry endpoint not active on current process; click refresh to retry.",
                )}
          </div>
        )}
      </section>
    );
  },
);

const MemoApiWaterfallSection = memo(
  function MemoApiWaterfallSection({
    t,
    totalCalls,
    p95DurationMs,
    slowOver500msCount,
    recentCalls,
  }: {
    t: (zh: string, en: string) => string;
    totalCalls: number;
    p95DurationMs: number;
    slowOver500msCount: number;
    recentCalls: FrontendPerfSnapshot["api"]["recent"];
  }) {
    return (
      <section className="bm-perf-section" aria-label={t("前端 API 与 Server-Timing 瀑布流", "Frontend API Waterfall")}>
        <div className="bm-perf-section-head">
          <span className="bm-perf-section-title">
            {t("API & Server-Timing 瀑布流", "API & Server-Timing")}
          </span>
          <span className="bm-perf-section-meta">
            {totalCalls} calls · P95 {formatMs(p95DurationMs)} · &gt;500ms: {slowOver500msCount}
          </span>
        </div>
        {recentCalls.length > 0 ? (
          <table className="bm-perf-table">
            <thead>
              <tr>
                <th>{t("请求路径", "Endpoint")}</th>
                <th className="is-num">{t("状态", "Code")}</th>
                <th className="is-num">{t("耗时", "Dur")}</th>
                <th>Server-Timing</th>
              </tr>
            </thead>
            <tbody>
              {recentCalls.slice(0, 8).map(call => (
                <tr key={call.id} className={call.slow ? "is-slow" : undefined}>
                  <td title={call.url}>
                    <span className="bm-perf-method">{call.method}</span>
                    {call.path}
                  </td>
                  <td className="is-num">
                    {call.status || "ERR"}
                    {call.contentEncoding ? `·${call.contentEncoding}` : ""}
                  </td>
                  <td className="is-num">{formatMs(call.durationMs)}</td>
                  <td>
                    <span className="bm-perf-timing-chip">{formatServerTiming(call.serverTiming)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="bm-perf-empty">
            {t("暂无新捕获的 API 请求。", "No recent API calls recorded yet.")}
          </div>
        )}
      </section>
    );
  },
  (prev, next) =>
    prev.t === next.t &&
    prev.totalCalls === next.totalCalls &&
    prev.p95DurationMs === next.p95DurationMs &&
    prev.slowOver500msCount === next.slowOver500msCount &&
    prev.recentCalls[0]?.id === next.recentCalls[0]?.id &&
    prev.recentCalls.length === next.recentCalls.length,
);

let cachedWallpaperHostRef: Element | null = null;
function isLiveWallpaperActuallyActive(prefEnabled: boolean): boolean {
  if (!prefEnabled) return false;
  if (typeof document === "undefined" || typeof document.querySelector !== "function") {
    return prefEnabled;
  }
  if (!cachedWallpaperHostRef || !cachedWallpaperHostRef.isConnected) {
    cachedWallpaperHostRef = document.querySelector(".os-wallpaper");
  }
  const wallpaperHost = cachedWallpaperHostRef;
  if (!wallpaperHost) {
    // Standalone test harness without DesktopShell mounted
    return prefEnabled;
  }
  return (
    wallpaperHost.getAttribute("data-video-live") === "true" &&
    wallpaperHost.getAttribute("data-occluded") !== "true"
  );
}

export function PerfMonitorOverlay() {
  const uiPrefs = useUiPreferences();
  const { t, setDesktopPreferences } = uiPrefs;
  const snap = useSyncExternalStore(subscribePerfMonitor, getPublishedHudSnapshot, () => null);
  const open = snap !== null;
  const remediation = useSyncExternalStore(
    subscribePerfRemediation,
    getPerfRemediationState,
    getPerfRemediationState,
  );
  const [compact, setCompact] = useState(false);
  const [selectedService, setSelectedService] = useState<"agent" | "jobs">("agent");
  const [agentPerf, setAgentPerf] = useState<BackendPerfPayload | null>(null);
  const [jobsPerf, setJobsPerf] = useState<BackendPerfPayload | null>(null);
  const topBackendRoute = useMemo(() => {
    let top: PerfEvidenceRoute | undefined;
    for (const payload of [agentPerf, jobsPerf]) {
      if (!payload) continue;
      for (const row of payload.routes) {
        if (!Number.isFinite(row.maxMs) || row.maxMs <= PERF_GUARDRAIL_BUDGETS.slowApiMs || row.route.endsWith("/perf") || row.route.startsWith("OPTIONS ")) continue;
        if (!top || row.maxMs > top.maxMs) top = { service: payload.service, route: row.route, maxMs: row.maxMs, count: row.count };
      }
    }
    return top;
  }, [agentPerf, jobsPerf]);
  const [agentUnsupported, setAgentUnsupported] = useState(false);
  const [jobsUnsupported, setJobsUnsupported] = useState(false);
  const [pollingBackend, setPollingBackend] = useState(false);
  const [liveWallpaperPref, setLiveWallpaperPref] = useState(() => readWallpaperLivePlay(true));
  const hudOffset = useRef<HudPosition | null>(null);
  const hudRef = useRef<HTMLElement>(null);
  const attachHud = useCallback((element: HTMLElement | null) => {
    hudRef.current = element;
    positionHud(element, hudOffset.current);
  }, []);
  const moveHud = useCallback((position: HudPosition | null) => {
    hudOffset.current = position;
    positionHud(hudRef.current, position);
  }, []);
  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    width: number;
    height: number;
  } | null>(null);

  const devJobsConnRef = useRef<CachedDevJobsEntry>(null);
  const activePollRef = useRef<{ signal?: AbortSignal } | null>(null);
  const uiPrefsRef = useRef(uiPrefs);
  uiPrefsRef.current = uiPrefs;

  useEffect(() => {
    const syncLive = () => setLiveWallpaperPref(readWallpaperLivePlay(true));
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === WALLPAPER_LIVE_PLAY_KEY) syncLive();
    };
    window.addEventListener(WALLPAPER_LIVE_CHANGED_EVENT, syncLive);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(WALLPAPER_LIVE_CHANGED_EVENT, syncLive);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const handleHeaderPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest("button, a, input, select, [role='tab']")) return;
    const hudEl = hudRef.current;
    if (!hudEl) return;
    const rect = hudEl.getBoundingClientRect();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* Ignore synthetic pointer capture constraints. */
    }
    dragStateRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: rect.left,
      originY: rect.top,
      width: rect.width || 460,
      height: rect.height || 400,
    };
  }, []);

  const handleHeaderPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const maxX = Math.max(8, vw - drag.width - 8);
    const maxY = Math.max(36, vh - Math.min(drag.height, 72) - 8);
    const nextX = Math.min(maxX, Math.max(8, Math.round(drag.originX + (event.clientX - drag.startClientX))));
    const nextY = Math.min(maxY, Math.max(36, Math.round(drag.originY + (event.clientY - drag.startClientY))));
    moveHud({ x: nextX, y: nextY });
  }, [moveHud]);

  const handleHeaderPointerEnd = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragStateRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* Already released. */
    }
  }, []);

  useEffect(() => {
    if (!remediation.autoGuard || remediation.tier !== "standard") return;
    return subscribePerfMonitor(() => {
      const reason = evaluateAutoGuardSample(getPublishedHudSnapshot() ?? getPerfSnapshot());
      if (reason) {
        enablePerfLiteMode({
          currentPrefs: uiPrefsRef.current,
          applyDesktopPreferences: uiPrefsRef.current.setDesktopPreferences,
          autoReason: reason,
        });
      }
    });
  }, [remediation.autoGuard, remediation.tier]);

  const pollBackendHealth = useCallback(
    async (forceRetryUnsupported = false, signal?: AbortSignal) => {
      if (isStaticPublicPreview() || signal?.aborted) return;
      const existing = activePollRef.current;
      if (existing && !existing.signal?.aborted && !forceRetryUnsupported) return;
      const currentPoll = { signal };
      activePollRef.current = currentPoll;
      setPollingBackend(true);
      const connection = readRuntimeConnection();

      try {
        if (forceRetryUnsupported || !agentUnsupported) {
          const headers: Record<string, string> = {};
          if (connection?.agentToken) {
            headers.Authorization = `Bearer ${connection.agentToken}`;
          } else if (!connection?.sessionAuth) {
            headers.Authorization = "Bearer better-me-agent-token";
          }
          const res = await fetch(`${agentOrigin()}/api/v1/agent/perf`, {
            method: "GET",
            headers,
            credentials: "include",
            cache: "no-store",
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2_500)]) : AbortSignal.timeout(2_500),
          }).catch(() => null);

          if (res?.ok) {
            const json: unknown = await res.json().catch(() => null);
            if (isValidBackendPerf(json)) {
              setAgentPerf(json);
              setAgentUnsupported(false);
            }
          } else if (res?.status === 404) {
            setAgentUnsupported(true);
          }
        }

        if (forceRetryUnsupported || !jobsUnsupported) {
          let jobsConn: CachedDevJobsConn | null = null;
          if (connection) {
            jobsConn = {
              ok: true,
              endpoint: connection.origin,
              token: connection.sessionAuth ? SESSION_AUTH_TOKEN : connection.jobToken,
            };
          } else if (import.meta.env?.DEV !== false) {
            const cachedEntry = devJobsConnRef.current;
            const cacheExpired =
              cachedEntry === null ||
              ("unavailableUntil" in cachedEntry && Date.now() >= cachedEntry.unavailableUntil);
            if (forceRetryUnsupported || cacheExpired) {
              const resolved = await requestDevJobIndex(signal ?? AbortSignal.timeout(1_800))
                .then(dev =>
                  dev && dev.ok
                    ? ({
                        ok: true as const,
                        endpoint: dev.endpoint,
                        token: dev.token,
                      })
                    : null,
                )
                .catch(() => null);
              if (!signal?.aborted) {
                devJobsConnRef.current = resolved ?? { unavailableUntil: Date.now() + 10_000 };
              }
            }
            const currentEntry = devJobsConnRef.current;
            jobsConn = currentEntry && !("unavailableUntil" in currentEntry) ? currentEntry : null;
          }

          if (jobsConn?.ok && jobsConn.endpoint) {
            const isSession = jobsConn.token === SESSION_AUTH_TOKEN;
            const res = await fetch(new URL("/api/v1/perf", jobsConn.endpoint), {
              method: "GET",
              ...(isSession
                ? { credentials: "same-origin" as const }
                : jobsConn.token
                  ? { headers: { Authorization: `Bearer ${jobsConn.token}` } }
                  : {}),
              cache: "no-store",
              signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2_500)]) : AbortSignal.timeout(2_500),
            }).catch(() => null);

            if (res?.ok) {
              const json: unknown = await res.json().catch(() => null);
              if (isValidBackendPerf(json)) {
                setJobsPerf(json);
                setJobsUnsupported(false);
              }
            } else if (res?.status === 404) {
              setJobsUnsupported(true);
            }
          }
        }
      } finally {
        if (activePollRef.current === currentPoll) {
          activePollRef.current = null;
          setPollingBackend(false);
        }
      }
    },
    [agentUnsupported, jobsUnsupported],
  );

  const pollIntervalMs = remediation.tier === "lite" ? 8_000 : 4_000;

  useEffect(() => {
    if (!open || compact) return;
    const ctrl = new AbortController();
    void pollBackendHealth(false, ctrl.signal);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void pollBackendHealth(false, ctrl.signal);
    }, pollIntervalMs);
    return () => {
      ctrl.abort();
      window.clearInterval(interval);
    };
  }, [open, compact, pollBackendHealth, pollIntervalMs]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closePerfMonitor();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const activeBackend = selectedService === "agent" ? agentPerf : jobsPerf;
  const eventLoopRating = activeBackend ? rateMetric(activeBackend.eventLoop.p95Ms, 20, 60) : "neutral";
  const topRoutes = useMemo(
    () =>
      activeBackend
        ? [...activeBackend.routes].sort((a, b) => b.p95Ms - a.p95Ms).slice(0, 5)
        : [],
    [activeBackend],
  );
  const handleSelectService = useCallback(
    (service: "agent" | "jobs") => {
      setSelectedService(service);
      if (service === "jobs" && !jobsPerf) void pollBackendHealth(true);
    },
    [jobsPerf, pollBackendHealth],
  );
  const handleRefreshBackend = useCallback(() => {
    void pollBackendHealth(true);
  }, [pollBackendHealth]);

  if (!snap) return null;
  const baseline = snap.baseline;
  const paint = visiblePaintTimings(snap.webVitals, snap.diagnostics);
  const lcpEstimated = snap.diagnostics?.lcpSource === "visibility-estimate";
  const lcpRating = lcpEstimated ? "neutral" : rateMetric(paint.lcpMs, 1499.99, 2499.99);
  const inpRating =
    snap.webVitals.interactionCount > 0 ? rateMetric(snap.webVitals.inpMaxMs, 200, 500) : "good";
  const clsRating = rateMetric(snap.webVitals.cls, 0.1, 0.25);
  const fcpRating = rateMetric(paint.fcpMs, 799.99, 1799.99);
  const tbtRating = rateMetric(snap.longTasks.totalBlockingTimeMs, 200, 600);
  const fpsRating = rateFps(snap.fps.currentFps, snap.fps.active);

  const lcpDelta = baseline && !lcpEstimated ? formatBaselineDelta(paint.lcpMs, baseline.lcpMs, "ms") : null;
  const inpDelta = baseline ? formatBaselineDelta(snap.webVitals.inpMaxMs, baseline.inpMaxMs, "ms") : null;
  const fcpDelta = baseline ? formatBaselineDelta(paint.fcpMs, baseline.fcpMs, "ms") : null;
  const tbtDelta = baseline
    ? formatBaselineDelta(snap.longTasks.totalBlockingTimeMs, baseline.totalBlockingTimeMs, "ms")
    : null;
  const domDelta = baseline ? formatBaselineDelta(snap.runtime.domNodes, baseline.domNodes, "int") : null;
  const heapDelta = baseline
    ? formatBaselineDelta(snap.runtime.jsHeapUsedMB, baseline.jsHeapUsedMB, "mb")
    : null;

  const hasGlassBlur =
    (uiPrefs.windowBlur ?? 24) > 0 ||
    (uiPrefs.dockBlur ?? 24) > 0 ||
    (uiPrefs.wallpaperBlur ?? 0) > 0;
  const liveWallpaperPlaying = isLiveWallpaperActuallyActive(liveWallpaperPref);
  const recommendations = derivePerfRecommendations({
    frontend: snap,
    tier: remediation.tier,
    atlasLiteApplied: remediation.atlasLiteApplied,
    liveWallpaperPlaying,
    hasGlassBlur,
    backendSlowQueryCount: activeBackend?.sqliteSlowQueries?.length ?? 0,
    backendMaxRouteP95Ms: topRoutes[0]?.p95Ms ?? 0,
  });

  const handleToggleLiteMode = () => {
    if (remediation.tier === "lite") {
      restoreStandardPerfMode({ applyDesktopPreferences: setDesktopPreferences });
    } else {
      enablePerfLiteMode({
        currentPrefs: uiPrefs,
        applyDesktopPreferences: setDesktopPreferences,
      });
    }
  };

  const handleRecommendationAction = (id: PerfRecommendationId) => {
    switch (id) {
      case "enable-lite":
      case "slow-backend":
        enablePerfLiteMode({
          currentPrefs: uiPrefs,
          applyDesktopPreferences: setDesktopPreferences,
        });
        break;
      case "atlas-2d-lite":
        dispatchAtlasDowngrade();
        break;
      case "pause-live-wallpaper":
        writeWallpaperLivePlay(false);
        break;
      case "disable-glass-blur":
        setDesktopPreferences({
          windowBlur: 0,
          dockBlur: 0,
          wallpaperBlur: 0,
          dockMagnification: false,
        });
        break;
      case "rebaseline-cls":
        resetPerfCounters();
        break;
    }
  };

  const handleExportSnapshot = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      performanceMode: remediation,
      frontend: getPerfSnapshot(),
      backend: {
        agentHost: agentPerf,
        jobService: jobsPerf,
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `betterme-perf-snapshot-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (compact) {
    return (
      <aside
        ref={attachHud}
        className="bm-perf-hud is-compact no-print"
        role="region"
        aria-label={t("实时性能监测面板", "Live Performance Monitor")}
        data-testid="perf-monitor-hud"
      >
        <header
          className="bm-perf-hud-header is-draggable"
          onPointerDown={handleHeaderPointerDown}
          onPointerMove={handleHeaderPointerMove}
          onPointerUp={handleHeaderPointerEnd}
          onPointerCancel={handleHeaderPointerEnd}
          onDoubleClick={() => moveHud(null)}
        >
          <div className="bm-perf-hud-title-group">
            <span className="bm-perf-hud-live-dot" data-status={snap.status} aria-hidden="true" />
            <span className="bm-perf-compact-metrics">
              <strong>{snap.fps.currentFps} FPS</strong>
              <span className="bm-perf-compact-sep">·</span>
              <span>TBT {Math.round(snap.longTasks.totalBlockingTimeMs)}ms</span>
              {snap.alertCount > 0 && (
                <>
                  <span className="bm-perf-compact-sep">·</span>
                  <span className="bm-perf-badge" data-rating={snap.status === "bad" ? "poor" : "needs-improvement"}>
                    {t(`${snap.alertCount} 告警`, `${snap.alertCount} alerts`)}
                  </span>
                </>
              )}
            </span>
          </div>
          <div className="bm-perf-hud-actions">
            <button
              type="button"
              className={`bm-perf-btn ${remediation.tier === "lite" ? "is-lite-active" : ""}`}
              data-testid="perf-lite-toggle"
              onClick={handleToggleLiteMode}
              title={t("切换流畅降级模式 (Lite)", "Toggle Performance Lite Mode")}
            >
              <Zap size={11} aria-hidden="true" />
              <span>{remediation.tier === "lite" ? "Lite" : t("提速", "Lite")}</span>
            </button>
            <button
              type="button"
              className="bm-perf-btn bm-perf-btn-icon"
              data-testid="perf-toggle-compact"
              aria-label={t("展开性能监测面板", "Expand Performance Monitor")}
              onClick={() => setCompact(false)}
            >
              <Maximize2 size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="bm-perf-btn bm-perf-btn-icon"
              aria-label={t("关闭性能监测", "Close Performance Monitor")}
              onClick={() => closePerfMonitor()}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        </header>
      </aside>
    );
  }

  return (
    <aside
      ref={attachHud}
      className="bm-perf-hud no-print"
      role="region"
      aria-label={t("实时性能监测面板", "Live Performance Monitor")}
      data-testid="perf-monitor-hud"
    >
      <header
        className="bm-perf-hud-header is-draggable"
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerEnd}
        onPointerCancel={handleHeaderPointerEnd}
        onDoubleClick={() => moveHud(null)}
        title={t("按住标题栏可自由拖拽位置，双击归位", "Drag header to move HUD; double-click to reset")}
      >
        <div className="bm-perf-hud-title-group">
          <span className="bm-perf-hud-live-dot" data-status={snap.status} aria-hidden="true" />
          <Activity size={14} aria-hidden="true" />
          <h2 className="bm-perf-hud-title">{t("性能监测 · HUD", "Perf Monitor")}</h2>
          <span className="bm-perf-hud-workspace-chip">{snap.workspace}</span>
        </div>
        <div className="bm-perf-hud-actions">
          <button
            type="button"
            className={`bm-perf-btn ${baseline ? "is-pinned" : ""}`}
            data-testid="perf-pin-baseline"
            onClick={() => pinPerfBaseline()}
            title={t("固定当前指标为对比基线 (localStorage 持久化)", "Pin current metrics as comparison baseline")}
          >
            <Pin size={11} aria-hidden="true" />
            <span>{t("固定基线", "Pin Baseline")}</span>
          </button>
          <button
            type="button"
            className="bm-perf-btn"
            onClick={handleExportSnapshot}
            title={t("导出完整前后端性能快照 JSON", "Export JSON Snapshot")}
          >
            <Download size={12} aria-hidden="true" />
            <span>{t("导出快照", "Export")}</span>
          </button>
          <button
            type="button"
            className="bm-perf-btn"
            onClick={() => resetPerfCounters()}
            title={t("重置长任务、INP 与接口计数", "Reset Counters")}
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{t("重置", "Reset")}</span>
          </button>
          <button
            type="button"
            className="bm-perf-btn bm-perf-btn-icon"
            data-testid="perf-toggle-compact"
            aria-label={t("收起为悬浮胶囊", "Collapse to Mini Pill")}
            title={t("收起为迷你胶囊悬浮条", "Collapse to mini floating pill")}
            onClick={() => setCompact(true)}
          >
            <Minimize2 size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="bm-perf-btn bm-perf-btn-icon"
            aria-label={t("关闭性能监测", "Close Performance Monitor")}
            onClick={() => closePerfMonitor()}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="bm-perf-hud-body">
        <section
          className="bm-perf-budget-bar"
          data-testid="perf-budget-bar"
          data-status={snap.status}
          aria-label={t("预算门禁状态栏", "Budget Guardrail Status")}
        >
          <div className="bm-perf-budget-head">
            <span className="bm-perf-budget-label">
              {snap.alertCount === 0 ? (
                <CheckCircle2 size={13} aria-hidden="true" />
              ) : (
                <AlertTriangle size={13} aria-hidden="true" />
              )}
              <strong>
                {snap.alertCount === 0
                  ? t("预算门禁 · 全部达标", "Budget Gate · All Passing")
                  : t(
                      `预算门禁 · ${snap.alertCount} 项超标告警`,
                      `Budget Gate · ${snap.alertCount} Alert(s)`,
                    )}
              </strong>
            </span>
            {baseline ? (
              <span className="bm-perf-baseline-meta">
                <span>
                  {t(`对比基线 · ${baseline.workspace}`, `Baseline · ${baseline.workspace}`)}
                </span>
                <button
                  type="button"
                  className="bm-perf-baseline-clear"
                  data-testid="perf-clear-baseline"
                  aria-label={t("清除基线", "Clear Baseline")}
                  onClick={() => clearPerfBaseline()}
                >
                  {t("清除", "Clear")}
                </button>
              </span>
            ) : (
              <span className="bm-perf-budget-thresholds">
                FCP&lt;0.8s · LCP&lt;1.5s · INP≤200 · CLS≤0.1 · LT&lt;250
              </span>
            )}
          </div>
          {snap.alerts.length > 0 && (
            <div className="bm-perf-alert-list" data-testid="perf-alert-list">
              {snap.alerts.map(alert => (
                <span
                  key={alert.id}
                  className="bm-perf-alert-chip"
                  data-severity={alert.severity}
                >
                  {formatAlertSummary(alert)}
                </span>
              ))}
            </div>
          )}
          <PerfBottleneckEvidence snapshot={snap} backend={topBackendRoute} t={t} />
        </section>

        <section
          className="bm-perf-remediation"
          data-testid="perf-remediation-panel"
          data-tier={remediation.tier}
          aria-label={t("性能调优与自动降级", "Performance Optimization & Auto-Degrade")}
        >
          <div className="bm-perf-remediation-bar">
            <span className="bm-perf-remediation-title">
              {remediation.tier === "lite" ? (
                <ShieldCheck size={13} aria-hidden="true" />
              ) : (
                <Sparkles size={13} aria-hidden="true" />
              )}
              <span>
                {remediation.tier === "lite"
                  ? t("流畅优先模式 (Lite) 已生效", "Performance Lite Active")
                  : t("遇到卡顿掉帧？一键降级自愈", "Performance Tuning & Self-Healing")}
              </span>
            </span>
            <div className="bm-perf-remediation-controls">
              <button
                type="button"
                className="bm-perf-autoguard-chip"
                data-testid="perf-autoguard-toggle"
                aria-pressed={remediation.autoGuard}
                onClick={() => setPerfAutoGuard(!remediation.autoGuard)}
                title={t(
                  "持续掉帧 (<28 FPS) 或出现 >320ms 严重阻塞时自动开启流畅降级",
                  "Automatically enable Lite mode on sustained <28 FPS or >320ms blocking tasks",
                )}
              >
                <span>{t("卡顿自动守护", "Auto-Guard")}</span>
              </button>
              <button
                type="button"
                className={`bm-perf-remediation-cta ${remediation.tier === "lite" ? "is-restore" : ""}`}
                data-testid="perf-lite-toggle"
                onClick={handleToggleLiteMode}
              >
                <Zap size={11} aria-hidden="true" />
                <span>
                  {remediation.tier === "lite"
                    ? t("恢复标准高画质", "Restore High Quality")
                    : t("开启流畅降级", "Enable Lite Mode")}
                </span>
              </button>
            </div>
          </div>

          {remediation.tier === "lite" ? (
            <p className="bm-perf-remediation-note">
              {remediation.autoTriggeredReason
                ? t(
                    `因检测到 ${remediation.autoTriggeredReason} 自动触发：已关闭多层实时毛玻璃、暂停视频壁纸、收敛 WebGL 采样率并将后台遥测降频至 8s。`,
                    `Auto-engaged (${remediation.autoTriggeredReason}): backdrop blurs disabled, live video paused, WebGL DPR capped at 1x, telemetry throttled to 8s.`,
                  )
                : t(
                    "已关闭窗口/Dock 实时毛玻璃、暂停动态视频壁纸、限制地图 DPR=1x 并降低后台轮询频率；点击右侧可无损还原先前视觉设置。",
                    "Backdrop blur disabled, live video paused, WebGL DPR capped at 1x, and background polling throttled; click Restore anytime.",
                  )}
            </p>
          ) : (
            <details className="bm-perf-rec-disclosure">
              <summary>{t("调优建议", "Tuning suggestions")}</summary>
              <div className="bm-perf-rec-list">
                {recommendations.length === 0 && (
                  <p className="bm-perf-remediation-note">{t("当前帧率与主线程响应正常。", "Frame pacing and main-thread response are healthy.")}</p>
                )}
                {recommendations.map(rec => (
                  <div
                    key={rec.id}
                    className="bm-perf-rec-item"
                    data-testid="perf-recommendation-item"
                    data-recommendation-id={rec.id}
                    data-severity={rec.severity}
                  >
                    <div className="bm-perf-rec-copy">
                      <strong>{t(rec.titleZh, rec.titleEn)}</strong>
                      <span>{t(rec.detailZh, rec.detailEn)}</span>
                    </div>
                    {rec.actionLabelZh && rec.actionLabelEn && (
                      <button
                        type="button"
                        className="bm-perf-rec-action"
                        data-testid={`perf-action-${rec.id}`}
                        onClick={() => handleRecommendationAction(rec.id)}
                      >
                        {t(rec.actionLabelZh, rec.actionLabelEn)}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </details>
          )}
        </section>

        <div className="bm-perf-vitals-grid">
          <div className="bm-perf-card">
            <div className="bm-perf-card-head">
              <span className="bm-perf-card-label">{paint.hidden ? t("可见后 LCP", "Visible → LCP") : "LCP"}</span>
              <span className="bm-perf-badge" data-rating={lcpRating}>
                {ratingLabel(lcpRating, t)}
              </span>
            </div>
            <div className="bm-perf-card-value-row">
              <div className="bm-perf-card-value">{formatMs(paint.lcpMs)}</div>
              {lcpDelta && (
                <span className="bm-perf-delta" data-delta-tone={lcpDelta.tone} data-testid="perf-card-delta">
                  {lcpDelta.label}
                </span>
              )}
            </div>
            <div className="bm-perf-card-sub" title={snap.webVitals.lcpElement}>
              {lcpEstimated ? t("后台启动估算", "Background startup estimate") : snap.webVitals.lcpElement || "< 1500ms"}
            </div>
          </div>

          <div className="bm-perf-card">
            <div className="bm-perf-card-head">
              <span className="bm-perf-card-label">INP</span>
              <span className="bm-perf-badge" data-rating={inpRating}>
                {ratingLabel(inpRating, t)}
              </span>
            </div>
            <div className="bm-perf-card-value-row">
              <div className="bm-perf-card-value">
                {snap.webVitals.interactionCount > 0 ? formatMs(snap.webVitals.inpMaxMs) : "0ms"}
              </div>
              {inpDelta && (
                <span className="bm-perf-delta" data-delta-tone={inpDelta.tone} data-testid="perf-card-delta">
                  {inpDelta.label}
                </span>
              )}
            </div>
            <div className="bm-perf-card-sub">
              P95 {formatMs(snap.webVitals.inpP95Ms)} · {snap.webVitals.interactionCount}x
            </div>
          </div>

          <div className="bm-perf-card">
            <div className="bm-perf-card-head">
              <span className="bm-perf-card-label">CLS</span>
              <span className="bm-perf-badge" data-rating={clsRating}>
                {ratingLabel(clsRating, t)}
              </span>
            </div>
            <div className="bm-perf-card-value">{snap.webVitals.cls.toFixed(3)}</div>
            <div
              className="bm-perf-card-sub"
              title={
                snap.webVitals.clsElement
                  ? t(`最大偏移节点: ${snap.webVitals.clsElement}`, `Top shift node: ${snap.webVitals.clsElement}`)
                  : undefined
              }
            >
              {snap.webVitals.cls > 0.1 && snap.webVitals.clsElement
                ? snap.webVitals.clsElement
                : t("目标 ≤ 0.10", "Target ≤ 0.10")}
            </div>
          </div>

          <div className="bm-perf-card">
            <div className="bm-perf-card-head">
              <span className="bm-perf-card-label">{paint.hidden ? t("可见后 FCP", "Visible → FCP") : "FCP"}</span>
              <span className="bm-perf-badge" data-rating={fcpRating}>
                {ratingLabel(fcpRating, t)}
              </span>
            </div>
            <div className="bm-perf-card-value-row">
              <div className="bm-perf-card-value">{formatMs(paint.fcpMs)}</div>
              {fcpDelta && (
                <span className="bm-perf-delta" data-delta-tone={fcpDelta.tone} data-testid="perf-card-delta">
                  {fcpDelta.label}
                </span>
              )}
            </div>
            <div className="bm-perf-card-sub">TTFB {formatMs(snap.webVitals.ttfbMs)}</div>
          </div>
        </div>

        <div className="bm-perf-runtime-strip">
          <div className="bm-perf-card">
            <div className="bm-perf-card-head">
              <span className="bm-perf-card-label">FPS</span>
              <span className="bm-perf-badge" data-rating={fpsRating}>
                {ratingLabel(fpsRating, t)}
              </span>
            </div>
            <div className="bm-perf-card-value">{snap.fps.currentFps}</div>
            <div className="bm-perf-card-sub">P95 {formatMs(snap.fps.p95FrameMs)}</div>
          </div>

          <div className="bm-perf-card">
            <div className="bm-perf-card-head">
              <span className="bm-perf-card-label">TBT</span>
              <span className="bm-perf-badge" data-rating={tbtRating}>
                {snap.longTasks.count} LT
              </span>
            </div>
            <div className="bm-perf-card-value-row">
              <div className="bm-perf-card-value">{Math.round(snap.longTasks.totalBlockingTimeMs)}ms</div>
              {tbtDelta && (
                <span className="bm-perf-delta" data-delta-tone={tbtDelta.tone} data-testid="perf-card-delta">
                  {tbtDelta.label}
                </span>
              )}
            </div>
            <div
              className="bm-perf-card-sub"
              title={
                snap.longTasks.session
                  ? t(
                      `近 ${snap.longTasks.windowSec ?? 60}s 峰值 ${formatMs(snap.longTasks.maxMs)} · 本次会话累计 ${snap.longTasks.session.count} 次 (${Math.round(snap.longTasks.session.totalBlockingTimeMs)}ms)`,
                      `Last ${snap.longTasks.windowSec ?? 60}s Max ${formatMs(snap.longTasks.maxMs)} · Session ${snap.longTasks.session.count} tasks (${Math.round(snap.longTasks.session.totalBlockingTimeMs)}ms)`,
                    )
                  : undefined
              }
            >
              {`${snap.longTasks.windowSec ?? 60}s · Max ${Math.round(snap.longTasks.maxMs)}ms`}
            </div>
          </div>

          <div className="bm-perf-card">
            <div className="bm-perf-card-head">
              <span className="bm-perf-card-label">DOM</span>
            </div>
            <div className="bm-perf-card-value-row">
              <div className="bm-perf-card-value">{snap.runtime.domNodes.toLocaleString()}</div>
              {domDelta && (
                <span className="bm-perf-delta" data-delta-tone={domDelta.tone} data-testid="perf-card-delta">
                  {domDelta.label}
                </span>
              )}
            </div>
            <div className="bm-perf-card-sub">{t("活动节点", "Live nodes")}</div>
          </div>

          <div className="bm-perf-card">
            <div className="bm-perf-card-head">
              <span className="bm-perf-card-label">JS Heap</span>
            </div>
            <div className="bm-perf-card-value-row">
              <div className="bm-perf-card-value">
                {snap.runtime.jsHeapUsedMB !== null ? `${snap.runtime.jsHeapUsedMB.toFixed(1)}M` : "—"}
              </div>
              {heapDelta && (
                <span className="bm-perf-delta" data-delta-tone={heapDelta.tone} data-testid="perf-card-delta">
                  {heapDelta.label}
                </span>
              )}
            </div>
            <div className="bm-perf-card-sub">
              {snap.runtime.jsHeapTotalMB !== null
                ? `/ ${snap.runtime.jsHeapTotalMB.toFixed(0)} MB`
                : t("按需采样", "On-demand")}
            </div>
          </div>
        </div>

        <section className="bm-perf-section bm-perf-longtask-section" aria-label={t("近期主线程长任务", "Recent Long Tasks")}>
          <div className="bm-perf-section-head">
            <span className="bm-perf-section-title">
              <Cpu size={12} aria-hidden="true" />
              {t("主线程长任务 (>50ms)", "Main-Thread Long Tasks")}
            </span>
            <span className="bm-perf-section-meta">
              {t(`最近 ${Math.min(6, snap.longTasks.recent.length)} 条`, `Latest ${Math.min(6, snap.longTasks.recent.length)}`)}
            </span>
          </div>
          <div className="bm-perf-longtask-list">
            {snap.longTasks.recent.length === 0 && <span className="bm-perf-section-meta">{t("暂无长任务", "No recorded long tasks")}</span>}
            {/* Preserve the six display slots as new tasks shift the readings. */}
            {snap.longTasks.recent.slice(0, 6).map((item, rank) => (
              <span key={rank} className="bm-perf-lt-pill">
                {item.workspace} · {Math.round(item.duration)}ms @{(item.startTime / 1000).toFixed(1)}s
              </span>
            ))}
          </div>
        </section>

        <MemoBackendTelemetrySection
          t={t}
          pollIntervalMs={pollIntervalMs}
          selectedService={selectedService}
          onSelectService={handleSelectService}
          onRefresh={handleRefreshBackend}
          pollingBackend={pollingBackend}
          activeBackend={activeBackend}
          topRoutes={topRoutes}
          eventLoopRating={eventLoopRating}
        />

        <MemoApiWaterfallSection
          t={t}
          totalCalls={snap.api.totalCalls}
          p95DurationMs={snap.api.p95DurationMs}
          slowOver500msCount={snap.api.slowOver500msCount}
          recentCalls={snap.api.recent}
        />
      </div>

      <footer className="bm-perf-hud-footer">
        <span>{t("关闭面板后停止帧率采样和后端轮询", "Frame sampling and backend polling stop on close")}</span>
        <span>Alt+Shift+P · Esc</span>
      </footer>
    </aside>
  );
}
