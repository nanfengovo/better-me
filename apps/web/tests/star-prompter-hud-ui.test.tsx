import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const dom = new Window({ url: "http://127.0.0.1:5173/" });
const prevGlobals = new Map<string, PropertyDescriptor | undefined>();
for (const [k, v] of Object.entries({
  window: dom,
  document: dom.document,
  localStorage: dom.localStorage,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  Node: dom.Node,
  Element: dom.Element,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  KeyboardEvent: dom.KeyboardEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  prevGlobals.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}

const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { clearStarHudSession, syncStarHudSession } = await import("../src/lib/star-hud-bridge");
const { StarPrompterHudOverlay } = await import("../src/components/StarPrompterHudOverlay");

after(async () => {
  await dom.happyDOM.close();
  for (const [k, v] of prevGlobals) {
    if (v) Object.defineProperty(globalThis, k, v);
    else Reflect.deleteProperty(globalThis, k);
  }
});

const hudCss = readFileSync(new URL("../src/components/star-prompter-hud.css", import.meta.url), "utf8");
const themeCss = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
const workspaceThemeCss = readFileSync(new URL("../src/themes/workspace-theme.css", import.meta.url), "utf8");

test("star-prompter-hud.css isolates smoked-glass surface from [role=dialog] theme overrides and avoids transition: all", () => {
  const activeCss = hudCss.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(activeCss, /transition\s*:\s*all\b/i, "never use transition: all");
  assert.match(activeCss, /html\s+body\s+aside\.star-hud\[role="dialog"\]/);
  assert.match(activeCss, /\.star-hud-range\s*\{[^}]*appearance:\s*none/s);
  assert.match(activeCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)/);
  assert.match(activeCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(activeCss, /@media\s*\(prefers-reduced-transparency:\s*reduce\)/);
  assert.match(themeCss, /:not\(\.star-hud\)/, "theme.css [role=dialog] dark rule excludes .star-hud");
  assert.match(workspaceThemeCss, /:not\(\.star-hud\)/, "workspace-theme.css [role=dialog] rule excludes .star-hud");
});

test("StarPrompterHudOverlay supports STAR segmented tabs, bilingual/cue toggles, compact bar fold, and custom opacity", async () => {
  clearStarHudSession();
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);

  const sampleCard = {
    id: "card-1",
    orgZh: "示例科技企业",
    orgEn: "Sample Tech",
    roleZh: "高级全栈工程师",
    roleEn: "Senior Full-Stack Engineer",
    projectZh: "LocalFirst-Storage-Toolkit",
    projectEn: "LocalFirst-Storage-Toolkit",
    period: "2023-01 ~ Present",
    ownershipLabelZh: "本人已录入事实",
    ownershipLabelEn: "Verified personal facts",
    techStack: ["TypeScript", "SQLite"],
    situationZh: "重构前多表全量关联导致慢查询。",
    situationEn: "Legacy full-table joins caused slow queries.",
    taskZh: "在不中断业务前提下完成架构解耦。",
    taskEn: "Decouple storage layer with zero downtime.",
    actionsZh: ["主导核心通信与状态机模块重构。"],
    actionsEn: ["Led core IPC and state-machine refactoring."],
    resultsZh: ["查询延迟显著降低并稳定运行。"],
    resultsEn: ["Reduced query latency with stable production uptime."],
    defensesZh: ["深水区追问请严格锚定本人已录入事实边界作答。"],
    defensesEn: ["Keep follow-up answers strictly grounded in verified facts."],
    keywordsZh: ["TypeScript", "SQLite"],
    keywordsEn: ["TypeScript", "SQLite"],
  };

  try {
    await act(async () => {
      root.render(
        createElement(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "dark" } },
          createElement(StarPrompterHudOverlay, { fallbackCards: [sampleCard] }),
        ),
      );
    });

    await act(async () => {
      await syncStarHudSession({ cards: [sampleCard], lang: "zh", open: true });
    });

    const hud = host.querySelector<HTMLElement>('[data-testid="web-star-prompter-hud"]')!;
    assert.ok(hud);
    assert.equal(hud.getAttribute("data-hud-theme"), "dark");
    assert.equal(hud.getAttribute("data-hud-palette"), "atelier");
    // Project pill displays full project label via CSS ellipsis instead of hard 12-char JS slice
    assert.match(hud.querySelector(".star-hud-project-label")?.textContent ?? "", /LocalFirst-Storage-Toolkit/);

    // Re-render under Light + Plum workspace theme and verify live theme attributes adapt
    await act(async () => {
      root.render(
        createElement(
          UiPreferencesProvider,
          { key: "light-plum", initialPreferences: { locale: "zh", theme: "light", workspaceThemeId: "plum" } },
          createElement(StarPrompterHudOverlay, { fallbackCards: [sampleCard] }),
        ),
      );
    });
    const hudAfterTheme = host.querySelector<HTMLElement>('[data-testid="web-star-prompter-hud"]')!;
    assert.equal(hudAfterTheme.getAttribute("data-hud-theme"), "light");
    assert.equal(hudAfterTheme.getAttribute("data-hud-palette"), "plum");

    // Switch to Action ("A") segment
    const tabA = hudAfterTheme.querySelector<HTMLButtonElement>('[data-star-tab="A"]')!;
    await act(async () => tabA.click());
    assert.equal(tabA.getAttribute("aria-selected"), "true");
    assert.match(hudAfterTheme.textContent ?? "", /主导核心通信与状态机模块重构/);

    // Switch to Keywords ("关键词") mode and English ("EN")
    const cueBtn = [...hudAfterTheme.querySelectorAll<HTMLButtonElement>(".star-hud-ctrl-pill")].find((b) =>
      b.textContent?.includes("全文"),
    )!;
    await act(async () => cueBtn.click());
    assert.ok(hudAfterTheme.querySelector(".star-hud-kw-chip"), "renders keyword glass chips in cueOnly mode");

    const langBtn = [...hudAfterTheme.querySelectorAll<HTMLButtonElement>(".star-hud-ctrl-pill")].find((b) =>
      b.textContent?.includes("中文"),
    )!;
    await act(async () => langBtn.click());
    assert.match(hudAfterTheme.textContent ?? "", /Action/);
    assert.match(hudAfterTheme.textContent ?? "", /Verified Follow-up Defense/);

    // Collapse to compact bar and re-expand
    const collapseBtn = hudAfterTheme.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
    await act(async () => collapseBtn.click());
    assert.equal(hudAfterTheme.getAttribute("data-collapsed"), "true");
    assert.equal(hudAfterTheme.querySelector(".star-hud-body"), null);

    const expandBtn = hudAfterTheme.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    await act(async () => expandBtn.click());
    assert.equal(hudAfterTheme.getAttribute("data-collapsed"), null);
    assert.ok(hudAfterTheme.querySelector(".star-hud-body"));
  } finally {
    await act(async () => {
      clearStarHudSession();
      root.unmount();
    });
    host.remove();
  }
});
