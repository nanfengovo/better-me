import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { LlmConfig, ProjectedResume } from "@better-me/core";
import type { MatchProposal, ProposalDecision } from "../src/services/agent-client";
import type { ReviewedMatchPacket } from "../src/lib/reviewed-match";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://jd-match-drawer-fixture.invalid" });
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
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url.includes("/start")) {
    return new Response(
      JSON.stringify({
        status: "awaiting_review",
        threadId: "test-thread-1",
        proposals: [
          {
            id: "prop-1",
            jdItem: "React 架构设计",
            evidenceType: "verified",
            suggestion: "突出微前端重构经验",
            rationale: "与 JD 完全匹配",
          },
        ],
        structuredJd: {
          title: "前端专家",
          company: "创新",
          location: "北京",
          requirements: ["React", "TypeScript"],
          preferences: [],
          compensationRaw: "30k",
          techStack: ["React", "TypeScript"],
        },
        errors: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response(JSON.stringify({ status: "ok" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}) as typeof fetch;

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { JdMatchDrawer } = await import("../src/components/JdMatchDrawer.tsx");
const { AgentWorkspace } = await import("../src/components/AgentWorkspace.tsx");
const { defaultJdMatchTaskClient } = await import("../src/services/jd-match-task-client.ts");
const { reviewedResumeFingerprint } = await import("../src/lib/reviewed-match.ts");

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
test.afterEach(async () => { if (root) await flush(() => root!.unmount()); root = undefined; dom.localStorage.clear(); });

const mockLlmConfig: LlmConfig = {
  provider: "custom",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "test-token",
  model: "gpt-4o-mini",
  temperature: 0.2,
};

const mockResume: ProjectedResume = {
  locale: "zh",
  templateId: "default",
  skills: ["TypeScript", "React", "Node.js"],
  profile: {
    displayName: "张三",
    headline: "资深全栈工程师",
    targetRoles: ["前端专家", "全栈专家"],
    traits: ["敏捷开发", "跨团队协作"],
    links: [],
  },
  experiences: [
    {
      id: "exp-1",
      type: "work",
      org: "科技公司",
      title: "资深工程师",
      start: "2021-01",
      end: null,
      techStack: ["React", "TypeScript"],
      claims: [
        {
          id: "claim-1",
          kind: "action",
          text: "主导微前端架构重构，缩短首屏加载时间 40%",
          tags: ["微前端", "性能优化"],
        },
      ],
    },
  ],
};

test("JdMatchDrawer does not render when isOpen is false", async () => {
  await mount(
    h(JdMatchDrawer, {
      isOpen: false,
      onClose: () => {},
      job: null,
      resume: mockResume,
      llmConfig: mockLlmConfig,
      onOpenConfig: () => {},
      onApplyToResume: () => {},
    }),
  );

  const dialog = dom.document.querySelector('[role="dialog"]');
  assert.equal(dialog, null);
});

test("JdMatchDrawer renders job info and tab headers when open", async () => {
  const sampleJob = {
    title: "前端专家",
    company: "未来科技有限公司",
    location: "北京",
    salary: "35k-50k",
    description: "岗位职责：负责核心 Web 应用架构设计，精通 React 与 TypeScript。",
  };

  await mount(
    h(JdMatchDrawer, {
      isOpen: true,
      onClose: () => {},
      job: sampleJob,
      resume: mockResume,
      llmConfig: mockLlmConfig,
      onOpenConfig: () => {},
      onApplyToResume: () => {},
    }),
  );

  const dialog = dom.document.querySelector('[role="dialog"]');
  assert.ok(dialog !== null, "Dialog should be rendered");

  const textContent = dialog.textContent || "";
  assert.ok(textContent.includes("未来科技有限公司"), "Company should be displayed");
  assert.ok(textContent.includes("前端专家"), "Title should be displayed");
  assert.ok(textContent.includes("35k-50k"), "Salary should be displayed");
  assert.ok(!textContent.includes("LangGraph"), "the task UI should not show an obsolete orchestration badge");
  assert.ok(textContent.includes("提案卡片审核"), "Proposals tab header should be present");
  assert.ok(textContent.includes("助理协同对话"), "Chat tab header should be present");
});

test("outreach shows the posting clauses and offers a localized question without claiming screening odds", async () => {
  const job = {
    title: "Software developer",
    company: "Example lab",
    description: [
      "Requirements:",
      "Bachelor's degree or equivalent experience.",
      "3+ years of relevant software development experience.",
      "Maintain TypeScript applications across multiple research teams.",
    ].join("\n"),
  };
  await mount(h(JdMatchDrawer, {
    isOpen: true, onClose() {}, job, resume: null,
    llmConfig: mockLlmConfig, onOpenConfig() {}, onApplyToResume() {},
  }));
  const dialog = dom.document.querySelector('[role="dialog"]')!;
  const button = (text: string) => {
    const el = [...dialog.querySelectorAll("button")].find(item => item.textContent === text);
    assert.ok(el, text);
    return el;
  };
  assert.match(dialog.textContent!, /提到同等经验/);
  assert.match(dialog.textContent!, /经验原文.*3\+ years/);
  assert.doesNotMatch(dialog.textContent!, /简历可过率|破局自荐信|容易被 ATS/);
  await flush(() => button("查看联系草稿").click());
  const draft = () => dialog.querySelector("pre")!.textContent!;
  assert.match(draft(), /equivalent experience.*\?/);
  assert.doesNotMatch(draft(), /attached|end-to-end|global industrial/i);
  const original = Object.getOwnPropertyDescriptor(dom.navigator, "clipboard");
  try {
    Object.defineProperty(dom.navigator, "clipboard", {
      configurable: true, value: { async writeText() { throw new Error("clipboard unavailable"); } },
    });
    await flush(() => button("复制草稿").click());
    assert.match(dialog.textContent!, /请手动复制/);
    await flush(() => button("中文").click());
    assert.match(draft(), /同等经验.*？/);
    assert.doesNotMatch(dialog.textContent!, /请手动复制/);
    assert.doesNotMatch(draft(), /跨国客户|全栈与工业|附上/);
  } finally {
    if (original) Object.defineProperty(dom.navigator, "clipboard", original);
    else Reflect.deleteProperty(dom.navigator, "clipboard");
  }
});

test("editing a replacement JD isolates the draft, cancel restores A, and submitting B cannot reuse A’s identity", async t => {
  const original = {
    id: "original-a", opportunityId: "47d452c2-606a-4b54-86ad-5db31dae0442", sourceSnapshotId: "snapshot-a",
    title: "Developer A", company: "Employer A", description: "Build TypeScript services for the original employer.",
    sourcePlatform: "Original source", sourceUrl: "https://careers.example.invalid/jobs/42",
    salary: "Original salary", location: "Original city",
  };
  const replacement = {
    title: "Developer B", company: "Employer B", description: "Build cloud tools for the replacement employer.",
  };
  const analyzed: string[] = [];
  const saved: unknown[] = [];
  t.mock.method(defaultJdMatchTaskClient, "match", async (params: { matching: { rawJd: string } }) => {
    analyzed.push(params.matching.rawJd);
    return { id: "ct_" + "b".repeat(32), status: "awaiting_review", result: { proposals: [] } };
  });
  await mount(h(JdMatchDrawer, {
    isOpen: true, onClose() {}, job: original, resume: mockResume, llmConfig: mockLlmConfig,
    onOpenConfig() {}, onApplyToResume() {}, onSaveOpportunity(job) { saved.push(job); },
  }));
  const find = (label: string) => [...dom.document.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  const click = (label: string) => flush(() => {
    const control = find(label);
    assert.ok(control && !control.disabled, label);
    control.click();
  });
  const edit = async () => {
    await click("更换岗位 / 编辑 JD");
    const [title, company] = dom.document.querySelectorAll('input[type="text"]');
    const description = dom.document.querySelector("textarea")!;
    assert.equal(description.value, original.description);
    await flush(() => {
      for (const [el, value] of [[title!, replacement.title], [company!, replacement.company], [description, replacement.description]] as const) {
        const prototype = el.tagName === "TEXTAREA" ? dom.HTMLTextAreaElement.prototype : dom.HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(el, value);
        el.dispatchEvent(new dom.Event("input", { bubbles: true }));
      }
    });
    assert.equal(description.value, replacement.description);
    assert.ok(!find("授权当前简历并分析") || find("授权当前简历并分析")!.disabled);
    assert.ok(!find("收藏跟进") || find("收藏跟进")!.disabled);
    assert.doesNotMatch(dom.document.body.textContent ?? "", /Employer A|Original salary|Original city/);
    assert.equal(dom.document.querySelector('a[href="' + original.sourceUrl + '"]'), null);
    await click("查看联系草稿");
    assert.match(dom.document.querySelector("pre")?.textContent ?? "", /Employer B/);
    await click("收起联系草稿");
  };
  await edit();
  await click("取消");
  assert.ok(dom.document.querySelector('a[href="' + original.sourceUrl + '"]'));
  await click("收藏跟进");
  assert.deepEqual(saved, [original]);
  await edit();
  assert.deepEqual(analyzed, []);
  await click("授权当前简历并开始分析");
  assert.deepEqual(analyzed, [replacement.description]);
  assert.equal(dom.document.querySelector('a[href="' + original.sourceUrl + '"]'), null);
  await click("收藏跟进");
  assert.deepEqual(saved, [original, replacement]);
  await click("授权当前简历并分析");
  assert.deepEqual(analyzed, [replacement.description, replacement.description]);
});

function drawerRecoveryFixture(t: import("node:test").TestContext) {
  const analyzed: string[] = [];
  const saved: unknown[] = [];
  t.mock.method(defaultJdMatchTaskClient, "match", async (params: { matching: { rawJd: string } }) => {
    analyzed.push(params.matching.rawJd);
    return { id: "ct_" + "d".repeat(32), status: "awaiting_review", result: { proposals: [] } };
  });
  const open = (job: React.ComponentProps<typeof JdMatchDrawer>["job"]) => mount(h(JdMatchDrawer, {
    isOpen: true, onClose() {}, job, resume: mockResume, llmConfig: mockLlmConfig,
    onOpenConfig() {}, onApplyToResume() {}, onSaveOpportunity(target) { saved.push(target); },
  }));
  const click = (label: string) => flush(() => {
    const button = [...dom.document.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
    assert.ok(button && !button.disabled, label);
    button.click();
  });
  return { open, click, analyzed, saved };
}

for (const sourceSnapshotId of ["snap-a", undefined]) {
  test("explicit drawer reopens A after analyzing B, snapshot " + sourceSnapshotId, async t => {
    const original = {
      id: "job-a", ...(sourceSnapshotId ? { sourceSnapshotId } : {}),
      title: "Developer A", company: "Employer A", description: "Build TypeScript services for the original employer.",
      sourcePlatform: "Original source", sourceUrl: "https://careers.example.invalid/jobs/42",
    };
    const { open, click, analyzed, saved } = drawerRecoveryFixture(t);
    await open(original);
    const chat = () => dom.document.querySelector('textarea[placeholder*="向 Agent 提问"]')!;
    await click("助理协同对话 (Agent Chat)");
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(chat(), "Draft for A");
      chat().dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await click("更换岗位 / 编辑 JD");
    await click("载入范例岗位 JD");
    await click("授权当前简历并开始分析");
    await click("收藏跟进");
    assert.equal(analyzed.length, 1);
    assert.notEqual(analyzed[0], original.description);
    assert.deepEqual(saved, [{ title: "资深前端/全栈架构师", company: "某知名高科技企业", description: analyzed[0] }]);
    await mount(null);
    if (!sourceSnapshotId) {
      // Older journals kept A as the entry seed even after submitting B.
      const key = Array.from({ length: dom.localStorage.length }, (_, i) => dom.localStorage.key(i))
        .find(item => item?.includes("betterme.recovery.v1:jd-drawer:"));
      assert.ok(key);
      const journal = JSON.parse(dom.localStorage.getItem(key)!);
      journal.value.jobSeed = original;
      dom.localStorage.setItem(key, JSON.stringify(journal));
    }
    await open({ ...original });
    assert.ok(dom.document.querySelector('a[href="' + original.sourceUrl + '"]'), "A should be visible on reopen");
    await click("收藏跟进");
    assert.deepEqual(saved[1], original);
    await click("助理协同对话 (Agent Chat)");
    assert.equal(chat().value, "Draft for A");
    await click("授权当前简历并分析");
    assert.deepEqual(analyzed.slice(1), [original.description]);
    const revised = { ...original, sourceSnapshotId: "snap-new", description: "Build Python tools for the updated role." };
    await open(revised);
    await click("收藏跟进");
    assert.deepEqual(saved[2], revised);
    await click("授权当前简历并分析");
    assert.deepEqual(analyzed.slice(2), [revised.description]);
  });
}

test("targetless drawer restores the last manual job without sending another request", async t => {
  const { open, click, analyzed, saved } = drawerRecoveryFixture(t);
  await open(null);
  await click("载入范例岗位 JD");
  await click("授权当前简历并开始分析");
  await open(null);
  await click("收藏跟进");
  assert.equal(analyzed.length, 1);
  assert.deepEqual(saved, [{ title: "资深前端/全栈架构师", company: "某知名高科技企业", description: analyzed[0] }]);
});

test("unconfirmed Host health never claims a direct-browser model fallback",async()=>{
  const original=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;return Response.json({error:"synthetic_health_unknown"},{status:503});};
  try{
    await mount(h(JdMatchDrawer,{isOpen:true,onClose(){},job:{title:"合成测试",company:"合成企业",description:"了解 C# 接口测试。"},resume:mockResume,llmConfig:mockLlmConfig,onOpenConfig(){},onApplyToResume(){}}));
    await flush();const dialog=dom.document.querySelector('[role="dialog"]')!;
    assert.ok(dialog.textContent?.includes("连接待确认"));assert.ok(!dialog.textContent?.includes("直连模式"));
    assert.ok(dialog.querySelector('[title*="模型请求仍只走统一任务"]'));assert.equal(calls,1,"read-only health probe only");
  }finally{globalThis.fetch=original;}
});

test("JdMatchDrawer can switch between Proposals and Chat tabs", async () => {
  const sampleJob = {
    title: "AI 架构师",
    company: "智能未来",
    description: "精通大模型与多 Agent 编排技术。",
  };

  await mount(
    h(JdMatchDrawer, {
      isOpen: true,
      onClose: () => {},
      job: sampleJob,
      resume: mockResume,
      llmConfig: mockLlmConfig,
      onOpenConfig: () => {},
      onApplyToResume: () => {},
    }),
  );

  // Find the chat tab button
  const buttons = Array.from(dom.document.querySelectorAll("button"));
  const chatTabButton = buttons.find((b) => b.textContent?.includes("助理协同对话"));
  assert.ok(chatTabButton, "Chat tab button should exist");

  // Click to switch tab
  await flush(() => {
    chatTabButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });

  const chatInput = dom.document.querySelector('textarea[placeholder*="向 Agent 提问"]');
  assert.ok(chatInput !== null, "Chat input should appear after switching to chat tab");
});

test("JdMatchDrawer handles proposal actions and triggers onApplyToResume", async () => {
  let appliedPayload: {
    acceptedProposals: MatchProposal[];
    customResumeName: string;
    targetJobTitle: string;
    targetCompany: string;
  } | null = null;

  const sampleJob = {
    title: "全栈架构师",
    company: "创新工坊",
    description: "需要 React 和 Node.js 全栈能力。",
  };

  await mount(
    h(JdMatchDrawer, {
      isOpen: true,
      onClose: () => {},
      job: sampleJob,
      resume: mockResume,
      llmConfig: mockLlmConfig,
      onOpenConfig: () => {},
      onApplyToResume: (payload) => {
        appliedPayload = payload;
      },
    }),
  );

  // Find the apply button
  const buttons = Array.from(dom.document.querySelectorAll("button"));
  const applyButton = buttons.find((b) => b.textContent?.includes("进入岗位定制核对"));
  assert.ok(applyButton, "Apply button should exist in footer");

  assert.equal(applyButton.disabled, true, "local alignment must not automatically adopt a claim");
  assert.equal(appliedPayload, null);
  const accept = buttons.find(button => button.textContent?.trim() === "采纳");
  assert.ok(accept, "a local candidate can be selected explicitly");
  await flush(() => accept.click());
  assert.equal(applyButton.disabled, false);
  await flush(() => applyButton.click());
  const capturedPayload = appliedPayload as {
    acceptedProposals: MatchProposal[];
    customResumeName: string;
    targetJobTitle: string;
    targetCompany: string;
  } | null;
  assert.ok(capturedPayload !== null);
  assert.equal(capturedPayload.targetCompany, "创新工坊");
  assert.equal(capturedPayload.targetJobTitle, "全栈架构师");
});

for (const variant of ["advisor", "drawer"] as const) {
  test(`${variant} hands off bound choices only after the host confirms the exact reviewed set`, async t => {
    const id = `ct_${"a".repeat(32)}`;
    const job = { id: "external-42", opportunityId: "47d452c2-606a-4b54-86ad-5db31dae0442", sourceSnapshotId: "jd-snapshot-1",
      title: "Platform engineer", company: "Example", description: "Maintain the gateway. Test the cache. Own deployment." };
    const claims = [
      { id: "claim-gateway", kind: "action" as const, text: "Maintained the gateway.", tags: [] },
      { id: "claim-cache", kind: "action" as const, text: "Tested the cache.", tags: [] },
    ];
    const resume: ProjectedResume = { ...mockResume, locale: "en", experiences: [{ ...mockResume.experiences[0]!, claims }] };
    const proposals: MatchProposal[] = [
      { id: "p1", jdItem: "Maintain the gateway.", evidenceType: "claimed", profileEntryId: claims[0]!.id,
        suggestion: "Maintained gateway services.", rationale: "Gateway", evidenceIds: ["ev-gateway"] },
      { id: "p2", jdItem: "Test the cache.", evidenceType: "claimed", profileEntryId: claims[1]!.id,
        suggestion: "Ran cache checks.", rationale: "Cache", evidenceIds: ["ev-cache"] },
      { id: "p3", jdItem: "Own deployment.", evidenceType: "gap", suggestion: "Confirm deployment ownership.", rationale: "Gap", evidenceIds: [] },
    ];
    t.mock.method(defaultJdMatchTaskClient, "match", async () => ({ id, status: "awaiting_review",
      structuredJd: { title: job.title, company: job.company, location: "", requirements: ["Own deployment."],
        preferences: [], techStack: [], compensationRaw: null }, result: { proposals } }));
    let verified = false;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const host = t.mock.method(defaultJdMatchTaskClient, "review", async (threadId: string, decisions: Record<string, ProposalDecision>) => {
      assert.equal(threadId, id);
      if (!verified) throw new Error("模拟主机拒绝过期选择");
      await pending;
      return { id, status: "completed", result: { proposals }, review: decisions };
    });
    const reports: ReviewedMatchPacket[] = [];
    const common = {
      workspaceKey: "synthetic-document", job, resume, llmConfig: mockLlmConfig, onOpenConfig() {},
      onApplyToResume(packet: ReviewedMatchPacket) { reports.push(packet); },
    };
    const sourceResumeId = "resume-primary";
    await mount(variant === "advisor"
      ? h(AgentWorkspace, { ...common, careerTaskConfig: { workspaceKey: common.workspaceKey, sourceResumeId }, onNavigateToResume() {} })
      : h(JdMatchDrawer, { ...common, activeResumeId: sourceResumeId, isOpen: true, onClose() {} }));
    const button = (text: string, index = 0) => {
      const control = [...dom.document.querySelectorAll("button")].filter(item => item.textContent?.trim() === text)[index];
      assert.ok(control, `Missing ${text} #${index}`);
      return control;
    };
    await flush(() => button("授权当前简历并分析").click());
    assert.match(dom.document.body.textContent ?? "", /硬性要求待核对/);
    assert.match(dom.document.body.textContent ?? "", /材料覆盖/);
    await flush(() => button("采纳").click());
    await flush(() => button("微调", 1).click());
    assert.ok(button("请先保存或取消微调").disabled);
    await flush(() => {
      const field = [...dom.document.querySelectorAll("textarea")].find(item => item.value === proposals[1]!.suggestion)!;
      assert.ok(field);
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Validated the cache.");
      field.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => button("保存修改").click());
    await flush(() => button("采纳", 1).click());
    await flush(() => button("忽略", 2).click());
    const applyLabel = variant === "advisor" ? "核对已采纳 (2)" : "进入岗位定制核对";
    await flush(() => button(applyLabel).click());
    assert.equal(host.mock.callCount(), 1);
    assert.equal(reports.length, 0);
    assert.match(dom.document.body.textContent ?? "", /模拟主机拒绝过期选择/);
    verified = true;
    await flush(() => button(applyLabel).click());
    await flush(() => button("忽略").click());
    await flush(() => release());
    assert.equal(reports.length, 0, "a late confirmation cannot apply the previous selection");
    await flush(() => button("采纳").click());
    await flush(() => button(applyLabel).click());
    assert.equal(reports.length, 1);
    const packet = reports[0]!;
    assert.deepEqual(packet.job, job);
    assert.equal(packet.threadId, id);
    assert.equal(packet.sourceResumeId, sourceResumeId);
    assert.equal(packet.locale, "en");
    assert.equal(packet.resumeFingerprint, reviewedResumeFingerprint(resume));
    assert.deepEqual(packet.acceptedProposals.map(p => p.suggestion), ["Maintained gateway services.", "Validated the cache."]);
    assert.deepEqual(packet.reviews.map(row => row.status), ["accepted", "edited", "rejected"]);
    assert.equal(packet.reviews[1]!.originalText, "Tested the cache.");
    assert.equal(packet.reviews[1]!.profileEntryId, "claim-cache");
    assert.equal(packet.reviews[1]!.suggestion, "Ran cache checks.");
    assert.equal(packet.reviews[1]!.chosenText, "Validated the cache.");
    assert.deepEqual(packet.reviews[1]!.evidenceIds, ["ev-cache"]);
    assert.equal(packet.reviews[2]!.chosenText, "");
  });
}

test("JdMatchDrawer renders in modeless copilot mode with non-blocking left-side and width toggle", async () => {
  const sampleJob = {
    title: "前端专家",
    company: "创新工坊",
    description: "精通 React 与 TypeScript。",
  };

  await mount(
    h(JdMatchDrawer, {
      isOpen: true,
      onClose: () => {},
      job: sampleJob,
      resume: mockResume,
      llmConfig: mockLlmConfig,
      onOpenConfig: () => {},
      onApplyToResume: () => {},
    }),
  );

  // Modeless wrapper should have pointer-events-none
  const wrapper = dom.document.querySelector('.fixed.inset-0');
  assert.ok(wrapper !== null, "Drawer container should exist");
  assert.ok(wrapper.className.includes("pointer-events-none"), "Wrapper should be non-blocking with pointer-events-none");

  // Inner drawer section should be interactive
  const drawer = dom.document.querySelector('section[role="dialog"] > div');
  assert.ok(drawer !== null, "Drawer inner container should exist");
  assert.ok(drawer.className.includes("pointer-events-auto"), "Drawer should have pointer-events-auto");

  // Verify copilot split-screen indicator
  const badge = dom.document.body.textContent || "";
  assert.ok(badge.includes("分屏协同"), "Should display split copilot indicator");

  // Test width toggle button
  const buttons = Array.from(dom.document.querySelectorAll("button"));
  const widthToggle = buttons.find((b) => b.getAttribute("title")?.includes("展开更宽视窗"));
  assert.ok(widthToggle, "Width toggle button should exist");

  await flush(() => {
    widthToggle.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });
  assert.ok(drawer.className.includes("max-w-4xl"), "Drawer should expand to max-w-4xl");
});

test("JdMatchDrawer dispatches agent guided interaction when Locate is clicked", async () => {
  const sampleJob = {
    title: "前端专家",
    company: "创新工坊",
    description: "精通 React 架构设计。",
  };

  let guideEventFired = false;
  let receivedTarget: any = null;
  const guideHandler = (e: Event) => {
    guideEventFired = true;
    receivedTarget = (e as CustomEvent).detail;
  };
  const guideListener = guideHandler as unknown as Parameters<typeof dom.window.addEventListener>[1];
  dom.window.addEventListener("betterme:agent-guide", guideListener);

  await mount(
    h(JdMatchDrawer, {
      isOpen: true,
      onClose: () => {},
      job: sampleJob,
      resume: mockResume,
      llmConfig: mockLlmConfig,
      onOpenConfig: () => {},
      onApplyToResume: () => {},
    }),
  );

  const locateButton = Array.from(dom.document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("定位")
  );
  assert.ok(locateButton, "Locate button should exist on proposal cards");

  await flush(() => {
    locateButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });

  assert.ok(guideEventFired, "betterme:agent-guide custom event should be dispatched");
  assert.ok(receivedTarget !== null, "Target detail should be attached");
  assert.equal(receivedTarget.actionType, "suggest");

  dom.window.removeEventListener("betterme:agent-guide", guideListener);
});

test("JdMatchDrawer renders target job setup form and loads sample JD when opened without a job", async () => {
  await mount(
    h(JdMatchDrawer, {
      isOpen: true,
      onClose: () => {},
      job: null,
      resume: mockResume,
      llmConfig: mockLlmConfig,
      onOpenConfig: () => {},
      onApplyToResume: () => {},
    }),
  );

  const heading = Array.from(dom.document.querySelectorAll("h3")).find((h) =>
    h.textContent?.includes("设定目标岗位与 JD")
  );
  assert.ok(heading !== undefined, "Should render job setup form when job is null");

  const sampleButton = Array.from(dom.document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("载入范例岗位 JD")
  );
  assert.ok(sampleButton !== undefined, "Should have load sample JD button");

  await flush(() => {
    sampleButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });

  const textarea = dom.document.querySelector("textarea");
  assert.ok(textarea !== null && textarea.value.length > 50, "Sample JD text should be loaded into textarea");

  const startButton = Array.from(dom.document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("授权当前简历并开始分析")
  );
  assert.ok(startButton !== undefined, "Start button should be present");
  assert.equal(startButton.disabled, false, "Start button should be enabled after loading sample");
});

test("JdMatchDrawer displays warning banner when API key is missing and provides quick prompts in chat", async () => {
  let configOpened = false;
  const noKeyConfig: LlmConfig = {
    provider: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-4o-mini",
    temperature: 0.3,
  };

  await mount(
    h(JdMatchDrawer, {
      isOpen: true,
      onClose: () => {},
      job: null,
      resume: mockResume,
      llmConfig: noKeyConfig,
      onOpenConfig: () => {
        configOpened = true;
      },
      onApplyToResume: () => {},
    }),
  );

  const banner = dom.document.querySelector(".bg-amber-500\\/10");
  assert.ok(banner !== null, "Warning banner should be displayed when API key is missing");
  assert.ok(banner.textContent?.includes("未配置 AI 模型 API Key"), "Banner should warn about missing API key");

  const configBtn = Array.from(banner.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("立即配置模型")
  );
  assert.ok(configBtn !== undefined, "Configure button should be in banner");

  await flush(() => {
    configBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });
  assert.equal(configOpened, true, "Clicking config button should trigger onOpenConfig");

  // Switch to chat tab
  const chatTab = Array.from(dom.document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("助理协同对话")
  );
  assert.ok(chatTab !== undefined);

  await flush(() => {
    chatTab.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });

  const quickPrompts = Array.from(dom.document.querySelectorAll("button")).filter(
    (b) =>
      b.textContent?.includes("调研公司背景") ||
      b.textContent?.includes("按 STAR 优化") ||
      b.textContent?.includes("面试考点") ||
      b.textContent?.includes("技能缺口")
  );
  assert.equal(quickPrompts.length, 4, "Should render 4 quick prompt buttons in chat tab");
});

test("JdMatchDrawer renders and switches to JD Breakdown tab with original quotes and tech stack tags", async () => {
  const sampleJob = {
    title: "资深后端开发",
    company: "云原生科技",
    location: "上海",
    description: `
【岗位职责】
1. 负责高并发消息队列（Kafka/RabbitMQ）与 Redis 缓存架构优化。
【任职要求】
1. 熟练掌握 C#、.NET 与微服务架构设计。
2. 熟练使用 Kubernetes 与 Docker。
    `.trim(),
  };

  await mount(
    h(JdMatchDrawer, {
      isOpen: true,
      onClose: () => {},
      job: sampleJob,
      resume: mockResume,
      llmConfig: mockLlmConfig,
      onOpenConfig: () => {},
      onApplyToResume: () => {},
    }),
  );

  const decompTab = Array.from(dom.document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("JD 原句深度拆解")
  );
  assert.ok(decompTab !== undefined, "JD breakdown tab should exist");

  await flush(() => {
    decompTab.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });

  const textContent = dom.document.body.textContent || "";
  assert.ok(textContent.includes("任职资格与硬性门槛（原句保真）"), "Should render hard requirements section");
  assert.ok(textContent.includes("核心岗位职责（原句保真）"), "Should render responsibilities section");
  assert.ok(textContent.includes("Kafka"), "Should detect tech stack Kafka");
  assert.ok(textContent.includes("Kubernetes"), "Should detect tech stack Kubernetes");
});

test("JdMatchDrawer renders and switches to Interview Defense tab with defense questions, strategy, and answer outlines", async () => {
  const sampleJob = {
    title: "自动化软件工程师",
    company: "梅特勒托利多",
    location: "上海",
    description: `
【岗位职责】
• 负责车间工控设备、传感器、PLC与工控机通讯对接，解决通讯丢包与生产联动控制。
【任职要求】
• 计算机或自动化相关专业本科及以上学历。
• 熟练掌握 C#、.NET、WPF 与 Modbus、西门子 S7 协议。
    `.trim(),
  };

  // Mock resume with associate degree to trigger education gap defense
  const resumeWithEduGap: ProjectedResume = {
    ...mockResume,
    educationSummary: "江苏电子信息职业学院 · 大专 · 电子信息工程技术",
    profile: {
      ...mockResume.profile,
      education: "江苏电子信息职业学院 · 大专 · 电子信息工程技术",
    },
  };

  await mount(
    h(JdMatchDrawer, {
      isOpen: true,
      onClose: () => {},
      job: sampleJob,
      resume: resumeWithEduGap,
      llmConfig: mockLlmConfig,
      onOpenConfig: () => {},
      onApplyToResume: () => {},
    }),
  );

  const defenseTab = Array.from(dom.document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("面试攻防防御")
  );
  assert.ok(defenseTab !== undefined, "Interview defense tab button should exist");

  await flush(() => {
    defenseTab.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });

  const textContent = dom.document.body.textContent || "";
  assert.ok(textContent.includes("针对性面试追问预演与攻防策略"), "Should render defense banner");
  assert.ok(textContent.includes("防守核心要点"), "Should render core defense strategy");
  assert.ok(textContent.includes("结构化回答提纲"), "Should render answer framework");
  assert.ok(textContent.includes("模拟对练这道题"), "Should render interactive mock practice button");
});



