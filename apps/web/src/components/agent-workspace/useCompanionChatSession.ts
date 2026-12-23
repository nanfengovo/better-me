import type { BetterMeDocument } from "@better-me/storage";
import { bindRefactorDraft } from "../../lib/refactor-plan-source";
import { useLiveExecutionState } from "./useLiveExecutionState";
import { useChatInvestigation } from "./useChatInvestigation";
import { investigationForMessage } from "../../services/chat-investigation";
import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { FactBase, LlmConfig, ProjectedResume, ResumeView } from "@better-me/core";
import { canContinueStoppedFreeChat, freeChatAgUiProjection, type AgentExecutionSummary, type AgentMessageReasoningEffort, type AgentToolCallRecord, type FreeChatTask, type HarvestedProjectEvidence } from "@better-me/agent-contracts";
import { readChatImage, chatImageErrorMessage, MAX_CHAT_IMAGES, type ChatImageAttachment } from "../../lib/chat-images";
import { createCompanionResumeSummary, createResumeAgentContext, type ResumeProposalWrite } from "../../lib/resume-agent-context";
import { sendAgentChat, pauseAgentChatTask, chatMessagesForRequest, continuedAction, hasInterviewBriefing, referenceOnlyPrompt, strategyBriefingData, type ChatMessage, type ChatReference } from "../../services/agent-client";
import { modelImageCapabilityDescription, type ModelImageCapability } from "../../lib/model-image-capability";
import {
  createInitialExecutionState,
  getMessageExecutionSummary,
  hasMeaningfulExecutionTrace,
  summarizeExecutionState,
} from "../agent-visualizer/execution-state";
import { useProposalReview } from "./ProposalReviewPrimitive";
import type { useCompanionStorageAndTasks } from "./useCompanionStorageAndTasks";
import { useCompanionIntakeWorkflow } from "./useCompanionIntakeWorkflow";
import { AgentStorageConflict } from "../../lib/betterme-agent/storage";
import { buildCompanionTaskGuidance, extractTaskClientError } from "../../lib/agent-guidance";
import { notifyAntigravityStateChanged } from "../../services/acp-client";
import type { useAgentTaskRuntime } from "../../lib/agent-task-runtime";
import { agentBaseLabel, type useAgentRouting } from "../../lib/agent-routing";
import { executePhoneJobSearch, routeJobSearch } from "../../lib/phone-job-search";
import { legacyAgentCardKind } from "../../lib/legacy-agent-card";
import { isResumeSkillRadarRequest } from "../../lib/resume-skill-radar";
import {
  archiveAndStartNewThread,
  isReplayThread,
  replayThreadId,
  removeArchivedThread,
  resolveSessionRootScopeKey,
  resolveSessionWorkspaceKey,
  selectArchivedThread,
  type ChatThreadSnapshot,
} from "../../lib/advisor-recovery";
import { announceActiveSessionScope } from "../../services/agent-task-scope";
import type { ImportedIntakeSignal } from "../AgentCompanion";
import { mapFreeChatTaskMessages, mergeFreeChatTaskMessages } from "./companion-helpers";
import { chatHandoffKey, currentA2uiReply } from "../../services/free-chat-task-client";
import { receiveReplayConversation } from "../../services/agent-task-replay";

type TranslateFn = (zh: string, en: string) => string;

export interface UseCompanionChatSessionArgs {
  resumeDoc?: BetterMeDocument | null;
  workspaceKey: string;
  llmConfig: LlmConfig;
  resume?: ProjectedResume | null;
  factBase?: FactBase | null;
  resumeView?: ResumeView | null;
  onUpdateFactBase?: (factBase: FactBase) => void;
  onApplyResumeProposal?: (proposal: ResumeProposalWrite) => Promise<{ ok: boolean; message?: string }>;
  onOpenJobSearch?: (message?: string) => void;
  onNavigateToResume?: () => void;
  onJumpToAnchor?: (anchor: string) => void;
  importedIntake?: ImportedIntakeSignal | null;
  onImportedIntakeConsumed?: () => void;
  sendChat: typeof sendAgentChat;
  setOpen: (next: boolean) => void;
  setToolsExpanded: (next: boolean) => void;
  initialPending: boolean;
  saveRecoveryField: (field: "pending", value: boolean) => void;
  activeThreadId?: string;
  threads?: ChatThreadSnapshot[];
  onApplyThreadPatch?: (patch: {
    activeThreadId?: string;
    messages?: ChatMessage[];
    draft?: string;
    pendingAction?: ChatMessage["requestedAction"];
    references?: ChatReference[];
    attachments?: ChatImageAttachment[];
    threads?: ChatThreadSnapshot[];
    pending?: boolean;
  }) => void;
  chatMessages: ChatMessage[];
  setChatMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  chatDraft: string;
  pendingAction?: ChatMessage["requestedAction"];
  setChatDraft: (change: SetStateAction<string>, action?: ChatMessage["requestedAction"]) => void;
  chatReferences: ChatReference[];
  setChatReferences: Dispatch<SetStateAction<ChatReference[]>>;
  chatAttachments: ChatImageAttachment[];
  setChatAttachments: Dispatch<SetStateAction<ChatImageAttachment[]>>;
  routing: ReturnType<typeof useAgentRouting>;
  taskRuntime: ReturnType<typeof useAgentTaskRuntime>;
  storageAndTasks: ReturnType<typeof useCompanionStorageAndTasks>;
  imageCapability: ModelImageCapability;
  activeEffort?: AgentMessageReasoningEffort;
  t: TranslateFn;
  chatThreadRef: RefObject<HTMLDivElement | null>;
  chatAutoScrollRef: RefObject<boolean>;
  chatComposerRef: RefObject<HTMLTextAreaElement | null>;
}

export function useCompanionChatSession({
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
  initialPending,
  saveRecoveryField,
  activeThreadId,
  threads = [],
  onApplyThreadPatch,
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
  t,
  chatThreadRef,
  chatAutoScrollRef,
  chatComposerRef,
}: UseCompanionChatSessionArgs) {
  const { agent, agentSnapshot, agentStorageAlert, storageBannerRef, setTaskGuidance, taskBannerRef, syncedTaskHistoryRef } = storageAndTasks;
  const { clearTaskProgress, onTaskProgress, onReadingTask, clearReading } = storageAndTasks;
  const selection = agentSnapshot?.data.selection;
  const account = !routing?.enabled && selection?.kind === "chatgpt";
  const accountReady = agentSnapshot?.chatGptReady ?? false;

  const [shareAgentMemory, setShareAgentMemory] = useState(false);
  const [shareResumeContext, setShareResumeContext] = useState(false);
  const [chatAttachmentError, setChatAttachmentError] = useState("");
  const [readingChatAttachments, setReadingChatAttachments] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const { liveExecutionState, liveExecutionRef, setLiveExecutionState, appendExecutionEvent } = useLiveExecutionState();
  const [postRunSummaries, setPostRunSummaries] = useState<Record<string, AgentExecutionSummary>>({});
  const [stoppedRunTools, setStoppedRunTools] = useState<{ taskId: string; tools: AgentToolCallRecord[] }>();
  const [chatNotice, setChatNotice] = useState(
    initialPending ? "上次请求已中断，问题和已完成的对话已保留；请核对后手动重试，未自动重发。" : "",
  );
  const [typingReplyId, setTypingReplyId] = useState<string | null>(null);
  const [chatError, setChatError] = useState("");
  const [chatGptSendBlocked, setChatGptSendBlocked] = useState(false);
  useEffect(() => {
    if (!account || accountReady) setChatGptSendBlocked(false);
  }, [account, accountReady]);
  const [copiedActionId, setCopiedActionId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [submittedClarifications, setSubmittedClarifications] = useState<Record<string, string>>({});
  const [resumeShareRequestStates, setResumeShareRequestStates] = useState<Record<string, "approved" | "dismissed">>({});

  const agentTask = useRef<string | undefined>(undefined);
  const chatAbortRef = useRef<AbortController | null>(null);
  const kernelChatId = useRef<string | undefined>(undefined);
  const pendingChatRef = useRef<ChatMessage | null>(null);
  const sendRefactorProxyRef = useRef<(prompt: string, action: ChatMessage["requestedAction"]) => void>(() => {});

  const baseRootScopeKey = agent?.workspaceKey ?? workspaceKey;
  const sessionRootScopeKey = resolveSessionRootScopeKey(baseRootScopeKey, activeThreadId);
  const sessionWorkspaceKey = resolveSessionWorkspaceKey(`companion:${workspaceKey}`, activeThreadId);
  const investigation = useChatInvestigation(sessionWorkspaceKey, sessionRootScopeKey, chatMessages.at(-1)?.id, taskRuntime);

  useEffect(() => {
    if (chatMessages.length > 0 || activeThreadId) {
      announceActiveSessionScope(baseRootScopeKey, sessionRootScopeKey);
    }
  }, [baseRootScopeKey, sessionRootScopeKey, chatMessages.length, activeThreadId]);

  const workflow = useCompanionIntakeWorkflow({
    resume,
    factBase,
    resumeView,
    onUpdateFactBase,
    onNavigateToResume,
    onJumpToAnchor,
    importedIntake,
    onImportedIntakeConsumed,
    chatMessages,
    shareResumeContext,
    setChatDraft,
    setChatNotice,
    setOpen,
    setToolsExpanded,
    chatThreadRef,
    chatComposerRef,
    onSendRefactorPrompt: (prompt, action) => sendRefactorProxyRef.current(prompt, action),
    t,
  });

  useEffect(() => {
    setShareAgentMemory(false);
  }, [llmConfig.provider, llmConfig.baseUrl, llmConfig.model, llmConfig.apiKey, selection?.kind, selection?.providerId, selection?.profileId, selection?.model, routing?.policy?.revision]);

  useEffect(
    () => () => {
      chatAbortRef.current?.abort();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const handleCopyAction = useCallback((text: string, id: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedActionId(id);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedActionId((cur) => (cur === id ? null : cur));
    }, 2000);
  }, []);

  const proposalReview = useProposalReview<NonNullable<ChatMessage["actions"]>[number]>({
    verify: (action) => {
      if (!onApplyResumeProposal || !action.targetRef || !action.originalText || !action.proposedText) {
        return t("当前环境未绑定可写回简历文档。", "Resume document binding unavailable.");
      }
      if (!action.sourceVerified) {
        return t("缺少已核验的原文目标，无法批准写回。", "Source field is not verified; writeback blocked.");
      }
      return null;
    },
    onApply: async (action) =>
      onApplyResumeProposal!({
        targetRef: action.targetRef!,
        originalText: action.originalText!,
        proposedText: action.proposedText!,
        ...(action.claimOwnership ? { ownership: action.claimOwnership } : {}),
        ...(action.companionInterviewNote ? { companionInterviewNote: action.companionInterviewNote } : {}),
      }),
    rejectedMessage: t("已忽略此条改写建议。", "Proposal dismissed."),
    approvedMessage: (action) =>
      action.companionInterviewNote
        ? t("✓ 已写回简历并同步保存私有面试防守口径", "✓ Applied & saved private defense script")
        : t("✓ 已批准并写回简历", "✓ Approved & written to resume"),
    conflictMessage: t("原文已变动或发生冲突，请重新生成提案。", "Source text changed; regenerate proposal."),
    errorMessage: t("简历修改未能保存，请稍后重试。", "Could not save the resume edit."),
  });

  const handleSendChat = useCallback(
    async (
      customPrompt?: string,
      options?: { a2ui?: ChatMessage["a2ui"]; authorizeResumeShare?: boolean; harvestedProjectsOverride?: HarvestedProjectEvidence[]; clarificationReply?: boolean; clarificationReplyTo?: string; replyRetry?: boolean; interviewBriefing?: ChatMessage["interviewBriefing"]; handoffTaskId?: string; requestedAction?: ChatMessage["requestedAction"] },
    ): Promise<boolean> => {
      const a2ui = options?.a2ui;
      if (a2ui) {
        if (!currentA2uiReply(chatMessages.at(-1), options)) {
          setChatNotice(t("请在当前任务的最新回复中确认交互结果。", "Confirm the result on the latest reply of the current task."));
          return false;
        }
        customPrompt = "A2UI";
      }
      const handoff = options?.handoffTaskId;
      const interviewBriefing = options?.interviewBriefing;
      const requestedAction = handoff ? undefined : customPrompt ? options?.requestedAction : pendingAction;
      const isolatedFollowUp = Boolean(a2ui || interviewBriefing || options?.replyRetry || options?.requestedAction);
      const consumesDraft = !customPrompt || Boolean(requestedAction && pendingAction === requestedAction && customPrompt === chatDraft);
      if (handoff && chatReferences.length) {
        setChatNotice(t("换模型交接仅支持纯文字。请先移除引用，或在当前对话中发送。", "Model handoff supports text only. Remove the quotes or send them in this chat."));
        return false;
      }
      const references = customPrompt ? [] : chatReferences;
      const attachments = customPrompt || handoff ? [] : chatAttachments;
      const typedText = customPrompt ?? chatDraft;
      const textToSend = typedText.trim()
        ? typedText
        : referenceOnlyPrompt(references, t);
      if ((!textToSend && references.length === 0 && attachments.length === 0) || chatLoading || chatAbortRef.current || readingChatAttachments) {
        return false;
      }

      const answersOnly = options?.authorizeResumeShare === false;
      const effectiveShareResume = !handoff && (options?.authorizeResumeShare ?? shareResumeContext);
      if (options?.authorizeResumeShare && !shareResumeContext) {
        setShareResumeContext(true);
      }
      if (!a2ui && !handoff && !options?.clarificationReply && !effectiveShareResume && !references.length && !attachments.length
          && (requestedAction === "visual_artifact" || isResumeSkillRadarRequest(textToSend))) {
        setChatError("");
        setTaskGuidance(null);
        setChatNotice(resume
          ? t("授权当前简历后，可以发送这条技能图请求。", "Share the current résumé to send this skills chart request.")
          : t("请先打开一份简历，再生成技能图。", "Open a résumé before generating its skills chart."));
        if (customPrompt && !isolatedFollowUp) setChatDraft((current) => current || textToSend);
        return false;
      }
      const includeFolders = !answersOnly && customPrompt === undefined && !handoff && investigation.selected.length > 0;
      if (includeFolders && requestedAction) {
        setChatNotice(t("目录调查需单独发送。请移除目录，或编辑草稿改为普通提问。", "Send folder investigation separately. Remove folders or edit the draft into a regular question."));
        return false;
      }
      if (includeFolders && attachments.length) {
        setChatNotice(t("目录调查暂时只支持文字。请将图片和项目目录分开发送。", "Send images separately. Folder investigation currently supports text only."));
        return false;
      }
      const search = !answersOnly && !includeFolders && !handoff && !requestedAction && !isolatedFollowUp && !options?.clarificationReply && !references.length && !attachments.length
        ? routeJobSearch(textToSend, !customPrompt, chatMessages) : undefined;
      if (search === "website" && onOpenJobSearch) {
        onOpenJobSearch(textToSend);
        if (!customPrompt) setChatDraft("");
        setOpen(false);
        return true;
      }
      if (agent && agentSnapshot && !agentSnapshot.ready) {
        setChatNotice(t("正在读取本地 Agent 记录，请稍候再发送。", "Loading local Agent records; please try again in a moment."));
        return false;
      }
      if (agent && agentStorageAlert) {
        setChatError("");
        if (customPrompt && !isolatedFollowUp) setChatDraft((current) => current || textToSend);
        storageBannerRef.current?.focus();
        return false;
      }
      const phone = search && search !== "website" ? search : undefined;
      const userMessage: ChatMessage = {
        id: handoff
          ? "handoff-" + await chatHandoffKey(handoff, taskRuntime.runtime, taskRuntime.preferredRuntimeId, textToSend)
          : phone ? `phone-chat-${crypto.randomUUID()}` : `companion-user-${Date.now()}`,
        role: "user",
        content: textToSend,
        ...(a2ui ? { submittedA2ui: true } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(references.length ? { references } : {}),
        ...(interviewBriefing ? { interviewBriefing } : {}),
        ...(requestedAction ? { requestedAction } : {}),
        createdAt: new Date().toISOString(),
      };
      if (chatAbortRef.current) return false;
      if (!phone && account && taskRuntime.error) {
        setChatError("");
        setChatGptSendBlocked(true);
        return false;
      }
      if (!phone && routing?.blocked) { setChatError("本账号底座状态尚未确认；请刷新模型与工具。未使用旧 API 配置补发。"); return false; }
      if (routing?.enabled && attachments.length) { setChatAttachmentError("当前原生底座适配仅支持文本；请移除图片后发送，不会悄悄丢弃图片或改用付费 API。"); return false; }
      if (account && attachments.length) { setChatAttachmentError("当前账号通道仅接入文本对话，请移除图片后发送；不会回退到其他 API。"); return false; }
      if (attachments.length && imageCapability === "unsupported") {
        setChatAttachmentError(modelImageCapabilityDescription(imageCapability, t));
        return false;
      }
      const history = answersOnly || (activeThreadId && !chatMessages.length)
        ? []
        : syncedTaskHistoryRef.current
          ? syncedTaskHistoryRef.current.messages
          : agent && !isReplayThread(activeThreadId)
            ? agent
                .reusableCompanionHistory(shareAgentMemory, effectiveShareResume, new Set(chatMessages.map(message => message.id)))
                .map((msg) => chatMessages.find((item) => item.id === msg.id) ?? { id: msg.id, role: msg.role === "user" ? ("user" as const) : ("assistant" as const), content: msg.text })
            : chatMessages;
      if (references.some(ref => ref.type === "assistant_text" && !history.some(msg => msg.role === "assistant" && !msg.meta?.localInvestigation && msg.id === ref.messageId))) {
        setChatNotice(t("当前可用对话中找不到引用来源。请移除引用或返回原会话。", "The quoted message is unavailable. Remove the quote or return to its conversation."));
        return false;
      }
      if (interviewBriefing && !hasInterviewBriefing(history, interviewBriefing)) {
        setChatNotice(t("当前对话中找不到所选方案，请重新打开原策略画布。", "The selected plan is unavailable. Reopen its original strategy canvas."));
        return false;
      }
      if (a2ui && (history.at(-1)?.id !== a2ui.replyId || history.at(-1)?.meta?.taskId !== chatMessages.at(-1)?.meta?.taskId)) {
        setChatNotice(t("对话记录已变化，请先同步原任务。", "The conversation changed. Sync the original task first."));
        return false;
      }
      // Keep sensitive fields out of the companion ledger, recovery and visible chat history.
      const outgoing = a2ui ? { ...userMessage, a2ui } : userMessage;
      if (chatMessages.some(item => item.meta?.localInvestigation) && (!investigation.binding || investigation.isExternalModel || handoff)) {
        setChatNotice(t("本对话含受保护的目录调查回复。继续使用云端模型或切换模型，请新建空白对话并按需重新授权。", "Start a fresh chat before continuing with a cloud model or switching models. Protected folder findings require fresh authorization."));
        return false;
      }
      const turnSources = includeFolders
        ? investigationForMessage(userMessage.id, investigation.selected, investigation.allowComputation, investigation.allowExternalModel)
        : undefined;
      investigation.clear();
      const requestMessages = chatMessagesForRequest([...history, outgoing]);
      const controller = new AbortController();
      chatAbortRef.current = controller;
      kernelChatId.current = undefined;
      pendingChatRef.current = outgoing;
      saveRecoveryField("pending", true);
      chatAutoScrollRef.current = true;
      setChatMessages([...chatMessages, userMessage]);
      if (consumesDraft) setChatDraft("");
      if (!customPrompt) {
        if (!handoff) setChatReferences([]);
        setChatAttachmentError("");
      }
      const initialExecState = createInitialExecutionState({
        phase: "thinking",
        startedAtMs: Date.now(),
        model: taskRuntime.label,
        ...(taskRuntime.runtime.kind === "model" && taskRuntime.runtime.modelSettings.provider === "ollama" ? { providerLabel: "Ollama" } : {}),
        ...(activeEffort ? { effort: activeEffort } : {}),
      });

      setLiveExecutionState(phone ? null : initialExecState);
      clearTaskProgress();
      setStoppedRunTools(undefined);
      setChatError("");
      setTaskGuidance(null);
      setChatNotice("");
      setChatLoading(true);

      try {
        if (phone) {
          const reply = await executePhoneJobSearch(phone, userMessage, chatMessages, controller.signal, t);
          if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
          setChatMessages(current => [...current, reply]);
          pendingChatRef.current = null;
          saveRecoveryField("pending", false);
          return true;
        }
        let confirmedTask: FreeChatTask | undefined;
        let continuedStoppedTurn = false;
        const taskId = crypto.randomUUID();
        agentTask.current = taskId;
        const messageIds: { input: string; reply?: string } = { input: userMessage.id };
        const produce = async (signal: AbortSignal, sharedText = ""): Promise<ChatMessage> => {
          taskRuntime.assertSelected();
          // Inventory summaries are shared only through the explicit intake submission.
          const effectiveProjects = effectiveShareResume ? options?.harvestedProjectsOverride ?? [] : [];
          const resumeEditContext =
            effectiveShareResume && factBase && resumeView
              ? createResumeAgentContext(factBase, resumeView, resume ?? undefined, undefined, effectiveProjects)
              : undefined;
          const reply = await sendChat({
            messages: requestMessages,
            llmConfig,
            signal,
            allowContextUpdate: !a2ui,
            workspaceKey: sessionWorkspaceKey,
            rootScopeKey: sessionRootScopeKey,
            runtime: taskRuntime.runtime,
            preferredRuntimeId: taskRuntime.preferredRuntimeId,
            handoffTaskId: handoff,
            clarificationReplyTo: options?.clarificationReplyTo,
            onTask: (task) => {
              if (signal.aborted || chatAbortRef.current !== controller || (kernelChatId.current && kernelChatId.current !== task.id)) return;
              kernelChatId.current = task.id;
              confirmedTask = task;
              continuedStoppedTurn ||= canContinueStoppedFreeChat(task);
              if (effectiveShareResume) onReadingTask(task, userMessage.id);
            },
            onAgUiState: state => {
              if (!signal.aborted && chatAbortRef.current === controller) onTaskProgress(state);
            },
            onExecutionEvent: (execEvent) => {
              if (signal.aborted || chatAbortRef.current !== controller) return;
              appendExecutionEvent(execEvent);
            },
            context:
              sharedText || effectiveShareResume || effectiveProjects.length > 0 || turnSources
                ? {
                    ...(turnSources ? { investigation: turnSources } : {}),
                    ...(sharedText ? { sharedMemory: sharedText } : {}),
                    ...(effectiveShareResume ? { resumeSummary: createCompanionResumeSummary(resume) } : {}),
                    ...(resumeEditContext ? { resumeEditContext } : {}),
                    ...(effectiveProjects.length > 0 ? { harvestedProjects: effectiveProjects } : {}),
                  }
                : undefined,
          });
          signal.throwIfAborted();
          taskRuntime.assertSelected();
          return resumeEditContext && resumeDoc && resumeDoc.activeResumeId === resumeView?.id
            ? bindRefactorDraft(reply, resumeDoc) : reply;
        };
        const reply = agent
          ? await agent.run(
              {
                id: taskId,
                origin: "companion",
                label: "Agent 伴侣对话",
                input: [textToSend, ...references.flatMap(ref => [
                  "引用：" + ref.text, ref.type === "assistant_text" ? ref.comment : undefined,
                ])].filter(Boolean).join("\n"),
                destination: routing?.enabled
                  ? agentBaseLabel(routing.policy)
                  : selection?.kind === "antigravity" || selection?.kind === "native"
                    ? taskRuntime.label
                    : account
                      ? `ChatGPT · ${selection?.model}`
                      : `${llmConfig.provider} · ${llmConfig.model}`,
                shareMemories: !answersOnly && !handoff && shareAgentMemory,
                resumeShared: effectiveShareResume,
                messageIds,
              },
              async (signal, shared) => {
                const result = await produce(AbortSignal.any([signal, controller.signal]), answersOnly ? "" : shared.text);
                messageIds.reply = result.id;
                return result;
              },
              (value) => value.meta?.localInvestigation ? t("本机调查回复仅在原会话可见", "Local findings are available only in the original chat") : value.content,
            )
          : await produce(controller.signal);
        if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
        const accumulatedExec = liveExecutionRef.current;
        if (accumulatedExec && hasMeaningfulExecutionTrace(accumulatedExec) && !getMessageExecutionSummary(reply.meta)) {
          setPostRunSummaries((prev) => ({ ...prev, [reply.id]: summarizeExecutionState(accumulatedExec) }));
        }
        syncedTaskHistoryRef.current = confirmedTask && (handoff || continuedStoppedTurn || syncedTaskHistoryRef.current || confirmedTask.handoffHistoryCount !== undefined)
          ? { taskId: confirmedTask.id, messages: mapFreeChatTaskMessages(confirmedTask, true, confirmedTask.reply?.id) }
          : null;
        setTaskGuidance(null);
        const transferredTask = handoff || continuedStoppedTurn ? confirmedTask : undefined;
        setChatMessages((current) => transferredTask
          ? mergeFreeChatTaskMessages(transferredTask, [...current, reply])
          : [...current, reply]);
        if (handoff) {
          setShareResumeContext(false);
          setShareAgentMemory(false);
          workflow.setMountedProjects([]);
        } else if (!customPrompt) setChatAttachments([]);
        const alreadyStreamed = Boolean(accumulatedExec && (accumulatedExec.hasStartedOutput || accumulatedExec.textLength > 0));
        setTypingReplyId(alreadyStreamed || legacyAgentCardKind(reply) ? null : reply.id);
        const briefing = reply.actions?.map((action, index) => strategyBriefingData(action, reply.id, index)).find(Boolean);
        if (briefing) workflow.setActiveBriefing(briefing);
        pendingChatRef.current = null;
        saveRecoveryField("pending", false);
        return true;
      } catch (error) {
        if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
        if (extractTaskClientError(error)?.code === "antigravity_auth_required") {
          notifyAntigravityStateChanged();
        }
        if (a2ui) {
          // Never turn a failed form submission into a plain text retry, handoff or draft.
          setChatMessages(current => current.filter(item => item.id !== userMessage.id));
          setChatError(error instanceof Error ? error.message : t("交互结果尚未确认，请核对原任务。", "Check the original task to verify the result."));
          pendingChatRef.current = null;
          saveRecoveryField("pending", false);
          return false;
        }
        const latestSnapshot = agent?.getSnapshot();
        const isStorageFailure = Boolean(latestSnapshot?.storageIssue || latestSnapshot?.error || error instanceof AgentStorageConflict || (error instanceof Error && /另一窗口/.test(error.message)));
        if (isStorageFailure) {
          setChatMessages((current) => current.filter((item) => item.id !== userMessage.id));
          if (!isolatedFollowUp || requestedAction) setChatDraft((current) => current || textToSend, requestedAction);
          setChatReferences((current) => (current.length ? current : references));
          setChatError("");
          setTaskGuidance(null);
          pendingChatRef.current = null;
          saveRecoveryField("pending", false);
          queueMicrotask(() => storageBannerRef.current?.focus());
          return false;
        }
        const guidance = buildCompanionTaskGuidance(error, t, Boolean(effectiveShareResume && factBase && resumeView));
        if (guidance) {
          setChatMessages((current) => current.filter((item) => item.id !== userMessage.id));
          if (!isolatedFollowUp || consumesDraft) setChatDraft((current) => current || textToSend, requestedAction);
          setChatReferences((current) => (current.length ? current : references));
          setChatError("");
          // A canvas retry must reuse the selected card without submitting the user's draft.
          setTaskGuidance(isolatedFollowUp
            ? { ...guidance, retryFollowUp: { content: textToSend, interviewBriefing, requestedAction } }
            : guidance);
          pendingChatRef.current = null;
          saveRecoveryField("pending", false);
          queueMicrotask(() => taskBannerRef.current?.focus());
          return false;
        }
        const message = error instanceof Error ? error.message : t("对话服务暂时不可用，请检查模型配置后重试。", "Chat is temporarily unavailable. Check model settings and try again.");
        setChatError(message);
        if (!customPrompt || requestedAction) {
          setChatDraft((current) => current || typedText, requestedAction);
          setChatReferences((current) => (current.length ? current : references));
        }
        if (options?.clarificationReply || turnSources) {
          setChatMessages(current => current.filter(item => item.id !== userMessage.id));
        } else setChatMessages((current) => [...current, { id: `companion-error-${Date.now()}`, role: "assistant", content: `⚠️ ${message}`, createdAt: new Date().toISOString() }]);
        pendingChatRef.current = null;
        saveRecoveryField("pending", false);
        return false;
      } finally {
        if (chatAbortRef.current === controller) {
          clearReading();
          const tools = liveExecutionRef.current?.toolCalls;
          if (kernelChatId.current && tools?.length) setStoppedRunTools({ taskId: kernelChatId.current, tools });
          chatAbortRef.current = null;
          agentTask.current = undefined;

          setLiveExecutionState(null);
          setChatLoading(false);
        }
      }
    },
    [account, activeEffort, activeThreadId, investigation, appendExecutionEvent, liveExecutionRef, setLiveExecutionState, agent, agentSnapshot, agentStorageAlert, chatAttachments, chatAutoScrollRef, chatDraft, pendingAction, chatLoading, chatMessages, chatReferences, clearReading, clearTaskProgress, factBase, imageCapability, llmConfig, onOpenJobSearch, onReadingTask, onTaskProgress, readingChatAttachments, resume, resumeDoc, resumeView, routing, saveRecoveryField, selection, sendChat, sessionRootScopeKey, sessionWorkspaceKey, setChatAttachments, setChatDraft, setChatMessages, setChatReferences, setOpen, setTaskGuidance, shareAgentMemory, shareResumeContext, storageBannerRef, syncedTaskHistoryRef, t, taskBannerRef, taskRuntime, workflow],
  );

  sendRefactorProxyRef.current = (prompt, requestedAction) => void handleSendChat(prompt, { authorizeResumeShare: true, requestedAction });

  const handleStartNewChat = useCallback(
    (preserveDraft = true, resumeSharing?: boolean) => {
      if (chatLoading || chatAbortRef.current) return;
      agent?.archiveCompanionHistory();
      syncedTaskHistoryRef.current = null;
      const archived = archiveAndStartNewThread({
        currentThreadId: activeThreadId,
        scopeTag: "companion",
        messages: chatMessages,
        inputMessage: chatDraft,
        pendingAction,
        pendingReferences: chatReferences,
        pendingAttachments: chatAttachments,
        threads,
        preserveDraft,
        continueLastUserText: resumeSharing === true,
        fallbackTitle: t("伴写对话", "Companion chat"),
      });
      if (onApplyThreadPatch) {
        onApplyThreadPatch({
          activeThreadId: archived.activeThreadId,
          messages: archived.messages,
          draft: archived.inputMessage,
          pendingAction: undefined,
          references: archived.pendingReferences,
          attachments: archived.pendingAttachments,
          threads: archived.threads,
          pending: false,
        });
      } else {
        setChatMessages(archived.messages);
        setChatDraft(archived.inputMessage);
        setChatReferences(archived.pendingReferences);
        setChatAttachments(archived.pendingAttachments);
      }
      setPostRunSummaries({});
      clearTaskProgress();
      setResumeShareRequestStates({});
      setTaskGuidance(null);
      setChatError("");
      workflow.resetWorkflowOverlays();
      proposalReview.reset();
      setShareResumeContext(resumeSharing === true);
      setChatNotice(resumeSharing === true && archived.inputMessage.trim()
        ? t("已为本次简历授权开启新对话。请核对输入框里的请求后发送。", "Resume access is ready in a fresh chat. Review the request in the composer and send it.")
        : resumeSharing === false
          ? t("已撤销简历授权并开启干净新对话（含简历记录的原会话已保留在上方「会话」中）。", "Resume access revoked in a fresh chat (the earlier resume-shared thread is archived in Threads).")
          : t("已开启新对话（旧记录保留在上方「会话」及共识历史中；拥有独立干净上下文与会话护栏，草稿保留）。", "Started a new chat (previous thread archived in Threads & History; clean context & fresh session guard, draft kept)."));
      queueMicrotask(() => chatComposerRef.current?.focus());
    },
    [activeThreadId, agent, chatAttachments, chatComposerRef, chatDraft, pendingAction, chatLoading, chatMessages, chatReferences, clearTaskProgress, onApplyThreadPatch, proposalReview, setChatAttachments, setChatDraft, setChatMessages, setChatReferences, setTaskGuidance, syncedTaskHistoryRef, t, threads, workflow],
  );

  const handleToggleResumeSharing = () => {
    if (chatLoading || chatAbortRef.current) return;
    const next = !shareResumeContext;
    if (next) {
      setShareResumeContext(true);
      setTaskGuidance(null);
      setChatError("");
      if (chatMessages.length || syncedTaskHistoryRef.current?.messages.length) {
        setChatNotice(
          t(
            "已在本对话授权读取脱敏简历（仅简介、技能与可见经历要点），可直接继续提问，无需重开对话。",
            "Redacted resume fields are now shared in this conversation. You can continue right here without starting over.",
          ),
        );
      }
      return;
    }
    if (chatMessages.length || syncedTaskHistoryRef.current?.messages.length) handleStartNewChat(true, false);
    else setShareResumeContext(false);
  };

  const handleApproveResumeShareRequest = useCallback(
    async (cardKey: string, continuePrompt: string) => {
      if (chatLoading || chatAbortRef.current || !resume) return;
      setShareResumeContext(true);
      setResumeShareRequestStates((prev) => ({ ...prev, [cardKey]: "approved" }));
      await handleSendChat(continuePrompt, {
        authorizeResumeShare: true, requestedAction: continuedAction(chatMessages, cardKey, continuePrompt),
      });
    },
    [chatLoading, chatMessages, handleSendChat, resume],
  );

  const handleDismissResumeShareRequest = useCallback((cardKey: string) => {
    setResumeShareRequestStates((prev) => ({ ...prev, [cardKey]: "dismissed" }));
  }, []);

  useEffect(() => receiveReplayConversation(task => {
    const newThread = replayThreadId(task, workspaceKey, baseRootScopeKey);
    if (!newThread || !onApplyThreadPatch || chatLoading || chatAbortRef.current || readingChatAttachments ||
        storageAndTasks.taskRecoveryBusy || storageAndTasks.recoveringReply || agentStorageAlert) return false;
    const messages = mapFreeChatTaskMessages(task, true);
    const belongsToTask = (items: ChatMessage[]) => [...items].reverse().find(item => item.meta?.taskId)?.meta?.taskId === task.id;
    const sameThread = activeThreadId === newThread || (sessionWorkspaceKey === task.workspaceKey && belongsToTask(chatMessages));
    const saved = threads.find(thread => thread.scopeTag === "companion" && (thread.id === newThread ||
      (resolveSessionWorkspaceKey("companion:" + workspaceKey, thread.id) === task.workspaceKey && belongsToTask(thread.messages))));
    const target = sameThread ? activeThreadId : saved?.id ?? newThread;
    const archived = sameThread ? threads : archiveAndStartNewThread({
      currentThreadId: activeThreadId, nextThreadId: newThread, scopeTag: "companion",
      messages: chatMessages, inputMessage: chatDraft, pendingAction, pendingReferences: chatReferences,
      pendingAttachments: chatAttachments, preserveDraft: false,
      threads: saved ? removeArchivedThread(threads, saved.id, "companion") : threads,
    }).threads;
    onApplyThreadPatch({
      activeThreadId: target === "legacy" ? undefined : target, messages, threads: archived, pending: false,
      draft: sameThread ? chatDraft : saved?.inputMessage ?? "",
      pendingAction: sameThread ? pendingAction : saved?.pendingAction,
      references: sameThread ? chatReferences : saved?.pendingReferences ?? [],
      attachments: sameThread ? chatAttachments : saved?.pendingAttachments ?? [],
    });
    syncedTaskHistoryRef.current = { taskId: task.id, messages };
    workflow.resetWorkflowOverlays();
    workflow.setMountedProjects([]);
    proposalReview.reset();
    setShareResumeContext(false);
    setShareAgentMemory(false);
    setPostRunSummaries({});
    setResumeShareRequestStates({});
    setSubmittedClarifications({});
    setTaskGuidance(null);
    setOpen(true);
    setChatError("");
    setChatNotice(task.replay?.turn
      ? t(`已打开第 ${task.replay.turn} 轮分支。`, `Opened a branch at turn ${task.replay.turn}.`)
      : t("已打开原对话。", "Opened the original conversation."));
    clearTaskProgress();
    return true;
  }), [activeThreadId, agentStorageAlert, baseRootScopeKey, chatAttachments, chatDraft, pendingAction, chatLoading, chatMessages,
    chatReferences, clearTaskProgress, onApplyThreadPatch, proposalReview, readingChatAttachments, setOpen, setTaskGuidance,
    sessionWorkspaceKey, storageAndTasks.recoveringReply, storageAndTasks.taskRecoveryBusy, syncedTaskHistoryRef, t, threads, workflow, workspaceKey]);

  const handleSelectThread = useCallback(
    (threadId: string) => {
      if (chatLoading || chatAbortRef.current || readingChatAttachments ||
          storageAndTasks.taskRecoveryBusy || storageAndTasks.recoveringReply) return;
      const next = selectArchivedThread({
        targetThreadId: threadId,
        currentThreadId: activeThreadId,
        scopeTag: "companion",
        messages: chatMessages,
        inputMessage: chatDraft,
        pendingAction,
        pendingReferences: chatReferences,
        pendingAttachments: chatAttachments,
        threads,
        fallbackTitle: t("伴写对话", "Companion chat"),
      });
      if (!next) return;
      workflow.resetWorkflowOverlays();
      workflow.setMountedProjects([]);
      proposalReview.reset();
      setShareResumeContext(false);
      setShareAgentMemory(false);
      setSubmittedClarifications({});
      clearTaskProgress();
      syncedTaskHistoryRef.current = null;
      if (onApplyThreadPatch) {
        onApplyThreadPatch({
          activeThreadId: next.activeThreadId,
          messages: next.messages,
          draft: next.inputMessage,
          pendingAction: next.pendingAction,
          references: next.pendingReferences,
          attachments: next.pendingAttachments,
          threads: next.threads,
          pending: false,
        });
      } else {
        setChatMessages(next.messages);
        setChatDraft(next.inputMessage, next.pendingAction);
        setChatReferences(next.pendingReferences);
        setChatAttachments(next.pendingAttachments);
      }
      setPostRunSummaries({});
      setResumeShareRequestStates({});
      setTaskGuidance(null);
      setChatError("");
      setChatNotice("");
      queueMicrotask(() => chatComposerRef.current?.focus());
    },
    [activeThreadId, chatAttachments, chatComposerRef, chatDraft, pendingAction, chatLoading, chatMessages, chatReferences,
      clearTaskProgress, onApplyThreadPatch, proposalReview, readingChatAttachments, setChatAttachments, setChatDraft,
      setChatMessages, setChatReferences, setTaskGuidance, storageAndTasks.recoveringReply, storageAndTasks.taskRecoveryBusy,
      syncedTaskHistoryRef, t, threads, workflow],
  );

  const handleDeleteThread = useCallback(
    (threadId: string) => {
      onApplyThreadPatch?.({
        threads: removeArchivedThread(threads, threadId, "companion"),
      });
    },
    [onApplyThreadPatch, threads],
  );

  const handleStopChat = useCallback(() => {
    const controller = chatAbortRef.current;
    if (!controller) return;
    chatAbortRef.current = null;
    controller.abort();
    clearReading();
    const tools = liveExecutionRef.current?.toolCalls;
    if (kernelChatId.current && tools?.length) setStoppedRunTools({ taskId: kernelChatId.current, tools });
    if (kernelChatId.current) void pauseAgentChatTask(kernelChatId.current).then(task => {
      if (task && !chatAbortRef.current) onTaskProgress(freeChatAgUiProjection(task));
    }).catch((err) => setChatNotice(err instanceof Error ? err.message : "停止结果尚未确认，请读取任务。"));
    if (agent && agentTask.current) void agent.stop(agentTask.current);
    const pending = pendingChatRef.current;
    pendingChatRef.current = null;
    saveRecoveryField("pending", false);
    if (pending) {
      setChatMessages((current) => current.filter((message) => message.id !== pending.id));
      if (!pending.a2ui) {
        if (!pending.interviewBriefing) setChatDraft((current) => current || pending.content, pending.requestedAction);
        setChatReferences((current) => (current.length ? current : pending.references ?? []));
      }
    }
    setChatError("");
    setChatNotice(pending?.a2ui
      ? t("已停止，请核对原任务的交互结果。", "Stopped. Check the result on the original task.")
      : pending?.interviewBriefing
      ? t("已停止。可从原策略画布修改需求后重试。", "Stopped. Reopen the original strategy canvas to edit your request and try again.")
      : t("已停止。修改问题后可以重新发送。", "Stopped. Edit your question and send it again."));

    setLiveExecutionState(null);
    setChatLoading(false);
    queueMicrotask(() => chatComposerRef.current?.focus());
  }, [agent, chatComposerRef, clearReading, liveExecutionRef, onTaskProgress, saveRecoveryField, setLiveExecutionState, setChatDraft, setChatMessages, setChatReferences, t]);

  const handleAddChatImages = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      setChatAttachmentError("");
      const remaining = MAX_CHAT_IMAGES - chatAttachments.length;
      if (remaining <= 0) { setChatAttachmentError(t("每条消息最多附加 3 张图片。", "You can attach up to 3 images to a message.")); return; }
      setReadingChatAttachments(true);
      const next: ChatImageAttachment[] = [];
      let error = "";
      for (const file of files.slice(0, remaining)) {
        try { next.push(await readChatImage(file)); } catch (reason) { error = chatImageErrorMessage(reason, t); }
      }
      if (files.length > remaining) error = t("每条消息最多附加 3 张图片。", "You can attach up to 3 images to a message.");
      if (next.length) setChatAttachments((current) => [...current, ...next].slice(0, MAX_CHAT_IMAGES));
      setChatAttachmentError(error);
      setReadingChatAttachments(false);
    },
    [chatAttachments.length, t, setChatAttachments],
  );

  const finishReplyTyping = useCallback((messageId: string) => setTypingReplyId((cur) => (cur === messageId ? null : cur)), []);
  const handleQuotaSwitched = useCallback(
    (summary: string) => {
      setTaskGuidance(null);
      setChatError("");
      setChatNotice(t(`已切换至 ${summary}，请核对草稿后按发送重试`, `Switched to ${summary}. Review your draft and press Send to retry.`));
      queueMicrotask(() => chatComposerRef.current?.focus());
    },
    [chatComposerRef, setTaskGuidance, t],
  );

  return {
    ...workflow,
    investigation,
    account,
    selection,
    shareAgentMemory,
    setShareAgentMemory,
    shareResumeContext,
    setShareResumeContext,
    chatAttachmentError,
    readingChatAttachments,
    chatLoading,
    liveExecutionState,
    postRunSummaries,
    stoppedRunTools,
    chatNotice,
    setChatNotice,
    typingReplyId,
    chatError: chatError || (chatGptSendBlocked && account ? taskRuntime.error ?? "" : ""),
    setChatError,
    copiedActionId,
    submittedClarifications,
    setSubmittedClarifications,
    resumeShareRequestStates,
    handleApproveResumeShareRequest,
    handleDismissResumeShareRequest,
    proposalReview,
    handleCopyAction,
    handleSendChat,
    handleStartNewChat,
    handleToggleResumeSharing,
    handleSelectThread,
    handleDeleteThread,
    sessionRootScopeKey,
    handleStopChat,
    handleAddChatImages,
    finishReplyTyping,
    handleQuotaSwitched,
  };
}
