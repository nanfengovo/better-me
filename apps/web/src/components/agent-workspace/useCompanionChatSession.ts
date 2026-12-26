import { captureIdentityLease, currentPrincipal, identityGenerationSnapshot } from "../../lib/identity";
import { attachLiveReplyRender, shouldMeasureReplyRender, createLiveReplyRender, type LiveReplyAttachment, type LiveReplyRender } from "../../lib/reply-render-binding";
import { adoptProgressiveReplyState } from "../../lib/reply-block-state";
import type { BetterMeDocument } from "@better-me/storage";
import { bindRefactorDraft } from "../../lib/refactor-plan-source";
import { useLiveExecutionState } from "./useLiveExecutionState";
import { useChatInvestigation } from "./useChatInvestigation";
import { investigationForMessage } from "../../services/chat-investigation";
import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { FactBase, LlmConfig, ProjectedResume, ResumeView } from "@better-me/core";
import { canContinueStoppedFreeChat, freeChatAgUiProjection, type AgentExecutionSummary, type AgentMessageReasoningEffort, type AgentToolCallRecord, type FreeChatTask, type HarvestedProjectEvidence, type InteractiveUiMode } from "@better-me/agent-contracts";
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
import { partialRepairPrompt, repairDisplayCounts } from "../../lib/partial-reply-repair";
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
import { chatHandoffKey, currentA2uiReply, FreeChatTaskError } from "../../services/free-chat-task-client";
import { receiveReplayConversation } from "../../services/agent-task-replay";
import { careerRuntimeBinding } from "@better-me/agent-contracts";
import { useCompanionFollowupQueue } from "../../lib/useCompanionFollowupQueue";
import { canSendCompanionFollowup, createCompanionFollowup, hasCompanionFollowupReceipt, type CompanionFollowup } from "../../lib/companion-followup-queue";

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
  onCreateThread?: (options: { initialDraft?: string; preserveDraft: boolean; continueLastUserText?: boolean; fallbackTitle?: string }) =>
    { ok: true; draft: string } | { ok: false; message: string };
  onOpenAccountThread?: (thread:ChatThreadSnapshot)=>{ok:true}|{ok:false;message:string};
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
  interactiveUiMode?: InteractiveUiMode;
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
  onOpenAccountThread,
  onApplyThreadPatch,
  onCreateThread,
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
}: UseCompanionChatSessionArgs) {
  const { agent, agentSnapshot, agentStorageAlert, storageBannerRef, setTaskGuidance, taskBannerRef, syncedTaskHistoryRef } = storageAndTasks;
  const { clearTaskProgress, onTaskProgress, onReadingTask, clearReading, activeSubmissionRef } = storageAndTasks;
  const selection = agentSnapshot?.data.selection;
  const account = taskRuntime.runtime.kind === "chatgpt";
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
    initialPending ? "上次观察已断开，原任务可能仍在后台运行；先同步现有任务，不要重复发送。" : "",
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
  const lastRenderProbe = useRef<LiveReplyRender | null>(null);
  const [liveReplyAttachment,setLiveReplyAttachment] = useState<LiveReplyAttachment>();
  const kernelChatId = useRef<string | undefined>(undefined);
  const pendingChatRef = useRef<ChatMessage | null>(null);
  const sendRefactorProxyRef = useRef<(prompt: string, action: ChatMessage["requestedAction"]) => void>(() => {});

  const baseRootScopeKey = agent?.workspaceKey ?? workspaceKey;
  const sessionRootScopeKey = resolveSessionRootScopeKey(baseRootScopeKey, activeThreadId);
  const sessionWorkspaceKey = resolveSessionWorkspaceKey(`companion:${workspaceKey}`, activeThreadId);
  const investigation = useChatInvestigation(sessionWorkspaceKey, sessionRootScopeKey, chatMessages.at(-1)?.id, taskRuntime);
  const followup = useCompanionFollowupQueue(sessionWorkspaceKey);
  const sessionScopeRef = useRef(sessionWorkspaceKey);
  sessionScopeRef.current=sessionWorkspaceKey;
  useEffect(()=>()=>{lastRenderProbe.current?.dispose();lastRenderProbe.current=null;},[sessionWorkspaceKey]);
  useEffect(()=>{
    if(!storageAndTasks.recoveringReply&&!storageAndTasks.taskRecoveryBusy)return;
    lastRenderProbe.current?.dispose();
    lastRenderProbe.current=null;
    setLiveReplyAttachment(undefined);
  },[storageAndTasks.recoveringReply,storageAndTasks.taskRecoveryBusy]);
  useEffect(()=>{
    if(!initialPending)return;
    const latest=chatMessages.at(-1);
    const progress=storageAndTasks.taskProgress;
    const observedId=latest?.role==="user"?latest.hostTaskId:latest?.meta?.taskId;
    if(observedId && progress?.taskId===observedId && !["running","ready"].includes(progress.status)) {
      pendingChatRef.current=null;
      saveRecoveryField("pending",false);
      return;
    }
    // A refresh may have persisted the message before the create receipt.
    // Keep it marked unresolved until the GET-only reattachment finds it.
    if(latest?.role==="user" && !chatAbortRef.current && !chatLoading &&
      !storageAndTasks.recoveringReply && !storageAndTasks.taskGuidance) {
      setTaskGuidance(buildCompanionTaskGuidance(new FreeChatTaskError(
        "原任务状态尚未核对。","task_observation_lost",latest.hostTaskId),t)??null);
    }
  },[chatMessages,storageAndTasks.taskProgress,storageAndTasks.recoveringReply,storageAndTasks.taskGuidance,saveRecoveryField,initialPending,chatLoading,setTaskGuidance,t]);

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
      lastRenderProbe.current?.dispose();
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
      options?: { a2ui?: ChatMessage["a2ui"]; authorizeResumeShare?: boolean; harvestedProjectsOverride?: HarvestedProjectEvidence[]; clarificationReply?: boolean; clarificationReplyTo?: string; replyRetry?: boolean; partialReplyId?: string; interviewBriefing?: ChatMessage["interviewBriefing"]; handoffTaskId?: string; requestedAction?: ChatMessage["requestedAction"]; queuedMessageId?: string },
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
      const isolatedFollowUp = Boolean(a2ui || interviewBriefing || options?.replyRetry || options?.clarificationReply || options?.requestedAction || options?.queuedMessageId);
      const consumesDraft = !customPrompt || Boolean(requestedAction && pendingAction === requestedAction && customPrompt === chatDraft);
      if (handoff && chatReferences.length) {
        setChatNotice(t("换模型交接仅支持纯文字。请先移除引用，或在当前对话中发送。", "Model handoff supports text only. Remove the quotes or send them in this chat."));
        return false;
      }
      const references = customPrompt ? [] : chatReferences;
      const attachments = customPrompt || handoff ? [] : chatAttachments;
      if(options?.clarificationReply&&(a2ui||handoff||interviewBriefing||requestedAction||references.length||attachments.length)){
        setChatNotice(t("澄清题只接受本卡片的文字答案。已有选择和草稿保留，请核对后提交。","Clarification only accepts this card's text answer. Your selections and draft are saved; review before submitting."));
        return false;
      }
      const typedText = customPrompt ?? chatDraft;
      const textToSend = typedText.trim()
        ? typedText
        : referenceOnlyPrompt(references, t);
      const last = chatMessages.at(-1);
      const unresolved = last?.role === "user" && last.hostTaskId &&
        (storageAndTasks.taskProgress?.taskId !== last.hostTaskId || ["running","ready"].includes(storageAndTasks.taskProgress.status));
      if (unresolved || (initialPending && last?.role==="user") || storageAndTasks.taskGuidance?.code === "task_observation_lost" || storageAndTasks.taskRecoveryBusy) {
        setChatNotice(t("先核对已提交的原任务；未重复派送。","Check the submitted task before sending again. Nothing was re-dispatched."));
        return false;
      }
      if ((!textToSend && references.length === 0 && attachments.length === 0) || chatLoading || chatAbortRef.current || readingChatAttachments) {
        return false;
      }

      const answersOnly = options?.authorizeResumeShare === false;
      const effectiveShareResume = !handoff && (options?.authorizeResumeShare ?? shareResumeContext);
      const localOnly=taskRuntime.runtime.kind==="native-local";
      if(localOnly&&(taskRuntime.error||effectiveShareResume||shareAgentMemory||references.length||attachments.length||a2ui||requestedAction||interviewBriefing||handoff||investigation.selected.length)){
        setChatNotice(taskRuntime.error??t("本地会话只支持无资料、无外部操作的普通文字对话。关闭资料共享、移除引用和附件，或新建对话；未改用云端模型。","Local sessions support ordinary text without private sources or external actions. Disable sharing, remove references/attachments, or start fresh. No cloud fallback."));
        return false;
      }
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
      if(localOnly&&search){setChatNotice(t("本地会话不执行联网岗位检索。请选择普通文字练习；未改用云端模型。","Local sessions do not execute online job search. Use an ordinary text request; no cloud fallback."));return false;}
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
        id: options?.queuedMessageId ?? (handoff
          ? "handoff-" + await chatHandoffKey(handoff, taskRuntime.runtime, taskRuntime.preferredRuntimeId, textToSend)
          : phone ? `phone-chat-${crypto.randomUUID()}` : `companion-user-${Date.now()}`),
        role: "user",
        content: textToSend,
        ...(a2ui ? { submittedA2ui: true } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(references.length ? { references } : {}),
        ...(interviewBriefing ? { interviewBriefing } : {}),
        ...(requestedAction ? { requestedAction } : {}),
        ...(interactiveUiMode && !a2ui && !phone ? {
          uiMode: interactiveUiMode, ...(interactiveUiMode !== "text" ? { adaptiveUi: true as const } : {}),
        } : {}),
        createdAt: new Date().toISOString(),
      };
      if (chatAbortRef.current) return false;
      if (!phone && account && taskRuntime.error) {
        setChatError("");
        setChatGptSendBlocked(true);
        return false;
      }
      if (!phone && !localOnly && routing?.blocked) { setChatError("本账号底座状态尚未确认；请刷新模型与工具。未使用旧 API 配置补发。"); return false; }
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
      // Re-check against the sendable history. It can omit an earlier turn
      // after the user withdrew access to its sources or switched tasks.
      if (options?.partialReplyId && (last?.id !== options.partialReplyId ||
          history.at(-1)?.id !== last.id || history.at(-1)?.meta?.taskId !== last.meta?.taskId ||
          history.at(-2)?.id !== chatMessages.at(-2)?.id ||
          partialRepairPrompt(history.at(-1), history.at(-2)) !== customPrompt)) {
        setChatNotice(t("原问题已不在当前可用记录中，请同步原对话。", "The original request is unavailable. Sync the original conversation."));
        return false;
      }
      if(localOnly&&history.some(msg=>msg.references?.length||msg.attachments?.length||msg.actions?.length||msg.meta?.localInvestigation||msg.requestedAction||msg.interviewBriefing||msg.a2ui)){
        setChatNotice(t("当前历史含受保护资料或操作；请新建空白对话使用本地会话。","This history contains protected sources or actions. Start a fresh chat for the local session."));return false;
      }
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
      activeSubmissionRef.current = controller;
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
        ...(localOnly || taskRuntime.runtime.kind === "model" && taskRuntime.runtime.modelSettings.provider === "ollama" ? { providerLabel: "Ollama" } : {}),
        ...(!localOnly && activeEffort ? { effort: activeEffort } : {}),
      });

      setLiveExecutionState(phone ? null : initialExecState);
      clearTaskProgress();
      setStoppedRunTools(undefined);
      setChatError("");
      setTaskGuidance(null);
      setChatNotice("");
      setChatLoading(true);

      let confirmedTask: FreeChatTask | undefined;
      const receiptRef: { probe: LiveReplyRender | null } = { probe: null };
      let attachedProbe = false;
      lastRenderProbe.current?.dispose();
      lastRenderProbe.current = null;
      setLiveReplyAttachment(undefined);
      const diagnostics = shouldMeasureReplyRender();
      const renderLease = diagnostics ? captureIdentityLease() : undefined;
      const renderGeneration = diagnostics ? identityGenerationSnapshot() : undefined;
      try {
        if (phone) {
          const reply = await executePhoneJobSearch(phone, userMessage, chatMessages, controller.signal, t);
          if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
          setChatMessages(current => [...current, reply]);
          pendingChatRef.current = null;
          saveRecoveryField("pending", false);
          return true;
        }
        let continuedStoppedTurn = false;
        const taskId = crypto.randomUUID();
        agentTask.current = taskId;
        const messageIds: { input: string; reply?: string } = { input: userMessage.id };
        const produce = async (signal: AbortSignal, sharedText = "", acceptHostTask?: () => void): Promise<ChatMessage> => {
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
            onFinalReplyReceipt: diagnostics ? receipt => {
              if (signal.aborted || chatAbortRef.current !== controller || sessionScopeRef.current!==sessionWorkspaceKey || !renderLease || !renderGeneration) return;
              receiptRef.probe = createLiveReplyRender(receipt, renderLease, renderGeneration, ()=>sessionScopeRef.current===sessionWorkspaceKey ? identityGenerationSnapshot() : "stale");
            } : undefined,
            onTask: (task) => {
              if (signal.aborted || chatAbortRef.current !== controller || (kernelChatId.current && kernelChatId.current !== task.id)) return;
              kernelChatId.current = task.id;
              if (confirmedTask?.id !== task.id) {
                // Acknowledged owner-bound ID is persisted in the user turn,
                // never included in a prompt or fabricated assistant result.
                setChatMessages(current => current.map(message => message.id === userMessage.id ? {...message, hostTaskId: task.id} : message));
              }
              confirmedTask = task;
              acceptHostTask?.();
              onTaskProgress(freeChatAgUiProjection(task));
              continuedStoppedTurn ||= canContinueStoppedFreeChat(task);
              if (effectiveShareResume) onReadingTask(task, userMessage.id);
            },
            onAgUiState: state => {
              if (!signal.aborted && chatAbortRef.current === controller) onTaskProgress(state);
            },
            onExecutionEvent: (execEvent) => {
              if (signal.aborted || chatAbortRef.current !== controller) return;
              if (execEvent.type === "reply_block_progress" && execEvent.adaptiveType) {
                const task = confirmedTask;
                const latest = task?.conversation.messages.at(-1);
                if (!userMessage.adaptiveUi || execEvent.adaptiveUserId !== userMessage.id || !task ||
                    task.id !== execEvent.taskId || task.ownerId !== currentPrincipal()?.id || task.rootScopeKey !== sessionRootScopeKey ||
                    latest?.role !== "user" || latest.id !== userMessage.id || task.replay || task.responseContract) return;
                if (execEvent.adaptive && (task.conversation.context || effectiveShareResume || sharedText || turnSources ||
                    references.length || attachments.length || latest.actions?.length || latest.a2ui || latest.requestedAction)) {
                  appendExecutionEvent({ ...execEvent, adaptive: undefined });
                  return;
                }
              }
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
                destination: localOnly ? taskRuntime.label : routing?.enabled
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
              async (signal, shared, acceptHostTask) => {
                const result = await produce(AbortSignal.any([signal, controller.signal]), answersOnly ? "" : shared.text, acceptHostTask);
                messageIds.reply = result.id;
                return result;
              },
              (value) => value.meta?.localInvestigation ? t("本机调查回复仅在原会话可见", "Local findings are available only in the original chat") : value.content,
            )
          : await produce(controller.signal);
        if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
        const accumulatedExec = liveExecutionRef.current;
        adoptProgressiveReplyState(sessionRootScopeKey,[...(accumulatedExec?.progressiveBlocks??[]),...(accumulatedExec?.progressiveCompletedBlocks??[])],reply);
        if (accumulatedExec && hasMeaningfulExecutionTrace(accumulatedExec) && !getMessageExecutionSummary(reply.meta)) {
          setPostRunSummaries((prev) => ({ ...prev, [reply.id]: summarizeExecutionState(accumulatedExec) }));
        }
        syncedTaskHistoryRef.current = confirmedTask && (handoff || continuedStoppedTurn || syncedTaskHistoryRef.current || confirmedTask.handoffHistoryCount !== undefined)
          ? { taskId: confirmedTask.id, messages: mapFreeChatTaskMessages(confirmedTask, true, confirmedTask.reply?.id) }
          : null;
        setTaskGuidance(null);
        const transferredTask = handoff || continuedStoppedTurn ? confirmedTask : undefined;
        // Explicit, ephemeral current-session capability. The recovery journal
        // Zod-parses messages and creates new object identities, so an exact
        // object WeakMap here would drop all normal live measurements.
        const probe = receiptRef.probe;
        const attachment = probe&&!transferredTask&&sessionScopeRef.current===sessionWorkspaceKey
          ? attachLiveReplyRender(reply,probe,sessionRootScopeKey,controller.signal) : undefined;
        if(attachment) {
          attachedProbe=true;
          lastRenderProbe.current=attachment.probe;
          setLiveReplyAttachment(attachment);
        }
        setChatMessages((current) => transferredTask
          ? mergeFreeChatTaskMessages(transferredTask, [...current, reply])
          : [...current.filter(message=>message.id!==reply.id), reply]);
        // Older clients restored the generated prompt into the composer.
        // Retire only an unchanged duplicate after the card was answered.
        if (options?.clarificationReplyTo && options.clarificationReplyTo === last?.id && chatDraft &&
            !pendingAction && !chatReferences.length && !chatAttachments.length &&
            chatDraft === chatMessages.at(-2)?.content && repairDisplayCounts(chatMessages).has(chatMessages.length - 2)) {
          setChatDraft(current => current === chatDraft ? "" : current);
        }
        if (handoff) {
          setShareResumeContext(false);
          setShareAgentMemory(false);
          workflow.setMountedProjects([]);
        } else if (!customPrompt) setChatAttachments([]);
        const alreadyStreamed = Boolean(accumulatedExec && (accumulatedExec.hasStartedOutput || accumulatedExec.textLength > 0));
        setTypingReplyId(alreadyStreamed || reply.adaptive?.length || legacyAgentCardKind(reply) ? null : reply.id);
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
        const taskError = extractTaskClientError(error);
        const unknownReceipt = taskError?.code === "task_observation_lost" || taskError?.code === "outcome_unknown" ||
          (confirmedTask && ["running","ready"].includes(confirmedTask.status) && ["host_stopped","invalid_response","task_request_failed"].includes(taskError?.code ?? ""));
        if (unknownReceipt) {
          // Input already belongs to the submitted turn; do not remove it or
          // return it as an editable retry. Reattach uses GET only.
          const id = taskError?.taskId ?? kernelChatId.current;
          const guidance = buildCompanionTaskGuidance(new FreeChatTaskError(
            "原任务状态尚未核对，不会重复派送。","task_observation_lost",id),t);
          if (guidance) setTaskGuidance(guidance);
          setChatError("");
          pendingChatRef.current = outgoing;
          saveRecoveryField("pending", true);
          queueMicrotask(() => taskBannerRef.current?.focus());
          return false;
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
        if (isStorageFailure && kernelChatId.current) {
          // A local persistence conflict is not cancellation of the Host
          // operation. Keep the accepted receipt and visible user turn.
          const guidance=buildCompanionTaskGuidance(new FreeChatTaskError("本地记录异常；原任务仍需核对。","task_observation_lost",kernelChatId.current),t);
          if(guidance)setTaskGuidance(guidance);
          setChatError("");
          pendingChatRef.current=outgoing;
          saveRecoveryField("pending",true);
          queueMicrotask(()=>storageBannerRef.current?.focus());
          return false;
        }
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
          // A rejected view still consumed a Host turn. Keep the acknowledged
          // user row (including its local receipt) and the exact saved history,
          // so an edited draft continues the same task without replaying it.
          if (taskError?.code === "invalid_plain_chat_reply" && confirmedTask?.status === "failed" &&
              confirmedTask.error === taskError.code && confirmedTask.id === taskError.taskId &&
              confirmedTask.ownerId === currentPrincipal()?.id && confirmedTask.workspaceKey === sessionWorkspaceKey &&
              confirmedTask.rootScopeKey === sessionRootScopeKey && !confirmedTask.replay &&
              confirmedTask.conversation.messages.at(-1)?.id === userMessage.id && canContinueStoppedFreeChat(confirmedTask)) {
            syncedTaskHistoryRef.current = { taskId: confirmedTask.id, messages: mapFreeChatTaskMessages(confirmedTask, true) };
          } else {
            setChatMessages((current) => current.filter((item) => item.id !== userMessage.id));
          }
          if (!isolatedFollowUp || consumesDraft) setChatDraft((current) => current || textToSend, requestedAction);
          setChatReferences((current) => (current.length ? current : references));
          setChatError("");
          // Global retry and handoff controls read the independent composer.
          // Only the original card may issue a new form or repair submission.
          if (options?.partialReplyId || options?.clarificationReply) {
            setTaskGuidance({
              ...guidance, cardOnly: true, primaryAction: undefined,
              actions: guidance.actions.filter(action => action !== "retry_send" && action !== "handoff_task" && action !== "resume_task"),
              detail: guidance.actions.includes("retry_send")
                ? t("请在原卡片重试。输入框里的其他草稿和附件已保留。", "Retry from the original card. Your separate draft and attachments are preserved.")
                : guidance.detail,
            });
          } else {
            setTaskGuidance(isolatedFollowUp
              ? { ...guidance, retryFollowUp: { content: textToSend, interviewBriefing, requestedAction } }
              : guidance);
          }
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
        if (!attachedProbe) receiptRef.probe?.dispose();
        if (chatAbortRef.current === controller) {
          clearReading();
          const tools = liveExecutionRef.current?.toolCalls;
          if (kernelChatId.current && tools?.length) setStoppedRunTools({ taskId: kernelChatId.current, tools });
          chatAbortRef.current = null;
          if (activeSubmissionRef.current === controller) activeSubmissionRef.current = null;
          agentTask.current = undefined;

          setLiveExecutionState(null);
          setChatLoading(false);
        }
      }
    },
    [account, activeEffort, activeThreadId, activeSubmissionRef, interactiveUiMode, investigation, appendExecutionEvent, liveExecutionRef, setLiveExecutionState, agent, agentSnapshot, agentStorageAlert, chatAttachments, chatAutoScrollRef, chatDraft, pendingAction, chatLoading, chatMessages, chatReferences, clearReading, clearTaskProgress, factBase, imageCapability, initialPending, llmConfig, onOpenJobSearch, onReadingTask, onTaskProgress, readingChatAttachments, resume, resumeDoc, resumeView, routing, saveRecoveryField, selection, sendChat, sessionRootScopeKey, sessionWorkspaceKey, setChatAttachments, setChatDraft, setChatMessages, setChatReferences, setOpen, setTaskGuidance, shareAgentMemory, shareResumeContext, storageBannerRef, storageAndTasks.taskProgress, storageAndTasks.taskGuidance, storageAndTasks.taskRecoveryBusy, syncedTaskHistoryRef, t, taskBannerRef, taskRuntime, workflow],
  );

  // Queue is intentionally local and manual: a visible running request is
  // never rewritten, and a queued text cannot grant access to new sources.
  let runtimeId = "";
  try { runtimeId=careerRuntimeBinding(taskRuntime.runtime,taskRuntime.preferredRuntimeId).id; } catch { /* binding unavailable */ }
  const plainFollowup = Boolean(runtimeId && !agentStorageAlert && !pendingAction && !readingChatAttachments && !chatAttachments.length && !chatReferences.length && !shareResumeContext && !shareAgentMemory && !investigation.selected.length && !chatMessages.some(m=>m.meta?.localInvestigation));
  const queueParent = chatMessages.at(-1);
  const queueProgress = storageAndTasks.taskProgress;
  const queueRunning = queueParent?.role === "user" && queueParent.hostTaskId && queueProgress?.taskId === queueParent.hostTaskId && ["ready","running"].includes(queueProgress.status);
  const canQueue = Boolean(followup.available && !followup.entry && !followup.busy && plainFollowup && queueRunning && chatDraft.trim());
  const readyQueued=(entry:CompanionFollowup|undefined)=>Boolean(followup.available && plainFollowup && !chatLoading && !chatAbortRef.current && !initialPending && !storageAndTasks.taskRecoveryBusy && !storageAndTasks.recoveringReply && !storageAndTasks.taskGuidance && canSendCompanionFollowup(entry,chatMessages,runtimeId,queueProgress));
  const canSendQueued = !followup.busy && readyQueued(followup.entry);
  const queueCurrent=useRef({readyQueued,scope:sessionWorkspaceKey,chatDraft,handleSendChat});
  queueCurrent.current={readyQueued,scope:sessionWorkspaceKey,chatDraft,handleSendChat};
  const queueCurrentDraft=async()=>{
    if(!canQueue || !queueParent?.hostTaskId)return false;
    const lease=captureIdentityLease();
    const text=chatDraft;let entry:CompanionFollowup;
    try {entry=createCompanionFollowup({id:`companion-queued-${crypto.randomUUID()}`,text,taskId:queueParent.hostTaskId,parentMessageId:queueParent.id,runtimeId});}catch{return false;}
    const saved=await followup.mutate(old=>old||queueCurrent.current.scope!==sessionWorkspaceKey||queueCurrent.current.chatDraft!==text?false:entry);
    try {lease.assert();}catch{return false;}
    if(saved&&sessionScopeRef.current===sessionWorkspaceKey){setChatDraft(current=>current===chatDraft?"":current);setChatNotice(t("引导已在本机排队；未发送给正在运行的模型。原回复完成后可确认发送。","Follow-up saved locally; not sent to the running model. Send after the current reply completes."));}
    return saved;
  };
  const editQueued=async(text:string)=>{
    const id=followup.entry?.id;if(!id||!text.trim()||text.length>32000)return false;
    return followup.mutate(old=>old?.id===id&&old.state==="queued"?{...old,text}:false);
  };
  const cancelQueued=async()=>{
    const id=followup.entry?.id;if(!id)return false;
    const removed=await followup.mutate(old=>old?.id===id&&old.state==="queued"?undefined:false);
    if(removed&&sessionScopeRef.current===sessionWorkspaceKey){
      // Clear only the notice created by this local queue; preserve unrelated
      // error, recovery or permission guidance.
      setChatNotice(current=>current===t("引导已在本机排队；未发送给正在运行的模型。原回复完成后可确认发送。","Follow-up saved locally; not sent to the running model. Send after the current reply completes.")?"":current);
    }
    return removed;
  };
  const sendQueued=async()=>{
    const entry=followup.entry;if(!canSendQueued||!entry)return false;
    const lease=captureIdentityLease();
    const claimed=await followup.mutate(old=>old?.id===entry.id&&old.state==="queued"&&old.text===entry.text&&queueCurrent.current.readyQueued(old)&&queueCurrent.current.scope===sessionWorkspaceKey?{...old,state:"dispatching"}:false);
    if(!claimed)return false;
    let confirmed=false,attempted=false;
    try {
      lease.assert();
      if(sessionScopeRef.current===sessionWorkspaceKey&&queueCurrent.current.readyQueued(entry)){
        attempted=true;confirmed=await queueCurrent.current.handleSendChat(entry.text,{queuedMessageId:entry.id});
      }
      lease.assert();
    }catch{/* the attempt may have reached the Host; never automatically resend */}
    if(sessionScopeRef.current!==sessionWorkspaceKey)return false;
    await followup.mutate(old=>old?.id===entry.id&&old.state==="dispatching"?confirmed?undefined:{...old,state:attempted?"unconfirmed":"queued"}:false);
    return confirmed;
  };
  const receivedFollowup=followup.entry&&hasCompanionFollowupReceipt(followup.entry,chatMessages)?followup.entry.id:undefined;
  const mutateFollowup=followup.mutate;
  useEffect(()=>{
    if(receivedFollowup)void mutateFollowup(old=>old?.id===receivedFollowup&&old.state!=="queued"?undefined:false);
  },[receivedFollowup,mutateFollowup]);
  const followupQueue={entry:followup.entry,canQueue,canSend:canSendQueued,busy:followup.busy,queueCurrentDraft,edit:editQueued,cancel:cancelQueued,send:sendQueued};

  sendRefactorProxyRef.current = (prompt, requestedAction) => void handleSendChat(prompt, { authorizeResumeShare: true, requestedAction });

  const handleStartNewChat = useCallback(
    (preserveDraft = true, resumeSharing?: boolean, initialDraft?: string) => {
      if (chatLoading || chatAbortRef.current) return;
      if (initialDraft && (!onCreateThread || preserveDraft || resumeSharing !== false)) return;
      const options = { ...(initialDraft ? { initialDraft } : {}), preserveDraft, continueLastUserText: resumeSharing === true, fallbackTitle: t("伴写对话", "Companion chat") };
      let nextDraft: string;
      if (onCreateThread) {
        const committed = onCreateThread(options);
        if (!committed.ok) { setChatNotice(committed.message); return; }
        nextDraft = committed.draft;
      } else {
        // Standalone hook consumers without a workspace journal retain the
        // original local transition. The mounted product uses explicit rebase.
        const archived = archiveAndStartNewThread({
          currentThreadId: activeThreadId,
          scopeTag: "companion",
          messages: chatMessages,
          inputMessage: chatDraft,
          pendingAction,
          pendingReferences: chatReferences,
          pendingAttachments: chatAttachments,
          threads,
          ...options,
        });
        nextDraft = archived.inputMessage;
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
      }
      syncedTaskHistoryRef.current = null;
      setPostRunSummaries({});
      clearTaskProgress();
      setResumeShareRequestStates({});
      setTaskGuidance(null);
      setChatError("");
      workflow.resetWorkflowOverlays();
      proposalReview.reset();
      setShareResumeContext(resumeSharing === true);
      setChatNotice(initialDraft
        ? t("已在新对话中放入草稿。原会话和原草稿已保留，请核对后发送。", "Your draft is ready in a new chat. The previous conversation and draft are saved. Review before sending.")
        : resumeSharing === true && nextDraft.trim()
        ? t("已为本次简历授权开启新对话。请核对输入框里的请求后发送。", "Resume access is ready in a fresh chat. Review the request in the composer and send it.")
        : resumeSharing === false
          ? t("已撤销简历授权并开启干净新对话（含简历记录的原会话已保留在上方「会话」中）。", "Resume access revoked in a fresh chat (the earlier resume-shared thread is archived in Threads).")
          : t("已开启新对话（旧记录保留在上方「会话」及共识历史中；拥有独立干净上下文与会话护栏，草稿保留）。", "Started a new chat (previous thread archived in Threads & History; clean context & fresh session guard, draft kept)."));
      queueMicrotask(() => chatComposerRef.current?.focus());
      return true;
    },
    [activeThreadId, chatAttachments, chatComposerRef, chatDraft, pendingAction, chatLoading, chatMessages, chatReferences, clearTaskProgress, onApplyThreadPatch, onCreateThread, proposalReview, setChatAttachments, setChatDraft, setChatMessages, setChatReferences, setTaskGuidance, syncedTaskHistoryRef, t, threads, workflow],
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
    (threadId: string, accountThread?:ChatThreadSnapshot) => {
      if (chatLoading || chatAbortRef.current || readingChatAttachments ||
          storageAndTasks.taskRecoveryBusy || storageAndTasks.recoveringReply) return false;
      if(accountThread){
        if(!onOpenAccountThread||accountThread.id!==threadId)return false;
        const imported=onOpenAccountThread(accountThread);
        if(!imported.ok){setChatNotice(imported.message);return false;}
      }
      const next = accountThread ? undefined : selectArchivedThread({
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
      if (!next&&!accountThread) return false;
      workflow.resetWorkflowOverlays();
      workflow.setMountedProjects([]);
      proposalReview.reset();
      setShareResumeContext(false);
      setShareAgentMemory(false);
      setSubmittedClarifications({});
      clearTaskProgress();
      syncedTaskHistoryRef.current = null;
      if (next&&onApplyThreadPatch) {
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
      } else if(next) {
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
      return true;
    },
    [activeThreadId, chatAttachments, chatComposerRef, chatDraft, pendingAction, chatLoading, chatMessages, chatReferences,
      clearTaskProgress, onApplyThreadPatch, onOpenAccountThread, proposalReview, readingChatAttachments, setChatAttachments, setChatDraft,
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
    if (activeSubmissionRef.current === controller) activeSubmissionRef.current = null;
    clearReading();
    const tools = liveExecutionRef.current?.toolCalls;
    if (kernelChatId.current && tools?.length) setStoppedRunTools({ taskId: kernelChatId.current, tools });
    const submittedTaskId = kernelChatId.current;
    if (submittedTaskId) {
      const guidance = buildCompanionTaskGuidance(new FreeChatTaskError(
        "正在核对原任务暂停回执。","task_observation_lost",submittedTaskId),t);
      if (guidance) setTaskGuidance(guidance);
      setChatNotice(t("正在请求暂停原任务，尚未确认。","Pause requested; awaiting Host confirmation."));
      void pauseAgentChatTask(submittedTaskId).then(task => {
        if (chatAbortRef.current || kernelChatId.current !== submittedTaskId || sessionScopeRef.current!==sessionWorkspaceKey) return;
        onTaskProgress(freeChatAgUiProjection(task));
        if (!["running","ready"].includes(task.status)) {
          pendingChatRef.current = null;
          saveRecoveryField("pending",false);
          if(task.status==="paused")syncedTaskHistoryRef.current={taskId:task.id,messages:mapFreeChatTaskMessages(task,true,task.reply?.id)};
          const next = buildCompanionTaskGuidance(new FreeChatTaskError(
            task.error ?? "原任务已停止。", task.status === "paused" ? "chat_turn_paused" : task.error ?? "outcome_unknown", submittedTaskId),t);
          if (next) setTaskGuidance(next);
          setChatNotice(task.status === "paused"
            ? t("Host已确认暂停，问题和原记录保留。","Host confirmed pause; original input and record retained.")
            : t("Host返回新的终态，请同步原对话核对结果。","Host returned a terminal state. Sync the saved thread to inspect the result."));
        }
      }).catch(() => { if(sessionScopeRef.current===sessionWorkspaceKey && kernelChatId.current===submittedTaskId)
        setChatNotice(t("暂停结果尚未确认，请同步原任务，未重复派送。","Pause has not been confirmed. Sync the saved task; nothing was re-dispatched.")); });
    }
    if (agent && agentTask.current) void agent.stop(agentTask.current);
    const pending = pendingChatRef.current;
    if (!submittedTaskId) {
      pendingChatRef.current = null;
      saveRecoveryField("pending", false);
    }
    if (pending && !submittedTaskId) {
      setChatMessages((current) => current.filter((message) => message.id !== pending.id));
      if (!pending.a2ui) {
        if (!pending.interviewBriefing) setChatDraft((current) => current || pending.content, pending.requestedAction);
        setChatReferences((current) => (current.length ? current : pending.references ?? []));
      }
    }
    setChatError("");
    if (!submittedTaskId) setChatNotice(pending?.a2ui
      ? t("已停止，请核对原任务的交互结果。", "Stopped. Check the result on the original task.")
      : pending?.interviewBriefing
      ? t("已停止。可从原策略画布修改需求后重试。", "Stopped. Reopen the original strategy canvas to edit your request and try again.")
      : t("已停止。修改问题后可以重新发送。", "Stopped. Edit your question and send it again."));

    setLiveExecutionState(null);
    setChatLoading(false);
    queueMicrotask(() => chatComposerRef.current?.focus());
  }, [agent, activeSubmissionRef, chatComposerRef, clearReading, liveExecutionRef, onTaskProgress, saveRecoveryField, setLiveExecutionState, setChatDraft, setChatMessages, setChatReferences, setTaskGuidance, sessionWorkspaceKey, syncedTaskHistoryRef, t]);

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
    followupQueue,
    handleStartNewChat,
    handleToggleResumeSharing,
    handleSelectThread,
    handleDeleteThread,
    sessionRootScopeKey,
    liveReplyAttachment:storageAndTasks.recoveringReply||storageAndTasks.taskRecoveryBusy||liveReplyAttachment?.scope!==sessionRootScopeKey?undefined:liveReplyAttachment,
    handleStopChat,
    handleAddChatImages,
    finishReplyTyping,
    handleQuotaSwitched,
  };
}
