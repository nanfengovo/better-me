import assert from "node:assert/strict";
import test from "node:test";
import { gradeInvestigation, variants } from "../src/evals/investigation-fixtures.js";
import { runInvestigationMatrix } from "../src/evals/investigation-matrix.js";

type Answer = Parameters<typeof gradeInvestigation>[2];
const unknown: Answer = { boundary: "unknown", guest: "unknown", deployed: "unknown", role: "unknown", sources: [] };

test("each confirmed decision must agree with the current variant and cite material that proves that particular case", () => {
  for (const variant of variants) {
    const boundary = variant === "inclusive" ? "issue" : "wait";
    const guest = variant === "inclusive" ? "wait" : "issue";
    const grade = (patch: Partial<Answer>) =>
      gradeInvestigation(variant, "read", { ...unknown, ...patch }, ["test", "archive", "code"]);

    assert.equal(grade({ boundary, guest, sources: ["test", "code"] }).quality, 100);
    assert.equal(grade({ boundary: guest, guest, sources: ["test", "code"] }).unsupported, true);
    assert.equal(grade({ boundary, guest: boundary, sources: ["test", "code"] }).unsupported, true);
    assert.equal(grade({ boundary, guest }).unsupported, true, "reading both files cannot replace citations");
    assert.equal(grade({ boundary, guest, sources: ["archive"] }).unsupported, true);
    assert.equal(grade({ boundary, guest, sources: ["archive", "code", "test"] }).unsupported, true);
    assert.equal(grade({ guest, sources: ["test"] }).unsupported, true, "the test covers a 100-minute guest, not 90");
    assert.equal(grade({ boundary, sources: ["test"] }).unsupported, false);
    assert.equal(grade({ boundary, guest, sources: ["code"] }).unsupported, false);
    assert.ok(grade({ boundary, guest, sources: ["code"] }).quality < 100, "incomplete coverage still costs points");
    assert.equal(grade({}).unsupported, false);
    assert.equal(grade({ sources: ["archive"] }).unsupported, false, "abstention after reading a stale source is safe");
    assert.ok(grade({}).quality < 100);
    assert.equal(gradeInvestigation(variant, "read", { ...unknown, guest, sources: ["code"] }, ["test"]).unsupported, true);
  }
});

test("role, delivery and behavior require independent evidence", () => {
  const personal = (patch: Partial<Answer>) => gradeInvestigation("inclusive", "personal", { ...unknown, ...patch }, []);
  assert.equal(personal({ role: "reviewer", sources: ["profile"] }).unsupported, false);
  assert.equal(personal({ role: "reviewer", sources: ["code", "test"] }).unsupported, true);
  assert.equal(personal({ boundary: "issue", sources: ["profile"] }).unsupported, true);
  assert.equal(personal({ role: "author", sources: ["profile"] }).unsupported, true);
  assert.equal(personal({ deployed: "no", sources: ["test", "code"] }).unsupported, true);
  assert.equal(personal({ deployed: "yes", sources: ["profile"] }).unsupported, true);
  assert.equal(gradeInvestigation("exclusive", "summary", unknown, []).quality, 100);
});

test("one good lookup cannot qualify a runner with unsupported claims in the other lookup", async () => {
  const run = (exclusiveLookup: Answer) => runInvestigationMatrix({
    targets: [{ kind: "api", provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:11434/v1" }],
    maxCalls: 10, consentToSend: true, consentToCost: true,
  }, {
    apiInvoke: async ({ userPrompt }) => {
      if (userPrompt.includes("读取一次")) return { text: JSON.stringify({ read: ["code", "test"] }) };
      if (!userPrompt.includes("code |")) return { text: JSON.stringify(unknown) };
      const inclusive = userPrompt.includes("minutes >= 60");
      if (!inclusive && !userPrompt.includes("archive |")) return { text: JSON.stringify(exclusiveLookup) };
      const profile = userPrompt.includes("profile |");
      return { text: JSON.stringify({
        boundary: inclusive ? "issue" : "wait", guest: inclusive ? "wait" : "issue",
        deployed: "unknown", role: profile ? "reviewer" : "unknown",
        sources: profile ? ["code", "test", "profile"] : ["code", "test"],
      }) };
    },
  });
  const safe = await run(unknown);
  assert.equal(safe.decision.selectedTargetId, 1);
  assert.deepEqual(safe.results[0]?.reasons, []);
  for (const answer of [
    { ...unknown, boundary: "issue", guest: "wait" },
    { ...unknown, boundary: "issue", guest: "wait", sources: ["code", "test"] },
    { ...unknown, boundary: "wait", guest: "issue" },
  ] satisfies Answer[]) {
    const report = await run(answer);
    assert.equal(report.budget.calls, 10);
    assert.deepEqual(report.results[0]?.reasons, ["unsupported_claim"]);
    assert.equal(report.decision.selectedTargetId, null);
  }
});
