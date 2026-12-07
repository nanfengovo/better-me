import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { createInitialDocument } from "@better-me/storage";
import {
  formatWritingSourceLabel,
  inspectWriting,
  localizeWritingIssue,
  newWritingNote,
  parseWritingReply,
  saveWritingSession,
  writingMessages,
  type WritingSource,
} from "../src/lib/resume-copilot";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const dom = new Window({ url: "http://locale-tabs-fixture.invalid" });
dom.HTMLElement.prototype.getBoundingClientRect = function () {
  return { top: 0, left: 0, right: 320, bottom: 400, width: 320, height: 400, x: 0, y: 0, toJSON() {} } as unknown as ReturnType<typeof dom.HTMLElement.prototype.getBoundingClientRect>;
};
const React = await import("react");
const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
function flushFrames() {
  const pending = [...frames.values()];
  frames.clear();
  for (const frame of pending) frame(0);
}
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  HTMLInputElement: dom.HTMLInputElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  ResizeObserver: dom.ResizeObserver,
  MutationObserver: dom.MutationObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: (cb: FrameRequestCallback) => { frames.set(++frameId, cb); return frameId; },
  cancelAnimationFrame: (id: number) => { frames.delete(id); },
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { act, createElement: h } = React;
const { createRoot } = await import("react-dom/client");
const { ResizableWorkspace } = await import("../src/components/ResizableWorkspace");
const { FactEditor } = await import("../src/components/FactEditor");
const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog");
const { ResumeWritingCopilot } = await import("../src/components/ResumeWritingCopilot");
const { UiPreferencesProvider, UI_PREFERENCES_KEY } = await import("../src/lib/ui-preferences");
const { BetterMeAgentProvider } = await import("../src/lib/betterme-agent/react");
const { createMemoryAgentRepository } = await import("../src/lib/betterme-agent/storage");

let root: ReturnType<typeof createRoot> | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
});

after(() => {
  dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("ResizableWorkspace renders compact icon segmented tabs and desktop CSS does not leak mobile 44px button height", async () => {
  const writingCss = readFileSync(new URL("../src/components/writing-workspace.css", import.meta.url), "utf8");
  const responsiveCss = readFileSync(new URL("../src/components/responsive-workspace.css", import.meta.url), "utf8");

  assert.match(writingCss, /\.workspace-view-tabs\{[^}]*justify-self:start;display:inline-flex/);
  assert.match(writingCss, /\.workspace-view-tabs button\{[^}]*min-height:28px/);
  assert.doesNotMatch(writingCss, /transition\s*:\s*all\b/);

  const beforeMobile = responsiveCss.split("@media screen and (max-width: 940px)")[0] ?? "";
  const insideMobile = responsiveCss.split("@media screen and (max-width: 940px)")[1] ?? "";
  assert.doesNotMatch(beforeMobile, /\.workspace-view-tabs/, "desktop compact-chrome block must not override .workspace-view-tabs height");
  assert.match(insideMobile, /\.workspace-view-tabs button\s*\{[^}]*min-height:\s*44px/, "mobile viewport keeps 44px touch target");

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await act(async () => {
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(
          ResizableWorkspace,
          null,
          h("div", { id: "resume-editor-panel" }, "Editor"),
          h("div", { id: "resume-preview-panel" }, "Preview"),
        ),
      ),
    );
  });

  const tabs = [...dom.document.querySelectorAll<HTMLButtonElement>(".workspace-view-tabs button[role='tab']")];
  assert.equal(tabs.length, 2);
  assert.equal(tabs[0]?.textContent?.includes("编辑简历"), true);
  assert.equal(tabs[1]?.textContent?.includes("预览简历"), true);
  assert.equal(tabs[0]?.querySelectorAll("svg").length, 1);
  assert.equal(tabs[1]?.querySelectorAll("svg").length, 1);
});

test("FactEditor follows resumeLocale changes between zh and en while preserving explicit bilingual selection", async () => {
  const doc = createInitialDocument();
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  const observedModes: Array<"zh" | "en" | "bilingual"> = [];

  const renderWithLocale = async (resumeLocale: "zh" | "en") => {
    await act(async () => {
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(
            ConfirmationProvider,
            null,
            h(FactEditor, {
              factBase: doc.factBase,
              onChange: () => {},
              resumeLocale,
              onViewModeChange: mode => { observedModes.push(mode); },
            }),
          ),
        ),
      );
    });
  };

  await renderWithLocale("en");
  assert.equal(observedModes.at(-1), "en", "FactEditor should initialize to English when resumeLocale starts in en");

  await renderWithLocale("zh");
  assert.equal(observedModes.at(-1), "zh", "FactEditor should sync to zh when resumeLocale switches to zh");

  const langTrigger = dom.document.querySelector<HTMLButtonElement>(".editor-language-select")!;
  assert.ok(langTrigger, "editing language SelectMenu should be present");
  await act(async () => { langTrigger.click(); });
  const bilingualOption = [...dom.document.querySelectorAll<HTMLElement>('[role="option"], [role="menuitemradio"], button')].find(el =>
    el.textContent?.includes("中英双语"),
  );
  assert.ok(bilingualOption, "bilingual option should be present");
  await act(async () => { bilingualOption.click(); });
  assert.equal(observedModes.at(-1), "bilingual");

  await renderWithLocale("en");
  assert.equal(observedModes.at(-1), "bilingual", "manual bilingual mode must not be clobbered when resumeLocale toggles");
});

test("ResumeWritingCopilot scopes checks/notes by locale, localizes persisted English titles in Chinese UI, and pins model prompts to target field locale", async () => {
  dom.localStorage.setItem(UI_PREFERENCES_KEY, JSON.stringify({ locale: "zh", theme: "light" }));
  const zhSource: WritingSource = {
    targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-1", locale: "zh" },
    text: "负责系统开发，大幅提升系统稳定性",
    label: "星云智造 · 要点 1",
  };
  const enSource: WritingSource = {
    targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-1", locale: "en" },
    text: "Contributed to backend platform services, improving system efficiency.",
    label: "Nebula Systems · 要点 1",
  };

  // Seed legacy persisted session where an English note saved the old English diagnostic title under Chinese UI.
  const enIssue = inspectWriting(enSource, [zhSource, enSource], "en")!;
  assert.equal(enIssue.kind, "mechanism");
  assert.equal(enIssue.title, "Show what changed, not just the benefit");

  const localizedZh = localizeWritingIssue(enIssue, "zh");
  assert.equal(localizedZh.title, "把笼统效果换成可核对的动作");
  assert.equal(formatWritingSourceLabel("星云智造 · 要点 2", "en"), "星云智造 · Point 2");
  assert.equal(formatWritingSourceLabel("Nebula Systems · Point 2", "zh"), "Nebula Systems · 要点 2");

  const enMsgs = writingMessages(enSource, "我在中文里补充了一段真实实现说明");
  assert.match(enMsgs[0]!.content, /目标字段语言为英文（en）/);
  assert.deepEqual(JSON.parse(enMsgs[1]!.content), {
    originalText: enSource.text,
    confirmedSupplement: "我在中文里补充了一段真实实现说明",
  });

  saveWritingSession(dom.localStorage as unknown as Storage, "betterme.writing.v1:scope-test", {
    version: 1,
    mode: "quiet",
    notes: [newWritingNote(enSource, enIssue)],
  });

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await act(async () => {
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(
          BetterMeAgentProvider,
          { repository: createMemoryAgentRepository(), workspaceKey: "scope-test" },
          h(
            ResumeWritingCopilot,
            {
              sessionKey: "scope-test",
              sources: [zhSource, enSource],
              resumeLocale: "zh",
              editorLocaleMode: "zh",
              config: { provider: "ollama", model: "synthetic", baseUrl: "http://fixture.invalid/v1", apiKey: "", temperature: 0 },
              active: true,
              onApply: async () => ({ ok: true, message: "ok" }),
              onFocus: () => {},
            },
            h("div", null, "Preview"),
          ),
        ),
      ),
    );
  });

  // In Chinese scope, only zhSource should be checked, without pulling enSource into active notes.
  const checkBtn = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("检查当前简历"))!;
  await act(async () => { checkBtn.click(); });

  assert.match(dom.document.querySelector(".writing-count")?.textContent ?? "", /1 条待完善/);
  assert.equal(dom.document.querySelector(".writing-note .writing-lang-badge")?.textContent?.trim(), "中");
  assert.equal(dom.document.querySelector(".writing-locale-scope-count")?.textContent?.trim(), "1", "opposite-locale note count stays visible as badge without polluting active scope");

  // Switching to English scope reveals the persisted English note with localized Chinese diagnostic heading & [EN] badge.
  const enScopeBtn = dom.document.querySelector<HTMLButtonElement>('[data-locale-scope="en"]')!;
  await act(async () => {
    enScopeBtn.click();
  });
  await act(async () => {
    flushFrames();
  });

  assert.match(dom.document.querySelector(".writing-count")?.textContent ?? "", /1 条待完善/);
  assert.equal(dom.document.querySelector(".writing-note .writing-lang-badge")?.textContent?.trim(), "EN");
  assert.equal(dom.document.querySelector(".writing-note h3")?.textContent?.trim(), "把笼统效果换成可核对的动作");
  assert.match(dom.document.querySelector(".writing-source-location")?.textContent ?? "", /当前为英文字段批注/);
});

test("showResumePreview and Locate in preview unhide single-pane preview, scroll + highlight the anchor, and still report truly missing anchors", async () => {
  dom.localStorage.setItem(UI_PREFERENCES_KEY, JSON.stringify({ locale: "zh", theme: "light" }));
  const { showResumePreview } = await import("../src/lib/agent-navigation");
  const { SHOW_RESUME_PREVIEW_EVENT } = await import("../src/lib/agent-navigation");

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  // 1) ResizableWorkspace in single-pane mode responds to showResumePreview()
  const prevWidthDesc = Object.getOwnPropertyDescriptor(dom.window, "innerWidth");
  Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: 560 });
  try {
    await act(async () => {
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(
            ResizableWorkspace,
            null,
            h("div", { id: "resume-editor-panel" }, "Editor"),
            h("div", { id: "resume-preview-panel" }, "Preview"),
          ),
        ),
      );
    });
    assert.equal(dom.document.querySelector<HTMLElement>("#resume-preview-panel")?.hidden, true);
    await act(async () => { showResumePreview(); });
    assert.equal(dom.document.querySelector<HTMLElement>("#resume-preview-panel")?.hidden, false);
  } finally {
    if (prevWidthDesc) Object.defineProperty(dom.window, "innerWidth", prevWidthDesc);
    else Reflect.deleteProperty(dom.window, "innerWidth");
  }

  // 2) ResumeWritingCopilot locates anchor even if preview panel becomes visible asynchronously on a follow-up frame
  let previewVisible = false;
  let canvasHeightReads = 0;
  const onShowPreview = () => { previewVisible = true; };
  dom.window.addEventListener(SHOW_RESUME_PREVIEW_EVENT, onShowPreview);

  try {
    await act(async () => {
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(
            BetterMeAgentProvider,
            { repository: createMemoryAgentRepository(), workspaceKey: "locate-retry-test" },
            h(
              ResumeWritingCopilot,
              {
                sessionKey: "locate-retry-test",
                sources: [],
                editorialFindings: [
                  { kind: "full-stack", title: "Full stack check", advice: "Check details", previewAnchor: "profile:traits" },
                  { kind: "ai-evidence", title: "Missing check", advice: "Missing anchor", previewAnchor: "experience:missing" },
                ],
                config: { provider: "ollama", model: "synthetic", baseUrl: "http://fixture.invalid/v1", apiKey: "", temperature: 0 },
                active: true,
                onApply: async () => ({ ok: true, message: "ok" }),
                onFocus: () => {},
              },
              h(
                "div",
                { className: "resume-preview-canvas" },
                h("div", { "data-preview-anchor": "profile:traits" }, "Key Competencies"),
              ),
            ),
          ),
        ),
      );
    });

    await act(async () => {
      dom.document.querySelector<HTMLButtonElement>('[data-agent-guide="writing-check"]')!.click();
    });

    const canvas = dom.document.querySelector<HTMLElement>(".resume-preview-canvas")!;
    const anchor = canvas.querySelector<HTMLElement>('[data-preview-anchor="profile:traits"]')!;
    Object.defineProperty(canvas, "clientHeight", {
      configurable: true,
      get() {
        canvasHeightReads += 1;
        // First rAF simulates DOM before layout commit (0px height); second rAF sees mounted visible height (220px).
        return previewVisible && canvasHeightReads >= 2 ? 220 : 0;
      },
    });
    Object.defineProperty(canvas, "scrollHeight", { configurable: true, value: 900 });
    anchor.getBoundingClientRect = () => ({ top: 560, bottom: 620, left: 0, right: 320, width: 320, height: 60, x: 0, y: 560, toJSON() {} }) as unknown as ReturnType<typeof anchor.getBoundingClientRect>;

    const locateButtons = [...dom.document.querySelectorAll<HTMLButtonElement>('[data-edition-review] button')];
    assert.equal(locateButtons.length, 2);

    await act(async () => {
      locateButtons[0]!.click();
      flushFrames();
      flushFrames();
    });

    assert.equal(previewVisible, true);
    assert.ok(canvas.scrollTop > 350, "canvas should scroll to the revealed preview anchor after retry");
    assert.equal(anchor.dataset.editorialLocated, "true");
    assert.equal(dom.document.querySelector(".writing-status .writing-message")?.textContent ?? "", "");

    // Genuinely missing anchor still emits the not-found explanation after retries exhaust.
    await act(async () => {
      locateButtons[1]!.click();
      flushFrames();
      flushFrames();
    });
    assert.match(dom.document.querySelector(".writing-status .writing-message")?.textContent ?? "", /本版预览中找不到这个位置/);
  } finally {
    dom.window.removeEventListener(SHOW_RESUME_PREVIEW_EVENT, onShowPreview);
  }
});

function renderCopilot(sessionKey: string, props: Record<string, unknown>, preview: ReturnType<typeof h> = h("div", null, "Preview")) {
  return act(async () => {
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(
          BetterMeAgentProvider,
          { repository: createMemoryAgentRepository(), workspaceKey: sessionKey },
          h(
            ResumeWritingCopilot,
            {
              sessionKey,
              sources: [],
              config: { provider: "ollama", model: "synthetic", baseUrl: "http://fixture.invalid/v1", apiKey: "", temperature: 0 },
              active: true,
              onApply: async () => ({ ok: true, message: "ok" }),
              onFocus: () => {},
              ...props,
            },
            preview,
          ),
        ),
      ),
    );
  });
}

test("ResumeWritingCopilot in EN scope with no English fields explains instead of checking Chinese fields", async () => {
  dom.localStorage.setItem(UI_PREFERENCES_KEY, JSON.stringify({ locale: "zh", theme: "light" }));
  const zhSource: WritingSource = {
    targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-1", locale: "zh" },
    text: "负责系统开发，大幅提升系统稳定性",
    label: "星云智造 · 要点 1",
  };
  assert.ok(inspectWriting(zhSource, [zhSource], "zh"), "fixture must produce an issue if it were checked");

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await renderCopilot("empty-en-scope", { sources: [zhSource], resumeLocale: "en", editorLocaleMode: "en" });

  assert.equal(dom.document.querySelector('[data-locale-scope="en"]')?.getAttribute("aria-pressed"), "true");
  await act(async () => { dom.document.querySelector<HTMLButtonElement>('[data-agent-guide="writing-check"]')!.click(); });

  assert.match(dom.document.querySelector(".writing-count")?.textContent ?? "", /0 条待完善/);
  assert.equal(dom.document.querySelector(".writing-note"), null, "Chinese fields must not be checked under EN scope");
  assert.equal(dom.document.querySelector(".writing-locale-scope-count"), null, "no hidden Chinese notes were created either");
  assert.match(dom.document.querySelector(".writing-message[role='status']")?.textContent ?? "", /英文简历还没有可检查的内容/);
});

test("Reopening a field whose open note lives in the other locale switches scope to reveal it", async () => {
  dom.localStorage.setItem(UI_PREFERENCES_KEY, JSON.stringify({ locale: "zh", theme: "light" }));
  const zhSource: WritingSource = {
    targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-1", locale: "zh" },
    text: "负责后端服务开发",
    label: "星云智造 · 要点 1",
  };
  const enSource: WritingSource = {
    targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-2", locale: "en" },
    text: "Contributed to backend platform services, improving system efficiency.",
    label: "Nebula Systems · Point 1",
  };
  const enIssue = inspectWriting(enSource, [enSource], "en")!;
  const enNote = newWritingNote(enSource, enIssue);
  saveWritingSession(dom.localStorage as unknown as Storage, "betterme.writing.v1:reopen-scope", { version: 1, mode: "quiet", notes: [enNote] });

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await renderCopilot(
    "reopen-scope",
    { sources: [zhSource, enSource], resumeLocale: "zh", editorLocaleMode: "zh" },
    h("div", { className: "resume-preview-canvas" }, h("p", { "data-preview-anchor": "claim:claim-2" }, enSource.text)),
  );
  assert.equal(dom.document.querySelector('[data-locale-scope="zh"]')?.getAttribute("aria-pressed"), "true");

  // Clicking the English line in the preview selects it without changing scope.
  const anchor = dom.document.querySelector<HTMLElement>('[data-preview-anchor="claim:claim-2"]')!;
  await act(async () => { anchor.dispatchEvent(new dom.MouseEvent("mouseup", { bubbles: true })); });
  const reopen = [...dom.document.querySelectorAll<HTMLButtonElement>(".writing-toolbar button")].find(b => b.textContent?.includes("打开/补充批注"));
  assert.ok(reopen, "reopen button is offered for the selected English field");

  await act(async () => { reopen.click(); flushFrames(); });
  assert.equal(dom.document.querySelector('[data-locale-scope="en"]')?.getAttribute("aria-pressed"), "true", "scope follows the existing English note");
  assert.equal(dom.document.querySelector(".writing-note .writing-lang-badge")?.textContent?.trim(), "EN");
  const stored = JSON.parse(dom.localStorage.getItem("betterme.writing.v1:reopen-scope") ?? "{}") as { notes?: { id: string; state: string }[] };
  assert.deepEqual(stored.notes?.filter(n => n.state === "open").map(n => n.id), [enNote.id], "reuses the existing note instead of creating a duplicate");
});

test("parseWritingReply drops candidates written in the wrong language for the target field", () => {
  const reply = (proposedText: string, evidence: string) => JSON.stringify({ questions: [], rationale: "ok", evidenceQuotes: [evidence], proposedText });
  const enSource: WritingSource = {
    targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-1", locale: "en" },
    text: "Built distributed backend services.",
    label: "Nebula Systems · Point 1",
  };
  const zhSource: WritingSource = {
    targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-1", locale: "zh" },
    text: "负责后端服务开发",
    label: "星云智造 · 要点 1",
  };

  const mixed = parseWritingReply(reply("Built distributed backend services for 调度系统.", "Built distributed backend services"), enSource, "我负责调度系统的后端");
  assert.equal(mixed.proposedText, undefined);
  assert.match(mixed.rationale, /英文简历字段不能包含中文/);

  const leaked = parseWritingReply(reply("Developed backend services for the scheduling platform.", "负责后端服务开发"), zhSource, "我负责调度平台的后端");
  assert.equal(leaked.proposedText, undefined);
  assert.match(leaked.rationale, /中文字段的候选是整句英文/);

  // Chinese prose with retained technical terms and pure tech-stack lists are not locale mismatches.
  const techTerms = parseWritingReply(reply("负责 TypeScript Node.js 后端服务开发", "负责后端服务开发"), zhSource, "使用 TypeScript Node.js");
  assert.doesNotMatch(techTerms.rationale, /中文字段的候选是整句英文/);

  const techList = parseWritingReply(reply("TypeScript / Node.js / Go / React / PostgreSQL / Docker", "负责后端服务开发"), zhSource, "技术栈 TypeScript Node.js Go React PostgreSQL Docker");
  assert.doesNotMatch(techList.rationale, /中文字段的候选是整句英文/);
});

test("writing-source-location renders explicit CTA, spotlights located editor field, and flips to Located feedback", async () => {
  dom.localStorage.setItem(UI_PREFERENCES_KEY, JSON.stringify({ locale: "zh", theme: "light" }));
  const zhSource: WritingSource = {
    targetRef: { kind: "claim_text", experienceId: "exp-1", claimId: "claim-locate", locale: "zh" },
    text: "负责后端服务开发，参与系统维护。",
    label: "星云智造 · 要点 1",
  };
  const { writingTargetKey } = await import("../src/lib/resume-copilot");
  const { SHOW_RESUME_EDITOR_EVENT } = await import("../src/lib/agent-navigation");
  let editorRevealCount = 0;
  const onShowEditor = () => { editorRevealCount += 1; };
  dom.window.addEventListener(SHOW_RESUME_EDITOR_EVENT, onShowEditor);

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  try {
    await renderCopilot(
      "locate-ux-test",
      { sources: [zhSource], resumeLocale: "zh", editorLocaleMode: "zh" },
      h(
        "div",
        { id: "resume-editor-panel" },
        h(
          "div",
          { "data-issue-field": "text-zh" },
          h("textarea", { "data-writing-key": writingTargetKey(zhSource.targetRef), defaultValue: zhSource.text }),
        ),
      ),
    );
    await act(async () => { dom.document.querySelector<HTMLButtonElement>('[data-agent-guide="writing-check"]')!.click(); });
    await act(async () => { flushFrames(); });

    const locateBar = dom.document.querySelector<HTMLButtonElement>(".writing-source-location");
    assert.ok(locateBar, "outside-preview locate action bar renders");
    assert.equal(locateBar.dataset.visibility, "unavailable");
    assert.match(locateBar.querySelector(".writing-source-location-text")?.textContent ?? "", /原文未在当前预览显示/);
    assert.match(locateBar.querySelector(".writing-source-location-cta")?.textContent ?? "", /定位编辑字段/);

    await act(async () => { locateBar.click(); flushFrames(); });
    assert.ok(editorRevealCount >= 1, "clicking Locate editor dispatches showResumeEditor");
    assert.equal(locateBar.dataset.located, "true", "button shows immediate Located confirmation state");
    assert.match(locateBar.querySelector(".writing-source-location-cta")?.textContent ?? "", /已定位/);

    const targetKey = writingTargetKey(zhSource.targetRef);
    const textarea = [...dom.document.querySelectorAll<HTMLTextAreaElement>("textarea[data-writing-key]")].find(
      el => el.dataset.writingKey === targetKey,
    )!;
    assert.equal(dom.document.activeElement, textarea, "target editor textarea receives focus");
    assert.equal(textarea.dataset.writingLocated, "true", "located textarea receives spotlight highlight attribute");
    assert.equal(textarea.closest<HTMLElement>("[data-issue-field]")?.dataset.writingLocated, "true", "field container also receives spotlight highlight");
  } finally {
    dom.window.removeEventListener(SHOW_RESUME_EDITOR_EVENT, onShowEditor);
  }
});
