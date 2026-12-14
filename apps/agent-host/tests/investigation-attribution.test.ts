import assert from "node:assert/strict";
import test from "node:test";
import { investigationAnchor, parseInvestigation } from "../src/kernel/chat-investigation-protocol.js";

const passages = [
  { key: "S1", source: { root: "R1", path: "notes.md", excerpt: "Check the catalog." } },
  { key: "S2", source: { root: "R2", path: "catalog.csv", excerpt: "ITEM_Q6 is pending." } },
];

function parseRecommendation(recommendation: string, supporting: string[] = []) {
  const result = parseInvestigation({
    action: "answer", input: "Check before processing.",
    findings: [{
      source: investigationAnchor(passages[0]!), supporting,
      observation: "The catalog needs checking.", interpretation: "Verification pending.", recommendation,
    }],
  }, passages, true);
  assert.ok(result.success);
  return "gap" in result ? result.gap : undefined;
}

test("a recommendation cannot credit another passage's identifier to its own source", () => {
  assert.match(parseRecommendation("Process ITEM_Q6 because the notes mark it as ready.") ?? "", /ITEM_Q6/);
});

test("supporting passages can substantiate a recommendation without rejecting ordinary numbers", () => {
  assert.equal(parseRecommendation("Verify ITEM_Q6 first.", [investigationAnchor(passages[1]!)]), undefined);
  assert.equal(parseRecommendation("Check 12 entries on day 2."), undefined);
});
