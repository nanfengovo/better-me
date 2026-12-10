import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {
  NATIVE_CLI_MODEL_CATALOGS,
  NativeCliModelDescriptorSchema,
  type AntigravityEffortLevel,
  type NativeCliModelDescriptor,
  type NativeProviderId,
} from "@better-me/agent-contracts";

const DISCOVERY_CACHE_TTL_MS = 60_000;
const CODEX_PROBE_TIMEOUT_MS = 2_200;
const HELP_PROBE_TIMEOUT_MS = 1_500;

interface DiscoveryCacheEntry {
  atMs: number;
  models: readonly NativeCliModelDescriptor[];
}

const discoveryCache = new Map<string, DiscoveryCacheEntry>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeEffortList(rawEfforts: readonly unknown[]): AntigravityEffortLevel[] {
  const allowed = new Set<AntigravityEffortLevel>(["low", "medium", "high", "xhigh"]);
  const out: AntigravityEffortLevel[] = [];
  for (const item of rawEfforts) {
    const val = isRecord(item) ? item["reasoningEffort"] : item;
    if (typeof val !== "string") continue;
    const lowered = val.trim().toLowerCase() as AntigravityEffortLevel;
    if (allowed.has(lowered) && !out.includes(lowered)) {
      out.push(lowered);
    }
  }
  return out.length > 0 ? out : ["low", "medium", "high"];
}

function formatGeminiModelDisplayName(id: string): { name: string; shortName: string } {
  if (id === "auto-gemini-3") return { name: "Gemini 3 Auto", shortName: "3 Auto" };
  const cleaned = id
    .replace(/^gemini-/, "Gemini ")
    .replace(/-preview-customtools$/, " Custom Tools")
    .replace(/-preview$/, " Preview")
    .replace(/-flash-lite/i, " Flash-Lite")
    .replace(/-flash/i, " Flash")
    .replace(/-pro/i, " Pro")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const shortName = cleaned.replace(/^Gemini\s+/, "");
  return {
    name: cleaned || id,
    shortName: (shortName || id).slice(0, 80),
  };
}

function formatClaudeAliasDisplayName(alias: string): { name: string; shortName: string } {
  const lower = alias.trim().toLowerCase();
  const capitalized = lower.charAt(0).toUpperCase() + lower.slice(1);
  return {
    name: `Claude ${capitalized}`,
    shortName: `Claude ${capitalized}`,
  };
}

export function parseCodexModelListResponse(payload: unknown): NativeCliModelDescriptor[] {
  const container = isRecord(payload) && isRecord(payload["result"]) ? payload["result"] : payload;
  const rawList =
    isRecord(container) && Array.isArray(container["data"])
      ? container["data"]
      : isRecord(container) && Array.isArray(container["models"])
        ? container["models"]
        : [];

  const models: NativeCliModelDescriptor[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    if (entry["hidden"] === true) continue;
    const rawId =
      typeof entry["id"] === "string" && entry["id"].trim()
        ? entry["id"].trim()
        : typeof entry["model"] === "string" && entry["model"].trim()
          ? entry["model"].trim()
          : "";
    if (!rawId || seen.has(rawId)) continue;
    seen.add(rawId);

    const displayName =
      typeof entry["displayName"] === "string" && entry["displayName"].trim()
        ? entry["displayName"].trim()
        : rawId;
    const supportedEfforts = normalizeEffortList(
      Array.isArray(entry["supportedReasoningEfforts"]) ? entry["supportedReasoningEfforts"] : [],
    );
    const rawDefaultEffort =
      typeof entry["defaultReasoningEffort"] === "string"
        ? (entry["defaultReasoningEffort"].trim().toLowerCase() as AntigravityEffortLevel)
        : undefined;
    const defaultEffort: AntigravityEffortLevel =
      rawDefaultEffort && supportedEfforts.includes(rawDefaultEffort)
        ? rawDefaultEffort
        : supportedEfforts.includes("medium")
          ? "medium"
          : supportedEfforts.includes("high")
            ? "high"
            : supportedEfforts[0]!;
    const parsed = NativeCliModelDescriptorSchema.safeParse({
      id: rawId,
      name: displayName.slice(0, 200),
      shortName: displayName.slice(0, 80),
      supportedEfforts,
      defaultEffort,
      ...(entry["isDefault"] === true ? { recommended: true } : {}),
    });
    if (parsed.success) models.push(parsed.data);
  }
  return models;
}

export function parseGeminiModelsModuleText(source: string): NativeCliModelDescriptor[] {
  const constMap = new Map<string, string>();
  const constRe = /export\s+const\s+([A-Z0-9_]+)\s*=\s*['"]([A-Za-z0-9._:-]+)['"]\s*;/g;
  for (const match of source.matchAll(constRe)) {
    constMap.set(match[1]!, match[2]!);
  }

  const orderedIds: string[] = [];
  const pushId = (candidate: string | undefined) => {
    if (!candidate || candidate.includes("embedding") || candidate.startsWith("auto-")) return;
    if (!candidate.startsWith("gemini-")) return;
    if (!orderedIds.includes(candidate)) orderedIds.push(candidate);
  };

  const validSetMatch = /export\s+const\s+VALID_GEMINI_MODELS\s*=\s*new\s+Set\(\[([\s\S]*?)\]\)/m.exec(source);
  if (validSetMatch) {
    for (const token of validSetMatch[1]!.split(/[\s,]+/)) {
      const clean = token.trim().replace(/^['"]|['"]$/g, "");
      if (!clean) continue;
      if (constMap.has(clean)) pushId(constMap.get(clean));
      else if (clean.startsWith("gemini-")) pushId(clean);
    }
  }
  for (const [key, val] of constMap.entries()) {
    if (key.includes("MODEL") && !key.includes("EMBEDDING") && !key.includes("AUTO")) {
      pushId(val);
    }
  }

  // Prefer flagship 3.1 / 3 preview first, then stable 2.5 series
  const preferredOrder = [
    constMap.get("PREVIEW_GEMINI_3_1_MODEL"),
    constMap.get("PREVIEW_GEMINI_MODEL"),
    constMap.get("PREVIEW_GEMINI_FLASH_MODEL"),
    constMap.get("DEFAULT_GEMINI_MODEL"),
    constMap.get("DEFAULT_GEMINI_FLASH_MODEL"),
  ].filter((x): x is string => Boolean(x));

  const sorted = [
    ...preferredOrder.filter((id) => orderedIds.includes(id)),
    ...orderedIds.filter((id) => !preferredOrder.includes(id) && !id.includes("customtools")),
  ];

  const models: NativeCliModelDescriptor[] = [];
  sorted.forEach((id, index) => {
    const labels = formatGeminiModelDisplayName(id);
    const parsed = NativeCliModelDescriptorSchema.safeParse({
      id,
      name: labels.name,
      shortName: labels.shortName,
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: id.includes("flash") ? "medium" : "high",
      ...(index === 0 ? { recommended: true } : {}),
    });
    if (parsed.success) models.push(parsed.data);
  });
  return models;
}

export function parseClaudeHelpText(helpText: string): NativeCliModelDescriptor[] {
  const effortSection = /--effort[^\n]*(?:\n\s+[^\n]*)*/.exec(helpText)?.[0] ?? "";
  const supportedEfforts: AntigravityEffortLevel[] = [];
  for (const level of ["low", "medium", "high", "xhigh"] as const) {
    if (new RegExp(`\\b${level}\\b`, "i").test(effortSection)) {
      supportedEfforts.push(level);
    }
  }
  const effectiveEfforts: AntigravityEffortLevel[] =
    supportedEfforts.length > 0 ? supportedEfforts : ["low", "medium", "high", "xhigh"];

  const modelSection = /--model[^\n]*(?:\n\s+[^\n]*)*/.exec(helpText)?.[0] ?? "";
  const aliases: string[] = [];
  for (const match of modelSection.matchAll(/'([a-z0-9._-]+)'/gi)) {
    const alias = match[1]!.trim().toLowerCase();
    if (alias && !aliases.includes(alias)) aliases.push(alias);
  }
  // Ensure core Claude aliases appear in crisp priority order (opus, sonnet, haiku, then any extras like fable)
  const priority = ["opus", "sonnet", "haiku"];
  const ordered = [
    ...priority.filter((p) => aliases.includes(p)),
    ...aliases.filter((a) => !priority.includes(a)),
  ];
  if (ordered.length === 0) return [];

  return ordered
    .map((id, idx) => {
      const { name, shortName } = formatClaudeAliasDisplayName(id);
      const parsed = NativeCliModelDescriptorSchema.safeParse({
        id,
        name,
        shortName,
        supportedEfforts: effectiveEfforts,
        defaultEffort: id === "haiku" ? "medium" : "high",
        ...(idx === 0 ? { recommended: true } : {}),
      });
      return parsed.success ? parsed.data : undefined;
    })
    .filter((item): item is NativeCliModelDescriptor => Boolean(item));
}

async function probeCodexAppServer(binaryPath: string): Promise<NativeCliModelDescriptor[]> {
  return await new Promise<NativeCliModelDescriptor[]>((resolve) => {
    let settled = false;
    let buffer = "";
    const child = spawn(binaryPath, ["app-server"], {
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    const finish = (items: NativeCliModelDescriptor[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore cleanup */
      }
      resolve(items);
    };
    const timer = setTimeout(() => finish([]), CODEX_PROBE_TIMEOUT_MS);
    timer.unref();

    child.on("error", () => finish([]));
    child.on("close", () => finish([]));
    child.stdout?.on("data", (chunk: Buffer | string) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg["id"] === 1 && !msg["error"]) {
            child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }) + "\n");
            child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "model/list", params: {} }) + "\n");
          } else if (msg["id"] === 2) {
            finish(parseCodexModelListResponse(msg));
            return;
          }
        } catch {
          /* ignore non-JSON diagnostic lines */
        }
      }
    });

    try {
      child.stdin?.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "betterme-model-probe", version: "1.0.0" } },
        }) + "\n",
      );
    } catch {
      finish([]);
    }
  });
}

async function probeGeminiModelsModule(binaryPath: string): Promise<NativeCliModelDescriptor[]> {
  try {
    const resolved = await fs.realpath(binaryPath);
    const baseDir = path.dirname(resolved);
    const candidates = [
      path.resolve(baseDir, "../node_modules/@google/gemini-cli-core/dist/src/config/models.js"),
      path.resolve(baseDir, "../../@google/gemini-cli-core/dist/src/config/models.js"),
      path.resolve(baseDir, "../../../@google/gemini-cli-core/dist/src/config/models.js"),
    ];
    for (const candidate of candidates) {
      const content = await fs.readFile(candidate, "utf8").catch(() => undefined);
      if (!content) continue;
      const parsed = parseGeminiModelsModuleText(content);
      if (parsed.length > 0) return parsed;
    }
  } catch {
    /* ignore missing gemini-cli-core module */
  }
  return [];
}

async function probeCommandStdout(binaryPath: string, args: readonly string[], timeoutMs: number): Promise<string> {
  return await new Promise<string>((resolve) => {
    let settled = false;
    let out = "";
    const child = spawn(binaryPath, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    const finish = (result: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      finish("");
    }, timeoutMs);
    timer.unref();
    child.stdout?.on("data", (chunk: Buffer | string) => {
      out += chunk.toString();
    });
    child.on("error", () => finish(""));
    child.on("close", () => finish(out));
  });
}

export async function discoverNativeCliModels(
  providerId: NativeProviderId,
  binaryPath?: string,
  options?: { forceRefresh?: boolean },
): Promise<readonly NativeCliModelDescriptor[]> {
  const fallback = NATIVE_CLI_MODEL_CATALOGS[providerId] ?? [];
  if (!binaryPath) return fallback;

  const cacheKey = `${providerId}:${binaryPath}`;
  const cached = discoveryCache.get(cacheKey);
  if (!options?.forceRefresh && cached && Date.now() - cached.atMs < DISCOVERY_CACHE_TTL_MS) {
    return cached.models;
  }

  let discovered: NativeCliModelDescriptor[] = [];
  if (providerId === "codex") {
    discovered = await probeCodexAppServer(binaryPath);
  } else if (providerId === "gemini-cli") {
    discovered = await probeGeminiModelsModule(binaryPath);
  } else if (providerId === "claude-code") {
    const helpText = await probeCommandStdout(binaryPath, ["--help"], HELP_PROBE_TIMEOUT_MS);
    discovered = helpText ? parseClaudeHelpText(helpText) : [];
  }

  const effective = discovered.length > 0 ? discovered : fallback;
  discoveryCache.set(cacheKey, { atMs: Date.now(), models: effective });
  return effective;
}

export function clearNativeModelDiscoveryCacheForTests(): void {
  discoveryCache.clear();
}
