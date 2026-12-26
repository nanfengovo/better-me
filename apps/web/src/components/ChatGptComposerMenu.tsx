import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ChevronUp, Cpu, Loader2, Terminal } from "lucide-react";
import type { LlmConfig } from "@better-me/core";
import {
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  NATIVE_CLI_MODEL_CATALOGS,
  parseAntigravityModelSlug,
} from "@better-me/agent-contracts";
import { ChatGPTRecoveryDialog } from "./composer/siwc-ui-adapter";
import { defaultChatGptClient, openChatGptExternalUrl, type ChatGptClient } from "../services/chatgpt-client";
import { defaultAntigravityAcpClient, type AntigravityAcpClient } from "../services/acp-client";
import { defaultNativeAccountsClient, type NativeAccountsClient } from "../services/native-accounts-client";
import { NATIVE_PROVIDER_DISPLAY_NAMES } from "../lib/agent-task-runtime";
import { useUiPreferences } from "../lib/ui-preferences";
import { openSystemSettings } from "../lib/settings-navigation";
import {
  AntigravityArchMark,
  ClaudeSparkMark,
  GeminiSparkleMark,
  ModelPickerPopover,
  hasRightThinkingColumn,
  type ChatGptDirectFooterSummary,
  type ChatGptSubMode,
  type PickerProviderTab,
} from "./composer/ModelPickerPopover";
import { ChatGptPillMark } from "./composer/ProviderBrandMarks";
import { QuotaAccountSwitchBar, type QuotaAccountSwitchBarProps } from "./composer/QuotaAccountSwitchBar";
import { effortDisplayLabel } from "./composer/ThinkingDepthSlider";
import {
  OPEN_MODEL_PICKER_EVENT,
  compactAccountBadgeLabel,
  compactModelLabel,
  composerPopoverPlacement,
  openTrustedNativeAuthUrl,
  parseChatGptProfileIdentity,
  type ComposerPlacement,
} from "./composer/composerPlacementAndHelpers";
import { supportedChatGptDirectEfforts } from "./composer/modelPickerTypesAndHelpers";
import { useComposerRuntimeControllers } from "./composer/useComposerRuntimeControllers";
import "./siwc-theme.css";
import "./chatgpt-composer-menu.css";

export {
  OPEN_MODEL_PICKER_EVENT,
  QuotaAccountSwitchBar,
  composerPopoverPlacement,
  type QuotaAccountSwitchBarProps,
};

export interface ChatGptComposerMenuProps {
  llmConfig: LlmConfig;
  disabled?: boolean;
  compact?: boolean;
  align?: "left" | "right";
  client?: ChatGptClient;
  acpClient?: AntigravityAcpClient;
  nativeAccountsClient?: NativeAccountsClient;
  onOpenAiConfig?: () => void;
}

export const ChatGptComposerMenu = memo(function ChatGptComposerMenu({
  llmConfig,
  disabled = false,
  compact = false,
  align = "right",
  client = defaultChatGptClient,
  acpClient = defaultAntigravityAcpClient,
  nativeAccountsClient = defaultNativeAccountsClient,
  onOpenAiConfig,
}: ChatGptComposerMenuProps) {
  const { t, locale, theme } = useUiPreferences();
  const isDark = theme === "dark";
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const [userChosenTab, setUserChosenTab] = useState<PickerProviderTab | null>(null);
  const [userChosenSubMode, setUserChosenSubMode] = useState<ChatGptSubMode | null>(null);
  const [placement, setPlacement] = useState<ComposerPlacement>();
  const [limitDialogOpen, setLimitDialogOpen] = useState(false);

  const ctrl = useComposerRuntimeControllers({
    open,
    disabled,
    client,
    acpClient,
    nativeAccountsClient,
    t,
    onClosePopover: () => setOpen(false),
  });

  useEffect(() => {
    if (!open) {
      setUserChosenTab(null);
      setUserChosenSubMode(null);
    }
  }, [open]);

  const defaultTab: PickerProviderTab = useMemo(() => {
    if (ctrl.nativeLocalSelection) return "local";
    if (ctrl.isAntigravitySelected) return "antigravity";
    if (ctrl.isNativeSelected) {
      const pid = ctrl.resolvedNativeSelection?.providerId;
      if (pid === "claude-code") return "claude";
      if (pid === "codex") return "chatgpt";
      if (pid === "gemini-cli") return "gemini";
      return "local";
    }
    if (ctrl.isChatGptSelected || ctrl.connectedWithSharing) return "chatgpt";
    if (ctrl.isRoutingManaged) return "local";
    if (ctrl.acpState?.installed && ctrl.acpState.authenticated) return "antigravity";
    return "chatgpt";
  }, [
    ctrl.acpState?.authenticated,
    ctrl.acpState?.installed,
    ctrl.connectedWithSharing,
    ctrl.isAntigravitySelected,
    ctrl.isChatGptSelected,
    ctrl.isNativeSelected,
    ctrl.isRoutingManaged,
    ctrl.nativeLocalSelection,
    ctrl.resolvedNativeSelection?.providerId,
  ]);

  const defaultSubMode: ChatGptSubMode =
    ctrl.isNativeSelected && ctrl.resolvedNativeSelection?.providerId === "codex" ? "codex" : "direct";

  const activeTab: PickerProviderTab = userChosenTab ?? defaultTab;
  const activeChatGptSubMode: ChatGptSubMode = userChosenSubMode ?? defaultSubMode;
  const showLocalCatalog = open && (activeTab === "api" || activeTab === "favorites");
  const { refreshLocalFreeModels, cancelPendingLocalModels } = ctrl;
  useEffect(() => {
    if (!showLocalCatalog) return;
    void refreshLocalFreeModels();
    return cancelPendingLocalModels;
  }, [showLocalCatalog, refreshLocalFreeModels, cancelPendingLocalModels]);

  const preferredPopoverWidth = hasRightThinkingColumn(activeTab, activeChatGptSubMode)
    ? 672
    : (compact ? 396 : 428);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const sidebar = trigger.closest<HTMLElement>(".agent-sidebar");
    const place = () => {
      const clientW = document.documentElement?.clientWidth || 0;
      const clientH = document.documentElement?.clientHeight || 0;
      const vw = clientW > 0 ? Math.min(window.innerWidth, clientW) : window.innerWidth;
      const vh = clientH > 0 ? Math.min(window.innerHeight, clientH) : window.innerHeight;
      const next = composerPopoverPlacement(
        trigger.getBoundingClientRect(),
        { width: vw, height: vh },
        preferredPopoverWidth,
        align,
        sidebar?.getBoundingClientRect(),
      );
      const renderedWidth = popoverRef.current?.offsetWidth ?? 0;
      if (renderedWidth > next.width && vw > 24) {
        const clampedWidth = Math.min(renderedWidth, vw - 24);
        next.left = Math.max(12, Math.min(next.left, vw - clampedWidth - 12));
      }
      setPlacement(previous =>
        previous
        && Object.keys(next).every(key => next[key as keyof ComposerPlacement] === previous[key as keyof ComposerPlacement])
        && previous.side === next.side
          ? previous
          : next,
      );
    };
    place();
    const observer = typeof window.ResizeObserver === "function" ? new window.ResizeObserver(place) : undefined;
    observer?.observe(trigger);
    if (popoverRef.current) observer?.observe(popoverRef.current);
    if (sidebar) observer?.observe(sidebar);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, align, preferredPopoverWidth]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node) && !popoverRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function handleManageUsage() {
    void openChatGptExternalUrl(ctrl.state?.usageUrl ?? "https://chatgpt.com/settings/usage");
  }

  function handleOpenSettings() {
    setOpen(false);
    if (onOpenAiConfig && !ctrl.nativeLocalSelection && !ctrl.isChatGptSelected && !ctrl.isAntigravitySelected && !ctrl.isNativeSelected) onOpenAiConfig();
    else openSystemSettings("tools");
  }

  const antigravityDisplay = useMemo(() => {
    const catalog = ctrl.acpState?.models?.length ? ctrl.acpState.models : DEFAULT_ANTIGRAVITY_MODEL_CATALOG;
    const rawId = (ctrl.isAntigravitySelected ? ctrl.selection.model : ctrl.stagedModelId) || "gemini-4-neon";
    const parsed = parseAntigravityModelSlug(rawId, catalog);
    const descriptor = catalog.find(item => item.id === parsed.baseModelId) ?? DEFAULT_ANTIGRAVITY_MODEL_CATALOG[0]!;
    const eff = descriptor.isOrchestrator || descriptor.supportedEfforts.length === 0
      ? undefined
      : (ctrl.selection.effort ?? parsed.effort ?? descriptor.defaultEffort ?? "high");
    const modelTitle = compact ? descriptor.shortName : descriptor.name;
    const label = eff ? `${modelTitle} ${effortDisplayLabel(eff)}` : modelTitle;
    return { descriptor, effort: eff, modelTitle, label };
  }, [ctrl.acpState?.models, compact, ctrl.isAntigravitySelected, ctrl.selection.model, ctrl.selection.effort, ctrl.stagedModelId]);

  const nativeDisplay = useMemo(() => {
    if (!ctrl.isNativeSelected || !ctrl.resolvedNativeSelection?.providerId) return null;
    const pid = ctrl.resolvedNativeSelection.providerId;
    const providerState = ctrl.nativeProviders.find(p => p.providerId === pid);
    const selectedSlot = providerState?.profiles.find(p => p.id === (ctrl.resolvedNativeSelection?.profileId || "default"));
    const liveModels = providerState?.models;
    const catalog = liveModels && liveModels.length > 0 ? liveModels : (NATIVE_CLI_MODEL_CATALOGS[pid] ?? []);
    const desc = catalog.find(item => item.id === ctrl.selection.model);
    const modelTitle = desc
      ? (compact ? desc.shortName : desc.name)
      : (ctrl.selection.model || NATIVE_PROVIDER_DISPLAY_NAMES[pid]);
    const eff = pid === "gemini-cli" || selectedSlot?.effortMode === "provider-default" ? undefined : ctrl.selection.effort;
    return {
      providerId: pid,
      modelTitle,
      effort: eff,
      label: eff ? `${modelTitle} ${effortDisplayLabel(eff)}` : modelTitle,
    };
  }, [compact, ctrl.isNativeSelected, ctrl.nativeProviders, ctrl.resolvedNativeSelection?.providerId, ctrl.resolvedNativeSelection?.profileId, ctrl.selection.effort, ctrl.selection.model]);

  const selectedModelDisplay = ctrl.models.find(item => item.slug === ctrl.selection.model)?.displayName ?? ctrl.selection.model;
  const triggerLabel = ctrl.nativeLocalSelection
    ? compactModelLabel(`${ctrl.nativeLocalSelection.executorId} · ${ctrl.nativeLocalSelection.model}（本地）`,compact?28:40)
    : ctrl.isRoutingManaged
    ? compactModelLabel(ctrl.routing?.policy?.preferred || t("统一底座", "Unified"), compact ? 20 : 28)
    : ctrl.isAntigravitySelected
      ? antigravityDisplay.modelTitle
      : ctrl.isNativeSelected && nativeDisplay
        ? compactModelLabel(nativeDisplay.modelTitle, compact ? 20 : 28)
        : ctrl.isChatGptSelected
          ? compactModelLabel(selectedModelDisplay || (ctrl.waiting ? t("连接中…", "Connecting…") : t("选择 ChatGPT 模型", "Select model")), compact ? 20 : 28)
          : compactModelLabel(llmConfig.model || t("模型", "Model"), compact ? 20 : 28);

  const profiles = ctrl.state?.profiles;
  const savedProfiles = useMemo(() => profiles?.filter(item => !item.pending) ?? [], [profiles]);
  const hasAttention = ctrl.isChatGptSelected && (!ctrl.connectedWithSharing || ctrl.isLimitIssue || !ctrl.selection.model);

  const activeAccountChip = useMemo((): { label: string; fullLabel: string; limited: boolean; ready: boolean } | null => {
    if (ctrl.isRoutingManaged) return null;
    if (ctrl.isAntigravitySelected) {
      const profiles = ctrl.acpState?.profiles ?? [];
      if (profiles.length < 2) return null;
      const targetId = ctrl.selection.profileId || ctrl.acpState?.activeProfileId || "default";
      const slot = profiles.find(p => p.id === targetId) ?? profiles[0];
      if (!slot) return null;
      return {
        label: compactAccountBadgeLabel(slot.label, compact),
        fullLabel: slot.label,
        limited: slot.status === "rate_limited",
        ready: Boolean(slot.authenticated) && slot.status !== "rate_limited",
      };
    }
    if (ctrl.isNativeSelected && ctrl.resolvedNativeSelection?.providerId) {
      const prov = ctrl.nativeProviders.find(p => p.providerId === ctrl.resolvedNativeSelection!.providerId);
      const profiles = prov?.profiles ?? [];
      if (profiles.length < 2) return null;
      const targetId = ctrl.resolvedNativeSelection.profileId || prov?.activeProfileId || "default";
      const slot = profiles.find(p => p.id === targetId) ?? profiles[0];
      if (!slot) return null;
      return {
        label: compactAccountBadgeLabel(slot.label, compact),
        fullLabel: slot.label,
        limited: slot.status === "rate_limited",
        ready: Boolean(slot.authorized) && slot.status === "ready",
      };
    }
    if (ctrl.isChatGptSelected) {
      if (savedProfiles.length < 2 || !ctrl.activeProfile) return null;
      const raw = ctrl.activeProfile.name || ctrl.activeProfile.email?.split("@")[0] || ctrl.activeProfile.label;
      return {
        label: compactAccountBadgeLabel(raw, compact),
        fullLabel: ctrl.activeProfile.label,
        limited: ctrl.activeProfile.issue?.kind === "limit",
        ready: ctrl.activeProfile.state === "connected" && ctrl.activeProfile.issue?.kind !== "limit",
      };
    }
    return null;
  }, [
    ctrl.acpState?.activeProfileId,
    ctrl.acpState?.profiles,
    ctrl.activeProfile,
    compact,
    ctrl.isAntigravitySelected,
    ctrl.isChatGptSelected,
    ctrl.isNativeSelected,
    ctrl.isRoutingManaged,
    ctrl.nativeProviders,
    ctrl.resolvedNativeSelection,
    savedProfiles.length,
    ctrl.selection.profileId,
  ]);

  const chatGptFooterSummary: ChatGptDirectFooterSummary = useMemo(() => {
    const activeIdentity = ctrl.activeProfile ? parseChatGptProfileIdentity(ctrl.activeProfile) : null;
    if (ctrl.connectedWithSharing && ctrl.activeProfile) {
      if (ctrl.isLimitIssue) {
        return {
          tone: "amber",
          title: `${activeIdentity?.cleanTitle ?? ctrl.activeProfile.label} · ${t("窗口限额保护", "Window limit reached")}`,
          sub: t("已暂停本账号调用 · 绝不静默切换付费 API", "Paused on quota limit · zero silent paid fallback"),
        };
      }
      return {
        tone: "online",
        title: `${activeIdentity?.cleanTitle ?? "ChatGPT"} · ${ctrl.isChatGptSelected ? t("套餐调度中", "Plan active") : t("已连接就绪", "Connected")}`,
        sub: t("OpenAI 官方 PKCE 会话 · 零静默付费回退", "Official OpenAI PKCE session · zero silent API billing"),
      };
    }
    if (ctrl.activeProfile?.state === "reauth-required" || ctrl.activeProfile?.state === "plan-disabled") {
      const emailPrefix =
        activeIdentity?.cleanEmail && activeIdentity.cleanEmail !== activeIdentity.cleanTitle
          ? `${activeIdentity.cleanEmail} · `
          : "";
      return {
        tone: "amber",
        title: `${activeIdentity?.cleanTitle ?? ctrl.activeProfile.label} · ${
          ctrl.activeProfile.state === "plan-disabled" ? t("待开启套餐共享", "Sharing off") : t("登录凭证已到期", "Session expired")
        }`,
        sub: `${emailPrefix}${t("PKCE 本机隔离会话 · 零静默付费回退", "Official PKCE isolated session · zero silent API fees")}`,
      };
    }
    return {
      tone: "muted",
      title: t("OpenAI ChatGPT · 套餐直连", "OpenAI ChatGPT · Plan Direct"),
      sub: t("官方 PKCE 本机授权 · 免 API Key 调用订阅模型", "Official local PKCE OAuth · uses your ChatGPT plan"),
    };
  }, [ctrl.activeProfile, ctrl.connectedWithSharing, ctrl.isChatGptSelected, ctrl.isLimitIssue, t]);

  const chatGptDirect = useMemo(() => ({
    isChatGptSelected: ctrl.isChatGptSelected,
    chatGptState: ctrl.state,
    savedProfiles,
    activeProfile: ctrl.activeProfile,
    connectedWithSharing: Boolean(ctrl.connectedWithSharing),
    isLimitIssue: Boolean(ctrl.isLimitIssue),
    waiting: ctrl.waiting,
    operation: ctrl.operation,
    loadingModels: ctrl.loadingModels,
    models: ctrl.models,
    modelError: ctrl.modelError,
    error: ctrl.error,
    authorizationUrl: ctrl.authorizationUrl,
    selectedProfileId: ctrl.selection.profileId,
    selectedModelSlug: ctrl.selection.model,
    selectedEffort: ctrl.isChatGptSelected && ctrl.selection.effort ? ctrl.selection.effort : ctrl.stagedChatGptEffort,
    onRefreshModels: () => void ctrl.runAction("refresh", async () => { await ctrl.refreshState(); ctrl.setRefreshTick(c => c + 1); }),
    onStartSignIn: ctrl.startSignIn,
    onSelectProfile: ctrl.handleSelectProfile,
    onRemoveProfile: ctrl.handleRemoveProfile,
    onSelectChatGptModel: ctrl.handleSelectChatGptModel,
    onChangeEffort: ctrl.handleChangeChatGptEffort,
    onToggleChatGptPlan: ctrl.handleToggleChatGptPlan,
    onManageUsage: () => void openChatGptExternalUrl(ctrl.state?.usageUrl ?? "https://chatgpt.com/settings/usage"),
    onOpenLimitDialog: () => setLimitDialogOpen(true),
    onRetryLimit: ctrl.handleRetryLimit,
    onCancelSignIn: ctrl.handleCancelSignIn,
    onReopenSignIn: ctrl.handleReopenSignIn,
  }), [
    ctrl,
    savedProfiles,
  ]);

  return (
    <div className={`chatgpt-composer-menu ${compact ? "is-compact" : ""} ${open ? "is-open" : ""}`} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`chatgpt-composer-trigger ${ctrl.isChatGptSelected ? "is-chatgpt" : ""} ${ctrl.isAntigravitySelected ? "is-antigravity" : ""} ${ctrl.isNativeSelected ? "is-native" : ""} ${hasAttention ? "needs-attention" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen(current => !current)}
        title={ctrl.nativeLocalSelection
          ? t(`已选择本地 ${ctrl.nativeLocalSelection.executorId} × ${ctrl.nativeLocalSelection.model}（不回退云端）`,`Selected local ${ctrl.nativeLocalSelection.executorId} × ${ctrl.nativeLocalSelection.model} (no cloud fallback)`)
          : ctrl.isAntigravitySelected
          ? t(
              `当前使用 Antigravity ACP：${antigravityDisplay.label}${activeAccountChip ? ` · 账号：${activeAccountChip.fullLabel}` : ""}`,
              `Using Antigravity ACP: ${antigravityDisplay.label}${activeAccountChip ? ` · Account: ${activeAccountChip.fullLabel}` : ""}`,
            )
          : ctrl.isNativeSelected && nativeDisplay
            ? t(
                `当前使用本机 CLI：${nativeDisplay.label}${activeAccountChip ? ` · 槽位：${activeAccountChip.fullLabel}` : ""}`,
                `Using local CLI: ${nativeDisplay.label}${activeAccountChip ? ` · Slot: ${activeAccountChip.fullLabel}` : ""}`,
              )
            : ctrl.isChatGptSelected
              ? t(
                  `当前使用 ChatGPT 套餐：${selectedModelDisplay || "待选模型"}${activeAccountChip ? ` · 账号：${activeAccountChip.fullLabel}` : ""}`,
                  `Using ChatGPT plan: ${selectedModelDisplay || "choose model"}${activeAccountChip ? ` · Account: ${activeAccountChip.fullLabel}` : ""}`,
                )
              : t(`当前模型：${llmConfig.model || "未配置"}（点击切换多账号与模型）`, `Current model: ${llmConfig.model || "not set"} (click to switch providers & accounts)`)}
      >
        {ctrl.isAntigravitySelected ? (
          <AntigravityArchMark size={14} />
        ) : ctrl.isNativeSelected && nativeDisplay?.providerId === "claude-code" ? (
          <ClaudeSparkMark size={14} active />
        ) : ctrl.isNativeSelected && nativeDisplay?.providerId === "codex" ? (
          <ChatGptPillMark />
        ) : ctrl.isNativeSelected && nativeDisplay?.providerId === "gemini-cli" ? (
          <GeminiSparkleMark size={14} active />
        ) : ctrl.isNativeSelected ? (
          <Terminal size={13} className="chatgpt-composer-cpu-icon" aria-hidden="true" />
        ) : ctrl.isChatGptSelected ? (
          <ChatGptPillMark />
        ) : (
          <Cpu size={13} className="chatgpt-composer-cpu-icon" aria-hidden="true" />
        )}
        <span className="chatgpt-composer-trigger-label">{triggerLabel}</span>
        {ctrl.isAntigravitySelected && antigravityDisplay.effort && (
          <span className="bm-trigger-effort-text" data-effort={antigravityDisplay.effort}>
            {` ${effortDisplayLabel(antigravityDisplay.effort)}`}
          </span>
        )}
        {ctrl.isNativeSelected && nativeDisplay?.effort && (
          <span className="bm-trigger-effort-text" data-effort={nativeDisplay.effort}>
            {` ${effortDisplayLabel(nativeDisplay.effort)}`}
          </span>
        )}
        {ctrl.isChatGptSelected && chatGptDirect.selectedEffort && supportedChatGptDirectEfforts(ctrl.selection.model).length > 0 && (
          <span className="bm-trigger-effort-text" data-effort={chatGptDirect.selectedEffort}>
            {` ${effortDisplayLabel(chatGptDirect.selectedEffort)}`}
          </span>
        )}
        {activeAccountChip && (
          <span
            className={`bm-trigger-account-chip ${activeAccountChip.limited ? "is-limited" : activeAccountChip.ready ? "is-ready" : "is-unready"}`}
            data-testid="composer-active-account-chip"
          >
            <span className="bm-trigger-account-dot" aria-hidden="true" />
            <span>{activeAccountChip.label}</span>
          </span>
        )}
        {ctrl.waiting && <Loader2 size={12} className="is-spinning" aria-hidden="true" />}
        <ChevronUp size={13} className={`chatgpt-composer-chevron ${open ? "is-open" : ""}`} aria-hidden="true" />
      </button>

      {open && placement && createPortal(
        <ModelPickerPopover
          menuId={menuId}
          align={align}
          side={placement.side}
          style={{ left: placement.left, width: placement.width, maxHeight: placement.maxHeight, top: placement.top, bottom: placement.bottom, "--bm-picker-avail-h": `${placement.maxHeight}px` } as CSSProperties}
          popoverRef={popoverRef}
          locale={locale}
          isDark={isDark}
          t={t}
          busy={ctrl.busy}
          llmConfig={llmConfig}
          activeTab={activeTab}
          onSelectTab={tab => setUserChosenTab(tab)}
          chatGptSubMode={activeChatGptSubMode}
          onChangeChatGptSubMode={mode => setUserChosenSubMode(mode)}
          acpState={ctrl.acpState}
          acpLoading={ctrl.acpLoading}
          acpLoginHint={ctrl.acpLoginHint}
          acpLoginPending={ctrl.acpLoginPending}
          acpLoginUrl={ctrl.acpLoginUrl}
          onCancelAntigravityLogin={ctrl.handleCancelAntigravityLogin}
          selectedSelectionKind={ctrl.nativeLocalSelection?"native-local":ctrl.selection.kind}
          nativeLocalSelection={ctrl.nativeLocalSelection}
          onSelectNativeLocal={ctrl.handleSelectNativeLocal}
          onStopNativeLocal={ctrl.handleStopNativeLocal}
          selectedAntigravityProfileId={ctrl.isAntigravitySelected ? ctrl.selection.profileId : ctrl.stagedAcpProfileId}
          selectedAntigravityModelId={ctrl.isAntigravitySelected ? ctrl.selection.model : ctrl.stagedModelId}
          selectedEffort={ctrl.isAntigravitySelected && ctrl.selection.effort ? ctrl.selection.effort : ctrl.stagedEffort}
          permissionMode={ctrl.permissionMode}
          onSelectAntigravityProfile={ctrl.handleSelectAntigravityProfile}
          onCreateAntigravityProfile={ctrl.handleCreateAntigravityProfile}
          onDeleteAntigravityProfile={ctrl.handleDeleteAntigravityProfile}
          onSelectAntigravityModel={(modelId, effort) => ctrl.commitAntigravitySelection(modelId, effort)}
          onChangeEffort={ctrl.handleChangeAntigravityEffort}
          onChangePermissionMode={ctrl.handleChangePermissionMode}
          onRefreshAntigravity={() => void ctrl.refreshAcpState(true)}
          onLoginAntigravity={ctrl.handleLoginAntigravity}
          nativeProviders={ctrl.nativeProviders}
          nativeLoading={ctrl.nativeLoading}
          nativeError={ctrl.nativeError}
          nativeLoginByProvider={ctrl.nativeLoginByProvider}
          selectedNativeProviderId={ctrl.resolvedNativeSelection?.providerId}
          selectedNativeProfileId={ctrl.isNativeSelected ? ctrl.resolvedNativeSelection?.profileId ?? "" : ""}
          selectedNativeModelByProvider={ctrl.stagedNativeModelByProvider}
          selectedNativeEffortByProvider={ctrl.stagedNativeEffortByProvider}
          onRefreshNativeProviders={() => void ctrl.refreshNativeProviders()}
          onSelectNativeProfile={ctrl.handleSelectNativeProfile}
          onCreateNativeProfile={ctrl.handleCreateNativeProfile}
          onDeleteNativeProfile={ctrl.handleDeleteNativeProfile}
          onSelectNativeModel={ctrl.handleSelectNativeModel}
          onChangeNativeEffort={ctrl.handleChangeNativeEffort}
          onStartNativeLogin={ctrl.handleStartNativeLogin}
          onSubmitClaudeAuthCode={ctrl.handleSubmitClaudeAuthCode}
          onCancelNativeLogin={ctrl.handleCancelNativeLogin}
          onAuthorizeNativeApiKey={ctrl.handleAuthorizeNativeApiKey}
          onOpenExternalUrl={url => void openTrustedNativeAuthUrl(url)}
          localFreeModels={ctrl.localFreeModels}
          localFreeLoading={ctrl.localFreeLoading}
          onRefreshLocalFreeModels={() => void refreshLocalFreeModels(true)}
          onEnsureLocalFreeModels={refreshLocalFreeModels}
          onSelectLocalFreeModel={item => ctrl.handleSelectLocalFreeModel(item, llmConfig)}
          isRoutingManaged={ctrl.isRoutingManaged}
          routingPolicy={ctrl.routing?.policy}
          onSelectConfiguredApi={() => { ctrl.switchToLegacyMode("current"); setOpen(false); }}
          onSelectOpenCodeSlot={profileId => { ctrl.commitNativeSelection("opencode", "", undefined, profileId); setOpen(false); }}
          onSelectLocalCli={runtimeId => {
            if (!ctrl.routing?.policy) return;
            void ctrl.routing.update({
              ...ctrl.routing.policy,
              mode: "manual",
              preferred: runtimeId as typeof ctrl.routing.policy.preferred,
            }).then(()=>{ctrl.clearNativeLocalSelection();setOpen(false);}).catch(()=>undefined);
          }}
          onOpenSettings={handleOpenSettings}
          onClosePopover={() => setOpen(false)}
          selectionError={ctrl.selectionError}
          agentStorageBlocked={ctrl.agentStorageBlocked}
          onReloadAgentAndRetrySelection={ctrl.handleReloadAndRetrySelection}
          chatGptConnected={Boolean(ctrl.connectedWithSharing)}
          chatGptLimitReached={Boolean(ctrl.isLimitIssue)}
          chatGptProfilesCount={savedProfiles.length}
          chatGptFooterSummary={chatGptFooterSummary}
          chatGptDirect={chatGptDirect}
        />,
        document.body,
      )}

      {ctrl.isLimitIssue && ctrl.activeProfile && (
        <ChatGPTRecoveryDialog
          open={limitDialogOpen}
          kind="usage_limit"
          locale={locale}
          appName="BetterMe"
          limitWindow="unknown"
          primaryActionLabel={t("管理用量", "Manage usage")}
          onPrimaryAction={() => { handleManageUsage(); setLimitDialogOpen(false); }}
          secondaryActionLabel={t("我已检查，允许下次重试", "I checked usage — allow retry")}
          onSecondaryAction={() => {
            ctrl.handleRetryLimit();
            setLimitDialogOpen(false);
          }}
          onDismiss={() => setLimitDialogOpen(false)}
        />
      )}
    </div>
  );
});
