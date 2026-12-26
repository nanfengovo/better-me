import { useEffect, useRef, useState } from "react";
import type { AntigravityAcpState, AntigravityLoginResult, UnderstandingCapability } from "@better-me/agent-contracts";
import {
  defaultAntigravityAcpClient,
  notifyAntigravityStateChanged,
  type AntigravityAcpClient,
} from "../services/acp-client";
import { invalidateProbeCache } from "../services/probe-cache";
import type { NativeApiAuthorization, NativeLoginState, UnderstandingClient } from "../services/understanding-client";
import type {ModelProfile} from "../services/model-profiles-client";
import { describeNativeLoginFailure, nativeToolStatus } from "../lib/native-tool-status";
import { safeHref } from "../lib/safe-href";
import { useUiPreferences } from "../lib/ui-preferences";
import { AgentBrandIcon } from "./AgentBrandIcon";
import "./native-tool-connections.css";

function resolveBadgeTone(item: UnderstandingCapability): "ready" | "pending" | "muted" {
  if (item.code === "ready" || (item.available && item.supported && item.authorized)) return "ready";
  if (item.available && ["needs_authorization", "needs_verification", "authorization_pending", "protocol_check_pending"].includes(item.code ?? "")) return "pending";
  return "muted";
}

export function NativeToolConnections({ items, client, acpClient = defaultAntigravityAcpClient, onChange }: {
  items: UnderstandingCapability[]; client: UnderstandingClient; acpClient?: AntigravityAcpClient; onChange: () => void;
}) {
  const { t } = useUiPreferences();
  const [form, setForm] = useState<string>(), [key, setKey] = useState(""), [model, setModel] = useState(""), [endpoint, setEndpoint] = useState("");
  const [slotLabel, setSlotLabel] = useState("");
  const [savedProfiles,setSavedProfiles]=useState<ModelProfile[]>([]),[savedProfileId,setSavedProfileId]=useState("");
  const [savedStatus,setSavedStatus]=useState<"loading"|"ready"|"unavailable">("unavailable");
  const compatibleSaved=savedProfiles.filter(p=>p.revision&&p.hasKey&&p.nativeTargets?.some(target=>target.id===form));
  const selectedSaved=compatibleSaved.find(p=>p.id===savedProfileId);
  const selectedTarget=selectedSaved?.nativeTargets?.find(target=>target.id===form);
  useEffect(()=>{
    if(!form||form==="antigravity-slot"||!client.listSavedModelProfiles)return;
    const controller=new AbortController();
    void client.listSavedModelProfiles(controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      setSavedProfiles(result.available?result.profiles:[]);setSavedStatus(result.available?"ready":"unavailable");
    }).catch(()=>{if(!controller.signal.aborted){setSavedProfiles([]);setSavedStatus("unavailable");}});
    return ()=>controller.abort();
  },[form,client]);
  const [acpState, setAcpState] = useState<AntigravityAcpState>();
  const [consent, setConsent] = useState(false), [busy, setBusy] = useState(false), [notice, setNotice] = useState(""), [noticeTarget, setNoticeTarget] = useState<string>();
  const [login, setLogin] = useState<NativeLoginState>();
  const [acpLogin, setAcpLogin] = useState<AntigravityLoginResult>();
  const [authCode, setAuthCode] = useState("");
  const [copiedCode, setCopiedCode] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const lifetime = useRef(new AbortController());
  const working = useRef(false);
  const hasAvailableAntigravity = items.some(item => item.id === "antigravity" && item.available);
  const acpPending = acpLogin?.status === "pending";
  const showNotice = (message: string, targetId?: string) => {
    setNotice(message);
    setNoticeTarget(message ? targetId : undefined);
  };
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);
  useEffect(() => {
    if (!hasAvailableAntigravity) { setAcpState(undefined); return; }
    const controller = new AbortController();
    void acpClient.state(controller.signal).then(next => {
      if (!controller.signal.aborted) setAcpState(next);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [acpClient, hasAvailableAntigravity]);
  const pending = login?.state === "pending";
  const pendingCapability = items.find(
    item => item.code === "authorization_pending" && (item.id === "codex" || item.id === "claude-code"),
  );
  const hydratedPendingRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!pendingCapability) {
      hydratedPendingRef.current = undefined;
      return;
    }
    if (login || working.current || !client.getNativeLogin || hydratedPendingRef.current === pendingCapability.id) {
      return;
    }
    const runtimeTarget: "claude-code" | "codex" = pendingCapability.id === "claude-code" ? "claude-code" : "codex";
    let settled = false;
    const controller = new AbortController();
    void client
      .getNativeLogin(controller.signal, runtimeTarget)
      .then(next => {
        if (controller.signal.aborted) return;
        settled = true;
        hydratedPendingRef.current = pendingCapability.id;
        const runtimeId = next.runtimeId ?? runtimeTarget;
        if (next.state === "pending") {
          setLogin({ ...next, runtimeId });
        } else {
          onChange();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) hydratedPendingRef.current = pendingCapability.id;
      });
    return () => {
      controller.abort();
      if (!settled) hydratedPendingRef.current = undefined;
    };
  }, [client, login, onChange, pendingCapability]);
  useEffect(() => {
    if (!pending || !client.getNativeLogin) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await client.getNativeLogin!(controller.signal, login?.runtimeId);
        if (controller.signal.aborted) return;
        const targetId = next.runtimeId ?? login?.runtimeId ?? "codex";
        setLogin(next);
        if (next.state !== "pending") {
          setAuthCode("");
          setCopiedCode(false);
          if (next.state === "complete") {
            showNotice(t("本账号的原生登录已保存；尚未发送资料或调用模型。", "Native sign-in saved for this account; no material was sent and no model was called."), targetId);
          } else {
            showNotice(describeNativeLoginFailure(next.errorCode, t), targetId);
          }
          onChange();
          return;
        }
      } catch { if (!controller.signal.aborted) { const targetId = login?.runtimeId ?? "codex"; setCopiedCode(false); setLogin(undefined); showNotice(t("登录状态暂时无法确认。未自动重试登录或改用 API Key，请刷新工具状态。", "Sign-in status cannot be confirmed right now. Nothing was retried and no API key was substituted; refresh the tool status."), targetId); } return; }
      timer = setTimeout(() => void poll(), 1000);
    };
    timer = setTimeout(() => void poll(), 500);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, onChange, pending, login?.runtimeId, t]);
  useEffect(() => {
    if (!acpPending || !acpClient.loginStatus) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const targetProfileId = acpLogin?.profileId;
    const finishNotice = (next: AntigravityLoginResult, refreshed?: AntigravityAcpState) => {
      if (next.authenticated) {
        const tierName = next.tier?.name ?? refreshed?.tier?.name;
        return t(
          `Antigravity Google 登录并自动验证完成${tierName ? `（${tierName}）` : ""}。`,
          `Antigravity Google sign-in verified${tierName ? ` (${tierName})` : ""}.`,
        );
      }
      if (next.status === "cancelled") {
        return t("已取消本次 Google 登录授权。", "Google sign-in cancelled.");
      }
      if (next.status === "manual_terminal_required") {
        return t(
          `当前环境需在终端运行 ${next.commandHint || "agy acp --login"} 完成授权。`,
          `Run ${next.commandHint || "agy acp --login"} in your terminal to finish sign-in.`,
        );
      }
      return next.message || t("本次 Google 登录未完成，可重新点击发起。", "Google sign-in did not finish. Click to try again.");
    };
    const poll = async () => {
      try {
        const next = await acpClient.loginStatus!(controller.signal, targetProfileId);
        if (controller.signal.aborted) return;
        if (next.status === "pending") {
          setAcpLogin(next);
          timer = setTimeout(() => void poll(), 1200);
          return;
        }
        const refreshed = await acpClient.state(controller.signal, next.profileId ?? targetProfileId).catch(() => undefined);
        if (controller.signal.aborted) return;
        if (refreshed) setAcpState(refreshed);
        setAcpLogin(undefined);
        if (acpClient === defaultAntigravityAcpClient) {
          notifyAntigravityStateChanged();
          invalidateProbeCache("understanding:capabilities");
        }
        showNotice(finishNotice(next, refreshed), "antigravity");
        onChange();
      } catch {
        if (!controller.signal.aborted) {
          setAcpLogin(undefined);
          showNotice(t("Antigravity 登录状态暂时无法确认，请稍后重试或刷新状态。", "Antigravity sign-in status could not be confirmed. Refresh or try again."), "antigravity");
        }
      }
    };
    timer = setTimeout(() => void poll(), 600);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [acpClient, acpPending, acpLogin?.profileId, onChange, t]);
  async function perform(task: (signal: AbortSignal) => Promise<void>, targetId?: string) {
    if (working.current) return;
    const signal = lifetime.current.signal; working.current = true; setBusy(true); showNotice("", targetId);
    try { await task(signal); if (!signal.aborted) onChange(); }
    catch (error) { if (!signal.aborted) showNotice(error instanceof Error ? error.message : t("本账号工具授权未完成，未改变模型或已有资料。", "Tool authorization for this account did not finish; the model and existing material are unchanged."), targetId); }
    finally { working.current = false; if (!signal.aborted) setBusy(false); }
  }
  function syncAntigravity() {
    if (acpClient === defaultAntigravityAcpClient) {
      notifyAntigravityStateChanged();
      invalidateProbeCache("understanding:capabilities");
    }
  }
  function openForm(id?: string) { setKey(""); setModel(""); setEndpoint(""); setSlotLabel(""); setConsent(false); setSavedProfileId(""); setSavedProfiles([]); setSavedStatus(id&&client.listSavedModelProfiles?"loading":"unavailable"); setForm(id); }
  const pendingRuntimeId = login?.state === "pending" ? (login.runtimeId ?? "codex") : undefined;
  const renderPendingNativeLogin = (activeLogin: NativeLoginState, targetId: string) => (
    <section className="native-tool-device" aria-label={targetId === "claude-code" ? t("Claude 本账号原生登录", "Native Claude sign-in for this account") : t("Codex 本账号设备登录", "Codex device sign-in for this account")}>
      <strong>{t(`请在官方页面核对并登录你的 ${targetId === "claude-code" ? "Claude 订阅" : "Codex"}账号`, `Verify and sign in to your ${targetId === "claude-code" ? "Claude subscription" : "Codex"} account on the official page`)}</strong>
      {(() => {
        const safeVerificationUrl = safeHref(activeLogin.verificationUrl);
        return safeVerificationUrl && (activeLogin.userCode || activeLogin.acceptsCode) ? <>
          <a className="native-tool-device-link" href={safeVerificationUrl} target="_blank" rel="noopener noreferrer">{activeLogin.acceptsCode ? t("打开 Claude 官方订阅授权页", "Open the official Claude subscription page") : t("打开 OpenAI 官方设备授权页", "Open the official OpenAI device page")}</a>
          {activeLogin.userCode && (
            <p className="native-tool-device-code-row">
              <span>{t("本次设备码：", "Device code for this sign-in: ")}</span>
              <code>{activeLogin.userCode}</code>
              <button
                type="button"
                onClick={() => {
                  const write = navigator.clipboard?.writeText(activeLogin.userCode!);
                  if (!write) return;
                  void write.then(() => {
                    setCopiedCode(true);
                    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
                    copyTimerRef.current = window.setTimeout(() => {
                      copyTimerRef.current = null;
                      setCopiedCode(false);
                    }, 1800);
                  }).catch(() => undefined);
                }}
              >
                {copiedCode ? t("已复制", "Copied") : t("复制设备码", "Copy code")}
              </button>
            </p>
          )}
          <small>{t("仅用于本次独立登录，不进入聊天或长期记录；不会新建 Console API Key。请核对官方页面上的账号，完成后这里会更新。", "Used only for this separate sign-in; it never enters chat or long-term records, and no Console API key is created. Check the account on the official page; this updates when you finish.")}</small>
          {activeLogin.acceptsCode && client.submitNativeCode && <form onSubmit={event => { event.preventDefault(); const code = authCode.trim(); setAuthCode(""); void perform(async signal => { await client.submitNativeCode!(code, signal); }, targetId); }}><label>{t("官方页面返回的一次性授权码", "One-time code returned by the official page")}<input type="password" autoComplete="off" value={authCode} onChange={event => setAuthCode(event.target.value)} placeholder={t("完整 code#state", "Full code#state")} /></label><button type="submit" data-tone="primary" disabled={busy || !authCode.trim()}>{t("提交本次授权码", "Submit this code")}</button></form>}
        </> : <p>{t("正在等待 CLI 提供官方授权地址；不会打开或接管现有浏览器页面。", "Waiting for the CLI to provide the official authorization URL; no existing browser page is opened or taken over.")}</p>;
      })()}
      {(client.getNativeLogin || client.cancelNativeLogin) && (
        <div className="native-tool-actions">
          {client.getNativeLogin && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void perform(async signal => {
                const resolvedRuntimeId: "claude-code" | "codex" =
                  activeLogin.runtimeId ?? (targetId === "claude-code" ? "claude-code" : "codex");
                const next = await client.getNativeLogin!(signal, resolvedRuntimeId);
                if (signal.aborted) return;
                setLogin(next);
                if (next.state === "complete") {
                  setAuthCode("");
                  setCopiedCode(false);
                  showNotice(t("本账号的原生登录已保存；尚未发送资料或调用模型。", "Native sign-in saved for this account; no material was sent and no model was called."), targetId);
                } else if (next.state === "failed") {
                  setAuthCode("");
                  setCopiedCode(false);
                  showNotice(describeNativeLoginFailure(next.errorCode, t), targetId);
                } else {
                  showNotice(t("官方页面尚未确认授权，请确认已在打开的页面输入上方设备码并点击确认；完成授权后这里会自动更新。", "Official page authorization is still pending. Make sure you submitted the device code above on the official page; status will update automatically once complete."), targetId);
                }
              }, targetId)}
            >
              {t("立即检查状态", "Check status")}
            </button>
          )}
          {client.cancelNativeLogin && (
            <button type="button" disabled={busy} onClick={() => void perform(async signal => { await client.cancelNativeLogin!(signal, activeLogin.runtimeId); if (!signal.aborted) { setAuthCode(""); setCopiedCode(false); setLogin(undefined); showNotice(t("已取消本次设备登录；此前独立授权和电脑上的共享登录保持不变。", "Device sign-in cancelled; earlier separate authorizations and the shared sign-in on this computer are unchanged."), targetId); } }, targetId)}>{t("取消本次登录", "Cancel this sign-in")}</button>
          )}
        </div>
      )}
    </section>
  );
  return <div className="native-tool-connections" aria-label={t("本账号工具授权", "Tool authorization for this account")}>
    <p>{t("授权只属于当前 BetterMe 账号。不会读取、复制或退出电脑上已有的 CLI 登录；工具登录与本轮资料授权分开。", "Authorization belongs only to the current BetterMe account. Existing CLI sign-ins on this computer are never read, copied or signed out; tool sign-in is separate from per-run material authorization.")}</p>
    <ul>{items.map(item => {
      const connectable = item.available && !!item.authMethods?.length && !["sandbox_unavailable", "protocol_incompatible", "protocol_check_pending", "protocol_check_timeout", "adapter_missing", "managed_policy_unavailable", "runtime_terminated"].includes(item.code ?? "");
      return <li key={item.id} data-state={item.code ?? "legacy"}>
        <div className="native-tool-heading">
          <div className="native-tool-identity">
            <span className="native-tool-brand" aria-hidden="true"><AgentBrandIcon id={item.id} /></span>
            <strong>{item.name}</strong>
          </div>
          <span className="native-tool-badge" data-tone={resolveBadgeTone(item)}>{nativeToolStatus(item, t)}</span>
        </div>
        {item.reason && <p className="native-tool-reason">{item.reason}</p>}{item.model && <small>{t("独立模型：", "Dedicated model: ")}{item.model}</small>}
        {item.id === "antigravity" && item.available && acpState?.profiles && acpState.profiles.length > 0 && (
          <div className="native-tool-actions" role="group" aria-label={t("Antigravity 账号槽位", "Antigravity account slots")}>
            {acpState.profiles.map(slot => {
              const isActive = slot.id === (acpState.activeProfileId ?? "default");
              const label = `${slot.id === "default" ? t("默认主账号", "Default primary") : slot.label}${slot.tier?.name ? ` · ${slot.tier.name}` : ""}`;
              return (
                <button
                  key={slot.id}
                  type="button"
                  data-tone={isActive ? "primary" : undefined}
                  aria-pressed={isActive}
                  disabled={busy || !acpClient.selectProfile}
                  onClick={() => void perform(async signal => {
                    if (!acpClient.selectProfile) return;
                    const next = await acpClient.selectProfile(slot.id, signal);
                    if (!signal.aborted) {
                      setAcpState(next);
                      syncAntigravity();
                      setNotice(t(`已切换至 Antigravity 槽位：${label}。`, `Switched Antigravity slot to ${label}.`));
                    }
                  }, "antigravity")}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
        {item.id === "antigravity" && item.available && (
          <div className="native-tool-actions">
            <button
              type="button"
              disabled={busy || acpPending}
              onClick={() => void perform(async signal => {
                const next = await acpClient.probe(signal, acpState?.activeProfileId);
                if (!signal.aborted) {
                  setAcpState(next);
                  syncAntigravity();
                  setNotice(
                    next.available
                      ? t(
                          `Antigravity ACP 协议握手通过${next.tier?.name ? `（${next.tier.name}）` : ""}，共 ${next.models.length} 个模型可用。`,
                          `Antigravity ACP handshake passed${next.tier?.name ? ` (${next.tier.name})` : ""} with ${next.models.length} models ready.`,
                        )
                      : (next.error || t("ACP 协议握手未通过，请点击「使用 Google 账号登录」完成授权。", "ACP handshake did not pass; click Sign in with Google to authorize.")),
                  );
                }
              }, "antigravity")}
            >
              {t("验证 ACP 协议", "Verify ACP protocol")}
            </button>
            <button
              type="button"
              data-tone={!item.authorized ? "primary" : undefined}
              disabled={busy || acpPending}
              onClick={() => void perform(async signal => {
                const res = await acpClient.login("oauth-personal", signal, { profileId: acpState?.activeProfileId });
                if (signal.aborted) return;
                if (res.status === "pending") {
                  setAcpLogin(res);
                  showNotice(t("已在浏览器打开 Google 登录页，完成授权后将自动验证并接入…", "Google sign-in opened in your browser. Waiting to auto-verify…"), "antigravity");
                  return;
                }
                const next = await acpClient.state(signal).catch(() => undefined);
                if (!signal.aborted) {
                  if (next) setAcpState(next);
                  syncAntigravity();
                  showNotice(
                    res.authenticated
                      ? t(
                          `Antigravity Google 登录并自动验证完成${(res.tier?.name ?? next?.tier?.name) ? `（${res.tier?.name ?? next?.tier?.name}）` : ""}。`,
                          `Antigravity Google sign-in verified${(res.tier?.name ?? next?.tier?.name) ? ` (${res.tier?.name ?? next?.tier?.name})` : ""}.`,
                        )
                      : res.status === "manual_terminal_required"
                        ? t(
                            `当前环境需在终端运行 ${res.commandHint || "agy acp --login"} 完成 Google 登录，随后点击「验证 ACP 协议」。`,
                            `Run ${res.commandHint || "agy acp --login"} in your terminal to finish Google sign-in, then click Verify ACP protocol.`,
                          )
                        : (res.message || t("Google 登录未完成，请重试。", "Google sign-in did not finish. Please retry.")),
                    "antigravity",
                  );
                }
              }, "antigravity")}
            >
              {t("使用 Google 账号登录", "Sign in with Google")}
            </button>
            <button
              type="button"
              disabled={busy || acpPending}
              onClick={() => openForm(form === "antigravity-slot" ? undefined : "antigravity-slot")}
            >
              {t("新建隔离副号", "New isolated slot")}
            </button>
            {acpState?.activeProfileId && acpState.activeProfileId !== "default" && acpClient.deleteProfile && (
              <button
                type="button"
                data-tone="danger"
                disabled={busy || acpPending}
                onClick={() => void perform(async signal => {
                  const target = acpState.activeProfileId!;
                  const next = await acpClient.deleteProfile!(target, signal);
                  if (!signal.aborted) {
                    setAcpState(next);
                    syncAntigravity();
                    showNotice(t("已移除该 Antigravity 隔离副号槽位。", "Removed secondary Antigravity slot."), "antigravity");
                  }
                }, "antigravity")}
              >
                {t("移除当前副号槽位", "Remove current secondary slot")}
              </button>
            )}
          </div>
        )}
        {item.id === "antigravity" && acpPending && (
          <section className="native-tool-device" aria-label={t("Antigravity Google 登录授权", "Antigravity Google sign-in")}>
            <strong>{t("已在浏览器打开 Google 官方登录页，完成授权后将自动验证并接入…", "Google sign-in opened in your browser. Waiting to auto-verify and connect…")}</strong>
            {(() => {
              const safeUrl = safeHref(acpLogin?.verificationUrl);
              return safeUrl ? (
                <a href={safeUrl} target="_blank" rel="noopener noreferrer">
                  {t("重新打开 Google 授权页面", "Reopen Google authorization page")}
                </a>
              ) : null;
            })()}
            <small>{t("无需在终端输入命令或粘贴授权码；浏览器登录成功后此状态会自动变为可用。", "No terminal command or code pasting needed — status updates automatically once browser sign-in completes.")}</small>
            {acpClient.cancelLogin && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void perform(async signal => {
                  await acpClient.cancelLogin!(signal);
                  if (!signal.aborted) {
                    setAcpLogin(undefined);
                    showNotice(t("已取消本次 Google 登录授权。", "Google sign-in cancelled."), "antigravity");
                  }
                }, "antigravity")}
              >
                {t("取消本次登录", "Cancel this sign-in")}
              </button>
            )}
          </section>
        )}
        {form === "antigravity-slot" && item.id === "antigravity" && (
          <form
            className="native-tool-form"
            onSubmit={event => {
              event.preventDefault();
              const label = slotLabel.trim();
              if (!label || busy) return;
              void perform(async signal => {
                const res = await acpClient.login("oauth-personal", signal, { newProfile: true, label });
                if (signal.aborted) return;
                if (res.status === "pending") {
                  openForm();
                  setAcpLogin(res);
                  const next = await acpClient.state(signal).catch(() => undefined);
                  if (!signal.aborted && next) setAcpState(next);
                  showNotice(t(`已创建隔离槽位「${label}」，请在打开的浏览器完成 Google 登录…`, `Created isolated slot "${label}". Finish Google sign-in in your browser…`), "antigravity");
                  return;
                }
                const next = await acpClient.state(signal).catch(() => undefined);
                if (!signal.aborted) {
                  if (next) setAcpState(next);
                  openForm();
                  syncAntigravity();
                  showNotice(
                    res.authenticated
                      ? t(`已创建并登录 Antigravity 隔离槽位「${label}」。`, `Created and signed in Antigravity isolated slot "${label}".`)
                      : res.status === "manual_terminal_required"
                        ? t(
                            `已创建隔离槽位「${label}」，请在终端运行 ${res.commandHint || "agy acp --login"} 完成 Google 登录，随后点击「验证 ACP 协议」。`,
                            `Created isolated slot "${label}". Run ${res.commandHint || "agy acp --login"} in your terminal to finish Google sign-in, then click Verify ACP protocol.`,
                          )
                        : (res.message || t(`隔离槽位「${label}」登录未完成，请重试。`, `Sign-in for slot "${label}" did not finish.`)),
                    "antigravity",
                  );
                }
              }, "antigravity");
            }}
          >
            <p>{t("通过 `--gemini-dir` 为当前 BetterMe 账号创建独立 Google 登录槽位，不会读取或退出默认主账号。", "Creates an isolated Google sign-in slot via --gemini-dir for this account without touching the default slot.")}</p>
            <label>
              {t("槽位备注名称", "Slot label")}
              <input
                value={slotLabel}
                required
                maxLength={60}
                disabled={busy}
                placeholder={t("备注名，如：个人副号 / 工作号", "Label, e.g. Personal / Work")}
                onChange={event => setSlotLabel(event.target.value)}
              />
            </label>
            <div className="native-tool-actions">
              <button type="submit" data-tone="primary" disabled={busy || !slotLabel.trim()}>
                {t("创建隔离槽位并登录", "Create isolated slot & sign in")}
              </button>
              <button type="button" disabled={busy} onClick={() => openForm()}>
                {t("取消", "Cancel")}
              </button>
            </div>
          </form>
        )}
        {item.id !== "antigravity" && (connectable || item.authorized || item.supported) && <div className="native-tool-actions">
          {connectable && item.id === "claude-code" && item.authMethods?.includes("browser") && client.startNativeLogin && <button type="button" data-tone="primary" disabled={busy || pending} onClick={() => void perform(async signal => {
            openForm(); setAuthCode(""); setCopiedCode(false);
            const next = await client.startNativeLogin!(signal, "claude-code");
            if (!signal.aborted) {
              if (next.state === "failed") { setLogin(undefined); showNotice(describeNativeLoginFailure(next.errorCode, t), "claude-code"); }
              else setLogin({ ...next, runtimeId: next.runtimeId ?? "claude-code" });
            }
          }, "claude-code")}>{t("为本账号登录 Claude 订阅", "Sign in to Claude subscription for this account")}</button>}
          {connectable && item.authMethods?.includes("device") && client.startNativeLogin && <button type="button" data-tone="primary" disabled={busy || pending} onClick={() => void perform(async signal => {
            openForm(); setCopiedCode(false);
            const next = await client.startNativeLogin!(signal);
            if (!signal.aborted) {
              if (next.state === "failed") { setLogin(undefined); showNotice(describeNativeLoginFailure(next.errorCode, t), item.id); }
              else setLogin({ ...next, runtimeId: next.runtimeId ?? "codex" });
            }
          }, item.id)}>{t("为本账号登录 Codex", "Sign in to Codex for this account")}</button>}
          {connectable && item.authMethods?.includes("api-key") && client.authorizeNative && <button type="button" disabled={busy} onClick={() => openForm(form === item.id ? undefined : item.id)}>{t("独立 API 授权", "Separate API authorization")}</button>}
          {(item.authorized || item.supported) && client.disconnectNative && <button type="button" data-tone="danger" disabled={busy} onClick={() => void perform(async signal => {
            await client.disconnectNative!(item.id, signal);
            if (!signal.aborted) {
              showNotice(t(`已撤销本账号的 ${item.name} 授权，相关任务已停止；其他登录和记录不变。`, `Revoked ${item.name} authorization for this account and stopped related tasks; other sign-ins and records are unchanged.`), item.id);
            }
          }, item.id)}>{t("撤销本账号授权", "Revoke authorization for this account")}</button>}
        </div>}
        {pendingRuntimeId === item.id && login && renderPendingNativeLogin(login, item.id)}
        {connectable && form === item.id && <form className="native-tool-form" onSubmit={event => {
          event.preventDefault(); if (!consent || !client.authorizeNative) return;
          if(savedProfileId&&(!selectedSaved?.revision||!selectedTarget))return;
          const input:NativeApiAuthorization = selectedSaved?.revision&&selectedTarget
            ? {mode:"saved-model-profile",modelProfileId:selectedSaved.id,expectedRevision:selectedSaved.revision,consent:true}
            : { mode: "api-key", apiKey: key, model, ...(endpoint ? { endpoint } : {}), consent: true };
          setKey("");
          void perform(async signal => {
            await client.authorizeNative!(item.id, input, signal);
            if (!signal.aborted) {
              openForm();
              showNotice(t("仅本账号的工具凭据已保存；还没有调用模型，连接与计费权限仍待真实运行验证。", "Tool credentials saved for this account only; no model was called yet, and connectivity and billing access are still unverified."), item.id);
            }
          }, item.id);
        }}>
          <p>{t("独立 API 授权可能产生费用。不切换当前模型；可明确选择已保存的兼容连接，也可新配置独立 Key。", "Separate API authorization may incur charges. It does not change the selected model; choose a compatible saved connection or configure a separate key.")}</p>
          {client.listSavedModelProfiles&&<>
            <label>{t("凭据来源", "Credential source")}
              <select value={savedProfileId} disabled={busy||savedStatus==="loading"} onChange={event=>{setSavedProfileId(event.target.value);setKey("");setModel("");setEndpoint("");setConsent(false);}}>
                <option value="">{t("输入独立 API Key", "Enter a separate API key")}</option>
                {compatibleSaved.map(profile=><option key={profile.id} value={profile.id}>{profile.model} · {profile.baseUrl}</option>)}
              </select>
            </label>
            {savedStatus==="loading"?<small role="status">{t("正在核对已保存连接…", "Checking saved connections…")}</small>:savedStatus==="unavailable"?<small>{t("安全凭据库不可用；不能复用现有密钥。", "Secure credential vault unavailable; existing credentials cannot be reused.")}</small>:compatibleSaved.length===0?<small>{t("没有与该 Agent 协议兼容的已保存连接；不会尝试跨协议发送密钥。", "No saved connection matches this Agent protocol; keys will not be sent across incompatible protocols.")}</small>:null}
          </>}
          {selectedSaved&&selectedTarget?<div className="native-tool-saved-profile"><strong>{selectedSaved.model}</strong><small>{selectedTarget.endpoint}</small><p>{t("只保存加密凭据的引用，不复制 Key；密钥更新后需要重新授权该 Agent。", "Only a reference to the encrypted credential is saved; reauthorize this Agent if the key changes.")}</p></div>:<>
          <label>API Key<input type="password" value={key} autoComplete="new-password" required minLength={8} disabled={busy} onChange={event => setKey(event.target.value)} /></label>
          <div className="native-tool-form-grid">
            <label>{t("模型", "Model")}<input value={model} required maxLength={120} disabled={busy} placeholder={t("填写本工具实际支持的模型", "Enter a model this tool actually supports")} onChange={event => setModel(event.target.value)} /></label>
            <label>{t("API 基础地址（可选）", "API base URL (optional)")}<input type="url" value={endpoint} disabled={busy} placeholder={item.id === "claude-code" ? "https://api.anthropic.com" : item.id === "gemini-cli" ? "https://generativelanguage.googleapis.com" : "https://api.openai.com/v1"} onChange={event => setEndpoint(event.target.value)} /></label>
          </div></>}
          <label className="native-tool-consent"><input type="checkbox" checked={consent} disabled={busy} onChange={event => setConsent(event.target.checked)} />{selectedSaved?t(`我授权 ${item.name} 使用此连接的模型和 API 凭据；实际调用可能消耗额度或产生费用。`, `I authorize ${item.name} to use this connection's model and API credential; calls may use quota or incur charges.`):t("我确认此凭据属于当前账号，并同意仅在本机私有目录保存；实际调用可能消耗配额或产生费用。", "I confirm this credential belongs to the current account and agree to store it only in a private folder on this computer; actual calls may use quota or incur charges.")}</label>
          <div className="native-tool-actions"><button type="submit" data-tone="primary" disabled={busy || !consent || (savedProfileId? !selectedSaved?.revision||!selectedTarget:!key.trim()||!model.trim())}>{t("保存本账号授权", "Save authorization for this account")}</button><button type="button" disabled={busy} onClick={() => openForm()}>{t("取消", "Cancel")}</button></div>
        </form>}
        {notice && noticeTarget === item.id && <p className="native-tool-notice" role="status">{notice}</p>}
      </li>;
    })}</ul>
    {pendingRuntimeId && !items.some(item => item.id === pendingRuntimeId) && login && renderPendingNativeLogin(login, pendingRuntimeId)}
    {notice && (!noticeTarget || !items.some(item => item.id === noticeTarget)) && <p className="native-tool-notice" role="status">{notice}</p>}
  </div>;
}
