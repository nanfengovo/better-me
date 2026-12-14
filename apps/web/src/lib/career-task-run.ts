import { taskAgUiInterruptId, type CareerRuntimeBinding, type CareerTask } from "@better-me/agent-contracts";
import type { CareerRunInput, CareerTaskClient } from "../services/career-task-client";

export type LocalPlanGrant = { id: string; runtime: string; source: string; budget: string };
type RunTarget = Pick<CareerTask, "id" | "status" | "revision">;
type RunTask = RunTarget & Pick<CareerTask, "ownerId" | "runtimeBinding" | "budget" | "sharedWorkspace" |
  "localModelDigest" | "workflow" | "archivedAt" | "sourceHistoryRevoked"> & { writingPlan?: { hash: string } };

type RunScope = {
  task?: RunTask;
  ownerId?: string;
  binding?: CareerRuntimeBinding;
  selectedRuntime: string;
  runtimeReady: boolean;
  sourceSignature: string;
  sourceMatches: boolean;
  localSetup: boolean;
  verified?: { runtime: string; digest: string };
  grant: LocalPlanGrant | null;
  consent: boolean;
  uncertain: boolean;
};

/** UI eligibility only. The Host independently verifies the live binding and source. */
export function careerRunAccess(scope: RunScope) {
  const { task, binding, verified, grant, selectedRuntime } = scope;
  const runtimeMatches = !task || (!!binding && binding.id === task.runtimeBinding.id &&
    binding.location === task.runtimeBinding.location && binding.label === task.runtimeBinding.label);
  const verifiedDigest = binding?.location === "local" && verified?.runtime === selectedRuntime
    ? verified.digest : undefined;
  const localModelDigest = !task && scope.localSetup ? verifiedDigest : undefined;
  const localStart = !!localModelDigest;
  const localAnswer = task?.status === "awaiting_answer" && !!task.writingPlan && !!task.workflow &&
    !task.sharedWorkspace && !!verifiedDigest && task.localModelDigest === verifiedDigest &&
    grant?.id === task.id && grant.runtime === selectedRuntime && grant.budget === JSON.stringify(task.budget) &&
    grant.source === scope.sourceSignature && scope.sourceMatches;
  const allowed = !!scope.ownerId && !scope.uncertain && !!binding && scope.runtimeReady && runtimeMatches &&
    (!task || (scope.ownerId === task.ownerId && scope.sourceMatches && !task.archivedAt && !task.sourceHistoryRevoked)) &&
    (localStart || localAnswer || scope.consent);
  return { allowed, runtimeMatches, localStart, localModelDigest, localAnswer };
}

/** Only a newly acknowledged ready task may run without an earlier task snapshot. */
export function careerRunCommand(
  current: RunTarget,
  reviewed: RunTarget | undefined,
  request: Omit<CareerRunInput, "expectedRevision" | "consent">,
): Parameters<CareerTaskClient["run"]> {
  if (reviewed ? (reviewed.id !== current.id || reviewed.revision !== current.revision || reviewed.status !== current.status)
    : current.status !== "ready") throw Error("任务状态已变化，请重新核对。");
  const { answer, interruptId, ...destination } = request;
  const input: CareerRunInput = { ...destination, expectedRevision: current.revision, consent: true };
  switch (current.status) {
    case "ready": return [current.id, "start", input];
    case "awaiting_answer":
      if (!answer?.trim()) throw Error("请先填写对这一个问题的回答。");
      return [current.id, "answer", { ...input, answer: answer.trim(),
        ...(interruptId === taskAgUiInterruptId(current) ? { interruptId } : {}) }];
    case "paused":
    case "interrupted":
    case "failed":
    case "budget_exhausted":
      return [current.id, "resume", input];
    default: throw Error("当前任务状态不允许继续执行。");
  }
}
