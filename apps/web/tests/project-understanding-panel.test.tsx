import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window, type HTMLSelectElement } from "happy-dom";
import type { UnderstandingSession } from "@better-me/agent-contracts";
import type { ProjectUnderstandingTask } from "@better-me/agent-contracts";
import { projectSessionView } from "../src/services/project-task-client";
import type { UnderstandingClient, UnderstandingTurnRequest } from "../src/services/understanding-client";
import { UnderstandingClientError } from "../src/services/understanding-client";
import type { ConfirmedWritingProjectContext } from "../src/lib/resume-copilot";
import { fixtureSession, fixtureUnderstanding } from "./fixtures/project-understanding";
import { contributionSupplement, emptyContributionDraft, reviewContributionDraft } from "../src/lib/project-contribution";
import { parseWritingReply } from "../src/lib/resume-copilot";
import { isDesignOnlyContribution } from "@better-me/core/writing-grounding";

registerHooks({ load(url, context, next) { return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context); } });
const dom = new Window({ url: "https://understanding-fixture.invalid" });
const React = await import("react");
const originals = new Map<string, PropertyDescriptor | undefined>();
let externalRequests = 0;
for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, HTMLTextAreaElement: dom.HTMLTextAreaElement, HTMLInputElement: dom.HTMLInputElement,
  Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => { externalRequests++; throw new Error("Synthetic panel tests must not use the network"); } })) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act, createElement: h } = React;
const { createRoot } = await import("react-dom/client");
const { ProjectUnderstandingPanel, understandingScope, extractUnderstandingUserSupplement } = await import("../src/components/ProjectUnderstandingPanel");
const config = { provider: "ollama" as const, model: "synthetic", baseUrl: "https://model-fixture.invalid/v1", apiKey: "", temperature: 0 };
const sourceText = fixtureSession().sourceText;
const projectKey = "synthetic-field";

function fakeClient() {
  let server = fixtureSession();
  const turns: UnderstandingTurnRequest[] = [];
  const confirmations: Array<{ expectedRevision: number; summaryHash: string }> = [];
  const updates: Array<{ expectedRevision: number; sourceText: string }> = [];
  let creates = 0, gets = 0;
  const copy = () => structuredClone(server);
  const change = (patch: Partial<UnderstandingSession>) => { server = { ...server, revision: server.revision + 1, ...patch }; return copy(); };
  const client: UnderstandingClient = {
    createSession: async input => { creates++; server = fixtureSession(input); return copy(); },
    getSession: async () => { gets++; return copy(); },
    updateSource: async (_id, input) => { updates.push(input); return change({ sourceText: input.sourceText, phase: "idle", confirmation: undefined }); },
    getCapabilities: async () => [{ id: "unsupported", name: "未支持工具", available: true, supported: false, reason: "未验证只读工具边界" }],
    addGrant: async (_id, path) => change({ grants: [{ id: "grant", path, label: "合成授权", createdAt: new Date().toISOString() }], confirmation: undefined }),
    revokeGrant: async () => change({ grants: [], phase: "idle", confirmation: undefined }),
    startTurn: async (_id, input) => {
      turns.push(input);
      if(input.resumeCheckpoint)return change({phase:"awaiting-confirmation",understanding:fixtureUnderstanding,summaryHash:"resumed-hash",checkpoint:server.checkpoint?{...server.checkpoint,status:"complete"}:undefined});
      const question = { id: `q-${server.turnCount + 1}`, text: `动态追问 ${server.turnCount + 1}：这个词在项目中是什么意思？`, why: "先对齐语义", allowMultiple: false,
        options: [{ id: "a", label: "业务任务协调" }, { id: "b", label: "车辆路线规划" }] };
      return change({ phase: "awaiting-answer", turnCount: server.turnCount + 1, understanding: fixtureUnderstanding, summaryHash: "draft-hash", confirmation: undefined, question,
        messages: [...server.messages, { id: `user-${server.turnCount}`, role: "user", text: input.answer, selectedOptionIds: input.selectedOptionIds, at: new Date().toISOString() },
          { id: `agent-${server.turnCount}`, role: "agent", text: "先理解边界，不假定个人贡献。", question, at: new Date().toISOString() }] });
    },
    confirm: async (_id, input) => { confirmations.push(input); return change({ phase: "confirmed", confirmation: { revision: server.revision + 1, summaryHash: input.summaryHash, confirmedAt: new Date().toISOString() } }); },
    cancel: async () => change({ phase: "cancelled", confirmation: undefined }),
  };
  return { client, turns, confirmations, updates, change, get server() { return server; }, set server(value) { server = value; }, get creates() { return creates; }, get gets() { return gets; } };
}
type Fake = ReturnType<typeof fakeClient>;
async function seed(fake: Fake, patch: Partial<UnderstandingSession> = {}, answer = "") {
  const scope = await understandingScope("synthetic-workspace", projectKey);
  fake.server = fixtureSession({ projectKey: scope.projectKey, ...patch });
  dom.localStorage.setItem(scope.storageKey, JSON.stringify({ sessionId: fake.server.id, answer, options: [], questionId: fake.server.question?.id }));
  return scope;
}
let root: ReturnType<typeof createRoot> | undefined;
async function flush(action: () => void = () => {}) { await act(async () => { action(); await nextTurn(); await nextTurn(); await nextTurn(); }); }
async function waitFor(predicate: () => boolean) {
  for (let index = 0; index < 100; index++) { if (predicate()) return; await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); }
  assert.ok(predicate(), dom.document.body.textContent ?? "condition not met");
}
async function render(fake: Fake, patch: Partial<React.ComponentProps<typeof ProjectUnderstandingPanel>> = {}) {
  if (!root) { const main = dom.document.createElement("main"); dom.document.body.append(main); root = createRoot(main as unknown as Element); }
  await flush(() => root!.render(h(ProjectUnderstandingPanel, { workspaceKey: "synthetic-workspace", projectKey, label: "合成项目", sourceText, config,
    client: fake.client, onClose() {}, onConfirmed() {}, pollIntervalMs: 10, ...patch })));
  await waitFor(() => !dom.document.body.textContent?.includes("正在恢复本地对话"));
}
function button(text: RegExp) { const found = [...dom.document.querySelectorAll("button")].find(node => text.test(node.textContent ?? "")); assert.ok(found, `${text}: ${dom.document.body.textContent}`); return found; }
async function click(text: RegExp) { await flush(() => button(text).click()); }
async function toggle(text: RegExp) {
  const input = [...dom.document.querySelectorAll('input[type="checkbox"]')].find(node => text.test(node.parentElement?.textContent ?? ""));
  assert.ok(input, `Missing checkbox ${text}`); await flush(() => (input as unknown as HTMLInputElement).click());
}
async function fill(value: string) {
  const field = dom.document.querySelector("textarea")!;
  await flush(() => { Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, value); field.dispatchEvent(new dom.Event("input", { bubbles: true })); });
}
async function fillGrantPath(value: string) {
  const details = dom.document.querySelector(".understanding-permissions") as unknown as HTMLDetailsElement;
  details.open = true;
  const field = details.querySelector("input")!;
  await flush(() => { Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(field, value); field.dispatchEvent(new dom.Event("input", { bubbles: true })); });
  return field;
}
async function unmount() { await act(async () => { root?.unmount(); root = undefined; }); dom.document.body.replaceChildren(); }
afterEach(async () => { await unmount(); dom.localStorage.clear(); assert.equal(externalRequests, 0); });
after(() => { dom.happyDOM.abort(); for (const [key, value] of originals) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); } });

test("read-only grant shows pending, acknowledged success, and a persistent path receipt without dispatching a model", async () => {
  const fake = fakeClient();
  const add = fake.client.addGrant;
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  fake.client.addGrant = async (id, path, signal) => { await gate; return add(id, path, signal); };
  await render(fake);
  const path = await fillGrantPath("/synthetic/fixture");
  await click(/^授权只读$/);
  assert.equal(dom.document.querySelector(".understanding-grant-feedback")?.getAttribute("data-state"), "pending");
  assert.equal(button(/授权中/).disabled, true);
  await flush(finish);
  await waitFor(() => dom.document.querySelector(".understanding-grant-feedback")?.getAttribute("data-state") === "success");
  assert.match(dom.document.querySelector(".understanding-grant")?.textContent ?? "", /\/synthetic\/fixture.*已授权 · 只读/);
  assert.equal(dom.document.querySelector(".understanding-grant-count")?.textContent, "1 项已授权");
  assert.equal(path.value, "");
  assert.equal(fake.turns.length, 0);
});

test("a rejected grant displays inline error without losing the path", async () => {
  const fake = fakeClient();
  fake.client.addGrant = async () => { throw new UnderstandingClientError("请输入实际源码路径。", 400, "grant_path_denied"); };
  await render(fake);
  const path = await fillGrantPath("/synthetic/not-found");
  await click(/^授权只读$/);
  await waitFor(() => dom.document.querySelector(".understanding-grant-feedback")?.getAttribute("data-state") === "error");
  assert.match(dom.document.querySelector(".understanding-grant-feedback")?.textContent ?? "", /授权操作未成功.*请输入实际源码路径/);
  assert.equal(path.value, "/synthetic/not-found");
  assert.equal(button(/^授权只读$/).disabled, false);
  assert.equal(fake.turns.length, 0);
});

test("an unknown grant outcome cannot be repeated until the existing record is checked", async () => {
  const fake = fakeClient();
  let grants = 0;
  fake.client.addGrant = async (_id, path) => {
    grants++;
    fake.change({ grants: [{ id: "grant-late", path, label: "合成授权", createdAt: new Date().toISOString() }] });
    throw new UnderstandingClientError("未收到回执。", undefined, "outcome_unknown");
  };
  await render(fake);
  const path = await fillGrantPath("/synthetic/late");
  await click(/^授权只读$/);
  await waitFor(() => dom.document.querySelector(".understanding-grant-feedback")?.getAttribute("data-state") === "unknown");
  assert.equal(button(/^授权只读$/).disabled, true);
  assert.equal(path.value, "/synthetic/late");
  await click(/核对授权状态/);
  await waitFor(() => dom.document.querySelector(".understanding-grant-feedback")?.getAttribute("data-state") === "success");
  assert.equal(grants, 1, "status check must not repeat the grant request");
  assert.equal(path.value, "");
  assert.match(dom.document.querySelector(".understanding-grant")?.textContent ?? "", /\/synthetic\/late/);
});

test("project input and send stay outside the independently scrollable conversation region", async () => {
  const fake = fakeClient(); await render(fake);
  const conversation = dom.document.querySelector('[role="region"][aria-label="项目理解对话与证据"]');
  const composer = dom.document.querySelector('[role="region"][aria-label="项目理解输入"]');
  assert.ok(conversation, "conversation has its own accessible scroll region");
  assert.ok(composer, "input has a persistent, separately labelled region");
  const steps = conversation.querySelector('[aria-label="项目协作进度"]')!;
  assert.equal(steps.children.length, 4);
  assert.equal(steps.querySelector('[aria-current="step"]')?.textContent, "1理解项目");
  assert.equal(steps.querySelectorAll('[aria-current="step"]').length, 1);
  const input = dom.document.querySelector("textarea")!;
  assert.ok(composer.contains(input));
  assert.ok(composer.contains(button(/让 Agent 继续理解/)));
  assert.equal(conversation.contains(input), false, "long evidence/history must not scroll away the composer");
  await fill("只在隔离测试中的草稿");
  await click(/刷新状态/);
  assert.equal(dom.document.querySelector("textarea"), input);
  assert.equal(input.value, "只在隔离测试中的草稿");
});

test("kernel journal events reach the actual project panel instead of the empty legacy event array", async () => {
  const fake = fakeClient();
  const task = { status: "running", project: fixtureSession({phase:"running"}), events: [
    {sequence:1, at:"2026-11-21T00:00:00Z",kind:"model",detail:"调用 Codex · 第 1 次模型请求"},
    {sequence:2, at:"2026-11-21T00:00:01Z",kind:"tool_call",detail:"project read: synthetic/Task.cs"},
    {sequence:3, at:"2026-11-21T00:00:02Z",kind:"tool_result",detail:"project read: 1 evidence records; returned · Task.cs:1–8"},
  ] } as unknown as ProjectUnderstandingTask;
  const projected=projectSessionView(task);
  await seed(fake,{phase:"running",events:projected.events});
  await render(fake);
  const activity=dom.document.querySelector('[aria-label="Agent 执行动态"]')!;
  assert.ok(activity);
  assert.match(activity.textContent??"",/Task\.cs:1–8/);
  assert.equal(activity.getAttribute("data-running"),"true");
});

test("contribution handoff excludes hypotheses, unknown ownership and private client notes by construction", () => {
  const draft = { ...emptyContributionDraft(), answer: "我设计了任务接口", customerPrivate: "PRIVATE_CUSTOMER", publicContext: "半导体现场" };
  assert.equal(contributionSupplement({ ...draft, stage: "unknown" }), undefined);
  assert.equal(contributionSupplement({ ...draft, stage: "not-mine" }), undefined);
  const privateOnly = contributionSupplement({ ...draft, stage: "design" })!;
  assert.match(privateOnly, /仅参与设计方案，未确认是否实现或上线/);
  assert.equal(privateOnly.includes("PRIVATE_CUSTOMER"), false);
  assert.equal(privateOnly.includes("半导体现场"), false);
  const publicText = contributionSupplement({ ...draft, stage: "design", disclose: true })!;
  assert.match(publicText, /半导体现场/); assert.equal(publicText.includes("PRIVATE_CUSTOMER"), false);
});

test("partial checkpoint labels the old card and shows exactly which evidence survived", async () => {
  const fake = fakeClient();
  await seed(fake, { phase: "error", understanding: fixtureUnderstanding,
    checkpoint: { turn: 7, status: "partial", used: 12, budget: 12, reusedDirectories: 8, evidenceIds: ["ev_doc"] },
    evidence: [{ id: "ev_doc", grantId: "grant", path: "proposal.md", hash: "fixture", startLine: 1, endLine: 20, excerpt: "Design only", collectedAt: "2026-11-01" }],
  });
  await render(fake);
  assert.match(dom.document.body.textContent ?? "", /上次理解 · 本轮尚未更新/);
  assert.match(dom.document.body.textContent ?? "", /读取操作 12 \/ 12 · 材料 1 段 · 目录复用 8 次/);
  assert.match(dom.document.body.textContent ?? "", /proposal.md · 1–20 行/);
  assert.equal(fake.turns.length, 0);
});

test("recovery uses same round, requires consent and sufficient budget, and keeps an unsent draft",async()=>{
  const fake=fakeClient();await seed(fake,{id:"ct_00000000000000000000000000000001",phase:"error",turnCount:7,
    checkpoint:{turn:7,status:"partial",used:30,budget:30,reusedDirectories:0,evidenceIds:[],pendingSteps:2,confirmationTools:9},
    executionBudget:{usage:{modelCalls:5,toolCalls:30,activeMs:69000},budget:{maxModelCalls:12,maxToolCalls:30,maxActiveMs:600000}}},"还没有提交的补充");
  await render(fake);assert.match(dom.document.body.textContent??"",/共享工具: 30\/30/);
  await toggle(/允许本轮/);assert.equal(button(/仅整理已读证据/).disabled,true);assert.equal(fake.turns.length,0);
  fake.change({executionBudget:{usage:{modelCalls:5,toolCalls:30,activeMs:69000},budget:{maxModelCalls:12,maxToolCalls:60,maxActiveMs:600000}}});await click(/刷新状态/);
  const check=[...dom.document.querySelectorAll('input[type="checkbox"]')].find(node=>/允许本轮/.test(node.parentElement?.textContent??"")) as unknown as HTMLInputElement;
  if(!check.checked)await toggle(/允许本轮/);
  await click(/仅整理已读证据/);assert.equal(fake.turns.length,1);assert.deepEqual(fake.turns[0]?.resumeCheckpoint,{turn:7,mode:"summarize"});assert.equal(fake.turns[0]?.answer,"");assert.equal(fake.server.turnCount,7);
  assert.equal((dom.document.querySelector("textarea") as unknown as HTMLTextAreaElement).value,"还没有提交的补充");
});

test("a grounded lead needs separate personal confirmation, retains drafts, and rechecks the server before handoff", async () => {
  const fake = fakeClient(); let supplements: string[] = [];
  const understanding = { ...fixtureUnderstanding, contributionLeads: [{ id: "role", title: "接口与职责", hypothesis: "可能负责接口，但尚未确认", category: "responsibility" as const, evidenceIds: ["msg-user"], question: "你实现还是设计了这个接口？", options: ["我做了接口设计", "不是我做的"] }] };
  await seed(fake, { phase: "confirmed", revision: 3, summaryHash: "lead-hash", confirmation: { revision: 3, summaryHash: "lead-hash", confirmedAt: "2026-11-01" }, understanding });
  const props = { onContribution: (value: string) => { supplements.push(value); } };
  await render(fake, props);
  assert.equal(button(/带入伴写/).disabled, true);
  await click(/^我做了接口设计$/);
  await flush(() => { const input = dom.document.querySelector('select[id$="-stage"]')!; (input as unknown as HTMLSelectElement).value = "design"; input.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await unmount(); await render(fake, props);
  assert.equal((dom.document.querySelector('textarea[id$="-answer"]') as unknown as HTMLTextAreaElement).value, "我做了接口设计");
  assert.equal(button(/带入伴写/).disabled, true, "restored draft is not implicitly confirmed");
  await toggle(/我确认这些是我的实际经历/);
  await click(/带入伴写/);
  assert.equal(supplements.length, 1); assert.match(supplements[0]!, /设计方案/);
  assert.equal(fake.turns.length, 0);
  supplements = []; fake.change({ phase: "idle", confirmation: undefined });
  await click(/带入伴写/);
  assert.equal(supplements.length, 0);
  assert.match(dom.document.body.textContent ?? "", /项目理解或授权已变化/);
});

test("opening does not create or send; dynamic choices are unselected and free correction has no round cap", async () => {
  const fake = fakeClient(); await render(fake);
  assert.equal(fake.creates, 0); assert.equal(fake.turns.length, 0); assert.equal(button(/让 Agent 继续理解/).disabled, true);
  assert.match(dom.document.body.textContent ?? "", /本机原生 Agent 也可能调用云模型/);
  const unsupported = dom.document.querySelector('option[value="unsupported"]')!; assert.equal(unsupported.getAttribute("disabled"), "");
  await toggle(/允许本轮/); await click(/让 Agent 继续理解/);
  assert.equal(fake.creates, 1); assert.equal(fake.turns.length, 1); assert.equal(fake.turns[0]?.answer, "");
  assert.equal(dom.document.querySelectorAll('input[type="radio"]:checked').length, 0);
  await flush(() => (dom.document.querySelector('input[type="radio"][value="a"]') as unknown as HTMLInputElement).click());
  await fill("这里是订单任务协调，不是车辆路径规划。"); await toggle(/允许本轮/); await click(/让 Agent 继续理解/);
  assert.deepEqual(fake.turns[1]?.selectedOptionIds, ["a"]); assert.match(fake.turns[1]?.answer ?? "", /不是车辆/);
  assert.equal(dom.document.querySelectorAll('input[type="radio"]:checked').length, 0);
  fake.change({ turnCount: 40 }); await click(/刷新状态/);
  await fill("第 41 轮仍需进一步纠正术语。"); await toggle(/允许本轮/);
  assert.equal(button(/让 Agent 继续理解/).disabled, false); await click(/让 Agent 继续理解/);
  assert.equal(fake.server.turnCount, 41); assert.equal(fake.turns.length, 3);
});

test("account understanding sends the selected profile/model only and selection changes require fresh consent", async () => {
  const fake = fakeClient();
  await render(fake);
  await toggle(/允许本轮/);
  await render(fake, { chatGpt: { profileId: "fictional-profile", model: "fictional-gpt", ready: true } });
  const picker = dom.document.querySelector<HTMLSelectElement>('select[id$="-runtime"]')!;
  assert.equal(picker.value, "chatgpt"); assert.equal(button(/让 Agent 继续理解/).disabled, true, "changing Agent clears prior API consent");
  await toggle(/允许本轮/); await click(/让 Agent 继续理解/);
  assert.deepEqual(fake.turns[0]?.runtime, { kind: "chatgpt", profileId: "fictional-profile", model: "fictional-gpt" });
  assert.equal(JSON.stringify(fake.turns[0]).includes("modelSettings"), false);
  await render(fake, { chatGpt: { profileId: "fictional-profile", model: "other-model", ready: false } });
  await toggle(/允许本轮/); assert.equal(button(/让 Agent 继续理解/).disabled, true); assert.equal(fake.turns.length, 1);
});

test("confirmation submits the displayed revision/hash and conflict requires fresh confirmation", async () => {
  const fake = fakeClient(); const received: Array<ConfirmedWritingProjectContext | undefined> = [];
  await seed(fake, { phase: "awaiting-confirmation", revision: 7, understanding: fixtureUnderstanding, summaryHash: "hash-7" });
  const originalConfirm = fake.client.confirm;
  let first = true;
  fake.client.confirm = async (id, input, signal) => {
    if (first) { first = false; fake.confirmations.push(input); fake.change({ summaryHash: "hash-8" }); throw new UnderstandingClientError("记录已变化", 409); }
    return originalConfirm(id, input, signal);
  };
  await render(fake, { onConfirmed: value => received.push(value) });
  assert.equal(button(/确认共同理解/).disabled, true);
  await toggle(/我已核对本版/); await click(/确认共同理解/);
  assert.deepEqual(fake.confirmations[0], { expectedRevision: 7, summaryHash: "hash-7" });
  assert.equal(button(/确认共同理解/).disabled, true); assert.equal(received.at(-1), undefined);
  await toggle(/我已核对本版/); await click(/确认共同理解/);
  assert.deepEqual(fake.confirmations[1], { expectedRevision: 8, summaryHash: "hash-8" });
  assert.equal(received.at(-1)?.revision, 9);
  await fill("我还需要纠正一个边界。"); await toggle(/允许本轮/); await click(/继续纠正/);
  assert.equal(received.at(-1), undefined); assert.equal(fake.server.confirmation, undefined);
});

test("source changes retain stable history and draft, block old confirmation, and update only explicitly", async () => {
  const fake = fakeClient(); const received: Array<ConfirmedWritingProjectContext | undefined> = [];
  const scope = await seed(fake, { phase: "confirmed", revision: 4, understanding: fixtureUnderstanding, summaryHash: "hash-4", confirmation: { revision: 4, summaryHash: "hash-4", confirmedAt: new Date().toISOString() },
    messages: [{ id: "history", role: "user", text: "已积累的术语解释", at: new Date().toISOString() }] }, "未发送的纠正草稿");
  await render(fake, { onConfirmed: value => received.push(value) }); assert.equal(received.at(-1)?.revision, 4);
  await render(fake, { sourceText: "已编辑的新原文", onConfirmed: value => received.push(value) });
  assert.equal(received.at(-1), undefined); assert.match(dom.document.body.textContent ?? "", /原文已变化，旧共识暂不可用于伴写/);
  assert.equal(fake.updates.length, 0); assert.equal(fake.creates, 0);
  assert.equal(dom.document.querySelector("textarea")?.value, "未发送的纠正草稿");
  await click(/以新原文继续/); assert.deepEqual(fake.updates, [{ expectedRevision: 4, sourceText: "已编辑的新原文" }]);
  assert.equal(fake.server.messages[0]?.text, "已积累的术语解释");
  assert.equal(JSON.parse(dom.localStorage.getItem(scope.storageKey)!).sessionId, fake.server.id);
  await unmount(); await render(fake, { sourceText: "已编辑的新原文" });
  assert.equal(dom.document.querySelector("textarea")?.value, "未发送的纠正草稿"); assert.match(dom.document.body.textContent ?? "", /已积累的术语解释/);
});

test("ambiguous submission preserves draft and reuses its idempotency key only after explicit refresh", async () => {
  const fake = fakeClient(); await seed(fake);
  const start = fake.client.startTurn; let failed: UnderstandingTurnRequest | undefined;
  fake.client.startTurn = async (id, input, signal) => { if (!failed) { failed = input; throw new UnderstandingClientError("等待超时，状态尚未确认", undefined, "timeout"); } return start(id, input, signal); };
  await render(fake); await fill("超时也不能丢失这段纠正。"); await toggle(/允许本轮/); await click(/让 Agent 继续理解/);
  assert.equal(dom.document.querySelector("textarea")?.value, "超时也不能丢失这段纠正。"); assert.equal(button(/让 Agent 继续理解/).disabled, true);
  await click(/刷新状态/); await toggle(/允许本轮/); await click(/让 Agent 继续理解/);
  assert.equal(fake.turns[0]?.idempotencyKey, failed?.idempotencyKey); assert.equal(fake.turns.length, 1);
});

test("running shows last progress and elapsed time; cancellation ignores a late poll and retains draft", async () => {
  const fake = fakeClient(); const received: Array<ConfirmedWritingProjectContext | undefined> = [];
  await seed(fake, { phase: "running", events: [{ sequence: 1, kind: "thinking", label: "正在整理合成术语", at: new Date(Date.now() - 45_000).toISOString() }] }, "正在编辑的下一条补充");
  const get = fake.client.getSession; let calls = 0; let resolvePoll: ((value: UnderstandingSession) => void) | undefined;
  fake.client.getSession = async (id, signal) => { calls++; return calls === 1 ? get(id, signal) : new Promise(resolve => { resolvePoll = resolve; }); };
  await render(fake, { onConfirmed: value => received.push(value) }); await waitFor(() => Boolean(resolvePoll));
  assert.match(dom.document.body.textContent ?? "", /正在整理合成术语/); assert.match(dom.document.body.textContent ?? "", /暂时没有新的进度/);
  await click(/停止本轮/); assert.match(dom.document.body.textContent ?? "", /本轮已停止/);
  const late = fixtureSession({ ...fake.server, phase: "confirmed", revision: 9, understanding: fixtureUnderstanding, summaryHash: "late", confirmation: { revision: 9, summaryHash: "late", confirmedAt: new Date().toISOString() } });
  await flush(() => resolvePoll?.(late));
  assert.equal(received.at(-1), undefined); assert.match(dom.document.body.textContent ?? "", /本轮已停止/);
  assert.equal(dom.document.querySelector("textarea")?.value, "正在编辑的下一条补充");
});

test("revoked context is labelled as continued history and selections keep their original server labels", async () => {
  const fake = fakeClient();
  const at = new Date().toISOString();
  await seed(fake, { phase: "idle", turnCount: 3,
    grants: [{ id: "revoked", path: "/synthetic/only", label: "Fixture", createdAt: at, revokedAt: at }],
    evidence: [{ id: "ev_fixture", grantId: "revoked", path: "flow.ts", hash: "synthetic", startLine: 1, endLine: 2, excerpt: "", collectedAt: at }],
    messages: [{ id: "old-question", role: "agent", text: "Earlier question", at, question: { id: "old", text: "Earlier wording", why: "", allowMultiple: false, options: [{ id: "a", label: "WRONG_REUSED_LABEL" }] } },
      { id: "answer", role: "user", text: "已选择（服务端核对选项）：CORRECT_ORIGINAL_LABEL", at, selectedOptionIds: ["a"] }],
  });
  await render(fake);
  assert.match(dom.document.body.textContent ?? "", /等待继续对齐/);
  assert.match(dom.document.body.textContent ?? "", /此材料已撤销或不再用于后续推理/);
  assert.match(dom.document.body.textContent ?? "", /CORRECT_ORIGINAL_LABEL/);
  assert.doesNotMatch(dom.document.body.textContent ?? "", /WRONG_REUSED_LABEL/);
});

test("project claims open their own source excerpt and a replaced project field stays out of the writing handoff", async () => {
  const fake = fakeClient(), at = "2026-11-20T09:00:00Z";
  const original = "旧原文记录了未经核对的上线职责。", correction = "联调环境按请求编号去重。";
  const note = "使用 Redis 回放了仓储重复请求。";
  const statement = "用户更新了项目原文：\n这是我的独立补充。";
  const messages: UnderstandingSession["messages"] = [
    { id: "first", role: "user", at, text: original },
    { id: "legacy", role: "user", at, text: "用户更新了项目原文：\n旧更正仍误写生产指标。" },
    { id: "answer", role: "user", at, text: statement, selectedOptionIds: [] },
    { id: "replacement", role: "user", at, text: "用户更新了项目原文：\n" + correction, supersedesSourceId: "legacy" },
  ];
  await seed(fake, { phase: "awaiting-confirmation", sourceText: correction, messages,
    grants: [{ id: "folder", path: "fixture", label: "仓储", createdAt: at }],
    evidence: [{ id: "ev_replay", path: "recording.md", grantId: "folder", hash: "a".repeat(64), startLine: 2, endLine: 2, excerpt: note, collectedAt: at }],
    understanding: { ...fixtureUnderstanding, claims: [{ id: "replay", kind: "documentation", text: "仓储联调材料记录了回放。", evidenceIds: ["ev_replay"] }] },
  });
  await render(fake, { sourceText: correction });
  assert.equal(dom.document.querySelectorAll(".understanding-history li strong").length, 4);
  assert.equal([...dom.document.querySelectorAll(".understanding-history li strong")].filter(label => label.textContent?.includes("已替换")).length, 2);
  assert.equal(extractUnderstandingUserSupplement(fake.server), statement + "\n" + correction);
  assert.equal(extractUnderstandingUserSupplement(fake.server, "", false), statement, "confirmed source is already supplied separately; do not duplicate it as personal supplement");
  const reference = [...dom.document.querySelectorAll("summary")].find(label => label.textContent?.includes("查看这项结论的 1 处依据"))!;
  assert.ok(reference);
  await flush(() => {
    const panel = reference.parentElement!;
    panel.setAttribute("open", "");
    panel.dispatchEvent(new dom.Event("toggle"));
  });
  await waitFor(() => reference.parentElement?.querySelector("pre")?.textContent === note);
  assert.match(reference.parentElement!.textContent ?? "", /recording\.md · 第 2–2 行/);
  assert.ok((reference.parentElement!.textContent ?? "").includes("a".repeat(64)));
});

test("vague, team-only and contradictory answers do not become personal implementation, concrete mixed work is retained", () => {
  const draft={...emptyContributionDraft(), stage:"implementation" as const};
  for (const answer of ["参与项目开发。","团队实现了批量导入。","这不是我做的，其他同事负责实现。","我只做了接口设计，没有参与实现。","不确定。","I did not implement the importer."]) {
    assert.equal(contributionSupplement({...draft,answer}),undefined,answer);
  }
  for(const answer of ["我负责导入校验和集成测试。部署由平台团队负责。","团队负责导入，我只编写了回归测试。","我没有参与部署，仅实现了输入校验。","设计由同事完成，我负责落地校验接口。"]) {
    assert.ok(contributionSupplement({...draft,answer})?.includes(answer),answer);
  }
  assert.ok(contributionSupplement({...draft, stage:"design", answer:"我只参与方案设计，没有参与实现。"}));
});

test("the contribution card asks for missing details, respects correction and lets a concrete self-report through without a repo", async () => {
  const fake=fakeClient(); const sent:string[]=[];
  const understanding={...fixtureUnderstanding,contributionLeads:[{id:"import",title:"批量导入",category:"challenge" as const,
    evidenceIds:["msg-1"],hypothesis:"可能负责导入",question:"导入失败时怎么处理？",options:["参与项目开发。"]}]};
  await seed(fake,{phase:"confirmed",revision:3,summaryHash:"v3",confirmation:{revision:3,summaryHash:"v3",confirmedAt:"2026-12-15"},
    messages:[{id:"msg-1",role:"user",text:"参与项目开发。",at:"2026-12-15"}],understanding});
  await render(fake,{onContribution:value=>sent.push(value)});
  await click(/^参与项目开发。$/);
  await flush(()=>{const field=dom.document.querySelector('select[id$="-stage"]')!;(field as unknown as HTMLSelectElement).value="implementation";field.dispatchEvent(new dom.Event("change",{bubbles:true}));});
  const box=dom.document.querySelector(".contribution-lead")!;
  assert.match(box.querySelector('[role="status"]')?.textContent??"",/本人|你具体/);
  assert.ok(button(/带入伴写/).disabled);
  await fill("我负责导入校验和集成测试。部署由平台团队负责。");
  assert.match(box.querySelector('[role="status"]')?.textContent??"",/验证|测试.*结果/);
  await click(/围绕这条线索继续问/);
  const compose=dom.document.querySelector(".understanding-compose textarea") as unknown as HTMLTextAreaElement;
  assert.match(compose.value,/导入失败.*|我负责导入校验/);
  assert.match(compose.value,/平台团队负责/);
  assert.match(compose.value,/验证|测试.*结果/);
  assert.equal(fake.turns.length,0);
  assert.equal(extractUnderstandingUserSupplement(undefined,compose.value),"","discussion preview is not evidence");
  await toggle(/我确认这些是我的实际经历/);
  await click(/带入伴写/);
  assert.equal(sent.length,1);
  assert.match(sent[0]!,/本人确认的动作：我负责导入校验和集成测试。部署由平台团队负责/);
  assert.doesNotMatch(sent[0]!,/可能负责导入|导入失败时/);
});

test("writing keeps separate user notes but excludes both generations of unconfirmed contribution discussions", () => {
  const at = "2026-12-15";
  const session = fixtureSession({ messages: [
    { id: "source", role: "user", text: sourceText, at },
    { id: "legacy", role: "user", text: [
      "我负责 CSV 解析。", "",
      "请继续核对这条贡献线索，不要把假设当事实：你是否独立实现部署？",
      "我的回答：不确定。", "认领状态：implementation",
    ].join("\n"), at },
    { id: "new", role: "user", text: [
      "请继续核对这条贡献线索，不要把假设当事实：是否拥有整个项目？",
      "我的回答（待核对）：我在核对。", "第二行暂未确认。", "",
      "请优先追问：如何验证？", "部署由平台团队负责。",
      "已选择（服务端核对选项）：负责整个项目",
    ].join("\n"), selectedOptionIds: ["opt"], at },
  ] });
  assert.equal(extractUnderstandingUserSupplement(session, "", false), "我负责 CSV 解析。\n部署由平台团队负责。");
});

test("choosing a negative option after an action requires clarification before contribution handoff", () => {
  for (const answer of ["我编写了导入校验。\n不是我做的", "我负责导入校验。\n不确定。", "我设计了导入方案，没有参与实现。", "我做了接口设计。"]) {
    assert.equal(contributionSupplement({ ...emptyContributionDraft(), stage: "implementation", answer }), undefined);
  }
});

test("quantified answers prompt for a baseline while verified examples prompt for boundaries", () => {
  const draft = { ...emptyContributionDraft(), stage: "implementation" as const };
  const metric = reviewContributionDraft({ ...draft, answer: "我优化了校验规则，吞吐提升了 40%。" });
  assert.match(metric.prompt, /基线|优化前/);
  assert.match(metric.supplement!, /40%/);
  const replay = reviewContributionDraft({ ...draft, answer: "我编写了校验，用错误行回放验证，结果与预期一致。" });
  assert.match(replay.prompt, /边界|例外|未覆盖/);
});

test("a technology, a denial or another actor never serves as a personal action", () => {
  const draft = { ...emptyContributionDraft(), stage: "implementation" as const };
  const unsupported = [
    "我不负责项目开发", "该工作由平台组负责", "Python", "我并未实现批内去重。", "线上由平台组执行发布。",
    "我们团队实现了交易对账。", "我让同事实现了异常恢复。", "我只是参与了项目开发。", "系统支持导入并能校验。",
  ];
  assert.deepEqual(unsupported.filter(answer => contributionSupplement({ ...draft, answer })), []);
});

test("a concrete personal action can include a location, a team beneficiary or a division of work", () => {
  const draft = { ...emptyContributionDraft(), stage: "implementation" as const };
  const supported = [
    "团队负责部署，我在本地验证了异常恢复。", "我给团队编写了校验脚本。", "我为平台组整理了异常回放用例。",
    "我负责导入校验和集成测试。部署由平台团队负责。", "用 Python 编写了批量导入检查。", "只改了错误行提示。",
    "我在测试环境中回放了错误行。", "I built a validation script for the team.",
  ];
  assert.deepEqual(supported.filter(answer => !contributionSupplement({ ...draft, answer })?.includes(answer)), []);
});

function previewContribution(stage: "implementation" | "design", answer: string, proposedText: string) {
  const supplement = contributionSupplement({ ...emptyContributionDraft(), stage, answer });
  assert.ok(supplement, answer);
  assert.equal(isDesignOnlyContribution([supplement]), stage === "design", supplement);
  return parseWritingReply(JSON.stringify({ questions: [], rationale: "fixture", evidenceQuotes: [answer], proposedText }), {
    targetRef: { kind: "claim_text", locale: "zh" },
    text: "参与项目开发。",
  }, supplement).proposedText;
}

for (const [answer, candidate] of [
  ["我用 JavaScript 校验金额，在单次导入内按客户编号和单号去重。", "用 JavaScript 校验金额，在单次导入内按客户编号和单号去重。"],
  ["我增加唯一索引，防止重复提交。", "增加唯一索引，防止重复提交。"],
  ["我在本地执行了三条自动化测试。", "在本地执行了三条自动化测试。"],
  ["我按客户编号和单号去重。", "按客户编号和单号去重。"],
  ["我负责导入校验。", "负责导入校验。"],
] as const) {
  test("the contribution card and core preserve a self-reported action: " + answer, () => {
    assert.equal(previewContribution("implementation", answer, candidate), candidate);
  });
}

test("the contribution card and core keep design separate from development", () => {
  assert.equal(previewContribution("design", "我设计了导入流程。", "开发导入流程。"), undefined);
  assert.equal(previewContribution("design", "我设计了导入流程。", "设计导入流程。"), "设计导入流程。");
});

test("one local fact card replaces the duplicate database contribution and never sends a turn or writes into the resume", async () => {
  const fake = fakeClient();
  const question = {id:"database",text:"你最后一句没写完，RCS 系统实际使用的数据库是什么？",why:"补全项目技术栈",allowMultiple:false,options:[{id:"sql",label:"SQL Server"},{id:"my",label:"MySQL"},{id:"other",label:"其他（请说明）"}]};
  await seed(fake,{turnCount:1,phase:"awaiting-answer",question,messages:[{id:"original",role:"user",text:sourceText,at:"2026-12-16"}],understanding:{...fixtureUnderstanding,contributionLeads:[{id:"db",title:"补全数据库技术栈",hypothesis:"数据库类型未明",category:"responsibility",evidenceIds:["source"],question:"RCS 系统实际使用的数据库是什么？",options:["SQL Server","MySQL"]}]}});
  let saves=0,writes=0;
  fake.client.recordFact=async (_id,input)=>{
    saves++;
    assert.deepEqual(input.selectedOptionIds,["sql"]);
    const original=fake.server.messages[0]!;
    return fake.change({phase:"idle",question:undefined,messages:[...fake.server.messages,{id:"fact",role:"user",at:original.at,text:"项目事实：SQL Server",projectFact:{question,answer:"SQL Server",sourceMessageId:original.id}}]});
  };
  await render(fake,{onContribution(){writes++;},onCompleteToWriting(){writes++;}});
  assert.equal(dom.document.querySelectorAll(".understanding-fact-card").length,1);
  assert.equal(dom.document.querySelectorAll(".contribution-lead").length,0);
  const choice=dom.document.querySelector('.understanding-fact-card input[value="sql"]')!;
  await flush(()=>(choice as unknown as HTMLInputElement).click());
  assert.equal(saves,0,"selecting is not confirmation");
  await click(/^确认项目事实$/);
  assert.equal(saves,1);
  assert.equal(fake.turns.length,0);
  assert.equal(writes,0);
  assert.equal(extractUnderstandingUserSupplement(fake.server,"",false),"");
  assert.match(dom.document.querySelector(".understanding-fact-receipts")?.textContent??"",/SQL Server/);
  await unmount();
  await render(fake);
  assert.match(dom.document.querySelector(".understanding-fact-receipts")?.textContent??"",/SQL Server/);
});
