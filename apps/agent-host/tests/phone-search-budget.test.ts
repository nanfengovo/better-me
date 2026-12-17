import assert from "node:assert/strict";
import { test } from "node:test";
import { createPhoneJobCollector } from "../src/phone-use/collector.js";
import { createPhoneDriver } from "../src/phone-use/driver.js";
import { createPhoneNavigator } from "../src/phone-use/navigator.js";
import { createPhoneVisionAdvisor } from "../src/phone-use/vision-advisor.js";
import type { PhoneCollectStartOptions, PhoneCollectedJob, PhoneOcrBlock } from "../src/phone-use/types.js";
import { nextSearchBudget } from "../src/phone-use/search-budget.js";

const request = {
  platform: "boss", deviceType: "ios-continuity", city: "上海", keyword: "Java",
  minMonthlyCny: 25000, autoRun: true, maxJobs: 30,
} satisfies PhoneCollectStartOptions;

function job(page: number): PhoneCollectedJob {
  return {
    id: "card-" + page, platform: "boss", platformName: "BOSS直聘", company: "合成企业" + page,
    title: "Java 开发", cardText: "Java 开发", locationText: "上海", salaryText: "25-35K",
    tags: [], capturedAt: "2026-12-11T00:00:00Z", screenshotHash: "fixture-" + page,
  };
}

function fixture(cards: (page: number) => PhoneCollectedJob[], modelReply?: (payload: Record<string, unknown>) => unknown,
  comparisons?: string[][]) {
  let page = 0;
  const queries: string[] = [];
  const blocks: PhoneOcrBlock[] = [
    { id: 1, text: "BOSS直聘", center: [0.5, 0.05], bbox: [0.4, 0.04, 0.6, 0.06], confidence: 1 },
    { id: 2, text: "职位", center: [0.1, 0.95], bbox: [0.05, 0.93, 0.15, 0.97], confidence: 1 },
    { id: 3, text: "消息", center: [0.5, 0.95], bbox: [0.4, 0.93, 0.6, 0.97], confidence: 1 },
  ];
  const driver = {
    ...createPhoneDriver({}),
    observe: async () => ({ ok: true, width: 400, height: 800, elapsedMs: 1, ocrEngine: "fixture",
      blocks, cards: cards(page), humanGate: null, sha256: "fixture" + page,
      ...(comparisons ? { imagePath: "fixture-" + page } : {}) }),
    snapshotOnly: async () => assert.fail("a second snapshot after each iOS list swipe is redundant"),
    swipe: async () => { page++; return { ok: true }; },
    tap: async () => assert.fail("unexpected tap"),
    type: async () => assert.fail("unexpected keyboard input"),
  };
  const navigator = createPhoneNavigator({ driver });
  navigator.searchJobs = async ({ platform, keyword }) => {
    queries.push(keyword);
    return { ok: true, platform, keyword, cards: [], trace: [], humanGate: null, screenState: "target_app_job_list" };
  };
  const advisor = modelReply && createPhoneVisionAdvisor({ fetch: async (url, init) => {
    if (String(url).endsWith("/api/tags")) return Response.json({ models: [{ name: "gemma4:e2b-it-qat" }] });
    const body = JSON.parse(String(init?.body));
    const reply = modelReply(JSON.parse(body.messages[1].content));
    return Response.json({ message: { content: JSON.stringify(reply) } });
  } });
  const collector = createPhoneJobCollector({ driver, navigator, visionAdvisor: advisor,
    visionBridge: comparisons && {
      checkStability: async () => assert.fail("unexpected stability poll"),
      checkScrollDelta: async (before, after) => {
        comparisons.push([before, after]);
        return { ok: true, deltaYNorm: 0, confidence: 1, reachedBottom: true, diffScore: 0 };
      },
    },
    readingDelayMs: () => 0, detailSettleDelayMs: 0, sleep: async () => {} });
  const run = async (options: Partial<PhoneCollectStartOptions> = {}) => {
    const { session } = await collector.startCollection("owner", { ...request, ...options });
    await new Promise<void>(resolve => setImmediate(resolve));
    return collector.getCollectionStatus("owner", session.sessionId).session!;
  };
  return { collector, navigator, queries, run, swipes: () => page };
}

test("the same automatic search can reach its target beyond 12 scrolls, bounded by the host and caller", async t => {
  for (const [options, expected] of [[{}, 29], [{ maxScrolls: 12 }, 12], [{ maxJobs: 40 }, 30]] as const) {
    const { run, collector, swipes } = fixture(page => [job(page)]);
    t.after(() => collector.close());
    const result = await run(options);
    assert.equal(result.status, "completed");
    assert.equal(swipes(), expected);
    assert.equal(result.jobs.length, expected + 1);
    assert.equal(result.adaptiveScrollLimit, expected === 12 ? undefined : 30);
    assert.equal(result.trace.some(entry => entry.action === "agent_search_extend"), expected !== 12);
  }
});

test("large single-app targets can keep a productive list past 30 swipes, with explicit bounds and stall checks", async t => {
  for (const [options, swipesExpected, limit] of [
    [{ maxJobs: 100 }, 99, 100], [{ maxJobs: 60 }, 59, 60],
    [{ maxJobs: 100, maxScrolls: 20 }, 20, undefined],
  ] as const) {
    const { run, collector, swipes } = fixture(page => [job(page)]);
    t.after(() => collector.close());
    const result = await run(options);
    assert.equal(result.status, "completed");
    assert.equal(swipes(), swipesExpected);
    assert.equal(result.jobs.length, swipesExpected + 1);
    assert.equal(result.adaptiveScrollLimit, limit);
  }
  const { run, collector, swipes } = fixture(page => [job(Math.min(page, 34))]);
  t.after(() => collector.close());
  const stopped = await run({ maxJobs: 100 });
  assert.equal(stopped.jobs.length, 35);
  assert.ok(swipes() <= 38);
  const pending = [{ fresh: 1, matched: 0, pending: 1 }];
  assert.equal(nextSearchBudget(pending, 60, 28, 100)?.maximum, 2);
  assert.equal(nextSearchBudget(pending, 60, 30, 100), null);
  assert.equal(nextSearchBudget([{ fresh: 1, matched: 1, pending: 0 }], 60, 100, 999), null);
});

test("iOS uses consecutive verified observations, checking for bottom only when no new cards appear", async t => {
  const comparisons: string[][] = [];
  const { run, swipes, collector } = fixture(page => [job(Math.min(page, 1))], undefined, comparisons);
  t.after(() => collector.close());
  const result = await run({ maxJobs: 100, openDetail: false });
  assert.equal(result.status, "completed");
  assert.equal(swipes(), 3);
  assert.deepEqual(comparisons, [["fixture-1", "fixture-2"], ["fixture-2", "fixture-3"]]);
  assert.equal(result.trace.at(-1)?.action, "reached_list_bottom");
});

test("the local advisor gets counts only at a budget decision and cannot change filters or exceed its grant", async t => {
  const calls: Record<string, unknown>[] = [];
  const { run, collector } = fixture(page => [job(page)], payload => {
    calls.push(payload);
    return calls.length === 1 ? { additionalScrolls: 2 } : { additionalScrolls: 900, minMonthlyCny: 1 };
  });
  t.after(() => collector.close());
  const result = await run({ maxJobs: 18 });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0]?.cards, []);
  assert.equal(result.scrollCount, 17);
  assert.equal(result.minMonthlyCny, 25000);
  assert.deepEqual(result.trace.filter(entry => entry.action === "agent_search_extend")
    .map(entry => entry.detail.includes("gemma4")), [true, false]);
});

test("a stagnant feed ends early and a low-yield feed can be closed by the advisor", async t => {
  const stuck = fixture(() => [job(0)]);
  const low = fixture(page => [{ ...job(page), salaryText: "10-20K" }], () => ({ additionalScrolls: 0 }));
  t.after(() => stuck.collector.close());
  t.after(() => low.collector.close());
  assert.equal((await stuck.run()).trace.at(-1)?.action, "search_stalled");
  assert.equal(stuck.swipes(), 4);
  const ended = await low.run();
  assert.equal(ended.jobs.length, 0);
  assert.equal(ended.scrollCount, 12);
  assert.ok(ended.trace.some(entry => entry.action === "agent_search_finish"));
  assert.equal(nextSearchBudget([{ fresh: 4, matched: 0, pending: 0 }], 30, 16, 30), null);
});

test("an unrepresentable alias falls back to the last verified query and preserves the original target", async t => {
  const { collector, navigator, queries, run } = fixture(page => [{ ...job(page), title: "C# 开发",
    salaryText: page ? "25-30K" : "15-30K" }], () => ({ alternative: 2 }));
  t.after(() => collector.close());
  const search = navigator.searchJobs;
  navigator.searchJobs = async options => {
    const result = await search(options);
    return options.keyword === "ASP.NET Core" ? { ...result, ok: false, error: "search_input_unrepresentable",
      screenState: "target_app_search_input" } : { ...result, appliedSearchText: "C#" };
  };
  const result = await run({ keyword: "C# .NET", maxJobs: 1 });
  assert.deepEqual(queries.slice(0, 3), ["C# .NET", "ASP.NET Core", "C# .NET"]);
  assert.ok(result.trace.some(entry => entry.action === "search_input_recovery"));
  assert.equal(result.keyword, "C# .NET");
  assert.equal(result.jobs.length, 1);
  assert.equal(result.reviewedJobs?.length, 2);
});

test("a human gate takes precedence over input recovery and blocks query substitution", async t => {
  const { collector, navigator, run, swipes, queries } = fixture(page => [job(page)]);
  t.after(() => collector.close());
  const search = navigator.searchJobs;
  navigator.searchJobs = async options => ({
    ...await search(options), ok: false, error: "search_input_unrepresentable", screenState: "target_app_search_input",
    humanGate: { reason: "captcha", matchedText: "验证码", confidence: 1 },
  });
  const result = await run({ keyword: "C# .NET" });
  assert.equal(result.status, "paused_for_human");
  assert.deepEqual(queries, ["C# .NET"]);
  assert.equal(swipes(), 0);
  assert.equal(result.jobs.length, 0);
});

test("a later complete card upgrades the first ID without duplicating it or reversing a user exclusion", async t => {
  for (const exclude of [false, true]) {
    const first = { ...job(0), locationText: undefined, recruiterText: "示例招聘人" };
    const later = { ...first, locationText: "上海", id: "after-scroll" };
    const { collector } = fixture(page => [page ? later : first]);
    t.after(() => collector.close());
    const { session } = await collector.startCollection("owner", { ...request, autoRun: false, maxScrolls: 1 });
    const id = session.sessionId;
    await collector.stepCollection("owner", id);
    if (exclude) await collector.reviewJob("owner", id, first.id, "exclude");
    const result = (await collector.stepCollection("owner", id)).session;
    assert.equal(result.reviewedJobs?.length, 1);
    assert.equal(result.reviewedJobs?.[0]?.id, first.id);
    assert.equal(result.reviewedJobs?.[0]?.locationText, "上海");
    assert.equal(result.reviewedJobs?.[0]?.review?.status, exclude ? "excluded" : "matched");
    assert.equal(result.jobs.length, exclude ? 0 : 1);
  }
});
