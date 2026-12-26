/** @jsxRuntime automatic */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { FactBase, LlmConfig, ProjectedResume, ResumeView } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";
import { careerRuntimeBinding, usesLocalChatBudget } from "@better-me/agent-contracts";
import {
  Bot,
  ChevronRight,
  ExternalLink,
  ImagePlus,
  Loader2,
  Lock,
  ListChecks,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
} from "lucide-react";
import type { InteractiveUiMode } from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { useLocalAgentRuntime } from "../lib/local-agent-runtime";
import { MAX_CHAT_IMAGES } from "../lib/chat-images";
import { createCompanionResumeSummary, createResumeAgentContext, type ResumeProposalWrite } from "../lib/resume-agent-context";
import { createComposerBudgetEstimator } from "../lib/fast-composer-budget";
import { sendAgentChat, type ChatMessage, type ResumeTextReference } from "../services/agent-client";
import { defaultFreeChatTaskClient, matchesSharedResume } from "../services/free-chat-task-client";
import { getModelImageCapability } from "../lib/model-image-capability";
import { ChatInvestigationControl } from "./agent-workspace/ChatInvestigationPicker";
import { AgentWorkflowStepper, type AgentWorkflowStageId } from "./agent-workspace/AgentWorkflowStepper";
import { AgentCompanionHeader } from "./agent-workspace/AgentCompanionHeader";
import { AgentCompanionToolsPanel } from "./agent-workspace/AgentCompanionToolsPanel";
import { AgentCompanionBanners } from "./agent-workspace/AgentCompanionBanners";
import { useAccountConversationDirectory } from "./agent-workspace/useAccountConversationDirectory";
import { AccountConversationReadOnly, type AccountConversationPreview } from "./agent-workspace/AccountConversationReadOnly";
import { mergeAccountThreadIndex,countUnmatchedLocalThreads,isAccountTaskSafeToRestore,reconcileOpenAccountThread,prepareLegacyImport,type LegacyImportCandidate,type AccountThreadRow } from "../lib/account-conversation-index";
import { importAccountConversationBatch,readAccountConversationProjection } from "../services/account-conversations";
import { mapFreeChatTaskMessages } from "./agent-workspace/companion-helpers";
import { AgentRunDraftNotice, observedExecutionSignals } from "./agent-workspace/AgentRunDraftNotice";
import { AgentFollowupQueueCard, SaveFollowupButton } from "./agent-workspace/AgentFollowupQueueCard";
import { originalRepairDraft } from "../lib/partial-reply-repair";
import { AgentCompanionThread } from "./agent-workspace/AgentCompanionThread";
import { ChatQuoteSelection } from "./agent-workspace/ChatQuoteSelection";
import { ChatAnnotations } from "./agent-workspace/ChatAnnotations";
import { CompanionComposerContext } from "./agent-workspace/CompanionComposerContext";
import { MemoryNebulaLauncher } from "./agent-runs/RunLauncher";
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
import { CompanionRecoverySchema, reconcileCompanionNewThread, type ChatThreadSnapshot } from "../lib/advisor-recovery";
import { captureIdentityLease, identityGenerationSnapshot, privateKey } from "../lib/identity";
import { AgentAutoSpeechToggle, useAgentSpeech, useSessionAutoSpeech } from "./AgentSpeechControl";
import { AgentVoiceTray, AgentVoiceTriggerButton, useCompanionVoiceInput } from "./AgentVoiceInput";
import { ChatGptComposerMenu } from "./ChatGptComposerMenu";
import { useConfirmOrFallback } from "./ConfirmationDialog";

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
  onApplyRefactorDocument?: (nextDoc: BetterMeDocument, label: string, source: BetterMeDocument) => Promise<boolean> | boolean;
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

const EMPTY_COMPANION_THREADS: readonly ChatThreadSnapshot[] = [];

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
  const speechScope = `companion:${privateKey(workspaceKey)}:${recovery.value.activeThreadId ?? "legacy"}`;
  const speech = useAgentSpeech(speechScope, open);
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
  const [resumeWorkflowOpen, setResumeWorkflowOpen] = useState(false);
  const [interactiveUiMode, setInteractiveUiMode] = useState<InteractiveUiMode>(() => {
    try {
      const saved = window.localStorage.getItem("betterme.chat.interactiveUiMode");
      return saved === "interactive" || saved === "text" ? saved : "auto";
    } catch {
      return "auto";
    }
  });
  const cycleInteractiveUiMode = useCallback(() => {
    setInteractiveUiMode((prev) => {
      const next: InteractiveUiMode = prev === "auto" ? "interactive" : prev === "interactive" ? "text" : "auto";
      try { window.localStorage.setItem("betterme.chat.interactiveUiMode", next); } catch { /* noop */ }
      return next;
    });
  }, []);
  // This component is routed exclusively into AgentSurface("companion"), the
  // Free chat slot. Current experience and Job task have separate surfaces.
  // Keep the standalone companion workflow as before.
  const freeDialogue = Boolean(sidebar);
  const [providerExpanded, setProviderExpanded] = useState(false);
  const [prompt, setPrompt] = useRecoveryField(recovery, "prompt");
  const imageCapability = getModelImageCapability(llmConfig);
  const [chatMessages, setChatMessages] = useRecoveryField(recovery, "messages");
  const autoSpeech = useSessionAutoSpeech(chatMessages, speech, open, speechScope);
  const { draft: chatDraft, pendingAction } = recovery.value;
  const setRecovery = recovery.set;
  const setChatDraft = useCallback((change: SetStateAction<string>, action?: ChatMessage["requestedAction"]) => {
    setRecovery(prev => {
      const draft = typeof change === "function" ? change(prev.draft) : change;
      if (typeof change === "function" && draft === prev.draft) return prev;
      // Editing or replacing a workflow draft releases its original output contract.
      return { ...prev, draft, pendingAction: draft ? action : undefined };
    });
  }, [setRecovery]);
  const confirmHandoff = useConfirmOrFallback();
  const [chatReferences, setChatReferences] = useRecoveryField(recovery, "references");
  const [chatAttachments, setChatAttachments] = useRecoveryField(recovery, "attachments");

  const chatThreadRef = useRef<HTMLDivElement>(null);
  const chatAutoScrollRef = useRef(true);
  const chatComposerRef = useRef<HTMLTextAreaElement>(null);
  const composeBarRef = useRef<HTMLDivElement>(null);
  const chatImageInputRef = useRef<HTMLInputElement>(null);
  const setChatNoticeProxyRef = useRef<Dispatch<SetStateAction<string>>>(() => {});
  const setChatErrorProxyRef = useRef<Dispatch<SetStateAction<string>>>(() => {});
  const setChatNoticeProxy = useCallback<Dispatch<SetStateAction<string>>>(msg => setChatNoticeProxyRef.current(msg), []);
  const setChatErrorProxy = useCallback<Dispatch<SetStateAction<string>>>(msg => setChatErrorProxyRef.current(msg), []);

  const storageAndTasks = useCompanionStorageAndTasks({
    workspaceKey,
    latestMessageId: chatMessages.at(-1)?.id,
    latestHostTaskId: chatMessages.at(-1)?.hostTaskId ?? chatMessages.at(-1)?.meta?.taskId,
    activeThreadId: recovery.value.activeThreadId,
    threads: recovery.value.threads,
    llmConfig,
    open,
    routing,
    taskRuntime,
    setChatMessages,
    setChatDraft,
    setChatNotice: setChatNoticeProxy,
    setChatError: setChatErrorProxy,
    t,
  });

  const activeEffort =
    taskRuntime.runtime.kind === "antigravity" || taskRuntime.runtime.kind === "native"
      ? taskRuntime.runtime.effort
      : taskRuntime.runtime.kind === "model"
        ? taskRuntime.runtime.modelSettings.reasoningEffort
        : undefined;

  const session = useCompanionChatSession({
    resumeDoc,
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
    onCreateThread: options => {
      let draft = "";
      const result = recovery.reconcile((local, saved) => {
        const next = reconcileCompanionNewThread(local, saved, options);
        draft = options.initialDraft ?? next.draft;
        return { ...next, draft };
      });
      return result.ok ? { ok: true, draft } : result;
    },
    onOpenAccountThread: thread => recovery.reconcile((local,saved)=>reconcileOpenAccountThread(local,saved,thread)),
    onApplyThreadPatch: (patch) => {
      recovery.set((prev) => ({
        ...prev,
        ...patch,
      }));
    },
    chatMessages,
    setChatMessages,
    chatDraft,
    pendingAction,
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
    interactiveUiMode,
    t,
    chatThreadRef,
    chatAutoScrollRef,
    chatComposerRef,
  });

  setChatNoticeProxyRef.current = session.setChatNotice;
  setChatErrorProxyRef.current = session.setChatError;

  const { agent, agentSnapshot, agentStorageAlert, storageBannerRef, taskGuidance, setTaskGuidance, taskRecoveryBusy, taskBannerRef } = storageAndTasks;
  const { account, selection, chatLoading, readingChatAttachments, handleSendChat, handleStopChat, handleStartNewChat, handleAddChatImages } = session;
  const retryFollowUp = taskGuidance?.retryFollowUp;
  const sharedResume = useMemo(() => session.shareResumeContext ? {
    resumeSummary: createCompanionResumeSummary(resume),
    resumeEditContext: factBase && resumeView ? createResumeAgentContext(factBase, resumeView, resume ?? undefined) : undefined,
  } : undefined, [session.shareResumeContext, factBase, resumeView, resume]);
  const { reading, clearReading, taskProgress, recoveringReply } = storageAndTasks;
  const readingPreview = useMemo(() => {
    if (!reading || (!chatLoading && !recoveringReply) || !sharedResume) return;
    if (taskProgress && (taskProgress.taskId !== reading.taskId || taskProgress.status !== "running")) return;
    return matchesSharedResume(reading.resume, sharedResume) ? reading.content : undefined;
  }, [reading, sharedResume, taskProgress, chatLoading, recoveringReply]);
  useEffect(() => {
    if (reading && !readingPreview) clearReading();
  }, [reading, readingPreview, clearReading]);
  const grants = { resume: sharedResume, memory: session.shareAgentMemory, projects: session.mountedProjects.length > 0 };
  const latestGrants = useRef(grants);
  latestGrants.current = grants;
  const retrySavedTurn = (id: string, expectedDraft?: string) => storageAndTasks.handleResumeTask(id, () => latestGrants.current,
    expectedDraft === undefined ? undefined : {
    content: expectedDraft, requestedAction: pendingAction, references: chatReferences, attachments: chatAttachments,
  });
  const retryResumeReading = taskGuidance?.code === "local_chat_context_limit" && taskGuidance.actions.includes("resume_task");
  const sendComposer = () => {
    if (chatLoading || taskRecoveryBusy || readingChatAttachments || agentStorageAlert) return;
    if (!taskGuidance?.cardOnly && !session.investigation.selected.length && (taskGuidance?.code === "model_output_incomplete" || taskGuidance?.code === "decision_repair_exhausted"
        || retryResumeReading) && taskGuidance.taskId
        && chatDraft.trim() && !chatAttachments.length && !chatReferences.length) {
      void retrySavedTurn(taskGuidance.taskId, chatDraft);
      return;
    }
    void handleSendChat();
  };

  const companionVoice = useCompanionVoiceInput({
    active: open,
    speech, autoSpeech, busy: chatLoading, scope: speechScope,
    canSend: !chatDraft.trim() && !pendingAction && !chatReferences.length && !chatAttachments.length
      && !session.investigation.selected.length && !taskRecoveryBusy && !recoveringReply && !taskGuidance,
    onSend: (text: string) => handleSendChat(text),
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
  const surfaceVisible = Boolean(sidebar || open);
  const composerBudgetSettings = useMemo(() => {
    if (!surfaceVisible) return undefined;
    const runtime = taskRuntime.runtime;
    if (
      runtime.kind !== "model" ||
      runtime.modelSettings.provider !== "ollama" ||
      chatAttachments.length ||
      chatMessages.some((message) => message.attachments?.length)
    ) {
      return undefined;
    }
    let binding;
    try {
      binding = careerRuntimeBinding(runtime);
      if (!usesLocalChatBudget(binding)) return undefined;
    } catch {
      return undefined;
    }
    const meta = lastAssistantMessage?.meta;
    const priorWindow =
      meta?.source === "agent-host" &&
      meta.provider === "ollama" &&
      meta.model === runtime.modelSettings.model &&
      binding.label === `${meta.providerLabel} · ${meta.model}`
        ? meta.runTrace?.contextBudget?.windowTokens
        : undefined;
    const referenceDate =
      sharedResume?.resumeEditContext?.diagnostics?.referenceDate ?? new Date().toISOString().slice(0, 10);
    const estimator = createComposerBudgetEstimator({
      messages: chatMessages,
      sharedResume,
      referenceDate,
      windowTokens: priorWindow,
    });
    return { estimator, previousWindow: Boolean(priorWindow) };
  }, [
    surfaceVisible,
    taskRuntime.runtime,
    chatAttachments.length,
    chatMessages,
    sharedResume,
    lastAssistantMessage,
  ]);
  const composerContext = useMemo(() => {
    if (!composerBudgetSettings) return undefined;
    const { budget, canPage } = composerBudgetSettings.estimator.estimateDraft(chatDraft, chatReferences);
    return { budget, canPage, previousWindow: composerBudgetSettings.previousWindow };
  }, [composerBudgetSettings, chatDraft, chatReferences]);
  const keepChatAtBottom = useCallback(() => { const thread = chatThreadRef.current; if (chatAutoScrollRef.current && thread) thread.scrollTop = thread.scrollHeight; }, []);
  const handleChatScroll = useCallback(() => {
    const thread = chatThreadRef.current;
    if (thread) chatAutoScrollRef.current = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 36;
    return chatAutoScrollRef.current;
  }, []);

  const canStagePractice = !chatDraft.trim() && !pendingAction && !chatAttachments.length && !chatReferences.length
    && !session.shareAgentMemory && !session.mountedProjects.length && !session.investigation.selected.length
    && !taskRecoveryBusy && !agentStorageAlert && !taskGuidance;
  const canStageEditorDraft = canStagePractice && !session.shareResumeContext;
  const canSendFeedback = open && canStageEditorDraft && !chatLoading && !readingChatAttachments
    && !recoveringReply && !session.followupQueue.entry && interactiveUiMode !== "text";
  const feedbackReply = canSendFeedback ? chatMessages.at(-1)?.id : undefined;
  const repairGeneration = identityGenerationSnapshot();
  const repairSource = useMemo(() => originalRepairDraft(chatMessages), [chatMessages]);
  const repairDraft = open && !chatLoading && !readingChatAttachments && !recoveringReply && !taskRecoveryBusy &&
    !agentStorageAlert && !session.shareAgentMemory && !session.mountedProjects.length && !session.investigation.selected.length &&
    !session.followupQueue.entry && !recovery.value.pending && repairSource &&
    (!taskProgress || taskProgress.taskId === repairSource.taskId) &&
    (!taskGuidance?.taskId || taskGuidance.taskId === repairSource.taskId) &&
    (!recovery.value.activeThreadId?.startsWith("replay:") || recovery.value.activeThreadId.startsWith("replay:" + repairSource.taskId + ":"))
      ? repairSource : undefined;
  const threadHandlersRef = useRef({
    session,
    handleSendChat,
    handleStartNewChat,
    setOpen,
    setChatDraft,
    canStageEditorDraft, canStagePractice, feedbackReply, repairDraft,
    setChatReferences,
    setChatAttachments,
    onNavigateToResume,
    onOpenJobSearch,
  });
  threadHandlersRef.current = {
    session,
    handleSendChat,
    handleStartNewChat,
    setOpen,
    setChatDraft,
    canStageEditorDraft, canStagePractice, feedbackReply, repairDraft,
    setChatReferences,
    setChatAttachments,
    onNavigateToResume,
    onOpenJobSearch,
  };

  const handleSelectWorkflowStageStable = useCallback(
    (stage: AgentWorkflowStageId) =>
      threadHandlersRef.current.session.handleSelectWorkflowStage(stage),
    [],
  );
  const handleDismissIntakeStable = useCallback(
    () => threadHandlersRef.current.session.setProactiveIntake(null),
    [],
  );
  const handleDecideProposalStable = useCallback(
    (key: string, action: NonNullable<ChatMessage["actions"]>[number], approve: boolean) =>
      void threadHandlersRef.current.session.proposalReview.decide(key, action, approve),
    [],
  );
  const handleMarkClarificationSubmittedStable = useCallback(
    (key: string, formattedAnswer: string) =>
      threadHandlersRef.current.session.setSubmittedClarifications((prev) => ({
        ...prev,
        [key]: formattedAnswer,
      })),
    [],
  );
  const handleApproveResumeShareStable = useCallback(
    (key: string, continuePrompt: string) =>
      threadHandlersRef.current.session.handleApproveResumeShareRequest(key, continuePrompt),
    [],
  );
  const handleSendChatStable = useCallback<typeof handleSendChat>(
    (nextPrompt, options) => threadHandlersRef.current.handleSendChat(nextPrompt, options),
    [],
  );
  const handleNavigateToResumeCallback = useCallback(() => {
    threadHandlersRef.current.setOpen(false);
    threadHandlersRef.current.onNavigateToResume?.();
  }, []);
  const handleSelectGuidePromptStable = useCallback((suggestion: string) => {
    threadHandlersRef.current.setChatDraft((cur) => (cur.trim() ? `${cur.trim()}\n\n${suggestion}` : suggestion));
    chatComposerRef.current?.focus();
  }, []);
  const handleSendFeedback = useCallback(async (text: string) => {
    const current = threadHandlersRef.current;
    if (!feedbackReply || feedbackReply !== current.feedbackReply || chatComposerRef.current?.value.trim()
        || !text.includes("\n\n[UI feedback]\n")) return false;
    current.feedbackReply = undefined;
    try { return await current.handleSendChat(text); }
    finally { if (threadHandlersRef.current === current) current.feedbackReply = feedbackReply; }
  }, [feedbackReply]);
  const handleStageEditorDraft=useCallback((text:string)=>{
    const handlers=threadHandlersRef.current;
    // Existing draft, attachment, reference or active Resume sharing must
    // never be silently overwritten or attached to an evaluation request.
    if(!text.trim()||!handlers.canStageEditorDraft||chatComposerRef.current?.value.trim())return false;
    handlers.canStageEditorDraft=false;
    // This explicit click is the only path. Flush the local React edit and
    // acknowledge only the exact resulting visible composer value.
    flushSync(()=>handlers.setChatDraft(current=>current.trim()?current:text));
    const composer=chatComposerRef.current;
    if(!composer||composer.value!==text.replace(/\r\n?/gu,"\n"))return false;
    composer.focus();
    return true;
  },[]);
  // No caller supplies text here. Use the current verified question only,
  // and archive the entire prior composer instead of carrying its contents.
  const stageRepairDraft = useCallback(() => {
    const current = threadHandlersRef.current;
    if (!repairDraft || current.repairDraft !== repairDraft || repairGeneration !== identityGenerationSnapshot() ||
        session.sessionRootScopeKey !== current.session.sessionRootScopeKey) return;
    const synced = storageAndTasks.syncedTaskHistoryRef.current;
    if (synced) {
      const original = originalRepairDraft(synced.messages);
      if (synced.taskId !== repairDraft.taskId || original?.replyId !== repairDraft.replyId ||
          original.userId !== repairDraft.userId || original.text !== repairDraft.text) return;
    }
    current.repairDraft = undefined;
    if (!current.handleStartNewChat(false, false, repairDraft.text)) current.repairDraft = repairDraft;
  }, [repairDraft, repairGeneration, session.sessionRootScopeKey, storageAndTasks.syncedTaskHistoryRef]);
  // Only the trusted practice panel can request this explicit, atomic handoff.
  // Keep the generic model-authored editor guard unchanged.
  const stagePracticeInCleanChat = useCallback((text: string) => {
    const handlers = threadHandlersRef.current;
    if (!text.trim() || !handlers.canStagePractice || !handlers.session.shareResumeContext
        || chatComposerRef.current?.value.trim()) return false;
    return handlers.handleStartNewChat(false, false, text) === true;
  }, []);
  const handleOpenJobSearchCallback = useCallback(() => {
    threadHandlersRef.current.setOpen(false);
    threadHandlersRef.current.onOpenJobSearch?.();
  }, []);
  const handleRemoveReferenceStable = useCallback(
    (index: number) => threadHandlersRef.current.setChatReferences((prev) => prev.filter((_, i) => i !== index)),
    [],
  );
  const handleRemoveAttachmentStable = useCallback(
    (index: number) => threadHandlersRef.current.setChatAttachments((prev) => prev.filter((_, i) => i !== index)),
    [],
  );
  const handleRetrySendStable = useCallback(() => void threadHandlersRef.current.handleSendChat(), []);
  const accountBaseScope=agent?.workspaceKey??workspaceKey;
  const accountDirectory=useAccountConversationDirectory(workspaceKey,accountBaseScope,open);
  const refreshAccountDirectory=accountDirectory.refresh;
  const previousAccountRun=useRef(false);
  useEffect(()=>{
    const running=chatLoading||recoveringReply;
    if(previousAccountRun.current&&!running&&open)void refreshAccountDirectory();
    previousAccountRun.current=running;
  },[chatLoading,recoveringReply,open,refreshAccountDirectory]);
  const [legacyImports,setLegacyImports]=useState<{scope:string;entries:LegacyImportCandidate[]}>({scope:"",entries:[]});
  const [legacyImportBusy,setLegacyImportBusy]=useState(false);
  const [legacyImportNotice,setLegacyImportNotice]=useState<{scope:string;text:string}>();
  const legacyScope=JSON.stringify([workspaceKey,accountBaseScope,identityGenerationSnapshot()]);
  useEffect(()=>{
    if(!open)return;
    let cancelled=false;
    // Only evaluate archived snapshots. Current working drafts and pending turns
    // are never migration candidates; archive explicitly to make them eligible.
    void Promise.all((recovery.value.threads??EMPTY_COMPANION_THREADS).map(prepareLegacyImport)).then(entries=>{
      if(!cancelled)setLegacyImports({scope:legacyScope,entries:entries.filter((entry):entry is LegacyImportCandidate=>Boolean(entry))});
    }).catch(()=>{if(!cancelled)setLegacyImports({scope:legacyScope,entries:[]});});
    return ()=>{cancelled=true;};
  },[open,recovery.value.threads,legacyScope]);
  const eligibleImports=legacyImports.scope===legacyScope?legacyImports.entries:[];
  const accountRows=useMemo(()=>mergeAccountThreadIndex(recovery.value.threads??EMPTY_COMPANION_THREADS,accountDirectory.directory?.threads??[],recovery.value.activeThreadId,chatMessages,legacyImports.scope===legacyScope?legacyImports.entries:[]),
    [recovery.value.threads,recovery.value.activeThreadId,accountDirectory.directory,chatMessages,legacyImports,legacyScope]);
  const accountLocalUnmatched=countUnmatchedLocalThreads(accountRows,accountDirectory.directory?.threads??[],recovery.value.activeThreadId,chatMessages,eligibleImports);
  const accountScope=JSON.stringify([workspaceKey,accountBaseScope,identityGenerationSnapshot()]);
  const [accountPreview,setAccountPreview]=useState<{scope:string;preview:AccountConversationPreview;localId?:string}>();
  const accountRequest=useRef<AbortController|null>(null);
  // A later selection supersedes both a read-only preview and any exact-task
  // GET still in flight. Never let its late result reopen a previous thread.
  const closeAccountPreview = useCallback(() => {
    accountRequest.current?.abort();
    accountRequest.current = null;
    setAccountPreview(undefined);
  }, []);
  const handleStartNewThreadStable = useCallback(() => {
    closeAccountPreview();
    threadHandlersRef.current.handleStartNewChat(true);
  }, [closeAccountPreview]);
  const handleSelectThreadStable = useCallback((threadId: string) => {
    closeAccountPreview();
    const { session } = threadHandlersRef.current;
    if (!session.handleSelectThread(threadId)) {
      session.setChatNotice(t("本机会话暂时无法切换，请重新打开会话列表核对。", "Could not switch local conversations. Reopen the list to check the saved thread."));
    }
  }, [closeAccountPreview, t]);
  const legacyImportRequest=useRef<AbortController|null>(null);
  useEffect(()=>{setLegacyImportBusy(false);return()=>{legacyImportRequest.current?.abort();legacyImportRequest.current=null;};},[accountScope,open]);
  const unsyncedLegacy=eligibleImports.filter(candidate=>!(accountDirectory.directory?.deletedIds.includes(candidate.record.id))&&!accountDirectory.directory?.threads.some(remote=>remote.id===candidate.record.id&&remote.contentHash===candidate.contentHash));
  const legacyImportState=useRef({scope:accountScope,records:unsyncedLegacy,revision:accountDirectory.directory?.revision,canImport:false});
  legacyImportState.current={scope:accountScope,records:unsyncedLegacy,revision:accountDirectory.directory?.revision,canImport:!chatLoading&&!taskRecoveryBusy&&!recoveringReply&&!readingChatAttachments&&!agentStorageAlert&&Boolean(accountDirectory.directory&&!accountDirectory.error&&!accountDirectory.busy)};
  const migrateLegacy=async()=>{
    const current=legacyImportState.current;
    if(!current.canImport||current.revision===undefined||!current.records.length||legacyImportRequest.current)return;
    const lease=captureIdentityLease();const controller=new AbortController();legacyImportRequest.current=controller;
    let completed=0;
    setLegacyImportBusy(true);setLegacyImportNotice(undefined);
    try{
      const confirmed=await confirmHandoff(t(`将 ${current.records.length} 个已完成的本机纯文字旧会话同步到当前 BetterMe Host 账号。仅上传已提交文字，不上传草稿、附件、引用、交互、授权；本机原记录保留。其他设备可只读查看。是否继续？`,`Import ${current.records.length} completed local text-only conversations to this BetterMe Host account? Drafts, attachments, references, interactions and permissions are excluded; local originals remain. Other devices can read the imported history.`),{title:t("同步本机旧记录","Import local conversations"),confirmLabel:t("确认同步","Confirm import")});
      lease.assert();controller.signal.throwIfAborted();
      if(!confirmed)return;
      const latest=legacyImportState.current;
      if(!latest.canImport||latest.scope!==current.scope||latest.revision!==current.revision||latest.records.map(r=>r.contentHash+":"+r.record.id).join("|")!==current.records.map(r=>r.contentHash+":"+r.record.id).join("|"))throw Error(t("本机或账号会话已变化，请重新核对后确认。","Local or account history changed. Review and confirm again."));
      let revision=current.revision;
      for(let i=0;i<current.records.length;i+=20){
        lease.assert();controller.signal.throwIfAborted();
        if(legacyImportState.current.scope!==current.scope||!legacyImportState.current.canImport)throw Error(t("当前会话状态变化，已停止后续批次。","Conversation state changed; remaining imports stopped."));
        const batch=current.records.slice(i,i+20);
        revision=await importAccountConversationBatch({workspaceKey,baseScopeKey:accountBaseScope,expectedRevision:revision,imports:batch.map(item=>item.record),signal:controller.signal});
        completed+=batch.length;
      }
      if(!controller.signal.aborted)setLegacyImportNotice({scope:current.scope,text:t(`已确认同步 ${completed} 个旧会话；本机原记录保留。`,`Confirmed ${completed} imported conversations; local originals retained.`)});
    }catch{
      if(!controller.signal.aborted)setLegacyImportNotice({scope:current.scope,text:t(`已确认 ${completed} 个，其余未核对；本机原记录保留，不自动重发。`,`Confirmed ${completed}; remaining outcome unverified. Local originals kept; no automatic resend.`)});
    }finally{
      if(legacyImportRequest.current===controller){legacyImportRequest.current=null;setLegacyImportBusy(false);if(!controller.signal.aborted)void accountDirectory.refresh();}
    }
  };
  const canSwitchAccountThread = !chatLoading && !taskRecoveryBusy && !recoveringReply && !readingChatAttachments && !agentStorageAlert;
  const accountSelection = useRef({ scope: accountScope, canSwitch: canSwitchAccountThread });
  accountSelection.current = { scope: accountScope, canSwitch: canSwitchAccountThread };
  useEffect(()=>{if(!open)setAccountPreview(undefined);return()=>{accountRequest.current?.abort();accountRequest.current=null;};},[accountScope,open]);
  const handleSelectAccountThread=async(row:AccountThreadRow)=>{
    const entry=row.remote;const directory=accountDirectory.directory;
    if(!entry)return;
    closeAccountPreview();
    if(!directory||accountDirectory.error){setAccountPreview({scope:accountScope,preview:{thread:entry,error:t("账号目录未核对，请重新同步。也可单独打开本机原记录。","Account directory not verified. Refresh or open the local original separately.")},localId:row.local?.id});return;}
    const controller=new AbortController();accountRequest.current=controller;
    const lease=captureIdentityLease();const scope=accountScope;
    const alive=()=>!controller.signal.aborted&&accountSelection.current.scope===scope;
    const setPreview=(preview:AccountConversationPreview)=>{if(alive())setAccountPreview({scope,preview,localId:row.local?.id});};
    setPreview({thread:entry,loading:!entry.restricted});
    try{
      lease.assert();
      if(entry.restricted)return;
      if(entry.source==="host"&&entry.taskId&&entry.status==="awaiting_answer"&&!entry.conflict&&entry.identityVerified===true&&!row.conflict&&accountSelection.current.canSwitch){
        const task=await defaultFreeChatTaskClient.get(entry.taskId,controller.signal);
        lease.assert();
        if(!alive())return;
        if(!accountSelection.current.canSwitch)throw Error(t("原任务正在执行，暂不切换会话。","Current task is running; switching is unavailable."));
        if(!lease.ownerId||!isAccountTaskSafeToRestore(task,entry,workspaceKey,accountBaseScope,lease.ownerId))throw Error(t("账号会话已变化或受保护，请重新核对；未恢复或执行。","Account conversation changed or is protected. Refresh; nothing resumed or dispatched."));
        const snapshot:ChatThreadSnapshot={id:entry.sessionId!,scopeTag:"companion",title:entry.title,updatedAt:task.updatedAt,messages:mapFreeChatTaskMessages(task,true,task.reply?.id),inputMessage:"",pendingReferences:[],pendingAttachments:[]};
        if(!threadHandlersRef.current.session.handleSelectThread(snapshot.id,snapshot))throw Error(t("本机与账号会话未能安全合并；原记录保留。","Local and account threads could not be merged safely. Originals retained."));
        setAccountPreview(undefined);return;
      }
      const projected=await readAccountConversationProjection(directory,entry.id,workspaceKey,accountBaseScope,controller.signal);
      lease.assert();setPreview({thread:projected});
    }catch(error){setPreview({thread:entry,error:error instanceof Error?error.message:t("账号会话无法核对，本机记录保留。","Account thread not verified; local records kept.")});}
    finally{if(accountRequest.current===controller)accountRequest.current=null;}
  };
  const handleDeleteThreadStable = useCallback(
    (threadId: string) => threadHandlersRef.current.session.handleDeleteThread(threadId),
    [],
  );
  const handleCloseCompanion = useCallback(() => setOpen(false), [setOpen]);
  const handleToggleShareMemory = useCallback(
    (value: boolean) => {
      if (!value) threadHandlersRef.current.session.handleStopChat();
      threadHandlersRef.current.session.setShareAgentMemory(value);
    },
    [],
  );
  const handleToggleProviderExpanded = useCallback(() => setProviderExpanded((cur) => !cur), []);
  const handleProbeProvider = useCallback(() => void storageAndTasks.probeProvider(), [storageAndTasks]);
  const handleToggleTools = useCallback(() => setToolsExpanded((cur) => !cur), []);
  const handleToggleRuntimeExpanded = useCallback(() => setRuntimeExpanded((cur) => !cur), []);
  const handleToggleQuickRun = useCallback(() => setQuickRunExpanded((cur) => !cur), []);
  const handleForceRefresh = useCallback(() => void refresh(true), [refresh]);
  const recoveryDownloadRef = useRef(recovery.download);
  recoveryDownloadRef.current = recovery.download;
  const handleRecoveryDownloadStable = useCallback(() => recoveryDownloadRef.current(), []);
  const recoveryHeaderProps = useMemo(
    () => ({ error: recovery.error, restored: recovery.restored, download: handleRecoveryDownloadStable }),
    [recovery.error, recovery.restored, handleRecoveryDownloadStable],
  );

  const stoppedTools = useMemo(
    () =>
      session.stoppedRunTools?.taskId === storageAndTasks.taskProgress?.taskId
        ? session.stoppedRunTools?.tools
        : storageAndTasks.recoveryExecutionState?.taskId === storageAndTasks.taskProgress?.taskId
          ? storageAndTasks.recoveryExecutionState?.toolCalls
          : undefined,
    [session.stoppedRunTools, storageAndTasks.taskProgress?.taskId, storageAndTasks.recoveryExecutionState],
  );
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
              onClose={handleCloseCompanion}
              recovery={recoveryHeaderProps}
              agent={agent}
              agentSnapshot={agentSnapshot}
              routing={routing}
              account={account}
              selection={selection}
              llmConfig={llmConfig}
              chatLoading={chatLoading}
              chatGptClient={chatGptClient}
              shareAgentMemory={session.shareAgentMemory}
              onToggleShareAgentMemory={handleToggleShareMemory}
              providerCheck={storageAndTasks.providerCheck}
              providerMessage={storageAndTasks.providerMessage}
              providerExpanded={providerExpanded}
              onToggleProviderExpanded={handleToggleProviderExpanded}
              onProbeProvider={handleProbeProvider}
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
                  onToggleTools={handleToggleTools}
                  onToggleRuntimeExpanded={handleToggleRuntimeExpanded}
                  onToggleQuickRun={handleToggleQuickRun}
                  onRefresh={handleForceRefresh}
                  onPromptChange={setPrompt}
                  t={t}
                />
              </AgentSurface>

              <section className="agent-companion-chat" data-free-dialogue={freeDialogue ? "true" : undefined} aria-label={t("Agent 对话", "Agent chat")}>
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
                    {freeDialogue && factBase && resumeView && resume && (
                      <button type="button" className="agent-companion-resume-share agent-companion-workflow-toggle"
                        data-testid="agent-companion-workflow-toggle" aria-expanded={resumeWorkflowOpen}
                        onClick={() => setResumeWorkflowOpen(value => !value)}
                        title={t("显示或隐藏简历重构流程", "Show or hide resume workflow")}>
                        <ListChecks size={12} aria-hidden="true" />
                        <span>{t("简历流程", "Resume workflow")}</span>
                      </button>
                    )}
                  </div>
                  <div className="agent-companion-chat-heading-actions">
                    <div className="agent-companion-chat-heading-threads">
                      <ConversationThreadSwitcher
                        threads={recovery.value.threads ?? EMPTY_COMPANION_THREADS}
                        activeThreadId={recovery.value.activeThreadId}
                        currentMessages={chatMessages}
                        disabled={chatLoading || taskRecoveryBusy || recoveringReply || readingChatAttachments}
                        isDark={theme === "dark"}
                        compact
                        popoverAlign={sidebar ? "stretch" : "right"}
                        showNewWhenEmpty={false}
                        newButtonTestId="agent-companion-new-chat"
                        historyButtonTestId="agent-companion-thread-history"
                        onStartNewThread={handleStartNewThreadStable}
                        onSelectThread={handleSelectThreadStable}
                        onDeleteThread={handleDeleteThreadStable}
                        accountRows={accountRows}
                        accountSync={{busy:accountDirectory.busy,error:accountDirectory.error,synced:Boolean(accountDirectory.directory&&!accountDirectory.error),accountTotal:accountDirectory.directory?.total,localUnmatched:accountLocalUnmatched,refresh:()=>void accountDirectory.refresh(),legacyCount:unsyncedLegacy.length,legacyImport:()=>void migrateLegacy(),importing:legacyImportBusy,importNotice:legacyImportNotice?.scope===accountScope?legacyImportNotice.text:undefined}}
                        onSelectAccountThread={row=>void handleSelectAccountThread(row)}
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
                {factBase && resumeView && resume && (!freeDialogue || resumeWorkflowOpen) && (
                  <AgentWorkflowStepper t={t} isDark={theme === "dark"} hasIntake={Boolean(session.proactiveIntake)} intakeSubmitted={Boolean(session.proactiveSubmittedSummary)} pendingFactAudits={session.pendingFactAudits} mountedProjectsCount={session.mountedProjects.length} hasRefactorPlan={Boolean(session.latestRefactorPlanCard)} interviewNotesCount={session.interviewNotesCount} estimatedPages={session.proactiveIntake?.diagnostics.estimatedPages} onSelectStage={handleSelectWorkflowStageStable} />
                )}

                <ChatQuoteSelection key={"quote-" + recovery.value.activeThreadId} threadRef={chatThreadRef}
                  composerRef={chatComposerRef} references={chatReferences} setReferences={setChatReferences} t={t} />
                <AgentCompanionThread
                  key={recovery.value.activeThreadId ?? "legacy-companion"}
                  chatThreadRef={chatThreadRef}
                  onScroll={handleChatScroll}
                  isDark={theme === "dark"}
                  t={t}
                  chatMessages={chatMessages}
                  liveReplyAttachment={session.liveReplyAttachment}
                  chatLoading={chatLoading}
                  chatReferences={chatReferences}
                  chatAttachments={chatAttachments}
                  chatAttachmentError={session.chatAttachmentError}
                  readingChatAttachments={readingChatAttachments}
                  imageCapability={imageCapability}
                  shareResumeContext={session.shareResumeContext}
                  onShareResumeContextChange={session.setShareResumeContext}
                  hasResumeBundle={Boolean(factBase && resumeView && resume)}
                  freeDialogue={freeDialogue}
                  practiceVisible={open}
                  onStagePracticeInCleanChat={session.shareResumeContext ? stagePracticeInCleanChat : undefined}
                  onStageRepairDraft={repairDraft ? stageRepairDraft : undefined}
                  proactiveIntake={session.proactiveIntake}
                  proactiveSubmittedSummary={session.proactiveSubmittedSummary}
                  auditDecisions={session.auditDecisions}
                  mountedProjects={session.mountedProjects}
                  onFactAuditDecision={session.handleFactAuditDecision}
                  onMountedProjectsChange={session.setMountedProjects}
                  onDismissIntake={handleDismissIntakeStable}
                  onIntakeSubmitted={session.setProactiveSubmittedSummary}
                  speech={speech}
                  postRunSummaries={session.postRunSummaries}
                  liveExecutionState={storageAndTasks.recoveringReply ? storageAndTasks.recoveryExecutionState : session.liveExecutionState}
                  liveTaskProgress={storageAndTasks.taskProgress}
                  readingPreview={readingPreview}
                  stoppedTools={stoppedTools}
                  recoveringReply={storageAndTasks.recoveringReply}
                  readReplyTrace={storageAndTasks.readReplyTrace}
                  onRestoreA2ui={taskRecoveryBusy ? undefined : storageAndTasks.handleSyncTaskHistory}
                  liveModelLabel={taskRuntime.label}
                  liveEffort={activeEffort}
                  typingReplyId={session.typingReplyId}
                  onFinishTyping={session.finishReplyTyping}
                  onTypingProgress={keepChatAtBottom}
                  copiedActionId={session.copiedActionId}
                  onCopyAction={session.handleCopyAction}
                  resumeProposalStates={session.proposalReview.states}
                  onDecideProposal={handleDecideProposalStable}
                  submittedClarifications={session.submittedClarifications}
                  onMarkClarificationSubmitted={handleMarkClarificationSubmittedStable}
                  resumeShareRequestStates={session.resumeShareRequestStates}
                  onApproveResumeShareRequest={handleApproveResumeShareStable}
                  onDismissResumeShareRequest={session.handleDismissResumeShareRequest}
                  onSendChat={handleSendChatStable}
                  onOpenStrategyBriefing={session.setActiveBriefing}
                  onOpenRefactorPlan={resumeDoc && onApplyRefactorDocument ? session.setActiveRefactorPlan : undefined}
                  onNavigateToResume={onNavigateToResume ? handleNavigateToResumeCallback : undefined}
                  onSelectGuidePrompt={handleSelectGuidePromptStable}
                  onStageDraft={handleStageEditorDraft}
                  onSendFeedback={feedbackReply ? handleSendFeedback : undefined}
                  onOpenJobSearch={onOpenJobSearch ? handleOpenJobSearchCallback : undefined}
                  onRemoveReference={handleRemoveReferenceStable}
                  onRemoveAttachment={handleRemoveAttachmentStable}
                  onOpenAiConfig={onOpenAiConfig}
                  chatGptClient={chatGptClient}
                  acpClient={acpClient}
                  nativeAccountsClient={nativeAccountsClient}
                  onQuotaSwitched={session.handleQuotaSwitched}
                  onOpenModelPicker={openCompanionModelPicker}
                  onRetrySend={handleRetrySendStable}
                  onStartNewThread={handleStartNewThreadStable}
                  onOpenBudget={openSharedBudget}
                  rootScopeKey={session.sessionRootScopeKey}
                />

                {accountPreview?.scope===accountScope&&<AccountConversationReadOnly preview={accountPreview.preview}
                  onClose={closeAccountPreview}
                  onOpenLocal={accountPreview.localId&&canSwitchAccountThread?()=>handleSelectThreadStable(accountPreview.localId!):undefined} t={t}/>}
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
                  taskRecovery={storageAndTasks.taskRecovery}
                  chatLoading={chatLoading}
                  canRetrySend={!taskGuidance?.cardOnly && Boolean(retryFollowUp || chatDraft.trim() || chatReferences.length > 0 || chatAttachments.length > 0)}
                  canHandoff={Boolean(chatDraft.trim()) && !taskRuntime.error}
                  rootScopeKey={session.sessionRootScopeKey}
                  chatGptClient={chatGptClient}
                  acpClient={acpClient}
                  nativeAccountsClient={nativeAccountsClient}
                  onDismissTaskGuidance={() => {if(taskGuidance?.code!=="task_observation_lost")setTaskGuidance(null);}}
                  onQuotaSwitched={session.handleQuotaSwitched}
                  onOpenModelPicker={openCompanionModelPicker}
                  onRetrySend={() => taskGuidance?.cardOnly ? undefined : retryFollowUp
                    ? void handleSendChat(retryFollowUp.content, { replyRetry: true, interviewBriefing: retryFollowUp.interviewBriefing, requestedAction: retryFollowUp.requestedAction })
                    : void handleSendChat()}
                  onOpenModels={() => { if (sidebar) sidebar.show("settings"); else onOpenAiConfig(); }}
                  onSyncTaskHistory={(id) => void storageAndTasks.handleSyncTaskHistory(id)}
                  onPauseTask={(id) => void storageAndTasks.handlePauseTask(id)}
                  onReattachTask={storageAndTasks.requestReattach}
                  onResumeTask={(id) => void retrySavedTurn(id, retryResumeReading && !retryFollowUp ? chatDraft : undefined)}
                  onHandoffTask={(id) => {
                    void (async () => {
                      const confirmed = await confirmHandoff(
                        t("新模型会收到已完成的历史对话文字和当前草稿。文字可能包含先前提过的个人信息。附件、简历引用与共享授权留在原任务中。", "The new model will receive completed chat text and your current draft. The text may mention personal information. Attachments, resume references and sharing grants stay with the original task."),
                        { title: t("用当前模型继续对话", "Continue with selected model"), confirmLabel: t("确认并发送", "Confirm and send") },
                      );
                      if (confirmed) void handleSendChat(undefined, { handoffTaskId: id });
                    })();
                  }}
                  onStartNewChat={handleStartNewThreadStable}
                  onOpenBudget={openSharedBudget}
                  onOpenAiConfig={onOpenAiConfig}
                  t={t}
                />

                <ContextLengthHintBar
                  messagesCount={chatMessages.length}
                  threadKey={recovery.value.activeThreadId ?? "legacy-companion"}
                  disabled={chatLoading || taskRecoveryBusy}
                  isDark={theme === "dark"}
                  onStartNewThread={handleStartNewThreadStable}
                  t={t}
                />

                <div className="agent-companion-chat-compose">
                  {(chatLoading||recoveringReply)&&<AgentRunDraftNotice stage={taskProgress?.chatStage}
                    {...observedExecutionSignals(recoveringReply?storageAndTasks.recoveryExecutionState:session.liveExecutionState)}
                    recovering={recoveringReply} canSave={session.followupQueue.canQueue} t={t}/>}
                  <AgentFollowupQueueCard queue={session.followupQueue} t={t}/>
                  {chatReferences.some(reference => reference.type === "assistant_text") && (
                    <ChatAnnotations key={recovery.value.activeThreadId} references={chatReferences} setReferences={setChatReferences} t={t} />
                  )}
                  <ChatInvestigationControl picker={session.investigation} t={t} disabled={chatLoading || taskRecoveryBusy || readingChatAttachments || Boolean(agentStorageAlert)} />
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
                      if (!files.length || chatLoading || taskRecoveryBusy || readingChatAttachments) return;
                      event.preventDefault();
                      void handleAddChatImages(files);
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                      if (event.key === "Enter" && !event.shiftKey && !chatLoading && !taskRecoveryBusy && !recoveringReply) {
                        event.preventDefault();
                        sendComposer();
                      }
                    }}
                    placeholder={
                      (chatLoading||recoveringReply||taskRecoveryBusy)
                        ? t("可继续输入下一轮草稿…（Enter 换行）","Draft the next message… (Enter for a new line)")
                        : freeDialogue
                        ? t("自然输入任何问题，或粘贴文章 / 代码 / 场景…（Enter 发送）", "Ask anything naturally, or paste text, code, or a scenario… (Enter to send)")
                        : sidebar
                        ? t("向 Agent 提问…（Enter 发送）", "Ask Agent… (Enter to send)")
                        : t("向 Agent 提问…（Enter 发送，Shift+Enter 换行）", "Ask the Agent… (Enter to send, Shift+Enter for new line)")
                    }
                  />
                  {chatLoading&&!session.followupQueue.entry&&<SaveFollowupButton queue={session.followupQueue} t={t}/>}
                  <div className="agent-companion-chat-compose-bar" ref={composeBarRef}>
                    <button type="button" className="agent-companion-chat-attach" aria-label={t("添加图片", "Add image")} title={t("添加原始 PNG、JPEG 或 WebP（最多 3 张，单张不超过 2 MB，不压缩）", "Add original PNG, JPEG or WebP (up to 3, at most 2 MB each, no compression)")} onClick={openChatImagePicker} disabled={chatLoading || readingChatAttachments || chatAttachments.length >= MAX_CHAT_IMAGES}>
                      {readingChatAttachments ? <Loader2 size={14} className="is-spinning" /> : <ImagePlus size={14} />}
                    </button>
                    <AgentVoiceTriggerButton voice={companionVoice} disabled={chatLoading || readingChatAttachments || Boolean(agentStorageAlert)} t={t} />
                    <ChatGptComposerMenu llmConfig={llmConfig} disabled={chatLoading} compact client={chatGptClient} acpClient={acpClient} nativeAccountsClient={nativeAccountsClient} onOpenAiConfig={onOpenAiConfig} />
                    <button
                      type="button"
                      className={`agent-companion-ui-mode${interactiveUiMode !== "text" ? " is-active" : ""}`}
                      data-testid="agent-companion-ui-mode"
                      data-ui-mode={interactiveUiMode}
                      disabled={chatLoading}
                      onClick={cycleInteractiveUiMode}
                      title={t("切换交互界面模式：自动（推荐）/ 优先交互 / 仅纯文本", "Toggle interactive UI mode: Auto (recommended) / Prefer interactive / Text only")}
                    >
                      <Sparkles size={12} aria-hidden="true" />
                      <span>
                        {interactiveUiMode === "auto"
                          ? t("交互：自动", "UI: Auto")
                          : interactiveUiMode === "interactive"
                            ? t("交互：优先", "UI: Prefer")
                            : t("交互：纯文本", "UI: Text")}
                      </span>
                    </button>
                    <MemoryNebulaLauncher placement="context" label={t("记忆星云", "Memory")} />
                    {composerContext && <CompanionComposerContext
                      key={recovery.value.activeThreadId ?? "legacy-companion"}
                      {...composerContext}
                      hidden={!chatDraft.trim() && !chatReferences.length}
                      taskId={storageAndTasks.taskProgress?.taskId ?? chatMessages.at(-1)?.meta?.taskId}
                      t={t}
                    />}
                    {chatLoading || (recoveringReply && taskProgress?.status === "running") ? (
                      <button type="button" className="agent-companion-chat-send agent-companion-stop-chat" aria-label={t("停止生成并编辑问题", "Stop generating and edit question")} title={t("停止当前任务", "Stop current task")} onClick={chatLoading ? handleStopChat : () => {if(taskProgress?.taskId) void storageAndTasks.handlePauseTask(taskProgress.taskId);}}><Square size={13} /></button>
                    ) : (
                      <button type="button" className="agent-companion-chat-send" aria-label={t("发送消息", "Send message")} title={agentStorageAlert ? t("请先处理上方本地记录冲突后再发送", "Resolve the local record conflict above before sending") : undefined} onClick={sendComposer} disabled={Boolean(agentStorageAlert) || taskGuidance?.code === "task_observation_lost" || taskRecoveryBusy || readingChatAttachments || (chatAttachments.length > 0 && imageCapability === "unsupported") || (!chatDraft.trim() && chatReferences.length === 0 && chatAttachments.length === 0)}><Send size={13} /></button>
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
        key={recovery.value.activeThreadId ?? "legacy-companion"}
        activeRefactorPlan={session.activeRefactorPlan}
        activeBriefing={session.activeBriefing}
        resumeDoc={resumeDoc}
        mountedProjects={session.mountedProjects}
        onApplyRefactorDocument={onApplyRefactorDocument}
        isDark={theme === "dark"}
        t={t}
        copiedId={session.copiedActionId}
        onCopy={session.handleCopyAction}
        onCloseRefactor={() => session.setActiveRefactorPlan(null)}
        onCloseBriefing={() => session.setActiveBriefing(null)}
        onOpenJobSearch={onOpenJobSearch}
        onNavigateToResume={onNavigateToResume}
        onSendFollowUp={handleSendChat}
        chatBusy={chatLoading}
      />
    </div>
  );
}
