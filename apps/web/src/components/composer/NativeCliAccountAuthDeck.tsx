import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, KeyRound, LogIn, Plus, RefreshCw } from "lucide-react";
import type {
  NativeAccountProfile,
  NativeCliModelDescriptor,
  NativeProviderId,
  NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import type { NativeLoginStatus } from "../../services/native-accounts-client";

export interface NativeCliAccountAuthDeckProps {
  providerId: "claude-code" | "codex" | "gemini-cli";
  activeNativeProviderState: NativeProviderProfilesState;
  activeNativeSlot: NativeAccountProfile;
  activeNativeDescriptor?: NativeCliModelDescriptor;
  nativeLoading: boolean;
  nativeError: string;
  nativeLoginByProvider: Readonly<Partial<Record<"claude-code" | "codex", NativeLoginStatus>>>;
  addingAccountFor: string | null;
  newAccountLabel: string;
  claudeCodeInput: string;
  showApiKeyFallbackFor: string | null;
  apiKeyDraft: string;
  busy: boolean;
  t: (zh: string, en: string) => string;
  onSetAddingAccountFor: (next: string | null) => void;
  onSetNewAccountLabel: (next: string) => void;
  onSetClaudeCodeInput: (next: string) => void;
  onSetShowApiKeyFallbackFor: (updater: (cur: string | null) => string | null) => void;
  onSetApiKeyDraft: (next: string) => void;
  onRefreshNativeProviders: () => void;
  onSelectNativeProfile: (providerId: NativeProviderId, profileId: string) => Promise<void>;
  onCreateNativeProfile: (providerId: NativeProviderId, label: string) => Promise<void>;
  onDeleteNativeProfile: (providerId: NativeProviderId, profileId: string) => Promise<void>;
  onStartNativeLogin: (providerId: "claude-code" | "codex", profileId: string) => Promise<void>;
  onSubmitClaudeAuthCode: (code: string, profileId: string) => Promise<void>;
  onCancelNativeLogin: (providerId: "claude-code" | "codex", profileId: string) => Promise<void>;
  onAuthorizeNativeApiKey: (
    providerId: NativeProviderId,
    input: { apiKey: string; model: string; profileId: string },
  ) => Promise<void>;
  onOpenExternalUrl: (url: string) => void;
}

export function NativeCliAccountAuthDeck({
  providerId,
  activeNativeProviderState,
  activeNativeSlot,
  activeNativeDescriptor,
  nativeLoading,
  nativeError,
  nativeLoginByProvider,
  addingAccountFor,
  newAccountLabel,
  claudeCodeInput,
  showApiKeyFallbackFor,
  apiKeyDraft,
  busy,
  t,
  onSetAddingAccountFor,
  onSetNewAccountLabel,
  onSetClaudeCodeInput,
  onSetShowApiKeyFallbackFor,
  onSetApiKeyDraft,
  onRefreshNativeProviders,
  onSelectNativeProfile,
  onCreateNativeProfile,
  onDeleteNativeProfile,
  onStartNativeLogin,
  onSubmitClaudeAuthCode,
  onCancelNativeLogin,
  onAuthorizeNativeApiKey,
  onOpenExternalUrl,
}: NativeCliAccountAuthDeckProps) {
  const [copiedDeviceCode, setCopiedDeviceCode] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const isAdding = addingAccountFor === providerId;
  const profiles = activeNativeProviderState.profiles;
  const isMulti = profiles.length >= 2;
  const readyCount = profiles.filter(
    slot => slot.authorized && slot.status === "ready",
  ).length;

  const rawLoginFlow = providerId === "claude-code" || providerId === "codex"
    ? nativeLoginByProvider[providerId]
    : undefined;
  const loginFlow =
    rawLoginFlow && (rawLoginFlow.profileId || "default") === activeNativeSlot.id
      ? rawLoginFlow
      : undefined;
  const isPendingLogin = loginFlow?.state === "pending" || activeNativeSlot.status === "authorization_pending";
  const needsAuth =
    !activeNativeSlot.authorized
    || activeNativeSlot.status === "needs_authorization"
    || isPendingLogin;
  const slotKey = `${providerId}:${activeNativeSlot.id}`;
  const showKeyBox = showApiKeyFallbackFor === slotKey || providerId === "gemini-cli";

  const submitNewNativeSlot = () => {
    const trimmed = newAccountLabel.trim();
    if (!trimmed || busy) return;
    void onCreateNativeProfile(providerId, trimmed)
      .then(() => {
        onSetAddingAccountFor(null);
        onSetNewAccountLabel("");
      })
      .catch(() => undefined);
  };

  return (
    <div className={`bm-account-strip-wrap ${isMulti ? "is-multi" : "is-single"}`}>
      <div className="bm-account-deck-header">
        <div className="bm-account-deck-meta">
          <span className="bm-account-deck-title">{t("隔离账号槽", "Isolated Slots")}</span>
          {isMulti && (
            <span className="bm-account-count-badge" data-testid="bm-account-count-badge">
              {t(`${readyCount}/${profiles.length} 已授权`, `${readyCount}/${profiles.length} ready`)}
            </span>
          )}
        </div>
        <div className="bm-account-deck-actions">
          <button
            type="button"
            className="bm-thinking-icon-btn"
            disabled={busy || nativeLoading}
            aria-label={t("刷新 CLI 账号与状态", "Refresh CLI accounts")}
            title={t("刷新状态", "Refresh")}
            onClick={onRefreshNativeProviders}
          >
            <RefreshCw size={11.5} className={nativeLoading ? "is-spinning" : ""} />
          </button>
          <button
            type="button"
            data-testid="bm-add-account-btn"
            aria-expanded={isAdding}
            disabled={busy}
            className={`bm-account-add-btn ${isAdding ? "is-open" : ""}`}
            onClick={() => {
              onSetAddingAccountFor(isAdding ? null : providerId);
              onSetNewAccountLabel("");
            }}
          >
            <Plus size={11} aria-hidden="true" />
            <span>{t("新账号", "Add")}</span>
          </button>
        </div>
      </div>

      <div
        className={`bm-account-strip ${isMulti ? "is-multi" : "is-single"}`}
        role="group"
        aria-label={t("CLI 多账号槽位切换", "CLI account slots")}
      >
        {profiles.map(slot => {
          const isActive = slot.id === activeNativeSlot.id;
          const isLimited = slot.status === "rate_limited";
          const slotHasPendingLogin =
            slot.status === "authorization_pending"
            || (rawLoginFlow?.state === "pending" && (rawLoginFlow.profileId || "default") === slot.id);
          const dotClass = isLimited
            ? "is-limited"
            : slot.authorized && slot.status === "ready"
              ? "is-ready"
              : slotHasPendingLogin
                ? "is-pending"
                : "";
          const modeTag = slotHasPendingLogin
            ? t("授权中", "Pending")
            : !slot.authorized || slot.status === "needs_authorization"
              ? t("待登录", "Auth")
              : slot.authorizationMode === "api-key"
                ? "Key"
                : isMulti
                  ? "OAuth"
                  : "";
          const slotTooltip = [
            slot.label,
            isLimited
              ? t("429 限流中", "429 rate limited")
              : slotHasPendingLogin
                ? t("正在等待授权完成", "Authorization pending")
                : slot.authorized
                  ? (slot.authorizationMode === "api-key" ? "API Key" : t("已授权就绪", "Authorized"))
                  : t("待登录授权", "Sign-in needed"),
          ].filter(Boolean).join(" · ");

          return (
            <span
              key={slot.id}
              className={`bm-account-slot-group ${isActive ? "is-active" : ""} ${isLimited ? "is-rate-limited" : ""} ${!slot.authorized || slot.status === "needs_authorization" ? "is-needs-reauth" : ""}`}
            >
              <button
                type="button"
                data-account-slot={slot.id}
                aria-pressed={isActive}
                disabled={busy}
                title={slotTooltip}
                className="bm-account-slot-pill"
                onClick={() => {
                  onSetClaudeCodeInput("");
                  onSetApiKeyDraft("");
                  void onSelectNativeProfile(providerId, slot.id);
                }}
              >
                <span className={`bm-account-dot ${dotClass}`} aria-hidden="true" />
                <span className="bm-account-slot-name">{slot.label}</span>
                {isLimited ? (
                  <span className="bm-account-429-badge" data-testid={`account-429-badge-${slot.id}`}>
                    {t("429 限流", "429")}
                  </span>
                ) : modeTag ? (
                  <span className={`bm-account-tier-chip ${slot.authorized ? "is-default" : "is-muted"}`}>
                    {modeTag}
                  </span>
                ) : null}
                {isActive && (isMulti || (slot.authorized && slot.status === "ready")) && (
                  <Check size={11} strokeWidth={2.5} className="bm-account-active-check" aria-hidden="true" />
                )}
              </button>
              {!slot.isDefault && slot.id !== "default" && (
                <button
                  type="button"
                  data-delete-account={slot.id}
                  disabled={busy}
                  aria-label={t(`删除账号 ${slot.label}`, `Delete account ${slot.label}`)}
                  title={t(`移除槽位：${slot.label}`, `Remove slot: ${slot.label}`)}
                  className="bm-account-slot-delete"
                  onClick={() => void onDeleteNativeProfile(providerId, slot.id)}
                >
                  ×
                </button>
              )}
            </span>
          );
        })}
      </div>

      {isAdding && (
        <div className="bm-account-inline-box" data-testid="bm-new-account-form">
          <input
            type="text"
            value={newAccountLabel}
            onChange={event => onSetNewAccountLabel(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitNewNativeSlot();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onSetAddingAccountFor(null);
                onSetNewAccountLabel("");
              }
            }}
            placeholder={t("备注名，如：个人副号 / 工作号", "Label, e.g. Personal / Work")}
            aria-label={t("新 CLI 账号备注名", "New CLI account label")}
            className="bm-account-inline-input"
          />
          <div className="bm-account-inline-actions">
            <button
              type="button"
              className="bm-account-ghost-btn"
              onClick={() => { onSetAddingAccountFor(null); onSetNewAccountLabel(""); }}
            >
              {t("取消", "Cancel")}
            </button>
            <button
              type="button"
              data-testid="bm-submit-new-account-btn"
              disabled={busy || !newAccountLabel.trim()}
              className="bm-account-primary-btn"
              onClick={submitNewNativeSlot}
            >
              <Plus size={11} aria-hidden="true" />
              <span>{t("创建独立槽位", "Create Slot")}</span>
            </button>
          </div>
        </div>
      )}

      {needsAuth && (
        <div className="bm-account-inline-box" data-testid={`native-auth-card-${providerId}`}>
          {isMulti && (
            <div className="bm-auth-slot-caption">
              <span>{t("正在配置槽位：", "Configuring slot:")}</span>
              <strong>{activeNativeSlot.label}</strong>
            </div>
          )}
          {providerId === "claude-code" && (
            <>
              <div className="bm-account-inline-row">
                <button
                  type="button"
                  data-testid="claude-start-login-btn"
                  disabled={busy}
                  className="bm-account-primary-btn"
                  onClick={() => void onStartNativeLogin("claude-code", activeNativeSlot.id)}
                >
                  <LogIn size={11} aria-hidden="true" />
                  <span>{t("浏览器登录 Claude 会员", "Browser Login (Claude Plan)")}</span>
                </button>
                {loginFlow?.verificationUrl && (
                  <button
                    type="button"
                    className="bm-account-ghost-btn"
                    onClick={() => onOpenExternalUrl(loginFlow.verificationUrl!)}
                  >
                    <ExternalLink size={11} aria-hidden="true" />
                    <span>{t("重开授权页", "Reopen URL")}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="bm-account-ghost-btn"
                  onClick={() => {
                    onSetApiKeyDraft("");
                    onSetShowApiKeyFallbackFor(cur => (cur === slotKey ? null : slotKey));
                  }}
                >
                  <KeyRound size={11} aria-hidden="true" />
                  <span>{t("API Key", "API Key")}</span>
                </button>
              </div>

              {(loginFlow?.acceptsCode || loginFlow?.state === "pending") && (
                <div className="bm-account-inline-row">
                  <input
                    type="text"
                    data-testid="claude-auth-code-input"
                    value={claudeCodeInput}
                    onChange={event => onSetClaudeCodeInput(event.target.value)}
                    placeholder={t("粘贴浏览器返回的 Claude 授权码…", "Paste Claude authorization code…")}
                    aria-label={t("Claude 授权码", "Claude authorization code")}
                    className="bm-account-inline-input"
                  />
                  <button
                    type="button"
                    data-testid="claude-submit-code-btn"
                    disabled={busy || !claudeCodeInput.trim()}
                    className="bm-account-primary-btn"
                    onClick={() => {
                      const code = claudeCodeInput.trim();
                      if (!code) return;
                      void onSubmitClaudeAuthCode(code, activeNativeSlot.id)
                        .then(() => onSetClaudeCodeInput(""))
                        .catch(() => undefined);
                    }}
                  >
                    <span>{t("提交授权码", "Submit Code")}</span>
                  </button>
                </div>
              )}
            </>
          )}

          {providerId === "codex" && (
            <>
              <div className="bm-account-inline-row">
                <button
                  type="button"
                  data-testid="codex-start-login-btn"
                  disabled={busy}
                  className="bm-account-primary-btn"
                  onClick={() => void onStartNativeLogin("codex", activeNativeSlot.id)}
                >
                  <LogIn size={11} aria-hidden="true" />
                  <span>{t("设备码登录 ChatGPT 会员", "Device Code Login (ChatGPT Plan)")}</span>
                </button>
                <button
                  type="button"
                  className="bm-account-ghost-btn"
                  onClick={() => {
                    onSetApiKeyDraft("");
                    onSetShowApiKeyFallbackFor(cur => (cur === slotKey ? null : slotKey));
                  }}
                >
                  <KeyRound size={11} aria-hidden="true" />
                  <span>{t("API Key", "API Key")}</span>
                </button>
              </div>

              {loginFlow?.state === "pending" && (
                <div className="bm-account-inline-row">
                  {loginFlow.userCode && (
                    <span className="bm-device-code-chip" data-testid="codex-device-code">
                      {loginFlow.userCode}
                    </span>
                  )}
                  {loginFlow.userCode && (
                    <button
                      type="button"
                      data-testid="codex-copy-code-btn"
                      className="bm-account-ghost-btn"
                      onClick={() => {
                        const write = navigator.clipboard?.writeText(loginFlow.userCode!);
                        if (!write) return;
                        void write
                          .then(() => {
                            setCopiedDeviceCode(true);
                            if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
                            copyTimerRef.current = window.setTimeout(() => {
                              copyTimerRef.current = null;
                              setCopiedDeviceCode(false);
                            }, 1800);
                          })
                          .catch(() => undefined);
                      }}
                    >
                      <Copy size={11} aria-hidden="true" />
                      <span>{copiedDeviceCode ? t("已复制", "Copied") : t("复制设备码", "Copy code")}</span>
                    </button>
                  )}
                  {loginFlow.verificationUrl && (
                    <button
                      type="button"
                      data-testid="codex-open-verify-btn"
                      className="bm-account-primary-btn"
                      onClick={() => onOpenExternalUrl(loginFlow.verificationUrl!)}
                    >
                      <ExternalLink size={11} aria-hidden="true" />
                      <span>{t("打开验证页", "Open verification")}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="bm-account-ghost-btn"
                    onClick={() => void onCancelNativeLogin("codex", activeNativeSlot.id)}
                  >
                    {t("取消", "Cancel")}
                  </button>
                </div>
              )}
            </>
          )}

          {showKeyBox && (
            <div className="bm-account-inline-row">
              <input
                key={slotKey}
                type="password"
                data-testid={`native-apikey-input-${providerId}`}
                value={apiKeyDraft}
                onChange={event => onSetApiKeyDraft(event.target.value)}
                placeholder={
                  providerId === "gemini-cli"
                    ? t("输入独立槽位 GEMINI_API_KEY…", "Enter slot GEMINI_API_KEY…")
                    : t("输入此槽位专属 API Key…", "Enter isolated slot API Key…")
                }
                aria-label={t("槽位专属 API Key", "Slot API key")}
                className="bm-account-inline-input"
              />
              <button
                type="button"
                data-testid={`native-apikey-save-${providerId}`}
                disabled={busy || !apiKeyDraft.trim()}
                className="bm-account-primary-btn"
                onClick={() => {
                  const key = apiKeyDraft.trim();
                  if (!key) return;
                  const model = activeNativeDescriptor?.id || "default";
                  void onAuthorizeNativeApiKey(providerId, {
                    apiKey: key,
                    model,
                    profileId: activeNativeSlot.id,
                  })
                    .then(() => {
                      onSetApiKeyDraft("");
                      onSetShowApiKeyFallbackFor(() => null);
                    })
                    .catch(() => undefined);
                }}
              >
                <span>{t("授权此槽位", "Authorize Slot")}</span>
              </button>
            </div>
          )}

          {nativeError && (
            <p className="bm-account-hint is-error" role="alert">{nativeError}</p>
          )}
        </div>
      )}
    </div>
  );
}
