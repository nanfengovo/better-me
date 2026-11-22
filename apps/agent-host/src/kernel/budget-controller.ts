import type { AgentTask, CareerTaskBudget, CareerTaskEvidence } from "@better-me/agent-contracts";

type Usage = AgentTask["usage"];
export type ClosingReservation = { modelCalls: number; toolCalls: number };

/** Reservations are derived from the existing task journal, not a second usage counter. */
export function protectedBudget(tasks: Iterable<AgentTask>, exceptId: string): ClosingReservation {
  const result = { modelCalls: 0, toolCalls: 0 };
  for (const task of tasks) {
    if (task.id === exceptId || task.kind !== "project_understanding" || !["running", "awaiting_review"].includes(task.status)) continue;
    const reserve = task.project.checkpoint?.closingReserve;
    if (!reserve) continue;
    result.modelCalls += task.status === "running" ? reserve.modelCalls : 0;
    result.toolCalls += reserve.toolCalls;
  }
  return result;
}

export function availableBudget(budget: CareerTaskBudget, usage: Usage, other: ClosingReservation = { modelCalls: 0, toolCalls: 0 }): Usage {
  return { modelCalls: Math.max(0, budget.maxModelCalls - usage.modelCalls - other.modelCalls),
    toolCalls: Math.max(0, budget.maxToolCalls - usage.toolCalls - other.toolCalls), activeMs: Math.max(0, budget.maxActiveMs - usage.activeMs) };
}

/** A source version is revalidated once, even when multiple passages cite it. */
export function careerSourceVersions(evidence: CareerTaskEvidence[]): number {
  return new Set(evidence.filter(item => item.sourceId.startsWith("dir:")).map(item => JSON.stringify([item.sourceId, item.path, item.hash]))).size;
}

/** The ordinary career loop needs a future MODEL decision after investigation.
 * A tool choice is not a final deliverable. Keep its actual cost separate from
 * the minimum capacity needed to revalidate sources and finish next time. */
export function careerClosingPlan(remaining: Usage, sourceVersions: number) {
  return { requiredTools: sourceVersions, canFinishNext: remaining.modelCalls >= 1 && remaining.toolCalls >= sourceVersions && remaining.activeMs > 0,
    closingOnly: remaining.modelCalls === 0 || remaining.toolCalls <= sourceVersions || remaining.activeMs <= 0 };
}

export function careerToolAllowance(remaining: Usage, sourceVersions: number, cost: ClosingReservation, newSourceVersions = 0) {
  return remaining.activeMs > 0 && remaining.modelCalls >= cost.modelCalls + 1 && remaining.toolCalls >= cost.toolCalls + sourceVersions + newSourceVersions;
}

/** The current source policy rereads every distinct active file before model send
 * and again before human confirmation. Neither check is free. */
export function projectClosingPlan(available: Usage, fileVersions: number, forceSynthesis: boolean, modelMs?: number) {
  const requiredTools = fileVersions;
  const canSummarize = available.modelCalls >= 1 && available.toolCalls >= requiredTools && available.activeMs > 0;
  const synthesize = forceSynthesis || available.modelCalls <= 1 || available.toolCalls < 3 * fileVersions + 1
    || modelMs !== undefined && available.activeMs < modelMs * 2;
  const reserve: ClosingReservation = { modelCalls: Math.min(available.modelCalls, synthesize ? 1 : 2), toolCalls: Math.min(available.toolCalls, (synthesize ? 2 : 3) * fileVersions) };
  return { canSummarize, synthesize, reserve, requiredTools, confirmationTools: fileVersions };
}

/** Admit one member of a batch against worst-case new file versions. Search is
 * bounded by the broker to the returned number of distinct files; never count
 * an unbounded result as affordable on the basis of a model estimate. */
export function projectReadAllowance(available: Usage, fileVersions: number, operation: "list" | "search" | "read" | "read_evidence", conversation: boolean) {
  const room = Math.floor((available.toolCalls - 1) / 2) - fileVersions;
  const newFiles = conversation || operation === "list" || operation === "read_evidence" ? 0 : operation === "search" ? Math.min(20, Math.max(0, room)) : 1;
  const allowed = available.modelCalls >= 1 && available.activeMs > 0 && room >= newFiles && (operation !== "search" || conversation || newFiles > 0);
  return { allowed, maxEvidenceFiles: operation === "search" && !conversation ? newFiles : undefined,
    reserve: { modelCalls: 1, toolCalls: 2 * (fileVersions + newFiles) } };
}
