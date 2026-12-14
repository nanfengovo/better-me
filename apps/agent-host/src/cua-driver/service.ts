import { execFile as nodeExecFile, spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync as nodeExistsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { HostHardwareLeaseManager } from "../hardware/lease-manager.js";
import { providerTokenUsage, type ModelUsageMeter } from "../tasks/usage-meter.js";

const execFileAsync = promisify(nodeExecFile);

const SHELL_INTERPRETER_RE = /^(?:ba|z|fi|k|c)?sh(?:\.exe)?$|^(?:cmd|powershell|pwsh)(?:\.exe)?$/i;
const VALID_MODEL_RE = /^[a-zA-Z0-9._:-]{1,120}$/;
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const DEFAULT_STATUS_CACHE_MS = 30_000;
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 20_000;
const DEFAULT_RPC_TIMEOUT_MS = 10_000;
const DEFAULT_GEMINI_MODEL = "gemini-2.5-pro";
const DEFAULT_MAX_STEPS = 8;
export const MAX_CUA_STDIO_BUFFER_BYTES = 8 * 1024 * 1024;

const SAFE_CUA_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "SYSTEMROOT",
  "COMSPEC",
  "WINDIR",
  "PATHEXT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
] as const;

export function buildSafeCuaSubprocessEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {
    NO_COLOR: "1",
    DO_NOT_TRACK: "1",
  };
  for (const key of SAFE_CUA_ENV_KEYS) {
    const val = baseEnv[key];
    if (typeof val === "string" && val.length > 0) {
      clean[key] = val;
    }
  }
  return clean;
}

export class CuaDriverError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CuaDriverError";
  }
}

export interface CuaDriverTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface CuaDriverStatus {
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  mcpReady: boolean;
  tools: CuaDriverTool[];
  permissionsHint?: string;
  error?: string;
}

interface CuaControlContext {
  ownerId?: string;
  sessionDigest?: string;
  signal?: AbortSignal;
  hardwareLeases?: HostHardwareLeaseManager;
  verifyCurrentOwner?: () => Promise<boolean>;
}

export interface CuaDriverInvokeInput extends CuaControlContext {
  tool: string;
  args?: Record<string, unknown>;
  consent: boolean;
}

export interface CuaDriverInvokeResult {
  ok: boolean;
  tool: string;
  result: unknown;
  durationMs: number;
}

export interface CuaDriverRunInput extends CuaControlContext {
  goal: string;
  apiKey?: string;
  model?: string;
  endpoint?: string;
  targetApp?: string;
  maxSteps?: number;
  consent: boolean;
  allowAmbientEnvApiKey?: boolean;
}

export interface CuaDriverRunStep {
  step: number;
  tool: string;
  args: unknown;
  ok: boolean;
  summary: string;
  durationMs: number;
}

export interface CuaDriverRunResult {
  ok: boolean;
  model: string;
  steps: CuaDriverRunStep[];
  finalAnswer: string;
}

export interface CuaDriverServiceOptions {
  binaryPath?: string;
  binaryArgs?: string[];
  idleTimeoutMs?: number;
  statusCacheMs?: number;
  toolCallTimeoutMs?: number;
  maxStdoutBufferBytes?: number;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  existsSync?: (target: string) => boolean;
  execVersion?: (binaryPath: string) => Promise<string | null>;
  hardwareLeases?: HostHardwareLeaseManager;
  usageMeter?: ModelUsageMeter;
  /** Only allow ambient GEMINI_API_KEY fallback when explicitly enabled for single-user local dev. */
  allowAmbientEnvApiKey?: boolean;
}

interface JsonRpcPending {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface GeminiFunctionDeclaration {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
}

interface GeminiCandidatePart {
  text?: string;
  functionCall?: {
    name: string;
    args?: Record<string, unknown>;
  };
}

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return clean === "127.0.0.1" || clean === "localhost" || clean === "::1";
}

function validateGeminiEndpoint(endpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new CuaDriverError(400, "invalid_endpoint", "Gemini endpoint must be a valid URL.");
  }
  const allowedHttp = parsed.protocol === "http:" && isLoopbackHost(parsed.hostname);
  if ((parsed.protocol !== "https:" && !allowedHttp) || parsed.username || parsed.password) {
    throw new CuaDriverError(400, "invalid_endpoint", "Gemini endpoint must use HTTPS or loopback HTTP.");
  }
  return parsed.href;
}

function resolveGeminiSchemaType(rawType: unknown): { type?: string; nullable?: boolean } {
  if (typeof rawType === "string") {
    const upper = rawType.toUpperCase();
    if (["STRING", "NUMBER", "INTEGER", "BOOLEAN", "ARRAY", "OBJECT"].includes(upper)) {
      return { type: upper };
    }
    return {};
  }
  if (Array.isArray(rawType)) {
    const nonNull = rawType.filter((item): item is string => typeof item === "string" && item.toLowerCase() !== "null");
    const hasNull = rawType.some((item) => typeof item === "string" && item.toLowerCase() === "null");
    const first = nonNull[0];
    if (!first) return { type: "STRING", nullable: true };
    const resolved = resolveGeminiSchemaType(first);
    return hasNull ? { ...resolved, nullable: true } : resolved;
  }
  return {};
}

function sanitizeSchemaNode(node: unknown, depth = 0): Record<string, unknown> | undefined {
  if (!node || typeof node !== "object" || Array.isArray(node) || depth > 10) {
    return undefined;
  }
  const source = node as Record<string, unknown>;

  const union = Array.isArray(source.anyOf)
    ? source.anyOf
    : Array.isArray(source.oneOf)
      ? source.oneOf
      : undefined;
  if (union && union.length > 0) {
    const nonNullBranch = union.find(
      (entry) => entry && typeof entry === "object" && (entry as Record<string, unknown>).type !== "null",
    );
    const merged = sanitizeSchemaNode(nonNullBranch ?? union[0], depth + 1) ?? { type: "STRING" };
    if (typeof source.description === "string" && !merged.description) {
      merged.description = source.description;
    }
    if (union.some((entry) => entry && typeof entry === "object" && (entry as Record<string, unknown>).type === "null")) {
      merged.nullable = true;
    }
    return merged;
  }

  const out: Record<string, unknown> = {};
  if (source.const !== undefined) {
    const val = source.const;
    out.type = typeof val === "number" ? (Number.isInteger(val) ? "INTEGER" : "NUMBER") : typeof val === "boolean" ? "BOOLEAN" : "STRING";
    out.enum = [String(val)];
  } else {
    const resolvedType = resolveGeminiSchemaType(source.type);
    if (resolvedType.type) out.type = resolvedType.type;
    if (resolvedType.nullable) out.nullable = true;
  }

  if (typeof source.description === "string" && source.description.trim()) {
    out.description = source.description.slice(0, 1024);
  }
  if (typeof source.format === "string" && source.format.trim()) {
    out.format = source.format;
  }
  if (Array.isArray(source.enum) && source.enum.length > 0) {
    out.enum = source.enum.filter((item) => item !== null && item !== undefined).map((item) => String(item));
    if (!out.type) out.type = "STRING";
  }

  if (source.properties && typeof source.properties === "object" && !Array.isArray(source.properties)) {
    const sanitizedProps: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(source.properties as Record<string, unknown>)) {
      const child = sanitizeSchemaNode(value, depth + 1);
      if (child) sanitizedProps[key] = child;
    }
    if (Object.keys(sanitizedProps).length > 0) {
      out.type = "OBJECT";
      out.properties = sanitizedProps;
      if (Array.isArray(source.required)) {
        const validRequired = source.required.filter(
          (reqKey): reqKey is string => typeof reqKey === "string" && Object.prototype.hasOwnProperty.call(sanitizedProps, reqKey),
        );
        if (validRequired.length > 0) {
          out.required = validRequired;
        }
      }
    }
  }

  if (out.type === "ARRAY" || source.items !== undefined) {
    const sanitizedItems = sanitizeSchemaNode(source.items, depth + 1) ?? { type: "STRING" };
    out.type = "ARRAY";
    out.items = sanitizedItems;
  }

  if (!out.type) {
    out.type = "OBJECT";
  }
  if (out.type === "OBJECT" && !out.properties) {
    return depth === 0 ? undefined : { type: "STRING", ...(out.description ? { description: out.description } : {}) };
  }
  return out;
}

export function toGeminiFunctionDeclarations(tools: readonly CuaDriverTool[]): GeminiFunctionDeclaration[] {
  return tools.map((tool) => {
    const parameters = sanitizeSchemaNode(tool.inputSchema, 0);
    return {
      name: tool.name,
      ...(tool.description ? { description: tool.description.slice(0, 1024) } : {}),
      ...(parameters ? { parameters } : {}),
    };
  });
}

function summarizeToolResult(result: unknown): string {
  if (!result || typeof result !== "object") {
    return String(result ?? "").slice(0, 300);
  }
  const obj = result as Record<string, unknown>;
  if (Array.isArray(obj.content)) {
    const textParts = obj.content
      .map((part) => (part && typeof part === "object" ? (part as Record<string, unknown>).text : undefined))
      .filter((t): t is string => typeof t === "string" && t.length > 0);
    if (textParts.length > 0) {
      return textParts.join(" ").slice(0, 400);
    }
  }
  try {
    return JSON.stringify(result).slice(0, 400);
  } catch {
    return "[unserializable_result]";
  }
}

function isPermissionPendingResult(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const text = summarizeToolResult(result);
  if (/permissions_pending|Accessibility|Screen Recording/i.test(text) && (result as Record<string, unknown>).isError === true) {
    return text;
  }
  const structured = (result as Record<string, unknown>).structuredContent;
  if (structured && typeof structured === "object") {
    const refusal = (structured as Record<string, unknown>).refusal;
    if (refusal && typeof refusal === "object" && (refusal as Record<string, unknown>).code === "permissions_pending") {
      return typeof (refusal as Record<string, unknown>).message === "string"
        ? ((refusal as Record<string, unknown>).message as string)
        : "macOS Accessibility or Screen Recording permission is pending.";
    }
  }
  return undefined;
}

class StdioMcpConnection {
  private child: ChildProcessWithoutNullStreams | null = null;
  private initPromise: Promise<void> | null = null;
  private buffer = "";
  private nextId = 1;
  private inFlight = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Map<number, JsonRpcPending>();
  private closed = false;

  constructor(
    private readonly command: string,
    private readonly args: readonly string[],
    private readonly idleTimeoutMs: number,
    private readonly maxStdoutBufferBytes = MAX_CUA_STDIO_BUFFER_BYTES,
    private readonly baseEnv: NodeJS.ProcessEnv = process.env,
  ) {}

  private resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.closed || this.inFlight > 0 || !this.child) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.inFlight === 0) {
        this.teardownChild("idle_timeout");
      }
    }, this.idleTimeoutMs);
    this.idleTimer.unref();
  }

  private teardownChild(reason: string): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const child = this.child;
    this.child = null;
    this.initPromise = null;
    this.buffer = "";
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new CuaDriverError(503, "mcp_connection_closed", `cua-driver MCP closed (${reason}).`));
      this.pending.delete(id);
    }
    if (child && !child.killed) {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore already-exited child process errors.
      }
    }
  }

  private handleStdoutChunk(chunk: Buffer): void {
    if (Buffer.byteLength(this.buffer, "utf8") + chunk.byteLength > this.maxStdoutBufferBytes) {
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(
          new CuaDriverError(
            502,
            "mcp_stdout_limit_exceeded",
            `cua-driver MCP stdout exceeded ${this.maxStdoutBufferBytes} bytes.`,
          ),
        );
        this.pending.delete(id);
      }
      this.teardownChild("stdout_buffer_overflow");
      return;
    }
    this.buffer += chunk.toString("utf8");
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      const id = parsed.id;
      if (typeof id !== "number") continue;
      const entry = this.pending.get(id);
      if (!entry) continue;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      if (parsed.error && typeof parsed.error === "object") {
        const errObj = parsed.error as Record<string, unknown>;
        const msg = typeof errObj.message === "string" ? errObj.message : "MCP JSON-RPC error";
        entry.reject(new CuaDriverError(502, "mcp_rpc_error", msg));
      } else {
        entry.resolve(parsed.result);
      }
    }
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.child || !this.child.stdin.writable) {
      throw new CuaDriverError(503, "mcp_not_connected", "cua-driver MCP stdin is not writable.");
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private sendRequest(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CuaDriverError(504, "mcp_timeout", `cua-driver MCP request "${method}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.sendRaw({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new CuaDriverError(500, "mcp_write_failed", "Failed to write MCP request."));
      }
    });
  }

  private async ensureInitialized(): Promise<void> {
    if (this.closed) {
      throw new CuaDriverError(503, "mcp_service_closed", "cua-driver service is shut down.");
    }
    if (this.initPromise) {
      await this.initPromise;
      return;
    }
    this.initPromise = (async () => {
      const child = nodeSpawn(this.command, [...this.args], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: buildSafeCuaSubprocessEnv(this.baseEnv),
      });
      this.child = child;
      child.stdout.on("data", (chunk: Buffer) => this.handleStdoutChunk(chunk));
      child.stderr.on("data", () => {
        // Drain stderr so child never blocks on pipe buffer.
      });
      child.once("error", () => {
        this.teardownChild("spawn_error");
      });
      child.once("exit", () => {
        this.teardownChild("process_exit");
      });

      await this.sendRequest(
        "initialize",
        {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "betterme-agent-host", version: "0.1.0" },
        },
        DEFAULT_RPC_TIMEOUT_MS,
      );
      this.sendRaw({ jsonrpc: "2.0", method: "notifications/initialized" });
    })().catch((err) => {
      this.teardownChild("init_failed");
      throw err;
    });

    await this.initPromise;
  }

  async request(method: string, params: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    this.inFlight++;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    try {
      await this.ensureInitialized();
      if (signal?.aborted) throw new CuaDriverError(499, "cua_aborted", "CUA operation was aborted.");
      return await this.sendRequest(method, params, timeoutMs);
    } finally {
      this.inFlight--;
      this.resetIdleTimer();
    }
  }

  close(): void {
    this.closed = true;
    this.teardownChild("service_close");
  }
}

export class CuaDriverService {
  private readonly binaryArgs: string[];
  private readonly idleTimeoutMs: number;
  private readonly statusCacheMs: number;
  private readonly toolCallTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly existsSync: (target: string) => boolean;
  private readonly execVersion: (binaryPath: string) => Promise<string | null>;

  private connection: StdioMcpConnection | null = null;
  private connectionBinary: string | null = null;
  private cachedTools: { tools: CuaDriverTool[]; permissionsHint?: string; fetchedAt: number } | null = null;

  constructor(private readonly options: CuaDriverServiceOptions = {}) {
    this.binaryArgs = options.binaryArgs ?? ["mcp"];
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.statusCacheMs = options.statusCacheMs ?? DEFAULT_STATUS_CACHE_MS;
    this.toolCallTimeoutMs = options.toolCallTimeoutMs ?? DEFAULT_TOOL_CALL_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.existsSync = options.existsSync ?? nodeExistsSync;
    this.execVersion =
      options.execVersion ??
      (async (binPath: string) => {
        try {
          const { stdout } = await execFileAsync(binPath, ["--version"], {
            timeout: 5000,
            windowsHide: true,
            env: buildSafeCuaSubprocessEnv(options.env ?? process.env),
          });
          const text = stdout.trim();
          return text || null;
        } catch {
          return null;
        }
      });
  }

  private resolveBinaryPath(): string | null {
    const candidates = [
      this.options.binaryPath,
      process.env.CUA_DRIVER_BIN,
      "/opt/homebrew/bin/cua-driver",
      "/usr/local/bin/cua-driver",
      path.join(os.homedir(), ".cua/bin/cua-driver"),
      path.join(os.homedir(), ".local/bin/cua-driver"),
      "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
    ].filter((c): c is string => Boolean(c && c.trim()));

    for (const candidate of candidates) {
      if (!path.isAbsolute(candidate)) continue;
      if (SHELL_INTERPRETER_RE.test(path.basename(candidate))) continue;
      if (this.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private getConnection(binaryPath: string): StdioMcpConnection {
    if (this.connection && this.connectionBinary === binaryPath) {
      return this.connection;
    }
    this.connection?.close();
    this.connectionBinary = binaryPath;
    this.connection = new StdioMcpConnection(
      binaryPath,
      this.binaryArgs,
      this.idleTimeoutMs,
      this.options.maxStdoutBufferBytes ?? MAX_CUA_STDIO_BUFFER_BYTES,
      this.options.env ?? process.env,
    );
    return this.connection;
  }

  private async ensureTools(binaryPath: string, forceRefresh = false): Promise<{ tools: CuaDriverTool[]; permissionsHint?: string }> {
    const now = Date.now();
    if (!forceRefresh && this.cachedTools && now - this.cachedTools.fetchedAt < this.statusCacheMs) {
      return {
        tools: this.cachedTools.tools,
        ...(this.cachedTools.permissionsHint ? { permissionsHint: this.cachedTools.permissionsHint } : {}),
      };
    }

    const conn = this.getConnection(binaryPath);
    const listResult = (await conn.request("tools/list", {}, DEFAULT_RPC_TIMEOUT_MS)) as {
      tools?: Array<{ name?: unknown; description?: unknown; inputSchema?: unknown }>;
    } | null;

    const tools: CuaDriverTool[] = Array.isArray(listResult?.tools)
      ? listResult.tools
          .filter((item): item is { name: string; description?: unknown; inputSchema?: unknown } => typeof item?.name === "string" && item.name.length > 0)
          .map((item) => ({
            name: item.name,
            ...(typeof item.description === "string" ? { description: item.description } : {}),
            ...(item.inputSchema !== undefined ? { inputSchema: item.inputSchema } : {}),
          }))
      : [];

    let permissionsHint: string | undefined;
    if (tools.some((t) => t.name === "check_permissions")) {
      try {
        const permResult = await conn.request("tools/call", { name: "check_permissions", arguments: {} }, 5000);
        const pendingMessage = isPermissionPendingResult(permResult);
        if (pendingMessage) {
          permissionsHint = `${pendingMessage} Run "${binaryPath} permissions grant" or enable Cua Driver in System Settings → Privacy & Security → Accessibility & Screen Recording.`;
        }
      } catch {
        // Non-fatal: leave permissionsHint undefined if check_permissions fails transiently.
      }
    }

    this.cachedTools = { tools, ...(permissionsHint ? { permissionsHint } : {}), fetchedAt: now };
    return {
      tools,
      ...(permissionsHint ? { permissionsHint } : {}),
    };
  }

  async getStatus(): Promise<CuaDriverStatus> {
    const binaryPath = this.resolveBinaryPath();
    if (!binaryPath) {
      return {
        installed: false,
        binaryPath: null,
        version: null,
        mcpReady: false,
        tools: [],
        error: "cua_driver_not_installed",
      };
    }

    const version = await this.execVersion(binaryPath);
    try {
      const { tools, permissionsHint } = await this.ensureTools(binaryPath);
      return {
        installed: true,
        binaryPath,
        version,
        mcpReady: true,
        tools,
        ...(permissionsHint ? { permissionsHint } : {}),
      };
    } catch (err) {
      return {
        installed: true,
        binaryPath,
        version,
        mcpReady: false,
        tools: [],
        error: err instanceof Error ? err.message : "cua_driver_mcp_unavailable",
      };
    }
  }

  private async withGovernedLease<T>(
    input: CuaControlContext,
    fn: (assertActive: () => Promise<void>, signal?: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const checkAbort = () => {
      if (input.signal?.aborted) throw new CuaDriverError(499, "cua_aborted", "CUA operation was aborted.");
    };
    checkAbort();
    const manager = input.hardwareLeases ?? this.options.hardwareLeases;
    if (!manager) return fn(async () => checkAbort(), input.signal);
    const ownerId = input.ownerId?.trim();
    if (!ownerId) throw new CuaDriverError(401, "authentication_required", "CUA requires a current owner.");
    return manager.withExclusiveControl(
      {
        ownerId,
        ...(input.sessionDigest ? { sessionDigest: input.sessionDigest } : {}),
        verifyCurrentOwner: input.verifyCurrentOwner,
        channel: "cua",
      },
      async (lease, revoked) => {
        const signal = input.signal ? AbortSignal.any([input.signal, revoked]) : revoked;
        const assertActive = async () => {
          const valid = await manager.verify(lease);
          checkAbort();
          if (!valid || revoked.aborted) {
            throw new CuaDriverError(409, "hardware_lease_revoked", "Hardware lease was revoked during CUA execution.");
          }
        };
        await assertActive();
        // A single tools/call can itself be a sequence. Stop the MCP child
        // on cancellation so a manual takeover also drains nested actions.
        const cancel = () => { void this.close(); };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          return await fn(assertActive, signal);
        } catch (error) {
          if (signal.aborted) await assertActive();
          throw error;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      },
    );
  }

  async invokeTool(input: CuaDriverInvokeInput): Promise<CuaDriverInvokeResult> {
    if (input.consent !== true) {
      throw new CuaDriverError(403, "consent_required", "Explicit consent=true is required to invoke cua-driver tools.");
    }
    return this.withGovernedLease(input, async (assertActive, signal) => {
      const binaryPath = this.resolveBinaryPath();
      if (!binaryPath) {
        throw new CuaDriverError(503, "cua_driver_not_installed", "cua-driver binary was not found on this machine.");
      }

      const { tools } = await this.ensureTools(binaryPath);
      await assertActive();
      if (!tools.some((t) => t.name === input.tool)) {
        throw new CuaDriverError(400, "unknown_tool", `Tool "${input.tool}" is not exposed by cua-driver MCP.`);
      }

      const conn = this.getConnection(binaryPath);
      const startMs = Date.now();
      const result = await conn.request(
        "tools/call",
        { name: input.tool, arguments: input.args ?? {} },
        this.toolCallTimeoutMs,
        signal,
      );
      await assertActive();
      const durationMs = Math.max(0, Date.now() - startMs);
      const isError = Boolean(result && typeof result === "object" && (result as Record<string, unknown>).isError === true);
      return {
        ok: !isError,
        tool: input.tool,
        result,
        durationMs,
      };
    });
  }

  async runGeminiLoop(input: CuaDriverRunInput): Promise<CuaDriverRunResult> {
    if (input.consent !== true) {
      throw new CuaDriverError(403, "consent_required", "Explicit consent=true is required to run computer-use automation.");
    }
    const goal = typeof input.goal === "string" ? input.goal.trim() : "";
    if (!goal || goal.length > 2000) {
      throw new CuaDriverError(400, "invalid_goal", "goal must be a non-empty string of at most 2000 characters.");
    }

    const env = this.options.env ?? process.env;
    const allowAmbient =
      this.options.allowAmbientEnvApiKey === true ||
      input.allowAmbientEnvApiKey === true ||
      env.BETTERME_SINGLE_USER_LOCAL_DEV === "1";
    const apiKey =
      input.apiKey?.trim() ||
      (allowAmbient ? (env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || "") : "");
    if (!apiKey) {
      throw new CuaDriverError(
        400,
        "missing_api_key",
        "Explicit Gemini apiKey is required (ambient environment fallback is disabled unless single-user local dev is explicitly authorized).",
      );
    }

    const model = input.model?.trim() || DEFAULT_GEMINI_MODEL;
    if (!VALID_MODEL_RE.test(model)) {
      throw new CuaDriverError(400, "invalid_model", "Invalid Gemini model name.");
    }

    const maxSteps = input.maxSteps ?? DEFAULT_MAX_STEPS;
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 20) {
      throw new CuaDriverError(400, "invalid_max_steps", "maxSteps must be an integer between 1 and 20.");
    }

    const endpoint = input.endpoint
      ? validateGeminiEndpoint(input.endpoint)
      : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    return this.withGovernedLease(input, async (assertActive, signal) => {
      const binaryPath = this.resolveBinaryPath();
      if (!binaryPath) {
        throw new CuaDriverError(503, "cua_driver_not_installed", "cua-driver binary was not found on this machine.");
      }

      const { tools } = await this.ensureTools(binaryPath);
      await assertActive();
      const toolNames = new Set(tools.map((t) => t.name));
      const functionDeclarations = toGeminiFunctionDeclarations(tools);
      const conn = this.getConnection(binaryPath);

      const systemInstructionText = [
        "You are a macOS background desktop automation agent powered by cua-driver MCP.",
        "Operate ONLY in the background on target windows using Accessibility tree reads (list_windows, get_window_state, get_accessibility_tree) and background actions (click, type_text, set_value, run_steps, get_browser_state, browser_click, browser_type).",
        "Never hijack the user's active mouse or keyboard focus. If background delivery is unavailable, stop and report the blocked action.",
        "Verify state at key checkpoints with verify_state. When the goal is complete or blocked by permissions/user action, stop calling tools and explain clearly.",
      ].join(" ");

      const userPrompt = input.targetApp?.trim()
        ? `Target App: ${input.targetApp.trim()}\nGoal: ${goal}`
        : goal;

      const contents: Array<{ role: "user" | "model"; parts: unknown[] }> = [
        { role: "user", parts: [{ text: userPrompt }] },
      ];
      const steps: CuaDriverRunStep[] = [];
      let finalAnswer = "";

      while (steps.length < maxSteps) {
        await assertActive();
        const finishUsage = this.options.usageMeter?.begin(`gemini:${model}`, "model");
        const timeoutSignal = AbortSignal.timeout(30_000);
        const callSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
        let payload: {
          candidates?: Array<{ content?: { parts?: GeminiCandidatePart[] } }>;
          usageMetadata?: unknown;
        };
        try {
          const response = await this.fetchFn(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey,
            },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemInstructionText }] },
              contents,
              ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
            }),
            signal: callSignal,
          });

          if (!response.ok) {
            finishUsage?.({ ok: false });
            const errText = await response.text().catch(() => "");
            throw new CuaDriverError(
              502,
              "gemini_api_error",
              `Gemini API returned HTTP ${response.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`,
            );
          }

          payload = (await response.json()) as {
            candidates?: Array<{ content?: { parts?: GeminiCandidatePart[] } }>;
            usageMetadata?: unknown;
          };
          finishUsage?.({ ok: true, usage: providerTokenUsage(payload.usageMetadata) });
        } catch (err) {
          finishUsage?.({ ok: false });
          throw err;
        }
        await assertActive();
        const parts = payload.candidates?.[0]?.content?.parts ?? [];
        const functionCalls = parts.filter(
          (part): part is { functionCall: { name: string; args?: Record<string, unknown> } } =>
            Boolean(part?.functionCall && typeof part.functionCall.name === "string"),
        );

        if (functionCalls.length === 0) {
          finalAnswer = parts
            .map((part) => (typeof part?.text === "string" ? part.text : ""))
            .filter(Boolean)
            .join("\n")
            .trim();
          return {
            ok: true,
            model,
            steps,
            finalAnswer: finalAnswer || "Completed.",
          };
        }

        contents.push({ role: "model", parts });
        const responseParts: Array<{ functionResponse: { name: string; response: { ok: boolean; result: unknown } } }> = [];

        for (const call of functionCalls) {
          if (steps.length >= maxSteps) break;
          await assertActive();
          const toolName = call.functionCall.name;
          const toolArgs = call.functionCall.args ?? {};
          const stepNumber = steps.length + 1;
          const startMs = Date.now();

          if (!toolNames.has(toolName)) {
            const durationMs = Math.max(0, Date.now() - startMs);
            const errPayload = { error: `Unknown tool "${toolName}".` };
            steps.push({
              step: stepNumber,
              tool: toolName,
              args: toolArgs,
              ok: false,
              summary: errPayload.error,
              durationMs,
            });
            responseParts.push({
              functionResponse: {
                name: toolName,
                response: { ok: false, result: errPayload },
              },
            });
            continue;
          }

          try {
            const result = await conn.request(
              "tools/call",
              { name: toolName, arguments: toolArgs },
              this.toolCallTimeoutMs,
              signal,
            );
            await assertActive();
            const durationMs = Math.max(0, Date.now() - startMs);
            const isError = Boolean(result && typeof result === "object" && (result as Record<string, unknown>).isError === true);
            steps.push({
              step: stepNumber,
              tool: toolName,
              args: toolArgs,
              ok: !isError,
              summary: summarizeToolResult(result),
              durationMs,
            });
            responseParts.push({
              functionResponse: {
                name: toolName,
                response: { ok: !isError, result },
              },
            });
          } catch (err) {
            await assertActive();
            const durationMs = Math.max(0, Date.now() - startMs);
            const msg = err instanceof Error ? err.message : "Tool execution failed.";
            steps.push({
              step: stepNumber,
              tool: toolName,
              args: toolArgs,
              ok: false,
              summary: msg.slice(0, 400),
              durationMs,
            });
            responseParts.push({
              functionResponse: {
                name: toolName,
                response: { ok: false, result: { error: msg } },
              },
            });
          }
        }

        contents.push({ role: "user", parts: responseParts });
      }

      const lastStep = steps.at(-1);
      return {
        ok: true,
        model,
        steps,
        finalAnswer: finalAnswer || (lastStep ? `Reached maxSteps (${maxSteps}). Last step (${lastStep.tool}): ${lastStep.summary}` : `Reached maxSteps (${maxSteps}).`),
      };
    });
  }

  async close(): Promise<void> {
    this.connection?.close();
    this.connection = null;
    this.connectionBinary = null;
    this.cachedTools = null;
  }
}

export function createCuaDriverService(options?: CuaDriverServiceOptions): CuaDriverService {
  return new CuaDriverService(options);
}
