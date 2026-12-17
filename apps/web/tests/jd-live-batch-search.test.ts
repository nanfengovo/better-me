import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import {
  buildLiveBatchSearchPlans,
  clickPlatformNextPage,
  captureProviderViaNativeCdp,
  confirmLiveSearchPageAdvance,
  createLiveBatchCoverage,
  decideBossScrollBoundary,
  decideLiveBatchAdvance,
  extractCardsViaEvaluate,
  fetchLinkedInDirect,
  isCompleteLinkedInEmptyResult,
  isFirstPlatformPage,
  liveBatchCardBudget,
  liveBatchPageBudget,
  liveBatchProviderPageBudget,
  liveBatchScrollBudget,
  mapWithConcurrency,
  LiveBatchSearchInputSchema,
  getPlatformExpandedUrls,
  isHarvestBootstrapRequest,
  sanitizeProgressCardBatches,
  sanitizeReviewedCards,
} from "../server/jd-live-batch-search";
import type { NativeCdp } from "../server/jd-native-cdp";
import type { JobSearchCard } from "../server/jd-search-capture";
import { HarvestVisualRecovery } from "../server/jd-harvest-visual";
import { captureManagedLiveSearch, focusManagedLiveSearchGate } from "../server/jd-managed-live-search";
import type { PersistentJobPageLease } from "../server/jd-persistent-browser";

function cdpReturning(value: unknown, shouldThrow = false): NativeCdp {
  return {
    async send<T>() {
      if (shouldThrow) throw new Error("synthetic CDP failure");
      return { result: { value } } as T;
    },
    on() { return () => {}; },
    close() {},
    connected: true,
  };
}

test("bootstrap waiting recognizes only exact HTTPS platform hosts and bounded request types", () => {
  assert.equal(isHarvestBootstrapRequest("51job", "XHR", "https://cupid.51job.com/open/noauth/dictionary/batch-dictionary"), true);
  assert.equal(isHarvestBootstrapRequest("boss", "Script", "https://static.zhipin.com/app.js"), true);
  for (const url of ["http://cupid.51job.com/a", "https://cupid.51job.com.evil.test/a", "https://u:p@cupid.51job.com/a", "https://cupid.51job.com:444/a", "chrome-extension://example/a", "invalid"]) {
    assert.equal(isHarvestBootstrapRequest("51job", "XHR", url), false);
  }
  assert.equal(isHarvestBootstrapRequest("51job", "Image", "https://cupid.51job.com/a"), false);
});

test("BOSS waits for a slow visible first-party bootstrap and stops at a subsequent gate", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const url = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100";
  let listener: Parameters<NativeCdp["on"]>[0] = () => {};
  let navigations = 0;
  const cdp: NativeCdp = { ...cdpReturning(undefined), on(callback) { listener = callback; return () => {}; },
    async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "Target.createTarget") return { targetId: "test" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "slow" } as T;
      if (method === "Page.navigate") {
        navigations++;
        listener({ method: "Network.requestWillBeSent", sessionId: "slow", params: { requestId: "bundle",
          type: "Script", request: { url: "https://static.zhipin.com/app.js" } } });
      }
      if (method === "Runtime.evaluate") return { result: { value: String(params?.expression).includes("marker:") ? { url, marker: "" }
        : { readyState: "complete", route: "search", failure: Date.now() >= 95_000 ? "verification" : "unknown", loadingIndicators: 1 } } } as T;
      return {} as T;
    } };
  let settled = false;
  const pending = captureProviderViaNativeCdp(cdp, { provider: "boss", platform: "BOSS直聘", url }, [], "C#", undefined,
    0, "standard", 1, undefined, undefined, async () => undefined).finally(() => { settled = true; });
  for (let n = 0; n < 500 && !settled; n++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
  assert.equal(settled, true);
  const result = await pending;
  assert.equal(result.status, "verification_required");
  assert.equal(result.coverage.pagesVisited, 0);
  assert.equal(navigations, 1);
  assert.ok(Date.now() < 98_000);
});

for (const completion of ["empty", "login", "hung", "unrelated"] as const) {
  test(`first-party bootstrap grace handles ${completion} without reload, focus or unbounded waiting`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const url = "https://we.51job.com/pc/search?keyword=C%23&jobArea=020000&searchType=2";
    const started = Date.now();
    let navigations = 0, focused = 0, dictionaryFinished = false;
    let listener: Parameters<NativeCdp["on"]>[0] = () => {};
    const cdp: NativeCdp = { ...cdpReturning(undefined), on(callback) { listener = callback; return () => {}; }, async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      const complete = completion !== "hung" && Date.now() - started >= 32_000;
      if (complete && !dictionaryFinished) {
        dictionaryFinished = true;
        listener({ method: "Network.loadingFinished", sessionId: "bootstrap-session", params: { requestId: "dictionary" } });
      }
      if (method === "Target.createTarget") return { targetId: "readiness-target" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "bootstrap-session" } as T;
      if (method === "Target.activateTarget") focused++;
      if (method === "Page.navigate") { navigations++; listener({ method: "Network.requestWillBeSent", sessionId: "bootstrap-session", params: { requestId: "dictionary", type: "XHR", request: { url: completion === "unrelated" ? "https://analytics.example.test/pixel" : "https://cupid.51job.com/open/noauth/dictionary/batch-dictionary" } } }); }
      if (method === "DOMSnapshot.captureSnapshot") return readinessSnapshot(url, complete && completion === "empty" ? "暂无匹配岗位" : "合成初始化界面") as T;
      if (method === "Runtime.evaluate") return { result: { value: String(params?.expression).includes("marker:") ? { url, marker: "" }
        : String(params?.expression).includes("candidateLinks:") ? { readyState: "complete", route: "search", failure: complete && completion === "login" ? "login" : "unknown", loadingIndicators: 0, emptyMarkers: Number(complete && completion === "empty") }
        : [] } } as T;
      return {} as T;
    } };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider: "51job", platform: "51JOB", url }, [], "C#", undefined, 0, "quick", 1,
      async () => { focused++; return true; }, undefined, async () => undefined).finally(() => { settled = true; });
    for (let n = 0; n < 200 && !settled; n++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.equal(settled, true);
    const result = await pending;
    assert.equal(result.status, completion === "empty" ? "empty" : completion === "login" ? "login_required" : "unknown_layout");
    assert.equal(navigations, 1); assert.equal(focused, 0);
    assert.ok(Date.now() - started < 45_000);
    if (completion === "unrelated") assert.ok(Date.now() - started < 12_000, "analytics cannot extend readiness");
  });
}

for (const outcome of ["recovered", "gate", "declined", "not-enabled"] as const) {
  test(`unknown-layout collector visual seam handles ${outcome} without fabricating cards or focusing Chrome`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const pageUrl = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
    let recovered = false, visualCalls = 0, focused = 0;
    const recovery = new HarvestVisualRecovery();
    recovery.recover = async () => { visualCalls++; recovered = outcome === "recovered" && visualCalls === 1;
      return { changed: recovered, reason: "synthetic", ...(outcome === "gate" ? { gate: "verification" as const } : {}) }; };
    const cdp: NativeCdp = { ...cdpReturning(undefined), async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "Target.createTarget") return { targetId: "readiness-target" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "owned-visual-session" } as T;
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "readiness-target", type: "page", url: pageUrl }] } as T;
      if (method === "Target.activateTarget") focused++;
      if (method === "DOMSnapshot.captureSnapshot") return readinessSnapshot(pageUrl, recovered ? "暂无匹配岗位" : "合成未知界面") as T;
      if (method === "Runtime.evaluate") { const expression = String(params?.expression);
        return { result: { value: expression.includes("marker:") ? { url: pageUrl, marker: "" }
          : expression.includes("candidateLinks:") ? { readyState: "complete", route: "search", failure: "unknown", loadingIndicators: 0 }
          : [] } } as T;
      }
      return {} as T;
    } };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider: "51job", platform: "51JOB", url: pageUrl }, [], "Java", undefined, 0, "quick", 1,
      async () => { focused++; return true; }, undefined, (async () => undefined) as never, undefined, outcome === "not-enabled" ? undefined : recovery).finally(() => { settled = true; });
    for (let n = 0; n < 160 && !settled; n++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
    const result = await pending;
    assert.equal(visualCalls, outcome === "not-enabled" ? 0 : 1);
    assert.equal(focused, 0); assert.equal(result.cards.length, 0);
    assert.equal(result.status, outcome === "recovered" ? "empty" : outcome === "gate" ? "verification_required" : "unknown_layout");
    assert.equal(result.coverage.stopReason, outcome === "recovered" ? "exhausted" : outcome === "gate" ? "gate" : "no_progress");
  });
}

function card(index: number, pageUrl: string): JobSearchCard {
  const url = `https://jobs.51job.com/shanghai/${100000000 + index}.html`;
  const title = `Java 工程师 ${index}`;
  const company = `公司 ${index}`;
  const cardText = `${title} ${company} 上海`;
  return {
    platform: "51JOB", url, title, company, locationText: "上海", cardText,
    evidence: {
      pageUrl,
      cardSelector: ".joblist-item",
      fields: [
        { field: "url", selector: "a", text: url },
        { field: "title", selector: ".jobname", text: title },
        { field: "company", selector: ".company-name", text: company },
        { field: "locationText", selector: ".job-area", text: "上海" },
      ],
    },
  };
}

test("live batch accepts the actual standard and deep page budgets", () => {
  assert.equal(LiveBatchSearchInputSchema.safeParse({ keyword: "Java", visualFallback: true }).success, false);
  assert.equal(LiveBatchSearchInputSchema.safeParse({ keyword: "Java", visualFallback: true, collectionSessionId: "4d5d9792-76b2-48ed-b724-a2e6f5ae211a" }).success, true);
  for (const maxPages of [15, 30, 50]) {
    assert.equal(LiveBatchSearchInputSchema.safeParse({ keyword: "Java", depth: "deep", maxPages }).success, true);
  }
  assert.equal(LiveBatchSearchInputSchema.safeParse({ keyword: "Java", maxPages: 51 }).success, false);
});
test("live batch rejects unknown region identifiers instead of silently removing the location filter", () => {
  assert.equal(LiveBatchSearchInputSchema.safeParse({ keyword: "C#", regionId: "cn-shanghai" }).success, true);
  assert.equal(LiveBatchSearchInputSchema.safeParse({ keyword: "C#", regionId: "上海" }).success, true);
  const invalid = LiveBatchSearchInputSchema.safeParse({ keyword: "C#", regionId: "020" });
  assert.equal(invalid.success, false);
  if (!invalid.success) assert.deepEqual(invalid.error.issues[0]?.path, ["regionId"]);
});

test("page and card budgets match the UI modes and deep defaults are not silently reduced", () => {
  assert.deepEqual(["quick", "standard", "deep"].map((depth) => liveBatchPageBudget(depth as "quick" | "standard" | "deep")), [5, 20, 50]);
  assert.deepEqual(["quick", "standard", "deep"].map((depth) => liveBatchCardBudget(depth as "quick" | "standard" | "deep")), [500, 1500, 3000]);
  assert.equal(liveBatchPageBudget("deep", 35), 35);
  assert.equal(liveBatchPageBudget("deep", 80), 50);
  assert.equal(liveBatchProviderPageBudget("boss", "deep"), 1, "BOSS uses virtual scroll rather than a numbered-page budget");
  assert.equal(liveBatchProviderPageBudget("liepin", "deep"), 50);
  assert.deepEqual(
    ["quick", "standard", "deep"].map((depth) => liveBatchScrollBudget("boss", depth as "quick" | "standard" | "deep")),
    [20, 80, 300],
  );
  assert.equal(liveBatchScrollBudget("51job", "deep"), 0, "numbered-page providers do not use a virtual scroll budget");
});

test("platform work can run concurrently within a bounded worker limit while preserving result order", async () => {
  let active = 0;
  let maximumActive = 0;
  const output = await mapWithConcurrency([40, 10, 30, 20], 2, async (value) => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, value));
    active--;
    return value;
  });
  assert.equal(maximumActive, 2);
  assert.deepEqual(output, [40, 10, 30, 20]);
});

test("a reused browser tab must start at its first search page before page coverage is counted", () => {
  assert.equal(isFirstPlatformPage("https://we.51job.com/pc/search?keyword=Java", "51job"), true);
  assert.equal(isFirstPlatformPage("https://we.51job.com/pc/search?keyword=Java&pageNum=1", "51job"), true);
  assert.equal(isFirstPlatformPage("https://we.51job.com/pc/search?keyword=Java&pageNum=8", "51job"), false);
  assert.equal(isFirstPlatformPage("https://www.liepin.com/zhaopin/?key=Java&currentPage=0", "liepin"), true);
  assert.equal(isFirstPlatformPage("https://www.liepin.com/zhaopin/?key=Java&currentPage=1", "liepin"), false);
  assert.equal(isFirstPlatformPage("https://www.zhipin.com/web/geek/job?query=Java", "boss"), true);
});

test("LinkedIn is explicitly empty only when every fetched page proves empty", () => {
  assert.equal(isCompleteLinkedInEmptyResult(["empty", "empty"], 0, 2, 5), true);
  assert.equal(isCompleteLinkedInEmptyResult(["empty", "empty"], 0, 5, 5), false, "a page-budget stop is partial, even if all fetched pages were empty");
  assert.equal(isCompleteLinkedInEmptyResult(["empty", "unknown_layout"], 0, 2, 5), false);
  assert.equal(isCompleteLinkedInEmptyResult(["empty", "empty"], 1, 2, 5), false);
  assert.equal(isCompleteLinkedInEmptyResult([], 0, 0, 5), false);
});

for (const second of ["authwall", "verification", "limit", "incomplete", "unknown", "empty"] as const) {
  test(`LinkedIn counts reviewed pages and preserves earlier cards on a 200 ${second} response`, async () => {
    const url = "https://www.linkedin.com/jobs/search/?keywords=software";
    const job = (id: number, employer: string) => `<li class="base-search-card">
      <a href="https://www.linkedin.com/jobs/view/${id}/"><h3 class="base-search-card__title">Software Engineer</h3></a>
      <span class="base-search-card__subtitle">${employer}</span></li>`;
    const html = {
      authwall: "<main>Sign in to view jobs</main>",
      verification: "<main>Please verify that you are human</main>",
      limit: "<title>Access Denied</title><main>Too many requests</main>",
      incomplete: job(111112, ""),
      unknown: "<main>Unrecognized page</main>",
      empty: '<div class="jobs-search-no-results">No jobs found</div>',
    };
    const progress: number[][] = [];
    const result = await fetchLinkedInDirect({ provider: "linkedin", platform: "LinkedIn", url }, "software",
      undefined, "quick", 2, event => { progress.push([event.pagesVisited, event.cardsCaptured]); },
      [async requested => {
        if (new URL(requested).searchParams.get("start") !== "25") return new Response(job(111111, "Example Company"));
        const response = new Response(html[second]);
        if (second === "authwall") Object.defineProperty(response, "url", { value: "https://www.linkedin.com/authwall" });
        return response;
      }], async () => undefined);
    const expectedPages = second === "empty" ? 2 : 1;
    assert.equal(result.coverage.pagesVisited, expectedPages);
    assert.equal(result.cards.length, 1);
    assert.deepEqual(progress.at(-1), [expectedPages, 1]);
    const gate = second === "authwall" ? "login" : second === "verification" ? "verification" : second === "limit" ? "platform_limit" : undefined;
    assert.equal(result.coverage.stopReason, gate ? "gate" : second === "empty" ? "page_limit" : "no_progress");
    assert.equal(result.coverage.failureKind, gate ?? (second === "empty" ? undefined : "layout"));
    assert.equal(result.coverage.partial, true);
  });
}

for (const scenario of ["short-block", "title-challenge", "inline-challenge", "hidden", "role-title", "challenge-over-list"] as const) {
  test(`LinkedIn 200 detects page gates and preserves legitimate cards: ${scenario}`, async () => {
    const url = "https://www.linkedin.com/jobs/search/?keywords=software";
    const job = `<li class="base-search-card"><a href="https://www.linkedin.com/jobs/view/111111/">
      <h3 class="base-search-card__title">${scenario === "role-title" ? "Security Verification Engineer" : "Software Engineer"}</h3></a>
      <span class="base-search-card__subtitle">Example Company</span></li>`;
    const html = {
      "short-block": "<main>Access Denied</main>",
      "title-challenge": "<title>Security Verification</title><main>Are you human?</main>",
      "inline-challenge": "<main>Are you human?</main>",
      hidden: '<script>Access Denied</script><h1 hidden>Access Denied</h1><h1 style="display:none">Too many requests</h1>' + job,
      "role-title": job,
      "challenge-over-list": "<title>Security Verification</title><main>Are you human?</main>" + job,
    };
    let requests = 0, retries = 0;
    const result = await fetchLinkedInDirect({ provider: "linkedin", platform: "LinkedIn", url }, "software", undefined,
      "quick", 8, undefined, [async () => { requests++; return new Response(html[scenario]); },
        async () => { retries++; return new Response(job); }], async () => undefined);
    const blocked = scenario !== "hidden" && scenario !== "role-title";
    assert.equal(requests, blocked ? 4 : 8);
    assert.equal(retries, 0);
    assert.equal(result.coverage.failureKind, blocked ? scenario === "short-block" ? "platform_limit" : "verification" : undefined);
    assert.equal(result.coverage.pagesVisited, blocked ? 0 : 8);
    assert.equal(result.cards.length, blocked ? 0 : 1);
    assert.equal(result.coverage.stopReason, blocked ? "gate" : "page_limit");
  });
}

test("page URL expansion contains only the requested keyword and exactly the bounded primary pages", () => {
  const base = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
  const pages = getPlatformExpandedUrls("51job", base, "Java", 20);
  assert.equal(pages.length, 20);
  assert.ok(pages.every((url) => new URL(url).searchParams.get("keyword") === "Java"));
  assert.deepEqual(pages.slice(0, 4).map((url) => new URL(url).searchParams.get("pageNum")), [null, "2", "3", "4"]);

  const liepinPages = getPlatformExpandedUrls("liepin", "https://www.liepin.com/zhaopin/?key=Java", "Java", 4);
  assert.equal(liepinPages.length, 4);
  assert.deepEqual(liepinPages.map((url) => new URL(url).searchParams.get("currentPage")), [null, "1", "2", "3"]);
});

test("deep live sanitization does not silently stop at 500 cards and keeps each card's real page provenance", () => {
  const firstPage = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2&pageNum=1";
  const secondPage = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2&pageNum=2";
  const input = Array.from({ length: 620 }, (_, index) => card(index, index < 50 ? firstPage : secondPage));
  const results = sanitizeReviewedCards(input, "51job", "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2", "Java");
  assert.equal(results.length, 620);
  assert.equal(results[0]!.evidence.pageUrl, firstPage);
  assert.equal(results[50]!.evidence.pageUrl, secondPage);
  assert.ok(results.every((result) => !result.cardText.includes("平台检索意图命中")));
});

test("progress card batches contain only reviewed cards, preserve source pages, and cap each batch at 50", () => {
  const firstPage = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2&pageNum=1";
  const secondPage = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2&pageNum=2";
  const raw = Array.from({ length: 102 }, (_, index) => card(index, index < 51 ? firstPage : secondPage));
  raw[100]!.url = "https://example.invalid/job/123";
  const published = new Set<string>();
  const batches = sanitizeProgressCardBatches(raw, "51job", firstPage, "Java", 3000, published);
  assert.deepEqual(batches.map((batch) => batch.length), [50, 50, 1]);
  assert.equal(batches.flat().length, 101, "invalid cross-origin card is never sent in progress");
  assert.equal(batches[0]![0]!.evidence.pageUrl, firstPage);
  assert.equal(batches[1]![0]!.evidence.pageUrl, firstPage);
  assert.equal(batches[1]![1]!.evidence.pageUrl, secondPage);
  assert.deepEqual(sanitizeProgressCardBatches([raw[0]!, card(103, secondPage)], "51job", secondPage, "Java", 3000, published).flat().map((item) => item.evidence.pageUrl), [secondPage], "already published cards are not sent twice");
});

test("deep live cards keep excerpts bounded while preserving the card's verified key fields", () => {
  const pageUrl = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
  const input = card(999, pageUrl);
  input.cardText = `${input.title} ${input.company} 上海 20-30K ${"长描述".repeat(4_000)}`;
  const [result] = sanitizeReviewedCards([input], "51job", pageUrl, "Java");
  assert.ok(result);
  assert.ok(result.cardText.length <= 1_200);
  assert.ok(result.cardText.includes(result.title));
  assert.ok(result.cardText.includes(result.company));
  assert.ok(result.cardText.includes("上海"));
  assert.equal(result.locationText, "上海");
});

test("pagination decisions distinguish no-advance objects from a successful page advance", () => {
  const currentPageUrl = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
  const nextPageUrl = `${currentPageUrl}&pageNum=2`;
  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: false, kind: "page", exhausted: false }, provider: "51job", currentPage: 1,
    pageLimit: 15, nextPageUrl, currentPageUrl,
  }), { action: "navigate-page", pageUrl: nextPageUrl });
  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: true, kind: "page", exhausted: false }, provider: "51job", currentPage: 1,
    pageLimit: 15, nextPageUrl, currentPageUrl,
  }), { action: "continue-page" });
});

test("CDP page advance preserves exhausted and no-advance results instead of treating result objects as truthy success", async () => {
  const exhausted = await clickPlatformNextPage(
    cdpReturning({ advanced: false, kind: "page", exhausted: true }), "session", "51JOB",
  );
  assert.deepEqual(exhausted, { advanced: false, kind: "page", exhausted: true });
  assert.deepEqual(decideLiveBatchAdvance({
    advance: exhausted,
    provider: "51job",
    currentPage: 2,
    pageLimit: 15,
    currentPageUrl: "https://we.51job.com/pc/search?keyword=Java&pageNum=2",
    nextPageUrl: "https://we.51job.com/pc/search?keyword=Java&pageNum=3",
  }), { action: "stop", stopReason: "exhausted" });

  const noAdvance = await clickPlatformNextPage(
    cdpReturning({ advanced: false, kind: "page", exhausted: false }), "session", "51JOB",
  );
  assert.deepEqual(noAdvance, { advanced: false, kind: "page", exhausted: false });
  assert.deepEqual(decideLiveBatchAdvance({
    advance: noAdvance,
    provider: "51job",
    currentPage: 2,
    pageLimit: 15,
    currentPageUrl: "https://we.51job.com/pc/search?keyword=Java&pageNum=2",
    nextPageUrl: "https://we.51job.com/pc/search?keyword=Java&pageNum=3",
  }), { action: "navigate-page", pageUrl: "https://we.51job.com/pc/search?keyword=Java&pageNum=3" });

  const failedRead = await clickPlatformNextPage(cdpReturning(undefined, true), "session", "51JOB");
  assert.deepEqual(failedRead, { advanced: false, kind: "page", exhausted: false });
});

test("BOSS virtual-list scrolling does not equate the current scroll height with complete coverage", async () => {
  const currentPageUrl = "https://www.zhipin.com/web/geek/job?query=Java&city=101020100";
  const scrolled = await clickPlatformNextPage(
    cdpReturning({ advanced: true, kind: "scroll", exhausted: false }), "session", "BOSS直聘",
  );
  assert.deepEqual(scrolled, { advanced: true, kind: "scroll", exhausted: false });
  assert.deepEqual(decideLiveBatchAdvance({
    advance: scrolled, provider: "boss", currentPage: 1,
    pageLimit: 15, currentPageUrl,
  }), { action: "continue-scroll" });

  const atEnd = await clickPlatformNextPage(
    cdpReturning({ advanced: false, kind: "scroll", exhausted: true }), "session", "BOSS直聘",
  );
  assert.deepEqual(atEnd, { advanced: false, kind: "scroll", exhausted: true });
  assert.deepEqual(decideLiveBatchAdvance({
    advance: atEnd, provider: "boss", currentPage: 1, pageLimit: 15,
    currentPageUrl,
    nextPageUrl: "https://www.zhipin.com/web/geek/job?query=Java&city=101020100&page=2",
  }), { action: "stop", stopReason: "no_progress" });

  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: false, kind: "scroll", exhausted: false }, provider: "boss", currentPage: 1,
    pageLimit: 15, currentPageUrl,
    nextPageUrl: "https://www.zhipin.com/web/geek/job?query=Java&city=101020100&page=2",
  }), { action: "stop", stopReason: "no_progress" });
});

test("BOSS scroll confirms actual movement and dispatches the event to the list root", async () => {
  for (const allowsScroll of [true, false]) {
    let top = 0;
    let listEvents = 0;
    let windowEvents = 0;
    const body = {};
    const root = {
      parentElement: body, scrollHeight: 1800, clientHeight: 600,
      get scrollTop() { return top; },
      set scrollTop(value: number) { if (allowsScroll) top = value; },
      dispatchEvent() { listEvents++; },
    };
    const card = { parentElement: root, scrollHeight: 120, clientHeight: 120 };
    const cdp: NativeCdp = {
      ...cdpReturning(undefined),
      async send<T>(_method: string, params?: Record<string, unknown>): Promise<T> {
        const value = runInNewContext(String(params?.expression), {
          document: {
            body, scrollingElement: {}, documentElement: {},
            querySelector: (selector: string) => selector.includes("job-card-wrapper") ? card : null,
          },
          window: { dispatchEvent() { windowEvents++; } },
          getComputedStyle: () => ({ overflowY: "auto" }),
          Event,
        });
        return { result: { value } } as T;
      },
    };
    const result = await clickPlatformNextPage(cdp, "session", "BOSS直聘");
    assert.equal(result.advanced, allowsScroll, "a requested scroll must not count when scrollTop did not move");
    assert.equal(result.kind, "scroll");
    assert.equal(listEvents, 1);
    assert.equal(windowEvents, 0, "the detail/document scroll listener must not replace the list-root listener");
  }
});

test("BOSS scroll and quick probe use the new job list, excluding the adjacent job detail", async () => {
  const dom = new Window();
  try {
    const { document } = dom;
    const pageUrl = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100";
    document.body.innerHTML = `
      <aside class="job-card-wrapper"><a class="job-name" href="/job_detail/wrong.html">详情推荐</a><span class="company-name">详情公司</span><button class="btn-next"></button></aside>
      <div class="job-list-container"><div class="rec-job-list"><div class="card-area"><div class="job-card-wrap">
        <li class="job-card-box">
          <div class="job-title"><a class="job-name" href="/job_detail/boss_new.html?token=ignored">C# 工程师</a><span class="job-salary"></span></div>
          <div class="job-card-footer"><a class="boss-info" href="/gongsi/synthetic.html"><span class="boss-name">合成公司</span></a><span class="company-location">上海</span></div>
        </li></div></div></div></div>`;
    const list = document.querySelector(".job-list-container")!;
    Object.defineProperties(list, { scrollHeight: { value: 1800 }, clientHeight: { value: 600 } });
    const cdp: NativeCdp = { ...cdpReturning(undefined), async send<T>(_method: string, params?: Record<string, unknown>) {
      const value = runInNewContext(String(params?.expression), { document, window: dom, Event: dom.Event,
        getComputedStyle: (node: unknown) => ({ overflowY: node === list ? "auto" : "visible" }) });
      return { result: { value } } as T;
    } };
    const cards = await extractCardsViaEvaluate(cdp, "session", "BOSS直聘", pageUrl);
    assert.equal(cards.length, 1);
    assert.equal(cards[0]!.url, "https://www.zhipin.com/job_detail/boss_new.html");
    assert.equal(cards[0]!.company, "合成公司");
    assert.equal(cards[0]!.locationText, "上海");
    assert.equal(cards[0]!.salaryText, undefined);
    assert.equal((await clickPlatformNextPage(cdp, "session", "BOSS直聘")).kind, "scroll");
    assert.ok(list.scrollTop > 0);
  } finally { await dom.happyDOM.abort(); }
});

for (const [total, footerAt] of [[15, 0], [15, 3], [75, 0], [90, 2]] as const) test(`BOSS keeps all ${total} visible jobs and the managed page at login footer on poll ${footerAt}`, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const url = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100";
  const plan = { provider: "boss", platform: "BOSS直聘", url } as const;
  const cards = Array.from({ length: total }, (_, i) => ({ ...card(i, url), url: `https://www.zhipin.com/job_detail/boss_${i}.html` }));
  let blocked = true, released = 0, navigations = 0, focused = 0, advances = 0, footerReads = 0;
  const published: string[] = [];
  const session = {
    on() {}, async detach() {},
    async send(method: string, params: Record<string, unknown>) {
      if (method === "Page.navigate") navigations++;
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "managed", url } } };
      if (method === "DOMSnapshot.captureSnapshot") {
        if (blocked && advances === footerAt) footerReads++;
        const visible = advances < footerAt ? cards.slice(0, 15) : cards;
        return syntheticSearchSnapshot(url, visible, "BOSS直聘", "managed");
      }
      if (method !== "Runtime.evaluate") return {};
      const expression = String(params.expression);
      if (expression.includes("const next = document.querySelector")) advances++;
      const value = expression.includes("marker:") ? { url, marker: "" }
        : expression.includes("candidateLinks:") ? { readyState: "complete", route: "search", failure: "unknown", bossListLoginRequired: blocked && advances === footerAt }
        : expression.includes("return cards;") ? []
        : { kind: "scroll", advanced: false, exhausted: blocked };
      return { result: { value } };
    },
  };
  const lease = { page: { isClosed: () => false, url: () => url, async bringToFront() { focused++; } },
    context: { async newCDPSession() { return session; } }, async release() { released++; } } as unknown as PersistentJobPageLease;
  const capture = () => captureManagedLiveSearch(plan, { keyword: "C#", browserMode: "managed" },
    { fetch: async () => { throw new Error("unexpected request"); }, routeFor: () => ({ mode: "auto", source: "test" }) },
    "owner", undefined, progress => { published.push(...(progress.cards ?? []).map(item => item.url)); }, undefined,
    { acquire: async () => lease, retainDiagnostic: async () => undefined });
  let settled = false;
  const pending = capture().finally(() => { settled = true; });
  for (let n = 0; n < 60 && !settled; n++) {
    t.mock.timers.tick(500);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.ok(settled);
  const result = await pending;
  assert.equal(result.status, "ready");
  assert.equal(result.cards.length, total);
  assert.equal(footerReads, 1, "parse the same visible document without a second read");
  assert.deepEqual(published, result.cards.map(item => item.url));
  assert.equal(result.coverage.stopReason, "gate");
  assert.equal(result.coverage.failureKind, "login");
  assert.equal(result.coverage.partial, true);
  assert.match(result.warnings.join(" "), new RegExp(`${total}.*登录.*继续`));
  assert.equal(advances, footerAt);
  assert.equal(released, 0);
  assert.equal(focused, 0);
  assert.equal(await focusManagedLiveSearchGate("other"), false);
  assert.equal(await focusManagedLiveSearchGate("owner"), true);
  assert.equal(focused, 1);
  blocked = false;
  const resumed = await capture();
  assert.notEqual(resumed.coverage.stopReason, "gate");
  assert.equal(navigations, 1);
  assert.equal(released, 1);
});

for (const mode of ["verification", "cancel"] as const) {
  test(`BOSS login footer yields to ${mode} without publishing additional batches`, async () => {
    const url = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100";
    const cards = Array.from({ length: 75 }, (_, i) => ({ ...card(i, url), url: `https://www.zhipin.com/job_detail/boss_${i}.html` }));
    const signal = new AbortController();
    const published: number[] = [];
    let reads = 0, advances = 0;
    const cdp: NativeCdp = { ...cdpReturning(undefined),
      async send<T>(method: string, params?: Record<string, unknown>) {
        if (method === "Target.createTarget") return { targetId: "jobs" } as T;
        if (method === "Target.attachToTarget") return { sessionId: "jobs-session" } as T;
        if (method === "DOMSnapshot.captureSnapshot") {
          reads++;
          return syntheticSearchSnapshot(url, cards, "BOSS直聘", "jobs") as T;
        }
        if (method !== "Runtime.evaluate") return {} as T;
        const expression = String(params?.expression);
        if (expression.includes("const next = document.querySelector")) advances++;
        const value = expression.includes("marker:") ? { url, marker: "" } : { readyState: "complete", route: "search",
          bossListLoginRequired: true, failure: mode === "verification" && reads > 0 ? "verification" : "unknown" };
        return { result: { value } } as T;
      },
    };
    const result = await captureProviderViaNativeCdp(cdp, { provider: "boss", platform: "BOSS直聘", url }, [], "C#",
      signal.signal, 0, "quick", undefined, undefined, progress => {
        if (progress.cards?.length) { published.push(progress.cards.length); signal.abort(); }
      }, async () => undefined);
    assert.equal(advances, 0);
    assert.equal(reads, 1);
    assert.equal(result.coverage.partial, true);
    if (mode === "verification") {
      assert.deepEqual(published, []);
      assert.equal(result.status, "verification_required");
      assert.equal(result.coverage.failureKind, "verification");
    } else {
      assert.deepEqual(published, [50]);
      assert.equal(result.cards.length, 50);
      assert.equal(result.coverage.stopReason, "cancelled");
    }
  });
}

test("BOSS bottom has bounded extra loading checks and cannot prove complete coverage", () => {
  assert.equal(decideBossScrollBoundary({ addedCards: 4, loading: true, noProgressAttempts: 0 }), "continue");
  assert.equal(decideBossScrollBoundary({ addedCards: 0, loading: true, noProgressAttempts: 0 }), "continue");
  assert.equal(decideBossScrollBoundary({ addedCards: 0, loading: true, noProgressAttempts: 2 }), "continue");
  assert.equal(decideBossScrollBoundary({ addedCards: 0, loading: true, noProgressAttempts: 5 }), "no_progress");
  assert.equal(decideBossScrollBoundary({ addedCards: 0, loading: false, noProgressAttempts: 0 }), "continue");
  assert.equal(decideBossScrollBoundary({ addedCards: 0, loading: false, noProgressAttempts: 1 }), "continue");
  assert.equal(decideBossScrollBoundary({ addedCards: 0, loading: false, noProgressAttempts: 2 }), "no_progress");
});

for (const mode of ["idle", "xhr", "spinner", "hung", "third-party"] as const) {
  test(`BOSS rechecks the visible list on the last bottom poll even if the quick probe misses: ${mode}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const url = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100";
    const jobs = [1, 2].map(i => ({ ...card(i, url), url: `https://www.zhipin.com/job_detail/boss_${i}.html` }));
    const sessionId = "boss-session";
    const arrival = mode === "idle" ? 3 : mode === "xhr" || mode === "spinner" ? 5 : Infinity;
    let listener: Parameters<NativeCdp["on"]>[0] = () => {};
    let bottoms = 0;
    const cdp: NativeCdp = { ...cdpReturning(undefined),
      on(callback) { listener = callback; return () => {}; },
      async send<T>(method: string, params?: Record<string, unknown>) {
        if (method === "Target.createTarget") return { targetId: "jobs" } as T;
        if (method === "Target.attachToTarget") return { sessionId } as T;
        if (method === "DOMSnapshot.captureSnapshot") {
          return syntheticSearchSnapshot(url, jobs.slice(0, bottoms >= arrival ? 2 : 1), "BOSS直聘", "jobs") as T;
        }
        if (method !== "Runtime.evaluate") return {} as T;
        const expression = String(params?.expression);
        if (expression.includes("const next = document.querySelector")) {
          bottoms++;
          if (bottoms === 1 && ["xhr", "hung", "third-party"].includes(mode)) {
            listener({ method: "Network.requestWillBeSent", sessionId, params: { type: "XHR", requestId: "more",
              request: { url: mode === "third-party" ? "https://analytics.example.test/pixel" : "https://www.zhipin.com/list" } } });
          }
          if (mode === "xhr" && bottoms === arrival) listener({ method: "Network.loadingFinished", sessionId, params: { requestId: "more" } });
          return { result: { value: { kind: "scroll", advanced: false, exhausted: true } } } as T;
        }
        const value = expression.includes("marker:") ? { url, marker: "" }
          : expression.includes("candidateLinks:") ? { readyState: "complete", route: "search", failure: "unknown", candidateLinks: 1 }
          : expression.includes("return cards;") ? [] : mode === "spinner" && bottoms < arrival;
        return { result: { value } } as T;
      },
    };
    let settled = false;
    const published: string[] = [];
    const pending = captureProviderViaNativeCdp(cdp, { provider: "boss", platform: "BOSS直聘", url }, [], "C#",
      undefined, 0, "quick", undefined, undefined, progress => { published.push(...(progress.cards ?? []).map(c => c.url)); },
      async () => undefined).finally(() => { settled = true; });
    for (let n = 0; n < 100 && !settled; n++) { t.mock.timers.tick(500); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.ok(settled);
    const result = await pending;
    assert.equal(result.cards.length, Number.isFinite(arrival) ? 2 : 1);
    assert.deepEqual(published, result.cards.map(c => c.url));
    assert.equal(bottoms, Number.isFinite(arrival) ? arrival + 3 : mode === "hung" ? 6 : 3);
    assert.equal(result.coverage.stopReason, "no_progress");
    assert.equal(result.coverage.partial, true);
    assert.equal(result.coverage.scrollSteps, 0);
  });
}

for (const scenario of ["delayed-company", "login-at-limit"] as const) {
  test(`BOSS bounds first-page retries and post-login scrolling: ${scenario}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const url = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100";
    let steps = 0, reads = 0, focused = 0;
    const cdp: NativeCdp = { ...cdpReturning(undefined), async send<T>(method: string, params?: Record<string, unknown>) {
      if (method === "Target.createTarget") return { targetId: "jobs" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "jobs-session" } as T;
      if (method === "Target.activateTarget") focused++;
      if (method === "DOMSnapshot.captureSnapshot") {
        reads++;
        return syntheticSearchSnapshot(url, [{ title: "C# 服务端", url: "https://www.zhipin.com/job_detail/test_0123.html",
          company: scenario === "delayed-company" && reads === 1 ? "" : "示例公司" }], "BOSS直聘", "jobs") as T;
      }
      if (method !== "Runtime.evaluate") return {} as T;
      const expression = String(params?.expression);
      if (expression.includes("const next = document.querySelector")) steps++;
      const value = expression.includes("marker:") ? { url, marker: "" }
        : expression.includes("candidateLinks:") ? { readyState: "complete", route: "search", candidateLinks: 1,
          listRoots: 1, loadingIndicators: Number(scenario === "delayed-company"),
          bossListLoginRequired: steps === 20 && focused === 0, failure: "unknown" }
        : expression.includes("return cards;") ? []
        : { kind: "scroll", advanced: scenario === "login-at-limit", exhausted: false };
      return { result: { value } } as T;
    } };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider: "boss", platform: "BOSS直聘", url }, [], "C#",
      undefined, 5000, "quick", undefined, async () => true, undefined, async () => undefined).finally(() => { settled = true; });
    for (let n = 0; n < 240 && !settled; n++) { t.mock.timers.tick(500); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.ok(settled);
    const result = await pending;
    assert.equal(result.cards.length, 1);
    if (scenario === "login-at-limit") {
      assert.equal(focused, 1);
      assert.equal(steps, 20);
      assert.equal(result.coverage.scrollSteps, result.coverage.scrollLimit);
    } else assert.ok(reads >= 2);
  });
}

for (const total of [30,75,120]) test(`BOSS collector reaches ${total} after scrolling through already captured cards`, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pageUrl = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100";
  const target = { targetId: "boss-list", type: "page", url: pageUrl };
  let scrolls = 0;
  let domSnapshotReads = 0;
  const activatedTargets: string[] = [];
  const reportedProgress: Array<{ pagesVisited: number; scrollSteps: number; cardsCaptured: number }> = [];
  const cards = Array.from({ length: total }, (_, index): JobSearchCard => {
    const source = card(index, pageUrl);
    const url = `https://www.zhipin.com/job_detail/boss_${index}.html`;
    return {
      ...source,
      platform: "BOSS直聘",
      url,
      evidence: { ...source.evidence, fields: source.evidence.fields.map((field) => field.field === "url" ? { ...field, text: url } : field) },
    };
  });
  // The virtual variant replaces 15 nodes in place. Simulate a layout
  // missed by the optional lightweight probe, as with job-card-wrapper.
  const loaded=()=>total===75 ? cards.slice(Math.min(scrolls,4)*15,Math.min(scrolls+1,5)*15)
    : cards.slice(0,scrolls<5?15:Math.min(total,30*(scrolls-4)));
  const published:string[]=[];
  const cdp: NativeCdp = {
    connected: true,
    on() { return () => {}; },
    close() {},
    async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "Target.createTarget") return { targetId: target.targetId } as T;
      if (method === "Target.attachToTarget") return { sessionId: "boss-session" } as T;
      if (method === "Target.activateTarget") { activatedTargets.push(String(params?.targetId)); return {} as T; }
      if (method === "Target.getTargets") return { targetInfos: [target] } as T;
      if (method === "DOMSnapshot.captureSnapshot") {
        domSnapshotReads++;
        return syntheticSearchSnapshot(pageUrl, loaded(), "BOSS直聘", target.targetId) as T;
      }
      if (method !== "Runtime.evaluate") return {} as T;
      const expression = String(params?.expression);
      let value: unknown;
      if (expression.includes("const next = document.querySelector")) {
        // Fifteen cards are already in the DOM. Several viewport scrolls must
        // cross those cards before BOSS appends the second batch at the bottom.
        const advanced = scrolls < 8;
        if (advanced) scrolls++;
        value = { advanced, kind: "scroll", exhausted: !advanced };
      } else if (expression.includes("return cards;")) {
        value = total===75 ? [] : loaded();
      } else if (expression.includes("marker:")) {
        value = { url: pageUrl, marker: "" };
      } else {
        value = false;
      }
      return { result: { value } } as T;
    },
  };
  let settled = false;
  const pending = captureProviderViaNativeCdp(cdp, {
    provider: "boss", platform: "BOSS直聘", url: pageUrl,
  }, [target], "C#", undefined, 0, "quick", undefined, async () => true, (progress) => {
    published.push(...(progress.cards??[]).map(item=>item.url));
    reportedProgress.push({ pagesVisited: progress.pagesVisited, scrollSteps: progress.scrollSteps, cardsCaptured: progress.cardsCaptured });
  }, async () => undefined).finally(() => { settled = true; });
  for (let turn = 0; turn < 100 && !settled; turn++) {
    t.mock.timers.tick(10_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.equal(settled, true, "the bounded collector must settle");
  const result = await pending;
  assert.equal(result.rawCardCount, total, "scrolling through an existing batch must not hide the next batch");
  assert.equal(result.cards.length, total);
  assert.deepEqual(published, result.cards.map(item=>item.url));
  assert.equal(result.coverage?.scrollSteps, 8);
  assert.equal(result.coverage?.stopReason, "no_progress");
  assert.equal(result.coverage?.partial, true);
  assert.ok(domSnapshotReads <= scrolls + 3, `${domSnapshotReads} full DOM snapshots for ${scrolls} scrolls; a failed lightweight poll must not trigger repeated snapshots`);
  assert.deepEqual(activatedTargets, [], "background collection must not activate the user's Chrome tab");
  assert.ok(reportedProgress.some((progress) => progress.pagesVisited === 1 && progress.cardsCaptured === 15));
  assert.ok(reportedProgress.some((progress) => progress.pagesVisited === 1 && progress.scrollSteps > 0 && progress.cardsCaptured === total));
});

test("collector creates a new platform tab in the background and never activates it", async () => {
  const pageUrl = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
  const controller = new AbortController();
  let createParams: Record<string, unknown> | undefined;
  const activatedTargets: string[] = [];
  const target = { targetId: "new-background-search", type: "page", url: pageUrl };
  const cdp: NativeCdp = {
    connected: true,
    on() { return () => {}; },
    close() {},
    async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "Target.createTarget") { createParams = params; return { targetId: target.targetId } as T; }
      if (method === "Target.attachToTarget") { controller.abort(); return { sessionId: "background-session" } as T; }
      if (method === "Target.activateTarget") { activatedTargets.push(String(params?.targetId)); return {} as T; }
      if (method === "Target.getTargets") return { targetInfos: [target] } as T;
      return { result: { value: undefined } } as T;
    },
  };

  await captureProviderViaNativeCdp(cdp, { provider: "51job", platform: "51JOB", url: pageUrl }, [], "Java", controller.signal, 0, "quick");
  assert.equal(createParams?.url, "about:blank");
  assert.equal(createParams?.background, true, "a newly created search target should not become the selected tab");
  assert.deepEqual(activatedTargets, []);
});

test("collector never navigates a pre-existing platform tab when its search query differs", async () => {
  const pageUrl = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
  const existingUrl = "https://we.51job.com/pc/search?keyword=Rust&jobArea=020000&searchType=2";
  const target = { targetId: "user-visible-51job", type: "page", url: existingUrl };
  const ownedTarget = { targetId: "owned-background-search", type: "page", url: pageUrl };
  const controller = new AbortController();
  const targets = [target];
  const attachedTargets = new Map<string, string>();
  const navigations: Array<{ sessionId?: string; url: string }> = [];
  const createdTargets: Array<Record<string, unknown>> = [];
  const cdp: NativeCdp = {
    connected: true,
    on() { return () => {}; },
    close() {},
    async send<T>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T> {
      if (method === "Target.createTarget") {
        createdTargets.push(params ?? {});
        targets.push(ownedTarget);
        return { targetId: ownedTarget.targetId } as T;
      }
      if (method === "Target.attachToTarget") {
        controller.abort();
        const sessionId = `${String(params?.targetId)}-session`;
        attachedTargets.set(sessionId, String(params?.targetId));
        return { sessionId } as T;
      }
      if (method === "Target.getTargets") return { targetInfos: targets } as T;
      if (method === "Page.navigate") {
        navigations.push({ sessionId, url: String(params?.url) });
        controller.abort();
        return {} as T;
      }
      if (method === "DOMSnapshot.captureSnapshot") throw new Error("No DOM snapshot needed for navigation-safety assertion");
      if (method === "Runtime.evaluate") {
        const expression = String(params?.expression);
        const value = expression.includes("return cards;") ? []
          : expression.includes("marker:") ? { url: existingUrl, marker: "" }
          : { advanced: false, kind: "page", exhausted: false };
        return { result: { value } } as T;
      }
      return {} as T;
    },
  };

  await captureProviderViaNativeCdp(
    cdp,
    { provider: "51job", platform: "51JOB", url: pageUrl },
    [target],
    "Java",
    controller.signal,
    0,
    "quick",
  );

  assert.equal(attachedTargets.has("user-visible-51job-session"), false, "collection must not attach to the user's existing platform tab");
  assert.ok(navigations.every(({ sessionId }) => attachedTargets.get(sessionId ?? "") !== target.targetId), "any navigation must stay on an owned background target");
  assert.deepEqual(createdTargets, [{ url: "about:blank", background: true }], "a mismatched existing page requires an owned background target before navigation");
});

for (const [provider, delay, failedScript = false] of [["liepin", 4000], ["51job", 4000], ["liepin", 12000], ["51job", 12000], ["liepin", 4000, true]] as const) {
  test(`${provider} collector waits ${delay}ms for loading cards before navigating away${failedScript ? " and recovers a failed-script second page" : ""}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
    const platform = provider === "liepin" ? "猎聘" : "51JOB";
    const pageUrl = provider === "liepin"
      ? "https://www.liepin.com/zhaopin/?key=Java&dq=020"
      : "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
    const dom = new Window({ url: pageUrl });
    let currentUrl = pageUrl.replace("Java", "Previous");
    let navigationAt = Date.now();
    let renderedPage = 0;
    let lazyScrollProbes = 0;
    const visited: Array<{ url: string; capturedBeforeLeaving: boolean }> = [];
    const capturedPages = new Set<number>();
    let listener: Parameters<NativeCdp["on"]>[0] | undefined;
    let secondPageNavigations = 0;
    const diagnostics: unknown[] = [];
    const pageNumber = () => Number(new URL(currentUrl).searchParams.get(provider === "liepin" ? "currentPage" : "pageNum") ?? (provider === "liepin" ? 0 : 1)) + (provider === "liepin" ? 1 : 0);
    const navigate = (url: string) => {
      if (currentUrl.includes("Java")) visited.push({ url: currentUrl, capturedBeforeLeaving: capturedPages.has(pageNumber()) });
      currentUrl = url;
      navigationAt = Date.now();
      renderedPage = 0;
      dom.document.body.innerHTML = '<main aria-busy="true">正在加载岗位</main>';
      Object.defineProperty(dom.document.querySelector("main"), "getBoundingClientRect", { value: () => ({ width: 400, height: 40 }) });
      if (failedScript && pageNumber() === 2) {
        secondPageNavigations++;
        listener?.({ method: "Network.requestWillBeSent", sessionId: "slow-page-session", params: { requestId: "failed-second-page-script", type: "Script" } });
        listener?.({ method: "Network.loadingFailed", sessionId: "slow-page-session", params: { requestId: "failed-second-page-script" } });
      }
    };
    const renderWhenReady = () => {
      const page = pageNumber();
      if (failedScript && page === 2 && secondPageNavigations < 2) return;
      if (renderedPage === page || Date.now() - navigationAt < delay) return;
      renderedPage = page;
      dom.document.body.innerHTML = provider === "liepin"
        ? `<article class="jobCardPcContainer"><a href="https://www.liepin.com/job/${100000000 + page}.shtml"><span class="jobTitleBox">Java 工程师 ${page}</span></a><span class="companyName">合成公司 ${page}</span><span class="labels-box">上海</span></article><ul class="ant-pagination"><li class="ant-pagination-item-active">${page}</li><li class="ant-pagination-next"><button>下一页</button></li></ul>`
        : `<article class="joblist-item"><a href="https://jobs.51job.com/shanghai/${100000000 + page}.html"><span class="jname">Java 工程师 ${page}</span></a><span class="cname">合成公司 ${page}</span><span class="dregion">上海</span></article><div class="el-pagination"><ul class="el-pager"><li class="active">${page}</li></ul><button class="btn-next">下一页</button></div>`;
      dom.document.querySelector("button")!.addEventListener("click", () => {
        const next = new URL(pageUrl);
        next.searchParams.set(provider === "liepin" ? "currentPage" : "pageNum", String(page + (provider === "liepin" ? 0 : 1)));
        navigate(next.toString());
      });
    };
    const cdp: NativeCdp = {
      connected: true,
      on(callback) { listener = callback; return () => { listener = undefined; }; },
      close() {},
      async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
        if (method === "Target.createTarget") return { targetId: "slow-page" } as T;
        if (method === "Target.attachToTarget") return { sessionId: "slow-page-session" } as T;
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "slow-page", type: "page", url: currentUrl }] } as T;
        if (method === "Page.navigate") { navigate(String(params!.url)); return {} as T; }
        if (method === "DOMSnapshot.captureSnapshot") {
          renderWhenReady();
          if (!renderedPage) return readinessSnapshot(currentUrl, "正在加载岗位") as T;
          capturedPages.add(renderedPage);
          return syntheticSearchSnapshot(currentUrl, [{
            title: `Java 工程师 ${renderedPage}`, company: `合成公司 ${renderedPage}`, locationText: "上海",
            url: provider === "liepin" ? `https://www.liepin.com/job/${100000000 + renderedPage}.shtml`
              : `https://jobs.51job.com/shanghai/${100000000 + renderedPage}.html`,
          }], platform, "slow-page") as T;
        }
        if (method !== "Runtime.evaluate") return {} as T;
        renderWhenReady();
        const expression = String(params?.expression);
        if (expression.includes("window.scrollBy(0, 1200)")) lazyScrollProbes++;
        const value = runInNewContext(expression, {
          document: dom.document,
          getComputedStyle: dom.getComputedStyle.bind(dom),
          location: new URL(currentUrl),
          window: { scrollBy() {} },
        });
        if (expression.includes("return cards;") && Array.isArray(value) && value.length) capturedPages.add(pageNumber());
        return { result: { value } } as T;
      },
    };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider, platform, url: pageUrl },
      [{ targetId: "slow-page", type: "page", url: currentUrl }], "Java", undefined, 0, "quick", 2,
      undefined, undefined, async diagnostic => { diagnostics.push(diagnostic); return undefined; })
      .finally(() => { settled = true; });
    try {
      for (let turn = 0; turn < (failedScript ? 300 : 160) && !settled; turn++) {
        t.mock.timers.tick(250);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      assert.equal(settled, true, "the collector must obey a bounded readiness deadline");
      const result = await pending;
      assert.equal(visited.find(page => page.url === pageUrl)?.capturedBeforeLeaving, true, "a loading first page must not be skipped as if it were empty");
      assert.equal(result.cards.length, 2, "both pages must contribute their own cards after delayed rendering");
      assert.equal(result.coverage?.pagesVisited, 2);
      assert.ok(result.cards.some(item => item.evidence.pageUrl === pageUrl), "the first-page card must retain first-page provenance");
      assert.ok(lazyScrollProbes <= 2, "no page scrolls while still loading or after visible cards are found");
      if (failedScript) {
        assert.equal(secondPageNavigations, 2, "the failed second-page navigation gets only one script-shell recovery");
        assert.equal(result.coverage.failureKind, undefined);
        assert.equal((diagnostics[0] as { observations: Array<{ page: number; recovered: boolean }> }).observations[0]?.page, 2);
        assert.equal((diagnostics[0] as { observations: Array<{ recovered: boolean }> }).observations[0]?.recovered, true);
      }
    } finally {
      await dom.happyDOM.abort();
    }
  });
}

function readinessSnapshot(pageUrl: string, message: string, emptyClass = "search-empty", frameId = "readiness-target") {
  const strings: string[] = [];
  const str = (value: string) => { strings.push(value); return strings.length - 1; };
  const styles = ["block", "visible", "1", "visible", "visible", "visible", "clip", "none", "auto", "none", "none", "none", "none", "none", "rgb(0, 0, 0)"].map(str);
  return {
    strings,
    documents: [{
      frameId: str(frameId), documentURL: str(pageUrl), title: str("Synthetic search"),
      nodes: {
        nodeType: [9, 1, 1, 1, 1, 3], parentIndex: [-1, 0, 1, 1, 3, 4],
        nodeName: ["#document", "HTML", "HEAD", "BODY", "DIV", "#text"].map(str),
        nodeValue: [-1, -1, -1, -1, -1, str(message)], backendNodeId: [1, 2, 3, 4, 5, 6],
        attributes: [[], [], [], [], [str("class"), str(emptyClass)], []],
      },
      layout: {
        nodeIndex: [1, 3, 4, 5], styles: [styles, styles, styles, []],
        bounds: [[0, 0, 1000, 1000], [0, 0, 1000, 1000], [0, 0, 600, 20], [0, 0, 600, 20]],
        text: [-1, -1, -1, str(message)], textColorOpacities: [1, 1, 1, 1],
      },
      textBoxes: { layoutIndex: [3], bounds: [[0, 0, 600, 20]], start: [0], length: [message.length] },
    }],
  };
}

function syntheticSearchSnapshot(pageUrl: string, cards: Array<Pick<JobSearchCard, "title" | "company" | "url" | "locationText">>, platform: "51JOB" | "猎聘" | "BOSS直聘", frameId: string) {
  const strings: string[] = [];
  const str = (value: string) => { strings.push(value); return strings.length - 1; };
  const nodeName: number[] = [], nodeType: number[] = [], nodeValue: number[] = [], parentIndex: number[] = [];
  const backendNodeId: number[] = [], attributes: number[][] = [];
  const nodeIndex: number[] = [], layoutStyles: number[][] = [], bounds: number[][] = [], text: number[] = [];
  const layoutIndex: number[] = [], textBounds: number[][] = [], textStart: number[] = [], textLength: number[] = [];
  const styles = ["block", "visible", "1", "visible", "visible", "visible", "clip", "none", "auto", "none", "none", "none", "none", "none", "rgb(0, 0, 0)"].map(str);
  function add(name: string, parent: number, attrs: string[] = [], value?: string) {
    const index = nodeName.length, type = value !== undefined ? 3 : name === "#document" ? 9 : 1;
    nodeName.push(str(name)); nodeType.push(type); nodeValue.push(value === undefined ? -1 : str(value));
    parentIndex.push(parent); backendNodeId.push(index + 1); attributes.push(attrs.map(str));
    if (type !== 9 && name !== "HEAD") {
      const rect = [0, 0, 600, 30];
      if (value !== undefined) { layoutIndex.push(nodeIndex.length); textBounds.push(rect); textStart.push(0); textLength.push(value.length); }
      nodeIndex.push(index); layoutStyles.push(type === 3 ? [] : styles); bounds.push(rect); text.push(value === undefined ? -1 : str(value));
    }
    return index;
  }
  const root = add("#document", -1), html = add("HTML", root);
  add("HEAD", html);
  const body = add("BODY", html);
  for (const card of cards) {
    const classes = platform === "51JOB" ? ["joblist-item", "jname", "cname"]
      : platform === "猎聘" ? ["jobCardPcContainer", "job-title", "companyName"] : ["job-card-wrapper", "job-name", "company-name"];
    const item = add("ARTICLE", body, ["class", classes[0]!]);
    const link = add("A", item, ["href", card.url]);
    add("#text", add("SPAN", link, ["class", classes[1]!]), [], card.title);
    add("#text", add("SPAN", item, ["class", classes[2]!]), [], card.company ?? "合成公司");
    if (card.locationText) add("#text", add("SPAN", item, ["class", "job-area"]), [], card.locationText);
  }
  return { strings, documents: [{ frameId: str(frameId), documentURL: str(pageUrl), title: str("Synthetic platform search"),
    nodes: { nodeName, nodeType, nodeValue, parentIndex, backendNodeId, attributes },
    layout: { nodeIndex, styles: layoutStyles, bounds, text, textColorOpacities: bounds.map(() => 1) },
    textBoxes: { layoutIndex, bounds: textBounds, start: textStart, length: textLength },
  }] };
}

for (const mode of ["dictionary", "document", "dictionary-empty", "dictionary-hung"] as const) {
  test(`51JOB treats an explicit empty marker as provisional during initialization: ${mode}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
    const url = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
    const start = Date.now();
    let listener: Parameters<NativeCdp["on"]>[0] = () => {};
    let settled = false, finished = false, navigations = 0;
    const countedAt: number[] = [];
    const cdp: NativeCdp = { ...cdpReturning(undefined), on(callback) { listener = callback; return () => {}; },
      async send<T>(method: string, params?: Record<string, unknown>) {
        if (method === "Target.createTarget") return { targetId: "readiness-target" } as T;
        if (method === "Target.attachToTarget") return { sessionId: "bootstrap-session" } as T;
        if (method === "Page.navigate") {
          navigations++;
          if (mode !== "document") listener({ method: "Network.requestWillBeSent", sessionId: "bootstrap-session",
            params: { requestId: "dictionary", type: "XHR", request: { url: "https://cupid.51job.com/open/noauth/dictionary/batch-dictionary" } } });
        }
        if (!finished && mode !== "dictionary-hung" && Date.now() - start >= 1000) {
          finished = true;
          if (mode !== "document") listener({ method: "Network.loadingFinished", sessionId: "bootstrap-session", params: { requestId: "dictionary" } });
        }
        const empty = !finished || mode === "dictionary-empty";
        if (method === "DOMSnapshot.captureSnapshot") return (empty ? readinessSnapshot(url, "暂无匹配岗位")
          : syntheticSearchSnapshot(url, [card(1, url)], "51JOB", "readiness-target")) as T;
        if (method !== "Runtime.evaluate") return {} as T;
        const value = String(params?.expression).includes("marker:") ? { url, marker: "1" }
          : { readyState: mode === "document" && !finished ? "loading" : "complete", route: "search", failure: "unknown",
            loadingIndicators: 1, candidateLinks: Number(!empty), listRoots: 1, emptyMarkers: Number(empty) };
        return { result: { value } } as T;
      },
    };
    const pending = captureProviderViaNativeCdp(cdp, { provider: "51job", platform: "51JOB", url }, [], "Java",
      undefined, 0, "quick", 1, undefined, event => { if (event.pagesVisited) countedAt.push(Date.now() - start); },
      async () => undefined).finally(() => { settled = true; });
    for (let n = 0; n < 180 && !settled; n++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.ok(settled);
    const result = await pending;
    assert.equal(navigations, 1);
    assert.equal(result.status, mode === "dictionary-hung" ? "unknown_layout" : mode === "dictionary-empty" ? "empty" : "ready");
    assert.ok(countedAt.every(ms => ms >= 1000));
    assert.equal(result.coverage.pagesVisited, Number(mode !== "dictionary-hung"));
    assert.equal(result.coverage.partial, mode !== "dictionary-empty");
    if (mode !== "dictionary-empty") assert.doesNotMatch(result.warnings.join(" "), /明确显示没有匹配岗位/);
  });
}

for (const scenario of ["title", "company", "busy-list", "busy-empty", "verification", "late-verification", "incomplete", "invalid", "timeout"] as const) {
  test(`51JOB scoped readiness with stable link counts: ${scenario}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
    const url = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
    const start = Date.now();
    let snapshots = 0, navigations = 0, postReadProbes = 0;
    const progress: number[][] = [], diagnostics: unknown[] = [];
    const cdp: NativeCdp = { ...cdpReturning(undefined), async send<T>(method: string, params?: Record<string, unknown>) {
      if (method === "Target.createTarget") return { targetId: "readiness-target" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "readiness-session" } as T;
      if (method === "Page.navigate") navigations++;
      if (method === "DOMSnapshot.captureSnapshot") {
        snapshots++;
        if (scenario === "invalid") return { invalid: "SECRET" } as T;
        if (scenario === "timeout") throw new Error("Timeout reading SECRET");
        if (scenario === "busy-empty") return readinessSnapshot(url, "暂无匹配岗位") as T;
        const arrived = Date.now() - start >= 1200;
        const job = card(1, url);
        if (scenario === "title" && !arrived) job.title = "";
        if (scenario === "company" && !arrived || scenario === "incomplete") job.company = "";
        return syntheticSearchSnapshot(url, [job], "51JOB", "readiness-target") as T;
      }
      if (method !== "Runtime.evaluate") return {} as T;
      const lateGate = scenario === "late-verification" && snapshots > 0 && String(params?.expression).includes("candidateLinks:") && ++postReadProbes === 1;
      const value = String(params?.expression).includes("marker:") ? { url, marker: "1" }
        : { readyState: "complete", route: "search", failure: scenario === "verification" || lateGate ? "verification" : "unknown",
          loadingIndicators: Number(scenario.startsWith("busy") || scenario === "verification"),
          candidateLinks: Number(scenario !== "busy-empty"), listRoots: 1, emptyMarkers: Number(scenario === "busy-empty") };
      return { result: { value } } as T;
    } };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider: "51job", platform: "51JOB", url }, [], "Java",
      undefined, 0, "quick", 1, undefined, event => { progress.push([event.pagesVisited, event.cardsCaptured]); },
      async diagnostic => { diagnostics.push(diagnostic); return undefined; }).finally(() => { settled = true; });
    for (let i = 0; i < 100 && !settled; i++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.ok(settled);
    const result = await pending;
    const expected = scenario === "busy-empty" ? "empty" : scenario.endsWith("verification") ? "verification_required"
      : ["invalid", "timeout", "incomplete"].includes(scenario) ? "unknown_layout" : "ready";
    assert.equal(result.status, expected);
    assert.equal(navigations, 1);
    assert.equal(result.cards.length, Number(expected === "ready"));
    assert.equal(result.coverage.pagesVisited, Number(expected === "ready" || expected === "empty"));
    assert.deepEqual(progress[0], [0, 0], "opening the tab is not a completed page");
    assert.deepEqual(progress.at(-1), [result.coverage.pagesVisited, result.cards.length]);
    assert.ok(snapshots <= 10, `unchanged page triggered ${snapshots} full snapshots`);
    if (scenario === "verification") assert.equal(snapshots, 0);
    if (scenario === "late-verification") assert.equal(snapshots, 1);
    if (scenario === "title" || scenario === "company") {
      assert.equal(result.cards[0]?.company, "公司 1");
      assert.ok(Date.now() - start >= 1200 && Date.now() - start < 4000);
    }
    if (scenario === "invalid") assert.match(JSON.stringify(diagnostics), /"snapshotFailure":"snapshot_shape"/);
    if (scenario === "timeout") assert.equal(result.coverage.failureKind, "timeout");
    assert.doesNotMatch(JSON.stringify([diagnostics, result]), /SECRET/);
  });
}

for (const recovers of [false, true]) test(`Liepin pagination operation timeout ${recovers ? "observes the document that loaded despite the command timeout" : "retains verified cards and a typed timeout when the final probe is unavailable"}`, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const url = "https://www.liepin.com/zhaopin/?key=C%23&dq=020";
  const dom = new Window({ url });
  dom.document.body.innerHTML = '<article class="jobCardPcContainer"><a href="https://www.liepin.com/job/123456789.shtml"><span class="jobTitleBox">C# 工程师</span></a><span class="companyName">合成公司</span><span class="labels-box">上海</span></article>';
  let navigations = 0, currentUrl = url;
  const diagnostics: unknown[] = [];
  const cdp: NativeCdp = {
    ...cdpReturning(undefined),
    async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "Target.createTarget") return { targetId: "owned-timeout" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "owned-session" } as T;
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "owned-timeout", type: "page", url: currentUrl }] } as T;
      if (method === "Page.navigate") {
        if (++navigations > 1) {
          if (recovers) {
            currentUrl = String(params?.url);
            dom.document.body.innerHTML = '<article class="jobCardPcContainer"><a href="https://www.liepin.com/job/123456790.shtml"><span class="jobTitleBox">C# 第二页工程师</span></a><span class="companyName">合成公司</span><span class="labels-box">上海</span></article>';
          }
          throw new Error("浏览器操作超时，尚未确认操作结果。");
        }
        return {} as T;
      }
      if (method === "DOMSnapshot.captureSnapshot") {
        const second = navigations > 1 && recovers;
        return syntheticSearchSnapshot(currentUrl, [{
          url: `https://www.liepin.com/job/${second ? "123456790" : "123456789"}.shtml`,
          title: second ? "C# 第二页工程师" : "C# 工程师", company: "合成公司", locationText: "上海",
        }], "猎聘", "owned-timeout") as T;
      }
      if (method !== "Runtime.evaluate") return {} as T;
      if (navigations > 1 && !recovers) throw new Error("final probe unavailable");
      return { result: { value: runInNewContext(String(params?.expression), {
        document: dom.document, getComputedStyle: dom.getComputedStyle.bind(dom), location: new URL(currentUrl), window: { scrollBy() {} },
      }) } } as T;
    },
  };
  let settled = false;
  const pending = captureProviderViaNativeCdp(cdp, { provider: "liepin", platform: "猎聘", url }, [], "C#", undefined, 0, "quick", 2,
    undefined, undefined, async diagnostic => { diagnostics.push(diagnostic); return undefined; }).finally(() => { settled = true; });
  for (let i = 0; i < 160 && !settled; i++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
  try {
    assert.equal(settled, true);
    const result = await pending;
    assert.equal(result.cards.length, recovers ? 2 : 1);
    assert.equal(result.coverage.stopReason, recovers ? "page_limit" : "error");
    assert.equal(result.coverage.failureKind, recovers ? undefined : "timeout");
    assert.equal(navigations, 2, "an unconfirmed navigation is not blindly retried");
    if (recovers) {
      assert.equal(result.coverage.pagesVisited, 2);
      assert.equal(result.cards[0]!.evidence.pageUrl, url);
      assert.equal(result.cards[1]!.evidence.pageUrl, currentUrl, "the recovered second-page card keeps its actual page provenance");
    }
    assert.equal((diagnostics[0] as { observations: Array<{ failure: string }> }).observations.at(-1)?.failure, "timeout");
    assert.equal((diagnostics[0] as { observations: Array<{ recovered: boolean }> }).observations.at(-1)?.recovered, recovers);
  } finally { await dom.happyDOM.abort(); }
});

for (const mode of ["main-limit", "main-login", "http-error", "subframe", "early-old", "late-old", "timeout-limit", "clicked-limit"] as const) {
  test(`CDP binds document status to the owned frame and loader: ${mode}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const url = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
    const sessionId = "owned-session", frameId = "main";
    let listener: Parameters<NativeCdp["on"]>[0] = () => {};
    let navigations = 0, snapshots = 0, clicks = 0, late = false, settled = false;
    const response = (frameId: string, loaderId: string, status: number) => listener({
      method: "Network.responseReceived", sessionId, params: { type: "Document", frameId, loaderId, response: { status } },
    });
    const cdp: NativeCdp = { ...cdpReturning(undefined), on(callback) { listener = callback; return () => {}; },
      async send<T>(method: string, params?: Record<string, unknown>) {
        if (method === "Target.createTarget") return { targetId: "owned-tab" } as T;
        if (method === "Target.attachToTarget") return { sessionId } as T;
        if (method === "Page.navigate") {
          navigations++;
          if (mode === "main-limit" || mode === "timeout-limit") {
            response(frameId, "A", 429);
            response(frameId, "old", 200);
            response("child", "other", 200);
          } else if (mode === "main-login") response(frameId, "A", 401);
          else if (mode === "http-error") response(frameId, "A", 503);
          else if (mode === "subframe") response("child", "other", 429);
          else if (mode === "early-old") response(frameId, "old", 429);
          else response(frameId, "A", 200);
          if (mode === "timeout-limit") throw new Error("synthetic navigation timeout");
          return { frameId, loaderId: "A" } as T;
        }
        const currentUrl = clicks ? url + "&pageNum=2" : url;
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: frameId, loaderId: clicks ? "B" : "A", url: currentUrl } } } as T;
        if (method === "DOMSnapshot.captureSnapshot") {
          snapshots++;
          return (mode === "clicked-limit" && !clicks ? syntheticSearchSnapshot(url, [card(1, url)], "51JOB", frameId)
            : readinessSnapshot(currentUrl, "暂无匹配岗位", "search-empty", frameId)) as T;
        }
        if (method !== "Runtime.evaluate") return {} as T;
        if (mode === "late-old" && !late) { late = true; response(frameId, "old", 429); }
        const expression = String(params?.expression);
        if (expression.includes("btn.click()")) {
          clicks++;
          response(frameId, "B", 429);
          return { result: { value: { advanced: true, kind: "page", exhausted: false } } } as T;
        }
        const value = expression.includes("marker:") ? { url: currentUrl, marker: clicks ? "2" : "1" }
          : expression.includes("return cards;") ? [] : { readyState: "complete", route: "search", failure: "unknown", emptyMarkers: 1 };
        return { result: { value } } as T;
      },
    };
    const pending = captureProviderViaNativeCdp(cdp, { provider: "51job", platform: "51JOB", url }, [], "Java",
      undefined, 0, "quick", 2, undefined, undefined, async () => undefined).finally(() => { settled = true; });
    for (let i = 0; i < 60 && !settled; i++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.ok(settled);
    const result = await pending;
    const restricted = mode.endsWith("limit") || mode === "main-login";
    assert.equal(result.coverage.stopReason, mode === "http-error" ? "error" : restricted ? "gate" : "exhausted");
    assert.equal(result.coverage.failureKind, mode === "http-error" ? "http" : restricted ? mode === "main-login" ? "login" : "platform_limit" : undefined);
    assert.equal(result.coverage.pagesVisited, mode === "http-error" || restricted && mode !== "clicked-limit" ? 0 : 1);
    assert.equal(result.cards.length, Number(mode === "clicked-limit"));
    assert.equal(snapshots, result.coverage.pagesVisited);
    assert.equal(navigations, 1);
  });
}

for (const outcome of ["delayed-navigation", "blank-recovery", "navigation-timeout", "persistent-blank", "script-recovery", "persistent-script", "script-gate", "script-http-limit"] as const) {
  test(`owned Liepin initial navigation handles ${outcome} without interrupting an in-flight load`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const url = "https://www.liepin.com/zhaopin/?key=C%23&dq=020";
    let currentUrl = "about:blank", navigations = 0, stops = 0, createdUrl = "";
    const started = Date.now();
    const diagnostics: unknown[] = [];
    let listener: Parameters<NativeCdp["on"]>[0] | undefined;
    const dom = new Window({ url });
    const cdp: NativeCdp = {
      ...cdpReturning(undefined),
      on(callback) { listener = callback; return () => { listener = undefined; }; },
      async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
        if (method === "Target.createTarget") { createdUrl = String(params?.url); return { targetId: "owned-navigation" } as T; }
        if (method === "Target.attachToTarget") return { sessionId: "owned-session" } as T;
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "owned-navigation", type: "page", url: currentUrl }] } as T;
        if (method === "Page.stopLoading") { stops++; return {} as T; }
        if (method === "Page.navigate") {
          navigations++;
          if (outcome.includes("script")) {
            currentUrl = url;
            listener?.({ method: "Network.requestWillBeSent", sessionId: "owned-session", params: { requestId: "synthetic-script", type: "Script" } });
            listener?.({ method: "Network.loadingFailed", sessionId: "owned-session", params: { requestId: "synthetic-script" } });
            if (outcome === "script-http-limit") listener?.({ method: "Network.responseReceived", sessionId: "owned-session", params: { type: "Document", response: { status: 429 } } });
          }
          if (outcome === "navigation-timeout") { currentUrl = url; throw new Error("CDP command timeout"); }
          if (outcome === "blank-recovery" && navigations > 1) currentUrl = url;
          return {} as T;
        }
        if (method === "DOMSnapshot.captureSnapshot") return syntheticSearchSnapshot(currentUrl, [{
          url: "https://www.liepin.com/job/123456789.shtml", title: "C# 工程师", company: "合成公司", locationText: "上海",
        }], "猎聘", "owned-navigation") as T;
        if (method !== "Runtime.evaluate") return {} as T;
        if (outcome === "delayed-navigation" && Date.now() - started >= 1500) currentUrl = url;
        const scriptStuck = outcome === "persistent-script" || outcome === "script-http-limit" || outcome === "script-recovery" && navigations < 2;
        dom.document.body.innerHTML = outcome === "script-gate" ? '<main aria-busy="true">请先登录</main>' : scriptStuck ? '<main aria-busy="true">正在加载</main>' : currentUrl === url
          ? '<article class="jobCardPcContainer"><a href="https://www.liepin.com/job/123456789.shtml"><span class="jobTitleBox">C# 工程师</span></a><span class="companyName">合成公司</span><span class="labels-box">上海</span></article>' : "";
        if (scriptStuck) Object.defineProperty(dom.document.querySelector("main"), "getBoundingClientRect", { value: () => ({ width: 400, height: 40 }) });
        return { result: { value: runInNewContext(String(params?.expression), {
          document: dom.document, getComputedStyle: dom.getComputedStyle.bind(dom), location: new URL(currentUrl), window: { scrollBy() {} },
        }) } } as T;
      },
    };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider: "liepin", platform: "猎聘", url }, [], "C#", undefined, 0, "quick", 1,
      undefined, undefined, async diagnostic => { diagnostics.push(diagnostic); return undefined; }).finally(() => { settled = true; });
    for (let i = 0; i < 180 && !settled; i++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
    try {
      assert.equal(settled, true);
      const result = await pending;
      assert.equal(createdUrl, "about:blank", "attach observers before starting exactly one owned navigation");
      assert.equal(stops, 0, "do not cancel Chrome's initial document load");
      assert.equal(navigations, ["persistent-blank", "blank-recovery", "script-recovery", "persistent-script"].includes(outcome) ? 2 : 1, "only an inert blank or unrestricted failed-script loading shell gets one bounded recovery");
      if (outcome === "script-gate" || outcome === "script-http-limit") {
        assert.equal(result.cards.length, 0);
        assert.equal(result.coverage.failureKind, outcome === "script-gate" ? "login" : "platform_limit");
      } else if (outcome === "persistent-blank") {
        assert.equal(result.cards.length, 0);
        assert.equal(result.coverage.failureKind, "unknown", "blank without failed requests is not proven network failure");
        assert.equal(diagnostics.length, 1);
      } else if (outcome === "persistent-script") {
        assert.equal(result.cards.length, 0);
        assert.equal(result.coverage.failureKind, "timeout");
        assert.equal(diagnostics.length, 1);
        assert.ok(Date.now() - started < 45_000, "failed scripts cannot cause unlimited refreshes");
      } else {
        assert.equal(result.cards.length, 1, "a navigation command timeout does not cancel a successfully loading document");
        assert.equal(result.status, "ready");
        if (outcome === "script-recovery") {
          assert.equal(diagnostics.length, 1, "keep the failed-page observation even after recovery");
          assert.equal((diagnostics[0] as { observations: Array<{ recovered: boolean }> }).observations[0]?.recovered, true);
          assert.equal(result.coverage.failureKind, undefined);
        }
      }
    } finally { await dom.happyDOM.abort(); }
  });
}

test("verification redirect is a gate even when structural snapshot projection fails", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const url = "https://www.zhipin.com/web/geek/job?query=C%23&city=101020100";
  const cdp: NativeCdp = {
    ...cdpReturning(undefined),
    async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "Target.createTarget") return { targetId: "owned-gate" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "owned-session" } as T;
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "owned-gate", type: "page", url }] } as T;
      if (method === "DOMSnapshot.captureSnapshot") throw new Error("redirect changed document URL");
      if (method !== "Runtime.evaluate") return {} as T;
      const expression = String(params?.expression);
      const value = expression.includes("return cards;") ? [] : expression.includes("marker:")
        ? { url: "https://www.zhipin.com/web/user/safe/verify", marker: "" }
        : expression.includes("candidateLinks:") ? { readyState: "complete", route: "verification", failure: "verification", candidateLinks: 0, listRoots: 0, loadingIndicators: 0 }
        : { advanced: false, kind: "scroll", exhausted: false };
      return { result: { value } } as T;
    },
  };
  let settled = false;
  const pending = captureProviderViaNativeCdp(cdp, { provider: "boss", platform: "BOSS直聘", url }, [], "C#",
    undefined, 0, "quick", 1, undefined, undefined, async () => undefined)
    .finally(() => { settled = true; });
  for (let i = 0; i < 80 && !settled; i++) {
    t.mock.timers.tick(250);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  const result = await pending;
  assert.equal(result.status, "verification_required");
  assert.equal(result.coverage.stopReason, "gate");
  assert.equal(result.coverage.partial, true);
});

test("a same-URL platform gate waits for the visible original search and never reads cookies or reloads it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const url = "https://www.zhipin.com/web/geek/job?query=C%23&city=101020100&multiBusinessDistrict=310115";
  for (const resume of ["original", "changed-district", "still-blocked"] as const) {
    let navigated = 0, focused = 0, readsWhileBlocked = 0;
    const start = Date.now();
    const cdp: NativeCdp = { ...cdpReturning(undefined), async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "Target.createTarget") return { targetId: "readiness-target" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "synthetic-session" } as T;
      if (method === "Page.navigate") { navigated++; assert.equal(params?.url, url); }
      assert.notEqual(method, "Network.getCookies");
      const blocked = resume === "still-blocked" || Date.now() - start < 1600;
      const current = resume === "changed-district" && !blocked ? url.replace("310115", "310104") : url;
      if (method === "DOMSnapshot.captureSnapshot") return readinessSnapshot(current, blocked ? "请完成人机验证" : "暂无匹配岗位", "search-no-result") as T;
      const expression = String(params?.expression);
      if (expression.includes("return cards;") && blocked) readsWhileBlocked++;
      if (method !== "Runtime.evaluate") return {} as T;
      const value = expression.includes("marker:") ? { url: current, marker: "" }
        : expression.includes("candidateLinks:") ? { readyState: "complete", route: blocked ? "verification" : "search", failure: blocked ? "verification" : "unknown", loadingIndicators: 0 }
        : [];
      return { result: { value } } as T;
    } };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider: "boss", platform: "BOSS直聘", url }, [], "C#", undefined, 3300, "quick", 1,
      async () => { focused++; return true; }, undefined, async () => undefined).finally(() => { settled = true; });
    for (let turn = 0; turn < 70 && !settled; turn++) {
      t.mock.timers.tick(250);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.equal(settled, true);
    const result = await pending;
    assert.equal(navigated, 1);
    assert.equal(focused, 1);
    assert.equal(readsWhileBlocked, 0);
    assert.equal(result.status, resume === "original" ? "empty" : "verification_required");
    assert.equal(result.coverage.stopReason, resume === "original" ? "exhausted" : "gate");
    assert.equal(result.cards.length, 0);
  }
});

for (const outcome of ["loading-timeout", "loading-stuck", "cancelled", "empty", "gate"] as const) {
  test(`initial page readiness handles ${outcome} without advancing to another page`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
    const pageUrl = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
    const target = { targetId: "readiness-target", type: "page", url: pageUrl };
    const message = outcome === "empty" ? "暂无匹配岗位" : outcome === "gate" ? "请完成人机验证" : "正在加载岗位";
    const controller = new AbortController();
    let snapshotReads = 0;
    let paginationInputs = 0;
    let focusRequests = 0;
    const startedAt = Date.now();
    const cdp: NativeCdp = {
      ...cdpReturning(undefined),
      async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
        if (method === "Target.createTarget") return { targetId: target.targetId } as T;
        if (method === "Target.attachToTarget") return { sessionId: "readiness-session" } as T;
        if (method === "Target.getTargets") return { targetInfos: [target] } as T;
        if (method === "Page.navigate") { if (params?.url !== pageUrl) paginationInputs++; return {} as T; }
        if (method === "DOMSnapshot.captureSnapshot") { snapshotReads++; return readinessSnapshot(pageUrl, message) as T; }
        if (method !== "Runtime.evaluate") return {} as T;
        const expression = String(params?.expression);
        if (expression.includes("btn.click()")) paginationInputs++;
        const value = expression.includes("candidateLinks:") && outcome === "loading-stuck" ? { readyState: "interactive", route: "search", failure: "unknown", loadingIndicators: 1 }
          : expression.includes("return cards;") ? [] : expression.includes("marker:")
          ? { url: pageUrl, marker: "" } : { advanced: false, kind: "page", exhausted: false };
        return { result: { value } } as T;
      },
    };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider: "51job", platform: "51JOB", url: pageUrl },
      [target], "Java", controller.signal, outcome === "gate" ? 2_500 : 0, "quick", 2,
      async () => { focusRequests++; if (outcome === "gate") controller.abort(); return true; }, undefined, async () => undefined).finally(() => { settled = true; });
    for (let turn = 0; turn < 110 && !settled; turn++) {
      t.mock.timers.tick(250);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (outcome === "cancelled" && snapshotReads > 0) controller.abort();
    }
    assert.equal(settled, true, "unknown page markup must not extend the absolute readiness deadline");
    const result = await pending;
    assert.equal(paginationInputs, 0, "readiness failures and terminal results must never trigger a pagination action");
    assert.equal(result.cards.length, 0);
    assert.equal(result.coverage?.pagesVisited, Number(outcome === "empty"), "only a reviewed page or an explicit empty result counts");
    assert.equal(result.status, outcome === "empty" ? "empty" : outcome === "gate" ? "verification_required" : "unknown_layout");
    assert.equal(result.coverage?.stopReason, outcome.startsWith("loading") ? "no_progress" : outcome === "empty" ? "exhausted" : outcome === "gate" ? "cancelled" : outcome);
    assert.equal(result.coverage?.partial, outcome !== "empty");
    assert.equal(focusRequests, outcome === "gate" ? 1 : 0, "only an explicitly enabled interactive gate may request browser focus");
    if (outcome.startsWith("loading")) {
      assert.ok(snapshotReads <= 2, "unchanged loading probes may not trigger repeated full snapshots");
      const deadline = outcome === "loading-stuck" ? 20_000 : 8_000;
      assert.ok(Date.now() - startedAt >= deadline && Date.now() - startedAt <= deadline + 2_000, "readiness waits are bounded even if the shell never changes");
    } else {
      assert.equal(snapshotReads, 1, "cancellation, explicit empty results and gates do not repeat the readiness wait");
      assert.ok(Date.now() - startedAt < 4_000);
    }
  });
}

for (const mode of ["delayed", "permanent", "duplicate", "gate-before-next", "gate-before-scroll", "gate-before-fallback"] as const) {
  test(`published cards survive bounded company checks and last-moment gates: ${mode}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const boss = mode === "gate-before-scroll";
    const plan = boss ? { provider: "boss", platform: "BOSS直聘", url: "https://www.zhipin.com/web/geek/jobs?query=Java&city=101020100" } as const
      : { provider: "51job", platform: "51JOB", url: "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2" } as const;
    const { url, platform } = plan;
    const start = Date.now(), published: string[] = [];
    let advanced = 0, navigations = 0, stops = 0, snapshots = 0, gate = false, settled = false, clickedAt = 0;
    const cdp: NativeCdp = { ...cdpReturning(undefined), async send<T>(method: string, params?: Record<string, unknown>) {
      if (method === "Target.createTarget") return { targetId: "readiness-target" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "readiness-session" } as T;
      if (method === "Page.navigate") navigations++;
      if (method === "Page.stopLoading") stops++;
      if (method === "DOMSnapshot.captureSnapshot") {
        snapshots++;
        const first = card(1, url), second = card(mode === "duplicate" ? 1 : 2, url);
        if (boss) first.url = "https://www.zhipin.com/job_detail/boss_001.html";
        if (mode === "permanent" || mode === "delayed" && Date.now() - start < 1000) second.company = "";
        return syntheticSearchSnapshot(url, mode.startsWith("gate") ? [first] : [first, second], platform, "readiness-target") as T;
      }
      if (method !== "Runtime.evaluate") return {} as T;
      const expression = String(params?.expression);
      if (expression.includes("btn.click()")) {
        advanced++;
        clickedAt = Date.now();
        return { result: { value: { kind: "page", advanced: mode === "gate-before-fallback", exhausted: true } } } as T;
      }
      if (mode === "gate-before-fallback" && advanced && expression.includes("marker:") && Date.now() - clickedAt >= 2500) gate = true;
      const value = expression.includes("marker:") ? { url, marker: "1" }
        : { readyState: "complete", route: "search", failure: gate ? "verification" : "unknown",
          loadingIndicators: Number(!mode.startsWith("gate")), candidateLinks: 2, listRoots: 2 };
      return { result: { value } } as T;
    } };
    const pending = captureProviderViaNativeCdp(cdp, plan, [], "Java", undefined, 0, "quick", 2, undefined, async event => {
      if (!event.cards?.length) return;
      published.push(...event.cards.map(c => c.url));
      await Promise.resolve();
      if (mode === "gate-before-next" || mode === "gate-before-scroll") gate = true;
    }, async () => undefined).finally(() => { settled = true; });
    for (let n = 0; n < 60 && !settled; n++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.ok(settled);
    const result = await pending;
    assert.equal(result.cards.length, mode === "delayed" ? 2 : 1);
    assert.deepEqual(published, result.cards.map(c => c.url));
    assert.equal(result.coverage.pagesVisited, 1);
    assert.equal(navigations, 1);
    assert.equal(stops, 0);
    if (mode.startsWith("gate")) {
      assert.equal(advanced, Number(mode === "gate-before-fallback"));
      assert.equal(result.coverage.stopReason, "gate");
      assert.equal(result.coverage.failureKind, "verification");
    } else {
      assert.equal(result.coverage.partial, mode === "permanent");
      assert.ok(snapshots <= 3 && Date.now() - start < 3500);
      if (mode === "duplicate") assert.equal(snapshots, 1);
    }
  });
}

for (const mode of ["new-document", "same-document", "stale-loader", "wrong-url"] as const) {
  test(`51JOB pagination click binds the confirmed document: ${mode}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const url = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
    const next = url + "&pageNum=2";
    const published: string[] = [];
    let clicks = 0, navigations = 0, snapshots = 0, checkedPageTwo = false;
    const cdp: NativeCdp = { ...cdpReturning(undefined), async send<T>(method: string, params?: Record<string, unknown>) {
      const page = clicks ? 2 : 1;
      const currentUrl = clicks ? next : url;
      const switched = clicks && mode !== "same-document";
      if (method === "Target.createTarget") return { targetId: "owned-tab" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "session" } as T;
      if (method === "Page.navigate") { navigations++; return { frameId: "main", loaderId: "A" } as T; }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main",
        url: checkedPageTwo && mode === "wrong-url" ? url : currentUrl,
        loaderId: switched && !(checkedPageTwo && mode === "stale-loader") ? "B" : "A",
      } } } as T;
      if (method === "DOMSnapshot.captureSnapshot") {
        snapshots++;
        return syntheticSearchSnapshot(currentUrl, [card(page, currentUrl)], "51JOB", "main") as T;
      }
      if (method !== "Runtime.evaluate") return {} as T;
      const expression = String(params?.expression);
      if (expression.includes("btn.click()")) {
        clicks++;
        return { result: { value: { kind: "page", advanced: true, exhausted: false } } } as T;
      }
      if (expression.includes("return cards;")) {
        checkedPageTwo = true;
        return { result: { value: [card(2, next)] } } as T;
      }
      const value = expression.includes("marker:") ? { url: currentUrl, marker: String(page), documentAt: switched ? 200 : 100 }
        : { readyState: "complete", route: "search", failure: "unknown", candidateLinks: 1, listRoots: 1 };
      return { result: { value } } as T;
    } };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider: "51job", platform: "51JOB", url }, [], "Java",
      undefined, 0, "quick", 2, undefined, progress => { published.push(...(progress.cards ?? []).map(c => c.evidence.pageUrl)); },
      async () => undefined).finally(() => { settled = true; });
    for (let n = 0; n < 50 && !settled; n++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.ok(settled);
    const result = await pending;
    assert.deepEqual({ clicks, navigations, checkedPageTwo }, { clicks: 1, navigations: 1, checkedPageTwo: true });
    const expected = mode === "new-document" || mode === "same-document" ? [url, next] : [url];
    assert.deepEqual(result.cards.map(item => item.evidence.pageUrl), expected);
    assert.deepEqual(published, expected);
    assert.equal(result.coverage.pagesVisited, expected.length);
    assert.equal(snapshots, expected.length);
    assert.equal(result.coverage.stopReason, expected.length === 2 ? "page_limit" : "no_progress");
  });
}

for (const gate of ["verification", "login", "platform_limit"] as const) {
  test(`a ${gate} gate after a click preserves page one and forbids fallback navigation`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
    const url = "https://we.51job.com/pc/search?keyword=Java&jobArea=020000&searchType=2";
    let clicks = 0, navigations = 0, snapshots = 0, stops = 0;
    const cdp: NativeCdp = { ...cdpReturning(undefined), async send<T>(method: string, params?: Record<string, unknown>) {
      if (method === "Target.createTarget") return { targetId: "readiness-target" } as T;
      if (method === "Target.attachToTarget") return { sessionId: "readiness-session" } as T;
      if (method === "Page.navigate") navigations++;
      if (method === "Page.stopLoading") stops++;
      if (method === "DOMSnapshot.captureSnapshot") {
        snapshots++;
        return syntheticSearchSnapshot(url, [card(1, url)], "51JOB", "readiness-target") as T;
      }
      if (method !== "Runtime.evaluate") return {} as T;
      const expression = String(params?.expression);
      if (expression.includes("btn.click()")) {
        clicks++;
        return { result: { value: { kind: "page", advanced: true, exhausted: false } } } as T;
      }
      const value = expression.includes("marker:") ? { url, marker: "1" }
        : { readyState: "complete", route: "search", failure: clicks ? gate : "unknown", candidateLinks: 1, listRoots: 1 };
      return { result: { value } } as T;
    } };
    let settled = false;
    const pending = captureProviderViaNativeCdp(cdp, { provider: "51job", platform: "51JOB", url }, [], "Java",
      undefined, 0, "quick", 2, undefined, undefined, async () => undefined).finally(() => { settled = true; });
    for (let n = 0; n < 50 && !settled; n++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
    assert.ok(settled);
    const result = await pending;
    assert.equal(result.status, "ready");
    assert.equal(result.cards.length, 1);
    assert.equal(result.coverage.pagesVisited, 1);
    assert.equal(result.coverage.failureKind, gate);
    assert.deepEqual({ clicks, navigations, snapshots, stops }, { clicks: 1, navigations: 1, snapshots: 1, stops: 0 });
    assert.equal(result.coverage.stopReason, "gate");
  });
}

test("a fired pagination click is verified, then falls back only to the bounded next-page URL", async () => {
  const events: string[] = [];
  const transition = await confirmLiveSearchPageAdvance({
    provider: "liepin",
    expectedPageUrl: "https://www.liepin.com/zhaopin/?key=Java&currentPage=2",
    waitForTransition: async (expectedUrl, timeout) => {
      events.push(`wait:${expectedUrl ?? "click"}:${timeout}`);
      return expectedUrl ? { advanced: true, pageUrl: expectedUrl, cards: [card(2, expectedUrl)] } : { advanced: false };
    },
    navigateTo: async (pageUrl) => { events.push(`navigate:${pageUrl}`); },
  });
  assert.equal(transition.advanced, true);
  assert.deepEqual(events, [
    "wait:click:2500",
    "navigate:https://www.liepin.com/zhaopin/?key=Java&currentPage=2",
    "wait:https://www.liepin.com/zhaopin/?key=Java&currentPage=2:6000",
  ]);
});

test("BOSS never synthesizes a paginated route when click and virtual scroll do not advance", async () => {
  const events: string[] = [];
  const transition = await confirmLiveSearchPageAdvance({
    provider: "boss",
    expectedPageUrl: "https://www.zhipin.com/web/geek/job?query=Java&page=2",
    waitForTransition: async (expectedUrl, timeout) => { events.push(`wait:${expectedUrl ?? "undefined"}:${timeout}`); return { advanced: false }; },
    navigateTo: async (pageUrl) => { events.push(`navigate:${pageUrl}`); },
  });
  assert.equal(transition.advanced, false);
  assert.deepEqual(events, ["wait:undefined:2500"]);
});

test("page, card, scroll, and cancellation budgets stop with explicit partial coverage", () => {
  const currentPageUrl = "https://we.51job.com/pc/search?keyword=Java&pageNum=15";
  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: true, kind: "page", exhausted: false }, provider: "51job", currentPage: 15,
    pageLimit: 15, currentPageUrl,
  }), { action: "stop", stopReason: "page_limit" });

  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: true, kind: "scroll", exhausted: false }, provider: "boss", currentPage: 1,
    pageLimit: 15, currentPageUrl: "https://www.zhipin.com/web/geek/job?query=Java",
    cardLimitReached: true,
  }), { action: "stop", stopReason: "card_limit" });

  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: true, kind: "page", exhausted: false }, provider: "51job", currentPage: 1,
    pageLimit: 15, currentPageUrl, cancelled: true,
  }), { action: "stop", stopReason: "cancelled" });

  const scrollBudgetCoverage = createLiveBatchCoverage({
    pagesVisited: 1, scrollSteps: 20, scrollLimit: 20, pageLimit: 1, cardLimit: 3000, stopReason: "scroll_limit",
  });
  assert.equal(scrollBudgetCoverage.partial, true);
  assert.equal(scrollBudgetCoverage.stopReason, "scroll_limit");
  assert.equal(scrollBudgetCoverage.scrollSteps, scrollBudgetCoverage.scrollLimit);
});

test("coverage is complete only after verified exhaustion; budget, gate, and errors remain partial", () => {
  const exhausted = createLiveBatchCoverage({ pagesVisited: 4, pageLimit: 15, cardLimit: 1500, stopReason: "exhausted" });
  assert.equal(exhausted.partial, false);
  assert.equal(exhausted.stopReason, "exhausted");

  for (const stopReason of ["page_limit", "scroll_limit", "card_limit", "no_progress", "gate", "error", "cancelled"] as const) {
    const coverage = createLiveBatchCoverage({ pagesVisited: 15, scrollSteps: 20, scrollLimit: 20, pageLimit: 15, cardLimit: 1500, stopReason });
    assert.equal(coverage.partial, true, stopReason);
    assert.equal(coverage.stopReason, stopReason);
  }

  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: false, kind: "page", exhausted: true }, provider: "liepin", currentPage: 2,
    pageLimit: 15, currentPageUrl: "https://www.liepin.com/zhaopin/?key=Java", cancelled: true,
  }), { action: "stop", stopReason: "cancelled" }, "cancellation wins over a stale exhausted-page observation");
});

test("page-limit takes precedence over a final numbered page result", () => {
  const currentPageUrl = "https://we.51job.com/pc/search?keyword=Java&pageNum=15";
  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: false, kind: "page", exhausted: true }, provider: "51job", currentPage: 15,
    pageLimit: 15, currentPageUrl,
  }), { action: "stop", stopReason: "page_limit" });
});

test("BOSS virtual-list exhaustion is not mislabeled as a numbered-page limit", () => {
  const currentPageUrl = "https://www.zhipin.com/web/geek/job?query=Java&city=101020100";
  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: false, kind: "scroll", exhausted: true }, provider: "boss", currentPage: 1,
    pageLimit: 1, currentPageUrl,
  }), { action: "stop", stopReason: "no_progress" });
  assert.deepEqual(decideLiveBatchAdvance({
    advance: { advanced: false, kind: "scroll", exhausted: false }, provider: "boss", currentPage: 1,
    pageLimit: 1, currentPageUrl,
  }), { action: "stop", stopReason: "no_progress" });
});

test("same-route old district cards stay out of the receipt and only the requested document supplies cards", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 5_000 });
  const plan = "https://www.zhipin.com/web/geek/jobs?query=Java&city=101020100&multiBusinessDistrict=310115";
  const old = plan.replace("310115", "310101");
  const frameId = "owned-scope", published: string[] = [];
  let snapshots = 0, probeCount = 0, settled = false;
  const cdp: NativeCdp = {
    ...cdpReturning(undefined),
    async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "Target.createTarget") return { targetId: frameId } as T;
      if (method === "Target.attachToTarget") return { sessionId: "scope-session" } as T;
      if (method === "Page.navigate") return { loaderId: "new-document" } as T;
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: frameId, url: plan, loaderId: probeCount < 4 ? "old-document" : "new-document" } } } as T;
      if (method === "DOMSnapshot.captureSnapshot") {
        snapshots++;
        assert.ok(probeCount >= 4);
        return readinessSnapshot(plan, "暂无匹配岗位", "search-no-result", frameId) as T;
      }
      if (method === "Runtime.evaluate") {
        const expression = String(params?.expression);
        return { result: { value: expression.includes("marker:") ? { url: ++probeCount < 2 ? old : plan, marker: "", documentAt: probeCount < 4 ? 1 : 2 }
          : expression.includes("candidateLinks:") ? { readyState: "complete", candidateLinks: 1, loadingIndicators: 0 } : [] } } as T;
      }
      return {} as T;
    },
  };
  const pending = captureProviderViaNativeCdp(cdp, { provider: "boss", platform: "BOSS直聘", url: plan }, [], "Java", undefined, 0, "quick", 1,
    undefined, progress => { for (const card of progress.cards ?? []) published.push(card.url); },
    async () => undefined).finally(() => { settled = true; });
  for (let attempt = 0; attempt < 50 && !settled; attempt++) { t.mock.timers.tick(250); await new Promise<void>(resolve => setImmediate(resolve)); }
  assert.equal((await pending).status, "empty");
  assert.equal(snapshots, 1);
  assert.deepEqual(published, []);
});

test("retains visible tail fields and omits private-use encoded salary", () => {
  const search = "https://www.liepin.com/zhaopin/?key=机械维修技师";
  const base = card(1, search);
  const text = `机械维修技师 合成公司 ${"甲".repeat(1400)} 上海浦东新区 12-16K`;
  const valid = { ...base, platform: "猎聘" as const, url: "https://www.liepin.com/job/123456789.shtml",
    title: "机械维修技师", company: "合成公司", cardText: text, locationText: "上海浦东新区", salaryText: "12-16K" };
  const normal = sanitizeReviewedCards([valid], "liepin", search)[0];
  assert.equal(normal?.locationText, valid.locationText);
  assert.equal(normal?.salaryText, valid.salaryText);
  const encoded = sanitizeReviewedCards([{ ...valid, salaryText: "\uE001K", cardText: text + " \uE001K" }], "liepin", search)[0];
  assert.equal(encoded?.salaryText, undefined);
  assert.equal(encoded?.title, "机械维修技师");
});

test("ordinary multi-platform batches use the managed pool, and only explicit mode probes Chrome CDP", async () => {
  const { runLiveBatchSearch } = await import("../server/jd-live-batch-search");
  const events: string[] = [];
  const modes: unknown[] = [];
  const runtime: Parameters<typeof runLiveBatchSearch>[4] = {
    async getNetworkOperation() { return { fetch: async () => assert.fail("unexpected HTTP"), routeFor: () => ({ mode: "direct", source: "fixture" }) }; },
    async captureManagedLiveSearch(plan, input) {
      modes.push(input.browserMode);
      events.push("managed:" + plan.provider);
      return { ...plan, pageUrl: plan.url, status: "empty", cards: [], rawCardCount: 0, warnings: [],
        coverage: createLiveBatchCoverage({ pageLimit: 1, cardLimit: 500, stopReason: "exhausted" }) };
    },
    async checkCdpRunning() { events.push("chrome-probe"); return true; },
    async launchRealChromeCdp() { throw new Error("fixture should never launch Chrome"); },
    async connectRealChromeCdp() { events.push("chrome-connect"); throw new Error("synthetic CDP socket unavailable"); },
  };
  const input = { keyword: "Rust", providers: ["boss", "liepin"], collectionSessionId: "1c605fd5-6f24-4dea-b7b7-2ba6b416a820" };
  const normal = await runLiveBatchSearch(input, undefined, undefined, "owner", runtime);
  assert.deepEqual(events.sort(), ["managed:boss", "managed:liepin"]);
  assert.deepEqual(normal.results.map(item => item.status), ["empty", "empty"]);
  events.length = 0;
  const background = await runLiveBatchSearch({ ...input, browserMode: "managed-background" }, undefined, undefined, "owner", runtime);
  assert.deepEqual(events.sort(), ["managed:boss", "managed:liepin"]);
  assert.deepEqual(modes, [undefined, undefined, "managed-background", "managed-background"]);
  assert.deepEqual(background.results.map(item => item.status), ["empty", "empty"]);
  events.length = 0;
  const explicit = await runLiveBatchSearch({ ...input, browserMode: "chrome-cdp" }, undefined, undefined, "owner", runtime);
  assert.deepEqual(events, ["chrome-probe", "chrome-connect", "chrome-connect"]);
  assert.deepEqual(explicit.results.map(item => item.status), ["error", "error"]);
});

test("managed release aborts only the matching owner and waits for its operation to drain", async () => {
  const { runManagedLiveSearch, releaseManagedLiveSearch } = await import("../server/jd-managed-live-search");
  const id = "a8eb2426-c265-4fcb-8013-40846f2e7ec9";
  let aborted = false, finish = () => {};
  const run = runManagedLiveSearch(id, "owner", undefined, signal => new Promise<void>(resolve => {
    finish = resolve;
    signal!.addEventListener("abort", () => { aborted = true; }, { once: true });
  }));
  assert.equal(await releaseManagedLiveSearch(id, "other"), false);
  assert.equal(aborted, false);
  let drained = false;
  const release = releaseManagedLiveSearch(id, "owner").finally(() => { drained = true; });
  assert.equal(aborted, true);
  await Promise.resolve();
  assert.equal(drained, false);
  finish();
  await run;
  assert.equal(await release, true);
});

test("Zhaopin batch planning supports verified cities and stays opt-in and capped to the current page", () => {
  assert.equal(buildLiveBatchSearchPlans({ keyword: "C#" }).some(plan => plan.provider === "zhaopin"), false);
  const plans = buildLiveBatchSearchPlans({ providers: ["zhaopin", "zhaopin"], keyword: "C#", regionId: "CN" });
  assert.equal(plans.length, 1);
  assert.equal(new URL(plans[0]!.url).searchParams.get("jl"), "489");
  assert.equal(liveBatchProviderPageBudget("zhaopin", "deep", 50), 1);
  const shanghai = buildLiveBatchSearchPlans({ providers: ["zhaopin"], keyword: "C#", regionId: "cn-shanghai" });
  assert.equal(new URL(shanghai[0]!.url).searchParams.get("jl"), "538");
  for (const extra of [{ regionId: "cn-beijing" }, { regionId: "cn-shanghai", districtCode: "310115" }]) {
    assert.throws(() => buildLiveBatchSearchPlans({ providers: ["zhaopin"], keyword: "C#", ...extra }), /暂无该城市或区县的映射/);
  }
});

test("Zhaopin held browser lease pauses on a visible verification gate without clicking, reload or payload reads", async () => {
  const plan = buildLiveBatchSearchPlans({ providers: ["zhaopin"], keyword: "C#", regionId: "cn" })[0]!;
  const commands: string[] = [];
  let preserved: boolean | undefined;
  const cdp: NativeCdp = { ...cdpReturning(undefined), async send<T>(method: string, params?: Record<string, unknown>) {
    commands.push(method);
    if (method === "Target.attachToTarget") return { sessionId: "synthetic" } as T;
    if (method === "Runtime.evaluate") return { result: { value: String(params?.expression).includes("candidateLinks:")
      ? { route: "verification", failure: "verification", readyState: "complete" } : { url: plan.url, marker: "" } } } as T;
    return {} as T;
  } };
  const result = await captureProviderViaNativeCdp(cdp, plan, [], "C#", undefined, 0, "deep", 50, undefined, undefined,
    async () => undefined, { async acquire() {
      return { targetId: "synthetic", resumeCurrent: true, observeOwnedUrl() {}, async release(_reuse, preserve) { preserved = preserve; } };
    } });
  assert.equal(result.status, "verification_required");
  assert.equal(result.cards.length, 0);
  assert.equal(result.coverage.stopReason, "gate");
  assert.equal(result.coverage.partial, true);
  assert.equal(preserved, true);
  assert.equal(commands.some(method => /^(?:Input\.|Page.navigate|DOMSnapshot.captureSnapshot|Target.createTarget)/.test(method)), false);
});
