import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, KeyRound, LogIn, Plus, RefreshCw } from "lucide-react";
import type {
  NativeAccountProfile,
  NativeCliModelDescriptor,
  NativeProviderId,
  NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import type { NativeLoginStatus, NativeApiKeyAuthorizationInput } from "../../services/native-accounts-client";
import {listModelProfiles,type ModelProfile} from "../../services/model-profiles-client";

function SavedNativeSlotBinding({providerId,profileId,busy,t,onAuthorize,onSaved,replacing=false}:{providerId:NativeProviderId;profileId:string;busy:boolean;t:(zh:string,en:string)=>string;onAuthorize:NativeCliAccountAuthDeckProps["onAuthorizeNativeApiKey"];onSaved:()=>void;replacing?:boolean}){
  const [profiles,setProfiles]=useState<ModelProfile[]>([]),[selected,setSelected]=useState(""),[consent,setConsent]=useState(false);
  useEffect(()=>{const controller=new AbortController();void listModelProfiles(controller.signal).then(result=>{if(!controller.signal.aborted&&result.available)setProfiles(result.profiles.filter(p=>p.revision&&p.hasKey&&p.nativeTargets?.some(target=>target.id===providerId)));}).catch(()=>undefined);return()=>controller.abort();},[providerId]);
  const profile=profiles.find(p=>p.id===selected),target=profile?.nativeTargets?.find(item=>item.id===providerId);
  if(!profiles.length)return replacing ? <p className="bm-account-hint" role="status">{t("未发现可复用的兼容连接，请确认已保存模型配置。", "No compatible saved connection found. Check your saved model configuration.")}</p> : null;
  return <div className="bm-account-saved-binding">
    <label>{t("复用已保存连接", "Reuse saved connection")}<select aria-label={t("复用已保存连接", "Reuse saved connection")} value={selected} disabled={busy} onChange={e=>{setSelected(e.target.value);setConsent(false);}}>
      <option value="">{t("选择已有连接", "Choose existing connection")}</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.model} · {p.baseUrl}</option>)}
    </select></label>
    {profile?.revision&&target&&<><p className="bm-account-hint">{target.endpoint} · {t("仅引用加密凭据", "Encrypted credential reference only")}</p><label className="bm-account-saved-consent"><input type="checkbox" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)}/>{replacing ? t("同意切换此槽位的模型连接；原模型配置仍保留，调用可能计费。", "Replace this slot’s model connection; the original saved configuration remains. Calls may incur charges.") : t("同意此槽位使用该凭据，调用可能计费。", "Allow this slot to use the credential; calls may incur charges.")}</label><button type="button" className="bm-account-primary-btn" disabled={busy||!consent} onClick={()=>{void onAuthorize(providerId,{profileId,modelProfileId:profile.id,expectedRevision:profile.revision!}).then(onSaved).catch(()=>undefined);}}>{replacing ? t("确认切换模型连接", "Confirm model connection switch") : t("授权已保存连接", "Authorize saved connection")}</button></>}
  </div>;
}

export interface NativeCliAccountAuthDeckProps {
  providerId: NativeProviderId;
  activeNativeProviderState: NativeProviderProfilesState;
  activeNativeSlot: NativeAccountProfile;
  selectionMissing?: boolean;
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
    input: NativeApiKeyAuthorizationInput,
  ) => Promise<void>;
  onOpenExternalUrl: (url: string) => void;
}

export function NativeCliAccountAuthDeck({
  providerId,
  activeNativeProviderState,
  activeNativeSlot,
  selectionMissing = false,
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
  const showKeyBox = showApiKeyFallbackFor === slotKey || providerId === "gemini-cli" || providerId === "opencode";
  const manualDestination = providerId === "opencode" || providerId === "claude-code";
  const defaultManualEndpoint = providerId === "claude-code" ? "https://api.anthropic.com" : "";
  const [manualModel, setManualModel] = useState("");
  const [manualEndpoint, setManualEndpoint] = useState(defaultManualEndpoint);
  useEffect(() => { setManualModel(""); setManualEndpoint(defaultManualEndpoint); onSetApiKeyDraft(""); }, [slotKey, defaultManualEndpoint, onSetApiKeyDraft]);
  const manualModelValid = /^[A-Za-z0-9_.:/-]{1,120}$/.test(manualModel.trim());
  let manualEndpointValid = false;
  try {
    const endpoint = manualEndpoint.trim();
    const url = new URL(endpoint);
    // Match the native adapter's HTTPS endpoint boundary; do not infer a host
    // from model names or send the key to a hidden default provider.
    manualEndpointValid = endpoint.length <= 500 && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && (!url.port || url.port === "443");
  } catch { /* Explicit valid API destination required for manually configured slots. */ }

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
          <span className="bm-account-deck-title">{providerId === "opencode" ? t("OpenCode 隔离账号槽", "OpenCode isolated slots") : t("隔离账号槽", "Isolated Slots")}</span>
          {isMulti && (
            <span className="bm-account-count-badge" data-testid="bm-account-count-badge">
              {t(`${readyCount}/${profiles.length} 已验证`, `${readyCount}/${profiles.length} verified`)}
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
          const isActive = !selectionMissing && slot.id === activeNativeSlot.id;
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
          const modeTag = slot.status === "unavailable"
            ? t("不可用", "Unavailable")
            : slotHasPendingLogin
            ? t("授权中", "Pending")
            : !slot.authorized || slot.status === "needs_authorization"
              ? t("待登录", "Auth")
              : slot.status === "needs_verification"
                ? t("待验证", "Verify")
              : slot.authorizationMode === "api-key"
                ? "Key"
                : isMulti
                  ? "OAuth"
                  : "";
          const slotTooltip = [
            slot.label, slot.model,
            slot.status === "unavailable"
              ? t("运行环境不可用", "Runtime unavailable")
              : isLimited
              ? t("429 限流中", "429 rate limited")
              : slotHasPendingLogin
                ? t("正在等待授权完成", "Authorization pending")
                : slot.status === "needs_verification"
                  ? t("凭据已保存，首次调用待验证", "Credential saved; first call unverified")
                : slot.authorized
                  ? (slot.authorizationMode === "api-key" ? "API Key" : t("已验证可用", "Verified and available"))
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

      {selectionMissing && <p className="bm-account-hint is-error" role="alert">{t("原槽位已不可用，请明确选择另一个槽位。", "The previous slot is unavailable. Explicitly choose another.")}</p>}
      {!selectionMissing && activeNativeSlot.authorizationMode === "api-key" && activeNativeSlot.model && (
        <p className="bm-account-hint">{t("当前槽位绑定模型", "Bound slot model")}: {activeNativeSlot.model}</p>
      )}
      {!selectionMissing && !needsAuth && activeNativeSlot.authorizationMode === "api-key" && (
        <div className="bm-account-inline-box">
          <button type="button" className="bm-account-ghost-btn" aria-expanded={showApiKeyFallbackFor === slotKey} disabled={busy}
            onClick={() => onSetShowApiKeyFallbackFor(cur => cur === slotKey ? null : slotKey)}>
            <KeyRound size={11} aria-hidden="true" />
            {t("切换已保存模型连接", "Switch saved model connection")}
          </button>
          {showApiKeyFallbackFor === slotKey && <SavedNativeSlotBinding key={slotKey} replacing providerId={providerId} profileId={activeNativeSlot.id} busy={busy} t={t} onAuthorize={onAuthorizeNativeApiKey} onSaved={()=>{onSetApiKeyDraft("");onSetShowApiKeyFallbackFor(()=>null);}}/>}
        </div>
      )}
      {!selectionMissing && !needsAuth && nativeError && <p className="bm-account-hint is-error" role="alert">{nativeError}</p>}
      {!selectionMissing && needsAuth && (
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

          {showKeyBox && <SavedNativeSlotBinding key={slotKey} providerId={providerId} profileId={activeNativeSlot.id} busy={busy} t={t} onAuthorize={onAuthorizeNativeApiKey} onSaved={()=>{onSetApiKeyDraft("");onSetShowApiKeyFallbackFor(()=>null);}}/>}
          {showKeyBox && manualDestination && (
            <>
              {providerId === "claude-code" && <p className="bm-account-hint">{t("手动连接仅用于当前隔离槽位。第三方地址须支持 Anthropic Messages 协议；请填写 API 基础地址和服务商模型 ID，授权此槽位后的实际调用可能计费。", "Manual connection applies to this isolated slot only. A third-party endpoint must support Anthropic Messages; enter its API base URL and provider model ID. Calls after authorization may incur charges.")}</p>}
              <div className="bm-account-inline-row">
                <input className="bm-account-inline-input" aria-label={providerId === "claude-code" ? t("Claude Code 模型 ID", "Claude Code model ID") : t("OpenCode 模型 ID", "OpenCode model ID")}
                  disabled={busy} placeholder={providerId === "claude-code" ? t("服务商指定的模型 ID", "Provider model ID") : t("模型 ID，例如 deepseek-chat", "Model ID, e.g. deepseek-chat")} value={manualModel}
                  onChange={event => setManualModel(event.target.value)} />
                <input className="bm-account-inline-input" aria-label={providerId === "claude-code" ? t("Claude Code API 地址", "Claude Code API endpoint") : t("OpenCode API 地址", "OpenCode API endpoint")}
                  disabled={busy} type="url" placeholder={providerId === "claude-code" ? "https://api.anthropic.com" : "https://api.openai.com/v1"} value={manualEndpoint}
                  onChange={event => setManualEndpoint(event.target.value)} />
              </div>
              {manualEndpoint.trim() && !manualEndpointValid && <p className="bm-account-hint is-error" role="status">{t("请输入 HTTPS 基础地址，不含用户名、密码、查询参数、片段或非 443 端口。", "Enter an HTTPS base URL without credentials, query, fragment, or non-443 port.")}</p>}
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
                disabled={busy || !apiKeyDraft.trim() || (manualDestination && (!manualModelValid || !manualEndpointValid))}
                className="bm-account-primary-btn"
                onClick={() => {
                  const key = apiKeyDraft.trim();
                  if (busy || !key || manualDestination && (!manualModelValid || !manualEndpointValid)) return;
                  const model = manualDestination ? manualModel.trim() : activeNativeDescriptor?.id || "default";
                  void onAuthorizeNativeApiKey(providerId, {
                    apiKey: key,
                    model,
                    profileId: activeNativeSlot.id,
                    ...(manualDestination ? { endpoint: manualEndpoint.trim() } : {}),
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
