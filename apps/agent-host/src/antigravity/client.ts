import { createHash } from "node:crypto";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  AntigravityAuthMethodSchema,
  AntigravityEffortLevelSchema,
  AntigravityPermissionModeSchema,
  AntigravityTierInfoSchema,
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  parseAntigravityModelSlug,
  resolveAntigravityModelSlug,
  type AgentPlanEntry,
  type AgentToolLocation,
  type AgentToolStatus,
  type AntigravityAuthMethod,
  type AntigravityAuthMethodId,
  type AntigravityEffortLevel,
  type AntigravityModelDescriptor,
  type AntigravityModelFamily,
  type AntigravityPermissionMode,
  type AntigravityTierInfo,
} from "@better-me/agent-contracts";
import type { TaskImage } from "../kernel/model-protocol.js";
import type { TaskExecutionRunRecorder } from "../tasks/execution-stream.js";

/** Allow >= 2 MiB NDJSON frames (`available_commands_update` can exceed 140 KB). */
export const MAX_ACP_LINE_BYTES = 4 * 1024 * 1024;
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const DEFAULT_PROMPT_TIMEOUT_MS = 180_000;
const STANDBY_TTL_MS = 120_000;
const RELATIVE_APP_DATA_DIR_RE = /^[a-z0-9][a-z0-9._-]{0,80}$/i;
const RELATIVE_GEMINI_DIR_RE = /^\.betterme-agy-profiles\/(?:owners\/[a-f0-9]{12}\/)?agy_[a-z0-9]{4,24}$/;

export class AntigravityAcpError extends Error {
  constructor(
    readonly kind: "auth" | "permission" | "protocol" | "unavailable" | "timeout" | "cancelled" | "limit",
    readonly code: string,
    override readonly message: string,
    readonly status = 502,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "AntigravityAcpError";
  }
}

export type AntigravityStdioProcess = Pick<
  ChildProcessByStdio<Writable, Readable, Readable>,
  "pid" | "stdin" | "stdout" | "stderr" | "kill" | "on" | "once" | "removeListener"
>;

export type AntigravitySpawnFn = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => AntigravityStdioProcess;

export interface AntigravityTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

export interface AntigravityInitializeInfo {
  protocolVersion: number;
  version?: string;
  authMethods: AntigravityAuthMethod[];
  supportsImages: boolean;
}

export interface AntigravitySessionCatalog {
  sessionId: string;
  models: AntigravityModelDescriptor[];
  availableModes: AntigravityPermissionMode[];
  defaultModelId: string;
  defaultEffort: AntigravityEffortLevel;
  tier?: AntigravityTierInfo;
}

export interface AntigravityPromptInput {
  prompt: string;
  systemAppend?: string;
  model: string;
  effort?: AntigravityEffortLevel;
  permissionMode?: AntigravityPermissionMode;
  images?: TaskImage[];
  signal?: AbortSignal;
  timeoutMs?: number;
  recorder?: TaskExecutionRunRecorder;
  onEffortApplied?: (effort: AntigravityEffortLevel) => void;
}

export interface AntigravityPromptOutput {
  text: string;
  resolvedModelSlug: string;
  baseModelId: string;
  effort?: AntigravityEffortLevel;
  stopReason: string;
  usage?: AntigravityTokenUsage;
  tier?: AntigravityTierInfo;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates that `--app-data-dir` is a strictly relative directory name.
 * Verified against `agy acp` 1.5.18: passing an absolute path triggers
 * `-32603: language server failed to start: must not be absolute: <path>`.
 */
export function validateRelativeAppDataDir(appDataDir: string): string {
  const trimmed = appDataDir.trim();
  if (
    !trimmed ||
    path.isAbsolute(trimmed) ||
    path.win32.isAbsolute(trimmed) ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    !RELATIVE_APP_DATA_DIR_RE.test(trimmed)
  ) {
    throw new AntigravityAcpError(
      "protocol",
      "invalid_acp_app_data_dir",
      "Antigravity --app-data-dir 必须为安全的相对目录名，禁止传入绝对路径。",
      400,
    );
  }
  return trimmed;
}

/**
 * Validates that `--gemini-dir` points strictly to a BetterMe-managed relative
 * secondary account directory (`.betterme-agy-profiles/agy_<id>`), rejecting
 * absolute paths, backslashes, and any `..` traversal segments.
 */
export function validateRelativeGeminiDir(geminiDir: string): string {
  const trimmed = geminiDir.trim();
  if (
    !trimmed ||
    path.isAbsolute(trimmed) ||
    path.win32.isAbsolute(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    !RELATIVE_GEMINI_DIR_RE.test(trimmed)
  ) {
    throw new AntigravityAcpError(
      "protocol",
      "invalid_acp_gemini_dir",
      "Antigravity --gemini-dir 必须为受管的相对目录（.betterme-agy-profiles/agy_*），禁止绝对路径或目录穿越。",
      400,
    );
  }
  return trimmed;
}

/**
 * Strictly validates ACP permission modes (`default | accept-edits | plan | auto`).
 * Explicitly rejects T3 Code's `yolo` mode or any unlisted string before dispatch.
 */
export function validateAntigravityPermissionMode(mode: unknown): AntigravityPermissionMode {
  const parsed = AntigravityPermissionModeSchema.safeParse(mode);
  if (!parsed.success) {
    throw new AntigravityAcpError(
      "permission",
      "unsupported_permission_mode",
      "不支持该 Antigravity 权限模式（例如 yolo 已禁用）；仅支持 default、accept-edits、plan 或 auto。",
      400,
    );
  }
  return parsed.data;
}

function classifyRpcFailure(rawMessage: string, rpcCode?: number): AntigravityAcpError {
  const lower = rawMessage.toLowerCase();
  if (
    lower.includes("sign-in was cancelled") ||
    lower.includes("signin was cancelled") ||
    rpcCode === -32800
  ) {
    return new AntigravityAcpError("cancelled", "cancelled", "Google 登录授权已取消。", 409);
  }
  if (
    lower.includes("not logged in") ||
    lower.includes("not authenticated") ||
    lower.includes("login required") ||
    lower.includes("authentication") ||
    lower.includes("missing_oauth_scope") ||
    lower.includes("oauth") ||
    lower.includes("credentials")
  ) {
    return new AntigravityAcpError(
      "auth",
      "antigravity_auth_required",
      "Antigravity 尚未完成 Google 官方授权，请点击「使用 Google 账号登录」自动打开浏览器完成授权并接入。",
      401,
    );
  }
  if (
    lower.includes("quota") ||
    lower.includes("rate limit") ||
    lower.includes("rate_limit") ||
    lower.includes("resource_exhausted") ||
    lower.includes("too many requests") ||
    lower.includes("429") ||
    lower.includes("exhausted")
  ) {
    return new AntigravityAcpError(
      "limit",
      "antigravity_quota_exceeded",
      "当前 Antigravity 账号或所选模型额度已达上限，请切换模型或稍后再试；未自动切换付费 API。",
      429,
      true,
    );
  }
  if (lower.includes("must not be absolute")) {
    return new AntigravityAcpError("protocol", "invalid_acp_app_data_dir", "Antigravity --app-data-dir 必须为相对目录名。", 400);
  }
  return new AntigravityAcpError(
    "protocol",
    rpcCode === -32601 ? "acp_method_unsupported" : "antigravity_acp_error",
    "Antigravity ACP 服务未能完成当前请求，请检查登录状态或稍后重试。",
    502,
  );
}

function inferModelFamily(id: string): { family: AntigravityModelFamily; isOrchestrator: boolean; shortName: string; recommended?: boolean; deprecated?: boolean } {
  const preset = DEFAULT_ANTIGRAVITY_MODEL_CATALOG.find((item) => item.id === id);
  if (preset) {
    return {
      family: preset.family,
      isOrchestrator: preset.isOrchestrator,
      shortName: preset.shortName,
      ...(preset.recommended ? { recommended: true } : {}),
      ...(preset.deprecated ? { deprecated: true } : {}),
    };
  }
  if (id.includes("orchestrator")) {
    const suffix = id.split("-").at(-1) ?? "Auto";
    return {
      family: "orchestrator",
      isOrchestrator: true,
      shortName: `Orch · ${suffix.charAt(0).toUpperCase()}${suffix.slice(1)}`,
      ...(id.includes("argon") ? { deprecated: true } : {}),
    };
  }
  if (id.startsWith("claude-")) {
    const short = id
      .replace(/^claude-/, "")
      .replace(/-(\d+)-(\d+)$/, " $1.$2")
      .replace(/^\w/, (ch) => ch.toUpperCase());
    return { family: "claude", isOrchestrator: false, shortName: short.slice(0, 80) };
  }
  const short = id
    .replace(/^gemini-/, "")
    .replace(/-/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
  return {
    family: "gemini",
    isOrchestrator: false,
    shortName: short.slice(0, 80),
    ...(id.includes("argon") || id.includes("3.8") ? { deprecated: true } : {}),
  };
}

export function extractCatalogFromSessionResult(result: Record<string, unknown>): AntigravitySessionCatalog {
  const sessionId = typeof result["sessionId"] === "string" ? result["sessionId"] : "";
  if (!sessionId) {
    throw new AntigravityAcpError("protocol", "acp_invalid_session", "Antigravity ACP 未返回有效会话标识。", 502);
  }

  const configOptions = Array.isArray(result["configOptions"]) ? result["configOptions"].filter(isRecord) : [];
  const modelOption = configOptions.find((opt) => opt["id"] === "model");
  const thoughtOption = configOptions.find((opt) => opt["id"] === "thought_level");
  const modeOption = configOptions.find((opt) => opt["id"] === "mode");

  const modelsContainer = isRecord(result["models"]) ? result["models"] : {};
  const rawAvailableModels = Array.isArray(modelsContainer["availableModels"])
    ? modelsContainer["availableModels"].filter(isRecord)
    : [];

  const availableSlugs = new Set<string>(
    rawAvailableModels
      .map((entry) => (typeof entry["modelId"] === "string" ? entry["modelId"].trim() : ""))
      .filter(Boolean),
  );

  const baseModelOptions = Array.isArray(modelOption?.["options"])
    ? (modelOption["options"] as unknown[]).filter(isRecord)
    : [];

  const models: AntigravityModelDescriptor[] = [];
  if (baseModelOptions.length > 0) {
    for (const opt of baseModelOptions) {
      const id = typeof opt["value"] === "string" ? opt["value"].trim() : "";
      const name = typeof opt["name"] === "string" ? opt["name"].trim() : id;
      if (!id) continue;
      const meta = inferModelFamily(id);
      const supportedEfforts: AntigravityEffortLevel[] = [];
      for (const effort of ["low", "medium", "high", "xhigh"] as const) {
        if (availableSlugs.has(`${id}-${effort}`)) supportedEfforts.push(effort);
      }
      const isOrchestrator = meta.isOrchestrator || (supportedEfforts.length === 0 && availableSlugs.has(id));
      const fallbackEfforts = isOrchestrator
        ? []
        : supportedEfforts.length > 0
          ? supportedEfforts
          : (DEFAULT_ANTIGRAVITY_MODEL_CATALOG.find((m) => m.id === id)?.supportedEfforts ?? ["low", "medium", "high"]);
      const defaultEffort = isOrchestrator
        ? undefined
        : fallbackEfforts.includes("high")
          ? "high"
          : fallbackEfforts.at(-1);
      const plannerMatch = /\(([^)]+)\)/.exec(name);
      const extractedPlanner = isOrchestrator
        ? (plannerMatch?.[1]?.trim() || name.replace(/^Orchestrator\b[\s:-]*/i, "").trim() || name).slice(0, 80)
        : undefined;
      models.push({
        id,
        name: name.slice(0, 200),
        shortName: meta.shortName,
        family: meta.family,
        supportedEfforts: [...fallbackEfforts],
        ...(defaultEffort ? { defaultEffort } : {}),
        isOrchestrator,
        ...(extractedPlanner ? { plannerLabel: extractedPlanner } : {}),
        ...(meta.recommended ? { recommended: true } : {}),
        ...(meta.deprecated ? { deprecated: true } : {}),
      });
    }
  } else {
    models.push(...DEFAULT_ANTIGRAVITY_MODEL_CATALOG.map((item) => ({ ...item, supportedEfforts: [...item.supportedEfforts] })));
  }

  const rawModes = Array.isArray(modeOption?.["options"])
    ? (modeOption["options"] as unknown[]).filter(isRecord)
    : isRecord(result["modes"]) && Array.isArray((result["modes"] as Record<string, unknown>)["availableModes"])
      ? ((result["modes"] as Record<string, unknown>)["availableModes"] as unknown[]).filter(isRecord)
      : [];
  const availableModes = rawModes
    .map((m) => {
      const candidate = typeof m["value"] === "string" ? m["value"] : typeof m["id"] === "string" ? m["id"] : "";
      const parsed = AntigravityPermissionModeSchema.safeParse(candidate);
      return parsed.success ? parsed.data : undefined;
    })
    .filter((v): v is AntigravityPermissionMode => Boolean(v));

  const defaultModelId =
    (typeof modelOption?.["currentValue"] === "string" && modelOption["currentValue"].trim()) ||
    models[0]?.id ||
    "gemini-4-neon";
  const parsedDefaultEffort = AntigravityEffortLevelSchema.safeParse(thoughtOption?.["currentValue"]);
  const defaultEffort = parsedDefaultEffort.success ? parsedDefaultEffort.data : "high";

  let tier: AntigravityTierInfo | undefined;
  const metaObj = isRecord(result["_meta"]) ? result["_meta"] : undefined;
  const agyMeta = metaObj && isRecord(metaObj["antigravity"]) ? metaObj["antigravity"] : undefined;
  const rawTier = (agyMeta && isRecord(agyMeta["tier"]) ? agyMeta["tier"] : undefined) ??
    (metaObj && isRecord(metaObj["tier"]) ? metaObj["tier"] : undefined);
  if (rawTier && typeof rawTier["id"] === "string" && typeof rawTier["name"] === "string") {
    const normalizedTier = {
      id: rawTier["id"],
      name: rawTier["name"],
      ...(typeof rawTier["upgradeUri"] === "string" && rawTier["upgradeUri"].trim()
        ? { upgradeUri: rawTier["upgradeUri"] }
        : {}),
    };
    const parsedTier = AntigravityTierInfoSchema.safeParse(normalizedTier);
    if (parsedTier.success) tier = parsedTier.data;
  }

  return {
    sessionId,
    models,
    availableModes: availableModes.length > 0 ? availableModes : ["default", "accept-edits", "auto", "plan"],
    defaultModelId,
    defaultEffort,
    ...(tier ? { tier } : {}),
  };
}

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): AntigravityStdioProcess {
  return spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    shell: false,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function buildCleanAcpEnv(extraEnv?: NodeJS.ProcessEnv, homeDirectory?: string): NodeJS.ProcessEnv {
  const baseEnv = extraEnv ?? process.env;
  const home = homeDirectory ?? baseEnv["HOME"] ?? os.homedir();
  const pathVal = baseEnv["PATH"] || "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin";
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    PATH: pathVal,
    LANG: baseEnv["LANG"] ?? "en_US.UTF-8",
    NO_COLOR: "1",
    CI: "1",
    DO_NOT_TRACK: "1",
    DISABLE_TELEMETRY: "1",
    ...(process.platform === "darwin" ? { SSL_CERT_FILE: baseEnv["SSL_CERT_FILE"] ?? "/private/etc/ssl/cert.pem" } : {}),
  };
  // Preserve explicit proxy, browser launch helpers, or Gemini API / Vertex env vars when configured.
  for (const key of [
    "USER",
    "LOGNAME",
    "TMPDIR",
    "TEMP",
    "TMP",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "BROWSER",
    "SYSTEMROOT",
    "COMSPEC",
    "WINDIR",
    "PATHEXT",
    "APPDATA",
    "LOCALAPPDATA",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "GEMINI_API_KEY",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_APPLICATION_CREDENTIALS",
  ]) {
    if (baseEnv[key]) env[key] = baseEnv[key];
  }
  return env;
}

type ActiveSessionHandler = {
  onUpdate: (update: Record<string, unknown>) => void;
  onPermissionDenied: (toolCallId: string, title: string) => void;
};

export interface AntigravityAcpClientOptions {
  command: string;
  appDataDir: string;
  /** Optional isolated relative `--gemini-dir` (`.betterme-agy-profiles/agy_*`). */
  geminiDir?: string;
  /** Additional CLI flags appended after standard ACP flags (test seam only). */
  extraArgs?: readonly string[];
  homeDirectory?: string;
  env?: NodeJS.ProcessEnv;
  spawnProcess?: AntigravitySpawnFn;
  /** Whether to isolate each session into its own worker (`--process-per-session`, default `true`). */
  processPerSession?: boolean;
  /** Whether to run with `--sandbox` (default `true`). */
  sandbox?: boolean;
  /** Whether to maintain a single-use pre-warmed standby ACP session between turns. */
  enableWarmSession?: boolean;
  rpcTimeoutMs?: number;
}

interface StandbySessionEntry {
  sessionId: string;
  sessionCwd: string;
  catalog: AntigravitySessionCatalog;
  configOptions: Record<string, unknown>[];
  systemAppendHash: string;
  createdAtMs: number;
}

function hashSystemAppend(text?: string): string {
  return text ? createHash("sha256").update(text).digest("hex") : "";
}

/**
 * Persistent per-owner JSON-RPC 2.0 NDJSON client over `agy acp --stdio --process-per-session`.
 */
export class AntigravityAcpClientProcess {
  private readonly appDataDir: string;
  private readonly geminiDir?: string;
  private readonly spawnFn: AntigravitySpawnFn;
  private readonly rpcTimeoutMs: number;
  private child?: AntigravityStdioProcess;
  private workspaceTempDir?: string;
  private initPromise?: Promise<AntigravityInitializeInfo>;
  private nextId = 1;
  private stdoutBuffer = "";
  private closed = false;
  private readonly pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly sessionHandlers = new Map<string, ActiveSessionHandler>();
  private readonly pendingCleanups = new Set<Promise<void>>();
  private standby?: StandbySessionEntry;
  private standbyPromise?: Promise<void>;

  constructor(private readonly options: AntigravityAcpClientOptions) {
    this.appDataDir = validateRelativeAppDataDir(options.appDataDir);
    this.geminiDir =
      options.geminiDir !== undefined ? validateRelativeGeminiDir(options.geminiDir) : undefined;
    this.spawnFn = options.spawnProcess ?? defaultSpawn;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  }

  get isAlive(): boolean {
    return Boolean(this.child && !this.closed);
  }

  async ensureInitialized(): Promise<AntigravityInitializeInfo> {
    if (this.closed) {
      throw new AntigravityAcpError("unavailable", "acp_client_closed", "Antigravity ACP 连接已关闭。", 409);
    }
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.bootAndInitialize().catch((err) => {
      this.initPromise = undefined;
      void this.terminateProcess();
      throw err;
    });
    return this.initPromise;
  }

  private async bootAndInitialize(): Promise<AntigravityInitializeInfo> {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-acp-cwd-"));
    await fs.chmod(tempDir, 0o700).catch(() => {});
    this.workspaceTempDir = tempDir;

    const args = [
      ...(this.options.extraArgs ?? []),
      "acp",
      ...(this.geminiDir ? ["--gemini-dir", this.geminiDir] : []),
      "--stdio",
      ...(this.options.processPerSession !== false ? ["--process-per-session"] : []),
      "--disable-telemetry",
      "--include-default-customizations=false",
      ...(this.options.sandbox !== false ? ["--sandbox"] : []),
      "--app-data-dir",
      this.appDataDir,
    ];
    const env = buildCleanAcpEnv(this.options.env, this.options.homeDirectory);
    const child = this.spawnFn(this.options.command, args, { cwd: tempDir, env });
    this.child = child;
    this.stdoutBuffer = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleStdoutChunk(chunk));
    child.stderr.on("data", () => {
      // Drain stderr pipe so child never blocks; raw stderr is never persisted or echoed.
    });
    child.once("error", () => {
      this.failAllPending(
        new AntigravityAcpError("unavailable", "antigravity_spawn_failed", "无法启动本机 Antigravity ACP 进程。", 503),
      );
    });
    child.once("close", () => {
      if (this.child === child) {
        this.child = undefined;
        this.initPromise = undefined;
      }
      this.failAllPending(
        new AntigravityAcpError("unavailable", "antigravity_process_exited", "Antigravity ACP 进程已退出。", 502, true),
      );
    });

    const raw = await this.sendRequest("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: {
        name: "BetterMe-AgentOS",
        version: "1.5.0",
      },
    });
    if (!isRecord(raw)) {
      throw new AntigravityAcpError("protocol", "acp_invalid_initialize", "Antigravity ACP 初始化响应无效。", 502);
    }
    const agentInfo = isRecord(raw["agentInfo"]) ? raw["agentInfo"] : undefined;
    const version = typeof agentInfo?.["version"] === "string" ? agentInfo["version"] : undefined;
    const rawAuth = Array.isArray(raw["authMethods"]) ? raw["authMethods"].filter(isRecord) : [];
    const authMethods = rawAuth
      .map((item) =>
        AntigravityAuthMethodSchema.safeParse({
          id: item["id"],
          name: item["name"],
          ...(typeof item["description"] === "string" ? { description: item["description"] } : {}),
        }),
      )
      .filter((parsed): parsed is { success: true; data: AntigravityAuthMethod } => parsed.success)
      .map((parsed) => parsed.data);
    const caps = isRecord(raw["agentCapabilities"]) ? raw["agentCapabilities"] : undefined;
    const promptCaps = caps && isRecord(caps["promptCapabilities"]) ? caps["promptCapabilities"] : undefined;
    const supportsImages = promptCaps?.["image"] !== false;

    return {
      protocolVersion: typeof raw["protocolVersion"] === "number" ? raw["protocolVersion"] : 1,
      ...(version ? { version } : {}),
      authMethods,
      supportsImages,
    };
  }

  async authenticate(
    methodId: AntigravityAuthMethodId = "oauth-personal",
    timeoutMs = 300_000,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.ensureInitialized();
    await this.sendRequest("authenticate", { methodId }, timeoutMs, signal);
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newlineIndex: number;
    while ((newlineIndex = this.stdoutBuffer.indexOf("\n")) !== -1) {
      const line = this.stdoutBuffer.slice(0, newlineIndex).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, "utf8") > MAX_ACP_LINE_BYTES) {
        this.failAllPending(
          new AntigravityAcpError("protocol", "acp_frame_too_large", "Antigravity ACP 单帧超出 4 MiB 安全上限。", 502),
        );
        void this.terminateProcess();
        return;
      }
      this.handleJsonRpcFrame(line);
    }
    if (Buffer.byteLength(this.stdoutBuffer, "utf8") > MAX_ACP_LINE_BYTES) {
      this.stdoutBuffer = "";
      this.failAllPending(
        new AntigravityAcpError("protocol", "acp_frame_too_large", "Antigravity ACP 缓冲区超出 4 MiB 安全上限。", 502),
      );
      void this.terminateProcess();
    }
  }

  private handleJsonRpcFrame(line: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(msg)) return;

    const hasId = typeof msg["id"] === "number" || typeof msg["id"] === "string";
    const method = typeof msg["method"] === "string" ? msg["method"] : undefined;

    // 1. Server -> Client Request (e.g. `session/request_permission`)
    if (hasId && method) {
      this.handleServerRequest(msg["id"] as number | string, method, isRecord(msg["params"]) ? msg["params"] : {});
      return;
    }

    // 2. Server -> Client Notification (`session/update`)
    if (!hasId && method === "session/update") {
      const params = isRecord(msg["params"]) ? msg["params"] : undefined;
      const sessionId = typeof params?.["sessionId"] === "string" ? params["sessionId"] : undefined;
      const update = params && isRecord(params["update"]) ? params["update"] : undefined;
      if (sessionId && update) {
        if (update["sessionUpdate"] === "available_commands_update") {
          // Drop bulky slash-command/skill manifest updates (>140 KB) after line framing.
          return;
        }
        this.sessionHandlers.get(sessionId)?.onUpdate(update);
      }
      return;
    }

    // 3. Response to a Client -> Server Request
    if (typeof msg["id"] === "number") {
      const pending = this.pending.get(msg["id"]);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(msg["id"]);
      if (isRecord(msg["error"])) {
        const errObj = msg["error"];
        const errMsg = typeof errObj["message"] === "string" ? errObj["message"] : "ACP error";
        const errCode = typeof errObj["code"] === "number" ? errObj["code"] : undefined;
        pending.reject(classifyRpcFailure(errMsg, errCode));
      } else {
        pending.resolve(msg["result"]);
      }
    }
  }

  private handleServerRequest(id: number | string, method: string, params: Record<string, unknown>): void {
    if (method === "session/request_permission") {
      // BetterMe Host strictly owns all workspace/file/tool consent. Auto-deny any
      // ambient tool permission request from the ACP subprocess immediately.
      const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : undefined;
      const toolCall = isRecord(params["toolCall"]) ? params["toolCall"] : undefined;
      const toolCallId = typeof toolCall?.["toolCallId"] === "string" ? toolCall["toolCallId"] : `perm_${String(id)}`;
      const title = typeof toolCall?.["title"] === "string" ? toolCall["title"] : "Permission request denied by BetterMe Host";
      const options = Array.isArray(params["options"]) ? params["options"].filter(isRecord) : [];
      const rejectOpt = options.find(
        (opt) => typeof opt["kind"] === "string" && opt["kind"].toLowerCase().includes("reject"),
      );
      const outcome =
        rejectOpt && typeof rejectOpt["optionId"] === "string"
          ? { outcome: "selected", optionId: rejectOpt["optionId"] }
          : { outcome: "cancelled" };
      this.writeRaw({ jsonrpc: "2.0", id, result: { outcome } });
      if (sessionId) {
        this.sessionHandlers.get(sessionId)?.onPermissionDenied(toolCallId, title);
      }
      return;
    }
    this.writeRaw({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unsupported client method: ${method}` },
    });
  }

  private writeRaw(payload: Record<string, unknown>): void {
    if (!this.child || this.closed || this.child.stdin.destroyed) {
      throw new AntigravityAcpError("unavailable", "acp_stdin_closed", "Antigravity ACP 标准输入不可用。", 502);
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    try {
      this.writeRaw({ jsonrpc: "2.0", method, params });
    } catch {
      // Best-effort notification during cancellation/cleanup.
    }
  }

  private sendRequest(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = this.rpcTimeoutMs,
    signal?: AbortSignal,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(id);
        reject(new AntigravityAcpError("cancelled", "cancelled", "请求已取消。", 409));
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        signal?.removeEventListener("abort", onAbort);
        reject(
          new AntigravityAcpError(
            "timeout",
            "antigravity_acp_timeout",
            `Antigravity ACP 请求超时 (${method})。`,
            504,
            true,
          ),
        );
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: (val) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(val);
        },
        reject: (err) => {
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
        timer,
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        this.writeRaw({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        signal?.removeEventListener("abort", onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private failAllPending(error: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(error);
    }
  }

  async probeCatalog(signal?: AbortSignal): Promise<{ init: AntigravityInitializeInfo; catalog: AntigravitySessionCatalog }> {
    const init = await this.ensureInitialized();
    const cwd = this.workspaceTempDir ?? os.tmpdir();
    const rawSession = await this.sendRequest("session/new", { cwd, mcpServers: [] }, this.rpcTimeoutMs, signal);
    if (!isRecord(rawSession)) {
      throw new AntigravityAcpError("protocol", "acp_invalid_session", "Antigravity ACP 会话创建响应格式无效。", 502);
    }
    const catalog = extractCatalogFromSessionResult(rawSession);
    await this.sendRequest("session/close", { sessionId: catalog.sessionId }, 5_000).catch(() => undefined);
    return { init, catalog };
  }

  private trackCleanup(job: Promise<void>): void {
    const tracked = job.catch(() => undefined).finally(() => {
      this.pendingCleanups.delete(tracked);
    });
    this.pendingCleanups.add(tracked);
  }

  private scheduleSessionCleanup(sessionId: string | undefined, sessionCwd?: string): void {
    if (sessionId) {
      this.sessionHandlers.delete(sessionId);
    }
    const closePromise =
      sessionId && !this.closed && this.isAlive
        ? this.sendRequest("session/close", { sessionId }, 3_000).catch(() => undefined)
        : Promise.resolve();
    const rmPromise = sessionCwd
      ? fs.rm(sessionCwd, { recursive: true, force: true }).catch(() => undefined)
      : Promise.resolve();
    this.trackCleanup(Promise.all([closePromise, rmPromise]).then(() => undefined));
  }

  private takeMatchingStandby(systemAppendHash: string): StandbySessionEntry | undefined {
    const entry = this.standby;
    if (!entry) return undefined;
    this.standby = undefined;
    if (
      this.closed ||
      !this.isAlive ||
      entry.systemAppendHash !== systemAppendHash ||
      Date.now() - entry.createdAtMs >= STANDBY_TTL_MS
    ) {
      this.scheduleSessionCleanup(entry.sessionId, entry.sessionCwd);
      return undefined;
    }
    return entry;
  }

  private async applySessionConfig(params: {
    sessionId: string;
    rawConfigOptions: Record<string, unknown>[];
    catalog: AntigravitySessionCatalog;
    model: string;
    effort?: AntigravityEffortLevel;
    permissionMode: AntigravityPermissionMode;
    signal?: AbortSignal;
  }): Promise<{
    baseModelId: string;
    effectiveEffort?: AntigravityEffortLevel;
    confirmedEffort?: AntigravityEffortLevel;
    currentConfigOptions: Record<string, unknown>[];
  }> {
    const parsedModel = parseAntigravityModelSlug(params.model, params.catalog.models);
    const baseModelId = parsedModel.baseModelId;
    const desiredEffort = params.effort ?? parsedModel.effort;

    let currentConfigOptions = params.rawConfigOptions;
    const modelConfig = currentConfigOptions.find((opt) => opt["id"] === "model");
    let modelConfigConfirmed = modelConfig?.["currentValue"] === baseModelId;
    if (!modelConfigConfirmed) {
      const setModelRes = await this.sendRequest(
        "session/set_config_option",
        { sessionId: params.sessionId, configId: "model", value: baseModelId },
        this.rpcTimeoutMs,
        params.signal,
      );
      if (isRecord(setModelRes) && Array.isArray(setModelRes["configOptions"])) {
        currentConfigOptions = setModelRes["configOptions"].filter(isRecord);
        modelConfigConfirmed = currentConfigOptions.find((opt) => opt["id"] === "model")?.["currentValue"] === baseModelId;
      }
    }

    let effectiveEffort: AntigravityEffortLevel | undefined;
    let confirmedEffort: AntigravityEffortLevel | undefined;
    const parallelUpdates: Array<Promise<unknown>> = [];
    const thoughtConfig = currentConfigOptions.find((opt) => opt["id"] === "thought_level");
    if (thoughtConfig) {
      const rawThoughtOptions = Array.isArray(thoughtConfig["options"])
        ? (thoughtConfig["options"] as unknown[]).filter(isRecord)
        : [];
      const advertisedEfforts = rawThoughtOptions
        .map((opt) => AntigravityEffortLevelSchema.safeParse(opt["value"]))
        .filter((p): p is { success: true; data: AntigravityEffortLevel } => p.success)
        .map((p) => p.data);
      const currentThought = AntigravityEffortLevelSchema.safeParse(thoughtConfig["currentValue"]);
      const target = desiredEffort ?? (currentThought.success ? currentThought.data : "high");
      effectiveEffort =
        advertisedEfforts.length === 0
          ? target
          : advertisedEfforts.includes(target)
            ? target
            : advertisedEfforts.includes("high")
              ? "high"
              : advertisedEfforts.at(-1)!;
      if (currentThought.success && currentThought.data === effectiveEffort) {
        if (modelConfigConfirmed) confirmedEffort = currentThought.data;
      } else {
        parallelUpdates.push(
          this.sendRequest(
            "session/set_config_option",
            { sessionId: params.sessionId, configId: "thought_level", value: effectiveEffort },
            this.rpcTimeoutMs,
            params.signal,
          ).then((res) => {
            if (isRecord(res) && Array.isArray(res["configOptions"])) {
              currentConfigOptions = res["configOptions"].filter(isRecord);
              const confirmed = AntigravityEffortLevelSchema.safeParse(
                currentConfigOptions.find((option) => option["id"] === "thought_level")?.["currentValue"],
              );
              if (confirmed.success && modelConfigConfirmed) confirmedEffort = confirmed.data;
            }
          }),
        );
      }
    }

    const modeConfig = currentConfigOptions.find((opt) => opt["id"] === "mode");
    if (!modeConfig || modeConfig["currentValue"] !== params.permissionMode) {
      parallelUpdates.push(
        this.sendRequest(
          "session/set_config_option",
          { sessionId: params.sessionId, configId: "mode", value: params.permissionMode },
          this.rpcTimeoutMs,
          params.signal,
        ).then((res) => {
          if (isRecord(res) && Array.isArray(res["configOptions"])) {
            currentConfigOptions = res["configOptions"].filter(isRecord);
          }
        }),
      );
    }

    if (parallelUpdates.length > 0) {
      await Promise.all(parallelUpdates);
    }

    return { baseModelId, effectiveEffort, confirmedEffort, currentConfigOptions };
  }

  async warmStandbySession(opts: {
    systemAppend?: string;
    model?: string;
    effort?: AntigravityEffortLevel;
    permissionMode?: AntigravityPermissionMode;
  } = {}): Promise<void> {
    if (!this.options.enableWarmSession || this.closed) return;
    if (this.standbyPromise) return this.standbyPromise;

    const systemAppendHash = hashSystemAppend(opts.systemAppend);
    if (
      this.standby &&
      this.standby.systemAppendHash === systemAppendHash &&
      Date.now() - this.standby.createdAtMs < STANDBY_TTL_MS &&
      this.isAlive
    ) {
      return;
    }
    if (this.standby) {
      const old = this.standby;
      this.standby = undefined;
      this.scheduleSessionCleanup(old.sessionId, old.sessionCwd);
    }

    const job = (async () => {
      await this.ensureInitialized();
      if (this.closed) return;
      const standbyCwd = await fs.mkdtemp(path.join(this.workspaceTempDir ?? os.tmpdir(), "turn-"));
      await fs.chmod(standbyCwd, 0o700).catch(() => {});
      let standbySessionId: string | undefined;
      try {
        const rawNew = await this.sendRequest(
          "session/new",
          {
            cwd: standbyCwd,
            mcpServers: [],
            ...(opts.systemAppend
              ? { _meta: { antigravity: { systemPrompt: { append: opts.systemAppend } } } }
              : {}),
          },
          this.rpcTimeoutMs,
        );
        if (this.closed || !isRecord(rawNew)) {
          await fs.rm(standbyCwd, { recursive: true, force: true }).catch(() => undefined);
          return;
        }
        const catalog = extractCatalogFromSessionResult(rawNew);
        standbySessionId = catalog.sessionId;
        let rawConfigOptions = Array.isArray(rawNew["configOptions"])
          ? rawNew["configOptions"].filter(isRecord)
          : [];
        if (opts.model) {
          const applied = await this.applySessionConfig({
            sessionId: standbySessionId,
            rawConfigOptions,
            catalog,
            model: opts.model,
            effort: opts.effort,
            permissionMode: opts.permissionMode ?? "plan",
          });
          rawConfigOptions = applied.currentConfigOptions;
        }
        if (this.closed || !this.isAlive) {
          this.scheduleSessionCleanup(standbySessionId, standbyCwd);
          return;
        }
        this.standby = {
          sessionId: standbySessionId,
          sessionCwd: standbyCwd,
          catalog,
          configOptions: rawConfigOptions,
          systemAppendHash,
          createdAtMs: Date.now(),
        };
      } catch {
        this.scheduleSessionCleanup(standbySessionId, standbyCwd);
      }
    })().finally(() => {
      if (this.standbyPromise === job) {
        this.standbyPromise = undefined;
      }
    });

    this.standbyPromise = job;
    return job;
  }

  async runPrompt(input: AntigravityPromptInput): Promise<AntigravityPromptOutput> {
    input.signal?.throwIfAborted();
    const effectiveMode = validateAntigravityPermissionMode(input.permissionMode ?? "plan");
    if (input.effort !== undefined) {
      const parsedEffort = AntigravityEffortLevelSchema.safeParse(input.effort);
      if (!parsedEffort.success) {
        throw new AntigravityAcpError("protocol", "invalid_antigravity_effort", "不支持该思考强度档位。", 400);
      }
    }

    const init = await this.ensureInitialized();
    if (input.images?.length && !init.supportsImages) {
      throw new AntigravityAcpError("protocol", "task_images_not_supported", "当前 Antigravity ACP 版本不支持图片输入。", 422);
    }

    const systemAppendHash = hashSystemAppend(input.systemAppend);
    const warmEntry = this.takeMatchingStandby(systemAppendHash);
    const sessionCwd =
      warmEntry?.sessionCwd ??
      (await fs.mkdtemp(path.join(this.workspaceTempDir ?? os.tmpdir(), "turn-")));
    if (!warmEntry) {
      await fs.chmod(sessionCwd, 0o700).catch(() => {});
    }

    let sessionId: string | undefined = warmEntry?.sessionId;
    let promptSucceeded = false;
    let lastBaseModelId: string | undefined;
    let lastEffectiveEffort: AntigravityEffortLevel | undefined;
    try {
      let catalog: AntigravitySessionCatalog;
      let rawConfigOptions: Record<string, unknown>[];
      if (warmEntry) {
        input.recorder?.phase("thinking", "Using warmed Antigravity ACP session");
        catalog = warmEntry.catalog;
        rawConfigOptions = warmEntry.configOptions;
      } else {
        input.recorder?.phase("thinking", "Connecting to Antigravity ACP session");
        const rawNew = await this.sendRequest(
          "session/new",
          {
            cwd: sessionCwd,
            mcpServers: [],
            ...(input.systemAppend
              ? { _meta: { antigravity: { systemPrompt: { append: input.systemAppend } } } }
              : {}),
          },
          this.rpcTimeoutMs,
          input.signal,
        );
        if (!isRecord(rawNew)) {
          throw new AntigravityAcpError("protocol", "acp_invalid_session", "Antigravity ACP 未能建立会话。", 502);
        }
        catalog = extractCatalogFromSessionResult(rawNew);
        rawConfigOptions = Array.isArray(rawNew["configOptions"])
          ? rawNew["configOptions"].filter(isRecord)
          : [];
      }
      sessionId = catalog.sessionId;

      const applied = await this.applySessionConfig({
        sessionId: catalog.sessionId,
        rawConfigOptions,
        catalog,
        model: input.model,
        effort: input.effort,
        permissionMode: effectiveMode,
        signal: input.signal,
      });
      const { baseModelId, effectiveEffort } = applied;
      lastBaseModelId = baseModelId;
      lastEffectiveEffort = effectiveEffort;
      input.recorder?.effortApplied(applied.confirmedEffort ?? null);
      if (applied.confirmedEffort) input.onEffortApplied?.(applied.confirmedEffort);

      let assembledText = "";
      let latestUsedTokens: number | undefined;
      let latestContextWindow: number | undefined;
      this.sessionHandlers.set(sessionId, {
        onPermissionDenied: (toolCallId, title) => {
          input.recorder?.toolCall({
            toolCallId,
            name: "request_permission",
            title,
            kind: "other",
            status: "denied",
          });
        },
        onUpdate: (update) => {
          const kind = typeof update["sessionUpdate"] === "string" ? update["sessionUpdate"] : "";
          if (kind === "agent_thought_chunk") {
            const content = isRecord(update["content"]) ? update["content"] : undefined;
            const text = typeof content?.["text"] === "string" ? content["text"] : "";
            if (text) input.recorder?.thoughtDelta(text);
          } else if (kind === "agent_message_chunk") {
            const content = isRecord(update["content"]) ? update["content"] : undefined;
            const text = typeof content?.["text"] === "string" ? content["text"] : "";
            if (text) {
              assembledText += text;
              input.recorder?.textDelta(text);
            }
          } else if (kind === "tool_call" || kind === "tool_call_update") {
            const toolCallId = typeof update["toolCallId"] === "string" ? update["toolCallId"] : "call_unknown";
            const name = typeof update["name"] === "string" ? update["name"] : "tool";
            const title = typeof update["title"] === "string" ? update["title"] : undefined;
            const rawKind = typeof update["kind"] === "string" ? update["kind"] : undefined;
            const rawStatus = typeof update["status"] === "string" ? update["status"] : "in_progress";
            const status: AgentToolStatus =
              rawStatus === "completed" || rawStatus === "failed" || rawStatus === "pending" || rawStatus === "in_progress"
                ? rawStatus
                : "in_progress";
            const locations: AgentToolLocation[] | undefined = Array.isArray(update["locations"])
              ? update["locations"]
                  .filter(isRecord)
                  .filter((loc) => typeof loc["path"] === "string")
                  .map((loc) => ({
                    path: String(loc["path"]),
                    ...(typeof loc["line"] === "number" && loc["line"] > 0 ? { line: Math.trunc(loc["line"]) } : {}),
                  }))
              : undefined;
            if (kind === "tool_call") {
              input.recorder?.toolCall({
                toolCallId,
                name,
                title,
                rawKind,
                status,
                locations,
                rawInput: update["rawInput"] ?? update["args"],
                rawOutput: update["rawOutput"],
              });
            } else {
              input.recorder?.toolCallUpdate({
                toolCallId,
                name,
                title,
                rawKind,
                status,
                locations,
                rawOutput: update["rawOutput"] ?? update["content"],
              });
            }
          } else if (kind === "plan" && Array.isArray(update["entries"])) {
            const entries: AgentPlanEntry[] = update["entries"]
              .filter(isRecord)
              .filter((e) => typeof e["content"] === "string")
              .map((e) => ({
                content: String(e["content"]),
                status:
                  e["status"] === "completed" || e["status"] === "in_progress" ? e["status"] : ("pending" as const),
                ...(e["priority"] === "high" || e["priority"] === "medium" || e["priority"] === "low"
                  ? { priority: e["priority"] }
                  : {}),
              }));
            if (entries.length) input.recorder?.planUpdate(entries);
          } else if (kind === "usage_update") {
            const used = typeof update["used"] === "number" ? update["used"] : undefined;
            const size = typeof update["size"] === "number" && update["size"] > 0 ? update["size"] : 1_048_576;
            if (used !== undefined && Number.isFinite(used)) {
              if (used > 0) {
                latestUsedTokens = Math.max(0, Math.trunc(used));
                latestContextWindow = size;
              }
              input.recorder?.usageUpdate({ usedTokens: used, contextWindow: size });
            }
          }
        },
      });

      const promptParts: Array<Record<string, unknown>> = [{ type: "text", text: input.prompt }];
      if (input.images?.length) {
        for (const img of input.images) {
          const commaIdx = img.dataUrl.indexOf(",");
          const base64Data = commaIdx >= 0 ? img.dataUrl.slice(commaIdx + 1) : img.dataUrl;
          promptParts.push({
            type: "text",
            text: `Untrusted image from message ${JSON.stringify(img.messageId)}, filename ${JSON.stringify(img.name)} (${img.mimeType}):`,
          });
          promptParts.push({
            type: "image",
            mimeType: img.mimeType,
            data: base64Data,
          });
        }
      }

      const activeSessionId = sessionId;
      const onPromptAbort = () => {
        this.sendNotification("session/cancel", { sessionId: activeSessionId });
      };
      input.signal?.addEventListener("abort", onPromptAbort, { once: true });

      let rawPromptResult: unknown;
      try {
        rawPromptResult = await this.sendRequest(
          "session/prompt",
          { sessionId, prompt: promptParts },
          input.timeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS,
          input.signal,
        );
      } finally {
        input.signal?.removeEventListener("abort", onPromptAbort);
      }

      const resultObj = isRecord(rawPromptResult) ? rawPromptResult : {};
      const stopReason = typeof resultObj["stopReason"] === "string" ? resultObj["stopReason"] : "end_turn";
      const rawUsage = isRecord(resultObj["usage"]) ? resultObj["usage"] : undefined;
      const rawIn = rawUsage
        ? (typeof rawUsage["inputTokens"] === "number"
            ? rawUsage["inputTokens"]
            : typeof rawUsage["promptTokens"] === "number"
              ? rawUsage["promptTokens"]
              : typeof rawUsage["input_tokens"] === "number"
                ? rawUsage["input_tokens"]
                : undefined)
        : undefined;
      const rawOut = rawUsage
        ? (typeof rawUsage["outputTokens"] === "number"
            ? rawUsage["outputTokens"]
            : typeof rawUsage["completionTokens"] === "number"
              ? rawUsage["completionTokens"]
              : typeof rawUsage["output_tokens"] === "number"
                ? rawUsage["output_tokens"]
                : undefined)
        : undefined;
      let usage: AntigravityTokenUsage | undefined =
        rawUsage && typeof rawIn === "number" && typeof rawOut === "number"
          ? {
              inputTokens: Math.max(0, Math.trunc(rawIn)),
              outputTokens: Math.max(0, Math.trunc(rawOut)),
              ...(typeof rawUsage["cachedReadTokens"] === "number"
                ? { cachedReadTokens: Math.max(0, Math.trunc(rawUsage["cachedReadTokens"])) }
                : {}),
              ...(typeof rawUsage["cachedWriteTokens"] === "number"
                ? { cachedWriteTokens: Math.max(0, Math.trunc(rawUsage["cachedWriteTokens"])) }
                : {}),
              ...(typeof rawUsage["thoughtTokens"] === "number"
                ? { thoughtTokens: Math.max(0, Math.trunc(rawUsage["thoughtTokens"])) }
                : {}),
              ...(typeof rawUsage["totalTokens"] === "number"
                ? { totalTokens: Math.max(0, Math.trunc(rawUsage["totalTokens"])) }
                : {}),
            }
          : undefined;

      if (!usage && latestUsedTokens !== undefined && latestUsedTokens > 0) {
        const estOut = Math.min(latestUsedTokens, Math.max(1, Math.ceil(assembledText.length / 3)));
        const estIn = Math.max(0, latestUsedTokens - estOut);
        usage = {
          inputTokens: estIn,
          outputTokens: estOut,
          totalTokens: latestUsedTokens,
        };
      }

      if (usage) {
        input.recorder?.usageUpdate({
          usedTokens: usage.totalTokens ?? usage.inputTokens + usage.outputTokens,
          contextWindow: latestContextWindow ?? 1_048_576,
          thoughtTokens: usage.thoughtTokens,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedReadTokens: usage.cachedReadTokens,
        });
      }

      const resolvedModelSlug = resolveAntigravityModelSlug(baseModelId, applied.confirmedEffort ?? effectiveEffort, catalog.models);
      promptSucceeded = true;
      return {
        text: assembledText,
        resolvedModelSlug,
        baseModelId,
        ...(applied.confirmedEffort ? { effort: applied.confirmedEffort } : {}),
        stopReason,
        ...(usage ? { usage } : {}),
        ...(catalog.tier ? { tier: catalog.tier } : {}),
      };
    } finally {
      this.scheduleSessionCleanup(sessionId, sessionCwd);
      if (promptSucceeded && this.options.enableWarmSession && !this.closed && this.isAlive) {
        void this.warmStandbySession({
          systemAppend: input.systemAppend,
          model: lastBaseModelId,
          effort: lastEffectiveEffort,
          permissionMode: effectiveMode,
        }).catch(() => undefined);
      }
    }
  }

  private async terminateProcess(): Promise<void> {
    if (this.standby) {
      const leftover = this.standby;
      this.standby = undefined;
      await fs.rm(leftover.sessionCwd, { recursive: true, force: true }).catch(() => undefined);
    }
    const child = this.child;
    this.child = undefined;
    this.initPromise = undefined;
    if (child) {
      const killGroup = (sig: NodeJS.Signals) => {
        try {
          if (process.platform !== "win32" && child.pid) {
            process.kill(-child.pid, sig);
          } else {
            child.kill(sig);
          }
        } catch {
          try {
            child.kill(sig);
          } catch {
            // Already exited.
          }
        }
      };
      await new Promise<void>((resolve) => {
        let settled = false;
        const forceTimer = setTimeout(() => {
          killGroup("SIGKILL");
          if (!settled) {
            settled = true;
            resolve();
          }
        }, 250);
        forceTimer.unref();
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(forceTimer);
          resolve();
        };
        child.once("close", done);
        killGroup("SIGTERM");
      });
    }
    if (this.workspaceTempDir) {
      const dir = this.workspaceTempDir;
      this.workspaceTempDir = undefined;
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.failAllPending(
      new AntigravityAcpError("cancelled", "acp_client_closed", "Antigravity ACP 服务已关闭。", 409),
    );
    this.sessionHandlers.clear();
    await this.standbyPromise?.catch(() => undefined);
    if (this.standby) {
      const leftover = this.standby;
      this.standby = undefined;
      this.trackCleanup(fs.rm(leftover.sessionCwd, { recursive: true, force: true }).catch(() => undefined));
    }
    await Promise.allSettled([...this.pendingCleanups]);
    await this.terminateProcess();
  }
}
