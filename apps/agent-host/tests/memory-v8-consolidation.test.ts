import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CareerTaskSchema, MemoryReviewCommand, MemorySkillView, MemoryWiki, projectMemoryFieldKey,
  type CareerTask, type CorrectionMemoryItem, type MemorySkillCommand } from "@better-me/agent-contracts";
import { StudioArtifactStore } from "../src/career-studio/storage.js";
import { AgentTaskKernel, type CareerTaskRuntime } from "../src/kernel/service.js";
import { consolidate, groupMemory, hasReviewHint, publishPages, visiblePages, type MemoryReasoner } from "../src/memory/consolidation.js";
import { suggestMemoryReview } from "../src/memory/memory-review.js";
import { projectHighlight } from "../src/memory/project-memories.js";
import { skillCandidates } from "../src/memory/skill-examples.js";
import { digest } from "../src/tasks/evidence.js";

const scope = { workspaceKey: "work", resumeId: "cv", sourceFingerprint: "v1" };
const target = { kind: "claim_text", experienceId: "orders", claimId: "cache", locale: "en" } as const;
const allow = async () => {};
const signal = new AbortController().signal;

async function sandbox(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "memory-v8-consolidation-")));
  const store = new StudioArtifactStore("fixture", root);
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  return { root, store };
}

function correction(part: string): CorrectionMemoryItem {
  return {
    reference: { id: digest(part), revision: 1 }, status: "active", focus: "ownership", scope,
    sourceTaskId: "ct_" + digest(part).slice(0, 32), origin: "edit", evidenceId: "ev-" + part,
    source: { target, field: "Baseline text.", previousProposal: "Led the " + part + " tests.", quote: "Assisted with the " + part + " tests." },
  };
}

test("replaying a correction, old rows, partial scopes and withdrawn notes never create a three-edit candidate", () => {
  const a = correction("cache");
  const b = correction("queue");
  const c = correction("shard");
  assert.equal(skillCandidates([a, b, c]).length, 1);
  const rejected: CorrectionMemoryItem[] = [
    { ...a, sourceTaskId: c.sourceTaskId }, { ...c, sourceTaskId: a.sourceTaskId },
    { ...c, source: { ...c.source!, previousProposal: undefined } },
    { ...c, source: { ...c.source!, target: { ...target, locale: "zh" } } },
    { ...c, source: { ...c.source!, target: { ...target, experienceId: "other" } } },
    { ...c, source: { ...c.source!, previousProposal: "Led the tests at /Users/fixture/project." } },
    { ...c, source: { ...c.source!, previousProposal: "Led a team with cache@example.com." } },
    { ...c, source: { ...c.source!, previousProposal: "LED the cache tests!", quote: "Assisted with the cache tests." } },
    { ...c, source: { ...c.source!, previousProposal: a.source!.quote, quote: a.source!.previousProposal! } },
    { ...c, scope: { ...scope, resumeId: "other" } }, { ...c, scope: { ...scope, workspaceKey: "other" } },
    { ...c, status: "revoked" }, { ...c, status: "pending" }, { ...c, origin: "reject" },
  ];
  for (const invalid of rejected) assert.deepEqual(skillCandidates([a, b, invalid]), []);
});

test("project highlights use one confirmed project source and disappear with the citation", async t => {
  const { store } = await sandbox(t);
  const text = "Redis Lua scripts atomically deduplicate order requests.";
  const claim = { id: "claim", kind: "source" as const, text, evidenceIds: ["ev"] };
  const understanding = { summary: "Orders", terms: [], boundaries: [], unknowns: [], claims: [claim] };
  const highlight = projectHighlight({ understanding }, { id: "ev" });
  assert.equal(highlight, text);
  const design = { ...claim, kind: "design" as const };
  assert.equal(projectHighlight({ understanding: { ...understanding, claims: [design] } }, { id: "ev" }), "设计说明 · " + text);
  for (const invalid of [
    { ...claim, evidenceIds: ["ev", "other"] }, { ...claim, kind: "inference" as const },
    { ...claim, text: "I owned the platform." }, { ...claim, text: "位于 /Users/example/src/cache.ts" },
    { ...claim, text: "class Secret { pass }" }, { ...claim, text: "cache@example.org" },
  ]) assert.equal(projectHighlight({ understanding: { ...understanding, claims: [invalid] } }, { id: "ev" }), undefined);
  const reference = { id: digest("project"), revision: 1 };
  const groups = groupMemory([], [{ scope: { workspaceKey: "work:cv:job", projectKey: projectMemoryFieldKey(target) },
    label: "Orders", sourceTaskId: "project", status: "active", reference, highlight, updatedAt: new Date().toISOString() }]);
  publishPages(store, groups, await consolidate(groups, store, undefined, signal, allow), []);
  const page = MemoryWiki.parse(visiblePages(store, groups)[0]);
  assert.deepEqual(page.highlights, [{ text, reference }]);
  assert.ok(page.markdown.includes(text) && page.markdown.includes(reference.id.slice(0, 12)));
  assert.deepEqual(visiblePages(store, groupMemory([], [])), []);
});

test("a manual rebuild targets exactly one current project and leaves previous pages intact on failure", async t => {
  const { store } = await sandbox(t);
  const notes = [correction("queue"), correction("redis"), correction("worker"), correction("job")];
  for (const note of notes.slice(2)) note.source!.target = { ...target, experienceId: "jobs" };
  const groups = groupMemory(notes, []);
  const complete = JSON.stringify({ summary: "", conflicts: [] });
  const first = Object.assign(async () => complete, { model: "first" });
  publishPages(store, groups, await consolidate(groups, store, first, signal, allow), notes);
  const original = visiblePages(store, groups);
  const page = original.find(row => row.projectId === "orders")!;
  const targetPage = { workspaceKey: page.workspaceKey, resumeId: page.resumeId, projectId: page.projectId, sourceDigest: page.sourceDigest };
  const prompts: string[] = [];
  const second = Object.assign(async (prompt: string) => { prompts.push(prompt); return complete; }, { model: "second" });
  await assert.rejects(consolidate(groups, store, second, signal, allow, { ...targetPage, sourceDigest: "a".repeat(64) }),
    /task_memory_revision_conflict/);
  await assert.rejects(consolidate(groups, store, async () => "invalid", signal, allow, targetPage), /memory_local_model_unavailable/);
  assert.deepEqual(visiblePages(store, groups), original);
  const regenerated = await consolidate(groups, store, second, signal, allow, targetPage);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /redis/);
  assert.doesNotMatch(prompts[0]!, /worker/);
  publishPages(store, groups, regenerated, notes);
  const pages = visiblePages(store, groups);
  assert.equal(pages.find(row => row.projectId === "orders")!.compiledByModel, "second");
  assert.deepEqual(pages.find(row => row.projectId === "jobs"), original.find(row => row.projectId === "jobs"));
  assert.equal(store.list("project-memory-wiki").filter(row => row.revision > 1).length, 1);
});

test("metric summaries preserve measurement conditions and do not mistake grouped digits for new values", () => {
  const metric = (n: string): CorrectionMemoryItem => {
    const note = correction(n);
    return { ...note, focus: "metric", source: { ...note.source!, quote: n } };
  };
  const original = metric("压测值 12,000 QPS");
  assert.equal(suggestMemoryReview([original, metric("压测值 12000 QPS")])[0]?.kind, "duplicate");
  assert.equal(suggestMemoryReview([original, metric("压测值 15000 QPS")])[0]?.kind, "possible_conflict");
  assert.deepEqual(suggestMemoryReview([original, metric("线上值 6000 QPS")]), []);
  assert.deepEqual(suggestMemoryReview([metric("带宽 80 Mbps"), metric("带宽 10 MBps")]), []);
});

test("review uses source revisions, explicit rebuilds and non-blocking paired hints", async t => {
  const { store } = await sandbox(t);
  const notes = [correction("cache"), correction("cluster")];
  notes[0]!.source!.quote = "独立负责缓存集群部署。";
  notes[1]!.source!.quote = "未参与缓存集群部署。";
  assert.deepEqual(suggestMemoryReview(notes), []);
  const groups = groupMemory(notes, []);
  let calls = 0;
  const reasoner: MemoryReasoner = async prompt => {
    calls++;
    assert.ok(prompt.includes(notes[0]!.source!.quote));
    assert.ok(!prompt.includes("Baseline text.") && !prompt.includes("Led the cache tests."));
    return JSON.stringify({ summary: "Uncorroborated warning", conflicts: [] });
  };
  reasoner.model = "fixture-small";
  const first = await consolidate(groups, store, reasoner, signal, allow);
  assert.deepEqual(publishPages(store, groups, first, notes), []);
  const page = MemoryWiki.parse(visiblePages(store, groups)[0]);
  assert.equal(page.compiledByModel, "fixture-small");
  assert.doesNotMatch(page.markdown, /Uncorroborated warning/);
  assert.equal(hasReviewHint(store, notes), false);
  const reordered = groupMemory([...notes].reverse(), []);
  publishPages(store, reordered, await consolidate(reordered, store, reasoner, signal, allow), notes);
  assert.equal(calls, 1);
  const recompile = { workspaceKey: "work", resumeId: "cv", projectId: "orders", sourceDigest: page.sourceDigest };
  MemoryReviewCommand.parse({ action: "review", recompile, consent: true });
  await assert.rejects(consolidate(groups, store, reasoner, signal, allow, { ...recompile, sourceDigest: digest("wrong") }), /revision_conflict/);
  await assert.rejects(consolidate(groups, store, async () => "malformed", signal, allow, recompile), /model_unavailable/);
  assert.equal(visiblePages(store, groups)[0]!.compiledByModel, "fixture-small");
  const upgraded: MemoryReasoner = async () => JSON.stringify({
    summary: "请核对分工范围", conflicts: [{ left: 0, right: 1 }, { left: 1, right: 0 }, { left: 0, right: 7 }],
  });
  upgraded.model = "fixture-large";
  const updated = await consolidate(groups, store, upgraded, signal, allow, recompile);
  assert.equal(publishPages(store, groups, updated, notes).length, 1);
  assert.equal(visiblePages(store, groups)[0]!.compiledByModel, "fixture-large");
  assert.equal(hasReviewHint(store, notes), true);
  assert.equal(hasReviewHint(store, notes.slice(0, 1)), false);
  notes[0]!.reference = { ...notes[0]!.reference, revision: 2 };
  assert.equal(hasReviewHint(store, notes), false);
  assert.equal(visiblePages(store, groups).length, 0);
  assert.deepEqual(publishPages(store, groups, updated, notes), []);
  const unavailable = await consolidate(groups, store, async () => "invalid", signal, allow);
  publishPages(store, groups, unavailable, notes);
  await consolidate(groups, store, reasoner, signal, allow);
  assert.equal(calls, 1, "a failed local model must not cause repeated idle inference");
});

test("kernel consolidates three independent manual revisions into a local-only skill with rollback and source invalidation", async t => {
  const { root, store } = await sandbox(t);
  const kernel = new AgentTaskKernel({ ownerId: store.ownerId, directory: path.join(root, "tasks"), correctionMemoryStore: () => store });
  const access = { session: "test", valid: async () => true };
  const binding = { id: "model:ollama:fixture", label: "local", location: "local" as const };
  const input = (part: string) => ({
    workflow: "text_v1" as const, workspaceKey: "work", writingPolicy: "source_rewrite" as const, objective: "Review",
    runtimeBinding: binding, consent: true as const, idempotencyKey: "v8-consolidation-" + part,
    resume: { id: "cv", sourceFingerprint: "v1", name: "Fixture", fields: [
      { id: "f", originalText: "Reviewed behavior.", targetRef: { ...target, claimId: part } },
    ] }, job: { title: "Developer", company: "Synthetic", description: "Cache" },
  });
  let lastPrompt = "";
  const runtime: CareerTaskRuntime = { runtimeFingerprint: "test", reasoner: async (prompt, _signal, phase) => {
    lastPrompt = prompt;
    return JSON.stringify(phase === "resume_text_plan" ? {
      kind: "field_plan", selections: [{ fieldId: "f", include: true, reason: "scope" }], questions: [{ fieldId: "f", question: "Which module?" }],
    } : { kind: "grounded_edits", selectedIds: ["E1"] });
  } };
  async function run(task: CareerTask, answer?: string) {
    await kernel.run(task.id, answer ? "answer" : "start", { expectedRevision: task.revision, runtimeBinding: task.runtimeBinding,
      sourceFingerprint: task.resume.sourceFingerprint, consent: true, answer }, runtime, access);
    for (let n = 0; n < 200; n++) {
      const next = CareerTaskSchema.parse(await kernel.readTask(task.id));
      if (next.status !== "running") return next;
      await delay(10);
    }
    throw Error("synthetic task timeout");
  }
  async function edit(part: string) {
    const planned = await run(await kernel.create(input(part), access));
    const plan = planned.writingPlan!;
    const drafted = await run(planned, JSON.stringify({ planHash: plan.hash, confirmed: true, selectedFieldIds: ["f"],
      answers: plan.questions.map(question => ({ questionId: question.id, text: "I led the " + part + " tests." })) }));
    const draft = drafted.draft!;
    await kernel.draftFeedback({ taskId: drafted.id, expectedRevision: drafted.revision, draftHash: draft.hash, patchId: draft.patches[0]!.id,
      text: "Reviewed behavior.\nI assisted with the " + part + " tests.", action: "edit", consent: true }, access);
    await kernel.memoryReview({ action: "review", consent: true }, access);
  }
  const command = async (action: MemorySkillCommand | undefined) => (await kernel.memorySkill(action, access)).map(row => MemorySkillView.parse(row));
  const activate = async (row: MemorySkillView) => (await command({ action: "activate", reference: row.reference,
    expectedGroupRevision: row.groupRevision, consent: true }))[0]!;
  try {
    await edit("cache");
    await edit("queue");
    assert.deepEqual(await command(undefined), []);
    await edit("retry");
    const [candidate] = await command(undefined);
    assert.equal(candidate!.status, "candidate");
    assert.equal(candidate!.sourceReferences?.length, 3);
    assert.ok(candidate!.document?.examples?.includes("I assisted with the cache tests."));
    assert.ok(candidate!.document?.counterexamples.includes("I led the cache tests."));
    assert.doesNotMatch(JSON.stringify(store.list("career-metric-skill")), /assisted|led the/);
    assert.equal((await activate(candidate!)).status, "active");
    const task = await kernel.create(input("presentation"), access);
    assert.equal(task.memoryMount?.skills[0]?.reference.id, candidate!.reference.id);
    await run(task);
    assert.match(lastPrompt, /Choose an action verb/);
    assert.doesNotMatch(lastPrompt, /I (?:assisted with|led) the cache tests/);
    const remote = await kernel.create({ ...input("cloud"), runtimeBinding: { ...binding, location: "cloud" } }, access);
    assert.equal(remote.memoryMount?.skills.length ?? 0, 0);
    await edit("expiry");
    const versions = await command(undefined);
    assert.equal(versions.length, 2);
    const next = versions.find(s => s.status === "candidate")!;
    await activate(next);
    assert.equal((await activate((await command(undefined)).find(s => s.status === "archived")!)).reference.id, candidate!.reference.id);
    await kernel.changeCorrectionMemory({ action: "revoke", reference: candidate!.sourceReferences![0]!, consent: true }, access);
    const orphan = (await command(undefined)).find(s => s.reference.id === candidate!.reference.id)!;
    assert.equal(orphan.document, undefined);
    assert.equal(orphan.tests.some(row => !row.passed), true);
    await assert.rejects(activate(orphan), /memory_skill_prerequisite/);
    assert.equal((await kernel.create(input("after"), access)).memoryMount?.skills.length ?? 0, 0);
  } finally {
    await kernel.close();
  }
});

test("a model cannot turn separate implementation and deployment scopes into a review warning", async t => {
  const { store } = await sandbox(t);
  const notes = [correction("algorithm"), correction("cluster")];
  notes[0]!.source!.quote = "独立负责缓存去重核心算法。";
  notes[1]!.source!.quote = "未参与缓存集群部署。";
  const groups = groupMemory(notes, []);
  const generated = await consolidate(groups, store, async () =>
    JSON.stringify({ summary: "false alarm", conflicts: [{left: 0, right: 1}] }), signal, allow);
  assert.deepEqual(publishPages(store, groups, generated, notes), []);
  assert.equal(hasReviewHint(store, notes), false);
  assert.doesNotMatch(visiblePages(store, groups)[0]!.markdown, /false alarm/);
});
