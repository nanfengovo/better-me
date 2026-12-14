/** @jsxRuntime automatic */
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { AssistantTextReference, ChatReference } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { writingTextRange } from "../../lib/writing-anchor";

type Props = {
  threadRef: RefObject<HTMLDivElement | null>;
  references: ChatReference[];
  onEdit: (reference: AssistantTextReference, range: Range) => void;
  t: UiTranslator;
};

const highlightName = "bm-chat-annotation";
const diameter = 18;

function findQuote(source: HTMLElement, { text: quote, textOffset }: AssistantTextReference) {
  const text = source.textContent ?? "";
  if (textOffset !== undefined && text.startsWith(quote, textOffset)) {
    return writingTextRange(source, textOffset, textOffset + quote.length);
  }
  const exact = text.indexOf(quote);
  if (textOffset === undefined && exact >= 0) return writingTextRange(source, exact, exact + quote.length);

  // Selection.toString() inserts whitespace at block boundaries. Preserve the
  // original UTF-16 offsets when mapping a match back into the styled text nodes.
  const compact = quote.replace(/(\*\*|__)(.+?)\1/gs, "$2").replace(/\s/g, "");
  if (!compact) return;
  const normalized = text.replace(/\s/g, "");
  const preferred = textOffset === undefined ? -1 : text.slice(0, textOffset).replace(/\s/g, "").length;
  const anchored = preferred >= 0 && normalized.startsWith(compact, preferred);
  if (!anchored && exact >= 0) return writingTextRange(source, exact, exact + quote.length);
  const index = anchored ? preferred : normalized.indexOf(compact);
  if (index < 0) return;
  let start = 0;
  let offset = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i]!)) continue;
    if (offset === index) start = i;
    if (++offset === index + compact.length) return writingTextRange(source, start, i + 1);
  }
}

function AnnotationLayer({ threadRef, references, onEdit, t }: Omit<Props, "references"> & { references: AssistantTextReference[] }) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const ranges = useRef<Array<Range | undefined>>([]);

  useEffect(() => {
    const thread = threadRef.current;
    const doc = thread?.ownerDocument;
    const view = doc?.defaultView;
    if (!thread || !doc || !view) return;
    const registry = view.CSS?.highlights;
    // The advisor and companion can both be mounted in the same document.
    const highlight = registry && view.Highlight ? registry.get(highlightName) ?? new view.Highlight() : undefined;
    if (highlight && !registry.has(highlightName)) registry.set(highlightName, highlight);
    const clear = () => {
      for (const range of ranges.current) if (range) highlight?.delete(range);
      ranges.current = [];
    };
    const locate = () => {
      clear();
      const replies = new Map([...thread.querySelectorAll<HTMLElement>("[data-chat-reply]")]
        .map(source => [source.dataset.chatReply, source]));
      ranges.current = references.map(reference => {
        const source = replies.get(reference.messageId);
        const range = source && findQuote(source, reference);
        if (range) highlight?.add(range);
        return range;
      });
    };

    const position = () => {
      const bounds = thread.getBoundingClientRect();
      const top = Math.max(0, bounds.top);
      const bottom = Math.min(view.innerHeight, bounds.bottom);
      const left = Math.max(0, bounds.left);
      const right = Math.min(view.innerWidth, bounds.right);
      const hidden = doc.hidden || bottom - top < diameter || right - left < diameter ||
        thread.closest('[inert], [hidden], [aria-hidden="true"]')
        || view.getComputedStyle(thread).visibility === "hidden";
      // Keep number buttons in the margin so the next words can still be selected.
      const x = Math.max(left, Math.min(view.innerWidth - diameter - 2, right - diameter / 2));
      const occupied: number[] = [];
      buttons.current.forEach((button, index) => {
        if (!button) return;
        const range = ranges.current[index];
        const rect = !hidden && range && [...range.getClientRects()].reverse().find(line =>
          line.width > 0 && line.height > 0 && line.bottom > top && line.top < bottom && line.right > left && line.left < right);
        button.hidden = !rect;
        if (!rect) return;
        const row = Math.max(top, Math.min(bottom - diameter, rect.top + (rect.height - diameter) / 2));
        const offsets = [0, ...occupied.flatMap((_, i) => [i + 1, -i - 1])];
        const y = offsets.map(offset => row + offset * diameter).find(candidate =>
          candidate >= top && candidate + diameter <= bottom &&
          occupied.every(other => Math.abs(other - candidate) >= diameter)) ?? row;
        occupied.push(y);
        button.style.left = x + "px";
        button.style.top = y + "px";
      });
    };

    let frame = 0;
    let changed = true;
    const schedule = () => {
      if (frame) return;
      frame = view.requestAnimationFrame(() => {
        frame = 0;
        if (changed) locate();
        changed = false;
        position();
      });
    };
    const mutations = new view.MutationObserver(records => {
      if (records.some(record => record.type !== "attributes" || record.attributeName === "data-chat-reply")) changed = true;
      schedule();
    });
    const visibility = ["hidden", "inert", "aria-hidden", "class", "style"];
    mutations.observe(thread, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["data-chat-reply", "open", ...visibility],
    });
    for (let parent = thread.parentElement; parent; parent = parent.parentElement) {
      mutations.observe(parent, { attributes: true, attributeFilter: visibility });
    }
    const resize = view.ResizeObserver && new view.ResizeObserver(schedule);
    resize?.observe(thread);
    doc.addEventListener("scroll", schedule, true);
    doc.addEventListener("visibilitychange", schedule);
    doc.addEventListener("transitionend", schedule, true);
    doc.addEventListener("animationend", schedule, true);
    view.addEventListener("resize", schedule);
    schedule();
    return () => {
      view.cancelAnimationFrame(frame);
      mutations.disconnect();
      resize?.disconnect();
      doc.removeEventListener("scroll", schedule, true);
      doc.removeEventListener("visibilitychange", schedule);
      doc.removeEventListener("transitionend", schedule, true);
      doc.removeEventListener("animationend", schedule, true);
      view.removeEventListener("resize", schedule);
      clear();
      if (highlight && !highlight.size && registry.get(highlightName) === highlight) registry.delete(highlightName);
    };
  }, [threadRef, references]);

  return createPortal(references.map((reference, index) => {
    const number = index + 1;
    const label = t("查看注释 " + number, "View annotation " + number);
    return <button type="button" hidden key={reference.messageId + ":" + (reference.textOffset ?? "") + ":" + reference.text}
      ref={node => { buttons.current[index] = node; }}
      aria-label={label} title={reference.comment || label}
      className="fixed z-[90] size-[18px] cursor-pointer select-none rounded-full bg-blue-600 text-center text-[11px] font-semibold leading-[18px] text-white shadow-sm ring-1 ring-white/80 hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-500"
      onMouseDown={event => event.preventDefault()}
      onClick={() => {
        const range = ranges.current[index];
        if (range && threadRef.current?.contains(range.startContainer)) onEdit(reference, range.cloneRange());
      }}>{number}</button>;
  }), document.body);
}

export function ChatAnnotationMarks(props: Props) {
  const references = useMemo(() => props.references.filter(reference => reference.type === "assistant_text"), [props.references]);
  if (!references.length || typeof document === "undefined") return null;
  return <AnnotationLayer {...props} references={references} />;
}
