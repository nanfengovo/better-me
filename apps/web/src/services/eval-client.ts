import {
  EvalCatalogResponseSchema,
  EvalDiffReportSchema,
  EvalRunDetailSchema,
  EvalRunSummarySchema,
  type EvalCatalogResponse,
  type EvalDiffReport,
  type EvalRunDetail,
  type EvalRunRequest,
  type EvalRunSummary,
} from "@better-me/agent-contracts";
import { z } from "zod";
import { agentOrigin, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";

export interface EvalClient {
  getCatalog(signal?: AbortSignal): Promise<EvalCatalogResponse>;
  listRuns(limit?: number, signal?: AbortSignal): Promise<EvalRunSummary[]>;
  getRun(id: string, signal?: AbortSignal): Promise<EvalRunDetail>;
  deleteRun(id: string): Promise<void>;
  runEval(request: EvalRunRequest, signal?: AbortSignal): Promise<{ runs: EvalRunDetail[]; diff?: EvalDiffReport }>;
  diffRuns(baseId: string, candidateId: string, signal?: AbortSignal): Promise<EvalDiffReport>;
}

function authHeaders(): Record<string, string> {
  const token = readRuntimeConnection()?.agentToken ?? "better-me-agent-token";
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

async function parseJsonOrThrow(response: Response): Promise<unknown> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const rec = payload as { message?: string; error?: string };
    throw new Error(rec.message || rec.error || `Eval API failed (${response.status})`);
  }
  return payload;
}

export const defaultEvalClient: EvalClient = {
  async getCatalog(signal) {
    const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/evals/catalog`, {
      method: "GET",
      headers: authHeaders(),
      signal,
    });
    return EvalCatalogResponseSchema.parse(await parseJsonOrThrow(res));
  },

  async listRuns(limit = 30, signal) {
    const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/evals/runs?limit=${encodeURIComponent(String(limit))}`, {
      method: "GET",
      headers: authHeaders(),
      signal,
    });
    const parsed = z.object({ runs: z.array(EvalRunSummarySchema) }).parse(await parseJsonOrThrow(res));
    return parsed.runs;
  },

  async getRun(id, signal) {
    const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/evals/runs/${encodeURIComponent(id)}`, {
      method: "GET",
      headers: authHeaders(),
      signal,
    });
    const parsed = z.object({ run: EvalRunDetailSchema }).parse(await parseJsonOrThrow(res));
    return parsed.run;
  },

  async deleteRun(id) {
    const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/evals/runs/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    await parseJsonOrThrow(res);
  },

  async runEval(request, signal) {
    const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/evals/run`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(request),
      signal,
    });
    const parsed = z.object({
      runs: z.array(EvalRunDetailSchema),
      diff: EvalDiffReportSchema.optional(),
    }).parse(await parseJsonOrThrow(res));
    return parsed;
  },

  async diffRuns(baseId, candidateId, signal) {
    const qs = new URLSearchParams({ base: baseId, candidate: candidateId }).toString();
    const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/evals/diff?${qs}`, {
      method: "GET",
      headers: authHeaders(),
      signal,
    });
    const parsed = z.object({ diff: EvalDiffReportSchema }).parse(await parseJsonOrThrow(res));
    return parsed.diff;
  },
};
