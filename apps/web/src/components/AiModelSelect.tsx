/** @jsxRuntime automatic */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { LlmConfig } from "@better-me/core";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import {
  classifyModelUsability,
  type ModelClassification,
  type ModelGroupId,
  type ModelProbeOutcome,
} from "../lib/ai-model-usability";
import "./ai-model-select.css";

type FilterMode = "all" | "usable" | "unavailable";

interface Props {
  id: string;
  ariaDescribedBy?: string;
  value: string;
  displayModels: string[];
  availableModels: string[];
  provider: LlmConfig["provider"];
  probeOutcomes: Record<string, ModelProbeOutcome>;
  disabled?: boolean;
  portalContainerRef: RefObject<HTMLElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onChange: (model: string) => void;
}

interface PopoverGeometry {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  side: "bottom" | "top";
  maxHeight: number;
}

const GROUP_ORDER: ModelGroupId[] = ["recommended", "usable", "caution", "unavailable"];
const isDomNode = (v: unknown): v is Node =>
  typeof Node !== "undefined" ? v instanceof Node : Boolean(v && typeof (v as Node).nodeType === "number");

export function AiModelSelect({
  id,
  ariaDescribedBy,
  value,
  displayModels,
  availableModels,
  provider,
  probeOutcomes,
  disabled = false,
  portalContainerRef,
  triggerRef,
  onChange,
}: Props) {
  const { t } = useUiPreferences();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const [geometry, setGeometry] = useState<PopoverGeometry | null>(null);
  const popoverPresence = useAnimatedPresence(open, 130);
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const isFromProviderList = availableModels.length > 0;
  const returnedSet = useMemo(() => new Set(availableModels), [availableModels]);
  const hasCustomUnlisted = Boolean(value) && !displayModels.includes(value);

  // Preserve exact option order for the synchronized native <select>
  const nativeOptions = useMemo(
    () => (hasCustomUnlisted ? [...displayModels, value] : displayModels),
    [displayModels, hasCustomUnlisted, value],
  );

  // Deduplicated & classified items for the custom dropdown
  const classifiedItems = useMemo(() => {
    const seen = new Set<string>();
    const items: ModelClassification[] = [];
    for (const modelId of nativeOptions) {
      if (!modelId || seen.has(modelId)) continue;
      seen.add(modelId);
      items.push(
        classifyModelUsability(modelId, {
          isFromProviderList,
          inReturnedList: !isFromProviderList || returnedSet.has(modelId),
          provider,
          probeOutcome: probeOutcomes[modelId],
          t,
        }),
      );
    }
    return items;
  }, [nativeOptions, isFromProviderList, returnedSet, provider, probeOutcomes, t]);

  const currentItem = useMemo(() => {
    const found = classifiedItems.find((item) => item.id === value);
    if (found) return found;
    if (value) {
      return classifyModelUsability(value, {
        isFromProviderList,
        inReturnedList: !isFromProviderList || returnedSet.has(value),
        provider,
        probeOutcome: probeOutcomes[value],
        t,
      });
    }
    return classifiedItems[0];
  }, [classifiedItems, value, isFromProviderList, returnedSet, provider, probeOutcomes, t]);

  const counts = useMemo(() => {
    let usable = 0;
    let unavailable = 0;
    for (const item of classifiedItems) {
      if (item.canUse) usable++;
      else if (item.tier === "unavailable") unavailable++;
    }
    return { all: classifiedItems.length, usable, unavailable };
  }, [classifiedItems]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return classifiedItems.filter((item) => {
      if (filterMode === "usable" && !item.canUse) return false;
      if (filterMode === "unavailable" && item.tier !== "unavailable") return false;
      if (!q) return true;
      return (
        item.id.toLowerCase().includes(q) ||
        item.statusLabel.toLowerCase().includes(q) ||
        (item.reasonTag?.toLowerCase().includes(q) ?? false) ||
        item.detail.toLowerCase().includes(q)
      );
    });
  }, [classifiedItems, filterMode, query]);

  const groupedSections = useMemo(() => {
    const buckets: Record<ModelGroupId, ModelClassification[]> = {
      recommended: [],
      usable: [],
      caution: [],
      unavailable: [],
    };
    for (const item of filteredItems) {
      buckets[item.group].push(item);
    }
    const labels: Record<ModelGroupId, string> = {
      recommended: t("推荐 / 实测可用", "Recommended & verified"),
      usable: t("可用对话模型", "Usable chat models"),
      caution: t("需核对（未在当前列表）", "Needs review (not in list)"),
      unavailable: t("不适用于文本对话（不可用）", "Unavailable for text chat"),
    };
    return GROUP_ORDER.filter((group) => buckets[group].length > 0).map((group) => ({
      group,
      label: labels[group],
      items: buckets[group],
    }));
  }, [filteredItems, t]);

  const flatVisibleItems = useMemo(
    () => groupedSections.flatMap((section) => section.items),
    [groupedSections],
  );

  // Close when disabled (e.g. while saving/testing)
  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  // Reset search/filter when closing
  useEffect(() => {
    if (!open) {
      setQuery("");
      setFilterMode("all");
    }
  }, [open]);

  // Sync activeIndex to currently selected item when opening or filtering
  useEffect(() => {
    if (!open) return;
    const selectedIdx = flatVisibleItems.findIndex((item) => item.id === value);
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
  }, [open, flatVisibleItems, value]);

  // Focus search input when opening (for larger lists) or keep focus accessible
  useEffect(() => {
    if (!open) return;
    const run = () => {
      if (classifiedItems.length >= 6) {
        searchInputRef.current?.focus({ preventScroll: true });
      }
      const selectedEl = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      selectedEl?.scrollIntoView?.({ block: "nearest" });
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      const frame = window.requestAnimationFrame(run);
      return () => window.cancelAnimationFrame(frame);
    }
    const timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
  }, [open, classifiedItems.length]);

  // Compute viewport-safe fixed geometry inside the <dialog> top layer
  useLayoutEffect(() => {
    if (!open || typeof window === "undefined") return;
    const updatePosition = (event?: Event) => {
      if (isDomNode(event?.target) && popoverRef.current?.contains(event.target)) return;
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const viewportW = window.innerWidth || 0;
      const viewportH = window.innerHeight || 0;
      if (viewportW <= 0 || viewportH <= 0) return;

      const margin = 12;
      const preferredWidth = Math.min(Math.max(rect.width, 360), viewportW - margin * 2);
      const left = Math.max(margin, Math.min(rect.left, viewportW - preferredWidth - margin));
      const spaceBelow = viewportH - rect.bottom - margin;
      const spaceAbove = rect.top - margin;
      const openUp = spaceBelow < 240 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(180, Math.min(380, Math.floor(openUp ? spaceAbove : spaceBelow)));
      const side = openUp ? "top" : "bottom";
      const top = openUp ? undefined : rect.bottom + 6;
      const bottom = openUp ? viewportH - rect.top + 6 : undefined;

      setGeometry((prev) =>
        prev &&
        prev.left === left &&
        prev.width === preferredWidth &&
        prev.side === side &&
        prev.top === top &&
        prev.bottom === bottom &&
        prev.maxHeight === maxHeight
          ? prev
          : { left, width: preferredWidth, side, top, bottom, maxHeight },
      );
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, triggerRef]);

  // Outside click and Escape dismissal (without closing parent <dialog>)
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = isDomNode(event.target) ? event.target : null;
      if (!target) return;
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, triggerRef]);

  const selectModel = (modelId: string) => {
    onChange(modelId);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleNavigationKey = (event: React.KeyboardEvent) => {
    if (!flatVisibleItems.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = (activeIndex + 1) % flatVisibleItems.length;
      setActiveIndex(next);
      listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[next]?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = (activeIndex - 1 + flatVisibleItems.length) % flatVisibleItems.length;
      setActiveIndex(next);
      listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[next]?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
      listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[0]?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "End") {
      event.preventDefault();
      const last = flatVisibleItems.length - 1;
      setActiveIndex(last);
      listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[last]?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = flatVisibleItems[activeIndex];
      if (target) selectModel(target.id);
    }
  };

  const portalTarget = portalContainerRef.current ?? (typeof document !== "undefined" ? document.body : null);
  const showToolbar = classifiedItems.length >= 4 || counts.unavailable > 0;
  let runningOptionIdx = 0;

  const popoverNode =
    popoverPresence.mounted && portalTarget
      ? createPortal(
          <div
            ref={popoverRef}
            id={listboxId}
            className="ai-model-popover"
            data-side={geometry?.side ?? "bottom"}
            data-state={popoverPresence.phase}
            aria-hidden={popoverPresence.phase === "closing" ? "true" : undefined}
            onAnimationEnd={popoverPresence.onAnimationEnd}
            onKeyDown={handleNavigationKey}
            style={
              geometry
                ? {
                    left: `${geometry.left}px`,
                    width: `${geometry.width}px`,
                    top: geometry.top !== undefined ? `${geometry.top}px` : undefined,
                    bottom: geometry.bottom !== undefined ? `${geometry.bottom}px` : undefined,
                    maxHeight: `${geometry.maxHeight}px`,
                  }
                : undefined
            }
          >
            {showToolbar && (
              <div className="ai-model-popover-head">
                <div className="ai-model-search-box">
                  <Search size={13} className="ai-model-search-icon" aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    className="ai-model-search-input"
                    placeholder={t("搜索模型名称，如 flash / pro / deepseek…", "Search models, e.g. flash / pro / deepseek…")}
                    aria-label={t("筛选模型列表", "Filter model list")}
                  />
                  {query && (
                    <button
                      type="button"
                      className="ai-model-search-clear"
                      aria-label={t("清空搜索", "Clear search")}
                      onClick={() => {
                        setQuery("");
                        searchInputRef.current?.focus();
                      }}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="ai-model-filter-row" role="tablist" aria-label={t("按可用性筛选", "Filter by availability")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filterMode === "all"}
                    data-active={filterMode === "all" ? "true" : undefined}
                    className="ai-model-filter-chip"
                    onClick={() => setFilterMode("all")}
                  >
                    <span>{t("全部", "All")}</span>
                    <span className="ai-model-filter-count">{counts.all}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filterMode === "usable"}
                    data-active={filterMode === "usable" ? "true" : undefined}
                    className="ai-model-filter-chip"
                    onClick={() => setFilterMode("usable")}
                  >
                    <span className="ai-model-dot" data-tier="usable" aria-hidden="true" />
                    <span>{t("仅看可用", "Usable")}</span>
                    <span className="ai-model-filter-count">{counts.usable}</span>
                  </button>
                  {counts.unavailable > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filterMode === "unavailable"}
                      data-active={filterMode === "unavailable" ? "true" : undefined}
                      className="ai-model-filter-chip"
                      onClick={() => setFilterMode("unavailable")}
                    >
                      <span className="ai-model-dot" data-tier="unavailable" aria-hidden="true" />
                      <span>{t("不可用", "Unavailable")}</span>
                      <span className="ai-model-filter-count">{counts.unavailable}</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            <div
              ref={listRef}
              className="ai-model-list"
              role="listbox"
              aria-label={t("模型列表", "Model list")}
            >
              {groupedSections.length === 0 ? (
                <div className="ai-model-empty">
                  {t("没有匹配的模型，试试清空筛选或切换为「手动输入」。", "No matching models. Clear the filter or switch to manual entry.")}
                </div>
              ) : (
                groupedSections.map((section) => (
                  <div key={section.group} role="group" aria-label={section.label} className="ai-model-group">
                    <div className="ai-model-group-head" data-group={section.group}>
                      <span>{section.label}</span>
                      <span>{section.items.length}</span>
                    </div>
                    {section.items.map((item) => {
                      const idx = runningOptionIdx++;
                      const selected = item.id === value;
                      const isActive = idx === activeIndex;
                      const showDetail = item.tier !== "usable" || item.recommended;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          data-tier={item.tier}
                          data-active={isActive ? "true" : undefined}
                          title={`${item.id} · ${item.statusLabel} — ${item.detail}`}
                          className="ai-model-option"
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => selectModel(item.id)}
                        >
                          <div className="ai-model-option-left">
                            <span className="ai-model-dot" data-tier={item.tier} aria-hidden="true" />
                            <div className="ai-model-option-text">
                              <span className="ai-model-option-id">{item.id}</span>
                              {showDetail && <span className="ai-model-option-detail">{item.detail}</span>}
                            </div>
                          </div>
                          <div className="ai-model-option-right">
                            {item.reasonTag && <span className="ai-model-tag-chip">{item.reasonTag}</span>}
                            <span className="ai-model-status-pill" data-tier={item.tier}>
                              {item.statusLabel}
                            </span>
                            {selected && <Check size={14} className="ai-model-check" aria-hidden="true" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            <div className="ai-model-popover-foot">
              <span className="ai-model-legend">
                <span className="ai-model-legend-item">
                  <span className="ai-model-dot" data-tier="usable" aria-hidden="true" />
                  {t("可用对话", "Usable chat")}
                </span>
                <span className="ai-model-legend-item">
                  <span className="ai-model-dot" data-tier="unavailable" aria-hidden="true" />
                  {t("非对话/失败", "Non-chat / failed")}
                </span>
              </span>
              <span className="ai-model-foot-count">
                {t(`可用 ${counts.usable} / 共 ${counts.all}`, `${counts.usable} usable / ${counts.all}`)}
              </span>
            </div>
          </div>,
          portalTarget,
        )
      : null;

  return (
    <div ref={rootRef} className="ai-model-picker-root">
      {/* Synchronized native select preserves form semantics and automated test hooks */}
      <select
        id={id}
        aria-describedby={ariaDescribedBy}
        aria-hidden="true"
        tabIndex={-1}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => triggerRef.current?.focus()}
        className="ai-model-sr-select"
      >
        {displayModels.map((modelId) => (
          <option key={modelId} value={modelId}>
            {modelId}
          </option>
        ))}
        {hasCustomUnlisted && (
          <option value={value}>
            {value} {t("(当前自定义)", "(current custom model)")}
          </option>
        )}
      </select>

      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={t("选择模型", "Select model")}
        aria-describedby={ariaDescribedBy}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        className="ai-model-trigger"
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) setOpen(true);
            else handleNavigationKey(event);
          } else if (open) {
            handleNavigationKey(event);
          }
        }}
      >
        <span className="ai-model-trigger-main">
          {currentItem && <span className="ai-model-dot" data-tier={currentItem.tier} aria-hidden="true" />}
          <span className="ai-model-trigger-name">
            {currentItem?.id || value || t("未选择模型", "No model selected")}
          </span>
        </span>
        <span className="ai-model-trigger-right">
          {currentItem && (
            <span className="ai-model-status-pill" data-tier={currentItem.tier}>
              {currentItem.statusLabel}
            </span>
          )}
          <ChevronDown size={15} className="ai-model-chevron" aria-hidden="true" />
        </span>
      </button>

      {popoverNode}
    </div>
  );
}
