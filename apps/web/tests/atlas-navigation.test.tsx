import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach, beforeEach, mock } from "node:test";
import { Window, type HTMLButtonElement, type HTMLTextAreaElement } from "happy-dom";
import React, { act, createElement as h } from "react";
import { createDefaultResumeView, createDemoFactBase } from "@better-me/core";
import type { UseAppCareerOrchestrationParams } from "../src/app-shell/useAppCareerOrchestration";
import type { UseAppNavigationAndShortcutsParams } from "../src/app-shell/useAppNavigationAndShortcuts";
import type { JobSearchLaunch } from "../src/components/JobSearchConversation";

const hooks = registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : next(url, context);
} });
const dom = new Window({ url: "https://atlas-navigation.invalid" });
const { document } = dom;
const globals = {
  window: dom, document, navigator: dom.navigator, localStorage: dom.localStorage, React,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { createRoot } = await import("react-dom/client");
const { activatePrincipal } = await import("../src/lib/identity");
const { addOpportunity, emptyOpportunityLibrary, readOpportunityLibrary, saveOpportunityLibrary, setOpportunityStarred } = await import("../src/lib/opportunities");
const { useAppNavigationAndShortcuts } = await import("../src/app-shell/useAppNavigationAndShortcuts");
const { useAppCareerOrchestration } = await import("../src/app-shell/useAppCareerOrchestration");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog");
const { OpportunityWorkspace } = await import("../src/components/OpportunityWorkspace");
const { JobSearchConversation } = await import("../src/components/JobSearchConversation");
const noop = () => {};
const identity = { id: "00000000-0000-4000-8000-000000000123", username: "atlas-test", displayName: "test" };
let root: ReturnType<typeof createRoot>;
let requests = 0;
beforeEach(() => {
  requests = 0;
  mock.method(globalThis, "fetch", async () => { requests++; throw Error("Unexpected network request"); });
  activatePrincipal(identity);
  root = createRoot(document.body.appendChild(document.createElement("main")) as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  activatePrincipal(undefined);
  mock.restoreAll();
  document.body.replaceChildren();
  dom.localStorage.clear();
});
after(() => {
  hooks.deregister();
  void dom.happyDOM.abort();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const posting = {
  title: "支付工程师", company: "合成公司", description: "支付幂等与可靠性",
  sourcePlatform: "企业官网", sourceJobId: "public-18", sourceUrl: "https://example.invalid/jobs/18",
};
const atlasItem = {
  title: "合成公司 · 支付工程师", jobTitle: posting.title, company: posting.company, text: posting.description,
  platform: posting.sourcePlatform, sourceJobId: posting.sourceJobId, url: posting.sourceUrl,
};
function savedJob() {
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), posting);
  saveOpportunityLibrary(setOpportunityStarred(library, job.id, false));
  return job;
}

async function mountNavigation() {
  const setPage = mock.fn(), selectJobBase = mock.fn(), setAgentDrawerJob = mock.fn(), setActionError = mock.fn();
  const params = {
    t: (zh: string) => zh, setPage, selectJobBase, setAgentDrawerJob, setActionError,
    commitPendingUpdate: noop, setAgentMode: noop, setIsJdMatchOpen: noop, isCommandPaletteOpen: false,
  } as unknown as UseAppNavigationAndShortcutsParams;
  let current: ReturnType<typeof useAppNavigationAndShortcuts>;
  function Probe() {
    current = useAppNavigationAndShortcuts(params);
    return null;
  }
  await act(async () => root.render(h(Probe)));
  return { get nav() { return current; }, setPage, selectJobBase, setAgentDrawerJob, setActionError };
}

test("viewing a saved job from Atlas keeps its bookmark unchanged and old focus receipts cannot clear later requests", async () => {
  const { id } = savedJob();
  const before = readOpportunityLibrary().library;
  const shell = await mountNavigation();
  await act(async () => shell.nav.handleViewAtlasOpportunity(id));
  assert.equal(shell.setPage.mock.calls.at(-1)?.arguments[0], "opportunities");
  assert.equal(shell.nav.focusedOpportunityId, id);
  assert.deepEqual(readOpportunityLibrary().library, before);
  await act(async () => shell.nav.handleOpenOpportunityOnAtlas(id));
  const first = shell.nav.atlasFocus!;
  assert.equal(shell.setPage.mock.calls.at(-1)?.arguments[0], "atlas");
  assert.deepEqual(first, { opportunityId: id, requestId: first.requestId });
  await act(async () => shell.nav.handleOpenOpportunityOnAtlas(id));
  const second = shell.nav.atlasFocus!;
  assert.notEqual(second.requestId, first.requestId);
  await act(async () => shell.nav.handleAtlasFocusConsumed(first.requestId));
  assert.deepEqual(shell.nav.atlasFocus, second);
  await act(async () => shell.nav.handleAtlasFocusConsumed(second.requestId));
  assert.equal(shell.nav.atlasFocus, undefined);
});

test("Agent job view receives the private ID only for the same saved posting and version", async () => {
  const { id } = savedJob();
  const shell = await mountNavigation();
  await act(async () => shell.nav.handleAnalyzeAtlasItem(atlasItem));
  assert.equal(shell.setPage.mock.calls.at(-1)?.arguments[0], "agent");
  assert.equal(shell.nav.agentNavigation?.view, "job");
  assert.equal(shell.setAgentDrawerJob.mock.calls[0]!.arguments[0].opportunityId, id);
  assert.deepEqual(shell.selectJobBase.mock.calls[0]?.arguments, [id]);
  await act(async () => shell.nav.handleAnalyzeAtlasItem({ ...atlasItem, opportunityId: id, sourceJobId: "local-projection" }));
  const local = shell.setAgentDrawerJob.mock.calls.at(-1)!.arguments[0];
  assert.equal(local.opportunityId, id);
  assert.equal(local.id, posting.sourceJobId);
  for (const change of [{ text: "新职责" }, { jobTitle: "新岗位" }, { company: "新公司" }]) {
    const updated = { ...atlasItem, ...change };
    await act(async () => shell.nav.handleAnalyzeAtlasItem(updated));
    const received = shell.setAgentDrawerJob.mock.calls.at(-1)!.arguments[0];
    assert.equal(received.opportunityId, undefined);
    assert.equal(received.description, updated.text);
    assert.equal(received.title, updated.jobTitle);
    assert.equal(received.company, updated.company);
    const previous: number | undefined = shell.nav.agentNavigation?.id;
    await act(async () => shell.nav.handleAnalyzeAtlasItem({ ...updated, opportunityId: id }));
    assert.equal(shell.nav.agentNavigation?.id, previous);
    assert.match(shell.setActionError.mock.calls.at(-1)!.arguments[0], /已变更/);
  }
  assert.equal(shell.selectJobBase.mock.callCount(), 2);
});

test("a checked but ambiguous Atlas link cannot be inferred again from a matching URL or public ID", async () => {
  const job = savedJob();
  const shell = await mountNavigation();
  const checked = { ...atlasItem, atlasLinkChecked: true };
  await act(async () => shell.nav.handleAnalyzeAtlasItem(checked));
  assert.equal(shell.nav.agentNavigation?.origin, "atlas");
  const first = shell.nav.agentNavigation!.id;
  assert.equal(shell.setAgentDrawerJob.mock.calls.at(-1)!.arguments[0].opportunityId, undefined);
  assert.equal(shell.selectJobBase.mock.callCount(), 0);
  await act(async () => shell.nav.handleAnalyzeAtlasItem({ ...checked, opportunityId: job.id }));
  assert.equal(shell.nav.agentNavigation?.origin, "atlas");
  assert.equal(shell.setAgentDrawerJob.mock.calls.at(-1)!.arguments[0].opportunityId, job.id);
  assert.equal(shell.selectJobBase.mock.callCount(), 1);
  const latest = shell.nav.agentNavigation!.id;
  await act(async () => shell.nav.dismissAtlasAgentNavigation(first));
  assert.equal(shell.nav.agentNavigation?.id, latest);
  await act(async () => shell.nav.handleAnalyzeAtlasItem({ ...checked, opportunityId: job.id, jobTitle: "已换岗" }));
  assert.equal(shell.nav.agentNavigation?.id, latest);
  assert.equal(shell.setAgentDrawerJob.mock.callCount(), 2);
  await act(async () => shell.nav.dismissAtlasAgentNavigation(latest));
  assert.equal(shell.nav.agentNavigation, undefined);
  await act(async () => shell.nav.handleAnalyzeOpportunityRecord(job));
  const current = () => shell.nav.agentNavigation;
  assert.equal(current()?.view, "job");
  assert.equal(current()?.origin, undefined);
});

test("a targeted resume follows the Atlas private job ID even if the public posting ID differs", async () => {
  const { id } = savedJob();
  const factBase = createDemoFactBase();
  const view = { ...createDefaultResumeView(factBase), targetJdId: id };
  const doc = { documentId: "atlas-fixture", factBase, resumeViews: [view], activeResumeId: view.id };
  const params = {
    doc, docRef: { current: doc }, ready: false, page: "agent", workspaceTab: "content", locale: "zh", t: (zh: string) => zh,
  } as unknown as UseAppCareerOrchestrationParams;
  let career!: ReturnType<typeof useAppCareerOrchestration>;
  function Probe() { career = useAppCareerOrchestration(params); return null; }
  await act(async () => root.render(h(Probe)));
  const job = { ...posting, id: posting.sourceJobId, opportunityId: id };
  await act(async () => career.setAgentDrawerJob(job));
  assert.equal(career.editorJob, job);
  await act(async () => career.setAgentDrawerJob({ ...job, id, opportunityId: "another-private-job" }));
  assert.equal(career.editorJob, undefined);
  const legacyJob = { ...job, id, opportunityId: undefined };
  await act(async () => career.setAgentDrawerJob(legacyJob));
  assert.equal(career.editorJob, legacyJob);
});

async function click(label: string, selector = "button") {
  const button = [...document.querySelectorAll<HTMLButtonElement>(selector)].find(el => el.textContent.trim() === label);
  assert.ok(button, label);
  await act(async () => button.click());
}

async function fill(selector: string, value: string) {
  const field = document.querySelector<HTMLTextAreaElement>(selector);
  assert.ok(field);
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  return field;
}

test("Atlas opens an editable new direction without sending or overwriting the previous conversation", async () => {
  const shell = await mountNavigation();
  const draft = "帮我搜索杭州的前端工程师";
  await act(async () => shell.nav.openJobSearch("上海的后端工程师，排除驻场"));
  const previous = shell.nav.jobSearch!;
  await act(async () => shell.nav.openAtlasJobSearch(draft));
  const launch = shell.nav.jobSearch!;
  assert.deepEqual(launch, { initialDraft: draft });
  async function open(key: string, seed?: JobSearchLaunch) {
    await act(async () => root.render(h(React.StrictMode, null, h(JobSearchConversation, {
      key, scopeKey: "isolated-atlas", onClose: noop, onWatch: noop, ...seed,
    }))));
  }
  await open("original", previous);
  assert.match(document.body.textContent, /后端工程师 · 上海/);
  const oldDirection = document.querySelector("select")!.value;
  await open("map", launch);
  assert.notEqual(document.querySelector("select")!.value, oldDirection);
  assert.equal(document.querySelector("textarea")!.value, draft);
  assert.doesNotMatch(document.body.textContent, /前端工程师 · 杭州/);
  await fill("textarea", "");
  assert.equal(document.querySelector("button.js-send-btn")?.hasAttribute("disabled"), true);
  await open("cleared", launch);
  assert.equal(document.querySelector("textarea")!.value, "");
  await fill("textarea", "深圳的工程师");
  assert.equal(document.querySelector("button.js-send-btn")?.hasAttribute("disabled"), false);
  await open("reopen");
  assert.equal(document.querySelector("select")!.value, oldDirection);
  assert.match(document.body.textContent, /后端工程师 · 上海/);
  await open("map-again", launch);
  assert.equal(document.querySelector("textarea")!.value, "深圳的工程师");
  const changed = "只看上海的前端工程师";
  await open("map-other", { initialDraft: changed });
  assert.equal(document.querySelector("textarea")!.value, changed);
  await open("map-original", launch);
  assert.equal(document.querySelector("textarea")!.value, "深圳的工程师");
  for (let i = 0; i < dom.localStorage.length; i++) {
    assert.doesNotMatch(dom.localStorage.getItem(dom.localStorage.key(i)!) ?? "", /深圳的工程师/);
  }
  await click("发送");
  assert.match(document.body.textContent, /深圳的工程师/);
  await open("map-after-send", launch);
  assert.equal(document.querySelector("textarea")!.value, draft);
  await open("restore-sent");
  assert.match(document.body.textContent, /深圳的工程师/);
  assert.equal(requests, 0);
});

test("an unsent Atlas draft is scoped to the document and ends at sign-out even for a repeat login", async () => {
  const initialDraft = "只看上海的后台岗位";
  async function open(rootScopeKey: string) {
    await act(async () => root.render(h(JobSearchConversation, {
      initialDraft, rootScopeKey, onClose: noop, onWatch: noop,
    })));
    return document.querySelector("textarea")!.value;
  }
  assert.equal(await open("doc-a"), initialDraft);
  await fill("textarea", "这段没有发送");
  assert.equal(await open("doc-b"), initialDraft);
  assert.equal(await open("doc-a"), "这段没有发送");
  await act(async () => {
    activatePrincipal(undefined);
    activatePrincipal(identity);
  });
  assert.equal(await open("doc-a"), initialDraft);
  assert.equal(requests, 0);
});

test("opening a saved job on the map confirms unsaved notes and closes the details before navigating with the private ID", async () => {
  const { id } = savedJob();
  const onOpenAtlas = mock.fn((_id: string) => { assert.equal(document.querySelector("dialog[open]"), null); });
  const workspace = (active: boolean) => h(OpportunityWorkspace, {
    active, onOpenAtlas, focusOpportunityId: id, onSeedConsumed: noop, onOpenJd: noop, onOpenNetworkSettings: noop,
    linkedResumeNames: {}, getCurrentResumeMaterial: () => { throw Error("Unexpected resume access"); },
    onAnalyze: noop, onPrepare: noop, onCreateResume: noop,
  });
  const render = (active: boolean) => act(async () => root.render(h(UiPreferencesProvider, {
    initialPreferences: { locale: "zh", theme: "light" }, children: h(ConfirmationProvider, { children: workspace(active) }),
  })));
  await render(false);
  assert.equal(document.querySelector("dialog[open]"), null);
  await render(true);
  const notes = await fill(".opportunity-followup textarea", "未保存的私人备注");
  await click("在岗位地图查看");
  await click("取消", ".confirmation-dialog button");
  assert.equal(onOpenAtlas.mock.callCount(), 0);
  assert.equal(notes.value, "未保存的私人备注");
  await click("在岗位地图查看");
  await click("放弃修改", ".confirmation-dialog button");
  assert.equal(onOpenAtlas.mock.callCount(), 1);
  assert.deepEqual(onOpenAtlas.mock.calls[0]!.arguments, [id]);
});
