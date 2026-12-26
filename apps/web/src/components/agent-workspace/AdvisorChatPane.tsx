/** @jsxRuntime automatic */
import type { ChangeEvent, ReactNode, RefObject } from "react";
import type { LlmConfig, ProjectedResume } from "@better-me/core";
import type { AgentExecutionSummary, AgentMessageReasoningEffort, ResumeEditContext } from "@better-me/agent-contracts";
import { Bot, Compass, FileText, ImagePlus, MessageSquare, Send, ShieldCheck, Square, X } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import { MAX_CHAT_IMAGES, type ChatImageAttachment } from "../../lib/chat-images";
import { modelImageCapabilityDescription, modelImageCapabilityLabel, type ModelImageCapability } from "../../lib/model-image-capability";
import { triggerAgentGuide } from "../../lib/agent-guide";
import type { ChatMessage, MatchProposal, ChatReference, StructuredJd } from "../../services/agent-client";
import type { ChatGptClient } from "../../services/chatgpt-client";
import type { AntigravityAcpClient } from "../../services/acp-client";
import type { NativeAccountsClient } from "../../services/native-accounts-client";
import type { DrawerJobContext } from "../JdMatchDrawer";
import { AgentAutoSpeechToggle, type useAgentSpeech } from "../AgentSpeechControl";
import { ChatGptComposerMenu } from "../ChatGptComposerMenu";
import { AgentExecutionVisualizer } from "../agent-visualizer/AgentExecutionVisualizer";
import type { AgentExecutionState } from "../agent-visualizer/execution-state";
import { AgentActiveJobHeader } from "./AgentActiveJobHeader";
import { AgentJdDetailsView } from "./AgentJdDetailsView";
import { AgentEmptyPromptCards } from "./AgentEmptyPromptCards";
import { AdvisorChatMessageRow, type AdvisorChatRowCallbacks } from "./AdvisorChatMessageRow";
import { AgentRunDraftNotice, observedExecutionSignals } from "./AgentRunDraftNotice";
import { LiveStreamingReplyPreview } from "./LiveStreamingReplyPreview";
import { ContextLengthHintBar, ConversationThreadSwitcher } from "./ConversationThreadSwitcher";
import type { ChatThreadSnapshot } from "../../lib/advisor-recovery";
import type { ProposalReviewStateMap } from "./ProposalReviewPrimitive";
import { Button } from "../../design-system";
import { ChatInvestigationControl } from "./ChatInvestigationPicker";
import type { ChatInvestigationPicker } from "./useChatInvestigation";

export interface AdvisorChatPaneProps {
  isDark: boolean;
  t: UiTranslator;
  isGlobalAdvisorActive: boolean;
  leftViewMode: "jd" | "chat";
  pageMotion: "forward" | "back" | "none";
  evidencePanel: ReactNode;
  currentJob: DrawerJobContext | null;
  currentJobView: DrawerJobContext;
  resume: ProjectedResume | null;
  structuredJd: StructuredJd | null;
  proposals: MatchProposal[];
  displayResponsibilities: string[];
  displayQualifications: string[];
  isJobSpecFolded: boolean;
  onToggleFold: () => void;
  copiedId: string | null;
  onCopy: (text: string, id: string) => void;
  autoSpeechEnabled: boolean;
  onToggleAutoSpeech: () => void;
  resumeEditContext?: ResumeEditContext;
  shareResumeForEditing: boolean;
  onToggleShareResume: () => void;
  onOpenJobSetupFromGlobal: () => void;
  onOpenJobEdit: () => void;
  onSaveOpportunity?: (job: DrawerJobContext) => void;
  onShowLeftPage: (mode: "jd" | "chat") => void;
  messagesCount: number;
  visibleMessages: ChatMessage[];
  precedingMessage?: ChatMessage;
  hiddenMessageCount: number;
  onShowMoreMessages: () => void;
  lastAssistantMessageId?: string;
  chatLoading: boolean;
  postRunSummaries: Record<string, AgentExecutionSummary>;
  speech: ReturnType<typeof useAgentSpeech>;
  resumeProposalStates: ProposalReviewStateMap;
  submittedClarifications: Record<string, string>;
  resumeShareRequestStates?: Record<string, "approved" | "dismissed">;
  chatRowCallbacksRef: RefObject<AdvisorChatRowCallbacks>;
  liveExecutionState: AgentExecutionState | null;
  taskRuntimeLabel: string;
  activeEffort?: AgentMessageReasoningEffort;
  chatNotice: string;
  pendingChatId?: string;
  chatEndRef: RefObject<HTMLDivElement | null>;
  chatThreadRef: RefObject<HTMLDivElement | null>;
  quoteSelection: ReactNode;
  annotationSummary: ReactNode;
  onOpenJobSearch?: (message?: string) => void;
  onInsertGuidePrompt: (prompt: string) => void;
  onSendMessage: (customText?: string) => Promise<boolean>;
  composerDeckRef: RefObject<HTMLDivElement | null>;
  chatImageInputRef: RefObject<HTMLInputElement | null>;
  onChatImageSelection: (event: ChangeEvent<HTMLInputElement>) => void;
  composerTextarea: ReactNode;
  investigation?: ChatInvestigationPicker;
  inputMessage: string;
  pendingReferences: ChatReference[];
  pendingAttachments: ChatImageAttachment[];
  onRemoveReference: (index: number) => void;
  onRemoveAttachment: (index: number) => void;
  attachmentError: string | null;
  imageCapability: ModelImageCapability;
  readingChatImages: boolean;
  llmConfig: LlmConfig;
  chatGptClient?: ChatGptClient;
  acpClient?: AntigravityAcpClient;
  nativeAccountsClient?: NativeAccountsClient;
  onOpenConfig: () => void;
  onStopChat: () => void;
  activeThreadId?: string;
  threads?: readonly ChatThreadSnapshot[];
  onStartNewThread?: () => void;
  onSelectThread?: (threadId: string) => void;
  onDeleteThread?: (threadId: string) => void;
}

const GUIDE_CHIPS = [
  {
    id: "plan",
    zh: "引导规划",
    en: "Guided plan",
    promptZh: "请先问我职业目标和约束，再一起制定分步规划；等我反馈后调整下一步。",
    promptEn: "Ask about my career goal and constraints, then build a step-by-step plan with me and adjust after my feedback.",
  },
  {
    id: "interview",
    zh: "逐题面试",
    en: "One-question interview",
    promptZh: "请先确认目标岗位与级别，然后一次问一道模拟面试题，等我回答后给反馈和下一题。",
    promptEn: "Confirm my target role and level, ask one mock interview question at a time, then give feedback after I answer.",
  },
] as const;

export function AdvisorChatPane({
  isDark,
  t,
  isGlobalAdvisorActive,
  leftViewMode,
  pageMotion,
  evidencePanel,
  currentJob,
  currentJobView,
  resume,
  structuredJd,
  proposals,
  displayResponsibilities,
  displayQualifications,
  isJobSpecFolded,
  onToggleFold,
  copiedId,
  onCopy,
  autoSpeechEnabled,
  onToggleAutoSpeech,
  resumeEditContext,
  shareResumeForEditing,
  onToggleShareResume,
  onOpenJobSetupFromGlobal,
  onOpenJobEdit,
  onSaveOpportunity,
  onShowLeftPage,
  messagesCount,
  visibleMessages,
  precedingMessage,
  hiddenMessageCount,
  onShowMoreMessages,
  lastAssistantMessageId,
  chatLoading,
  postRunSummaries,
  speech,
  resumeProposalStates,
  submittedClarifications,
  resumeShareRequestStates,
  chatRowCallbacksRef,
  liveExecutionState,
  taskRuntimeLabel,
  activeEffort,
  chatNotice,
  pendingChatId,
  chatEndRef,
  chatThreadRef,
  quoteSelection,
  annotationSummary,
  onOpenJobSearch,
  onInsertGuidePrompt,
  onSendMessage,
  composerDeckRef,
  chatImageInputRef,
  onChatImageSelection,
  composerTextarea,
  investigation,
  inputMessage,
  pendingReferences,
  pendingAttachments,
  onRemoveReference,
  onRemoveAttachment,
  attachmentError,
  imageCapability,
  readingChatImages,
  llmConfig,
  chatGptClient,
  acpClient,
  nativeAccountsClient,
  onOpenConfig,
  onStopChat,
  activeThreadId,
  threads = [],
  onStartNewThread,
  onSelectThread,
  onDeleteThread,
}: AdvisorChatPaneProps) {
  const quickChipClass = `agent-btn-press shrink-0 px-3 py-1 rounded-full border transition disabled:opacity-50 cursor-pointer shadow-xs ${
    isDark
      ? "bg-[var(--ui-surface,#27282f)] hover:bg-[var(--ui-hover,#41434e)] hover:text-emerald-300 hover:border-emerald-500/40 border-[var(--ui-border,#484b58)] text-[var(--ui-text-secondary,#c7cad4)]"
      : "bg-white hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-200 border-slate-200 text-slate-700 shadow-2xs"
  }`;

  return (
    <>
      <div
        data-global-advisor={isGlobalAdvisorActive ? "true" : undefined}
        className={`advisor-chat-header px-3.5 ${isGlobalAdvisorActive ? "py-2" : "py-2.5"} border-b shrink-0 space-y-2 ${
          isDark ? "bg-[var(--ui-surface-raised,#2e3038)] border-[var(--ui-border,#484b58)]" : "bg-white border-slate-200"
        }`}
      >
        {evidencePanel}
        {isGlobalAdvisorActive ? (
          <div className="advisor-chat-heading space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <div className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border ${isDark ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300" : "border-emerald-200 bg-emerald-50 text-emerald-700"}`}>
                  <Compass size={13} />
                </div>
                <h2 className={`truncate text-xs font-semibold leading-snug ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
                  {t("助理协同对话 (Career Copilot)", "Career Copilot Chat")}
                </h2>
                <span
                  title={t("支持先诊断再澄清、多路径对比、简历定位重构与面试口径梳理；随时可绑定具体目标岗位切入双栏匹配。", "Run diagnosis-first strategy, multi-path comparisons, resume repositioning, and interview prep. Bind a specific JD anytime.")}
                  className={`hidden sm:inline-flex shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${isDark ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}
                >
                  {t("全局顾问 · 免 JD", "Global · No JD")}
                </span>
              </div>
              <div className="advisor-chat-actions flex flex-wrap items-center gap-1.5">
                {onStartNewThread && (
                  <ConversationThreadSwitcher
                    threads={threads}
                    activeThreadId={activeThreadId}
                    currentMessages={visibleMessages}
                    disabled={chatLoading}
                    isDark={isDark}
                    compact
                    newButtonTestId="advisor-start-new-thread-btn"
                    historyButtonTestId="advisor-thread-history-btn"
                    onStartNewThread={onStartNewThread}
                    onSelectThread={(threadId) => onSelectThread?.(threadId)}
                    onDeleteThread={onDeleteThread}
                    t={t}
                  />
                )}
                <AgentAutoSpeechToggle enabled={autoSpeechEnabled} onToggle={onToggleAutoSpeech} />
                {resumeEditContext && (
                  <button
                    type="button"
                    aria-pressed={shareResumeForEditing}
                    disabled={chatLoading}
                    onClick={onToggleShareResume}
                    title={t("开启后仅向所选模型发送当前简历视图中的个人简介、技能和经历要点；不会发送姓名、联系方式、头像或简历全文。", "When enabled, only the current resume view’s headline, skills and experience claims are sent to the selected model. Name, contact details, photo and the full resume are excluded.")}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50 cursor-pointer ${
                      shareResumeForEditing
                        ? isDark ? "border-emerald-400/45 bg-emerald-500/15 text-emerald-200" : "border-emerald-300 bg-emerald-50 text-emerald-800"
                        : isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface,#27282f)] text-[var(--ui-text-secondary,#c7cad4)] hover:border-emerald-500/40" : "border-slate-200 bg-white text-slate-600 hover:border-emerald-300"
                    }`}
                  >
                    <ShieldCheck size={11} />
                    <span>{shareResumeForEditing ? t("简历字段已授权", "Resume shared") : t("允许读取简历字段", "Share resume")}</span>
                  </button>
                )}
                <Button variant="secondary" size="xs" data-testid="bind-job-from-global-btn" onClick={onOpenJobSetupFromGlobal}>
                  <FileText size={12} aria-hidden="true" />
                  {t("绑定目标岗位 JD", "Bind target JD")}
                </Button>
              </div>
            </div>
            {messagesCount === 0 && (
              <p className={`pl-8 text-[11px] leading-snug ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                {t("支持先诊断再澄清、多路径对比、简历定位重构与面试口径梳理；随时可绑定具体目标岗位切入双栏匹配。", "Run diagnosis-first strategy, multi-path comparisons, resume repositioning, and interview prep. Bind a specific JD anytime.")}
              </p>
            )}
          </div>
        ) : (
          <>
            <AgentActiveJobHeader
              isDark={isDark}
              t={t}
              jobView={currentJobView}
              canEdit={Boolean(currentJob)}
              onEdit={onOpenJobEdit}
              onSave={onSaveOpportunity && currentJob ? () => onSaveOpportunity(currentJob) : undefined}
            />
            <div className={`relative grid grid-cols-2 p-0.5 rounded-lg ${isDark ? "bg-[var(--ui-surface,#27282f)]" : "bg-slate-100"}`} role="tablist">
              <span
                aria-hidden
                className={`pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-md shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  isDark ? "bg-[var(--ui-surface-soft,#363842)]" : "bg-white"
                } ${leftViewMode === "chat" ? "translate-x-full" : "translate-x-0"}`}
              />
              {(
                [
                  ["jd", t("岗位画像", "Job profile"), FileText],
                  ["chat", t("助理对话", "Advisor chat"), Bot],
                ] as const
              ).map(([mode, label, Icon]) => {
                const isTabActive = leftViewMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={isTabActive}
                    onClick={() => onShowLeftPage(mode)}
                    className={`relative z-10 agent-btn-press inline-flex items-center justify-center gap-1.5 py-1.5 rounded-md text-[12px] font-medium cursor-pointer ${
                      isTabActive ? (isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900") : isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"
                    }`}
                  >
                    <Icon size={13} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      <div key={leftViewMode} className={`advisor-chat-body flex-1 flex flex-col min-h-0 overflow-hidden ${pageMotion === "forward" ? "agent-page-forward" : pageMotion === "back" ? "agent-page-back" : ""}`}>
        {leftViewMode === "jd" && (
          <AgentJdDetailsView
            isDark={isDark}
            t={t}
            currentJob={currentJob}
            currentJobView={currentJobView}
            resume={resume}
            structuredJd={structuredJd}
            proposals={proposals}
            displayResponsibilities={displayResponsibilities}
            displayQualifications={displayQualifications}
            isJobSpecFolded={isJobSpecFolded}
            onToggleFold={onToggleFold}
            copiedId={copiedId}
            onCopy={onCopy}
          />
        )}

        {leftViewMode === "chat" && (
          <div className={`flex flex-col min-h-0 flex-1 ${isDark ? "bg-[var(--ui-surface,#27282f)]" : "bg-white"}`}>
            {!isGlobalAdvisorActive && (
              <div className={`advisor-chat-heading flex-wrap px-4 py-2 border-b flex items-center justify-between shrink-0 ${isDark ? "bg-[var(--ui-surface-raised,#2e3038)] border-[var(--ui-border,#484b58)]" : "bg-slate-50/70 border-slate-200"}`}>
                <div className="flex items-center gap-2">
                  <MessageSquare size={14} className="text-emerald-500" />
                  <h3 className={`text-xs font-bold ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>{t("助理协同对话 (Career Copilot)", "Career Copilot Chat")}</h3>
                </div>
                <div className="advisor-chat-actions flex flex-wrap items-center gap-2">
                  {onStartNewThread && (
                    <ConversationThreadSwitcher
                      threads={threads}
                      activeThreadId={activeThreadId}
                      currentMessages={visibleMessages}
                      disabled={chatLoading}
                      isDark={isDark}
                      compact
                      newButtonTestId="advisor-start-new-thread-btn"
                      historyButtonTestId="advisor-thread-history-btn"
                      onStartNewThread={onStartNewThread}
                      onSelectThread={(threadId) => onSelectThread?.(threadId)}
                      onDeleteThread={onDeleteThread}
                      t={t}
                    />
                  )}
                  <AgentAutoSpeechToggle enabled={autoSpeechEnabled} onToggle={onToggleAutoSpeech} />
                  {resumeEditContext && (
                    <button
                      type="button"
                      aria-pressed={shareResumeForEditing}
                      disabled={chatLoading}
                      onClick={onToggleShareResume}
                      title={t("开启后仅向所选模型发送当前简历视图中的个人简介、技能和经历要点；不会发送姓名、联系方式、头像或简历全文。", "When enabled, only the current resume view’s headline, skills and experience claims are sent to the selected model. Name, contact details, photo and the full resume are excluded.")}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[10px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50 ${
                        shareResumeForEditing
                          ? isDark ? "border-emerald-400/45 bg-emerald-500/15 text-emerald-200" : "border-emerald-300 bg-emerald-50 text-emerald-800"
                          : isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface,#27282f)] text-[var(--ui-text-secondary,#c7cad4)] hover:border-emerald-500/40" : "border-slate-200 bg-white text-slate-600 hover:border-emerald-300"
                      }`}
                    >
                      <ShieldCheck size={12} />
                      <span>{shareResumeForEditing ? t("简历字段已授权", "Resume fields shared") : t("允许 Agent 读取简历字段", "Allow resume fields")}</span>
                    </button>
                  )}
                  <span className={`text-[10px] hidden sm:inline ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-400"}`}>{t("支持查企业 · 优化经历 · 答辩攻略", "Company check · Polish resume · Interview tips")}</span>
                </div>
              </div>
            )}

            {isGlobalAdvisorActive && resumeEditContext && !shareResumeForEditing && (
              <div data-testid="resume-diagnostics-consent-callout" className={`shrink-0 border-b px-3.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs ${isDark ? "border-emerald-500/20 bg-emerald-500/[0.06] text-slate-200" : "border-emerald-200/80 bg-emerald-50/65 text-slate-800"}`}>
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <ShieldCheck size={13} className="text-emerald-500 shrink-0" />
                  <p className="truncate text-[11px] leading-snug" title={t("开启简历诊断授权后，Agent 可精准读取你的在职起止月份、短经历与学历措辞、以及页眉/页数版式体检信号（绝不发送姓名、电话、邮箱或头像原图）。", "Enable resume diagnostics so the advisor can inspect employment dates, education wording, and layout anti-patterns (name, phone, email, and photo bytes are never sent).")}>
                    {t("开启脱敏简历诊断后，Agent 可核查在职月份、短经历与版式信号（绝不发送姓名/联系方式/头像）", "Enable scrubbed resume diagnostics to inspect dates, tenure & layout signals (PII & photo never sent)")}
                  </p>
                </div>
                <button type="button" data-testid="enable-resume-diagnostics-banner-btn" disabled={chatLoading} onClick={onToggleShareResume} className="agent-btn-press shrink-0 inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[10.5px] font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50 cursor-pointer">
                  <ShieldCheck size={11} />
                  <span>{t("一键开启脱敏简历诊断", "Enable scrubbed resume context")}</span>
                </button>
              </div>
            )}

            <div ref={chatThreadRef} className="advisor-chat-thread flex-1 overflow-y-auto px-4 py-3 space-y-3 min-h-0 agent-custom-scrollbar">
              {quoteSelection}
              {messagesCount === 0 && (
                <AgentEmptyPromptCards isDark={isDark} t={t} mode={isGlobalAdvisorActive ? "global" : "job"} company={currentJob?.company} onSendMessage={onSendMessage} onTriggerGuide={triggerAgentGuide} />
              )}

              {hiddenMessageCount > 0 && (
                <div className="flex justify-center pb-1">
                  <button type="button" onClick={onShowMoreMessages} className={`rounded-full border px-3 py-1 text-[11px] font-medium transition-colors cursor-pointer ${isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)] text-[var(--ui-text-secondary,#c7cad4)] hover:border-emerald-500/40" : "border-slate-200 bg-slate-50 text-slate-600 hover:border-emerald-300"}`}>
                    {t(`展开更早的 ${hiddenMessageCount} 条对话记录（共 ${messagesCount} 条）`, `Show ${hiddenMessageCount} earlier messages (${messagesCount} total)`)}
                  </button>
                </div>
              )}

              {visibleMessages.map((msg, index) => (
                <AdvisorChatMessageRow
                  key={msg.id}
                  msg={msg}
                  previous={index ? visibleMessages[index - 1] : precedingMessage}
                  isDark={isDark}
                  t={t}
                  copiedId={copiedId}
                  isLastAssistant={msg.id === lastAssistantMessageId}
                  chatLoading={chatLoading}
                  postRunSummary={postRunSummaries[msg.id]}
                  speech={speech}
                  resumeProposalStates={resumeProposalStates}
                  submittedClarifications={submittedClarifications}
                  canShareResume={Boolean(resumeEditContext)}
                  shareResumeEnabled={shareResumeForEditing}
                  resumeShareRequestStates={resumeShareRequestStates}
                  callbacksRef={chatRowCallbacksRef}
                />
              ))}


              {chatLoading && (
                <div role="status" aria-live="polite" className="py-1.5">
                  <AgentExecutionVisualizer
                    variant="wide"
                    live
                    state={liveExecutionState ?? undefined}
                    isDark={isDark}
                    modelLabel={taskRuntimeLabel}
                    effort={activeEffort}
                    fallbackStatusText={t("Agent 正在结合当前岗位与本次授权内容思考…", "Agent is considering the current job and the context you shared…")}
                  />
                  {liveExecutionState && (
                    <LiveStreamingReplyPreview
                      variant="advisor"
                      scopeKey={chatRowCallbacksRef.current?.rootScopeKey}
                      state={liveExecutionState}
                      isDark={isDark}
                      t={t}
                    />
                  )}
                </div>
              )}
              {(chatNotice || (!chatLoading && pendingChatId)) && (
                <p role="status" className="px-2 py-1 text-xs text-emerald-600 dark:text-emerald-300">
                  {chatNotice || t("上次对话请求已中断，问题与已完成记录已保留。请核对后手动重试；未自动重发。", "The previous request was interrupted. Your question and history are still here. Review them before retrying.")}
                </p>
              )}
              <div ref={chatEndRef} />
            </div>

            <div className={`px-3.5 py-1.5 border-t flex items-center gap-1.5 overflow-x-auto agent-custom-scrollbar text-[11px] shrink-0 ${isDark ? "bg-[var(--ui-surface-raised,#2e3038)] border-[var(--ui-border,#484b58)]" : "bg-slate-50 border-slate-200"}`}>
              <span className={`shrink-0 font-medium ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-400"}`}>{t("快捷指令:", "Quick prompts:")}</span>
              {onOpenJobSearch && (
                <button type="button" disabled={chatLoading} className={`agent-btn-press shrink-0 rounded-full border px-3 py-1 transition-colors disabled:opacity-50 cursor-pointer ${isDark ? "bg-[var(--ui-surface,#27282f)] hover:bg-[var(--ui-hover,#41434e)] hover:text-emerald-300 hover:border-emerald-500/40 border-[var(--ui-border,#484b58)] text-[var(--ui-text-secondary,#c7cad4)]" : "bg-white hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-200 border-slate-200 text-slate-700"}`} onClick={() => onOpenJobSearch()}>
                  {t("对话寻岗", "Find jobs in chat")}
                </button>
              )}
              {GUIDE_CHIPS.map((guide) => (
                <button key={guide.id} type="button" data-testid={`workspace-guide-${guide.id}`} disabled={chatLoading} onClick={() => onInsertGuidePrompt(t(guide.promptZh, guide.promptEn))} className="shrink-0 rounded-full border border-emerald-300 px-3 py-1 text-emerald-800 hover:bg-emerald-50 disabled:opacity-50 dark:border-emerald-700 dark:text-emerald-300 dark:hover:bg-emerald-950/30">
                  {t(guide.zh, guide.en)}
                </button>
              ))}
              {isGlobalAdvisorActive ? (
                <>
                  <button type="button" onClick={() => void onSendMessage(t("请先给我做一次坦诚诊断，再用澄清问题卡一次性确认我的目标方向、薪资底线与出差/办公方式红线，然后用表格对比可行路径。", "Diagnose my current profile, ask my target roles, salary floor, and travel/work-mode boundaries in one clarification card, then compare viable paths in a table."))} disabled={chatLoading} className={quickChipClass}>🧭 {t("多路径求职策略", "Multi-path strategy")}</button>
                  <button type="button" onClick={() => void onSendMessage(t("帮我用表格逐模块排查当前简历中容易被 HR 误判的信号，并给出针对目标方向的简历重构建议。", "Audit signals in my resume that might mislead recruiters and provide a module-by-module refactor table."))} disabled={chatLoading} className={quickChipClass}>✍️ {t("简历模块重构对照", "Resume refactor matrix")}</button>
                  <button type="button" onClick={() => void onSendMessage(t("帮我梳理离职证明、背调风险以及短期经历的中英双语标准面试口径，缺少背景先用澄清问题卡问我。", "Prepare background-check safeguards and bilingual interview scripts for sensitive tenures or layoffs; ask missing details in a clarification card first."))} disabled={chatLoading} className={quickChipClass}>🛡️ {t("背调与离职口径", "Backcheck & layoff scripts")}</button>
                </>
              ) : (
                <>
                  <button type="button" onClick={() => void onSendMessage(t("帮我深入调研这家公司的控股背景、实控人与业务稳定性", "Inspect company ownership, background and stability"))} disabled={chatLoading} className={quickChipClass}>🔍 {t("调研实控人与背景", "Inspect company background")}</button>
                  <button type="button" onClick={() => void onSendMessage(t("对照目标岗位，找一条最有依据的经历，写清交付对象和本人动作；缺少关键细节就先问我。", "Help me refine one supported contribution for the target role. Ask me for missing details before suggesting a rewrite."))} disabled={chatLoading} className={quickChipClass}>✍️ {t("打磨一条核心经历", "Refine a key contribution")}</button>
                  <button type="button" onClick={() => void onSendMessage(t("分析这个岗位面试官最可能深挖的技术考点，并为我提供高情商防守话术", "Analyze tricky interview questions and provide defense script"))} disabled={chatLoading} className={quickChipClass}>🛡️ {t("面试考点与防守策略", "Interview defense tips")}</button>
                  <button type="button" onClick={() => void onSendMessage(t("针对目标岗位，分析我目前最大的技能或经历缺口，给出短期攻坚建议", "Diagnose skill gaps and suggest learning roadmap"))} disabled={chatLoading} className={quickChipClass}>🎯 {t("技能缺口诊断建议", "Skill gap diagnosis")}</button>
                </>
              )}
            </div>

            <div className={`advisor-chat-composer px-3 py-2.5 border-t shrink-0 ${isDark ? "border-[var(--ui-border,#262f3d)] bg-[var(--ui-surface-raised,#1e232d)]" : "border-[var(--ui-border,#d5dfec)] bg-[var(--ui-surface-raised,#f6f9fd)]"}`}>
              {onStartNewThread && (
                <ContextLengthHintBar
                  messagesCount={messagesCount}
                  threadKey={activeThreadId ?? "legacy"}
                  disabled={chatLoading}
                  isDark={isDark}
                  onStartNewThread={onStartNewThread}
                  t={t}
                />
              )}
              <div ref={composerDeckRef} className={`agent-composer-deck rounded-2xl border px-3 py-2 space-y-1.5 transition-[border-color,box-shadow,background-color,transform] duration-[180ms] ease-[cubic-bezier(0.23,1,0.32,1)] shadow-[var(--bm-specular-rim),var(--bm-shadow-card)] ${isDark ? "bg-[var(--ui-input,#131922)] border-[var(--bm-bento-border,rgba(255,255,255,0.16))]" : "bg-[var(--ui-input,#ffffff)] border-[var(--bm-bento-border,rgba(148,163,184,0.3))]"}`}>
                <input ref={chatImageInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" aria-label={t("上传图片给 Agent", "Upload images for Agent")} onChange={onChatImageSelection} />
                {annotationSummary}
                {investigation && <ChatInvestigationControl picker={investigation} t={t} disabled={chatLoading || readingChatImages} />}
                {chatLoading&&<AgentRunDraftNotice {...observedExecutionSignals(liveExecutionState)} t={t}/>}
                {composerTextarea}

                {(pendingReferences.some(reference => reference.type === "resume_text") || pendingAttachments.length > 0) && (
                  <div className="flex flex-wrap gap-2 px-1" aria-label={t("待发送的上下文附件", "Pending context attachments")}>
                    {pendingReferences.map((reference, index) => reference.type === "resume_text" && (
                      <div key={`${reference.sourceLabel}-${index}`} className={`flex max-w-full items-start gap-2 rounded-xl border px-2.5 py-2 text-[11px] ${isDark ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
                        <FileText size={13} className="mt-0.5 shrink-0" />
                        <span className="min-w-0"><strong className="block">{reference.sourceLabel}</strong><span className="block max-w-[360px] truncate opacity-80">{reference.text}</span></span>
                        <button type="button" className="shrink-0 opacity-70 hover:opacity-100" aria-label={t("移除引用", "Remove quote")} onClick={() => onRemoveReference(index)}><X size={13} /></button>
                      </div>
                    ))}
                    {pendingAttachments.map((attachment, index) => (
                      <div key={`${attachment.name}-${index}`} className={`relative h-20 w-24 overflow-hidden rounded-xl border ${isDark ? "border-[var(--ui-border,#484b58)] bg-black/20" : "border-slate-200 bg-slate-50"}`}>
                        <img src={attachment.dataUrl} alt={attachment.name} className="h-full w-full object-contain" />
                        <span className="absolute inset-x-0 bottom-0 truncate bg-black/55 px-1.5 py-1 text-[9px] text-white">{attachment.name}</span>
                        <button type="button" className="absolute right-1 top-1 rounded-full bg-black/65 p-0.5 text-white" aria-label={t(`移除图片 ${index + 1}`, `Remove image ${index + 1}`)} onClick={() => onRemoveAttachment(index)}><X size={11} /></button>
                      </div>
                    ))}
                  </div>
                )}
                {attachmentError && <p role="alert" className="px-1 text-[11px] text-rose-500">{attachmentError}</p>}
                {pendingAttachments.length > 0 && (
                  <div className={`px-1 text-[10px] leading-4 ${imageCapability === "unsupported" ? "text-rose-500" : imageCapability === "supported" ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-300"}`} role="status">
                    <strong>{modelImageCapabilityLabel(imageCapability, t)}</strong> · {modelImageCapabilityDescription(imageCapability, t)}
                    {imageCapability === "unsupported" && <button type="button" className="ml-1 underline underline-offset-2" onClick={onOpenConfig}>{t("更换模型", "Change model")}</button>}
                  </div>
                )}

                <div className="advisor-chat-controls flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800/80">
                  <div className="flex min-w-0 flex-1 items-center gap-2 text-[11px] select-none">
                    <button type="button" disabled={chatLoading || readingChatImages || pendingAttachments.length >= MAX_CHAT_IMAGES} onClick={() => chatImageInputRef.current?.click()} title={t("添加原始图片（最多 3 张，单张不超过 2 MB，不压缩）", "Attach original images (up to 3, at most 2 MB each, no compression)")} className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors duration-150 disabled:opacity-40 cursor-pointer ${isDark ? "border-[var(--ui-border,#484b58)] text-[var(--ui-text-secondary,#c7cad4)] hover:border-emerald-500/40 hover:text-emerald-300" : "border-slate-200 text-slate-600 hover:border-emerald-300 hover:text-emerald-700"}`} aria-label={t("上传图片", "Upload image")}><ImagePlus size={14} /></button>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_6px_#10b981]" />
                        <span className="shrink-0 font-medium text-[10.5px] text-emerald-600 dark:text-emerald-400">{chatLoading?t("草稿可编辑","Draft editable"):t("就绪", "Ready")}</span>
                        <span className="text-slate-300 dark:text-slate-600 hidden sm:inline">·</span>
                        <span className="truncate text-[10px] text-slate-400 hidden sm:inline" title={shareResumeForEditing ? t("本次还会发送当前简历视图中可见的个人简介、技能与经历要点，以生成可核验的修改建议；不发送姓名、邮箱、电话、头像或全文。", "This request also shares the visible headline, skills and experience claims from the current resume view for grounded edits. Name, email, phone, photo and the full resume are excluded.") : t("发送时会将对话内容、当前岗位，以及对话中的引用/图片发送给所选模型服务商；简历字段默认不共享，除非你明确开启上方开关或附加选中文字。", "Sending shares this conversation, current job and quoted text/images with the selected model provider. Resume fields are excluded unless you enable the switch above or attach selected text.")}>
                          {chatLoading?t("当前未发送 · Enter 换行","Not sent · Enter for newline"):shareResumeForEditing ? t("已授权脱敏简历字段 · Enter 发送", "Scrubbed resume shared · Enter to send") : t("简历默认不共享 · Enter 发送", "Resume private by default · Enter to send")}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <ChatGptComposerMenu llmConfig={llmConfig} disabled={chatLoading} client={chatGptClient} acpClient={acpClient} nativeAccountsClient={nativeAccountsClient} onOpenAiConfig={onOpenConfig} />
                    {chatLoading ? (
                      <button type="button" onClick={onStopChat} aria-label={t("停止生成并编辑问题", "Stop generating and edit question")} className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-full bg-rose-600 px-3.5 text-xs font-bold text-white transition-colors duration-150 hover:bg-rose-500">
                        <Square size={13} /><span>{t("停止", "Stop")}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void onSendMessage()}
                        disabled={readingChatImages || (!inputMessage.trim() && !pendingAttachments.length && !pendingReferences.length) || (pendingAttachments.length > 0 && imageCapability === "unsupported")}
                        className={`agent-btn-press inline-flex h-8 items-center gap-1.5 px-3.5 rounded-full text-xs font-semibold transition-[background-color,border-color,color,box-shadow,transform] duration-150 cursor-pointer select-none ${
                          (inputMessage.trim() || pendingAttachments.length || pendingReferences.length) && !chatLoading
                            ? "bg-[linear-gradient(90deg,#137CEF_0%,#3D69E6_52%,#525BDD_100%)] hover:brightness-105 text-white border border-blue-200/45 shadow-[0_8px_20px_-4px_rgba(37,99,235,0.45),inset_0_1px_0_rgba(255,255,255,0.36)] active:scale-95"
                            : isDark ? "bg-slate-800/90 border border-slate-600/80 text-slate-400 shadow-none disabled:opacity-100 cursor-not-allowed" : "bg-slate-100 border border-slate-300 text-slate-400 shadow-none disabled:opacity-100 cursor-not-allowed"
                        }`}
                      >
                        <Send size={13} /><span>{t("发送", "Send")}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
