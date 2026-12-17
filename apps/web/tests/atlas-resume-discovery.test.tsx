import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach, mock } from "node:test";
import { Window } from "happy-dom";
import type { ComponentProps } from "react";
import { companyBoardFromOfficialJob } from "../../../packages/source-adapters/src/career-discovery.ts";
import type { OfficialJobDiscoveryResult } from "@better-me/source-adapters/browser-contracts";

const dom = new Window({ url: "http://discovery-fixture.invalid" });
const React = await import("react");
const globals = { window: dom, localStorage: dom.localStorage, document: dom.document, navigator: dom.navigator, Node: dom.Node,
  HTMLElement: dom.HTMLElement, Element: dom.Element, React, IS_REACT_ACT_ENVIRONMENT: true };
const originals = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const hooks = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : nextLoad(url, context);
} });
const { createRoot } = await import("react-dom/client");
const { AtlasResumeDiscovery } = await import("../src/components/atlas/AtlasResumeDiscovery.tsx");
const { activatePrincipal } = await import("../src/lib/identity.ts");
const { readOpportunityLibrary, OPPORTUNITY_STORAGE_KEY, saveOpportunityLibrary, setOpportunityStarred, updateApplication } = await import("../src/lib/opportunities.ts");
const { emitShellEvent } = await import("../src/lib/shell-bus.ts");
let root: ReturnType<typeof createRoot> | undefined;
const sample: OfficialJobDiscoveryResult = {
  observedAt: "2026-11-20T02:13:11Z", status: "partial", queries: ["C# synthetic city"], warnings: ["Some pages could not be read."],
  candidates: [
    { url: "https://careers.example.org/job/backend", candidateId: "test-signed-id", company: "Sample employer", companyWebsite: "https://company.example.org/", title: "Backend developer",
      verification: "official-detail", verificationEvidence: "Structured employer posting", matchedSkills: ["C#", "Python"], availability: "open",
      travel: "mentioned", travelEvidence: "Up to 10% travel.", location: "Synthetic city", description: "Build services in C# with Python." },
    { url: "https://index.example.test/result", company: "Sample employer", title: "Unconfirmed role", verification: "unverified-lead",
      matchedSkills: [], travel: "unknown", availability: "unknown" },
  ],
};
const receipt = { ok: true, revision: 4, jobIds: ["job-synthetic"], snapshotIds: [],
  counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0, newListings: 1, newObservations: 1, newSnapshots: 0 } };
const envelope = (value: unknown) => new Response(JSON.stringify({ ok: true, requestId: "test-discovery", value }));
function button(name: string) {
  const result = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(btn => btn.textContent?.trim() === name);
  assert.ok(result, `Missing button ${name}`); return result;
}
const click = (name: string) => React.act(async () => button(name).click());
async function render(extra: Partial<ComponentProps<typeof AtlasResumeDiscovery>> = {}) {
  if (!root) root = createRoot(dom.document.body.appendChild(dom.document.createElement("main")) as unknown as HTMLElement);
  await React.act(async () => root!.render(React.createElement(React.StrictMode, null, React.createElement(AtlasResumeDiscovery, { endpoint: "http://127.0.0.1:5178", token: "test-token",
    targetRole: "Backend developer", location: "Synthetic city", skills: ["C#", "Python", "Vue"], preferForeignEmployer: true,
    preferLowTravel: true, onManageSources() {}, ...extra }))));
}
afterEach(async () => { if (root) await React.act(async () => root!.unmount()); root = undefined; mock.restoreAll(); activatePrincipal(undefined); dom.localStorage.clear(); dom.document.body.replaceChildren(); });
after(() => { hooks.deregister(); void dom.happyDOM.abort(); for (const [key, value] of originals) {
  if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key);
} });

test("searches from editable resume terms without company names, groups one employer and collects only its verified job", async () => {
  const calls: { path: string; input: unknown; key: string | null }[] = [];
  let collected = 0;
  const managed: unknown[][] = [];
  mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const input: unknown = JSON.parse(String(init.body));
    calls.push({ path: url.pathname, input, key: new Headers(init.headers).get("Idempotency-Key") });
    return envelope(url.pathname.endsWith("/import") ? receipt : sample);
  });
  await render({ onCollected: () => { collected++; }, onManageSources: (...args) => managed.push(args) });
  assert.equal(calls.length, 0);
  await click("查找正在招聘的公司");
  assert.deepEqual(calls[0], { path: "/api/v1/jobs/discover-official", key: null, input:
    { role: "Backend developer", skills: ["C#"], secondarySkills: ["Python", "Vue"], region: "Synthetic city",
      preferLowTravel: true, preferForeignEmployer: true } });
  assert.equal(dom.document.querySelectorAll(".ard-company").length, 1);
  assert.equal(dom.document.querySelector('.ard-company header a[title="招聘方在来源中披露的公司网站"]')?.getAttribute("href"), "https://company.example.org/");
  assert.equal(dom.document.querySelectorAll(".ard-company article").length, 2);
  assert.equal(dom.document.querySelectorAll(".ard-company article button").length, 1);
  assert.match(dom.document.body.textContent!, /命中主技能 · C#/);
  assert.match(dom.document.body.textContent!, /外企归属待核实/);
  assert.match(dom.document.body.textContent!, /Up to 10% travel/);
  await click("查看公司采集来源");
  assert.deepEqual(managed, [["Sample employer", "https://careers.example.org/job/backend"]]);
  assert.equal(calls.length, 1);
  await click("收录这个岗位");
  assert.deepEqual(calls[1]!.input, { candidateId: "test-signed-id" });
  assert.ok(calls[1]!.key);
  assert.equal(collected, 1);
  assert.ok(button("已收录").disabled);
});

test("canceled responses and a switch to another resume never resurrect old company results", async () => {
  let resolve!: (value: Response) => void;
  mock.method(globalThis, "fetch", () => new Promise<Response>(done => { resolve = done; }));
  await render();
  await click("查找正在招聘的公司");
  await click("取消搜索");
  await React.act(async () => resolve(envelope(sample)));
  assert.equal(dom.document.querySelector(".ard-company"), null);
  await click("查找正在招聘的公司");
  await render({ targetRole: "Designer", skills: ["Design"] });
  await React.act(async () => resolve(envelope(sample)));
  assert.equal(dom.document.querySelector(".ard-company"), null);
  assert.ok(!button("查找正在招聘的公司").disabled);
});

test("unavailable public search displays provider feedback and never invents opportunities", async () => {
  mock.method(globalThis, "fetch", () => Promise.resolve(envelope({ ...sample, status: "provider-unavailable",
    candidates: [], queries: [], warnings: ["Configure the provider."] })));
  await render();
  await click("查找正在招聘的公司");
  assert.match(dom.document.body.textContent!, /公开搜索暂不可用/);
  assert.match(dom.document.body.textContent!, /Configure the provider/);
  assert.equal(dom.document.querySelectorAll(".ard-company").length, 0);
});

test("the resume entry automatically follows new discovery rounds, retains earlier results, and continues on request", async () => {
  const sessionId = "33333333-3333-4333-8333-333333333333";
  const requests: Array<Record<string, unknown>> = [];
  mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.pathname, "/api/v1/jobs/discover-official");
    requests.push(JSON.parse(String(init.body)));
    const round = requests.length - 1;
    const job = { ...sample.candidates[0]!, company: "New employer " + round, url: "https://company.example.org/jobs/" + round, candidateId: "job-" + round };
    return envelope({ ...sample, candidates: [job], discovery: { sessionId, round, checkedPages: round * 5, pendingPages: round < 4 ? 5 : 0, canContinue: round < 4, newCompanies: 1 } });
  });
  await render({ autoSearchOnOpen: true });
  assert.equal(requests.length, 3);
  assert.equal(requests[0]!.continueDiscovery, undefined);
  assert.ok(requests.slice(1).every(request => request.continueDiscovery === sessionId));
  assert.equal(dom.document.querySelectorAll(".ard-company").length, 3);
  assert.match(dom.document.body.textContent!, /已完成 3 轮/);
  await click("继续发现更多官网");
  assert.equal(requests.length, 5);
  assert.equal(dom.document.querySelectorAll(".ard-company").length, 5);
});

test("a later page from another board cannot suppress or re-date a posting with the same native number", async () => {
  let round = 0;
  mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.pathname.endsWith("/import")) return envelope(receipt);
    const current = round++;
    const job = { ...sample.candidates[0]!, title: "Backend " + current, url: "https://board" + current + ".example.org/jobs/42",
      candidateId: "board-" + current, jobId: "42" };
    return envelope({ ...sample, candidates: [job], observedAt: current ? "2026-11-20T02:17:11Z" : sample.observedAt,
      discovery: { sessionId: "33333333-3333-4333-8333-333333333333", round: current, checkedPages: 5, pendingPages: current ? 0 : 5, canContinue: !current, newCompanies: 1 } });
  });
  await render({ autoSearchOnOpen: true, onOpenOpportunity() {} });
  assert.equal(round, 2);
  const cards = [...dom.document.querySelectorAll<HTMLElement>(".ard-job-item")];
  assert.equal(cards.length, 2);
  const first = cards.find(card => card.textContent?.includes("Backend 0"))!;
  await React.act(async () => first.querySelector<HTMLButtonElement>(".ard-save-job")!.click());
  const job = readOpportunityLibrary().library.jobs[0]!;
  assert.equal(Date.parse(job.lastVerifiedAt!), Date.parse(sample.observedAt));
  assert.equal(job.officialPostingId, "42");
});

test("pausing the agent keeps completed results and discards the canceled round", async () => {
  const sessionId = "44444444-4444-4444-8444-444444444444";
  let finish!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  let count = 0;
  mock.method(globalThis, "fetch", (_url: URL, init: RequestInit) => {
    count++;
    if (count === 1) return Promise.resolve(envelope({ ...sample, discovery: { sessionId, round: 0, checkedPages: 1, pendingPages: 3, canContinue: true, newCompanies: 1 } }));
    signal = init.signal as AbortSignal;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  await render({ autoSearchOnOpen: true });
  assert.equal(count, 2);
  await click("暂停发现");
  assert.ok(signal?.aborted);
  await React.act(async () => finish(envelope({ ...sample, candidates: [{ ...sample.candidates[0]!, company: "Discarded" }],
    discovery: { sessionId, round: 1, checkedPages: 2, pendingPages: 2, canContinue: true, newCompanies: 1 } })));
  assert.ok(dom.document.body.textContent!.includes("Sample employer"));
  assert.ok(!dom.document.body.textContent!.includes("Discarded"));
  assert.ok(!button("继续发现更多官网").disabled);
});

test("ambiguous collection waits for an explicit retry and reuses its original import key", async () => {
  const attempts: string[] = [];
  mock.method(globalThis, "fetch", (url: URL, init: RequestInit) => {
    if (!url.pathname.endsWith("/import")) return Promise.resolve(envelope(sample));
    attempts.push(new Headers(init.headers).get("Idempotency-Key")!);
    if (attempts.length === 1) return Promise.reject(new TypeError("simulated loss of receipt"));
    return Promise.resolve(envelope(receipt));
  });
  await render();
  await click("查找正在招聘的公司");
  await click("收录这个岗位");
  assert.equal(attempts.length, 1);
  assert.ok(dom.document.querySelector('[role="alert"]'));
  await click("收录这个岗位");
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.ok(button("已收录").disabled);
});

const boardUrl = "https://boards-api.greenhouse.io/v1/boards/fixturelabs/jobs?content=true";
const boardJob = { ...sample.candidates[0]!, company: "Fixture Labs", url: "https://job-boards.greenhouse.io/fixturelabs/jobs/12345" };
const { sourceProposal: boardProposal } = await companyBoardFromOfficialJob(boardJob);
assert.ok(boardProposal, "a verified posting from this tenant should yield an inert source proposal");
assert.equal(boardProposal.entryUrl, boardUrl);
const boardResult = { ...sample, candidates: [{ ...boardJob, sourceProposal: boardProposal }] };
const boardView = (sources: unknown[]) => ({
  protocol: "better-me/atlas-browse-v1", kind: "view", snapshot: "a".repeat(32),
  dataset: { view: "browse", schemaVersion: 1, revision: 7, sources, companies: [], jobs: [], locations: [], compensations: [],
    listings: [], observations: [], snapshots: [] },
});

test("an employer discovered via its ATS can be added to collection after review; retry preserves the reviewed source and snapshot", async () => {
  const writes: { value: unknown; key: string | null }[] = [];
  const paths: string[] = [];
  let updates = 0;
  mock.method(globalThis, "fetch", (url: URL, init: RequestInit) => {
    paths.push(url.pathname);
    if (url.pathname.endsWith("discover-official")) return Promise.resolve(envelope(boardResult));
    if (url.pathname.endsWith("/browse")) return Promise.resolve(envelope(boardView([])));
    assert.equal(url.pathname, "/api/v1/sources");
    writes.push({ value: JSON.parse(String(init.body)), key: new Headers(init.headers).get("Idempotency-Key") });
    if (writes.length === 1) return Promise.reject(new TypeError("lost reply"));
    return Promise.resolve(envelope({ ...receipt, revision: 8, jobIds: [], counts: { ...receipt.counts, newJobs: 0 } }));
  });
  await render({ onCollected: () => { updates++; } });
  await click("查找正在招聘的公司");
  const review = dom.document.querySelector("details.ard-source-review");
  assert.ok(review);
  assert.equal(review.open, false);
  await React.act(async () => { review.open = true; });
  assert.match(review.textContent!, /每次最多 3 页、100 条/);
  assert.ok([...review.querySelectorAll("a")].some(link => link.href === boardUrl));
  assert.deepEqual(paths, ["/api/v1/jobs/discover-official"]);
  await click("确认启用公司来源");
  await click("使用原请求重试");
  assert.ok(writes[0]!.key);
  assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual(writes[0]!.value, { source: { ...boardProposal, enabled: true, status: "active" }, expectedRevision: 7 });
  assert.equal(paths.filter(p => p.endsWith("/browse")).length, 1);
  assert.equal(updates, 1);
  assert.ok(button("来源已启用").disabled);
});

test("an existing disabled company board with another ID is preserved", async () => {
  const paths: string[] = [];
  mock.method(globalThis, "fetch", (url: URL) => {
    paths.push(url.pathname);
    return Promise.resolve(envelope(url.pathname.endsWith("/browse") ?
      boardView([{ ...boardProposal, sourceId: "my-existing-board", status: "disabled" }]) : boardResult));
  });
  await render();
  await click("查找正在招聘的公司");
  await click("确认启用公司来源");
  assert.ok(button("已有配置待核对").disabled);
  assert.deepEqual(paths, ["/api/v1/jobs/discover-official", "/api/v1/atlas/browse"]);
});

test("a primary skill can start discovery even when the resume has no target title", async () => {
  const queries: { role: string; skills: string[] }[] = [];
  mock.method(globalThis, "fetch", (_url: URL, init: RequestInit) => {
    queries.push(JSON.parse(String(init.body)));
    return Promise.resolve(envelope(sample));
  });
  await render({ targetRole: "", skills: ["C#"] });
  assert.ok(!button("查找正在招聘的公司").disabled);
  await click("查找正在招聘的公司");
  assert.deepEqual(queries.map(query => [query.role, query.skills]), [["", ["C#"]]]);
  await render({ targetRole: "", skills: [] });
  assert.ok(button("查找正在招聘的公司").disabled);
});

test("the resume shortcut waits for connection then sends the displayed terms once under Strict Mode", async () => {
  const calls: { path: string; input: unknown }[] = [];
  mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    calls.push({ path: url.pathname, input: JSON.parse(String(init.body)) });
    return envelope(boardResult);
  });
  const shortcut = { autoSearchOnOpen: true, onManageSources: undefined };
  await render({ ...shortcut, token: "" });
  assert.equal(calls.length, 0);
  await render(shortcut);
  await render({ ...shortcut, skills: ["C#", "Python", "Vue"] });
  assert.deepEqual(calls, [{ path: "/api/v1/jobs/discover-official", input: {
    role: "Backend developer", skills: ["C#"], secondarySkills: ["Python", "Vue"], region: "Synthetic city",
    preferLowTravel: true, preferForeignEmployer: true,
  } }]);
  const criteria = dom.document.querySelector("form details");
  assert.ok(criteria);
  assert.equal(criteria.open, false);
  assert.match(criteria.querySelector("summary")!.textContent!, /调整搜索条件 · Backend developer · C# · Synthetic city/);
  assert.match(dom.document.querySelector(".ard-company")!.textContent!, /Fixture Labs/);
  assert.ok(button("收录这个岗位"));
  assert.ok(dom.document.querySelector(".ard-company details.ard-source-review"));
  assert.doesNotMatch(dom.document.body.textContent!, /查看公司采集来源/);
});

test("missing resume terms open the form and allow an explicit first search", async () => {
  const queries: { role: string; skills: string[] }[] = [];
  mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    queries.push(JSON.parse(String(init.body)));
    return envelope(sample);
  });
  await render({ autoSearchOnOpen: true, targetRole: "", skills: [] });
  assert.ok(dom.document.querySelector("form details")?.open);
  assert.match(dom.document.body.textContent!, /填写目标岗位或一项主技能/);
  assert.equal(queries.length, 0);
  assert.ok(button("查找正在招聘的公司").disabled);
  const role = dom.document.querySelector(".ard-inputs input")!;
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(role, "Developer");
    role.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  assert.equal(queries.length, 0);
  await click("查找正在招聘的公司");
  assert.deepEqual(queries.map(({ role, skills }) => [role, skills]), [["Developer", []]]);
});

test("canceling or changing the shortcut session discards late responses and allows explicit retry", async () => {
  const pending: { signal: AbortSignal; finish: (reply: Response) => void }[] = [];
  mock.method(globalThis, "fetch", (_url: URL, init: RequestInit) => new Promise<Response>(finish => {
    pending.push({ signal: init.signal!, finish });
  }));
  await render({ autoSearchOnOpen: true });
  assert.equal(pending.length, 1);
  await render({ autoSearchOnOpen: true, token: "another-local-session" });
  assert.equal(pending.length, 2);
  assert.ok(pending[0]!.signal.aborted);
  await React.act(async () => pending[0]!.finish(envelope(boardResult)));
  assert.equal(dom.document.querySelector(".ard-company"), null);
  await click("取消搜索");
  assert.ok(pending[1]!.signal.aborted);
  await React.act(async () => pending[1]!.finish(envelope(boardResult)));
  assert.equal(dom.document.querySelector(".ard-company"), null);
  await click("重新搜索");
  assert.equal(pending.length, 3);
  await React.act(async () => pending[2]!.finish(envelope(sample)));
  assert.match(dom.document.querySelector(".ard-company")!.textContent!, /Sample employer/);
});

test("inline results count verified employers, disclose evidence in context and distinguish available company actions", async () => {
  const first = { ...sample.candidates[0]!, jobId: "sample-native-position-id" };
  const second = { ...first, company: "Another employer", sourceId: "existing-board", url: "https://another.example.org/jobs/position" };
  mock.method(globalThis, "fetch", async () => envelope({ ...sample, candidates: [first, second, sample.candidates[1]] }));
  await render({ autoSearchOnOpen: true, onManageSources: undefined });
  const results = dom.document.querySelector(".ard-results")!;
  assert.match(results.textContent!, /已核对 2 家公司、2 个官网岗位，另有 1 条线索待核实/);
  const coverage = results.querySelector("details")!;
  assert.equal(coverage.open, false);
  assert.equal(coverage.querySelector("summary")!.textContent, "搜索范围与关键词");
  assert.match(coverage.textContent!, /Some pages could not be read/);
  assert.match(coverage.textContent!, /C# synthetic city/);
  const [unsourced, registered] = results.querySelectorAll(".ard-company");
  assert.match(unsourced!.textContent!, /可单独收录岗位/);
  assert.match(registered!.textContent!, /公司来源已登记/);
  assert.doesNotMatch(registered!.textContent!, /暂未找到/);
  const job = unsourced!.querySelector("article")!;
  const detail = job.querySelector("details")!;
  assert.equal(detail.open, false);
  assert.match(detail.textContent!, /职位编号 · sample-native-position-id/);
  assert.match(detail.textContent!, /Structured employer posting/);
  const visibleParagraphs = [...job.children].filter(el => el.tagName === "P").map(el => el.textContent).join(" ");
  assert.doesNotMatch(visibleParagraphs, /sample-native-position-id|Structured employer posting/);
});

test("widening to China preserves the resume's other criteria and city results, with employer evidence and opt-in collection", async () => {
  const localJob = { ...sample.candidates[0]!, location: "上海", jobId: "local-1" };
  const freshCopy = { ...localJob, candidateId: "fresh-city-reference" };
  const group = { name: "Fixture Group", headquarters: "德国", evidenceUrl: "https://careers.example.org/about" };
  const furtherJob = { ...boardResult.candidates[0]!, company: "Fixture Labs", location: "深圳", employerGroup: group, candidateId: "another-reference", matchedSkills: [], relatedSkills: [".NET"] };
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push({ path: url.pathname, body });
    if (url.pathname.endsWith("/import")) return envelope(receipt);
    return envelope({ ...sample, candidates: body.region === "中国" ? [furtherJob, freshCopy, sample.candidates[1]] : [localJob] });
  });
  await render({ autoSearchOnOpen: true, onManageSources: undefined, location: "上海市" });
  assert.equal(requests.length, 1);
  await click("收录这个岗位");
  await click("扩大到全国找更多公司");
  assert.deepEqual(requests[2]!.body, { ...requests[0]!.body, region: "中国" });
  assert.match(dom.document.body.textContent!, /全国 · 含上海市结果/);
  assert.match(dom.document.body.textContent!, /已核对 2 家公司、2 个官网岗位，另有 1 条线索待核实/);
  assert.match(dom.document.querySelector(".ard-leads")!.textContent!, /Unconfirmed role/);
  assert.ok(button("已收录").disabled, "a refreshed evidence handle must not reset a collected posting");
  const [disclosed, other] = dom.document.querySelectorAll(".ard-company");
  assert.equal(disclosed!.getAttribute("aria-label"), "Fixture Labs");
  assert.equal(disclosed!.querySelector('a[href="https://careers.example.org/about"]')?.textContent, "Fixture Group · 集团总部 · 德国");
  assert.match(disclosed!.textContent!, /在华主体股权未核实/);
  assert.doesNotMatch(disclosed!.textContent!, /外企归属待核实/);
  assert.match(other!.textContent!, /外企归属待核实/);
  const jobs = disclosed!.querySelector<HTMLDetailsElement>("details.ard-company-jobs")!;
  assert.ok(!jobs.open);
  await React.act(async () => { jobs.open = true; });
  assert.equal(jobs.querySelector("article a")?.getAttribute("href"), furtherJob.url);
  assert.match(jobs.textContent!, /官网提到的相关技术 · .NET/);
  assert.doesNotMatch(jobs.textContent!, /命中(?:主技能|加分技能)/);
  assert.match(jobs.lastElementChild?.textContent ?? "", /将公司加入岗位采集/);
  await React.act(async () => dom.document.querySelector('.ard-ownership input')!.click());
  assert.equal(dom.document.querySelectorAll(".ard-company").length, 1);
  await click("只看上海市结果");
  assert.equal(dom.document.querySelectorAll(".ard-company").length, 1);
  assert.match(dom.document.querySelector(".ard-company")!.textContent!, /Sample employer/);
  await click("查看全国结果");
  assert.equal(requests.length, 3, "reviewing employers and switching existing results must never write or rediscover");
});

test("a failed or canceled national search keeps the original city shortlist available", async () => {
  let finish: ((reply: Response) => void) | undefined;
  const regions: string[] = [];
  mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    const input = JSON.parse(String(init.body)); regions.push(input.region);
    if (input.region === "中国") return new Promise<Response>(resolve => { finish = resolve; });
    return envelope(boardResult);
  });
  await render({ autoSearchOnOpen: true, location: "Shanghai" });
  await click("扩大到全国找更多公司");
  assert.ok(button("正在全国查找招聘公司…").disabled);
  assert.match(dom.document.querySelector(".ard-company")!.textContent!, /Fixture Labs/);
  await click("取消搜索");
  await React.act(async () => finish!(envelope(sample)));
  assert.ok(button("扩大到全国找更多公司"));
  await click("扩大到全国找更多公司");
  await React.act(async () => finish!(envelope({ ...sample, candidates: [], status: "provider-unavailable" })));
  assert.match(dom.document.body.textContent!, /全国搜索暂不可用，仍可查看原地区的结果/);
  assert.match(dom.document.querySelector(".ard-company")!.textContent!, /Fixture Labs/);
  assert.deepEqual(regions, ["Shanghai", "中国", "中国"]);
});

test("keeps C# and .NET as primary when both are disclosed under the resume's main stack", async () => {
  const requests: Record<string, unknown>[] = [];
  mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return envelope(sample);
  });
  await render({ autoSearchOnOpen: true, location: "上海市", skills: ["C#", "Vue", ".NET", "Python"] });
  await click("扩大到全国找更多公司");
  assert.deepEqual(requests.map(r => [r.skills, r.secondarySkills]), [
    [["C#", ".NET"], ["Vue", "Python"]], [["C#", ".NET"], ["Vue", "Python"]],
  ]);
});

test("auto-search mode surfaces provider-unavailable diagnostics visibly outside the collapsed coverage panel", async () => {
  mock.method(globalThis, "fetch", () => Promise.resolve(envelope({
    ...sample,
    status: "provider-unavailable",
    candidates: [],
    queries: ["Workable · C#"],
    warnings: ["Workable 未完成本次读取。"],
  })));
  await render({ autoSearchOnOpen: true, onManageSources: undefined });
  const callout = dom.document.querySelector(".ard-unavailable-callout");
  assert.ok(callout, "provider-unavailable should render a visible diagnostic callout");
  assert.match(callout.textContent!, /当前无法连通公开招聘来源/);
  assert.match(callout.textContent!, /Fake-IP/);
  assert.match(callout.textContent!, /Workable 未完成本次读取/);
  const coverage = dom.document.querySelector(".ard-coverage-card");
  assert.ok(coverage);
  assert.equal(coverage.querySelector("summary")!.textContent, "搜索范围与关键词");
});

test("boutique & degree-friendly toggles send opt-in flags, display passability badges, and filter strict-degree postings", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const boutiqueJob = {
    ...sample.candidates[0]!,
    company: "Boutique Craft GmbH",
    url: "https://boards.greenhouse.io/boutiquecraft/jobs/101",
    candidateId: "boutique-1",
    companyScale: "boutique" as const,
    companyScaleEvidence: "Small engineering team with flat hierarchy.",
    educationGate: "friendly" as const,
    educationEvidence: "BS or equivalent practical experience.",
  };
  const strictJob = {
    ...sample.candidates[0]!,
    company: "Giant Corp",
    url: "https://careers.giant.example.org/jobs/202",
    candidateId: "strict-2",
    companyScale: "enterprise" as const,
    companyScaleEvidence: "Fortune 500",
    educationGate: "strict" as const,
    educationEvidence: "全日制统招本科及以上学历",
  };
  mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return envelope({ ...sample, candidates: [strictJob, boutiqueJob] });
  });
  await render({ autoSearchOnOpen: true, preferBoutiqueEmployer: true, avoidStrictDegree: true, onManageSources: undefined });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.preferBoutiqueEmployer, true);
  assert.equal(sent[0]!.avoidStrictDegree, true);
  assert.equal(sent[0]!.preferForeignEmployer, true);
  const cards = dom.document.querySelectorAll(".ard-company");
  assert.equal(cards.length, 2);
  assert.match(cards[0]!.textContent!, /Boutique Craft GmbH/);
  assert.match(cards[0]!.textContent!, /小而美 \/ 隐形冠军/);
  assert.match(dom.document.body.textContent!, /学历条件较宽，见原文/);
  assert.match(dom.document.body.textContent!, /列有学历要求/);
  const hideToggle = [...dom.document.querySelectorAll<HTMLLabelElement>(".ard-ownership label")]
    .find(label => label.textContent?.includes("隐藏列有学历要求的岗位"))?.querySelector("input");
  assert.ok(hideToggle);
  await React.act(async () => hideToggle.click());
  assert.equal(dom.document.querySelectorAll(".ard-company").length, 1);
  assert.match(dom.document.querySelector(".ard-company")!.textContent!, /Boutique Craft GmbH/);
});

test("1-click Save & JD Match collects once idempotently and opens JdMatchDrawer payload; BoutiqueWatchlistPanel shows only live resume-matched employers and probes custom boards", async () => {
  const analyzed: Array<Record<string, unknown>> = [];
  const postedSources: Array<Record<string, unknown>> = [];
  let importCalls = 0;
  mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/discover-official")) return envelope(boardResult);
    if (url.pathname.endsWith("/import")) {
      importCalls++;
      return envelope({ ...receipt, snapshotIds: ["snap-boutique-1"] });
    }
    if (url.pathname.endsWith("/browse")) return envelope(boardView([]));
    if (url.pathname === "/api/v1/sources") {
      postedSources.push(JSON.parse(String(init.body)));
      return envelope({ ...receipt, revision: 8, jobIds: [], counts: { ...receipt.counts, newJobs: 0 } });
    }
    if (url.pathname.endsWith("/preview")) {
      return envelope({
        page: { observedAt: "2026-11-30T10:00:00Z", records: [], coverage: { complete: true, partial: false, fetchedRecords: 0, appliedFilters: [], ignoredFilters: [] }, warnings: [] },
        localMatchedRecords: 0,
        localFilters: { roles: [], regions: [], companyNames: [] },
      });
    }
    throw new Error(`Unexpected path ${url.pathname}`);
  });

  await render({ autoSearchOnOpen: true, preferBoutiqueEmployer: true, onManageSources: undefined, onAnalyzeJob: job => analyzed.push(job) });

  // 1-click Save & JD Match imports and forwards jobId + snapshotId
  await click("收录并匹配 JD");
  assert.equal(importCalls, 1);
  assert.equal(analyzed.length, 1);
  assert.deepEqual(analyzed[0], {
    id: "job-synthetic",
    sourceSnapshotId: "snap-boutique-1",
    title: "Backend developer",
    company: "Fixture Labs",
    description: "Build services in C# with Python.",
    sourceUrl: "https://job-boards.greenhouse.io/fixturelabs/jobs/12345",
    sourcePlatform: "企业官网",
    location: "Synthetic city",
  });

  // Clicking Save & JD Match again reuses the cached receipt without re-importing
  await click("收录并匹配 JD");
  assert.equal(importCalls, 1);
  assert.equal(analyzed.length, 2);

  // Open BoutiqueWatchlistPanel: must ONLY show Fixture Labs (matched in this search), zero hardcoded companies!
  const watchlist = dom.document.querySelector<HTMLDetailsElement>("details.ard-watchlist-card");
  assert.ok(watchlist);
  await React.act(async () => {
    watchlist.open = true;
    watchlist.dispatchEvent(new dom.Event("toggle"));
  });
  assert.match(watchlist.textContent!, /Fixture Labs/);
  assert.doesNotMatch(watchlist.textContent!, /Konecranes|Solidigm|Miltenyi/);
  const watchButtons = [...watchlist.querySelectorAll<HTMLButtonElement>(".ard-watchlist-btn")];
  assert.equal(watchButtons.length, 1);
  await React.act(async () => watchButtons[0]!.click());
  assert.equal(postedSources.length, 1);

  await click("实时探测目标外企 / 粘贴 ATS 链接");
  const customInputs = watchlist.querySelectorAll<HTMLInputElement>(".ard-watchlist-custom input");
  assert.equal(customInputs.length, 2);
  await React.act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!;
    setter.call(customInputs[0], "Euro Precision GmbH");
    customInputs[0]!.dispatchEvent(new dom.Event("input", { bubbles: true }));
    setter.call(customInputs[1], "https://boards.greenhouse.io/europrecision");
    customInputs[1]!.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  await click("解析校验并加入关注");
  for (let i = 0; i < 10 && postedSources.length < 2; i++) await React.act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  assert.equal(postedSources.length, 2);
  assert.equal((postedSources[1]!.source as { adapterId: string }).adapterId, "greenhouse");
});

test("stops automatic expansion cleanly on nextRetryAt cooldown and degrades HTTP 429 rate-limited to a calm notice without alert banner", async () => {
  const sessionId = "55555555-5555-4555-8555-555555555555";
  let calls = 0;
  mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) return envelope({ ...sample, discovery: { sessionId, round: 0, checkedPages: 2, pendingPages: 4, canContinue: true, newCompanies: 1 } });
    if (calls === 2) {
      return envelope({
        ...sample,
        discovery: { sessionId, round: 1, checkedPages: 5, pendingPages: 3, canContinue: true, newCompanies: 0, nextRetryAt: Date.now() + 20_000 },
      });
    }
    return new Response(JSON.stringify({ ok: false, requestId: "rl-1", error: { code: "rate-limited", message: "Cooldown active." } }), { status: 429 });
  });

  await render({ autoSearchOnOpen: true, onManageSources: undefined });
  // Round 1 returned nextRetryAt in the future, so Round 2 must NOT fire automatically!
  assert.equal(calls, 2);
  assert.equal(dom.document.querySelector('[role="alert"]'), null);
  assert.ok(dom.document.querySelector(".ard-company"), "verified company results stay visible");
  assert.ok(button("站点限流冷却中，稍后可继续…").disabled);

  // Also verify direct 429 handling if server ever returns rate-limited before nextRetryAt is known
  calls = 0;
  mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) return envelope({ ...sample, discovery: { sessionId, round: 0, checkedPages: 2, pendingPages: 4, canContinue: true, newCompanies: 1 } });
    return new Response(JSON.stringify({ ok: false, requestId: "rl-2", error: { code: "rate-limited", message: "Cooldown active." } }), { status: 429 });
  });
  await render({ autoSearchOnOpen: true, token: "fresh-session-token", onManageSources: undefined });
  assert.equal(calls, 2);
  assert.equal(dom.document.querySelector('[role="alert"]'), null, "must never display scary red error alert on continuation rate-limit");
  assert.doesNotMatch(dom.document.body.textContent!, /来源工具返回 rate-limited/);
  assert.match(dom.document.body.textContent!, /短暂限流保护/);
  assert.ok(dom.document.querySelector(".ard-company"), "verified company results remain intact");
});

test("changing search direction preserves visible terms and does not submit or leak local experience", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const senior = { ...sample.candidates[0]!, candidateId: "a", url: "https://example.org/jobs/2", company: "Software Lab",
    description: "Own the full product lifecycle. Improve code quality. Minimum 5 years of experience." };
  mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return envelope({ ...sample, candidates: [senior, sample.candidates[0]] });
  });
  await render({ skills: ["C#", ".NET", "TypeScript", "React", "Python"], preferProductOwnership: true, resumeExperienceYears: 3 });
  await click("不限岗位名称");
  await click("主搜 TypeScript / React");
  assert.equal(requests.length, 0);
  await click("查找正在招聘的公司");
  const body = requests[0]!;
  assert.equal(body.role, "");
  assert.deepEqual(body.skills, ["TypeScript", "React"]);
  assert.deepEqual(body.secondarySkills, ["C#", ".NET", "Python"]);
  assert.equal(body.region, "Synthetic city");
  assert.ok(body.preferProductOwnership && body.preferForeignEmployer && body.preferLowTravel);
  assert.ok(!Object.keys(body).some(key => /years|experience/i.test(key)));
  const jobs = dom.document.querySelectorAll(".ard-job-item");
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0]!.querySelector(".ard-stretch"), null);
  assert.match(jobs[1]!.querySelector(".ard-stretch")!.textContent!, /5 年，当前简历为 3 年/);
});

test("product preference elevates quoted responsibilities, leaves claims about actual time to interviews", async () => {
  let payload: Record<string, unknown> = {};
  const product = { ...sample.candidates[0]!, company: "Product Test", url: "https://careers.example.org/jobs/2",
    title: "Product engineer", candidateId: "different", description: "Own the full product lifecycle. Improve test coverage." };
  mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    payload = JSON.parse(String(init.body));
    return envelope({ ...sample, candidates: [sample.candidates[0], product] });
  });
  await render({ preferProductOwnership: true });
  await click("查找正在招聘的公司");
  assert.equal(payload.preferProductOwnership, true);
  const first = dom.document.querySelector(".ard-job-item")!;
  assert.equal(first.querySelector("h4")?.textContent, product.title);
  assert.match(first.querySelector(".product-responsibility")!.textContent!, /Own the full product lifecycle/);
  assert.match(first.querySelector(".product-responsibility")!.textContent!, /实际投入了多久/);
  assert.equal(dom.document.querySelectorAll(".product-responsibility").length, 2);
});

test("a fresh search can open a unique saved posting but never analyze a new JD with an old snapshot", async () => {
  let imports = 0, revision = 0;
  const actions: string[] = [];
  const opening = { ...sample.candidates[0]!, url: "https://apply.workable.com/example/j/123DEF4567" };
  mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.pathname.endsWith("/import")) return envelope({ ...receipt, snapshotIds: ["snapshot-" + (++imports)] });
    const candidate = { ...opening, candidateId: "candidate-" + (++revision), description: revision < 3 ? opening.description : "Changed duties with C#." };
    return envelope({ ...sample, candidates: [candidate] });
  });
  await render({ onOpenOpportunity: id => actions.push(id), onAnalyzeJob: job => actions.push(job.sourceSnapshotId + " " + job.description) });
  await click("查找正在招聘的公司");
  await click("收藏到机会库");
  const saved = readOpportunityLibrary().library.jobs[0]!;
  await click("查找正在招聘的公司");
  await click("查看收藏");
  assert.equal(imports, 1);
  await click("查找正在招聘的公司");
  assert.match(dom.document.body.textContent!, /保留了之前的岗位版本/);
  assert.equal(button("收录这个岗位").disabled, false);
  await click("收录并匹配 JD");
  assert.equal(imports, 2);
  assert.deepEqual(actions, [saved.id, "snapshot-2 Changed duties with C#."]);
  assert.deepEqual(readOpportunityLibrary().library.jobs, [saved]);
});

test("reused employer URL and job title cannot bind a fresh requisition to an earlier favorite", async () => {
  let revision = 1;
  const actions: string[] = [];
  mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.pathname.endsWith("/import")) return envelope({ ...receipt, jobIds: ["job-atlas-" + revision] });
    const candidate = { ...sample.candidates[0]!, jobId: "native-" + revision, candidateId: "capture-" + revision };
    return envelope({ ...sample, candidates: [candidate] });
  });
  await render({ onOpenOpportunity: id => actions.push(id) });
  await click("查找正在招聘的公司");
  await click("收藏到机会库");
  const original = readOpportunityLibrary().library.jobs[0]!;
  await click("查找正在招聘的公司");
  await click("查看收藏");
  revision++;
  await click("查找正在招聘的公司");
  assert.doesNotMatch(dom.document.body.textContent!, /查看收藏/);
  await click("收藏到机会库");
  const both = readOpportunityLibrary().library.jobs;
  assert.equal(both.length, 2);
  assert.deepEqual(both[1], original);
  await click("查找正在招聘的公司");
  await click("查看收藏");
  assert.deepEqual(actions, [original.id, both[0]!.id]);
});

for (const host of ["jobs.lever.co", "jobs.eu.lever.co", "jobs.ashbyhq.com"]) {
  test("reopen a publisher-scoped UUID from " + host + " without matching a different board", async () => {
    const uuid = "7c89ce8f-6c5c-4cc5-b68c-648bd859eacd";
    let board = "one";
    mock.method(globalThis, "fetch", async (url: URL) => {
      if (url.pathname.endsWith("/import")) return envelope(receipt);
      const candidate = { ...sample.candidates[0]!, jobId: uuid, url: "https://" + host + "/" + board + "/" + uuid };
      return envelope({ ...sample, candidates: [candidate] });
    });
    const opened: string[] = [];
    await render({ onOpenOpportunity: id => opened.push(id) });
    await click("查找正在招聘的公司");
    await click("收藏到机会库");
    await click("查找正在招聘的公司");
    await click("查看收藏");
    assert.deepEqual(opened, [readOpportunityLibrary().library.jobs[0]!.id]);
    board = "two";
    await click("查找正在招聘的公司");
    assert.doesNotMatch(dom.document.body.textContent!, /查看收藏/);
  });
}

test("index, bookmark, open the saved record and JD analysis reuse a single verified receipt", async () => {
  let imports = 0, indexed = 0;
  const opened: string[] = [], analyses: string[] = [];
  mock.method(globalThis, "fetch", async (url: URL) => {
    if (!url.pathname.endsWith("/import")) return envelope(sample);
    imports++;
    return envelope({ ...receipt, snapshotIds: ["snap-1"] });
  });
  await render({ onCollected() { indexed++; }, onOpenOpportunity: id => opened.push(id), onAnalyzeJob: job => analyses.push(job.sourceSnapshotId!) });
  await click("查找正在招聘的公司");
  assert.equal(dom.document.querySelectorAll(".ard-save-job").length, 1, "unverified leads cannot be bookmarked");
  await click("收录这个岗位");
  assert.equal(readOpportunityLibrary().library.jobs.length, 0);
  await click("收藏到机会库");
  const { library } = readOpportunityLibrary();
  assert.equal(library.jobs.length, 1);
  const [saved] = library.jobs;
  assert.equal(saved!.sourceJobId, receipt.jobIds[0]);
  assert.equal(saved!.description, sample.candidates[0]!.description);
  assert.equal(saved!.application.stage, "saved");
  assert.equal(saved!.lastVerifiedAt, sample.observedAt);
  assert.equal(analyses.length, 0);
  await click("查看收藏");
  assert.deepEqual(opened, [saved!.id]);
  await click("收录并匹配 JD");
  assert.deepEqual(analyses, ["snap-1"]);
  const annotated = updateApplication(library, saved!.id, { stage: "saved", notes: "other tab kept note" });
  await React.act(async () => {
    saveOpportunityLibrary(setOpportunityStarred(annotated, saved!.id, false));
    emitShellEvent("betterme:opportunities-updated");
  });
  await click("重新收藏");
  const current = readOpportunityLibrary().library;
  assert.equal(current.jobs.length, 1);
  assert.equal(current.jobs[0]!.id, saved!.id);
  assert.equal(current.jobs[0]!.application.notes, "other tab kept note");
  assert.equal(current.jobs[0]!.unstarredAt, undefined);
  assert.equal(imports, 1);
  assert.equal(indexed, 1);
});

test("a failed local save preserves the original data and retries the bookmark without another import", async () => {
  let imports = 0;
  mock.method(globalThis, "fetch", async (url: URL) => {
    if (!url.pathname.endsWith("/import")) return envelope(sample);
    imports++;
    return envelope(receipt);
  });
  dom.localStorage.setItem(OPPORTUNITY_STORAGE_KEY, "invalid fixture");
  await render({ onOpenOpportunity() {} });
  await click("查找正在招聘的公司");
  await click("收藏到机会库");
  assert.match(dom.document.querySelector('[role="alert"]')!.textContent!, /已收录，收藏未完成/);
  assert.equal(dom.localStorage.getItem(OPPORTUNITY_STORAGE_KEY), "invalid fixture");
  dom.localStorage.removeItem(OPPORTUNITY_STORAGE_KEY);
  await click("收藏到机会库");
  assert.equal(readOpportunityLibrary().library.jobs.length, 1);
  assert.equal(imports, 1);
  assert.ok(button("查看收藏"));
});

test("an ambiguous posting receipt never binds a personal job or an analysis", async () => {
  const rejected = { ...receipt, jobIds: ["job-one", "job-two"] };
  mock.method(globalThis, "fetch", async (url: URL) => envelope(url.pathname.endsWith("/import") ? rejected : sample));
  let actions = 0;
  await render({ onOpenOpportunity() { actions++; }, onAnalyzeJob() { actions++; } });
  await click("查找正在招聘的公司");
  await click("收藏到机会库");
  assert.match(dom.document.querySelector('[role="alert"]')!.textContent!, /无法确定唯一岗位/);
  await click("收录并匹配 JD");
  assert.equal(actions, 0);
  assert.equal(readOpportunityLibrary().library.jobs.length, 0);
});

test("late import after an account change cannot write, navigate or report a saved job", async () => {
  const pending = Promise.withResolvers<Response>();
  let imports = 0, callbacks = 0;
  mock.method(globalThis, "fetch", async (url: URL) => {
    if (!url.pathname.endsWith("/import")) return envelope(sample);
    imports++;
    return pending.promise;
  });
  const identity = { id: crypto.randomUUID(), username: "alpha", displayName: "A" };
  activatePrincipal(identity);
  await render({ onOpenOpportunity() { callbacks++; }, onCollected() { callbacks++; } });
  await click("查找正在招聘的公司");
  await React.act(async () => {
    const save = button("收藏到机会库");
    save.click();
    save.click();
  });
  assert.equal(imports, 1);
  await React.act(async () => {
    activatePrincipal({ id: crypto.randomUUID(), username: "beta", displayName: "B" });
    pending.resolve(envelope(receipt));
  });
  assert.match(dom.document.body.textContent!, /账号已切换/);
  assert.equal(readOpportunityLibrary().library.jobs.length, 0);
  await React.act(async () => activatePrincipal(identity));
  assert.equal(readOpportunityLibrary().library.jobs.length, 0);
  assert.equal(callbacks, 0);
});
