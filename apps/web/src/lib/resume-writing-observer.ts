import { useEffect, useState, type RefObject } from "react";
import type { WritingSource } from "./resume-copilot";
import { writingTargetKey } from "./resume-copilot";
import { resolveWritingQuote, writingTextRange } from "./writing-anchor";
import { showResumeEditor } from "./agent-navigation";
import { getPreviewScrollTop } from "./preview-follow";
import { writingPreviewAnchor, type WritingAnnotation } from "./writing-annotations";

export type WritingActivity = { key: string; start: number; end: number; text: string };

/** Editor adapter: IME-safe, no model calls and no layout reads on caret movement. */
export function observeResumeWriting(root: HTMLElement, onActivity: (activity: WritingActivity, check: boolean) => void) {
  let composing = false;
  const capture = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement) || !target.dataset.writingKey || composing) return;
    onActivity({ key: target.dataset.writingKey, text: target.value, start: target.selectionStart, end: target.selectionEnd },
      event.type === "input" || event.type === "focusout" || event.type === "compositionend");
  };
  const start = () => { composing = true; };
  const end = (event: Event) => { composing = false; capture(event); };
  for (const name of ["focusin", "focusout", "select", "keyup", "input"]) root.addEventListener(name, capture, true);
  root.addEventListener("compositionstart", start, true); root.addEventListener("compositionend", end, true);
  return () => {
    for (const name of ["focusin", "focusout", "select", "keyup", "input"]) root.removeEventListener(name, capture, true);
    root.removeEventListener("compositionstart", start, true); root.removeEventListener("compositionend", end, true);
  };
}

type Line = { x: number; y: number; width: number; height: number };
export type WritingConnectorRefs = {
  group: RefObject<SVGGElement | null>;
  halo: RefObject<SVGPathElement | null>;
  line: RefObject<SVGPathElement | null>;
  end: RefObject<SVGCircleElement | null>;
};
type ActivePaperBounds = {
  last: Line;
  top: number;
  bottom: number;
};
export type WritingGeometry = {
  paperHost: HTMLElement | null;
  annotations: (WritingAnnotation & { lines: Line[]; badge: { x: number; y: number }; active: boolean })[];
  activeBounds?: ActivePaperBounds;
  visibility: "visible" | "above" | "below" | "unavailable";
  path?: string; x: number; y: number; tx: number; ty: number;
};

/** Viewport coordinates, intersected with every clipping ancestor, including hidden tabs. */
function visibleRect(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
  let right = Math.min(window.innerWidth, rect.right), bottom = Math.min(window.innerHeight, rect.bottom);
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = window.getComputedStyle(parent);
    if (parent.hidden || style.display === "none" || style.visibility === "hidden") return { left: 0, top: 0, right: 0, bottom: 0 };
    const bounds = parent.getBoundingClientRect();
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right); }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom); }
  }
  return { left, top, right, bottom };
}

function computeConnector(
  canvas: HTMLElement,
  paperHost: HTMLElement,
  card: HTMLElement,
  activeBounds?: ActivePaperBounds,
): Pick<WritingGeometry, "visibility" | "path" | "x" | "y" | "tx" | "ty"> {
  const empty: Pick<WritingGeometry, "visibility" | "path" | "x" | "y" | "tx" | "ty"> = {
    visibility: "unavailable", x: 0, y: 0, tx: 0, ty: 0,
  };
  if (!activeBounds) return empty;
  const to = visibleRect(card);
  if (to.right <= to.left || to.bottom <= to.top) return empty;
  const clip = visibleRect(canvas);
  if (clip.right <= clip.left || clip.bottom <= clip.top) return empty;

  const scaleRect = paperHost.getBoundingClientRect();
  const scale = paperHost.offsetWidth > 0 ? scaleRect.width / paperHost.offsetWidth : 1;
  const vpTop = scaleRect.top + activeBounds.top * scale;
  const vpBottom = scaleRect.top + activeBounds.bottom * scale;
  if (vpBottom <= clip.top) return { ...empty, visibility: "above" };
  if (vpTop >= clip.bottom) return { ...empty, visibility: "below" };

  const lastRight = scaleRect.left + (activeBounds.last.x + activeBounds.last.width) * scale;
  const lastMidY = scaleRect.top + (activeBounds.last.y + activeBounds.last.height / 2) * scale;
  const x = Math.max(clip.left + 4, Math.min(clip.right - 3, lastRight + 5));
  const y = Math.max(clip.top + 6, Math.min(clip.bottom - 6, lastMidY));
  const tx = to.left - 3;
  const ty = Math.min(to.bottom - 12, to.top + 24);
  const gutter = Math.min(tx - 12, Math.max(x + 8, scaleRect.right + 10));
  const path = to.left >= clip.right && gutter > x && ty >= to.top
    ? `M ${x} ${y} L ${gutter} ${y} L ${gutter} ${ty} L ${tx} ${ty}`
    : undefined;
  return { visibility: "visible", path, x, y, tx, ty };
}

/** One DOM pass per scheduled frame; no DOM writes, model calls or resume mutations. */
export function measureWritingGeometry(root: HTMLElement, card: HTMLElement, source: WritingSource, annotations: WritingAnnotation[], activeId?: string): WritingGeometry | null {
  if (root.ownerDocument.querySelector('[role="dialog"][aria-modal="true"]:not(.agent-sidebar)')) return null;
  const to = visibleRect(card);
  if (to.right <= to.left || to.bottom <= to.top) return null;
  const geometry: WritingGeometry = { paperHost: null, annotations: [], visibility: "unavailable", x: 0, y: 0, tx: 0, ty: 0 };
  const canvas = root.querySelector<HTMLElement>(".resume-preview-canvas");
  if (!canvas) return geometry;
  const paperHost = canvas.querySelector<HTMLElement>(".resume-preview-scale");
  if (!paperHost) return geometry;
  const clip = visibleRect(canvas);
  if (clip.right <= clip.left || clip.bottom <= clip.top) return geometry;

  geometry.paperHost = paperHost;
  const scaleRect = paperHost.getBoundingClientRect();
  const scale = paperHost.offsetWidth > 0 ? scaleRect.width / paperHost.offsetWidth : 1;
  const anchors = new Map([...root.querySelectorAll<HTMLElement>("[data-preview-anchor]")].map(element => [element.dataset.previewAnchor, element]));
  const activeKey = writingTargetKey(source.targetRef);

  for (const annotation of annotations) {
    const anchor = anchors.get(writingPreviewAnchor(annotation.source));
    if (!anchor || anchor.textContent !== annotation.source.text) continue;
    const quote = annotation.source.quote ? resolveWritingQuote(annotation.source.text, annotation.source.quote) : undefined;
    if (annotation.source.quote && !quote) continue;
    const range = writingTextRange(anchor, quote?.start ?? 0, quote?.end ?? annotation.source.text.length);
    if (!range) continue;
    const active = activeId ? annotation.id === activeId : writingTargetKey(annotation.source.targetRef) === activeKey
      && annotation.source.quote?.start === source.quote?.start && annotation.source.quote?.end === source.quote?.end;
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    const lines: Line[] = [];
    for (const rect of rects) {
      const x = (rect.left - scaleRect.left) / scale;
      const y = (rect.top - scaleRect.top) / scale;
      const width = rect.width / scale;
      const height = rect.height / scale;
      if (width <= 0 || height <= 0) continue;
      // Inline formatting can return overlapping rects for one line. Merge them.
      const previous = lines.at(-1);
      if (previous && Math.abs(previous.y - y) < 1.5 && Math.abs(previous.height - height) < 1.5 && x <= previous.x + previous.width + 3) {
        const left = Math.min(previous.x, x), right = Math.max(previous.x + previous.width, x + width);
        previous.x = left; previous.width = right - left;
      } else lines.push({ x, y, width, height });
    }
    const first = lines[0], last = lines.at(-1);
    if (!first || !last) continue;
    geometry.annotations.push({
      ...annotation,
      active,
      lines,
      badge: { x: Math.max(-22, first.x - 23), y: first.y + first.height / 2 },
    });
    if (active) {
      geometry.activeBounds = {
        last,
        top: Math.min(...lines.map(l => l.y)),
        bottom: Math.max(...lines.map(l => l.y + l.height)),
      };
    }
  }
  Object.assign(geometry, computeConnector(canvas, paperHost, card, geometry.activeBounds));
  return geometry;
}

/** Read an explicit preview selection or click on a preview anchor, including selections across formatting spans. */
export function readWritingPreviewSelection(root: HTMLElement, sources: WritingSource[], eventTarget?: EventTarget | null): WritingActivity | undefined {
  const selection = root.ownerDocument.getSelection();
  if (selection?.rangeCount && !selection.isCollapsed) {
    const range = selection.getRangeAt(0);
    const start = range.startContainer.nodeType === 1 ? range.startContainer as Element : range.startContainer.parentElement;
    const anchor = start?.closest<HTMLElement>("[data-preview-anchor]");
    if (!anchor || !root.contains(anchor) || !anchor.contains(range.endContainer)) return;
    const source = sources.find(s => anchor.dataset.previewAnchor === (s.targetRef.kind === "claim_text" ? `claim:${s.targetRef.claimId}` : "profile:headline") && anchor.textContent === s.text);
    if (!source) return;
    const before = range.cloneRange(); before.selectNodeContents(anchor); before.setEnd(range.startContainer, range.startOffset);
    const at = before.toString().length;
    return { key: writingTargetKey(source.targetRef), text: source.text, start: at, end: at + range.toString().length };
  }
  if (eventTarget instanceof Element) {
    const anchor = eventTarget.closest<HTMLElement>("[data-preview-anchor]");
    if (anchor && root.contains(anchor)) {
      const source = sources.find(s => anchor.dataset.previewAnchor === (s.targetRef.kind === "claim_text" ? `claim:${s.targetRef.claimId}` : "profile:headline") && anchor.textContent === s.text);
      if (source) return { key: writingTargetKey(source.targetRef), text: source.text, start: 0, end: 0 };
    }
  }
}

function applyConnectorToDom(
  refs: WritingConnectorRefs | undefined,
  connector: Pick<WritingGeometry, "path" | "tx" | "ty">,
) {
  if (!refs) return;
  const group = refs.group.current;
  if (!group) return;
  if (connector.path) {
    refs.halo.current?.setAttribute("d", connector.path);
    refs.line.current?.setAttribute("d", connector.path);
    refs.end.current?.setAttribute("cx", String(connector.tx));
    refs.end.current?.setAttribute("cy", String(connector.ty));
    group.style.visibility = "visible";
  } else {
    group.style.visibility = "hidden";
  }
}

/** Paper highlights are GPU-compositor-locked inside `.resume-preview-scale`;
 * only the active viewport connector tracks scroll synchronously without React re-renders. */
export function useWritingGeometry(
  shell: RefObject<HTMLElement | null>,
  card: RefObject<HTMLElement | null>,
  source: WritingSource | undefined,
  annotations: WritingAnnotation[],
  activeId?: string,
  connectorRefs?: WritingConnectorRefs,
) {
  const [geometry, setGeometry] = useState<WritingGeometry | null>(null);
  useEffect(() => {
    const root = shell.current;
    if (!root || !source) { setGeometry(null); return; }
    let frame = 0, disposed = false;
    let latest: WritingGeometry | null = null;
    const measure = () => {
      frame = 0;
      const next = card.current ? measureWritingGeometry(root, card.current, source, annotations, activeId) : null;
      latest = next;
      setGeometry(next);
      if (next) applyConnectorToDom(connectorRefs, next);
    };
    const schedule = () => { if (!disposed && !frame) frame = requestAnimationFrame(measure); };
    const syncConnectorOnScroll = () => {
      if (disposed || !latest?.paperHost || !latest.activeBounds || !card.current) return;
      const canvas = root.querySelector<HTMLElement>(".resume-preview-canvas");
      if (!canvas) return;
      const next = computeConnector(canvas, latest.paperHost, card.current, latest.activeBounds);
      latest.path = next.path;
      latest.x = next.x;
      latest.y = next.y;
      latest.tx = next.tx;
      latest.ty = next.ty;
      applyConnectorToDom(connectorRefs, next);
      if (latest.visibility !== next.visibility) {
        latest.visibility = next.visibility;
        setGeometry(prev => prev ? { ...prev, visibility: next.visibility, path: next.path, tx: next.tx, ty: next.ty } : prev);
      }
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    if (card.current) resize.observe(card.current);
    const canvas = root.querySelector<HTMLElement>(".resume-preview-canvas");
    if (canvas) resize.observe(canvas);
    const scaleEl = root.querySelector<HTMLElement>(".resume-preview-scale");
    if (scaleEl) resize.observe(scaleEl);
    const mutation = new MutationObserver(records => {
      if (records.every(r => r.target instanceof Element && r.target.closest(".writing-paper-overlay, .writing-overlay"))) return;
      schedule();
    });
    const paper = root.querySelector(".resume-preview-stage");
    if (paper) mutation.observe(paper, { attributes: true, childList: true, subtree: true, characterData: true });
    const layout = root.closest(".agent-layout") ?? root.ownerDocument.body ?? root;
    const visibility = new MutationObserver(records => {
      if (records.every(r => r.target instanceof Element && r.target.closest(".writing-paper-overlay, .writing-overlay"))) return;
      schedule();
    });
    visibility.observe(layout, { childList: true, attributes: true, subtree: true, attributeFilter: ["hidden", "class", "aria-hidden", "aria-modal", "open"] });
    document.addEventListener("scroll", syncConnectorOnScroll, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    // Card/sidebar entrances may finish after the first geometry read.
    document.addEventListener("animationend", schedule, true);
    document.addEventListener("transitionend", schedule, true);
    document.fonts?.addEventListener("loadingdone", schedule);
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      visibility.disconnect();
      document.removeEventListener("scroll", syncConnectorOnScroll, true);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("animationend", schedule, true);
      document.removeEventListener("transitionend", schedule, true);
      document.fonts?.removeEventListener("loadingdone", schedule);
    };
  }, [shell, card, source, annotations, activeId, connectorRefs]);
  return geometry;
}

/** Explicit note navigation works even when automatic edit-follow is disabled.
 * Scroll only the paper canvas; never scrollIntoView() on a whole page. */
function scrollPreviewRect(canvas: HTMLElement | null, rect: DOMRect, anchor: string): boolean {
  if (!canvas || canvas.clientHeight <= 0) return false;
  canvas.scrollTop = getPreviewScrollTop({ anchorTop: rect.top, anchorHeight: rect.height, canvasTop: canvas.getBoundingClientRect().top,
    canvasBorderTop: canvas.clientTop, scrollTop: canvas.scrollTop, viewportHeight: canvas.clientHeight, scrollHeight: canvas.scrollHeight },
  { anchor, source: "focus" });
  return true;
}
const editorialLocateTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
const writingLocateTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function pulseLocatedAttribute(element: HTMLElement, attr: "editorialLocated" | "writingLocated", timers: WeakMap<HTMLElement, ReturnType<typeof setTimeout>>, durationMs = 1900) {
  const previousTimer = timers.get(element);
  if (previousTimer !== undefined) clearTimeout(previousTimer);
  element.dataset[attr] = "true";
  const timer = setTimeout(() => {
    delete element.dataset[attr];
    timers.delete(element);
  }, durationMs);
  (timer as { unref?: () => void }).unref?.();
  timers.set(element, timer);
}

export function highlightWritingField(input: HTMLTextAreaElement) {
  pulseLocatedAttribute(input, "writingLocated", writingLocateTimers, 2000);
  const fieldContainer = input.closest<HTMLElement>("[data-issue-field], [data-editor-anchor]");
  if (fieldContainer && fieldContainer !== input) {
    pulseLocatedAttribute(fieldContainer, "writingLocated", writingLocateTimers, 2000);
  }
}

export function focusWritingField(input: HTMLTextAreaElement) {
  if (!input.isConnected || input.closest('[data-collapsed="true"], [inert]')) return;
  input.focus({ preventScroll: true });
  const behavior: ScrollBehavior = prefersReducedMotion() ? "instant" : "smooth";
  const scroller = input.closest<HTMLElement>(".fact-editor-scroller");
  if (scroller && scroller.clientHeight > 0 && scroller.scrollHeight > scroller.clientHeight) {
    const fieldTarget = input.closest<HTMLElement>("[data-issue-field]") ?? input;
    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = fieldTarget.getBoundingClientRect();
    const rawTop = scroller.scrollTop + (targetRect.top - scrollerRect.top) - (scroller.clientHeight - targetRect.height) / 2;
    const clampedTop = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, rawTop));
    if (typeof scroller.scrollTo === "function") {
      try {
        scroller.scrollTo({ top: clampedTop, behavior });
      } catch {
        scroller.scrollTop = clampedTop;
      }
    } else {
      scroller.scrollTop = clampedTop;
    }
  } else {
    try {
      input.scrollIntoView({ block: "center", behavior });
    } catch {
      input.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }
  highlightWritingField(input);
}

export function revealEditionPreview(root: HTMLElement, key: string): boolean {
  const canvas = root.querySelector<HTMLElement>(".resume-preview-canvas");
  const anchor = [...(canvas?.querySelectorAll<HTMLElement>("[data-preview-anchor]") ?? [])].find(el => el.dataset.previewAnchor === key);
  if (!anchor || !scrollPreviewRect(canvas, anchor.getBoundingClientRect(), key)) return false;
  pulseLocatedAttribute(anchor, "editorialLocated", editorialLocateTimers, 1800);
  return true;
}
export function revealWritingPreview(root: HTMLElement, source: WritingSource, options?: { flash?: boolean }): boolean {
  const canvas = root.querySelector<HTMLElement>(".resume-preview-canvas");
  const anchor = [...root.querySelectorAll<HTMLElement>("[data-preview-anchor]")].find(element => element.dataset.previewAnchor === writingPreviewAnchor(source) && element.textContent === source.text);
  if (!canvas || !anchor || canvas.clientHeight <= 0) return false;
  const quote = source.quote ? resolveWritingQuote(source.text, source.quote) : undefined;
  if (source.quote && !quote) return false;
  const rect = (quote && writingTextRange(anchor, quote.start, quote.end)?.getBoundingClientRect()) || anchor.getBoundingClientRect();
  const scrolled = scrollPreviewRect(canvas, rect, writingPreviewAnchor(source));
  if (scrolled && options?.flash) {
    pulseLocatedAttribute(anchor, "writingLocated", writingLocateTimers, 1900);
  }
  return scrolled;
}

export function focusWritingSource(source: WritingSource) {
  showResumeEditor();
  const key = writingTargetKey(source.targetRef);
  const input = [...document.querySelectorAll<HTMLTextAreaElement>("textarea[data-writing-key]")].find(el => el.dataset.writingKey === key);
  if (input && !input.closest('[data-collapsed="true"], [inert]')) {
    const focus = () => focusWritingField(input);
    if (input.closest("[hidden]")) requestAnimationFrame(focus); else focus();
    return true;
  }
  return false;
}
