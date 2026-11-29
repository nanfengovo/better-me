import {
  extractGroundedQuantities,
  findUncitedQuantities,
  type GroundedQuantity,
} from "../ai/grounding.js";

/**
 * Deterministic Rewrite Fact-Preservation Guard (Zero-LLM).
 *
 * Delegates quantity extraction and multiset comparison to the unified
 * `@better-me/core/grounding` engine:
 * - Normalizes equivalent numeric claims (`1,500` === `1.5k`, `50%` === `50 percent`, `2万` === `20k`, `2万QPS` === `20k QPS`)
 * - Separates currencies (`¥`/CNY vs `JP¥`/JPY vs `$`/USD vs `€`/EUR vs `£`/GBP)
 * - Detects Chinese numeral fabrications (`三成`, `五人`, `两倍`, `翻番`, `一半`)
 * - Ignores version numbers (`Python 3`, `Node 24`, `.NET 8`, `Vue 3`, `v2.1`, `HTTP/2`, `P99`)
 *   and date-like years (`2023-05`, `Jan 2024`, `2023年`, `2022 - 2024`)
 * - Uses multiset comparison so citing one "30%" cannot ground two "30%" claims
 */

export interface NumericClaim {
  /** Raw matched surface text, e.g. "99.9%", "3倍", "$2.5M". */
  raw: string;
  /** Canonical comparison key combining semantic unit kind + normalized numeric value. */
  key: string;
  /** Normalized numeric magnitude. */
  value: number;
  /** Canonical unit bucket (`%`, `x`, `USD`, `CNY`, `JPY`, `EUR`, `ms`, `s`, `gb`, `qps`, etc. or empty string). */
  kind: string;
}

export interface RewritePreservationInput {
  sourceText: string;
  candidateText: string;
  /** Optional extra user-confirmed fact texts (e.g. user supplement or parent experience claims). */
  additionalFactTexts?: readonly string[];
}

export interface RewritePreservationReport {
  /** True when the candidate introduces zero novel numeric claims beyond allowed sources. */
  ok: boolean;
  /** Raw novel numeric claims introduced in `candidateText`. */
  novelNumbers: string[];
  /** Canonical keys of novel numeric claims. */
  novelKeys: string[];
  /** Raw numeric claims present in source (+ additionalFactTexts). */
  sourceNumbers: string[];
  /** Raw numeric claims present in candidateText. */
  candidateNumbers: string[];
  summary: {
    zh: string;
    en: string;
  };
}

const REWRITE_EXTRACT_OPTIONS = {
  ignoreVersionsAndDates: true,
  collapseGenericUnits: true,
} as const;

function toNumericClaim(q: GroundedQuantity): NumericClaim {
  return {
    raw: q.raw,
    key: q.key,
    value: q.value,
    kind: q.kind,
  };
}

/**
 * Extract normalized numeric claims from text, ignoring version numbers and dates.
 */
export function extractNumericClaims(text: string): NumericClaim[] {
  return extractGroundedQuantities(text, REWRITE_EXTRACT_OPTIONS).map(toNumericClaim);
}

/**
 * Deterministically verify that `candidateText` does not introduce novel numeric claims
 * absent from `sourceText` (and any explicitly confirmed `additionalFactTexts`).
 */
export function checkRewriteFactPreservation(input: RewritePreservationInput): RewritePreservationReport {
  const allowedSources = [input.sourceText, ...(input.additionalFactTexts ?? [])].filter(Boolean);
  const sourceClaims = allowedSources.flatMap((text) => extractNumericClaims(text));
  const candidateClaims = extractNumericClaims(input.candidateText);
  const uncited = findUncitedQuantities(
    input.candidateText,
    allowedSources,
    allowedSources,
    REWRITE_EXTRACT_OPTIONS,
  );

  const uniqueNovel = [...new Set(uncited.map((c) => c.raw))];
  const uniqueNovelKeys = [...new Set(uncited.map((c) => c.key))];
  const ok = uniqueNovel.length === 0;

  return {
    ok,
    novelNumbers: uniqueNovel,
    novelKeys: uniqueNovelKeys,
    sourceNumbers: sourceClaims.map((c) => c.raw),
    candidateNumbers: candidateClaims.map((c) => c.raw),
    summary: ok
      ? {
          zh: "数值保真检查通过，未检测到原文外的新增数字。",
          en: "Numeric grounding check passed — no novel numbers introduced.",
        }
      : {
          zh: `检测到 ${uniqueNovel.length} 处原文未出现的新增数字：${uniqueNovel.join("、")}。请核实是否有真实依据后再采用。`,
          en: `Detected ${uniqueNovel.length} novel number(s) not in the source: ${uniqueNovel.join(", ")}. Verify against real facts before applying.`,
        },
  };
}
