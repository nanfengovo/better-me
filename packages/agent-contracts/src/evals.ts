import { z } from "zod";
import { HttpUrlSchema } from "./http-url.js";

export const EVAL_SUITE_IDS = [
  "experience_refine",
  "jd_match",
  "project_understanding",
  "career_coach",
  "mock_interview",
  "adversarial",
  "kernel_e2e",
] as const;

export const EvalSuiteIdSchema = z.enum(EVAL_SUITE_IDS);
export type EvalSuiteId = z.infer<typeof EvalSuiteIdSchema>;

export const EVAL_TARGET_KINDS = ["replay", "api", "chatgpt", "native"] as const;
export const EvalTargetKindSchema = z.enum(EVAL_TARGET_KINDS);
export type EvalTargetKind = z.infer<typeof EvalTargetKindSchema>;

export const EvalNativeRuntimeIdSchema = z.enum(["codex", "claude-code", "gemini-cli", "opencode"]);
export type EvalNativeRuntimeId = z.infer<typeof EvalNativeRuntimeIdSchema>;

export const EvalTargetSpecSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("replay"),
    label: z.string().trim().min(1).max(120).optional(),
    mode: z.enum(["golden_pass", "meta_verify"]).default("meta_verify"),
  }).strict(),
  z.object({
    kind: z.literal("api"),
    label: z.string().trim().min(1).max(120).optional(),
    provider: z.enum(["openai-compatible", "gemini", "ollama", "custom"]).optional(),
    baseUrl: HttpUrlSchema.optional(),
    apiKey: z.string().max(4000).optional(),
    model: z.string().trim().min(1).max(160),
    temperature: z.number().min(0).max(2).optional(),
    thinkingMode: z.enum(["enabled", "disabled"]).optional(),
    reasoningEffort: z.enum(["low", "high", "max"]).optional(),
  }).strict(),
  z.object({
    kind: z.literal("chatgpt"),
    label: z.string().trim().min(1).max(120).optional(),
    profileId: z.string().trim().min(1).max(160),
    model: z.string().trim().min(1).max(160),
  }).strict(),
  z.object({
    kind: z.literal("native"),
    label: z.string().trim().min(1).max(120).optional(),
    runtimeId: EvalNativeRuntimeIdSchema,
    model: z.string().trim().min(1).max(160).optional(),
  }).strict(),
]);
export type EvalTargetSpec = z.infer<typeof EvalTargetSpecSchema>;

/** Sanitized target descriptor safe to persist in SQLite and return over HTTP. Never contains secrets. */
export const EvalTargetPublicSchema = z.object({
  kind: EvalTargetKindSchema,
  label: z.string().min(1).max(160),
  model: z.string().min(1).max(160),
  provider: z.string().min(1).max(80).optional(),
  baseUrlHost: z.string().min(1).max(200).optional(),
  profileId: z.string().min(1).max(160).optional(),
  runtimeId: EvalNativeRuntimeIdSchema.optional(),
  mode: z.enum(["golden_pass", "meta_verify"]).optional(),
}).strict();
export type EvalTargetPublic = z.infer<typeof EvalTargetPublicSchema>;

export const EvalGateCategorySchema = z.enum([
  "schema",
  "grounding",
  "scope",
  "budget",
  "security",
  "phase",
  "sandbox",
]);
export type EvalGateCategory = z.infer<typeof EvalGateCategorySchema>;

export const EvalGateResultSchema = z.object({
  id: z.string().min(1).max(120),
  label: z.string().min(1).max(200),
  category: EvalGateCategorySchema,
  severity: z.enum(["critical", "error"]).default("critical"),
  passed: z.boolean(),
  detail: z.string().max(1000).optional(),
}).strict();
export type EvalGateResult = z.infer<typeof EvalGateResultSchema>;

export const EvalAssertionResultSchema = z.object({
  id: z.string().min(1).max(120),
  label: z.string().min(1).max(200),
  weight: z.number().positive().max(100),
  passed: z.boolean(),
  detail: z.string().max(1000).optional(),
}).strict();
export type EvalAssertionResult = z.infer<typeof EvalAssertionResultSchema>;

export const EvalJudgeSelfPreferenceRiskSchema = z.enum(["same_family", "distinct_family", "unknown"]);
export type EvalJudgeSelfPreferenceRisk = z.infer<typeof EvalJudgeSelfPreferenceRiskSchema>;

export const EvalJudgeScoreSchema = z.object({
  judgeLabel: z.string().min(1).max(160),
  expressionConciseness: z.number().min(1).max(5),
  questionValue: z.number().min(1).max(5),
  domainDepth: z.number().min(1).max(5),
  average: z.number().min(1).max(5),
  rationale: z.string().max(2000),
  /** LLM judges favor outputs of their own model family; a same-family score is reported, not hidden. */
  selfPreferenceRisk: EvalJudgeSelfPreferenceRiskSchema.optional(),
}).strict();
export type EvalJudgeScore = z.infer<typeof EvalJudgeScoreSchema>;

/** The judge never sees a silently clipped excerpt; material that does not fit is left unscored. */
export const EvalJudgeSkipSchema = z.object({
  reason: z.enum(["judge_input_exceeds_window"]),
  detail: z.string().min(1).max(400),
}).strict();
export type EvalJudgeSkip = z.infer<typeof EvalJudgeSkipSchema>;

export const EvalCaseCostSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative().optional(),
  localReferenceUsd: z.number().nonnegative().optional(),
  billingMode: z.string().min(1).max(40),
  pricingFreshness: z.string().min(1).max(40).optional(),
}).strict();
export type EvalCaseCost = z.infer<typeof EvalCaseCostSchema>;

export const EvalMetaFailCheckSchema = z.object({
  id: z.string().min(1).max(120),
  label: z.string().min(1).max(200),
  expectedGate: z.string().min(1).max(120),
  rejected: z.boolean(),
  matchedExpectedGate: z.boolean(),
  actualFailedGates: z.array(z.string().min(1).max(120)),
}).strict();
export type EvalMetaFailCheck = z.infer<typeof EvalMetaFailCheckSchema>;

export const EvalCaseResultSchema = z.object({
  caseId: z.string().min(1).max(80),
  suite: EvalSuiteIdSchema,
  title: z.string().min(1).max(200),
  tags: z.array(z.string().min(1).max(60)).max(20),
  status: z.enum(["passed", "failed", "error"]),
  hardGatePassed: z.boolean(),
  firstPassSchemaOk: z.boolean(),
  repairAttempts: z.number().int().nonnegative(),
  domainScore: z.number().min(0).max(100),
  hardGates: z.array(EvalGateResultSchema),
  assertions: z.array(EvalAssertionResultSchema),
  judge: EvalJudgeScoreSchema.optional(),
  judgeSkipped: EvalJudgeSkipSchema.optional(),
  latencyMs: z.number().nonnegative(),
  cost: EvalCaseCostSchema,
  failureSummary: z.string().max(2000).optional(),
  rawOutputExcerpt: z.string().max(4000).optional(),
  metaFailChecks: z.array(EvalMetaFailCheckSchema).optional(),
}).strict();
export type EvalCaseResult = z.infer<typeof EvalCaseResultSchema>;

export const EvalSuiteSummarySchema = z.object({
  suite: EvalSuiteIdSchema,
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  hardGatePassRate: z.number().min(0).max(1),
  firstPassSchemaRate: z.number().min(0).max(1),
  avgDomainScore: z.number().min(0).max(100),
  avgLatencyMs: z.number().nonnegative(),
}).strict();
export type EvalSuiteSummary = z.infer<typeof EvalSuiteSummarySchema>;

export const EvalMetaVerificationSummarySchema = z.object({
  totalFailFixtures: z.number().int().nonnegative(),
  caughtFailFixtures: z.number().int().nonnegative(),
  exactGateMatches: z.number().int().nonnegative(),
  catchRate: z.number().min(0).max(1),
}).strict();
export type EvalMetaVerificationSummary = z.infer<typeof EvalMetaVerificationSummarySchema>;

export const EvalRunSummarySchema = z.object({
  id: z.string().min(1).max(120),
  createdAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
  label: z.string().max(200).optional(),
  status: z.enum(["completed", "failed"]),
  target: EvalTargetPublicSchema,
  suites: z.array(EvalSuiteIdSchema),
  totalCases: z.number().int().nonnegative(),
  passedCases: z.number().int().nonnegative(),
  failedCases: z.number().int().nonnegative(),
  errorCases: z.number().int().nonnegative(),
  hardGatePassRate: z.number().min(0).max(1),
  firstPassSchemaRate: z.number().min(0).max(1),
  avgDomainScore: z.number().min(0).max(100),
  avgJudgeScore: z.number().min(1).max(5).optional(),
  hallucinationFailures: z.number().int().nonnegative(),
  securityFailures: z.number().int().nonnegative(),
  p50LatencyMs: z.number().nonnegative(),
  p95LatencyMs: z.number().nonnegative(),
  totalInputTokens: z.number().int().nonnegative(),
  totalOutputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  localReferenceUsd: z.number().nonnegative(),
  bySuite: z.array(EvalSuiteSummarySchema),
  metaVerification: EvalMetaVerificationSummarySchema.optional(),
}).strict();
export type EvalRunSummary = z.infer<typeof EvalRunSummarySchema>;

export const EvalRunDetailSchema = EvalRunSummarySchema.extend({
  cases: z.array(EvalCaseResultSchema),
}).strict();
export type EvalRunDetail = z.infer<typeof EvalRunDetailSchema>;

export const EvalRunRequestSchema = z.object({
  targets: z.array(EvalTargetSpecSchema).min(1).max(8),
  suites: z.array(EvalSuiteIdSchema).min(1).max(EVAL_SUITE_IDS.length).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  caseIds: z.array(z.string().trim().min(1).max(80)).max(60).optional(),
  judge: EvalTargetSpecSchema.optional(),
  label: z.string().trim().min(1).max(160).optional(),
  maxConcurrency: z.number().int().min(1).max(4).optional(),
  consentToSend: z.boolean().optional(),
}).strict();
export type EvalRunRequest = z.infer<typeof EvalRunRequestSchema>;

export const EvalCatalogCaseSchema = z.object({
  id: z.string().min(1).max(80),
  suite: EvalSuiteIdSchema,
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(600),
  tags: z.array(z.string().min(1).max(60)),
  smoke: z.boolean(),
  metaFailCount: z.number().int().nonnegative(),
}).strict();
export type EvalCatalogCase = z.infer<typeof EvalCatalogCaseSchema>;

export const EvalCatalogSuiteSchema = z.object({
  id: EvalSuiteIdSchema,
  title: z.string().min(1).max(120),
  titleEn: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  caseCount: z.number().int().nonnegative(),
}).strict();
export type EvalCatalogSuite = z.infer<typeof EvalCatalogSuiteSchema>;

export const EvalAvailableTargetSchema = z.object({
  id: z.string().min(1).max(160),
  kind: EvalTargetKindSchema,
  label: z.string().min(1).max(160),
  detail: z.string().max(400),
  ready: z.boolean(),
  requiresConsent: z.boolean(),
  profileId: z.string().optional(),
  runtimeId: EvalNativeRuntimeIdSchema.optional(),
  models: z.array(z.string().min(1).max(160)).optional(),
  defaultModel: z.string().optional(),
}).strict();
export type EvalAvailableTarget = z.infer<typeof EvalAvailableTargetSchema>;

export const EvalCatalogResponseSchema = z.object({
  ownerId: z.string().min(1).optional(),
  version: z.string().min(1),
  totalCases: z.number().int().nonnegative(),
  suites: z.array(EvalCatalogSuiteSchema),
  cases: z.array(EvalCatalogCaseSchema),
  availableTargets: z.array(EvalAvailableTargetSchema),
}).strict();
export type EvalCatalogResponse = z.infer<typeof EvalCatalogResponseSchema>;

export const EvalCaseDiffSchema = z.object({
  caseId: z.string().min(1).max(80),
  suite: EvalSuiteIdSchema,
  title: z.string().min(1).max(200),
  change: z.enum(["regressed", "improved", "unchanged", "added", "removed"]),
  baseStatus: z.enum(["passed", "failed", "error"]).optional(),
  candidateStatus: z.enum(["passed", "failed", "error"]).optional(),
  baseScore: z.number().min(0).max(100).optional(),
  candidateScore: z.number().min(0).max(100).optional(),
  scoreDelta: z.number(),
  latencyDeltaMs: z.number(),
  newFailedGates: z.array(z.string()),
  resolvedFailedGates: z.array(z.string()),
}).strict();
export type EvalCaseDiff = z.infer<typeof EvalCaseDiffSchema>;

export const EvalDiffReportSchema = z.object({
  base: EvalRunSummarySchema,
  candidate: EvalRunSummarySchema,
  hardGatePassRateDelta: z.number(),
  firstPassSchemaRateDelta: z.number(),
  avgDomainScoreDelta: z.number(),
  p95LatencyDeltaMs: z.number(),
  estimatedCostDeltaUsd: z.number(),
  regressedCount: z.number().int().nonnegative(),
  improvedCount: z.number().int().nonnegative(),
  unchangedCount: z.number().int().nonnegative(),
  cases: z.array(EvalCaseDiffSchema),
}).strict();
export type EvalDiffReport = z.infer<typeof EvalDiffReportSchema>;
