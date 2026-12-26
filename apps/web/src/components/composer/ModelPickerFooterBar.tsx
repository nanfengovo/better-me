import { useEffect, useRef, useState } from "react";
import { ExternalLink, ChevronUp, LogIn, Settings2, Shield, X } from "lucide-react";
import { safeHref } from "../../lib/safe-href";
import {
  ANTIGRAVITY_PERMISSION_MODES,
  type AntigravityAcpState,
  type AntigravityLoginResult,
  type AntigravityPermissionMode,
  type AntigravityProfile,
  type NativeAccountProfile,
  type NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import {
  permissionMeta,
  type ChatGptDirectFooterSummary,
  type ChatGptSubMode,
  type PickerProviderTab,
} from "./modelPickerTypesAndHelpers";

export interface ModelPickerFooterBarProps {
  activeTab: PickerProviderTab;
  chatGptSubMode: ChatGptSubMode;
  chatGptFooterSummary?: ChatGptDirectFooterSummary;
  llmConfig: LlmConfig;
  activeNativeProvider: "claude-code" | "codex" | "gemini-cli" | null;
  activeNativeProviderState?: NativeProviderProfilesState;
  activeNativeSlot?: NativeAccountProfile;
  antigravityProfiles: readonly AntigravityProfile[];
  activeAcpProfile: AntigravityProfile;
  acpState?: AntigravityAcpState;
  acpLoginHint: string;
  acpLoginPending?: boolean;
  acpLoginUrl?: string;
  onCancelAntigravityLogin?: () => Promise<void>;
  isAntigravityOrFavTab: boolean;
  permissionMode: AntigravityPermissionMode;
  isZh: boolean;
  busy: boolean;
  t: (zh: string, en: string) => string;
  onLoginAntigravity: (profileId?: string) => Promise<AntigravityLoginResult | void>;
  onChangePermissionMode: (mode: AntigravityPermissionMode) => void;
  onOpenSettings: () => void;
}

export function ModelPickerFooterBar({
  activeTab,
  chatGptSubMode,
  chatGptFooterSummary,
  llmConfig,
  activeNativeProvider,
  activeNativeProviderState,
  activeNativeSlot,
  antigravityProfiles,
  activeAcpProfile,
  acpState,
  acpLoginHint,
  acpLoginPending,
  acpLoginUrl,
  onCancelAntigravityLogin,
  isAntigravityOrFavTab,
  permissionMode,
  isZh,
  busy,
  t,
  onLoginAntigravity,
  onChangePermissionMode,
  onOpenSettings,
}: ModelPickerFooterBarProps) {
  const [permMenuOpen, setPermMenuOpen] = useState(false);
  const permWrapRef = useRef<HTMLDivElement>(null);
  const permDisplay = permissionMeta(permissionMode, isZh);

  useEffect(() => {
    if (!permMenuOpen) return;
    const onDocPointerDown = (event: PointerEvent) => {
      if (permWrapRef.current && !permWrapRef.current.contains(event.target as Node)) {
        setPermMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDocPointerDown);
    return () => document.removeEventListener("pointerdown", onDocPointerDown);
  }, [permMenuOpen]);

  return (
    <div className="bm-picker-footer">
      <div className="bm-picker-footer-status">
        {activeTab === "chatgpt" && chatGptSubMode === "direct" && chatGptFooterSummary ? (
          <div className="bm-picker-plan-stack">
            <div className="bm-picker-plan-line">
              <span
                className={`bm-picker-status-dot ${
                  chatGptFooterSummary.tone === "online"
                    ? "is-online"
                    : chatGptFooterSummary.tone === "amber"
                      ? "is-limited"
                      : ""
                }`}
                aria-hidden="true"
              />
              <strong className="bm-picker-tier-title">{chatGptFooterSummary.title}</strong>
            </div>
            <small className="bm-picker-plan-sub">{chatGptFooterSummary.sub}</small>
          </div>
        ) : activeTab === "api" ? (
          <div className="bm-picker-plan-stack">
            <div className="bm-picker-plan-line">
              <span className={`bm-picker-status-dot ${llmConfig.model ? "is-online" : ""}`} aria-hidden="true" />
              <strong className="bm-picker-tier-title">
                {llmConfig.model || t("自定义 API / Ollama", "Custom API / Ollama")}
              </strong>
            </div>
            <small className="bm-picker-plan-sub">
              {`${llmConfig.provider} · ${t("独立端点直连 · 零跨通道混用", "Direct configured endpoint")}`}
            </small>
          </div>
        ) : activeNativeProvider && activeNativeSlot ? (
          <div className="bm-picker-plan-stack">
            <div className="bm-picker-plan-line">
              <span
                className={`bm-picker-status-dot ${
                  activeNativeSlot.status === "rate_limited"
                    ? "is-limited"
                    : activeNativeSlot.authorized && activeNativeSlot.status === "ready"
                      ? "is-online"
                      : ""
                }`}
                aria-hidden="true"
              />
              <strong className="bm-picker-tier-title">
                {`${activeNativeSlot.label} · ${
                  activeNativeSlot.status === "unavailable"
                    ? t("运行环境不可用", "Runtime unavailable")
                    : activeNativeSlot.status === "rate_limited"
                      ? t("429 限流中", "Rate limited")
                      : activeNativeSlot.status === "authorization_pending"
                        ? t("等待授权完成", "Authorization pending")
                        : !activeNativeSlot.authorized || activeNativeSlot.status === "needs_authorization"
                          ? t("待登录授权", "Sign-in needed")
                          : activeNativeSlot.status === "needs_verification"
                            ? t("已授权 · 待运行验证", "Authorized · awaiting verification")
                            : t("已验证可用", "Verified and available")
                }`}
              </strong>
            </div>
            <small className="bm-picker-plan-sub">
              {activeNativeProviderState && activeNativeProviderState.profiles.length >= 2
                ? `${t("当前槽位", "Active slot")} (${Math.max(1, activeNativeProviderState.profiles.findIndex(p => p.id === activeNativeSlot.id) + 1)}/${activeNativeProviderState.profiles.length}) · ${
                    activeNativeProviderState.unavailableReason
                    || t("受控隔离目录 · 零读取宿主机默认密钥", "Isolated profile directory · zero ambient key access")
                  }`
                : (activeNativeProviderState?.unavailableReason
                  || t("受控隔离目录 · 零读取宿主机默认密钥", "Isolated profile directory · zero ambient key access"))}
            </small>
          </div>
        ) : activeAcpProfile.authenticated ? (
          <div className="bm-picker-plan-stack">
            <div className="bm-picker-plan-line">
              <span
                className={`bm-picker-status-dot ${activeAcpProfile.status === "rate_limited" ? "is-limited" : "is-online"}`}
                aria-hidden="true"
              />
              <strong className="bm-picker-tier-title">
                {activeAcpProfile.tier?.name || acpState?.tier?.name || "Google AI Pro"}
              </strong>
            </div>
            <small className="bm-picker-plan-sub">
              {antigravityProfiles.length >= 2
                ? `${t("当前槽位", "Slot")}：${activeAcpProfile.label} (${Math.max(1, antigravityProfiles.findIndex(p => p.id === activeAcpProfile.id) + 1)}/${antigravityProfiles.length}) · ${acpState?.version ? `agy acp ${acpState.version}` : "Antigravity ACP"}`
                : `${activeAcpProfile.label} · ${acpState?.version ? `agy acp ${acpState.version}` : "Antigravity ACP"}`}
            </small>
          </div>
        ) : acpState && acpState.installed && !activeAcpProfile.authenticated ? (
          <div className="bm-picker-auth-actions">
            <button
              type="button"
              disabled={busy || acpLoginPending}
              className="bm-picker-login-btn"
              onClick={() => void onLoginAntigravity(activeAcpProfile.id === "default" ? undefined : activeAcpProfile.id)}
            >
              <LogIn size={12} />
              <span>{acpLoginPending ? t("等待 Google 登录…", "Waiting for Google…") : t("Google 账号登录", "Sign in with Google")}</span>
            </button>
            {acpLoginPending && safeHref(acpLoginUrl) && (
              <a
                href={safeHref(acpLoginUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="bm-picker-login-btn"
              >
                <ExternalLink size={11} aria-hidden="true" />
                <span>{t("重新打开", "Reopen")}</span>
              </a>
            )}
            {acpLoginPending && onCancelAntigravityLogin && (
              <button
                type="button"
                disabled={busy}
                className="bm-picker-login-btn"
                onClick={() => void onCancelAntigravityLogin()}
              >
                <X size={11} aria-hidden="true" />
                <span>{t("取消", "Cancel")}</span>
              </button>
            )}
            {acpLoginHint && (
              <span className="bm-picker-login-hint" role="status" title={acpLoginHint}>
                {acpLoginHint}
              </span>
            )}
          </div>
        ) : (
          <div className="bm-picker-plan-stack">
            <div className="bm-picker-plan-line">
              <span className="bm-picker-status-dot" aria-hidden="true" />
              <strong className="bm-picker-tier-title">Antigravity ACP</strong>
            </div>
            <small className="bm-picker-plan-sub">
              {acpLoginHint || t("独立沙箱会话", "Sandboxed session")}
            </small>
          </div>
        )}
      </div>

      <div className="bm-picker-footer-controls" ref={permWrapRef}>
        {isAntigravityOrFavTab && (
          <>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={permMenuOpen}
              aria-label={t("切换 Antigravity 执行权限模式", "Change Antigravity permission mode")}
              className={`bm-picker-perm-btn ${permissionMode === "auto" ? "is-auto" : ""}`}
              onClick={() => setPermMenuOpen(cur => !cur)}
            >
              <span aria-hidden="true">{permDisplay.icon}</span>
              <span>{permDisplay.label}</span>
              <ChevronUp size={11} aria-hidden="true" />
            </button>

            {permMenuOpen && (
              <div className="bm-picker-perm-menu" role="menu" aria-label={t("Antigravity 权限模式", "Permission modes")}>
                {ANTIGRAVITY_PERMISSION_MODES.map(mode => {
                  const meta = permissionMeta(mode, isZh);
                  const checked = permissionMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      role="menuitemradio"
                      aria-checked={checked}
                      data-permission-mode={mode}
                      className={`bm-picker-perm-item ${mode === "auto" ? "is-auto" : ""}`}
                      onClick={() => {
                        onChangePermissionMode(mode);
                        setPermMenuOpen(false);
                      }}
                    >
                      <span>{`${meta.icon} ${meta.label}`}</span>
                      <Shield size={12} aria-hidden="true" style={{ opacity: checked ? 0.9 : 0.35 }} />
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}

        <button
          type="button"
          className="chatgpt-composer-icon-action"
          aria-label={t("打开完整模型与授权设置", "Open full model and connection settings")}
          title={t("模型配置", "Model settings")}
          onClick={onOpenSettings}
        >
          <Settings2 size={13} />
        </button>
      </div>
    </div>
  );
}
