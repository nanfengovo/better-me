import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { testLlmConnection, type LlmConfig } from "@better-me/core";
import { conversationRunTrace, freeChatAgUiProjection, type AgentChatContext, type FreeChatTask, type TaskAgUiProjection } from "@better-me/agent-contracts";
import { currentPrincipal, identityGenerationSnapshot } from "../../lib/identity";
import type { UiTranslator } from "../../lib/ui-preferences";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { agentStorageIssue } from "../../lib/betterme-agent/storage-issue";
import { buildCompanionTaskGuidance, type CompanionTaskGuidance } from "../../lib/agent-guidance";
import type { useAgentRouting } from "../../lib/agent-routing";
import type { useAgentTaskRuntime } from "../../lib/agent-task-runtime";
import type { ChatMessage } from "../../services/agent-client";
import { defaultFreeChatTaskClient, FreeChatTaskError, matchesSharedResume, readSyncedFreeChatTask, restoreCurrentA2ui } from "../../services/free-chat-task-client";
import { assertTaskScope } from "../../services/agent-task-scope";
import { resolveSessionRootScopeKey, resolveSessionWorkspaceKey, type ChatThreadSnapshot } from "../../lib/advisor-recovery";
import { useConfirmOrFallback } from "../ConfirmationDialog";
import { createInitialExecutionState } from "../agent-visualizer/execution-state";
import { useLiveExecutionState } from "./useLiveExecutionState";
import {
  hydrateSavedCompanionMessages,
  mapFreeChatTaskMessages,
  mergeFreeChatTaskMessages,
  type ProviderCheck,
} from "./companion-helpers";

type ChatTaskGuidance = CompanionTaskGuidance & {
  cardOnly?: true;
  retryFollowUp?: Pick<ChatMessage, "content" | "interviewBriefing" | "requestedAction">;
};

export interface UseCompanionStorageAndTasksOptions {
  workspaceKey: string;
  activeThreadId?: string;
  latestMessageId?: string;
  latestHostTaskId?: string;
  threads?: readonly ChatThreadSnapshot[];
  llmConfig: LlmConfig;
  open: boolean;
  routing: ReturnType<typeof useAgentRouting>;
  taskRuntime: ReturnType<typeof useAgentTaskRuntime>;
  setChatMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setChatDraft: Dispatch<SetStateAction<string>>;
  setChatNotice: Dispatch<SetStateAction<string>>;
  setChatError: Dispatch<SetStateAction<string>>;
  t: UiTranslator;
}

export function useCompanionStorageAndTasks({
  workspaceKey,
  activeThreadId,
  latestMessageId,
  latestHostTaskId,
  threads,
  llmConfig,
  open,
  routing,
  taskRuntime,
  setChatMessages,
  setChatDraft,
  setChatNotice,
  setChatError,
  t,
}: UseCompanionStorageAndTasksOptions) {
  const { agent, snapshot: agentSnapshot } = useBetterMeAgent();
  const sessionScope = resolveSessionRootScopeKey(agent?.workspaceKey ?? workspaceKey, activeThreadId);
  const sessionWorkspace = resolveSessionWorkspaceKey("companion:" + workspaceKey, activeThreadId);
  const currentSession = useRef(sessionWorkspace);
  currentSession.current = sessionWorkspace;
  const account = taskRuntime.runtime.kind === "chatgpt";
  const accountReady = agentSnapshot?.chatGptReady ?? false;
  const confirmAction = useConfirmOrFallback();
  const agentStorageAlert = useMemo(
    () =>
      agentSnapshot?.storageIssue ??
      (agentSnapshot?.error ? agentStorageIssue(new Error(agentSnapshot.error)) : undefined),
    [agentSnapshot?.storageIssue, agentSnapshot?.error],
  );
  const [storageRecovering, setStorageRecovering] = useState(false);
  const [storageExported, setStorageExported] = useState(false);
  const [storageActionError, setStorageActionError] = useState("");
  const storageBannerRef = useRef<HTMLElement>(null);
  const restoreHistory = useCallback(() => {
    if (!agentSnapshot) return;
    // The active acknowledged turn is owned by Host. A local CAS winner may
    // contain unrelated companion entries; appending them here could move the
    // latest message away from the original receipt and prevent reconciliation.
    // Reload preserves those records in the repository; do not splice them
    // into an in-flight Host-owned conversation.
    // Explicit threads are authoritative in the recovery journal. Legacy
    // unthreaded rows cannot be injected into a deliberately empty new chat.
    if (latestHostTaskId || activeThreadId) return;
    const inactive = new Set(threads?.flatMap(thread => thread.messages.map(message => message.id)));
    const saved = hydrateSavedCompanionMessages(agentSnapshot.data).filter(message => !inactive.has(message.id));
    if (!saved.length) return;
    setChatMessages(current => {
      const visible = new Set(current.map(message => message.id));
      return [...current, ...saved.filter(message => !visible.has(message.id))];
    });
  }, [agentSnapshot, threads, setChatMessages, latestHostTaskId, activeThreadId]);
  const prevStorageIssueRef = useRef(false);
  const [taskGuidance, setTaskGuidance] = useState<ChatTaskGuidance | null>(null);
  const [taskRecovery, setTaskRecovery] = useState<"sync" | "resume" | "pause" | null>(null);
  const [reattachNonce,setReattachNonce] = useState(0);
  const requestReattach = useCallback(()=>setReattachNonce(v=>v+1),[]);
  const [reattachedTurn, setReattachedTurn] = useState<{ workspace: string; messageId: string; owner: string }>();
  const reattachedRunning = open && reattachedTurn?.workspace === sessionWorkspace
    && reattachedTurn?.messageId === latestMessageId && reattachedTurn?.owner === currentPrincipal()?.id;
  const taskRecoveryBusy = taskRecovery !== null || reattachedRunning;
  const [recoveringReply, setRecoveringReply] = useState(false);
  const { liveExecutionState: recoveryExecutionState, setLiveExecutionState: setRecoveryExecutionState, appendExecutionEvent: appendRecoveryExecutionEvent } = useLiveExecutionState();
  const { liveExecutionState: reattachedExecution, setLiveExecutionState: initializeReattachedExecution, appendExecutionEvent: appendReattachedEvent } = useLiveExecutionState();
  const [taskProgress, setTaskProgress] = useState<{ workspace: string; state: TaskAgUiProjection } | null>(null);
  // Owner-only task reads can include a checked suggestion. Keep it separate
  // from chat history, the public activity stream, and persisted UI recovery.
  const [reading, setReading] = useState<{
    workspace: string; taskId: string; ownerId: string; content: string;
    resume: Pick<AgentChatContext, "resumeSummary" | "resumeEditContext">;
  }>();
  const clearReading = useCallback(() => setReading(undefined), []);
  const onReadingTask = useCallback((task: FreeChatTask, requestId: string) => {
    if (currentSession.current !== sessionWorkspace) return;
    const preview = task.readingPreview;
    const request = task.conversation.messages.at(-1);
    const context = task.conversation.context;
    if (!preview || task.status !== "running" || task.workspaceKey !== sessionWorkspace || task.rootScopeKey !== sessionScope
        || task.ownerId !== currentPrincipal()?.id || request?.role !== "user" || request.id !== requestId
        || task.turn !== preview.turn || task.sourceFingerprint !== preview.sourceFingerprint || !context?.resumeEditContext) {
      clearReading();
      return;
    }
    setReading(previous => previous?.taskId === task.id && previous.content === preview.content ? previous : {
      workspace: sessionWorkspace, taskId: task.id, ownerId: task.ownerId, content: preview.content,
      resume: { resumeSummary: context.resumeSummary, resumeEditContext: context.resumeEditContext },
    });
  }, [clearReading, sessionScope, sessionWorkspace]);
  const onTaskProgress = useCallback((state: TaskAgUiProjection) => {
    if (currentSession.current !== sessionWorkspace) return;
    if (state.status !== "running") clearReading();
    setTaskProgress(previous => previous?.workspace === sessionWorkspace && previous.state.taskId === state.taskId
      && (previous.state.revision > state.revision || previous.state.cursor > state.cursor) ? previous : { workspace: sessionWorkspace, state });
  }, [sessionWorkspace, clearReading]);
  const clearTaskProgress = useCallback(() => {
    setTaskProgress(null);
    clearReading();
  }, [clearReading]);
  const taskBannerRef = useRef<HTMLElement>(null);
  const syncedTaskHistoryRef = useRef<{ taskId: string; messages: ChatMessage[] } | null>(null);
  const hydratedScope = useRef<string | undefined>(undefined);
  const [providerCheck, setProviderCheck] = useState<ProviderCheck>("unknown");
  const [providerMessage, setProviderMessage] = useState("");
  const providerAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!agent || !agentSnapshot?.ready || agentSnapshot.error || hydratedScope.current === agent.workspaceKey) return;
    hydratedScope.current = agent.workspaceKey;
    restoreHistory();
  }, [agent, agentSnapshot, restoreHistory]);

  useEffect(() => {
    const hadIssue = prevStorageIssueRef.current;
    const hasIssue = Boolean(agentStorageAlert);
    prevStorageIssueRef.current = hasIssue;
    if (hadIssue && !hasIssue) {
      setStorageExported(false);
      setStorageActionError("");
      setChatError("");
      if (agent && agentSnapshot?.ready && !agentSnapshot.error) {
        hydratedScope.current = agent.workspaceKey;
        restoreHistory();
      }
    }
  }, [agent, agentSnapshot, agentStorageAlert, setChatError, restoreHistory]);

  const handleExportAgentRecords = useCallback(() => {
    if (!agentSnapshot) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(agentSnapshot.data, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "betterme-agent-history.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStorageExported(true);
    setStorageActionError("");
  }, [agentSnapshot]);

  const handleRecoverAgentStorage = useCallback(async () => {
    if (!agent) return;
    setStorageActionError("");
    setStorageRecovering(true);
    try {
      await agent.recoverStorage();
      setChatNotice(t("本地记录已恢复同步，可继续发送。", "Local records synced again. You can continue sending."));
    } catch (failure) {
      setStorageActionError(agentStorageIssue(failure).message);
    } finally {
      setStorageRecovering(false);
    }
  }, [agent, setChatNotice, t]);

  const handleReloadAgentRecords = useCallback(async () => {
    if (!agent) return;
    const promptMessage = storageExported
      ? t(
          "已下载本页记录。重新读取会停止本页进行中的请求，并用已保存的最新记录替换本页 Agent 状态；输入框中的草稿会保留，不会自动重发。",
          "Backup downloaded. Reloading stops in-flight requests and replaces this page's Agent state with the saved records. Your draft is preserved and nothing is auto-resent.",
        )
      : t(
          "尚未下载本页记录，确认直接重新读取吗？重新读取会停止本页请求并用已保存记录替换本页 Agent 状态；输入框中的草稿会保留，不会自动重发。",
          "No backup downloaded yet. Continue reloading? Reloading stops in-flight requests and replaces this page's Agent state with saved records. Your draft is preserved and nothing is auto-resent.",
        );
    const confirmed = await confirmAction(promptMessage, {
      title: t("重新读取已保存记录", "Reload saved records"),
      confirmLabel: t("重新读取", "Reload"),
    });
    if (!confirmed) return;
    const recoveryOwner = currentPrincipal()?.id;
    const recoveryWorkspace = sessionWorkspace;
    const acknowledged = Boolean(latestMessageId && latestHostTaskId);
    setStorageActionError("");
    setStorageRecovering(true);
    try {
      await agent.reload();
      if (currentPrincipal()?.id !== recoveryOwner || currentSession.current !== recoveryWorkspace) return;
      // Reload only refreshes the local ledger. The Host task can have
      // committed after its observer was cancelled by the CAS conflict.
      // Explicitly restart observation, never execution or model submission.
      requestReattach();
      setChatNotice(acknowledged
        ? t("本地记录已重新读取，正在核对原任务；草稿已保留，不会重复发送。", "Reloaded local records; checking the original task. Draft preserved, no resubmission.")
        : t("已重新读取最新 Agent 记录；输入框中的草稿已保留，可直接发送。",
            "Reloaded the latest Agent records. Your draft is preserved and ready to send."));
    } catch (failure) {
      setStorageActionError(agentStorageIssue(failure).message);
    } finally {
      setStorageRecovering(false);
    }
  }, [agent, confirmAction, setChatNotice, storageExported, t, sessionWorkspace, latestMessageId, latestHostTaskId, requestReattach]);

  const probeProvider = useCallback(async () => {
    if (routing?.enabled) {
      setProviderCheck("ready");
      setProviderMessage("当前使用本账号的统一底座路由；不探测当前 API 配置。实际底座与跳过原因见模型与工具。");
      return;
    }
    if (account) {
      setProviderCheck(accountReady ? "ready" : "unknown");
      setProviderMessage("当前使用 ChatGPT 账号通道；不探测或调用其他付费 API。");
      return;
    }
    const isConfigured =
      llmConfig.provider === "ollama" ? Boolean(llmConfig.baseUrl?.trim()) : Boolean(llmConfig.apiKey?.trim());
    if (!isConfigured) {
      setProviderCheck("unconfigured");
      setProviderMessage(t("尚未配置 API Key 或本地 Ollama 地址。", "Configure an API key or a local Ollama URL."));
      return;
    }
    providerAbortRef.current?.abort();
    const controller = new AbortController();
    providerAbortRef.current = controller;
    setProviderCheck("checking");
    setProviderMessage(t("正在检查模型服务…", "Checking model service…"));
    try {
      const result = await testLlmConnection(llmConfig, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setProviderCheck(result.success ? "ready" : "offline");
      setProviderMessage(
        result.message || (result.success ? t("服务可用。", "Service is available.") : t("服务未响应。", "Service did not respond.")),
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      setProviderCheck("offline");
      setProviderMessage(error instanceof Error ? error.message : t("无法连接模型服务。", "Could not connect to the model service."));
    }
  }, [account, accountReady, llmConfig, t, routing?.enabled]);

  useEffect(() => {
    if (!open) return;
    void probeProvider();
    return () => providerAbortRef.current?.abort();
  }, [open, probeProvider]);

  useEffect(() => () => providerAbortRef.current?.abort(), []);

  // A delayed read must not replace a new conversation or its send history.
  const syncController = useRef<AbortController | null>(null);
  useEffect(() => () => syncController.current?.abort(), [sessionScope, sessionWorkspace, latestMessageId]);

  // Reopen/reconnect is attached to the saved message, never to a draft.
  const reconnectRuntime = useRef(taskRuntime.runtime);
  reconnectRuntime.current = taskRuntime.runtime;
  const reconnectTaskId = useRef(latestHostTaskId);
  reconnectTaskId.current = latestHostTaskId;
  const reopenOwner = currentPrincipal()?.id;
  const reopenGeneration = identityGenerationSnapshot();
  const reconnectMessageId = useRef(latestMessageId);
  reconnectMessageId.current = latestMessageId;
  // Presentation callbacks can change every render (e.g. Companion proxies
  // or translator). They must not invalidate a live read/recap of this turn.
  const reconnectUi = useRef({ setChatNotice, setChatMessages, t });
  reconnectUi.current = { setChatNotice, setChatMessages, t };
  const activeSubmissionRef = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!open || agentStorageAlert) return;
    if (!reopenOwner || !latestMessageId || !agentSnapshot?.ready) return;
    const controller = new AbortController();
    // The foreground sender owns its reply and provisional state promotion. A
    // concurrent recovery observer must never publish the same message first.
    const alive = () => !controller.signal.aborted && currentSession.current === sessionWorkspace
      && reconnectMessageId.current === latestMessageId && currentPrincipal()?.id === reopenOwner
      && identityGenerationSnapshot() === reopenGeneration && !activeSubmissionRef.current;
    let observing = false;
    let executionTaskId: string | undefined;
    const thisObserver = { workspace: sessionWorkspace, messageId: latestMessageId, owner: reopenOwner };
    const clearLive = () => setReattachedTurn(previous => previous === thisObserver ? undefined : previous);
    const startExecutionView = (taskId: string) => {
      if (executionTaskId === taskId) return;
      executionTaskId = taskId;
      initializeReattachedExecution(createInitialExecutionState({ taskId, phase: "idle" }));
    };
    const reconnect = () => {
      if (!alive() || observing) return;
      observing = true;
      void defaultFreeChatTaskClient.reattach({
        workspaceKey: sessionWorkspace, rootScopeKey: sessionScope, messageId: latestMessageId, taskId: reconnectTaskId.current,
        runtime: reconnectRuntime.current, signal: controller.signal,
        onTask: task => {
          if (!alive()) return;
          onTaskProgress(freeChatAgUiProjection(task));
          if(!reconnectTaskId.current) reconnectUi.current.setChatMessages(current=>current.map(message=>message.id===latestMessageId&&message.role==="user"?{...message,hostTaskId:task.id}:message));
          if (task.status !== "running") return;
          startExecutionView(task.id);
          setReattachedTurn(thisObserver);
          setTaskGuidance(previous => previous?.code === "task_observation_lost" ? null : previous);
        },
        onAgUiState: state => { if (alive()) onTaskProgress(state); },
        onExecutionEvent: event => {
          if (!alive() || !event.taskId) return;
          startExecutionView(event.taskId);
          appendReattachedEvent(event);
        },
      }).then(task => {
        if (!alive()) return;
        if (!task) return; // No matching task is not proof that an unknown POST never reached Host.
        onTaskProgress(freeChatAgUiProjection(task));
        if (task.status !== "running" && task.status !== "ready") {
          // The local ledger may have marked observation interrupted on
          // reload. Resume from the Host's exact conversation, not a filtered
          // local ledger that could omit the already committed turn.
          syncedTaskHistoryRef.current={taskId:task.id,messages:mapFreeChatTaskMessages(task,true,task.reply?.id)};
        }
        if (task.status === "awaiting_answer" && task.reply) {
          reconnectUi.current.setChatMessages(current => {
            const latest = current.at(-1);
            return latest?.id === latestMessageId && latest.role === "user"
              && (!latest.hostTaskId || latest.hostTaskId === task.id) ? mergeFreeChatTaskMessages(task, current) : current;
          });
          setTaskGuidance(previous => previous?.code === "task_observation_lost" ? null : previous);
          if (reattachNonce) reconnectUi.current.setChatNotice(reconnectUi.current.t("已核对并恢复原任务的后台回复。", "Verified and restored the original task reply."));
          return;
        }
        if (task.status !== "running") {
          const code = task.error ?? (task.status === "paused" ? "chat_turn_paused" : task.status === "ready" ? "task_observation_lost" : undefined);
          if (code) setTaskGuidance(buildCompanionTaskGuidance(new FreeChatTaskError(code,code,task.id),reconnectUi.current.t) ?? null);
        }
      }).catch(error => {
        if (!alive()) return;
        const problem=buildCompanionTaskGuidance(error,reconnectUi.current.t);
        if (problem?.code === "task_observation_lost" || problem?.code === "outcome_unknown") {
          setTaskGuidance(buildCompanionTaskGuidance(new FreeChatTaskError("原任务状态未核对。","task_observation_lost",problem.taskId ?? reconnectTaskId.current),reconnectUi.current.t) ?? null);
        }
      })
        .finally(() => { observing = false; if (alive()) clearLive(); });
    };
    // Avoid competing with the first dispatch when the same render just sent
    // a message. The retry trigger only re-reads; Host owns the restart limit.
    let timer: number | undefined;
    const scheduleReconnect = () => {
      if (controller.signal.aborted) return;
      // An explicit storage recovery can finish before the foreground
      // observer unwinds. Do not lose the only GET-only reconciliation.
      if (activeSubmissionRef.current) {
        if (reattachNonce) timer = window.setTimeout(scheduleReconnect, 150);
        return;
      }
      reconnect();
    };
    timer = window.setTimeout(scheduleReconnect, 150);
    window.addEventListener("online", reconnect);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", reconnect);
      controller.abort();
      clearLive();
    };
  }, [agentSnapshot?.ready, agentStorageAlert, appendReattachedEvent, initializeReattachedExecution, latestMessageId, reattachNonce,
    onTaskProgress, open, reopenOwner, reopenGeneration, sessionScope, sessionWorkspace]);

  const handleSyncTaskHistory = useCallback(
    async (taskId: string, expectedReplyId?: string) => {
      if (!taskId || taskRecoveryBusy || syncController.current || (expectedReplyId && expectedReplyId !== latestMessageId)) return;
      const controller = new AbortController();
      syncController.current = controller;
      setTaskRecovery("sync");
      setChatError("");
      try {
        const task = await readSyncedFreeChatTask(taskId, sessionWorkspace, sessionScope, expectedReplyId, controller.signal);
        if (controller.signal.aborted || currentSession.current !== sessionWorkspace) return;
        const synced = mapFreeChatTaskMessages(task, true, task.reply?.id);
        syncedTaskHistoryRef.current = { taskId: task.id, messages: synced };
        setChatMessages(current => expectedReplyId !== undefined
          ? restoreCurrentA2ui(task, current) : mergeFreeChatTaskMessages(task, current));
        onTaskProgress(freeChatAgUiProjection(task));
        const code = task.status === "running" ? "chat_turn_running"
          : task.error ?? (task.status === "paused" ? "chat_turn_paused" : undefined);
        const guidance = code ? buildCompanionTaskGuidance(
          new FreeChatTaskError(code, code, task.id), t, Boolean(task.conversation.context?.resumeEditContext),
        ) : null;
        setTaskGuidance(current => guidance && current?.code === guidance.code && current.cardOnly && current.taskId === task.id
          ? current : guidance && current?.code === guidance.code && current.retryFollowUp
          ? { ...guidance, retryFollowUp: current.retryFollowUp }
          : guidance ?? null);
        setChatNotice(t("已同步原对话的后台记录。", "Synced the saved conversation history."));
      } catch (failure) {
        if (controller.signal.aborted) return;
        setChatError(failure instanceof Error ? failure.message : t("同步原对话失败，建议直接开启新对话。", "Failed to sync history; try starting a new chat."));
      } finally {
        syncController.current = null;
        setTaskRecovery(null);
      }
    },
    [latestMessageId, onTaskProgress, sessionScope, sessionWorkspace, setChatError, setChatMessages, setChatNotice, t, taskRecoveryBusy],
  );

  const readReplyTrace = useCallback(async (taskId: string, messageId: string, signal: AbortSignal) => {
    const task = await defaultFreeChatTaskClient.get(taskId, signal);
    assertTaskScope(task, sessionScope);
    if (task.workspaceKey !== sessionWorkspace || currentSession.current !== sessionWorkspace) return;
    const reply = task.conversation.messages.find(message => message.id === messageId && message.role === "assistant");
    if (!reply?.createdAt) return undefined;
    return reply.meta?.runTrace ?? conversationRunTrace(task.events, reply.createdAt);
  }, [sessionScope, sessionWorkspace]);

  const handleResumeTask = useCallback(
    async (taskId: string, readSharing: () => {
      resume?: Pick<AgentChatContext, "resumeSummary" | "resumeEditContext">;
      memory: boolean;
      projects: boolean;
    }, expectedDraft?: Pick<ChatMessage, "content" | "requestedAction" | "references" | "attachments">) => {
      if (!taskId || taskRecoveryBusy) return;
      setTaskRecovery("resume");
      setChatError("");
      try {
        const task = await defaultFreeChatTaskClient.get(taskId);
        assertTaskScope(task, sessionScope);
        if (task.workspaceKey !== sessionWorkspace || currentSession.current !== sessionWorkspace) return;
        if (task.status === "running") throw new FreeChatTaskError("上一轮仍在执行。", "chat_turn_running", taskId);
        const submitted = task.conversation.messages.at(-1);
        if (expectedDraft !== undefined && (submitted?.role !== "user" || submitted.content.trim() !== expectedDraft.content.trim()
            || submitted.requestedAction !== expectedDraft.requestedAction
            || JSON.stringify(submitted.attachments ?? []) !== JSON.stringify(expectedDraft.attachments ?? [])
            || JSON.stringify(submitted.references ?? []) !== JSON.stringify(expectedDraft.references ?? []))) {
          setChatError(t("草稿与上次发送的内容有差异。可以先在原任务重试上次输入，当前草稿会保留。", "Your draft differs from the previous submission. Retry the saved turn first to keep your current draft."));
          return;
        }
        const context = task.conversation.context;
        if (context?.investigation) {
          setChatError(t("上次的目录选择只对当条消息有效。请在「本轮资料」重新勾选后发送。", "The previous selection was for one message. Select folders again under Turn sources before sending."));
          return;
        }
        const sharing = readSharing();
        if (context && !matchesSharedResume(context, sharing.resume)) {
          setChatError(t("当前简历或授权已变化。请保留草稿另开对话，重新确认可用资料。", "Resume access or content changed. Keep the draft and confirm the current material in a new chat."));
          return;
        }
        if ((context?.sharedMemory && !sharing.memory) || (context?.harvestedProjects?.length && !sharing.projects)) {
          setChatError(t("原请求含有当前未共享的资料。可切换模型后选择仅携带对话文字。", "The saved turn includes material that is currently unshared. You can switch models and carry chat text only."));
          return;
        }
        taskRuntime.assertSelected();
        clearTaskProgress();
        setRecoveryExecutionState(createInitialExecutionState({ taskId, phase: "thinking", model: taskRuntime.label }));
        setRecoveringReply(true);
        const resumed = await defaultFreeChatTaskClient.resume({
          task,
          rootScopeKey: sessionScope,
          runtime: taskRuntime.runtime,
          preferredRuntimeId: taskRuntime.preferredRuntimeId,
          onTask: updated => {
            if (updated.id === taskId && submitted?.role === "user") onReadingTask(updated, submitted.id);
          },
          onAgUiState: onTaskProgress,
          onExecutionEvent: appendRecoveryExecutionEvent,
        });
        if (currentSession.current !== sessionWorkspace) return;
        if (resumed.status !== "awaiting_answer" || !resumed.reply) {
          setTaskGuidance(buildCompanionTaskGuidance(new FreeChatTaskError("本轮仍未完成。", resumed.error ?? "task_not_runnable", resumed.id), t, Boolean(sharing.resume)) ?? null);
          return;
        }
        const synced = mapFreeChatTaskMessages(resumed, false, resumed.reply.id);
        syncedTaskHistoryRef.current = { taskId: resumed.id, messages: synced };
        setChatMessages(current => mergeFreeChatTaskMessages(resumed, current));
        if (submitted?.role === "user" && !submitted.interviewBriefing) {
          setChatDraft(current => current.trim() === submitted.content.trim() ? "" : current);
        }
        setTaskGuidance(null);
        setChatNotice(t("原对话任务已恢复并同步最新结果。", "Resumed the previous task and synced its latest result."));
      } catch (failure) {
        const nextGuidance = buildCompanionTaskGuidance(failure, t, Boolean(readSharing().resume));
        if (nextGuidance) setTaskGuidance(nextGuidance);
        else setChatError(failure instanceof Error ? failure.message : t("恢复原对话失败，建议直接开启新对话。", "Could not resume task; try starting a new chat."));
      } finally {
        clearReading();
        setRecoveringReply(false);
        setTaskRecovery(null);
      }
    },
    [appendRecoveryExecutionEvent, clearReading, clearTaskProgress, onReadingTask, onTaskProgress, sessionScope, sessionWorkspace, setChatDraft, setChatError, setChatMessages, setChatNotice, setRecoveryExecutionState, t, taskRecoveryBusy, taskRuntime],
  );

  const handlePauseTask = useCallback(async (taskId:string) => {
    if (taskRecovery !== null || !taskId) return;
    setTaskRecovery("pause");
    try {
      const task = await defaultFreeChatTaskClient.get(taskId);
      if (currentSession.current !== sessionWorkspace || task.workspaceKey !== sessionWorkspace || task.rootScopeKey !== sessionScope)
        throw new FreeChatTaskError("原任务不属于当前会话。","conversation_scope_changed",taskId);
      const latest = task.conversation.messages.filter(message=>message.role==="user").at(-1);
      if (!latest || latest.id !== latestMessageId) throw new FreeChatTaskError("原任务消息已变化。","conversation_history_changed",taskId);
      const settled=await defaultFreeChatTaskClient.pause(taskId);
      if(currentSession.current!==sessionWorkspace)return;
      onTaskProgress(freeChatAgUiProjection(settled));
      if(!["running","ready"].includes(settled.status))syncedTaskHistoryRef.current={taskId:settled.id,messages:mapFreeChatTaskMessages(settled,true,settled.reply?.id)};
      const code=settled.error??(settled.status==="paused"?"chat_turn_paused":undefined);
      if (code) setTaskGuidance(buildCompanionTaskGuidance(new FreeChatTaskError(code,code,taskId),t)??null);
      else requestReattach();
      setChatNotice(settled.status==="paused"?t("Host已确认暂停。","Host confirmed pause."):t("已收到任务最新状态，请同步记录。","Latest task status received; sync the record."));
    } catch(error) {
      if (currentSession.current!==sessionWorkspace)return;
      setTaskGuidance(buildCompanionTaskGuidance(new FreeChatTaskError("暂停回执尚未确认。","task_observation_lost",taskId),t)??null);
      setChatNotice(error instanceof Error?error.message:t("暂停尚未确认。","Pause is not confirmed."));
    } finally { setTaskRecovery(null); }
  },[taskRecovery, sessionWorkspace, sessionScope, latestMessageId, onTaskProgress,requestReattach,setChatNotice,t]);

  return {
    agent,
    agentSnapshot,
    agentStorageAlert,
    storageRecovering,
    storageExported,
    storageActionError,
    storageBannerRef,
    taskGuidance,
    setTaskGuidance,
    taskRecoveryBusy,
    taskRecovery,
    recoveringReply: recoveringReply || reattachedRunning,
    recoveryExecutionState: recoveringReply ? recoveryExecutionState
      : reattachedExecution?.taskId === taskProgress?.state.taskId ? reattachedExecution : null,
    taskProgress: taskProgress?.workspace === sessionWorkspace ? taskProgress.state : undefined,
    reading: reading?.workspace === sessionWorkspace && reading.ownerId === currentPrincipal()?.id ? reading : undefined,
    onReadingTask,
    clearReading,
    onTaskProgress,
    clearTaskProgress,
    readReplyTrace,
    taskBannerRef,
    syncedTaskHistoryRef,
    activeSubmissionRef,
    providerCheck,
    providerMessage,
    probeProvider,
    handleExportAgentRecords,
    handleRecoverAgentStorage,
    handleReloadAgentRecords,
    handleSyncTaskHistory,
    handleResumeTask,
    handlePauseTask,
    requestReattach,
  };
}
