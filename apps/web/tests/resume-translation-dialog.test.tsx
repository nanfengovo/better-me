import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { createDemoFactBase, LlmConfigSchema, type ResumeView } from "@better-me/core";
import { Window } from "happy-dom";
import * as React from "react";
import { defaultFreeChatTaskClient } from "../src/services/free-chat-task-client";
import { resumeTranslationFields, type TranslationCandidate, type TranslationField } from "../src/lib/resume-translation";

const hooks = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});
const dom = new Window({ url: "http://translation-fixture.invalid" });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
  Event: dom.Event, React, IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { ResumeTranslationDialog } = await import("../src/components/ResumeTranslationDialog");

const now = "2026-01-01T00:00:00.000Z";
const config = LlmConfigSchema.parse({ model: "Fixture model" });
const base = createDemoFactBase(now);
base.profile.displayName = { zh: "李明" };
base.profile.headline = { zh: "软件工程师" };
base.profile.traits = [];
const view: ResumeView = {
  id: "translation-fixture", name: "Fixture", locale: "zh", templateId: "zh-classic",
  updatedAt: now, experienceSelection: "selected", includedExperienceIds: [],
  includedClaimIds: [], sectionOrder: ["summary"],
};
const available = resumeTranslationFields(base, view);
const fields = available.filter(field => !field.en?.trim());

let root: ReturnType<typeof createRoot> | undefined;
async function mount(client: typeof defaultFreeChatTaskClient, onApply = (_fields: TranslationField[], _candidates: TranslationCandidate[]) => {}, onClose = () => {}, readEditRevision = () => 0) {
  root = createRoot(dom.document.body as unknown as HTMLElement);
  await React.act(async () => root!.render(<ResumeTranslationDialog base={base} view={view}
    workspaceKey="fixture-workspace" rootScopeKey="fixture-scope" config={config}
    readEditRevision={readEditRevision} client={client} onApply={onApply} onClose={onClose} />));
}

function button(label: string) {
  const target = [...dom.document.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  assert.ok(target, label);
  return target;
}

async function click(label: string) {
  await React.act(async () => button(label).click());
}

function content(selector: string) {
  const target = dom.document.querySelector(selector);
  assert.ok(target, selector);
  return target.textContent;
}

afterEach(async () => {
  await React.act(async () => root?.unmount());
  root = undefined;
});

after(() => {
  hooks.deregister();
  void dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("setup leads to a bilingual running stage with elapsed time and an estimated workflow", async t => {
  let elapsed = 0;
  const clock = t.mock.method(performance, "now", () => elapsed);
  t.mock.timers.enable({ apis: ["setInterval"] });
  let fail: (error: Error) => void = () => assert.fail("generation did not start");
  await mount({
    ...defaultFreeChatTaskClient,
    send: () => new Promise((_, reject) => { fail = reject; }),
  });

  assert.equal(dom.document.querySelector("dialog")?.getAttribute("aria-labelledby"), "resume-translation-title");
  assert.equal(content(".rt-steps [aria-current=step]"), "准备");
  assert.equal(content(".rt-footer-status"), `共 ${fields.length} 项待生成`);
  assert.equal(content(".rt-setup-hero .rt-flow [lang=zh]"), "中文");
  assert.equal(content(".rt-setup-hero .rt-flow [lang=en]"), "English");
  assert.equal(content(".rt-counts [data-pending=true] strong"), String(fields.length));
  const existing = available.length - fields.length;
  assert.equal(content(".rt-count-existing strong"), String(existing));
  assert.equal(content(".rt-coverage > span"), `已有英文 ${existing} / ${available.length}`);
  assert.equal(dom.document.querySelector<HTMLElement>(".rt-coverage-bar span")?.style.transform,
    `scaleX(${existing / available.length})`);
  assert.deepEqual([...dom.document.querySelectorAll(".rt-guarantees li")].map(item => item.textContent), [
    "保留现有英文", "日期与数字原样保留", "不发联系方式与隐藏经历",
  ]);
  assert.equal(content(".rt-model-card .rt-model strong"), "Fixture model");
  assert.equal(content(".rt-model-card .rt-auth-note"),
    "点击生成即允许将这批中文字段交给上述模型处理。不发送隐藏经历、联系方式或未授权资料。");
  await click("生成英文候选");

  assert.equal(content(".rt-stage [lang=zh]"), "中");
  assert.equal(content(".rt-stage [lang=en]"), "EN");
  assert.equal(dom.document.querySelector(".rt-stage")?.getAttribute("data-state"), "active");
  assert.equal(content(".rt-steps [aria-current=step]"), "生成");
  assert.equal(content(".rt-progress [aria-current=step]"), "整理中文字段");
  assert.equal(content("[role=timer]"), "已耗时 00:00");
  assert.equal(button("关闭").disabled, true);

  for (const [seconds, stage] of [[2, "撰写专业英文"], [12, "核对数字与格式"]] as const) {
    await React.act(async () => {
      const delta = seconds * 1000 - elapsed;
      elapsed += delta;
      t.mock.timers.tick(delta);
    });
    assert.equal(content(".rt-progress [aria-current=step]"), stage);
    assert.equal(content(".rt-footer-status"), `正在生成 · 00:${String(seconds).padStart(2, "0")}`);
  }

  await React.act(async () => fail(new Error("Fixture task interrupted")));
  assert.equal(dom.document.querySelector(".rt-stage")?.getAttribute("data-state"), "paused");
  assert.equal(dom.document.querySelector("[role=timer]"), null);
  assert.match(content(".rt-footer-status"), /等待核对原任务/);
  assert.equal(content("[role=alert]"), "Fixture task interrupted");
  assert.equal(button("关闭").disabled, false);
  const clockReads = clock.mock.callCount();
  await React.act(async () => t.mock.timers.tick(2000));
  assert.equal(clock.mock.callCount(), clockReads);
});

test("review summarizes selection and validation, then applies the chosen English drafts", async () => {
  let applied: { fields: TranslationField[]; candidates: TranslationCandidate[] } | undefined;
  let closed = 0;
  const drafts = fields.map((field, index) => ({
    id: String(index + 1),
    en: field.labelEn === "Headline" ? "软件工程师" : "Li Ming",
  }));
  assert.equal(drafts.length, 2);
  await mount({
    ...defaultFreeChatTaskClient,
    send: async () => ({ id: "fixture-reply", role: "assistant", content: JSON.stringify(drafts) }),
  }, (fields, candidates) => { applied = { fields, candidates }; }, () => { closed++; });

  await click("生成英文候选");
  assert.equal(content(".rt-steps [aria-current=step]"), "核对");
  assert.match(content(".rt-footer-status"), /已选 1 \/ 2 项.*1 项需修正/);
  assert.equal(content(".rt-row:has([aria-invalid=true]) [lang=zh]"), "软件工程师");
  const editor = dom.document.querySelector<HTMLTextAreaElement>("textarea[aria-invalid=true][lang=en]");
  assert.ok(editor);
  const row = editor.closest(".rt-row");
  assert.equal(row?.querySelector("input")?.disabled, true);
  assert.equal(row?.getAttribute("data-compact"), "true");
  assert.equal(editor.getAttribute("rows"), "1");
  assert.deepEqual([...row!.querySelectorAll(".rt-pair-caption")].map(label => label.textContent),
    ["ZH中文原文", "ENEnglish 译文"]);

  await click("取消全选");
  assert.equal(button("采用 0 项并预览").disabled, true);
  await click("选中所有可采用项");
  assert.match(content(".rt-footer-status"), /已选 1 \/ 2 项/);

  await React.act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(editor, "Software Engineer\nPlatform team");
    editor.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  assert.equal(editor.getAttribute("aria-invalid"), "false");
  assert.equal(row?.hasAttribute("data-compact"), false);
  assert.equal(editor.getAttribute("rows"), "2");
  await click("选中所有可采用项");
  assert.equal(content(".rt-footer-status"), "已选 2 / 2 项");

  await click("采用 2 项并预览");
  assert.deepEqual(applied, {
    fields,
    candidates: fields.map(field => ({ id: field.id, en: field.labelEn === "Headline" ? "Software Engineer\nPlatform team" : "Li Ming" })),
  });
  assert.equal(closed, 1);
});

test("require newly generated drafts after editing and undoing even when the source text matches again", async () => {
  let editRevision = 3;
  let applied = 0;
  let closed = 0;
  let sends = 0;
  const drafts = fields.map((field, index) => ({
    id: String(index + 1),
    en: field.labelEn === "Headline" ? "Software Engineer" : "Li Ming",
  }));
  await mount({
    ...defaultFreeChatTaskClient,
    send: async () => {
      sends++;
      return { id: "fixture-reply", role: "assistant", content: JSON.stringify(drafts) };
    },
  }, () => { applied++; }, () => { closed++; }, () => editRevision);

  await click("生成英文候选");
  // The App advances this generation on both edit and undo, even with the same final fields.
  editRevision += 2;
  await click("采用 2 项并预览");
  assert.equal(applied, 0);
  assert.equal(closed, 0);
  assert.equal(sends, 1);
  assert.match(content("[role=alert]"), /请按当前版本重新生成/);

  await click("生成英文候选");
  await click("采用 2 项并预览");
  assert.equal(sends, 2);
  assert.equal(applied, 1);
  assert.equal(closed, 1);
});
