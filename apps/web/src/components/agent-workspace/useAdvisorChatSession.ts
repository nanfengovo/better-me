import { useLiveExecutionState } from "./useLiveExecutionState";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { LlmConfig } from "@better-me/core";
import type { AgentExecutionSummary, ResumeEditContext, ResumeProposalTarget } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { readChatImage, chatImageErrorMessage, MAX_CHAT_IMAGES, type ChatImageAttachment } from "../../lib/chat-images";
import { findResumeContextSource } from "../../lib/resume-agent-context";
import { triggerAgentGuide } from "../../lib/agent-guide";
import { isJobSearchRequest } from "../../lib/job-search-intent";
import { isCareerTailoringRequest } from "../../lib/career-task-intent";
import { modelImageCapabilityDescription, type ModelImageCapability } from "../../lib/model-image-capability";
import { resolveSessionRootScopeKey, resolveSessionWorkspaceKey } from "../../lib/advisor-recovery";
import { announceActiveSessionScope } from "../../services/agent-task-scope";
import {
  sendAgentChat,
  pauseAgentChatTask,
  chatMessagesForRequest,
  type ChatMessage,
  type ResumeTextReference,
} from "../../services/agent-client";
import type { ChatGptClient } from "../../services/chatgpt-client";
import { notifyAntigravityStateChanged, type AntigravityAcpClient } from "../../services/acp-client";
import { extractTaskClientError } from "../../lib/agent-guidance";
import type { NativeAccountsClient } from "../../services/native-accounts-client";
import type { DrawerJobContext } from "../JdMatchDrawer";
import {
  createInitialExecutionState,
  getMessageExecutionSummary,
  hasMeaningfulExecutionTrace,
  summarizeExecutionState,
} from "../agent-visualizer/execution-state";
import { useProposalReview } from "./ProposalReviewPrimitive";
import type { StrategyBriefingData } from "./StrategyBriefingCanvas";
import type { AdvisorChatRowCallbacks } from "./AdvisorChatMessageRow";
import type { useAgentTaskRuntime } from "../../lib/agent-task-runtime";
import type { useAgentRouting } from "../../lib/agent-routing";
import { isResumeSkillRadarRequest } from "../../lib/resume-skill-radar";

export const DEFAULT_VISIBLE_CHAT_MESSAGES = 24;

export interface UseAdvisorChatSessionArgs {
  workspaceKey: string;
  agentWorkspaceKey?: string;
  activeThreadId?: string;
  onStartNewThread?: () => void;
  jobKey: string;
  currentJob: DrawerJobContext | null;
  llmConfig: LlmConfig;
  sendChat: typeof sendAgentChat;
  taskRuntime: ReturnType<typeof useAgentTaskRuntime>;
  chatRouting: ReturnType<typeof useAgentRouting>;
  imageCapability: ModelImageCapability;
  resumeEditContext?: ResumeEditContext;
  onApplyResumeProposal?: (proposal: { targetRef: ResumeProposalTarget; originalText: string; proposedText: string }) => Promise<{ ok: boolean; message?: string }>;
  hasCareerTaskConfig: boolean;
  openCareerTask: (objective?: string) => void;
  onOpenJobSearch?: (message?: string) => void;
  leftViewMode: "jd" | "chat";
  showLeftPage: (next: "jd" | "chat") => void;
  setRightPaneOpen: (open: boolean) => void;
  liveContext: RefObject<{ jobKey: string; matchKey: string | undefined; mounted: boolean }>;
  messages: ChatMessage[];
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  inputMessage: string;
  setInputMessage: Dispatch<SetStateAction<string>>;
  pendingAttachments: ChatImageAttachment[];
  setPendingAttachments: Dispatch<SetStateAction<ChatImageAttachment[]>>;
  pendingReferences: ResumeTextReference[];
  setPendingReferences: Dispatch<SetStateAction<ResumeTextReference[]>>;
  setPendingChatId: (id: string | undefined) => void;
  chatComposerRef: RefObject<HTMLTextAreaElement | null>;
  composerDeckRef: RefObject<HTMLDivElement | null>;
  chatEndRef: RefObject<HTMLDivElement | null>;
  chatGptClient?: ChatGptClient;
  acpClient?: AntigravityAcpClient;
  nativeAccountsClient?: NativeAccountsClient;
  t: UiTranslator;
}

export function useAdvisorChatSession({
  workspaceKey,
  agentWorkspaceKey,
  activeThreadId,
  onStartNewThread,
  jobKey,
  currentJob,
  llmConfig,
  sendChat,
  taskRuntime,
  chatRouting,
  imageCapability,
  resumeEditContext,
  onApplyResumeProposal,
  hasCareerTaskConfig,
  openCareerTask,
  onOpenJobSearch,
  leftViewMode,
  showLeftPage,
  setRightPaneOpen,
  liveContext,
  messages,
  setMessages,
  inputMessage,
  setInputMessage,
  pendingAttachments,
  setPendingAttachments,
  pendingReferences,
  setPendingReferences,
  setPendingChatId,
  chatComposerRef,
  composerDeckRef,
  chatEndRef,
  chatGptClient,
  acpClient,
  nativeAccountsClient,
  t,
}: UseAdvisorChatSessionArgs) {
  const [shareResumeForEditing, setShareResumeForEditing] = useState(false);
  const [submittedClarifications, setSubmittedClarifications] = useState<Record<string, string>>({});
  const [resumeShareRequestStates, setResumeShareRequestStates] = useState<Record<string, "approved" | "dismissed">>({});
  const [visibleChatLimit, setVisibleChatLimit] = useState(DEFAULT_VISIBLE_CHAT_MESSAGES);
  const [selectedBriefing, setSelectedBriefing] = useState<StrategyBriefingData | null>(null);
  const [strategyCanvasDismissed, setStrategyCanvasDismissed] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const { liveExecutionState, liveExecutionRef, setLiveExecutionState, appendExecutionEvent } = useLiveExecutionState();
  const [postRunSummaries, setPostRunSummaries] = useState<Record<string, AgentExecutionSummary>>({});
  const [chatNotice, setChatNotice] = useState("");
  const chatAbortRef = useRef<AbortController | null>(null);
  const kernelChatId = useRef<string | undefined>(undefined);
  const pendingChatRef = useRef<ChatMessage | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const chatImageRead = useRef(false);
  const [readingChatImages, setReadingChatImages] = useState(false);

  useEffect(() => {
    setVisibleChatLimit(DEFAULT_VISIBLE_CHAT_MESSAGES);
  }, [jobKey]);

  useEffect(
    () => () => {
      chatAbortRef.current?.abort();
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (leftViewMode !== "jd") {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, leftViewMode, chatEndRef]);

  const latestStrategyBriefing = useMemo<StrategyBriefingData | null>(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg?.role !== "assistant" || !msg.actions?.length) continue;
      for (let j = msg.actions.length - 1; j >= 0; j--) {
        const card = msg.actions[j];
        if (card?.type === "strategy_briefing" && card.title && card.executiveSummary && card.anchors?.length) {
          return {
            title: card.title,
            subtitle: card.subtitle,
            executiveSummary: card.executiveSummary,
            anchors: card.anchors,
            riskChecklist: card.riskChecklist,
            bilingualScripts: card.bilingualScripts,
            pathMatrix: card.pathMatrix,
            resumeRefactor: card.resumeRefactor,
            phases: card.phases,
          };
        }
      }
    }
    return null;
  }, [messages]);

  const activeStrategyBriefing = selectedBriefing ?? latestStrategyBriefing;
  const lastBriefingTitleRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (latestStrategyBriefing?.title && latestStrategyBriefing.title !== lastBriefingTitleRef.current) {
      lastBriefingTitleRef.current = latestStrategyBriefing.title;
      setSelectedBriefing(null);
      setStrategyCanvasDismissed(false);
    }
  }, [latestStrategyBriefing?.title]);

  const lastAssistantMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === "assistant") return messages[i]!.id;
    }
    return undefined;
  }, [messages]);

  const hiddenMessageCount = Math.max(0, messages.length - visibleChatLimit);
  const visibleMessages = useMemo(
    () => (hiddenMessageCount > 0 ? messages.slice(-visibleChatLimit) : messages),
    [messages, hiddenMessageCount, visibleChatLimit],
  );

  const proposalReview = useProposalReview<NonNullable<ChatMessage["actions"]>[number]>({
    verify: (action) => {
      if (
        action.type !== "resume_proposal" ||
        !shareResumeForEditing ||
        !action.sourceVerified ||
        !action.targetRef ||
        !action.originalText ||
        !action.proposedText ||
        !onApplyResumeProposal ||
        !resumeEditContext ||
        findResumeContextSource(resumeEditContext, action.targetRef) !== action.originalText
      ) {
        return t(
          "缺少已核验的原文目标，无法批准写回。请开启简历字段共享后重新生成建议。",
          "No verified source field. Enable resume-field sharing and regenerate the proposal.",
        );
      }
      return null;
    },
    onApply: async (action) =>
      onApplyResumeProposal!({
        targetRef: action.targetRef!,
        originalText: action.originalText!,
        proposedText: action.proposedText!,
      }),
    onApplied: (action) => {
      triggerAgentGuide({
        section: action.targetRef?.kind === "profile_headline" ? "headline" : "experience",
        text: action.proposedText!,
        label: t("已批准 Agent 简历修改", "Approved Agent resume edit"),
        actionType: "applied",
      });
    },
    rejectedMessage: t("已拒绝；简历未修改。", "Rejected. The resume was not changed."),
    approvedMessage: t("已批准并提交到简历保存流程。", "Approved and submitted to the resume save flow."),
    conflictMessage: t("原文已变化，未写入。请重新读取后生成建议。", "The source changed; nothing was written. Refresh the context and regenerate."),
    errorMessage: t("简历修改未能保存。", "Could not save the resume edit."),
  });

  const openComposerModelPicker = useCallback(() => {
    composerDeckRef.current?.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")?.click();
  }, [composerDeckRef]);

  const handleQuotaSwitched = useCallback(
    (summary: string) => {
      setChatNotice(t(`已切换至 ${summary}，请核对草稿后按发送重试`, `Switched to ${summary}. Review your draft and press Send to retry.`));
      queueMicrotask(() => chatComposerRef.current?.focus());
    },
    [chatComposerRef, t],
  );

  const leaveJobConversation = useCallback(() => {
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    pendingChatRef.current = null;
    kernelChatId.current = undefined;

    setLiveExecutionState(null);
    setPostRunSummaries({});
    setChatLoading(false);
    setChatNotice("");
    setAttachmentError(null);
    setShareResumeForEditing(false);
    proposalReview.reset();
    setSubmittedClarifications({});
    setResumeShareRequestStates({});
    setSelectedBriefing(null);
    setStrategyCanvasDismissed(false);
  }, [proposalReview, setLiveExecutionState]);

  const handleChatImageSelection = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!files.length) return;
    if (chatImageRead.current) {
      setAttachmentError(t("正在读取上一批图片；本批未附加，请稍后重新选择。", "The previous images are still being read. This batch was not attached; choose it again shortly."));
      return;
    }
    setAttachmentError(null);
    const room = Math.max(0, MAX_CHAT_IMAGES - pendingAttachments.length);
    if (files.length > room) {
      setAttachmentError(t("一条消息最多附加 3 张图片；本批未附加，请重新选择。", "Up to 3 images per message. This batch was not attached; choose it again."));
      return;
    }
    chatImageRead.current = true;
    setReadingChatImages(true);
    try {
      const prepared = await Promise.all(files.map(readChatImage));
      if (liveContext.current.mounted && liveContext.current.jobKey === jobKey) setPendingAttachments((previous) => [...previous, ...prepared]);
    } catch (error) {
      if (liveContext.current.mounted && liveContext.current.jobKey === jobKey) setAttachmentError(chatImageErrorMessage(error, t));
    } finally {
      chatImageRead.current = false;
      setReadingChatImages(false);
    }
  };

  const handleSendMessage = async (
    customText?: string,
    options?: { authorizeResumeShare?: boolean },
  ): Promise<boolean> => {
    if (chatImageRead.current) { setAttachmentError(t("图片尚未读取完成，本轮未发送。", "Images are still being read. Nothing was sent.")); return false; }
    const selectedAttachments = customText ? [] : pendingAttachments;
    if (selectedAttachments.length && taskRuntime.runtime.kind === "chatgpt") {
      setAttachmentError("当前 ChatGPT 账号任务只支持文字；图片仍保留，本轮未发送。");
      return false;
    }
    if (selectedAttachments.length && imageCapability === "unsupported") {
      setAttachmentError(modelImageCapabilityDescription(imageCapability, t));
      return false;
    }
    const selectedReferences = pendingReferences;
    const typedText = customText ?? inputMessage;
    const textToSend = typedText.trim()
      ? typedText
      : selectedAttachments.length
        ? t("请帮我分析这张图片。", "Please analyze the attached image.")
        : selectedReferences.length
          ? t("请结合引用的简历内容帮我分析。", "Please analyze the quoted resume text.")
          : "";
    if ((!textToSend && selectedAttachments.length === 0 && selectedReferences.length === 0) || chatLoading || chatAbortRef.current) return false;

    const effectiveShareResume = shareResumeForEditing || Boolean(options?.authorizeResumeShare);
    if (options?.authorizeResumeShare && !shareResumeForEditing) {
      setShareResumeForEditing(true);
    }
    if (!effectiveShareResume && !selectedAttachments.length && !selectedReferences.length && isResumeSkillRadarRequest(textToSend)) {
      if (leftViewMode === "jd") showLeftPage("chat");
      setChatNotice(t("授权当前简历后，可继续发送这条绘图请求。", "Share the current resume to send this chart request."));
      if (customText) setInputMessage(current => current || textToSend);
      return false;
    }
    if (onOpenJobSearch && !selectedAttachments.length && !selectedReferences.length && isJobSearchRequest(textToSend)) {
      onOpenJobSearch(textToSend);
      if (!customText) setInputMessage("");
      return true;
    }
    if (leftViewMode === "jd") showLeftPage("chat");

    const userMsg: ChatMessage = {
      id: `msg-user-${Date.now()}`,
      role: "user",
      content: textToSend,
      ...(selectedAttachments.length ? { attachments: selectedAttachments } : {}),
      ...(selectedReferences.length ? { references: selectedReferences } : {}),
      createdAt: new Date().toISOString(),
    };

    if (hasCareerTaskConfig && isCareerTailoringRequest(textToSend)) {
      openCareerTask(textToSend);
      setMessages((prev) => [...prev, userMsg, { id: `task-consent-${Date.now()}`, role: "assistant", content: t("已打开岗位定制任务。请先确认底座、材料范围和预算；尚未发送模型请求，也未保存或投递。", "The tailoring task is ready for your runtime, material and budget consent. No model request, save or submission has occurred.") }]);
      if (!customText) setInputMessage("");
      return true;
    }

    const controller = new AbortController();
    chatAbortRef.current = controller;
    kernelChatId.current = undefined;
    pendingChatRef.current = userMsg;
    setPendingChatId(userMsg.id);
    setMessages((prev) => [...prev, userMsg]);
    if (!customText) {
      setInputMessage("");
      setPendingAttachments([]);
      setPendingReferences([]);
      setAttachmentError(null);
    }
    const activeEffort =
      taskRuntime.runtime.kind === "antigravity" || taskRuntime.runtime.kind === "native"
        ? taskRuntime.runtime.effort
        : taskRuntime.runtime.kind === "model"
          ? taskRuntime.runtime.modelSettings.reasoningEffort
          : undefined;
    const initialExecState = createInitialExecutionState({
      phase: "thinking",
      startedAtMs: Date.now(),
      model: taskRuntime.label,
      ...(taskRuntime.runtime.kind === "model" && taskRuntime.runtime.modelSettings.provider === "ollama" ? { providerLabel: "Ollama" } : {}),
      ...(activeEffort ? { effort: activeEffort } : {}),
    });

    setLiveExecutionState(initialExecState);
    setChatLoading(true);
    setChatNotice("");

    try {
      if (chatRouting?.blocked) throw new Error("底座状态尚未确认；未使用旧 API 配置补发。");
      taskRuntime.assertSelected();
      const baseScopeKey = agentWorkspaceKey ?? workspaceKey;
      const reply = await sendChat({
        workspaceKey: resolveSessionWorkspaceKey(`advisor:${workspaceKey}:${jobKey}`, activeThreadId),
        rootScopeKey: resolveSessionRootScopeKey(baseScopeKey, activeThreadId),
        runtime: taskRuntime.runtime,
        preferredRuntimeId: taskRuntime.preferredRuntimeId,
        onTask: (task) => { if (chatAbortRef.current === controller) kernelChatId.current = task.id; },
        onExecutionEvent: (execEvent) => {
          if (controller.signal.aborted || chatAbortRef.current !== controller) return;
          appendExecutionEvent(execEvent);
        },
        messages: chatMessagesForRequest([...messages, userMsg]),
        llmConfig,
        signal: controller.signal,
        allowContextUpdate: true,
        context: {
          currentJob: currentJob ? { title: currentJob.title, company: currentJob.company, location: currentJob.location, description: currentJob.description } : undefined,
          resumeEditContext: effectiveShareResume ? resumeEditContext : undefined,
          workspaceSignals: { referenceDate: new Date().toISOString().slice(0, 10) },
        },
      });
      if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
      taskRuntime.assertSelected();
      const accumulatedExec = liveExecutionRef.current;
      if (accumulatedExec && hasMeaningfulExecutionTrace(accumulatedExec) && !getMessageExecutionSummary(reply.meta)) {
        setPostRunSummaries((prev) => ({ ...prev, [reply.id]: summarizeExecutionState(accumulatedExec) }));
      }
      setMessages((prev) => [...prev, reply]);
      pendingChatRef.current = null;
      setPendingChatId(undefined);
      return true;
    } catch (err) {
      if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
      if (extractTaskClientError(err)?.code === "antigravity_auth_required") {
        notifyAntigravityStateChanged();
      }
      const errMessage = err instanceof Error ? err.message : "";
      if (!customText) {
        setInputMessage((current) => current || typedText);
        setPendingReferences((current) => (current.length ? current : selectedReferences));
        setPendingAttachments((current) => (current.length ? current : selectedAttachments));
      } else if (/输入保留/.test(errMessage)) {
        setInputMessage((current) => current || customText);
      }
      setMessages((prev) => [
        ...prev,
        { id: `msg-err-${Date.now()}`, role: "assistant", content: err instanceof Error ? `⚠️ ${err.message}` : t("抱歉，对话服务出现异常，请检查 AI 配置。", "Sorry, chat service failed. Check AI configuration.") },
      ]);
      pendingChatRef.current = null;
      setPendingChatId(undefined);
      return false;
    } finally {
      if (chatAbortRef.current === controller) {
        chatAbortRef.current = null;

        setLiveExecutionState(null);
        setChatLoading(false);
      }
    }
  };

  const handleStopChat = () => {
    const controller = chatAbortRef.current;
    if (!controller) return;
    chatAbortRef.current = null;
    controller.abort();
    if (kernelChatId.current) void pauseAgentChatTask(kernelChatId.current).catch((error) => setChatNotice(error instanceof Error ? error.message : "停止结果尚未确认，请读取任务。"));
    const pending = pendingChatRef.current;
    pendingChatRef.current = null;
    setPendingChatId(undefined);
    if (pending) {
      setMessages((current) => current.filter((message) => message.id !== pending.id));
      setInputMessage((current) => (current.trim() ? current : pending.content));
      setPendingReferences((current) => (current.length ? current : pending.references ?? []));
      setPendingAttachments((current) => (current.length ? current : pending.attachments ?? []));
    }
    setChatNotice(t("已停止。修改问题后可以重新发送。", "Stopped. Edit your question and send it again."));

    setLiveExecutionState(null);
    setChatLoading(false);
    queueMicrotask(() => chatComposerRef.current?.focus());
  };

  const handleCopy = (text: string, id: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 2000);
  };

  const setSubmittedClarification = useCallback((key: string, formattedAnswer: string) => {
    setSubmittedClarifications((prev) => ({ ...prev, [key]: formattedAnswer }));
  }, []);

  const openStrategyBriefing = useCallback(
    (briefing: StrategyBriefingData) => {
      setSelectedBriefing(briefing);
      setStrategyCanvasDismissed(false);
      setRightPaneOpen(true);
    },
    [setRightPaneOpen],
  );

  const baseRootScopeKey = agentWorkspaceKey ?? workspaceKey;
  const resolvedRootScopeKey = resolveSessionRootScopeKey(baseRootScopeKey, activeThreadId);

  useEffect(() => {
    if (messages.length > 0 || activeThreadId) {
      announceActiveSessionScope(baseRootScopeKey, resolvedRootScopeKey);
    }
  }, [baseRootScopeKey, resolvedRootScopeKey, messages.length, activeThreadId]);

  const approveResumeShareRequest = async (cardKey: string, continuePrompt: string) => {
    if (chatLoading || chatAbortRef.current || !resumeEditContext) return;
    setShareResumeForEditing(true);
    setResumeShareRequestStates((prev) => ({ ...prev, [cardKey]: "approved" }));
    await handleSendMessage(continuePrompt, { authorizeResumeShare: true });
  };

  const dismissResumeShareRequest = (cardKey: string) => {
    setResumeShareRequestStates((prev) => ({ ...prev, [cardKey]: "dismissed" }));
  };

  const chatRowCallbacksRef = useRef<AdvisorChatRowCallbacks>({
    handleCopy: () => {},
    handleSendMessage: async () => false,
    decideResumeProposal: async () => {},
    setSubmittedClarification,
    approveResumeShareRequest: async () => {},
    dismissResumeShareRequest: () => {},
    openStrategyBriefing,
    chatGptClient,
    acpClient,
    nativeAccountsClient,
    handleQuotaSwitched,
    openComposerModelPicker,
    rootScopeKey: resolvedRootScopeKey,
    retrySendDraft: async () => false,
    startNewThread: onStartNewThread,
  });
  chatRowCallbacksRef.current = {
    handleCopy,
    handleSendMessage,
    decideResumeProposal: proposalReview.decide,
    setSubmittedClarification,
    approveResumeShareRequest,
    dismissResumeShareRequest,
    openStrategyBriefing,
    chatGptClient,
    acpClient,
    nativeAccountsClient,
    handleQuotaSwitched,
    openComposerModelPicker,
    rootScopeKey: resolvedRootScopeKey,
    retrySendDraft: () => handleSendMessage(),
    startNewThread: onStartNewThread,
  };

  return {
    setChatNotice,
    resolvedRootScopeKey,
    shareResumeForEditing,
    setShareResumeForEditing,
    resumeProposalStates: proposalReview.states,
    submittedClarifications,
    resumeShareRequestStates,
    visibleMessages,
    hiddenMessageCount,
    showMoreMessages: () => setVisibleChatLimit((prev) => prev + DEFAULT_VISIBLE_CHAT_MESSAGES),
    lastAssistantMessageId,
    selectedBriefing,
    setSelectedBriefing,
    strategyCanvasDismissed,
    setStrategyCanvasDismissed,
    activeStrategyBriefing,
    chatLoading,
    liveExecutionState,
    postRunSummaries,
    chatNotice,
    copiedId,
    attachmentError,
    readingChatImages,
    handleChatImageSelection,
    handleSendMessage,
    handleStopChat,
    handleCopy,
    leaveJobConversation,
    chatRowCallbacksRef,
  };
}
