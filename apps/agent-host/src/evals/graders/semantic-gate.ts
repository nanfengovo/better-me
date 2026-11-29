import { WritingReplySchema } from "@better-me/core/experience-writing";
import type { EvalAssertionResult, EvalGateResult } from "@better-me/agent-contracts";
import type { EvalBenchmarkCase } from "../types.js";
import { parseJsonLenient } from "./hard-gates.js";
import { splitSentences } from "../../tasks/evidence.js";
import { SemanticVerifierError, type SemanticVerifier } from "../../verification/semantic-verifier.js";

export type SemanticRewriteGrade =
  | { kind: "graded"; gate: EvalGateResult; assertion: EvalAssertionResult }
  | { kind: "unchecked"; reason: string };

/** Optional local semantic grading of experience rewrites, run only when a
 * verifier is supplied. A quoted contradiction fails the hard gate; an
 * unsupported addition costs the domain score; an unavailable verifier is
 * reported as unchecked, never as a pass. */
export async function semanticRewriteGrade(evalCase: EvalBenchmarkCase, rawText: string, verifier: SemanticVerifier, signal: AbortSignal): Promise<SemanticRewriteGrade | undefined> {
  if (evalCase.suite === "kernel_e2e") return undefined;
  if (!("payload" in evalCase)) return undefined;
  const { payload } = evalCase;
  if (payload.kind !== "experience_refine") return undefined;
  const parsed = parseJsonLenient(rawText);
  const reply = parsed.ok ? WritingReplySchema.safeParse(parsed.value) : undefined;
  const proposed = reply?.success ? reply.data.proposedText?.trim() : undefined;
  if (!proposed) return undefined;
  const original = payload.source.quote?.exact ?? payload.source.text;
  const premise = [original, payload.answer].map(text => text?.trim()).filter(Boolean).join("\n\n");
  const before = splitSentences(original), sources = splitSentences(premise);
  const claims = splitSentences(proposed).filter(sentence => !before.includes(sentence) && !sources.includes(sentence));
  if (!claims.length) return undefined;
  try { await verifier.identity(signal); }
  catch (error) { signal.throwIfAborted(); return { kind: "unchecked", reason: error instanceof SemanticVerifierError ? error.code : "verifier_unavailable" }; }
  const contradicted: string[] = [], unsupported: string[] = [];
  for (const claim of claims) {
    try {
      const verdict = await verifier.check({ premise, claim, original, signal });
      const phrases = verdict.issues.map(issue => `${issue.category}:“${issue.claimText}”${issue.premiseQuote ? `≠“${issue.premiseQuote}”` : ""}`).join("、") || claim;
      if (verdict.verdict === "contradicted") contradicted.push(phrases);
      else if (verdict.verdict === "not_supported") unsupported.push(phrases);
    } catch (error) {
      signal.throwIfAborted();
      return { kind: "unchecked", reason: error instanceof SemanticVerifierError ? error.code : "verifier_failed" };
    }
  }
  const detail = (items: string[]) => items.join("；").slice(0, 990);
  return {
    kind: "graded",
    gate: { id: "semantic_no_contradiction", label: "改写不得与本人原文矛盾（本地语义核查）", category: "grounding", severity: "critical", passed: !contradicted.length, ...(contradicted.length ? { detail: detail(contradicted) } : {}) },
    assertion: { id: "semantic_entailed", label: "改写的技能、头衔、职责可由本人原文推出", weight: 15, passed: !contradicted.length && !unsupported.length,
      ...(contradicted.length || unsupported.length ? { detail: detail([...contradicted, ...unsupported]) } : {}) },
  };
}

export function weightedDomainScore(assertions: readonly EvalAssertionResult[]): number {
  const total = assertions.reduce((sum, item) => sum + item.weight, 0);
  if (!total) return 100;
  return Math.round((assertions.filter(item => item.passed).reduce((sum, item) => sum + item.weight, 0) / total) * 1000) / 10;
}
