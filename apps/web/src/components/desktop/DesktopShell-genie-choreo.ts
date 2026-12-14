import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { DesktopLiveTelemetry } from "../../lib/desktop-live-telemetry";
import type { MinimizeEffectKind } from "../../lib/desktop-minimize-effect";
import type { DesktopPage } from "./desktop-app-registry";
import type { SnapMode } from "./DesktopWindow";
import { canRunGenieCanvas, type GenieJob } from "./GenieMinimizeOverlay";
import {
  captureWindowTexture,
  evictWindowTexture,
  getCachedWindowTexture,
  type WindowCaptureKey,
} from "./captureWindowTexture";
import { resolveDockIconTarget, useDesktopStageSwapFlip } from "./DesktopShell-stage-flip";

export type { StageSwapGhostState } from "./DesktopShell-stage-flip";

export function useDesktopGenieChoreography({
  shellRef,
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
}: {
  shellRef: RefObject<HTMLDivElement | null>;
  page: DesktopPage;
  titles: Record<DesktopPage, string>;
  theme: "light" | "dark";
  dockPosition: "bottom" | "left" | "right";
  dockSize: number;
  minimizeEffect: MinimizeEffectKind;
  reduceMotion: boolean;
  stageRailOpen: boolean;
  windowSnapMode: SnapMode;
  mainHidden: boolean;
  setMainHidden: Dispatch<SetStateAction<boolean>>;
  settingsOpen: boolean;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setIphoneMirrorOpen: Dispatch<SetStateAction<boolean>>;
  onNavigate: (page: DesktopPage) => void;
  desktopTelemetry?: DesktopLiveTelemetry;
  t: (zh: string, en: string) => string;
}) {
  const genieSeqRef = useRef(0);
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

  const { recentPages, swapGhost, setSwapGhost } = useDesktopStageSwapFlip({
    shellRef,
    page,
    mainHidden,
    stageRailOpen,
    reduceMotion,
    windowSnapMode,
    desktopTelemetry,
    t,
  });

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
    if (genieJobRef.current !== null) commitGenieJob(null);
    if (cloakedTargetRef.current !== null) commitCloakedTarget(null);
    setSettledTarget(null);
  }, [commitGenieJob, commitCloakedTarget]);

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
  }, [page, commitGenieJob, commitCloakedTarget, setMainHidden]);

  useEffect(() => {
    if (reduceMotion) cancelGenieFlight();
  }, [reduceMotion, cancelGenieFlight]);

  useEffect(() => {
    return () => {
      if (settledRafRef.current) cancelAnimationFrame(settledRafRef.current);
    };
  }, []);

  const focusDock = useCallback(
    (id: string) => {
      shellRef.current?.querySelector<HTMLButtonElement>(`[data-dock-app="${id}"]`)?.focus({ preventScroll: true });
    },
    [shellRef],
  );

  useLayoutEffect(() => {
    const pending = pendingRecaptureRef.current;
    if (!pending) return;
    pendingRecaptureRef.current = null;
    const winEl = shellRef.current?.querySelector<HTMLElement>(pending.selector);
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
  }, [recaptureToken, commitGenieJob, shellRef]);

  const resolveDockTarget = useCallback(
    (appId: string, peekDock: boolean) =>
      resolveDockIconTarget(shellRef.current, appId, dockPosition, dockSize, peekDock),
    [dockPosition, dockSize, shellRef],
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
          const winEl = shellRef.current?.querySelector<HTMLElement>(".os-business-window");
          const rect = winEl?.getBoundingClientRect();
          if (winEl && rect && rect.width > 60 && rect.height > 60) {
            const snapshot = captureWindowTexture(winEl, { key: page, theme });
            const winRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
            lastMinimizedRectRef.current = { rect: winRect, viewportWidth: window.innerWidth || 1280, viewportHeight: window.innerHeight || 900 };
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
    [mainHidden, reduceMotion, page, titles, theme, dockPosition, dockSize, minimizeEffect, resolveDockTarget, commitGenieJob, commitCloakedTarget, cancelGenieFlight, setMainHidden, focusDock, shellRef],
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
          const nextJob: GenieJob = {
            id: ++genieSeqRef.current,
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
          if (!isMidMinimizeReversal) cancelGenieFlight();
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
    [settingsOpen, reduceMotion, dockPosition, dockSize, minimizeEffect, theme, resolveDockTarget, t, commitGenieJob, commitCloakedTarget, cancelGenieFlight, setSettingsOpen],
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
          const settingsEl = shellRef.current?.querySelector<HTMLElement>(".os-settings-window");
          const rect = settingsEl?.getBoundingClientRect();
          if (settingsEl && rect && rect.width > 60 && rect.height > 60) {
            const snapshot = captureWindowTexture(settingsEl, { key: "settings", theme });
            const winRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
            lastSettingsRectRef.current = { rect: winRect, viewportWidth: window.innerWidth || 1280, viewportHeight: window.innerHeight || 900 };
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
    [settingsOpen, reduceMotion, dockPosition, dockSize, minimizeEffect, resolveDockTarget, t, theme, commitGenieJob, commitCloakedTarget, cancelGenieFlight, setSettingsOpen, focusDock, shellRef],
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
        const stageRect = shellRef.current?.querySelector<HTMLElement>(".os-stage")?.getBoundingClientRect();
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
        const nextJob: GenieJob = {
          id: ++genieSeqRef.current,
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
        if (!isMidMinimizeReversal) cancelGenieFlight();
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
    [mainHidden, page, reduceMotion, dockPosition, dockSize, minimizeEffect, resolveDockTarget, titles, theme, onNavigate, commitGenieJob, commitCloakedTarget, cancelGenieFlight, setSettingsOpen, setMainHidden, shellRef],
  );

  const minimizeIphoneMirror = useCallback(
    (rect: DOMRect, options?: { element?: HTMLElement | null; shiftKey?: boolean }) => {
      if (!reduceMotion && canRunGenieCanvas() && rect.width > 40 && rect.height > 40) {
        const mirrorEl = options?.element ?? shellRef.current?.querySelector<HTMLElement>(".os-iphone-mirror");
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
    },
    [reduceMotion, shellRef, theme, resolveDockTarget, page, commitCloakedTarget, commitGenieJob, minimizeEffect, dockPosition, dockSize, t, cancelGenieFlight, setIphoneMirrorOpen],
  );

  const handleGenieComplete = useCallback(
    (completedId: number, finalMode: "minimize" | "restore") => {
      const currentJob = genieJobRef.current;
      if (currentJob && currentJob.id !== completedId) return;
      const cacheKey = (currentJob?.page ?? currentJob?.targetAppId) as WindowCaptureKey | undefined;
      genieJobRef.current = null;
      pendingRecaptureRef.current = null;
      setGenieJob(null);
      if (finalMode === "restore" && cacheKey) {
        evictWindowTexture(cacheKey);
      }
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
    },
    [commitCloakedTarget],
  );

  return {
    genieJob,
    cloakedTarget,
    settledTarget,
    recentPages,
    swapGhost,
    setSwapGhost,
    cancelGenieFlight,
    minimizeMain,
    openSettings,
    closeSettings,
    navigate,
    minimizeIphoneMirror,
    handleGenieComplete,
  };
}
