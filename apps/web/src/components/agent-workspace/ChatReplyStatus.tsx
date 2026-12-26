/** @jsxRuntime automatic */
import { RefreshCw } from "lucide-react";
import { isEmptyInterviewDefense } from "../../lib/legacy-agent-card";
import { useUiPreferences } from "../../lib/ui-preferences";
import type { ChatMessage } from "../../services/agent-client";
import { AgentReplyMeta } from "../AgentReplyMeta";

/** Only offer a narrowly scoped new presentation request for a saved,
 * ordinary text turn. Do not resend original protected inputs, forms or actions. */
export function canRequestPartialReplyRepair(message: ChatMessage, previous: ChatMessage | undefined): boolean {
  return Boolean(message.role === "assistant" && message.meta?.source === "agent-host" && message.meta.status === "ready"
    && message.documentFailure && !message.meta.localInvestigation && !message.actions?.length
    && previous?.role === "user" && previous.content.trim() && !previous.attachments?.length && !previous.references?.length
    && !previous.a2ui && !previous.submittedA2ui && !previous.requestedAction && !previous.interviewBriefing);
}

/** Keep unusable legacy cards out of the UI. The Host evaluates the user's actual requirements. */
export function ChatReplyStatus({ message, previous, onRetry, pending, hideMissingMeta, isDark }: {
  message: ChatMessage;
  previous?: ChatMessage;
  onRetry?: (request: ChatMessage) => void;
  pending: boolean;
  hideMissingMeta?: boolean;
  isDark?: boolean;
}) {
  const { t } = useUiPreferences();
  const { meta, content, actions } = message;
  if (!meta && message.id.startsWith("companion-error-")) return null;
  const request = previous?.role === "user" && previous.content.trim() ? previous : undefined;
  const missingAnswer = actions?.some(isEmptyInterviewDefense);
  const hostReady = message.role === "assistant" && meta?.source === "agent-host" && meta.status === "ready";
  const documentPartial = Boolean(hostReady && message.documentFailure);
  const incomplete = !documentPartial && message.role === "assistant" && (meta?.status === "ready" || !meta)
    && (missingAnswer || (!content.trim() && !actions?.length && !(hostReady && message.blocks?.length)));
  const canRetry = !meta?.localInvestigation && request && onRetry && !request.attachments?.length && !request.references?.length;
  return <>
    {meta?.localInvestigation && <small className="block text-[11px] text-[var(--ui-text-secondary)]">
      {t("本机调查 · 下次查阅需重新选择资料", "Local investigation · Select sources again for another read")}
    </small>}
    {(!hideMissingMeta || meta) && (
      <AgentReplyMeta meta={documentPartial && meta ? { ...meta, completeness: "partial" } : incomplete && meta ? { ...meta, status: "truncated" } : meta} compact isDark={isDark} />
    )}
    {incomplete && (
      <div className="my-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs">
        <span role="status">{missingAnswer
          ? t("这条答辩卡缺少示范回答。", "This card has no sample answer.")
          : t("这条回复缺少正文。", "This reply has no content.")}</span>
        {canRetry && (
          <button type="button" className={isDark ? "agent-continue-reply is-dark" : "agent-continue-reply"}
            disabled={pending} onClick={() => onRetry(request)}>
            <RefreshCw size={12} aria-hidden="true" />
            {t("重新生成", "Regenerate")}
          </button>
        )}
      </div>
    )}
  </>;
}
