import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after, afterEach, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { AgentPlansService } from "../../agent-host/src/plans/service.js";
import type { AgentPlanCommand, AgentPlanCreate } from "@better-me/agent-contracts";

const dom = new Window({ url: "http://practice-plan.invalid" });
for (const [key, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    return next(url, context);
  },
});
const { createElement: h, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GrowthGoalControl, GrowthGoalPicker } = await import("../src/components/GrowthGoalControl");
const { localDay, recommendGrowth } = await import("../src/components/GrowthRecommendation");
const { activatePrincipal } = await import("../src/lib/identity");
const { defaultAgentPlanClient: client, createAgentPlanClient } = await import("../src/services/agent-plan-client");
const owner = { id: "2eaf9000-1001-4498-9600-000000000001", username: "practice", displayName: "Example" };
const lease = { session: "practice", valid: async () => true };
const host = document.createElement("div");
document.body.append(host);
let root: ReturnType<typeof createRoot>;
const inputs = { title: "可靠交付", objective: "练习故障排查", next: "复盘一条失败日志", target: 2, attemptKey: "private-chat-message" };
const dirs: string[] = [];

async function setup(t: TestContext) {
  activatePrincipal(owner);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bm-practice-plan-"));
  dirs.push(directory);
  const service = new AgentPlansService({ ownerId: owner.id, directory });
  const writes: (AgentPlanCommand | AgentPlanCreate)[] = [];
  t.mock.method(client, "list", () => service.list(lease));
  t.mock.method(client, "get", (id: string) => service.get(id, lease));
  t.mock.method(client, "create", (input: AgentPlanCreate) => {
    writes.push(input);
    return service.create(input, lease);
  });
  t.mock.method(client, "command", (id: string, cmd: AgentPlanCommand) => {
    writes.push(cmd);
    return service.command(id, cmd, lease);
  });
  root = createRoot(host);
  return { service, writes };
}

async function flush(fn: () => void = () => {}) {
  await act(async () => { fn(); await delay(10); });
}

async function expectText(pattern: RegExp) {
  for (let i = 0; i < 120 && !pattern.test(host.textContent ?? ""); i++) await flush();
  assert.match(host.textContent ?? "", pattern);
}

async function click(label: string, twice = false) {
  const ready = () => [...host.querySelectorAll("button")].find(b => b.textContent?.includes(label) && !b.disabled);
  for (let i = 0; i < 120 && !ready(); i++) await flush();
  const button = ready();
  assert.ok(button && !button.disabled, host.innerHTML);
  await flush(() => { button.click(); if (twice) button.click(); });
}

afterEach(async () => {
  await flush(() => root.unmount());
  activatePrincipal(undefined);
});
after(async () => {
  hooks.deregister();
  await Promise.all(dirs.map(dir => fs.rm(dir, { recursive: true, force: true })));
  await dom.happyDOM.abort();
});

function edit(selector: string, value: string) {
  const node = host.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
  assert.ok(node, host.innerHTML);
  const type = node.tagName === "SELECT" ? dom.HTMLSelectElement : node.tagName === "TEXTAREA" ? dom.HTMLTextAreaElement : dom.HTMLInputElement;
  Object.getOwnPropertyDescriptor(type.prototype, "value")?.set?.call(node, value);
  node.dispatchEvent(new dom.Event("input", { bubbles: true }) as unknown as Event);
  node.dispatchEvent(new dom.Event("change", { bubbles: true }) as unknown as Event);
}

test("confirms arbitrary goals, records only an explicit self-report and resumes a named goal from a fresh conversation", async t => {
  const { service, writes } = await setup(t);
  const drafts: string[] = [];
  const onStageDraft = (draft: string) => { drafts.push(draft); return true; };
  const render = () => root.render(h(GrowthGoalControl, { ...inputs, onStageDraft }));
  await flush(render);
  await expectText(/加入成长计划/);
  for (const text of [inputs.title, inputs.objective, inputs.next, "2"]) assert.ok(host.textContent?.includes(text));
  assert.equal(writes.length, 0);
  await click("加入成长计划", true);
  await expectText(/记录完成一次/);
  assert.equal(writes.length, 1);
  const [summary] = await service.list(lease);
  assert.ok(summary);
  const initial = await service.get(summary.id, lease);
  assert.equal(initial.sprint.todayFocusIds.length, 1);
  assert.equal(initial.plan.northStar, inputs.objective);
  assert.equal(initial.plan.milestones[0]!.exitGates[0]!.label, inputs.next);
  await click("记录完成一次", true);
  await expectText(/1\s*\/\s*2/);
  await click("安排复习");
  assert.equal(writes.length, 2);
  const future = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
  await flush(() => {
    edit('input[type="date"]', future);
    edit('input[type="number"]', "25");
  });
  await click("确认安排");
  await expectText(new RegExp(future));
  const updated = await service.get(summary.id, lease);
  assert.equal(updated.sprint.actions.length, 2);
  assert.ok(updated.sprint.actions.find(a => a.status === "queued" && a.dueDate === future && a.estimatedMinutes === 25));
  assert.doesNotMatch(JSON.stringify(writes), /private-chat-message|英语|口语|写作/);
  assert.equal(drafts.length, 0);
  await flush(() => root.render(null));
  await flush(render);
  await expectText(/1\s*\/\s*2/);
  assert.doesNotMatch(host.textContent!, /记录完成一次|安排复习/);
  await flush(() => root.render(h(GrowthGoalPicker, { onStageDraft })));
  await click("继续成长");
  await click("起草继续请求");
  assert.match(drafts[0]!, /可靠交付/);
  assert.match(drafts[0]!, /1\s*\/\s*2/);
  assert.match(drafts[0]!, /复盘一条失败日志/);
  assert.match(drafts[0]!, new RegExp(future));
  assert.equal(writes.length, 3);
  await flush(() => root.render(h(GrowthGoalControl, { ...inputs, title: "改名的目标", target: 9, attemptKey: "fresh" })));
  await expectText(/加入成长计划/);
  await flush(() => edit("select", summary.id));
  await click("记录完成一次");
  await expectText(/2\s*\/\s*2/);
  assert.doesNotMatch(host.textContent!, /记录完成一次/);
  const final = await service.get(summary.id, lease);
  assert.equal(final.sprint.actions.filter(a => a.status === "done").length, 1);
  assert.equal(final.plan.milestones[0]!.status, "achieved");
  assert.equal((await service.list(lease)).length, 1);
});

test("reconciles a lost receipt by reading progress without blindly reposting", async t => {
  const { service } = await setup(t);
  let commands = 0;
  t.mock.method(client, "command", async (id: string, cmd: AgentPlanCommand) => {
    commands++;
    await service.command(id, cmd, lease);
    throw new Error("lost receipt");
  });
  await flush(() => root.render(h(GrowthGoalControl, inputs)));
  await click("加入成长计划");
  await click("记录完成一次");
  await expectText(/未确认/);
  await click("刷新进度");
  await expectText(/1\s*\/\s*2/);
  assert.equal(commands, 1);
  assert.doesNotMatch(host.textContent!, /记录完成一次/);
});

test("picker does not expose unrelated plans and account switching invalidates old controls", async t => {
  const { service, writes } = await setup(t);
  await service.create({ title: "private-other", requestId: "outside", northStar: "other" }, lease);
  await flush(() => root.render(h(GrowthGoalPicker, {})));
  await flush();
  assert.equal(host.textContent, "");
  await flush(() => root.render(h(GrowthGoalControl, { ...inputs, title: "针织", objective: "花样", next: "织围巾", target: 7 })));
  await click("加入成长计划");
  await expectText(/0\s*\/\s*7/);
  assert.doesNotMatch(host.textContent!, /private-other/);
  await flush(() => activatePrincipal({ ...owner, id: "2eaf9000-1001-4498-9600-000000000002" }));
  assert.doesNotMatch(host.textContent!, /针织|记录完成一次|起草继续/);
  assert.equal(writes.length, 1);
});

test("invalid goal payloads never offer writes and a missing attempt cannot sign off a completion", async t => {
  const { writes } = await setup(t);
  for (const invalid of [
    { title: " " }, { title: "x".repeat(141) }, { objective: "x".repeat(401) }, { next: "x".repeat(241) },
    { next: "" }, { next: "<script>no</script>" }, { target: 0 }, { target: 2.5 }, { target: 366 },
  ]) {
    await flush(() => root.render(h(GrowthGoalControl, { ...inputs, ...invalid })));
    await flush();
    assert.doesNotMatch(host.textContent!, /加入成长计划|记录完成一次/);
  }
  await flush(() => root.render(h(GrowthGoalControl, { ...inputs, attemptKey: "" })));
  assert.doesNotMatch(host.textContent!, /记录完成一次/);
  assert.equal(writes.length, 0);
});

test("feedback changes the preview before saving, and a staged Agent revision returns to the same goal across chats", async t => {
  const { service, writes } = await setup(t);
  const drafts: string[] = [];
  const onStageDraft = (draft: string) => { drafts.push(draft); return true; };
  await flush(() => root.render(h(GrowthGoalControl, { ...inputs, onStageDraft })));
  await click("加入成长计划");
  await click("记录完成一次");
  await expectText(/1\s*\/\s*2/);
  const [summary] = await service.list(lease);
  assert.ok(summary);
  await click("调整下一步");
  const field = (label: string) => host.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!;
  await flush(() => edit('select[aria-label="这次感受"]', "easy"));
  const easyDate = field("建议复习日").value;
  await flush(() => {
    edit('select[aria-label="这次感受"]', "hard");
    edit('input[aria-label="单次可用分钟"]', "12");
  });
  assert.ok(field("建议复习日").value < easyDate);
  assert.ok(+field("复习分钟").value <= 12);
  assert.match(field("调整后的下一步").value, /复盘一条失败日志/);
  const adjusted = field("调整后的下一步").value;
  assert.notEqual(adjusted, inputs.next);
  await click("取消");
  assert.equal(writes.length, 2);
  await click("调整下一步");
  await flush(() => {
    edit('select[aria-label="这次感受"]', "hard");
    edit('input[aria-label="单次可用分钟"]', "12");
  });
  await click("确认调整", true);
  await expectText(/已调整|调整历史/);
  assert.equal(writes.length, 3);
  const after = await service.get(summary.id, lease);
  assert.equal(after.plan.milestones[0]?.description, adjusted);
  assert.equal(after.plan.replanLog.at(-1)?.growth?.feedback, "hard");
  assert.equal(after.plan.replanLog.at(-1)?.growth?.preferredMinutes, 12);
  assert.equal(drafts.length, 0);
  await flush(() => root.render(h(GrowthGoalPicker, { onStageDraft })));
  await click("继续成长");
  await expectText(/1\s*\/\s*2/);
  await click("起草继续请求");
  const sourceRequest = drafts[0]!;
  const data = sourceRequest.split("\n\n[Goal feedback]\n")[1]!;
  assert.ok(data && data.length <= 1800);
  assert.doesNotMatch(data, /\n|private-chat-message|ap_[\da-f]{32}|evidenceRef|ownerId/);
  const parsed = JSON.parse(data);
  assert.equal(parsed.feedback, "hard");
  assert.equal(parsed.preferredMinutes, 12);
  assert.equal(parsed.revision, after.plan.revision);
  assert.equal(parsed.progress, "1/2");
  assert.ok(parsed.reviewDate && parsed.lastPractice && parsed.suggestion);
  const suggestion = { ...inputs, next: "对照两条日志，找出第一个不同事件", attemptKey: "fresh-reply", sourceRequest, onStageDraft };
  await flush(() => root.render(h(GrowthGoalControl, { ...suggestion, title: "其他目标" })));
  await expectText(/无法核对原目标/);
  assert.doesNotMatch(host.textContent!, /查看 Agent 建议|加入成长计划/);
  await flush(() => root.render(h(GrowthGoalControl, suggestion)));
  await expectText(/查看 Agent 建议/);
  assert.doesNotMatch(host.textContent!, /加入成长计划/);
  await click("查看 Agent 建议");
  assert.equal(field("调整后的下一步").value, suggestion.next);
  assert.equal(writes.length, 3);
  await click("确认调整", true);
  await expectText(/已采纳本次调整/);
  assert.ok(host.textContent?.includes(suggestion.next));
  const final = await service.get(summary.id, lease);
  assert.equal((await service.list(lease)).length, 1);
  assert.equal(final.plan.title, inputs.title);
  assert.equal(final.plan.milestones[0]!.description, suggestion.next);
  assert.equal(final.plan.milestones[0]!.exitGates[0]!.currentValue, 1);
  assert.equal(final.sprint.actions.filter(a => a.target?.params?.goal === summary.id).length, 1);
  assert.equal(final.plan.replanLog.length, 3);
  await flush(() => root.render(null));
  await flush(() => root.render(h(GrowthGoalControl, { ...suggestion, attemptKey: "stale-reply" })));
  await expectText(/计划已变化/);
  assert.doesNotMatch(host.textContent!, /查看 Agent 建议|加入成长计划/);
  assert.equal(writes.length, 4);
});

test("a misplaced or malformed feedback request cannot bind or create another goal", async t => {
  const { writes } = await setup(t);
  for (const sourceRequest of ["review\n\n[Goal feedback]\n{}", "review\n\n[Goal feedback]\ninvalid"]) {
    await flush(() => root.render(h(GrowthGoalControl, { ...inputs, sourceRequest })));
    await expectText(/无法核对原目标/);
    assert.doesNotMatch(host.textContent!, /加入成长计划|确认调整|记录完成一次/);
  }
  assert.equal(writes.length, 0);
});

test("an open proposal refreshes on a confirmed planner write and cannot overwrite the newer revision", async t => {
  const { service, writes } = await setup(t);
  let draft = "";
  const onStageDraft = (text: string) => { draft = text; return true; };
  await flush(() => root.render(h(GrowthGoalControl, { ...inputs, onStageDraft })));
  await click("加入成长计划");
  await click("起草继续请求");
  await flush(() => root.render(h(GrowthGoalControl, {
    ...inputs, next: "先判断异常属于哪一类", sourceRequest: draft, attemptKey: "second", onStageDraft,
  })));
  await click("查看 Agent 建议");
  await flush(() => edit("textarea", "保留未提交的修改"));
  const [summary] = await service.list(lease);
  assert.ok(summary);
  const other = createAgentPlanClient({
    baseUrl: "http://practice-plan.invalid",
    fetch: async (_url, init) => Response.json({ bundle: await service.command(summary.id, JSON.parse(String(init?.body)), lease) }),
  });
  await act(async () => {
    await other.command(summary.id, {
      kind: "update_north_star", requestId: "external", expectedRevision: 1, constraints: { weeklyHours: 2 },
    });
  });
  await expectText(/计划已变化/);
  assert.doesNotMatch(host.textContent!, /确认调整|加入成长计划|记录完成一次/);
  assert.equal(host.querySelector("textarea")?.value, "保留未提交的修改");
  assert.equal(writes.length, 1);
  await click("取消");
  await click("起草继续请求");
  assert.equal(JSON.parse(draft.split("[Goal feedback]\n")[1]!).weeklyHours, 2);
});

test("elapsed days, real spacing and available time affect the proposed practice, never the recorded count", async t => {
  const { service, writes } = await setup(t);
  await flush(() => root.render(h(GrowthGoalControl, { ...inputs, target: 10 })));
  await click("加入成长计划");
  await click("记录完成一次");
  await expectText(/1\s*\/\s*10/);
  const [summary] = await service.list(lease);
  assert.ok(summary);
  const bundle = await service.get(summary.id, lease);
  const gate = bundle.plan.milestones[0]!.exitGates[0]!;
  const report = gate.evidenceRefs[0]!;
  const tr = (zh: string) => zh;
  const day = localDay(new Date(report.recordedAt));
  const due = new Date(Date.parse(day) + 10 * 86400000).toISOString().slice(0, 10);
  const current = recommendGrowth(bundle, gate, inputs.next, tr, "steady", 25, day);
  const late = recommendGrowth(bundle, gate, inputs.next, tr, "steady", 25, due);
  assert.ok(current.reviewDate > day);
  assert.equal(late.reviewDate, due);
  assert.notEqual(current.next, late.next);
  const busy = recommendGrowth({ ...bundle, sprint: { ...bundle.sprint, capacityMinutes: 30 } }, gate, inputs.next, tr, "steady", 25, day);
  assert.ok(busy.reviewMinutes < current.reviewMinutes);
  const earlier = { ...report, recordedAt: new Date(Date.parse(report.recordedAt) - 4 * 86400000).toISOString() };
  const spaced = recommendGrowth(bundle, { ...gate, currentValue: 2, evidenceRefs: [earlier, report] }, inputs.next, tr, "steady", 25, day);
  assert.ok(spaced.reviewDate > current.reviewDate);
  assert.equal(writes.length, 2);
  assert.equal(gate.currentValue, 1);
});

test("a genuine extension from 1/1 closes its queued work at 2/2 while keeping the pending review", async t => {
  const { service } = await setup(t);
  let sourceRequest = "";
  const onStageDraft = (text: string) => { sourceRequest = text; return true; };
  await flush(() => root.render(h(GrowthGoalControl, { ...inputs, target: 1, onStageDraft })));
  await click("加入成长计划");
  await click("记录完成一次");
  await expectText(/1\/1/);
  await click("起草继续请求");
  await flush(() => root.render(h(GrowthGoalControl, { ...inputs, sourceRequest, attemptKey: "extended", onStageDraft })));
  await click("查看 Agent 建议");
  await click("确认调整");
  await expectText(/已采纳本次调整/);
  const [summary] = await service.list(lease);
  assert.ok(summary);
  const extended = await service.get(summary.id, lease);
  const queued = extended.sprint.actions.find(a => a.exitGateId && a.status === "queued");
  assert.ok(queued);
  await click("记录完成一次");
  await expectText(/2\/2/);
  const achieved = await service.get(summary.id, lease);
  assert.equal(achieved.sprint.actions.find(a => a.id === queued.id)?.status, "done");
  assert.equal(achieved.sprint.actions.find(a => a.target?.params?.goal === summary.id)?.status, "queued");
  await click("起草继续请求");
  for (const target of [2, 1]) {
    await flush(() => root.render(h(GrowthGoalControl, { ...inputs, target, sourceRequest, attemptKey: "repeat" + target })));
    await expectText(/调整下一步/);
    assert.doesNotMatch(host.textContent!, /查看 Agent 建议/);
  }
});

test("a manual edit survives an uncertain write and only retries the identical request after a matching read", async t => {
  const { service } = await setup(t);
  const sent: AgentPlanCommand[] = [];
  t.mock.method(client, "command", async (id: string, cmd: AgentPlanCommand) => {
    sent.push(cmd);
    if (sent.length === 1) throw Error("lost");
    return service.command(id, cmd, lease);
  });
  await flush(() => root.render(h(GrowthGoalControl, inputs)));
  await click("加入成长计划");
  await click("调整下一步");
  await flush(() => edit("textarea", "回看错误日志里的第一条异常"));
  await click("确认调整");
  await expectText(/核对调整/);
  assert.equal(host.querySelector("textarea")?.value, "回看错误日志里的第一条异常");
  assert.equal(sent.length, 1);
  assert.equal(host.querySelector("textarea")?.disabled,true);
  await click("核对调整");
  await expectText(/版本未变/);
  assert.equal(host.querySelector("textarea")?.disabled,false);
  await click("确认调整");
  await expectText(/调整历史/);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0]);
});

test("a lost adjustment receipt is recovered by reading the matching history entry, without a second write", async t => {
  const { service } = await setup(t);
  let commands = 0;
  t.mock.method(client, "command", async (id: string, cmd: AgentPlanCommand) => {
    commands++;
    await service.command(id, cmd, lease);
    throw Error("lost receipt");
  });
  await flush(() => root.render(h(GrowthGoalControl, inputs)));
  await click("加入成长计划");
  await click("调整下一步");
  await flush(() => edit("textarea", "先提取导致失败的条件"));
  await click("确认调整", true);
  await expectText(/核对调整/);
  assert.equal(host.querySelector("textarea")?.value, "先提取导致失败的条件");
  assert.equal(host.querySelector("textarea")?.disabled,true);
  await click("核对调整");
  await expectText(/调整历史/);
  assert.equal(commands, 1);
  assert.equal(host.querySelector("textarea"), null);
  assert.match(host.textContent!, /下一步 · 先提取导致失败的条件/);
});

test("an ordinary reply cannot raise an unfinished goal or lower its target",async t=>{
  await setup(t);
  await flush(() => root.render(h(GrowthGoalControl, inputs)));
  await click("加入成长计划");
  await expectText(/0\/2/);
  for(const target of [3,1]) {
    await flush(() => root.render(h(GrowthGoalControl,{...inputs,target,attemptKey:"fresh"+target})));
    await expectText(/调整下一步/);
    assert.doesNotMatch(host.textContent!, /查看 Agent 建议/);
  }
});
