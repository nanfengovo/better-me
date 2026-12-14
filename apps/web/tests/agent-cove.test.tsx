import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import type { CareerTask, CareerTaskEvent, FreeChatTask } from "@better-me/agent-contracts";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const dom = new Window({
  url: "https://agent-cove-fixture.invalid/",
  settings: { disableIframePageLoading: true },
});
const React = await import("react");
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  React, window: dom, document: dom.document, localStorage: dom.localStorage, HTMLElement: dom.HTMLElement,
  ResizeObserver: dom.ResizeObserver, navigator: dom.navigator, IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
after(() => {
  dom.happyDOM.abort();
  for (const [key, original] of originals) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const { createRoot } = await import("react-dom/client");
const { AgentInspector } = await import("../src/components/agent-inspector/AgentInspector");
const { coveActor, coveRoster, linkAliases } = await import("../src/components/agent-inspector/cove-model");
const { projectTrace } = await import("../src/components/agent-inspector/trace-model");
const t = (zh: string) => zh;
const marker = "SHOULD_NEVER_BE_POSTED";
const event = (sequence: number): CareerTaskEvent => ({
  at: new Date(2026121200000 + sequence * 1000).toISOString(),
  sequence, kind: "tool_call", detail: "read_resume:" + marker,
  trace: { generation: 1, digest: { title: marker, input: marker, output: marker }, sourceIds: [marker] },
});
const budget = { maxModelCalls: 3, maxToolCalls: 4, maxActiveMs: 10_000 };
const usage = { modelCalls: 1, toolCalls: 1, activeMs: 200 };
function fixture(id = "root", label = "codex"): CareerTask {
  return {
    id, ownerId: "11111111-1111-4111-8111-111111111111", workspaceKey: "main", status: "completed", objective: marker, revision: 1,
    createdAt: "now", updatedAt: "now", events: [event(1), event(2)], budget, usage,
    rootTaskId: "root", rootScopeKey: "shared", rootLedger: { rootTaskId: "root", memberCount: 7, usage, budget },
    job: { title: marker, company: marker, description: marker }, resume: { id: "doc", name: marker, sourceFingerprint: marker, fields: [] },
    directories: [], evidence: [], facts: [], materials: [], runtimeBinding: { id: "native:" + label, label: marker, location: "unknown" },
  };
}

test("Cove projects only family, bounded operation labels and times at the current playback cursor", () => {
  const task = fixture();
  const trace = projectTrace(Array.from({ length: 100 }, (_, i) => event(i)));
  const actor = coveActor(task, trace, t, false)!;
  assert.equal(actor.name, "Codex");
  assert.equal(actor.status, "working");
  assert.equal(actor.events.length, 60);
  assert.equal(actor.events[0]!.title, "读取简历");
  assert.doesNotMatch(JSON.stringify(actor), new RegExp(marker));
  assert.equal(coveActor(task, trace, t, true)?.status, "done");
  assert.equal(coveActor(task, projectTrace([]), t, true), undefined);
  assert.equal(coveActor({ ...task, status: "revoked" }, trace, t, true), undefined);
  assert.equal(coveActor({ ...task, sourceHistoryRevoked: true }, trace, t, true), undefined);
});

test("Cove rejects unrelated, revoked or empty tasks but keeps multiple seats of the same family", () => {
  const task = fixture();
  const peer = fixture("p", "gemini-cli");
  const alias = linkAliases();
  assert.equal(coveRoster(task, [peer], t, alias), undefined);
  const group = coveRoster(task, [task, { ...peer, ownerId: "another" }, { ...peer, rootTaskId: "other" },
    { ...peer, rootScopeKey: "other" }, { ...peer, archivedAt: "today" }, { ...peer, status: "revoked" },
    { ...peer, events: [] }, fixture("same"), peer, { ...peer, id: "again" }, fixture("c", "claude-code")], t, alias)!;
  assert.deepEqual(group.peers.map(actor => actor.name), ["Gemini", "Claude", "Gemini · 2", "Codex · 2"]);
  assert.deepEqual(group.links, []);
});

function chat(id: string, label: string): FreeChatTask {
  return { ...fixture(id, label), kind: "free_chat", conversation: { messages: [] }, turn: 1, sourceFingerprint: marker };
}

test("a shared budget is not a handoff, and verified handoffs receive stable local aliases", () => {
  const task = chat("root", "codex");
  const passive = { ...chat("budget-only", "claude-code"), parentTaskId: task.id };
  const target = { ...chat(marker, "gemini-cli"), handoffHistoryCount: 2, parentTaskId: task.id, status: "running" as const };
  const alias = linkAliases();
  const group = coveRoster(task, [task, passive, target], t, alias)!;
  assert.equal(group.links.length, 1);
  const link = group.links[0]!;
  assert.equal(link.from, 0);
  assert.equal(link.to, group.active);
  assert.equal(group.peers[link.to - 1]?.name, "Gemini");
  assert.equal(link.kind, "handoff");
  assert.doesNotMatch(JSON.stringify(group), new RegExp(marker + "|budget-only"));
  const updated = coveRoster(task, [target, task, passive], t, alias)!;
  assert.deepEqual(updated.links, group.links);
  const reverse = coveRoster(target, [task, target], t, alias)!;
  assert.equal(reverse.links[0]?.to, 0);
  assert.equal(reverse.links[0]?.id, link.id);
  assert.equal(coveRoster(task, [task, { ...target, workspaceKey: "another" }], t, alias)?.links.length, 0);
  const many = Array.from({ length: 12 }, (_, i) => ({ ...passive, id: "extra" + i }));
  const busy = coveRoster(task, [task, target, ...many], t, alias)!;
  assert.equal(busy.total, 14);
  assert.equal(busy.peers.length, 5);
  assert.equal(busy.links[0]?.id, link.id);
});

test("checkpoint links require a matching source checkpoint and never expose notes", () => {
  const task = fixture();
  const branch = { ...fixture("child"), parentTaskId: task.id, branch: { note: marker, checkpointSequence: 3 } };
  const alias = linkAliases();
  assert.equal(coveRoster(task, [task, branch], t, alias)?.links.length, 0);
  task.checkpoints = [{ sequence: 3, at: event(3).at, status: "ready", kind: "created" }];
  const group = coveRoster(task, [task, branch], t, alias)!;
  assert.equal(group.links[0]?.title, "从已记录的检查点创建分支");
  assert.doesNotMatch(JSON.stringify(group), new RegExp(marker));
});

test("3D mounts only on demand and closing the tab releases the local iframe", async () => {
  const task = fixture();
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const sent: Array<{ payload: unknown; origin: string }> = [];
  const child = { postMessage(payload: unknown, origin: string) { sent.push({ payload, origin }); } };
  const proto = dom.HTMLIFrameElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "contentWindow");
  Object.defineProperty(proto, "contentWindow", { configurable: true, get: () => child });
  const ready = (source: unknown, origin = dom.location.origin) => dom.dispatchEvent(
    Object.assign(new dom.Event("message"), { origin, source, data: { type: "cove:ready" } }),
  );
  try {
    await React.act(async () => root.render(<AgentInspector t={t} task={task} selected={2} tab="trace" busy={false}
      onClose={() => {}} onTab={() => {}} onSelect={() => {}}/>));
    const buttons = dom.document.querySelectorAll(".agent-inspector nav button");
    assert.equal(buttons.length, 4);
    assert.equal(dom.document.querySelector("iframe"), null);
    await React.act(async () => buttons[3]!.click());
    const frame = dom.document.querySelector("iframe")!;
    assert.equal(frame.src, dom.location.origin + "/agent-cove/index.html");
    assert.equal(frame.getAttribute("loading"), "lazy");
    assert.equal(dom.document.querySelector(".ai-cove-group button")?.getAttribute("aria-pressed"), "false");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.origin, dom.location.origin);
    assert.deepEqual(sent[0]!.payload, {
      type: "cove:snapshot", actors: [coveActor(task, projectTrace(task.events), t, true)], active: 0, links: [],
    });
    ready(child, "https://unrelated.invalid");
    ready({});
    assert.equal(sent.length, 1);
    ready(child);
    assert.equal(sent.length, 2);
    await React.act(async () => buttons[0]!.click());
    ready(child);
    assert.equal(sent.length, 2);
    assert.equal(dom.document.querySelector("iframe"), null);
  } finally {
    if (descriptor) Object.defineProperty(proto, "contentWindow", descriptor);
    else Reflect.deleteProperty(proto, "contentWindow");
    await React.act(async () => root.unmount());
  }
});

test("end-of-replay preserves terminal status and group snapshots never survive rewind or a changed scope", async context => {
  const { CoveView } = await import("../src/components/agent-inspector/CoveView");
  const { defaultTaskLedgerClient } = await import("../src/services/agent-task-scope");
  const { activatePrincipal } = await import("../src/lib/identity");
  const task = fixture();
  activatePrincipal({ id: task.ownerId, username: "fixture", displayName: "fixture" });
  const peer = fixture("second", "claude-code");
  const client = context.mock.method(defaultTaskLedgerClient, "read", async () => ({
    root: task, members: [task, peer],
  }));
  const proto = dom.HTMLIFrameElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "contentWindow");
  const sent: Array<{ actors: Array<{ name: string; status: string }> }> = [];
  const child = { postMessage(value: typeof sent[number]) { sent.push(value); } };
  Object.defineProperty(proto, "contentWindow", { configurable: true, get: () => child });
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const en = (_: string, english: string) => english;
  const render = (scope: string, latest: boolean) => React.act(async () => root.render(
    <CoveView task={{ ...task, rootScopeKey: scope }} trace={projectTrace(task.events)} t={en} latest={latest} atEnd/>,
  ));
  const group = () => dom.document.querySelector(".ai-cove-group button");
  try {
    await render("shared", true);
    assert.equal(dom.document.querySelector("iframe")?.src, dom.location.origin + "/agent-cove/index.html?lang=en");
    assert.equal(client.mock.callCount(), 0);
    await React.act(async () => group()!.click());
    assert.deepEqual(sent.at(-1)?.actors.map(a => a.name), ["Codex", "Claude"]);
    await render("shared", false);
    assert.equal(sent.at(-1)?.actors.length, 1);
    assert.equal(sent.at(-1)?.actors[0]?.status, "done");
    await render("shared", true);
    assert.equal(group()?.getAttribute("aria-pressed"), "false");
    assert.equal(client.mock.callCount(), 1);
    await React.act(async () => group()!.click());
    assert.equal(sent.at(-1)?.actors.length, 2);
    peer.status = "revoked";
    await React.act(async () => { dom.document.dispatchEvent(new dom.Event("visibilitychange")); });
    assert.equal(sent.at(-1)?.actors.length, 1);
    peer.status = "running";
    await React.act(async () => { dom.document.dispatchEvent(new dom.Event("visibilitychange")); });
    assert.equal(sent.at(-1)?.actors.length, 2);
    const n = sent.length;
    await render("other", true);
    assert.equal(group()?.getAttribute("aria-pressed"), "false");
    assert.ok(sent.slice(n).length && sent.slice(n).every(update => update.actors.length === 1));
    assert.equal(client.mock.callCount(), 4);
  } finally {
    await React.act(async () => root.unmount());
    if (descriptor) Object.defineProperty(proto, "contentWindow", descriptor);
    else Reflect.deleteProperty(proto, "contentWindow");
    activatePrincipal(undefined);
  }
});
