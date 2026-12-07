import { privateStorage } from "../../lib/identity";
import type { SnapMode, WindowLayoutState } from "./DesktopWindow";

const STORAGE_KEY = "betterme.window.layouts.v2";
export const WINDOW_Z_MIN = 30;
export const WINDOW_Z_MAX = 65;

// Bounded, normalized window focus stack: always stays within [30, 65] so windows never occlude
// ControlCenter (70), WindowedLaunchpad (72), MenuBar (80), Toast (85), or MenuBar Dropdowns (95).
const activeWindowStack: Array<{ id: symbol; settings: boolean }> = [];
const windowZListeners = new Set<() => void>();

function emitWindowZChange() {
  for (const listener of [...windowZListeners]) {
    listener();
  }
}

export function subscribeWindowZ(listener: () => void): () => void {
  windowZListeners.add(listener);
  return () => {
    windowZListeners.delete(listener);
  };
}

export function registerWindowInStack(id: symbol, settings: boolean) {
  if (activeWindowStack.some((item) => item.id === id)) return;
  activeWindowStack.push({ id, settings });
  emitWindowZChange();
}

export function unregisterWindowFromStack(id: symbol) {
  const idx = activeWindowStack.findIndex((item) => item.id === id);
  if (idx < 0) return;
  activeWindowStack.splice(idx, 1);
  emitWindowZChange();
}

export function promoteWindowInStack(id: symbol, settings: boolean) {
  const idx = activeWindowStack.findIndex((item) => item.id === id);
  if (idx >= 0 && idx === activeWindowStack.length - 1) return;
  if (idx >= 0) {
    activeWindowStack.splice(idx, 1);
  }
  activeWindowStack.push({ id, settings });
  emitWindowZChange();
}

export function getWindowZIndex(id: symbol, settings: boolean): number {
  const idx = activeWindowStack.findIndex((item) => item.id === id);
  const rank = idx >= 0 ? idx : activeWindowStack.length;
  const base = WINDOW_Z_MIN + rank;
  const elevated =
    settings && (idx < 0 || idx === activeWindowStack.length - 1) ? Math.max(40, base) : base;
  return Math.max(WINDOW_Z_MIN, Math.min(WINDOW_Z_MAX, elevated));
}

export function initialWindowLayout(settings: boolean, defaultSnap: SnapMode): WindowLayoutState {
  return {
    snapMode: settings ? "centered" : defaultSnap,
    position: { x: settings ? 80 : 20, y: settings ? 40 : 20 },
    size: { width: settings ? 820 : 1000, height: settings ? 620 : 680 },
  };
}

export function computeWindowBounds(element: HTMLElement) {
  const parent = element.parentElement;
  const rect = parent?.getBoundingClientRect();
  const x = (rect?.left ?? 0) + (parent?.clientLeft ?? 0);
  const y = (rect?.top ?? 34) + (parent?.clientTop ?? 0);
  const left = Math.min(window.innerWidth - 1, Math.max(8, x + 8));
  const top = Math.min(window.innerHeight - 1, Math.max(38, y));
  const right = Math.max(
    left + 1,
    Math.min(window.innerWidth - 8, rect && rect.width > 0 ? rect.right - 8 : window.innerWidth - 8),
  );
  const bottom = Math.max(
    top + 1,
    Math.min(window.innerHeight, rect && rect.height > 0 ? rect.bottom : window.innerHeight),
  );
  return { x, y, left, top, right, bottom };
}

export type WindowBounds = ReturnType<typeof computeWindowBounds>;

export function clampCustomWindowLayout(
  layout: WindowLayoutState,
  bounds: WindowBounds,
): WindowLayoutState {
  if (layout.snapMode !== "custom") return layout;
  const width = Math.min(
    bounds.right - bounds.left,
    Math.max(Math.min(420, bounds.right - bounds.left), layout.size.width),
  );
  const height = Math.min(
    bounds.bottom - bounds.top,
    Math.max(Math.min(300, bounds.bottom - bounds.top), layout.size.height),
  );
  const x =
    Math.max(bounds.left, Math.min(bounds.right - width, bounds.x + layout.position.x)) - bounds.x;
  const y =
    Math.max(bounds.top, Math.min(bounds.bottom - height, bounds.y + layout.position.y)) - bounds.y;
  if (
    width === layout.size.width &&
    height === layout.size.height &&
    x === layout.position.x &&
    y === layout.position.y
  ) {
    return layout;
  }
  return {
    ...layout,
    size: { width, height },
    position: { x, y },
  };
}

export function readSavedWindowLayouts(): Record<string, WindowLayoutState> {
  if (typeof window === "undefined") return {};
  try {
    const raw = privateStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveWindowLayout(key: string, state: WindowLayoutState) {
  if (typeof window === "undefined") return;
  try {
    const current = readSavedWindowLayouts();
    current[key] = state;
    privateStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    /* A rejected layout preference must not block the workspace. */
  }
}
