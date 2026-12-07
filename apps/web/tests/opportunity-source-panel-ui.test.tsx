import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";

const cssHooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://127.0.0.1:5173/?workspace=opportunities", width: 1440, height: 900 });
const React = await import("react");
const { createElement: h, act } = React;
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  MouseEvent: dom.MouseEvent,
  PointerEvent: dom.PointerEvent,
  KeyboardEvent: dom.KeyboardEvent,
  ResizeObserver: dom.ResizeObserver,
  MutationObserver: dom.MutationObserver,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
};
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { OpportunitySourcePanel } = await import("../src/components/OpportunitySourcePanel");

let root: ReturnType<typeof createRoot> | undefined;
const originalFetch = globalThis.fetch;

async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
    await nextTurn();
  });
}

function setReactInputValue(input: HTMLInputElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, nextValue);
  input.dispatchEvent(new dom.Event("input", { bubbles: true }));
  input.dispatchEvent(new dom.Event("change", { bubbles: true }));
}

afterEach(async () => {
  if (root) {
    await flush(() => root!.unmount());
    root = undefined;
  }
  await dom.happyDOM.cancelAsync();
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  dom.sessionStorage.clear();
  globalThis.fetch = originalFetch;
});

after(async () => {
  cssHooks.deregister();
  await dom.happyDOM.cancelAsync();
  dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("OpportunitySourcePanel switches hiring systems via segmented control, validates URLs, previews locations, and imports selected jobs", async () => {
  const importedBatches: unknown[][] = [];
  let networkSettingsOpened = 0;

  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body ?? "{}")) as { provider: string; company: string; keyword?: string };
    if (payload.company === "fail-board") {
      return new Response(JSON.stringify({ error: "招聘源连接超时" }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        provider: payload.provider,
        company: payload.company,
        sourceUrl:
          payload.provider === "tencent"
            ? "https://careers.tencent.com/search.html"
            : `https://job-boards.greenhouse.io/${payload.company}`,
        observedAt: "2026-12-01T12:00:00.000Z",
        truncated: true,
        jobs: [
          {
            company: "Duolingo",
            title: "Senior Full-Stack Engineer",
            description: "工作地点（原文）：Pittsburgh, PA\n\nBuild core services.",
            workMode: "hybrid",
            sourceUrl: "https://job-boards.greenhouse.io/duolingo/jobs/1",
            applicationUrl: "https://job-boards.greenhouse.io/duolingo/jobs/1",
            sourcePlatform: "Greenhouse",
            sourceJobId: "1",
            location: { country: "", region: "", city: "" },
          },
          {
            company: "Duolingo",
            title: "Backend Distributed Systems Engineer",
            description: "工作地点（原文）：New York, NY\n\nScale systems.",
            workMode: "remote",
            sourceUrl: "https://job-boards.greenhouse.io/duolingo/jobs/2",
            applicationUrl: "https://job-boards.greenhouse.io/duolingo/jobs/2",
            sourcePlatform: "Greenhouse",
            sourceJobId: "2",
            location: { country: "", region: "", city: "" },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "light" } },
        h(OpportunitySourcePanel, {
          onImport: (jobs) => {
            importedBatches.push(jobs);
            return true;
          },
          onOpenNetworkSettings: () => {
            networkSettingsOpened += 1;
          },
        }),
      ),
    ),
  );

  const details = host.querySelector<HTMLDetailsElement>(".opportunity-source-panel");
  assert.ok(details);
  details.open = true;

  // Segmented control renders all 3 providers cleanly without native <select> alignment bugs
  const segButtons = Array.from(host.querySelectorAll<HTMLButtonElement>(".opportunity-source-segmented button"));
  assert.deepEqual(
    segButtons.map((btn) => btn.textContent?.trim()),
    ["Greenhouse", "Lever", "腾讯招聘"],
  );
  assert.equal(segButtons[0]?.getAttribute("aria-pressed"), "true");

  // Empty submit shows inline guidance alert instead of silent request
  const form = host.querySelector<HTMLFormElement>(".opportunity-source-form")!;
  await flush(() => {
    form.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true }));
  });
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /请先粘贴官方招聘页/);

  // Entering URL shows clear button, submits parsed board slug, and renders location + workMode badges
  const input = host.querySelector<HTMLInputElement>('input[aria-label="公司招聘页链接或标识"]')!;
  await flush(() => setReactInputValue(input, "https://job-boards.greenhouse.io/duolingo"));
  assert.ok(host.querySelector(".opportunity-source-clear"));

  await flush(() => {
    form.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true }));
  });

  const rows = Array.from(host.querySelectorAll<HTMLDivElement>(".opportunity-source-job-row"));
  assert.equal(rows.length, 2);
  assert.match(rows[0]?.textContent ?? "", /Pittsburgh, PA/);
  assert.match(rows[0]?.textContent ?? "", /混合办公/);
  assert.match(rows[1]?.textContent ?? "", /远程/);
  assert.match(host.querySelector(".opportunity-source-count-badge")?.textContent ?? "", /已读取 2 个岗位/);

  // Clicking external job link does not accidentally toggle checkbox
  const extLink = rows[0]!.querySelector<HTMLAnchorElement>(".opportunity-source-job-link")!;
  await flush(() => {
    extLink.dispatchEvent(new dom.MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  assert.equal(rows[0]!.querySelector("input")?.checked, false);

  // Select all & import selected
  const selectAll = host.querySelector<HTMLInputElement>(".opportunity-source-check-all input")!;
  await flush(() => selectAll.click());
  assert.match(host.querySelector(".opportunity-source-selected-pill")?.textContent ?? "", /已选 2/);

  const importBtn = host.querySelector<HTMLButtonElement>(".opportunity-source-import-btn")!;
  await flush(() => importBtn.click());
  assert.equal(importedBatches.length, 1);
  assert.equal(importedBatches[0]!.length, 2);
  assert.match(host.querySelector('[role="status"]')?.textContent ?? "", /已处理所选岗位/);

  // Error callout exposes working network settings trigger
  await flush(() => setReactInputValue(input, "fail-board"));
  await flush(() => {
    form.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true }));
  });
  const netBtn = host.querySelector<HTMLButtonElement>(".opportunity-source-alert-btn")!;
  await flush(() => netBtn.click());
  assert.equal(networkSettingsOpened, 1);

  // Switching to Tencent swaps input aria-label and domain hint cleanly
  await flush(() => segButtons[2]!.click());
  assert.ok(host.querySelector('input[aria-label="腾讯官网岗位关键词"]'));
  assert.equal(host.querySelector(".opportunity-source-field-badge")?.textContent, "careers.tencent.com");
});

function readOpportunityStylesheet(url: URL): string {
  return readFileSync(url, "utf8").replace(/@import\s+["'](.+?)["'];/g, (_match, imported: string) =>
    imported.startsWith("./Opportunity") ? readOpportunityStylesheet(new URL(imported, url)) : _match,
  );
}

test("OpportunitySourcePanel CSS preserves 120Hz scroll-perf invariants (no backdrop-filter, no transition: all, opaque list backing)", () => {
  const css = readOpportunityStylesheet(new URL("../src/components/opportunities.css", import.meta.url));
  const start = css.indexOf("/* ── 7. Public Career Source Panel");
  const end = css.indexOf("/* Follow-up Queue */", start);
  assert.ok(start >= 0 && end > start);
  const section = css.slice(start, end);

  assert.doesNotMatch(section, /backdrop-filter/);
  assert.doesNotMatch(section, /transition\s*:\s*all\b/);
  assert.match(section, /\.opportunity-source-jobs\s*\{[^}]*background-color:\s*var\(--ui-surface\)/);
  assert.match(
    section,
    /html\[data-theme\]\s+\.opportunity-workspace\.opportunity-workspace\s+\.opportunity-source-results\s+a\.opportunity-source-job-link/,
  );
});
