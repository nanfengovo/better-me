import type { CareerSemanticReview, CareerTask, CareerTaskPatch } from "@better-me/agent-contracts";
import { CareerTaskError, digest } from "../tasks/evidence.js";
import { finalizeSourceRewrite } from "./resume-source-rewrite.js";

type Draft = NonNullable<CareerTask["draft"]>;

/**
 * Verification is charged exactly once per immutable proposal in this run.
 * Preview membership is restricted to completed fields. Pending supplements,
 * retry candidates and unanswered fields cannot leak in from a partial plan.
 */
export function progressiveWritingReview(task: CareerTask, verify: (draft: Draft) => Promise<CareerSemanticReview>) {
  const checked = new Map<string, CareerTaskPatch>();
  const receipts: CareerSemanticReview[] = [];

  function subset(patches: CareerTaskPatch[]): Draft {
    return { patches, unknowns: [], hash: digest([task.id, task.resume.sourceFingerprint, patches, []]) };
  }

  function combine(draft: Draft): CareerSemanticReview {
    const identity = receipts.find(record => record.verifier)?.verifier;
    if (receipts.some(record => record.verifier && digest(record.verifier) !== digest(identity))) {
      throw new CareerTaskError("verifier_identity_changed");
    }
    const findings = receipts.flatMap(record => record.findings);
    const unavailable = receipts.every(record => record.status === "unavailable");
    const complete = receipts.every(record => record.status === "checked");
    return {
      version: "semantic-review-v1", draftHash: draft.hash, findings,
      verifier: identity, flaggedPatchIds: receipts.flatMap(record => record.flaggedPatchIds),
      status: complete ? "checked" : unavailable ? "unavailable" : "partial",
      reason: receipts.find(record => record.status !== "checked")?.reason,
    };
  }

  return {
    async add(patch: CareerTaskPatch) {
      if (checked.has(patch.id)) throw new CareerTaskError("duplicate_patch_target");
      receipts.push(await verify(subset([patch])));
      checked.set(patch.id, patch);
      const draft = subset([...checked.values()]);
      return finalizeSourceRewrite(task, draft, combine(draft));
    },
    async finish(draft: Draft) {
      if (!checked.size) return verify(draft);
      for (const [id, patch] of checked) {
        const final = draft.patches.find(item => item.id === id);
        if (!final || digest(patch) !== digest(final)) throw new CareerTaskError("writing_draft_changed");
      }
      const remaining = draft.patches.filter(item => !checked.has(item.id));
      if (remaining.length) receipts.push(await verify(subset(remaining)));
      return combine(draft);
    },
  };
}
