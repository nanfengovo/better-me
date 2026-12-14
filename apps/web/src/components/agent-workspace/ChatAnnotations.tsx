/** @jsxRuntime automatic */
import { useId, useState, type Dispatch, type SetStateAction } from "react";
import { Check, ChevronDown, MessageSquareQuote, Pencil, X } from "lucide-react";
import type { AssistantTextReference, ChatReference } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";

type AnnotationProps = {
  references: ChatReference[];
  setReferences: Dispatch<SetStateAction<ChatReference[]>>;
  t: UiTranslator;
};

const iconButton = "chat-annotation-action inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-current/10 focus-visible:outline-2 focus-visible:outline-blue-500";

function AnnotationRow({ reference, number, onEdit, onRemove, t }: {
  reference: AssistantTextReference;
  number: number;
  onEdit: (value: string) => void;
  onRemove: () => void;
  t: UiTranslator;
}) {
  const [editing, setEditing] = useState(false);
  const editLabel = editing
    ? t(`完成编辑注释 ${number}`, `Finish editing annotation ${number}`)
    : t(`编辑注释 ${number}`, `Edit annotation ${number}`);
  return <li className="flex min-w-0 items-start gap-2 px-2 py-2">
    <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-blue-500/10 text-[11px] font-semibold">{number}</span>
    <div className="min-w-0 flex-1 text-xs leading-5 [overflow-wrap:anywhere]">
      <blockquote className="m-0 max-h-20 overflow-y-auto whitespace-pre-wrap text-[var(--ui-text-secondary)]">{reference.text}</blockquote>
      {editing ? (
        <div className="mt-1 rounded-lg border border-[var(--ui-border)] bg-[var(--ui-input)] px-2 py-1 focus-within:border-blue-500">
          <textarea autoFocus rows={2} value={reference.comment ?? ""}
            aria-label={t(`注释 ${number} 的回复`, `Reply to annotation ${number}`)}
            className="block max-h-28 w-full resize-none bg-transparent text-[var(--ui-text)] outline-none"
            onChange={event => onEdit(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
                event.preventDefault();
                event.stopPropagation();
                setEditing(false);
              }
            }} />
        </div>
      ) : reference.comment && <p className="mt-1 whitespace-pre-wrap font-medium">{reference.comment}</p>}
    </div>
    <div className="flex shrink-0">
      <button type="button" className={iconButton} aria-label={editLabel} title={editLabel} onClick={() => setEditing(!editing)}>
        {editing ? <Check size={14} aria-hidden="true" /> : <Pencil size={13} aria-hidden="true" />}
      </button>
      <button type="button" className={iconButton} aria-label={t("移除引用", "Remove quote")}
        title={t(`移除注释 ${number}`, `Remove annotation ${number}`)} onClick={onRemove}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  </li>;
}

export function ChatAnnotations({ references, setReferences, t }: AnnotationProps) {
  const annotations = references.flatMap((reference, index) => reference.type === "assistant_text" ? [{ reference, index }] : []);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const count = annotations.length;
  if (!count) return null;
  const label = t(`${count} 条注释`, count === 1 ? "1 annotation" : `${count} annotations`);
  const removeLabel = count === 1 ? t("移除引用", "Remove quote") : t("移除全部注释", "Remove all annotations");
  return <div className="min-w-0 text-[var(--ui-text)]">
    <div className="inline-flex max-w-full items-center rounded-full border border-[var(--ui-border)] bg-blue-500/[0.06] px-1 text-xs font-medium">
      <button type="button" aria-label={label} aria-expanded={expanded} aria-controls={listId}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2 py-1.5 hover:bg-current/5"
        onClick={() => setExpanded(!expanded)}>
        <MessageSquareQuote size={14} aria-hidden="true" />{label}
        <ChevronDown size={13} aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
      </button>
      {(!expanded || count > 1) && <button type="button" className={iconButton} aria-label={removeLabel} title={removeLabel}
        onClick={() => setReferences(previous => previous.filter(reference => reference.type !== "assistant_text"))}>
        <X size={13} aria-hidden="true" />
      </button>}
    </div>
    {expanded && <ol id={listId} aria-label={t("待发送注释", "Pending annotations")}
      className="mt-1.5 max-h-[min(28dvh,16rem)] list-none divide-y divide-[var(--ui-border)] overflow-y-auto overscroll-contain rounded-xl border border-[var(--ui-border)] bg-[var(--ui-surface)] p-0">
      {annotations.map(({ reference, index }, order) => (
        <AnnotationRow key={reference.messageId + ":" + reference.textOffset + ":" + reference.text} reference={reference} number={order + 1} t={t}
          onEdit={comment => setReferences(previous => previous.map((item, position) =>
            position === index && item.type === "assistant_text" ? { ...item, comment: comment || undefined } : item))}
          onRemove={() => setReferences(previous => previous.filter((_, position) => position !== index))} />
      ))}
    </ol>}
  </div>;
}

export function SentChatAnnotations({ references, t }: { references?: ChatReference[]; t: UiTranslator }) {
  const annotations = references?.filter(reference => reference.type === "assistant_text");
  if (!annotations?.length) return null;
  return <ol aria-label={t("已发送注释", "Sent annotations")}
    className="mt-1.5 list-none divide-y divide-white/20 rounded-xl border border-white/20 bg-black/10 px-2.5 [overflow-wrap:anywhere]">
    {annotations.map((reference, index) => (
      <li key={index} className="flex min-w-0 items-start gap-2 py-2">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-white/15 text-[11px] font-semibold">{index + 1}</span>
        <div className="min-w-0 flex-1">
          <blockquote className="m-0 max-h-24 overflow-y-auto whitespace-pre-wrap border-l-2 border-white/50 pl-2 text-[11px] leading-5 opacity-90">{reference.text}</blockquote>
          {reference.comment && <p className="mt-1 whitespace-pre-wrap">{reference.comment}</p>}
        </div>
      </li>
    ))}
  </ol>;
}
