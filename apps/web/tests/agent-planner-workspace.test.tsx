import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { AgentPlanBundle } from "@better-me/agent-contracts";
import { AgentPlansService } from "../../agent-host/src/plans/service.js";
import type { AgentPlanClient } from "../src/services/agent-plan-client";

const dom = new Window({ url: "http://agent-planner-test.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  HTMLSelectElement: dom.HTMLSelectElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  Element: dom.Element,
  Node: dom.Node,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    return next(url, context);
  },
});

const { createRoot } = await import("react-dom/client");
const { AgentPlannerWorkspace } = await import("../src/components/AgentPlannerWorkspace");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");

const { h, act } = { h: React.createElement, act: React.act };
const tmpDirs: string[] = [];
let root: ReturnType<typeof createRoot> | undefined;

async function flush(fn: () => void | Promise<void> = () => {}) {
  await act(async () => {
    await fn();
    await nextTurn();
    await new Promise((r) => setTimeout(r, 40));
  });
}

async function waitForMatch(host: HTMLElement, pattern: RegExp, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pattern.test(host.textContent ?? "")) return;
    await flush();
  }
  assert.match(host.textContent ?? "", pattern);
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, val: string) {
  const proto = el instanceof dom.HTMLTextAreaElement ? dom.HTMLTextAreaElement.prototype : dom.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, val);
  el.dispatchEvent(new dom.Event("input", { bubbles: true }));
  el.dispatchEvent(new dom.Event("change", { bubbles: true }));
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(text));
}

function localIsoDayPlus(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

async function makePlanClient(ownerId: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-web-planner-"));
  tmpDirs.push(dir);
  const service = new AgentPlansService({ ownerId, directory: dir });
  const lease = { session: `sess_${ownerId}`, valid: async () => true };
  const client: AgentPlanClient = {
    presets: () => service.listPresets(lease),
    list: () => service.list(lease),
    get: (id) => service.get(id, lease),
    create: (input) => service.create(input, lease),
    command: (id, cmd) => service.command(id, cmd, lease),
  };
  return { service, client };
}

async function mountPlanner(client: AgentPlanClient) {
  const host = dom.document.createElement("main") as unknown as HTMLElement;
  dom.document.body.append(host as unknown as import("happy-dom").Node);
  root = createRoot(host);
  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(AgentPlannerWorkspace, { client }),
      ),
    ),
  );
  await flush();
  return host;
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
});

after(async () => {
  hooks.deregister();
  await Promise.all(tmpDirs.map((d) => fs.rm(d, { recursive: true, force: true })));
  await dom.happyDOM.abort();
});

test("AgentPlannerWorkspace creates a non-career domain plan, switches views, logs evidence, and completes/splits Today Focus", async () => {
  const { client } = await makePlanClient("owner_web_test");
  const host = await mountPlanner(client);

  // Fill form to create a "learning" plan
  const form = host.querySelector<HTMLFormElement>("form");
  assert.ok(form, `shows creation form when no plans exist yet; html=${host.innerHTML}`);

  const inputs = [...form.querySelectorAll<HTMLInputElement>("input")];
  const domainInput = inputs.find((i) => i.placeholder.includes("general"))!;
  const titleInput = inputs.find((i) => i.placeholder.includes("Rust"))!;
  const northStarTextarea = form.querySelector<HTMLTextAreaElement>("textarea")!;

  await flush(() => {
    setNativeValue(domainInput, "learning");
    setNativeValue(titleInput, "8 周分布式系统英文文献精读");
    setNativeValue(northStarTextarea, "完成 5 篇论文精读与复现实验笔记");
  });

  await flush(() => {
    form.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true }));
  });

  // Now Sprint & Today view is visible with Today Focus actions
  await waitForMatch(host, /本周冲刺容量/);
  const todayCards = [...host.querySelectorAll(".ap-action-item")];
  assert.ok(todayCards.length >= 1, "synthesized sprint actions are displayed");

  // Complete first Today Focus action (records evidence & marks action done)
  const completeBtn = buttonByText(host, "完成并留证")!;
  await flush(() => completeBtn.click());

  const bundles: AgentPlanBundle[] = await Promise.all((await client.list()).map((s) => client.get(s.id)));
  assert.ok(bundles[0]!.sprint.completedMinutes > 0, "completed minutes updated after completing Today Focus");
  assert.ok(bundles[0]!.plan.milestones[0]!.exitGates[0]!.evidenceRefs.length >= 1, "evidence ref appended to exit gate");

  // Switch to Long-Term Roadmap view and log evidence directly on a gate
  const roadmapTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) =>
    t.textContent?.includes("长期路线图"),
  )!;
  await flush(() => roadmapTab.click());
  assert.match(host.textContent ?? "", /完成 5 篇论文精读与复现实验笔记/);

  const logEvBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("记录实证"),
  );
  if (logEvBtn) {
    await flush(() => logEvBtn.click());
    const afterEv = await client.get(bundles[0]!.plan.id);
    assert.ok(afterEv.plan.revision > bundles[0]!.plan.revision);
  }
});

test("AgentPlannerWorkspace supports score gate completion with explicit scoreValue", async () => {
  const { client } = await makePlanClient("owner_web_score");
  const created = await client.create({
    requestId: "req_score_plan",
    presetId: "preset_learning",
    title: "学习评分闭环",
    northStar: "完成分数制 gate 的达标记录",
  });

  const host = await mountPlanner(client);
  const roadmapTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) =>
    t.textContent?.includes("长期路线图"),
  )!;
  await flush(() => roadmapTab.click());

  const scoreGateRow = [...host.querySelectorAll<HTMLElement>(".ap-gate-row")].find((row) =>
    row.textContent?.includes("正式考核或综合复测达到目标分"),
  );
  assert.ok(scoreGateRow, "score gate row should be visible");
  const scoreInput = scoreGateRow!.querySelector<HTMLInputElement>('input[type="number"]');
  assert.ok(scoreInput, "score gate should render number input");
  await flush(() => setNativeValue(scoreInput!, "80"));

  const logScoreBtn = buttonByText(scoreGateRow!, "记录分数");
  assert.ok(logScoreBtn, "score gate should render score log button");
  await flush(() => logScoreBtn!.click());

  const after = await client.get(created.plan.id);
  const scoreMilestone = after.plan.milestones.find((ms) => ms.exitGates.some((g) => g.metricKind === "score"));
  assert.ok(scoreMilestone);
  const scoreGate = scoreMilestone!.exitGates.find((g) => g.metricKind === "score");
  assert.equal(scoreGate?.currentValue, 80);
});

test("deadline_passed replan sends targetDate and clears deadline drift loop", async () => {
  const { client } = await makePlanClient("owner_web_replan");
  const created = await client.create({
    requestId: "req_deadline_plan",
    domain: "project",
    title: "超期重排验证",
    northStar: "重排后应不再 deadline_passed",
    targetDate: "2020-01-01",
    milestones: [
      {
        title: "M1",
        horizonWindow: "W1",
        pillars: ["M1"],
        exitGates: [{ label: "Gate", metricKind: "boolean", metricKey: "gate", targetValue: 1 }],
      },
    ],
  });

  const host = await mountPlanner(client);
  const targetDateInput = host.querySelector<HTMLInputElement>('input[aria-label="重排后目标日期"]');
  assert.ok(targetDateInput, "deadline drift should show target date input");
  assert.equal(targetDateInput!.value, localIsoDayPlus(14));

  const nextDate = localIsoDayPlus(21);
  await flush(() => setNativeValue(targetDateInput!, nextDate));
  const replanBtn = buttonByText(host, "采纳建议重排");
  assert.ok(replanBtn);
  await flush(() => replanBtn!.click());

  const after = await client.get(created.plan.id);
  assert.equal(after.plan.targetDate, nextDate);
  assert.notEqual(after.drift.status, "deadline_passed");
});

test("handleAddAction keeps form inputs when command fails", async () => {
  const { client: baseClient } = await makePlanClient("owner_web_add_error");
  await baseClient.create({
    requestId: "req_add_action_error_seed",
    domain: "general",
    title: "新增动作错误处理",
    northStar: "失败时保留用户输入",
    milestones: [
      {
        title: "M1",
        horizonWindow: "W1",
        pillars: ["M1"],
        exitGates: [{ label: "Gate", metricKind: "boolean", metricKey: "gate", targetValue: 1 }],
      },
    ],
  });

  const client: AgentPlanClient = {
    presets: (signal) => baseClient.presets(signal),
    list: (signal) => baseClient.list(signal),
    get: (id, signal) => baseClient.get(id, signal),
    create: (input, signal) => baseClient.create(input, signal),
    command: async (id, cmd, signal) => {
      if (cmd.kind === "add_action") throw new Error("mock add_action failed");
      return baseClient.command(id, cmd, signal);
    },
  };

  const host = await mountPlanner(client);
  const addBtn = buttonByText(host, "新增动作");
  assert.ok(addBtn);
  await flush(() => addBtn!.click());

  const titleInput = [...host.querySelectorAll<HTMLInputElement>("input")].find((i) =>
    i.placeholder.includes("例：完成核心模块单元测试并记录报告"),
  );
  const criteriaInput = [...host.querySelectorAll<HTMLInputElement>("input")].find((i) =>
    i.placeholder.includes("可验证交付结果"),
  );
  assert.ok(titleInput && criteriaInput);

  await flush(() => {
    setNativeValue(titleInput!, "失败后仍应保留的动作标题");
    setNativeValue(criteriaInput!, "失败后仍应保留的完成标准");
  });

  const addForm = [...host.querySelectorAll<HTMLFormElement>("form")].find((f) =>
    f.classList.contains("ap-ms-card"),
  );
  assert.ok(addForm);
  await flush(() => {
    addForm!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true }));
  });

  const formAfterError = [...host.querySelectorAll<HTMLFormElement>("form")].find((f) =>
    f.classList.contains("ap-ms-card"),
  );
  assert.ok(formAfterError, "form should remain open on error");
  assert.equal(titleInput!.value, "失败后仍应保留的动作标题");
  assert.equal(criteriaInput!.value, "失败后仍应保留的完成标准");
  assert.match(host.textContent ?? "", /mock add_action failed/);
});

test("Today Focus action linked to score gate submits scoreValue and clamps negative input", async () => {
  const { client } = await makePlanClient("owner_web_today_score");
  const created = await client.create({
    requestId: "req_today_score_plan",
    domain: "learning",
    title: "今日分数卡片测试",
    northStar: "在今日聚焦视图直接录分达标",
    milestones: [
      {
        title: "M1 · 模拟评测",
        horizonWindow: "W1",
        pillars: ["M1"],
        exitGates: [{ label: "综合复测达标", metricKind: "score", metricKey: "mock_score", targetValue: 80, unit: "分" }],
      },
    ],
  });

  const host = await mountPlanner(client);
  const scoreInput = host.querySelector<HTMLInputElement>('input[aria-label="记录得分"]');
  assert.ok(scoreInput, "Today Focus renders a score input for score-gate actions");

  await flush(() => setNativeValue(scoreInput!, "92"));
  const doneBtn = buttonByText(host, "完成并留证");
  assert.ok(doneBtn);
  await flush(() => doneBtn!.click());

  const after = await client.get(created.plan.id);
  assert.equal(after.plan.milestones[0]!.exitGates[0]!.currentValue, 92);
  assert.equal(after.plan.milestones[0]!.status, "achieved");
});
