import type { CareerSemanticReview, CareerTask, CareerTaskEvidence, SemanticFinding } from "@better-me/agent-contracts";
import { CareerTaskError, digest, splitSentences } from "../tasks/evidence.js";
import { MAX_SEMANTIC_CLAIM_BYTES, MAX_SEMANTIC_PREMISE_BYTES, SemanticVerifierError, semanticPremiseHash, type SemanticVerifier } from "../verification/semantic-verifier.js";

type Draft = NonNullable<CareerTask["draft"]>;
export type SemanticReviewItem = { patchId: string; sentenceIndex: number; claim: string; original?: string; premise: string; premiseHash: string };
export type SemanticReviewPlan = { items: SemanticReviewItem[]; skipped: SemanticFinding[] };
export type SemanticReviewHooks = {
  signal: AbortSignal;
  /** Root/account capacity that may still be charged; read immediately before every dispatch. */
  available(): Promise<{ toolCalls: number; activeMs: number }>;
  /** Charges exactly one task tool call and returns its ledger ordinal. */
  reserve(item: SemanticReviewItem): Promise<number>;
  record(call: number, result: { verified: true } | { verified: false; error: string }): Promise<void>;
};
/** Repair: a proven contradiction rejects the decision. Flag: host-composed wording is only flagged. */
export type SemanticReviewMode = "repair" | "flag";

const INITIAL_CALL_ESTIMATE_MS = 30_000;

/** The same personal evidence the deterministic guard accepts: the field's own
 * original resume text and the person's statements. Project/team material is
 * background, never proof of a personal claim. */
function personalEvidence(task: CareerTask, fieldId: string, ids: readonly string[]): CareerTaskEvidence[] {
  const cited = ids.map(id => task.evidence.find(item => item.id === id)).filter((item): item is CareerTaskEvidence => !!item);
  return cited.filter(item => item.kind === "resume" && item.sourceId === `resume:${fieldId}` || item.kind === "user_statement");
}

/** One item per new, non-verbatim sentence. Unchanged and verbatim-copied sentences need no second opinion. */
export function semanticReviewPlan(task: CareerTask, draft: Draft): SemanticReviewPlan {
  const items: SemanticReviewItem[] = [], skipped: SemanticFinding[] = [];
  for (const patch of draft.patches) {
    const sentences = patch.sentences?.length ? patch.sentences : [{ text: patch.proposedText, evidenceIds: patch.evidenceIds }];
    const before = splitSentences(patch.originalText), after = sentences.map(sentence => sentence.text.trim());
    const original = before.filter(sentence => !after.includes(sentence)).join(" ") || undefined;
    sentences.forEach((sentence, sentenceIndex) => {
      const claim = sentence.text.trim();
      if (!claim || before.includes(claim)) return;
      const personal = personalEvidence(task, patch.fieldId, sentence.evidenceIds);
      const excerpts = [...new Set(personal.map(item => item.excerpt.trim()).filter(Boolean))];
      if (excerpts.some(excerpt => splitSentences(excerpt).includes(claim))) return;
      const premise = excerpts.join("\n\n");
      const base = { patchId: patch.id, sentenceIndex, claim };
      if (!premise) { skipped.push({ ...base, verdict: "unchecked", issues: [], reason: "no_personal_evidence" }); return; }
      const premiseHash = semanticPremiseHash(premise);
      if (Buffer.byteLength(premise) > MAX_SEMANTIC_PREMISE_BYTES || Buffer.byteLength(claim) > MAX_SEMANTIC_CLAIM_BYTES) {
        skipped.push({ ...base, verdict: "unchecked", issues: [], reason: "exceeds_verifier_window", premiseHash });
        return;
      }
      items.push({ ...base, ...(original ? { original } : {}), premise, premiseHash });
    });
  }
  return { items, skipped };
}

function flagged(findings: readonly SemanticFinding[]): string[] {
  return [...new Set(findings.filter(item => item.verdict === "not_supported" || item.verdict === "contradicted").map(item => item.patchId))];
}

/** Runs after the deterministic guards accepted the draft. Never silently passes:
 * no verifier, a failed call, no budget or no time all stay visible as unchecked. */
export async function runSemanticReview(draft: Draft, plan: SemanticReviewPlan, verifier: SemanticVerifier | undefined, hooks: SemanticReviewHooks): Promise<CareerSemanticReview> {
  const base = { version: "semantic-review-v1" as const, draftHash: draft.hash };
  const unchecked = (reason: string) => plan.items.map(({ patchId, sentenceIndex, claim, premiseHash }): SemanticFinding => ({ patchId, sentenceIndex, claim, verdict: "unchecked", issues: [], reason, premiseHash }));
  if (!plan.items.length) return { ...base, status: plan.skipped.length ? "partial" : "checked", ...(plan.skipped.length ? {} : { reason: "no_new_sentences" }), findings: plan.skipped, flaggedPatchIds: [] };
  if (!verifier) return { ...base, status: "unavailable", reason: "verifier_not_configured", findings: [...plan.skipped, ...unchecked("verifier_not_configured")], flaggedPatchIds: [] };
  let identity;
  try { identity = await verifier.identity(hooks.signal); }
  catch (error) {
    hooks.signal.throwIfAborted();
    const reason = error instanceof SemanticVerifierError ? error.code : "verifier_unavailable";
    return { ...base, status: "unavailable", reason, findings: [...plan.skipped, ...unchecked(reason)], flaggedPatchIds: [] };
  }
  const findings: SemanticFinding[] = [...plan.skipped];
  let estimateMs = INITIAL_CALL_ESTIMATE_MS, stopped: string | undefined;
  for (const item of plan.items) {
    const { patchId, sentenceIndex, claim, premiseHash } = item;
    if (!stopped) {
      const available = await hooks.available();
      if (available.toolCalls < 1) stopped = "budget_limited";
      else if (available.activeMs < estimateMs) stopped = "time_limited";
    }
    if (stopped) { findings.push({ patchId, sentenceIndex, claim, verdict: "unchecked", issues: [], reason: stopped, premiseHash }); continue; }
    const call = await hooks.reserve(item), started = performance.now();
    try {
      const verdict = await verifier.check({ premise: item.premise, claim, ...(item.original ? { original: item.original } : {}), signal: hooks.signal });
      await hooks.record(call, { verified: true });
      findings.push({ patchId, sentenceIndex, claim, verdict: verdict.verdict, issues: verdict.issues, premiseHash });
    } catch (error) {
      hooks.signal.throwIfAborted();
      const reason = error instanceof SemanticVerifierError ? error.code : "verifier_failed";
      await hooks.record(call, { verified: false, error: reason });
      findings.push({ patchId, sentenceIndex, claim, verdict: "unchecked", issues: [], reason, premiseHash });
    }
    estimateMs = Math.max(estimateMs, Math.ceil(performance.now() - started));
  }
  const complete = findings.every(item => item.verdict !== "unchecked");
  return { ...base, status: complete ? "checked" : "partial", verifier: identity, findings, flaggedPatchIds: flagged(findings) };
}

/** A contradiction proven by an exact premise quote is a rejected decision the model must repair. */
export function semanticContradictions(review: CareerSemanticReview) {
  return review.findings.filter(item => item.verdict === "contradicted");
}
export function semanticRejection(review: CareerSemanticReview, runGeneration: number) {
  return {
    kind: "semantic_rejection", runGeneration, verifier: review.verifier?.model ?? null, draftHash: review.draftHash,
    findings: semanticContradictions(review).map(item => ({ patchId: item.patchId, sentence: item.claim, issues: item.issues })),
    recoveryHint: "Your own source text contradicts these phrases. Keep the person's original role, scope and status (e.g. 参与 stays 参与, 计划 stays 计划). Rewrite only what the cited personal evidence supports, or ask for the missing fact.",
  };
}
export function failOnSemanticContradiction(review: CareerSemanticReview): void {
  if (semanticContradictions(review).length) throw new CareerTaskError("semantic_claim_contradicted", 422);
}
export const semanticClaimHash = (claim: string) => digest(claim);
