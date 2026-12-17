import { extractGroundedQuantities, verifyGroundedRewrite } from "./grounding.js";
// Unified grounding implementation lives in ./grounding.ts.
// This module re-exports the writing-grounding surface for backwards compatibility.
export {
  parseChineseInteger,
  hasUncitedWritingNumber,
  claimsWritingImplementation,
  isDesignOnlyContribution,
  hasUnbackedWritingScope,
  hasUnbackedStrongerClaims,
  findUncitedQuantities,
  extractGroundedQuantities,
  extractMetricFromText,
  verifyGroundedRewrite,
  type GroundedQuantity,
  type GroundingExtractOptions,
  type GroundedRewriteCheckResult,
} from "./grounding.js";

// A benchmark must not silently become a production result, even if its numbers are unchanged.
const measurementConditions = [
  /预发布|预生产|\b(?:staging|pre[- ]?production)\b/i,
  /压测|压力测试|\b(?:load|stress)[ -]test(?:ing)?\b/i,
  /仿真|模拟环境|\bsimulat(?:ion|ed)\b/i,
  /测试环境|测试库|沙盒|\b(?:sandbox|test environment)\b/i,
  /基准测试|\bbenchmark\b/i,
];
const supportingRole = /协助|配合|辅助|在.{0,15}指导下|\b(?:helped|assisted|supported|under supervision)\b/i;
const directRole = /负责|主导|独立|实现|开发|交付|\b(?:owned|led|implemented|developed|built|delivered)\b/i;
const releaseTerms = /生产环境|线上|生产部署|正式环境|\bproduction\b/gi;
function normalizeScope(value: string) {
  return value.replace(/预生产(?:环境)?/g, "预发布").replace(/\bpre[- ]?production\b/gi, "staging").replace(releaseTerms, "上线");
}
export function unsupportedResumeWording(text: string, originals: readonly string[], allowNumbers = false) {
  if (originals.includes(text)) return false;
  // Removing unrelated assisted work must not block keeping a separate, explicit responsibility.
  const directClause = /^(?:负责|主导|独立|owned\b|led\b)/i.test(text) && originals.some(original =>
    original.split(/[，,；;。\n]/).some(part => part.trim() === text.replace(/[。.]$/, "").trim()));
  const result = verifyGroundedRewrite(normalizeScope(text), originals.map(normalizeScope));
  return result.unbackedScope || result.unbackedImplementation || result.unbackedStrongerClaims ||
    (!allowNumbers && result.uncitedNumbers.length > 0) ||
    (!directClause && originals.some(source => supportingRole.test(source)) && !supportingRole.test(text) && directRole.test(text)) ||
    (measurementConditions.some(condition => originals.some(source => condition.test(source)) && !condition.test(text))
      && (extractGroundedQuantities(text).length > 0 || /[一二三四五六七八九十]成/.test(text)));
}
