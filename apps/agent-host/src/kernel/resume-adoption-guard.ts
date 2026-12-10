import { type CareerTask, CareerTaskReviewCheckSchema, unacknowledgedSemanticPatchIds } from "@better-me/agent-contracts";
import type { z } from "zod";
import { digest, requireEvidence, safeCode } from "../tasks/evidence.js";
import { careerStore, checkRevision, fail, type CareerTaskAccess } from "./kernel-helpers.js";
import type { KernelDomainMutationHost } from "./project-lifecycle-mutations.js";

export async function checkCareerDraftForAdoption(
  host: KernelDomainMutationHost,
  id: string,
  input: z.infer<typeof CareerTaskReviewCheckSchema>,
  access: CareerTaskAccess,
  signal = AbortSignal.timeout(12_000),
  checkMemory?: (task: CareerTask) => Promise<void>,
) {
  const data = CareerTaskReviewCheckSchema.parse(input);
  const checkSourceDeadline = () => {
    if (signal.aborted) fail("career_review_source_check_timeout", 422);
  };
  return host.atomic(async () => {
    checkSourceDeadline();
    await host.assertAccess(access);
    const stored = careerStore(await host.loadAny(id));
    const task = stored.task;
    checkRevision(stored, data.expectedRevision);
    if (task.status !== "awaiting_review" || task.draft?.hash !== data.draftHash) fail("draft_changed");
    const approved = new Set(data.approvedPatchIds);
    const patches = task.draft.patches.filter(patch => approved.has(patch.id));
    if (patches.length !== approved.size || approved.size !== data.approvedPatchIds.length) fail("approved_patch_invalid");
    const acknowledgements = data.acknowledgedSemanticPatchIds ?? [];
    const flagged = task.draft.semanticReview?.flaggedPatchIds ?? [];
    if (new Set(acknowledgements).size !== acknowledgements.length || acknowledgements.some(id => !approved.has(id) || !flagged.includes(id))
      || unacknowledgedSemanticPatchIds(task.draft.semanticReview, data.approvedPatchIds, acknowledgements).length) {
      fail("semantic_acknowledgement_invalid", 422);
    }

    const citations = requireEvidence(task, [...new Set(patches.flatMap(patch => patch.evidenceIds))]);
    if (citations.some(evidence => evidence.revokedSource)) fail("source_changed_new_comparison_required");
    const files = new Map<string, { path: string; line: number; hash: string; grant: (typeof stored.grants)[number] }>();
    for (const evidence of citations) {
      if (!evidence.sourceId.startsWith("dir:")) continue;
      const grant = stored.grants.find(item => `dir:${item.id}` === evidence.sourceId && !item.revokedAt);
      if (!grant || !evidence.path) fail("source_changed_new_comparison_required");
      files.set(digest([grant.id, evidence.path, evidence.hash]), {
        path: evidence.path, line: evidence.startLine ?? 1, hash: evidence.hash, grant,
      });
    }
    if (files.size) {
      const remaining = await host.lineageBudget.effectiveAvailable(stored);
      if (remaining.toolCalls < files.size) {
        fail((remaining.account?.remainingToolCalls ?? Infinity) < files.size ? "account_tool_budget_exhausted" : "career_review_source_budget");
      }
    }
    for (const [referenceHash, { path, line, hash, grant }] of files) {
      checkSourceDeadline();
      await host.assertAccess(access);
      await host.lineageBudget.reserve(stored, "tool");
      const row = { kind: "career_adoption_source_check", draftHash: data.draftHash, referenceHash, hash, verified: false };
      stored.recent.push(row);
      // This metered verification changes no draft, approval list, business version or task revision.
      await host.save(stored, true);
      try {
        const result = await host.broker.execute(grant, { operation: "read", path, startLine: line, endLine: line }, signal);
        await host.assertAccess(access);
        row.verified = result.evidence.some(item => item.hash === hash);
        if (!row.verified) fail("source_changed_new_comparison_required");
      } catch (error) {
        checkSourceDeadline();
        if (safeCode(error) === "interaction_lease_invalid") throw error;
        fail("source_changed_new_comparison_required");
      } finally {
        await host.save(stored, true);
      }
    }
    await host.assertAccess(access);
    await checkMemory?.(task);
    checkSourceDeadline();
    return { checked: true as const };
  });
}
