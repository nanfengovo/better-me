import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import type { ChatGptModel, ChatGptProfile, ChatGptState } from "@better-me/agent-contracts";
import {
  ChatGPTConnectionCard,
  ChatGPTRecoveryDialog,
  ChatGPTRecoveryNotice,
  ChatGPTUsageIndicator,
  type ChatGPTConnectionStatus,
  type ChatGPTRecoveryKind,
} from "@siwc/react";
import {
  defaultChatGptClient,
  notifyChatGptStateChanged,
  openChatGptExternalUrl,
  type ChatGptChoice,
  type ChatGptClient,
  type ChatGptSignInOptions,
} from "../services/chatgpt-client";
import { useUiPreferences } from "../lib/ui-preferences";
import "./siwc-theme.css";
import "./chatgpt-agent-controls.css";

function toCardStatus(profile: ChatGptProfile | undefined, waiting: boolean): ChatGPTConnectionStatus {
  if (waiting) return "connecting";
  if (!profile) return "disconnected";
  if (profile.state === "connected" || profile.state === "plan-disabled") return "connected";
  if (profile.state === "reauth-required") return "reauth_required";
  return "disconnected";
}

function toRecoveryKind(profile: ChatGptProfile | undefined, networkError: string): ChatGPTRecoveryKind | undefined {
  if (profile?.state === "reauth-required") return "reauth_required";
  if (profile?.state === "plan-disabled") return "sharing_declined";
  if (profile?.issue?.kind === "limit") return "usage_limit";
  if (networkError && !profile) return "connection_error";
  return undefined;
}

export function ChatGptAgentControls({
  value,
  onChange,
  onReady,
  disabled = false,
  client = defaultChatGptClient,
  context = "default",
}: {
  value: ChatGptChoice;
  onChange: (value: ChatGptChoice) => void;
  onReady: (ready: boolean) => void;
  disabled?: boolean;
  client?: ChatGptClient;
  context?: "default" | "setup";
}) {
  const { t, locale } = useUiPreferences();
  const uid = useId();
  const [state, setState] = useState<ChatGptState>();
  const [models, setModels] = useState<ChatGptModel[]>([]);
  const [operation, setOperation] = useState("");
  const [error, setError] = useState("");
  const [modelError, setModelError] = useState("");
  const [loadingModels, setLoadingModels] = useState(false);
  const [refreshModels, setRefreshModels] = useState(0);
  const [authorizationUrl, setAuthorizationUrl] = useState("");
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [copiedAuthUrl, setCopiedAuthUrl] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [dismissedLimitKey, setDismissedLimitKey] = useState<string>("");

  const alive = useRef(true);
  const lock = useRef(false);
  const ownedAttempt = useRef<string | undefined>(undefined);
  const callbacks = useRef({ onChange, onReady, value });
  callbacks.current = { onChange, onReady, value };

  const profile = state?.profiles.find(item => item.id === value.profileId)
    ?? (!value.profileId && state?.activeProfileId ? state.profiles.find(item => item.id === state.activeProfileId) : undefined);
  const savedProfiles = state?.profiles.filter(item => !item.pending) ?? [];
  const pendingProfiles = state?.profiles.filter(item => item.pending) ?? [];
  const waiting = Boolean(state?.attempt && ["waiting", "exchanging"].includes(state.attempt.phase));
  const blocked = Boolean(profile?.issue && ["auth", "limit", "eligibility", "permission"].includes(profile.issue.kind));
  const ready = profile?.state === "connected"
    && profile.id === value.profileId
    && !blocked
    && !loadingModels
    && !modelError
    && !error
    && !waiting
    && !operation
    && models.some(item => item.slug === value.model);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const next = await client.state(signal);
    if (signal?.aborted || !alive.current) return;
    setState(next);
    setError("");
    if (next.attempt && next.attempt.id === ownedAttempt.current && next.attempt.phase === "completed") {
      callbacks.current.onChange({ profileId: next.attempt.profileId, model: "" });
      ownedAttempt.current = undefined;
      setAuthorizationUrl("");
      const key = "betterme.chatgpt-plan-welcome.v1";
      try { if (!localStorage.getItem(key)) setWelcome(true); } catch { setWelcome(true); }
      notifyChatGptStateChanged();
    }
  }, [client]);

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    void refresh(controller.signal).catch(err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t("无法读取授权状态。", "Could not load authorization status."));
    });
    const update = () => {
      void refresh(controller.signal).catch(() => {
        if (!controller.signal.aborted) setError(t("ChatGPT 状态暂未确认，请刷新；不会更换提供方。", "ChatGPT status could not be confirmed; refresh to retry."));
      });
    };
    window.addEventListener("betterme:chatgpt-state", update);
    return () => { alive.current = false; controller.abort(); window.removeEventListener("betterme:chatgpt-state", update); };
  }, [refresh, t]);

  useEffect(() => { callbacks.current.onReady(ready); }, [ready]);

  const profileId = profile?.id;
  const profileState = profile?.state;
  useEffect(() => {
    const controller = new AbortController();
    setModels([]);
    setModelError("");
    if (!profileId || profileState !== "connected") {
      setLoadingModels(false);
      return () => controller.abort();
    }
    setLoadingModels(true);
    void client.models(profileId, controller.signal)
      .then(next => { if (!controller.signal.aborted) setModels(next); })
      .catch(err => { if (!controller.signal.aborted) setModelError(err instanceof Error ? err.message : t("模型目录暂不可读。", "Model catalog unavailable.")); })
      .finally(() => { if (!controller.signal.aborted) setLoadingModels(false); });
    return () => controller.abort();
  }, [client, profileId, profileState, refreshModels, t]);

  useEffect(() => {
    if (!waiting) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void refresh(controller.signal).catch(() => {
        if (!controller.signal.aborted) setError(t("授权结果暂未确认，请保留此页并刷新状态。", "Authorization result pending; keep this tab open and refresh."));
      });
    }, 1500);
    return () => { clearInterval(timer); controller.abort(); };
  }, [waiting, refresh, t]);

  async function perform(name: string, action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setOperation(name);
    setError("");
    try { await action(); }
    catch (err) { if (alive.current) setError(err instanceof Error ? err.message : t("操作尚未完成，请刷新状态。", "Action did not complete. Please refresh.")); }
    finally { lock.current = false; if (alive.current) setOperation(""); }
  }

  function signIn(options?: ChatGptSignInOptions) {
    if (disabled || lock.current || state?.authorizationUnavailableReason) return;
    const isElectron = Boolean(typeof window !== "undefined" && window.desktopApi?.openExternal);
    const popup = !isElectron ? window.open("about:blank", "_blank") : null;
    setPopupBlocked(!isElectron && !popup);
    setCopiedAuthUrl(false);
    void perform("sign-in", async () => {
      try {
        const result = await client.signIn(options);
        const url = new URL(result.authorizationUrl);
        if (url.origin !== "https://auth.openai.com") {
          throw new Error(t("授权地址未通过官方来源校验，未打开。", "Authorization URL failed official origin verification."));
        }
        ownedAttempt.current = result.attemptId;
        if (alive.current) setAuthorizationUrl(url.href);
        if (isElectron) {
          await openChatGptExternalUrl(url.href);
        } else if (popup && !popup.closed) {
          popup.location.href = url.href;
          try { popup.opener = null; } catch { /* cross-origin already detached */ }
        } else {
          const opened = window.open(url.href, "_blank", "noopener,noreferrer");
          if (alive.current) setPopupBlocked(!opened);
        }
        await refresh();
        notifyChatGptStateChanged();
      } catch (err) {
        popup?.close();
        throw err;
      }
    });
  }

  const busy = disabled || Boolean(operation);
  const cardStatus = toCardStatus(profile, waiting || operation === "sign-in");
  const sharing = profile?.state === "connected" && profile.sharing !== false;
  const legacyRegistration = profile?.requiresNewRegistration === true;
  const recovery = toRecoveryKind(profile, error);
  const usageUrl = state?.usageUrl ?? "https://chatgpt.com/settings/usage";
  const limitKey = recovery === "usage_limit" && profile
    ? `${profile.id}:${profile.issue?.requestId ?? profile.issue?.code ?? "limit"}`
    : "";

  const handleConnect = () => {
    if (legacyRegistration) {
      signIn({ newProfile: true });
    } else if (profile?.state === "plan-disabled") {
      signIn({ profileId: profile.id, reconsent: true });
    } else if (profile?.state === "reauth-required" || profile?.state === "signed-out") {
      signIn({ profileId: profile.id });
    } else {
      signIn();
    }
  };

  const handleDisconnect = () => {
    if (!profile) return;
    void perform("sign-out", async () => {
      const result = await client.signOut(profile.id);
      if (!alive.current) return;
      setState(result.state);
      setModels([]);
      onChange({ profileId: profile.id, model: "" });
      notifyChatGptStateChanged();
      if (!result.remoteRevoked) {
        setError(t(
          "本机已退出，但未确认远端撤销。请在 ChatGPT 设置中断开 BetterMe；没有继续使用旧凭据。",
          "Local credentials removed, but remote revocation could not be confirmed. Disconnect BetterMe in ChatGPT Settings.",
        ));
      }
    });
  };

  const handleManageUsage = () => {
    void openChatGptExternalUrl(usageUrl);
  };

  const handleRetryLimit = () => {
    if (!profile) return;
    void perform("retry", async () => {
      await client.retry(profile.id);
      await refresh();
      setRefreshModels(count => count + 1);
      notifyChatGptStateChanged();
    });
  };

  return (
    <section className={`chatgpt-agent-controls ${context === "setup" ? "is-setup" : ""}`} aria-label={t("ChatGPT 账号 Agent", "ChatGPT Account Agent")}>
      {/* Official @siwc/react Connection Card */}
      <div className="chatgpt-agent-card-wrap" data-oai-siwc-container="">
        <ChatGPTConnectionCard
          appName="BetterMe"
          locale={locale}
          context={context}
          status={cardStatus}
          sharing={sharing}
          identity={profile && (profile.name || profile.email) ? { ...(profile.name ? { name: profile.name } : {}), ...(profile.email ? { email: profile.email } : {}) } : undefined}
          onConnect={handleConnect}
          onDisconnect={profile && profile.state !== "signed-out" ? handleDisconnect : undefined}
          onManageUsage={sharing ? handleManageUsage : undefined}
        />
      </div>

      {/* Waiting browser sign-in controls */}
      {waiting && (
        <div className="chatgpt-agent-waiting-bar" role="status">
          <span>
            {state?.attempt?.phase === "exchanging"
              ? t("正在校验官方授权返回…", "Verifying official authorization callback…")
              : popupBlocked
                ? t("浏览器拦截了自动弹出窗口，请点击右侧「打开授权页」或复制链接在浏览器中完成登录。", "Pop-up was blocked. Click “Open sign-in page” or copy the link to finish in your browser.")
                : t("请在浏览器中完成 ChatGPT 登录与授权。", "Finish signing in with ChatGPT in your browser.")}
          </span>
          <div className="chatgpt-agent-actions">
            {authorizationUrl && (
              typeof window !== "undefined" && window.desktopApi?.openExternal ? (
                <button type="button" onClick={() => void openChatGptExternalUrl(authorizationUrl)}>
                  {t("打开授权页", "Open sign-in page")}
                </button>
              ) : (
                <a className="chatgpt-agent-inline-btn" href={authorizationUrl} target="_blank" rel="noopener noreferrer" onClick={() => setPopupBlocked(false)}>
                  {t("打开授权页", "Open sign-in page")}
                </a>
              )
            )}
            {authorizationUrl && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(authorizationUrl).then(() => {
                    if (alive.current) setCopiedAuthUrl(true);
                  }).catch(() => undefined);
                }}
              >
                {copiedAuthUrl ? t("已复制链接", "Link copied") : t("复制授权链接", "Copy link")}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void perform("cancel", async () => {
                if (state?.attempt?.id) await client.cancelSignIn(state.attempt.id);
                setAuthorizationUrl("");
                setPopupBlocked(false);
                setCopiedAuthUrl(false);
                await refresh();
                notifyChatGptStateChanged();
              })}
            >
              {t("取消本次授权", "Cancel sign-in")}
            </button>
          </div>
        </div>
      )}

      {/* Pending incomplete registrations */}
      {pendingProfiles.map(entry => (
        <div className="chatgpt-agent-pending" key={entry.id}>
          <span>{entry.label} · {t("授权尚未完成", "sign-in incomplete")}</span>
          <button type="button" disabled={busy || waiting} onClick={() => signIn({ profileId: entry.id })}>
            {t("继续完成连接", "Finish connection")}
          </button>
        </div>
      ))}

      {/* Profile selector + Model selector (shown once at least one account exists) */}
      {savedProfiles.length > 0 && (
        <div className="chatgpt-agent-fields">
          <label htmlFor={`${uid}-profile`}>{t("ChatGPT 账号", "ChatGPT account")}</label>
          <div className="chatgpt-agent-field-row">
            <select
              id={`${uid}-profile`}
              disabled={busy || waiting}
              value={value.profileId}
              onChange={event => {
                const nextId = event.target.value;
                setModels([]);
                onChange({ profileId: nextId, model: "" });
                if (nextId) {
                  void client.selectProfile(nextId).then(nextState => {
                    if (alive.current) setState(nextState);
                    notifyChatGptStateChanged();
                  }).catch(() => undefined);
                }
              }}
            >
              <option value="">{t("请选择账号", "Select an account")}</option>
              {savedProfiles.map(item => (
                <option key={item.id} value={item.id}>
                  {item.label}{item.state !== "connected" ? t(" · 需授权", " · needs sign-in") : ""}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="chatgpt-agent-inline-btn"
              disabled={busy || waiting || !state || Boolean(state.authorizationUnavailableReason)}
              onClick={() => signIn({ newProfile: true })}
              title={t("添加新的 ChatGPT 账号", "Add another ChatGPT account")}
            >
              <Plus size={14} />
              <span>{t("添加账号", "Add account")}</span>
            </button>
          </div>

          <label htmlFor={`${uid}-model`}>{t("本次使用的 GPT 模型", "GPT model")}</label>
          <div className="chatgpt-agent-field-row">
            <select
              id={`${uid}-model`}
              value={value.model}
              disabled={busy || loadingModels || profile?.state !== "connected"}
              onChange={event => onChange({ profileId: profile?.id ?? value.profileId, model: event.target.value })}
            >
              <option value="">
                {loadingModels
                  ? t("正在读取账号可用模型…", "Loading available models…")
                  : t("请选择模型（不自动代选）", "Choose a model")}
              </option>
              {models.map(model => (
                <option key={model.slug} value={model.slug}>{model.displayName}</option>
              ))}
            </select>
            <button
              type="button"
              className="chatgpt-agent-inline-btn"
              disabled={busy}
              onClick={() => void perform("refresh", async () => { await refresh(); setRefreshModels(count => count + 1); })}
              title={t("刷新账号状态与模型目录", "Refresh connection and model catalog")}
            >
              <RefreshCw size={13} className={loadingModels ? "is-spinning" : ""} />
              <span>{t("刷新", "Refresh")}</span>
            </button>
          </div>
        </div>
      )}

      {profile?.state === "connected" && !loadingModels && !modelError && !models.length && (
        <p role="status">{t("该账号当前没有可展示的模型，请核对资格或刷新目录。", "This account returned no models available for display.")}</p>
      )}
      {value.model && !loadingModels && profile?.state === "connected" && !models.some(item => item.slug === value.model) && (
        <p role="alert">{t("原先选择的模型尚未在本次目录中确认，不能发送；请刷新并重新选择。", "The previously selected model is not in the current catalog. Refresh and choose another model.")}</p>
      )}
      {state?.authorizationUnavailableReason && <p role="alert">{state.authorizationUnavailableReason}</p>}
      {legacyRegistration && (
        <div role="alert" className="chatgpt-agent-legacy-alert">
          <span>{t("此连接使用旧版回调地址，请点击「添加账号」创建新版连接；原记录已保留。", "This connection uses an older callback URL. Add an account to create an updated connection.")}</span>
        </div>
      )}

      {/* Official @siwc/react Recovery Notice */}
      {recovery && (!legacyRegistration || recovery === "usage_limit") && (
        <ChatGPTRecoveryNotice
          kind={recovery}
          locale={locale}
          appName="BetterMe"
          limitWindow="unknown"
          busy={busy || waiting}
          onPrimaryAction={
            recovery === "usage_limit"
              ? handleManageUsage
              : recovery === "connection_error"
                ? () => void perform("refresh", async () => { await refresh(); setRefreshModels(count => count + 1); })
                : handleConnect
          }
          onSecondaryAction={recovery === "usage_limit" ? handleRetryLimit : undefined}
          secondaryActionLabel={recovery === "usage_limit" ? t("我已检查用量，允许下次手动重试", "I checked usage — allow retry") : undefined}
        />
      )}

      {/* Non-recovery structured errors */}
      {state?.attempt?.issue && !recovery && <p role="alert">{state.attempt.issue.message}</p>}
      {profile?.issue && profile.issue.kind !== "limit" && !recovery && (
        <div role="alert">
          <p>{profile.issue.message}</p>
          {profile.issue.requestId && <small>{t("请求编号：", "Request ID: ")}{profile.issue.requestId}</small>}
        </div>
      )}
      {(error || modelError) && recovery !== "connection_error" && <p role="alert">{error || modelError}</p>}

      {/* Official @siwc/react Usage Indicator */}
      {sharing && (
        <div className="chatgpt-agent-official-usage">
          <ChatGPTUsageIndicator
            locale={locale}
            source="plan"
            limitReached={recovery === "usage_limit"}
            limitWindow="unknown"
            onManageUsage={handleManageUsage}
          />
          <small className="chatgpt-agent-usage-note">
            {t(
              "仅用于本轮授权的 BetterMe 任务；不会导入 ChatGPT 网页聊天，也不会自动切换付费 API。剩余额度请在 ChatGPT 用量页查看。",
              "Used only for explicitly authorized BetterMe tasks. ChatGPT web history is never imported and BetterMe never falls back to a paid API key.",
            )}
            {profile?.lastCompletedAt ? t(" 该账号已有一次完整请求成功。", " A completed request has succeeded on this connection.") : ""}
          </small>
        </div>
      )}

      {/* First-time welcome notice */}
      {welcome && (
        <div role="dialog" aria-label={t("ChatGPT 套餐使用已启用", "ChatGPT plan enabled")} className="chatgpt-agent-welcome">
          <strong>{t("你正在使用 ChatGPT 套餐", "You’re using your ChatGPT plan")}</strong>
          <p>{t("符合条件的请求使用你的套餐或可用额度，可在 ChatGPT 设置中管理；只有你明确发送时才处理当前材料。", "Eligible requests use your ChatGPT plan or available credits. Materials are only sent when you explicitly submit a turn.")}</p>
          <button
            type="button"
            onClick={() => {
              setWelcome(false);
              try { localStorage.setItem("betterme.chatgpt-plan-welcome.v1", "seen"); } catch { /* ignore */ }
            }}
          >
            {t("知道了", "Got it")}
          </button>
        </div>
      )}

      {/* Official @siwc/react Usage Limit Dialog */}
      {limitKey && (
        <ChatGPTRecoveryDialog
          open={dismissedLimitKey !== limitKey}
          kind="usage_limit"
          locale={locale}
          appName="BetterMe"
          limitWindow="unknown"
          primaryActionLabel={t("管理用量", "Manage usage")}
          onPrimaryAction={() => { handleManageUsage(); setDismissedLimitKey(limitKey); }}
          secondaryActionLabel={t("我已检查，允许手动重试", "I checked usage — allow retry")}
          onSecondaryAction={() => { handleRetryLimit(); setDismissedLimitKey(limitKey); }}
          onDismiss={() => setDismissedLimitKey(limitKey)}
        />
      )}
    </section>
  );
}
