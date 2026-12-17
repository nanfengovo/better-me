import type { WorkspacePage } from "../lib/workspace-navigation";

export type PreloadableDesktopTarget =
  | WorkspacePage
  | "settings"
  | "microapp"
  | "launchpad"
  | "mirror"
  | "resume-design"
  | "agent-studio";

function memoizeImport<T>(factory: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (!pending) {
      pending = factory().catch((error) => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };
}

export const loadGlobalWorkspaceOverlays = memoizeImport(() =>
  import("../components/GlobalWorkspaceOverlays").then((m) => ({ default: m.GlobalWorkspaceOverlays })),
);
export const loadAgentTaskNavigation = memoizeImport(() =>
  import("../components/AgentTaskNavigation").then((m) => ({ default: m.AgentTaskNavigation })),
);
export const loadContinuityHomeWorkspace = memoizeImport(() =>
  import("../components/ContinuityHomeWorkspace").then((m) => ({ default: m.ContinuityHomeWorkspace })),
);
export const loadResumeStudioPane = memoizeImport(() =>
  import("./ResumeStudioPane").then((m) => ({ default: m.ResumeStudioPane })),
);
export const loadAtlasWorkspace = memoizeImport(() => import("../components/AtlasWorkspace"));
export const loadAtlasMapViewport = memoizeImport(() => import("../components/atlas/AtlasMapViewport"));
export const loadCareerStudioWorkspace = memoizeImport(() =>
  import("../components/CareerStudioWorkspace").then((m) => ({ default: m.CareerStudioWorkspace })),
);
export const loadGrowthWorkspace = memoizeImport(() =>
  import("../components/GrowthWorkspace").then((m) => ({ default: m.GrowthWorkspace })),
);
export const loadAgentWorkspace = memoizeImport(() =>
  import("../components/AgentWorkspace").then((m) => ({ default: m.AgentWorkspace })),
);
export const loadOpportunityWorkspace = memoizeImport(() =>
  import("../components/OpportunityWorkspace").then((m) => ({ default: m.OpportunityWorkspace })),
);
export const loadKnowledgeHubWorkspace = memoizeImport(() =>
  import("../components/KnowledgeHubWorkspace").then((m) => ({ default: m.KnowledgeHubWorkspace })),
);
export const loadAutopilotStudioWorkspace = memoizeImport(() =>
  import("../components/AutopilotStudioWorkspace").then((m) => ({ default: m.AutopilotStudioWorkspace })),
);
export const loadResumeDesignPanel = memoizeImport(() =>
  import("../components/ResumeDesignPanel").then((m) => ({ default: m.ResumeDesignPanel })),
);
export const loadSandboxedAppHost = memoizeImport(() =>
  import("../components/SandboxedAppHost").then((m) => ({ default: m.SandboxedAppHost })),
);
export const loadDesktopSettings = memoizeImport(() =>
  import("../components/desktop/DesktopSettings").then((m) => ({ default: m.DesktopSettings })),
);
export const loadWindowedLaunchpad = memoizeImport(() =>
  import("../components/desktop/WindowedLaunchpad").then((m) => ({ default: m.WindowedLaunchpad })),
);
export const loadIPhoneMirrorWindow = memoizeImport(() =>
  import("../components/desktop/IPhoneMirrorWindow").then((m) => ({ default: m.IPhoneMirrorWindow })),
);

function safePreload(loader: () => Promise<unknown>): void {
  void loader().catch(() => {
    /* Speculative chunk preloading is best-effort and never surfaces unhandled rejections. */
  });
}

export function preloadWorkspacePage(page: WorkspacePage): void {
  switch (page) {
    case "home":
      safePreload(loadContinuityHomeWorkspace);
      break;
    case "resume":
      safePreload(loadResumeStudioPane);
      break;
    case "opportunities":
      safePreload(loadOpportunityWorkspace);
      break;
    case "atlas":
      safePreload(loadAtlasWorkspace);
      safePreload(loadAtlasMapViewport);
      break;
    case "growth":
      safePreload(loadGrowthWorkspace);
      break;
    case "resources":
      safePreload(loadKnowledgeHubWorkspace);
      break;
    case "agent":
      safePreload(loadAgentWorkspace);
      safePreload(loadAgentTaskNavigation);
      break;
    case "autopilot":
      safePreload(loadAutopilotStudioWorkspace);
      break;
  }
}

export function preloadDesktopTarget(target: PreloadableDesktopTarget): void {
  switch (target) {
    case "microapp":
      safePreload(loadSandboxedAppHost);
      break;
    case "settings":
      safePreload(loadDesktopSettings);
      break;
    case "launchpad":
      safePreload(loadWindowedLaunchpad);
      break;
    case "mirror":
      safePreload(loadIPhoneMirrorWindow);
      break;
    case "resume-design":
      safePreload(loadResumeDesignPanel);
      break;
    case "agent-studio":
      safePreload(loadCareerStudioWorkspace);
      break;
    default:
      preloadWorkspacePage(target);
      break;
  }
}

const IDLE_WARMUP_QUEUE: readonly PreloadableDesktopTarget[] = [
  "agent",
  "opportunities",
  "home",
  "growth",
  "resources",
];

const USER_ACTIVITY_COOLDOWN_MS = 2_500;
let lastUserActivityAt = 0;
let activityListenersInstalled = false;

function ensureUserActivityTracking(): void {
  if (activityListenersInstalled || typeof window === "undefined") return;
  activityListenersInstalled = true;
  const mark = () => {
    lastUserActivityAt = Date.now();
  };
  window.addEventListener("keydown", mark, { capture: true, passive: true });
  window.addEventListener("input", mark, { capture: true, passive: true });
  window.addEventListener("pointerdown", mark, { capture: true, passive: true });
  window.addEventListener("wheel", mark, { capture: true, passive: true });
}

export function msSinceLastUserActivity(): number {
  if (lastUserActivityAt === 0) return Number.POSITIVE_INFINITY;
  return Date.now() - lastUserActivityAt;
}

/**
 * Staggers background module warmup during deep idle slices well after boot and interactive settles,
 * pausing automatically whenever user input occurs so cold boot & typing never compete for bandwidth/CPU.
 */
export function scheduleIdleWorkspaceWarmup(initialDelayMs = 15_000): () => void {
  if (typeof window === "undefined") return () => {};
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string; downlink?: number; rtt?: number };
    }
  ).connection;
  if (
    connection?.saveData ||
    connection?.effectiveType === "slow-2g" ||
    connection?.effectiveType === "2g" ||
    connection?.effectiveType === "3g" ||
    (typeof connection?.downlink === "number" && connection.downlink > 0 && connection.downlink < 8) ||
    (typeof connection?.rtt === "number" && connection.rtt >= 80) ||
    (typeof window.innerWidth === "number" && window.innerWidth > 0 && window.innerWidth <= 820)
  ) {
    return () => {};
  }
  ensureUserActivityTracking();

  let cancelled = false;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let idleId: number | undefined;
  let index = 0;

  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  const ric = typeof win.requestIdleCallback === "function" ? win.requestIdleCallback.bind(window) : undefined;
  const cic = typeof win.cancelIdleCallback === "function" ? win.cancelIdleCallback.bind(window) : undefined;

  const scheduleNextStep = (delayMs: number) => {
    timerId = setTimeout(() => {
      if (cancelled || index >= IDLE_WARMUP_QUEUE.length) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (msSinceLastUserActivity() < USER_ACTIVITY_COOLDOWN_MS) {
        scheduleNextStep(USER_ACTIVITY_COOLDOWN_MS);
        return;
      }
      if (typeof ric === "function") {
        idleId = ric(step, { timeout: 1_800 });
      } else {
        step();
      }
    }, delayMs);
  };

  const step = () => {
    if (cancelled || index >= IDLE_WARMUP_QUEUE.length) return;
    if (msSinceLastUserActivity() < USER_ACTIVITY_COOLDOWN_MS) {
      scheduleNextStep(USER_ACTIVITY_COOLDOWN_MS);
      return;
    }
    const target = IDLE_WARMUP_QUEUE[index++];
    if (target) preloadDesktopTarget(target);
    if (index >= IDLE_WARMUP_QUEUE.length || cancelled) return;
    scheduleNextStep(1_200);
  };

  scheduleNextStep(initialDelayMs);

  return () => {
    cancelled = true;
    if (timerId !== undefined) clearTimeout(timerId);
    if (idleId !== undefined && typeof cic === "function") cic(idleId);
  };
}
