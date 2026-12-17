import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import { createDefaultResumeView, projectResume, type FactBase, type LlmConfig } from "@better-me/core";

const css = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const React = await import("react");
const dom = new Window({ url: "http://127.0.0.1:5198" });
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
  React,
};
const descriptors = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
for (const [k, v] of Object.entries(globals)) {
  Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
}

const { createElement: h, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { buildProactiveResumeIntake } = await import("../src/lib/proactive-resume-intake.ts");
const { AgentCompanion } = await import("../src/components/AgentCompanion.tsx");

const originalFetch = globalThis.fetch;
let root: ReturnType<typeof createRoot> | undefined;

async function flush(action: () => void | Promise<void> = () => undefined) {
  await act(async () => {
    await action();
    await nextTurn();
    await nextTurn();
  });
}

const sampleFactBase: FactBase = {
  schemaVersion: 1,
  updatedAt: "2026-11-30T00:00:00.000Z",
  profile: {
    displayName: { zh: "保密姓名林某某", en: "Synthetic Name" },
    headline: { zh: "C# / .NET 全栈开发", en: "Full-Stack Developer | Salary: 22-30K" },
    location: { zh: "杭州", en: "Hangzhou" },
    email: "synthetic-user@example.invalid",
    phone: "13800002222",
    links: [{ label: "GitHub", url: "https://github.com/example/sample-workspace" }],
    traits: ["熟悉 .NET 8、React、Vue3、TypeScript、Docker 与 AI Agent 应用"],
    targetRoles: [{ zh: "全栈开发", en: "Full Stack" }],
    constraints: [],
  },
  importSource: {
    fileName: "imported-resume.pdf",
    importedAt: "2026-11-30T00:00:00.000Z",
    rawText: "=== PAGE 1 ===\n...\n=== PAGE 2 ===\n...",
    unparsedLines: [],
  },
  experiences: [
    {
      id: "exp-1",
      type: "work",
      org: { zh: "星云科技", en: "Nebula Systems" },
      title: { zh: "全栈开发", en: "Full Stack Developer" },
      start: "2024-07",
      end: null,
      techStack: ["ASP.NET Core", "React", "TypeScript"],
      claims: [
        {
          id: "c-1",
          kind: "action",
          text: { zh: "参与分布式任务调度平台核心研发，设计设备适配层 AUDIT-ONLY", en: "Built distributed scheduling platform and adapter layer" },
          tags: ["dotnet"],
        },
      ],
    },
    {
      id: "exp-2",
      type: "work",
      org: { zh: "启明智造", en: "Qiming Tech" },
      title: { zh: "后端开发", en: "Backend Developer" },
      start: "2024-02",
      end: "2024-05",
      techStack: ["C#", "PostgreSQL"],
      claims: [
        {
          id: "c-2",
          kind: "action",
          text: { zh: "负责现场运维、现场调试与现场交付支持", en: "On-site maintenance and field support" },
          tags: ["onsite"],
        },
      ],
    },
    {
      id: "exp-edu",
      type: "education",
      org: { zh: "示例职业技术学院", en: "Example Vocational College" },
      title: { zh: "大专 · 软件工程技术", en: "Associate Degree" },
      start: "2019-09",
      end: "2022-06",
      techStack: [],
      claims: [],
    },
  ],
};

const sampleView = {
  ...createDefaultResumeView(sampleFactBase),
  id: "view-import-1",
  name: "imported-resume",
  locale: "zh" as const,
  templateId: "zh-classic",
  updatedAt: "2026-11-30T00:00:00.000Z",
};

const sampleProjected = projectResume(sampleFactBase, sampleView);

const llmConfig: LlmConfig = {
  provider: "openai-compatible",
  baseUrl: "https://api.example.invalid/v1",
  apiKey: "fixture-key",
  model: "fixture-chat-model",
  temperature: 0.3,
};

afterEach(async () => {
  await flush(() => {
    root?.unmount();
    root = undefined;
  });
  dom.localStorage.clear();
  globalThis.fetch = originalFetch;
});

after(async () => {
  css.deregister();
  await dom.happyDOM.close();
  for (const [k, d] of descriptors) {
    if (d) Object.defineProperty(globalThis, k, d);
    else Reflect.deleteProperty(globalThis, k);
  }
});

test("buildProactiveResumeIntake detects strengths, friction signals, and tailored questions offline without PII", () => {
  const intake = buildProactiveResumeIntake(sampleFactBase, sampleView, sampleProjected, (zh) => zh, {
    fileName: "imported-resume.pdf",
    referenceDate: "2026-11-30",
  });

  assert.match(intake.summaryLine, /已完成本机简历初诊/);
  assert.ok(intake.strengths.some((s) => s.includes("C# / .NET") && s.includes("React")));
  assert.ok(intake.findings.some((f) => f.id === "short-tenure"));
  assert.ok(intake.findings.some((f) => f.id === "onsite-stigma"));
  assert.ok(intake.findings.some((f) => f.id === "education-screen"));
  assert.equal(intake.questions.length, 4);

  const serialized = JSON.stringify(intake);
  assert.ok(!serialized.includes("保密姓名林某某"));
  assert.ok(!serialized.includes("synthetic-user@example.invalid"));
  assert.ok(!serialized.includes("13800002222"));
});

async function openIntakeWithSelectedProject() {
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/evidence-harvester/scan-local-dir")) {
      return Response.json({ projects: ["SECRET-A", "SECRET-B"].map(name => ({
        id: name, name, relativePath: "test/" + name, readmeSummary: "fixture-only", detectedStack: ["TypeScript"],
      })) });
    }
    if (String(url).endsWith("/api/v1/agent/runtimes")) {
      return Response.json({ runtimes: [] });
    }
    return Response.json({ data: [{ id: "fixture-chat-model" }] });
  };

  const sentRequests: Array<Parameters<NonNullable<React.ComponentProps<typeof AgentCompanion>["sendChat"]>>[0]> = [];
  let consumed = 0;

  dom.document.body.innerHTML = '<div id="fixture"></div>';
  root = createRoot(dom.document.getElementById("fixture")! as unknown as Element);

  await flush(() => {
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "dark" } },
        h(AgentCompanion, {
          workspaceKey: "proactive-import-test",
          llmConfig,
          resume: sampleProjected,
          factBase: sampleFactBase,
          resumeView: sampleView,
          importedIntake: { token: 1, documentId: "doc-1", fileName: "imported-resume.pdf" },
          onImportedIntakeConsumed: () => {
            consumed += 1;
          },
          onOpenWorkspace: () => {},
          onOpenAiConfig: () => {},
          sendChat: async (params) => {
            sentRequests.push(params);
            return {
              id: "assistant-strategy-1",
              role: "assistant",
              content: "已为你生成求职与简历重构简报，右侧画布已展开。",
              createdAt: "2026-11-30T00:01:00.000Z",
              actions: [
                {
                  type: "strategy_briefing",
                  title: "90 天无差旅研发求职与简历重构方案",
                  subtitle: "先锁离职口径，再去工控现场化",
                  executiveSummary: "围绕纯研发全栈定位重构简历并分三层推进投递。",
                  anchors: [
                    { label: "薪资底线", value: "18K+", detail: "优先稳落地跑起面试量" },
                    { label: "工作方式", value: "不出差", detail: "剔除现场运维关键词" },
                  ],
                  riskChecklist: ["核对背调日期与在职证明记录一致"],
                },
              ],
            };
          },
        }),
      ),
    );
  });

  // Proactively opened with local diagnosis card and ZERO chat dispatches
  assert.equal(consumed, 1);
  assert.equal(sentRequests.length, 0, "importing a resume must never fire an unconsented LLM request");
  const intakeCard = dom.document.querySelector('[data-testid="proactive-import-intake-card"]');
  assert.ok(intakeCard, "proactive intake card should render automatically after import");
  assert.match(intakeCard.textContent ?? "", /本机离线扫描/);
  assert.match(intakeCard.textContent ?? "", /存在 ≤ 6 个月短期经历/);

  await flush(() => intakeCard.querySelector<HTMLButtonElement>(".proactive-repo-toggle")!.click());
  await flush(() => intakeCard.querySelector<HTMLButtonElement>(".proactive-repo-scan-btn")!.click());
  const projects = [...intakeCard.querySelectorAll<HTMLInputElement>(".proactive-repo-item input")];
  assert.equal(projects.length, 2);
  assert.match(intakeCard.textContent ?? "", /发现 2 个项目/);
  assert.ok(projects.every(input => !input.checked), "finding projects grants no disclosure permission");
  await flush(() => projects[0]!.click());
  assert.ok(projects[0]!.checked);
  const audit = intakeCard.querySelector<HTMLButtonElement>(".proactive-audit-pill");
  assert.ok(audit);
  await flush(() => audit.click());
  assert.equal(audit.getAttribute("aria-pressed"), "true");
  assert.equal(sentRequests.length, 0);

  const optionBtn = [...intakeCard.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes("不出差 / 不驻场"),
  );
  assert.ok(optionBtn, "expected quick-choice boundary option");

  return { intakeCard, sentRequests, optionBtn };
}

for (const revoke of ["intake", "intake while shared", "header"] as const) {
  test(`revoking consent via ${revoke} after selecting a project and an audit decision sends only explicit answers`, async () => {
    const { intakeCard, sentRequests, optionBtn } = await openIntakeWithSelectedProject();
    const consent = intakeCard.querySelector<HTMLInputElement>(".proactive-intake-consent input")!;
    const header = dom.document.querySelector<HTMLButtonElement>(".agent-companion-resume-share")!;
    if (revoke !== "intake") {
      await flush(() => header.click());
      assert.equal(header.getAttribute("aria-pressed"), "true");
    }
    assert.ok(consent.checked);
    await flush(() => (revoke === "header" ? header : consent).click());
    assert.equal(consent.checked, false);
    assert.equal(header.getAttribute("aria-pressed"), "false");
    await flush(() => intakeCard.querySelector<HTMLButtonElement>(".clarify-skip")!.click());
    const submit = intakeCard.querySelector<HTMLButtonElement>(".clarify-submit")!;
    assert.ok(submit.disabled, "skipping a question is not an explicit answer");
    await flush(() => optionBtn.click());
    const note = intakeCard.querySelector<HTMLInputElement>('[aria-label="第 2 题补充说明"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(note, "目标城市：上海");
      note.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => submit.click());
    assert.equal(sentRequests.length, 1);
    const request = sentRequests[0]!;
    assert.equal(request.context, undefined);
    assert.deepEqual(request.messages.map(message => message.content), ["不出差 / 不驻场\n目标城市：上海"]);
    assert.doesNotMatch(JSON.stringify(request), /SECRET-|fixture-only|AUDIT-ONLY|星云科技|本机识别|核查结论|学历提升/);
  });
}

test("importing a resume proactively opens local intake in AgentCompanion with 0 LLM calls, then sends sanitized diagnostics + opens Strategy Canvas on explicit submit", async () => {
  const { intakeCard, sentRequests, optionBtn } = await openIntakeWithSelectedProject();
  await flush(() => optionBtn.click());
  const submitBtn = [...intakeCard.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes("提交并生成专属策略方案"),
  );
  assert.ok(submitBtn && !submitBtn.disabled, "submit button should enable after answering");
  await flush(() => submitBtn.click());

  // Sent with PII-free resumeEditContext (including careerDiagnostics) & opened Strategy Canvas
  assert.equal(sentRequests.length, 1);
  const reqContext = sentRequests[0]!.context as Record<string, unknown> | undefined;
  assert.ok(reqContext?.resumeSummary, "sanitized resumeSummary should be included after explicit submit");
  assert.ok(reqContext?.resumeEditContext, "sanitized resumeEditContext with diagnostics should be included");
  assert.deepEqual(sentRequests[0]!.context?.harvestedProjects?.map(project => project.name), ["SECRET-A"]);
  assert.equal(sentRequests[0]!.context?.investigation, undefined);
  assert.match(sentRequests[0]!.messages.at(-1)!.content, /AUDIT-ONLY/);
  assert.doesNotMatch(JSON.stringify(sentRequests[0]!.messages), /SECRET-|fixture-only/);
  const ctxJson = JSON.stringify(reqContext);
  assert.ok(!ctxJson.includes("保密姓名林某某"), "PII name must never leave device");
  assert.ok(!ctxJson.includes("synthetic-user@example.invalid"), "PII email must never leave device");
  assert.ok(!ctxJson.includes("13800002222"), "PII phone must never leave device");

  const canvas = dom.document.querySelector('[data-testid="strategy-briefing-canvas"]');
  assert.ok(canvas, "StrategyBriefingCanvas should open when Agent replies with strategy_briefing");
  assert.match(canvas.textContent ?? "", /90 天无差旅研发求职与简历重构方案/);
});

test("without verified recommendations the quick action never selects unverified projects", async () => {
  const { intakeCard, sentRequests } = await openIntakeWithSelectedProject();
  const choose = intakeCard.querySelector<HTMLButtonElement>('[data-testid="select-recommended-repos-btn"]')!;
  await flush(() => choose.click());
  const checked = [...intakeCard.querySelectorAll<HTMLInputElement>(".proactive-repo-item input")].map(box => box.checked);
  assert.deepEqual(checked, [true, false], "unknown projects remain individually selectable, without adding blanket permissions");
  assert.ok(choose.disabled);
  assert.equal(sentRequests.length, 0);
});

test("a failed rescan clears the previous candidate list and submission never reuses those selections", async () => {
  const { intakeCard, sentRequests, optionBtn } = await openIntakeWithSelectedProject();
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => String(url).endsWith("/evidence-harvester/scan-local-dir")
    ? Response.json({error:"合成目录不可用"},{status:403}) : previous(url, init);
  await flush(() => intakeCard.querySelector<HTMLButtonElement>(".proactive-repo-scan-btn")!.click());
  assert.match(intakeCard.textContent ?? "", /合成目录不可用/);
  assert.equal(intakeCard.querySelectorAll(".proactive-repo-item").length, 0);
  await flush(() => optionBtn.click());
  await flush(() => intakeCard.querySelector<HTMLButtonElement>(".clarify-submit")!.click());
  assert.equal(sentRequests.length, 1);
  assert.doesNotMatch(JSON.stringify(sentRequests[0]), /SECRET-A|SECRET-B/);
});

test("the local audit exposes all questions and recommends only verified projects, without discarding individual choices", async () => {
  const { intakeCard, sentRequests, optionBtn } = await openIntakeWithSelectedProject();
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => String(url).endsWith("/evidence-harvester/scan-local-dir")
    ? Response.json({ projects: ["Manual", "Alpha", "Beta", "Gamma", "Other"].map((name, index) => ({
      id: name, name, relativePath: name, detectedStack: ["JavaScript"],
      sourceVerified: index > 0 && index < 4, sourceFileCount: index > 0 && index < 4 ? 1 : 0,
      engineeringSignals: [{ category: "field_tooling_simulation", label: "导入校验与错误行定位",
        summary: "导入时报告无效行", evidenceFiles: [name + ".js"] }],
    })) }) : previous(url, init);
  await flush(() => intakeCard.querySelector<HTMLButtonElement>(".proactive-repo-scan-btn")!.click());
  const boxes = [...intakeCard.querySelectorAll<HTMLInputElement>(".proactive-repo-item input")];
  assert.deepEqual(boxes.map(box => box.checked), [false, false, false, false, false]);
  const audit = intakeCard.querySelector(".proactive-repo-cross-audit")!;
  assert.match(audit.querySelector("details")?.textContent ?? "", /Gamma\.js.*本人.*团队.*错误行/);
  assert.doesNotMatch(audit.textContent ?? "", /Manual|Other/);
  await flush(() => boxes[0]!.click());
  await flush(() => intakeCard.querySelector<HTMLButtonElement>('[data-testid="select-recommended-repos-btn"]')!.click());
  assert.deepEqual(boxes.map(box => box.checked), [true, true, true, true, false]);
  assert.equal(sentRequests.length, 0);
  await flush(() => optionBtn.click());
  await flush(() => intakeCard.querySelector<HTMLButtonElement>(".clarify-submit")!.click());
  assert.deepEqual(sentRequests[0]!.context?.harvestedProjects?.map(project => project.name), ["Manual", "Alpha", "Beta", "Gamma"]);
  assert.doesNotMatch(JSON.stringify(sentRequests[0]), /Other\.js/);
  const prompt = sentRequests[0]!.messages.at(-1)!.content;
  assert.match(prompt, /3 个.*源码.*1 个.*(?:未核验|仅作线索)/);
  assert.doesNotMatch(prompt, /4 个经本机只读源码取证/);
});

test("the real intake masks resume identity throughout the project before mounting and submitting, without sending names to the scanner", async () => {
  const { intakeCard, sentRequests, optionBtn } = await openIntakeWithSelectedProject();
  const previous = globalThis.fetch;
  const privateName = sampleFactBase.profile.displayName.zh;
  const raw = {
    id: "stable-id", name: privateName + "-Ledger", relativePath: "src/" + privateName, detectedStack: ["TypeScript", privateName],
    sourceVerified: true, sourceFileCount: 2, readmeSummary: "by synthetic name, synthetic-user@example.invalid, 13800002222",
    publicRepoUrl: "https://example.invalid/" + encodeURIComponent(privateName) + "/ledger",
    languageBreakdown: { [privateName]: 2 }, domainTags: [privateName],
    testEvidence: { testFileCount: 1, testCaseCount: 1, frameworks: [privateName], benchmarkSignals: [privateName] },
    engineeringSignals: [{ category: "idempotency_conflict", label: "批内去重 " + privateName, summary: privateName,
      evidenceFiles: ["src/" + privateName + "/ImportRows.ts"] }],
  };
  let scanBody = "";
  globalThis.fetch = async (url, init) => {
    if (!String(url).endsWith("/evidence-harvester/scan-local-dir")) return previous(url, init);
    scanBody = String(init?.body);
    return Response.json({ projects: [raw] });
  };
  await flush(() => intakeCard.querySelector<HTMLButtonElement>(".proactive-repo-scan-btn")!.click());
  assert.ok(scanBody && !scanBody.includes(privateName));
  await flush(() => intakeCard.querySelector<HTMLInputElement>(".proactive-repo-item input")!.click());
  assert.ok(!intakeCard.querySelector(".proactive-repo-item")?.textContent?.includes(privateName));
  await flush(() => optionBtn.click());
  await flush(() => intakeCard.querySelector<HTMLButtonElement>(".clarify-submit")!.click());
  const attached = sentRequests[0]!.context?.harvestedProjects;
  assert.equal(attached?.[0]?.id, "stable-id");
  assert.equal(attached?.[0]?.publicRepoUrl, undefined);
  assert.match(JSON.stringify(attached), /ImportRows\.ts/);
  const request = JSON.stringify(sentRequests[0]);
  for (const value of [privateName, encodeURIComponent(privateName), "synthetic name", "synthetic-user@example.invalid", "13800002222"]) {
    assert.ok(!request.toLowerCase().includes(value.toLowerCase()), "the request must not expose " + value);
  }
});
