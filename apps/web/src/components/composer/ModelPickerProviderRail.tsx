import { Cpu, Star, Terminal } from "lucide-react";
import type {
  AntigravityEffortLevel,
  AntigravityModelDescriptor,
  NativeCliModelDescriptor,
} from "@better-me/agent-contracts";
import {
  AntigravityArchMark,
  ChatGptBlossomMark,
  ClaudeSparkMark,
  GeminiSparkleMark,
} from "./ProviderBrandMarks";
import { ThinkingDepthSlider } from "./ThinkingDepthSlider";
import type { PickerProviderTab } from "./modelPickerTypesAndHelpers";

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
        title={t("★ 常用", "★ Favorites")}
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
        aria-label={t("API 与本地 Ollama", "API & Ollama")}
        title={t("API & 本地 Ollama", "API & Local Ollama")}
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
  activeNativeProvider: "claude-code" | "codex" | "gemini-cli" | null;
  activeNativeDescriptor: NativeCliModelDescriptor | undefined;
  activeAntigravityDescriptor: AntigravityModelDescriptor;
  selectedNativeEffortByProvider: Record<"claude-code" | "codex" | "gemini-cli", AntigravityEffortLevel>;
  selectedEffort: AntigravityEffortLevel;
  busy: boolean;
  locale: "zh" | "en";
  t: (zh: string, en: string) => string;
  onChangeNativeEffort: (providerId: "claude-code" | "codex" | "gemini-cli", effort: AntigravityEffortLevel) => void;
  onChangeEffort: (effort: AntigravityEffortLevel) => void;
  quotaTriggerControl: React.ReactNode;
}

export function ModelPickerThinkingColumn({
  activeNativeProvider,
  activeNativeDescriptor,
  activeAntigravityDescriptor,
  selectedNativeEffortByProvider,
  selectedEffort,
  busy,
  locale,
  t,
  onChangeNativeEffort,
  onChangeEffort,
  quotaTriggerControl,
}: ModelPickerThinkingColumnProps) {
  return (
    <div className="bm-picker-right-col">
      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div className="bm-right-model-summary">
          <strong>
            {activeNativeProvider && activeNativeDescriptor ? activeNativeDescriptor.name : activeAntigravityDescriptor.name}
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
              t("受控隔离沙箱槽位 · 独立授权调度", "Sandboxed Gemini CLI isolated slot")
            ) : (
              <>
                {t("官方 ", "Official ")}
                <code className="bm-right-inline-code">agy acp</code>
                {t(" 协议直连 · 独立账号隔离", " · isolated account slot")}
              </>
            )}
          </small>
        </div>

        {activeNativeProvider && activeNativeDescriptor ? (
          <ThinkingDepthSlider
            effort={selectedNativeEffortByProvider[activeNativeProvider]}
            supportedEfforts={activeNativeDescriptor.supportedEfforts}
            defaultEffort={activeNativeDescriptor.defaultEffort}
            isOrchestrator={false}
            modelShortName={activeNativeDescriptor.shortName}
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
            disabled={busy}
            locale={locale}
            onChange={onChangeEffort}
          />
        )}
      </div>
      {quotaTriggerControl}
    </div>
  );
}
