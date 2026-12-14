/** @jsxRuntime automatic */
import { memo } from "react";
import type { LlmConfig } from "@better-me/core";
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Command,
  Cpu,
  ExternalLink,
  RefreshCw,
  Terminal,
} from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { LocalRuntimeInfo } from "../../services/agent-client";
import { AgentBrandIcon as RuntimeIcon } from "../AgentBrandIcon";
import { OneOffAgentTask } from "../OneOffAgentTask";
import {
  providerName,
  providerStatusLabel,
  providerTone,
  runtimeStatusLabel,
  runtimeTone,
  type ProviderCheck,
} from "./companion-helpers";

export interface AgentCompanionProviderStatusProps {
  hidden: boolean;
  llmConfig: LlmConfig;
  providerCheck: ProviderCheck;
  providerMessage: string;
  providerExpanded: boolean;
  onToggleExpanded: () => void;
  onProbeProvider: () => void;
  onOpenAiConfig: () => void;
  t: UiTranslator;
}

export const AgentCompanionProviderStatus = memo(function AgentCompanionProviderStatus({
  hidden,
  llmConfig,
  providerCheck,
  providerMessage,
  providerExpanded,
  onToggleExpanded,
  onProbeProvider,
  onOpenAiConfig,
  t,
}: AgentCompanionProviderStatusProps) {
  return (
    <section
      style={{ display: hidden ? "none" : undefined }}
      className={`agent-companion-provider is-${providerCheck}`}
      data-provider={providerTone(llmConfig)}
      aria-label={t("模型服务状态", "Model provider status")}
    >
      <div className="agent-provider-summary">
        <div className="agent-provider-mark">
          {llmConfig.provider === "gemini" ? (
            <RuntimeIcon id="gemini-cli" />
          ) : llmConfig.provider === "ollama" ? (
            <RuntimeIcon id="ollama" />
          ) : providerTone(llmConfig) === "deepseek" ? (
            <RuntimeIcon id="deepseek-harness" />
          ) : (
            <Cpu size={15} aria-hidden="true" />
          )}
        </div>
        <button
          type="button"
          className="agent-provider-summary-toggle"
          aria-expanded={providerExpanded}
          aria-controls="agent-provider-details"
          onClick={onToggleExpanded}
        >
          <span className="agent-provider-summary-copy">
            <strong title={llmConfig.model || t("未指定模型", "No model selected")}>
              {llmConfig.model || t("未指定模型", "No model selected")}
            </strong>
            <small>{providerName(llmConfig, t)}</small>
          </span>
          <span className={`agent-provider-state is-${providerCheck}`} title={providerMessage}>
            <span />
            {providerStatusLabel(providerCheck, t)}
          </span>
          <ChevronDown size={13} className={providerExpanded ? "is-expanded" : ""} />
        </button>
      </div>
      <div className="agent-provider-details" id="agent-provider-details" hidden={!providerExpanded}>
        <p title={providerMessage}>{providerMessage || t("模型连接检测与配置。", "Model connection and configuration controls.")}</p>
        <div>
          <button
            type="button"
            className="agent-provider-action"
            aria-label={t("检测模型服务连接", "Check model provider connection")}
            title={providerMessage || t("检测连接", "Check connection")}
            onClick={onProbeProvider}
            disabled={providerCheck === "checking"}
          >
            <RefreshCw size={13} className={providerCheck === "checking" ? "is-spinning" : ""} />
            {t("检测连接", "Check connection")}
          </button>
          <button
            type="button"
            className="agent-provider-action"
            aria-label={t("打开模型配置", "Open model configuration")}
            title={t("模型配置", "Model settings")}
            onClick={onOpenAiConfig}
          >
            <ExternalLink size={13} />
            {t("模型配置", "Settings")}
          </button>
        </div>
      </div>
    </section>
  );
});

export interface AgentCompanionToolsPanelProps {
  workspaceKey: string;
  rootScopeKey: string;
  llmConfig: LlmConfig;
  taskRuntimeLabel: string;
  preferredRuntimeId?: string;
  runtimes: readonly LocalRuntimeInfo[];
  availableCount: number;
  loading: boolean;
  refreshing: boolean;
  online: boolean | null;
  statusLabel: string;
  toolsExpanded: boolean;
  runtimeExpanded: boolean;
  quickRunExpanded: boolean;
  prompt: string;
  onToggleTools: () => void;
  onToggleRuntimeExpanded: () => void;
  onToggleQuickRun: () => void;
  onRefresh: () => void;
  onPromptChange: (value: string) => void;
  t: UiTranslator;
}

export const AgentCompanionToolsPanel = memo(function AgentCompanionToolsPanel({
  workspaceKey,
  rootScopeKey,
  llmConfig,
  taskRuntimeLabel,
  preferredRuntimeId,
  runtimes,
  availableCount,
  loading,
  refreshing,
  online,
  statusLabel,
  toolsExpanded,
  runtimeExpanded,
  quickRunExpanded,
  prompt,
  onToggleTools,
  onToggleRuntimeExpanded,
  onToggleQuickRun,
  onRefresh,
  onPromptChange,
  t,
}: AgentCompanionToolsPanelProps) {
  const visibleRuntimes = runtimeExpanded ? runtimes : runtimes.slice(0, 5);
  const hiddenRuntimes = runtimes.slice(5);

  return (
    <section className="agent-companion-tools" aria-label={t("本机工具", "Local tools")}>
      <button
        type="button"
        className="agent-companion-tools-toggle"
        data-testid="agent-companion-tools-toggle"
        aria-expanded={toolsExpanded}
        aria-controls="agent-companion-tools-content"
        onClick={onToggleTools}
      >
        <span className="agent-companion-tools-icon">
          <Terminal size={14} />
        </span>
        <span className="agent-companion-tools-copy">
          <strong>{t("本机工具", "Local tools")}</strong>
          <small>{taskRuntimeLabel}</small>
        </span>
        <span className="agent-companion-tools-count">
          {availableCount} {t("可用", "ready")}
        </span>
        <ChevronDown size={14} className={toolsExpanded ? "is-expanded" : ""} />
      </button>
      <div className="agent-companion-tools-content" id="agent-companion-tools-content" hidden={!toolsExpanded}>
        <div className="agent-companion-hero">
          <div className="agent-companion-core">
            <span className="agent-companion-core-orbit orbit-one" />
            <span className="agent-companion-core-orbit orbit-two" />
            <span className={`agent-companion-core-icon ${runtimeTone(preferredRuntimeId ?? "agent")}`}>
              <RuntimeIcon id={preferredRuntimeId ?? "agent"} />
            </span>
          </div>
          <div className="agent-companion-hero-copy">
            <span>{t("当前统一底座", "Selected shared runtime")}</span>
            <strong>{taskRuntimeLabel}</strong>
            <small>{t("单次任务也计入工作区总额度", "One-off tasks use the workspace budget too")}</small>
          </div>
          <button
            type="button"
            className="agent-companion-refresh hero-refresh"
            aria-label={t("重新扫描本机 Agent", "Rescan local agents")}
            title={t("重新扫描", "Rescan")}
            onClick={onRefresh}
            disabled={refreshing}
          >
            <RefreshCw size={14} className={refreshing ? "is-spinning" : ""} />
          </button>
        </div>
        <div className={`agent-companion-health ${online === false ? "is-offline" : availableCount > 0 ? "is-ready" : "is-idle"}`}>
          <span className="agent-companion-health-dot" />
          <span>{statusLabel}</span>
          <small>{t("本机能力探测 · 任务沿用统一底座选择", "Local capability discovery · tasks use the shared runtime selection")}</small>
        </div>

        <section className="agent-companion-runtime-section" aria-label={t("本机 Agent 运行时", "Local Agent runtimes")}>
          <div className="agent-companion-section-heading">
            <span>{t("本机能力", "Local capabilities")}</span>
            <small>{t("在模型与工具中选择统一底座", "Select the shared runtime in Models & tools")}</small>
          </div>
          {loading ? (
            <div className="agent-runtime-rail" aria-busy="true">
              {[0, 1, 2, 3].map((item) => (
                <span className="agent-runtime-skeleton" key={item} />
              ))}
            </div>
          ) : (
            <div className="agent-runtime-rail" id="agent-runtime-extra">
              {visibleRuntimes.map((runtime) => (
                <div
                  className={`agent-runtime-tile ${runtime.status !== "available" ? "is-unavailable" : ""}`}
                  key={runtime.id}
                  aria-label={t(`${runtime.name}，${runtimeStatusLabel(runtime, t)}`, `${runtime.name}, ${runtimeStatusLabel(runtime, t)}`)}
                  role="img"
                >
                  <span className={`agent-runtime-tile-icon ${runtimeTone(runtime.id)}`}>
                    <RuntimeIcon id={runtime.id} />
                  </span>
                  <span className="agent-runtime-tile-name">{runtime.name}</span>
                  <span className={`agent-runtime-tile-state status-${runtime.status}`}>{runtimeStatusLabel(runtime, t)}</span>
                  <span className={`agent-runtime-tile-dot status-${runtime.status}`} />
                </div>
              ))}
              {hiddenRuntimes.length > 0 && (
                <button
                  type="button"
                  className={`agent-runtime-more ${runtimeExpanded ? "is-expanded" : ""}`}
                  aria-expanded={runtimeExpanded}
                  aria-controls="agent-runtime-extra"
                  onClick={onToggleRuntimeExpanded}
                >
                  <span className="agent-runtime-more-stack" aria-hidden="true">
                    {hiddenRuntimes.slice(0, 3).map((runtime, index) => (
                      <span className={`agent-runtime-more-icon ${runtimeTone(runtime.id)}`} key={runtime.id} style={{ zIndex: 3 - index }}>
                        <RuntimeIcon id={runtime.id} />
                      </span>
                    ))}
                  </span>
                  <span className="agent-runtime-more-copy">
                    <strong>
                      {runtimeExpanded
                        ? t("收起运行时", "Collapse")
                        : t(`+${hiddenRuntimes.length} 个运行时`, `+${hiddenRuntimes.length} runtimes`)}
                    </strong>
                    <small>{runtimeExpanded ? t("显示较少", "Show less") : t("更多入口", "More entries")}</small>
                  </span>
                  <ChevronRight size={14} className="agent-runtime-more-chevron" />
                </button>
              )}
              {!runtimes.length && (
                <div className="agent-companion-empty">
                  <CircleAlert size={15} />
                  <span>{t("未读取到本机 Agent。", "No local agents were returned.")}</span>
                </div>
              )}
            </div>
          )}
        </section>

        <section className={`agent-companion-advanced ${quickRunExpanded ? "is-expanded" : ""}`} aria-label={t("高级功能", "Advanced features")}>
          <button
            type="button"
            className="agent-companion-advanced-toggle"
            data-testid="agent-companion-quick-run-toggle"
            aria-expanded={quickRunExpanded}
            aria-controls="agent-companion-quick-run-content"
            onClick={onToggleQuickRun}
          >
            <span className="agent-companion-advanced-icon">
              <Command size={13} />
            </span>
            <span className="agent-companion-advanced-copy">
              <strong>{t("高级功能", "Advanced features")}</strong>
              <small>{t("单次文本任务 · 共用底座与总额度", "One-off text task · shared runtime and budget")}</small>
            </span>
            <ChevronDown size={13} className={quickRunExpanded ? "is-expanded" : ""} />
          </button>
          <div className="agent-companion-advanced-content" id="agent-companion-quick-run-content" hidden={!quickRunExpanded}>
            <OneOffAgentTask
              workspaceKey={workspaceKey}
              rootScopeKey={rootScopeKey}
              config={llmConfig}
              prompt={prompt}
              onPromptChange={onPromptChange}
            />
          </div>
        </section>
      </div>
    </section>
  );
});
