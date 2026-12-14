import type { AgentTaskSummary, TrainingSummary } from "@better-me/agent-contracts";
import { applicationFollowupQueues, opportunityDateTimeInput, type ApplicationFollowupQueues, type Opportunity } from "./opportunities";
import { deliveryAttention } from "./domestic-delivery";
import { practiceQuestions, type InterviewActionNote } from "./interview-notes";
import { nextInterviewAction } from "./interview-practice";
import { interviewRoundKey } from "./application-records";

export type OpportunityActionTarget = {
  section: "delivery" | "interview" | "review" | "followup" | "materials" | "prepare";
  itemId?: string;
};

type ActionKind = "deadline" | "followup" | "offer" | "verify" | "stale" | "interview" | "review" | "practice" | "retest";
type Timing = keyof ApplicationFollowupQueues | "pending";
export type OpportunityAction = {
  kind: "job";
  key: string;
  job: Opportunity;
  action: ActionKind;
  target: OpportunityActionTarget;
  followupState: Timing;
  at?: string;
  detail?: string;
  reviewStage?: "preparation" | "debrief";
};
type JobEntry = OpportunityAction | {
  kind: "job"; key: string; job: Opportunity; action?: undefined; followupState?: undefined; target?: undefined; at?: undefined;
};

type InboxEntry =
  | { key: string; kind: "retest"; kit: TrainingSummary }
  | { key: string; kind: "task"; task: AgentTaskSummary }
  | JobEntry;

const undatedStages = ["interview", "preparing", "evaluating", "saved"];

function applicationOpen(job: Opportunity) {
  return job.application.stage !== "withdrawn" && job.application.stage !== "rejected";
}

function scheduledTime(entry: OpportunityAction) {
  if (!entry.at) return 0;
  // An application deadline is a local calendar day, never UTC midnight.
  if (entry.action === "deadline") return new Date(entry.at + "T23:59:59.999").getTime();
  return Date.parse(entry.at.length === 10 ? entry.at + "T00:00:00" : entry.at);
}

/** Project actual actions rather than one row per job. A callback and an
 * interview on the same day are separate commitments with separate targets. */
export function opportunityActionQueues(jobs: Opportunity[], now: string, notes: InterviewActionNote[] = []) {
  const queues: Record<Timing, OpportunityAction[]> = { overdue: [], today: [], pending: [], upcoming: [] };
  const seen = new Set<string>();
  const today = opportunityDateTimeInput(now).slice(0, 10);
  const nowAt = Date.parse(now);
  const timing = (at?: string): Timing => !at ? "pending" : Date.parse(at) < nowAt ? "overdue"
    : opportunityDateTimeInput(at).slice(0, 10) === today ? "today" : "upcoming";
  const noteByRound = new Map(notes.map(note => [JSON.stringify([note.jobId, note.interviewId]), note]));
  const live = jobs.filter(applicationOpen);
  function add(job: Opportunity, action: ActionKind, target: OpportunityActionTarget, state: Timing, at?: string, detail?: string, reviewStage?: OpportunityAction["reviewStage"]) {
    const key = JSON.stringify([job.id, action, target.itemId]);
    if (seen.has(key)) return;
    seen.add(key);
    queues[state].push({ kind: "job", key, job, action, target, followupState: state, at, detail, ...(reviewStage && { reviewStage }) });
  }
  const followups = applicationFollowupQueues(live, now);
  for (const state of ["overdue", "today", "upcoming"] as const) {
    for (const job of followups[state]) {
      const { stage, nextAction, nextActionAt } = job.application;
      add(job, stage === "offer" ? "offer" : "followup", { section: "followup" }, state, nextActionAt, nextAction.trim());
    }
  }
  for (const job of live) {
    const application = job.application;
    const deadline = job.applicationDeadlineDate;
    if (deadline && job.status !== "closed" && ["saved", "evaluating", "preparing"].includes(application.stage)) {
      const state = deadline < today ? "overdue" : deadline === today ? "today" : "upcoming";
      add(job, "deadline", { section: "prepare" }, state, deadline);
    }
    if (!application.nextActionAt && (application.nextAction.trim() || application.stage === "offer")) {
      add(job, application.stage === "offer" ? "offer" : "followup", { section: "followup" }, "pending", undefined, application.nextAction.trim());
    }
    for (const pending of application.pendingSubmissions ?? []) {
      add(job, "verify", { section: "delivery", itemId: pending.id }, "pending", undefined, pending.channel);
    }
    for (const item of deliveryAttention([job])) {
      add(job, item.kind === "stale" ? "stale" : "verify", { section: "delivery", itemId: item.planId }, "pending");
    }
  }
  // An early preparation note cannot complete a future appointment. Keep practice
  // independent of whether the original invitation or application is still active.
  for (const job of jobs) {
    const invitations = job.application.interviews ?? [];
    // Older clients recorded some reschedules as new invitations. Only collapse
    // scheduling reminders for the same application and round, never the notes.
    const handled = new Set<string>();
    for (const invitation of [...invitations].reverse().sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt))) {
      const key = interviewRoundKey(invitation);
      const latest = !handled.has(key);
      handled.add(key);
      const scheduled = invitation.scheduledAt;
      const note = noteByRound.get(JSON.stringify([job.id, invitation.id]));
      const completed = invitation.state === "completed" || invitation.kind === "direct";
      const expectedAt = invitation.completedAt ?? scheduled;
      const earlyNote = note && expectedAt && (Date.parse(expectedAt) > nowAt || Date.parse(note.occurredAt) < Date.parse(expectedAt));
      if (latest && !completed && !invitation.state && applicationOpen(job) && (!note || earlyNote || !scheduled)) {
        add(job, "interview", { section: "interview", itemId: invitation.id }, timing(scheduled), scheduled, invitation.round);
      }
      if (invitation.state !== "cancelled" && (note?.status === "draft" || completed && (!note || earlyNote))) {
        const reviewStage = completed && (!note || earlyNote) ? "debrief"
          : !completed && (!scheduled || Date.parse(scheduled) > nowAt) ? "preparation" : undefined;
        add(job, "review", { section: "review", itemId: invitation.id }, "pending", undefined, invitation.round, reviewStage);
      }
      if (!note) continue;
      for (const question of practiceQuestions(note)) {
        const action = nextInterviewAction(question);
        if (!action || !question.plan) continue;
        add(job, action, { section: "review", itemId: question.id }, timing(question.plan.dueAt),
          question.plan.dueAt, [invitation.round, question.question].join(" · "));
      }
    }
  }
  for (const state of ["overdue", "today", "upcoming"] as const) {
    queues[state].sort((a, b) => scheduledTime(a) - scheduledTime(b) || a.key.localeCompare(b.key));
  }
  const order: Record<ActionKind, number> = { verify: 0, interview: 1, offer: 2, stale: 3, followup: 4, deadline: 5, review: 6, practice: 7, retest: 8 };
  queues.pending.sort((a, b) => order[a.action] - order[b.action] || Date.parse(b.job.updatedAt) - Date.parse(a.job.updatedAt) || a.key.localeCompare(b.key));
  return queues;
}

type Translate = (zh: string, en: string) => string;

export function describeOpportunityAction(entry: OpportunityAction, t: Translate) {
  const { action, at, detail, followupState } = entry;
  const overdue = followupState === "overdue";
  const time = action === "deadline" ? at : at ? opportunityDateTimeInput(at).replace("T", " ") + t(" 本地时间", " local time") : undefined;
  switch (action) {
    case "deadline":
      return { label: t("申请截止", "Application deadline"), time, button: overdue ? t("核对岗位状态", "Check job status") : t("准备简历", "Prepare resume") };
    case "review":
      if (entry.reviewStage === "preparation") return {
        label: [detail, t("会前笔记", "Preparation notes")].join(" · "), time, button: t("继续准备", "Continue preparation"),
      };
      if (entry.reviewStage === "debrief") return {
        label: [detail, t("已面试，待复盘", "Interview complete, debrief due")].join(" · "), time, button: t("记录复盘", "Record debrief"),
      };
      return { label: [detail, t("复盘草稿", "Debrief draft")].join(" · "), time, button: t("继续复盘", "Continue debrief") };
    case "practice":
      return { label: [t("练习", "Practice"), detail].join(" · "), time, button: t("去练习", "Practice") };
    case "retest":
      return { label: [t("独立换题复测", "Independent retest"), detail].join(" · "), time, button: t("去复测", "Retest") };
    case "interview":
      return { label: [detail, !at ? t("面试时间待确认", "Interview time pending") : overdue ? t("记录面试结果", "Record interview outcome") : t("面试安排", "Interview")].filter(Boolean).join(" · "),
        time, button: !at ? t("确认面试时间", "Confirm time") : overdue ? t("记录结果", "Log outcome") : t("查看面试", "View interview") };
    case "verify":
      return { label: [t("投递结果待核实", "Submission outcome unknown"), detail].filter(Boolean).join(" · "), time, button: t("核实结果", "Verify outcome") };
    case "stale":
      return { label: t("投递资料已变化", "Application materials changed"), time, button: t("重新核对", "Check materials") };
    case "offer":
      return { label: [t("Offer 回复", "Offer response"), detail].filter(Boolean).join(" · "), time, button: t("跟进 Offer", "Review offer") };
    case "followup":
      return { label: detail || t("更新投递进展", "Update application progress"), time, button: t("打开投递单", "Open") };
  }
}

/** Match the application sheet's deadline order before applying any home filter or display limit. */
export function buildContinuityInbox(
  jobs: Opportunity[],
  dueRetests: TrainingSummary[],
  attentionTasks: AgentTaskSummary[],
  now: string,
  notes: InterviewActionNote[] = [],
): InboxEntry[] {
  const queues = opportunityActionQueues(jobs, now, notes);
  const scheduledJobs = new Set(Object.values(queues).flat().map(entry => entry.job.id));
  const undated = jobs
    .filter(job => !scheduledJobs.has(job.id) && undatedStages.includes(job.application.stage)
      && !(job.application.stage === "interview" && job.application.interviews?.length)
      && !(job.application.stage === "saved" && (job.unstarredAt || job.status === "closed")))
    .sort((a, b) => undatedStages.indexOf(a.application.stage) - undatedStages.indexOf(b.application.stage)
      || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  const due = [...queues.overdue, ...queues.today, ...queues.pending];
  const entries: InboxEntry[] = [...due.filter(entry => entry.target.section !== "review"), ...due.filter(entry => entry.target.section === "review")];
  for (const kit of dueRetests) entries.push({ key: `retest-${kit.id}`, kind: "retest", kit });
  entries.push(...queues.upcoming.filter(entry => entry.action === "deadline"));
  for (const task of attentionTasks) entries.push({ key: `task-${task.id}`, kind: "task", task });
  entries.push(...queues.upcoming.filter(entry => entry.action !== "deadline"));
  for (const job of undated) entries.push({ key: `job-${job.id}`, kind: "job", job });
  return entries;
}
