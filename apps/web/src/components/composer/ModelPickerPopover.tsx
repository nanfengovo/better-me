import { useEffect, useMemo, useState } from "react";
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
import { fetchUsage, type UsageSnapshot } from "../../services/system-status-client";
import { OPEN_STATUS_EVENT } from "../desktop/DynamicIsland";
import { AntigravityAccountDeck } from "./AntigravityAccountDeck";
import { ModelPickerFooterBar } from "./ModelPickerFooterBar";
import { ModelPickerModelCatalog } from "./ModelPickerModelCatalog";
import { ModelPickerProviderRail, ModelPickerThinkingColumn } from "./ModelPickerProviderRail";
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
  isRoutingManaged,
  routingPolicy,
  onSelectConfiguredApi,
  onSelectOpenCodeSlot,
  onSelectLocalCli,
  onOpenSettings,
  onClosePopover,
  chatGptConnected = false,
  chatGptLimitReached = false,
  chatGptProfilesCount = 0,
  chatGptFooterSummary,
  chatGptPaneContent,
}: ModelPickerPopoverProps) {
  const isZh = locale === "zh";
  const [searchQuery, setSearchQuery] = useState("");
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [usageSnap, setUsageSnap] = useState<UsageSnapshot | null>(null);
  const [instantSwitch, setInstantSwitch] = useState(false);

  const [addingAccountFor, setAddingAccountFor] = useState<string | null>(null);
  const [newAccountLabel, setNewAccountLabel] = useState("");
  const [claudeCodeInput, setClaudeCodeInput] = useState("");
  const [showApiKeyFallbackFor, setShowApiKeyFallbackFor] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");

  const activeNativeProvider = activeNativeProviderForTab(activeTab, chatGptSubMode);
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

  const catalog: readonly AntigravityModelDescriptor[] = useMemo(() => {
    const raw = acpState?.models && acpState.models.length > 0
      ? acpState.models
      : DEFAULT_ANTIGRAVITY_MODEL_CATALOG;
    return raw.filter(item => !item.deprecated || item.id === selectedAntigravityModelId);
  }, [acpState?.models, selectedAntigravityModelId]);

  const parsedSelected = useMemo(
    () => parseAntigravityModelSlug(selectedAntigravityModelId || catalog[0]?.id || "gemini-4-neon", catalog),
    [selectedAntigravityModelId, catalog],
  );

  const activeAntigravityDescriptor: AntigravityModelDescriptor = useMemo(
    () =>
      catalog.find(item => item.id === parsedSelected.baseModelId)
      ?? catalog[0]
      ?? DEFAULT_ANTIGRAVITY_MODEL_CATALOG[0]!,
    [catalog, parsedSelected.baseModelId],
  );

  const visibleAntigravityModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = activeTab === "favorites"
      ? catalog.filter(item =>
          item.recommended
          || item.id === "gemini-4-carbon"
          || item.id === "claude-opus-5-5"
          || item.id === "gemini-4-hydrogen",
        )
      : catalog;
    if (!q) return base;
    return base.filter(item =>
      item.name.toLowerCase().includes(q)
      || item.shortName.toLowerCase().includes(q)
      || item.id.toLowerCase().includes(q),
    );
  }, [activeTab, catalog, searchQuery]);

  const activeNativeCatalog: readonly NativeCliModelDescriptor[] = useMemo(() => {
    if (!activeNativeProvider) return [];
    const base = NATIVE_CLI_MODEL_CATALOGS[activeNativeProvider] ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(item =>
      item.name.toLowerCase().includes(q)
      || item.shortName.toLowerCase().includes(q)
      || item.id.toLowerCase().includes(q),
    );
  }, [activeNativeProvider, searchQuery]);

  const activeNativeDescriptor: NativeCliModelDescriptor | undefined = useMemo(() => {
    if (!activeNativeProvider) return undefined;
    const full = NATIVE_CLI_MODEL_CATALOGS[activeNativeProvider] ?? [];
    const chosenId = selectedNativeModelByProvider[activeNativeProvider];
    return full.find(item => item.id === chosenId) ?? resolveNativeCliDefaultModel(activeNativeProvider);
  }, [activeNativeProvider, selectedNativeModelByProvider]);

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

  const activeNativeProviderState: NativeProviderProfilesState | undefined = useMemo(() => {
    if (!activeNativeProvider) return undefined;
    const found = nativeProviders.find(item => item.providerId === activeNativeProvider);
    if (found && found.profiles.length > 0) return found;
    return {
      providerId: activeNativeProvider,
      installed: found?.installed ?? true,
      supported: found?.supported ?? true,
      activeProfileId: found?.activeProfileId ?? "default",
      profiles: [
        {
          id: "default",
          providerId: activeNativeProvider,
          label: isZh ? "默认主账号" : "Default",
          isDefault: true,
          authorized: false,
          status: "needs_authorization",
          createdAt: "",
        },
      ],
      ...(found?.unavailableReason ? { unavailableReason: found.unavailableReason } : {}),
    };
  }, [activeNativeProvider, isZh, nativeProviders]);

  const resolvedNativeSlotId = useMemo(() => {
    if (!activeNativeProviderState) return "default";
    if (
      selectedSelectionKind === "native"
      && selectedNativeProviderId === activeNativeProviderState.providerId
      && selectedNativeProfileId.trim()
    ) {
      return selectedNativeProfileId.trim();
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

  useEffect(() => {
    if (!isAntigravityOrFavTab && !activeNativeProvider) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const digit = Number(event.key);
      if (!Number.isInteger(digit) || digit < 1 || digit > 8 || busy) return;
      if (isAntigravityOrFavTab) {
        const target = visibleAntigravityModels[digit - 1];
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        setInstantSwitch(true);
        const clamped = clampEffortForDescriptor(target, selectedEffort);
        onSelectAntigravityModel(target.id, clamped);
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
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    activeNativeCatalog,
    activeNativeProvider,
    busy,
    isAntigravityOrFavTab,
    onSelectAntigravityModel,
    onSelectNativeModel,
    selectedEffort,
    selectedNativeEffortByProvider,
    visibleAntigravityModels,
  ]);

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
      case "favorites": return t("★ 常用精选模型", "★ Favorites");
      case "antigravity": return "Google Antigravity";
      case "claude": return "Claude Code CLI";
      case "chatgpt": return "ChatGPT & Codex";
      case "gemini": return "Gemini CLI";
      case "api": return t("API 与本地 Ollama", "API & Local Ollama");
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
          <div className="bm-picker-center-col">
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
            </div>

            {activeTab === "chatgpt" && chatGptSubMode === "direct" ? (
              <>
                <div className="bm-picker-chatgpt-pane">{chatGptPaneContent}</div>
                {quotaTriggerControl}
              </>
            ) : (
              <>
                {(activeTab === "antigravity" || (activeTab === "favorites" && antigravityProfiles.length > 1)) && (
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
                {activeNativeProvider && activeNativeProviderState && activeNativeSlot && (
                  <NativeCliAccountAuthDeck
                    providerId={activeNativeProvider}
                    activeNativeProviderState={activeNativeProviderState}
                    activeNativeSlot={activeNativeSlot}
                    activeNativeDescriptor={activeNativeDescriptor}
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

                <ModelPickerModelCatalog
                  activeTab={activeTab}
                  isAntigravityOrFavTab={isAntigravityOrFavTab}
                  activeNativeProvider={activeNativeProvider}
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
                  isRoutingManaged={isRoutingManaged}
                  routingPolicy={routingPolicy}
                  busy={busy}
                  isZh={isZh}
                  t={t}
                  onSelectAntigravityModel={onSelectAntigravityModel}
                  onSelectNativeModel={onSelectNativeModel}
                  onSelectConfiguredApi={onSelectConfiguredApi}
                  onSelectOpenCodeSlot={onSelectOpenCodeSlot}
                  onSelectLocalCli={onSelectLocalCli}
                  onOpenSettings={onOpenSettings}
                />

                {!showRightColumn && quotaTriggerControl}
              </>
            )}
          </div>

          {showRightColumn && (
            <ModelPickerThinkingColumn
              activeNativeProvider={activeNativeProvider}
              activeNativeDescriptor={activeNativeDescriptor}
              activeAntigravityDescriptor={activeAntigravityDescriptor}
              selectedNativeEffortByProvider={selectedNativeEffortByProvider}
              selectedEffort={selectedEffort}
              busy={busy}
              locale={locale}
              t={t}
              onChangeNativeEffort={onChangeNativeEffort}
              onChangeEffort={onChangeEffort}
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
