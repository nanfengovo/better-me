import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";
import type { AtlasAggregateProgress, AtlasAggregateSource } from "../src/components/atlas/aggregate-search.ts";
import type { AtlasSourceSync } from "../src/components/atlas/service-client.ts";

const dom = new Window({ url: "http://source-progress-fixture.invalid" });
const React = await import("react");
const { createElement: h, act } = React;
const globals = { window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
  Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const hooks = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : nextLoad(url, context);
} });
const { createRoot } = await import("react-dom/client");
const { AtlasSearchProgress } = await import("../src/components/atlas/AtlasSearchProgress.tsx");
type Props = Parameters<typeof AtlasSearchProgress>[0];
let root: ReturnType<typeof createRoot> | undefined;
async function render(props: Props) {
  if (!root) { dom.document.body.innerHTML = "<main></main>"; root = createRoot(dom.document.querySelector("main")! as unknown as Element); }
  await act(async () => root!.render(h(AtlasSearchProgress, props)));
}
function receipt(sourceId: string, status: AtlasSourceSync["run"]["status"]): AtlasSourceSync {
  return { run: { runId: `run-${sourceId}`, sourceId, actorScope: "synthetic-owner", generation: 1, scope: {}, status,
    startedAt: "2026-10-19T00:00:00.000Z" }, localFilters: { roles: [], regions: [], companyNames: [] }, warnings: [] };
}
function state(sourceId: string, overrides: Partial<AtlasAggregateSource> = {}): AtlasAggregateSource {
  return { sourceId, label: `Synthetic ${sourceId}`, status: "completed", settled: true, outcomeUnknown: false, ...overrides };
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; dom.document.body.replaceChildren(); });
after(() => {
  hooks.deregister(); dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
});

test("cancelled work reports received receipts separately from settled sources and retains partial-source evidence", async () => {
  const partial = receipt("partial", "partial"); partial.run.summary = { records: 7, pages: 2, added: 3, needsHuman: 1 };
  partial.warnings = ["Synthetic upstream detail coverage is limited."];
  partial.sourceError = { code: "rate-limited", retryAfterSeconds: 45 };
  const progress: AtlasAggregateProgress = { total: 4, settled: 4, queued: 0, running: 0, cancelled: true, sources: [
    state("completed", { receipt: receipt("completed", "completed") }), state("partial", { status: "partial", receipt: partial }),
    state("cancelled", { status: "cancelled", outcomeUnknown: true }), state("queued-cancelled", { status: "cancelled" }),
  ] };
  await render({ progress, busy: false, onCancel() { assert.fail("cancel must not fire after settlement"); } });
  const status = dom.document.querySelector('[role="status"]')!.textContent!;
  assert.match(status, /本轮等待已取消/); assert.match(status, /已返回 2 \/ 4 个来源回执/);
  const bar = dom.document.querySelector('[role="progressbar"]')!;
  assert.equal(bar.getAttribute("aria-valuenow"), "4"); assert.equal(bar.getAttribute("aria-valuemax"), "4");
  assert.match(bar.getAttribute("aria-valuetext")!, /包含完成、失败或取消/);
  assert.equal(dom.document.querySelectorAll(".atlas-acquisition-cancel").length, 0);
  assert.match(dom.document.body.textContent!, /部分岗位可能已保存/);
  assert.match(dom.document.body.textContent!, /原始返回 7 条 · 2 页 · 新增 3 · 待人工核对 1/);
  const details = dom.document.querySelector("details")!;
  assert.equal(details.hasAttribute("open"), false);
  assert.match(details.textContent!, /rate-limited/); assert.match(details.textContent!, /来源建议 45 秒后重试/);
  assert.match(details.textContent!, /Synthetic upstream detail coverage is limited/);
});

test("preparation is indeterminate, cancellation is actionable and elapsed time is never a remaining-time estimate", async () => {
  let cancellations = 0;
  await render({ progress: null, busy: true, onCancel() { cancellations++; } });
  const bar = dom.document.querySelector('[role="progressbar"]')!;
  assert.equal(bar.hasAttribute("aria-valuenow"), false);
  assert.match(dom.document.body.textContent!, /正在准备来源搜索/);
  assert.match(dom.document.body.textContent!, /已用时 0 秒/);
  assert.doesNotMatch(dom.document.body.textContent!, /剩余|预计|ETA/);
  await act(async () => dom.document.querySelector("button")!.click()); assert.equal(cancellations, 1);
  await render({ progress: null, busy: false, onCancel() {} });
  assert.equal(dom.document.querySelector("section"), null, "idle and unstarted progress should not occupy the page");
});

test("server-side running receipts remain pending verification and absent counters are not presented as zero records", async () => {
  const progress: AtlasAggregateProgress = { total: 1, settled: 1, queued: 0, running: 0, cancelled: false,
    sources: [state("server-running", { status: "running", receipt: receipt("server-running", "running") })] };
  await render({ progress, busy: false, onCancel() {} });
  assert.match(dom.document.body.textContent!, /服务端仍在运行 · 待核对/);
  assert.match(dom.document.body.textContent!, /尚不能确认最终结果/);
  assert.doesNotMatch(dom.document.body.textContent!, /读取 0 条|新增 0/);
  assert.match(dom.document.querySelector('[role="status"]')!.textContent!, /已返回 1 \/ 1 个来源回执/);
});

test("partial timeout stays visible in the compact outcome and source details can be reopened", async () => {
  const partial = receipt("timed-out", "partial");
  partial.run.summary = { records: 10, pages: 1, added: 0, needsHuman: 8 };
  partial.sourceError = { code: "timeout" };
  const progress: AtlasAggregateProgress = { total: 1, settled: 1, queued: 0, running: 0, cancelled: false,
    sources: [state("timed-out", { status: "partial", receipt: partial })] };
  await render({ progress, busy: false, onCancel() {} });
  assert.match(dom.document.querySelector('[role="status"]')!.textContent!, /仅完成部分读取/);
  assert.match(dom.document.querySelector('.atlas-acquisition-summary')!.textContent!, /读取超时，尚未读完，8 条要求待核对/);
  assert.match(dom.document.querySelector('.atlas-acquisition-explanation')!.textContent!, /原始返回条数不是关键词命中数/);
  const list = dom.document.querySelector<HTMLUListElement>('.atlas-acquisition-sources')!;
  assert.equal(list.hidden, true);
  const toggle = dom.document.querySelector<HTMLButtonElement>('button[aria-controls][aria-expanded]')!;
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  await act(async () => toggle.click());
  assert.equal(list.hidden, false); assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.match(list.textContent!, /原始返回 10 条/);
  await act(async () => toggle.click()); assert.equal(list.hidden, true);
  await render({ progress: { ...progress, settled: 0, running: 1 }, busy: true, onCancel() {} });
  assert.equal(list.hidden, false, "new reads expose source progress without requiring expansion");
});


test("refresh-policy rejection is explicit without erasing an earlier uncertain request", async () => {
  const progress: AtlasAggregateProgress = { total: 1, settled: 1, queued: 0, running: 0, cancelled: false,
    sources: [state("cooldown", { status: "failed", outcomeUnknown: true, error: { code: "rate-limited", status: 429, message: "刷新间隔限制" } })] };
  await render({ progress, busy: false, onCancel() {} });
  assert.match(dom.document.querySelector('.atlas-acquisition-summary')!.textContent!, /刷新间隔限制 · 稍后重试/);
  assert.match(dom.document.body.textContent!, /此前未确认的请求继续保留原标识/);
  assert.match(dom.document.querySelector('[role="status"]')!.textContent!, /已返回 0 \/ 1 个来源回执/);
});

test("all sources with confirmed DNS failures show no partial success and a usable retry message", async () => {
  const sources = ["one", "two"].map(id => {
    const failed = receipt(id, "failed");
    failed.run.summary = { records: 0, pages: 0, added: 0, errorCode: "dns-error" };
    failed.sourceError = { code: "dns-error" };
    failed.warnings = ["dns-error"];
    return state(id, { status: "failed", receipt: failed });
  });
  const progress: AtlasAggregateProgress = { total: 2, settled: 2, queued: 0, running: 0, cancelled: false, sources };
  await render({ progress, busy: false, onCancel() {} });
  assert.match(dom.document.querySelector('[role="status"]')!.textContent!, /全部来源读取失败/);
  assert.doesNotMatch(dom.document.body.textContent!, /仅完成部分读取|结构变化|没有匹配/);
  assert.match(dom.document.querySelector(".atlas-acquisition-summary")!.textContent!, /域名解析失败.*DNS.*重试/);
  await act(async () => dom.document.querySelector<HTMLButtonElement>('button[aria-controls][aria-expanded]')!.click());
  assert.match(dom.document.querySelector(".atlas-acquisition-sources")!.textContent!, /域名解析失败.*DNS.*重试/);
  assert.equal(dom.document.querySelectorAll(".atlas-acquisition-notices li").length, 2, "one diagnosis per source, not repeated as a warning");
  const { parseAtlasSourceSearchBanner } = await import("../src/components/atlas/harvest-issue-presentation.ts");
  const banner = parseAtlasSourceSearchBanner("Hudl：dns-error；Linear：dns-error");
  assert.match(banner?.summary ?? "", /DNS/);
  assert.match(banner?.subtitle ?? "", /重试/);
  const mixed = parseAtlasSourceSearchBanner("Hudl：dns-error；Linear：timeout");
  assert.doesNotMatch(mixed?.summary ?? "", /DNS/);
  assert.match(mixed!.items[0]!.reason, /DNS/);
  assert.match(parseAtlasSourceSearchBanner("Hudl：dns-error", "en")!.items[0]!.reason, /DNS/);
});

test("missing source receipts and incomplete refresh offer read-only reconciliation without duplicate notes", async () => {
  const { parseAtlasSourceSearchBanner, INDEX_REFRESH_NEEDED } = await import("../src/components/atlas/harvest-issue-presentation.ts");
  const banner = parseAtlasSourceSearchBanner(`ABB：client-receipt-timeout；Bosch：client-receipt-timeout；${INDEX_REFRESH_NEEDED}；${INDEX_REFRESH_NEEDED}`)!;
  assert.equal(banner.refreshIndexFirst, true);
  assert.equal(banner.items.length, 2);
  assert.equal(banner.notes.length, 1);
  assert.match(banner.subtitle!, /先重新读取索引/);
  assert.ok(banner.items.every(x=>x.code === "client-receipt-timeout"));
  assert.equal(parseAtlasSourceSearchBanner("普通来源：timeout")?.refreshIndexFirst, false);
});

test("main collection panel reveals live source details and offers a single Stop action", async () => {
  let stops = 0, checks = 0;
  const sources = [
    state("running", { status: "running", settled: false }),
    state("queued", { status: "queued", settled: false }),
  ];
  const props = { inline: true, onCancel: () => { stops++; }, onCheckIndex: () => { checks++; } };
  await render({ ...props, busy: true, progress: { sources, total: 2, settled: 0, running: 1, queued: 1, cancelled: false } });
  const list = dom.document.querySelector<HTMLUListElement>(".atlas-acquisition-sources")!;
  const details = dom.document.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  const stop = dom.document.querySelector<HTMLButtonElement>(".atlas-acquisition-cancel")!;
  assert.equal(stop.textContent, "停止采集");
  assert.equal(list.hidden, true, "the main map stays compact");
  assert.equal(details.getAttribute("aria-controls"), list.id);
  await act(async () => details.click());
  assert.equal(list.hidden, false);
  assert.match(list.textContent!, /正在读取/);
  assert.match(list.textContent!, /排队等待/);
  await act(async () => stop.click());
  assert.equal(stops, 1);
  await render({ ...props, busy: false, progress: { sources: [
    state("running", { status: "cancelled", outcomeUnknown: true }), state("queued", { status: "cancelled" }),
  ], total: 2, settled: 2, running: 0, queued: 0, cancelled: true } });
  assert.equal(dom.document.querySelector(".atlas-acquisition-cancel"), null);
  assert.match(list.textContent!, /待核对回执/);
  assert.match(list.textContent!, /已取消等待/);
  const check = [...dom.document.querySelectorAll("button")].find(button => button.textContent === "重新读取索引")!;
  await act(async () => check.click());
  assert.equal(checks, 1);
  assert.equal(stops, 1);
});
