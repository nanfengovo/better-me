import { z } from "zod";
import { HttpUrlSchema, SourceDefinitionSchema, TimestampSchema } from "@better-me/opportunities";
import { SourceRecordLocationSchema } from "./contracts.js";

const term = z.string().trim().min(1).max(120).refine(value => !/[\p{Cc}\p{Cs}]/u.test(value));
const criteriaFields = {
  role: z.union([term, z.literal("")]),
  skills: z.array(term).max(12),
  secondarySkills: z.array(term).max(16).optional(),
  region: term.optional(),
  preferLowTravel: z.boolean().optional(),
  preferForeignEmployer: z.boolean().optional(),
  preferBoutiqueEmployer: z.boolean().optional(),
  preferProductOwnership: z.boolean().optional(),
  avoidStrictDegree: z.boolean().optional(),
};
const hasCriteria = (input: { role: string; skills: string[] }) => Boolean(input.role || input.skills.length);
export const OfficialJobCriteriaSchema = z.object(criteriaFields).strict().refine(hasCriteria, "Provide a target role or at least one primary skill.");
export const DiscoverOfficialJobsInputSchema = z.object({ ...criteriaFields, resumeBlockedUrl: HttpUrlSchema.optional(), continueDiscovery: z.uuid().optional() }).strict()
  .refine(hasCriteria, "Provide a target role or at least one primary skill.")
  .refine(input => !input.resumeBlockedUrl || Boolean(input.continueDiscovery), "Resume requires an existing discovery.");
export type DiscoverOfficialJobsInput = z.infer<typeof DiscoverOfficialJobsInputSchema>;
export const OfficialJobDiscoveryCandidateSchema = z.object({
  candidateId: z.string().min(1).max(100).optional(),
  url: HttpUrlSchema, urlAliases: z.array(HttpUrlSchema).max(16).optional(), title: z.string().min(1).max(1000), company: z.string().min(1).max(500).optional(),
  companyWebsite: HttpUrlSchema.refine(value => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && url.hostname.includes(".")
      && !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) && !/(?:^|\.)(?:localhost|local|internal|lan|invalid|test)$/.test(url.hostname)
      && !url.hostname.endsWith(".home.arpa");
  }).optional(),
  location: z.string().max(5000).optional(), locations: z.array(SourceRecordLocationSchema).max(1000).optional(),
  workMode: z.enum(["on-site", "hybrid", "remote", "unknown"]).optional(), jobId: z.string().max(1000).optional(),
  description: z.string().max(60_000).optional(), verification: z.enum(["official-detail", "unverified-lead"]),
  verificationEvidence: z.string().max(2000).optional(), detailEvidenceUrl: HttpUrlSchema.optional(), matchedSkills: z.array(term).max(28),
  relatedSkills: z.array(term).max(8).optional(),
  travel: z.enum(["unknown", "not-required", "low-frequency", "required", "mentioned"]), travelEvidence: z.string().max(1000).optional(),
  educationGate: z.enum(["unknown", "friendly", "not-mentioned", "flexible", "strict"]).optional(), educationEvidence: z.string().max(1000).optional(),
  companyScale: z.enum(["unknown", "boutique", "enterprise"]).optional(), companyScaleEvidence: z.string().max(1000).optional(),
  employerNature: z.enum(["foreign-disclosed", "unknown"]).optional(), employerNatureEvidence: z.string().max(1000).optional(),
  employerGroup: z.object({ name: term, headquarters: term, evidenceUrl: HttpUrlSchema, evidenceKind: z.literal("public-entity").optional() }).strict().optional(),
  discoveryEvidenceUrl: HttpUrlSchema.optional(),
  discoveryRound: z.number().int().positive().optional(),
  sourceProposal: SourceDefinitionSchema.refine(s => !s.enabled && s.status === "needs-review" && s.capabilities.includes("list-jobs")).optional(),
  availability: z.enum(["unknown", "open"]), sourceId: z.string().max(300).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.verification === "unverified-lead" && (value.candidateId || value.sourceProposal || value.urlAliases?.length))
    ctx.addIssue({ code: "custom", message: "Unverified search leads cannot be imported or proposed as job sources." });
  if (value.employerNature === "foreign-disclosed" && !value.employerNatureEvidence?.trim())
    ctx.addIssue({ code: "custom", message: "Employer identity disclosure requires a source excerpt." });
  if (value.travel !== "unknown" && !value.travelEvidence?.trim())
    ctx.addIssue({ code: "custom", message: "Travel labels require a source excerpt." });
  if (value.educationGate && !["unknown", "not-mentioned"].includes(value.educationGate) && !value.educationEvidence?.trim())
    ctx.addIssue({ code: "custom", message: "Explicit education gate labels require a source excerpt." });
  if (value.companyScale && value.companyScale !== "unknown" && !value.companyScaleEvidence?.trim())
    ctx.addIssue({ code: "custom", message: "Company scale labels require a source excerpt." });
  if (value.verification === "official-detail" && (!value.company || !value.description || !value.verificationEvidence))
    ctx.addIssue({ code: "custom", message: "An official detail requires employer, job text and source evidence." });
});
export type OfficialJobDiscoveryCandidate = z.infer<typeof OfficialJobDiscoveryCandidateSchema>;
export const OfficialDiscoveryProgressSchema = z.object({
  sessionId: z.uuid(), round: z.number().int().nonnegative(), checkedPages: z.number().int().nonnegative(),
  newCompanies: z.number().int().nonnegative(), pendingPages: z.number().int().nonnegative(), canContinue: z.boolean(),
  nextRetryAt: z.number().int().nonnegative().optional(),
  blockedPages: z.array(z.object({
    url: HttpUrlSchema, reason: z.enum(["needs-auth", "needs-human-verification"]),
    canRetry: z.boolean(),
  }).strict()).max(28).optional(),
}).strict();
export const OfficialJobClosureEvidenceSchema = z.object({
  url: HttpUrlSchema, aliases: z.array(HttpUrlSchema).max(4).optional(), evidenceUrl: HttpUrlSchema, observedAt: TimestampSchema,
  reason: z.enum(["posting-not-published", "applications-disabled", "expired", "page-disclosure", "repeated-not-found"]),
  nativeJobId: z.string().min(1).max(1000).optional(),
  workday: z.object({ tenant: z.string().min(1).max(61), site: z.string().min(1).max(80), nativeJobId: z.string().min(1).max(200) }).strict().optional(),
}).strict();
export type OfficialJobClosureEvidence = z.infer<typeof OfficialJobClosureEvidenceSchema>;
export const WebJobDiscoverySummarySchema = z.object({
  status: z.enum(["complete", "partial", "blocked", "failed"]),
  attempted: z.number().int().nonnegative(), completed: z.number().int().nonnegative(), closed: z.number().int().nonnegative(),
  blocked: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), retrying: z.number().int().nonnegative(),
  nextRetryAt: z.number().int().nonnegative().optional(),
}).strict();
export type WebJobDiscoverySummary = z.infer<typeof WebJobDiscoverySummarySchema>;
const OfficialSourceDeferralSchema = z.discriminatedUnion("outcome", [
  z.object({ url: HttpUrlSchema, outcome: z.literal("blocked"), code: z.enum(["needs-auth", "needs-human-verification"]) }).strict(),
  z.object({ url: HttpUrlSchema, outcome: z.literal("retry"), retryAt: z.number().int().nonnegative() }).strict(),
]);
export type OfficialSourceDeferral = z.infer<typeof OfficialSourceDeferralSchema>;
export const OfficialJobDiscoveryResultSchema = z.object({
  observedAt: TimestampSchema,
  status: z.enum(["complete", "partial", "provider-unavailable"]),
  queries: z.array(z.string().max(500)).max(48),
  candidates: z.array(OfficialJobDiscoveryCandidateSchema).max(36),
  warnings: z.array(z.string().max(1000)).max(20),
  discovery: OfficialDiscoveryProgressSchema.optional(),
  closures: z.array(OfficialJobClosureEvidenceSchema).max(100).optional(),
  crawl: WebJobDiscoverySummarySchema.optional(),
  sourceDeferrals: z.array(OfficialSourceDeferralSchema).max(20).optional(),
}).strict();
export type OfficialJobDiscoveryResult = z.infer<typeof OfficialJobDiscoveryResultSchema>;
