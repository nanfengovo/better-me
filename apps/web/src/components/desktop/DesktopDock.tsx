import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import { useAgentSidebar } from "../AgentSidebar";
import { useUiPreferences } from "../../lib/ui-preferences";
import { BUILTIN_PET_MEDIA_PACKS } from "../../lib/pet-media-store";
import { publicAssetUrl } from "../../lib/public-assets";
import { subscribeMinimizeChoreo, type MinimizeChoreoDetail } from "../../lib/desktop-minimize-effect";
import type { InstalledMicroApp } from "../../lib/micro-app-registry";
import { preloadDesktopTarget } from "../../app-shell/workspace-preload";

export type DesktopPage = "home" | "resume" | "agent" | "opportunities" | "growth" | "resources" | "atlas" | "autopilot";

export const desktopIcons = {
  home: new URL("./assets/icon-home.png", import.meta.url).href,
  atlas: new URL("./assets/icon-atlas.png", import.meta.url).href,
  resume: new URL("./assets/icon-resume.png", import.meta.url).href,
  agent: new URL("./assets/icon-agent.png", import.meta.url).href,
  opportunities: new URL("./assets/icon-opportunities.png", import.meta.url).href,
  growth: new URL("./assets/icon-growth.png", import.meta.url).href,
  resources: new URL("./assets/icon-files.png", import.meta.url).href,
  autopilot: new URL("./assets/icon-autopilot.png", import.meta.url).href,
  mirror: new URL("./assets/icon-mirror.png", import.meta.url).href,
  microapp: new URL("./assets/icon-microapp.png", import.meta.url).href,
  settings: new URL("./assets/icon-settings.png", import.meta.url).href,
};

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (span <= 0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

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
  } = useUiPreferences();
  const sidebar = useAgentSidebar();
  const isAgentOpen = Boolean(sidebar?.open);
  const isAgentBusy = sidebar?.taskState?.status === "running";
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
  const isVertical = (dockPosition === "left" || dockPosition === "right") && !compactViewport;

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mql = window.matchMedia("(max-width: 640px)");
    const sync = () => setCompactViewport(mql.matches);
    sync();
    mql.addEventListener("change", sync);
    return () => mql.removeEventListener("change", sync);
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
        if (dockAutoHide) {
          setVisible(true);
        }
        if (detail.mode === "restore" && !reduceMotion) {
          triggerRestoreLaunch(detail.targetAppId);
        }
        if (!reduceMotion) {
          animate.current();
        }
        return;
      }

      if (detail.phase === "flight") {
        choreoRef.current = detail;
        choreoActiveRef.current = true;
        if (!reduceMotion) {
          animate.current();
        }
        return;
      }

      if (detail.phase === "impact") {
        choreoRef.current = detail;
        choreoActiveRef.current = true;
        triggerImpact(detail.targetAppId);
        if (!reduceMotion) {
          animate.current();
        }
        return;
      }

      if (detail.phase === "complete") {
        choreoRef.current = null;
        choreoActiveRef.current = false;
        if (!reduceMotion) {
          animate.current();
        }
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

  const items = [
    { id: "home", label: t("今日", "Today") },
    { id: "resume", label: t("简历", "Resume") },
    { id: "agent", label: "Agent" },
    { id: "opportunities", label: t("岗位", "Jobs") },
    { id: "atlas", label: t("岗位地图", "Atlas") },
    { id: "growth", label: t("成长", "Growth") },
    { id: "resources", label: t("资料", "Resources") },
    { id: "autopilot", label: t("自动化", "Autopilot") },
    { id: "settings", label: t("系统设置", "System settings") },
  ] as const;

  useEffect(() => {
    const element = dock.current;
    if (!element) return;
    const buttons = Array.from(
      element.querySelectorAll<HTMLButtonElement>("button[data-dock-app], button[data-dock-microapp]"),
    );
    const icons = buttons.map((btn) => btn.querySelector<HTMLElement>(".os-app-icon"));
    const states = buttons.map(() => ({ value: 1, velocity: 0 }));
    const extras = new Float64Array(buttons.length);
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const fine = window.matchMedia("(hover: hover) and (pointer: fine) and (min-width: 941px)");
    let frame = 0, previous = 0;
    let dockOrigin = 0;
    let dockBaseLength = 0;
    let offsets = buttons.map(() => 0);
    let dimensions = buttons.map(() => dockSize);
    let geometryDirty = true;

    // Smooth pointer & hover envelope for liquid, jump-free entry/exit
    let smoothPointer: number | null = null;
    let envelope = 0;
    let envelopeVelocity = 0;

    // Beat 1 approach welcome & neighbor parting state
    let welcomeValue = 0;
    let welcomeTargetIdx = -1;

    // Critically damped spring constants (ζ ≈ 0.97) with fixed 4ms physics sub-steps
    const ITEM_STIFFNESS = 310;
    const ITEM_DAMPING = 34.2;
    const ENVELOPE_STIFFNESS = 250;
    const ENVELOPE_DAMPING = 30.8;
    const MAX_SUBSTEP = 0.004;

    function measureGeometry() {
      if (!element) return;
      const rect = element.getBoundingClientRect();
      dockOrigin = isVertical ? rect.top : rect.left;
      dockBaseLength = (isVertical ? element.offsetHeight : element.offsetWidth) || Math.max(1, buttons.length * (dockSize + 12) + 28);
      offsets = buttons.map(btn => (isVertical ? btn.offsetTop : btn.offsetLeft));
      dimensions = buttons.map(btn => (isVertical ? btn.offsetHeight : btn.offsetWidth) || dockSize);
      geometryDirty = false;
    }

    function markGeometryDirty() {
      geometryDirty = true;
    }

    function reset() {
      cancelAnimationFrame(frame);
      frame = 0;
      pointer.current = null;
      smoothPointer = null;
      envelope = 0;
      envelopeVelocity = 0;
      welcomeValue = 0;
      welcomeTargetIdx = -1;
      buttons.forEach((button, i) => {
        states[i] = { value: 1, velocity: 0 };
        button.style.removeProperty("transform");
        button.style.removeProperty("--dock-item-scale");
        button.style.removeProperty("--dock-dot-offset");
        icons[i]?.style.removeProperty("--dock-welcome-glow");
      });
      element?.style.setProperty("--dock-expansion", "0px");
      element?.style.setProperty("--dock-bg-scale", "1");
      geometryDirty = true;
    }

    function tick(now: number) {
      if (geometryDirty) measureGeometry();
      const rawDt = Math.min(Math.max((now - previous) / 1000 || 1 / 60, 0.001), 1 / 24);
      previous = now;

      const hasPointer = pointer.current !== null;
      if (hasPointer) {
        if (smoothPointer === null) {
          smoothPointer = pointer.current;
        } else {
          // Frame-rate independent low-pass pointer smoothing eliminates micro-step mouse jitter
          const alpha = 1 - Math.exp(-34 * rawDt);
          smoothPointer += (pointer.current! - smoothPointer) * alpha;
        }
      }

      // Beat 1: Compute approach welcome envelope from live minimize progress p ∈ [0.42, 0.86]
      const activeChoreo = choreoRef.current;
      let welcomeTarget = 0;
      if (activeChoreo && activeChoreo.mode === "minimize") {
        const idx = buttons.findIndex((b) => b.dataset.dockApp === activeChoreo.targetAppId);
        if (idx >= 0) {
          welcomeTargetIdx = idx;
          welcomeTarget = smoothstep(0.42, 0.82, activeChoreo.p) * (1 - smoothstep(0.84, 0.96, activeChoreo.p));
        }
      }
      const welcomeAlpha = 1 - Math.exp(-26 * rawDt);
      welcomeValue += (welcomeTarget - welcomeValue) * welcomeAlpha;
      if (welcomeTarget === 0 && welcomeValue < 0.002) {
        welcomeValue = 0;
        welcomeTargetIdx = -1;
      }

      const effectiveMaxScale = dockMagnification
        ? 1 + Math.min(0.22, Math.max(0, dockMagScale - 1) * 0.45)
        : 1;
      const maxBoost = effectiveMaxScale - 1;
      const envelopeTarget = hasPointer && maxBoost > 0 ? 1 : 0;
      const sigma = Math.max(82, dockSize * 1.75);
      const cutoff = sigma * 3.1;
      const twoSigmaSq = 2 * sigma * sigma;

      // Sub-stepped semi-implicit spring integration for identical smoothness at 60Hz/120Hz/144Hz
      const steps = Math.max(1, Math.ceil(rawDt / MAX_SUBSTEP));
      const dt = rawDt / steps;

      for (let step = 0; step < steps; step++) {
        envelopeVelocity += ((envelopeTarget - envelope) * ENVELOPE_STIFFNESS - envelopeVelocity * ENVELOPE_DAMPING) * dt;
        envelope += envelopeVelocity * dt;
        if (envelope < 0) {
          envelope = 0;
          if (envelopeVelocity < 0) envelopeVelocity = 0;
        }

        for (let i = 0; i < states.length; i++) {
          const state = states[i]!;
          let target = 1;
          if (smoothPointer !== null && envelope > 0.0005 && maxBoost > 0) {
            const center = dockOrigin + offsets[i]! + dimensions[i]! / 2;
            const d = Math.abs(smoothPointer - center);
            if (d < cutoff) {
              // Smooth Gaussian bell multiplied by gentle boundary taper for zero edge discontinuity
              const gauss = Math.exp(-(d * d) / twoSigmaSq);
              const edgeRatio = d / cutoff;
              const windowFade = 1 - edgeRatio * edgeRatio;
              target = 1 + maxBoost * envelope * gauss * windowFade;
            }
          }
          state.velocity += ((target - state.value) * ITEM_STIFFNESS - state.velocity * ITEM_DAMPING) * dt;
          state.value += state.velocity * dt;
          if (state.value < 1 && target >= 1) {
            state.value = 1;
            if (state.velocity < 0) state.velocity = 0;
          }
        }
      }

      let moving =
        Math.abs(envelope - envelopeTarget) > 0.0008 ||
        Math.abs(envelopeVelocity) > 0.003 ||
        (hasPointer && smoothPointer !== null && Math.abs(pointer.current! - smoothPointer) > 0.25) ||
        welcomeValue > 0.002 ||
        welcomeTarget > 0.002;

      let expansionSum = 0;
      for (let i = 0; i < states.length; i++) {
        const state = states[i]!;
        if (!hasPointer && Math.abs(state.value - 1) < 0.0006 && Math.abs(state.velocity) < 0.003) {
          state.value = 1;
          state.velocity = 0;
        } else if (Math.abs(state.velocity) > 0.003 || (hasPointer && Math.abs(state.value - 1) > 0.0006)) {
          moving = true;
        }
        const extra = (state.value - 1) * dimensions[i]!;
        extras[i] = extra;
        expansionSum += extra;
      }

      if (!moving && !hasPointer) {
        smoothPointer = null;
        envelope = 0;
        envelopeVelocity = 0;
      }

      const expansion = expansionSum / 2;
      const bgScale = dockBaseLength > 0 ? (dockBaseLength + expansion * 2) / dockBaseLength : 1;

      if (isVertical) {
        let y = -expansion;
        for (let i = 0; i < states.length; i++) {
          const s = states[i]!;
          const extra = extras[i]!;
          const lift = (s.value - 1) * 14;
          const reach = i === welcomeTargetIdx ? 2.5 * welcomeValue : 0;
          const partOffset =
            welcomeTargetIdx >= 0 && welcomeValue > 0.002
              ? i === welcomeTargetIdx - 1
                ? -2.5 * welcomeValue
                : i === welcomeTargetIdx + 1
                  ? 2.5 * welcomeValue
                  : 0
              : 0;
          const popX = dockPosition === "left" ? lift + reach : -(lift + reach);
          const button = buttons[i]!;
          button.style.transform = `translate3d(${popX.toFixed(2)}px,${(y + extra / 2 + partOffset).toFixed(2)}px,0) scale(${s.value.toFixed(4)})`;
          button.style.setProperty("--dock-item-scale", s.value.toFixed(4));
          button.style.setProperty("--dock-dot-offset", `${(-popX / s.value).toFixed(2)}px`);
          const iconEl = icons[i];
          if (iconEl) {
            if (i === welcomeTargetIdx && welcomeValue > 0.002) {
              iconEl.style.setProperty("--dock-welcome-glow", welcomeValue.toFixed(3));
            } else if (iconEl.style.getPropertyValue("--dock-welcome-glow")) {
              iconEl.style.removeProperty("--dock-welcome-glow");
            }
          }
          y += extra;
        }
      } else {
        let x = -expansion;
        for (let i = 0; i < states.length; i++) {
          const s = states[i]!;
          const extra = extras[i]!;
          const lift = (s.value - 1) * 14;
          const reach = i === welcomeTargetIdx ? 2.5 * welcomeValue : 0;
          const partOffset =
            welcomeTargetIdx >= 0 && welcomeValue > 0.002
              ? i === welcomeTargetIdx - 1
                ? -2.5 * welcomeValue
                : i === welcomeTargetIdx + 1
                  ? 2.5 * welcomeValue
                  : 0
              : 0;
          const totalLift = lift + reach;
          const button = buttons[i]!;
          button.style.transform = `translate3d(${(x + extra / 2 + partOffset).toFixed(2)}px,${(-totalLift).toFixed(2)}px,0) scale(${s.value.toFixed(4)})`;
          button.style.setProperty("--dock-item-scale", s.value.toFixed(4));
          button.style.setProperty("--dock-dot-offset", `${(totalLift / s.value).toFixed(2)}px`);
          const iconEl = icons[i];
          if (iconEl) {
            if (i === welcomeTargetIdx && welcomeValue > 0.002) {
              iconEl.style.setProperty("--dock-welcome-glow", welcomeValue.toFixed(3));
            } else if (iconEl.style.getPropertyValue("--dock-welcome-glow")) {
              iconEl.style.removeProperty("--dock-welcome-glow");
            }
          }
          x += extra;
        }
      }
      element!.style.setProperty("--dock-expansion", `${expansion.toFixed(2)}px`);
      element!.style.setProperty("--dock-bg-scale", bgScale.toFixed(5));

      frame = moving ? requestAnimationFrame(tick) : 0;
    }

    animate.current = () => {
      if (reduceMotion || media.matches || !fine.matches) {
        reset();
        return;
      }
      if (!frame) {
        measureGeometry();
        previous = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    window.addEventListener("resize", markGeometryDirty, { passive: true });
    media.addEventListener("change", reset);
    fine.addEventListener("change", reset);
    return () => {
      reset();
      clearTimeout(timer.current);
      window.removeEventListener("resize", markGeometryDirty);
      media.removeEventListener("change", reset);
      fine.removeEventListener("change", reset);
      animate.current = () => {};
    };
  }, [reduceMotion, pinnedMicroApps.length, isVertical, dockPosition, dockMagnification, dockMagScale, dockSize]);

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

  function activate(id: typeof items[number]["id"], event: MouseEvent<HTMLButtonElement>) {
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
    if (!settingsOpen && page === id && !mainHidden) {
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
        {items.map((item) => {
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
              aria-label={item.label}
              aria-pressed={item.id === "settings" ? settingsOpen : page === item.id && !mainHidden}
              onPointerEnter={() => preloadDesktopTarget(item.id)}
              onPointerDown={() => preloadDesktopTarget(item.id)}
              onFocus={() => preloadDesktopTarget(item.id)}
              onClick={(event) => activate(item.id, event)}
              style={{ width: dockSize, height: dockSize + 4 }}
            >
              <span className="os-app-icon" style={{ width: dockSize, height: dockSize }}>
                <img src={desktopIcons[item.id]} width={256} height={256} alt="" draggable={false} />
              </span>
              <span className="os-dock-label">
                <span>{item.label}</span>
                {isMinimized && <small className="os-dock-label-hint">{t("已最小化", "Minimized")}</small>}
              </span>
              <span className="os-running-dot" />
            </button>
          );
        })}
        {pinnedMicroApps.map(microApp => (
          <button
            key={microApp.appId}
            type="button"
            data-dock-microapp={microApp.appId}
            data-launching={launching === microApp.appId}
            aria-label={microApp.name}
            aria-pressed={activeMicroAppId === microApp.appId}
            onClick={() => {
              triggerColdLaunch(microApp.appId);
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
                {(!dockAutoHide || visible) && <img src={petThumbSrc} alt="" decoding="async" draggable={false} />}
              </span>
              <span className="os-dock-companion-copy">
                <strong>BetterMe Agent</strong>
                <small>
                  {isAgentBusy
                    ? t("任务推演进行中…", "Reasoning on task…")
                    : isAgentOpen
                      ? t("伴写侧栏已展开", "Companion active")
                      : t("伴写与记忆就绪", "Copilot & memory ready")}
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
