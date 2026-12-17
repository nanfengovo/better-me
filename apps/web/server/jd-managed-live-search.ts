import { randomUUID } from "node:crypto";
import type { PlatformSearchProvider } from "@better-me/source-adapters";
import type { JobPlatform } from "../src/lib/jd-source";
import { allowedBrowserResource, persistentJobBrowser } from "./jd-browser";
import { captureProviderViaNativeCdp } from "./jd-live-cdp-capture";
import { nativeUnavailable, type CdpObject, type NativeCdp, type NativeCdpEvent } from "./jd-native-cdp";
import { createLiveBatchCoverage, liveBatchCardBudget, liveBatchProviderPageBudget, type LiveBatchProviderProgress, type LiveBatchProviderResult, type LiveBatchSearchInput } from "./jd-live-search-cards";
import { matchesPlannedJobSearchUrl } from "./jd-session-router";
import type { PersistentJobPageLease } from "./jd-persistent-browser";
import type { NetworkOperation } from "./network-proxy";
import type { retainHarvestDiagnostic } from "./jd-harvest-diagnostics";
import type { HarvestVisualRecovery } from "./jd-harvest-visual";

type ManagedPlan = { provider: PlatformSearchProvider; platform: JobPlatform; url: string };
type GateStatus = Extract<LiveBatchProviderResult["status"], "login_required" | "verification_required">;
type Holding = { page: PersistentJobPageLease; owner: string; url: string; proxyUrl?: string; status: GateStatus; busy: boolean };
type ManagedRun = { owner: string; controller: AbortController; drained: Promise<void> };
const heldGates = new Map<JobPlatform, Holding>();
const activePlatforms = new Set<JobPlatform>();
const managedRuns = new Map<string, ManagedRun>();
const pendingCleanup = new Map<string, { owner: string; pages: Set<PersistentJobPageLease> }>();
const approvedMethods = new Set([
  "Page.enable", "Page.navigate", "Page.getFrameTree", "Page.stopLoading", "Page.captureScreenshot",
  "Network.enable", "Runtime.evaluate", "DOMSnapshot.captureSnapshot", "Input.dispatchMouseEvent",
]);
const observedEvents = ["Network.requestWillBeSent", "Network.loadingFinished", "Network.loadingFailed", "Network.responseReceived"] as const;

/** Bind a Playwright-created session to its one leased page. No browser-level CDP address is used. */
async function pageConnection(leased: PersistentJobPageLease, plan: ManagedPlan, background: boolean, signal?: AbortSignal) {
  const session = await leased.context.newCDPSession(leased.page);
  const targetId = randomUUID(), sessionId = randomUUID();
  let closed = false, attached = false;
  const listeners = new Set<(event: NativeCdpEvent) => void>();
  for (const method of observedEvents) session.on(method, (params: CdpObject) => {
    if (closed || !attached) return;
    for (const listener of listeners) listener({ method, params, sessionId });
  });
  async function detach() {
    if (closed) return;
    closed = true;
    listeners.clear();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([session.detach().catch(() => undefined), new Promise<void>(resolve => { timeout = setTimeout(resolve, 1_500); })]);
    } finally { clearTimeout(timeout); }
  }
  async function scopedCommand<T>(method: string, params: CdpObject, timeoutMs: number) {
    signal?.throwIfAborted();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const bound = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(nativeUnavailable("此岗位页的浏览器操作超时。")), timeoutMs);
      abort = () => reject(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
    const send = session.send.bind(session) as (command: string, parameters: CdpObject) => Promise<T>;
    try { return await Promise.race([send(method, params), bound]); }
    finally { clearTimeout(timer); if (abort) signal?.removeEventListener("abort", abort); }
  }
  const cdp: NativeCdp = {
    get connected() { return !closed && !leased.page.isClosed(); },
    close() { void detach(); },
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async send<T>(method: string, params: CdpObject = {}, scope?: string, timeoutMs = 5000): Promise<T> {
      if (method === "Target.detachFromTarget" && params.sessionId === sessionId) { await detach(); return {} as T; }
      if (!cdp.connected) throw nativeUnavailable();
      if (method === "Target.attachToTarget" && params.targetId === targetId && !attached) {
        attached = true;
        return { sessionId } as T;
      }
      if (method === "Target.activateTarget" && params.targetId === targetId && attached && !background) {
        signal?.throwIfAborted();
        await leased.page.bringToFront();
        return {} as T;
      }
      if (!attached || scope !== sessionId || !approvedMethods.has(method)) throw nativeUnavailable("批量搜索只能操作本轮标签对应的岗位页。");
      if (method === "Page.navigate" && (typeof params.url !== "string" || !matchesPlannedJobSearchUrl(params.url, plan.url)
        || !allowedBrowserResource(params.url, plan.platform))) throw nativeUnavailable("页面导航已离开本轮关键词或地区范围。");
      return scopedCommand<T>(method, params, timeoutMs);
    },
  };
  return { cdp, targetId, detach };
}

async function releaseManagedPage(page: PersistentJobPageLease, id: string | undefined, owner: string) {
  try { await page.release(); }
  catch (error) {
    if (id) {
      const cleanup = pendingCleanup.get(id) ?? { owner, pages: new Set<PersistentJobPageLease>() };
      if (cleanup.owner === owner) {
        cleanup.pages.add(page);
        pendingCleanup.set(id, cleanup);
      }
    }
    throw error;
  }
}

export type ManagedLiveSearchDependencies = { acquire?: typeof persistentJobBrowser.acquirePage; retainDiagnostic?: typeof retainHarvestDiagnostic };

export async function captureManagedLiveSearch(
  plan: ManagedPlan, input: LiveBatchSearchInput, operation: NetworkOperation, owner: string, signal?: AbortSignal,
  onProgress?: (progress: LiveBatchProviderProgress) => void | Promise<void>,
  visualRecovery?: HarvestVisualRecovery, dependencies: ManagedLiveSearchDependencies = {},
): Promise<LiveBatchProviderResult> {
  if (activePlatforms.has(plan.platform)) throw nativeUnavailable("该平台已有批量搜索页正在读取。");
  activePlatforms.add(plan.platform);
  try { return await captureOwnedSearch(plan, input, operation, owner, signal, onProgress, visualRecovery, dependencies); }
  finally { activePlatforms.delete(plan.platform); }
}

async function captureOwnedSearch(
  plan: ManagedPlan, input: LiveBatchSearchInput, operation: NetworkOperation, owner: string, signal: AbortSignal | undefined,
  onProgress: ((progress: LiveBatchProviderProgress) => void | Promise<void>) | undefined,
  visualRecovery: HarvestVisualRecovery | undefined, dependencies: ManagedLiveSearchDependencies,
): Promise<LiveBatchProviderResult> {
  const background = input.browserMode === "managed-background";
  let prior = heldGates.get(plan.platform);
  if (prior?.page.page.isClosed()) { heldGates.delete(plan.platform); prior = undefined; }
  if (prior && prior.owner !== owner) throw nativeUnavailable("该平台已有其他工作台正在处理登录或验证。");
  if (background && prior) throw nativeUnavailable("该平台已有招聘窗口等待登录或验证。请完成或关闭原窗口后再后台采集。");
  const proxyUrl = operation.routeFor(new URL(plan.url)).proxyUrl;
  const usablePrior = prior?.owner === owner && !prior.busy && prior.url === plan.url ? prior : undefined;
  if (usablePrior && usablePrior.proxyUrl !== proxyUrl) throw nativeUnavailable("该招聘窗口的网络设置已变化，请先关闭原平台窗口。");
  if (prior && !usablePrior && prior.owner === owner) {
    return { provider: plan.provider, platform: plan.platform, pageUrl: plan.url, status: prior.status, cards: [], rawCardCount: 0,
      warnings: ["请继续处理当前平台的人工登录或验证，然后重新读取原搜索页。"],
      coverage: createLiveBatchCoverage({ pageLimit: liveBatchProviderPageBudget(plan.provider, input.depth, input.maxPages),
        cardLimit: liveBatchCardBudget(input.depth), stopReason: "gate" }),
    };
  }
  if (usablePrior) usablePrior.busy = true;
  let page = usablePrior?.page;
  if (!page) {
    const tasks: Promise<unknown>[] = [];
    let lateLease: PersistentJobPageLease | undefined;
    try {
      page = await (dependencies.acquire ?? persistentJobBrowser.acquirePage)(plan.platform, operation, {
        signal, targetUrl: plan.url, ...(background ? { background: true } : {}),
        acquisition: {
          pending: task => { tasks.push(task); },
          acquired: lease => { lateLease = lease; },
          released: lease => { if (lateLease === lease) lateLease = undefined; },
        },
      });
    } catch (error) {
      await Promise.allSettled(tasks);
      if (lateLease) await releaseManagedPage(lateLease, input.collectionSessionId, owner);
      throw error;
    }
  }
  let hold = Boolean(usablePrior);
  let connection: Awaited<ReturnType<typeof pageConnection>> | undefined;
  try {
    signal?.throwIfAborted();
    connection = await pageConnection(page, plan, background, signal);
    const result = await captureProviderViaNativeCdp(connection.cdp, plan, [], input.keyword, signal,
      background || plan.provider === "zhaopin" ? 0 : input.interactiveWaitMs, input.depth, input.maxPages, async () => false, onProgress, dependencies.retainDiagnostic, {
        async acquire(active, provider, url) {
          if (active !== connection?.cdp || provider !== plan.provider || url !== plan.url) throw nativeUnavailable();
          return { targetId: connection.targetId, resumeCurrent: Boolean(usablePrior), observeOwnedUrl() {}, async release(_reusable, preserve) { hold = !background && Boolean(preserve); } };
        },
      }, plan.provider === "zhaopin" ? undefined : visualRecovery);
    const gate = result.status === "login_required" || result.status === "verification_required" ? result.status
      : result.coverage.stopReason !== "gate" ? undefined
      : result.coverage.failureKind === "login" ? "login_required"
      : result.coverage.failureKind === "verification" ? "verification_required" : undefined;
    if (background && gate) {
      result.warnings.push("后台采集已暂停。请由本人处理平台登录或访问验证后重试。");
    } else if (hold && gate && (!prior || usablePrior)) {
      heldGates.set(plan.platform, { page, owner, url: plan.url, proxyUrl, status: gate, busy: false });
      result.warnings.push("请在招聘专用浏览器完成登录或验证，返回原搜索页后继续。");
    } else if (!usablePrior || !hold) {
      hold = false;
    }
    return result;
  } finally {
    await connection?.detach();
    if (usablePrior) usablePrior.busy = false;
    if (!hold) {
      if (heldGates.get(plan.platform)?.page === page) heldGates.delete(plan.platform);
      await releaseManagedPage(page, input.collectionSessionId, owner);
    }
  }
}

export async function focusManagedLiveSearchGate(owner: string): Promise<boolean> {
  for (const [platform, held] of heldGates) {
    if (held.page.page.isClosed()) { heldGates.delete(platform); continue; }
    if (held.owner !== owner || !allowedBrowserResource(held.page.page.url(), platform)) continue;
    try { await held.page.page.bringToFront(); return true; }
    catch { return false; }
  }
  return false;
}

/** Explicit release cancels this collection's work, then awaits its tagged leases. */
export async function runManagedLiveSearch<T>(
  id: string | undefined, owner: string, signal: AbortSignal | undefined, run: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  if (!id) return run(signal);
  const existing = managedRuns.get(id);
  if (existing) throw nativeUnavailable(existing.owner === owner ? "本轮采集仍在读取或结束。" : "采集后台页不属于当前工作台。");
  if (pendingCleanup.has(id)) throw nativeUnavailable("上次采集页面仍待确认关闭，请先清理本轮后台页。");
  if (new Set([...managedRuns.keys(), ...pendingCleanup.keys()]).size >= 8) throw nativeUnavailable("后台采集会话已达上限，请等待现有采集收尾。");
  const controller = new AbortController();
  let done: () => void = () => {};
  const drained = new Promise<void>(resolve => { done = resolve; });
  managedRuns.set(id, { owner, controller, drained });
  try { return await run(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal); }
  finally { managedRuns.delete(id); done(); }
}

export async function releaseManagedLiveSearch(id: string, owner: string): Promise<boolean> {
  const active = managedRuns.get(id), saved = pendingCleanup.get(id);
  if (active && active.owner !== owner || saved && saved.owner !== owner) return false;
  active?.controller.abort(new DOMException("本轮采集已结束。", "AbortError"));
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const cleanup = async () => {
    await active?.drained;
    const pending = pendingCleanup.get(id);
    if (!pending) return true;
    if (pending.owner !== owner) return false;
    await Promise.allSettled([...pending.pages].map(async page => {
      await page.release();
      pending.pages.delete(page);
    }));
    if (pending.pages.size) return false;
    if (pendingCleanup.get(id) === pending) pendingCleanup.delete(id);
    return true;
  };
  try { return await Promise.race([cleanup(), new Promise<false>(resolve => { timeout = setTimeout(() => resolve(false), 4_000); })]); }
  finally { clearTimeout(timeout); }
}
