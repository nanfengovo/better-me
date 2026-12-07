import { privateStorage, subscribeIdentityChange } from "./identity";
import {
  readWallpaperLivePlay,
  writeWallpaperLivePlay,
} from "./desktop-wallpaper";
import type { FrontendPerfSnapshot } from "./perf-monitor";
import type { DesktopPreferences, UiPreferences } from "./ui-preferences";

export const PERF_REMEDIATION_STORAGE_KEY = "betterme.perf.remediation.v1";
export const PERF_LITE_CHANGED_EVENT = "betterme:perf-lite-changed";
export const PERF_ATLAS_DOWNGRADE_EVENT = "betterme:perf-atlas-downgrade";

export type PerfPerformanceTier = "standard" | "lite";

export interface SavedVisualSnapshot {
  windowBlur: number;
  dockBlur: number;
  wallpaperBlur: number;
  dockMagnification: boolean;
  reduceMotion: boolean;
  windowOpacity: number;
  menuOpacity: number;
  wallpaperLivePlay: boolean;
}

export interface PerfRemediationState {
  version: 1;
  tier: PerfPerformanceTier;
  autoGuard: boolean;
  autoTriggeredReason: string | null;
  atlasLiteApplied: boolean;
  savedVisuals: SavedVisualSnapshot | null;
  updatedAt: string;
}

export type PerfRecommendationId =
  | "enable-lite"
  | "atlas-2d-lite"
  | "pause-live-wallpaper"
  | "disable-glass-blur"
  | "rebaseline-cls"
  | "slow-backend";

export interface PerfRecommendation {
  id: PerfRecommendationId;
  severity: "bad" | "warn" | "info";
  titleZh: string;
  titleEn: string;
  detailZh: string;
  detailEn: string;
  actionLabelZh?: string;
  actionLabelEn?: string;
}

export interface DeriveRecommendationsInput {
  frontend: FrontendPerfSnapshot;
  tier: PerfPerformanceTier;
  atlasLiteApplied?: boolean;
  liveWallpaperPlaying: boolean;
  hasGlassBlur: boolean;
  backendSlowQueryCount?: number;
  backendMaxRouteP95Ms?: number;
}

const DEFAULT_STATE: PerfRemediationState = {
  version: 1,
  tier: "standard",
  autoGuard: false,
  autoTriggeredReason: null,
  atlasLiteApplied: false,
  savedVisuals: null,
  updatedAt: new Date(0).toISOString(),
};

let currentState: PerfRemediationState | null = null;
const listeners = new Set<() => void>();
let lowFpsStreak = 0;

subscribeIdentityChange(() => {
  currentState = readStoredState();
  lowFpsStreak = 0;
  syncDomDataset(currentState);
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* Listener errors must never interrupt identity transitions. */
    }
  }
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSavedVisuals(raw: unknown): SavedVisualSnapshot | null {
  if (!isRecord(raw)) return null;
  const num = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;
  const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  return {
    windowBlur: num(raw.windowBlur, 24),
    dockBlur: num(raw.dockBlur, 24),
    wallpaperBlur: num(raw.wallpaperBlur, 0),
    dockMagnification: bool(raw.dockMagnification, true),
    reduceMotion: bool(raw.reduceMotion, false),
    windowOpacity: num(raw.windowOpacity, 0.92),
    menuOpacity: num(raw.menuOpacity, 0.9),
    wallpaperLivePlay: bool(raw.wallpaperLivePlay, true),
  };
}

export function parsePerfRemediationState(raw: string | null): PerfRemediationState {
  if (!raw) return { ...DEFAULT_STATE };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_STATE };
    const tier: PerfPerformanceTier = parsed.tier === "lite" ? "lite" : "standard";
    return {
      version: 1,
      tier,
      autoGuard: parsed.autoGuard === true,
      autoTriggeredReason:
        typeof parsed.autoTriggeredReason === "string" && parsed.autoTriggeredReason.trim()
          ? parsed.autoTriggeredReason
          : null,
      atlasLiteApplied: parsed.atlasLiteApplied === true,
      savedVisuals: parseSavedVisuals(parsed.savedVisuals),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function readStoredState(): PerfRemediationState {
  if (typeof window === "undefined") return { ...DEFAULT_STATE };
  try {
    return parsePerfRemediationState(privateStorage.getItem(PERF_REMEDIATION_STORAGE_KEY) ?? null);
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function syncDomDataset(state: PerfRemediationState): void {
  if (typeof document === "undefined") return;
  if (state.tier === "lite") {
    document.documentElement.dataset.perfLite = "true";
  } else {
    delete document.documentElement.dataset.perfLite;
  }
}

function persistAndNotify(next: PerfRemediationState, emitRuntimeEvent = false): void {
  currentState = next;
  syncDomDataset(next);
  if (typeof window !== "undefined") {
    try {
      privateStorage.setItem(PERF_REMEDIATION_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* Ignore storage quota or sandbox restrictions. */
    }
    if (emitRuntimeEvent) {
      const Ctor = window.CustomEvent ?? CustomEvent;
      window.dispatchEvent(
        new Ctor(PERF_LITE_CHANGED_EVENT, {
          detail: { tier: next.tier, autoReason: next.autoTriggeredReason },
        }),
      );
    }
  }
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* Listener errors must never interrupt UI interaction. */
    }
  }
}

export function getPerfRemediationState(): PerfRemediationState {
  if (!currentState) {
    currentState = readStoredState();
    syncDomDataset(currentState);
  }
  return currentState;
}

export function isPerfLiteActive(): boolean {
  return getPerfRemediationState().tier === "lite";
}

export function initializePerfRemediation(): PerfRemediationState {
  const state = readStoredState();
  currentState = state;
  syncDomDataset(state);
  return state;
}

export function subscribePerfRemediation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function captureVisualSnapshot(prefs: Partial<UiPreferences>): SavedVisualSnapshot {
  return {
    windowBlur: prefs.windowBlur ?? 24,
    dockBlur: prefs.dockBlur ?? 24,
    wallpaperBlur: prefs.wallpaperBlur ?? 0,
    dockMagnification: prefs.dockMagnification ?? true,
    reduceMotion: prefs.reduceMotion ?? false,
    windowOpacity: prefs.windowOpacity ?? 0.92,
    menuOpacity: prefs.menuOpacity ?? 0.9,
    wallpaperLivePlay: readWallpaperLivePlay(true),
  };
}

export function enablePerfLiteMode(options: {
  currentPrefs: Partial<UiPreferences>;
  applyDesktopPreferences: (patch: DesktopPreferences) => void;
  autoReason?: string | null;
}): PerfRemediationState {
  const prev = getPerfRemediationState();
  const savedVisuals = prev.savedVisuals ?? captureVisualSnapshot(options.currentPrefs);
  writeWallpaperLivePlay(false);
  options.applyDesktopPreferences({
    windowBlur: 0,
    dockBlur: 0,
    wallpaperBlur: 0,
    dockMagnification: false,
    reduceMotion: true,
    windowOpacity: Math.max(0.96, options.currentPrefs.windowOpacity ?? 0.96),
    menuOpacity: Math.max(0.96, options.currentPrefs.menuOpacity ?? 0.96),
  });
  lowFpsStreak = 0;
  const next: PerfRemediationState = {
    version: 1,
    tier: "lite",
    autoGuard: prev.autoGuard,
    autoTriggeredReason: options.autoReason ?? null,
    atlasLiteApplied: true,
    savedVisuals,
    updatedAt: new Date().toISOString(),
  };
  persistAndNotify(next, true);
  dispatchAtlasDowngrade();
  return next;
}

export function restoreStandardPerfMode(options: {
  applyDesktopPreferences: (patch: DesktopPreferences) => void;
}): PerfRemediationState {
  const prev = getPerfRemediationState();
  const saved = prev.savedVisuals;
  if (saved) {
    writeWallpaperLivePlay(saved.wallpaperLivePlay);
    options.applyDesktopPreferences({
      windowBlur: saved.windowBlur,
      dockBlur: saved.dockBlur,
      wallpaperBlur: saved.wallpaperBlur,
      dockMagnification: saved.dockMagnification,
      reduceMotion: saved.reduceMotion,
      windowOpacity: saved.windowOpacity,
      menuOpacity: saved.menuOpacity,
    });
  } else {
    writeWallpaperLivePlay(true);
    options.applyDesktopPreferences({
      windowBlur: 24,
      dockBlur: 24,
      wallpaperBlur: 0,
      dockMagnification: true,
      reduceMotion: false,
      windowOpacity: 0.92,
      menuOpacity: 0.9,
    });
  }
  lowFpsStreak = 0;
  const next: PerfRemediationState = {
    version: 1,
    tier: "standard",
    autoGuard: prev.autoGuard,
    autoTriggeredReason: null,
    atlasLiteApplied: false,
    savedVisuals: null,
    updatedAt: new Date().toISOString(),
  };
  persistAndNotify(next, true);
  return next;
}

export function setPerfAutoGuard(enabled: boolean): PerfRemediationState {
  const prev = getPerfRemediationState();
  lowFpsStreak = 0;
  const next: PerfRemediationState = {
    ...prev,
    autoGuard: enabled,
    updatedAt: new Date().toISOString(),
  };
  persistAndNotify(next, false);
  return next;
}

export function dispatchAtlasDowngrade(): void {
  const prev = getPerfRemediationState();
  if (!prev.atlasLiteApplied) {
    persistAndNotify(
      {
        ...prev,
        atlasLiteApplied: true,
        updatedAt: new Date().toISOString(),
      },
      false,
    );
  }
  if (typeof window !== "undefined") {
    const Ctor = window.CustomEvent ?? CustomEvent;
    window.dispatchEvent(
      new Ctor(PERF_ATLAS_DOWNGRADE_EVENT, {
        detail: { viewMode: "flat", maxDpr: 1, stopAutoRotate: true },
      }),
    );
  }
}

/**
 * Evaluates live telemetry sample when autoGuard is active.
 * Returns a human-readable trigger reason if Lite mode should engage automatically.
 */
export function evaluateAutoGuardSample(snap: FrontendPerfSnapshot): string | null {
  const state = getPerfRemediationState();
  if (!state.autoGuard || state.tier === "lite") {
    lowFpsStreak = 0;
    return null;
  }
  if (snap.fps.active && snap.fps.currentFps > 0 && snap.fps.currentFps < 28) {
    lowFpsStreak += 1;
  } else {
    lowFpsStreak = Math.max(0, lowFpsStreak - 1);
  }

  if (lowFpsStreak >= 3) {
    lowFpsStreak = 0;
    return `FPS ${snap.fps.currentFps}`;
  }
  if (snap.longTasks.maxMs >= 320 && snap.longTasks.count >= 4) {
    lowFpsStreak = 0;
    return `Long Task ${Math.round(snap.longTasks.maxMs)}ms`;
  }
  if (snap.webVitals.interactionCount >= 2 && snap.webVitals.inpMaxMs >= 380) {
    lowFpsStreak = 0;
    return `INP ${Math.round(snap.webVitals.inpMaxMs)}ms`;
  }
  return null;
}

export function resetPerfRemediationForTests(): void {
  currentState = { ...DEFAULT_STATE };
  lowFpsStreak = 0;
  syncDomDataset(currentState);
  if (typeof window !== "undefined") {
    try {
      privateStorage.removeItem(PERF_REMEDIATION_STORAGE_KEY);
    } catch {
      /* Ignore storage cleanup errors in test environments. */
    }
  }
}

export function derivePerfRecommendations(input: DeriveRecommendationsInput): PerfRecommendation[] {
  const {
    frontend,
    tier,
    atlasLiteApplied = false,
    liveWallpaperPlaying,
    hasGlassBlur,
    backendSlowQueryCount = 0,
    backendMaxRouteP95Ms = 0,
  } = input;

  const items: PerfRecommendation[] = [];
  const lowFps = frontend.fps.active && frontend.fps.currentFps < 45;
  const heavyMainThread =
    frontend.longTasks.maxMs >= 200 ||
    frontend.longTasks.totalBlockingTimeMs >= 300 ||
    (frontend.webVitals.interactionCount > 0 && frontend.webVitals.inpMaxMs > 200);

  if (tier === "standard" && (lowFps || heavyMainThread || frontend.status === "bad")) {
    items.push({
      id: "enable-lite",
      severity: frontend.fps.currentFps < 30 || frontend.status === "bad" ? "bad" : "warn",
      titleZh: "开启流畅降级模式 (Lite)",
      titleEn: "Enable Performance Lite Mode",
      detailZh:
        "一键关闭多层实时毛玻璃、暂停动态视频壁纸、收敛装饰动效并将 WebGL 像素比降至 1x（支持随时无损恢复原画质）。",
      detailEn:
        "Disables multi-layer backdrop blur, pauses live video wallpaper, reduces motion, and caps WebGL DPR to 1x (reversibly).",
      actionLabelZh: "一键提速",
      actionLabelEn: "Boost FPS",
    });
  }

  if (
    frontend.workspace === "atlas" &&
    !atlasLiteApplied &&
    (lowFps || frontend.longTasks.count >= 3 || frontend.fps.p95FrameMs > 28)
  ) {
    items.push({
      id: "atlas-2d-lite",
      severity: lowFps ? "bad" : "warn",
      titleZh: "岗位地图切换轻量 2D 矢量模式",
      titleEn: "Switch Atlas to 2D Vector Lite",
      detailZh:
        "当前工作区包含 WebGL 球体/三维建筑挤压层，切换至 2D 平面矢量并将 DPR 限制为 1.0 可显著降低 GPU 与主线程帧耗时。",
      detailEn:
        "Switches 3D globe/building extrusions to 2D Mercator and caps WebGL DPR at 1.0 without reloading job results.",
      actionLabelZh: "切至 2D 轻量",
      actionLabelEn: "2D Lite",
    });
  }

  if (tier === "standard" && liveWallpaperPlaying && (lowFps || frontend.longTasks.count >= 2)) {
    items.push({
      id: "pause-live-wallpaper",
      severity: "warn",
      titleZh: "暂停桌面动态视频壁纸",
      titleEn: "Pause Live Video Wallpaper",
      detailZh: "后台持续解码高分辨率视频壁纸会与地图/滚动争抢硬件合成带宽。",
      detailEn: "Pausing background aerial video decoding frees GPU compositing bandwidth.",
      actionLabelZh: "暂停视频",
      actionLabelEn: "Pause Video",
    });
  }

  if (tier === "standard" && hasGlassBlur && (lowFps || frontend.webVitals.inpMaxMs > 180)) {
    items.push({
      id: "disable-glass-blur",
      severity: "warn",
      titleZh: "关闭窗口与 Dock 实时毛玻璃",
      titleEn: "Disable Real-Time Backdrop Blur",
      detailZh: "多层大半径高斯模糊在高分屏下开销较高，改为实色主题表面可减少帧合成延迟。",
      detailEn: "Replaces multi-pass Gaussian blur layers with crisp opaque theme surfaces.",
      actionLabelZh: "关闭模糊",
      actionLabelEn: "Turn Off Blur",
    });
  }

  if (frontend.webVitals.cls > 0.1) {
    items.push({
      id: "rebaseline-cls",
      severity: frontend.webVitals.cls > 0.25 ? "bad" : "warn",
      titleZh: `累计布局偏移偏高 (CLS ${frontend.webVitals.cls.toFixed(3)})`,
      titleEn: `High Cumulative Layout Shift (CLS ${frontend.webVitals.cls.toFixed(3)})`,
      detailZh:
        "多由首屏异步模块挂载或字体/横幅展开引起；界面稳定后可清零计数器以单独观测交互稳态。",
      detailEn:
        "Often caused by initial async hydration; reset counters once settled to measure steady-state CLS.",
      actionLabelZh: "清零重测",
      actionLabelEn: "Reset & Re-measure",
    });
  }

  if (
    frontend.api.slowOver500msCount > 0 ||
    backendSlowQueryCount > 0 ||
    backendMaxRouteP95Ms > 500
  ) {
    items.push({
      id: "slow-backend",
      severity: backendMaxRouteP95Ms > 1000 ? "bad" : "warn",
      titleZh: "本机接口或 SQLite 查询耗时偏高",
      titleEn: "Slow Local API or SQLite Query Detected",
      detailZh:
        backendSlowQueryCount > 0
          ? `检测到 ${backendSlowQueryCount} 条 SQLite 慢查询 (>20ms)，可结合下方 Server-Timing 区分 db 与 app 耗时，或开启 Lite 降低后台轮询频率。`
          : "部分接口响应超过 500ms，可查看下方瀑布流 Server-Timing 定位网络、鉴权或计算耗时。",
      detailEn:
        "Inspect Server-Timing db/app breakdown below, or enable Lite mode to back off background polling.",
      ...(tier === "standard"
        ? {
            actionLabelZh: "后台降频",
            actionLabelEn: "Throttle Polls",
          }
        : {}),
    });
  }

  return items.slice(0, 4);
}
