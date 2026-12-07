import { Check, Info, Loader2, Lock, Plus, RefreshCw, ShieldCheck, Zap } from "lucide-react";
import type { ChatGptModel, ChatGptProfile, ChatGptState } from "@better-me/agent-contracts";
import { ChatGPTUsageIndicator, ContinueWithChatGPTButton } from "./siwc-ui-adapter";
import { openChatGptExternalUrl, type ChatGptSignInOptions } from "../../services/chatgpt-client";
import type { AgentState } from "../../lib/betterme-agent/storage";
import { ChatGptBlossomMark, ModelTierBrainIcon } from "./ProviderBrandMarks";
import { inferModelTier, parseChatGptProfileIdentity } from "./composerPlacementAndHelpers";

export interface ChatGptDirectPaneProps {
  locale: "zh" | "en";
  isDark: boolean;
  t: (zh: string, en: string) => string;
  hasAgent: boolean;
  selection: AgentState["selection"];
  isChatGptSelected: boolean;
  state?: ChatGptState;
  savedProfiles: readonly ChatGptProfile[];
  activeProfile?: ChatGptProfile;
  connectedWithSharing: boolean;
  isLimitIssue: boolean;
  waiting: boolean;
  busy: boolean;
  operation: string;
  loadingModels: boolean;
  models: readonly ChatGptModel[];
  modelError: string;
  error: string;
  authorizationUrl: string;
  showInfo: boolean;
  onToggleInfo: () => void;
  onRefreshModels: () => void;
  onStartSignIn: (options?: ChatGptSignInOptions) => void;
  onSelectProfile: (profileId: string) => void;
  onRemoveProfile: (profileId: string) => void;
  onSelectChatGptModel: (slug: string) => void;
  onToggleChatGptPlan: () => void;
  onManageUsage: () => void;
  onOpenLimitDialog: () => void;
  onRetryLimit: () => void;
  onCancelSignIn: () => void;
}

export function ChatGptDirectPane({
  locale,
  isDark,
  t,
  hasAgent,
  selection,
  isChatGptSelected,
  state,
  savedProfiles,
  activeProfile,
  connectedWithSharing,
  isLimitIssue,
  waiting,
  busy,
  operation,
  loadingModels,
  models,
  modelError,
  error,
  authorizationUrl,
  showInfo,
  onToggleInfo,
  onRefreshModels,
  onStartSignIn,
  onSelectProfile,
  onRemoveProfile,
  onSelectChatGptModel,
  onToggleChatGptPlan,
  onManageUsage,
  onOpenLimitDialog,
  onRetryLimit,
  onCancelSignIn,
}: ChatGptDirectPaneProps) {
  const authStageTone: "amber" | "emerald" =
    activeProfile && (activeProfile.state === "reauth-required" || activeProfile.state === "plan-disabled")
      ? "amber"
      : "emerald";

  return (
    <div className="bm-chatgpt-direct-stack">
      {savedProfiles.length > 0 ? (() => {
        const isMultiChatGpt = savedProfiles.length >= 2;
        const readyChatGptCount = savedProfiles.filter(
          item => item.state === "connected" && item.issue?.kind !== "limit",
        ).length;
        return (
          <div className={`bm-account-strip-wrap is-chatgpt-deck ${isMultiChatGpt ? "is-multi" : "is-single"}`}>
            <div className="bm-account-deck-header">
              <div className="bm-account-deck-meta">
                <span className="bm-account-deck-title">{t("ChatGPT 账号", "ChatGPT Account")}</span>
                {isMultiChatGpt && (
                  <span className="bm-account-count-badge">
                    {t(`${readyChatGptCount}/${savedProfiles.length} 可用`, `${readyChatGptCount}/${savedProfiles.length} ready`)}
                  </span>
                )}
                <button
                  type="button"
                  className="chatgpt-composer-info-btn is-inline-deck"
                  aria-label={t("了解 ChatGPT 套餐使用说明", "About ChatGPT plan usage")}
                  aria-expanded={showInfo}
                  title={t("了解授权与零静默计费说明", "About PKCE & zero-fallback policy")}
                  onClick={onToggleInfo}
                >
                  <Info size={12} />
                </button>
              </div>
              <div className="bm-account-deck-actions">
                {connectedWithSharing && (
                  <button
                    type="button"
                    className="bm-thinking-icon-btn"
                    disabled={busy || loadingModels}
                    aria-label={t("刷新 ChatGPT 模型列表", "Refresh ChatGPT models")}
                    title={t("刷新模型列表", "Refresh models")}
                    onClick={onRefreshModels}
                  >
                    <RefreshCw size={11.5} className={loadingModels ? "is-spinning" : ""} />
                  </button>
                )}
                <button
                  type="button"
                  data-testid="chatgpt-add-account-btn"
                  className="bm-account-add-btn"
                  disabled={busy || waiting}
                  title={t("添加另一个 ChatGPT 账号", "Add another ChatGPT account")}
                  onClick={() => onStartSignIn({ newProfile: true })}
                >
                  <Plus size={11} aria-hidden="true" />
                  <span>{t("新账号", "Add")}</span>
                </button>
              </div>
            </div>

            <div
              className={`bm-account-strip ${isMultiChatGpt ? "is-multi" : "is-single"}`}
              role="group"
              aria-label={t("切换已连接的 ChatGPT 账号", "Switch connected ChatGPT account")}
            >
              {savedProfiles.map(item => {
                const isSlotActive = item.id === activeProfile?.id;
                const isSlotLimited = item.issue?.kind === "limit";
                const identity = parseChatGptProfileIdentity(item);
                const dotClass = isSlotLimited
                  ? "is-limited"
                  : item.state === "connected"
                    ? "is-ready"
                    : "is-limited";
                const displayLabel = isMultiChatGpt ? identity.compactTitle : identity.cleanTitle;
                const statusChip = isSlotLimited
                  ? { text: t("限额", "Limit"), cls: "bm-account-429-badge" }
                  : item.state === "reauth-required"
                    ? { text: t("已过期", "Expired"), cls: "bm-account-429-badge" }
                    : item.state === "plan-disabled"
                      ? { text: t("待共享", "Share"), cls: "bm-account-tier-chip is-muted" }
                      : item.state !== "connected"
                        ? { text: t("待登录", "Auth"), cls: "bm-account-tier-chip is-muted" }
                        : !isMultiChatGpt
                          ? { text: t("已连接", "Ready"), cls: "bm-account-tier-chip is-emerald" }
                          : null;

                const fullTooltip = [
                  identity.cleanEmail || identity.cleanTitle,
                  isSlotLimited
                    ? t("触发套餐窗口限额", "Plan limit reached")
                    : item.state === "connected"
                      ? t("已连接", "Connected")
                      : t("需重新授权", "Reconnect required"),
                ].filter(Boolean).join(" · ");

                return (
                  <span
                    key={item.id}
                    className={`bm-account-slot-group ${isSlotActive ? "is-active" : ""} ${isSlotLimited ? "is-rate-limited" : ""} ${item.state !== "connected" ? "is-needs-reauth" : ""}`}
                  >
                    <button
                      type="button"
                      data-chatgpt-account-slot={item.id}
                      aria-pressed={isSlotActive}
                      disabled={busy || waiting}
                      title={fullTooltip}
                      className="bm-account-slot-pill is-identity-pill"
                      onClick={() => onSelectProfile(item.id)}
                    >
                      {!isMultiChatGpt ? (
                        <span className={`bm-chatgpt-monogram ${dotClass}`} aria-hidden="true">
                          {identity.monogram}
                        </span>
                      ) : (
                        <span className={`bm-account-dot ${dotClass}`} aria-hidden="true" />
                      )}
                      <span className="bm-account-slot-name">
                        {displayLabel}
                        {!isMultiChatGpt && identity.cleanEmail && identity.cleanEmail !== displayLabel && (
                          <span className="bm-account-slot-email">{` · ${identity.cleanEmail}`}</span>
                        )}
                      </span>
                      {statusChip && <span className={statusChip.cls}>{statusChip.text}</span>}
                      {isSlotActive && isMultiChatGpt && (
                        <Check size={11} strokeWidth={2.5} className="bm-account-active-check" aria-hidden="true" />
                      )}
                    </button>
                    {savedProfiles.length > 1 && (
                      <button
                        type="button"
                        data-delete-chatgpt-account={item.id}
                        disabled={busy || waiting}
                        aria-label={t(`移除 ChatGPT 账号 ${identity.cleanTitle}`, `Remove ChatGPT account ${identity.cleanTitle}`)}
                        title={t(`移除账号：${identity.cleanTitle}`, `Remove account: ${identity.cleanTitle}`)}
                        className="bm-account-slot-delete"
                        onClick={() => onRemoveProfile(item.id)}
                      >
                        ×
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          </div>
        );
      })() : null}

      {showInfo && (
        <p className="chatgpt-composer-info-note" role="note">
          {t(
            "通过官方 PKCE 协议授权使用你的 ChatGPT 套餐额度运行 Agent；绝不读取网页聊天记录，额度耗尽或异常时立即停止，绝不静默切换到付费 API Key。",
            "Uses official PKCE OAuth to run Agent tasks with your ChatGPT plan. Web chat history is never read, and BetterMe never falls back silently to paid API billing.",
          )}
        </p>
      )}

      {connectedWithSharing && activeProfile ? (
        <>
          <div className="chatgpt-composer-options bm-chatgpt-model-list" role="listbox" aria-label={t("可用模型列表", "Available models")}>
            {loadingModels ? (
              <div className="chatgpt-composer-loading" role="status">
                <Loader2 size={14} className="is-spinning" />
                <span>{t("正在同步账号可用模型…", "Syncing available models…")}</span>
              </div>
            ) : models.length > 0 ? (
              models.map((item, idx) => {
                const selected = isChatGptSelected && selection.profileId === activeProfile.id && selection.model === item.slug;
                const tier = inferModelTier(item, idx, models.length);
                const tierTag = tier === "high"
                  ? t("深度推理", "Reasoning")
                  : tier === "instant"
                    ? t("轻量高速", "Fast")
                    : t("均衡主力", "Balanced");
                return (
                  <button
                    key={item.slug}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={busy}
                    className={`chatgpt-composer-option bm-chatgpt-model-row ${selected ? "is-selected" : ""}`}
                    onClick={() => onSelectChatGptModel(item.slug)}
                  >
                    <span className="chatgpt-composer-option-main">
                      <span className={`bm-chatgpt-row-glyph ${selected ? "is-selected" : ""}`}>
                        <ModelTierBrainIcon tier={tier} />
                      </span>
                      <span className="chatgpt-composer-option-label">{item.displayName}</span>
                      <span className={`bm-chatgpt-tier-pill is-${tier}`}>{tierTag}</span>
                    </span>
                    {selected && <Check size={14} strokeWidth={2.3} className="chatgpt-composer-option-check" aria-hidden="true" />}
                  </button>
                );
              })
            ) : (
              <p className="chatgpt-composer-empty" role="status">
                {modelError || t("该账号暂未返回可用模型，请点击右上角刷新。", "No models returned for this account yet. Try refreshing.")}
              </p>
            )}
          </div>

          <div className="bm-chatgpt-governance-card">
            <div className="chatgpt-composer-toggle-row">
              <div className="chatgpt-composer-toggle-copy">
                <span className="bm-chatgpt-zap-badge" aria-hidden="true">
                  <Zap size={12.5} strokeWidth={2.1} />
                </span>
                <div className="bm-chatgpt-toggle-text">
                  <strong>{t("ChatGPT 套餐调度", "ChatGPT plan")}</strong>
                  <span>
                    {isChatGptSelected
                      ? t("当前正在消耗订阅额度", "Using subscription allowance")
                      : t("暂停使用 · 免 API Key", "Paused · no API key")}
                  </span>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isChatGptSelected}
                aria-label={t("使用 ChatGPT 套餐", "Use ChatGPT plan")}
                className={`chatgpt-composer-switch ${isChatGptSelected ? "is-on" : ""}`}
                disabled={busy || waiting || !hasAgent || Boolean(state?.authorizationUnavailableReason)}
                onClick={onToggleChatGptPlan}
              >
                <span className="chatgpt-composer-switch-thumb" />
              </button>
            </div>

            <div className="chatgpt-composer-usage-banner">
              <ChatGPTUsageIndicator
                locale={locale}
                source="plan"
                limitReached={isLimitIssue}
                limitWindow="unknown"
                onManageUsage={onManageUsage}
              />
              {isLimitIssue && (
                <div className="chatgpt-composer-limit-actions">
                  <button type="button" className="chatgpt-composer-link-btn" onClick={onOpenLimitDialog}>
                    {t("查看额度说明", "View details")}
                  </button>
                  <button type="button" className="chatgpt-composer-link-btn" disabled={busy} onClick={onRetryLimit}>
                    {t("我已检查，允许重试", "Allow manual retry")}
                  </button>
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="bm-chatgpt-auth-stage" data-tone={authStageTone} data-testid="chatgpt-auth-stage">
          <div className="bm-chatgpt-stage-head">
            <span className={`bm-chatgpt-stage-emblem is-${authStageTone}`} aria-hidden="true">
              <ChatGptBlossomMark size={16} />
            </span>
            <div className="bm-chatgpt-stage-copy">
              <div className="bm-chatgpt-stage-title-row">
                <strong>
                  {activeProfile?.state === "reauth-required"
                    ? t("登录凭证已到期", "Session expired")
                    : activeProfile?.state === "plan-disabled"
                      ? t("尚未开启套餐额度共享", "Plan sharing disabled")
                      : t("接入你的 ChatGPT 订阅套餐", "Connect your ChatGPT plan")}
                </strong>
                {savedProfiles.length === 0 && (
                  <button
                    type="button"
                    className="chatgpt-composer-info-btn is-inline-deck"
                    aria-label={t("了解 ChatGPT 套餐使用说明", "About ChatGPT plan usage")}
                    aria-expanded={showInfo}
                    onClick={onToggleInfo}
                  >
                    <Info size={12} />
                  </button>
                )}
              </div>
              <p>
                {activeProfile?.state === "reauth-required"
                  ? t("重新登录即可恢复免 Key 套餐推理额度。", "Sign in again to restore plan inference.")
                  : activeProfile?.state === "plan-disabled"
                    ? t("在官方授权页勾选套餐共享即可免 Key 启用。", "Enable plan sharing on OpenAI to activate.")
                    : t("复用 Plus / Pro / Team 订阅额度，免配 API Key。", "Use Plus, Pro, or Team quota with zero API keys.")}
              </p>
            </div>
          </div>

          <div className="bm-chatgpt-stage-cta">
            <ContinueWithChatGPTButton
              data-oai-siwc-composer-button=""
              locale={locale}
              appearance={isDark ? "white" : "black"}
              label="continue"
              loading={waiting || operation === "sign-in"}
              disabled={busy || waiting || Boolean(state?.authorizationUnavailableReason)}
              onClick={() => {
                if (activeProfile?.state === "plan-disabled") onStartSignIn({ profileId: activeProfile.id, reconsent: true });
                else if (activeProfile?.state === "reauth-required" || activeProfile?.state === "signed-out") onStartSignIn({ profileId: activeProfile.id });
                else onStartSignIn({ newProfile: true });
              }}
            />

            {waiting && (
              <div className="chatgpt-composer-waiting-actions">
                {authorizationUrl && (
                  <button type="button" className="chatgpt-composer-link-btn" onClick={() => void openChatGptExternalUrl(authorizationUrl)}>
                    {t("重新打开浏览器授权页", "Reopen sign-in page")}
                  </button>
                )}
                <button type="button" className="chatgpt-composer-link-btn" disabled={busy} onClick={onCancelSignIn}>
                  {t("取消授权", "Cancel")}
                </button>
              </div>
            )}
          </div>

          {activeProfile?.state === "plan-disabled" && (
            <div className="chatgpt-composer-usage-banner">
              <ChatGPTUsageIndicator
                locale={locale}
                source="unknown"
                limitReached={isLimitIssue}
                limitWindow="unknown"
                onManageUsage={onManageUsage}
              />
            </div>
          )}

          <div className="bm-chatgpt-trust-strip" aria-label={t("安全与计费承诺", "Privacy & billing guarantees")}>
            <span>
              <ShieldCheck size={11} aria-hidden="true" />
              {t("PKCE 官方直连", "Official PKCE")}
            </span>
            <i aria-hidden="true">·</i>
            <span>{t("不读网页对话", "Chats stay private")}</span>
            <i aria-hidden="true">·</i>
            <span>
              <Lock size={10.5} aria-hidden="true" />
              {t("零静默付费", "No silent API fees")}
            </span>
          </div>
        </div>
      )}

      {state?.authorizationUnavailableReason && (
        <p className="chatgpt-composer-alert" role="alert">{state.authorizationUnavailableReason}</p>
      )}
      {(error || state?.attempt?.issue?.message || (activeProfile?.issue && !isLimitIssue ? activeProfile.issue.message : "")) && (
        <p className="chatgpt-composer-alert" role="alert">
          {error || state?.attempt?.issue?.message || activeProfile?.issue?.message}
        </p>
      )}
    </div>
  );
}
