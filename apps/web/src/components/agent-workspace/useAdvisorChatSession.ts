import { adoptProgressiveReplyState } from "../../lib/reply-block-state";
import { useLiveExecutionState } from "./useLiveExecutionState";
import { useChatInvestigation } from "./useChatInvestigation";
import { investigationForMessage } from "../../services/chat-investigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { LlmConfig } from "@better-me/core";
import { type AgentExecutionSummary, type ResumeEditContext, type ResumeProposalTarget } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { readChatImage, chatImageErrorMessage, MAX_CHAT_IMAGES, type ChatImageAttachment } from "../../lib/chat-images";
import { findResumeContextSource } from "../../lib/resume-agent-context";
import { triggerAgentGuide } from "../../lib/agent-guide";
import { executePhoneJobSearch, routeJobSearch } from "../../lib/phone-job-search";
import { isCareerTailoringRequest } from "../../lib/career-task-intent";
import { modelImageCapabilityDescription, type ModelImageCapability } from "../../lib/model-image-capability";
import { resolveSessionRootScopeKey, resolveSessionWorkspaceKey } from "../../lib/advisor-recovery";
import { announceActiveSessionScope } from "../../services/agent-task-scope";
import {
  sendAgentChat,
  pauseAgentChatTask,
  chatMessagesForRequest,
  continuedAction,
  hasInterviewBriefing,
  strategyBriefingData,
  referenceOnlyPrompt,
  type ChatMessage,
  type ChatReference,
} from "../../services/agent-client";
import type { ChatGptClient } from "../../services/chatgpt-client";
import { notifyAntigravityStateChanged, type AntigravityAcpClient } from "../../services/acp-client";
import { currentA2uiReply, readSyncedFreeChatTask, restoreCurrentA2ui } from "../../services/free-chat-task-client";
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
  pendingReferences: ChatReference[];
  setPendingReferences: Dispatch<SetStateAction<ChatReference[]>>;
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
        const briefing = strategyBriefingData(msg.actions[j], msg.id, j);
        if (briefing) return briefing;
      }
    }
    return null;
  }, [messages]);

  const activeStrategyBriefing = selectedBriefing ?? latestStrategyBriefing;
  useEffect(() => {
    setSelectedBriefing(null);
    setStrategyCanvasDismissed(false);
  }, [latestStrategyBriefing?.source?.messageId]);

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

  const handleSendMessage: AdvisorChatRowCallbacks["handleSendMessage"] = async (customText, options) => {
    if (chatImageRead.current) { setAttachmentError(t("图片尚未读取完成，本轮未发送。", "Images are still being read. Nothing was sent.")); return false; }
    const a2ui = options?.a2ui;
    if (a2ui) {
      if (!currentA2uiReply(messages.at(-1), options)) {
        setChatNotice(t("请在当前任务的最新回复中确认交互结果。", "Confirm the result on the latest reply of the current task."));
        return false;
      }
      customText = "A2UI";
    }
    const interviewBriefing = options?.interviewBriefing;
    if (interviewBriefing && !hasInterviewBriefing(messages, interviewBriefing)) {
      setChatNotice(t("当前对话中找不到所选方案，请重新打开原策略画布。", "The selected plan is unavailable. Reopen its original strategy canvas."));
      return false;
    }
    const selectedAttachments = customText ? [] : pendingAttachments;
    if (selectedAttachments.length && taskRuntime.runtime.kind === "chatgpt") {
      setAttachmentError("当前 ChatGPT 账号任务只支持文字；图片仍保留，本轮未发送。");
      return false;
    }
    if (selectedAttachments.length && imageCapability === "unsupported") {
      setAttachmentError(modelImageCapabilityDescription(imageCapability, t));
      return false;
    }
    // Historical retries can predate structured briefing references.
    const isolatedFollowUp = Boolean(a2ui || interviewBriefing || options?.replyRetry || options?.requestedAction);
    const selectedReferences = options?.clarificationReply || isolatedFollowUp ? [] : customText
      ? pendingReferences.filter(ref => ref.type === "resume_text")
      : pendingReferences;
    if (selectedReferences.some(ref => ref.type === "assistant_text" &&
      !messages.some(msg => msg.role === "assistant" && !msg.meta?.localInvestigation && msg.id === ref.messageId))) {
      setChatNotice(t("当前对话无法复用此引用。请移除引用，本机项目需重新选择资料。", "Remove the unavailable quote. Select local sources again for another read."));
      return false;
    }
    const typedText = customText ?? inputMessage;
    const textToSend = typedText.trim()
      ? typedText
      : selectedAttachments.length
        ? t("请帮我分析这张图片。", "Please analyze the attached image.")
        : referenceOnlyPrompt(selectedReferences, t);
    if ((!textToSend && selectedAttachments.length === 0 && selectedReferences.length === 0) || chatLoading || chatAbortRef.current) return false;

    const effectiveShareResume = shareResumeForEditing || Boolean(options?.authorizeResumeShare);
    if (options?.authorizeResumeShare && !shareResumeForEditing) {
      setShareResumeForEditing(true);
    }
    if (!a2ui && !options?.clarificationReply && !effectiveShareResume && !selectedAttachments.length && !selectedReferences.length
        && (options?.requestedAction === "visual_artifact" || isResumeSkillRadarRequest(textToSend))) {
      if (leftViewMode === "jd") showLeftPage("chat");
      setChatNotice(t("授权当前简历后，可以发送这条技能图请求。", "Share the current résumé to send this skills chart request."));
      if (customText && !isolatedFollowUp) setInputMessage(current => current || textToSend);
      return false;
    }
    const includeFolders = customText === undefined && investigation.selected.length > 0;
    if (includeFolders && selectedAttachments.length) {
      setChatNotice(t("目录调查暂时只支持文字。请将图片和项目目录分开发送。", "Send images separately. Folder investigation currently supports text only."));
      return false;
    }
    const search = !includeFolders && !isolatedFollowUp && !options?.clarificationReply && !selectedAttachments.length && !selectedReferences.length
      ? routeJobSearch(textToSend, !customText, messages) : undefined;
    if (search === "website" && onOpenJobSearch) {
      onOpenJobSearch(textToSend);
      if (!customText) setInputMessage("");
      return true;
    }
    if (leftViewMode === "jd") showLeftPage("chat");

    const phone = search && search !== "website" ? search : undefined;
    const userMsg: ChatMessage = {
      id: phone ? `phone-chat-${crypto.randomUUID()}` : `msg-user-${Date.now()}`,
      role: "user",
      content: textToSend,
      ...(a2ui ? { submittedA2ui: true } : {}),
      ...(selectedAttachments.length ? { attachments: selectedAttachments } : {}),
      ...(selectedReferences.length ? { references: selectedReferences } : {}),
      ...(interviewBriefing ? { interviewBriefing } : {}),
      ...(options?.requestedAction ? { requestedAction: options.requestedAction } : {}),
      createdAt: new Date().toISOString(),
    };

    if (!includeFolders && !isolatedFollowUp && !options?.clarificationReply && !selectedReferences.length && hasCareerTaskConfig && isCareerTailoringRequest(textToSend)) {
      openCareerTask(textToSend);
      setMessages((prev) => [...prev, userMsg, { id: `task-consent-${Date.now()}`, role: "assistant", content: t("已打开岗位定制任务。请先确认底座、材料范围和预算；尚未发送模型请求，也未保存或投递。", "The tailoring task is ready for your runtime, material and budget consent. No model request, save or submission has occurred.") }]);
      if (!customText) setInputMessage("");
      return true;
    }

    if (messages.some(item => item.meta?.localInvestigation) && (!investigation.binding || investigation.isExternalModel)) {
      setChatNotice(t("本对话含受保护的目录调查回复。继续使用云端模型或切换模型，请新建空白对话并按需重新授权。", "Start a fresh chat before continuing with a cloud model or switching models. Protected folder findings require fresh authorization."));
      return false;
    }
    const turnSources = includeFolders
      ? investigationForMessage(userMsg.id, investigation.selected, investigation.allowComputation, investigation.allowExternalModel)
      : undefined;
    investigation.clear();
    const controller = new AbortController();
    chatAbortRef.current = controller;
    kernelChatId.current = undefined;
    // Only the transport sees the form. Local history and the draft keep no submitted values.
    const outgoing = a2ui ? { ...userMsg, a2ui } : userMsg;
    pendingChatRef.current = outgoing;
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

    setLiveExecutionState(phone ? null : initialExecState);
    setChatLoading(true);
    setChatNotice("");

    try {
      if (phone) {
        const reply = await executePhoneJobSearch(phone, userMsg, messages, controller.signal, t);
        if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
        setMessages(previous => [...previous, reply]);
        pendingChatRef.current = null;
        setPendingChatId(undefined);
        return true;
      }
      if (chatRouting?.blocked) throw new Error("底座状态尚未确认；未使用旧 API 配置补发。");
      taskRuntime.assertSelected();
      const reply = await sendChat({
        workspaceKey: sessionWorkspaceKey,
        rootScopeKey: resolvedRootScopeKey,
        runtime: taskRuntime.runtime,
        preferredRuntimeId: taskRuntime.preferredRuntimeId,
        onTask: (task) => { if (chatAbortRef.current === controller) kernelChatId.current = task.id; },
        onExecutionEvent: (execEvent) => {
          if (controller.signal.aborted || chatAbortRef.current !== controller) return;
          appendExecutionEvent(execEvent);
        },
        messages: chatMessagesForRequest([...messages, outgoing]),
        clarificationReplyTo: options?.clarificationReplyTo,
        llmConfig,
        signal: controller.signal,
        allowContextUpdate: !a2ui,
        context: {
          ...(turnSources ? { investigation: turnSources } : {}),
          currentJob: currentJob ? { title: currentJob.title, company: currentJob.company, location: currentJob.location, description: currentJob.description } : undefined,
          resumeEditContext: effectiveShareResume ? resumeEditContext : undefined,
          workspaceSignals: { referenceDate: new Date().toISOString().slice(0, 10) },
        },
      });
      if (controller.signal.aborted || chatAbortRef.current !== controller) return false;
      taskRuntime.assertSelected();
      const accumulatedExec = liveExecutionRef.current;
        adoptProgressiveReplyState(resolvedRootScopeKey,[...(accumulatedExec?.progressiveBlocks??[]),...(accumulatedExec?.progressiveCompletedBlocks??[])],reply);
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
      } else if (!isolatedFollowUp && /输入保留/.test(errMessage)) {
        setInputMessage((current) => current || customText);
      }
      if (a2ui || options?.clarificationReply || turnSources) {
        setMessages(prev => prev.filter(item => item.id !== userMsg.id));
        setChatNotice(errMessage);
      } else setMessages((prev) => [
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
      if (!pending.a2ui) {
        if (!pending.interviewBriefing) setInputMessage((current) => (current.trim() ? current : pending.content));
        setPendingReferences((current) => (current.length ? current : pending.references ?? []));
        setPendingAttachments((current) => (current.length ? current : pending.attachments ?? []));
      }
    }
    setChatNotice(pending?.a2ui
      ? t("已停止，请核对原任务的交互结果。", "Stopped. Check the result on the original task.")
      : pending?.interviewBriefing
      ? t("已停止。可从原策略画布修改需求后重试。", "Stopped. Reopen the original strategy canvas to edit your request and try again.")
      : t("已停止。修改问题后可以重新发送。", "Stopped. Edit your question and send it again."));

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
  const sessionWorkspaceKey = resolveSessionWorkspaceKey(`advisor:${workspaceKey}:${jobKey}`, activeThreadId);
  const investigation = useChatInvestigation(sessionWorkspaceKey, resolvedRootScopeKey, messages.at(-1)?.id, taskRuntime);

  useEffect(() => {
    if (messages.length > 0 || activeThreadId) {
      announceActiveSessionScope(baseRootScopeKey, resolvedRootScopeKey);
    }
  }, [baseRootScopeKey, resolvedRootScopeKey, messages.length, activeThreadId]);

  const approveResumeShareRequest = async (cardKey: string, continuePrompt: string) => {
    if (chatLoading || chatAbortRef.current || !resumeEditContext) return;
    setShareResumeForEditing(true);
    setResumeShareRequestStates((prev) => ({ ...prev, [cardKey]: "approved" }));
    await handleSendMessage(continuePrompt, {
      authorizeResumeShare: true, requestedAction: continuedAction(messages, cardKey, continuePrompt),
    });
  };

  const dismissResumeShareRequest = (cardKey: string) => {
    setResumeShareRequestStates((prev) => ({ ...prev, [cardKey]: "dismissed" }));
  };

  const restoreA2ui = async (taskId: string, replyId: string) => {
    const current = messages.at(-1);
    if (chatLoading || chatAbortRef.current || current?.id !== replyId || current.meta?.taskId !== taskId) return;
    const controller = new AbortController();
    chatAbortRef.current = controller;
    kernelChatId.current = undefined;
    setChatLoading(true);
    setChatNotice("");
    try {
      const scope = resolveSessionWorkspaceKey(`advisor:${workspaceKey}:${jobKey}`, activeThreadId);
      const task = await readSyncedFreeChatTask(taskId, scope, resolvedRootScopeKey, replyId, controller.signal);
      if (controller.signal.aborted || chatAbortRef.current !== controller) return;
      setMessages(previous => restoreCurrentA2ui(task, previous));
    } catch (error) {
      if (!controller.signal.aborted) setChatNotice(error instanceof Error ? error.message : t("恢复交互界面失败。", "Could not restore the form."));
    } finally {
      if (chatAbortRef.current === controller) {
        chatAbortRef.current = null;
        setChatLoading(false);
      }
    }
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
    restoreA2ui,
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
    investigation,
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
