/** @jsxRuntime automatic */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search, Sparkles, X } from "lucide-react";
import { useUiPreferences, type UiLocale } from "../lib/ui-preferences";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import {
  RESUME_TEMPLATES,
  SIGNATURE_TEMPLATE_IDS,
  TEMPLATE_SOURCES,
  getResumeTemplate,
  getTemplateUiMetadata,
  type ResumeTemplateId,
  type TemplateSourceId,
} from "./template-catalog";
import { TemplateThumbnail } from "./TemplateThumbnail";
import "./template-gallery.css";
import "./resume-template-picker.css";

type LayoutCategory = "all" | "signature" | "single" | "two-column" | "rail" | "ats" | "compact" | "serif";

interface TemplateDescriptor {
  id: ResumeTemplateId;
  source: TemplateSourceId;
  sourceLabel: string;
  name: string;
  description: string;
  tag: string;
  accentColor: string;
  fontFamily: "sans" | "serif" | "mono";
  fontLabel: string;
  layoutType: Exclude<LayoutCategory, "all" | "serif">;
  layoutLabel: string;
  usageRestriction?: string;
  searchText: string;
}

function classifyLayout(
  id: string,
  tag: string,
  description: string,
  enDescription: string,
  t: (zh: string, en: string) => string,
): { layoutType: Exclude<LayoutCategory, "all" | "serif">; layoutLabel: string } {
  if (SIGNATURE_TEMPLATE_IDS.has(id)) {
    return { layoutType: "signature", layoutLabel: t("特色创意", "Signature") };
  }
  const combined = `${id} ${tag} ${description} ${enDescription}`.toLowerCase();
  if (/(?:en-ats|\bats\b|纯文本|engineeringresumes|sb2nov|harvard)/.test(combined)) {
    return { layoutType: "ats", layoutLabel: t("ATS 单栏", "ATS single") };
  }
  if (/(?:双栏|侧栏|窄栏|左岸|two-column|sidebar|deedy|left bank|executive-slate|photo-strip)/.test(combined)) {
    return { layoutType: "two-column", layoutLabel: t("双栏布局", "Two-column") };
  }
  if (/(?:侧标|日期侧轨|侧轨|date rail|marginal|editorial|moderncv|newfuture|timeline|时间线)/.test(combined)) {
    return { layoutType: "rail", layoutLabel: t("侧标 / 轨线", "Side rail") };
  }
  if (/(?:紧凑|高密度|精练|compact|dense)/.test(combined)) {
    return { layoutType: "compact", layoutLabel: t("紧凑高密", "Compact") };
  }
  return { layoutType: "single", layoutLabel: t("经典单栏", "Single column") };
}

function fontFamilyLabel(font: "sans" | "serif" | "mono", t: (zh: string, en: string) => string): string {
  if (font === "serif") return t("衬线体", "Serif");
  if (font === "mono") return t("等宽体", "Mono");
  return t("无衬线", "Sans");
}

interface PopoverGeometry {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  side: "bottom" | "top";
  maxHeight: number;
}

export function ResumeTemplatePicker({
  id = "resume-template",
  value,
  onChange,
  disabled = false,
}: {
  id?: string;
  value: ResumeTemplateId;
  onChange: (nextId: ResumeTemplateId) => void;
  disabled?: boolean;
}) {
  const { locale, t } = useUiPreferences();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<TemplateSourceId | "all">("all");
  const [layoutFilter, setLayoutFilter] = useState<LayoutCategory>("all");
  const [previewId, setPreviewId] = useState<ResumeTemplateId>(value);
  const [activeIndex, setActiveIndex] = useState(0);
  const [geometry, setGeometry] = useState<PopoverGeometry | null>(null);
  const popoverPresence = useAnimatedPresence(open, 140);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listScrollingRef = useRef(false);
  const listScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listboxId = useId();

  const sourceMap = useMemo(
    () => new Map<TemplateSourceId, string>(TEMPLATE_SOURCES.map((source) => [source.id, source[locale]])),
    [locale],
  );

  const descriptors = useMemo<TemplateDescriptor[]>(() => {
    return RESUME_TEMPLATES.map((tpl) => {
      const meta = getTemplateUiMetadata(tpl.id, locale);
      const { layoutType, layoutLabel } = classifyLayout(tpl.id, meta.tag, tpl.description, tpl.en.description, t);
      const fontLabel = fontFamilyLabel(tpl.recommended.fontFamily, t);
      const sourceLabel = sourceMap.get(tpl.source) ?? tpl.source;
      const restriction = "usageRestriction" in tpl && tpl.usageRestriction ? tpl.usageRestriction[locale] : undefined;
      return {
        id: tpl.id,
        source: tpl.source,
        sourceLabel,
        name: meta.name,
        description: meta.description,
        tag: meta.tag,
        accentColor: tpl.recommended.accentColor,
        fontFamily: tpl.recommended.fontFamily,
        fontLabel,
        layoutType,
        layoutLabel,
        usageRestriction: restriction,
        searchText: `${tpl.id} ${tpl.name} ${tpl.en.name} ${tpl.tag} ${tpl.en.tag} ${tpl.description} ${tpl.en.description} ${sourceLabel} ${layoutLabel} ${fontLabel}`.toLowerCase(),
      };
    });
  }, [locale, sourceMap, t]);

  const descriptorById = useMemo(
    () => new Map<ResumeTemplateId, TemplateDescriptor>(descriptors.map((item) => [item.id, item])),
    [descriptors],
  );

  const currentDescriptor = descriptorById.get(value) ?? descriptors[0]!;
  const previewDescriptor = descriptorById.get(previewId) ?? currentDescriptor;

  const filteredDescriptors = useMemo(() => {
    const q = query.trim().toLowerCase();
    return descriptors.filter((item) => {
      if (sourceFilter !== "all" && item.source !== sourceFilter) return false;
      if (layoutFilter === "serif" && item.fontFamily !== "serif") return false;
      if (layoutFilter !== "all" && layoutFilter !== "serif" && item.layoutType !== layoutFilter) return false;
      if (q && !item.searchText.includes(q)) return false;
      return true;
    });
  }, [descriptors, sourceFilter, layoutFilter, query]);

  const groupedSections = useMemo(() => {
    return TEMPLATE_SOURCES.map((source) => ({
      id: source.id,
      label: source[locale],
      items: filteredDescriptors.filter((item) => item.source === source.id),
    })).filter((section) => section.items.length > 0);
  }, [filteredDescriptors, locale]);

  const flatVisible = useMemo(
    () => groupedSections.flatMap((section) => section.items),
    [groupedSections],
  );

  // Sync preview & reset filters on open/close
  useEffect(() => {
    if (open) {
      setPreviewId(value);
      const selectedIdx = flatVisible.findIndex((item) => item.id === value);
      setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
      const run = () => {
        searchRef.current?.focus({ preventScroll: true });
        listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
      };
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        const frame = window.requestAnimationFrame(run);
        return () => window.cancelAnimationFrame(frame);
      }
      const timer = setTimeout(run, 0);
      return () => clearTimeout(timer);
    } else {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      setQuery("");
      setSourceFilter("all");
      setLayoutFilter("all");
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    if (flatVisible.length === 0) {
      setActiveIndex(0);
      return;
    }
    const existing = flatVisible.findIndex((item) => item.id === previewId);
    if (existing >= 0) {
      setActiveIndex(existing);
    } else {
      setActiveIndex(0);
      setPreviewId(flatVisible[0]!.id);
    }
  }, [open, flatVisible, previewId]);

  useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    if (listScrollTimerRef.current) clearTimeout(listScrollTimerRef.current);
  }, []);

  // Viewport-aware floating geometry
  useLayoutEffect(() => {
    if (!open || typeof window === "undefined") return;
    const updatePosition = (event?: Event) => {
      if (event?.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const viewportW = window.innerWidth || 0;
      const viewportH = window.innerHeight || 0;
      if (viewportW <= 0 || viewportH <= 0) return;

      const margin = 12;
      const preferredWidth = Math.min(680, viewportW - margin * 2);
      const left = Math.max(margin, Math.min(rect.left, viewportW - preferredWidth - margin));
      const spaceBelow = viewportH - rect.bottom - margin;
      const spaceAbove = rect.top - margin;
      const openUp = spaceBelow < 320 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(280, Math.min(520, Math.floor(openUp ? spaceAbove : spaceBelow)));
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
  }, [open]);

  // Outside click + Escape handling
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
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
  }, [open]);

  const applyTemplate = (nextId: ResumeTemplateId) => {
    onChange(nextId);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleListScroll = () => {
    listScrollingRef.current = true;
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (listScrollTimerRef.current) clearTimeout(listScrollTimerRef.current);
    listScrollTimerRef.current = setTimeout(() => {
      listScrollTimerRef.current = null;
      listScrollingRef.current = false;
    }, 120);
  };

  const schedulePreview = (nextId: ResumeTemplateId, idx: number) => {
    if (listScrollingRef.current) return;
    setActiveIndex(idx);
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => {
      setPreviewId(nextId);
    }, 55);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (!flatVisible.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const nextIdx =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? flatVisible.length - 1
            : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + flatVisible.length) % flatVisible.length;
      const nextItem = flatVisible[nextIdx];
      if (!nextItem) return;
      setActiveIndex(nextIdx);
      setPreviewId(nextItem.id);
      listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[nextIdx]?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = flatVisible[activeIndex];
      if (item) applyTemplate(item.id);
    }
  };

  const layoutFilters: Array<{ id: LayoutCategory; label: string }> = [
    { id: "all", label: t("全部排版", "All layouts") },
    { id: "signature", label: t("特色创意", "Signature") },
    { id: "single", label: t("经典单栏", "Single") },
    { id: "two-column", label: t("双栏", "Two-col") },
    { id: "rail", label: t("侧标 / 轨线", "Side rail") },
    { id: "ats", label: t("ATS 友好", "ATS") },
    { id: "compact", label: t("紧凑", "Compact") },
    { id: "serif", label: t("衬线风", "Serif") },
  ];

  const portalTarget = typeof document !== "undefined" ? document.body : null;
  let runningIdx = 0;

  const popoverNode =
    popoverPresence.mounted && portalTarget
      ? createPortal(
          <div
            ref={popoverRef}
            id={listboxId}
            className="rtp-popover"
            data-side={geometry?.side ?? "bottom"}
            data-state={popoverPresence.phase}
            aria-hidden={popoverPresence.phase === "closing" ? "true" : undefined}
            onAnimationEnd={popoverPresence.onAnimationEnd}
            onKeyDown={handleKeyDown}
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
            <div className="rtp-head">
              <div className="rtp-search-row">
                <div className="rtp-search-box">
                  <Search size={13} className="rtp-search-icon" aria-hidden="true" />
                  <input
                    ref={searchRef}
                    type="text"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    className="rtp-search-input"
                    placeholder={t(
                      `搜索 ${RESUME_TEMPLATES.length} 套模板：如 双栏 / ATS / 衬线 / RenderCV / 极简…`,
                      `Search ${RESUME_TEMPLATES.length} templates: two-column, ATS, serif, RenderCV…`,
                    )}
                    aria-label={t("搜索简历模板", "Search resume templates")}
                  />
                  {query && (
                    <button
                      type="button"
                      className="rtp-search-clear"
                      aria-label={t("清空模板搜索", "Clear template search")}
                      onClick={() => {
                        setQuery("");
                        searchRef.current?.focus();
                      }}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
                <span className="rtp-count-badge">
                  {t(`${flatVisible.length} / ${RESUME_TEMPLATES.length} 套`, `${flatVisible.length} / ${RESUME_TEMPLATES.length}`)}
                </span>
              </div>

              <div className="rtp-filter-bar">
                <div className="rtp-chip-strip" role="tablist" aria-label={t("按模板来源筛选", "Filter by template source")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sourceFilter === "all"}
                    data-active={sourceFilter === "all" ? "true" : undefined}
                    className="rtp-chip"
                    onClick={() => setSourceFilter("all")}
                  >
                    {t("全部来源", "All")}
                  </button>
                  {TEMPLATE_SOURCES.map((source) => (
                    <button
                      key={source.id}
                      type="button"
                      role="tab"
                      aria-selected={sourceFilter === source.id}
                      data-active={sourceFilter === source.id ? "true" : undefined}
                      className="rtp-chip"
                      onClick={() => setSourceFilter(source.id)}
                    >
                      {source[locale]}
                    </button>
                  ))}
                </div>

                <div className="rtp-chip-strip rtp-layout-strip" role="group" aria-label={t("按排版风格筛选", "Filter by layout style")}>
                  {layoutFilters.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={layoutFilter === item.id}
                      data-active={layoutFilter === item.id ? "true" : undefined}
                      className="rtp-chip rtp-chip-subtle"
                      onClick={() => setLayoutFilter(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="rtp-body">
              <div ref={listRef} onScroll={handleListScroll} className="rtp-list" role="listbox" aria-label={t("简历模板列表", "Resume template list")}>
                {groupedSections.length === 0 ? (
                  <div className="rtp-empty">
                    {t("没有找到匹配的模板，试试放宽排版筛选或清空关键词。", "No templates match this filter. Try clearing the search or layout filter.")}
                  </div>
                ) : (
                  groupedSections.map((section) => (
                    <div key={section.id} role="group" aria-label={section.label} className="rtp-group">
                      <div className="rtp-group-head">
                        <span>{section.label}</span>
                        <span className="rtp-group-count">{section.items.length}</span>
                      </div>
                      {section.items.map((item) => {
                        const idx = runningIdx++;
                        const selected = item.id === value;
                        const active = idx === activeIndex;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            data-active={active ? "true" : undefined}
                            className="rtp-option"
                            onMouseEnter={() => schedulePreview(item.id, idx)}
                            onFocus={() => {
                              setActiveIndex(idx);
                              setPreviewId(item.id);
                            }}
                            onClick={() => applyTemplate(item.id)}
                          >
                            <div className="rtp-option-top">
                              <span className="rtp-option-title">
                                <span
                                  className="rtp-swatch"
                                  style={{ backgroundColor: item.accentColor }}
                                  aria-hidden="true"
                                />
                                <span className="rtp-option-name">{item.name}</span>
                              </span>
                              <span className="rtp-option-right">
                                <span className="rtp-tag-pill">{item.tag}</span>
                                {selected && <Check size={13} className="rtp-check" aria-hidden="true" />}
                              </span>
                            </div>
                            <div className="rtp-option-meta">
                              <span className="rtp-meta-badge">{item.layoutLabel}</span>
                              <span className="rtp-meta-badge">{item.fontLabel}</span>
                              <span className="rtp-option-desc">{item.description}</span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>

              <aside className="rtp-preview-pane" aria-label={t("模板样式与排版预览", "Template visual and layout preview")}>
                <div className="rtp-preview-stage">
                  <TemplateThumbnail id={previewDescriptor.id} locale={locale as UiLocale} />
                </div>
                <div className="rtp-preview-info">
                  <div className="rtp-preview-head">
                    <strong>{previewDescriptor.name}</strong>
                    <span className="rtp-source-pill">{previewDescriptor.sourceLabel}</span>
                  </div>
                  <p className="rtp-preview-desc">{previewDescriptor.description}</p>
                  <dl className="rtp-spec-grid">
                    <div>
                      <dt>{t("排版结构", "Layout")}</dt>
                      <dd>{previewDescriptor.layoutLabel}</dd>
                    </div>
                    <div>
                      <dt>{t("默认字体", "Typeface")}</dt>
                      <dd>{previewDescriptor.fontLabel}</dd>
                    </div>
                    <div>
                      <dt>{t("主色方案", "Accent")}</dt>
                      <dd className="rtp-spec-color">
                        <span
                          className="rtp-swatch"
                          style={{ backgroundColor: previewDescriptor.accentColor }}
                          aria-hidden="true"
                        />
                        <code>{previewDescriptor.accentColor}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>{t("适用场景", "Best for")}</dt>
                      <dd>{previewDescriptor.tag}</dd>
                    </div>
                  </dl>
                  {previewDescriptor.usageRestriction && (
                    <p className="rtp-preview-restriction">{previewDescriptor.usageRestriction}</p>
                  )}
                  <button
                    type="button"
                    className="rtp-apply-btn"
                    disabled={previewDescriptor.id === value}
                    onClick={() => applyTemplate(previewDescriptor.id)}
                  >
                    {previewDescriptor.id === value ? (
                      <>
                        <Check size={13} aria-hidden="true" />
                        <span>{t("当前已选用", "Currently active")}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles size={13} aria-hidden="true" />
                        <span>{t("使用此模板", "Apply template")}</span>
                      </>
                    )}
                  </button>
                </div>
              </aside>
            </div>
          </div>,
          portalTarget,
        )
      : null;

  // Keep trigger textContent strictly equal to the localized template name.
  const triggerAccent = getResumeTemplate(value).recommended.accentColor;

  return (
    <div ref={rootRef} className="bm-select-wrap rtp-wrap">
      <button
        id={id}
        ref={triggerRef}
        type="button"
        role="combobox"
        className="bm-select-trigger rtp-trigger"
        data-appearance="control"
        data-value={value}
        aria-label={t("选择简历模板", "Select resume template")}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) setOpen(true);
            else handleKeyDown(event);
          }
        }}
      >
        <span className="rtp-swatch" style={{ backgroundColor: triggerAccent }} aria-hidden="true" />
        <span className="bm-select-label">{currentDescriptor.name}</span>
        <ChevronDown size={13} className="bm-select-chevron" aria-hidden="true" />
      </button>
      {popoverNode}
    </div>
  );
}
