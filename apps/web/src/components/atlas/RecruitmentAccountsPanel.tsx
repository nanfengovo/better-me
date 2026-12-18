/** @jsxRuntime automatic */
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Link2, LockKeyhole, RefreshCw, ShieldCheck } from "lucide-react";
import { AtlasSettingsDialog } from "./AtlasSettingsDialog";
import { useUiPreferences } from "../../lib/ui-preferences";
import { readRuntimeConnection } from "../../lib/runtime-connection";
import {
  recruitmentProviderNames, recruitmentProviders, requestRecruitmentAccounts,
  type RecruitmentAccount, type RecruitmentBounds, type RecruitmentOverview, type RecruitmentProvider,
} from "../../lib/recruitment-accounts-client";
import "./recruitment-accounts.css";

type Props = {
  onClose: () => void;
  onImportText: (description: string) => void;
  onCollect?: (providers: RecruitmentProvider[]) => void;
  collectable: readonly RecruitmentProvider[];
  blocked?: readonly RecruitmentProvider[];
  requested?: RecruitmentProvider;
  onContinue?: () => void;
};

const officialSites: Record<RecruitmentProvider, string> = {
  boss: "https://www.zhipin.com/", zhaopin: "https://www.zhaopin.com/", liepin: "https://www.liepin.com/", "51job": "https://www.51job.com/",
};

function LocalRecruitmentImport({ onReview }: { onReview: (text: string) => void }) {
  const { t } = useUiPreferences();
  const [text, setText] = useState("");
  return <div className="recruitment-accounts-layout">
    <h3>{t("在本机浏览器登录", "Sign in on this device")}</h3>
    <p>{t("选择招聘官网，在新标签页登录并复制岗位正文。BetterMe 不读取或上传你的登录凭据，也不能用这个登录状态自动采集。", "Open a platform in a new tab, sign in there, and copy the job description. BetterMe cannot read, upload, or use that session for collection.")}</p>
    <nav className="recruitment-accounts-providers" aria-label={t("招聘官网（新标签页）", "Official sites (new tab)")}>
      {recruitmentProviders.map(provider => <a key={provider} href={officialSites[provider]} target="_blank" rel="noopener noreferrer">{recruitmentProviderNames[provider]}</a>)}
    </nav>
    <label htmlFor="local-job-description">{t("粘贴选中的岗位正文", "Paste the selected job description")}</label>
    <textarea id="local-job-description" rows={5} maxLength={30000} value={text} onChange={event => setText(event.target.value)} />
    <footer className="recruitment-accounts-controls"><button type="button" className="recruitment-accounts-collect" disabled={!text.trim()} onClick={() => onReview(text.trim())}>{t("核对岗位草稿", "Review job draft")}</button></footer>
  </div>;
}

function measurableBounds(element: HTMLDivElement | null, allowClipped = false): RecruitmentBounds | undefined {
  if (!element) return;
  const frame = element.getBoundingClientRect();
  const dialog = element.closest(".atlas-settings-dialog-body")?.getBoundingClientRect();
  const window = element.ownerDocument.defaultView;
  if (!dialog || !window) return;
  const x = Math.ceil(Math.max(0, frame.left, dialog.left));
  const y = Math.ceil(Math.max(0, frame.top, dialog.top));
  const width = Math.floor(Math.min(window.innerWidth, frame.right, dialog.right)) - x;
  const height = Math.floor(Math.min(window.innerHeight, frame.bottom, dialog.bottom)) - y;
  if (width < 20 || height < 20) {
    if (allowClipped) return { x: Math.ceil(Math.max(0, dialog.left)), y: Math.ceil(Math.max(0, dialog.top)), width: 1, height: 1 };
    return;
  }
  return { x, y, width, height };
}

function canCollectAccount(account: RecruitmentAccount) {
  return !account.pending && (account.state === "connected" || account.state === "unchecked");
}

export function RecruitmentAccountsPanel({ onClose, onImportText, onCollect, collectable, blocked, requested, onContinue }: Props) {
  const { t } = useUiPreferences();
  const [overview, setOverview] = useState<RecruitmentOverview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [current, setCurrent] = useState<RecruitmentProvider>();
  const [officialLogin, setOfficialLogin] = useState(false);
  const [wizard, setWizard] = useState<RecruitmentProvider[]>([]);
  const [wizardActive, setWizardActive] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState<RecruitmentProvider>();
  const slot = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(false);
  const operation = useRef<AbortController | null>(null);
  const visibleProvider = useRef<RecruitmentProvider | undefined>(undefined);
  const openedBounds = useRef<string>("");
  const openedRequest = useRef<RecruitmentProvider | undefined>(undefined);
  const hosted = readRuntimeConnection()?.mode === "docker";
  const available = hosted ? false : overview?.available;
  const accounts: RecruitmentAccount[] = recruitmentProviders.map(provider => overview?.accounts.find(entry => entry.provider === provider) ?? { provider, state: "not_connected" });
  const needsAttention = accounts.filter(entry => blocked?.includes(entry.provider) || entry.pending
    || entry.state === "login_required" || entry.state === "verification_required").map(entry => entry.provider);
  const connectQueue = accounts.filter(entry => entry.state !== "connected"
    && (needsAttention.includes(entry.provider) || !entry.sessionSaved)).map(entry => entry.provider);
  const selected = accounts.find(entry => entry.provider === current);
  const savedCount = accounts.filter(entry => entry.sessionSaved || entry.state === "connected").length;
  const eligible = accounts.filter(entry => canCollectAccount(entry) && !blocked?.includes(entry.provider) && collectable.includes(entry.provider)).map(entry => entry.provider);
  const states: Record<RecruitmentAccount["state"], string> = {
    not_connected: t("尚未连接", "Not connected"),
    unchecked: t("待确认登录", "Sign-in unverified"),
    connected: t("已确认登录", "Signed in"),
    login_required: t("需要登录", "Sign-in required"),
    verification_required: t("需要验证", "Verification required"),
    unavailable: t("暂不可用", "Unavailable"),
  };
  const stateLabel = (entry: RecruitmentAccount) => {
    if (entry.state !== "unchecked") return states[entry.state];
    if (entry.sessionSaved) return t("本机已保留 · 待确认", "Saved locally · check pending");
    return entry.pending ? t("有待继续的页面", "Page pending") : states.unchecked;
  };

  const apply = (value: RecruitmentOverview) => {
    if (mounted.current) setOverview(value);
  };
  function run(work: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return;
    const abort = new AbortController();
    operation.current = abort;
    setBusy(true);
    setError("");
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)]);
    void work(signal).catch((cause: unknown) => {
      if (mounted.current && !abort.signal.aborted) setError(cause instanceof Error ? cause.message : "操作未完成，请重试。");
    }).finally(() => {
      if (operation.current === abort) operation.current = null;
      if (mounted.current) setBusy(false);
    });
  }

  const hide = useCallback((provider = visibleProvider.current) => {
    if (!provider) return;
    if (visibleProvider.current === provider) visibleProvider.current = undefined;
    return requestRecruitmentAccounts({ action: "hide", provider });
  }, []);

  useEffect(() => {
    mounted.current = true;
    const abort = new AbortController();
    if (!hosted) void requestRecruitmentAccounts({ action: "list" }, AbortSignal.any([abort.signal, AbortSignal.timeout(6_000)])).then(value => {
      if (!abort.signal.aborted) setOverview(value);
    }).catch((cause: unknown) => {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : "未能读取招聘账号状态，请重试。");
    });
    return () => {
      mounted.current = false;
      abort.abort();
      operation.current?.abort();
      void hide()?.catch(() => {});
    };
  }, [hide, hosted]);

  useLayoutEffect(() => {
    const content = slot.current;
    if (!current || !content || !available) return;
    const resize = () => {
      if (visibleProvider.current !== current || operation.current) return;
      const bounds = measurableBounds(content, true), key = JSON.stringify(bounds);
      if (!bounds || openedBounds.current === key) return;
      openedBounds.current = key;
      void requestRecruitmentAccounts({ action: "resize", provider: current, bounds }, AbortSignal.timeout(6_000)).catch(() => {
        if (openedBounds.current === key) openedBounds.current = "";
      });
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : undefined;
    observer?.observe(content);
    const dialog = content.closest("dialog");
    if (dialog) observer?.observe(dialog);
    window.addEventListener("resize", resize);
    dialog?.addEventListener("scroll", resize, true);
    resize();
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      dialog?.removeEventListener("scroll", resize, true);
    };
  }, [current, available, busy, confirmDisconnect, wizard.length, officialLogin]);

  async function show(provider: RecruitmentProvider, signal: AbortSignal, login = false) {
    const bounds = measurableBounds(slot.current);
    if (!bounds) throw new Error("登录区域尚未准备好，请稍后重试。");
    const previous = visibleProvider.current;
    if (previous && previous !== provider) await hide(previous);
    signal.throwIfAborted();
    visibleProvider.current = provider;
    openedBounds.current = JSON.stringify(bounds);
    setCurrent(provider);
    setOfficialLogin(login);
    try {
      apply(await requestRecruitmentAccounts({ action: login ? "open-login" : "open", provider, bounds }, signal));
    } catch (cause) {
      if (visibleProvider.current === provider) void hide(provider)?.catch(() => {});
      throw cause;
    }
  }

  const openRequested = useEffectEvent((provider: RecruitmentProvider) => run(signal => show(provider, signal)));
  useEffect(() => {
    if (!available || !requested || openedRequest.current === requested) return;
    openedRequest.current = requested;
    openRequested(requested);
  }, [available, requested]);

  function choose(provider: RecruitmentProvider) {
    setWizardActive(false);
    setWizard([]);
    setConfirmDisconnect(undefined);
    run(signal => show(provider, signal));
  }

  function startWizard() {
    const [first, ...rest] = connectQueue;
    if (!first) return;
    setConfirmDisconnect(undefined);
    setWizard(rest);
    setWizardActive(true);
    run(signal => show(first, signal));
  }

  function advanceAfterCheck(value: RecruitmentOverview, provider: RecruitmentProvider) {
    const account = value.accounts.find(entry => entry.provider === provider);
    if (!wizardActive || account?.state !== "connected" || account.pending) return;
    const [next, ...rest] = wizard;
    setWizard(rest);
    if (!next) setWizardActive(false);
    return next;
  }

  const checkVisiblePage = useEffectEvent(async (provider: RecruitmentProvider, signal: AbortSignal) => {
    if (operation.current || visibleProvider.current !== provider) return;
    const value = await requestRecruitmentAccounts({ action: "check", provider }, AbortSignal.any([signal, AbortSignal.timeout(6_000)]));
    if (signal.aborted || operation.current || visibleProvider.current !== provider) return;
    apply(value);
    const next = advanceAfterCheck(value, provider);
    if (next) run(signal => show(next, signal));
  });
  useEffect(() => {
    if (!current || !available || (selected?.state === "connected" && !wizardActive)) return;
    const abort = new AbortController();
    let attempts = 0, timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try { await checkVisiblePage(current, abort.signal); }
      catch { /* Passive reads do not replace the explicit check and its error. */ }
      if (!abort.signal.aborted && ++attempts < 30) timer = setTimeout(check, 2_000);
    };
    timer = setTimeout(check, 2_000);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [wizardActive, current, available, selected?.state]);

  function checkCurrent() {
    if (!current) return;
    run(async signal => {
      const value = await requestRecruitmentAccounts({ action: "check", provider: current }, signal);
      apply(value);
      const next = advanceAfterCheck(value, current);
      if (next) await show(next, signal);
    });
  }

  function proceed() {
    const [next, ...rest] = wizard;
    if (!next) return;
    setWizard(rest);
    run(signal => show(next, signal));
  }

  function disconnect() {
    if (!confirmDisconnect) return;
    const provider = confirmDisconnect;
    setWizardActive(false);
    setWizard([]);
    setConfirmDisconnect(undefined);
    run(async signal => {
      apply(await requestRecruitmentAccounts({ action: "disconnect", provider }, signal));
      if (visibleProvider.current === provider) visibleProvider.current = undefined;
      if (current === provider) setCurrent(undefined);
    });
  }

  function dismiss(action?: () => void) {
    operation.current?.abort();
    void hide()?.catch(() => {});
    onClose();
    action?.();
  }

  return <AtlasSettingsDialog title={t("招聘账号", "Recruitment accounts")} onClose={() => dismiss()}
    closeLabel={t("关闭招聘账号", "Close recruitment accounts")}
    className={`recruitment-accounts-dialog${available ? " recruitment-accounts-dialog-embedded" : ""}`}>
    {!hosted && !overview && !error && <p role="status">{t("正在核对桌面招聘能力…", "Checking desktop recruitment support…")}</p>}
    {(available === false || (error && !available)) && <LocalRecruitmentImport onReview={text => dismiss(() => onImportText(text))} />}
    {available && <div className="recruitment-accounts-layout recruitment-accounts-layout-embedded">
      <div className="recruitment-accounts-providers" role="group" aria-label={t("招聘平台", "Recruitment platforms")}>
        {accounts.map(entry => <button type="button" key={entry.provider} aria-pressed={current === entry.provider}
          disabled={busy} onClick={() => choose(entry.provider)}>
          <strong>{recruitmentProviderNames[entry.provider]}</strong>
          <span className="recruitment-accounts-state" data-state={entry.state}>{stateLabel(entry)}</span>
        </button>)}
      </div>
      <div className="recruitment-accounts-controls recruitment-accounts-toolbar">
        <button type="button" disabled={busy || !connectQueue.length} onClick={startWizard}>{t("依次连接平台", "Connect platforms in order")}</button>
        {needsAttention.length > 0 && <button type="button" disabled={busy} onClick={() => choose(needsAttention[0]!)}>{t("处理待验证平台", "Review pending verification")}</button>}
        {wizard.length > 0 && <button type="button" disabled={busy} onClick={proceed}>{t("下一平台", "Next platform")}</button>}
      </div>
      {error && <p className="recruitment-accounts-error" role="alert">{error}</p>}
      {confirmDisconnect && <div className="recruitment-accounts-confirm" role="group" aria-label={t("确认断开", "Confirm disconnection")}>
        <span>{t(`断开 ${recruitmentProviderNames[confirmDisconnect]} 后，下次需要重新登录。`, `Reconnect ${recruitmentProviderNames[confirmDisconnect]} the next time you need it.`)}</span>
        <button type="button" onClick={disconnect}>{t("确认断开", "Disconnect")}</button>
        <button type="button" onClick={() => setConfirmDisconnect(undefined)}>{t("取消", "Cancel")}</button>
      </div>}
      <section className="recruitment-accounts-web-frame" aria-label={t("官方登录区域", "Official sign-in area")}>
        <div className="recruitment-accounts-web-bar">
          <span><LockKeyhole size={14} aria-hidden="true" />{current ? recruitmentProviderNames[current] : t("招聘平台官方页面", "Official platform page")}</span>
          {selected && <div className="recruitment-accounts-controls recruitment-accounts-site-actions">
            <button type="button" disabled={busy} onClick={checkCurrent}><RefreshCw size={14} aria-hidden="true" />{t("检查登录状态", "Check sign-in")}</button>
            {!officialLogin && selected.pending && selected.state === "login_required" && <button type="button" disabled={busy}
              onClick={() => run(signal => show(selected.provider, signal, true))}><Link2 size={14} aria-hidden="true" />{t("打开官方登录页", "Open official sign-in")}</button>}
            {officialLogin && selected.pending && <button type="button" disabled={busy}
              onClick={() => run(signal => show(selected.provider, signal))}>{t("返回原搜索页", "Return to original page")}</button>}
            {selected.state !== "not_connected" && !confirmDisconnect && <button type="button" disabled={busy}
              onClick={() => setConfirmDisconnect(selected.provider)}>{t("断开本机连接", "Disconnect local session")}</button>}
          </div>}
        </div>
        <div ref={slot} className="recruitment-accounts-page" aria-label={current ? recruitmentProviderNames[current] : t("平台页面", "Platform page")}>
          {!current && <span>{t("选择平台打开原站，登录后可在这台设备上复用。", "Choose a platform to sign in and reuse the session on this device.")}</span>}
          {current && busy && <span role="status">{t("正在打开或检查原站页面…", "Opening or checking the platform page…")}</span>}
        </div>
      </section>
      <footer className="recruitment-accounts-footer">
        <span><ShieldCheck size={16} aria-hidden="true" />{savedCount ? t(`本机已保留 ${savedCount} 个平台的登录`, `${savedCount} platform sign-ins saved on this device`) : t("登录状态保留在此设备", "Sign-in stays on this device")}</span>
        <div className="recruitment-accounts-controls">
          {onContinue && <button type="button" disabled={busy} onClick={() => dismiss(onContinue)}>{t("继续待处理采集", "Resume pending collection")}</button>}
          {onCollect && <button type="button" className="recruitment-accounts-collect" disabled={busy || !eligible.length}
            onClick={() => dismiss(() => onCollect(eligible))}>{t("采集所选平台", "Collect from selected sites")}</button>}
        </div>
      </footer>
    </div>}
    {!hosted && error && !available && <div className="recruitment-accounts-controls">
      <p role="alert">{error}</p>
      {!overview && <button type="button" disabled={busy} onClick={() => run(async signal => apply(await requestRecruitmentAccounts({ action: "list" }, signal)))}>{t("重试", "Retry")}</button>}
    </div>}
  </AtlasSettingsDialog>;
}
