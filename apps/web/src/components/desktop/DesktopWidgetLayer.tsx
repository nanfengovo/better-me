import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { GripHorizontal, Layers, LayoutGrid, Pin, RotateCcw } from "lucide-react";
import {
  useDesktopLiveCounts,
  type DesktopLiveTelemetry,
} from "../../lib/desktop-live-telemetry";
import { subscribeIdentityChange } from "../../lib/identity";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { useSystemStatus } from "../../lib/use-system-status";
import type { DesktopPage } from "./desktop-app-registry";
import { DesktopWidgetCardSurface } from "./DesktopWidgetLayer-cards";
import { useWidgetStackDragAndLayout } from "./DesktopWidgetLayer-drag";
import {
  DRAG_THRESHOLD_PX,
  MERGE_DISTANCE_PX,
  NEIGHBOR_GAP_PX,
  RESET_WIDGETS_EVENT,
  SNAP_THRESHOLD_PX,
  WIDGET_HEIGHT,
  WIDGET_STORAGE_KEY,
  WIDGET_WIDTH,
  computeWidgetSnapAndGuides,
  computeWidgetStageBounds,
  loadWidgetState,
  measureStageBounds,
  saveWidgetState,
  type ComputeWidgetSnapInput,
  type ComputeWidgetSnapResult,
  type PersistedWidgetState,
  type WidgetCardId,
  type WidgetGuideLine,
  type WidgetSnapSibling,
  type WidgetStackState,
  type WidgetStageBounds,
} from "./DesktopWidgetLayer-snap";
import { useWidgetClockAndTelemetry } from "./DesktopWidgetLayer-telemetry";
import {
  WEATHER_CITIES,
  WEATHER_LIVE_ENABLED_KEY,
  canFetchLiveWeather,
  fetchOpenMeteoWeather,
  isWeatherLiveEnabled,
  mapWmoWeatherCode,
  readCachedWeather,
  setWeatherLiveEnabled,
  writeCachedWeather,
  type LiveWeatherSnapshot,
  type WeatherCitySpec,
  type WeatherIconKind,
} from "./DesktopWidgetLayer-weather";
import "./desktop-widgets.css";

export {
  RESET_WIDGETS_EVENT,
  WIDGET_STORAGE_KEY,
  WIDGET_WIDTH,
  WIDGET_HEIGHT,
  DRAG_THRESHOLD_PX,
  MERGE_DISTANCE_PX,
  SNAP_THRESHOLD_PX,
  NEIGHBOR_GAP_PX,
  WEATHER_CITIES,
  WEATHER_LIVE_ENABLED_KEY,
  computeWidgetStageBounds,
  computeWidgetSnapAndGuides,
  mapWmoWeatherCode,
  canFetchLiveWeather,
  isWeatherLiveEnabled,
  setWeatherLiveEnabled,
};
export type {
  WidgetCardId,
  WidgetStackState,
  WidgetStageBounds,
  WidgetGuideLine,
  WidgetSnapSibling,
  ComputeWidgetSnapInput,
  ComputeWidgetSnapResult,
  WeatherIconKind,
  WeatherCitySpec,
  LiveWeatherSnapshot,
};

function stopActionPointer(event: ReactPointerEvent<HTMLElement>): void {
  event.stopPropagation();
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
  const skipNextSaveRef = useRef(false);
  const [now, setNow] = useState<Date>(() => new Date());
  const [sprintRunning, setSprintRunning] = useState(false);
  const [sprintSeconds, setSprintSeconds] = useState(25 * 60);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [flipByStack, setFlipByStack] = useState<Record<string, { dir: "next" | "prev"; seq: number }>>({});

  const currentCity = WEATHER_CITIES[persisted.cityIndex] ?? WEATHER_CITIES[0]!;
  const [weatherLiveEnabled, setWeatherLiveEnabledState] = useState<boolean>(() => isWeatherLiveEnabled());
  const [weatherSnapshot, setWeatherSnapshot] = useState<LiveWeatherSnapshot | null>(() =>
    isWeatherLiveEnabled() ? readCachedWeather(currentCity.id) : null,
  );
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherRefreshSeq, setWeatherRefreshSeq] = useState(0);
  const forceWeatherRefreshRef = useRef(false);

  const layerRef = useRef<HTMLDivElement>(null);
  const prevResetTokenRef = useRef<number | undefined>(resetToken);
  const wheelStateRef = useRef<Record<string, { accum: number; lastFlipAt: number }>>({});
  const flipTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const {
    draggingId,
    dropTargetId,
    dragPreview,
    clearDragSession,
    resetStacks,
    handlePointerDown,
    handlePointerMove,
    finishPointerDrag,
    handleStackClickCapture,
    handleStackKeyDown,
    handleUnstack,
    handleExpandAll,
  } = useWidgetStackDragAndLayout({ open, layerRef, persisted, setPersisted });

  useEffect(() => {
    return subscribeIdentityChange(() => {
      clearDragSession();
      skipNextSaveRef.current = true;
      const hydrated = loadWidgetState();
      setPersisted(hydrated);
      const nextCity = WEATHER_CITIES[hydrated.cityIndex] ?? WEATHER_CITIES[0]!;
      const liveEnabled = isWeatherLiveEnabled();
      setWeatherLiveEnabledState(liveEnabled);
      setWeatherSnapshot(liveEnabled ? readCachedWeather(nextCity.id) : null);
    });
  }, [clearDragSession]);

  useEffect(() => {
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    saveWidgetState(persisted);
  }, [persisted]);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onResize = () => {
      const bounds = measureStageBounds(layerRef.current);
      setPersisted((prev) => {
        let changed = false;
        const nextStacks = prev.stacks.map((stack) => {
          const clampedRight = Math.round(Math.max(bounds.minRight, Math.min(bounds.maxRight, stack.right)));
          const clampedTop = Math.round(Math.max(bounds.minTop, Math.min(bounds.maxTop, stack.top)));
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
    if (!weatherLiveEnabled) {
      setWeatherSnapshot(null);
      setWeatherLoading(false);
      return;
    }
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
        if (!controller.signal.aborted) setWeatherLoading(false);
      });
    return () => {
      globalThis.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [open, currentCity, weatherLiveEnabled, weatherRefreshSeq]);

  const handleManualWeatherRefresh = useCallback(() => {
    if (!weatherLiveEnabled) return;
    forceWeatherRefreshRef.current = true;
    setWeatherRefreshSeq((seq) => seq + 1);
  }, [weatherLiveEnabled]);

  const handleToggleWeatherLive = useCallback(() => {
    const next = !weatherLiveEnabled;
    setWeatherLiveEnabled(next);
    setWeatherLiveEnabledState(next);
    if (next) {
      forceWeatherRefreshRef.current = true;
      setWeatherRefreshSeq((seq) => seq + 1);
    } else {
      setWeatherSnapshot(null);
      setWeatherLoading(false);
    }
  }, [weatherLiveEnabled]);

  useEffect(() => {
    if (resetToken !== undefined && prevResetTokenRef.current !== undefined && resetToken !== prevResetTokenRef.current) {
      resetStacks();
    }
    prevResetTokenRef.current = resetToken;
  }, [resetToken, resetStacks]);

  useEffect(() => {
    window.addEventListener(RESET_WIDGETS_EVENT, resetStacks);
    return () => window.removeEventListener(RESET_WIDGETS_EVENT, resetStacks);
  }, [resetStacks]);

  useEffect(() => {
    if (!open) return;
    setNow(new Date());
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNow(new Date());
    }, 1_000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) setNow(new Date());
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
      setFlipByStack((prev) => ({ ...prev, [stackId]: { dir, seq: (prev[stackId]?.seq ?? 0) + 1 } }));
      if (flipTimersRef.current[stackId]) clearTimeout(flipTimersRef.current[stackId]);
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
      if (nowMs - entry.lastFlipAt > 420) entry.accum = 0;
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

  const cycleCity = useCallback(() => {
    setPersisted((prev) => ({ ...prev, cityIndex: (prev.cityIndex + 1) % WEATHER_CITIES.length }));
  }, []);

  const { clockAngles, aiTelemetry, channelMatrix } = useWidgetClockAndTelemetry({
    now,
    locale,
    status,
    telemetry,
    t,
  });

  if (!open) return null;

  const pendingNumeric = telemetry !== undefined ? telemetry.pendingCount : liveCounts.pendingCount;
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
        const stackZIndex = isDragging ? 60 : hoveredId === stack.id ? 45 : (stack.zOrder ?? stackIdx + 1);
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
              <DesktopWidgetCardSurface
                cardId={activeCard}
                locale={locale}
                now={now}
                telemetry={telemetry}
                pendingNumeric={pendingNumeric}
                sprintRunning={sprintRunning}
                setSprintRunning={setSprintRunning}
                sprintSeconds={sprintSeconds}
                setSprintSeconds={setSprintSeconds}
                currentCity={currentCity}
                weatherLiveEnabled={weatherLiveEnabled}
                weatherSnapshot={weatherSnapshot}
                weatherLoading={weatherLoading}
                onCycleCity={cycleCity}
                onRefreshWeather={handleManualWeatherRefresh}
                onToggleWeatherLive={handleToggleWeatherLive}
                clockAngles={clockAngles}
                aiTelemetry={aiTelemetry}
                channelMatrix={channelMatrix}
                statusLoading={status.loading}
                onNavigate={onNavigate}
                onAiConfig={onAiConfig}
                t={t}
              />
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
