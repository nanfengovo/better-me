import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import { projectedResumeToMarkdown, type ProjectedResume } from "@better-me/core";

const dom = new Window({ url: "http://resume-punctuation-test.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    return next(url, context);
  },
});

const { createRoot } = await import("react-dom/client");
const { ResumeTemplate, hasTerminalPunctuation } = await import("../src/components/ResumeTemplate");

const { h, act } = { h: React.createElement, act: React.act };
let root: ReturnType<typeof createRoot> | undefined;

async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
});

after(async () => {
  hooks.deregister();
  await dom.happyDOM.abort();
});

function makeResume(traits: string[]): ProjectedResume {
  return {
    locale: "en",
    templateId: "en-ats",
    sectionOrder: ["summary", "skills", "experience", "projects", "education"],
    sectionVisibility: { summary: true, skills: false, experience: false, projects: false, education: false },
    profile: {
      displayName: "Test Engineer",
      headline: "Full-Stack Engineer",
      links: [],
      targetRoles: [],
      traits,
    },
    skills: [],
    experiences: [],
  };
}

test("ResumeTemplate marks inline traits following sentence punctuation to prevent '.;' concatenation", async () => {
  assert.equal(hasTerminalPunctuation("Owning end-to-end delivery."), true);
  assert.equal(hasTerminalPunctuation("具备全栈交付经验。"), true);
  assert.equal(hasTerminalPunctuation("Full-Stack Delivery"), false);

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() =>
    root!.render(
      h(ResumeTemplate, {
        templateId: "en-ats",
        resume: makeResume([
          "3+ years of full-stack engineering.",
          "Experienced in modular architecture;",
          "Hands-on AI workflow delivery",
          "Additional keyword tag",
        ]),
      }),
    ),
  );

  const items = [...host.querySelectorAll<HTMLLIElement>('[data-section="summary"] .resume-keywords li')];
  assert.equal(items.length, 4);
  assert.equal(items[0]!.getAttribute("data-after-sentence"), null);
  assert.equal(items[1]!.getAttribute("data-after-sentence"), "true", "suppresses '; ' after sentence ending in '.'");
  assert.equal(items[2]!.getAttribute("data-after-sentence"), "true", "suppresses '; ' after sentence ending in ';'");
  assert.equal(items[3]!.getAttribute("data-after-sentence"), null, "keeps separator after short keyword phrase");
});

test("Inline-separator template CSS files suppress separator after sentence-terminated traits", () => {
  const webCompDir = path.resolve(process.cwd(), "apps/web/src/components");
  const paperCss = fs.readFileSync(path.join(webCompDir, "resume-paper.css"), "utf8");
  const billCss = fs.readFileSync(path.join(webCompDir, "templates/billryan-theme.css"), "utf8");
  const lpplCss = fs.readFileSync(path.join(webCompDir, "templates/lppl-community-themes.css"), "utf8");

  assert.match(paperCss, /\.resume-template-en-ats\s+\.resume-keywords\s+li\s*\+\s*li\[data-after-sentence="true"\]::before\s*\{\s*content:\s*" ";\s*\}/);
  assert.match(billCss, /\.resume-template-billryan\s+\.resume-keywords\s+li\s*\+\s*li\[data-after-sentence="true"\]::before\s*\{\s*content:\s*" ";\s*\}/);
  assert.match(lpplCss, /\.resume-template-community-resume-ng\s+\.resume-keywords\s+li\s*\+\s*li\[data-after-sentence="true"\]::before\s*\{\s*content:\s*" ";\s*\}/);
});

test("projectedResumeToMarkdown avoids joining sentence-terminated traits with ' · ' while keeping keywords inline", () => {
  const sentenceMd = projectedResumeToMarkdown(
    makeResume(["Owning end-to-end delivery.", "Modular backend design."]),
  );
  assert.doesNotMatch(sentenceMd, /\. · /);
  assert.match(sentenceMd, /Owning end-to-end delivery\.\n\nModular backend design\./);

  const keywordMd = projectedResumeToMarkdown(makeResume(["TypeScript", ".NET Core"]));
  assert.match(keywordMd, /TypeScript · \\?\.NET Core|TypeScript · \.NET Core/);
});

test("hasTerminalPunctuation treats closing quotes and parentheses after sentence punctuation as sentence-terminated", async () => {
  const core = await import("@better-me/core");
  assert.equal(core.hasTerminalPunctuation, hasTerminalPunctuation, "ResumeTemplate re-exports the shared core helper");
  assert.equal(hasTerminalPunctuation('Owned "end-to-end delivery."'), true);
  assert.equal(hasTerminalPunctuation('Owned delivery (see "Platform rollout.")'), true);
  assert.equal(hasTerminalPunctuation("负责“全栈交付。”"), true);
  assert.equal(hasTerminalPunctuation("负责全栈交付”。"), true);
  assert.equal(hasTerminalPunctuation("（独立负责。）"), true);
  assert.equal(hasTerminalPunctuation('Product "Atlas"'), false);
  assert.equal(hasTerminalPunctuation("Kubernetes (EKS)"), false);
});

test("newfuture-flex marks sentence-ended traits and its CSS drops the ', ' separator after them", async () => {
  const css = fs.readFileSync(path.resolve(process.cwd(), "apps/web/src/components/templates/newfuture-theme.css"), "utf8");
  for (const variant of ["flex", "block"]) {
    assert.match(css, new RegExp(`\\.resume-template-newfuture-${variant}\\s+\\.resume-keywords\\s+li\\[data-sentence-end="true"\\]:not\\(:last-child\\)::after[^{]*\\{\\s*content:\\s*" ";\\s*\\}`));
    assert.match(css, new RegExp(`\\.resume-template-newfuture-${variant}:lang\\(zh-CN\\)\\s+\\.resume-keywords\\s+li\\[data-sentence-end="true"\\]:not\\(:last-child\\)::after[^{]*\\{\\s*content:\\s*"";\\s*\\}`));
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() =>
    root!.render(
      h(ResumeTemplate, {
        templateId: "newfuture-flex",
        resume: { ...makeResume(['Owned "end-to-end delivery."', "负责全栈交付”。", "TypeScript", "React"]), templateId: "newfuture-flex" },
      }),
    ),
  );
  const items = [...host.querySelectorAll<HTMLLIElement>('[data-section="summary"] .resume-keywords li')];
  assert.deepEqual(items.map((item) => item.getAttribute("data-sentence-end")), ["true", "true", null, null]);
  assert.deepEqual(items.map((item) => item.getAttribute("data-after-sentence")), [null, "true", "true", null]);
});

test("projectedResumeToMarkdown recognizes quoted sentence endings", () => {
  const md = projectedResumeToMarkdown(makeResume(['Owned "end-to-end delivery."', "TypeScript"]));
  assert.doesNotMatch(md, /" · TypeScript/);
  assert.match(md, /delivery\."\n\nTypeScript/);
});
