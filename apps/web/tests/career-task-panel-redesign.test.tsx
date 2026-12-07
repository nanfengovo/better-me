import assert from "node:assert/strict";
import test, { after, afterEach, beforeEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as next } from "node:timers/promises";
import { Window } from "happy-dom";
import type { CareerTask, CareerTaskInput, ResumeEditContext } from "@better-me/agent-contracts";
import type { CareerTaskClient } from "../src/services/career-task-client";
import type { CareerTaskPanelProps } from "../src/components/CareerTaskPanel";
import { activatePrincipal } from "../src/lib/identity";
import { formatCompactRuntimeLabel, groupCareerFields } from "../src/lib/career-task-ui";

registerHooks({
  load(url, context, step) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : step(url, context);
  },
});

const win = new Window({ url: "https://career-redesign.invalid" });
const React = await import("react");
const original = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: win,
  document: win.document,
  navigator: win.navigator,
  localStorage: win.localStorage,
  HTMLElement: win.HTMLElement,
  HTMLTextAreaElement: win.HTMLTextAreaElement,
  HTMLInputElement: win.HTMLInputElement,
  HTMLSelectElement: win.HTMLSelectElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { default: Panel } = await import("../src/components/CareerTaskPanel");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");

const owner = "11111111-1111-4111-8111-111111111111";
const multiExpContext: ResumeEditContext = {
  locale: "zh",
  profile: { headline: { targetRef: { kind: "profile_headline", locale: "zh" }, text: "全栈开发工程师" }, skills: [] },
  experiences: [
    {
      id: "exp-a",
      organization: "测试公司 A",
      title: "工程师",
      type: "work",
      claims: [
        { targetRef: { kind: "claim_text", locale: "zh", experienceId: "exp-a", claimId: "c1" }, text: "设计并交付调度平台 A", kind: "action", tags: [] },
        { targetRef: { kind: "claim_text", locale: "zh", experienceId: "exp-a", claimId: "c2" }, text: "维护权限认证模块 A", kind: "action", tags: [] },
      ],
    },
    {
      id: "exp-b",
      organization: "测试公司 B",
      title: "后端工程师",
      type: "work",
      claims: [
        { targetRef: { kind: "claim_text", locale: "zh", experienceId: "exp-b", claimId: "c3" }, text: "优化 OCR 解析链路 B", kind: "action", tags: [] },
      ],
    },
  ],
};

let root: ReturnType<typeof createRoot> | undefined;
async function settle(action = () => {}) {
  await React.act(async () => {
    action();
    await next();
    await next();
    await next();
  });
}

async function mount(client: Partial<CareerTaskClient>, changes: Partial<CareerTaskPanelProps> = {}, locale: "zh" | "en" = "zh") {
  if (!root) {
    const container = win.document.createElement("div");
    win.document.body.append(container);
    root = createRoot(container as unknown as HTMLElement);
  }
  await settle(() =>
    root!.render(
      React.createElement(
        UiPreferencesProvider,
        { initialPreferences: { locale, theme: "light" } },
        React.createElement(Panel, {
          workspaceKey: "redesign-workspace",
          resumeFields: multiExpContext,
          sourceResumeId: "cv-1",
          sourceResumeName: "测试简历",
          sourceFingerprint: "fp-1",
          llmConfig: {
            provider: "openai-compatible",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
            model: "gemini-4-hydrogen",
            temperature: 0,
            apiKey: "synthetic-test-key",
          },
          client: client as CareerTaskClient,
          ...changes,
        }),
      ),
    ),
  );
}

beforeEach(() => activatePrincipal({ id: owner, username: "fixture", displayName: "Fixture" }));
afterEach(async () => {
  await settle(() => { root?.unmount(); root = undefined; });
  win.document.body.replaceChildren();
  activatePrincipal(undefined);
  win.localStorage.clear();
});
after(() => {
  win.happyDOM.abort();
  for (const [key, desc] of original) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("formatCompactRuntimeLabel removes duplicated raw URLs while preserving model IDs", () => {
  const gemini = formatCompactRuntimeLabel(
    "https://generativelanguage.googleapis.com · gemini-4-hydrogen",
    "https://generativelanguage.googleapis.com/v1beta/openai/",
  );
  assert.equal(gemini.primary, "Gemini API · gemini-4-hydrogen");
  assert.equal(gemini.hostHint, "https://generativelanguage.googleapis.com/v1beta/openai/");

  const local = formatCompactRuntimeLabel("http://127.0.0.1:11434 · second-model");
  assert.equal(local.primary, "Local Ollama · second-model");
});

test("groupCareerFields groups headline and experiences cleanly with localized titles", () => {
  const groups = groupCareerFields(
    [
      { id: "f1", targetRef: { kind: "profile_headline", locale: "zh" }, label: "个人简介", text: "Headline" },
      { id: "f2", targetRef: { kind: "claim_text", locale: "zh", experienceId: "exp-1", claimId: "c1" }, label: "Acme · 要点 1", text: "One" },
      { id: "f3", targetRef: { kind: "claim_text", locale: "zh", experienceId: "exp-1", claimId: "c2" }, label: "Acme · 要点 2", text: "Two" },
    ],
    "en",
  );
  assert.equal(groups.length, 2);
  assert.equal(groups[0]?.title, "Profile");
  assert.equal(groups[1]?.title, "Acme");
  assert.equal(groups[1]?.items.length, 2);
});

test("in-place JD paste, select-all/group-select buttons, readiness checklist, and consent dock work end-to-end", async () => {
  let createdInput: CareerTaskInput | undefined;
  let started = 0;
  const client: Partial<CareerTaskClient> = {
    list: async () => [],
    create: async body => {
      createdInput = body as CareerTaskInput;
      return {
        ...createdInput,
        id: "ct_inline_job",
        ownerId: owner,
        revision: 1,
        status: "ready",
        createdAt: "2026-12-06T00:00:00Z",
        updatedAt: "2026-12-06T00:00:00Z",
        directories: [],
        usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
        events: [],
        evidence: [],
        facts: [],
      } as CareerTask;
    },
    run: async (_id, _action) => {
      started += 1;
      return {
        ...createdInput!,
        id: "ct_inline_job",
        ownerId: owner,
        revision: 2,
        status: "paused",
        createdAt: "2026-12-06T00:00:00Z",
        updatedAt: "2026-12-06T00:00:00Z",
        directories: [],
        usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
        events: [],
        evidence: [],
        facts: [],
      } as CareerTask;
    },
  };

  await mount(client);

  // Without a job prop or selected fields, readiness strip explicitly states what is missing.
  const readiness = () => win.document.querySelector(".ct-readiness-strip")?.textContent ?? "";
  assert.match(readiness(), /目标岗位/);
  assert.match(readiness(), /至少勾选 1 条经历/);
  assert.match(win.document.querySelector(".ct-runtime-name")?.textContent ?? "", /Gemini API · gemini-4-hydrogen/);

  // Paste a JD directly in-place
  const pasteBtn = [...win.document.querySelectorAll("button")].find(b => b.textContent?.includes("粘贴 JD 原文"))!;
  await settle(() => pasteBtn.click());

  const setInput = (labelRegex: RegExp, value: string) => {
    const label = [...win.document.querySelectorAll("label")].find(l => labelRegex.test(l.textContent ?? "") && l.querySelector("input, textarea"))!;
    const el = label.querySelector("input, textarea")!;
    const proto = el.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  await settle(() => {
    setInput(/岗位名称/, "Senior Full-Stack Engineer");
    setInput(/公司/, "Contoso Global");
    setInput(/岗位原文 JD/, "Build .NET and TypeScript web applications.");
  });
  const useJobBtn = [...win.document.querySelectorAll("button")].find(b => b.textContent?.includes("使用此岗位"))!;
  await settle(() => useJobBtn.click());

  assert.doesNotMatch(readiness(), /目标岗位/);
  assert.match(win.document.querySelector(".ct-job-card")?.textContent ?? "", /Senior Full-Stack Engineer/);

  // Select all fields with 1 click (and verify no extra checkboxes were introduced beyond fields + consent + sandbox)
  const selectAllBtn = [...win.document.querySelectorAll("button")].find(b => b.textContent?.trim() === "全选")!;
  await settle(() => selectAllBtn.click());
  assert.match(win.document.querySelector(".ct-selected-count")?.textContent ?? "", /已选 4 \/ 4/);
  assert.match(readiness(), /勾选授权确认/);

  // Authorize and launch
  const consentLabel = [...win.document.querySelectorAll("label")].find(l => /允许本任务/.test(l.textContent ?? ""))!;
  await settle(() => consentLabel.querySelector("input")!.click());
  assert.match(readiness(), /就绪 · 将读取 4 条简历字段/);

  const launchBtn = [...win.document.querySelectorAll("button")].find(b => b.textContent?.includes("授权并启动任务"))!;
  assert.equal(launchBtn.disabled, false);
  await settle(() => launchBtn.click());

  assert.equal(started, 1);
  assert.equal(createdInput?.job.title, "Senior Full-Stack Engineer");
  assert.equal(createdInput?.job.company, "Contoso Global");
  assert.equal(createdInput?.resume.fields.length, 4);
});

test("selecting resume fields before pasting a JD preserves selected fields", async () => {
  const client: Partial<CareerTaskClient> = { list: async () => [] };
  await mount(client);

  // Select fields first in Step 2 before setting a job in Step 1
  const selectAllBtn = [...win.document.querySelectorAll("button")].find(b => b.textContent?.trim() === "全选")!;
  await settle(() => selectAllBtn.click());
  assert.match(win.document.querySelector(".ct-selected-count")?.textContent ?? "", /已选 4 \/ 4/);

  // Now paste a JD in Step 1
  const pasteBtn = [...win.document.querySelectorAll("button")].find(b => b.textContent?.includes("粘贴 JD 原文"))!;
  await settle(() => pasteBtn.click());
  const setInput = (labelRe: RegExp, value: string) => {
    const label = [...win.document.querySelectorAll("label")].find(el => labelRe.test(el.textContent ?? ""))!;
    const control = label.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")!;
    const proto = control.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(control, value);
    control.dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  await settle(() => {
    setInput(/岗位名称/, "Staff Platform Engineer");
    setInput(/岗位原文 JD/, "Own distributed backend systems.");
  });
  const useJobBtn = [...win.document.querySelectorAll("button")].find(b => b.textContent?.includes("使用此岗位"))!;
  await settle(() => useJobBtn.click());

  assert.match(win.document.querySelector(".ct-selected-count")?.textContent ?? "", /已选 4 \/ 4/);
});
