import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import "../../design-system/tokens.css";
import "../../design-system/primitives.css";
import {
  Activity,
  Bluetooth,
  Bot,
  ChevronRight,
  Compass,
  Database,
  FileText,
  GraduationCap,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Moon,
  Radar,
  Search,
  Smartphone,
  Sparkles,
  Sun,
  Wifi,
  Zap,
} from "lucide-react";
import { useAgentSidebar } from "../agent-sidebar-context";
import { CommandPalette, type CommandItem } from "../../design-system";
import type { DesktopLiveTelemetry } from "../../lib/desktop-live-telemetry";
import { isMacPlatform } from "../../lib/shortcuts";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { DesktopDock, desktopIcons, type DesktopPage } from "./DesktopDock";
import { DesktopWindow, type SnapMode } from "./DesktopWindow";
import { DesktopAppMenu } from "./DesktopAppMenu";
import { DesktopMenuBar } from "./DesktopMenuBar";
import { DesktopMenuDropdowns } from "./DesktopMenuDropdowns";
import { DesktopControlCenter } from "./DesktopControlCenter";
import { DesktopStageRail, StageWindowMiniPreview, getStageWindowTitle } from "./DesktopStageRail";
import { DesktopToastStack, dispatchGlassToast } from "./DesktopToastStack";
import { DynamicIsland, OPEN_STATUS_EVENT, StatusDots } from "./DynamicIsland";
import { GenieMinimizeOverlay, canRunGenieCanvas, type GenieJob } from "./GenieMinimizeOverlay";
import {
  captureWindowTexture,
  getCachedWindowTexture,
  type WindowCaptureKey,
} from "./captureWindowTexture";
import { useMinimizeEffect } from "../../lib/desktop-minimize-effect";
import { useDesktopWallpaper } from "../../lib/use-desktop-wallpaper";
import {
  WALLPAPER_LIVE_CHANGED_EVENT,
  WALLPAPER_LIVE_PLAY_KEY,
  readWallpaperLivePlay,
} from "../../lib/desktop-wallpaper";
import { resolveSavedWallpaper } from "../../lib/preset-wallpapers";
import type { FactBase } from "@better-me/core";
import { publicAssetUrl } from "../../lib/public-assets";
import {
  projectOffersFromOpportunityLibrary,
  projectStarCardsFromFactBase,
  useInstalledMicroApps,
  type InstalledMicroApp,
} from "../../lib/micro-app-registry";
import {
  readOpportunityLibrary,
  saveOpportunityLibrary,
  updateApplication,
} from "../../lib/opportunities";
import {
  clearStarHudSession,
  toggleStarHudSession,
  useStarHudSession,
} from "../../lib/star-hud-bridge";
import { emitShellEvent, useShellEvent } from "../../lib/shell-bus";
import { ProductMark } from "../ProductMark";
import type { SandboxedAppDecisionEvent } from "../SandboxedAppHost";
import {
  loadDesktopSettings,
  loadIPhoneMirrorWindow,
  loadWindowedLaunchpad,
  preloadDesktopTarget,
} from "../../app-shell/workspace-preload";

const DesktopSettings = lazy(loadDesktopSettings);
const SandboxedAppHost = lazy(() => import("../SandboxedAppHost").then((m) => ({ default: m.SandboxedAppHost })));
const DesktopWidgetLayer = lazy(() => import("./DesktopWidgetLayer").then((m) => ({ default: m.DesktopWidgetLayer })));
const IPhoneMirrorWindow = lazy(loadIPhoneMirrorWindow);
const WindowedLaunchpad = lazy(loadWindowedLaunchpad);
const StarPrompterHudOverlay = lazy(() =>
  import("../StarPrompterHudOverlay").then((m) => ({ default: m.StarPrompterHudOverlay })),
);
const MemoMenuDropdowns = memo(DesktopMenuDropdowns);
const MemoControlCenter = memo(DesktopControlCenter);
const MemoStageRail = memo(DesktopStageRail);

const IPHONE_SCREENSHOT_EVENT = "betterme:iphone-screenshot";
const IPHONE_TOGGLE_REMOTE_EVENT = "betterme:iphone-toggle-remote";

const MenuBarClock = memo(function MenuBarClock({ locale }: { locale: "zh" | "en" }) {
  const [now, setNow] = useState(() => new Date());
  const clockFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
        month: "short",
        day: "numeric",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    [locale],
  );

  useEffect(() => {
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNow(new Date());
    };
    const timer = setInterval(tick, 30_000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        setNow(new Date());
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <time dateTime={now.toISOString()}>{clockFormatter.format(now)}</time>;
});

type MenuBarPerfState = {
  status: "good" | "warn" | "bad";
  alertCount: number;
};

function readInitialMenuBarPerfState(): MenuBarPerfState {
  if (typeof window === "undefined") return { status: "good", alertCount: 0 };
  try {
    const api = (window as Window & {
      __BETTERME_PERF__?: {
        getSnapshot?: () => {
          status?: unknown;
          alertCount?: unknown;
          guardrails?: { status?: unknown; alertCount?: unknown };
        };
      };
    }).__BETTERME_PERF__;
    const snap = api?.getSnapshot?.();
    const rawStatus = snap?.status ?? snap?.guardrails?.status;
    const rawCount = snap?.alertCount ?? snap?.guardrails?.alertCount;
    const status = rawStatus === "warn" || rawStatus === "bad" ? rawStatus : "good";
    const alertCount = typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;
    return { status, alertCount };
  } catch {
    return { status: "good", alertCount: 0 };
  }
}

const MenuBarPerfButton = memo(function MenuBarPerfButton({
  t,
}: {
  t: (zh: string, en: string) => string;
}) {
  const [perfState, setPerfState] = useState<MenuBarPerfState>(readInitialMenuBarPerfState);

  useEffect(() => {
    const syncFromEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ status?: unknown; alertCount?: unknown }>).detail;
      if (!detail || typeof detail !== "object") return;
      const nextStatus: MenuBarPerfState["status"] =
        detail.status === "warn" || detail.status === "bad" ? detail.status : "good";
      const nextCount =
        typeof detail.alertCount === "number" && Number.isFinite(detail.alertCount) && detail.alertCount > 0
          ? Math.floor(detail.alertCount)
          : 0;
      setPerfState((prev) =>
        prev.status === nextStatus && prev.alertCount === nextCount
          ? prev
          : { status: nextStatus, alertCount: nextCount },
      );
    };
    setPerfState((prev) => {
      const current = readInitialMenuBarPerfState();
      return prev.status === current.status && prev.alertCount === current.alertCount ? prev : current;
    });
    window.addEventListener("betterme:perf-status", syncFromEvent);
    return () => {
      window.removeEventListener("betterme:perf-status", syncFromEvent);
    };
  }, []);

  const ariaLabel =
    perfState.alertCount > 0
      ? t(
          `性能监测（${perfState.alertCount} 项预算提醒）`,
          `Performance monitor (${perfState.alertCount} budget alerts)`,
        )
      : t("性能监测", "Performance monitor");
  const titleText =
    perfState.alertCount > 0
      ? t(
          `性能监测 · ${perfState.alertCount} 项告警 (Alt+Shift+P)`,
          `Performance Monitor · ${perfState.alertCount} alerts (Alt+Shift+P)`,
        )
      : t("性能监测 (Alt+Shift+P)", "Performance Monitor (Alt+Shift+P)");

  return (
    <button
      type="button"
      className="os-sysicon-btn os-menubar-perf-trigger"
      data-testid="menubar-perf-trigger"
      data-perf-status={perfState.status}
      aria-label={ariaLabel}
      title={titleText}
      onClick={() => {
        const Ctor = window.CustomEvent ?? CustomEvent;
        window.dispatchEvent(new Ctor("betterme:toggle-perf-monitor"));
      }}
    >
      <Activity size={12.5} strokeWidth={2.1} />
      <span className="os-menubar-perf-dot" data-perf-status={perfState.status} aria-hidden="true" />
      {perfState.alertCount > 0 && (
        <span className="os-menubar-perf-badge" aria-hidden="true">
          {perfState.alertCount > 9 ? "9+" : perfState.alertCount}
        </span>
      )}
    </button>
  );
});

const WIDGETS_OPEN_STORAGE_KEY = "betterme.desktop.widgets.open";
const WIDGETS_PIN_STORAGE_KEY = "betterme.desktop.widgets.pinTop";
const TRAY_EXPANDED_STORAGE_KEY = "betterme.desktop.tray.expanded";
const WALLPAPER_VIDEO_PLAYBACK_RATE = 0.72;

function applySlowAerialRate(video: HTMLVideoElement | null): void {
  if (!video) return;
  try {
    video.defaultPlaybackRate = WALLPAPER_VIDEO_PLAYBACK_RATE;
    video.playbackRate = WALLPAPER_VIDEO_PLAYBACK_RATE;
  } catch {
    /* Ignore readonly media property stubs in synthetic DOM environments. */
  }
}
const DOCK_APP_ORDER: readonly string[] = [
  "home",
  "resume",
  "agent",
  "opportunities",
  "atlas",
  "growth",
  "resources",
  "autopilot",
  "settings",
];

function readBooleanStorage(key: string, fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
    return fallback;
  } catch {
    return fallback;
  }
}

function writeBooleanStorage(key: string, value: boolean): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, value ? "true" : "false");
  } catch {
    /* Storage restrictions must never interrupt desktop interactions. */
  }
}

function eventElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (typeof Element !== "undefined" && target instanceof Element) return target;
  if (typeof (target as { closest?: unknown }).closest === "function") return target as Element;
  const parent = (target as { parentElement?: unknown }).parentElement;
  if (parent && typeof Element !== "undefined" && parent instanceof Element) return parent;
  return null;
}

interface StageSwapGhostState {
  key: number;
  page: DesktopPage;
  windowTitle: string;
  fromRect: { left: number; top: number; width: number; height: number };
  toDx: number;
  toDy: number;
  toScaleX: number;
  toScaleY: number;
}

function DesktopShellImpl({
  children,
  page,
  onNavigate,
  onDesign,
  onAiConfig,
  onNetwork,
  resumeTab = "content",
  onContent,
  accountControls,
  jobWatchControls,
  focused = false,
  desktopTelemetry,
  factBase,
}: {
  children: ReactNode;
  page: DesktopPage;
  onNavigate: (page: DesktopPage) => void;
  onDesign: () => void;
  onHistory: () => void;
  onAiConfig: () => void;
  onNetwork: () => void;
  resumeTab?: "content" | "design";
  onContent?: () => void;
  accountControls?: ReactNode;
  jobWatchControls?: ReactNode;
  focused?: boolean;
  desktopTelemetry?: DesktopLiveTelemetry;
  factBase?: FactBase;
}) {
  const sidebar = useAgentSidebar();
  const {
    t,
    locale,
    theme,
    setTheme,
    dockPosition = "bottom",
    dockSize = 48,
    wallpaper = "aurora",
    wallpaperOpacity = 1,
    wallpaperBlur = 0,
    stageRailOpen = false,
    setDesktopPreferences,
  } = useUiPreferences();
  const reduceMotion = useReducedMotion();
  const [minimizeEffect] = useMinimizeEffect();
  const customWallpaper = useDesktopWallpaper();

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [settingsRequest, setSettingsRequest] = useState<{ section: string; id: number }>();
  const [ccOpen, setCcOpen] = useState(false);
  const [windowSnapMode, setWindowSnapMode] = useState<SnapMode>("maximized");
  const [windowFloating, setWindowFloating] = useState(false);
  const [shellLaunchpadOpen, setShellLaunchpadOpen] = useState(false);
  const [windowedLaunchpadOpen, setWindowedLaunchpadOpen] = useState(false);
  const [iphoneMirrorOpen, setIphoneMirrorOpen] = useState(false);
  const [iphoneRemoteControl, setIphoneRemoteControl] = useState(false);
  const [desktopWidgetsOpen, setDesktopWidgetsOpen] = useState(() => readBooleanStorage(WIDGETS_OPEN_STORAGE_KEY, true));
  const [desktopWidgetsPinTop, setDesktopWidgetsPinTop] = useState(() => readBooleanStorage(WIDGETS_PIN_STORAGE_KEY, false));
  const [widgetResetToken, setWidgetResetToken] = useState(0);
  const [trayExpanded, setTrayExpanded] = useState(() => readBooleanStorage(TRAY_EXPANDED_STORAGE_KEY, false));

  const ccTriggerRef = useRef<HTMLButtonElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const genieSeqRef = useRef(0);
  const ghostSeqRef = useRef(0);
  const [genieJob, setGenieJob] = useState<GenieJob | null>(null);
  const genieJobRef = useRef<GenieJob | null>(null);
  const [cloakedTarget, setCloakedTarget] = useState<"main" | "settings" | "iphone" | null>(null);
  const cloakedTargetRef = useRef<"main" | "settings" | "iphone" | null>(null);
  const [settledTarget, setSettledTarget] = useState<"main" | "settings" | "iphone" | null>(null);
  const settledRafRef = useRef(0);
  const [recaptureToken, setRecaptureToken] = useState(0);
  const pendingRecaptureRef = useRef<{
    job: GenieJob;
    key: WindowCaptureKey;
    selector: string;
    theme: "light" | "dark";
  } | null>(null);
  const [launchpadTrigger, setLaunchpadTrigger] = useState<"keyboard" | "pointer">("keyboard");
  const lastMinimizedRectRef = useRef<{
    rect: { left: number; top: number; width: number; height: number };
    viewportWidth: number;
    viewportHeight: number;
  } | null>(null);
  const lastSettingsRectRef = useRef<{
    rect: { left: number; top: number; width: number; height: number };
    viewportWidth: number;
    viewportHeight: number;
  } | null>(null);
  const lastStageWinRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const prevPageRef = useRef<DesktopPage>(page);
  const recentPagesRef = useRef<DesktopPage[]>([page]);
  const [recentPages, setRecentPages] = useState<DesktopPage[]>([page]);
  const [swapGhost, setSwapGhost] = useState<StageSwapGhostState | null>(null);

  const commitGenieJob = useCallback((next: GenieJob | null) => {
    genieJobRef.current = next;
    setGenieJob(next);
  }, []);

  const commitCloakedTarget = useCallback((next: "main" | "settings" | "iphone" | null) => {
    cloakedTargetRef.current = next;
    setCloakedTarget(next);
  }, []);

  const cancelGenieFlight = useCallback(() => {
    pendingRecaptureRef.current = null;
    if (genieJobRef.current !== null) {
      commitGenieJob(null);
    }
    if (cloakedTargetRef.current !== null) {
      commitCloakedTarget(null);
    }
    setSettledTarget(null);
  }, [commitGenieJob, commitCloakedTarget]);

  const toggleDesktopWidgets = useCallback(() => {
    setDesktopWidgetsOpen((prev) => {
      const next = !prev;
      writeBooleanStorage(WIDGETS_OPEN_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const toggleDesktopWidgetsPinTop = useCallback(() => {
    setDesktopWidgetsPinTop((prev) => {
      const next = !prev;
      writeBooleanStorage(WIDGETS_PIN_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const resetDesktopWidgets = useCallback(() => {
    setDesktopWidgetsOpen(true);
    writeBooleanStorage(WIDGETS_OPEN_STORAGE_KEY, true);
    setWidgetResetToken((n) => n + 1);
    dispatchGlassToast({
      id: "widgets-reset",
      title: t("小组件叠放已重置", "Widget Stacks Reset"),
      body: t("时钟与天气 / AI 额度智能叠放已恢复右上角默认布局", "Clock & Weather / AI Quota stacks restored to top-right"),
      tone: "cyan",
    });
  }, [t]);

  const toggleTrayExpanded = useCallback(() => {
    setTrayExpanded((prev) => {
      const next = !prev;
      writeBooleanStorage(TRAY_EXPANDED_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const installedMicroApps = useInstalledMicroApps();
  const pinnedMicroApps = installedMicroApps.filter((app) => app.pinnedToDock);
  const [activeMicroApp, setActiveMicroApp] = useState<InstalledMicroApp | null>(null);
  const [opportunityTick, setOpportunityTick] = useState(0);
  const starHudSession = useStarHudSession();
  const factBaseRef = useRef(factBase);
  factBaseRef.current = factBase;

  useEffect(() => {
    if (!activeMicroApp) return;
    const bump = () => setOpportunityTick((n) => n + 1);
    window.addEventListener("betterme:opportunities-updated", bump);
    window.addEventListener("storage", bump);
    return () => {
      window.removeEventListener("betterme:opportunities-updated", bump);
      window.removeEventListener("storage", bump);
    };
  }, [activeMicroApp]);

  const availableOffers = useMemo(
    () => (activeMicroApp ? projectOffersFromOpportunityLibrary() : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeMicroApp, opportunityTick],
  );
  const needsStarCards = Boolean(activeMicroApp || starHudSession.open);
  const availableStarCards = useMemo(
    () => (needsStarCards ? projectStarCardsFromFactBase(factBase) : []),
    [needsStarCards, factBase],
  );

  const handleMicroAppDecision = useCallback(
    (decision: SandboxedAppDecisionEvent) => {
      try {
        const { library, error } = readOpportunityLibrary();
        if (error) throw new Error(error);
        const target = library.jobs.find((j) => j.id === decision.offerId);
        if (!target) throw new Error(t("未找到对应本地岗位记录。", "Saved opportunity record not found."));
        const stamp = new Date().toISOString().slice(0, 10);
        const actionLine =
          decision.action === "onboard"
            ? `[${stamp} 沙箱决胜台确认] 标记为首选跟进意向${decision.summary ? `（${decision.summary}）` : ""}`
            : `[${stamp} 沙箱决胜台谈薪备忘] 准备推进薪资与福利沟通${decision.summary ? `（${decision.summary}）` : ""}`;
        const nextAction =
          decision.action === "onboard"
            ? t("核对书面 Offer 条款并确认入职细节", "Verify written Offer terms & onboarding details")
            : t("依据税后净时薪锚点与 HR 推进谈薪沟通", "Follow up on compensation negotiation with HR");
        const mergedNotes = [target.application.notes.trim(), actionLine].filter(Boolean).join("\n").slice(0, 980);
        const updated = updateApplication(library, target.id, {
          stage: target.application.stage,
          notes: mergedNotes,
          nextAction,
        });
        saveOpportunityLibrary(updated);
        emitShellEvent("betterme:opportunities-updated");
        setOpportunityTick((n) => n + 1);
        dispatchGlassToast({
          id: `microapp-decision-${Date.now()}`,
          title: t(`已更新「${decision.company}」跟进备忘`, `Updated follow-up for ${decision.company}`),
          body: nextAction,
          tone: "emerald",
        });
      } catch (err) {
        dispatchGlassToast({
          id: `microapp-decision-err-${Date.now()}`,
          title: t("未能写入机会库", "Could not update opportunity library"),
          body: err instanceof Error ? err.message : String(err),
          tone: "amber",
        });
      }
    },
    [t],
  );

  useShellEvent("betterme:open-micro-app", (detail) => {
    if (detail?.appId) setActiveMicroApp(detail);
  });
  useShellEvent("betterme:before-sign-out", () => {
    setActiveMicroApp(null);
    clearStarHudSession();
  });
  useShellEvent("betterme:open-settings", (section) => {
    if (
      ![
        "connections",
        "tools",
        "sources",
        "evals",
        "research",
        "desktop",
        "appearance",
        "accessibility",
        "shortcuts",
        "mcp",
      ].includes(section)
    )
      return;
    setSettingsRequest((previous) => ({ section, id: (previous?.id ?? 0) + 1 }));
    cancelGenieFlight();
    setSettingsOpen(true);
  });

  const [mainHidden, setMainHidden] = useState(false);
  const [desktopWidgetsMounted, setDesktopWidgetsMounted] = useState(false);
  const [iphoneMirrorMounted, setIphoneMirrorMounted] = useState(false);
  const [windowedLaunchpadMounted, setWindowedLaunchpadMounted] = useState(false);
  const desktopWidgetsVisible =
    desktopWidgetsOpen && (mainHidden || windowSnapMode !== "maximized" || desktopWidgetsPinTop);

  useEffect(() => {
    if (desktopWidgetsVisible) setDesktopWidgetsMounted(true);
  }, [desktopWidgetsVisible]);
  useEffect(() => {
    if (iphoneMirrorOpen) setIphoneMirrorMounted(true);
  }, [iphoneMirrorOpen]);
  useEffect(() => {
    if (windowedLaunchpadOpen) setWindowedLaunchpadMounted(true);
  }, [windowedLaunchpadOpen]);
  useEffect(() => {
    setMainHidden(false);
    const active = genieJobRef.current;
    if (active && active.page !== "settings" && active.page !== "iphone" && active.page !== page) {
      commitGenieJob(null);
    }
    const pending = pendingRecaptureRef.current;
    if (pending && pending.key !== "settings" && pending.key !== "iphone" && pending.key !== page) {
      pendingRecaptureRef.current = null;
    }
    if (cloakedTargetRef.current === "main" && (!active || active.page !== page)) {
      commitCloakedTarget(null);
    }
  }, [page, commitGenieJob, commitCloakedTarget]);
  useEffect(() => {
    if (reduceMotion) {
      cancelGenieFlight();
    }
  }, [reduceMotion, cancelGenieFlight]);
  useEffect(() => {
    return () => {
      if (settledRafRef.current) {
        cancelAnimationFrame(settledRafRef.current);
      }
    };
  }, []);
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const reduced = reduceMotion ? "true" : "false";
    document.documentElement.dataset.reduceMotion = reduced;
    document.documentElement.dataset.reducedMotion = reduced;
  }, [reduceMotion]);
  useEffect(() => {
    if (settingsOpen) {
      setSettingsMounted(true);
      if (sidebar?.open && typeof window !== "undefined" && window.matchMedia?.("(max-width: 940px), (max-height: 500px)").matches) {
        sidebar.hide();
      }
      shell.current?.querySelector<HTMLButtonElement>(".os-settings-window .os-traffic button")?.focus({ preventScroll: true });
    }
  }, [settingsOpen, settingsRequest?.id, sidebar]);

  // Global F8 / F9 iPhone Mirror & ⌘⇧W Desktop Widget shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = eventElement(event.target);
      if (target?.closest('input:not(.os-iphone-ime-input), textarea, select, [contenteditable="true"]')) return;

      if (event.key === "F8") {
        event.preventDefault();
        if (!iphoneMirrorOpen) {
          setIphoneMirrorOpen(true);
        } else {
          window.dispatchEvent(new window.Event(IPHONE_TOGGLE_REMOTE_EVENT));
        }
        return;
      }
      if (event.key === "F9" && iphoneMirrorOpen) {
        event.preventDefault();
        window.dispatchEvent(new window.Event(IPHONE_SCREENSHOT_EVENT));
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "w") {
        event.preventDefault();
        toggleDesktopWidgets();
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "h" &&
        !window.desktopApi?.toggleStarPrompterHud
      ) {
        event.preventDefault();
        toggleStarHudSession(projectStarCardsFromFactBase(factBaseRef.current));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [iphoneMirrorOpen, toggleDesktopWidgets]);

  const titles: Record<DesktopPage, string> = useMemo(
    () => ({
      home: t("今日与目标", "Today & goals"),
      resume: t("简历工作室", "Resume studio"),
      agent: t("AI 顾问", "AI workspace"),
      opportunities: t("机会与投递", "Opportunities"),
      growth: t("成长工坊", "Growth studio"),
      resources: t("资料库", "Resources"),
      atlas: t("岗位地图", "Opportunity atlas"),
      autopilot: t("自动化工坊", "Autopilot studio"),
    }),
    [t],
  );

  const stageWindowTitles: Record<DesktopPage, string> = useMemo(
    () => ({
      agent: getStageWindowTitle("agent", t, desktopTelemetry),
      resume: getStageWindowTitle("resume", t, desktopTelemetry),
      growth: getStageWindowTitle("growth", t, desktopTelemetry),
      opportunities: getStageWindowTitle("opportunities", t, desktopTelemetry),
      home: getStageWindowTitle("home", t, desktopTelemetry),
      resources: getStageWindowTitle("resources", t, desktopTelemetry),
      atlas: getStageWindowTitle("atlas", t, desktopTelemetry),
      autopilot: getStageWindowTitle("autopilot", t, desktopTelemetry),
    }),
    [t, desktopTelemetry],
  );

  // Track active business window geometry inside .os-stage for FLIP stage swap & Genie restore
  useLayoutEffect(() => {
    if (mainHidden || !stageRailOpen || reduceMotion) return;
    const stageEl = shell.current?.querySelector<HTMLElement>(".os-stage");
    const winEl = shell.current?.querySelector<HTMLElement>(".os-business-window");
    if (!stageEl || !winEl) return;
    const stageRect = stageEl.getBoundingClientRect();
    const winRect = winEl.getBoundingClientRect();
    if (winRect.width > 0 && winRect.height > 0) {
      lastStageWinRectRef.current = {
        left: winRect.left - stageRect.left,
        top: winRect.top - stageRect.top,
        width: winRect.width,
        height: winRect.height,
      };
    }
  }, [page, mainHidden, stageRailOpen, reduceMotion, windowSnapMode]);

  useEffect(() => {
    if (stageRailOpen) {
      setRecentPages(recentPagesRef.current);
    }
  }, [stageRailOpen]);

  // Bidirectional 3D Stage Manager FLIP Swap Ghost (crop_26)
  useLayoutEffect(() => {
    const outgoing = prevPageRef.current;
    if (outgoing === page) return;
    prevPageRef.current = page;
    const nextRecent = [page, outgoing, ...recentPagesRef.current.filter((p) => p !== page && p !== outgoing)].slice(0, 4);
    recentPagesRef.current = nextRecent;
    if (stageRailOpen) {
      setRecentPages(nextRecent);
    }

    if (
      !stageRailOpen ||
      reduceMotion ||
      mainHidden ||
      typeof window === "undefined" ||
      window.innerWidth < 1180 ||
      window.innerHeight < 501
    ) {
      setSwapGhost(prev => (prev === null ? prev : null));
      return;
    }
    const stageEl = shell.current?.querySelector<HTMLElement>(".os-stage");
    const winEl = shell.current?.querySelector<HTMLElement>(".os-business-window");
    if (!stageEl) return;
    const stageRect = stageEl.getBoundingClientRect();
    const curWinRect = winEl?.getBoundingClientRect();
    const fromRect =
      lastStageWinRectRef.current ??
      (curWinRect && curWinRect.width > 0
        ? {
            left: curWinRect.left - stageRect.left,
            top: curWinRect.top - stageRect.top,
            width: curWinRect.width,
            height: curWinRect.height,
          }
        : null);
    if (!fromRect || fromRect.width <= 0) return;

    const targetCard =
      stageEl.querySelector<HTMLElement>(`[data-stage-page="${outgoing}"] .os-stage-card-window`) ??
      stageEl.querySelector<HTMLElement>(".os-stage-rail");
    const toRect = targetCard?.getBoundingClientRect();
    const originCenterX = stageRect.left + fromRect.left + fromRect.width * 0.5;
    const originCenterY = stageRect.top + fromRect.top + fromRect.height * 0.5;
    const hasTo = Boolean(toRect && toRect.width > 0);
    const toDx = hasTo ? toRect!.left + toRect!.width * 0.5 - originCenterX : -380;
    const toDy = hasTo ? toRect!.top + toRect!.height * 0.5 - originCenterY : 0;
    const toScaleX = hasTo ? Math.max(0.16, Math.min(0.45, toRect!.width / Math.max(1, fromRect.width))) : 0.24;
    const toScaleY = hasTo ? Math.max(0.16, Math.min(0.45, toRect!.height / Math.max(1, fromRect.height))) : 0.24;

    setSwapGhost({
      key: ++ghostSeqRef.current,
      page: outgoing,
      windowTitle: stageWindowTitles[outgoing],
      fromRect,
      toDx,
      toDy,
      toScaleX,
      toScaleY,
    });
  }, [page, stageRailOpen, reduceMotion, mainHidden, stageWindowTitles]);

  useEffect(() => {
    if (!swapGhost) return;
    const timer = setTimeout(() => {
      setSwapGhost((cur) => (cur?.key === swapGhost.key ? null : cur));
    }, 450);
    return () => clearTimeout(timer);
  }, [swapGhost]);

  function focusDock(id: string) {
    shell.current?.querySelector<HTMLButtonElement>(`[data-dock-app="${id}"]`)?.focus({ preventScroll: true });
  }

  // Synchronously capture a cloaked restored window BEFORE GenieMinimizeOverlay mounts Frame 0
  // on cache miss or after a light <-> dark theme flip (zero flash, single "start" emission).
  useLayoutEffect(() => {
    const pending = pendingRecaptureRef.current;
    if (!pending) return;
    pendingRecaptureRef.current = null;
    const winEl = shell.current?.querySelector<HTMLElement>(pending.selector);
    if (!winEl) {
      commitGenieJob(pending.job);
      return;
    }
    const liveRect = winEl.getBoundingClientRect();
    const refreshedSnapshot = captureWindowTexture(winEl, {
      key: pending.key,
      theme: pending.theme,
      ignoreRootOpacity: true,
    });
    const nextWinRect =
      liveRect.width > 60 && liveRect.height > 60
        ? { left: liveRect.left, top: liveRect.top, width: liveRect.width, height: liveRect.height }
        : pending.job.winRect;
    commitGenieJob({
      ...pending.job,
      winRect: nextWinRect,
      snapshot: refreshedSnapshot ?? pending.job.snapshot,
    });
  }, [recaptureToken, commitGenieJob]);

  const resolveDockTarget = useCallback(
    (appId: string, peekDock: boolean): { x: number; y: number } => {
      const dockSystem = shell.current?.querySelector<HTMLElement>(".os-dock-system");
      const dockEl = shell.current?.querySelector<HTMLElement>(".os-dock");
      const dockBtn = shell.current?.querySelector<HTMLElement>(`[data-dock-app="${appId}"]`);
      const activePos =
        dockEl?.classList.contains("is-left")
          ? "left"
          : dockEl?.classList.contains("is-right")
            ? "right"
            : dockEl?.classList.contains("is-bottom")
              ? "bottom"
              : dockPosition;
      const isHidden = dockSystem?.dataset.autoHide === "true" && dockSystem?.dataset.visible === "false";
      if (peekDock && isHidden && typeof window !== "undefined") {
        const Ctor = window.CustomEvent ?? CustomEvent;
        window.dispatchEvent(new Ctor("betterme:peek-dock", { detail: { targetAppId: appId } }));
      }
      const btnRect = dockBtn?.getBoundingClientRect();
      const dockRect = dockEl?.getBoundingClientRect();
      const edgeInset = 22 + dockSize * 0.5;
      if (btnRect && btnRect.width > 0 && btnRect.height > 0) {
        if (activePos === "left") {
          const rawCy = btnRect.top + btnRect.height * 0.5;
          const dockCy = dockRect && dockRect.height > 0 ? dockRect.top + dockRect.height * 0.5 : window.innerHeight * 0.5;
          const isTuckedLeft = isHidden || btnRect.right <= 4;
          const unscaledY = isTuckedLeft ? dockCy + (rawCy - dockCy) / 0.965 : rawCy;
          return {
            x: Math.max(24, Math.min(window.innerWidth - 24, isTuckedLeft ? edgeInset : btnRect.left + btnRect.width * 0.5)),
            y: Math.max(48, Math.min(window.innerHeight - 28, unscaledY)),
          };
        }
        if (activePos === "right") {
          const rawCy = btnRect.top + btnRect.height * 0.5;
          const dockCy = dockRect && dockRect.height > 0 ? dockRect.top + dockRect.height * 0.5 : window.innerHeight * 0.5;
          const isTuckedRight = isHidden || btnRect.left >= window.innerWidth - 4;
          const unscaledY = isTuckedRight ? dockCy + (rawCy - dockCy) / 0.965 : rawCy;
          return {
            x: Math.max(
              24,
              Math.min(window.innerWidth - 24, isTuckedRight ? window.innerWidth - edgeInset : btnRect.left + btnRect.width * 0.5),
            ),
            y: Math.max(48, Math.min(window.innerHeight - 28, unscaledY)),
          };
        }
        const rawCx = btnRect.left + btnRect.width * 0.5;
        const dockCx = dockRect && dockRect.width > 0 ? dockRect.left + dockRect.width * 0.5 : window.innerWidth * 0.5;
        const isTuckedBottom = isHidden || btnRect.top >= window.innerHeight - 4;
        const unscaledX = isTuckedBottom ? dockCx + (rawCx - dockCx) / 0.965 : rawCx;
        const iconCenterY = isTuckedBottom
          ? Math.max(120, window.innerHeight - edgeInset)
          : Math.max(120, Math.min(window.innerHeight - 24, btnRect.top + btnRect.height * 0.5));
        return {
          x: Math.max(36, Math.min(window.innerWidth - 36, unscaledX)),
          y: iconCenterY,
        };
      }
      const idx = Math.max(0, DOCK_APP_ORDER.indexOf(appId));
      const stride = dockSize + 12;
      if (activePos === "left") {
        const offset = (idx - (DOCK_APP_ORDER.length - 1) * 0.5) * stride;
        return {
          x: Math.max(24, Math.min(window.innerWidth - 24, edgeInset)),
          y: Math.max(48, Math.min(window.innerHeight - 28, window.innerHeight * 0.5 + offset)),
        };
      }
      if (activePos === "right") {
        const offset = (idx - (DOCK_APP_ORDER.length - 1) * 0.5) * stride;
        return {
          x: Math.max(24, Math.min(window.innerWidth - 24, window.innerWidth - edgeInset)),
          y: Math.max(48, Math.min(window.innerHeight - 28, window.innerHeight * 0.5 + offset)),
        };
      }
      const companionEl = shell.current?.querySelector<HTMLElement>(".os-dock-companion");
      const companionShift =
        window.innerWidth > 940
          ? companionEl && companionEl.getBoundingClientRect().width > 0
            ? companionEl.getBoundingClientRect().width * 0.5
            : 98
          : 0;
      const offset = (idx - (DOCK_APP_ORDER.length - 1) * 0.5) * stride - companionShift;
      return {
        x: Math.max(48, Math.min(window.innerWidth - 48, window.innerWidth * 0.5 + offset)),
        y: Math.max(120, window.innerHeight - edgeInset),
      };
    },
    [dockPosition, dockSize],
  );

  const minimizeMain = useCallback(
    (options?: { shiftKey?: boolean }) => {
      const slowMotion = Boolean(options?.shiftKey);
      const neckWidth = Math.round(Math.max(20, Math.min(38, dockSize * 0.56)));
      if (!mainHidden && !reduceMotion && canRunGenieCanvas()) {
        const activeJob = genieJobRef.current;
        const isMidRestoreReversal = activeJob?.mode === "restore" && activeJob.page === page;
        if (isMidRestoreReversal && activeJob) {
          const target = resolveDockTarget(page, true);
          pendingRecaptureRef.current = null;
          commitCloakedTarget(null);
          setSettledTarget(null);
          commitGenieJob({
            id: ++genieSeqRef.current,
            mode: "minimize",
            effect: minimizeEffect,
            dockPosition,
            dockSize,
            slowMotion,
            page,
            targetAppId: page,
            title: titles[page],
            winRect: activeJob.winRect,
            targetX: target.x,
            targetY: target.y,
            neckWidth,
            theme,
            snapshot: activeJob.snapshot ?? getCachedWindowTexture(page, theme),
          });
        } else {
          const winEl = shell.current?.querySelector<HTMLElement>(".os-business-window");
          const rect = winEl?.getBoundingClientRect();
          if (winEl && rect && rect.width > 60 && rect.height > 60) {
            const snapshot = captureWindowTexture(winEl, { key: page, theme });
            const winRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
            lastMinimizedRectRef.current = {
              rect: winRect,
              viewportWidth: window.innerWidth || 1280,
              viewportHeight: window.innerHeight || 900,
            };
            const target = resolveDockTarget(page, true);
            pendingRecaptureRef.current = null;
            commitCloakedTarget(null);
            setSettledTarget(null);
            commitGenieJob({
              id: ++genieSeqRef.current,
              mode: "minimize",
              effect: minimizeEffect,
              dockPosition,
              dockSize,
              slowMotion,
              page,
              targetAppId: page,
              title: titles[page],
              winRect,
              targetX: target.x,
              targetY: target.y,
              neckWidth,
              theme,
              snapshot,
            });
          } else {
            cancelGenieFlight();
          }
        }
      } else if (!mainHidden) {
        cancelGenieFlight();
      }
      setMainHidden(true);
      focusDock(page);
    },
    [mainHidden, reduceMotion, page, titles, theme, dockPosition, dockSize, minimizeEffect, resolveDockTarget, commitGenieJob, commitCloakedTarget, cancelGenieFlight],
  );

  const openSettings = useCallback(
    (options?: { shiftKey?: boolean; fromDock?: boolean }) => {
      const slowMotion = Boolean(options?.shiftKey);
      const neckWidth = Math.round(Math.max(20, Math.min(38, dockSize * 0.56)));
      if (!settingsOpen && !reduceMotion && canRunGenieCanvas()) {
        const activeJob = genieJobRef.current;
        const isMidMinimizeReversal = activeJob?.mode === "minimize" && activeJob.page === "settings";
        const savedRecord = options?.fromDock ? lastSettingsRectRef.current : null;
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 900;
        const viewportResized = Boolean(
          !isMidMinimizeReversal &&
            savedRecord &&
            (Math.abs(savedRecord.viewportWidth - vw) > 24 || Math.abs(savedRecord.viewportHeight - vh) > 24),
        );
        const savedRect = isMidMinimizeReversal
          ? activeJob.winRect
          : savedRecord
            ? viewportResized
              ? {
                  left: Math.max(8, Math.min(savedRecord.rect.left, Math.max(8, vw - 420))),
                  top: Math.max(38, Math.min(savedRecord.rect.top, Math.max(38, vh - 300))),
                  width: Math.min(savedRecord.rect.width, Math.max(320, vw - 24)),
                  height: Math.min(savedRecord.rect.height, Math.max(260, vh - 80)),
                }
              : savedRecord.rect
            : null;
        if (savedRect) {
          const cached = isMidMinimizeReversal
            ? activeJob.snapshot ?? getCachedWindowTexture("settings", theme)
            : getCachedWindowTexture("settings", theme);
          const cacheValid = Boolean(
            !viewportResized &&
              cached &&
              cached.theme === theme &&
              Math.abs(cached.logicalWidth - savedRect.width) <= 24 &&
              Math.abs(cached.logicalHeight - savedRect.height) <= 24,
          );
          const snapshot = isMidMinimizeReversal ? cached : cacheValid ? cached : null;
          const target = resolveDockTarget("settings", false);
          const jobId = ++genieSeqRef.current;
          const nextJob: GenieJob = {
            id: jobId,
            mode: "restore",
            effect: minimizeEffect,
            dockPosition,
            dockSize,
            slowMotion,
            page: "settings",
            targetAppId: "settings",
            title: t("系统设置", "System settings"),
            winRect: savedRect,
            targetX: target.x,
            targetY: target.y,
            neckWidth,
            theme,
            snapshot,
          };
          if (!isMidMinimizeReversal) {
            cancelGenieFlight();
          }
          setSettledTarget(null);
          commitCloakedTarget("settings");
          if (!isMidMinimizeReversal && !snapshot) {
            pendingRecaptureRef.current = { job: nextJob, key: "settings", selector: ".os-settings-window", theme };
            setRecaptureToken((n) => n + 1);
          } else {
            pendingRecaptureRef.current = null;
            commitGenieJob(nextJob);
          }
        } else {
          cancelGenieFlight();
        }
      } else {
        cancelGenieFlight();
      }
      setSettingsOpen(true);
    },
    [settingsOpen, reduceMotion, dockPosition, dockSize, minimizeEffect, theme, resolveDockTarget, t, commitGenieJob, commitCloakedTarget, cancelGenieFlight],
  );

  const closeSettings = useCallback(
    (options?: { shiftKey?: boolean }) => {
      const slowMotion = Boolean(options?.shiftKey);
      const neckWidth = Math.round(Math.max(20, Math.min(38, dockSize * 0.56)));
      if (settingsOpen && !reduceMotion && canRunGenieCanvas()) {
        const activeJob = genieJobRef.current;
        const isMidRestoreReversal = activeJob?.mode === "restore" && activeJob.page === "settings";
        if (isMidRestoreReversal && activeJob) {
          const target = resolveDockTarget("settings", true);
          pendingRecaptureRef.current = null;
          commitCloakedTarget(null);
          setSettledTarget(null);
          commitGenieJob({
            id: ++genieSeqRef.current,
            mode: "minimize",
            effect: minimizeEffect,
            dockPosition,
            dockSize,
            slowMotion,
            page: "settings",
            targetAppId: "settings",
            title: t("系统设置", "System settings"),
            winRect: activeJob.winRect,
            targetX: target.x,
            targetY: target.y,
            neckWidth,
            theme,
            snapshot: activeJob.snapshot ?? getCachedWindowTexture("settings", theme),
          });
        } else {
          const settingsEl = shell.current?.querySelector<HTMLElement>(".os-settings-window");
          const rect = settingsEl?.getBoundingClientRect();
          if (settingsEl && rect && rect.width > 60 && rect.height > 60) {
            const snapshot = captureWindowTexture(settingsEl, { key: "settings", theme });
            const winRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
            lastSettingsRectRef.current = {
              rect: winRect,
              viewportWidth: window.innerWidth || 1280,
              viewportHeight: window.innerHeight || 900,
            };
            const target = resolveDockTarget("settings", true);
            pendingRecaptureRef.current = null;
            commitCloakedTarget(null);
            setSettledTarget(null);
            commitGenieJob({
              id: ++genieSeqRef.current,
              mode: "minimize",
              effect: minimizeEffect,
              dockPosition,
              dockSize,
              slowMotion,
              page: "settings",
              targetAppId: "settings",
              title: t("系统设置", "System settings"),
              winRect,
              targetX: target.x,
              targetY: target.y,
              neckWidth,
              theme,
              snapshot,
            });
          } else {
            cancelGenieFlight();
          }
        }
      } else if (settingsOpen) {
        cancelGenieFlight();
      }
      setSettingsOpen(false);
      focusDock("settings");
    },
    [settingsOpen, reduceMotion, dockPosition, dockSize, minimizeEffect, resolveDockTarget, t, theme, commitGenieJob, commitCloakedTarget, cancelGenieFlight],
  );

  const navigate = useCallback(
    (next: DesktopPage, options?: { shiftKey?: boolean }) => {
      const slowMotion = Boolean(options?.shiftKey);
      const neckWidth = Math.round(Math.max(20, Math.min(38, dockSize * 0.56)));
      if (mainHidden && next === page && !reduceMotion && canRunGenieCanvas()) {
        const activeJob = genieJobRef.current;
        const isMidMinimizeReversal = activeJob?.mode === "minimize" && activeJob.page === next;
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 900;
        const savedRecord = lastMinimizedRectRef.current;
        const viewportResized = Boolean(
          !isMidMinimizeReversal &&
            savedRecord &&
            (Math.abs(savedRecord.viewportWidth - vw) > 24 || Math.abs(savedRecord.viewportHeight - vh) > 24),
        );
        const stageRect = shell.current?.querySelector<HTMLElement>(".os-stage")?.getBoundingClientRect();
        const fallbackRect =
          savedRecord && !viewportResized
            ? savedRecord.rect
            : {
                left: stageRect && stageRect.width > 60 ? stageRect.left : Math.round(vw * 0.08),
                top: stageRect && stageRect.height > 60 ? stageRect.top : 48,
                width: stageRect && stageRect.width > 60 ? stageRect.width : Math.round(vw * 0.84),
                height: stageRect && stageRect.height > 60 ? stageRect.height : Math.max(260, Math.round(vh - 110)),
              };
        const winRect = isMidMinimizeReversal && activeJob ? activeJob.winRect : fallbackRect;
        const cached = isMidMinimizeReversal
          ? activeJob?.snapshot ?? getCachedWindowTexture(next, theme)
          : getCachedWindowTexture(next, theme);
        const cacheValid = Boolean(
          !viewportResized &&
            cached &&
            cached.theme === theme &&
            Math.abs(cached.logicalWidth - winRect.width) <= 24 &&
            Math.abs(cached.logicalHeight - winRect.height) <= 24,
        );
        const snapshot = isMidMinimizeReversal ? cached : cacheValid ? cached : null;
        const target = resolveDockTarget(next, false);
        const jobId = ++genieSeqRef.current;
        const nextJob: GenieJob = {
          id: jobId,
          mode: "restore",
          effect: minimizeEffect,
          dockPosition,
          dockSize,
          slowMotion,
          page: next,
          targetAppId: next,
          title: titles[next],
          winRect,
          targetX: target.x,
          targetY: target.y,
          neckWidth,
          theme,
          snapshot,
        };
        if (!isMidMinimizeReversal) {
          cancelGenieFlight();
        }
        setSettledTarget(null);
        commitCloakedTarget("main");
        if (!isMidMinimizeReversal && !snapshot) {
          pendingRecaptureRef.current = { job: nextJob, key: next, selector: ".os-business-window", theme };
          setRecaptureToken((n) => n + 1);
        } else {
          pendingRecaptureRef.current = null;
          commitGenieJob(nextJob);
        }
      } else {
        cancelGenieFlight();
      }
      setSettingsOpen(false);
      setMainHidden(false);
      onNavigate(next);
    },
    [mainHidden, page, reduceMotion, dockPosition, dockSize, minimizeEffect, resolveDockTarget, titles, theme, onNavigate, commitGenieJob, commitCloakedTarget, cancelGenieFlight],
  );

  const selectWindowSnap = useCallback(
    (mode: SnapMode) => {
      cancelGenieFlight();
      setMainHidden(false);
      if (typeof window === "undefined") return;
      const Ctor = window.CustomEvent ?? CustomEvent;
      window.dispatchEvent(new Ctor("betterme:set-window-snap", { detail: mode }));
    },
    [cancelGenieFlight],
  );

  const toggleShowDesktop = useCallback(() => {
    if (mainHidden) {
      navigate(page);
    } else {
      minimizeMain();
    }
  }, [mainHidden, navigate, page, minimizeMain]);

  const openLaunchpad = useCallback(() => {
    if (typeof window === "undefined") return;
    const mac = isMacPlatform();
    const KeyEvt = window.KeyboardEvent ?? KeyboardEvent;
    const synth = new KeyEvt("keydown", {
      key: "k",
      code: "KeyK",
      metaKey: mac,
      ctrlKey: !mac,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(synth);
    if (!synth.defaultPrevented && !document.querySelector(".bm-cmd-backdrop")) {
      setLaunchpadTrigger("pointer");
      setShellLaunchpadOpen(true);
    }
  }, []);

  const toggleWindowFloat = useCallback(() => {
    if (typeof window === "undefined") return;
    cancelGenieFlight();
    setMainHidden(false);
    window.dispatchEvent(new window.Event("betterme:toggle-window-float"));
  }, [cancelGenieFlight]);

  const fallbackLaunchpadItems: CommandItem[] = useMemo(() => {
    if (!shellLaunchpadOpen) return [];
    return [
      {
        id: "nav-home",
        group: t("工作台", "Workspaces"),
        label: t("今日与目标中枢", "Today & Continuity Home"),
        icon: <LayoutDashboard size={15} />,
        onSelect: () => navigate("home"),
      },
      {
        id: "nav-resume",
        group: t("工作台", "Workspaces"),
        label: t("简历工作室", "Resume Studio"),
        icon: <FileText size={15} />,
        onSelect: () => navigate("resume"),
      },
      {
        id: "nav-opportunities",
        group: t("工作台", "Workspaces"),
        label: t("机会与投递", "Opportunities"),
        icon: <Radar size={15} />,
        onSelect: () => navigate("opportunities"),
      },
      {
        id: "nav-atlas",
        group: t("工作台", "Workspaces"),
        label: t("岗位地图", "Opportunity Atlas"),
        icon: <Compass size={15} />,
        onSelect: () => navigate("atlas"),
      },
      {
        id: "nav-agent",
        group: t("工作台", "Workspaces"),
        label: t("AI 职业顾问", "AI Career Workspace"),
        icon: <Bot size={15} />,
        onSelect: () => navigate("agent"),
      },
      {
        id: "nav-growth",
        group: t("工作台", "Workspaces"),
        label: t("成长与复测工坊", "Growth & Retest Studio"),
        icon: <GraduationCap size={15} />,
        onSelect: () => navigate("growth"),
      },
      {
        id: "nav-resources",
        group: t("工作台", "Workspaces"),
        label: t("知识与取证中心", "Knowledge & Evidence Hub"),
        icon: <Database size={15} />,
        onSelect: () => navigate("resources"),
      },
      {
        id: "nav-autopilot",
        group: t("工作台", "Workspaces"),
        label: t("Autopilot 工坊", "Autopilot Studio"),
        icon: <Zap size={15} />,
        onSelect: () => navigate("autopilot"),
      },
      {
        id: "shell-windowed-launchpad",
        group: t("快捷控制", "Shell Controls"),
        label: t("❐ 切换到窗口化毛玻璃启动台", "❐ Switch to Windowed Glass Launchpad"),
        icon: <LayoutGrid size={14} />,
        onSelect: () => setWindowedLaunchpadOpen(true),
      },
      {
        id: "shell-iphone-mirror",
        group: t("快捷控制", "Shell Controls"),
        label: iphoneMirrorOpen ? t("关闭 iPhone 16 Pro 镜像", "Close iPhone 16 Pro Mirror") : t("打开 iPhone 16 Pro 镜像", "Open iPhone 16 Pro Mirror"),
        icon: <Smartphone size={14} />,
        onSelect: () => setIphoneMirrorOpen((v) => !v),
      },
      {
        id: "shell-theme",
        group: t("快捷控制", "Shell Controls"),
        label: theme === "dark" ? t("切换到冰晶日光外观", "Switch to Daylight Ice-Crystal") : t("切换到黑曜石深色外观", "Switch to Deep Obsidian-Slate"),
        icon: theme === "dark" ? <Sun size={14} /> : <Moon size={14} />,
        onSelect: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
      {
        id: "shell-stage",
        group: t("快捷控制", "Shell Controls"),
        label: stageRailOpen ? t("收起台前调度侧栏", "Hide Stage Manager Rail") : t("开启台前调度侧栏", "Show Stage Manager Rail"),
        icon: <Layers size={14} />,
        onSelect: () => setDesktopPreferences({ stageRailOpen: !stageRailOpen }),
      },
    ];
  }, [shellLaunchpadOpen, t, navigate, iphoneMirrorOpen, theme, setTheme, stageRailOpen, setDesktopPreferences]);

  const isElectron = typeof window !== "undefined" && Boolean(window.desktopApi?.isElectron);
  const filterParts: string[] = [];
  if (wallpaper === "midnight") filterParts.push("brightness(.58) saturate(.8)");
  if (wallpaper === "warm") filterParts.push("hue-rotate(155deg) saturate(.65)");
  if (wallpaperBlur > 0) filterParts.push(`blur(${wallpaperBlur}px)`);
  const computedWallpaperFilter = filterParts.length > 0 ? filterParts.join(" ") : undefined;
  const rawWallpaper = wallpaper.trim();
  const isBlockedWallpaperScheme = /^(?:https?:|\/\/)/i.test(rawWallpaper) || rawWallpaper.includes("\\");
  const presetCandidate =
    ["aurora", "midnight", "warm", "sequoia-dynamic"].includes(rawWallpaper) || !rawWallpaper || isBlockedWallpaperScheme
      ? undefined
      : resolveSavedWallpaper(rawWallpaper.startsWith("/") ? rawWallpaper : `/wallpapers/${rawWallpaper}.jpg`);
  const presetSource = (() => {
    if (!presetCandidate || !presetCandidate.startsWith("/wallpapers/") || presetCandidate.includes("..")) return undefined;
    try {
      const parsed = new URL(presetCandidate, "http://local.invalid");
      if (parsed.origin !== "http://local.invalid" || !parsed.pathname.startsWith("/wallpapers/")) return undefined;
      return publicAssetUrl(presetCandidate);
    } catch {
      return undefined;
    }
  })();
  const rawCustomUrl = customWallpaper.data?.enabled ? customWallpaper.url : undefined;
  const customSource =
    rawCustomUrl && /^(?:blob:|data:(?:image\/(?:png|jpeg|jpg|webp|gif|avif)|video\/(?:mp4|webm|quicktime));)/i.test(rawCustomUrl)
      ? rawCustomUrl
      : undefined;
  const isCustomVideo = Boolean(customSource && customWallpaper.data?.mediaKind === "video");
  const isDynamicSequoiaVideo =
    !customSource && (!rawWallpaper || rawWallpaper === "aurora" || rawWallpaper === "sequoia-dynamic");
  const isPresetMp4Video = Boolean(!customSource && presetSource && presetCandidate?.endsWith(".mp4"));

  const activeVideoUrl = isCustomVideo
    ? customSource
    : isDynamicSequoiaVideo
      ? theme === "dark"
        ? publicAssetUrl("/wallpapers/sequoia-night-aerial.mp4")
        : publicAssetUrl("/wallpapers/sequoia-sunrise-aerial.mp4")
      : isPresetMp4Video && presetSource
        ? presetSource
        : undefined;

  const activePosterUrl = isDynamicSequoiaVideo
    ? theme === "dark"
      ? publicAssetUrl("/wallpapers/sequoia-night-aerial.jpg")
      : publicAssetUrl("/wallpapers/sequoia-sunrise-aerial.jpg")
    : isPresetMp4Video && presetCandidate
      ? publicAssetUrl(presetCandidate.replace(/\.mp4$/, ".jpg"))
      : undefined;

  const wallpaperSource = activeVideoUrl ? undefined : customSource || presetSource;
  const scenicDefaultUrl =
    activePosterUrl ??
    (theme === "dark"
      ? publicAssetUrl("/wallpapers/sequoia-twilight.jpg")
      : publicAssetUrl("/wallpapers/sequoia-sunrise.jpg"));
  const isSequoiaScenic =
    !customSource &&
    (!rawWallpaper ||
      rawWallpaper === "aurora" ||
      rawWallpaper === "sequoia-dynamic" ||
      rawWallpaper.includes("sequoia-sunrise") ||
      rawWallpaper.includes("sequoia-twilight"));
  const sequoiaMode: "sunrise" | "twilight" = rawWallpaper.includes("sequoia-twilight")
    ? "twilight"
    : rawWallpaper.includes("sequoia-sunrise")
      ? "sunrise"
      : theme === "dark"
        ? "twilight"
        : "sunrise";

  const videoRef = useRef<HTMLVideoElement>(null);
  const scrollPausedVideoRef = useRef(false);
  const scrollVideoTimerRef = useRef<number | undefined>(undefined);
  const [wallpaperLivePlay, setWallpaperLivePlay] = useState(() => readWallpaperLivePlay(true));
  const [videoReadyState, setVideoReadyState] = useState<{ url: string; ready: boolean }>({ url: "", ready: false });
  const [videoErrorUrl, setVideoErrorUrl] = useState<string | null>(null);

  useEffect(() => {
    const syncLivePlay = () => setWallpaperLivePlay(readWallpaperLivePlay(true));
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === WALLPAPER_LIVE_PLAY_KEY) {
        syncLivePlay();
      }
    };
    window.addEventListener(WALLPAPER_LIVE_CHANGED_EVENT, syncLivePlay);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(WALLPAPER_LIVE_CHANGED_EVENT, syncLivePlay);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const isWallpaperOccluded =
    windowSnapMode === "maximized" &&
    !mainHidden &&
    !stageRailOpen &&
    !windowedLaunchpadOpen &&
    genieJob === null &&
    cloakedTarget === null;
  const [wallpaperRevealedOnce, setWallpaperRevealedOnce] = useState(() => !isWallpaperOccluded);
  useEffect(() => {
    if (!isWallpaperOccluded && !wallpaperRevealedOnce) {
      setWallpaperRevealedOnce(true);
    }
  }, [isWallpaperOccluded, wallpaperRevealedOnce]);
  const attachWallpaperMedia = !isWallpaperOccluded || wallpaperRevealedOnce;

  const isVideoErrored = Boolean(activeVideoUrl && videoErrorUrl === activeVideoUrl);
  const hasActiveVideo = Boolean(activeVideoUrl && !isVideoErrored);
  const isVideoReady = Boolean(
    hasActiveVideo && videoReadyState.ready && videoReadyState.url === activeVideoUrl,
  );
  const shouldPlayVideo = Boolean(hasActiveVideo && wallpaperLivePlay && !reduceMotion && page !== "atlas");
  const canPlayWallpaperVideo = shouldPlayVideo && !isWallpaperOccluded;
  const shouldPlayVideoRef = useRef(shouldPlayVideo);
  shouldPlayVideoRef.current = shouldPlayVideo;

  const markVideoReady = useCallback(() => {
    if (!activeVideoUrl) return;
    applySlowAerialRate(videoRef.current);
    setVideoReadyState({ url: activeVideoUrl, ready: true });
  }, [activeVideoUrl]);

  useEffect(() => {
    setVideoReadyState((prev) => (prev.url === activeVideoUrl ? prev : { url: activeVideoUrl ?? "", ready: false }));
    setVideoErrorUrl((prev) => (prev && prev !== activeVideoUrl ? null : prev));
  }, [activeVideoUrl]);

  useEffect(() => {
    const shellEl = shell.current;
    if (!shellEl) return;

    const clearScrollTimer = () => {
      if (scrollVideoTimerRef.current !== undefined) {
        window.clearTimeout(scrollVideoTimerRef.current);
        scrollVideoTimerRef.current = undefined;
      }
    };

    const onScrollCapture = (event: Event) => {
      const target = eventElement(event.target);
      if (!target || !target.closest(".os-window-content")) return;

      if (shellEl.dataset.scrolling !== "true") {
        shellEl.dataset.scrolling = "true";
      }

      const video = videoRef.current;
      if (video && shouldPlayVideoRef.current && !video.paused) {
        scrollPausedVideoRef.current = true;
        if (typeof video.pause === "function") {
          try {
            video.pause();
          } catch {
            /* Ignore pause errors in synthetic DOM. */
          }
        }
      }

      clearScrollTimer();
      scrollVideoTimerRef.current = window.setTimeout(() => {
        scrollVideoTimerRef.current = undefined;
        delete shellEl.dataset.scrolling;
        if (!scrollPausedVideoRef.current) return;
        scrollPausedVideoRef.current = false;
        const currentVideo = videoRef.current;
        const hidden = typeof document !== "undefined" && document.hidden;
        if (currentVideo && shouldPlayVideoRef.current && !hidden) {
          applySlowAerialRate(currentVideo);
          if (typeof currentVideo.play === "function") {
            try {
              void Promise.resolve(currentVideo.play())
                .then(() => {
                  applySlowAerialRate(currentVideo);
                })
                .catch(() => {});
            } catch {
              /* Ignore play errors in synthetic DOM. */
            }
          }
        }
      }, 240);
    };

    shellEl.addEventListener("scroll", onScrollCapture, { capture: true, passive: true });
    return () => {
      shellEl.removeEventListener("scroll", onScrollCapture, { capture: true });
      clearScrollTimer();
      delete shellEl.dataset.scrolling;
      scrollPausedVideoRef.current = false;
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeVideoUrl || isVideoErrored) return;

    if (!canPlayWallpaperVideo) {
      if (scrollVideoTimerRef.current !== undefined) {
        window.clearTimeout(scrollVideoTimerRef.current);
        scrollVideoTimerRef.current = undefined;
      }
      scrollPausedVideoRef.current = false;
    }

    if (attachWallpaperMedia) {
      try {
        video.defaultMuted = true;
        video.muted = true;
        video.playsInline = true;
        applySlowAerialRate(video);
        if (video.readyState >= 2 || (isCustomVideo && !canPlayWallpaperVideo && video.readyState >= 1)) {
          setVideoReadyState({ url: activeVideoUrl, ready: true });
        }
      } catch {
        /* Ignore readonly media property stubs in synthetic DOM environments. */
      }
    }

    const syncPlayback = () => {
      const target = videoRef.current;
      if (!target) return;
      if (attachWallpaperMedia) {
        applySlowAerialRate(target);
      }
      const hidden = typeof document !== "undefined" && document.hidden;
      if (!attachWallpaperMedia || !canPlayWallpaperVideo || hidden || scrollPausedVideoRef.current) {
        if (typeof target.pause === "function") {
          try {
            target.pause();
          } catch {
            /* Ignore pause errors in synthetic DOM. */
          }
        }
      } else if (typeof target.play === "function") {
        try {
          void Promise.resolve(target.play())
            .then(() => {
              applySlowAerialRate(target);
            })
            .catch(() => {});
        } catch {
          /* Ignore play errors in synthetic DOM. */
        }
      }
    };

    syncPlayback();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", syncPlayback);
      return () => document.removeEventListener("visibilitychange", syncPlayback);
    }
    return undefined;
  }, [activeVideoUrl, attachWallpaperMedia, canPlayWallpaperVideo, isCustomVideo, isVideoErrored]);

  // 420ms Live Wallpaper Crossfade via CSS background-image span (never an <img>)
  const effectiveBackdropUrl = !attachWallpaperMedia && !wallpaperSource
    ? undefined
    : wallpaperSource ||
      activePosterUrl ||
      (!customSource && !isBlockedWallpaperScheme && !rawWallpaper.includes("..") ? scenicDefaultUrl : undefined);
  const prevBackdropRef = useRef<string | undefined>(effectiveBackdropUrl);
  const [fadeBackdrop, setFadeBackdrop] = useState<{ url: string; key: number } | null>(null);

  useEffect(() => {
    const prev = prevBackdropRef.current;
    prevBackdropRef.current = effectiveBackdropUrl;
    if (reduceMotion) {
      setFadeBackdrop(null);
      return;
    }
    if (!prev || !effectiveBackdropUrl || prev === effectiveBackdropUrl) return;
    const key = Date.now();
    setFadeBackdrop({ url: prev, key });
    const timer = setTimeout(() => {
      setFadeBackdrop((cur) => (cur?.key === key ? null : cur));
    }, 440);
    return () => clearTimeout(timer);
  }, [effectiveBackdropUrl, reduceMotion]);

  return (
    <div
      ref={shell}
      className="os-desktop"
      data-page={page}
      data-studio={page === "resume"}
      data-focused={page === "resume" && focused}
      data-stage-rail={Boolean(stageRailOpen)}
      data-widgets={Boolean(desktopWidgetsOpen)}
      data-iphone-mirror={iphoneMirrorOpen ? "true" : undefined}
      data-genie-busy={genieJob !== null || cloakedTarget !== null ? "true" : undefined}
      data-wallpaper={wallpaper}
      data-reduced-motion={reduceMotion}
      data-electron={isElectron}
      onKeyDown={(event) => {
        const el = eventElement(event.target);
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          settingsOpen &&
          el?.closest(".os-settings-window")
        ) {
          event.stopPropagation();
          closeSettings();
        }
      }}
    >
      <div
        className="os-wallpaper no-print"
        aria-hidden="true"
        data-custom={Boolean(customSource)}
        data-video-live={hasActiveVideo ? "true" : undefined}
        data-occluded={isWallpaperOccluded ? "true" : undefined}
        data-sequoia-live={isSequoiaScenic && !hasActiveVideo && !reduceMotion ? "true" : undefined}
        data-sequoia-mode={isSequoiaScenic ? sequoiaMode : undefined}
        style={
          {
            "--os-scenic-default": attachWallpaperMedia ? `url("${scenicDefaultUrl}")` : "none",
            backgroundImage: !attachWallpaperMedia && !wallpaperSource ? "none" : undefined,
            opacity: wallpaperOpacity,
            filter: computedWallpaperFilter,
            transform: wallpaperBlur > 0 ? "scale(1.04)" : undefined,
          } as CSSProperties
        }
      >
        {activeVideoUrl && (
          <video
            ref={videoRef}
            key={activeVideoUrl}
            className="os-wallpaper-video"
            src={attachWallpaperMedia ? activeVideoUrl : undefined}
            poster={attachWallpaperMedia ? activePosterUrl : undefined}
            muted
            loop
            playsInline
            autoPlay={canPlayWallpaperVideo}
            preload={
              attachWallpaperMedia
                ? canPlayWallpaperVideo || isVideoReady || isCustomVideo
                  ? "auto"
                  : "metadata"
                : "none"
            }
            data-ready={isVideoReady ? "true" : undefined}
            onLoadedMetadata={(event) => {
              applySlowAerialRate(event.currentTarget);
              if (isCustomVideo && !shouldPlayVideo) {
                markVideoReady();
              }
            }}
            onLoadedData={markVideoReady}
            onCanPlay={markVideoReady}
            onPlay={(event) => {
              applySlowAerialRate(event.currentTarget);
            }}
            onPlaying={(event) => {
              applySlowAerialRate(event.currentTarget);
            }}
            onError={() => {
              setVideoErrorUrl(activeVideoUrl);
            }}
            style={{
              display: isVideoErrored ? "none" : undefined,
              objectFit: customSource ? customWallpaper.data?.fit : "cover",
            }}
          />
        )}
        {wallpaperSource && (
          <img
            key={wallpaperSource}
            src={wallpaperSource}
            alt=""
            draggable={false}
            decoding="async"
            onError={(event) => {
              event.currentTarget.style.display = "none";
            }}
            style={{ objectFit: customSource ? customWallpaper.data?.fit : "cover" }}
          />
        )}
        {isSequoiaScenic && !hasActiveVideo && <span className="os-wallpaper-sequoia-rays" aria-hidden="true" />}
        {fadeBackdrop && (
          <span
            key={fadeBackdrop.key}
            className="os-wallpaper-fade"
            aria-hidden="true"
            style={{ backgroundImage: `url("${fadeBackdrop.url}")` }}
          />
        )}
      </div>

      <DesktopMenuBar>
        <div className="os-menubar-glass os-menubar-apps">
          <button
            type="button"
            className="os-system-brand"
            onClick={() => navigate("resume")}
            aria-label={t("返回简历工作室", "Go to resume studio")}
          >
            <ProductMark size={16} />
            BetterMe
          </button>
          <DesktopAppMenu
            page={page}
            title={settingsOpen ? t("系统设置", "System settings") : titles[page]}
            onNavigate={navigate}
          />
          <MemoMenuDropdowns
            page={page}
            onNavigate={navigate}
            desktopWidgetsOpen={desktopWidgetsOpen}
            onToggleDesktopWidgets={toggleDesktopWidgets}
            desktopWidgetsPinTop={desktopWidgetsPinTop}
            onToggleDesktopWidgetsPinTop={toggleDesktopWidgetsPinTop}
            onResetDesktopWidgets={resetDesktopWidgets}
            windowSnapMode={windowSnapMode}
            onSelectWindowSnap={selectWindowSnap}
            onMinimizeWindow={minimizeMain}
            mainHidden={mainHidden}
            onToggleShowDesktop={toggleShowDesktop}
            iphoneMirrorOpen={iphoneMirrorOpen}
            onToggleIphoneMirror={() => setIphoneMirrorOpen((v) => !v)}
            windowedLaunchpadOpen={windowedLaunchpadOpen}
            onToggleWindowedLaunchpad={() => setWindowedLaunchpadOpen((v) => !v)}
            onOpenSettings={() => openSettings()}
          />
        </div>

        <DynamicIsland />

        <div className="os-menubar-glass os-menubar-status">
          <StatusDots />
          <div className="os-menu-shortcuts">
            {jobWatchControls}

            {/* Cluster A: Unified 3D Dock App Tray + Bartender Collapse Pill */}
            <div className="os-menubar-tray" role="group" aria-label={t("应用快捷托盘", "Application status tray")}>
              <div className="os-tray-overflow" data-expanded={trayExpanded ? "true" : undefined}>
                <div className="os-tray-overflow-inner">
                  <button
                    type="button"
                    className="os-tray-btn"
                    tabIndex={trayExpanded ? 0 : -1}
                    aria-pressed={page === "growth" && !mainHidden}
                    aria-label={t("成长工坊快捷入口", "Quick open Growth Studio")}
                    title={t("成长工坊", "Growth Studio")}
                    onPointerEnter={() => preloadDesktopTarget("growth")}
                    onPointerDown={() => preloadDesktopTarget("growth")}
                    onClick={() => navigate("growth")}
                  >
                    <img className="os-tray-app-img" src={desktopIcons.growth} width={16} height={16} alt="" draggable={false} />
                  </button>
                  <button
                    type="button"
                    className="os-tray-btn"
                    tabIndex={trayExpanded ? 0 : -1}
                    aria-pressed={page === "resources" && !mainHidden}
                    aria-label={t("资料库快捷入口", "Quick open Evidence Hub")}
                    title={t("知识与资料库", "Knowledge & Evidence Hub")}
                    onPointerEnter={() => preloadDesktopTarget("resources")}
                    onPointerDown={() => preloadDesktopTarget("resources")}
                    onClick={() => navigate("resources")}
                  >
                    <img className="os-tray-app-img" src={desktopIcons.resources} width={16} height={16} alt="" draggable={false} />
                  </button>
                  <button
                    type="button"
                    className="os-tray-btn"
                    tabIndex={trayExpanded ? 0 : -1}
                    aria-pressed={page === "autopilot" && !mainHidden}
                    aria-label={t("自动化工坊快捷入口", "Quick open Autopilot")}
                    title={t("自动化工坊", "Autopilot Studio")}
                    onPointerEnter={() => preloadDesktopTarget("autopilot")}
                    onPointerDown={() => preloadDesktopTarget("autopilot")}
                    onClick={() => navigate("autopilot")}
                  >
                    <img className="os-tray-app-img" src={desktopIcons.autopilot} width={16} height={16} alt="" draggable={false} />
                  </button>
                  <button
                    type="button"
                    className="os-tray-btn"
                    tabIndex={trayExpanded ? 0 : -1}
                    aria-pressed={iphoneMirrorOpen}
                    aria-label={t("切换 iPhone 16 Pro 镜像", "Toggle iPhone 16 Pro Mirror")}
                    title={t("iPhone 16 Pro · 无线/USB 镜像 (F8)", "iPhone 16 Pro Mirroring (F8)")}
                    onPointerEnter={() => preloadDesktopTarget("mirror")}
                    onPointerDown={() => preloadDesktopTarget("mirror")}
                    onClick={() => setIphoneMirrorOpen((v) => !v)}
                  >
                    <img className="os-tray-app-img" src={desktopIcons.mirror} width={16} height={16} alt="" draggable={false} />
                  </button>
                </div>
              </div>

              <button
                type="button"
                className="os-tray-btn os-tray-secondary"
                onPointerEnter={() => preloadDesktopTarget("home")}
                onPointerDown={() => preloadDesktopTarget("home")}
                onClick={() => navigate("home")}
                aria-pressed={page === "home" && !mainHidden}
                aria-label={t("今日中枢快捷入口", "Quick open Today Hub")}
                title={t("今日与目标", "Today & goals")}
              >
                <img className="os-tray-app-img" src={desktopIcons.home} width={16} height={16} alt="" draggable={false} />
              </button>

              <button
                type="button"
                className="os-tray-btn"
                aria-pressed={page === "resume" && !mainHidden}
                aria-label={t("简历工作室快捷入口", "Quick open Resume Studio")}
                title={t("简历工作室", "Resume Studio")}
                onPointerEnter={() => preloadDesktopTarget("resume")}
                onPointerDown={() => preloadDesktopTarget("resume")}
                onClick={() => navigate("resume")}
              >
                <img className="os-tray-app-img" src={desktopIcons.resume} width={16} height={16} alt="" draggable={false} />
              </button>

              <button
                type="button"
                className="os-tray-btn"
                aria-pressed={page === "agent" && !mainHidden}
                aria-label={t("AI 顾问快捷入口", "Quick open AI Workspace")}
                title={t("AI 顾问", "AI Workspace")}
                onPointerEnter={() => preloadDesktopTarget("agent")}
                onPointerDown={() => preloadDesktopTarget("agent")}
                onClick={() => navigate("agent")}
              >
                <img className="os-tray-app-img" src={desktopIcons.agent} width={16} height={16} alt="" draggable={false} />
              </button>

              <button
                type="button"
                className="os-tray-btn os-tray-secondary"
                aria-pressed={page === "opportunities" && !mainHidden}
                aria-label={t("机会与投递快捷入口", "Quick open Opportunities")}
                title={t("机会与投递", "Opportunities")}
                onPointerEnter={() => preloadDesktopTarget("opportunities")}
                onPointerDown={() => preloadDesktopTarget("opportunities")}
                onClick={() => navigate("opportunities")}
              >
                <img className="os-tray-app-img" src={desktopIcons.opportunities} width={16} height={16} alt="" draggable={false} />
              </button>

              <button
                type="button"
                className="os-tray-btn"
                data-onboarding="atlas"
                onPointerEnter={() => preloadDesktopTarget("atlas")}
                onPointerDown={() => preloadDesktopTarget("atlas")}
                onClick={() => navigate("atlas")}
                aria-pressed={page === "atlas" && !mainHidden}
                aria-label={t("岗位地图快捷入口", "Quick open Opportunity Atlas")}
                title={t("岗位地图", "Opportunity Atlas")}
              >
                <img className="os-tray-app-img" src={desktopIcons.atlas} width={16} height={16} alt="" draggable={false} />
              </button>

              <button
                type="button"
                className="os-tray-chevron-btn"
                aria-label={t("展开或折叠托盘图标", "Toggle hidden tray icons")}
                aria-expanded={trayExpanded}
                title={trayExpanded ? t("折叠隐藏图标", "Collapse tray") : t("展开更多应用图标", "Expand hidden tray icons")}
                onClick={toggleTrayExpanded}
              >
                <ChevronRight size={10} strokeWidth={2.6} />
              </button>

              <button
                type="button"
                className="os-tray-btn"
                aria-pressed={settingsOpen}
                onPointerEnter={() => preloadDesktopTarget("settings")}
                onPointerDown={() => preloadDesktopTarget("settings")}
                onClick={() => openSettings()}
                aria-label={t("打开系统设置", "Open system settings")}
                title={t("打开系统设置", "Open system settings")}
              >
                <img className="os-tray-app-img" src={desktopIcons.settings} width={16} height={16} alt="" draggable={false} />
              </button>
            </div>

            {/* Cluster B: 7 Monochrome macOS System Status Icons (crop_02) */}
            <div className="os-menubar-sysicons" role="group" aria-label={t("系统状态栏图标", "System status icons")}>
              <button
                type="button"
                className="os-sysicon-btn"
                aria-pressed={windowedLaunchpadOpen}
                aria-label={t("打开窗口化启动台", "Open Windowed Launchpad")}
                title={t("窗口化毛玻璃启动台", "Windowed Glass Launchpad")}
                onClick={() => setWindowedLaunchpadOpen((v) => !v)}
              >
                <LayoutGrid size={12.5} strokeWidth={2.1} />
              </button>

              <button
                type="button"
                className="os-sysicon-btn os-sysicon-optional"
                aria-label={t("Wi-Fi 与网络连接状态", "Wi-Fi & network status")}
                title={t("网络直连 / 代理状态", "Wi-Fi / Proxy Status")}
                onClick={onNetwork}
              >
                <Wifi size={12.5} strokeWidth={2.1} />
              </button>

              <button
                type="button"
                className="os-sysicon-btn os-sysicon-optional"
                aria-label={t("蓝牙与外设控制", "Bluetooth & devices")}
                title={t("蓝牙与设备连接", "Bluetooth")}
                onClick={() => setCcOpen((v) => !v)}
              >
                <Bluetooth size={12} strokeWidth={2.1} />
              </button>

              <button
                type="button"
                className="os-sysicon-btn"
                aria-label={t("切换日间与深色冰晶外观", "Toggle daylight & dark appearance")}
                title={theme === "dark" ? t("切换到冰晶日光", "Switch to Daylight") : t("切换到黑曜石深色", "Switch to Dark")}
                onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              >
                {theme === "dark" ? <Moon size={12.5} strokeWidth={2.1} /> : <Sun size={12.5} strokeWidth={2.1} />}
              </button>

              <button
                type="button"
                className="os-sysicon-btn os-menubar-battery os-sysicon-optional"
                aria-label={t("电量与系统遥测状态 88%", "Battery & system telemetry 88%")}
                title={t("打开 AI 额度与引擎状态", "Open AI Quota & System Telemetry")}
                onClick={() => window.dispatchEvent(new window.Event(OPEN_STATUS_EVENT))}
              >
                <svg width="20" height="10" viewBox="0 0 20 10" fill="none" aria-hidden="true">
                  <rect x="0.75" y="0.75" width="16.5" height="8.5" rx="2.4" stroke="currentColor" strokeOpacity="0.82" strokeWidth="1.2" />
                  <rect x="2.3" y="2.2" width="12.2" height="5.6" rx="1.2" fill="currentColor" />
                  <path d="M18.4 3.2C19.1 3.2 19.6 3.7 19.6 4.4V5.6C19.6 6.3 19.1 6.8 18.4 6.8V3.2Z" fill="currentColor" fillOpacity="0.72" />
                </svg>
              </button>

              <button
                type="button"
                className="os-sysicon-btn"
                aria-label={t("全局聚焦搜索 (⌘K)", "Spotlight search (⌘K)")}
                title={t("全局命令与搜索 (⌘K)", "Spotlight & Command Palette (⌘K)")}
                onClick={openLaunchpad}
              >
                <Search size={12} strokeWidth={2.2} />
              </button>

              <MenuBarPerfButton t={t} />

              <button
                ref={ccTriggerRef}
                type="button"
                className="os-cc-trigger"
                aria-label={t("打开控制中心", "Open Control Center")}
                aria-expanded={ccOpen}
                aria-haspopup="dialog"
                title={t("冰晶控制中心", "Ice-Crystal Control Center")}
                onClick={() => setCcOpen((v) => !v)}
              >
                <svg width="15" height="12" viewBox="0 0 15 12" fill="none" aria-hidden="true">
                  <rect x="0.6" y="0.7" width="13.8" height="4.4" rx="2.2" stroke="currentColor" strokeWidth="1.15" />
                  <circle cx="11.7" cy="2.9" r="1.55" fill="currentColor" />
                  <rect x="0.6" y="6.9" width="13.8" height="4.4" rx="2.2" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.15" />
                  <circle cx="3.3" cy="9.1" r="1.55" fill="currentColor" />
                </svg>
              </button>
            </div>
          </div>
          <MenuBarClock locale={locale} />
        </div>
      </DesktopMenuBar>

      <MemoControlCenter
        open={ccOpen}
        onClose={() => setCcOpen(false)}
        pageTitle={titles[page]}
        focused={page === "resume" && focused}
        windowFloating={windowFloating}
        onToggleWindowFloat={toggleWindowFloat}
        onOpenLaunchpad={openLaunchpad}
        onOpenSettings={() => openSettings()}
        desktopWidgetsOpen={desktopWidgetsOpen}
        onToggleDesktopWidgets={toggleDesktopWidgets}
        iphoneMirrorOpen={iphoneMirrorOpen}
        onToggleIphoneMirror={() => setIphoneMirrorOpen((v) => !v)}
        triggerRef={ccTriggerRef}
      />

      <DesktopToastStack />

      <div className="os-stage">
        {(desktopWidgetsVisible || desktopWidgetsMounted) && (
          <Suspense fallback={null}>
            <DesktopWidgetLayer
              open={desktopWidgetsVisible}
              pinnedTop={desktopWidgetsPinTop}
              resetToken={widgetResetToken}
              telemetry={desktopTelemetry}
              onTogglePinTop={toggleDesktopWidgetsPinTop}
              onNavigate={navigate}
              onAiConfig={onAiConfig}
            />
          </Suspense>
        )}

        <MemoStageRail
          open={Boolean(stageRailOpen)}
          page={page}
          theme={theme}
          telemetry={desktopTelemetry}
          recentPages={recentPages}
          onNavigate={navigate}
        />

        {swapGhost && (
          <div
            key={swapGhost.key}
            aria-hidden="true"
            className="os-stage-swap-ghost no-print"
            style={
              {
                left: `${swapGhost.fromRect.left}px`,
                top: `${swapGhost.fromRect.top}px`,
                width: `${swapGhost.fromRect.width}px`,
                height: `${swapGhost.fromRect.height}px`,
                "--ghost-to-x": `${swapGhost.toDx.toFixed(1)}px`,
                "--ghost-to-y": `${swapGhost.toDy.toFixed(1)}px`,
                "--ghost-scale-x": swapGhost.toScaleX.toFixed(3),
                "--ghost-scale-y": swapGhost.toScaleY.toFixed(3),
              } as CSSProperties
            }
            onAnimationEnd={() => setSwapGhost((cur) => (cur?.key === swapGhost.key ? null : cur))}
          >
            <StageWindowMiniPreview
              page={swapGhost.page}
              windowTitle={swapGhost.windowTitle}
              theme={theme}
              telemetry={desktopTelemetry}
            />
          </div>
        )}

        <DesktopWindow
          layoutKey={page}
          title={titles[page]}
          hidden={mainHidden}
          genieCloaked={cloakedTarget === "main"}
          genieSettled={settledTarget === "main"}
          onHide={minimizeMain}
          onSnapModeChange={(mode) => {
            setWindowSnapMode(mode);
            setWindowFloating(mode !== "maximized");
          }}
          actions={
            <>
              {page === "resume" ? (
                <>
                  <div className="studio-mode-switch" role="group" aria-label={t("工作室模式", "Studio mode")}>
                    <button
                      type="button"
                      aria-pressed={resumeTab === "content"}
                      aria-controls="content-panel"
                      onClick={() => (onContent ? onContent() : navigate("resume"))}
                    >
                      {t("内容", "Content")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={resumeTab === "design"}
                      aria-controls="design-panel"
                      onPointerEnter={() => preloadDesktopTarget("resume-design")}
                      onPointerDown={() => preloadDesktopTarget("resume-design")}
                      onFocus={() => preloadDesktopTarget("resume-design")}
                      onClick={onDesign}
                    >
                      {t("设计", "Design")}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="studio-writing-trigger"
                    aria-expanded={sidebar?.open && sidebar.conversation === "writing"}
                    onClick={() =>
                      sidebar?.open && sidebar.conversation === "writing"
                        ? sidebar.hide()
                        : sidebar?.show("conversation", "writing")
                    }
                  >
                    <Sparkles size={14} />
                    <span>{t("写作助手", "Writing assistant")}</span>
                  </button>
                </>
              ) : page === "atlas" || page === "opportunities" ? (
                <div className="os-job-app-switch" role="group" aria-label={t("岗位应用", "Job applications")}>
                  <button
                    type="button"
                    aria-pressed={page === "opportunities"}
                    onPointerEnter={() => preloadDesktopTarget("opportunities")}
                    onPointerDown={() => preloadDesktopTarget("opportunities")}
                    onClick={() => navigate("opportunities")}
                  >
                    {t("岗位与投递", "Jobs")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={page === "atlas"}
                    onPointerEnter={() => preloadDesktopTarget("atlas")}
                    onPointerDown={() => preloadDesktopTarget("atlas")}
                    onClick={() => navigate("atlas")}
                  >
                    {t("地图", "Map")}
                  </button>
                </div>
              ) : null}
              {accountControls}
            </>
          }
        >
          {children}
        </DesktopWindow>

        <DesktopWindow
          title={t("系统设置", "System settings")}
          settings
          layoutKey="settings"
          defaultSnap="centered"
          hidden={!settingsOpen}
          genieCloaked={cloakedTarget === "settings"}
          genieSettled={settledTarget === "settings"}
          onHide={closeSettings}
        >
          {(settingsOpen || settingsMounted) && (
            <Suspense fallback={null}>
              <DesktopSettings request={settingsRequest} onAiConfig={onAiConfig} onNetwork={onNetwork} />
            </Suspense>
          )}
        </DesktopWindow>

        {activeMicroApp && (
          <Suspense fallback={null}>
            <SandboxedAppHost
              app={activeMicroApp}
              availableOffers={availableOffers}
              availableStarCards={availableStarCards}
              onDecision={handleMicroAppDecision}
              onClose={() => setActiveMicroApp(null)}
            />
          </Suspense>
        )}

        {starHudSession.open && (
          <Suspense fallback={null}>
            <StarPrompterHudOverlay fallbackCards={availableStarCards} disableGlobalShortcut />
          </Suspense>
        )}

        {(iphoneMirrorOpen || iphoneMirrorMounted) && (
          <Suspense fallback={null}>
            <IPhoneMirrorWindow
              open={iphoneMirrorOpen}
              genieCloaked={cloakedTarget === "iphone"}
              remoteControlActive={iphoneRemoteControl}
              onToggleRemoteControl={() => setIphoneRemoteControl((v) => !v)}
              onSetRemoteControl={setIphoneRemoteControl}
              onClose={() => {
                setIphoneMirrorOpen(false);
                setIphoneRemoteControl(false);
              }}
              onMinimize={(rect, options) => {
                if (!reduceMotion && canRunGenieCanvas() && rect.width > 40 && rect.height > 40) {
                  const mirrorEl = options?.element ?? shell.current?.querySelector<HTMLElement>(".os-iphone-mirror");
                  const snapshot = mirrorEl ? captureWindowTexture(mirrorEl, { key: "iphone", theme }) : null;
                  const target = resolveDockTarget(page, true);
                  pendingRecaptureRef.current = null;
                  commitCloakedTarget(null);
                  setSettledTarget(null);
                  commitGenieJob({
                    id: ++genieSeqRef.current,
                    mode: "minimize",
                    effect: minimizeEffect,
                    dockPosition,
                    dockSize,
                    slowMotion: Boolean(options?.shiftKey),
                    page: "iphone",
                    targetAppId: page,
                    title: t("iPhone 16 Pro · 无线/USB 镜像", "iPhone 16 Pro · Wireless/USB Mirror"),
                    winRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
                    targetX: target.x,
                    targetY: target.y,
                    neckWidth: Math.round(Math.max(20, Math.min(38, dockSize * 0.56))),
                    theme,
                    snapshot,
                  });
                } else {
                  cancelGenieFlight();
                }
                setIphoneMirrorOpen(false);
              }}
              onNavigate={navigate}
            />
          </Suspense>
        )}

        {(windowedLaunchpadOpen || windowedLaunchpadMounted) && (
          <Suspense fallback={null}>
            <WindowedLaunchpad
              open={windowedLaunchpadOpen}
              onClose={() => setWindowedLaunchpadOpen(false)}
              onNavigate={navigate}
              onOpenMirror={() => setIphoneMirrorOpen(true)}
              onOpenSettings={() => openSettings()}
            />
          </Suspense>
        )}
      </div>

      <GenieMinimizeOverlay
        job={genieJob}
        reduceMotion={reduceMotion}
        onComplete={(completedId, finalMode) => {
          const currentJob = genieJobRef.current;
          if (currentJob && currentJob.id !== completedId) return;
          genieJobRef.current = null;
          pendingRecaptureRef.current = null;
          setGenieJob(null);
          const wasCloaked = cloakedTargetRef.current;
          commitCloakedTarget(null);
          if (finalMode === "restore" && wasCloaked) {
            setSettledTarget(wasCloaked);
            if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
              cancelAnimationFrame(settledRafRef.current);
              settledRafRef.current = window.requestAnimationFrame(() => {
                settledRafRef.current = 0;
                setSettledTarget(null);
              });
            } else {
              setSettledTarget(null);
            }
          }
        }}
      />

      <DesktopDock
        page={page}
        settingsOpen={settingsOpen}
        mainHidden={mainHidden}
        onNavigate={navigate}
        onMinimize={minimizeMain}
        onSettings={(options) => openSettings({ ...options, fromDock: true })}
        onCloseSettings={closeSettings}
        pinnedMicroApps={pinnedMicroApps}
        activeMicroAppId={activeMicroApp?.appId ?? null}
        onOpenMicroApp={(app) => setActiveMicroApp((current) => (current?.appId === app.appId ? null : app))}
      />

      <CommandPalette
        open={shellLaunchpadOpen}
        onClose={() => setShellLaunchpadOpen(false)}
        items={fallbackLaunchpadItems}
        placeholder={t("搜索工作台或壳层指令…", "Search workspaces or shell commands…")}
        emptyLabel={t("未找到匹配项", "No matching commands")}
        ariaLabel={t("全局启动台", "Global Launchpad")}
        triggerSource={launchpadTrigger}
      />
    </div>
  );
}

export const DesktopShell = memo(DesktopShellImpl);
