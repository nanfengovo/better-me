import {
  JobSearchPreviewRequestSchema, JobSearchPreviewResponseSchema,
  type JobSearchPreviewRequest, type JobSearchPreviewResponse,
} from "@better-me/agent-contracts";
import { evaluateJobSearchRow } from "@better-me/opportunities";
import { executeTransform } from "../capabilities/sandbox.js";

// Only the shipped, closure-free evaluator is copied into the guest. Neither
// terms nor job text are interpolated into executable source.
const previewTransform = `function(input) {
  const evaluate = (${evaluateJobSearchRow.toString()});
  return { rows: input.rows.map(row => evaluate(row, input.rules)) };
}`;

/** Reject partial, reordered, invented, or misattributed results before returning them. */
export function verifiedJobSearchPreview(input: JobSearchPreviewRequest, result: unknown): JobSearchPreviewResponse {
  const parsed = JobSearchPreviewResponseSchema.safeParse(result);
  if (!parsed.success || parsed.data.rows.length !== input.rows.length) throw Error("job_search_preview_invalid_result");
  const rules = new Set(input.rules.map(rule => rule.id));
  for (const [index, output] of parsed.data.rows.entries()) {
    const original = input.rows[index]!;
    if (output.id !== original.id || (output.tier !== "review" && !output.evidence.length)) throw Error("job_search_preview_invalid_result");
    for (const { ruleId, quote } of output.evidence) {
      if (!rules.has(ruleId) || (!original.title.includes(quote) && !original.description.includes(quote))) {
        throw Error("job_search_preview_invalid_result");
      }
    }
  }
  return parsed.data;
}

export async function previewJobSearchRules(body: unknown, signal?: AbortSignal): Promise<JobSearchPreviewResponse> {
  const input = JobSearchPreviewRequestSchema.parse(body);
  const result = await executeTransform(previewTransform, input, signal);
  return verifiedJobSearchPreview(input, result);
}
