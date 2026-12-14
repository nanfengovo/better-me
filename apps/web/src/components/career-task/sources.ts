import { type TaskMemoryReference } from "@better-me/agent-contracts";
import { type CareerTask } from "@better-me/agent-contracts";
import { type UiTranslator } from "../../lib/ui-preferences";
import { type CareerJobRequest } from "../../lib/career-task-session";
export const JD_LIMIT = 64_000;
export function jdIssue(description: string, t: UiTranslator) {
  if (!description.trim()) return t("缺少岗位原文，请补充 JD。", "Add the missing job description.");
  if (description.length > JD_LIMIT)
    return t(
      `岗位原文共 ${description.length} 字。请选取最多 64,000 字的岗位职责和要求。`,
      `This description has ${description.length} characters. Select up to 64,000 characters of responsibilities and requirements.`,
    );
}

type ResumeSource = {
  sourceResumeId?: string;
  sourceFingerprint?: string;
};
type TaskSource = Pick<CareerTask, "job" | "resume">;

export function matchesTaskSource(task: TaskSource, source: ResumeSource, job?: CareerJobRequest | null) {
  return (
    !!job &&
    task.resume.id === source.sourceResumeId &&
    task.resume.sourceFingerprint === source.sourceFingerprint &&
    task.job.id === job.id &&
    task.job.version === job.version &&
    task.job.title === job.title &&
    task.job.company === (job.company ?? "") &&
    task.job.description === job.description
  );
}

/** Shared review can read its bound source without mounting the local resume. */
export function taskSourceScope(task: CareerTask | undefined, source: ResumeSource, job?: CareerJobRequest | null) {
  const localSourceMatches = !!task && matchesTaskSource(task, source, job);
  return {
    localSourceMatches,
    sourceMatches: !task?.sourceHistoryRevoked && (localSourceMatches || task?.sharedWorkspace === true),
    sourceSignature: JSON.stringify([
      source.sourceResumeId,
      source.sourceFingerprint,
      job?.id,
      job?.version,
      job?.title,
      job?.company,
      job?.description,
    ]),
  };
}

export type MemorySelection = {
  fingerprint: string;
  resumeId: string;
  reference: TaskMemoryReference;
  carryFieldId?: string;
  projectFieldId?: string;
};

export function selectedMemory(source: ResumeSource, selected: string[], selection?: MemorySelection) {
  if (
    !selection ||
    selection.fingerprint !== source.sourceFingerprint ||
    selection.resumeId !== source.sourceResumeId ||
    (selection.projectFieldId && !selected.includes(selection.projectFieldId))
  )
    return;
  return selection;
}
