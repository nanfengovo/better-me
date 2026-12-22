import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { WorkspaceBoot } from "./WorkspaceBoot";
import { ArrowRight, Eye, EyeOff, LoaderCircle, LockKeyhole, LogOut, ShieldCheck } from "lucide-react";
import { LoginShowcase } from "./LoginShowcase";
import { LoginPreferences } from "./LoginPreferences";
import { activatePrincipal, currentPrincipal, identityRequest, IdentityRequestError, invalidateIdentity, type BetterMePrincipal } from "../lib/identity";
import { isStaticPublicPreview, staticPreviewOwnerId } from "../lib/runtime-mode";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { useUiPreferences, type UiTranslator } from "../lib/ui-preferences";
import "./identity.css";
import { CasdoorAccess } from "./CasdoorAccess";

const STATIC_PREVIEW_PRINCIPAL: BetterMePrincipal = {
  id: staticPreviewOwnerId(),
  username: "preview",
  displayName: "Preview",
};

function identityConnectionMessage(failure: unknown, t: UiTranslator, registering = false) {
  if (!(failure instanceof IdentityRequestError) || ![
    "identity_transport_timeout", "identity_transport_unavailable", "service_recovering",
  ].includes(failure.code)) return undefined;
  if (registering) return t(
    "未收到注册结果。连接恢复后，请先试登录，不要重复提交注册。",
    "No registration result was received. Once connected, try signing in before registering again.",
  );
  return readRuntimeConnection()?.mode === "docker"
    ? t("云端账号服务未响应。等预览恢复后再登录，不用重置密码或重新注册。",
        "The hosted account service did not respond. Sign in when the preview is back; do not reset your password or register again.")
    : t("账号服务未响应。请确认 BetterMe 服务正在运行，再尝试登录。",
        "The account service did not respond. Check that BetterMe is running and try signing in again.");
}

/** Identity is fixed for an App lifetime. A switch starts a fresh JS realm, not a reused cache. */
export function IdentityGate({ children }: { children: ReactNode }) {
  const { t } = useUiPreferences();
  const staticPreview = isStaticPublicPreview();
  const [user, setUser] = useState<BetterMePrincipal | undefined>(() => {
    if (!staticPreview) return undefined;
    activatePrincipal(STATIC_PREVIEW_PRINCIPAL);
    return STATIC_PREVIEW_PRINCIPAL;
  });
  const [ready, setReady] = useState(staticPreview), [expired, setExpired] = useState(false), [error, setError] = useState("");
  const [register, setRegister] = useState(false), [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [bootDone, setBootDone] = useState(staticPreview);
  const workspace = useRef<HTMLDivElement>(null);
  const finishBoot = useCallback(() => {
    setBootDone(true);
    window.requestAnimationFrame(() => workspace.current?.focus({ preventScroll: true }));
  }, []);
  useEffect(() => {
    if (staticPreview) return;
    let active = true;
    void identityRequest("session").then(result => {
      if (!active) return;
      if (result.principal) {
        activatePrincipal(result.principal);
        setBootDone(true);
        setUser(result.principal);
      }
      setReady(true);
    }).catch(failure => { if (active) { setError(identityConnectionMessage(failure, t) ?? t("无法确认登录状态。请重新打开登录页；已有资料未改动。", "Could not verify sign-in status. Reopen the sign-in page; existing data is untouched.")); setReady(true); } });
    const invalid = () => {
      setRegister(false); setExpired(true);
      setError(t("身份已过期或在另一窗口切换。本页已锁定，草稿保留。重新登录后恢复，不会自动重发任务。", "Session expired or switched in another window. This page is locked with drafts preserved. Sign back in to resume without resending tasks."));
    };
    window.addEventListener("betterme:identity-expired", invalid);
    return () => { active = false; window.removeEventListener("betterme:identity-expired", invalid); };
  }, [staticPreview, t]);
  useEffect(() => {
    if (staticPreview || !user || expired) return;
    let active = true, checking = false, lastCheckAt = 0;
    // Focus + visibilitychange (and DevTools focus churn) arrive in bursts; collapse them
    // into one probe per 3s while still re-verifying on every real return to the window.
    const MIN_GAP_MS = 3_000;
    const check = async (force = false) => {
      if (!active || checking) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!force && Date.now() - lastCheckAt < MIN_GAP_MS) return;
      checking = true;
      lastCheckAt = Date.now();
      try {
        const result = await identityRequest("session");
        if (active && result.principal?.id !== user.id) {
          invalidateIdentity();
          window.dispatchEvent(new Event("betterme:identity-expired"));
        }
      } catch { /* A temporary offline host does not discard the mounted draft. Private calls still fail closed. */ }
      finally { checking = false; }
    };
    const onFocus = () => { void check(); };
    const onVisibility = () => { if (document.visibilityState === "visible") void check(); };
    const timer = window.setInterval(() => { void check(true); }, 60_000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [staticPreview, user, expired]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget, data = new FormData(form);
    setBusy(true); setError("");
    try {
      const result = await identityRequest(register ? "register" : "sign-in", { username: data.get("username"), password: data.get("password"),
        ...(register ? { displayName: data.get("displayName") } : {}) });
      if (!result.principal) throw new Error(t("未收到有效身份，未打开任何私人资料。", "No valid identity received; private workspace remains closed."));
      form.reset(); setRegister(false);
      if (user) {
        if (result.principal.id !== user.id) {
          window.location.reload();
          return;
        }
        activatePrincipal(result.principal);
        setUser(result.principal);
        setExpired(false);
        setBootDone(true);
        window.requestAnimationFrame(() => workspace.current?.focus({ preventScroll: true }));
        return;
      }
      // Hosted browsers should be interactive as soon as their authenticated workspace renders.
      setBootDone(readRuntimeConnection()?.mode === "docker");
      activatePrincipal(result.principal); setUser(result.principal); setExpired(false);
    } catch (failure) { setError(identityConnectionMessage(failure, t, register) ?? (failure instanceof Error ? failure.message : t("登录未完成，请重试。", "Sign-in did not complete. Please try again."))); }
    finally { setBusy(false); }
  }
  const isElectron = typeof window !== "undefined" && Boolean(window.desktopApi?.isElectron);
  const locked = !ready || !user || expired;
  return <>
    {user && <div ref={workspace} tabIndex={-1} hidden={locked} inert={locked || !bootDone}>{children}</div>}
    {!locked && !bootDone && <WorkspaceBoot onComplete={finishBoot} />}
    {locked && <main className="identity-screen" data-register={register} data-electron={isElectron}><div className="login-layout"><LoginShowcase /><div className="login-form-panel"><LoginPreferences /><section className="identity-card" aria-labelledby="identity-title">
      <span className="identity-mark"><LockKeyhole size={19} /></span>
      <h1 id="identity-title">{!ready ? t("正在连接工作空间…", "Connecting to your workspace…") : expired ? t("重新连接你的工作空间", "Reconnect your workspace") : register ? t("开启你的下一步", "Begin your next chapter") : t("欢迎回来", "Welcome back")}</h1>
      <p className="login-intro">{register ? t("创建独立账号，从一份好简历开始。", "Create your account. Start with a great resume.") : t("登录 BetterMe，继续你的职业旅程。", "Sign in to BetterMe. Continue your career journey.")}</p>
      {!ready && <div className="login-loading" role="status"><LoaderCircle size={20} className="login-spinner" /> {t("正在核对登录状态", "Checking sign-in status")}</div>}
      {ready && !register && <CasdoorAccess />}
      {ready && <div className="identity-divider"><span>{t("本机账号登录", "Local account sign-in")}</span></div>}
      {ready && <form onSubmit={event => void submit(event)} aria-busy={busy}>
        {register && <label className="login-new-field">{t("显示名称", "Display name")}<input name="displayName" autoComplete="nickname" maxLength={60} required disabled={busy} placeholder={t("如何称呼你", "What should we call you?")} /></label>}
        <label>{t("账号", "Username")}<input name="username" autoComplete="username" inputMode="text" pattern="[A-Za-z0-9_.\-]{3,48}" minLength={3} maxLength={48} required disabled={busy} placeholder={t("输入你的账号", "Enter your username")} aria-describedby="identity-username-help identity-error" title={t("3–48 位字母、数字、点、横线或下划线", "3–48 letters, numbers, dots, hyphens or underscores")} /></label>
        <p id="identity-username-help" className="workspace-help">{t("本机账号：3–48 位字母、数字、点、横线或下划线，不是邮箱或手机号。", "Local username: 3–48 letters, numbers, dots, hyphens or underscores; not an email or phone number.")}</p>
        <div className="login-password-field"><label htmlFor="identity-password">{t("密码", "Password")}</label><div className="login-password-input"><input id="identity-password" aria-describedby="identity-password-help identity-error" name="password" type={showPassword ? "text" : "password"} autoComplete={register ? "new-password" : "current-password"} minLength={12} maxLength={128} required disabled={busy} placeholder={t("至少 12 个字符", "At least 12 characters")} /><button type="button" className="login-password-toggle" disabled={busy} aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")} aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></div>
        <p id="identity-password-help" className="workspace-help">{t("密码为 12–128 个字符。暂无密码找回，请妥善保存。", "Use 12–128 characters. Password recovery is unavailable; keep your password safe.")}</p>
        <p id="identity-error" className={error ? "identity-alert" : undefined} role="alert">{error}</p>
        <button type="submit" className="studio-button primary" disabled={busy}>{busy && <LoaderCircle size={17} className="login-spinner" />}<span>{busy ? t("正在核对…", "Verifying…") : register ? t("创建并进入独立空间", "Create & enter workspace") : t("登录", "Sign in")}</span>{!busy && <ArrowRight size={17} aria-hidden="true" />}</button>
        {!user && <button type="button" className="studio-button subtle login-mode-switch" disabled={busy} onClick={() => { setRegister(value => !value); setShowPassword(false); setError(""); }}>{register ? t("已有账号，去登录", "Already have an account? Sign in") : t("首次使用？创建本机账号", "First time here? Create a local account")}</button>}
      </form>}
      {ready && register && <details><summary>{t("改用第三方账号", "Use an external account instead")}</summary><CasdoorAccess /></details>}
      <details><summary><ShieldCheck size={15} />{t("旧资料与保存设置", "Existing data & save settings")}</summary><p>{t("旧简历、岗位、对话和模型授权保持原位，未自动认领到任何新账号。新账号从独立空间开始；自动保存偏好不会被重置。旧资料的归属迁移需单独核对，不会通过创建账号静默完成。", "Legacy resumes, jobs, chats, and model credentials remain in place and are never silently claimed by a new account. New accounts start in an isolated space without resetting autosave preferences.")}</p><p>{t("本机账号不是操作系统沙箱。共享电脑请使用不同系统账号或浏览器配置；不防御有本机文件权限、开发者工具或恶意扩展的人。暂无密码找回，请妥善保存密码。", "Local accounts are not OS sandboxes. On shared computers, use separate OS user accounts or browser profiles. Keep your password safe as password recovery is not available.")}</p></details>
    </section><footer className="login-panel-footer"><span>{t("你的经历，值得更好的表达。", "Your experience deserves a better story.")}</span><span>BetterMe © {new Date().getFullYear()}</span></footer></div></div></main>}
  </>;
}

export function IdentityMenu({ beforeSignOut }: { beforeSignOut?: ReactNode } = {}) {
  const { t } = useUiPreferences();
  const user = currentPrincipal();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  if (!user) return null;
  async function signOut() {
    setBusy(true); setError("");
    try {
      // Flush accepted local writes only. No model execution or official resume save is triggered.
      const pending: Promise<void>[] = [];
      window.dispatchEvent(new CustomEvent("betterme:before-sign-out", { detail: pending }));
      await Promise.all(pending);
      await identityRequest("sign-out", {});
      invalidateIdentity();
      // Clear the previous account's workspace URL parameter so the next signed-in
      // account opens directly to its own saved checkpoint rather than inheriting this URL.
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has("workspace") && !url.searchParams.has("recovery")) {
          url.searchParams.delete("workspace");
          window.history.replaceState(null, "", url.toString());
        }
      } catch { /* Ignore opaque URLs in non-browser harnesses. */ }
      window.location.reload();
    } catch { setError(t("记录尚未安全保存或退出未确认。请先备份并处理错误，未切换账号。", "Records are not yet safely saved or sign-out was not confirmed. Back up and resolve errors first; account was not switched.")); setBusy(false); }
  }
  const accountType = user.username === `oidc-${user.id}` ? t("第三方账号", "External account") : t("本机账号", "Local account");
  return <div className="identity-menu">
    <div className="identity-menu-profile">
      <span className="identity-menu-avatar" aria-hidden="true">{Array.from(user.displayName.trim())[0] ?? t("你", "Y")}</span>
      <div className="identity-menu-copy">
        <div className="identity-menu-name-row">
          <strong>{user.displayName}</strong>
          <small>@{user.username}</small>
        </div>
        <span className="identity-menu-status"><ShieldCheck size={12} aria-hidden="true" />{accountType} · {t("资料已隔离保护", "Data isolated and protected")}</span>
      </div>
    </div>
    <div className="identity-menu-disclosures">
      <CasdoorAccess link />
      {beforeSignOut}
    </div>
    <div className="identity-menu-footer">
      <button type="button" className="studio-button subtle identity-signout-btn" disabled={busy} onClick={() => void signOut()}><LogOut size={15} aria-hidden="true" />{busy ? t("保护记录…", "Saving records…") : t("退出并切换账号", "Sign out & switch")}</button>
      {error && <p role="alert">{error}</p>}
    </div>
  </div>;
}
