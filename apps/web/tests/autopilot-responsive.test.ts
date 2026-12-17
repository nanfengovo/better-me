import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
import { chromium } from "playwright-core";
import { compile } from "tailwindcss";

// Mount the real studio in a disposable DOM so layout tests can run without a dev server or dist.
async function studioMarkup() {
  const dom = new Window({ url: "http://studio-fixture.invalid" });
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, Event: dom.Event,
    CustomEvent: dom.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async () => Response.json({ runtimes: [] }),
  };
  const original = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const hooks = registerHooks({
    load(url, context, next) {
      return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
    },
  });
  try {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    const { createElement: h, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { LocalAgentRuntimeProvider } = await import("../src/lib/local-agent-runtime.tsx");
    const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
    const { AutopilotStudioWorkspace } = await import("../src/components/AutopilotStudioWorkspace.tsx");
    const host = dom.document.createElement("main");
    dom.document.body.append(host);
    const root = createRoot(host as unknown as HTMLElement);
    try {
      await act(async () => root.render(h(LocalAgentRuntimeProvider, null,
        h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
          h(AutopilotStudioWorkspace, { onOpenOpportunitySources() {} })))));
      host.querySelector(".studio-operator-name")!.textContent = "隔离核对 · 较长的用户名称";
      return host.innerHTML;
    } finally {
      await act(async () => root.unmount());
    }
  } finally {
    hooks.deregister();
    await dom.happyDOM.cancelAsync();
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("Autopilot keeps operator, connection, console and flow controls reachable on phones and short windows", { timeout: 90_000 }, async () => {
  const body = await studioMarkup();
  const utilities = await compile(await readFile(new URL(import.meta.resolve("tailwindcss/index.css")), "utf8"));
  const styles = await Promise.all(["autopilot/styles/studio-controls.css", "autopilot/styles/studio-responsive.css", "autopilot-studio.css"]
    .map(name => readFile(new URL("../src/components/" + name, import.meta.url), "utf8")));
  const css = utilities.build([...body.matchAll(/class="([^"]+)"/g)].flatMap(match => match[1]!.split(/\s+/)));
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome" });
  try {
    const page = await browser.newPage({ hasTouch: true });
    await page.route("**/*", route => route.abort());
    await page.setContent('<!doctype html><style>body{height:100vh}' + css + styles.join("\n").replace(/@import[^;]*;/g, "") + '</style>' + body);
    const cases = [
      [320, 480], [390, 684], [826, 190], [844, 310], [768, 820],
      [1366, 577], [1920, 888], [2560, 890], [1920, 700, 390], [1920, 740, 990],
    ] as const;
    for (const [width, height, panelWidth = width] of cases) {
      await page.setViewportSize({ width, height });
      const positions = await page.evaluate(panelWidth => {
        const studio = document.querySelector<HTMLElement>(".studio-workshop")!;
        studio.style.width = panelWidth + "px";
        const trigger = studio.querySelector<HTMLElement>(".studio-agent-trigger")!;
        const operator = studio.querySelector(".studio-operator")!.getBoundingClientRect();
        const actions = studio.querySelector(".studio-topbar-actions")!.getBoundingClientRect();
        const tabs = studio.querySelector(".studio-console-tab-group")!.getBoundingClientRect();
        return {
          width: studio.clientWidth,
          cards: studio.querySelectorAll(".studio-node-card").length,
          ringWidth: studio.querySelector(".studio-ring-grid")!.getBoundingClientRect().width,
          chamberHeight: studio.querySelector(".studio-chamber")!.getBoundingClientRect().height,
          dockOverflow: studio.querySelector(".studio-dock__controls")!.getBoundingClientRect().right - studio.getBoundingClientRect().right,
          excessWidth: studio.scrollWidth - studio.clientWidth,
          gap: actions.left - operator.right,
          triggerOverflow: trigger.scrollWidth - trigger.clientWidth,
          tabsGap: tabs.left - trigger.getBoundingClientRect().right,
          consoleHeight: studio.querySelector(".studio-central-console")!.getBoundingClientRect().height,
          scrollable: studio.scrollHeight <= studio.clientHeight || getComputedStyle(studio).overflowY === "auto",
        };
      }, panelWidth);
      const info = JSON.stringify({ width, height, panelWidth, positions });
      assert.equal(positions.cards, 20, info);
      assert.ok(positions.excessWidth <= 1 && positions.dockOverflow <= 1, info);
      assert.ok(positions.ringWidth >= Math.min(2400, panelWidth * 0.9), info);
      assert.ok(positions.chamberHeight >= 32, info);
      assert.ok(positions.gap >= 0 && positions.tabsGap >= 0 && positions.triggerOverflow <= 1, JSON.stringify({ width, positions }));
      assert.ok(positions.consoleHeight >= 180 && positions.scrollable, JSON.stringify({ width, positions }));
      await page.locator(".studio-console-tab-group button").first().tap({ timeout: 7500 });
    }
  } finally {
    await browser.close();
  }
});
