import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { subscribeIdentityChange } from "../../lib/identity";
import { useUiPreferences } from "../../lib/ui-preferences";
import { DesktopWindowToolbar, INTERACTIVE_TOOLBAR_TARGET } from "./DesktopWindow-toolbar";
import {
  WINDOW_Z_MAX,
  WINDOW_Z_MIN,
  clampCustomWindowLayout,
  computeWindowBounds,
  getWindowZIndex,
  initialWindowLayout,
  promoteWindowInStack,
  readSavedWindowLayouts,
  registerWindowInStack,
  saveWindowLayout,
  subscribeWindowZ,
  unregisterWindowFromStack,
  type WindowBounds,
} from "./DesktopWindow-zstack";
import "./window-resize.css";

export { WINDOW_Z_MIN, WINDOW_Z_MAX };

const edges = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;
type Edge = (typeof edges)[number];
const edgeNames = {
  n: "上边缘",
  s: "下边缘",
  e: "右边缘",
  w: "左边缘",
  ne: "右上角",
  nw: "左上角",
  se: "右下角",
  sw: "左下角",
};

export type SnapMode =
  | "maximized"
  | "split-left"
  | "split-right"
  | "centered"
  | "compact"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right"
  | "custom";

export interface WindowLayoutState {
  snapMode: SnapMode;
  position: { x: number; y: number };
  size: { width: number; height: number };
  opacity?: number;
  blur?: number;
}

export function DesktopWindow({
  title,
  children,
  hidden = false,
  inactive = false,
  settings = false,
  genieCloaked = false,
  genieSettled = false,
  onHide,
  actions,
  layoutKey = "window",
  defaultSnap = "maximized",
  onFocus,
  onSnapModeChange,
}: {
  title: string;
  children: ReactNode;
  hidden?: boolean;
  inactive?: boolean;
  settings?: boolean;
  genieCloaked?: boolean;
  genieSettled?: boolean;
  onHide: (options?: { shiftKey?: boolean }) => void;
  actions?: ReactNode;
  layoutKey?: string;
  defaultSnap?: SnapMode;
  onFocus?: () => void;
  onSnapModeChange?: (mode: SnapMode) => void;
}) {
  const {
    t,
    windowOpacity: globalWindowOpacity = 0.92,
    windowBlur: globalWindowBlur = 24,
    stageRailOpen = false,
    reduceMotion = false,
    setDesktopPreferences,
  } = useUiPreferences();

  const [layouts, setLayouts] = useState<Record<string, WindowLayoutState>>(readSavedWindowLayouts);
  useEffect(() => {
    return subscribeIdentityChange(() => {
      pendingPersistRef.current = null;
      setLayouts(readSavedWindowLayouts());
    });
  }, []);

  const layoutState = layouts[layoutKey] ?? initialWindowLayout(settings, defaultSnap);
  const { snapMode, position, size } = layoutState;
  const currentOpacity = layoutState.opacity ?? globalWindowOpacity;
  const currentBlur = layoutState.blur ?? globalWindowBlur;

  const instanceIdRef = useRef<symbol | null>(null);
  if (instanceIdRef.current === null) {
    instanceIdRef.current = Symbol(layoutKey);
  }
  const instanceId = instanceIdRef.current;

  useLayoutEffect(() => {
    registerWindowInStack(instanceId, settings);
    return () => unregisterWindowFromStack(instanceId);
  }, [instanceId, settings]);

  const zIndex = useSyncExternalStore(
    subscribeWindowZ,
    () => getWindowZIndex(instanceId, settings),
    () => (settings ? 40 : 31),
  );

  const bringToFront = useCallback(() => {
    promoteWindowInStack(instanceId, settings);
    onFocus?.();
  }, [instanceId, onFocus, settings]);

  const prevHiddenRef = useRef(hidden);
  useEffect(() => {
    if (prevHiddenRef.current && !hidden) {
      promoteWindowInStack(instanceId, settings);
    }
    prevHiddenRef.current = hidden;
  }, [hidden, instanceId, settings]);

  const prevLayoutKeyRef = useRef(layoutKey);
  const [stageSwapPhase, setStageSwapPhase] = useState<0 | 1 | 2>(0);
  useLayoutEffect(() => {
    if (prevLayoutKeyRef.current !== layoutKey) {
      prevLayoutKeyRef.current = layoutKey;
      if (!settings && stageRailOpen && !reduceMotion && !hidden && !inactive && node.current) {
        const sourceCard =
          document.querySelector<HTMLElement>(`[data-stage-page="${layoutKey}"] .os-stage-card-window`) ??
          document.querySelector<HTMLElement>(".os-stage-rail");
        const winRect = node.current.getBoundingClientRect();
        const cardRect = sourceCard?.getBoundingClientRect();
        const hasRects = winRect.width > 0 && cardRect && cardRect.width > 0;
        const dx = hasRects ? cardRect.left + cardRect.width * 0.5 - (winRect.left + winRect.width * 0.5) : -380;
        const dy = hasRects ? cardRect.top + cardRect.height * 0.5 - (winRect.top + winRect.height * 0.5) : 0;
        const scale = hasRects ? Math.max(0.22, Math.min(0.45, cardRect.width / Math.max(1, winRect.width))) : 0.3;
        node.current.style.setProperty("--stage-from-x", `${dx.toFixed(1)}px`);
        node.current.style.setProperty("--stage-from-y", `${dy.toFixed(1)}px`);
        node.current.style.setProperty("--stage-from-scale", scale.toFixed(3));
        setStageSwapPhase((phase) => (phase === 1 ? 2 : 1));
      }
    }
  }, [layoutKey, settings, stageRailOpen, reduceMotion, hidden, inactive]);

  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [snapGuide, setSnapGuide] = useState<"left" | "right" | "top" | null>(null);

  const node = useRef<HTMLElement>(null);
  const capture = useRef<{ element: HTMLElement; pointerId: number; layoutKey: string } | null>(null);
  const restoreModes = useRef<Record<string, SnapMode>>({});
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    layoutOrigin: WindowLayoutState["position"];
    wasSnapped: boolean;
    hasDetached: boolean;
    rect: { width: number; height: number };
    bounds: WindowBounds;
  } | null>(null);

  const resize = useRef<{
    edge: Edge;
    pointerId: number;
    x: number;
    y: number;
    rect: DOMRect;
    bounds: WindowBounds;
  } | null>(null);

  const DRAG_PERSIST_INTERVAL_MS = 120;
  const pendingPersistRef = useRef<{ key: string; state: WindowLayoutState } | null>(null);
  const lastPersistAtRef = useRef(0);
  const flushPendingLayout = useCallback(() => {
    const pending = pendingPersistRef.current;
    if (!pending) return;
    pendingPersistRef.current = null;
    lastPersistAtRef.current = 0;
    saveWindowLayout(pending.key, pending.state);
  }, []);

  function updateLayout(patch: Partial<WindowLayoutState>, persistMode: "immediate" | "throttled" = "immediate") {
    setLayouts((prev) => {
      const next = { ...(prev[layoutKey] ?? initialWindowLayout(settings, defaultSnap)), ...patch };
      if (persistMode === "immediate") {
        if (pendingPersistRef.current?.key === layoutKey) pendingPersistRef.current = null;
        lastPersistAtRef.current = 0;
        saveWindowLayout(layoutKey, next);
      } else {
        const now = Date.now();
        if (now - lastPersistAtRef.current >= DRAG_PERSIST_INTERVAL_MS) {
          if (pendingPersistRef.current?.key === layoutKey) pendingPersistRef.current = null;
          lastPersistAtRef.current = now;
          saveWindowLayout(layoutKey, next);
        } else {
          pendingPersistRef.current = { key: layoutKey, state: next };
        }
      }
      return { ...prev, [layoutKey]: next };
    });
  }

  const clearInteraction = useCallback(() => {
    flushPendingLayout();
    dragRef.current = null;
    resize.current = null;
    const owned = capture.current;
    capture.current = null;
    try {
      if (owned?.element.hasPointerCapture?.(owned.pointerId)) owned.element.releasePointerCapture(owned.pointerId);
    } catch { /* ignore */ }
  }, [flushPendingLayout]);

  const cancelInteraction = useCallback(() => {
    clearInteraction();
    setDragging(false);
    setResizing(false);
    setSnapGuide(null);
  }, [clearInteraction]);

  useEffect(() => {
    const onResize = () => {
      cancelInteraction();
      if (!node.current) return;
      const bounds = computeWindowBounds(node.current);
      setLayouts((previous) => {
        const layout = previous[layoutKey];
        if (!layout) return previous;
        const next = clampCustomWindowLayout(layout, bounds);
        if (next === layout) return previous;
        saveWindowLayout(layoutKey, next);
        return { ...previous, [layoutKey]: next };
      });
    };
    window.addEventListener("blur", cancelInteraction);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("blur", cancelInteraction);
      window.removeEventListener("resize", onResize);
      clearInteraction();
    };
  }, [layoutKey, cancelInteraction, clearInteraction]);

  useEffect(() => {
    cancelInteraction();
    if (!node.current || hidden || inactive) return;
    const bounds = computeWindowBounds(node.current);
    setLayouts((previous) => {
      const layout = previous[layoutKey];
      if (!layout) return previous;
      const next = clampCustomWindowLayout(layout, bounds);
      if (next === layout) return previous;
      saveWindowLayout(layoutKey, next);
      return { ...previous, [layoutKey]: next };
    });
  }, [layoutKey, hidden, inactive, cancelInteraction]);

  function applySnap(mode: SnapMode) {
    cancelInteraction();
    if (mode === "maximized" && snapMode !== "maximized") restoreModes.current[layoutKey] = snapMode;
    updateLayout({ snapMode: mode });
  }

  function toggleMaximize() {
    applySnap(snapMode === "maximized" ? (restoreModes.current[layoutKey] ?? "centered") : "maximized");
  }

  useEffect(() => {
    onSnapModeChange?.(snapMode);
  }, [snapMode, onSnapModeChange]);

  const floatHandlersRef = useRef({ settings, inactive, hidden, snapMode, layoutKey, applySnap });
  floatHandlersRef.current = { settings, inactive, hidden, snapMode, layoutKey, applySnap };

  useEffect(() => {
    if (settings || inactive) return;
    const onToggleFloat = () => {
      const cur = floatHandlersRef.current;
      if (cur.hidden) return;
      cur.applySnap(cur.snapMode === "maximized" ? (restoreModes.current[cur.layoutKey] ?? "centered") : "maximized");
    };
    const onSetSnap = (raw: Event) => {
      const nextMode = (raw as CustomEvent<SnapMode>).detail;
      if (nextMode) floatHandlersRef.current.applySnap(nextMode);
    };
    window.addEventListener("betterme:toggle-window-float", onToggleFloat);
    window.addEventListener("betterme:set-window-snap", onSetSnap);
    return () => {
      window.removeEventListener("betterme:toggle-window-float", onToggleFloat);
      window.removeEventListener("betterme:set-window-snap", onSetSnap);
    };
  }, [settings, inactive]);

  function startDrag(event: PointerEvent<HTMLElement>) {
    if (hidden || inactive || event.button !== 0 || (event.target as HTMLElement).closest(INTERACTIVE_TOOLBAR_TARGET)) return;
    if (capture.current?.layoutKey === layoutKey && capture.current.pointerId !== event.pointerId) return;
    event.preventDefault();
    cancelInteraction();
    bringToFront();

    const rect = node.current!.getBoundingClientRect();
    const bounds = computeWindowBounds(node.current!);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origX: rect.left - bounds.x,
      origY: rect.top - bounds.y,
      layoutOrigin: position,
      wasSnapped: snapMode !== "custom",
      hasDetached: false,
      rect,
      bounds,
    };

    capture.current = { element: event.currentTarget, pointerId: event.pointerId, layoutKey };
    lastPersistAtRef.current = 0;
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLElement>) {
    const d = dragRef.current;
    if (hidden || inactive || capture.current?.layoutKey !== layoutKey || !d || d.pointerId !== event.pointerId) return;

    const dx = event.clientX - d.startX;
    const dy = event.clientY - d.startY;
    const dist = Math.hypot(dx, dy);

    if (d.wasSnapped && !d.hasDetached && dist > 8) {
      d.hasDetached = true;
      const floatWidth = Math.min(960, Math.round(window.innerWidth * 0.72), d.bounds.right - d.bounds.left);
      const floatHeight = Math.min(640, Math.round(window.innerHeight * 0.75), d.bounds.bottom - d.bounds.top);
      const newX = Math.max(d.bounds.left, Math.min(d.bounds.right - floatWidth, event.clientX - floatWidth / 2)) - d.bounds.x;
      const newY = Math.max(d.bounds.top, Math.min(d.bounds.bottom - floatHeight, event.clientY - 20)) - d.bounds.y;

      d.origX = newX;
      d.origY = newY;
      d.layoutOrigin = { x: newX, y: newY };
      d.startX = event.clientX;
      d.startY = event.clientY;
      d.rect = { width: floatWidth, height: floatHeight };

      updateLayout(
        { snapMode: "custom", position: { x: newX, y: newY }, size: { width: floatWidth, height: floatHeight } },
        "throttled",
      );
      return;
    }

    if (!d.wasSnapped || d.hasDetached) {
      const nextX = Math.max(d.bounds.left, Math.min(d.bounds.right - d.rect.width, d.bounds.x + d.origX + dx)) - d.bounds.x;
      const nextY = Math.max(d.bounds.top, Math.min(d.bounds.bottom - d.rect.height, d.bounds.y + d.origY + dy)) - d.bounds.y;
      updateLayout({ position: { x: nextX, y: nextY } }, "throttled");

      if (event.clientX < 24) setSnapGuide("left");
      else if (event.clientX > window.innerWidth - 24) setSnapGuide("right");
      else if (event.clientY < 42) setSnapGuide("top");
      else setSnapGuide(null);
    }
  }

  function endDrag(event: PointerEvent<HTMLElement>, commitSnap = false) {
    if (!capture.current || capture.current.pointerId !== event.pointerId) return;
    if (commitSnap && !hidden && !inactive && capture.current.layoutKey === layoutKey && dragRef.current) {
      if (snapGuide === "left") updateLayout({ snapMode: "split-left" });
      else if (snapGuide === "right") updateLayout({ snapMode: "split-right" });
      else if (snapGuide === "top") updateLayout({ snapMode: "maximized" });
    }
    cancelInteraction();
  }

  function startResize(event: PointerEvent<HTMLButtonElement>, edge: Edge) {
    if (hidden || inactive || event.button !== 0) return;
    if (capture.current?.layoutKey === layoutKey && capture.current.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    cancelInteraction();
    event.currentTarget.focus({ preventScroll: true });
    bringToFront();

    const rect = node.current!.getBoundingClientRect();
    const bounds = computeWindowBounds(node.current!);
    applyResize(edge, 0, 0, rect, bounds, "immediate");
    lastPersistAtRef.current = 0;
    resize.current = { edge, pointerId: event.pointerId, x: event.clientX, y: event.clientY, rect, bounds };
    capture.current = { element: event.currentTarget, pointerId: event.pointerId, layoutKey };
    setResizing(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveResize(event: PointerEvent<HTMLButtonElement>) {
    const r = resize.current;
    if (hidden || inactive || capture.current?.layoutKey !== layoutKey || !r || r.pointerId !== event.pointerId) return;
    applyResize(r.edge, event.clientX - r.x, event.clientY - r.y, r.rect, r.bounds, "throttled");
  }

  function applyResize(
    edge: Edge,
    dx: number,
    dy: number,
    rect: DOMRect,
    bounds: WindowBounds,
    persistMode: "immediate" | "throttled" = "immediate",
  ) {
    const minWidth = Math.min(420, bounds.right - bounds.left);
    const minHeight = Math.min(300, bounds.bottom - bounds.top);
    let left = Math.max(bounds.left, Math.min(bounds.right - minWidth, rect.left));
    let right = Math.max(left + minWidth, Math.min(bounds.right, rect.right));
    let top = Math.max(bounds.top, Math.min(bounds.bottom - minHeight, rect.top));
    let bottom = Math.max(top + minHeight, Math.min(bounds.bottom, rect.bottom));

    if (edge.includes("w")) left = Math.max(bounds.left, Math.min(right - minWidth, left + dx));
    if (edge.includes("e")) right = Math.min(bounds.right, Math.max(left + minWidth, right + dx));
    if (edge.includes("n")) top = Math.max(bounds.top, Math.min(bottom - minHeight, top + dy));
    if (edge.includes("s")) bottom = Math.min(bounds.bottom, Math.max(top + minHeight, bottom + dy));

    updateLayout(
      {
        snapMode: "custom",
        position: { x: Math.round(left - bounds.x), y: Math.round(top - bounds.y) },
        size: { width: Math.round(right - left), height: Math.round(bottom - top) },
      },
      persistMode,
    );
  }

  // Move the already-laid-out surface while dragging. Updating inherited position
  // variables on every move would invalidate the entire editor below the window.
  const dragOrigin = dragging && snapMode === "custom" ? dragRef.current?.layoutOrigin : undefined;

  return (
    <>
      {snapGuide && <div className={`os-snap-guide is-${snapGuide}`} aria-hidden="true" />}

      <section
        ref={node}
        onMouseDown={bringToFront}
        className={`os-window ${settings ? "os-settings-window" : "os-business-window"} is-${snapMode}${
          snapMode === "maximized" ? " is-maximized" : ""
        }`}
        aria-label={title}
        data-layout-key={layoutKey}
        data-snap-mode={snapMode}
        data-inactive={inactive}
        data-dragging={dragging}
        data-resizing={resizing}
        data-sized={snapMode === "custom"}
        data-hidden={hidden}
        data-genie-cloaked={genieCloaked && !hidden && !reduceMotion ? "true" : undefined}
        data-genie-settled={genieSettled && !hidden && !reduceMotion ? "true" : undefined}
        data-stage-swap={
          !settings && stageRailOpen && !reduceMotion && stageSwapPhase > 0
            ? stageSwapPhase === 1 ? "a" : "b"
            : undefined
        }
        onAnimationEnd={(event) => {
          if (
            event.target === event.currentTarget &&
            (event.animationName === "os-stage-window-enter" || event.animationName === "os-stage-window-enter-b")
          ) {
            setStageSwapPhase(0);
          }
        }}
        inert={hidden || inactive}
        style={
          {
            "--window-x": `${dragOrigin?.x ?? position.x}px`,
            "--window-y": `${dragOrigin?.y ?? position.y}px`,
            translate: dragOrigin ? `${position.x - dragOrigin.x}px ${position.y - dragOrigin.y}px` : undefined,
            "--window-width": size ? `${size.width}px` : undefined,
            "--window-height": size ? `${size.height}px` : undefined,
            "--window-local-opacity": currentOpacity,
            "--window-local-blur": `${currentBlur}px`,
            "--window-z": zIndex,
          } as CSSProperties
        }
      >
        <DesktopWindowToolbar
          title={title}
          snapMode={snapMode}
          currentOpacity={currentOpacity}
          currentBlur={currentBlur}
          actions={actions}
          windowRef={node}
          t={t}
          onHide={onHide}
          onToggleMaximize={toggleMaximize}
          onApplySnap={applySnap}
          onSetOpacity={(val) => updateLayout({ opacity: val })}
          onSetBlur={(val) => updateLayout({ blur: val })}
          onResetTexture={() => updateLayout({ opacity: undefined, blur: undefined })}
          onApplyTextureToAll={() => {
            setDesktopPreferences({
              windowOpacity: currentOpacity,
              windowBlur: currentBlur,
              menuOpacity: Math.min(currentOpacity, 0.95),
            });
          }}
          onStartDrag={startDrag}
          onMoveDrag={moveDrag}
          onEndDrag={endDrag}
        />

        <div className="os-window-content">{children}</div>

        {edges.map((edge) => (
          <button
            key={edge}
            type="button"
            className={`os-resize-handle os-resize-${edge} no-print`}
            aria-label={t(`拖动${edgeNames[edge]}调整窗口大小`, `Resize window from ${edge}`)}
            title={t("拖动缩放；聚焦后用方向键微调，Shift 加速", "Drag to resize; use arrow keys, Shift for larger steps")}
            onPointerDown={(event) => startResize(event, edge)}
            onPointerMove={moveResize}
            onPointerUp={(event) => endDrag(event, true)}
            onPointerCancel={(event) => endDrag(event, false)}
            onLostPointerCapture={(event) => endDrag(event, false)}
            onKeyDown={(event) => {
              if (hidden || inactive || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
              event.preventDefault();
              event.stopPropagation();
              cancelInteraction();
              const step = event.shiftKey ? 40 : 10;
              const rect = node.current!.getBoundingClientRect();
              applyResize(
                edge,
                event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0,
                event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0,
                rect,
                computeWindowBounds(node.current!),
              );
            }}
          />
        ))}
      </section>
    </>
  );
}
