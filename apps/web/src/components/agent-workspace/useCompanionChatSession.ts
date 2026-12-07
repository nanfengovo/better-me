import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { FactBase, LlmConfig, ProjectedResume, ResumeView } from "@better-me/core";
import type { AgentExecutionSummary, AgentMessageReasoningEffort, HarvestedProjectEvidence } from "@better-me/agent-contracts";
import { readChatImage, chatImageErrorMessage, MAX_CHAT_IMAGES, type ChatImageAttachment } from "../../lib/chat-images";
import { createCompanionResumeSummary, createResumeAgentContext, type ResumeProposalWrite } from "../../lib/resume-agent-context";
import { sendAgentChat, pauseAgentChatTask, chatMessagesForRequest, type ChatMessage, type ResumeTextReference } from "../../services/agent-client";
import { modelImageCapabilityDescription, type ModelImageCapability } from "../../lib/model-image-capability";
import {
  applyExecutionEvent,
  createInitialExecutionState,
  getMessageExecutionSummary,
  hasMeaningfulExecutionTrace,
  summarizeExecutionState,
  type AgentExecutionState,
} from "../agent-visualizer/execution-state";
import { useProposalReview } from "./ProposalReviewPrimitive";
import type { useCompanionStorageAndTasks } from "./useCompanionStorageAndTasks";
import { useCompanionIntakeWorkflow } from "./useCompanionIntakeWorkflow";
import { AgentStorageConflict } from "../../lib/betterme-agent/storage";
import { buildCompanionTaskGuidance } from "../../lib/agent-guidance";
import type { useAgentTaskRuntime } from "../../lib/agent-task-runtime";
import { agentBaseLabel, type useAgentRouting } from "../../lib/agent-routing";
import { isJobSearchRequest } from "../../lib/job-search-intent";
import type { ImportedIntakeSignal } from "../AgentCompanion";

type TranslateFn = (zh: string, en: string) => string;

export interface UseCompanionChatSessionArgs {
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
  chatMessages: ChatMessage[];
  setChatMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  chatDraft: string;
  setChatDraft: Dispatch<SetStateAction<string>>;
  chatReferences: ResumeTextReference[];
  setChatReferences: Dispatch<SetStateAction<ResumeTextReference[]>>;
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
}: UseCompanionChatSessionArgs) {
  const { agent, agentSnapshot, agentStorageAlert, storageBannerRef, setTaskGuidance, taskBannerRef, syncedTaskHistoryRef } = storageAndTasks;
  const selection = agentSnapshot?.data.selection;
  const account = !routing?.enabled && selection?.kind === "chatgpt";
  const accountReady = agentSnapshot?.chatGptReady ?? false;

  const [shareAgentMemory, setShareAgentMemory] = useState(false);
  const [shareResumeContext, setShareResumeContext] = useState(false);
  const [chatAttachmentError, setChatAttachmentError] = useState("");
  const [readingChatAttachments, setReadingChatAttachments] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [liveExecutionState, setLiveExecutionState] = useState<AgentExecutionState | null>(null);
  const liveExecutionRef = useRef<AgentExecutionState | null>(null);
  const [postRunSummaries, setPostRunSummaries] = useState<Record<string, AgentExecutionSummary>>({});
  const [chatNotice, setChatNotice] = useState(
    initialPending ? "上次请求已中断，问题和已完成的对话已保留；请核对后手动重试，未自动重发。" : "",
  );
  const [typingReplyId, setTypingReplyId] = useState<string | null>(null);
  const [chatError, setChatError] = useState("");
  const [copiedActionId, setCopiedActionId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [submittedClarifications, setSubmittedClarifications] = useState<Record<string, string>>({});

  const agentTask = useRef<string | undefined>(undefined);
  const chatAbortRef = useRef<AbortController | null>(null);
  const kernelChatId = useRef<string | undefined>(undefined);
  const pendingChatRef = useRef<ChatMessage | null>(null);
  const sendRefactorProxyRef = useRef<(prompt: string) => void>(() => {});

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
    onSendRefactorPrompt: (p) => sendRefactorProxyRef.current(p),
    t,
  });

  useEffect(() => {
    setShareAgentMemory(false);
  }, [llmConfig.provider, llmConfig.baseUrl, llmConfig.model, llmConfig.apiKey, selection?.kind, selection?.profileId, selection?.model]);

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
      options?: { authorizeResumeShare?: boolean; harvestedProjectsOverride?: HarvestedProjectEvidence[] },
    ): Promise<boolean> => {
      const references = customPrompt ? [] : chatReferences;
      const attachments = customPrompt ? [] : chatAttachments;
      const typedText = customPrompt ?? chatDraft;
      const textToSend = typedText.trim()
        ? typedText
        : references.length
          ? t("请结合引用的简历内容帮我分析。", "Please analyze the quoted resume text.")
          : "";
      if ((!textToSend && references.length === 0 && attachments.length === 0) || chatLoading || chatAbortRef.current || readingChatAttachments) {
        return false;
      }

      const effectiveShareResume = shareResumeContext || Boolean(options?.authorizeResumeShare);
      if (onOpenJobSearch && !references.length && !attachments.length && isJobSearchRequest(textToSend)) {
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
        if (customPrompt) setChatDraft((current) => current || textToSend);
        storageBannerRef.current?.focus();
        return false;
      }
      const userMessage: ChatMessage = {
        id: `companion-user-${Date.now()}`,
        role: "user",
        content: textToSend,
        ...(attachments.length ? { attachments } : {}),
        ...(references.length ? { references } : {}),
        createdAt: new Date().toISOString(),
      };
      if (account && !accountReady) { setChatError("请先完成 ChatGPT 授权并选择模型；未改用当前 API 配置。"); return false; }
      if (routing?.blocked) { setChatError("本账号底座状态尚未确认；请刷新模型与工具。未使用旧 API 配置补发。"); return false; }
      if (routing?.enabled && attachments.length) { setChatAttachmentError("当前原生底座适配仅支持文本；请移除图片后发送，不会悄悄丢弃图片或改用付费 API。"); return false; }
      if (account && attachments.length) { setChatAttachmentError("当前账号通道仅接入文本对话，请移除图片后发送；不会回退到其他 API。"); return false; }
      if (attachments.length && imageCapability === "unsupported") {
        setChatAttachmentError(modelImageCapabilityDescription(imageCapability, t));
        return false;
      }
      const history = syncedTaskHistoryRef.current
        ? syncedTaskHistoryRef.current.messages
        : agent
          ? agent
              .reusableCompanionHistory(shareAgentMemory, effectiveShareResume)
              .map((msg) => chatMessages.find((item) => item.id === msg.id) ?? { id: msg.id, role: msg.role === "user" ? ("user" as const) : ("assistant" as const), content: msg.text })
          : chatMessages;
      const requestMessages = chatMessagesForRequest([...history, userMessage]);
      const controller = new AbortController();
      chatAbortRef.current = controller;
      kernelChatId.current = undefined;
      pendingChatRef.current = userMessage;
      saveRecoveryField("pending", true);
      chatAutoScrollRef.current = true;
      setChatMessages([...chatMessages, userMessage]);
      if (!customPrompt) {
        setChatDraft("");
        setChatReferences([]);
        setChatAttachmentError("");
      }
      const initialExecState = createInitialExecutionState({
        phase: "thinking",
        startedAtMs: Date.now(),
        model: taskRuntime.label,
        ...(activeEffort ? { effort: activeEffort } : {}),
      });
      liveExecutionRef.current = initialExecState;
      setLiveExecutionState(initialExecState);
      setChatError("");
      setTaskGuidance(null);
      setChatNotice("");
      setChatLoading(true);

      try {
        const taskId = crypto.randomUUID();
        agentTask.current = taskId;
        const messageIds: { input: string; reply?: string } = { input: userMessage.id };
        const produce = async (signal: AbortSignal, sharedText = ""): Promise<ChatMessage> => {
          taskRuntime.assertSelected();
          const resumeEditContext =
            effectiveShareResume && factBase && resumeView ? createResumeAgentContext(factBase, resumeView, resume ?? undefined) : undefined;
          const effectiveProjects = options?.harvestedProjectsOverride ?? workflow.mountedProjects;
          const reply = await sendChat({
            messages: requestMessages,
            llmConfig,
            signal,
            workspaceKey: `companion:${workspaceKey}`,
            rootScopeKey: agent?.workspaceKey ?? workspaceKey,
            runtime: taskRuntime.runtime,
            preferredRuntimeId: taskRuntime.preferredRuntimeId,
            onTask: (task) => { kernelChatId.current = task.id; },
            onExecutionEvent: (execEvent) => {
              if (signal.aborted || chatAbortRef.current !== controller) return;
              const next = applyExecutionEvent(liveExecutionRef.current ?? initialExecState, execEvent);
              liveExecutionRef.current = next;
              setLiveExecutionState(next);
            },
            context:
              sharedText || effectiveShareResume || effectiveProjects.length > 0
                ? {
                    ...(sharedText ? { sharedMemory: sharedText } : {}),
                    ...(effectiveShareResume ? { resumeSummary: createCompanionResumeSummary(resume) } : {}),
                    ...(resumeEditContext ? { resumeEditContext } : {}),
                    ...(effectiveProjects.length > 0 ? { harvestedProjects: effectiveProjects } : {}),
                  }
                : undefined,
          });
          signal.throwIfAborted();
          taskRuntime.assertSelected();
          return reply;
        };
        const reply = agent
          ? await agent.run(
              {
                id: taskId,
                origin: "companion",
                label: "Agent 伴侣对话",
                input: [textToSend, ...references.map((ref) => `引用：${ref.text}`)].join("\n"),
                destination: routing?.enabled
                  ? agentBaseLabel(routing.policy)
                  : selection?.kind === "antigravity" || selection?.kind === "native"
                    ? taskRuntime.label
                    : account
                      ? `ChatGPT · ${selection?.model}`
                      : `${llmConfig.provider} · ${llmConfig.model}`,
                shareMemories: shareAgentMemory,
                resumeShared: effectiveShareResume,
                messageIds,
              },
              async (signal, shared) => {
                const result = await produce(AbortSignal.any([signal, controller.signal]), shared.text);
                messageIds.reply = result.id;
                return result;
              },
              (value) => value.content,
            )
          : await produce(controller.signal);
        if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
        const accumulatedExec = liveExecutionRef.current;
        if (accumulatedExec && hasMeaningfulExecutionTrace(accumulatedExec) && !getMessageExecutionSummary(reply.meta)) {
          setPostRunSummaries((prev) => ({ ...prev, [reply.id]: summarizeExecutionState(accumulatedExec) }));
        }
        syncedTaskHistoryRef.current = null;
        setTaskGuidance(null);
        setChatMessages((current) => [...current, reply]);
        if (!customPrompt) setChatAttachments([]);
        setTypingReplyId(reply.id);
        const refactorCard = reply.actions?.find((card) => card.type === "resume_refactor_plan" && card.title && card.modules?.length);
        const briefingCard = reply.actions?.find((card) => card.type === "strategy_briefing" && card.title && card.executiveSummary && card.anchors?.length);
        if (refactorCard && refactorCard.type === "resume_refactor_plan") {
          workflow.setActiveRefactorPlan({ title: refactorCard.title!, subtitle: refactorCard.subtitle, targetPageBudget: refactorCard.targetPageBudget ?? 2, headlineProposal: refactorCard.headlineProposal, modules: refactorCard.modules! });
        } else if (briefingCard && briefingCard.type === "strategy_briefing") {
          workflow.setActiveBriefing({ title: briefingCard.title!, subtitle: briefingCard.subtitle, executiveSummary: briefingCard.executiveSummary!, anchors: briefingCard.anchors!, riskChecklist: briefingCard.riskChecklist, bilingualScripts: briefingCard.bilingualScripts, pathMatrix: briefingCard.pathMatrix, resumeRefactor: briefingCard.resumeRefactor, phases: briefingCard.phases });
        }
        pendingChatRef.current = null;
        saveRecoveryField("pending", false);
        return true;
      } catch (error) {
        if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
        const latestSnapshot = agent?.getSnapshot();
        const isStorageFailure = Boolean(latestSnapshot?.storageIssue || latestSnapshot?.error || error instanceof AgentStorageConflict || (error instanceof Error && /另一窗口/.test(error.message)));
        if (isStorageFailure) {
          setChatMessages((current) => current.filter((item) => item.id !== userMessage.id));
          setChatDraft((current) => current || textToSend);
          setChatReferences((current) => (current.length ? current : references));
          setChatError("");
          setTaskGuidance(null);
          pendingChatRef.current = null;
          saveRecoveryField("pending", false);
          queueMicrotask(() => storageBannerRef.current?.focus());
          return false;
        }
        const guidance = buildCompanionTaskGuidance(error, t);
        if (guidance) {
          setChatMessages((current) => current.filter((item) => item.id !== userMessage.id));
          setChatDraft((current) => current || textToSend);
          setChatReferences((current) => (current.length ? current : references));
          setChatError("");
          setTaskGuidance(guidance);
          pendingChatRef.current = null;
          saveRecoveryField("pending", false);
          queueMicrotask(() => taskBannerRef.current?.focus());
          return false;
        }
        const message = error instanceof Error ? error.message : t("对话服务暂时不可用，请检查模型配置后重试。", "Chat is temporarily unavailable. Check model settings and try again.");
        setChatError(message);
        if (!customPrompt) {
          setChatDraft((current) => current || typedText);
          setChatReferences((current) => (current.length ? current : references));
        }
        setChatMessages((current) => [...current, { id: `companion-error-${Date.now()}`, role: "assistant", content: `⚠️ ${message}`, createdAt: new Date().toISOString() }]);
        pendingChatRef.current = null;
        saveRecoveryField("pending", false);
        return false;
      } finally {
        if (chatAbortRef.current === controller) {
          chatAbortRef.current = null;
          agentTask.current = undefined;
          liveExecutionRef.current = null;
          setLiveExecutionState(null);
          setChatLoading(false);
        }
      }
    },
    [account, accountReady, activeEffort, agent, agentSnapshot, agentStorageAlert, chatAttachments, chatAutoScrollRef, chatDraft, chatLoading, chatMessages, chatReferences, factBase, imageCapability, llmConfig, onOpenJobSearch, readingChatAttachments, resume, resumeView, routing, saveRecoveryField, selection, sendChat, setChatAttachments, setChatDraft, setChatMessages, setChatReferences, setOpen, setTaskGuidance, shareAgentMemory, shareResumeContext, storageBannerRef, syncedTaskHistoryRef, t, taskBannerRef, taskRuntime, workflow, workspaceKey],
  );

  sendRefactorProxyRef.current = (p) => void handleSendChat(p, { authorizeResumeShare: true });

  const handleStartNewChat = useCallback(
    (preserveDraft = true) => {
      if (chatLoading) return;
      agent?.archiveCompanionHistory();
      syncedTaskHistoryRef.current = null;
      setChatMessages([]);
      setPostRunSummaries({});
      setTaskGuidance(null);
      setChatError("");
      workflow.resetWorkflowOverlays();
      proposalReview.reset();
      if (!preserveDraft) {
        setChatDraft("");
        setChatReferences([]);
        setChatAttachments([]);
      }
      setChatNotice(t("已开启新对话（旧记录保留在「共识与进度 → 对话历史」）。当前草稿已保留，可直接发送。", "Started a new chat (previous turns remain in Shared Memory → History). Your draft is preserved and ready to send."));
      queueMicrotask(() => chatComposerRef.current?.focus());
    },
    [agent, chatComposerRef, chatLoading, proposalReview, setChatAttachments, setChatDraft, setChatMessages, setChatReferences, setTaskGuidance, syncedTaskHistoryRef, t, workflow],
  );

  const handleStopChat = useCallback(() => {
    const controller = chatAbortRef.current;
    if (!controller) return;
    chatAbortRef.current = null;
    controller.abort();
    if (kernelChatId.current) void pauseAgentChatTask(kernelChatId.current).catch((err) => setChatNotice(err instanceof Error ? err.message : "停止结果尚未确认，请读取任务。"));
    if (agent && agentTask.current) void agent.stop(agentTask.current);
    const pending = pendingChatRef.current;
    pendingChatRef.current = null;
    saveRecoveryField("pending", false);
    if (pending) {
      setChatMessages((current) => current.filter((message) => message.id !== pending.id));
      setChatDraft((current) => current || pending.content);
      setChatReferences((current) => (current.length ? current : pending.references ?? []));
    }
    setChatError("");
    setChatNotice(t("已停止。修改问题后可以重新发送。", "Stopped. Edit your question and send it again."));
    liveExecutionRef.current = null;
    setLiveExecutionState(null);
    setChatLoading(false);
    queueMicrotask(() => chatComposerRef.current?.focus());
  }, [agent, chatComposerRef, saveRecoveryField, setChatDraft, setChatMessages, setChatReferences, t]);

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
    chatNotice,
    setChatNotice,
    typingReplyId,
    chatError,
    setChatError,
    copiedActionId,
    submittedClarifications,
    setSubmittedClarifications,
    proposalReview,
    handleCopyAction,
    handleSendChat,
    handleStartNewChat,
    handleStopChat,
    handleAddChatImages,
    finishReplyTyping,
    handleQuotaSwitched,
  };
}
