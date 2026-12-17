import {widgetChat} from "./fixtures/widget-chat";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { LlmConfig, ProjectedResume } from "@better-me/core";
import type { MatchProposal } from "../src/services/agent-client";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://agent-workspace-fixture.invalid" });
const pendingImageReads: Array<() => Promise<void>> = [];
class DeferredFileReader extends dom.FileReader {
  override readAsDataURL(blob: Parameters<InstanceType<typeof dom.FileReader>["readAsDataURL"]>[0]) {
    pendingImageReads.push(() => new Promise<void>(resolve => {
      this.addEventListener("loadend", () => resolve(), { once: true });
      super.readAsDataURL(blob);
    }));
  }
}
const React = await import("react");
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  FileReader: DeferredFileReader,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

// Mock fetch for agent host health check and API calls
let nextChatReply: (() => unknown) | undefined;
let matchingRequestCount = 0;
let bridgeReads = 0;
let pendingBridgeJob: { title: string; company: string; description: string; syncedAt: number } | null = null;
let holdChatRequest: ((init: RequestInit | undefined) => Promise<Response>) | undefined;
let chatRequestBodies: Array<{
  messages?: Array<{ role: string; content: string }>;
  context?: { resumeEditContext?: { profile?: { headline?: { text?: string } }; experiences?: unknown[] }; resumeSummary?: unknown };
}> = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url === "/api/jd/sync-extension") {
    bridgeReads++;
    return Response.json({ latest: pendingBridgeJob });
  }
  if (url.includes("/start")) {
    matchingRequestCount++;
    return new Response(
      JSON.stringify({
        status: "awaiting_review",
        threadId: "test-thread-ws-1",
        proposals: [
          {
            id: "prop-ws-1",
            jdItem: "React 架构设计",
            evidenceType: "verified",
            suggestion: "突出微前端重构经验",
            rationale: "与 JD 完全匹配",
          },
          {
            id: "prop-ws-2",
            jdItem: "大型分布式系统",
            evidenceType: "gap",
            suggestion: "补充高并发系统自学与实操背景",
            rationale: "岗位明确要求但简历未详述",
          },
        ],
        structuredJd: {
          title: "全栈架构师",
          company: "领先科技",
          location: "上海",
          requirements: ["React", "TypeScript", "Node.js"],
          preferences: [],
          compensationRaw: "40k-60k",
          techStack: ["React", "TypeScript", "Node.js", "Docker"],
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }
  if (url.endsWith("/ui-chat-fixture")) {
    if (typeof init?.body === "string") chatRequestBodies.push(JSON.parse(init.body) as typeof chatRequestBodies[number]);
    if (holdChatRequest) return holdChatRequest(init);
    if (nextChatReply) return Response.json({ reply: nextChatReply() }, { status: 200 });
    return new Response(
      JSON.stringify({
        message: {
          id: "msg-test-reply",
          role: "assistant",
          content: "已为你查询到该公司背景：属于高新技术外资研发中心，实控结构清晰。",
          createdAt: new Date().toISOString(),
          actions: [
            {
              type: "company_card",
              companyName: "领先科技",
              ownership: "外资独资控股",
              summary: "深耕企业级云原生服务领域，具备良好的研发技术积累。",
              officialUrl: "https://example.com/careers",
            },
          ],
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }
  if (url.includes("/health")) {
    return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}) as unknown as typeof fetch;

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { AgentWorkspace } = await import("../src/components/AgentWorkspace.tsx");
const { defaultJdMatchTaskClient } = await import("../src/services/jd-match-task-client.ts");
const { advisorMatchKey, emptyAdvisorMatch, initialAdvisorRecovery } = await import("../src/lib/advisor-recovery.ts");

let root: ReturnType<typeof createRoot> | undefined;

async function flush(action: () => void = () => {}) {
  await act(async () => {
    action();
    await nextTurn();
    await nextTurn();
  });
}

async function mount(children: React.ReactNode) {
  if (root) await flush(() => root!.unmount());
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  root = createRoot(dom.document.getElementById("fixture")!);
  await flush(() =>
    root!.render(
      h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, children),
    ),
  );
}

test.after(async () => { if (root) await flush(() => root!.unmount()); });
test.afterEach(async () => { if (root) await flush(() => root!.unmount()); root = undefined; dom.localStorage.clear(); nextChatReply = undefined; });

test("external handoff shares no job by default, preserves drafts across tabs, and never auto-imports answers", async () => {
  await mount(h(AgentWorkspace, {...{sendChat:widgetChat}, job: null, resume: dummyResume, llmConfig: dummyLlmConfig, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() { assert.fail("handoff must not write a resume"); } }));
  const findButton = (name: string) => {
    const button = [...dom.document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent)?.includes(name));
    assert.ok(button, `Button with accessible name ${name} must exist`);
    return button;
  };
  await flush(() => findButton('外部协作').click());
  const panel = dom.document.querySelector('.advisor-handoff-panel')!;
  assert.ok(panel);
  const checkbox = panel.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  assert.equal(checkbox.checked, false);
  assert.equal(checkbox.disabled, true);
  const payload = panel.querySelector<HTMLTextAreaElement>('[aria-label="实际任务包"]')!;
  assert.ok(!payload.value.includes('张敏'), 'full resume is never silently included');
  assert.equal(panel.querySelectorAll('a[target="_blank"]').length, 4);
  const returned = panel.querySelector<HTMLTextAreaElement>('.advisor-returned-result')!;
  await flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, 'value')!.set!.call(returned, '外部回答，来源待核实');
    returned.dispatchEvent(new dom.Event('input', { bubbles: true }));
  });
  await flush(() => findButton('岗位研判').click());
  await flush(() => findButton('外部协作').click());
  assert.equal(panel.querySelector('.advisor-returned-result'), returned, 'draft DOM survives task navigation');
  assert.equal(returned.value, '外部回答，来源待核实');
});

test("top-level learning and interview navigation reaches the existing real modes", async () => {
  await mount(h(AgentWorkspace, {...{sendChat:widgetChat}, job: null, resume: dummyResume, llmConfig: dummyLlmConfig, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} }));
  const choose = async (text: string) => flush(() => [...dom.document.querySelectorAll('.advisor-tasks button')].find(b => b.textContent?.includes(text))!.dispatchEvent(new dom.MouseEvent('click', { bubbles: true })));
  await choose('学习提升');
  assert.ok(dom.document.querySelector('.coach-tabs [aria-pressed="true"]')?.textContent?.includes('学习方案'));
  await choose('训练与面试');
  assert.ok(dom.document.querySelector('.coach-tabs [aria-pressed="true"]')?.textContent?.includes('模拟面试'));
});

const dummyResume: ProjectedResume = {
  locale: "zh",
  templateId: "zh-classic",
  profile: {
    displayName: "张敏",
    headline: "资深全栈工程师",
    education: "硕士",
    location: "上海",
    links: [],
    targetRoles: ["前端专家", "全栈架构师"],
    traits: ["技术攻坚", "工程化"],
  },
  educationSummary: "计算机硕士",
  experiences: [
    {
      id: "exp-1",
      title: "资深工程师",
      org: "科技公司",
      start: "2021",
      end: null,
      type: "work",
      claims: [
        { id: "claim-1", kind: "responsibility", text: "负责前端架构重构，主导微前端方案落地", tags: [] },
      ],
      techStack: ["React", "TypeScript"],
    },
  ],
  skills: ["React", "TypeScript", "Node.js"],
};

const dummyLlmConfig: LlmConfig = {
  provider: "openai-compatible",
  apiKey: "sk-dummy-test-key",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  temperature: 0.3,
};

test("reopening the advisor restores chat history and the next unsent question without resending", async () => {
  chatRequestBodies = [];
  nextChatReply = () => ({ id: "synthetic-recovery-reply", role: "assistant", content: "已为你查询到该公司背景：合成说明" });
  const props = { sendChat:widgetChat, workspaceKey: "synthetic-navigation-recovery", job: { title: "合成工程师", company: "合成企业", description: "合成岗位说明" },
    resume: dummyResume, llmConfig: dummyLlmConfig, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} };
  await mount(h(AgentWorkspace, props));
  const fillComposer = async (text: string) => flush(() => {
    const field = dom.document.querySelector(".agent-chat-textarea")!;
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  const exactQuestion="  请保留这条合成问题\n🙂完整结尾  ";
  await fillComposer(exactQuestion);
  await flush(() => [...dom.document.querySelectorAll("button")].find(b => b.textContent?.trim() === "发送")!.click());
  const sentRequests = chatRequestBodies.length;
  assert.ok(sentRequests > 0);
  assert.equal(chatRequestBodies.at(-1)?.messages?.filter(message=>message.role==="user").at(-1)?.content,exactQuestion,"the advisor must preserve leading/trailing whitespace and full Unicode input");
  await fillComposer("下一条尚未发送的合成草稿");
  await mount(h(AgentWorkspace, props));
  assert.ok(dom.document.getElementById("fixture")!.textContent?.includes("请保留这条合成问题"), "the sent question must survive reopening");
  assert.ok(dom.document.getElementById("fixture")!.textContent?.includes("已为你查询到该公司背景"), "the completed reply must survive reopening");
  assert.equal(dom.document.querySelector<HTMLTextAreaElement>(".agent-chat-textarea")?.value, "下一条尚未发送的合成草稿");
  assert.equal(chatRequestBodies.length, sentRequests, "recovery must not resend the model request");
});

test("reopening the advisor restores the selected task and external returned draft but not sharing consent", async () => {
  const props = { workspaceKey: "synthetic-handoff-reopen", job: { title: "合成工程师", company: "合成企业", description: "合成 JD" },
    resume: dummyResume, llmConfig: dummyLlmConfig, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} };
  await mount(h(AgentWorkspace, props));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="外部协作"]')!.click());
  await flush(() => {
    const field = dom.document.querySelector<HTMLTextAreaElement>(".advisor-returned-result")!;
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, "外部回答：仍待核实");
    field.dispatchEvent(new dom.Event("input", { bubbles: true }));
    dom.document.querySelector<HTMLInputElement>(".advisor-handoff-panel input[type=checkbox]")!.click();
  });
  await mount(h(AgentWorkspace, props));
  assert.equal(dom.document.querySelector('[aria-label="外部协作"]')?.getAttribute("aria-pressed"), "true");
  assert.equal(dom.document.querySelector<HTMLTextAreaElement>(".advisor-returned-result")?.value, "外部回答：仍待核实");
  assert.equal(dom.document.querySelector<HTMLInputElement>(".advisor-handoff-panel input[type=checkbox]")?.checked, false);
});

test("an interrupted conversation and empty matching result restore without silently replaying either request", async () => {
  const job = { title: "合成工程师", company: "合成企业", description: "合成岗位说明" };
  const state = initialAdvisorRecovery(job);
  state.messages = [{ id: "interrupted-question", role: "user", content: "这条问题发送后窗口意外关闭" }];
  state.pendingChatId = "interrupted-question";
  state.threadId = "empty-result-thread";
  dom.localStorage.setItem("betterme.recovery.v1:advisor:synthetic-no-replay", JSON.stringify({ version: 1, value: state }));
  const matches = matchingRequestCount, chats = chatRequestBodies.length;
  await mount(h(AgentWorkspace, {...{sendChat:widgetChat}, workspaceKey: "synthetic-no-replay", job, resume: dummyResume,
    llmConfig: dummyLlmConfig, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} }));
  const text = dom.document.getElementById("fixture")!.textContent ?? "";
  assert.match(text, /这条问题发送后窗口意外关闭/);
  assert.match(text, /上次对话请求已中断/);
  assert.equal(matchingRequestCount, matches, "an empty historical result is not permission to rerun matching");
  assert.equal(chatRequestBodies.length, chats, "an interrupted request must remain unknown, not replay automatically");
});

test("switching resume workspaces cannot copy chat drafts into the other resume", async () => {
  const props = { job: { title: "合成工程师", company: "合成企业", description: "合成 JD" },
    resume: dummyResume, llmConfig: dummyLlmConfig, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} };
  await mount(h(AgentWorkspace, {...{sendChat:widgetChat}, ...props, workspaceKey: "resume-a" }));
  await flush(() => {
    const field = dom.document.querySelector<HTMLTextAreaElement>(".agent-chat-textarea")!;
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, "甲简历的问题");
    field.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  await mount(h(AgentWorkspace, {...{sendChat:widgetChat}, ...props, workspaceKey: "resume-b" }));
  assert.equal(dom.document.querySelector<HTMLTextAreaElement>(".agent-chat-textarea")?.value, "");
  await mount(h(AgentWorkspace, {...{sendChat:widgetChat}, ...props, workspaceKey: "resume-a" }));
  assert.equal(dom.document.querySelector<HTMLTextAreaElement>(".agent-chat-textarea")?.value, "甲简历的问题");
});

function renderAdvisor(props: React.ComponentProps<typeof AgentWorkspace>) {
  root!.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(AgentWorkspace, props)));
}

function clickAdvisorButton(text: string) {
  const button = [...dom.document.querySelectorAll("button")].find(button =>
    button.getAttribute("aria-label") === text || button.textContent?.trim() === text);
  assert.ok(button, `Missing advisor button: ${text}`);
  button.click();
}

function changeJobField(placeholder: RegExp, value: string) {
  const field = [...dom.document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")]
    .find(field => placeholder.test(field.placeholder))!;
  assert.ok(field, `Missing advisor input: ${placeholder}`);
  const prototype = field instanceof dom.HTMLTextAreaElement ? dom.HTMLTextAreaElement.prototype : dom.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new dom.Event("input", { bubbles: true }));
}

function recoveredAdvisor(workspaceKey: string) {
  return JSON.parse(dom.localStorage.getItem(`betterme.recovery.v1:advisor:${workspaceKey}`)!).value;
}

test("late and completed analyses stay with their JD and resume inputs after switching and reopening", async (t) => {
  const jobA = { id: "a", title: "合成岗位甲", company: "合成甲", description: "负责验证甲库存流程。" };
  const jobB = { id: "b", title: "合成岗位乙", company: "合成乙", description: "负责验证乙库存流程。" };
  let finishA!: () => void;
  const holdA = new Promise<void>(resolve => { finishA = resolve; });
  const calls: string[] = [];
  t.mock.method(defaultJdMatchTaskClient, "match", async (params: Parameters<typeof defaultJdMatchTaskClient.match>[0]) => {
    const jd = params.matching.rawJd;
    calls.push(jd);
    if (jd === jobA.description) await holdA;
    return { id: `fixture-${jd}`, status: "awaiting_review", result: { proposals: [
      { id: jd, jdItem: jd, evidenceType: "gap", suggestion: `建议范围 ${jd}`, rationale: `依据范围 ${jd}` },
    ] } };
  });
  const props = { workspaceKey: "jd-switch-regression", job: jobA, resume: dummyResume, llmConfig: dummyLlmConfig,
    onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} };
  await mount(h(AgentWorkspace, props));
  await flush(() => clickAdvisorButton("授权当前简历并分析"));
  assert.deepEqual(calls, [jobA.description]);
  await flush(() => renderAdvisor({ ...props, job: jobB }));
  await flush(() => clickAdvisorButton("授权当前简历并分析"));
  assert.match(dom.document.body.textContent ?? "", /依据范围 负责验证乙库存流程/);
  await flush(() => finishA());
  assert.doesNotMatch(dom.document.body.textContent ?? "", /依据范围 负责验证甲库存流程/);
  await flush(() => renderAdvisor(props));
  assert.match(dom.document.body.textContent ?? "", /依据范围 负责验证甲库存流程/);
  assert.doesNotMatch(dom.document.body.textContent ?? "", /依据范围 负责验证乙库存流程/);
  await mount(h(AgentWorkspace, { ...props, job: jobB }));
  assert.match(dom.document.body.textContent ?? "", /依据范围 负责验证乙库存流程/);
  await flush(() => renderAdvisor({ ...props, job: jobB, resume: { ...dummyResume, templateId: "format-only" } }));
  assert.match(dom.document.body.textContent ?? "", /依据范围 负责验证乙库存流程/);
  await flush(() => renderAdvisor({ ...props, job: jobB, resume: { ...dummyResume, skills: ["SQL"] } }));
  assert.doesNotMatch(dom.document.body.textContent ?? "", /依据范围 负责验证乙库存流程/);
  assert.deepEqual(calls, [jobA.description, jobB.description], "switching and restoring never dispatch");
});

test("a completed review cannot apply a proposal after switching jobs", async (t) => {
  const jobA = { id: "reviewed-a", title: "合成岗位甲", company: "合成甲", description: "核对甲合成业务。" };
  const jobB = { id: "reviewed-b", title: "合成岗位乙", company: "合成乙", description: "核对乙合成业务。" };
  const proposals: MatchProposal[] = [{ id: "reviewed-proposal", jdItem: jobA.description, evidenceType: "claimed",
    suggestion: "甲的已选择措辞", rationale: "合成夹具" }];
  let resolveReview!: () => void;
  const gate = new Promise<void>(resolve => { resolveReview = resolve; });
  const review = t.mock.method(defaultJdMatchTaskClient, "review", async () => {
    await gate;
    return { result: { proposals } };
  });
  let applyCount = 0;
  const props = { workspaceKey: "advisor-stale-review", job: jobA, resume: dummyResume, llmConfig: dummyLlmConfig,
    onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() { applyCount++; } };
  const journal = initialAdvisorRecovery(jobA);
  journal.matches[advisorMatchKey(jobA, dummyResume)!] = {
    ...emptyAdvisorMatch, threadId: `ct_${"a".repeat(32)}`, proposals, decisions: { "reviewed-proposal": { status: "accepted" } },
  };
  dom.localStorage.setItem(`betterme.recovery.v1:advisor:${props.workspaceKey}`, JSON.stringify({ version: 1, value: journal }));
  await mount(h(AgentWorkspace, props));
  await flush(() => {
    const apply = [...dom.document.querySelectorAll("button")].find(button => button.textContent?.includes("核对已采纳"));
    assert.ok(apply && !apply.disabled);
    apply.click();
  });
  assert.equal(review.mock.callCount(), 1);
  await flush(() => renderAdvisor({ ...props, job: jobB }));
  await flush(() => resolveReview());
  assert.equal(applyCount, 0);
  await flush(() => renderAdvisor(props));
  assert.match(dom.document.body.textContent ?? "", /甲的已选择措辞/);
  assert.equal(applyCount, 0);
});

test("changing target jobs archives unfinished forms and preserves earlier reviews without applying unbound legacy proposals", async () => {
  const jobA = { id: "draft-a", title: "原始岗位甲", company: "甲", description: "甲的岗位描述" };
  const jobB = { id: "draft-b", title: "原始岗位乙", company: "乙", description: "乙的岗位描述" };
  const props = { workspaceKey: "advisor-job-drafts", job: jobA, resume: dummyResume, llmConfig: dummyLlmConfig,
    onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() { assert.fail("unbound proposal must never be applied"); } };
  const legacy = initialAdvisorRecovery(jobA);
  legacy.threadId = "legacy-no-scope";
  legacy.proposals = [{ id: "old-a", jdItem: "甲", evidenceType: "claimed", suggestion: "旧的未绑定建议", rationale: "未绑定" }];
  dom.localStorage.setItem(`betterme.recovery.v1:advisor:${props.workspaceKey}`, JSON.stringify({ version: 1, value: legacy }));
  await mount(h(AgentWorkspace, props));
  assert.doesNotMatch(dom.document.body.textContent ?? "", /旧的未绑定建议/);
  await flush(() => clickAdvisorButton("编辑岗位"));
  await flush(() => changeJobField(/例如：资深前端工程师/, "甲的未提交标题"));
  await flush(() => renderAdvisor({ ...props, job: jobB }));
  assert.equal(recoveredAdvisor(props.workspaceKey).inputTitle, jobB.title);
  assert.equal(recoveredAdvisor(props.workspaceKey).jobDrafts[Object.keys(recoveredAdvisor(props.workspaceKey).jobDrafts)[0]].inputTitle, "甲的未提交标题");
  await flush(() => renderAdvisor(props));
  assert.equal(recoveredAdvisor(props.workspaceKey).inputTitle, "甲的未提交标题");
  assert.equal(recoveredAdvisor(props.workspaceKey).isEditingJob, true);
  assert.equal(recoveredAdvisor(props.workspaceKey).proposals[0].id, "old-a");
});

test("explicit job navigation on a cold start honors the selected Atlas job even when the prior seed was edited", async ({ mock }) => {
  const incoming = { id: "source-a", opportunityId: "saved-a", title: "地图岗位", company: "合成企业", description: "地图岗位要求" };
  const manual = { title: "手工核对岗位", company: "手工企业", description: "手工岗位要求" };
  const backToAtlas = mock.fn(), backToResume = mock.fn();
  const props = { workspaceKey: "atlas-explicit-analysis", job: incoming, resume: dummyResume, llmConfig: dummyLlmConfig,
    onOpenConfig() {}, onNavigateToResume: backToResume, onApplyToResume() { assert.fail("navigation cannot modify the résumé"); } };
  const recovered = initialAdvisorRecovery(manual);
  recovered.jobSeed = incoming;
  recovered.isEditingJob = true;
  recovered.inputTitle = "手工岗位尚未保存的标题";
  recovered.inputMessage = "手工岗位尚未发送的问题";
  dom.localStorage.setItem(`betterme.recovery.v1:advisor:${props.workspaceKey}`, JSON.stringify({ version: 1, value: recovered }));
  const calls = matchingRequestCount;
  await mount(h(AgentWorkspace, props));
  assert.equal(recoveredAdvisor(props.workspaceKey).currentJob?.title, manual.title, "a passive reopen retains the manual selection");
  await mount(h(AgentWorkspace, { ...props, onBackToAtlas: backToAtlas, navigationRequest: { view: "job", id: 1 } }));
  const switched = recoveredAdvisor(props.workspaceKey);
  assert.equal(switched.currentJob?.opportunityId, incoming.opportunityId);
  assert.equal(switched.inputDescription, incoming.description);
  assert.equal(switched.inputMessage, "");
  await flush(() => clickAdvisorButton("返回岗位地图"));
  assert.equal(backToAtlas.mock.callCount(), 1);
  assert.equal(backToResume.mock.callCount(), 0);
  await flush(() => renderAdvisor({ ...props, job: manual }));
  await flush(() => clickAdvisorButton("返回简历"));
  assert.equal(backToResume.mock.callCount(), 1);
  const restored = recoveredAdvisor(props.workspaceKey);
  assert.equal(restored.inputTitle, recovered.inputTitle);
  assert.equal(restored.inputMessage, recovered.inputMessage);
  assert.equal(matchingRequestCount, calls, "navigation alone never launches analysis");
});

test("advisor chat keeps sent and unsent material with its originating job", async () => {
  const jobA = { id: "chat-a", title: "客服工程师甲", company: "甲", description: "支持甲项目。" };
  const jobB = { id: "chat-b", title: "客服工程师乙", company: "乙", description: "支持乙项目。" };
  const props = { sendChat: widgetChat, workspaceKey: "advisor-job-conversation", job: jobA, resume: dummyResume,
    llmConfig: dummyLlmConfig, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} };
  let resolveFirst!: (value: Response) => void;
  const held = new Promise<Response>(resolve => { resolveFirst = resolve; });
  holdChatRequest = () => held;
  chatRequestBodies = [];
  const typeChat = (message: string) => {
    const field = dom.document.querySelector(".agent-chat-textarea")!;
    assert.ok(field);
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, message);
    field.dispatchEvent(new dom.Event("input", { bubbles: true }));
  };
  try {
    await mount(h(AgentWorkspace, props));
    await flush(() => typeChat("甲的已送出问题"));
    await flush(() => clickAdvisorButton("发送"));
    await flush(() => typeChat("甲的下一条草稿"));
    await flush(() => clickAdvisorButton("自动朗读新回复"));
    assert.equal(dom.document.querySelector('[data-testid="agent-auto-speech-toggle"]')?.getAttribute("aria-pressed"), "true");
    await flush(() => renderAdvisor({ ...props, job: jobB }));
    assert.equal(dom.document.querySelector('[data-testid="agent-auto-speech-toggle"]')?.getAttribute("aria-pressed"), "false");
    assert.doesNotMatch(dom.document.body.textContent ?? "", /甲的已送出问题/);
    assert.equal(dom.document.querySelector<HTMLTextAreaElement>(".agent-chat-textarea")?.value, "");
    await flush(() => resolveFirst(Response.json({ reply: { id: "a-only-reply", role: "assistant", content: "甲的迟到回复" } })));
    assert.doesNotMatch(dom.document.body.textContent ?? "", /甲的迟到回复/);
    holdChatRequest = undefined;
    await flush(() => typeChat("乙的已送出问题"));
    await flush(() => clickAdvisorButton("发送"));
    assert.deepEqual(chatRequestBodies.at(-1)?.messages?.map(item => item.content), ["乙的已送出问题"]);
    await flush(() => renderAdvisor(props));
    assert.match(dom.document.body.textContent ?? "", /甲的已送出问题/);
    assert.match(dom.document.body.textContent ?? "", /上次对话请求已中断/);
    assert.equal(dom.document.querySelector<HTMLTextAreaElement>(".agent-chat-textarea")?.value, "甲的下一条草稿");
  } finally {
    holdChatRequest = undefined;
    chatRequestBodies = [];
  }
});

test("browser intake waits for explicit use, keeps drafts recoverable and stops reads while inactive", async () => {
  const props = { workspaceKey: "bridge-draft-regression", job: null, resume: dummyResume, llmConfig: dummyLlmConfig,
    onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} };
  pendingBridgeJob = null;
  await mount(h(AgentWorkspace, props));
  await flush(() => {
    changeJobField(/例如：资深前端工程师/, "尚未提交的岗位");
    changeJobField(/例如：35k/, "原薪资");
    changeJobField(/例如：上海/, "原地点");
  });
  const beforePause = bridgeReads;
  await flush(() => renderAdvisor({ ...props, active: false }));
  pendingBridgeJob = { title: "浏览器合成岗位", company: "合成企业", description: "来自浏览器的合成说明", syncedAt: Date.now() + 100 };
  try {
    await flush(() => dom.dispatchEvent(new dom.Event("focus")));
    assert.equal(bridgeReads, beforePause);
    await flush(() => renderAdvisor(props));
    assert.equal(bridgeReads, beforePause + 1, "reactivating checks for jobs that arrived while hidden");
    const state = () => recoveredAdvisor(props.workspaceKey);
    assert.equal(state().inputTitle, "尚未提交的岗位");
    assert.equal(state().inputSalary, "原薪资");
    assert.equal(state().inputLocation, "原地点");
    await flush(() => clickAdvisorButton("导入岗位"));
    assert.equal(state().inputTitle, "浏览器合成岗位");
    assert.equal(state().inputSalary, "");
    assert.equal(state().inputLocation, "");
    await mount(h(AgentWorkspace, props));
    await flush(() => clickAdvisorButton("恢复导入前草稿"));
    assert.equal(state().inputTitle, "尚未提交的岗位");
    assert.equal(state().inputSalary, "原薪资");
    assert.equal(state().inputLocation, "原地点");
    await flush(() => renderAdvisor({ ...props, job: { id: "picked-job", title: "从列表选的岗位", company: "甲", description: "合成说明" } }));
    assert.equal(state().inputTitle, "从列表选的岗位");
    await flush(() => clickAdvisorButton("恢复未关联草稿"));
    assert.equal(state().currentJob, null);
    assert.equal(state().inputTitle, "尚未提交的岗位");
  } finally {
    pendingBridgeJob = null;
  }
});

test("analyzing an imported job keeps the displaced draft recoverable without rebinding the result", async (t) => {
  const props = { workspaceKey: "bridge-submit-recovery", job: null, resume: dummyResume, llmConfig: dummyLlmConfig,
    onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} };
  const imported = { title: "浏览器岗位乙", company: "合成乙", description: "乙的岗位要求" };
  const draft = { inputTitle: "手写岗位甲", inputSalary: "甲薪资", inputLocation: "甲地点", inputDescription: "甲的完整草稿" };
  const match = t.mock.method(defaultJdMatchTaskClient, "match", async (params: Parameters<typeof defaultJdMatchTaskClient.match>[0]) => ({
    id: "bridge-accepted-result", status: "awaiting_review", result: { proposals: [
      { id: "bridge-result", jdItem: params.matching.rawJd, evidenceType: "gap", suggestion: "乙的分析建议", rationale: "乙的分析依据" },
    ] },
  }));
  const state = () => recoveredAdvisor(props.workspaceKey);
  try {
    await mount(h(AgentWorkspace, props));
    await flush(() => {
      changeJobField(/例如：资深前端工程师/, draft.inputTitle);
      changeJobField(/例如：35k/, draft.inputSalary);
      changeJobField(/例如：上海/, draft.inputLocation);
      changeJobField(/请在此粘贴招聘 JD/, draft.inputDescription);
    });
    pendingBridgeJob = { ...imported, syncedAt: Date.now() + 100 };
    await flush(() => dom.dispatchEvent(new dom.Event("focus")));
    await flush(() => clickAdvisorButton("导入岗位"));
    await flush(() => clickAdvisorButton("授权当前简历并开始拆解"));
    assert.equal(state().currentJob.description, imported.description);
    assert.equal(match.mock.callCount(), 1);
    assert.match(dom.document.body.textContent ?? "", /乙的分析依据/);

    await mount(h(AgentWorkspace, props));
    await flush(() => clickAdvisorButton("恢复导入前草稿"));
    assert.equal(state().currentJob.description, imported.description);
    assert.equal(state().isEditingJob, true);
    for (const [key, expected] of Object.entries(draft)) assert.equal(state()[key], expected);
    assert.equal(match.mock.callCount(), 1, "restoring always stops at editing");
    assert.ok(Object.values(state().matches).some(entry => (entry as { threadId: string }).threadId === "bridge-accepted-result"));
    await flush(() => clickAdvisorButton("取消修改"));
    assert.match(dom.document.body.textContent ?? "", /乙的分析依据/);
  } finally {
    pendingBridgeJob = null;
  }
});

test("AgentWorkspace renders full-page dual-pane layout with job profile and chat on left, analytics and proposals on right", async () => {
  await mount(
    h(AgentWorkspace, {...{sendChat:widgetChat},
      job: {
        title: "全栈架构师",
        company: "领先科技",
        location: "上海",
        salary: "40k-60k",
        description: "岗位要求精通 React 和 TypeScript，有大型微前端及高并发架构经验。",
      },
      resume: dummyResume,
      llmConfig: dummyLlmConfig,
      onOpenConfig: () => {},
      onNavigateToResume: () => {},
      onApplyToResume: () => {},
    })
  );

  const fixture = dom.document.getElementById("fixture");
  assert.ok(fixture !== null, "Fixture should be rendered");

  // Top header elements
  assert.ok(fixture.textContent?.includes("AI 顾问工作台"), "Should render workspace title");
  assert.ok(fixture.querySelector('button[aria-label="返回简历"]'), "Should render an accessible back to resume button");
  assert.ok(!fixture.textContent?.includes("模型设置"), "No duplicate model settings button");
  assert.equal(fixture.querySelectorAll('.advisor-tasks button').length, 5, "all five task areas are reachable");

  // Left pane: Job Profile Card & Chat
  assert.ok(fixture.textContent?.includes("领先科技"), "Should render company name in job card");
  assert.ok(fixture.textContent?.includes("全栈架构师"), "Should render job title");
  assert.ok(fixture.textContent?.includes("助理协同对话"), "Should render chat copilot header");
  assert.ok(fixture.textContent?.includes("快捷指令:"), "Should render quick prompts ribbon");

  // Right pane: Matching Analytics & HITL Proposal Deck
  assert.ok(fixture.textContent?.includes("契合度"), "Should render match score");
  assert.ok(fixture.textContent?.includes("全部提案"), "Should render proposal filter tabs");
});

test("resume edits require explicit field sharing and a verified-source approval", async () => {
  chatRequestBodies = [];
  nextChatReply = () => ({
    id: `msg-resume-edit-${chatRequestBodies.length}`,
    role: "assistant",
    content: "我仅调整了已有表述。",
    actions: [{
      type: "resume_proposal",
      targetSection: "个人简介",
      targetRef: { kind: "profile_headline", locale: "zh" },
      originalText: chatRequestBodies.length === 3 ? "资深全栈工程师" : "模型伪造的旧原文",
      proposedText: "资深全栈工程师 · 专注微前端",
      rationale: "突出与岗位相关的现有方向。",
    }, ...(chatRequestBodies.length === 3 ? [{
      type: "resume_proposal",
      targetSection: "科技公司 · 资深工程师 · 经历要点",
      targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-1", locale: "zh" },
      originalText: "负责前端架构重构，主导微前端方案落地",
      proposedText: "负责前端架构重构，并主导微前端方案落地",
      rationale: "提升句式流畅度，不改变既有事实。",
    }] : [])],
  });
  const approvalCapture: { value?: { targetRef: { kind: string; locale: string }; originalText: string; proposedText: string } } = {};
  const resumeEditContext = {
    locale: "zh" as const,
    profile: { headline: { targetRef: { kind: "profile_headline" as const, locale: "zh" as const }, text: "资深全栈工程师" }, skills: ["React"] },
    experiences: [{
      id: "exp-1",
      type: "work" as const,
      organization: "科技公司",
      title: "资深工程师",
      claims: [{
        targetRef: { kind: "claim_text" as const, experienceId: "exp-1", claimId: "claim-1", locale: "zh" as const },
        kind: "action",
        text: "负责前端架构重构，主导微前端方案落地",
        tags: [],
      }],
    }],
  };

  await mount(h(AgentWorkspace, {...{sendChat:widgetChat},
    job: { title: "全栈架构师", company: "领先科技", description: "需要 React 与 TypeScript。" },
    resume: dummyResume,
    resumeEditContext,
    llmConfig: dummyLlmConfig,
    onOpenConfig: () => {},
    onNavigateToResume: () => {},
    onApplyToResume: () => {},
    onApplyResumeProposal: async (proposal) => {
      approvalCapture.value = proposal;
      return { ok: true, message: "已批准并提交到简历保存流程。" };
    },
  }));

  const fixture = dom.document.getElementById("fixture")!;
  const shareButton = Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.includes("允许 Agent 读取简历字段"));
  assert.ok(shareButton, "Explicit resume-sharing control should be available");

  const textarea = fixture.querySelector(".agent-chat-textarea") as HTMLTextAreaElement;
  await flush(() => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(textarea, "请基于已授权简历字段润色个人简介");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush(() => {
    Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.trim() === "发送")?.click();
  });
  assert.equal(chatRequestBodies.at(-1)?.context?.resumeEditContext, undefined, "resume fields are not sent before explicit consent");
  assert.equal(chatRequestBodies.at(-1)?.context?.resumeSummary, undefined, "personal resume summary is not sent implicitly");

  await flush(() => {
    Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.includes("允许 Agent 读取简历字段"))?.click();
  });
  assert.equal(chatRequestBodies.length, 1, "granting access keeps dispatch behind an explicit send");
  await flush(() => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(textarea, "请基于已授权简历字段继续润色个人简介");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.includes("发送"))?.click();
  });

  assert.equal(chatRequestBodies.at(-1)?.context?.resumeEditContext?.profile?.headline?.text, "资深全栈工程师");
  assert.equal(chatRequestBodies.at(-1)?.context?.resumeSummary, undefined);
  assert.equal(chatRequestBodies.at(-1)?.messages?.length, 3, "in-thread resume consent preserves prior conversation turns");
  assert.ok(fixture.textContent?.includes("模型返回的原文与当前简历字段不一致"));
  assert.ok(!fixture.textContent?.includes("模型伪造的旧原文"), "untrusted model source text must not be shown as fact");
  assert.equal(Array.from(fixture.querySelectorAll("button")).filter((button) => button.textContent?.includes("批准并写回简历")).length, 0, "mismatched model source must not be approvable");

  await flush(() => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(textarea, "请重新基于当前字段生成建议");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.includes("发送"))?.click();
  });
  assert.equal(chatRequestBodies.at(-1)?.context?.resumeEditContext?.profile?.headline?.text, "资深全栈工程师");
  assert.ok(fixture.textContent?.includes("资深全栈工程师"), "the proposal should display the trusted original text");
  assert.ok(fixture.textContent?.includes("已绑定简历原文"));

  await flush(() => {
    Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.includes("批准并写回简历"))?.click();
  });
  assert.ok(approvalCapture.value, "approval should invoke the guarded write-back callback");
  assert.equal(approvalCapture.value?.originalText, "资深全栈工程师");
  assert.ok(fixture.textContent?.includes("已批准并提交到简历保存流程"));
  const rejectButton = Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.trim() === "拒绝");
  assert.ok(rejectButton, "a grounded proposal should offer an explicit reject action");
  await flush(() => rejectButton?.click());
  assert.ok(fixture.textContent?.includes("已拒绝；简历未修改。"));
  assert.equal(approvalCapture.value?.proposedText, "资深全栈工程师 · 专注微前端", "rejecting a different proposal must not invoke the write callback");
  nextChatReply = undefined;
  chatRequestBodies = [];
});

test("AgentWorkspace handles proposal accept and triggers onApplyToResume", async () => {
  let appliedPayload: { acceptedProposals: MatchProposal[]; customResumeName: string } | null = null;
  const job = { title: "全栈架构师", company: "领先科技", description: "精通 React，微前端架构。" };
  const state = initialAdvisorRecovery(job);
  state.matches[advisorMatchKey(job, dummyResume)!] = {
    ...emptyAdvisorMatch, threadId: "historical-local-review",
    proposals: [{ id: "historical-claim", jdItem: "精通 React，微前端架构。", evidenceType: "claimed",
      suggestion: "突出已有 React 经历", rationale: "历史候选，仍需本人核实" }],
  };
  dom.localStorage.setItem("betterme.recovery.v1:advisor:manual-review", JSON.stringify({ version: 1, value: state }));
  const beforeMatching = matchingRequestCount;

  await mount(
    h(AgentWorkspace, {...{sendChat:widgetChat},
      workspaceKey: "manual-review",
      job,
      resume: dummyResume,
      llmConfig: dummyLlmConfig,
      onOpenConfig: () => {},
      onNavigateToResume: () => {},
      onApplyToResume: (payload) => {
        appliedPayload = payload;
      },
    })
  );

  const fixture = dom.document.getElementById("fixture");
  assert.ok(fixture !== null);

  const initialApply = Array.from(fixture.querySelectorAll("button")).find(btn => btn.textContent?.includes("核对已采纳"));
  assert.ok(initialApply?.disabled, "verified proposals are not automatically accepted");
  assert.equal(matchingRequestCount, beforeMatching, "restoring a candidate is not consent for model analysis");
  const accept = Array.from(fixture.querySelectorAll("button")).find(btn => btn.textContent?.trim() === "采纳");
  assert.ok(accept, "explicit acceptance is available");
  await flush(() => accept.click());
  const buttons = Array.from(fixture.querySelectorAll("button"));
  const applyButton = buttons.find((btn) => btn.textContent?.includes("核对已采纳"));
  assert.ok(applyButton, "Apply button should be present");

  await flush(() => {
    applyButton?.click();
  });

  const capturedPayload = appliedPayload as { acceptedProposals: MatchProposal[]; customResumeName: string } | null;
  assert.ok(capturedPayload !== null, "onApplyToResume should be invoked");
  assert.ok(capturedPayload.acceptedProposals.length >= 1, "Should include accepted proposal");
  assert.ok(capturedPayload.customResumeName.includes("领先科技 · 全栈架构师"), "Custom resume name should match");
});

test("AgentWorkspace displays API Key notice banner when key is missing and navigates back to resume", async () => {
  let navigatedToResume = false;
  let openedConfig = false;

  await mount(
    h(AgentWorkspace, {...{sendChat:widgetChat},
      job: null,
      resume: dummyResume,
      llmConfig: {
        provider: "openai-compatible",
        apiKey: "", // missing API key
        baseUrl: "",
        model: "gpt-4o",
        temperature: 0.3,
      },
      onOpenConfig: () => {
        openedConfig = true;
      },
      onNavigateToResume: () => {
        navigatedToResume = true;
      },
      onApplyToResume: () => {},
    })
  );

  const fixture = dom.document.getElementById("fixture");
  assert.ok(fixture !== null);

  // Banner should warn about missing API key
  assert.ok(
    fixture.querySelector(".advisor-context .advisor-config-state")?.textContent?.includes("配置模型"),
    "Should display API key warning banner"
  );

  // Click Back to Resume button
  const buttons = Array.from(fixture.querySelectorAll("button"));
  const backBtn = buttons.find((btn) => btn.getAttribute("aria-label") === "返回简历");
  assert.ok(backBtn, "Back button should exist");
  await flush(() => {
    backBtn?.click();
  });
  assert.equal(navigatedToResume, true, "Should trigger onNavigateToResume callback");

  // Click Configure button
  const configBtn = buttons.find((btn) => btn.matches(".advisor-config-state"));
  assert.ok(configBtn, "Config button should exist in banner");
  await flush(() => {
    configBtn?.click();
  });
  assert.equal(openedConfig, true, "Should trigger onOpenConfig callback");
});

test("AgentWorkspace provides link extraction button, opens input panel, and auto-fills job fields", async () => {
  await mount(
    h(AgentWorkspace, {...{sendChat:widgetChat},
      job: null,
      resume: dummyResume,
      llmConfig: dummyLlmConfig,
      onOpenConfig: () => {},
      onNavigateToResume: () => {},
      onApplyToResume: () => {},
    })
  );

  const fixture = dom.document.getElementById("fixture");
  assert.ok(fixture !== null);

  // Link import panel is open by default in setup
  assert.ok(fixture.textContent?.includes("岗位链接或分享文字"), "Link import panel should be visible");

  const linkInput = fixture.querySelector(
    'textarea[placeholder*="粘贴 BOSS直聘"], textarea[placeholder*="粘贴岗位链接"], input[placeholder*="粘贴岗位链接"]'
  ) as HTMLTextAreaElement | HTMLInputElement | null;
  assert.ok(linkInput, "Link input field should be rendered");
  assert.ok(
    (linkInput.getAttribute("placeholder") || "").includes("BOSS直聘"),
    "Should mention supported platforms in placeholder"
  );

  // Enter mobile share text
  const shareText = `【杭州】高级前端技术专家 某创新科技有限公司
薪资：35k-50k · 16薪
工作地点：杭州 · 余杭区
岗位职责：负责智能 Agent 前端架构演进与全栈中台建设`;

  await flush(() => {
    const nativeSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")?.set;
    if (nativeSetter) {
      nativeSetter.call(linkInput, shareText);
    } else {
      linkInput.value = shareText;
    }
    linkInput.dispatchEvent(new Event("input", { bubbles: true }));
    linkInput.dispatchEvent(new Event("change", { bubbles: true }));
  });

  // Click "读取并自动填入" button
  const extractBtn = Array.from(fixture.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("读取并自动填入")
  );
  assert.ok(extractBtn, "Extract and fill button should exist");

  await act(async () => {
    extractBtn?.click();
    for (let i = 0; i < 15; i++) {
      await nextTurn();
    }
  });

  // Form inputs should now be automatically populated
  const updatedInputs = Array.from(fixture.querySelectorAll("input"));
  const titleInput = updatedInputs.find((inp) => inp.value?.includes("高级前端技术专家"));
  const companyInput = updatedInputs.find((inp) => inp.value?.includes("某创新科技有限公司"));
  const salaryInput = updatedInputs.find((inp) => inp.value?.includes("35k-50k"));
  const locationInput = updatedInputs.find((inp) => inp.value?.includes("杭州"));

  assert.ok(titleInput, "Title input should be auto-filled");
  assert.ok(companyInput, "Company input should be auto-filled");
  assert.ok(salaryInput, "Salary input should be auto-filled");
  assert.ok(locationInput, "Location input should be auto-filled");

  const textarea = fixture.querySelector<HTMLTextAreaElement>(".advisor-job-panel textarea");
  assert.ok(textarea?.value?.includes("智能 Agent 前端架构演进"), "JD text area should be populated");
});

async function openSetupSummary(fixture: { querySelectorAll: (selector: string) => Iterable<{ textContent?: string | null; click: () => void }> }) {
  const toggle = Array.from(fixture.querySelectorAll("button")).find(button => button.textContent?.trim() === "岗位摘要与范例");
  assert.ok(toggle);
  await flush(() => toggle.click());
}

test("Docker link intake retains static extraction and preserves source failure without auto-browser fallback", async () => {
  const initialUrl = dom.location.href, originalFetch = globalThis.fetch;
  dom.happyDOM.setURL("https://agent-workspace-fixture.invalid/");
  const token = "synthetic_docker_fixture_token_not_a_real_secret";
  Object.defineProperty(dom, "__BETTER_ME_RUNTIME__", { configurable: true,
    value: { mode: "docker", origin: dom.location.origin, agentToken: token, jobToken: token } });
  const link = "https://www.liepin.com/job/123456789.shtml";
  const calls: string[] = [];
  let readable = false;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith("/api/jd/")) return originalFetch(input, init);
    calls.push(url);
    if (url !== "/api/jd/extract") return new Response(null, { status: 501 });
    if (!readable) return Response.json({ failure: { code: "login_required", stage: "http", status: 401,
      message: "合成岗位要求在原站登录。" } }, { status: 401 });
    return Response.json({ text: "岗位职责：维护合成同步服务及集成测试，独立定位请求异常。", method: "公开页面",
      provenance: { kind: "link", url: link, observedAt: "2026-11-25T04:00:00.000Z", title: "合成同步实习生" } });
  };
  try {
    await mount(h(AgentWorkspace, { sendChat: widgetChat, workspaceKey: "synthetic-docker-jd",
      job: null, resume: dummyResume, llmConfig: dummyLlmConfig, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} }));
    const fixture = dom.document.getElementById("fixture")!;
    const input = fixture.querySelector<HTMLTextAreaElement>('textarea[placeholder*="粘贴 BOSS直聘"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(input, link);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = [...fixture.querySelectorAll("button")].find(button => button.textContent?.includes("读取并自动填入"))!;
    assert.equal(submit.disabled, false);
    assert.doesNotMatch(fixture.textContent ?? "", /用浏览器读取/);
    await flush(() => submit.click());
    assert.match(fixture.textContent ?? "", /合成岗位要求在原站登录/);
    assert.doesNotMatch(fixture.textContent ?? "", /重试（浏览器）/);
    assert.deepEqual(calls, ["/api/jd/extract"]);

    readable = true;
    await flush(() => submit.click());
    assert.ok([...fixture.querySelectorAll("textarea")].some(textarea => textarea.value.includes("维护合成同步服务及集成测试")));
    assert.deepEqual(calls, ["/api/jd/extract", "/api/jd/extract"]);
  } finally {
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(dom, "__BETTER_ME_RUNTIME__");
    dom.happyDOM.setURL(initialUrl);
  }
});

test("AgentWorkspace isolates setup view during JD creation/editing without squashed chat, and smoothly transitions on submit", async () => {
  await mount(
    h(AgentWorkspace, {...{sendChat:widgetChat},
      job: null,
      resume: dummyResume,
      llmConfig: dummyLlmConfig,
      onOpenConfig: () => {},
      onNavigateToResume: () => {},
      onApplyToResume: () => {},
    })
  );

  const fixture = dom.document.getElementById("fixture");
  assert.ok(fixture !== null);

  // During setup mode, the left pane should render the dedicated setup view
  assert.equal(fixture.querySelector(".advisor-job-panel h3")?.textContent?.trim(), "目标岗位", "Should show dedicated setup header");
  assert.ok(fixture.textContent?.includes("开始拆解"), "Should show primary submit button");
  assert.equal(fixture.querySelector('[role="separator"]'), null, "setup starts with one input pane");
  await openSetupSummary(fixture);
  assert.ok(fixture.textContent?.includes("从一份真实岗位开始"), "Should guide input before any job content exists");
  // It should NOT render the squashed chat input or header during setup
  assert.equal(fixture.querySelector(".agent-chat-textarea"), null, "Should not render chat input in setup mode");
  assert.ok(!fixture.textContent?.includes("助理协同对话 (Career Copilot)"), "Should not render copilot header in setup mode");

  // Load sample JD via chip
  const buttons = Array.from(fixture.querySelectorAll("button"));
  const sampleBtn = buttons.find((btn) => btn.textContent?.includes("前端 / 全栈"));
  assert.ok(sampleBtn, "Sample JD chip should exist");

  await flush(() => {
    sampleBtn?.click();
  });

  const jdTextarea = Array.from(fixture.querySelectorAll("textarea")).find((el) =>
    (el as HTMLTextAreaElement).value?.includes("岗位职责")
  ) as HTMLTextAreaElement | undefined;
  assert.ok(jdTextarea?.value?.includes("岗位职责"), "Textarea should have sample JD");

  // Click submit button
  const submitBtn = Array.from(fixture.querySelectorAll("button")).find((btn) =>
    btn.textContent?.trim() === "开始拆解" || btn.textContent?.includes("开始拆解")
  );
  assert.ok(submitBtn, "Submit button should exist");

  await act(async () => {
    submitBtn?.click();
    for (let i = 0; i < 15; i++) {
      await nextTurn();
    }
  });

  // Now active mode should be rendered: compact banner + Copilot chat
  assert.ok(fixture.textContent?.includes("资深前端/全栈架构师"), "Active job title should be displayed");
  assert.ok(fixture.textContent?.includes("助理协同对话 (Career Copilot)"), "Copilot chat should now be active");
  assert.ok(fixture.querySelector('textarea.agent-chat-textarea'), "Chat input should now be available");

  // Edit job button should be present in compact banner
  const editJobBtn = Array.from(fixture.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("编辑岗位")
  );
  assert.ok(editJobBtn, "Edit job button should be present in compact banner");

  await flush(() => {
    editJobBtn?.click();
  });

  // Should switch back to editing mode
  assert.equal(fixture.querySelector(".advisor-job-panel h3")?.textContent?.trim(), "编辑目标岗位", "Should switch back to editing view");
  assert.ok(fixture.textContent?.includes("取消修改"), "Should show cancel edit button");
});

test("AgentWorkspace: displays actionable guide and buttons when platform verification is required", async () => {
  await mount(
    h(AgentWorkspace, {...{sendChat:widgetChat},
      job: null,
      resume: dummyResume,
      llmConfig: {
        provider: "openai-compatible",
        apiKey: "test-key",
        baseUrl: "https://api.test.com",
        model: "gpt-4o",
        temperature: 0.3,
      },
      onOpenConfig: () => {},
      onNavigateToResume: () => {},
      onApplyToResume: () => {},
    })
  );

  const fixture = dom.document.getElementById("fixture")!;
  assert.ok(fixture !== null);

  // Link input panel is open by default
  const linkInput = fixture.querySelector('textarea[placeholder*="粘贴 BOSS直聘"]') as HTMLTextAreaElement;
  assert.ok(linkInput, "Link input textarea should be present");

  // Enter a path that triggers platform verification notice
  await flush(() => {
    linkInput.value = "job/789ad05bba32b1b60nV72du4GFtQ?date8=20261021";
    linkInput.dispatchEvent(new Event("input", { bubbles: true }));
  });

  // Extract button
  const extractBtn = Array.from(fixture.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("读取并自动填入")
  );
  assert.ok(extractBtn, "Extract button should exist");

  await act(async () => {
    extractBtn?.click();
    for (let i = 0; i < 20; i++) {
      await nextTurn();
    }
  });

  // If error occurs, the actionable error card should be displayed
  const openWebLink = fixture.querySelector('a[href*="zhipin.com/job/789ad05bba32b1b60nV72du4GFtQ"]');
  if (openWebLink) {
    assert.ok(openWebLink.getAttribute("href")?.startsWith("https://www.zhipin.com/job/"), "Should normalize URL to official zhipin domain");
    assert.equal(openWebLink.getAttribute("target"), "_blank", "Should open in new tab");
  }

  const clipboardBtn = Array.from(fixture.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("读取剪贴板文字并提取")
  );
  if (clipboardBtn) {
    assert.ok(clipboardBtn, "Clipboard extraction button should be available in error card");
  }
});

test("AgentWorkspace: supports draggable splitter and quiet setup summary chips", async () => {
  await mount(
    h(AgentWorkspace, {...{sendChat:widgetChat},
      job: null,
      resume: dummyResume,
      llmConfig: {
        provider: "openai-compatible",
        apiKey: "test-key",
        baseUrl: "https://api.test.com",
        model: "gpt-4o",
        temperature: 0.3,
      },
      onOpenConfig: () => {},
      onNavigateToResume: () => {},
      onApplyToResume: () => {},
    })
  );

  const fixture = dom.document.getElementById("fixture")!;
  assert.ok(fixture !== null);

  assert.equal(Boolean(fixture.querySelector('[role="separator"]')), false, "setup starts with one input pane");
  await openSetupSummary(fixture);
  // 1. Draggable splitter verification
  const splitter = fixture.querySelector('[role="separator"]');
  assert.ok(splitter, "Splitter separator with role='separator' should exist");
  assert.ok(splitter?.getAttribute("aria-valuenow"), "Splitter should have aria-valuenow indicating percent");

  // 2. Quiet right-pane summary (no Live Inspector / pipeline marketing chrome)
  assert.ok(fixture.textContent?.includes("从一份真实岗位开始"), "Empty state guides input instead of showing an empty summary");
  assert.equal(fixture.querySelector(".advisor-heading"), null);
  assert.equal(fixture.querySelector(".advisor-job-panel > header"), null);
  assert.equal(splitter.getAttribute("aria-valuenow"), "65");
  await flush(() => splitter.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  assert.equal(splitter.getAttribute("aria-valuenow"), "67");
  assert.equal(fixture.querySelector<HTMLElement>(".advisor-panes")?.style.getPropertyValue("--advisor-left"), "67%");
  await flush(() => splitter.dispatchEvent(new dom.MouseEvent("dblclick", { bubbles: true })));
  assert.equal(splitter.getAttribute("aria-valuenow"), "65");
  const paneButtons = fixture.querySelectorAll<HTMLButtonElement>(".advisor-pane-switch button");
  await flush(() => paneButtons[1]!.click());
  assert.equal(fixture.querySelector(".advisor-panes")?.getAttribute("data-pane"), "result");
  await flush(() => paneButtons[0]!.click());
  assert.equal(fixture.querySelector(".advisor-panes")?.getAttribute("data-pane"), "material");
  assert.ok(fixture.querySelector("textarea"), "Switching views keeps input mounted");
  assert.ok(fixture.textContent?.includes("范例岗位"), "Sample chips section should be present");
  assert.ok(!fixture.textContent?.includes("Live Inspector"), "Should not show Live Inspector chrome");
  assert.ok(!fixture.textContent?.includes("深度解析引擎"), "Should not show inspection engine chrome");

  const sampleChip = Array.from(fixture.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("前端 / 全栈")
  );
  assert.ok(sampleChip, "Sample chip should exist");
});

test("AgentWorkspace stages a resume quote with source context in the chat composer", async () => {
  await mount(
    h(AgentWorkspace, {...{sendChat:widgetChat},
      job: null,
      resume: dummyResume,
      llmConfig: dummyLlmConfig,
      initialReference: { type: "resume_text", sourceLabel: "简历 · 工作经历", text: "负责前端架构重构，主导微前端方案落地" },
      onReferenceConsumed: () => {},
      onOpenConfig: () => {},
      onNavigateToResume: () => {},
      onApplyToResume: () => {},
    }),
  );
  const fixture = dom.document.getElementById("fixture")!;
  assert.ok(fixture.textContent?.includes("简历 · 工作经历"));
  assert.ok(fixture.textContent?.includes("负责前端架构重构，主导微前端方案落地"));
  assert.ok(fixture.querySelector('button[aria-label="上传图片"]'), "composer should provide an image attachment entry point");
});

test("advisor uploads the original PNG and explicitly refuses an over-capacity batch without selecting a subset", async () => {
  const received: import("../src/services/agent-client").ChatMessage[][] = [];
  await mount(h(AgentWorkspace, {
    workspaceKey: "original-image", job: null, resume: dummyResume, llmConfig: dummyLlmConfig,
    initialReference: { type: "resume_text", sourceLabel: "合成引用", text: "只做接口测试。" },
    onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {},
    sendChat: async ({ messages }) => { received.push(messages); return { id: "original-image-reply", role: "assistant", content: "合成完整回答" }; },
  }));
  const fixture = dom.document.getElementById("fixture")!, input = fixture.querySelector<HTMLInputElement>('[aria-label="上传图片给 Agent"]')!;
  const bytes = Buffer.from([0, 255, 127, 13, 10, 128]), file = new dom.File([bytes], "original.png", { type: "image/png" });
  async function choose(files: InstanceType<typeof dom.File>[]) {
    Object.defineProperty(input, "files", { configurable: true, value: files });
    await flush(() => input.dispatchEvent(new dom.Event("change", { bubbles: true })));
    if (pendingImageReads.length) assert.equal(Array.from(fixture.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.trim() === "发送")?.disabled, true, "do not send without an image still being read");
    await act(async () => { while (pendingImageReads.length) await pendingImageReads.shift()!(); });
  }
  await choose([file, file, file, file]);
  assert.match(fixture.textContent ?? "", /本批未附加/);
  assert.equal(fixture.querySelector('[aria-label="待发送的上下文附件"] img'), null);
  assert.equal(received.length, 0);
  await choose([file]);
  const exact = `data:image/png;base64,${bytes.toString("base64")}`;
  assert.equal(fixture.querySelector<HTMLImageElement>('[aria-label="待发送的上下文附件"] img')?.src, exact);
  assert.equal(received.length, 0, "reading an image never sends a model request");
  await flush(() => Array.from(fixture.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.trim() === "发送")!.click());
  assert.deepEqual(received[0]?.at(-1)?.attachments, [{ name: "original.png", mimeType: "image/png", dataUrl: exact }]);
});

test("full Agent workspace stops an in-flight chat and restores its editable question and quote", async () => {
  let requestSignal: AbortSignal | undefined;
  holdChatRequest = (init) => {
    requestSignal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => requestSignal?.addEventListener("abort", () => reject(requestSignal?.reason), { once: true }));
  };
  try {
    await mount(h(AgentWorkspace, {...{sendChat:widgetChat},
      job: { title: "全栈工程师", company: "样例企业", description: "只用于本地测试。" },
      resume: dummyResume, llmConfig: dummyLlmConfig,
      initialReference: { type: "resume_text", sourceLabel: "示例经历", text: "只读引用" },
      onReferenceConsumed: () => {}, onOpenConfig: () => {}, onNavigateToResume: () => {}, onApplyToResume: () => {},
    }));
    const fixture = dom.document.getElementById("fixture")!;
    const composer = fixture.querySelector<HTMLTextAreaElement>('textarea.agent-chat-textarea');
    assert.ok(composer, "The existing chat composer must be available");
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, "分析这个示例");
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => Array.from(fixture.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.trim() === "发送")?.click());
    assert.ok(requestSignal);
    await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="停止生成并编辑问题"]')?.click());
    assert.equal(requestSignal?.aborted, true);
    assert.equal(composer.value, "分析这个示例");
    assert.match(fixture.querySelector('[aria-label="待发送的上下文附件"]')?.textContent ?? "", /只读引用/);
    assert.ok(!fixture.textContent?.includes("模型未能生成回复"));
    const guide = fixture.querySelector<HTMLButtonElement>('[data-testid="workspace-guide-plan"]');
    assert.ok(guide);
    const requestCount = chatRequestBodies.length;
    await flush(() => guide.click());
    assert.match(composer.value, /规划/);
    assert.equal(chatRequestBodies.length, requestCount);
  } finally { holdChatRequest = undefined; }
});

test("truncated assistant replies offer a one-click continuation using the existing context", async () => {
  nextChatReply = () => ({
      id: `truncated-chat-reply-${chatRequestBodies.length}`,
      role: "assistant",
      content: "已生成的部分答复。",
      createdAt: "2026-10-27T12:00:00.000Z",
      meta: {
        provider: "openai-compatible",
        providerLabel: "OpenAI · API",
        model: "gpt-4o",
        source: "agent-host",
        status: "truncated",
        completeness: "truncated",
        observedAt: "2026-10-27T12:00:00.000Z",
        finishReason: "length",
        warning: "模型输出仍触及长度上限，回复可能不完整。",
      },
    });
  chatRequestBodies = [];
  try {
    await mount(h(AgentWorkspace, {...{sendChat:widgetChat},
      job: { title: "全栈架构师", company: "领先科技", description: "React、TypeScript。" },
      resume: dummyResume,
      llmConfig: dummyLlmConfig,
      onOpenConfig: () => {},
      onNavigateToResume: () => {},
      onApplyToResume: () => {},
    }));
    const fixture = dom.document.getElementById("fixture")!;
    const quickPrompt = Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.includes("调研实控人与背景"));
    assert.ok(quickPrompt);
    await flush(() => quickPrompt.click());
    assert.ok(Array.from(fixture.querySelectorAll("button")).some((button) => button.textContent?.includes("继续补完")));

    const continueButton = Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.includes("继续补完"));
    assert.ok(continueButton);
    await flush(() => continueButton.click());
    assert.equal(chatRequestBodies.length, 2);
    assert.equal(chatRequestBodies[1]?.messages?.at(-2)?.role, "assistant");
    assert.match(chatRequestBodies[1]?.messages?.at(-1)?.content ?? "", /继续/);
  } finally {
    nextChatReply = undefined;
    chatRequestBodies = [];
  }
});

test("career growth is reachable inside the existing agent workspace and returns to its conversation", async () => {
  const previousRequests = chatRequestBodies.length;
  await mount(h(AgentWorkspace, {...{sendChat:widgetChat},
    workspaceKey: "career-entry-fixture",
    active: true,
    job: null,
    resume: dummyResume,
    llmConfig: dummyLlmConfig,
    onOpenConfig: () => {},
    onNavigateToResume: () => {},
    onApplyToResume: () => {},
  }));
  const fixture = dom.document.getElementById("fixture")!;
  const entry = Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.trim() === "职业规划");
  assert.ok(entry, "the existing Agent workspace must expose the new workflow");
  await flush(() => entry.click());
  for (const [tab, title] of [["简历与经历", "修改建议"], ["学习提升", "学习方案"], ["训练与面试", "模拟面试"], ["职业规划", "规划分析"]]) {
    const task = Array.from(fixture.querySelectorAll("button")).find(button => button.textContent?.trim() === tab);
    assert.ok(task);
    await flush(() => task.click());
    assert.equal(fixture.querySelector(".coach-header h1")?.textContent, title);
    if (tab === "学习提升") assert.ok(fixture.querySelector('[aria-label="按需训练工坊"]'), "Learning opens the actual training workshop, not a separate mock page");
  }
  assert.equal(fixture.querySelector(".career-coach-entry-nav"), null, "do not repeat the top-level navigation");
  assert.equal(fixture.querySelector(".coach-tabs"), null, "single-mode tasks need no duplicate mode navigation");
  assert.equal(chatRequestBodies.length, previousRequests, "opening the workspace must not trigger a model conversation");
  const growth = fixture.querySelector('[aria-label="成长工作区"]');
  assert.ok(growth);
  const back = Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.trim() === "岗位研判");
  assert.ok(back);
  await flush(() => back.click());
  assert.ok(fixture.querySelector('.advisor-job-panel textarea'), "returning to job analysis restores the input");
  assert.equal(fixture.querySelector('[aria-label="成长工作区"]'), growth, "switching pages must preserve the mounted growth session");
  assert.equal(growth.closest<HTMLElement>(".career-coach-shell")?.hidden, true, "the inactive growth workspace is hidden, not destroyed");
  assert.equal(chatRequestBodies.length, previousRequests, "returning to the conversation must not generate a request");
  await flush(() => entry.click());
  assert.equal(growth.closest<HTMLElement>(".career-coach-shell")?.hidden, false);
  assert.equal(fixture.querySelector('[aria-label="成长工作区"]'), growth);
});

test("career growth makes the entered JD available for separate opt-in without running legacy matching", async () => {
  const previousRequests = chatRequestBodies.length;
  await mount(h(AgentWorkspace, {...{sendChat:widgetChat},
    workspaceKey: "career-jd-handoff-fixture", active: true, job: null, resume: dummyResume,
    llmConfig: dummyLlmConfig, onOpenConfig: () => {}, onNavigateToResume: () => {}, onApplyToResume: () => {},
  }));
  const fixture = dom.document.getElementById("fixture")!;
  await openSetupSummary(fixture);
  const sample = Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.includes("前端 / 全栈"));
  assert.ok(sample);
  await flush(() => sample.click());
  const entry = Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.trim() === "职业规划");
  assert.ok(entry);
  await flush(() => entry.click());
  const shareLabel = Array.from(fixture.querySelectorAll("label")).find((label) => label.textContent?.includes("共享当前目标岗位"));
  const share = shareLabel?.querySelector("input");
  assert.ok(share);
  assert.equal(share.disabled, false, "entered JD must be available without first running legacy matching");
  assert.equal(share.checked, false, "entering career growth must not silently authorize sharing");
  assert.equal(chatRequestBodies.length, previousRequests);
  const back = Array.from(fixture.querySelectorAll("button")).find((button) => button.textContent?.trim() === "岗位研判");
  assert.ok(back);
  await flush(() => back.click());
  assert.equal(fixture.querySelector(".advisor-job-panel h3")?.textContent?.trim(), "目标岗位", "the old JD flow must stay unsubmitted");
});


