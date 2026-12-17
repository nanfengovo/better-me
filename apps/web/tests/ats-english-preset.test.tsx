import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";

const cssHooks = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});
import {
  careerTaskSourceFingerprint,
  createCareerTaskResume,
  createDefaultResumeView,
  createDemoFactBase,
  projectResume,
  type ResumeView,
} from "@better-me/core";
import { createInitialDocument, type BetterMeDocument } from "@better-me/storage";

const dom = new Window({ url: "http://ats-preset-fixture.invalid" });
const React = await import("react");
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const {
  activateAtsEnglishPreset,
  createMemoryPresetStore,
  deactivateAtsEnglishPreset,
  toggleAtsEnglishPreset,
} = await import("../src/lib/ats-english-preset");
const { ResumeStudioHeader } = await import("../src/components/resume/ResumeStudioHeader");
const { ResumeDesignPanel } = await import("../src/components/ResumeDesignPanel");
const { ResumePreview } = await import("../src/components/ResumePreview");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");

let root: ReturnType<typeof createRoot> | undefined;
function headerProps(doc: BetterMeDocument, activeResume: ResumeView): Parameters<typeof ResumeStudioHeader>[0] {
  return {
    t: zh => zh,
    doc,
    activeResume,
    visibleFacts: doc.factBase,
    issues: [],
    issueNavigation: null,
    matchReadinessReason: undefined,
    autoSaveSettings: { enabled: true, trigger: "idle", delayMs: 1000, historyIntervalMs: 300000 },
    setAutoSaveSettings: () => {},
    autoSavePreferenceError: undefined,
    status: { kind: "saved", message: "已保存", hasPendingChanges: false },
    focused: false,
    setFocused: () => {},
    llmConfig: { provider: "openai-compatible", apiKey: "", baseUrl: "", model: "deepseek-chat", temperature: 0.3 },
    isMenuOpen: false,
    setIsMenuOpen: () => {},
    onSelectResumeView: () => {},
    onUpdateResume: () => {},
    onEditDocument: () => {},
    onFlush: () => {},
    onNavigateToIssue: () => {},
    onConfirmMetric: () => {},
    onConfirmAllMetrics: () => {},
    onSetResumeLocale: () => {},
    onOpenResumeDiscovery: () => {},
    onOpenJobSearch: () => {},
    onOpenBackgroundWatch: () => {},
    onOpenSkillAtlas: () => {},
    onOpenInventory: () => {},
    onOpenTranslation: () => {},
    onOpenAtsDiagnostics: () => {},
    onOpenHistory: () => {},
    onOpenImportModal: () => {},
    onRefreshJobRecommendations: () => {},
    onExportBackup: () => {},
    onExportJsonResume: () => {},
    onExportInteractivePortfolio: () => {},
    onTriggerRestoreFile: () => {},
    onDeleteResumeView: () => {},
    onResetDemo: () => {},
    onSetPage: () => {},
  };
}

async function flush(action: () => void = () => {}) {
  await act(async () => {
    action();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
});

after(async () => {
  cssHooks.deregister();
  await dom.happyDOM.close();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("toggleAtsEnglishPreset sets en-ats mode and restores previous locale, template, and photo visibility", () => {
  const store = createMemoryPresetStore();
  const base = createDemoFactBase("2026-11-28T00:00:00.000Z");
  const initial: ResumeView = {
    ...createDefaultResumeView(base, "2026-11-28T00:00:00.000Z"),
    locale: "zh",
    templateId: "editorial",
    profileVisibility: { education: false, photo: true },
  };

  const active = activateAtsEnglishPreset(initial, store, "2026-11-28T00:01:00.000Z");
  assert.equal(active.resumePreset, "ats-en");
  assert.equal(active.locale, "en");
  assert.equal(active.templateId, "en-ats");
  assert.equal(active.profileVisibility?.photo, false);
  assert.equal(active.profileVisibility?.education, false);

  const restored = deactivateAtsEnglishPreset(active, store, "2026-11-28T00:02:00.000Z");
  assert.equal(restored.resumePreset, "default");
  assert.equal(restored.locale, "zh");
  assert.equal(restored.templateId, "editorial");
  assert.equal(restored.profileVisibility?.photo, true);
  assert.equal(restored.profileVisibility?.education, false);

  const unkeyed: ResumeView = {
    ...createDefaultResumeView(base),
    id: "resume-unkeyed",
    locale: "zh",
    templateId: "sidebar",
    profileVisibility: undefined,
  };
  const activeUnkeyed = toggleAtsEnglishPreset(unkeyed, store);
  assert.equal(activeUnkeyed.profileVisibility?.photo, false);
  const restoredUnkeyed = toggleAtsEnglishPreset(activeUnkeyed, store);
  assert.equal(restoredUnkeyed.locale, "zh");
  assert.equal(restoredUnkeyed.templateId, "sidebar");
  assert.equal(restoredUnkeyed.profileVisibility, undefined);
});

test("ResumeStudioHeader exposes import and labels only views with sample content", async () => {
  const doc = createInitialDocument();
  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  root = createRoot(host);
  const triggers: string[] = [];
  function Harness({ reason }: { reason: string | null }) {
    const [menu, setMenu] = React.useState(false);
    return h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(ResumeStudioHeader, {
      ...headerProps(doc, doc.resumeViews[0]!),
      matchReadinessReason: reason,
      isMenuOpen: menu,
      setIsMenuOpen: setMenu,
      onOpenImportModal: () => {
        const trigger = dom.document.activeElement;
        triggers.push(trigger?.getAttribute("aria-label") ?? trigger?.textContent?.trim() ?? "");
      },
    }));
  }
  const render = (reason: string | null) => flush(() => root!.render(h(Harness, { reason })));
  await render("demo");
  const direct = [...host.querySelectorAll<HTMLButtonElement>('.document-title-row [aria-haspopup="dialog"]')]
    .find(button => button.textContent?.trim() === "导入简历");
  assert.equal(direct?.textContent?.trim(), "导入简历");
  assert.match(host.textContent!, /含示例内容/);
  await flush(() => direct!.click());
  assert.deepEqual(triggers, ["导入简历"]);
  await render("mixed-demo");
  assert.match(host.textContent!, /含示例内容/);
  await render(null);
  assert.doesNotMatch(host.textContent!, /含示例内容/);
  const more = host.querySelector<HTMLButtonElement>('[aria-label="更多简历操作"]')!;
  await flush(() => more.click());
  const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(button => button.textContent?.trim() === "导入简历")!;
  await flush(() => { item.focus(); item.click(); });
  assert.deepEqual(triggers, ["导入简历", "更多简历操作"], "the dialog must remember a permanent trigger");
  assert.equal(more.getAttribute("aria-expanded"), "false");
});

test("a manual job edition offers the sole general resume without guessing its source", async () => {
  const { openJobDraft, addResumeView } = await import("../src/lib/resume-views");
  const general = createInitialDocument();
  const job = { id: "sample-job", company: "示例工坊", title: "测试岗" };
  const doc = openJobDraft(general, job);
  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  root = createRoot(host);
  let selected = "";
  const render = (current: BetterMeDocument) => flush(() => root!.render(h(
    UiPreferencesProvider,
    { initialPreferences: { locale: "zh", theme: "light" } },
    h(ResumeStudioHeader, {
      ...headerProps(current, current.resumeViews.find(view => view.id === current.activeResumeId)!),
      onSelectResumeView: id => { selected = id; },
    }),
  )));
  await render(doc);
  const back = [...host.querySelectorAll("button")].find(button => button.textContent?.trim() === "切回通用版");
  assert.ok(back);
  assert.doesNotMatch(host.textContent!, /返回原稿|导入简历/);
  await flush(() => back.click());
  assert.equal(selected, general.activeResumeId);
  await render(openJobDraft(addResumeView(general), job));
  assert.doesNotMatch(host.textContent!, /切回通用版|返回原稿/);
});

test("ResumeStudioHeader and ResumeDesignPanel share one-click EN ATS preset toggle and restore", async () => {
  const doc = createInitialDocument();
  doc.resumeViews[0] = {
    ...doc.resumeViews[0]!,
    locale: "zh",
    templateId: "clean-modern",
    profileVisibility: { education: false, photo: true },
  };
  let latestView = doc.resumeViews[0]!;

  function Harness() {
    const [view, setView] = React.useState(latestView);
    const update = (next: ResumeView) => {
      latestView = next;
      setView(next);
    };
    return h(
      UiPreferencesProvider,
      { initialPreferences: { locale: "zh", theme: "light" } },
      h(ResumeStudioHeader, {
        ...headerProps({ ...doc, resumeViews: [view] }, view),
        onUpdateResume: update,
        onSetResumeLocale: locale => update({ ...view, locale }),
      }),
      h(ResumeDesignPanel, { view, factBase: doc.factBase, onChange: update }),
    );
  }

  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() => root!.render(h(Harness)));

  const headerBtn = host.querySelector<HTMLButtonElement>('.studio-document-bar [data-preset-toggle="ats-en"]');
  const designBtn = host.querySelector<HTMLButtonElement>('.resume-design-panel [data-preset-toggle="ats-en"]');
  assert.ok(headerBtn);
  assert.ok(designBtn);
  assert.equal(headerBtn.getAttribute("aria-pressed"), "false");
  assert.equal(designBtn.getAttribute("aria-pressed"), "false");

  // Activate from header
  await flush(() => headerBtn.click());
  assert.equal(latestView.resumePreset, "ats-en");
  assert.equal(latestView.locale, "en");
  assert.equal(latestView.templateId, "en-ats");
  assert.equal(latestView.profileVisibility?.photo, false);
  assert.equal(headerBtn.getAttribute("aria-pressed"), "true");
  assert.equal(designBtn.getAttribute("aria-pressed"), "true");

  // Deactivate from design panel -> restores original view settings
  await flush(() => designBtn.click());
  assert.equal(latestView.resumePreset, "default");
  assert.equal(latestView.locale, "zh");
  assert.equal(latestView.templateId, "clean-modern");
  assert.equal(latestView.profileVisibility?.photo, true);
});

test("a saved job edition can return to its exact source and keeps both resumes", async () => {
  const doc = createInitialDocument();
  doc.factBase.profile.headline = { zh: "原稿标题" };
  const source = doc.resumeViews[0]!;
  doc.resumeViews.unshift({ ...source, id: "another-resume-with-same-name" });
  const saved = await createCareerTaskResume(doc, {
    taskId: "header-source-return",
    sourceResumeId: source.id,
    sourceFingerprint: await careerTaskSourceFingerprint(doc, source.id),
    name: "合成岗位版",
    job: { id: "synthetic-posting", company: "合成公司", title: "合成岗位" },
    patches: [{
      targetRef: { kind: "profile_headline", locale: "zh" },
      originalText: "原稿标题",
      proposedText: "岗位版标题",
      evidenceIds: ["synthetic-evidence"],
    }],
  });
  let latest = saved.document;
  function Harness({ initial }: { initial: BetterMeDocument }) {
    const [current, setCurrent] = React.useState(initial);
    const active = current.resumeViews.find(view => view.id === current.activeResumeId)!;
    return h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(ResumeStudioHeader, {
      ...headerProps(current, active),
      onSelectResumeView: id => {
        latest = { ...current, activeResumeId: id };
        setCurrent(latest);
      },
    }));
  }
  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() => root!.render(h(Harness, { key: "complete", initial: saved.document })));
  const action = () => [...host.querySelectorAll("button")].find(button => button.textContent?.trim() === "返回原稿");
  const back = action();
  assert.ok(back);
  await flush(() => back.click());
  assert.equal(latest.activeResumeId, source.id);
  assert.equal(latest.resumeViews, saved.document.resumeViews);
  assert.equal(latest.factBase, doc.factBase);
  assert.equal(action(), undefined);

  const withoutSource = { ...saved.document, resumeViews: saved.document.resumeViews.filter(view => view.id !== source.id) };
  await flush(() => root!.render(h(Harness, { key: "missing", initial: withoutSource })));
  assert.equal(action(), undefined);
});

test("ResumePreview shows ATS checklist and translation trigger when EN translations are missing, and keeps en-ats text selectable", async () => {
  const base = createDemoFactBase("2026-11-28T00:00:00.000Z");
  base.profile.displayName = { zh: "测试候选人" }; // Missing English translation
  const view: ResumeView = {
    ...createDefaultResumeView(base),
    resumePreset: "ats-en",
    locale: "en",
    templateId: "en-ats",
    profileVisibility: { education: false, photo: false },
  };
  const projected = projectResume(base, view);
  let translationOpened = 0;

  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(ResumePreview, {
          resume: projected,
          view,
          factBase: base,
          onOpenTranslation: () => {
            translationOpened += 1;
          },
        }),
      ),
    ),
  );

  const checklist = host.querySelector(".bm-ats-checklist");
  assert.ok(checklist);
  assert.ok(checklist.classList.contains("no-print"), "checklist must stay non-printable");
  assert.equal(host.querySelector('[data-checklist-id="jd-keywords"]'), null);
  assert.equal(
    host.querySelector('[data-checklist-id="english-coverage"]')?.getAttribute("data-status"),
    "warn",
  );

  const translateBtn = host.querySelector<HTMLButtonElement>('[data-ats-translate-trigger="true"]');
  assert.ok(translateBtn, "should surface translation prompt button when English is missing");
  await flush(() => translateBtn.click());
  assert.equal(translationOpened, 1);

  // When JD text is provided, jd-keywords item appears; and en-ats print sheet keeps selectable DOM text without images
  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(ResumePreview, {
          resume: projected,
          view,
          factBase: base,
          targetJdText: "Requires TypeScript, React, Node.js, PostgreSQL",
          onOpenTranslation: () => {
            translationOpened += 1;
          },
        }),
      ),
    ),
  );

  assert.ok(host.querySelector('[data-checklist-id="jd-keywords"]'));
  const sheet = host.querySelector(".resume-sheet.resume-template-en-ats");
  assert.ok(sheet);
  assert.equal(sheet.querySelector("img"), null);
  assert.match(sheet.textContent ?? "", /测试候选人/);
});
