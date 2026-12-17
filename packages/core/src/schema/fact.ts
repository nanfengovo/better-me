import { z } from "zod";
import { LocalizedStringSchema } from "./locale.js";

/** Quantified claim — AI must not invent numbers; user confirms. */
export const MetricSchema = z.object({
  value: z.number().finite(),
  unit: z.string().min(1),
  /** What was measured against (required for non-hollow STAR). */
  baseline: z.string().optional(),
  /** Causal chain: how the action produced the metric. */
  causal: z.string().optional(),
  confirmed: z.boolean().default(false),
});

export type Metric = z.infer<typeof MetricSchema>;

export const StandardFactClaimKinds = ["action", "metric", "note", "pitfall", "interview"] as const;
export type StandardFactClaimKind = typeof StandardFactClaimKinds[number];

/**
 * Three-tier contribution ownership calibration:
 * - `hand-coded`: Personally designed & implemented in production/codebase.
 * - `team-slice`: Individual engineering slice within a larger team outcome.
 * - `ai-assisted-spec`: Spec-driven architecture/product ownership delivered with AI coding agents.
 */
export const FactOwnershipLevels = ["hand-coded", "team-slice", "ai-assisted-spec"] as const;
export const FactOwnershipSchema = z.enum(FactOwnershipLevels);
export type FactOwnership = z.infer<typeof FactOwnershipSchema>;

export const FactClaimSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  text: LocalizedStringSchema,
  metric: MetricSchema.optional(),
  ownership: FactOwnershipSchema.optional(),
  /** Local provenance for idempotent, user-approved repository additions. */
  repoEvidenceDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /** Capability tags for future skill-gap matrix. */
  tags: z.array(z.string()).default([]),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
});

export type FactClaimKind = StandardFactClaimKind | (string & {});
export type FactClaim = Omit<z.infer<typeof FactClaimSchema>, "kind"> & {
  kind: FactClaimKind;
};

export const ExperienceSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["work", "opensource", "education", "other"]),
  org: LocalizedStringSchema,
  title: LocalizedStringSchema,
  /** YYYY-MM */
  start: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "日期无效：请填写 YYYY-MM 月份。"),
  /** YYYY-MM or null = present */
  end: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "日期无效：请填写 YYYY-MM 月份。")
    .nullable(),
  projectName: LocalizedStringSchema.optional(),
  url: z.string().url().optional(),
  ownership: FactOwnershipSchema.optional(),
  techStack: z.array(z.string()).default([]),
  claims: z.array(FactClaimSchema).default([]),
}).refine((experience) => experience.end === null || experience.end >= experience.start, {
  message: "日期无效：结束月份不能早于起始月份。", path: ["end"],
});

export type Experience = z.infer<typeof ExperienceSchema>;

export const ProfileSchema = z.object({
  displayName: LocalizedStringSchema,
  headline: LocalizedStringSchema.optional(),
  avatarUrl: z.string().optional(),
  avatarBbox: z.array(z.number()).optional(),
  yearsOfExperience: z.number().nonnegative().optional(),
  education: LocalizedStringSchema.optional(),
  location: LocalizedStringSchema.optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  links: z
    .array(
      z.object({
        label: z.string(),
        url: z.string().url(),
      }),
    )
    .default([]),
  /** Soft signals for later coach — not hard truths. */
  traits: z.array(z.string()).default([]),
  traitTranslations: z.record(z.string(), z.string()).optional(),
  targetRoles: z.array(LocalizedStringSchema).default([]),
  constraints: z.array(z.string()).default([]),
  salaryRange: z
    .object({
      minK: z.number(),
      maxK: z.number(),
      currency: z.string().default("CNY"),
    })
    .optional(),
});

export type Profile = z.infer<typeof ProfileSchema>;

/** Non-PII physical PDF text-layer & link preflight telemetry captured on import. */
export const PdfAtsPreflightSummarySchema = z.object({
  numPages: z.number().int().nonnegative(),
  extractedCharCount: z.number().int().nonnegative(),
  clickableLinkCount: z.number().int().nonnegative(),
  vectorPathOpCount: z.number().int().nonnegative(),
  rasterImageOpCount: z.number().int().nonnegative(),
  fontTextOpCount: z.number().int().nonnegative(),
  diagnosis: z.enum(["ok", "vector_outlined", "scanned_image", "sparse_text"]),
  severity: z.enum(["ok", "warn", "critical"]),
});

export type PdfAtsPreflightSummary = z.infer<typeof PdfAtsPreflightSummarySchema>;

/** Import evidence for review; excluded from the projected resume. */
export const ResumeImportSourceSchema = z.object({
  fileName: z.string().min(1),
  importedAt: z.string().datetime(),
  /** File metadata is a hint only; it is not the date the user says the contents cover. */
  fileModifiedAt: z.string().datetime().optional(),
  rawText: z.string(),
  /** Model transcription is a review aid, not ground truth from the original image. */
  ocrText: z.string().optional(),
  unparsedLines: z.array(z.string()),
  /** Physical PDF text-layer & clickable link diagnosis (retained even when OCR rescued text). */
  pdfAtsPreflight: PdfAtsPreflightSummarySchema.optional(),
});

export type ResumeImportSource = z.infer<typeof ResumeImportSourceSchema>;

/** An explicitly reviewed long-term user statement is not independently
 * verified evidence and is never projected into a resume automatically. */
export const PersonalStatementSchema = z.object({
  id: z.string().min(1).max(500), text: z.string().trim().min(1).max(12000),
  kind: z.literal("user_statement"), taskId: z.string().min(1).max(300),
  evidence: z.array(z.object({ id: z.string().min(1).max(300), hash: z.string().min(1).max(300),
    excerpt: z.string().max(12000), label: z.string().max(500), kind: z.enum(["job", "resume", "user_statement", "source", "design"]),
  }).strict()).min(1).max(40),
  approvedAt: z.string().datetime(),
  validFrom: z.string().datetime().optional(), validUntil: z.string().datetime().optional(),
  supersedes: z.string().min(1).max(500).optional(),
  inventoryBinding: z.object({
    documentId: z.string().min(1).max(512), resumeId: z.string().min(1).max(512),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/), groupId: z.string().min(1).max(512),
    experienceId: z.string().min(1).max(512).optional(),
  }).strict().optional(),
}).strict().refine(
  row => row.validUntil === undefined || Date.parse(row.validUntil) > Date.parse(row.validFrom ?? row.approvedAt),
  { message: "Statement validity must end after it begins", path: ["validUntil"] },
);
export type PersonalStatement = z.infer<typeof PersonalStatementSchema>;

/** Read what was known at recordedAt about facts effective at validAt.
 * A correction closes the replaced assertion from its own effective date. */
export function activePersonalStatements(
  statements: readonly PersonalStatement[] = [],
  point?: { validAt: string; recordedAt: string },
): PersonalStatement[] {
  const validAt = point ? Date.parse(point.validAt) : Date.now();
  const recordedAt = point ? Date.parse(point.recordedAt) : validAt;
  if (!Number.isFinite(validAt) || !Number.isFinite(recordedAt)) throw Error("invalid_fact_temporal_query");
  const knownAndStarted = statements.filter(row =>
    (!point || Date.parse(row.approvedAt) <= recordedAt) &&
    (row.validFrom ? Date.parse(row.validFrom) <= validAt : !point || Date.parse(row.approvedAt) <= validAt));
  const superseded = new Set<string>();
  for (const { id, supersedes } of knownAndStarted) {
    if (supersedes && supersedes !== id) superseded.add(supersedes);
  }
  return knownAndStarted.filter(row => !superseded.has(row.id) && (!row.validUntil || Date.parse(row.validUntil) > validAt));
}

export const FactBaseSchema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: z.string().datetime(),
  profile: ProfileSchema,
  skills: z.array(z.string()).optional(),
  experiences: z.array(ExperienceSchema).default([]),
  importSource: ResumeImportSourceSchema.optional(),
  personalStatements: z.array(PersonalStatementSchema).max(2000).optional(),
});

export type FactBase = z.infer<typeof FactBaseSchema>;

export function parseFactBase(data: unknown): FactBase {
  return FactBaseSchema.parse(data);
}

export function safeParseFactBase(data: unknown) {
  return FactBaseSchema.safeParse(data);
}
