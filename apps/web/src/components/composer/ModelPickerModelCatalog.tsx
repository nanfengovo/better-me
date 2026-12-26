import { Check, ChevronRight, Cpu, RefreshCw, Settings2, Sparkles, Star, Terminal } from "lucide-react";
import {
  parseAntigravityModelSlug,
  type AgentRoutingPolicy,
  type AntigravityEffortLevel,
  type AntigravityModelDescriptor,
  type ChatGptModel,
  type LocalFreeModelDescriptor,
  type NativeCliModelDescriptor,
  type NativeProviderId,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import type { FavoriteModelEntry } from "../../lib/favorite-models";
import { AgentBrandIcon } from "../AgentBrandIcon";
import {
  AntigravityArchMark,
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
  supportedChatGptDirectEfforts,
  type ChatGptDirectPickerControllerProps,
  type ChatGptSubMode,
  type PickerProviderTab,
} from "./modelPickerTypesAndHelpers";

export interface ModelPickerModelCatalogProps {
  activeTab: PickerProviderTab;
  chatGptSubMode: ChatGptSubMode;
  activeNativeProvider: "claude-code" | "codex" | "gemini-cli" | null;
  nativeProviderDefaultEffort?: boolean;
  visibleAntigravityModels: readonly AntigravityModelDescriptor[];
  activeNativeCatalog: readonly NativeCliModelDescriptor[];
  parsedSelectedBaseModelId: string;
  selectedSelectionKind: "current" | "chatgpt" | "antigravity" | "native" | "native-local";
  selectedEffort: AntigravityEffortLevel;
  selectedNativeProviderId?: NativeProviderId;
  selectedNativeModelByProvider: Record<"claude-code" | "codex" | "gemini-cli", string>;
  selectedNativeEffortByProvider: Record<"claude-code" | "codex" | "gemini-cli", AntigravityEffortLevel>;
  searchQuery: string;
  llmConfig: LlmConfig;
  localFreeModels: readonly LocalFreeModelDescriptor[];
  localFreeLoading: boolean;
  onRefreshLocalFreeModels: () => void;
  onSelectLocalFreeModel: (item: LocalFreeModelDescriptor) => void;
  favorites: readonly FavoriteModelEntry[];
  hasCustomizedFavorites: boolean;
  isFavorite: (key: string) => boolean;
  onToggleFavorite: (entry: FavoriteModelEntry) => void;
  onRestoreDefaultFavorites: () => void;
  onSelectFavorite: (entry: FavoriteModelEntry) => void;
  chatGptDirect: ChatGptDirectPickerControllerProps;
  isRoutingManaged: boolean;
  routingPolicy?: AgentRoutingPolicy | null;
  busy: boolean;
  isZh: boolean;
  t: (zh: string, en: string) => string;
  onSelectAntigravityModel: (modelId: string, effort?: AntigravityEffortLevel) => void;
  onSelectNativeModel: (providerId: "claude-code" | "codex" | "gemini-cli", modelId: string, effort: AntigravityEffortLevel) => void;
  onSelectConfiguredApi: () => void;
  openCodeSlotLabel?: string;
  onSelectOpenCodeSlot: () => void;
  onSelectLocalCli: (runtimeId: string) => void;
  onOpenSettings?: () => void;
}

function favoriteIconForEntry(entry: FavoriteModelEntry, selected: boolean) {
  if (entry.kind === "antigravity") {
    if (entry.modelId.includes("orchestrator")) return <OrchestratorClusterMark size={15} active={selected} />;
    if (entry.modelId.includes("claude")) return <ClaudeSparkMark size={15} active={selected} />;
    return <AntigravityArchMark size={15} />;
  }
  if (entry.kind === "native-cli") {
    if (entry.providerId === "claude-code") return <ClaudeSparkMark size={15} active={selected} />;
    if (entry.providerId === "codex") return <ChatGptBlossomMark size={14} />;
    if (entry.providerId === "gemini-cli") return <GeminiSparkleMark size={15} active={selected} />;
  }
  if (entry.kind === "chatgpt") return <ChatGptBlossomMark size={14} />;
  if (entry.kind === "local-free") {
    if (entry.localSource === "opencode-free") return <AgentBrandIcon id="opencode" />;
    return <AgentBrandIcon id="ollama" />;
  }
  return <Cpu size={14} aria-hidden="true" />;
}

export function buildAntigravityFavoriteEntry(item: AntigravityModelDescriptor): FavoriteModelEntry {
  const display = formatModelRowDisplay(item);
  return {
    key: `antigravity:${item.isOrchestrator ? "orchestrator" : item.id}`,
    kind: "antigravity",
    modelId: item.id,
    title: display.title,
    subtitle: display.orchestratorSub ? `Antigravity · ${display.orchestratorSub}` : "Antigravity",
  };
}

export function buildNativeFavoriteEntry(
  providerId: "claude-code" | "codex" | "gemini-cli",
  item: NativeCliModelDescriptor,
): FavoriteModelEntry {
  const shortProvider =
    providerId === "claude-code" ? "Claude" : providerId === "codex" ? "Codex" : "Gemini";
  return {
    key: `native-cli:${providerId}:${item.id}`,
    kind: "native-cli",
    providerId,
    modelId: item.id,
    title: item.name,
    subtitle: shortProvider,
  };
}

export function buildChatGptFavoriteEntry(item: ChatGptModel): FavoriteModelEntry {
  return {
    key: `chatgpt:${item.slug}`,
    kind: "chatgpt",
    modelId: item.slug,
    title: item.displayName,
    subtitle: "ChatGPT",
  };
}

export function buildLocalFreeFavoriteEntry(item: LocalFreeModelDescriptor): FavoriteModelEntry {
  const sourceLabel =
    item.source === "ollama"
      ? "Ollama 本机免费"
      : item.source === "lmstudio"
        ? "LM Studio"
        : "OpenCode Free";
  return {
    key: `local-free:${item.source}:${item.id}`,
    kind: "local-free",
    modelId: item.id,
    title: item.name,
    subtitle: item.parameterSize ? `${sourceLabel} · ${item.parameterSize}` : sourceLabel,
    localSource: item.source,
    baseUrl: item.baseUrl,
  };
}

function FavoriteStarButton({
  active,
  disabled,
  t,
  onToggle,
}: {
  active: boolean;
  disabled?: boolean;
  t: (zh: string, en: string) => string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      aria-label={active ? t("取消收藏模型", "Remove from favorites") : t("收藏模型", "Add to favorites")}
      title={active ? t("取消收藏", "Unstar") : t("加入 ★ 收藏", "Add to ★ Favorites")}
      className={`bm-picker-fav-btn ${active ? "is-active" : ""}`}
      onClick={onToggle}
    >
      <Star size={12} strokeWidth={1.9} fill={active ? "currentColor" : "none"} aria-hidden="true" />
    </button>
  );
}

export function ModelPickerModelCatalog({
  activeTab,
  chatGptSubMode,
  activeNativeProvider,
  nativeProviderDefaultEffort,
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
  localFreeModels,
  localFreeLoading,
  onRefreshLocalFreeModels,
  onSelectLocalFreeModel,
  favorites,
  hasCustomizedFavorites,
  isFavorite,
  onToggleFavorite,
  onRestoreDefaultFavorites,
  onSelectFavorite,
  chatGptDirect,
  isRoutingManaged,
  routingPolicy,
  busy,
  isZh,
  t,
  onSelectAntigravityModel,
  onSelectNativeModel,
  onSelectConfiguredApi,
  openCodeSlotLabel,
  onSelectOpenCodeSlot,
  onSelectLocalCli,
  onOpenSettings,
}: ModelPickerModelCatalogProps) {
  const q = searchQuery.trim().toLowerCase();
  const matchesQuery = (...parts: Array<string | undefined>) =>
    !q || parts.some(part => (part ?? "").toLowerCase().includes(q));

  const filteredFavorites = favorites.filter(entry =>
    matchesQuery(entry.title, entry.subtitle, entry.modelId),
  );

  const filteredLocalFree = localFreeModels.filter(item =>
    matchesQuery(item.name, item.id, item.source, item.family, item.parameterSize),
  );

  const filteredChatGptModels = chatGptDirect.models.filter(item =>
    matchesQuery(item.displayName, item.slug),
  );

  const configuredMatchesListedLocal = localFreeModels.some(
    item => item.source !== "opencode-free" && item.id === llmConfig.model,
  );
  const showConfiguredApiRow =
    Boolean(llmConfig.model)
    && !configuredMatchesListedLocal
    && matchesQuery(llmConfig.model, llmConfig.provider);

  return (
    <div className="bm-picker-model-scroll" role="listbox" aria-label={t("可用模型列表", "Available models")}>
      {activeTab === "favorites" && (
        <>
          {filteredFavorites.map((entry, idx) => {
            const isSelected = !isRoutingManaged && (() => {
              if (entry.kind === "antigravity") {
                if (selectedSelectionKind !== "antigravity") return false;
                const entryBaseId = parseAntigravityModelSlug(entry.modelId, visibleAntigravityModels).baseModelId;
                if (entryBaseId.includes("orchestrator")) {
                  return parsedSelectedBaseModelId.includes("orchestrator");
                }
                return parsedSelectedBaseModelId === entryBaseId;
              }
              if (entry.kind === "native-cli") {
                return (
                  selectedSelectionKind === "native"
                  && selectedNativeProviderId === entry.providerId
                  && entry.providerId !== "opencode"
                  && Boolean(entry.providerId)
                  && selectedNativeModelByProvider[entry.providerId as "claude-code" | "codex" | "gemini-cli"] === entry.modelId
                );
              }
              if (entry.kind === "chatgpt") {
                return selectedSelectionKind === "chatgpt" && chatGptDirect.selectedModelSlug === entry.modelId;
              }
              if (entry.kind === "local-free") {
                if (entry.localSource === "opencode-free") {
                  return selectedSelectionKind === "native" && selectedNativeProviderId === "opencode";
                }
                return selectedSelectionKind === "current" && llmConfig.model === entry.modelId;
              }
              return selectedSelectionKind === "current";
            })();

            return (
              <div key={entry.key} className="bm-picker-model-row-shell" data-selected={isSelected || undefined}>
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={busy}
                  data-model-id={entry.modelId}
                  className="bm-picker-model-row"
                  onClick={() => onSelectFavorite(entry)}
                >
                  <span className="bm-picker-model-main">
                    <span className={`bm-picker-model-glyph ${isSelected ? "is-selected" : ""}`}>
                      {favoriteIconForEntry(entry, isSelected)}
                    </span>
                    <span className="bm-picker-model-title-group">
                      <span className="bm-picker-model-name">{entry.title}</span>
                      {entry.subtitle && (
                        <span className="bm-picker-row-orch-sub">{entry.subtitle}</span>
                      )}
                      {entry.kind === "local-free" && (
                        <span className="bm-picker-micro-badge is-free">{t("免费", "Free")}</span>
                      )}
                    </span>
                  </span>
                  <span className="bm-picker-model-meta">
                    {idx < 8 && <span className="bm-picker-kbd">{`⌘${idx + 1}`}</span>}
                    {isSelected && <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />}
                  </span>
                </button>
                <FavoriteStarButton
                  active
                  disabled={busy}
                  t={t}
                  onToggle={() => onToggleFavorite(entry)}
                />
              </div>
            );
          })}

          {filteredFavorites.length === 0 && (
            <div className="bm-picker-empty-box" role="status">
              <p className="chatgpt-composer-empty">
                {q
                  ? t("收藏中无匹配模型，请调整关键词。", "No matching starred models.")
                  : t("还没有收藏模型。在各模型行右侧点击 ☆ 即可收藏常用模型。", "No starred models yet. Click ☆ beside any model to bookmark it.")}
              </p>
              {!q && hasCustomizedFavorites && (
                <button
                  type="button"
                  className="bm-account-ghost-btn"
                  onClick={onRestoreDefaultFavorites}
                >
                  <Sparkles size={11} aria-hidden="true" />
                  <span>{t("恢复推荐收藏", "Restore suggested stars")}</span>
                </button>
              )}
            </div>
          )}
        </>
      )}

      {activeTab === "antigravity" && (
        <>
          {visibleAntigravityModels.map((item, idx) => {
            const isSelected =
              !isRoutingManaged
              && selectedSelectionKind === "antigravity"
              && (item.isOrchestrator
                ? parsedSelectedBaseModelId.includes("orchestrator")
                : parsedSelectedBaseModelId === item.id);
            const rowEffort = clampEffortForDescriptor(item, isSelected ? selectedEffort : (item.defaultEffort ?? "medium"));
            const display = formatModelRowDisplay(item);
            const favEntry = buildAntigravityFavoriteEntry(item);
            const starred = isFavorite(favEntry.key);
            return (
              <div key={item.isOrchestrator ? "orchestrator-group" : item.id} className="bm-picker-model-row-shell" data-selected={isSelected || undefined}>
                <button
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
                      ) : item.isOrchestrator ? (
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
                      {display.deprecated && (
                        <span className="bm-picker-micro-badge">{isZh ? "旧版" : "Legacy"}</span>
                      )}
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
                <FavoriteStarButton
                  active={starred}
                  disabled={busy}
                  t={t}
                  onToggle={() => onToggleFavorite(favEntry)}
                />
              </div>
            );
          })}
          {visibleAntigravityModels.length === 0 && (
            <p className="chatgpt-composer-empty" role="status">{t("没有匹配的模型，请调整关键词。", "No matching models found.")}</p>
          )}
        </>
      )}

      {activeTab === "chatgpt" && chatGptSubMode === "direct" && (
        <>
          {chatGptDirect.connectedWithSharing && chatGptDirect.activeProfile ? (
            filteredChatGptModels.length > 0 ? (
              filteredChatGptModels.map((item, idx) => {
                const isSelected =
                  !isRoutingManaged
                  && chatGptDirect.isChatGptSelected
                  && chatGptDirect.selectedProfileId === chatGptDirect.activeProfile!.id
                  && chatGptDirect.selectedModelSlug === item.slug;
                const favEntry = buildChatGptFavoriteEntry(item);
                const starred = isFavorite(favEntry.key);
                return (
                  <div key={item.slug} className="bm-picker-model-row-shell" data-selected={isSelected || undefined}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={busy}
                      data-model-id={item.slug}
                      className="bm-picker-model-row"
                      onClick={() => chatGptDirect.onSelectChatGptModel(item.slug)}
                    >
                      <span className="bm-picker-model-main">
                        <span className={`bm-picker-model-glyph ${isSelected ? "is-selected" : ""}`}>
                          <ChatGptBlossomMark size={14} />
                        </span>
                        <span className="bm-picker-model-title-group">
                          <span className="bm-picker-model-name">{item.displayName}</span>
                          {supportedChatGptDirectEfforts(item.slug).length > 0 && isSelected ? (
                            <span className="bm-picker-row-effort" data-effort={chatGptDirect.selectedEffort}>
                              {effortDisplayLabel(chatGptDirect.selectedEffort)}
                            </span>
                          ) : (
                            <span className="bm-picker-row-orch-sub">ChatGPT Plan</span>
                          )}
                        </span>
                      </span>
                      <span className="bm-picker-model-meta">
                        {idx < 8 && <span className="bm-picker-kbd">{`⌘${idx + 1}`}</span>}
                        {isSelected && <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />}
                      </span>
                    </button>
                    <FavoriteStarButton
                      active={starred}
                      disabled={busy}
                      t={t}
                      onToggle={() => onToggleFavorite(favEntry)}
                    />
                  </div>
                );
              })
            ) : (
              <p className="chatgpt-composer-empty" role="status">
                {chatGptDirect.loadingModels
                  ? t("正在同步账号可用模型…", "Syncing available models…")
                  : chatGptDirect.modelError || (q
                    ? t("没有匹配的 ChatGPT 模型，请调整关键词。", "No matching ChatGPT models.")
                    : t("该账号暂未返回可用模型，请点击刷新。", "No models returned yet. Try refreshing."))}
              </p>
            )
          ) : (
            <p className="chatgpt-composer-empty" role="status">
              {t("上方完成 ChatGPT 授权后，即可同步并选用你的订阅模型。", "Connect or renew your ChatGPT session above to list and select models.")}
            </p>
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
            const favEntry = buildNativeFavoriteEntry(activeNativeProvider, item);
            const starred = isFavorite(favEntry.key);
            return (
              <div key={item.id} className="bm-picker-model-row-shell" data-selected={isSelected || undefined}>
                <button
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
                      {activeNativeProvider === "gemini-cli" || nativeProviderDefaultEffort
                        ? <span className="bm-picker-row-orch-sub">{nativeProviderDefaultEffort ? t("服务商默认", "Provider default") : t("CLI 默认", "CLI default")}</span>
                        : <span className="bm-picker-row-effort" data-effort={rowEffort}>{effortDisplayLabel(rowEffort)}</span>}
                      {item.recommended && <span className="bm-picker-micro-badge">{isZh ? "推荐" : "Top"}</span>}
                    </span>
                  </span>
                  <span className="bm-picker-model-meta">
                    {idx < 8 && <span className="bm-picker-kbd">{`⌘${idx + 1}`}</span>}
                    {isSelected && <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />}
                  </span>
                </button>
                <FavoriteStarButton
                  active={starred}
                  disabled={busy}
                  t={t}
                  onToggle={() => onToggleFavorite(favEntry)}
                />
              </div>
            );
          })}
          {activeNativeCatalog.length === 0 && (
            <p className="chatgpt-composer-empty" role="status">{t("没有匹配的模型，请调整关键词。", "No matching models found.")}</p>
          )}
        </>
      )}

      {activeTab === "api" && (
        <>
          {filteredLocalFree.map((item, idx) => {
            const isSelected =
              !isRoutingManaged
              && (item.source === "opencode-free"
                ? selectedSelectionKind === "native" && selectedNativeProviderId === "opencode"
                : selectedSelectionKind === "current" && llmConfig.provider === "ollama" && llmConfig.model === item.id);
            const favEntry = buildLocalFreeFavoriteEntry(item);
            const starred = isFavorite(favEntry.key);
            const sourceShort =
              item.source === "ollama" ? "Ollama" : item.source === "lmstudio" ? "LM Studio" : "OpenCode";
            const specLabel = [sourceShort, item.parameterSize, item.quantization].filter(Boolean).join(" · ");
            return (
              <div key={`${item.source}:${item.id}`} className="bm-picker-model-row-shell" data-selected={isSelected || undefined}>
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={busy}
                  data-model-id={item.id}
                  data-local-source={item.source}
                  className="bm-picker-model-row"
                  onClick={() => onSelectLocalFreeModel(item)}
                >
                  <span className="bm-picker-model-main">
                    <span className={`bm-picker-model-glyph ${isSelected ? "is-selected" : ""}`}>
                      <AgentBrandIcon id={item.source === "opencode-free" ? "opencode" : "ollama"} />
                    </span>
                    <span className="bm-picker-model-title-group">
                      <span className="bm-picker-model-name">{item.name}</span>
                      <span className="bm-picker-row-orch-sub">{specLabel}</span>
                      <span className="bm-picker-micro-badge is-free">{t("本机免费", "Free")}</span>
                    </span>
                  </span>
                  <span className="bm-picker-model-meta">
                    {idx < 8 && <span className="bm-picker-kbd">{`⌘${idx + 1}`}</span>}
                    {isSelected && <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />}
                  </span>
                </button>
                <FavoriteStarButton
                  active={starred}
                  disabled={busy}
                  t={t}
                  onToggle={() => onToggleFavorite(favEntry)}
                />
              </div>
            );
          })}

          {showConfiguredApiRow && (
            <div className="bm-picker-model-row-shell" data-selected={(!isRoutingManaged && selectedSelectionKind === "current") || undefined}>
              <button
                type="button"
                role="option"
                aria-selected={!isRoutingManaged && selectedSelectionKind === "current"}
                disabled={busy}
                data-model-id={llmConfig.model}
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
              <FavoriteStarButton
                active={isFavorite(`api-current:${llmConfig.model}`)}
                disabled={busy}
                t={t}
                onToggle={() =>
                  onToggleFavorite({
                    key: `api-current:${llmConfig.model}`,
                    kind: "api-current",
                    modelId: llmConfig.model,
                    title: llmConfig.model,
                    subtitle: llmConfig.provider,
                  })
                }
              />
            </div>
          )}

          {filteredLocalFree.length === 0 && !showConfiguredApiRow && (
            <p className="chatgpt-composer-empty" role="status">
              {localFreeLoading
                ? t("正在扫描本机 Ollama / LM Studio 免费模型…", "Scanning local Ollama / LM Studio models…")
                : t("未在本机检测到运行中的免费模型，请启动 Ollama 或配置自定义 API。", "No running local models detected. Start Ollama or configure a custom API.")}
            </p>
          )}

          <div className="bm-picker-inline-footer-actions">
            <button
              type="button"
              className="bm-account-ghost-btn"
              disabled={busy || localFreeLoading}
              onClick={onRefreshLocalFreeModels}
            >
              <RefreshCw size={11} className={localFreeLoading ? "is-spinning" : ""} aria-hidden="true" />
              <span>{t("重新扫描本机免费模型", "Rescan local free models")}</span>
            </button>
            <button type="button" className="bm-account-ghost-btn" onClick={onOpenSettings}>
              <Settings2 size={11} aria-hidden="true" />
              <span>{t("自定义 API Key…", "Custom API Key…")}</span>
            </button>
          </div>
        </>
      )}

      {activeTab === "local" && (
        <>
          <div className="bm-picker-model-row-shell" data-selected={(!isRoutingManaged && selectedSelectionKind === "native" && selectedNativeProviderId === "opencode") || undefined}>
            <button
              type="button"
              role="option"
              aria-selected={!isRoutingManaged && selectedSelectionKind === "native" && selectedNativeProviderId === "opencode"}
              disabled={busy || !openCodeSlotLabel}
              data-model-id="opencode"
              className="bm-picker-model-row"
              onClick={onSelectOpenCodeSlot}
            >
              <span className="bm-picker-model-main">
                <span className="bm-picker-model-glyph"><Terminal size={14} aria-hidden="true" /></span>
                <span className="bm-picker-model-title-group">
                  <span className="bm-picker-model-name">{t("OpenCode CLI (直选隔离槽)", "OpenCode CLI (Isolated slot)")}</span>
                  <span className="bm-picker-row-orch-sub">{openCodeSlotLabel ?? t("请选择槽位", "Choose a slot")}</span>
                </span>
              </span>
              <span className="bm-picker-model-meta">
                {!isRoutingManaged && selectedSelectionKind === "native" && selectedNativeProviderId === "opencode" && (
                  <Check size={14} strokeWidth={2.3} className="bm-picker-row-check" aria-hidden="true" />
                )}
              </span>
            </button>
          </div>

          {getOtherLocalCliOptions(t)
            .filter(opt => !q || opt.label.toLowerCase().includes(q))
            .map(opt => {
              const selected = isRoutingManaged && routingPolicy?.preferred === opt.id;
              return (
                <div key={`routing-${opt.id}`} className="bm-picker-model-row-shell" data-selected={selected || undefined}>
                  <button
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
                </div>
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
