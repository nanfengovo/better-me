import { privateStorage } from "../../lib/identity";
import { WEATHER_CITIES_COUNT } from "./DesktopWidgetLayer-weather";

export const RESET_WIDGETS_EVENT = "betterme:reset-desktop-widgets";
export const WIDGET_STORAGE_KEY = "betterme.desktop.widgets.v1";
export const WIDGET_WIDTH = 256;
export const WIDGET_HEIGHT = 148;
export const DRAG_THRESHOLD_PX = 6;
export const MERGE_DISTANCE_PX = 42;
export const SNAP_THRESHOLD_PX = 8;
export const NEIGHBOR_GAP_PX = 14;

const MIN_RIGHT_PX = 12;
const MIN_TOP_PX = 10;
const DOCK_CLEARANCE_PX = 86;
export const STACK_STEP_Y = WIDGET_HEIGHT + NEIGHBOR_GAP_PX;
export const STACK_STEP_X = WIDGET_WIDTH + NEIGHBOR_GAP_PX;
const OVERLAP_PAD_X = 8;
const OVERLAP_PAD_Y = 10;

export type WidgetCardId = "clock" | "focus-pulse" | "weather" | "ai-quota-3in1" | "ai-providers-7";

export interface WidgetStackState {
  id: string;
  right: number;
  top: number;
  cards: WidgetCardId[];
  activeIndex: number;
  zOrder?: number;
}

export interface PersistedWidgetState {
  stacks: WidgetStackState[];
  cityIndex: number;
}

export interface WidgetStageBounds {
  minRight: number;
  maxRight: number;
  minTop: number;
  maxTop: number;
}

export interface WidgetGuideLine {
  axis: "x" | "y";
  pos: number;
  start?: number;
  end?: number;
}

export interface WidgetSnapSibling {
  id: string;
  right: number;
  top: number;
  width?: number;
  height?: number;
}

export interface ComputeWidgetSnapInput {
  stackId: string;
  rawRight: number;
  rawTop: number;
  siblings: readonly WidgetSnapSibling[];
  bounds?: Partial<WidgetStageBounds>;
  altKey?: boolean;
  isMerging?: boolean;
  snapThresholdPx?: number;
  neighborGapPx?: number;
}

export interface ComputeWidgetSnapResult {
  right: number;
  top: number;
  snappedX: boolean;
  snappedY: boolean;
  guides: WidgetGuideLine[];
}

export function computeWidgetStageBounds(
  stageWidth: number,
  stageHeight: number,
): WidgetStageBounds {
  return {
    minRight: MIN_RIGHT_PX,
    maxRight: Math.max(MIN_RIGHT_PX, Math.round(stageWidth - WIDGET_WIDTH - MIN_RIGHT_PX)),
    minTop: MIN_TOP_PX,
    maxTop: Math.max(MIN_TOP_PX, Math.round(stageHeight - WIDGET_HEIGHT - DOCK_CLEARANCE_PX)),
  };
}

export function computeWidgetSnapAndGuides(
  input: ComputeWidgetSnapInput,
): ComputeWidgetSnapResult {
  const minRight = input.bounds?.minRight ?? MIN_RIGHT_PX;
  const maxRight = Math.max(minRight, input.bounds?.maxRight ?? 2400);
  const minTop = input.bounds?.minTop ?? MIN_TOP_PX;
  const maxTop = Math.max(minTop, input.bounds?.maxTop ?? 1400);

  const clampedRight = Math.round(Math.max(minRight, Math.min(maxRight, input.rawRight)));
  const clampedTop = Math.round(Math.max(minTop, Math.min(maxTop, input.rawTop)));

  if (input.altKey || input.isMerging) {
    return {
      right: clampedRight,
      top: clampedTop,
      snappedX: false,
      snappedY: false,
      guides: [],
    };
  }

  const threshold = input.snapThresholdPx ?? SNAP_THRESHOLD_PX;
  const gap = input.neighborGapPx ?? NEIGHBOR_GAP_PX;

  let bestX: {
    delta: number;
    targetRight: number;
    guidePos: number;
    otherTop: number;
    otherHeight: number;
  } | null = null;

  let bestY: {
    delta: number;
    targetTop: number;
    guidePos: number;
    otherRight: number;
    otherWidth: number;
  } | null = null;

  for (const other of input.siblings) {
    if (other.id === input.stackId) continue;
    const w = other.width ?? WIDGET_WIDTH;
    const h = other.height ?? WIDGET_HEIGHT;

    const xCandidates: Array<{ targetRight: number; guidePos: number }> = [
      { targetRight: other.right, guidePos: other.right },
      {
        targetRight: Math.round(other.right + w * 0.5 - WIDGET_WIDTH * 0.5),
        guidePos: Math.round(other.right + w * 0.5),
      },
      { targetRight: other.right + w - WIDGET_WIDTH, guidePos: other.right + w },
      { targetRight: other.right + w, guidePos: other.right + w },
      { targetRight: other.right - WIDGET_WIDTH, guidePos: other.right },
    ];

    if (Math.abs(clampedTop - other.top) <= 640) {
      xCandidates.push(
        { targetRight: other.right + w + gap, guidePos: Math.round(other.right + w + gap * 0.5) },
        { targetRight: other.right - WIDGET_WIDTH - gap, guidePos: Math.round(other.right - gap * 0.5) },
      );
    }

    for (const cand of xCandidates) {
      if (cand.targetRight < minRight || cand.targetRight > maxRight) continue;
      const delta = Math.abs(clampedRight - cand.targetRight);
      if (delta <= threshold && (!bestX || delta < bestX.delta)) {
        bestX = {
          delta,
          targetRight: cand.targetRight,
          guidePos: cand.guidePos,
          otherTop: other.top,
          otherHeight: h,
        };
      }
    }

    const yCandidates: Array<{ targetTop: number; guidePos: number }> = [
      { targetTop: other.top, guidePos: other.top },
      {
        targetTop: Math.round(other.top + h * 0.5 - WIDGET_HEIGHT * 0.5),
        guidePos: Math.round(other.top + h * 0.5),
      },
      { targetTop: other.top + h - WIDGET_HEIGHT, guidePos: other.top + h },
      { targetTop: other.top + h, guidePos: other.top + h },
      { targetTop: other.top - WIDGET_HEIGHT, guidePos: other.top },
    ];

    if (Math.abs(clampedRight - other.right) <= 640) {
      yCandidates.push(
        { targetTop: other.top + h + gap, guidePos: Math.round(other.top + h + gap * 0.5) },
        { targetTop: other.top - WIDGET_HEIGHT - gap, guidePos: Math.round(other.top - gap * 0.5) },
      );
    }

    for (const cand of yCandidates) {
      if (cand.targetTop < minTop || cand.targetTop > maxTop) continue;
      const delta = Math.abs(clampedTop - cand.targetTop);
      if (delta <= threshold && (!bestY || delta < bestY.delta)) {
        bestY = {
          delta,
          targetTop: cand.targetTop,
          guidePos: cand.guidePos,
          otherRight: other.right,
          otherWidth: w,
        };
      }
    }
  }

  const finalRight = bestX ? bestX.targetRight : clampedRight;
  const finalTop = bestY ? bestY.targetTop : clampedTop;
  const guides: WidgetGuideLine[] = [];

  if (bestX) {
    const start = Math.max(0, Math.min(finalTop, bestX.otherTop) - 10);
    const end = Math.max(finalTop + WIDGET_HEIGHT, bestX.otherTop + bestX.otherHeight) + 10;
    guides.push({ axis: "x", pos: bestX.guidePos, start, end });
  }

  if (bestY) {
    const start = Math.max(0, Math.min(finalRight, bestY.otherRight) - 10);
    const end = Math.max(finalRight + WIDGET_WIDTH, bestY.otherRight + bestY.otherWidth) + 10;
    guides.push({ axis: "y", pos: bestY.guidePos, start, end });
  }

  return {
    right: finalRight,
    top: finalTop,
    snappedX: Boolean(bestX),
    snappedY: Boolean(bestY),
    guides,
  };
}

const VALID_CARD_IDS = new Set<WidgetCardId>([
  "clock",
  "focus-pulse",
  "weather",
  "ai-quota-3in1",
  "ai-providers-7",
]);

export const ALL_CARD_ORDER: readonly WidgetCardId[] = [
  "clock",
  "focus-pulse",
  "weather",
  "ai-quota-3in1",
  "ai-providers-7",
];

export function createDefaultStacks(): WidgetStackState[] {
  return [
    { id: "stack-clock", right: 16, top: 14, cards: ["clock", "focus-pulse"], activeIndex: 0, zOrder: 1 },
    {
      id: "stack-weather-ai",
      right: 16,
      top: 176,
      cards: ["weather", "ai-quota-3in1", "ai-providers-7"],
      activeIndex: 0,
      zOrder: 2,
    },
  ];
}

export function stacksOverlap(aRight: number, aTop: number, bRight: number, bTop: number): boolean {
  return (
    Math.abs(aRight - bRight) < WIDGET_WIDTH + OVERLAP_PAD_X &&
    Math.abs(aTop - bTop) < WIDGET_HEIGHT + OVERLAP_PAD_Y
  );
}

export function normalizeStackZOrder(
  stacks: WidgetStackState[],
  frontStackId?: string,
): WidgetStackState[] {
  if (stacks.length === 0) return stacks;
  const ranked = stacks
    .map((stack, idx) => ({
      id: stack.id,
      score:
        stack.id === frontStackId
          ? Number.MAX_SAFE_INTEGER
          : (typeof stack.zOrder === "number" && Number.isFinite(stack.zOrder)
              ? stack.zOrder
              : idx + 1) *
              100 +
            idx,
    }))
    .sort((a, b) => a.score - b.score);

  const zById = new Map<string, number>();
  ranked.forEach((entry, rankIdx) => {
    zById.set(entry.id, rankIdx + 1);
  });

  return stacks.map((stack, idx) => ({
    ...stack,
    zOrder: zById.get(stack.id) ?? idx + 1,
  }));
}

export function measureStageBounds(layerEl: HTMLElement | null): WidgetStageBounds {
  const rect = layerEl?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    return computeWidgetStageBounds(rect.width, rect.height);
  }
  const winW = typeof window !== "undefined" && window.innerWidth > 280 ? window.innerWidth : 1440;
  const winH =
    typeof window !== "undefined" && window.innerHeight > 280
      ? Math.max(360, window.innerHeight - 32)
      : 868;
  return computeWidgetStageBounds(winW, winH);
}

export function separateIdenticalStacks(
  stacks: WidgetStackState[],
  bounds: WidgetStageBounds,
): WidgetStackState[] {
  if (stacks.length <= 1) return stacks;
  const resolved: WidgetStackState[] = [];
  for (const stack of stacks) {
    let right = Math.round(Math.max(bounds.minRight, Math.min(bounds.maxRight, stack.right)));
    let top = Math.round(Math.max(bounds.minTop, Math.min(bounds.maxTop, stack.top)));
    let guard = 0;
    while (
      guard < 12 &&
      resolved.some((other) => Math.abs(other.right - right) < 4 && Math.abs(other.top - top) < 4)
    ) {
      guard += 1;
      if (top + 28 <= bounds.maxTop) {
        top += 28;
      } else if (right + 28 <= bounds.maxRight) {
        right += 28;
        top = Math.min(bounds.maxTop, bounds.minTop + (guard % 4) * 28);
      } else {
        top = Math.max(bounds.minTop, top - 28);
      }
    }
    resolved.push({ ...stack, right, top });
  }
  return resolved;
}

export function loadWidgetState(): PersistedWidgetState {
  try {
    const raw = privateStorage.getItem(WIDGET_STORAGE_KEY);
    if (!raw) return { stacks: createDefaultStacks(), cityIndex: 0 };
    const parsed = JSON.parse(raw) as Partial<PersistedWidgetState>;
    if (!Array.isArray(parsed.stacks) || parsed.stacks.length === 0) {
      return { stacks: createDefaultStacks(), cityIndex: 0 };
    }
    const bounds = measureStageBounds(null);
    const seen = new Set<WidgetCardId>();
    const stacks: WidgetStackState[] = [];
    for (const item of parsed.stacks) {
      if (!item || typeof item !== "object" || !Array.isArray(item.cards)) continue;
      const validCards = item.cards.filter(
        (c): c is WidgetCardId =>
          typeof c === "string" &&
          VALID_CARD_IDS.has(c as WidgetCardId) &&
          !seen.has(c as WidgetCardId),
      );
      validCards.forEach((c) => seen.add(c));
      if (validCards.length === 0) continue;
      const right =
        typeof item.right === "number" && Number.isFinite(item.right)
          ? Math.round(Math.max(bounds.minRight, Math.min(bounds.maxRight, item.right)))
          : 16;
      const top =
        typeof item.top === "number" && Number.isFinite(item.top)
          ? Math.round(Math.max(bounds.minTop, Math.min(bounds.maxTop, item.top)))
          : 14;
      const activeIndex =
        typeof item.activeIndex === "number" && Number.isFinite(item.activeIndex)
          ? Math.max(0, Math.min(validCards.length - 1, Math.floor(item.activeIndex)))
          : 0;
      const zOrder =
        typeof item.zOrder === "number" && Number.isFinite(item.zOrder)
          ? Math.max(1, Math.floor(item.zOrder))
          : stacks.length + 1;
      stacks.push({
        id: typeof item.id === "string" && item.id ? item.id : `stack-${stacks.length + 1}`,
        right,
        top,
        cards: validCards,
        activeIndex,
        zOrder,
      });
    }
    if (stacks.length === 0) {
      return { stacks: createDefaultStacks(), cityIndex: 0 };
    }
    const preserved = normalizeStackZOrder(separateIdenticalStacks(stacks, bounds));
    const cityIndex =
      typeof parsed.cityIndex === "number" && Number.isFinite(parsed.cityIndex)
        ? ((Math.floor(parsed.cityIndex) % WEATHER_CITIES_COUNT) + WEATHER_CITIES_COUNT) %
          WEATHER_CITIES_COUNT
        : 0;
    return { stacks: preserved, cityIndex };
  } catch {
    return { stacks: createDefaultStacks(), cityIndex: 0 };
  }
}

export function saveWidgetState(state: PersistedWidgetState): void {
  try {
    privateStorage.setItem(WIDGET_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}
