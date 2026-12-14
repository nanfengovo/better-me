/** Run with pnpm exec tsx apps/agent-host/scripts/memory-live.ts. Only generated fixtures and a pinned, installed local model. */
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { careerRuntimeBinding, CareerTaskSchema, ProjectUnderstandingTaskSchema, projectMemoryFieldKey } from "@better-me/agent-contracts";
import { localConsolidator } from "../src/memory/consolidation.js";
import { StudioArtifactStore } from "../src/career-studio/storage.js";
import { AgentTaskKernel, type CareerTaskRuntime } from "../src/kernel/service.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { createLocalOllamaClient } from "../src/privacy/local-ollama.js";
import { DEFAULT_SEMANTIC_VERIFIER_MODEL } from "../src/verification/semantic-verifier.js";

const endpoint = "http://127.0.0.1:11434";
const model = process.argv.find(arg => arg.startsWith("--model="))?.slice(8) ?? DEFAULT_SEMANTIC_VERIFIER_MODEL;
const tags = await (await fetch(endpoint + "/api/tags", { redirect: "error", signal: AbortSignal.timeout(15000) })).json();
const installed = tags.models.find((entry: { name: string }) => entry.name === model);
assert.ok(installed && !installed.remote_host && !installed.remote_model, "An installed local Ollama model is required");
const client = createLocalOllamaClient({ model, endpoint, expectedDigest: installed.digest, metadataTimeoutMs: 15000, generation: { contextTokens: 8192, maxOutputTokens: 1024 } });
const binding = careerRuntimeBinding({ kind: "model", modelSettings: { provider: "ollama", baseUrl: endpoint, model } });
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "betterme-memory-live-")));
const store = new StudioArtifactStore("synthetic-memory-live", path.join(root, "studio"));
let consolidationCalls = 0;
const kernel = new AgentTaskKernel({ memoryReasoner: localConsolidator(inner => ({ ...inner, complete(input) {
  consolidationCalls++;
  return inner.complete(input);
} })), directory: path.join(root, "tasks"), ownerId: store.ownerId, correctionMemoryStore: () => store });
const access = { session: "synthetic-live", valid: async () => true };
const budget = { maxInputBytes: 60000, maxOutputBytes: 12000, maxActiveMs: 90000 };
const targetRef = { kind: "claim_text", experienceId: "cache-team", claimId: "cache-claim", locale: "en" } as const;
const sourceText = "Assisted the team with cache tests in staging.";
let calls = 0;
const runtime: CareerTaskRuntime = { runtimeFingerprint: installed.digest, reasoner: async (prompt, signal, phase, _images, candidate, contract) => {
  const protocol = careerTaskProtocol(phase, candidate, contract);
  let schema = protocol.schema;
  if (phase === "project_understanding") {
    const state = JSON.parse(prompt.split("\n\n").find(part => part.startsWith('{"project":'))!);
    const ids: string[] = state.context.evidence.filter((row: { path: string }) => row.path === "Cache.cs").map((row: { id: string }) => row.id);
    schema = !ids.length ? z.object({ kind: z.literal("read"), requests: z.array(z.object({
      grantId: z.literal(grantId), operation: z.literal("read"), path: z.literal("Cache.cs") })).length(1) })
      : z.object({ kind: z.literal("reply"), message: z.string(), readyForConfirmation: z.literal(true),
        understanding: z.object({ summary: z.string(), terms: z.array(z.string()).max(0), unknowns: z.array(z.string()).max(2),
          boundaries: z.array(z.string()).max(2), claims: z.array(z.object({ id: z.string(), text: z.string(), kind: z.literal("source"),
            evidenceIds: z.array(z.enum(ids)).length(1) })).length(1) }) });
  } else {
    assert.ok(!prompt.includes("Cache.cs") && !prompt.includes("DeduplicateRequest"));
  }
  calls++;
  const result = await client.complete({ prompt: protocol.instructions + "\n" + prompt, signal, budget,
    jsonSchema: z.toJSONSchema(schema, { target: "draft-7" }) });
  console.log(JSON.stringify({ phase, raw: JSON.parse(result) }));
  return result;
} };
async function settled(id: string) {
  for (let step = 0; step < 1500; step++) {
    const task = await kernel.readTask(id);
    if (task.status !== "running") return task;
    await delay(200);
  }
  throw Error("Task timeout");
}
let grantId = "";
try {
  const file = path.join(root, "Cache.cs");
  await writeFile(file, "class Cache { bool DeduplicateRequest(string key) => cache.TryAdd(key, true); }");
  let project = await kernel.createTask({ kind: "project_understanding", workspaceKey: "memory-live:edition:job",
    project: { label: "Cache", projectKey: projectMemoryFieldKey(targetRef), sourceText }, objective: "Inspect Cache.cs. Describe only the code behavior in one sentence.",
    runtimeBinding: binding, consent: true, idempotencyKey: "live-project-source", budget: {maxToolCalls: 15, maxActiveMs: 240000, maxModelCalls: 6} }, access);
  project = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(project.id, project.revision, file, access));
  grantId = project.project.grants[0]!.id;
  await kernel.run(project.id, "start", { expectedRevision: project.revision, sourceFingerprint: project.sourceFingerprint, runtimeBinding: binding,
    consent: true, projectTurn: { expectedRevision: project.revision, idempotencyKey: "live-read-turn", answer: "Read Cache.cs, cite the implementation, then summarize for review.",
      selectedOptionIds: [], consentToSend: true } }, runtime, access);
  project = ProjectUnderstandingTaskSchema.parse(await settled(project.id));
  assert.equal(project.status, "awaiting_review", project.error);
  project = ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(project.id, project.revision, project.project.summaryHash!, access));
  const evidence = project.project.evidence.find(row => row.path === "Cache.cs")!;
  assert.ok(evidence);
  const [memory] = process.argv.includes("--explicit")
    ? await kernel.projectMemory({ action: "save", sourceTaskId: project.id, expectedRevision: project.revision, evidenceId: evidence.id, consent: true }, access)
    : await kernel.projectMemory(undefined, access);
  assert.ok(memory, "Project confirmation should capture a citable memory");
  let writing = await kernel.create({ workflow: "text_v1", writingPolicy: "source_rewrite", workspaceKey: "memory-live",
    resume: { id: "edition", name: "Synthetic CV", sourceFingerprint: "synthetic-v1", fields: [{ id: "cache", targetRef, originalText: sourceText }] },
    job: { title: "Backend engineer", company: "Synthetic", description: "We need production ownership of cache services." },
    objective: "Polish the English bullet, keep staging and personal scope precise.", consent: true, runtimeBinding: binding,
    ...(process.argv.includes("--explicit") ? { memoryReference: memory!.reference } : {}), idempotencyKey: "live-resume-task" }, access);
  const command = () => ({ expectedRevision: writing.revision, runtimeBinding: binding, sourceFingerprint: writing.resume.sourceFingerprint, consent: true as const });
  if (!process.argv.includes("--explicit")) assert.deepEqual(writing.memoryMount?.fields[0]?.projects, [memory.reference]);
  await kernel.run(writing.id, "start", command(), runtime, access);
  writing = CareerTaskSchema.parse(await settled(writing.id));
  assert.equal(writing.status, "awaiting_answer", writing.error);
  const plan = writing.writingPlan!;
  assert.match(plan.questions[0]?.question ?? "", /本人/);
  await kernel.run(writing.id, "answer", { ...command(), answer: JSON.stringify({ planHash: plan.hash, confirmed: true,
    selectedFieldIds: ["cache"], answers: plan.questions.map(q => ({ questionId: q.id, text: "I tested cache behavior in staging with the team." })) }) }, runtime, access);
  writing = CareerTaskSchema.parse(await settled(writing.id));
  assert.equal(writing.status, "awaiting_review", writing.error);
  const final = writing.draft!.patches[0]?.proposedText;
  assert.ok(final && /staging/i.test(final) && !/production|deployed|led\b/i.test(final));
  console.log(JSON.stringify({ model, digest: installed.digest, calls, final, status: writing.status }));
  if (!process.argv.includes("--explicit")) {
    const notes = async () => kernel.listCorrectionMemories(undefined, access);
    const approve = async (origin: string) => {
      const note = (await notes()).find(row => row.origin === origin && row.focus === "environment" && row.status !== "revoked");
      assert.ok(note, origin);
      if (note.status === "active") {
        assert.equal(note.activation, "direct");
        return note;
      }
      return kernel.changeCorrectionMemory({ action: "approve", reference: note.reference, consent: true }, access);
    };
    await approve("answer");
    const updated = await kernel.draftFeedback({ taskId: writing.id, expectedRevision: writing.revision, draftHash: writing.draft!.hash,
      patchId: writing.draft!.patches[0]!.id, action: "edit", text: sourceText + "\nI independently led the production deployment of the cache.", consent: true }, access);
    assert.ok(updated.draft?.semanticReview?.flaggedPatchIds.length);
    await approve("edit");
    const rejected = await kernel.draftFeedback({ taskId: updated.id, expectedRevision: updated.revision, draftHash: updated.draft!.hash,
      patchId: updated.draft!.patches[0]!.id, action: "reject", text: "I only assisted the staging tests. I did not lead or deploy this project.", consent: true }, access);
    assert.equal(rejected.draft!.patches.length, 0);
    const rejection = await approve("reject");
    const pending = await kernel.memoryReview({ action: "read" }, access);
    assert.equal(pending.status, "waiting");
    const idle = process.argv.includes("--idle");
    if (idle) {
      console.log(JSON.stringify({ status: pending.status, scheduled: new Date().toISOString(), dueAt: pending.dueAt }));
      for (let step = 0; step < 130 && !consolidationCalls; step++) await delay(2000);
      assert.equal(consolidationCalls, 1, "idle trigger did not dispatch the local reviewer");
    }
    let review = await kernel.memoryReview(idle ? { action: "read" } : { action: "review", consent: true }, access);
    for (let step = 0; step < 80 && review.status === "waiting"; step++) {
      await delay(1000);
      review = await kernel.memoryReview({ action: "read" }, access);
    }
    console.log(JSON.stringify({ consolidationCalls, mode: review.pages?.[0]?.mode, conflicts: review.suggestions.map(row => row.kind),
      wiki: review.pages?.[0]?.markdown }));
    assert.equal(review.pages?.[0]?.mode, "model");
    assert.equal(consolidationCalls, 1);
    const nextJob = (key: string) => kernel.create({
      workflow: "text_v1", writingPolicy: "source_rewrite", workspaceKey: "memory-live",
      resume: { id: "edition", name: "Synthetic CV", sourceFingerprint: "synthetic-v2", fields: [
        { id: "cache", targetRef, originalText: "As part of my daily work I assisted the team with cache tests in staging." },
      ] },
      job: { title: "Reliability engineer", company: "Other synthetic company", description: "Cache reliability." },
      objective: "Remove the introductory preamble. Preserve the original past-tense action and scope.",
      consent: true, runtimeBinding: binding, idempotencyKey: key,
    }, access);
    writing = await nextJob("second-employer");
    const rechecked = writing.memoryMount?.fields[0];
    assert.ok(rechecked?.corrections.some(ref => ref.id === rejection.reference.id));
    assert.ok(rechecked?.reusedOwnership, "a precise, approved role should be reused for a wording-only edit");
    await kernel.run(writing.id, "start", command(), runtime, access);
    writing = CareerTaskSchema.parse(await settled(writing.id));
    assert.equal(writing.status, "awaiting_answer", writing.error);
    const followUp = writing.writingPlan!;
    assert.equal(followUp.questions.length, 0, "do not repeat role questions during a wording-only pass");
    await kernel.run(writing.id, "answer", { ...command(), answer: JSON.stringify({ planHash: followUp.hash, confirmed: true,
      selectedFieldIds: ["cache"], answers: followUp.questions.map(q => ({ questionId: q.id, text: "没有补充" })) }) }, runtime, access);
    writing = CareerTaskSchema.parse(await settled(writing.id));
    assert.equal(writing.status, "awaiting_review", writing.error);
    const result = writing.draft?.patches[0]?.proposedText;
    assert.ok(result && /assisted/i.test(result) && /staging/i.test(result) && !/production|deployed|led\b/i.test(result));
    console.log(JSON.stringify({ followUp: result, reusedOwnership: true, checks: followUp.questions.length }));
    await kernel.changeCorrectionMemory({ action: "revoke", reference: rejection.reference, consent: true }, access);
    const after = await nextJob("after-withdrawal");
    assert.ok(!after.memoryMount?.fields.some(row => row.corrections.some(ref => ref.id === rejection.reference.id)));
    assert.equal((await kernel.memoryReview({ action: "read" }, access)).pages?.length, 0);
  }
} finally {
  await kernel.close();
  store.close();
  await rm(root, { recursive: true, force: true });
}
