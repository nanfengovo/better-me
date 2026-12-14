import { careerJobSnapshotVersion, inventoryDigest, type CareerTask } from "@better-me/agent-contracts";
import { z } from "zod";

export type CareerJobRequest = { id?: string; title: string; company?: string; description: string; version?: string };
type Source = {
  workspaceKey: string;
  sourceResumeId?: string;
  sourceFingerprint?: string;
  job?: CareerJobRequest | null;
};

// Scope by the exact JD even for pasted jobs without an upstream ID. The
// account prefix comes from capturePrivateStorage, never from user input.
export function careerJobKey(job?: CareerJobRequest | null) {
  if (!job) return;
  const digest = careerJobSnapshotVersion({
    id: job.id, title: job.title, company: job.company ?? "", description: job.description,
  });
  return job.version ? inventoryDigest([digest, job.version]) : digest;
}

export function careerTaskSlot(source: Source, locale?: string) {
  const { workspaceKey, sourceResumeId, sourceFingerprint, job } = source;
  return "career-task.slot.v2:" + inventoryDigest([workspaceKey, sourceResumeId, sourceFingerprint, locale, careerJobKey(job)]);
}

/** A workspace pointer is only a hint. Never let it override a different request. */
export function canRestoreCareerTask(task: CareerTask, source: Source, pendingVersionId?: string) {
  if (source.job && careerJobKey(task.job) !== careerJobKey(source.job)) return false;
  if (!source.sourceResumeId) return false;
  if (task.workspaceKey !== source.workspaceKey && !task.sharedWorkspace) return false;
  // Saving switches the editor to the just-created edition before the Host
  // acknowledges its receipt. Preserve that read-only recovery route.
  if ((task.receipt?.versionId ?? pendingVersionId) === source.sourceResumeId) return true;
  return task.resume.id === source.sourceResumeId && task.resume.sourceFingerprint === source.sourceFingerprint;
}

// This is an allowlist for editable inputs, not a serialized task or request.
// Incomplete material rows are valid drafts. Execution still requires a fully
// validated CareerTaskCreate and a new authorization in the current session.
const setupSchema = z.object({
  objective: z.string().max(12000),
  fieldKeys: z.array(z.string()),
  materials: z.array(z.object({
    id: z.string().min(1), kind: z.enum(["source", "design", "user_statement"]),
    label: z.string().max(300), text: z.string().max(64000),
  }).strict()).max(40),
  autoMemory: z.boolean(),
  textWorkflow: z.boolean(),
}).strict();
export type CareerSetupDraft = z.infer<typeof setupSchema>;

export function readCareerSetup(storage: Storage, slot: string) {
  try {
    const raw = storage.getItem(slot + ":setup");
    if (raw) return setupSchema.parse(JSON.parse(raw));
  } catch {
    // Unknown or incomplete data cannot restore a selection.
  }
}

export function careerAnswerKey(task: CareerTask) {
  return "career-task.answer.v1:" + inventoryDigest([
    task.workspaceKey, task.id, task.revision, task.question, task.resume.id,
    task.resume.sourceFingerprint, careerJobKey(task.job),
  ]);
}
