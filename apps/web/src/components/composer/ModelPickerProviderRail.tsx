import { Check, Cpu, Star, Terminal } from "lucide-react";
import type {
  AgentRoutingPolicy,
  AntigravityEffortLevel,
  AntigravityModelDescriptor,
  LocalFreeModelDescriptor,
  NativeCliModelDescriptor,
} from "@better-me/agent-contracts";
import { isOfficialDeepSeek, type LlmConfig } from "@better-me/core";
import { modelFamily, type AgentPetCharacterId } from "../../lib/agent-pet-characters";
import { getEndpointPetEffortForm, identifySelectedPetAgent } from "../../lib/pet-agent-identity";
import {
  AntigravityArchMark,
  ChatGptBlossomMark,
  ClaudeSparkMark,
  GeminiSparkleMark,
} from "./ProviderBrandMarks";
import { ThinkingDepthSlider } from "./ThinkingDepthSlider";
import { ThinkingCharacterPreview } from "./ThinkingCharacterPreview";
import {
  extractOrchestratorPlannerName,
  supportedChatGptDirectEfforts,
  type ChatGptDirectPickerControllerProps,
  type ChatGptSubMode,
  type PickerProviderTab,
} from "./modelPickerTypesAndHelpers";

export interface ModelPickerProviderRailProps {
  activeTab: PickerProviderTab;
  railAccountCounts: {
    antigravity: number;
    claude: number;
    chatgpt: number;
    gemini: number;
  };
  t: (zh: string, en: string) => string;
  onSelectProviderTab: (tab: PickerProviderTab) => void;
}

export function ModelPickerProviderRail({
  activeTab,
  railAccountCounts,
  t,
  onSelectProviderTab,
}: ModelPickerProviderRailProps) {
  return (
    <div className="bm-picker-rail" role="tablist" aria-orientation="vertical" aria-label={t("模型服务商切换", "Model providers")}>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "favorites"}
        aria-label={t("常用精选模型", "Favorite models")}
        title={t("★ 收藏模型", "★ Favorites")}
        data-provider-tab="favorites"
        className="bm-picker-rail-btn"
        onClick={() => onSelectProviderTab("favorites")}
      >
        <Star size={15} strokeWidth={1.9} />
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "antigravity"}
        aria-label="Google Antigravity"
        title="Antigravity (agy acp)"
        data-provider-tab="antigravity"
        className="bm-picker-rail-btn"
        onClick={() => onSelectProviderTab("antigravity")}
      >
        <AntigravityArchMark size={16} />
        {railAccountCounts.antigravity >= 2 && (
          <span className="bm-rail-count-badge" aria-hidden="true">{railAccountCounts.antigravity}</span>
        )}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "claude"}
        aria-label="Claude Code"
        title="Claude Code CLI"
        data-provider-tab="claude"
        className="bm-picker-rail-btn"
        onClick={() => onSelectProviderTab("claude")}
      >
        <ClaudeSparkMark size={15} active={activeTab === "claude"} />
        {railAccountCounts.claude >= 2 && (
          <span className="bm-rail-count-badge" aria-hidden="true">{railAccountCounts.claude}</span>
        )}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "chatgpt"}
        aria-label="ChatGPT & Codex"
        title="ChatGPT & Codex CLI"
        data-provider-tab="chatgpt"
        className="bm-picker-rail-btn"
        onClick={() => onSelectProviderTab("chatgpt")}
      >
        <ChatGptBlossomMark size={15} />
        {railAccountCounts.chatgpt >= 2 && (
          <span className="bm-rail-count-badge" aria-hidden="true">{railAccountCounts.chatgpt}</span>
        )}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "gemini"}
        aria-label="Gemini CLI"
        title="Gemini CLI"
        data-provider-tab="gemini"
        data-provider-rail="gemini"
        className="bm-picker-rail-btn"
        onClick={() => onSelectProviderTab("gemini")}
      >
        <GeminiSparkleMark size={15} active={activeTab === "gemini"} />
        {railAccountCounts.gemini >= 2 && (
          <span className="bm-rail-count-badge" aria-hidden="true">{railAccountCounts.gemini}</span>
        )}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "api"}
        aria-label={t("API 与本地 Ollama", "API & Local Free")}
        title={t("本机免费 & API", "Local Free & API")}
        data-provider-tab="api"
        className="bm-picker-rail-btn"
        onClick={() => onSelectProviderTab("api")}
      >
        <Cpu size={15} strokeWidth={1.9} />
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "local"}
        aria-label={t("其他 CLI", "Other CLI")}
        title={t("其他 CLI (OpenCode & 路由策略)", "Other CLI (OpenCode & Routing)")}
        data-provider-tab="local"
        className="bm-picker-rail-btn"
        onClick={() => onSelectProviderTab("local")}
      >
        <Terminal size={15} strokeWidth={1.9} />
      </button>
    </div>
  );
}

export interface ModelPickerThinkingColumnProps {
  activeTab: PickerProviderTab;
  chatGptSubMode: ChatGptSubMode;
  activeNativeProvider: "claude-code" | "codex" | "gemini-cli" | null;
  activeNativeDescriptor: NativeCliModelDescriptor | undefined;
  activeAntigravityDescriptor: AntigravityModelDescriptor;
  orchestratorPlanners: readonly AntigravityModelDescriptor[];
  activeOrchestratorId?: string;
  selectedSelectionKind: "current" | "chatgpt" | "antigravity" | "native" | "native-local";
  selectedNativeProviderId?: string;
  selectedNativeEffortByProvider: Record<"claude-code" | "codex" | "gemini-cli", AntigravityEffortLevel>;
  selectedEffort: AntigravityEffortLevel;
  chatGptDirect: ChatGptDirectPickerControllerProps;
  llmConfig: LlmConfig;
  routingPolicy?: AgentRoutingPolicy;
  localFreeModels: readonly LocalFreeModelDescriptor[];
  busy: boolean;
  locale: "zh" | "en";
  t: (zh: string, en: string) => string;
  onSelectAntigravityModel: (modelId: string, effort?: AntigravityEffortLevel) => void;
  onChangeNativeEffort: (providerId: "claude-code" | "codex" | "gemini-cli", effort: AntigravityEffortLevel) => void;
  onChangeEffort: (effort: AntigravityEffortLevel) => void;
  onOpenSettings: () => void;
  quotaTriggerControl: React.ReactNode;
}

export function ModelPickerThinkingColumn({
  activeTab,
  chatGptSubMode,
  activeNativeProvider,
  activeNativeDescriptor,
  activeAntigravityDescriptor,
  orchestratorPlanners,
  activeOrchestratorId,
  selectedSelectionKind,
  selectedNativeProviderId,
  selectedNativeEffortByProvider,
  selectedEffort,
  chatGptDirect,
  llmConfig,
  routingPolicy,
  localFreeModels,
  busy,
  locale,
  t,
  onSelectAntigravityModel,
  onChangeNativeEffort,
  onChangeEffort,
  onOpenSettings,
  quotaTriggerControl,
}: ModelPickerThinkingColumnProps) {
  const showOrchestratorPlannerCard =
    (activeTab === "antigravity" || (activeTab === "favorites" && selectedSelectionKind === "antigravity"))
    && activeAntigravityDescriptor.isOrchestrator
    && orchestratorPlanners.length > 0;

  const isChatGptDirectTab =
    (activeTab === "chatgpt" && chatGptSubMode === "direct")
    || (activeTab === "favorites" && selectedSelectionKind === "chatgpt");
  const isLocalCliScope = activeTab === "local"
    || (activeTab === "favorites" && selectedNativeProviderId === "opencode");
  const isApiOrLocalTab = activeTab === "api"
    || isLocalCliScope
    || (activeTab === "favorites" && selectedSelectionKind === "current");

  const isDeepSeekEndpoint = isOfficialDeepSeek(llmConfig);
  const endpointForm = (isLocalCliScope ? undefined : getEndpointPetEffortForm(llmConfig)) ?? "default";
  const configuredIdentity = identifySelectedPetAgent({ kind: "model", modelSettings: llmConfig });
  const endpointCharacter: AgentPetCharacterId = isLocalCliScope
    ? routingPolicy?.mode === "manual"
      ? identifySelectedPetAgent({ kind: "native", runtimeId: routingPolicy.preferred })?.family ?? "local"
      : "local"
    : configuredIdentity?.family ?? (isDeepSeekEndpoint ? "deepseek" : modelFamily(llmConfig.model) ?? "local");

  return (
    <div className="bm-picker-right-col">
      {isChatGptDirectTab ? (
        <div className="bm-right-inspector-stack">
          <div className="bm-right-model-summary">
            <strong>
              {chatGptDirect.models.find(m => m.slug === chatGptDirect.selectedModelSlug)?.displayName
                || chatGptDirect.models[0]?.displayName
                || t("ChatGPT 官方直连", "ChatGPT Plan Direct")}
            </strong>
            <small>
              {t("通过 ", "Official PKCE via ")}
              <code className="bm-right-inline-code">reasoning.effort</code>
              {t(" 独立调度 · 零静默付费", " · zero API fallback")}
            </small>
          </div>
          <ThinkingDepthSlider
            effort={chatGptDirect.selectedEffort}
            supportedEfforts={supportedChatGptDirectEfforts(chatGptDirect.selectedModelSlug)}
            defaultEffort="medium"
            isOrchestrator={false}
            modelShortName={chatGptDirect.models.find(m => m.slug === chatGptDirect.selectedModelSlug)?.displayName}
            character="codex"
            disabled={busy}
            locale={locale}
            onChange={chatGptDirect.onChangeEffort}
          />
        </div>
      ) : isApiOrLocalTab ? (
        <div className="bm-right-inspector-stack">
          <div className="bm-right-model-summary">
            <strong>
              {activeTab === "favorites"
                ? (llmConfig.model || t("本机免费模型", "Local Free Model"))
                : activeTab === "api"
                  ? (localFreeModels.length > 0
                      ? t(`已发现 ${localFreeModels.length} 个本机免费模型`, `${localFreeModels.length} local free models`)
                      : (llmConfig.model || t("自定义端点", "Custom Endpoint")))
                  : t("统一 CLI 与本地调度", "Unified CLI Routing")}
            </strong>
            <small>
              {activeTab === "favorites"
                ? (llmConfig.provider === "ollama"
                    ? t("Ollama 本机推理 · 零云端外发 · 免费无限使用", "Ollama local inference · zero cloud egress · free")
                    : t("当前已选直连端点，可在上方收藏列表中随时切回 Antigravity 或 Codex。", "Direct configured endpoint. Switch back to Antigravity or Codex anytime on the left."))
                : activeTab === "api"
                  ? t("自动探测本机 Ollama / LM Studio 与 OpenCode 免费模型，点选即用。", "Auto-discovers local Ollama / LM Studio & OpenCode free models.")
                  : t("在系统设置管理多引擎默认路由策略。", "Manage multi-engine policy in System Settings.")}
            </small>
          </div>
          <div className="bm-thinking-card">
            <ThinkingCharacterPreview
              key={endpointCharacter}
              character={endpointCharacter}
              effortForm={endpointForm}
              locale={locale}
            />
          </div>
          <div className="bm-thinking-card is-channel-card">
            <div className="bm-slider-header">
              <span className="bm-thinking-kicker">{t("当前激活配置", "Active Endpoint")}</span>
              <span className="bm-thinking-tier-value" data-effort="medium">
                {llmConfig.provider === "ollama" ? t("本机免费", "Local") : llmConfig.provider}
              </span>
            </div>
            <div className="bm-right-endpoint-meta">
              <code>{llmConfig.model || t("未选择", "None")}</code>
              {llmConfig.baseUrl && <span>{llmConfig.baseUrl}</span>}
            </div>
            <button type="button" className="bm-account-ghost-btn is-full" onClick={onOpenSettings}>
              {t("打开模型设置…", "Open Model Settings…")}
            </button>
          </div>
        </div>
      ) : (
        <div className="bm-right-inspector-stack">
          <div className="bm-right-model-summary">
            <strong>
              {activeNativeProvider && activeNativeDescriptor
                ? activeNativeDescriptor.name
                : activeAntigravityDescriptor.isOrchestrator
                  ? `Orchestrator · ${extractOrchestratorPlannerName(activeAntigravityDescriptor)}`
                  : activeAntigravityDescriptor.name}
            </strong>
            <small>
              {activeNativeProvider === "claude-code" ? (
                <>
                  {t("通过 ", "Isolated Claude Code via ")}
                  <code className="bm-right-inline-code">--model</code>
                  {t(" 与 ", " & ")}
                  <code className="bm-right-inline-code">--effort</code>
                  {t(" 隔离调度", "")}
                </>
              ) : activeNativeProvider === "codex" ? (
                <>
                  {t("通过 ", "Isolated Codex CLI via ")}
                  <code className="bm-right-inline-code">model_reasoning_effort</code>
                  {t(" 独立调度", "")}
                </>
              ) : activeNativeProvider === "gemini-cli" ? (
                t("受控隔离沙箱槽位 · 动态扫描已安装 CLI 目录", "Sandboxed Gemini CLI · dynamic catalog")
              ) : activeAntigravityDescriptor.isOrchestrator ? (
                t("官方 Orchestrator · 选择下方 Planner 规划主模型", "Official Orchestrator · choose Planner below")
              ) : (
                <>
                  {t("官方 ", "Official ")}
                  <code className="bm-right-inline-code">agy acp</code>
                  {t(" 实时模型目录 · 独立账号隔离", " · live catalog & isolated slot")}
                </>
              )}
            </small>
          </div>

          {showOrchestratorPlannerCard && (
            <div className="bm-planner-card" role="group" aria-label={t("Orchestrator Planner 选择", "Orchestrator Planner selection")}>
              <div className="bm-slider-header">
                <span className="bm-thinking-kicker">Planner</span>
                <span className="bm-thinking-tier-value" data-effort="high">
                  {extractOrchestratorPlannerName(
                    orchestratorPlanners.find(m => m.id === activeOrchestratorId) ?? orchestratorPlanners[0]!,
                  )}
                </span>
              </div>
              <div className="bm-planner-list">
                {orchestratorPlanners.map(planner => {
                  const isCurrent = planner.id === (activeOrchestratorId || activeAntigravityDescriptor.id);
                  const plannerTitle = extractOrchestratorPlannerName(planner);
                  return (
                    <button
                      key={planner.id}
                      type="button"
                      disabled={busy}
                      data-planner-model-id={planner.id}
                      aria-pressed={isCurrent}
                      className={`bm-planner-option ${isCurrent ? "is-selected" : ""}`}
                      onClick={() => onSelectAntigravityModel(planner.id)}
                    >
                      <span className="bm-planner-option-label">
                        <strong>{plannerTitle}</strong>
                        <small>{planner.name}</small>
                      </span>
                      {planner.deprecated && (
                        <span className="bm-picker-micro-badge">{t("旧版", "Legacy")}</span>
                      )}
                      {isCurrent && <Check size={12} strokeWidth={2.5} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeNativeProvider === "gemini-cli" ? (
            <p className="bm-account-hint">{t("当前 Gemini CLI 适配器不发送显式推理强度；由 CLI 和模型默认设置决定。", "This Gemini CLI adapter does not send an explicit reasoning effort; the CLI/model defaults apply.")}</p>
          ) : activeNativeProvider && activeNativeDescriptor ? (
            <ThinkingDepthSlider
              effort={selectedNativeEffortByProvider[activeNativeProvider]}
              supportedEfforts={activeNativeDescriptor.supportedEfforts}
              defaultEffort={activeNativeDescriptor.defaultEffort}
              isOrchestrator={false}
              modelShortName={activeNativeDescriptor.shortName}
              character={identifySelectedPetAgent({ kind: "native", runtimeId: activeNativeProvider })?.family ?? "local"}
              disabled={busy}
              locale={locale}
              onChange={eff => onChangeNativeEffort(activeNativeProvider, eff)}
            />
          ) : (
            <ThinkingDepthSlider
              effort={selectedEffort}
              supportedEfforts={activeAntigravityDescriptor.supportedEfforts}
              defaultEffort={activeAntigravityDescriptor.defaultEffort ?? "high"}
              isOrchestrator={activeAntigravityDescriptor.isOrchestrator}
              modelShortName={activeAntigravityDescriptor.shortName}
              character="antigravity"
              disabled={busy}
              locale={locale}
              onChange={onChangeEffort}
            />
          )}
        </div>
      )}
      {quotaTriggerControl}
    </div>
  );
}
