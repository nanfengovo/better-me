import { z } from "zod";
import {
  JOB_SEARCH_PREVIEW_LIMITS, JobSearchRuleSchema, JobSearchInputRowSchema, JobSearchPreviewRowSchema,
} from "@better-me/opportunities";

export {
  JOB_SEARCH_PREVIEW_LIMITS, JobSearchRuleSchema, JobSearchInputRowSchema, JobSearchPreviewRowSchema,
  type JobSearchRule, type JobSearchInputRow, type JobSearchPreviewRow,
} from "@better-me/opportunities";

function uniqueIds(values: readonly { id: string }[]) {
  return new Set(values.map(value => value.id)).size === values.length;
}

export const JobSearchPreviewRequestSchema = z.object({
  rows: z.array(JobSearchInputRowSchema).max(JOB_SEARCH_PREVIEW_LIMITS.rows).refine(uniqueIds, "duplicate_row_id"),
  rules: z.array(JobSearchRuleSchema).max(JOB_SEARCH_PREVIEW_LIMITS.rules).refine(uniqueIds, "duplicate_rule_id"),
}).strict();
export type JobSearchPreviewRequest = z.infer<typeof JobSearchPreviewRequestSchema>;

export const JobSearchPreviewResponseSchema = z.object({
  rows: z.array(JobSearchPreviewRowSchema).max(JOB_SEARCH_PREVIEW_LIMITS.rows).refine(uniqueIds, "duplicate_row_id"),
}).strict();
export type JobSearchPreviewResponse = z.infer<typeof JobSearchPreviewResponseSchema>;

export const JobSearchComparisonRequestSchema = z.object({
  rows: z.array(JobSearchInputRowSchema).min(1).max(JOB_SEARCH_PREVIEW_LIMITS.rows).refine(uniqueIds, "duplicate_row_id"),
  source: z.string().trim().min(1).max(12_000),
}).strict();
export const JobSearchComparisonProgramSchema = JobSearchComparisonRequestSchema.pick({ source: true });
export const JobSearchComparisonResponseSchema = z.object({
  rows: z.array(z.object({
    id: JobSearchInputRowSchema.shape.id,
    evidence: z.array(z.string().min(1).max(JOB_SEARCH_PREVIEW_LIMITS.quoteLength)).max(4),
  }).strict()).max(JOB_SEARCH_PREVIEW_LIMITS.rows).refine(uniqueIds, "duplicate_row_id"),
}).strict();
export type JobSearchComparisonResponse = z.infer<typeof JobSearchComparisonResponseSchema>;
