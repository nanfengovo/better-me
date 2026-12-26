import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { CareerRuntimeBinding, UnderstandingGrant } from "@better-me/agent-contracts";
import type { UnderstandingRuntime } from "../understanding/http.js";
import { isLoopbackHost, readBoundedJson } from "../privacy/http-cloud.js";
import { CareerTaskError } from "../tasks/evidence.js";

const execFileAsync = promisify(execFile);
const MIN_LOCAL_WEIGHT_BYTES = 1024 * 1024; // >= 1 MiB real local weight blob (rejects 0-byte cloud stubs)
const ALLOWED_LOCAL_WEIGHT_FORMATS = new Set(["gguf", "safetensors"]);
/** Default maximum lifetime for a task-bound one-time cloud egress consent (2 hours). */
export const ONE_TIME_CLOUD_CONSENT_TTL_MS = 2 * 60 * 60_000;
const CONSENT_FUTURE_SKEW_MS = 60_000;

export type TaskCloudEgressConsent = {
  taskId: string;
  grantId: string;
  allowedRuntimeIds: string[];
  authorizedAt: string;
  expiresAt: string;
};

export function createTaskCloudEgressConsent(params: {
  taskId: string;
  grantId: string;
  allowedRuntimeIds: readonly string[];
  now?: number;
  ttlMs?: number;
}): TaskCloudEgressConsent {
  const now = params.now ?? Date.now();
  const ttlMs = Math.max(1_000, Math.min(params.ttlMs ?? ONE_TIME_CLOUD_CONSENT_TTL_MS, ONE_TIME_CLOUD_CONSENT_TTL_MS));
  return {
    taskId: params.taskId,
    grantId: params.grantId,
    allowedRuntimeIds: [...new Set(params.allowedRuntimeIds)],
    authorizedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
  };
}

/**
 * Enforces S9 task-binding and bounded TTL on grants before egress checks:
 * Any private/intranet `allow_specific_cloud` grant whose server-recorded task consent is
 * missing, bound to a different taskId, or expired is downgraded to `local_only`.
 */
export function bindGrantsForTaskEgress(
  taskId: string,
  grants: readonly UnderstandingGrant[],
  taskConsents: Readonly<Record<string, TaskCloudEgressConsent>> | undefined,
  options: { now?: number; maxTtlMs?: number } = {},
): UnderstandingGrant[] {
  const now = options.now ?? Date.now();
  const maxTtlMs = options.maxTtlMs ?? ONE_TIME_CLOUD_CONSENT_TTL_MS;
  return grants.map(grant => {
    if (!isPrivateGrant(grant) || grant.contentEgressPolicy?.mode !== "allow_specific_cloud") {
      return grant;
    }
    const consent = taskConsents?.[grant.id];
    if (!consent || consent.taskId !== taskId) {
      return { ...grant, contentEgressPolicy: { mode: "local_only" } };
    }
    const authMs = Date.parse(consent.authorizedAt);
    const expMs = Date.parse(consent.expiresAt);
    if (
      !Number.isFinite(authMs)
      || !Number.isFinite(expMs)
      || authMs > now + CONSENT_FUTURE_SKEW_MS
      || expMs <= now
      || expMs - authMs > maxTtlMs + CONSENT_FUTURE_SKEW_MS
      || now - authMs > maxTtlMs
    ) {
      return { ...grant, contentEgressPolicy: { mode: "local_only" } };
    }
    const consentedSet = new Set(consent.allowedRuntimeIds);
    const allowedRuntimeIds = grant.contentEgressPolicy.allowedRuntimeIds.filter(id => consentedSet.has(id));
    if (!allowedRuntimeIds.length) {
      return { ...grant, contentEgressPolicy: { mode: "local_only" } };
    }
    return {
      ...grant,
      contentEgressPolicy: {
        mode: "allow_specific_cloud",
        allowedRuntimeIds,
        authorizedAt: consent.authorizedAt,
      },
    };
  });
}

export type EffectiveEgressPolicy = {
  constrained: boolean;
  mode: "unrestricted" | "local_only" | "allow_specific_cloud";
  /** Empty array when constrained & local_only; non-empty intersection when allow_specific_cloud; null when unrestricted. */
  allowedRuntimeIds: string[] | null;
  privateGrantIds: string[];
  intersectionEmpty: boolean;
};

export type OllamaDaemonCloudCheckResult =
  | { confirmed: true; source: "host_managed" | "local_daemon_env" }
  | { confirmed: false; reason: string };

export type VerifiedLocalOllamaProof = {
  verifiedLocal: true;
  backend: "ollama-verified-local";
  model: string;
  digest: string;
  fingerprint: string;
  cloudDisabledSource?: "host_managed" | "local_daemon_env";
};

export type LocalExecutionVerification =
  | VerifiedLocalOllamaProof
  | { verifiedLocal: false; reason: string };

export type LocalOllamaVerifier = (params: {
  origin: string;
  model: string;
  signal?: AbortSignal;
}) => Promise<LocalExecutionVerification>;

const ollamaTagsSchema = z.object({
  models: z.array(z.object({
    name: z.string(),
    model: z.string().optional(),
    size: z.number().nonnegative().optional(),
    digest: z.string().min(1),
    remote_host: z.unknown().optional(),
    remote_model: z.unknown().optional(),
  }).passthrough()).max(2000),
});

const ollamaVersionSchema = z.object({
  version: z.string().min(1).max(60),
}).strict();

const ollamaShowSchema = z.object({
  modelfile: z.string().max(512_000).optional(),
  remote_host: z.unknown().optional(),
  remote_model: z.unknown().optional(),
  details: z.object({
    format: z.string().max(64).optional(),
    family: z.string().max(128).optional(),
  }).passthrough().optional(),
  model_info: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

function isPrivateGrant(grant: UnderstandingGrant): boolean {
  return !grant.revokedAt && (grant.visibility === "private" || grant.visibility === "intranet");
}

function isCloudTaggedModelName(name: string): boolean {
  return /(?:-cloud|:cloud)(?:$|[:/\s])/i.test(name.trim());
}

function hasCloudReferenceInModelfile(modelfile: string | undefined): boolean {
  if (!modelfile) return false;
  for (const rawLine of modelfile.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const fromMatch = /^FROM\s+([^\s#]+)/i.exec(line);
    if (fromMatch) {
      const target = fromMatch[1]!.replace(/^["']|["']$/g, "");
      if (/^https?:\/\//i.test(target)) return true;
      if (/(?:^|\/)ollama\.com\//i.test(target)) return true;
      if (isCloudTaggedModelName(target)) return true;
    }
    if (/^(?:PARAMETER\s+)?remote_(?:host|model)\b/i.test(line)) {
      return true;
    }
  }
  return false;
}

function parseHostManagedCloudDisabledOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = env["BETTERME_MANAGED_OLLAMA_NO_CLOUD_ORIGINS"];
  if (!raw) return new Set();
  const out = new Set<string>();
  for (const item of raw.split(",")) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
        out.add(parsed.origin);
      }
    } catch { /* ignore malformed entries */ }
  }
  return out;
}

function hasNoCloudEnvFlag(rawEnvText: string): boolean {
  return /(?:^|[\s\0])OLLAMA_NO_CLOUD=(?:1|true)(?:$|[\s\0])/i.test(rawEnvText);
}

export type InspectLoopbackOllamaDaemonOptions = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execFileImpl?: (
    file: string,
    args: readonly string[],
    options: { timeout: number; maxBuffer: number; signal: AbortSignal; windowsHide?: boolean },
  ) => Promise<{ stdout: string; stderr?: string }>;
};

function parseWin32ListeningPids(netstatStdout: string, port: number): number[] {
  const pids = new Set<number>();
  const portSuffix = `:${port}`;
  for (const rawLine of netstatStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.toUpperCase().startsWith("TCP")) continue;
    const cols = line.split(/\s+/);
    // TCP <LocalAddress> <ForeignAddress> <State> <PID>
    if (cols.length < 5) continue;
    const localAddr = cols[1]!;
    const state = cols[3]!.toUpperCase();
    const pid = Number(cols[4]);
    if (state !== "LISTENING" || !localAddr.endsWith(portSuffix)) continue;
    const hostPart = localAddr.slice(0, -portSuffix.length);
    if (!hostPart || hostPart.endsWith(":")) {
      // Ensure exact port match rather than e.g. :1143 matching :21143
      if (!hostPart) continue;
    }
    if (Number.isSafeInteger(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

function parseWin32TasklistImageName(csvStdout: string): string | undefined {
  for (const rawLine of csvStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("\"")) continue;
    const endQuote = line.indexOf("\"", 1);
    if (endQuote <= 1) continue;
    return line.slice(1, endQuote).trim();
  }
  return undefined;
}

function hasWin32RegistryNoCloudFlag(regStdout: string): boolean {
  for (const rawLine of regStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/^OLLAMA_NO_CLOUD\s+REG_(?:EXPAND_)?SZ\s+/i.test(line)) continue;
    const val = line.replace(/^OLLAMA_NO_CLOUD\s+REG_(?:EXPAND_)?SZ\s+/i, "").trim();
    if (/^(?:1|true)$/i.test(val)) return true;
  }
  return false;
}

/**
 * Verifies that the loopback listener serving `origin` is either:
 * 1. An explicit BetterMe Host-managed Ollama instance started with cloud disabled, OR
 * 2. A local `ollama` binary (`darwin`, `linux`, or `win32` — never an ssh/ngrok/socat/proxy tunnel)
 *    with `OLLAMA_NO_CLOUD=1` (or `true`) enabled in process/user/system environment.
 *
 * Fails closed whenever execution location or cloud-offload disablement cannot be proven.
 */
export async function inspectLoopbackOllamaDaemon(
  origin: string,
  signal?: AbortSignal,
  options: InspectLoopbackOllamaDaemonOptions = {},
): Promise<OllamaDaemonCloudCheckResult> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const runExecFile = options.execFileImpl ?? execFileAsync;

  let endpoint: URL;
  try {
    endpoint = new URL(origin);
  } catch {
    return { confirmed: false, reason: "invalid_local_endpoint" };
  }
  if (endpoint.protocol !== "http:" || !isLoopbackHost(endpoint.hostname)) {
    return { confirmed: false, reason: "non_loopback_endpoint" };
  }

  if (parseHostManagedCloudDisabledOrigins(env).has(endpoint.origin)) {
    return { confirmed: true, source: "host_managed" };
  }

  if (platform !== "darwin" && platform !== "linux" && platform !== "win32") {
    return { confirmed: false, reason: "ollama_cloud_disable_unverifiable_on_platform" };
  }

  const port = endpoint.port ? Number(endpoint.port) : 80;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    return { confirmed: false, reason: "invalid_local_endpoint" };
  }

  const timeout = AbortSignal.timeout(1500);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  if (platform === "win32") {
    try {
      const netstatOut = await runExecFile("netstat", ["-ano", "-p", "tcp"], {
        timeout: 1500,
        maxBuffer: 256 * 1024,
        signal: combined,
        windowsHide: true,
      });
      const pids = parseWin32ListeningPids(netstatOut.stdout, port);
      if (!pids.length) {
        return { confirmed: false, reason: "ollama_listener_not_found" };
      }
      for (const pid of pids) {
        const taskOut = await runExecFile(
          "tasklist",
          ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"],
          { timeout: 1500, maxBuffer: 64 * 1024, signal: combined, windowsHide: true },
        );
        const imageName = parseWin32TasklistImageName(taskOut.stdout);
        const normalizedImage = imageName ? path.win32.basename(imageName).toLowerCase().replace(/\.exe$/i, "") : "";
        if (normalizedImage !== "ollama" && normalizedImage !== "ollama app") {
          return { confirmed: false, reason: "ollama_listener_not_ollama_binary" };
        }
      }
      const envVal = env["OLLAMA_NO_CLOUD"]?.trim() ?? "";
      if (/^(?:1|true)$/i.test(envVal)) {
        return { confirmed: true, source: "local_daemon_env" };
      }
      for (const regKey of [
        "HKCU\\Environment",
        "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
      ]) {
        const regOut = await runExecFile(
          "reg",
          ["query", regKey, "/v", "OLLAMA_NO_CLOUD"],
          { timeout: 1500, maxBuffer: 16 * 1024, signal: combined, windowsHide: true },
        ).catch(() => ({ stdout: "" }));
        if (hasWin32RegistryNoCloudFlag(regOut.stdout)) {
          return { confirmed: true, source: "local_daemon_env" };
        }
      }
      return { confirmed: false, reason: "ollama_cloud_not_disabled" };
    } catch {
      return { confirmed: false, reason: "ollama_cloud_not_disabled" };
    }
  }

  const uid = typeof process.getuid === "function" ? String(process.getuid()) : undefined;
  try {
    const lsofArgs = [
      "-nP",
      ...(uid ? ["-a", "-u", uid] : []),
      `-iTCP:${port}`,
      "-sTCP:LISTEN",
      "-Fp",
      "-Fc",
    ];
    const { stdout } = await runExecFile("lsof", lsofArgs, {
      timeout: 1500,
      maxBuffer: 64 * 1024,
      signal: combined,
    });
    const listeners: Array<{ pid: number; command: string }> = [];
    let currentPid: number | undefined;
    for (const line of stdout.split(/\r?\n/)) {
      if (line.startsWith("p")) {
        const parsedPid = Number(line.slice(1));
        currentPid = Number.isSafeInteger(parsedPid) && parsedPid > 0 ? parsedPid : undefined;
      } else if (line.startsWith("c") && currentPid !== undefined) {
        listeners.push({ pid: currentPid, command: line.slice(1).trim() });
      }
    }
    if (!listeners.length) {
      return { confirmed: false, reason: "ollama_listener_not_found" };
    }
    for (const listener of listeners) {
      const baseCmd = path.posix.basename(listener.command).toLowerCase();
      if (baseCmd !== "ollama") {
        return { confirmed: false, reason: "ollama_listener_not_ollama_binary" };
      }
      let envText = "";
      if (platform === "linux") {
        envText = await fs.readFile(`/proc/${listener.pid}/environ`, "utf8").catch(() => "");
      } else {
        const psOut = await runExecFile("ps", ["eww", "-o", "command=", "-p", String(listener.pid)], {
          timeout: 1500,
          maxBuffer: 256 * 1024,
          signal: combined,
        });
        envText = psOut.stdout;
      }
      if (!hasNoCloudEnvFlag(envText)) {
        return { confirmed: false, reason: "ollama_cloud_not_disabled" };
      }
    }
    return { confirmed: true, source: "local_daemon_env" };
  } catch {
    // A process inspection timeout is not evidence that cloud is enabled.
    // Keep the proof unverified, but let the isolated lane recheck metadata.
    return { confirmed: false, reason: timeout.aborted&&!signal?.aborted?"ollama_listener_inspection_timeout":"ollama_listener_inspection_failed" };
  }
}

/**
 * Computes the effective egress policy across all active grants in scope.
 * - Public/local-non-private grants impose no cloud restriction.
 * - Private/intranet grants default to `local_only`.
 * - Multiple private grants take the strict INTERSECTION of their allowed runtime IDs
 *   (e.g. A allows X, B allows Y => intersection empty => local_only).
 */
export function effectiveEgressPolicy(
  grants: readonly UnderstandingGrant[],
  options: {
    taskId?: string;
    taskConsents?: Readonly<Record<string, TaskCloudEgressConsent>>;
    now?: number;
    maxConsentTtlMs?: number;
  } = {},
): EffectiveEgressPolicy {
  const now = options.now ?? Date.now();
  const maxConsentTtlMs = options.maxConsentTtlMs ?? ONE_TIME_CLOUD_CONSENT_TTL_MS;
  const scopedGrants = options.taskId
    ? bindGrantsForTaskEgress(options.taskId, grants, options.taskConsents, { now, maxTtlMs: maxConsentTtlMs })
    : grants;
  const privateGrants = scopedGrants.filter(isPrivateGrant);
  if (!privateGrants.length) {
    return {
      constrained: false,
      mode: "unrestricted",
      allowedRuntimeIds: null,
      privateGrantIds: [],
      intersectionEmpty: false,
    };
  }

  let intersection: Set<string> | undefined;
  for (const grant of privateGrants) {
    const policy = grant.contentEgressPolicy ?? { mode: "local_only" as const };
    if (policy.mode === "local_only") {
      return {
        constrained: true,
        mode: "local_only",
        allowedRuntimeIds: [],
        privateGrantIds: privateGrants.map(g => g.id),
        intersectionEmpty: false,
      };
    }
    if (policy.authorizedAt !== undefined) {
      const authMs = Date.parse(policy.authorizedAt);
      if (!Number.isFinite(authMs) || authMs > now + CONSENT_FUTURE_SKEW_MS || now - authMs > maxConsentTtlMs) {
        return {
          constrained: true,
          mode: "local_only",
          allowedRuntimeIds: [],
          privateGrantIds: privateGrants.map(g => g.id),
          intersectionEmpty: false,
        };
      }
    }
    const nextSet = new Set(policy.allowedRuntimeIds);
    if (!intersection) {
      intersection = nextSet;
    } else {
      intersection = new Set([...intersection].filter(id => nextSet.has(id)));
    }
  }

  const allowed = [...(intersection ?? [])];
  if (!allowed.length) {
    return {
      constrained: true,
      mode: "local_only",
      allowedRuntimeIds: [],
      privateGrantIds: privateGrants.map(g => g.id),
      intersectionEmpty: true,
    };
  }
  return {
    constrained: true,
    mode: "allow_specific_cloud",
    allowedRuntimeIds: allowed,
    privateGrantIds: privateGrants.map(g => g.id),
    intersectionEmpty: false,
  };
}

/**
 * Builds a fail-closed local Ollama execution verifier:
 * 1. Confirms loopback `http://` origin with no credentials/redirects.
 * 2. Confirms the local Ollama daemon has cloud features disabled (`OLLAMA_NO_CLOUD=1`
 *    on the verified local `ollama` process, or a BetterMe Host-managed no-cloud instance).
 * 3. Queries `/api/version` for a valid semver Ollama daemon.
 * 4. Queries `/api/tags` and verifies the exact installed model has NO `remote_host` /
 *    `remote_model`, no `-cloud`/`:cloud` tag, a real 64-hex SHA-256 digest, and real
 *    local weights (`size >= 1 MiB`, rejecting 0-byte cloud stubs).
 * 5. Queries `POST /api/show` (`{ model }`) and verifies local weight format (`gguf` /
 *    `safetensors`), no `remote_host` / `remote_model`, and no `Modelfile` `FROM`
 *    pointing to `http(s)://`, `ollama.com`, or `-cloud`/`:cloud` models.
 */
export function createLocalOllamaVerifier(deps: {
  inspectDaemonCloudDisabled?: (origin: string, signal?: AbortSignal) => Promise<OllamaDaemonCloudCheckResult>;
  fetchImpl?: typeof fetch;
} = {}): LocalOllamaVerifier {
  const inspectDaemon = deps.inspectDaemonCloudDisabled ?? inspectLoopbackOllamaDaemon;
  const fetchFn = deps.fetchImpl ?? fetch;

  return async ({ origin, model, signal }) => {
    const trimmedModel = model.trim();
    if (!trimmedModel || isCloudTaggedModelName(trimmedModel)) {
      return { verifiedLocal: false, reason: "ollama_cloud_tagged_model" };
    }
    let endpoint: URL;
    try {
      endpoint = new URL(origin);
    } catch {
      return { verifiedLocal: false, reason: "invalid_local_endpoint" };
    }
    if (
      endpoint.protocol !== "http:"
      || !isLoopbackHost(endpoint.hostname)
      || endpoint.username
      || endpoint.password
      || endpoint.search
      || endpoint.hash
    ) {
      return { verifiedLocal: false, reason: "non_loopback_endpoint" };
    }

    const timeout = AbortSignal.timeout(3000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

    const daemonCheck = await inspectDaemon(endpoint.origin, combined);
    if (!daemonCheck.confirmed) {
      return { verifiedLocal: false, reason: timeout.aborted&&!signal?.aborted?"ollama_verification_timeout":daemonCheck.reason };
    }

    try {
      const verRes = await fetchFn(`${endpoint.origin}/api/version`, { signal: combined, redirect: "error" });
      if (!verRes.ok) return { verifiedLocal: false, reason: "ollama_daemon_unverified" };
      const ver = ollamaVersionSchema.parse(await readBoundedJson(verRes, 4096, combined));
      if (!/^\d+\.\d+\.\d+/.test(ver.version)) {
        return { verifiedLocal: false, reason: "ollama_daemon_unverified" };
      }

      const tagsRes = await fetchFn(`${endpoint.origin}/api/tags`, { signal: combined, redirect: "error" });
      if (!tagsRes.ok) return { verifiedLocal: false, reason: "ollama_tags_unavailable" };
      const tags = ollamaTagsSchema.parse(await readBoundedJson(tagsRes, 1_000_000, combined));

      const entry = tags.models.find(item =>
        item.name === trimmedModel
        || item.model === trimmedModel
        || (!trimmedModel.includes(":") && item.name === `${trimmedModel}:latest`),
      );
      if (!entry) return { verifiedLocal: false, reason: "ollama_local_model_not_installed" };
      if (
        entry.remote_host !== undefined
        || entry.remote_model !== undefined
        || isCloudTaggedModelName(entry.name)
        || (entry.model !== undefined && isCloudTaggedModelName(entry.model))
      ) {
        return { verifiedLocal: false, reason: "ollama_remote_proxied_model" };
      }
      if (typeof entry.size !== "number" || !Number.isFinite(entry.size) || entry.size < MIN_LOCAL_WEIGHT_BYTES) {
        return { verifiedLocal: false, reason: "ollama_missing_local_weights" };
      }
      const digest = entry.digest.replace(/^sha256:/, "");
      if (!/^[a-f0-9]{64}$/i.test(digest)) {
        return { verifiedLocal: false, reason: "ollama_invalid_local_digest" };
      }

      const showRes = await fetchFn(`${endpoint.origin}/api/show`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: entry.name }),
        signal: combined,
        redirect: "error",
      });
      if (!showRes.ok) return { verifiedLocal: false, reason: "ollama_show_unavailable" };
      const show = ollamaShowSchema.parse(await readBoundedJson(showRes, 1_000_000, combined));
      if (show.remote_host !== undefined || show.remote_model !== undefined) {
        return { verifiedLocal: false, reason: "ollama_remote_proxied_model" };
      }
      if (hasCloudReferenceInModelfile(show.modelfile)) {
        return { verifiedLocal: false, reason: "ollama_modelfile_cloud_reference" };
      }
      const format = show.details?.format?.trim().toLowerCase() ?? "";
      if (!ALLOWED_LOCAL_WEIGHT_FORMATS.has(format)) {
        return { verifiedLocal: false, reason: "ollama_unverified_weight_format" };
      }

      const fingerprint = createHash("sha256").update(JSON.stringify({
        origin: endpoint.origin,
        version: ver.version,
        model: entry.name,
        digest,
        size: entry.size,
        format,
        modelfileHash: createHash("sha256").update(show.modelfile ?? "").digest("hex"),
        cloudDisabledSource: daemonCheck.source,
      })).digest("hex");

      return {
        verifiedLocal: true,
        backend: "ollama-verified-local",
        model: entry.name,
        digest,
        fingerprint,
        cloudDisabledSource: daemonCheck.source,
      };
    } catch {
      return { verifiedLocal: false, reason: timeout.aborted&&!signal?.aborted?"ollama_verification_timeout":"ollama_verification_failed" };
    }
  };
}

export const defaultLocalOllamaVerifier: LocalOllamaVerifier = createLocalOllamaVerifier();

/**
 * Fail-closed local execution proof:
 * localhost URLs, locally spawned CLIs (native:*), and model names alone NEVER prove
 * inference happens locally. Only a live-verified local runtime (with cloud disabled,
 * verified local weights, and non-cloud Modelfile manifest) passes.
 */
export async function verifyRuntimeLocalExecution(
  runtime: UnderstandingRuntime | undefined,
  options: { verifyLocalOllama?: LocalOllamaVerifier; signal?: AbortSignal } = {},
): Promise<LocalExecutionVerification> {
  if (!runtime) return { verifiedLocal: false, reason: "runtime_details_unavailable" };
  if (runtime.kind !== "model") {
    return { verifiedLocal: false, reason: `${runtime.kind}_execution_location_unverified` };
  }
  const { provider, model, baseUrl } = runtime.modelSettings;
  if (provider !== "ollama") {
    return { verifiedLocal: false, reason: "provider_not_verifiably_local" };
  }
  if (!baseUrl) {
    return { verifiedLocal: false, reason: "missing_ollama_endpoint" };
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return { verifiedLocal: false, reason: "invalid_ollama_endpoint" };
  }
  if (parsed.protocol !== "http:" || !isLoopbackHost(parsed.hostname) || parsed.username || parsed.password) {
    return { verifiedLocal: false, reason: "non_loopback_ollama_endpoint" };
  }
  if (isCloudTaggedModelName(model)) {
    return { verifiedLocal: false, reason: "ollama_cloud_tagged_model" };
  }
  const verifier = options.verifyLocalOllama ?? defaultLocalOllamaVerifier;
  return verifier({ origin: parsed.origin, model, signal: options.signal });
}

/**
 * Enforces the private source content egress policy BEFORE any model request is sent.
 * Throws `CareerTaskError("private_source_egress_denied", 403)` so cloud or unverified
 * endpoints receive 0 requests on violation.
 */
export async function assertRuntimeAllowedForGrants(params: {
  grants: readonly UnderstandingGrant[];
  runtime?: UnderstandingRuntime;
  runtimeBinding: CareerRuntimeBinding;
  verifyLocalOllama?: LocalOllamaVerifier;
  signal?: AbortSignal;
  taskId?: string;
  taskConsents?: Readonly<Record<string, TaskCloudEgressConsent>>;
  now?: number;
  maxConsentTtlMs?: number;
}): Promise<{
  policy: EffectiveEgressPolicy;
  verifiedLocal: boolean;
  localProof?: VerifiedLocalOllamaProof;
}> {
  const policy = effectiveEgressPolicy(params.grants, {
    taskId: params.taskId,
    taskConsents: params.taskConsents,
    now: params.now,
    maxConsentTtlMs: params.maxConsentTtlMs,
  });
  if (!policy.constrained) {
    return { policy, verifiedLocal: false };
  }

  // Verified local inference (cloud-disabled daemon + verified local weights) is permitted.
  const localProof = await verifyRuntimeLocalExecution(params.runtime, {
    verifyLocalOllama: params.verifyLocalOllama,
    signal: params.signal,
  });
  if (localProof.verifiedLocal) {
    return { policy, verifiedLocal: true, localProof };
  }

  // Cloud or unverified runtime: permitted ONLY if explicitly in the intersection of
  // every active private grant's authorized runtimeBinding.id list.
  if (
    policy.mode === "allow_specific_cloud"
    && policy.allowedRuntimeIds?.includes(params.runtimeBinding.id)
  ) {
    return { policy, verifiedLocal: false };
  }

  throw new CareerTaskError("private_source_egress_denied", 403);
}
