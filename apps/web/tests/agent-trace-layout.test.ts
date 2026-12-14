import assert from "node:assert/strict";
import test from "node:test";
import { careerRuntimeBinding, type CareerTaskEvent } from "@better-me/agent-contracts";
import { activityGroups, representative, treeEntries } from "../src/components/agent-inspector/trace-layout";
import { projectTrace } from "../src/components/agent-inspector/trace-model";

function event(sequence: number, ms: number, kind: CareerTaskEvent["kind"], trace?: CareerTaskEvent["trace"]): CareerTaskEvent {
  return { sequence, at: new Date(ms).toISOString(), kind, detail: "", trace };
}

test("idle time stays empty and every coincident event can own its square", () => {
  const trace = projectTrace([
    event(1, 0, "created"), event(2, 1000, "model"),
    event(3, 3000, "receipt", { generation: 1, resultOf: 2, elapsedMs: 2000, outcome: "failed" }),
    event(4, 3000, "model", { generation: 1, attempt: 2 }),
    event(5, 4000, "receipt", { generation: 1, resultOf: 4, elapsedMs: 1000, outcome: "ok" }),
    event(6, 10000, "question"),
  ]);
  const groups = activityGroups(trace, trace, 10)[0]!.groups;
  assert.deepEqual(groups.map(group => [group.first, group.count]), [[1, 2], [3, 1], [4, 1]]);
  const overlap = groups[1]!.events;
  assert.deepEqual(overlap.map(row => row.event.sequence), [3, 4]);
  assert.equal(representative(overlap, trace.rows[0]!).event.sequence, 3);
  assert.equal(representative(overlap, trace.byId.get(4)!).event.sequence, 4);
  const partial = projectTrace(trace.rows.slice(0, 2).map(row => row.event));
  assert.deepEqual(activityGroups(partial, trace, 10)[0]!.groups.map(({ first, count }) => [first, count]), [[1, 1]]);
});

test("a tree keeps interleaved branches together and reveals a selected descendant", () => {
  const trace = projectTrace([
    event(1, 0, "started"), event(2, 1, "model", { generation: 1, parentSequence: 1 }),
    event(3, 2, "tool_call", { generation: 1, parentSequence: 1 }),
    event(4, 3, "receipt", { generation: 1, resultOf: 2 }), event(5, 4, "tool_result", { generation: 1, resultOf: 3 }),
  ]);
  const order = (collapsed: number[], id: number) => treeEntries(trace, new Set(collapsed), trace.byId.get(id)!).entries.map(({ row }) => row.event.sequence);
  assert.deepEqual(order([], 1), [1, 2, 4, 3, 5]);
  assert.deepEqual(order([2], 3), [1, 2, 3, 5]);
  assert.deepEqual(order([1, 2], 4), [1, 2, 4, 3, 5]);
});

test("legacy events with equal or missing timestamps stay individually addressable", () => {
  const trace = projectTrace([event(7, 0, "model"), { ...event(8, 0, "tool_result"), at: "" }, event(9, 0, "question")]);
  assert.equal(trace.span, 0);
  const lanes = activityGroups(trace, trace, 4);
  assert.deepEqual(lanes.map(lane => lane.groups.map(group => group.first)), [[0], [], [2, 3]]);
});

test("skill-catalog activity stays visible without suggesting a tool invocation", () => {
  const trace = projectTrace([{ ...event(1, 0, "decision"), chatActivity: { stage: "skills" } }]);
  const groups = activityGroups(trace, trace, 12);
  assert.equal(groups[1]!.groups.length, 0);
  assert.equal(groups[2]!.groups[0]!.events[0]!.event.sequence, 1);
});

test("trace and graph count paired, missing and replayed receipts once", async () => {
  const { traceKpis } = await import("../src/components/agent-inspector/trace-model");
  const { buildWorkflowGraph } = await import("../src/components/agent-inspector/workflow-graph");
  const request = event(1, 0, "model", { generation: 1 });
  const receipt = event(2, 1000, "receipt", { generation: 1, resultOf: 1, inputTokens: 120, outputTokens: 30, outcome: "failed" });
  for (const events of [[request, receipt], [receipt], [request, receipt, request, receipt]]) {
    const trace = projectTrace(events);
    assert.deepEqual(traceKpis(trace), { inputTokens: 120, outputTokens: 30, failures: 1, slowest: undefined });
    assert.equal(buildWorkflowGraph(trace, { status: "failed", runtimeBinding: careerRuntimeBinding({ kind: "native", runtimeId: "codex" }) }, zh => zh).summary.tokens, 120);
    assert.equal(trace.rows.length, new Set(events.map(e => e.sequence)).size);
  }
  assert.equal(traceKpis(projectTrace([request])).failures, 0);
});
