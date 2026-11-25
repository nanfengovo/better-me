/** @jsxRuntime automatic */
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { AtlasSettingsDialog } from "./AtlasSettingsDialog";
import { useUiPreferences } from "../../lib/ui-preferences";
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

function measurableBounds(element: HTMLDivElement | null): RecruitmentBounds | undefined {
  if (!element) return;
  const { x, y, width, height } = element.getBoundingClientRect();
  if (width < 20 || height < 20) return;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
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
  const [wizard, setWizard] = useState<RecruitmentProvider[]>([]);
  const [wizardActive, setWizardActive] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState<RecruitmentProvider>();
  const slot = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(false);
  const operation = useRef<AbortController | null>(null);
  const visibleProvider = useRef<RecruitmentProvider | undefined>(undefined);
  const openedBounds = useRef<string>("");
  const openedRequest = useRef<RecruitmentProvider | undefined>(undefined);
  const available = overview?.available;
  const accounts: RecruitmentAccount[] = recruitmentProviders.map(provider => overview?.accounts.find(entry => entry.provider === provider) ?? { provider, state: "not_connected" });
  const needsAttention = accounts.filter(entry => blocked?.includes(entry.provider) || entry.pending
    || entry.state === "login_required" || entry.state === "verification_required").map(entry => entry.provider);
  const connectQueue = accounts.filter(entry => entry.state !== "connected").map(entry => entry.provider);
  const selected = accounts.find(entry => entry.provider === current);
  const eligible = accounts.filter(entry => canCollectAccount(entry) && !blocked?.includes(entry.provider) && collectable.includes(entry.provider)).map(entry => entry.provider);
  const states: Record<RecruitmentAccount["state"], string> = {
    not_connected: t("未连接", "Not connected"),
    unchecked: t("未确认登录状态", "Sign-in unverified"),
    connected: t("已确认登录", "Signed in"),
    login_required: t("需要登录", "Sign-in required"),
    verification_required: t("需要验证", "Verification required"),
    unavailable: t("暂不可用", "Unavailable"),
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
    void requestRecruitmentAccounts({ action: "list" }, AbortSignal.any([abort.signal, AbortSignal.timeout(6_000)])).then(value => {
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
  }, [hide]);

  useLayoutEffect(() => {
    const content = slot.current;
    if (!current || !content || !available) return;
    const resize = () => {
      if (visibleProvider.current !== current || operation.current) return;
      const bounds = measurableBounds(content), key = JSON.stringify(bounds);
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
    resize();
    return () => { observer?.disconnect(); window.removeEventListener("resize", resize); };
  }, [current, available, busy, confirmDisconnect, wizard.length]);

  async function show(provider: RecruitmentProvider, signal: AbortSignal) {
    const bounds = measurableBounds(slot.current);
    if (!bounds) throw new Error("登录区域尚未准备好，请稍后重试。");
    const previous = visibleProvider.current;
    if (previous && previous !== provider) await hide(previous);
    signal.throwIfAborted();
    visibleProvider.current = provider;
    openedBounds.current = JSON.stringify(bounds);
    setCurrent(provider);
    try {
      apply(await requestRecruitmentAccounts({ action: "open", provider, bounds }, signal));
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

  const checkWizard = useEffectEvent(async (provider: RecruitmentProvider, signal: AbortSignal) => {
    if (operation.current || visibleProvider.current !== provider) return;
    const value = await requestRecruitmentAccounts({ action: "check", provider }, AbortSignal.any([signal, AbortSignal.timeout(6_000)]));
    if (signal.aborted || operation.current || visibleProvider.current !== provider) return;
    apply(value);
    const next = advanceAfterCheck(value, provider);
    if (next) run(signal => show(next, signal));
  });
  useEffect(() => {
    if (!wizardActive || !current || !available) return;
    const abort = new AbortController();
    let attempts = 0, timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try { await checkWizard(current, abort.signal); }
      catch { /* Passive reads do not replace the explicit check and its error. */ }
      if (!abort.signal.aborted && ++attempts < 30) timer = setTimeout(check, 2_000);
    };
    timer = setTimeout(check, 2_000);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [wizardActive, current, available]);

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
    closeLabel={t("关闭招聘账号", "Close recruitment accounts")} className="recruitment-accounts-dialog">
    {!overview && !error && <p role="status">{t("正在核对桌面招聘能力…", "Checking desktop recruitment support…")}</p>}
    {available === false && <LocalRecruitmentImport onReview={text => dismiss(() => onImportText(text))} />}
    {available && <div className="recruitment-accounts-layout">
      <div className="recruitment-accounts-providers" role="group" aria-label={t("招聘平台", "Recruitment platforms")}>
        {accounts.map(entry => <button type="button" key={entry.provider} aria-pressed={current === entry.provider}
          disabled={busy} onClick={() => choose(entry.provider)}>
          <strong>{recruitmentProviderNames[entry.provider]}</strong>
          <span data-state={entry.state}>{entry.pending && entry.state === "unchecked" ? t("有待继续的页面", "Page pending") : states[entry.state]}</span>
        </button>)}
      </div>
      <div className="recruitment-accounts-controls">
        <button type="button" disabled={busy || !connectQueue.length} onClick={startWizard}>{t("依次连接平台", "Connect platforms in order")}</button>
        {needsAttention.length > 0 && <button type="button" disabled={busy} onClick={() => choose(needsAttention[0]!)}>{t("处理待验证平台", "Review pending verification")}</button>}
        {current && <button type="button" disabled={busy} onClick={checkCurrent}>{t("检查登录状态", "Check sign-in")}</button>}
        {wizard.length > 0 && <button type="button" disabled={busy} onClick={proceed}>{t("下一平台", "Next platform")}</button>}
        {selected && selected.state !== "not_connected" && !confirmDisconnect && <button type="button" disabled={busy} onClick={() => setConfirmDisconnect(selected.provider)}>{t("断开本机连接", "Disconnect local session")}</button>}
      </div>
      {confirmDisconnect && <div className="recruitment-accounts-confirm" role="group" aria-label={t("确认断开", "Confirm disconnection")}>
        <span>{t(`断开 ${recruitmentProviderNames[confirmDisconnect]} 后，下次需要重新登录。`, `Reconnect ${recruitmentProviderNames[confirmDisconnect]} the next time you need it.`)}</span>
        <button type="button" onClick={disconnect}>{t("确认断开", "Disconnect")}</button>
        <button type="button" onClick={() => setConfirmDisconnect(undefined)}>{t("取消", "Cancel")}</button>
      </div>}
      <div ref={slot} className="recruitment-accounts-page" aria-label={current ? recruitmentProviderNames[current] : t("官方登录区域", "Official sign-in area")}>
        {!current && <span>{t("选择平台，在此打开官方登录页。", "Select a platform to open its official sign-in page here.")}</span>}
        {current && busy && <span role="status">{t("正在核对原站状态…", "Checking the platform page…")}</span>}
      </div>
      <footer className="recruitment-accounts-controls">
        {onContinue && <button type="button" disabled={busy} onClick={() => dismiss(onContinue)}>{t("继续待处理采集", "Resume pending collection")}</button>}
        {onCollect && <button type="button" className="recruitment-accounts-collect" disabled={busy || !eligible.length}
          onClick={() => dismiss(() => onCollect(eligible))}>{t("一键采集", "Collect jobs")}</button>}
        {!onCollect && <span>{t("填写岗位关键词并选择支持的地区后可采集。", "Enter a keyword and select a supported location to collect jobs.")}</span>}
      </footer>
    </div>}
    {error && <div className="recruitment-accounts-controls">
      <p role="alert">{error}</p>
      {!overview && <button type="button" disabled={busy} onClick={() => run(async signal => apply(await requestRecruitmentAccounts({ action: "list" }, signal)))}>{t("重试", "Retry")}</button>}
    </div>}
  </AtlasSettingsDialog>;
}
