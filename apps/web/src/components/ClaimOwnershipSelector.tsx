/** @jsxRuntime automatic */
import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Code2, Layers, Sparkles, Users } from "lucide-react";
import type { FactOwnership } from "@better-me/core";
import { useUiPreferences } from "../lib/ui-preferences";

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
    shortZh: "L1 · 独立手写",
    shortEn: "L1 · Hand-coded",
    titleZh: "L1 · 独立手写 / 生产在用",
    titleEn: "L1 · Hand-coded in production",
    descZh: "可用「独立设计并开发 / 落地 / 稳定支撑」，可深挖代码细节",
    descEn: "Personally built & shipped; strong ownership verbs allowed",
    tone: "emerald",
    icon: Code2,
  },
  {
    id: "team-slice",
    shortZh: "L2 · 团队切片",
    shortEn: "L2 · Team slice",
    titleZh: "L2 · 团队成果中的个人切片",
    titleEn: "L2 · Personal slice in team work",
    descZh: "明确区分团队整体结果与本人负责环节，不越界揽功",
    descEn: "Separates team outcomes from your concrete engineering slice",
    tone: "amber",
    icon: Users,
  },
  {
    id: "ai-assisted-spec",
    shortZh: "L3 · Spec-Driven AI",
    shortEn: "L3 · Spec-Driven AI",
    titleZh: "L3 · Spec-Driven AI 架构主导",
    titleEn: "L3 · Spec-Driven AI-assisted",
    descZh: "聚焦产品架构、数据模型、安全边界与验收，不夸大底层手写",
    descEn: "Architecture, data model & verification owned with AI coding agents",
    tone: "sky",
    icon: Sparkles,
  },
];

function triggerToneClass(tone: OwnershipOption["tone"], isOpen: boolean, isDark: boolean): string {
  if (isOpen) {
    return isDark
      ? "border-teal-400/70 ring-2 ring-teal-500/20 bg-teal-500/15 text-teal-200"
      : "border-teal-500 ring-2 ring-teal-500/15 bg-teal-50/80 text-teal-900";
  }
  if (tone === "emerald") {
    return isDark
      ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200 hover:border-emerald-400/60 hover:bg-emerald-500/18"
      : "border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:border-emerald-300 hover:bg-emerald-50";
  }
  if (tone === "amber") {
    return isDark
      ? "border-amber-500/35 bg-amber-500/12 text-amber-200 hover:border-amber-400/60 hover:bg-amber-500/18"
      : "border-amber-200 bg-amber-50/75 text-amber-900 hover:border-amber-300 hover:bg-amber-50";
  }
  if (tone === "sky") {
    return isDark
      ? "border-sky-500/35 bg-sky-500/12 text-sky-200 hover:border-sky-400/60 hover:bg-sky-500/18"
      : "border-sky-200 bg-sky-50/75 text-sky-900 hover:border-sky-300 hover:bg-sky-50";
  }
  return isDark
    ? "border-white/12 bg-[#27282f] text-slate-300 hover:border-teal-400/45 hover:bg-[#2e3038] hover:text-slate-100"
    : "border-slate-200 bg-white text-slate-700 hover:border-teal-400/70 hover:bg-slate-50 hover:text-slate-900";
}

function iconAccentClass(tone: OwnershipOption["tone"], isDark: boolean): string {
  if (tone === "emerald") return isDark ? "text-emerald-400" : "text-emerald-600";
  if (tone === "amber") return isDark ? "text-amber-400" : "text-amber-600";
  if (tone === "sky") return isDark ? "text-sky-400" : "text-sky-600";
  return isDark ? "text-slate-400" : "text-slate-400";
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
  const { t, theme } = useUiPreferences();
  const isDark = theme === "dark";
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("touchstart", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("touchstart", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const effectiveId = value ?? "default";
  const activeOption = OWNERSHIP_OPTIONS.find((opt) => opt.id === effectiveId) ?? OWNERSHIP_OPTIONS[0]!;
  const inheritedOption = inheritedValue ? OWNERSHIP_OPTIONS.find((opt) => opt.id === inheritedValue) : undefined;
  const ActiveIcon = activeOption.icon;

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
  };

  return (
    <div className={`relative ${fullWidth ? "block w-full" : "inline-block"} text-left`} ref={containerRef}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listboxId : undefined}
        aria-label={ariaLabel ?? t("选择贡献归属度", "Select contribution ownership")}
        className={`agent-btn-press group inline-flex ${fullWidth ? "w-full justify-between" : ""} items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-all duration-150 cursor-pointer shadow-2xs select-none disabled:opacity-50 ${triggerToneClass(
          value ? activeOption.tone : inheritedOption ? inheritedOption.tone : "neutral",
          isOpen,
          isDark,
        )}`}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <ActiveIcon
            size={12}
            className={`shrink-0 ${iconAccentClass(value ? activeOption.tone : inheritedOption ? inheritedOption.tone : "neutral", isDark)}`}
            aria-hidden="true"
          />
          <span className="truncate tracking-tight">{triggerLabel}</span>
        </span>
        <ChevronDown
          size={12}
          className={`shrink-0 transition-transform duration-200 ${
            isOpen
              ? "rotate-180 text-teal-500"
              : isDark
                ? "text-slate-400 group-hover:text-teal-300"
                : "text-slate-400 group-hover:text-teal-600"
          }`}
          aria-hidden="true"
        />
      </button>

      {isOpen && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel ?? t("贡献归属度选项", "Ownership level options")}
          className={`absolute left-0 mt-1.5 w-72 rounded-xl border p-1.5 shadow-xl z-50 space-y-1 text-xs animate-in fade-in zoom-in-95 duration-100 ${
            isDark
              ? "border-white/12 bg-[#23252d] text-slate-100 shadow-black/50"
              : "border-slate-200 bg-white text-slate-800 shadow-slate-900/12"
          }`}
        >
          <div className={`px-2 py-1 text-[10px] font-semibold tracking-wide ${isDark ? "text-slate-400" : "text-slate-500"}`}>
            {t("三档贡献归属度 · 校准 Agent 改写动词上限", "Ownership calibration · guides Agent verb strength")}
          </div>
          {OWNERSHIP_OPTIONS.map((opt) => {
            const isSelected = effectiveId === opt.id;
            const OptIcon = opt.icon;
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
                onClick={() => handleSelect(opt.id)}
                className={`w-full flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition cursor-pointer ${
                  isSelected
                    ? isDark
                      ? "border-teal-500/45 bg-teal-500/15 text-teal-100"
                      : "border-teal-300 bg-teal-50/80 text-teal-950"
                    : isDark
                      ? "border-transparent hover:bg-white/[0.06] text-slate-200"
                      : "border-transparent hover:bg-slate-50 text-slate-700"
                }`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <OptIcon size={13} className={`mt-0.5 shrink-0 ${iconAccentClass(opt.tone, isDark)}`} aria-hidden="true" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold leading-snug">{label}</div>
                    <p className={`text-[10.5px] leading-relaxed ${isDark ? "text-slate-400" : "text-slate-500"}`}>
                      {t(opt.descZh, opt.descEn)}
                    </p>
                  </div>
                </div>
                {isSelected && <Check size={13} className={`mt-0.5 shrink-0 ${isDark ? "text-teal-300" : "text-teal-600"}`} aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
