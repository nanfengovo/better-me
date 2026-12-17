/** @jsxRuntime automatic */
import { memo } from "react";
import type { LlmConfig } from "@better-me/core";
import { Activity, X } from "lucide-react";
import { CoveLauncher, MemoryNebulaLauncher, RunLauncher } from "../agent-runs/RunLauncher";
import { AgentContinuityButton, AgentMemoryConsent, AgentModelControls } from "../BetterMeAgentCenter";
import { agentBaseLabel, type useAgentRouting } from "../../lib/agent-routing";
import { AgentSurface } from "../AgentSidebar";
import type { ChatGptClient } from "../../services/chatgpt-client";
import { AgentCompanionProviderStatus } from "./AgentCompanionToolsPanel";
import type { useCompanionStorageAndTasks } from "./useCompanionStorageAndTasks";
import { WorkspaceRecoveryNotice } from "../WorkspaceRecoveryNotice";

type TranslateFn = (zh: string, en: string) => string;

export interface AgentCompanionHeaderProps {
  sidebar: boolean;
  online: boolean | null;
  availableCount: number;
  onClose: () => void;
  recovery: { error: string; restored: boolean; download: () => void; dismiss?: () => void };
  agent: ReturnType<typeof useCompanionStorageAndTasks>["agent"];
  agentSnapshot: ReturnType<typeof useCompanionStorageAndTasks>["agentSnapshot"];
  routing: ReturnType<typeof useAgentRouting>;
  account: boolean;
  selection: NonNullable<ReturnType<typeof useCompanionStorageAndTasks>["agentSnapshot"]>["data"]["selection"] | undefined;
  llmConfig: LlmConfig;
  chatLoading: boolean;
  chatGptClient: ChatGptClient;
  shareAgentMemory: boolean;
  onToggleShareAgentMemory: (value: boolean) => void;
  providerCheck: ReturnType<typeof useCompanionStorageAndTasks>["providerCheck"];
  providerMessage: string;
  providerExpanded: boolean;
  onToggleProviderExpanded: () => void;
  onProbeProvider: () => void;
  onOpenAiConfig: () => void;
  t: TranslateFn;
}

export const AgentCompanionHeader = memo(function AgentCompanionHeader({
  sidebar,
  online,
  availableCount,
  onClose,
  recovery,
  agent,
  agentSnapshot,
  routing,
  account,
  selection,
  llmConfig,
  chatLoading,
  chatGptClient,
  shareAgentMemory,
  onToggleShareAgentMemory,
  providerCheck,
  providerMessage,
  providerExpanded,
  onToggleProviderExpanded,
  onProbeProvider,
  onOpenAiConfig,
  t,
}: AgentCompanionHeaderProps) {
  return (
    <>
      <header className="agent-companion-panel-header">
        <div>
          <span className="agent-companion-eyebrow">
            <Activity size={12} /> {t("本地 Agent 控制台", "Local Agent console")}
          </span>
          <h2>{t("Agent 伴侣", "Agent Companion")}</h2>
        </div>
        <div className="agent-companion-header-actions">
          {!sidebar && <><RunLauncher placement="side"/><CoveLauncher placement="side"/><MemoryNebulaLauncher placement="side"/></>}
          <span className={`agent-companion-live-pill is-${online === false ? "offline" : availableCount ? "ready" : "idle"}`}>
            <span />
            {online === false ? t("离线", "Offline") : availableCount ? t("在线", "Online") : t("待命", "Idle")}
          </span>
          <button
            type="button"
            className="agent-companion-icon-btn"
            aria-label={t("关闭 Agent 伴侣", "Close Agent Companion")}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
      </header>

      <AgentContinuityButton />
      {recovery.error && <WorkspaceRecoveryNotice {...recovery} />}
      <AgentSurface name="companion-settings">
        {agent && (
          <details open={sidebar ? true : undefined} className="agent-companion-shared-settings">
            <summary>
              模型与本轮上下文 ·{" "}
              {routing?.enabled ? agentBaseLabel(routing.policy) : account ? selection?.model || "请选择 GPT" : llmConfig.model || "未配置"}
              {shareAgentMemory ? " · 已授权共享" : " · 未共享共识"}
            </summary>
            <div className="agent-companion-shared-settings-body">
              <AgentModelControls
                editable
                config={llmConfig}
                disabled={chatLoading || Boolean(agentSnapshot?.data.tasks.some((task) => task.status === "running"))}
                client={chatGptClient}
              />
              <AgentMemoryConsent scope="companion" checked={shareAgentMemory} onChange={onToggleShareAgentMemory} />
            </div>
          </details>
        )}
        <AgentCompanionProviderStatus
          hidden={Boolean(account || routing?.enabled || routing?.blocked || selection?.kind === "native" || selection?.kind === "antigravity")}
          llmConfig={llmConfig}
          providerCheck={providerCheck}
          providerMessage={providerMessage}
          providerExpanded={providerExpanded}
          onToggleExpanded={onToggleProviderExpanded}
          onProbeProvider={onProbeProvider}
          onOpenAiConfig={onOpenAiConfig}
          t={t}
        />
      </AgentSurface>
    </>
  );
});
