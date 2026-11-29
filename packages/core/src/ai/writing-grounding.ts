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
