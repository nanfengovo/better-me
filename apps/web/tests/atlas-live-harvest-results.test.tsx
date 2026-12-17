import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { Window, type HTMLButtonElement } from "happy-dom";
import type { LiveHarvestCard, LiveHarvestView } from "../src/components/atlas/live-harvest-view";

const dom = new Window({ url: "http://live-harvest-fixture.invalid" });
const React = await import("react");
const { act, createElement: h } = React;
const globals = { window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { createRoot } = await import("react-dom/client");
const { AtlasLiveHarvestResults } = await import("../src/components/atlas/AtlasLiveHarvestResults");
const { AtlasHarvestProgress } = await import("../src/components/atlas/AtlasHarvestProgress");
let root: ReturnType<typeof createRoot> | undefined;

function card(index: number): LiveHarvestCard {
  return {
    provider: "51job", platform: "51JOB",
    card: { url: `https://jobs.51job.com/shanghai/${100000000 + index}.html`, platform: "51JOB", title: `Synthetic job ${index}`, company: "Synthetic company", cardText: `Synthetic job ${index}`, evidence: { pageUrl: "https://we.51job.com/pc/search?keyword=Java", cardSelector: ".job", fields: [{ field: "title", selector: ".title", text: `Synthetic job ${index}` }] } },
  };
}

function view(cards: LiveHarvestCard[]): LiveHarvestView {
  return { capturedAt: "2026-10-27T12:00:00.000Z", query: { keyword: "Java" }, cards, totalCards: cards.length, providers: [{ provider: "51job", platform: "51JOB", status: "running", cardCount: cards.length, progressCardsCaptured: cards.length, pagesVisited: 2, scrollSteps: 0, warnings: [], coverage: { pagesVisited: 2, pageLimit: 15, scrollSteps: 0, scrollLimit: 0, cardLimit: 1_500, stopReason: "page_limit", partial: true } }] };
}

async function render(value: LiveHarvestView, busy = true) {
  if (!root) { dom.document.body.innerHTML = "<main></main>"; root = createRoot(dom.document.querySelector("main")! as unknown as Element); }
  await act(async () => root!.render(h(AtlasLiveHarvestResults, { view: value, busy })));
}

function button(label: string) {
  const result = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(entry => entry.textContent?.trim() === label);
  assert.ok(result, `Missing button: ${label}`);
  return result;
}

test("the live list keeps streamed cards beyond the per-platform import cap and distinguishes the two counts", async () => {
  const result = view([card(1), card(2), card(3)]);
  result.providers[0]!.status = "ready";
  result.providers[0]!.coverage = { ...result.providers[0]!.coverage, cardLimit: 2, stopReason: "card_limit" };
  await render(result, false);
  assert.equal(dom.document.querySelectorAll(".atlas-live-harvest-card").length, 3);
  assert.match(dom.document.querySelector(".atlas-live-harvest-results")!.textContent!, /51JOB.*本轮最多入库 2 张.*超出.*仍可查看/);
});

afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; dom.document.body.replaceChildren(); });
after(() => { dom.happyDOM.abort(); for (const [key, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } });

test("new cards append without changing the reader's page, existing card nodes or focus", async () => {
  const cards = Array.from({ length: 100 }, (_, index) => card(index + 1));
  await render(view(cards));
  await act(async () => button("下一页").click());
  const firstCard = dom.document.querySelector(".atlas-live-harvest-card");
  const focusedButton = button("上一页");
  focusedButton.focus();
  assert.equal(firstCard?.querySelector("h4")?.textContent, "Synthetic job 51");

  await render(view([...cards, ...Array.from({ length: 20 }, (_, index) => card(index + 101))]));
  assert.equal(dom.document.querySelector(".atlas-live-harvest-card") === firstCard, true, "existing cards retain their DOM nodes");
  assert.equal(dom.document.activeElement === focusedButton, true, "incoming cards do not move keyboard focus");
  assert.match(dom.document.querySelector('[aria-label="实时岗位分页"]')?.textContent ?? "", /51–100 \/ 120/);
  assert.equal(dom.document.querySelector(".atlas-live-harvest-sources")?.hasAttribute("open"), false);
  await act(async () => button("查看新增 20").click());
  assert.equal(dom.document.querySelector(".atlas-live-harvest-card h4")?.textContent, "Synthetic job 101");
  assert.equal(dom.document.querySelectorAll(".atlas-live-harvest-card").length, 20);
  assert.doesNotMatch(dom.document.body.textContent ?? "", /查看新增/);
});

test("metadata updates do not rerender card content while the card reference stays unchanged", async () => {
  let urlReads = 0;
  const cards = Array.from({ length: 50 }, (_, index) => {
    const entry = card(index + 1);
    const url = entry.card.url;
    Object.defineProperty(entry.card, "url", { enumerable: true, get() { urlReads++; return url; } });
    return entry;
  });
  await render(view(cards));
  urlReads = 0;
  for (let index = 0; index < 10; index++) await render(view(cards));
  assert.equal(urlReads, 0, "provider metadata must not reread visible card URLs during rendering");
});

test("zero region matches disclose captured exclusions instead of claiming the source returned no cards", async () => {
  const value = view([]);
  value.scopeSummary = { capturedCards: 2, outside: [card(1)], unknown: [card(2)] };
  await render(value, false);
  assert.match(dom.document.querySelector(".atlas-live-harvest-empty")!.textContent!, /已捕获 2 张卡片.*未找到当前地区.*不代表该地区没有岗位/);
  assert.match(dom.document.querySelector('[aria-label="地区过滤回执"]')!.textContent!, /范围外 1 张.*地点待核实 1 张/);
  assert.doesNotMatch(dom.document.querySelector(".atlas-live-harvest-empty")!.textContent!, /没有拿到可验证/);
  await render(value, true);
  assert.match(dom.document.querySelector(".atlas-live-harvest-empty")!.textContent!, /暂未找到当前地区.*仍在读取/);
});

test("empty source receipts and gated source receipts have different settled messages", async () => {
  const empty = view([]);
  const provider = empty.providers[0]!;
  empty.providers = [{ ...provider, status: "empty", coverage: { ...provider.coverage, stopReason: "exhausted", partial: false } }];
  await render(empty, false);
  const status = () => dom.document.querySelector(".atlas-live-harvest-empty")!.textContent!;
  assert.match(status(), /已核对来源明确返回空列表/);
  assert.doesNotMatch(status(), /登录或验证/);

  await render({ ...empty, providers: [{ ...provider, status: "login_required",
    coverage: { ...provider.coverage, stopReason: "gate", failureKind: "login", partial: true } }] }, false);
  assert.match(status(), /尚未取得可核验岗位卡片.*展开「来源状态」/);
  assert.doesNotMatch(status(), /明确返回空列表/);
  assert.match(dom.document.querySelector(".atlas-live-harvest-sources")!.textContent!, /需要登录/);
});

test("a settled embedded BOSS source shows verified pages and flags a missing final receipt", async () => {
  const value = view([]);
  const provider = value.providers[0]!;
  value.providers = [{ ...provider, provider: "boss", platform: "BOSS直聘",
    coverage: { ...provider.coverage, pagesVisited: 1, pageLimit: 1, scrollLimit: 0 } }];
  await render(value, false);
  const sources = dom.document.querySelector(".atlas-live-harvest-sources")!.textContent!;
  assert.match(sources, /1 个需关注/);
  assert.match(sources, /已读 1 页.*未收到最终回执/);
  assert.doesNotMatch(sources, /已滚动|继续读取/);
});

test("the empty workspace opens source failures, distinguishes gates and offers only scoped retries", async () => {
  const value = view([]);
  const base = value.providers[0]!;
  value.providers = [
    { ...base, provider: "liepin", platform: "猎聘", status: "verification_required", coverage: { ...base.coverage, stopReason: "gate", failureKind: "verification" } },
    { ...base, status: "unknown_layout", coverage: { ...base.coverage, stopReason: "no_progress", failureKind: "timeout" } },
    { ...base, provider: "boss", platform: "BOSS直聘", status: "unknown_layout", coverage: { ...base.coverage, stopReason: "no_progress", failureKind: "layout", scrollLimit: 80 } },
    { ...base, provider: "linkedin", platform: "LinkedIn", status: "error", coverage: { ...base.coverage, stopReason: "gate", failureKind: "platform_limit" } },
  ];
  const calls: string[] = [];
  dom.document.body.innerHTML = "<main></main>";
  root = createRoot(dom.document.querySelector("main")! as unknown as Element);
  const show = async (busy: boolean) => act(async () => root!.render(h(AtlasLiveHarvestResults, {
    view: value, compactHeading: true, busy, onRetryProvider: provider => calls.push(provider),
    onReviewProvider: provider => calls.push("review-" + provider),
  })));
  await show(true);
  assert.equal(dom.document.querySelectorAll(".atlas-live-harvest-coverage button:enabled").length, 0);
  await show(false);
  const sources = dom.document.querySelector(".atlas-live-harvest-sources")!;
  assert.ok(sources.hasAttribute("open"));
  assert.match(sources.textContent!, /4 个需关注.*需要安全验证.*页面加载超时.*已滚动 0 步.*列表结构未识别.*平台访问受限/);
  assert.doesNotMatch(dom.document.querySelector(".atlas-live-harvest-empty")!.textContent!, /展开|空列表/);
  assert.deepEqual([...sources.querySelectorAll("button")].map(b => b.getAttribute("aria-label")), ["处理猎聘验证", "仅重试 51JOB", "仅重试 BOSS直聘"]);
  assert.deepEqual(calls, []);
  await act(async () => dom.document.querySelector<HTMLButtonElement>('.atlas-live-harvest-sources [aria-label="处理猎聘验证"]')!.click());
  await act(async () => dom.document.querySelector<HTMLButtonElement>('.atlas-live-harvest-sources [aria-label="仅重试 BOSS直聘"]')!.click());
  assert.deepEqual(calls, ["review-liepin", "boss"]);
  sources.removeAttribute("open");
  await show(false);
  assert.equal(sources.hasAttribute("open"), false, "user collapse survives an unrelated update");
});

test("run actions open cards and address review only after the requested interaction", async () => {
  dom.document.body.innerHTML = "<main></main>";
  root = createRoot(dom.document.querySelector("main")! as unknown as Element);
  const actions: string[] = [];
  await act(async () => root!.render(h(AtlasHarvestProgress, {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "读取结束" },
    discoveredCards: 3, busy: false, addressCoverage: { indexedJobs: 2, mappableJobs: 1 },
    onViewLiveCards: () => actions.push("cards"), onReviewAddresses: () => actions.push("addresses"),
  })));
  assert.deepEqual(actions, []);
  await act(async () => button("查看原站卡片").click());
  assert.deepEqual(actions, ["cards"]);
  await act(async () => button("核对待补办公地址").click());
  assert.deepEqual(actions, ["cards", "addresses"]);
});
