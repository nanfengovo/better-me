import assert from "node:assert/strict";
import test from "node:test";
import {
  addOpportunity, applicationFollowupQueues, changeInterviewSchedule, commandOpportunityDelivery, deleteApplicationCommunication, deleteOpportunityMaterial,
  dismissPendingSubmission, emptyOpportunityLibrary, exportOpportunityJson, importOpportunityJson, parseZonedInterviewTime,
  prepareOpportunityDelivery, recordInterviewInvitation, recordOpportunityMaterial, recordSubmission, recordSubmissionPending,
  updateApplication, updateOpportunity, type InterviewInvitationInput, type OpportunityLibrary,
} from "../src/lib/opportunities";
import type { DeliveryAction, DeliveryCommand } from "../src/lib/domestic-delivery";

const at = (hours: number) => new Date(Date.UTC(2026, 11, 10, hours)).toISOString();
function fixture() {
  const saved = addOpportunity(emptyOpportunityLibrary(), { company: "合成企业", title: "Engineer", description: "Original JD",
    sourceUrl: "https://www.zhipin.com/job_detail/example.html" }, at(0));
  const library = recordOpportunityMaterial(saved.library, saved.job.id, {
    resumeViewId: "view-a", resumeName: "A", resumeUpdatedAt: at(1), locale: "en", markdown: "# A-APPROVED",
    officialVersion: { documentId: "doc", versionId: "approved", contentHash: "a".repeat(64) },
  }, at(1));
  return { library, id: saved.job.id, materialId: library.jobs[0]!.materials[0]!.id };
}

function submitPlan(action: DeliveryAction) {
  const { library, id, materialId } = fixture();
  let next = prepareOpportunityDelivery(library, id, {
    action, materialId, platform: "boss", account: "account", recipient: "recipient",
    onlineResume: "version A", attachments: "A.docx", message: "",
  }, at(2));
  const planId = next.jobs[0]!.deliveryPlans![0]!.id;
  next = commandOpportunityDelivery(next, id, planId, { kind: "review", confirmed: true }, at(2));
  next = commandOpportunityDelivery(next, id, planId, { kind: "handoff" }, at(3));
  return { next, id, planId, materialId };
}
function receipt(outcome: "confirmed" | "not_sent" | "outcome_unknown"): DeliveryCommand {
  return { kind: "receipt", confirmed: true, receipt: { outcome, occurredAt: at(4), basis: "platform_record", note: "人工核对" } };
}
const roundTrip = (library: OpportunityLibrary) => importOpportunityJson(exportOpportunityJson(library));

test("J07: only a confirmed application advances the stage and binds the exact prepared JD and material, once", () => {
  for (const action of ["greeting", "share_resume", "application"] as const) {
    const { next, id, planId, materialId } = submitPlan(action);
    assert.equal(next.jobs[0]!.application.stage, "saved");
    const unknown = commandOpportunityDelivery(next, id, planId, receipt("outcome_unknown"), at(5));
    assert.equal(unknown.jobs[0]!.application.applications, undefined);
    assert.equal(commandOpportunityDelivery(unknown, id, planId, receipt("outcome_unknown"), at(6)), unknown);
    const notSent = commandOpportunityDelivery(unknown, id, planId, receipt("not_sent"), at(6));
    assert.equal(notSent.jobs[0]!.application.stage, "saved");
    const edited = updateOpportunity(unknown, id, { description: "New JD" }, at(7));
    const done = commandOpportunityDelivery(edited, id, planId, receipt("confirmed"), at(27));
    assert.equal(commandOpportunityDelivery(done, id, planId, receipt("confirmed"), at(28)), done);
    assert.deepEqual(roundTrip(done), done);
    const job = done.jobs[0]!;
    if (action !== "application") {
      assert.equal(job.application.stage, "saved");
      assert.equal(job.application.submittedAt, undefined);
      continue;
    }
    assert.equal(job.application.stage, "applied");
    assert.equal(job.application.submittedAt, at(4));
    assert.equal(job.application.applications?.length, 1);
    const event = job.application.applications![0]!;
    assert.equal(event.recordedAt, at(27));
    assert.equal(event.materialId, materialId);
    assert.equal(event.deliveryPlanId, planId);
    assert.equal(job.jdSnapshots!.find(row => row.id === event.jdSnapshotId)?.description, "Original JD");
    assert.equal(job.application.history.at(-1)?.jdSnapshotId, event.jdSnapshotId);
    assert.throws(() => deleteOpportunityMaterial(done, id, materialId), /实际申请/);
    const altered = structuredClone(done);
    altered.jobs[0]!.materials[0]!.markdown = "unexpected replacement";
    assert.throws(() => importOpportunityJson(JSON.stringify(altered)), /材料快照已变化/);
  }
});

test("unknown manual submissions resolve by their stable ID, with a separate dismissal and no duplicate on retry", () => {
  const { library, id, materialId } = fixture();
  const input = { id: "attempt", channel: "官网", materialId };
  const pending = recordSubmissionPending(library, id, input, at(3));
  assert.equal(recordSubmissionPending(pending, id, input, at(4)), pending);
  assert.equal(pending.jobs[0]!.application.submittedAt, undefined);
  const dismissed = dismissPendingSubmission(pending, id, input.id, at(4));
  assert.equal(dismissPendingSubmission(dismissed, id, input.id, at(5)), dismissed);
  assert.equal(dismissed.jobs[0]!.application.stage, "saved");
  const edited = updateOpportunity(roundTrip(pending), id, { description: "Updated" }, at(6));
  const actual = { ...input, occurredAt: at(2), confirmed: true };
  const done = recordSubmission(edited, id, actual, at(28));
  assert.equal(done.jobs[0]!.application.pendingSubmissions!.length, 0);
  assert.equal(done.jobs[0]!.application.applications![0]!.jdSnapshotId, pending.jobs[0]!.application.pendingSubmissions![0]!.jdSnapshotId);
  assert.equal(recordSubmission(done, id, actual, at(29)), done);
  assert.equal(recordSubmission(done, id, { ...actual, id: "reopened" }, at(29)), done);
  assert.throws(() => recordSubmission(done, id, { ...actual, occurredAt: at(3) }, at(29)), /不一致/);
  assert.throws(() => recordSubmission(library, id, { ...actual, confirmed: false }, at(29)), /确认/);
  assert.throws(() => recordSubmission(library, id, { ...actual, materialId: "unknown-id" }, at(29)), /本岗位/);
  assert.throws(() => recordSubmission(library, id, { ...actual, occurredAt: at(30) }, at(29)), /晚于/);
});

test("legacy platform handoffs retain their actual JD after a later edit", () => {
  const { next, id, planId } = submitPlan("application");
  delete next.jobs[0]!.deliveryPlans![0]!.jdSnapshotId;
  delete next.jobs[0]!.materials[0]!.preparedJdSnapshotId;
  delete next.jobs[0]!.jdSnapshots;
  next.schemaVersion = 2;
  const edited = updateOpportunity(roundTrip(next), id, { description: "Newer JD" }, at(5));
  const done = commandOpportunityDelivery(edited, id, planId, receipt("confirmed"), at(6));
  const job = roundTrip(done).jobs[0]!;
  assert.equal(job.description, "Newer JD");
  assert.equal(job.jdSnapshots![0]!.description, "Original JD");
  assert.equal(job.application.applications![0]!.jdSnapshotId, job.jdSnapshots![0]!.id);
  const corrupted = structuredClone(done);
  corrupted.jobs[0]!.jdSnapshots![0]!.description = "Wrong JD";
  assert.throws(() => roundTrip(corrupted), /快照不存在或不一致/);
});

test("J08: a late second application does not demote an interview or Offer, and the invitation links the right attempt", () => {
  const { library, id, materialId } = fixture();
  const sent = recordSubmission(library, id, { id: "direct", channel: "官网", materialId, occurredAt: at(3), confirmed: true }, at(27));
  const due = updateApplication(sent, id, { stage: "applied", nextAction: "询问进度", nextActionAt: at(28) }, { now: at(27) });
  const input: InterviewInvitationInput = { id: "screen", applicationId: "direct", round: "电话初面", occurredAt: at(29),
    scheduledAt: at(51), timeZone: "Asia/Shanghai", channel: "邮件", summary: "收到邀请", closePrevious: true, confirmed: true };
  const linked = recordInterviewInvitation(due, id, input, at(30));
  const result = linked.jobs[0]!.application;
  assert.equal(result.stage, "interview");
  assert.equal(result.communications.length, 1);
  assert.equal(result.communications[0]!.method, "email");
  assert.equal(result.interviews![0]!.communicationId, result.communications[0]!.id);
  assert.equal(result.interviews![0]!.closedFollowup?.text, "询问进度");
  assert.equal(applicationFollowupQueues(linked.jobs, at(31)).overdue.length, 0);
  assert.equal(recordInterviewInvitation(linked, id, input, at(31)), linked);
  assert.throws(() => deleteApplicationCommunication(linked, id, result.communications[0]!.id), /邀约/);
  const kept = recordInterviewInvitation(due, id, { ...input, closePrevious: false, scheduledAt: undefined, summary: "" }, at(30));
  assert.equal(applicationFollowupQueues(kept.jobs, at(31)).overdue.length, 1);
  assert.deepEqual(roundTrip(kept), kept);
  for (const stage of ["interview", "offer", "withdrawn", "rejected"] as const) {
    const existing = updateApplication(linked, id, { stage }, { now: at(32) });
    const backfilled = recordSubmission(existing, id, { id: "referral", channel: "内推", occurredAt: at(2), confirmed: true }, at(33));
    const app = roundTrip(backfilled).jobs[0]!.application;
    assert.equal(app.stage, stage);
    assert.equal(app.submittedAt, at(3));
    assert.equal(app.applications!.length, 2);
    assert.equal(app.applications![1]!.materialId, undefined);
    assert.equal(app.interviews![0]!.applicationId, "direct");
  }
  assert.throws(() => recordInterviewInvitation(due, id, { ...input, applicationId: "foreign" }, at(30)), /不属于/);
  assert.throws(() => recordInterviewInvitation(due, id, { ...input, occurredAt: at(1) }, at(30)), /实际投递时间/);
  assert.throws(() => recordInterviewInvitation(due, id, { ...input, scheduledAt: at(24) }, at(30)), /早于/);
});

test("the legacy confirmation path creates one submission and stage changes do not fabricate another", () => {
  const { library, id } = fixture();
  const saved = updateApplication(library, id, { stage: "applied", notes: "已投" }, { submittedConfirmed: true, now: at(3) });
  const advanced = updateApplication(saved, id, { stage: "interview" }, { now: at(4) });
  const again = updateApplication(advanced, id, { stage: "applied" }, { submittedConfirmed: true, now: at(5) });
  assert.equal(again.jobs[0]!.application.applications?.length, 1);
  assert.equal(again.jobs[0]!.application.submittedAt, at(3));
  assert.equal(again.schemaVersion, 7);
});

test("backfilling pins the preparation snapshot and requires verification when the material is newer", () => {
  const { library, id, materialId } = fixture();
  const version = library.jobs[0]!.materials[0]!.preparedJdSnapshotId!;
  const changed = updateOpportunity(library, id, { description: "Newer" }, at(4));
  const request = { id: "submitted", materialId, occurredAt: at(3), channel: "内推", confirmed: true };
  const done = roundTrip(recordSubmission(changed, id, request, at(7)));
  const row = done.jobs[0]!.application.applications![0]!;
  assert.equal(row.jdSnapshotId, version);
  assert.equal(row.jdBasis, "material");
  assert.equal(done.jobs[0]!.jdSnapshots!.find(item => item.id === version)!.description, "Original JD");
  assert.equal(row.occurredAt, at(3));
  assert.equal(row.recordedAt, at(7));
  assert.equal(recordSubmission(done, id, request, at(8)), done);
  assert.throws(() => recordSubmission(changed, id, { ...request, jdChoice: { snapshotId: "foreign" } }, at(7)), /不属于/);
  const earlier = { ...request, occurredAt: at(0) };
  const draft = roundTrip(recordSubmissionPending(changed, id, { ...earlier, estimatedAt: at(0) }, at(6)));
  assert.equal(draft.jobs[0]!.application.pendingSubmissions![0]!.estimatedAt, at(0));
  assert.equal(draft.jobs[0]!.application.applications, undefined);
  assert.throws(() => recordSubmission(draft, id, earlier, at(7)), /同一文件/);
  const historical = roundTrip(recordSubmission(draft, id, { ...earlier, sameFileConfirmed: true }, at(7)));
  assert.equal(historical.jobs[0]!.application.applications![0]!.jdBasis, "unknown");
  assert.equal(historical.jobs[0]!.application.applications![0]!.sameFileConfirmed, true);
  const exact = recordSubmission(changed, id, { ...request, jdChoice: "current" }, at(7)).jobs[0]!;
  assert.equal(exact.jdSnapshots!.find(item => item.id === exact.application.applications![0]!.jdSnapshotId)!.description, "Newer");
  const different = recordSubmission(changed, id, { ...request, jdChoice: "unknown", materialId: undefined }, at(7)).jobs[0]!;
  assert.equal(different.application.applications![0]!.materialId, undefined);
  assert.equal(different.application.applications![0]!.jdBasis, "unknown");
});

test("schedule changes retain the original round, invitation, zone, event order and closed state", () => {
  const { library, id } = fixture();
  const invite = { id: "round", occurredAt: at(2), timeZone: "UTC", channel: "邮件", round: "A", summary: "约面",
    closePrevious: false, confirmed: true };
  const pending = recordInterviewInvitation(library, id, invite, at(3));
  const first = { action: "schedule" as const, scheduledAt: at(14), timeZone: "Asia/Shanghai" };
  const booked = changeInterviewSchedule(pending, id, invite.id, first, at(4));
  assert.equal(changeInterviewSchedule(booked, id, invite.id, first, at(5)), booked);
  assert.throws(() => recordInterviewInvitation(booked, id, { ...invite, id: "duplicate", occurredAt: at(5) }, at(5)), /原轮次/);
  const moved = roundTrip(changeInterviewSchedule(booked, id, invite.id, { ...first, scheduledAt: at(16) }, at(6)));
  assert.equal(moved.jobs[0]!.application.interviews!.length, 1);
  const current = moved.jobs[0]!.application.interviews![0]!;
  assert.equal(current.scheduledAt, at(16));
  assert.equal(current.changes![1]!.previousScheduledAt, at(14));
  assert.equal(current.changes![0]!.previousTimeZone, "UTC");
  assert.deepEqual(moved.jobs[0]!.application.communications, pending.jobs[0]!.application.communications);
  assert.throws(() => changeInterviewSchedule(moved, id, invite.id, { action: "complete", completedAt: at(16) }, at(7)), /晚于/);
  const done = roundTrip(changeInterviewSchedule(moved, id, invite.id, { action: "complete", completedAt: at(16) }, at(17)));
  assert.equal(done.jobs[0]!.application.interviews![0]!.completedAt, at(16));
  assert.throws(() => changeInterviewSchedule(done, id, invite.id, first, at(19)), /已完成/);
  const cancelled = roundTrip(changeInterviewSchedule(moved, id, invite.id, { action: "cancel" }, at(7)));
  assert.equal(cancelled.jobs[0]!.application.interviews![0]!.state, "cancelled");
  assert.equal(changeInterviewSchedule(cancelled, id, invite.id, { action: "cancel" }, at(8)), cancelled);
  const corrupt = structuredClone(cancelled);
  delete corrupt.jobs[0]!.application.interviews![0]!.state;
  assert.throws(() => roundTrip(corrupt), /变更记录/);
});

test("explicit interview zones work across date boundaries and reject ambiguous or missing DST times", () => {
  assert.equal(parseZonedInterviewTime("2026-12-11T00:15", "Asia/Shanghai"), "2026-12-10T16:15:00.000Z");
  assert.equal(parseZonedInterviewTime("2026-12-11T08:30", "Asia/Kathmandu"), "2026-12-11T02:45:00.000Z");
  assert.equal(parseZonedInterviewTime("2026-07-01T10:00", "America/New_York"), "2026-07-01T14:00:00.000Z");
  assert.throws(() => parseZonedInterviewTime("2026-03-08T02:30", "America/New_York"), /没有这个时间/);
  assert.throws(() => parseZonedInterviewTime("2026-11-01T01:30", "America/New_York"), /重复出现/);
  assert.throws(() => parseZonedInterviewTime("2026-12-11T15:00", "Not/AZone"), /有效的面试时区/);
});

test("verification can explicitly switch from the current posting to the JD used for preparation", () => {
  const { library, id, materialId } = fixture();
  const edited = updateOpportunity(library, id, { description: "Newer JD" }, at(2));
  const attempt = { id: "pending-1", channel: "test", materialId };
  const pending = recordSubmissionPending(edited, id, { ...attempt, estimatedAt: at(4), jdChoice: "current" }, at(5));
  const prepared = pending.jobs[0]!.materials[0]!.preparedJdSnapshotId!;
  const newer = pending.jobs[0]!.application.pendingSubmissions![0]!.jdSnapshotId;
  assert.notEqual(prepared, newer);
  const confirm = { ...attempt, occurredAt: at(4), confirmed: true };
  const verified = recordSubmission(pending, id, { ...confirm, jdChoice: "material" }, at(6));
  const row = verified.jobs[0]!.application.applications![0]!;
  assert.equal(row.jdSnapshotId, prepared);
  assert.equal(row.jdBasis, "material");
  assert.equal(recordSubmission(verified, id, { ...confirm, jdChoice: "material" }, at(7)), verified);
  assert.throws(() => recordSubmission(verified, id, { ...confirm, jdChoice: { snapshotId: newer } }, at(7)), /岗位版本/);
  assert.throws(() => recordSubmissionPending(pending, id, { ...attempt, estimatedAt: at(4), jdChoice: "material" }, at(6)), /岗位版本/);
  // Legacy commands omitting the choice still keep the recorded evidence.
  const prior = recordSubmission(pending, id, confirm, at(6));
  assert.equal(prior.jobs[0]!.application.applications![0]!.jdSnapshotId, newer);
});

test("unknown posting retries keep their reference after edits and reject a conflicting pending identity", () => {
  const { library, id, materialId } = fixture();
  const attempt = { id: "unknown-1", channel: "官网", jdChoice: "unknown" as const };
  const confirmed = { ...attempt, occurredAt: at(3), confirmed: true };
  const done = recordSubmission(library, id, confirmed, at(4));
  const changed = updateOpportunity(done, id, { description: "Revised after submission" }, at(5));
  assert.equal(recordSubmission(changed, id, confirmed, at(6)), changed);
  assert.equal(recordSubmissionPending(changed, id, attempt, at(7)), changed);
  assert.throws(() => recordSubmissionPending(done, id, { ...attempt, channel: "内推" }, at(7)), /不一致/);
  assert.throws(() => recordSubmissionPending(done, id, { ...attempt, materialId }, at(7)), /不一致/);
});
