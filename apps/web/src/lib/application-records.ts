import { inventoryDigest } from "@better-me/agent-contracts";
import { z } from "zod";
import type { ApplicationCommunication, Opportunity, OpportunityMaterial } from "./opportunities";

const id = z.string().trim().min(1).max(180);
const instant = z.iso.datetime({ offset: true });
const zone = z.string().trim().min(1).max(100);
const attempt = z.object({
  id, jobId: id, channel: z.string().trim().max(500), recordedAt: instant, jdSnapshotId: id,
  jdBasis: z.enum(["material", "selected", "receipt", "unknown"]).optional(),
  materialId: id.optional(), materialHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
const pending = attempt.extend({ estimatedAt: instant.optional() });
const submission = attempt.extend({ occurredAt: instant, deliveryPlanId: id.optional(), sameFileConfirmed: z.literal(true).optional() });
const invitation = z.object({
  id, jobId: id, applicationId: id.optional(), jdSnapshotId: id, communicationId: id.optional(), kind: z.literal("direct").optional(),
  occurredAt: instant, recordedAt: instant, round: z.string().trim().min(1).max(200),
  timeZone: zone, scheduledAt: instant.optional(),
  state: z.enum(["cancelled", "completed"]).optional(), completedAt: instant.optional(),
  changes: z.array(z.object({
    action: z.enum(["schedule", "cancel", "complete"]), recordedAt: instant,
    previousTimeZone: zone, previousScheduledAt: instant.optional(),
  })).min(1).max(200).optional(),
  channel: z.string().trim().max(500), summary: z.string().trim().max(10_000),
  closedFollowup: z.object({ text: z.string().max(2_000), at: z.string().max(40).optional() }).optional(),
});
const applicationRecords = z.object({
  applications: z.array(submission).max(1000).optional(),
  pendingSubmissions: z.array(pending).max(1000).optional(),
  interviews: z.array(invitation).max(200).optional(),
});

export type Submission = z.infer<typeof submission>;
export type PendingSubmission = z.infer<typeof pending>;
export type InterviewInvitation = z.infer<typeof invitation>;
type AttemptInput = Pick<PendingSubmission, "id" | "channel" | "materialId"> & {
  jdChoice?: "material" | "unknown" | "current" | { snapshotId: string };
};
export type PendingSubmissionInput = AttemptInput & { estimatedAt?: string };
export type SubmissionInput = AttemptInput & { occurredAt: string; confirmed: boolean; sameFileConfirmed?: boolean };
export type ScheduleChange = { action: "schedule"; scheduledAt: string; timeZone: string }
  | { action: "cancel" } | { action: "complete"; completedAt: string };
export type InterviewInvitationInput = Pick<InterviewInvitation,
  "id" | "applicationId" | "round" | "occurredAt" | "scheduledAt" | "timeZone" | "channel" | "summary"
> & { closePrevious: boolean; confirmed: boolean };
export type DirectInterviewInput = Pick<InterviewInvitationInput, "id" | "applicationId" | "round" | "occurredAt" | "timeZone" | "confirmed">;

export function parseApplicationRecords(input: Record<string, unknown>) {
  if (input.applications === undefined && input.pendingSubmissions === undefined && input.interviews === undefined) return {};
  const result = applicationRecords.safeParse(input);
  if (!result.success) throw Error("申请或面试记录格式有误，请核对编号、轮次和含时区的时间。");
  return result.data;
}

function zonedFormatter(timeZone: string) {
  try {
    if (!timeZone.trim() || /^[+-]/.test(timeZone)) throw RangeError();
    return new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  } catch (cause) {
    throw Error("请填写有效的面试时区，例如 Asia/Shanghai 或 America/New_York。", { cause });
  }
}

export function interviewTimeInput(value: string, timeZone: string) {
  const parts = Object.fromEntries(zonedFormatter(timeZone).formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Resolve a wall clock against both sides of a daylight-saving transition. Never guess a repeated hour. */
export function parseZonedInterviewTime(value: string, timeZone: string): string {
  const wall = Date.parse(value + ":00Z");
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== value) throw Error("请填写有效的面试日期和时间。");
  const formatter = zonedFormatter(timeZone);
  function wallAt(epoch: number) {
    const parts = Object.fromEntries(formatter.formatToParts(epoch).map(part => [part.type, Number(part.value)]));
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!);
  }
  const matches = new Set<number>();
  for (const probe of [wall - 86_400_000, wall, wall + 86_400_000]) {
    const candidate = wall - (wallAt(probe) - probe);
    if (wallAt(candidate) === wall) matches.add(candidate);
  }
  if (!matches.size) throw Error("当地时区没有这个时间，请核对夏令时或改用 UTC 时间。");
  if (matches.size > 1) throw Error("这个时间在当地重复出现，请核对后改用 UTC 时间。");
  return new Date([...matches][0]!).toISOString();
}

export function checkOccurredAt(value: string, recordedAt: string) {
  if (!instant.safeParse(value).success || !instant.safeParse(recordedAt).success || Date.parse(value) > Date.parse(recordedAt)) {
    throw Error("实际发生时间须包含时区，且不能晚于记录时间。");
  }
}

export function materialReference(job: Opportunity, materialId?: string) {
  if (!materialId) return {};
  const material = job.materials.find(row => row.id === materialId);
  if (!material) throw Error("请选择本岗位的简历快照，或明确标为未知材料。");
  return { materialId, materialHash: materialDigest(material) };
}

function materialDigest(material: OpportunityMaterial) {
  const entries = [material.id, material.resumeViewId, material.resumeName, material.resumeUpdatedAt, material.locale,
    material.markdown, material.officialVersion?.documentId, material.officialVersion?.versionId, material.officialVersion?.contentHash];
  if (material.preparedJdSnapshotId) entries.push(material.preparedJdSnapshotId);
  return inventoryDigest(entries);
}

/** The submission form records local wall time to the minute. */
export function laterThanSubmission(value: string, submittedAt: string) {
  return Math.floor(Date.parse(value) / 60_000) > Math.floor(Date.parse(submittedAt) / 60_000);
}

export function needsMaterialConfirmation(material: OpportunityMaterial | undefined, submittedAt: string) {
  return !!material && (laterThanSubmission(material.createdAt, submittedAt) || laterThanSubmission(material.resumeUpdatedAt, submittedAt));
}

export function interviewRoundKey(item: Pick<InterviewInvitation, "applicationId" | "round">) {
  return JSON.stringify([item.applicationId, item.round.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase()]);
}

function validateSchedule(interview: InterviewInvitation) {
  const changes = interview.changes ?? [];
  const last = changes.at(-1);
  const state = last?.action === "cancel" ? "cancelled" : last?.action === "complete" ? "completed" : undefined;
  if (interview.state !== state || !!interview.completedAt !== (state === "completed")
    || (interview.kind === "direct" && changes.length)) throw Error("面试状态和变更记录不一致。");
  if (interview.completedAt && last) {
    checkOccurredAt(interview.completedAt, last.recordedAt);
    if (Date.parse(interview.completedAt) < Date.parse(interview.occurredAt)) throw Error("实际面试时间不能早于收到邀请的时间。");
  }
  let recordedAt = interview.recordedAt;
  for (const change of changes) {
    checkOccurredAt(recordedAt, change.recordedAt);
    zonedFormatter(change.previousTimeZone);
    if (change.previousScheduledAt && Date.parse(change.previousScheduledAt) < Date.parse(interview.occurredAt)) {
      throw Error("原面试时间不能早于收到邀请的时间。");
    }
    if (change !== last && change.action !== "schedule") throw Error("已结束的面试无法再次改期。");
    recordedAt = change.recordedAt;
  }
  if (last && (last.action === "schedule" ? !interview.scheduledAt
    : last.previousScheduledAt !== interview.scheduledAt || last.previousTimeZone !== interview.timeZone)) {
    throw Error("当前面试时间与变更记录不一致。");
  }
}

export function invitationCommunication(event: InterviewInvitation, contact: string): ApplicationCommunication {
  if (!event.communicationId || event.kind === "direct") throw Error("记录已完成的面试无需补造邀约。");
  const channel = event.channel.toLowerCase();
  const method = /邮件|邮箱|e-?mail/.test(channel) ? "email" : /电话|phone/.test(channel) ? "phone"
    : /视频|video/.test(channel) ? "video" : /平台|boss|51job|猎聘|platform/.test(channel) ? "platform" : "other";
  return {
    id: event.communicationId, jdSnapshotId: event.jdSnapshotId, direction: "inbound", method,
    contact, summary: event.summary || event.round + " · 收到面试邀请", occurredAt: event.occurredAt, recordedAt: event.recordedAt,
  };
}

export function validateApplicationRecords(job: Opportunity) {
  const { applications = [], pendingSubmissions = [], interviews = [], communications } = job.application;
  if (!applications.length && !pendingSubmissions.length && !interviews.length) return;
  const ids = new Set<string>();
  const snapshots = new Set(job.jdSnapshots?.map(row => row.id));
  const materials = new Map<string, string>();
  for (const record of [...applications, ...pendingSubmissions, ...interviews]) {
    if (ids.has(record.id)) throw Error("申请或面试记录编号重复。");
    ids.add(record.id);
    if (record.jobId !== job.id || !snapshots.has(record.jdSnapshotId)) throw Error("申请或面试关联的岗位版本不属于当前岗位。");
    if ("materialId" in record && record.materialId) {
      const row = job.materials.find(item => item.id === record.materialId);
      if (!row) throw Error("投递材料不属于本岗位。");
      if (!materials.has(row.id)) materials.set(row.id, materialDigest(row));
      if (record.materialHash !== materials.get(row.id)) throw Error("投递时的材料快照已变化，请核对原件。");
    } else if ("materialHash" in record && record.materialHash) throw Error("投递材料引用缺少编号。");
  }
  const plans = new Set<string>();
  for (const record of pendingSubmissions) {
    if (record.estimatedAt) checkOccurredAt(record.estimatedAt, record.recordedAt);
  }
  for (const record of [...pendingSubmissions, ...applications]) {
    const material = job.materials.find(row => row.id === record.materialId);
    if (record.jdBasis === "material" && material?.preparedJdSnapshotId !== record.jdSnapshotId) {
      throw Error("投递材料与准备时的岗位版本不一致。");
    }
    if (record.jdBasis === "receipt" && !("deliveryPlanId" in record && record.deliveryPlanId)) throw Error("缺少投递回执。");
  }
  for (const record of applications) {
    checkOccurredAt(record.occurredAt, record.recordedAt);
    if (record.jdBasis && !record.deliveryPlanId && needsMaterialConfirmation(job.materials.find(row => row.id === record.materialId), record.occurredAt)
      && !record.sameFileConfirmed) throw Error("此材料晚于投递时间，请先确认是当时使用的同一份文件。");
    if (!record.deliveryPlanId) continue;
    const plan = job.deliveryPlans?.find(row => row.id === record.deliveryPlanId);
    const supplied = job.materials.find(row => row.id === record.materialId);
    if (!plan || plan.action !== "application" || plan.status !== "confirmed" || plans.has(plan.id)
      || (record.materialId && plan.materialId !== record.materialId)
      || (supplied && (plan.materialSnapshot?.markdown !== supplied.markdown
        || plan.materialSnapshot.resumeName !== supplied.resumeName.trim()
        || Date.parse(plan.materialSnapshot.resumeUpdatedAt) !== Date.parse(supplied.resumeUpdatedAt)))
      || (plan.jdSnapshotId && record.jdSnapshotId !== plan.jdSnapshotId)
      || Date.parse(plan.receipts.at(-1)!.occurredAt) !== Date.parse(record.occurredAt)) {
      throw Error("正式申请与原投递回执不一致。");
    }
    plans.add(plan.id);
  }
  const linked = new Set<string>();
  for (const interview of interviews) {
    checkOccurredAt(interview.occurredAt, interview.recordedAt);
    zonedFormatter(interview.timeZone);
    validateSchedule(interview);
    if (interview.scheduledAt && Date.parse(interview.scheduledAt) < Date.parse(interview.occurredAt)) {
      throw Error("约定的面试时间不能早于收到邀请的时间。");
    }
    if (interview.applicationId) {
      const applied = applications.find(row => row.id === interview.applicationId);
      if (!applied || applied.jdSnapshotId !== interview.jdSnapshotId || Date.parse(applied.occurredAt) > Date.parse(interview.occurredAt)) {
        throw Error("请核对面试邀请对应的申请及实际投递时间。");
      }
    }
    if (interview.kind === "direct") {
      if (interview.communicationId || interview.scheduledAt || interview.closedFollowup) throw Error("实际面试不应附带邀约或待办信息。");
      continue;
    }
    const entry = communications.find(row => row.id === interview.communicationId);
    if (!entry || linked.has(entry.id) || entry.direction !== "inbound" || entry.jdSnapshotId !== interview.jdSnapshotId
      || entry.occurredAt !== interview.occurredAt || entry.recordedAt !== interview.recordedAt) {
      throw Error("面试邀请与实际沟通记录不一致。");
    }
    linked.add(entry.id);
  }
}
