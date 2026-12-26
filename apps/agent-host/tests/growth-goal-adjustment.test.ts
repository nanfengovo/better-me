import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentPlansService } from "../src/plans/service.js";
import { addUtcDays, isoDay } from "../src/plans/compiler.js";

test("confirmed goal adjustments preserve self-reports and history, replace one review and never fork the plan", async t => {
  const directory = await mkdtemp(join(tmpdir(), "bm-adjust-goal-"));
  const service = new AgentPlansService({ ownerId: "fixture", directory });
  const access = { session: "synthetic", valid: async () => true };
  t.after(async () => {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });
  const input = {
    requestId: "first", domain: "growth-goal-v1", title: "陶艺", northStar: "改善手工成型",
    milestones: [{
      title: "陶艺", description: "完成一只小碗", horizonWindow: "按进度",
      exitGates: [{ metricKind: "count", metricKey: "self_reported_completions", label: "完成一只小碗", targetValue: 1 }],
    }],
  };
  const initial = await service.create(input, access);
  const { id } = initial.plan, milestone = initial.plan.milestones[0]!, gate = milestone.exitGates[0]!;
  const ids = { milestoneId: milestone.id, exitGateId: gate.id };
  const completed = await service.command(id, {
    ...ids, kind: "record_evidence", requestId: "done", expectedRevision: 1,
    sourceKind: gate.metricKey, label: "本人确认完成一次", hash: "c".repeat(64), valueDelta: 1,
    completeActionId: initial.sprint.actions[0]!.id,
  }, access);
  const adjustment = {
    ...ids, kind: "adjust_growth", requestId: "agent", expectedRevision: 2,
    feedback: "hard", preferredMinutes: 15, reviewMinutes: 10, reviewDate: isoDay(),
    source: "agent", proposalHash: "a".repeat(64), next: "只练碗底收边", target: 3,
  };
  for (const invalid of [
    { target: 0 }, { preferredMinutes: -1 }, { reviewDate: "2099-02-31" }, { reviewDate: addUtcDays(isoDay(), -1) },
    { reviewMinutes: 400 }, { feedback: "invented" }, { next: "   " }, { note: "private" },
  ]) await assert.rejects(service.command(id, { ...adjustment, ...invalid }, access), /plan_invalid/);
  await assert.rejects(service.command(id, { ...adjustment, milestoneId: "foreign" }, access), /plan_growth/);
  assert.equal((await service.get(id, access)).plan.revision, 2);
  const updated = await service.command(id, adjustment, access);
  assert.deepEqual(await service.command(id, adjustment, access), updated);
  assert.equal(updated.plan.revision, 3);
  assert.equal(updated.plan.milestones[0]!.status, "active");
  assert.equal(updated.plan.milestones[0]!.description, adjustment.next);
  const nextGate = updated.plan.milestones[0]!.exitGates[0]!;
  assert.equal(nextGate.id, gate.id);
  assert.equal(nextGate.label, adjustment.next);
  assert.equal(nextGate.targetValue, 3);
  assert.equal(nextGate.currentValue, 1);
  assert.deepEqual(nextGate.evidenceRefs, completed.plan.milestones[0]!.exitGates[0]!.evidenceRefs);
  assert.deepEqual(updated.sprint.actions.find(a => a.status === "done"), completed.sprint.actions[0]);
  assert.ok(updated.sprint.actions.some(a => a.exitGateId === gate.id && a.status !== "done" && a.doneCriteria === adjustment.next));
  const review = updated.sprint.actions.find(a => a.target?.params?.goal === id);
  assert.equal(review?.dueDate, adjustment.reviewDate);
  assert.equal((await service.list(access))[0]?.reviewDate, adjustment.reviewDate);
  assert.match(updated.plan.replanLog.at(-1)!.changes.join(" "), /完成一只小碗.*只练碗底收边/);
  await assert.rejects(service.command(id, { ...adjustment, requestId: "stale" }, access), /plan_revision_conflict/);
  await assert.rejects(service.command(id, { ...adjustment, requestId: "again", expectedRevision: 3 }, access), /plan_growth/);
  const revised = await service.command(id, {
    ...adjustment, requestId: "manual", source: "custom", proposalHash: undefined, expectedRevision: 3,
    feedback: "easy", next: "不看范例独立完成", reviewDate: addUtcDays(isoDay(), 5),
  }, access);
  assert.equal(revised.plan.replanLog.length, 3);
  assert.equal(revised.plan.replanLog.at(-1)?.growth?.feedback, "easy");
  assert.equal(revised.sprint.actions.filter(a => a.target?.params?.goal === id).length, 1);
  assert.equal(revised.sprint.actions.find(a => a.id === review?.id)?.doneCriteria, "不看范例独立完成");
  assert.equal(revised.sprint.planRevision, 4);
  assert.equal((await service.list(access)).length, 1);
  const other = await service.create({ ...input, domain: "general", requestId: "other" }, access);
  await assert.rejects(service.command(other.plan.id, { ...adjustment, expectedRevision: 1 }, access), /plan_growth/);
});
