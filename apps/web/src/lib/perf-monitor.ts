export const PERF_MONITOR_TOGGLE_EVENT = "betterme:toggle-perf-monitor";
export const PERF_MONITOR_OPEN_EVENT = "betterme:open-perf-monitor";
export const PERF_MONITOR_CLOSE_EVENT = "betterme:close-perf-monitor";
export const PERF_STATUS_EVENT = "betterme:perf-status";
export const PERF_BASELINE_STORAGE_KEY = "betterme.perf.baseline.v1";

export type PerfHealthStatus = "good" | "warn" | "bad";
export type PerfAlertSeverity = "warn" | "bad";

export interface PerfBudgetAlert {
  id: string;
  metric: string;
  value: number;
  budget: number;
  severity: PerfAlertSeverity;
  timestamp: string;
}

export interface PerfGuardrailSummary {
  status: PerfHealthStatus;
  alertCount: number;
  alerts: PerfBudgetAlert[];
}

export interface PerfBaselineSnapshot {
  version: 1;
  pinnedAt: string;
  workspace: string;
  lcpMs: number | null;
  inpMaxMs: number;
  cls: number;
  fcpMs: number | null;
  totalBlockingTimeMs: number;
  domNodes: number;
  jsHeapUsedMB: number | null;
}

export interface ServerTimingMetric {
  name: string;
  durMs: number | null;
  desc?: string;
}

export interface LongTaskRecord {
  startTime: number;
  duration: number;
  workspace: string;
}

export interface ApiCallMetric {
  id: number;
  timestamp: string;
  method: string;
  url: string;
  path: string;
  status: number;
  ok: boolean;
  durationMs: number;
  transferBytes: number | null;
  contentEncoding: string | null;
  serverTiming: ServerTimingMetric[];
  slow: boolean;
}

export interface PerfFpsMetrics {
  active: boolean;
  currentFps: number;
  avgFps: number;
  p95FrameMs: number;
  droppedOver20ms: number;
}

export interface FrontendPerfSnapshot {
  timestamp: string;
  workspace: string;
  isOpen: boolean;
  status: PerfHealthStatus;
  alertCount: number;
  alerts: PerfBudgetAlert[];
  guardrails: PerfGuardrailSummary;
  baseline: PerfBaselineSnapshot | null;
  webVitals: {
    ttfbMs: number | null;
    fcpMs: number | null;
    lcpMs: number | null;
    lcpElement: string;
    cls: number;
    clsElement?: string;
    inpMaxMs: number;
    inpP95Ms: number;
    interactionCount: number;
  };
  /**
   * `count`, `maxMs` and `totalBlockingTimeMs` cover the rolling
   * {@link PERF_LONG_TASK_WINDOW_MS} window so the HUD, budgets and auto-guard
   * describe current health instead of an ever-growing session sum.
   */
  longTasks: {
    count: number;
    maxMs: number;
    totalBlockingTimeMs: number;
    recent: LongTaskRecord[];
    windowSec?: number;
    session?: { count: number; maxMs: number; totalBlockingTimeMs: number };
  };
  runtime: {
    domNodes: number;
    jsHeapUsedMB: number | null;
    jsHeapTotalMB: number | null;
    jsHeapLimitMB: number | null;
  };
  fps: PerfFpsMetrics;
  api: {
    totalCalls: number;
    slowOver300msCount: number;
    slowOver500msCount: number;
    errorCount: number;
    p95DurationMs: number;
    recent: ApiCallMetric[];
  };
}

export interface BetterMePerfGlobal {
  getSnapshot: () => FrontendPerfSnapshot;
  open: () => void;
  close: () => void;
  toggle: () => void;
  isOpen: () => boolean;
  reset: () => void;
  pinBaseline: () => PerfBaselineSnapshot;
  clearBaseline: () => void;
  getBaseline: () => PerfBaselineSnapshot | null;
  subscribe: (listener: () => void) => () => void;
  recordApiMetric: (entry: Omit<ApiCallMetric, "id" | "slow"> & { slow?: boolean }) => void;
}

declare global {
  interface Window {
    __BETTERME_PERF__?: BetterMePerfGlobal;
  }
}

interface ChromeMemoryInfo {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

interface LayoutShiftEntry extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
  sources?: ReadonlyArray<{ node?: Node | null }>;
}

interface LcpEntry extends PerformanceEntry {
  element?: Element | null;
}

interface EventTimingEntry extends PerformanceEntry {
  interactionId?: number;
}

const MAX_LONG_TASKS = 30;
export const PERF_LONG_TASK_WINDOW_MS = 60_000;
/** Bounded so a pathological long-task storm cannot grow the window buffer unboundedly. */
const MAX_LONG_TASK_WINDOW_ENTRIES = 2_000;
const FPS_NOTIFY_INTERVAL_MS = 1_000;
const MAX_API_CALLS = 40;
const MAX_INTERACTIONS = 120;
const SLOW_API_THRESHOLD_MS = 300;
const GUARDRAIL_SLOW_API_MS = 500;

export const PERF_GUARDRAIL_BUDGETS = {
  fcpMs: 800,
  lcpMs: 1500,
  inpMaxMs: 200,
  cls: 0.1,
  maxLongTaskMs: 250,
  slowApiMs: GUARDRAIL_SLOW_API_MS,
} as const;

let installed = false;
let hudOpen = false;
let currentWorkspace = "resume";
let fcpMs: number | null = null;
let lcpMs: number | null = null;
let lcpElement = "";
let hiddenBootFallbackPending = false;
let hiddenBootFallbackScheduled = false;

function scheduleHiddenBootLcpFallback(): void {
  if (
    !hiddenBootFallbackPending ||
    hiddenBootFallbackScheduled ||
    lcpMs !== null ||
    typeof document === "undefined" ||
    document.visibilityState !== "visible"
  ) {
    return;
  }
  hiddenBootFallbackScheduled = true;
  const commitFallback = () => {
    hiddenBootFallbackPending = false;
    hiddenBootFallbackScheduled = false;
    if (lcpMs !== null || document.visibilityState !== "visible") return;
    lcpMs = round2(Math.max(fcpMs ?? 0, perfNow()));
    if (!lcpElement && typeof document.querySelector === "function") {
      const candidate = document.querySelector(".studio-workspace, .atlas-workspace, .os-window-content, main");
      const tag = formatElementTag(candidate);
      if (tag) lcpElement = tag;
    }
    emitStatusIfChanged();
    if (hudOpen) notifyListeners();
  };
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => requestAnimationFrame(commitFallback));
  } else {
    setTimeout(commitFallback, 32);
  }
}

let clsMaxSessionValue = 0;
let clsSessionValue = 0;
let clsSessionFirstTs = 0;
let clsSessionPrevTs = 0;
let clsLargestShiftValue = 0;
let clsElement = "";

let longTaskCount = 0;
let longTaskMaxMs = 0;
let totalBlockingTimeMs = 0;
const longTaskBuffer: LongTaskRecord[] = [];
/** Rolling window of `[endTime, duration]` pairs (performance.now() timeline). */
const longTaskWindow: Array<[number, number]> = [];

const interactionDurations: number[] = [];

let nextApiId = 1;
let totalApiCalls = 0;
let slowApiCount = 0;
let slowApiOver500Count = 0;
let maxApiDurationMs = 0;
let errorApiCount = 0;
const apiCallBuffer: ApiCallMetric[] = [];

let fpsRafId: number | null = null;
let fpsLastTs = 0;
let fpsLastNotifyTs = 0;
const frameDurations: number[] = [];

let pinnedBaseline: PerfBaselineSnapshot | null = null;
let lastEmittedStatus: PerfHealthStatus = "good";
let lastEmittedAlertCount = 0;
const alertTimestamps = new Map<string, string>();

const listeners = new Set<() => void>();
let hudNotifyTimer: ReturnType<typeof setTimeout> | null = null;
let cachedDomNodes = 0;
let cachedDomNodesTs = 0;

function clearScheduledHudNotify() {
  if (hudNotifyTimer !== null) {
    clearTimeout(hudNotifyTimer);
    hudNotifyTimer = null;
  }
}

function notifyListeners() {
  clearScheduledHudNotify();
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* Listener errors must never disrupt application execution. */
    }
  }
}

/**
 * Coalesces high-frequency observer/network callbacks while the HUD is open so
 * bursts of longtasks, layout-shifts, or API calls never trigger synchronous
 * cascading React re-renders on the main thread.
 */
function scheduleHudNotify() {
  if (hudNotifyTimer !== null) return;
  hudNotifyTimer = setTimeout(() => {
    hudNotifyTimer = null;
    notifyListeners();
  }, 180);
}

function isInternalPerfTelemetryPath(path: string): boolean {
  return (
    path.startsWith("/api/v1/agent/perf") ||
    path.startsWith("/api/v1/jobs/perf") ||
    path.startsWith("/api/v1/perf") ||
    path.startsWith("/__better-me/dev/local-job-index")
  );
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function perfNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

/**
 * Drops entries that ended before the rolling window (in place) and summarises the rest.
 * Entries are `[endTime, durationMs]` pairs appended in observation order.
 */
export function summarizeLongTaskWindow(
  entries: Array<[number, number]>,
  now: number,
  windowMs = PERF_LONG_TASK_WINDOW_MS,
): { count: number; maxMs: number; totalBlockingTimeMs: number } {
  const cutoff = now - windowMs;
  let drop = 0;
  while (drop < entries.length && entries[drop]![0] < cutoff) drop++;
  if (drop > 0) entries.splice(0, drop);
  let maxMs = 0;
  let tbt = 0;
  for (const [, duration] of entries) {
    if (duration > maxMs) maxMs = duration;
    tbt += Math.max(0, duration - 50);
  }
  return { count: entries.length, maxMs: round2(maxMs), totalBlockingTimeMs: round2(tbt) };
}

function pruneLongTaskWindow(now = perfNow()): void {
  summarizeLongTaskWindow(longTaskWindow, now);
}

function readLongTaskWindow(now = perfNow()): { count: number; maxMs: number; totalBlockingTimeMs: number } {
  return summarizeLongTaskWindow(longTaskWindow, now);
}

/** Shifts caused by the HUD repainting its own sections must not count against the page. */
export function isPerfHudLayoutShift(entry: Pick<LayoutShiftEntry, "sources">): boolean {
  const sources = entry.sources;
  if (!sources || sources.length === 0) return false;
  for (const source of sources) {
    const node = source.node;
    if (!node) return false;
    const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (!element || typeof element.closest !== "function" || !element.closest(".bm-perf-hud")) return false;
  }
  return true;
}

function computePercentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round2(sorted[index] ?? 0);
}

function readStoredBaseline(): PerfBaselineSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PERF_BASELINE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as Partial<PerfBaselineSnapshot>;
    if (
      candidate.version !== 1 ||
      typeof candidate.pinnedAt !== "string" ||
      typeof candidate.workspace !== "string" ||
      typeof candidate.inpMaxMs !== "number" ||
      typeof candidate.cls !== "number" ||
      typeof candidate.totalBlockingTimeMs !== "number" ||
      typeof candidate.domNodes !== "number"
    ) {
      return null;
    }
    return {
      version: 1,
      pinnedAt: candidate.pinnedAt,
      workspace: candidate.workspace,
      lcpMs: typeof candidate.lcpMs === "number" && Number.isFinite(candidate.lcpMs) ? candidate.lcpMs : null,
      inpMaxMs: candidate.inpMaxMs,
      cls: candidate.cls,
      fcpMs: typeof candidate.fcpMs === "number" && Number.isFinite(candidate.fcpMs) ? candidate.fcpMs : null,
      totalBlockingTimeMs: candidate.totalBlockingTimeMs,
      domNodes: candidate.domNodes,
      jsHeapUsedMB:
        typeof candidate.jsHeapUsedMB === "number" && Number.isFinite(candidate.jsHeapUsedMB)
          ? candidate.jsHeapUsedMB
          : null,
    };
  } catch {
    return null;
  }
}

function resolveAlertTimestamp(id: string): string {
  const existing = alertTimestamps.get(id);
  if (existing) return existing;
  const created = new Date().toISOString();
  alertTimestamps.set(id, created);
  return created;
}

function evaluateGuardrails(): PerfGuardrailSummary {
  const alerts: PerfBudgetAlert[] = [];
  const activeIds = new Set<string>();

  if (fcpMs !== null && fcpMs >= PERF_GUARDRAIL_BUDGETS.fcpMs) {
    activeIds.add("fcp");
    alerts.push({
      id: "fcp",
      metric: "FCP",
      value: round2(fcpMs),
      budget: PERF_GUARDRAIL_BUDGETS.fcpMs,
      severity: fcpMs >= 1800 ? "bad" : "warn",
      timestamp: resolveAlertTimestamp("fcp"),
    });
  }

  if (lcpMs !== null && lcpMs >= PERF_GUARDRAIL_BUDGETS.lcpMs) {
    activeIds.add("lcp");
    alerts.push({
      id: "lcp",
      metric: "LCP",
      value: round2(lcpMs),
      budget: PERF_GUARDRAIL_BUDGETS.lcpMs,
      severity: lcpMs >= 2500 ? "bad" : "warn",
      timestamp: resolveAlertTimestamp("lcp"),
    });
  }

  const inpMaxMs = interactionDurations.length > 0 ? round2(Math.max(...interactionDurations)) : 0;
  if (interactionDurations.length > 0 && inpMaxMs > PERF_GUARDRAIL_BUDGETS.inpMaxMs) {
    activeIds.add("inp");
    alerts.push({
      id: "inp",
      metric: "INP",
      value: inpMaxMs,
      budget: PERF_GUARDRAIL_BUDGETS.inpMaxMs,
      severity: inpMaxMs > 500 ? "bad" : "warn",
      timestamp: resolveAlertTimestamp("inp"),
    });
  }

  const clsRounded = Math.round(clsMaxSessionValue * 10000) / 10000;
  if (clsRounded > PERF_GUARDRAIL_BUDGETS.cls) {
    activeIds.add("cls");
    alerts.push({
      id: "cls",
      metric: "CLS",
      value: clsRounded,
      budget: PERF_GUARDRAIL_BUDGETS.cls,
      severity: clsRounded > 0.25 ? "bad" : "warn",
      timestamp: resolveAlertTimestamp("cls"),
    });
  }

  const windowLongTaskMaxMs = readLongTaskWindow().maxMs;
  if (windowLongTaskMaxMs >= PERF_GUARDRAIL_BUDGETS.maxLongTaskMs) {
    activeIds.add("longtask");
    alerts.push({
      id: "longtask",
      metric: "Max Long Task",
      value: windowLongTaskMaxMs,
      budget: PERF_GUARDRAIL_BUDGETS.maxLongTaskMs,
      severity: windowLongTaskMaxMs >= 400 ? "bad" : "warn",
      timestamp: resolveAlertTimestamp("longtask"),
    });
  }

  if (slowApiOver500Count > 0 && maxApiDurationMs > PERF_GUARDRAIL_BUDGETS.slowApiMs) {
    activeIds.add("slow-api");
    alerts.push({
      id: "slow-api",
      metric: "Slow API",
      value: round2(maxApiDurationMs),
      budget: PERF_GUARDRAIL_BUDGETS.slowApiMs,
      severity: maxApiDurationMs >= 1200 ? "bad" : "warn",
      timestamp: resolveAlertTimestamp("slow-api"),
    });
  }

  for (const key of alertTimestamps.keys()) {
    if (!activeIds.has(key)) {
      alertTimestamps.delete(key);
    }
  }

  const alertCount = alerts.length;
  const status: PerfHealthStatus =
    alertCount === 0 ? "good" : alerts.some(item => item.severity === "bad") ? "bad" : "warn";

  return { status, alertCount, alerts };
}

function emitStatusIfChanged(): PerfGuardrailSummary {
  const summary = evaluateGuardrails();
  if (summary.status !== lastEmittedStatus || summary.alertCount !== lastEmittedAlertCount) {
    lastEmittedStatus = summary.status;
    lastEmittedAlertCount = summary.alertCount;
    if (
      typeof window !== "undefined" &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      try {
        window.dispatchEvent(
          new CustomEvent(PERF_STATUS_EVENT, {
            detail: { status: summary.status, alertCount: summary.alertCount },
          }),
        );
      } catch {
        /* Never disrupt app execution if synthetic DOM lacks CustomEvent support. */
      }
    }
  }
  return summary;
}

export function parseServerTimingHeader(raw: string | null | undefined): ServerTimingMetric[] {
  if (!raw || !raw.trim()) return [];
  const metrics: ServerTimingMetric[] = [];
  for (const chunk of raw.split(",")) {
    const parts = chunk
      .split(";")
      .map(part => part.trim())
      .filter(Boolean);
    const name = parts[0];
    if (!name) continue;
    let durMs: number | null = null;
    let desc: string | undefined;
    for (let i = 1; i < parts.length; i++) {
      const token = parts[i]!;
      const eq = token.indexOf("=");
      if (eq === -1) continue;
      const key = token.slice(0, eq).trim().toLowerCase();
      const val = token.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1");
      if (key === "dur") {
        const parsed = Number(val);
        if (Number.isFinite(parsed)) durMs = round2(parsed);
      } else if (key === "desc" && val) {
        desc = val;
      }
    }
    metrics.push({ name, durMs, ...(desc ? { desc } : {}) });
  }
  return metrics;
}

function formatElementTag(el: Element | null | undefined): string {
  if (!el) return "";
  const id = el.id ? `#${el.id.slice(0, 18)}` : "";
  if (id) return id;
  if (typeof el.className === "string" && el.className.trim()) {
    const tokens = el.className.trim().split(/\s+/);
    const primary = tokens.find(tok => tok !== "os-window") ?? tokens[0]!;
    return `.${primary.slice(0, 18)}`;
  }
  return (el.tagName || "NODE").toLowerCase();
}

function readNavigationTtfbMs(): number | null {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") return null;
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (!nav) return null;
    const delta = nav.responseStart - nav.requestStart;
    if (Number.isFinite(delta) && delta >= 0) return round2(delta);
    if (Number.isFinite(nav.responseStart) && nav.responseStart >= 0) return round2(nav.responseStart);
  } catch {
    /* Ignore unsupported environments. */
  }
  return null;
}

function readMemorySnapshot(): {
  jsHeapUsedMB: number | null;
  jsHeapTotalMB: number | null;
  jsHeapLimitMB: number | null;
} {
  if (typeof performance === "undefined") {
    return { jsHeapUsedMB: null, jsHeapTotalMB: null, jsHeapLimitMB: null };
  }
  const mem = (performance as Performance & { memory?: ChromeMemoryInfo }).memory;
  if (!mem || typeof mem.usedJSHeapSize !== "number") {
    return { jsHeapUsedMB: null, jsHeapTotalMB: null, jsHeapLimitMB: null };
  }
  return {
    jsHeapUsedMB: round2(mem.usedJSHeapSize / (1024 * 1024)),
    jsHeapTotalMB: round2(mem.totalJSHeapSize / (1024 * 1024)),
    jsHeapLimitMB: round2(mem.jsHeapSizeLimit / (1024 * 1024)),
  };
}

function computeFpsSnapshot(): PerfFpsMetrics {
  if (!hudOpen || frameDurations.length === 0) {
    return {
      active: hudOpen,
      currentFps: hudOpen ? 60 : 0,
      avgFps: 0,
      p95FrameMs: 0,
      droppedOver20ms: 0,
    };
  }
  const recent = frameDurations.slice(-15);
  const recentSum = recent.reduce((acc, d) => acc + d, 0);
  const totalSum = frameDurations.reduce((acc, d) => acc + d, 0);
  return {
    active: true,
    currentFps: recentSum > 0 ? Math.min(120, Math.round((recent.length * 1000) / recentSum)) : 60,
    avgFps: totalSum > 0 ? round2(Math.min(120, (frameDurations.length * 1000) / totalSum)) : 60,
    p95FrameMs: computePercentile(frameDurations, 95),
    droppedOver20ms: frameDurations.filter(d => d > 20).length,
  };
}

function stopFpsMeter() {
  if (fpsRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(fpsRafId);
  }
  fpsRafId = null;
  fpsLastTs = 0;
}

function startFpsMeter() {
  if (fpsRafId !== null || typeof window === "undefined" || typeof requestAnimationFrame !== "function") return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  frameDurations.length = 0;
  fpsLastTs = 0;
  fpsLastNotifyTs = 0;

  const tick = (now: number) => {
    if (!hudOpen) {
      fpsRafId = null;
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      fpsRafId = null;
      return;
    }
    if (fpsLastTs > 0) {
      const delta = now - fpsLastTs;
      if (delta > 0 && delta < 2000) {
        frameDurations.push(delta);
        if (frameDurations.length > 60) frameDurations.shift();
      }
    }
    fpsLastTs = now;
    if (now - fpsLastNotifyTs >= FPS_NOTIFY_INTERVAL_MS) {
      fpsLastNotifyTs = now;
      // Rolling long-task budgets can recover without a new observer event.
      emitStatusIfChanged();
      notifyListeners();
    }
    fpsRafId = requestAnimationFrame(tick);
  };
  fpsRafId = requestAnimationFrame(tick);
}

export function setPerfWorkspace(workspace: string): void {
  if (workspace && workspace !== currentWorkspace) {
    currentWorkspace = workspace;
    if (hudOpen) notifyListeners();
  }
}

export function recordApiMetric(entry: Omit<ApiCallMetric, "id" | "slow"> & { slow?: boolean }): void {
  // Exclude HUD's own telemetry & dev bootstrap polling so watching the HUD does not pollute API waterfall stats.
  if (isInternalPerfTelemetryPath(entry.path)) return;
  const durationMs = round2(entry.durationMs);
  const slow = entry.slow ?? durationMs > SLOW_API_THRESHOLD_MS;
  totalApiCalls += 1;
  if (slow) slowApiCount += 1;
  if (durationMs > GUARDRAIL_SLOW_API_MS) {
    slowApiOver500Count += 1;
    if (durationMs > maxApiDurationMs) maxApiDurationMs = durationMs;
  }
  if (!entry.ok || entry.status >= 400 || entry.status === 0) errorApiCount += 1;
  apiCallBuffer.unshift({
    ...entry,
    id: nextApiId++,
    durationMs,
    slow,
  });
  if (apiCallBuffer.length > MAX_API_CALLS) {
    apiCallBuffer.length = MAX_API_CALLS;
  }
  emitStatusIfChanged();
  if (hudOpen) scheduleHudNotify();
}

export function getPerfBaseline(): PerfBaselineSnapshot | null {
  return pinnedBaseline;
}

export function pinPerfBaseline(): PerfBaselineSnapshot {
  const snap = getPerfSnapshot();
  const next: PerfBaselineSnapshot = {
    version: 1,
    pinnedAt: new Date().toISOString(),
    workspace: snap.workspace,
    lcpMs: snap.webVitals.lcpMs,
    inpMaxMs: snap.webVitals.inpMaxMs,
    cls: snap.webVitals.cls,
    fcpMs: snap.webVitals.fcpMs,
    totalBlockingTimeMs: snap.longTasks.totalBlockingTimeMs,
    domNodes: snap.runtime.domNodes,
    jsHeapUsedMB: snap.runtime.jsHeapUsedMB,
  };
  pinnedBaseline = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(PERF_BASELINE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* Blocked storage still keeps the in-memory session baseline. */
    }
  }
  notifyListeners();
  return next;
}

export function clearPerfBaseline(): void {
  pinnedBaseline = null;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(PERF_BASELINE_STORAGE_KEY);
    } catch {
      /* Ignore storage restrictions. */
    }
  }
  notifyListeners();
}

export function getPerfSnapshot(): FrontendPerfSnapshot {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (
    typeof document !== "undefined" &&
    typeof document.getElementsByTagName === "function" &&
    (cachedDomNodesTs === 0 || now - cachedDomNodesTs >= 1_500)
  ) {
    cachedDomNodes = document.getElementsByTagName("*").length;
    cachedDomNodesTs = now;
  } else if (typeof document === "undefined" || typeof document.getElementsByTagName !== "function") {
    cachedDomNodes = 0;
  }
  const domNodes = cachedDomNodes;
  const memory = readMemorySnapshot();
  const inpMaxMs = interactionDurations.length > 0 ? round2(Math.max(...interactionDurations)) : 0;
  const inpP95Ms = computePercentile(interactionDurations, 95);
  const apiDurations = apiCallBuffer.map(item => item.durationMs);
  const guardrails = evaluateGuardrails();

  return {
    timestamp: new Date().toISOString(),
    workspace: currentWorkspace,
    isOpen: hudOpen,
    status: guardrails.status,
    alertCount: guardrails.alertCount,
    alerts: guardrails.alerts,
    guardrails,
    baseline: pinnedBaseline,
    webVitals: {
      ttfbMs: readNavigationTtfbMs(),
      fcpMs,
      lcpMs,
      lcpElement,
      cls: Math.round(clsMaxSessionValue * 10000) / 10000,
      ...(clsElement ? { clsElement } : {}),
      inpMaxMs,
      inpP95Ms,
      interactionCount: interactionDurations.length,
    },
    longTasks: {
      ...readLongTaskWindow(now),
      recent: [...longTaskBuffer],
      windowSec: PERF_LONG_TASK_WINDOW_MS / 1000,
      session: { count: longTaskCount, maxMs: longTaskMaxMs, totalBlockingTimeMs: round2(totalBlockingTimeMs) },
    },
    runtime: {
      domNodes,
      ...memory,
    },
    fps: computeFpsSnapshot(),
    api: {
      totalCalls: totalApiCalls,
      slowOver300msCount: slowApiCount,
      slowOver500msCount: slowApiOver500Count,
      errorCount: errorApiCount,
      p95DurationMs: computePercentile(apiDurations, 95),
      recent: [...apiCallBuffer],
    },
  };
}

export function resetPerfCounters(): void {
  clsMaxSessionValue = 0;
  clsSessionValue = 0;
  clsSessionFirstTs = 0;
  clsSessionPrevTs = 0;
  clsLargestShiftValue = 0;
  clsElement = "";
  longTaskCount = 0;
  longTaskMaxMs = 0;
  totalBlockingTimeMs = 0;
  longTaskBuffer.length = 0;
  longTaskWindow.length = 0;
  interactionDurations.length = 0;
  totalApiCalls = 0;
  slowApiCount = 0;
  slowApiOver500Count = 0;
  maxApiDurationMs = 0;
  errorApiCount = 0;
  apiCallBuffer.length = 0;
  frameDurations.length = 0;
  cachedDomNodesTs = 0;
  alertTimestamps.clear();
  emitStatusIfChanged();
  notifyListeners();
}

export function openPerfMonitor(): void {
  if (hudOpen) return;
  hudOpen = true;
  cachedDomNodesTs = 0;
  startFpsMeter();
  notifyListeners();
}

export function closePerfMonitor(): void {
  if (!hudOpen) return;
  hudOpen = false;
  clearScheduledHudNotify();
  stopFpsMeter();
  notifyListeners();
}

export function togglePerfMonitor(): void {
  if (hudOpen) closePerfMonitor();
  else openPerfMonitor();
}

export function isPerfMonitorOpen(): boolean {
  return hudOpen;
}

export function subscribePerfMonitor(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function shouldTrackApiUrl(rawUrl: string): boolean {
  return (
    rawUrl.includes("/api/") ||
    rawUrl.includes("/__better-me/") ||
    rawUrl.includes(":5178/") ||
    rawUrl.includes(":5179/")
  );
}

function extractPath(rawUrl: string): string {
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "http://localhost:5173";
    const parsed = new URL(rawUrl, base);
    return parsed.pathname + (parsed.search ? parsed.search.slice(0, 48) : "");
  } catch {
    return rawUrl.slice(0, 80);
  }
}

function installFetchInterceptor() {
  if (typeof window === "undefined" || typeof window.fetch !== "function") return;
  const originalFetch = window.fetch;
  if ((originalFetch as { __bmPerfWrapped?: boolean }).__bmPerfWrapped) return;

  const wrappedFetch: typeof fetch = async function (
    this: unknown,
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!shouldTrackApiUrl(rawUrl)) {
      return originalFetch.call(this, input, init);
    }
    const path = extractPath(rawUrl);
    if (isInternalPerfTelemetryPath(path)) {
      return originalFetch.call(this, input, init);
    }
    const method = (init?.method ?? (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET")).toUpperCase();
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      const response = await originalFetch.call(this, input, init);
      const durationMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
      const contentLength = response.headers.get("content-length");
      const transferBytes = contentLength !== null && /^\d+$/.test(contentLength) ? Number(contentLength) : null;
      const contentEncoding = response.headers.get("content-encoding");
      const serverTiming = parseServerTimingHeader(response.headers.get("server-timing"));
      recordApiMetric({
        timestamp: new Date().toISOString(),
        method,
        url: rawUrl,
        path,
        status: response.status,
        ok: response.ok,
        durationMs,
        transferBytes,
        contentEncoding,
        serverTiming,
      });
      return response;
    } catch (error) {
      const durationMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
      const isAbort = error instanceof DOMException && error.name === "AbortError";
      if (!isAbort) {
        recordApiMetric({
          timestamp: new Date().toISOString(),
          method,
          url: rawUrl,
          path,
          status: 0,
          ok: false,
          durationMs,
          transferBytes: null,
          contentEncoding: null,
          serverTiming: [],
        });
      }
      throw error;
    }
  };
  (wrappedFetch as { __bmPerfWrapped?: boolean }).__bmPerfWrapped = true;
  window.fetch = wrappedFetch;
}

function observeSafely(
  type: string,
  options: PerformanceObserverInit,
  handler: (entries: PerformanceEntryList) => void,
) {
  if (typeof PerformanceObserver === "undefined") return;
  try {
    const supported = PerformanceObserver.supportedEntryTypes;
    if (Array.isArray(supported) && !supported.includes(type)) return;
    const observer = new PerformanceObserver(list => {
      try {
        handler(list.getEntries());
      } catch {
        /* Never break app thread from telemetry observer. */
      }
    });
    observer.observe({ type, ...options });
  } catch {
    /* Unsupported observer type in test/browser environment — safe no-op. */
  }
}

export function installPerfMonitor(): BetterMePerfGlobal {
  const api: BetterMePerfGlobal = {
    getSnapshot: getPerfSnapshot,
    open: openPerfMonitor,
    close: closePerfMonitor,
    toggle: togglePerfMonitor,
    isOpen: isPerfMonitorOpen,
    reset: resetPerfCounters,
    pinBaseline: pinPerfBaseline,
    clearBaseline: clearPerfBaseline,
    getBaseline: getPerfBaseline,
    subscribe: subscribePerfMonitor,
    recordApiMetric,
  };

  if (typeof window === "undefined") {
    return api;
  }

  pinnedBaseline = readStoredBaseline();
  window.__BETTERME_PERF__ = api;
  if (lcpMs === null && typeof document !== "undefined" && document.visibilityState === "hidden") {
    hiddenBootFallbackPending = true;
  }
  if (installed) return api;
  installed = true;

  installFetchInterceptor();

  observeSafely("paint", { buffered: true }, entries => {
    let changed = false;
    for (const entry of entries) {
      if (entry.name === "first-contentful-paint") {
        fcpMs = round2(entry.startTime);
        changed = true;
      }
    }
    if (changed) {
      emitStatusIfChanged();
      if (hudOpen) notifyListeners();
    }
    scheduleHiddenBootLcpFallback();
  });

  observeSafely("largest-contentful-paint", { buffered: true }, entries => {
    for (const entry of entries as LcpEntry[]) {
      lcpMs = round2(entry.startTime);
      hiddenBootFallbackPending = false;
      const tag = formatElementTag(entry.element);
      if (tag) lcpElement = tag;
    }
    emitStatusIfChanged();
    if (hudOpen) notifyListeners();
  });

  observeSafely("layout-shift", { buffered: true }, entries => {
    let updatedMax = false;
    for (const entry of entries as LayoutShiftEntry[]) {
      if (entry.hadRecentInput || typeof entry.value !== "number" || isPerfHudLayoutShift(entry)) continue;
      if (
        clsSessionValue > 0 &&
        entry.startTime - clsSessionPrevTs < 1000 &&
        entry.startTime - clsSessionFirstTs < 5000
      ) {
        clsSessionValue += entry.value;
      } else {
        clsSessionFirstTs = entry.startTime;
        clsSessionValue = entry.value;
      }
      clsSessionPrevTs = entry.startTime;
      if (entry.value > clsLargestShiftValue && entry.sources?.length) {
        for (const source of entry.sources) {
          const node = source.node;
          const el = node && node.nodeType === 1 ? (node as Element) : node?.parentElement;
          const tag = formatElementTag(el);
          if (tag) {
            clsLargestShiftValue = entry.value;
            clsElement = tag;
            break;
          }
        }
      }
      if (clsSessionValue > clsMaxSessionValue) {
        clsMaxSessionValue = clsSessionValue;
        updatedMax = true;
      }
    }
    if (updatedMax) {
      emitStatusIfChanged();
      if (hudOpen) scheduleHudNotify();
    }
  });

  observeSafely("longtask", { buffered: true }, entries => {
    for (const entry of entries) {
      const dur = round2(entry.duration);
      longTaskCount += 1;
      if (dur > longTaskMaxMs) longTaskMaxMs = dur;
      totalBlockingTimeMs += Math.max(0, dur - 50);
      longTaskWindow.push([entry.startTime + entry.duration, dur]);
      longTaskBuffer.unshift({
        startTime: round2(entry.startTime),
        duration: dur,
        workspace: currentWorkspace,
      });
      if (longTaskBuffer.length > MAX_LONG_TASKS) {
        longTaskBuffer.length = MAX_LONG_TASKS;
      }
    }
    pruneLongTaskWindow();
    if (longTaskWindow.length > MAX_LONG_TASK_WINDOW_ENTRIES) {
      longTaskWindow.splice(0, longTaskWindow.length - MAX_LONG_TASK_WINDOW_ENTRIES);
    }
    emitStatusIfChanged();
    if (hudOpen) scheduleHudNotify();
  });

  observeSafely("event", { buffered: true, durationThreshold: 16 } as PerformanceObserverInit, entries => {
    let recorded = false;
    for (const entry of entries as EventTimingEntry[]) {
      const isDiscrete =
        (typeof entry.interactionId === "number" && entry.interactionId > 0) ||
        entry.name === "click" ||
        entry.name === "keydown" ||
        entry.name === "keyup" ||
        entry.name === "pointerdown" ||
        entry.name === "pointerup" ||
        entry.name === "input";
      if (!isDiscrete) continue;
      interactionDurations.push(round2(entry.duration));
      if (interactionDurations.length > MAX_INTERACTIONS) {
        interactionDurations.shift();
      }
      recorded = true;
    }
    if (recorded) {
      emitStatusIfChanged();
      if (hudOpen) scheduleHudNotify();
    }
  });

  const onToggle = () => togglePerfMonitor();
  const onOpen = () => openPerfMonitor();
  const onClose = () => closePerfMonitor();
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.altKey &&
      event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (event.code === "KeyP" || event.key.toLowerCase() === "p")
    ) {
      event.preventDefault();
      togglePerfMonitor();
    }
  };
  const onVisibility = () => {
    if (typeof document === "undefined") return;
    if (document.visibilityState === "hidden") {
      stopFpsMeter();
    } else {
      scheduleHiddenBootLcpFallback();
      if (hudOpen) startFpsMeter();
    }
  };

  window.addEventListener(PERF_MONITOR_TOGGLE_EVENT, onToggle);
  window.addEventListener(PERF_MONITOR_OPEN_EVENT, onOpen);
  window.addEventListener(PERF_MONITOR_CLOSE_EVENT, onClose);
  window.addEventListener("keydown", onKeyDown);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
  }

  return api;
}
