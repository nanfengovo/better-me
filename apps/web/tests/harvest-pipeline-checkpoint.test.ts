import assert from "node:assert/strict";
import test from "node:test";
import { createAtlasDemo } from "../src/components/atlas/demo";
import { HARVEST_PROVIDERS, type HarvestCapturedBatch, type HarvestCheckpoint, type HarvestCheckpointSnapshot, type HarvestImportReceipt, type HarvestProvider } from "../src/components/atlas/harvest-checkpoint";
import { OpportunityHarvestChainedClientPipeline, type ClientPipelineProgress } from "../src/components/atlas/harvest-pipeline";
import { buildLiveHarvestView, type LiveHarvestView } from "../src/components/atlas/live-harvest-view";
import type { createAtlasSourceClient } from "../src/components/atlas/service-client";
import type { LiveBatchProviderResultClient } from "../src/lib/platform-search-client";
import { createHarvestJournalAdapter, type JournalStorage, type JournalTable } from "../src/components/atlas/harvest-journal-store";

const capturedAt = "2026-10-28T00:00:00.000Z";
type Client = ReturnType<typeof createAtlasSourceClient>;
const platforms = { liepin: "猎聘", "51job": "51JOB", boss: "BOSS直聘", linkedin: "LinkedIn", indeed: "Indeed", seek: "Seek", gradconnection: "GradConnection", zhaopin: "智联招聘" } as const;
const pageUrls = { liepin: "https://www.liepin.com/zhaopin/?key=Rust", "51job": "https://we.51job.com/pc/search", boss: "https://www.zhipin.com/web/geek/job", linkedin: "https://www.linkedin.com/jobs/search/", indeed: "https://www.indeed.com/jobs", seek: "https://www.seek.com.au/jobs", gradconnection: "https://au.gradconnection.com/graduate-jobs/", zhaopin: "https://www.zhaopin.com/jobs/?kw=Rust&jl=489" } as const;

function result(provider: HarvestProvider = "liepin", withCard = false): LiveBatchProviderResultClient {
  const pageUrl = pageUrls[provider];
  const url = "https://www.liepin.com/job/100001.shtml";
  return { provider, platform: platforms[provider], pageUrl, status: withCard ? "ready" : "empty", rawCardCount: withCard ? 1 : 0,
    cards: withCard ? [{ platform: "猎聘", url, title: "Rust engineer", company: "Synthetic Company", cardText: "Rust engineer Synthetic Company", evidence: {
      pageUrl, cardSelector: ".card", fields: [{ field: "url", selector: "a", text: url }, { field: "title", selector: ".title", text: "Rust engineer" }, { field: "company", selector: ".company", text: "Synthetic Company" }],
    } }] : [], warnings: withCard ? ["Synthetic page budget is partial"] : [],
    coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: withCard ? "page_limit" : "exhausted", partial: withCard } };
}

function memoryCheckpoint(queryTerms = ["Rust"]) {
  const state: HarvestCheckpointSnapshot = { run: { schemaVersion: 1, id: "synthetic-run", scope: "synthetic-scope", state: "running", queryTerms, providers: [...HARVEST_PROVIDERS],
    input: { keyword: "Rust", depth: "quick", view: { mode: "global", country: "", region: "", regionText: "" } }, createdAt: capturedAt, updatedAt: capturedAt }, batches: [], providers: [] };
  const events: string[] = [];
  const checkpoint: HarvestCheckpoint = {
    id: state.run.id, read: async () => { events.push("read"); return structuredClone(state); },
    resume: async () => { state.run.state = "running"; },
    initialize: async (terms, providers) => { events.push("initialize"); assert.deepEqual(terms, state.run.queryTerms); assert.deepEqual(providers, state.run.providers); },
    capture: async value => { events.push("capture"); state.batches.push(structuredClone(value)); },
    prepare: async (id, value) => { events.push("prepare"); state.batches.find(batch => batch.id === id)!.command = structuredClone(value); },
    confirm: async (id, value) => { events.push("confirm"); state.batches.find(batch => batch.id === id)!.receipt = structuredClone(value); },
    recordProvider: async value => { events.push(`provider:${value.term}:${value.result.provider}`); const previous = state.providers.findIndex(item => item.term === value.term && item.result.provider === value.result.provider); if (previous < 0) state.providers.push(structuredClone(value)); else state.providers[previous] = structuredClone(value); },
    settle: async value => { events.push(`settle:${value}`); state.run.state = value; },
  };
  return { state, events, checkpoint };
}

function client() {
  let imports = 0;
  const service = {
    snapshot: async () => ({ ...createAtlasDemo(), revision: 2 + imports }),
    previewReviewedCards: async (input: { expectedRevision: number }) => ({ expectedRevision: input.expectedRevision, previewFingerprint: "synthetic-preview" }),
    importReviewedCards: async (): Promise<HarvestImportReceipt> => ({ ok: true, revision: 2 + ++imports, jobIds: [], snapshotIds: [], counts: {
      newJobs: 1, updatedJobs: 0, unchangedJobs: 0, newListings: 1, newObservations: 1, newSnapshots: 1,
    } }),
  } as unknown as Client;
  return { service, imports: () => imports };
}

function response(results: LiveBatchProviderResultClient[], streaming: boolean): Response {
  if (!streaming) return Response.json({ capturedAt, results });
  return new Response([
    ...results.map(result => ({ type: "provider-queued", provider: result.provider, platform: result.platform, pageLimit: 5, scrollLimit: 0, cardLimit: 500 })),
    ...results.map(result => ({ type: "provider-result", result })),
    { type: "complete", capturedAt, providers: results.map(result => result.provider) },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
}

test("continuation restores a richer durable observation even when the provider receipt contains its older card", async () => {
  const stored = memoryCheckpoint();
  stored.state.providers = HARVEST_PROVIDERS.map(provider => ({ term: "Rust", capturedAt, result: result(provider, provider === "liepin") }));
  const first = stored.state.providers.find(value => value.result.provider === "liepin")!.result.cards[0]!;
  const locationText = "上海市浦东新区";
  const stronger = { ...first, locationText, cardText: first.cardText + " " + locationText, evidence: {
    ...first.evidence, fields: [...first.evidence.fields, { field: "locationText" as const, selector: ".address", text: locationText }],
  } };
  await stored.checkpoint.capture({ id: "durable-location", provider: "liepin", platform: "猎聘", capturedAt, pageUrl: first.evidence.pageUrl, cards: [stronger] });
  const service = client();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Completed provider terms must not reread the site."); };
  try {
    let restoredLocations: (string | undefined)[] = [];
    await new OpportunityHarvestChainedClientPipeline({
      client: service.service, checkpoint: stored.checkpoint, keyword: "Rust", onLiveResults(receipt) {
        restoredLocations = receipt.results.find(value => value.provider === "liepin")?.cards.map(card => card.locationText) ?? [];
      },
    }).execute();
    assert.deepEqual(restoredLocations, [locationText]);
    assert.equal(service.imports(), 1, "the hydrated observation is not duplicated when recovery reaches final commit");
  } finally { globalThis.fetch = originalFetch; }
});

test("new JavaScript and company searches submit only the approved scope and never start Java searches", async () => {
  const originalFetch = globalThis.fetch;
  const queries: Array<{ keyword: string; districtCode?: string }> = [];
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    queries.push(request.input);
    return response(request.input.providers.map((provider: HarvestProvider) => result(provider)), request.action.endsWith("stream"));
  };
  try {
    for (const companyName of [undefined, "JavaScript"]) {
      queries.length = 0;
      await new OpportunityHarvestChainedClientPipeline({
        client: client().service, keyword: "JavaScript", companyName, region: "上海",
        chinaSelection: { provinceCode: "31", cityCode: "3101", districtCode: "310115" },
        enrichAfterCommit: false,
      }).execute();
      assert.deepEqual(queries.map(query => query.keyword), companyName ? ["JavaScript"] : ["JavaScript", "JS"]);
      assert.ok(queries.every(query => query.districtCode === "310115"));
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("when every platform is gated, skipped terms never count as searched or trigger an index download", async () => {
  const stored = memoryCheckpoint(["Rust", "Rust developer", "Rust engineer"]);
  const originalFetch = globalThis.fetch;
  let reads = 0, downloads = 0;
  let warnings: string[] = [];
  const progress: ClientPipelineProgress[] = [];
  const service = client().service;
  service.snapshot = async () => { downloads++; return createAtlasDemo(); };
  globalThis.fetch = async () => {
    reads++;
    return response(HARVEST_PROVIDERS.map(provider => {
      const value = result(provider);
      return { ...value, status: "verification_required", coverage: {
        ...value.coverage, pagesVisited: 0, stopReason: "gate", partial: true, failureKind: "verification",
      } };
    }), true);
  };
  try {
    const summary = await new OpportunityHarvestChainedClientPipeline({
      client: service, checkpoint: stored.checkpoint, keyword: "Rust", onLiveProgress() {},
      onLiveResults(value) { warnings = value.results.flatMap(entry => entry.warnings); },
    }).onProgress(event => progress.push(event)).execute();
    assert.equal(reads, 1);
    assert.equal(summary.totalCardsFetched, 0);
    assert.equal(stored.state.batches.length, 0);
    assert.equal(stored.state.run.state, "needs-attention");
    const platform = progress.filter(item => item.stage === "platform-harvest").at(-1)!;
    assert.equal(platform.stats?.completedQueryTerms, 1);
    assert.equal(platform.stats?.skippedQueryTerms, 2);
    assert.doesNotMatch(warnings.join(" "), /3 个技术词|Rust developer|Rust engineer/);
    assert.equal(downloads, 0);
    assert.doesNotMatch(progress.at(-1)!.message, /后台补全/);
  } finally { globalThis.fetch = originalFetch; }
});

test("a fully read, explicitly empty page budget remains partial but is not replayed on recovery", async () => {
  const stored = memoryCheckpoint();
  stored.state.providers = HARVEST_PROVIDERS.map(provider => ({ term: "Rust", capturedAt, result: result(provider) }));
  const linkedin = stored.state.providers.find(entry => entry.result.provider === "linkedin")!;
  linkedin.result.coverage = { ...linkedin.result.coverage, pagesVisited: 5, pageLimit: 5, stopReason: "page_limit", partial: true };
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; return response([linkedin.result], true); };
  try {
    const summary = await new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint, keyword: "Rust" }).execute();
    assert.equal(requests, 0);
    assert.equal(summary.platformCoverage.find(entry => entry.provider === "linkedin")?.coverage.partial, true);
    assert.equal(stored.state.run.state, "completed");
  } finally { globalThis.fetch = originalFetch; }
});

test("a receipt-confirmed company conflict stays visible without offering an endless replay", async () => {
  const stored = memoryCheckpoint();
  stored.state.providers = HARVEST_PROVIDERS.map(provider => ({ term: "Rust", capturedAt, result: result(provider, provider === "liepin") }));
  const item = stored.state.providers[0]!.result.cards[0]!;
  const service = client().service;
  service.importReviewedCards = async () => ({
    ok: true, revision: 2, jobIds: [], snapshotIds: [],
    counts: { newJobs: 0, updatedJobs: 0, unchangedJobs: 0, newListings: 0, newObservations: 0, newSnapshots: 0 },
    conflicts: [{ reason: "company-ownership-conflict", sourceId: "source", sourceRecordId: "100001", jobId: "job", listingId: "listing",
      url: item.url, title: item.title, company: item.company, existingCompanyId: "existing", existingCompanyNames: ["Other company"],
      pageUrl: item.evidence.pageUrl, capturedAt }],
  });
  const summary = await new OpportunityHarvestChainedClientPipeline({ client: service, checkpoint: stored.checkpoint, keyword: "Rust" }).execute();
  assert.equal(summary.importFailures[0]?.conflict?.company, item.company);
  assert.equal(stored.state.batches[0]?.receipt?.conflicts?.length, 1);
  assert.equal(stored.state.run.state, "completed");
});

for (const failure of ["login", "verification", "platform_limit"] as const) {
  test(`a ${failure} gate suspends only that provider for later terms and explicit continuation retries once`, async () => {
    const stored = memoryCheckpoint(["Java", "Spring Boot", "后端架构"]);
    const originalFetch = globalThis.fetch;
    const requests: Array<{ keyword: string; providers: HarvestProvider[] }> = [];
    let blocked = true;
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      requests.push(request.input);
      return response(request.input.providers.map((provider: HarvestProvider) => {
        const value = result(provider);
        return provider === "liepin" && blocked ? { ...value,
          status: failure === "login" ? "login_required" : failure === "verification" ? "verification_required" : "error",
          coverage: { ...value.coverage, stopReason: "gate", partial: true, failureKind: failure },
        } : value;
      }), request.action.endsWith("stream"));
    };
    try {
      const run = () => new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint,
        keyword: "Java", enrichAfterCommit: false }).execute();
      const summary = await run();
      assert.equal(requests.filter(request => request.providers.includes("liepin")).length, 1,
        "one gate must not generate another browser visit for each expanded term");
      assert.equal(requests.filter(request => request.providers.includes("boss")).length, 3, "healthy providers keep running");
      assert.equal(stored.state.run.state, "needs-attention");
      assert.equal(stored.state.providers.filter(value => value.result.provider === "liepin").length, 1,
        "skipped terms must not receive fabricated provider receipts");
      assert.equal(summary.platformCoverage.find(value => value.provider === "liepin")?.coverage.partial, true);
      blocked = false;
      requests.length = 0;
      await stored.checkpoint.resume();
      await run();
      assert.equal(requests.length, 3, "an explicit continuation reads the unfinished term/provider pairs");
      assert.ok(requests.every(request => request.providers.length === 1 && request.providers[0] === "liepin"),
        "continuation must not recollect healthy completed providers");
      assert.equal(stored.state.run.state, "completed");
    } finally { globalThis.fetch = originalFetch; }
  });
}

test("expanded queries share one acknowledged browser capability and release it once, even after cancellation", async () => {
  for (const cancelled of [false, true]) {
    const stored = memoryCheckpoint(["Java", "Spring Boot", "后端架构"]);
    const originalFetch = globalThis.fetch;
    const controller = new AbortController();
    const requests: Array<Record<string, unknown>> = [];
    const ids: string[] = [];
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body)); requests.push(request);
      if (request.action === "release-live-search-tabs") {
        assert.equal(init?.signal?.aborted, false, "cleanup must not inherit cancellation");
        assert.equal(request.collectionSessionId, ids[0]);
        return Response.json({ closed: true });
      }
      ids.push(request.input.collectionSessionId);
      return Response.json({ capturedAt, collectionSessionId: request.input.collectionSessionId,
        results: request.input.providers.map((provider: HarvestProvider) => result(provider)) });
    };
    try {
      const pipeline = new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint,
        keyword: "Java", enrichAfterCommit: false, signal: controller.signal,
        onLiveResults: () => { if (cancelled && ids.length) controller.abort(); } });
      if (cancelled) await assert.rejects(pipeline.execute()); else await pipeline.execute();
      assert.equal(new Set(ids).size, 1);
      assert.equal(ids.length, cancelled ? 1 : 3);
      assert.equal(requests.filter(value => value.action === "release-live-search-tabs").length, 1);
      assert.equal(JSON.stringify(stored.state).includes(ids[0]!), false, "ephemeral browser ownership is not saved in the journal");
    } finally { globalThis.fetch = originalFetch; }
  }
});

test("recovery uses frozen terms and skips already-read providers without erasing partial warnings", async () => {
  const stored = memoryCheckpoint(["Frozen Rust"]);
  stored.state.providers.push({ term: "Frozen Rust", capturedAt, result: result("liepin", true) });
  const originalFetch = globalThis.fetch;
  const requests: Array<{ keyword: string; providers: HarvestProvider[] }> = [];
  let restoredWarnings: string[] = [];
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body)); requests.push(request.input);
    return response(request.input.providers.map((provider: HarvestProvider) => result(provider)), request.action.endsWith("stream"));
  };
  try {
    const summary = await new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint, keyword: "C#", enrichAfterCommit: false,
      onLiveResults: receipt => { restoredWarnings = receipt.results.find(value => value.provider === "liepin")?.warnings ?? []; } }).execute();
    assert.deepEqual(requests.map(request => request.keyword), ["Frozen Rust"]);
    assert.deepEqual(requests[0]!.providers, ["51job", "boss", "linkedin"]);
    assert.equal(summary.platformCoverage.find(item => item.provider === "liepin")!.coverage.partial, true);
    assert.ok(restoredWarnings.includes("Synthetic page budget is partial"));
    assert.equal(stored.state.run.state, "completed");
  } finally { globalThis.fetch = originalFetch; }
});

test("visual sharing is explicitly forwarded for one invocation and is not saved or restored", async () => {
  const stored = memoryCheckpoint(["Java", "Spring"]);
  const originalFetch = globalThis.fetch;
  const requests: Array<{ visualFallback?: boolean }> = [];
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body)); requests.push(request.input);
    return response(request.input.providers.map((provider: HarvestProvider) => ({ ...result(provider),
      status: "unknown_layout", coverage: { ...result(provider).coverage, stopReason: "no_progress", partial: true } })), false);
  };
  try {
    await new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint, keyword: "Java", enrichAfterCommit: false, visualFallback: true }).execute();
    assert.ok(requests.length > 1); assert.ok(requests.every(input => input.visualFallback === true));
    assert.ok(!("visualFallback" in stored.state.run.input));
    requests.length = 0;
    await new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint, keyword: "Java", enrichAfterCommit: false }).execute();
    assert.ok(requests.length > 0); assert.ok(requests.every(input => input.visualFallback === false));
  } finally { globalThis.fetch = originalFetch; }
});

test("continuation settles the original receipt lookup before opening any remaining platform", async () => {
  const stored = memoryCheckpoint();
  const recovered = result("liepin", true);
  stored.state.batches.push({ id: "original-ambiguous-write", provider: "liepin", platform: "猎聘", pageUrl: recovered.pageUrl, capturedAt, cards: recovered.cards,
    command: { input: { provider: "liepin", pageUrl: recovered.pageUrl, capturedAt, cards: recovered.cards,
      expectedRevision: 1, previewFingerprint: "synthetic-original-preview", reviewed: true }, idempotencyKey: "synthetic-original-key" } });
  const service = client();
  let checked = false, searchedBeforeLookup = false, searches = 0;
  service.service.lookupReviewedCardsReceipt = async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
    checked = true;
    return { receipt: { ok: true, revision: 2, jobIds: [], snapshotIds: [], counts: {
      newJobs: 1, updatedJobs: 0, unchangedJobs: 0, newListings: 1, newObservations: 1, newSnapshots: 1,
    } } };
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    searches++; searchedBeforeLookup ||= !checked;
    const request = JSON.parse(String(init?.body));
    return response(request.input.providers.map((provider: HarvestProvider) => result(provider)), false);
  };
  try {
    await new OpportunityHarvestChainedClientPipeline({ client: service.service, checkpoint: stored.checkpoint, keyword: "Rust", enrichAfterCommit: false }).execute();
    assert.equal(searchedBeforeLookup, false, "the one-click recovery checks its original commit before opening new pages");
    assert.equal(searches, 1);
    assert.equal(service.imports(), 0);
    assert.ok(stored.state.batches[0]!.receipt);
  } finally { globalThis.fetch = originalFetch; }
});

test("interrupted terms restore captured cards immediately and only skip their durable provider endpoints", async () => {
  const stored = memoryCheckpoint(["Rust", "Systems"]);
  const recovered = result("liepin", true);
  stored.state.providers.push({ term: "Rust", capturedAt, result: recovered });
  const captured: HarvestCapturedBatch = { id: "old-capture", provider: "liepin", platform: "猎聘", pageUrl: recovered.pageUrl, capturedAt, cards: recovered.cards };
  stored.state.batches.push(captured);
  let shownCards = 0;
  const requests: Array<{ keyword: string; providers: HarvestProvider[] }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    assert.equal(shownCards, 1, "local captured evidence must be visible before a resumed browser request");
    const request = JSON.parse(String(init?.body)); requests.push(request.input);
    return response(request.input.providers.map((provider: HarvestProvider) => result(provider)), request.action.endsWith("stream"));
  };
  const service = client();
  try {
    await new OpportunityHarvestChainedClientPipeline({ client: service.service, checkpoint: stored.checkpoint, keyword: "Rust", enrichAfterCommit: false,
      onLiveResults: receipt => { shownCards = receipt.results.reduce((sum, value) => sum + value.cards.length, 0); } }).execute();
    assert.deepEqual(requests.map(request => [request.keyword, request.providers.includes("liepin")]), [["Rust", false], ["Systems", true]]);
    assert.equal(service.imports(), 1);
    assert.equal(stored.state.batches.length, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("recovery does not add tracking variants already represented by a durable provider result", async () => {
  const stored = memoryCheckpoint();
  const recovered = result("liepin", true);
  stored.state.providers.push({ term: "Rust", capturedAt, result: recovered });
  stored.state.batches.push({ id: "tracked-capture", provider: "liepin", platform: "猎聘", pageUrl: recovered.pageUrl, capturedAt,
    cards: recovered.cards.map(card => ({ ...card, url: `${card.url}?trackingId=other` })) });
  const sizes: number[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    return response(request.input.providers.map((provider: HarvestProvider) => result(provider)), true);
  };
  try {
    await new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint,
      keyword: "Rust", enrichAfterCommit: false,
      onLiveResults: receipt => { sizes.push(receipt.results.reduce((sum, value) => sum + value.cards.length, 0)); },
    }).execute();
    assert.ok(sizes.length > 0);
    assert.ok(sizes.every(size => size === 1), "checkpoint recovery uses the same unique platform identity as live capture");
  } finally { globalThis.fetch = originalFetch; }
});

test("provider completion is durable only after its cards, in SSE and JSON fallback", async () => {
  for (const streaming of [true, false]) {
    const stored = memoryCheckpoint();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      return response(request.input.providers.map((provider: HarvestProvider) => result(provider, provider === "liepin")), request.action.endsWith("stream"));
    };
    try {
      await new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint, keyword: "Rust", enrichAfterCommit: false,
        ...(streaming ? { onLiveProgress() {} } : {}) }).execute();
      assert.ok(stored.events.indexOf("capture") >= 0);
      assert.ok(stored.events.indexOf("capture") < stored.events.indexOf("provider:Rust:liepin"));
      assert.equal(stored.state.batches.length, 1);
      assert.equal(stored.state.run.state, "completed");
    } finally { globalThis.fetch = originalFetch; }
  }
});

test("checkpoint capture failure aborts collection before imports and marks needs-attention", async () => {
  const stored = memoryCheckpoint();
  stored.checkpoint.capture = async () => { throw new Error("synthetic disk full"); };
  const service = client();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    return response([result("liepin", true)], request.action.endsWith("stream"));
  };
  try {
    await assert.rejects(new OpportunityHarvestChainedClientPipeline({ client: service.service, checkpoint: stored.checkpoint, keyword: "Rust", enrichAfterCommit: false }).execute(), /检查点.*synthetic disk full/);
    assert.equal(service.imports(), 0);
    assert.equal(stored.state.providers.length, 0);
    assert.equal(stored.state.run.state, "needs-attention");
  } finally { globalThis.fetch = originalFetch; }
});

test("aborting a run preserves its durable checkpoint without settling it completed or cancelled", async () => {
  const stored = memoryCheckpoint();
  const controller = new AbortController();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { controller.abort(new Error("synthetic refresh")); throw controller.signal.reason; };
  try {
    await assert.rejects(new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint, keyword: "Rust", signal: controller.signal, enrichAfterCommit: false }).execute(), /synthetic refresh/);
    assert.equal(stored.events.some(event => event.startsWith("settle:")), false);
    assert.equal(stored.state.run.state, "running");
  } finally { globalThis.fetch = originalFetch; }
});

test("all durable exhausted-empty providers finish recovery without opening another search", async () => {
  const stored = memoryCheckpoint();
  stored.state.providers = HARVEST_PROVIDERS.map(provider => ({ term: "Rust", capturedAt, result: result(provider) }));
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error("must not search again"); };
  try {
    const summary = await new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint, keyword: "Rust", enrichAfterCommit: false }).execute();
    assert.equal(requests, 0);
    assert.equal(summary.totalCardsFetched, 0);
    assert.equal(stored.state.run.state, "completed");
  } finally { globalThis.fetch = originalFetch; }
});

test("captured pages without a provider-result are restored visibly but never treated as terminal", async () => {
  const stored = memoryCheckpoint();
  const recovered = result("liepin", true);
  stored.state.batches = [{ id: "page-without-terminal", provider: "liepin", platform: "猎聘", capturedAt, pageUrl: recovered.pageUrl, cards: recovered.cards }];
  let firstReceipt: LiveBatchProviderResultClient | undefined;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    assert.equal(firstReceipt?.cards.length, 1);
    assert.equal(firstReceipt?.coverage.partial, true);
    assert.match(firstReceipt!.warnings.join(" "), /不恢复虚拟列表滚动位置/);
    const request = JSON.parse(String(init?.body));
    assert.deepEqual(request.input.providers, HARVEST_PROVIDERS);
    return response(request.input.providers.map((provider: HarvestProvider) => result(provider)), request.action.endsWith("stream"));
  };
  const service = client();
  try {
    const summary = await new OpportunityHarvestChainedClientPipeline({ client: service.service, checkpoint: stored.checkpoint, keyword: "Rust", enrichAfterCommit: false,
      onLiveResults: receipt => { firstReceipt ??= receipt.results.find(value => value.provider === "liepin"); } }).execute();
    assert.equal(summary.totalCardsFetched, 1);
    assert.equal(service.imports(), 1);
  } finally { globalThis.fetch = originalFetch; }
});

for (const previousTimeout of [false, true]) {
  test(`a resumed keyword losing its receipt replaces stale coverage but keeps durable cards (timeout=${previousTimeout})`, async () => {
    const stored = memoryCheckpoint();
    const old = result("liepin", true);
    stored.state.run.providers = ["liepin"];
    stored.state.batches = [{ id: "recovered-card", provider: "liepin", platform: "猎聘", capturedAt, pageUrl: old.pageUrl, cards: old.cards }];
    if (previousTimeout) stored.state.providers.push({ term: "Rust", capturedAt, result: {
      ...old, coverage: { ...old.coverage, failureKind: "timeout", stopReason: "no_progress" },
    } });
    const originalFetch = globalThis.fetch;
    const progress = { type: "provider-progress", provider: "liepin", platform: "猎聘", pagesVisited: 2, pageLimit: 5,
      scrollSteps: 0, scrollLimit: 0, cardsCaptured: 0, cardLimit: 500 };
    globalThis.fetch = async () => new Response(`data: ${JSON.stringify(progress)}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    const views: LiveHarvestView[] = [];
    const service = client();
    try {
      const run = new OpportunityHarvestChainedClientPipeline({
        client: service.service, checkpoint: stored.checkpoint, providers: ["liepin"], keyword: "Rust",
        onLiveProgress() {}, onLiveResults(receipt, query) { views.push(buildLiveHarvestView(receipt, query)); },
      }).execute();
      await run.catch(error => assert.match(error.message, /检索全部失败/));
      const latest = views.at(-1)!;
      assert.equal(latest.totalCards, 1);
      assert.equal(latest.providers.length, 1);
      const source = latest.providers[0]!;
      assert.equal(source.coverage.pagesVisited, 2);
      assert.equal(source.coverage.pageLimit, 5);
      assert.equal(source.coverage.failureKind, undefined);
      assert.equal(source.coverage.stopReason, "error");
      assert.equal(source.missingReceipt, true);
      assert.equal(stored.state.providers.length, Number(previousTimeout), "no invented terminal receipt");
      assert.equal(service.imports(), 1);
    } finally { globalThis.fetch = originalFetch; }
  });
}

test("an unreadable checkpoint fails closed without querying platforms or the index", async () => {
  const stored = memoryCheckpoint();
  stored.checkpoint.read = async () => { throw new Error("synthetic corrupt journal"); };
  const service = client();
  let snapshots = 0, requests = 0;
  service.service.snapshot = async () => { snapshots++; return createAtlasDemo(); };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { requests++; throw new Error("must not search"); };
  try {
    await assert.rejects(new OpportunityHarvestChainedClientPipeline({ client: service.service, checkpoint: stored.checkpoint, keyword: "Rust", enrichAfterCommit: false }).execute(), /检查点.*synthetic corrupt journal/);
    assert.equal(snapshots, 0);
    assert.equal(requests, 0);
    assert.equal(stored.state.run.state, "needs-attention");
  } finally { globalThis.fetch = originalFetch; }
});

test("error, gate and no-progress receipts stay resumable instead of claiming completed coverage", async () => {
  for (const stopReason of ["error", "gate", "no_progress"] as const) {
    const stored = memoryCheckpoint();
    const incomplete = { ...result("liepin", true), coverage: { ...result("liepin", true).coverage, stopReason, partial: true } };
    stored.state.providers.push({ term: "Rust", capturedAt, result: incomplete });
    const originalFetch = globalThis.fetch;
    let queried = false;
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body)); queried = request.input.providers.includes("liepin");
      return response([incomplete, ...HARVEST_PROVIDERS.filter(provider => provider !== "liepin").map(provider => result(provider))], request.action.endsWith("stream"));
    };
    try {
      await new OpportunityHarvestChainedClientPipeline({ client: client().service, checkpoint: stored.checkpoint, keyword: "Rust", enrichAfterCommit: false }).execute();
      assert.equal(queried, true);
      assert.equal(stored.state.run.state, "needs-attention");
    } finally { globalThis.fetch = originalFetch; }
  }
});

test("the real journal completes SSE recovery when provider and complete timestamps differ", async () => {
  const quota = { id: "total-bytes", bytes: 0 };
  let tables: Record<JournalTable, Map<string, { id: string }>> = {
    runs: new Map(), batches: new Map(), providers: new Map(), metadata: new Map([[quota.id, quota]]),
  };
  let tail = Promise.resolve();
  const storage: JournalStorage = { close() {}, transaction(mode, work) {
    const task = tail.then(async () => {
      const copy = structuredClone(tables);
      const value = await work({
        async get(table, id) { return structuredClone(copy[table].get(id)); },
        async list(table, filter) { return structuredClone([...copy[table].values()].filter(row => !filter || Reflect.get(row, filter.index) === filter.value)); },
        async put(table, row) { copy[table].set(row.id, structuredClone(row)); },
        async delete(table, id) { copy[table].delete(id); },
      });
      if (mode === "readwrite") tables = copy;
      return value;
    });
    tail = task.then(() => {}, () => {});
    return task;
  } };
  const journal = createHarvestJournalAdapter(storage, "a".repeat(64));
  const checkpoint = await journal.create({ keyword: "Rust", depth: "quick", view: { mode: "global", country: "", region: "", regionText: "" } });
  await checkpoint.initialize(["Rust"], HARVEST_PROVIDERS);
  await checkpoint.recordProvider({ term: "Rust", capturedAt, result: { ...result("liepin", true), coverage: { ...result("liepin", true).coverage, stopReason: "no_progress" } } });
  const service = client();
  service.service.previewReviewedCards = async input => ({ expectedRevision: input.expectedRevision, previewFingerprint: "b".repeat(64) }) as Awaited<ReturnType<Client["previewReviewedCards"]>>;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    assert.deepEqual(request.input.providers, HARVEST_PROVIDERS, "the old nonterminal provider must be retried");
    return response(request.input.providers.map((provider: HarvestProvider) => result(provider, provider === "liepin")), true);
  };
  try {
    await new OpportunityHarvestChainedClientPipeline({ client: service.service, checkpoint, keyword: "Rust", enrichAfterCommit: false, onLiveProgress() {} }).execute();
    const persisted = await checkpoint.read();
    assert.equal(persisted.run.state, "completed");
    assert.equal(persisted.providers.length, 4);
    assert.equal(persisted.providers.find(value => value.result.provider === "liepin")!.result.coverage.stopReason, "page_limit");
    assert.notEqual(persisted.providers[0]!.capturedAt, capturedAt, "keep the first durable provider timestamp, not the later complete receipt's timestamp");
    assert.equal(persisted.batches[0]!.receipt?.counts.newJobs, 1);
    assert.equal(service.imports(), 1);
  } finally { globalThis.fetch = originalFetch; journal.close(); }
});

test("a checkpoint write failure aborts a quiet collection stream without mislabeling it as user cancellation", async () => {
  const stored = memoryCheckpoint();
  stored.checkpoint.prepare = async () => { throw new Error("synthetic durable storage failure"); };
  const caller = new AbortController();
  const service = client();
  const originalFetch = globalThis.fetch;
  let networkAborted = false;
  globalThis.fetch = async (_url, init) => new Response(new ReadableStream<Uint8Array>({ start(controller) {
    const abort = () => { networkAborted = true; controller.error(init!.signal!.reason); };
    init!.signal!.addEventListener("abort", abort, { once: true });
    const cards = result("liepin", true).cards;
    const events = [{ type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 },
      { type: "provider-progress", provider: "liepin", platform: "猎聘", pagesVisited: 1, scrollSteps: 0, cardsCaptured: 1, pageLimit: 5, scrollLimit: 0, cardLimit: 500, cards }];
    controller.enqueue(new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("")));
    // No more platform events: only abort can unblock this synthetic stream.
  } }));
  let outcome = "pending";
  const running = new OpportunityHarvestChainedClientPipeline({ client: service.service, checkpoint: stored.checkpoint, keyword: "Rust", signal: caller.signal, enrichAfterCommit: false, onLiveProgress() {} }).execute()
    .then(() => { outcome = "completed"; }, error => { outcome = error.message; });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.match(outcome, /检查点.*synthetic durable storage failure/);
    assert.equal(networkAborted, true);
    assert.equal(caller.signal.aborted, false);
    assert.equal(stored.state.run.state, "needs-attention");
    assert.equal(service.imports(), 0);
  } finally { caller.abort(new Error("synthetic test cleanup")); await running; globalThis.fetch = originalFetch; }
});


test("recruitment account collection uses only selected providers and honors the frozen set on restart", async () => {
  const originalFetch = globalThis.fetch;
  const requests: HarvestProvider[][] = [];
  globalThis.fetch = async (_url, init) => {
    const { action, input } = JSON.parse(String(init?.body));
    requests.push(input.providers);
    return response(input.providers.map((provider: HarvestProvider) => result(provider)), action.endsWith("stream"));
  };
  try {
    const options = { client: client().service, keyword: "Rust", companyName: "Synthetic", enrichAfterCommit: false };
    await new OpportunityHarvestChainedClientPipeline({ ...options, providers: ["zhaopin", "boss"] }).execute();
    assert.deepEqual(requests, [["zhaopin", "boss"]]);

    requests.length = 0;
    const stored = memoryCheckpoint();
    stored.state.run.input.providers = ["zhaopin", "boss"];
    stored.state.run.providers = ["zhaopin", "boss"];
    stored.state.providers = [{ term: "Rust", capturedAt, result: result("boss") }];
    await new OpportunityHarvestChainedClientPipeline({ ...options, checkpoint: stored.checkpoint, providers: ["liepin"] }).execute();
    assert.deepEqual(requests, [["zhaopin"]]);
    assert.equal(stored.state.run.state, "completed");
  } finally { globalThis.fetch = originalFetch; }
});
