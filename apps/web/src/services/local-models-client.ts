import {
  LocalFreeModelsResponseSchema,
  type LocalFreeModelDescriptor,
} from "@better-me/agent-contracts";
import { agentOrigin, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";

export async function fetchLocalFreeModels(
  options?: { forceRefresh?: boolean; signal?: AbortSignal },
): Promise<LocalFreeModelDescriptor[]> {
  try {
    const suffix = options?.forceRefresh ? "?refresh=1" : "";
    const connection = readRuntimeConnection();
    const response = await ownedFetch(
      `${agentOrigin()}/api/v1/agent/local-models${suffix}`,
      {
        method: "GET",
        credentials: "include",
        signal: options?.signal,
        headers: {
          Authorization: `Bearer ${connection?.agentToken ?? "better-me-agent-token"}`,
        },
      },
    );
    if (!response.ok) return [];
    const parsed = LocalFreeModelsResponseSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.models : [];
  } catch {
    return [];
  }
}
