import assert from "node:assert/strict";
import test from "node:test";
import { CareerTaskSchema } from "@better-me/agent-contracts";
import { writingEvidence } from "../src/kernel/resume-text.js";
import { reviseDraft } from "../src/memory/draft-feedback.js";
import { splitSentences, validateDraft } from "../src/tasks/evidence.js";

function review(originalText: string, proposedText: string) {
  const targetRef = { kind: "claim_text" as const, locale: "en" as const, experienceId: "work", claimId: "source" };
  const task = CareerTaskSchema.parse({
    id: "ct-review", ownerId: "test", workspaceKey: "test", kind: "resume_tailor", workflow: "text_v1",
    status: "awaiting_review", revision: 1, objective: "Condense", createdAt: "now", updatedAt: "now",
    runtimeBinding: { id: "test", label: "test", location: "local" },
    budget: { maxModelCalls: 2, maxToolCalls: 1, maxActiveMs: 10000 },
    job: { title: "Engineer", company: "", description: "Kafka" },
    resume: { id: "cv", name: "test", sourceFingerprint: "v1", fields: [{ id: "f", targetRef, originalText }] },
    materials: [], directories: [], usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [], evidence: [], facts: [],
  });
  task.evidence = writingEvidence(task);
  const evidenceIds = task.evidence.map(item => item.id);
  task.draft = validateDraft(task, { kind: "draft", unknowns: [], patches: [{
    fieldId: "f", originalText, proposedText, targetRef, evidenceIds, rationale: "test",
    sentences: splitSentences(proposedText).map(text => ({ text, evidenceIds })),
  }] });
  return task;
}

test("word boundaries preserve technical identifiers, regular verb forms and simple editorial changes", () => {
  const original = "I tested Redis under load.";
  for (const draft of ["Tested Redis under load.", "Under load, I tested Redis.", "Under load, I tested Redis"]) {
    assert.equal(review(original, draft).draft!.patches.length, 1);
  }
  assert.doesNotThrow(() => review("I worked with QA to reproduce timeouts.", "Reproduced timeouts with QA."));
  assert.doesNotThrow(() => review("I tested payment retries in staging.", "Validated payment retries in staging."));
  assert.doesNotThrow(() => review("I tested C#, .NET and Node.js.", "Tested C#, .NET and Node.js."));
  for (const draft of ["Tested Red under load.", "Tested Kafka under load.", "Tested Go under load.", "Tested C# under load."]) {
    assert.throws(() => review(original, draft), /unsupported_technology_or_entity/);
  }
  assert.throws(() => review(original, original), /source_field_mismatch/);
  assert.throws(() => review(original, "I tested Redis under load"), /no_editorial_change/);
  assert.throws(() => review("I tested retries in staging.", "Tested retries in production."), /unsupported_scope/);
  assert.throws(() => review("I helped validate Redis.", "Validated Redis."), /unsupported_scope/);
  assert.throws(() => review("I helped validate Redis and wrote tests.", "I helped write tests and validated Redis."), /unsupported_scope/);
  assert.throws(() => review("I helped test Redis and tested Kafka.", "I helped test Kafka and tested Redis."), /unsupported_scope/);
  assert.doesNotThrow(() => review("I helped validate Redis and wrote tests.", "Wrote tests and helped validate Redis."));
  assert.throws(() => review("Working closely with colleagues from the accounting department, I configured nightly reconciliation jobs in Airflow.",
    "Configured nightly reconciliation jobs in Airflow."), /unsupported_scope/);
});

test("a contribution qualifier belongs to its original sentence, including across CRLF boundaries", () => {
  const original = "I helped validate Redis.\r\nI reviewed the logs.";
  assert.doesNotThrow(() => review(original, "I helped validate Redis.\r\nReviewed the logs."));
  assert.throws(() => review(original, "Validated Redis.\r\nI reviewed the logs."), /unsupported_scope_upgrade/);
  assert.throws(() => review("整理了日志。参与缓存测试。", "整理了日志。缓存测试。"), /unsupported_scope_upgrade/);
});

test("metric checks bind values to their subjects, even with repeated units and unchanged order", () => {
  const original = "I measured payments at 80 ms and orders at 120 ms in staging.";
  assert.throws(() => review(original, "Measured orders at 80 ms and payments at 120 ms in staging."), /metric_subject_mismatch/);
  assert.throws(() => review(original, "Measured payments at 120 ms and orders at 80 ms in staging."), /metric_subject_mismatch/);
  assert.doesNotThrow(() => review(original, "Measured payments at 80 ms and orders at 120 ms in staging."));
  assert.throws(() => review("压测时支付耗时 80 ms，订单耗时 120 ms。", "压测时订单耗时 80 ms，支付耗时 120 ms。"), /metric_subject_mismatch/);
  assert.doesNotThrow(() => review("I measured P95 latency from 480 ms to 190 ms.", "Measured P95 latency from 480 ms to 190 ms."));
  assert.throws(() => review("P95 latency fell from 480 ms to 190 ms.", "P95 latency fell to 480 ms from 190 ms."), /metric_subject_mismatch/);
  assert.throws(() => review("Payments: 80 ms / Orders: 120 ms.", "Orders: 80 ms / Payments: 120 ms."), /metric_subject_mismatch/);
  assert.throws(() => review("P95 时延从 480 ms 降到 190 ms。", "P95 时延从 190 ms 降到 480 ms。"), /metric_subject_mismatch/);
});

test("only explicit handwritten review can change multiple sentences, all changes require acknowledgement", () => {
  const original = "I reviewed the logs. I tested the cache.";
  const edited = "Reviewed the logs. Tested the cache.";
  assert.throws(() => review(original, edited), /one_sentence_change_per_patch/);
  const task = review(original, "I reviewed the logs. Tested the cache.");
  reviseDraft(task, {
    taskId: task.id, action: "edit", text: edited, expectedRevision: task.revision,
    draftHash: task.draft!.hash, patchId: task.draft!.patches[0]!.id, consent: true,
  });
  const result = task.draft!;
  assert.equal(result.patches[0]!.proposedText, edited);
  assert.deepEqual(result.semanticReview!.findings.map(f => [f.sentenceIndex, f.verdict]), [[0, "unchecked"], [1, "unchecked"]]);
  assert.deepEqual(result.semanticReview!.flaggedPatchIds, [result.patches[0]!.id]);
  assert.ok(result.patches[0]!.sentences!.every(s => s.evidenceIds.includes(task.evidence.at(-1)!.id)));
});
