import assert from "node:assert/strict";
import test from "node:test";
import type { CareerTask, CareerTaskEvent } from "@better-me/agent-contracts";
import { autoStartDecision, nextCountdown, readAutoStartPref, writeAutoStartPref } from "../src/components/agent-workspace/auto-start-model";
import { buildVerdictGrid } from "../src/components/agent-workspace/verdict-model";
import { stripCells, stripSteps, summarizeRun, windowUsage } from "../src/components/agent-workspace/live-run-model";
import { digestPreview, sentenceDiff } from "../src/components/agent-inspector/DigestPanel";

const event = (sequence: number, kind: CareerTaskEvent["kind"], trace?: CareerTaskEvent["trace"]): CareerTaskEvent =>
  ({ sequence, at: new Date(1_700_000_000_000 + sequence * 1000).toISOString(), kind, detail: "", ...(trace ? { trace } : {}) });

test("auto-start only for local, answered, valid plans", () => {
  const base = { confirmable: true, local: true, unanswered: 0, selected: 3, valid: true };
  assert.deepEqual(autoStartDecision(base), { eligible: true });
  assert.deepEqual(autoStartDecision({ ...base, local: false }), { eligible: false, reason: "cloud" });
  assert.deepEqual(autoStartDecision({ ...base, unanswered: 1 }), { eligible: false, reason: "questions" });
  assert.deepEqual(autoStartDecision({ ...base, selected: 0 }), { eligible: false, reason: "empty" });
  assert.deepEqual(autoStartDecision({ ...base, valid: false }), { eligible: false, reason: "invalid" });
  assert.deepEqual(autoStartDecision({ ...base, confirmable: false }), { eligible: false, reason: "blocked" });
});

test("countdown pauses without resetting and the preference defaults on", () => {
  assert.equal(nextCountdown(5, false), 4);
  assert.equal(nextCountdown(5, true), 5);
  assert.equal(nextCountdown(0, false), 0);
  const store = new Map<string, string>();
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
  assert.equal(readAutoStartPref(storage), true);
  writeAutoStartPref(storage, false);
  assert.equal(readAutoStartPref(storage), false);
});

test("run strip folds lifecycle noise into calls and keeps turning points", () => {
  const events = [
    event(1, "created"), event(2, "started"),
    event(3, "model", { generation: 1, digest: { title: "分析岗位与选材", input: "岗位 350B" }, memory: { recalled: 2, direct: 1, related: 1, prefixBytes: 100, budgetBytes: 5000, omitted: 1, items: [] } }),
    event(4, "receipt", { generation: 1, resultOf: 3, elapsedMs: 4000, outcome: "ok", digest: { output: "选中 2 条经历" } }),
    event(5, "tool_call", { generation: 1, outcome: "failed" }),
  ];
  const steps = stripSteps(events, false, false);
  assert.deepEqual(steps.map(step => step.sequence), [3, 5]);
  assert.equal(steps[0]!.kind, "memory");
  assert.equal(steps[0]!.preview, "选中 2 条经历");
  assert.equal(steps[0]!.elapsedMs, 4000);
  assert.equal(steps[1]!.state, "failed");
  assert.equal(stripCells(events).filter(cell => cell.failed).length, 1);
  assert.equal(summarizeRun(events).failures, 1);
});

test("running strip marks the open call as running", () => {
  const events = [event(1, "started"), event(2, "model", { generation: 1 })];
  const [step] = stripSteps(events, true, false);
  assert.equal(step!.state, "running");
});

test("window usage reads the latest request budget", () => {
  const context = (estimatedInputTokens: number) => ({ beforeBytes: 1, afterBytes: 1, parts: [], budget: { estimatedInputTokens, windowTokens: 4096, counting: "estimate" as const } });
  assert.deepEqual(windowUsage([event(1, "model", { generation: 1, context: context(100) }), event(2, "model", { generation: 1, context: context(300) })]),
    { used: 300, window: 4096, estimated: true });
  assert.equal(windowUsage([event(1, "model", { generation: 1 })]), undefined);
});

test("digest preview prefers the concrete change and the diff keeps shared text", () => {
  assert.equal(digestPreview(event(1, "draft", { generation: 1, digest: { change: { before: "我主要负责接口", after: "负责接口" }, output: "x" } })), "我主要负责接口 → 负责接口");
  assert.equal(digestPreview(event(1, "model", { generation: 1, digest: { input: "in", output: "out" } })), "out");
  assert.deepEqual(sentenceDiff("在订单项目中，我主要负责接口", "在订单项目中，负责接口"),
    { head: "在订单项目中，", removed: "我主要", added: "", tail: "负责接口" });
});

test("verdict grid separates verified, failed, needs-review, kept and unread", () => {
  const patch = (id: string, original: string, proposed: string) => ({ id, fieldId: "field-1", targetRef: { kind: "resume_field", fieldId: "field-1" }, originalText: original, proposedText: proposed, evidenceIds: ["ev"], rationale: "r" });
  const task = {
    events: [event(1, "model", { generation: 1, context: { beforeBytes: 1, afterBytes: 1, parts: [], budget: { reading: { page: 1, pages: 1, covered: 6, total: 8 } } } })],
    draft: {
      hash: "h", unknowns: [],
      patches: [patch("p1", "a", "a1"), patch("p2", "b", "b1"), patch("p3", "c", "c1")],
      semanticReview: {
        version: "semantic-review-v1", draftHash: "h", status: "checked", flaggedPatchIds: ["p3"],
        findings: [
          { patchId: "p1", sentenceIndex: 0, claim: "a1", verdict: "supported", issues: [] },
          { patchId: "p2", sentenceIndex: 0, claim: "b1", verdict: "not_supported", issues: [{ claimText: "无依据", category: "other" }] },
          { patchId: "p3", sentenceIndex: 0, claim: "c1", verdict: "supported", issues: [] },
        ],
      },
    },
  } as unknown as CareerTask;
  const grid = buildVerdictGrid(task);
  assert.deepEqual(grid.counts, { pass: 1, fail: 1, kept: 3, review: 1, unread: 2 });
  assert.equal(grid.read, 6);
  assert.equal(grid.total, 8);
  assert.equal(grid.cells.find(cell => cell.patchId === "p2")?.reason, "无依据");
  const approved = buildVerdictGrid(task, { approved: new Set(["p3"]) });
  assert.equal(approved.counts.pass, 2);
  const keptOriginal = buildVerdictGrid(task, { keptOriginal: new Set(["p1"]) });
  assert.equal(keptOriginal.counts.kept, 4);
});
