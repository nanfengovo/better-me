import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import {
  AgentExecutionSummarySchema,
  type AgentExecutionEvent,
} from "@better-me/agent-contracts";
import { agentCharacterEffortAssetPath } from "@better-me/agent-contracts/agent-character-art";
import type { LlmConfig } from "@better-me/core";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css")
      ? { format: "module", source: "", shortCircuit: true }
      : nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://agent-execution-visualizer-fixture.invalid" });
Object.defineProperty(dom, "matchMedia", {
  configurable: true,
  value: () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }),
});

const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  MouseEvent: dom.MouseEvent,
  KeyboardEvent: dom.KeyboardEvent,
  CustomEvent: dom.CustomEvent,
  MutationObserver: dom.MutationObserver,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  getComputedStyle: dom.getComputedStyle.bind(dom),
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  });
}

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const {
  createInitialExecutionState,
  applyExecutionEvent,
  extractStreamingReplyPreview,
  summarizeExecutionState,
  executionStateFromSummary,
} = await import("../src/components/agent-visualizer/execution-state.ts");
const {
  AgentExecutionVisualizer,
  resetCrabCompanionPreferenceForTests,
} = await import("../src/components/agent-visualizer/AgentExecutionVisualizer.tsx");
const { resolveCompanionPersona } = await import("../src/components/agent-visualizer/PixelCrabCompanion.tsx");
const { AgentReplyMeta } = await import("../src/components/AgentReplyMeta.tsx");
const { AgentCompanion } = await import("../src/components/AgentCompanion.tsx");
const { AgentWorkspace } = await import("../src/components/AgentWorkspace.tsx");

test("incremental JSON preview preserves every prefix across fences, escapes and replayed sequence numbers", () => {
  const expected = 'row\nquoted "text", backslash \\, slash /, Unicode 😀, tab\tend';
  const encoded = JSON.stringify(expected).replace("😀", "\\ud83d\\ude00");
  const wire = '```json\n{"kind":"reply","content":' + encoded + ',"actions":[]}\n```';
  for (const width of [1, 2, 3, 5, 11, 23, 37]) {
    let state = createInitialExecutionState();
    for (let index = 0; index < wire.length; index += width) {
      const event = { type: "text_delta" as const, taskId: "incremental", seq: index + 1,
        timestamp: "2026-12-09T00:00:00Z", text: wire.slice(index, index + width) };
      state = applyExecutionEvent(state, event);
      assert.equal(state.streamingPreviewText, extractStreamingReplyPreview(wire.slice(0, index + width)));
      assert.equal(applyExecutionEvent(state, event), state);
    }
    assert.equal(state.streamingPreviewText, expected);
    assert.equal(state.rawOutputText, wire);
  }
});

test("chunked stream retains every line, surrogate pair and JSON escape across boundaries", () => {
  const expected = "a".repeat(4095) + "😀" + "b".repeat(4110) + "\n" + "line 😀\n".repeat(1800);
  for (const wire of [expected, JSON.stringify({ kind: "reply", content: expected }).replaceAll("😀", "\\ud83d\\ude00")]) {
    let state = createInitialExecutionState();
    for (let i = 0; i < wire.length; i += 29) {
      state = applyExecutionEvent(state, {
        type: "text_delta", taskId: "long-stream", seq: i + 1,
        timestamp: "2026-12-09T00:00:00Z", text: wire.slice(i, i + 29),
      });
      assert.equal((state.previewBlocks ?? []).join("") + state.previewTail, state.streamingPreviewText);
    }
    assert.equal(state.rawOutputText, wire);
    assert.equal(state.streamingPreviewText, expected);
    assert.ok((state.previewBlocks?.length ?? 0) > 3);
    for (const block of state.previewBlocks ?? []) assert.ok(!/[\uD800-\uDBFF]$/.test(block));
  }
});

const originalFetch = globalThis.fetch;

async function flush(action: () => void = () => {}) {
  await act(async () => {
    action();
    await nextTurn();
    await nextTurn();
  });
}

test.afterEach(() => {
  dom.localStorage.clear();
  resetCrabCompanionPreferenceForTests();
  globalThis.fetch = originalFetch;
});

test("applyExecutionEvent deterministically reduces all 9 event types and round-trips AgentExecutionSummarySchema", () => {
  let state = createInitialExecutionState({
    taskId: "ct_0123456789abcdef0123456789abcdef",
    providerLabel: "Antigravity · 4 Neon",
    model: "gemini-4-neon-high",
    effort: "high",
  });
  assert.equal(state.phase, "idle");
  assert.equal(state.isThinkingActive, false);

  const events: AgentExecutionEvent[] = [
    {
      seq: 1,
      taskId: "ct_0123456789abcdef0123456789abcdef",
      timestamp: "2026-12-06T12:00:00.000Z",
      type: "phase",
      phase: "thinking",
      detail: "正在拆解岗位核心胜任力…",
    },
    {
      seq: 2,
      taskId: "ct_0123456789abcdef0123456789abcdef",
      timestamp: "2026-12-06T12:00:01.100Z",
      type: "thought_delta",
      text: "1. 提取字节 AI IDE 岗位三大指标。\n2. 比对候选人第 2 段经历的量化缺口。\n",
    },
    {
      seq: 3,
      taskId: "ct_0123456789abcdef0123456789abcdef",
      timestamp: "2026-12-06T12:00:02.600Z",
      type: "thought_delta",
      text: "3. 准备检索历史性能基线证据并校验 A4 单页页高。",
    },
    {
      seq: 4,
      taskId: "ct_0123456789abcdef0123456789abcdef",
      timestamp: "2026-12-06T12:00:02.650Z",
      type: "plan_update",
      entries: [
        { content: "读取简历 JSON 与目标 JD", status: "in_progress", priority: "high" },
        { content: "无损改写并核验单页高度", status: "pending", priority: "medium" },
      ],
    },
    {
      seq: 5,
      taskId: "ct_0123456789abcdef0123456789abcdef",
      timestamp: "2026-12-06T12:00:02.700Z",
      type: "tool_call",
      toolCall: {
        toolCallId: "tc_read_1",
        name: "read_resume_context",
        title: "读取当前简历 JSON 与目标 JD",
        kind: "read",
        status: "in_progress",
        startedAt: "2026-12-06T12:00:02.700Z",
        locations: [{ path: "resume/experience.json", line: 18 }],
        inputPreview: '{"section":"experience[0..2]"}',
      },
    },
    {
      seq: 6,
      taskId: "ct_0123456789abcdef0123456789abcdef",
      timestamp: "2026-12-06T12:00:02.810Z",
      type: "tool_call_update",
      toolCallId: "tc_read_1",
      status: "completed",
      finishedAt: "2026-12-06T12:00:02.810Z",
      durationMs: 110,
      outputPreview: "已载入 3 段项目经历与 9 项岗位核心指标。",
    },
    {
      seq: 7,
      taskId: "ct_0123456789abcdef0123456789abcdef",
      timestamp: "2026-12-06T12:00:03.200Z",
      type: "usage_update",
      usedTokens: 84_000,
      contextWindow: 100_000,
      thoughtTokens: 640,
      inputTokens: 12_000,
      outputTokens: 420,
    },
    {
      seq: 8,
      taskId: "ct_0123456789abcdef0123456789abcdef",
      timestamp: "2026-12-06T12:00:03.400Z",
      type: "text_delta",
      text: "已完成项目经历 #2 的量化强化建议。",
    },
  ];

  for (const ev of events) {
    state = applyExecutionEvent(state, ev);
  }

  // Duplicate seq with same taskId is idempotently ignored
  const afterDup = applyExecutionEvent(state, events[1]!);
  assert.equal(afterDup, state);

  assert.equal(state.phase, "drafting");
  assert.equal(state.isThinkingActive, false);
  assert.equal(state.hasStartedOutput, true);
  assert.equal(state.thoughtNodes.length, 0);
  assert.equal(state.thoughtTokens, 640);
  assert.equal(state.planEntries.length, 2);
  assert.equal(state.toolCalls.length, 1);
  assert.equal(state.toolCalls[0]?.status, "completed");
  assert.equal(state.toolCalls[0]?.durationMs, 110);
  assert.equal(state.usedTokens, 84_000);
  assert.equal(state.contextWindow, 100_000);

  const summary = summarizeExecutionState(state);
  const parsedSummary = AgentExecutionSummarySchema.parse(summary);
  assert.equal(parsedSummary.toolCount, 1);
  assert.equal(parsedSummary.thoughtNodeCount, undefined);
  assert.equal(parsedSummary.thoughtPreview, undefined);
  assert.equal(parsedSummary.thoughtTokens, 640);

  assert.match(parsedSummary.thoughtSummary ?? "", /640 tok/);

  // Apply final completed event
  const completedState = applyExecutionEvent(state, {
    seq: 9,
    taskId: "ct_0123456789abcdef0123456789abcdef",
    timestamp: "2026-12-06T12:00:04.200Z",
    type: "completed",
    stopReason: "end_turn",
    summary: { ...parsedSummary, durationMs: 4200, thoughtDurationMs: 2600 },
  });
  assert.equal(completedState.phase, "completed");
  assert.equal(completedState.durationMs, 4200);
  assert.equal(completedState.thoughtDurationMs, 2600);

  // Rehydrate from summary
  const restored = executionStateFromSummary(summarizeExecutionState(completedState));
  assert.equal(restored.phase, "completed");
  assert.equal(restored.isThinkingActive, false);
  assert.equal(restored.thoughtNodeCount, 0);
  assert.equal(restored.toolCalls.length, 1);

  // Verify error & cancelled branches
  const errState = applyExecutionEvent(createInitialExecutionState(), {
    seq: 1,
    timestamp: "2026-12-06T12:00:05.000Z",
    type: "error",
    code: "acp_timeout",
    message: "沙箱进程响应超时",
    retryable: true,
  });
  assert.equal(errState.phase, "failed");
  assert.equal(errState.error?.code, "acp_timeout");
  assert.equal(errState.error?.retryable, true);
});

test("ReasoningTracePanel streams expanded while thinking, auto-collapses when text starts, and stays 1-click re-expandable", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);

  try {
    let state = createInitialExecutionState({ effort: "high" });
    state = applyExecutionEvent(state, {
      seq: 1,
      timestamp: "2026-12-06T12:00:00.000Z",
      type: "thought_delta",
      text: "1. 解析目标岗位 JD\n2. 比对候选人经历缺口\n3. 制定单页无损改写策略",
    });
    state = applyExecutionEvent(state, {
      seq: 2,
      timestamp: "2026-12-06T12:00:02.600Z",
      type: "usage_update",
      usedTokens: 32_000,
      contextWindow: 100_000,
      thoughtTokens: 640,
    });
    // Ensure 2.6s thought duration recorded as thinking window closes
    state = { ...state, thoughtDurationMs: 2600 };

    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "dark" } },
          h(AgentExecutionVisualizer, { state, live: true, variant: "compact" }),
        ),
      );
    });

    // Zero localStorage writes on mount!
    assert.equal(dom.localStorage.length, 0, "mounting visualizer must never write to localStorage");

    const toggle = dom.document.querySelector<HTMLButtonElement>('[data-testid="reasoning-trace-toggle"]');
    assert.ok(toggle);
    assert.equal(toggle.getAttribute("aria-expanded"), "true", "expanded while actively thinking");
    assert.ok(dom.document.querySelector('[data-testid="reasoning-trace-body"]'));
    assert.doesNotMatch(dom.document.body.textContent ?? "", /解析目标岗位 JD/);

    // Stream first text_delta at 2.6s -> ReasoningTracePanel MUST auto-collapse into crisp 1-line summary!
    state = applyExecutionEvent(state, {
      seq: 3,
      timestamp: "2026-12-06T12:00:02.600Z",
      type: "text_delta",
      text: "这是改写后的第二段项目经历：",
    });

    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "dark" } },
          h(AgentExecutionVisualizer, { state, live: true, variant: "compact" }),
        ),
      );
    });

    assert.equal(toggle.getAttribute("aria-expanded"), "false", "auto-collapses when drafting text starts");
    assert.equal(dom.document.querySelector('[data-testid="reasoning-trace-body"]'), null);
    assert.match(toggle.textContent ?? "", /已深度思考 2\.6s · 640 tok/);

    // Always 1-click re-expandable!
    await flush(() => toggle.click());
    assert.equal(toggle.getAttribute("aria-expanded"), "true", "1-click re-expands collapsed thoughts");
    assert.ok(dom.document.querySelector('[data-testid="reasoning-trace-body"]'));
    assert.doesNotMatch(dom.document.body.textContent ?? "", /制定单页无损改写策略/);
  } finally {
    await flush(() => root.unmount());
  }
});

test("ToolCallTimeline renders running shimmer -> completed latency transition, compact I/O accordion, and wide Step Inspector", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);

  try {
    let state = createInitialExecutionState();
    state = applyExecutionEvent(state, {
      seq: 1,
      timestamp: "2026-12-06T12:00:01.000Z",
      type: "tool_call",
      toolCall: {
        toolCallId: "step_fit",
        name: "agy_verify_page_fit",
        title: "校验 A4 单页填充率",
        kind: "audit",
        status: "in_progress",
        startedAt: "2026-12-06T12:00:01.000Z",
        locations: [{ path: "apps/web/src/resume/page.tsx", line: 42 }],
        inputPreview: '{"paper":"A4","maxPageRatio":0.98}',
      },
    });

    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(AgentExecutionVisualizer, { state, live: true, variant: "compact" }),
        ),
      );
    });

    const card = dom.document.querySelector<HTMLElement>('[data-testid="tool-card-step_fit"]');
    assert.ok(card);
    assert.ok(card.classList.contains("is-running"), "in_progress tool card carries GPU shimmer class");
    assert.equal(card.getAttribute("data-tool-status"), "in_progress");
    assert.match(card.textContent ?? "", /核验/);
    assert.match(card.textContent ?? "", /⏳/);

    // Transition running -> completed (240ms)
    state = applyExecutionEvent(state, {
      seq: 2,
      timestamp: "2026-12-06T12:00:01.240Z",
      type: "tool_call_update",
      toolCallId: "step_fit",
      status: "completed",
      finishedAt: "2026-12-06T12:00:01.240Z",
      durationMs: 240,
      outputPreview: "单页填充率 94.2%，底部留白 14.8mm，零溢出。",
    });

    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(AgentExecutionVisualizer, { state, live: true, variant: "compact" }),
        ),
      );
    });

    assert.equal(card.classList.contains("is-running"), false);
    assert.equal(card.getAttribute("data-tool-status"), "completed");
    assert.match(card.textContent ?? "", /✓ 240ms/);
    assert.equal(dom.document.querySelector('[data-testid="tool-io-step_fit"]'), null);

    // Click compact card button -> opens inline I/O accordion
    const cardBtn = card.querySelector<HTMLButtonElement>("button")!;
    await flush(() => cardBtn.click());
    const accordion = dom.document.querySelector<HTMLElement>('[data-testid="tool-io-step_fit"]');
    assert.ok(accordion, "clicking step in compact sidebar reveals inline I/O preview");
    assert.match(accordion.textContent ?? "", /maxPageRatio/);
    assert.match(accordion.textContent ?? "", /单页填充率 94\.2%/);
    assert.match(accordion.textContent ?? "", /resume\/page\.tsx:42/);

    // Render in wide mode -> exposes side-by-side Step Inspector
    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(AgentExecutionVisualizer, { state, live: true, variant: "wide" }),
        ),
      );
    });
    const inspector = dom.document.querySelector<HTMLElement>('[data-testid="tool-step-inspector"]');
    assert.ok(inspector, "wide mode renders side-by-side Step Inspector");
    assert.match(inspector.textContent ?? "", /agy_verify_page_fit/);
    assert.match(inspector.textContent ?? "", /单页填充率 94\.2%/);
  } finally {
    await flush(() => root.unmount());
  }
});

test("PixelCrabCompanion switches poses, activates cosmic nebula on xhigh, reacts to 84% sweat & 96% warning, and toggles cleanly via 🦀", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);

  const renderState = async (
    phase: "thinking" | "reading" | "searching" | "executing" | "subagent" | "drafting" | "completed" | "failed",
    usedTokens = 38_000,
    effort: "high" | "xhigh" = "high",
  ) => {
    const state = {
      ...createInitialExecutionState({ phase, effort }),
      appliedEffort: effort,
      usedTokens,
      contextWindow: 100_000,
    };
    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "dark" } },
          h(AgentExecutionVisualizer, { state, live: true, variant: "compact", effort }),
        ),
      );
    });
  };

  try {
    // 1. Thinking + xhigh cosmic nebula stage
    await renderState("thinking", 38_000, "xhigh");
    let crab = dom.document.querySelector<HTMLElement>('[data-testid="pixel-crab-companion"]')!;
    assert.equal(crab.getAttribute("data-crab-pose"), "thinking");
    assert.equal(crab.getAttribute("data-stage-theme"), "nebula", "xhigh effort switches stage to purple-gold nebula");
    assert.ok(dom.document.querySelector('[data-testid="pixel-prop-thinking"]'));
    assert.equal(dom.document.querySelector('[data-testid="pixel-crab-sweat"]'), null);
    assert.equal(dom.localStorage.length, 0, "still zero localStorage writes before explicit toggle click");

    // 2. Reading pose (glowing pixel document)
    await renderState("reading");
    crab = dom.document.querySelector<HTMLElement>('[data-testid="pixel-crab-companion"]')!;
    assert.equal(crab.getAttribute("data-crab-pose"), "reading");
    assert.ok(dom.document.querySelector('[data-testid="pixel-prop-reading"]'));

    // 3. Executing pose (alternating claws on mini pixel keyboard)
    await renderState("executing");
    crab = dom.document.querySelector<HTMLElement>('[data-testid="pixel-crab-companion"]')!;
    assert.equal(crab.getAttribute("data-crab-pose"), "executing");
    assert.ok(dom.document.querySelector('[data-testid="pixel-prop-executing"]'));

    // 4. Subagent pose (spawns 2 baby pixel crabs)
    await renderState("subagent");
    crab = dom.document.querySelector<HTMLElement>('[data-testid="pixel-crab-companion"]')!;
    assert.equal(crab.getAttribute("data-crab-pose"), "subagent");
    assert.ok(dom.document.querySelector('[data-testid="pixel-baby-crabs"]'), "subagent pose spawns 2 baby pixel crabs");

    // 5. Completed pose (raises both L-shaped claws celebrating)
    await renderState("completed");
    crab = dom.document.querySelector<HTMLElement>('[data-testid="pixel-crab-companion"]')!;
    assert.equal(crab.getAttribute("data-crab-pose"), "completed");
    assert.ok(dom.document.querySelector('[data-testid="pixel-prop-completed"]'));

    // 6. Context watermark at 84% -> coral-red + animated pixel sweat drop!
    await renderState("executing", 84_000);
    crab = dom.document.querySelector<HTMLElement>('[data-testid="pixel-crab-companion"]')!;
    assert.equal(crab.getAttribute("data-context-pressure"), "sweat");
    assert.equal(crab.getAttribute("data-context-pct"), "84");
    assert.ok(dom.document.querySelector('[data-testid="pixel-crab-sweat"]'), "84% context renders pixel sweat drops");
    assert.equal(dom.document.querySelector('[data-testid="pixel-crab-warning"]'), null);
    assert.match(crab.textContent ?? "", /84%.*💧/);

    // 7. Context watermark at 96% -> critical flashing + ⚠️ warning badge!
    await renderState("executing", 96_000);
    crab = dom.document.querySelector<HTMLElement>('[data-testid="pixel-crab-companion"]')!;
    assert.equal(crab.getAttribute("data-context-pressure"), "critical");
    assert.equal(crab.getAttribute("data-context-pct"), "96");
    assert.ok(dom.document.querySelector('[data-testid="pixel-crab-sweat"]'));
    assert.ok(dom.document.querySelector('[data-testid="pixel-crab-warning"]'), "96% context renders pixel warning badge");
    assert.match(crab.textContent ?? "", /96%.*⚠️/);

    // 8. 🦀 Companion Toggle hides and restores PixelCrabCompanion cleanly
    const crabToggle = dom.document.querySelector<HTMLButtonElement>('[data-testid="pixel-crab-toggle"]')!;
    assert.equal(crabToggle.getAttribute("aria-pressed"), "true");
    await flush(() => crabToggle.click());
    assert.equal(crabToggle.getAttribute("aria-pressed"), "false");
    assert.equal(dom.document.querySelector('[data-testid="pixel-crab-companion"]'), null, "clicking 🦀 hides stage strip");
    assert.equal(dom.localStorage.getItem("betterme.visualizer.crabCompanion"), "false");

    await flush(() => crabToggle.click());
    assert.equal(crabToggle.getAttribute("aria-pressed"), "true");
    assert.ok(dom.document.querySelector('[data-testid="pixel-crab-companion"]'), "clicking 🦀 again restores stage strip");
    assert.equal(dom.localStorage.getItem("betterme.visualizer.crabCompanion"), "true");
  } finally {
    await flush(() => root.unmount());
  }
});

test("the live character uses the streamed applied form and falls back to Default when unavailable", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const fixture = dom.document.getElementById("fixture")!;
  const root = createRoot(fixture);
  let state = createInitialExecutionState({ phase: "thinking", model: "deepseek-reasoner", effort: "low" });
  const render = () => flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "dark" } },
    h(AgentExecutionVisualizer, { state, live: true, effort: "low" }),
  )));
  const art = () => fixture.querySelector(".agent-pet-character img")?.getAttribute("src");
  const stamp = new Date().toISOString();

  try {
    await render();
    assert.equal(art(), "/agent-characters/local/agent-speed/deepseek/think.webp");
    state = applyExecutionEvent(state, { type: "effort_applied", seq: 1, timestamp: stamp, effort: "max" });
    await render();
    assert.equal(art(), `/${agentCharacterEffortAssetPath("deepseek", "xhigh")}`);
    assert.equal(fixture.querySelector(".bm-exec-model-pill")?.textContent, "deepseek-reasoner · Max");
    state = applyExecutionEvent(state, { type: "effort_applied", seq: 2, timestamp: stamp, effort: null });
    await render();
    assert.equal(art(), "/agent-characters/local/agent-speed/deepseek/think.webp");
    assert.equal(fixture.querySelector(".bm-exec-model-pill")?.textContent, "deepseek-reasoner");
  } finally {
    await flush(() => root.unmount());
  }
});

test("AgentReplyMeta supports provider === 'antigravity' with effort pill and formatted duration, and AgentCompanion streams live + post-run traces", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);

  try {
    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "dark" } },
          h(AgentReplyMeta, {
            compact: true,
            isDark: true,
            meta: {
              provider: "antigravity",
              providerLabel: "Antigravity · gemini-4-neon-xhigh",
              model: "gemini-4-neon-xhigh",
              source: "agent-host",
              status: "ready",
              observedAt: "2026-12-06T12:00:05.000Z",
              effort: "xhigh",
              durationMs: 4200,
            },
          }),
        ),
      );
    });

    const providerEl = dom.document.querySelector(".agent-reply-provider")!;
    assert.equal(providerEl.textContent?.trim(), "Antigravity");
    assert.ok(providerEl.className.includes("tone-antigravity"));
    assert.equal(dom.document.querySelector(".agent-reply-effort")?.textContent?.trim(), "Extra");
    assert.equal(dom.document.querySelector(".agent-reply-duration")?.textContent?.trim(), "4.2s");

    // Verify AgentCompanion live onExecutionEvent + post-run collapsed visualizer
    let resolveTurn: ((reply: { id: string; role: "assistant"; content: string; meta: NonNullable<Parameters<typeof AgentReplyMeta>[0]["meta"]> }) => void) | undefined;
    let emitEvent: ((ev: AgentExecutionEvent) => void) | undefined;
    const llmConfig: LlmConfig = {
      provider: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "fixture-key",
      model: "gemini-4-neon",
      temperature: 0.2,
    };

    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(AgentCompanion, {
            workspaceKey: "visualizer-companion-e2e",
            llmConfig,
            onOpenWorkspace() {},
            onOpenAiConfig() {},
            sendChat: async (params) => {
              emitEvent = params.onExecutionEvent;
              return await new Promise((resolve) => {
                resolveTurn = resolve;
              });
            },
          }),
        ),
      );
    });

    await flush(() => {
      dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click();
    });

    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(
        textarea,
        "帮我强化第 2 段经历",
      );
      textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => {
      dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click();
    });

    const loadingHost = dom.document.querySelector('[role="status"].agent-companion-chat-loading');
    assert.ok(loadingHost, "keeps accessible .agent-companion-chat-loading status container");
    assert.ok(loadingHost.querySelector('[data-testid="agent-execution-visualizer"][data-live="true"]'));

    await flush(() => {
      emitEvent?.({
        seq: 1,
        timestamp: "2026-12-06T12:00:01.000Z",
        type: "tool_call",
        toolCall: {
          toolCallId: "tc_live_1",
          name: "read_resume",
          title: "读取候选人简历结构",
          kind: "read",
          status: "in_progress",
          startedAt: "2026-12-06T12:00:01.000Z",
        },
      });
    });

    assert.equal(
      loadingHost.querySelector('[data-testid="pixel-crab-companion"]')?.getAttribute("data-crab-pose"),
      "reading",
    );

    await flush(() => {
      resolveTurn?.({
        id: "reply_acp_1",
        role: "assistant",
        content: "已完成第 2 段项目经历的量化指标强化。",
        meta: {
          provider: "antigravity",
          providerLabel: "Antigravity · 4 Neon",
          model: "gemini-4-neon-high",
          source: "agent-host",
          status: "ready",
          observedAt: "2026-12-06T12:00:04.200Z",
          effort: "high",
          durationMs: 3200,
          executionSummary: {
            providerLabel: "Antigravity · 4 Neon",
            model: "gemini-4-neon-high",
            effort: "high",
            durationMs: 3200,
            thoughtDurationMs: 1800,
            thoughtPreview: "1. 读取简历\n2. 核对指标",
            thoughtNodeCount: 2,
            thoughtTokens: 410,
            toolCount: 1,
            toolCalls: [
              {
                toolCallId: "tc_live_1",
                name: "read_resume",
                title: "读取候选人简历结构",
                kind: "read",
                status: "completed",
                startedAt: "2026-12-06T12:00:01.000Z",
                finishedAt: "2026-12-06T12:00:01.150Z",
                durationMs: 150,
              },
            ],
          },
        },
      });
    });

    const postRunToggle = dom.document.querySelector<HTMLButtonElement>('[data-testid="execution-postrun-toggle"]');
    assert.ok(postRunToggle, "completed assistant message renders collapsed post-run visualizer");
    assert.equal(postRunToggle.getAttribute("aria-expanded"), "false");
    assert.match(postRunToggle.textContent ?? "", /思考 1\.8s · 1 步工具调用/);

    await flush(() => postRunToggle.click());
    assert.equal(postRunToggle.getAttribute("aria-expanded"), "true");
    assert.ok(dom.document.querySelector('[data-testid="tool-card-tc_live_1"]'));
    assert.doesNotMatch(dom.document.body.textContent??"",/核对指标/,"legacy private summary must not render");
  } finally {
    await flush(() => root.unmount());
  }
});

test("AgentWorkspace preserves user draft and references in composer when sendChat fails with HTTP 409", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const llmConfig: LlmConfig = {
    provider: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey: "fixture-key",
    model: "gemini-4-neon",
    temperature: 0.2,
  };

  try {
    await flush(() => {
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(AgentWorkspace, {
            workspaceKey: "workspace-409-draft-test",
            job: { title: "AI 前端工程师", company: "样例企业", description: "负责 IDE 交互与性能优化。" },
            resume: null,
            llmConfig,
            initialReference: { type: "resume_text", sourceLabel: "项目经历", text: "首屏体积缩减 38%" },
            onOpenConfig() {},
            onNavigateToResume() {},
            onApplyToResume() {},
            sendChat: async () => {
              throw new Error("任务未接受本次操作（HTTP 409）；输入保留，没有自动重发。");
            },
          }),
        ),
      );
    });

    const composer = dom.document.querySelector<HTMLTextAreaElement>("textarea.agent-chat-textarea")!;
    assert.ok(composer);
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(
        composer,
        "请结合岗位要求评估我的性能优化亮点",
      );
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });

    const sendBtn = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "发送",
    )!;
    await flush(() => sendBtn.click());

    const errorNotice = dom.document.querySelector('[data-testid="agent-local-error-notice"]');
    assert.ok(errorNotice, "HTTP 409 local pre-dispatch failure renders compact error notice card");
    assert.match(errorNotice.textContent ?? "", /HTTP 409/);
    assert.doesNotMatch(
      dom.document.body.textContent ?? "",
      /未记录 Provider|没有可验证的模型来源/,
      "local pre-dispatch failure does not emit misleading unverified model provenance badges",
    );
    assert.equal(
      composer.value,
      "请结合岗位要求评估我的性能优化亮点",
      "composer restores user draft when send fails with HTTP 409",
    );
    assert.equal(
      dom.document.querySelector('[aria-label="待发送的上下文附件"]')?.textContent?.trim() !== "",
      true,
    );
    assert.match(
      dom.document.querySelector('[aria-label="待发送的上下文附件"]')?.textContent ?? "",
      /首屏体积缩减 38%/,
      "pending reference stays preserved alongside draft",
    );
  } finally {
    await flush(() => root.unmount());
  }
});

test("resolveCompanionPersona & AgentExecutionVisualizer match companion animation and icon to active provider/model", async () => {
  assert.equal(resolveCompanionPersona({ provider: "antigravity", modelLabel: "gemini-4-hydrogen-low" }), "antigravity");
  assert.equal(resolveCompanionPersona({ provider: "antigravity", modelLabel: "gemini-pro-orchestrator-neon" }), "orchestrator");
  assert.equal(resolveCompanionPersona({ provider: "antigravity", modelLabel: "claude-opus-5-5" }), "claude");
  assert.equal(resolveCompanionPersona({ provider: "gemini-cli", modelLabel: "gemini-3.1-pro-preview" }), "gemini");
  assert.equal(resolveCompanionPersona({ provider: "codex", modelLabel: "gpt-6.2-sol" }), "codex");
  assert.equal(resolveCompanionPersona({ provider: "ollama", modelLabel: "gemma4:e2b-it-qat" }), "local");

  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  try {
    const cases: Array<{
      provider: string;
      model: string;
      expectedPersona: string;
      expectedGlyph: string;
      expectedHeadlineRe: RegExp;
    }> = [
      { provider: "antigravity", model: "gemini-4-hydrogen-low", expectedPersona: "antigravity", expectedGlyph: "🛸", expectedHeadlineRe: /反重力推理完成/ },
      { provider: "antigravity", model: "gemini-pro-orchestrator-neon", expectedPersona: "orchestrator", expectedGlyph: "🪐", expectedHeadlineRe: /星群编排收敛完毕/ },
      { provider: "antigravity", model: "claude-opus-5-5", expectedPersona: "claude", expectedGlyph: "🦀", expectedHeadlineRe: /举钳庆祝/ },
      { provider: "gemini-cli", model: "gemini-3.1-pro-preview", expectedPersona: "gemini", expectedGlyph: "✦", expectedHeadlineRe: /双子星推理完成/ },
      { provider: "codex", model: "gpt-6.2-sol", expectedPersona: "codex", expectedGlyph: "⚡", expectedHeadlineRe: /矩阵推理执行完毕/ },
      { provider: "ollama", model: "gemma4:e2b-it-qat", expectedPersona: "local", expectedGlyph: "🧠", expectedHeadlineRe: /本机算力推理完成/ },
    ];

    for (const item of cases) {
      const state = createInitialExecutionState({
        phase: "completed",
        providerLabel: item.provider,
        model: item.model,
      });
      await flush(() => {
        root.render(
          h(
            UiPreferencesProvider,
            { initialPreferences: { locale: "zh", theme: "dark" } },
            h(AgentExecutionVisualizer, { state, live: true, variant: "compact", provider: item.provider, modelLabel: item.model }),
          ),
        );
      });
      const stage = dom.document.querySelector<HTMLElement>('[data-testid="pixel-crab-companion"]')!;
      const toggle = dom.document.querySelector<HTMLButtonElement>('[data-testid="pixel-crab-toggle"]')!;
      assert.equal(stage.getAttribute("data-companion-persona"), item.expectedPersona);
      assert.ok(toggle.textContent?.includes(item.expectedGlyph));
      assert.match(stage.textContent ?? "", item.expectedHeadlineRe);
    }
  } finally {
    await flush(() => root.unmount());
  }
});

test("live execution uses the running model's character and respects the stage toggle", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const fixture = dom.document.getElementById("fixture")!;
  const root = createRoot(fixture);
  const gemma = "betterme-eval-gemma4-e2b-ctx65536-20261112:latest";
  const theater = () => fixture.querySelector(".bm-pixel-crab-theater");

  async function render(model: string, phase: "thinking" | "executing", providerLabel?: string) {
    await flush(() => {
      root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } },
        h(AgentExecutionVisualizer, {
          state: createInitialExecutionState({ phase, model, providerLabel }),
          live: true,
          modelLabel: "gemini-4-hydrogen-low",
        }),
      ));
    });
  }

  try {
    await render(gemma, "thinking");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/bundled/local-v3.webp");
    assert.equal(theater()?.querySelector("svg"), null);
    assert.equal(fixture.querySelector(".bm-exec-model-pill")?.textContent, gemma);

    await render("qwen3:8b", "executing", "Ollama");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/local/agent-speed/qwen/focus.webp");

    await render("internal-opus", "executing", "Ollama");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/bundled/local-v3.webp");

    await render("Antigravity · 4 Hydrogen · Low", "thinking");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/bundled/antigravity-v3.webp");

    await render("gemini-4-hydrogen-low", "executing", "Antigravity (synthetic profile)");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/bundled/antigravity-v3.webp");

    await render("claude-opus-5-5", "executing", "Antigravity");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/bundled/antigravity-v3.webp");

    await render("Codex · 6.2 Sol", "thinking");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/local/agent-speed/gpt/think.webp");

    await render("Claude Code · Opus 5.5", "thinking");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/local/agent-speed/claude/think.webp");

    await render("Gemini CLI · 3.1 Pro", "executing");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/local/agent-speed/gemini/focus.webp");

    await render("BetterMe Agent", "thinking");
    assert.equal(theater()?.querySelector("img")?.getAttribute("src"), "/agent-characters/bundled/betterme-v3.webp");

    await flush(() => fixture.querySelector<HTMLButtonElement>('[data-testid="pixel-crab-toggle"]')!.click());
    assert.equal(theater(), null);
    await render(gemma, "executing", "Ollama");
    assert.equal(theater(), null);
  } finally {
    await flush(() => root.unmount());
  }
});

test("extractStreamingReplyPreview incrementally decodes free_chat JSON replies without flashing raw JSON", () => {
  assert.equal(extractStreamingReplyPreview('{"kind":"reply",'), "");
  assert.equal(
    extractStreamingReplyPreview('{"kind":"reply","content":"你好！\\n\\n我是 \\"Gemini\\"\\u4e2d'),
    '你好！\n\n我是 "Gemini"中',
  );
  assert.equal(
    extractStreamingReplyPreview('{"kind":"reply","content":"完整回复。","actions":[]}'),
    "完整回复。",
  );
  assert.equal(extractStreamingReplyPreview("普通流式文本预览"), "普通流式文本预览");
});

test("provisional prose never becomes JSON preview and clears on retry or rejected model attempt", () => {
  const at = new Date().toISOString();
  let state = createInitialExecutionState();
  state = applyExecutionEvent(state, { seq: 1, timestamp: at, taskId: "task", type: "text_delta", text: "{可见草稿}", provisionalProse: true });
  assert.equal(state.streamingPreviewText, "{可见草稿}");
  assert.equal(state.rawOutputText, "");
  state = applyExecutionEvent(state, { seq: 2, timestamp: at, taskId: "task", type: "model_finished", ok: false });
  assert.equal(state.streamingPreviewText, "");
  state = applyExecutionEvent(state, { seq: 3, timestamp: at, taskId: "task", type: "text_delta", text: "第二段", provisionalProse: true });
  state = applyExecutionEvent(state, { seq: 4, timestamp: at, taskId: "task", type: "phase", phase: "thinking" });
  assert.equal(state.streamingPreviewText, "");
  assert.equal(state.previewHasText, false);
});
