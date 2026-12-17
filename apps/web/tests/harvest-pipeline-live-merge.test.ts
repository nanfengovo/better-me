import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeLiveBatchSearchReceipts,
  OpportunityHarvestChainedClientPipeline,
} from "../src/components/atlas/harvest-pipeline";
import type { LiveBatchSearchReceipt } from "../src/lib/platform-search-client";

function receipt(keyword: string, cards: LiveBatchSearchReceipt["results"][number]["cards"], stopReason: "exhausted" | "page_limit" = "exhausted"): LiveBatchSearchReceipt {
  return {
    capturedAt: `2026-10-26T00:00:0${keyword.length}Z`,
    results: [{
      provider: "51job",
      platform: "51JOB",
      pageUrl: `https://we.51job.com/pc/search?keyword=${encodeURIComponent(keyword)}`,
      status: "ready",
      cards,
      rawCardCount: cards.length,
      warnings: [],
      coverage: {
        pagesVisited: 2,
        scrollSteps: 0,
        scrollLimit: 0,
        pageLimit: 15,
        cardLimit: 3,
        stopReason,
        partial: stopReason !== "exhausted",
      },
    }],
  };
}

function card(id: string) {
  return {
    url: `https://jobs.51job.com/shanghai/${id}.html`,
    platform: "51JOB" as const,
    title: `C# 岗位 ${id}`,
    company: `公司 ${id}`,
    cardText: `C# 岗位 ${id} 公司 ${id} 上海`,
    evidence: {
      pageUrl: `https://we.51job.com/pc/search?keyword=${id}`,
      cardSelector: ".joblist-item",
      fields: [
        { field: "url" as const, selector: "a", text: `https://jobs.51job.com/shanghai/${id}.html` },
        { field: "title" as const, selector: ".jobname", text: `C# 岗位 ${id}` },
        { field: "company" as const, selector: ".company", text: `公司 ${id}` },
      ],
    },
  };
}

test("a genuine empty keyword cannot hide a timeout, an interrupted stream or a later platform limit", () => {
  const empty = receipt("C#", []);
  empty.results[0]!.status = "empty";
  const timeout = receipt(".NET", []);
  const missed = timeout.results[0]!;
  missed.status = "unknown_layout";
  missed.error = "synthetic timeout";
  missed.coverage = { ...missed.coverage, stopReason: "no_progress", partial: true, failureKind: "timeout" };
  const first = mergeLiveBatchSearchReceipts([empty, timeout], ["C#", ".NET"]).results[0]!;
  assert.equal(first.status, "unknown_layout");
  assert.equal(first.error, "synthetic timeout");
  assert.equal(first.coverage.failureKind, "timeout");
  const lost = mergeLiveBatchSearchReceipts([empty], ["C#", ".NET"], [{ term: ".NET", providers: ["51job"], error: "lost stream" }]).results[0]!;
  assert.equal(lost.status, "error");
  assert.equal(lost.coverage.stopReason, "error");
  const limited = receipt("CSharp", []);
  limited.results[0]!.status = "error";
  limited.results[0]!.error = "synthetic limit";
  limited.results[0]!.coverage = { ...missed.coverage, stopReason: "gate", failureKind: "platform_limit" };
  missed.status = "error";
  missed.coverage = { ...missed.coverage, stopReason: "error", failureKind: "network" };
  for (const receipts of [[empty, limited], [timeout, limited], [limited, timeout]]) {
    const merged = mergeLiveBatchSearchReceipts(receipts, ["C#", "CSharp"]).results[0]!;
    assert.equal(merged.status, "error");
    assert.equal(merged.error, "synthetic limit");
    assert.equal(merged.coverage.stopReason, "gate");
    assert.equal(merged.coverage.failureKind, "platform_limit");
  }
  const both = mergeLiveBatchSearchReceipts([empty, empty], ["C#", "CSharp"]).results[0]!;
  assert.equal(both.status, "empty");
  assert.equal(both.coverage.partial, false);
});

test("later keyword failures retain their own structured reason in cumulative coverage", () => {
  const first = receipt("C#", [card("1")]);
  const later = receipt(".NET", [card("2")]);
  later.results[0]!.coverage = { ...later.results[0]!.coverage, stopReason: "gate", partial: true, failureKind: "platform_limit" };
  const merged = mergeLiveBatchSearchReceipts([first, later], ["C#", ".NET"], []);
  assert.equal(merged.results[0]!.coverage.stopReason, "gate");
  assert.equal(merged.results[0]!.coverage.failureKind, "platform_limit");
});

test("merging synonym captures deduplicates cards and sums per-query coverage", () => {
  const merged = mergeLiveBatchSearchReceipts(
    [
      receipt("C#", [card("1"), card("2")]),
      receipt(".NET", [card("2"), card("3")], "page_limit"),
    ],
    ["C#", ".NET"],
  );

  const result = merged.results[0]!;
  assert.equal(result.cards.length, 3);
  assert.equal(result.rawCardCount, 4);
  assert.equal(result.coverage.pagesVisited, 4);
  assert.equal(result.coverage.pageLimit, 30);
  assert.equal(result.coverage.stopReason, "page_limit");
  assert.equal(result.coverage.partial, true);
  assert.ok(result.warnings.some((warning) => warning.includes("C#、.NET")));
});

test("synonym tracking links use platform identities without discarding raw capture counts", () => {
  const first = receipt("C#", [card("1")]);
  const next = receipt(".NET", [{ ...card("1"), url: `${card("1").url}?trackingId=different` }, card("2")]);
  const merged = mergeLiveBatchSearchReceipts([first, next], ["C#", ".NET"]);
  assert.equal(merged.results[0]!.cards.length, 2);
  assert.equal(merged.results[0]!.rawCardCount, 3);
  assert.equal(next.results[0]!.cards.length, 2, "original keyword evidence is not mutated");
});

test("later verified location on a repeated posting keeps that entire card and search page", async () => {
  const first = card("123456789");
  const locationText = "上海市浦东新区";
  const pageUrl = "https://we.51job.com/pc/search?keyword=CSharp";
  const second = { ...first, locationText, cardText: first.cardText + " " + locationText, evidence: {
    ...first.evidence, pageUrl, fields: [...first.evidence.fields, { field: "locationText" as const, selector: ".location", text: locationText }],
  } };
  const merged = mergeLiveBatchSearchReceipts([receipt("C#", [first]), receipt("CSharp", [second])], ["C#", "CSharp"]);
  assert.equal(merged.results[0]!.cards.length, 1);
  assert.deepEqual(merged.results[0]!.cards[0], second);
  const laterUnverified = { ...second, locationText: "不具备证据的地址" };
  const guarded = mergeLiveBatchSearchReceipts([receipt("C#", [first]), receipt("CSharp", [laterUnverified])], ["C#", "CSharp"]);
  assert.deepEqual(guarded.results[0]!.cards[0], first);
});

test("merged card budget is explicit instead of returning an oversized result", () => {
  const merged = mergeLiveBatchSearchReceipts(
    [receipt("C#", [card("1"), card("2"), card("3")]), receipt(".NET", [card("4")])],
    ["C#", ".NET"],
  );
  const result = merged.results[0]!;
  assert.equal(result.cards.length, 3);
  assert.equal(result.coverage.stopReason, "card_limit");
  assert.equal(result.coverage.partial, true);
});

test("pipeline uses the SSE route and publishes platform progress before the next synonym starts", async () => {
  const observed: string[] = [];
  const originalFetch = globalThis.fetch;
  const cardData = card("streamed");
  const result = {
    provider: "liepin", platform: "猎聘", pageUrl: "https://www.liepin.com/zhaopin/?key=C%23",
    status: "ready", cards: [{ ...cardData, platform: "猎聘", company: "公司 streamed" }], rawCardCount: 1, warnings: [],
    coverage: { pagesVisited: 1, scrollSteps: 0, scrollLimit: 0, pageLimit: 5, cardLimit: 500, stopReason: "exhausted", partial: false },
  };
  let calls = 0;
  globalThis.fetch = async (_input, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    assert.equal(body.action, "live-batch-search-stream");
    if (calls === 2) assert.ok(observed.includes("provider-result"), "first platform cards should arrive before the next keyword request");
    const pageLimit = 5, scrollLimit = 0, cardLimit = 500;
    const events = [
      { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit, scrollLimit, cardLimit },
      { type: "provider-start", provider: "liepin", platform: "猎聘", pageLimit, scrollLimit, cardLimit },
      { type: "provider-progress", provider: "liepin", platform: "猎聘", pagesVisited: 1, scrollSteps: 0, cardsCaptured: 1, pageLimit, scrollLimit, cardLimit },
      { type: "provider-result", result },
      { type: "complete", capturedAt: "2026-10-26T00:00:00.000Z", providers: ["liepin"] },
    ];
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    const pipeline = new OpportunityHarvestChainedClientPipeline({
      client: {} as never,
      keyword: "C#",
      depth: "quick",
      onLiveProgress: event => observed.push(event.type),
    });
    await pipeline.stage2_HarvestLivePlatforms();
    assert.equal(calls, 2);
    assert.ok(observed.includes("provider-progress"));
    assert.ok(observed.includes("provider-result"));
  } finally { globalThis.fetch = originalFetch; }
});

test("a later verification gate remains actionable alongside already captured cards", () => {
  const ready = receipt("C#", [card("123456789")]);
  const provider = ready.results[0]!;
  const later: LiveBatchSearchReceipt = { ...ready, results: [{ ...provider, status: "verification_required", cards: [], rawCardCount: 0,
    coverage: { ...provider.coverage, stopReason: "gate", partial: true } }] };
  const merged = mergeLiveBatchSearchReceipts([ready, later], ["C#", "CSharp"]).results[0]!;
  assert.equal(merged.cards.length, 1);
  assert.equal(merged.coverage.stopReason, "gate");
  assert.equal(merged.coverage.failureKind, "verification");
});

test("pipeline ends with explicit partial coverage when platforms return failures or login gates", async () => {
  const originalFetch = globalThis.fetch;
  const providers = [
    { provider: "liepin", platform: "猎聘", pageUrl: "https://www.liepin.com/zhaopin/?key=C%23", status: "error", stopReason: "error", error: "Synthetic Liepin failure" },
    { provider: "51job", platform: "51JOB", pageUrl: "https://we.51job.com/pc/search?keyword=C%23", status: "error", stopReason: "error", error: "Synthetic 51JOB failure" },
    { provider: "boss", platform: "BOSS直聘", pageUrl: "https://www.zhipin.com/web/geek/job?query=C%23", status: "login_required", stopReason: "gate" },
    { provider: "linkedin", platform: "LinkedIn", pageUrl: "https://www.linkedin.com/jobs/search/?keywords=C%23", status: "error", stopReason: "error", error: "Synthetic LinkedIn failure" },
  ] as const;
  const progress: Array<{ message: string; stats?: Record<string, number | string> }> = [];
  globalThis.fetch = async () => {
    const events: Array<Record<string, unknown>> = [];
    for (const entry of providers) {
      const pageLimit = 5, scrollLimit = entry.provider === "boss" ? 80 : 0, cardLimit = 500;
      events.push({ type: "provider-queued", provider: entry.provider, platform: entry.platform, pageLimit, scrollLimit, cardLimit });
      events.push({ type: "provider-start", provider: entry.provider, platform: entry.platform, pageLimit, scrollLimit, cardLimit });
    }
    for (const entry of providers) {
      events.push({ type: "provider-result", result: {
        provider: entry.provider, platform: entry.platform, pageUrl: entry.pageUrl, status: entry.status,
        cards: [], rawCardCount: 0, warnings: [], ...("error" in entry && entry.error ? { error: entry.error } : {}),
        coverage: { pagesVisited: 0, pageLimit: entry.provider === "boss" ? 1 : 5, scrollSteps: 0, scrollLimit: entry.provider === "boss" ? 80 : 0, cardLimit: 500, stopReason: entry.stopReason, partial: true },
      } });
    }
    events.push({ type: "complete", capturedAt: "2026-10-26T00:00:00.000Z", providers: providers.map(entry => entry.provider) });
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    const pipeline = new OpportunityHarvestChainedClientPipeline({ client: {} as never, keyword: "C#", depth: "quick", onLiveProgress() {} });
    pipeline.onProgress(({ stage, message, stats }) => { if (stage === "platform-harvest") progress.push({ message, stats }); });
    await pipeline.stage2_HarvestLivePlatforms();
    const final = progress.at(-1)!;
    assert.match(final.message, /本轮平台读取已结束（部分覆盖/);
    assert.match(final.message, /3 个失败、1 个需登录\/验证/);
    assert.equal(final.stats?.failedPlatforms, 3);
    assert.equal(final.stats?.blockedPlatforms, 1);
    assert.equal(final.stats?.partialPlatforms, 4);
    assert.doesNotMatch(final.message, /全网实时抓取完成/);
  } finally { globalThis.fetch = originalFetch; }
});
