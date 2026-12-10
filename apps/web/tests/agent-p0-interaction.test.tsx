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
  messages?: Array<{ role: string; content: string }>;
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
      const payload = next();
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
              prompt: "对出差与办公方式的底线？",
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
