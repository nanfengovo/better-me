import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import type { FactBase } from "@better-me/core";

const css = registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://mobile-adaptation-fixture.invalid", width: 375, height: 812 });
const React = await import("react");
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  KeyboardEvent: dom.KeyboardEvent,
  MouseEvent: dom.MouseEvent,
  PointerEvent: dom.PointerEvent,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { SWRConfig } = await import("swr");
const { DesktopShell } = await import("../src/components/desktop/DesktopShell.tsx");
const { UiPreferencesProvider, UI_PREFERENCES_KEY } = await import("../src/lib/ui-preferences.tsx");
const { LocalAgentRuntimeProvider } = await import("../src/lib/local-agent-runtime.tsx");
const { AutopilotStudioWorkspace } = await import("../src/components/AutopilotStudioWorkspace.tsx");

const sampleFactBase: FactBase = {
  schemaVersion: 1,
  updatedAt: "2026-12-02T00:00:00.000Z",
  profile: {
    displayName: { zh: "测试候选人", en: "Test Candidate" },
    links: [],
    traits: [],
    targetRoles: [{ zh: "全栈工程师", en: "Full-Stack Engineer" }],
    constraints: [],
  },
  experiences: [
    {
      id: "exp-mobile-1",
      type: "work",
      org: { zh: "示例科技", en: "Example Tech" },
      title: { zh: "高级工程师", en: "Senior Engineer" },
      projectName: { zh: "实时协同平台", en: "Realtime Collaboration Platform" },
      start: "2023-01",
      end: null,
      ownership: "hand-coded",
      techStack: ["TypeScript", "React", "Node.js"],
      claims: [
        {
          id: "c-mobile-1",
          kind: "action",
          text: { zh: "重构移动端响应式外壳与状态同步管道。", en: "Refactored mobile responsive shell and sync pipeline." },
          tags: ["Mobile"],
        },
        {
          id: "c-mobile-2",
          kind: "metric",
          text: { zh: "首屏渲染延迟降低 40%。", en: "Reduced first-paint latency by 40%." },
          metric: { value: 40, unit: "%", baseline: "重构前", causal: "按需加载与布局解耦", confirmed: true },
          tags: ["Performance"],
        },
      ],
    },
  ],
};

let root: ReturnType<typeof createRoot> | undefined;

async function flush(fn: () => void | Promise<void> = () => {}) {
  await act(async () => {
    await fn();
    await nextTurn();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) {
    await flush(() => root!.unmount());
  }
  root = undefined;
  await dom.happyDOM.cancelAsync();
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  dom.happyDOM.setWindowSize({ width: 375, height: 812 });
});

after(async () => {
  css.deregister();
  await dom.happyDOM.cancelAsync();
  dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("index.html and main.tsx wire mobile safe-area viewport and global-mobile.css", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<meta\s+name="viewport"[^>]*width=device-width[^>]*viewport-fit=cover/i);
  assert.match(html, /<meta\s+name="theme-color"[^>]*prefers-color-scheme:\s*light/i);
  assert.match(html, /<meta\s+name="theme-color"[^>]*prefers-color-scheme:\s*dark/i);

  const mainTsx = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(mainTsx, /import\s+["']\.\/styles\/global-mobile\.css["'];/);
});

test("global-mobile.css enforces coarse-pointer 16px inputs, safe-area framing, scrollable Dock, and workspace hygiene", async () => {
  const mobileCss = await readFile(new URL("../src/styles/global-mobile.css", import.meta.url), "utf8");

  assert.match(mobileCss, /@media[^{]*pointer:\s*coarse[^{]*\{[\s\S]*?font-size:\s*16px/i);
  assert.match(mobileCss, /touch-action:\s*manipulation/);
  assert.match(mobileCss, /env\(safe-area-inset-top/);
  assert.match(mobileCss, /env\(safe-area-inset-bottom/);

  assert.match(mobileCss, /\.os-desktop\s+(?:\.os-dock-system\s+)?\.os-dock\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(mobileCss, /\.os-desktop\s+(?:\.os-dock-system\s+)?\.os-dock\s*\{[^}]*max-width:\s*calc\(100vw/);
  assert.match(mobileCss, /\.os-desktop\s+\.os-business-window/);
  assert.match(mobileCss, /\.os-desktop\s+\.os-settings-window/);
  assert.match(mobileCss, /\[data-testid="web-star-prompter-hud"\]/);
  assert.match(mobileCss, /\.continuity-home-workspace/);
  assert.match(mobileCss, /\.growth-workspace/);
  assert.match(mobileCss, /\.knowledge-hub-workspace/);
  assert.match(mobileCss, /\.opportunity-workspace/);
  assert.match(mobileCss, /\.atlas-workspace/);
});

test("autopilot-studio.css preserves desktop display:contents and enables mobile horizontal snap-scroll track", async () => {
  const studioCss = await readFile(new URL("../src/components/autopilot-studio.css", import.meta.url), "utf8");

  assert.match(studioCss, /container-name:\s*studio\s*;/);
  assert.match(studioCss, /container-name:\s*console\s*;/);
  assert.match(studioCss, /\.studio-workshop\s+\.studio-nodes-track\s*\{[^}]*display:\s*contents\s*;/);
  assert.match(
    studioCss,
    /\.studio-workshop\s+\.studio-nodes-track\s*\{[^}]*display:\s*flex[^}]*overflow-x:\s*auto[^}]*scroll-snap-type:\s*x\s+mandatory/s,
  );
  assert.match(studioCss, /\.studio-workshop\s+\.studio-nodes-track\s*>\s*\[data-node-id\]\s*\{[^}]*scroll-snap-align:\s*start/s);
});

test("DesktopShell mounts cleanly at 375x812 across Light and Dark themes with accessible Dock and Settings", async () => {
  dom.happyDOM.setWindowSize({ width: 375, height: 812 });
  dom.localStorage.setItem(UI_PREFERENCES_KEY, JSON.stringify({ locale: "zh", theme: "light", menuBarAutoHide: true }));

  for (const theme of ["light", "dark"] as const) {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    function Harness() {
      const [page, setPage] = React.useState<import("../src/components/desktop/desktop-app-registry").DesktopPage>("resume");
      const [mainHidden, setMainHidden] = React.useState(false);
      return h(
        DesktopShell,
        {
          page,
          mainHidden,
          setMainHidden,
          onNavigate: setPage,
          onDesign() {},
          onHistory() {},
          onAiConfig() {},
          onNetwork() {},
        },
        h("section", { "data-testid": "mobile-stage-content" }, page),
      );
    }

    await flush(() =>
      root!.render(
        h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme } }, h(Harness)),
      ),
    );

    const menuSystem = host.querySelector<HTMLElement>(".os-menubar-system");
    assert.ok(menuSystem, `Menu bar system must render in ${theme} theme`);
    assert.equal(menuSystem.dataset.autoHide, "false", "Menu bar must stay permanently visible on narrow screens");
    assert.equal(menuSystem.dataset.visible, "true");

    const dockButtons = host.querySelectorAll<HTMLButtonElement>(".os-dock [data-dock-app]");
    assert.ok(dockButtons.length >= 6, `Expected full workspace Dock apps on 375px viewport, found ${dockButtons.length}`);

    const autopilotDockBtn = host.querySelector<HTMLButtonElement>('.os-dock [data-dock-app="autopilot"]');
    assert.ok(autopilotDockBtn, "Autopilot Dock button must exist at 375x812");
    await flush(() => autopilotDockBtn.click());
    assert.equal(host.querySelector('[data-testid="mobile-stage-content"]')?.textContent, "autopilot");

    const settingsBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => (btn.getAttribute("aria-label") ?? btn.textContent?.trim()) === "打开系统设置",
    );
    assert.ok(settingsBtn, "Settings trigger must be reachable at 375x812");
    await flush(() => settingsBtn.click());
    const settingsWin = host.querySelector<HTMLElement>(".os-settings-window");
    assert.equal(settingsWin?.getAttribute("data-hidden"), "false");

    await flush(() => root!.unmount());
    root = undefined;
    host.remove();
  }
});

test("AutopilotStudioWorkspace renders cleanly at 375x812 in Light and Dark themes with interactive mobile controls", async () => {
  dom.happyDOM.setWindowSize({ width: 375, height: 812 });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;

  try {
    for (const theme of ["light", "dark"] as const) {
      const host = dom.document.createElement("div");
      dom.document.body.append(host);
      root = createRoot(host);

      await flush(() =>
        root!.render(
          h(
            SWRConfig,
            { value: { provider: () => new Map(), revalidateOnMount: false } },
            h(
              LocalAgentRuntimeProvider,
              null,
              h(
                UiPreferencesProvider,
                { initialPreferences: { locale: "zh", theme } },
                h(AutopilotStudioWorkspace, { factBase: sampleFactBase }),
              ),
            ),
          ),
        ),
      );

      const track = host.querySelector(".studio-nodes-track");
      assert.ok(track, `Mobile snap-scroll track must mount in ${theme} theme`);
      const nodes = track.querySelectorAll<HTMLButtonElement>("[data-node-id]");
      assert.equal(nodes.length, 20, "All 20 autopilot nodes must be present inside .studio-nodes-track");
      assert.ok(host.querySelector(".studio-console-tab-short"), "Compact mobile tab label must exist");
      assert.ok(host.querySelector(".studio-console-vault-short"), "Compact mobile 3D vault label must exist");
      assert.ok(host.querySelector(".studio-mobile-hud-btn"), "Mobile STAR HUD button must exist");

      const node06 = host.querySelector<HTMLButtonElement>('[data-node-id="6"]');
      assert.ok(node06);
      await flush(() => node06.click());
      assert.ok(host.querySelector('[data-testid="autopilot-jd-guard-panel"]'));

      const node18 = host.querySelector<HTMLButtonElement>('[data-node-id="18"]');
      assert.ok(node18);
      await flush(() => node18.click());
      assert.ok(host.querySelector('[data-testid="autopilot-star-drill-panel"]'));

      const node20 = host.querySelector<HTMLButtonElement>('[data-node-id="20"]');
      assert.ok(node20);
      await flush(() => node20.click());
      assert.match(host.textContent ?? "", /微应用舱 \(4\)/);

      await flush(() => root!.unmount());
      root = undefined;
      host.remove();
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
