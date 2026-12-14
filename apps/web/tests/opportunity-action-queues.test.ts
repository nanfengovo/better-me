import assert from "node:assert/strict";
import test from "node:test";
import {
  addOpportunity, changeInterviewSchedule, dismissPendingSubmission, emptyOpportunityLibrary, recordInterviewInvitation,
  recordSubmission, recordSubmissionPending, updateApplication,
} from "../src/lib/opportunities";
import { buildContinuityInbox, describeOpportunityAction, opportunityActionQueues } from "../src/lib/continuity-inbox";

const now = new Date(2026, 11, 11, 9);
const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
const t = (zh: string) => zh;
const role = { title: "后端工程师", company: "合成企业", description: "维护接口" };

test("a date-only application deadline lasts the entire local day and vanishes after actual submission", () => {
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), { ...role, applicationDeadlineDate: "2026-12-11" }, at(-24));
  const queues = opportunityActionQueues(library.jobs, new Date(2026, 11, 11, 23, 59, 59, 999).toISOString());
  assert.equal(queues.today[0]?.action, "deadline");
  assert.equal(describeOpportunityAction(queues.today[0]!, t).time, "2026-12-11");
  assert.deepEqual(queues.today[0]?.target, { section: "prepare" });
  assert.equal(opportunityActionQueues(library.jobs, new Date(2026, 11, 12).toISOString()).overdue.length, 1);
  const submitted = recordSubmission(library, job.id, { id: "submitted", channel: "官网", confirmed: true, occurredAt: at(-1) }, at(0));
  assert.deepEqual(buildContinuityInbox(submitted.jobs, [], [], at(0)), []);
  const open = addOpportunity(emptyOpportunityLibrary(), { ...role, applicationDeadlineText: "招满即止" }, at(-24));
  assert.equal(opportunityActionQueues(open.library.jobs, at(0)).today.length, 0);
});

test("an invitation and a retained follow-up are independent actions even at the same instant", () => {
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), role, at(-24));
  const scheduled = updateApplication(library, job.id, { stage: "applied", nextActionAt: at(1), nextAction: "确认交通补贴" }, { now: at(-18), submittedConfirmed: true });
  const invitation = { id: "round-1", round: "技术一面", occurredAt: at(-3), scheduledAt: at(1),
    timeZone: "America/New_York", channel: "视频", summary: "收到邀请", confirmed: true, closePrevious: false };
  const live = recordInterviewInvitation(scheduled, job.id, invitation, at(0));
  const jobs = [...live.jobs, ...live.jobs];
  const queues = opportunityActionQueues(jobs, at(0));
  assert.equal(queues.today.length, 2);
  assert.equal(new Set(queues.today.map(entry => entry.key)).size, 2);
  const event = queues.today.find(entry => entry.action === "interview")!;
  assert.deepEqual(event.target, { section: "interview", itemId: invitation.id });
  assert.match(describeOpportunityAction(event, t).time!, /2026-12-11 10:00 本地时间/);
  const elapsed = opportunityActionQueues(live.jobs, at(2)).overdue;
  assert.equal(elapsed.length, 2);
  assert.match(describeOpportunityAction(elapsed.find(entry => entry.action === "interview")!, t).label, /记录面试结果/);
  const replaced = recordInterviewInvitation(scheduled, job.id, { ...invitation, closePrevious: true, scheduledAt: undefined }, at(0));
  const pending = opportunityActionQueues(replaced.jobs, at(0));
  assert.equal(pending.today.length, 0);
  assert.match(describeOpportunityAction(pending.pending[0]!, t).label, /面试时间待确认/);
});

test("J09 a draft started in advance never hides the scheduled interview", () => {
  const { library, job } = addOpportunity(emptyOpportunityLibrary(), role, at(-24));
  const scheduled = recordInterviewInvitation(library, job.id, {
    id: "round", round: "技术面", occurredAt: at(-3), scheduledAt: at(1), timeZone: "Asia/Shanghai",
    channel: "视频", summary: "面试邀请", confirmed: true, closePrevious: false,
  }, at(0));
  const draft = { workspace: "workspace", jobId: job.id, interviewId: "round", revision: 1, status: "draft" as const,
    occurredAt: at(1), updatedAt: at(0), recordedAt: at(0), questions: [] };
  const queues = opportunityActionQueues(scheduled.jobs, at(0), [draft]);
  assert.deepEqual(queues.today.map(entry => entry.action), ["interview"]);
  assert.deepEqual(queues.pending.map(entry => entry.action), ["review"]);
  const prepared = { ...draft, status: "committed" as const, occurredAt: at(0) };
  const moved = changeInterviewSchedule(scheduled, job.id, "round", { action: "schedule", scheduledAt: at(2), timeZone: "UTC" }, at(0));
  const live = opportunityActionQueues(moved.jobs, at(0), [prepared]);
  assert.deepEqual(live.today.map(entry => [entry.action, entry.at]), [["interview", at(2)]]);
  assert.deepEqual(live.pending, []);
  const cancelled = changeInterviewSchedule(moved, job.id, "round", { action: "cancel" }, at(1));
  assert.deepEqual(buildContinuityInbox(cancelled.jobs, [], [], at(2), [prepared]), []);
  const done = changeInterviewSchedule(moved, job.id, "round", { action: "complete", completedAt: at(2) }, at(3));
  assert.deepEqual(opportunityActionQueues(done.jobs, at(4), [prepared]).pending.map(row => row.action), ["review"]);
  assert.deepEqual(buildContinuityInbox(done.jobs, [], [], at(4), [{ ...prepared, occurredAt: at(2) }]), []);
});

test("the two queues keep outcome verification and Offer actions distinct and retire resolved entries", () => {
  const one = addOpportunity(emptyOpportunityLibrary(), role, at(-24));
  const two = addOpportunity(one.library, { ...role, title: "平台工程师" }, at(-23));
  const offer = updateApplication(two.library, two.job.id, { stage: "offer", nextAction: "确认合同", nextActionAt: at(-1) }, { now: at(-3) });
  const live = recordSubmissionPending(offer, one.job.id, { id: "pending-1", channel: "原站" }, at(0));
  const queues = opportunityActionQueues(live.jobs, at(0));
  assert.equal(queues.overdue[0]!.action, "offer");
  assert.equal(queues.pending[0]!.action, "verify");
  assert.deepEqual(queues.pending[0]!.target, { section: "delivery", itemId: "pending-1" });
  assert.deepEqual(buildContinuityInbox(live.jobs, [], [], at(0)).map(entry => entry.key),
    [queues.overdue[0]!.key, queues.pending[0]!.key]);
  const closed = dismissPendingSubmission(live, one.job.id, "pending-1", at(0));
  assert.equal(opportunityActionQueues(closed.jobs, at(0)).pending.length, 0);
});
