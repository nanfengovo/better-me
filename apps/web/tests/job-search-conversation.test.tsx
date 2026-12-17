import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach, beforeEach, mock } from "node:test";
import { Window, type HTMLButtonElement } from "happy-dom";
import React, { act, createElement } from "react";
import { evaluateJobSearchRow } from "@better-me/opportunities";
import type { JobSearchInputRow, JobSearchRule } from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import type { OfficialJobDiscoveryResult } from "@better-me/source-adapters/browser-contracts";

const dom = new Window({ url: "http://127.0.0.1:5173" });
const globals = { window: dom, document: dom.document, navigator: dom.navigator, Node: dom.Node, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Event: dom.Event, React, IS_REACT_ACT_ENVIRONMENT: true };
const originals = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
const hooks = registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : next(url, context);
} });
const { createRoot } = await import("react-dom/client");
const { activatePrincipal, capturePrivateStorage } = await import("../src/lib/identity");
const { OPPORTUNITY_STORAGE_KEY, readOpportunityLibrary, saveOpportunityLibrary, setOpportunityStarred } = await import("../src/lib/opportunities");
const { subscribeShellEvent } = await import("../src/lib/shell-bus");
const { writeAtlasConnectionSession } = await import("../src/components/atlas/connection-session");
const { defaultFreeChatTaskClient } = await import("../src/services/free-chat-task-client");
const { JobSearchConversation } = await import("../src/components/JobSearchConversation");
const identity = { id: "00000000-0000-4000-8000-000000000011", username: "dialog-test", displayName: "test" };
const second = { ...identity, id: "00000000-0000-4000-8000-000000000012", username: "dialog-test-2" };
const fixture = (texts: string[]): OfficialJobDiscoveryResult => ({
  observedAt: "2026-11-26T05:00:00Z", status: "complete", warnings: [], queries: ["后端工程师 上海"],
  candidates: texts.map((description, i) => ({
    url: "https://careers.example.org/jobs/" + i, title: "测试岗位 " + (i + 1), company: "蓝色样例科技",
    candidateId: "10000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
    description, verification: "official-detail", verificationEvidence: "官网公开原文", availability: "open",
    matchedSkills: [], travel: "unknown", location: "上海",
  })),
});
const receipt = { ok: true, revision: 4, jobIds: ["isolated-job-2"], snapshotIds: ["snapshot-2"],
  counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0, newListings: 1, newObservations: 1, newSnapshots: 1 } };
const reply = (value: unknown) => Response.json({ ok: true, requestId: "fixture", value });
let root: ReturnType<typeof createRoot> | undefined;
const watch: unknown[][] = [];
beforeEach(() => {
  dom.localStorage.clear(); watch.length = 0;
  activatePrincipal(identity);
  writeAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: "http://127.0.0.1:5178", token: "synthetic-dialog" });
});
async function mount(initialMessage?: string, llmConfig?: LlmConfig) {
  root = createRoot(dom.document.body.appendChild(dom.document.createElement("main")) as unknown as Element);
  await act(async () => root!.render(createElement(React.StrictMode, null, createElement(JobSearchConversation, {
    initialMessage, llmConfig, rootScopeKey: "synthetic-budget", scopeKey: "synthetic", onClose() {}, onWatch: (...args) => { watch.push(args); },
  }))));
}
async function unmount() { if (root) await act(async () => root!.unmount()); root = undefined; }
afterEach(async () => { await unmount(); mock.restoreAll(); activatePrincipal(undefined); dom.document.body.replaceChildren(); });
after(() => {
  hooks.deregister(); void dom.happyDOM.abort();
  for (const [key, desc] of originals) { if (desc) Object.defineProperty(globalThis, key, desc); else Reflect.deleteProperty(globalThis, key); }
});
const body = () => dom.document.body.textContent || "";
function button(label: string) {
  const node = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === label);
  assert.ok(node, label); return node;
}
async function click(label: string) { await act(async () => button(label).click()); }
async function say(text: string) {
  const field = dom.document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  await click("发送");
}
async function waitForTask(message: string) {
  for (let i = 0; i < 100 && body().includes(message); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  assert.ok(!body().includes(message), message + "未结束");
}
async function waitForSearch() {
  await waitForTask("理解需求中");
  await waitForTask("查找官网岗位中");
  await waitForTask("核对本批原文中");
}
async function search() {
  await say("开始搜索");
  await waitForSearch();
}
function transport(result: OfficialJobDiscoveryResult, failFirstImport = false,
  compare?: (body: { rows: JobSearchInputRow[]; source: string }) => Promise<Response> | Response) {
  const searches: unknown[] = [], previews: JobSearchInputRow[][] = [], keys: (string | null)[] = [];
  mock.method(globalThis, "fetch", async (target: string | URL, init: RequestInit) => {
    const route = String(target), input = JSON.parse(String(init.body));
    if (route.endsWith("/jobs/discover-official")) { searches.push(input); return reply(result); }
    if (route.endsWith("/agent/job-search/preview")) {
      const { rows, rules } = input as { rows: JobSearchInputRow[]; rules: JobSearchRule[] };
      previews.push(rows); return Response.json({ rows: rows.map(row => evaluateJobSearchRow(row, rules)) });
    }
    if (route.endsWith("/agent/job-search/compare") && compare) return compare(input);
    assert.ok(route.endsWith("/jobs/discover-official/import"), route);
    keys.push(new Headers(init.headers).get("Idempotency-Key"));
    if (failFirstImport && keys.length === 1) return Response.json({}, { status: 503 });
    assert.equal(input.candidateId, result.candidates[1]?.candidateId);
    return reply(receipt);
  });
  return { searches, previews, keys };
}

test("an independent draft searches only on request, shows evidence in tier order, reranks the same batch, and imports with a recoverable key", async () => {
  const { searches, previews, keys } = transport(fixture(["该岗需要驻场。", "开发服务，无需驻场。", "开发应用并协助技术支持。"]), true);
  await mount("上海的后端工程师，排除驻场");
  assert.equal(searches.length, 0);
  assert.match(body(), /后端工程师 · 上海/);
  await search();
  assert.deepEqual(searches, [{ role: "后端工程师", skills: [], region: "上海" }]);
  assert.equal(previews.length, 1);
  assert.deepEqual([...dom.document.querySelectorAll(".js-job h4")].map(h => h.textContent), ["2. 测试岗位 2", "3. 测试岗位 3", "1. 测试岗位 1"]);
  assert.match(body(), /缺少「驻场」证据/);
  assert.match(body(), /无需驻场/);
  await say("去掉驻场限制");
  assert.equal(searches.length, 1);
  assert.equal(previews.length, 1);
  assert.match(body(), /3 条岗位调整了分组/);
  assert.deepEqual([...dom.document.querySelectorAll(".js-job h4")].map(h => h.textContent), ["1. 测试岗位 1", "2. 测试岗位 2", "3. 测试岗位 3"]);
  assert.deepEqual([...dom.document.querySelectorAll(".js-job > header span")].map(h => h.textContent), Array(3).fill("未设额外规则"));
  await say("收藏第 2 个"); assert.equal(keys.length, 1); assert.match(body(), /503/);
  await unmount(); await mount();
  await say("收藏第 2 个");
  assert.equal(keys.length, 2); assert.ok(keys[0]); assert.equal(keys[0], keys[1]);
  assert.match(body(), /收藏回执 · isolated-job-2/);
  await say("收藏第 2 个"); assert.equal(keys.length, 2);
  await say("开启持续寻岗");
  assert.equal(watch.length, 1); assert.match(String(watch[0]?.[1]), /-v2$/);
  await say("改回上一版");
  assert.equal(searches.length, 1);
  assert.match(body(), /已采用 v1 的条件，当前为 v3/);
  assert.match(body(), /v2 未设额外规则 → v3 条件冲突/);
  await say("换成北京");
  assert.match(body(), /上一批搜索结果，搜索范围已变/); assert.equal(searches.length, 1);
  await unmount(); activatePrincipal(second); await mount();
  assert.doesNotMatch(body(), /isolated-job|测试岗位|后端工程师 · 北京/);
});

test("an index receipt survives a failed personal save and reopens the exact role on an offline retry", async t => {
  const description = "A full requirement\n" + "X".repeat(30_000);
  const { keys } = transport(fixture(["Other role", description]));
  const storage = capturePrivateStorage();
  storage.setItem(OPPORTUNITY_STORAGE_KEY, "damaged backup");
  const opened: string[] = [];
  t.after(subscribeShellEvent("betterme:open-opportunity", ({ jobId }) => opened.push(jobId)));
  await mount("上海的后端工程师");
  await search();
  await say("收藏第 2 个");
  assert.equal(keys.length, 1);
  assert.equal(storage.getItem(OPPORTUNITY_STORAGE_KEY), "damaged backup");
  assert.match(body(), /已收录，尚未加入机会库/);
  assert.ok(button("重试加入机会库"));
  await unmount();
  storage.removeItem(OPPORTUNITY_STORAGE_KEY);
  await mount();
  await click("重试加入机会库");
  const { library } = readOpportunityLibrary();
  const saved = library.jobs[0]!;
  assert.equal(saved.sourcePlatform, "企业官网");
  assert.equal(saved.sourceJobId, receipt.jobIds[0]);
  assert.equal(saved.description, description);
  assert.equal(saved.application.stage, "saved");
  assert.equal(saved.sourceUrl, "https://careers.example.org/jobs/1");
  await click("打开投递单");
  assert.deepEqual(opened, [saved.id]);
  await say("收藏第 2 个");
  assert.equal(readOpportunityLibrary().library.revision, library.revision);
  await unmount();
  saveOpportunityLibrary(setOpportunityStarred(library, saved.id, false));
  await mount();
  await click("恢复收藏");
  assert.deepEqual(readOpportunityLibrary().library.jobs.map(job => [job.id, job.unstarredAt]), [[saved.id, undefined]]);
  assert.equal(keys.length, 1);
  await unmount();
  activatePrincipal(second);
  assert.equal(readOpportunityLibrary().library.jobs.length, 0);
});

test("a repeated search retains the same posting's import receipt across candidate IDs and older saved sessions", async () => {
  const result = fixture(["合成职位正文"]);
  const posting = { ...result.candidates[0]!, jobId: "req-1" };
  let searches = 0;
  let imports = 0;
  const currentCandidateId = () => "10000000-0000-4000-8000-" + String(searches).padStart(12, "0");
  mock.method(globalThis, "fetch", async (target: string | URL) => {
    const route = String(target);
    if (route.endsWith("/jobs/discover-official")) {
      searches++;
      const query = searches % 2 ? "department=dev&lang=zh" : "lang=zh&department=dev";
      const url = posting.url + "?" + query + "&utm_source=round" + searches;
      return reply({ ...result, candidates: [{ ...posting, url, candidateId: currentCandidateId(), jobId: searches < 4 ? "req-1" : "req-2" }] });
    }
    assert.ok(route.endsWith("/jobs/discover-official/import"), route);
    imports++;
    return reply(receipt);
  });
  await mount("上海的后端工程师");
  await search();
  await click("收藏岗位");
  await search();
  assert.equal(button("已收藏").disabled, true);
  assert.match(body(), /收藏回执 · isolated-job-2/);

  await unmount();
  const storage = capturePrivateStorage();
  const key = Array.from({ length: storage.length }, (_, i) => storage.key(i)).find(key => key?.includes(":session:"))!;
  const legacy = JSON.parse(storage.getItem(key)!);
  legacy.receipts = { [currentCandidateId()]: receipt };
  storage.setItem(key, JSON.stringify(legacy));
  await mount();
  await search();
  await say("收藏第 1 个");
  assert.equal(imports, 1);
  assert.equal(button("已收藏").disabled, true);
  assert.match(body(), /收藏回执 · isolated-job-2/);
  await search();
  assert.equal(searches, 4);
  assert.equal(button("收藏岗位").disabled, false);
  assert.doesNotMatch(body(), /收藏回执 · isolated-job-2/);
});

test("a missing posting number requires uniquely matching original evidence", async () => {
  const result = fixture(["原始后端岗位正文"]);
  const original = result.candidates[0]!;
  const postings = ["req-1", undefined, "req-2", undefined, undefined].map((jobId, index) => ({
    ...original, jobId, candidateId: "10000000-0000-4000-8000-" + String(index + 1).padStart(12, "0"),
    description: index === 4 ? "同一地址重新发布的不同正文" : original.description,
  }));
  let searches = 0;
  let imports = 0;
  mock.method(globalThis, "fetch", async (target: string | URL) => {
    const route = String(target);
    if (route.endsWith("/jobs/discover-official")) return reply({ ...result, candidates: [postings[searches++]!] });
    assert.ok(route.endsWith("/jobs/discover-official/import"), route);
    imports++;
    return reply({ ...receipt, jobIds: [`isolated-job-${imports}`] });
  });
  await mount("上海的后端工程师");
  await search();
  await click("收藏岗位");
  await search();
  assert.match(body(), /收藏回执 · isolated-job-1/);
  await say("收藏第 1 个");
  assert.equal(imports, 1);
  await search();
  await click("收藏岗位");
  assert.equal(imports, 2);
  await search();
  assert.doesNotMatch(body(), /收藏回执 · isolated-job-/);
  await search();
  assert.doesNotMatch(body(), /收藏回执 · isolated-job-/);
});

test("unbound legacy receipts recover from their indexed snapshots and retain unresolved receipts", async () => {
  const result = fixture(["原始后端岗位正文"]);
  const posting = { ...result.candidates[0]!, jobId: "req-1" };
  const lost = { ...receipt, jobIds: ["unresolved-job"], snapshotIds: ["missing-snapshot"] };
  const requests: string[] = [];
  mock.method(globalThis, "fetch", async (target: string | URL) => {
    const route = String(target);
    requests.push(route);
    if (route.endsWith("/jobs/discover-official")) return reply({ ...result, candidates: [posting] });
    assert.ok(/\/jobs\/(isolated-job-2|unresolved-job)$/.test(route), route);
    return reply({ job: { id: route.split("/").at(-1) }, listings: [{ id: "source-listing", sourceId: "official-job-discovery",
      sourceRecordId: 'publisher:["page","https://careers.example.org/jobs/0","req-1"]' }],
    snapshots: [{ id: "snapshot-2", listingId: "source-listing", sourceUrl: posting.url, text: posting.description }] });
  });
  await mount("上海的后端工程师");
  await search();
  await unmount();
  const storage = capturePrivateStorage();
  const key = Array.from({ length: storage.length }, (_, i) => storage.key(i)).find(key => key?.includes(":session:"))!;
  const legacy = JSON.parse(storage.getItem(key)!);
  legacy.receipts = { "old-detached-candidate": receipt, "unresolved-candidate": lost };
  storage.setItem(key, JSON.stringify(legacy));
  await mount();
  assert.match(body(), /有旧收藏回执待核对/);
  await click("核对收藏回执");
  await waitForTask("核对收藏回执中");
  assert.equal(button("已收藏").disabled, true);
  assert.match(body(), /收藏回执 · isolated-job-2/);
  assert.match(body(), /有旧收藏回执待核对/);
  assert.equal(requests.filter(route => route.endsWith("/jobs/isolated-job-2")).length, 1);
  assert.deepEqual(JSON.parse(storage.getItem(key)!).receipts["unresolved-candidate"], lost);
});

test("multiple directions persist independently, stale or late reads cannot restore a previous conversation", async () => {
  let finish: ((value: Response) => void) | undefined, signal: AbortSignal | undefined;
  mock.method(globalThis, "fetch", (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => { signal = init?.signal ?? undefined; return new Promise<Response>(resolve => { finish = resolve; }); });
  await mount("帮我找上海的后端工程师");
  assert.ok(finish);
  await click("新建方向");
  assert.equal(signal?.aborted, true);
  await act(async () => finish!(reply(fixture(["旧方向迟到的岗位"]))));
  assert.doesNotMatch(body(), /旧方向迟到/);
  await say("北京的前端工程师");
  assert.match(body(), /前端工程师 · 北京/);
  const select = dom.document.querySelector(".js-directions select")!;
  assert.equal(select.querySelectorAll("option").length, 2);
  const old = [...select.querySelectorAll("option")].find(o => o.textContent?.includes("后端"))!;
  await act(async () => {
    (select as unknown as HTMLSelectElement).value = old.value;
    select.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
  assert.match(body(), /后端工程师 · 上海/);
  assert.doesNotMatch(body(), /旧方向迟到/);
});

test("an unclarified constraint blocks search and watch until edited, including text-only start commands", async () => {
  const { searches } = transport(fixture([]));
  await mount("帮我找上海的后端工程师，月薪至少三万");
  assert.equal(searches.length, 0);
  assert.ok(button("按这版需求搜索").disabled);
  assert.match(body(), /可以回复“按现有条件确认”/);
  await say("开始"); await say("开启持续寻岗");
  await say("换成北京"); assert.ok(button("按这版需求搜索").disabled);
  assert.equal(searches.length, 0); assert.equal(watch.length, 0);
  await click("编辑条件"); await click("按编辑后的条件确认需求");
  await click("按这版需求搜索"); assert.equal(searches.length, 1);
});

test("a draft without a role or skill offers to edit before confirmation", async () => {
  const { searches } = transport(fixture([]));
  await mount("以下是我的澄清回答：\n1. 请为未来 3 个月的求职确定一个主攻方向");
  assert.doesNotMatch(body(), /涉及数值门槛|可以回复“按现有条件确认”/);
  assert.match(body(), /通过“编辑条件”填写目标岗位或核心技能/);
  assert.ok(button("按这版需求搜索").disabled);
  assert.equal(searches.length, 0);
});

test("oversized and unverified descriptions remain visible without preventing the other chunks from being ranked", async () => {
  const result = fixture(Array.from({ length: 23 }, (_, i) => i === 21 ? "长".repeat(16_001) : "该岗无需驻场"));
  result.candidates[22] = { url: "https://example.org/lead", title: "搜索摘要", verification: "unverified-lead",
    matchedSkills: [], travel: "unknown", availability: "unknown" };
  const { previews } = transport(result);
  await mount("帮我找上海的后端工程师，排除驻场");
  await waitForSearch();
  assert.deepEqual(previews.map(batch => batch.length), [20, 1]);
  assert.equal(dom.document.querySelectorAll(".js-job").length, 23);
  assert.match(body(), /正文超出/);
  const lead = [...dom.document.querySelectorAll(".js-job")].find(j => j.textContent?.includes("搜索摘要"));
  assert.ok(lead); assert.equal(lead.querySelector("button"), null);
});

test("a model-selected temporary comparison uses only eligible frozen rows, exposes quotes, and restores formal order", async () => {
  const source = "(rows) => ({ rows: rows.map(row => ({id:row.id,evidence:[]})) })";
  const result = fixture(Array.from({ length: 22 }, (_, i) => i === 20 ? "长".repeat(16001) : "样例第" + (i + 1) + "家：开发 Python 服务，无需驻场。"));
  const model = mock.method(defaultFreeChatTaskClient, "send", async () => ({
    id: "synthetic-reply", role: "assistant", content: JSON.stringify({ source }),
  }));
  const compares: JobSearchInputRow[][] = [];
  const { searches } = transport(result, false, input => {
    assert.equal(input.source, source);
    compares.push(input.rows);
    return Response.json({ rows: input.rows.toReversed().map(row => ({ id: row.id, evidence: row.id === "20" ? ["Python"] : [] })) });
  });
  await mount("帮我找上海的后端工程师，排除驻场", {
    provider: "ollama", model: "fixture-model", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", temperature: 0.3,
  });
  await waitForSearch();
  await say("按岗位里提到的不同编程语言数量排序");
  assert.match(body(), /点击“运行临时比较”/);
  assert.equal(model.mock.callCount(), 0);
  const comparisonField = dom.document.querySelector<HTMLTextAreaElement>(".js-compare textarea");
  assert.equal(comparisonField?.value, "按岗位里提到的不同编程语言数量排序");
  assert.match(body(), /选取 20\/22 条/);
  await say("运行比较");
  assert.equal(searches.length, 1); assert.equal(compares.length, 1);
  assert.equal(model.mock.callCount(), 1);
  const request = model.mock.calls[0]!.arguments[0]!;
  assert.equal(request.rootScopeKey, "synthetic-budget");
  assert.doesNotMatch(JSON.stringify(request.messages), /样例第1家|开发 Python 服务/);
  assert.equal(dom.document.querySelectorAll(".js-job").length, 20);
  assert.equal(dom.document.querySelector(".js-job h4")?.textContent, "20. 测试岗位 20");
  assert.match(body(), /临时比较依据 · Python/);
  assert.match(body(), /未找到可核对的原文依据/);
  await click("返回正式排序");
  assert.equal(dom.document.querySelectorAll(".js-job").length, 22);
  assert.doesNotMatch(body(), /本轮临时排序/);
  assert.equal(dom.document.querySelector(".js-job h4")?.textContent, "1. 测试岗位 1");
  await say("临时比较：把提到 Python 的岗位放在前面，列依据");
  await say("去掉驻场限制"); assert.doesNotMatch(body(), /本轮临时排序/);
  assert.equal(searches.length, 1);
});

test("an unconfigured comparison clearly requests a selected model and preserves the formal result", async () => {
  transport(fixture(["这一岗位无需驻场。"]));
  await mount("帮我找上海的后端工程师，排除驻场");
  await waitForSearch();
  await say("把写明弹性工作时间的排在前面，并列出依据");
  assert.equal(dom.document.querySelector<HTMLTextAreaElement>(".js-compare textarea")?.value, "把写明弹性工作时间的排在前面，并列出依据");
  assert.match(body(), /请先在 Agent 连接设置选择可用模型/);
  assert.ok(button("运行临时比较").disabled);
  await say("临时比较：按职责顺序比较"); assert.doesNotMatch(body(), /本轮临时排序/);
  assert.match(body(), /1. 测试岗位 1/);
});

test("canceling a model comparison ignores its late result and the next search uses the current version", async () => {
  const result = fixture(["该岗位无需驻场。"]);
  let complete: (() => void) | undefined;
  mock.method(defaultFreeChatTaskClient, "send", () => new Promise(resolve => {
    complete = () => resolve({ id: "late", role: "assistant", content: JSON.stringify({ source: "(rows) => ({rows:[]})" }) });
  }));
  let compared = false;
  const { searches } = transport(result, false, () => { compared = true; throw Error("cancelled comparison reached host"); });
  await mount("帮我找上海的后端工程师，排除驻场", { provider: "ollama", model: "fixture", baseUrl: "http://localhost:11434/v1", temperature: 0.3, apiKey: "" });
  await waitForSearch();
  // The explicit compare command is consent. Wait for its async dispatch
  // boundary rather than assuming React's click flush has reached the mock.
  await say("临时比较：按职责排序");
  for (let i = 0; i < 100 && !complete; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  assert.ok(complete, "the comparison must actually reach the model mock before canceling");
  await click("停止"); await say("换成北京");
  await act(async () => complete!());
  assert.equal(compared, false); assert.doesNotMatch(body(), /本轮临时排序/);
  await click("按这版需求搜索");
  assert.deepEqual(searches.at(-1), { role: "后端工程师", skills: [], region: "北京" });
});

test("a stale open window cannot overwrite the changed version of its saved direction", async () => {
  const { capturePrivateStorage } = await import("../src/lib/identity");
  const { searches } = transport(fixture([]));
  await mount("上海的后端工程师");
  const own = capturePrivateStorage(), key = Array.from({ length: own.length }, (_, i) => own.key(i)).find(k => k?.includes(":session:"));
  assert.ok(key);
  const record = JSON.parse(own.getItem(key)!);
  record.intent.region = "广州"; record.revision++;
  own.setItem(key, JSON.stringify(record));
  await say("换成北京");
  assert.match(body(), /另一窗口更新/);
  assert.equal(JSON.parse(own.getItem(key)!).intent.region, "广州");
  await click("设置持续寻岗"); assert.equal(watch.length, 0);
  await unmount(); await mount(); assert.match(body(), /后端工程师 · 广州/);
  assert.equal(searches.length, 0);
});

test("an explicit request to see opportunities starts one read from the new goal; drafting or deferring keeps it local", async () => {
  const { searches } = transport(fixture(["研发岗位需偶尔出差。"]));
  await mount("我在北京做 C#，现在想找上海 AI Agent 应用开发岗位，希望少出差，先看看有哪些机会");
  assert.deepEqual(searches, [{ role: "AI Agent 应用开发", skills: [], region: "上海" }]);
  await unmount();
  await mount("先帮我拟一版上海后端研发的需求，排除长期驻场");
  assert.equal(searches.length, 1);
  await unmount();
  await mount("帮我找上海的后端岗位，先不要搜索");
  assert.equal(searches.length, 1);
});

const revision = "bbe833d9-bcd1-4256-af5d-1b567ae6ad60";
const discoveryFixture: LlmConfig = { provider: "ollama", model: "fixture", baseUrl: "http://localhost:11434/v1", temperature: 0.3, apiKey: "" };
async function fillDiscovery(index: number, value: string) {
  const field = dom.document.querySelectorAll(".ed-panel textarea")[index]!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
}
const quote = "山谷软件在港口设立小型技术中心。";
const employer = { sourceId: "S1", name: "山谷软件", quote, preference: 0, preferenceQuote: "", question: "团队有多大？" };
const discoveryMessage = (queries: string[], leads: unknown[]) => ({ content: JSON.stringify({ queries, leads }) });

test("finding an employer starts with an unsent draft, with per-owner preferences and explicit bookmarking only", async () => {
  const writes: string[] = [];
  mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    if (init.method === "POST") writes.push(String(init.body));
    return reply({ provider: "Fixture", revision });
  });
  const model = mock.method(defaultFreeChatTaskClient, "send", async () => discoveryMessage(["malicious lookup"], [employer]));
  const { readEmployerShortlist, EMPLOYER_LIST_KEY } = await import("../src/lib/employer-shortlist");
  const own = capturePrivateStorage(), before = own.getItem(OPPORTUNITY_STORAGE_KEY);
  await mount("帮我找在港口有研发团队的企业", discoveryFixture);
  assert.ok(dom.document.querySelector(".ed-panel"));
  assert.equal(model.mock.callCount(), 0);
  await click("粘贴原文");
  await fillDiscovery(1, quote + "\n额外材料");
  await fillDiscovery(2, "小型技术中心\n派驻支持");
  assert.equal(own.getItem(EMPLOYER_LIST_KEY), null);
  await click("分析摘录"); await waitForTask("逐条核对");
  assert.equal(model.mock.callCount(), 1); assert.deepEqual(writes, []);
  assert.equal(model.mock.calls[0]!.arguments[0]!.responseContract, "employer_discovery_v1");
  assert.equal(own.getItem(EMPLOYER_LIST_KEY), null);
  assert.match(body(), /偏好 1/);
  await fillDiscovery(2, "派驻支持\n小型技术中心");
  assert.match(body(), /偏好 2/);
  await fillDiscovery(2, "");
  assert.doesNotMatch(body(), /偏好 [12]/);
  assert.match(body(), /山谷软件/);
  await fillDiscovery(2, "小型技术中心\n派驻支持");
  assert.match(body(), /偏好 1/);
  assert.equal(model.mock.callCount(), 1);
  assert.equal(own.getItem(EMPLOYER_LIST_KEY), null);
  await click("保存到本机"); await click("关注雇主");
  assert.deepEqual(readEmployerShortlist(own).priorities, ["小型技术中心", "派驻支持"]);
  assert.equal(readEmployerShortlist(own).companies.length, 1);
  assert.ok(!own.getItem(EMPLOYER_LIST_KEY)!.includes("额外材料"));
  assert.equal(own.getItem(OPPORTUNITY_STORAGE_KEY), before);
  await click("按岗位找"); await click("发现雇主");
  assert.match(body(), /已关注的雇主/);
  await act(async () => activatePrincipal(second));
  assert.ok(!dom.document.querySelector(".ed-panel"));
  await unmount(); await mount(undefined, discoveryFixture); await click("发现雇主");
  assert.doesNotMatch(body(), /山谷软件|小型技术中心|派驻支持/);
  assert.deepEqual(readEmployerShortlist(capturePrivateStorage()), { priorities: [], companies: [] });
  await unmount(); activatePrincipal(identity); await mount(undefined, discoveryFixture); await click("发现雇主");
  assert.match(body(), /山谷软件/);
  await click("取消关注"); assert.equal(readEmployerShortlist(own).companies.length, 0);
  await fillDiscovery(1, ""); await click("清除本机偏好");
  assert.deepEqual(readEmployerShortlist(own).priorities, []);
});

test("the network action sends only public queries and the lookup requires a second click", async () => {
  const { saveSensitiveTermRules } = await import("../src/lib/local-privacy-guard");
  saveSensitiveTermRules([{ id: "1", term: "敏感简称", policy: "redact_all" }]);
  const sent: unknown[] = [], prompts: string[] = [];
  mock.method(globalThis, "fetch", async (target: string, init: RequestInit) => {
    assert.ok(String(target).endsWith("/companies/employer-signals"), String(target));
    if (init.method !== "POST") return reply({ provider: "Fixture", revision });
    sent.push(JSON.parse(String(init.body)));
    return reply({ provider: "Fixture", observedAt: "2026-12-12T02:00:00Z",
      results: [{ url: "https://example.org/report", title: "行业信息", snippet: quote },
        { url: "https://example.org/redacted", title: "敏感简称", snippet: "报道" }] });
  });
  mock.method(defaultFreeChatTaskClient, "send", async (request: { messages: {content: string}[] }) => {
    prompts.push(request.messages[0]!.content);
    return discoveryMessage(prompts.length === 1 ? ["港口 技术园区"] : [], prompts.length === 3 ? [employer] : []);
  });
  await mount(undefined, discoveryFixture);
  await say("帮我寻找港口附近的企业");
  await waitForTask("检查检索服务");
  await fillDiscovery(1, "非常特殊的个人喜好");
  assert.deepEqual(sent, []); assert.equal(prompts.length, 0);
  await click("联网发现"); await waitForTask("停止");
  assert.equal(prompts.length, 3); assert.ok(!prompts[0]!.includes("特殊的个人"));
  assert.ok(!prompts.join("").includes("特殊的个人"));
  assert.ok(!prompts.join("").includes("敏感简称")); assert.match(body(), /已过滤 1 条/);
  assert.deepEqual(sent, [{ query: "港口 技术园区", consent: true, revision }]);
  await click("搜招聘入口"); await waitForTask("停止");
  assert.deepEqual(sent[1], { query: "山谷软件 招聘 官网", consent: true, revision });
  assert.match(body(), /需核对招聘主体/); assert.equal(watch.length, 0);
});

test("stopping a paid discovery pauses only its own host task and cannot submit the form again", async () => {
  mock.method(globalThis, "fetch", async () => reply({ provider: "Fixture", revision }));
  const pause = mock.method(defaultFreeChatTaskClient, "pause", async () => undefined);
  const planning = mock.method(defaultFreeChatTaskClient, "send", async (args: {
    signal: AbortSignal; onTask: (task: { id: string; ownerId: string; status: string }) => void;
  }) => {
    args.onTask({ id: "employer-interrupted", ownerId: identity.id, status: "running" });
    return new Promise((_, reject) => args.signal.addEventListener("abort", () => reject(args.signal.reason), { once: true }));
  });
  await mount("寻找南方科技公司", discoveryFixture);
  await waitForTask("正在检查检索服务"); await click("联网发现");
  for (let i = 0; i < 20 && !planning.mock.callCount(); i++) await act(async () => { await new Promise(r => setTimeout(r, 10)); });
  await click("停止");
  assert.equal(pause.mock.callCount(), 1);
  assert.equal(pause.mock.calls[0]!.arguments[0], "employer-interrupted");
  assert.equal(planning.mock.callCount(), 1); assert.match(body(), /已停止后续操作/);
});

test("an explicitly selected GPT API connection stays on this account and sends a reference only", async () => {
  let checks = 0;
  const reference = { model: "gpt-5.4-mini", revision: "3".repeat(64) };
  mock.method(globalThis, "fetch", async (target: string, init: RequestInit) => {
    if (String(target).endsWith("/employer-openai")) {
      checks++; assert.equal(init.method, "POST");
      return Response.json({ ownerId: identity.id, connection: reference });
    }
    return reply({ provider: "Fixture", revision });
  });
  const model = mock.method(defaultFreeChatTaskClient, "send", async () => discoveryMessage([], [employer]));
  await mount("帮我找本地的科技企业");
  assert.equal(checks, 0);
  await click("选择 GPT API"); await waitForTask("检查本机 GPT");
  assert.match(body(), /OpenAI · gpt-5.4-mini/); assert.equal(checks, 1);
  assert.equal(model.mock.callCount(), 0);
  await click("粘贴原文"); await fillDiscovery(1, quote); await click("分析摘录"); await waitForTask("逐条核对");
  assert.equal(model.mock.callCount(), 1);
  const selected = model.mock.calls[0]!.arguments[0]!.runtime;
  assert.deepEqual(selected, { kind: "model", modelSettings: { baseUrl: "https://api.openai.com/v1", apiKey: "",
    provider: "openai-compatible", model: reference.model, employerConnection: reference.revision } });
  assert.ok(!JSON.stringify(dom.localStorage).includes(reference.revision));
  await click("切回当前模型");
  assert.ok(button("分析摘录").disabled);
});

test("a provider change stops the entire authorized round before considering a second query", async () => {
  let attempts = 0;
  mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    if (init.method !== "POST") return reply({ provider: "Fixture", revision });
    attempts++;
    assert.equal(JSON.parse(String(init.body)).revision, revision);
    return Response.json({ ok: false, requestId: "fixture", error: { code: "stale-version", message: "test" } }, { status: 409 });
  });
  const llm = mock.method(defaultFreeChatTaskClient, "send", async () => discoveryMessage(["港口 园区", "行业协会"], []));
  await mount("找一些外企", discoveryFixture);
  await waitForTask("检查检索服务"); await click("联网发现");
  for (let i = 0; i < 80 && !body().includes("检索服务已变更"); i++)
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
  assert.equal(attempts, 1); assert.equal(llm.mock.callCount(), 1);
  assert.match(body(), /检索服务已变更/);
  assert.ok(button("联网发现").disabled);
  await click("重新连接"); await waitForTask("检查检索服务");
  assert.doesNotMatch(body(), /检索服务已变更/); assert.equal(attempts, 1);
  assert.equal(llm.mock.callCount(), 1);
});
