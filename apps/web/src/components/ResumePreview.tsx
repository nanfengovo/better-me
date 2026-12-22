import { downloadResumeMarkdown } from "../lib/resume-markdown-download";
import { useUiPreferences } from "../lib/ui-preferences";
import { lazy, memo, Suspense, useState, useRef, useLayoutEffect, useEffect, useCallback, useId, useMemo, useDeferredValue } from "react";
import { getResumeLayout, projectResume, projectedResumeToMarkdown, projectedResumeToRenderCvYaml, resolveResumeTheme, type FactBase, type ProjectedResume, type ResumeLayout, type ResumeView } from "@better-me/core";
import { buildEnglishAtsChecklist } from "../lib/ats-diagnostics";
import { isAtsEnglishPreset } from "../lib/ats-english-preset";
import { needsResumeTranslation, resumeTranslationFields } from "../lib/resume-translation";
import { AtsEnglishChecklist } from "./resume/AtsEnglishChecklist";
import { getResumePrintCss } from "../lib/resume-print";
import { canExportDocxPhoto, projectedResumeToDocx } from "../lib/docx-export";
import { Printer, FileDown, FileText, FileCode2, Image, Copy, Check, Layout, ZoomIn, ZoomOut, User, Maximize2, ScanLine, HelpCircle, FileSearch, Scissors, X } from "lucide-react";
import { Button, SegmentedControl, SplitButton, type SplitButtonMenuEntry } from "../design-system";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";
import { resolveResumeTemplate, ResumeTemplate } from "./ResumeTemplate";
import { ReviewResumeId } from "./CareerReviewSurface";
import { getTemplateUiMetadata } from "./template-catalog";
import { ResumeTemplatePicker } from "./ResumeTemplatePicker";
import { ExportCompliancePrecheckPopover } from "./ExportCompliancePrecheckPopover";
import { getFitPreviewZoom, getPreviewScrollTop, resolvePreviewAnchor, type PreviewFollowChannel, type PreviewFollowTarget } from "../lib/preview-follow";
import { SHOW_RESUME_PREVIEW_EVENT } from "../lib/agent-navigation";
import "../design-system/tokens.css";
import "../design-system/primitives.css";
import "./preview-toolbar.css";
import "./resume-design.css";
import { Hand } from "lucide-react";
import { usePreviewPan } from "./usePreviewPan";
import { A4_PAGE_HEIGHT_PX, ResumeLayoutQuickControls } from "./ResumeLayoutQuickControls";
import "./preview-pan.css";

type Props = {
  resume: ProjectedResume;
  onTemplateChange?: (templateId: string) => void;
  view?: ResumeView;
  factBase?: FactBase;
  targetJdText?: string;
  onViewChange?: (view: ResumeView) => void;
  followTarget?: PreviewFollowTarget | null;
  followChannel?: PreviewFollowChannel | null;
  onSelectAnchor?: (anchor: string) => void;
  onOpenAtsDiagnostics?: () => void;
  onOpenTranslation?: () => void;
  translationReveal?: { requestId: number; anchors: string[]; count: number } | null;
  onDismissTranslationReveal?: () => void;
  onFocusTranslatedEditor?: () => void;
};

const FOLLOW_PREFERENCE_KEY = "betterme.preview.follow.v1";
const ResumeInteractiveStage3D = lazy(() => import("./ResumeInteractiveStage3D"));

export function toAtsPlainText(markdown: string): string {
  return markdown
    // Strip embedded images (including base64 data URIs), which ATS text parsers ignore.
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/`(.+?)`/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const ResumePreview = memo(function ResumePreview({ resume, onTemplateChange, view, factBase, targetJdText, onViewChange, followTarget, followChannel, onSelectAnchor, onOpenAtsDiagnostics, onOpenTranslation, translationReveal, onDismissTranslationReveal, onFocusTranslatedEditor }: Props) {
  const { t, locale } = useUiPreferences();
  const printHint = t("在打印窗口选择「另存为 PDF」。如果预览出现日期、标题或网址，请关闭「页眉和页脚」（Chrome：更多设置），并逐页检查。", "Choose Save as PDF in the print dialog. If a date, title or URL appears, turn off Headers and footers (Chrome: More settings) and check each page.");

  const [previewMode, setPreviewMode] = useState<"visual" | "interactive" | "ats">("visual");
  const [showPageBreaks, setShowPageBreaks] = useState(true);
  const [pageCount, setPageCount] = useState(1);
  const [exactPages, setExactPages] = useState(1);
  const [atsCopied, setAtsCopied] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const [exportNotes, setExportNotes] = useState<string[]>([]);
  const [docxExporting, setDocxExporting] = useState(false);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const helpPresence = useAnimatedPresence(isHelpOpen, 140);
  const helpRef = useRef<HTMLDivElement>(null);
  const helpTriggerRef = useRef<HTMLButtonElement>(null);
  const helpPanelRef = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const translationBannerRef = useRef<HTMLDivElement>(null);
  const revealedRequestRef = useRef<number | null>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const animatedTemplateRef = useRef<string | null>(null);
  const [zoom, setZoom] = useState(80);
  const [fitMode, setFitMode] = useState(true);
  const [followEnabled, setFollowEnabled] = useState(() => {
    try { return localStorage.getItem(FOLLOW_PREFERENCE_KEY) !== "false"; }
    catch { return true; }
  });
  const canvasRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const highlightedRef = useRef<HTMLElement | null>(null);
  const previousTargetRef = useRef<PreviewFollowTarget | null | undefined>(null);
  const channelTargetRef = useRef<PreviewFollowTarget | null>(followChannel ? followChannel.get() : null);
  const manualPreviewRef = useRef(false);
  const [localShowAvatar, setLocalShowAvatar] = useState(true);
  const showAvatar = view ? view.profileVisibility?.photo !== false : localShowAvatar;
  function toggleAvatar() {
    if (view && onViewChange) onViewChange({ ...view, profileVisibility: { ...view.profileVisibility, photo: !showAvatar }, updatedAt: new Date().toISOString() });
    else setLocalShowAvatar((value) => !value);
  }
  const templateId = resolveResumeTemplate(resume.templateId);
  const template = useMemo(() => getTemplateUiMetadata(templateId, locale), [templateId, locale]);
  const isAts = templateId === "en-ats";
  const hasExportablePhoto = useMemo(() => !isAts && showAvatar && canExportDocxPhoto(resume.profile.avatarUrl),
    [isAts, showAvatar, resume.profile.avatarUrl]);
  const resumeRef = useRef(resume);
  resumeRef.current = resume;
  const viewRef = useRef(view);
  viewRef.current = view;
  const measureSheetHeight = useCallback((candidate?: Partial<ResumeLayout>) => {
    const sheet = paperRef.current?.querySelector<HTMLElement>(".resume-sheet") ?? paperRef.current;
    if (!sheet) return 0;
    if (!candidate) return sheet.scrollHeight || sheet.offsetHeight;

    const style = sheet.style;
    const saved = [
      ["--resume-body-size", style.getPropertyValue("--resume-body-size")],
      ["--resume-name-size", style.getPropertyValue("--resume-name-size")],
      ["--resume-heading-size", style.getPropertyValue("--resume-heading-size")],
      ["--resume-line-height", style.getPropertyValue("--resume-line-height")],
      ["--resume-section-spacing", style.getPropertyValue("--resume-section-spacing")],
      ["--resume-margin", style.getPropertyValue("--resume-margin")],
      ["font-size", style.getPropertyValue("font-size")],
      ["line-height", style.getPropertyValue("line-height")],
      ["padding", style.getPropertyValue("padding")],
    ] as const;

    try {
      if (candidate.bodyFontSize !== undefined) {
        const val = `${candidate.bodyFontSize}pt`;
        style.setProperty("--resume-body-size", val);
        style.setProperty("font-size", val);
      }
      if (candidate.nameFontSize !== undefined) {
        style.setProperty("--resume-name-size", `${candidate.nameFontSize}pt`);
      }
      if (candidate.headingFontSize !== undefined) {
        style.setProperty("--resume-heading-size", `${candidate.headingFontSize}pt`);
      }
      if (candidate.lineHeight !== undefined) {
        const val = String(candidate.lineHeight);
        style.setProperty("--resume-line-height", val);
        style.setProperty("line-height", val);
      }
      if (candidate.sectionSpacing !== undefined) {
        style.setProperty("--resume-section-spacing", `${candidate.sectionSpacing}px`);
      }
      if (candidate.pageMargin !== undefined) {
        const val = `${candidate.pageMargin}mm`;
        style.setProperty("--resume-margin", val);
        style.setProperty("padding", val);
      }
      return sheet.scrollHeight || sheet.offsetHeight;
    } finally {
      for (const [prop, prev] of saved) {
        if (prev) style.setProperty(prop, prev);
        else style.removeProperty(prop);
      }
    }
  }, []);

  useEffect(() => {
    const switchToVisual = () => setPreviewMode("visual");
    window.addEventListener(SHOW_RESUME_PREVIEW_EVENT, switchToVisual);
    return () => window.removeEventListener(SHOW_RESUME_PREVIEW_EVENT, switchToVisual);
  }, []);

  useLayoutEffect(() => {
    if (previewMode !== "visual") return;
    const measure = () => {
      if (paperRef.current?.closest("[hidden]")) return;
      const height = measureSheetHeight();
      if (height > 0) {
        const nextExact = Math.max(0.1, height / A4_PAGE_HEIGHT_PX);
        const nextCount = Math.max(1, Math.ceil((height - 10) / A4_PAGE_HEIGHT_PX));
        setExactPages(prev => (Math.abs(prev - nextExact) < 0.001 ? prev : nextExact));
        setPageCount(prev => (prev === nextCount ? prev : nextCount));
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined" || !paperRef.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(paperRef.current);
    const sheet = paperRef.current.querySelector<HTMLElement>(".resume-sheet");
    if (sheet) observer.observe(sheet);
    return () => observer.disconnect();
  }, [previewMode, templateId, showAvatar, measureSheetHeight]);

  useLayoutEffect(() => {
    if (previewMode !== "visual" || typeof ResizeObserver !== "undefined") return;
    if (paperRef.current?.closest("[hidden]")) return;
    const height = measureSheetHeight();
    if (height > 0) {
      const nextExact = Math.max(0.1, height / A4_PAGE_HEIGHT_PX);
      const nextCount = Math.max(1, Math.ceil((height - 10) / A4_PAGE_HEIGHT_PX));
      setExactPages(prev => (Math.abs(prev - nextExact) < 0.001 ? prev : nextExact));
      setPageCount(prev => (prev === nextCount ? prev : nextCount));
    }
  }, [previewMode, resume, measureSheetHeight]);

  const updateFitWidth = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const style = getComputedStyle(stage);
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    setZoom(getFitPreviewZoom(canvas.clientWidth, padding));
  }, []);

  const followCurrentTarget = useCallback((explicitTarget?: PreviewFollowTarget | null) => {
    const canvas = canvasRef.current;
    if (!canvas || manualPreviewRef.current || paperRef.current?.dataset.translationReveal === "active") return;
    const activeTarget = explicitTarget !== undefined
      ? explicitTarget
      : (followTarget !== undefined ? followTarget : (followChannel ? channelTargetRef.current : null));
    if (!followEnabled || !activeTarget) {
      if (highlightedRef.current) {
        highlightedRef.current.removeAttribute("data-preview-followed");
        highlightedRef.current = null;
      }
      return;
    }
    const anchor = resolvePreviewAnchor(canvas.querySelectorAll<HTMLElement>("[data-preview-anchor]"), activeTarget) ?? null;
    if (highlightedRef.current !== anchor) {
      highlightedRef.current?.removeAttribute("data-preview-followed");
      highlightedRef.current = anchor;
      if (anchor) {
        anchor.setAttribute("data-preview-followed", "true");
      }
    } else if (anchor && anchor.getAttribute("data-preview-followed") !== "true") {
      anchor.setAttribute("data-preview-followed", "true");
    }
    if (!anchor) return;
    const anchorRect = anchor.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    const top = getPreviewScrollTop({
      anchorTop: anchorRect.top, anchorHeight: anchorRect.height,
      canvasTop: canvasRect.top, canvasBorderTop: canvas.clientTop,
      scrollTop: canvas.scrollTop, viewportHeight: canvas.clientHeight, scrollHeight: canvas.scrollHeight,
    }, activeTarget);
    // This assignment deliberately affects only our canvas, never the editor or page.
    if (Math.abs(canvas.scrollTop - top) > .5) canvas.scrollTop = top;
  }, [followEnabled, followTarget, followChannel]);

  useEffect(() => {
    if (!followChannel) {
      channelTargetRef.current = null;
      return;
    }
    channelTargetRef.current = followChannel.get();
    return followChannel.subscribe((next) => {
      if (channelTargetRef.current !== next) {
        channelTargetRef.current = next;
        manualPreviewRef.current = false;
      }
      if (!translationReveal || translationReveal.requestId === revealedRequestRef.current) {
        followCurrentTarget(next);
      }
    });
  }, [followChannel, followCurrentTarget, translationReveal]);

  const typingFollowRafRef = useRef(0);
  const prevFollowLayoutKeyRef = useRef<{
    zoom: number;
    showAvatar: boolean;
    translationReveal: Props["translationReveal"];
  } | null>(null);

  useEffect(() => () => {
    if (typingFollowRafRef.current) cancelAnimationFrame(typingFollowRafRef.current);
  }, []);

  useLayoutEffect(() => {
    const activeTarget = followTarget !== undefined ? followTarget : (followChannel ? followChannel.get() : null);
    const targetChanged = previousTargetRef.current !== activeTarget;
    if (targetChanged) {
      previousTargetRef.current = activeTarget;
      manualPreviewRef.current = false;
    }
    const prevLayout = prevFollowLayoutKeyRef.current;
    const layoutChanged =
      !prevLayout ||
      prevLayout.zoom !== zoom ||
      prevLayout.showAvatar !== showAvatar ||
      prevLayout.translationReveal !== translationReveal;
    prevFollowLayoutKeyRef.current = { zoom, showAvatar, translationReveal };

    if (!translationReveal || translationReveal.requestId === revealedRequestRef.current) {
      if (targetChanged || layoutChanged || typeof requestAnimationFrame !== "function") {
        if (typingFollowRafRef.current) {
          cancelAnimationFrame(typingFollowRafRef.current);
          typingFollowRafRef.current = 0;
        }
        followCurrentTarget(activeTarget);
      } else if (!typingFollowRafRef.current) {
        typingFollowRafRef.current = requestAnimationFrame(() => {
          typingFollowRafRef.current = 0;
          followCurrentTarget(activeTarget);
        });
      }
    }
  }, [followTarget, followChannel, followCurrentTarget, resume, zoom, showAvatar, translationReveal]);

  useLayoutEffect(() => {
    if (!translationReveal) return;
    setPreviewMode("visual");
  }, [translationReveal]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const paper = paperRef.current;
    if (!translationReveal || !canvas || !paper) return;

    const elementsByAnchor = new Map<string, HTMLElement[]>();
    for (const element of canvas.querySelectorAll<HTMLElement>("[data-preview-anchor]")) {
      const anchor = element.dataset.previewAnchor!;
      const elements = elementsByAnchor.get(anchor) ?? [];
      elements.push(element);
      elementsByAnchor.set(anchor, elements);
    }
    const matches = translationReveal.anchors.flatMap(anchor => elementsByAnchor.get(anchor) ?? []);
    const first = matches[0];
    if (first) {
      const bounds = first.getBoundingClientRect();
      const visibleTop = canvas.getBoundingClientRect().top + canvas.clientTop;
      const visibleBottom = visibleTop + canvas.clientHeight;
      if (bounds.top < visibleTop || bounds.bottom > visibleBottom) {
        const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        const offset = bounds.top < visibleTop || bounds.height > canvas.clientHeight
          ? bounds.top - visibleTop : bounds.bottom - visibleBottom;
        canvas.scrollTo({ top: canvas.scrollTop + offset, behavior: reducedMotion ? "auto" : "smooth" });
      }
    }

    revealedRequestRef.current = translationReveal.requestId;
    paper.dataset.translationReveal = "active";
    matches.forEach((element, index) => {
      element.dataset.translationWritten = "true";
      element.style.setProperty("--rt-write-delay", `${Math.min(index, 7) * 45}ms`);
    });
    const clearPaper = () => { delete paper.dataset.translationReveal; };
    const clearHighlights = () => {
      for (const element of matches) {
        delete element.dataset.translationWritten;
        element.style.removeProperty("--rt-write-delay");
      }
    };
    const paperTimer = window.setTimeout(clearPaper, 550);
    const highlightTimer = window.setTimeout(clearHighlights, 2100);
    return () => {
      window.clearTimeout(paperTimer);
      window.clearTimeout(highlightTimer);
      clearPaper();
      clearHighlights();
    };
  }, [translationReveal, previewMode]);

  useEffect(() => {
    const banner = translationBannerRef.current;
    if (!translationReveal || !banner || !onDismissTranslationReveal) return;
    const finePointer = window.matchMedia?.("(hover: hover) and (pointer: fine)");
    let hovered = Boolean(finePointer?.matches && banner.matches(":hover"));
    let focused = banner.contains(document.activeElement);
    let remaining = 6500;
    let started = 0;
    let timer: number | undefined;

    const schedule = () => {
      if (hovered || focused || timer !== undefined) return;
      started = performance.now();
      timer = window.setTimeout(onDismissTranslationReveal, remaining);
    };
    const pause = () => {
      if (timer === undefined) return;
      window.clearTimeout(timer);
      timer = undefined;
      remaining = Math.max(0, remaining - (performance.now() - started));
    };
    const enter = (event: PointerEvent) => {
      if (event.pointerType === "touch" || !finePointer?.matches) return;
      hovered = true;
      pause();
    };
    const leave = () => { hovered = false; schedule(); };
    const focusIn = () => { focused = true; pause(); };
    const focusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && banner.contains(event.relatedTarget)) return;
      focused = false;
      schedule();
    };
    banner.addEventListener("pointerenter", enter);
    banner.addEventListener("pointerleave", leave);
    banner.addEventListener("focusin", focusIn);
    banner.addEventListener("focusout", focusOut);
    schedule();
    return () => {
      pause();
      banner.removeEventListener("pointerenter", enter);
      banner.removeEventListener("pointerleave", leave);
      banner.removeEventListener("focusin", focusIn);
      banner.removeEventListener("focusout", focusOut);
    };
  }, [translationReveal, onDismissTranslationReveal]);

  useEffect(() => {
    if (!followEnabled) {
      highlightedRef.current?.removeAttribute("data-preview-followed");
      highlightedRef.current = null;
    }
    try { localStorage.setItem(FOLLOW_PREFERENCE_KEY, String(followEnabled)); }
    catch { /* A UI preference must not interfere with document saving. */ }
  }, [followEnabled]);

  useEffect(() => {
    if (!isHelpOpen) return;
    const close = (event: PointerEvent) => {
      if (!helpRef.current?.contains(event.target as Node)) setIsHelpOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setIsHelpOpen(false);
      if (helpRef.current?.contains(event.target as Node)) { event.stopPropagation(); helpTriggerRef.current?.focus(); }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [isHelpOpen]);

  useLayoutEffect(() => {
    const panel = isHelpOpen ? helpPanelRef.current : null;
    if (!panel) return;
    const place = () => {
      if (helpTriggerRef.current && helpPanelRef.current) {
        const toolbar = helpTriggerRef.current.closest(".preview-toolbar");
        if (toolbar) helpPanelRef.current.style.top = `${helpTriggerRef.current.getBoundingClientRect().bottom - toolbar.getBoundingClientRect().top + 9}px`;
      }
    };
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    place();
    panel.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    window.addEventListener("resize", onResize);
    return () => { window.removeEventListener("resize", onResize); cancelAnimationFrame(frame); };
  }, [isHelpOpen]);

  // Animate only an explicit template change. Typing, zooming and saving keep
  // the same paper DOM and never restart a presentation animation.
  useEffect(() => {
    const previousTemplate = animatedTemplateRef.current;
    animatedTemplateRef.current = templateId;
    if (previousTemplate === null || previousTemplate === templateId) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const animation = paperRef.current?.animate?.(
      [{ opacity: .65, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }],
      { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" },
    );
    // Interrupting a presentation transition is expected when switching again.
    // Consume the platform's rejected finished promise before canceling it.
    void animation?.finished?.catch(() => {});
    return () => animation?.cancel();
  }, [templateId]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (fitMode) updateFitWidth();
        followCurrentTarget();
      });
    };
    if (fitMode) updateFitWidth();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(canvas);
    window.addEventListener("resize", update);
    return () => { observer?.disconnect(); window.removeEventListener("resize", update); cancelAnimationFrame(frame); };
  }, [fitMode, updateFitWidth, followCurrentTarget]);

  const pan = usePreviewPan(canvasRef, pauseForManualPreview);
  const panHelpId = useId();
  function fitWidth() {
    pauseForManualPreview();
    setFitMode(true);
    updateFitWidth();
    if (canvasRef.current) { canvasRef.current.scrollLeft = 0; canvasRef.current.scrollTop = 0; }
  }
  function changeZoom(delta: number) { setFitMode(false); setZoom((value) => Math.max(20, Math.min(130, value + delta))); }
  function pauseForManualPreview() {
    manualPreviewRef.current = true;
    highlightedRef.current?.removeAttribute("data-preview-followed");
    highlightedRef.current = null;
  }

  const handleCopyMarkdown = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(projectedResumeToMarkdown(resumeRef.current));
      setCopied(true);
      setCopyError("");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError(t("复制失败，请使用「下载 MD」保存文件。", "Copy failed. Use Download MD to save the file."));
    }
  }, [t]);

  const handleDownloadMarkdown = useCallback(() => {
    const curView = viewRef.current;
    downloadResumeMarkdown(resumeRef.current, curView?.careerTaskReceipt ? curView.name : undefined);
  }, []);

  const handleRenderCvExport = useCallback(() => {
    const curResume = resumeRef.current;
    try {
      const result = projectedResumeToRenderCvYaml(curResume);
      const url = URL.createObjectURL(new Blob([result.yaml], { type: "application/yaml;charset=utf-8" }));
      const link = document.createElement("a"); link.href = url; link.download = `better-me-rendercv-${curResume.locale}.yaml`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportNotes([t(`已导出 RenderCV ${result.targetVersion} YAML；需在本地 RenderCV 中渲染。`, `Exported RenderCV ${result.targetVersion} YAML; render it with local RenderCV.`), ...(curResume.themeId ? [t("RenderCV 使用自身的主题与字体设置；本次 YAML 不复现所选简历主题。保留纸面风格请导出 PDF。", "RenderCV uses its own theme and font settings. This YAML does not reproduce the selected resume theme. Export PDF to keep the paper styling.")] : []), ...result.diagnostics.map((item) => item.message)]);
    } catch (err) { setCopyError(err instanceof Error ? err.message : t("RenderCV 导出失败。", "RenderCV export failed.")); }
  }, [t]);

  const handleDocxExport = useCallback(async (includePhoto: boolean) => {
    if (docxExporting) return;
    setDocxExporting(true);
    setCopyError("");
    try {
      const result = await projectedResumeToDocx(resumeRef.current, { includePhoto: includePhoto && hasExportablePhoto });
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportNotes([t("已生成 DOCX 下载，请在 Word 或兼容编辑器中检查分页和本机字体。", "DOCX download created. Check page breaks and local fonts in Word or a compatible editor."), ...result.diagnostics]);
    } catch (err) {
      setCopyError(err instanceof Error ? t(`DOCX 导出失败：${err.message}`, `DOCX export failed: ${err.message}`) : t("DOCX 导出失败，请重试。", "DOCX export failed. Try again."));
    } finally {
      setDocxExporting(false);
    }
  }, [docxExporting, hasExportablePhoto, t]);

  const exportMenuItems = useMemo<SplitButtonMenuEntry[]>(
    () => [
      {
        id: "docx",
        label: docxExporting ? t("正在生成 DOCX…", "Creating DOCX…") : t("下载 DOCX", "Download DOCX"),
        description: t("可编辑文档 · 无照片", "Editable document · no photo"),
        badge: ".docx",
        icon: <FileText size={15} />,
        disabled: docxExporting,
        busy: docxExporting,
        onSelect: () => { void handleDocxExport(false); },
      },
      ...(hasExportablePhoto ? [{
        id: "docx-photo",
        label: t("下载带照片的 DOCX", "Download photo DOCX"),
        description: t("包含预览中的本地照片", "Includes the local photo shown in preview"),
        badge: ".docx",
        icon: <Image size={15} />,
        disabled: docxExporting,
        onSelect: () => { void handleDocxExport(true); },
      }] : []),
      {
        id: "copy-md",
        label: copied ? t("已复制 MD", "MD copied") : t("复制 MD", "Copy MD"),
        description: t("复制为 Markdown", "Copy as Markdown"),
        icon: copied ? <Check size={15} /> : <Copy size={15} />,
        onSelect: () => { void handleCopyMarkdown(); },
      },
      {
        id: "download-md",
        label: t("下载 MD", "Download MD"),
        description: t("纯文本与基本格式", "Text and basic formatting"),
        badge: ".md",
        icon: <FileDown size={15} />,
        onSelect: handleDownloadMarkdown,
      },
      { kind: "divider", id: "rendercv-divider" },
      {
        id: "rendercv",
        label: t("导出 RenderCV YAML", "Export RenderCV YAML"),
        description: t("用于本地 RenderCV", "For local RenderCV"),
        badge: ".yaml",
        icon: <FileCode2 size={15} />,
        onSelect: handleRenderCvExport,
      },
    ],
    [copied, docxExporting, handleCopyMarkdown, handleDocxExport, handleDownloadMarkdown, handleRenderCvExport, hasExportablePhoto, t],
  );

  async function handlePdfExport() {
    const desktopPdf = window.desktopApi?.exportPdf;
    if (!desktopPdf) {
      window.print();
      return;
    }
    if (pdfExporting) return;
    setPdfExporting(true);
    setCopyError("");
    try {
      const candidateName = resume.profile.displayName.trim() || "better-me";
      const result = await desktopPdf(`${candidateName}-resume-${resume.locale}.pdf`);
      if (result.cancelled) return;
      if (result.ok && result.filePath) {
        const checkNote = result.preflight?.warning
          ? result.preflight.warning
          : result.preflight?.hasFontResources
            ? t(
                `ATS 文字层自检通过：已内嵌真实可提取字体字典，保留 ${result.preflight.linkCount} 个可点击链接。`,
                `ATS text-layer preflight passed: embedded extractable font resources and ${result.preflight.linkCount} clickable link(s).`,
              )
            : "";
        setExportNotes([
          t(`已将高保真 A4 PDF 保存至：${result.filePath}`, `Saved A4 PDF to: ${result.filePath}`),
          ...(checkNote ? [checkNote] : []),
        ]);
      } else {
        setCopyError(result.error ?? t("PDF 导出失败，请重试。", "PDF export failed. Try again."));
      }
    } catch (err) {
      setCopyError(err instanceof Error ? t(`PDF 导出失败：${err.message}`, `PDF export failed: ${err.message}`) : t("PDF 导出失败，请重试。", "PDF export failed. Try again."));
    } finally {
      setPdfExporting(false);
    }
  }

  const pageMarginMm = Math.max(
    12,
    Math.min(
      28,
      (resume.themeId ? resolveResumeTheme(resume).layout : getResumeLayout(resume.layout)).pageMargin,
    ),
  );
  const pageMarginPx = (pageMarginMm * 96) / 25.4;
  const printablePageHeightPx = Math.max(120, A4_PAGE_HEIGHT_PX - 2 * pageMarginPx);
  const printCss = useMemo(
    () =>
      getResumePrintCss({
        layout: resume.layout,
        themeId: resume.themeId,
        themeOverrides: resume.themeOverrides,
      }),
    [resume.layout, resume.themeId, resume.themeOverrides],
  );
  const atsSnapshot = useMemo(() => {
    if (previewMode !== "ats") return null;
    const plain = toAtsPlainText(projectedResumeToMarkdown(resume));
    const charCount = plain.replace(/\s+/g, "").length;
    const expCount = resume.experiences.length;
    const claimCount = resume.experiences.reduce((sum, item) => sum + item.claims.length, 0);
    return { plain, charCount, expCount, claimCount };
  }, [previewMode, resume]);

  const deferredChecklistResume = useDeferredValue(resume);
  const deferredChecklistFactBase = useDeferredValue(factBase);
  const atsEnglishChecklistState = useMemo(() => {
    if (!view || !isAtsEnglishPreset(view)) return null;
    const englishResume =
      deferredChecklistFactBase && deferredChecklistResume.locale !== "en"
        ? projectResume(deferredChecklistFactBase, { ...view, locale: "en" })
        : deferredChecklistResume;
    const markdown = projectedResumeToMarkdown(englishResume);
    const plainText = toAtsPlainText(markdown);
    const hasEmbeddedImage = /!\[[^\]]*\]\([^)]*\)/i.test(markdown);
    const translationFields = deferredChecklistFactBase ? resumeTranslationFields(deferredChecklistFactBase, view) : null;
    const missingTranslationCount = translationFields
      ? translationFields.filter(needsResumeTranslation).length
      : 0;
    const checklist = buildEnglishAtsChecklist({
      resumeText: plainText,
      templateId,
      hasPhoto: Boolean(deferredChecklistResume.profile.avatarUrl) || hasEmbeddedImage,
      photoVisibility: view.profileVisibility?.photo,
      locale: view.locale,
      translationStats: translationFields
        ? { total: translationFields.length, missing: missingTranslationCount }
        : undefined,
      jdText: targetJdText,
      targetRole: englishResume.profile.targetRoles[0] ?? englishResume.profile.headline,
    });
    return { checklist, missingTranslationCount };
  }, [view, deferredChecklistFactBase, deferredChecklistResume, templateId, targetJdText]);

  return (
    <section className="resume-preview flex min-h-0 flex-col overflow-hidden" aria-label={t("简历预览", "Resume preview")}>
      <style media="print">{printCss}</style>
      <div className="preview-toolbar no-print">
        <div className="preview-toolbar-main">
          <div className="preview-template-control">
            <label htmlFor="resume-template"><Layout size={15} aria-hidden="true" />{t("模板", "Template")}</label>
            <ResumeTemplatePicker
              id="resume-template"
              value={templateId}
              onChange={(nextId) => {
                if (onTemplateChange) onTemplateChange(nextId);
                else if (view && onViewChange) onViewChange({ ...view, templateId: nextId, updatedAt: new Date().toISOString() });
              }}
            />
            {view && onViewChange && (
              <ResumeLayoutQuickControls
                view={view}
                onViewChange={onViewChange}
                pageCount={pageCount}
                exactPages={exactPages}
                measureHeight={measureSheetHeight}
              />
            )}
          </div>
          <div className="preview-export-actions">
            <ExportCompliancePrecheckPopover resume={resume} />
            <div className="preview-help" ref={helpRef} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setIsHelpOpen(false); }}>
              <Button ref={helpTriggerRef} variant="ghost" size="sm" iconOnly className="preview-icon-button" aria-label={t("预览与导出说明", "Preview and export information")} aria-expanded={isHelpOpen} aria-controls={helpId} onClick={() => setIsHelpOpen((value) => !value)}><HelpCircle size={15} /></Button>
              {helpPresence.mounted && (
                <div
                  ref={helpPanelRef}
                  id={helpId}
                  className="preview-help-panel"
                  data-state={helpPresence.phase}
                  aria-hidden={helpPresence.phase === "closing" ? "true" : undefined}
                  onAnimationEnd={helpPresence.onAnimationEnd}
                  role="region"
                  aria-label={t("预览与导出说明", "Preview and export information")}
                >
                  <strong>{template.name}</strong><p>{template.description}</p>
                  <p>{t("缩放仅影响预览。DOCX 为可编辑单栏文档，默认省略照片；预览显示支持的本地照片时，可选择带照片的 DOCX。PDF 保留所选模板。", "Zoom affects preview only. The editable, single-column DOCX omits photos by default. If a supported local photo is visible, you can export a DOCX with it. PDF keeps the selected template.")}</p>
                  <p>{printHint}</p>
                </div>
              )}
            </div>
            <SplitButton
              variant="primary"
              size="sm"
              className="preview-export-cta"
              primaryLabel={pdfExporting ? t("正在导出…", "Exporting…") : t("导出", "Export")}
              primaryAriaLabel={t("导出 PDF / 打印", "Export PDF / Print")}
              primaryTitle={printHint}
              primaryIcon={<Printer size={14} aria-hidden="true" />}
              primaryDisabled={pdfExporting}
              primaryBusy={pdfExporting}
              onPrimaryClick={() => { setIsHelpOpen(false); void handlePdfExport(); }}
              menuLabel={t("更多导出格式", "More export formats")}
              menuHeading={t("其他格式", "Other formats")}
              items={exportMenuItems}
            />
          </div>
        </div>
        <div className="preview-toolbar-secondary">
          <span className="preview-paper-spec"><span className="preview-live-dot" />{t("实时预览", "Live preview")}<span className="preview-spec-divider" />A4</span>
          <div className="preview-zoom-control" role="group" aria-label={t("预览缩放", "Preview zoom controls")}>
            <button type="button" onClick={() => changeZoom(-10)} disabled={!fitMode && zoom <= 20} aria-label={t("缩小预览", "Zoom out")}><ZoomOut size={14} /></button>
            <output aria-label={t("预览缩放比例", "Preview zoom")}>{zoom}%</output>
            <button type="button" onClick={() => changeZoom(10)} disabled={!fitMode && zoom >= 130} aria-label={t("放大预览", "Zoom in")}><ZoomIn size={14} /></button>
            <button type="button" onClick={fitWidth} aria-label={t("适应预览宽度", "Fit preview width")} aria-pressed={fitMode} title={t("适应宽度，拖动分栏时自动调整", "Fit width and resize automatically when dragging the divider")}><Maximize2 size={14} /></button>
          </div>

        </div>
        {copied && !copyError && <p role="status" className="preview-feedback"><Check size={13} />{t("Markdown 已复制", "Markdown copied")}</p>}
        {copyError && <p role="status" className="preview-feedback preview-feedback-error">{copyError}</p>}
        {exportNotes.length > 0 && <details className="preview-export-notes"><summary>{t(`导出说明（${exportNotes.length}）`, `Export notes (${exportNotes.length})`)}</summary><ul role="status">{exportNotes.map((note, index) => <li key={index}>{note}</li>)}</ul></details>}
      </div>
      {atsEnglishChecklistState && (
        <AtsEnglishChecklist
          checklist={atsEnglishChecklistState.checklist}
          missingTranslationCount={atsEnglishChecklistState.missingTranslationCount}
          onOpenTranslation={onOpenTranslation}
        />
      )}
      {translationReveal && (
        <div className="resume-translation-banner-position no-print">
          <div ref={translationBannerRef} className="resume-translation-banner" role="status">
            <div className="resume-translation-status">
              <Check size={15} aria-hidden="true" />
              <span>{t(`已将 ${translationReveal.count} 项英文内容写入右侧预览`, `Applied ${translationReveal.count} English fields to preview`)}</span>
            </div>
            {onFocusTranslatedEditor && <Button variant="ghost" size="xs" onClick={onFocusTranslatedEditor}>{t("双语对照编辑", "Edit bilingual")}</Button>}
            {onDismissTranslationReveal && (
              <Button variant="ghost" size="xs" aria-label={t("关闭回写提示", "Dismiss translation confirmation")} onClick={onDismissTranslationReveal}>
                <X size={14} aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      )}
      {previewMode === "interactive" ? (
        <Suspense
          fallback={
            <div className="bm-ats-view" role="status">
              <div className="bm-ats-sheet" style={{ padding: 24, textAlign: "center", fontSize: 13 }}>
                {t("正在载入 3D 空间交互展台…", "Loading 3D interactive stage…")}
              </div>
            </div>
          }
        >
          <ResumeInteractiveStage3D
            resume={resume}
            view={view}
            factBase={factBase}
            onSelectAnchor={onSelectAnchor}
          />
        </Suspense>
      ) : previewMode === "ats" && atsSnapshot ? (
        <div className="bm-ats-view" role="region" aria-label={t("ATS 纯文本解析视角", "ATS plain-text parser view")}>
          <div className="bm-ats-sheet">
            <div className="bm-ats-header">
              <div className="bm-ats-stats">
                <strong>{t("ATS 解析器读取视角", "What a parser reads")}</strong>
                <span>·</span>
                <span>{t(`${atsSnapshot.charCount} 字`, `${atsSnapshot.charCount} chars`)}</span>
                <span>·</span>
                <span>{t(`${atsSnapshot.expCount} 段经历`, `${atsSnapshot.expCount} roles`)}</span>
                <span>·</span>
                <span>{t(`${atsSnapshot.claimCount} 条已展示要点`, `${atsSnapshot.claimCount} visible bullets`)}</span>
              </div>
              <div className="flex items-center gap-1.5">
                {onOpenAtsDiagnostics && (
                  <Button variant="tinted" size="xs" onClick={onOpenAtsDiagnostics}>
                    <FileSearch size={12} aria-hidden="true" />
                    <span>{t("ATS 评分与 JD 诊断", "ATS & JD Check")}</span>
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(atsSnapshot.plain);
                      setAtsCopied(true);
                      setTimeout(() => setAtsCopied(false), 1800);
                    } catch {
                      /* Clipboard may be unavailable in restricted contexts. */
                    }
                  }}
                >
                  {atsCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                  <span>{atsCopied ? t("已复制纯文本", "Copied text") : t("复制纯文本", "Copy plain text")}</span>
                </Button>
              </div>
            </div>
            <pre className="bm-ats-pre">{atsSnapshot.plain}</pre>
          </div>
        </div>
      ) : (
        <div
          ref={canvasRef}
          className="resume-preview-canvas min-h-0 flex-1"
          data-pan-active={pan.active}
          data-panning={pan.dragging}
          {...pan.handlers}
          tabIndex={0}
          aria-describedby={panHelpId}
          aria-label={t("可滚动简历纸张", "Scrollable resume page")}
          onWheelCapture={pauseForManualPreview}
          onPointerDownCapture={pauseForManualPreview}
          onTouchStartCapture={pauseForManualPreview}
          onClick={(event) => {
            if (!onSelectAnchor || pan.active || pan.dragging) return;
            const sel = window.getSelection?.();
            if (sel && !sel.isCollapsed) return;
            const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-preview-anchor]") : null;
            const anchor = target?.dataset.previewAnchor;
            if (anchor) onSelectAnchor(anchor);
          }}
          onKeyDownCapture={(event) => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) pauseForManualPreview(); }}
        >
          <div ref={stageRef} className="resume-preview-stage" onLoadCapture={() => followCurrentTarget()}>
            <div ref={paperRef} className="resume-preview-scale resume-preview-paper" style={{ zoom: zoom / 100, position: "relative" }}>
              <ReviewResumeId.Provider value={view?.id}>
                <ResumeTemplate resume={resume} templateId={templateId} showAvatar={showAvatar} />
              </ReviewResumeId.Provider>
              {showPageBreaks && pageCount > 1 && (
                <div className="bm-page-break-overlay no-print" aria-hidden="true">
                  {Array.from({ length: pageCount - 1 }, (_, index) => (
                    <div
                      key={index + 1}
                      className="bm-page-break-line"
                      data-page-break={index + 1}
                      style={{ top: `${Math.round(pageMarginPx + (index + 1) * printablePageHeightPx)}px` }}
                    >
                      <span
                        className="bm-page-break-label"
                        title={t(`第 ${index + 1} 页结束 · 第 ${index + 2} 页起`, `End of page ${index + 1} · Start of page ${index + 2}`)}
                      >
                        {t(`第 ${index + 1} 页结束 · 第 ${index + 2} 页起`, `End of page ${index + 1} · Page ${index + 2}`)}
                      </span>
                    </div>
                  ))}
                  <span className="bm-page-end-badge">
                    {t(`第 ${pageCount} / ${pageCount} 页`, `Page ${pageCount} / ${pageCount}`)}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <div className="preview-bottom no-print">
        <div className="preview-display-controls">
          <SegmentedControl
            value={previewMode}
            options={[
              { value: "visual", label: t("视觉", "Visual") },
              { value: "interactive", label: t("3D 交互", "3D Interactive") },
              { value: "ats", label: t("ATS 解析", "ATS parser") },
            ]}
            onChange={setPreviewMode}
            ariaLabel={t("预览视角切换", "Preview perspective")}
          />
          {previewMode === "visual" && <>
            <Button variant="ghost" size="xs" className="preview-pan-toggle" aria-pressed={pan.handMode} title={t("抓手拖动；关闭后可选择文字。也可按住空格或鼠标中键拖动。", "Drag to pan; turn off to select text. Hold Space or drag with the middle mouse button for temporary panning.")} onClick={() => { pan.setHandMode(value => !value); canvasRef.current?.focus({ preventScroll: true }); }}><Hand size={13} /><span>{t("抓手", "Pan")}</span></Button>
            <Button variant="ghost" size="xs" className="preview-follow-toggle" onClick={() => { manualPreviewRef.current = false; setFollowEnabled(value => !value); }} aria-pressed={followEnabled} title={t("跟随左侧编辑位置；手动浏览预览后，继续编辑会恢复跟随", "Follow editing; manual browsing pauses following until you edit again")}><ScanLine size={13} /><span>{t("跟随编辑", "Follow editing")}</span></Button>
            <Button variant="ghost" size="xs" aria-pressed={showPageBreaks} onClick={() => setShowPageBreaks((v) => !v)} title={t("显示或隐藏 A4 分页参考线", "Toggle A4 page break guides")}><Scissors size={12} /><span>{t(`共 ${pageCount} 页`, `${pageCount} ${pageCount === 1 ? "page" : "pages"}`)}</span></Button>
            {(view || resume.profile.avatarUrl) && <Button variant="ghost" size="xs" onClick={toggleAvatar} disabled={isAts} aria-pressed={!isAts && showAvatar} title={t("切换并保存照片显示偏好", "Toggle and save photo visibility")}><User size={13} /><span>{isAts ? t("ATS 无照片", "ATS · no photo") : showAvatar ? t("照片：显示", "Photo: shown") : t("照片：隐藏", "Photo: hidden")}</span></Button>}
          </>}
        </div>
        <span id={panHelpId} className="preview-pan-help">
          {previewMode === "ats"
            ? t("未核实指标已安全过滤", "Unverified metrics filtered")
            : previewMode === "interactive"
              ? t("悬停 3D 视差 · 点击技能筛选 · 作品支持 2× 超高清预览", "Hover for 3D parallax · Filter skills · 2× HD link previews")
              : t("点击纸张定位 · 空格拖动", "Click to edit · Space + drag")}
        </span>
      </div>
    </section>
  );
});
