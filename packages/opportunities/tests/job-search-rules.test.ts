import assert from "node:assert/strict";
import test from "node:test";
import { evaluateJobSearchRow, type JobSearchRule } from "../src/job-search-rules.js";

test("evaluateJobSearchRow skips partially overlapping match phrases claimed by an exempt phrase without false ambiguity", () => {
  const rule: JobSearchRule = {
    id: "onsite",
    label: "现场支持",
    mode: "exclude",
    match: ["现场支持工作"],
    exempt: ["客户现场支持"],
  };

  // Both phrases are length 6; exempt starts earlier and overlaps "现场支持", so it must win cleanly without firing both positive and negative.
  const overlapping = evaluateJobSearchRow(
    { id: "job-overlap", title: "技术支持工程师", description: "偶尔客户现场支持工作，其余时间远程办公。" },
    [rule],
  );
  assert.equal(overlapping.tier, "priority");
  assert.deepEqual(overlapping.evidence, [{ ruleId: "onsite", quote: "偶尔客户现场支持工作" }]);

  // Non-overlapping opposite mentions in the same clause still trigger review.
  const mixed = evaluateJobSearchRow(
    { id: "job-mixed", title: "技术支持工程师", description: "平时客户现场支持，节假日也需现场支持工作。" },
    [rule],
  );
  assert.equal(mixed.tier, "review");
});
