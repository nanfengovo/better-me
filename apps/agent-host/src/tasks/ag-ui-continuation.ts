import { z } from "zod";
import {
  AgentTaskRunSchema, AntigravityRuntimeSchema, ChatGptRuntimeSchema, NativeRuntimeSchema, NativeLocalRuntimeSchema,
  freeChatAgUiProjection, taskAgUiInterruptId, InteractiveUiModeSchema, type AgentTask,
} from "@better-me/agent-contracts";
import { ModelSettingsSchema } from "../model.js";
import { CareerTaskError } from "./evidence.js";

const runtimeSchema=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("model"),modelSettings:ModelSettingsSchema}).strict(),
  NativeRuntimeSchema,NativeLocalRuntimeSchema,
  z.object({kind:z.literal("unified"),expectedRevision:z.number().int().nonnegative()}).strict(),ChatGptRuntimeSchema,
  AntigravityRuntimeSchema,
]);
export const runSchema=AgentTaskRunSchema.extend({runtime:runtimeSchema}).strict();
const agUiContinueSchema = z.object({
  threadId: z.string(),
  runId: z.uuid(),
  protocolVersion: z.literal("1.0").optional(),
  messages: z.array(z.unknown()).max(500),
  resume: z.tuple([z.object({
    interruptId: z.string().max(150),
    status: z.literal("resolved"),
    payload: z.union([
      z.string().trim().min(1).max(12000),
      z.object({
        type: z.enum(["clarification_answer", "resume_share_answer"]),
        replyId: z.string().min(1),
        message: z.object({
          id: z.string().min(1), role: z.literal("user"), content: z.string().min(1),
          createdAt: z.string().optional(),
          // Composer presentation preference is not permission, evidence, or an action.
          uiMode: InteractiveUiModeSchema.optional(),
          adaptiveUi: z.literal(true).optional(),
        }).strict(),
      }).strict(),
    ]),
  }).strict()]),
  forwardedProps: runSchema.omit({ answer: true, projectTurn: true, message: true }),
}).strict();

type Continuation = z.output<typeof agUiContinueSchema>["resume"][0];

export function parseAgUiContinuation(id: string, body: unknown) {
  const input = agUiContinueSchema.parse(body);
  if (input.threadId !== id) throw new CareerTaskError("task_route_not_found", 404);
  const [resume] = input.resume;
  const { payload } = resume;
  if (typeof payload !== "string" && payload.type === "resume_share_answer") {
    const context = input.forwardedProps.contextUpdate;
    // Explicit null declines. An answer string alone must never authorize a résumé.
    if (context !== null && !context?.resumeEditContext && !context?.resumeSummary) {
      throw new CareerTaskError("invalid_task_request", 400);
    }
  }
  const command = runSchema.parse({
    ...input.forwardedProps,
    ...(typeof payload === "string" ? { answer: payload } : { message: payload.message }),
  });
  return { runId: input.runId, resume, command };
}

export function verifyAgUiContinuation(task: AgentTask, resume: Continuation) {
  if (task.status !== "awaiting_answer" || taskAgUiInterruptId(task) !== resume.interruptId) {
    throw new CareerTaskError("task_revision_conflict");
  }
  const { payload } = resume;
  if (typeof payload === "string") {
    if (task.kind === "free_chat") throw new CareerTaskError("task_revision_conflict");
    return;
  }
  if (task.kind !== "free_chat") throw new CareerTaskError("task_revision_conflict");
  const state = freeChatAgUiProjection(task);
  const pending = payload.type === "resume_share_answer" ? state.resumeShare : state.clarification;
  if (pending?.messageId !== payload.replyId) throw new CareerTaskError("task_revision_conflict");
}
