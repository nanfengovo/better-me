import { Check, ChevronRight, Cpu, Settings2, Terminal } from "lucide-react";
import type {
  AgentRoutingPolicy,
  AntigravityEffortLevel,
  AntigravityModelDescriptor,
  NativeCliModelDescriptor,
  NativeProviderId,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import {
  ChatGptBlossomMark,
  ClaudeSparkMark,
  GeminiSparkleMark,
  OrchestratorClusterMark,
} from "./ProviderBrandMarks";
import { effortDisplayLabel } from "./ThinkingDepthSlider";
import {
  clampEffortForDescriptor,
  formatModelRowDisplay,
  getOtherLocalCliOptions,
  type PickerProviderTab,
} from "./modelPickerTypesAndHelpers";

export interface ModelPickerModelCatalogProps {
  activeTab: PickerProviderTab;
  isAntigravityOrFavTab: boolean;
  activeNativeProvider: "claude-code" | "codex" | "gemini-cli" | null;
  visibleAntigravityModels: readonly AntigravityModelDescriptor[];
  activeNativeCatalog: readonly NativeCliModelDescriptor[];
  parsedSelectedBaseModelId: string;
  selectedSelectionKind: "current" | "chatgpt" | "antigravity" | "native";
  selectedEffort: AntigravityEffortLevel;
  selectedNativeProviderId?: NativeProviderId;
  selectedNativeModelByProvider: Record<"claude-code" | "codex" | "gemini-cli", string>;
  selectedNativeEffortByProvider: Record<"claude-code" | "codex" | "gemini-cli", AntigravityEffortLevel>;
  searchQuery: string;
  llmConfig: LlmConfig;
  isRoutingManaged: boolean;
  routingPolicy?: AgentRoutingPolicy | null;
  busy: boolean;
  isZh: boolean;
  t: (zh: string, en: string) => string;
  onSelectAntigravityModel: (modelId: string, effort?: AntigravityEffortLevel) => void;
  onSelectNativeModel: (providerId: "claude-code" | "codex" | "gemini-cli", modelId: string, effort: AntigravityEffortLevel) => void;
  onSelectConfiguredApi: () => void;
  onSelectOpenCodeSlot: () => void;
  onSelectLocalCli: (runtimeId: string) => void;
  onOpenSettings?: () => void;
}

export function ModelPickerModelCatalog({
  activeTab,
  isAntigravityOrFavTab,
  activeNativeProvider,
  visibleAntigravityModels,
  activeNativeCatalog,
  parsedSelectedBaseModelId,
  selectedSelectionKind,
  selectedEffort,
  selectedNativeProviderId,
  selectedNativeModelByProvider,
  selectedNativeEffortByProvider,
  searchQuery,
  llmConfig,
  isRoutingManaged,
  routingPolicy,
  busy,
  isZh,
  t,
  onSelectAntigravityModel,
  onSelectNativeModel,
  onSelectConfiguredApi,
  onSelectOpenCodeSlot,
  onSelectLocalCli,
  onOpenSettings,
}: ModelPickerModelCatalogProps) {
  return (
    <div className="bm-picker-model-scroll" role="listbox" aria-label={t("可用模型列表", "Available models")}>
      {isAntigravityOrFavTab && (
        <>
          {visibleAntigravityModels.map((item, idx) => {
            const isSelected =
              !isRoutingManaged
              && selectedSelectionKind === "antigravity"
              && parsedSelectedBaseModelId === item.id;
            const rowEffort = clampEffortForDescriptor(item, isSelected ? selectedEffort : (item.defaultEffort ?? "medium"));
            const display = formatModelRowDisplay(item);
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={busy}
                data-model-id={item.id}
                className="bm-picker-model-row"
                onClick={() => onSelectAntigravityModel(item.id, clampEffortForDescriptor(item, selectedEffort))}
              >
                <span className="bm-picker-model-main">
                  <span className={`bm-picker-model-glyph ${isSelected ? "is-selected" : ""}`}>
                    {item.family === "claude" ? (
                      <ClaudeSparkMark size={15} active={isSelected} />
                    ) : item.family === "orchestrator" ? (
                      <OrchestratorClusterMark size={15} active={isSelected} />
                    ) : (
                      <GeminiSparkleMark size={15} active={isSelected} />
                    )}
                  </span>
                  <span className="bm-picker-model-title-group">
                    <span className="bm-picker-model-name">{display.title}</span>
                    {display.orchestratorSub ? (
                      <span className="bm-picker-row-orch-sub">{display.orchestratorSub}</span>
                    ) : rowEffort ? (
                      <span className="bm-picker-row-effort" data-effort={rowEffort}>{effortDisplayLabel(rowEffort)}</span>
                    ) : null}
                    {display.isNew && <span className="bm-picker-micro-badge">{isZh ? "新" : "New"}</span>}
                    {display.capBadge && <span className="bm-picker-micro-badge is-cap">{display.capBadge}</span>}
                  </span>
                </span>
                <span className="bm-picker-model-meta">
                  {idx < 8 && <span className="bm-picker-kbd">{`⌘${idx + 1}`}</span>}
                  {isSelected ? (
                    <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />
                  ) : item.isOrchestrator ? (
                    <ChevronRight size={13} className="bm-picker-row-chevron" aria-hidden="true" />
                  ) : null}
                </span>
              </button>
            );
          })}

          {activeTab === "favorites" && (!searchQuery || (llmConfig.model || "").toLowerCase().includes(searchQuery.trim().toLowerCase())) && (
            <button
              type="button"
              role="option"
              aria-selected={!isRoutingManaged && selectedSelectionKind === "current"}
              disabled={busy}
              className="bm-picker-model-row"
              onClick={onSelectConfiguredApi}
            >
              <span className="bm-picker-model-main">
                <span className="bm-picker-model-glyph"><Cpu size={14} aria-hidden="true" /></span>
                <span className="bm-picker-model-title-group">
                  <span className="bm-picker-model-name">{llmConfig.model || t("当前配置 API 模型", "Configured API model")}</span>
                  <span className="bm-picker-row-effort" data-effort="medium">API</span>
                </span>
              </span>
              <span className="bm-picker-model-meta">
                {!isRoutingManaged && selectedSelectionKind === "current" && (
                  <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />
                )}
              </span>
            </button>
          )}
          {visibleAntigravityModels.length === 0 && (
            <p className="chatgpt-composer-empty" role="status">{t("没有匹配的模型，请调整关键词。", "No matching models found.")}</p>
          )}
        </>
      )}

      {activeNativeProvider && (
        <>
          {activeNativeCatalog.map((item, idx) => {
            const isSelected =
              !isRoutingManaged
              && selectedSelectionKind === "native"
              && selectedNativeProviderId === activeNativeProvider
              && selectedNativeModelByProvider[activeNativeProvider] === item.id;
            const activeEff = selectedNativeEffortByProvider[activeNativeProvider];
            const rowEffort = clampEffortForDescriptor(item, isSelected ? activeEff : item.defaultEffort) ?? item.defaultEffort;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={busy}
                data-model-id={item.id}
                className="bm-picker-model-row"
                onClick={() => onSelectNativeModel(activeNativeProvider, item.id, clampEffortForDescriptor(item, activeEff) ?? item.defaultEffort)}
              >
                <span className="bm-picker-model-main">
                  <span className={`bm-picker-model-glyph ${isSelected ? "is-selected" : ""}`}>
                    {activeNativeProvider === "claude-code" ? (
                      <ClaudeSparkMark size={15} active={isSelected} />
                    ) : activeNativeProvider === "codex" ? (
                      <ChatGptBlossomMark size={14} />
                    ) : (
                      <GeminiSparkleMark size={15} active={isSelected} />
                    )}
                  </span>
                  <span className="bm-picker-model-title-group">
                    <span className="bm-picker-model-name">{item.name}</span>
                    <span className="bm-picker-row-effort" data-effort={rowEffort}>{effortDisplayLabel(rowEffort)}</span>
                    {item.recommended && <span className="bm-picker-micro-badge">{isZh ? "推荐" : "Top"}</span>}
                  </span>
                </span>
                <span className="bm-picker-model-meta">
                  {idx < 8 && <span className="bm-picker-kbd">{`⌘${idx + 1}`}</span>}
                  {isSelected && <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />}
                </span>
              </button>
            );
          })}
          {activeNativeCatalog.length === 0 && (
            <p className="chatgpt-composer-empty" role="status">{t("没有匹配的模型，请调整关键词。", "No matching models found.")}</p>
          )}
        </>
      )}

      {activeTab === "api" && (
        <>
          <button
            type="button"
            role="option"
            aria-selected={!isRoutingManaged && selectedSelectionKind === "current"}
            disabled={busy}
            className="bm-picker-model-row"
            onClick={onSelectConfiguredApi}
          >
            <span className="bm-picker-model-main">
              <span className="bm-picker-model-glyph"><Cpu size={15} aria-hidden="true" /></span>
              <span className="bm-picker-model-title-group">
                <span className="bm-picker-model-name">{llmConfig.model || t("当前配置模型", "Configured model")}</span>
                <span className="bm-picker-row-orch-sub">{llmConfig.provider}</span>
              </span>
            </span>
            <span className="bm-picker-model-meta">
              {!isRoutingManaged && selectedSelectionKind === "current" && (
                <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />
              )}
            </span>
          </button>
          <div className="chatgpt-composer-signin-box" style={{ padding: "6px 4px" }}>
            <button type="button" className="bm-picker-login-btn" onClick={onOpenSettings}>
              <Settings2 size={13} />
              <span>{t("配置 API Key / Ollama 地址", "Configure API Key / Ollama")}</span>
            </button>
          </div>
        </>
      )}

      {activeTab === "local" && (
        <>
          <button
            type="button"
            role="option"
            aria-selected={!isRoutingManaged && selectedSelectionKind === "native" && selectedNativeProviderId === "opencode"}
            disabled={busy}
            data-model-id="opencode"
            className="bm-picker-model-row"
            onClick={onSelectOpenCodeSlot}
          >
            <span className="bm-picker-model-main">
              <span className="bm-picker-model-glyph"><Terminal size={14} aria-hidden="true" /></span>
              <span className="bm-picker-model-title-group">
                <span className="bm-picker-model-name">{t("OpenCode CLI (直选隔离槽)", "OpenCode CLI (Isolated slot)")}</span>
                <span className="bm-picker-row-orch-sub">CLI</span>
              </span>
            </span>
            <span className="bm-picker-model-meta">
              {!isRoutingManaged && selectedSelectionKind === "native" && selectedNativeProviderId === "opencode" && (
                <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />
              )}
            </span>
          </button>

          {getOtherLocalCliOptions(t)
            .filter(opt => !searchQuery || opt.label.toLowerCase().includes(searchQuery.trim().toLowerCase()))
            .map(opt => {
              const selected = isRoutingManaged && routingPolicy?.preferred === opt.id;
              return (
                <button
                  key={`routing-${opt.id}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={busy || !routingPolicy}
                  className="bm-picker-model-row"
                  onClick={() => onSelectLocalCli(opt.id)}
                >
                  <span className="bm-picker-model-main">
                    <span className="bm-picker-model-glyph"><Terminal size={14} aria-hidden="true" /></span>
                    <span className="bm-picker-model-title-group">
                      <span className="bm-picker-model-name">{opt.label}</span>
                      <span className="bm-picker-row-orch-sub">{opt.sub}</span>
                    </span>
                  </span>
                  <span className="bm-picker-model-meta">
                    {selected && <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />}
                  </span>
                </button>
              );
            })}
          {!routingPolicy && (
            <p className="chatgpt-composer-subhint" style={{ padding: "6px 8px" }}>
              {t("打开系统设置可扫描并配置本机 CLI 统一路由底座。", "Open settings to scan and configure local CLI runtimes.")}
            </p>
          )}
        </>
      )}
    </div>
  );
}
