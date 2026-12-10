/** @jsxRuntime automatic */
import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AgentExecutionSummary, AgentMessageReasoningEffort, HarvestedProjectEvidence } from "@better-me/agent-contracts";
import { BookOpenCheck, Bot, ChevronRight, Compass, FileText, Mic, PenLine, Search, X } from "lucide-react";
import { currentPrincipal } from "../../lib/identity";
import type { UiTranslator } from "../../lib/ui-preferences";
import {
  modelImageCapabilityDescription,
  modelImageCapabilityLabel,
  type ModelImageCapability,
} from "../../lib/model-image-capability";
import { isQuotaOrRateLimitError } from "../../lib/quota-fallback";
import type { ChatImageAttachment } from "../../lib/chat-images";
import {
  buildProactiveStrategyPrompt,
  type FactAuditQuickDecision,
  type ProactiveFactAuditItem,
  type ProactiveResumeIntake,
} from "../../lib/proactive-resume-intake";
import { buildFallbackResumeShareRequestCard, shouldSynthesizeResumeShareRequest } from "../../lib/resume-share-request";
import type { ChatMessage, ResumeTextReference } from "../../services/agent-client";
import type { ChatGptClient } from "../../services/chatgpt-client";
import type { AntigravityAcpClient } from "../../services/acp-client";
import type { NativeAccountsClient } from "../../services/native-accounts-client";
import { AgentMarkdownRenderer } from "../AgentMarkdownRenderer";
import { legacyAgentCardKind, recoverLegacyClarificationCard, sanitizeDuplicateCardJsonContent } from "../../lib/legacy-agent-card";
import { LegacyAgentCardOutput } from "./LegacyAgentCardOutput";
import { AgentReplyMeta } from "../AgentReplyMeta";
import { AgentSpeechControl, type useAgentSpeech } from "../AgentSpeechControl";
import { QuotaAccountSwitchBar } from "../ChatGptComposerMenu";
import { AntigravityQuickLoginBar } from "../composer/AntigravityQuickLoginBar";
import { WorkspaceBudgetQuickExpandBar } from "../composer/WorkspaceBudgetQuickExpandBar";
import { AntigravityArchMark } from "../composer/ModelPickerPopover";
import { AgentExecutionVisualizer } from "../agent-visualizer/AgentExecutionVisualizer";
import { getMessageExecutionSummary, type AgentExecutionState } from "../agent-visualizer/execution-state";
import { AgentReplyActionsCard, type ResumeProposalDecisionState } from "./AgentReplyActionsCard";
import { ProactiveImportIntakeCard } from "./ProactiveImportIntakeCard";
import type { ResumeRefactorPlanViewData } from "./ResumeRefactorCanvas";
import type { StrategyBriefingData } from "./StrategyBriefingCanvas";
import { AgentCompanionReply, CHAT_GUIDES } from "./companion-helpers";

const HISTORY_PAGE_SIZE = 40;

const CompletedPreviewBlocks = memo(function CompletedPreviewBlocks({ blocks }: { blocks?: readonly string[] }) {
  return blocks?.map((text, index) => (
    <span
      key={index}
      className={text.endsWith("\n") && (!index || blocks[index - 1]!.endsWith("\n")) ? "agent-companion-preview-lines" : undefined}
    >{text}</span>
  ));
});

export interface AgentCompanionThreadProps {
  chatThreadRef: RefObject<HTMLDivElement | null>;
  onScroll: () => boolean;
  isDark: boolean;
  t: UiTranslator;
  chatMessages: ChatMessage[];
  chatLoading: boolean;
  chatReferences: ResumeTextReference[];
  chatAttachments: ChatImageAttachment[];
  chatAttachmentError: string;
  readingChatAttachments: boolean;
  imageCapability: ModelImageCapability;
  shareResumeContext: boolean;
  onShareResumeContextChange: (next: boolean) => void;
  hasResumeBundle: boolean;
  proactiveIntake: ProactiveResumeIntake | null;
  proactiveSubmittedSummary?: string;
  auditDecisions: Record<string, FactAuditQuickDecision>;
  mountedProjects: HarvestedProjectEvidence[];
  onFactAuditDecision: (item: ProactiveFactAuditItem, decision: FactAuditQuickDecision) => void;
  onMountedProjectsChange: (projects: HarvestedProjectEvidence[]) => void;
  onDismissIntake: () => void;
  onIntakeSubmitted: (summary: string) => void;
  speech: ReturnType<typeof useAgentSpeech>;
  postRunSummaries: Record<string, AgentExecutionSummary>;
  liveExecutionState: AgentExecutionState | null;
  liveModelLabel: string;
  liveEffort?: AgentMessageReasoningEffort;
  typingReplyId: string | null;
  onFinishTyping: (messageId: string) => void;
  onTypingProgress: () => void;
  copiedActionId: string | null;
  onCopyAction: (text: string, id: string) => void;
  resumeProposalStates: Record<string, ResumeProposalDecisionState>;
  onDecideProposal: (key: string, action: NonNullable<ChatMessage["actions"]>[number], approve: boolean) => void;
  submittedClarifications: Record<string, string>;
  onMarkClarificationSubmitted: (key: string, formattedAnswer: string) => void;
  resumeShareRequestStates?: Record<string, "approved" | "dismissed">;
  onApproveResumeShareRequest?: (key: string, continuePrompt: string) => Promise<void> | void;
  onDismissResumeShareRequest?: (key: string) => void;
  onSendChat: (
    prompt?: string,
    options?: { authorizeResumeShare?: boolean; harvestedProjectsOverride?: HarvestedProjectEvidence[] },
  ) => Promise<boolean>;
  onOpenStrategyBriefing: (briefing: StrategyBriefingData) => void;
  onOpenRefactorPlan?: (plan: ResumeRefactorPlanViewData) => void;
  onSelectGuidePrompt: (prompt: string) => void;
  onOpenJobSearch?: () => void;
  onRemoveReference: (index: number) => void;
  onRemoveAttachment: (index: number) => void;
  onOpenAiConfig: () => void;
  chatGptClient: ChatGptClient;
  acpClient?: AntigravityAcpClient;
  nativeAccountsClient?: NativeAccountsClient;
  onQuotaSwitched: (summary: string) => void;
  onOpenModelPicker: () => void;
  onRetrySend?: () => void;
  onStartNewThread?: () => void;
  onOpenBudget?: () => void;
  rootScopeKey?: string;
}

export function AgentCompanionThread({
  chatThreadRef,
  onScroll,
  isDark,
  t,
  chatMessages,
  chatLoading,
  chatReferences,
  chatAttachments,
  chatAttachmentError,
  readingChatAttachments,
  imageCapability,
  shareResumeContext,
  onShareResumeContextChange,
  hasResumeBundle,
  proactiveIntake,
  proactiveSubmittedSummary,
  auditDecisions,
  mountedProjects,
  onFactAuditDecision,
  onMountedProjectsChange,
  onDismissIntake,
  onIntakeSubmitted,
  speech,
  postRunSummaries,
  liveExecutionState,
  liveModelLabel,
  liveEffort,
  typingReplyId,
  onFinishTyping,
  onTypingProgress,
  copiedActionId,
  onCopyAction,
  resumeProposalStates,
  onDecideProposal,
  submittedClarifications,
  onMarkClarificationSubmitted,
  resumeShareRequestStates,
  onApproveResumeShareRequest,
  onDismissResumeShareRequest,
  onSendChat,
  onOpenStrategyBriefing,
  onOpenRefactorPlan,
  onSelectGuidePrompt,
  onOpenJobSearch,
  onRemoveReference,
  onRemoveAttachment,
  onOpenAiConfig,
  chatGptClient,
  acpClient,
  nativeAccountsClient,
  onQuotaSwitched,
  onOpenModelPicker,
  onRetrySend,
  onStartNewThread,
  onOpenBudget,
  rootScopeKey,
}: AgentCompanionThreadProps) {
  const [oldestRevealedId, setOldestRevealedId] = useState<string | null>(null);
  const [readingFromId, setReadingFromId] = useState<string | null>(null);
  const anchor = useRef<{ node: HTMLElement; top: number } | null>(null);
  const start = useMemo(() => {
    const latestPage = Math.max(0, chatMessages.length - HISTORY_PAGE_SIZE);
    const pinnedId = oldestRevealedId ?? readingFromId;
    if (pinnedId === null) return latestPage;
    const revealed = chatMessages.findIndex(message => message.id === pinnedId);
    return revealed < 0 ? latestPage : Math.min(revealed, latestPage);
  }, [chatMessages, oldestRevealedId, readingFromId]);
  const visible = useMemo(() => chatMessages.slice(start), [chatMessages, start]);
  const revealEarlier = () => {
    const next = chatMessages[Math.max(0, start - HISTORY_PAGE_SIZE)];
    if (!next) return;
    const node = chatThreadRef.current?.querySelector<HTMLElement>("article.agent-companion-chat-message");
    if (node) anchor.current = { node, top: node.getBoundingClientRect().top };
    setOldestRevealedId(next.id);
  };
  useLayoutEffect(() => {
    const saved = anchor.current;
    anchor.current = null;
    const thread = chatThreadRef.current;
    if (saved && thread?.contains(saved.node)) {
      thread.scrollTop += saved.node.getBoundingClientRect().top - saved.top;
    }
  }, [oldestRevealedId, chatThreadRef]);
  const rawUser = currentPrincipal()?.displayName?.trim() ?? "";
  const cleanUser = rawUser && !/^(local user|本地用户|guest|访客)$/i.test(rawUser) ? rawUser : "";
  const lastAssistantId = (() => {
    for (let i = chatMessages.length - 1; i >= 0; i--) {
      if (chatMessages[i]?.role === "assistant") return chatMessages[i]!.id;
    }
    return undefined;
  })();

  return (
    <>
      <div
        className="agent-companion-chat-thread"
        ref={chatThreadRef}
        onScroll={() => {
          const followsLatest = onScroll();
          if (followsLatest && readingFromId !== null) setReadingFromId(null);
          if (!followsLatest && readingFromId === null) setReadingFromId(visible[0]?.id ?? null);
        }}
        data-testid="agent-companion-chat-thread"
        tabIndex={0}
        aria-label={t("对话记录", "Conversation history")}
      >
        {proactiveIntake && (
          <ProactiveImportIntakeCard
            intake={proactiveIntake}
            isDark={isDark}
            t={t}
            busy={chatLoading}
            shareResumeContext={shareResumeContext}
            onShareResumeContextChange={onShareResumeContextChange}
            submittedSummary={proactiveSubmittedSummary}
            auditDecisions={auditDecisions}
            onFactAuditDecision={onFactAuditDecision}
            mountedProjects={mountedProjects}
            onMountedProjectsChange={onMountedProjectsChange}
            onDismiss={onDismissIntake}
            onSubmitAnswers={async (formattedAnswers, authorizeResumeShare, extras) => {
              const promptText = buildProactiveStrategyPrompt(proactiveIntake, formattedAnswers, t, extras);
              const sent = await onSendChat(promptText, {
                authorizeResumeShare,
                harvestedProjectsOverride: extras.harvestedProjects,
              });
              if (sent) onIntakeSubmitted(formattedAnswers);
              return sent;
            }}
          />
        )}
        {start > 0 && (
          <button type="button" className="agent-companion-history-more" onClick={revealEarlier}>
            {t(`查看更早的消息（剩余 ${start} 条）`, `Show earlier messages (${start} remaining)`)}
          </button>
        )}
        {visible.map((message) => {
          const legacyCard = legacyAgentCardKind(message);
          const recoveredClarify = recoverLegacyClarificationCard(message);
          const displayContent = sanitizeDuplicateCardJsonContent(message, recoveredClarify);
          return (
          <article key={message.id} className={`agent-companion-chat-message ${message.role === "user" ? "is-user" : "is-assistant"}`}>
            {message.role === "user" ? (
              <>
                {message.content && <p className="agent-companion-chat-user-text">{message.content}</p>}
                {message.attachments?.length ? (
                  <div className="agent-companion-chat-sent-images">
                    {message.attachments.map((attachment, index) => (
                      <img
                        key={`${message.id}-image-${index}`}
                        src={attachment.dataUrl}
                        alt={t(`已发送图片：${attachment.name}`, `Sent image: ${attachment.name}`)}
                      />
                    ))}
                  </div>
                ) : null}
                {message.references?.map((reference, index) => (
                  <div key={`${message.id}-ref-${index}`} className="agent-companion-chat-quote">
                    <span>
                      <FileText size={11} />
                      {reference.sourceLabel}
                    </span>
                    <blockquote>{reference.text}</blockquote>
                  </div>
                ))}
              </>
            ) : (
              <>
                <div className="agent-companion-chat-assistant-head">
                  <div className="agent-companion-chat-assistant-label">
                    <Bot size={12} aria-hidden="true" />
                    <span>{t("Agent 伴侣", "Agent Companion")}</span>
                  </div>
                  <AgentSpeechControl message={message} speech={speech} />
                </div>
                {message.meta && <AgentReplyMeta meta={message.meta} compact isDark={isDark} />}
                {(getMessageExecutionSummary(message.meta) ?? postRunSummaries[message.id]) && (
                  <AgentExecutionVisualizer
                    variant="compact"
                    live={false}
                    summary={getMessageExecutionSummary(message.meta) ?? postRunSummaries[message.id]}
                    provider={message.meta?.provider}
                    providerLabel={message.meta?.providerLabel}
                    modelLabel={message.meta?.model}
                    isDark={isDark}
                  />
                )}
                {legacyCard ? (
                  <LegacyAgentCardOutput kind={legacyCard} source={message.content} shared={shareResumeContext} pending={chatLoading} t={t}
                    retry={message.id === lastAssistantId ? prompt => void onSendChat(prompt) : undefined} />
                ) : message.id === typingReplyId ? (
                  <AgentCompanionReply
                    content={displayContent}
                    animate
                    isDark={isDark}
                    skipLabel={t("显示完整回复", "Show full reply")}
                    messageId={message.id}
                    onComplete={onFinishTyping}
                    onProgress={onTypingProgress}
                  />
                ) : (
                  <AgentMarkdownRenderer content={displayContent} isDark={isDark} />
                )}
                {!message.meta && message.id.startsWith("companion-error-") && isQuotaOrRateLimitError(message.content) && (
                  <QuotaAccountSwitchBar
                    client={chatGptClient}
                    acpClient={acpClient}
                    nativeAccountsClient={nativeAccountsClient}
                    onSwitched={onQuotaSwitched}
                    onOpenModelPicker={onOpenModelPicker}
                  />
                )}
                {!message.meta &&
                  message.id.startsWith("companion-error-") &&
                  /antigravity_auth_required|Antigravity.*Google.*登录|Antigravity CLI.*Google/i.test(message.content) && (
                    <div className="mt-2">
                      <AntigravityQuickLoginBar acpClient={acpClient} onRetrySend={onRetrySend} />
                    </div>
                  )}
                {!message.meta &&
                  message.id.startsWith("companion-error-") &&
                  /HTTP 409|主动运行时长|共享额度|active_time_budget|未接受本次操作/i.test(message.content) && (
                    <div className="mt-2">
                      <WorkspaceBudgetQuickExpandBar
                        rootScopeKey={rootScopeKey}
                        onRetrySend={onRetrySend}
                        onStartNewThread={onStartNewThread}
                        onOpenBudget={onOpenBudget}
                        compact
                      />
                    </div>
                  )}
                {(() => {
                  const baseActions = recoveredClarify
                    ? [...(message.actions ?? []), recoveredClarify]
                    : (message.actions ?? []);
                  const effectiveActions =
                    message.id === lastAssistantId &&
                    hasResumeBundle &&
                    !shareResumeContext &&
                    !baseActions.some((action) => action.type === "resume_share_request") &&
                    (legacyCard || shouldSynthesizeResumeShareRequest(message.content))
                      ? [...baseActions, buildFallbackResumeShareRequestCard(t)]
                      : baseActions;
                  if (message.id === typingReplyId || effectiveActions.length === 0) return null;
                  return (
                    <div className="mt-2">
                      <AgentReplyActionsCard
                        msgId={message.id}
                        actions={effectiveActions}
                        isDark={isDark}
                        t={t}
                        copiedId={copiedActionId}
                        onCopy={onCopyAction}
                        resumeProposalStates={resumeProposalStates}
                        onDecideResumeProposal={onDecideProposal}
                        chatBusy={chatLoading}
                        submittedClarifications={submittedClarifications}
                        onSubmitClarification={async (key, formattedAnswer) => {
                          const sent = await onSendChat(formattedAnswer);
                          if (sent) onMarkClarificationSubmitted(key, formattedAnswer);
                          return sent;
                        }}
                        onSelectNextStep={async (nextPrompt) => {
                          await onSendChat(nextPrompt);
                        }}
                        onOpenStrategyBriefing={onOpenStrategyBriefing}
                        onOpenRefactorPlan={onOpenRefactorPlan}
                        canShareResume={hasResumeBundle}
                        shareResumeEnabled={shareResumeContext}
                        resumeShareRequestStates={resumeShareRequestStates}
                        onApproveResumeShareRequest={onApproveResumeShareRequest}
                        onDismissResumeShareRequest={onDismissResumeShareRequest}
                      />
                    </div>
                  );
                })()}
              </>
            )}
          </article>
          );
        })}
        {!chatMessages.length && !chatLoading && !proactiveIntake && (
          <div className="agent-companion-chat-empty">
            <div className="agent-companion-greeting-head" data-testid="agent-companion-greeting">
              <AntigravityArchMark size={18} />
              <p>
                {cleanUser
                  ? t(`接下来做什么, ${cleanUser}?`, `What's next, ${cleanUser}?`)
                  : t("接下来做什么？", "What's next?")}
              </p>
            </div>
            <small>
              {chatReferences.length
                ? t("已附上简历引用，写下你想了解的问题。", "Resume quote attached. Ask what you would like to know.")
                : hasResumeBundle
                  ? t("可直接提问、引用简历原文，或先做免费初诊。", "Ask directly, quote resume lines, or run a free checkup.")
                  : t("可直接提问，或从简历中引用内容开始对话。", "Ask a question or quote resume text to get started.")}
            </small>
            <div className="agent-companion-chat-guides" aria-label={t("引导对话", "Guided conversation")}>
              {CHAT_GUIDES.map((guide) => {
                const GuideIcon =
                  guide.id === "plan"
                    ? Compass
                    : guide.id === "revise"
                      ? PenLine
                      : guide.id === "study"
                        ? BookOpenCheck
                        : Mic;
                return (
                  <button
                    key={guide.id}
                    type="button"
                    data-testid={`agent-guide-${guide.id}`}
                    disabled={chatLoading}
                    onClick={() => onSelectGuidePrompt(t(guide.promptZh, guide.promptEn))}
                  >
                    <GuideIcon size={13} className="agent-companion-guide-icon" aria-hidden="true" />
                    <span>{t(guide.zh, guide.en)}</span>
                  </button>
                );
              })}
              {onOpenJobSearch && (
                <button
                  type="button"
                  className="agent-companion-chat-guide-wide"
                  disabled={chatLoading}
                  onClick={onOpenJobSearch}
                >
                  <span className="agent-companion-guide-wide-main">
                    <Search size={13} aria-hidden="true" />
                    <span>{t("对话寻岗 · 匹配岗位与机会", "Find jobs in chat")}</span>
                  </span>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {chatLoading && (
        <div className="agent-companion-chat-loading is-visualizer-host" role="status" aria-live="polite">
          <AgentExecutionVisualizer
            variant="compact"
            live
            state={liveExecutionState ?? undefined}
            isDark={isDark}
            modelLabel={liveModelLabel}
            effort={liveEffort}
            fallbackStatusText={
              shareResumeContext
                ? t(
                    "正在结合本机简历诊断与你的约束制定落地策略…",
                    "Building a tailored strategy from your resume diagnostics and constraints…",
                  )
                : t("正在生成回复…", "Generating a reply…")
            }
          />
          {liveExecutionState && (liveExecutionState.previewHasText ?? Boolean(liveExecutionState.streamingPreviewText.trim())) && (
            <div className="agent-companion-chat-message is-assistant is-streaming-preview" data-testid="agent-companion-live-stream">
              <p className="agent-companion-chat-typewriter">
                <CompletedPreviewBlocks blocks={liveExecutionState.previewBlocks} />
                {liveExecutionState.previewTail ?? liveExecutionState.streamingPreviewText}
                <span className="agent-companion-typewriter-caret" aria-hidden="true" />
              </p>
            </div>
          )}
        </div>
      )}

      {chatReferences.map((reference, index) => (
        <div key={`${reference.sourceLabel}-${index}`} className="agent-companion-chat-pending-reference">
          <FileText size={12} />
          <span>
            <strong>
              {reference.sourceLabel} · {t("随本轮发送", "Sent with question")}
            </strong>
            <small>{reference.text}</small>
          </span>
          <button type="button" aria-label={t("移除引用", "Remove quote")} onClick={() => onRemoveReference(index)}>
            <X size={12} />
          </button>
        </div>
      ))}

      {chatAttachments.length > 0 && (
        <div className="agent-companion-chat-image-attachments" aria-label={t("待发送图片", "Images to send")}>
          {chatAttachments.map((attachment, index) => (
            <div className="agent-companion-chat-image-card" key={`${attachment.name}-${index}`}>
              <img src={attachment.dataUrl} alt={t(`待发送图片：${attachment.name}`, `Image to send: ${attachment.name}`)} />
              <span title={attachment.name}>{attachment.name}</span>
              <button
                type="button"
                aria-label={t(`移除图片 ${attachment.name}`, `Remove image ${attachment.name}`)}
                onClick={() => onRemoveAttachment(index)}
                disabled={chatLoading || readingChatAttachments}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      {chatAttachmentError && (
        <p className="agent-companion-chat-attachment-error" role="alert">
          {chatAttachmentError}
        </p>
      )}
      {chatAttachments.length > 0 && (
        <div className={`agent-companion-chat-image-capability is-${imageCapability}`} role="status">
          <strong>{modelImageCapabilityLabel(imageCapability, t)}</strong>
          <span>{modelImageCapabilityDescription(imageCapability, t)}</span>
          {imageCapability === "unsupported" && (
            <button type="button" onClick={onOpenAiConfig}>
              {t("更换模型", "Change model")}
            </button>
          )}
        </div>
      )}
      {chatAttachments.length > 0 && (
        <small className="agent-companion-chat-privacy-note">
          {t(
            "图片会作为完整对话历史随本轮及后续问题发送给当前模型，不会写入简历。",
            "Images remain in the complete conversation history sent to the current model for this and subsequent questions. They are not saved to the resume.",
          )}
        </small>
      )}
    </>
  );
}
