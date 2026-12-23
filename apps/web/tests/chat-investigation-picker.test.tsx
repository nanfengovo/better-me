import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import { investigationFixture, local, owner, workspaceKey } from "./fixtures/chat-investigation";

registerHooks({ load: (url, context, next) => url.endsWith(".css") ?
  { format: "module", source: "", shortCircuit: true } : next(url, context) });
const dom = new Window({ url: "http://demo.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent,
  React, IS_REACT_ACT_ENVIRONMENT: true, getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
})) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { AgentCompanion } = await import("../src/components/AgentCompanion");
const { AgentWorkspace } = await import("../src/components/AgentWorkspace");
const { activatePrincipal } = await import("../src/lib/identity");
const { RecoveryMessageSchema } = await import("../src/lib/advisor-recovery");
const { createElement: h, act } = React;
const flush = (action: () => unknown) => act(async () => { action(); await nextTurn(); await nextTurn(); });

for (const companion of [true, false]) test((companion ? "companion" : "advisor") + " scopes folder picks to one explicit local send", async t => {
  const fixture = investigationFixture();
  activatePrincipal(owner);
  t.mock.method(globalThis, "fetch", fixture.fetch);
  const doc = dom.document;
  doc.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(doc.getElementById("fixture")!);
  t.after(async () => { await flush(() => root.unmount()); activatePrincipal(undefined); dom.localStorage.clear(); });
  const render = (model = local.model) => {
    const props = { llmConfig: { ...local, model }, workspaceKey, sendChat: fixture.sendChat };
    const composer = companion ? h(AgentCompanion, { ...props, onOpenWorkspace() {}, onOpenAiConfig() {} }) :
      h(AgentWorkspace, { ...props, resume: null, job: { title: "调度研发工程师", company: "示例企业", description: "示例岗位" }, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} });
    root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, composer));
  };
  await flush(render);
  if (companion) await flush(() => doc.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
  const open = () => flush(() => doc.querySelector<HTMLButtonElement>(".bm-turn-sources button")!.click());
  const selected = () => doc.querySelector(".bm-turn-sources")?.getAttribute("data-selected");
  const check = () => flush(() => doc.querySelectorAll<HTMLInputElement>("dialog li input").forEach(input => input.click()));
  const accept = () => flush(() => doc.querySelector<HTMLButtonElement>("dialog footer button:last-child")!.click());
  const send = async (text: string) => {
    const input = doc.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"], textarea.agent-chat-textarea')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => input.dispatchEvent(new dom.KeyboardEvent("keydown", { bubbles: true, key: "Enter" })));
  };
  assert.equal(fixture.countLists(), 0);
  await open();
  assert.equal(doc.querySelectorAll("dialog li input").length, 2, doc.querySelector("dialog")?.textContent ?? "");
  await check();
  await flush(() => doc.querySelector<HTMLButtonElement>("dialog footer button")!.click());
  assert.equal(selected(), "false");
  await open(); await check(); await accept();
  assert.equal(selected(), "true");
  await flush(() => render("fixture-cloud"));
  assert.equal(selected(), "false");
  const count = fixture.countLists();
  await open();
  assert.ok(fixture.countLists() > count);
  assert.match(doc.querySelector("dialog")!.textContent!, /商业\/云端模型/);
  await check();
  const cloudConsent = doc.querySelector<HTMLInputElement>(".bm-turn-compute input")!;
  assert.equal(cloudConsent.checked, false);
  const cloudAccept = doc.querySelector<HTMLButtonElement>("dialog footer button:last-child")!;
  assert.equal(cloudAccept.disabled, true, "folder selection alone cannot authorize an external model");
  await flush(() => cloudConsent.click());
  assert.equal(cloudAccept.disabled, false);
  await accept();
  assert.equal(selected(), "true");
  assert.match(doc.querySelector(".bm-turn-sources")!.textContent!, /已授权当前云端模型/);
  // Switching the destination must retire even a confirmed one-turn grant.
  await flush(() => render("fixture-cloud-other"));
  assert.equal(selected(), "false");
  await open(); await check();
  assert.equal(doc.querySelector<HTMLInputElement>(".bm-turn-compute input")!.checked, false);
  assert.equal(doc.querySelector<HTMLButtonElement>("dialog footer button:last-child")!.disabled, true);
  await flush(() => render());
  await open(); await check();
  const compute = doc.querySelector<HTMLInputElement>(".bm-turn-compute input")!;
  assert.equal(compute.checked, false);
  if (companion) await flush(() => compute.click());
  await accept();
  await send("比较两个项目中的调度职责");
  assert.equal(selected(), "false");
  const first = fixture.requests[0];
  assert.ok(first);
  assert.deepEqual(first.context?.investigation, { ...(companion ? { allowComputation: true } : {}), messageId: first.messages.at(-1)!.id,
    projects: [{ sessionId: "ct_" + "a".repeat(32), revision: 4, grantIds: ["grant_RCS", "grant_Dispatch"] }] });
  assert.doesNotMatch(JSON.stringify(first), /\/demo\//);
  assert.equal(doc.querySelector('[data-chat-reply="reply-1"]'), null);
  await send("普通问题");
  assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.requests[1].context?.investigation, undefined);
  const reply = fixture.requests[1].messages.find(msg => msg.id === "reply-1");
  assert.ok(RecoveryMessageSchema.parse(reply).meta?.localInvestigation);
  await flush(() => render("fixture-cloud"));
  await send("切换模型后重试");
  assert.equal(fixture.requests.length, 2, "local reply cannot be sent to another provider");
});

for (const companion of [true, false]) test((companion ? "companion" : "advisor") + " requires cloud consent and clears it after a single send", async t => {
  const fixture = investigationFixture();
  activatePrincipal(owner);
  t.mock.method(globalThis, "fetch", fixture.fetch);
  const doc = dom.document;
  doc.body.innerHTML = '<div id="fixture"></div>';
  const root = createRoot(doc.getElementById("fixture")!);
  t.after(async () => { await flush(() => root.unmount()); activatePrincipal(undefined); dom.localStorage.clear(); });
  const props = { llmConfig: { ...local, model: "fixture-cloud" }, workspaceKey, sendChat: fixture.sendChat };
  const composer = companion ? h(AgentCompanion, { ...props, onOpenWorkspace() {}, onOpenAiConfig() {} }) :
    h(AgentWorkspace, { ...props, resume: null, job: { title: "示例工程师", company: "示例企业", description: "示例岗位" }, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} });
  await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, composer)));
  if (companion) await flush(() => doc.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
  const open = () => flush(() => doc.querySelector<HTMLButtonElement>(".bm-turn-sources button")!.click());
  const check = () => flush(() => doc.querySelectorAll<HTMLInputElement>("dialog li input").forEach(input => input.click()));
  const selected = () => doc.querySelector(".bm-turn-sources")?.getAttribute("data-selected");
  const send = async (text: string) => {
    const input = doc.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"], textarea.agent-chat-textarea')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => input.dispatchEvent(new dom.KeyboardEvent("keydown", { bubbles: true, key: "Enter" })));
  };
  await open(); await check();
  const approve = doc.querySelector<HTMLButtonElement>("dialog footer button:last-child")!;
  assert.equal(approve.disabled, true);
  await flush(() => approve.click());
  assert.equal(selected(), "false");
  assert.equal(fixture.requests.length, 0);
  await flush(() => doc.querySelector<HTMLInputElement>(".bm-turn-compute input")!.click());
  assert.equal(approve.disabled, false);
  await flush(() => approve.click());
  await send("比较项目职责");
  assert.equal(selected(), "false");
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0]!.context?.investigation?.allowExternalModel, true);
  assert.equal(fixture.requests[0]!.context?.investigation?.messageId, fixture.requests[0]!.messages.at(-1)!.id);
  await send("普通问题");
  assert.equal(fixture.requests.length, 1, "protected history requires a clean conversation before another cloud dispatch");
});
