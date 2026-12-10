import { z } from "zod";
import { CareerTaskStatusSchema } from "./career-task.js";

export const TaskAgUiProjectionSchema = z.object({
  taskId: z.string(),
  status: CareerTaskStatusSchema,
  revision: z.number().int().positive(),
  usage: z.object({ modelCalls: z.number().int().nonnegative(), toolCalls: z.number().int().nonnegative(), activeMs: z.number().nonnegative() }),
  cursor: z.number().int().nonnegative(),
  action: z.enum(["answer", "review", "resume"]).nullable(),
}).strict();

export type TaskAgUiProjection = z.infer<typeof TaskAgUiProjectionSchema>;

export function taskAgUiInterruptId(task: { id: string; revision: number; status: string }): string {
  return `${task.id}:${task.revision}:${task.status}`;
}
