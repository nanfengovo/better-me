/** @jsxRuntime automatic */
import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, LogIn, Send, X } from "lucide-react";
import type { AntigravityLoginResult } from "@better-me/agent-contracts";
import { defaultAntigravityAcpClient, notifyAntigravityStateChanged, type AntigravityAcpClient } from "../../services/acp-client";
import { useUiPreferences } from "../../lib/ui-preferences";
import { safeHref } from "../../lib/safe-href";
import { AntigravityArchMark } from "./ProviderBrandMarks";

export interface AntigravityQuickLoginBarProps {
  acpClient?: AntigravityAcpClient;
  profileId?: string;
  canRetrySend?: boolean;
  onAuthenticated?: () => void;
  onRetrySend?: () => void;
}

export function AntigravityQuickLoginBar({
  acpClient = defaultAntigravityAcpClient,
  profileId,
  canRetrySend = true,
  onAuthenticated,
  onRetrySend,
}: AntigravityQuickLoginBarProps) {
  const { t } = useUiPreferences();
  const aliveRef = useRef(true);
  const onAuthRef = useRef(onAuthenticated);
  onAuthRef.current = onAuthenticated;

  const [loginState, setLoginState] = useState<AntigravityLoginResult | null>(null);
  const [starting, setStarting] = useState(false);
  const [errorText, setErrorText] = useState("");
  const actionControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      actionControllerRef.current?.abort();
    };
  }, []);

  const isPending = loginState?.status === "pending";
  const isCompleted = Boolean(loginState?.authenticated);

  useEffect(() => {
    if (!isPending || !acpClient.loginStatus) return;
    const controller = new AbortController();
    let inFlight = false;
    const targetId = loginState?.profileId || profileId || undefined;
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void acpClient
        .loginStatus!(controller.signal, targetId)
        .then((next) => {
          if (controller.signal.aborted || !aliveRef.current) return;
          setLoginState(next);
          if (next.authenticated) {
            setErrorText("");
            notifyAntigravityStateChanged();
            onAuthRef.current?.();
          } else if (next.status !== "pending") {
            setErrorText(next.message || t("Antigravity Google 登录未完成，请重试。", "Antigravity Google sign-in did not finish. Please retry."));
          }
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    }, 1200);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [acpClient, isPending, loginState?.profileId, profileId, t]);

  async function handleStartLogin() {
    if (starting || isPending) return;
    actionControllerRef.current?.abort();
    const controller = new AbortController();
    actionControllerRef.current = controller;
    setStarting(true);
    setErrorText("");
    try {
      const options = profileId && profileId !== "default" ? { profileId } : undefined;
      const res = await acpClient.login("oauth-personal", controller.signal, options);
      if (controller.signal.aborted || !aliveRef.current) return;
      setLoginState(res);
      if (res.authenticated) {
        notifyAntigravityStateChanged();
        onAuthRef.current?.();
      } else if (res.status !== "pending") {
        setErrorText(res.message || t("Antigravity Google 登录未完成，请重试。", "Antigravity Google sign-in did not finish. Please retry."));
      }
    } catch (error) {
      if (controller.signal.aborted || !aliveRef.current) return;
      setErrorText(error instanceof Error ? error.message : t("无法发起 Google 登录，请稍后重试。", "Could not start Google sign-in. Retry shortly."));
    } finally {
      if (aliveRef.current) setStarting(false);
    }
  }

  async function handleCancelLogin() {
    if (!acpClient.cancelLogin) return;
    try {
      const res = await acpClient.cancelLogin();
      if (!aliveRef.current) return;
      setLoginState(res);
    } catch {
      if (aliveRef.current) setLoginState(null);
    }
  }

  const verifiedHref = safeHref(loginState?.verificationUrl);

  return (
    <div className="bm-quota-switch-bar" data-testid="antigravity-quick-login-bar">
      <div className="bm-quota-switch-head">
        <span>
          {isCompleted
            ? t(
                `✓ Antigravity Google 授权已完成${loginState?.tier?.name ? `（${loginState.tier.name}）` : ""}，可直接发送草稿。`,
                `✓ Antigravity Google sign-in complete${loginState?.tier?.name ? ` (${loginState.tier.name})` : ""}. Ready to send your draft.`,
              )
            : isPending
              ? t(
                  "已在浏览器打开 Google 登录页，完成授权后将自动验证并接入…",
                  "Google sign-in opened in your browser. Waiting to auto-verify and connect…",
                )
              : t(
                  "点击下方按钮自动拉起本机 Antigravity CLI 浏览器 OAuth 授权（完成后自动验证并接入，草稿保留）",
                  "Launch local Antigravity CLI browser OAuth in 1 click (auto-verifies when finished; draft preserved)",
                )}
        </span>
      </div>
      <div className="bm-quota-switch-pills">
        {isCompleted ? (
          <>
            <span className="bm-quota-switch-pill is-selected">
              <AntigravityArchMark size={12} />
              <Check size={11} strokeWidth={2.4} aria-hidden="true" />
              <span className="bm-quota-switch-pill-text">
                {loginState?.tier?.name
                  ? t(`已接入 · ${loginState.tier.name}`, `Connected · ${loginState.tier.name}`)
                  : t("Antigravity 已授权就绪", "Antigravity Ready")}
              </span>
            </span>
            {onRetrySend && (
              <button
                type="button"
                data-testid="antigravity-quick-retry-btn"
                className="bm-quota-switch-pill is-selected"
                disabled={canRetrySend === false}
                onClick={() => onRetrySend()}
              >
                <Send size={11} aria-hidden="true" />
                <span className="bm-quota-switch-pill-text">{t("立即发送草稿", "Send draft now")}</span>
              </button>
            )}
          </>
        ) : isPending ? (
          <>
            {verifiedHref && (
              <a
                href={verifiedHref}
                target="_blank"
                rel="noopener noreferrer"
                className="bm-quota-switch-pill"
              >
                <ExternalLink size={11} aria-hidden="true" />
                <span className="bm-quota-switch-pill-text">{t("重新打开授权页", "Reopen auth page")}</span>
              </a>
            )}
            {acpClient.cancelLogin && (
              <button
                type="button"
                data-testid="antigravity-quick-cancel-btn"
                className="bm-quota-manage-btn"
                onClick={() => void handleCancelLogin()}
              >
                <X size={11} aria-hidden="true" />
                <span>{t("取消", "Cancel")}</span>
              </button>
            )}
          </>
        ) : (
          <button
            type="button"
            data-testid="antigravity-quick-login-btn"
            className="bm-quota-switch-pill is-selected"
            disabled={starting}
            onClick={() => void handleStartLogin()}
          >
            <AntigravityArchMark size={12} />
            <LogIn size={11} aria-hidden="true" />
            <span className="bm-quota-switch-pill-text">
              {starting
                ? t("正在拉起 Google 登录…", "Starting Google sign-in…")
                : t("使用 Google 账号登录", "Sign in with Google")}
            </span>
          </button>
        )}
      </div>
      {errorText && <p className="mt-1 text-[11px] opacity-90">{errorText}</p>}
    </div>
  );
}
