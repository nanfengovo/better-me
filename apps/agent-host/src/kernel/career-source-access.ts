import type { CareerTask } from "@better-me/agent-contracts";

/** Withdrawn evidence cannot support pending approvals. Accepted versions and
 * approval records remain verifiable independently in the private journal. */
export function invalidatePendingFacts(task: CareerTask) {
  const active = new Set(task.evidence.filter(item => !item.revokedSource).map(item => item.id));
  task.facts = task.facts.filter(fact => fact.status !== "proposed" ||
    (!task.sourceHistoryRevoked && fact.evidenceIds.every(id => active.has(id))));
}

/** The journal retains private originals for verification of already saved editions.
 * This function only operates on a detached public view, including legacy journals. */
export function redactCareerSources(task: CareerTask) {
  const history = task.sourceHistoryRevoked;
  const revoked = new Set<string>();
  for (const item of task.evidence) {
    if (history && (item.kind === "resume" || item.sourceId.startsWith("review:"))) item.revokedSource = true;
    if (!item.revokedSource) continue;
    revoked.add(item.id);
    item.excerpt = "[已撤回来源]";
  }
  if (!history && !revoked.size) return;

  invalidatePendingFacts(task);
  for (const fact of task.facts) {
    if (fact.evidenceIds.some(id => revoked.has(id))) fact.text = "[已撤回来源]";
  }

  // Old digests and question text have no reliable field-level provenance.
  // Keep the timeline, usage and receipt, but omit derived prose.
  for (const entry of task.events) {
    if (entry.trace) {
      delete entry.trace.digest;
      delete entry.trace.memory;
      delete entry.trace.compaction;
      if (history) {
        delete entry.trace.restartFrom;
        delete entry.trace.restartMode;
      }
    }
    if (entry.kind === "question") entry.detail = "[已撤回来源]";
  }
  if (history) {
    for (const field of task.resume.fields) field.originalText = "[撤回的历史版本]";
    delete task.memoryMount;
    delete task.writingMemory;
  }
  if (history || task.status === "completed") {
    // The public client checks receipt hashes and patch membership on completed tasks.
    if (task.status === "completed" && task.draft && task.receipt) {
      const approved = new Set(task.receipt.approvedPatchIds);
      task.draft = {
        hash: task.draft.hash, unknowns: [],
        patches: task.draft.patches.filter(item => approved.has(item.id)).map(({ id, fieldId, targetRef, evidenceIds }) => ({
          id, fieldId, targetRef, evidenceIds,
          originalText: "[已撤回来源]", proposedText: "[已撤回来源]", rationale: "[已撤回来源]",
        })),
      };
    } else delete task.draft;
    delete task.question;
    delete task.questionEvidenceIds;
    delete task.writingPlan;
    delete task.writingConfirmation;
    delete task.reviewComparisons;
  }
}
