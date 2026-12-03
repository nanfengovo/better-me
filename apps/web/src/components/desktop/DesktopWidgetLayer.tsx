import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { formatUsdCost } from "@better-me/core";
import {
  GripHorizontal,
  Layers,
  LayoutGrid,
  MapPin,
  Pause,
  Pin,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Zap,
} from "lucide-react";
import {
  useDesktopLiveCounts,
  type DesktopLiveTelemetry,
} from "../../lib/desktop-live-telemetry";
import { isStaticPublicPreview } from "../../lib/runtime-mode";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { useSystemStatus } from "../../lib/use-system-status";
import { formatTokens, type Health } from "../../services/system-status-client";
import type { DesktopPage } from "./DesktopDock";
import { OPEN_STATUS_EVENT } from "./DynamicIsland";
import "./desktop-widgets.css";

export const RESET_WIDGETS_EVENT = "betterme:reset-desktop-widgets";
export const WIDGET_STORAGE_KEY = "betterme.desktop.widgets.v1";
const WEATHER_CACHE_PREFIX = "betterme.weather.v1:";
const WEATHER_CACHE_TTL_MS = 20 * 60 * 1_000;
export const WIDGET_WIDTH = 256;
export const WIDGET_HEIGHT = 148;
export const DRAG_THRESHOLD_PX = 6;
export const MERGE_DISTANCE_PX = 42;
export const SNAP_THRESHOLD_PX = 8;
export const NEIGHBOR_GAP_PX = 14;
const MIN_RIGHT_PX = 12;
const MIN_TOP_PX = 10;
const DOCK_CLEARANCE_PX = 86;
const STACK_STEP_Y = WIDGET_HEIGHT + NEIGHBOR_GAP_PX;
const STACK_STEP_X = WIDGET_WIDTH + NEIGHBOR_GAP_PX;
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

interface PersistedWidgetState {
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
      // Vertical edge/center alignments (right, centerX, left, flush edges)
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
        {
          targetRight: other.right + w + gap,
          guidePos: Math.round(other.right + w + gap * 0.5),
        },
        {
          targetRight: other.right - WIDGET_WIDTH - gap,
          guidePos: Math.round(other.right - gap * 0.5),
        },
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
      // Horizontal edge/center alignments (top, centerY, bottom, flush edges)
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
        {
          targetTop: other.top + h + gap,
          guidePos: Math.round(other.top + h + gap * 0.5),
        },
        {
          targetTop: other.top - WIDGET_HEIGHT - gap,
          guidePos: Math.round(other.top - gap * 0.5),
        },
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

export type WeatherIconKind = "sunny" | "partly-cloudy" | "cloudy" | "rainy";

export interface WeatherCitySpec {
  id: string;
  cityZh: string;
  cityEn: string;
  lat: number;
  lon: number;
}

export interface LiveWeatherSnapshot {
  temp: number;
  low: number;
  high: number;
  humidity: number;
  weatherCode: number;
  fetchedAt: number;
}

export const WEATHER_CITIES: readonly WeatherCitySpec[] = [
  { id: "shanghai", cityZh: "Shanghai", cityEn: "Shanghai", lat: 31.2304, lon: 121.4737 },
  { id: "beijing", cityZh: "Beijing", cityEn: "Beijing", lat: 39.9042, lon: 116.4074 },
  { id: "shenzhen", cityZh: "Shenzhen", cityEn: "Shenzhen", lat: 22.5431, lon: 114.0579 },
  { id: "hangzhou", cityZh: "Hangzhou", cityEn: "Hangzhou", lat: 30.2741, lon: 120.1551 },
];

export function mapWmoWeatherCode(code: number): {
  zh: string;
  en: string;
  kind: WeatherIconKind;
} {
  if (code === 0) return { zh: "晴", en: "Sunny", kind: "sunny" };
  if (code === 1) return { zh: "少云", en: "Mostly Clear", kind: "partly-cloudy" };
  if (code === 2) return { zh: "多云", en: "Partly Cloudy", kind: "partly-cloudy" };
  if (code === 3) return { zh: "阴", en: "Overcast", kind: "cloudy" };
  if (code === 45 || code === 48) return { zh: "雾", en: "Fog", kind: "cloudy" };
  if (code >= 51 && code <= 62) return { zh: "小雨", en: "Light Rain", kind: "rainy" };
  if (code >= 63 && code <= 67) return { zh: "中雨", en: "Moderate Rain", kind: "rainy" };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { zh: "雪", en: "Snow", kind: "cloudy" };
  }
  if (code >= 80 && code <= 82) return { zh: "阵雨", en: "Showers", kind: "rainy" };
  if (code >= 95 && code <= 99) return { zh: "雷阵雨", en: "Thunderstorm", kind: "rainy" };
  return { zh: "多云", en: "Cloudy", kind: "partly-cloudy" };
}

export function canFetchLiveWeather(): boolean {
  if (typeof window === "undefined" || typeof globalThis.fetch !== "function") return false;
  if (isStaticPublicPreview()) return false;
  const { protocol, hostname } = window.location;
  if (protocol !== "http:" && protocol !== "https:") return false;
  if (
    !hostname ||
    hostname.endsWith(".invalid") ||
    hostname.endsWith(".test") ||
    hostname.endsWith(".example")
  ) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  return true;
}

function readCachedWeather(cityId: string): LiveWeatherSnapshot | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(`${WEATHER_CACHE_PREFIX}${cityId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LiveWeatherSnapshot>;
    if (
      typeof parsed.temp !== "number" ||
      !Number.isFinite(parsed.temp) ||
      typeof parsed.low !== "number" ||
      !Number.isFinite(parsed.low) ||
      typeof parsed.high !== "number" ||
      !Number.isFinite(parsed.high) ||
      typeof parsed.humidity !== "number" ||
      !Number.isFinite(parsed.humidity) ||
      typeof parsed.weatherCode !== "number" ||
      !Number.isFinite(parsed.weatherCode) ||
      typeof parsed.fetchedAt !== "number" ||
      !Number.isFinite(parsed.fetchedAt)
    ) {
      return null;
    }
    if (Date.now() - parsed.fetchedAt >= WEATHER_CACHE_TTL_MS) return null;
    return {
      temp: parsed.temp,
      low: parsed.low,
      high: parsed.high,
      humidity: parsed.humidity,
      weatherCode: parsed.weatherCode,
      fetchedAt: parsed.fetchedAt,
    };
  } catch {
    return null;
  }
}

function writeCachedWeather(cityId: string, snapshot: LiveWeatherSnapshot): void {
  try {
    globalThis.sessionStorage?.setItem(
      `${WEATHER_CACHE_PREFIX}${cityId}`,
      JSON.stringify(snapshot),
    );
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

async function fetchOpenMeteoWeather(
  city: WeatherCitySpec,
  signal: AbortSignal,
): Promise<LiveWeatherSnapshot> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lon}&current=temperature_2m,relative_humidity_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`;
  const response = await globalThis.fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`open_meteo_${response.status}`);
  const data = (await response.json()) as {
    current?: {
      temperature_2m?: unknown;
      relative_humidity_2m?: unknown;
      weather_code?: unknown;
    };
    daily?: {
      temperature_2m_max?: unknown[];
      temperature_2m_min?: unknown[];
    };
  };
  const temp = Number(data.current?.temperature_2m);
  const humidity = Number(data.current?.relative_humidity_2m);
  const weatherCode = Number(data.current?.weather_code);
  const high = Number(data.daily?.temperature_2m_max?.[0]);
  const low = Number(data.daily?.temperature_2m_min?.[0]);
  if (
    !Number.isFinite(temp) ||
    !Number.isFinite(humidity) ||
    !Number.isFinite(weatherCode) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low)
  ) {
    throw new Error("open_meteo_invalid_payload");
  }
  return {
    temp,
    low,
    high,
    humidity,
    weatherCode,
    fetchedAt: Date.now(),
  };
}

const VALID_CARD_IDS = new Set<WidgetCardId>([
  "clock",
  "focus-pulse",
  "weather",
  "ai-quota-3in1",
  "ai-providers-7",
]);

const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

const ALL_CARD_ORDER: readonly WidgetCardId[] = [
  "clock",
  "focus-pulse",
  "weather",
  "ai-quota-3in1",
  "ai-providers-7",
];

function createDefaultStacks(): WidgetStackState[] {
  return [
    {
      id: "stack-clock",
      right: 16,
      top: 14,
      cards: ["clock", "focus-pulse"],
      activeIndex: 0,
      zOrder: 1,
    },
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

function stacksOverlap(aRight: number, aTop: number, bRight: number, bTop: number): boolean {
  return (
    Math.abs(aRight - bRight) < WIDGET_WIDTH + OVERLAP_PAD_X &&
    Math.abs(aTop - bTop) < WIDGET_HEIGHT + OVERLAP_PAD_Y
  );
}

function normalizeStackZOrder(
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

function measureStageBounds(layerEl: HTMLElement | null): WidgetStageBounds {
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

function separateIdenticalStacks(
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

function loadWidgetState(): PersistedWidgetState {
  try {
    const raw = globalThis.localStorage?.getItem(WIDGET_STORAGE_KEY);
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
        ? ((Math.floor(parsed.cityIndex) % WEATHER_CITIES.length) + WEATHER_CITIES.length) %
          WEATHER_CITIES.length
        : 0;
    return { stacks: preserved, cityIndex };
  } catch {
    return { stacks: createDefaultStacks(), cityIndex: 0 };
  }
}

function saveWidgetState(state: PersistedWidgetState): void {
  try {
    globalThis.localStorage?.setItem(WIDGET_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function stopActionPointer(event: ReactPointerEvent<HTMLElement>): void {
  event.stopPropagation();
}

function openDynamicIsland(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new window.Event(OPEN_STATUS_EVENT));
  }
}

function mapHealthToMatrixTone(health: Health): "ok" | "warn" | "down" | "standby" {
  switch (health) {
    case "ok":
      return "ok";
    case "warn":
      return "warn";
    case "down":
      return "down";
    case "unknown":
    default:
      return "standby";
  }
}

type WeatherSkyPalette = WeatherIconKind | "night";

function WeatherSkyIcon({ kind }: { kind: WeatherSkyPalette }) {
  if (kind === "sunny") {
    return (
      <svg className="os-widget-weather-svg" width="34" height="28" viewBox="0 0 34 28" aria-hidden="true">
        <defs>
          <radialGradient id="bm-sun-aura" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#FDE047" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="bm-sun-only" cx="44%" cy="38%" r="58%">
            <stop offset="0%" stopColor="#FEF9C3" />
            <stop offset="52%" stopColor="#FACC15" />
            <stop offset="100%" stopColor="#F59E0B" />
          </radialGradient>
        </defs>
        <circle cx="19" cy="14" r="13.5" fill="url(#bm-sun-aura)" />
        <circle cx="19" cy="14" r="8.8" fill="url(#bm-sun-only)" />
      </svg>
    );
  }
  if (kind === "night") {
    return (
      <svg className="os-widget-weather-svg" width="36" height="28" viewBox="0 0 36 28" aria-hidden="true">
        <defs>
          <linearGradient id="bm-moon-crescent" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FEF9C3" />
            <stop offset="65%" stopColor="#E0F2FE" />
            <stop offset="100%" stopColor="#93C5FD" />
          </linearGradient>
          <linearGradient id="bm-night-cloud" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#E2E8F0" stopOpacity="0.92" />
            <stop offset="100%" stopColor="#94A3B8" stopOpacity="0.78" />
          </linearGradient>
        </defs>
        <circle cx="10" cy="7.5" r="1" fill="#E0F2FE" opacity="0.88" />
        <circle cx="30" cy="6.5" r="0.85" fill="#FEF08A" opacity="0.78" />
        <path
          d="M23.6 5.2a7.2 7.2 0 1 0 5.6 11.4A6.1 6.1 0 0 1 23.6 5.2Z"
          fill="url(#bm-moon-crescent)"
        />
        <path
          d="M9.8 23.4h13.8a4.5 4.5 0 0 0 .45-8.96A6 6 0 0 0 12.2 12.9a4.8 4.8 0 0 0-2.4 10.5Z"
          fill="url(#bm-night-cloud)"
        />
      </svg>
    );
  }
  if (kind === "cloudy") {
    return (
      <svg className="os-widget-weather-svg" width="36" height="28" viewBox="0 0 36 28" aria-hidden="true">
        <defs>
          <linearGradient id="bm-cloud-back" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#E2E8F0" />
            <stop offset="100%" stopColor="#94A3B8" />
          </linearGradient>
          <linearGradient id="bm-cloud-front" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#CBD5E1" />
          </linearGradient>
        </defs>
        <path
          d="M15.8 18.5h12.6a4.4 4.4 0 0 0 .4-8.78A5.8 5.8 0 0 0 17.8 8.3a4.7 4.7 0 0 0-2 10.2Z"
          fill="url(#bm-cloud-back)"
          opacity="0.84"
        />
        <path
          d="M8.8 23.2h15.6a5.3 5.3 0 0 0 .55-10.56A7.1 7.1 0 0 0 11.2 10.9a5.7 5.7 0 0 0-2.4 12.3Z"
          fill="url(#bm-cloud-front)"
        />
      </svg>
    );
  }
  if (kind === "rainy") {
    return (
      <svg className="os-widget-weather-svg" width="36" height="28" viewBox="0 0 36 28" aria-hidden="true">
        <defs>
          <linearGradient id="bm-rain-cloud" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#F8FAFC" />
            <stop offset="100%" stopColor="#94A3B8" />
          </linearGradient>
        </defs>
        <path
          d="M9.5 19.2h15.2a4.9 4.9 0 0 0 .5-9.76A6.6 6.6 0 0 0 12 7.8a5.2 5.2 0 0 0-2.5 11.4Z"
          fill="url(#bm-rain-cloud)"
        />
        <line x1="13" y1="21.2" x2="11.3" y2="25.8" stroke="#7DD3FC" strokeWidth="1.65" strokeLinecap="round" />
        <line x1="18.5" y1="21.2" x2="16.8" y2="25.8" stroke="#38BDF8" strokeWidth="1.65" strokeLinecap="round" />
        <line x1="24" y1="21.2" x2="22.3" y2="25.8" stroke="#7DD3FC" strokeWidth="1.65" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="os-widget-weather-svg" width="36" height="28" viewBox="0 0 36 28" aria-hidden="true">
      <defs>
        <radialGradient id="bm-partly-aura" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FDE047" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="bm-sun-disc" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="55%" stopColor="#FACC15" />
          <stop offset="100%" stopColor="#F59E0B" />
        </linearGradient>
        <linearGradient id="bm-cloud-body" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#E2E8F0" />
        </linearGradient>
      </defs>
      <circle cx="24" cy="10.2" r="10.2" fill="url(#bm-partly-aura)" />
      <circle cx="24" cy="10.2" r="6.8" fill="url(#bm-sun-disc)" />
      <path
        d="M10.2 23.4h15.4a5.4 5.4 0 0 0 .6-10.76A7.2 7.2 0 0 0 12.4 10.8a5.8 5.8 0 0 0-2.2 12.6Z"
        fill="url(#bm-cloud-body)"
      />
    </svg>
  );
}

export interface DesktopWidgetLayerProps {
  open: boolean;
  pinnedTop?: boolean;
  resetToken?: number;
  telemetry?: DesktopLiveTelemetry;
  onTogglePinTop?: () => void;
  onNavigate: (page: DesktopPage) => void;
  onAiConfig?: () => void;
}

export function DesktopWidgetLayer(props: DesktopWidgetLayerProps): JSX.Element | null {
  const { open, pinnedTop = false, resetToken, telemetry, onTogglePinTop, onNavigate, onAiConfig } =
    props;
  const { t, locale } = useUiPreferences();
  const reduceMotion = useReducedMotion();
  const status = useSystemStatus();
  const liveCounts = useDesktopLiveCounts(open && !telemetry);

  const [persisted, setPersisted] = useState<PersistedWidgetState>(() => loadWidgetState());
  const [now, setNow] = useState<Date>(() => new Date());
  const [sprintRunning, setSprintRunning] = useState(false);
  const [sprintSeconds, setSprintSeconds] = useState(25 * 60);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    stackId: string;
    dx: number;
    dy: number;
    snappedRight: number;
    snappedTop: number;
    guides: WidgetGuideLine[];
  } | null>(null);
  const [flipByStack, setFlipByStack] = useState<Record<string, { dir: "next" | "prev"; seq: number }>>({});

  const currentCity = WEATHER_CITIES[persisted.cityIndex] ?? WEATHER_CITIES[0]!;
  const [weatherSnapshot, setWeatherSnapshot] = useState<LiveWeatherSnapshot | null>(() =>
    readCachedWeather(currentCity.id),
  );
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherRefreshSeq, setWeatherRefreshSeq] = useState(0);
  const forceWeatherRefreshRef = useRef(false);

  const layerRef = useRef<HTMLDivElement>(null);
  const stacksRef = useRef<WidgetStackState[]>(persisted.stacks);
  stacksRef.current = persisted.stacks;
  const prevResetTokenRef = useRef<number | undefined>(resetToken);
  const wheelStateRef = useRef<Record<string, { accum: number; lastFlipAt: number }>>({});
  const flipTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const handledPointerEventsRef = useRef<WeakSet<Event>>(new WeakSet());
  const suppressClickRef = useRef<{ stackId: string; until: number } | null>(null);
  const dragRef = useRef<{
    stackId: string;
    pointerId: number;
    startX: number;
    startY: number;
    origRight: number;
    origTop: number;
    snappedRight: number;
    snappedTop: number;
    moved: boolean;
    dropTarget: string | null;
    captureEl: HTMLElement | null;
  } | null>(null);

  useEffect(() => {
    saveWidgetState(persisted);
  }, [persisted]);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onResize = () => {
      const bounds = measureStageBounds(layerRef.current);
      setPersisted((prev) => {
        let changed = false;
        const nextStacks = prev.stacks.map((stack) => {
          const clampedRight = Math.round(
            Math.max(bounds.minRight, Math.min(bounds.maxRight, stack.right)),
          );
          const clampedTop = Math.round(
            Math.max(bounds.minTop, Math.min(bounds.maxTop, stack.top)),
          );
          if (clampedRight !== stack.right || clampedTop !== stack.top) {
            changed = true;
            return { ...stack, right: clampedRight, top: clampedTop };
          }
          return stack;
        });
        return changed ? { ...prev, stacks: nextStacks } : prev;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const force = forceWeatherRefreshRef.current;
    forceWeatherRefreshRef.current = false;

    if (!force) {
      const cached = readCachedWeather(currentCity.id);
      if (cached) {
        setWeatherSnapshot(cached);
        setWeatherLoading(false);
        return;
      }
      setWeatherSnapshot(null);
    }

    if (!canFetchLiveWeather()) {
      setWeatherLoading(false);
      return;
    }

    const controller = new AbortController();
    const timeoutId = globalThis.setTimeout(() => controller.abort(), 8_000);
    setWeatherLoading(true);

    fetchOpenMeteoWeather(currentCity, controller.signal)
      .then((fresh) => {
        if (controller.signal.aborted) return;
        writeCachedWeather(currentCity.id, fresh);
        setWeatherSnapshot(fresh);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        if (!force) setWeatherSnapshot(null);
      })
      .finally(() => {
        globalThis.clearTimeout(timeoutId);
        if (!controller.signal.aborted) {
          setWeatherLoading(false);
        }
      });

    return () => {
      globalThis.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [open, currentCity, weatherRefreshSeq]);

  const handleManualWeatherRefresh = useCallback(() => {
    forceWeatherRefreshRef.current = true;
    setWeatherRefreshSeq((seq) => seq + 1);
  }, []);

  const resetStacks = useCallback(() => {
    dragRef.current = null;
    suppressClickRef.current = null;
    const fresh: PersistedWidgetState = { stacks: createDefaultStacks(), cityIndex: 0 };
    setPersisted(fresh);
    setDraggingId(null);
    setDropTargetId(null);
    setDragPreview(null);
  }, []);

  useEffect(() => {
    if (
      resetToken !== undefined &&
      prevResetTokenRef.current !== undefined &&
      resetToken !== prevResetTokenRef.current
    ) {
      resetStacks();
    }
    prevResetTokenRef.current = resetToken;
  }, [resetToken, resetStacks]);

  useEffect(() => {
    const onReset = () => resetStacks();
    window.addEventListener(RESET_WIDGETS_EVENT, onReset);
    return () => window.removeEventListener(RESET_WIDGETS_EVENT, onReset);
  }, [resetStacks]);

  useEffect(() => {
    if (!open) return;
    setNow(new Date());
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNow(new Date());
    }, 1_000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        setNow(new Date());
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [open]);

  useEffect(() => {
    if (!sprintRunning) return;
    const timer = window.setInterval(() => {
      setSprintSeconds((prev) => {
        if (prev <= 1) {
          setSprintRunning(false);
          return 25 * 60;
        }
        return prev - 1;
      });
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [sprintRunning]);

  useEffect(() => {
    const timers = flipTimersRef.current;
    return () => {
      Object.values(timers).forEach((id) => clearTimeout(id));
    };
  }, []);

  const triggerStackFlip = useCallback(
    (stackId: string, nextIndex: number, dir: "next" | "prev") => {
      setPersisted((prev) => ({
        ...prev,
        stacks: prev.stacks.map((s) => (s.id === stackId ? { ...s, activeIndex: nextIndex } : s)),
      }));
      if (reduceMotion) return;
      setFlipByStack((prev) => ({
        ...prev,
        [stackId]: { dir, seq: (prev[stackId]?.seq ?? 0) + 1 },
      }));
      if (flipTimersRef.current[stackId]) {
        clearTimeout(flipTimersRef.current[stackId]);
      }
      flipTimersRef.current[stackId] = setTimeout(() => {
        setFlipByStack((prev) => {
          const copy = { ...prev };
          delete copy[stackId];
          return copy;
        });
      }, 230);
    },
    [reduceMotion],
  );

  const handleWheel = useCallback(
    (stack: WidgetStackState, event: ReactWheelEvent<HTMLDivElement>) => {
      if (stack.cards.length <= 1) return;
      event.stopPropagation();
      const nowMs = performance.now();
      const entry = wheelStateRef.current[stack.id] ?? { accum: 0, lastFlipAt: 0 };
      if (nowMs - entry.lastFlipAt > 420) {
        entry.accum = 0;
      }
      entry.accum += event.deltaY;
      wheelStateRef.current[stack.id] = entry;
      if (Math.abs(entry.accum) < 26 || nowMs - entry.lastFlipAt < 210) return;
      const step = entry.accum > 0 ? 1 : -1;
      entry.accum = 0;
      entry.lastFlipAt = nowMs;
      const nextIndex = (stack.activeIndex + step + stack.cards.length) % stack.cards.length;
      triggerStackFlip(stack.id, nextIndex, step > 0 ? "next" : "prev");
    },
    [triggerStackFlip],
  );

  const processPointerMove = useCallback(
    (
      nativeEvent: Event,
      coords: { pointerId: number; clientX: number; clientY: number; altKey: boolean },
    ) => {
      if (handledPointerEventsRef.current.has(nativeEvent)) return;
      const session = dragRef.current;
      if (!session || session.pointerId !== coords.pointerId) return;
      handledPointerEventsRef.current.add(nativeEvent);

      const rawDx = coords.clientX - session.startX;
      const rawDy = coords.clientY - session.startY;
      if (!session.moved) {
        if (Math.hypot(rawDx, rawDy) <= DRAG_THRESHOLD_PX) return;
        session.moved = true;
        suppressClickRef.current = { stackId: session.stackId, until: performance.now() + 120 };
        setDraggingId(session.stackId);
        try {
          session.captureEl?.setPointerCapture?.(coords.pointerId);
        } catch {
          // Ignore synthetic pointer events without capture support
        }
      }

      const bounds = measureStageBounds(layerRef.current);
      const rawRight = Math.round(
        Math.max(bounds.minRight, Math.min(bounds.maxRight, session.origRight - rawDx)),
      );
      const rawTop = Math.round(
        Math.max(bounds.minTop, Math.min(bounds.maxTop, session.origTop + rawDy)),
      );

      let foundTarget: string | null = null;
      let closestDist = MERGE_DISTANCE_PX;
      const draggedCenterX = rawRight + WIDGET_WIDTH * 0.5;
      const draggedCenterY = rawTop + WIDGET_HEIGHT * 0.5;

      for (const other of stacksRef.current) {
        if (other.id === session.stackId) continue;
        const otherCx = other.right + WIDGET_WIDTH * 0.5;
        const otherCy = other.top + WIDGET_HEIGHT * 0.5;
        const dist = Math.hypot(draggedCenterX - otherCx, draggedCenterY - otherCy);
        if (dist < closestDist) {
          closestDist = dist;
          foundTarget = other.id;
        }
      }

      const snap = computeWidgetSnapAndGuides({
        stackId: session.stackId,
        rawRight,
        rawTop,
        siblings: stacksRef.current,
        bounds,
        altKey: coords.altKey,
        isMerging: Boolean(foundTarget),
      });

      session.snappedRight = snap.right;
      session.snappedTop = snap.top;
      session.dropTarget = foundTarget;

      setDropTargetId(foundTarget);
      setDragPreview({
        stackId: session.stackId,
        dx: session.origRight - snap.right,
        dy: snap.top - session.origTop,
        snappedRight: snap.right,
        snappedTop: snap.top,
        guides: snap.guides,
      });
    },
    [],
  );

  const finalizePointerSession = useCallback(
    (nativeEvent: Event, pointerId: number, cancelled: boolean) => {
      if (handledPointerEventsRef.current.has(nativeEvent)) return;
      const session = dragRef.current;
      if (!session || session.pointerId !== pointerId) return;
      handledPointerEventsRef.current.add(nativeEvent);
      dragRef.current = null;

      if (session.moved) {
        try {
          if (session.captureEl?.hasPointerCapture?.(pointerId)) {
            session.captureEl.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore
        }
      }

      setDraggingId(null);
      setDropTargetId(null);
      setDragPreview(null);

      if (cancelled) {
        if (session.moved) {
          suppressClickRef.current = { stackId: session.stackId, until: performance.now() + 120 };
        }
        return;
      }

      if (session.moved) {
        suppressClickRef.current = { stackId: session.stackId, until: performance.now() + 120 };
        const mergeIntoId = session.dropTarget;
        if (mergeIntoId) {
          setPersisted((prev) => {
            const source = prev.stacks.find((s) => s.id === session.stackId);
            const target = prev.stacks.find((s) => s.id === mergeIntoId);
            if (!source || !target) return prev;
            const mergedCards = [...target.cards];
            for (const card of source.cards) {
              if (!mergedCards.includes(card)) mergedCards.push(card);
            }
            const activeCard = source.cards[source.activeIndex] ?? source.cards[0];
            const nextActiveIdx = activeCard
              ? Math.max(0, mergedCards.indexOf(activeCard))
              : target.activeIndex;
            const mergedStacks = prev.stacks
              .filter((s) => s.id !== source.id)
              .map((s) =>
                s.id === target.id
                  ? { ...s, cards: mergedCards, activeIndex: nextActiveIdx }
                  : s,
              );
            return {
              ...prev,
              stacks: normalizeStackZOrder(mergedStacks, target.id),
            };
          });
        } else {
          setPersisted((prev) => {
            const movedStacks = prev.stacks.map((s) =>
              s.id === session.stackId
                ? { ...s, right: session.snappedRight, top: session.snappedTop }
                : s,
            );
            return {
              ...prev,
              stacks: normalizeStackZOrder(movedStacks, session.stackId),
            };
          });
        }
      } else {
        // Plain click/tap: bring clicked stack to front only if not already topmost
        setPersisted((prev) => {
          if (prev.stacks.length <= 1) return prev;
          const target = prev.stacks.find((s) => s.id === session.stackId);
          if (!target) return prev;
          const maxZ = Math.max(...prev.stacks.map((s, idx) => s.zOrder ?? idx + 1));
          const currentZ = target.zOrder ?? prev.stacks.indexOf(target) + 1;
          if (currentZ >= maxZ) return prev;
          return {
            ...prev,
            stacks: normalizeStackZOrder(prev.stacks, session.stackId),
          };
        });
      }
    },
    [],
  );

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onWinMove = (event: PointerEvent) => {
      if (!dragRef.current) return;
      processPointerMove(event, {
        pointerId: typeof event.pointerId === "number" ? event.pointerId : 1,
        clientX: event.clientX,
        clientY: event.clientY,
        altKey: Boolean(event.altKey),
      });
    };
    const onWinUp = (event: PointerEvent) => {
      if (!dragRef.current) return;
      finalizePointerSession(
        event,
        typeof event.pointerId === "number" ? event.pointerId : 1,
        false,
      );
    };
    const onWinCancel = (event: PointerEvent) => {
      if (!dragRef.current) return;
      finalizePointerSession(
        event,
        typeof event.pointerId === "number" ? event.pointerId : 1,
        true,
      );
    };
    window.addEventListener("pointermove", onWinMove);
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinCancel);
    return () => {
      window.removeEventListener("pointermove", onWinMove);
      window.removeEventListener("pointerup", onWinUp);
      window.removeEventListener("pointercancel", onWinCancel);
    };
  }, [open, processPointerMove, finalizePointerSession]);

  const handlePointerDown = useCallback(
    (stack: WidgetStackState, event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      suppressClickRef.current = null;
      const pointerId = typeof event.pointerId === "number" ? event.pointerId : 1;
      dragRef.current = {
        stackId: stack.id,
        pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origRight: stack.right,
        origTop: stack.top,
        snappedRight: stack.right,
        snappedTop: stack.top,
        moved: false,
        dropTarget: null,
        captureEl: event.currentTarget,
      };
    },
    [],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      processPointerMove(event.nativeEvent, {
        pointerId: typeof event.pointerId === "number" ? event.pointerId : 1,
        clientX: event.clientX,
        clientY: event.clientY,
        altKey: Boolean(event.altKey),
      });
    },
    [processPointerMove],
  );

  const finishPointerDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      finalizePointerSession(
        event.nativeEvent,
        typeof event.pointerId === "number" ? event.pointerId : 1,
        event.type === "pointercancel",
      );
    },
    [finalizePointerSession],
  );

  const handleStackClickCapture = useCallback(
    (stackId: string, event: ReactMouseEvent<HTMLDivElement>) => {
      const targetEl = event.target instanceof Element ? event.target : null;
      if (targetEl?.closest(".os-widget-hover-tools, .os-widget-dots")) {
        return;
      }
      const suppress = suppressClickRef.current;
      if (!suppress || suppress.stackId !== stackId) return;
      suppressClickRef.current = null;
      if (performance.now() <= suppress.until) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    [],
  );

  const handleStackKeyDown = useCallback(
    (stack: WidgetStackState, event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape" && dragRef.current) {
        event.preventDefault();
        finalizePointerSession(new Event("keydown"), dragRef.current.pointerId, true);
        return;
      }
      if (event.target !== event.currentTarget) return;
      const step = event.shiftKey ? 24 : 8;
      let dRight = 0;
      let dTop = 0;
      switch (event.key) {
        case "ArrowLeft":
          dRight = step;
          break;
        case "ArrowRight":
          dRight = -step;
          break;
        case "ArrowUp":
          dTop = -step;
          break;
        case "ArrowDown":
          dTop = step;
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
      const bounds = measureStageBounds(layerRef.current);
      setPersisted((prev) => {
        const nextStacks = prev.stacks.map((s) => {
          if (s.id !== stack.id) return s;
          return {
            ...s,
            right: Math.round(Math.max(bounds.minRight, Math.min(bounds.maxRight, s.right + dRight))),
            top: Math.round(Math.max(bounds.minTop, Math.min(bounds.maxTop, s.top + dTop))),
          };
        });
        return {
          ...prev,
          stacks: normalizeStackZOrder(nextStacks, stack.id),
        };
      });
    },
    [finalizePointerSession],
  );

  const handleUnstack = useCallback((stackId: string) => {
    const bounds = measureStageBounds(layerRef.current);

    setPersisted((prev) => {
      const target = prev.stacks.find((s) => s.id === stackId);
      if (!target || target.cards.length <= 1) return prev;
      const poppedCard = target.cards[target.activeIndex] ?? target.cards[0];
      if (!poppedCard) return prev;
      const remaining = target.cards.filter((c) => c !== poppedCard);
      const otherStacks = prev.stacks.map((s) =>
        s.id === stackId
          ? {
              ...s,
              cards: remaining,
              activeIndex: Math.min(s.activeIndex, remaining.length - 1),
            }
          : s,
      );

      const isSlotOpen = (candRight: number, candTop: number) =>
        candRight >= bounds.minRight &&
        candRight <= bounds.maxRight &&
        candTop >= bounds.minTop &&
        candTop <= bounds.maxTop &&
        !otherStacks.some((s) => stacksOverlap(candRight, candTop, s.right, s.top));

      const preferredCandidates: Array<{ right: number; top: number }> = [
        { right: target.right, top: target.top + STACK_STEP_Y },
        { right: target.right + STACK_STEP_X, top: target.top },
        { right: target.right, top: target.top - STACK_STEP_Y },
        { right: target.right - STACK_STEP_X, top: target.top },
      ];

      let chosen = preferredCandidates.find((c) => isSlotOpen(c.right, c.top)) ?? null;

      if (!chosen) {
        for (
          let colRight = 16;
          colRight <= bounds.maxRight && !chosen;
          colRight += STACK_STEP_X
        ) {
          for (let rowTop = 14; rowTop <= bounds.maxTop; rowTop += STACK_STEP_Y) {
            if (isSlotOpen(colRight, rowTop)) {
              chosen = { right: colRight, top: rowTop };
              break;
            }
          }
        }
      }

      if (!chosen) {
        chosen = {
          right: Math.round(
            Math.max(bounds.minRight, Math.min(bounds.maxRight, target.right + 28)),
          ),
          top: Math.round(Math.max(bounds.minTop, Math.min(bounds.maxTop, target.top + 28))),
        };
      }

      const spawnedId = `stack-${poppedCard}-${Date.now().toString(36)}`;
      const spawned: WidgetStackState = {
        id: spawnedId,
        right: chosen.right,
        top: chosen.top,
        cards: [poppedCard],
        activeIndex: 0,
      };
      return {
        ...prev,
        stacks: normalizeStackZOrder([...otherStacks, spawned], spawnedId),
      };
    });
  }, []);

  const handleExpandAll = useCallback(() => {
    const bounds = measureStageBounds(layerRef.current);

    setPersisted((prev) => {
      const orderedCards: WidgetCardId[] = [];
      for (const stack of prev.stacks) {
        for (const card of stack.cards) {
          if (!orderedCards.includes(card)) orderedCards.push(card);
        }
      }
      for (const card of ALL_CARD_ORDER) {
        if (!orderedCards.includes(card)) orderedCards.push(card);
      }

      const col0Right = Math.max(bounds.minRight, Math.min(bounds.maxRight, 16));
      const col1Right = Math.max(
        bounds.minRight,
        Math.min(bounds.maxRight, col0Right + STACK_STEP_X),
      );
      const col2Right = Math.max(
        bounds.minRight,
        Math.min(bounds.maxRight, col1Right + STACK_STEP_X),
      );
      const row0Top = Math.max(bounds.minTop, Math.min(bounds.maxTop, 14));
      const row1Top = Math.max(bounds.minTop, Math.min(bounds.maxTop, row0Top + STACK_STEP_Y));
      const canFitThreeRows = row0Top + STACK_STEP_Y * 2 <= bounds.maxTop;
      const row2Top = Math.max(bounds.minTop, Math.min(bounds.maxTop, row0Top + STACK_STEP_Y * 2));

      const slots: Array<{ right: number; top: number }> = canFitThreeRows
        ? [
            { right: col0Right, top: row0Top },
            { right: col0Right, top: row1Top },
            { right: col0Right, top: row2Top },
            { right: col1Right, top: row0Top },
            { right: col1Right, top: row1Top },
          ]
        : [
            { right: col0Right, top: row0Top },
            { right: col0Right, top: row1Top },
            { right: col1Right, top: row0Top },
            { right: col1Right, top: row1Top },
            { right: col2Right, top: row0Top },
          ];

      const expandedStacks: WidgetStackState[] = orderedCards.map((cardId, idx) => {
        const slot = slots[idx] ?? {
          right: col1Right,
          top: Math.min(bounds.maxTop, row0Top + idx * 28),
        };
        return {
          id: `stack-${cardId}`,
          right: slot.right,
          top: slot.top,
          cards: [cardId],
          activeIndex: 0,
          zOrder: idx + 1,
        };
      });

      return {
        ...prev,
        stacks: separateIdenticalStacks(expandedStacks, bounds),
      };
    });
  }, []);

  const cycleCity = useCallback(() => {
    setPersisted((prev) => ({
      ...prev,
      cityIndex: (prev.cityIndex + 1) % WEATHER_CITIES.length,
    }));
  }, []);

  const clockAngles = useMemo(() => {
    const sec = now.getSeconds();
    const min = now.getMinutes();
    const hr = now.getHours() % 12;
    return {
      secDeg: sec * 6,
      minDeg: min * 6 + sec * 0.1,
      hourDeg: hr * 30 + min * 0.5,
      hhmm: `${String(now.getHours()).padStart(2, "0")}:${String(min).padStart(2, "0")}`,
      dateLabel:
        locale === "zh"
          ? `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS_ZH[now.getDay()] ?? "周日"}`
          : now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
    };
  }, [now, locale]);

  const aiTelemetry = useMemo(() => {
    const allItems = status.groups.flatMap((g) => g.items);
    const measurableServices = allItems.filter(
      (item) => !(item.standby && item.health === "unknown") && item.id !== "models",
    );
    const okServices = measurableServices.filter((item) => item.health === "ok").length;
    const totalServices = measurableServices.length;

    const totalTokens = status.totals.input + status.totals.output;
    const totalCalls = status.totals.calls;

    const headerBadge =
      totalTokens > 0
        ? t(`今日 ${formatTokens(totalTokens)} tok`, `Today ${formatTokens(totalTokens)} tok`)
        : status.loading
          ? t("检测中…", "Checking…")
          : t(`${okServices}/${totalServices} 服务在线`, `${okServices}/${totalServices} online`);

    const sortedModels = [...(status.usage?.models ?? [])].sort(
      (a, b) =>
        b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) || b.calls - a.calls,
    );
    const topModel = sortedModels[0];
    const configuredModelLabel = [telemetry?.configuredProvider, telemetry?.configuredModel]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(" · ");

    let row1Label: string;
    let row1Value: string;
    let row1Scale: number;
    if (topModel) {
      const topTokens = topModel.inputTokens + topModel.outputTokens;
      row1Label = topModel.label;
      row1Value = t(
        `${formatTokens(topTokens)} tok · ${topModel.calls} 次`,
        `${formatTokens(topTokens)} tok · ${topModel.calls} calls`,
      );
      row1Scale =
        totalTokens > 0
          ? Math.max(0, Math.min(1, topTokens / totalTokens))
          : topModel.calls > 0
            ? Math.max(0, Math.min(1, topModel.calls / Math.max(1, totalCalls)))
            : 0;
    } else {
      row1Label = configuredModelLabel || t("今日模型调用", "Today's model calls");
      row1Value = t("0 次 · 0 tok", "0 calls · 0 tok");
      row1Scale = 0;
    }

    const row2Label = t("今日估算费用", "Estimated cost today");
    let row2Value: string;
    let row2Scale: number;
    if (totalCalls === 0 && totalTokens === 0) {
      row2Value = "$0.00";
      row2Scale = 0;
    } else if (totalTokens === 0) {
      if (status.costSummary.allLocalFree) {
        row2Value = t("本地免费 $0.00", "Local free $0.00");
        row2Scale = 0.18;
      } else {
        row2Value = t(`未上报 (${totalCalls} 次)`, `Unreported (${totalCalls} calls)`);
        row2Scale = 0.25;
      }
    } else if (status.costSummary.allLocalFree) {
      row2Value = t("本地免费 $0.00", "Local free $0.00");
      row2Scale = 0.18;
    } else if (status.costSummary.totalEstimatedUsd !== null) {
      const cost = status.costSummary.totalEstimatedUsd;
      row2Value = formatUsdCost(cost);
      row2Scale = Math.min(1, Math.max(0.12, cost / 5));
    } else {
      row2Value = t(`未定价 (${totalCalls} 次)`, `Unpriced (${totalCalls} calls)`);
      row2Scale = 0.35;
    }

    const engineItems = status.groups.find((g) => g.id === "engines")?.items ?? [];
    const proxyItems = status.groups.find((g) => g.id === "proxy")?.items ?? [];
    const detectedRuntimes = engineItems.filter((item) => item.id.startsWith("runtime:"));
    const readyRuntimes = detectedRuntimes.filter((item) => item.health === "ok").length;

    let row3Label: string;
    let row3Value: string;
    let row3Scale: number;
    if (detectedRuntimes.length > 0) {
      row3Label = t("本机 CLI 运行时", "Local CLI runtimes");
      row3Value = t(
        `${readyRuntimes}/${detectedRuntimes.length} 可用`,
        `${readyRuntimes}/${detectedRuntimes.length} ready`,
      );
      row3Scale = readyRuntimes / detectedRuntimes.length;
    } else {
      const coreItems = [...proxyItems, ...engineItems].filter(
        (item) =>
          !item.id.startsWith("runtime:") &&
          item.id !== "runtimes" &&
          item.id !== "static-preview",
      );
      const okCore = coreItems.filter((item) => item.health === "ok").length;
      const totalCore = coreItems.length;
      row3Label = t("核心本机服务", "Core local services");
      row3Value = t(`${okCore}/${totalCore} 在线`, `${okCore}/${totalCore} online`);
      row3Scale = totalCore > 0 ? okCore / Math.max(1, totalCore) : 0;
    }

    return {
      headerBadge,
      row1Label,
      row1Value,
      row1Scale,
      row2Label,
      row2Value,
      row2Scale,
      row3Label,
      row3Value,
      row3Scale,
    };
  }, [
    status.groups,
    status.loading,
    status.totals,
    status.usage?.models,
    status.costSummary,
    telemetry?.configuredProvider,
    telemetry?.configuredModel,
    t,
  ]);

  const channelMatrix = useMemo(() => {
    const allItems = status.groups.flatMap((g) => g.items);
    const byId = new Map(allItems.map((item) => [item.id, item]));
    const realItems: Array<{
      id: string;
      label: string;
      health: Health;
      tone: "ok" | "warn" | "down" | "standby";
    }> = [];

    const pushItem = (id: string, label: string, health: Health) => {
      realItems.push({ id, label, health, tone: mapHealthToMatrixTone(health) });
    };

    const hostItem = byId.get("host");
    if (hostItem) pushItem(hostItem.id, t("Agent 服务", "Agent Host"), hostItem.health);

    const jobsItem = byId.get("jobs");
    if (jobsItem) pushItem(jobsItem.id, t("岗位服务", "Job Service"), jobsItem.health);

    const proxyItem = byId.get("proxy");
    if (proxyItem) pushItem(proxyItem.id, t("网络代理", "Network Proxy"), proxyItem.health);

    for (const item of allItems) {
      if (item.id.startsWith("runtime:")) {
        pushItem(item.id, item.label, item.health);
      }
    }

    const vorkItem = byId.get("vork");
    if (vorkItem) pushItem(vorkItem.id, t("Vork 渲染", "Vork Engine"), vorkItem.health);

    const modelItems = allItems.filter((item) => item.id.startsWith("model:"));
    if (modelItems.length > 0) {
      for (const item of modelItems) {
        pushItem(item.id, item.label, item.health);
      }
    } else if (telemetry?.configuredProvider?.trim()) {
      pushItem("configured-provider", telemetry.configuredProvider.trim(), "unknown");
    }

    const okCount = realItems.filter((item) => item.health === "ok").length;
    return {
      pills: realItems.slice(0, 6),
      totalCount: realItems.length,
      okCount,
    };
  }, [status.groups, telemetry?.configuredProvider, t]);

  if (!open) return null;

  const sprintMm = String(Math.floor(sprintSeconds / 60)).padStart(2, "0");
  const sprintSs = String(sprintSeconds % 60).padStart(2, "0");

  const readinessDisplay =
    telemetry !== undefined ? `${telemetry.readinessScore}%` : "--";
  const pendingNumeric =
    telemetry !== undefined ? telemetry.pendingCount : liveCounts.pendingCount;
  const pendingDisplay =
    locale === "zh" ? `${pendingNumeric} 项` : `${pendingNumeric} items`;

  const mappedWeather = weatherSnapshot ? mapWmoWeatherCode(weatherSnapshot.weatherCode) : null;
  const currentHour = now.getHours();
  const isNightHour = currentHour >= 19 || currentHour < 6;
  const weatherSky: WeatherSkyPalette = mappedWeather
    ? mappedWeather.kind === "sunny" && isNightHour
      ? "night"
      : mappedWeather.kind
    : isNightHour
      ? "night"
      : "partly-cloudy";

  const handleAiRowsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openDynamicIsland();
    }
  };

  const renderCard = (cardId: WidgetCardId) => {
    switch (cardId) {
      case "clock":
        return (
          <div className="os-widget-surface is-clock">
            <svg className="os-widget-clock-dial" width="92" height="92" viewBox="0 0 92 92" aria-hidden="true">
              <defs>
                <radialGradient id="bm-horology-face" cx="50%" cy="35%" r="65%">
                  <stop offset="0%" stopColor="rgba(30, 41, 59, 0.28)" />
                  <stop offset="100%" stopColor="rgba(15, 23, 42, 0.48)" />
                </radialGradient>
              </defs>
              <circle
                cx="46"
                cy="46"
                r="43"
                fill="url(#bm-horology-face)"
                stroke="rgba(255, 255, 255, 0.36)"
                strokeWidth="1.25"
              />
              <circle
                cx="46"
                cy="46"
                r="41.4"
                fill="none"
                stroke="rgba(255, 255, 255, 0.08)"
                strokeWidth="0.75"
              />
              {Array.from({ length: 60 }, (_, idx) => {
                const isHour = idx % 5 === 0;
                const isCardinal = idx % 15 === 0;
                const y2 = isCardinal ? 11.8 : isHour ? 10.2 : 7.6;
                const stroke = isCardinal
                  ? "rgba(255, 255, 255, 0.94)"
                  : isHour
                    ? "rgba(255, 255, 255, 0.68)"
                    : "rgba(255, 255, 255, 0.24)";
                const strokeWidth = isCardinal ? "1.65" : isHour ? "1.2" : "0.75";
                return (
                  <line
                    key={idx}
                    x1="46"
                    y1="5.2"
                    x2="46"
                    y2={y2}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    strokeLinecap="round"
                    transform={`rotate(${idx * 6} 46 46)`}
                  />
                );
              })}
              <g transform={`rotate(${clockAngles.hourDeg.toFixed(2)} 46 46)`}>
                <line x1="46" y1="46" x2="46" y2="38" stroke="rgba(255, 255, 255, 0.85)" strokeWidth="1.6" strokeLinecap="round" />
                <line x1="46" y1="38.5" x2="46" y2="23" stroke="#FFFFFF" strokeWidth="3.1" strokeLinecap="round" />
              </g>
              <g transform={`rotate(${clockAngles.minDeg.toFixed(2)} 46 46)`}>
                <line x1="46" y1="46" x2="46" y2="37.5" stroke="rgba(248, 250, 252, 0.85)" strokeWidth="1.4" strokeLinecap="round" />
                <line x1="46" y1="38" x2="46" y2="12.5" stroke="#F8FAFC" strokeWidth="2.3" strokeLinecap="round" />
              </g>
              <line
                x1="46"
                y1="55.5"
                x2="46"
                y2="8.8"
                stroke="#FF453A"
                strokeWidth="1.15"
                strokeLinecap="round"
                transform={`rotate(${clockAngles.secDeg.toFixed(2)} 46 46)`}
              />
              <circle cx="46" cy="46" r="2.9" fill="#FF453A" />
              <circle cx="46" cy="46" r="1.15" fill="#FFFFFF" />
            </svg>
            <div className="os-widget-clock-readout">
              <div className="os-widget-clock-time">{clockAngles.hhmm}</div>
              <div className="os-widget-clock-date">{clockAngles.dateLabel}</div>
            </div>
          </div>
        );

      case "focus-pulse": {
        const readinessScale =
          telemetry !== undefined
            ? Math.max(0, Math.min(1, telemetry.readinessScore / 100))
            : 0;
        return (
          <div className="os-widget-surface is-focus">
            <div className="os-widget-focus-head">
              <span className="os-widget-focus-kicker">
                <span className="os-widget-focus-emblem" aria-hidden="true">
                  <Zap size={11} />
                </span>
                <span>{t("今日专注与目标", "Daily Focus & Sprint")}</span>
              </span>
              <div className="os-widget-focus-controls">
                <button
                  type="button"
                  data-widget-action
                  className="os-widget-sprint-btn"
                  aria-pressed={sprintRunning}
                  onClick={() => setSprintRunning((v) => !v)}
                >
                  <i
                    className="os-widget-sprint-dot"
                    data-running={sprintRunning ? "true" : undefined}
                    aria-hidden="true"
                  />
                  {sprintRunning ? <Pause size={9.5} /> : <Play size={9.5} />}
                  <span>{`${sprintMm}:${sprintSs}`}</span>
                </button>
                {sprintSeconds !== 25 * 60 && (
                  <button
                    type="button"
                    data-widget-action
                    className="os-widget-sprint-reset"
                    aria-label={t("重置专注计时", "Reset focus timer")}
                    onClick={() => {
                      setSprintRunning(false);
                      setSprintSeconds(25 * 60);
                    }}
                  >
                    <RotateCcw size={10} />
                  </button>
                )}
              </div>
            </div>
            <div className="os-widget-focus-stats">
              <div className="os-widget-focus-tile">
                <strong>{readinessDisplay}</strong>
                <small>{t("简历就绪度", "Readiness")}</small>
                <span className="os-widget-focus-microbar" aria-hidden="true">
                  <i style={{ "--focus-scale": readinessScale.toFixed(3) } as CSSProperties} />
                </span>
              </div>
              <div className="os-widget-focus-tile">
                <strong>{pendingDisplay}</strong>
                <small className="os-widget-focus-queue-meta">
                  <i data-active={pendingNumeric > 0 ? "true" : undefined} aria-hidden="true" />
                  <span>{t("待续接队列", "Continuity queue")}</span>
                </small>
              </div>
            </div>
            <div className="os-widget-focus-actions">
              <button
                type="button"
                data-widget-action
                onClick={() => onNavigate("home")}
              >
                {t("今日中枢", "Today Hub")}
              </button>
              <button
                type="button"
                data-widget-action
                onClick={() => onNavigate("resume")}
              >
                {t("简历精修", "Resume Studio")}
              </button>
            </div>
          </div>
        );
      }

      case "weather": {
        const rangeRatio = weatherSnapshot
          ? Math.max(
              0.08,
              Math.min(
                0.92,
                (weatherSnapshot.temp - weatherSnapshot.low) /
                  Math.max(1, weatherSnapshot.high - weatherSnapshot.low),
              ),
            )
          : 0.5;
        return (
          <div className="os-widget-surface is-weather" data-sky={weatherSky}>
            <div className="os-widget-weather-top">
              <div className="os-widget-weather-loc">
                <button
                  type="button"
                  data-widget-action
                  className="os-widget-city-btn"
                  aria-label={t("切换城市定位", "Switch city location")}
                  title={t(
                    "点击切换城市 (Shanghai / Beijing / Shenzhen / Hangzhou)",
                    "Click to switch city",
                  )}
                  onClick={cycleCity}
                >
                  <MapPin size={11} className="os-widget-city-pin" aria-hidden="true" />
                  <span>{locale === "zh" ? currentCity.cityZh : currentCity.cityEn}</span>
                </button>
                {weatherSnapshot && mappedWeather && (
                  <span className="os-widget-weather-cond-pill">
                    {locale === "zh" ? mappedWeather.zh : mappedWeather.en}
                  </span>
                )}
                <button
                  type="button"
                  data-widget-action
                  className="os-widget-weather-refresh"
                  data-loading={weatherLoading ? "true" : undefined}
                  aria-label={t("刷新实时天气", "Refresh live weather")}
                  title={t("刷新实时天气", "Refresh live weather")}
                  onClick={handleManualWeatherRefresh}
                >
                  <RefreshCw size={10.5} aria-hidden="true" />
                </button>
              </div>
              <WeatherSkyIcon kind={weatherSky} />
            </div>
            <div className="os-widget-weather-mid">
              <div className="os-widget-weather-temp">
                {weatherSnapshot ? `${Math.round(weatherSnapshot.temp)}°` : "--°"}
              </div>
              {weatherSnapshot && (
                <div className="os-widget-weather-range" aria-hidden="true">
                  <span className="os-widget-weather-bound">{`${Math.round(weatherSnapshot.low)}°`}</span>
                  <span className="os-widget-weather-range-track">
                    <i
                      className="os-widget-weather-range-dot"
                      style={{ left: `${(rangeRatio * 100).toFixed(1)}%` }}
                    />
                  </span>
                  <span className="os-widget-weather-bound">{`${Math.round(weatherSnapshot.high)}°`}</span>
                </div>
              )}
            </div>
            {weatherSnapshot && mappedWeather ? (
              <div className="os-widget-weather-meta">
                {locale === "zh"
                  ? `高/低 ${Math.round(weatherSnapshot.low)}° / ${Math.round(weatherSnapshot.high)}° · 湿度 ${Math.round(weatherSnapshot.humidity)}%`
                  : `L/H ${Math.round(weatherSnapshot.low)}° / ${Math.round(weatherSnapshot.high)}° · Hum ${Math.round(weatherSnapshot.humidity)}%`}
              </div>
            ) : weatherLoading ? (
              <div className="os-widget-weather-foot">
                <div className="os-widget-weather-cond">
                  {t("正在获取实时天气…", "Fetching live weather…")}
                </div>
                <div className="os-widget-weather-meta">
                  {t("Open-Meteo 实时气象", "Live via Open-Meteo")}
                </div>
              </div>
            ) : (
              <div className="os-widget-weather-foot">
                <button
                  type="button"
                  data-widget-action
                  className="os-widget-weather-cond-btn"
                  onClick={handleManualWeatherRefresh}
                >
                  {t("暂无实时天气 · 点击重试", "No live weather · Click to retry")}
                </button>
                <div className="os-widget-weather-meta">
                  {t("未连接实时气象源", "Live forecast unavailable")}
                </div>
              </div>
            )}
          </div>
        );
      }

      case "ai-quota-3in1":
        return (
          <div className="os-widget-surface is-ai-quota">
            <div className="os-widget-ai-head">
              <button
                type="button"
                data-widget-action
                className="os-widget-ai-title-btn"
                onClick={openDynamicIsland}
                title={t("展开顶部灵动岛用量详情", "Expand Dynamic Island telemetry")}
              >
                <span className="os-widget-ai-sparkle" aria-hidden="true">✦</span>
                <span>{t("AI 额度管家", "AI Quota Hub")}</span>
              </button>
              <button
                type="button"
                data-widget-action
                className="os-widget-ai-badge"
                onClick={openDynamicIsland}
                title={t("查看真实服务与用量详情", "Inspect live service & token telemetry")}
              >
                {aiTelemetry.headerBadge}
              </button>
            </div>
            <div
              className="os-widget-ai-rows"
              data-interactive="true"
              data-widget-action
              role="button"
              tabIndex={0}
              aria-label={t("查看灵动岛实时用量与本机服务详情", "Open live usage and service status")}
              onClick={openDynamicIsland}
              onKeyDown={handleAiRowsKeyDown}
            >
              <div className="os-widget-ai-row">
                <div className="os-widget-ai-row-top">
                  <span className="os-widget-ai-name" title={aiTelemetry.row1Label}>
                    {aiTelemetry.row1Label}
                  </span>
                  <strong className="os-widget-ai-val is-cyan">{aiTelemetry.row1Value}</strong>
                </div>
                <div className="os-widget-ai-track" aria-hidden="true">
                  <span
                    className="is-cyan"
                    style={
                      {
                        "--ai-scale": Math.max(0, Math.min(1, aiTelemetry.row1Scale)).toFixed(3),
                      } as CSSProperties
                    }
                  />
                </div>
              </div>
              <div className="os-widget-ai-row">
                <div className="os-widget-ai-row-top">
                  <span className="os-widget-ai-name" title={aiTelemetry.row2Label}>
                    {aiTelemetry.row2Label}
                  </span>
                  <strong className="os-widget-ai-val is-emerald">{aiTelemetry.row2Value}</strong>
                </div>
                <div className="os-widget-ai-track" aria-hidden="true">
                  <span
                    className="is-emerald"
                    style={
                      {
                        "--ai-scale": Math.max(0, Math.min(1, aiTelemetry.row2Scale)).toFixed(3),
                      } as CSSProperties
                    }
                  />
                </div>
              </div>
              <div className="os-widget-ai-row">
                <div className="os-widget-ai-row-top">
                  <span className="os-widget-ai-name" title={aiTelemetry.row3Label}>
                    {aiTelemetry.row3Label}
                  </span>
                  <strong className="os-widget-ai-val is-indigo">{aiTelemetry.row3Value}</strong>
                </div>
                <div className="os-widget-ai-track" aria-hidden="true">
                  <span
                    className="is-indigo"
                    style={
                      {
                        "--ai-scale": Math.max(0, Math.min(1, aiTelemetry.row3Scale)).toFixed(3),
                      } as CSSProperties
                    }
                  />
                </div>
              </div>
            </div>
          </div>
        );

      case "ai-providers-7":
        return (
          <div className="os-widget-surface is-ai-matrix">
            <div className="os-widget-ai-head">
              <span className="os-widget-matrix-title">
                <Sparkles size={11} aria-hidden="true" />
                <span>{t("AI 通道矩阵", "AI Channel Matrix")}</span>
              </span>
              {onAiConfig && (
                <button
                  type="button"
                  data-widget-action
                  className="os-widget-matrix-cfg"
                  onClick={onAiConfig}
                >
                  {t("配置 ›", "Config ›")}
                </button>
              )}
            </div>
            {channelMatrix.pills.length > 0 ? (
              <div className="os-widget-matrix-grid">
                {channelMatrix.pills.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-widget-action
                    className="os-widget-matrix-pill"
                    title={item.label}
                    onClick={openDynamicIsland}
                  >
                    <i data-tone={item.tone} aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            ) : (
              <button
                type="button"
                data-widget-action
                className="os-widget-matrix-empty"
                onClick={openDynamicIsland}
              >
                {status.loading
                  ? t("正在检测本机通道状态…", "Checking local channels…")
                  : t("暂无已检测通道 · 点击查看状态", "No channels detected · Inspect status")}
              </button>
            )}
            <div className="os-widget-matrix-foot">
              <span className="os-widget-matrix-foot-text">
                {t(
                  `实时监测 · ${channelMatrix.okCount}/${channelMatrix.totalCount} 项在线 · 滚轮翻页`,
                  `Live monitor · ${channelMatrix.okCount}/${channelMatrix.totalCount} online · Scroll stack`,
                )}
              </span>
              {channelMatrix.totalCount > 6 && (
                <span className="os-widget-matrix-pages" aria-hidden="true">
                  <i data-active="true" />
                  <i />
                </span>
              )}
            </div>
          </div>
        );
    }
  };

  const activeGuides = draggingId && dragPreview ? dragPreview.guides : [];

  return (
    <div
      ref={layerRef}
      className="os-desktop-widgets no-print"
      data-pinned={pinnedTop ? "true" : "false"}
      data-dragging-active={draggingId ? "true" : undefined}
      data-reduced-motion={Boolean(reduceMotion)}
      role="region"
      aria-label={t("桌面冰晶小组件层", "Desktop Liquid Glass Widgets")}
    >
      {activeGuides.map((guide, guideIdx) => {
        const guideStyle: CSSProperties =
          guide.axis === "x"
            ? {
                right: `${guide.pos}px`,
                ...(guide.start !== undefined && guide.end !== undefined
                  ? { top: `${guide.start}px`, bottom: "auto", height: `${Math.max(24, guide.end - guide.start)}px` }
                  : {}),
              }
            : {
                top: `${guide.pos}px`,
                ...(guide.start !== undefined && guide.end !== undefined
                  ? { right: `${guide.start}px`, left: "auto", width: `${Math.max(24, guide.end - guide.start)}px` }
                  : {}),
              };
        return (
          <div
            key={`${guide.axis}-${guide.pos}-${guideIdx}`}
            className="os-widget-guide-line"
            data-axis={guide.axis}
            data-pos={guide.pos}
            style={guideStyle}
            aria-hidden="true"
          />
        );
      })}

      {persisted.stacks.map((stack, stackIdx) => {
        const safeActiveIndex = Math.max(0, Math.min(stack.cards.length - 1, stack.activeIndex));
        const activeCard = stack.cards[safeActiveIndex] ?? stack.cards[0] ?? "clock";
        const flip = flipByStack[stack.id];
        const isDragging = draggingId === stack.id;
        const isDropTarget = dropTargetId === stack.id;
        const preview = isDragging && dragPreview?.stackId === stack.id ? dragPreview : null;
        const stackTransform = preview
          ? reduceMotion
            ? `translate3d(${preview.dx}px, ${preview.dy}px, 0)`
            : `translate3d(${preview.dx}px, ${preview.dy}px, 0) scale(1.028)`
          : undefined;
        const stackZIndex = isDragging
          ? 60
          : hoveredId === stack.id
            ? 45
            : (stack.zOrder ?? stackIdx + 1);
        const toolsPlacement = stack.top < 38 ? "bottom" : "top";

        return (
          <div
            key={stack.id}
            className="os-widget-stack"
            role="group"
            tabIndex={0}
            aria-label={t(`桌面小组件 ${activeCard}（方向键微调位置）`, `Desktop widget ${activeCard} (Arrow keys to nudge)`)}
            data-stack-id={stack.id}
            data-active-card={activeCard}
            data-near-top={stack.top < 38 ? "true" : undefined}
            data-tools-placement={toolsPlacement}
            data-dragging={isDragging ? "true" : undefined}
            data-drop-target={isDropTarget ? "true" : undefined}
            style={{
              right: `${stack.right}px`,
              top: `${stack.top}px`,
              zIndex: stackZIndex,
              ...(stackTransform ? { transform: stackTransform } : {}),
            }}
            onPointerEnter={() => setHoveredId(stack.id)}
            onPointerLeave={() => setHoveredId((cur) => (cur === stack.id ? null : cur))}
            onPointerDown={(e) => handlePointerDown(stack, e)}
            onPointerMove={handlePointerMove}
            onPointerUp={finishPointerDrag}
            onPointerCancel={finishPointerDrag}
            onClickCapture={(e) => handleStackClickCapture(stack.id, e)}
            onKeyDown={(e) => handleStackKeyDown(stack, e)}
            onWheel={(e) => handleWheel(stack, e)}
          >
            {isDropTarget && (
              <div className="os-widget-merge-badge" role="status">
                {t("松手合并堆叠", "Drop to merge stack")}
              </div>
            )}

            <div className="os-widget-hover-tools">
              <span className="os-widget-grip-cue" aria-hidden="true" title={t("按住卡片任意位置自由拖动", "Drag anywhere on card to move")}>
                <GripHorizontal size={11} />
              </span>
              {stack.cards.length > 1 && (
                <>
                  <button
                    type="button"
                    data-widget-action
                    className="os-widget-tool-pill"
                    aria-label={t("拆分当前卡片为独立小组件", "Unstack current card")}
                    title={t("拆分堆叠", "Unstack card")}
                    onPointerDown={stopActionPointer}
                    onClick={() => handleUnstack(stack.id)}
                  >
                    <Layers size={10} />
                    <span>{t("拆分", "Unstack")}</span>
                  </button>
                  <button
                    type="button"
                    data-widget-action
                    className="os-widget-tool-pill"
                    aria-label={t("全部展开所有小组件卡片", "Expand all widget cards")}
                    title={t("全部展开为双列独立卡片", "Expand all into 2-column grid")}
                    onPointerDown={stopActionPointer}
                    onClick={handleExpandAll}
                  >
                    <LayoutGrid size={10} />
                    <span>{t("全部展开", "Expand all")}</span>
                  </button>
                </>
              )}
              {onTogglePinTop && (
                <button
                  type="button"
                  data-widget-action
                  className="os-widget-tool-pill"
                  aria-pressed={pinnedTop}
                  aria-label={t("切换小组件置顶悬浮", "Toggle widget pin above windows")}
                  title={t("置顶悬浮于窗口上方", "Float widgets above windows")}
                  onPointerDown={stopActionPointer}
                  onClick={onTogglePinTop}
                >
                  <Pin size={10} />
                  <span>{pinnedTop ? t("已置顶", "Pinned") : t("置顶", "Pin")}</span>
                </button>
              )}
              <button
                type="button"
                data-widget-action
                className="os-widget-tool-pill is-icon-only"
                aria-label={t("重置小组件默认布局", "Reset widget layout")}
                title={t("重置默认布局", "Reset default layout")}
                onPointerDown={stopActionPointer}
                onClick={resetStacks}
              >
                <RotateCcw size={10} />
              </button>
            </div>

            <div
              key={flip ? `${activeCard}-${flip.seq}` : activeCard}
              className="os-widget-card"
              role={stack.cards.length > 1 ? "tabpanel" : undefined}
              data-card={activeCard}
              data-entering={flip?.dir}
            >
              {renderCard(activeCard)}
            </div>

            {stack.cards.length > 1 && (
              <div className="os-widget-dots" role="tablist" aria-label={t("智能叠放分页", "Smart Stack pages")}>
                {stack.cards.map((cardId, idx) => {
                  const isActive = idx === safeActiveIndex;
                  return (
                    <button
                      key={cardId}
                      type="button"
                      role="tab"
                      data-widget-action
                      aria-selected={isActive}
                      aria-label={t(`切换小组件第 ${idx + 1} 页`, `Switch to widget page ${idx + 1}`)}
                      className="os-widget-dot"
                      data-active={isActive ? "true" : undefined}
                      onPointerDown={stopActionPointer}
                      onClick={() => {
                        if (idx === safeActiveIndex) return;
                        triggerStackFlip(stack.id, idx, idx > safeActiveIndex ? "next" : "prev");
                      }}
                    />
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
