import {
  CareerTaskReceiptSchema, GrowthPracticeStepSchema, growthPracticeVerificationHash, JdMatchReviewSchema,
  JdOcrUploadSchema, unacknowledgedSemanticPatchIds, type CareerTask, type GrowthPracticeStep, type JdOcrUpload,
  type StudioAnalysisTask, type StudioCommitteeTask, type StudioCommitteeWordingCheck,
} from "@better-me/agent-contracts";
import type { StudioContext } from "@better-me/agent-contracts/career-studio";
import { validateCommitteeSnapshot } from "@better-me/core/career-intelligence";
import type { z } from "zod";
import { CompositeEvidenceBroker, isRemoteGrant } from "../sources/composite-broker.js";
import { digest, requireEvidence, safeCode } from "../tasks/evidence.js";
import {
  growthPracticeInput, isVerifiedGrowthPractice, lookupGrowthPracticeSource,
  runGrowthPracticeDecision, verifyGrowthPractice,
} from "./growth-practice.js";
import {
  charge, checkRevision, date, event, fail, growthPracticeStore, hold, jdStore, stage, stoppable,
  type CareerTaskAccess, type Store,
} from "./kernel-helpers.js";
import type { KernelDomainMutationHost } from "./project-lifecycle-mutations.js";
import { revalidateCommitteeSources } from "./studio-committee.js";

export async function validateStudioAnalysisTask(
  host: KernelDomainMutationHost,
  task: StudioAnalysisTask,
  access?: CareerTaskAccess,
): Promise<void> {
  if (!access || !host.validateStudioAnalysisOption) fail("studio_analysis_authority_required", 422);
  await host.validateStudioAnalysisOption(task, access);
  await host.assertAccess(access);
}

export async function validateStudioCommitteeTask(
  host: KernelDomainMutationHost,
  task: StudioCommitteeTask,
  access?: CareerTaskAccess,
): Promise<StudioContext> {
  if (!access || !host.validateStudioCommitteeOption) fail("studio_committee_authority_required", 422);
  const context = await host.validateStudioCommitteeOption(task, access);
  await host.assertAccess(access);
  return context;
}

export async function loadCommitteeCurrent(
  host: KernelDomainMutationHost,
  id: string,
  access: CareerTaskAccess,
  requireCompleted: boolean,
  readSources = true,
  wordingCheck?: StudioCommitteeWordingCheck,
) {
  const sourceSignal = wordingCheck ? AbortSignal.timeout(12_000) : new AbortController().signal;
  const checkSourceDeadline = () => {
    if (sourceSignal.aborted) fail("studio_source_check_timeout", 422);
  };
  return host.atomic(async () => {
    await host.assertAccess(access);
    const stored = await host.loadAny(id);
    if (stored.task.kind !== "studio_committee") fail("task_kind_not_supported_by_operation", 422);
    const context = await validateStudioCommitteeTask(host, stored.task, access);
    if (
      requireCompleted &&
      (stored.task.status !== "completed" || stored.task.result?.status !== "completed" || !stored.committeeState)
    ) {
      fail("studio_committee_completed_required", 409);
    }
    const prepared = stored.committeeState;
    let reads: Awaited<ReturnType<typeof revalidateCommitteeSources>> = [];
    if (prepared) {
      await validateCommitteeSnapshot(prepared.snapshot);
      const snapshot = prepared.snapshot;
      if (
        snapshot.binding.ownerId !== stored.task.ownerId ||
        snapshot.binding.workspaceId !== context.workspaceKey ||
        snapshot.binding.resumeId !== context.resumeId ||
        snapshot.binding.resumeRevision !== context.sourceFingerprint ||
        snapshot.binding.sessionGeneration !== context.session ||
        snapshot.authorization.grantId !== id ||
        Date.parse(snapshot.authorization.expiresAt) <= Date.now() ||
        (stored.task.result &&
          (stored.task.result.snapshotFingerprint !== snapshot.fingerprint ||
            digest(stored.task.result.binding) !== digest(snapshot.binding)))
      ) {
        fail("invalid_committee_checkpoint", 503);
      }
      if (wordingCheck) {
        const report = stored.task.result;
        const claim = report?.claims.find(item => item.claimId === wordingCheck.claimId);
        if (
          wordingCheck.contextId !== context.id || wordingCheck.workspaceKey !== context.workspaceKey ||
          wordingCheck.resumeId !== context.resumeId || wordingCheck.sourceFingerprint !== context.sourceFingerprint ||
          wordingCheck.snapshotFingerprint !== snapshot.fingerprint || claim?.claimHash !== wordingCheck.claimHash ||
          claim.rewriteProposal?.originalText !== wordingCheck.originalText || claim.rewriteProposal?.proposedText !== wordingCheck.proposedText
        ) fail("committee_wording_changed");
        checkSourceDeadline();
        const remaining = await host.lineageBudget.effectiveAvailable(stored);
        if (remaining.toolCalls < prepared.sources.length) {
          fail((remaining.account?.remainingToolCalls ?? Infinity) < prepared.sources.length ? "account_tool_budget_exhausted" : "tool_call_budget");
        }
      }
      if (readSources) {
        try {
          reads = await revalidateCommitteeSources(
            prepared.sources,
            host.broker,
            sourceSignal,
            async (detail) => {
              checkSourceDeadline();
              if (wordingCheck) await host.assertAccess(access);
              await host.lineageBudget.reserve(stored, "tool");
              event(stored.task, "tool_call", detail);
              await host.save(stored);
            },
            async detail => {
              checkSourceDeadline();
              if (wordingCheck) await host.assertAccess(access);
              event(stored.task, "tool_result", detail);
              await host.save(stored);
            },
          );
        } catch (error) {
          checkSourceDeadline();
          throw error;
        }
      }
    }
    await validateStudioCommitteeTask(host, stored.task, access);
    checkSourceDeadline();
    return {
      task: await host.lineageBudget.view(stored as Store<StudioCommitteeTask>),
      snapshot: prepared?.snapshot,
      reads,
    };
  });
}

export async function uploadJdOcrImage(
  host: KernelDomainMutationHost,
  id: string,
  imageId: string,
  input: JdOcrUpload,
  access: CareerTaskAccess,
) {
  const data = JdOcrUploadSchema.parse(input);
  return host.changeAny(
    id,
    async (s) => {
      const task = s.task;
      if (task.kind !== "jd_ocr") fail("task_kind_not_supported_by_operation", 422);
      checkRevision(s, data.expectedRevision);
      if (task.sourceFingerprint !== data.sourceFingerprint) fail("source_changed_new_comparison_required");
      if (host.lifecycle.has(id) || !["ready", "paused", "interrupted", "failed", "budget_exhausted"].includes(task.status)) {
        fail("task_image_upload_not_allowed");
      }
      const image = task.request.images.find((item) => item.id === imageId);
      if (!image) fail("task_image_not_found", 404);
      if (task.uploadedImageIds.includes(imageId)) {
        if ((await host.images.read(id, image!)).dataUrl !== data.dataUrl) fail("task_image_manifest_mismatch", 422);
        return false;
      }
      await host.images.put(id, image!, data.dataUrl);
      await host.assertAccess(access);
      task.uploadedImageIds.push(imageId);
      event(task, "decision", `Verified immutable original image ${imageId}; no inference or model charge.`);
    },
    access,
  );
}

export async function readJdOcrImage(
  host: KernelDomainMutationHost,
  id: string,
  imageId: string,
  access: CareerTaskAccess,
) {
  return host.atomic(async () => {
    await host.assertAccess(access);
    const task = (await host.loadAny(id)).task;
    if (task.kind !== "jd_ocr") fail("task_kind_not_supported_by_operation", 422);
    const image = task.request.images.find((item) => item.id === imageId);
    if (!image || !task.uploadedImageIds.includes(imageId)) fail("task_image_not_found", 404);
    const input = await host.images.read(id, image!);
    await host.assertAccess(access);
    return { image: image!, dataUrl: input.dataUrl };
  });
}

export async function stepGrowthPracticeTask(
  host: KernelDomainMutationHost,
  id: string,
  input: GrowthPracticeStep,
  access?: CareerTaskAccess,
) {
  const data = GrowthPracticeStepSchema.parse(input);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const s = growthPracticeStore(await host.loadAny(id));
    const task = s.task;
    checkRevision(s, data.expectedRevision);
    if (data.sourceFingerprint !== task.sourceFingerprint) fail("source_changed_new_comparison_required");
    if (task.practice.phase === "outcome_unknown") fail("growth_practice_lookup_outcome_unknown", 409);
    const failed = async (code: string, status: "failed" | "budget_exhausted" = "failed") => {
      charge(s);
      delete s.lastActiveAt;
      task.practice.phase = "failed";
      task.practice.error = code;
      stage(task, status, code);
      event(task, "stopped", code);
      await host.save(s);
      return host.lineageBudget.view(s);
    };
    const interrupted = async (error: unknown): Promise<never> => {
      const code = safeCode(error);
      charge(s);
      delete s.lastActiveAt;
      task.practice.error = code;
      stage(task, "interrupted", code);
      event(task, "stopped", "Authorization ended before the bounded synthetic step could be committed; no later result was adopted.");
      await host.save(s);
      throw error;
    };
    try {
      if (task.practice.phase === "ready") {
        if (!["ready", "paused", "interrupted"].includes(task.status)) fail("growth_practice_not_runnable");
        await host.lineageBudget.checkRoot(s, undefined, true);
        s.runGeneration++;
        s.lastActiveAt = Date.now();
        stage(task, "running");
        delete task.practice.error;
        event(task, "started", "Synthetic practice decision started in QuickJS; no model, filesystem, network or career source is available.");
        await host.lineageBudget.reserve(s, "tool");
        event(task, "tool_call", "Evaluate the frozen learner source in the bounded QuickJS profile.");
        await host.save(s);
        try {
          await host.assertAccess(access);
        } catch (error) {
          return interrupted(error);
        }
        let decision;
        try {
          decision = await runGrowthPracticeDecision(task.request.sourceCode, growthPracticeInput(task, null));
        } catch {
          return failed("growth_practice_source_rejected");
        }
        if (decision.kind !== "lookup" || decision.noteId !== task.request.sourceId) {
          return failed("growth_practice_lookup_required");
        }
        try {
          await host.assertAccess(access);
        } catch (error) {
          return interrupted(error);
        }
        task.practice.phase = "outcome_unknown";
        event(task, "tool_result", "The bounded decision selected the authorized note.");
        await host.lineageBudget.reserve(s, "tool");
        event(task, "tool_call", `Dispatch the one allowlisted read-only lookup ${task.request.sourceId}; an unconfirmed outcome is never retried automatically.`);
        await host.save(s);
        let result: string;
        let dispatched = false;
        try {
          await host.assertAccess(access);
          dispatched = true;
          result = await (host.growthPracticeLookupOption?.({
            taskId: task.id,
            sourceId: task.request.sourceId,
            sourceText: task.request.sourceText,
            sourceHash: task.request.sourceHash,
          }) ?? Promise.resolve(lookupGrowthPracticeSource(task, decision.noteId)));
          await host.assertAccess(access);
        } catch (error) {
          if (!dispatched) {
            task.practice.phase = "ready";
            return interrupted(error);
          }
          charge(s);
          delete s.lastActiveAt;
          task.practice.error = "growth_practice_lookup_outcome_unknown";
          stage(task, "interrupted", "growth_practice_lookup_outcome_unknown");
          event(task, "stopped", "Lookup was dispatched but no durable result was confirmed; retained as unknown and not retried.");
          await host.save(s);
          return host.lineageBudget.view(s);
        }
        if (result !== task.request.sourceText || digest(result) !== task.request.sourceHash) {
          return failed("growth_practice_lookup_result_mismatch");
        }
        task.practice = {
          phase: "lookup_saved",
          checkpoint: {
            stepId: "lookup-note-v1",
            noteId: task.request.sourceId,
            result,
            resultHash: digest(result),
            lookupCalls: 1,
            savedAt: date(),
          },
        };
        charge(s);
        delete s.lastActiveAt;
        stage(task, "awaiting_review");
        event(task, "tool_result", "Exact synthetic note and hash saved as a checkpoint; reopening performs GET only and cannot dispatch lookup again.");
        await host.save(s);
        return host.lineageBudget.view(s);
      }
      if (task.practice.phase !== "lookup_saved" || !["awaiting_review", "interrupted"].includes(task.status) || !task.practice.checkpoint) {
        fail("growth_practice_not_runnable");
      }
      await host.lineageBudget.checkRunCapacity(s);
      const checkpoint = structuredClone(task.practice.checkpoint);
      s.runGeneration++;
      s.lastActiveAt = Date.now();
      stage(task, "running");
      event(task, "started", "Independent frozen verification started from the saved checkpoint; the original lookup is not available to this phase.");
      await host.save(s);
      try {
        const verification = await verifyGrowthPractice(task, checkpoint, async (decisionInput, label) => {
          await host.assertAccess(access);
          await host.lineageBudget.reserve(s, "tool");
          event(task, "tool_call", `QuickJS frozen check: ${label}`);
          await host.save(s);
          await host.assertAccess(access);
          const decision = await runGrowthPracticeDecision(task.request.sourceCode, decisionInput);
          event(task, "tool_result", "Frozen check returned a decision for verification.");
          return decision;
        });
        await host.assertAccess(access);
        charge(s);
        delete s.lastActiveAt;
        task.practice.verification = verification;
        task.practice.verificationHash = growthPracticeVerificationHash(verification);
        if (isVerifiedGrowthPractice(verification)) {
          task.practice.phase = "verified";
          delete task.practice.error;
          stage(task, "completed");
          event(task, "receipt", "All four frozen checks passed against the exact code, answer, source and checkpoint; this is practice evidence, not production experience.");
        } else {
          task.practice.phase = "failed";
          task.practice.error = "growth_practice_verification_failed";
          stage(task, "failed", "growth_practice_verification_failed");
          event(task, "receipt", "Frozen verification failed; no competency or project acceptance may be claimed.");
        }
        await host.save(s);
        return host.lineageBudget.view(s);
      } catch (error) {
        const code = safeCode(error);
        if (["tool_call_budget", "model_call_budget", "active_time_budget"].includes(code)) throw error;
        return code === "interaction_lease_invalid" ? interrupted(error) : failed("growth_practice_verifier_failed");
      }
    } catch (error) {
      const code = safeCode(error);
      if (["tool_call_budget", "model_call_budget", "active_time_budget"].includes(code)) {
        return failed(code, "budget_exhausted");
      }
      throw error;
    }
  });
}

export async function reviewJdMatchProposals(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  decisions: z.infer<typeof JdMatchReviewSchema>,
  access?: CareerTaskAccess,
) {
  const parsed = JdMatchReviewSchema.parse(decisions);
  return host.changeAny(
    id,
    (raw) => {
      const s = jdStore(raw);
      checkRevision(s, revision);
      if (s.task.status !== "awaiting_review" || !s.task.result) fail("jd_review_not_ready");
      const ids = s.task.result!.proposals.map((item) => item.id);
      if (ids.length !== Object.keys(parsed).length || ids.some((pid) => !Object.hasOwn(parsed, pid))) {
        fail("review_decisions_must_match_proposals", 422);
      }
      s.task.review = parsed;
      hold(s, "completed");
      event(s.task, "receipt", "User reviewed all JD proposals; no resume or FactBase write, inference, or automatic adoption.");
    },
    access,
  );
}

export async function recordCareerDraftReceipt(
  host: KernelDomainMutationHost,
  id: string,
  input: z.infer<typeof CareerTaskReceiptSchema>,
  access?: CareerTaskAccess,
) {
  const data = CareerTaskReceiptSchema.parse(input);
  return host.changeCareer(
    id,
    (s) => {
      const t = s.task;
      if (t.sharedWorkspace) fail("shared_workspace_requires_host_receipt", 409);
      if (
        t.receipt &&
        t.receipt.draftHash === data.draftHash &&
        t.receipt.versionId === data.versionId &&
        t.receipt.receiptId === data.receiptId &&
        JSON.stringify(t.receipt.approvedPatchIds) === JSON.stringify(data.approvedPatchIds)
      ) {
        return false;
      }
      checkRevision(s, data.expectedRevision);
      if (t.archivedAt || t.sourceHistoryRevoked || t.status !== "awaiting_review" || t.draft?.hash !== data.draftHash) fail("draft_changed");
      if (
        new Set(data.approvedPatchIds).size !== data.approvedPatchIds.length ||
        !data.approvedPatchIds.every((pid) => t.draft!.patches.some((p) => p.id === pid))
      ) {
        fail("approved_patch_invalid");
      }
      const acknowledged = data.acknowledgedSemanticPatchIds ?? [];
      const flaggedIds = t.draft!.semanticReview?.flaggedPatchIds ?? [];
      if (
        new Set(acknowledged).size !== acknowledged.length ||
        !acknowledged.every((pid) => data.approvedPatchIds.includes(pid) && flaggedIds.includes(pid))
      ) {
        fail("semantic_acknowledgement_invalid", 422);
      }
      const missing = unacknowledgedSemanticPatchIds(t.draft!.semanticReview, data.approvedPatchIds, acknowledged);
      t.receipt = {
        versionId: data.versionId,
        ...(data.receiptId ? { receiptId: data.receiptId } : {}),
        draftHash: data.draftHash,
        approvedPatchIds: data.approvedPatchIds,
        ...(acknowledged.length ? { acknowledgedSemanticPatchIds: acknowledged } : {}),
        at: date(),
      };
      stage(t, "completed");
      event(
        t,
        "receipt",
        `Browser reports approved version saved; not independent platform verification.${acknowledged.length ? ` ${acknowledged.length} semantically flagged item(s) acknowledged by the person.` : ""}${missing.length ? ` ${missing.length} flagged item(s) reported without acknowledgement.` : ""}`,
      );
    },
    access,
  );
}

function verifyStatement(task: CareerTask, text: string, refs: string[]) {
  if (task.sourceHistoryRevoked || ["revoked", "running"].includes(task.status)) fail("task_fact_unavailable");
  const cited = requireEvidence(task, refs);
  for (const item of cited) {
    if (!item.sourceId.startsWith("material:")) continue;
    const material = task.materials.find(row => "material:" + row.id === item.sourceId);
    if (!material || digest(material.text) !== item.hash ||
        material.text.slice(item.startOffset, item.endOffset) !== item.excerpt) fail("source_changed_new_comparison_required");
  }
  if (!text.trim() || text.length > 4000 || !cited.some(e => e.kind === "user_statement" && e.excerpt.includes(text.trim()))) {
    fail("personal_statement_quote_required", 422);
  }
}

export async function proposeCareerStatementFact(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  text: string,
  refs: string[],
  access?: CareerTaskAccess,
) {
  return host.changeCareer(
    id,
    (s) => {
      checkRevision(s, revision);
      verifyStatement(s.task, text, refs);
      const factId = `fact_${digest([id, text, refs]).slice(0, 24)}`;
      if (s.task.facts.some((f) => f.id === factId)) return false;
      s.task.facts.push({ id: factId, text: text.trim(), evidenceIds: refs, status: "proposed" });
      event(s.task, "fact", "Separate user-statement fact proposal; no shared record changed.");
    },
    access,
  );
}

export async function decideCareerStatementFact(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  factId: string,
  approve: boolean,
  access?: CareerTaskAccess,
) {
  return host.changeCareer(
    id,
    (s) => {
      checkRevision(s, revision);
      if (s.task.status === "revoked") fail("task_revoked");
      const f = s.task.facts.find((v) => v.id === factId);
      if (!f || f.status !== "proposed") fail("fact_not_pending");
      if (approve) verifyStatement(s.task, f!.text, f!.evidenceIds);
      f!.status = approve ? "approved" : "rejected";
      event(s.task, "fact", approve ? "User confirmed this separate statement (not independent verification)." : "User rejected the separate fact proposal.");
    },
    access,
  );
}

export async function stopTaskTreeInAtomic(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  revoke: boolean,
  access?: CareerTaskAccess,
) {
  await host.assertAccess(access);
  const s = await host.loadAny(id);
  const a = host.lifecycle.get(id);
  const t = s.task;
  if (t.revision !== revision && !(a && revision >= a.startRevision && revision <= t.revision)) {
    fail("task_revision_conflict");
  }
  if (!stoppable.includes(t.status)) fail("task_already_terminal");
  if (!revoke && t.status !== "running" && t.status !== "ready") fail("task_not_running");
  const state = await host.lineageBudget.rootState(s);
  const descendants = [...state.members.values()].filter((member) => {
    if (member.task.status !== "running" || !host.lifecycle.has(member.task.id)) return false;
    let parentId = member.task.parentTaskId;
    while (parentId) {
      if (parentId === id) return true;
      parentId = state.members.get(parentId)?.task.parentTaskId;
    }
    return false;
  });
  await host.assertAccess(access);
  const status = revoke ? "revoked" : "paused";
  const reason = revoke ? "root_task_revoked" : "root_task_paused";
  await host.lifecycle.commitStops([
    {
      store: s,
      reason: status,
      change: () => {
        if (revoke) s.grants.forEach((g) => (g.revokedAt = date()));
        hold(s, status);
        event(t, "stopped", revoke ? "Material scope and pending decisions revoked." : "Paused by user; no result from the previous decision will be adopted.");
      },
    },
    ...descendants.map((member) => ({
      store: member,
      reason,
      change: () => {
        hold(member, status, reason);
        event(member.task, "stopped", reason);
      },
    })),
  ]);
  if (revoke && host.broker instanceof CompositeEvidenceBroker) {
    for (const g of s.grants) {
      if (isRemoteGrant(g)) await host.broker.revokeGrantResources(g.id, { purgeExcerpts: false });
    }
  }
  host.lifecycle.arm(await host.lineageBudget.rootState(s));
  return host.lineageBudget.view(s);
}

export async function pauseTaskGroupInAtomic(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  access?: CareerTaskAccess,
) {
  await host.assertAccess(access);
  const current = await host.loadAny(id);
  checkRevision(current, revision);
  const { root, members } = await host.lineageBudget.rootState(current);
  if (root.task.id !== id) fail("root_task_required");
  await host.assertAccess(access);
  await host.lifecycle.commitStops(
    [...members.values()]
      .filter((member) => member.task.status === "running" && host.lifecycle.has(member.task.id))
      .map((member) => ({
        store: member,
        reason: "root_task_paused",
        change: () => {
          member.runGeneration++;
          hold(member, "paused");
          event(member.task, "stopped", "User explicitly stopped the workspace group; cumulative usage and complete history retained.");
        },
      })),
  );
  return host.lineageBudget.view(await host.loadAny(id));
}
