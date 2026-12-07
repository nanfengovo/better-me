/** @jsxRuntime automatic */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Code2, Layers, Sparkles, Users } from "lucide-react";
import type { FactOwnership } from "@better-me/core";
import { useUiPreferences } from "../lib/ui-preferences";
import "./claim-ownership-selector.css";

export interface ClaimOwnershipSelectorProps {
  value?: FactOwnership;
  inheritedValue?: FactOwnership;
  onChange: (nextOwnership: FactOwnership | undefined) => void;
  ariaLabel?: string;
  disabled?: boolean;
  fullWidth?: boolean;
  mode?: "claim" | "experience";
}

interface OwnershipOption {
  id: FactOwnership | "default";
  tier?: "L1" | "L2" | "L3";
  shortZh: string;
  shortEn: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  tone: "neutral" | "emerald" | "amber" | "sky";
  icon: typeof Layers;
}

const OWNERSHIP_OPTIONS: OwnershipOption[] = [
  {
    id: "default",
    shortZh: "默认",
    shortEn: "Auto",
    titleZh: "默认 / 自动识别",
    titleEn: "Default / Auto",
    descZh: "保留原文职责边界，不单独覆写归属等级",
    descEn: "Keep original wording scope without overriding ownership",
    tone: "neutral",
    icon: Layers,
  },
  {
    id: "hand-coded",
    tier: "L1",
    shortZh: "L1 · 独立手写",
    shortEn: "L1 · Hand-coded",
    titleZh: "独立手写 / 生产在用",
    titleEn: "Hand-coded in production",
    descZh: "可用「独立设计并开发 / 落地 / 稳定支撑」，可深挖代码细节",
    descEn: "Personally built & shipped; strong ownership verbs allowed",
    tone: "emerald",
    icon: Code2,
  },
  {
    id: "team-slice",
    tier: "L2",
    shortZh: "L2 · 团队切片",
    shortEn: "L2 · Team slice",
    titleZh: "团队成果中的个人切片",
    titleEn: "Personal slice in team work",
    descZh: "明确区分团队整体结果与本人负责环节，不越界揽功",
    descEn: "Separates team outcomes from your concrete engineering slice",
    tone: "amber",
    icon: Users,
  },
  {
    id: "ai-assisted-spec",
    tier: "L3",
    shortZh: "L3 · Spec-Driven AI",
    shortEn: "L3 · Spec-Driven AI",
    titleZh: "Spec-Driven AI 架构主导",
    titleEn: "Spec-Driven AI-assisted",
    descZh: "聚焦产品架构、数据模型、安全边界与验收，不夸大底层手写",
    descEn: "Architecture, data model & verification owned with AI coding agents",
    tone: "sky",
    icon: Sparkles,
  },
];

interface PopoverGeometry {
  side: "bottom" | "top";
  style: CSSProperties;
}

export function ClaimOwnershipSelector({
  value,
  inheritedValue,
  onChange,
  ariaLabel,
  disabled = false,
  fullWidth = false,
  mode = "claim",
}: ClaimOwnershipSelectorProps) {
  const { t } = useUiPreferences();
  const [isOpen, setIsOpen] = useState(false);
  const [geometry, setGeometry] = useState<PopoverGeometry>({
    side: "bottom",
    style: { top: 0, left: 0, width: 380, maxHeight: 440 },
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const updateGeometry = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === "undefined") return;
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth || 1024;
    const viewportH = window.innerHeight || 768;

    // Close cleanly if the trigger scrolls completely out of the visible viewport.
    if (rect.width > 0 && rect.height > 0 && (rect.bottom < 0 || rect.top > viewportH)) {
      setIsOpen(false);
      return;
    }

    const margin = 10;
    const width = Math.min(380, Math.max(260, viewportW - margin * 2));
    const clampedLeft = Math.max(margin, Math.min(rect.left, viewportW - width - margin));
    const spaceBelow = viewportH - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const preferTop = spaceBelow < 290 && spaceAbove > spaceBelow;

    if (preferTop) {
      setGeometry({
        side: "top",
        style: {
          left: `${Math.round(clampedLeft)}px`,
          bottom: `${Math.round(viewportH - rect.top + 6)}px`,
          width: `${Math.round(width)}px`,
          maxHeight: `${Math.max(180, Math.min(440, Math.floor(spaceAbove)))}px`,
        },
      });
    } else {
      setGeometry({
        side: "bottom",
        style: {
          left: `${Math.round(clampedLeft)}px`,
          top: `${Math.round(rect.bottom + 6)}px`,
          width: `${Math.round(width)}px`,
          maxHeight: `${Math.max(180, Math.min(440, Math.floor(spaceBelow)))}px`,
        },
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updateGeometry();
    const handleReposition = () => updateGeometry();
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);
    return () => {
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
    };
  }, [isOpen, updateGeometry]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setIsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("touchstart", handleOutside);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("touchstart", handleOutside);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen]);

  const focusOption = useCallback((edge: "first" | "last" | "selected") => {
    requestAnimationFrame(() => {
      const items = Array.from(
        popoverRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [],
      );
      if (!items.length) return;
      if (edge === "last") items[items.length - 1]?.focus();
      else if (edge === "selected") (items.find((el) => el.getAttribute("aria-selected") === "true") ?? items[0])?.focus();
      else items[0]?.focus();
    });
  }, []);

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(
      popoverRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [],
    );
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : (idx + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  const effectiveId = value ?? "default";
  const activeOption = OWNERSHIP_OPTIONS.find((opt) => opt.id === effectiveId) ?? OWNERSHIP_OPTIONS[0]!;
  const inheritedOption = inheritedValue ? OWNERSHIP_OPTIONS.find((opt) => opt.id === inheritedValue) : undefined;
  const ActiveIcon = activeOption.icon;
  const displayTone: OwnershipOption["tone"] = value ? activeOption.tone : inheritedOption ? inheritedOption.tone : "neutral";

  const triggerLabel =
    value !== undefined
      ? t(activeOption.shortZh, activeOption.shortEn)
      : mode === "claim" && inheritedOption
        ? t(`继承 · ${inheritedOption.shortZh}`, `Inherit · ${inheritedOption.shortEn}`)
        : mode === "experience"
          ? t("归属度 · 按要点校准", "Ownership · Per bullet")
          : t("归属度 · 默认", "Ownership · Auto");

  const handleSelect = (optionId: OwnershipOption["id"]) => {
    onChange(optionId === "default" ? undefined : optionId);
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  const popoverNode = isOpen ? (
    <div
      ref={popoverRef}
      id={listboxId}
      role="listbox"
      data-side={geometry.side}
      style={geometry.style}
      aria-label={ariaLabel ?? t("贡献归属度选项", "Ownership level options")}
      className="claim-ownership-popover"
      onKeyDown={handleListKeyDown}
    >
      <div className="claim-ownership-head">
        <span className="claim-ownership-head-title">{t("三档贡献归属度", "Ownership calibration")}</span>
        <span className="claim-ownership-head-hint">{t("校准 Agent 改写动词上限", "Guides Agent verb strength")}</span>
      </div>
      <div className="claim-ownership-list">
        {OWNERSHIP_OPTIONS.map((opt) => {
          const isSelected = effectiveId === opt.id;
          const OptIcon = opt.icon;
          const optionTone: OwnershipOption["tone"] =
            opt.id === "default" && mode === "claim" && inheritedOption ? inheritedOption.tone : opt.tone;
          const tierBadge = opt.tier;
          const label =
            opt.id === "default" && mode === "claim" && inheritedOption
              ? t(`继承经历归属（${inheritedOption.shortZh}）`, `Inherit (${inheritedOption.shortEn})`)
              : t(opt.titleZh, opt.titleEn);

          return (
            <button
              key={opt.id}
              type="button"
              role="option"
              aria-selected={isSelected}
              data-tone={optionTone}
              onClick={() => handleSelect(opt.id)}
              className="claim-ownership-option"
            >
              <div className="claim-ownership-option-body">
                <span className="claim-ownership-icon-well" data-tone={optionTone} aria-hidden="true">
                  <OptIcon size={14} strokeWidth={2} />
                </span>
                <div className="claim-ownership-copy">
                  <div className="claim-ownership-title-row">
                    {tierBadge && (
                      <span className="claim-ownership-tier" data-tone={optionTone}>
                        {tierBadge}
                      </span>
                    )}
                    <span className="claim-ownership-title">{label}</span>
                  </div>
                  <p className="claim-ownership-desc">{t(opt.descZh, opt.descEn)}</p>
                </div>
              </div>
              {isSelected && (
                <span className="claim-ownership-check" data-tone={optionTone} aria-hidden="true">
                  <Check size={11} strokeWidth={2.6} />
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <div className={`claim-ownership-root ${fullWidth ? "is-full-width" : ""}`} ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-tone={displayTone}
        data-open={isOpen || undefined}
        onClick={(event) => {
          const next = !isOpen;
          setIsOpen(next);
          if (next && event.detail === 0) focusOption("selected");
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setIsOpen(true);
            focusOption(event.key === "ArrowUp" ? "last" : "first");
          }
        }}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listboxId : undefined}
        aria-label={ariaLabel ?? t("选择贡献归属度", "Select contribution ownership")}
        className="agent-btn-press claim-ownership-trigger"
      >
        <span className="claim-ownership-trigger-main">
          <ActiveIcon size={12} className="claim-ownership-icon shrink-0" data-tone={displayTone} aria-hidden="true" />
          <span className="claim-ownership-trigger-label">{triggerLabel}</span>
        </span>
        <ChevronDown size={12} className="claim-ownership-chevron" aria-hidden="true" />
      </button>

      {popoverNode && (typeof document !== "undefined" && document.body ? createPortal(popoverNode, document.body) : popoverNode)}
    </div>
  );
}
