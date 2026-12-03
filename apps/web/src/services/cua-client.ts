import { agentOrigin, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";

export const AGENT_HOST_DEV_TOKEN = "better-me-agent-token";

export interface CuaToolInfo {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface CuaStatusResponse {
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  mcpReady: boolean;
  tools: CuaToolInfo[];
  permissionsHint?: string;
  error?: string;
}

export interface CuaInvokeInput {
  tool: string;
  args?: Record<string, unknown>;
  consent: boolean;
}

export interface CuaInvokeResponse {
  ok: boolean;
  tool: string;
  result: unknown;
  durationMs: number;
}

export interface CuaRunInput {
  goal: string;
  apiKey?: string;
  model?: string;
  endpoint?: string;
  targetApp?: string;
  maxSteps?: number;
  consent: boolean;
}

export interface CuaRunStep {
  step: number;
  tool: string;
  args: unknown;
  ok: boolean;
  summary: string;
  durationMs: number;
}

export interface CuaRunResponse {
  ok: boolean;
  model: string;
  steps: CuaRunStep[];
  finalAnswer: string;
}

export interface CuaClient {
  getStatus(signal?: AbortSignal): Promise<CuaStatusResponse>;
  invokeTool(input: CuaInvokeInput, signal?: AbortSignal): Promise<CuaInvokeResponse>;
  runTask(input: CuaRunInput, signal?: AbortSignal): Promise<CuaRunResponse>;
}

function authHeaders(json = false): Record<string, string> {
  const connection = readRuntimeConnection();
  const headers: Record<string, string> = {};
  if (json) headers["Content-Type"] = "application/json";
  if (connection?.agentToken) {
    headers.Authorization = `Bearer ${connection.agentToken}`;
  } else if (connection?.sessionAuth !== true) {
    headers.Authorization = `Bearer ${AGENT_HOST_DEV_TOKEN}`;
  }
  return headers;
}

async function parseJsonOrThrow<T>(response: Response, fallbackMessage: string): Promise<T> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const rec = payload as { message?: string; error?: string };
    throw new Error(rec.message || rec.error || `${fallbackMessage} (HTTP ${response.status})`);
  }
  return payload as T;
}

export async function fetchCuaStatus(signal?: AbortSignal): Promise<CuaStatusResponse> {
  const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/cua/status`, {
    method: "GET",
    headers: authHeaders(false),
    signal,
  });
  return parseJsonOrThrow<CuaStatusResponse>(res, "Failed to fetch Cua status");
}

export async function invokeCuaTool(input: CuaInvokeInput, signal?: AbortSignal): Promise<CuaInvokeResponse> {
  const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/cua/invoke`, {
    method: "POST",
    headers: authHeaders(true),
    body: JSON.stringify(input),
    signal,
  });
  return parseJsonOrThrow<CuaInvokeResponse>(res, "Cua tool invocation failed");
}

export async function runGeminiCuaTask(input: CuaRunInput, signal?: AbortSignal): Promise<CuaRunResponse> {
  const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/cua/run`, {
    method: "POST",
    headers: authHeaders(true),
    body: JSON.stringify(input),
    signal,
  });
  return parseJsonOrThrow<CuaRunResponse>(res, "Gemini Cua task failed");
}

export const defaultCuaClient: CuaClient = {
  getStatus: fetchCuaStatus,
  invokeTool: invokeCuaTool,
  runTask: runGeminiCuaTask,
};
