import {
  OPPORTUNITY_MARKETS, OPPORTUNITY_STATUSES, type EmploymentType, type OpportunityMarket, type OpportunityPosting,
  type OpportunityStatus, type PostingInput, type VerificationMethod, type WorkMode,
} from "./opportunity-posting";
export {
  OPPORTUNITY_MARKETS, OPPORTUNITY_STATUSES, type EmploymentType, type OpportunityMarket,
  type OpportunityStatus, type PublisherType, type VerificationMethod, type WorkMode,
} from "./opportunity-posting";
import { careerJobSnapshotVersion, type CareerTrainingJob } from "@better-me/agent-contracts";
import { privateKey, privateStorage as localStorage } from "./private-storage";
import { hasInterviewNotesForJob } from "./interview-notes";

import { createDeliveryPlan, originalDeliveryTarget, parseDeliveryPlans, transitionDelivery, type DeliveryCommand, type DeliveryInput, type DeliveryPlan } from "./domestic-delivery";
import {
  checkOccurredAt, interviewRoundKey, invitationCommunication, laterThanSubmission, materialReference, needsMaterialConfirmation,
  parseApplicationRecords, validateApplicationRecords, type ScheduleChange,
  type DirectInterviewInput, type InterviewInvitation, type InterviewInvitationInput, type PendingSubmission, type PendingSubmissionInput,
  type Submission, type SubmissionInput,
} from "./application-records";
export { parseZonedInterviewTime } from "./application-records";
export type { Submission, SubmissionInput, PendingSubmission, PendingSubmissionInput, InterviewInvitation, InterviewInvitationInput, DirectInterviewInput };

/** Local opportunity records. Importing/opening a link never submits an application. */
export const OPPORTUNITY_STORAGE_KEY = "betterme.opportunities.v1";
export const OPPORTUNITY_RECOVERY_KEY = "betterme.opportunities-recovery.v1";
export const OPPORTUNITY_STAGES = ["saved", "evaluating", "preparing", "applied", "interview", "offer", "rejected", "withdrawn"] as const;
export type ApplicationStage = typeof OPPORTUNITY_STAGES[number];
export const OPPORTUNITY_ACTIONS = ["apply", "collect-evidence", "practice", "other"] as const;
export const FEEDBACK_KINDS = ["unobserved", "reported", "interpretation"] as const;
export type OpportunityRetestRef = { kitId: string; questionVersion: string; capabilityId: string; sourceVersion: string; completedAt?: string; result: "met" | "missed" | "recorded" };
export type OpportunityDecisionEvidence = { supported: number; partial: number; total: number; independentRetests: OpportunityRetestRef[] };
export type OpportunityOfficialVersion = { documentId: string; versionId: string; contentHash: string };
export const OPPORTUNITY_OUTCOMES = ["positive", "negative", "neutral", "unknown"] as const;
export type OpportunityOutcome = typeof OPPORTUNITY_OUTCOMES[number];
const DECISION_ACTIONS = ["apply", "collect-evidence", "practice"] as const;
const DECISION_REASONS = ["verified-requirements", "missing-evidence", "retest-gap", "unreviewed-retest", "closed-opportunity", "unverified-opportunity"] as const;
export type OpportunityDecisionReceipt = {
  id: string; policyVersion: 1; jdSnapshotId: string; jobVersion: string; status: OpportunityStatus; createdAt: string;
  action: typeof DECISION_ACTIONS[number]; reasonCode: typeof DECISION_REASONS[number];
  evidence: OpportunityDecisionEvidence; officialVersion?: OpportunityOfficialVersion;
};
/** A user-authorized detached record, containing only bounded categorical values. */
export type OpportunityEvaluationSample = {
  schemaVersion: 1; recommendedAction: OpportunityDecisionReceipt["action"]; actualAction: typeof OPPORTUNITY_ACTIONS[number];
  outcome: OpportunityOutcome; corrected: boolean; independentRetest: "met" | "missed" | "unreviewed" | "unknown";
};
export type OpportunityEventReview = {
  action: typeof OPPORTUNITY_ACTIONS[number]; reason: string; feedback: typeof FEEDBACK_KINDS[number];
  observation: string; materialId?: string; reviewedAt: string;
  outcome?: OpportunityOutcome; feedbackCommunicationId?: string; afterEvidence?: OpportunityDecisionEvidence; officialVersion?: OpportunityOfficialVersion;
};
type EventContext = { jdSnapshotId?: string; review?: OpportunityEventReview };
type JobDescriptionSnapshot = { id: string; title: string; company: string; description: string; sourceUrl: string; capturedAt: string; sourcePlatform?: string; sourceJobId?: string; careerSourceUrl?: string };
export type OpportunityActionRecord = { id: string; occurredAt: string; jdSnapshotId: string; decisionId: string; sourceEvent?: {kind: "stage" | "communication"; id: string}; review: OpportunityEventReview; previousReviews?: OpportunityEventReview[]; evaluationSample?: OpportunityEvaluationSample };
export type ApplicationHistoryEntry = EventContext & { id: string; stage: ApplicationStage; changedAt: string; notes: string };
export const COMMUNICATION_METHODS = ["email", "phone", "platform", "video", "in-person", "other"] as const;
export type ApplicationCommunication = EventContext & {
  id: string;
  direction: "outbound" | "inbound";
  method: typeof COMMUNICATION_METHODS[number];
  occurredAt: string;
  contact: string;
  summary: string;
  recordedAt: string;
};
export type OpportunityMaterial = {
  id: string;
  resumeViewId: string;
  resumeName: string;
  resumeUpdatedAt: string;
  locale: "zh" | "en";
  markdown: string;
  /** null means an approval exists but its original JD is unavailable locally. */
  preparedJdSnapshotId?: string | null;
  officialVersion?: OpportunityOfficialVersion;
  createdAt: string;
};
export type OpportunityApplication = {
  stage: ApplicationStage;
  notes: string;
  nextAction: string;
  nextActionAt?: string;
  submittedAt?: string;
  channel: string;
  contactName: string;
  contactDetails: string;
  communications: ApplicationCommunication[];
  history: ApplicationHistoryEntry[];
  actions?: OpportunityActionRecord[];
  applications?: Submission[];
  pendingSubmissions?: PendingSubmission[];
  interviews?: InterviewInvitation[];
};
export type Opportunity = OpportunityPosting & {
  id: string;
  /** Existing records are starred by default. This flag is independent of the application timeline. */
  unstarredAt?: string;
  /** Exact source identity used by the Agent, before opportunity URL normalization. */
  careerSourceUrl?: string;
  /** Original requisition on this exact employer page. sourceJobId remains the Atlas identity. */
  officialPostingId?: string;
  application: OpportunityApplication;
  materials: OpportunityMaterial[];
  jdSnapshots?: JobDescriptionSnapshot[];
  decisions?: OpportunityDecisionReceipt[];
  deliveryPlans?: DeliveryPlan[];
  createdAt: string;
  updatedAt: string;
};
export type OpportunityLibrary = { schemaVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7; revision: number; updatedAt: string; jobs: Opportunity[] };
export type OpportunityInput = PostingInput & Pick<Opportunity, "deliveryPlans" | "officialPostingId">;
export type OpportunityPatch = Partial<Omit<Opportunity, "id" | "application" | "materials" | "jdSnapshots" | "decisions" | "careerSourceUrl" | "officialPostingId" | "createdAt" | "updatedAt">>;
export type OpportunityFilters = {
  search?: string;
  bookmark?: "all" | "starred" | "unstarred";
  market?: OpportunityMarket | "all";
  stage?: ApplicationStage | "all";
  status?: OpportunityStatus | "all";
  workMode?: WorkMode | "all";
  employmentType?: EmploymentType | "all";
  sourcePlatform?: string;
  country?: string;
  region?: string;
  city?: string;
};

const MAX_JOBS = 2_000;
export const MAX_OPPORTUNITY_MATERIALS = 30;
export const MAX_APPLICATION_COMMUNICATIONS = 200;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const EPOCH = "1970-01-01T00:00:00.000Z";

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label}格式不正确。`);
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, limit = 1_000, required = false): string {
  if (typeof value !== "string" || value.length > limit || (required && !value.trim())) throw new Error(`${label}为空、格式错误或超过长度限制。`);
  return value;
}

function choice<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) throw new Error(`${label}不受支持。`);
  return value as T;
}

function date(value: unknown, label: string, optional = false): string | undefined {
  if (optional && (value === undefined || value === "")) return undefined;
  const result = text(value, label, 40, true);
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(result);
  if (!parts || !Number.isFinite(Date.parse(result))) throw new Error(`${label}不是有效日期。`);
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) throw new Error(`${label}不是有效日期。`);
  return result;
}

function currentTime(now?: string): string {
  return date(now ?? new Date().toISOString(), "记录时间")!;
}

function dateOnly(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("申请截止日期必须是明确的年-月-日；相对日期请保留原文。");
  return date(value, "申请截止日期");
}

/** Timezone-less records are interpreted in the local system timezone; explicit offsets stay intact. */
function parseLocalEpoch(value: string): number {
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnlyMatch) {
    return new Date(Number(dateOnlyMatch[1]), Number(dateOnlyMatch[2]) - 1, Number(dateOnlyMatch[3]), 0, 0, 0, 0).getTime();
  }
  const localDtMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/.exec(value);
  if (localDtMatch) {
    const ms = localDtMatch[7] ? Number(localDtMatch[7].slice(0, 3).padEnd(3, "0")) : 0;
    return new Date(
      Number(localDtMatch[1]),
      Number(localDtMatch[2]) - 1,
      Number(localDtMatch[3]),
      Number(localDtMatch[4]),
      Number(localDtMatch[5]),
      Number(localDtMatch[6] ?? 0),
      ms,
    ).getTime();
  }
  return Date.parse(value);
}

export function opportunityDateTimeInput(value?: string, precision: "minute" | "second" = "minute"): string {
  if (!value) return "";
  const d = new Date(parseLocalEpoch(value));
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const base = `${String(d.getFullYear()).padStart(4, "0")}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return precision === "second" ? `${base}:${pad2(d.getSeconds())}` : base;
}

/** Unchanged minute-only UI values retain their original seconds/precision and source representation. */
export function parseOpportunityDateTimeInput(value: string, originalValue?: string): string | undefined {
  if (!value) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value);
  if (!match) throw new Error("请填写有效的本地日期时间。");
  date(value, "本地时间");
  const precision = match[6] !== undefined ? "second" : "minute";
  if (originalValue && value === opportunityDateTimeInput(originalValue, precision)) return originalValue;
  const parsed = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6] ?? 0),
    0,
  ).toISOString();
  if (opportunityDateTimeInput(parsed, precision) !== value) throw Error("当前时区不存在这个本地时间，请核对夏令时。");
  return parsed;
}

export type ApplicationFollowupQueues = { overdue: Opportunity[]; today: Opportunity[]; upcoming: Opportunity[] };
/** The same filtered records feed all queues. Offers may still need negotiation; only rejected/withdrawn are terminal. */
export function applicationFollowupQueues(jobs: Opportunity[], now = new Date().toISOString()): ApplicationFollowupQueues {
  const nowAt = parseLocalEpoch(currentTime(now));
  const today = opportunityDateTimeInput(now).slice(0, 10);
  const queues: ApplicationFollowupQueues = { overdue: [], today: [], upcoming: [] };
  for (const job of jobs) {
    const next = job.application.nextActionAt;
    if (!next || ["rejected", "withdrawn"].includes(job.application.stage)) continue;
    const key = parseLocalEpoch(next) < nowAt ? "overdue" : opportunityDateTimeInput(next).slice(0, 10) === today ? "today" : "upcoming";
    queues[key].push(job);
  }
  for (const group of Object.values(queues)) group.sort((a, b) => parseLocalEpoch(a.application.nextActionAt!) - parseLocalEpoch(b.application.nextActionAt!) || a.id.localeCompare(b.id));
  return queues;
}

/** Only tracking parameters are removed; job identity query parameters remain. */
export function normalizeOpportunityUrl(value: string): string {
  if (!value.trim()) return "";
  text(value, "岗位链接", 8_000);
  let parsed: URL;
  try { parsed = new URL(value.trim()); } catch { throw new Error("岗位链接格式不正确，请使用完整 HTTP 或 HTTPS 链接。"); }
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("岗位链接仅支持不含账户密码的 HTTP 或 HTTPS 地址。");
  parsed.hash = "";
  for (const key of [...parsed.searchParams.keys()]) {
    if (/^(?:utm_.+|fbclid|gclid|trk|trackingId|refId)$/i.test(key)) parsed.searchParams.delete(key);
  }
  parsed.searchParams.sort();
  return parsed.toString();
}

function url(value: unknown, label: string): string {
  return normalizeOpportunityUrl(text(value, label, 8_000));
}

function exactCareerSourceUrl(value: unknown, normalizedUrl: string): string | undefined {
  if (value === undefined || value === "") return undefined;
  const original = text(value, "岗位原始来源链接", 8000, true);
  if (normalizeOpportunityUrl(original) !== normalizedUrl) throw new Error("岗位原始来源与当前链接不一致。");
  return original === normalizedUrl ? undefined : original;
}
function parseDigest(value: unknown, label: string): string {
  const result = text(value, label, 64, true);
  if (!/^[a-f0-9]{64}$/.test(result)) throw new Error(`${label}无效。`);
  return result;
}
function parseOfficialVersion(value: unknown): OpportunityOfficialVersion {
  const row = record(value, "正式简历版本");
  return { documentId: text(row.documentId, "文档编号", 400, true), versionId: text(row.versionId, "正式版本编号", 200, true), contentHash: parseDigest(row.contentHash, "正式内容摘要") };
}
function parseEvidence(value: unknown): OpportunityDecisionEvidence {
  const row = record(value, "建议依据");
  function count(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 10000) throw new Error("岗位要求统计无效。");
    return value;
  }
  const total = count(row.total), supported = count(row.supported), partial = count(row.partial);
  if (supported + partial > total || !Array.isArray(row.independentRetests) || row.independentRetests.length > 200) throw new Error("建议依据的要求或复测统计无效。");
  const independentRetests = row.independentRetests.map(entry => {
    const ref = record(entry, "独立复测");
    return { kitId: text(ref.kitId, "训练编号", 150, true), questionVersion: parseDigest(ref.questionVersion, "题目版本"), capabilityId: parseDigest(ref.capabilityId, "能力编号"), sourceVersion: parseDigest(ref.sourceVersion, "复测版本"), ...(ref.completedAt === undefined ? {} : { completedAt: date(ref.completedAt, "复测完成时间")! }), result: choice(ref.result, ["met", "missed", "recorded"] as const, "复测结果") };
  });
  if (new Set(independentRetests.map(ref => JSON.stringify([ref.kitId, ref.questionVersion, ref.capabilityId, ref.sourceVersion]))).size !== independentRetests.length) throw new Error("独立复测依据重复。");
  return { supported, partial, total, independentRetests };
}

/** A later independent retest supersedes the prior result for the same capability. */
function latestRetests(refs: OpportunityRetestRef[]): OpportunityRetestRef[] {
  const groups = new Map<string, OpportunityRetestRef[]>();
  for (const ref of refs) groups.set(ref.capabilityId, [...groups.get(ref.capabilityId) ?? [], ref]);
  return [...groups.values()].flatMap(group => {
    if (group.some(ref => !ref.completedAt)) return group;
    const latest = Math.max(...group.map(ref => parseLocalEpoch(ref.completedAt!)));
    return group.filter(ref => parseLocalEpoch(ref.completedAt!) === latest);
  });
}
export function recommendOpportunityAction(evidence: OpportunityDecisionEvidence, status: OpportunityStatus = "unknown"): Pick<OpportunityDecisionReceipt, "action" | "reasonCode"> {
  const assessment = parseEvidence(evidence);
  if (status === "closed") return { action: "collect-evidence", reasonCode: "closed-opportunity" };
  if (status === "unknown") return { action: "collect-evidence", reasonCode: "unverified-opportunity" };
  const latest = latestRetests(assessment.independentRetests);
  if (latest.some(ref => ref.result === "missed")) return { action: "practice", reasonCode: "retest-gap" };
  if (latest.some(ref => ref.result === "recorded")) return { action: "collect-evidence", reasonCode: "unreviewed-retest" };
  if (assessment.total > 0 && assessment.supported === assessment.total) return { action: "apply", reasonCode: "verified-requirements" };
  return { action: "collect-evidence", reasonCode: "missing-evidence" };
}

/** Exact career-job identity; manual records have no inferred upstream ID. */
export function opportunityDecisionCareerJob(job: Opportunity): CareerTrainingJob {
  return { id: job.sourceJobId || undefined, title: job.title, company: job.company, description: job.description, sourcePlatform: job.sourcePlatform === "手动录入" ? undefined : job.sourcePlatform, sourceUrl: job.careerSourceUrl || job.sourceUrl || undefined };
}
function snapshotVersion(snapshot: JobDescriptionSnapshot): string {
  // Decision receipts only use snapshots captured with the exact source platform.
  if (snapshot.sourcePlatform === undefined) throw new Error("建议缺少可核验的岗位版本。");
  return careerJobSnapshotVersion({ id: snapshot.sourceJobId || undefined, title: snapshot.title, company: snapshot.company, description: snapshot.description, sourcePlatform: snapshot.sourcePlatform === "手动录入" ? undefined : snapshot.sourcePlatform, sourceUrl: snapshot.careerSourceUrl || snapshot.sourceUrl || undefined });
}
export function opportunityDecisionSnapshotJob(job: Opportunity, decision: OpportunityDecisionReceipt): Opportunity {
  const snapshot = job.jdSnapshots?.find(row => row.id === decision.jdSnapshotId);
  if (!snapshot || !job.decisions?.some(row => row.id === decision.id) || snapshotVersion(snapshot) !== decision.jobVersion) throw new Error("建议与岗位版本不一致。");
  return { ...job, title: snapshot.title, company: snapshot.company, description: snapshot.description, sourcePlatform: snapshot.sourcePlatform!, sourceJobId: snapshot.sourceJobId, sourceUrl: snapshot.sourceUrl, careerSourceUrl: snapshot.careerSourceUrl, status: decision.status };
}
function parseDecision(value: unknown): OpportunityDecisionReceipt {
  const row = record(value, "岗位建议记录");
  if (row.policyVersion !== 1) throw new Error("历史建议规则版本不受支持。");
  const evidence = parseEvidence(row.evidence);
  const status = choice(row.status, OPPORTUNITY_STATUSES, "建议时的岗位状态");
  const createdAt = date(row.createdAt, "建议时间")!;
  if (evidence.independentRetests.some(ref => ref.completedAt && parseLocalEpoch(ref.completedAt) > parseLocalEpoch(createdAt))) throw new Error("历史建议包含尚未发生的独立复测。");
  const recommendation = recommendOpportunityAction(evidence, status);
  if (row.action !== recommendation.action || choice(row.reasonCode, DECISION_REASONS, "建议依据类型") !== recommendation.reasonCode) throw new Error("历史建议与所记录的依据不一致。");
  return { id: text(row.id, "建议号", 150, true), policyVersion: 1, jdSnapshotId: text(row.jdSnapshotId, "岗位版本编号", 150, true), jobVersion: parseDigest(row.jobVersion, "岗位版本摘要"), status, createdAt, evidence, ...recommendation,
    ...(row.officialVersion === undefined ? {} : { officialVersion: parseOfficialVersion(row.officialVersion) }) };
}
function parseEvaluationSample(value: unknown): OpportunityEvaluationSample {
  const row = record(value, "匿名评审样本");
  if (row.schemaVersion !== 1 || typeof row.corrected !== "boolean") throw new Error("匿名评审样本格式不正确。");
  return { schemaVersion: 1, recommendedAction: choice(row.recommendedAction, DECISION_ACTIONS, "建议行动"), actualAction: choice(row.actualAction, OPPORTUNITY_ACTIONS, "实际行动"), outcome: choice(row.outcome, OPPORTUNITY_OUTCOMES, "结果"), corrected: row.corrected, independentRetest: choice(row.independentRetest, ["met", "missed", "unreviewed", "unknown"], "独立复测") };
}
function parseReview(value: unknown): OpportunityEventReview {
  const row = record(value, "机会复盘");
  const feedback = choice(row.feedback, FEEDBACK_KINDS, "反馈来源");
  const reviewedAt = date(row.reviewedAt, "复盘时间")!;
  const afterEvidence = row.afterEvidence === undefined ? undefined : parseEvidence(row.afterEvidence);
  if (afterEvidence?.independentRetests.some(ref => ref.completedAt && parseLocalEpoch(ref.completedAt) > parseLocalEpoch(reviewedAt))) throw new Error("复盘包含尚未发生的独立复测。");
  return {
    action: choice(row.action, OPPORTUNITY_ACTIONS, "行动"), feedback,
    reason: text(row.reason, "行动理由", 2000, true), observation: feedback === "unobserved" ? "" : text(row.observation, "已记录的反馈或推测", 2000, true),
    ...(row.materialId === undefined ? {} : { materialId: text(row.materialId, "材料快照编号", 150, true) }),
    reviewedAt,
    ...(row.outcome === undefined ? {} : { outcome: feedback === "reported" ? choice(row.outcome, OPPORTUNITY_OUTCOMES, "结果类型") : "unknown" as const }),
    ...(row.feedbackCommunicationId === undefined || feedback !== "reported" ? {} : { feedbackCommunicationId: text(row.feedbackCommunicationId, "反馈沟通编号", 150, true) }),
    ...(afterEvidence === undefined ? {} : { afterEvidence }),
    ...(row.officialVersion === undefined ? {} : { officialVersion: parseOfficialVersion(row.officialVersion) }),
  };
}
function eventContext(item: Record<string, unknown>): EventContext {
  return {
    ...(item.jdSnapshotId === undefined ? {} : { jdSnapshotId: text(item.jdSnapshotId, "岗位版本编号", 150, true) }),
    ...(item.review === undefined ? {} : { review: parseReview(item.review) }),
  };
}
function parseJdSnapshots(value: unknown): JobDescriptionSnapshot[] {
  if (!Array.isArray(value) || value.length > 1200) throw new Error("岗位版本列表不受支持。");
  const rows = value.map(entry => {
    const row = record(entry, "岗位版本");
    const sourceUrl = url(row.sourceUrl, "详情来源链接");
    const careerSourceUrl = exactCareerSourceUrl(row.careerSourceUrl, sourceUrl);
    return { id: text(row.id, "版本编号", 150, true), title: text(row.title, "职位", 500, true), company: text(row.company, "公司", 300, true),
      description: text(row.description, "JD 正文", 120000), sourceUrl, ...(careerSourceUrl ? { careerSourceUrl } : {}), capturedAt: date(row.capturedAt, "快照时间")!,
      ...(row.sourcePlatform === undefined ? {} : { sourcePlatform: text(row.sourcePlatform, "版本来源平台", 200, true) }),
      ...(row.sourceJobId === undefined ? {} : { sourceJobId: text(row.sourceJobId, "版本来源编号", 300, true) }) };
  });
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error("岗位版本编号重复。");
  return rows;
}

export function currentJdSnapshot(job: Opportunity) {
  return job.jdSnapshots?.find(row => row.title === job.title && row.company === job.company && row.description === job.description
    && row.sourceUrl === job.sourceUrl && row.sourceJobId === (job.sourceJobId || undefined) && row.sourcePlatform === job.sourcePlatform
    && row.careerSourceUrl === job.careerSourceUrl);
}

/** Save one copy of each observed JD version per opportunity. */
function captureJd(job: Opportunity, at: string): { jdSnapshots: JobDescriptionSnapshot[]; jdSnapshotId: string } {
  const snapshots = job.jdSnapshots ?? [];
  const { title, company, description, sourceUrl, sourcePlatform, careerSourceUrl } = job;
  const sourceJobId = job.sourceJobId || undefined;
  const existing = currentJdSnapshot(job);
  if (existing) return { jdSnapshots: snapshots, jdSnapshotId: existing.id };
  const next = { id: crypto.randomUUID(), title, company, description, sourceUrl, sourcePlatform, ...(careerSourceUrl ? { careerSourceUrl } : {}), ...(sourceJobId ? { sourceJobId } : {}), capturedAt: at };
  return { jdSnapshots: [...snapshots, next], jdSnapshotId: next.id };
}

/** Freeze the full source before work starts, without advancing the application or rewriting old snapshots. */
export function freezeOpportunityJd(library: OpportunityLibrary, id: string, now?: string): { library: OpportunityLibrary; jdSnapshotId: string } {
  const job = library.jobs.find(item => item.id === id);
  if (!job) throw new Error("岗位不存在，请重新载入机会库。");
  if (!job.description.trim()) throw new Error("请先补充岗位原文，再准备简历。");
  const at = currentTime(now);
  const { jdSnapshots, jdSnapshotId } = captureJd(job, at);
  if (jdSnapshots === job.jdSnapshots) return { library, jdSnapshotId };
  const jobs = library.jobs.map(item => item.id === id ? { ...item, jdSnapshots } : item);
  return { library: parseLibrary({ ...library, updatedAt: at, jobs }), jdSnapshotId };
}

function parseApplication(value: unknown): OpportunityApplication {
  const app = record(value, "投递记录");
  if (!Array.isArray(app.history) || app.history.length > 1_000) throw new Error("投递历史格式不正确或超过上限。");
  const history = app.history.map((entry): ApplicationHistoryEntry => {
    const item = record(entry, "投递历史");
    return { ...eventContext(item), id: text(item.id, "历史编号", 150, true), stage: choice(item.stage, OPPORTUNITY_STAGES, "历史阶段"), changedAt: date(item.changedAt, "阶段变更时间")!, notes: text(item.notes, "历史备注", 10_000) };
  });
  if (new Set(history.map((item) => item.id)).size !== history.length) throw new Error("投递历史编号重复。");
  const stage = choice(app.stage, OPPORTUNITY_STAGES, "投递阶段");
  if (history.length && history.at(-1)!.stage !== stage) throw new Error("投递阶段与历史记录不一致。");
  const rawCommunications = app.communications === undefined ? [] : app.communications;
  if (!Array.isArray(rawCommunications) || rawCommunications.length > MAX_APPLICATION_COMMUNICATIONS) throw new Error(`每个岗位最多保留 ${MAX_APPLICATION_COMMUNICATIONS} 条实际沟通记录，请先备份整理。`);
  const communications = rawCommunications.map((entry): ApplicationCommunication => {
    const item = record(entry, "实际沟通记录");
    const occurredAt = date(item.occurredAt, "实际沟通时间")!;
    const recordedAt = date(item.recordedAt, "沟通补录时间")!;
    if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(occurredAt) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(recordedAt) || parseLocalEpoch(occurredAt) > parseLocalEpoch(recordedAt)) throw new Error("实际沟通时间必须包含时区，且不能晚于补录时间。");
    return {
      ...eventContext(item), id: text(item.id, "沟通编号", 150, true),
      direction: choice(item.direction, ["outbound", "inbound"], "沟通方向"),
      method: choice(item.method, COMMUNICATION_METHODS, "沟通方式"),
      occurredAt,
      contact: text(item.contact, "沟通对象", 500),
      summary: text(item.summary, "实际沟通摘要", 10_000, true),
      recordedAt,
    };
  });
  if (new Set(communications.map((item) => item.id)).size !== communications.length) throw new Error("沟通记录编号重复。");
  let actions: OpportunityActionRecord[] | undefined;
  if (app.actions !== undefined) {
    if (!Array.isArray(app.actions) || app.actions.length > 1000) throw new Error("实际行动记录格式无效或超过上限。");
    actions = app.actions.map(entry => {
      const row = record(entry, "已确认的实际行动");
      const review = parseReview(row.review);
      const occurredAt = date(row.occurredAt, "实际行动时间")!;
      if (parseLocalEpoch(occurredAt) > parseLocalEpoch(review.reviewedAt)) throw new Error("实际行动晚于复盘时间。");
      if (row.previousReviews !== undefined && (!Array.isArray(row.previousReviews) || row.previousReviews.length > 200)) throw new Error("历史复盘格式不正确或超过上限。");
      let sourceEvent: OpportunityActionRecord["sourceEvent"];
      if (row.sourceEvent !== undefined) {
        const source = record(row.sourceEvent, "已有行动记录");
        sourceEvent = { kind: choice(source.kind, ["stage", "communication"], "行动来源"), id: text(source.id, "已有行动编号", 150, true) };
      }
      const previousReviews = row.previousReviews === undefined ? undefined : (row.previousReviews as unknown[]).map(parseReview);
      return { id: text(row.id, "实际行动编号", 150, true), occurredAt, jdSnapshotId: text(row.jdSnapshotId, "岗位版本编号", 150, true), decisionId: text(row.decisionId, "建议编号", 150, true), review, ...(sourceEvent ? { sourceEvent } : {}),
        ...(previousReviews === undefined ? {} : { previousReviews }), ...(row.evaluationSample === undefined ? {} : { evaluationSample: parseEvaluationSample(row.evaluationSample) }) };
    });
    if (new Set(actions.map(row => row.id)).size !== actions.length) throw new Error("实际行动编号重复。");
  }
  return { ...parseApplicationRecords(app), ...(actions === undefined ? {} : { actions }), stage, notes: text(app.notes, "投递备注", 20_000), nextAction: text(app.nextAction, "下一步", 2_000), nextActionAt: date(app.nextActionAt, "下一步时间", true), submittedAt: date(app.submittedAt, "确认提交时间", true), channel: text(app.channel === undefined ? "" : app.channel, "申请渠道", 500), contactName: text(app.contactName === undefined ? "" : app.contactName, "联系人", 500), contactDetails: text(app.contactDetails === undefined ? "" : app.contactDetails, "联系方式", 2_000), communications, history };
}

function parseMaterials(value: unknown): OpportunityMaterial[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_OPPORTUNITY_MATERIALS) throw new Error(`每个岗位最多保留 ${MAX_OPPORTUNITY_MATERIALS} 份材料快照，请先手动清理不需要的快照。`);
  const materials = value.map((entry): OpportunityMaterial => {
    const item = record(entry, "投递材料快照");
    return {
      id: text(item.id, "材料快照编号", 150, true),
      resumeViewId: text(item.resumeViewId, "简历视图编号", 150, true),
      resumeName: text(item.resumeName, "简历名称", 300, true),
      resumeUpdatedAt: date(item.resumeUpdatedAt, "简历修改时间")!,
      locale: choice(item.locale, ["zh", "en"], "材料语言"),
      markdown: text(item.markdown, "简历材料正文", 120_000, true),
      ...(item.preparedJdSnapshotId === undefined ? {} : {
        preparedJdSnapshotId: item.preparedJdSnapshotId === null ? null : text(item.preparedJdSnapshotId, "材料岗位版本", 150, true),
      }),
      ...(item.officialVersion === undefined ? {} : { officialVersion: parseOfficialVersion(item.officialVersion) }),
      createdAt: date(item.createdAt, "材料快照时间")!,
    };
  });
  if (new Set(materials.map((item) => item.id)).size !== materials.length) throw new Error("材料快照编号重复。");
  return materials;
}

function parseOpportunity(value: unknown): Opportunity {
  const job = record(value, "岗位");
  const location = record(job.location, "工作地点");
  const sourceUrl = url(job.sourceUrl, "详情来源链接");
  const careerSourceUrl = exactCareerSourceUrl(job.careerSourceUrl, sourceUrl);
  if (!Array.isArray(job.remoteEligibleRegions) || job.remoteEligibleRegions.length > 100) throw new Error("远程允许地区格式不正确。");
  const application = parseApplication(job.application);
  const jdSnapshots = job.jdSnapshots === undefined ? undefined : parseJdSnapshots(job.jdSnapshots);
  const materials = parseMaterials(job.materials);
  for (const material of materials) {
    if (material.preparedJdSnapshotId && !jdSnapshots?.some(snapshot => snapshot.id === material.preparedJdSnapshotId)) {
      throw Error("材料对应的岗位版本不属于当前岗位。");
    }
  }
  let decisions: OpportunityDecisionReceipt[] | undefined;
  if (job.decisions !== undefined) {
    if (!Array.isArray(job.decisions) || job.decisions.length > 1000) throw new Error("建议记录格式不正确或超过上限。");
    decisions = job.decisions.map(parseDecision);
    if (new Set(decisions.map(row => row.id)).size !== decisions.length) throw new Error("建议编号重复。");
    for (const decision of decisions) {
      const snapshot = jdSnapshots?.find(row => row.id === decision.jdSnapshotId);
      if (!snapshot || snapshotVersion(snapshot) !== decision.jobVersion || parseLocalEpoch(snapshot.capturedAt) > parseLocalEpoch(decision.createdAt)) throw new Error("建议关联的岗位版本不属于此机会或发生在建议以后。");
    }
  }
  for (const event of [...application.history, ...application.communications, ...(application.actions ?? [])]) {
    if (event.jdSnapshotId && !jdSnapshots?.some(row => row.id === event.jdSnapshotId)) throw new Error("事件关联的岗位版本不属于此机会。");
    if (event.review?.materialId && !materials.some(row => row.id === event.review!.materialId)) throw new Error("事件关联的简历快照不属于此机会。");
  }
  const linkedEvents = new Set<string>(), evaluatedDecisions = new Set<string>();
  for (const action of application.actions ?? []) {
    const decision = decisions?.find(row => row.id === action.decisionId);
    if (!decision || decision.jdSnapshotId !== action.jdSnapshotId || parseLocalEpoch(action.occurredAt) < parseLocalEpoch(decision.createdAt)) throw new Error("实际行动与历史建议不一致。");
    if (action.sourceEvent) {
      const sourceKey = `${action.sourceEvent.kind}:${action.sourceEvent.id}`;
      if (linkedEvents.has(sourceKey)) throw new Error("同一实际记录不能重复关联。");
      linkedEvents.add(sourceKey);
      const source = action.sourceEvent.kind === "stage" ? application.history.find(row => row.id === action.sourceEvent!.id) : application.communications.find(row => row.id === action.sourceEvent!.id);
      if (!source || source.jdSnapshotId !== action.jdSnapshotId || ("changedAt" in source ? source.changedAt : source.occurredAt) !== action.occurredAt) throw new Error("行动关联的已有记录不一致。");
    }
    let previousTime = parseLocalEpoch(action.occurredAt);
    for (const review of [...action.previousReviews ?? [], action.review]) {
      if (parseLocalEpoch(review.reviewedAt) < previousTime) throw new Error("历史复盘时间顺序不一致。");
      previousTime = parseLocalEpoch(review.reviewedAt);
      const material = materials.find(row => row.id === review.materialId);
      if (review.materialId && (!material || JSON.stringify(material.officialVersion) !== JSON.stringify(review.officialVersion))) throw new Error("行动关联的正式简历版本不一致。");
      if (!review.feedbackCommunicationId) continue;
      const feedback = application.communications.find(row => row.id === review.feedbackCommunicationId);
      if (!feedback || feedback.direction !== "inbound" || parseLocalEpoch(feedback.occurredAt) < parseLocalEpoch(action.occurredAt) || parseLocalEpoch(feedback.occurredAt) > parseLocalEpoch(review.reviewedAt)) throw new Error("引用的反馈沟通记录不属于此机会或发生时间不一致。");
    }
    if (action.evaluationSample) {
      if (evaluatedDecisions.has(action.decisionId)) throw new Error("同一建议只能授权一条评审样本。");
      evaluatedDecisions.add(action.decisionId);
      if (JSON.stringify(action.evaluationSample) !== JSON.stringify(projectOpportunityEvaluation(decision, action))) throw new Error("匿名评审样本与已确认的复盘不一致。");
    }
  }
  const result: Opportunity = {
    id: text(job.id, "岗位编号", 150, true),
    ...(job.unstarredAt === undefined ? {} : { unstarredAt: date(job.unstarredAt, "取消收藏时间")! }),
    company: text(job.company, "公司", 300, true),
    title: text(job.title, "职位", 500, true),
    description: text(job.description, "JD 正文", 120_000),
    sourceUrl, ...(careerSourceUrl ? { careerSourceUrl } : {}),
    applicationUrl: url(job.applicationUrl, "原始申请链接"),
    discoveryUrl: url(job.discoveryUrl, "发现渠道链接"),
    sourcePlatform: text(job.sourcePlatform, "来源平台", 200, true),
    publisherType: choice(job.publisherType, ["company", "recruiter", "agency", "unknown"], "发布主体"),
    market: choice(job.market, OPPORTUNITY_MARKETS, "市场归属"),
    workMode: choice(job.workMode, ["on-site", "hybrid", "remote", "unknown"], "工作方式"),
    location: { country: text(location.country, "国家/地区", 200), region: text(location.region, "省/州", 200), city: text(location.city, "城市", 200) },
    remoteEligibleRegions: job.remoteEligibleRegions.map((item) => text(item, "远程允许地区", 300, true)),
    salaryText: text(job.salaryText, "薪资原文", 2_000),
    employmentType: choice(job.employmentType, ["social", "campus", "internship", "unknown"], "招聘类型"),
    sourceJobId: job.sourceJobId === undefined ? undefined : text(job.sourceJobId, "来源岗位编号", 300),
    ...(job.officialPostingId === undefined ? {} : { officialPostingId: text(job.officialPostingId, "官网原始职位编号", 1000, true) }),
    sourcePublishedText: job.sourcePublishedText === undefined ? undefined : text(job.sourcePublishedText, "来源发布时间原文", 1_000),
    sourcePublishedAt: date(job.sourcePublishedAt, "来源发布时间", true),
    sourceUpdatedAt: date(job.sourceUpdatedAt, "平台更新时间", true),
    applicationDeadlineText: text(job.applicationDeadlineText === undefined ? "" : job.applicationDeadlineText, "截止日期原文", 2_000),
    applicationDeadlineDate: dateOnly(job.applicationDeadlineDate),
    firstDiscoveredAt: date(job.firstDiscoveredAt, "首次发现时间")!,
    collectedAt: date(job.collectedAt, "本次采集时间")!,
    lastVerifiedAt: date(job.lastVerifiedAt, "最近核验时间", true),
    lastVerificationMethod: choice<VerificationMethod>(job.lastVerificationMethod === undefined ? "unknown" : job.lastVerificationMethod, ["source-read", "manual", "unknown"], "最近核验方式"),
    status: choice(job.status, OPPORTUNITY_STATUSES, "岗位状态"),
    application, materials, ...(jdSnapshots ? { jdSnapshots } : {}), ...(decisions ? { decisions } : {}),
    ...(job.deliveryPlans === undefined ? {} : { deliveryPlans: parseDeliveryPlans(job.deliveryPlans).map(plan => {
      if (plan.jobId !== job.id) throw new Error("投递行动不属于当前岗位。");
      if (plan.jdSnapshotId) {
        const snapshot = jdSnapshots?.find(row => row.id === plan.jdSnapshotId);
        const target = originalDeliveryTarget(plan);
        if (!snapshot || snapshot.company !== target.company || snapshot.title !== target.title
          || snapshot.description !== target.description || snapshot.sourceUrl !== target.sourceUrl) {
          throw Error("投递行动的岗位快照不存在或不一致。");
        }
      }
      return plan;
    }) }),
    createdAt: date(job.createdAt, "创建时间")!,
    updatedAt: date(job.updatedAt, "修改时间")!,
  };
  validateApplicationRecords(result);
  return result;
}

function parseLibrary(value: unknown): OpportunityLibrary {
  const library = record(value, "机会库");
  const version = library.schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > 7) {
    throw new Error("机会库版本不兼容，请保留原文件并使用支持此版本的程序。");
  }
  if (!Number.isSafeInteger(library.revision) || (library.revision as number) < 0) throw new Error("机会库修订号无效。");
  if (!Array.isArray(library.jobs) || library.jobs.length > MAX_JOBS) throw new Error(`机会库格式错误或超过 ${MAX_JOBS} 条上限。`);
  const jobs = library.jobs.map(parseOpportunity);
  if (new Set(jobs.map((job) => job.id)).size !== jobs.length) throw new Error("机会库岗位编号重复。");
  // Distinct published IDs can legitimately share a URL. Historical IDs on different URLs
  // must still load, so only reject unambiguous duplicate detail records here.
  const details = new Map<string, Set<string>>();
  for (const job of jobs) {
    const url = detailIdentity(job);
    if (!url) continue;
    const ids = details.get(url) ?? new Set<string>();
    const identity = scopedSourceId(job) ?? job.sourceJobId?.trim() ?? "";
    if (ids.has(identity) || ids.has("") || (!identity && ids.size)) throw new Error("机会库存在相同来源链接，请先核对重复岗位。");
    ids.add(identity);
    details.set(url, ids);
  }
  // Promote only when the extension is used. Old clients reject v2 rather than
  // silently stripping action cards and overwriting the original v1 storage key.
  const needsReviewVersion = jobs.some(job => job.jdSnapshots?.length || [...job.application.history, ...job.application.communications].some(event => event.review));
  const needsDecisionVersion = jobs.some(job => job.careerSourceUrl || job.jdSnapshots?.some(row => row.careerSourceUrl) || job.decisions?.length || job.application.actions?.length || job.materials.some(material => material.officialVersion));
  let schemaVersion = version as OpportunityLibrary["schemaVersion"];
  if (schemaVersion === 7 || jobs.some(job => job.materials.some(material => material.preparedJdSnapshotId !== undefined)
    || job.application.interviews?.some(row => row.changes)
    || job.application.pendingSubmissions?.some(row => row.estimatedAt || row.jdBasis)
    || job.application.applications?.some(row => row.jdBasis || row.sameFileConfirmed))) schemaVersion = 7;
  else if (jobs.some(job => job.application.applications || job.application.pendingSubmissions || job.application.interviews || job.deliveryPlans?.some(plan => plan.jdSnapshotId))) schemaVersion = 6;
  else if (schemaVersion < 5 && jobs.some(job => job.unstarredAt)) schemaVersion = 5;
  else if (schemaVersion < 4 && needsDecisionVersion) schemaVersion = 4;
  else if (schemaVersion < 3 && needsReviewVersion) schemaVersion = 3;
  else if (schemaVersion < 2 && jobs.some(job => job.deliveryPlans?.length)) schemaVersion = 2;
  return { schemaVersion, revision: library.revision as number, updatedAt: date(library.updatedAt, "机会库更新时间")!, jobs };
}

export function emptyOpportunityLibrary(): OpportunityLibrary {
  return { schemaVersion: 1, revision: 0, updatedAt: EPOCH, jobs: [] };
}

let cachedOpportunityEntry:
  | { scopedKey: string; raw: string; library: OpportunityLibrary }
  | null = null;

/** Read-only cached view of the opportunity library without cloning when raw localStorage bytes are unchanged. */
export function peekOpportunityLibrary(): { library: Readonly<OpportunityLibrary>; error?: string; recoveryRaw?: string } {
  let raw: string | null = null;
  try {
    const scopedKey = privateKey(OPPORTUNITY_STORAGE_KEY);
    raw = localStorage.getItem(OPPORTUNITY_STORAGE_KEY);
    if (raw === null) {
      cachedOpportunityEntry = null;
      return { library: emptyOpportunityLibrary() };
    }
    if (cachedOpportunityEntry && cachedOpportunityEntry.scopedKey === scopedKey && cachedOpportunityEntry.raw === raw) {
      return { library: cachedOpportunityEntry.library };
    }
    const parsed = importOpportunityJson(raw);
    cachedOpportunityEntry = { scopedKey, raw, library: parsed };
    return { library: parsed };
  } catch (error) {
    return { library: emptyOpportunityLibrary(), error: `机会库读取失败：${error instanceof Error ? error.message : "浏览器存储不可用。"} 原数据未被覆盖。`, ...(raw !== null ? { recoveryRaw: raw } : {}) };
  }
}

export function readOpportunityLibrary(): { library: OpportunityLibrary; error?: string; recoveryRaw?: string } {
  const result = peekOpportunityLibrary();
  if (result.error || result.library.jobs.length === 0) {
    return {
      library: result.library.jobs.length === 0 ? { ...result.library, jobs: [] } : structuredClone(result.library),
      ...(result.error ? { error: result.error } : {}),
      ...(result.recoveryRaw !== undefined ? { recoveryRaw: result.recoveryRaw } : {}),
    };
  }
  return { library: structuredClone(result.library) };
}

/** The saved revision must be adopted by the caller; stale tabs cannot overwrite it. */
export function saveOpportunityLibrary(library: OpportunityLibrary): OpportunityLibrary {
  const clean = parseLibrary(library);
  const storedResult = peekOpportunityLibrary();
  if (storedResult.error) {
    if (storedResult.recoveryRaw !== undefined) {
      throw new Error("本地机会库损坏或版本不兼容。请先下载原始数据；为避免丢失，已阻止覆盖。");
    }
    throw new Error("浏览器存储不可用，机会尚未保存，请下载备份。");
  }
  const stored = storedResult.library;
  if (stored.revision !== clean.revision) throw new Error("机会库已在另一个窗口修改。请先导出当前编辑，再重新载入合并，已阻止覆盖。");
  const saved: OpportunityLibrary = { ...clean, revision: clean.revision + 1, updatedAt: new Date().toISOString() };
  const serialized = exportOpportunityJson(saved);
  try {
    localStorage.setItem(OPPORTUNITY_STORAGE_KEY, serialized);
    cachedOpportunityEntry = { scopedKey: privateKey(OPPORTUNITY_STORAGE_KEY), raw: serialized, library: saved };
  } catch { throw new Error("机会库保存失败，可能是浏览器存储空间不足。原数据保留，请下载备份。"); }
  return structuredClone(saved);
}

/** Explicit recovery preserves the corrupt original before replacing it. */
export function replaceCorruptOpportunityLibrary(library: OpportunityLibrary, confirmed: boolean): OpportunityLibrary {
  if (!confirmed) throw new Error("请先下载并确认恢复原始机会库。");
  const clean = parseLibrary(library);
  const raw = localStorage.getItem(OPPORTUNITY_STORAGE_KEY);
  if (raw !== null) {
    let valid = false;
    try { importOpportunityJson(raw); valid = true; } catch { /* Preserve exact invalid data below. */ }
    if (valid) throw new Error("当前机会库可正常读取，请使用正常保存或合并，不能走损坏恢复。");
    try { localStorage.setItem(OPPORTUNITY_RECOVERY_KEY, raw); } catch { throw new Error("无法保护原始数据，恢复未执行。请先下载原文并释放空间。"); }
  }
  const saved: OpportunityLibrary = { ...clean, revision: 1, updatedAt: new Date().toISOString() };
  const serialized = exportOpportunityJson(saved);
  try {
    localStorage.setItem(OPPORTUNITY_STORAGE_KEY, serialized);
    cachedOpportunityEntry = { scopedKey: privateKey(OPPORTUNITY_STORAGE_KEY), raw: serialized, library: saved };
  } catch { throw new Error("恢复保存失败，原始数据仍保留。"); }
  return structuredClone(saved);
}

export function createOpportunity(input: OpportunityInput, now?: string): Opportunity {
  const at = currentTime(now);
  const job = {
    description: "",
    sourceUrl: "", applicationUrl: "", discoveryUrl: "", sourcePlatform: "手动录入", publisherType: "unknown",
    market: "unknown", workMode: "unknown", location: { country: "", region: "", city: "" }, remoteEligibleRegions: [],
    salaryText: "", employmentType: "unknown", status: "unknown", firstDiscoveredAt: at, collectedAt: at, lastVerificationMethod: "unknown",
    ...input, careerSourceUrl: input.sourceUrl?.trim() ? input.sourceUrl : undefined, id: crypto.randomUUID(), company: input.company.trim(), title: input.title.trim(),
    application: { stage: "saved", notes: "", nextAction: "", history: [{ id: crypto.randomUUID(), stage: "saved", changedAt: at, notes: "收藏岗位" }] },
    materials: [],
    createdAt: at, updatedAt: at,
  };
  return parseOpportunity(job);
}

type OpportunitySource = Pick<OpportunityInput, "sourcePlatform" | "sourceJobId" | "sourceUrl" | "officialPostingId"> & { careerSourceUrl?: string };

// Match the two public Greenhouse hosts only at the comparison boundary. Keep the
// original source, any other query parameters and historical library rows intact.
const greenhousePosting = /^https:\/\/(?:job-)?boards\.greenhouse\.io\/([\w-]+)\/jobs\/([1-9]\d*)\/?(\?[^#]*)?$/;
function comparablePostingUrl(value: string) {
  return value.replace(greenhousePosting, "https://job-boards.greenhouse.io/$1/jobs/$2$3");
}

function scopedSourceId(input: OpportunitySource) {
  const id = input.sourceJobId?.trim();
  const platform = input.sourcePlatform?.trim().toLowerCase();
  if (!id || !platform || platform === "手动录入") return undefined;
  if (platform === "greenhouse" && input.sourceUrl) {
    const board = greenhousePosting.exec(input.sourceUrl);
    if (board) return JSON.stringify([platform, board[1], id]);
  }
  return JSON.stringify([platform, id]);
}

/** A careers landing/search page is not an identifier. Keep SPA posting routes distinct. */
function detailIdentity(input: OpportunitySource): string | undefined {
  const raw = input.careerSourceUrl || input.sourceUrl;
  if (!raw) return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { return undefined; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return undefined;
  const route = /^#!?\/(?!\/)/.test(url.hash) ? new URL(url.hash.replace(/^#!/, "#").slice(1), url.origin) : url;
  const path = route.pathname.replace(/\/+$/, "");
  const recordParam = [...route.searchParams].some(([name, value]) => value.trim()
    && (/^(?:job_?id|gh_jid|jk|requisition_?id|position_?id|posting_?id|post_?id|vacancy_?id|currentJobId)$/i.test(name)
      || (name.toLowerCase() === "id" && /\/(?:job|position|posting|vacancy|requisition|detail)s?$/i.test(path))));
  const detailPath = /\/(?:jobs?|job[-_]details?|positions?|postings?|vacancies|openings?|requisitions?|roles?|offres?)\/(?:view\/)?[^/]+$/i.test(path)
    && !/\/(?:search|find|browse|list|all|index|view|results|openings|apply|detail)(?:\.html?)?$/i.test(path);
  const atsPosting = url.hostname === "apply.workable.com" && /^\/[\w-]+\/j\/[a-z0-9]{6,}$/i.test(path)
    || ["jobs.lever.co", "jobs.eu.lever.co", "jobs.ashbyhq.com"].includes(url.hostname)
      && /^\/[\w.-]+\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(path)
    || url.hostname === "jobs.workable.com" && /^\/view\/[a-z0-9_-]{12,}(?:\/[^/]+)?$/i.test(path)
    || url.hostname.endsWith(".myworkdayjobs.com") && /\/job\/(?:[^/]+\/)+[^/]+_[\w-]*\d+$/i.test(path);
  if (!recordParam && !detailPath && !atsPosting && !/\/[\w-]*\d{6,}(?:\.html?)?$/i.test(path)) return undefined;
  return normalizeOpportunityUrl(raw) + (route === url ? "" : url.hash);
}

/** Cross the Atlas / board boundary only for a native identifier embedded in an official detail URL.
 * The caller must additionally compare the entire normalized page, including the board tenant. */
function directBoardRequisition(input: OpportunitySource) {
  if (!input.sourceJobId || !input.sourceUrl) return;
  const url = URL.parse(input.sourceUrl);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return;
  const id = input.sourceJobId.trim();
  if (input.sourcePlatform?.trim().toLowerCase() === "greenhouse" && greenhousePosting.exec(url.href)?.[2] === id) return id;
  if (input.sourcePlatform === "Lever" && ["jobs.lever.co", "jobs.eu.lever.co"].includes(url.hostname)
    && /^\/[\w.-]+\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/i.test(url.pathname)
    && url.pathname.replace(/\/$/, "").endsWith("/" + id)) return id;
}

function sourceMatches(jobs: readonly Opportunity[], input: OpportunitySource) {
  const identity = scopedSourceId(input);
  const exact = identity ? jobs.filter(job => scopedSourceId(job) === identity) : [];
  if (exact.length === 1) return exact;
  const rawDetail = detailIdentity(input);
  if (!rawDetail) return exact;
  const detail = comparablePostingUrl(rawDetail);
  const pool = exact.length ? exact : jobs;
  const baseUrl = detail.split("#", 1)[0];
  const directId = directBoardRequisition(input);
  const byUrl = pool.filter(job => {
    if (comparablePostingUrl(job.sourceUrl) !== baseUrl) return false;
    if (input.officialPostingId && input.officialPostingId === directBoardRequisition(job)
      || directId && directId === job.officialPostingId) return comparablePostingUrl(detailIdentity(job) ?? "") === detail;
    if (input.officialPostingId && input.officialPostingId !== job.officialPostingId) return false;
    if (input.sourceJobId?.trim() && job.sourceJobId?.trim() && input.sourceJobId.trim() !== job.sourceJobId.trim()) return false;
    if (identity && scopedSourceId(job) && identity !== scopedSourceId(job)) return false;
    return comparablePostingUrl(detailIdentity(job) ?? "") === detail;
  });
  return byUrl.length ? byUrl : exact;
}

export function findMatchingOpportunity(jobs: readonly Opportunity[], input: OpportunitySource): Opportunity | undefined {
  const matches = sourceMatches(jobs, input);
  return matches.length === 1 ? matches[0] : undefined;
}

export function addOpportunity(library: OpportunityLibrary, input: OpportunityInput, now?: string): { library: OpportunityLibrary; job: Opportunity; duplicate: boolean } {
  const job = createOpportunity(input, now);
  const matches = sourceMatches(library.jobs, job);
  if (matches.length === 1) return { library, job: matches[0]!, duplicate: true };
  // A legacy Greenhouse ID lacks a board. Never restore by that ID alone, but
  // keep multiple ambiguous saved rows from being silently duplicated on save.
  const legacyId = job.sourcePlatform.trim().toLowerCase() === "greenhouse" && directBoardRequisition(job)
    ? scopedSourceId({ sourcePlatform: job.sourcePlatform, sourceJobId: job.sourceJobId }) : undefined;
  if (matches.length > 1 || (legacyId && library.jobs.filter(row => scopedSourceId(row) === legacyId).length > 1)) {
    throw new Error("有多条相同来源记录，请在机会库核对岗位编号后再收藏。");
  }
  const result = parseLibrary({ ...library, updatedAt: job.updatedAt, jobs: [job, ...library.jobs] });
  return { library: result, job, duplicate: false };
}

export function updateOpportunity(library: OpportunityLibrary, id: string, patch: OpportunityPatch, now?: string): OpportunityLibrary {
  if (!library.jobs.some((job) => job.id === id)) throw new Error("岗位不存在，请重新载入机会库。");
  const at = currentTime(now);
  const jobs = library.jobs.map(job => {
    if (job.id !== id) return job;
    const careerSourceUrl = patch.sourceUrl !== undefined && patch.sourceUrl !== job.sourceUrl ? (patch.sourceUrl.trim() ? patch.sourceUrl : undefined) : job.careerSourceUrl;
    const changedSource = careerSourceUrl !== job.careerSourceUrl
      || "sourceJobId" in patch && patch.sourceJobId !== job.sourceJobId
      || "sourcePlatform" in patch && patch.sourcePlatform !== job.sourcePlatform;
    const next = parseOpportunity({ ...job, ...patch, careerSourceUrl, officialPostingId: changedSource ? undefined : job.officialPostingId,
      id: job.id, application: job.application, materials: job.materials, jdSnapshots: job.jdSnapshots, decisions: job.decisions, createdAt: job.createdAt, updatedAt: at });
    const nextId = scopedSourceId(next);
    if (nextId && scopedSourceId(job) !== nextId && library.jobs.some(item => item.id !== id && scopedSourceId(item) === nextId)) {
      throw new Error("机会库存在相同来源岗位编号，请先核对重复岗位。");
    }
    return next;
  });
  return parseLibrary({ ...library, jobs, updatedAt: at });
}

function requiredJob(library: OpportunityLibrary, jobId: string): Opportunity {
  const job = library.jobs.find(item => item.id === jobId);
  if (!job) throw Error("岗位不存在，请重新载入机会库。");
  return job;
}

function replaceJob(library: OpportunityLibrary, updated: Opportunity, at: string): OpportunityLibrary {
  const jobs = library.jobs.map(job => job.id === updated.id ? { ...updated, updatedAt: at } : job);
  return parseLibrary({ ...library, updatedAt: at, jobs });
}

/** Keep a reference for timeline joins even when the exact posting is unknown.
 * The UI only labels a version as submitted if an explicit selection or receipt supports it. */
function submissionJd(job: Opportunity, input: PendingSubmissionInput, at: string, pending?: PendingSubmission) {
  const { jdChoice, materialId, estimatedAt } = input;
  const prepared = job.materials.find(row => row.id === materialId)?.preparedJdSnapshotId;
  const sameMaterial = pending && pending.materialId === materialId;
  const context = (jdSnapshotId: string, jdBasis: PendingSubmission["jdBasis"]) => ({
    jdSnapshots: job.jdSnapshots, jdSnapshotId, jdBasis,
  });
  if (typeof jdChoice === "object") return context(jdChoice.snapshotId, "selected");
  if (jdChoice === "current") return { ...captureJd(job, at), jdBasis: "selected" as const };
  if (!jdChoice && sameMaterial && pending.jdBasis !== "material") {
    return context(pending.jdSnapshotId, pending.jdBasis ?? "unknown");
  }
  if (prepared) {
    const snapshot = job.jdSnapshots?.find(item => item.id === prepared);
    const tooLate = snapshot && estimatedAt && laterThanSubmission(snapshot.capturedAt, estimatedAt);
    return context(prepared, jdChoice === "unknown" || tooLate ? "unknown" : "material");
  }
  return { ...captureJd(job, at), jdBasis: "unknown" as const };
}

/** An omitted legacy choice preserves the original decision. An explicit
 * choice must agree with the posting already bound to this operation. */
function assertSamePosting(job: Opportunity, input: PendingSubmissionInput, previous: PendingSubmission | Submission, at: string) {
  if (!input.jdChoice) return;
  // Unknown is a statement about the submission, not a selection of today's JD.
  if (input.jdChoice === "unknown" && (previous.jdBasis ?? "unknown") === "unknown") return;
  const choice = submissionJd(job, input, at);
  if (choice.jdSnapshotId !== previous.jdSnapshotId ||
      (choice.jdBasis === "unknown") !== ((previous.jdBasis ?? "unknown") === "unknown")) {
    throw Error("岗位版本与原记录不一致，请核对投递时的岗位版本。");
  }
}

export function recordSubmissionPending(library: OpportunityLibrary, jobId: string, input: PendingSubmissionInput, now?: string): OpportunityLibrary {
  const job = requiredJob(library, jobId);
  const old = job.application;
  const confirmed = old.applications?.find(row => row.id === input.id);
  if (confirmed) {
    if (confirmed.channel.toLowerCase() !== input.channel.trim().toLowerCase() || confirmed.materialId !== input.materialId) {
      throw Error("同一投递记录的渠道或材料不一致，请核对已有记录。");
    }
    assertSamePosting(job, input, confirmed, currentTime(now));
    return library;
  }
  const pending = old.pendingSubmissions ?? [];
  const previous = pending.find(row => row.id === input.id);
  if (previous) {
    assertSamePosting(job, input, previous, currentTime(now));
    if (previous.channel !== input.channel.trim() || previous.materialId !== input.materialId || previous.estimatedAt !== input.estimatedAt) {
      throw Error("此待核实记录已存在，请核对原时间、渠道和材料。");
    }
    return library;
  }
  const at = currentTime(now);
  const { jdSnapshots, jdSnapshotId, jdBasis } = submissionJd(job, input, at);
  const item: PendingSubmission = { id: input.id, jobId, recordedAt: at, channel: input.channel.trim(),
    ...(input.estimatedAt && { estimatedAt: input.estimatedAt }), jdSnapshotId, jdBasis, ...materialReference(job, input.materialId) };
  return replaceJob(library, { ...job, jdSnapshots, application: { ...old, pendingSubmissions: [...pending, item] } }, at);
}

export function dismissPendingSubmission(library: OpportunityLibrary, jobId: string, id: string, now?: string): OpportunityLibrary {
  const job = requiredJob(library, jobId);
  const pending = job.application.pendingSubmissions ?? [];
  if (!pending.some(row => row.id === id)) return library;
  const application = { ...job.application, pendingSubmissions: pending.filter(row => row.id !== id) };
  return replaceJob(library, { ...job, application }, currentTime(now));
}

/** Confirmation is a single local mutation for both manual entry and a platform receipt. */
export function recordSubmission(library: OpportunityLibrary, jobId: string, input: SubmissionInput, now?: string): OpportunityLibrary {
  return submitApplication(library, requiredJob(library, jobId), input, currentTime(now));
}

function submitApplication(library: OpportunityLibrary, job: Opportunity, input: SubmissionInput, at: string, plan?: DeliveryPlan): OpportunityLibrary {
  if (input.confirmed !== true) throw Error("请先确认已在原站实际提交申请。");
  checkOccurredAt(input.occurredAt, at);
  const old = job.application;
  const submissions = old.applications ?? [];
  const channel = input.channel.trim();
  const sameAction = (row: Submission) => row.channel.toLowerCase() === channel.toLowerCase()
    && Date.parse(row.occurredAt) === Date.parse(input.occurredAt);
  const previous = submissions.find(row => row.id === input.id) ?? submissions.find(sameAction);
  if (previous && (!sameAction(previous) || previous.materialId !== input.materialId
    || (plan && previous.deliveryPlanId && previous.deliveryPlanId !== plan.id))) {
    throw Error("同一投递记录的时间、渠道或材料不一致，请核对已有记录。");
  }
  const pending = old.pendingSubmissions?.find(row => row.id === input.id);
  if (previous) {
    assertSamePosting(job, { ...input, estimatedAt: input.occurredAt }, previous, at);
    if (plan?.jdSnapshotId && previous.jdSnapshotId !== plan.jdSnapshotId) {
      throw Error("岗位版本与投递回执不一致，请核对原记录。");
    }
    if (!pending && !plan) return library;
  }
  const material = job.materials.find(row => row.id === input.materialId);
  const sameFile = !previous && !plan && needsMaterialConfirmation(material, input.occurredAt);
  if (sameFile && input.sameFileConfirmed !== true) throw Error("此材料晚于投递时间，请核对历史材料，确认同一文件或选择版本不详。");
  const { jdSnapshots, jdSnapshotId, jdBasis } = plan?.jdSnapshotId
    ? { jdSnapshots: job.jdSnapshots, jdSnapshotId: plan.jdSnapshotId, jdBasis: "receipt" as const }
    : submissionJd(job, { ...input, estimatedAt: input.occurredAt }, at, pending);
  const record: Submission = previous ?? {
    id: input.id, jobId: job.id, occurredAt: input.occurredAt, recordedAt: at, channel,
    jdSnapshotId, jdBasis, ...materialReference(job, input.materialId),
    ...(sameFile && { sameFileConfirmed: true as const }), ...(plan ? { deliveryPlanId: plan.id } : {}),
  };
  const applications = previous
    ? submissions.map(row => row === previous && plan ? { ...row, deliveryPlanId: plan.id } : row)
    : [...submissions, record];
  const latest = !old.submittedAt || Date.parse(input.occurredAt) >= parseLocalEpoch(old.submittedAt);
  const promote = !previous && ["saved", "evaluating", "preparing"].includes(old.stage);
  const application: OpportunityApplication = {
    ...old, applications,
    ...(pending && { pendingSubmissions: old.pendingSubmissions!.filter(row => row.id !== input.id) }),
    ...(latest && { submittedAt: record.occurredAt, channel: channel || old.channel }),
    ...(promote && { stage: "applied", history: [...old.history, {
      id: crypto.randomUUID(), stage: "applied" as const, changedAt: at, notes: "", jdSnapshotId,
    }] }),
  };
  return replaceJob(library, { ...job, jdSnapshots, application }, at);
}

export function recordInterviewInvitation(library: OpportunityLibrary, jobId: string, input: InterviewInvitationInput, now?: string): OpportunityLibrary {
  return recordInterview(library, jobId, input, false, now);
}

export function recordDirectInterview(library: OpportunityLibrary, jobId: string, input: DirectInterviewInput, now?: string): OpportunityLibrary {
  return recordInterview(library, jobId, { ...input, scheduledAt: undefined, channel: "", summary: "", closePrevious: false }, true, now);
}

/** Preserve the invitation, linked communication and notes under their original round ID. */
export function changeInterviewSchedule(library: OpportunityLibrary, jobId: string, interviewId: string, change: ScheduleChange, now?: string) {
  const job = requiredJob(library, jobId);
  const rounds = job.application.interviews ?? [];
  const original = rounds.find(row => row.id === interviewId);
  if (!original || original.kind === "direct") throw Error("找不到本岗位的原邀约。");
  const at = currentTime(now);
  if (change.action === "cancel" && original.state === "cancelled") return library;
  if (change.action === "complete" && original.state === "completed" && original.completedAt === change.completedAt) return library;
  if (original.state) throw Error("面试已取消或已完成，请核对原轮次。");
  if (change.action === "schedule" && change.scheduledAt === original.scheduledAt && change.timeZone === original.timeZone) return library;
  const entry = {
    action: change.action, recordedAt: at, previousTimeZone: original.timeZone,
    ...(original.scheduledAt && { previousScheduledAt: original.scheduledAt }),
  };
  const next: InterviewInvitation = { ...original, changes: [...original.changes ?? [], entry] };
  if (change.action === "schedule") {
    next.scheduledAt = change.scheduledAt;
    next.timeZone = change.timeZone.trim();
  } else if (change.action === "complete") {
    next.state = "completed";
    next.completedAt = change.completedAt;
  } else {
    next.state = "cancelled";
  }
  const interviews = rounds.map(row => row === original ? next : row);
  return replaceJob(library, { ...job, application: { ...job.application, interviews } }, at);
}

function recordInterview(library: OpportunityLibrary, jobId: string, input: InterviewInvitationInput, direct: boolean, now?: string): OpportunityLibrary {
  if (input.confirmed !== true) throw Error(direct ? "请确认面试已经发生。" : "请确认已实际收到面试邀请。");
  const job = requiredJob(library, jobId);
  const old = job.application;
  const at = currentTime(now);
  checkOccurredAt(input.occurredAt, at);
  const round = input.round.trim();
  if (!round) throw Error("请填写面试轮次。");
  const interviews = old.interviews ?? [];
  const sameInvitation = (item: InterviewInvitation) => (item.kind === "direct") === direct && item.round === round && item.applicationId === input.applicationId
    && Date.parse(item.occurredAt) === Date.parse(input.occurredAt);
  const previous = interviews.find(row => row.id === input.id) ?? interviews.find(sameInvitation);
  if (previous) {
    if (!direct && previous.id === input.id && sameInvitation(previous) && !previous.scheduledAt && input.scheduledAt
      && !previous.state && previous.channel === input.channel.trim() && previous.summary === input.summary.trim()) {
      return changeInterviewSchedule(library, jobId, previous.id, { action: "schedule", scheduledAt: input.scheduledAt, timeZone: input.timeZone }, at);
    }
    if (!sameInvitation(previous) || previous.scheduledAt !== input.scheduledAt || previous.timeZone !== input.timeZone.trim()
      || previous.channel !== input.channel.trim() || previous.summary !== input.summary.trim()) {
      throw Error("此轮面试邀约已记录，请核对原时间和沟通内容。");
    }
    return library;
  }
  if (interviews.some(row => !row.state && row.kind !== "direct" && interviewRoundKey(row) === interviewRoundKey(input))) {
    throw Error("已有这轮邀约，请在原轮次确认时间、改期或标记已面试。另一轮请使用不同名称。");
  }
  const submission = old.applications?.find(row => row.id === input.applicationId);
  if (input.applicationId && !submission) throw Error("对应的投递记录不属于当前岗位。");
  const { jdSnapshots, jdSnapshotId } = submission
    ? { jdSnapshots: job.jdSnapshots, jdSnapshotId: submission.jdSnapshotId } : captureJd(job, at);
  const closePrevious = input.closePrevious === true && !!(old.nextAction || old.nextActionAt);
  const interview: InterviewInvitation = {
    id: input.id, jobId, ...(input.applicationId && { applicationId: input.applicationId }), jdSnapshotId,
    ...(direct ? { kind: "direct" as const } : { communicationId: crypto.randomUUID() }),
    occurredAt: input.occurredAt, recordedAt: at, round, timeZone: input.timeZone.trim(), ...(input.scheduledAt && { scheduledAt: input.scheduledAt }),
    channel: input.channel.trim(), summary: input.summary.trim(),
    ...(closePrevious && { closedFollowup: { text: old.nextAction, ...(old.nextActionAt && { at: old.nextActionAt }) } }),
  };
  const promote = ["saved", "evaluating", "preparing", "applied"].includes(old.stage);
  const application: OpportunityApplication = {
    ...old, interviews: [...interviews, interview],
    communications: direct ? old.communications : [...old.communications, invitationCommunication(interview, old.contactName)],
    ...(closePrevious && { nextAction: "", nextActionAt: undefined }),
    ...(promote && { stage: "interview", history: [...old.history, {
      id: crypto.randomUUID(), stage: "interview" as const, changedAt: at, notes: round, jdSnapshotId,
    }] }),
  };
  return replaceJob(library, { ...job, jdSnapshots, application }, at);
}

export function prepareOpportunityDelivery(library: OpportunityLibrary, id: string, input: DeliveryInput, now = new Date().toISOString()): OpportunityLibrary {
  const job = requiredJob(library, id);
  const deliveryPlans = createDeliveryPlan(job, input, job.deliveryPlans ?? [], now);
  if (input.action !== "application") return replaceJob(library, { ...job, deliveryPlans }, now);
  const { jdSnapshots, jdSnapshotId } = captureJd(job, now);
  deliveryPlans.at(-1)!.jdSnapshotId = jdSnapshotId;
  return replaceJob(library, { ...job, jdSnapshots, deliveryPlans }, now);
}

export function commandOpportunityDelivery(library: OpportunityLibrary, jobId: string, planId: string, command: DeliveryCommand, now = new Date().toISOString()): OpportunityLibrary {
  const job = requiredJob(library, jobId);
  const prior = job.deliveryPlans?.find(plan => plan.id === planId);
  const last = prior?.receipts.at(-1);
  if (command.kind === "receipt" && command.confirmed && last && command.receipt.outcome === last.outcome
    && command.receipt.note.trim() === last.note && command.receipt.basis === last.basis
    && Date.parse(command.receipt.occurredAt) === Date.parse(last.occurredAt)) return library;
  const deliveryPlans = transitionDelivery(job.deliveryPlans ?? [], planId, job, command, now);
  const plan = deliveryPlans.find(item => item.id === planId)!;
  if (plan.action !== "application" || plan.status !== "confirmed") return replaceJob(library, { ...job, deliveryPlans }, now);
  let jdSnapshots = job.jdSnapshots;
  if (!plan.jdSnapshotId) {
    // A legacy handoff may have outlived the original JD. Reconstruct only fields actually frozen then.
    const snapshot = { ...originalDeliveryTarget(plan), id: crypto.randomUUID(), capturedAt: plan.createdAt };
    plan.jdSnapshotId = snapshot.id;
    jdSnapshots = [...jdSnapshots ?? [], snapshot];
  }
  const original = job.materials.find(row => row.id === plan.materialId && row.markdown === plan.materialSnapshot?.markdown);
  const channel = { boss: "BOSS直聘", "51job": "51job", liepin: "猎聘" }[plan.platform];
  return submitApplication(library, { ...job, deliveryPlans, jdSnapshots }, {
    id: "delivery:" + plan.id, confirmed: true, occurredAt: plan.receipts.at(-1)!.occurredAt, channel, materialId: original?.id,
  }, now, plan);
}

export function updateApplication(library: OpportunityLibrary, id: string, patch: { stage: ApplicationStage; notes?: string; nextAction?: string; nextActionAt?: string; channel?: string; contactName?: string; contactDetails?: string }, options: { submittedConfirmed?: boolean; now?: string } = {}): OpportunityLibrary {
  const existing = library.jobs.find((job) => job.id === id);
  if (!existing) throw new Error("岗位不存在，请重新载入机会库。");
  const at = currentTime(options.now);
  const old = existing.application;
  if (patch.stage === "applied" && old.stage !== "applied" && !old.submittedAt && !options.submittedConfirmed) throw new Error("请明确确认已在原网站提交申请，打开链接不会记为已投递。");
  const firstSubmission = patch.stage === "applied" && options.submittedConfirmed === true && !old.submittedAt;
  const capture = old.stage !== patch.stage || firstSubmission ? captureJd(existing, at) : undefined;
  const application: OpportunityApplication = {
    ...old, ...patch,
    submittedAt: firstSubmission ? at : old.submittedAt,
    ...(firstSubmission && capture && { applications: [...old.applications ?? [], {
      id: crypto.randomUUID(), jobId: id, channel: patch.channel ?? old.channel,
      occurredAt: at, recordedAt: at, jdSnapshotId: capture.jdSnapshotId,
    }] }),
    history: old.stage === patch.stage ? old.history : [...old.history, { id: crypto.randomUUID(), stage: patch.stage, changedAt: at, notes: patch.notes ?? "", jdSnapshotId: capture?.jdSnapshotId }],
  };
  return parseLibrary({ ...library, updatedAt: at, jobs: library.jobs.map((job) => job.id === id ? { ...job, application, ...(capture ? { jdSnapshots: capture.jdSnapshots } : {}), updatedAt: at } : job) });
}

/** A saved draft is never a contact event. This entry point requires explicit confirmation of a real interaction. */
export function recordApplicationCommunication(library: OpportunityLibrary, id: string, input: Omit<ApplicationCommunication, "id" | "recordedAt" | keyof EventContext>, options: { occurredConfirmed?: boolean; now?: string } = {}): OpportunityLibrary {
  if (!options.occurredConfirmed) throw new Error("请确认这次沟通已实际发生，待发送的草稿请写入下一步。");
  const job = library.jobs.find((item) => item.id === id);
  if (!job) throw new Error("岗位不存在，请重新载入机会库。");
  const at = currentTime(options.now);
  const occurredAt = date(input.occurredAt, "实际沟通时间")!;
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(occurredAt) || parseLocalEpoch(occurredAt) > parseLocalEpoch(at)) throw new Error("实际沟通时间必须已发生且包含时区；未来计划请写入下一步。");
  // For a backfilled event we only know which JD existed if the saved job
  // already had that version by the interaction time.
  const capture = parseLocalEpoch(job.updatedAt) <= parseLocalEpoch(occurredAt) ? captureJd(job, at) : undefined;
  const communications = [...job.application.communications, { direction: input.direction, method: input.method, contact: input.contact,
    summary: input.summary, occurredAt, id: crypto.randomUUID(), recordedAt: at, jdSnapshotId: capture?.jdSnapshotId }];

  return parseLibrary({ ...library, updatedAt: at, jobs: library.jobs.map((item) => item.id === id ? { ...item, ...(capture ? { jdSnapshots: capture.jdSnapshots } : {}), application: { ...item.application, communications }, updatedAt: at } : item) });
}

/** Saving a recommendation records the actual inputs at that instant; it never performs the proposed action. */
export function captureOpportunityDecision(library: OpportunityLibrary, jobId: string, evidence: OpportunityDecisionEvidence, officialVersion?: OpportunityOfficialVersion, now?: string): OpportunityLibrary {
  const job = library.jobs.find(row => row.id === jobId);
  if (!job || !job.description.trim()) throw new Error("请先保存此机会的岗位正文。");
  const at = currentTime(now);
  const capture = captureJd(job, at);
  const decision = parseDecision({ id: crypto.randomUUID(), policyVersion: 1, jdSnapshotId: capture.jdSnapshotId, jobVersion: careerJobSnapshotVersion(opportunityDecisionCareerJob(job)), status: job.status, createdAt: at, evidence, officialVersion, ...recommendOpportunityAction(evidence, job.status) });
  return parseLibrary({ ...library, updatedAt: at, jobs: library.jobs.map(item => item.id === jobId ? { ...job, jdSnapshots: capture.jdSnapshots, decisions: [...job.decisions ?? [], decision], updatedAt: at } : item) });
}
function confirmedActionReview(job: Opportunity, input: Omit<OpportunityEventReview, "reviewedAt">, at: string, previous?: OpportunityEventReview): OpportunityEventReview {
  const material = job.materials.find(row => row.id === input.materialId);
  if (input.materialId && !material) throw new Error("请选择此岗位保存的简历快照。");
  return parseReview({ ...input, officialVersion: material?.officialVersion ?? (!input.materialId && previous && !previous.materialId ? previous.officialVersion : undefined), outcome: input.outcome ?? "unknown", reviewedAt: at });
}
export function recordOpportunityDecisionAction(library: OpportunityLibrary, jobId: string, decisionId: string, input: Omit<OpportunityEventReview, "reviewedAt">, options: { occurredConfirmed?: boolean; occurredAt?: string; sourceEvent?: OpportunityActionRecord["sourceEvent"]; now?: string } = {}): OpportunityLibrary {
  if (!options.occurredConfirmed) throw new Error("请确认这项行动已实际发生。");
  const job = library.jobs.find(row => row.id === jobId);
  const decision = job?.decisions?.find(row => row.id === decisionId);
  if (!job || !decision) throw new Error("建议不属于此机会。");
  const at = currentTime(options.now);
  const review = confirmedActionReview(job, input, at);
  const sourceEvent = options.sourceEvent;
  const source = sourceEvent?.kind === "stage" ? job.application.history.find(row => row.id === sourceEvent.id) : sourceEvent?.kind === "communication" ? job.application.communications.find(row => row.id === sourceEvent.id) : undefined;
  if (sourceEvent && (!source || source.jdSnapshotId !== decision.jdSnapshotId)) throw new Error("请选择相同岗位版本的实际记录。");
  const occurredAt = source ? ("changedAt" in source ? source.changedAt : source.occurredAt) : currentTime(options.occurredAt ?? at);
  const event: OpportunityActionRecord = { id: crypto.randomUUID(), occurredAt, ...(sourceEvent ? { sourceEvent } : {}), jdSnapshotId: decision.jdSnapshotId, decisionId, review };
  return parseLibrary({ ...library, updatedAt: at, jobs: library.jobs.map(item => item.id === jobId ? { ...job, application: { ...job.application, actions: [...job.application.actions ?? [], event] }, updatedAt: at } : item) });
}
function evaluationRetests(decision: OpportunityDecisionReceipt, event: OpportunityActionRecord): OpportunityRetestRef[] {
  const before = new Set(decision.evidence.independentRetests.map(ref => JSON.stringify([ref.kitId, ref.questionVersion, ref.capabilityId])));
  return latestRetests(event.review.afterEvidence?.independentRetests.filter(ref => ref.completedAt && parseLocalEpoch(ref.completedAt) >= parseLocalEpoch(event.occurredAt) && parseLocalEpoch(ref.completedAt) <= parseLocalEpoch(event.review.reviewedAt) && !before.has(JSON.stringify([ref.kitId, ref.questionVersion, ref.capabilityId]))) ?? []);
}
function projectOpportunityEvaluation(decision: OpportunityDecisionReceipt, event: OpportunityActionRecord, retests = evaluationRetests(decision, event)): OpportunityEvaluationSample {
  const independentRetest = retests.some(ref => ref.result === "missed") ? "missed" : retests.some(ref => ref.result === "recorded") ? "unreviewed" : retests.some(ref => ref.result === "met") ? "met" : "unknown";
  return { schemaVersion: 1, recommendedAction: decision.action, actualAction: event.review.action, outcome: event.review.feedback === "reported" ? event.review.outcome ?? "unknown" : "unknown", corrected: event.review.action !== decision.action, independentRetest };
}
export function recordOpportunityEvaluation(library: OpportunityLibrary, jobId: string, actionId: string, consent: boolean, now?: string): OpportunityLibrary {
  const job = library.jobs.find(row => row.id === jobId);
  const action = job?.application.actions?.find(row => row.id === actionId);
  const decision = job?.decisions?.find(row => row.id === action?.decisionId);
  if (!job || !action || !decision) throw new Error("评审样本仅适用于已确认的同一岗位行动。");
  const at = currentTime(now);
  const actions = job.application.actions!.map(row => row.id === actionId ? { ...row, evaluationSample: consent ? projectOpportunityEvaluation(decision, row) : undefined } : row);
  return parseLibrary({ ...library, updatedAt: at, jobs: library.jobs.map(item => item.id === jobId ? { ...job, application: { ...job.application, actions }, updatedAt: at } : item) });
}
function consentedEvaluationReceipts(library: OpportunityLibrary) {
  const receipts = parseLibrary(library).jobs.flatMap(job => (job.application.actions ?? []).flatMap(action => {
    const decision = job.decisions?.find(row => row.id === action.decisionId);
    return action.evaluationSample && decision ? [{ jobId: job.id, action, decision }] : [];
  })).sort((a, b) => parseLocalEpoch(a.action.review.reviewedAt) - parseLocalEpoch(b.action.review.reviewedAt) || a.action.id.localeCompare(b.action.id));
  const counted = new Set<string>();
  const countedAttempts = new Set<string>();
  const attemptKey = (ref: OpportunityRetestRef) => JSON.stringify([ref.kitId, ref.questionVersion]);
  return receipts.map(({ jobId, action, decision }) => {
    const unique = evaluationRetests(decision, action).filter(ref => !counted.has(ref.sourceVersion) && !countedAttempts.has(attemptKey(ref)));
    for (const ref of unique) { counted.add(ref.sourceVersion); countedAttempts.add(attemptKey(ref)); }
    return { jobId, actionId: action.id, sample: projectOpportunityEvaluation(decision, action, unique) };
  });
}
export function consentedOpportunityEvaluations(library: OpportunityLibrary): OpportunityEvaluationSample[] {
  return consentedEvaluationReceipts(library).map(row => row.sample);
}
export function consentedOpportunityEvaluation(library: OpportunityLibrary, jobId: string, actionId: string): OpportunityEvaluationSample | undefined {
  return consentedEvaluationReceipts(library).find(row => row.jobId === jobId && row.actionId === actionId)?.sample;
}
export function exportOpportunityEvaluations(library: OpportunityLibrary): string {
  return JSON.stringify(consentedOpportunityEvaluations(library), null, 2);
}

export function reviewOpportunityEvent(library: OpportunityLibrary, jobId: string, entryKind: "stage" | "communication" | "action", eventId: string,
  input: Omit<OpportunityEventReview, "reviewedAt">, now?: string): OpportunityLibrary {
  const job = library.jobs.find(item => item.id === jobId);
  if (!job) throw new Error("岗位不存在，请重新载入机会库。");
  const at = currentTime(now);
  if (entryKind === "action") {
    if (!job.application.actions?.some(row => row.id === eventId)) throw new Error("事件不属于此岗位。");
    const actions = job.application.actions.map(row => {
      if (row.id !== eventId) return row;
      const review = confirmedActionReview(job, input, at, row.review);
      // Editing invalidates previously granted consent for the changed sample.
      return { ...row, review, previousReviews: [...row.previousReviews ?? [], row.review], evaluationSample: undefined };
    });
    return parseLibrary({ ...library, updatedAt: at, jobs: library.jobs.map(item => item.id === jobId ? { ...job, application: { ...job.application, actions }, updatedAt: at } : item) });
  }
  const review = parseReview({ action: input.action, reason: input.reason, feedback: input.feedback, observation: input.observation, materialId: input.materialId, reviewedAt: at });
  if (review.materialId && !job.materials.some(row => row.id === review.materialId)) throw new Error("请选择此岗位保存的简历快照。");
  const key = entryKind === "stage" ? "history" : "communications";
  if (!job.application[key].some(row => row.id === eventId)) throw new Error("事件不属于此岗位。");
  const entries = job.application[key].map(row => row.id === eventId ? { ...row, review } : row);
  return parseLibrary({ ...library, updatedAt: at, jobs: library.jobs.map(item => item.id === jobId ?
    { ...job, application: { ...job.application, [key]: entries }, updatedAt: at } : item) });
}

export function deleteApplicationCommunication(library: OpportunityLibrary, id: string, communicationId: string, now?: string): OpportunityLibrary {
  const job = library.jobs.find((item) => item.id === id);
  if (!job?.application.communications.some((item) => item.id === communicationId)) throw new Error("沟通记录不存在，请重新载入机会库。");
  if (job.application.interviews?.some(item => item.communicationId === communicationId)) throw Error("此沟通记录对应已登记的面试邀约，不能单独删除。");
  const at = currentTime(now);
  const actions = job.application.actions?.map(action => {
    const unlinkFeedback = (review: OpportunityEventReview) => review.feedbackCommunicationId === communicationId ? { ...review, feedbackCommunicationId: undefined } : review;
    return { ...action, review: unlinkFeedback(action.review), ...(action.previousReviews ? { previousReviews: action.previousReviews.map(unlinkFeedback) } : {}), ...(action.sourceEvent?.kind === "communication" && action.sourceEvent.id === communicationId ? { sourceEvent: undefined } : {}) };
  });
  return parseLibrary({ ...library, updatedAt: at, jobs: library.jobs.map((item) => item.id === id ? { ...item, application: { ...item.application, ...(actions ? { actions } : {}), communications: item.application.communications.filter((entry) => entry.id !== communicationId) }, updatedAt: at } : item) });
}

export function setOpportunityStarred(library: OpportunityLibrary, id: string, starred: boolean, now?: string): OpportunityLibrary {
  const job = library.jobs.find(item => item.id === id);
  if (!job) throw new Error("岗位不存在，请重新载入机会库。");
  if (starred === !job.unstarredAt) return library;
  const at = currentTime(now);
  return updateOpportunity(library, id, { unstarredAt: starred ? undefined : at }, at);
}

export function deleteOpportunity(library: OpportunityLibrary, id: string, now?: string): OpportunityLibrary {
  if (hasInterviewNotesForJob(id)) throw Error("本岗位还有面试复盘，请在原文档中先处理笔记，或选择取消收藏。");
  return parseLibrary({ ...library, updatedAt: currentTime(now), jobs: library.jobs.filter((job) => job.id !== id) });
}

/** This copies the selected resume text only; the live resume is never referenced. */
export function recordOpportunityMaterial(library: OpportunityLibrary, id: string, input: Omit<OpportunityMaterial, "id" | "createdAt">, now?: string): OpportunityLibrary {
  const job = library.jobs.find((item) => item.id === id);
  if (!job) throw new Error("岗位不存在，请重新载入机会库。");
  const at = currentTime(now);
  const { jdSnapshots, jdSnapshotId } = input.preparedJdSnapshotId !== undefined
    ? { jdSnapshots: job.jdSnapshots, jdSnapshotId: input.preparedJdSnapshotId } : captureJd(job, at);
  const material = { ...input, id: crypto.randomUUID(), createdAt: at, preparedJdSnapshotId: jdSnapshotId };
  return replaceJob(library, { ...job, jdSnapshots, materials: [...job.materials, material] }, at);
}

export function deleteOpportunityMaterial(library: OpportunityLibrary, id: string, materialId: string, now?: string): OpportunityLibrary {
  const job = library.jobs.find((item) => item.id === id);
  if (!job) throw new Error("岗位不存在，请重新载入机会库。");
  if (!job.materials.some((item) => item.id === materialId)) throw new Error("材料快照不存在，请重新载入机会库。");
  if ([...job.application.applications ?? [], ...job.application.pendingSubmissions ?? []].some(item => item.materialId === materialId)
    || job.deliveryPlans?.some(plan => plan.materialId === materialId && plan.action === "application" && ["handed_off", "outcome_unknown"].includes(plan.status))) {
    throw Error("此材料已关联实际申请或待核实的投递，请保留原始快照。");
  }
  const at = currentTime(now);
  // An explicit deletion removes the link as well, keeping the rest of the review.
  function unlink<T extends EventContext>(event: T): T {
    if (event.review?.materialId !== materialId) return event;
    const review = { ...event.review };
    delete review.materialId;
    return { ...event, review };
  }
  const application = { ...job.application, history: job.application.history.map(unlink), communications: job.application.communications.map(unlink),
    ...(job.application.actions ? { actions: job.application.actions.map(row => ({ ...unlink(row), ...(row.previousReviews ? { previousReviews: row.previousReviews.map(review => unlink({ review }).review!) } : {}) })) } : {}) };
  return parseLibrary({ ...library, updatedAt: at, jobs: library.jobs.map((item) => item.id === id ?
    { ...item, application, materials: item.materials.filter((material) => material.id !== materialId), updatedAt: at } : item) });
}

export function queryOpportunities(library: OpportunityLibrary, filters: OpportunityFilters = {}): Opportunity[] {
  const search = filters.search?.trim().toLocaleLowerCase();
  return library.jobs.filter((job) => {
    if (filters.bookmark === "starred" && job.unstarredAt) return false;
    if (filters.bookmark === "unstarred" && !job.unstarredAt) return false;
    if (filters.market && filters.market !== "all" && job.market !== filters.market) return false;
    if (filters.stage && filters.stage !== "all" && job.application.stage !== filters.stage) return false;
    if (filters.status && filters.status !== "all" && job.status !== filters.status) return false;
    if (filters.workMode && filters.workMode !== "all" && job.workMode !== filters.workMode) return false;
    if (filters.employmentType && filters.employmentType !== "all" && job.employmentType !== filters.employmentType) return false;
    if (filters.sourcePlatform && job.sourcePlatform !== filters.sourcePlatform) return false;
    if (filters.country && job.location.country !== filters.country) return false;
    if (filters.region && job.location.region !== filters.region) return false;
    if (filters.city && job.location.city !== filters.city) return false;
    return !search || [job.company, job.title, job.description, job.location.country, job.location.region, job.location.city, job.sourcePlatform, job.salaryText, job.application.notes, job.application.nextAction, job.application.channel, job.application.contactName, job.application.contactDetails, ...job.application.communications.flatMap((entry) => [entry.contact, entry.summary])].some((value) => value.toLocaleLowerCase().includes(search));
  });
}

export function summarizeOpportunities(jobs: Opportunity[]): { total: number; companies: number; markets: Record<OpportunityMarket, number>; statuses: Record<OpportunityStatus, number>; stages: Record<ApplicationStage, number> } {
  const markets: Record<OpportunityMarket, number> = { domestic: 0, overseas: 0, unknown: 0 };
  const statuses: Record<OpportunityStatus, number> = { open: 0, closed: 0, unknown: 0 };
  const stages: Record<ApplicationStage, number> = { saved: 0, evaluating: 0, preparing: 0, applied: 0, interview: 0, offer: 0, rejected: 0, withdrawn: 0 };
  for (const job of jobs) { markets[job.market] += 1; statuses[job.status] += 1; stages[job.application.stage] += 1; }
  return { total: jobs.length, companies: new Set(jobs.map((job) => job.company.trim().toLocaleLowerCase())).size, markets, statuses, stages };
}

export function exportOpportunityJson(library: OpportunityLibrary): string {
  const result = JSON.stringify(parseLibrary(library), null, 2);
  if (new TextEncoder().encode(result).length > MAX_JSON_BYTES) throw new Error("机会库超过 4 MB 备份上限，请减少超长 JD 或分批整理。");
  return result;
}

export function importOpportunityJson(raw: string): OpportunityLibrary {
  if (new TextEncoder().encode(raw).length > MAX_JSON_BYTES) throw new Error("机会库文件超过 4 MB 上限。");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("机会库 JSON 无法解析，请保留原文件检查。"); }
  return parseLibrary(parsed);
}

/** Existing records win; importing a backup never rewrites the application timeline. */
export function mergeOpportunityLibraries(current: OpportunityLibrary, incoming: OpportunityLibrary, now?: string): { library: OpportunityLibrary; added: number; duplicates: number } {
  const clean = parseLibrary(incoming);
  const jobs = [...current.jobs];
  const ids = new Set(jobs.map((job) => job.id));
  let added = 0;
  let duplicates = 0;
  for (const job of clean.jobs) {
    if (ids.has(job.id) || sourceMatches(current.jobs, job).length) { duplicates += 1; continue; }
    jobs.push(job); ids.add(job.id); added += 1;
  }
  return { library: parseLibrary({ ...current, jobs, updatedAt: currentTime(now) }), added, duplicates };
}

function csvCell(value: string): string {
  // Spreadsheet programs interpret formula prefixes after whitespace/control chars.
  let prefix = 0;
  while (prefix < value.length && (value.charCodeAt(prefix) <= 32 || !value[prefix]!.trim())) prefix += 1;
  const safe = "=+@-".includes(value[prefix] ?? "_") || ["\t", "\r", "\n"].some((char) => value.startsWith(char)) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function exportOpportunitiesCsv(jobs: Opportunity[]): string {
  const headers = ["岗位编号", "公司", "职位", "市场", "国家/地区", "省/州", "城市", "工作方式", "远程允许地区", "薪资原文", "招聘类型", "岗位状态", "投递阶段", "来源平台", "发布主体", "详情来源", "申请链接", "发现渠道", "来源岗位编号", "来源发布时间原文", "来源发布时间", "平台更新时间", "首次发现时间", "采集时间", "最近核验时间", "最近核验方式", "确认提交时间", "下一步", "下一步时间", "备注", "JD正文", "材料快照", "申请截止原文", "明确截止日期", "申请渠道", "联系人", "联系方式", "实际沟通记录JSON", "收藏状态", "取消收藏时间"];
  const rows = jobs.map((job) => [job.id, job.company, job.title, job.market, job.location.country, job.location.region, job.location.city, job.workMode, job.remoteEligibleRegions.join("；"), job.salaryText, job.employmentType, job.status, job.application.stage, job.sourcePlatform, job.publisherType, job.sourceUrl, job.applicationUrl, job.discoveryUrl, job.sourceJobId ?? "", job.sourcePublishedText ?? "", job.sourcePublishedAt ?? "", job.sourceUpdatedAt ?? "", job.firstDiscoveredAt, job.collectedAt, job.lastVerifiedAt ?? "", job.lastVerificationMethod ?? "unknown", job.application.submittedAt ?? "", job.application.nextAction, job.application.nextActionAt ?? "", job.application.notes, job.description, (job.materials ?? []).map((material) => `${material.resumeName} (${material.locale}, ${material.createdAt})`).join("；"), job.applicationDeadlineText ?? "", job.applicationDeadlineDate ?? "", job.application.channel, job.application.contactName, job.application.contactDetails, JSON.stringify(job.application.communications), job.unstarredAt ? "已取消收藏" : "已收藏", job.unstarredAt ?? ""]);
  return `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
}
