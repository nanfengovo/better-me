import assert from "node:assert/strict";
import test from "node:test";
import { formatLivePlatformNotice } from "../src/components/atlas/atlas-live-harvest-notice";
import { createAtlasDemo } from "../src/components/atlas/demo";
import { OpportunityHarvestChainedClientPipeline, type ClientPipelineProgress } from "../src/components/atlas/harvest-pipeline";
import { applyLiveBatchStreamEvent, buildLiveHarvestView, mergeLiveHarvestViews, type LiveHarvestView } from "../src/components/atlas/live-harvest-view";
import { scopeLiveHarvestCards } from "../src/components/atlas/harvest-scope";
import { LiveCardCommitQueue, type LiveCommitStats } from "../src/components/atlas/live-card-commit-queue";
import type { createAtlasSourceClient } from "../src/components/atlas/service-client";
import type { LiveBatchProviderResultClient } from "../src/lib/platform-search-client";

type Client = ReturnType<typeof createAtlasSourceClient>;

test("domestic stream keeps raw evidence but only matching disclosed locations reach import", async () => {
  const originalFetch = globalThis.fetch;
  const data = createAtlasDemo();
  const locations = ["上海市浦东新区", "United States, Ohio", undefined, "上海市松江区公司", "上海-松江区"];
  const cards = locations.map((locationText, index) => ({ ...card(index + 1), locationText }));
  const imported: string[] = [];
  const client = {
    snapshot: async () => data,
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async (input: { cards: typeof cards }) => {
      imported.push(...input.cards.map(card => card.url));
      return { revision: data.revision, jobIds: [], counts: { newJobs: 0, updatedJobs: 0, unchangedJobs: input.cards.length } };
    },
  } as unknown as Client;
  let rawCount = 0;
  globalThis.fetch = async () => stream(cards);
  try {
    await new OpportunityHarvestChainedClientPipeline({ client, keyword: "C#", region: "中国", depth: "quick",
      marketScope: { market: "domestic", countryCodes: ["CN", "HK", "MO", "TW"] }, enrichAfterCommit: false,
      onLiveProgress() {}, onLiveResults(receipt, query) {
        rawCount = receipt.results[0]?.cards.length ?? 0;
        assert.equal(query.market, "domestic");
      },
    }).execute();
    assert.equal(rawCount, locations.length, "raw outside/unknown evidence must not be silently discarded");
    assert.deepEqual(imported, [cards[0]!.url, cards[4]!.url]);
  } finally { globalThis.fetch = originalFetch; }
});

test("a richer observation of the same posting converges the displayed location and confirmed index IDs", async () => {
  const first = card(1), locationText = "上海市浦东新区";
  const stronger = { ...first, locationText, cardText: first.cardText + " " + locationText,
    evidence: { ...first.evidence, fields: [...first.evidence.fields, { field: "locationText" as const, selector: ".location", text: locationText }] } };
  const data = createAtlasDemo();
  const jobId = data.jobs[0]!.id;
  const imported: string[] = [];
  const client = {
    snapshot: async () => data,
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async (input: { cards: Array<typeof stronger> }) => {
      imported.push(...input.cards.map(card => card.locationText));
      return { revision: data.revision, jobIds: [jobId], counts: { newJobs: 0, updatedJobs: 1 } };
    },
  } as unknown as Client;
  let reads = 0, view: LiveHarvestView | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => stream([++reads === 1 ? first : stronger]);
  try {
    const result = await new OpportunityHarvestChainedClientPipeline({ client, keyword: "C#", region: "上海", depth: "quick",
      marketScope: { market: "domestic", countryCodes: ["CN"] },
      onLiveProgress(event, receipt, query) { view = applyLiveBatchStreamEvent(view, receipt, query, event); },
      onLiveResults(receipt, query) { view = mergeLiveHarvestViews(view, buildLiveHarvestView(receipt, query)); },
    }).execute();
    assert.deepEqual(imported, [locationText]);
    assert.deepEqual(result.confirmedJobIds, [jobId]);
    const captured = view as LiveHarvestView | null;
    assert.ok(captured);
    const scope = scopeLiveHarvestCards(captured.cards, captured.query);
    assert.equal(captured.cards.length, 1);
    assert.equal(scope.matching[0]?.card.locationText, locationText);
  } finally { globalThis.fetch = originalFetch; }
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function card(index = 1): LiveBatchProviderResultClient["cards"][number] {
  const url = `https://www.liepin.com/job/${100000 + index}.shtml`;
  const title = `C# engineer ${index}`;
  return { platform: "猎聘", url, title, company: "Synthetic Company", cardText: `${title} Synthetic Company`,
    evidence: { pageUrl: `https://www.liepin.com/zhaopin/?key=C%23&currentPage=${index - 1}`, cardSelector: ".job-card", fields: [
      { field: "url", selector: "a", text: url }, { field: "title", selector: ".title", text: title },
      { field: "company", selector: ".company", text: "Synthetic Company" },
    ] } };
}

function stream(cards: LiveBatchProviderResultClient["cards"]): Response {
  const coverage = { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: "exhausted" as const, partial: false };
  const result: LiveBatchProviderResultClient = { provider: "liepin", platform: "猎聘", pageUrl: "https://www.liepin.com/zhaopin/?key=C%23",
    status: cards.length ? "ready" : "empty", cards, rawCardCount: cards.length, warnings: [], coverage };
  return new Response([
    { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
    { type: "provider-progress", provider: "liepin", platform: "猎聘", pagesVisited: 1, scrollSteps: 0, cardsCaptured: cards.length, pageLimit: 5, scrollLimit: 0, cardLimit: 500, cards },
    { type: "provider-result", result },
    { type: "complete", capturedAt: "2026-10-27T00:00:00.000Z", providers: ["liepin"] },
  ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
}

for (const started of [false, true]) {
  test(`a missing terminal provider is reported without inventing an empty receipt (progress=${started})`, async () => {
    const originalFetch = globalThis.fetch;
    const partial = (await stream([]).text()).split('data: {"type":"complete"')[0];
    const info = { provider: "boss", platform: "BOSS直聘", pageLimit: 1, scrollLimit: 20, cardLimit: 500 };
    const events = started ? [
      { ...info, type: "provider-queued" }, { ...info, type: "provider-start" },
      { ...info, type: "provider-progress", pagesVisited: 1, scrollSteps: 3, cardsCaptured: 0 },
    ] : [];
    globalThis.fetch = async () => new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join("") + partial);
    let view: LiveHarvestView | null = null;
    const actualReceipts = new Set<string>();
    const progress: ClientPipelineProgress[] = [];
    try {
      const result = await new OpportunityHarvestChainedClientPipeline({
        client: {} as Client, keyword: "Rust", depth: "quick", providers: ["liepin", "boss"],
        onLiveProgress(event, receipt, query) { view = applyLiveBatchStreamEvent(view, receipt, query, event); },
        onLiveResults(receipt, query) {
          for (const row of receipt.results) actualReceipts.add(row.provider);
          view = mergeLiveHarvestViews(view, buildLiveHarvestView(receipt, query));
        },
      }).onProgress(event => progress.push(event)).execute();
      const boss = result.platformCoverage.find(r => r.provider === "boss");
      assert.deepEqual([...actualReceipts], ["liepin"]);
      assert.equal(boss?.status, "error");
      assert.equal(boss?.coverage.scrollSteps, started ? 3 : 0);
      assert.equal(boss?.coverage.partial, true);
      assert.equal(result.platformCoverage.find(r => r.provider === "liepin")?.status, "empty");
      assert.equal(result.totalCardsFetched, 0);
      assert.equal(result.failedQueryTerms, 1);
      const state = (view as LiveHarvestView | null)?.providers.find(r => r.provider === "boss");
      assert.equal(state?.status, "error");
      assert.match(state?.error ?? "", /未收到最终回执/);
      assert.equal(progress.findLast(event => event.stage === "platform-harvest")?.stats?.failedPlatforms, 1);
    } finally { globalThis.fetch = originalFetch; }
  });
}

test("commits the first SSE card batch while a later keyword is still harvesting", async () => {
  const originalFetch = globalThis.fetch;
  const heldKeyword = deferred();
  const secondKeywordStarted = deferred();
  const firstCommitted = deferred();
  const data = createAtlasDemo();
  let imports = 0;
  let requests = 0;
  const browserModes: unknown[] = [];
  const client = {
    snapshot: async () => ({ ...data, revision: data.revision + imports }),
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => {
      imports++;
      firstCommitted.resolve();
      return { revision: data.revision + imports, jobIds: [], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } };
    },
  } as unknown as Client;
  globalThis.fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body));
    assert.equal(request.action, "live-batch-search-stream");
    browserModes.push(request.input?.browserMode);
    if (++requests === 2) {
      secondKeywordStarted.resolve();
      await heldKeyword.promise;
      return stream([]);
    }
    return stream([card()]);
  };
  const running = new OpportunityHarvestChainedClientPipeline({ client, keyword: "C#", depth: "quick", onLiveProgress() {} }).execute();
  try {
    await secondKeywordStarted.promise;
    // A bounded turn drain makes this a deterministic ordering assertion, not
    // a real network or wall-clock performance benchmark.
    await Promise.race([firstCommitted.promise, new Promise<void>((resolve) => setImmediate(resolve))]);
    assert.equal(imports, 1, "first captured batch must commit before the later keyword can finish");
  } finally {
    heldKeyword.resolve();
    await running;
    globalThis.fetch = originalFetch;
  }
  assert.equal(imports, 1, "progress, provider-result and final receipt must not import the same card again");
  assert.deepEqual(browserModes, Array.from({ length: requests }, () => "managed-background"));
});

function capture(index: number) {
  return { provider: "liepin" as const, platform: "猎聘" as const, cards: [card(index)], capturedAt: "2026-10-27T00:00:00.000Z", cardLimit: 500 };
}

test("bounded admission waits for the single writer and never overlaps imports", async () => {
  const firstImportStarted = deferred();
  const releaseFirst = deferred();
  const data = createAtlasDemo();
  let imports = 0, active = 0, maxActive = 0;
  const progress: LiveCommitStats[] = [];
  const client = {
    snapshot: async () => ({ ...data, revision: data.revision + imports }),
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => {
      active++;
      maxActive = Math.max(active, maxActive);
      if (imports === 0) { firstImportStarted.resolve(); await releaseFirst.promise; }
      imports++;
      active--;
      return { revision: data.revision + imports, jobIds: [], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } };
    },
  } as unknown as Client;
  const queue = new LiveCardCommitQueue({ client, maxPendingBatches: 2, onStats: stats => progress.push(stats) });
  await queue.enqueue(capture(1));
  await firstImportStarted.promise;
  await queue.enqueue(capture(2));
  let thirdAdmitted = false;
  const third = queue.enqueue(capture(3)).then(() => { thirdAdmitted = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  try { assert.equal(thirdAdmitted, false, "a full queue must backpressure the SSE consumer"); }
  finally { releaseFirst.resolve(); await third; }
  const result = await queue.finish();
  assert.equal(imports, 3);
  assert.equal(maxActive, 1);
  assert.ok(progress.every(stats => stats.pendingBatches <= 2));
  assert.equal(result.stats.pendingCards, 0);
  assert.equal(result.stats.committedCards, 3);
});

test("concurrent producers reserve capacity atomically", async () => {
  const firstImportStarted = deferred(), releaseFirst = deferred();
  const data = createAtlasDemo();
  let imports = 0;
  const progress: LiveCommitStats[] = [];
  const client = {
    snapshot: async () => ({ ...data, revision: data.revision + imports }),
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => {
      if (!imports) { firstImportStarted.resolve(); await releaseFirst.promise; }
      return { revision: data.revision + ++imports, jobIds: [], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } };
    },
  } as unknown as Client;
  const queue = new LiveCardCommitQueue({ client, maxPendingBatches: 2, onStats: stats => progress.push(stats) });
  const producers = Promise.all([queue.enqueue(capture(1)), queue.enqueue(capture(2)), queue.enqueue(capture(3))]);
  await firstImportStarted.promise;
  try { assert.ok(progress.every(stats => stats.pendingBatches <= 2), "simultaneous callers must not reserve the same free slot"); }
  finally { releaseFirst.resolve(); await producers; await queue.finish(); }
  assert.equal(imports, 3);
});

test("many evidence pages publish the first and final snapshots without downloading one per batch", async () => {
  const data = createAtlasDemo();
  let imports = 0, snapshotReads = 0;
  const published: Array<{ revision: number; cards: number }> = [];
  const client = {
    snapshot: async () => { snapshotReads++; return { ...data, revision: data.revision + imports }; },
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => ({ revision: data.revision + ++imports, jobIds: [], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } }),
  } as unknown as Client;
  const queue = new LiveCardCommitQueue({ client, now: () => 1000, onSnapshot: (snapshot, stats) => published.push({ revision: snapshot.revision, cards: stats.committedCards }) });
  for (let index = 1; index <= 30; index++) await queue.enqueue(capture(index));
  const result = await queue.finish();
  assert.equal(imports, 30);
  assert.equal(snapshotReads, 3, "initial CAS snapshot + immediate first publication + authoritative final refresh");
  assert.deepEqual(published.map(value => value.cards), [1, 30]);
  assert.equal(result.snapshot?.revision, data.revision + 30);
});

test("cancelled admission and writer settle without starting pending imports", async () => {
  const abort = new AbortController();
  const firstImportStarted = deferred();
  const releaseFirst = deferred();
  const data = createAtlasDemo();
  let imports = 0;
  const progress: LiveCommitStats[] = [];
  const client = {
    snapshot: async () => data,
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => {
      imports++;
      firstImportStarted.resolve();
      await releaseFirst.promise;
      return { revision: data.revision + 1, jobIds: [], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } };
    },
  } as unknown as Client;
  const queue = new LiveCardCommitQueue({ client, signal: abort.signal, maxPendingBatches: 2, onStats: stats => progress.push(stats) });
  await queue.enqueue(capture(1));
  await firstImportStarted.promise;
  await queue.enqueue(capture(2));
  const waitingAdmission = assert.rejects(queue.enqueue(capture(3)), /stop synthetic run/);
  abort.abort(new Error("stop synthetic run"));
  releaseFirst.resolve();
  await waitingAdmission;
  await assert.rejects(queue.finish(), /stop synthetic run/);
  assert.equal(imports, 1, "cancelled queued batches never reach import");
  assert.equal(progress.at(-1)?.committedCards, 1);
  assert.equal(progress.at(-1)?.cancelledCards, 2, "both queued and capacity-waiting cards remain accounted for");
  assert.equal(progress.at(-1)?.cancelledBeforeSubmit, 2);
  assert.equal(progress.at(-1)?.pendingCards, 0);
});

test("cancellation during a sent import retains receipt ambiguity for that batch only", async () => {
  const abort = new AbortController();
  const submitted = deferred();
  const stats: LiveCommitStats[] = [];
  const client = {
    snapshot: async () => createAtlasDemo(),
    previewReviewedCards: async () => ({ expectedRevision: 1, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => {
      submitted.resolve();
      return new Promise((_, reject) => abort.signal.addEventListener("abort", () => reject(abort.signal.reason), { once: true }));
    },
  } as unknown as Client;
  const queue = new LiveCardCommitQueue({ client, signal: abort.signal, onStats: next => stats.push(next) });
  await queue.enqueue(capture(1));
  await submitted.promise;
  await queue.enqueue(capture(2));
  abort.abort(new Error("stop during import"));
  await assert.rejects(queue.finish(), /stop during import/);
  assert.equal(stats.at(-1)?.pendingCards, 0);
  assert.equal(stats.at(-1)?.cancelledCards, 2);
  assert.equal(stats.at(-1)?.cancelledBeforeSubmit, 1);
});

test("an in-flight publication does not block the writer or move CAS revision backwards", async () => {
  const snapshotStarted = deferred(), releaseSnapshot = deferred(), secondCommitted = deferred();
  const data = createAtlasDemo();
  let imports = 0, snapshotReads = 0, activeReads = 0, maxActiveReads = 0;
  const previews: number[] = [], published: number[] = [];
  const client = {
    snapshot: async () => {
      activeReads++;
      maxActiveReads = Math.max(maxActiveReads, activeReads);
      const revision = data.revision + imports;
      if (++snapshotReads === 2) { snapshotStarted.resolve(); await releaseSnapshot.promise; }
      activeReads--;
      return { ...data, revision };
    },
    previewReviewedCards: async (input: { expectedRevision: number }) => {
      previews.push(input.expectedRevision);
      return { expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" };
    },
    importReviewedCards: async () => {
      imports++;
      if (imports === 2) secondCommitted.resolve();
      return { revision: data.revision + imports, jobIds: [], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } };
    },
  } as unknown as Client;
  const queue = new LiveCardCommitQueue({ client, onSnapshot: snapshot => published.push(snapshot.revision) });
  await queue.enqueue(capture(1));
  await snapshotStarted.promise;
  await queue.enqueue(capture(2));
  try {
    await Promise.race([secondCommitted.promise, new Promise<void>(resolve => setImmediate(resolve))]);
    assert.equal(imports, 2, "a slow full snapshot must not serialize the next import");
  } finally { releaseSnapshot.resolve(); await queue.finish(); }
  assert.deepEqual(previews, [data.revision, data.revision + 1]);
  assert.equal(maxActiveReads, 1);
  assert.deepEqual(published, [data.revision + 1, data.revision + 2]);
});

test("long-running collection publishes a throttled snapshot before queue finish", async () => {
  const firstPublished = deferred(), laterPublished = deferred();
  const data = createAtlasDemo();
  let imports = 0, snapshotReads = 0, now = 1000;
  const publications: number[] = [];
  const client = {
    snapshot: async () => { snapshotReads++; return { ...data, revision: data.revision + imports }; },
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => ({ revision: data.revision + ++imports, jobIds: [], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } }),
  } as unknown as Client;
  const queue = new LiveCardCommitQueue({ client, now: () => now, onSnapshot: (_snapshot, stats) => {
    publications.push(stats.committedCards);
    if (stats.committedCards === 1) firstPublished.resolve();
    if (stats.committedCards === 3) laterPublished.resolve();
  } });
  await queue.enqueue(capture(1));
  await firstPublished.promise;
  now = 1200;
  await queue.enqueue(capture(2));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(snapshotReads, 2, "nearby commits share the throttle window");
  now = 3000;
  await queue.enqueue(capture(3));
  await laterPublished.promise;
  assert.deepEqual(publications, [1, 3], "map receives ongoing updates without waiting for completion");
  await queue.finish();
  assert.equal(snapshotReads, 3);
});

test("oversized or invalid evidence is an explicit failure rather than unbounded buffering", async () => {
  let imports = 0;
  const client = { importReviewedCards: async () => { imports++; } } as unknown as Client;
  const queue = new LiveCardCommitQueue({ client, maxPendingBytes: 1 });
  await queue.enqueue(capture(1));
  await queue.enqueue(capture(1));
  const result = await queue.finish();
  assert.equal(imports, 0);
  assert.equal(result.failures.length, 1);
  assert.equal(result.stats.failedCards, 1);
  assert.match(result.failures[0]!.error, /字节上限/);
});

test("a broken SSE tail preserves committed page cards and still reports incomplete harvesting", async () => {
  const originalFetch = globalThis.fetch;
  const data = createAtlasDemo();
  let imports = 0;
  const published: number[] = [];
  const client = {
    snapshot: async () => ({ ...data, revision: data.revision + imports }),
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => ({ revision: data.revision + ++imports, jobIds: [], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } }),
  } as unknown as Client;
  globalThis.fetch = async () => {
    const complete = await stream([card(1), card(2)]).text();
    return new Response(complete.slice(0, complete.indexOf('data: {"type":"provider-result"')), { headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    await assert.rejects(new OpportunityHarvestChainedClientPipeline({ client, keyword: "Rust", depth: "quick", onLiveProgress() {},
      onCardsCommitted: (_snapshot, stats) => published.push(stats.totalAdded),
    }).execute(), /没有最终回执/);
    assert.equal(imports, 2);
    assert.deepEqual(published, [1, 2], "failure terminal drains already accepted pages and publishes their final authoritative view");
  } finally { globalThis.fetch = originalFetch; }
});

for (const interruptedTerm of [1, 2]) {
  test(`a page validated before term ${interruptedTerm} disconnects stays in deduplicated counts and displayed coverage`, async () => {
    const originalFetch = globalThis.fetch;
    const data = createAtlasDemo();
    const imports: string[] = [];
    const pages: number[] = [];
    let reads = 0;
    let view: LiveHarvestView | null = null;
    const client = {
      snapshot: async () => ({ ...data, revision: data.revision + imports.length }),
      previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
      importReviewedCards: async ({ cards }: { cards: LiveBatchProviderResultClient["cards"] }) => {
        imports.push(...cards.map(item => item.url));
        return { revision: data.revision + imports.length, jobIds: [], counts: { newJobs: cards.length, updatedJobs: 0, unchangedJobs: 0 } };
      },
    } as unknown as Client;
    globalThis.fetch = async () => {
      const response = stream(++reads === 1 ? [card(1)] : [card(1), card(2)]);
      if (reads !== interruptedTerm) return response;
      const body = (await response.text()).split('data: {"type":"provider-result"')[0];
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    };
    try {
      const result = await new OpportunityHarvestChainedClientPipeline({
        client, keyword: "C#", depth: "quick", providers: ["liepin"],
        onLiveProgress(event, receipt, query) {
          view = applyLiveBatchStreamEvent(view, receipt, query, event);
          pages.push(view.providers[0]!.pagesVisited);
        },
        onLiveResults(receipt, query) {
          view = mergeLiveHarvestViews(view, buildLiveHarvestView(receipt, query));
          pages.push(view.providers[0]!.pagesVisited);
        },
      }).execute();
      assert.deepEqual(imports, [card(1).url, card(2).url]);
      assert.equal(result.totalAdded, 2);
      assert.equal(result.totalCardsFetched, 2);
      assert.deepEqual(result.importedPlatforms, ["猎聘(2岗)"]);
      assert.equal(result.failedQueryTerms, 1);
      assert.equal(result.platformCoverage[0]?.coverage.pagesVisited, 2);
      assert.equal(result.platformCoverage[0]?.coverage.pageLimit, 10);
      assert.equal(result.platformCoverage[0]?.coverage.stopReason, "error");
      assert.equal(result.platformCoverage[0]?.coverage.partial, true);
      assert.equal(pages.at(-1), 2);
      assert.deepEqual(pages, [...pages].sort((a, b) => a - b));
      assert.equal((view as LiveHarvestView | null)?.totalCards, 2);
    } finally { globalThis.fetch = originalFetch; }
  });
}

for (const failure of ["provider receipt", "run receipt"] as const) {
  test(`a later keyword stream failure preserves evidence when the ${failure} is missing`, async () => {
    const originalFetch = globalThis.fetch;
    const data = createAtlasDemo();
    let imports = 0;
    const keywords: string[] = [];
    const progress: ClientPipelineProgress[] = [];
    const client = {
      snapshot: async () => ({ ...data, revision: data.revision + imports }),
      previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
      importReviewedCards: async () => ({ revision: data.revision + ++imports, jobIds: [], counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0 } }),
    } as unknown as Client;
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      assert.equal(request.action, "live-batch-search-stream");
      keywords.push(request.input.keyword);
      if (keywords.length === 1) return stream([card()]);
      if (failure === "run receipt") {
        const completed = await stream([]).text();
        return new Response(completed.slice(0, completed.indexOf('data: {"type":"complete"')), {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response(`data: ${JSON.stringify({ type: "error", message: "Synthetic keyword stream failed" })}\n\n`,
        { headers: { "Content-Type": "text/event-stream" } });
    };
    try {
      const pipeline = new OpportunityHarvestChainedClientPipeline({ client, keyword: "C#", depth: "quick", providers: ["liepin"], onLiveProgress() {} });
      pipeline.onProgress(event => progress.push(event));
      const result = await pipeline.execute();
      assert.equal(keywords.length, 2);
      assert.equal(imports, 1);
      assert.equal(result.totalAdded, 1);
      const missingProvider = failure === "provider receipt";
      assert.equal(result.platformCoverage[0]?.coverage.partial, missingProvider);
      assert.equal(result.platformCoverage[0]?.coverage.pagesVisited, missingProvider ? 1 : 2, "only pages with evidence count");
      assert.equal(result.platformCoverage[0]?.coverage.stopReason, missingProvider ? "error" : "exhausted");
      assert.equal(result.failedQueryTerms, 1);
      assert.match(progress.findLast(event => event.stage === "platform-harvest")?.message ?? "", /部分覆盖/);
      assert.equal(progress.at(-1)?.stats?.failedQueryTerms, 1);
      assert.match(formatLivePlatformNotice(result), /1 个检索词未收到完整回执/);
    } finally { globalThis.fetch = originalFetch; }
  });
}

test("gate notices describe the runtime's available action and require an explicit desktop resume", () => {
  const summary = {
    importedPlatforms: [], importFailures: [], loginRequiredPlatforms: ["BOSS直聘"], verificationRequiredPlatforms: ["智联招聘"],
    totalCardsFetched: 0, totalAdded: 0, totalUpdated: 0, locationsConfirmed: 0, officeAddressesConfirmed: 0,
    companiesClassified: 0, platformCoverage: [],
  };
  const desktop = formatLivePlatformNotice(summary, true);
  assert.match(desktop, /BOSS直聘 需要登录/);
  assert.match(desktop, /智联招聘 需要完成原站安全验证/);
  assert.match(desktop, /招聘账号.*继续待处理采集/);
  const web = formatLivePlatformNotice(summary, false);
  assert.match(web, /招聘账号.*手动导入岗位原文/);
  assert.doesNotMatch(web, /继续待处理采集|Chrome/);
});

test("failed batches remain accounted for without replaying an ambiguous import", async () => {
  const data = createAtlasDemo();
  let attempts = 0;
  const client = {
    snapshot: async () => data,
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic" }),
    importReviewedCards: async () => { attempts++; throw new Error("synthetic connection lost after sending import"); },
  } as unknown as Client;
  const queue = new LiveCardCommitQueue({ client });
  await queue.enqueue(capture(1));
  await queue.enqueue(capture(1));
  const result = await queue.finish();
  assert.equal(attempts, 1, "transport ambiguity is not authority to replay with a new key");
  assert.equal(result.stats.failedCards, 1);
  assert.equal(result.stats.committedCards, 0);
  assert.equal(result.stats.pendingCards, 0);
  assert.equal(result.stats.cancelledCards, 0);
  assert.match(result.failures[0]!.error, /connection lost/);
});
