import { z } from "zod";
import {
  AccountSourceLibraryItemSchema,
  SourceCredentialSummarySchema,
  SourceInspectResultSchema,
  TrustedIntranetInstanceSchema,
  type AccountSourceLibraryCreate,
  type AccountSourceLibraryItem,
  type ContentEgressPolicy,
  type SourceCredentialSave,
  type SourceCredentialSummary,
  type SourceInspectRequest,
  type SourceInspectResult,
  type TrustedIntranetInstance,
  type TrustedIntranetInstanceCreate,
} from "@better-me/agent-contracts";
import { agentOrigin, captureIdentityLease, IdentityBoundaryError, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";

export class SourcesClientError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) {
    super(message);
    this.name = "SourcesClientError";
  }
}

async function requestSources<S extends z.ZodTypeAny>(
  subpath: string,
  schema: S,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<z.output<S>> {
  const lease = captureIdentityLease();
  lease.assert();
  if (!lease.ownerId) {
    throw new SourcesClientError("请先登录本人账号。", 401, "unauthorized");
  }
  const connection = readRuntimeConnection();
  const timeout = AbortSignal.timeout(30_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await ownedFetch(`${agentOrigin()}/api/v1/agent/sources${subpath}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${connection?.agentToken ?? "better-me-agent-token"}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: combined,
    });
  } catch (error) {
    if (signal?.aborted || error instanceof IdentityBoundaryError) throw error;
    throw new SourcesClientError(
      timeout.aborted ? "外部来源请求超时，请检查网络连接后重试。" : "无法连接本机 Agent 服务，请确认服务正在运行。",
      undefined,
      timeout.aborted ? "timeout" : "unavailable",
    );
  }
  const payload: unknown = await response.json().catch(() => undefined);
  lease.assert();
  if (!response.ok) {
    const obj = payload && typeof payload === "object" ? payload as { error?: string; message?: string } : undefined;
    throw new SourcesClientError(
      obj?.message || obj?.error || `外部来源操作失败（HTTP ${response.status}）。`,
      response.status,
      obj?.error,
    );
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new SourcesClientError("服务端返回了格式不完整的外部来源数据。", response.status, "invalid_response");
  }
  if (
    parsed.data &&
    typeof parsed.data === "object" &&
    "ownerId" in parsed.data &&
    (parsed.data as { ownerId?: unknown }).ownerId !== lease.ownerId
  ) {
    throw new IdentityBoundaryError();
  }
  return parsed.data;
}

export const sourcesClient = {
  inspect: async (input: SourceInspectRequest, signal?: AbortSignal): Promise<SourceInspectResult> =>
    (await requestSources("/inspect", z.object({ ownerId: z.string(), preview: SourceInspectResultSchema }), "POST", input, signal)).preview,

  listLibrary: async (signal?: AbortSignal): Promise<AccountSourceLibraryItem[]> =>
    (await requestSources("/library", z.object({ ownerId: z.string(), items: z.array(AccountSourceLibraryItemSchema) }), "GET", undefined, signal)).items,

  saveLibraryItem: async (input: AccountSourceLibraryCreate, signal?: AbortSignal): Promise<AccountSourceLibraryItem> =>
    (await requestSources("/library", z.object({ ownerId: z.string(), item: AccountSourceLibraryItemSchema }), "POST", input, signal)).item,

  updateLibraryPolicy: async (id: string, contentEgressPolicy: ContentEgressPolicy, signal?: AbortSignal): Promise<AccountSourceLibraryItem> =>
    (await requestSources(`/library/${encodeURIComponent(id)}/policy`, z.object({ ownerId: z.string(), item: AccountSourceLibraryItemSchema }), "PUT", { contentEgressPolicy }, signal)).item,

  removeLibraryItem: async (id: string, signal?: AbortSignal): Promise<void> => {
    await requestSources(`/library/${encodeURIComponent(id)}`, z.object({ ownerId: z.string(), removed: z.literal(true) }), "DELETE", undefined, signal);
  },

  listCredentials: async (signal?: AbortSignal): Promise<SourceCredentialSummary[]> =>
    (await requestSources("/credentials", z.object({ ownerId: z.string(), credentials: z.array(SourceCredentialSummarySchema) }), "GET", undefined, signal)).credentials,

  saveCredential: async (input: SourceCredentialSave, signal?: AbortSignal): Promise<SourceCredentialSummary> =>
    (await requestSources("/credentials", z.object({ ownerId: z.string(), credential: SourceCredentialSummarySchema }), "POST", input, signal)).credential,

  removeCredential: async (id: string, signal?: AbortSignal): Promise<void> => {
    await requestSources(`/credentials/${encodeURIComponent(id)}`, z.object({ ownerId: z.string(), removed: z.literal(true) }), "DELETE", undefined, signal);
  },

  listInstances: async (signal?: AbortSignal): Promise<TrustedIntranetInstance[]> =>
    (await requestSources("/instances", z.object({ ownerId: z.string(), instances: z.array(TrustedIntranetInstanceSchema) }), "GET", undefined, signal)).instances,

  registerInstance: async (input: TrustedIntranetInstanceCreate, signal?: AbortSignal): Promise<TrustedIntranetInstance> =>
    (await requestSources("/instances", z.object({ ownerId: z.string(), instance: TrustedIntranetInstanceSchema }), "POST", input, signal)).instance,

  removeInstance: async (id: string, signal?: AbortSignal): Promise<void> => {
    await requestSources(`/instances/${encodeURIComponent(id)}`, z.object({ ownerId: z.string(), removed: z.literal(true) }), "DELETE", undefined, signal);
  },
};
