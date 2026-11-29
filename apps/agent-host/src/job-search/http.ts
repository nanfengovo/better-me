import type http from "node:http";
import { JOB_SEARCH_PREVIEW_LIMITS } from "@better-me/agent-contracts";
import { compareJobSearchRows, JobComparisonError } from "./comparison.js";
import { previewJobSearchRules } from "./preview.js";

export async function handleJobSearchHttp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  deps: {
    ownerId: string;
    activeOwners: Set<string>;
    isCurrentOwner: () => Promise<boolean>;
    readBody: (req: http.IncomingMessage, maxBytes?: number) => Promise<unknown>;
    sendJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  },
): Promise<boolean> {
  if (req.method !== "POST" || (pathname !== "/api/v1/agent/job-search/preview" && pathname !== "/api/v1/agent/job-search/compare")) {
    return false;
  }
  const body = await deps.readBody(req, JOB_SEARCH_PREVIEW_LIMITS.bodyBytes);
  if (!(await deps.isCurrentOwner())) {
    deps.sendJson(res, 403, { error: "job_search_preview_access_invalid" });
    return true;
  }
  if (deps.activeOwners.has(deps.ownerId) || deps.activeOwners.size >= 4) {
    deps.sendJson(res, 429, { error: "job_search_preview_busy" });
    return true;
  }
  deps.activeOwners.add(deps.ownerId);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once("close", cancel);
  try {
    const calculate = pathname.endsWith("/compare") ? compareJobSearchRows : previewJobSearchRules;
    const result = await calculate(body, controller.signal);
    if (!(await deps.isCurrentOwner())) {
      deps.sendJson(res, 403, { error: "job_search_preview_access_invalid" });
      return true;
    }
    deps.sendJson(res, 200, result);
    return true;
  } catch (error) {
    if (error instanceof JobComparisonError) {
      deps.sendJson(res, 422, { error: error.message });
      return true;
    }
    throw error;
  } finally {
    res.off("close", cancel);
    deps.activeOwners.delete(deps.ownerId);
  }
}
