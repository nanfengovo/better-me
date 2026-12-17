import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildPlatformSearchRequest, type PlatformSearchInput } from "@better-me/source-adapters/platform-search";
import { rebindPlatformDetailLocations } from "@better-me/source-adapters/platform-detail-locations";
import { JdExtractionError, type JdFailureCode } from "../src/lib/jd-errors";
import { allowedJobUrl, normalizeJobShare, readJdPublicationFields, type JdImportResult, type JobPlatform } from "../src/lib/jd-source";
import { isBrowserVerificationUrl, isObservedBrowserLogin, isObservedLiepinVerification, type BrowserPageLoad, VISIBLE_JOB_SNAPSHOT } from "./jd-browser";
import type { BrowserSessionInfo, BrowserSessionInspection } from "./jd-browser-session";
import { validateBrowserSnapshot, type BrowserSnapshot } from "./jd-browser-snapshot";
import { detailIdentity, extractPublicJobHtml, matchesJobUrl } from "./jd-extractor";
import { JD_LOGIN_PATH, JD_LOGIN_TITLE, JD_VERIFICATION_PATH, JD_VERIFICATION_TITLE } from "./jd-gate-patterns";
import { extractJobSearchCards, VISIBLE_JOB_SEARCH_SNAPSHOT, type JobSearchCaptureResult } from "./jd-search-capture";
import { isEmbeddedRecruitmentPlatform, matchesPlannedJobSearchUrl, type JobSessionBackend } from "./jd-session-router";
import { EMBEDDED_BOSS_CARD_LIMIT, embeddedBossSnapshot, type EmbeddedBossReader } from "./jd-embedded-boss";
import { getNetworkOperation } from "./network-proxy";

const Accounts = {
  "51job": { platform: "51JOB", login: "https://login.51job.com/", domain: "51job.com" },
  boss: { platform: "BOSS直聘", login: "https://www.zhipin.com/web/user/", domain: "zhipin.com" },
  liepin: { platform: "猎聘", login: "https://wow.liepin.com/t1012695/4410f519.html", domain: "liepin.com" },
  zhaopin: { platform: "智联招聘", login: "https://passport.zhaopin.com/login", domain: "zhaopin.com" },
} as const;
export const embeddedRecruitmentProviders = Object.keys(Accounts) as EmbeddedRecruitmentProvider[];
export type EmbeddedRecruitmentProvider = keyof typeof Accounts;
export type EmbeddedAccountAction = "open" | "open-login" | "check" | "hide" | "resize" | "disconnect";
export type EmbeddedAccountState = "not_connected" | "unchecked" | "connected" | "login_required" | "verification_required" | "unavailable";
export type EmbeddedAccountReceipt = { provider: EmbeddedRecruitmentProvider; state: EmbeddedAccountState; pending?: true; sessionSaved?: true };
export type EmbeddedViewBounds = { x: number; y: number; width: number; height: number };
export type EmbeddedRecruitmentRequest = (message: unknown, signal?: AbortSignal) => Promise<unknown>;

type Gate = "login_required" | "verification_required";
type ViewState = "loading" | "ready" | "blocked" | "failed";
type View = { id: string; owner: string; provider: EmbeddedRecruitmentProvider; url: string; purpose: "detail" | "search" | "account"; preview?: true; expires: number; lifetime: AbortController; busy: boolean; gate?: Gate; restoredAfterLogin?: true; closing?: Promise<void>; timer?: ReturnType<typeof setTimeout> };
type ViewSnapshot = { url: string; title: string; state: ViewState; loading: boolean; gate?: Gate; httpStatus?: number; snapshot?: unknown };
type ReadSample = {
  view: ViewSnapshot; checked?: BrowserSnapshot; oversized?: boolean; truncated?: boolean;
  bossListLoading?: boolean; bossListLoginRequired?: boolean; rateLimited?: boolean;
};
type AccountPresence = "opened" | "confirmed";
const SESSION_MS = 10 * 60_000;
const GATE_MS = 30 * 60_000;
const unknownLoad: BrowserPageLoad = { readyState: "unknown", content: "unknown", visibleFrames: 0 };

// A positive account observation contains only a boolean. Never read the
// login form, user name, cookies, storage, QR code, or navigation parameters.
export const ACCOUNT_SNAPSHOT = `(() => {
  const scopes='header,nav,[role="menu"],.user-nav,.user-menu,.account-menu,.user-info,.user-center';
  const visible=(el)=> {
    if(!el.getClientRects().length) return false;
    for(let node=el;node;node=node.parentElement) {
      const style=getComputedStyle(node);
      if(node.hidden||node.getAttribute('aria-hidden')==='true'||style.display==='none'||style.visibility==='hidden'||style.opacity==='0') return false;
    }
    return true;
  };
  const controls=document.querySelectorAll('a,button,[role="menuitem"]');
  const isLogout=el=>/^(?:退出(?:当前)?(?:账号|帐号|登录)|注销登录)$/.test(String(el.innerText||el.getAttribute('aria-label')||'').trim());
  const logout=controls.length<=2000&&Array.from(controls).some(el=>el.closest(scopes)&&visible(el)&&isLogout(el));
  const bossToolbar=location.hostname==='www.zhipin.com'&&document.querySelector('.user-nav');
  const hasBossLink=path=>Array.from(bossToolbar.querySelectorAll('a[href]')).some(link=>{
    try { const url=new URL(link.href); return url.origin===location.origin&&url.pathname===path&&visible(link); }
    catch { return false; }
  });
  const bossAccount=Boolean(bossToolbar&&Array.from(bossToolbar.querySelectorAll('.nav-figure img')).some(visible)
    &&hasBossLink('/web/geek/chat')&&hasBossLink('/web/geek/resume'));
  const signedIn=logout||bossAccount;
  return {signedIn};
})()`;

function failure(code: JdFailureCode, message: string, stage: "service" | "page" = "service") {
  return new JdExtractionError({ code, stage, message });
}

const expired = () => failure("browser_session_expired", "此嵌入岗位会话已结束，请重新打开。");
const busy = () => failure("browser_unavailable", "该招聘平台已有一项读取正在进行，请等待当前操作完成。");
const unsupported = () => failure("unsupported_page", "当前没有可核对的招聘页面内容，请在 BetterMe 内检查该平台页面后继续。", "page");
const pageTimeout = () => failure("timeout", "招聘页面尚未在限定时间内返回可核对内容。", "page");

function trustedPage(url: string, provider: EmbeddedRecruitmentProvider): URL | undefined {
  try {
    const source = new URL(url), domain = Accounts[provider].domain;
    if (source.protocol === "https:" && !source.username && !source.password && !source.port
      && (source.hostname === domain || source.hostname.endsWith(`.${domain}`))) return source;
  } catch { /* Not an official platform page. */ }
}

function observedGate(view: ViewSnapshot, provider: EmbeddedRecruitmentProvider, snapshot?: BrowserSnapshot): Gate | undefined {
  if (view.state === "failed" || view.state === "blocked") return;
  if (view.state === "loading" || view.loading) {
    // The desktop host clears httpStatus on main-frame navigation start and sets
    // it on commit. Until then getURL() may still describe the previous gate.
    return view.gate && view.httpStatus !== undefined && trustedPage(view.url, provider) ? view.gate : undefined;
  }
  if (view.gate) return view.gate;
  const source = trustedPage(view.url, provider), { platform, login } = Accounts[provider];
  if (!source) return;
  if (isBrowserVerificationUrl(view.url, platform) || isObservedLiepinVerification(snapshot?.html ?? "", view.url, platform)
    || JD_VERIFICATION_TITLE.test(view.title.trim()) || JD_VERIFICATION_PATH.test(source.pathname)) return "verification_required";
  const loginPage = new URL(login);
  if (source.origin === loginPage.origin && source.pathname.replace(/\/$/, "") === loginPage.pathname.replace(/\/$/, "")
    || JD_LOGIN_PATH.test(source.pathname) || JD_LOGIN_TITLE.test(view.title.trim())
    || (snapshot && isObservedBrowserLogin(snapshot.html, view.url, platform))) return "login_required";
  // Extractors recognize site-specific visible guest restrictions and WAF markers.
  if (snapshot?.gate) return snapshot.gate;
  if (snapshot?.html) {
    try { extractPublicJobHtml(snapshot.html, platform); }
    catch (error) {
      if (error instanceof JdExtractionError && (error.failure.code === "login_required" || error.failure.code === "verification_required")) return error.failure.code;
    }
  }
}

function snapshotEnvelope(raw: unknown): ViewSnapshot {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw unsupported();
  const value = raw as Record<string, unknown>;
  if (typeof value.url !== "string" || value.url.length > 16_384 || typeof value.title !== "string"
    || value.title.length > 4000 || typeof value.loading !== "boolean"
    || !["loading", "ready", "blocked", "failed"].includes(String(value.state))
    || (value.gate !== undefined && value.gate !== "login_required" && value.gate !== "verification_required")) throw unsupported();
  const httpStatus = typeof value.httpStatus === "number" && Number.isInteger(value.httpStatus)
    && value.httpStatus >= 100 && value.httpStatus <= 599 ? value.httpStatus : undefined;
  return { url: value.url, title: value.title, loading: value.loading, state: value.state as ViewState, snapshot: value.snapshot, gate: value.gate, httpStatus };
}

function httpFailure(view: ViewSnapshot): JdExtractionError | undefined {
  const status = view.httpStatus;
  if (status === undefined || status < 400) return;
  const code = status === 429 ? "rate_limited" : status === 401 || status === 403 ? "access_denied" : "unavailable";
  return new JdExtractionError({
    code, stage: "http", status, message: status === 429
      ? "招聘网站限制了本次读取频率，请等待后再操作。"
      : "招聘网站未成功返回页面内容，当前没有可核对的岗位。",
  });
}

function signedIn(view: ViewSnapshot, provider: EmbeddedRecruitmentProvider) {
  return view.state === "ready" && !view.loading && trustedPage(view.url, provider)
    && (view.snapshot as { signedIn?: unknown } | undefined)?.signedIn === true;
}

function gateError(gate: Gate) {
  return failure(gate, gate === "login_required"
    ? "招聘平台要求登录。请在 BetterMe 的招聘账号面板完成登录，再继续同一查询。"
    : "招聘平台要求完成访问验证。请在 BetterMe 的招聘账号面板处理后继续同一查询。", "page");
}

function providerFor(platform: JobPlatform) {
  return embeddedRecruitmentProviders.find(provider => Accounts[provider].platform === platform);
}

type EmbeddedOptions = {
  stateDirectory?: string;
  now?: () => number;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<unknown>;
  pollLimit?: number;
  routeProxy?: (url: URL) => Promise<string | null>;
};

export function createEmbeddedJobSessionBackend(request: EmbeddedRecruitmentRequest, options: EmbeddedOptions = {}) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
  const pollLimit = options.pollLimit ?? 25;
  const routeProxy = options.routeProxy ?? (async (url: URL) => (await getNetworkOperation()).routeFor(url).proxyUrl ?? null);
  const views = new Map<string, View>();
  const opening = new Map<string, Promise<View>>();
  const accountActions = new Set<string>();
  const accountVisibility = new Map<string, string>();
  const accountOpenIntent = new Map<string, object>();
  const localAccounts = new Map<string, AccountPresence>();
  let ending: Promise<void> | undefined;
  const keyFor = (owner: string, provider: EmbeddedRecruitmentProvider) => JSON.stringify([owner, provider]);
  const markerFor = (key: string) => options.stateDirectory ? join(options.stateDirectory, "recruitment-accounts", createHash("sha256").update(key).digest("hex")) : undefined;
  async function accountPresence(key: string): Promise<AccountPresence | undefined> {
    const local = localAccounts.get(key);
    if (local) return local;
    const marker = markerFor(key);
    if (!marker) return;
    const value = await readFile(marker, "utf8").catch(() => undefined);
    if (value === "opened\n" || value === "confirmed\n") return value === "confirmed\n" ? "confirmed" : "opened";
  }
  async function remember(key: string, presence: AccountPresence) {
    const previous = await accountPresence(key);
    if (previous === "confirmed" || previous === presence) return;
    // The marker records a past observation, never the current login or the credentials.
    const marker = markerFor(key);
    if (marker) {
      const temporary = `${marker}.${randomUUID()}.tmp`;
      await mkdir(join(options.stateDirectory!, "recruitment-accounts"), { recursive: true, mode: 0o700 });
      try {
        await writeFile(temporary, `${presence}\n`, { flag: "wx", mode: 0o600 });
        await rename(temporary, marker);
      } finally { await rm(temporary, { force: true }); }
    }
    localAccounts.set(key, presence);
  }
  const collect = (owner: string, provider: EmbeddedRecruitmentProvider, account = false) =>
    [...views.values()].find(view => view.owner === owner && view.provider === provider && (view.purpose === "account") === account && !view.lifetime.signal.aborted);
  const info = (view: View): BrowserSessionInfo => ({ sessionId: view.id, platform: Accounts[view.provider].platform, url: view.url, expiresAt: new Date(view.expires).toISOString() });

  const call = (message: unknown, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(7000);
    const operation = signal ? AbortSignal.any([signal, timeout]) : timeout;
    return request(message, operation).catch(error => {
      signal?.throwIfAborted();
      if (timeout.aborted) throw failure("timeout", "桌面招聘页暂未完成操作，请稍后重试。");
      if (error instanceof JdExtractionError) throw error;
      throw failure("browser_unavailable", "桌面招聘页暂不可用。请在 BetterMe 中检查该平台并重试。");
    });
  };

  function closeView(view: View): Promise<void> {
    if (view.closing) return view.closing;
    view.lifetime.abort(expired());
    clearTimeout(view.timer);
    const close = call({ op: "close", id: view.id }).then(() => {
      const key = keyFor(view.owner, view.provider);
      if (accountVisibility.get(key) === view.id) accountVisibility.delete(key);
      views.delete(view.id);
    }).finally(() => { view.closing = undefined; });
    view.closing = close;
    return close;
  }

  function arm(view: View, time: number) {
    clearTimeout(view.timer);
    view.expires = now() + time;
    view.timer = setTimeout(() => { void closeView(view).catch(() => undefined); }, time);
    view.timer.unref();
  }

  async function createView(owner: string, provider: EmbeddedRecruitmentProvider, url: string, purpose: View["purpose"], signal?: AbortSignal, preview?: true): Promise<View> {
    signal?.throwIfAborted();
    if (ending || views.size >= 32) throw busy();
    const view: View = { id: randomUUID(), owner, provider, url, purpose, preview, expires: 0, lifetime: new AbortController(), busy: true };
    views.set(view.id, view);
    arm(view, purpose === "account" ? GATE_MS : SESSION_MS);
    const operation = signal ? AbortSignal.any([signal, view.lifetime.signal]) : view.lifetime.signal;
    try {
      const proxyUrl = await routeProxy(new URL(url));
      operation.throwIfAborted();
      snapshotEnvelope(await call({
        op: "open", id: view.id, owner, platform: Accounts[provider].platform, url, proxyUrl,
        ...(purpose === "account" ? { interactive: true } : purpose === "search" ? { searchPage: true } : {}),
      }, operation));
      operation.throwIfAborted();
      return view;
    } catch (error) {
      await closeView(view).catch(() => undefined);
      throw error;
    } finally { view.busy = false; }
  }

  function owned(owner: string, id: string) {
    const view = views.get(id);
    if (!view || view.owner !== owner || view.purpose === "account" || view.lifetime.signal.aborted || view.expires <= now()) throw expired();
    return view;
  }

  async function sample(view: View, script: string, signal: AbortSignal): Promise<ReadSample> {
    const current = snapshotEnvelope(await call({ op: "snapshot", id: view.id, script }, signal));
    if (current.state !== "ready" || current.loading || current.snapshot === undefined) return { view: current };
    // The main process refuses results that crossed a navigation. Re-check its
    // independently reported URL with the existing browser snapshot validator.
    const position = { url: current.url, navigation: 0 };
    const validation = validateBrowserSnapshot(current.snapshot, position, position);
    const truncated = current.snapshot !== null && typeof current.snapshot === "object"
      && Object.prototype.hasOwnProperty.call(current.snapshot, "captureTruncated")
      && (current.snapshot as { captureTruncated?: unknown }).captureTruncated === true;
    const boss = view.provider === "boss" && view.purpose === "search" && validation.snapshot
      ? current.snapshot as Record<string, unknown> : undefined;
    return { view: current, checked: validation.snapshot, oversized: validation.state === "oversized", truncated,
      bossListLoading: boss?.bossListLoading === true, bossListLoginRequired: boss?.bossListLoginRequired === true,
      rateLimited: boss?.blockedReason === "rate_limited" };
  }

  async function use<T>(view: View, signal: AbortSignal | undefined, action: (operation: AbortSignal) => Promise<T>) {
    if (view.busy) throw busy();
    const operation = signal ? AbortSignal.any([signal, view.lifetime.signal]) : view.lifetime.signal;
    operation.throwIfAborted();
    view.busy = true;
    try {
      const result = await action(operation);
      operation.throwIfAborted();
      return result;
    } finally { view.busy = false; }
  }

  function setGate(view: View, gate: Gate) {
    if (view.gate !== gate) arm(view, GATE_MS);
    view.gate = gate;
  }

  function clearGate(view: View) {
    if (!view.gate) return;
    view.gate = undefined;
    arm(view, view.purpose === "account" ? GATE_MS : SESSION_MS);
  }

  async function restoreSearchAfterLogin(view: View, signal: AbortSignal) {
    if (view.gate !== "login_required" || view.restoredAfterLogin) return;
    const account = collect(view.owner, view.provider, true);
    if (!account || account.busy || accountActions.has(keyFor(view.owner, view.provider))) return;
    const accountSignal = AbortSignal.any([signal, account.lifetime.signal]);
    const accountPage = snapshotEnvelope(await call({ op: "snapshot", id: account.id, script: ACCOUNT_SNAPSHOT }, accountSignal));
    if (!signedIn(accountPage, view.provider) || observedGate(accountPage, view.provider) || httpFailure(accountPage)) return;
    const original = await sample(view, view.provider === "boss" ? embeddedBossSnapshot() : VISIBLE_JOB_SEARCH_SNAPSHOT, signal);
    if (original.view.state !== "ready" || original.view.loading || original.rateLimited || httpFailure(original.view)) return;
    const gate = observedGate(original.view, view.provider, original.checked);
    const listRequiresLogin = gate === undefined && original.checked && matchesPlannedJobSearchUrl(original.checked.url, view.url)
      && (original.bossListLoginRequired || extractJobSearchCards(original.checked, Accounts[view.provider].platform).status === "login_required");
    if (gate !== "login_required" && !listRequiresLogin) return;
    view.restoredAfterLogin = true;
    await call({ op: "restore-search", id: view.id }, signal);
  }

  function checkSample(view: View, observed: ReadSample) {
    if (observed.oversized) throw failure("unsupported_page", "招聘页面超出可安全核对的范围。", "page");
    const gate = observedGate(observed.view, view.provider, observed.checked);
    if (gate) {
      setGate(view, gate);
      throw gateError(gate);
    }
    if (observed.rateLimited) throw failure("rate_limited", "招聘网站限制了本次读取频率，请等待后再操作。", "page");
    const errorResponse = httpFailure(observed.view);
    if (errorResponse) throw errorResponse;
    if (observed.view.state === "blocked") throw failure("access_denied", "招聘网站要求在当前嵌入页面无法打开的地址继续，原页面已保留。", "page");
    if (observed.view.state === "failed") throw failure("network", "招聘平台主页面加载失败，请在 BetterMe 中核对。", "page");
  }

  async function readStable<T>(view: View, script: string, signal: AbortSignal,
    parse: (snapshot: BrowserSnapshot, truncated: boolean, observed: ReadSample) => T, coldStartMs = 0,
  ): Promise<T> {
    let operation = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    const pollMs = 400;
    const coldStart = coldStartMs > 0 && AbortSignal.any([signal, AbortSignal.timeout(coldStartMs)]);
    let attempts = pollLimit;
    let previous: string | undefined, last: T | undefined, problem = unsupported();
    try {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const observed = await sample(view, script, operation);
        checkSample(view, observed);
        // Only extend a list read while the host or the initial BOSS shell reports loading.
        // Give newly rendered cards two stable samples without extending the deadline.
        const listLoading = view.purpose === "search" && (observed.view.loading || observed.view.state === "loading" || observed.bossListLoading);
        if (coldStart && listLoading) {
          operation = coldStart;
          attempts = Math.min(Math.ceil(coldStartMs / pollMs), Math.max(attempts, attempt + 3));
        }
        if (observed.checked) {
          try {
            const parsed = parse(observed.checked, observed.truncated ?? false, observed);
            const identity = JSON.stringify([observed.checked.url, parsed]);
            if (identity === previous && !(parsed && typeof parsed === "object" && "status" in parsed && parsed.status === "unknown_layout")) {
              clearGate(view);
              return parsed;
            }
            previous = identity;
            last = parsed;
          } catch (error) {
            if (!(error instanceof JdExtractionError) || error.failure.code !== "unsupported_page") throw error;
            previous = undefined;
            last = undefined;
            problem = error;
          }
        } else { previous = undefined; last = undefined; }
        if (attempt < attempts - 1) await sleep(pollMs, operation);
        else if (listLoading) throw pageTimeout();
      }
    } catch (error) {
      signal.throwIfAborted();
      if (operation.aborted) throw pageTimeout();
      throw error;
    }
    if (last && typeof last === "object" && "status" in last && last.status === "unknown_layout") return last;
    throw problem;
  }

  function readSearchPage(view: View, signal: AbortSignal, seenBossJobIds?: ReadonlySet<string>, firstBossList = false) {
    const script = seenBossJobIds ? embeddedBossSnapshot() : VISIBLE_JOB_SEARCH_SNAPSHOT;
    return readStable(view, script, signal, (snapshot, captureTruncated, observed) => {
      if (!matchesPlannedJobSearchUrl(snapshot.url, view.url)) throw failure("job_mismatch", "当前页面与原搜索的关键词或地区不一致。", "page");
      const limit = seenBossJobIds ? Math.min(50, EMBEDDED_BOSS_CARD_LIMIT - seenBossJobIds.size) : undefined;
      const result = extractJobSearchCards({ ...snapshot, captureTruncated }, Accounts[view.provider].platform, { seenBossJobIds, limit });
      if (result.status === "login_required" || result.status === "verification_required") {
        setGate(view, result.status);
        throw gateError(result.status);
      }
      if (observed.bossListLoginRequired && result.status !== "ready") {
        setGate(view, "login_required");
        throw gateError("login_required");
      }
      return { ...result, ...(observed.bossListLoginRequired ? { bossListLoginRequired: true } : {}) };
    }, firstBossList ? 90_000 : view.provider !== "boss" ? 45_000 : 0);
  }

  async function startValidated(owner: string, platform: JobPlatform, url: string, purpose: "detail" | "search", signal?: AbortSignal, preview?: true) {
    if (!isEmbeddedRecruitmentPlatform(platform)) throw failure("browser_unavailable", "该平台当前没有桌面内嵌读取能力。");
    const provider = providerFor(platform)!;
    const key = keyFor(owner, provider);
    if (accountActions.has(key) || opening.has(key) || ending) throw busy();
    const active = collect(owner, provider);
    if (active && (active.busy || active.preview || preview)) throw busy();
    if (active && (active.url !== url || active.purpose !== purpose)) throw busy();
    const pending = (async () => {
      if (active && active.expires > now()) {
        if (!active.gate) return active;
        const operation = signal ? AbortSignal.any([signal, active.lifetime.signal]) : active.lifetime.signal;
        const current = snapshotEnvelope(await call({ op: "snapshot", id: active.id, script: ACCOUNT_SNAPSHOT }, operation));
        const atPlannedPage = purpose === "search" ? matchesPlannedJobSearchUrl(current.url, url)
          : matchesJobUrl(current.url, new URL(url), platform);
        // Clicking Collect again is a user-initiated resume. Keep a current
        // gate untouched, or reopen the exact plan after verified sign-in
        // redirected the owned view to the provider's account landing page.
        if (atPlannedPage || current.state !== "ready" || observedGate(current, provider) || httpFailure(current)
          || !trustedPage(current.url, provider)) return active;
        if (active.gate === "login_required" && (current.snapshot as { signedIn?: boolean } | undefined)?.signedIn !== true) return active;
        await closeView(active);
      } else if (active) await closeView(active);
      const ended = [...views.values()].filter(view => view.owner === owner && view.provider === provider && view.lifetime.signal.aborted);
      await Promise.all(ended.map(closeView));
      return createView(owner, provider, url, purpose, signal, preview);
    })();
    opening.set(key, pending);
    try { return info(await pending); }
    finally { opening.delete(key); }
  }

  type EmbeddedBackend = JobSessionBackend & EmbeddedBossReader & {
    account(owner: string, provider: EmbeddedRecruitmentProvider, action: EmbeddedAccountAction, bounds?: EmbeddedViewBounds, signal?: AbortSignal): Promise<EmbeddedAccountReceipt>;
  };
  const backend: EmbeddedBackend & Required<Pick<JobSessionBackend, "startSearch" | "readSearch">> = {
    async start(owner: string, input: string, signal?: AbortSignal, preview?: true) {
      let source: ReturnType<typeof normalizeJobShare>;
      try { source = normalizeJobShare(input); }
      catch { throw failure("invalid_link", "请提供具体招聘岗位的官方链接。"); }
      if (!detailIdentity(new URL(source.url), source.platform)) throw failure("invalid_link", "链接无法确认属于单个招聘岗位。");
      return startValidated(owner, source.platform, source.url, "detail", signal, preview);
    },
    async startSearch(owner: string, input: PlatformSearchInput, signal?: AbortSignal) {
      let plan: ReturnType<typeof buildPlatformSearchRequest>;
      try { plan = buildPlatformSearchRequest(input); }
      catch { throw failure("invalid_link", "平台搜索条件无效，请使用已核对的地区和关键词。"); }
      return startValidated(owner, plan.platform, plan.url, "search", signal);
    },
    async read(owner: string, id: string, signal?: AbortSignal): Promise<JdImportResult> {
      const view = owned(owner, id), { platform } = Accounts[view.provider];
      if (view.purpose !== "detail") throw failure("unsupported_page", "搜索卡片不能作为完整岗位正文。");
      const capturedAt = new Date(now()).toISOString();
      return use(view, signal, operation => readStable(view, VISIBLE_JOB_SNAPSHOT, operation, snapshot => {
        if (!matchesJobUrl(snapshot.url, new URL(view.url), platform)) throw failure("job_mismatch", "当前页面与原岗位身份不一致。", "page");
        const final = allowedJobUrl(snapshot.url);
        const result = extractPublicJobHtml(snapshot.html, platform, final.url, { requireVisibleDescription: true, capturedAt });
        if (result.text.length > 120_000) throw unsupported();
        const detailLocations = rebindPlatformDetailLocations(result.detailLocations, view.url, capturedAt);
        const { detailLocations: _unbound, ...content } = result;
        return {
          ...content, ...(detailLocations ? { detailLocations } : {}), method: `桌面内嵌 · ${result.method}`,
          provenance: { kind: "link" as const, platform, url: view.url, observedAt: capturedAt, title: result.title, ...readJdPublicationFields(result) },
        };
      }));
    },
    async readSearch(owner: string, id: string, signal?: AbortSignal, resumeAfterLogin?: true): Promise<JobSearchCaptureResult> {
      const view = owned(owner, id);
      if (view.purpose !== "search") throw failure("unsupported_page", "单个岗位详情不能作为搜索列表读取。");
      return use(view, signal, async operation => {
        if (resumeAfterLogin) await restoreSearchAfterLogin(view, operation);
        return readSearchPage(view, operation);
      });
    },
    async withBossList(owner, id, signal, collectList) {
      const view = owned(owner, id);
      if (view.purpose !== "search" || view.provider !== "boss") throw unsupported();
      return use(view, signal, async operation => {
        await restoreSearchAfterLogin(view, operation);
        let first = true;
        let previous: string | undefined;
        await collectList({
          async read(seen) {
            const page = await readSearchPage(view, operation, seen, first);
            first = false;
            if (page.bossListLoginRequired) setGate(view, "login_required");
            previous = page.status === "ready" && !page.bossListLoginRequired ? page.url : undefined;
            return page;
          },
          async advance() {
            if (!previous || !matchesPlannedJobSearchUrl(previous, view.url)) throw unsupported();
            const observed = await sample(view, embeddedBossSnapshot(previous), operation);
            previous = undefined;
            checkSample(view, observed);
            if (!observed.checked || !matchesPlannedJobSearchUrl(observed.checked.url, view.url)) throw unsupported();
            return (observed.view.snapshot as { advanced?: unknown }).advanced === true;
          },
        });
      });
    },
    async inspect(owner: string, id: string, signal?: AbortSignal): Promise<BrowserSessionInspection> {
      const view = owned(owner, id), { platform } = Accounts[view.provider];
      return use(view, signal, async operation => {
        const result = await sample(view, VISIBLE_JOB_SNAPSHOT, operation);
        const snapshotState = result.oversized ? "oversized" : result.checked ? "ready" : result.view.loading ? "navigation_in_progress" : "failed";
        const gate = observedGate(result.view, view.provider, result.checked);
        if (gate) setGate(view, gate);
        let pageState: BrowserSessionInspection["pageState"] = "unknown";
        if (result.checked?.url === "about:blank") pageState = "blank";
        else if (snapshotState === "ready" && gate) pageState = "platform_intermediate";
        else if (!httpFailure(result.view) && view.purpose === "detail" && result.checked && matchesJobUrl(result.checked.url, new URL(view.url), platform)) {
          try {
            extractPublicJobHtml(result.checked.html, platform, result.checked.url, { requireVisibleDescription: true });
            pageState = "original_job";
          } catch { /* A matching URL alone is not proof of a complete JD. */ }
        }
        return {
          pageState, snapshotState, pageLoad: result.checked?.pageLoad ?? unknownLoad,
          ...(gate ? snapshotState === "ready" ? { gate } : { navigationGate: gate } : {}),
          resources: [], mainDocument: result.view.httpStatus === undefined
            ? { state: result.view.state === "failed" ? "failed" : result.view.loading ? "pending" : "unknown" }
            : { state: "response", status: result.view.httpStatus },
          truncated: false, blockedPopups: 0, blockedSockets: 0, scriptErrors: 0, scriptErrorsCollected: false,
        };
      });
    },
    async focus(owner: string, id: string, signal?: AbortSignal, bounds?: EmbeddedViewBounds) {
      const view = owned(owner, id);
      if (bounds && view.purpose !== "detail") throw failure("unsupported_page", "只有原岗位详情可以在当前窗口预览。");
      await call({ op: "show", id: view.id, ...(bounds ? { bounds } : {}) }, signal);
      return { activationRequested: true as const };
    },
    async extend(owner: string, id: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const view = owned(owner, id);
      arm(view, view.gate ? GATE_MS : SESSION_MS);
      return info(view);
    },
    async close(owner: string, id: string) {
      const view = views.get(id);
      if (!view || view.owner !== owner || view.purpose === "account") throw expired();
      await closeView(view);
      return { closed: true as const };
    },
    closeAll() {
      if (ending) return ending;
      const pending = (async () => {
        for (const view of views.values()) view.lifetime.abort(expired());
        await Promise.allSettled(opening.values());
        await call({ op: "close-all" });
        for (const view of views.values()) clearTimeout(view.timer);
        views.clear();
        accountVisibility.clear();
        accountOpenIntent.clear();
      })().finally(() => { ending = undefined; });
      ending = pending;
      return pending;
    },
    stopBrowser(): Promise<void> { return backend.closeAll(); },
    async retryEnded(owner: string) {
      await Promise.all([...views.values()].filter(view => view.owner === owner && view.lifetime.signal.aborted).map(closeView));
    },
    owns: (id: string) => views.has(id),
    isActive: (owner: string, id: string) => {
      const view = views.get(id);
      return view?.owner === owner && !view.lifetime.signal.aborted && view.expires > now();
    },
    hasSession: () => [...views.values()].some(view => view.purpose !== "account"),
    async account(owner: string, provider: EmbeddedRecruitmentProvider, action: EmbeddedAccountAction, bounds?: EmbeddedViewBounds, signal?: AbortSignal): Promise<EmbeddedAccountReceipt> {
      signal?.throwIfAborted();
      if (!Object.hasOwn(Accounts, provider)) throw failure("invalid_link", "未识别该招聘来源。");
      const key = keyFor(owner, provider);
      const pending = collect(owner, provider);
      const paused = pending?.gate ? pending : undefined;
      let account = collect(owner, provider, true);
      const shown = accountVisibility.get(key);
      const currentView = shown ? [account, paused].find(view => view?.id === shown) : undefined;
      const open = action === "open" || action === "open-login";
      let target = action === "open-login" ? account : action === "open" ? paused ?? account : currentView ?? paused ?? account;
      const receipt = async (state?: EmbeddedAccountState): Promise<EmbeddedAccountReceipt> => {
        const presence = await accountPresence(key);
        return {
          provider, state: state ?? (presence ? "unchecked" : "not_connected"),
          ...(paused ? { pending: true } : {}), ...(presence === "confirmed" ? { sessionSaved: true } : {}),
        };
      };
      if (action === "hide" || action === "resize") {
        if (action === "hide") accountOpenIntent.delete(key);
        if (shown) {
          if (action === "hide") accountVisibility.delete(key);
          await call({ op: action, id: shown, ...(bounds ? { bounds } : {}) }, signal);
        }
        if (action === "resize" || !shown) return receipt(target?.gate);
      }
      if (action === "check" || action === "hide") {
        if (!target || target.busy || accountActions.has(key)) return receipt(target?.gate);
      }
      if (accountActions.has(key)) throw busy();
      accountActions.add(key);
      const intent = {};
      if (open) accountOpenIntent.set(key, intent);
      try {
        if (action === "disconnect") {
          if (pending?.busy || opening.has(key)) throw busy();
          for (const view of [pending, account]) if (view) await closeView(view);
          await call({ op: "disconnect", owner, platform: Accounts[provider].platform }, signal);
          const marker = markerFor(key);
          if (marker) await rm(marker, { force: true });
          localAccounts.delete(key);
          return { provider, state: "not_connected" };
        }
        if (open) {
          if (!target) {
            account = await createView(owner, provider, Accounts[provider].login, "account", signal);
            target = account;
          }
          await remember(key, "opened");
          if (accountOpenIntent.get(key) === intent) {
            accountVisibility.set(key, target.id);
            await call({ op: "show", id: target.id, ...(bounds ? { bounds } : {}) }, signal);
          }
        }
        if (!target) return receipt();
        const operation = signal ? AbortSignal.any([signal, target.lifetime.signal]) : target.lifetime.signal;
        const current = snapshotEnvelope(await call({ op: "snapshot", id: target.id, script: ACCOUNT_SNAPSHOT }, operation));
        let gate = observedGate(current, provider);
        if (!gate && target.gate && current.state === "ready" && trustedPage(current.url, provider)) {
          const observed = await sample(target, target.purpose === "search" ? VISIBLE_JOB_SEARCH_SNAPSHOT : VISIBLE_JOB_SNAPSHOT, operation);
          gate = observedGate(observed.view, provider, observed.checked);
        }
        let state: EmbeddedAccountState;
        if (gate) {
          setGate(target, gate);
          state = gate;
        } else if (httpFailure(current) || current.state === "failed" || current.state === "blocked") state = "unavailable";
        else if (signedIn(current, provider)) {
          state = "connected";
          await remember(key, "confirmed");
        } else state = current.state === "ready" && trustedPage(current.url, provider) ? "unchecked" : target.gate ?? "unchecked";
        return receipt(state);
      } finally {
        if (accountOpenIntent.get(key) === intent) accountOpenIntent.delete(key);
        accountActions.delete(key);
      }
    },
  };
  return backend;
}
