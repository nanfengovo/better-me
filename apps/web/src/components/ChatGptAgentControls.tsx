import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertCircle, AlertTriangle, Check, ChevronDown, Copy, Cpu, Info, Plus, RefreshCw, ShieldCheck, Square, Trash2, UserRound, WifiOff } from "lucide-react";
import type { ChatGptModel, ChatGptProfile, ChatGptState } from "@better-me/agent-contracts";
import {
  ChatGPTConnectionCard,
  ChatGPTRecoveryDialog,
  ChatGPTRecoveryNotice,
  ChatGPTUsageIndicator,
  isSiwcUiAvailable,
  type ChatGPTConnectionStatus,
  type ChatGPTRecoveryKind,
} from "./composer/siwc-ui-adapter";
import {
  defaultChatGptClient,
  ChatGptClientError,
  isChatGptSignInUrl,
  notifyChatGptStateChanged,
  onChatGptStateChanged,
  openChatGptExternalUrl,
  type ChatGptChoice,
  type ChatGptClient,
  type ChatGptSignInOptions,
} from "../services/chatgpt-client";
import { useUiPreferences } from "../lib/ui-preferences";
import { useConfirmOrFallback } from "./ConfirmationDialog";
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

const isConnectionIssue = (message: string) => /无法连接|网络|代理|offline|connect|network|fetch|超时|timeout/i.test(message);

function AgentNoticeBanner({ tone, title, message, requestId, children }: {
  tone: "error" | "warning" | "info";
  title: string;
  message: string;
  requestId?: string;
  children?: ReactNode;
}) {
  const { t } = useUiPreferences();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  const Icon = tone === "warning" ? AlertTriangle : tone === "info" ? Info
    : isConnectionIssue(message) ? WifiOff : AlertCircle;
  const inputPreserved = /输入已保留|input (?:has been |was |is )?preserved/i.test(message);
  const noPaidFallback = /未切换付费 API|never falls back|no paid API fallback|did not switch to (?:a )?paid API/i.test(message);
  const copyLabel = copied ? t("已复制", "Copied") : t("复制请求编号", "Copy request ID");

  async function copyRequestId() {
    if (!requestId) return;
    try {
      await navigator.clipboard.writeText(requestId);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div role={tone === "info" ? "status" : "alert"} className={`chatgpt-agent-notice is-${tone}`}>
      <span className="chatgpt-agent-notice__icon"><Icon size={16} aria-hidden="true" /></span>
      <div className="chatgpt-agent-notice__content">
        <strong className="chatgpt-agent-notice__title">{title}</strong>
        <p className="chatgpt-agent-notice__body">{message}</p>
        {(inputPreserved || noPaidFallback || requestId) && (
          <div className="chatgpt-agent-notice__meta">
            {inputPreserved && <span><ShieldCheck size={13} aria-hidden="true" />{t("输入已保留", "Input preserved")}</span>}
            {noPaidFallback && <span><ShieldCheck size={13} aria-hidden="true" />{t("未切换付费 API", "No paid API fallback")}</span>}
            {requestId && (
              <span>
                <code>{t("请求编号：", "Request ID: ")}{requestId}</code>
                <button type="button" className="chatgpt-agent-notice__btn" aria-label={copyLabel} title={copyLabel} onClick={() => void copyRequestId()}>
                  {copied ? <><Check size={13} aria-hidden="true" />{copyLabel}</> : <Copy size={13} aria-hidden="true" />}
                </button>
              </span>
            )}
          </div>
        )}
        {children && <div className="chatgpt-agent-notice__actions">{children}</div>}
      </div>
    </div>
  );
}

export function ChatGptAgentControls({
  value,
  onChange,
  onReady,
  disabled = false,
  active = true,
  client = defaultChatGptClient,
  context = "default",
}: {
  value: ChatGptChoice;
  onChange: (value: ChatGptChoice) => void;
  onReady: (ready: boolean) => void;
  disabled?: boolean;
  active?: boolean;
  client?: ChatGptClient;
  context?: "default" | "setup" | "settings";
}) {
  const { t, locale } = useUiPreferences();
  const inSettings = context === "settings";
  const uid = useId();
  const confirm = useConfirmOrFallback();
  const sectionRef = useRef<HTMLElement>(null);
  const [ancestorHidden, setAncestorHidden] = useState(false);
  const [state, setState] = useState<ChatGptState>();
  const [models, setModels] = useState<ChatGptModel[]>([]);
  const [operation, setOperation] = useState("");
  const [error, setError] = useState("");
  const [modelFailure, setModelFailure] = useState<Error>();
  const modelError = modelFailure?.message ?? "";
  const catalogIssue = modelFailure instanceof ChatGptClientError ? modelFailure.issue : undefined;
  const [removalResult, setRemovalResult] = useState<"revoked" | "unconfirmed" | "no-local-session">();
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelLookupStopped, setModelLookupStopped] = useState(false);
  const modelLookup = useRef<AbortController | null>(null);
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
      if (callbacks.current.value.profileId !== next.attempt.profileId) {
        callbacks.current.onChange({ profileId: next.attempt.profileId, model: "" });
      }
      setRefreshModels(count => count + 1);
      ownedAttempt.current = undefined;
      setAuthorizationUrl("");
      const key = "betterme.chatgpt-plan-welcome.v1";
      try { if (!localStorage.getItem(key)) setWelcome(true); } catch { setWelcome(true); }
      notifyChatGptStateChanged();
    } else if (callbacks.current.value.profileId && !next.attempt?.issue
      && !next.profiles.some(item => item.id === callbacks.current.value.profileId)) {
      callbacks.current.onChange({ profileId: "", model: "" });
    }
  }, [client]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // Detect hidden ancestor containers (e.g. portaled settings slots inside inactive DesktopSettings tabs)
  // so hidden instances stay completely quiescent and abort in-flight probes immediately.
  useEffect(() => {
    const node = sectionRef.current;
    if (!node) return;
    const checkHidden = () => {
      setAncestorHidden(Boolean(node.closest("[hidden]")));
    };
    checkHidden();
    if (typeof MutationObserver !== "function") return;
    const observers: MutationObserver[] = [];
    let cursor: HTMLElement | null = node.parentElement;
    while (cursor && cursor !== document.body) {
      const obs = new MutationObserver(checkHidden);
      obs.observe(cursor, { attributes: true, attributeFilter: ["hidden"] });
      observers.push(obs);
      cursor = cursor.parentElement;
    }
    return () => {
      observers.forEach((obs) => obs.disconnect());
    };
  }, []);

  const effectiveActive = active && !ancestorHidden;

  useEffect(() => {
    if (!effectiveActive) return;
    const controller = new AbortController();
    void refresh(controller.signal).catch(err => {
      if (!controller.signal.aborted && alive.current) {
        setError(err instanceof Error ? err.message : t("无法读取授权状态。", "Could not load authorization status."));
      }
    });
    const update = () => {
      void refresh(controller.signal).catch(() => {
        if (!controller.signal.aborted && alive.current) {
          setError(t("ChatGPT 状态暂未确认，请刷新；不会更换提供方。", "ChatGPT status could not be confirmed; refresh to retry."));
        }
      });
    };
    const unsubscribe = onChatGptStateChanged(update);
    return () => { controller.abort(); unsubscribe(); };
  }, [effectiveActive, refresh, t]);

  useEffect(() => {
    if (effectiveActive && state !== undefined) callbacks.current.onReady(ready);
  }, [effectiveActive, ready, state, value.profileId, value.model]);

  const profileId = profile?.id;
  const profileState = profile?.state;
  const profilePending = Boolean(profile?.pending);
  const profileSharingAllowed = profile?.sharing !== false;
  const profileNeedsReRegistration = Boolean(profile?.requiresNewRegistration);
  const connectionTransitioning =
    waiting ||
    ["sign-in", "sign-out", "remove", "select-profile", "cancel"].includes(operation);
  const canLoadModels = Boolean(
    effectiveActive &&
      state !== undefined &&
      profileId &&
      profileState === "connected" &&
      !profilePending &&
      profileSharingAllowed &&
      !profileNeedsReRegistration &&
      !connectionTransitioning,
  );

  useEffect(() => {
    const controller = new AbortController();
    setModels([]);
    setModelFailure(undefined);
    setModelLookupStopped(false);
    if (!canLoadModels || !profileId) {
      setLoadingModels(false);
      return () => controller.abort();
    }
    modelLookup.current = controller;
    setLoadingModels(true);
    void client.models(profileId, controller.signal)
      .then(next => {
        if (controller.signal.aborted || !alive.current) return;
        setModels(next);
        if (profile?.issue?.kind === "auth") void refresh(controller.signal).catch(() => undefined);
      })
      .catch(err => {
        if (controller.signal.aborted || !alive.current) return;
        if (
          err instanceof ChatGptClientError &&
          (err.issue?.status === 409 ||
            ["connection_busy", "authorization_changed", "connection_changed", "registration_upgrade_required"].includes(
              err.issue?.code ?? "",
            ))
        ) {
          setModels([]);
          setModelFailure(undefined);
          void refresh(controller.signal).catch(() => undefined);
          return;
        }
        setModelFailure(err instanceof Error ? err : new Error(t("模型目录暂不可读。", "Model catalog unavailable.")));
      })
      .finally(() => {
        if (!controller.signal.aborted && alive.current) setLoadingModels(false);
      });
    return () => {
      if (modelLookup.current === controller) modelLookup.current = null;
      controller.abort();
    };
    // The current issue only decides whether to reread Host status after this lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canLoadModels, client, profileId, refresh, refreshModels, t]);

  useEffect(() => {
    if (!waiting || !effectiveActive) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void refresh(controller.signal).catch(() => {
        if (!controller.signal.aborted && alive.current) {
          setError(t("授权结果暂未确认，请保留此页并刷新状态。", "Authorization result pending; keep this tab open and refresh."));
        }
      });
    }, 1500);
    return () => { clearInterval(timer); controller.abort(); };
  }, [waiting, effectiveActive, refresh, t]);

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
    setRemovalResult(undefined);
    const isElectron = Boolean(typeof window !== "undefined" && window.desktopApi?.openExternal);
    const popup = !isElectron ? window.open("about:blank", "_blank") : null;
    setPopupBlocked(!isElectron && !popup);
    setCopiedAuthUrl(false);
    void perform("sign-in", async () => {
      try {
        const result = await client.signIn(options);
        const url = new URL(result.authorizationUrl);
        if (!isChatGptSignInUrl(url)) {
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
  const signInUnavailable = Boolean(state?.authorizationUnavailableReason);
  const cardStatus = toCardStatus(profile, waiting || operation === "sign-in");
  const sharing = profile?.state === "connected" && profile.sharing !== false;
  const legacyRegistration = profile?.requiresNewRegistration === true;
  const recovery = toRecoveryKind(profile, error);
  // The settings card already offers re-authentication and sharing. Keep
  // recovery actions for limits, offline hosts and builds without the card.
  const recoveryInCard = inSettings && isSiwcUiAvailable() &&
    (recovery === "reauth_required" || recovery === "sharing_declined");
  const showConnection = !inSettings || cardStatus === "connected" || waiting || (state && !signInUnavailable);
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
    if (!profile || busy || waiting) return;
    void perform("sign-out", async () => {
      if (inSettings) {
        const accepted = await confirm(
          t(`断开「${profile.label}」将中止该账号正在执行的任务。账号记录会保留，下次使用时需要重新登录。`,
            `Disconnecting “${profile.label}” stops its running tasks. The saved account stays on this device. Sign in again to use it.`),
          { title: t("断开 ChatGPT 连接", "Disconnect ChatGPT"), confirmLabel: t("断开连接", "Disconnect"), danger: true },
        );
        if (!accepted || !alive.current) return;
      }
      const result = await client.signOut(profile.id);
      if (!alive.current) return;
      setState(result.state);
      setModels([]);
      // An active Host account may be displayed while the Agent still uses API or local inference.
      if (callbacks.current.value.profileId === profile.id) {
        callbacks.current.onChange({ profileId: profile.id, model: "" });
      }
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

  function removeAccount(entry: ChatGptProfile) {
    void perform("remove", async () => {
      const accepted = await confirm(
        t(`从 BetterMe 删除「${entry.label}」的本机连接和授权记录？下次使用时需要重新添加。`, `Remove the saved BetterMe connection for “${entry.label}” from this device? To use it again, add the account again.`),
        { title: t("删除 ChatGPT 账号连接", "Remove ChatGPT connection"), confirmLabel: t("删除账号", "Remove account"), danger: true },
      );
      if (!accepted || !alive.current) return;
      const result = await client.removeProfile(entry.id);
      if (!alive.current) return;
      setState(result.state);
      if (entry.id === profile?.id || entry.id === callbacks.current.value.profileId) {
        setModels([]);
        setModelFailure(undefined);
        callbacks.current.onChange({ profileId: "", model: "" });
      }
      setRemovalResult(result.revocation);
      notifyChatGptStateChanged();
    });
  }

  const removeButton = (entry: ChatGptProfile) => (
    <button type="button" className="chatgpt-agent-inline-btn chatgpt-agent-remove" disabled={busy || waiting}
      aria-label={t("删除账号", "Remove account")}
      title={t(`从 BetterMe 删除 ${entry.label}`, `Remove ${entry.label} from BetterMe`)} onClick={() => removeAccount(entry)}>
      <Trash2 size={14} aria-hidden="true" />{(!inSettings || entry.pending) && t("删除账号", "Remove account")}
    </button>
  );

  const handleRetryLimit = () => {
    if (!profile) return;
    void perform("retry", async () => {
      await client.retry(profile.id);
      await refresh();
      setRefreshModels(count => count + 1);
      notifyChatGptStateChanged();
    });
  };

  const refreshNotice = () => void perform("refresh", async () => {
    await refresh();
    setRefreshModels(count => count + 1);
  });
  const retryNotice = (
    <button type="button" className="chatgpt-agent-notice__btn" disabled={busy} onClick={refreshNotice}>
      <RefreshCw size={14} aria-hidden="true" className={busy || loadingModels ? "is-spinning" : undefined} />
      {t("重试", "Retry")}
    </button>
  );
  const issueTitle = (message: string, catalog = false) => isConnectionIssue(message)
    ? t("暂时无法连接 ChatGPT 服务", "Unable to reach ChatGPT")
    : catalog ? t("模型目录加载失败", "Failed to load models")
      : t("ChatGPT 账号状态异常", "ChatGPT account issue");

  function modelPrompt() {
    if (loadingModels) return t("正在读取账号可用模型…", "Loading available models…");
    if (modelLookupStopped) return t("已停止读取 · 可手动刷新", "Lookup stopped · refresh to retry");
    if (!inSettings) return models.length
      ? t(`已加载 ${models.length} 个模型，请选择`, `${models.length} models available. Choose a model`)
      : t("请选择模型（不自动代选）", "Choose a model");
    if (modelError) return t("模型目录加载失败", "Model list unavailable");
    if (!sharing) return t("请先授权账号", "Authorize account first");
    return models.length ? t(`请选择模型（${models.length} 个可用）`, `Select model (${models.length})`)
      : t("暂无可用模型", "No models available");
  }

  return (
    <section ref={sectionRef} className={`chatgpt-agent-controls ${context === "default" ? "" : "is-setup"}`} aria-label={t("ChatGPT 账号 Agent", "ChatGPT Account Agent")}>
      {/* Official @siwc/react Connection Card */}
      {showConnection && <fieldset className="chatgpt-agent-card-wrap" data-oai-siwc-container=""
        disabled={busy || (signInUnavailable && !sharing)}>
        <ChatGPTConnectionCard
          appName="BetterMe"
          locale={locale}
          context={inSettings ? "setup" : context}
          status={cardStatus}
          sharing={sharing}
          identity={inSettings
            ? { name: profile?.name || t("ChatGPT 套餐", "ChatGPT plan") }
            : profile && { name: profile.name, email: profile.email }}
          onConnect={handleConnect}
          onDisconnect={profile && profile.state !== "signed-out" ? handleDisconnect : undefined}
          onManageUsage={sharing && !(inSettings && recovery === "usage_limit") ? handleManageUsage : undefined}
        />
      </fieldset>}
      {inSettings && !state && !error && (
        <p className="chatgpt-agent-checking" role="status">{t("正在读取账号状态…", "Checking account status…")}</p>
      )}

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

      {/* Profile selector + Model selector (shown once at least one account exists) */}
      {savedProfiles.length > 0 && (
        <div className="chatgpt-agent-fields">
          <div className="chatgpt-agent-field-item">
            <label className="chatgpt-agent-field-label" htmlFor={`${uid}-profile`}>
              <UserRound size={14} aria-hidden="true" />
              {t("ChatGPT 账号", "ChatGPT account")}
            </label>
            <div className="chatgpt-agent-field-stack">
              {savedProfiles.length >= 2 && (
                <div
                  className="chatgpt-agent-account-grid"
                  role="group"
                  aria-label={t("已连接的 ChatGPT 账号并排切换", "Connected ChatGPT accounts")}
                >
                  {savedProfiles.map(item => {
                    const isCurrent = item.id === profile?.id;
                    const isLimited = item.issue?.kind === "limit";
                    const shortName = item.name || item.email?.split("@")[0] || item.label.split("·")[0]!.trim();
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={isCurrent}
                        aria-label={t(`切换到 ${item.label}`, `Switch to ${item.label}`)}
                        disabled={busy || waiting}
                        className={`chatgpt-agent-account-pill ${isCurrent ? "is-active" : ""} ${isLimited ? "is-limited" : ""}`}
                        onClick={() => {
                          if (isCurrent) return;
                          void perform("select-profile", async () => {
                            const nextState = await client.selectProfile(item.id);
                            if (!alive.current) return;
                            setState(nextState);
                            onChange({ profileId: item.id, model: "" });
                            notifyChatGptStateChanged();
                          });
                        }}
                      >
                        <span
                          className={`chatgpt-agent-account-dot ${
                            isLimited ? "is-limited" : item.state === "connected" ? "is-ready" : "is-pending"
                          }`}
                          aria-hidden="true"
                        />
                        <span className="chatgpt-agent-account-name">{shortName}</span>
                        {isLimited ? (
                          <span className="chatgpt-agent-account-tag is-limited">{t("限额", "Limit")}</span>
                        ) : item.state !== "connected" ? (
                          <span className="chatgpt-agent-account-tag">{item.state === "plan-disabled" ? t("未共享", "Sharing off") : t("需授权", "Auth")}</span>
                        ) : null}
                        {isCurrent && <Check size={12} strokeWidth={2.4} className="chatgpt-agent-account-check" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="chatgpt-agent-field-row">
                <div className="chatgpt-agent-select-wrap">
                  <select
                    id={`${uid}-profile`}
                    title={profile?.label}
                    disabled={busy || waiting}
                    value={profile?.id ?? ""}
                    onChange={event => {
                      const nextId = event.target.value;
                      if (!nextId) return;
                      void perform("select-profile", async () => {
                        const nextState = await client.selectProfile(nextId);
                        if (!alive.current) return;
                        setState(nextState);
                        onChange({ profileId: nextId, model: "" });
                        notifyChatGptStateChanged();
                      });
                    }}
                  >
                    <option value="" disabled>{t("请选择账号", "Select an account")}</option>
                    {savedProfiles.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.label}{item.state === "plan-disabled" ? t(" · 未共享", " · sharing off") :
                          item.state !== "connected" ? t(" · 需授权", " · needs sign-in") : ""}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} className="chatgpt-agent-select-chevron" aria-hidden="true" />
                </div>
                <button
                  type="button"
                  className="chatgpt-agent-inline-btn"
                  disabled={busy || waiting || !state || signInUnavailable}
                  onClick={() => signIn({ newProfile: true })}
                  title={t("添加新的 ChatGPT 账号", "Add another ChatGPT account")}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{t("添加账号", "Add account")}</span>
                </button>
                {profile && removeButton(profile)}
              </div>
            </div>
          </div>
          <div className="chatgpt-agent-field-item">
            <label className="chatgpt-agent-field-label" htmlFor={`${uid}-model`}>
              <Cpu size={14} aria-hidden="true" />
              {t("GPT 推理模型", "GPT model")}
            </label>
            <div className="chatgpt-agent-field-row">
              <div className="chatgpt-agent-select-wrap">
                <select
                  id={`${uid}-model`}
                  title={models.find(model => model.slug === value.model)?.displayName}
                  value={loadingModels || modelLookupStopped ? "" : value.model}
                  disabled={busy || loadingModels || modelLookupStopped || !canLoadModels}
                  onChange={event => onChange({ profileId: profile?.id ?? value.profileId, model: event.target.value })}
                >
                  <option value="">{modelPrompt()}</option>
                  {models.map(model => (
                    <option key={model.slug} value={model.slug}>{model.displayName}</option>
                  ))}
                </select>
                <ChevronDown size={15} className="chatgpt-agent-select-chevron" aria-hidden="true" />
              </div>
              <button
                type="button"
                className="chatgpt-agent-inline-btn"
                disabled={busy && !(inSettings && loadingModels)}
                onClick={() => {
                  if (inSettings && loadingModels) {
                    modelLookup.current?.abort();
                    setLoadingModels(false);
                    setModelLookupStopped(true);
                  } else {
                    void perform("refresh", async () => { await refresh(); setRefreshModels(count => count + 1); });
                  }
                }}
                title={inSettings && loadingModels
                  ? t("停止等待模型目录", "Stop waiting for model catalog")
                  : t("刷新账号状态与模型目录", "Refresh connection and model catalog")}
              >
                {inSettings && loadingModels ? <Square size={13} aria-hidden="true" /> :
                  <RefreshCw size={13} aria-hidden="true" className={(!inSettings && loadingModels) || operation === "refresh" ? "is-spinning" : undefined} />}
                <span>{inSettings && loadingModels ? t("停止等待", "Stop waiting") : t("刷新", "Refresh")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {inSettings && (
        <span className="sr-only" role="status">
          {loadingModels ? t("正在读取账号可用模型", "Loading available models") :
            modelLookupStopped ? t("已停止读取，可手动刷新。", "Lookup stopped; refresh to retry.") : ""}
        </span>
      )}
      {pendingProfiles.map(entry => (
        <div className="chatgpt-agent-pending" key={entry.id}>
          <span>{entry.label} · {t("授权尚未完成", "sign-in incomplete")}</span>
          <button type="button" disabled={busy || waiting || signInUnavailable} onClick={() => signIn({ profileId: entry.id })}>
            {t("继续完成连接", "Finish connection")}
          </button>
          {removeButton(entry)}
        </div>
      ))}

      {canLoadModels && !loadingModels && !modelLookupStopped && !modelError && !models.length && (
        <AgentNoticeBanner tone="info" title={t("暂无可用模型", "No models available")} message={t("该账号当前没有可展示的模型，请核对资格或刷新目录。", "This account returned no models available for display.")}>
          {retryNotice}
        </AgentNoticeBanner>
      )}
      {value.model && !loadingModels && !modelLookupStopped && !modelError && profile?.state === "connected" && !models.some(item => item.slug === value.model) && (
        <AgentNoticeBanner tone="warning" title={t("所选模型暂不可用", "Selected model unavailable")} message={t("原先选择的模型尚未在本次目录中确认，不能发送；请刷新并重新选择。", "The previously selected model is not in the current catalog. Refresh and choose another model.")}>
          {retryNotice}
        </AgentNoticeBanner>
      )}
      {state?.authorizationUnavailableReason && <AgentNoticeBanner tone={inSettings ? "info" : "error"} title={t("当前暂不可发起授权", "Sign-in unavailable")} message={state.authorizationUnavailableReason} />}
      {legacyRegistration && (
        <AgentNoticeBanner tone="warning" title={t("需要更新账号连接", "Connection update needed")} message={t("此连接使用旧版回调地址，请点击「添加账号」创建新版连接；原记录已保留。", "This connection uses an older callback URL. Add an account to create an updated connection.")}>
          <button type="button" className="chatgpt-agent-notice__btn"
            disabled={busy || waiting || !state || signInUnavailable}
            onClick={() => signIn({ newProfile: true })}>
            <Plus size={14} aria-hidden="true" />{t("添加新版账号", "Add updated account")}
          </button>
        </AgentNoticeBanner>
      )}

      {/* Official @siwc/react Recovery Notice */}
      {recovery && !recoveryInCard && (!legacyRegistration || recovery === "usage_limit") && (
        <ChatGPTRecoveryNotice
          kind={recovery}
          locale={locale}
          appName="BetterMe"
          limitWindow="unknown"
          busy={busy || waiting || (signInUnavailable && (recovery === "reauth_required" || recovery === "sharing_declined"))}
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

      {removalResult === "unconfirmed" && (
        <AgentNoticeBanner tone="warning" title={t("请核对远端授权", "Review remote access")}
          message={t("本机连接已删除。OpenAI 尚未确认撤销，可前往 ChatGPT 设置查看 BetterMe 的访问权限。", "Connection removed from this device. OpenAI did not confirm revocation. Review BetterMe’s access in ChatGPT Settings.")}>
          <button type="button" className="chatgpt-agent-notice__btn" onClick={handleManageUsage}>{t("管理用量", "Manage usage")}</button>
        </AgentNoticeBanner>
      )}
      {removalResult && removalResult !== "unconfirmed" && <p role="status" className="chatgpt-agent-usage-note">
        {removalResult === "revoked"
          ? t("连接已删除，OpenAI 已确认撤销该会话。", "Connection removed. OpenAI confirmed session revocation.")
          : t("本机账号记录已删除。", "Saved account removed from this device.")}
      </p>}
      {state?.attempt?.issue && !recovery && (
        <AgentNoticeBanner tone="error" title={issueTitle(state.attempt.issue.message)} message={state.attempt.issue.message} requestId={state.attempt.issue.requestId}>
          <code>{state.attempt.issue.code}</code>
          {retryNotice}
        </AgentNoticeBanner>
      )}
      {profile?.issue && profile.issue.kind !== "limit" && !recovery && !modelError && (
        <AgentNoticeBanner key={profile.issue.requestId} tone="error" title={issueTitle(profile.issue.message)}
          message={profile.issue.message} requestId={profile.issue.requestId}>
          {retryNotice}
        </AgentNoticeBanner>
      )}
      {(error || modelError) && recovery !== "connection_error" && (
        <AgentNoticeBanner tone="error" title={issueTitle(error || modelError, !error)} message={error || modelError} requestId={!error ? catalogIssue?.requestId : undefined}>
          {!error && catalogIssue && <code>{[catalogIssue.status && `HTTP ${catalogIssue.status}`, catalogIssue.code].filter(Boolean).join(" · ")}</code>}
          {retryNotice}
        </AgentNoticeBanner>
      )}

      {/* Official @siwc/react Usage Indicator */}
      {sharing && (
        <div className="chatgpt-agent-official-usage">
          {!inSettings && <ChatGPTUsageIndicator
            locale={locale}
            source="plan"
            limitReached={recovery === "usage_limit"}
            limitWindow="unknown"
            onManageUsage={handleManageUsage}
          />}
          <small className="chatgpt-agent-usage-note">
            {inSettings && <ShieldCheck size={14} aria-hidden="true" />}
            <span>
              {t(
                "仅用于你授权的 BetterMe 任务。不会导入 ChatGPT 网页聊天，也不会自动切换到付费 API。",
                "Only tasks you authorize use this account. BetterMe never imports your ChatGPT chats or switches to a paid API automatically.",
              )}
              {profile?.lastCompletedAt ? t(" 该账号已有一次完整请求成功。", " A completed request has succeeded on this connection.") : ""}
            </span>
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
