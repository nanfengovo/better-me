import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { testLlmConnection, type LlmConfig } from "@better-me/core";
import type { UiTranslator } from "../../lib/ui-preferences";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { agentStorageIssue } from "../../lib/betterme-agent/storage-issue";
import { buildCompanionTaskGuidance, type CompanionTaskGuidance } from "../../lib/agent-guidance";
import type { useAgentRouting } from "../../lib/agent-routing";
import type { useAgentTaskRuntime } from "../../lib/agent-task-runtime";
import type { ChatMessage } from "../../services/agent-client";
import { defaultFreeChatTaskClient } from "../../services/free-chat-task-client";
import { useConfirmOrFallback } from "../ConfirmationDialog";
import {
  hydrateSavedCompanionMessages,
  mapFreeChatTaskMessages,
  type ProviderCheck,
} from "./companion-helpers";

export interface UseCompanionStorageAndTasksOptions {
  workspaceKey: string;
  llmConfig: LlmConfig;
  open: boolean;
  routing: ReturnType<typeof useAgentRouting>;
  taskRuntime: ReturnType<typeof useAgentTaskRuntime>;
  setChatMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setChatNotice: Dispatch<SetStateAction<string>>;
  setChatError: Dispatch<SetStateAction<string>>;
  t: UiTranslator;
}

export function useCompanionStorageAndTasks({
  workspaceKey,
  llmConfig,
  open,
  routing,
  taskRuntime,
  setChatMessages,
  setChatNotice,
  setChatError,
  t,
}: UseCompanionStorageAndTasksOptions) {
  const { agent, snapshot: agentSnapshot } = useBetterMeAgent();
  const selection = agentSnapshot?.data.selection;
  const account = !routing?.enabled && selection?.kind === "chatgpt";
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
  const prevStorageIssueRef = useRef(false);
  const [taskGuidance, setTaskGuidance] = useState<CompanionTaskGuidance | null>(null);
  const [taskRecoveryBusy, setTaskRecoveryBusy] = useState(false);
  const taskBannerRef = useRef<HTMLElement>(null);
  const syncedTaskHistoryRef = useRef<{ taskId: string; messages: ChatMessage[] } | null>(null);
  const hydratedScope = useRef<string | undefined>(undefined);
  const [providerCheck, setProviderCheck] = useState<ProviderCheck>("unknown");
  const [providerMessage, setProviderMessage] = useState("");
  const providerAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!agent || !agentSnapshot?.ready || agentSnapshot.error || hydratedScope.current === agent.workspaceKey) return;
    hydratedScope.current = agent.workspaceKey;
    const saved = hydrateSavedCompanionMessages(agentSnapshot.data);
    if (saved.length) {
      setChatMessages((current) => [...current, ...saved.filter((message) => !current.some((item) => item.id === message.id))]);
    }
  }, [agent, agentSnapshot, setChatMessages]);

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
        const saved = hydrateSavedCompanionMessages(agentSnapshot.data);
        if (saved.length) {
          setChatMessages((current) => [
            ...current,
            ...saved.filter((message) => !current.some((item) => item.id === message.id)),
          ]);
        }
      }
    }
  }, [agent, agentSnapshot, agentStorageAlert, setChatError, setChatMessages]);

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
    setStorageActionError("");
    setStorageRecovering(true);
    try {
      await agent.reload();
      setChatNotice(
        t(
          "已重新读取最新 Agent 记录；输入框中的草稿已保留，可直接发送。",
          "Reloaded the latest Agent records. Your draft is preserved and ready to send.",
        ),
      );
    } catch (failure) {
      setStorageActionError(agentStorageIssue(failure).message);
    } finally {
      setStorageRecovering(false);
    }
  }, [agent, confirmAction, setChatNotice, storageExported, t]);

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

  const handleSyncTaskHistory = useCallback(
    async (taskId: string) => {
      if (!taskId || taskRecoveryBusy) return;
      setTaskRecoveryBusy(true);
      setChatError("");
      try {
        const task = await defaultFreeChatTaskClient.get(taskId);
        const synced = mapFreeChatTaskMessages(task, true);
        syncedTaskHistoryRef.current = { taskId: task.id, messages: synced };
        setChatMessages(synced);
        setTaskGuidance(null);
        setChatNotice(
          task.status === "running"
            ? t("已同步后台记录：上一轮仍在运行中，请稍候查看。", "Synced task history: the previous turn is still running.")
            : t("已同步后台原对话记录；现在可以继续发送，或点击上方「新对话」开启新会话。", "Synced the original conversation history. You can continue sending or start a new chat."),
        );
      } catch (failure) {
        setChatError(failure instanceof Error ? failure.message : t("同步原对话失败，建议直接开启新对话。", "Failed to sync history; try starting a new chat."));
      } finally {
        setTaskRecoveryBusy(false);
      }
    },
    [setChatError, setChatMessages, setChatNotice, t, taskRecoveryBusy],
  );

  const handleResumeTask = useCallback(
    async (taskId: string) => {
      if (!taskId || taskRecoveryBusy) return;
      setTaskRecoveryBusy(true);
      setChatError("");
      try {
        const task = await defaultFreeChatTaskClient.get(taskId);
        const resumed = await defaultFreeChatTaskClient.resume({
          task,
          rootScopeKey: agent?.workspaceKey ?? workspaceKey,
          runtime: taskRuntime.runtime,
          preferredRuntimeId: taskRuntime.preferredRuntimeId,
        });
        const synced = mapFreeChatTaskMessages(resumed, false);
        syncedTaskHistoryRef.current = { taskId: resumed.id, messages: synced };
        setChatMessages(synced);
        setTaskGuidance(null);
        setChatNotice(t("原对话任务已恢复并同步最新结果。", "Resumed the previous task and synced its latest result."));
      } catch (failure) {
        const nextGuidance = buildCompanionTaskGuidance(failure, t);
        if (nextGuidance) setTaskGuidance(nextGuidance);
        else setChatError(failure instanceof Error ? failure.message : t("恢复原对话失败，建议直接开启新对话。", "Could not resume task; try starting a new chat."));
      } finally {
        setTaskRecoveryBusy(false);
      }
    },
    [agent?.workspaceKey, setChatError, setChatMessages, setChatNotice, t, taskRecoveryBusy, taskRuntime.preferredRuntimeId, taskRuntime.runtime, workspaceKey],
  );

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
    taskBannerRef,
    syncedTaskHistoryRef,
    providerCheck,
    providerMessage,
    probeProvider,
    handleExportAgentRecords,
    handleRecoverAgentStorage,
    handleReloadAgentRecords,
    handleSyncTaskHistory,
    handleResumeTask,
  };
}
