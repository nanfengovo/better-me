import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { CAREER_TASK_DEFAULT_BUDGET, CareerSemanticReviewSchema, CareerTaskSchema, careerRuntimeBinding, unacknowledgedSemanticPatchIds, type CareerTask, type CareerTaskBudget, type CareerTaskCreate, type CareerTaskEvidence, type UnderstandingReasoner } from "@better-me/agent-contracts";
import { CareerTaskService } from "../src/tasks/service.js";
import { evidence } from "../src/tasks/evidence.js";
import { runSemanticReview, semanticReviewPlan, type SemanticReviewHooks } from "../src/kernel/semantic-review.js";
import { SemanticVerifierError, type SemanticCheckInput, type SemanticVerdict, type SemanticVerifier } from "../src/verification/semantic-verifier.js";

const access = { session: "synthetic-session", valid: async () => true };
const binding = careerRuntimeBinding({ kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:11434/v1" } });
const target = { kind: "claim_text", locale: "zh", experienceId: "synthetic-exp", claimId: "synthetic-claim" } as const;
const original = "维护缓存模块。";
const sample = (budget: CareerTaskBudget = { ...CAREER_TASK_DEFAULT_BUDGET }): CareerTaskCreate => ({
  workspaceKey: "synthetic", idempotencyKey: "synthetic-semantic-create", objective: "为已选岗位准备专用简历草稿，不投递。", consent: true, runtimeBinding: binding, budget,
  job: { id: "job-fixture", company: "合成实验室", title: "后端工程师", description: "为缓存模块增加可测试性。", version: "j1" },
  resume: { id: "resume-fixture", name: "合成简历", sourceFingerprint: "immutable-fixture-version-1", fields: [{ id: "f1", targetRef: target, originalText: original }] },
  materials: [{ id: "design-a", kind: "design", label: "合成架构草案", text: "团队负责回归验证平台。" }],
});
const cmd = (t: CareerTask) => ({ expectedRevision: t.revision, sourceFingerprint: t.resume.sourceFingerprint, runtimeBinding: t.runtimeBinding, consent: true as const });
const options = (reasoner: UnderstandingReasoner) => ({ reasoner, runtimeFingerprint: "synthetic-destination" });
const state = (p: string) => JSON.parse(p.split("\n\n").at(-1)!) as { evidence: CareerTaskEvidence[] };
const tool = (name: string, args: Record<string, unknown> = {}) => JSON.stringify({ kind: "tool", tool: name, ...args });
const identity = { adapter: "instruct-json" as const, model: "synthetic-verifier:latest", modelDigest: "a".repeat(64), promptVersion: "semantic-entailment-v1" };
function verifier(judge: (input: SemanticCheckInput, call: number) => SemanticVerdict): SemanticVerifier & { calls: SemanticCheckInput[] } {
  const calls: SemanticCheckInput[] = [];
  return { calls, identity: async () => identity, check: async input => { calls.push(input); return judge(input, calls.length); } };
}
async function fixture(fn: (service: CareerTaskService) => Promise<void>, semanticVerifier?: SemanticVerifier) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-semantic-synthetic-"));
  const s = new CareerTaskService({ ownerId: "synthetic-A", directory: path.join(dir, "owner"), ...(semanticVerifier ? { semanticVerifier } : {}) });
  try { await fn(s); } finally { await s.close(); await rm(dir, { recursive: true, force: true }); }
}
async function settled(s: CareerTaskService, id: string) { for (let i = 0; i < 400; i++) { const t = await s.get(id); if (t.status !== "running") return CareerTaskSchema.parse(t); await delay(4); } throw Error("synthetic wait expired"); }
/** read_job → read_resume → draft(s). Drafts cite only the resume field, never the team design material. */
function drafting(proposals: string[]) {
  let calls = 0, drafts = 0;
  return { reasoner: options(async p => {
    calls++;
    if (calls === 1) return tool("read_job");
    if (calls === 2) return tool("read_resume", { id: "f1" });
    const resume = state(p).evidence.filter(item => item.kind === "resume").map(item => item.id);
    const proposedText = proposals[Math.min(drafts++, proposals.length - 1)]!;
    return JSON.stringify({ kind: "draft", patches: [{ fieldId: "f1", targetRef: target, originalText: original, proposedText, evidenceIds: resume, rationale: "回应岗位的测试要求。" }], unknowns: [] });
  }), drafts: () => drafts };
}

test("a guard-passing draft that adds an unsupported responsibility is flagged, charged and needs per-item acknowledgement", async () => {
  const check = verifier(({ claim }) => claim.includes("回归验证")
    ? { verdict: "not_supported", issues: [{ claimText: "回归验证", category: "responsibility" }] } : { verdict: "supported", issues: [] });
  await fixture(async s => {
    let t = await s.create(sample(), access);
    const flow = drafting(["维护缓存模块与回归验证。"]);
    t = CareerTaskSchema.parse(await s.run(t.id, "start", cmd(t), flow.reasoner, access)); t = await settled(s, t.id);
    assert.equal(t.status, "awaiting_review", t.error);
    const review = t.draft!.semanticReview!;
    assert.equal(CareerSemanticReviewSchema.safeParse(review).success, true);
    assert.equal(review.status, "checked"); assert.equal(review.draftHash, t.draft!.hash); assert.deepEqual(review.verifier, identity);
    const patch = t.draft!.patches[0]!;
    assert.deepEqual(review.flaggedPatchIds, [patch.id]);
    assert.equal(review.findings[0]!.verdict, "not_supported"); assert.equal(review.findings[0]!.issues[0]!.category, "responsibility");
    assert.equal(check.calls.length, 1);
    assert.equal(check.calls[0]!.premise, original, "only the person's own field text is the premise; team design material is never proof");
    assert.equal(check.calls[0]!.original, original);
    assert.equal(t.usage.toolCalls, 3, "two reads + one semantic check on the same task ledger");
    assert.ok(t.events.some(event => event.kind === "tool_call" && event.detail.includes("semantic entailment")));
    assert.deepEqual(unacknowledgedSemanticPatchIds(review, [patch.id]), [patch.id]);
    const base = { expectedRevision: t.revision, draftHash: t.draft!.hash, approvedPatchIds: [patch.id], versionId: "synthetic-v2" };
    await assert.rejects(s.receipt(t.id, { ...base, acknowledgedSemanticPatchIds: ["patch_not_in_draft"] }, access), /semantic_acknowledgement_invalid/);
    t = await s.receipt(t.id, { ...base, acknowledgedSemanticPatchIds: [patch.id] }, access);
    assert.equal(t.status, "completed"); assert.deepEqual(t.receipt?.acknowledgedSemanticPatchIds, [patch.id]);
    assert.ok(t.events.some(event => event.kind === "receipt" && event.detail.includes("acknowledged by the person")));
  }, check);
});

test("a contradiction proven by an exact source quote rejects the draft into a charged repair", async () => {
  const check = verifier(({ claim }) => claim.includes("主持")
    ? { verdict: "contradicted", issues: [{ claimText: "主持缓存模块", category: "title", premiseQuote: "维护缓存模块" }] } : { verdict: "supported", issues: [] });
  await fixture(async s => {
    let t = await s.create(sample(), access);
    const flow = drafting(["主持缓存模块重构。", "维护缓存模块的可测试性。"]);
    t = CareerTaskSchema.parse(await s.run(t.id, "start", cmd(t), flow.reasoner, access)); t = await settled(s, t.id);
    assert.equal(t.status, "awaiting_review", t.error);
    assert.equal(flow.drafts(), 2, "the model repaired after the semantic rejection");
    assert.ok(t.events.some(event => event.detail.includes("semantic_claim_contradicted")));
    assert.equal(t.draft!.patches[0]!.proposedText, "维护缓存模块的可测试性。");
    assert.equal(t.draft!.semanticReview!.flaggedPatchIds.length, 0);
    assert.equal(t.usage.toolCalls, 4, "both semantic checks stay charged");
    assert.equal(t.usage.modelCalls, 4);
  }, check);
});

test("without a verifier or capacity nothing passes silently: the review says what did not run", async () => {
  await fixture(async s => {
    let t = await s.create(sample(), access);
    t = CareerTaskSchema.parse(await s.run(t.id, "start", cmd(t), drafting(["维护缓存模块与回归验证。"]).reasoner, access)); t = await settled(s, t.id);
    assert.equal(t.status, "awaiting_review", t.error);
    assert.equal(t.draft!.semanticReview!.status, "unavailable"); assert.equal(t.draft!.semanticReview!.reason, "verifier_not_configured");
    assert.equal(t.draft!.semanticReview!.findings[0]!.verdict, "unchecked"); assert.equal(t.usage.toolCalls, 2);
  });
  const check = verifier(() => ({ verdict: "supported", issues: [] }));
  await fixture(async s => {
    let t = await s.create(sample({ ...CAREER_TASK_DEFAULT_BUDGET, maxToolCalls: 2 }), access);
    t = CareerTaskSchema.parse(await s.run(t.id, "start", cmd(t), drafting(["维护缓存模块与回归验证。"]).reasoner, access)); t = await settled(s, t.id);
    assert.equal(t.status, "awaiting_review", t.error);
    assert.equal(t.draft!.semanticReview!.status, "partial"); assert.equal(t.draft!.semanticReview!.findings[0]!.reason, "budget_limited");
    assert.equal(check.calls.length, 0, "no check is dispatched without a free tool call"); assert.equal(t.usage.toolCalls, 2);
  }, check);
});

const draftTask = (statement = "本人负责缓存失效测试。") => {
  const resume = evidence("resume", "resume:f1", "f1", original), answer = evidence("user_statement", "answer:q1", "answer", statement), team = evidence("design", "material:design-a", "design", "团队负责回归验证平台。");
  const task = { evidence: [resume, answer, team] } as unknown as CareerTask;
  const patch = (id: string, proposedText: string, evidenceIds: string[], sentences?: { text: string; evidenceIds: string[] }[]) =>
    ({ id, fieldId: "f1", targetRef: target, originalText: original, proposedText, evidenceIds, rationale: "r", ...(sentences ? { sentences } : {}) });
  return { task, resume, answer, team, patch };
};

test("the plan checks only new, non-verbatim sentences against personal evidence", () => {
  const { task, resume, answer, team, patch } = draftTask();
  const draft = { hash: "h", unknowns: [], patches: [
    patch("p-same", original, [resume.id]),
    patch("p-copy", "本人负责缓存失效测试。", [resume.id, answer.id]),
    patch("p-new", "维护缓存模块。负责回归验证平台。", [resume.id, team.id], [{ text: "维护缓存模块。", evidenceIds: [resume.id] }, { text: "负责回归验证平台。", evidenceIds: [resume.id, team.id] }]),
    patch("p-team", "负责回归验证平台。", [team.id]),
  ] } as unknown as NonNullable<CareerTask["draft"]>;
  const plan = semanticReviewPlan(task, draft);
  assert.deepEqual(plan.items.map(item => [item.patchId, item.sentenceIndex]), [["p-new", 1]]);
  assert.equal(plan.items[0]!.premise, original, "team material never becomes the premise");
  assert.deepEqual(plan.skipped.map(item => [item.patchId, item.reason]), [["p-team", "no_personal_evidence"]]);
});

test("runner records failures as unchecked, stops on time and never dispatches past capacity", async () => {
  const { task, resume, patch } = draftTask();
  const draft = { hash: "h", unknowns: [], patches: [patch("p1", "维护缓存模块与回归验证。", [resume.id]), patch("p2", "维护缓存模块与压测。", [resume.id])] } as unknown as NonNullable<CareerTask["draft"]>;
  const plan = semanticReviewPlan(task, draft);
  const ledger: string[] = [];
  const hooks = (capacity: { toolCalls: number; activeMs: number }): SemanticReviewHooks => ({ signal: new AbortController().signal,
    available: async () => capacity,
    reserve: async item => { ledger.push(`reserve:${item.patchId}`); capacity.toolCalls--; return ledger.length; },
    record: async (call, result) => { ledger.push(`record:${call}:${result.verified ? "ok" : result.error}`); } });
  const failing: SemanticVerifier = { identity: async () => identity, check: async () => { throw new SemanticVerifierError("verifier_invalid_output"); } };
  const review = await runSemanticReview(draft, plan, failing, hooks({ toolCalls: 1, activeMs: 600_000 }));
  assert.equal(review.status, "partial"); assert.deepEqual(review.flaggedPatchIds, []);
  assert.deepEqual(review.findings.map(item => item.reason), ["verifier_invalid_output", "budget_limited"]);
  assert.deepEqual(ledger, ["reserve:p1", "record:1:verifier_invalid_output"]);
  const slow = await runSemanticReview(draft, plan, failing, hooks({ toolCalls: 5, activeMs: 1000 }));
  assert.deepEqual(slow.findings.map(item => item.reason), ["time_limited", "time_limited"]);
  const down: SemanticVerifier = { identity: async () => { throw new SemanticVerifierError("verifier_model_missing"); }, check: async () => ({ verdict: "supported", issues: [] }) };
  const unavailable = await runSemanticReview(draft, plan, down, hooks({ toolCalls: 5, activeMs: 600_000 }));
  assert.equal(unavailable.status, "unavailable"); assert.equal(unavailable.reason, "verifier_model_missing");
});

test("draft_from_anchor runs semantic review and text_v1 verbatim edits skip redundant verifier calls", async () => {
  const anchorCheck = verifier(({ claim }) => claim.includes("云原生架构")
    ? { verdict: "not_supported", issues: [{ claimText: "云原生架构", category: "skill" }] } : { verdict: "supported", issues: [] });
  await fixture(async s => {
    let t = await s.create(sample(), access);
    let calls = 0;
    const reasoner = options(async p => {
      calls++;
      if (calls === 1) return tool("read_job");
      if (calls === 2) return tool("read_resume", { id: "f1" });
      const resumeIds = state(p).evidence.filter(item => item.kind === "resume").map(item => item.id);
      return JSON.stringify({
        kind: "draft_from_anchor",
        patches: [{ anchorEvidenceId: resumeIds[0]!, supportingEvidenceIds: [], proposedText: "维护缓存模块与云原生架构。", rationale: "贴合岗位技术方向。" }],
        unknowns: [],
      });
    });
    t = CareerTaskSchema.parse(await s.run(t.id, "start", cmd(t), reasoner, access));
    t = await settled(s, t.id);
    assert.equal(t.status, "awaiting_review", t.error);
    assert.equal(anchorCheck.calls.length, 1);
    assert.deepEqual(t.draft!.semanticReview!.flaggedPatchIds, [t.draft!.patches[0]!.id]);
    assert.equal(t.draft!.semanticReview!.findings[0]!.issues[0]!.category, "skill");
  }, anchorCheck);

  const verbatimCheck = verifier(() => { throw new Error("must not be called for verbatim confirmed edits"); });
  await fixture(async s => {
    let t = await s.create({ ...sample(), workflow: "text_v1", idempotencyKey: "synthetic-semantic-textv1" }, access);
    const planReasoner = options(async () => JSON.stringify({
      kind: "field_plan",
      selections: [{ fieldId: "f1", include: true, reason: "直接对应岗位缓存模块要求" }],
      questions: [{ fieldId: "f1", question: "本人补充了哪些缓存测试？" }],
    }));
    t = CareerTaskSchema.parse(await s.run(t.id, "start", cmd(t), planReasoner, access));
    t = await settled(s, t.id);
    assert.equal(t.status, "awaiting_answer", t.error);
    const plan = t.writingPlan!;
    const answerPayload = JSON.stringify({
      planHash: plan.hash,
      selectedFieldIds: ["f1"],
      confirmed: true,
      answers: plan.questions.map(q => ({ questionId: q.id, text: "本人补充了缓存失效单测。" })),
    });
    const draftReasoner = options(async () => JSON.stringify({ kind: "grounded_edits", selectedIds: ["E1"] }));
    t = CareerTaskSchema.parse(await s.run(t.id, "answer", { ...cmd(t), answer: answerPayload }, draftReasoner, access));
    t = await settled(s, t.id);
    assert.equal(t.status, "awaiting_review", t.error);
    assert.equal(verbatimCheck.calls.length, 0);
    assert.equal(t.draft!.semanticReview!.status, "checked");
    assert.equal(t.draft!.semanticReview!.reason, "no_new_sentences");
    assert.deepEqual(t.draft!.semanticReview!.flaggedPatchIds, []);
  }, verbatimCheck);
});
