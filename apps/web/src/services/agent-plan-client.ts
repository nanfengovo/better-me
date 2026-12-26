import { z } from "zod";
import {
  AgentPlanBundleSchema,
  AgentPlanCommandSchema,
  AgentPlanCreateSchema,
  LongTermPlanSummarySchema,
  PlanPresetSchema,
  type AgentPlanBundle,
  type AgentPlanCommand,
  type AgentPlanCreate,
  type LongTermPlanSummary,
  type PlanPreset,
} from "@better-me/agent-contracts";
import { agentOrigin, captureIdentityLease, IdentityBoundaryError, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";

export class AgentPlanClientError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "AgentPlanClientError";
  }
}

export type AgentPlanClientOptions = { fetch?: typeof fetch; baseUrl?: string };

type RevisionListener = (ownerId: string, id: string, revision: number) => void;
const listeners = new Set<RevisionListener>();

/** Keep open goal cards aligned with confirmed changes made elsewhere in this window. */
export function subscribePlanRevisions(listener: RevisionListener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Authenticated client for generic Dual-Horizon Agent Plans (`/api/v1/agent/plans`). */
export function createAgentPlanClient(options: AgentPlanClientOptions = {}) {
  async function request(path: string, body?: unknown, signal?: AbortSignal) {
    const lease = captureIdentityLease();
    lease.assert();
    if (!lease.ownerId) {
      throw new AgentPlanClientError("请先登录 BetterMe 后再读取或创建规划。", "identity_required");
    }
    const origin = (options.baseUrl ?? agentOrigin()).replace(/\/$/, "");
    const timeout = AbortSignal.timeout(45_000);
    const response = await ownedFetch(
      `${origin}/api/v1/agent/plans${path}`,
      {
        method: body === undefined ? "GET" : "POST",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${readRuntimeConnection()?.agentToken ?? "better-me-agent-token"}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      options.fetch ?? globalThis.fetch,
    );
    const payload: unknown = await response.json().catch(() => undefined);
    lease.assert();
    if (!response.ok) {
      const parsed = z.object({ error: z.string().max(240) }).safeParse(payload);
      throw new AgentPlanClientError(
        parsed.success ? parsed.data.error : `规划服务请求失败（HTTP ${response.status}）。`,
        parsed.success ? parsed.data.error : "plan_request_failed",
      );
    }
    return { payload, ownerId: lease.ownerId };
  }

  function assertOwner(bundle: AgentPlanBundle, ownerId: string) {
    if (bundle.plan.ownerId !== ownerId) throw new IdentityBoundaryError();
    return bundle;
  }

  function confirmWrite(bundle: AgentPlanBundle, ownerId: string) {
    assertOwner(bundle, ownerId);
    for (const listener of listeners) listener(ownerId, bundle.plan.id, bundle.plan.revision);
    return bundle;
  }

  async function presets(signal?: AbortSignal): Promise<PlanPreset[]> {
    const { payload } = await request("/presets", undefined, signal);
    return z.object({ presets: z.array(PlanPresetSchema) }).strict().parse(payload).presets;
  }

  async function list(signal?: AbortSignal): Promise<LongTermPlanSummary[]> {
    const { payload, ownerId } = await request("", undefined, signal);
    const rows = z.object({ plans: z.array(LongTermPlanSummarySchema) }).strict().parse(payload).plans;
    return rows.map((row) => {
      if (row.ownerId !== ownerId) throw new IdentityBoundaryError();
      return row;
    });
  }

  async function get(id: string, signal?: AbortSignal): Promise<AgentPlanBundle> {
    const { payload, ownerId } = await request(`/${encodeURIComponent(id)}`, undefined, signal);
    const bundle = z.object({ bundle: AgentPlanBundleSchema }).strict().parse(payload).bundle;
    if (bundle.plan.id !== id) throw new AgentPlanClientError("规划 ID 不匹配。", "invalid_response");
    return assertOwner(bundle, ownerId);
  }

  async function create(input: AgentPlanCreate, signal?: AbortSignal): Promise<AgentPlanBundle> {
    const { payload, ownerId } = await request("", AgentPlanCreateSchema.parse(input), signal);
    const bundle = z.object({ bundle: AgentPlanBundleSchema }).strict().parse(payload).bundle;
    return confirmWrite(bundle, ownerId);
  }

  async function command(id: string, input: AgentPlanCommand, signal?: AbortSignal): Promise<AgentPlanBundle> {
    const { payload, ownerId } = await request(
      `/${encodeURIComponent(id)}/commands`,
      AgentPlanCommandSchema.parse(input),
      signal,
    );
    const bundle = z.object({ bundle: AgentPlanBundleSchema }).strict().parse(payload).bundle;
    if (bundle.plan.id !== id) throw new AgentPlanClientError("规划 ID 不匹配。", "invalid_response");
    return confirmWrite(bundle, ownerId);
  }

  return { presets, list, get, create, command };
}

export type AgentPlanClient = ReturnType<typeof createAgentPlanClient>;
export const defaultAgentPlanClient = createAgentPlanClient();
