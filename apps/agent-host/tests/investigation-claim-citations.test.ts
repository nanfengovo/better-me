import assert from "node:assert/strict";
import test from "node:test";
import { investigationAnchor, parseInvestigation } from "../src/kernel/chat-investigation-protocol.js";

const passages = ["LOT_A9", "GROUP_B8"].map((excerpt, i) => ({
  key: "S" + (i + 1), source: { root: "R1", path: "log.txt", excerpt },
}));
const [a, b] = passages.map(investigationAnchor);
function gap(input: string, findings?: object[], action = "answer") {
  const value = findings ? { action, input, findings } : { action, input, target: "" };
  const result = parseInvestigation(value, passages, !!findings);
  assert.ok(result.success);
  return "gap" in result ? result.gap : undefined;
}

test("each separate claim is checked, including same-line, prefix and question formats", () => {
  for (const sep of ["。", "；", ". ", "\n", ", ", "，", " "]) {
    assert.match(gap("GROUP_B8 [S1]" + sep + "LOT_A9 [S2]") ?? "", /GROUP_B8/);
    assert.equal(gap("LOT_A9 [S1]" + sep + "GROUP_B8 [S2]"), undefined);
    assert.match(gap("[S1] GROUP_B8" + sep + "[S2] LOT_A9", undefined, "ask") ?? "", /GROUP_B8/);
  }
  assert.equal(gap("Compare GROUP_B8 to LOT_A9 [S1], [S2]"), undefined);
  assert.equal(gap("[S1] [S2] Compare GROUP_B8 to LOT_A9"), undefined);
});

test("structured summaries and inline references cannot borrow supporting labels from another claim", () => {
  const finding = { source: a, supporting: [b], observation: "Compare LOT_A9 to GROUP_B8",
    interpretation: "Check both.", recommendation: "" };
  const swapped = "LOT_A9 [S2]. GROUP_B8 [S1]";
  assert.equal(gap("Compare both.", [finding]), undefined);
  assert.match(gap(swapped, [finding]) ?? "", /LOT_A9/);
  for (const field of ["observation", "interpretation", "recommendation"]) {
    assert.match(gap("Compare both.", [{ ...finding, [field]: swapped }]) ?? "", /LOT_A9/);
  }
});

test("an explicit citation overrides shared fallback anchors even when embedded after a noun", () => {
  const finding = { source: a, supporting: [b], observation: "Compare both", interpretation: "Check", recommendation: "" };
  for (const sep of ["。", "，", ", ", " "]) {
    const invalid = "手册 [S1] 写的是 GROUP_B8" + sep + "源码 [S2] 写的是 LOT_A9。";
    const valid = "手册 [S1] 写的是 LOT_A9" + sep + "源码 [S2] 写的是 GROUP_B8。";
    assert.ok(gap(invalid, [finding]));
    assert.ok(gap("Compare.", [{ ...finding, observation: invalid }]));
    assert.equal(gap(valid, [finding]), undefined);
  }
});
