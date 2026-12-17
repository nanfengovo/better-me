import {
  reviewedCardIdentity,
  reviewedCardsSearchPage,
  type PlatformSearchProvider,
} from "@better-me/source-adapters";
import { focusRealChromeWindow } from "./jd-real-chrome-launcher";
import { matchesPlannedJobSearchUrl } from "./jd-session-router";
import { type NativeCdp, type NativeTargetList } from "./jd-native-cdp";
import { NativeDomSnapshotError, NATIVE_ROOT_SCROLL_STYLES, projectNativeDomSnapshot } from "./jd-cdp-dom-snapshot";
import { extractJobSearchCards } from "./jd-search-capture";
import type { SnapshotFailure } from "../src/lib/jd-capture-diagnostics";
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
  BOSS_IDLE_CHECKS,
  LIVE_BATCH_PROGRESS_CARD_LIMIT,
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
  searchCardSignature,
  waitForLiveSearchPageTransition,
  waitForUnseenCardsAfterScroll,
  type LiveBatchCoverage,
  type LiveBatchProviderProgress,
  type LiveBatchProviderResult,
  type LiveBatchStopReason,
  type LiveSearchPageGate,
  type LiveSearchPageState,
  type LiveSearchPageTransition,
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
  let documentLoaderId: string | undefined;
  // A Document response may precede the Page.navigate receipt. Keep only
  // bounded status evidence for this navigation, never a body or URL.
  type DocumentResponse = { frameId?: string; loaderId?: string; status: number };
  const documentResponses: DocumentResponse[] = [];
  let documentNeedsCheck = false;
  const isCurrentDocument = (entry: DocumentResponse) =>
    (!entry.frameId || entry.frameId === mainFrameId) && (!entry.loaderId || entry.loaderId === documentLoaderId);
  function bindMainDocument(frameId?: string, loaderId?: string) {
    if (frameId) mainFrameId = frameId;
    if (loaderId) documentLoaderId = loaderId;
    documentStatus = documentResponses.find(isCurrentDocument)?.status;
    documentNeedsCheck = (!mainFrameId || !documentLoaderId) && documentResponses.some(entry => !isCurrentDocument(entry));
  }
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
      if (event.method === "Network.responseReceived" && params.type === "Document" && (!mainFrameId || !params.frameId || params.frameId === mainFrameId)) {
        const status = (params.response as { status?: unknown } | undefined)?.status;
        if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 999) {
          const entry = { frameId: typeof params.frameId === "string" ? params.frameId : undefined,
            loaderId: typeof params.loaderId === "string" ? params.loaderId : undefined, status };
          // Newest first: a redirect can have several responses for one loader.
          if (documentResponses.length >= 64) documentResponses.pop();
          documentResponses.unshift(entry);
          if (isCurrentDocument(entry)) documentStatus = status;
          else documentNeedsCheck = true;
        }
      }
    });
    await cdp.send("Network.enable", {}, sessionId, 3000).catch(() => {});

    const pageLimit = liveBatchProviderPageBudget(plan.provider, depth, maxPages);
    const pageUrls = getPlatformExpandedUrls(plan.provider, plan.url, keyword, pageLimit);
    const cards: LiveBatchProviderResult["cards"] = [];
    const rawCardIds = new Set<string>();
    const seenCardKeys = new Set<string>();
    const allWarnings: string[] = [];
    let lastStatus: LiveBatchProviderResult["status"] = "unknown_layout";
    let lastPageUrl = plan.url;

    const maxCardCap = liveBatchCardBudget(depth);
    const maxScrollSteps = liveBatchScrollBudget(plan.provider, depth);
    let pagesVisited = 0;
    let lastStartedPage = 0;
    let scrollSteps = 0;
    let noProgressScrolls = 0;
    let stalledAtBottom = false;
    let noProgressPages = 0;
    let stopReason: LiveBatchStopReason = "page_limit";
    let operationTimedOut = false;
    let pageScrolled = false;
    let lastPageState: LiveSearchPageState | undefined;
    let attemptedPage = 1;
    const reportProgress = (added?: LiveBatchProviderResult["cards"]) =>
      safelyReport(() => onProviderProgress?.({
        provider: plan.provider,
        platform: plan.platform,
        pagesVisited,
        scrollSteps,
        cardsCaptured: cards.length,
        ...(added ? { cards: added } : {}),
      }));

    let pageReadinessDeadline = Date.now() + 8_000;
    let pageReadinessBudgetMs = 8_000;
    let readinessExtended = false;
    let blankRecoveryUsed = false;
    let navigationCommandFailed = false;
    let pageFailedScriptsBaseline = 0;
    const reloadObservations = new Map<number, Record<string, unknown>>();
    const navigationTimeoutObservations: Record<string, unknown>[] = [];
    const readPageEvidence = async (): Promise<Record<string, unknown>> => {
      if (documentNeedsCheck) {
        // A timed-out navigation or site-side click may have no receipt.
        const frame = await readMainFrame().catch(() => undefined);
        if (frame?.id && (!mainFrameId || frame.id === mainFrameId)) bindMainDocument(frame.id, frame.loaderId);
      }
      try {
        const result = await cdp.send<{ result?: { value?: Record<string, unknown> } }>("Runtime.evaluate", { expression: HARVEST_PAGE_OBSERVATION, returnByValue: true }, sessionId, 2000);
        const value = result.result?.value;
        return value && typeof value === "object" ? value : {};
      } catch { return {}; }
    };
    function observationGate(evidence: Record<string, unknown>): LiveSearchPageGate | undefined {
      return evidence.failure === "login" ? "login_required" : evidence.failure === "verification" ? "verification_required"
        : evidence.failure === "platform_limit" ? "error" : documentStatus === 401 ? "login_required"
        : documentStatus && documentStatus >= 400 ? "error" : undefined;
    }
    // HTTP failures also stop reads and page changes, but an ordinary 4xx
    // or 5xx response is not evidence of an access restriction.
    function gateStopReason(gate: LiveSearchPageGate) {
      return gate === "error" && documentStatus && documentStatus >= 400
        && classifyHarvestFailure(undefined, documentStatus) === "http" ? "error" : "gate";
    }
    const hasLoginFooter = (evidence: Record<string, unknown>) => plan.provider === "boss" && evidence.bossListLoginRequired === true;
    let expectedLoaderId: string | undefined;
    async function navigateSearch(url: string, timeoutMs: number) {
      expectedLoaderId = undefined;
      mainFrameId = undefined;
      documentLoaderId = undefined;
      documentResponses.length = 0;
      documentNeedsCheck = false;
      documentStatus = undefined;
      const receipt = await cdp.send<{ errorText?: string; loaderId?: string; frameId?: string }>("Page.navigate", { url }, sessionId, timeoutMs);
      if (!receipt.errorText && typeof receipt.loaderId === "string") expectedLoaderId = receipt.loaderId;
      if (!receipt.errorText) bindMainDocument(receipt.frameId, expectedLoaderId);
      return receipt;
    }
    async function readMainFrame() {
      const tree = await cdp.send<{ frameTree?: { frame?: { id?: string; url?: string; loaderId?: string } } }>("Page.getFrameTree", {}, sessionId, 2000);
      return tree.frameTree?.frame;
    }
    async function readVisibleSearch(url: string, afterUserGate = false) {
      const frame = await readMainFrame();
      if (frame?.url && frame.url !== url || !afterUserGate && expectedLoaderId && frame?.loaderId !== expectedLoaderId) return;
      if (frame?.id) bindMainDocument(frame.id, frame.loaderId);
      if (observationGate({})) return;
      const raw = await cdp.send("DOMSnapshot.captureSnapshot", {
        computedStyles: [...NATIVE_ROOT_SCROLL_STYLES], includeDOMRects: true, includeTextColorOpacities: true,
      }, sessionId, 4000);
      const projected = projectNativeDomSnapshot(raw, { id: frame?.id ?? targetId!, url }, { readyState: "complete" },
        { purpose: "search", detect51JobWaf: plan.platform === "51JOB" });
      return { projected, extracted: extractJobSearchCards(projected, plan.platform, {
        seenBossJobIds: plan.provider === "boss" ? seenCardKeys : undefined,
      }) };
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
        || !matchesSearchScope(view.projected.url, before.url)) return;
      const evidence = await readPageEvidence();
      if (signal?.aborted) return;
      // A gate seen during the snapshot must survive the next lightweight
      // probe even when the platform immediately redirects again.
      const gate = observationGate(evidence);
      if (!gate) {
        lastConfirmedUrl = before.url;
        lease?.observeOwnedUrl(before.url);
      }
      return { ...view.extracted, projected: view.projected, loginFooter: hasLoginFooter(evidence), gate };
    }
    type ScopedCapture = NonNullable<Awaited<ReturnType<typeof readScopedSearch>>>;
    async function publishVisibleCards(capture: ScopedCapture, footer: boolean) {
      // The footer stops navigation, not parsing of the verified public snapshot.
      // Spend at most the remaining provider budget. No browser reads between batches.
      let batch: ReturnType<typeof extractJobSearchCards> = capture;
      let count = 0;
      while (!signal?.aborted && batch.status === "ready" && batch.cards.length) {
        // An incomplete card may gain its employer on a later render. Count
        // the raw identity once, but reserve no budget or dedup key for it.
        for (const card of batch.cards) {
          if (rawCardIds.size >= maxCardCap) break;
          const identity = reviewedCardIdentity(card.url, plan.provider);
          if (identity) rawCardIds.add(identity.id);
        }
        const batches = sanitizeProgressCardBatches(batch.cards, plan.provider, lastPageUrl, keyword, maxCardCap, seenCardKeys);
        if (!batches.length) break;
        for (const reviewed of batches) {
          const added = reviewed.slice(0, maxCardCap - cards.length);
          if (!added.length || signal?.aborted) break;
          cards.push(...added);
          pagesVisited = page;
          count += added.length;
          await reportProgress(added);
        }
        if (!footer || signal?.aborted || cards.length >= maxCardCap ||
          batch.cards.length < LIVE_BATCH_PROGRESS_CARD_LIMIT) break;
        const next = extractJobSearchCards(capture.projected, plan.platform, { seenBossJobIds: seenCardKeys });
        if (next.status !== "ready" || !next.cards.length) break;
        batch = next;
      }
      for (const warning of batch.warnings) if (!allWarnings.includes(warning)) allWarnings.push(warning);
      return count;
    }
    async function readAfterScroll(moved = false) {
      const probe = await waitForUnseenCardsAfterScroll(cdp, sessionId!, plan.platform, plan.provider, lastPageUrl, seenCardKeys, signal);
      // Virtualized cards can change without altering the list size. Never
      // skip the first or any potentially terminal structural check.
      const intermediate = !moved && noProgressScrolls > 0 && noProgressScrolls + 1 < BOSS_IDLE_CHECKS;
      if (signal?.aborted) return {};
      const evidence = await readPageEvidence();
      const loginFooter = hasLoginFooter(evidence);
      if (observationGate(evidence) || (!probe.length && intermediate && !loginFooter)) return { evidence };
      const before = await readState();
      if (!before || signal?.aborted) return { evidence };
      const capture = await readScopedSearch(before, lastPageUrl).catch(() => undefined);
      return { capture, evidence: await readPageEvidence(), loginFooter };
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
        if (!state || !matchesPlannedJobSearchUrl(state.url, expectedUrl)) continue;
        const evidence = await readPageEvidence();
        if (observationGate(evidence) || hasLoginFooter(evidence)) continue;
        try {
          const extracted = await readScopedSearch(state, expectedUrl, true);
          if (!extracted || extracted.gate || !["ready", "empty"].includes(extracted.status)) continue;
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
        failure: "timeout", verifiedCards: cards.length, pendingRequests: pendingRequests.size,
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
    const missingEmployers = new Set<string>();
    let employerChecks = 0;
    let incompletePage = false;
    let pageStartCardCount = 0;
    let lastProjectionKey: string | undefined;
    let retryProjectionAt = Infinity;
    let snapshotFailure: SnapshotFailure["reason"] | undefined;
    let snapshotTimedOut = false;
    let lastCardsSignature = "";
    async function resolveGate(gate: NonNullable<ReturnType<typeof observationGate>>) {
      lastStatus = gate;
      if (gate !== "error") preserveTargetForInteractiveLogin = true;
      if (!await waitForVisibleGateResolution(gate, lastPageUrl)) {
        stopReason = signal?.aborted ? "cancelled" : gateStopReason(gate);
        return false;
      }
      pageReadinessDeadline = Date.now() + 8_000;
      pageReadinessBudgetMs = 8_000;
      readinessExtended = false;
      // The same BOSS list can still contain only jobs already published.
      pageHasCards = plan.provider === "boss" && cards.length > 0;
      pageScrolled = false;
      lastProjectionKey = undefined;
      return true;
    }
    while (page <= pageLimit) {
      if (signal?.aborted) { stopReason = "cancelled"; break; }
      if (cards.length >= maxCardCap) { stopReason = "card_limit"; break; }
      if (lastStartedPage !== page) {
        if (lastStartedPage > 0) { pageReadinessDeadline = Date.now() + 8_000; pageReadinessBudgetMs = 8_000; readinessExtended = false; }
        lastStartedPage = page;
        lastProjectionKey = undefined;
        pageHasCards = false;
        missingEmployers.clear();
        employerChecks = 0;
        pageStartCardCount = cards.length;
        lastCardsSignature = "";
        await reportProgress();
      }

      try {
        const cardsBeforeCapture = cards.length;
        let captureStatus: LiveBatchProviderResult["status"] = "unknown_layout";
        const evidenceBeforeRead = await readPageEvidence();
        const bootstrapPending = pendingBootstrapRequests.size > 0;
        const visibleGate = observationGate(evidenceBeforeRead);
        const pageStateBeforeAdvance = await readState();
        lastPageState = pageStateBeforeAdvance;
        let cardsSignatureBeforeAdvance = lastCardsSignature;
        let projectedGate: ReturnType<typeof observationGate>;
        const scoped = pageStateBeforeAdvance && matchesSearchScope(pageStateBeforeAdvance.url, lastPageUrl);
        const loginFooter = scoped && hasLoginFooter(evidenceBeforeRead);
        const loading = evidenceBeforeRead.readyState === "loading" || Number(evidenceBeforeRead.loadingIndicators) > 0;
        const hasCandidates = Number(evidenceBeforeRead.candidateLinks) > 0 || Number(evidenceBeforeRead.listRoots) > 0;
        const resultHint = hasCandidates || Number(evidenceBeforeRead.emptyMarkers) > 0;
        const snapshotKey = JSON.stringify([pageStateBeforeAdvance?.url, pageStateBeforeAdvance?.documentAt, pageStateBeforeAdvance?.marker,
          evidenceBeforeRead.readyState, evidenceBeforeRead.candidateLinks, evidenceBeforeRead.listRoots, evidenceBeforeRead.emptyMarkers, loading, bootstrapPending, pageScrolled, loginFooter]);
        let accepted: ScopedCapture | undefined;
        let emptyWarnings: string[] = [];
        if (!visibleGate && scoped && (!loading || resultHint || loginFooter) &&
            (lastProjectionKey !== snapshotKey || Date.now() >= retryProjectionAt)) {
          // Even an exception or a navigation race consumes this snapshot
          // attempt. Keep checking lightweight gate evidence between attempts.
          lastProjectionKey = snapshotKey;
          retryProjectionAt = Date.now() + 1_000;
          try {
            const extracted = await readScopedSearch(pageStateBeforeAdvance, lastPageUrl);
            if (extracted?.gate) projectedGate = extracted.gate;
            else if (extracted) {
              snapshotFailure = undefined;
              snapshotTimedOut = false;
              captureStatus = extracted.status;
              // Text can arrive after the links, without changing their count.
              if (pageHasCards || !resultHint && !extracted.cards.length) retryProjectionAt = Infinity;
              projectedGate = extracted.status === "login_required" || extracted.status === "verification_required" ? extracted.status : undefined;
              if (captureStatus === "ready") {
                accepted = extracted;
                lastCardsSignature = cardsSignatureBeforeAdvance = searchCardSignature(accepted.cards, plan.provider);
              } else if (captureStatus === "empty") {
                emptyWarnings = extracted.warnings;
              } else {
                for (const warning of extracted.warnings) if (!allWarnings.includes(warning)) allWarnings.push(warning);
              }
            }
          } catch (error) {
            snapshotFailure = error instanceof NativeDomSnapshotError ? error.code : "protocol_unavailable";
            snapshotTimedOut = classifyHarvestFailure(error) === "timeout";
            retryProjectionAt = Date.now() + 2_000;
          }
        }

        if (signal?.aborted) { stopReason = "cancelled"; break; }
        const evidenceAfterRead = visibleGate || projectedGate ? {} : await readPageEvidence();
        const observedGate = visibleGate ?? projectedGate ?? observationGate(evidenceAfterRead);
        if (observedGate) {
          if (await resolveGate(observedGate)) continue;
          break;
        }
        const footer = loginFooter || accepted?.loginFooter || Boolean(scoped && hasLoginFooter(evidenceAfterRead));
        if (accepted?.cards.length && await publishVisibleCards(accepted, footer)) {
          pageHasCards = true;
          retryProjectionAt = Infinity;
        }
        if (!pageHasCards && captureStatus === "ready") captureStatus = "unknown_layout";
        if (signal?.aborted) { stopReason = "cancelled"; break; }
        // A login footer, unlike a blocking dialog, leaves the current search
        // cards readable. Publish them first, then stop before any further input.
        if (footer) {
          // The list may have finished rendering while the loading shell was
          // sampled. Give that new document a scoped read before stopping.
          if (loading && !loginFooter && !pageHasCards && Date.now() < pageReadinessDeadline) continue;
          if (await resolveGate("login_required")) continue;
          break;
        }
        // Some numbered lists fill employer names after publishing their
        // titles. Keep good cards visible and recheck only unseen job IDs.
        if (pageHasCards && accepted && plan.provider !== "boss") {
          for (const card of accepted.cards) {
            if (card.company?.trim()) continue;
            const identity = reviewedCardIdentity(card.url, plan.provider);
            if (identity && !seenCardKeys.has(identity.id)) missingEmployers.add(identity.id);
          }
          for (const id of missingEmployers) if (seenCardKeys.has(id)) missingEmployers.delete(id);
        }
        if (missingEmployers.size && cards.length < maxCardCap) {
          if (!scoped) { stopReason = "no_progress"; break; }
          if (employerChecks < 2 && Date.now() + 1_000 <= pageReadinessDeadline) {
            employerChecks++;
            await pauseLiveSearchReadiness(1_000, signal);
            lastProjectionKey = undefined;
            continue;
          }
          incompletePage = true;
        }
        if (!pageHasCards && scoped && !loading && !resultHint && !snapshotFailure && captureStatus === "unknown_layout" && plan.provider !== "boss" && !pageScrolled) {
          await cdp.send("Runtime.evaluate", { expression: "window.scrollBy(0, 1200)" }, sessionId).catch(() => undefined);
          pageScrolled = true;
        }
        if (!pageHasCards) {
          const evidence = await readPageEvidence();
          // The projection may reject a redirected document URL; a bounded,
          // allowlisted DOM probe must still distinguish a gate from no jobs.
          const lateGate = observationGate(evidence);
          if (lateGate) {
            if (await resolveGate(lateGate)) continue;
            break;
          }
          if (scoped && hasLoginFooter(evidence)) {
            if (Date.now() < pageReadinessDeadline || await resolveGate("login_required")) continue;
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
          // A bootstrap placeholder can say "no jobs" before the first
          // response. Recheck after initialization, even if its text persists.
          if (captureStatus === "empty" && (bootstrapPending || pendingBootstrapRequests.size > 0
            || [evidenceBeforeRead, evidenceAfterRead, evidence].some(probe => probe.readyState === "loading"))) {
            captureStatus = "unknown_layout";
            retryProjectionAt = Date.now() + 2_000;
          }
          if (captureStatus === "empty") {
            for (const warning of emptyWarnings) if (!allWarnings.includes(warning)) allWarnings.push(warning);
            pagesVisited = page;
            await reportProgress();
            lastStatus = "empty"; stopReason = "exhausted"; break;
          }
          if (captureStatus !== "unknown_layout") { lastStatus = captureStatus; stopReason = "error"; break; }
          // A loading SPA shell is not an empty result page. Keep reading this
          // page within one absolute grace period before any pagination input.
          if (Date.now() >= pageReadinessDeadline && !readinessExtended && (evidence.readyState === "loading" || Number(evidence.loadingIndicators) > 0 || page === 1 && pendingBootstrapRequests.size > 0)) {
            // Real 51JOB dictionary initialization can take ~30s while the
            // document reports complete and has no visible loading indicator.
            const initializing = page === 1 && pendingBootstrapRequests.size > 0;
            // A BOSS cold start can show only its loading shell for over a minute.
            // Wait on that same scoped page, with gate and cancellation checks still active.
            const slowBoss = initializing && plan.provider === "boss" && depth !== "quick" &&
              scoped && Number(evidence.loadingIndicators) > 0;
            const extra = slowBoss ? 112_000 : initializing ? 32_000 : 12_000;
            pageReadinessDeadline += extra;
            pageReadinessBudgetMs += extra;
            readinessExtended = true;
            if (initializing) allWarnings.push(`平台初始化资源尚在返回，已在后台有界延长首次读取至最多 ${pageReadinessBudgetMs / 1000} 秒；未刷新页面或跳过登录验证。`);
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
        if (cards.length > 0) {
          lastStatus = "ready";
        }
        const recoveredObservation = reloadObservations.get(page);
        if (recoveredObservation) recoveredObservation.recovered = true;
        const cardsAddedThisCapture = cards.length - cardsBeforeCapture;
        if (plan.provider === "boss" && cardsAddedThisCapture > 0) noProgressScrolls = 0;
        if (plan.provider !== "boss" && page > 1 && cards.length === pageStartCardCount) noProgressPages++;
        else if (cards.length > pageStartCardCount) noProgressPages = 0;
        if (noProgressPages >= 2) {
          stopReason = "no_progress";
          break;
        }

        // Advance to next page if not on final page
        if (cards.length >= maxCardCap) { stopReason = "card_limit"; break; }
        // BOSS has one virtual page; its continuation is governed by the
        // independent scroll budget below rather than the numbered-page cap.
        if (plan.provider !== "boss" && page >= pageLimit) { stopReason = "page_limit"; break; }
        if (signal?.aborted) { stopReason = "cancelled"; break; }

        if (plan.provider === "boss" && scrollSteps >= maxScrollSteps) { stopReason = "scroll_limit"; break; }
        // Publishing progress may await an asynchronous consumer. Recheck
        // the current document immediately before any click or list scroll.
        const beforeInput = await readPageEvidence();
        const inputGate = observationGate(beforeInput) ?? (hasLoginFooter(beforeInput) ? "login_required" : undefined);
        if (signal?.aborted) { stopReason = "cancelled"; break; }
        if (inputGate) {
          if (await resolveGate(inputGate)) continue;
          break;
        }
        const nextPageFailedScriptsBaseline = failedScripts;
        const advance = await clickPlatformNextPage(cdp, sessionId, plan.platform);
        if (advance.kind === "scroll" && (advance.advanced || plan.provider === "boss" && advance.exhausted)) {
          if (advance.advanced) scrollSteps++;
          // BOSS may append cards or a login footer after reaching scrollHeight.
          else await pauseLiveSearchReadiness(350, signal);
          const { capture, evidence = {}, loginFooter: footerBefore } = await readAfterScroll(advance.advanced);
          if (signal?.aborted) { stopReason = "cancelled"; break; }
          const gate = capture?.gate ?? observationGate(evidence) ?? (capture?.status === "verification_required" || capture?.status === "login_required" ? capture.status : undefined);
          if (gate) {
            if (await resolveGate(gate)) continue;
            break;
          }
          const footerAfterScroll = footerBefore || capture?.loginFooter || hasLoginFooter(evidence);
          const added = capture?.status === "ready" ? await publishVisibleCards(capture, footerAfterScroll) : 0;
          if (!added) await reportProgress();
          if (signal?.aborted) { stopReason = "cancelled"; break; }
          if (footerAfterScroll) {
            if (await resolveGate("login_required")) continue;
            break;
          }
          // Only stalled bottom checks consume the no-progress tolerance.
          if (advance.advanced || added) {
            noProgressScrolls = 0;
            if (scrollSteps >= maxScrollSteps) { stopReason = "scroll_limit"; break; }
            continue;
          }
          const loading = await isBOSSListLoading(cdp, sessionId) || [...pendingBootstrapRequests].some(id => {
            const type = requestTypes.get(id);
            return type === "XHR" || type === "Fetch";
          });
          if (signal?.aborted) { stopReason = "cancelled"; break; }
          const boundary = decideBossScrollBoundary({
            addedCards: added,
            loading,
            noProgressAttempts: noProgressScrolls,
          });
          if (boundary === "continue") {
            noProgressScrolls++;
            await pauseLiveSearchReadiness(350, signal);
            continue;
          }
          stalledAtBottom = true;
          stopReason = boundary;
          allWarnings.push("BOSS直聘列表暂未新增可核对的职位，无法确认已到列表末尾，已保留现有结果。");
          break;
        }
        const nextUrl = pageUrls[page];
        const decision = decideLiveBatchAdvance({
          advance,
          provider: plan.provider,
          currentPage: page,
          pageLimit,
          nextPageUrl: nextUrl,
          currentPageUrl: lastPageUrl,
          cancelled: signal?.aborted,
          cardLimitReached: cards.length >= maxCardCap,
        });
        if (decision.action === "stop") { stopReason = decision.stopReason; break; }
        if (decision.action === "continue-page" || decision.action === "navigate-page") {
          attemptedPage = page + 1;
          const expected = decision.action === "navigate-page" ? decision.pageUrl : nextUrl;
          const readGate = async () => observationGate(await readPageEvidence());
          const prepareNavigation = async () => {
            const gate = await readGate();
            if (gate || signal?.aborted) return gate;
            await cdp.send("Page.stopLoading", {}, sessionId).catch(() => {});
            return readGate();
          };
          const waitForTransition = async (expectedPageUrl?: string, timeoutMs?: number): Promise<LiveSearchPageTransition> => {
            if (!pageStateBeforeAdvance) return { advanced: false };
            let clickedLoaderId: string | undefined;
            const result = await waitForLiveSearchPageTransition({
              before: pageStateBeforeAdvance,
              beforeCardsSignature: cardsSignatureBeforeAdvance,
              ...(expectedPageUrl ? { expectedPageUrl } : {}),
              provider: plan.provider,
              readState: async () => {
                const state = await readState();
                return state && matchesSearchScope(state.url, plan.url) ? state : undefined;
              },
              readCards: async (url) => {
                // A site click can replace the document without a Page.navigate
                // receipt. Sample its loader inside the paired state checks.
                if (!expectedPageUrl && expectedLoaderId) {
                  const frame = await readMainFrame();
                  if (frame?.url !== url || !frame.loaderId || mainFrameId && frame.id !== mainFrameId) return [];
                  clickedLoaderId = frame.loaderId;
                }
                return extractCardsViaEvaluate(cdp, sessionId!, plan.platform, url);
              },
              readGate,
              signal,
              ...(expectedPageUrl ? { isLoading: stillLoading } : {}),
              ...(timeoutMs ? { timeoutMs } : {}),
            });
            if (result.advanced && clickedLoaderId) expectedLoaderId = clickedLoaderId;
            return result;
          };
          let transition: LiveSearchPageTransition;
          if (decision.action === "continue-page") {
            transition = await confirmLiveSearchPageAdvance({
              provider: plan.provider, signal,
              ...(expected ? { expectedPageUrl: expected } : {}),
              waitForTransition,
              navigateTo: async (pageUrl) => {
                const gate = await prepareNavigation();
                if (gate || signal?.aborted) return gate;
                await navigateSearch(pageUrl, 7000);
              },
            });
          } else {
            const gate = await prepareNavigation();
            if (signal?.aborted) { stopReason = "cancelled"; break; }
            if (gate) transition = { advanced: false, gate };
            else {
              try {
                await navigateSearch(decision.pageUrl, 7000);
              } catch (error) {
                if (classifyHarvestFailure(error) !== "timeout") throw error;
                // A protocol timeout can precede a successful navigation.
                // Observe the same target without replaying the command.
                navigationCommandFailed = true;
                operationTimedOut = true;
              }
              transition = await waitForTransition(decision.pageUrl);
            }
          }
          if (!transition.advanced && !transition.gate && expected && await recoverScriptShell(page + 1, expected, nextPageFailedScriptsBaseline)) {
            transition = await waitForTransition(expected);
          }
          if (!transition.advanced) {
            if (transition.gate) {
              lastStatus = transition.gate;
              preserveTargetForInteractiveLogin = transition.gate !== "error";
              stopReason = gateStopReason(transition.gate);
              break;
            }
            stopReason = signal?.aborted ? "cancelled" : operationTimedOut ? "error" : "no_progress";
            allWarnings.push("未能确认下一页及其岗位卡片已更新。为避免将旧页数据归到新页，已停止本平台采集。");
            break;
          }
          if (operationTimedOut) {
            navigationTimeoutObservations.push({
              ...await readPageEvidence(), page: Math.min(50, attemptedPage), phase: "pagination", failure: "timeout",
              verifiedCards: cards.length, pendingRequests: pendingRequests.size, failedRequests, failedDocuments,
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
    if (incompletePage) {
      if (stopReason === "exhausted") stopReason = "no_progress";
      allWarnings.push("部分职位在复核后仍缺少公司名称，已保留核实过的卡片，无法确认完整覆盖。");
    }

    let failureKind: LiveBatchCoverage["failureKind"];

    const diagnosticObservations = [...reloadObservations.values(), ...navigationTimeoutObservations];
    if (["no_progress", "gate", "error"].includes(stopReason)) {
      let pageEvidence: Record<string, unknown> = {};
      try {
        const observation = await cdp.send<{ result?: { value?: Record<string, unknown> } }>("Runtime.evaluate", { expression: HARVEST_PAGE_OBSERVATION, returnByValue: true }, sessionId, 2000);
        pageEvidence = observation.result?.value ?? {};
      } catch { /* unavailable is itself useful; never retain the error text */ }
      const failure = stopReason === "gate" && lastStatus === "verification_required" ? "verification"
        : stopReason === "gate" && lastStatus === "login_required" ? "login"
        : stopReason === "gate" && lastStatus === "error" ? "platform_limit"
        : ["login", "verification", "platform_limit"].includes(String(pageEvidence.failure)) ? pageEvidence.failure
        : documentStatus && documentStatus >= 400 ? classifyHarvestFailure(undefined, documentStatus)
        : operationTimedOut || snapshotTimedOut ? "timeout"
        : pageEvidence.route === "browser_error" ? "network"
        : pageEvidence.route === "blank" ? failedRequests > 0 ? "network" : "unknown"
        : incompletePage ? "layout"
        : pageEvidence.readyState === "loading" || Number(pageEvidence.loadingIndicators) > 0 ? "timeout"
        : stalledAtBottom || !pageEvidence.readyState ? "unknown"
        : page > 1 || cards.length > 0 ? (plan.provider === "boss" ? "layout" : "pagination")
        : failedRequests > 0 ? "network" : "layout";
      const finalPageState = await readLiveSearchPageState(cdp, sessionId, plan.provider);
      diagnosticObservations.push({ ...pageEvidence, snapshotFailure, page: Math.min(50, attemptedPage), phase: cards.length ? plan.provider === "boss" ? "scroll" : "pagination" : "initial", failure, verifiedCards: cards.length, pendingRequests: pendingRequests.size, failedRequests, failedDocuments, failedScripts, failedDataRequests, limitedDataResponses, navigationAttempts: blankRecoveryUsed || reloadObservations.has(attemptedPage) ? 2 : 1, navigationCommandFailed, ...(documentStatus ? { httpStatus: documentStatus } : {}), ...(lastPageState && finalPageState ? { pageUrlChanged: lastPageState.url !== finalPageState.url, pageMarkerChanged: lastPageState.marker !== finalPageState.marker } : {}) });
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

    if (plan.provider === "boss" && stopReason === "gate" && lastStatus === "login_required") {
      allWarnings.push(`${cards.length ? `已保留 ${cards.length} 张可核对的职位卡片。` : ""}BOSS直聘要求登录才能查看更多职位，请本人登录后继续采集。`);
    }
    if (cards.length > 0) {
      return {
        provider: plan.provider,
        platform: plan.platform,
        pageUrl: plan.url,
        status: "ready",
        cards,
        rawCardCount: rawCardIds.size,
        warnings: allWarnings,
        coverage: createLiveBatchCoverage({ pagesVisited, scrollSteps, scrollLimit: maxScrollSteps, pageLimit: liveBatchProviderPageBudget(plan.provider, depth, maxPages), cardLimit: maxCardCap, stopReason, failureKind }),
      };
    }

    if (rawCardIds.size > 0 && cards.length === 0 && stopReason !== "gate") {
      lastStatus = "unknown_layout";
      allWarnings.push("页面检测到岗位候选，但没有任何卡片通过来源链接与字段证据校验；不将其记为零岗位。");
    }

    return {
      provider: plan.provider,
      platform: plan.platform,
      pageUrl: reviewedCardsSearchPage(lastPageUrl, plan.provider) ? lastPageUrl : plan.url,
      status: lastStatus,
      cards: [],
      rawCardCount: rawCardIds.size,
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
