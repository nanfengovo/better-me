/** @jsxRuntime automatic */
import { memo, type RefObject } from "react";
import type { AgentExecutionSummary } from "@better-me/agent-contracts";
import { AlertTriangle, Bot, Check, Copy, FileText, Loader2, RefreshCw } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { ChatMessage } from "../../services/agent-client";
import type { ChatGptClient } from "../../services/chatgpt-client";
import type { AntigravityAcpClient } from "../../services/acp-client";
import type { NativeAccountsClient } from "../../services/native-accounts-client";
import { isQuotaOrRateLimitError } from "../../lib/quota-fallback";
import { AgentMarkdownRenderer } from "../AgentMarkdownRenderer";
import { PhoneJobSearchLink } from "./PhoneJobSearchLink";
import { legacyAgentCardKind, presentChatReply } from "../../lib/legacy-agent-card";
import { LegacyAgentCardOutput } from "./LegacyAgentCardOutput";
import { AgentSpeechControl, type useAgentSpeech } from "../AgentSpeechControl";
import { QuotaAccountSwitchBar } from "../ChatGptComposerMenu";
import { AntigravityQuickLoginBar } from "../composer/AntigravityQuickLoginBar";
import { WorkspaceBudgetQuickExpandBar } from "../composer/WorkspaceBudgetQuickExpandBar";
import { ChatReplyStatus, canRequestPartialReplyRepair } from "./ChatReplyStatus";
import { AgentExecutionVisualizer } from "../agent-visualizer/AgentExecutionVisualizer";
import { RunLauncher } from "../agent-runs/RunLauncher";
import { getMessageExecutionSummary } from "../agent-visualizer/execution-state";
import { AgentReplyActionsCard } from "./AgentReplyActionsCard";
import { SentChatAnnotations } from "./ChatAnnotations";
import { buildFallbackResumeShareRequestCard, shouldSynthesizeResumeShareRequest } from "../../lib/resume-share-request";
import type { StrategyBriefingData } from "./StrategyBriefingCanvas";
import type { ProposalReviewStateMap } from "./ProposalReviewPrimitive";

export interface AdvisorChatRowCallbacks {
  handleCopy: (text: string, id: string) => void;
  restoreA2ui?: (taskId: string, replyId: string) => Promise<void>;
  handleSendMessage: (messageText?: string, options?: { a2ui?: ChatMessage["a2ui"]; authorizeResumeShare?: boolean; clarificationReply?: boolean; clarificationReplyTo?: string; replyRetry?: boolean; interviewBriefing?: ChatMessage["interviewBriefing"]; requestedAction?: ChatMessage["requestedAction"] }) => Promise<boolean>;
  decideResumeProposal: (
    key: string,
    action: NonNullable<ChatMessage["actions"]>[number],
    approve: boolean,
  ) => Promise<void>;
  setSubmittedClarification: (key: string, formattedAnswer: string) => void;
  approveResumeShareRequest?: (key: string, continuePrompt: string) => Promise<void>;
  dismissResumeShareRequest?: (key: string) => void;
  openStrategyBriefing: (briefing: StrategyBriefingData) => void;
  chatGptClient?: ChatGptClient;
  acpClient?: AntigravityAcpClient;
  nativeAccountsClient?: NativeAccountsClient;
  handleQuotaSwitched: (summary: string) => void;
  openComposerModelPicker: () => void;
  rootScopeKey?: string;
  retrySendDraft?: () => Promise<boolean>;
  startNewThread?: () => void;
}

export interface AdvisorChatMessageRowProps {
  msg: ChatMessage;
  previous?: ChatMessage;
  isDark: boolean;
  t: UiTranslator;
  copiedId: string | null;
  isLastAssistant: boolean;
  chatLoading: boolean;
  postRunSummary?: AgentExecutionSummary;
  speech: ReturnType<typeof useAgentSpeech>;
  resumeProposalStates: ProposalReviewStateMap;
  submittedClarifications: Record<string, string>;
  canShareResume?: boolean;
  shareResumeEnabled?: boolean;
  resumeShareRequestStates?: Record<string, "approved" | "dismissed">;
  callbacksRef: RefObject<AdvisorChatRowCallbacks>;
}

export const AdvisorChatMessageRow = memo(function AdvisorChatMessageRow({
  msg,
  previous,
  isDark,
  t,
  copiedId,
  isLastAssistant,
  chatLoading,
  postRunSummary,
  speech,
  resumeProposalStates,
  submittedClarifications,
  canShareResume = false,
  shareResumeEnabled = false,
  resumeShareRequestStates,
  callbacksRef,
}: AdvisorChatMessageRowProps) {
  const trustedDocument = msg.meta?.source === "agent-host" && msg.meta.status === "ready" && Boolean(msg.blocks?.length || msg.documentFailure || msg.documentOrder?.length);
  const legacyCard = trustedDocument ? undefined : legacyAgentCardKind(msg);
  const partialRetry = isLastAssistant && !chatLoading && canRequestPartialReplyRepair(msg, previous)
    ? (prompt: string) => void callbacksRef.current?.handleSendMessage(prompt) : undefined;
  const { actions: baseActions, displayContent, clarificationReplyTo } = presentChatReply(msg, isLastAssistant);
  const isCopied = copiedId === msg.id;
  const isLocalErrorNotice = msg.role === "assistant" && !msg.meta && msg.id.startsWith("msg-err-");
  const cleanErrorText = isLocalErrorNotice ? msg.content.replace(/^(?:⚠️\s*)+/, "").trim() : "";
  const isBudgetOrConflictError =
    isLocalErrorNotice && /HTTP 409|预算|共享额度|主动运行时长|active_time_budget|未接受本次操作/i.test(cleanErrorText);
  const hasSpecificBudgetDetail =
    isBudgetOrConflictError && /主动运行时长|共享额度|共识与进度|一键扩容|active_time_budget/i.test(cleanErrorText);
  const isQuotaError = isLocalErrorNotice && isQuotaOrRateLimitError(cleanErrorText);
  const isAntigravityAuthError =
    isLocalErrorNotice &&
    /antigravity_auth_required|Antigravity.*Google.*登录|Antigravity CLI.*Google/i.test(cleanErrorText);
  const resolvedExecSummary = getMessageExecutionSummary(msg.meta) ?? postRunSummary;

  return (
    <div
      className={`advisor-chat-msg-row flex flex-col ${msg.role === "user" ? "items-end" : "items-start"} space-y-2`}
    >
      {isLocalErrorNotice ? (
        <div
          role="alert"
          data-testid="agent-local-error-notice"
          className={`max-w-[88%] rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
            isDark
              ? "border-amber-500/28 bg-amber-500/[0.08] text-amber-100"
              : "border-amber-200/90 bg-amber-50/80 text-amber-950"
          }`}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              size={14}
              aria-hidden="true"
              className={`mt-0.5 shrink-0 ${isDark ? "text-amber-400" : "text-amber-600"}`}
            />
            <div className="min-w-0 space-y-1">
              <p className="font-medium leading-snug">{cleanErrorText}</p>
              {isBudgetOrConflictError && !hasSpecificBudgetDetail && (
                <p className={`text-[11px] leading-snug ${isDark ? "text-amber-200/75" : "text-amber-800/80"}`}>
                  {t(
                    "请求在调用模型前被本机任务守卫拦截（常见原因：当前工作区活动时长预算已达上限）。可直接使用下方一键扩容或在 Agent 侧栏「共识与进度」中调整预算。",
                    "Blocked by the local task guard before reaching the model (often due to workspace active-time budget). Expand in one click below or adjust in the Agent sidebar Consensus & Progress tab.",
                  )}
                </p>
              )}
              {isBudgetOrConflictError && (
                <WorkspaceBudgetQuickExpandBar
                  rootScopeKey={callbacksRef.current?.rootScopeKey}
                  onRetrySend={
                    callbacksRef.current?.retrySendDraft
                      ? () => callbacksRef.current?.retrySendDraft?.()
                      : undefined
                  }
                  onStartNewThread={callbacksRef.current?.startNewThread}
                  compact
                />
              )}
              {isQuotaError && (
                <QuotaAccountSwitchBar
                  client={callbacksRef.current?.chatGptClient}
                  acpClient={callbacksRef.current?.acpClient}
                  nativeAccountsClient={callbacksRef.current?.nativeAccountsClient}
                  onSwitched={(summary) => callbacksRef.current?.handleQuotaSwitched(summary)}
                  onOpenModelPicker={() => callbacksRef.current?.openComposerModelPicker()}
                />
              )}
              {isAntigravityAuthError && (
                <AntigravityQuickLoginBar
                  acpClient={callbacksRef.current?.acpClient}
                  onRetrySend={
                    callbacksRef.current?.retrySendDraft
                      ? () => {
                          void callbacksRef.current?.retrySendDraft?.();
                        }
                      : undefined
                  }
                />
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          className={`rounded-2xl px-4 py-3 text-[13px] leading-[1.72] group relative transition-colors ${
            msg.role === "user"
              ? "max-w-[82%] bg-[linear-gradient(90deg,#137CEF_0%,#3D69E6_52%,#525BDD_100%)] text-white rounded-br-xs shadow-[0_8px_20px_-8px_rgba(37,99,235,0.42),inset_0_1px_0_rgba(255,255,255,0.3)]"
              : isDark
                ? "w-full max-w-[92%] bg-[var(--ui-surface-raised,#1e232d)] text-[var(--ui-text,#f8fafc)] border border-[var(--bm-bento-border,rgba(255,255,255,0.11))] shadow-[var(--bm-specular-rim),var(--bm-shadow-card)] rounded-bl-xs"
                : "w-full max-w-[92%] bg-[var(--ui-surface,#ffffff)] text-[var(--ui-text,#0f172a)] border border-[var(--bm-bento-border,rgba(148,163,184,0.24))] shadow-[var(--bm-specular-rim),var(--bm-shadow-card)] rounded-bl-xs"
          }`}
        >
          {msg.role === "user" ? (
            <>
              {msg.content && (
                msg.submittedA2ui || msg.content === "A2UI" ? (
                  <p className="bm-a2ui-user-pill">✓ {t("已提交交互选择", "Submitted interactive choice")}</p>
                ) : (
                  <p className="whitespace-pre-wrap text-xs leading-relaxed">{msg.content}</p>
                )
              )}
              <SentChatAnnotations references={msg.references} t={t} />
              {msg.references?.filter(reference => reference.type === "resume_text").map((reference, index) => (
                <div key={`${msg.id}-reference-${index}`} className="mt-2 max-w-full rounded-xl border border-white/20 bg-black/10 p-2.5 text-[11px]">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold opacity-85">
                    <FileText size={12} />
                    {reference.sourceLabel}
                  </div>
                  <blockquote className="max-h-24 overflow-auto whitespace-pre-wrap border-l-2 border-white/50 pl-2 opacity-90">
                    {reference.text}
                  </blockquote>
                </div>
              ))}
              {!!msg.attachments?.length && (
                <div className="mt-2 grid max-w-[320px] grid-cols-2 gap-2">
                  {msg.attachments.map((attachment, index) => (
                    <figure key={`${msg.id}-image-${index}`} className="overflow-hidden rounded-lg border border-white/25 bg-black/10">
                      <img src={attachment.dataUrl} alt={attachment.name} className="max-h-48 w-full object-contain" decoding="async" loading="lazy" />
                      <figcaption className="truncate px-2 py-1 text-[10px] opacity-80">{attachment.name}</figcaption>
                    </figure>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 pb-1.5 mb-2 border-b border-slate-200/70 dark:border-white/[0.07]">
                <div className="flex items-center gap-1.5 font-semibold text-[11px] text-emerald-600 dark:text-emerald-400">
                  <Bot size={13} />
                  <span>{t("Career Copilot", "Career Copilot")}</span>
                </div>
                <button
                  type="button"
                  onClick={() => callbacksRef.current?.handleCopy(msg.content, msg.id)}
                  className={`opacity-70 hover:opacity-100 px-1.5 py-0.5 rounded-md text-[10px] flex items-center gap-1 transition-colors cursor-pointer ${
                    isDark
                      ? "hover:bg-[var(--ui-surface-soft,#363842)] text-[var(--ui-text-muted,#a7adbd)] hover:text-white"
                      : "hover:bg-slate-100 text-slate-500 hover:text-slate-800"
                  }`}
                  title={t("复制此回答", "Copy response")}
                >
                  {isCopied ? (
                    <>
                      <Check size={11} className="text-emerald-500" />
                      <span className="text-emerald-500 font-medium">{t("已复制", "Copied")}</span>
                    </>
                  ) : (
                    <>
                      <Copy size={11} />
                      <span>{t("复制", "Copy")}</span>
                    </>
                  )}
                </button>
              </div>
              <AgentSpeechControl message={msg} speech={speech} />
              {msg.meta?.taskId && <RunLauncher taskId={msg.meta.taskId} sequence={msg.meta.runTrace?.activity?.at(-1)?.sequence}/>}
              <ChatReplyStatus message={msg} previous={previous} isDark={isDark} pending={chatLoading}
                onRetry={isLastAssistant ? request => void callbacksRef.current?.handleSendMessage(request.content, { replyRetry: true, interviewBriefing: request.interviewBriefing, requestedAction: request.requestedAction }) : undefined} />
              {resolvedExecSummary && (
                <AgentExecutionVisualizer
                  variant="wide"
                  live={false}
                  summary={resolvedExecSummary}
                  provider={msg.meta?.provider}
                  providerLabel={msg.meta?.providerLabel}
                  modelLabel={msg.meta?.model}
                  isDark={isDark}
                />
              )}
              {isLastAssistant && msg.meta?.status === "truncated" && (
                <button
                  type="button"
                  className={`agent-continue-reply ${isDark ? "is-dark" : ""}`}
                  onClick={() =>
                    void callbacksRef.current?.handleSendMessage(
                      t(
                        "请从上一条不完整回复的结束处继续，避免重复已写内容，并补完尚未回答的部分。",
                        "Continue from the end of the previous incomplete reply, avoid repeating completed text, and finish any unanswered parts.",
                      ),
                    )
                  }
                  disabled={chatLoading}
                >
                  {chatLoading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                  <span>{chatLoading ? t("正在补全…", "Continuing…") : t("继续补完", "Continue reply")}</span>
                </button>
              )}
              {legacyCard ? (
                <LegacyAgentCardOutput kind={legacyCard} source={msg.content} shared={shareResumeEnabled} pending={chatLoading} t={t}
                  retry={isLastAssistant ? prompt => void callbacksRef.current?.handleSendMessage(prompt) : undefined} />
              ) : (
                <AgentMarkdownRenderer
                  content={displayContent}
                  replyBlocks={msg.role === "assistant" && msg.meta?.source === "agent-host" && msg.meta.status === "ready" ? msg.blocks : undefined}
              documentOrder={msg.meta?.source === "agent-host" && msg.meta.status === "ready" ? msg.documentOrder : undefined}
              documentFailure={msg.meta?.source === "agent-host" && msg.meta.status === "ready" ? msg.documentFailure : undefined}
                  isDark={isDark}
                  replyId={msg.role === "assistant" && !msg.meta?.localInvestigation ? msg.id : undefined}
                  scopeKey={callbacksRef.current?.rootScopeKey}
                  onQuickPrompt={
                    isLastAssistant && !chatLoading
                      ? (prompt) => void callbacksRef.current?.handleSendMessage(prompt)
                      : undefined
                  }
                  onPartialRetry={partialRetry}
                  programTaskId={trustedDocument && !msg.meta?.localInvestigation ? msg.meta?.taskId : undefined}
                  programInteractive={isLastAssistant && !chatLoading}
                  interactiveDisabled={chatLoading&&!trustedDocument}
                />
              )}
              {msg.phoneCollectionSessionId && <PhoneJobSearchLink sessionId={msg.phoneCollectionSessionId} t={t} />}
            </>
          )}
        </div>
      )}

      {(() => {
        const effectiveActions =
          isLastAssistant &&
          canShareResume &&
          !shareResumeEnabled &&
          !baseActions.some((action) => action.type === "resume_share_request") &&
          (legacyCard || shouldSynthesizeResumeShareRequest(msg.content))
            ? [...baseActions, buildFallbackResumeShareRequestCard(t)]
            : baseActions;
        if (effectiveActions.length === 0) return null;
        return (
          <AgentReplyActionsCard
            taskId={msg.meta?.taskId} msgId={msg.id}
            actions={effectiveActions}
            isDark={isDark}
            t={t}
            copiedId={copiedId}
            onCopy={(text, id) => callbacksRef.current?.handleCopy(text, id)}
            resumeProposalStates={resumeProposalStates}
            onDecideResumeProposal={(key, action, approve) =>
              callbacksRef.current?.decideResumeProposal(key, action, approve) ?? Promise.resolve()
            }
            chatBusy={chatLoading}
            clarificationActive={isLastAssistant}
            submittedClarifications={submittedClarifications}
            onRestoreA2ui={(taskId, replyId) => void callbacksRef.current?.restoreA2ui?.(taskId, replyId)}
            onSubmitA2ui={isLastAssistant && msg.meta?.taskId && !chatLoading
              ? async submission => submission.replyId === msg.id &&
                ((await callbacksRef.current?.handleSendMessage("A2UI", { a2ui: submission })) ?? false)
              : undefined}
            onSubmitClarification={async (key, formattedAnswer) => {
              const sent = (await callbacksRef.current?.handleSendMessage(formattedAnswer, { clarificationReply: true, clarificationReplyTo })) ?? false;
              if (sent) callbacksRef.current?.setSubmittedClarification(key, formattedAnswer);
              return sent;
            }}
            onSelectNextStep={async (nextPrompt) => {
              await callbacksRef.current?.handleSendMessage(nextPrompt);
            }}
            onOpenStrategyBriefing={(briefing) => {
              callbacksRef.current?.openStrategyBriefing(briefing);
            }}
            canShareResume={canShareResume}
            shareResumeEnabled={shareResumeEnabled}
            resumeShareRequestStates={resumeShareRequestStates}
            onApproveResumeShareRequest={(key, prompt) => callbacksRef.current?.approveResumeShareRequest?.(key, prompt)}
            onDismissResumeShareRequest={(key) => callbacksRef.current?.dismissResumeShareRequest?.(key)}
          />
        );
      })()}
    </div>
  );
});
