import type {
  CareerTask, CorrectionMemoryCommand, CorrectionMemoryItem, TaskMemoryReference, TaskMemoryScope, WritingMemoryBinding,
} from "@better-me/agent-contracts";
import type { StudioArtifactStore, StudioRecord } from "../career-studio/storage.js";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { correctionSignals, directCorrection, reviewEvidence } from "./draft-feedback.js";
import { fieldAnswers } from "../kernel/resume-text-grounded.js";
import { CareerTaskError, digest } from "../tasks/evidence.js";

type Field = CareerTask["resume"]["fields"][number];
type Entry = Pick<CorrectionMemoryItem, "sourceTaskId" | "evidenceId" | "focus" | "status" | "origin" | "activation"> & {
  scope: TaskMemoryScope;
  projectId?: string;
  fieldId: string;
  fieldHash: string;
  evidenceHash: string;
};
const kind = "resume-correction-memory";
const scopeOf = (task: CareerTask): TaskMemoryScope => ({
  workspaceKey: task.workspaceKey, resumeId: task.resume.id, sourceFingerprint: task.resume.sourceFingerprint,
});
const sameScope = (a: TaskMemoryScope, b: TaskMemoryScope) =>
  a.workspaceKey === b.workspaceKey && a.resumeId === b.resumeId && a.sourceFingerprint === b.sourceFingerprint;
const unavailable = () => new CareerTaskError("task_memory_invalidated", 409);
const reviewable = (task: CareerTask) => Boolean(task.workflow && !task.sourceHistoryRevoked
  && (task.status === "awaiting_review" || task.status === "completed" || task.writingConfirmation &&
    ["paused", "failed", "interrupted", "budget_exhausted"].includes(task.status)));
export const correctionFieldHash = (field: Field) => digest([field.targetRef, field.originalText]);
export type CorrectionTarget = { fields: Field[]; carryFieldId?: string };

/** Only call with rows authorized by activeForProjects. A previously confirmed
 * boundary can suppress a repeated question, never serve as a résumé citation. */
export function confirmedOwnershipForField(rows: CorrectionMemoryItem[], field: Field) {
  const target = field.targetRef;
  if (target.kind !== "claim_text") return;
  const matching = rows.filter(row => {
    const source = row.source?.target;
    return row.status === "active" && row.focus === "ownership" && source?.kind === "claim_text"
      && source.experienceId === target.experienceId && source.claimId === target.claimId;
  });
  const note = matching[0];
  const quote = note?.source?.quote.trim();
  if (!quote || !directCorrection("ownership", quote)) return;
  // Conflicting or underspecified recollections still need a human decision.
  if (matching.some(row => row.source?.quote.trim() !== quote)) return;
  if (/(?:我|本人)?(?:只|仅)?(?:负责|参与|协助|配合|做)[\p{L}\d]{2,}|(?:^|[.;]\s+)(?:I\s+)?(?:only\s+)?(?:assisted|supported|helped|contributed)\s+(?:(?:with|to)\s+)?(?:the\s+)?[a-z][\w-]+/iu.test(quote)
    && !/^(?:(?:我|本人)?(?:只|仅)?(?:参与|协助|配合|负责)(?:部分|一些|这个项目|团队)|(?:I\s+)?(?:only\s+)?(?:assisted|helped|contributed|supported)(?:\s+(?:with\s+)?(?:the\s+)?(?:team|project|staging))?)[。.！!]?$/iu.test(quote)) return note;
}

/** A small pointer to a committed human answer. It never copies private prose into the memory store. */
export class CorrectionMemories {
  constructor(private readonly store: StudioArtifactStore, private readonly load: (id: string) => Promise<CareerTask>) {}

  private async source(entry: Entry): Promise<CorrectionMemoryItem["source"]> {
    const task = await this.load(entry.sourceTaskId).catch((error: unknown) => {
      if (error instanceof CareerTaskError && error.status === 404) return undefined;
      throw error;
    });
    if (!task || task.ownerId !== this.store.ownerId || !reviewable(task) || !sameScope(scopeOf(task), entry.scope)) return;
    const field = task.resume.fields.find(item => item.id === entry.fieldId);
    if (!field || correctionFieldHash(field) !== entry.fieldHash || !task.writingConfirmation?.selectedFieldIds.includes(field.id)) return;
    const sources = entry.origin === "edit" || entry.origin === "reject" ?
      task.evidence.filter(item => reviewEvidence(task, field.id, item)) : fieldAnswers(task, field.id);
    const answer = sources.find(item => item.id === entry.evidenceId && item.hash === entry.evidenceHash && !item.revokedSource);
    if (!answer || digest(answer.excerpt) !== entry.evidenceHash) return;
    const previous = entry.origin === "edit" ? task.reviewComparisons?.[answer.id] : undefined;
    const previousProposal = previous && digest(previous) === answer.sourceId.split(":")[5] ? previous : undefined;
    return { field: field.originalText, quote: answer.excerpt, target: field.targetRef,
      ...(previousProposal ? { previousProposal } : {}) };
  }

  private async view(row: StudioRecord<Entry>): Promise<CorrectionMemoryItem> {
    const { sourceTaskId, evidenceId, focus, status } = row.value;
    const source = status === "revoked" ? undefined : await this.source(row.value);
    return { reference: { id: row.id, revision: row.revision }, sourceTaskId, evidenceId, focus, status,
      origin: row.value.origin, activation: row.value.activation, scope: row.value.scope, updatedAt: row.updatedAt,
      ...(source ? { source } : {}) };
  }

  async list(scope?: TaskMemoryScope) {
    const items: CorrectionMemoryItem[] = [];
    const rows = scope ? this.store.correctionMemories<Entry>(kind, { workspaceKey: scope.workspaceKey, resumeId: scope.resumeId })
      : this.store.list<Entry>(kind, 1000);
    for (const row of rows) items.push(await this.view(row));
    return items;
  }

  async activeForProjects(scope: TaskMemoryScope, fields: Field[]) {
    const ids = [...new Set(fields.flatMap(field => field.targetRef.kind === "claim_text" ? [field.targetRef.experienceId] : []))];
    const rows = this.store.activeProjectCorrections<Entry>(scope.workspaceKey, scope.resumeId, ids);
    const results: CorrectionMemoryItem[] = [];
    for (const row of rows) {
      const view = await this.view(row);
      if (view.source?.target?.kind === "claim_text" && ids.includes(view.source.target.experienceId)) results.push(view);
    }
    return results;
  }

  async approved(reference: TaskMemoryReference) {
    const row = this.store.get<Entry>(kind, reference.id);
    if (!row || row.revision !== reference.revision || row.value.status !== "active") return;
    const view = await this.view(row);
    if (view.source?.target && view.scope) return view;
  }

  async resolve(reference: TaskMemoryReference, scope: TaskMemoryScope, target: CorrectionTarget): Promise<WritingMemoryBinding | undefined> {
    const row = this.store.get<Entry>(kind, reference.id);
    if (!row) return;
    if (row.revision !== reference.revision || row.value.status !== "active"
      || row.value.scope.workspaceKey !== scope.workspaceKey || row.value.scope.resumeId !== scope.resumeId) throw unavailable();
    const source = await this.source(row.value);
    if (!source?.target) throw unavailable();
    const original = source.target;
    const field = target.fields.find(item => digest(item.targetRef) === digest(original)) ??
      target.fields.find(item => original.kind === "claim_text" && item.targetRef.kind === "claim_text" &&
        original.experienceId === item.targetRef.experienceId && original.claimId === item.targetRef.claimId);
    if (!field) throw new CareerTaskError("task_memory_field_required", 422);
    const fieldHash = correctionFieldHash(field);
    const changed = original.kind === "profile_headline" && fieldHash !== row.value.fieldHash;
    if (changed && target.carryFieldId !== field.id) throw new CareerTaskError("correction_memory_reconfirm_required", 409);
    return { reference, purpose: "recheck_correction", focus: row.value.focus, fieldHash,
      ...(changed ? { carriedFieldId: field.id } : {}) };
  }

  capture(task: CareerTask) {
    if (task.ownerId !== this.store.ownerId || !reviewable(task) || task.autoMemory === false) return;
    for (const field of task.resume.fields) {
      if (field.targetRef.kind !== "claim_text" || !task.writingConfirmation?.selectedFieldIds.includes(field.id)) continue;
      const entries = [...fieldAnswers(task, field.id), ...task.evidence.filter(item => reviewEvidence(task, field.id, item))];
      for (const item of entries) {
        if (item.revokedSource || containsGitEvidenceSecret(item.excerpt)) continue;
        const parts = item.sourceId.split(":");
        const origin = parts[0] === "review" ? parts[2] === "edit" ? "edit" : "reject" : "answer";
        const focuses = origin === "answer" ? correctionSignals(item.excerpt) :
          (["environment", "ownership", "metric"] as const).filter(focus => parts[3]?.split(",").includes(focus));
        for (const focus of focuses) {
          const id = digest([kind, task.id, item.id, focus]);
          // Revocation leaves a tombstone. Saving or recovering the source task
          // must not turn that decision back into an automatic activation.
          if (this.store.get(kind, id)) continue;
          const direct = origin !== "answer" && Boolean(parts[5]) && directCorrection(focus, item.excerpt);
          this.store.put<Entry>(kind, id, 0, {
            scope: scopeOf(task), projectId: field.targetRef.experienceId, sourceTaskId: task.id, evidenceId: item.id, evidenceHash: item.hash, origin,
            fieldId: field.id, fieldHash: correctionFieldHash(field), focus,
            status: direct ? "active" : "pending", ...(direct ? { activation: "direct" } : {}),
          });
        }
      }
    }
  }

  async command(command: CorrectionMemoryCommand, assertAccess: () => Promise<void>) {
    if (command.action !== "prepare") {
      const row = this.store.get<Entry>(kind, command.reference.id);
      if (!row) throw unavailable();
      const status = command.action === "approve" ? "active" : "revoked";
      if (row.revision !== command.reference.revision) {
        if (row.revision === command.reference.revision + 1 && row.value.status === status) return this.view(row);
        throw new CareerTaskError("task_memory_revision_conflict", 409);
      }
      if (status === row.value.status) return this.view(row);
      if (row.value.status === "revoked" || (status === "active" && !await this.source(row.value))) throw unavailable();
      await assertAccess();
      return this.view(this.store.put(kind, row.id, row.revision, { ...row.value, status,
        ...(status === "active" ? { activation: "reviewed" } : {}) }));
    }

    const task = await this.load(command.sourceTaskId);
    if (task.revision !== command.expectedRevision) throw new CareerTaskError("task_revision_conflict", 409);
    if (!reviewable(task)) throw unavailable();
    const scope = scopeOf(task);
    for (const field of task.resume.fields) {
      if (!task.writingConfirmation?.selectedFieldIds.includes(field.id)) continue;
      const answer = fieldAnswers(task, field.id).find(item => item.id === command.evidenceId && !item.revokedSource);
      if (!answer || containsGitEvidenceSecret(answer.excerpt)
        || /^(?:没有补充|无新增事实|保持原文|保留原文|不改|未知|unknown|keep (?:the )?original|no supplement)[。.!！]?$/iu.test(answer.excerpt.trim())) continue;
      const id = digest([kind, task.id, answer.id, command.focus]);
      const existing = this.store.get<Entry>(kind, id);
      if (existing) return this.view(existing);
      if (this.store.correctionMemories<Entry>(kind, scope).length >= 1000) throw new CareerTaskError("correction_memory_limit", 409);
      await assertAccess();
      return this.view(this.store.put<Entry>(kind, id, 0, {
        scope, projectId: field.targetRef.kind === "claim_text" ? field.targetRef.experienceId : undefined, sourceTaskId: task.id, evidenceId: answer.id, evidenceHash: answer.hash,
        fieldId: field.id, fieldHash: correctionFieldHash(field), focus: command.focus, status: "pending",
      }));
    }
    throw new CareerTaskError("correction_memory_answer_required", 422);
  }
}
