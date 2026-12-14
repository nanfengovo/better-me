import path from "node:path";
import { z } from "zod";
import { DocumentSchema, type RecoveryDocument } from "@better-me/core/document";
import {
  careerTaskCommandFingerprint, careerTaskSourceFingerprint, createCareerTaskResume, isEnglishAtsObjective,
  missingEnglishParts, projectResume, resolveResumeFactBase, snapshotResumeFacts,
} from "@better-me/core";
import { unacknowledgedSemanticPatchIds, type CareerTask } from "@better-me/agent-contracts";
import { readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { digest } from "../tasks/evidence.js";
import { fail } from "./kernel-helpers.js";

const sourceRecord = z.object({ ownerId: z.string(), fingerprint: z.string(), document: DocumentSchema }).strict();
const editionRecord = z.object({ ownerId: z.string(), approval: z.string(), document: DocumentSchema }).strict();

function editionCommand(task: CareerTask, approvedPatchIds: string[], version?: string) {
  const requested = new Set(approvedPatchIds);
  const patches = task.draft?.patches.filter(row => requested.has(row.id)) ?? [];
  if (!patches.length || patches.length !== approvedPatchIds.length || patches.some((row, i) => row.id !== approvedPatchIds[i])) {
    fail("approved_patch_invalid");
  }
  return {
    taskId: task.id, sourceFingerprint: task.resume.sourceFingerprint, sourceResumeId: task.resume.id,
    approvalHash: task.draft!.hash, approvedPatchIds,
    job: { id: task.job.id, company: task.job.company, title: task.job.title, ...(version && { version }) },
    name: `${task.job.company} · ${task.job.title} 定制版`.slice(0, 500),
    patches: patches.map(({ targetRef, originalText, proposedText, evidenceIds }) => ({ targetRef, originalText, proposedText, evidenceIds })),
  };
}

function assertDeliveryLanguage(task: CareerTask, document: RecoveryDocument, resumeId: string) {
  const view = document.resumeViews.find(row => row.id === resumeId);
  if (!view) fail("shared_workspace_receipt_invalid");
  if (view.locale === "en" ? missingEnglishParts(projectResume(document.factBase, view)).length > 0 : isEnglishAtsObjective(task.objective)) {
    fail("shared_english_translation_required", 422);
  }
}

export class SharedCareerWorkspace {
  constructor(private readonly directory: string, private readonly ownerId: string) {}

  private sourcePath(task: CareerTask) {
    return path.join(this.directory, `source-${digest([this.ownerId, task.workspaceKey, task.resume.sourceFingerprint])}.json`);
  }

  private editionPath(task: CareerTask) {
    return path.join(this.directory, `edition-${digest([this.ownerId, task.id])}.json`);
  }

  async bind(task: CareerTask, document: RecoveryDocument) {
    if (!task.workflow || task.directories.length || task.status === "revoked" ||
        (document.documentId ?? "default") !== task.workspaceKey) fail("shared_workspace_source_unavailable");
    const view = document.resumeViews.find(row => row.id === task.resume.id);
    if (!view || await careerTaskSourceFingerprint(document, view.id) !== task.resume.sourceFingerprint) fail("source_changed_new_comparison_required");
    if (view.locale !== "en" && isEnglishAtsObjective(task.objective)) fail("shared_english_translation_required", 422);
    // The shared workspace contains the selected frozen resume, never the long-term statement ledger or other resume views.
    const { careerTaskReceipt: _receipt, isolatedFactBase: _facts, ...settings } = view;
    const scoped = DocumentSchema.parse({
      documentId: document.documentId,
      activeResumeId: view.id,
      resumeViews: [settings],
      factBase: snapshotResumeFacts(resolveResumeFactBase(document.factBase, view)),
    });
    if (Buffer.byteLength(JSON.stringify(scoped), "utf8") > 6 * 1024 * 1024) fail("shared_workspace_source_too_large", 422);
    const existing = await this.source(task);
    if (existing) return;
    await writePrivateJson(this.sourcePath(task), { ownerId: this.ownerId, fingerprint: task.resume.sourceFingerprint, document: scoped });
  }

  async source(task: CareerTask) {
    const raw = await readPrivateJson(this.sourcePath(task));
    if (raw === undefined) return undefined;
    const record = sourceRecord.parse(raw);
    if (record.ownerId !== this.ownerId || (record.document.documentId ?? "default") !== task.workspaceKey ||
        record.fingerprint !== task.resume.sourceFingerprint ||
        await careerTaskSourceFingerprint(record.document, task.resume.id) !== record.fingerprint) fail("shared_workspace_source_unavailable");
    return record.document;
  }

  async readEdition(task: CareerTask) {
    const raw = await readPrivateJson(this.editionPath(task));
    if (raw === undefined) return undefined;
    const record = editionRecord.parse(raw);
    const view = record.document.resumeViews.find(row => row.careerTaskReceipt?.taskId === task.id);
    const receipt = view?.careerTaskReceipt;
    if (record.ownerId !== this.ownerId || (record.document.documentId ?? "default") !== task.workspaceKey ||
        !view || !receipt || receipt.resumeId !== view.id || receipt.sourceResumeId !== task.resume.id ||
        receipt.sourceFingerprint !== task.resume.sourceFingerprint || receipt.job.id !== task.job.id ||
        receipt.job.title !== task.job.title.trim() || receipt.job.company !== task.job.company.trim() ||
        (receipt.job.version !== undefined && receipt.job.version !== task.job.version) ||
        receipt.approvalHash !== task.draft?.hash || await careerTaskSourceFingerprint(record.document, view.id) !== receipt.snapshotHash) {
      fail("shared_workspace_receipt_invalid", 409);
    }
    // Older shared editions omitted the JD version. Reconstruct the exact signed
    // command so a legacy file still opens but stripping a new version is detected.
    const approved = receipt.approvedPatchIds ?? task.receipt?.approvedPatchIds;
    if (!approved || await careerTaskCommandFingerprint(editionCommand(task, approved, receipt.job.version)) !== receipt.contentHash) {
      fail("shared_workspace_receipt_invalid", 409);
    }
    return { approval: record.approval, document: record.document, receipt };
  }

  async adopt(task: CareerTask, draftHash: string, approvedPatchIds: string[], acknowledged: string[], assertAccess: () => Promise<void>) {
    const requested = new Set(approvedPatchIds);
    const draft = task.draft;
    if (!draft || draft.hash !== draftHash || requested.size !== approvedPatchIds.length) fail("draft_changed");
    const command = editionCommand(task, approvedPatchIds, task.job.version);
    const flagged = draft.semanticReview?.flaggedPatchIds ?? [];
    if (new Set(acknowledged).size !== acknowledged.length || acknowledged.some(id => !requested.has(id) || !flagged.includes(id)) ||
        unacknowledgedSemanticPatchIds(draft.semanticReview, approvedPatchIds, acknowledged).length) fail("semantic_acknowledgement_invalid", 422);
    const approval = digest([draftHash, approvedPatchIds, [...acknowledged].sort()]);
    const saved = await this.readEdition(task);
    if (saved) {
      if (saved.approval !== approval) fail("idempotency_conflict");
      if (task.status !== "completed") assertDeliveryLanguage(task, saved.document, saved.receipt.resumeId);
      return saved.receipt;
    }
    if (task.status !== "awaiting_review" || task.archivedAt || command.patches.some(patch =>
      !patch.evidenceIds.length || patch.evidenceIds.some(id => !task.evidence.some(item => item.id === id && !item.revokedSource)))) {
      fail("source_changed_new_comparison_required");
    }
    const document = await this.source(task);
    if (!document) fail("shared_workspace_source_unavailable");
    const result = await createCareerTaskResume(document, command);
    assertDeliveryLanguage(task, result.document, result.receipt.resumeId);
    await assertAccess();
    await writePrivateJson(this.editionPath(task), { ownerId: this.ownerId, approval, document: result.document });
    const confirmed = await this.readEdition(task);
    if (!confirmed || confirmed.receipt.id !== result.receipt.id) fail("shared_workspace_receipt_invalid");
    return confirmed.receipt;
  }
}
