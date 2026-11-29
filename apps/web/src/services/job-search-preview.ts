import {
  JobSearchPreviewRequestSchema, JobSearchPreviewResponseSchema,
  type JobSearchInputRow, type JobSearchPreviewRow, type JobSearchRule,
} from "@better-me/agent-contracts";
import { agentOrigin, captureIdentityLease, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";

export async function previewJobSearch(rows: JobSearchInputRow[], rules: JobSearchRule[], signal: AbortSignal): Promise<JobSearchPreviewRow[]> {
  const lease = captureIdentityLease();
  lease.assert();
  const body = JobSearchPreviewRequestSchema.parse({ rows, rules });
  const response = await ownedFetch(agentOrigin() + "/api/v1/agent/job-search/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + (readRuntimeConnection()?.agentToken ?? "better-me-agent-token") },
    body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) throw new Error("本次沙箱试算未完成（HTTP " + response.status + "）。可保留原条件重试。");
  const result = JobSearchPreviewResponseSchema.safeParse(await response.json());
  lease.assert();
  if (!result.success || result.data.rows.length !== rows.length ||
      new Set(result.data.rows.map(row => row.id)).size !== rows.length ||
      !result.data.rows.every(row => rows.some(input => row.id === input.id))) {
    throw new Error("沙箱返回的岗位与本批候选不一致，请重新试算。");
  }
  return result.data.rows;
}
