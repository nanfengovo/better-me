import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import { useAgentSidebar } from "../AgentSidebar";
import { AgentPetCharacter } from "../AgentPetCharacter";
import { resolveAgentPetCharacter } from "../../lib/agent-pet-characters";
import { usePetAgentSignal } from "../../lib/pet-agent-signal";
import { useUiPreferences } from "../../lib/ui-preferences";
import { BUILTIN_PET_MEDIA_PACKS } from "../../lib/pet-media-store";
import { publicAssetUrl } from "../../lib/public-assets";
import { subscribeMinimizeChoreo, type MinimizeChoreoDetail } from "../../lib/desktop-minimize-effect";
import type { InstalledMicroApp } from "../../lib/micro-app-registry";
import { preloadDesktopTarget } from "../../app-shell/workspace-preload";
import { DOCK_APP_MANIFESTS, desktopIcons, type DesktopPage } from "./desktop-app-registry";
import { useDockMagnificationPhysics } from "./useDockMagnificationPhysics";

export { desktopIcons, type DesktopPage };

interface DockRippleState {
  id: number;
  appId: string;
  x: number;
  y: number;
}

export function DesktopDock({
  page,
  settingsOpen,
  mainHidden,
  onNavigate,
  onMinimize,
  onSettings,
  onCloseSettings,
  pinnedMicroApps = [],
  activeMicroAppId = null,
  onOpenMicroApp,
}: {
  page: DesktopPage;
  settingsOpen: boolean;
  mainHidden: boolean;
  onNavigate: (page: DesktopPage, options?: { shiftKey?: boolean }) => void;
  onMinimize: (options?: { shiftKey?: boolean }) => void;
  onSettings: (options?: { shiftKey?: boolean }) => void;
  onCloseSettings: (options?: { shiftKey?: boolean }) => void;
  pinnedMicroApps?: InstalledMicroApp[];
  activeMicroAppId?: string | null;
  onOpenMicroApp?: (app: InstalledMicroApp) => void;
}) {
  const {
    t,
    dockAutoHide = true,
    dockPosition = "bottom",
    dockSize = 48,
    dockMagnification = true,
    dockMagScale = 1.45,
    dockOpacity = 0.28,
    dockBlur = 24,
    reduceMotion = false,
    agentPetId = "pixar-corgi",
    agentPetDisplay = "follow-agent",
  } = useUiPreferences();
  const sidebar = useAgentSidebar();
  const { agentIdentity, followAgentAvailable } = usePetAgentSignal();
  const isAgentOpen = Boolean(sidebar?.open);
  const isAgentBusy = agentIdentity?.phase === "running" || sidebar?.taskState?.status === "running";
  const display = followAgentAvailable ? agentPetDisplay : "classic";
  const character = display === "follow-agent" ? resolveAgentPetCharacter(agentIdentity ?? {}) : display === "classic" ? undefined : display;
  const effortForm = character === agentIdentity?.family ? agentIdentity?.effortForm : undefined;
  const petIdle = BUILTIN_PET_MEDIA_PACKS[agentPetId]?.states.idle;
  const petThumbSrc = petIdle ? publicAssetUrl(petIdle) : desktopIcons.agent;

  const [visible, setVisible] = useState(false);
  const [launching, setLaunching] = useState<string | null>(null);
  const [restoringLaunch, setRestoringLaunch] = useState<string | null>(null);
  const [absorbing, setAbsorbing] = useState<{ appId: string; seq: number } | null>(null);
  const [ripple, setRipple] = useState<DockRippleState | null>(null);

  const dock = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const choreoHideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const absorbTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const rippleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const launchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const restoreLaunchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const peekHideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const rippleSeqRef = useRef(0);
  const absorbSeqRef = useRef(0);
  const choreoRef = useRef<MinimizeChoreoDetail | null>(null);
  const choreoActiveRef = useRef(false);
  const pointer = useRef<number | null>(null);
  const hovered = useRef(false);
  const animate = useRef<() => void>(() => {});
  const [compactViewport, setCompactViewport] = useState(
    () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(max-width: 640px)").matches),
  );
  const [alwaysVisibleDockViewport, setAlwaysVisibleDockViewport] = useState(
    () =>
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(max-width: 940px), (hover: none), (pointer: coarse)").matches),
  );
  const isVertical = (dockPosition === "left" || dockPosition === "right") && !compactViewport;

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const compactMql = window.matchMedia("(max-width: 640px)");
    const visibleMql = window.matchMedia("(max-width: 940px), (hover: none), (pointer: coarse)");
    const sync = () => {
      setCompactViewport(compactMql.matches);
      setAlwaysVisibleDockViewport(visibleMql.matches);
    };
    sync();
    compactMql.addEventListener("change", sync);
    visibleMql.addEventListener("change", sync);
    return () => {
      compactMql.removeEventListener("change", sync);
      visibleMql.removeEventListener("change", sync);
    };
  }, []);

  const triggerRestoreLaunch = useCallback(
    (appId: string) => {
      if (reduceMotion) return;
      clearTimeout(restoreLaunchTimer.current);
      setRestoringLaunch(appId);
      restoreLaunchTimer.current = setTimeout(() => {
        setRestoringLaunch((cur) => (cur === appId ? null : cur));
      }, 340);
    },
    [reduceMotion],
  );

  useEffect(() => {
    const triggerImpact = (targetAppId: string) => {
      if (reduceMotion) return;
      const seq = ++absorbSeqRef.current;
      clearTimeout(absorbTimer.current);
      setAbsorbing({ appId: targetAppId, seq });
      absorbTimer.current = setTimeout(() => {
        setAbsorbing((cur) => (cur?.seq === seq ? null : cur));
      }, 360);

      const dockEl = dock.current;
      const btn = dockEl?.querySelector<HTMLElement>(`[data-dock-app="${targetAppId}"]`);
      let cx = dockEl ? dockEl.offsetWidth * 0.5 : 0;
      let cy = dockEl ? dockEl.offsetHeight * 0.5 : 0;
      if (dockEl && btn) {
        const dockRect = dockEl.getBoundingClientRect();
        const btnRect = btn.getBoundingClientRect();
        if (dockRect.width > 0 && btnRect.width > 0) {
          cx = btnRect.left - dockRect.left + btnRect.width * 0.5;
          cy = btnRect.top - dockRect.top + btnRect.height * 0.5;
        } else {
          cx = btn.offsetLeft + (btn.offsetWidth || dockSize) * 0.5;
          cy = btn.offsetTop + (btn.offsetHeight || dockSize) * 0.5;
        }
      }
      const rippleId = ++rippleSeqRef.current;
      clearTimeout(rippleTimer.current);
      setRipple({ id: rippleId, appId: targetAppId, x: Math.round(cx), y: Math.round(cy) });
      rippleTimer.current = setTimeout(() => {
        setRipple((cur) => (cur?.id === rippleId ? null : cur));
      }, 420);
    };

    const unsubscribe = subscribeMinimizeChoreo((detail) => {
      if (detail.phase === "start") {
        choreoRef.current = detail;
        choreoActiveRef.current = true;
        clearTimeout(timer.current);
        clearTimeout(choreoHideTimer.current);
        clearTimeout(peekHideTimer.current);
        if (dockAutoHide) setVisible(true);
        if (detail.mode === "restore" && !reduceMotion) triggerRestoreLaunch(detail.targetAppId);
        if (!reduceMotion) animate.current();
        return;
      }
      if (detail.phase === "flight") {
        choreoRef.current = detail;
        choreoActiveRef.current = true;
        if (!reduceMotion) animate.current();
        return;
      }
      if (detail.phase === "impact") {
        choreoRef.current = detail;
        choreoActiveRef.current = true;
        triggerImpact(detail.targetAppId);
        if (!reduceMotion) animate.current();
        return;
      }
      if (detail.phase === "complete") {
        choreoRef.current = null;
        choreoActiveRef.current = false;
        if (!reduceMotion) animate.current();
        if (dockAutoHide) {
          clearTimeout(choreoHideTimer.current);
          choreoHideTimer.current = setTimeout(() => {
            if (!choreoActiveRef.current && !hovered.current && !dock.current?.contains(document.activeElement)) {
              setVisible(false);
            }
          }, 520);
        }
      }
    });

    const onPeekDock = () => {
      if (!dockAutoHide) return;
      clearTimeout(timer.current);
      clearTimeout(peekHideTimer.current);
      setVisible(true);
      peekHideTimer.current = setTimeout(() => {
        if (!choreoActiveRef.current && !hovered.current && !dock.current?.contains(document.activeElement)) {
          setVisible(false);
        }
      }, 950);
    };

    window.addEventListener("betterme:peek-dock", onPeekDock);
    return () => {
      unsubscribe();
      window.removeEventListener("betterme:peek-dock", onPeekDock);
      choreoRef.current = null;
      choreoActiveRef.current = false;
      clearTimeout(choreoHideTimer.current);
      clearTimeout(absorbTimer.current);
      clearTimeout(rippleTimer.current);
      clearTimeout(peekHideTimer.current);
      clearTimeout(launchTimer.current);
      clearTimeout(restoreLaunchTimer.current);
      setAbsorbing(null);
      setRipple(null);
      setRestoringLaunch(null);
    };
  }, [dockAutoHide, dockSize, reduceMotion, triggerRestoreLaunch]);

  useEffect(() => () => clearTimeout(timer.current), []);

  useDockMagnificationPhysics({
    dockRef: dock,
    pointerRef: pointer,
    choreoRef,
    animateRef: animate,
    reduceMotion,
    pinnedMicroAppsCount: pinnedMicroApps.length,
    isVertical,
    dockPosition,
    dockMagnification,
    dockMagScale,
    dockSize,
  });

  function reveal() {
    clearTimeout(timer.current);
    setVisible(true);
  }

  function hideLater() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!choreoActiveRef.current && !hovered.current && !dock.current?.contains(document.activeElement)) {
        setVisible(false);
      }
    }, 200);
  }

  function enter() {
    hovered.current = true;
    reveal();
  }

  function leave() {
    hovered.current = false;
    pointer.current = null;
    animate.current();
    hideLater();
  }

  function move(event: PointerEvent) {
    if (event.pointerType === "mouse") {
      pointer.current = isVertical ? event.clientY : event.clientX;
      animate.current();
    }
  }

  function triggerColdLaunch(id: string) {
    clearTimeout(launchTimer.current);
    setLaunching(id);
    launchTimer.current = setTimeout(() => setLaunching((current) => (current === id ? null : current)), 620);
  }

  function activate(id: DesktopPage | "settings", event: MouseEvent<HTMLButtonElement>) {
    const shiftKey = Boolean(event.shiftKey);
    if (id === "settings") {
      if (settingsOpen) {
        onCloseSettings({ shiftKey });
      } else {
        triggerColdLaunch(id);
        onSettings({ shiftKey });
      }
      return;
    }
    if (!settingsOpen && !activeMicroAppId && page === id && !mainHidden) {
      onMinimize({ shiftKey });
      return;
    }
    if (page === id && mainHidden) {
      triggerRestoreLaunch(id);
      onNavigate(id, { shiftKey });
      return;
    }
    triggerColdLaunch(id);
    onNavigate(id, { shiftKey });
  }

  const effectivePosition = compactViewport ? "bottom" : dockPosition;

  return (
    <div
      className="os-dock-system no-print"
      data-position={effectivePosition}
      data-auto-hide={dockAutoHide}
      data-visible={visible}
      style={
        {
          "--dock-local-size": `${dockSize}px`,
          "--dock-local-opacity": dockOpacity,
          "--dock-local-blur": `${dockBlur}px`,
        } as CSSProperties
      }
    >
      <div
        className={`os-dock-edge is-${effectivePosition}`}
        aria-hidden="true"
        onPointerEnter={enter}
        onPointerLeave={leave}
      />
      <nav
        className={`os-dock is-${effectivePosition}`}
        ref={dock}
        aria-label={t("应用程序 Dock", "Application Dock")}
        onPointerEnter={enter}
        onPointerMove={move}
        onPointerLeave={leave}
        onFocus={reveal}
        onBlur={hideLater}
      >
        {ripple && !reduceMotion && (
          <span className="os-dock-ripple-layer" aria-hidden="true">
            <span
              key={ripple.id}
              className="os-dock-ripple"
              data-ripple-app={ripple.appId}
              style={{ left: `${ripple.x}px`, top: `${ripple.y}px` }}
              onAnimationEnd={() => setRipple((cur) => (cur?.id === ripple.id ? null : cur))}
            />
          </span>
        )}
        {DOCK_APP_MANIFESTS.map((manifest) => {
          const item = { id: manifest.id as DesktopPage | "settings" };
          const label = t(manifest.dockLabel.zh, manifest.dockLabel.en);
          const isMinimized = item.id !== "settings" && page === item.id && mainHidden;
          return (
            <button
              key={item.id}
              type="button"
              data-dock-app={item.id}
              data-launching={launching === item.id}
              data-absorbing={absorbing?.appId === item.id ? "true" : undefined}
              data-minimized={isMinimized ? "true" : undefined}
              data-restoring-launch={restoringLaunch === item.id ? "true" : undefined}
              aria-label={label}
              aria-pressed={item.id === "settings" ? settingsOpen : page === item.id && !mainHidden && !activeMicroAppId && !settingsOpen}
              onPointerEnter={() => preloadDesktopTarget(item.id)}
              onPointerDown={() => preloadDesktopTarget(item.id)}
              onFocus={() => preloadDesktopTarget(item.id)}
              onClick={(event) => activate(item.id, event)}
              style={{ width: dockSize, height: dockSize + 4 }}
            >
              <span className="os-app-icon" style={{ width: dockSize, height: dockSize }}>
                <img src={manifest.iconSrc} width={256} height={256} alt="" draggable={false} />
              </span>
              <span className="os-dock-label">
                <span>{label}</span>
                {isMinimized && <small className="os-dock-label-hint">{t("已最小化", "Minimized")}</small>}
              </span>
              <span className="os-running-dot" />
            </button>
          );
        })}
        {pinnedMicroApps.map((microApp) => (
          <button
            key={microApp.appId}
            type="button"
            data-dock-microapp={microApp.appId}
            data-launching={launching === microApp.appId}
            aria-label={microApp.name}
            aria-pressed={activeMicroAppId === microApp.appId}
            onPointerEnter={() => preloadDesktopTarget("microapp")}
            onPointerDown={() => preloadDesktopTarget("microapp")}
            onFocus={() => preloadDesktopTarget("microapp")}
            onClick={() => {
              if (activeMicroAppId !== microApp.appId) triggerColdLaunch(microApp.appId);
              onOpenMicroApp?.(microApp);
            }}
            style={{ width: dockSize, height: dockSize + 4 }}
          >
            <span className="os-app-icon" style={{ width: dockSize, height: dockSize }}>
              <img src={desktopIcons.microapp} width={256} height={256} alt="" draggable={false} />
            </span>
            <span className="os-dock-label">{microApp.name}</span>
            <span className="os-running-dot" />
          </button>
        ))}
        {!isVertical && (
          <div className="os-dock-companion" role="group" aria-label={t("Agent 桌面伴侣胶囊", "Agent companion capsule")}>
            <span className="os-dock-companion-sep" aria-hidden="true" />
            <button
              type="button"
              className="os-dock-companion-pill"
              data-agent-open={isAgentOpen ? "true" : undefined}
              data-agent-busy={isAgentBusy ? "true" : undefined}
              aria-label={t("切换 BetterMe Agent 伴写助手栏", "Toggle BetterMe Agent sidebar")}
              aria-expanded={isAgentOpen}
              title={agentIdentity?.label}
              onClick={() => {
                if (sidebar) {
                  if (sidebar.open) sidebar.hide();
                  else sidebar.show("conversation", "writing");
                } else {
                  onNavigate("agent");
                }
              }}
            >
              <span className="os-dock-companion-avatar" aria-hidden="true">
                {(!dockAutoHide || visible || alwaysVisibleDockViewport) && (
                  character ? <AgentPetCharacter character={character} effortForm={effortForm} avatar />
                    : <img src={petThumbSrc} alt="" decoding="async" draggable={false} />
                )}
              </span>
              <span className="os-dock-companion-copy">
                <strong>{agentIdentity?.provider ?? "BetterMe Agent"}</strong>
                <small>
                  {agentIdentity?.phase === "attention"
                    ? t("待关注", "Needs attention")
                    : isAgentBusy
                    ? t("任务推演进行中…", "Reasoning on task…")
                    : agentIdentity?.model ?? (isAgentOpen
                      ? t("伴写侧栏已展开", "Companion active")
                      : t("伴写与记忆就绪", "Copilot & memory ready"))}
                </small>
              </span>
              <span
                className="os-dock-companion-eq"
                data-active={isAgentBusy || isAgentOpen ? "true" : undefined}
                aria-hidden="true"
              >
                <i />
                <i />
                <i />
              </span>
            </button>
          </div>
        )}
      </nav>
    </div>
  );
}
