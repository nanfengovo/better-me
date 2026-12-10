/** @jsxRuntime automatic */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { FactBase, LlmConfig, ProjectedResume, ResumeView } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";
import {
  Bot,
  ChevronRight,
  ExternalLink,
  ImagePlus,
  Loader2,
  Lock,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
} from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import { useLocalAgentRuntime } from "../lib/local-agent-runtime";
import { MAX_CHAT_IMAGES } from "../lib/chat-images";
import type { ResumeProposalWrite } from "../lib/resume-agent-context";
import { sendAgentChat, type ResumeTextReference } from "../services/agent-client";
import { getModelImageCapability } from "../lib/model-image-capability";
import { AgentWorkflowStepper } from "./agent-workspace/AgentWorkflowStepper";
import { AgentCompanionHeader } from "./agent-workspace/AgentCompanionHeader";
import { AgentCompanionToolsPanel } from "./agent-workspace/AgentCompanionToolsPanel";
import { AgentCompanionBanners } from "./agent-workspace/AgentCompanionBanners";
import { AgentCompanionThread } from "./agent-workspace/AgentCompanionThread";
import { AgentCompanionCanvasPortals } from "./agent-workspace/AgentCompanionCanvasPortals";
import { ContextLengthHintBar, ConversationThreadSwitcher } from "./agent-workspace/ConversationThreadSwitcher";
import { useCompanionStorageAndTasks } from "./agent-workspace/useCompanionStorageAndTasks";
import { useCompanionChatSession } from "./agent-workspace/useCompanionChatSession";
import "./agent-companion.css";
import { useAgentTaskRuntime } from "../lib/agent-task-runtime";
import { useAgentRouting } from "../lib/agent-routing";
import { openSharedWorkspaceBudgetPanel } from "./composer/WorkspaceBudgetQuickExpandBar";
import { AgentSurface, useAgentSidebar } from "./AgentSidebar";
import { defaultChatGptClient, type ChatGptClient } from "../services/chatgpt-client";
import type { AntigravityAcpClient } from "../services/acp-client";
import type { NativeAccountsClient } from "../services/native-accounts-client";
import { useRecoveryField, useWorkspaceRecovery } from "../lib/use-workspace-recovery";
import { CompanionRecoverySchema } from "../lib/advisor-recovery";
import { privateKey } from "../lib/identity";
import { AgentAutoSpeechToggle, useAgentSpeech, useSessionAutoSpeech } from "./AgentSpeechControl";
import { AgentVoiceTray, AgentVoiceTriggerButton, useCompanionVoiceInput } from "./AgentVoiceInput";
import { ChatGptComposerMenu } from "./ChatGptComposerMenu";

export interface ImportedIntakeSignal {
  token: number;
  documentId: string;
  fileName?: string;
}

export interface AgentCompanionProps {
  onOpenJobSearch?: (message?: string) => void;
  onNavigateToResume?: () => void;
  workspaceKey?: string;
  onOpenWorkspace: () => void;
  llmConfig: LlmConfig;
  onOpenAiConfig: () => void;
  resume?: ProjectedResume | null;
  factBase?: FactBase | null;
  resumeView?: ResumeView | null;
  document?: BetterMeDocument | null;
  onUpdateFactBase?: (factBase: FactBase) => void;
  onApplyResumeProposal?: (proposal: ResumeProposalWrite) => Promise<{ ok: boolean; message?: string }>;
  onApplyRefactorDocument?: (nextDoc: BetterMeDocument, label: string) => Promise<boolean> | boolean;
  onJumpToAnchor?: (anchor: string) => void;
  importedIntake?: ImportedIntakeSignal | null;
  onImportedIntakeConsumed?: () => void;
  initialReference?: ResumeTextReference | null;
  onReferenceConsumed?: () => void;
  initialPrompt?: string | null;
  onPromptConsumed?: () => void;
  chatGptClient?: ChatGptClient;
  acpClient?: AntigravityAcpClient;
  nativeAccountsClient?: NativeAccountsClient;
  sendChat?: typeof sendAgentChat;
}

export function AgentCompanion(props: AgentCompanionProps) {
  return <AgentCompanionSession key={privateKey(props.workspaceKey ?? "active-resume")} {...props} />;
}

function AgentCompanionSession({
  workspaceKey = "active-resume",
  onOpenWorkspace,
  onOpenJobSearch,
  onNavigateToResume,
  llmConfig,
  onOpenAiConfig,
  resume,
  factBase,
  resumeView,
  document: resumeDoc,
  onUpdateFactBase,
  onApplyResumeProposal,
  onApplyRefactorDocument,
  onJumpToAnchor,
  importedIntake,
  onImportedIntakeConsumed,
  initialReference,
  onReferenceConsumed,
  initialPrompt,
  onPromptConsumed,
  chatGptClient = defaultChatGptClient,
  acpClient,
  nativeAccountsClient,
  sendChat = sendAgentChat,
}: AgentCompanionProps) {
  const recovery = useWorkspaceRecovery(`companion:${workspaceKey}`, CompanionRecoverySchema, () => ({
    messages: [],
    draft: "",
    references: [],
    attachments: [],
    prompt: "",
    pending: false,
    activeThreadId: undefined,
    threads: [],
  }));
  const routing = useAgentRouting();
  const taskRuntime = useAgentTaskRuntime(llmConfig);
  const { t, theme } = useUiPreferences();
  const sidebar = useAgentSidebar();
  const showSidebar = sidebar?.show;
  const hideSidebar = sidebar?.hide;
  const [localOpen, setLocalOpen] = useState(false);
  const open = sidebar ? sidebar.open && sidebar.tab === "conversation" && sidebar.conversation === "companion" : localOpen;
  const speech = useAgentSpeech(`companion:${privateKey(workspaceKey)}`, open);
  const setOpen = useCallback(
    (next: boolean) => {
      if (showSidebar && hideSidebar) {
        if (next) showSidebar("conversation", "companion");
        else hideSidebar();
      } else {
        setLocalOpen(next);
      }
    },
    [showSidebar, hideSidebar],
  );

  const { runtimes, loading, refreshing, online, refresh } = useLocalAgentRuntime();
  const [runtimeExpanded, setRuntimeExpanded] = useState(false);
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [quickRunExpanded, setQuickRunExpanded] = useState(false);
  const [providerExpanded, setProviderExpanded] = useState(false);
  const [prompt, setPrompt] = useRecoveryField(recovery, "prompt");
  const imageCapability = getModelImageCapability(llmConfig);
  const [chatMessages, setChatMessages] = useRecoveryField(recovery, "messages");
  const autoSpeech = useSessionAutoSpeech(chatMessages, speech, open, workspaceKey);
  const [chatDraft, setChatDraft] = useRecoveryField(recovery, "draft");
  const [chatReferences, setChatReferences] = useRecoveryField(recovery, "references");
  const [chatAttachments, setChatAttachments] = useRecoveryField(recovery, "attachments");

  const chatThreadRef = useRef<HTMLDivElement>(null);
  const chatAutoScrollRef = useRef(true);
  const chatComposerRef = useRef<HTMLTextAreaElement>(null);
  const composeBarRef = useRef<HTMLDivElement>(null);
  const chatImageInputRef = useRef<HTMLInputElement>(null);
  const setChatNoticeProxyRef = useRef<Dispatch<SetStateAction<string>>>(() => {});
  const setChatErrorProxyRef = useRef<Dispatch<SetStateAction<string>>>(() => {});

  const storageAndTasks = useCompanionStorageAndTasks({
    workspaceKey,
    llmConfig,
    open,
    routing,
    taskRuntime,
    setChatMessages,
    setChatNotice: (msg) => setChatNoticeProxyRef.current(msg),
    setChatError: (msg) => setChatErrorProxyRef.current(msg),
    t,
  });

  const activeEffort =
    taskRuntime.runtime.kind === "antigravity" || taskRuntime.runtime.kind === "native"
      ? taskRuntime.runtime.effort
      : taskRuntime.runtime.kind === "model"
        ? taskRuntime.runtime.modelSettings.reasoningEffort
        : undefined;

  const session = useCompanionChatSession({
    workspaceKey,
    llmConfig,
    resume,
    factBase,
    resumeView,
    onUpdateFactBase,
    onApplyResumeProposal,
    onOpenJobSearch,
    onNavigateToResume,
    onJumpToAnchor,
    importedIntake,
    onImportedIntakeConsumed,
    sendChat,
    setOpen,
    setToolsExpanded,
    initialPending: recovery.value.pending,
    saveRecoveryField: recovery.field,
    activeThreadId: recovery.value.activeThreadId,
    threads: recovery.value.threads,
    onApplyThreadPatch: (patch) => {
      recovery.set((prev) => ({
        ...prev,
        ...patch,
      }));
    },
    chatMessages,
    setChatMessages,
    chatDraft,
    setChatDraft,
    chatReferences,
    setChatReferences,
    chatAttachments,
    setChatAttachments,
    routing,
    taskRuntime,
    storageAndTasks,
    imageCapability,
    activeEffort,
    t,
    chatThreadRef,
    chatAutoScrollRef,
    chatComposerRef,
  });

  setChatNoticeProxyRef.current = session.setChatNotice;
  setChatErrorProxyRef.current = session.setChatError;

  const { agent, agentSnapshot, agentStorageAlert, storageBannerRef, taskGuidance, setTaskGuidance, taskRecoveryBusy, taskBannerRef } = storageAndTasks;
  const { account, selection, chatLoading, readingChatAttachments, handleSendChat, handleStopChat, handleStartNewChat, handleAddChatImages } = session;

  const companionVoice = useCompanionVoiceInput({
    active: open,
    disabled: chatLoading || readingChatAttachments || Boolean(agentStorageAlert),
    onInsert: (text) => {
      setChatDraft((current) => (current.trim() ? `${current.trimEnd()}\n${text}` : text));
      queueMicrotask(() => chatComposerRef.current?.focus());
    },
  });

  const openCompanionModelPicker = useCallback(() => {
    composeBarRef.current?.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")?.click();
  }, []);

  const openSharedBudget = useCallback(() => {
    openSharedWorkspaceBudgetPanel({ agent, sidebar });
  }, [agent, sidebar]);

  const onReferenceConsumedRef = useRef(onReferenceConsumed);
  const onPromptConsumedRef = useRef(onPromptConsumed);
  const focusIncomingPromptRef = useRef(false);
  useEffect(() => { onReferenceConsumedRef.current = onReferenceConsumed; }, [onReferenceConsumed]);
  useEffect(() => { onPromptConsumedRef.current = onPromptConsumed; }, [onPromptConsumed]);

  useEffect(() => {
    const openCompanion = () => setOpen(true);
    window.addEventListener("betterme:open-companion", openCompanion);
    return () => window.removeEventListener("betterme:open-companion", openCompanion);
  }, [setOpen]);
  useEffect(() => {
    if (!initialPrompt) return;
    setOpen(true);
    setToolsExpanded(false);
    focusIncomingPromptRef.current = true;
    setChatDraft((current) => (current ? `${current}\n\n${initialPrompt}` : initialPrompt));
    onPromptConsumedRef.current?.();
  }, [initialPrompt, setOpen, setChatDraft]);
  useEffect(() => {
    if (!initialReference) return;
    setOpen(true);
    setToolsExpanded(false);
    setChatReferences((previous) =>
      previous.some((ref) => ref.text === initialReference.text && ref.sourceLabel === initialReference.sourceLabel)
        ? previous
        : [...previous, initialReference].slice(-5),
    );
    setChatDraft((current) => current || t("请结合引用的简历内容帮我分析。", "Please analyze the quoted resume text."));
    onReferenceConsumedRef.current?.();
  }, [initialReference, t, setOpen, setChatDraft, setChatReferences]);
  useEffect(() => { if (open && chatReferences.length) chatComposerRef.current?.focus(); }, [open, chatReferences.length]);
  useEffect(() => {
    if (open && focusIncomingPromptRef.current && chatComposerRef.current) {
      chatComposerRef.current.focus();
      focusIncomingPromptRef.current = false;
    }
  }, [open, chatDraft]);
  useEffect(() => {
    const thread = chatThreadRef.current;
    if (chatAutoScrollRef.current && thread) thread.scrollTop = thread.scrollHeight;
  }, [chatMessages, chatLoading, session.typingReplyId]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void refresh();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [open, refresh]);

  const available = useMemo(() => runtimes.filter((runtime) => runtime.status === "available"), [runtimes]);
  const statusLabel = loading
    ? t("探测本机 Agent", "Checking local agents")
    : online === false
      ? t("Agent Host 未连接", "Agent Host offline")
      : available.length > 0
        ? t(`${available.length} 个本机 Agent 可用`, `${available.length} local agent${available.length === 1 ? "" : "s"} ready`)
        : t("暂无可用本机 Agent", "No local agent ready");

  const openChatImagePicker = useCallback(() => {
    const input = chatImageInputRef.current;
    if (!input) return;
    try { if (typeof input.showPicker === "function") { input.showPicker(); return; } } catch { /* fallback */ }
    input.click();
  }, []);

  const lastAssistantMessage = useMemo(() => {
    for (let i = chatMessages.length - 1; i >= 0; i--) {
      if (chatMessages[i]?.role === "assistant") return chatMessages[i];
    }
    return undefined;
  }, [chatMessages]);
  const keepChatAtBottom = useCallback(() => { const thread = chatThreadRef.current; if (chatAutoScrollRef.current && thread) thread.scrollTop = thread.scrollHeight; }, []);
  const handleChatScroll = useCallback(() => {
    const thread = chatThreadRef.current;
    if (thread) chatAutoScrollRef.current = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 36;
    return chatAutoScrollRef.current;
  }, []);
  const sharedRunning = agentSnapshot?.data.tasks.filter((task) => task.status === "running").length ?? 0;

  return (
    <div className={`agent-companion ${sidebar ? "is-docked" : ""} ${open ? "is-open" : ""} agent-companion-state-${chatLoading ? "running" : "idle"}`}>
      {(sidebar || open) && (
        <AgentSurface name="companion">
          <section className="agent-companion-panel" role={sidebar ? undefined : "dialog"} aria-label={t("Agent 运行控制台", "Agent runtime console")}>
            <AgentCompanionHeader
              sidebar={Boolean(sidebar)}
              online={online}
              availableCount={available.length}
              onClose={() => setOpen(false)}
              recovery={recovery}
              agent={agent}
              agentSnapshot={agentSnapshot}
              routing={routing}
              account={account}
              selection={selection}
              llmConfig={llmConfig}
              chatLoading={chatLoading}
              chatGptClient={chatGptClient}
              shareAgentMemory={session.shareAgentMemory}
              onToggleShareAgentMemory={(value) => { if (!value) handleStopChat(); session.setShareAgentMemory(value); }}
              providerCheck={storageAndTasks.providerCheck}
              providerMessage={storageAndTasks.providerMessage}
              providerExpanded={providerExpanded}
              onToggleProviderExpanded={() => setProviderExpanded((cur) => !cur)}
              onProbeProvider={() => void storageAndTasks.probeProvider()}
              onOpenAiConfig={onOpenAiConfig}
              t={t}
            />

            <div className="agent-companion-content">
              <AgentSurface name="tools">
                <AgentCompanionToolsPanel
                  workspaceKey={workspaceKey}
                  rootScopeKey={agent?.workspaceKey ?? workspaceKey}
                  llmConfig={llmConfig}
                  taskRuntimeLabel={taskRuntime.label}
                  preferredRuntimeId={taskRuntime.preferredRuntimeId}
                  runtimes={runtimes}
                  availableCount={available.length}
                  loading={loading}
                  refreshing={refreshing}
                  online={online}
                  statusLabel={statusLabel}
                  toolsExpanded={toolsExpanded}
                  runtimeExpanded={runtimeExpanded}
                  quickRunExpanded={quickRunExpanded}
                  prompt={prompt}
                  onToggleTools={() => setToolsExpanded((cur) => !cur)}
                  onToggleRuntimeExpanded={() => setRuntimeExpanded((cur) => !cur)}
                  onToggleQuickRun={() => setQuickRunExpanded((cur) => !cur)}
                  onRefresh={() => void refresh(true)}
                  onPromptChange={setPrompt}
                  t={t}
                />
              </AgentSurface>

              <section className="agent-companion-chat" aria-label={t("Agent 对话", "Agent chat")}>
                <div className="agent-companion-chat-heading">
                  <div className="agent-companion-chat-heading-main">
                    {!sidebar && <span className="agent-companion-chat-title"><MessageSquare size={13} />{t("Agent 对话", "Agent chat")}</span>}
                    {resume ? (
                      <button
                        type="button"
                        className={`agent-companion-resume-share ${session.shareResumeContext ? "is-enabled" : ""}`}
                        aria-label={session.shareResumeContext ? t("已授权 Agent 读取简历字段", "Resume fields shared with Agent") : t("允许 Agent 读取简历字段", "Allow Agent to read resume fields")}
                        aria-pressed={session.shareResumeContext}
                        title={t("开启后仅发送当前简历视图中的简介、技能与可见经历要点；不发送姓名、联系方式、头像或简历全文。内容会发送到当前配置的模型服务。", "When enabled, only the current resume view’s headline, skills and visible experience highlights are sent to the configured model. Name, contact details, photo and the full resume are excluded.")}
                        disabled={chatLoading}
                        onClick={session.handleToggleResumeSharing}
                      >
                        {session.shareResumeContext ? <ShieldCheck size={12} aria-hidden="true" /> : <Lock size={11} aria-hidden="true" />}
                        <span>{session.shareResumeContext ? t("简历已授权", "Resume shared") : t("简历未共享", "Resume private")}</span>
                      </button>
                    ) : (
                      sidebar && <span className="agent-companion-chat-title"><MessageSquare size={13} />{t("自由对话", "Free chat")}</span>
                    )}
                  </div>
                  <div className="agent-companion-chat-heading-actions">
                    <div className="agent-companion-chat-heading-threads">
                      <ConversationThreadSwitcher
                        threads={recovery.value.threads ?? []}
                        activeThreadId={recovery.value.activeThreadId}
                        currentMessages={chatMessages}
                        disabled={chatLoading || taskRecoveryBusy}
                        isDark={theme === "dark"}
                        compact
                        popoverAlign={sidebar ? "stretch" : "right"}
                        showNewWhenEmpty={false}
                        newButtonTestId="agent-companion-new-chat"
                        historyButtonTestId="agent-companion-thread-history"
                        onStartNewThread={() => handleStartNewChat(true)}
                        onSelectThread={session.handleSelectThread}
                        onDeleteThread={session.handleDeleteThread}
                        t={t}
                      />
                    </div>
                    <div className="agent-companion-chat-heading-utils">
                      <AgentAutoSpeechToggle enabled={autoSpeech.enabled} onToggle={autoSpeech.toggle} compact={Boolean(sidebar)} />
                      {sidebar && (
                        <button type="button" className="agent-companion-open-inline" aria-label={t("打开完整 Agent 工作台", "Open full Agent Workbench")} title={t("打开完整 Agent 工作台", "Open full Agent Workbench")} onClick={() => { setOpen(false); onOpenWorkspace(); }}>
                          <span>{t("完整工作台", "Workbench")}</span>
                          <ExternalLink size={12} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                {factBase && resumeView && resume && (
                  <AgentWorkflowStepper t={t} isDark={theme === "dark"} hasIntake={Boolean(session.proactiveIntake)} intakeSubmitted={Boolean(session.proactiveSubmittedSummary)} pendingFactAudits={session.pendingFactAudits} mountedProjectsCount={session.mountedProjects.length} hasRefactorPlan={Boolean(session.latestRefactorPlanCard)} interviewNotesCount={session.interviewNotesCount} estimatedPages={session.proactiveIntake?.diagnostics.estimatedPages} onSelectStage={session.handleSelectWorkflowStage} />
                )}

                <AgentCompanionThread
                  key={recovery.value.activeThreadId ?? "legacy-companion"}
                  chatThreadRef={chatThreadRef}
                  onScroll={handleChatScroll}
                  isDark={theme === "dark"}
                  t={t}
                  chatMessages={chatMessages}
                  chatLoading={chatLoading}
                  chatReferences={chatReferences}
                  chatAttachments={chatAttachments}
                  chatAttachmentError={session.chatAttachmentError}
                  readingChatAttachments={readingChatAttachments}
                  imageCapability={imageCapability}
                  shareResumeContext={session.shareResumeContext}
                  onShareResumeContextChange={session.setShareResumeContext}
                  hasResumeBundle={Boolean(factBase && resumeView && resume)}
                  proactiveIntake={session.proactiveIntake}
                  proactiveSubmittedSummary={session.proactiveSubmittedSummary}
                  auditDecisions={session.auditDecisions}
                  mountedProjects={session.mountedProjects}
                  onFactAuditDecision={session.handleFactAuditDecision}
                  onMountedProjectsChange={session.setMountedProjects}
                  onDismissIntake={() => session.setProactiveIntake(null)}
                  onIntakeSubmitted={session.setProactiveSubmittedSummary}
                  speech={speech}
                  postRunSummaries={session.postRunSummaries}
                  liveExecutionState={session.liveExecutionState}
                  liveModelLabel={taskRuntime.label}
                  liveEffort={activeEffort}
                  typingReplyId={session.typingReplyId}
                  onFinishTyping={session.finishReplyTyping}
                  onTypingProgress={keepChatAtBottom}
                  copiedActionId={session.copiedActionId}
                  onCopyAction={session.handleCopyAction}
                  resumeProposalStates={session.proposalReview.states}
                  onDecideProposal={(key, action, approve) => void session.proposalReview.decide(key, action, approve)}
                  submittedClarifications={session.submittedClarifications}
                  onMarkClarificationSubmitted={(key, formattedAnswer) => session.setSubmittedClarifications((prev) => ({ ...prev, [key]: formattedAnswer }))}
                  resumeShareRequestStates={session.resumeShareRequestStates}
                  onApproveResumeShareRequest={session.handleApproveResumeShareRequest}
                  onDismissResumeShareRequest={session.handleDismissResumeShareRequest}
                  onSendChat={handleSendChat}
                  onOpenStrategyBriefing={session.setActiveBriefing}
                  onOpenRefactorPlan={resumeDoc && onApplyRefactorDocument ? session.setActiveRefactorPlan : undefined}
                  onSelectGuidePrompt={(suggestion) => {
                    setChatDraft((cur) => (cur.trim() ? `${cur.trim()}\n\n${suggestion}` : suggestion));
                    chatComposerRef.current?.focus();
                  }}
                  onOpenJobSearch={onOpenJobSearch ? () => { setOpen(false); onOpenJobSearch(); } : undefined}
                  onRemoveReference={(index) => setChatReferences((prev) => prev.filter((_, i) => i !== index))}
                  onRemoveAttachment={(index) => setChatAttachments((prev) => prev.filter((_, i) => i !== index))}
                  onOpenAiConfig={onOpenAiConfig}
                  chatGptClient={chatGptClient}
                  acpClient={acpClient}
                  nativeAccountsClient={nativeAccountsClient}
                  onQuotaSwitched={session.handleQuotaSwitched}
                  onOpenModelPicker={openCompanionModelPicker}
                  onRetrySend={() => void handleSendChat()}
                  onStartNewThread={() => handleStartNewChat(true)}
                  onOpenBudget={openSharedBudget}
                  rootScopeKey={session.sessionRootScopeKey}
                />

                <AgentCompanionBanners
                  hasAgent={Boolean(agent)}
                  hasSidebar={Boolean(sidebar)}
                  agentStorageAlert={agentStorageAlert}
                  storageBannerRef={storageBannerRef}
                  storageRecovering={storageAndTasks.storageRecovering}
                  storageSaving={Boolean(agentSnapshot?.saving)}
                  storageExported={storageAndTasks.storageExported}
                  storageActionError={storageAndTasks.storageActionError}
                  onShowMemory={() => sidebar?.show("memory")}
                  onRecoverStorage={() => void storageAndTasks.handleRecoverAgentStorage()}
                  onExportRecords={storageAndTasks.handleExportAgentRecords}
                  onReloadRecords={() => void storageAndTasks.handleReloadAgentRecords()}
                  taskGuidance={taskGuidance}
                  taskBannerRef={taskBannerRef}
                  taskRecoveryBusy={taskRecoveryBusy}
                  chatLoading={chatLoading}
                  canRetrySend={Boolean(chatDraft.trim() || chatReferences.length > 0 || chatAttachments.length > 0)}
                  rootScopeKey={session.sessionRootScopeKey}
                  chatGptClient={chatGptClient}
                  acpClient={acpClient}
                  nativeAccountsClient={nativeAccountsClient}
                  onDismissTaskGuidance={() => setTaskGuidance(null)}
                  onQuotaSwitched={session.handleQuotaSwitched}
                  onOpenModelPicker={openCompanionModelPicker}
                  onRetrySend={() => void handleSendChat()}
                  onOpenModels={() => { if (sidebar) sidebar.show("settings"); else onOpenAiConfig(); }}
                  onSyncTaskHistory={(id) => void storageAndTasks.handleSyncTaskHistory(id)}
                  onResumeTask={(id) => void storageAndTasks.handleResumeTask(id)}
                  onStartNewChat={() => handleStartNewChat(true)}
                  onOpenBudget={openSharedBudget}
                  onOpenAiConfig={onOpenAiConfig}
                  t={t}
                />

                <ContextLengthHintBar
                  messagesCount={chatMessages.length}
                  threadKey={recovery.value.activeThreadId ?? "legacy-companion"}
                  disabled={chatLoading || taskRecoveryBusy}
                  isDark={theme === "dark"}
                  onStartNewThread={() => handleStartNewChat(true)}
                  t={t}
                />

                <div className="agent-companion-chat-compose">
                  <AgentVoiceTray voice={companionVoice} disabled={chatLoading || readingChatAttachments || Boolean(agentStorageAlert)} t={t} />
                  <input
                    ref={chatImageInputRef}
                    className="agent-companion-file-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    aria-label={t("选择对话图片", "Choose chat images")}
                    onChange={(event) => {
                      const input = event.currentTarget;
                      const files = Array.from(input.files ?? []);
                      input.value = "";
                      void handleAddChatImages(files);
                    }}
                  />
                  <textarea
                    ref={chatComposerRef}
                    aria-label={t("发送给 Agent", "Message Agent")}
                    rows={2}
                    value={chatDraft}
                    onChange={(event) => setChatDraft(event.target.value)}
                    onPaste={(event) => {
                      const clipboard = event.clipboardData;
                      const imageFiles = Array.from(clipboard.items).filter((i) => i.kind === "file" && i.type.startsWith("image/")).map((i) => i.getAsFile()).filter((f): f is File => f !== null);
                      const files = imageFiles.length ? imageFiles : Array.from(clipboard.files).filter((f) => f.type.startsWith("image/"));
                      if (!files.length) return;
                      event.preventDefault();
                      void handleAddChatImages(files);
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void handleSendChat();
                      }
                    }}
                    placeholder={
                      sidebar
                        ? t("向 Agent 提问…（Enter 发送）", "Ask Agent… (Enter to send)")
                        : t("向 Agent 提问…（Enter 发送，Shift+Enter 换行）", "Ask the Agent… (Enter to send, Shift+Enter for new line)")
                    }
                    disabled={chatLoading || readingChatAttachments}
                  />
                  <div className="agent-companion-chat-compose-bar" ref={composeBarRef}>
                    <button type="button" className="agent-companion-chat-attach" aria-label={t("添加图片", "Add image")} title={t("添加原始 PNG、JPEG 或 WebP（最多 3 张，单张不超过 2 MB，不压缩）", "Add original PNG, JPEG or WebP (up to 3, at most 2 MB each, no compression)")} onClick={openChatImagePicker} disabled={chatLoading || readingChatAttachments || chatAttachments.length >= MAX_CHAT_IMAGES}>
                      {readingChatAttachments ? <Loader2 size={14} className="is-spinning" /> : <ImagePlus size={14} />}
                    </button>
                    <AgentVoiceTriggerButton voice={companionVoice} disabled={chatLoading || readingChatAttachments || Boolean(agentStorageAlert)} t={t} />
                    <ChatGptComposerMenu llmConfig={llmConfig} disabled={chatLoading} compact client={chatGptClient} acpClient={acpClient} nativeAccountsClient={nativeAccountsClient} onOpenAiConfig={onOpenAiConfig} />
                    {chatLoading ? (
                      <button type="button" className="agent-companion-chat-send agent-companion-stop-chat" aria-label={t("停止生成并编辑问题", "Stop generating and edit question")} title={t("停止并修改", "Stop and edit")} onClick={handleStopChat}><Square size={13} /></button>
                    ) : (
                      <button type="button" className="agent-companion-chat-send" aria-label={t("发送消息", "Send message")} title={agentStorageAlert ? t("请先处理上方本地记录冲突后再发送", "Resolve the local record conflict above before sending") : undefined} onClick={() => void handleSendChat()} disabled={Boolean(agentStorageAlert) || readingChatAttachments || (chatAttachments.length > 0 && imageCapability === "unsupported") || (!chatDraft.trim() && chatReferences.length === 0 && chatAttachments.length === 0)}><Send size={13} /></button>
                    )}
                  </div>
                </div>
                <div className="agent-companion-chat-footer">
                  {session.chatNotice && <p className="agent-companion-chat-notice" role="status">{session.chatNotice}</p>}
                  {session.chatError && <p className="agent-companion-chat-error" role="alert">{session.chatError}</p>}
                  {lastAssistantMessage?.meta?.status === "truncated" && (
                    <button type="button" className="agent-companion-chat-continue" onClick={() => void handleSendChat(t("请从上一条回复的结束位置继续，不要重复内容，并补完未回答的部分。", "Continue from the end of the previous reply without repeating completed content."))} disabled={chatLoading}>
                      {chatLoading ? <Loader2 size={12} className="is-spinning" /> : <RefreshCw size={12} />}{t("继续补完", "Continue reply")}
                    </button>
                  )}
                </div>
              </section>
            </div>

            {!sidebar && (
              <button type="button" className="agent-companion-open-btn" onClick={() => { setOpen(false); onOpenWorkspace(); }}>
                <Bot size={15} /><span>{t("打开完整 Agent 工作台", "Open full Agent Workbench")}</span><ChevronRight size={14} />
              </button>
            )}
          </section>
        </AgentSurface>
      )}
      {!sidebar && (
        <button type="button" className="agent-companion-trigger" aria-expanded={open} aria-label={t("打开 Agent 伴侣", "Open Agent Companion")} aria-describedby={sharedRunning ? "betterme-agent-running-count" : undefined} title={sharedRunning ? `BetterMe Agent · ${sharedRunning} 项运行中` : statusLabel} onClick={() => setOpen(!open)}>
          <span className="agent-companion-orbit" />
          <Bot size={22} />
          <span className={`agent-companion-status-dot ${online === false ? "is-offline" : available.length > 0 ? "is-ready" : "is-idle"}`} />
          {sharedRunning > 0 && <span id="betterme-agent-running-count" className="agent-companion-running-count" aria-label={`${sharedRunning} 项 Agent 任务运行中`}>{sharedRunning}</span>}
        </button>
      )}
      <AgentCompanionCanvasPortals
        activeRefactorPlan={session.activeRefactorPlan}
        activeBriefing={session.activeBriefing}
        resumeDoc={resumeDoc}
        onApplyRefactorDocument={onApplyRefactorDocument}
        isDark={theme === "dark"}
        t={t}
        copiedId={session.copiedActionId}
        onCopy={session.handleCopyAction}
        onCloseRefactor={() => session.setActiveRefactorPlan(null)}
        onCloseBriefing={() => session.setActiveBriefing(null)}
        onOpenJobSearch={onOpenJobSearch}
        onNavigateToResume={onNavigateToResume}
        onSendFollowUp={(followPrompt) => void handleSendChat(followPrompt)}
        chatBusy={chatLoading}
      />
    </div>
  );
}
