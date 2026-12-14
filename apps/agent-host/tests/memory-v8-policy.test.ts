import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { CareerTaskSchema, MemoryMount, type MockInterviewTask } from "@better-me/agent-contracts";
import { StudioArtifactStore } from "../src/career-studio/storage.js";
import { bindWorkingContext, classifyCorrection, compileWorkingContext, violatesMemory } from "../src/memory/working-context.js";
import { capturePractice, practiceGaps, updatePractice, withdrawPractice } from "../src/memory/practice-cues.js";
import { recordReviewOutcome, skillUsage } from "../src/memory/usage.js";
import { digest, evidence } from "../src/tasks/evidence.js";
import { writingEvidence, writingPlan } from "../src/kernel/resume-text.js";

const ref = { id: digest("ref"), revision: 1 };
const skill = { reference: ref, revision: 2, fieldIds: ["f"] };
async function sandbox(t: TestContext) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "bm-policy-")));
  const store = new StudioArtifactStore("owner", dir);
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  return store;
}

function career(id: string) {
  const task = CareerTaskSchema.parse({
    id, kind: "resume_tailor", ownerId: "owner", workspaceKey: "work", workflow: "text_v1",
    writingPolicy: "source_rewrite", status: "running", objective: "Polish this text.", revision: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    runtimeBinding: { id: "model:ollama:fixture", label: "Local", location: "local" },
    job: { title: "Backend", company: "Example", description: "Cache services" },
    resume: { id: "cv", name: "Synthetic", sourceFingerprint: "v1", fields: [{ id: "f", originalText: "I assisted with testing.",
      targetRef: { kind: "claim_text", experienceId: "p", claimId: "c", locale: "en" } }] },
    budget: { maxModelCalls: 3, maxToolCalls: 1, maxActiveMs: 90000 }, materials: [], directories: [],
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [], evidence: [], facts: [],
  });
  task.evidence = writingEvidence(task);
  return task;
}

test("the 5 KB prefix prioritizes selected fields and recent approvals; overflow isolates just the omitted field", () => {
  const corrections = Array.from({ length: 100 }, (_, i) => ({
    ...classifyCorrection("f" + i, "environment", "仅限压测"), confirmedAt: new Date(i * 60000).toISOString(), priority: 1,
  }));
  corrections.unshift({ ...classifyCorrection("f", "ownership", "协助开发"), priority: 2, confirmedAt: new Date(0).toISOString() });
  const input = { corrections, projects: [], preferences: [], skills: [] };
  const result = compileWorkingContext(input);
  assert.ok(result.prefixBytes <= 5000 && result.prefixBytes > 4600);
  assert.deepEqual(JSON.parse(result.prefix).constraints.slice(0, 2).map((c: {fieldId:string}) => c.fieldId), ["f", "f99"]);
  assert.equal(compileWorkingContext({ ...input, corrections: [...corrections].reverse() }).prefix, result.prefix);
  assert.doesNotMatch(result.prefix, /confirmedAt|priority/);
  const task = career("bounded");
  bindWorkingContext(task, input, { fields: [], preferences: [], skills: [] });
  assert.equal(MemoryMount.parse(task.memoryMount).prefixBytes, result.prefixBytes);
  assert.equal(violatesMemory(task, "f", "Assisted with testing."), false);
  assert.equal(violatesMemory(task, "f", "Led the team."), true);
  assert.equal(violatesMemory(task, "f0", "Tested."), true);
  const mixed = compileWorkingContext({ ...input, corrections: corrections.slice(0, 5),
    preferences: ["role", "cities", "work_mode"].map(topic => ({ topic, value: "测试".repeat(100) })),
    pages: ["A","B","C","D"].map(key => "wiki://project/" + key) });
  assert.equal(mixed.preferences.length, 3);
  assert.equal(mixed.pages.length, 4);
  assert.equal(mixed.overflow, false);
});

test("an approved role suppresses the repeat question only for source-only wording and a current reference", () => {
  const task = career("review");
  task.memoryMount = { prefixBytes: 20, preferences: [], skills: [], fields: [
    { fieldId: "f", focuses: ["ownership"], drift: false, projects: [ref], corrections: [ref], reusedOwnership: ref, reviewHint: true },
  ] };
  const plan = () => writingPlan(task, { kind: "field_plan", selections: [{ fieldId: "f", include: true, reason: "Cache" }],
    questions: [{ fieldId: "f", question: "What was your role?" }] });
  assert.equal(plan().questions.length, 0);
  task.memoryMount.fields[0]!.drift = true;
  assert.match(plan().questions[0]!.question, /有变化/);
  task.memoryMount.fields[0]!.drift = false;
  task.memoryMount.fields[0]!.corrections = [];
  assert.match(plan().questions[0]!.question, /本人/);
});

test("review outcomes count independent tasks, decay, and never downgrade a source because a patch was edited", async t => {
  const store = await sandbox(t);
  const task = career("initial");
  task.memoryMount = { prefixBytes: 80, preferences: [], skills: [skill], fields: [] };
  for (let i = 0; i < 5; i++) {
    task.id = "review-" + i;
    task.evidence = writingEvidence(task);
    task.receipt = undefined;
    task.draft = { hash: digest(i), unknowns: [], patches: [{ id: "p", fieldId: "f", originalText: "I assisted with testing.",
      proposedText: "Assisted with testing.", targetRef: task.resume.fields[0]!.targetRef, rationale: "shorter", evidenceIds: [] }] };
    recordReviewOutcome(store, task);
    if (i) task.evidence.push(evidence("design", "review:" + digest([task.id, "f"]) + ":reject:ownership:r", "reason", "Wrong role."));
    else task.receipt = { draftHash: task.draft.hash, versionId: "verified", at: task.updatedAt, approvedPatchIds: ["p"] };
    recordReviewOutcome(store, task);
    recordReviewOutcome(store, task);
  }
  const stats = skillUsage(store, task)(skill);
  assert.equal(stats.shown, 5);
  assert.equal(stats.accepted, 1);
  assert.equal(stats.lowerPriority, true);
  assert.equal(skillUsage(store, task)({ ...skill, revision: 3 }).shown, 0);
  const later = skillUsage(store, task, Date.now() + 31 * 86400000)(skill);
  assert.ok(!later.lowerPriority && later.activation < stats.activation);
  task.workspaceKey = "unrelated";
  assert.equal(skillUsage(store, task)(skill).shown, 0);
  assert.doesNotMatch(JSON.stringify(store.list("memory-review-outcomes")), /Wrong role|Assisted|review-1/);
});

test("older bilingual cues outrank recent unrelated gaps, snooze expires, precise retest and withdrawal silence the cue", async t => {
  const store = await sandbox(t);
  const tasks = new Map<string, MockInterviewTask>();
  function interview(id: string, topic: string, workspaceKey = "work") {
    const item = { id, ownerId: "owner", workspaceKey: "interview:" + digest(id), rootScopeKey: workspaceKey, status: "completed", interview: {
      focus: { gapItem: topic, question: "Question " + topic, corePoints: [] },
      receipt: { answers: [{ answerId: "a", assessment: "partial", quote: "Trial", gap: id + " gap" }] },
    } } as unknown as MockInterviewTask;
    tasks.set(id, item);
    return item;
  }
  const older = interview("past", "支付幂等");
  capturePractice(store, older);
  for (const value of ["CSS", "Unicode", "Docker", "English"]) capturePractice(store, interview(value, value));
  capturePractice(store, interview("private", "Idempotency", "other"));
  const current = interview("today", "Payment idempotency");
  const read = async (key: string) => { assert.notEqual(key, "private"); return tasks.get(key); };
  const matches = () => practiceGaps(store, read, current);
  const [first] = await matches();
  assert.deepEqual((await matches()).map(row => row.gap), ["past gap"]);
  const input = { action: "practice_state" as const, id: first!.id, expectedRevision: first!.revision!, consent: true as const };
  updatePractice(store, { ...input, state: "snoozed" });
  assert.deepEqual(await matches(), []);
  assert.throws(() => updatePractice(store, { ...input, state: "open" }), /revision_conflict/);
  const future = Date.now() + 8 * 86400000;
  assert.equal((await practiceGaps(store, read, current, undefined, future)).length, 1);
  const result = { taskId: older.id, answerId: "a", assessment: "partial" as const, gap: "past gap", quote: "Trial",
    focusQuestion: older.interview.focus.question, gapItem: older.interview.focus.gapItem };
  assert.deepEqual(await practiceGaps(store, read, current, async () => [result], future), []);
  assert.equal((await practiceGaps(store, read, current, async () => [{ ...result, answerId: "other" }], future)).length, 1);
  updatePractice(store, { ...input, expectedRevision: 2, state: "resolved" });
  assert.deepEqual(await matches(), []);
  withdrawPractice(store, input.id);
  capturePractice(store, older);
  assert.deepEqual(await practiceGaps(store, read, current, undefined, future), []);
});
