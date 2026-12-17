/** @jsxRuntime automatic */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppWindow, ArrowUpRight, PanelRightOpen, X } from "lucide-react";
import { Button } from "../../design-system";
import { allowedJobUrl } from "../../lib/jd-source";
import { cancelJdBrowserStartRequest, closeJdBrowserSession, extractJdLink, focusJdBrowserSession, startJdBrowserSession } from "../../lib/jd-import";
import { JdBrowserStartCleanupError } from "../../lib/jd-errors";
import { jdBrowserCleanupTracker } from "../../lib/jd-browser-cleanup";
import { readRuntimeConnection } from "../../lib/runtime-connection";
import type { UiTranslator } from "../../lib/ui-preferences";
import "./AtlasOriginalPosting.css";

const nativePlatforms = new Set(["51JOB", "BOSS直聘", "猎聘", "智联招聘"]);

export function originalPostingUrl(input: string): URL | undefined {
  try {
    const url = new URL(input);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : undefined;
  } catch { return; }
}

function usesNativePreview(url: URL): boolean {
  if (!window.desktopApi || readRuntimeConnection()?.mode !== "desktop") return false;
  try { return nativePlatforms.has(allowedJobUrl(url.href).platform); }
  catch { return false; }
}

// The desktop service owns one active recruitment view per provider. On a
// rapid reopen, await only this component's exact release, not the old DOM.
let nativePreviewRelease = Promise.resolve();

function WindowPreviewBody({ href, t }: { href: string; t: UiTranslator }) {
  const slot = useRef<HTMLDivElement>(null);
  const resizeNow = useRef<() => void>(() => {});
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"loading" | "shown" | "failed">("loading");

  useEffect(() => {
    const element = slot.current;
    if (!element) return;
    setStatus("loading");
    const abort = new AbortController();
    const signal = abort.signal;
    const previousRelease = nativePreviewRelease;
    let release!: () => void;
    nativePreviewRelease = new Promise<void>(resolve => { release = resolve; });
    let session: Awaited<ReturnType<typeof startJdBrowserSession>> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;
    let dirty = false;
    let forced = false;
    let previous = "";
    async function closeOwned(id: string) {
      const key = `session:${id}`;
      const dispose = () => closeJdBrowserSession(id);
      try { await dispose(); jdBrowserCleanupTracker.confirm(key); }
      catch { jdBrowserCleanupTracker.record(key, dispose); }
    }
    async function place() {
      if (!session || signal.aborted || pending || !element?.isConnected) return;
      const force = forced;
      dirty = false;
      forced = false;
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const bounds = { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
      const signature = JSON.stringify(bounds);
      if (!force && previous === signature) return;
      pending = true;
      try {
        await focusJdBrowserSession(session, AbortSignal.any([signal, AbortSignal.timeout(5_000)]), bounds);
        if (!signal.aborted) { previous = signature; setStatus("shown"); }
      } catch {
        if (!signal.aborted) { previous = ""; setStatus("failed"); }
      } finally {
        pending = false;
        // A resize can finish while IPC still holds the previous rectangle.
        // Always commit the latest rectangle once that request completes.
        if (dirty && !signal.aborted) schedule();
      }
    }
    function schedule() {
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(() => void place(), 48);
    }
    resizeNow.current = () => { forced = true; if (pending) dirty = true; else void place(); };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    observer?.observe(element);
    window.addEventListener("resize", schedule);
    const start = (async () => {
      await previousRelease;
      if (signal.aborted) return;
      if (jdBrowserCleanupTracker.getSnapshot().pending > 0) await jdBrowserCleanupTracker.retry();
      if (signal.aborted) return;
      if (jdBrowserCleanupTracker.getSnapshot().pending > 0) { setStatus("failed"); return; }
      try {
        session = await startJdBrowserSession(href, AbortSignal.any([signal, AbortSignal.timeout(12_000)]), { preview: true });
        if (!signal.aborted) void place();
      } catch (problem) {
        if (problem instanceof JdBrowserStartCleanupError) {
          jdBrowserCleanupTracker.record(`start:${problem.requestId}`, () => cancelJdBrowserStartRequest(problem.input, problem.requestId, { preview: true }));
        }
        if (!signal.aborted) setStatus("failed");
      }
    })();
    return () => {
      resizeNow.current = () => {};
      abort.abort();
      clearTimeout(timer);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      // start() also waits for cancellation of an in-flight open, so a late
      // creation cannot take ownership away from the next modal.
      void start.then(() => session && closeOwned(session.sessionId)).finally(release);
    };
  }, [href, attempt]);

  return <>
    <div className="atlas-original-preview-native-status">
      <span role={status === "failed" ? "alert" : "status"}>{status === "loading" ? t("正在打开桌面内嵌浏览器…", "Opening the desktop browser…")
        : status === "shown" ? t("桌面内嵌浏览器 · 内容来自招聘网站", "Desktop browser · content from the recruiting site")
          : t("暂时无法显示原站。可以重试，或在浏览器中打开。", "The source could not be shown. Retry or open it in a browser.")}</span>
      {status === "shown" && <button type="button" onClick={() => resizeNow.current()}>{t("重新显示", "Show again")}</button>}
      {status === "failed" && <button type="button" onClick={() => setAttempt(value => value + 1)}>{t("重试预览", "Retry preview")}</button>}
    </div>
    <div className="atlas-original-preview-slot" ref={slot} data-native-preview-slot="" />
  </>;
}

// Publish the dialog and working close controls before starting the third-party
// renderer. If the user dismisses immediately, never start the frame request.
function WebPreviewBody({ href, t }: { href: string; t: UiTranslator }) {
  const [mountFrame, setMountFrame] = useState(false);
  useEffect(() => {
    let next = 0;
    const first = window.requestAnimationFrame(() => {
      next = window.requestAnimationFrame(() => setMountFrame(true));
    });
    return () => { window.cancelAnimationFrame(first); if (next) window.cancelAnimationFrame(next); };
  }, [href]);
  return <>
    <div role="note" className="atlas-original-preview-native-status">
      {t("网页是否能内嵌由源站决定。如果出现空白或拒绝连接，可选浏览器小窗或新标签页。", "The source controls embedding. If the pane is blank or the connection is blocked, open a browser window or tab.")}
    </div>
    {mountFrame
      ? <iframe className="atlas-original-preview-frame" title={t("招聘网站原始岗位页面", "Original job page from the recruiting site")}
          src={href} sandbox="allow-scripts" referrerPolicy="no-referrer" />
      : <div className="atlas-original-preview-slot" aria-hidden />}
  </>;
}

function eligiblePublicPosting(href: string) {
  try { return allowedJobUrl(href); } catch { return undefined; }
}

function PublicPostingExcerpt({ href, t }: { href: string; t: UiTranslator }) {
  const [state, setState] = useState<{ text?: string; error?: string }>({});
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const requested = eligiblePublicPosting(href);
    setState({});
    if (!requested) {
      setState({ error: t("此来源暂不支持读取公开正文。", "Public text reading is not available for this source.") });
      return;
    }
    void extractJdLink(href, signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.provenance.url !== requested.url || result.provenance.edited) {
        setState({ error: t("读到的页面与所选岗位不一致，未显示其正文。", "This page does not match the selected posting.") });
        return;
      }
      setState({ text: result.text });
    }).catch(() => {
      if (!controller.signal.aborted) setState({
        error: t("未能读取对应岗位的公开正文。请核对源站，可使用小窗或标签页。", "Could not read the matching public posting. Check it in a browser window or tab."),
      });
    });
    return () => controller.abort();
  }, [href, retry, t]);

  return <div className="atlas-original-preview-transcript">
    {state.text ? <>
      <p role="note">{t("从当前公开页面提取。保留已读取的文字，不是网页复刻，也不会覆盖本地记录。", "Extracted from the public page. This is captured text, not the webpage, and does not replace the local record.")}</p>
      <div className="atlas-original-preview-text">{state.text}</div>
    </> : state.error ? <>
      <p role="alert">{state.error}</p>
      <Button size="sm" variant="secondary" onClick={() => setRetry(value => value + 1)}>{t("重试读取", "Retry reading")}</Button>
    </> : <p role="status">{t("正在读取公开岗位正文…", "Reading the public posting…")}</p>}
  </div>;
}

function OriginalPreview({ url, label, title, t, onClose, popup }: {
  url: URL; label: string; title: string; t: UiTranslator; onClose: () => void; popup: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const native = usesNativePreview(url);
  const [reading, setReading] = useState(false);
  const readable = Boolean(eligiblePublicPosting(url.href));
  useLayoutEffect(() => {
    const value = dialog.current;
    if (!value) return;
    if (!value.open) value.showModal();
    return () => { if (value.open) value.close(); };
  }, []);

  return createPortal(
    <dialog className="atlas-original-preview" ref={dialog} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      onClick={event => { if (event.target === dialog.current) onClose(); }}>
      <div className="atlas-original-preview-inner">
        <header>
          <div>
            <h2 id={titleId}>{t("源岗位", "Original posting")} · {title}</h2>
            <span>{label} · {url.hostname}</span>
          </div>
          <div className="atlas-original-preview-actions">
            {readable && <Button size="sm" variant="secondary" onClick={() => setReading(value => !value)} aria-pressed={reading}>
              {reading ? t("返回源网页", "Back to source page") : t("读取公开正文", "Read public text")}
            </Button>}
            <Button size="sm" variant="secondary" onClick={popup}><AppWindow size={15} aria-hidden />{t("浏览器小窗", "Browser window")}</Button>
            <a href={url.href} target="_blank" rel="noopener noreferrer" className="atlas-original-open-tab">
              <ArrowUpRight size={15} aria-hidden />{t("新标签页", "New tab")}
            </a>
            <Button size="sm" variant="ghost" iconOnly onClick={onClose} aria-label={t("关闭原站预览", "Close source preview")} autoFocus>
              <X size={18} aria-hidden />
            </Button>
          </div>
        </header>
        {reading ? <PublicPostingExcerpt href={url.href} t={t} /> : native
          ? <WindowPreviewBody href={url.href} t={t} />
          : <WebPreviewBody href={url.href} t={t} />}
      </div>
    </dialog>,
    document.body,
  );
}

export function AtlasOriginalPosting({ source, label, title, active = true, t }: {
  source: string; label: string; title: string; active?: boolean; t: UiTranslator;
}) {
  const [shown, setShown] = useState(false);
  const opener = useRef<HTMLDivElement>(null);
  const url = originalPostingUrl(source);
  useEffect(() => { if (!active) setShown(false); }, [active]);
  if (!url) return null;
  const openPopup = () => { window.open(url.href, "_blank", "popup,width=980,height=760,noopener,noreferrer"); };
  const close = () => {
    setShown(false);
    window.requestAnimationFrame(() => opener.current?.querySelector("button")?.focus({ preventScroll: true }));
  };

  return <div className="atlas-original-posting" ref={opener}>
    <div className="atlas-original-posting-actions">
      <Button type="button" size="sm" variant="secondary" onClick={() => setShown(true)} aria-haspopup="dialog">
        <PanelRightOpen size={15} aria-hidden />{t("在此预览源岗位", "Preview source here")}
      </Button>
      <a className="atlas-job-detail-original" href={url.href} target="_blank" rel="noopener noreferrer" title={t("在新标签页打开岗位原文", "Open original posting in a new tab")}>
        {t("打开岗位原文", "Open original posting")}<ArrowUpRight size={15} aria-hidden />
      </a>
    </div>
    <small>{label} · {url.hostname}</small>
    {shown && active && <OriginalPreview url={url} label={label} title={title} t={t} popup={openPopup} onClose={close} />}
  </div>;
}
