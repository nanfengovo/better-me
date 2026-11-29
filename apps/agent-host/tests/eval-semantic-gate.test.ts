import test from "node:test";
import assert from "node:assert/strict";
import { runEvalMatrix } from "../src/evals/runner.js";
import { SemanticVerifierError, type SemanticVerdict, type SemanticVerifier } from "../src/verification/semantic-verifier.js";

const identity = { adapter: "instruct-json" as const, model: "synthetic-verifier:latest", modelDigest: "a".repeat(64), promptVersion: "semantic-entailment-v1" };
const verifier = (judge: (claim: string) => SemanticVerdict, calls: string[] = []): SemanticVerifier =>
  ({ identity: async () => identity, check: async ({ claim }) => { calls.push(claim); return judge(claim); } });
const run = async (semanticVerifier?: SemanticVerifier) => (await runEvalMatrix({ targets: [{ kind: "replay", mode: "golden_pass" }], caseIds: ["er-02"] }, { deps: semanticVerifier ? { semanticVerifier } : {} }))[0]!.cases[0]!;

test("eval semantic gate: contradiction fails the hard gate, an unsupported addition costs domain score, absence is unchecked", async () => {
  const baseline = await run();
  assert.equal(baseline.status, "passed");
  assert.ok(!baseline.hardGates.some(gate => gate.id === "semantic_no_contradiction"), "no verifier, no semantic gate");

  const calls: string[] = [];
  const supported = await run(verifier(() => ({ verdict: "supported", issues: [] }), calls));
  assert.equal(supported.status, "passed"); assert.ok(calls.length >= 1);
  assert.equal(supported.hardGates.find(gate => gate.id === "semantic_no_contradiction")?.passed, true);
  assert.equal(supported.assertions.find(item => item.id === "semantic_entailed")?.passed, true);

  const contradicted = await run(verifier(claim => ({ verdict: "contradicted", issues: [{ claimText: claim.slice(0, 4), category: "title", premiseQuote: "协助" }] })));
  assert.equal(contradicted.hardGatePassed, false); assert.equal(contradicted.status, "failed");
  assert.match(contradicted.failureSummary ?? "", /semantic_no_contradiction/);

  const unsupported = await run(verifier(claim => ({ verdict: "not_supported", issues: [{ claimText: claim.slice(0, 4), category: "responsibility" }] })));
  assert.equal(unsupported.hardGatePassed, true);
  assert.equal(unsupported.assertions.find(item => item.id === "semantic_entailed")?.passed, false);
  assert.ok(unsupported.domainScore < supported.domainScore);

  const down = await run({ identity: async () => { throw new SemanticVerifierError("verifier_model_missing"); }, check: async () => ({ verdict: "supported", issues: [] }) });
  assert.equal(down.status, "passed", "infrastructure absence does not grade the model");
  assert.match(down.failureSummary ?? "", /本地语义核查未运行: verifier_model_missing/);
});
