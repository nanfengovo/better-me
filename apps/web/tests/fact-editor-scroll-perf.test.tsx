import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
const cssHook = registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import { createDemoFactBase, createDefaultResumeView, projectResume } from "@better-me/core";
import type { PreviewFollowTarget } from "../src/lib/preview-follow";

const dom = new Window({ url: "http://scroll-perf-fixture.invalid", width: 1280, height: 900 });
const React = await import("react");
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  HTMLInputElement: dom.HTMLInputElement,
  HTMLVideoElement: dom.HTMLVideoElement,
  Node: dom.Node,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog.tsx");
const { FactEditor } = await import("../src/components/FactEditor.tsx");
const { ResumePreview } = await import("../src/components/ResumePreview.tsx");
const { ResumeTemplatePicker } = await import("../src/components/ResumeTemplatePicker.tsx");
const { DesktopShell } = await import("../src/components/desktop/DesktopShell.tsx");

let root: ReturnType<typeof createRoot> | undefined;

async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  await dom.happyDOM.cancelAsync();
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
});

after(async () => {
  cssHook.deregister();
  await dom.happyDOM.cancelAsync();
  await dom.happyDOM.close();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

function extractRuleBodies(css: string, selectorPattern: RegExp): string[] {
  const bodies: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1]?.trim() ?? "";
    const body = match[2] ?? "";
    if (selectorPattern.test(selector)) {
      bodies.push(body);
    }
  }
  return bodies;
}

test("CSS compositor invariants keep .fact-editor-scroller opaque and native without paint-containment or sticky enter transforms", async () => {
  const [studioCss, resumeDesignCss, atelierCss] = await Promise.all([
    readFile(new URL("../src/components/studio-workbench.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/resume-design.css", import.meta.url), "utf8"),
    readFile(new URL("../src/atelier.css", import.meta.url), "utf8"),
  ]);

  // Zero wildcard transitions across all three stylesheets
  assert.doesNotMatch(studioCss, /transition\s*:\s*all\b/);
  assert.doesNotMatch(resumeDesignCss, /transition\s*:\s*all\b/);
  assert.doesNotMatch(atelierCss, /transition\s*:\s*all\b/);

  // 1. studio-workbench.css: .fact-editor-scroller has no non-opaque compositor layer / paint containment
  const studioScrollerBodies = extractRuleBodies(studioCss, /\.fact-editor-scroller\b/);
  assert.ok(studioScrollerBodies.length >= 2, "studio-workbench.css must define light and dark .fact-editor-scroller rules");
  for (const body of studioScrollerBodies) {
    assert.doesNotMatch(body, /\bcontain\s*:/);
    assert.doesNotMatch(body, /\btransform\s*:/);
    assert.doesNotMatch(body, /\bwill-change\s*:/);
    assert.doesNotMatch(body, /\bisolation\s*:\s*isolate\b/);
  }
  assert.match(studioScrollerBodies[0]!, /background-color\s*:\s*var\(--studio-pane,\s*var\(--ui-surface\)\)/);
  assert.match(studioScrollerBodies[0]!, /overflow-y\s*:\s*auto/);
  assert.match(studioScrollerBodies[0]!, /overflow-x\s*:\s*hidden/);
  assert.match(
    studioCss,
    /html\[data-theme="dark"\]\s+\.os-desktop\[data-studio=true\]\s+\.fact-editor\s+\.fact-editor-scroller\s*\{[^}]*background-color\s*:\s*var\(--ui-surface\)/,
  );
  // --studio-pane must mix two solid opaque tokens (never transparent)
  const paneMatch = studioCss.match(/--studio-pane\s*:\s*([^;]+);/);
  assert.ok(paneMatch, "--studio-pane token should exist in studio-workbench.css");
  assert.doesNotMatch(paneMatch[1]!, /\btransparent\b/);

  // 2. resume-design.css: .fact-editor-scroller is opaque in light & dark mode without paint containment
  const designScrollerBodies = extractRuleBodies(resumeDesignCss, /\.fact-editor-scroller\b/);
  assert.ok(designScrollerBodies.length >= 2, "resume-design.css must define light and dark .fact-editor-scroller rules");
  for (const body of designScrollerBodies) {
    assert.doesNotMatch(body, /\bcontain\s*:/);
    assert.doesNotMatch(body, /\btransform\s*:/);
    assert.doesNotMatch(body, /\bwill-change\s*:/);
    assert.doesNotMatch(body, /\bisolation\s*:\s*isolate\b/);
  }
  assert.match(designScrollerBodies[0]!, /background-color\s*:\s*var\(--ui-surface\)/);
  assert.match(designScrollerBodies[0]!, /overflow-y\s*:\s*auto/);
  assert.match(designScrollerBodies[0]!, /overflow-x\s*:\s*hidden/);
  assert.match(
    resumeDesignCss,
    /html\[data-theme="dark"\]\s+\.fact-editor\s+\.fact-editor-scroller\s*\{[^}]*background-color\s*:\s*var\(--ui-surface\)/,
  );

  // interpolate-size: allow-keywords is strictly scoped to collapsible details, never .fact-editor or .resume-design-panel
  const interpolateRules = [...resumeDesignCss.matchAll(/([^{}]+)\{([^{}]*interpolate-size\s*:\s*allow-keywords[^{}]*)\}/g)];
  assert.equal(interpolateRules.length, 1);
  const interpolateSelector = interpolateRules[0]![1]!.trim();
  assert.doesNotMatch(interpolateSelector, /\.fact-editor\b|\.resume-design-panel\b/);
  assert.match(interpolateSelector, /\.experience-metadata/);
  assert.match(interpolateSelector, /\.bm-metric-panel/);
  assert.match(interpolateSelector, /\.design-experience-select/);
  assert.match(interpolateSelector, /details\.design-advanced/);

  // 3. atelier.css: atelier-panel-enter uses backwards (not both) so transform layers release after 160ms
  assert.match(
    atelierCss,
    /:is\(\.resume-workspace-body,\.secondary-workspace,\.studio-panel-slot\):not\(\[hidden\]\)\s*\{\s*animation:\s*atelier-panel-enter\s+160ms\s+var\(--atelier-ease\)\s+backwards;\s*\}/,
  );
  assert.doesNotMatch(atelierCss, /atelier-panel-enter[^;]*\bboth\b/);
});

test("FactEditor suppresses mid-fling layout thrashing during rapid alternating scroll bursts and measures once on settle while skipping collapsed anchors", async () => {
  const factBase = createDemoFactBase("2026-01-01T00:00:00.000Z");
  assert.ok(factBase.experiences.length >= 2, "demo factBase needs at least 2 experiences (expanded + collapsed)");

  const emittedTargets: PreviewFollowTarget[] = [];
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(
          ConfirmationProvider,
          null,
          h(FactEditor, {
            factBase,
            onChange() {},
            onPreviewTargetChange(target) {
              emittedTargets.push(target);
            },
          }),
        ),
      ),
    ),
  );

  const scroller = dom.document.querySelector<HTMLElement>(".fact-editor-scroller")!;
  assert.ok(scroller);
  Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 480 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 520 });
  Object.defineProperty(scroller, "clientTop", { configurable: true, value: 0 });
  Object.defineProperty(scroller, "getBoundingClientRect", {
    configurable: true,
    value: () => new dom.DOMRect(0, 100, 480, 520),
  });

  const allAnchors = [...scroller.querySelectorAll<HTMLElement>("[data-editor-anchor]")];
  const visibleAnchors = allAnchors.filter((el) => !el.closest('[data-collapsed="true"]'));
  const collapsedAnchors = allAnchors.filter((el) => Boolean(el.closest('[data-collapsed="true"]')));
  assert.ok(visibleAnchors.length >= 3, "expected multiple visible anchors in first experience");
  assert.ok(collapsedAnchors.length >= 1, "expected collapsed anchors in folded second experience");

  visibleAnchors.forEach((el, index) => {
    const baseTop = 120 + index * 260;
    const height = el.dataset.editorAnchor?.startsWith("experience:") ? visibleAnchors.length * 260 : 220;
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(0, baseTop - scroller.scrollTop, 450, height),
    });
  });

  let collapsedRectCalls = 0;
  for (const collapsedEl of collapsedAnchors) {
    Object.defineProperty(collapsedEl, "getBoundingClientRect", {
      configurable: true,
      value: () => {
        collapsedRectCalls += 1;
        return new dom.DOMRect(0, 0, 0, 0);
      },
    });
  }

  emittedTargets.length = 0;

  // Simulate rapid up-and-down ±600px trackpad fling bursts across 120ms
  const burstPositions = [600, 0, 620, 40, 640, 20, 610, 0, 580, 520];
  for (const pos of burstPositions) {
    await act(async () => {
      scroller.scrollTop = pos;
      scroller.dispatchEvent(new dom.Event("scroll"));
      await delay(12);
    });
  }

  // Zero mid-fling preview target emissions during the entire rapid burst
  assert.equal(emittedTargets.length, 0, "rapid ±600px fling must not spam onPreviewTargetChange mid-scroll");
  assert.equal(collapsedRectCalls, 0, "collapsed anchors must never be measured");

  // Wait for the 140ms settle timer + animation frame
  await act(async () => {
    await delay(185);
  });

  assert.equal(emittedTargets.length, 1, "settle timer must emit exactly one clean preview target after fling stops");
  assert.equal(emittedTargets[0]!.source, "scroll");
  assert.equal(collapsedRectCalls, 0, "collapsed anchors must be filtered out before getBoundingClientRect()");

  // Verify slow deliberate reading scroll (delta <= 48 and elapsed >= 220ms) still follows smoothly
  emittedTargets.length = 0;
  await act(async () => {
    await delay(240);
    scroller.scrollTop = 550; // delta = 30 <= 48
    scroller.dispatchEvent(new dom.Event("scroll"));
    await delay(30); // allow rAF before 140ms settle fires
  });
  assert.equal(emittedTargets.length, 1, "slow deliberate reading scroll should still emit smooth throttled follow");
  assert.equal(collapsedRectCalls, 0);
});

test("ResumePreview skips redundant data-preview-followed attribute mutations when active anchor is unchanged", async () => {
  const factBase = createDemoFactBase("2026-01-01T00:00:00.000Z");
  const view = createDefaultResumeView(factBase);
  const resume = projectResume(factBase, view);
  const firstExp = factBase.experiences[0]!;
  const firstClaim = firstExp.claims[0]!;
  const secondClaim = firstExp.claims[1]!;
  assert.ok(firstClaim && secondClaim, "demo experience needs at least two claims");

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  function Harness({ target }: { target: PreviewFollowTarget }) {
    return h(
      UiPreferencesProvider,
      { initialPreferences: { locale: "zh", theme: "light" } },
      h(ResumePreview, { resume, view, followTarget: target }),
    );
  }

  await flush(() => root!.render(h(Harness, { target: { anchor: `claim:${firstClaim.id}`, source: "scroll", progress: 0 } })));

  const canvas = dom.document.querySelector<HTMLElement>(".resume-preview-canvas")!;
  const anchorA = canvas.querySelector<HTMLElement>(`[data-preview-anchor="claim:${firstClaim.id}"]`)!;
  const anchorB = canvas.querySelector<HTMLElement>(`[data-preview-anchor="claim:${secondClaim.id}"]`)!;
  assert.ok(anchorA && anchorB);
  assert.equal(anchorA.getAttribute("data-preview-followed"), "true");

  Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 500 });
  Object.defineProperty(canvas, "scrollHeight", { configurable: true, value: 2200 });
  Object.defineProperty(canvas, "getBoundingClientRect", {
    configurable: true,
    value: () => new dom.DOMRect(0, 80, 640, 500),
  });
  Object.defineProperty(anchorA, "getBoundingClientRect", {
    configurable: true,
    value: () => new dom.DOMRect(0, 140, 560, 800),
  });
  Object.defineProperty(anchorB, "getBoundingClientRect", {
    configurable: true,
    value: () => new dom.DOMRect(0, 980, 560, 140),
  });

  let setCallsA = 0;
  let removeCallsA = 0;
  let setCallsB = 0;
  const origSetA = anchorA.setAttribute.bind(anchorA);
  const origRemoveA = anchorA.removeAttribute.bind(anchorA);
  const origSetB = anchorB.setAttribute.bind(anchorB);
  anchorA.setAttribute = (name: string, value: string) => {
    if (name === "data-preview-followed") setCallsA += 1;
    origSetA(name, value);
  };
  anchorA.removeAttribute = (name: string) => {
    if (name === "data-preview-followed") removeCallsA += 1;
    origRemoveA(name);
  };
  anchorB.setAttribute = (name: string, value: string) => {
    if (name === "data-preview-followed") setCallsB += 1;
    origSetB(name, value);
  };

  // Re-sync with the SAME anchor across multiple scroll progress updates
  await flush(() => root!.render(h(Harness, { target: { anchor: `claim:${firstClaim.id}`, source: "scroll", progress: 0.25 } })));
  await flush(() => root!.render(h(Harness, { target: { anchor: `claim:${firstClaim.id}`, source: "scroll", progress: 0.6 } })));

  assert.equal(setCallsA, 0, "unchanged anchor must not re-set data-preview-followed");
  assert.equal(removeCallsA, 0, "unchanged anchor must not remove data-preview-followed");
  assert.equal(anchorA.getAttribute("data-preview-followed"), "true");

  // Switching to a different anchor updates old and new elements once each
  await flush(() => root!.render(h(Harness, { target: { anchor: `claim:${secondClaim.id}`, source: "scroll", progress: 0 } })));
  assert.equal(removeCallsA, 1, "previous anchor should lose data-preview-followed once");
  assert.equal(setCallsB, 1, "new anchor should receive data-preview-followed once");
  assert.equal(anchorA.hasAttribute("data-preview-followed"), false);
  assert.equal(anchorB.getAttribute("data-preview-followed"), "true");
});

test("DesktopShell passive scroll capture pauses live wallpaper video during .os-window-content scroll and resumes after settle with zero React re-renders", async () => {
  let childRenders = 0;
  function ScrollProbe() {
    childRenders += 1;
    return h(
      "div",
      { className: "fact-editor-scroller" },
      h("div", { style: { height: 2400 } }, "Resume facts"),
    );
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        {
          initialPreferences: {
            locale: "zh",
            theme: "light",
            wallpaper: "sequoia-dynamic",
            stageRailOpen: true,
            reduceMotion: false,
          },
        },
        h(
          DesktopShell,
          {
            page: "resume",
            mainHidden: false,
            setMainHidden() {},
            onNavigate() {},
            onDesign() {},
            onHistory() {},
            onAiConfig() {},
            onNetwork() {},
          },
          h(ScrollProbe),
        ),
      ),
    ),
  );

  const video = dom.document.querySelector<HTMLVideoElement>(".os-wallpaper-video")!;
  assert.ok(video, "live Sequoia wallpaper should render .os-wallpaper-video");

  let isPaused = false;
  let pauseCount = 0;
  let playCount = 0;
  Object.defineProperty(video, "paused", {
    configurable: true,
    get: () => isPaused,
  });
  video.pause = () => {
    isPaused = true;
    pauseCount += 1;
  };
  video.play = () => {
    isPaused = false;
    playCount += 1;
    return Promise.resolve();
  };

  const rendersBeforeScroll = childRenders;
  const editorScroller = dom.document.querySelector<HTMLElement>(".os-window-content .fact-editor-scroller")!;
  assert.ok(editorScroller);

  // Active scroll burst inside .os-window-content immediately pauses video without re-rendering React
  await act(async () => {
    editorScroller.dispatchEvent(new dom.Event("scroll", { bubbles: false }));
    await delay(60);
    editorScroller.dispatchEvent(new dom.Event("scroll", { bubbles: false }));
    await delay(60);
    editorScroller.dispatchEvent(new dom.Event("scroll", { bubbles: false }));
  });

  assert.equal(isPaused, true, "wallpaper video must pause immediately on .os-window-content scroll");
  assert.equal(pauseCount, 1, "continued scroll events should extend settle timer without spamming video.pause()");
  assert.equal(playCount, 0, "video must remain paused until scrolling settles");
  assert.equal(childRenders, rendersBeforeScroll, "scroll pause must use refs with zero React setState re-renders");
  assert.equal(
    dom.document.querySelector<HTMLElement>(".os-desktop")?.dataset.scrolling,
    "true",
    "active .os-window-content scroll must stamp data-scrolling=true on .os-desktop",
  );

  // After 240ms settle window, video resumes at slow aerial playback rate with zero React re-renders
  await act(async () => {
    await delay(270);
  });

  assert.equal(isPaused, false, "wallpaper video must resume after 240ms scroll settle");
  assert.equal(playCount, 1, "wallpaper video should call play() once upon settle");
  assert.equal(video.playbackRate, 0.72, "resumed wallpaper video must preserve 0.72x slow aerial playback rate");
  assert.equal(childRenders, rendersBeforeScroll, "scroll settle resume must trigger zero React re-renders");
  assert.equal(
    dom.document.querySelector<HTMLElement>(".os-desktop")?.dataset.scrolling,
    undefined,
    "scroll settle must clear data-scrolling attribute from .os-desktop",
  );

  // Unrelated scroll outside .os-window-content (e.g. Dock) must NOT pause wallpaper video
  const dock = dom.document.querySelector<HTMLElement>(".os-dock")!;
  assert.ok(dock);
  await act(async () => {
    dock.dispatchEvent(new dom.Event("scroll", { bubbles: false }));
  });
  assert.equal(isPaused, false, "scrolling outside .os-window-content must be ignored");
  assert.equal(pauseCount, 1);
});

test("App-wide fast-scroll compositor hardening keeps promoted scrollports opaque, binds radial-gradients to local attachment, and suppresses maximized window backdrop blur", async () => {
  async function readCssWithImports(url: URL): Promise<string> {
    const raw = await readFile(url, "utf8");
    const importRe = /@import\s+["'](.+?)["'];/g;
    const parts: string[] = [];
    let lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = importRe.exec(raw)) !== null) {
      parts.push(raw.slice(lastIndex, m.index));
      const spec = m[1]!;
      if (spec.startsWith("./Opportunity")) {
        parts.push(await readCssWithImports(new URL(spec, url)));
      } else {
        parts.push(m[0]);
      }
      lastIndex = m.index + m[0].length;
    }
    parts.push(raw.slice(lastIndex));
    return parts.join("");
  }

  const [scrollPerfCss, desktopCss, studioCss, homeCss, oppCss, atlasCraftCss] = await Promise.all([
    readFile(new URL("../src/components/scroll-perf.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/desktop/desktop.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/studio-workbench.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/continuity-home.css", import.meta.url), "utf8"),
    readCssWithImports(new URL("../src/components/opportunities.css", import.meta.url)),
    readFile(new URL("../src/components/atlas/atlas-spatial-craft.css", import.meta.url), "utf8"),
  ]);

  // 1. Missing primary scrollports are promoted in scroll-perf.css with opaque backing surfaces
  assert.match(scrollPerfCss, /\.os-desktop\s+\.continuity-home-scroll\b/);
  assert.match(scrollPerfCss, /\.os-desktop\s+\.studio-panel-slot\s*>\s*\.resume-design-panel\b/);
  assert.match(scrollPerfCss, /\.rtp-list\b/);
  assert.match(scrollPerfCss, /\.ams-list\b/);
  assert.match(scrollPerfCss, /background-color\s*:\s*var\(--ui-canvas/);
  assert.match(scrollPerfCss, /background-color\s*:\s*var\(--ui-surface/);

  // 2. desktop.css disables 4.8MP window-level backdrop-filter on maximized business windows
  //    and never forces background: transparent !important onto leaf workspace scrollports
  assert.match(
    desktopCss,
    /\.os-desktop:not\(\[data-page="atlas"\]\)\s+\.os-business-window\.is-maximized\s*\{[^}]*backdrop-filter:\s*none\s*!important/,
  );
  const transparentRule = desktopCss.match(/background:\s*transparent\s*!important\s*;/)?.input ?? "";
  assert.doesNotMatch(
    transparentRule.slice(transparentRule.indexOf("Keep non-scrolling layout wrappers transparent")),
    /\.opportunity-workspace|\.knowledge-hub-workspace|\.learning-path-workspace|\.growth-journey-workspace/,
  );

  // 3. Scroll containers with decorative gradients use background-attachment: local & opaque base colors
  const previewCanvasBodies = extractRuleBodies(studioCss, /\.resume-preview-canvas\b/);
  assert.ok(previewCanvasBodies.some((body) => /background-attachment\s*:\s*local/.test(body)));
  assert.doesNotMatch(studioCss, /--studio-paper-desk\s*:[^;]*\btransparent\b/);
  assert.match(homeCss, /\.continuity-home-scroll\s*\{[^}]*background-attachment\s*:\s*local/);
  assert.doesNotMatch(homeCss, /\.continuity-hero-backlight\s*\{[^}]*filter\s*:\s*blur/);
  assert.match(oppCss, /\.opportunity-workspace\s*\{[^}]*background-attachment\s*:\s*local/);
  assert.match(atlasCraftCss, /background-attachment\s*:\s*local/);
  assert.match(
    atlasCraftCss,
    /\.atlas-workspace\.atlas-experience\.atlas-command-center:is\(\[data-pane-layout="wide"\],\s*\[data-pane-layout="medium"\]\)\s*\{[^}]*overflow-x:\s*clip;\s*overflow-y:\s*auto;\s*\}/,
  );

  // 4. Occluded widget stacks & idle Dock layers are culled, unfocused format toolbars skip layout, and folded experiences use content-visibility: hidden
  const [primitivesCss, resumeDesignCss] = await Promise.all([
    readFile(new URL("../src/design-system/primitives.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/resume-design.css", import.meta.url), "utf8"),
  ]);
  assert.match(
    desktopCss,
    /\.os-desktop\[data-main-snap="maximized"\]\s+\.os-widget-stack\s*\{[^}]*visibility:\s*hidden/,
  );
  assert.match(
    primitivesCss,
    /\.formatted-field\s+\.text-format-toolbar\s*\{[^}]*display:\s*none/,
  );
  assert.match(
    resumeDesignCss,
    /\.bm-exp-collapse\[data-collapsed="true"\]:not\(\[data-animating="true"\]\)\s*>\s*\.bm-exp-collapse-inner\s*\{[^}]*content-visibility:\s*hidden/,
  );
});

test("ResumeTemplatePicker ignores self-scroll layout thrash and suppresses synthetic mouseenter preview churn during rapid list scrolling", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(ResumeTemplatePicker, {
          value: "zh-classic",
          onChange() {},
        }),
      ),
    ),
  );

  const trigger = dom.document.querySelector<HTMLButtonElement>(".rtp-trigger")!;
  assert.ok(trigger);

  await flush(() => trigger.click());

  const list = dom.document.querySelector<HTMLElement>(".rtp-list")!;
  const options = [...list.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  assert.ok(options.length > 10, "expected full template list inside popover");

  let triggerRectReads = 0;
  const origGetRect = trigger.getBoundingClientRect.bind(trigger);
  trigger.getBoundingClientRect = () => {
    triggerRectReads += 1;
    return origGetRect();
  };

  const previewTitleBefore = dom.document.querySelector(".rtp-preview-head strong")?.textContent;
  assert.ok(previewTitleBefore);

  // Simulate rapid scroll inside .rtp-list + synthetic mouseenter on a different template row
  await act(async () => {
    list.dispatchEvent(new dom.Event("scroll", { bubbles: false }));
    options[5]!.dispatchEvent(new dom.MouseEvent("mouseover", { bubbles: true }));
    await delay(75);
  });

  assert.equal(triggerRectReads, 0, "scrolling inside .rtp-list must not re-measure trigger geometry");
  assert.equal(
    dom.document.querySelector(".rtp-preview-head strong")?.textContent,
    previewTitleBefore,
    "synthetic hover during active list scroll must not re-mount preview thumbnail",
  );

  // After 120ms scroll settle, deliberate hover updates preview normally
  await act(async () => {
    await delay(140);
    options[5]!.dispatchEvent(new dom.MouseEvent("mouseover", { bubbles: true }));
    await delay(75);
  });

  assert.notEqual(
    dom.document.querySelector(".rtp-preview-head strong")?.textContent,
    previewTitleBefore,
    "deliberate hover after scroll settle should update preview template",
  );
});
