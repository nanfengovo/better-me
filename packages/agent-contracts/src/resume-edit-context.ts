import { z } from "zod";

export const FactOwnershipLevelSchema = z.enum(["hand-coded", "team-slice", "ai-assisted-spec"]);
export type FactOwnershipLevel = z.infer<typeof FactOwnershipLevelSchema>;

/** Stable, allow-listed resume fields an Agent proposal may target. */
export const ResumeProposalTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("profile_headline"), locale: z.enum(["zh", "en"]) }),
  z.object({
    kind: z.literal("claim_text"),
    experienceId: z.string().min(1).max(160),
    claimId: z.string().min(1).max(160),
    locale: z.enum(["zh", "en"]),
  }),
]);
export type ResumeProposalTarget = z.infer<typeof ResumeProposalTargetSchema>;

const ResumeEditFieldSchema = z.object({
  targetRef: ResumeProposalTargetSchema,
  text: z.string().min(1).max(12_000),
});

/** Non-PII physical PDF text-layer & clickable link preflight summary. */
export const PdfAtsPreflightDiagnosticSchema = z.object({
  numPages: z.number().int().nonnegative().max(100),
  extractedCharCount: z.number().int().nonnegative(),
  clickableLinkCount: z.number().int().nonnegative(),
  vectorPathOpCount: z.number().int().nonnegative(),
  rasterImageOpCount: z.number().int().nonnegative(),
  fontTextOpCount: z.number().int().nonnegative(),
  diagnosis: z.enum(["ok", "vector_outlined", "scanned_image", "sparse_text"]),
  severity: z.enum(["ok", "warn", "critical"]),
}).strict();
export type PdfAtsPreflightDiagnostic = z.infer<typeof PdfAtsPreflightDiagnosticSchema>;

/** Deterministic cross-audit findings comparing authorized resume facts against user-scanned local repositories. */
export const RepoCrossAuditSummarySchema = z.object({
  omittedHighValueProjects: z.array(z.string().max(360)).max(8).default([]),
  stackAndTimelineMismatches: z.array(z.string().max(360)).max(8).default([]),
  understatedMechanisms: z.array(z.string().max(400)).max(10).default([]),
  recommendedTrackOrdering: z.array(z.string().max(360)).max(4).default([]),
}).strict();
export type RepoCrossAuditSummary = z.infer<typeof RepoCrossAuditSummarySchema>;

/** Deterministic, PII-free career & ATS diagnostic signals derived locally from authorized resume facts. */
export const CareerDiagnosticSnapshotSchema = z.object({
  referenceDate: z.string().max(32).optional(),
  yearsOfExperience: z.number().nonnegative().max(80).optional(),
  location: z.string().max(160).optional(),
  educationSummary: z.string().max(400).optional(),
  salaryExpectationTag: z.string().max(120).optional(),
  candidateConstraints: z.array(z.string().max(200)).max(20).optional(),
  hasPhotoVisible: z.boolean().default(false),
  estimatedPages: z.number().int().min(1).max(20).optional(),
  sparseTrailingPageWarning: z.boolean().optional(),
  headerAntiPatterns: z.array(z.string().max(320)).max(12).default([]),
  timelineSignals: z.array(z.string().max(360)).max(20).default([]),
  onsiteStigmaSignals: z.array(z.string().max(360)).max(12).default([]),
  educationSignals: z.array(z.string().max(360)).max(8).default([]),
  portfolioAssets: z.array(z.string().max(360)).max(12).default([]),
  pdfAtsPreflight: PdfAtsPreflightDiagnosticSchema.optional(),
  bilingualConflicts: z.array(z.string().max(360)).max(12).optional(),
  credibilityRisks: z.array(z.string().max(360)).max(12).optional(),
  repoCrossAudit: RepoCrossAuditSummarySchema.optional(),
});
export type CareerDiagnosticSnapshot = z.infer<typeof CareerDiagnosticSnapshotSchema>;

/** Whitelisted, non-contact resume context shared only after an explicit user action. */
export const ResumeEditContextSchema = z.object({
  locale: z.enum(["zh", "en"]),
  profile: z.object({ headline: ResumeEditFieldSchema.optional(), skills: z.array(z.string().max(300)).max(200) }),
  experiences: z.array(z.object({
    id: z.string().min(1).max(160),
    type: z.enum(["work", "opensource", "education", "other"]),
    organization: z.string().max(500),
    title: z.string().max(500),
    start: z.string().max(32).optional(),
    end: z.string().max(32).nullable().optional(),
    tenureMonths: z.number().int().nonnegative().max(600).optional(),
    projectName: z.string().max(500).optional(),
    ownership: FactOwnershipLevelSchema.optional(),
    techStack: z.array(z.string().max(120)).max(60).optional(),
    hasPublicRepoUrl: z.boolean().optional(),
    claims: z.array(z.object({
      targetRef: ResumeProposalTargetSchema,
      kind: z.string().max(100),
      text: z.string().min(1).max(12_000),
      ownership: FactOwnershipLevelSchema.optional(),
      metricConfirmed: z.boolean().optional(),
      tags: z.array(z.string().max(120)).max(40),
    })).max(120),
  })).max(80),
  diagnostics: CareerDiagnosticSnapshotSchema.optional(),
}).superRefine((value, context) => {
  if (JSON.stringify(value).length > 80_000) {
    context.addIssue({ code: "custom", message: "resume edit context exceeds 80KB" });
  }
});
export type ResumeEditContext = z.infer<typeof ResumeEditContextSchema>;
