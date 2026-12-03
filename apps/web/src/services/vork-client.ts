import { agentOrigin, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { buildProbeCacheKey, runDedupedProbe } from "./probe-cache";

export const AGENT_HOST_DEV_TOKEN = "better-me-agent-token";

export type VorkMaterialStyle = "gold" | "titanium" | "crystal" | "obsidian";

export interface VorkSceneCustomization {
  title?: string;
  subtitle?: string;
  materialStyle?: VorkMaterialStyle;
}

export interface VorkStatus {
  available: boolean;
  binaryPath: string | null;
  engine: string;
  device: string;
  hardwareAcceleration: string;
  presets: Array<{
    id: string;
    name: string;
    category: string;
    description: string;
    thumb?: string;
    defaultResolution: [number, number];
    supportsCustomization?: boolean;
  }>;
}

export interface VorkRenderResponse {
  success: boolean;
  presetId?: string;
  durationMs: number;
  imagePath: string;
  dataUrl: string;
  resolution: [number, number];
  engine: string;
  gpuDevice: string;
  error?: string;
}

function authHeader(): Record<string, string> {
  return { Authorization: `Bearer ${readRuntimeConnection()?.agentToken ?? AGENT_HOST_DEV_TOKEN}` };
}

export function fetchVorkStatus(signal?: AbortSignal): Promise<VorkStatus> {
  return runDedupedProbe(
    buildProbeCacheKey("agent:vork"),
    async () => {
      const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/vork/status`, {
        headers: authHeader(),
        signal: AbortSignal.timeout(4_000),
      });
      if (!res.ok) {
        const errorBody = await res.json().catch(() => ({})) as { message?: string; error?: string };
        throw new Error(errorBody.message || errorBody.error || `Failed to fetch vork status: HTTP ${res.status}`);
      }
      return res.json() as Promise<VorkStatus>;
    },
    { ttlMs: 15_000, signal },
  );
}

export async function triggerVorkRender(options: {
  presetId: string;
  resolution?: [number, number];
  profile?: "std/draft" | "std/final" | "std/path";
  samples?: number;
  customText?: VorkSceneCustomization;
}): Promise<{ response: VorkRenderResponse; blob: Blob }> {
  const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/vork/render`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeader(),
    },
    body: JSON.stringify(options),
  });

  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({})) as { message?: string; error?: string };
    throw new Error(errorBody.message || errorBody.error || `vork render failed: HTTP ${res.status}`);
  }

  const data: VorkRenderResponse = await res.json();
  if (!data.success) {
    throw new Error(data.error || "vork rendering failed");
  }

  // Convert base64 dataUrl to Blob
  const base64Data = data.dataUrl.split(",")[1] ?? "";
  const binaryString = atob(base64Data);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: "image/png" });

  return { response: data, blob };
}
