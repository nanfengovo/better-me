import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import {
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  NATIVE_CLI_MODEL_CATALOGS,
  parseAntigravityModelSlug,
  resolveNativeCliDefaultModel,
  type AntigravityModelDescriptor,
  type AntigravityProfile,
  type NativeAccountProfile,
  type NativeCliModelDescriptor,
  type NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import { useFavoriteModels, type FavoriteModelEntry } from "../../lib/favorite-models";
import { fetchUsage, type UsageSnapshot } from "../../services/system-status-client";
import { OPEN_STATUS_EVENT } from "../desktop/DynamicIsland";
import { AntigravityAccountDeck } from "./AntigravityAccountDeck";
import { ChatGptDirectPane } from "./ChatGptDirectPane";
import { ModelPickerFooterBar } from "./ModelPickerFooterBar";
import {
  ModelPickerModelCatalog,
  buildAntigravityFavoriteEntry,
  buildLocalFreeFavoriteEntry,
  buildNativeFavoriteEntry,
} from "./ModelPickerModelCatalog";
import { ModelPickerProviderRail, ModelPickerThinkingColumn } from "./ModelPickerProviderRail";
import { NativeLocalLane } from "./NativeLocalLane";
import { NativeCliAccountAuthDeck } from "./NativeCliAccountAuthDeck";
import {
  AntigravityArchMark,
  ChatGptBlossomMark,
  ClaudeSparkMark,
  GeminiSparkleMark,
} from "./ProviderBrandMarks";
import { QuotaCascadeSubPopover, QuotaTriggerControl } from "./QuotaCascadeSubPopover";
import {
  activeNativeProviderForTab,
  clampEffortForDescriptor,
  hasRightThinkingColumn,
  type ChatGptDirectFooterSummary,
  type ChatGptSubMode,
  type ModelPickerPopoverProps,
  type PickerProviderTab,
} from "./modelPickerTypesAndHelpers";
import "./model-picker-popover.css";

export {
  AntigravityArchMark,
  ChatGptBlossomMark,
  ClaudeSparkMark,
  GeminiSparkleMark,
  hasRightThinkingColumn,
  type ChatGptDirectFooterSummary,
  type ChatGptSubMode,
  type ModelPickerPopoverProps,
  type PickerProviderTab,
};

export function ModelPickerPopover({
  menuId,
  align,
  side,
  style,
  popoverRef,
  locale,
  isDark = true,
  t,
  busy,
  llmConfig,
  activeTab,
  onSelectTab,
  chatGptSubMode,
  onChangeChatGptSubMode,
  acpState,
  acpLoading,
  acpLoginHint,
  acpLoginPending,
  acpLoginUrl,
  onCancelAntigravityLogin,
  selectedSelectionKind,
  selectedAntigravityProfileId,
  selectedAntigravityModelId,
  selectedEffort,
  permissionMode,
  onSelectAntigravityProfile,
  onCreateAntigravityProfile,
  onDeleteAntigravityProfile,
  onSelectAntigravityModel,
  onChangeEffort,
  onChangePermissionMode,
  onRefreshAntigravity,
  onLoginAntigravity,
  nativeProviders,
  nativeLoading,
  nativeError,
  nativeLoginByProvider,
  selectedNativeProviderId,
  selectedNativeProfileId,
  selectedNativeModelByProvider,
  selectedNativeEffortByProvider,
  onRefreshNativeProviders,
  onSelectNativeProfile,
  onCreateNativeProfile,
  onDeleteNativeProfile,
  onSelectNativeModel,
  onChangeNativeEffort,
  onStartNativeLogin,
  onSubmitClaudeAuthCode,
  onCancelNativeLogin,
  onAuthorizeNativeApiKey,
  onOpenExternalUrl,
  nativeLocalSelection,onSelectNativeLocal,onStopNativeLocal,
  localFreeModels = [],
  localFreeLoading = false,
  onRefreshLocalFreeModels,
  onEnsureLocalFreeModels,
  onSelectLocalFreeModel,
  isRoutingManaged,
  routingPolicy,
  onSelectConfiguredApi,
  onSelectOpenCodeSlot,
  onSelectLocalCli,
  onOpenSettings,
  onClosePopover,
  selectionError = "",
  agentStorageBlocked = false,
  onReloadAgentAndRetrySelection,
  chatGptConnected = false,
  chatGptLimitReached = false,
  chatGptProfilesCount = 0,
  chatGptFooterSummary,
  chatGptDirect,
}: ModelPickerPopoverProps) {
  const isZh = locale === "zh";
  const [searchQuery, setSearchQuery] = useState("");
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [usageSnap, setUsageSnap] = useState<UsageSnapshot | null>(null);
  const [instantSwitch, setInstantSwitch] = useState(false);
  const [chatGptShowInfo, setChatGptShowInfo] = useState(false);

  const [addingAccountFor, setAddingAccountFor] = useState<string | null>(null);
  const [newAccountLabel, setNewAccountLabel] = useState("");
  const [claudeCodeInput, setClaudeCodeInput] = useState("");
  const [showApiKeyFallbackFor, setShowApiKeyFallbackFor] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");

  const activeNativeProvider = activeNativeProviderForTab(activeTab, chatGptSubMode);
  const accountProvider = activeNativeProvider ?? (activeTab === "local" ? "opencode" : null);
  const showRightColumn = hasRightThinkingColumn(activeTab, chatGptSubMode);
  const isAntigravityOrFavTab = activeTab === "antigravity" || activeTab === "favorites";

  const clearTransientTabInputs = () => {
    setSearchQuery("");
    setAddingAccountFor(null);
    setNewAccountLabel("");
    setClaudeCodeInput("");
    setShowApiKeyFallbackFor(null);
    setApiKeyDraft("");
  };

  useEffect(() => {
    setAddingAccountFor(null);
    setNewAccountLabel("");
    setClaudeCodeInput("");
    setShowApiKeyFallbackFor(null);
    setApiKeyDraft("");
  }, [activeTab, chatGptSubMode]);

  const rawAcpCatalog: readonly AntigravityModelDescriptor[] = useMemo(
    () => (acpState?.models && acpState.models.length > 0 ? acpState.models : DEFAULT_ANTIGRAVITY_MODEL_CATALOG),
    [acpState?.models],
  );

  // Orchestrator planner choices returned by `agy acp` (filtering deprecated planners unless currently selected).
  const orchestratorPlanners: readonly AntigravityModelDescriptor[] = useMemo(
    () => rawAcpCatalog.filter(item => item.isOrchestrator && (!item.deprecated || item.id === selectedAntigravityModelId)),
    [rawAcpCatalog, selectedAntigravityModelId],
  );

  // Collapse multiple Orchestrator planner models into one official unified `Orchestrator` row.
  const unifiedAntigravityCatalog: readonly AntigravityModelDescriptor[] = useMemo(() => {
    const standard = rawAcpCatalog.filter(item => !item.isOrchestrator && (!item.deprecated || item.id === selectedAntigravityModelId));
    if (orchestratorPlanners.length === 0) return standard;
    const activePlanner =
      orchestratorPlanners.find(item => item.id === selectedAntigravityModelId)
      ?? orchestratorPlanners.find(item => item.recommended && !item.deprecated)
      ?? orchestratorPlanners.find(item => item.id === "gemini-pro-orchestrator-neon")
      ?? orchestratorPlanners[0]!;
    return [...standard, activePlanner];
  }, [rawAcpCatalog, orchestratorPlanners, selectedAntigravityModelId]);

  const parsedSelected = useMemo(
    () => parseAntigravityModelSlug(selectedAntigravityModelId || rawAcpCatalog[0]?.id || "gemini-4-neon", rawAcpCatalog),
    [selectedAntigravityModelId, rawAcpCatalog],
  );

  const activeAntigravityDescriptor: AntigravityModelDescriptor = useMemo(
    () =>
      rawAcpCatalog.find(item => item.id === parsedSelected.baseModelId)
      ?? rawAcpCatalog[0]
      ?? DEFAULT_ANTIGRAVITY_MODEL_CATALOG[0]!,
    [rawAcpCatalog, parsedSelected.baseModelId],
  );

  const visibleAntigravityModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return unifiedAntigravityCatalog;
    return unifiedAntigravityCatalog.filter(item => {
      if (
        item.name.toLowerCase().includes(q)
        || item.shortName.toLowerCase().includes(q)
        || item.id.toLowerCase().includes(q)
      ) {
        return true;
      }
      if (item.isOrchestrator) {
        return (
          "orchestrator".includes(q)
          || orchestratorPlanners.some(p => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q))
        );
      }
      return false;
    });
  }, [orchestratorPlanners, unifiedAntigravityCatalog, searchQuery]);

  const activeNativeProviderState: NativeProviderProfilesState | undefined = useMemo(() => {
    if (!accountProvider) return undefined;
    const found = nativeProviders.find(item => item.providerId === accountProvider);
    if (found && found.profiles.length > 0) return found;
    return {
      providerId: accountProvider,
      installed: found?.installed ?? true,
      supported: found?.supported ?? true,
      activeProfileId: found?.activeProfileId ?? "default",
      profiles: [
        {
          id: "default",
          providerId: accountProvider,
          label: isZh ? "默认主账号" : "Default",
          isDefault: true,
          authorized: false,
          status: "needs_authorization",
          createdAt: "",
        },
      ],
      ...(found?.models ? { models: found.models } : {}),
      ...(found?.unavailableReason ? { unavailableReason: found.unavailableReason } : {}),
    };
  }, [accountProvider, isZh, nativeProviders]);

  const resolvedNativeSlotId = useMemo(() => {
    if (!activeNativeProviderState) return "default";
    if (
      selectedSelectionKind === "native"
      && selectedNativeProviderId === activeNativeProviderState.providerId
    ) {
      return selectedNativeProfileId.trim() || "default";
    }
    return activeNativeProviderState.activeProfileId || "default";
  }, [activeNativeProviderState, selectedNativeProfileId, selectedNativeProviderId, selectedSelectionKind]);

  const activeNativeSlot: NativeAccountProfile | undefined = useMemo(() => {
    if (!activeNativeProviderState) return undefined;
    return (
      activeNativeProviderState.profiles.find(item => item.id === resolvedNativeSlotId)
      ?? activeNativeProviderState.profiles[0]
    );
  }, [activeNativeProviderState, resolvedNativeSlotId]);
  const openCodeSelectionMissing = accountProvider === "opencode" && activeNativeSlot?.id !== resolvedNativeSlotId;

  const fullNativeCatalog: readonly NativeCliModelDescriptor[] = useMemo(() => {
    if (!activeNativeProvider) return [];
    const catalog = activeNativeProviderState?.models?.length
      ? activeNativeProviderState.models : NATIVE_CLI_MODEL_CATALOGS[activeNativeProvider] ?? [];
    if (activeNativeSlot?.id === resolvedNativeSlotId && activeNativeSlot.authorized
      && activeNativeSlot.authorizationMode === "api-key" && activeNativeSlot.model) {
      const model = activeNativeSlot.model;
      // A saved connection can expose a stable alias absent from discovery.
      // Render the actual bound ID, never silently substitute a preview model.
      return [catalog.find(item => item.id === model) ?? {
        id: model, name: model, shortName: model.slice(0, 80), supportedEfforts: [], defaultEffort: "high",
      }];
    }
    return catalog;
  }, [activeNativeProvider, activeNativeProviderState?.models, activeNativeSlot, resolvedNativeSlotId]);

  const activeNativeCatalog: readonly NativeCliModelDescriptor[] = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return fullNativeCatalog;
    return fullNativeCatalog.filter(item =>
      item.name.toLowerCase().includes(q)
      || item.shortName.toLowerCase().includes(q)
      || item.id.toLowerCase().includes(q),
    );
  }, [fullNativeCatalog, searchQuery]);

  const effectiveRightNativeProvider: "claude-code" | "codex" | "gemini-cli" | null =
    activeNativeProvider
    ?? (activeTab === "favorites"
      && selectedSelectionKind === "native"
      && (selectedNativeProviderId === "claude-code"
        || selectedNativeProviderId === "codex"
        || selectedNativeProviderId === "gemini-cli")
      ? selectedNativeProviderId
      : null);

  const effectiveRightNativeCatalog: readonly NativeCliModelDescriptor[] = useMemo(() => {
    if (!effectiveRightNativeProvider) return [];
    if (activeNativeProvider === effectiveRightNativeProvider) return fullNativeCatalog;
    const found = nativeProviders.find(item => item.providerId === effectiveRightNativeProvider);
    if (found?.models && found.models.length > 0) return found.models;
    return NATIVE_CLI_MODEL_CATALOGS[effectiveRightNativeProvider] ?? [];
  }, [effectiveRightNativeProvider, nativeProviders, activeNativeProvider, fullNativeCatalog]);

  const effectiveRightNativeDescriptor: NativeCliModelDescriptor | undefined = useMemo(() => {
    if (!effectiveRightNativeProvider) return undefined;
    const chosenId = selectedNativeModelByProvider[effectiveRightNativeProvider];
    return (
      effectiveRightNativeCatalog.find(item => item.id === chosenId)
      ?? effectiveRightNativeCatalog.find(item => item.recommended)
      ?? effectiveRightNativeCatalog[0]
      ?? resolveNativeCliDefaultModel(effectiveRightNativeProvider)
    );
  }, [effectiveRightNativeCatalog, effectiveRightNativeProvider, selectedNativeModelByProvider]);

  // Seed default Favorites lazily in memory from current catalogs (zero localStorage writes until user stars/unstars).
  const defaultFavoriteEntries = useMemo<FavoriteModelEntry[]>(() => {
    const entries: FavoriteModelEntry[] = [];
    for (const item of unifiedAntigravityCatalog) {
      if (item.recommended || item.id === "gemini-4-carbon" || item.id === "gemini-4-hydrogen" || item.id === "claude-opus-5-5" || item.isOrchestrator) {
        entries.push(buildAntigravityFavoriteEntry(item));
      }
    }
    const codexState = nativeProviders.find(p => p.providerId === "codex");
    const codexFirst = codexState?.models?.find(m => m.recommended) ?? codexState?.models?.[0];
    if (codexState?.installed && codexFirst) {
      entries.push(buildNativeFavoriteEntry("codex", codexFirst));
    }
    if (localFreeModels[0]) {
      entries.push(buildLocalFreeFavoriteEntry(localFreeModels[0]));
    }
    return entries;
  }, [unifiedAntigravityCatalog, nativeProviders, localFreeModels]);

  const {
    favorites,
    hasCustomized: hasCustomizedFavorites,
    isFavorite,
    toggleFavorite,
    restoreDefaults: restoreDefaultFavorites,
  } = useFavoriteModels(defaultFavoriteEntries);

  async function togglePickerFavorite(entry: FavoriteModelEntry) {
    if (hasCustomizedFavorites || !onEnsureLocalFreeModels) {
      toggleFavorite(entry);
      return;
    }
    // The first star persists the default list, including its discovered local model.
    const models = await onEnsureLocalFreeModels();
    if (!models) return;
    const defaults = defaultFavoriteEntries.filter(item => item.kind !== "local-free");
    if (models[0]) defaults.push(buildLocalFreeFavoriteEntry(models[0]));
    toggleFavorite(entry, defaults);
  }

  const antigravityProfiles: readonly AntigravityProfile[] = useMemo(() => {
    if (acpState?.profiles && acpState.profiles.length > 0) {
      return acpState.profiles;
    }
    return [
      {
        id: "default",
        label: isZh ? "默认主账号" : "Default",
        isDefault: true,
        authenticated: Boolean(acpState?.authenticated),
        status: acpState?.authenticated ? "ready" : "needs_login",
        tier: acpState?.tier,
        createdAt: "",
      },
    ];
  }, [acpState?.authenticated, acpState?.profiles, acpState?.tier, isZh]);

  const resolvedAcpProfileId =
    selectedAntigravityProfileId.trim()
    || acpState?.activeProfileId
    || "default";
  const activeAcpProfile =
    antigravityProfiles.find(item => item.id === resolvedAcpProfileId)
    ?? antigravityProfiles[0]!;

  const railAccountCounts = useMemo(() => {
    const claudeCount = nativeProviders.find(p => p.providerId === "claude-code")?.profiles.length ?? 0;
    const codexCount = nativeProviders.find(p => p.providerId === "codex")?.profiles.length ?? 0;
    const geminiCount = nativeProviders.find(p => p.providerId === "gemini-cli")?.profiles.length ?? 0;
    return {
      antigravity: antigravityProfiles.length,
      claude: claudeCount,
      chatgpt: Math.max(chatGptProfilesCount, codexCount),
      gemini: geminiCount,
    };
  }, [antigravityProfiles.length, chatGptProfilesCount, nativeProviders]);

  const handleSelectFavorite = (entry: FavoriteModelEntry) => {
    if (entry.kind === "antigravity") {
      const parsedFav = parseAntigravityModelSlug(entry.modelId, rawAcpCatalog);
      const target = rawAcpCatalog.find(item => item.id === parsedFav.baseModelId) ?? activeAntigravityDescriptor;
      onSelectAntigravityModel(
        parsedFav.baseModelId,
        clampEffortForDescriptor(target, parsedFav.effort ?? selectedEffort),
      );
      return;
    }
    if (entry.kind === "native-cli" && entry.providerId === "opencode") {
      // An OpenCode favorite cannot silently select configured API or another slot.
      onSelectTab("local");
      return;
    }
    if (entry.kind === "native-cli" && entry.providerId && entry.providerId !== "opencode") {
      const pid = entry.providerId as "claude-code" | "codex" | "gemini-cli";
      const nativeList =
        nativeProviders.find(item => item.providerId === pid)?.models
        ?? NATIVE_CLI_MODEL_CATALOGS[pid]
        ?? [];
      const desc = nativeList.find(item => item.id === entry.modelId);
      const desiredEff = selectedNativeEffortByProvider[pid] ?? "high";
      const clampedEff = (desc
        ? clampEffortForDescriptor(desc, desiredEff) ?? desc.defaultEffort
        : undefined) ?? desiredEff;
      onSelectNativeModel(pid, entry.modelId, clampedEff);
      return;
    }
    if (entry.kind === "chatgpt") {
      if (!chatGptDirect.connectedWithSharing || !chatGptDirect.activeProfile) {
        onSelectTab("chatgpt");
        onChangeChatGptSubMode("direct");
        return;
      }
      chatGptDirect.onSelectChatGptModel(entry.modelId);
      return;
    }
    if (entry.kind === "local-free") {
      onSelectLocalFreeModel?.({
        id: entry.modelId,
        name: entry.title,
        source: entry.localSource ?? "ollama",
        baseUrl: entry.baseUrl ?? "http://127.0.0.1:11434/v1",
        isLocalWeights: entry.localSource !== "opencode-free",
      });
      return;
    }
    onSelectConfiguredApi();
  };

  useEffect(() => {
    if (!quotaOpen) return;
    let cancelled = false;
    void fetchUsage()
      .then(snap => {
        if (!cancelled && snap) setUsageSnap(snap);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [quotaOpen]);

  const keyDownHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyDownHandlerRef.current = (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const digit = Number(event.key);
    if (!Number.isInteger(digit) || digit < 1 || digit > 8 || busy) return;
    if (activeTab === "antigravity") {
      const target = visibleAntigravityModels[digit - 1];
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      setInstantSwitch(true);
      onSelectAntigravityModel(target.id, clampEffortForDescriptor(target, selectedEffort));
      requestAnimationFrame(() => setInstantSwitch(false));
      return;
    }
    if (activeTab === "favorites") {
      const q = searchQuery.trim().toLowerCase();
      const visibleFavs = q
        ? favorites.filter(e => e.title.toLowerCase().includes(q) || (e.subtitle ?? "").toLowerCase().includes(q) || e.modelId.toLowerCase().includes(q))
        : favorites;
      const target = visibleFavs[digit - 1];
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      setInstantSwitch(true);
      handleSelectFavorite(target);
      requestAnimationFrame(() => setInstantSwitch(false));
      return;
    }
    if (activeNativeProvider) {
      const target = activeNativeCatalog[digit - 1];
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      setInstantSwitch(true);
      const desiredEffort = selectedNativeEffortByProvider[activeNativeProvider];
      const clamped = clampEffortForDescriptor(target, desiredEffort) ?? target.defaultEffort;
      onSelectNativeModel(activeNativeProvider, target.id, clamped);
      requestAnimationFrame(() => setInstantSwitch(false));
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => keyDownHandlerRef.current(event);
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const quotaPopoverSide: "right" | "left" | "inline" = useMemo(() => {
    if (typeof window === "undefined") return "right";
    const vw = window.innerWidth || 1280;
    if (vw < 652) return "inline";
    const mainLeft = typeof style.left === "number" ? style.left : 12;
    const mainWidth = typeof style.width === "number" ? style.width : (showRightColumn ? 672 : 396);
    const roomRight = vw - (mainLeft + mainWidth + 8);
    return roomRight >= 276 ? "right" : "left";
  }, [showRightColumn, style.left, style.width]);

  const handleOpenGlobalOverview = () => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new window.Event(OPEN_STATUS_EVENT));
    }
    onClosePopover?.();
  };

  const quotaCardNode = quotaOpen ? (
    <QuotaCascadeSubPopover
      activeTab={activeTab}
      locale={locale}
      t={t}
      usageSnap={usageSnap}
      quotaPopoverSide={quotaPopoverSide}
      acpState={acpState}
      activeAcpProfile={activeAcpProfile}
      chatGptConnected={chatGptConnected}
      chatGptLimitReached={chatGptLimitReached}
      chatGptProfilesCount={chatGptProfilesCount}
      onOpenGlobalOverview={handleOpenGlobalOverview}
      onOpenSettings={onOpenSettings}
    />
  ) : null;

  const quotaTriggerControl = (
    <QuotaTriggerControl
      quotaOpen={quotaOpen}
      onToggleQuota={() => setQuotaOpen(cur => !cur)}
      t={t}
      inlinePopover={quotaPopoverSide === "inline" ? quotaCardNode : null}
    />
  );

  const headerLabel = (() => {
    switch (activeTab) {
      case "favorites": return t("★ 收藏模型", "★ Favorites");
      case "antigravity": return "Google Antigravity";
      case "claude": return "Claude Code CLI";
      case "chatgpt": return "ChatGPT & Codex";
      case "gemini": return "Gemini CLI";
      case "api": return t("本机免费 & API", "Local Free & API");
      case "local": return t("其他 CLI 与路由策略", "Other CLI & Routing");
    }
  })();

  return (
    <div
      ref={popoverRef}
      id={menuId}
      role="dialog"
      aria-label={t("模型与推理等级选择器", "Model & reasoning level selector")}
      data-instant={instantSwitch ? "true" : undefined}
      data-layout-columns={showRightColumn ? "3" : "2"}
      className={`chatgpt-composer-popover bm-model-picker-popover is-compact-card align-${align} ${side === "below" ? "opens-below" : "opens-above"}`}
      style={style}
    >
      <div className="bm-picker-shell">
        <ModelPickerProviderRail
          activeTab={activeTab}
          railAccountCounts={railAccountCounts}
          t={t}
          onSelectProviderTab={tab => { clearTransientTabInputs(); onSelectTab(tab); }}
        />

        <div className="bm-picker-columns">
          <div className={`bm-picker-center-col${activeTab === "local" ? " is-local-tab" : ""}`}>
            <div className="bm-picker-top-header">
              <span className="bm-picker-section-label">{headerLabel}</span>
              {activeTab === "chatgpt" && (
                <div className="bm-submode-toggle" role="group" aria-label={t("ChatGPT 接入模式", "ChatGPT connection mode")}>
                  <span className="bm-submode-thumb" data-pos={chatGptSubMode} aria-hidden="true" />
                  <button
                    type="button"
                    data-chatgpt-submode="direct"
                    aria-pressed={chatGptSubMode === "direct"}
                    className="bm-submode-pill"
                    onClick={() => { clearTransientTabInputs(); onChangeChatGptSubMode("direct"); }}
                  >
                    {t("ChatGPT 直连", "ChatGPT Plan")}
                  </button>
                  <button
                    type="button"
                    data-chatgpt-submode="codex"
                    aria-pressed={chatGptSubMode === "codex"}
                    className="bm-submode-pill"
                    onClick={() => { clearTransientTabInputs(); onChangeChatGptSubMode("codex"); }}
                  >
                    Codex CLI
                  </button>
                </div>
              )}
              {isAntigravityOrFavTab && (
                <button
                  type="button"
                  className="bm-thinking-icon-btn"
                  disabled={busy || acpLoading}
                  aria-label={t("探测刷新 Antigravity 模型目录", "Refresh Antigravity models")}
                  title={t("刷新状态", "Refresh")}
                  onClick={onRefreshAntigravity}
                >
                  <RefreshCw size={12} className={acpLoading ? "is-spinning" : ""} />
                </button>
              )}
              {activeTab === "api" && onRefreshLocalFreeModels && (
                <button
                  type="button"
                  className="bm-thinking-icon-btn"
                  disabled={busy || localFreeLoading}
                  aria-label={t("扫描本机免费模型", "Scan local free models")}
                  title={t("扫描本机 Ollama / LM Studio", "Scan local Ollama / LM Studio")}
                  onClick={onRefreshLocalFreeModels}
                >
                  <RefreshCw size={12} className={localFreeLoading ? "is-spinning" : ""} />
                </button>
              )}
            </div>

            {activeTab === "chatgpt" && chatGptSubMode === "direct" && (
              <ChatGptDirectPane
                locale={locale}
                isDark={isDark}
                t={t}
                hasAgent
                isChatGptSelected={chatGptDirect.isChatGptSelected}
                state={chatGptDirect.chatGptState}
                savedProfiles={chatGptDirect.savedProfiles}
                activeProfile={chatGptDirect.activeProfile}
                connectedWithSharing={chatGptDirect.connectedWithSharing}
                isLimitIssue={chatGptDirect.isLimitIssue}
                waiting={chatGptDirect.waiting}
                busy={busy}
                operation={chatGptDirect.operation}
                loadingModels={chatGptDirect.loadingModels}
                error={chatGptDirect.error}
                authorizationUrl={chatGptDirect.authorizationUrl}
                showInfo={chatGptShowInfo}
                onToggleInfo={() => setChatGptShowInfo(v => !v)}
                onRefreshModels={chatGptDirect.onRefreshModels}
                onStartSignIn={chatGptDirect.onStartSignIn}
                onSelectProfile={chatGptDirect.onSelectProfile}
                onRemoveProfile={chatGptDirect.onRemoveProfile}
                onToggleChatGptPlan={chatGptDirect.onToggleChatGptPlan}
                onManageUsage={chatGptDirect.onManageUsage}
                onOpenLimitDialog={chatGptDirect.onOpenLimitDialog}
                onRetryLimit={chatGptDirect.onRetryLimit}
                onCancelSignIn={chatGptDirect.onCancelSignIn}
                onReopenSignIn={chatGptDirect.onReopenSignIn}
              />
            )}

            {activeTab === "antigravity" && (
              <AntigravityAccountDeck
                antigravityProfiles={antigravityProfiles}
                activeAcpProfile={activeAcpProfile}
                addingAccountFor={addingAccountFor}
                newAccountLabel={newAccountLabel}
                busy={busy}
                t={t}
                onSetAddingAccountFor={setAddingAccountFor}
                onSetNewAccountLabel={setNewAccountLabel}
                onSelectAntigravityProfile={onSelectAntigravityProfile}
                onCreateAntigravityProfile={onCreateAntigravityProfile}
                onDeleteAntigravityProfile={onDeleteAntigravityProfile}
              />
            )}

            {activeTab === "favorites" && antigravityProfiles.length > 1 && (
              <AntigravityAccountDeck
                antigravityProfiles={antigravityProfiles}
                activeAcpProfile={activeAcpProfile}
                addingAccountFor={addingAccountFor}
                newAccountLabel={newAccountLabel}
                busy={busy}
                t={t}
                onSetAddingAccountFor={setAddingAccountFor}
                onSetNewAccountLabel={setNewAccountLabel}
                onSelectAntigravityProfile={onSelectAntigravityProfile}
                onCreateAntigravityProfile={onCreateAntigravityProfile}
                onDeleteAntigravityProfile={onDeleteAntigravityProfile}
              />
            )}

            {accountProvider && activeNativeProviderState && activeNativeSlot && (
              <NativeCliAccountAuthDeck
                providerId={accountProvider}
                activeNativeProviderState={activeNativeProviderState}
                activeNativeSlot={activeNativeSlot}
                selectionMissing={openCodeSelectionMissing}
                activeNativeDescriptor={effectiveRightNativeDescriptor}
                nativeLoading={nativeLoading}
                nativeError={nativeError}
                nativeLoginByProvider={nativeLoginByProvider}
                addingAccountFor={addingAccountFor}
                newAccountLabel={newAccountLabel}
                claudeCodeInput={claudeCodeInput}
                showApiKeyFallbackFor={showApiKeyFallbackFor}
                apiKeyDraft={apiKeyDraft}
                busy={busy}
                t={t}
                onSetAddingAccountFor={setAddingAccountFor}
                onSetNewAccountLabel={setNewAccountLabel}
                onSetClaudeCodeInput={setClaudeCodeInput}
                onSetShowApiKeyFallbackFor={setShowApiKeyFallbackFor}
                onSetApiKeyDraft={setApiKeyDraft}
                onRefreshNativeProviders={onRefreshNativeProviders}
                onSelectNativeProfile={onSelectNativeProfile}
                onCreateNativeProfile={onCreateNativeProfile}
                onDeleteNativeProfile={onDeleteNativeProfile}
                onStartNativeLogin={onStartNativeLogin}
                onSubmitClaudeAuthCode={onSubmitClaudeAuthCode}
                onCancelNativeLogin={onCancelNativeLogin}
                onAuthorizeNativeApiKey={onAuthorizeNativeApiKey}
                onOpenExternalUrl={onOpenExternalUrl}
              />
            )}

            <div className="bm-picker-search-bar">
              <Search size={13} className="bm-picker-search-icon" aria-hidden="true" />
              <input
                type="text"
                value={searchQuery}
                onChange={event => setSearchQuery(event.target.value)}
                placeholder={t("筛选模型… (⌘1–⌘8 秒切)", "Filter models… (⌘1–⌘8)")}
                aria-label={t("搜索模型", "Search models")}
                className="bm-picker-search-input"
              />
            </div>

            {(selectionError || agentStorageBlocked) && (
              <div
                className="bm-picker-selection-alert"
                role="alert"
                data-testid="picker-selection-error-banner"
              >
                <span className="bm-picker-selection-alert-text">
                  {selectionError
                    || t(
                      "检测到另一窗口更新了记录，模型切换已暂挂以防覆盖数据。",
                      "Another window updated Agent records; model switching is paused to avoid overwriting data.",
                    )}
                </span>
                {agentStorageBlocked && onReloadAgentAndRetrySelection && (
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="picker-reload-and-retry-selection"
                    className="bm-picker-selection-alert-btn"
                    onClick={() => void onReloadAgentAndRetrySelection()}
                  >
                    {t("同步并切换", "Sync & switch")}
                  </button>
                )}
              </div>
            )}

            {activeTab==="local"&&onSelectNativeLocal&&onStopNativeLocal&&(
              <NativeLocalLane t={t} busy={busy||agentStorageBlocked} selected={nativeLocalSelection}
                onSelect={onSelectNativeLocal} onStop={onStopNativeLocal}/>
            )}
            <ModelPickerModelCatalog
              activeTab={activeTab}
              chatGptSubMode={chatGptSubMode}
              activeNativeProvider={activeNativeProvider}
              nativeProviderDefaultEffort={activeNativeSlot?.id === resolvedNativeSlotId && activeNativeSlot?.effortMode === "provider-default"}
              visibleAntigravityModels={visibleAntigravityModels}
              activeNativeCatalog={activeNativeCatalog}
              parsedSelectedBaseModelId={parsedSelected.baseModelId}
              selectedSelectionKind={selectedSelectionKind}
              selectedEffort={selectedEffort}
              selectedNativeProviderId={selectedNativeProviderId}
              selectedNativeModelByProvider={selectedNativeModelByProvider}
              selectedNativeEffortByProvider={selectedNativeEffortByProvider}
              searchQuery={searchQuery}
              llmConfig={llmConfig}
              localFreeModels={localFreeModels}
              localFreeLoading={localFreeLoading}
              onRefreshLocalFreeModels={() => onRefreshLocalFreeModels?.()}
              onSelectLocalFreeModel={item => onSelectLocalFreeModel?.(item)}
              favorites={favorites}
              hasCustomizedFavorites={hasCustomizedFavorites}
              isFavorite={isFavorite}
              onToggleFavorite={entry => void togglePickerFavorite(entry)}
              onRestoreDefaultFavorites={restoreDefaultFavorites}
              onSelectFavorite={handleSelectFavorite}
              chatGptDirect={chatGptDirect}
              isRoutingManaged={isRoutingManaged}
              routingPolicy={routingPolicy}
              busy={busy}
              isZh={isZh}
              t={t}
              onSelectAntigravityModel={onSelectAntigravityModel}
              onSelectNativeModel={onSelectNativeModel}
              onSelectConfiguredApi={onSelectConfiguredApi}
              openCodeSlotLabel={openCodeSelectionMissing ? undefined : activeNativeSlot?.label}
              onSelectOpenCodeSlot={() => {
                if (activeNativeSlot?.id === resolvedNativeSlotId) onSelectOpenCodeSlot(activeNativeSlot.id);
              }}
              onSelectLocalCli={onSelectLocalCli}
              onOpenSettings={onOpenSettings}
            />
          </div>

          {showRightColumn && (
            <ModelPickerThinkingColumn
              activeTab={activeTab}
              chatGptSubMode={chatGptSubMode}
              activeNativeProvider={effectiveRightNativeProvider}
              activeNativeDescriptor={effectiveRightNativeDescriptor}
              activeAntigravityDescriptor={activeAntigravityDescriptor}
              orchestratorPlanners={orchestratorPlanners}
              activeOrchestratorId={activeAntigravityDescriptor.isOrchestrator ? activeAntigravityDescriptor.id : undefined}
              selectedSelectionKind={selectedSelectionKind}
              selectedNativeProviderId={selectedNativeProviderId}
              selectedNativeEffortByProvider={selectedNativeEffortByProvider}
              selectedEffort={selectedEffort}
              chatGptDirect={chatGptDirect}
              llmConfig={llmConfig}
              routingPolicy={routingPolicy}
              localFreeModels={localFreeModels}
              busy={busy}
              locale={locale}
              t={t}
              onSelectAntigravityModel={onSelectAntigravityModel}
              onChangeNativeEffort={onChangeNativeEffort}
              onChangeEffort={onChangeEffort}
              onOpenSettings={onOpenSettings}
              quotaTriggerControl={quotaTriggerControl}
            />
          )}
        </div>
      </div>

      <ModelPickerFooterBar
        activeTab={activeTab}
        chatGptSubMode={chatGptSubMode}
        chatGptFooterSummary={chatGptFooterSummary}
        llmConfig={llmConfig}
        activeNativeProvider={activeNativeProvider}
        activeNativeProviderState={activeNativeProviderState}
        activeNativeSlot={activeNativeSlot}
        antigravityProfiles={antigravityProfiles}
        activeAcpProfile={activeAcpProfile}
        acpState={acpState}
        acpLoginHint={acpLoginHint}
        acpLoginPending={acpLoginPending}
        acpLoginUrl={acpLoginUrl}
        onCancelAntigravityLogin={onCancelAntigravityLogin}
        isAntigravityOrFavTab={isAntigravityOrFavTab}
        permissionMode={permissionMode}
        isZh={isZh}
        busy={busy}
        t={t}
        onLoginAntigravity={onLoginAntigravity}
        onChangePermissionMode={onChangePermissionMode}
        onOpenSettings={onOpenSettings}
      />

      {quotaPopoverSide !== "inline" && quotaCardNode}
    </div>
  );
}
