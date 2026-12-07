/** @jsxRuntime automatic */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  CircleHelp,
  Sparkles,
  ChevronDown,
  Settings2,
  RefreshCw,
  ExternalLink,
  Bot,
  Zap,
  LoaderCircle,
} from "lucide-react";
import type { LlmConfig } from "@better-me/core";
import { testLlmConnection } from "@better-me/core";
import {
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  parseAntigravityModelSlug,
  type AntigravityEffortLevel,
} from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import "./agent-top-bar-status.css";
import { AgentBrandIcon as RuntimeIcon } from "./AgentBrandIcon";
import { useAgentSidebar } from "./AgentSidebar";
import { agentBaseLabel, useAgentRouting } from "../lib/agent-routing";
import {
  NATIVE_PROVIDER_DISPLAY_NAMES,
  formatNativeSelectionLabel,
  formatReasoningEffortBadge,
  resolveNativeSelectionSlot,
} from "../lib/agent-task-runtime";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { openChatGptExternalUrl } from "../services/chatgpt-client";

export type AgentTopBarStatusProps = {
  config: LlmConfig | null;
  active: boolean;
  onNavigateToAgent: () => void;
  onOpenAiConfig: () => void;
};

export type AgentLiveStatus = "ready" | "unconfigured" | "offline" | "probing";

function StatusIcon({ status }: { status: AgentLiveStatus }) {
  const props = { size: 12, strokeWidth: 2, "aria-hidden": true as const };
  if (status === "ready") return <CheckCircle2 {...props} />;
  if (status === "probing") return <LoaderCircle {...props} className="is-spinning" />;
  if (status === "offline") return <CircleAlert {...props} />;
  return <CircleHelp {...props} />;
}

function getShortModelName(model: string = "", provider: string = ""): string {
  const m = model.toLowerCase();
  if (m.includes("deepseek-reasoner")) return "DeepSeek R1";
  if (m.includes("deepseek")) return "DeepSeek";
  if (m.includes("qwen")) return "Qwen 2.5";
  if (m.includes("gemini")) return "Gemini";
  if (m.includes("gpt-4o")) return "GPT-4o";
  if (m.includes("claude")) return "Claude";
  if (m.includes("llama")) return "Llama 3";
  if (provider === "ollama") return "Ollama 本地";
  return model.slice(0, 12) || "大模型";
}

function formatAntigravityTopBarPill(model: string, effort?: AntigravityEffortLevel): string {
  const trimmed = model.trim();
  if (!trimmed) return "";
  const parsed = parseAntigravityModelSlug(trimmed);
  const descriptor = DEFAULT_ANTIGRAVITY_MODEL_CATALOG.find((item) => item.id === parsed.baseModelId);
  const shortName = descriptor?.shortName ?? getShortModelName(trimmed);
  if (descriptor?.isOrchestrator) return `Antigravity · ${shortName}`;
  const resolvedEffort = effort ?? parsed.effort ?? descriptor?.defaultEffort;
  const effortLabel = formatReasoningEffortBadge(resolvedEffort);
  return effortLabel ? `Antigravity · ${shortName} · ${effortLabel}` : `Antigravity · ${shortName}`;
}

export function AgentTopBarStatus({
  config,
  active,
  onNavigateToAgent,
  onOpenAiConfig,
}: AgentTopBarStatusProps) {
  const sidebar = useAgentSidebar();
  const routing = useAgentRouting();
  const { snapshot: agentSnapshot } = useBetterMeAgent();
  const routingManaged = Boolean(routing?.enabled || routing?.blocked);
  const chatGptSelected = !routingManaged && agentSnapshot?.data.selection.kind === "chatgpt";
  const chatGptReady = Boolean(agentSnapshot?.chatGptReady);
  const chatGptModel = agentSnapshot?.data.selection.model || "";
  const antigravitySelected = !routingManaged && agentSnapshot?.data.selection.kind === "antigravity";
  const antigravityModel = agentSnapshot?.data.selection.model || "";
  const antigravityEffort = agentSnapshot?.data.selection.effort;
  const nativeSelected = !routingManaged && agentSnapshot?.data.selection.kind === "native";
  const nativeSelection = nativeSelected ? agentSnapshot?.data.selection : undefined;
  const nativeSlot = nativeSelection ? resolveNativeSelectionSlot(nativeSelection) : undefined;
  const nativeProviderName = nativeSlot?.providerId
    ? NATIVE_PROVIDER_DISPLAY_NAMES[nativeSlot.providerId]
    : (nativeSlot?.runtimeId || "");
  const nativePillLabel = nativeSelection ? formatNativeSelectionLabel(nativeSelection) : "";
  const managedAccountChannel = routingManaged || chatGptSelected || antigravitySelected || nativeSelected;
  const { t } = useUiPreferences();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const { provider, baseUrl, apiKey, model } = config ?? {};
  // Model discovery does not use generation options. Depend on connection
  // values, not a fresh config object from an otherwise unrelated parent render.
  const probeConfig = useMemo<LlmConfig | null>(() => provider && baseUrl && model
    ? { provider, baseUrl, apiKey: apiKey ?? "", model, temperature: 0.3 }
    : null, [provider, baseUrl, apiKey, model]);

  const isConfigured = Boolean(
    config &&
      ((config.provider === "ollama" && config.baseUrl) ||
        (config.apiKey && config.apiKey.trim().length > 0)),
  );

  const [probeStatus, setProbeStatus] = useState<AgentLiveStatus>(
    isConfigured ? "probing" : "unconfigured",
  );
  const [probeMessage, setProbeMessage] = useState<string>("");
  const [lastProbeTime, setLastProbeTime] = useState<string>("");

  const probe = useCallback(async (currentConfig: LlmConfig | null) => {
    abortControllerRef.current?.abort();
    if (!currentConfig || (!currentConfig.apiKey?.trim() && currentConfig.provider !== "ollama")) {
      setProbeStatus("unconfigured");
      setProbeMessage(t("尚未配置大模型 API Key", "API key not configured"));
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setProbeStatus("probing");
    setProbeMessage(t("正在探测大模型服务连通性…", "Probing AI service connection…"));

    try {
      const res = await testLlmConnection(currentConfig, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (res.success) {
        setProbeStatus("ready");
        setProbeMessage(res.message || t("服务正常，已就绪", "Service online and ready"));
      } else {
        setProbeStatus("offline");
        setProbeMessage(res.message || t("服务连通失败", "Connection failed"));
      }
      setLastProbeTime(new Date().toLocaleTimeString());
    } catch (err) {
      if (controller.signal.aborted) return;
      setProbeStatus("offline");
      setProbeMessage(err instanceof Error ? err.message : t("网络超时或配置无效", "Timeout or invalid config"));
      setLastProbeTime(new Date().toLocaleTimeString());
    }
  }, [t]);

  useEffect(() => {
    if (managedAccountChannel) { abortControllerRef.current?.abort(); return; }
    if (!isConfigured) {
      setProbeStatus("unconfigured");
      setProbeMessage(t("尚未配置大模型 API Key", "API key not configured"));
      return;
    }
    void probe(probeConfig);
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [probeConfig, isConfigured, probe, t, managedAccountChannel]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [dropdownOpen]);

  const shortModel = getShortModelName(config?.model, config?.provider);
  const shortChatGptModel = chatGptModel ? getShortModelName(chatGptModel) : "";
  const antigravityPillLabel = antigravitySelected ? formatAntigravityTopBarPill(antigravityModel, antigravityEffort) : "";
  const currentTrace = routing?.trace?.policyRevision === routing?.policy?.revision ? routing?.trace : undefined;
  const routeStopped = currentTrace?.state === "failed" || currentTrace?.state === "cancelled";
  const liveStatus: AgentLiveStatus = chatGptSelected
    ? !agentSnapshot?.ready ? "probing" : chatGptReady ? "ready" : "unconfigured"
    : antigravitySelected
      ? !agentSnapshot?.ready ? "probing" : antigravityModel ? "ready" : "unconfigured"
      : nativeSelected
        ? !agentSnapshot?.ready ? "probing" : nativeSlot?.runtimeId ? "ready" : "unconfigured"
        : !routingManaged ? probeStatus : routing?.blocked || currentTrace?.state === "running" ? "probing" : currentTrace?.state === "completed" ? "ready" : routeStopped ? "offline" : "unconfigured";
  const liveMessage = chatGptSelected
    ? chatGptReady
      ? t("使用已授权的 ChatGPT 套餐，不切换付费 API", "Using your authorized ChatGPT plan")
      : t("请在对话栏或设置中完成 ChatGPT 登录与模型选择", "Sign in with ChatGPT and select a model in the composer or settings")
    : antigravitySelected
      ? antigravityModel
        ? t("使用本机 Antigravity ACP 通道，不切换付费 API", "Using local Antigravity ACP runtime without paid API fallback")
        : t("请在对话栏中选择 Antigravity 模型", "Select an Antigravity model in the composer")
      : nativeSelected
        ? nativeSlot?.runtimeId
          ? t(`使用本机 ${nativeProviderName || "CLI"} 授权通道，不切换付费 API`, `Using local ${nativeProviderName || "CLI"} runtime without paid API fallback`)
          : t("请在对话栏中选择本机 CLI 引擎与模型", "Select a local CLI engine and model in the composer")
        : !routingManaged ? probeMessage : routing?.error || (routing?.blocked ? "本账号底座状态尚未确认；不会使用旧 API 补发。" : currentTrace?.attempts.at(-1)?.reason || "底座选择已读取；尚未发送本轮资料，未调用模型。工具与资料仍需分别授权。");

  const statusLabel = routingManaged
    ? routing?.blocked ? "底座待确认" : `${routing?.policy?.mode === "auto" ? "自动备援" : routing?.policy?.preferred} · ${currentTrace?.state === "completed" ? `最近 ${currentTrace.runtimeId}` : currentTrace?.state === "running" ? "执行中" : routeStopped ? "已停止" : "待执行"}`
    : chatGptSelected
      ? shortChatGptModel ? `ChatGPT · ${shortChatGptModel}` : t("ChatGPT · 待选模型", "ChatGPT · Select")
      : antigravitySelected
        ? antigravityPillLabel || t("Antigravity · 待选模型", "Antigravity · Select")
        : nativeSelected
          ? nativePillLabel || t("CLI · 待选模型", "CLI · Select")
          : probeStatus === "ready"
            ? t(`在线 · ${shortModel}`, `Online · ${shortModel}`)
            : probeStatus === "probing"
              ? t("探测中…", "Probing…")
              : probeStatus === "unconfigured"
                ? t("待配置 Key", "Setup Key")
                : t("连接异常", "Offline");

  const statusDotClass =
    liveStatus === "ready"
      ? "dot-ready"
      : liveStatus === "probing"
        ? "dot-probing"
        : liveStatus === "unconfigured"
          ? "dot-unconfigured"
          : "dot-offline";

  const badgeClass =
    liveStatus === "ready"
      ? "badge-ready"
      : liveStatus === "probing"
        ? "badge-probing"
        : liveStatus === "unconfigured"
          ? "badge-unconfigured"
          : "badge-offline";

  const handleMainClick = () => {
    if (sidebar) { sidebar.show(); }
    else if (managedAccountChannel) onNavigateToAgent();
    else if (probeStatus === "unconfigured") {
      onOpenAiConfig();
    } else {
      onNavigateToAgent();
    }
  };

  return (
    <div className="agent-top-bar-status-container" ref={containerRef}>
      <div
        className={`agent-top-bar-btn-group status-${liveStatus} ${active ? "is-active" : ""}`}
        role="group"
        aria-label={t("AI Agent 助手状态与导航", "AI Agent Status & Navigation")}
      >
        <button
          type="button"
          className="agent-top-bar-main-btn"
          onClick={handleMainClick}
          title={
            routingManaged
              ? `${agentBaseLabel(routing?.policy)} · ${liveMessage}`
              : sidebar
                ? t("打开 BetterMe Agent · 对话、记忆与工具", "Open BetterMe Agent · Conversation, memory and tools")
                : chatGptSelected || antigravitySelected || nativeSelected
                  ? `${statusLabel} · ${liveMessage}`
                  : probeStatus === "ready"
                    ? t(`AI Agent 已就绪（模型: ${config?.model}）· 点击进入工作台`, `AI Agent ready (${config?.model}) · Click to open`)
                    : probeStatus === "unconfigured"
                      ? t("尚未配置大模型 API Key · 点击立即配置", "API Key unconfigured · Click to setup")
                      : t(`AI 连接异常: ${probeMessage} · 点击检查`, `AI offline: ${probeMessage} · Click to check`)
          }
        >
          <div className="agent-status-dot-wrapper">
            <span className={`agent-status-dot ${statusDotClass}`} />
          </div>
          {antigravitySelected || nativeSelected ? (
            <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded [&_img]:h-3.5 [&_img]:w-3.5 [&_img]:object-contain" aria-hidden="true">
              <RuntimeIcon id={antigravitySelected ? "antigravity" : (nativeSlot?.providerId ?? "betterme")} />
            </span>
          ) : (
            <Sparkles
              size={14}
              className={`agent-status-spark agent-status-spark-${liveStatus}`}
            />
          )}
          <span>{t("AI Agent 助手", "AI Agent")}</span>
          <span className={`agent-pill-badge ${badgeClass}`}>{statusLabel}</span>
        </button>

        <button
          type="button"
          className="agent-top-bar-toggle-btn"
          aria-expanded={sidebar ? sidebar.open && sidebar.tab === "settings" : dropdownOpen}
          aria-label={t("展开 AI Agent 状态与操作", "Toggle AI Agent status & actions")}
          onClick={() => sidebar ? sidebar.show("settings") : setDropdownOpen((prev) => !prev)}
        >
          <ChevronDown
            size={13}
            className={`agent-top-bar-chevron ${dropdownOpen ? "is-open" : ""}`}
          />
        </button>
      </div>

      {dropdownOpen && (
        <div className="agent-status-dropdown" role="menu">
          <div className="agent-dropdown-header">
            <div className="agent-dropdown-title">
              <Bot size={15} />
              <span>{t("AI 顾问状态看板", "AI Agent Status Hub")}</span>
            </div>
            <span className={`agent-dropdown-status-pill ${badgeClass}`}>
              <StatusIcon status={liveStatus} />
              <span>{routingManaged ? statusLabel : chatGptSelected ? (liveStatus === "ready" ? t("ChatGPT 套餐", "ChatGPT plan") : t("待连接", "Connect")) : antigravitySelected ? (liveStatus === "ready" ? "Antigravity ACP" : t("待选模型", "Select")) : nativeSelected ? (liveStatus === "ready" ? (nativeProviderName || "CLI") : t("待选模型", "Select")) : probeStatus === "ready" ? t("正常", "Ready") : probeStatus === "probing" ? t("探测中", "Probing") : probeStatus === "unconfigured" ? t("待配置", "Setup") : t("异常", "Offline")}</span>
            </span>
          </div>

          <div className="agent-dropdown-info-card">
            <div className="agent-info-row">
              <span>{routingManaged ? "统一底座" : t("服务提供商", "Provider")}</span>
              <span className="agent-info-val">
                {routingManaged ? agentBaseLabel(routing?.policy) : chatGptSelected
                  ? t("ChatGPT 套餐", "ChatGPT plan")
                  : antigravitySelected
                    ? "Antigravity ACP"
                    : nativeSelected
                      ? (nativeProviderName || t("本机 CLI", "Local CLI"))
                      : config?.provider === "ollama"
                        ? "Ollama (本地私有)"
                        : config?.provider === "gemini"
                          ? "Google Gemini"
                          : config?.provider === "openai-compatible"
                            ? "DeepSeek / OpenAI兼容"
                            : "自定义接口"}
              </span>
            </div>
            <div className="agent-info-row">
              <span>{routingManaged ? "本策略最近执行" : t("驱动模型", "Model")}</span>
              <span className="agent-info-val">{routingManaged ? currentTrace?.runtimeId || "尚未执行" : chatGptSelected ? chatGptModel || t("待选择", "Not selected") : antigravitySelected ? antigravityPillLabel || antigravityModel || t("待选择", "Not selected") : nativeSelected ? nativePillLabel || nativeSelection?.model || t("待选择", "Not selected") : config?.model || "未指定"}</span>
            </div>
            <div className="agent-info-row">
              <span>{t("连通状态", "Health")}</span>
              <span
                className={`agent-info-val agent-health-value ${badgeClass}`}
              >
                {liveMessage || (liveStatus === "ready" ? "连通正常" : "待处理")}
              </span>
            </div>
            {!managedAccountChannel && lastProbeTime && (
              <div className="agent-info-row">
                <span>{t("最近探测", "Last Checked")}</span>
                <span className="agent-info-val">{lastProbeTime}</span>
              </div>
            )}
          </div>

          <div className="agent-dropdown-actions">
            <button
              type="button"
              className={`agent-dropdown-btn ${!managedAccountChannel && probeStatus === "unconfigured" ? "warning" : "primary"}`}
              onClick={() => {
                setDropdownOpen(false);
                if (!managedAccountChannel && probeStatus === "unconfigured") {
                  onOpenAiConfig();
                } else {
                  onNavigateToAgent();
                }
              }}
            >
              {!managedAccountChannel && probeStatus === "unconfigured" ? <Zap size={14} /> : <ExternalLink size={14} />}
              <span>
                {!managedAccountChannel && probeStatus === "unconfigured"
                  ? t("立即配置 API Key", "Setup API Key Now")
                  : t("进入 AI 顾问多智能体工作台", "Open Agent Workspace")}
              </span>
            </button>

            {chatGptSelected && (
              <button
                type="button"
                className="agent-dropdown-btn"
                onClick={() => {
                  setDropdownOpen(false);
                  void openChatGptExternalUrl("https://chatgpt.com/settings/usage");
                }}
              >
                <ExternalLink size={14} />
                <span>{t("管理 ChatGPT 套餐用量", "Manage ChatGPT usage")}</span>
              </button>
            )}

            {!routingManaged && <button
              type="button"
              className="agent-dropdown-btn"
              onClick={() => {
                setDropdownOpen(false);
                onOpenAiConfig();
              }}
            >
              <Settings2 size={14} />
              <span>{t("修改大模型与 API 配置", "Change AI Settings & Model")}</span>
            </button>}

            {!chatGptSelected && !antigravitySelected && !nativeSelected && (
              <button
                type="button"
                className="agent-dropdown-btn"
                disabled={routingManaged ? routing?.busy : probeStatus === "probing"}
                onClick={() => {
                  if (routingManaged) void routing?.refresh(); else void probe(config);
                }}
              >
                <RefreshCw
                  size={14}
                  className={probeStatus === "probing" ? "animate-spin" : ""}
                />
                <span>{routingManaged ? "刷新本账号底座状态（不调用模型）" : t("重新探测服务连通状态", "Re-probe Connection")}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
