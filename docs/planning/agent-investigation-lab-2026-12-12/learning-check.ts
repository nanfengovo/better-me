import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { growthExperiment, investigationExperiment } from "../../../apps/agent-host/tests/fixtures/investigation-learning.js";

async function main() {
  const root = fileURLToPath(new URL("../../../output/investigation-v2-learning", import.meta.url));
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (await realpath(root) !== path.resolve(root)) throw Error("unsafe_learning_output");
  const directory = await mkdtemp(path.join(root, "check-"));
  const paired = await investigationExperiment();
  const seen = await investigationExperiment("seen");
  const same = await investigationExperiment("unchanged");
  const guided = await growthExperiment(true);
  const solo = await growthExperiment(false);
  const checks = {
    silentBeforeConsent: !paired.beforeConsent && paired.readsBeforeConsent === 0,
    deduplicated: paired.recorded && !paired.duplicate && !paired.duplicateTask && paired.candidates.length === 1,
    differentGoalHidden: !paired.quiet.length,
    directionChanged: paired.initial.personal[0]?.value === "技术支持" && paired.updated.personal[0]?.value === "系统研发",
    personalAndMethodIndependent: !paired.updated.method && !!paired.methodOnly.method && !paired.methodOnly.personal.length &&
      !paired.revoked.personal.length && paired.revoked.method === paired.methodOnly.method && !paired.methodOff.method,
    noDefaultUse: !paired.neither.personal.length && !paired.neither.method,
    sourceWithdrawal: !paired.afterRevoke.length && !paired.sourceOff.method,
    heldOutImprovement: !!paired.proof?.improved && paired.proof.before > paired.proof.after,
    priorContentRejected: !seen.proof && !seen.methodOnly.method,
    unchangedResultRejected: same.proof?.improved === false && !same.methodOnly.method,
    assistedIsPractice: guided.receipts[1]?.passed === 4 && !guided.proof,
    independentNewQuestion: !solo.first && !!solo.proof && solo.proof.taskId !== solo.proof.baseline,
    growthWithdrawal: !solo.revoked && !solo.otherOwner,
  };
  const report = {
    scope: "Synthetic local fixtures. Real Host and QuickJS receipts. Scripted policy. No model or notification service.",
    checks, candidates: paired.candidates, proof: paired.proof, modelAdapterCalls: paired.calls,
    noGain: same.proof, guided: guided.receipts, independent: solo.receipts, transfer: solo.proof,
  };
  const output = path.join(directory, "report.json");
  await writeFile(output, JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log(output);
  console.log(JSON.stringify({ checks, before: paired.proof?.before, after: paired.proof?.after, calls: paired.calls }));
  assert.ok(Object.values(checks).every(Boolean), "see failed checks in the local report");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
