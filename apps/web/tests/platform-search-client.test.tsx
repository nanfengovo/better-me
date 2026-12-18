import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import { buildPlatformSearchRequest } from "@better-me/source-adapters/browser-contracts";
import { readPlatformCollectionCapabilities, readPlatformSearch, runLivePlatformBatchSearch, startPlatformSearch, releaseLivePlatformSearchTabs } from "../src/lib/platform-search-client.ts";
import { createJdStartRequestId } from "../src/lib/jd-start-request.ts";

const input = { provider: "liepin", keyword: "C#", regionId: "cn-shanghai" } as const;
const plan = buildPlatformSearchRequest(input);
const session = { sessionId: "synthetic-search-session-1234", platform: plan.platform, url: plan.url, expiresAt: "2026-10-18T18:00:00Z" };
const card = { platform: "猎聘", title: "Synthetic engineer", url: "https://www.liepin.com/job/1999999999.shtml", company: "Synthetic employer", cardText: "Synthetic list excerpt", evidence: { pageUrl: plan.url, cardSelector: ".job-card-pc-container", fields: [] } };
const receipt = () => ({ status: "ready", platform: "猎聘", url: plan.url, cards: [card], partial: true, warnings: ["Single page only"], capturedAt: "2026-10-18T17:00:00Z" });
afterEach(() => mock.restoreAll());

test("background collection capabilities are acknowledged exactly and cleanup has an independent signal", async () => {
  const id = "245083a7-594e-43fa-897c-d901ad334ca4";
  const other = "245083a7-594e-43fa-897c-d901ad334ca5";
  let returned = id;
  const calls: RequestInit[] = [];
  mock.method(globalThis, "fetch", async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    calls.push(init!);
    const body = JSON.parse(String(init?.body));
    return Response.json(body.action === "release-live-search-tabs" ? { closed: true }
      : { capturedAt: "2026-11-16T00:00:00Z", results: [], collectionSessionId: returned });
  });
  assert.equal((await runLivePlatformBatchSearch({ keyword: "Rust", collectionSessionId: id })).collectionSessionId, id);
  returned = other;
  await assert.rejects(runLivePlatformBatchSearch({ keyword: "Rust", collectionSessionId: id }), /会话与本轮请求不一致/);
  await releaseLivePlatformSearchTabs(id);
  assert.deepEqual(JSON.parse(String(calls.at(-1)?.body)), { action: "release-live-search-tabs", collectionSessionId: id });
  assert.equal(calls.at(-1)?.keepalive, true);
  assert.equal(calls.at(-1)?.signal?.aborted, false);
  const before = calls.length;
  await assert.rejects(releaseLivePlatformSearchTabs("not-a-session"), /标识无效/);
  assert.equal(calls.length, before);
});

test("job collection capability distinguishes static deployments, missing browser configuration and service failure", async () => {
  let reply = new Response("<html/>", { headers: { "Content-Type": "text/html" } });
  mock.method(globalThis, "fetch", async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    assert.deepEqual(JSON.parse(String(init?.body)), { action: "capabilities" });
    return reply;
  });
  assert.deepEqual(await readPlatformCollectionCapabilities(), { batch: "unavailable", dedicated: false });
  reply = Response.json({ batch: "not-configured", dedicated: true });
  assert.deepEqual(await readPlatformCollectionCapabilities(), { batch: "not-configured", dedicated: true });
  reply = Response.json({ batch: "ready", dedicated: true });
  assert.deepEqual(await readPlatformCollectionCapabilities(), { batch: "ready", dedicated: true });
  reply = Response.json({ error: "unavailable" }, { status: 503 });
  assert.deepEqual(await readPlatformCollectionCapabilities(), { batch: "failed", dedicated: false });
});

test("platform client preserves exact search input and validates the returned session", async () => {
  const calls: unknown[] = [];
  const requestId = createJdStartRequestId();
  mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], options?: Parameters<typeof fetch>[1]) => { assert.equal(url, "/api/jd/search-session"); calls.push(JSON.parse(String(options?.body))); return Response.json(session); });
  assert.deepEqual(await startPlatformSearch(input, undefined, requestId), session);
  assert.deepEqual(calls, [{ action: "start", input, requestId }]);
});

test("list receipt keeps excerpt and publication unknown without substituting captured time", async () => {
  mock.method(globalThis, "fetch", async () => Response.json(receipt()));
  const found = await readPlatformSearch(session);
  assert.equal(found.cards[0]!.publicationText, undefined);
  assert.equal(found.capturedAt, "2026-10-18T17:00:00Z");
  assert.equal(found.partial, true);
});

test("BOSS client accepts a legacy session receipt from the same official search and rejects scope changes", async () => {
  const bossPlan = buildPlatformSearchRequest({ provider: "boss", keyword: "C#", regionId: "cn-shanghai" });
  const original = { ...session, platform: bossPlan.platform, url: bossPlan.url.replace("/web/geek/jobs?", "/web/geek/job?") };
  let url = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100&industry=&position=";
  mock.method(globalThis, "fetch", async () => Response.json({ ...receipt(), status: "verification_required", platform: "BOSS直聘", url, cards: [] }));
  assert.equal((await readPlatformSearch(original)).url, url);
  url = url.replace("city=101020100", "city=101010100");
  await assert.rejects(readPlatformSearch(original), /关键词或地区已改变/);
});

test("client rejects changed region, cross-platform cards, duplicates and false empty status", async () => {
  for (const value of [
    { ...receipt(), url: plan.url.replace("dq=020", "dq=010").replace("city=020", "city=010") },
    { ...receipt(), cards: [{ ...card, url: "https://www.zhipin.com/job_detail/synthetic.html" }] },
    { ...receipt(), cards: [card, card] },
    { ...receipt(), status: "empty" },
    { ...receipt(), cards: [] },
  ]) {
    const fetcher = mock.method(globalThis, "fetch", async () => Response.json(value));
    await assert.rejects(readPlatformSearch(session)); fetcher.mock.restore();
  }
});

test("blocked and unavailable service outcomes are not converted into zero jobs", async () => {
  let value: unknown = { ...receipt(), status: "verification_required", cards: [] };
  mock.method(globalThis, "fetch", async () => Response.json(value));
  assert.equal((await readPlatformSearch(session)).status, "verification_required");
  value = { error: "Needs update", failure: { code: "service_unavailable", stage: "service", message: "Needs update" } };
  await assert.rejects(readPlatformSearch(session), /Needs update/);
});

test("live batch returns validated coverage and does not turn transport or schema errors into empty results", async () => {
  const coverage = { pagesVisited: 12, scrollSteps: 0, scrollLimit: 60, pageLimit: 15, cardLimit: 1500, stopReason: "page_limit", partial: true, failureKind: "timeout" };
  const live = {
    capturedAt: "2026-10-25T12:00:00Z",
    results: [{ provider: "liepin", platform: "猎聘", pageUrl: "https://www.liepin.com/zhaopin/?key=Java", status: "empty", cards: [], rawCardCount: 0, warnings: [], coverage }],
  };
  mock.method(globalThis, "fetch", async () => Response.json(live));
  const parsed = await runLivePlatformBatchSearch({ keyword: "Java", providers: ["liepin"] });
  assert.equal(parsed.results[0]!.coverage.pagesVisited, 12);
  assert.equal(parsed.results[0]!.coverage.partial, true);
  assert.equal(parsed.results[0]!.coverage.failureKind, "timeout");

  mock.restoreAll();
  mock.method(globalThis, "fetch", async () => Response.json({ capturedAt: live.capturedAt, results: [{ ...live.results[0], coverage: undefined }] }));
  await assert.rejects(runLivePlatformBatchSearch({ keyword: "Java", providers: ["liepin"] }), /缺少有效结果或覆盖信息/);

  mock.restoreAll();
  mock.method(globalThis, "fetch", async () => Response.json({
    ...live,
    results: [{ ...live.results[0], status: "empty", cards: [card] }],
  }));
  await assert.rejects(runLivePlatformBatchSearch({ keyword: "Java", providers: ["liepin"] }), /缺少有效结果或覆盖信息/);

  mock.restoreAll();
  mock.method(globalThis, "fetch", async () => { throw new Error("synthetic offline"); });
  await assert.rejects(runLivePlatformBatchSearch({ keyword: "Java", providers: ["liepin"] }), /无法连接本机搜索工具/);
});

test("live batch SSE reports provider progress, accepts large split events, and requires every final provider receipt", async () => {
  const coverage = { pagesVisited: 2, scrollSteps: 0, scrollLimit: 0, pageLimit: 5, cardLimit: 500, stopReason: "page_limit", partial: true };
  const providerResult = {
    provider: "liepin", platform: "猎聘", pageUrl: "https://www.liepin.com/zhaopin/?key=Rust", status: "ready",
    cards: [{ ...card, company: "Synthetic employer" }], rawCardCount: 1,
    warnings: Array.from({ length: 80 }, () => "实时覆盖说明".repeat(100)), coverage,
  };
  const queue = { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 };
  const start = { ...queue, type: "provider-start" };
  const progress = { type: "provider-progress", provider: "liepin", platform: "猎聘", pagesVisited: 2, scrollSteps: 0, cardsCaptured: 1, pageLimit: 5, scrollLimit: 0, cardLimit: 500, cards: [card] };
  const events = [queue, start, progress, { type: "provider-result", result: providerResult }];
  const streamText = `${events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join("")}data: ${JSON.stringify({ type: "complete", capturedAt: "2026-10-25T12:00:00Z", providers: ["liepin"] })}\r\n\r\n`;
  assert.ok(new TextEncoder().encode(JSON.stringify(events[3])).byteLength > 64_000, "fixture exercises a legal result event larger than the old 64 KB cap");
  const encoded = new TextEncoder().encode(streamText);
  const fetcher = mock.method(globalThis, "fetch", async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      // Split the protocol at arbitrary UTF-8 byte boundaries and across CRLF delimiters.
      for (let offset = 0; offset < encoded.length;) {
        const size = Math.min((offset % 97) + 1, encoded.length - offset);
        controller.enqueue(encoded.slice(offset, offset + size));
        offset += size;
      }
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } }));
  const observed: string[] = [];
  const result = await runLivePlatformBatchSearch({ keyword: "Rust", providers: ["liepin"] }, undefined, {
    onEvent(event) {
      observed.push(event.type);
      if (event.type === "provider-progress") {
        assert.equal(event.cards?.length, 1);
        assert.equal(event.cards?.[0]?.evidence.pageUrl, card.evidence.pageUrl);
      }
    },
  });
  assert.deepEqual(observed, ["provider-queued", "provider-start", "provider-progress", "provider-result"]);
  assert.equal(result.results[0]!.cards.length, 1);
  assert.equal(JSON.parse(String(fetcher.mock.calls[0]!.arguments[1]?.body)).action, "live-batch-search-stream");

  mock.restoreAll();
  mock.method(globalThis, "fetch", async () => new Response(`data: ${JSON.stringify({ type: "provider-result", result: providerResult })}\n\n`));
  await assert.rejects(runLivePlatformBatchSearch({ keyword: "Rust", providers: ["liepin"] }, undefined, { onEvent() {} }), /没有最终回执|缺少平台最终回执/);

  mock.restoreAll();
  const invalidProgress = { ...progress, cards: Array.from({ length: 51 }, () => card) };
  mock.method(globalThis, "fetch", async () => new Response(`data: ${JSON.stringify({ ...invalidProgress, type: "provider-progress" })}\n\n`));
  await assert.rejects(runLivePlatformBatchSearch({ keyword: "Rust", providers: ["liepin"] }, undefined, { onEvent() {} }), /实时搜索平台进度无效/);
});

const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const providerFrame = frame({ type: "provider-result", result: {
  provider: "liepin", platform: "猎聘", pageUrl: plan.url, status: "ready", cards: [card], rawCardCount: 1, warnings: [],
  coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: "exhausted", partial: false },
} });
const completeFrame = frame({ type: "complete", capturedAt: "2026-10-28T00:00:00Z", providers: ["liepin"] });
const streamInput = { keyword: "Rust", providers: ["liepin" as const] };
const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));
function byNextTurn<T>(running: Promise<T>) {
  return Promise.race([running, nextTurn().then(() => { throw new Error("still waiting for the stream"); })]);
}
function openStream(initial = "") {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancellations = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(active) {
      controller = active;
      if (initial) active.enqueue(new TextEncoder().encode(initial));
    },
    cancel() { cancellations++; return new Promise<void>(() => {}); },
  });
  mock.method(globalThis, "fetch", async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } }));
  return { stream, send: (text: string) => controller.enqueue(new TextEncoder().encode(text)), cancellations: () => cancellations };
}

for (const stall of ["headers", "failure body"] as const) {
  test(`SSE timeout covers pending ${stall} and aborts the stalled request`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let requestSignal: AbortSignal | null | undefined;
    mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
      requestSignal = init?.signal;
      return stall === "headers" ? new Promise<Response>(() => {}) : new Response(new ReadableStream(), { status: 502 });
    });
    const running = runLivePlatformBatchSearch(streamInput, undefined, { onEvent() {} });
    await nextTurn();
    t.mock.timers.tick(6 * 60_000);
    await assert.rejects(byNextTurn(running), /超时/);
    assert.equal(requestSignal?.aborted, true);
  });
}

test("SSE complete releases an open stream without waiting for EOF or asynchronous cancellation", async () => {
  const source = openStream(providerFrame + completeFrame);
  const observed: string[] = [];
  const result = await byNextTurn(runLivePlatformBatchSearch(streamInput, undefined, { onEvent(event) { observed.push(event.type); } }));
  assert.deepEqual(observed, ["provider-result"]);
  assert.equal(result.results[0]?.cards[0]?.url, card.url);
  assert.equal(source.cancellations(), 1);
  assert.equal(source.stream.locked, false);
});

for (const tail of [completeFrame, frame({ type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 }), "data: {"]) {
  test(`SSE complete rejects trailing content in the same chunk before dispatch: ${tail.slice(0, 32)}`, async () => {
    const source = openStream(providerFrame + completeFrame + tail);
    const observed: string[] = [];
    await assert.rejects(byNextTurn(runLivePlatformBatchSearch(streamInput, undefined, {
      onEvent(event) { observed.push(event.type); },
    })), /重复返回结束回执|结束回执后/);
    assert.deepEqual(observed, ["provider-result"]);
    assert.equal(source.cancellations(), 1);
    assert.equal(source.stream.locked, false);
  });
}

test("SSE malformed or empty final receipts fail even when the stream cannot finish cancelling", async () => {
  for (const initial of ["data: {\n\n", frame({ type: "complete", capturedAt: "2026-10-28T00:00:00Z", providers: [] })]) {
    const source = openStream(initial);
    await assert.rejects(byNextTurn(runLivePlatformBatchSearch({ keyword: "Rust" }, undefined, { onEvent() {} })), /无效事件|最终回执无效/);
    assert.equal(source.stream.locked, false);
    mock.restoreAll();
  }
});

for (const pending of ["read", "consumer"]) {
  test(`SSE abort during a pending ${pending} releases the reader promptly`, async () => {
    const abort = new AbortController();
    const source = openStream(pending === "read" ? "" : providerFrame + completeFrame);
    const running = runLivePlatformBatchSearch(streamInput, abort.signal, { onEvent: () => new Promise<void>(() => {}) });
    await nextTurn();
    abort.abort(new Error("synthetic abort"));
    await assert.rejects(byNextTurn(running), /synthetic abort/);
    assert.equal(source.cancellations(), 1);
    assert.equal(source.stream.locked, false);
  });
}

test("SSE missing terminal times out after a long byte stall even with empty chunks", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const source = openStream(providerFrame);
  const observed: string[] = [];
  const running = runLivePlatformBatchSearch(streamInput, undefined, { onEvent(event) { observed.push(event.type); } });
  await nextTurn();
  t.mock.timers.tick(4 * 60_000);
  source.send("");
  await nextTurn();
  t.mock.timers.tick(2 * 60_000);
  await assert.rejects(byNextTurn(running), /超时/);
  assert.deepEqual(observed, ["provider-result"]);
  assert.equal(source.cancellations(), 1);
  assert.equal(source.stream.locked, false);
});

test("SSE idle budget excludes consumer backpressure and restarts for partial frame bytes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const source = openStream(providerFrame);
  let release!: () => void;
  const running = runLivePlatformBatchSearch(streamInput, undefined, { onEvent: () => new Promise<void>(resolve => { release = resolve; }) });
  await nextTurn();
  t.mock.timers.tick(12 * 60_000);
  release();
  await nextTurn();
  t.mock.timers.tick(4 * 60_000);
  source.send(completeFrame.slice(0, 8));
  await nextTurn();
  t.mock.timers.tick(4 * 60_000);
  source.send(completeFrame.slice(8));
  assert.equal((await byNextTurn(running)).results.length, 1);
  assert.equal(source.stream.locked, false);
});

test("SSE dispatch awaits an async consumer before delivering the next event", async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const queue = { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 };
  const observed: string[] = [];
  mock.method(globalThis, "fetch", async () => new Response([queue, { ...queue, type: "provider-start" }].map(event => `data: ${JSON.stringify(event)}\n\n`).join("")));
  const running = assert.rejects(runLivePlatformBatchSearch({ keyword: "Rust" }, undefined, { onEvent: async event => {
    observed.push(event.type);
    if (event.type === "provider-queued") await held;
  } }), /没有最终回执/);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(observed, ["provider-queued"]);
  } finally { release(); await running; }
  assert.deepEqual(observed, ["provider-queued", "provider-start"]);
});

test("SSE cancellation does not dispatch an unterminated tail after an awaited callback", async () => {
  const abort = new AbortController();
  const queue = { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 };
  const observed: string[] = [];
  mock.method(globalThis, "fetch", async () => new Response(`data: ${JSON.stringify(queue)}\n\ndata: ${JSON.stringify({ ...queue, type: "provider-start" })}`));
  await assert.rejects(runLivePlatformBatchSearch({ keyword: "Rust" }, abort.signal, { onEvent: async event => {
    observed.push(event.type);
    abort.abort(new Error("synthetic stream cancelled"));
  } }), /synthetic stream cancelled/);
  assert.deepEqual(observed, ["provider-queued"]);
});

test("resumed SSE subsets validate the explicitly requested providers rather than requiring queued status events", async () => {
  const providers = ["51job", "boss", "linkedin"] as const;
  const platforms = { "51job": "51JOB", boss: "BOSS直聘", linkedin: "LinkedIn" } as const;
  const results = providers.map(provider => ({ provider, platform: platforms[provider], pageUrl: "https://www.linkedin.com/jobs/search/", status: "empty", cards: [], rawCardCount: 0, warnings: [],
    coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: "exhausted", partial: false } }));
  const encode = (events: unknown[]) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""));
  mock.method(globalThis, "fetch", async () => encode([...results.map(result => ({ type: "provider-result", result })),
    { type: "complete", capturedAt: "2026-10-28T00:00:00Z", providers }]));
  const receipt = await runLivePlatformBatchSearch({ keyword: "Rust", providers: [...providers] }, undefined, { onEvent() {} });
  assert.deepEqual(receipt.results.map(result => result.provider), providers);

  mock.restoreAll();
  mock.method(globalThis, "fetch", async () => encode([{ type: "provider-result", result: results[0] },
    { type: "complete", capturedAt: "2026-10-28T00:00:00Z", providers: ["51job"] }]));
  await assert.rejects(runLivePlatformBatchSearch({ keyword: "Rust", providers: [...providers] }, undefined, { onEvent() {} }), /缺少平台最终回执/);
});

test("explicit SSE subsets reject unrequested queued, progress and result events before dispatch", async () => {
  const queued = { type: "provider-queued", provider: "liepin", platform: "猎聘", pageLimit: 5, scrollLimit: 0, cardLimit: 500 };
  const progress = { ...queued, type: "provider-progress", pagesVisited: 1, scrollSteps: 0, cardsCaptured: 0 };
  const result = { type: "provider-result", result: { provider: "liepin", platform: "猎聘", pageUrl: plan.url, status: "empty", cards: [], rawCardCount: 0, warnings: [],
    coverage: { pagesVisited: 1, pageLimit: 5, scrollSteps: 0, scrollLimit: 0, cardLimit: 500, stopReason: "exhausted", partial: false } } };
  for (const event of [queued, progress, result]) {
    let dispatched = false;
    const fetcher = mock.method(globalThis, "fetch", async () => new Response(`data: ${JSON.stringify(event)}\n\n`));
    await assert.rejects(runLivePlatformBatchSearch({ keyword: "Rust", providers: ["linkedin"] }, undefined, { onEvent() { dispatched = true; } }), /未请求的平台/);
    assert.equal(dispatched, false);
    fetcher.mock.restore();
  }
});

test("hosted workspace never requests a workstation browser or guesses its availability", async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const origin = "https://betterme-stage.example";
  const config = { mode: "docker", origin, sessionAuth: true };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: new URL(origin), __BETTER_ME_RUNTIME__: config } });
  const fetcher = t.mock.method(globalThis, "fetch", async () => Response.json({ error: "host_browser_required" }, { status: 501 }));
  assert.deepEqual(await readPlatformCollectionCapabilities(), { batch: "unavailable", dedicated: false });
  await assert.rejects(startPlatformSearch(input), /企业公开来源|粘贴/);
  assert.equal(fetcher.mock.callCount(), 0);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readPlatformCollectionCapabilities(controller.signal), { name: "AbortError" });
});
