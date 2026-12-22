import { projectPerfLongFrame, type PerfLongFrame } from "./perf-long-frame";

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
  paintClock?: "visible";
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

export interface PerfLayoutShiftAttribution {
  startTimeMs: number;
  score: number;
  node?: string;
  dx?: number;
  dy?: number;
  hasHudSource?: true;
}

interface PerfLayoutShiftWindow {
  count: number;
  topShift: PerfLayoutShiftAttribution;
  /** Largest attributable shift in this same window, when the peak has no node. */
  attributedShift?: PerfLayoutShiftAttribution;
}

export interface PerfInteractionAttribution {
  startTimeMs?: number;
  durationMs: number;
  event: string;
  target?: string;
  inputDelayMs?: number;
  handlerMs?: number;
  presentationDelayMs?: number;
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
  diagnostics?: {
    timeOriginMs: number | null;
    requestStartMs: number | null;
    responseStartMs: number | null;
    initialVisibility: DocumentVisibilityState | null;
    initialVisibilitySource: "browser" | "monitor" | null;
    firstVisibleMs: number | null;
    lcpSource: "native" | "visibility-estimate" | null;
    longFrames: PerfLongFrame[];
    peakLayoutShift?: PerfLayoutShiftWindow;
    peakRequest?: Pick<ApiCallMetric, "method" | "path" | "timestamp" | "durationMs"> & { serverAppMs?: number };
    worstInteraction?: PerfInteractionAttribution;
  };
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
  sources?: ReadonlyArray<{
    node?: Node | null;
    previousRect?: Pick<DOMRectReadOnly, "x" | "y">;
    currentRect?: Pick<DOMRectReadOnly, "x" | "y">;
  }>;
}

interface LcpEntry extends PerformanceEntry {
  element?: Element | null;
}

interface EventTimingEntry extends PerformanceEntry {
  interactionId?: number;
  processingStart?: number;
  processingEnd?: number;
  target?: Node | null;
}

const MAX_LONG_TASKS = 30;
const MAX_LONG_FRAMES = 12;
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
let lcpSource: NonNullable<FrontendPerfSnapshot["diagnostics"]>["lcpSource"] = null;
let initialVisibility: DocumentVisibilityState | null = null;
let nativeInitialVisibility: DocumentVisibilityState | null = null;
let firstVisibleMs: number | null = null;
let nativeFirstVisibleMs: number | null = null;
const longFrames: PerfLongFrame[] = [];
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
    lcpSource = "visibility-estimate";
    if (!lcpElement && typeof document.querySelector === "function") {
      const candidate = document.querySelector(".studio-workspace, .atlas-workspace, .os-window-content, main");
      const tag = formatElementTag(candidate);
      if (tag) lcpElement = tag;
    }
    emitStatusIfChanged();
    scheduleHudNotify();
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
let clsSessionCount = 0;
let clsSessionTopShift: PerfLayoutShiftAttribution | undefined;
let clsSessionAttributedShift: PerfLayoutShiftAttribution | undefined;
let clsPeakShift: PerfLayoutShiftWindow | undefined;

let longTaskCount = 0;
let longTaskMaxMs = 0;
let totalBlockingTimeMs = 0;
const longTaskBuffer: LongTaskRecord[] = [];
/** Rolling window of `[endTime, duration]` pairs (performance.now() timeline). */
const longTaskWindow: Array<[number, number]> = [];
let longTaskSummary: ReturnType<typeof summarizeLongTaskWindow> | undefined;
let longTaskSummaryExpiresAt = 0;

const interactions = new Map<number, PerfInteractionAttribution>();
let nextFallbackInteractionId = -1;
let interactionSeq = 0;
let cachedInteractionSeq = -1;
let cachedInpMaxMs = 0;
let cachedInpP95Ms = 0;
let cachedWorstInteraction: PerfInteractionAttribution | undefined;

let nextApiId = 1;
let totalApiCalls = 0;
let slowApiCount = 0;
let slowApiOver500Count = 0;
let peakRequest: NonNullable<FrontendPerfSnapshot["diagnostics"]>["peakRequest"];
let errorApiCount = 0;
const apiCallBuffer: ApiCallMetric[] = [];
let apiSeq = 0;
let cachedApiSeq = -1;
let cachedApiP95Ms = 0;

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
// Only published samples are shared. Explicit exports and baseline captures still read fresh metrics.
let publishedHudSnapshot: FrontendPerfSnapshot | null = null;
export function getPublishedHudSnapshot(): FrontendPerfSnapshot | null {
  if (!hudOpen) return null;
  return publishedHudSnapshot ??= getPerfSnapshot();
}

let cachedDomNodes = 0;
let cachedDomNodesTs = 0;

function clearScheduledHudNotify() {
  if (hudNotifyTimer !== null) {
    clearTimeout(hudNotifyTimer);
    hudNotifyTimer = null;
  }
}

function notifyListeners() {
  publishedHudSnapshot = null;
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
function scheduleHudNotify(delayMs = 500) {
  if (!hudOpen || fpsRafId !== null || hudNotifyTimer !== null || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
  hudNotifyTimer = setTimeout(() => {
    hudNotifyTimer = null;
    notifyListeners();
  }, delayMs);
}

function getInteractionMetrics(): { inpMaxMs: number; inpP95Ms: number } {
  if (cachedInteractionSeq === interactionSeq) {
    return { inpMaxMs: cachedInpMaxMs, inpP95Ms: cachedInpP95Ms };
  }
  cachedInteractionSeq = interactionSeq;
  const durations: number[] = [];
  cachedWorstInteraction = undefined;
  for (const sample of interactions.values()) {
    durations.push(sample.durationMs);
    if (!cachedWorstInteraction || sample.durationMs > cachedWorstInteraction.durationMs) cachedWorstInteraction = sample;
  }
  cachedInpMaxMs = cachedWorstInteraction?.durationMs ?? 0;
  cachedInpP95Ms = computePercentile(durations, 95);
  return { inpMaxMs: cachedInpMaxMs, inpP95Ms: cachedInpP95Ms };
}

function getApiP95DurationMs(): number {
  if (cachedApiSeq === apiSeq) {
    return cachedApiP95Ms;
  }
  cachedApiSeq = apiSeq;
  cachedApiP95Ms = computePercentile(apiCallBuffer.map(item => item.durationMs), 95);
  return cachedApiP95Ms;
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

function readLongTaskWindow(now = perfNow()): ReturnType<typeof summarizeLongTaskWindow> {
  if (!longTaskSummary || now > longTaskSummaryExpiresAt) {
    longTaskSummary = summarizeLongTaskWindow(longTaskWindow, now);
    const oldest = longTaskWindow[0];
    longTaskSummaryExpiresAt = oldest ? oldest[0] + PERF_LONG_TASK_WINDOW_MS : Infinity;
  }
  return longTaskSummary;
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
      ...(candidate.paintClock === "visible" ? { paintClock: "visible" as const } : {}),
      pinnedAt: candidate.pinnedAt,
      workspace: candidate.workspace,
      lcpMs: candidate.paintClock === "visible" && typeof candidate.lcpMs === "number" && Number.isFinite(candidate.lcpMs) ? candidate.lcpMs : null,
      inpMaxMs: candidate.inpMaxMs,
      cls: candidate.cls,
      fcpMs: candidate.paintClock === "visible" && typeof candidate.fcpMs === "number" && Number.isFinite(candidate.fcpMs) ? candidate.fcpMs : null,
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

// Keep native entries navigation-relative in exports. A tab opened in the
// background only starts spending its user-visible budget when first shown.
export function visiblePaintTimings(
  paint: Pick<FrontendPerfSnapshot["webVitals"], "fcpMs" | "lcpMs">,
  visibility?: Pick<NonNullable<FrontendPerfSnapshot["diagnostics"]>, "initialVisibility" | "firstVisibleMs">,
) {
  const hidden = visibility?.initialVisibility === "hidden";
  const origin = hidden ? visibility.firstVisibleMs : 0;
  const elapsed = (time: number | null) => time === null || origin == null ? null : round2(Math.max(0, time - origin));
  return { hidden, fcpMs: elapsed(paint.fcpMs), lcpMs: elapsed(paint.lcpMs) };
}

function evaluateGuardrails(): PerfGuardrailSummary {
  const paint = visiblePaintTimings({ fcpMs, lcpMs }, {
    initialVisibility: nativeInitialVisibility ?? initialVisibility,
    firstVisibleMs: nativeFirstVisibleMs ?? firstVisibleMs,
  });
  const alerts: PerfBudgetAlert[] = [];
  const activeIds = new Set<string>();

  if (paint.fcpMs !== null && paint.fcpMs >= PERF_GUARDRAIL_BUDGETS.fcpMs) {
    activeIds.add("fcp");
    alerts.push({
      id: "fcp",
      metric: "FCP",
      value: round2(paint.fcpMs),
      budget: PERF_GUARDRAIL_BUDGETS.fcpMs,
      severity: paint.fcpMs >= 1800 ? "bad" : "warn",
      timestamp: resolveAlertTimestamp("fcp"),
    });
  }

  if (lcpSource === "native" && paint.lcpMs !== null && paint.lcpMs >= PERF_GUARDRAIL_BUDGETS.lcpMs) {
    activeIds.add("lcp");
    alerts.push({
      id: "lcp",
      metric: "LCP",
      value: round2(paint.lcpMs),
      budget: PERF_GUARDRAIL_BUDGETS.lcpMs,
      severity: paint.lcpMs >= 2500 ? "bad" : "warn",
      timestamp: resolveAlertTimestamp("lcp"),
    });
  }

  const { inpMaxMs } = getInteractionMetrics();
  if (interactions.size > 0 && inpMaxMs > PERF_GUARDRAIL_BUDGETS.inpMaxMs) {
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

  if (peakRequest) {
    activeIds.add("slow-api");
    alerts.push({
      id: "slow-api",
      metric: "Slow API",
      value: peakRequest.durationMs,
      budget: PERF_GUARDRAIL_BUDGETS.slowApiMs,
      severity: peakRequest.durationMs >= 1200 ? "bad" : "warn",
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
  if (typeof el.className === "string" && el.className.trim()) {
    const primary = el.className.trim().split(/\s+/).find(token => token !== "os-window" && /^[\w-]+$/.test(token));
    if (primary) return `.${primary.slice(0, 64)}`;
  }
  if (/^[\w-]{1,48}$/.test(el.id)) return `#${el.id}`;
  return (el.tagName || "NODE").toLowerCase();
}

function describeLayoutShift(entry: LayoutShiftEntry): PerfLayoutShiftAttribution {
  const attribution: PerfLayoutShiftAttribution = { startTimeMs: round2(entry.startTime), score: entry.value };
  for (const source of entry.sources ?? []) {
    const node = source.node;
    const element = node?.nodeType === 1 ? node as Element : node?.parentElement;
    if (element?.closest(".bm-perf-hud")) {
      attribution.hasHudSource = true;
      continue;
    }
    if (attribution.node) continue;
    const tag = formatElementTag(element);
    if (!tag) continue;
    attribution.node = tag;
    if (source.previousRect && source.currentRect) {
      attribution.dx = Math.round(source.currentRect.x - source.previousRect.x);
      attribution.dy = Math.round(source.currentRect.y - source.previousRect.y);
    }
  }
  return attribution;
}

function describeInteraction(entry: EventTimingEntry, durationMs: number): PerfInteractionAttribution {
  const element = entry.target?.nodeType === 1 ? entry.target as Element : entry.target?.parentElement;
  const control = element?.closest("button, a[href], input, select, textarea, [role='button'], [role='tab'], [role='menuitem']");
  const tag = formatElementTag(control ?? element);
  const timing: PerfInteractionAttribution = { durationMs, event: entry.name, ...(tag ? { target: tag } : {}) };
  if (Number.isFinite(entry.startTime)) timing.startTimeMs = round2(entry.startTime);
  const { processingStart, processingEnd } = entry;
  if (typeof processingStart === "number" && typeof processingEnd === "number") {
    timing.inputDelayMs = round2(Math.max(0, processingStart - entry.startTime));
    timing.handlerMs = round2(Math.max(0, processingEnd - processingStart));
    timing.presentationDelayMs = round2(Math.max(0, entry.startTime + durationMs - processingEnd));
  }
  return timing;
}

function readNavigationTiming(): PerformanceNavigationTiming | undefined {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") return;
  try {
    return performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  } catch {
    return undefined;
  }
}

function readNavigationTtfbMs(nav: PerformanceNavigationTiming | undefined): number | null {
  if (!nav) return null;
  const delta = nav.responseStart - nav.requestStart;
  if (Number.isFinite(delta) && delta >= 0) return round2(delta);
  return Number.isFinite(nav.responseStart) && nav.responseStart >= 0 ? round2(nav.responseStart) : null;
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
  fpsLastNotifyTs = perfNow();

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
    if (!peakRequest || durationMs > peakRequest.durationMs) {
      const serverAppMs = entry.serverTiming.find(metric => metric.name === "app")?.durMs;
      peakRequest = {
        method: entry.method, path: entry.path.split(/[?#]/, 1)[0] ?? "", timestamp: entry.timestamp, durationMs,
        ...(serverAppMs != null ? { serverAppMs } : {}),
      };
    }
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
  apiSeq += 1;
  emitStatusIfChanged();
  scheduleHudNotify(500);
}

export function getPerfBaseline(): PerfBaselineSnapshot | null {
  return pinnedBaseline;
}

export function pinPerfBaseline(): PerfBaselineSnapshot {
  const snap = getPerfSnapshot();
  const paint = visiblePaintTimings(snap.webVitals, snap.diagnostics);
  const next: PerfBaselineSnapshot = {
    version: 1,
    paintClock: "visible",
    pinnedAt: new Date().toISOString(),
    workspace: snap.workspace,
    lcpMs: snap.diagnostics?.lcpSource === "visibility-estimate" ? null : paint.lcpMs,
    inpMaxMs: snap.webVitals.inpMaxMs,
    cls: snap.webVitals.cls,
    fcpMs: paint.fcpMs,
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
  const nav = readNavigationTiming();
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
  const { inpMaxMs, inpP95Ms } = getInteractionMetrics();
  const apiP95DurationMs = getApiP95DurationMs();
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
    diagnostics: {
      timeOriginMs: typeof performance !== "undefined" ? (performance.timeOrigin ?? null) : null,
      requestStartMs: nav?.requestStart ?? null,
      responseStartMs: nav?.responseStart ?? null,
      initialVisibility: nativeInitialVisibility ?? initialVisibility,
      initialVisibilitySource: nativeInitialVisibility !== null ? "browser" : initialVisibility !== null ? "monitor" : null,
      firstVisibleMs: nativeFirstVisibleMs ?? firstVisibleMs,
      lcpSource,
      longFrames: [...longFrames],
      ...(clsPeakShift ? { peakLayoutShift: clsPeakShift } : {}),
      ...(peakRequest ? { peakRequest } : {}),
      ...(cachedWorstInteraction ? { worstInteraction: cachedWorstInteraction } : {}),
    },
    webVitals: {
      ttfbMs: readNavigationTtfbMs(nav),
      fcpMs,
      lcpMs,
      lcpElement,
      cls: Math.round(clsMaxSessionValue * 10000) / 10000,
      ...(clsPeakShift?.topShift.node ? { clsElement: clsPeakShift.topShift.node } : {}),
      inpMaxMs,
      inpP95Ms,
      interactionCount: interactions.size,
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
      p95DurationMs: apiP95DurationMs,
      recent: [...apiCallBuffer],
    },
  };
}

export function resetPerfCounters(): void {
  clsMaxSessionValue = 0;
  clsSessionValue = 0;
  clsSessionFirstTs = 0;
  clsSessionPrevTs = 0;
  clsSessionCount = 0;
  clsSessionTopShift = undefined;
  clsSessionAttributedShift = undefined;
  clsPeakShift = undefined;
  longTaskCount = 0;
  longTaskMaxMs = 0;
  totalBlockingTimeMs = 0;
  longTaskBuffer.length = 0;
  longTaskWindow.length = 0;
  longTaskSummary = undefined;
  longFrames.length = 0;
  interactions.clear();
  interactionSeq += 1;
  totalApiCalls = 0;
  slowApiCount = 0;
  slowApiOver500Count = 0;
  peakRequest = undefined;
  errorApiCount = 0;
  apiCallBuffer.length = 0;
  apiSeq += 1;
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
  if (typeof document !== "undefined") initialVisibility = document.visibilityState;
  observeSafely("visibility-state", { buffered: true }, entries => {
    for (const entry of entries) {
      if (entry.startTime === 0 && (entry.name === "hidden" || entry.name === "visible")) nativeInitialVisibility = entry.name;
      if (entry.name === "visible") nativeFirstVisibleMs = Math.min(nativeFirstVisibleMs ?? Infinity, round2(entry.startTime));
    }
    emitStatusIfChanged();
    scheduleHudNotify();
  });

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
      scheduleHudNotify();
    }
    scheduleHiddenBootLcpFallback();
  });

  observeSafely("largest-contentful-paint", { buffered: true }, entries => {
    for (const entry of entries as LcpEntry[]) {
      lcpMs = round2(entry.startTime);
      lcpSource = "native";
      hiddenBootFallbackPending = false;
      const tag = formatElementTag(entry.element);
      if (tag) lcpElement = tag;
    }
    emitStatusIfChanged();
    scheduleHudNotify();
  });

  observeSafely("layout-shift", { buffered: true }, entries => {
    let updatedMax = false;
    for (const entry of entries as LayoutShiftEntry[]) {
      if (entry.hadRecentInput || !Number.isFinite(entry.value) || entry.value <= 0 || isPerfHudLayoutShift(entry)) continue;
      if (
        clsSessionValue > 0 &&
        entry.startTime - clsSessionPrevTs < 1000 &&
        entry.startTime - clsSessionFirstTs < 5000
      ) {
        clsSessionValue += entry.value;
      } else {
        clsSessionFirstTs = entry.startTime;
        clsSessionValue = entry.value;
        clsSessionCount = 0;
        clsSessionTopShift = undefined;
        clsSessionAttributedShift = undefined;
      }
      clsSessionPrevTs = entry.startTime;
      clsSessionCount += 1;
      if (!clsSessionAttributedShift || entry.value > clsSessionAttributedShift.score) {
        const shift = describeLayoutShift(entry);
        if (shift.node) clsSessionAttributedShift = shift;
        if (!clsSessionTopShift || entry.value > clsSessionTopShift.score) clsSessionTopShift = shift;
      }
      if (clsSessionTopShift && clsSessionValue > clsMaxSessionValue) {
        clsMaxSessionValue = clsSessionValue;
        clsPeakShift = {
          count: clsSessionCount, topShift: clsSessionTopShift,
          ...(!clsSessionTopShift.node && clsSessionAttributedShift ? { attributedShift: clsSessionAttributedShift } : {}),
        };
        updatedMax = true;
      }
    }
    if (updatedMax) {
      emitStatusIfChanged();
      scheduleHudNotify(1_000);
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
    longTaskSummary = undefined;
    if (longTaskWindow.length > MAX_LONG_TASK_WINDOW_ENTRIES) {
      longTaskWindow.splice(0, longTaskWindow.length - MAX_LONG_TASK_WINDOW_ENTRIES);
    }
    emitStatusIfChanged();
    scheduleHudNotify(1_000);
  });

  observeSafely("long-animation-frame", { buffered: true }, entries => {
    for (const entry of entries) {
      const frame = projectPerfLongFrame(entry, window.location.origin);
      if (!frame) continue;
      longFrames.unshift(frame);
      if (longFrames.length > MAX_LONG_FRAMES) longFrames.length = MAX_LONG_FRAMES;
    }
  });

  observeSafely("event", { buffered: true, durationThreshold: 16 } as PerformanceObserverInit, entries => {
    let recorded = false;
    for (const entry of entries as EventTimingEntry[]) {
      if (entry.interactionId === 0) continue;
      const legacyEntry = entry.interactionId === undefined;
      if (legacyEntry && !["click", "keydown", "keyup", "pointerdown", "pointerup", "input"].includes(entry.name)) continue;
      const id = entry.interactionId ?? nextFallbackInteractionId--;
      const duration = round2(entry.duration);
      if ((interactions.get(id)?.durationMs ?? -1) >= duration) continue;
      interactions.set(id, describeInteraction(entry, duration));
      if (interactions.size > MAX_INTERACTIONS) {
        const oldestId = interactions.keys().next().value;
        if (oldestId !== undefined) interactions.delete(oldestId);
      }
      recorded = true;
    }
    if (recorded) {
      interactionSeq += 1;
      emitStatusIfChanged();
      scheduleHudNotify(1_000);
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
      if (initialVisibility === "hidden" && firstVisibleMs === null) {
        firstVisibleMs = round2(perfNow());
        emitStatusIfChanged();
        scheduleHudNotify();
      }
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
