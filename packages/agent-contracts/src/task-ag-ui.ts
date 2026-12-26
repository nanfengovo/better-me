import { z } from "zod";
import { CareerTaskEventSchema, CareerTaskStatusSchema, type CareerTaskEvent } from "./career-task.js";
import { conversationActivities, conversationStopReason, ConversationActivitiesSchema } from "./agent-execution-stream.js";
import type { FreeChatTask } from "./agent-task.js";
import { committedReplyManifest, matchesCommittedReplyManifest, ReplyPresentationReceiptSchema } from "./reply-presentation-runtime.js";
export * from "./reply-presentation-runtime.js";

export const TaskAgUiProjectionSchema = z.object({
  taskId: z.string(),
  status: CareerTaskStatusSchema,
  revision: z.number().int().positive(),
  usage: z.object({ modelCalls: z.number().int().nonnegative(), toolCalls: z.number().int().nonnegative(), activeMs: z.number().nonnegative() }),
  cursor: z.number().int().nonnegative(),
  presentation: ReplyPresentationReceiptSchema.optional(),
  action: z.enum(["answer", "review", "resume"]).nullable(),
  chatStage: z.enum(["accepted", "resumed", "generating", "validating", "skills", "retry", "stopped", "ready"]).optional(),
  chatActivity: ConversationActivitiesSchema.optional(),
  resumeShare: z.object({ messageId: z.string().min(1) }).strict().optional(),
  clarification: z.object({
    messageId: z.string().min(1),
    questionCount: z.number().int().min(1).max(5),
  }).strict().optional(),
  phoneCollection: z.object({
    scanned: z.number().int().nonnegative(),
    matched: z.number().int().nonnegative(),
    reviewable: z.number().int().nonnegative(),
    waitingForLock: z.literal(true).optional(),
  }).strict().optional(),
}).strict();

export type TaskAgUiProjection = z.infer<typeof TaskAgUiProjectionSchema>;

/** Transport receipts contain measurements, never prompts, filenames or source identifiers. */
export const TaskAgUiProgressSchema = CareerTaskEventSchema.pick({
  sequence: true, at: true, kind: true, trace: true,
}).extend({ taskId: z.string().min(1) }).strict();
export type TaskAgUiProgress = z.infer<typeof TaskAgUiProgressSchema>;

export function projectTaskProgress(taskId: string, event: CareerTaskEvent): TaskAgUiProgress {
  const { sequence, at, kind, trace } = event;
  if (!trace) return TaskAgUiProgressSchema.parse({ taskId, sequence, at, kind });
  const { digest: _digest, memory: _memory, compaction: _compaction, sourceIds: _sourceIds, publicTool: _publicTool, context, ...measurements } = trace;
  const safeTrace = {
    ...measurements,
    context: context && { ...context, parts: context.parts.map(part => ({ ...part, sourceIds: [] })) },
  };
  return TaskAgUiProgressSchema.parse({ taskId, sequence, at, kind, trace: safeTrace });
}

export function freeChatAgUiProjection(task: FreeChatTask): TaskAgUiProjection {
  const activity = conversationActivities(task.events);
  const last = activity.at(-1);
  if (last?.stage === "stopped" && !last.reason) last.reason = conversationStopReason(task.error);
  // Stream the reference only. Questions and answers stay in the owner's task.
  const reply = task.status === "awaiting_answer" && !task.responseContract ? task.reply : undefined;
  const bundle = reply?.actions?.find(card => card.type === "clarification_bundle");
  // An open conversation can accept another message without interrupting the user.
  const resumeShare = reply?.actions?.some(card => card.type === "resume_share_request");
  const action = bundle || resumeShare ? "answer"
    : ["paused", "interrupted", "budget_exhausted"].includes(task.status) ? "resume" : null;
  const cursor = task.events.at(-1)?.sequence ?? 0;
  // Never confirm a preview or mismatched copy by message ID alone. The
  // durable conversation must contain exactly one assistant record of the same
  // document, including accepted blocks/order and partial failure metadata.
  const records = reply ? task.conversation.messages.filter(message => message.id === reply.id) : [];
  const manifest = reply && (reply.blocks?.length || reply.documentOrder?.length || reply.documentFailure) && records.length === 1
    ? committedReplyManifest(task.id, task.turn, reply) : undefined;
  const candidate = manifest && reply ? ReplyPresentationReceiptSchema.safeParse({
    version: 1, phase: "committed", replyId: reply.id, documentRevision: task.turn, sequence: cursor,
    blockCount: reply.blocks?.length ?? 0, manifest,
    ...(reply.documentFailure || reply.meta?.completeness === "partial" ? { partial: true } : {}),
  }) : undefined;
  const presentation = candidate?.success && matchesCommittedReplyManifest(candidate.data, task.id, task.turn, records[0]!)
    ? candidate : undefined;
  return {
    taskId: task.id, status: task.status, revision: task.revision, usage: task.usage,
    ...(presentation?.success ? { presentation: presentation.data } : {}),
    cursor: task.events.at(-1)?.sequence ?? 0, action, chatActivity: activity,
    chatStage: task.status === "awaiting_answer" ? "ready" : last?.stage,
    ...(reply && resumeShare ? { resumeShare: { messageId: reply.id } } : {}),
    ...(reply && bundle ? { clarification: { messageId: reply.id, questionCount: bundle.questions.length } } : {}),
  };
}

export function taskAgUiInterruptId(task: { id: string; revision: number; status: string }): string {
  return `${task.id}:${task.revision}:${task.status}`;
}

type PhoneCollectionJob = { review?: { status: "matched" | "pending" | "excluded" } };

export function projectPhoneCollectionAgUi(session: {
  sessionId: string;
  status: "idle" | "running" | "paused_for_human" | "completed" | "stopped" | "failed" | "error";
  criteriaVersion?: number;
  pauseReason?: string | null;
  jobs: readonly PhoneCollectionJob[];
  reviewedJobs?: readonly PhoneCollectionJob[];
}): TaskAgUiProjection {
  const candidates = session.reviewedJobs ?? session.jobs;
  const reviewable = candidates.reduce((count, job) => count + Number(job.review?.status !== "excluded"), 0);
  let status: TaskAgUiProjection["status"] = "completed";
  let action: TaskAgUiProjection["action"] = null;
  if (session.status === "running") status = "running";
  else if (session.status === "paused_for_human") {
    status = "interrupted";
    action = "resume";
  } else if (session.status === "failed" || session.status === "error") {
    status = "failed";
    if (reviewable > 0) action = "review";
  } else if (reviewable > 0 && (session.status === "completed" || session.status === "stopped")) {
    status = "awaiting_review";
    action = "review";
  }
  return {
    taskId: session.sessionId,
    status,
    revision: session.criteriaVersion ?? 1,
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
    cursor: 0,
    action,
    phoneCollection: {
      scanned: candidates.length, matched: session.jobs.length, reviewable,
      ...(session.pauseReason === "device_locked" ? { waitingForLock: true as const } : {}),
    },
  };
}
