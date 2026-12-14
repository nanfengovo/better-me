import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import test, { after, afterEach } from "node:test";
import { Window, type HTMLButtonElement } from "happy-dom";
import { formatAtlasPublication, getAtlasSourceBadge, getDefaultAtlasPresentationConfig, type AtlasListingPresentation } from "../src/components/atlas/presentation.ts";
import {
  addOpportunity, commandOpportunityDelivery, emptyOpportunityLibrary, exportOpportunityJson, OPPORTUNITY_STORAGE_KEY,
  prepareOpportunityDelivery, readOpportunityLibrary, recordDirectInterview, recordOpportunityMaterial, saveOpportunityLibrary, updateApplication, updateOpportunity, type OpportunityInput,
} from "../src/lib/opportunities.ts";
import { rememberMaterial } from "../src/lib/job-journey.ts";
import { activatePrincipal, privateStorage } from "../src/lib/identity.ts";
import { listInterviewNotes, openInterviewNotes } from "../src/lib/interview-notes.ts";
import { inventoryDigest } from "@better-me/agent-contracts";
import { emitShellEvent } from "../src/lib/shell-bus.ts";
import type { JdProvenance } from "../src/lib/jd-source.ts";

const hooks = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : nextLoad(url, context);
} });
const dom = new Window({ url: "http://source-badges-fixture.invalid" });
const React = await import("react");
const { createElement: h, act } = React;
const globals = { window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), CustomEvent: dom.CustomEvent,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog.tsx");
const { SourcePublicationBadges, AtlasListingBadges } = await import("../src/components/atlas/JobSourceBadges.tsx");
const { OpportunityWorkspace } = await import("../src/components/OpportunityWorkspace.tsx");
const { InterviewNotes } = await import("../src/components/InterviewNotes.tsx");
const { JdMatchModal } = await import("../src/components/JdMatchModal.tsx");
let root: ReturnType<typeof createRoot> | undefined;
const NOW = "2026-10-18T12:00:00.000Z";
async function mount(child: React.ReactNode, locale: "zh" | "en" = "zh") {
  if (!root) { dom.document.body.innerHTML = "<main></main>"; root = createRoot(dom.document.querySelector("main")! as unknown as Element); }
  await act(async () => { root!.render(h(UiPreferencesProvider, { initialPreferences: { locale, theme: "light" }, children: h(ConfirmationProvider, { children: child }) })); });
}
const noAction = () => {};
type WorkspaceProps = Parameters<typeof OpportunityWorkspace>[0];
function workspace(seed?: WorkspaceProps["seed"], overrides?: Partial<WorkspaceProps>) {
  return h(OpportunityWorkspace, { seed, onSeedConsumed: noAction, onOpenJd: noAction, onOpenNetworkSettings: noAction,
    onAnalyze: noAction, onCreateResume: noAction, linkedResumeNames: {}, getCurrentResumeMaterial: () => { throw new Error("Not part of this fixture"); }, ...overrides });
}
function fixture(inputs: OpportunityInput[]) {
  let library = emptyOpportunityLibrary();
  for (const input of inputs) library = addOpportunity(library, input, NOW).library;
  dom.localStorage.setItem(OPPORTUNITY_STORAGE_KEY, exportOpportunityJson(library));
}
function listing(id: string, publishedAt?: string): AtlasListingPresentation {
  return { listingId: `listing-${id}`, sourceId: id, label: id, url: `https://jobs.example.invalid/${id}`,
    badge: getAtlasSourceBadge({ sourceId: id }), publication: formatAtlasPublication({ publishedAt }, { now: NOW }) };
}
function label(name: string) {
  const result = [...dom.document.querySelectorAll("label")].find((node) => node.firstChild?.textContent === name);
  assert.ok(result, `Missing form label ${name}`); return result;
}
async function clickJobButton(name: string, scope = ".opportunity-dialog") {
  const button = [...dom.document.querySelectorAll<HTMLButtonElement>(`${scope} button`)].find(item => item.textContent?.trim() === name);
  assert.ok(button, `Missing ${name}`);
  assert.equal(button.disabled, false, name);
  await act(async () => { button.click(); });
}
async function enterJobField(name: string, value: string) {
  const field = label(name).querySelector("input,textarea")!;
  const prototype = field.tagName === "TEXTAREA" ? dom.HTMLTextAreaElement.prototype : dom.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new dom.Event("input", { bubbles: true }));
    field.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
}
async function chooseJobOption(name: string, value: string) {
  const field = label(name).querySelector("select")!;
  await act(async () => {
    field.value = value;
    field.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; activatePrincipal(undefined); dom.localStorage.clear(); });
after(() => {
  hooks.deregister(); dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
});

test("source and publication badges apply separately configured colors and semantic exact times", async () => {
  const config = getDefaultAtlasPresentationConfig();
  config.sourceRules.unshift({ id: "custom", sourceIds: ["my-board"], colors: { foreground: "#112233", background: "#EEDDCC", border: "#AABBCC" } });
  config.publicationColors.fresh = { foreground: "#334455", background: "#DDEEFF", border: "#BBCCDD" };
  await mount(h(SourcePublicationBadges, { sourceLabel: "My board", sourceId: "my-board", publishedAt: "2026-10-18T10:00:00Z", now: NOW, config }));
  const source = dom.document.querySelector(".job-source-badge")!, publication = dom.document.querySelector(".job-publication-badge")!;
  assert.ok(source.getAttribute("style")!.includes("#112233"));
  assert.ok(source.getAttribute("style")!.toLowerCase().includes("#eeddcc"));
  assert.ok(publication.getAttribute("style")!.includes("#334455"));
  assert.equal(publication.tagName, "TIME"); assert.equal(publication.getAttribute("datetime"), "2026-10-18T10:00:00Z");
  assert.equal(publication.textContent, "2 小时前发布"); assert.ok(publication.getAttribute("title")!.includes("Asia/Shanghai"));
  assert.equal(dom.document.querySelector("a"), null);
});

test("unknown, raw, old and future publication facts stay distinct, and text is escaped", async () => {
  await mount(h("div", null,
    h(SourcePublicationBadges, { sourceLabel: "Unknown", now: NOW }),
    h(SourcePublicationBadges, { sourceLabel: "Raw", publishedRaw: "<b>3天前</b>", now: NOW }),
    h(SourcePublicationBadges, { sourceLabel: "Old", publishedAt: "2026-09-18T12:00:00Z", now: NOW }),
    h(SourcePublicationBadges, { sourceLabel: "Future", publishedRaw: "2026-10-19", now: NOW })));
  const badges = [...dom.document.querySelectorAll(".job-publication-badge")];
  assert.deepEqual(badges.map((badge) => badge.getAttribute("data-publication-status")), ["unknown", "unknown", "older", "review"]);
  assert.equal(badges[0]!.textContent, "发布时间未知"); assert.equal(badges[0]!.tagName, "SPAN");
  assert.equal(badges[1]!.textContent, "发布时间原文：<b>3天前</b>"); assert.equal(badges[1]!.querySelector("b"), null);
  assert.equal(badges[2]!.textContent, "2026-09-18 发布"); assert.ok(badges[3]!.textContent!.includes("未来日期"));
  assert.equal(badges[3]!.getAttribute("datetime"), "2026-10-19");
});

test("linked source badges allow HTTP URLs without credentials and reject executable or credential URLs", async () => {
  const urls = ["https://jobs.example.invalid/42", "javascript:alert(1)", "https://user:secret@example.invalid/jobs", "data:text/html,bad"];
  await mount(h("div", null, ...urls.map((sourceUrl, index) => h(SourcePublicationBadges, { key: sourceUrl, sourceLabel: `Source ${index}`, sourceUrl, link: true, now: NOW }))));
  const anchors = dom.document.querySelectorAll("a");
  assert.equal(anchors.length, 1); assert.equal(anchors[0]!.getAttribute("href"), urls[0]);
  assert.equal(anchors[0]!.getAttribute("target"), "_blank"); assert.equal(anchors[0]!.getAttribute("rel"), "noopener noreferrer");
});

test("multiple listings retain separate colors, publication dates and links, with finite style values", async () => {
  const presentations = [listing("boss", "2026-10-18T10:00:00Z"), listing("linkedin", "2026-08-01T00:00:00Z")];
  presentations.push({ ...listing("unknown"), label: "Untrusted", badge: { ...getAtlasSourceBadge({ sourceId: "unknown" }), foreground: "url(https://example.invalid/pixel)" } });
  await mount(h(AtlasListingBadges, { presentations, link: true }));
  const rows = [...dom.document.querySelectorAll(".job-source-publication")];
  assert.equal(rows.length, 3);
  assert.equal(rows[0]!.querySelector("time")!.textContent, "2 小时前发布");
  assert.equal(rows[1]!.querySelector("time")!.textContent, "2026-08-01 发布");
  assert.equal(rows[2]!.querySelector(".job-publication-badge")!.textContent, "发布时间未知");
  assert.notEqual(rows[0]!.querySelector("a")!.getAttribute("style"), rows[1]!.querySelector("a")!.getAttribute("style"));
  assert.ok(!rows[2]!.querySelector("a")!.getAttribute("style")!.includes("url("));
});

test("English workspace preferences also localize publication uncertainty and dates", async () => {
  await mount(h("div", null, h(SourcePublicationBadges, { sourceLabel: "Company careers", now: NOW }),
    h(SourcePublicationBadges, { sourceLabel: "Company careers", publishedAt: "2026-08-01T00:00:00Z", now: NOW })), "en");
  assert.equal(dom.document.querySelector(".job-publication-badge")!.textContent, "Publication time unknown");
  assert.ok(dom.document.body.textContent.includes("Published 2026-08-01"));
});

test("legacy workspace list, board and details share source badges while collection/update/verification stay separate", async () => {
  fixture([{ company: "Synthetic employer", title: "Synthetic engineer", sourcePlatform: "BOSS直聘", sourceUrl: "https://www.zhipin.com/job_detail/42.html", sourcePublishedAt: "2000-01-01T00:00:00Z", sourceUpdatedAt: "2026-10-17T00:00:00Z", lastVerifiedAt: "2026-10-18T10:00:00Z", lastVerificationMethod: "manual" },
    { company: "Unknown date employer", title: "No publication disclosed", sourcePlatform: "猎聘", sourceUpdatedAt: NOW, lastVerifiedAt: NOW }]);
  await mount(workspace());
  assert.equal(dom.document.querySelectorAll(".opportunity-list .job-source-badge").length, 2);
  const rows = [...dom.document.querySelectorAll(".opportunity-row")];
  const known = rows.find((row) => row.textContent!.includes("Synthetic engineer"))!;
  const unknown = rows.find((row) => row.textContent!.includes("No publication disclosed"))!;
  assert.equal(known.querySelector(".job-publication-badge")!.textContent, "2000-01-01 发布");
  assert.equal(unknown.querySelector(".job-publication-badge")!.textContent, "发布时间未知");
  assert.equal(known.querySelector("button a"), null);
  await act(async () => { known.querySelector("button")!.click(); });
  assert.equal(dom.document.querySelector(".opportunity-detail .job-source-badge")!.tagName, "A");
  const facts = dom.document.querySelector(".opportunity-provenance")!.textContent!;
  for (const text of ["平台刷新时间", "首次发现时间", "本次采集时间", "最近核验时间与方式", "2026-10-17", "人工记录"]) assert.ok(facts.includes(text), text);
  await act(async () => { dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭岗位详情"]')!.click(); dom.document.querySelector<HTMLButtonElement>('[aria-label="投递看板"]')!.click(); });
  assert.equal(dom.document.querySelectorAll(".opportunity-board .job-source-badge").length, 2);
});

test("workspace preserves an applied job and its reminder across unsave, reload, filter, restore and delete confirmation", async () => {
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), { company: "合成公司", title: "后端工程师" }, NOW);
  const applied = updateApplication(library, job.id, { stage: "applied", nextActionAt: NOW, nextAction: "跟进面试" }, { submittedConfirmed: true, now: NOW });
  dom.localStorage.setItem(OPPORTUNITY_STORAGE_KEY, exportOpportunityJson(applied));
  const click = async (selector: string, label?: string) => {
    const button = [...dom.document.querySelectorAll<HTMLButtonElement>(selector)].find(item => !label || item.textContent === label);
    assert.ok(button, `Missing ${selector} ${label ?? ""}`);
    await act(async () => { button.click(); });
  };
  const filter = async (status: string) => {
    await click('[aria-label="筛选收藏状态"]');
    await click('button[role="option"]', status);
  };
  await mount(workspace());
  await filter("已收藏");
  await click(".opportunity-card-remove-front", "取消收藏");
  assert.equal(dom.document.querySelector(".confirmation-dialog"), null);
  assert.equal(dom.document.querySelector(".opportunity-row"), null);
  assert.ok(dom.document.querySelector(".application-queue-item")?.textContent?.includes("跟进面试"));
  const saved = readOpportunityLibrary().library.jobs[0]!;
  assert.ok(saved.unstarredAt);
  assert.deepEqual(saved.application, applied.jobs[0]!.application);

  await act(async () => root!.unmount());
  root = undefined;
  await mount(workspace());
  await filter("已取消收藏");
  await click(".opportunity-row-main");
  await click(".opportunity-detail-actions button", "恢复收藏");
  assert.equal(readOpportunityLibrary().library.jobs[0]!.unstarredAt, undefined);
  assert.deepEqual(readOpportunityLibrary().library.jobs[0]!.application, saved.application);
  await click(".opportunity-detail button", "永久删除岗位记录");
  const prompt = dom.document.querySelector("#confirmation-message")!.textContent!;
  assert.match(prompt, /合成公司 · 后端工程师/);
  assert.match(prompt, /2 条阶段记录/);
  assert.match(prompt, /1 项跟进提醒/);
  await click(".confirmation-dialog button", "取消");
  assert.equal(readOpportunityLibrary().library.jobs[0]!.id, job.id);
  await click(".opportunity-detail button", "永久删除岗位记录");
  await click(".confirmation-dialog button.danger", "永久删除");
  assert.equal(readOpportunityLibrary().library.jobs.length, 0);
  assert.equal(dom.document.querySelector(".application-queue-item"), null);
});

test("manual short form saves and prepares the exact JD once, with the dialog closed before handoff", async () => {
  const calls: Parameters<NonNullable<WorkspaceProps["onPrepare"]>>[] = [];
  await mount(workspace(null, { onPrepare(...args) {
    assert.ok(!dom.document.querySelector(".opportunity-dialog[open]"));
    calls.push(args);
  } }));
  await clickJobButton("收藏岗位", ".opportunity-workspace");
  const labels = [...dom.document.querySelectorAll(".opportunity-form label")].filter(item => !item.closest("details"));
  assert.equal(labels.length, 4);
  await enterJobField("公司名称", "合成企业");
  await enterJobField("岗位名称", "后端工程师");
  await enterJobField("岗位正文 / JD", "Maintain the gateway.");
  await clickJobButton("收藏并准备简历");
  const saved = readOpportunityLibrary().library;
  assert.equal(saved.revision, 1);
  assert.equal(calls.length, 1, JSON.stringify({ snapshot: saved.jobs[0]?.jdSnapshots?.length, error: dom.document.querySelector(".opportunity-form-error")?.textContent }));
  assert.equal(calls[0]![0].id, saved.jobs[0]!.id);
  assert.equal(calls[0]![1], "Maintain the gateway.");
  assert.equal(calls[0]![2], saved.jobs[0]!.jdSnapshots![0]!.id);
  await act(async () => { dom.document.querySelector<HTMLButtonElement>(".opportunity-row-main")!.click(); });
  await clickJobButton("准备简历");
  assert.equal(calls[1]![2], calls[0]![2]);
  assert.equal(readOpportunityLibrary().library.revision, 1, "same JD reuses its snapshot");
});

test("map and advisor saves open one personal record, compare changed text and resume using the confirmed version", async () => {
  const seed = { token: "from-map", company: "合成公司", title: "网关工程师", sourceUrl: "https://careers.example.invalid/jobs/42", description: "Original JD", collectedAt: NOW };
  const calls: Parameters<NonNullable<WorkspaceProps["onPrepare"]>>[] = [];
  const options: Partial<WorkspaceProps> = {
    onPrepare(...args) { calls.push(args); }, hasPreparation: () => true,
    renderResumeActions: job => h("span", { "data-version-for": job.id }, "查看岗位版"),
  };
  await mount(workspace(seed, options));
  assert.ok(!dom.document.querySelector(".opportunity-form"), dom.document.querySelector(".opportunity-form-error")?.textContent ?? "unexpected draft");
  const first = readOpportunityLibrary().library.jobs[0]!;
  assert.equal(first.collectedAt, NOW);
  assert.ok(dom.document.querySelector(`[data-version-for="${first.id}"]`));
  await mount(workspace({ ...seed, token: "from-advisor", description: "Revised JD" }, options));
  const prior = readOpportunityLibrary().library;
  assert.equal(prior.jobs.length, 1);
  assert.equal(prior.jobs[0]!.description, "Original JD");
  assert.equal(dom.document.querySelector(".opportunity-duplicate summary")!.textContent, "核对新 JD");
  await act(async () => { dom.document.querySelector(".opportunity-duplicate")!.querySelector("summary")!.click(); });
  await clickJobButton("保存新版 JD");
  const updated = readOpportunityLibrary().library.jobs[0]!;
  assert.equal(updated.id, first.id);
  assert.deepEqual(updated.jdSnapshots!.map(row => row.description), ["Original JD", "Revised JD"]);
  await clickJobButton("继续准备");
  assert.equal(calls[0]![1], "Revised JD");
  assert.equal(calls[0]![2], updated.jdSnapshots![1]!.id);
});

test("incoming saves and follow-up navigation wait until editing finishes, with focus restored to the selected job", async () => {
  const mapJob = { token: "deferred", company: "Cloud", title: "Data engineer", description: "Build pipelines." };
  let consumed = 0;
  const options = { onSeedConsumed: () => { consumed++; } };
  await mount(workspace(null, options));
  await clickJobButton("收藏岗位", ".opportunity-workspace");
  await enterJobField("公司名称", "Draft");
  await enterJobField("岗位名称", "Infra engineer");
  await mount(workspace(mapJob, options));
  assert.equal(consumed, 0);
  assert.equal(label("公司名称").querySelector("input")!.value, "Draft");
  await clickJobButton("保存岗位");
  assert.equal(consumed, 1);
  const saved = readOpportunityLibrary().library;
  assert.equal(saved.jobs.length, 2);
  assert.equal(dom.document.querySelector("#opportunity-dialog-title")!.textContent, "Data engineer");
  assert.equal(dom.document.activeElement?.id, "opportunity-dialog-title");
  const draft = saved.jobs.find(item => item.company === "Draft")!;
  await clickJobButton("编辑信息");
  let focusConsumed = 0;
  await mount(workspace(null, { focusOpportunityId: draft.id, onFocusOpportunityConsumed: () => { focusConsumed++; } }));
  assert.equal(focusConsumed, 0);
  await clickJobButton("取消");
  assert.equal(focusConsumed, 1);
  assert.equal(dom.document.querySelector("#opportunity-dialog-title")!.textContent, draft.title);
});

test("duplicate manual entries retain all draft fields and the original JD", async () => {
  const sourceUrl = "https://careers.example.invalid/jobs/42";
  fixture([{ company: "Original", title: "Role", sourceUrl, description: "Original JD" }]);
  await mount(workspace());
  await clickJobButton("收藏岗位", ".opportunity-workspace");
  await enterJobField("公司名称", "Draft company");
  await enterJobField("岗位名称", "New role");
  await enterJobField("详情来源链接", sourceUrl);
  await enterJobField("岗位正文 / JD", "New role description");
  await clickJobButton("保存岗位");
  await clickJobButton("返回刚才的草稿");
  assert.equal(label("公司名称").querySelector("input")!.value, "Draft company");
  assert.equal(label("岗位正文 / JD").querySelector("textarea")!.value, "New role description");
  assert.equal(readOpportunityLibrary().library.jobs[0]!.description, "Original JD");
});

test("missing and overlong JDs require an explicit choice, preserve the full snapshot and pass only the quoted range", async () => {
  const calls: Parameters<NonNullable<WorkspaceProps["onPrepare"]>>[] = [];
  const options: Partial<WorkspaceProps> = { onPrepare(...args) { calls.push(args); } };
  await mount(workspace({ token: "empty", title: "Empty", company: "One", description: "" }, options));
  await clickJobButton("补充 JD");
  assert.equal(dom.document.activeElement?.tagName, "TEXTAREA");
  await clickJobButton("取消");
  const full = "x".repeat(64000) + "Required: Java";
  await mount(workspace({ token: "long", title: "Long", company: "Two", description: full }, options));
  await clickJobButton("选择 JD 范围");
  await enterJobField("起始位置", "1");
  await enterJobField("结束位置", "64001");
  assert.equal(dom.document.querySelector<HTMLButtonElement>(".opportunity-range button")!.disabled, true);
  assert.equal(calls.length, 0);
  await enterJobField("起始位置", "64001");
  await enterJobField("结束位置", String(full.length));
  await clickJobButton("用选段准备简历");
  assert.equal(calls[0]![1], "Required: Java");
  assert.equal(calls[0]![0].description, full);
  assert.equal(readOpportunityLibrary().library.jobs[0]!.jdSnapshots![0]!.description, full);
});

test("applied stage and record button share a single confirmation, material history and invitation handoff", async () => {
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), { company: "合成公司", title: "Operations", description: "Maintain the gateway." }, NOW);
  const withPlan = updateApplication(library, job.id, { stage: "preparing", nextActionAt: NOW, nextAction: "下周询问" }, { now: NOW });
  const saved = recordOpportunityMaterial(withPlan, job.id, { resumeViewId: "v1", resumeName: "Gateway EN", resumeUpdatedAt: NOW, locale: "en", markdown: "# Gateway" }, NOW);
  const material = saved.jobs[0]!.materials[0]!;
  rememberMaterial(job.id, material.id);
  dom.localStorage.setItem(OPPORTUNITY_STORAGE_KEY, exportOpportunityJson(saved));
  const options = { focusOpportunityId: job.id, renderInterviewNotes: () => h("span", { id: "interview-handoff" }, "打开面试笔记") };
  await mount(workspace(null, options));
  await mount(workspace(null, { ...options, focusOpportunityId: null }));
  await chooseJobOption("投递阶段", "applied");
  assert.ok(dom.document.querySelector("[data-submission-form]"));
  assert.equal(readOpportunityLibrary().library.jobs[0]!.application.stage, "preparing");
  assert.equal(label("投递材料").querySelector("select")!.value, material.id);
  await enterJobField("实际投递时间", "2025-01-03T11:19");
  const lateMaterial = dom.document.querySelector("[data-submission-form] .activity-check")!;
  assert.match(lateMaterial.textContent!, /确认是当时使用的同一份材料/);
  await act(async () => lateMaterial.querySelector("input")!.click());
  await enterJobField("投递渠道", "内推");
  await clickJobButton("确认已投递");
  const submitted = readOpportunityLibrary().library;
  assert.equal(submitted.revision, 1);
  const application = submitted.jobs[0]!.application.applications![0]!;
  assert.equal(application.materialId, material.id);
  assert.equal(application.sameFileConfirmed, true);
  assert.equal(application.jdBasis, "unknown");
  assert.equal(application.occurredAt, new Date("2025-01-03T11:19").toISOString());
  assert.equal(submitted.jobs[0]!.application.stage, "applied");
  assert.ok(dom.document.querySelector(`[data-application-id="${application.id}"]`)?.textContent?.includes("# Gateway"));
  assert.ok(!dom.document.querySelector(".confirmation-dialog"));
  await clickJobButton("再次投递");
  await enterJobField("实际投递时间", "2025-01-04T11:19");
  await chooseJobOption("投递材料", "external");
  await clickJobButton("确认已投递");
  assert.equal(readOpportunityLibrary().library.jobs[0]!.application.applications!.length, 2);
  await clickJobButton("记录面试邀约");
  await chooseJobOption("关联投递", application.id);
  await enterJobField("面试轮次", "技术一面");
  await enterJobField("收到邀约时间", "2025-01-05T08:30");
  await enterJobField("面试时区", "America/New_York");
  await enterJobField("面试时间", "2027-01-07T10:00");
  await enterJobField("邀约渠道", "邮件");
  await enterJobField("邀约备注", "准备系统设计");
  await act(async () => { dom.document.querySelectorAll("[data-invitation-form] input[type=checkbox]")[1]!.dispatchEvent(new dom.MouseEvent("click", { bubbles: true })); });
  await clickJobButton("保存面试邀约");
  const updated = readOpportunityLibrary().library.jobs[0]!.application;
  assert.equal(updated.stage, "interview");
  assert.equal(updated.nextActionAt, undefined);
  assert.equal(updated.communications.length, 1);
  const interview = updated.interviews![0]!;
  assert.equal(interview.scheduledAt, "2027-01-07T15:00:00.000Z");
  assert.equal(interview.applicationId, application.id);
  assert.ok(dom.document.querySelector("[data-opportunity-section=review] #interview-handoff"));
  await mount(workspace(null, { ...options, focusAction: { section: "interview", itemId: interview.id } }));
  assert.equal(dom.document.activeElement?.getAttribute("data-interview-id"), interview.id);
  await clickJobButton("更新面试安排");
  await chooseJobOption("更新本轮", "schedule");
  assert.equal(label("面试时间").querySelector("input")!.value, "2027-01-07T10:00");
  await enterJobField("面试时间", "2027-01-09T15:00");
  await clickJobButton("保存安排");
  const rescheduled = readOpportunityLibrary().library.jobs[0]!.application.interviews!;
  assert.equal(rescheduled.length, 1);
  assert.equal(rescheduled[0]!.id, interview.id);
  assert.equal(rescheduled[0]!.scheduledAt, "2027-01-09T20:00:00.000Z");
  await clickJobButton("更新面试安排");
  await chooseJobOption("更新本轮", "cancel");
  await clickJobButton("确认取消面试");
  assert.equal(readOpportunityLibrary().library.jobs[0]!.application.interviews![0]!.state, "cancelled");
});

test("manual unknown outcome remains unsubmitted through reload and verifies the same attempt", async () => {
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), { company: "Synthetic", title: "Engineer", description: "Write tests.", sourceUrl: "https://example.invalid/jobs/18" }, NOW);
  dom.localStorage.setItem(OPPORTUNITY_STORAGE_KEY, exportOpportunityJson(library));
  await mount(workspace(null, { focusOpportunityId: job.id }));
  await mount(workspace());
  await clickJobButton("记录投递");
  await enterJobField("投递渠道", "官网");
  await chooseJobOption("投递材料", "external");
  await enterJobField("实际投递时间", "2025-01-04T10:39");
  await clickJobButton("结果待核实");
  const uncertain = readOpportunityLibrary().library.jobs[0]!.application;
  assert.equal(uncertain.stage, "saved");
  assert.equal(uncertain.submittedAt, undefined);
  const attempt = uncertain.pendingSubmissions![0]!;
  await act(async () => root!.unmount());
  root = undefined;
  await mount(workspace(null, { focusOpportunityId: job.id, focusAction: { section: "delivery", itemId: attempt.id },
    renderResumeActions: (_job, _pin, applicationPending) => h("span", { "data-application-pending": String(applicationPending) }, "预览和导出"),
  }));
  assert.ok(dom.document.querySelector('[data-application-pending="true"]'));
  assert.equal(dom.document.activeElement?.getAttribute("data-application-id"), attempt.id);
  assert.ok(!dom.document.querySelector(".opportunity-detail-actions a"));
  await mount(workspace());
  await clickJobButton("核实投递结果");
  assert.equal(label("实际投递时间").querySelector("input")!.value, "2025-01-04T10:39");
  await clickJobButton("确认已投递");
  const confirmed = readOpportunityLibrary().library.jobs[0]!.application;
  assert.equal(confirmed.pendingSubmissions!.length, 0);
  assert.equal(confirmed.applications![0]!.id, attempt.id);
  assert.equal(confirmed.applications![0]!.materialId, undefined);
  assert.equal(confirmed.stage, "applied");
});

test("pending domestic application opens its exact action card, then one confirmed receipt records the submission", async () => {
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), { company: "Demo", title: "工程师", description: "负责验证", sourceUrl: "https://www.zhipin.com/job_detail/synthetic.html" }, NOW);
  const source = recordOpportunityMaterial(library, job.id, { resumeViewId: "r1", resumeName: "复核版", resumeUpdatedAt: NOW, locale: "zh", markdown: "材料原文" }, NOW);
  const materialId = source.jobs[0]!.materials[0]!.id;
  const draft = prepareOpportunityDelivery(source, job.id, { platform: "boss", action: "application", account: "合成账号", recipient: "HR", materialId, onlineResume: "版本一", attachments: "无", message: "" }, NOW);
  const planId = draft.jobs[0]!.deliveryPlans![0]!.id;
  const ready = commandOpportunityDelivery(draft, job.id, planId, { kind: "review", confirmed: true }, NOW);
  const pending = commandOpportunityDelivery(ready, job.id, planId, { kind: "handoff" }, NOW);
  dom.localStorage.setItem(OPPORTUNITY_STORAGE_KEY, exportOpportunityJson(pending));
  await mount(workspace(null, { focusOpportunityId: job.id, focusAction: { section: "delivery", itemId: planId },
    renderResumeActions: (_job, _pin, applicationPending) => h("span", { "data-application-pending": String(applicationPending) }, "预览和导出"),
  }));
  assert.ok(dom.document.querySelector('[data-application-pending="true"]'));
  assert.ok(dom.document.querySelector("[data-delivery-assistant][open]"));
  assert.equal(dom.document.activeElement?.getAttribute("data-delivery-plan-id"), planId);
  assert.ok(!dom.document.querySelector(".delivery-card a"));
  await mount(workspace());
  await clickJobButton("记录实际结果");
  await chooseJobOption("实际结果", "confirmed");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  await enterJobField(`实际发生 / 核实时间（${zone}）`, "2026-10-19T13:40");
  await enterJobField("最小回执说明", "已在平台记录核对");
  await clickJobButton("确认已投递");
  const saved = readOpportunityLibrary().library;
  assert.equal(saved.revision, 1);
  assert.equal(saved.jobs[0]!.application.stage, "applied");
  assert.equal(saved.jobs[0]!.application.applications![0]!.deliveryPlanId, planId);
  assert.equal(saved.jobs[0]!.application.applications![0]!.materialId, materialId);
});

test("offline interview notes: direct round, two distinct claims, draft recovery, review target and concurrent change", async () => {
  activatePrincipal({ id: "00000000-0000-4000-8000-000000000033", username: "test", displayName: "Synthetic" });
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), { company: "合成企业", title: "网关工程师", description: "网关与缓存" }, NOW);
  privateStorage.setItem(OPPORTUNITY_STORAGE_KEY, exportOpportunityJson(library));
  const workspaceKey = "careers-fixture";
  const claims = [{ id: "claim-a", text: "参与网关限流" }, { id: "claim-b", text: "编写缓存回放测试" }];
  const options: Partial<WorkspaceProps> = {
    workspaceKey, focusOpportunityId: job.id,
    renderInterviewNotes: target => target.application.interviews?.map(round => h(InterviewNotes, {
      key: round.id, workspaceKey, claims, round, job: target, materialLabel: "合成简历",
      renderAnalysis: note => h("button", { "data-analysis": note.revision }, "按需核对"),
    })),
  };
  await mount(workspace(null, options));
  await mount(workspace(null, { ...options, focusOpportunityId: null }));
  await clickJobButton("直接记面试");
  await enterJobField("面试轮次", "技术一面");
  await enterJobField("实际面试时间", "2025-01-03T11:19");
  await clickJobButton("保存轮次并记笔记");
  const saved = readOpportunityLibrary().library.jobs[0]!.application;
  assert.equal(saved.communications.length, 0);
  assert.equal(saved.interviews![0]!.kind, "direct");
  const interviewId = saved.interviews![0]!.id;
  const scope = { workspace: workspaceKey, jobId: job.id, interviewId };
  const row = (index: number) => dom.document.querySelectorAll("[data-interview-question-id]")[index]!;
  async function fill(index: number, question: string, answer: string, claim: string) {
    for (const [fieldIndex, value] of [question, answer, "补充设计取舍"].entries()) {
      const field = row(index).querySelectorAll("textarea")[fieldIndex]!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new dom.Event("input", { bubbles: true }));
      });
    }
    await act(async () => {
      const select = row(index).querySelector("select")!;
      select.value = claim;
      select.dispatchEvent(new dom.Event("change", { bubbles: true }));
    });
  }
  await fill(0, "限流怎么做？", "令牌桶", "claim-a");
  await clickJobButton("添加问题");
  await fill(1, "如何核对缓存？", "离线回放", "claim-b");
  assert.equal(listInterviewNotes(workspaceKey)[0]!.status, "draft");
  assert.ok(!dom.document.querySelector("[data-analysis]"));
  await act(async () => root!.unmount());
  root = undefined;
  await mount(workspace(null, options));
  await clickJobButton("继续记录");
  assert.equal(row(1).querySelectorAll("textarea")[1]!.value, "离线回放");
  await clickJobButton("保存面试笔记");
  const note = openInterviewNotes(scope).read()!;
  assert.equal(note.status, "committed");
  assert.equal(note.occurredAt, new Date("2025-01-03T11:19").toISOString());
  assert.deepEqual(note.questions.map(q => q.claimId), ["claim-a", "claim-b"]);
  assert.equal(note.questions[1]!.claimHash, inventoryDigest(claims[1]!.text));
  assert.ok(dom.document.querySelector("[data-analysis]"));
  assert.equal(dom.document.querySelectorAll("[data-question-practice]").length, 2);
  await act(async () => root!.unmount());
  root = undefined;
  await mount(workspace(null, { ...options, focusAction: { section: "review", itemId: note.questions[1]!.id } }));
  await act(async () => { await new Promise<void>(resolve => dom.requestAnimationFrame(() => resolve())); });
  assert.equal(dom.document.activeElement?.getAttribute("data-interview-question-id"), note.questions[1]!.id);
  await clickJobButton("编辑笔记");
  await enterJobField("我的回答", "本页新回答");
  const parallel = openInterviewNotes(scope);
  const base = parallel.read()!;
  await act(async () => { parallel.save({ ...base, questions: base.questions.map(q => ({ ...q, answer: "另一窗口回答" })) }, base.revision); });
  await enterJobField("我的回答", "保留这页输入");
  assert.equal(row(0).querySelectorAll("textarea")[1]!.value, "保留这页输入");
  assert.equal(openInterviewNotes(scope).read()!.questions[0]!.answer, "另一窗口回答");
  assert.match(dom.document.querySelector(".interview-note-error")!.textContent!, /另一窗口/);
  await clickJobButton("收起笔记");
  const next = parallel.read()!;
  await act(async () => { parallel.save({ ...next, questions: next.questions.map(q => ({ ...q, answer: "外部再次更新" })) }, next.revision); });
  await clickJobButton("继续记录");
  assert.equal(row(0).querySelectorAll("textarea")[1]!.value, "保留这页输入");
  assert.match(dom.document.querySelector(".interview-note-error")!.textContent!, /另一窗口/);
  assert.equal(openInterviewNotes(scope).read()!.questions[0]!.answer, "外部再次更新");
});

test("the job sheet protects a collapsed unsaved practice answer before closing", async () => {
  activatePrincipal({ id: crypto.randomUUID(), username: "test", displayName: "Synthetic" });
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), { company: "合成企业", title: "网关工程师" }, NOW);
  const round = { id: "technical", round: "技术面", occurredAt: NOW, timeZone: "UTC", confirmed: true };
  privateStorage.setItem(OPPORTUNITY_STORAGE_KEY, exportOpportunityJson(recordDirectInterview(library, job.id, round, NOW)));
  const workspaceKey = "protect-practice";
  const store = openInterviewNotes({ jobId: job.id, workspace: workspaceKey, interviewId: round.id });
  const note = store.save({ occurredAt: NOW, questions: [{ id: "q", question: "原题", answer: "首答", improve: "" }] }, 0, "committed");
  store.plan("q", { criterion: "补充依据", dueAt: NOW }, note.revision);
  await mount(workspace(null, { workspaceKey, focusOpportunityId: job.id,
    renderInterviewNotes: target => h(InterviewNotes, {
      workspaceKey, claims: [], round: target.application.interviews![0]!, job: target,
      materialLabel: "合成简历", renderAnalysis: () => null,
    }),
  }));
  await clickJobButton("查看笔记");
  await clickJobButton("记录练习");
  await enterJobField("本次回答", "未保存的补充内容");
  await clickJobButton("收起笔记");
  await act(async () => { dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭岗位详情"]')!.click(); });
  await clickJobButton("取消", ".confirmation-dialog");
  await clickJobButton("查看笔记");
  assert.equal(label("本次回答").querySelector("textarea")!.value, "未保存的补充内容");
});

test("job deletion checks notes in every document while deleting a note only removes the confirmed round in this document", async () => {
  activatePrincipal({ id: "00000000-0000-4000-8000-000000000033", username: "test", displayName: "Synthetic" });
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), { company: "合成企业", title: "网关工程师", description: "网关与缓存" }, NOW);
  const round = { id: "technical", round: "技术面", occurredAt: NOW, timeZone: "UTC", confirmed: true };
  privateStorage.setItem(OPPORTUNITY_STORAGE_KEY, exportOpportunityJson(recordDirectInterview(library, job.id, round, NOW)));
  const scope = { jobId: job.id, interviewId: round.id };
  for (const workspace of ["first", "other"]) {
    openInterviewNotes({ ...scope, workspace }).save({ occurredAt: NOW,
      questions: [{ id: "q", question: "原题", answer: workspace, improve: "" }] }, 0, workspace === "first" ? "committed" : "draft");
  }
  const options: Partial<WorkspaceProps> = {
    workspaceKey: "first", focusOpportunityId: job.id,
    renderInterviewNotes: target => h(InterviewNotes, {
      workspaceKey: "first", claims: [], round: target.application.interviews![0]!, job: target,
      materialLabel: "合成简历", renderAnalysis: () => null,
    }),
  };
  await mount(workspace(null, options));
  await clickJobButton("查看笔记");
  await act(async () => { dom.document.querySelector(".interview-note-manage")!.querySelector("summary")!.click(); });
  await clickJobButton("删除本轮笔记");
  await clickJobButton("取消", ".confirmation-dialog");
  assert.equal(listInterviewNotes("first").length, 1);
  await clickJobButton("删除本轮笔记");
  await clickJobButton("永久删除笔记", ".confirmation-dialog");
  assert.equal(listInterviewNotes("first").length, 0);
  assert.equal(listInterviewNotes("other")[0]!.questions[0]!.answer, "other");
  await clickJobButton("永久删除岗位记录");
  assert.match(dom.document.querySelector(".opportunity-form-error")!.textContent!, /对应文档/);
  assert.ok(!dom.document.querySelector(".confirmation-dialog"));
  assert.equal(readOpportunityLibrary().library.jobs.length, 1);
});

test("a same-window save refreshes a mounted library and preserves unsaved input, blocking concurrent edits only for the same record", async () => {
  await mount(workspace());
  const saveFromSearch = async (id: string) => {
    const added = addOpportunity(readOpportunityLibrary().library, {
      company: "合成企业", title: id, description: "岗位描述", sourcePlatform: "企业官网", sourceJobId: id,
    });
    await act(async () => { saveOpportunityLibrary(added.library); emitShellEvent("betterme:opportunities-updated"); });
    return added.job;
  };
  await saveFromSearch("search-A");
  assert.equal(dom.document.querySelector(".opportunity-title-text")!.textContent, "search-A");
  await act(async () => { dom.document.querySelector<HTMLButtonElement>(".opportunity-row-main")!.click(); });
  await clickJobButton("编辑信息");
  await enterJobField("岗位名称", "My unsaved title");
  await saveFromSearch("search-B");
  assert.equal(dom.document.querySelectorAll(".opportunity-title-text").length, 2);
  assert.equal(label("岗位名称").querySelector("input")!.value, "My unsaved title");
  await clickJobButton("保存岗位");
  const latest = readOpportunityLibrary().library;
  assert.equal(latest.jobs.length, 2);
  const original = latest.jobs.find(item => item.sourceJobId === "search-A")!;
  assert.equal(original.title, "My unsaved title");
  await clickJobButton("编辑信息");
  await enterJobField("岗位名称", "Keep this open");
  await act(async () => {
    saveOpportunityLibrary(updateOpportunity(latest, original.id, { title: "Concurrent title" }));
    emitShellEvent("betterme:opportunities-updated");
  });
  assert.equal(label("岗位名称").querySelector("input")!.value, "Keep this open");
  assert.ok(dom.document.querySelector<HTMLButtonElement>(".opportunity-form-footer button[type=submit]")!.disabled);
  assert.equal(readOpportunityLibrary().library.jobs.find(item => item.id === original.id)!.title, "Concurrent title");
});

test("map-to-opportunity seed preserves source publication precision and never substitutes collection time", async () => {
  const published = "2026-09-01T12:34:56.789Z";
  await mount(workspace({ token: "synthetic-seed", title: "Seed engineer", description: "Synthetic JD", sourcePlatform: "LinkedIn", sourcePublishedAt: published, sourcePublishedText: "Sep 1, 2026", collectedAt: NOW }));
  const company = label("公司名称").querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(company, "Synthetic employer");
    company.dispatchEvent(new dom.Event("input", { bubbles: true }));
    company.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
  await act(async () => { dom.document.querySelector("form.opportunity-form")!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true })); });
  const saved = readOpportunityLibrary().library.jobs[0];
  assert.ok(saved, dom.document.body.textContent);
  assert.equal(saved.sourcePublishedAt, published); assert.equal(saved.sourcePublishedText, "Sep 1, 2026"); assert.equal(saved.collectedAt, NOW);
});

test("date-only publication seeds retain raw precision without inventing a midnight timestamp", async () => {
  await mount(workspace({ token: "synthetic-date-seed", title: "Date-only engineer", description: "Synthetic JD", sourcePlatform: "Company careers", sourcePublishedText: "2026-10-18", collectedAt: NOW }));
  assert.equal(label("原始发布时间").querySelector("input")!.value, "");
  const company = label("公司名称").querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(company, "Synthetic employer");
    company.dispatchEvent(new dom.Event("input", { bubbles: true }));
    company.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
  await act(async () => { dom.document.querySelector("form.opportunity-form")!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true })); });
  const saved = readOpportunityLibrary().library.jobs[0]!;
  assert.equal(saved.sourcePublishedAt, undefined); assert.equal(saved.sourcePublishedText, "2026-10-18"); assert.equal(saved.collectedAt, NOW);
});

test("JD extraction review, confirmed text and save callback all retain original source publication", async () => {
  const sourcePublishedAt = "2000-01-01T12:34:56.789Z", sourceUrl = "https://www.linkedin.com/jobs/view/123";
  const originalFetch = globalThis.fetch;
  let saved: { text: string; provenance: JdProvenance | null } | undefined;
  const description = "Synthetic current job description with responsibilities and explicit requirements.";
  globalThis.fetch = async (url) => {
    assert.equal(url, "/api/jd/extract");
    return new Response(JSON.stringify({ text: description, method: "Synthetic JobPosting", provenance: { kind: "link", platform: "LinkedIn", url: sourceUrl, observedAt: NOW, sourcePublishedAt, sourcePublishedText: sourcePublishedAt } }), { headers: { "content-type": "application/json" } });
  };
  const button = (name: string) => {
    const found = [...dom.document.querySelectorAll("button")].find((node) => node.textContent?.trim() === name);
    assert.ok(found, `Missing button ${name}`); return found;
  };
  const flush = async (action: () => void) => { await act(async () => { action(); await nextTurn(); await nextTurn(); }); };
  try {
    await mount(h(JdMatchModal, { isOpen: true, onClose: noAction, onOpenConfig: noAction, onOpenNetworkSettings: noAction,
      resume: { locale: "zh", templateId: "zh-classic", profile: { displayName: "Synthetic candidate", links: [], targetRoles: [], traits: [] }, experiences: [] },
      llmConfig: { provider: "openai-compatible", baseUrl: "https://unused.example.invalid", apiKey: "", model: "fixture", temperature: 0.3 },
      onSaveOpportunity: (draft) => { saved = draft; } }));
    await flush(() => button("分享链接").click());
    await flush(() => {
      const field = dom.document.getElementById("jd-share")!;
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, sourceUrl);
      field.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => button("提取岗位正文").click());
    assert.equal(dom.document.querySelector(".job-publication-badge")!.getAttribute("datetime"), sourcePublishedAt);
    assert.equal(dom.document.querySelector(".job-source-badge")!.getAttribute("href"), sourceUrl);
    await flush(() => button("确认并使用正文").click());
    assert.equal(dom.document.querySelector(".job-publication-badge")!.getAttribute("datetime"), sourcePublishedAt);
    await flush(() => button("收藏到机会库").click());
    assert.ok(saved); assert.equal(saved.text, description); assert.equal(saved.provenance?.sourcePublishedAt, sourcePublishedAt);
    assert.equal(saved.provenance?.sourcePublishedText, sourcePublishedAt); assert.equal(saved.provenance?.observedAt, NOW);
  } finally { globalThis.fetch = originalFetch; }
});

test("opening JD analysis shows the selected initial source publication rather than an unrelated saved draft", async () => {
  dom.localStorage.setItem("betterme.jd-draft.v1", JSON.stringify({ text: "An unrelated old draft", shareInput: "", provenance: { kind: "link", platform: "BOSS直聘", url: "https://www.zhipin.com/job_detail/old.html", observedAt: NOW, sourcePublishedAt: "1999-01-01T00:00:00Z" } }));
  await mount(h(JdMatchModal, { isOpen: true, onClose: noAction, onOpenConfig: noAction, onOpenNetworkSettings: noAction,
    initialText: "The selected synthetic current job description with responsibilities and requirements.",
    initialSource: { title: "Selected engineer", platform: "Company careers", url: "https://careers.example.invalid/selected", observedAt: NOW, sourcePublishedText: "2000-01-01" },
    resume: { locale: "zh", templateId: "zh-classic", profile: { displayName: "Synthetic candidate", links: [], targetRoles: [], traits: [] }, experiences: [] },
    llmConfig: { provider: "openai-compatible", baseUrl: "https://unused.example.invalid", apiKey: "", model: "fixture", temperature: 0.3 } }));
  const badges = dom.document.querySelectorAll(".job-source-badges");
  assert.equal(badges.length, 1); assert.equal(badges[0]!.querySelector(".job-source-badge")!.textContent, "Company careers");
  assert.equal(badges[0]!.querySelector("time")!.getAttribute("datetime"), "2000-01-01");
  assert.equal(badges[0]!.querySelector("time")!.textContent, "2000-01-01 发布（仅日期）");
  assert.ok(!dom.document.body.textContent.includes("1999-01-01"));
});
