import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  LocalFreeModelDescriptorSchema,
  type LocalFreeModelDescriptor,
} from "@better-me/agent-contracts";

const execFileAsync = promisify(execFile);

const LOCAL_CACHE_TTL_MS = 15_000;
const OPENCODE_CACHE_TTL_MS = 60_000;
const OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const LM_STUDIO_BASE_URL = "http://127.0.0.1:1234";

let cachedLocalModels: { atMs: number; models: LocalFreeModelDescriptor[] } | undefined;
let cachedOpenCodeFree: { atMs: number; models: LocalFreeModelDescriptor[] } | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseOllamaTagsPayload(payload: unknown): LocalFreeModelDescriptor[] {
  if (!isRecord(payload) || !Array.isArray(payload["models"])) return [];
  const models: LocalFreeModelDescriptor[] = [];
  const seen = new Set<string>();
  for (const item of payload["models"]) {
    if (!isRecord(item)) continue;
    const rawId =
      typeof item["name"] === "string" && item["name"].trim()
        ? item["name"].trim()
        : typeof item["model"] === "string" && item["model"].trim()
          ? item["model"].trim()
          : "";
    if (!rawId || seen.has(rawId)) continue;
    seen.add(rawId);

    const hasRemoteHost = typeof item["remote_host"] === "string" && item["remote_host"].trim().length > 0;
    const hasRemoteModel = typeof item["remote_model"] === "string" && item["remote_model"].trim().length > 0;
    const isCloudTag = /-cloud(?::|$)/i.test(rawId);
    const isLocalWeights = !hasRemoteHost && !hasRemoteModel && !isCloudTag;
    if (!isLocalWeights) continue;

    const details = isRecord(item["details"]) ? item["details"] : undefined;
    const parameterSize =
      typeof details?.["parameter_size"] === "string" && details["parameter_size"].trim()
        ? details["parameter_size"].trim()
        : undefined;
    const quantization =
      typeof details?.["quantization_level"] === "string" && details["quantization_level"].trim()
        ? details["quantization_level"].trim()
        : undefined;
    const family =
      typeof details?.["family"] === "string" && details["family"].trim()
        ? details["family"].trim()
        : undefined;

    const parsed = LocalFreeModelDescriptorSchema.safeParse({
      id: rawId,
      name: rawId,
      source: "ollama",
      baseUrl: `${OLLAMA_BASE_URL}/v1`,
      ...(parameterSize ? { parameterSize } : {}),
      ...(quantization ? { quantization } : {}),
      ...(family ? { family } : {}),
      isLocalWeights: true,
    });
    if (parsed.success) models.push(parsed.data);
  }
  return models;
}

export function parseLmStudioModelsPayload(payload: unknown): LocalFreeModelDescriptor[] {
  if (!isRecord(payload) || !Array.isArray(payload["data"])) return [];
  const models: LocalFreeModelDescriptor[] = [];
  const seen = new Set<string>();
  for (const item of payload["data"]) {
    if (!isRecord(item)) continue;
    const rawId = typeof item["id"] === "string" ? item["id"].trim() : "";
    if (!rawId || seen.has(rawId) || /embedding/i.test(rawId)) continue;
    seen.add(rawId);
    const parsed = LocalFreeModelDescriptorSchema.safeParse({
      id: rawId,
      name: rawId,
      source: "lmstudio",
      baseUrl: `${LM_STUDIO_BASE_URL}/v1`,
      isLocalWeights: true,
    });
    if (parsed.success) models.push(parsed.data);
  }
  return models;
}

export function parseOpenCodeModelsOutput(stdout: string): LocalFreeModelDescriptor[] {
  const models: LocalFreeModelDescriptor[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !/^opencode\/[^\s]+-free$/i.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    const shortSlug = line.slice("opencode/".length).replace(/-free$/i, "");
    const prettyName = shortSlug
      .split(/[-_]+/)
      .map((part) => (part.length <= 2 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
      .join(" ");
    const parsed = LocalFreeModelDescriptorSchema.safeParse({
      id: line,
      name: `${prettyName} (Free)`,
      source: "opencode-free",
      baseUrl: "",
      isLocalWeights: false,
    });
    if (parsed.success) models.push(parsed.data);
  }
  return models;
}

async function fetchJsonWithTimeout(url: string, timeoutMs: number): Promise<unknown> {
  const response = await fetch(url, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) return undefined;
  return await response.json();
}

async function resolveOpenCodeBinary(): Promise<string | undefined> {
  const candidates = [
    "/opt/homebrew/bin/opencode",
    "/usr/local/bin/opencode",
    path.join(os.homedir(), ".local", "bin", "opencode"),
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      /* continue */
    }
  }
  return undefined;
}

async function probeOpenCodeFreeModels(forceRefresh?: boolean): Promise<LocalFreeModelDescriptor[]> {
  if (!forceRefresh && cachedOpenCodeFree && Date.now() - cachedOpenCodeFree.atMs < OPENCODE_CACHE_TTL_MS) {
    return cachedOpenCodeFree.models;
  }
  const binary = await resolveOpenCodeBinary();
  if (!binary) return [];
  try {
    const { stdout } = await execFileAsync(binary, ["models"], {
      timeout: 1_800,
      windowsHide: true,
    });
    const models = parseOpenCodeModelsOutput(stdout);
    cachedOpenCodeFree = { atMs: Date.now(), models };
    return models;
  } catch {
    return [];
  }
}

export async function discoverLocalFreeModels(options?: {
  forceRefresh?: boolean;
  includeOpenCodeFree?: boolean;
}): Promise<LocalFreeModelDescriptor[]> {
  if (!options?.forceRefresh && cachedLocalModels && Date.now() - cachedLocalModels.atMs < LOCAL_CACHE_TTL_MS) {
    return cachedLocalModels.models;
  }

  const [ollamaRaw, lmStudioRaw, openCodeFree] = await Promise.all([
    fetchJsonWithTimeout(`${OLLAMA_BASE_URL}/api/tags`, 1_200).catch(() => undefined),
    fetchJsonWithTimeout(`${LM_STUDIO_BASE_URL}/v1/models`, 900).catch(() => undefined),
    options?.includeOpenCodeFree === false
      ? Promise.resolve<LocalFreeModelDescriptor[]>([])
      : probeOpenCodeFreeModels(options?.forceRefresh),
  ]);

  const models = [
    ...parseOllamaTagsPayload(ollamaRaw),
    ...parseLmStudioModelsPayload(lmStudioRaw),
    ...openCodeFree,
  ].slice(0, 64);

  cachedLocalModels = { atMs: Date.now(), models };
  return models;
}

export function clearLocalFreeModelsCacheForTests(): void {
  cachedLocalModels = undefined;
  cachedOpenCodeFree = undefined;
}
