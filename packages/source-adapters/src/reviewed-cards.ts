import { z } from "zod";
import { EntityIdSchema, RevisionSchema, TimestampSchema } from "@better-me/opportunities";
import { PlatformSearchProviderSchema, type PlatformSearchProvider } from "./platform-search.js";
import { reviewedCardIdentity, reviewedPlatformUrl, REVIEWED_PLATFORM_NAMES, zhaopinSearchPage } from "@better-me/source-adapters/platform-job-identity";
export { reviewedCardIdentity, REVIEWED_PLATFORM_NAMES } from "@better-me/source-adapters/platform-job-identity";
const text = (max: number) => z.string().trim().min(1).max(max)
  .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value), "Expected plain visible text.");
const urlText = text(4096);
const visibleText = z.string().trim().min(1).max(10_000)
  .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\n\r\t]/gu, "")), "Expected a visible card excerpt.");
const normalized = (value: string) => value.replace(/\s+/gu, " ").trim();

export function reviewedCardsSearchPage(input: string, provider: PlatformSearchProvider): string | undefined {
  if (provider === "zhaopin") {
    const search = zhaopinSearchPage(input, { allowExtraParams: true });
    return search?.searchParams.get("kw")?.trim() ? search.toString() : undefined;
  }
  const url = reviewedPlatformUrl(input, provider);
  const patterns: Record<Exclude<PlatformSearchProvider, "zhaopin">, RegExp> = {
    "51job": /^\/pc\/search\/?$/i,
    boss: /^(?:\/web\/geek\/jobs?\/?|\/c\d{9}\/)$/i,
    liepin: /^(?:\/zhaopin\/?|\/city-[a-z]+\/)$/i,
    linkedin: /^\/jobs\/search\/?$/i,
    seek: /^\/jobs\/?/i,
    indeed: /^\/jobs\/?/i,
    gradconnection: /^\/jobs\/?/i,
  };
  return url && patterns[provider].test(url.pathname) ? url.toString() : undefined;
}

export const ReviewedSearchCardSchema = z.object({
  platform: z.enum(["51JOB", "BOSS直聘", "猎聘", "LinkedIn", "Seek", "Indeed", "GradConnection", "智联招聘"]),
  url: urlText,
  title: text(500),
  company: text(500),
  locationText: text(1000).optional(),
  salaryText: text(1000).optional(),
  publicationText: text(1000).optional(),
  cardText: visibleText,
  evidence: z.object({
    pageUrl: urlText,
    cardSelector: text(300),
    fields: z.array(z.object({
      field: z.enum(["url", "title", "company", "locationText", "salaryText", "publicationText"]),
      selector: text(300), text: text(4096),
    }).strict()).min(3).max(6),
  }).strict(),
}).strict();
export type ReviewedSearchCard = z.infer<typeof ReviewedSearchCardSchema>;

const captureShape = {
  provider: PlatformSearchProviderSchema,
  pageUrl: urlText,
  capturedAt: TimestampSchema,
  cards: z.array(ReviewedSearchCardSchema).min(1).max(50),
};
type CaptureShape = z.infer<z.ZodObject<typeof captureShape>>;
function validateCapture(capture: CaptureShape, context: z.RefinementCtx): void {
  const pageUrl = reviewedCardsSearchPage(capture.pageUrl, capture.provider);
  if (!pageUrl) context.addIssue({ code: z.ZodIssueCode.custom, path: ["pageUrl"], message: "Expected this provider's official search page." });
  const identities = new Set<string>();
  capture.cards.forEach((card, index) => {
    const issue = (field: string, message: string) => context.addIssue({ code: z.ZodIssueCode.custom, path: ["cards", index, field], message });
    if (card.platform !== REVIEWED_PLATFORM_NAMES[capture.provider]) issue("platform", "Provider and card platform must agree.");
    const identity = reviewedCardIdentity(card.url, capture.provider);
    if (!identity) issue("url", "Expected an allowed official single-job URL.");
    else if (identities.has(identity.id)) issue("url", "A job may only occur once per review.");
    else identities.add(identity.id);
    if (!pageUrl || reviewedCardsSearchPage(card.evidence.pageUrl, capture.provider) !== pageUrl) issue("evidence", "Card evidence must refer to the supplied search page.");
    const names = new Set<string>();
    for (const field of card.evidence.fields) {
      if (names.has(field.field)) issue("evidence", "Field evidence must be unique.");
      names.add(field.field);
      const value = card[field.field];
      if (value === undefined || normalized(field.text) !== normalized(value)) issue("evidence", "Field evidence must reproduce its visible value.");
    }
    for (const name of ["url", "title", "company", "locationText", "salaryText", "publicationText"] as const) {
      const value = card[name];
      if (value !== undefined && !names.has(name)) issue("evidence", "Every supplied field requires matching card evidence.");
      if (name !== "url" && value !== undefined && !normalized(card.cardText).includes(normalized(value))) issue(name, "A field must occur in the supplied visible card excerpt.");
    }
    if (card.publicationText && /更新|活跃|在线|上线|回复|刷新|updated?|active|replied|viewed|promoted/i.test(card.publicationText)) issue("publicationText", "Activity or update labels are not publication evidence.");
  });
}

/** User-supplied evidence reviewed by the user; this schema does not certify browser capture or a vacancy. */
export const ReviewedCardsCaptureSchema = z.object(captureShape).strict().superRefine(validateCapture);
export type ReviewedCardsCapture = z.infer<typeof ReviewedCardsCaptureSchema>;
export const PreviewReviewedCardsInputSchema = z.object({ ...captureShape, expectedRevision: RevisionSchema }).strict().superRefine(validateCapture);
export type PreviewReviewedCardsInput = z.infer<typeof PreviewReviewedCardsInputSchema>;
export const ImportReviewedCardsInputSchema = z.object({
  ...captureShape, expectedRevision: RevisionSchema,
  previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/), reviewed: z.literal(true),
}).strict().superRefine(validateCapture);
export type ImportReviewedCardsInput = z.infer<typeof ImportReviewedCardsInputSchema>;

/** A rejected source claim, never an authorization to reassign an existing job. */
export const ReviewedCardCompanyConflictSchema = z.object({
  reason: z.literal("company-ownership-conflict"), sourceId: EntityIdSchema,
  sourceRecordId: text(500), jobId: EntityIdSchema, listingId: EntityIdSchema,
  url: urlText, title: text(500), company: text(500),
  existingCompanyId: EntityIdSchema, existingCompanyNames: z.array(text(2000)).min(1).max(1000),
  pageUrl: urlText, capturedAt: TimestampSchema,
}).strict();
export type ReviewedCardCompanyConflict = z.infer<typeof ReviewedCardCompanyConflictSchema>;

/** Bind rejected claims to the original capture before counting or persisting them. */
export function reviewedCompanyConflictsMatchCapture(capture: ReviewedCardsCapture, conflicts: readonly ReviewedCardCompanyConflict[] = []): boolean {
  const seen = new Set<string>();
  return conflicts.every(conflict => {
    if (seen.has(conflict.sourceRecordId)) return false;
    seen.add(conflict.sourceRecordId);
    const card = capture.cards.find(card => reviewedCardIdentity(card.url, capture.provider)?.id === conflict.sourceRecordId);
    return !!card && conflict.sourceId === `reviewed-platform-${capture.provider}`
      && conflict.pageUrl === capture.pageUrl && conflict.capturedAt === capture.capturedAt
      && conflict.url === reviewedCardIdentity(card.url, capture.provider)?.url && conflict.title === card.title && conflict.company === card.company;
  });
}

export const ReviewedCardStaleEvidenceSchema = z.object({
  sourceRecordId: text(500), url: urlText, latestObservedAt: TimestampSchema,
}).strict();
export type ReviewedCardStaleEvidence = z.infer<typeof ReviewedCardStaleEvidenceSchema>;

export function reviewedStaleCardsMatchCapture(capture: ReviewedCardsCapture, staleCards: readonly ReviewedCardStaleEvidence[] = [],
  conflicts: readonly ReviewedCardCompanyConflict[] = []): boolean {
  const used = new Set(conflicts.map(conflict => conflict.sourceRecordId));
  return staleCards.every(skipped => {
    const identity = reviewedCardIdentity(skipped.url, capture.provider);
    if (!identity || identity.id !== skipped.sourceRecordId || used.has(identity.id)
      || Date.parse(skipped.latestObservedAt) <= Date.parse(capture.capturedAt)
      || !capture.cards.some(card => reviewedCardIdentity(card.url, capture.provider)?.url === identity.url)) return false;
    used.add(identity.id);
    return true;
  });
}

export const ReviewedCardsPreviewSchema = z.object({
  expectedRevision: RevisionSchema,
  previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  sourceId: EntityIdSchema,
  completeness: z.literal("excerpt"), availability: z.literal("unknown"),
  cards: z.array(z.object({
    jobId: EntityIdSchema, listingId: EntityIdSchema, url: urlText, title: text(500), company: text(500),
    locationText: text(1000).optional(), salaryText: text(1000).optional(), publicationText: text(1000).optional(),
    existing: z.boolean(),
  }).strict()).max(50),
  conflicts: z.array(ReviewedCardCompanyConflictSchema).min(1).max(50).optional(),
  skippedStaleCards: z.array(ReviewedCardStaleEvidenceSchema).min(1).max(50).optional(),
  warnings: z.array(text(2000)).min(1).max(20),
}).strict().refine(value => {
  const total = value.cards.length + (value.conflicts?.length ?? 0) + (value.skippedStaleCards?.length ?? 0);
  return total >= 1 && total <= 50;
});
export type ReviewedCardsPreview = z.infer<typeof ReviewedCardsPreviewSchema>;
