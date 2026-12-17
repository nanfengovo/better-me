import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { DesktopLiveTelemetry } from "../../lib/desktop-live-telemetry";
import { DOCK_APP_ORDER, type DesktopPage } from "./desktop-app-registry";
import type { SnapMode } from "./DesktopWindow";
import { getStageWindowTitle } from "./DesktopStageRail";

export interface StageSwapGhostState {
  key: number;
  page: DesktopPage;
  windowTitle: string;
  fromRect: { left: number; top: number; width: number; height: number };
  toDx: number;
  toDy: number;
  toScaleX: number;
  toScaleY: number;
}

export function resolveDockIconTarget(
  shellEl: HTMLElement | null,
  appId: string,
  dockPosition: "bottom" | "left" | "right",
  dockSize: number,
  peekDock: boolean,
): { x: number; y: number } {
  const dockSystem = shellEl?.querySelector<HTMLElement>(".os-dock-system");
  const dockEl = shellEl?.querySelector<HTMLElement>(".os-dock");
  const dockBtn = shellEl?.querySelector<HTMLElement>(`[data-dock-app="${appId}"]`);
  const activePos = dockEl?.classList.contains("is-left")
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
    return { x: Math.max(36, Math.min(window.innerWidth - 36, unscaledX)), y: iconCenterY };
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
  const companionEl = shellEl?.querySelector<HTMLElement>(".os-dock-companion");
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
}

export function useDesktopStageSwapFlip({
  shellRef,
  page,
  mainHidden,
  stageRailOpen,
  reduceMotion,
  windowSnapMode,
  desktopTelemetry,
  t,
}: {
  shellRef: RefObject<HTMLDivElement | null>;
  page: DesktopPage;
  mainHidden: boolean;
  stageRailOpen: boolean;
  reduceMotion: boolean;
  windowSnapMode: SnapMode;
  desktopTelemetry?: DesktopLiveTelemetry;
  t: (zh: string, en: string) => string;
}): {
  recentPages: DesktopPage[];
  swapGhost: StageSwapGhostState | null;
  setSwapGhost: Dispatch<SetStateAction<StageSwapGhostState | null>>;
} {
  const ghostSeqRef = useRef(0);
  const lastStageWinRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const prevPageRef = useRef<DesktopPage>(page);
  const recentPagesRef = useRef<DesktopPage[]>([page]);
  const [recentPages, setRecentPages] = useState<DesktopPage[]>([page]);
  const [swapGhost, setSwapGhost] = useState<StageSwapGhostState | null>(null);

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

  useLayoutEffect(() => {
    if (mainHidden || !stageRailOpen || reduceMotion) return;
    const stageEl = shellRef.current?.querySelector<HTMLElement>(".os-stage");
    const winEl = shellRef.current?.querySelector<HTMLElement>(".os-business-window");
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
  }, [page, mainHidden, stageRailOpen, reduceMotion, windowSnapMode, shellRef]);

  useEffect(() => {
    if (stageRailOpen) setRecentPages(recentPagesRef.current);
  }, [stageRailOpen]);

  useLayoutEffect(() => {
    const outgoing = prevPageRef.current;
    if (outgoing === page) return;
    prevPageRef.current = page;
    const nextRecent = [page, outgoing, ...recentPagesRef.current.filter((p) => p !== page && p !== outgoing)].slice(
      0,
      4,
    );
    recentPagesRef.current = nextRecent;
    if (stageRailOpen) setRecentPages(nextRecent);

    // DOM geometry reads here flush the just-swapped workspace. Only measure
    // when Stage Manager will actually draw a transition.
    if (!stageRailOpen || reduceMotion || mainHidden || typeof window === "undefined") {
      setSwapGhost((prev) => (prev === null ? prev : null));
      return;
    }
    const stageEl = shellRef.current?.querySelector<HTMLElement>(".os-stage");
    if (!stageEl || (stageEl.clientWidth || window.innerWidth) < 760 || window.innerHeight < 420) {
      setSwapGhost((prev) => (prev === null ? prev : null));
      return;
    }
    const winEl = shellRef.current?.querySelector<HTMLElement>(".os-business-window");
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
    setSwapGhost({
      key: ++ghostSeqRef.current,
      page: outgoing,
      windowTitle: stageWindowTitles[outgoing],
      fromRect,
      toDx: hasTo ? toRect!.left + toRect!.width * 0.5 - originCenterX : -380,
      toDy: hasTo ? toRect!.top + toRect!.height * 0.5 - originCenterY : 0,
      toScaleX: hasTo ? Math.max(0.16, Math.min(0.45, toRect!.width / Math.max(1, fromRect.width))) : 0.24,
      toScaleY: hasTo ? Math.max(0.16, Math.min(0.45, toRect!.height / Math.max(1, fromRect.height))) : 0.24,
    });
  }, [page, stageRailOpen, reduceMotion, mainHidden, stageWindowTitles, shellRef]);

  useEffect(() => {
    if (!swapGhost) return;
    const timer = setTimeout(() => {
      setSwapGhost((cur) => (cur?.key === swapGhost.key ? null : cur));
    }, 450);
    return () => clearTimeout(timer);
  }, [swapGhost]);

  return { recentPages, swapGhost, setSwapGhost };
}
