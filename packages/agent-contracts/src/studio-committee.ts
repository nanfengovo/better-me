import { z } from "zod";
import type { StudioCommitteeTask } from "./agent-task.js";
import type { StudioOperation } from "./career-studio.js";

export const StudioCommitteeWordingCheckSchema = z.object({
  contextId: z.string().min(1).max(300),
  workspaceKey: z.string().min(1).max(300),
  resumeId: z.string().min(1).max(300),
  sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  snapshotFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  claimId: z.string().min(1).max(300),
  claimHash: z.string().regex(/^[a-f0-9]{64}$/),
  originalText: z.string().min(1).max(8000),
  proposedText: z.string().min(1).max(8000),
  consent: z.literal(true),
}).strict();
export type StudioCommitteeWordingCheck = z.infer<typeof StudioCommitteeWordingCheckSchema>;

/** A read-only view, never a second execution record or adoption authority. */
export function studioCommitteeOperation(task: StudioCommitteeTask): StudioOperation {
  const status: StudioOperation["status"] = task.status === "running" || task.status === "ready" ? "running"
    : task.status === "completed" && task.result?.status === "completed" ? "completed"
    : task.status === "revoked" ? "cancelled" : task.status === "interrupted" ? "interrupted" : task.status === "failed" ? "failed" : "partial";
  return { id: task.id, contextId: task.request.contextId, kind: "committee", inputHash: task.sourceFingerprint, status,
    taskStatus: task.status, startedAt: task.createdAt, updatedAt: task.updatedAt,
    ...(task.result ? { output: task.result } : {}), ...(task.error ? { errorCode: task.error } : {}),
    ...(task.budgetRequirement ? { budgetRequirement: task.budgetRequirement } : {}),
    usage: { modelCalls: task.usage.modelCalls, toolCalls: task.usage.toolCalls, elapsedMs: task.usage.activeMs } };
}
