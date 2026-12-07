import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { LlmConfig } from "@better-me/core";
import type { ResumeEditContext } from "@better-me/agent-contracts";
import { careerJobSnapshotVersion, careerTrainingRequirements, type TrainingView, type TrainingWritingReview } from "@better-me/agent-contracts";
import { resolveCareerTrainingTarget } from "@better-me/agent-contracts/career-coach";
import type { CoachGeneration, CoachGenerate, CoachPayload, CoachRequest, CoachState } from "../src/lib/career-coach/types";
import { createMemoryCoachRepository, type CoachRepository } from "../src/lib/career-coach/storage";
import { addCareerTrainingEvidence, addCareerTrainingTarget, addCoachRecord, adoptCoachPlan, contextFingerprint, createCoachRecord, createCoachState } from "../src/lib/career-coach/state";
import { confirmGoal } from "../src/lib/career-coach/journey";
import { BetterMeAgentProvider } from "../src/lib/betterme-agent/react";
import { createMemoryAgentRepository } from "../src/lib/betterme-agent/storage";

registerHooks({ load(url, context, nextLoad) {
  return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
} });
const dom = new Window({ url: "https://career-coach-ui-fixture.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator,
  localStorage: dom.localStorage, HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
  Event: dom.Event, CustomEvent: dom.CustomEvent, React, IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom) })) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
let externalRequests = 0;
globalThis.fetch = async () => { externalRequests++; throw new Error("UI fixtures must not issue external requests"); };
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { CareerCoachWorkspace } = await import("../src/components/CareerCoachWorkspace");
const fixtureKey = "synthetic-coach-ui";
const config: LlmConfig = { provider: "ollama", baseUrl: "https://synthetic-model.invalid/v1", model: "fixture-only", apiKey: "", temperature: 0 };
const resume: ResumeEditContext = { locale: "zh", profile: { skills: ["TypeScript"], headline: {
  text: "负责内部工具的前端维护。", targetRef: { kind: "profile_headline", locale: "zh" },
} }, experiences: [] };
const job = { title: "合成岗位", company: "合成企业", description: "合成 JD：需要可靠的 TypeScript 工程实践。" };
const model = { provider: "fixture", name: "synthetic-model", generatedAt: "2026-10-29T08:00:00.000Z" };
function payload(mode: CoachRequest["mode"]): CoachPayload {
  if (mode === "analysis") return { kind: "analysis", summary: "合成方向分析结果", directions: [{ title: "全栈协作", reason: "基于用户提供的目标", evidence: ["目标说明"], tradeoffs: ["优先验证基础"] }],
    strengths: ["已有前端背景"], gaps: [{ skill: "接口设计", status: "unknown", reason: "资料尚未提供证据" }],
    questions: [{ question: "你希望先练习哪项能力？", why: "便于调整任务", options: ["接口设计", "质量验证"] }], nextActions: ["选择实践方向"] };
  if (mode === "plan") return { kind: "plan", title: "两周可验证练习", goal: "形成可复查产物", durationWeeks: 2, weeklyHours: 2,
    phases: [{ title: "实践阶段", startWeek: 1, endWeek: 2, objective: "完成实现与说明", tasks: [
      { id: "task-1", title: "实现表单校验", week: 1, minutes: 60, deliverable: "一段实现和测试", acceptanceCriteria: ["正常与失败路径可复现"], resourceQueries: ["TypeScript 官方文档"] },
      { id: "task-2", title: "解释方案取舍", week: 2, minutes: 45, deliverable: "设计说明", acceptanceCriteria: ["写清约束"], resourceQueries: [] },
    ] }], risks: ["控制范围"], reviewCadence: "每周自查" };
  if (mode === "resume") return { kind: "resume", summary: "仅润色已有原文", proposals: [{ targetRef: resume.profile.headline!.targetRef,
    originalText: resume.profile.headline!.text, proposedText: "承担内部工具的前端维护工作。", rationale: "使表达更直接" }] };
  if (mode === "review") return { kind: "review", summary: "证据复盘结果", evidenceAssessment: "needs_revision", strengths: ["有实际说明"],
    improvements: ["补充失败场景"], nextActions: ["增加一项异常测试"], checkQuestions: ["结果能否复现？"] };
  return { kind: "interview", complete: false, question: { text: "如何避免表单重复提交？", focus: "状态与异常", evaluationCriteria: ["解释状态变化"] }, nextActions: [] };
}
function generated(mode: CoachRequest["mode"]): CoachGeneration { return { payload: payload(mode), model }; }
let root: ReturnType<typeof createRoot> | undefined;
async function flush(action: () => void = () => {}) {
  await act(async () => { action(); await nextTurn(); await nextTurn(); await nextTurn(); });
}
function body() { return dom.document.getElementById("fixture")!; }
function buttons(pattern: RegExp) { return Array.from(body().querySelectorAll("button")).filter(node => pattern.test(node.textContent?.trim() ?? node.getAttribute("aria-label") ?? "")); }
function button(pattern: RegExp) { const found = buttons(pattern)[0]; assert.ok(found, `Missing button ${pattern}; UI: ${body().textContent}`); return found; }
async function click(pattern: RegExp) { await flush(() => button(pattern).click()); }
function action(id: string, fallback: RegExp) {
  return body().querySelector<HTMLButtonElement>(`[data-testid="${id}"]`) ?? button(fallback);
}
async function invoke(id: string, fallback: RegExp) { await flush(() => action(id, fallback).click()); }
function labelledField(pattern: RegExp): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  const fields = Array.from(body().querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input,textarea,select"));
  const found = fields.find(field => pattern.test([field.getAttribute("aria-label"), field.getAttribute("placeholder"),
    field.closest("label")?.textContent, ...Array.from(body().querySelectorAll("label")).filter(label => label.htmlFor && label.htmlFor === field.id).map(label => label.textContent)].filter(Boolean).join(" ")));
  assert.ok(found, `Missing field ${pattern}; UI: ${body().textContent}`); return found;
}
async function fill(pattern: RegExp, value: string) {
  const field = labelledField(pattern);
  await flush(() => {
    const prototype = field.tagName === "TEXTAREA" ? dom.HTMLTextAreaElement.prototype : field.tagName === "SELECT" ? dom.HTMLSelectElement.prototype : dom.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new dom.Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
async function share(pattern: RegExp) {
  const field = labelledField(pattern); assert.equal(field.type, "checkbox"); await flush(() => field.click());
}
async function seed(repository: CoachRepository, transform: (state: CoachState) => CoachState) {
  const state = transform(createCoachState(fixtureKey));
  await repository.save({ ...state, revision: 1 }, 0);
}
function withPlan(state: CoachState, adopted = false) {
  const analysis = createCoachRecord(generated("analysis"), { mode: "analysis", settings: state.settings, input: "合成理解" });
  state = confirmGoal(addCoachRecord(state, analysis), analysis.id, contextFingerprint({}));
  const record = createCoachRecord(generated("plan"), { mode: "plan", settings: state.settings, input: "合成方案", confirmedGoal: state.goalConfirmations!.at(-1) });
  const next = addCoachRecord(state, record);
  return adopted ? adoptCoachPlan(next, record.id, "2026-10-01") : next;
}
async function configuredRepository(transform: (state: CoachState) => CoachState = state => state) {
  const repository = createMemoryCoachRepository();
  await seed(repository, state => transform({ ...state, settings: { ...state.settings, goal: "强化可验证的全栈协作能力", durationWeeks: 2, weeklyHours: 2, interviewRounds: 2 } }));
  return repository;
}
type Props = React.ComponentProps<typeof CareerCoachWorkspace>;
async function mount(overrides: Partial<Props> = {}) {
  const repository = overrides.repository ?? createMemoryCoachRepository();
  const props: Props = { workspaceKey: fixtureKey, job, resumeEditContext: resume, llmConfig: config, onOpenConfig: () => {},
    generate: async request => generated(request.mode), repository, ...overrides };
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  root = createRoot(body());
  await flush(() => root!.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(CareerCoachWorkspace, props))));
  return { repository, props };
}
test.afterEach(async () => { if (root) await flush(() => root?.unmount()); root = undefined; dom.localStorage.clear(); });
test.after(() => { assert.equal(externalRequests, 0, "the UI suite must never access external services"); });

test("leaving and reopening restores the unfinished coach question without generating again", async () => {
  const repository = await configuredRepository();
  let calls = 0;
  const generate: CoachGenerate = async request => { calls++; return generated(request.mode); };
  await mount({ repository, generate });
  await fill(/本轮问题或补充回答/, "离开页面前尚未发送的职业问题");
  await flush(() => root!.unmount()); root = undefined;
  await mount({ repository, generate });
  assert.equal(labelledField(/本轮问题或补充回答/).value, "离开页面前尚未发送的职业问题");
  assert.equal(calls, 0, "restoring a draft must not issue a model request");
});

test("each coach mode retains its own question when navigating back", async () => {
  await mount({ repository: await configuredRepository() });
  await fill(/本轮问题或补充回答/, "规划草稿");
  await click(/修改建议/);
  await fill(/希望怎样改善表达/, "简历修改草稿");
  await click(/^规划分析$/);
  assert.equal(labelledField(/本轮问题或补充回答/).value, "规划草稿");
  await click(/修改建议/);
  assert.equal(labelledField(/希望怎样改善表达/).value, "简历修改草稿");
});

test("embedded tasks keep the first screen compact and expose explicit consent without clearing fields", async () => {
  await mount({ embedded: true, modeRequest: { mode: "resume", id: 1 } });
  const setup = body().querySelector<HTMLDetailsElement>(".coach-setup")!;
  assert.equal(setup.open, false);
  assert.equal(body().querySelector(".coach-header h1")?.textContent, "修改建议");
  assert.equal(body().querySelector(".coach-tabs"), null);
  assert.equal(body().textContent?.includes("把下一步，变成看得见的成长"), false);
  await click(/查看资料授权/);
  assert.equal(setup.open, true);
  await fill(/本阶段目标/, "保留这份目标草稿");
  await share(/共享当前简历字段/);
  await flush(() => { setup.open = false; setup.dispatchEvent(new dom.Event("toggle")); });
  assert.equal(labelledField(/本阶段目标/).value, "保留这份目标草稿");
  assert.equal((labelledField(/共享当前简历字段/) as HTMLInputElement).checked, true);
});

test("the unified Agent keeps growth requests alive across internal modes and hidden pages", async () => {
  const repository = await configuredRepository(), agentRepository = createMemoryAgentRepository();
  let resolve!: (value: CoachGeneration) => void; let signal: AbortSignal | undefined;
  const props: Props = { workspaceKey: fixtureKey, job, resumeEditContext: resume, llmConfig: config, onOpenConfig: () => {}, repository,
    generate: async (_request, _config, inputSignal) => { signal = inputSignal; return new Promise(done => { resolve = done; }); } };
  dom.document.body.innerHTML = '<main id="fixture"></main>'; root = createRoot(body());
  await flush(() => root!.render(h(UiPreferencesProvider, null, h(BetterMeAgentProvider, { workspaceKey: "unified-growth", repository: agentRepository, children: h(CareerCoachWorkspace, props) }))));
  const agentBar = body().querySelector('[role="group"][aria-label="本轮 Agent 与授权"]');
  assert.ok(agentBar, "shared Agent settings belong to one bounded toolbar, not unstyled page siblings");
  assert.ok(agentBar.querySelector('.agent-model-summary'));
  assert.equal(agentBar.querySelector('.betterme-agent-model'), null);
  const consent = agentBar.querySelector('.betterme-agent-consent input')!;
  const style = dom.document.createElement("style");
  style.textContent = ["betterme-agent-center.css", "career-coach-workspace.css"]
    .map(name => readFileSync(new URL(`../src/components/${name}`, import.meta.url), "utf8")).join("\n");
  dom.document.head.append(style);
  try {
    assert.equal(dom.getComputedStyle(consent as unknown as Parameters<typeof dom.getComputedStyle>[0]).width, "16px", "checkbox must not stretch across the workspace");
    assert.equal(dom.getComputedStyle(agentBar.querySelector('.betterme-agent-consent')! as unknown as Parameters<typeof dom.getComputedStyle>[0]).display, "block");
  } finally { style.remove(); }
  await click(/开始规划分析/); await click(/学习方案/); body().hidden = true;
  assert.equal(signal?.aborted, false);
  await flush(() => resolve(generated("analysis"))); body().hidden = false;
  await click(/规划分析/);
  assert.match(body().textContent ?? "", /合成方向分析结果/);
  assert.equal((await repository.load(fixtureKey))?.records.length, 1);
  assert.equal((await agentRepository.load("unified-growth"))?.tasks.at(-1)?.status, "completed");
});

test("career coach exposes six modes with resume/JD sharing off and no automatic model request", async () => {
  const requests: CoachRequest[] = [];
  await mount({ generate: async request => { requests.push(request); return generated(request.mode); } });
  for (const name of ["规划分析", "修改建议", "学习方案", "学习监督", "针对性刷题", "模拟面试"]) assert.ok(button(new RegExp(name)));
  assert.equal((labelledField(/简历.*(共享|字段)|共享.*简历/) as HTMLInputElement).checked, false);
  assert.equal((labelledField(/共享当前目标岗位/) as HTMLInputElement).checked, false);
  assert.equal(requests.length, 0);
  assert.ok(body().textContent?.includes("备份"));
});

test("analysis sends only expressly selected context and records real model provenance", async () => {
  const requests: CoachRequest[] = [];
  const repository = await configuredRepository();
  await mount({ repository, generate: async request => { requests.push(structuredClone(request)); return generated(request.mode); } });
  await invoke("coach-generate", /生成.*分析|开始.*分析|分析.*方向/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.context?.resume, undefined);
  assert.equal(requests[0]?.context?.job, undefined);
  assert.ok(body().textContent?.includes("合成方向分析结果"));
  assert.ok(body().textContent?.includes("资料尚未提供证据"), "unknown evidence must remain visible");
  await share(/简历.*(共享|字段)|共享.*简历/);
  await share(/共享当前目标岗位/);
  await invoke("coach-generate", /生成.*分析|开始.*分析|重新.*分析|分析.*方向/);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1]?.context?.resume, resume);
  assert.equal(requests[1]?.context?.job?.description, job.description);
  const saved = await repository.load(fixtureKey);
  assert.equal(saved?.records.length, 2);
  assert.equal(saved?.records[1]?.model.name, "synthetic-model");
  assert.equal(saved?.records[1]?.basis.resumeShared, true);
  assert.equal(saved?.records[1]?.basis.jobShared, true);
});

test("double clicks start one request and switching mode ignores its late response", async () => {
  const repository = await configuredRepository();
  let count = 0;
  let signal: AbortSignal | undefined;
  let resolve: ((value: CoachGeneration) => void) | undefined;
  const generate: CoachGenerate = async (_request, _config, abortSignal) => {
    count++; signal = abortSignal;
    return new Promise<CoachGeneration>(done => { resolve = done; });
  };
  await mount({ repository, generate });
  await flush(() => {
    const start = action("coach-generate", /生成.*分析|开始.*分析|分析.*方向/);
    start.click(); start.click();
  });
  assert.equal(count, 1);
  await click(/学习方案/);
  assert.equal(signal?.aborted, true);
  await flush(() => resolve?.(generated("analysis")));
  assert.equal((await repository.load(fixtureKey))?.records.length, 0, "a cancelled result cannot mutate records");
  assert.ok(!body().textContent?.includes("合成方向分析结果"));
});

test("revoking resume sharing aborts pending generation and blocks late saved proposals", async () => {
  const repository = await configuredRepository();
  let resolve: ((value: CoachGeneration) => void) | undefined;
  let signal: AbortSignal | undefined;
  await mount({ repository, generate: async (_request, _config, abortSignal) => {
    signal = abortSignal; return new Promise<CoachGeneration>(done => { resolve = done; });
  } });
  await share(/简历.*(共享|字段)|共享.*简历/);
  await click(/修改建议/);
  await invoke("coach-generate", /生成.*建议|生成.*修改|开始.*修改/);
  await share(/简历.*(共享|字段)|共享.*简历/);
  assert.equal(signal?.aborted, true);
  await flush(() => resolve?.(generated("resume")));
  assert.equal((await repository.load(fixtureKey))?.records.length, 0);
});

test("a generated learning plan remains a preview until explicit adoption", async () => {
  const repository = await configuredRepository(state => withPlan(state));
  await mount({ repository });
  await click(/学习方案/);
  assert.ok(body().textContent?.includes("两周可验证练习"));
  assert.equal((await repository.load(fixtureKey))?.activePlan, undefined);
  await invoke("coach-adopt-plan", /采纳.*方案|采纳.*计划|开始跟踪/);
  const saved = await repository.load(fixtureKey);
  assert.equal(saved?.activePlan?.plan.title, "两周可验证练习");
  assert.equal(saved?.activePlan?.progress["task-1"]?.status, "todo");
  await click(/学习监督/);
  assert.ok(body().textContent?.includes("实现表单校验"));
  assert.match(body().textContent ?? "", /自评|自我.*完成|本人.*完成/);
});

test("review failure preserves a saved evidence submission and does not claim verification", async () => {
  const repository = await configuredRepository(state => withPlan(state, true));
  const requests: CoachRequest[] = [];
  await mount({ repository, generate: async request => { requests.push(request); throw new Error("合成模型暂时不可用，请重试"); } });
  await click(/学习监督/);
  await fill(/证据|实际.*产出|完成情况/, "我完成了输入校验和失败路径测试，结果已记录在本地说明中。");
  await fill(/本次投入分钟/, "42");
  await invoke("coach-save-evidence", /保存学习提交/);
  let saved = await repository.load(fixtureKey);
  assert.equal(saved?.submissions.length, 1);
  assert.equal(saved?.submissions[0]?.minutes, 42);
  assert.ok(saved?.submissions[0]?.evidence.includes("失败路径测试"));
  assert.equal(requests.length, 0, "saving evidence must not silently invoke a model");
  await invoke("coach-review-evidence", /请求.*反馈|生成.*反馈|获取.*反馈|请求.*复盘/);
  saved = await repository.load(fixtureKey);
  assert.equal(requests.length, 1);
  assert.ok(requests[0]?.submission?.evidence.includes("失败路径测试"));
  assert.equal(saved?.submissions.length, 1);
  assert.equal(saved?.submissions[0]?.feedbackRecordId, undefined);
  assert.ok(body().textContent?.includes("合成模型暂时不可用"));
  assert.match(body().textContent ?? "", /自评|不.*认证|不代表.*认证/);
});

test("a selected JD requirement binds an adopted task to the workshop and returns original attempts for explicit review", async t => {
  const { activatePrincipal } = await import("../src/lib/identity");
  const { defaultLearningClient } = await import("../src/services/learning-client");
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const selectedJob = { id: "jd-fixture", title: ".NET 后端", company: "合成企业", description: "任职要求：能处理 EF Core 并发更新冲突\n熟悉 API 开发\n能处理 EF Core 并发更新冲突" };
  const quote = "能处理 EF Core 并发更新冲突";
  const repository = await configuredRepository(state => {
    const adopted = withPlan(state, true);
    const plan = structuredClone(adopted.activePlan!.plan);
    const task = plan.phases[0]!.tasks[0]!;
    task.title = "并发更新模拟";
    task.acceptanceCriteria = ["冲突后重新读取并检验余量"];
    return { ...adopted, activePlan: { ...adopted.activePlan!, plan },
      records: adopted.records.map(record => record.id === adopted.activePlan!.id ? { ...record, payload: plan } : record) };
  });
  const requests: CoachRequest[] = [];
  let kit: TrainingView | undefined;
  let linked: TrainingView["career"];
  const version = "a".repeat(64), questionVersion = "b".repeat(64);
  try {
    activatePrincipal({ id: ownerId, username: "fixture", displayName: "Fixture" });
    t.mock.method(defaultLearningClient.training, "list", async () => kit?.saved ? [{
      id: kit.id, ownerId, title: kit.title, version, origin: "example", stage: kit.stage, career: kit.career,
    }] : []);
    t.mock.method(defaultLearningClient.training, "plan", async (input: { careerTarget?: unknown; goal?: string; evidence?: string }) => {
      const saved = (await repository.load(fixtureKey))!;
      assert.ok(input.careerTarget);
      linked = resolveCareerTrainingTarget(saved, input.careerTarget as NonNullable<Parameters<typeof resolveCareerTrainingTarget>[1]>);
      assert.equal(linked?.requirement.quote, quote);
      assert.equal(linked?.requirement.itemId, "req-2");
      const start = selectedJob.description.lastIndexOf(quote);
      assert.deepEqual(linked?.requirement.quoteSource, { parserVersion: 2, sourceSpan: { start, end: start + quote.length, line: 3 } });
      assert.equal(linked?.taskId, "task-1");
      assert.equal(input.goal, linked?.competency);
      return { id: "22222222-2222-4222-8222-222222222222", goal: input.goal, evidence: input.evidence,
        career: linked, origin: "example", modelCalls: 0,
        advice: { route: "concurrency", observation: "合成诊断", nextStep: "练习" } };
    });
    t.mock.method(defaultLearningClient.training, "build", async () => {
      kit = { id: "33333333-3333-4333-8333-333333333333", ownerId, title: "合成并发练习",
        goal: linked!.competency, focus: "并发冲突", kind: "concurrency", version, origin: "example",
        modelCalls: 0, verifiedCases: 7, saved: false, revision: 0, stage: "practice", attempts: [],
        career: linked, questionVersion, screen: { brief: "仓库扣减", instruction: "预测冲突和余量", notes: ["初始余量 10，A 扣 6，B 想扣 5"],
          fields: [
            {control:"choose", key:"part1", label:"首次保存结果", options:["并发冲突，重新读取","保存成功"]},
            {control:"choose", key:"part2", label:"冲突后如何决定", options:["余量不足，拒绝第二次扣减","重新核对后提交"]},
            {control:"number", key:"part3", label:"最终余量", min:0, max:10, initial:0},
          ] } };
      return kit;
    });
    t.mock.method(defaultLearningClient.training, "command", async (_id: string, command: { action: string; answer?: { parts: Record<string, string> } }) => {
      if (command.action === "submit") {
        assert.deepEqual(command.answer, { parts: { part1:"并发冲突，重新读取", part2:"余量不足，拒绝第二次扣减", part3:"4" } });
        const feedback = { met: true, detail: "余量为 4" };
        kit = { ...kit!, stage: "waiting", revision: 1, dueAt: new Date(Date.now() + 86400000).toISOString(),
          attempts: [{ round: "practice", at: new Date().toISOString(), answer: command.answer!, usedPreview: false, feedback, questionVersion, question: kit!.screen }] };
        return { kit, feedback };
      }
      assert.equal(command.action, "keep");
      kit = { ...kit!, revision: 2, saved: true };
      return { kit };
    });
    t.mock.method(defaultLearningClient.training, "get", async () => kit!);
    await mount({ repository, job: selectedJob, modeRequest: { mode: "plan", id: 1, trainingRequirement: {quote, itemId: "req-2", snapshotVersion: careerJobSnapshotVersion(selectedJob)} },
      generate: async request => { requests.push(request); return generated(request.mode); } });
    assert.match(body().textContent ?? "", new RegExp(quote));
    await click(/确认能力目标并打开工坊/);
    assert.equal((await repository.load(fixtureKey))?.trainingTargets?.[0]?.quote, quote);
    assert.equal((await repository.load(fixtureKey))?.submissions.length, 0);
    await click(/并发冲突与库存扣减/);
    await click(/试用示例工具/);
    await fill(/首次保存结果/, "并发冲突，重新读取");
    await fill(/冲突后如何决定/, "余量不足，拒绝第二次扣减");
    await fill(/最终余量/, "4");
    await click(/提交本次作答/);
    await click(/保留此版本/);
    kit = { ...kit!, revision: 3 }; // Another window updated the saved kit after it was displayed.
    await click(/保存这些原答用于本任务复盘/);
    assert.equal((await repository.load(fixtureKey))!.submissions.length, 0);
    assert.match(body().textContent ?? "", /另一窗口更新/);
    await click(/返回工坊/);
    await click(/合成并发练习 · v/);
    await click(/保存这些原答用于本任务复盘/);
    const saved = (await repository.load(fixtureKey))!;
    const submission = saved.submissions[0]!;
    assert.equal(submission.taskId, "task-1");
    assert.equal(submission.planId, saved.activePlan?.id);
    assert.equal(submission.training?.questionVersion, questionVersion);
    assert.match(submission.evidence, /初始余量 10/);
    assert.match(submission.evidence, new RegExp(quote));
    assert.equal(JSON.parse(submission.evidence).origin, "example");
    assert.equal(requests.length, 0);
    await click(/共享练习证据并请求反馈/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.mode, "review");
    assert.match(requests[0]?.submission?.evidence ?? "", new RegExp(quote));
    // Same task ID in a replacement plan must never receive the original retest.
    await flush(() => root?.unmount()); root = undefined;
    const previous = (await repository.load(fixtureKey))!;
    const replacement = createCoachRecord(generated("plan"), { mode: "plan", settings: previous.settings,
      input: "替换方案", confirmedGoal: previous.goalConfirmations!.at(-1) });
    const replaced = adoptCoachPlan(addCoachRecord(previous, replacement), replacement.id, "2026-11-20");
    await repository.save({ ...replaced, revision: previous.revision + 1 }, previous.revision);
    const retestVersion = "c".repeat(64);
    kit = { ...kit!, stage: "complete", revision: 4, questionVersion: retestVersion,
      attempts: [...kit!.attempts, { ...kit!.attempts[0]!, round: "retest", questionVersion: retestVersion,
        question: { ...kit!.screen, notes: ["换场景，余量充足"] },
      }] };
    await mount({ repository, job: selectedJob, modeRequest: { mode: "plan", id: 2 }, generate: async request => { requests.push(request); return generated(request.mode); } });
    await fill(/计划版本/, previous.activePlan!.id);
    await click(/合成并发练习 · v/);
    await click(/保存这些原答用于本任务复盘/);
    const afterRetest = (await repository.load(fixtureKey))!;
    assert.deepEqual(afterRetest.submissions.map(item => item.planId), [previous.activePlan!.id, previous.activePlan!.id]);
    assert.equal(afterRetest.submissions[1]?.training?.questionVersion, retestVersion);
    assert.equal(afterRetest.activePlan?.progress["task-1"]?.status, "todo");
    await click(/保存这些原答用于本任务复盘/);
    assert.equal((await repository.load(fixtureKey))!.submissions.length, 2, "saving the same retest again is idempotent");
    assert.equal(requests.length, 1);
  } finally {
    if (root) await flush(() => root?.unmount());
    root = undefined;
    activatePrincipal(undefined);
  }
});

test("an older quote-only request with duplicate source lines asks which one before binding", async () => {
  const job = { id: "duplicate-job", title: "技术写作", company: "合成企业", description: "Qualifications: Review changes\nReview changes" };
  const repository = await configuredRepository(state => withPlan(state, true));
  await mount({ repository, job, modeRequest: { mode: "plan", id: 1, trainingRequirement: {
    quote: "Review changes", snapshotVersion: careerJobSnapshotVersion(job),
  } } });
  const label = [...body().querySelectorAll("label")].find(element => element.textContent?.includes("原句出现了多次"));
  const choice = label?.querySelector("select");
  assert.ok(choice);
  assert.equal(choice.value, "");
  assert.ok(![...body().querySelectorAll("button")].some(button => button.textContent?.includes("确认能力目标并打开工坊")));
  await flush(() => { choice.value = "req-1"; choice.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await click(/确认能力目标并打开工坊/);
  const saved = (await repository.load(fixtureKey))!;
  const bound = saved.trainingTargets![0]!;
  const ref = { workspaceKey: saved.workspaceKey, targetId: bound.id };
  assert.equal(bound.itemId, "req-1");
  const { quoteSource, ...legacy } = bound;
  const historical = resolveCareerTrainingTarget({ ...saved, trainingTargets: [legacy] }, ref);
  assert.equal(historical?.requirement.quote, "Review changes");
  assert.equal(historical?.requirement.itemId, "req-1");
  assert.equal(Object.hasOwn(historical!.requirement, "quoteSource"), false);
  assert.ok(quoteSource);
  const forged = { ...bound, quoteSource: { ...quoteSource, sourceSpan: { ...quoteSource.sourceSpan, start: 0 } } };
  assert.equal(resolveCareerTrainingTarget({ ...saved, trainingTargets: [forged] }, ref), undefined);
});

test("requesting a career snapshot after feedback or rewriting preserves earlier evidence and its review", async () => {
  const repository = await configuredRepository(state => withPlan(state, true));
  const adopted = (await repository.load(fixtureKey))!;
  const job = { id: "fixture-design", title: "后端开发", company: "合成企业", description: "任职要求：\n能说明设计取舍" };
  const requirement = careerTrainingRequirements(job)[0]!;
  const now = new Date().toISOString();
  const targetId = crypto.randomUUID();
  const state = addCareerTrainingTarget(adopted, {
    id: targetId, goalId: adopted.goalConfirmations!.at(-1)!.id, planId: adopted.activePlan!.id, taskId: "task-2",
    job, quote: requirement.originalQuote, itemId: requirement.id, criterionIndex: 0, competency: "说明设计约束", createdAt: now,
  });
  const questionVersion = "b".repeat(64);
  const screen: TrainingView["screen"] = { brief: "评估规则拆分", instruction: "说明选择理由", notes: ["两条规则半年改过一次"],
    fields: [{ control: "write", key: "part1", label: "是否现在拆分？" }] };
  const answer = "我会立即拆分，因为一定更容易维护。";
  const kit: TrainingView = { id: crypto.randomUUID(), ownerId: crypto.randomUUID(), title: "评估规则拆分", goal: "说明设计约束",
    career: resolveCareerTrainingTarget(state, { workspaceKey: fixtureKey, targetId }), kind: "studio", focus: "解释取舍",
    version: "a".repeat(64), origin: "local", model: "fixture", modelDigest: "c".repeat(64), modelCalls: 2, verifiedCases: 0,
    saved: true, revision: 2, stage: "waiting", screen, questionVersion,
    attempts: [{ round: "practice", at: now, question: screen, questionVersion, answer: { parts: { part1: answer } },
      feedback: { met: false, detail: "保留原答", evidence: [{ key: "part1", status: "recorded", detail: "保留原答", nextStep: "解释取舍" }] },
      usedPreview: false }] };
  const initial = addCareerTrainingEvidence(state, kit);
  assert.equal(initial.submissions[0]?.training?.writingVersion, undefined);
  assert.equal(addCareerTrainingEvidence(initial, { ...kit, revision: 3 }), initial);
  const originalSubmission = { ...initial.submissions[0]!, feedbackRecordId: "review-of-original" };
  const originalWithFeedback = { ...initial, submissions: [originalSubmission] };
  const review: TrainingWritingReview = { key: "part1", questionVersion, quote: "一定更容易维护", comment: "这里缺少变化频率的依据。",
    revisionPrompt: "结合半年一次的变化说明适用条件。", model: kit.model!, modelDigest: kit.modelDigest!, createdAt: now };
  kit.attempts[0]!.writingReviews = [review];
  const withReview = addCareerTrainingEvidence(originalWithFeedback, kit);
  assert.equal(addCareerTrainingEvidence(withReview, kit), withReview);
  review.rewrite = { answer: "先保留两条规则，等出现独立变化的需求再考虑拆分。", at: now };
  const revised = addCareerTrainingEvidence(withReview, kit);
  assert.equal(addCareerTrainingEvidence(revised, kit), revised);
  assert.equal(revised.submissions.length, 3);
  assert.equal(revised.submissions[0], originalSubmission);
  assert.equal(JSON.parse(revised.submissions[0]!.evidence).attempts[0].writingReviews, undefined);
  const snapshots = revised.submissions.slice(1).map(s => JSON.parse(s.evidence).attempts[0]);
  assert.equal(snapshots[0].writingReviews[0].rewrite, undefined);
  assert.equal(snapshots[1].writingReviews[0].rewrite.answer, review.rewrite.answer);
  assert.equal(snapshots[1].answer.parts.part1, answer);
  assert.notEqual(revised.submissions[1]!.training!.writingVersion, revised.submissions[2]!.training!.writingVersion);
  assert.ok(revised.submissions.every(s => s.planId === adopted.activePlan!.id && s.taskId === "task-2"));
  await repository.save({ ...revised, revision: adopted.revision + 1 }, adopted.revision);
  assert.deepEqual((await repository.load(fixtureKey))!.submissions, revised.submissions);

  const transferQuestion = { ...screen, brief: "给另一种变化节奏作判断", notes: ["业务每周增加一条规则"] };
  const retestVersion = "d".repeat(64);
  kit.attempts.push({ ...kit.attempts[0]!, question: transferQuestion, round: "retest", at: new Date(Date.parse(now) + 86_400_000).toISOString(),
    questionVersion: retestVersion, answer: { parts: { part1: "每周新增规则，需要能单独替换的实现。" } },
    writingReviews: undefined, aids: { preview: false, practiceReference: false } });
  kit.stage = "complete";
  const retested = addCareerTrainingEvidence(revised, kit);
  kit.transferDecision = { direction: "extend", nextGoal: "判断一个月内增删多条规则时的回退成本。", actions: ["write"],
    reasons: [
      { evidenceId: "practice.part1", reason: "先前将拆分当成默认选择。" },
      { evidenceId: "rewrite.part1", reason: "改写给出了暂不拆分的条件。" },
      { evidenceId: "retest.part1", reason: "新情境中能依据每周变化的频率说明选择，可加上回退成本。" },
    ], evidenceVersion: "e".repeat(64), model: kit.model!, modelDigest: kit.modelDigest!, createdAt: kit.attempts[1]!.at };
  assert.equal(retested.submissions.length, 4);
  assert.equal(JSON.parse(retested.submissions[3]!.evidence).transferDecision, undefined);
  const recommended = addCareerTrainingEvidence(retested, kit);
  assert.equal(addCareerTrainingEvidence(recommended, kit), recommended);
  const receipt = recommended.submissions.at(-1)!;
  assert.equal(recommended.submissions.length, 5);
  assert.equal(receipt.training!.transferEvidenceVersion, kit.transferDecision.evidenceVersion);
  const evidence = JSON.parse(receipt.evidence);
  assert.equal(evidence.goal, kit.goal);
  assert.deepEqual(evidence.transferDecision, kit.transferDecision);
  assert.deepEqual(evidence.attempts[1].aids, { preview: false, practiceReference: false });
  assert.equal(evidence.attempts[1].questionVersion, retestVersion);
  await repository.save({ ...recommended, revision: adopted.revision + 2 }, adopted.revision + 1);
  assert.deepEqual((await repository.load(fixtureKey))!.submissions, recommended.submissions);
});

test("interview saves the actual answer before feedback and retries without duplicate turns", async () => {
  const repository = await configuredRepository();
  const requests: CoachRequest[] = [];
  let failNextAnswer = true;
  await mount({ repository, generate: async request => {
    requests.push(structuredClone(request));
    const count = request.interview?.turns.length ?? 0;
    if (count === 1 && failNextAnswer) { failNextAnswer = false; throw new Error("合成反馈失败，回答已保留"); }
    if (count === 0) return generated("interview");
    return { model, payload: { kind: "interview", complete: count >= 2,
      ...(count < 2 ? { question: { text: "如果服务端返回错误，你会怎样处理？", focus: "错误处理", evaluationCriteria: ["解释恢复路径"] } } : { summary: "两轮实际回答的合成总结" }),
      feedback: { summary: "基于实际回答的反馈", strengths: ["有明确顺序"], improvements: ["补充异常路径"], rubric: [{ criterion: "表达", score: 2, comment: "练习参考，不是能力认证" }] }, nextActions: ["继续练习错误处理"] } };
  } });
  await click(/模拟面试/);
  await invoke("coach-interview-start", /开始.*面试|开始.*模拟/);
  assert.ok(body().textContent?.includes("如何避免表单重复提交？"));
  await fill(/你的回答|本轮回答|回答内容|面试回答/, "我会使用提交中状态禁用重复操作，并在结束后释放状态。");
  await invoke("coach-interview-answer", /提交.*回答|提交.*答案|回答.*反馈/);
  let saved = await repository.load(fixtureKey);
  assert.equal(saved?.interview?.turns.length, 1);
  assert.equal(saved?.interview?.turns[0]?.answer, "我会使用提交中状态禁用重复操作，并在结束后释放状态。");
  assert.ok(body().textContent?.includes("合成反馈失败"));
  await invoke("coach-interview-retry", /重试本轮生成/);
  saved = await repository.load(fixtureKey);
  assert.equal(saved?.interview?.turns.length, 1, "retry must not append the submitted answer a second time");
  assert.deepEqual(requests.map(request => request.interview?.turns.length), [0, 1, 1]);
  assert.ok(body().textContent?.includes("如果服务端返回错误，你会怎样处理？"));
  await fill(/你的回答|本轮回答|回答内容|面试回答/, "我会保留输入并显示可操作错误，确保用户可以安全重试。");
  await invoke("coach-interview-answer", /提交.*回答|提交.*答案|回答.*反馈/);
  saved = await repository.load(fixtureKey);
  assert.equal(saved?.interview?.turns.length, 2);
  assert.equal(saved?.interview?.status, "completed");
  assert.ok(body().textContent?.includes("两轮实际回答的合成总结"));
});

test("re-generating the previous interview feedback preserves answers and cannot discard a draft answer", async () => {
  const repository = await configuredRepository(state => ({ ...state, interview: {
    id: "synthetic-interview-retry", status: "active", totalRounds: 2, contextFingerprint: contextFingerprint({}),
    turns: [{ question: "请说明状态机", answer: "合成回答：采用联合类型和允许表。" }],
    question: { text: "下一道合成问题", focus: "异常处理", evaluationCriteria: ["说明错误边界"] },
  } }));
  let calls = 0;
  await mount({ repository, generate: async request => {
    calls++;
    assert.equal(request.interview?.turns.length, 1);
    return { model, payload: { kind: "interview", complete: false, question: { text: "重新生成的下一题", focus: "幂等", evaluationCriteria: ["说明重复行为"] },
      feedback: { summary: "重新评估原回答", strengths: ["原回答提到了联合类型"], improvements: [], rubric: [{ criterion: "类型建模", score: 3, comment: "原回答给出了联合类型和允许表，但未列举运行时输入校验。" }] }, nextActions: [] } };
  } });
  await click(/模拟面试/);
  await fill(/你的面试回答|自己的经历/, "尚未提交的回答草稿");
  assert.equal(button(/重新生成上一题反馈与本题/).disabled, true);
  await fill(/你的面试回答|自己的经历/, "");
  await click(/重新生成上一题反馈与本题/);
  const saved = await repository.load(fixtureKey);
  assert.equal(calls, 1);
  assert.equal(saved?.interview?.turns.length, 1);
  assert.equal(saved?.interview?.turns[0]?.answer, "合成回答：采用联合类型和允许表。");
  assert.equal(saved?.interview?.turns[0]?.feedback?.summary, "重新评估原回答");
  assert.equal(saved?.interview?.question?.text, "重新生成的下一题");
});

test("resume proposals require present consent and explicit per-proposal approval", async () => {
  const repository = await configuredRepository();
  const approved: Array<Parameters<NonNullable<Props["onApplyResumeProposal"]>>[0]> = [];
  await mount({ repository, onApplyResumeProposal: async proposal => { approved.push(proposal); return { ok: true, message: "合成写回回执已确认" }; } });
  await click(/修改建议/);
  await share(/简历.*(共享|字段)|共享.*简历/);
  await invoke("coach-generate", /生成.*建议|生成.*修改|开始.*修改/);
  assert.equal(approved.length, 0, "model output must not write the resume by itself");
  assert.ok(body().textContent?.includes(resume.profile.headline!.text));
  assert.ok(body().textContent?.includes("承担内部工具的前端维护工作。"));
  await share(/简历.*(共享|字段)|共享.*简历/);
  const revoked = buttons(/核对并应用此条/);
  assert.ok(revoked.length === 0 || revoked.every(item => item.disabled), "revoked consent must prevent approving an old record");
  await share(/简历.*(共享|字段)|共享.*简历/);
  await click(/核对并应用此条/);
  assert.equal(approved.length, 1);
  const first = approved[0]!;
  assert.deepEqual({ targetRef: first.targetRef, originalText: first.originalText, proposedText: first.proposedText },
    { targetRef: resume.profile.headline!.targetRef, originalText: resume.profile.headline!.text, proposedText: "承担内部工具的前端维护工作。" });
  assert.ok(body().textContent?.includes("合成写回回执已确认"));
});

test("resume proposal whose original text does not match the shared field cannot be applied", async () => {
  const repository = await configuredRepository();
  let writes = 0;
  await mount({ repository, generate: async request => {
    const result = generated(request.mode);
    if (result.payload.kind === "resume") result.payload.proposals[0]!.originalText = "模型返回了错误原文";
    return result;
  }, onApplyResumeProposal: async () => { writes++; return { ok: true }; } });
  await click(/修改建议/);
  await share(/简历.*(共享|字段)|共享.*简历/);
  await invoke("coach-generate", /生成.*建议|生成.*修改|开始.*修改/);
  await click(/核对并应用此条/);
  assert.equal(writes, 0);
  assert.ok(body().textContent?.includes("本次授权或简历原文已变化"));
});

test("unmount aborts a pending model request without saving its eventual result", async () => {
  const repository = await configuredRepository();
  let resolve: ((value: CoachGeneration) => void) | undefined;
  let signal: AbortSignal | undefined;
  await mount({ repository, generate: async (_request, _config, abortSignal) => {
    signal = abortSignal; return new Promise<CoachGeneration>(done => { resolve = done; });
  } });
  await invoke("coach-generate", /生成.*分析|开始.*分析|分析.*方向/);
  await flush(() => root?.unmount()); root = undefined;
  assert.equal(signal?.aborted, true);
  await flush(() => resolve?.(generated("analysis")));
  assert.equal((await repository.load(fixtureKey))?.records.length, 0);
});

test("a local save failure remains visible while the generated result is retained in this page", async () => {
  const initial = createCoachState(fixtureKey);
  initial.settings.goal = "完成一个可核验的小练习";
  const repository: CoachRepository = {
    async load() { return initial; },
    async save() { throw new Error("合成存储空间不足：内容未保存，请下载备份"); },
    async clear() { throw new Error("未允许清除测试记录"); },
  };
  await mount({ repository });
  await invoke("coach-generate", /生成.*分析|开始.*分析|分析.*方向/);
  assert.ok(body().textContent?.includes("合成方向分析结果"));
  assert.ok(body().textContent?.includes("内容未保存"));
  assert.ok(button(/下载.*备份|导出.*备份/));
});

test("missing model configuration opens settings rather than starting a request", async () => {
  const repository = await configuredRepository();
  let opened = 0;
  const beforeRequests = externalRequests;
  await mount({ repository, llmConfig: { provider: "openai-compatible", baseUrl: "https://synthetic-model.invalid/v1", model: "fixture-only", apiKey: "", temperature: 0.3 },
    onOpenConfig: () => { opened++; }, generate: undefined });
  const start = body().querySelector<HTMLButtonElement>('[data-testid="coach-generate"]') ?? buttons(/生成.*分析|开始.*分析|分析.*方向/)[0];
  if (start) await flush(() => start.click());
  assert.equal(externalRequests, beforeRequests);
  assert.match(body().textContent ?? "", /模型配置.*API Key/);
  await click(/^检查模型配置$/);
  assert.equal(opened, 1);
});

test("a successful first resume proposal permits the second proposal in the same reviewed batch", async () => {
  const repository = await configuredRepository();
  const context: ResumeEditContext = { ...structuredClone(resume), experiences: [{ id: "exp-1", type: "work", organization: "合成企业", title: "工程师", claims: [{
    targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-1", locale: "zh" },
    text: "维护内部页面的表单校验。", kind: "action", tags: [],
  }] }] };
  const changes = [
    { targetRef: context.profile.headline!.targetRef, originalText: context.profile.headline!.text, proposedText: "承担内部工具的前端维护工作。", rationale: "明确已有职责" },
    { targetRef: context.experiences[0]!.claims[0]!.targetRef, originalText: "维护内部页面的表单校验。", proposedText: "负责内部页面表单校验的维护。", rationale: "调整已有表述" },
  ];
  const approved: string[] = [];
  const { props } = await mount({ repository });
  function Harness() {
    const [current, setCurrent] = React.useState(context);
    return h(CareerCoachWorkspace, { ...props, resumeEditContext: current,
      generate: async () => ({ model, payload: { kind: "resume", summary: "两条各自绑定原文的建议", proposals: changes } }),
      onApplyResumeProposal: async proposal => {
        const next = structuredClone(current);
        if (proposal.targetRef.kind === "profile_headline") {
          assert.equal(next.profile.headline!.text, proposal.originalText);
          next.profile.headline!.text = proposal.proposedText;
        } else {
          const target = next.experiences[0]!.claims[0]!;
          assert.equal(target.text, proposal.originalText);
          target.text = proposal.proposedText;
        }
        approved.push(proposal.proposedText); setCurrent(next);
        return { ok: true, message: "合成宿主已保存并重绘上下文" };
      },
    });
  }
  await flush(() => root!.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(Harness))));
  await click(/修改建议/);
  await share(/共享当前简历字段/);
  await click(/生成修改建议/);
  assert.equal(buttons(/核对并应用此条/).length, 2);
  await click(/核对并应用此条/);
  assert.equal(approved.length, 1);
  await click(/核对并应用此条/);
  assert.deepEqual(approved, changes.map(proposal => proposal.proposedText));
  assert.equal(buttons(/核对并应用此条/).length, 0);
  assert.ok(!body().textContent?.includes("本次授权或简历原文已变化"));
});

test("an unrelated external context edit invalidates an otherwise matching resume proposal", async () => {
  const repository = await configuredRepository();
  let writes = 0;
  const { props } = await mount({ repository, onApplyResumeProposal: async () => { writes++; return { ok: true }; } });
  await click(/修改建议/);
  await share(/共享当前简历字段/);
  await click(/生成修改建议/);
  const changedContext = structuredClone(resume);
  changedContext.profile.skills.push("外部窗口刚刚修改的技能");
  assert.equal(changedContext.profile.headline!.text, resume.profile.headline!.text, "the target source itself is unchanged");
  await flush(() => root!.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
    h(CareerCoachWorkspace, { ...props, resumeEditContext: changedContext }))));
  await click(/核对并应用此条/);
  assert.equal(writes, 0);
  assert.ok(body().textContent?.includes("本次授权或简历原文已变化"));
});

test("planning is gated by confirmed understanding and a changed goal cannot adopt an old candidate", async () => {
  const requests: CoachRequest[] = [], repository = await configuredRepository();
  await mount({ repository, generate: async request => { requests.push(request); return generated(request.mode); } });
  await click(/学习方案/); await click(/生成学习方案/);
  assert.equal(requests.length, 0); assert.match(body().textContent ?? "", /核对目标/);
  await click(/^规划分析$/); await click(/开始规划分析/);
  await click(/我确认目标与理解一致/); await click(/用本轮结论制定方案/); await click(/生成学习方案/);
  assert.equal(requests.length, 2); assert.ok(requests[1]?.confirmedGoal?.recordId);
  await fill(/本阶段目标/, "新的隔离方向"); await click(/采纳此学习方案/);
  assert.equal((await repository.load(fixtureKey))?.activePlan, undefined);
  assert.match(body().textContent ?? "", /目标确认或资料已变化/);
});

test("changing source scope permits fresh goal alignment without sending or deleting the old plan", async () => {
  const requests: CoachRequest[] = [], repository = await configuredRepository(state => withPlan(state, true));
  const oldId = (await repository.load(fixtureKey))?.activePlan?.id;
  await mount({ repository, generate: async request => { requests.push(request); return generated(request.mode); } });
  await share(/共享当前简历字段/); await click(/开始规划分析/); await click(/我确认目标与理解一致/);
  await click(/用本轮结论制定方案/); await click(/生成学习方案/);
  assert.equal(requests.length, 2); assert.equal(requests[0]?.plan, undefined); assert.equal(requests[1]?.plan, undefined);
  assert.deepEqual(requests[1]?.context?.resume, resume);
  assert.equal((await repository.load(fixtureKey))?.activePlan?.id, oldId);
});

test("an uncooperative provider times out without fallback, losing input or adopting a late reply", async () => {
  const repository = await configuredRepository(); let calls = 0, resolve!: (value: CoachGeneration) => void;
  await mount({ repository, requestTimeoutMs: 15, generate: async () => { calls++; return new Promise(done => { resolve = done; }); } });
  await fill(/本轮问题或补充回答/, "超时仍保留的草稿"); await click(/开始规划分析/);
  await act(async () => { await new Promise(done => setTimeout(done, 40)); });
  assert.match(body().textContent ?? "", /模型响应超时/);
  assert.equal(labelledField(/本轮问题或补充回答/).value, "超时仍保留的草稿");
  await flush(() => resolve(generated("analysis")));
  assert.equal(calls, 1); assert.equal((await repository.load(fixtureKey))?.records.length, 0);
});

test("drill answers survive failed assessment, retry quotes real text, and followup carries the actual answer", async () => {
  const repository = await configuredRepository(state => withPlan(state)), requests: CoachRequest[] = [];
  let fail = true;
  await mount({ repository, generate: async request => {
    requests.push(structuredClone(request));
    if (request.drill?.answer) {
      if (fail) { fail = false; throw new Error("隔离反馈暂不可用"); }
      return { model, payload: { kind: "drill", feedback: { verdict: "needs_practice", quote: "唯一键", explanation: "原答提到唯一键，缺少并发验证", nextAction: "测试并发" } } };
    }
    return { model, payload: { kind: "drill", question: { text: "如何避免重复副作用？", skill: "幂等", why: "依据确认目标", criteria: ["说明失败边界"] } } };
  } });
  await click(/针对性刷题/); await fill(/这次练什么/, "幂等"); await click(/生成一道练习题/);
  const answer = "  使用唯一键记录处理结果\n完整作答🚧END  ";
  await fill(/我的练习回答/, answer); await click(/保存回答并请求评价/);
  assert.equal((await repository.load(fixtureKey))?.drills?.[0]?.answer, answer);
  assert.equal(requests.at(-1)!.drill?.answer, answer);
  assert.match(body().textContent ?? "", /隔离反馈暂不可用/); await click(/重试本题评价/);
  assert.equal((await repository.load(fixtureKey))?.drills?.length, 1);
  assert.match(body().textContent ?? "", /原答提到唯一键/);
  await click(/根据这次回答继续练/);
  assert.match(requests.at(-1)!.input, /使用唯一键记录处理结果/);
  assert.equal(requests.at(-1)!.sourceRecordIds?.length, 2);
  assert.equal((await repository.load(fixtureKey))?.drills?.length, 2);
});

test("interview draft persists across reload and a new session archives rather than overwrites it", async () => {
  const repository = await configuredRepository();
  await mount({ repository }); await click(/模拟面试/); await click(/开始模拟面试/);
  await fill(/你的面试回答/, "尚未提交的本人草稿");
  await flush(() => root?.unmount()); root = undefined;
  await mount({ repository }); await click(/模拟面试/);
  assert.equal(labelledField(/你的面试回答/).value, "尚未提交的本人草稿");
  const original = dom.confirm; dom.confirm = () => true;
  try { await click(/重新开始面试/); } finally { dom.confirm = original; }
  assert.equal((await repository.load(fixtureKey))?.interviewHistory?.[0]?.draft, "尚未提交的本人草稿");
  assert.equal((await repository.load(fixtureKey))?.interview?.turns.length, 0);
});

test("unified task history distinguishes model timeout from a user stop", async () => {
  const repository = await configuredRepository(), agentRepository = createMemoryAgentRepository();
  const props: Props = { workspaceKey: fixtureKey, job: null, llmConfig: config, onOpenConfig: () => {}, repository, requestTimeoutMs: 20,
    generate: async () => new Promise(() => {}) };
  dom.document.body.innerHTML = '<main id="fixture"></main>'; root = createRoot(body());
  await flush(() => root!.render(h(UiPreferencesProvider, null, h(BetterMeAgentProvider, { workspaceKey: "growth-timeout", repository: agentRepository, children: h(CareerCoachWorkspace, props) }))));
  await click(/开始规划分析/);
  await act(async () => { await new Promise(done => setTimeout(done, 50)); });
  const task = (await agentRepository.load("growth-timeout"))?.tasks.at(-1);
  assert.equal(task?.status, "failed"); assert.match(task?.detail ?? "", /模型响应超时/);
});
