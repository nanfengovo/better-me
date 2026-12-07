import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Minimize2, Minus, Plus, RotateCcw, SlidersHorizontal } from "lucide-react";
import {
  getResumeLayout,
  resolveResumeTheme,
  type ResumeLayout,
  type ResumeView,
} from "@better-me/core";
import { useUiPreferences } from "../lib/ui-preferences";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import "./resume-layout-quick-controls.css";

/** Standard A4 page height in CSS pixels at 96dpi (297mm ≈ 1122.5px). */
export const A4_PAGE_HEIGHT_PX = 1122.5;

type DensityPresetId = "relaxed" | "standard" | "compact" | "tight";

type DensityPreset = {
  id: DensityPresetId;
  zh: string;
  en: string;
  tag: string;
  layout: Pick<
    Required<ResumeLayout>,
    "bodyFontSize" | "nameFontSize" | "headingFontSize" | "lineHeight" | "sectionSpacing" | "pageMargin"
  >;
};

export const RESUME_DENSITY_PRESETS: DensityPreset[] = [
  {
    id: "relaxed",
    zh: "宽松",
    en: "Airy",
    tag: "10.5pt",
    layout: {
      bodyFontSize: 10.5,
      nameFontSize: 30,
      headingFontSize: 12,
      lineHeight: 1.7,
      sectionSpacing: 26,
      pageMargin: 18,
    },
  },
  {
    id: "standard",
    zh: "标准",
    en: "Standard",
    tag: "10pt",
    layout: {
      bodyFontSize: 10,
      nameFontSize: 28,
      headingFontSize: 11,
      lineHeight: 1.6,
      sectionSpacing: 22,
      pageMargin: 16,
    },
  },
  {
    id: "compact",
    zh: "紧凑",
    en: "Compact",
    tag: "9.5pt",
    layout: {
      bodyFontSize: 9.5,
      nameFontSize: 25,
      headingFontSize: 10.5,
      lineHeight: 1.45,
      sectionSpacing: 16,
      pageMargin: 14,
    },
  },
  {
    id: "tight",
    zh: "极致",
    en: "Tight",
    tag: "8.5pt",
    layout: {
      bodyFontSize: 8.5,
      nameFontSize: 22,
      headingFontSize: 10,
      lineHeight: 1.32,
      sectionSpacing: 12,
      pageMargin: 12,
    },
  },
];

/** Progressive compression ladder: tightens whitespace first, then gradually scales typography. */
const FIT_LADDER: DensityPreset["layout"][] = [
  { bodyFontSize: 10, nameFontSize: 26, headingFontSize: 11, lineHeight: 1.5, sectionSpacing: 18, pageMargin: 14 },
  { bodyFontSize: 9.5, nameFontSize: 25, headingFontSize: 10.5, lineHeight: 1.45, sectionSpacing: 16, pageMargin: 14 },
  { bodyFontSize: 9.5, nameFontSize: 24, headingFontSize: 10.5, lineHeight: 1.4, sectionSpacing: 14, pageMargin: 13 },
  { bodyFontSize: 9, nameFontSize: 23, headingFontSize: 10, lineHeight: 1.38, sectionSpacing: 14, pageMargin: 12 },
  { bodyFontSize: 9, nameFontSize: 22, headingFontSize: 10, lineHeight: 1.32, sectionSpacing: 12, pageMargin: 12 },
  { bodyFontSize: 8.5, nameFontSize: 22, headingFontSize: 10, lineHeight: 1.3, sectionSpacing: 12, pageMargin: 12 },
  { bodyFontSize: 8.5, nameFontSize: 21, headingFontSize: 10, lineHeight: 1.25, sectionSpacing: 12, pageMargin: 12 },
  { bodyFontSize: 8, nameFontSize: 20, headingFontSize: 10, lineHeight: 1.25, sectionSpacing: 12, pageMargin: 12 },
  { bodyFontSize: 8, nameFontSize: 20, headingFontSize: 10, lineHeight: 1.2, sectionSpacing: 12, pageMargin: 12 },
];

type Props = {
  view: ResumeView;
  onViewChange: (next: ResumeView) => void;
  pageCount: number;
  exactPages: number;
  measureHeight: (candidate?: Partial<ResumeLayout>) => number;
};

type SliderField = "bodyFontSize" | "lineHeight" | "sectionSpacing" | "pageMargin";

function roundStep(value: number, step: number): number {
  const factor = Math.round(1 / step);
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function matchesPreset(layout: Required<ResumeLayout>, preset: DensityPreset["layout"]): boolean {
  return (
    Math.abs(layout.bodyFontSize - preset.bodyFontSize) < 0.01 &&
    Math.abs(layout.lineHeight - preset.lineHeight) < 0.01 &&
    Math.abs(layout.sectionSpacing - preset.sectionSpacing) < 0.5 &&
    Math.abs(layout.pageMargin - preset.pageMargin) < 0.5
  );
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

export function ResumeLayoutQuickControls({
  view,
  onViewChange,
  pageCount,
  exactPages,
  measureHeight,
}: Props) {
  const { t } = useUiPreferences();
  const [open, setOpen] = useState(false);
  const popoverPresence = useAnimatedPresence(open, 140);
  const [fitting, setFitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; maxHeight: number; originX: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const fitRunRef = useRef(0);
  const viewRef = useRef(view);
  viewRef.current = view;
  const popoverId = useId();

  const layout = view.themeId ? resolveResumeTheme(view).layout : getResumeLayout(view.layout);
  const defaultLayout = getResumeLayout(undefined);
  const activePreset = RESUME_DENSITY_PRESETS.find((preset) => matchesPreset(layout, preset.layout));
  const isCustomized = !matchesPreset(layout, defaultLayout);

  const applyLayout = useCallback(
    (patch: Partial<ResumeLayout>, clearFeedback = true) => {
      if (clearFeedback) {
        fitRunRef.current += 1;
        setFitting(false);
        setFeedback(null);
      }
      const current = viewRef.current;
      onViewChange({
        ...current,
        layout: { ...current.layout, ...patch },
        updatedAt: new Date().toISOString(),
      });
    },
    [onViewChange],
  );

  const resetToStandard = useCallback(() => {
    const standard = RESUME_DENSITY_PRESETS.find((p) => p.id === "standard")!.layout;
    applyLayout(standard);
  }, [applyLayout]);

  const fitToPages = useCallback(
    async (targetPages: number) => {
      const runId = ++fitRunRef.current;
      setFitting(true);
      setFeedback(null);
      const initialHeight = measureHeight();
      const initialPages = Math.max(1, Math.ceil((initialHeight - 10) / A4_PAGE_HEIGHT_PX));
      if (initialPages <= targetPages) {
        setFitting(false);
        setFeedback(t(`当前已在 ${targetPages} 页以内，无需压缩。`, `Already within ${targetPages} page(s).`));
        return;
      }

      // Probe layout candidates directly on DOM styles without intermediate React state/history commits
      let chosen = FIT_LADDER[FIT_LADDER.length - 1]!;
      let chosenHeight = initialHeight;
      let fitted = false;
      for (const candidate of FIT_LADDER) {
        if (fitRunRef.current !== runId) return;
        chosen = candidate;
        const height = measureHeight(candidate);
        chosenHeight = height;
        const pages = Math.max(1, Math.ceil((height - 10) / A4_PAGE_HEIGHT_PX));
        if (pages <= targetPages) {
          fitted = true;
          break;
        }
      }

      if (fitRunRef.current !== runId) return;
      // Commit the winning layout once in a single state/document update
      applyLayout(chosen, false);
      await nextFrame();
      if (fitRunRef.current !== runId) return;

      if (fitted) {
        setFitting(false);
        setFeedback(
          t(
            `已自动压进 ${targetPages} 页（字号 ${chosen.bodyFontSize}pt · 行距 ${chosen.lineHeight}× · 边距 ${chosen.pageMargin}mm）`,
            `Fitted into ${targetPages} page(s) (${chosen.bodyFontSize}pt · ${chosen.lineHeight}× · ${chosen.pageMargin}mm)`,
          ),
        );
        return;
      }

      const finalHeight = measureHeight(chosen) || chosenHeight;
      const overflowPct = Math.max(1, Math.round(((finalHeight / A4_PAGE_HEIGHT_PX) - targetPages) * 100));
      setFitting(false);
      setFeedback(
        t(
          `已调至可读紧凑极限（${chosen.bodyFontSize}pt / ${chosen.lineHeight}×），仍超出约 ${overflowPct}%，建议精简少量要点。`,
          `Reached readable limit (${chosen.bodyFontSize}pt / ${chosen.lineHeight}×), still ~${overflowPct}% over. Consider trimming a few bullets.`,
        ),
      );
    },
    [applyLayout, measureHeight, t],
  );

  useEffect(() => () => { fitRunRef.current += 1; }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const place = (event?: Event) => {
      if (event?.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(324, Math.max(240, window.innerWidth - 24));
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const top = Math.max(12, Math.min(rect.bottom + 8, Math.max(12, window.innerHeight - 260)));
      const maxHeight = Math.max(180, window.innerHeight - top - 12);
      const triggerCenterX = rect.left + rect.width / 2;
      const originX = Math.max(16, Math.min(width - 16, Math.round(triggerCenterX - left)));
      setCoords((prev) =>
        prev && prev.top === top && prev.left === left && prev.maxHeight === maxHeight && prev.originX === originX
          ? prev
          : { top, left, maxHeight, originX },
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const sliders: {
    field: SliderField;
    label: string;
    min: number;
    max: number;
    step: number;
    unit: string;
    format: (v: number) => string;
  }[] = [
    {
      field: "bodyFontSize",
      label: t("正文字号", "Body font size"),
      min: 8,
      max: 14,
      step: 0.5,
      unit: "pt",
      format: (v) => `${Number(v.toFixed(1))} pt`,
    },
    {
      field: "lineHeight",
      label: t("行间距", "Line height"),
      min: 1.2,
      max: 2,
      step: 0.05,
      unit: "×",
      format: (v) => `${v.toFixed(2)}×`,
    },
    {
      field: "sectionSpacing",
      label: t("分节间距", "Section spacing"),
      min: 12,
      max: 36,
      step: 1,
      unit: "px",
      format: (v) => `${Math.round(v)} px`,
    },
    {
      field: "pageMargin",
      label: t("页面边距", "Page margin"),
      min: 12,
      max: 28,
      step: 1,
      unit: "mm",
      format: (v) => `${Math.round(v)} mm`,
    },
  ];

  // Fractional occupancy of the last A4 page (0–100%).
  const rawTail = exactPages - (pageCount - 1);
  const tailPct = clamp(Math.round(rawTail * 100), 1, 100);
  const meterTone: "good" | "trim" | "neutral" =
    pageCount > 1 && tailPct <= 30
      ? "trim"
      : tailPct >= 72
        ? "good"
        : "neutral";
  const meterBadge =
    pageCount > 1 && tailPct <= 30
      ? t(`末页仅占 ${tailPct}% · 可压缩`, `Last page ${tailPct}% · trimmable`)
      : tailPct >= 72
        ? t(`排版饱满 (${tailPct}%)`, `Well-filled (${tailPct}%)`)
        : t(`末页占 ${tailPct}%`, `Last page ${tailPct}%`);

  const triggerBadge =
    activePreset && activePreset.id !== "standard"
      ? t(activePreset.zh, activePreset.en)
      : isCustomized
        ? `${Number(layout.bodyFontSize.toFixed(1))}pt`
        : `${pageCount}${t("页", "p")}`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="bm-layout-trigger"
        data-customized={isCustomized ? "true" : undefined}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-haspopup="dialog"
        title={t("全局调节简历字号、间距、紧凑度与页数控制", "Adjust resume font size, spacing, density & page fit")}
        onClick={() => setOpen((v) => !v)}
      >
        <SlidersHorizontal size={13} aria-hidden="true" />
        <span>{t("排版控页", "Layout")}</span>
        <span className="bm-layout-trigger-badge">{triggerBadge}</span>
      </button>

      {popoverPresence.mounted &&
        coords &&
        createPortal(
          <div
            ref={popoverRef}
            id={popoverId}
            className="bm-layout-popover no-print"
            data-state={popoverPresence.phase}
            aria-hidden={popoverPresence.phase === "closing" ? "true" : undefined}
            onAnimationEnd={popoverPresence.onAnimationEnd}
            role="dialog"
            aria-label={t("排版与控页调节", "Layout and page fit controls")}
            style={{
              top: coords.top,
              left: coords.left,
              maxHeight: coords.maxHeight,
              transformOrigin: `${coords.originX}px top`,
            }}
          >
            <div className="bm-layout-head">
              <div className="bm-layout-head-title">
                <SlidersHorizontal size={14} aria-hidden="true" />
                <span>{t("排版与控页", "Typography & Page Fit")}</span>
              </div>
              <button
                type="button"
                className="bm-layout-reset"
                disabled={!isCustomized || fitting}
                onClick={resetToStandard}
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>{t("恢复默认", "Reset")}</span>
              </button>
            </div>

            <div className="bm-layout-meter" role="status" aria-live="polite">
              <div className="bm-layout-meter-main">
                <strong>{t(`共 ${pageCount} 页`, `${pageCount} ${pageCount === 1 ? "page" : "pages"}`)}</strong>
                <span>{t(`约 ${exactPages.toFixed(2)} 页`, `~${exactPages.toFixed(2)}p`)}</span>
              </div>
              <span className="bm-layout-meter-pill" data-tone={meterTone}>
                {meterBadge}
              </span>
            </div>

            <div>
              <div className="bm-layout-section-label">
                <span>{t("全局紧凑预设", "Density preset")}</span>
                <span>{activePreset ? t(activePreset.zh, activePreset.en) : t("自定义", "Custom")}</span>
              </div>
              <div className="bm-layout-presets" role="group" aria-label={t("紧凑度预设", "Density presets")}>
                {RESUME_DENSITY_PRESETS.map((preset) => {
                  const pressed = activePreset?.id === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className="bm-layout-preset"
                      aria-pressed={pressed}
                      disabled={fitting}
                      onClick={() => applyLayout(preset.layout)}
                    >
                      <strong>{t(preset.zh, preset.en)}</strong>
                      <span>{preset.tag}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {pageCount > 1 && (
              <div className="bm-layout-autofit-row">
                <button
                  type="button"
                  className="bm-layout-autofit-btn"
                  disabled={fitting}
                  onClick={() => void fitToPages(pageCount - 1)}
                >
                  <Minimize2 size={13} aria-hidden="true" />
                  <span>
                    {fitting
                      ? t("正在测算最佳紧凑度…", "Fitting layout…")
                      : t(`一键压缩到 ${pageCount - 1} 页`, `Fit into ${pageCount - 1} ${pageCount - 1 === 1 ? "page" : "pages"}`)}
                  </span>
                </button>
                {pageCount > 2 && (
                  <button
                    type="button"
                    className="bm-layout-autofit-btn bm-layout-autofit-secondary"
                    disabled={fitting}
                    onClick={() => void fitToPages(1)}
                    title={t("尝试压缩为单页简历", "Try fitting onto a single page")}
                  >
                    {t("压到 1 页", "Fit 1p")}
                  </button>
                )}
              </div>
            )}

            {feedback && (
              <p className="bm-layout-feedback" role="status">
                {feedback}
              </p>
            )}

            <div className="bm-layout-sliders">
              {sliders.map(({ field, label, min, max, step, format }) => {
                const value = layout[field];
                const stepBy = (delta: number) => {
                  const next = clamp(roundStep(value + delta, step), min, max);
                  applyLayout({ [field]: next });
                };
                return (
                  <div className="bm-layout-slider-row" key={field}>
                    <div className="bm-layout-slider-head">
                      <label htmlFor={`${popoverId}-${field}`}>{label}</label>
                      <output htmlFor={`${popoverId}-${field}`}>{format(value)}</output>
                    </div>
                    <div className="bm-layout-slider-track">
                      <button
                        type="button"
                        className="bm-layout-step-btn"
                        aria-label={t(`减小${label}`, `Decrease ${label}`)}
                        disabled={fitting || value <= min}
                        onClick={() => stepBy(-step)}
                      >
                        <Minus size={11} aria-hidden="true" />
                      </button>
                      <input
                        id={`${popoverId}-${field}`}
                        type="range"
                        min={min}
                        max={max}
                        step={step}
                        value={value}
                        disabled={fitting}
                        onChange={(event) => applyLayout({ [field]: Number(event.target.value) })}
                      />
                      <button
                        type="button"
                        className="bm-layout-step-btn"
                        aria-label={t(`增大${label}`, `Increase ${label}`)}
                        disabled={fitting || value >= max}
                        onClick={() => stepBy(step)}
                      >
                        <Plus size={11} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="bm-layout-foot">
              <span>{t("实时生效并同步至 PDF 导出", "Live preview & synced to PDF export")}</span>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
