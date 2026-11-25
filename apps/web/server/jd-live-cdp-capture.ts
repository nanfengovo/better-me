import {
  reviewedCardIdentity,
  reviewedCardsSearchPage,
  type PlatformSearchProvider,
} from "@better-me/source-adapters";
import { focusRealChromeWindow } from "./jd-real-chrome-launcher";
import { matchesPlannedJobSearchUrl } from "./jd-session-router";
import { type NativeCdp, type NativeTargetList } from "./jd-native-cdp";
import { NATIVE_ROOT_SCROLL_STYLES, projectNativeDomSnapshot } from "./jd-cdp-dom-snapshot";
import { extractJobSearchCards, type JobSearchCard } from "./jd-search-capture";
import type { JobPlatform } from "../src/lib/jd-source";
import {
  classifyHarvestFailure,
  HARVEST_PAGE_OBSERVATION,
  HarvestDiagnosticSchema,
  retainHarvestDiagnostic,
  harvestDiagnosticRetentionLabel,
} from "./jd-harvest-diagnostics";
import { type LiveSearchTabs, type LiveSearchTabLease } from "./jd-live-search-tabs";
import { nativeVisualDriver, type HarvestVisualRecovery } from "./jd-harvest-visual";
import {
  clickPlatformNextPage,
  confirmLiveSearchPageAdvance,
  createLiveBatchCoverage,
  decideBossScrollBoundary,
  decideLiveBatchAdvance,
  extractCardsViaEvaluate,
  getPlatformExpandedUrls,
  isBOSSListLoading,
  isHarvestBootstrapRequest,
  liveBatchCardBudget,
  liveBatchProviderPageBudget,
  liveBatchScrollBudget,
  pauseLiveSearchReadiness,
  readLiveSearchPageState,
  safelyReport,
  sanitizeProgressCardBatches,
  sanitizeReviewedCards,
  searchCardSignature,
  waitForLiveSearchPageTransition,
  waitForUnseenCardsAfterScroll,
  type LiveBatchCoverage,
  type LiveBatchProviderProgress,
  type LiveBatchProviderResult,
  type LiveBatchStopReason,
  type LiveSearchPageState,
} from "./jd-live-search-cards";

export async function captureProviderViaNativeCdp(
  cdp: NativeCdp,
  plan: { provider: PlatformSearchProvider; platform: JobPlatform; url: string },
  _existingTargets: NativeTargetList["targetInfos"],
  keyword: string,
  signal?: AbortSignal,
  interactiveWaitMs?: number,
  depth: "quick" | "standard" | "deep" = "quick",
  maxPages?: number,
  focusForInteractiveWait: (port: number) => Promise<boolean> = focusRealChromeWindow,
  onProviderProgress?: (progress: LiveBatchProviderProgress) => void | Promise<void>,
  retainDiagnostic: typeof retainHarvestDiagnostic = retainHarvestDiagnostic,
  tabs?: Pick<LiveSearchTabs, "acquire">,
  visualRecovery?: HarvestVisualRecovery,
): Promise<LiveBatchProviderResult> {
  let targetId: string | undefined;
  let ownsTarget = false;
  let preserveTargetForInteractiveLogin = false;
  let sessionId: string | undefined;
  let unsubscribe: (() => void) | undefined;
  const pendingRequests = new Set<string>();
  const pendingBootstrapRequests = new Set<string>();
  const requestTypes = new Map<string, string>();
  let failedRequests = 0;
  let failedDocuments = 0, failedScripts = 0, failedDataRequests = 0, limitedDataResponses = 0;
  let documentStatus: number | undefined;
  let mainFrameId: string | undefined;
  let lease: LiveSearchTabLease | undefined;
  let reusable = false;
  let lastConfirmedUrl = plan.url;

  try {
    // Never attach to an arbitrary platform tab. Even a matching query can be
    // scrolled by the virtual-list reader; stale queries would also be navigated.
    lease = tabs ? await tabs.acquire(cdp, plan.provider, plan.url) : undefined;
    const created = lease ?? await cdp.send<{ targetId?: string }>(
      "Target.createTarget",
      // Attach Network/Page observers before navigation. Creating at the real
      // URL then stopping an apparently blank target races Chrome's first load.
      { url: "about:blank", background: true },
      undefined,
      4000,
    );
    targetId = created.targetId;
    ownsTarget = Boolean(targetId);
    if (!targetId) {
      return {
        provider: plan.provider,
        platform: plan.platform,
        pageUrl: plan.url,
        status: "error",
        cards: [],
        rawCardCount: 0,
        warnings: [],
        coverage: createLiveBatchCoverage({ pageLimit: liveBatchProviderPageBudget(plan.provider, depth, maxPages), cardLimit: liveBatchCardBudget(depth), stopReason: "error" }),
        error: "无法创建平台搜索标签页",
      };
    }

    const attached = await cdp.send<{ sessionId?: string }>(
      "Target.attachToTarget",
      { targetId, flatten: true },
      undefined,
      4000,
    );
    sessionId = attached.sessionId;
    if (!sessionId) {
      return {
        provider: plan.provider,
        platform: plan.platform,
        pageUrl: plan.url,
        status: "error",
        cards: [],
        rawCardCount: 0,
        warnings: [],
        coverage: createLiveBatchCoverage({ pageLimit: liveBatchProviderPageBudget(plan.provider, depth, maxPages), cardLimit: liveBatchCardBudget(depth), stopReason: "error" }),
        error: "无法附着到平台搜索标签页",
      };
    }

    await cdp.send("Page.enable", {}, sessionId, 3000).catch(() => {});
    unsubscribe = cdp.on(event => {
      if (event.sessionId !== sessionId) return;
      const params = event.params ?? {};
      const id = typeof params.requestId === "string" ? params.requestId : "";
      if (event.method === "Network.requestWillBeSent" && ["Document", "XHR", "Fetch", "Script"].includes(String(params.type)) && pendingRequests.size < 10000) {
        pendingRequests.add(id); requestTypes.set(id, String(params.type));
        if (params.type === "Document" && (!params.frameId || params.frameId === mainFrameId)) documentStatus = undefined;
        if (isHarvestBootstrapRequest(plan.provider, String(params.type), (params.request as { url?: unknown } | undefined)?.url)) pendingBootstrapRequests.add(id);
      }
      if (event.method === "Network.loadingFinished" || event.method === "Network.loadingFailed") {
        if (event.method === "Network.loadingFailed" && pendingRequests.has(id)) {
          failedRequests = Math.min(10000, failedRequests + 1);
          const type = requestTypes.get(id);
          if (type === "Document") failedDocuments = Math.min(10000, failedDocuments + 1);
          if (type === "Script") failedScripts = Math.min(10000, failedScripts + 1);
          if (type === "XHR" || type === "Fetch") failedDataRequests = Math.min(10000, failedDataRequests + 1);
        }
        pendingRequests.delete(id); pendingBootstrapRequests.delete(id); requestTypes.delete(id);
      }
      // A restricted ad/analytics XHR alone is not a blocked jobs API.
      if (event.method === "Network.responseReceived" && ["XHR", "Fetch"].includes(String(params.type))
        && [401, 403, 429, 999].includes(Number((params.response as { status?: unknown } | undefined)?.status))) limitedDataResponses = Math.min(10000, limitedDataResponses + 1);
      if (event.method === "Network.responseReceived" && params.type === "Document" && (!params.frameId || params.frameId === mainFrameId)) {
        const status = (params.response as { status?: unknown } | undefined)?.status;
        if (typeof status === "number" && status >= 100 && status <= 999) documentStatus = status;
      }
    });
    await cdp.send("Network.enable", {}, sessionId, 3000).catch(() => {});

    const pageLimit = liveBatchProviderPageBudget(plan.provider, depth, maxPages);
    const pageUrls = getPlatformExpandedUrls(plan.provider, plan.url, keyword, pageLimit);
    const allRawCards: JobSearchCard[] = [];
    const seenCardKeys = new Set<string>();
    const allWarnings: string[] = [];
    let lastStatus: LiveBatchProviderResult["status"] = "unknown_layout";
    let lastPageUrl = plan.url;

    const maxCardCap = liveBatchCardBudget(depth);
    const maxScrollSteps = liveBatchScrollBudget(plan.provider, depth);
    let pagesVisited = 0;
    let lastVisitedPage = 0;
    let scrollSteps = 0;
    let noProgressScrolls = 0;
    let noProgressPages = 0;
    let stopReason: LiveBatchStopReason = "page_limit";
    let operationTimedOut = false;
    let pageScrolled = false;
    let lastPageState: LiveSearchPageState | undefined;
    let attemptedPage = 1;
    const publishedCardIds = new Set<string>();
    const reportProgress = async (newCards: JobSearchCard[] = []) => {
      const batches = sanitizeProgressCardBatches(newCards, plan.provider, lastPageUrl, keyword, maxCardCap, publishedCardIds);
      const progressBase = {
        provider: plan.provider,
        platform: plan.platform,
        pagesVisited,
        scrollSteps,
        cardsCaptured: allRawCards.length,
      };
      if (!batches.length) {
        await safelyReport(() => onProviderProgress?.(progressBase));
        return;
      }
      for (const cards of batches) {
        await safelyReport(() => onProviderProgress?.({ ...progressBase, cards }));
      }
    };

    const addCards = (cards: JobSearchCard[]) => {
      const added: JobSearchCard[] = [];
      for (const c of cards) {
        const identity = reviewedCardIdentity(c.url, plan.provider);
        if (identity && !seenCardKeys.has(identity.id)) {
          seenCardKeys.add(identity.id);
          allRawCards.push(c);
          added.push(c);
        }
      }
      return added;
    };

    let pageReadinessDeadline = Date.now() + 8_000;
    let pageReadinessBudgetMs = 8_000;
    let readinessExtended = false;
    let blankRecoveryUsed = false;
    let navigationCommandFailed = false;
    let pageFailedScriptsBaseline = 0;
    const reloadObservations = new Map<number, Record<string, unknown>>();
    const navigationTimeoutObservations: Record<string, unknown>[] = [];
    const readPageEvidence = async (): Promise<Record<string, unknown>> => {
      try {
        const result = await cdp.send<{ result?: { value?: Record<string, unknown> } }>("Runtime.evaluate", { expression: HARVEST_PAGE_OBSERVATION, returnByValue: true }, sessionId, 2000);
        const value = result.result?.value;
        return value && typeof value === "object" ? value : {};
      } catch { return {}; }
    };
    function observationGate(evidence: Record<string, unknown>): "login_required" | "verification_required" | "error" | undefined {
      return evidence.failure === "login" ? "login_required" : evidence.failure === "verification" ? "verification_required"
        : evidence.failure === "platform_limit" ? "error" : undefined;
    }
    let expectedLoaderId: string | undefined;
    async function navigateSearch(url: string, timeoutMs: number) {
      expectedLoaderId = undefined;
      documentStatus = undefined;
      const receipt = await cdp.send<{ errorText?: string; loaderId?: string; frameId?: string }>("Page.navigate", { url }, sessionId, timeoutMs);
      if (!receipt.errorText && typeof receipt.loaderId === "string") expectedLoaderId = receipt.loaderId;
      if (!receipt.errorText && typeof receipt.frameId === "string") mainFrameId = receipt.frameId;
      return receipt;
    }
    async function readVisibleSearch(url: string, afterUserGate = false) {
      const tree = await cdp.send<{ frameTree?: { frame?: { id?: string; url?: string; loaderId?: string } } }>("Page.getFrameTree", {}, sessionId, 2000);
      const frame = tree.frameTree?.frame;
      if (frame?.id) mainFrameId = frame.id;
      if (frame?.url && frame.url !== url || !afterUserGate && expectedLoaderId && frame?.loaderId !== expectedLoaderId) return;
      const raw = await cdp.send("DOMSnapshot.captureSnapshot", {
        computedStyles: [...NATIVE_ROOT_SCROLL_STYLES], includeDOMRects: true, includeTextColorOpacities: true,
      }, sessionId, 4000);
      const projected = projectNativeDomSnapshot(raw, { id: frame?.id ?? targetId!, url }, { readyState: "complete" },
        { purpose: "search", detect51JobWaf: plan.platform === "51JOB" });
      return { projected, extracted: extractJobSearchCards(projected, plan.platform) };
    }
    const readState = () => readLiveSearchPageState(cdp, sessionId!, plan.provider);
    function matchesSearchScope(url: string, expected: string) {
      return Boolean(reviewedCardsSearchPage(url, plan.provider) && matchesPlannedJobSearchUrl(url, expected));
    }
    async function readScopedSearch(before: LiveSearchPageState, expected: string, afterUserGate = false) {
      if (!matchesSearchScope(before.url, expected)) return;
      const view = await readVisibleSearch(before.url, afterUserGate);
      if (!view) return;
      const after = await readState();
      if (!after || before.url !== after.url || before.marker !== after.marker || before.documentAt !== after.documentAt
        || !matchesSearchScope(view.projected.url, before.url) || observationGate(await readPageEvidence())) return;
      lastConfirmedUrl = before.url;
      lease?.observeOwnedUrl(before.url);
      return view.extracted;
    }
    async function readAfterScroll() {
      const probe = await waitForUnseenCardsAfterScroll(cdp, sessionId!, plan.platform, plan.provider, lastPageUrl, seenCardKeys, signal);
      const before = await readState();
      if (!probe.length || !before || observationGate(await readPageEvidence())) return [];
      const capture = await readScopedSearch(before, lastPageUrl).catch(() => undefined);
      return capture?.status === "ready" ? capture.cards : [];
    }
    let interactiveWaitUsed = false;
    async function waitForVisibleGateResolution(gate: "login_required" | "verification_required" | "error", expectedUrl: string) {
      if (gate === "error" || !interactiveWaitMs || interactiveWaitUsed || !sessionId) return false;
      interactiveWaitUsed = true;
      preserveTargetForInteractiveLogin = true;
      await focusForInteractiveWait(9222).catch(() => false);
      if (targetId) await cdp.send("Target.activateTarget", { targetId }, undefined, 1500).catch(() => undefined);
      const deadline = Date.now() + interactiveWaitMs;
      while (!signal?.aborted && Date.now() < deadline) {
        await pauseLiveSearchReadiness(Math.min(1_200, deadline - Date.now()), signal);
        if (signal?.aborted) break;
        const state = await readLiveSearchPageState(cdp, sessionId, plan.provider);
        if (!state || !matchesPlannedJobSearchUrl(state.url, expectedUrl) || observationGate(await readPageEvidence())) continue;
        try {
          const extracted = await readScopedSearch(state, expectedUrl, true);
          if (!extracted || !["ready", "empty"].includes(extracted.status)) continue;
          expectedLoaderId = undefined;
          allWarnings.push(`${plan.platform} 原搜索页已显示可核对的结果，继续读取。`);
          return true;
        } catch { /* Continue waiting for the user's original page to become readable. */ }
      }
      return false;
    }
    const stillLoading = async () => {
      const evidence = await readPageEvidence();
      return evidence.readyState === "loading" || Number(evidence.loadingIndicators) > 0;
    };
    const recoverScriptShell = async (pageNumber: number, url: string, baseline: number) => {
      const evidence = await readPageEvidence();
      // Retry only our current Liepin search page, once. A script failure is
      // supporting evidence, not permission to reload a login/rate-limit gate.
      if (signal?.aborted || plan.provider !== "liepin" || reloadObservations.has(pageNumber)
        || !reviewedCardsSearchPage(url, plan.provider) || failedScripts <= baseline
        || documentStatus && documentStatus >= 400
        || ["login", "verification", "platform_limit"].includes(String(evidence.failure))
        || evidence.route !== "search"
        || !(evidence.readyState === "loading" || Number(evidence.loadingIndicators) > 0)) return false;
      reloadObservations.set(pageNumber, {
        ...evidence, page: Math.min(50, pageNumber), phase: pageNumber > 1 ? "pagination" : "initial",
        failure: "timeout", verifiedCards: allRawCards.length, pendingRequests: pendingRequests.size,
        failedRequests, failedDocuments, failedScripts, failedDataRequests, limitedDataResponses,
        navigationAttempts: 2, navigationCommandFailed, ...(documentStatus ? { httpStatus: documentStatus } : {}),
      });
      await navigateSearch(url, 5000).catch(() => { navigationCommandFailed = true; });
      return !signal?.aborted;
    };
    // A CDP response timeout is not a navigation cancellation: inspect the
    // document within the readiness budget before deciding it failed.
    if (!signal?.aborted && !lease?.resumeCurrent) {
      try {
        const navigation = await navigateSearch(plan.url, 8000);
        navigationCommandFailed = Boolean(navigation.errorText);
      } catch { navigationCommandFailed = true; }
    }
    const navigationStartedAt = Date.now();
    pageReadinessDeadline = navigationStartedAt + 8_000;

    let page = 1;
    let pageHasCards = false;
    let lastProjectionKey: string | undefined;
    let lastCardsSignature = "";
    while (page <= pageLimit) {
      if (signal?.aborted) { stopReason = "cancelled"; break; }
      if (allRawCards.length >= maxCardCap) { stopReason = "card_limit"; break; }
      if (lastVisitedPage !== page) {
        if (lastVisitedPage > 0) { pageReadinessDeadline = Date.now() + 8_000; pageReadinessBudgetMs = 8_000; readinessExtended = false; }
        pagesVisited++;
        lastVisitedPage = page;
        pageHasCards = false;
        lastCardsSignature = "";
        await reportProgress();
      }

      try {
        const cardsBeforeCapture = allRawCards.length;
        let captureStatus: LiveBatchProviderResult["status"] = "unknown_layout";
        const evidenceBeforeRead = await readPageEvidence();
        const visibleGate = observationGate(evidenceBeforeRead) ?? (documentStatus === 401 ? "login_required"
          : documentStatus && [403, 429, 999].includes(documentStatus) ? "error" : undefined);
        const pageStateBeforeAdvance = await readState();
        lastPageState = pageStateBeforeAdvance;
        let cardsSignatureBeforeAdvance = lastCardsSignature;
        let projectedGate: ReturnType<typeof observationGate>;
        const scoped = pageStateBeforeAdvance && matchesSearchScope(pageStateBeforeAdvance.url, lastPageUrl);
        const loading = evidenceBeforeRead.readyState === "loading" || Number(evidenceBeforeRead.loadingIndicators) > 0;
        const snapshotKey = JSON.stringify([pageStateBeforeAdvance?.url, pageStateBeforeAdvance?.documentAt, pageStateBeforeAdvance?.marker,
          evidenceBeforeRead.readyState, evidenceBeforeRead.candidateLinks, evidenceBeforeRead.listRoots, evidenceBeforeRead.emptyMarkers, pageScrolled]);
        let accepted: JobSearchCard[] = [];
        if (!visibleGate && scoped && !loading && lastProjectionKey !== snapshotKey) {
          try {
            const extracted = await readScopedSearch(pageStateBeforeAdvance, lastPageUrl);
            if (extracted) {
              lastProjectionKey = snapshotKey;
              captureStatus = extracted.status;
              projectedGate = extracted.status === "login_required" || extracted.status === "verification_required" ? extracted.status : undefined;
              for (const warning of extracted.warnings) if (!allWarnings.includes(warning)) allWarnings.push(warning);
              if (captureStatus === "ready") {
                accepted = extracted.cards;
                lastCardsSignature = cardsSignatureBeforeAdvance = searchCardSignature(accepted, plan.provider);
              }
            }
          } catch { /* An unreadable snapshot cannot publish cards. */ }
        }

        if (signal?.aborted) { stopReason = "cancelled"; break; }
        const observedGate = visibleGate ?? projectedGate ?? observationGate(await readPageEvidence());
        if (observedGate) {
          lastStatus = observedGate;
          if (observedGate !== "error") preserveTargetForInteractiveLogin = true;
          if (await waitForVisibleGateResolution(observedGate, lastPageUrl)) {
            pageReadinessDeadline = Date.now() + 8_000;
            pageReadinessBudgetMs = 8_000;
            readinessExtended = false;
            pageHasCards = false;
            pageScrolled = false;
            lastProjectionKey = undefined;
            continue;
          }
          stopReason = signal?.aborted ? "cancelled" : "gate";
          break;
        }
        if (accepted.length) {
          await reportProgress(addCards(accepted));
          if (accepted.some(card => reviewedCardIdentity(card.url, plan.provider))) pageHasCards = true;
        }
        if (!pageHasCards && scoped && !loading && plan.provider !== "boss" && !pageScrolled) {
          await cdp.send("Runtime.evaluate", { expression: "window.scrollBy(0, 1200)" }, sessionId).catch(() => undefined);
          pageScrolled = true;
        }
        if (!pageHasCards) {
          const evidence = await readPageEvidence();
          // The projection may reject a redirected document URL; a bounded,
          // allowlisted DOM probe must still distinguish a gate from no jobs.
          if (evidence.failure === "verification" || evidence.failure === "login" || evidence.failure === "platform_limit") {
            lastStatus = evidence.failure === "login" ? "login_required" : evidence.failure === "verification" ? "verification_required" : "error";
            stopReason = "gate";
            break;
          }
          // Recover only an inert owned blank target, never reload a loading
          // search SPA or a login/verification page. Keep the absolute deadline.
          if (page === 1 && evidence.route === "blank" && !blankRecoveryUsed
            && !documentStatus && pendingRequests.size === 0 && Date.now() - navigationStartedAt >= 2_000) {
            blankRecoveryUsed = true;
            await navigateSearch(plan.url, 5000).catch(() => { navigationCommandFailed = true; });
            continue;
          }
          if (captureStatus === "empty") { lastStatus = "empty"; stopReason = "exhausted"; break; }
          if (captureStatus !== "unknown_layout") { lastStatus = captureStatus; stopReason = "error"; break; }
          // A loading SPA shell is not an empty result page. Keep reading this
          // page within one absolute grace period before any pagination input.
          if (Date.now() >= pageReadinessDeadline && !readinessExtended && (evidence.readyState === "loading" || Number(evidence.loadingIndicators) > 0 || page === 1 && pendingBootstrapRequests.size > 0)) {
            // Real 51JOB dictionary initialization can take ~30s while the
            // document reports complete and has no visible loading indicator.
            const extra = page === 1 && pendingBootstrapRequests.size > 0 ? 32_000 : 12_000;
            pageReadinessDeadline += extra;
            pageReadinessBudgetMs += extra;
            readinessExtended = true;
            if (extra === 32_000) allWarnings.push("平台初始化资源尚在返回，已在后台有界延长首次读取至最多 40 秒；未刷新页面或跳过登录验证。");
          }
          if (Date.now() < pageReadinessDeadline) {
            await pauseLiveSearchReadiness(Math.min(250, pageReadinessDeadline - Date.now()), signal);
            continue;
          }
          if (scoped && await recoverScriptShell(page, lastPageUrl, pageFailedScriptsBaseline)) {
            pageReadinessDeadline = Date.now() + 8_000;
            pageReadinessBudgetMs = 8_000;
            readinessExtended = false;
            pageScrolled = false;
            continue;
          }
          if (visualRecovery && scoped) {
            const visual = await visualRecovery.recover(nativeVisualDriver(cdp, sessionId!, signal), plan.url, plan.provider, signal);
            const usage = visualRecovery.usage;
            allWarnings.push(`本轮视觉预算：已分配 ${usage.reservedCalls}/${usage.maxCalls} 次模型调用；已返回用量 ${usage.inputTokens} 输入 / ${usage.outputTokens} 输出 token。超时调用的服务端计费可能尚未返回。`);
            if (visual.gate) {
              lastStatus = visual.gate === "login" ? "login_required" : visual.gate === "verification" ? "verification_required" : "error";
              stopReason = "gate";
              allWarnings.push("视觉检查发现登录、验证或访问限制，已停止自动操作；请在平台登录态入口处理后继续。");
              break;
            }
            if (visual.changed) {
              allWarnings.push("视觉兜底已执行一次受限后台操作，正在重新核验结构化岗位证据；操作回执不代表采集成功。");
              pageReadinessDeadline = Date.now() + 4_000;
              pageReadinessBudgetMs = 4_000;
              readinessExtended = true;
              pageScrolled = false;
              lastProjectionKey = undefined;
              continue;
            }
            allWarnings.push(`视觉兜底未继续操作（${visual.reason}）；未生成或补造岗位。`);
          }
          lastStatus = "unknown_layout";
          stopReason = "no_progress";
          allWarnings.push(`搜索页面在 ${pageReadinessBudgetMs / 1000} 秒内仍未出现可核对的岗位卡片或明确空结果；未跳过当前页或将其计为零岗位，已停止本平台采集。`);
          break;
        }
        if (allRawCards.length > 0) {
          lastStatus = "ready";
        }
        const recoveredObservation = reloadObservations.get(page);
        if (recoveredObservation) recoveredObservation.recovered = true;
        const cardsAddedThisCapture = allRawCards.length - cardsBeforeCapture;
        if (plan.provider === "boss" && cardsAddedThisCapture > 0) noProgressScrolls = 0;
        if (plan.provider !== "boss" && page > 1 && cardsAddedThisCapture === 0) noProgressPages++;
        else if (cardsAddedThisCapture > 0) noProgressPages = 0;
        if (noProgressPages >= 2) {
          stopReason = "no_progress";
          break;
        }

        // Advance to next page if not on final page
        if (allRawCards.length >= maxCardCap) { stopReason = "card_limit"; break; }
        // BOSS has one virtual page; its continuation is governed by the
        // independent scroll budget below rather than the numbered-page cap.
        if (plan.provider !== "boss" && page >= pageLimit) { stopReason = "page_limit"; break; }
        if (signal?.aborted) { stopReason = "cancelled"; break; }

        const nextPageFailedScriptsBaseline = failedScripts;
        const advance = await clickPlatformNextPage(cdp, sessionId, plan.platform);
        if (advance.kind === "scroll" && advance.advanced) {
          scrollSteps++;
          const newlyLoaded = await readAfterScroll();
          await reportProgress(addCards(newlyLoaded));
          // BOSS exposes the whole loaded batch before its bottom is visible.
          // Moving through those already captured cards is genuine progress:
          // only stalled bottom checks may consume the no-progress tolerance.
          noProgressScrolls = 0;
          if (scrollSteps >= maxScrollSteps) { stopReason = "scroll_limit"; break; }
          continue;
        }

        const nextUrl = pageUrls[page];
        if (plan.provider === "boss" && advance.kind === "scroll" && advance.exhausted) {
          // Reaching scrollHeight does not prove that an infinite list is done:
          // BOSS may append the next batch after the scroll event settles.
          await new Promise((resolve) => setTimeout(resolve, 350));
          const delayedCards = await readAfterScroll();
          const delayedCount = addCards(delayedCards).length;
          await reportProgress(delayedCards);
          if (delayedCount > 0) {
            noProgressScrolls = 0;
            continue;
          }
          const loading = await isBOSSListLoading(cdp, sessionId);
          const boundary = decideBossScrollBoundary({
            addedCards: delayedCount,
            loading,
            noProgressAttempts: noProgressScrolls,
          });
          if (boundary === "continue") {
            noProgressScrolls++;
            await new Promise((resolve) => setTimeout(resolve, 350));
            continue;
          }
          stopReason = boundary === "no_progress" ? "no_progress" : "exhausted";
          break;
        }
        const decision = decideLiveBatchAdvance({
          advance,
          provider: plan.provider,
          currentPage: page,
          pageLimit,
          nextPageUrl: nextUrl,
          currentPageUrl: lastPageUrl,
          cancelled: signal?.aborted,
          cardLimitReached: allRawCards.length >= maxCardCap,
        });
        if (decision.action === "stop") { stopReason = decision.stopReason; break; }
        if (decision.action === "continue-page") {
          attemptedPage = page + 1;
          const waitForTransition = (expectedPageUrl?: string, timeoutMs?: number) => pageStateBeforeAdvance
            ? waitForLiveSearchPageTransition({
                before: pageStateBeforeAdvance,
                beforeCardsSignature: cardsSignatureBeforeAdvance,
                ...(expectedPageUrl ? { expectedPageUrl } : {}),
                provider: plan.provider,
                readState: async () => {
                  const state = await readState();
                  return state && matchesSearchScope(state.url, plan.url) ? state : undefined;
                },
                readCards: (url) => extractCardsViaEvaluate(cdp, sessionId!, plan.platform, url),
                signal,
                ...(expectedPageUrl ? { isLoading: stillLoading } : {}),
                ...(timeoutMs ? { timeoutMs } : {}),
              })
            : Promise.resolve({ advanced: false as const });
          let transition = await confirmLiveSearchPageAdvance({
            provider: plan.provider,
            ...(nextUrl ? { expectedPageUrl: nextUrl } : {}),
            waitForTransition,
            navigateTo: async (pageUrl) => {
              await cdp.send("Page.stopLoading", {}, sessionId).catch(() => {});
              await navigateSearch(pageUrl, 7000);
            },
          });
          if (!transition.advanced && nextUrl && await recoverScriptShell(page + 1, nextUrl, nextPageFailedScriptsBaseline)) {
            transition = await waitForTransition(nextUrl);
          }
          if (!transition.advanced) {
            stopReason = signal?.aborted ? "cancelled" : "no_progress";
            allWarnings.push("平台翻页控件已触发，但未能确认下一页 URL、页码与岗位卡片列表均已更新；已尝试打开受限的下一页 URL，仍无法核实，因此停止本平台采集。");
            break;
          }
          lastPageUrl = transition.pageUrl;
          page++;
          pageFailedScriptsBaseline = nextPageFailedScriptsBaseline;
          pageScrolled = false;
          continue;
        }
        if (decision.action === "navigate-page") {
          attemptedPage = page + 1;
          await cdp.send("Page.stopLoading", {}, sessionId).catch(() => {});
          try {
            await navigateSearch(decision.pageUrl, 7000);
          } catch (error) {
            if (classifyHarvestFailure(error) !== "timeout") throw error;
            // A protocol reply timeout does not prove the document failed to
            // navigate. Observe this same owned target within the existing
            // transition budget, without replaying an uncertain navigation.
            navigationCommandFailed = true;
            operationTimedOut = true;
          }
          let transition = pageStateBeforeAdvance
            ? await waitForLiveSearchPageTransition({
                before: pageStateBeforeAdvance,
                beforeCardsSignature: cardsSignatureBeforeAdvance,
                expectedPageUrl: decision.pageUrl,
                provider: plan.provider,
                readState: async () => {
                  const state = await readState();
                  return state && matchesSearchScope(state.url, plan.url) ? state : undefined;
                },
                readCards: (url) => extractCardsViaEvaluate(cdp, sessionId!, plan.platform, url),
                signal,
                isLoading: stillLoading,
              })
            : { advanced: false as const };
          if (!transition.advanced && pageStateBeforeAdvance && await recoverScriptShell(page + 1, decision.pageUrl, nextPageFailedScriptsBaseline)) {
            transition = await waitForLiveSearchPageTransition({
              before: pageStateBeforeAdvance, beforeCardsSignature: cardsSignatureBeforeAdvance,
              expectedPageUrl: decision.pageUrl, provider: plan.provider,
              readState: async () => {
                  const state = await readState();
                  return state && matchesSearchScope(state.url, plan.url) ? state : undefined;
                },
              readCards: (url) => extractCardsViaEvaluate(cdp, sessionId!, plan.platform, url),
              signal, isLoading: stillLoading,
            });
          }
          if (!transition.advanced) {
            stopReason = signal?.aborted ? "cancelled" : operationTimedOut ? "error" : "no_progress";
            allWarnings.push("目标分页 URL 已打开，但未能确认新页面及其岗位卡片更新；为避免将旧页数据归到新页，已停止本平台采集。");
            break;
          }
          if (operationTimedOut) {
            navigationTimeoutObservations.push({
              ...await readPageEvidence(), page: Math.min(50, attemptedPage), phase: "pagination", failure: "timeout",
              verifiedCards: allRawCards.length, pendingRequests: pendingRequests.size, failedRequests, failedDocuments,
              failedScripts, failedDataRequests, limitedDataResponses, navigationAttempts: reloadObservations.has(attemptedPage) ? 2 : 1,
              navigationCommandFailed: true, recovered: true, ...(documentStatus ? { httpStatus: documentStatus } : {}),
            });
            operationTimedOut = false;
          }
          lastPageUrl = transition.pageUrl;
          page++;
          pageFailedScriptsBaseline = nextPageFailedScriptsBaseline;
          pageScrolled = false;
          continue;
        }
      } catch (error) {
        stopReason = "error";
        operationTimedOut = classifyHarvestFailure(error) === "timeout";
        allWarnings.push(error instanceof Error ? error.message : "读取搜索页时遇到异常。");
        break;
      }
    }

    if (signal?.aborted) stopReason = "cancelled";

    const cards = sanitizeReviewedCards(
      allRawCards,
      plan.provider,
      plan.url,
      keyword,
      maxCardCap,
    );
    let failureKind: LiveBatchCoverage["failureKind"];

    const diagnosticObservations = [...reloadObservations.values(), ...navigationTimeoutObservations];
    if (["no_progress", "gate", "error"].includes(stopReason)) {
      let pageEvidence: Record<string, unknown> = {};
      try {
        const observation = await cdp.send<{ result?: { value?: Record<string, unknown> } }>("Runtime.evaluate", { expression: HARVEST_PAGE_OBSERVATION, returnByValue: true }, sessionId, 2000);
        pageEvidence = observation.result?.value ?? {};
      } catch { /* unavailable is itself useful; never retain the error text */ }
      const failure = ["login", "verification", "platform_limit"].includes(String(pageEvidence.failure)) ? pageEvidence.failure
        : documentStatus && documentStatus >= 400 ? classifyHarvestFailure(undefined, documentStatus)
        : operationTimedOut ? "timeout"
        : pageEvidence.route === "browser_error" ? "network"
        : pageEvidence.route === "blank" ? failedRequests > 0 ? "network" : "unknown"
        : pageEvidence.readyState === "loading" || Number(pageEvidence.loadingIndicators) > 0 ? "timeout"
        : !pageEvidence.readyState ? "unknown"
        : page > 1 || cards.length > 0 ? (plan.provider === "boss" ? "layout" : "pagination")
        : failedRequests > 0 ? "network" : "layout";
      const finalPageState = await readLiveSearchPageState(cdp, sessionId, plan.provider);
      diagnosticObservations.push({ ...pageEvidence, page: Math.min(50, attemptedPage), phase: cards.length ? plan.provider === "boss" ? "scroll" : "pagination" : "initial", failure, verifiedCards: cards.length, pendingRequests: pendingRequests.size, failedRequests, failedDocuments, failedScripts, failedDataRequests, limitedDataResponses, navigationAttempts: blankRecoveryUsed || reloadObservations.has(attemptedPage) ? 2 : 1, navigationCommandFailed, ...(documentStatus ? { httpStatus: documentStatus } : {}), ...(lastPageState && finalPageState ? { pageUrlChanged: lastPageState.url !== finalPageState.url, pageMarkerChanged: lastPageState.marker !== finalPageState.marker } : {}) });
      failureKind = "unknown"; // replace with the allowlist-validated terminal observation below
    }
    if (diagnosticObservations.length) {
      const parsed = HarvestDiagnosticSchema.safeParse({ provider: plan.provider, observations: diagnosticObservations });
      const id = parsed.success ? await retainDiagnostic(parsed.data) : undefined;
      if (failureKind) failureKind = parsed.success ? parsed.data.observations.at(-1)?.failure : "unknown";
      allWarnings.push(`脱敏诊断${harvestDiagnosticRetentionLabel(id)}：${failureKind ?? "加载中断后已恢复"}；仅保留加载、限制与翻页结构证据，不保存页面正文或身份信息。`);
    }
    reusable = !signal?.aborted && !["gate", "error", "cancelled", "no_progress"].includes(stopReason)
      && (cards.length > 0 || lastStatus === "empty");

    if (cards.length > 0) {
      return {
        provider: plan.provider,
        platform: plan.platform,
        pageUrl: plan.url,
        status: stopReason === "gate" ? lastStatus : "ready",
        cards,
        rawCardCount: allRawCards.length,
        warnings: allWarnings,
        coverage: createLiveBatchCoverage({ pagesVisited, scrollSteps, scrollLimit: maxScrollSteps, pageLimit: liveBatchProviderPageBudget(plan.provider, depth, maxPages), cardLimit: maxCardCap, stopReason, failureKind }),
      };
    }

    if (allRawCards.length > 0 && cards.length === 0) {
      lastStatus = "unknown_layout";
      allWarnings.push("页面检测到岗位候选，但没有任何卡片通过来源链接与字段证据校验；不将其记为零岗位。");
    }

    return {
      provider: plan.provider,
      platform: plan.platform,
      pageUrl: reviewedCardsSearchPage(lastPageUrl, plan.provider) ? lastPageUrl : plan.url,
      status: lastStatus,
      cards: [],
      rawCardCount: allRawCards.length,
      warnings: allWarnings,
      coverage: createLiveBatchCoverage({ pagesVisited, scrollSteps, scrollLimit: maxScrollSteps, pageLimit: liveBatchProviderPageBudget(plan.provider, depth, maxPages), cardLimit: maxCardCap, stopReason, failureKind }),
    };
  } catch (error) {
    return {
      provider: plan.provider,
      platform: plan.platform,
      pageUrl: plan.url,
      status: "error",
      cards: [],
      rawCardCount: 0,
      warnings: [],
      coverage: createLiveBatchCoverage({ pageLimit: liveBatchProviderPageBudget(plan.provider, depth, maxPages), cardLimit: liveBatchCardBudget(depth), stopReason: "error" }),
      error: error instanceof Error ? error.message : "平台页面读取异常",
    };
  } finally {
    unsubscribe?.();
    if (sessionId) {
      await cdp.send("Target.detachFromTarget", { sessionId }, undefined, 1500).catch(() => { reusable = false; });
    }
    if (lease) {
      await lease.release(reusable, preserveTargetForInteractiveLogin).catch(() => {});
    } else if (ownsTarget && targetId && !preserveTargetForInteractiveLogin) {
      try {
        const { targetInfos } = await cdp.send<NativeTargetList>("Target.getTargets", {}, undefined, 1500);
        const current = targetInfos.find(target => target.targetId === targetId);
        if (current?.url === "about:blank" || current && matchesPlannedJobSearchUrl(current.url, lastConfirmedUrl)
          && matchesPlannedJobSearchUrl(lastConfirmedUrl, current.url)) await cdp.send("Target.closeTarget", { targetId }, undefined, 1500);
      } catch { /* An unconfirmed target cannot be closed safely. */ }
    }
  }
}
