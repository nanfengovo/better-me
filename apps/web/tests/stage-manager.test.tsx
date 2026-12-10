import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
const css = registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";

const dom = new Window({ url: "http://stage-manager-fixture.invalid", width: 900, height: 860 });
const React = await import("react");
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { DesktopShell } = await import("../src/components/desktop/DesktopShell.tsx");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");

let root: ReturnType<typeof createRoot> | undefined;
async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) {
    await flush(() => root?.unmount());
    root = undefined;
  }
  dom.document.body.innerHTML = "";
  dom.localStorage.clear();
});

after(() => {
  for (const [key, desc] of descriptors) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  css.deregister();
  dom.close();
});

test("Stage Manager works below 1180px without silent display:none and reclaims right void when Agent Sidebar is open", async () => {
  const desktopCss = await readFile(new URL("../src/components/desktop/desktop.css", import.meta.url), "utf8");
  const mobileCss = await readFile(new URL("../src/styles/global-mobile.css", import.meta.url), "utf8");

  // 1. .os-stage exposes a container query context so Stage Manager responds to actual stage width
  assert.match(desktopCss, /\.os-stage\s*\{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*desktop-stage;/);

  // 2. .os-stage-rail must NOT be silently hidden by a bare `display: none` gated only to min-width: 1180px
  assert.doesNotMatch(desktopCss, /\/\* 3\. Calm 3D Stage Manager Workspace Rail[\s\S]{0,120}\.os-stage-rail\s*\{\s*display:\s*none;\s*\}/);

  // 3. Container-query tiers adapt Stage Manager for compact 760..1059px rails and <=759px horizontal strips
  assert.match(desktopCss, /@container\s+desktop-stage\s*\(max-width:\s*1059px\)/);
  assert.match(desktopCss, /@container\s+desktop-stage\s*\(max-width:\s*759px\)/);

  // 4. Wide desktop 3-column showcase reveals desktop widgets when Stage Manager is ON and Agent Sidebar is CLOSED,
  //    while preserving the maximized-window widget-cull perf rule and reclaiming the 288px gap when Sidebar opens
  assert.match(desktopCss, /\.os-desktop\[data-main-snap="maximized"\]\s+\.os-widget-stack\s*\{[^}]*visibility:\s*hidden/);
  assert.match(desktopCss, /\.agent-layout:not\(\.is-agent-open\)\s+\.os-desktop\[data-stage-rail="true"\]\[data-widgets="true"\]:not\(\[data-focused="true"\]\)[\s\S]*?\.os-widget-stack\s*\{[^}]*visibility:\s*visible/);
  assert.match(desktopCss, /\.agent-layout\.is-agent-open\s+\.os-desktop\[data-stage-rail="true"\][^{]*\.os-business-window\.is-maximized/);

  // 5. Phone CSS reserves space for the top Stage Strip when Stage Manager is enabled
  assert.match(mobileCss, /\.os-desktop\[data-stage-rail="true"\]:not\(\[data-focused="true"\]\)\s+\.os-business-window/);
});

test("Stage Manager toggle in Control Center mounts rail and switches workspaces on click", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  root = createRoot(host);

  let currentPage: "home" | "resume" | "agent" | "opportunities" | "growth" | "resources" | "atlas" | "autopilot" = "resume";
  const renderShell = () => {
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(
          DesktopShell,
          {
            page: currentPage,
            mainHidden: false,
            setMainHidden() {},
            resumeTab: "content",
            focused: false,
            onContent: () => {},
            onDesign: () => {},
            onHistory: () => {},
            onAiConfig: () => {},
            onNetwork: () => {},
            onNavigate: next => {
              currentPage = next;
              renderShell();
            },
          },
          h("div", { className: "studio-app" }, "workspace"),
        ),
      ),
    );
  };

  await flush(renderShell);
  const desktop = host.querySelector<HTMLElement>(".os-desktop")!;
  assert.equal(desktop.dataset.stageRail, "false");
  assert.equal(host.querySelector(".os-stage-rail"), null);

  // Open Control Center and click Stage Manager toggle
  const ccTrigger = host.querySelector<HTMLButtonElement>(".os-cc-trigger")!;
  assert.ok(ccTrigger);
  await flush(() => ccTrigger.click());

  const stageToggle = host.querySelector<HTMLButtonElement>('button[aria-label*="台前调度"]')!;
  assert.ok(stageToggle);
  await flush(() => stageToggle.click());

  assert.equal(desktop.dataset.stageRail, "true");
  const rail = host.querySelector<HTMLElement>(".os-stage-rail");
  assert.ok(rail, "Stage Manager rail must mount after enabling");
  const cards = [...rail.querySelectorAll<HTMLButtonElement>(".os-stage-card")];
  assert.equal(cards.length, 4);
  assert.equal(cards[0]?.dataset.stagePage, "resume");
  assert.equal(cards[0]?.getAttribute("aria-current"), "page");

  // Click Today Hub card to verify workspace switching works
  const homeCard = cards.find(card => card.dataset.stagePage === "home");
  assert.ok(homeCard);
  await flush(() => homeCard.click());
  assert.equal(currentPage, "home");
});
