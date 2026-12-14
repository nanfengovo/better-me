/** @jsxRuntime automatic */
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { Check, MessageSquareQuote, X } from "lucide-react";
import type { AssistantTextReference, ChatReference } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { AgentVoiceTray, AgentVoiceTriggerButton, useCompanionVoiceInput } from "../AgentVoiceInput";
import { ChatAnnotationMarks } from "./ChatAnnotationMarks";
import "./chat-quote-selection.css";

type Excerpt = Pick<AssistantTextReference, "messageId" | "text" | "textOffset"> & { range: Range };

function readQuote(thread: HTMLElement | null): Excerpt | undefined {
  const selection = window.getSelection();
  if (!thread || !selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const element = common instanceof Element ? common : common.parentElement;
  const source = element?.closest<HTMLElement>("[data-chat-reply]");
  if (!source?.dataset.chatReply || !thread.contains(source) || element?.closest("button, input, textarea")) return;
  const text = selection.toString().trim();
  if (!text) return;
  const prefix = source.ownerDocument.createRange();
  prefix.selectNodeContents(source);
  prefix.setEnd(range.startContainer, range.startOffset);
  const offset = prefix.toString().length;
  const textOffset = offset + (range.toString().match(/^\s*/)?.[0].length ?? 0);
  return { messageId: source.dataset.chatReply, text, textOffset, range: range.cloneRange() };
}

function sameExcerpt(ref: ChatReference, excerpt: Excerpt): ref is AssistantTextReference {
  return ref.type === "assistant_text" && ref.messageId === excerpt.messageId && ref.text === excerpt.text
    && (ref.textOffset === undefined || ref.textOffset === excerpt.textOffset);
}

function QuoteEditor({ excerpt, previous, full, t, onConfirm, onCancel }: {
  excerpt: Excerpt;
  previous?: AssistantTextReference;
  full: boolean;
  t: UiTranslator;
  onConfirm: (comment: string) => void;
  onCancel: () => void;
}) {
  const editor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [comment, setComment] = useState(previous?.comment ?? "");
  const voice = useCompanionVoiceInput({
    active: true, disabled: full,
    onInsert: text => {
      setComment(value => value ? value + " " + text : text);
      input.current?.focus();
    },
  });
  const { range } = excerpt;
  useLayoutEffect(() => {
    const panel = editor.current;
    if (!panel) return;
    const place = () => {
      const rect = range.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      const top = rect.top - bounds.height - 8;
      const below = Math.min(window.innerHeight - bounds.height - 8, rect.bottom + 8);
      panel.style.top = Math.max(8, top >= 8 ? top : below) + "px";
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - bounds.width - 8)) + "px";
    };
    place();
    const observer = window.ResizeObserver && new window.ResizeObserver(place);
    observer?.observe(panel);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [range]);

  useEffect(() => {
    // Retain the visible excerpt when typing moves the browser selection into the editor.
    if (!window.CSS?.highlights || !window.Highlight) return;
    const name = "bm-chat-selection";
    const highlight = new window.Highlight(range);
    window.CSS.highlights.set(name, highlight);
    return () => {
      if (window.CSS.highlights.get(name) === highlight) window.CSS.highlights.delete(name);
    };
  }, [range]);

  const label = t("引用回复", "Quote reply");
  return createPortal(
    <div className="chat-quote-editor" ref={editor} role="group" aria-label={t("为选中文字添加注释", "Annotate selected text")}>
      <AgentVoiceTray voice={voice} disabled={full} t={t} />
      <div className="chat-quote-row">
        <MessageSquareQuote size={15} aria-hidden="true" />
        {full ? <span className="flex-1">{t("最多引用 5 段", "Up to 5 quotes")}</span> : <>
          <textarea ref={input} rows={1} aria-label={t("注释内容", "Annotation")} placeholder={label}
            value={comment} onChange={event => setComment(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.stopPropagation();
                onConfirm(comment.trim());
              }
            }} />
          <AgentVoiceTriggerButton voice={voice} disabled={false} t={t} />
        </>}
        <button type="button" aria-label={t("取消注释", "Cancel annotation")} onClick={onCancel}>
          <X size={14} aria-hidden="true" />
        </button>
        {!full && <button type="button" aria-label={label} title={t("确认引用（Enter）", "Confirm quote (Enter)")}
          className="chat-quote-confirm" onClick={() => onConfirm(comment.trim())}>
          <Check size={16} aria-hidden="true" />
        </button>}
      </div>
    </div>, document.body,
  );
}

export function ChatQuoteSelection({ threadRef, composerRef, references, setReferences, t }: {
  threadRef: RefObject<HTMLDivElement | null>;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  references: ChatReference[];
  setReferences: Dispatch<SetStateAction<ChatReference[]>>;
  t: UiTranslator;
}) {
  const [excerpt, setExcerpt] = useState<Excerpt>();
  useEffect(() => {
    const update = () => {
      if (document.activeElement?.closest(".chat-quote-editor")) return;
      setExcerpt(readQuote(threadRef.current));
    };
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest(".chat-quote-editor"))) setExcerpt(undefined);
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [threadRef]);

  const close = () => {
    window.getSelection()?.removeAllRanges();
    setExcerpt(undefined);
  };
  useEffect(() => {
    if (!excerpt) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [excerpt]);

  const previous = excerpt && references.find((ref): ref is AssistantTextReference => sameExcerpt(ref, excerpt));
  const confirm = (comment: string) => {
    if (!excerpt || !threadRef.current?.contains(excerpt.range.startContainer)) return;
    const reference: AssistantTextReference = {
      type: "assistant_text", messageId: excerpt.messageId, text: excerpt.text, textOffset: excerpt.textOffset, sourceLabel: t("Agent 回复", "Agent reply"),
      ...(comment && { comment }),
    };
    setReferences(current => {
      const index = current.findIndex(ref => sameExcerpt(ref, excerpt));
      if (index >= 0) return current.map((ref, position) => position === index ? reference : ref);
      return current.length >= 5 ? current : [...current, reference];
    });
    close();
    composerRef.current?.focus();
  };
  return <>
    <ChatAnnotationMarks threadRef={threadRef} references={references} t={t}
      onEdit={(ref, range) => setExcerpt({ messageId: ref.messageId, text: ref.text, textOffset: ref.textOffset, range })} />
    {excerpt && <QuoteEditor key={excerpt.messageId + ":" + excerpt.textOffset + ":" + excerpt.text} excerpt={excerpt} previous={previous}
      full={!previous && references.length >= 5} t={t} onConfirm={confirm} onCancel={close} />}
  </>;
}
