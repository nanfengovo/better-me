import { widgetChat } from "./fixtures/widget-chat";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { LlmConfig, ProjectedResume } from "@better-me/core";
import { AgentActionCardSchema } from "@better-me/agent-contracts";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://agent-p0-fixture.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

let replyQueue: Array<() => unknown> = [];
let sentRequests: Array<{
  messages?: Array<{ role: string; content: string; references?: unknown[]; interviewBriefing?: unknown; attachments?: unknown[] }>;
  context?: { currentJob?: unknown; resumeEditContext?: unknown };
}> = [];

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url === "/api/jd/sync-extension") return Response.json({ latest: null });
  if (url.endsWith("/ui-chat-fixture")) {
    if (typeof init?.body === "string") {
      sentRequests.push(JSON.parse(init.body) as (typeof sentRequests)[number]);
    }
    const next = replyQueue.shift();
    if (next) {
      const payload = await next();
      if (payload instanceof Response) return payload;
      return Response.json({ reply: payload }, { status: 200 });
    }
    return Response.json({ reply: { id: "default-reply", role: "assistant", content: "收到。" } }, { status: 200 });
  }
  return Response.json({ status: "ok" }, { status: 200 });
}) as unknown as typeof fetch;

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { AgentMarkdownRenderer } = await import("../src/components/AgentMarkdownRenderer.tsx");
const { ClarificationBundleCard } = await import("../src/components/agent-workspace/ClarificationBundleCard.tsx");
const { AgentCompanion } = await import("../src/components/AgentCompanion.tsx");
const { recoverLegacyClarificationCard, sanitizeDuplicateCardJsonContent } = await import("../src/lib/legacy-agent-card.ts");
const { AgentWorkspace } = await import("../src/components/AgentWorkspace.tsx");
const { AdvisorRecoverySchema, initialAdvisorRecovery } = await import("../src/lib/advisor-recovery.ts");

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
    root!.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, children)),
  );
}

const dummyResume: ProjectedResume = {
  locale: "zh",
  templateId: "zh-classic",
  profile: {
    displayName: "林明",
    headline: ".NET 8 & React 全栈工程师",
    education: "大专",
    location: "上海",
    links: [],
    targetRoles: ["全栈工程师"],
    traits: ["工程化"],
  },
  educationSummary: "电子信息工程大专",
  experiences: [
    {
      id: "exp-1",
      title: "软件工程师",
      org: "示例机器人公司",
      start: "2025.09",
      end: "2026.11",
      type: "work",
      claims: [{ id: "claim-1", kind: "responsibility", text: "负责 .NET 8 后端与 React 工作台开发", tags: [] }],
      techStack: [".NET 8", "React", "TypeScript"],
    },
  ],
  skills: [".NET 8", "React", "Vue3", "Docker"],
};

const dummyLlmConfig: LlmConfig = {
  provider: "openai-compatible",
  apiKey: "sk-dummy-test-key",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  temperature: 0.3,
};

test.after(async () => {
  if (root) await flush(() => root!.unmount());
});

test.afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  dom.localStorage.clear();
  replyQueue = [];
  sentRequests = [];
});

test("AgentMarkdownRenderer renders GFM tables with alignment, inline code pipes, escaped pipes, and safe links", async () => {
  const markdown = [
    "先看对比表：",
    "| 路径类别 | 薪资 | 核心写法 | 参考 |",
    "| :--- | :---: | ---: | :--- |",
    "| **中小欧美外企** | `18-24K` | 保留 `React \\| Vue3` 与 `.NET 8` | [官网](https://example.com) |",
    "| 驻场 \\| OD | 18-22K | 【防守】先保底 | [危险](javascript:alert(1)) |",
    "",
    "单行包含 | 符号但无分隔行不应误判为表格。",
  ].join("\n");

  await mount(h(AgentMarkdownRenderer, { content: markdown, isDark: false }));
  const fixture = dom.document.getElementById("fixture")!;
  const tables = fixture.querySelectorAll("table");
  assert.equal(tables.length, 1, "should render exactly one GFM table");

  const headers = Array.from(tables[0]!.querySelectorAll("thead th")).map((th) => th.textContent?.trim());
  assert.deepEqual(headers, ["路径类别", "薪资", "核心写法", "参考"]);
  assert.ok(tables[0]!.querySelectorAll("thead th")[1]!.className.includes("text-center"));
  assert.ok(tables[0]!.querySelectorAll("thead th")[2]!.className.includes("text-right"));

  const rows = Array.from(tables[0]!.querySelectorAll("tbody tr")).map((tr) =>
    Array.from(tr.querySelectorAll("td")).map((td) => td.textContent?.trim()),
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0]![0], "中小欧美外企");
  assert.equal(rows[0]![1], "18-24K");
  assert.ok(rows[0]![2]!.includes("React | Vue3"), "pipe inside inline code must stay intact");
  assert.equal(rows[1]![0], "驻场 | OD", "escaped pipe must render as literal pipe");

  const links = Array.from(tables[0]!.querySelectorAll("a"));
  assert.equal(links.length, 1, "unsafe javascript: link in table cell must not render as anchor");
  assert.equal(links[0]!.getAttribute("href"), "https://example.com");
  assert.ok(fixture.textContent?.includes("单行包含 | 符号但无分隔行不应误判为表格。"));
});

test("Global Advisor Mode supports no-JD strategy chat, clarification bundle submission, next-step chips, and JD switch", async () => {
  const openedSearches: Array<string | undefined> = [];
  replyQueue.push(
    () => ({
      id: "assistant-clarify-1",
      role: "assistant",
      content: "先给初步判断：你的全栈栈较现代。\n\n| 维度 | 现状 |\n| --- | --- |\n| 技术栈 | `.NET 8 + React` |",
      actions: [
        {
          type: "clarification_bundle",
          title: "先确认 3 个关键约束",
          summary: "回答后我再给出完整分路径方案。",
          submitLabel: "提交并生成方案",
          questions: [
            {
              id: "q_work",
              prompt: "请为未来 3 个月的求职确定一个主攻方向，再说明对出差与办公方式的底线。",
              whyItMatters: "决定是否过滤现场实施岗位",
              selection: "multiple",
              options: [
                { id: "no_travel", label: "不出差" },
                { id: "no_oncall", label: "不 on-call" },
              ],
              allowFreeText: true,
              canSkip: true,
            },
            {
              id: "q_salary",
              prompt: "最低可接受月薪？",
              selection: "single",
              options: [
                { id: "18k", label: "18K+" },
                { id: "22k", label: "22K+" },
              ],
              allowFreeText: true,
              canSkip: true,
            },
            {
              id: "q_degree",
              prompt: "是否有学历提升计划？",
              selection: "single",
              options: [{ id: "yes", label: "已有计划" }],
              allowFreeText: false,
              canSkip: true,
            },
          ],
        },
        {
          type: "next_steps",
          title: "或者直接开始",
          items: [
            {
              id: "step_scripts",
              label: "先写英文自我介绍逐字稿",
              description: "2 分钟个人背景 + 核心技术栈",
              prompt: "请先帮我写一份 2 分钟英文自我介绍逐字稿。",
            },
          ],
        },
      ],
    }),
    () => ({
      id: "assistant-plan-2",
      role: "assistant",
      content: "收到你的约束，以下是针对上海无差旅外企的 3 条路径对比。",
    }),
    () => ({
      id: "assistant-script-3",
      role: "assistant",
      content: "这是你的 2 分钟英文自我介绍逐字稿。",
    }),
  );

  await mount(
    h(AgentWorkspace, {
      sendChat: widgetChat,
      workspaceKey: "global-advisor-p0-fixture",
      job: null,
      resume: dummyResume,
      llmConfig: dummyLlmConfig,
      onOpenConfig() {},
      onOpenJobSearch: message => openedSearches.push(message),
      onNavigateToResume() {},
      onApplyToResume() {},
    }),
  );

  const fixture = dom.document.getElementById("fixture")!;
  // Default remains setup mode (preserving existing behavior)
  assert.equal(fixture.querySelector(".advisor-job-panel h3")?.textContent?.trim(), "目标岗位");

  // Click into Global Advisor Mode without entering any JD
  const enterGlobalBtn = fixture.querySelector<HTMLButtonElement>('[data-testid="enter-global-advisor-btn"]');
  assert.ok(enterGlobalBtn, "Global advisor mode button should be available in setup mode");
  await flush(() => enterGlobalBtn.click());

  assert.ok(fixture.querySelector('[data-global-advisor="true"]'), "Global advisor banner should be active");
  assert.equal(fixture.querySelector('[role="separator"]'), null, "Global advisor mode stays single-pane without empty JD match panel");
  assert.ok(fixture.querySelector(".agent-chat-textarea"), "Chat composer should be immediately available without a JD");

  // Send an open-ended strategy message
  const composer = fixture.querySelector<HTMLTextAreaElement>(".agent-chat-textarea")!;
  await flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, "我想进不出差不oncall的外企怎么办");
    composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  const sendBtn = Array.from(fixture.querySelectorAll("button")).find((b) => b.textContent?.trim() === "发送");
  assert.ok(sendBtn);
  await flush(() => sendBtn.click());

  // Verify no fake JD was sent
  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0]!.context?.currentJob, undefined, "Global advisor mode must not invent a JD");

  // Verify table + clarification card + next-steps card all rendered
  assert.equal(fixture.querySelectorAll("table").length, 1, "Markdown table inside chat reply should render");
  const clarifyCard = fixture.querySelector('[data-testid="clarification-bundle-card"]');
  assert.ok(clarifyCard, "Clarification bundle card should render");

  // Submit button starts disabled (no pre-selected answers)
  const submitClarifyBtn = Array.from(clarifyCard.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("提交并生成方案"),
  ) as HTMLButtonElement | undefined;
  assert.ok(submitClarifyBtn);
  assert.equal(submitClarifyBtn.disabled, true, "Clarification submit must stay disabled before user answers");

  // Answer Q1 (multi-select + note), Q2 (single-select), Q3 (skip)
  const findCardBtn = (text: string) =>
    Array.from(clarifyCard.querySelectorAll("button")).find((b) => b.textContent?.trim() === text);
  await flush(() => {
    findCardBtn("不出差")!.click();
    findCardBtn("不 on-call")!.click();
    findCardBtn("18K+")!.click();
  });
  const q1Note = clarifyCard.querySelector<HTMLInputElement>('input[aria-label="第 1 题补充说明"]')!;
  await flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(q1Note, "最好能居家办公");
    q1Note.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  const skipButtons = Array.from(clarifyCard.querySelectorAll("button")).filter((b) => b.textContent?.trim() === "跳过");
  await flush(() => skipButtons[2]!.click());

  assert.equal(submitClarifyBtn.disabled, false);
  await flush(() => submitClarifyBtn.click());

  assert.deepEqual(openedSearches, []);
  assert.equal(sentRequests.length, 2, "Submitting clarification card must trigger the next turn automatically");
  const submittedContent = sentRequests[1]!.messages!.at(-1)!.content;
  assert.ok(submittedContent.includes("不出差、不 on-call"));
  assert.ok(submittedContent.includes("最好能居家办公"));
  assert.ok(submittedContent.includes("18K+"));
  assert.ok(submittedContent.includes("暂时跳过"));
  assert.ok(clarifyCard.textContent?.includes("已提交澄清"), "Submitted clarification card should display submitted status");

  // Click next-steps chip
  const nextStepsCard = fixture.querySelector('[data-testid="next-steps-card"]');
  assert.ok(nextStepsCard, "Next steps card should render");
  const chipBtn = Array.from(nextStepsCard.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("先写英文自我介绍逐字稿"),
  );
  assert.ok(chipBtn);
  await flush(() => chipBtn.click());
  assert.equal(sentRequests.length, 3);
  assert.equal(sentRequests[2]!.messages!.at(-1)!.content, "请先帮我写一份 2 分钟英文自我介绍逐字稿。");

  // Switch from Global Advisor Mode to bind a target JD, then cancel back to Global Advisor chat
  const bindJdBtn = fixture.querySelector<HTMLButtonElement>('[data-testid="bind-job-from-global-btn"]');
  assert.ok(bindJdBtn);
  await flush(() => bindJdBtn.click());
  assert.equal(fixture.querySelector(".advisor-job-panel h3")?.textContent?.trim(), "编辑目标岗位");
  const cancelBtn = Array.from(fixture.querySelectorAll("button")).find((b) => b.textContent?.trim() === "取消修改");
  assert.ok(cancelBtn);
  await flush(() => cancelBtn.click());
  assert.ok(fixture.querySelector('[data-global-advisor="true"]'), "Cancelling JD bind should return to active global advisor chat");
});

test("AgentActionCardSchema & AdvisorRecoverySchema validate clarification_bundle/next_steps and stay backward-compatible", () => {
  assert.equal(
    AgentActionCardSchema.safeParse({
      type: "clarification_bundle",
      title: "确认 2 个问题",
      questions: [{ id: "q1", prompt: "期望城市？", options: [{ id: "sh", label: "上海" }] }],
    }).success,
    true,
  );
  assert.equal(
    AgentActionCardSchema.safeParse({
      type: "clarification_bundle",
      title: "空问题应失败",
      questions: [],
    }).success,
    false,
  );
  assert.equal(
    AgentActionCardSchema.safeParse({
      type: "next_steps",
      items: [{ id: "s1", label: "写英文简历", prompt: "帮我重构 2 页英文简历" }],
    }).success,
    true,
  );
  assert.equal(
    AgentActionCardSchema.safeParse({
      type: "next_steps",
      items: [],
    }).success,
    false,
  );

  // Backward compatibility: old persisted snapshot without globalAdvisorMode parses cleanly
  const base = initialAdvisorRecovery(null);
  const { globalAdvisorMode: _omitted, ...legacySnapshot } = base;
  const parsedLegacy = AdvisorRecoverySchema.parse(legacySnapshot);
  assert.equal(parsedLegacy.globalAdvisorMode, false);

  // Round-trip snapshot containing clarification_bundle & next_steps actions
  const withNewCards = AdvisorRecoverySchema.parse({
    ...base,
    globalAdvisorMode: true,
    messages: [
      {
        id: "m1",
        role: "assistant",
        content: "先确认约束",
        actions: [
          {
            type: "clarification_bundle",
            title: "确认约束",
            questions: [
              {
                id: "q1",
                prompt: "期望薪资？",
                selection: "single",
                options: [{ id: "18k", label: "18K+" }],
                allowFreeText: true,
                canSkip: true,
              },
            ],
          },
          {
            type: "next_steps",
            items: [{ id: "n1", label: "继续", prompt: "继续推进" }],
          },
        ],
      },
    ],
  });
  assert.equal(withNewCards.globalAdvisorMode, true);
  assert.equal(withNewCards.messages[0]!.actions!.length, 2);
});

test("createResumeAgentContext projects PII-free career diagnostics, consent banner enables sharing, and strategy_briefing opens Task Canvas", async () => {
  const { createResumeAgentContext } = await import("../src/lib/resume-agent-context.ts");
  const { projectResume } = await import("@better-me/core");

  const factBase = {
    schemaVersion: 1 as const,
    updatedAt: "2026-11-27T09:00:00.000Z",
    profile: {
      displayName: { zh: "合成候选人", en: "Synthetic Candidate" },
      headline: {
        zh: "全栈开发",
        en: "4 years experience | Full-Stack Engineer | Salary: 22-30K | City: Hangzhou",
      },
      avatarUrl: "data:image/png;base64,AAAA",
      yearsOfExperience: 4,
      location: { zh: "杭州", en: "Hangzhou" },
      email: "synthetic@example.invalid",
      phone: "13800000001",
      links: [{ label: "GitHub", url: "https://github.com/example/demo" }],
      traits: ["Male | Age: 27 years old"],
      targetRoles: [{ zh: "全栈开发", en: "Full-Stack Software Engineer" }],
      constraints: ["外企优先", "不出差"],
      salaryRange: { minK: 22, maxK: 30, currency: "CNY" },
    },
    importSource: {
      fileName: "resume.pdf",
      importedAt: "2026-11-27T08:00:00.000Z",
      rawText: "=== PAGE 1 ===\n...\n=== PAGE 2 ===\n...\n=== PAGE 3 ===\nEducation only, blank below",
      unparsedLines: ["[Page 3 overflow]"],
    },
    experiences: [
      {
        id: "exp-now",
        type: "work" as const,
        org: { zh: "星云科技", en: "Nebula Systems" },
        title: { zh: "全栈工程师", en: "Full Stack Developer" },
        start: "2024-07",
        end: null,
        techStack: ["TypeScript", "Node.js", "React"],
        claims: [
          {
            id: "c1",
            kind: "action",
            text: { zh: "构建核心服务模块", en: "Built core service modules with TypeScript and React." },
            tags: ["fullstack"],
          },
        ],
      },
      {
        id: "exp-short",
        type: "work" as const,
        org: { zh: "启明智造", en: "Qiming Tech" },
        title: { zh: "后端工程师", en: "Backend Developer" },
        start: "2024-02",
        end: "2024-05",
        techStack: ["Go", "PostgreSQL"],
        claims: [
          {
            id: "c2",
            kind: "action",
            text: { zh: "现场运维", en: "Handled on-site maintenance and field support safeguards." },
            tags: ["onsite"],
          },
        ],
      },
      {
        id: "exp-edu",
        type: "education" as const,
        org: { zh: "示例理工学院", en: "Example Polytechnic College" },
        title: { zh: "大专", en: "Associate Degree | Software Engineering" },
        start: "2019-09",
        end: "2022-06",
        techStack: [],
        claims: [],
      },
    ],
  };

  const view = {
    id: "v-en",
    name: "EN",
    locale: "en" as const,
    templateId: "zh-classic",
    experienceSelection: "all" as const,
    includedExperienceIds: [],
    claimSelection: "all" as const,
    includedClaimIds: [],
    sectionOrder: ["summary", "experience", "education"] as ("summary" | "experience" | "education")[],
    profileVisibility: { photo: true, headline: true, education: true, location: true },
    layout: {},
    updatedAt: "2026-11-27T09:00:00.000Z",
  };

  const projected = projectResume(factBase, view);
  const ctx = createResumeAgentContext(factBase, view, projected, "2026-11-27");
  const serialized = JSON.stringify(ctx);

  // Strict PII redaction invariant
  assert.equal(serialized.includes("synthetic@example.invalid"), false, "email must never leak into ResumeEditContext");
  assert.equal(serialized.includes("13800000001"), false, "phone must never leak into ResumeEditContext");
  assert.equal(serialized.includes("Synthetic Candidate"), false, "displayName must never leak into ResumeEditContext");

  // Rich diagnostic signal projection
  assert.equal(ctx.experiences.find((e) => e.id === "exp-short")?.tenureMonths, 4);
  assert.equal(ctx.diagnostics?.hasPhotoVisible, true);
  assert.equal(ctx.diagnostics?.sparseTrailingPageWarning, true);
  assert.ok(ctx.diagnostics?.headerAntiPatterns.some((s) => s.includes("Salary: 22-30K")));
  assert.ok(ctx.diagnostics?.timelineSignals.some((s) => s.includes("4 个月")));
  assert.ok(ctx.diagnostics?.onsiteStigmaSignals.some((s) => s.includes("on-site maintenance")));
  assert.ok(ctx.diagnostics?.educationSignals.some((s) => s.includes("Associate Degree")));

  // Mount AgentWorkspace with resumeEditContext -> check consent banner + StrategyBriefingCanvas dual-pane auto-open
  replyQueue.push(() => ({
    id: "assistant-strategy-canvas-1",
    role: "assistant",
    content: "这是为你定制的 90 天方案。",
    actions: [
      {
        type: "strategy_briefing",
        title: "华东研发岗位 90 天求职方案",
        subtitle: "先校准定位，再分三层推进",
        executiveSummary: "围绕 TypeScript + React 全栈定位，分层次推进目标团队投递。",
        anchors: [
          { label: "现实底线", value: "22K+", detail: "移除简历高标价" },
          { label: "窗口期", value: "90 天", detail: "按月复盘转化率" },
        ],
        riskChecklist: ["核对过往经历起止月份与在职证明一致"],
        bilingualScripts: [
          {
            scenario: "上一段经历离职口径",
            en: "Due to business unit restructuring, we reached a mutual separation agreement.",
            zh: "因业务线调整，双方友好协商一致解除。",
          },
        ],
        pathMatrix: [
          {
            tier: "① 中小型产品研发团队",
            targetProfile: "20-200 人研发中心",
            salaryRange: "22-28K",
            workMode: "不出差 · 每周 1-2 天居家",
            tactic: "技术负责人直接评估作品与简历",
          },
        ],
        resumeRefactor: [
          {
            section: "页眉",
            issue: "含照片与 22-30K 标价",
            action: "删除照片与薪资，改标题为 Full-Stack Software Engineer",
          },
        ],
        phases: [
          {
            window: "第 1-2 周",
            title: "校准与重构",
            actions: "完成双语简历重构与目标岗位分层",
            gate: "第 6 周无终面则调整岗位池范围",
          },
        ],
      },
    ],
  }));

  await mount(
    h(AgentWorkspace, {
      sendChat: widgetChat,
      workspaceKey: "global-strategy-canvas-fixture",
      job: null,
      resume: projected,
      resumeEditContext: ctx,
      llmConfig: dummyLlmConfig,
      onOpenConfig() {},
      onNavigateToResume() {},
      onApplyToResume() {},
    }),
  );

  const fixture = dom.document.getElementById("fixture")!;
  await flush(() => fixture.querySelector<HTMLButtonElement>('[data-testid="enter-global-advisor-btn"]')!.click());

  // Consent callout should appear before sharing is enabled, and clicking it enables sharing
  const enableBannerBtn = fixture.querySelector<HTMLButtonElement>('[data-testid="enable-resume-diagnostics-banner-btn"]');
  assert.ok(enableBannerBtn, "1-click resume diagnostics consent button should appear in Global Advisor Mode");
  await flush(() => enableBannerBtn.click());
  assert.equal(fixture.querySelector('[data-testid="enable-resume-diagnostics-banner-btn"]'), null);

  // Send message and verify diagnostics were transmitted AND StrategyBriefingCanvas auto-opened in right split pane
  const composer = fixture.querySelector<HTMLTextAreaElement>(".agent-chat-textarea")!;
  await flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, "请直接给出完整方案");
    composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  const sendBtn = Array.from(fixture.querySelectorAll("button")).find((b) => b.textContent?.trim() === "发送")!;
  await flush(() => sendBtn.click());

  assert.ok(sentRequests[0]!.context?.resumeEditContext, "consented request must include enriched resumeEditContext");
  const canvas = fixture.querySelector('[data-testid="strategy-briefing-canvas"]');
  assert.ok(canvas, "StrategyBriefingCanvas must automatically open in the right split pane when strategy_briefing arrives");
  assert.ok(canvas.textContent?.includes("华东研发岗位 90 天求职方案"));
  assert.ok(canvas.textContent?.includes("22K+"));
  assert.ok(canvas.textContent?.includes("Due to business unit restructuring"));
});

test("the Agent companion keeps a clarification submission in its original conversation", async () => {
  const openedSearches: Array<string | undefined> = [];
  replyQueue.push(
    () => ({
      id: "companion-clarification",
      role: "assistant",
      content: "先确认你的主攻方向。",
      actions: [{
        type: "clarification_bundle",
        title: "确认职业方向",
        questions: [{
          id: "direction",
          prompt: "请为未来 3 个月的求职确定一个主攻方向和一个备选方向。",
          selection: "single",
          options: [{ id: "full-stack", label: "主攻全栈，备选 AI 应用开发" }],
          allowFreeText: true,
          canSkip: true,
        }],
      }],
    }),
    () => ({ id: "companion-strategy", role: "assistant", content: "已收到你的方向。" }),
  );
  dom.localStorage.setItem("betterme.chat.interactiveUiMode","interactive");
  await mount(h(AgentCompanion, {
    workspaceKey: "companion-clarification-fixture",
    sendChat: widgetChat,
    llmConfig: dummyLlmConfig,
    onOpenAiConfig() {},
    onOpenWorkspace() {},
    onOpenJobSearch: message => openedSearches.push(message),
  }));
  const fixture = dom.document.getElementById("fixture")!;
  await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
  async function send(text: string) {
    const composer = fixture.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, text);
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
  }
  await send("请帮我分析职业规划");
  await flush(() => fixture.querySelector<HTMLButtonElement>(".agent-companion-chat-skip-typing")?.click());
  const card = fixture.querySelector('[data-testid="clarification-bundle-card"]')!;
  assert.ok(card);
  await flush(() => card.querySelector<HTMLButtonElement>("button.clarify-option")!.click());
  await flush(() => card.querySelector<HTMLButtonElement>("button.clarify-submit")!.click());
  assert.deepEqual(openedSearches, []);
  assert.equal(sentRequests.length, 2);
  assert.deepEqual(sentRequests[1]!.messages?.map(message => message.role), ["user", "assistant", "user"]);
  assert.match(sentRequests[1]!.messages!.at(-1)!.content, /主攻全栈，备选 AI 应用开发/);
  const submitted=sentRequests[1]!.messages!.at(-1)!;
  assert.equal((submitted as {uiMode?:string}).uiMode,"interactive");
  assert.ok(Object.keys(submitted).every(key=>["id","role","content","uiMode","createdAt"].includes(key)));
  dom.localStorage.removeItem("betterme.chat.interactiveUiMode");
  await send("帮我找上海的全栈工程师岗位");
  assert.deepEqual(openedSearches, ["帮我找上海的全栈工程师岗位"]);
  assert.equal(sentRequests.length, 2);
});

test("restored interview scripts preserve original turns and offer retry only for the latest missing delivery", async () => {
  const workspaceKey = "recovered-interview-scripts";
  const request = "Write 4 ready-to-practice bilingual interview scripts based on this strategy.";
  const meta = { source: "agent-host", status: "ready", model: "fixture", provider: "ollama", providerLabel: "Ollama",
    observedAt: "2026-12-11T04:59:00.000Z" };
  const source = { messageId: "source-plan", actionIndex: 0 };
  const valid = ["两分钟自我介绍", "核心架构项目", "求职动机", "反问清单"]
    .map((section, i) => "## " + (i + 1) + ". " + section + "\n\n**中文** 这是已完成的第" + (i + 1) + "段模拟回答。\n\n**English** This is my practice answer number " + (i + 1) + ".")
    .join("\n\n");
  const messages = [
    { id: "missing-source", role: "assistant", meta, content: "答辩策略", actions: [
      { type: "interview_defense", gapItem: "空话术", strategy: "略", sampleAnswer: "TBD" },
    ] },
    { id: "other", role: "user", content: "谈谈面试" },
    { id: "real-card", role: "assistant", meta, content: "供你练习。", actions: [
      { type: "interview_defense", gapItem: "边界", strategy: "说明范围", sampleAnswer: "我负责测试环境的接口核对。" },
    ] },
    { id: "valid-request", role: "user", content: request },
    { id: "valid-scripts", role: "assistant", meta, content: valid },
    { id: "plan-request", role: "user", content: "整理一版求职方案。" },
    { id: source.messageId, role: "assistant", meta, content: "平台方向。", actions: [
      { type: "strategy_briefing", title: "求职方案", executiveSummary: "明确方向", anchors: [{ label: "方向", value: "平台", detail: "后端" }] },
    ] },
    { id: "custom-request", role: "user", content: "请仅用英文写一句报名理由。", interviewBriefing: source },
    { id: "custom-ready", role: "assistant", meta, content: "I want to learn how your team develops a platform." },
    { id: "incomplete-request", role: "user", content: "写三段中文回答。", interviewBriefing: source },
    { id: "incomplete", role: "assistant", meta, content: "" },
  ];
  dom.localStorage.setItem("betterme.recovery.v1:companion:" + workspaceKey, JSON.stringify({
    version: 1, value: { messages, draft: "待发送的另一条消息", references: [], attachments: [], prompt: "", pending: false },
  }));
  await mount(h(AgentCompanion, { workspaceKey, sendChat: widgetChat, llmConfig: dummyLlmConfig, onOpenAiConfig() {}, onOpenWorkspace() {} }));
  const fixture = dom.document.getElementById("fixture")!;
  await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
  const replies = fixture.querySelectorAll("article.is-assistant");
  assert.match(replies[0]!.textContent!, /缺少示范回答/);
  assert.doesNotMatch(replies[0]!.textContent!, /TBD|复制答辩话术|回复完成/);
  assert.match(replies[1]!.textContent!, /回复完成.*我负责测试环境的接口核对。.*复制答辩话术/s);
  assert.match(replies[2]!.textContent!, /回复完成.*反问清单/s);
  assert.match(replies[4]!.textContent!, /回复完成.*I want to learn/s);
  assert.match(replies[5]!.textContent!, /回复不完整.*缺少正文/s);
  const retry = Array.from(fixture.querySelectorAll("button")).filter(b => b.textContent?.trim() === "重新生成");
  assert.equal(retry.length, 1);
  assert.equal(sentRequests.length, 0);
  await flush(() => retry[0]!.click());
  assert.equal(sentRequests.length, 1);
  assert.deepEqual(sentRequests[0]!.messages!.slice(0, -1), messages);
  assert.deepEqual(sentRequests[0]!.messages!.at(-1)?.interviewBriefing, source);
  assert.equal(sentRequests[0]!.messages!.at(-1)?.content, "写三段中文回答。");
  assert.equal(fixture.querySelector<HTMLTextAreaElement>('[aria-label="发送给 Agent"]')!.value, "待发送的另一条消息");
});

for (const pane of ["companion", "advisor"] as const) {
  test(`${pane} flags placeholder interview scripts and repeats the exact request only on user action`, async () => {
    const prompt = "请按这套方案，直接写出我的 4 段核心面试中英双语逐字稿（含 2 分钟自我介绍、核心架构项目、求职动机与反问清单）。";
    const placeholder = {
      id: "placeholder-script", role: "assistant", content: "好的，我将为您准备核心面试中英双语逐字稿。",
      meta: { source: "agent-host", status: "ready", model: "fixture", provider: "ollama", providerLabel: "Ollama",
        taskId: "ct_" + "b".repeat(32), observedAt: "2026-12-11T04:59:00.000Z" },
      actions: [{ type: "interview_defense", gapItem: "prepare_interview_scripts", strategy: "Focus on .NET.", sampleAnswer: "（待生成）" }],
    };
    replyQueue.push(() => placeholder);
    const common = { workspaceKey: "placeholder-script-" + pane, sendChat: widgetChat, llmConfig: dummyLlmConfig };
    await mount(pane === "companion"
      ? h(AgentCompanion, { ...common, onOpenAiConfig() {}, onOpenWorkspace() {} })
      : h(AgentWorkspace, { ...common, job: null, resume: dummyResume, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} }));
    const fixture = dom.document.getElementById("fixture")!;
    const open = pane === "companion" ? '[aria-label="打开 Agent 伴侣"]' : '[data-testid="enter-global-advisor-btn"]';
    await flush(() => fixture.querySelector<HTMLButtonElement>(open)!.click());
    const composer = fixture.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"], .agent-chat-textarea')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, prompt);
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => Array.from(fixture.querySelectorAll("button"))
      .find(b => b.getAttribute("aria-label") === "发送消息" || b.textContent?.trim() === "发送")!.click());
    await flush(() => fixture.querySelector<HTMLButtonElement>(".agent-companion-chat-skip-typing")?.click());
    assert.equal(sentRequests.length, 1);
    assert.doesNotMatch(fixture.textContent!, /回复完成|复制答辩话术|待生成|prepare_interview_scripts/);
    assert.match(fixture.textContent!, /缺少示范回答/);
    const retry = Array.from(fixture.querySelectorAll("button")).find(b => b.textContent?.trim() === "重新生成");
    assert.ok(retry);
    await flush(() => retry.click());
    assert.equal(sentRequests.length, 2);
    assert.equal(sentRequests[1]?.messages?.at(-1)?.content, prompt);
    assert.equal(sentRequests[1]?.messages?.at(-2)?.content, placeholder.content);
  });

  test(`${pane} starts a phone search from a direct message and controls its exact session`, async t => {
    const sessionId = "phone-collect-" + crypto.randomUUID();
    const calls: { path: string; body: Record<string, unknown> }[] = [];
    const originalFetch = globalThis.fetch;
    let status = "running";
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const path = String(input).split("/phone-use/collect/")[1];
      if (!path) return originalFetch(input, init);
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ path, body });
      if (path === "pause") status = "paused_for_human";
      if (path === "resume") status = "running";
      if (path === "stop") status = "stopped";
      return Response.json({ session: { sessionId, platform: "boss", status, keyword: "C# .NET", maxJobs: 30, jobs: [] } });
    });
    const websites: string[] = [];
    const common = {
      workspaceKey: "phone-search-" + pane, sendChat: widgetChat, llmConfig: dummyLlmConfig,
      onOpenJobSearch: (text?: string) => websites.push(text ?? ""),
    };
    await mount(pane === "companion"
      ? h(AgentCompanion, { ...common, onOpenAiConfig() {}, onOpenWorkspace() {} })
      : h(AgentWorkspace, { ...common, job: null, resume: dummyResume, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} }));
    const fixture = dom.document.getElementById("fixture")!;
    const open = pane === "companion" ? '[aria-label="打开 Agent 伴侣"]' : '[data-testid="enter-global-advisor-btn"]';
    await flush(() => fixture.querySelector<HTMLButtonElement>(open)!.click());
    const composer = fixture.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"], .agent-chat-textarea')!;
    async function send(text: string, expected: RegExp) {
      await flush(() => {
        Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, text);
        composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
      });
      await flush(() => Array.from(fixture.querySelectorAll("button"))
        .find(b => b.getAttribute("aria-label") === "发送消息" || b.textContent?.trim() === "发送")!.click());
      for (let i = 0; i < 40 && !expected.test(fixture.textContent!); i++) await flush();
      assert.match(fixture.textContent!, expected);
    }
    await send("帮我在 BOSS 直聘上找上海的 C#、.NET 岗位，月薪 25K 以上，找到 30 个合适的通知我。", /查看本轮查岗/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.path, "start");
    const { requestId, ...payload } = calls[0]!.body;
    assert.match(String(requestId), /^phone-chat-/u);
    assert.deepEqual(payload, {
      platform: "boss", keyword: "C# .NET", deviceType: "ios-continuity", autoNavigate: true, city: "上海",
      maxJobs: 30, openDetail: false, minMonthlyCny: 25000, autoRun: true,
    });
    await send("暂停手机查岗", /查岗已暂停/);
    await send("继续刚才没完成的查岗", /正在后台查看 BOSS 直聘/);
    await send("停止本轮查岗", /已停止查岗/);
    assert.deepEqual(calls.slice(1), ["pause", "resume", "stop"].flatMap(path => [
      { path: "status?sessionId=" + sessionId, body: {} }, { path, body: { sessionId } },
    ]));
    assert.deepEqual(websites, []);
    assert.deepEqual(sentRequests, []);
  });

  test(`${pane} quotes selected Markdown as context and keeps replies in this conversation`, async () => {
    const openedSearches: string[] = [];
    const common = {
      workspaceKey: "selection-" + pane, sendChat: widgetChat, llmConfig: dummyLlmConfig,
      onOpenJobSearch: (text?: string) => openedSearches.push(text ?? ""),
    };
    const question = "合同到期日、是否已开始寻找新机会";
    replyQueue.push(() => ({ id: "source-question", role: "assistant", content: "1. **当前状态**（" + question + "）？" }));
    for (let turn = 2; turn <= 5; turn++) {
      replyQueue.push(() => ({ id: "answer-" + turn, role: "assistant", content: "已收到。" }));
    }
    await mount(pane === "companion"
      ? h(AgentCompanion, { ...common, onOpenAiConfig() {}, onOpenWorkspace() {} })
      : h(AgentWorkspace, { ...common, job: null, resume: dummyResume, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} }));
    const fixture = dom.document.getElementById("fixture")!;
    const open = pane === "companion" ? '[aria-label="打开 Agent 伴侣"]' : '[data-testid="enter-global-advisor-btn"]';
    await flush(() => fixture.querySelector<HTMLButtonElement>(open)!.click());
    const composer = fixture.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"], .agent-chat-textarea')!;
    const type = (text: string) => flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, text);
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    const send = () => flush(() => Array.from(fixture.querySelectorAll("button"))
      .find(b => b.getAttribute("aria-label") === "发送消息" || b.textContent?.trim() === "发送")!.click());
    await type("帮我排一下入职时间。");
    await send();
    await flush(() => fixture.querySelector<HTMLButtonElement>(".agent-companion-chat-skip-typing")?.click());
    const answer = "12 月 31 日，是。";
    await type(answer);
    const quote = async (comment = "", start = 0, end = question.length) => {
      const node = fixture.querySelector(".agent-markdown-content strong")!.nextSibling! as unknown as InstanceType<typeof dom.Node>;
      const range = dom.document.createRange();
      range.setStart(node, 1 + start);
      range.setEnd(node, 1 + end);
      await flush(() => {
        dom.getSelection()!.removeAllRanges();
        dom.getSelection()!.addRange(range);
        dom.document.dispatchEvent(new dom.Event("selectionchange"));
      });
      const button = dom.document.querySelector<HTMLButtonElement>('button[aria-label="引用回复"]');
      assert.ok(button, "selecting the question should expose the quote action");
      if (comment) {
        const input = dom.document.querySelector<HTMLTextAreaElement>('[aria-label="注释内容"]')!;
        await flush(() => {
          input.focus();
          Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(input, comment);
          input.dispatchEvent(new dom.Event("input", { bubbles: true }));
        });
      }
      await flush(() => button.click());
    };
    await quote();
    await quote();
    assert.equal(fixture.querySelectorAll('[aria-label="移除引用"]').length, 1);
    assert.equal(composer.value, answer);
    assert.equal(sentRequests.length, 1);
    await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="移除引用"]')!.click());
    assert.equal(fixture.querySelector('[aria-label="移除引用"]'), null);
    await quote();
    await send();
    const sent = sentRequests[1]?.messages?.at(-1);
    assert.equal(sent?.content, answer);
    const textOffset = fixture.querySelector(".agent-markdown-content")!.textContent!.indexOf(question);
    assert.deepEqual(sent?.references, [{ type: "assistant_text", messageId: "source-question", sourceLabel: "Agent 回复", text: question, textOffset }]);
    assert.equal(fixture.querySelector('[aria-label="移除引用"]'), null);
    await type(question + " 12月31。是");
    await send();
    assert.equal(sentRequests.length, 3);
    await quote();
    await type("帮我找上海后端岗位");
    await send();
    assert.deepEqual(openedSearches, []);
    assert.equal(sentRequests.length, 4);
    await quote("月底", 0, 5);
    await quote("是", 6);
    await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="2 条注释"]')!.click());
    assert.match(fixture.querySelector('[aria-label="待发送注释"]')!.textContent!, /合同到期日月底.*是否已开始寻找新机会是/);
    await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="编辑注释 1"]')!.click());
    const edit = fixture.querySelector<HTMLTextAreaElement>('[aria-label="注释 1 的回复"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(edit, "12 月 31 日");
      edit.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="完成编辑注释 1"]')!.click());
    await send();
    assert.equal(sentRequests.length, 5);
    const annotated = sentRequests[4]!.messages!.at(-1)!;
    assert.equal(annotated.content, "");
    assert.deepEqual(annotated.references, [
      { type: "assistant_text", messageId: "source-question", sourceLabel: "Agent 回复", text: "合同到期日", textOffset, comment: "12 月 31 日" },
      { type: "assistant_text", messageId: "source-question", sourceLabel: "Agent 回复", text: "是否已开始寻找新机会", textOffset: textOffset + 6, comment: "是" },
    ]);
    assert.equal(fixture.querySelector('[aria-label="2 条注释"]'), null);
    assert.match(Array.from(fixture.querySelectorAll('[aria-label="已发送注释"]')).at(-1)!.textContent!, /合同到期日12 月 31 日.*是否已开始寻找新机会是/);
    await type("帮我找上海后端岗位");
    await send();
    assert.deepEqual(openedSearches, ["帮我找上海后端岗位"]);
  });
}

test("companion keeps model-authored prose intact and presents only explicitly requested choices", async () => {
  const content = [
    "请您补充以下信息：",
    "1. **主攻方向的细分领域**：您更倾向于哪个技术栈（例如：微服务框架、Azure/AWS、数据库技术等）？",
    "2. **备选方向（全栈或 AI 应用）**：您对全栈开发或 AI 应用中，哪个具体方向更感兴趣？",
    "3. **薪资底线和目标范围**：请提供最低期望年薪或月薪，以及目标范围是多少？",
    "4. **当前在职状态**：请问您预计的离职时间范围是多久？",
    "收到这些信息后，我会给出行动计划。",
  ].join("\n\n");
  const reply = {
    id: "saved-follow-up", role: "assistant", content,
    meta: { source: "agent-host", status: "ready", model: "fixture", provider: "ollama", providerLabel: "Ollama",
      taskId: "ct_" + "a".repeat(32), observedAt: "2026-12-11T00:56:00.000Z" },
  };
  const openedSearches: string[] = [];
  const questionsFromAgent = ["技术路线", "产品重心", "预算约束", "交付窗口"].map((prompt, index) => ({
    id: "q" + index, prompt, selection: "single", allowFreeText: true, canSkip: true,
    options: [{ id: "a", label: "方案甲" }, { id: "b", label: "方案乙" }],
    ...(index === 0 ? { recommendedOptionId: "b", whyItMatters: "可复用现有组件" } : {}),
  }));
  replyQueue.push(() => reply, () => ({
    ...reply, id: "model-choices", content: "这些约束会影响计划。",
    actions: [{ type: "clarification_bundle", title: "项目取舍", questions: questionsFromAgent }],
  }), () => ({ id: "plan", role: "assistant", content: "已整理行动计划。" }));
  await mount(h(AgentCompanion, {
    workspaceKey: "companion-question-list", sendChat: widgetChat, llmConfig: dummyLlmConfig,
    onOpenAiConfig() {}, onOpenWorkspace() {}, onOpenJobSearch: value => openedSearches.push(value ?? ""),
  }));
  const fixture = dom.document.getElementById("fixture")!;
  await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
  const composer = fixture.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
  await flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, "以下是我的澄清回答：\n1. 主攻后端，备选全栈或 AI。");
    composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
  await flush(() => fixture.querySelector<HTMLButtonElement>(".agent-companion-chat-skip-typing")?.click());
  assert.match(fixture.textContent!, /请您补充以下信息/);
  assert.equal(fixture.querySelectorAll("fieldset.clarify-question").length, 0);
  await flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, "换个话题，讨论项目取舍。");
    composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
  await flush(() => fixture.querySelector<HTMLButtonElement>(".agent-companion-chat-skip-typing")?.click());
  const questions = fixture.querySelectorAll("fieldset.clarify-question");
  assert.equal(questions.length, 4);
  assert.equal(fixture.querySelectorAll(".clarify-option[aria-pressed=true]").length, 0);
  assert.equal(fixture.querySelectorAll(".clarify-recommendation").length, 1);
  const pick = questions[0]!.querySelectorAll<HTMLButtonElement>(".clarify-option")[1]!;
  assert.match(pick.textContent!, /方案乙推荐/);
  await flush(() => pick.click());
  const note = questions[2]!.querySelector<HTMLInputElement>(".clarify-input")!;
  await flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(note, "金额待定");
    note.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  assert.equal(sentRequests.length, 2);
  await flush(() => fixture.querySelector<HTMLButtonElement>("button.clarify-submit")!.click());
  assert.deepEqual(openedSearches, []);
  assert.equal(sentRequests.length, 3);
  assert.equal(sentRequests[1]!.messages?.at(-2)?.content, content);
  assert.match(sentRequests[2]!.messages!.at(-1)!.content, /方案乙.*金额待定/s);
  assert.equal(fixture.querySelectorAll("button.clarify-submit").length, 0);
});

test("ClarificationBundleCard isolates duplicate question IDs, extracts inline lettered options, and avoids misleading badges", async () => {
  let submittedAnswer = "";
  const duplicateQuestions = [
    {
      id: "q1",
      prompt: "核心职业目标：请选择一个主要方向：A) 寻找全栈/AI工程岗位；B) 技术深度转型；C) 团队领导力；D) 其他（请具体描述）。",
      selection: "multiple" as const,
      options: [],
      allowFreeText: true,
      canSkip: true,
    },
    {
      id: "q1",
      prompt: "目标岗位类型（例如：AI应用架构师）",
      selection: "multiple" as const,
      options: [],
      allowFreeText: true,
      canSkip: true,
    },
    {
      id: "q1",
      prompt: "关键约束：例如：A) 上海本地/混合；B) 远程/纯线上；C) 无 on-call。",
      selection: "single" as const,
      options: [],
      allowFreeText: true,
      canSkip: true,
    },
  ];

  await mount(
    h(ClarificationBundleCard, {
      cardKey: "dup-test",
      title: "职业方向与目标收敛卡",
      questions: duplicateQuestions,
      isDark: false,
      t: (zh: string) => zh,
      onSubmit: (_key, formatted) => {
        submittedAnswer = formatted;
        return true;
      },
    }),
  );

  const fixture = dom.document.getElementById("fixture")!;
  const fieldsets = fixture.querySelectorAll("fieldset.clarify-question");
  assert.equal(fieldsets.length, 3);

  // Q1 & Q3 should have extracted clickable options; Q2 should stay pure free-text ("简答")
  assert.equal(fieldsets[0]!.querySelectorAll("button.clarify-option").length, 4);
  assert.equal(fieldsets[1]!.querySelectorAll("button.clarify-option").length, 0);
  assert.match(fieldsets[1]!.textContent!, /简答/);
  assert.equal(fieldsets[2]!.querySelectorAll("button.clarify-option").length, 3);

  const inputs = fixture.querySelectorAll<HTMLInputElement>("input.clarify-input");
  assert.equal(inputs.length, 3);
  await flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(inputs[0], "AI 架构");
    inputs[0]!.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  assert.equal(inputs[0]!.value, "AI 架构");
  assert.equal(inputs[1]!.value, "", "typing into question 1 must NOT overwrite question 2");
  assert.equal(inputs[2]!.value, "", "typing into question 1 must NOT overwrite question 3");
  assert.match(fixture.textContent!, /已答 1\/3/);

  const optB = Array.from(fieldsets[2]!.querySelectorAll<HTMLButtonElement>("button.clarify-option")).find((b) =>
    b.textContent?.includes("远程"),
  )!;
  await flush(() => optB.click());
  assert.match(fixture.textContent!, /已答 2\/3/);

  const submitBtn = fixture.querySelector<HTMLButtonElement>("button.clarify-submit")!;
  await flush(() => submitBtn.click());
  assert.match(submittedAnswer, /AI 架构/);
  assert.match(submittedAnswer, /远程/);
});

test("AgentMarkdownRenderer renders over-escaped Ollama newlines as headings/tables while keeping code literals intact", async () => {
  const raw = [
    "好的。\\n\\n### 第一阶段\\n\\n* 架构定位\\n\\n| 模块 | 目标 |\\n| :--- | :--- |\\n| 简历 | 升级 |\\n\\n```js\\nconst s = \"a\\\\nb\";\\n```",
  ].join("");

  await mount(h(AgentMarkdownRenderer, { content: raw, isDark: false }));
  const fixture = dom.document.getElementById("fixture")!;
  assert.ok(fixture.querySelector("h4")?.textContent?.includes("第一阶段"));
  assert.equal(fixture.querySelectorAll("table").length, 1);
  assert.ok(fixture.querySelector("code")?.textContent?.includes('a\\nb') || fixture.textContent?.includes('a\\nb'));
});

test("legacy card sanitizer recovers raw local clarification JSON and strips duplicate raw JSON above cards", () => {
  const rawMessage = {
    id: "m-legacy-1",
    role: "assistant" as const,
    meta: {
      provider: "ollama" as const, providerLabel: "Ollama", model: "gemma4",
      source: "agent-host" as const, status: "ready" as const, observedAt: "2026-01-01T00:00:00.000Z",
    },
    content: JSON.stringify({
      type: "clarification_bundle",
      title: "职业方向与目标收敛卡",
      description: "请确认以下 3 项：",
      questions: [
        { id: 1, question: "方向：A) 后端；B) 全栈", options: [] },
        { id: 1, question: "城市要求？", options: [] },
      ],
    }),
  };
  const recovered = recoverLegacyClarificationCard(rawMessage);
  assert.ok(recovered && recovered.type === "clarification_bundle");
  assert.equal(recovered.summary, "请确认以下 3 项：");
  assert.notEqual(recovered.questions[0]!.id, recovered.questions[1]!.id);
  assert.equal(sanitizeDuplicateCardJsonContent(rawMessage, recovered), "请确认以下 3 项：");

  const fencedExample = {
    ...rawMessage,
    id: "m-fenced-1",
    content: "```json\n" + rawMessage.content + "\n```",
  };
  assert.equal(recoverLegacyClarificationCard(fencedExample), undefined);
  assert.equal(sanitizeDuplicateCardJsonContent(fencedExample), fencedExample.content);
});

for (const pane of ["companion", "advisor"] as const) {
  test(pane + " sends an editable request against the selected strategy and isolates its draft", async () => {
    const searches: string[] = [];
    const common = { workspaceKey: "briefing-" + pane, sendChat: widgetChat, llmConfig: dummyLlmConfig,
      onOpenJobSearch: (prompt?: string) => searches.push(prompt ?? "") };
    const plan = (value: string) => ({
      type: "strategy_briefing", title: "目标方向", executiveSummary: "先核对目标。",
      anchors: [{ label: "重点", value, detail: "按优先级准备" }],
      bilingualScripts: [
        { scenario: "待补口径", zh: "（待生成）", en: "TBD" },
        ...Array.from({ length: 5 }, (_, i) => ({
          scenario: "职位方向 " + (i + 1), zh: "我想做平台研发。", en: "I want to build platforms.",
        })),
      ],
    });
    replyQueue.push(() => ({
      id: "source-older", role: "assistant", content: "第一套方案。",
      actions: [
        { type: "next_steps", items: [{ id: "review", label: "核对", prompt: "核对方案" }] },
        plan("平台研发"),
      ],
    }), () => ({ id: "source-newer", role: "assistant", content: "第二套方案。", actions: [plan("应用开发")] }));
    const draftReference = { type: "resume_text" as const, text: "仅供下一条草稿使用", sourceLabel: "简历摘录" };
    const view = (initialReference?: typeof draftReference) => pane === "companion"
      ? h(AgentCompanion, { ...common, initialReference, onOpenAiConfig() {}, onOpenWorkspace() {} })
      : h(AgentWorkspace, { ...common, initialReference, job: null, resume: dummyResume, onOpenConfig() {}, onNavigateToResume() {}, onApplyToResume() {} });
    await mount(view());
    const fixture = dom.document.getElementById("fixture")!;
    const open = pane === "companion" ? '[aria-label="打开 Agent 伴侣"]' : '[data-testid="enter-global-advisor-btn"]';
    await flush(() => fixture.querySelector<HTMLButtonElement>(open)!.click());
    const composer = fixture.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"], .agent-chat-textarea')!;
    const type = (text: string) => flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, text);
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await type("请为我做一套求职计划");
    await flush(() => Array.from(fixture.querySelectorAll("button"))
      .find(b => b.getAttribute("aria-label") === "发送消息" || b.textContent?.trim() === "发送")!.click());
    const canvas = () => dom.document.querySelector('[data-testid="strategy-briefing-canvas"]')!;
    const followUp = () => canvas().querySelector<HTMLTextAreaElement>('textarea[aria-label="基于此方案的需求"]')!;
    const setFollowUp = (text: string) => flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(followUp(), text);
      followUp().dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    const sendButton = () => Array.from(canvas().querySelectorAll("button"))
      .find(button => button.textContent?.includes("按此方案发送"))!;
    const generate = () => flush(() => sendButton().click());
    const skipTyping = () => flush(() => fixture.querySelector<HTMLButtonElement>(".agent-companion-chat-skip-typing")?.click());
    await skipTyping();
    assert.match(canvas().textContent!, /平台研发/);
    assert.doesNotMatch(canvas().textContent!, /待补口径|待生成|TBD/);
    assert.match(canvas().textContent!, /I want to build platforms/);
    assert.match(canvas().textContent!, /职位方向 5/);
    const example = followUp().value;
    assert.ok(example.trim());
    await setFollowUp("   ");
    assert.equal(sendButton().disabled, true);
    const custom = pane === "companion" ? "帮我找上海后端岗位，先写 3 段中文面试话术。" : "请按此方案写 5 段英文面试话术。";
    await setFollowUp(custom);
    await flush(() => root!.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, view(draftReference))));
    assert.ok(fixture.querySelector('[aria-label="移除引用"]'));
    await type("另一条尚未发送的草稿");
    await generate();
    const source = { messageId: "source-older", actionIndex: 1 };
    const request = sentRequests[1]!.messages!.at(-1)!;
    assert.equal(request.content, custom);
    assert.deepEqual(searches, []);
    assert.deepEqual(request.interviewBriefing, source);
    assert.equal(request.references, undefined);
    assert.equal(request.attachments, undefined);
    assert.equal(composer.value, "另一条尚未发送的草稿");
    assert.ok(fixture.querySelector('[aria-label="移除引用"]'));
    await skipTyping();
    assert.match(canvas().textContent!, /应用开发/);
    assert.equal(followUp().value, example);
    await flush(() => canvas().querySelector<HTMLButtonElement>('[aria-label="收起策略画布"]')!.click());
    await flush(() => fixture.querySelector<HTMLButtonElement>('[data-testid="open-strategy-canvas-btn"]')!.click());
    assert.match(canvas().textContent!, /平台研发/);
    assert.equal(followUp().value, custom);
    await type("");
    const pending = Promise.withResolvers<object>();
    replyQueue.push(() => pending.promise);
    await generate();
    assert.deepEqual(sentRequests[2]!.messages!.at(-1)!.interviewBriefing, source);
    assert.equal(sentRequests[2]!.messages!.at(-1)!.content, custom);
    const restored = AdvisorRecoverySchema.parse({ ...initialAdvisorRecovery(null), messages: sentRequests[2]!.messages });
    assert.deepEqual(restored.messages.at(-1)?.interviewBriefing, source);
    await flush(() => fixture.querySelector<HTMLButtonElement>('[aria-label="停止生成并编辑问题"]')!.click());
    await flush(() => pending.resolve({ id: "late", role: "assistant", content: "过期回复" }));
    assert.equal(composer.value, "", "stopping an older plan must not leave a prompt that silently chooses the newer plan");
    assert.ok(fixture.querySelector('[aria-label="移除引用"]'));
    assert.doesNotMatch(fixture.textContent!, /过期回复/);

    if (pane === "companion") {
      await type("继续保留这条草稿");
      await flush(() => fixture.querySelector<HTMLButtonElement>('[data-testid="open-strategy-canvas-btn"]')!.click());
      replyQueue.push(() => { throw new Error("model request timed out"); });
      await generate();
      await flush(() => Array.from(fixture.querySelectorAll("button")).find(b => b.textContent?.trim() === "再试一次")!.click());
      const retried = sentRequests.at(-1)!.messages!.at(-1)!;
      assert.deepEqual(retried.interviewBriefing, source);
      assert.equal(retried.references, undefined);
      assert.equal(retried.content, request.content);
      assert.equal(composer.value, "继续保留这条草稿");
    }
  });
}
