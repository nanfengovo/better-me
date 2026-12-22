import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import type { CareerTask, CareerTaskEvent } from "@better-me/agent-contracts";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const dom = new Window({
  url: "https://agent-inspector-scroll-perf.invalid/",
  settings: { disableIframePageLoading: true },
});
const React = await import("react");
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  React,
  window: dom,
  document: dom.document,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  ResizeObserver: dom.ResizeObserver,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
after(() => {
  dom.happyDOM.abort();
  for (const [key, original] of originals) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const { createRoot } = await import("react-dom/client");
const { TraceView } = await import("../src/components/agent-inspector/TraceView");
const { projectTrace } = await import("../src/components/agent-inspector/trace-model");

function extractRuleBodies(css: string, selectorPattern: RegExp): string[] {
  const bodies: string[] = [];
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(css)) !== null) {
    if (selectorPattern.test(match[1]!)) bodies.push(match[2]!);
  }
  return bodies;
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

test("Agent inspector & RunIndex CSS enforce opaque compositor-safe scrolling with zero backdrop-filter bleed", async () => {
  const [inspectorCss, traceCss, runBrowserCss, scrollPerfCss, indexCss, workflowCanvasCss] = await Promise.all([
    readFile(new URL("../src/components/agent-inspector/agent-inspector.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/agent-inspector/trace.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/agent-runs/run-browser.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/scroll-perf.css", import.meta.url), "utf8"),
    readFile(new URL("../src/index.css", import.meta.url), "utf8"),
    readFile(new URL("../src/components/agent-inspector/workflow-canvas.css", import.meta.url), "utf8"),
  ]);

  // No panel-wide backdrop-filter blur on .agent-inspector or .bm-runs-index
  assert.doesNotMatch(inspectorCss, /backdrop-filter\s*:\s*blur\(/);
  assert.doesNotMatch(runBrowserCss, /backdrop-filter\s*:\s*blur\(/);

  // Opaque --ai-glass tokens in both light and dark themes
  assert.match(inspectorCss, /--ai-glass:\s*#f9fbff\s*;/);
  assert.match(inspectorCss, /--ai-glass:\s*#10151d\s*;/);

  // Opaque backing & overscroll containment on inspector surfaces
  assert.match(inspectorCss, /\.agent-inspector\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(inspectorCss, /\.agent-inspector\s+\.ai-surface\s*\{[^}]*background-color:\s*var\(--ai-glass\)/);
  assert.match(inspectorCss, /\.agent-inspector\s+\.ai-surface\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(inspectorCss, /\.agent-inspector\s+\.ai-body\s*\{[^}]*background-color:\s*var\(--ai-glass\)/);
  assert.match(inspectorCss, /\.agent-inspector\s+\.ai-graph\s*\{[^}]*background-color:\s*var\(--ai-glass\)/);
  assert.match(inspectorCss, /\.agent-inspector\s+\.ai-graph\s*\{[^}]*background-attachment:\s*local/);
  assert.match(inspectorCss, /\.agent-inspector\s+\.ai-notice\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(inspectorCss, /\.agent-inspector\s+\.ai-fork\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(inspectorCss, /\.agent-inspector\s+\.ai-sources\s*\{[^}]*overscroll-behavior:\s*contain/);

  // Opaque backing on TraceView inner surfaces
  assert.match(traceCss, /\.agent-inspector\s+\.ai-trace\s*\{[^}]*background-color:\s*var\(--ai-glass\)/);
  assert.match(traceCss, /\.agent-inspector\s+\.ai-log\s*\{[^}]*background-color:\s*var\(--ai-glass\)/);
  assert.match(traceCss, /\.agent-inspector\s+\.ai-node-scroll\s*\{[^}]*background-color:\s*var\(--ai-paper\)/);

  // Workflow summary scroll containment
  assert.match(workflowCanvasCss, /\.wfc\s+\.wfc-summary\s+ul\s*\{[^}]*overscroll-behavior:\s*contain/);

  // Opaque backing & overscroll containment on RunIndex drawer
  assert.match(runBrowserCss, /--run-bg:\s*var\(--ui-surface,\s*#f8fafc\)/);
  assert.match(runBrowserCss, /--run-bg:\s*#10151d\s*;/);
  assert.match(runBrowserCss, /\.bm-runs-index\s*\{[^}]*background:\s*var\(--run-bg\)/);
  assert.match(runBrowserCss, /\.bm-runs-index\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(runBrowserCss, /html\[data-theme="dark"\]\s+\.bm-runs-index\s*\{[^}]*background:\s*linear-gradient\(165deg,\s*#1b2734,\s*#10151d\s+40%\)/);
  assert.match(runBrowserCss, /\.bm-runs-body\s*\{[^}]*background-color:\s*var\(--run-bg\)/);

  // Compositor promotion & print reset in scroll-perf.css
  const promotedSelectors = [
    ".agent-inspector .ai-body:not([data-tab=\"trace\"]):not([data-tab=\"cove\"])",
    ".agent-inspector .ai-log",
    ".agent-inspector .ai-node-scroll",
    ".bm-runs-body",
  ];
  const printStart = scrollPerfCss.indexOf("@media print {");
  assert.ok(printStart > 0);
  const activePart = scrollPerfCss.slice(0, printStart);
  const printPart = scrollPerfCss.slice(printStart);
  for (const selector of promotedSelectors) {
    assert.ok(activePart.includes(selector), `expected ${selector} in scroll-perf.css promotion rules`);
    assert.ok(printPart.includes(selector), `expected ${selector} in scroll-perf.css @media print reset`);
  }

  // Root viewport rubber-banding suppressed in index.css reset layer
  const resetBodies = extractRuleBodies(indexCss, /html,\s*body\b/);
  assert.ok(resetBodies.some(body => /overscroll-behavior\s*:\s*none/.test(body)));
});

test("TraceView suppresses row hover preview churn during active .ai-log scrolling and resumes after settle", async () => {
  const mkEvent = (sequence: number): CareerTaskEvent => ({
    at: new Date(1766000000000 + sequence * 1000).toISOString(),
    sequence,
    kind: "tool_call",
    detail: `tool_${sequence}`,
    trace: { generation: 1 },
  });
  const events = [mkEvent(1), mkEvent(2), mkEvent(3)];
  const budget = { maxModelCalls: 3, maxToolCalls: 4, maxActiveMs: 10_000 };
  const usage = { modelCalls: 1, toolCalls: 3, activeMs: 300 };
  const task: CareerTask = {
    id: "trace-scroll-task",
    ownerId: "11111111-1111-4111-8111-111111111111",
    workspaceKey: "main",
    status: "completed",
    objective: "test",
    revision: 1,
    createdAt: "now",
    updatedAt: "now",
    events,
    budget,
    usage,
    job: { title: "Engineer", company: "Acme", description: "desc" },
    resume: { id: "doc", name: "Resume", sourceFingerprint: "fp", fields: [] },
    directories: [],
    evidence: [],
    facts: [],
    materials: [],
    runtimeBinding: { id: "native:codex", label: "Codex", location: "unknown" },
  };
  const trace = projectTrace(events);
  const current = trace.rows.at(-1)!;
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const t = (zh: string) => zh;

  try {
    await React.act(async () => {
      root.render(
        <div className="agent-inspector">
          <TraceView
            task={task}
            t={t}
            trace={trace}
            complete={trace}
            current={current}
            tab="trace"
            canBranch={false}
            busy={false}
            playing={false}
            showRestore={false}
            onSelect={() => {}}
            onTab={() => {}}
            onRestore={() => {}}
          />
        </div>,
      );
    });

    const log = host.querySelector<HTMLElement>(".ai-log")!;
    const row = host.querySelector<HTMLLIElement>('ol.ai-tree > li[data-event="2"]')!;
    assert.ok(log && row);

    // Baseline: pointerover triggers React onPointerEnter and sets data-preview="true" when idle
    await React.act(async () => {
      row.dispatchEvent(new dom.PointerEvent("pointerover", { bubbles: true }));
    });
    assert.equal(row.getAttribute("data-preview"), "true");

    // Active scroll clears preview and suppresses subsequent pointerover within 120ms window
    await React.act(async () => {
      log.dispatchEvent(new dom.Event("scroll", { bubbles: false }));
    });
    assert.equal(row.getAttribute("data-preview"), "false");

    await React.act(async () => {
      row.dispatchEvent(new dom.PointerEvent("pointerover", { bubbles: true }));
    });
    assert.equal(row.getAttribute("data-preview"), "false", "hover must be suppressed during active scroll");

    // After 120ms scroll settle, pointerover resumes normally
    await React.act(async () => {
      await delay(145);
      row.dispatchEvent(new dom.PointerEvent("pointerover", { bubbles: true }));
    });
    assert.equal(row.getAttribute("data-preview"), "true", "hover should resume after scroll settles");
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
  }
});
