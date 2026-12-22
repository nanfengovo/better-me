import { Smartphone } from "lucide-react";
import { usePhoneCollectionNotice, usePhoneCollectionPanel } from "../../lib/phone-collection-notice";
import { CoveLauncher, MemoryNebulaLauncher, RunLauncher } from "../agent-runs/RunLauncher";
import type { PhoneResumeStack } from "../../lib/phone-resume-stack";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import "../../design-system/tokens.css";
import "../../design-system/primitives.css";
import type { FactBase } from "@better-me/core";
import { useAgentSidebar } from "../agent-sidebar-context";
import { CommandPalette } from "../../design-system";
import type { DesktopLiveTelemetry } from "../../lib/desktop-live-telemetry";
import { privateStorage, subscribeIdentityChange } from "../../lib/identity";
import {
  patchSessionContinuity,
  readSessionContinuity,
  subscribeSessionContinuityHydrated,
} from "../../lib/session-continuity";
import { useShellEvent } from "../../lib/shell-bus";
import { isMacPlatform } from "../../lib/shortcuts";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { useMinimizeEffect } from "../../lib/desktop-minimize-effect";
import { useDesktopWallpaper } from "../../lib/use-desktop-wallpaper";
import { ProductMark } from "../ProductMark";
import { DesktopDock, type DesktopPage } from "./DesktopDock";
import { getDesktopWindowTitles } from "./desktop-app-registry";
import type { SnapMode } from "./DesktopWindow";
import { DesktopAppMenu } from "./DesktopAppMenu";
import { DesktopMenuBar } from "./DesktopMenuBar";
import { DesktopMenuDropdowns } from "./DesktopMenuDropdowns";
import { DesktopControlCenter } from "./DesktopControlCenter";
import { DesktopToastStack, dispatchGlassToast } from "./DesktopToastStack";
import { DynamicIsland } from "./DynamicIsland";
import { GenieMinimizeOverlay } from "./GenieMinimizeOverlay";
import { clearWindowTextureCache } from "./captureWindowTexture";
import { useDesktopGenieChoreography } from "./DesktopShell-genie-choreo";
import { DesktopMenuBarStatusCluster, buildFallbackLaunchpadItems } from "./DesktopShell-status-cluster";
import { desktopEventElement, useDesktopMicroAppsAndShortcuts } from "./DesktopShell-microapps-shortcuts";
import { DesktopShellStage } from "./DesktopShell-stage";
import {
  applySlowAerialRate,
  resolveDesktopWallpaperSources,
  useDesktopWallpaperPlayback,
} from "./DesktopShell-wallpaper-url";

const MemoMenuDropdowns = memo(DesktopMenuDropdowns);
const MemoControlCenter = memo(DesktopControlCenter);

function PhoneTaskMenuAction() {
  const { agentCompanionSurface, t } = useUiPreferences();
  const notice = usePhoneCollectionNotice();
  if (agentCompanionSurface !== "hidden" || !notice) return null;
  const action = t("查看本轮查岗", "View this phone search");
  return (
    <button
      type="button"
      className="bm-run-trigger is-menu os-phone-run"
      data-tone={notice.tone}
      aria-label={`${notice.label} · ${action}`}
      aria-live="polite"
      title={[notice.label, notice.detail, action].filter(Boolean).join(" · ")}
      onClick={() => notice.reveal(notice.sessionId)}
    >
      <Smartphone size={15} aria-hidden="true" />
      <span>{notice.label}</span>
    </button>
  );
}

const WIDGETS_OPEN_STORAGE_KEY = "betterme.desktop.widgets.open";
const WIDGETS_PIN_STORAGE_KEY = "betterme.desktop.widgets.pinTop";
const TRAY_EXPANDED_STORAGE_KEY = "betterme.desktop.tray.expanded";

function readBooleanStorage(key: string, fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = privateStorage.getItem(key);
    return raw === "true" ? true : raw === "false" ? false : fallback;
  } catch {
    return fallback;
  }
}

function writeBooleanStorage(key: string, value: boolean): void {
  if (typeof window === "undefined") return;
  try {
    privateStorage.setItem(key, value ? "true" : "false");
  } catch { /* quota/private mode */ }
}

function DesktopShellImpl({
  children,
  page,
  mainHidden,
  setMainHidden,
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
  phoneResumeStack,
  factBase,
}: {
  children: ReactNode;
  page: DesktopPage;
  mainHidden: boolean;
  setMainHidden: Dispatch<SetStateAction<boolean>>;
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
  phoneResumeStack?: PhoneResumeStack;
  factBase?: FactBase;
}) {
  const sidebar = useAgentSidebar();
  const {
    t,
    locale,
    theme,
    setTheme,
    dockAutoHide = true,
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
  const [windowSnapMode, setWindowSnapMode] = useState<SnapMode>(
    () => readSessionContinuity()?.desktopShell?.windowSnapMode ?? "maximized",
  );
  const snapInteractedRef = useRef(false);
  const setWindowSnapModeTracked = useCallback((next: SnapMode | ((prev: SnapMode) => SnapMode)) => {
    setWindowSnapMode((prev) => {
      const resolved = typeof next === "function" ? next(prev) : next;
      if (resolved === prev) return prev;
      snapInteractedRef.current = true;
      return resolved;
    });
  }, []);
  useEffect(() => {
    if (!snapInteractedRef.current) return;
    patchSessionContinuity("desktopShell", { windowSnapMode });
  }, [windowSnapMode]);
  useEffect(() => {
    return subscribeSessionContinuityHydrated((snapshot) => {
      if (snapInteractedRef.current || !snapshot.desktopShell?.windowSnapMode) return;
      setWindowSnapMode(snapshot.desktopShell.windowSnapMode);
    });
  }, []);
  const [windowFloating, setWindowFloating] = useState(false);
  const [microAppSnap, setMicroAppSnap] = useState<{ id: string; mode: SnapMode } | null>(null);
  const handleMicroAppSnap = useCallback((id: string, mode: SnapMode) => {
    setMicroAppSnap((previous) => previous?.id === id && previous.mode === mode ? previous : { id, mode });
  }, []);
  const [shellLaunchpadOpen, setShellLaunchpadOpen] = useState(false);
  const [windowedLaunchpadOpen, setWindowedLaunchpadOpen] = useState(false);
  const [iphoneMirrorOpen, setIphoneMirrorOpen] = useState(false);
  const phoneRequest = usePhoneCollectionPanel()?.request;
  const [iphoneRemoteControl, setIphoneRemoteControl] = useState(false);
  useEffect(() => {
    if (!phoneRequest) return;
    if (sidebar?.open) sidebar.hide();
    setIphoneMirrorOpen(true);
  }, [phoneRequest, sidebar]);
  const [desktopWidgetsOpen, setDesktopWidgetsOpen] = useState(() => readBooleanStorage(WIDGETS_OPEN_STORAGE_KEY, true));
  const [desktopWidgetsPinTop, setDesktopWidgetsPinTop] = useState(() => readBooleanStorage(WIDGETS_PIN_STORAGE_KEY, false));
  const [widgetResetToken, setWidgetResetToken] = useState(0);
  const [trayExpanded, setTrayExpanded] = useState(() => readBooleanStorage(TRAY_EXPANDED_STORAGE_KEY, false));
  const [desktopWidgetsMounted, setDesktopWidgetsMounted] = useState(false);
  const [iphoneMirrorMounted, setIphoneMirrorMounted] = useState(false);
  const [windowedLaunchpadMounted, setWindowedLaunchpadMounted] = useState(false);
  const [launchpadTrigger, setLaunchpadTrigger] = useState<"keyboard" | "pointer">("keyboard");

  const ccTriggerRef = useRef<HTMLButtonElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  // Move the same launchers into the app menu before they collide with the status pill.
  const [compactTools, setCompactTools] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia?.("(max-width: 540px)");
    if (!media) return;
    const sync = () => setCompactTools(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, []);

  useEffect(() => {
    return subscribeIdentityChange(() => {
      clearWindowTextureCache();
      snapInteractedRef.current = false;
      setWindowSnapMode(readSessionContinuity()?.desktopShell?.windowSnapMode ?? "maximized");
      setDesktopWidgetsOpen(readBooleanStorage(WIDGETS_OPEN_STORAGE_KEY, true));
      setDesktopWidgetsPinTop(readBooleanStorage(WIDGETS_PIN_STORAGE_KEY, false));
      setTrayExpanded(readBooleanStorage(TRAY_EXPANDED_STORAGE_KEY, false));
      setSettingsOpen(false);
      setIphoneMirrorOpen(false);
      setIphoneRemoteControl(false);
    });
  }, []);

  const titles: Record<DesktopPage, string> = useMemo(() => getDesktopWindowTitles(t), [t]);
  const {
    genieJob,
    cloakedTarget,
    settledTarget,
    recentPages,
    swapGhost,
    setSwapGhost,
    cancelGenieFlight,
    minimizeMain,
    openSettings: openSettingsWindow,
    closeSettings,
    navigate: navigateWorkspace,
    minimizeIphoneMirror,
    handleGenieComplete,
  } = useDesktopGenieChoreography({
    shellRef: shell,
    page,
    titles,
    theme,
    dockPosition,
    dockSize,
    minimizeEffect,
    reduceMotion,
    stageRailOpen,
    windowSnapMode,
    mainHidden,
    setMainHidden,
    settingsOpen,
    setSettingsOpen,
    setIphoneMirrorOpen,
    onNavigate,
    desktopTelemetry,
    t,
  });

  const toggleDesktopWidgets = useCallback(() => {
    setDesktopWidgetsOpen((prev) => { const next = !prev; writeBooleanStorage(WIDGETS_OPEN_STORAGE_KEY, next); return next; });
  }, []);
  const toggleDesktopWidgetsPinTop = useCallback(() => {
    setDesktopWidgetsPinTop((prev) => { const next = !prev; writeBooleanStorage(WIDGETS_PIN_STORAGE_KEY, next); return next; });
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
    setTrayExpanded((prev) => { const next = !prev; writeBooleanStorage(TRAY_EXPANDED_STORAGE_KEY, next); return next; });
  }, []);

  const {
    pinnedMicroApps,
    activeMicroApp,
    setActiveMicroApp,
    microAppForeground,
    setMicroAppForeground,
    starHudSession,
    availableOffers,
    availableStarCards,
    handleMicroAppDecision,
  } = useDesktopMicroAppsAndShortcuts({
    factBase,
    iphoneMirrorOpen,
    setIphoneMirrorOpen,
    setIphoneRemoteControl,
    setSettingsOpen,
    setSettingsRequest,
    cancelGenieFlight,
    toggleDesktopWidgets,
    t,
  });

  const foregroundMicroApp = microAppForeground && !settingsOpen ? activeMicroApp : null;
  const mainFillsStage = !mainHidden && windowSnapMode === "maximized" && cloakedTarget !== "main";
  const microAppFillsStage = foregroundMicroApp != null &&
    foregroundMicroApp.appId === microAppSnap?.id && microAppSnap.mode === "maximized";
  const reserveCompanionClearance = (page === "autopilot" && mainFillsStage) ||
    (foregroundMicroApp?.appId === "offer-backcheck-radar" && microAppFillsStage);
  useLayoutEffect(() => {
    if (!reserveCompanionClearance) return;
    // Only the floating duplicate is hidden; the Dock still has the Agent.
    const layout = shell.current?.closest(".agent-layout");
    layout?.setAttribute("data-workspace-companion-clearance", "");
    return () => layout?.removeAttribute("data-workspace-companion-clearance");
  }, [reserveCompanionClearance]);
  const navigate = useCallback((...args: Parameters<typeof navigateWorkspace>) => {
    setMicroAppForeground(false);
    navigateWorkspace(...args);
  }, [navigateWorkspace, setMicroAppForeground]);
  const openSettings = useCallback((...args: Parameters<typeof openSettingsWindow>) => {
    setMicroAppForeground(false);
    openSettingsWindow(...args);
  }, [openSettingsWindow, setMicroAppForeground]);

  // This also covers navigation from browser history and workspace links that
  // do not pass through the desktop menu. The sandbox stays mounted.
  useLayoutEffect(() => {
    setMicroAppForeground(false);
  }, [page, setMicroAppForeground]);

  const desktopWidgetsVisible =
    desktopWidgetsOpen &&
    (mainHidden || windowSnapMode !== "maximized" || desktopWidgetsPinTop || Boolean(stageRailOpen && !focused && !sidebar?.open));

  useEffect(() => { if (desktopWidgetsVisible) setDesktopWidgetsMounted(true); }, [desktopWidgetsVisible]);
  useEffect(() => { if (iphoneMirrorOpen) setIphoneMirrorMounted(true); }, [iphoneMirrorOpen]);
  useEffect(() => {
    if (windowedLaunchpadOpen) {
      setWindowedLaunchpadMounted(true);
      return;
    }
    if (!windowedLaunchpadMounted) return;
    const timer = setTimeout(() => setWindowedLaunchpadMounted(false), 220);
    return () => clearTimeout(timer);
  }, [windowedLaunchpadOpen, windowedLaunchpadMounted]);
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const reduced = reduceMotion ? "true" : "false";
    document.documentElement.dataset.reduceMotion = reduced;
    document.documentElement.dataset.reducedMotion = reduced;
  }, [reduceMotion]);
  useLayoutEffect(() => {
    if (typeof document === "undefined" || !document.body) return;
    if (settingsOpen) document.body.dataset.settingsOpen = "true";
    else delete document.body.dataset.settingsOpen;
    return () => {
      if (document.body) delete document.body.dataset.settingsOpen;
    };
  }, [settingsOpen]);
  useEffect(() => {
    if (!settingsOpen) {
      // A deep link is a one-time request. It must not override a later launch from the toolbar.
      setSettingsRequest(undefined);
      return;
    }
    // Portal registration and category changes must not move focus back to the window controls.
    shell.current?.querySelector<HTMLButtonElement>(".os-settings-window .os-traffic button")?.focus({ preventScroll: true });
  }, [settingsOpen, settingsRequest?.id]);
  useEffect(() => {
    if (settingsOpen) {
      setSettingsMounted(true);
      if (sidebar?.open && typeof window !== "undefined" && window.matchMedia?.("(max-width: 940px), (max-height: 500px)").matches) {
        sidebar.hide();
      }
      return;
    }
    if (!settingsMounted) return;
    if (genieJob?.page === "settings" || cloakedTarget === "settings") return;
    const timer = setTimeout(() => setSettingsMounted(false), 260);
    return () => clearTimeout(timer);
  }, [settingsOpen, settingsMounted, sidebar, genieJob?.page, cloakedTarget]);

  const selectWindowSnap = useCallback((mode: SnapMode) => {
    cancelGenieFlight();
    setMainHidden(false);
    if (typeof window === "undefined") return;
    const Ctor = window.CustomEvent ?? CustomEvent;
    window.dispatchEvent(new Ctor("betterme:set-window-snap", { detail: mode }));
  }, [cancelGenieFlight, setMainHidden]);

  const toggleShowDesktop = useCallback(() => {
    if (mainHidden) navigate(page);
    else minimizeMain();
  }, [mainHidden, navigate, page, minimizeMain]);

  const openLaunchpad = useCallback(() => {
    if (typeof window === "undefined") return;
    const mac = isMacPlatform();
    const KeyEvt = window.KeyboardEvent ?? KeyboardEvent;
    const synth = new KeyEvt("keydown", { key: "k", code: "KeyK", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true });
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
  }, [cancelGenieFlight, setMainHidden]);

  useShellEvent("betterme:open-memory-network", () => {
    // The global dialog owns a hidden desktop; do not revive or replace its windows.
    if (mainHidden) return;
    cancelGenieFlight();
    setMicroAppForeground(false);
    setSettingsOpen(false);
  });

  const fallbackLaunchpadItems = useMemo(
    () =>
      buildFallbackLaunchpadItems({
        open: shellLaunchpadOpen,
        iphoneMirrorOpen,
        theme,
        stageRailOpen,
        t,
        onNavigate: navigate,
        onOpenWindowedLaunchpad: () => setWindowedLaunchpadOpen(true),
        onToggleIphoneMirror: () => setIphoneMirrorOpen((v) => !v),
        onToggleTheme: () => setTheme(theme === "dark" ? "light" : "dark"),
        onToggleStageRail: () => setDesktopPreferences({ stageRailOpen: !stageRailOpen }),
      }),
    [shellLaunchpadOpen, iphoneMirrorOpen, theme, stageRailOpen, t, navigate, setTheme, setDesktopPreferences],
  );

  const isElectron = typeof window !== "undefined" && Boolean(window.desktopApi?.isElectron);
  const {
    computedWallpaperFilter,
    rawWallpaper,
    isBlockedWallpaperScheme,
    customSource,
    isCustomVideo,
    activeVideoUrl,
    activePosterUrl,
    wallpaperSource,
    scenicDefaultUrl,
    isSequoiaScenic,
    sequoiaMode,
  } = resolveDesktopWallpaperSources({
    wallpaper,
    wallpaperBlur,
    theme,
    customEnabled: customWallpaper.data?.enabled,
    customUrl: customWallpaper.url,
    customMediaKind: customWallpaper.data?.mediaKind,
  });

  const videoRef = useRef<HTMLVideoElement>(null);
  const isWallpaperOccluded =
    windowSnapMode === "maximized" &&
    !mainHidden &&
    !stageRailOpen &&
    !windowedLaunchpadOpen &&
    genieJob === null &&
    cloakedTarget === null;

  const effectiveBackdropUrl =
    wallpaperSource ||
    activePosterUrl ||
    (!customSource && !isBlockedWallpaperScheme && !rawWallpaper.includes("..") ? scenicDefaultUrl : undefined);

  const {
    wallpaperLivePlay,
    targetPlaybackRate,
    attachWallpaperMedia,
    isVideoErrored,
    hasActiveVideo,
    isVideoReady,
    fadeBackdrop,
    markVideoReady,
    setVideoErrorUrl,
    syncCanPlay,
  } = useDesktopWallpaperPlayback({
    shellRef: shell,
    videoRef,
    activeVideoUrl,
    isCustomVideo,
    isWallpaperOccluded,
    reduceMotion,
    effectiveBackdropUrl,
  });

  const shouldPlayVideo = Boolean(hasActiveVideo && wallpaperLivePlay && !reduceMotion && page !== "atlas");
  const canPlayWallpaperVideo = shouldPlayVideo && !isWallpaperOccluded;
  syncCanPlay(canPlayWallpaperVideo);

  const tools = <>
    <RunLauncher placement="menu"/>
    <CoveLauncher placement="menu"/>
    <MemoryNebulaLauncher placement="menu"/>
    <PhoneTaskMenuAction />
  </>;

  return (
    <div
      ref={shell}
      className="os-desktop"
      data-page={page}
      data-studio={page === "resume"}
      data-main-snap={mainHidden ? undefined : windowSnapMode}
      data-workspace-filled={!stageRailOpen && (mainFillsStage || microAppFillsStage) ? "true" : undefined}
      data-settings-open={settingsOpen || undefined}
      data-cc-open={ccOpen ? "true" : undefined}
      data-dock-pinned={!dockAutoHide ? "true" : undefined}
      data-focused={page === "resume" && focused}
      data-stage-rail={Boolean(stageRailOpen)}
      data-widgets={Boolean(desktopWidgetsOpen)}
      data-iphone-mirror={iphoneMirrorOpen ? "true" : undefined}
      data-genie-busy={genieJob !== null || cloakedTarget !== null ? "true" : undefined}
      data-wallpaper={wallpaper}
      data-reduced-motion={reduceMotion}
      data-electron={isElectron}
      onKeyDown={(event) => {
        const el = desktopEventElement(event.target);
        if (event.key === "Escape" && !event.defaultPrevented && settingsOpen && el?.closest(".os-settings-window")) {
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
            preload={attachWallpaperMedia ? (canPlayWallpaperVideo || isVideoReady || isCustomVideo ? "auto" : "metadata") : "none"}
            data-ready={isVideoReady ? "true" : undefined}
            onLoadedMetadata={(event) => {
              applySlowAerialRate(event.currentTarget, targetPlaybackRate);
              if (isCustomVideo && !shouldPlayVideo) markVideoReady();
            }}
            onLoadedData={markVideoReady}
            onCanPlay={markVideoReady}
            onPlay={(event) => applySlowAerialRate(event.currentTarget, targetPlaybackRate)}
            onPlaying={(event) => applySlowAerialRate(event.currentTarget, targetPlaybackRate)}
            onError={() => setVideoErrorUrl(activeVideoUrl)}
            style={{ display: isVideoErrored ? "none" : undefined, objectFit: customSource ? customWallpaper.data?.fit : "cover" }}
          />
        )}
        {wallpaperSource && (
          <img
            key={wallpaperSource}
            src={wallpaperSource}
            alt=""
            draggable={false}
            decoding="async"
            onError={(event) => { event.currentTarget.style.display = "none"; }}
            style={{ objectFit: customSource ? customWallpaper.data?.fit : "cover" }}
          />
        )}
        {isSequoiaScenic && !hasActiveVideo && <span className="os-wallpaper-sequoia-rays" aria-hidden="true" />}
        {fadeBackdrop && <span key={fadeBackdrop.key} className="os-wallpaper-fade" aria-hidden="true" style={{ backgroundImage: `url("${fadeBackdrop.url}")` }} />}
      </div>

      <DesktopMenuBar>
        <div className="os-menubar-glass os-menubar-apps">
          <button type="button" className="os-system-brand" onClick={() => navigate("resume")} aria-label={t("返回简历工作室", "Go to resume studio")}>
            <ProductMark size={16} />
            BetterMe
          </button>
          <DesktopAppMenu page={page} title={settingsOpen ? t("系统设置", "System settings") : foregroundMicroApp ? t(foregroundMicroApp.name, foregroundMicroApp.nameEn) : titles[page]} onNavigate={navigate} tools={compactTools ? tools : null} />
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
          {!compactTools && tools}
        </div>
        <DynamicIsland />
        <DesktopMenuBarStatusCluster
          page={page}
          mainHidden={mainHidden}
          settingsOpen={settingsOpen}
          iphoneMirrorOpen={iphoneMirrorOpen}
          windowedLaunchpadOpen={windowedLaunchpadOpen}
          ccOpen={ccOpen}
          trayExpanded={trayExpanded}
          theme={theme}
          locale={locale}
          jobWatchControls={jobWatchControls}
          ccTriggerRef={ccTriggerRef}
          t={t}
          onNavigate={navigate}
          onOpenSettings={() => openSettings()}
          onToggleTrayExpanded={toggleTrayExpanded}
          onToggleIphoneMirror={() => setIphoneMirrorOpen((v) => !v)}
          onToggleWindowedLaunchpad={() => setWindowedLaunchpadOpen((v) => !v)}
          onNetwork={onNetwork}
          onToggleControlCenter={() => setCcOpen((v) => !v)}
          onToggleTheme={() => setTheme(theme === "dark" ? "light" : "dark")}
          onOpenLaunchpad={openLaunchpad}
        />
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

      <DesktopShellStage
        page={page}
        titles={titles}
        theme={theme}
        resumeTab={resumeTab}
        onContent={onContent}
        onDesign={onDesign}
        onAiConfig={onAiConfig}
        onNetwork={onNetwork}
        accountControls={accountControls}
        phoneResumeStack={phoneResumeStack}
        desktopTelemetry={desktopTelemetry}
        stageRailOpen={Boolean(stageRailOpen)}
        recentPages={recentPages}
        swapGhost={swapGhost}
        setSwapGhost={setSwapGhost}
        mainHidden={mainHidden}
        cloakedTarget={cloakedTarget}
        settledTarget={settledTarget}
        minimizeMain={minimizeMain}
        setWindowSnapMode={setWindowSnapModeTracked}
        setWindowFloating={setWindowFloating}
        settingsOpen={settingsOpen}
        settingsMounted={settingsMounted}
        settingsRequest={settingsRequest}
        closeSettings={closeSettings}
        openSettings={() => openSettings()}
        navigate={navigate}
        desktopWidgetsVisible={desktopWidgetsVisible}
        desktopWidgetsMounted={desktopWidgetsMounted}
        desktopWidgetsPinTop={desktopWidgetsPinTop}
        widgetResetToken={widgetResetToken}
        toggleDesktopWidgetsPinTop={toggleDesktopWidgetsPinTop}
        activeMicroApp={activeMicroApp}
        microAppForeground={Boolean(foregroundMicroApp)}
        setActiveMicroApp={setActiveMicroApp}
        onMicroAppSnap={handleMicroAppSnap}
        availableOffers={availableOffers}
        availableStarCards={availableStarCards}
        handleMicroAppDecision={handleMicroAppDecision}
        starHudOpen={starHudSession.open}
        iphoneMirrorOpen={iphoneMirrorOpen}
        iphoneMirrorMounted={iphoneMirrorMounted}
        iphoneRemoteControl={iphoneRemoteControl}
        setIphoneMirrorOpen={setIphoneMirrorOpen}
        setIphoneRemoteControl={setIphoneRemoteControl}
        minimizeIphoneMirror={minimizeIphoneMirror}
        windowedLaunchpadOpen={windowedLaunchpadOpen}
        windowedLaunchpadMounted={windowedLaunchpadMounted}
        setWindowedLaunchpadOpen={setWindowedLaunchpadOpen}
        t={t}
      >
        {children}
      </DesktopShellStage>

      <GenieMinimizeOverlay job={genieJob} reduceMotion={reduceMotion} onComplete={handleGenieComplete} />

      <DesktopDock
        page={page}
        settingsOpen={settingsOpen}
        mainHidden={mainHidden}
        onNavigate={navigate}
        onMinimize={minimizeMain}
        onSettings={(options) => openSettings({ ...options, fromDock: true })}
        onCloseSettings={closeSettings}
        pinnedMicroApps={pinnedMicroApps}
        activeMicroAppId={foregroundMicroApp?.appId ?? null}
        onOpenMicroApp={(app) => {
          if (foregroundMicroApp?.appId === app.appId) {
            setMicroAppForeground(false);
            return;
          }
          if (activeMicroApp?.appId !== app.appId) setActiveMicroApp(app);
          setSettingsOpen(false);
          setMicroAppForeground(true);
        }}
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
