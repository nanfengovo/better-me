import { inventoryDigest, type CareerTask } from "@better-me/agent-contracts";
import { z } from "zod";
import { careerJobKey } from "./career-task-session";

const reviewChoice = z.object({
  id: z.string().min(1),
  fingerprint: z.string().length(64),
  checked: z.boolean(),
  acknowledged: z.boolean(),
  keepOriginal: z.boolean(),
  feedback: z.object({ mode: z.enum(["edit", "reject"]), text: z.string().max(4000).optional() }).strict().optional(),
}).strict();
export type ReviewChoice = z.infer<typeof reviewChoice>;
export type ReviewChanges = Partial<Omit<ReviewChoice, "id" | "fingerprint">>;
const savedReview = z.object({ revision: z.number().int(), choices: z.array(reviewChoice).max(100) }).strict();

export function reviewStorageKey(workspaceKey: string, task: CareerTask) {
  return "career-task.review.v1:" + inventoryDigest([workspaceKey, task.workspaceKey, task.id]);
}

export function readReview(raw: unknown, task: CareerTask) {
  const parsed = savedReview.safeParse(raw);
  if (!parsed.success) return [];
  return parsed.data.revision <= task.revision ? parsed.data.choices : undefined;
}

export function serializeReview(choices: ReviewChoice[], task: CareerTask) {
  const saved = choices.filter(item => item.checked || item.acknowledged || item.keepOriginal || item.feedback);
  return saved.length ? JSON.stringify({ revision: task.revision, choices: saved }) : undefined;
}

/**
 * An unrelated edit changes the task revision and whole draft hash. Bind each
 * choice only to the material actually visible to the reviewer for that item.
 * The final save still checks the current Host revision and full draft hash.
 */
export function reconcileReview(task: CareerTask, previous: ReviewChoice[]): ReviewChoice[] {
  if (!task.draft || (task.status !== "awaiting_review" && !(task.status === "running" && task.workflow)) ||
      task.archivedAt || task.sourceHistoryRevoked) return [];
  const context = [task.ownerId, task.workspaceKey, task.id, task.resume.id, task.resume.sourceFingerprint, careerJobKey(task.job)];
  const evidence = new Map(task.evidence.map(item => [item.id, item.revokedSource ? undefined : inventoryDigest(item)]));
  const prior = new Map(previous.map(choice => [choice.id, choice]));
  const review = task.draft.semanticReview;
  const result: ReviewChoice[] = [];
  for (const patch of task.draft.patches) {
    const ids = [...new Set([...patch.evidenceIds, ...(patch.sentences?.flatMap(sentence => sentence.evidenceIds) ?? [])])];
    if (!patch.evidenceIds.length || ids.some(id => !evidence.get(id))) continue;
    const flagged = review?.flaggedPatchIds.includes(patch.id) ?? false;
    const findings = review?.findings.filter(item => item.patchId === patch.id) ?? [];
    const fingerprint = inventoryDigest([
      context, patch.id, patch.targetRef, task.resume.fields.find(field => field.id === patch.fieldId),
      patch.fieldId, patch.originalText, patch.proposedText,
      patch.sentences, ids.map(id => [id, evidence.get(id)]), flagged, findings,
      findings.length ? review?.verifier : undefined, review?.status === "unavailable" ? review.reason ?? "unavailable" : undefined,
    ]);
    const priorChoice = prior.get(patch.id);
    const saved = priorChoice?.fingerprint === fingerprint ? priorChoice : undefined;
    const keepOriginal = Boolean(saved?.keepOriginal && !saved.feedback);
    const acknowledged = Boolean(flagged && saved?.acknowledged && !keepOriginal && !saved.feedback);
    result.push({
      id: patch.id, fingerprint, acknowledged, keepOriginal, feedback: saved?.feedback,
      checked: Boolean(saved?.checked && !keepOriginal && !saved.feedback && (!flagged || acknowledged)),
    });
  }
  return result;
}
