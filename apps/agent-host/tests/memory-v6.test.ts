import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { CareerTaskSchema, type CareerTask } from "@better-me/agent-contracts";
import { StudioArtifactStore } from "../src/career-studio/storage.js";
import { AgentTaskKernel, type CareerTaskRuntime } from "../src/kernel/service.js";
import { compactToolReceipt, compileWorkingContext, classifyCorrection } from "../src/memory/working-context.js";
import { parseMemorySkill, skillMatches } from "../src/memory/memory-skills.js";
import { relocateSnippet, snippetFingerprint } from "../src/memory/snippet.js";
import { digest } from "../src/tasks/evidence.js";
import { projectIndexKey } from "../src/memory/project-index.js";
import { memoryIdleMs } from "../src/memory/memory-review.js";
import { CorrectionMemories, confirmedOwnershipForField } from "../src/memory/correction-memories.js";
import { correctionSignals, directCorrection } from "../src/memory/draft-feedback.js";

const document = [
  "---", "name: modest-verbs", "description: Preserve individual contribution", "trigger: resume_tailor", "locale: en",
  "projectId: cache", "---", "## Instructions", "Use precise verbs.", "## Examples", "- Helped test → Assisted with tests.",
  "## Counterexamples", "- Assisted → Spearheaded",
].join("\n");

test("SKILL.md supports prose, examples, bounded triggers and rejects malformed or executable content", () => {
  const doc = parseMemorySkill(document);
  assert.equal(skillMatches(doc, "resume_tailor", "en", "cache"), true);
  assert.equal(skillMatches(doc, "resume_tailor", "en", "billing"), false);
  assert.equal(skillMatches(doc, "mock_interview", "en", "cache"), false);
  assert.equal(skillMatches(doc, "resume_tailor", "zh", "cache"), false);
  assert.equal(doc.examples?.length, 1);
  assert.throws(() => parseMemorySkill(document.replace("locale:", "tools: shell\nlocale:")));
  assert.throws(() => parseMemorySkill(document.split("## Counterexamples")[0]!));
  assert.throws(() => parseMemorySkill(document + "\n<script>attack</script>"));
});

test("soft drift preserves exact literals and token boundaries; ambiguity, deletion and changed numbers remain uncertain", () => {
  const original = 'function test() { return "https://server/path // not a comment"; }';
  const changed = '// preamble\nfunction test() {\n  /* comment */ return "https://server/path // not a comment";\n}\nconst appended = 1;';
  const result = relocateSnippet(original, changed, "test.ts");
  assert.equal(result?.startLine, 2);
  assert.equal(result?.endLine, 4);
  assert.equal(snippetFingerprint(result!.excerpt, "test.ts"), snippetFingerprint(original, "test.ts"));
  assert.equal(relocateSnippet(original, changed.replace("server", "other"), "test.ts"), undefined);
  assert.equal(relocateSnippet("12 k", "12k", "text.md"), undefined);
  assert.equal(relocateSnippet("a();", "a(); a();", "test.ts"), undefined);
  assert.equal(relocateSnippet("a(12);", "a(13);", "test.ts"), undefined);
});

test("bounded memory prefix and compact receipts keep exact identifiers without modifying the durable observation", () => {
  const corrections = Array.from({ length: 120 }, (_, i) => classifyCorrection("f" + i, "metric", "仅压测 12k，协助缓存测试"));
  const input = { corrections, projects: [], preferences: [], skills: [parseMemorySkill(document)] };
  const first = compileWorkingContext(input);
  assert.equal(first.overflow, true);
  assert.ok(first.prefixBytes > 1500 && first.prefixBytes <= 5000);
  assert.equal(compileWorkingContext({ ...input, corrections: corrections.reverse() }).prefix, first.prefix);
  const row = { request: { path: "receipt.ts" }, evidenceIds: ["EV-5"], result: { raw: "合成证据".repeat(2048) } };
  const result = compactToolReceipt(row);
  assert.deepEqual(result.evidenceIds, row.evidenceIds);
  assert.deepEqual(result.request, row.request);
  assert.ok(JSON.stringify(result).includes(digest(row.result)));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 3072);
  assert.equal(row.result.raw.length, 8192);
});

test("persistent vector and term indexes filter before ranking and survive reopen without storing source snippets", async t => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "bm-memory-index-")));
  let store = new StudioArtifactStore("owner", dir);
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const key = projectIndexKey("doc", "cv", "cache");
  const index = store.projectIndex();
  for (const [id, project] of [["one", key], ["two", "another-project"]]) {
    store.put("project-source-memory", id, 0, { status: "active" });
    index.add(id, project, "scope", "task", "Cache Retry NEVER_COPY_SNIPPET");
  }
  store.close();
  store = new StudioArtifactStore("owner", dir);
  assert.deepEqual(store.projectIndex().rank(key, "cache"), ["one"]);
  assert.deepEqual(store.projectIndex().rank(key, "cache", "other-scope"), []);
  const db = new DatabaseSync(path.join(dir, "artifacts.sqlite"), { readOnly: true });
  try {
    assert.ok(!JSON.stringify(db.prepare("SELECT * FROM memory_terms").all()).includes("NEVER_COPY_SNIPPET"));
    assert.equal(db.prepare("SELECT count(*) AS n FROM memory_notes WHERE valid_until IS NULL").get()!.n, 2);
  } finally { db.close(); }
  store.put("project-source-memory", "one", 1, { status: "revoked" });
  assert.deepEqual(store.projectIndex().rank(key, "cache"), []);
  store.projectIndex().remove("one");
  assert.throws(() => new StudioArtifactStore("other", dir), /studio_owner_mismatch/);
});

test("only unambiguous review restrictions can be automatically applied", () => {
  assert.equal(directCorrection("environment", "Tested in staging."), true);
  assert.equal(directCorrection("environment", "压测结果，未上线。"), true);
  assert.equal(directCorrection("environment", "Staging and production both appear in this report."), false);
  assert.equal(directCorrection("environment", "Maybe staging?"), false);
  assert.equal(directCorrection("environment", "Don't claim this was in staging. I never used staging."), false);
  assert.equal(directCorrection("environment", "不是测试环境。"), false);
  assert.equal(directCorrection("environment", "Not production, staging only."), true);
  assert.deepEqual(correctionSignals("我只负责缓存", "我负责缓存"), ["ownership"]);
  assert.deepEqual(correctionSignals("未上线", "上线"), ["environment"]);
  assert.deepEqual(correctionSignals("Not in production", "In production"), ["environment"]);
  assert.equal(directCorrection("ownership", "I only assisted with the cache tests."), true);
  assert.equal(directCorrection("ownership", "I assisted with tests and independently led the migration."), false);
  assert.equal(directCorrection("ownership", "可能只负责测试"), false);
  assert.equal(directCorrection("metric", "12,000 QPS"), false);
  assert.equal(directCorrection("metric", "压测 12,000 QPS"), true);
});

test("review edits and rejections narrow future checks, scope carries across languages and active skills stop after disable", async t => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "bm-memory-flow-")));
  const store = new StudioArtifactStore("owner", dir);
  const kernel = new AgentTaskKernel({ ownerId: "owner", directory: path.join(dir, "tasks"), correctionMemoryStore: () => store });
  t.after(async () => { await kernel.close(); store.close(); await rm(dir, { recursive: true, force: true }); });
  const access = { session: "fixture", valid: async () => true };
  const binding = { id: "model:ollama:test", label: "local", location: "local" as const };
  const field = { id: "f", originalText: "Assisted with cache tests.", targetRef: {
    kind: "claim_text" as const, locale: "en" as const, experienceId: "cache", claimId: "cache-1" } };
  const input = { workflow: "text_v1" as const, workspaceKey: "workspace", writingPolicy: "source_rewrite" as const, objective: "Edit",
    runtimeBinding: binding, resume: { id: "cv", sourceFingerprint: "a", name: "sample", fields: [field] }, consent: true as const,
    job: { title: "Developer", company: "Sample", description: "Cache" }, idempotencyKey: "memory-creation" };
  const created = await kernel.create(input, access);
  let prompt = "";
  const runtime: CareerTaskRuntime = { runtimeFingerprint: "test", reasoner: async (text, _signal, phase) => {
    prompt = text;
    return JSON.stringify(phase === "resume_text_plan" ? { kind: "field_plan", selections: [{ fieldId: "f", include: true, reason: "scope" }],
      questions: [{ fieldId: "f", question: "Where?" }] } : { kind: "grounded_edits", selectedIds: ["E1"] });
  } };
  async function run(task: CareerTask, answer?: string) {
    await kernel.run(task.id, answer ? "answer" : "start", { expectedRevision: task.revision, runtimeBinding: task.runtimeBinding,
      sourceFingerprint: task.resume.sourceFingerprint, consent: true, answer }, runtime, access);
    for (let i = 0; i < 200; i++) {
      const next = CareerTaskSchema.parse(await kernel.readTask(task.id));
      if (next.status !== "running") return next;
      await delay(10);
    }
    throw Error("synthetic task timeout");
  }
  const planned = await run(created);
  const drafted = await run(planned, JSON.stringify({ planHash: planned.writingPlan!.hash, confirmed: true, selectedFieldIds: ["f"],
    answers: [{ questionId: planned.writingPlan!.questions[0]!.id, text: "I helped test the cache in staging." }] }));
  const pending = await kernel.listCorrectionMemories(undefined, access);
  assert.ok(pending.some(item => item.origin === "answer" && item.status === "pending"));
  const update = { taskId: drafted.id, expectedRevision: drafted.revision, draftHash: drafted.draft!.hash, patchId: drafted.draft!.patches[0]!.id,
    text: field.originalText + "\nI helped with a 12,000 QPS staging test.", action: "edit" as const, consent: true as const };
  const edited = await kernel.draftFeedback(update, access);
  assert.notEqual(edited.draft!.hash, drafted.draft!.hash);
  assert.equal(edited.draft?.semanticReview?.flaggedPatchIds.length, 1);
  await assert.rejects(kernel.draftFeedback(update, access), /draft_changed/);
  const rejected = await kernel.draftFeedback({ ...update, draftHash: edited.draft!.hash, expectedRevision: edited.revision, patchId: edited.draft!.patches[0]!.id,
    action: "reject", text: "Only assisted with staging." }, access);
  const captures = await kernel.listCorrectionMemories(undefined, access);
  const direct = captures.filter(item => item.activation === "direct");
  assert.ok(direct.some(item => item.origin === "reject" && item.focus === "environment"));
  assert.ok(direct.every(item => item.status === "active"));
  assert.deepEqual(rejected.facts, drafted.facts);
  const metric = direct.find(row => row.origin === "edit" && row.focus === "metric")!;
  assert.equal(metric.source?.previousProposal, drafted.draft!.patches[0]!.proposedText);
  assert.equal(confirmedOwnershipForField(direct, field), undefined, "staging alone is not a specific division of work");
  const ownership = direct.find(row => row.origin === "reject" && row.focus === "ownership")!;
  const concrete = { ...ownership, source: { ...ownership.source!, quote: "I only assisted with the cache tests." } };
  assert.equal(confirmedOwnershipForField([concrete], field), concrete);
  assert.equal(confirmedOwnershipForField([concrete, ownership], field), undefined);
  assert.equal(confirmedOwnershipForField([concrete], { ...field, targetRef: { ...field.targetRef, claimId: "other" } }), undefined);
  const active = await kernel.changeCorrectionMemory({ action: "approve", reference: metric.reference, consent: true }, access);
  assert.deepEqual(active.reference, metric.reference, "receiving a delayed approval does not bump the version");
  const waiting = await kernel.memoryReview({ action: "read" }, access);
  assert.equal(waiting.status, "waiting");
  assert.ok(Date.parse(waiting.dueAt!) > Date.now() + memoryIdleMs - 3000);
  const scope = { ...input.resume, sourceFingerprint: "b", fields: [{ ...field, originalText: "协助缓存验证。", targetRef: { ...field.targetRef, locale: "zh" as const } }] };
  const carry = await kernel.create({ ...input, resume: scope, idempotencyKey: "cross-language" }, access);
  assert.deepEqual(carry.memoryMount?.fields[0]?.corrections, direct.map(item => item.reference));
  const sibling = await kernel.create({ ...input, resume: { ...input.resume, fields: [{ ...field,
    targetRef: { ...field.targetRef, claimId: "unrelated-claim" } }] }, idempotencyKey: "same-project-sibling" }, access);
  assert.equal(sibling.memoryMount, undefined);
  const disabled = await kernel.create({ ...input, autoMemory: false, idempotencyKey: "disable-memory" }, access);
  assert.equal(disabled.memoryMount, undefined);
  const unrelated = await kernel.create({ ...input, resume: { ...scope, id: "other" }, idempotencyKey: "other-edition" }, access);
  assert.equal(unrelated.memoryMount, undefined);
  const [candidate] = await kernel.memorySkill({ action: "import", markdown: document, consent: true }, access);
  const [enabled] = await kernel.memorySkill({ action: "activate", reference: candidate!.reference, expectedGroupRevision: 0, consent: true }, access);
  await kernel.memoryPreferences({ action: "save", value: "Shanghai", topic: "cities", expectedRevision: 0, consent: true }, access);
  const pref = await kernel.create({ ...input, idempotencyKey: "with-memory" }, access);
  await run(pref);
  assert.match(prompt, /precise verbs/);
  assert.match(prompt, /Shanghai/);
  assert.doesNotMatch(prompt, /12,000/);
  const cloud = await kernel.create({ ...input, runtimeBinding: { ...binding, location: "cloud" }, idempotencyKey: "cloud-memory" }, access);
  assert.deepEqual(cloud.memoryMount?.preferences, []);
  assert.deepEqual(cloud.memoryMount?.skills, []);
  const next = await kernel.create({ ...input, idempotencyKey: "pinned-skill" }, access);
  await kernel.memorySkill({ action: "disable", reference: enabled!.reference, expectedGroupRevision: enabled!.groupRevision, consent: true }, access);
  await assert.rejects(run(next), /task_memory_invalidated/);
  for (const note of direct) await kernel.changeCorrectionMemory({ action: "revoke", reference: note.reference, consent: true }, access);
  const library = new CorrectionMemories(store, async () => rejected);
  library.capture(rejected);
  assert.equal((await library.list()).some(row => row.status === "active"), false);
  assert.equal((await library.list()).some(row => row.status === "revoked" && row.source), false);
  const revoked = await kernel.create({ ...input, idempotencyKey: "after-memory-revoke" }, access);
  assert.equal(revoked.memoryMount?.fields.length, 0);
});
