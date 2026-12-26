/** @jsxRuntime automatic */
import type { RefObject } from "react";
import {
  AlertTriangle,
  Check,
  Cpu,
  Download,
  MessageSquarePlus,
  Play,
  RefreshCw,
  Settings2,
  X,
} from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { AgentStorageIssue } from "../../lib/betterme-agent/storage-issue";
import type { CompanionTaskGuidance } from "../../lib/agent-guidance";
import { isQuotaOrRateLimitError } from "../../lib/quota-fallback";
import type { ChatGptClient } from "../../services/chatgpt-client";
import type { AntigravityAcpClient } from "../../services/acp-client";
import type { NativeAccountsClient } from "../../services/native-accounts-client";
import { QuotaAccountSwitchBar } from "../ChatGptComposerMenu";
import { AntigravityQuickLoginBar } from "../composer/AntigravityQuickLoginBar";
import { WorkspaceBudgetQuickExpandBar } from "../composer/WorkspaceBudgetQuickExpandBar";

export interface AgentCompanionBannersProps {
  hasAgent: boolean;
  hasSidebar: boolean;
  agentStorageAlert?: AgentStorageIssue;
  storageBannerRef: RefObject<HTMLElement | null>;
  storageRecovering: boolean;
  storageSaving: boolean;
  storageExported: boolean;
  storageActionError: string;
  onShowMemory: () => void;
  onRecoverStorage: () => void;
  onExportRecords: () => void;
  onReloadRecords: () => void;
  taskGuidance: CompanionTaskGuidance | null;
  taskBannerRef: RefObject<HTMLElement | null>;
  taskRecoveryBusy: boolean;
  taskRecovery: "sync" | "resume" | "pause" | null;
  chatLoading: boolean;
  canRetrySend: boolean;
  canHandoff: boolean;
  rootScopeKey?: string;
  chatGptClient: ChatGptClient;
  acpClient?: AntigravityAcpClient;
  nativeAccountsClient?: NativeAccountsClient;
  onDismissTaskGuidance: () => void;
  onQuotaSwitched: (summary: string) => void;
  onOpenModelPicker: () => void;
  onRetrySend: () => void;
  onOpenModels: () => void;
  onSyncTaskHistory: (taskId: string) => void;
  onPauseTask?: (taskId: string) => void;
  onReattachTask?: () => void;
  onResumeTask: (taskId: string) => void;
  onHandoffTask: (taskId: string) => void;
  onStartNewChat: () => void;
  onOpenBudget: () => void;
  onOpenAiConfig: () => void;
  t: UiTranslator;
}

export function AgentCompanionBanners({
  hasAgent,
  hasSidebar,
  agentStorageAlert,
  storageBannerRef,
  storageRecovering,
  storageSaving,
  storageExported,
  storageActionError,
  onShowMemory,
  onRecoverStorage,
  onExportRecords,
  onReloadRecords,
  taskGuidance,
  taskBannerRef,
  taskRecoveryBusy,
  taskRecovery,
  chatLoading,
  canRetrySend,
  canHandoff,
  rootScopeKey,
  chatGptClient,
  acpClient,
  nativeAccountsClient,
  onDismissTaskGuidance,
  onQuotaSwitched,
  onOpenModelPicker,
  onRetrySend,
  onOpenModels,
  onSyncTaskHistory,
  onPauseTask,
  onReattachTask,
  onResumeTask,
  onHandoffTask,
  onStartNewChat,
  onOpenBudget,
  onOpenAiConfig,
  t,
}: AgentCompanionBannersProps) {
  return (
    <>
      {hasAgent && agentStorageAlert && (
        <section
          ref={storageBannerRef}
          tabIndex={-1}
          className="agent-companion-storage-banner"
          data-storage-issue={agentStorageAlert.kind}
          role="alert"
          aria-label={agentStorageAlert.title}
        >
          <div className="agent-companion-storage-banner-head">
            <AlertTriangle size={14} aria-hidden="true" />
            <strong>{agentStorageAlert.title}</strong>
            {hasSidebar && (
              <button type="button" className="agent-companion-storage-link" onClick={onShowMemory}>
                {t("查看记录", "View records")}
              </button>
            )}
          </div>
          <p>
            {agentStorageAlert.kind === "conflict"
              ? t(
                  "草稿已保留，未覆盖另一窗口。请先下载本页记录，再重新读取后继续发送。",
                  "Your draft is preserved and the other window was not overwritten. Download a backup first, then reload saved records to continue.",
                )
              : agentStorageAlert.message}
          </p>
          <div className="agent-companion-storage-actions">
            {agentStorageAlert.retryable && (
              <button
                type="button"
                className="is-primary"
                disabled={storageRecovering || storageSaving}
                onClick={onRecoverStorage}
              >
                <RefreshCw size={12} className={storageRecovering ? "is-spinning" : ""} aria-hidden="true" />
                <span>{storageRecovering ? t("正在恢复…", "Recovering…") : t("重连并重试保存", "Reconnect & retry save")}</span>
              </button>
            )}
            <button
              type="button"
              className={storageExported ? "is-done" : agentStorageAlert.kind === "conflict" ? "is-primary" : undefined}
              disabled={storageRecovering}
              onClick={onExportRecords}
            >
              {storageExported ? <Check size={12} aria-hidden="true" /> : <Download size={12} aria-hidden="true" />}
              <span>
                {storageExported
                  ? t("已下载本页记录", "Backup downloaded")
                  : agentStorageAlert.kind === "conflict"
                    ? t("1. 下载本页记录", "1. Download backup")
                    : t("下载本页记录", "Download backup")}
              </span>
            </button>
            <button
              type="button"
              className={storageExported ? "is-primary" : undefined}
              disabled={storageRecovering || storageSaving}
              onClick={onReloadRecords}
            >
              <RefreshCw size={12} className={storageRecovering ? "is-spinning" : ""} aria-hidden="true" />
              <span>
                {storageRecovering
                  ? t("正在读取…", "Reloading…")
                  : agentStorageAlert.kind === "conflict"
                    ? t("2. 重新读取已保存记录", "2. Reload saved records")
                    : t("重新读取已保存记录", "Reload saved records")}
              </span>
            </button>
          </div>
          {storageActionError && <p className="agent-companion-storage-error">{storageActionError}</p>}
        </section>
      )}
      {!agentStorageAlert && taskGuidance && (
        <section
          ref={taskBannerRef}
          tabIndex={-1}
          className={`agent-companion-storage-banner agent-companion-issue-banner is-${taskGuidance.tone}`}
          data-task-guidance={taskGuidance.code}
          role="alert"
          aria-label={taskGuidance.title}
        >
          <div className="agent-companion-storage-banner-head">
            <span className="agent-companion-banner-icon" aria-hidden="true">
              <AlertTriangle size={13} />
            </span>
            <div className="agent-companion-banner-title-wrap">
              <strong>{taskGuidance.title}</strong>
              {taskGuidance.codeTag && <span className="agent-companion-banner-code">{taskGuidance.codeTag}</span>}
            </div>
            <button
              type="button"
              className="agent-companion-storage-link"
              aria-label={t("关闭提示", "Dismiss notice")}
              onClick={onDismissTaskGuidance}
              disabled={taskGuidance.code === "task_observation_lost"}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
          <p>{taskGuidance.detail}</p>
          {(isQuotaOrRateLimitError(taskGuidance.code) ||
            isQuotaOrRateLimitError(taskGuidance.codeTag) ||
            isQuotaOrRateLimitError(taskGuidance.detail)) && (
            <QuotaAccountSwitchBar
              client={chatGptClient}
              acpClient={acpClient}
              nativeAccountsClient={nativeAccountsClient}
              onSwitched={onQuotaSwitched}
              onOpenModelPicker={onOpenModelPicker}
            />
          )}
          {taskGuidance.code === "antigravity_auth_required" && (
            <AntigravityQuickLoginBar
              acpClient={acpClient}
              canRetrySend={canRetrySend}
              onRetrySend={onRetrySend}
            />
          )}
          {taskGuidance.actions.includes("open_budget") && (
            <WorkspaceBudgetQuickExpandBar
              rootScopeKey={rootScopeKey}
              canRetrySend={canRetrySend}
              onRetrySend={onRetrySend}
              onStartNewThread={onStartNewChat}
              onOpenBudget={onOpenBudget}
              compact
            />
          )}
          {taskGuidance.actions.some(
            (action) => action !== "open_budget" && !(action === "start_new_chat" && taskGuidance.actions.includes("open_budget")),
          ) && (
            <div className="agent-companion-storage-actions">
              {taskGuidance.actions.includes("retry_send") && (
                <button
                  type="button"
                  className={taskGuidance.primaryAction === "retry_send" ? "is-primary" : undefined}
                  disabled={taskRecoveryBusy || chatLoading || !canRetrySend}
                  onClick={onRetrySend}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  <span>{t("再试一次", "Try again")}</span>
                </button>
              )}
              {taskGuidance.actions.includes("open_sidebar_models") && (
                <button
                  type="button"
                  className={taskGuidance.primaryAction === "open_sidebar_models" ? "is-primary" : undefined}
                  disabled={taskRecoveryBusy || chatLoading}
                  onClick={onOpenModels}
                >
                  <Cpu size={12} aria-hidden="true" />
                  <span>{t("切换模型", "Switch model")}</span>
                </button>
              )}
              {taskGuidance.actions.includes("reattach_task") && onReattachTask && (
                <button type="button" className="is-primary" disabled={taskRecoveryBusy || chatLoading}
                  onClick={onReattachTask}><RefreshCw size={12} aria-hidden="true"/><span>{t("重新连接原任务","Reconnect task")}</span></button>
              )}
              {taskGuidance.actions.includes("pause_task") && taskGuidance.taskId && onPauseTask && (
                <button type="button" disabled={taskRecovery !== null || chatLoading}
                  onClick={() => onPauseTask(taskGuidance.taskId!)}><span>{taskRecovery === "pause" ? t("正在核对暂停…","Confirming pause…") : t("暂停原任务","Pause original task")}</span></button>
              )}
              {taskGuidance.actions.includes("sync_task") && taskGuidance.taskId && (
                <button
                  type="button"
                  className={taskGuidance.primaryAction === "sync_task" ? "is-primary" : undefined}
                  disabled={taskRecoveryBusy || chatLoading}
                  onClick={() => onSyncTaskHistory(taskGuidance.taskId!)}
                >
                  <RefreshCw size={12} className={taskRecovery === "sync" ? "is-spinning" : ""} aria-hidden="true" />
                  <span>{taskRecovery === "sync" ? t("正在同步…", "Syncing…") : t("同步原对话记录", "Sync saved thread")}</span>
                </button>
              )}
              {taskGuidance.actions.includes("resume_task") && taskGuidance.taskId && (
                <button
                  type="button"
                  className={taskGuidance.primaryAction === "resume_task" ? "is-primary" : undefined}
                  disabled={taskRecoveryBusy || chatLoading}
                  onClick={() => onResumeTask(taskGuidance.taskId!)}
                >
                  <Play size={12} aria-hidden="true" />
                  <span>{taskRecovery === "resume" ? t("正在恢复…", "Resuming…")
                    : taskGuidance.code === "model_output_incomplete" ? t("原处重试简短答复", "Retry here with a shorter reply")
                    : taskGuidance.code === "local_chat_context_limit" ? t("原处重试", "Retry this turn") : t("继续原对话", "Resume thread")}</span>
                </button>
              )}
              {taskGuidance.actions.includes("handoff_task") && taskGuidance.taskId && (
                <button
                  type="button"
                  className={taskGuidance.primaryAction === "handoff_task" ? "is-primary" : undefined}
                  disabled={!canHandoff || taskRecoveryBusy || chatLoading}
                  onClick={() => onHandoffTask(taskGuidance.taskId!)}
                >
                  <Cpu size={12} aria-hidden="true" />
                  <span>{t("用当前模型继续", "Continue with selected model")}</span>
                </button>
              )}
              {taskGuidance.actions.includes("start_new_chat") && !taskGuidance.actions.includes("open_budget") && (
                <button
                  type="button"
                  className={taskGuidance.primaryAction === "start_new_chat" ? "is-primary" : undefined}
                  disabled={taskRecoveryBusy || chatLoading}
                  onClick={onStartNewChat}
                >
                  <MessageSquarePlus size={12} aria-hidden="true" />
                  <span>{t("开启新对话（保留草稿）", "Start new chat (keep draft)")}</span>
                </button>
              )}
              {taskGuidance.actions.includes("open_settings") && (
                <button
                  type="button"
                  className={taskGuidance.primaryAction === "open_settings" ? "is-primary" : undefined}
                  onClick={onOpenAiConfig}
                >
                  <Settings2 size={12} aria-hidden="true" />
                  <span>{t("模型配置", "Model settings")}</span>
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </>
  );
}
