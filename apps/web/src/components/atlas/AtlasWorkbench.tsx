import { MapWindowSession } from "./MapWindowButton";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Columns3, Ellipsis, Expand, FileText, GripHorizontal, GripVertical, LayoutGrid, List, Map as MapIcon, RotateCcw, Shrink } from "lucide-react";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { shouldSkipExitAnimation, useAnimatedPresence } from "../../lib/useAnimatedPresence";
import {
  allocatePaneSizes, clampPaneHeight, clampWorkbenchHeight, defaultWorkbenchLayout, moveWorkbenchPane,
  paneGridTemplate, parseWorkbenchLayout, PANE_MIN_HEIGHT, PANE_MIN_WIDTH, resizePanePair, SPLITTER_SIZE,
  weightsFromSizes, WORKBENCH_LAYOUT_KEY, WORKBENCH_PRESETS,
  type WorkbenchLayout, type WorkbenchPaneId,
} from "./workbench-layout";
import type { AtlasPaneLayout } from "./use-atlas-pane-layout";
import { AtlasSettingsDialog } from "./AtlasSettingsDialog";
import "./atlas-workbench.css";

const PANE_MENU_EXIT_MS = 135;

function WorkbenchPaneMenu({
  label,
  canMoveEarlier,
  canMoveLater,
  moveEarlierLabel,
  moveLaterLabel,
  onMove,
}: {
  label: string;
  canMoveEarlier: boolean;
  canMoveLater: boolean;
  moveEarlierLabel: string;
  moveLaterLabel: string;
  onMove: (delta: -1 | 1) => void;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  const skipExit = shouldSkipExitAnimation(reduceMotion);
  const { mounted, phase, onAnimationEnd } = useAnimatedPresence(open, PANE_MENU_EXIT_MS);

  useEffect(() => {
    if (!open && !mounted && detailsRef.current?.open) {
      detailsRef.current.open = false;
    }
  }, [open, mounted]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !detailsRef.current?.contains(event.target)) {
        if (skipExit && detailsRef.current) detailsRef.current.open = false;
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open, skipExit]);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    if (!detailsRef.current) return;
    if (restoreFocus) detailsRef.current.querySelector("summary")?.focus();
    if (skipExit) detailsRef.current.open = false;
    setOpen(false);
  }, [skipExit]);

  const visualState = mounted ? phase : open ? "open" : "closed";

  return (
    <details
      ref={detailsRef}
      className="atlas-pane-menu"
      data-state={visualState}
      onToggle={(event) => {
        if (event.currentTarget.open) setOpen(true);
        else if (open) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && detailsRef.current?.open && open) {
          event.preventDefault();
          event.stopPropagation();
          closeMenu(true);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          closeMenu(false);
        }
      }}
    >
      <summary
        aria-label={label}
        onClick={(event) => {
          const el = detailsRef.current;
          if (!el || !el.open) return;
          if (!open && mounted) {
            event.preventDefault();
            setOpen(true);
            return;
          }
          if (!skipExit) {
            event.preventDefault();
            closeMenu(false);
          }
        }}
      >
        <Ellipsis size={15} />
      </summary>
      <div
        className="atlas-pane-menu-popover"
        data-state={visualState}
        aria-hidden={phase === "closing" && mounted ? "true" : undefined}
        onAnimationEnd={onAnimationEnd}
      >
        <button
          type="button"
          disabled={!canMoveEarlier}
          onClick={() => {
            onMove(-1);
            if (detailsRef.current) detailsRef.current.open = false;
            setOpen(false);
          }}
        >
          <ArrowUp size={13} />
          {moveEarlierLabel}
        </button>
        <button
          type="button"
          disabled={!canMoveLater}
          onClick={() => {
            onMove(1);
            if (detailsRef.current) detailsRef.current.open = false;
            setOpen(false);
          }}
        >
          <ArrowDown size={13} />
          {moveLaterLabel}
        </button>
      </div>
    </details>
  );
}

type Gesture = {
  pointerId: number; element: HTMLElement; x: number; y: number; startX: number; startY: number;
  kind: "width" | "height" | "reorder"; sizes: number[]; ids: WorkbenchPaneId[]; index: number;
  gridWidth: number; viewportWidth: number; viewportHeight: number;
  pane?: WorkbenchPaneId; height: number; nextHeight: number; target?: WorkbenchPaneId; moved: boolean;
};

/** Layout position, not the position after the user scrolls a page or outer pane. */
function unscrolledTop(element: HTMLElement, top = element.getBoundingClientRect().top): number {
  let result = top + window.scrollY;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent !== document.scrollingElement) result += parent.scrollTop;
  }
  return result;
}

/** The legend can wrap or expand. Relative edges include flex gaps and stay stable on scroll and resize. */
function trailingSpace(workbench: HTMLElement): number {
  const bottom = workbench.getBoundingClientRect().bottom;
  let end = bottom;
  for (let sibling = workbench.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
    const rect = sibling.getBoundingClientRect();
    if (!rect.height) continue;
    const style = window.getComputedStyle(sibling);
    if (style.position === "absolute" || style.position === "fixed") continue;
    end = Math.max(end, rect.bottom + (Number.parseFloat(style.marginBottom) || 0));
  }
  return end - bottom;
}

/** Owns only presentation. Child nodes keep their keys/instances; no job/query dependencies. */
export function AtlasWorkbench({ explore = false, map, jobs, detail, scopeBar, mobileCity, paneStatus, hasDetail, layout, active = true, empty = false, modalSuspended = false, onCloseDetail, detailKey, mapFocusKey, jobsRequest = 0, pickingOnMap = false }: {
  explore?: boolean; map: ReactNode; jobs: ReactNode; detail: ReactNode; scopeBar?: ReactNode; paneStatus?: ReactNode; hasDetail: boolean;
  mobileCity?: { label: string; jobCount: number };
  layout: AtlasPaneLayout; active?: boolean; empty?: boolean; modalSuspended?: boolean;
  jobsRequest?: number;
  onCloseDetail?: () => void; detailKey?: string | number; mapFocusKey?: string; pickingOnMap?: boolean;
}) {
  const { t } = useUiPreferences();
  const prefix = useId();
  const grid = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const panes = useRef(new Map<WorkbenchPaneId, HTMLElement>());
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<number | null>(null);
  const cancelRef = useRef<() => void>(() => {});
  const measureRef = useRef<() => void>(() => {});
  const [preferences, setPreferences] = useState(() => {
    try { return parseWorkbenchLayout(localStorage.getItem(WORKBENCH_LAYOUT_KEY)); }
    catch { return defaultWorkbenchLayout(); }
  });
  const [compare, setCompare] = useState(false);
  const layoutMenu = useRef<HTMLDetailsElement>(null);
  const [width, setWidth] = useState(layout === "wide" ? 1200 : layout === "medium" ? 760 : 390);
  const [automaticHeight, setAutomaticHeight] = useState(520);
  const [focused, setFocused] = useState<WorkbenchPaneId | null>(null);
  const [status, setStatus] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const [mobileView, setMobileView] = useState<"map" | "jobs">(scopeBar ? "jobs" : "map");
  const [detailHidden, setDetailHidden] = useState(false);
  const [canPresentDetail, setCanPresentDetail] = useState(false);
  const narrow = layout === "narrow";
  useEffect(() => { setDetailHidden(false); }, [hasDetail, detailKey]);
  const presented = useRef({ detailKey, jobsRequest });
  useLayoutEffect(() => {
    const previous = presented.current;
    presented.current = { detailKey, jobsRequest };
    if (previous.detailKey !== detailKey || previous.jobsRequest !== jobsRequest) {
      setFocused(current => current === "map" ? null : current);
    }
    if (previous.jobsRequest !== jobsRequest) {
      setMobileView("jobs");
      setDetailHidden(true);
    }
  }, [detailKey, jobsRequest]);
  const prevPickingOnMapRef = useRef(pickingOnMap);
  useEffect(() => {
    if (mapFocusKey && narrow) { setMobileView("map"); setDetailHidden(true); }
  }, [mapFocusKey, narrow]);
  useEffect(() => {
    const wasPicking = prevPickingOnMapRef.current;
    prevPickingOnMapRef.current = pickingOnMap;
    if (!narrow) return;
    if (!wasPicking && pickingOnMap) {
      setMobileView("map");
      setDetailHidden(true);
    } else if (wasPicking && !pickingOnMap) {
      setMobileView("jobs");
    }
  }, [pickingOnMap, narrow]);
  // On phones the desktop window can be shorter than the Atlas workspace.
  // Reveal the switcher and map together, without moving the page during zoom.
  useLayoutEffect(() => {
    const area = grid.current;
    if (!area || !active || !narrow || mobileView !== "map") return;
    const tabs = area.parentElement?.querySelector<HTMLElement>(".atlas-mobile-views");
    const port = [area.closest<HTMLElement>(".atlas-workspace"), area.closest<HTMLElement>(".os-window-content")]
      .find((el): el is HTMLElement => !!el && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1);
    if (!tabs || !port) return;
    const original = port.scrollTop;
    let aligned: number | undefined;
    const reveal = () => {
      if (port.scrollTop !== (aligned ?? original)) return;
      const frame = port.getBoundingClientRect();
      const surface = area.querySelector<HTMLElement>(".atlas-map-card") ?? area;
      const top = tabs.getBoundingClientRect().top;
      if (!frame.height || (top >= frame.top && surface.getBoundingClientRect().bottom <= Math.min(window.innerHeight, frame.bottom))) return;
      const scale = port.offsetHeight ? frame.height / port.offsetHeight : 1;
      port.scrollTop += (top - frame.top) / scale - port.clientTop;
      aligned = port.scrollTop;
    };
    reveal();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(reveal) : undefined;
    observer?.observe(port);
    return () => {
      observer?.disconnect();
      if (aligned !== undefined && port.scrollTop === aligned) port.scrollTop = original;
    };
  }, [active, narrow, mobileView]);
  const wantsMobileDetail = narrow && active && hasDetail && !detailHidden && !modalSuspended;
  useLayoutEffect(() => {
    if (!wantsMobileDetail) {
      setCanPresentDetail(false);
      return;
    }
    const check = () => setCanPresentDetail(!document.querySelector("dialog[open]:not(.atlas-mobile-detail)"));
    check();
    const observer = typeof MutationObserver === "function" ? new MutationObserver(check) : undefined;
    observer?.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"], childList: true });
    return () => observer?.disconnect();
  }, [wantsMobileDetail]);
  const labels = { map: t("地图", "Map"), jobs: t("岗位列表", "Jobs"), detail: t("JD / 详情", "JD / details") };
  const reading = explore && !compare && !narrow && hasDetail && preferences.arrangement === "auto";
  const showFocus = reading && focused === "jobs" ? "detail" : focused;
  const visible = preferences.order.filter(id => narrow ? id === mobileView :
    (id !== "detail" || hasDetail) && (id !== "jobs" || !reading) && (!showFocus || showFocus === id));
  const lastCard = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!reading) {
      if (lastCard.current?.isConnected) lastCard.current.focus({ preventScroll: true });
      lastCard.current = null;
      return;
    }
    const detailPane = panes.current.get("detail");
    if (!detailPane || detailPane.hidden) return;
    lastCard.current = panes.current.get("jobs")?.querySelector<HTMLElement>(".atlas-job-card.selected") ?? null;
    detailPane.querySelector<HTMLElement>(".atlas-return-jobs")?.focus({ preventScroll: true });
  }, [reading, detailKey]);
  useEffect(() => {
    const outside = (e: Event) => {
      const menu = layoutMenu.current;
      if (menu?.open && !menu.contains(e.target as Node)) menu.open = false;
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("focusin", outside); };
  }, []);
  const statusPane = visible.includes("map") ? "map" : visible[0];
  const columns = !focused && preferences.arrangement !== "rows" && layout !== "narrow"
    && width >= visible.reduce((n,id)=>n+PANE_MIN_WIDTH[id],0) + SPLITTER_SIZE * (visible.length-1);
  const weights = reading ? { ...preferences.weights, detail: preferences.weights.jobs } : preferences.weights;
  const sizes = allocatePaneSizes(visible, weights, width);
  // In a tablet split, a wrapped legend can otherwise displace the entire first result.
  // Keep the normal workbench minimum and let the outer workspace scroll to the legend.
  const height = preferences.height ?? (layout === "medium" && columns ? Math.max(520, automaticHeight) : automaticHeight);
  const mapSession = active && visible.includes("map") && !modalSuspended
    ? JSON.stringify([detailKey, jobsRequest, pickingOnMap]) : null;
  const content = {
    map: <MapWindowSession.Provider value={mapSession}>{map}</MapWindowSession.Provider>,
    jobs, detail: narrow ? null : detail,
  };
  const icons = { map: MapIcon, jobs: List, detail: FileText };

  function splitWeights(ids: WorkbenchPaneId[], values: number[]) {
    // A replacement detail occupies the list slot, even when resized.
    return weightsFromSizes(reading ? ids.map(id => id === "detail" ? "jobs" : id) : ids, values, preferences.weights);
  }
  function commit(next: WorkbenchLayout, message?: string) {
    if (layoutMenu.current) layoutMenu.current.open = false;
    setPreferences(next);
    try { localStorage.setItem(WORKBENCH_LAYOUT_KEY, JSON.stringify(next)); setSaveFailed(false); }
    catch { setSaveFailed(true); }
    if (message) setStatus(message);
  }
  function clearVisuals() {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    if (ghost.current) ghost.current.hidden = true;
    grid.current?.removeAttribute("data-gesture");
    for (const element of panes.current.values()) {
      element.removeAttribute("data-drop-target");
      element.removeAttribute("data-drag-source");
    }
  }
  function restoreSize() {
    if (!grid.current) return;
    grid.current.style.gridTemplateColumns = columns ? paneGridTemplate(sizes) : "minmax(0, 1fr)";
    grid.current.style.height = columns || focused ? height + "px" : "auto";
    for (const id of preferences.order) if (!columns && !focused) {
      const element = panes.current.get(id);
      if (element) element.style.height = preferences.rowHeights[id] + "px";
    }
    // React may not rewrite an attribute whose virtual value has not changed.
    grid.current.querySelectorAll<HTMLElement>('.atlas-workbench-divider').forEach((element,index) => {
      element.setAttribute("aria-valuenow", String(Math.round(sizes[index]!/(sizes[index]!+sizes[index+1]!)*100)));
    });
    grid.current.querySelectorAll<HTMLElement>('.atlas-workbench-height').forEach(element => {
      const pane = element.closest<HTMLElement>('[data-workbench-pane]')?.dataset.workbenchPane as WorkbenchPaneId | undefined;
      element.setAttribute("aria-valuenow", String(pane ? preferences.rowHeights[pane] : height));
    });
    const overall = grid.current.parentElement?.querySelector<HTMLElement>(':scope > .atlas-workbench-height');
    overall?.setAttribute("aria-valuenow", String(height));
  }
  function finish(event?: PointerEvent<HTMLElement>, cancel = false) {
    const current = gesture.current;
    if (!current || (event && event.pointerId !== current.pointerId)) return;
    // A resize can beat ResizeObserver/React by one frame. Never persist a drag
    // calculated for a different container or viewport.
    const measured = grid.current?.getBoundingClientRect().width;
    if (!active || (measured && Math.abs(measured-current.gridWidth)>.5)
      || current.viewportWidth!==window.innerWidth || current.viewportHeight!==window.innerHeight) cancel=true;
    if (!cancel && event) {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      current.x = event.clientX; current.y = event.clientY; paintGesture();
    }
    gesture.current = null;
    clearVisuals();
    try { if (current.element.hasPointerCapture?.(current.pointerId)) current.element.releasePointerCapture(current.pointerId); } catch { /* Already released by the UA. */ }
    if (cancel) { restoreSize(); measureRef.current(); setStatus(t("已取消布局调整", "Layout change cancelled")); return; }
    if (current.kind === "width") {
      commit({ ...preferences, weights: splitWeights(current.ids, current.sizes) }, t("模块宽度已调整", "Pane widths updated"));
    } else if (current.kind === "height") {
      commit(current.pane ? { ...preferences, rowHeights: { ...preferences.rowHeights, [current.pane]: current.nextHeight } }
        : { ...preferences, height: current.nextHeight }, t("模块高度已调整", "Pane height updated"));
    } else if (current.moved && current.pane && current.target && current.pane !== current.target) {
      commit({ ...preferences, order: moveWorkbenchPane(preferences.order, current.pane, current.target) }, labels[current.pane] + t("已移动", " moved"));
      requestAnimationFrame(() => panes.current.get(current.pane!)?.querySelector<HTMLButtonElement>(".atlas-pane-drag")?.focus({ preventScroll: true }));
    }
    measureRef.current();
  }
  cancelRef.current = () => finish(undefined, true);

  useLayoutEffect(() => {
    const element = grid.current;
    if (!element || !active) return;
    const scrollport = element.closest<HTMLElement>(".atlas-workspace");
    let cachedPaddingBottom = scrollport ? Number.parseFloat(window.getComputedStyle(scrollport).paddingBottom) || 0 : 0;
    let measureRafId = 0;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || rect.width <= 0) return;
      setWidth(previous => Math.abs(previous-rect.width) < .5 ? previous : rect.width);
      // A gesture paints its own geometry until release. In particular, an
      // observer notification caused by a height drag must not fight the pointer.
      if (gesture.current) return;
      const portRect = scrollport?.getBoundingClientRect();
      const portTop = scrollport && portRect ? unscrolledTop(scrollport, portRect.top) + scrollport.clientTop : 0;
      const viewportRoom = Math.max(0, window.innerHeight - Math.max(0, portTop));
      const available = scrollport && scrollport.clientHeight > 0 ? Math.min(scrollport.clientHeight, viewportRoom) : viewportRoom;
      const offset = scrollport && portRect
        ? rect.top - portRect.top - scrollport.clientTop + scrollport.scrollTop
        : unscrolledTop(element, rect.top);
      const handle = element.parentElement?.querySelector<HTMLElement>(":scope > .atlas-workbench-height");
      const footer = scrollport && element.parentElement?.parentElement === scrollport ? trailingSpace(element.parentElement) : 0;
      const nextHeight = Math.max(280, Math.min(1400, available - offset - cachedPaddingBottom - footer - (handle?.getBoundingClientRect().height ?? 0)));
      setAutomaticHeight(previous => previous === nextHeight ? previous : nextHeight);
    };
    const scheduleMeasure = (refreshPadding = false) => {
      if (refreshPadding && scrollport) {
        cachedPaddingBottom = Number.parseFloat(window.getComputedStyle(scrollport).paddingBottom) || 0;
      }
      if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
        measure();
        return;
      }
      if (measureRafId) return;
      measureRafId = window.requestAnimationFrame(() => {
        measureRafId = 0;
        measure();
      });
    };
    const onResizeEvent = () => scheduleMeasure(true);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(onResizeEvent) : undefined;
    observer?.observe(element);
    if (scrollport) observer?.observe(scrollport);
    // Headers, filters and the footer can change the available space without
    // resizing the grid. Keep observation outside job rows and map content.
    const observeLayoutSiblings = () => {
      for (let node: HTMLElement | null = element; node && node !== scrollport; node = node.parentElement) {
        for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) observer?.observe(sibling);
        if (scrollport && node.parentElement === scrollport) {
          for (let sibling = node.nextElementSibling; sibling; sibling = sibling.nextElementSibling) observer?.observe(sibling);
        }
        if (!scrollport && node === element.parentElement) break;
      }
    };
    observeLayoutSiblings();
    const childObserver = scrollport && typeof MutationObserver === "function"
      ? new MutationObserver(() => { observeLayoutSiblings(); scheduleMeasure(false); })
      : undefined;
    if (scrollport) childObserver?.observe(scrollport, { childList: true });
    const handle = element.parentElement?.querySelector<HTMLElement>(":scope > .atlas-workbench-height");
    if (handle) observer?.observe(handle);
    measureRef.current = measure;
    window.addEventListener("resize", onResizeEvent); measure();
    return () => {
      measureRef.current = () => {};
      if (measureRafId && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(measureRafId);
      }
      childObserver?.disconnect();
      observer?.disconnect();
      window.removeEventListener("resize", onResizeEvent);
    };
  }, [active, columns, focused]);
  useEffect(() => { if (focused === "detail" && !hasDetail) setFocused(null); }, [hasDetail, focused]);
  useEffect(() => { cancelRef.current(); }, [layout, width, hasDetail, active, focused, preferences.arrangement]);
  useEffect(() => {
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && gesture.current) {
        event.preventDefault(); event.stopPropagation(); cancelRef.current();
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      const current = gesture.current; gesture.current = null; clearVisuals();
      try { if (current?.element.hasPointerCapture?.(current.pointerId)) current.element.releasePointerCapture(current.pointerId); } catch { /* Unmount cleanup only. */ }
    };
  }, []);

  function begin(event: PointerEvent<HTMLElement>, kind: Gesture["kind"], index = 0, pane?: WorkbenchPaneId) {
    if (event.button !== 0 || event.isPrimary === false || gesture.current) return;
    event.preventDefault(); event.stopPropagation(); event.currentTarget.focus({ preventScroll: true });
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { return; }
    const startHeight = pane ? preferences.rowHeights[pane] : height;
    const gridWidth = grid.current?.getBoundingClientRect().width || width;
    gesture.current = { pointerId: event.pointerId, element: event.currentTarget, x: event.clientX, y: event.clientY,
      startX: event.clientX, startY: event.clientY, kind, sizes: [...sizes], ids: [...visible], index, pane,
      height: startHeight, nextHeight: startHeight, moved: false, gridWidth, viewportWidth:window.innerWidth, viewportHeight:window.innerHeight };
    grid.current?.setAttribute("data-gesture", kind);
  }
  function paintGesture() {
    frame.current = null;
    const current = gesture.current;
    if (!current) return;
    if (current.kind === "width") {
      // Baseline sizes come from the pointer-down layout, never a moving divider.
      current.sizes = resizePanePair(sizes, current.ids, current.index, current.x-current.startX);
      if (grid.current) grid.current.style.gridTemplateColumns = paneGridTemplate(current.sizes);
      current.element.setAttribute("aria-valuenow", String(Math.round(current.sizes[current.index]! / (current.sizes[current.index]!+current.sizes[current.index+1]!) * 100)));
    } else if (current.kind === "height") {
      current.nextHeight = current.pane ? clampPaneHeight(current.height+current.y-current.startY,current.pane) : clampWorkbenchHeight(current.height+current.y-current.startY);
      const target = current.pane ? panes.current.get(current.pane) : grid.current;
      if (target) target.style.height = current.nextHeight + "px";
      current.element.setAttribute("aria-valuenow", String(current.nextHeight));
    } else {
      if (!current.moved && Math.hypot(current.x-current.startX,current.y-current.startY) < 6) return;
      current.moved = true;
      const hit = current.ids.find(id => {
        const rect = panes.current.get(id)?.getBoundingClientRect();
        return rect && current.x >= rect.left && current.x <= rect.right && current.y >= rect.top && current.y <= rect.bottom;
      });
      current.target = hit;
      for (const [id,element] of panes.current) {
        element.toggleAttribute("data-drop-target", id === hit && id !== current.pane);
        element.toggleAttribute("data-drag-source", id === current.pane);
      }
      if (ghost.current) {
        ghost.current.hidden = false;
        ghost.current.textContent = labels[current.pane!];
        ghost.current.style.transform = "translate3d(" + (current.x+16) + "px," + (current.y+12) + "px,0)";
      }
    }
  }
  function move(event: PointerEvent<HTMLElement>) {
    if (gesture.current?.pointerId !== event.pointerId) return;
    gesture.current.x = event.clientX; gesture.current.y = event.clientY;
    if (frame.current === null) frame.current = requestAnimationFrame(paintGesture);
  }
  const pointerHandlers = { onPointerMove: move, onPointerUp: (event: PointerEvent<HTMLElement>) => finish(event),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => finish(event,true),
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => finish(event,true) };

  function reorder(id: WorkbenchPaneId, delta: number) {
    const index = visible.indexOf(id), neighbour = visible[index+delta];
    if (neighbour) {
      commit({ ...preferences, order: moveWorkbenchPane(preferences.order,id,neighbour) }, labels[id] + t("已移动", " moved"));
      requestAnimationFrame(()=>panes.current.get(id)?.querySelector<HTMLButtonElement>(".atlas-pane-drag")?.focus({preventScroll:true}));
    }
  }
  function resizeKey(event: KeyboardEvent<HTMLElement>, index: number) {
    const step = event.shiftKey ? 80 : 16;
    let delta: number;
    if (event.key === "ArrowLeft") delta = -step;
    else if (event.key === "ArrowRight") delta = step;
    else if (event.key === "Home") delta = -Infinity;
    else if (event.key === "End") delta = Infinity;
    else if (event.key === "Enter") { event.preventDefault(); commit({ ...preferences, weights: { ...WORKBENCH_PRESETS.balanced } }); return; }
    else return;
    event.preventDefault();
    const next = resizePanePair(sizes,visible,index,Number.isFinite(delta) ? delta : delta > 0 ? width : -width);
    commit({ ...preferences, weights: splitWeights(visible, next) });
  }
  function heightKey(event: KeyboardEvent<HTMLElement>, pane?: WorkbenchPaneId) {
    const current = pane ? preferences.rowHeights[pane] : height;
    let next: number;
    if (event.key === "ArrowUp") next = current-(event.shiftKey ? 80 : 24);
    else if (event.key === "ArrowDown") next = current+(event.shiftKey ? 80 : 24);
    else if (event.key === "Home") next = pane ? PANE_MIN_HEIGHT[pane] : 520;
    else if (event.key === "End") next = 1400;
    else if (event.key === "Enter") {
      if (!pane) { event.preventDefault(); commit({ ...preferences, height: null }); return; }
      next = defaultWorkbenchLayout().rowHeights[pane];
    }
    else return;
    event.preventDefault();
    commit(pane ? { ...preferences, rowHeights: { ...preferences.rowHeights, [pane]: clampPaneHeight(next,pane) } }
      : { ...preferences, height: clampWorkbenchHeight(next) });
  }
  function heightHandle(pane?: WorkbenchPaneId) {
    return <div className="atlas-workbench-height" role="separator" tabIndex={0} aria-orientation="horizontal"
      aria-label={pane ? t("调整", "Resize ") + labels[pane] + t("高度", " height") : t("调整工作区高度", "Resize workbench height")}
      aria-valuemin={pane ? PANE_MIN_HEIGHT[pane] : Math.min(520, height)} aria-valuemax={1400} aria-valuenow={pane ? preferences.rowHeights[pane] : height}
      aria-controls={pane ? prefix+"-"+pane : prefix+"-grid"} title={t("上下拖动；方向键微调，Enter 还原高度", "Drag vertically; arrow keys adjust, Enter resets")}
      onPointerDown={event=>begin(event,"height",0,pane)} {...pointerHandlers} onKeyDown={event=>heightKey(event,pane)}>
      <GripHorizontal size={15} aria-hidden="true" />
    </div>;
  }

  return <div className="atlas-workbench" data-mobile={narrow || undefined} data-arrangement={columns ? "columns" : "rows"} data-focused={narrow ? "" : focused ?? ""}>
    {narrow && scopeBar}
    {narrow && <div className="atlas-mobile-views" role="group" aria-label="地图与列表切换">
      <button type="button" aria-pressed={mobileView === "jobs"} aria-controls={prefix+"-jobs"} onClick={() => setMobileView("jobs")}><List size={15} aria-hidden="true" />
        <span className="atlas-mobile-jobs-label" aria-live="polite">
          {mobileCity && mobileView === "map"
            ? mobileCity.label + " · " + mobileCity.jobCount + t(" 个岗位", " jobs")
            : labels.jobs}
        </span>
      </button>
      <button type="button" aria-pressed={mobileView === "map"} aria-controls={prefix+"-map"} onClick={() => setMobileView("map")}><MapIcon size={15} aria-hidden="true" />{t("查看地图", "View map")}</button>
    </div>}
    <div className="atlas-workbench-toolbar" hidden={narrow} role="group" aria-label={t("工作区布局", "Workbench layout")}>
      {!narrow && scopeBar}
      <details className="atlas-layout-menu" ref={layoutMenu} onKeyDown={e => {
        if (e.key === "Escape" && layoutMenu.current?.open) {
          e.stopPropagation(); e.preventDefault(); layoutMenu.current.open = false;
          layoutMenu.current.querySelector("summary")?.focus();
        }
      }}>
      <summary><LayoutGrid size={14} aria-hidden="true" />{t("布局", "Layout")}</summary>
      <div className="atlas-layout-menu-items" onClick={event => {
        if ((event.target as Element).closest("button") && layoutMenu.current) layoutMenu.current.open = false;
      }}>
      {explore && <button type="button" aria-pressed={compare} onClick={() => { setFocused(null); setCompare(!compare); }}>
        {compare ? t("详情替换列表", "Replace list") : t("并排比较列表与详情", "Compare list and details")}
      </button>}
      <div className="atlas-workbench-presets">
        {(["balanced","map","reading"] as const).map(preset=><button key={preset} type="button" disabled={preset==="reading"&&!hasDetail}
          aria-pressed={preferences.arrangement==="auto" && !focused && Object.keys(WORKBENCH_PRESETS[preset]).every(key=>Math.abs(preferences.weights[key as WorkbenchPaneId]-WORKBENCH_PRESETS[preset][key as WorkbenchPaneId])<.01)}
          onClick={()=>{setFocused(null);setCompare(preset === "reading");commit({...preferences,weights:{...WORKBENCH_PRESETS[preset]},arrangement:"auto"});}}>
          {preset==="balanced" ? t("均衡", "Balanced") : preset==="map" ? t("地图优先", "Map first") : t("JD 精读", "Read JD")}
        </button>)}
      </div>
      <button type="button" className="atlas-workbench-arrange" aria-pressed={preferences.arrangement==="rows"}
        onClick={()=>{setFocused(null);commit({...preferences,arrangement:preferences.arrangement==="rows" ? "auto" : "rows"});}}>
        <Columns3 size={13.5} aria-hidden="true" />{preferences.arrangement==="rows" ? t("恢复并排", "Side by side") : t("上下排列", "Stack panes")}
      </button>
      <button type="button" aria-label={t("还原默认工作区布局", "Reset workbench layout")} title={t("还原默认布局", "Reset layout")}
        onClick={()=>{setFocused(null);setCompare(false);commit(defaultWorkbenchLayout(),t("已还原默认布局", "Default layout restored"));}}><RotateCcw size={13.5} aria-hidden="true" /><span className="atlas-reset-layout-label">{t("还原布局","Reset")}</span></button>
      </div>
      </details>
      {saveFailed && <small role="status">{t("布局暂未保存，当前仍可调整", "Layout could not be saved; changes still work")}</small>}
    </div>
    <p id={prefix+"-help"} className="atlas-workbench-sr">{t("拖动模块标题旁的手柄换位，或用 Alt 加方向键移动。拖动分隔条调整大小，Escape 取消。", "Drag a pane handle to reorder, or use Alt plus arrow keys. Drag separators to resize. Escape cancels.")}</p>
    <div ref={grid} id={prefix+"-grid"} className={"atlas-main-grid atlas-workbench-grid " + (hasDetail ? "has-detail" : "is-detail-collapsed") + (empty ? " is-empty-index" : "")}
      style={{gridTemplateColumns:columns ? paneGridTemplate(sizes) : "minmax(0, 1fr)",height:narrow ? undefined : columns||focused ? height : "auto"}}>
      {preferences.order.map(id=>{
        const Icon = icons[id], index = visible.indexOf(id), shown = index >= 0;
        const mapPaneFeed = id === "map" && layout === "medium" && columns;
        return <Fragment key={id}>
          <section ref={element=>{if(element)panes.current.set(id,element);else panes.current.delete(id);}}
            id={prefix+"-"+id} data-workbench-pane={id} className="atlas-workbench-pane" hidden={!shown}
            aria-label={labels[id]} style={{height:!narrow&&!columns&&!focused ? preferences.rowHeights[id] : undefined}}>
            <header className="atlas-workbench-pane-heading">
              <button className="atlas-pane-drag" type="button" aria-label={t("拖动", "Move ") + labels[id] + t("模块换位", " pane")}
                aria-describedby={prefix+"-help"} title={t("拖动换位；Alt + 方向键移动", "Drag to reorder; Alt + arrow keys")}
                onPointerDown={event=>begin(event,"reorder",0,id)} {...pointerHandlers} onKeyDown={event=>{
                  if(event.altKey&&["ArrowLeft","ArrowUp","ArrowRight","ArrowDown"].includes(event.key)){event.preventDefault();reorder(id,["ArrowLeft","ArrowUp"].includes(event.key)?-1:1);}
                }}><GripVertical size={14} aria-hidden="true" /></button>
              {id === "detail" && reading
                ? <button type="button" className="atlas-return-jobs" onClick={onCloseDetail}>‹ {t("返回列表", "Back to results")}</button>
                : <strong><Icon size={13.5} aria-hidden="true" />{labels[id]}</strong>}
              <button type="button" aria-label={(focused===id ? t("还原", "Restore ") : t("放大", "Focus ")) + labels[id] + t("模块", " pane")}
                onClick={()=>setFocused(focused===id?null:id)}>{focused===id ? <Shrink size={13.5} /> : <Expand size={13.5} />}</button>
              <WorkbenchPaneMenu
                label={labels[id]+t("模块选项", " pane options")}
                canMoveEarlier={index > 0}
                canMoveLater={index >= 0 && index < visible.length - 1}
                moveEarlierLabel={t("移到前一个位置", "Move earlier")}
                moveLaterLabel={t("移到后一个位置", "Move later")}
                onMove={(delta) => reorder(id, delta)}
              />
            </header>
            <div className={mapPaneFeed ? "atlas-workbench-pane-body atlas-map-pane-feed" : "atlas-workbench-pane-body"}>
              {content[id]}
              {mapPaneFeed && paneStatus}
            </div>
            {!mapPaneFeed && id === statusPane && paneStatus}
            {!narrow&&!columns&&!focused&&heightHandle(id)}
          </section>
          {shown&&columns&&index<visible.length-1&&<div className="atlas-workbench-divider" role="separator" tabIndex={0} aria-orientation="vertical"
            aria-label={labels[id]+t("与", " and ")+labels[visible[index+1]!]+t("分隔条", " splitter")} aria-valuemin={Math.round(PANE_MIN_WIDTH[id]/(sizes[index]!+sizes[index+1]!)*100)}
            aria-valuemax={Math.round((1-PANE_MIN_WIDTH[visible[index+1]!]/(sizes[index]!+sizes[index+1]!))*100)}
            aria-valuenow={Math.round(sizes[index]!/(sizes[index]!+sizes[index+1]!)*100)} aria-controls={prefix+"-"+id+" "+prefix+"-"+visible[index+1]}
            title={t("左右拖动；方向键微调，双击或 Enter 还原比例", "Drag horizontally; arrows adjust, double-click or Enter resets")}
            onPointerDown={event=>begin(event,"width",index)} {...pointerHandlers} onKeyDown={event=>resizeKey(event,index)}
            onDoubleClick={()=>commit({...preferences,weights:{...WORKBENCH_PRESETS.balanced}})}><span /></div>}
        </Fragment>;
      })}
    </div>
    {!narrow&&(columns||focused)&&heightHandle()}
    {wantsMobileDetail && canPresentDetail && <AtlasSettingsDialog title="岗位详情" className="atlas-mobile-detail" closeLabel="返回岗位列表" onClose={() => { setDetailHidden(true); onCloseDetail?.(); }}>{detail}</AtlasSettingsDialog>}
    <div ref={ghost} className="atlas-workbench-drag-ghost" hidden aria-hidden="true" />
    <p className="atlas-workbench-sr" role="status" aria-live="polite">{status}</p>
  </div>;
}
