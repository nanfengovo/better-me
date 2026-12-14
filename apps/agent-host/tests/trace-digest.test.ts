import assert from "node:assert/strict";
import test from "node:test";
import { CareerTaskEventTraceSchema } from "@better-me/agent-contracts";
import { clip, compactionOf, formatBytes, sentenceChange } from "../src/kernel/trace-digest.js";

test("clip flattens whitespace and cuts at a code point boundary", () => {
  assert.equal(clip("a \n  b"), "a b");
  assert.equal(clip("😀😀😀😀", 3), "😀😀…");
  assert.equal(clip(undefined), "");
});

test("formatBytes switches to KB at 1 KB", () => {
  assert.equal(formatBytes(900), "900B");
  assert.equal(formatBytes(2048), "2.0KB");
});

test("sentenceChange reports the first sentence that differs", () => {
  const change = sentenceChange("在订单调度项目中，我主要负责接口开发。维护日志。", "在订单调度项目中，负责接口开发。维护日志。");
  assert.deepEqual({ before: change.before, after: change.after }, { before: "在订单调度项目中，我主要负责接口开发。", after: "在订单调度项目中，负责接口开发。" });
  assert.deepEqual(sentenceChange("a。", "a。b。"), { before: "a。", after: "a。b。" });
});

test("compactionOf lists what was dropped and why, and stays a valid trace field", () => {
  const compaction = compactionOf({
    beforeBytes: 4200, afterBytes: 3300,
    parts: [
      { kind: "evidence", beforeBytes: 1200, afterBytes: 560, sourceIds: ["ev_a", "ev_b"], reason: "ranked_passages" },
      { kind: "history", beforeBytes: 600, afterBytes: 340, sourceIds: [], reason: "history_window" },
      { kind: "job", beforeBytes: 350, afterBytes: 350, sourceIds: [] },
    ],
    budget: { estimatedInputTokens: 1100, foldedReplies: 2 },
  }, { recalled: 2, direct: 1, related: 1, prefixBytes: 4900, budgetBytes: 5000, omitted: 1, items: [] });
  assert.ok(compaction);
  assert.deepEqual(compaction!.dropped.map(item => item.reason), ["ranked_passages", "history_window", "budget_overflow"]);
  assert.equal(compaction!.dropped[0]!.bytes, 640);
  assert.equal(compaction!.beforeTokens, Math.round(1100 * 4200 / 3300));
  assert.ok(CareerTaskEventTraceSchema.safeParse({ generation: 1, compaction }).success);
  assert.equal(compactionOf({ beforeBytes: 10, afterBytes: 10, parts: [{ kind: "job", beforeBytes: 10, afterBytes: 10, sourceIds: [] }] }), undefined);
});

test("digest fields are bounded by the shared schema", () => {
  const long = "字".repeat(700);
  assert.equal(CareerTaskEventTraceSchema.safeParse({ generation: 1, digest: { input: long } }).success, false);
  assert.equal(CareerTaskEventTraceSchema.safeParse({ generation: 1, digest: { input: clip(long) } }).success, true);
});
