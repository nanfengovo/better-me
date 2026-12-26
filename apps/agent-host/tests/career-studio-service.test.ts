import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import type { CommitteeReport } from "@better-me/core/career-intelligence";
import type { StudioContext, StudioOperation } from "../src/career-studio/contracts.js";
import { access, committeeBody, finished, input, protocolResponse, runtime, setup } from "./fixtures/career-studio-service.js";

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

test("context selection is owner/session/content-bound, rejects sensitive/duplicate input and stays a selected snapshot", async t => {
  const fixture = await setup(t), { studio } = fixture;
  const created = await studio.createContext(input(), access);
  assert.equal(created.context.ownerId, "owner-a"); assert.equal(created.context.session, access.session); assert.equal(created.claimHashes["claim-1"]?.length, 64);
  assert.match(created.limitations.join(" "), /不是业务库版本回执/);
  await assert.rejects(studio.getContext(created.context.id, { ...access, session: "other-session" }), /studio_context_stale/);
  await assert.rejects(studio.getContext(created.context.id, { ...access, valid: async () => false }), /studio_interaction_invalid/);
  await assert.rejects(studio.createContext({ ...input(), claims: [input().claims[0], input().claims[0]] }, access), /duplicate_studio_input/);
  const sensitive = input(); sensitive.claims[0]!.text = "api_key = 'synthetic-credential-not-a-real-secret'";
  await assert.rejects(studio.createContext(sensitive, access), /studio_sensitive_or_large_input/);
  assert.throws(() => fixture.open("owner-b"), /studio_owner_mismatch/);
});

test("committee facade uses real bounded EvidenceBroker excerpts and four independent model roles, not a fixed completed report", async t => {
  const fixture = await setup(t), context = (await fixture.studio.createContext(input(), access)).context;
  const pending = await fixture.committee(committeeBody(context.id, fixture), access);
  assert.equal(pending.status, "running");
  const operation = await finished(fixture, context.id, pending.id), report = operation.output as CommitteeReport;
  assert.equal(operation.status, "completed", operation.errorCode); assert.equal(report.status, "completed");
  assert.equal(report.roles.length, 7); assert.equal(report.usage.modelCalls, 14); assert.equal(report.usage.toolCalls, 14);
  assert.equal(report.claims[0]!.support, "supported");
  assert.ok(report.claims[0]!.citations.some(citation => citation.quote.includes("singleWriterLease")));
  const snapshot = (await fixture.harness.kernel.describeStudioCommittee(pending.id, access)).snapshot;
  const source = snapshot.evidence.find(item => item.provenance === "source")!;
  assert.equal(source.startLine, 1); assert.equal(source.endLine, 2); assert.equal(source.sourceHash.length, 64);
  const firstCalls = fixture.calls.filter(call => /stage=independent/.test(call.prompt));
  assert.equal(firstCalls.length, 8);
  for (const call of firstCalls) assert.deepEqual(JSON.parse(call.prompt.match(/^PEER_FINDINGS=(.*)$/m)![1]!), []);
  const before = fixture.calls.length, repeated = await fixture.committee(committeeBody(context.id, fixture), access);
  assert.equal(repeated.id, operation.id); assert.equal(repeated.status, "completed"); assert.equal(fixture.calls.length, before);
  await assert.rejects(fixture.committee({ ...committeeBody(context.id, fixture), claimIds: [] }, access));
  await assert.rejects(fixture.committee({ ...committeeBody(context.id, fixture), statements: [] }, access), /idempotency_conflict/);
});

test("unchecked personal contribution cannot be promoted by source code or model agreement", async t => {
  const fixture = await setup(t), selected = input(); selected.claims[0]!.confirmedByUser = false;
  const context = (await fixture.studio.createContext(selected, access)).context, pending = await fixture.committee(committeeBody(context.id, fixture), access);
  const operation = await finished(fixture, context.id, pending.id), report = operation.output as CommitteeReport;
  assert.equal(report.claims[0]!.support, "unknown");
  assert.equal(report.claims[0]!.contribution, "unknown");
  assert.ok(report.issues.some(issue => issue.code === "personal_contribution_unknown"));
});

test("cancellation and late responses never turn an in-flight model result into an adopted completed operation", async t => {
  const started = deferred<void>(), release = deferred<void>();
  const fixture = await setup(t, async request => { started.resolve(); await release.promise; return protocolResponse(request); });
  const context = (await fixture.studio.createContext(input(), access)).context, pending = await fixture.committee(committeeBody(context.id, fixture), access);
  await started.promise;
  await assert.rejects(fixture.studio.cancel({ contextId: context.id, operationId: pending.id }, access), /studio_committee_controls_moved_to_agent_tasks/);
  const cancelled = await fixture.harness.pause(pending.id, access);
  assert.equal(cancelled.status, "paused"); release.resolve();
  await new Promise(resolve => setTimeout(resolve, 15));
  const after = await fixture.studio.operation({ contextId: context.id, operationId: pending.id }, access);
  assert.equal(after.taskStatus, "paused"); assert.ok(!after.output);
});

test("source revision changes during kernel dispatch reject adoption of old code", async t => {
  let file = "", changed = false;
  const fixture = await setup(t, async request => {
    const output = protocolResponse(request);
    if (!changed) { changed = true; await fs.writeFile(file, "// different source version\nexport const unrelated = false;\n", { mode: 0o600 }); }
    return output;
  }); file = fixture.sourceFile;
  const context = (await fixture.studio.createContext(input(), access)).context, pending = await fixture.committee(committeeBody(context.id, fixture), access);
  const operation = await finished(fixture, context.id, pending.id);
  assert.notEqual(operation.status, "completed"); assert.equal(operation.errorCode, "studio_source_changed");
  const report = operation.output as CommitteeReport; assert.equal(report.status, "failed"); assert.equal(report.claims[0]!.support, "unknown");
});

test("kernel and SQLite restart revoke old context, preserve interrupted task and never replay models", async t => {
  const started = deferred<void>(), release = deferred<void>();
  const fixture = await setup(t, async request => { started.resolve(); await release.promise; return protocolResponse(request); });
  const context = (await fixture.studio.createContext(input(), access)).context, pending = await fixture.committee(committeeBody(context.id, fixture), access);
  await started.promise; await fixture.harness.close(); fixture.studio.close(); const calls = fixture.calls.length, restarted = fixture.open();
  assert.equal(restarted.store.get<StudioContext>("context", context.id)!.value.revoked, true);
  assert.equal(restarted.store.get("operation", pending.id), undefined, "new tasks never gain a second SQLite execution record");
  const resumedKernel = fixture.harnesses.get(restarted)!.kernel;
  assert.equal((await resumedKernel.readTask(pending.id)).status, "interrupted");
  await assert.rejects(restarted.getContext(context.id, access), /studio_context_stale/);
  release.resolve(); await new Promise(resolve => setTimeout(resolve, 15)); assert.equal(fixture.calls.length, calls);
  assert.equal((await resumedKernel.readTask(pending.id)).status, "interrupted");
});

test("retired direct committee executor rejects generation without model calls or artifacts", async t => {
  const fixture = await setup(t), context = (await fixture.studio.createContext(input(), access)).context;
  await assert.rejects(fixture.studio.committee(committeeBody(context.id, fixture), access), error => error instanceof Error && "status" in error && error.status === 410);
  assert.equal(fixture.calls.length, 0); assert.deepEqual(await fixture.harness.kernel.listTasks(), []);
  assert.equal(fixture.studio.store.list("operation", 100).length, 0);
});

test("retired committee generation preserves complete legacy history without a new task or SQLite rewrite", async t => {
  const fixture = await setup(t), context = (await fixture.studio.createContext(input(), access)).context;
  const at = new Date().toISOString(), legacy: StudioOperation = { id: "d".repeat(64), contextId: context.id, kind: "committee", inputHash: "e".repeat(64),
    status: "completed", startedAt: at, updatedAt: at, output: { historicalText: "  历史完整记录😀\r\n不代表当前采用授权。\r\nTAIL  " } };
  fixture.studio.store.put("operation", legacy.id, 0, legacy);
  const before = JSON.stringify(fixture.studio.store.get("operation", legacy.id));
  assert.deepEqual(await fixture.studio.operation({ contextId: context.id, operationId: legacy.id }, access), legacy);
  assert.deepEqual((await fixture.studio.history({ contextId: context.id }, access)).operations, [legacy]);
  await assert.rejects(fixture.studio.committee(committeeBody(context.id, fixture), access), /studio_committee_moved_to_agent_tasks/);
  assert.equal(JSON.stringify(fixture.studio.store.get("operation", legacy.id)), before);
  assert.deepEqual(await fixture.harness.kernel.listTasks(), []); assert.equal(fixture.calls.length, 0);
});

test("simulation uses frozen explicit skills/self-report weight, cannot unlock unknown salaries or job availability", async t => {
  const fixture = await setup(t), context = (await fixture.studio.createContext(input(), access)).context;
  const plan = { id: "two-week-evals", description: "补齐评测。", hypotheticalFacts: [{ id: "hypothesis-eval", description: "假设完成评测", skillIds: ["evaluation"], contribution: "implementation" }], cost: { days: 14, hours: 28 },
    sensitivities: [{ id: "full", realizationFraction: 1, transferability: 1 }] };
  const pending = await fixture.studio.simulation({ contextId: context.id, idempotencyKey: "simulation-1", consent: true, runtime, plan }, access);
  const operation = await finished(fixture, context.id, pending.id), report = operation.output as { baseline: { distribution: { mean: number } }; scenarios: Array<{ distribution: { mean: number }; conditionalUnlocks: string[]; highSalaryConditionalUnlocks: string[] }> };
  assert.equal(operation.status, "completed"); assert.equal(report.baseline.distribution.mean, 25); assert.equal(report.scenarios[0]!.distribution.mean, 75);
  assert.deepEqual(report.scenarios[0]!.conditionalUnlocks, []); assert.deepEqual(report.scenarios[0]!.highSalaryConditionalUnlocks, []);
  assert.equal(fixture.calls.length, 0, "deterministic coverage is not faked as a model run");
});

test("forensics preserves missing salary/activity/availability and only groups explicit bound company-role-location", async t => {
  const fixture = await setup(t), selected = input(); selected.jobs.push({ ...selected.jobs[0]!, id: "job-2", companyKey: null, platform: "another-board" });
  const context = (await fixture.studio.createContext(selected, access)).context;
  const pending = await fixture.studio.forensics({ contextId: context.id, idempotencyKey: "forensics-1", consent: true, publicObservations: [] }, access);
  const operation = await finished(fixture, context.id, pending.id), report = operation.output as { signals: Array<{ code: string; sourceRefs: unknown[]; uncertainty: string[] }>; unknowns: string[]; mergeProposals: unknown[]; limitations: string[] };
  assert.equal(operation.status, "completed"); assert.deepEqual(report.mergeProposals, []);
  assert.ok(report.unknowns.includes("unresolved_job_binding:job-2")); assert.ok(report.unknowns.includes("salary_unknown:job-1"));
  assert.ok(report.unknowns.includes("availability_unknown:job-1")); assert.match(report.limitations.join(" "), /not proof of a ghost job/);
  assert.ok(report.signals.every(signal => signal.sourceRefs.length > 0 && signal.uncertainty.length > 0));
  assert.doesNotMatch(JSON.stringify(report), /45h|合规核验通过|社区已交叉核验/);
});

test("publication review revalidates source versions after committee completion before creating any publishable evidence record", async t => {
  const fixture = await setup(t), created = await fixture.studio.createContext(input(), access), context = created.context;
  const pending = await fixture.committee(committeeBody(context.id, fixture), access), operation = await finished(fixture, context.id, pending.id);
  assert.equal(operation.status, "completed");
  await fs.writeFile(fixture.sourceFile, "// source changed after completion\nexport const noLongerSame = false;\n", { mode: 0o600 });
  await assert.rejects(fixture.studio.publicationReview({ contextId: context.id, operationId: operation.id, claimId: "claim-1", expectedClaimHash: created.claimHashes["claim-1"], disclosure: "publishable",
    review: { kind: "implementation", action: "本人实现租约接纳。", role: "开发者", deployment: "未提供上线证据。" }, consent: true, idempotencyKey: "publish-1" }, access), /stale|changed|source/);
  assert.equal(fixture.studio.store.list("publication-review").length, 0);
});
