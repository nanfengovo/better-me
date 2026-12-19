import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CareerTaskEvent, CareerTaskEventTrace } from "@better-me/agent-contracts";

Object.defineProperty(globalThis, "React", { configurable: true, value: React });

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const { ContextView } = await import("../src/components/agent-inspector/ContextView");
const { projectTrace } = await import("../src/components/agent-inspector/trace-model");

const at = "2026-12-17T01:00:00.000Z";
function info(fits: boolean): NonNullable<CareerTaskEventTrace["context"]> {
  return {
    beforeBytes: 420, afterBytes: 300,
    parts: [{ kind: "history", beforeBytes: 420, afterBytes: 300, sourceIds: [] }],
    budget: { windowTokens: 100, inputLimit: 65, replyTokens: 35, estimatedInputTokens: fits ? 50 : 80, fits },
  };
}

function render(events: CareerTaskEvent[]) {
  const trace = projectTrace(events);
  type Props = Parameters<typeof ContextView>[0];
  return renderToStaticMarkup(<ContextView
    trace={trace} complete={trace}
    current={trace.byId.get(events[0]!.sequence)!}
    task={{ kind: "free_chat" } as Props["task"]}
    t={zh => zh} onSelect={() => {}} onTab={() => {}} onRestore={() => {}} traceMode="tree"
    canBranch={false} playing={false} busy={false} showRestore={false} tab="context"
  />);
}

test("a context-budget decision shows assembled bytes and explicitly says no model was called", () => {
  const html = render([{ sequence: 1, at, kind: "decision", detail: "Context budget exceeded before dispatch.",
    trace: { generation: 1, outcome: "failed", context: info(false) } }]);
  assert.match(html, /超限，未发送/);
  assert.match(html, /候选材料 → 已组装/);
  assert.doesNotMatch(html, /已送入|候选材料 → 已发送/);
  assert.match(html, /预计输入超出本次预算/);
});

test("admission, a transport error without a provider receipt, and legacy traces do not prove dispatch", () => {
  const first: CareerTaskEvent = { sequence: 1, at, kind: "model", detail: "admitted", trace: { generation: 1, context: info(true) } };
  for (const result of [
    [],
    [{ sequence: 2, at, kind: "receipt", detail: "error", trace: { generation: 1, resultOf: 1, outcome: "failed" } }],
    [{ sequence: 2, at, kind: "receipt", detail: "stale result", trace: { generation: 2, resultOf: 1, outcome: "ok", inputTokens: 55 } }],
  ] satisfies CareerTaskEvent[][]) {
    const html = render([first, ...result]);
    assert.match(html, /发送未确认/);
    assert.doesNotMatch(html, /超限，未发送|模型已返回|55 tokens/);
  }
});

test("only a paired model receipt supports a returned status; assembled totals are still estimates", () => {
  const html = render([
    { sequence: 1, at, kind: "model", detail: "admitted", trace: { generation: 1, context: info(true) } },
    { sequence: 2, at, kind: "receipt", detail: "synthetic provider result", trace: { generation: 1, resultOf: 1, outcome: "ok", inputTokens: 55 } },
  ]);
  assert.match(html, /模型已返回/);
  assert.match(html, /候选材料 → 已组装/);
  assert.match(html, /55 tokens/);
});

test("folded turns get a separate history measurement even when assembled bytes are unchanged", () => {
  const context = info(true);
  context.beforeBytes = context.afterBytes;
  context.parts[0]!.beforeBytes = context.parts[0]!.afterBytes;
  context.budget = { ...context.budget, foldedTurns: 29, historySelection: { candidateTextBytes: 4800, selectedTextBytes: 180 } };
  const event: CareerTaskEvent = { sequence: 1, at, kind: "model", detail: "", trace: { generation: 1, context } };
  const received = render([event, {
    sequence: 2, at, kind: "receipt", detail: "", trace: { generation: 1, resultOf: 1, outcome: "ok", inputTokens: 53 },
  }]);
  assert.match(received, /已折叠 29 轮较早对话/);
  assert.match(received, /授权历史正文.*4,800 → 180 B/);
  assert.match(received, /已送模型的提示词.*300 B/);
  assert.doesNotMatch(received, /原量保留/);
  const pending = render([event]);
  assert.match(pending, /已组装的提示词.*300 B/);
  assert.doesNotMatch(pending, /已送模型的提示词/);
  delete context.budget.historySelection;
  const legacy = render([event]);
  assert.match(legacy, /已折叠 29 轮较早对话/);
  assert.doesNotMatch(legacy, /授权历史正文/);
});
