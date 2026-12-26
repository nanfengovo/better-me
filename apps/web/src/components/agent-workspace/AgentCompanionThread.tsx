/** @jsxRuntime automatic */
import { lazy, Suspense, memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import type { AdaptiveBlock, AgentExecutionSummary, AgentMessageReasoningEffort, AgentToolCallRecord, ConversationRunTrace, HarvestedProjectEvidence, TaskAgUiProjection } from "@better-me/agent-contracts";
import { BookOpenCheck, Bot, Check, ChevronRight, Compass, Copy, FileText, Mic, PenLine, Search, X } from "lucide-react";
import { replyRenderForMessage, type LiveReplyAttachment, type LiveReplyRender } from "../../lib/reply-render-binding";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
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
import type { ChatMessage, ResumeRefactorPlanViewData, ChatReference } from "../../services/agent-client";
import type { ChatGptClient } from "../../services/chatgpt-client";
import type { AntigravityAcpClient } from "../../services/acp-client";
import type { NativeAccountsClient } from "../../services/native-accounts-client";
import { AgentMarkdownRenderer } from "../AgentMarkdownRenderer";
import { PhoneJobSearchLink } from "./PhoneJobSearchLink";
import { legacyAgentCardKind, presentChatReply } from "../../lib/legacy-agent-card";
import { LegacyAgentCardOutput } from "./LegacyAgentCardOutput";
import { ChatReplyStatus } from "./ChatReplyStatus";
import { partialRepairPrompt, repairDisplayCounts } from "../../lib/partial-reply-repair";
import { AgentSpeechControl, type useAgentSpeech } from "../AgentSpeechControl";
import { QuotaAccountSwitchBar } from "../ChatGptComposerMenu";
import { AntigravityQuickLoginBar } from "../composer/AntigravityQuickLoginBar";
import { WorkspaceBudgetQuickExpandBar } from "../composer/WorkspaceBudgetQuickExpandBar";
import { AntigravityArchMark } from "../composer/ModelPickerPopover";
import { AgentExecutionVisualizer } from "../agent-visualizer/AgentExecutionVisualizer";
import { getMessageExecutionSummary, type AgentExecutionState } from "../agent-visualizer/execution-state";
import { CompanionLiveRun, CompanionRunTrace, CompanionStoppedRun } from "./CompanionRunTrace";
import { SentChatAnnotations } from "./ChatAnnotations";
import { AgentReplyActionsCard, type ResumeProposalDecisionState } from "./AgentReplyActionsCard";
import { ProactiveImportIntakeCard } from "./ProactiveImportIntakeCard";
import type { StrategyBriefingData } from "./StrategyBriefingCanvas";
import { AgentCompanionReply, CHAT_GUIDES } from "./companion-helpers";
import { ProgramUiPreviewBridge } from "./ProgramUiPreviewBridge";
import { LiveStreamingReplyPreview } from "./LiveStreamingReplyPreview";
import { OfflineHtmlAppLivePreview } from "./OfflineHtmlAppLivePreview";
import { AdaptiveRevisions, AdaptiveUserText } from "../AdaptiveRevisions";

const AdaptivePart = lazy(() => import("../AdaptiveSurface").then(module => ({ default: module.AdaptivePart })));
const GrowthGoalPicker = lazy(() => import("../GrowthGoalControl").then(module => ({ default: module.GrowthGoalPicker })));
const HISTORY_PAGE_SIZE = 40;

type AdaptiveSlot = { index: number; type: AdaptiveBlock["type"]; block?: AdaptiveBlock };
type AdaptiveTurn = { userId: string; taskId: string; attemptId?: string; slots: AdaptiveSlot[] };
type ScopedAdaptiveTurn = AdaptiveTurn & { identity: readonly string[] };

/** The Host compacts the final array, but each live input belongs to its
 * original wire index, even if both of its neighbours are identical. */
function committedSlots(blocks: AdaptiveBlock[], rejected: number[] = []): AdaptiveSlot[] {
  let index = 0;
  return blocks.map(block => {
    while (rejected.includes(index)) index++;
    return { index: index++, type: block.type, block };
  });
}

function previewTurn(user: ChatMessage, stream: AgentExecutionState, progress: TaskAgUiProjection | undefined,
  generation: string, protectedSources: boolean): AdaptiveTurn | undefined {
  const taskId = user.hostTaskId;
  if (!taskId || user.role !== "user" || user.uiMode === "text" || !user.adaptiveUi || stream.taskId !== taskId ||
      stream.previewIdentityGeneration !== generation || stream.previewPrincipalId !== currentPrincipal()?.id ||
      stream.phase === "failed" || stream.phase === "cancelled" || !progress || progress.taskId !== taskId ||
      !["running", "awaiting_answer", "completed"].includes(progress.status)) return;
  const receipts = stream.progressiveBlocks;
  const attemptId = receipts?.[0]?.attemptId;
  if (!receipts?.length || !attemptId) return;
  const slots: AdaptiveSlot[] = [];
  for (let index = 0; index < receipts.length; index++) {
    const entry = receipts.find(item => item.blockIndex === index);
    if (!entry?.adaptiveType || entry.taskId !== taskId || entry.attemptId !== attemptId ||
        entry.adaptiveUserId !== user.id) break;
    if (entry.status === "degraded") continue;
    const type = entry.adaptiveType;
    const block = !protectedSources && !user.attachments?.length && !user.references?.length &&
      type !== "app" && entry.status === "ready" && entry.adaptive?.type === type ? entry.adaptive : undefined;
    slots.push({ index, type, block });
  }
  return slots.length ? { userId: user.id, taskId, attemptId, slots } : undefined;
}

/** Only the Host can supply a block. A matching final block keeps its input,
 * caret and worker. New attempts and changed declarations reset independently. */
function AdaptiveReplyBody({ turn, isDark, onStageDraft, onCleanDraft, sourceRequest, onSendFeedback }: {
  onSendFeedback?: (text:string)=>Promise<boolean>;
  turn: ScopedAdaptiveTurn; isDark: boolean; sourceRequest?: string;
  onStageDraft?: (text: string) => boolean; onCleanDraft?: (text: string) => boolean;
}) {
  const previousAttempt = useRef(turn.attemptId);
  useLayoutEffect(() => { if (turn.attemptId) previousAttempt.current = turn.attemptId; }, [turn.attemptId]);
  const attempt = turn.attemptId ?? previousAttempt.current;
  return <div className="space-y-2.5" data-adaptive-turn={turn.attemptId ? "preview" : "committed"}>
    {turn.slots.map(({ index, type, block }) => (
      <Suspense key={JSON.stringify([attempt, index, type, block])} fallback={null}>
        <AdaptivePart type={type} block={block} committed={!turn.attemptId} isDark={isDark}
          sourceRequest={type === "goal" ? sourceRequest : undefined}
          attemptKey={JSON.stringify(type === "goal" ? [turn.taskId, turn.userId, index] : [...turn.identity, index])}
          onStageDraft={onStageDraft} onCleanDraft={onCleanDraft} onSendFeedback={onSendFeedback} />
      </Suspense>
    ))}
  </div>;
}

export interface AgentCompanionThreadProps {
  chatThreadRef: RefObject<HTMLDivElement | null>;
  onScroll: () => boolean;
  isDark: boolean;
  t: UiTranslator;
  chatMessages: ChatMessage[];
  liveReplyAttachment?:LiveReplyAttachment;
  chatLoading: boolean;
  chatReferences: ChatReference[];
  chatAttachments: ChatImageAttachment[];
  chatAttachmentError: string;
  readingChatAttachments: boolean;
  imageCapability: ModelImageCapability;
  shareResumeContext: boolean;
  onShareResumeContextChange: (next: boolean) => void;
  hasResumeBundle: boolean;
  freeDialogue?: boolean;
  practiceVisible?: boolean;
  onStagePracticeInCleanChat?: (text: string) => boolean;
  onStageRepairDraft?: () => void;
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
  liveTaskProgress?: TaskAgUiProjection;
  readingPreview?: string;
  stoppedTools?: readonly AgentToolCallRecord[];
  recoveringReply: boolean;
  onRestoreA2ui?: (taskId: string, replyId: string) => void;
  readReplyTrace: (taskId: string, messageId: string, signal: AbortSignal) => Promise<ConversationRunTrace | undefined>;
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
    options?: { a2ui?: ChatMessage["a2ui"]; authorizeResumeShare?: boolean; harvestedProjectsOverride?: HarvestedProjectEvidence[]; clarificationReply?: boolean; clarificationReplyTo?: string; replyRetry?: boolean; partialReplyId?: string; interviewBriefing?: ChatMessage["interviewBriefing"]; requestedAction?: ChatMessage["requestedAction"] },
  ) => Promise<boolean>;
  onOpenStrategyBriefing: (briefing: StrategyBriefingData) => void;
  onOpenRefactorPlan?: (plan: ResumeRefactorPlanViewData) => void;
  onNavigateToResume?: () => void;
  onSelectGuidePrompt: (prompt: string) => void;
  onStageDraft?: (text:string)=>boolean;
  onSendFeedback?: (text:string)=>Promise<boolean>;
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

interface CompanionMessageItemProps {
  message: ChatMessage;
  adaptiveTurn?: ScopedAdaptiveTurn;
  onCleanDraft?: (text: string) => boolean;
  renderProbe?:LiveReplyRender;
  previousMessage?: ChatMessage;
  priorSurface?: ChatMessage;
  isCurrent: boolean;
  isLatest: boolean;
  onStageRepairDraft?: () => void;
  repairCount?: number;
  isDark: boolean;
  t: UiTranslator;
  speech: ReturnType<typeof useAgentSpeech>;
  chatLoading: boolean;
  recoveringReply: boolean;
  postRunSummary?: AgentExecutionSummary;
  liveChatStage?: string;
  shareResumeContext: boolean;
  hasResumeBundle: boolean;
  isTypingThisReply: boolean;
  onFinishTyping: (messageId: string) => void;
  onTypingProgress: () => void;
  readReplyTrace: (taskId: string, messageId: string, signal: AbortSignal) => Promise<ConversationRunTrace | undefined>;
  copiedActionId: string | null;
  onCopyAction: (text: string, id: string) => void;
  resumeProposalStates: Record<string, ResumeProposalDecisionState>;
  onDecideProposal: (key: string, action: NonNullable<ChatMessage["actions"]>[number], approve: boolean) => void;
  submittedClarifications: Record<string, string>;
  onMarkClarificationSubmitted: (key: string, formattedAnswer: string) => void;
  onRestoreA2ui?: (taskId: string, replyId: string) => void;
  resumeShareRequestStates?: Record<string, "approved" | "dismissed">;
  onApproveResumeShareRequest?: (key: string, continuePrompt: string) => Promise<void> | void;
  onDismissResumeShareRequest?: (key: string) => void;
  onSendChat: AgentCompanionThreadProps["onSendChat"];
  onStageDraft?: (text:string)=>boolean;
  onSendFeedback?: (text:string)=>Promise<boolean>;
  onOpenStrategyBriefing: (briefing: StrategyBriefingData) => void;
  onOpenRefactorPlan?: (plan: ResumeRefactorPlanViewData) => void;
  onNavigateToResume?: () => void;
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

const CompanionMessageItem = memo(function CompanionMessageItem({
  message,
  adaptiveTurn,
  onCleanDraft,
  renderProbe,
  previousMessage,
  priorSurface,
  isCurrent,
  isLatest,
  onStageRepairDraft,
  repairCount,
  isDark,
  t,
  speech,
  chatLoading,
  recoveringReply,
  postRunSummary,
  liveChatStage,
  shareResumeContext,
  hasResumeBundle,
  isTypingThisReply,
  onFinishTyping,
  onTypingProgress,
  readReplyTrace,
  copiedActionId,
  onCopyAction,
  resumeProposalStates,
  onDecideProposal,
  submittedClarifications,
  onMarkClarificationSubmitted,
  onRestoreA2ui,
  resumeShareRequestStates,
  onApproveResumeShareRequest,
  onDismissResumeShareRequest,
  onSendChat,
  onStageDraft,
  onSendFeedback,
  onOpenStrategyBriefing,
  onOpenRefactorPlan,
  onNavigateToResume,
  chatGptClient,
  acpClient,
  nativeAccountsClient,
  onQuotaSwitched,
  onOpenModelPicker,
  onRetrySend,
  onStartNewThread,
  onOpenBudget,
  rootScopeKey,
}: CompanionMessageItemProps) {
  const trustedDocument = message.meta?.source === "agent-host" && message.meta.status === "ready" && Boolean(message.blocks?.length || message.documentFailure || message.documentOrder?.length);
  const legacyCard = trustedDocument || adaptiveTurn ? undefined : legacyAgentCardKind(message);
  const adaptiveCopyId = "adaptive:" + message.id;
  const repair = isLatest && isCurrent && !chatLoading && !recoveringReply && partialRepairPrompt(message, previousMessage);
  const partialRetry = repair ? () => void onSendChat(repair, { replyRetry: true, partialReplyId: message.id }) : undefined;
  const { actions: baseActions, displayContent, clarificationReplyTo } = presentChatReply(message, isCurrent);
  const executionSummary = getMessageExecutionSummary(message.meta) ?? postRunSummary;

  return (
    <article className={`agent-companion-chat-message ${message.role === "user" ? "is-user" : "is-assistant"}`}
      data-adaptive-task={adaptiveTurn && !adaptiveTurn.attemptId ? adaptiveTurn.taskId : undefined}>
      {message.role === "user" ? (
        <>
          {message.content && (
            message.submittedA2ui || message.content === "A2UI" ? (
              <p className="bm-a2ui-user-pill">✓ {t("已提交交互选择", "Submitted interactive choice")}</p>
            ) : (
              <AdaptiveUserText content={message.content}/>
            )
          )}
          {repairCount && <small>{t(`${repairCount} 次补齐记录`, `${repairCount} repair attempts`)}</small>}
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
          <SentChatAnnotations references={message.references} t={t} />
          {message.references?.filter(reference => reference.type === "resume_text").map((reference, index) => (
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
            {adaptiveTurn && !adaptiveTurn.attemptId && message.content && (
              <button type="button" className="agent-speech-button" aria-label={t("复制回复", "Copy reply")}
                onClick={() => onCopyAction(message.content, adaptiveCopyId)}>
                {copiedActionId === adaptiveCopyId ? <Check size={13}/> : <Copy size={13}/>}
              </button>
            )}
            {!adaptiveTurn?.attemptId && <AgentSpeechControl message={message} speech={speech} />}
          </div>
          {!adaptiveTurn?.attemptId && <ChatReplyStatus
            message={message}
            previous={previousMessage}
            hideMissingMeta
            isDark={isDark}
            pending={chatLoading || recoveringReply}
            onRetry={isCurrent ? request => void onSendChat(request.content, { replyRetry: true, interviewBriefing: request.interviewBriefing, requestedAction: request.requestedAction }) : undefined}
          />}
          {executionSummary && (
            <AgentExecutionVisualizer
              variant="compact"
              live={false}
              summary={executionSummary}
              provider={message.meta?.provider}
              providerLabel={message.meta?.providerLabel}
              modelLabel={message.meta?.model}
              isDark={isDark}
            />
          )}
          {adaptiveTurn ? (
            <>
              {!adaptiveTurn.attemptId && <AdaptiveRevisions message={message} prior={priorSurface}
                sourceRequest={previousMessage?.role === "user" ? previousMessage.content : undefined}/>}
              <AdaptiveReplyBody turn={adaptiveTurn} isDark={isDark}
                sourceRequest={previousMessage?.role === "user" ? previousMessage.content : undefined}
                onSendFeedback={isCurrent && !chatLoading && !recoveringReply && !shareResumeContext ? onSendFeedback : undefined}
                onStageDraft={isCurrent && !chatLoading && !recoveringReply ? onStageDraft : undefined}
                onCleanDraft={isCurrent && !chatLoading && !recoveringReply ? onCleanDraft : undefined} />
              {message.meta?.completeness === "partial" && (
                <p role="status" className="mt-2 text-xs text-[var(--ui-text-secondary)]">
                  {t("部分交互未能交付，已保留可用内容。", "Some interactions were unavailable. The rest of the reply is still here.")}
                </p>
              )}
            </>
          ) : legacyCard ? (
            <LegacyAgentCardOutput
              kind={legacyCard}
              source={message.content}
              shared={shareResumeContext}
              pending={chatLoading}
              t={t}
              retry={isCurrent ? prompt => void onSendChat(prompt) : undefined}
            />
          ) : isTypingThisReply ? (
            <AgentCompanionReply
              content={displayContent}
              blocks={message.meta?.source === "agent-host" && message.meta.status === "ready" ? message.blocks : undefined}
              documentOrder={message.meta?.source === "agent-host" && message.meta.status === "ready" ? message.documentOrder : undefined}
              documentFailure={message.meta?.source === "agent-host" && message.meta.status === "ready" ? message.documentFailure : undefined}
              animate
              renderProbe={renderProbe}
              isDark={isDark}
              skipLabel={t("显示完整回复", "Show full reply")}
              messageId={message.id}
              scopeKey={rootScopeKey}
              onQuickPrompt={isCurrent && !chatLoading && !recoveringReply ? (prompt) => void onSendChat(prompt) : undefined}
              onStageDraft={message.meta?.source === "agent-host" && message.meta.status === "ready" && isCurrent && !message.meta?.localInvestigation && !chatLoading && !recoveringReply ? onStageDraft : undefined}
              onPartialRetry={partialRetry}
              programTaskId={message.meta?.source === "agent-host" && message.meta.status === "ready" && !message.meta?.localInvestigation ? message.meta?.taskId : undefined}
              programInteractive={isCurrent && !chatLoading && !recoveringReply}
              interactiveDisabled={(chatLoading || recoveringReply) && !trustedDocument}
              onComplete={onFinishTyping}
              onProgress={onTypingProgress}
            />
          ) : (
            <AgentMarkdownRenderer
              renderProbe={renderProbe}
              content={displayContent}
              replyBlocks={message.meta?.source === "agent-host" && message.meta.status === "ready" ? message.blocks : undefined}
              documentOrder={message.meta?.source === "agent-host" && message.meta.status === "ready" ? message.documentOrder : undefined}
              documentFailure={message.meta?.source === "agent-host" && message.meta.status === "ready" ? message.documentFailure : undefined}
              isDark={isDark}
              replyId={message.meta?.localInvestigation || message.id.startsWith("companion-error-") ? undefined : message.id}
              scopeKey={rootScopeKey}
              onQuickPrompt={isCurrent && !chatLoading && !recoveringReply ? (prompt) => void onSendChat(prompt) : undefined}
              onStageDraft={message.meta?.source === "agent-host" && message.meta.status === "ready" && isCurrent && !message.meta?.localInvestigation && !chatLoading && !recoveringReply ? onStageDraft : undefined}
              onPartialRetry={partialRetry}
              programTaskId={message.meta?.source === "agent-host" && message.meta.status === "ready" && !message.meta?.localInvestigation ? message.meta?.taskId : undefined}
              programInteractive={isCurrent && !chatLoading && !recoveringReply}
              interactiveDisabled={(chatLoading || recoveringReply) && !trustedDocument}
            />
          )}
          {message.phoneCollectionSessionId && <PhoneJobSearchLink sessionId={message.phoneCollectionSessionId} t={t} />}
          {message.meta?.source === "agent-host" && message.meta?.taskId && message.meta.status === "ready" && (
            <CompanionRunTrace
              message={message}
              readTrace={readReplyTrace}
              historical={!isCurrent || chatLoading || recoveringReply || liveChatStage === "stopped"}
              tools={executionSummary?.toolCalls}
              t={t}
            />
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
            const effectiveActions =
              isCurrent &&
              hasResumeBundle &&
              !shareResumeContext &&
              !baseActions.some((action) => action.type === "resume_share_request") &&
              (legacyCard || shouldSynthesizeResumeShareRequest(message.content))
                ? [...baseActions, buildFallbackResumeShareRequestCard(t)]
                : baseActions;
            if (isTypingThisReply || effectiveActions.length === 0) return null;
            return (
              <div className="mt-2">
                {onStageRepairDraft && isCurrent && isLatest && !chatLoading && !recoveringReply && (
                  <button type="button" className="agent-continue-reply agent-repair-new-draft" onClick={onStageRepairDraft}>
                    {t("用原问题新建草稿", "Draft the original question in a new chat")}
                  </button>
                )}
                <AgentReplyActionsCard
                  taskId={message.meta?.taskId}
                  msgId={message.id}
                  actions={effectiveActions}
                  isDark={isDark}
                  t={t}
                  copiedId={copiedActionId}
                  onCopy={onCopyAction}
                  resumeProposalStates={resumeProposalStates}
                  onDecideResumeProposal={onDecideProposal}
                  chatBusy={chatLoading || recoveringReply}
                  clarificationActive={isCurrent}
                  submittedClarifications={submittedClarifications}
                  onRestoreA2ui={onRestoreA2ui}
                  onSubmitA2ui={
                    isCurrent && message.meta?.taskId && !chatLoading && !recoveringReply
                      ? async submission => submission.replyId === message.id && onSendChat("A2UI", { a2ui: submission })
                      : undefined
                  }
                  onSubmitClarification={async (key, formattedAnswer) => {
                    const sent = await onSendChat(formattedAnswer, { clarificationReply: true, clarificationReplyTo });
                    if (sent) onMarkClarificationSubmitted(key, formattedAnswer);
                    return sent;
                  }}
                  onSelectNextStep={async (nextPrompt) => {
                    await onSendChat(nextPrompt);
                  }}
                  onOpenStrategyBriefing={onOpenStrategyBriefing}
                  onOpenRefactorPlan={onOpenRefactorPlan}
                  onNavigateToResume={onNavigateToResume}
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
});

export const AgentCompanionThread = memo(function AgentCompanionThread({
  chatThreadRef,
  onScroll,
  isDark,
  t,
  chatMessages,
  liveReplyAttachment,
  chatLoading,
  chatReferences,
  chatAttachments,
  chatAttachmentError,
  readingChatAttachments,
  imageCapability,
  shareResumeContext,
  onShareResumeContextChange,
  hasResumeBundle,
  freeDialogue = false,
  practiceVisible = true,
  onStagePracticeInCleanChat,
  onStageRepairDraft,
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
  liveTaskProgress,
  readingPreview,
  stoppedTools,
  recoveringReply,
  onRestoreA2ui,
  readReplyTrace,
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
  onStageDraft,
  onSendFeedback,
  onOpenStrategyBriefing,
  onOpenRefactorPlan,
  onNavigateToResume,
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

  const latestUser = useMemo(() => {
    for (let i = chatMessages.length - 1; i >= 0; i--) {
      if (chatMessages[i]?.role === "user") return chatMessages[i];
    }
  }, [chatMessages]);
  const latestUserId = latestUser?.id;
  const finalMessage=chatMessages.at(-1);
  const repairCounts = useMemo(() => repairDisplayCounts(chatMessages), [chatMessages]);
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const boundGeneration = useRef(generation).current;
  const active = practiceVisible && generation === boundGeneration && Boolean(currentPrincipal()?.id && rootScopeKey);
  const pending = active && chatLoading && !recoveringReply && finalMessage && liveExecutionState
    ? previewTurn(finalMessage, liveExecutionState, liveTaskProgress, generation, shareResumeContext) : undefined;
  // This row exists only in the render list. It never enters history, copy,
  // speech, replay, or a subsequent prompt as an assistant response.
  const pendingRow: ChatMessage | undefined = pending
    ? { role: "assistant", id: "preview:" + pending.userId, content: "" } : undefined;
  const rows = pendingRow ? [...visible, pendingRow] : visible;
  const finalProgramReply=finalMessage?.role==="assistant"&&finalMessage.meta?.source==="agent-host"&&finalMessage.meta.status==="ready"&&
    finalMessage.meta.taskId&&!finalMessage.meta.localInvestigation?{taskId:finalMessage.meta.taskId,replyId:finalMessage.id}:undefined;
  return (
    <ProgramUiPreviewBridge scopeKey={rootScopeKey} latestUserId={latestUserId} stream={liveExecutionState}
      progress={liveTaskProgress} generating={chatLoading||recoveringReply} final={finalProgramReply}>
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
              const promptText = authorizeResumeShare
                ? buildProactiveStrategyPrompt(proactiveIntake, formattedAnswers, t, extras)
                : formattedAnswers;
              const sent = await onSendChat(promptText, {
                authorizeResumeShare,
                ...(authorizeResumeShare ? { harvestedProjectsOverride: extras.harvestedProjects } : {}),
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
        {rows.map((message, index) => {
          const repairCount = repairCounts.get(start + index);
          if (repairCount === 0) return null;
          const previous = chatMessages[start + index - 1];
          const turn = message === pendingRow ? pending
            : active && message.role === "assistant" && message.adaptive?.length && message.meta?.source === "agent-host"
              && message.meta.status === "ready" && !message.meta.localInvestigation && message.meta.taskId
              && message.meta.completeness !== "truncated" && message.meta.completeness !== "empty"
              ? { userId: previous?.role === "user" ? previous.id : message.id,
                taskId: message.meta.taskId, slots: committedSlots(message.adaptive, message.documentFailure?.rejected) }
              : undefined;
          // This identity also scopes the first-party editor across history
          // navigation. Keep reply text and provider settings out of it.
          const scoped = turn && { ...turn, identity: [generation, rootScopeKey ?? "", speech.scope, turn.taskId, turn.userId] };
          return <CompanionMessageItem
            key={scoped ? JSON.stringify(scoped.identity) : message.id}
            message={message}
            adaptiveTurn={scoped}
            onCleanDraft={finalMessage === message ? onStagePracticeInCleanChat : undefined}
            renderProbe={replyRenderForMessage(message,liveReplyAttachment,rootScopeKey??"",message.id===lastAssistantId&&!recoveringReply)}
            previousMessage={previous}
            priorSurface={scoped && index>=2 ? rows[index-2] : undefined}
            isCurrent={message.id === lastAssistantId}
            isLatest={message === finalMessage}
            onStageRepairDraft={message === finalMessage && active ? onStageRepairDraft : undefined}
            repairCount={repairCount}
            isDark={isDark}
            t={t}
            speech={speech}
            chatLoading={chatLoading}
            recoveringReply={recoveringReply}
            postRunSummary={postRunSummaries[message.id]}
            liveChatStage={liveTaskProgress?.chatStage}
            shareResumeContext={shareResumeContext}
            hasResumeBundle={hasResumeBundle}
            isTypingThisReply={message.id === typingReplyId}
            onFinishTyping={onFinishTyping}
            onTypingProgress={onTypingProgress}
            readReplyTrace={readReplyTrace}
            copiedActionId={copiedActionId}
            onCopyAction={onCopyAction}
            resumeProposalStates={resumeProposalStates}
            onDecideProposal={onDecideProposal}
            submittedClarifications={submittedClarifications}
            onMarkClarificationSubmitted={onMarkClarificationSubmitted}
            onRestoreA2ui={onRestoreA2ui}
            resumeShareRequestStates={resumeShareRequestStates}
            onApproveResumeShareRequest={onApproveResumeShareRequest}
            onDismissResumeShareRequest={onDismissResumeShareRequest}
            onSendChat={onSendChat}
            onStageDraft={chatMessages.at(-1)?.id===message.id?onStageDraft:undefined}
            onSendFeedback={chatMessages.at(-1)?.id===message.id?onSendFeedback:undefined}
            onOpenStrategyBriefing={onOpenStrategyBriefing}
            onOpenRefactorPlan={onOpenRefactorPlan}
            onNavigateToResume={onNavigateToResume}
            chatGptClient={chatGptClient}
            acpClient={acpClient}
            nativeAccountsClient={nativeAccountsClient}
            onQuotaSwitched={onQuotaSwitched}
            onOpenModelPicker={onOpenModelPicker}
            onRetrySend={onRetrySend}
            onStartNewThread={onStartNewThread}
            onOpenBudget={onOpenBudget}
            rootScopeKey={rootScopeKey}
          />;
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
                : freeDialogue
                  ? t("直接说你想学什么、解决什么，或者想和我聊什么。", "Tell me what you want to learn, solve, or talk about.")
                  : hasResumeBundle
                    ? t("可直接提问、引用简历原文，或先做免费初诊。", "Ask directly, quote resume lines, or run a free checkup.")
                    : t("可直接提问，或从简历中引用内容开始对话。", "Ask a question or quote resume text to get started.")}
            </small>
            {active && freeDialogue && <Suspense fallback={null}>
              <GrowthGoalPicker onStageDraft={onStageDraft}/>
            </Suspense>}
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

      {(chatLoading || recoveringReply) && (
        <div className="agent-companion-chat-loading is-visualizer-host"
          role={recoveringReply || liveTaskProgress || liveExecutionState?.providerLabel === "Ollama" ? undefined : "status"}>
          {(recoveringReply || liveTaskProgress || readingPreview || liveExecutionState?.providerLabel === "Ollama") ? (
            <CompanionLiveRun progress={liveTaskProgress} recovering={recoveringReply} tools={liveExecutionState?.toolCalls} t={t}
              readingPreview={readingPreview && <div className="bm-resume-preview" role="status" data-testid="companion-reading-preview">
                <strong>{t("首条建议", "First suggestion")}</strong>
                <AgentMarkdownRenderer content={readingPreview} isDark={isDark} />
              </div>} />
          ) : <AgentExecutionVisualizer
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
          />}
          {liveExecutionState && (
            <LiveStreamingReplyPreview
              variant="companion"
              scopeKey={rootScopeKey}
              state={liveExecutionState}
              progress={liveTaskProgress}
              isDark={isDark}
              t={t}
            />
          )}
          <OfflineHtmlAppLivePreview scopeKey={rootScopeKey} latestUserId={latestUserId}
            stream={liveExecutionState} progress={liveTaskProgress} generating={chatLoading&&!recoveringReply}/>
        </div>
      )}
      {!chatLoading && !recoveringReply && liveTaskProgress?.chatActivity?.length
        && ["paused", "failed", "interrupted", "budget_exhausted", "revoked"].includes(liveTaskProgress.status) ? (
        <CompanionStoppedRun progress={liveTaskProgress} tools={stoppedTools} t={t} />
      ) : null}

      {chatReferences.map((reference, index) => reference.type === "resume_text" && (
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
    </ProgramUiPreviewBridge>
  );
});
