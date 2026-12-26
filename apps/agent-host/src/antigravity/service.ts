import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  AntigravityAcpStateSchema,
  AntigravityLoginResultSchema,
  AntigravityProfileIdSchema,
  AntigravityProfileSchema,
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  type AgentExecutionSummary,
  type AntigravityAcpState,
  type AntigravityAuthMethod,
  type AntigravityAuthMethodId,
  type AntigravityEffortLevel,
  type AntigravityLoginResult,
  type AntigravityModelDescriptor,
  type AntigravityPermissionMode,
  type AntigravityProfile,
  type AntigravityProfileId,
  type AntigravityTierInfo,
} from "@better-me/agent-contracts";
import { readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import type { TaskImage } from "../kernel/model-protocol.js";
import { resolveExecutable, type RuntimeProbeOptions } from "../runtime/registry.js";
import type { TaskExecutionStreamHub } from "../tasks/execution-stream.js";
import {
  AntigravityAcpClientProcess,
  AntigravityAcpError,
  validateAntigravityPermissionMode,
  validateRelativeAppDataDir,
  validateRelativeGeminiDir,
  type AntigravitySpawnFn,
  type AntigravityTokenUsage,
} from "./client.js";

const execFileAsync = promisify(execFile);
const CATALOG_CACHE_TTL_MS = 60_000;
const QUICK_STATE_CACHE_TTL_MS = 30_000;
const BINARY_CACHE_TTL_MS = 60_000;
const MAX_PROFILES = 16;
const BINARY_CANDIDATES = ["agy", "antigravity", "antigravity-cli"] as const;

const PersistedProfilesManifestSchema = z
  .object({
    activeProfileId: AntigravityProfileIdSchema,
    profiles: z.array(AntigravityProfileSchema).max(MAX_PROFILES),
  })
  .strict();

type PersistedProfilesManifest = z.infer<typeof PersistedProfilesManifestSchema>;

export interface AntigravityAcpServiceOptions {
  ownerId: string;
  directory: string;
  /** Optional owner private directory for persisting `antigravity-profiles.json`; falls back to in-memory when omitted. */
  storageDirectory?: string;
  /** Optional relative `--app-data-dir` override; validated strictly as relative. */
  appDataDir?: string;
  /** Trusted test seam: explicit binary path + extra args (e.g. `[process.execPath, mockScript]`). */
  binaryPath?: string;
  extraArgs?: readonly string[];
  homeDirectory?: string;
  env?: NodeJS.ProcessEnv;
  spawnProcess?: AntigravitySpawnFn;
  loginRunner?: (
    command: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
  ) => Promise<{ exitCode: number }>;
  rpcTimeoutMs?: number;
  /** Host-only tuning, bounded independently by client safety caps. */
  taskPromptLimits?: {hardMs?:number;idleMs?:number;firstProgressMs?:number};
  loginTimeoutMs?: number;
  now?: () => Date;
}

export interface AntigravityLoginOptions {
  profileId?: string;
  newProfile?: boolean;
  label?: string;
  session?: string;
}

export interface AntigravityTaskDispatchInput {
  taskId?: string;
  profileId?: string;
  prompt: string;
  instructions?: string;
  model: string;
  effort?: AntigravityEffortLevel;
  permissionMode?: AntigravityPermissionMode;
  images?: TaskImage[];
  signal?: AbortSignal;
  executionStreams?: TaskExecutionStreamHub;
  /** Set only by the authorized free-chat runtime, never from ACP content. */
  allowProvisionalReply?: boolean;
  adaptiveUserId?: string;
  markdownReplyWire?: boolean;
  onClosedProgram?: import("@better-me/agent-contracts").ClosedProgramCandidateObserver;
  previewLease?: import("../native-tools/service.js").NativeLease;
  onReplyDelta?: (delta: string) => void;
  onEffortApplied?: (effort: AntigravityEffortLevel) => void;
}

export interface AntigravityTaskDispatchResult {
  text: string;
  resolvedModelSlug: string;
  effort?: AntigravityEffortLevel;
  finishReason: string;
  durationMs: number;
  usage?: AntigravityTokenUsage;
  executionSummary: AgentExecutionSummary;
}

export function antigravityOwnerShortHash(ownerId: string): string {
  return createHash("sha256").update(ownerId).digest("hex").slice(0, 12);
}

export function antigravityOwnerProfileRelDir(
  ownerId: string,
  profileId: AntigravityProfileId,
): string {
  return validateRelativeGeminiDir(
    `.betterme-agy-profiles/owners/${antigravityOwnerShortHash(ownerId)}/${profileId}`,
  );
}

const DEFAULT_LOGIN_TIMEOUT_MS = 300_000;
const INITIAL_LOGIN_WAIT_MS = 600;
const SAFE_LOGIN_ENV_KEYS = [
  "PATH",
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
  "SSL_CERT_FILE",
] as const;

function buildSafeAntigravityLoginEnv(
  baseEnv: NodeJS.ProcessEnv,
  homeDir: string,
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {
    HOME: homeDir,
    USERPROFILE: homeDir,
    NO_COLOR: "1",
  };
  for (const key of SAFE_LOGIN_ENV_KEYS) {
    const val = baseEnv[key];
    if (typeof val === "string" && val.length > 0) {
      clean[key] = val;
    }
  }
  return clean;
}

function isHeadlessLoginEnvironment(env: NodeJS.ProcessEnv): boolean {
  if (env["BETTERME_HEADLESS"] === "1" || env["BETTERME_HEADLESS"] === "true") return true;
  if (env["CI"] === "1" || env["CI"] === "true") return true;
  if (env["SSH_CONNECTION"] || env["SSH_TTY"]) return true;
  if (process.platform === "linux" && !env["DISPLAY"] && !env["WAYLAND_DISPLAY"]) return true;
  return false;
}

async function fileExists(targetPath: string): Promise<boolean> {
  return fs.access(targetPath).then(() => true).catch(() => false);
}

function isRateLimitFailure(error: unknown): boolean {
  if (error instanceof AntigravityAcpError && (error.kind === "limit" || error.status === 429)) {
    return true;
  }
  const msg = error instanceof Error ? error.message.toLowerCase() : "";
  return (
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit") ||
    msg.includes("rate_limit") ||
    msg.includes("quota")
  );
}

/**
 * Checks whether local Antigravity authentication markers exist for a given profile
 * WITHOUT reading, parsing, decrypting, or copying any OAuth token bytes (`fs.access` only).
 */
async function hasProfileAntigravityAuth(
  profileId: AntigravityProfileId,
  options: {
    ownerId: string;
    appDataDir: string;
    homeDirectory?: string;
    customProfileRoot?: string;
    env?: NodeJS.ProcessEnv;
  },
): Promise<boolean> {
  const env = options.env ?? process.env;
  const home = options.homeDirectory ?? env["HOME"] ?? os.homedir();
  if (profileId === "default") {
    if (env["GEMINI_API_KEY"]?.trim()) return true;
    const candidates = [
      path.join(home, ".gemini", options.appDataDir, "settings.json"),
      path.join(home, ".gemini", options.appDataDir, "jetski-standalone-oauth-token"),
      path.join(home, ".gemini", options.appDataDir, "oauth_creds.json"),
    ];
    for (const file of candidates) {
      if (await fileExists(file)) return true;
    }
    return false;
  }
  const relDir = antigravityOwnerProfileRelDir(options.ownerId, profileId);
  const rootDir = options.customProfileRoot ?? home;
  const profileBase = path.join(rootDir, ...relDir.split("/"));
  const candidates = [
    path.join(profileBase, options.appDataDir, "settings.json"),
    path.join(profileBase, "jetski-standalone-oauth-token"),
    path.join(profileBase, "antigravity-cli", "jetski-standalone-oauth-token"),
    path.join(profileBase, "oauth_creds.json"),
    path.join(profileBase, "antigravity-cli", "oauth_creds.json"),
    path.join(profileBase, "google_accounts.json"),
  ];
  for (const file of candidates) {
    if (await fileExists(file)) return true;
  }
  return false;
}

/**
 * Per-owner Google Antigravity ACP service (`agy acp --stdio --process-per-session`)
 * with isolated multi-account profile slots (`.betterme-agy-profiles/agy_*`).
 */
export class AntigravityAcpService {
  private readonly appDataDir: string;
  private readonly clients = new Map<string, AntigravityAcpClientProcess>();
  private readonly cachedStates = new Map<string, { atMs: number; state: AntigravityAcpState }>();
  private readonly cachedQuickStates = new Map<string, { atMs: number; state: AntigravityAcpState }>();
  private readonly inflightQuickStates = new Map<string, Promise<AntigravityAcpState>>();
  private readonly inflightProbes = new Map<string, Promise<AntigravityAcpState>>();
  private readonly authGenerations = new Map<string, number>();
  private cachedBinary?: { atMs: number; binaryPath: string | undefined };
  private cachedCliVersion?: { binaryPath: string; version: string | undefined };
  private inflightVersionWarmup?: Promise<void>;
  private readonly sessionControllers = new Map<string, Set<AbortController>>();
  private pendingLogin?: {
    id: string;
    session?: string;
    profileId: AntigravityProfileId;
    commandHint: string;
    expiresAt: number;
    verificationUrl?: string;
    urlFile?: string;
    controller: AbortController;
    result?: AntigravityLoginResult;
    done: Promise<AntigravityLoginResult>;
  };
  private memoryManifest?: PersistedProfilesManifest;
  private manifestLoaded = false;
  private manifestMutation: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: AntigravityAcpServiceOptions) {
    this.appDataDir = validateRelativeAppDataDir(
      options.appDataDir ?? `betterme-acp-${antigravityOwnerShortHash(options.ownerId)}`,
    );
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private homeDir(): string {
    const env = this.options.env ?? process.env;
    return this.options.homeDirectory ?? env["HOME"] ?? os.homedir();
  }

  /**
   * Custom multi-account profiles are scoped strictly per owner under the owner's
   * configured data directory (or explicit `homeDirectory` override in tests),
   * never under a shared global `~/.betterme-agy-profiles/`.
   */
  private customProfileRootDir(): string {
    return (
      this.options.homeDirectory ??
      this.options.storageDirectory ??
      this.options.directory ??
      this.homeDir()
    );
  }

  private homeDirForProfile(profileId: AntigravityProfileId): string {
    return profileId === "default" ? this.homeDir() : this.customProfileRootDir();
  }

  private manifestFilePath(): string | undefined {
    return this.options.storageDirectory
      ? path.join(this.options.storageDirectory, "antigravity-profiles.json")
      : undefined;
  }

  private parseProfileId(raw: string | undefined): AntigravityProfileId | undefined {
    if (raw === undefined || raw === "") return undefined;
    const parsed = AntigravityProfileIdSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AntigravityAcpError(
        "protocol",
        "invalid_antigravity_profile_id",
        "Antigravity 账号槽位标识格式无效。",
        400,
      );
    }
    return parsed.data;
  }

  private defaultProfileEntry(authenticated = false): AntigravityProfile {
    return {
      id: "default",
      label: "默认主账号",
      isDefault: true,
      authenticated,
      status: authenticated ? "ready" : "needs_login",
      createdAt: this.now().toISOString(),
    };
  }

  private async loadManifest(): Promise<PersistedProfilesManifest> {
    if (this.manifestLoaded && this.memoryManifest) {
      return this.memoryManifest;
    }
    const file = this.manifestFilePath();
    if (file) {
      try {
        const raw = await readPrivateJson(file);
        if (raw !== undefined) {
          const parsed = PersistedProfilesManifestSchema.safeParse(raw);
          if (parsed.success) {
            const profiles = [...parsed.data.profiles];
            if (!profiles.some((p) => p.id === "default")) {
              profiles.unshift(this.defaultProfileEntry());
            }
            const active = profiles.some((p) => p.id === parsed.data.activeProfileId)
              ? parsed.data.activeProfileId
              : "default";
            this.memoryManifest = { activeProfileId: active, profiles };
            this.manifestLoaded = true;
            return this.memoryManifest;
          }
        }
      } catch {
        // Corrupt or missing manifest falls back cleanly to default profile.
      }
    }
    this.memoryManifest = {
      activeProfileId: "default",
      profiles: [this.defaultProfileEntry()],
    };
    this.manifestLoaded = true;
    return this.memoryManifest;
  }

  private async saveManifest(manifest: PersistedProfilesManifest): Promise<void> {
    const validated = PersistedProfilesManifestSchema.parse(manifest);
    this.memoryManifest = validated;
    this.manifestLoaded = true;
    const file = this.manifestFilePath();
    if (file) {
      await writePrivateJson(file, validated);
    }
  }

  private mutateManifest<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.manifestMutation.then(fn, fn);
    this.manifestMutation = next.catch(() => undefined);
    return next;
  }

  private generationFor(profileId: AntigravityProfileId): number {
    return this.authGenerations.get(profileId) ?? 1;
  }

  private bumpGeneration(profileId: AntigravityProfileId): void {
    this.authGenerations.set(profileId, this.generationFor(profileId) + 1);
  }

  private appDataDirFor(profileId: AntigravityProfileId): string {
    if (profileId === "default") return this.appDataDir;
    return validateRelativeAppDataDir(`${this.appDataDir}-${profileId}`.slice(0, 80));
  }

  private geminiDirFor(profileId: AntigravityProfileId): string | undefined {
    if (profileId === "default") return undefined;
    return antigravityOwnerProfileRelDir(this.options.ownerId, profileId);
  }

  private async ensureProfileDirectory(profileId: AntigravityProfileId): Promise<void> {
    const rel = this.geminiDirFor(profileId);
    if (!rel) return;
    const full = path.join(this.customProfileRootDir(), ...rel.split("/"));
    await fs.mkdir(full, { recursive: true, mode: 0o700 }).catch(() => undefined);
  }

  private probeOpts(): RuntimeProbeOptions {
    return {
      ...(this.options.env ? { env: this.options.env } : {}),
      ...(this.options.homeDirectory ? { homeDirectory: this.options.homeDirectory } : {}),
    };
  }

  async resolveBinary(): Promise<string | undefined> {
    if (this.options.binaryPath) {
      if (this.options.spawnProcess) return this.options.binaryPath;
      return (await fileExists(this.options.binaryPath)) ? this.options.binaryPath : undefined;
    }
    const nowMs = this.now().getTime();
    if (this.cachedBinary && nowMs - this.cachedBinary.atMs < BINARY_CACHE_TTL_MS) {
      return this.cachedBinary.binaryPath;
    }
    const opts = this.probeOpts();
    let found: string | undefined;
    for (const candidate of BINARY_CANDIDATES) {
      const resolved = await resolveExecutable(candidate, opts);
      if (resolved) {
        found = resolved;
        break;
      }
    }
    if (!found) {
      const home = this.homeDir();
      const localAgy = path.join(home, ".local", "bin", process.platform === "win32" ? "agy.exe" : "agy");
      if (await fileExists(localAgy)) found = localAgy;
    }
    this.cachedBinary = { atMs: this.now().getTime(), binaryPath: found };
    return found;
  }

  private warmCliVersionInBackground(binaryPath: string): void {
    if (this.cachedCliVersion?.binaryPath === binaryPath || this.inflightVersionWarmup || this.closed) {
      return;
    }
    const job = (async () => {
      let version: string | undefined;
      try {
        const res = await execFileAsync(binaryPath, ["--version"], {
          timeout: 3_000,
          windowsHide: true,
          env: { ...(this.options.env ?? process.env), NO_COLOR: "1", CI: "1" },
        });
        const line = `${res.stdout ?? ""}\n${res.stderr ?? ""}`
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find(Boolean);
        if (line) version = line.slice(0, 80);
      } catch {
        // Version check is advisory; full ACP probe verifies protocol support.
      }
      this.cachedCliVersion = { binaryPath, version };
      if (version) {
        for (const [key, entry] of this.cachedQuickStates.entries()) {
          if (!entry.state.version) {
            this.cachedQuickStates.set(key, {
              atMs: entry.atMs,
              state: { ...entry.state, version },
            });
          }
        }
      }
    })().finally(() => {
      if (this.inflightVersionWarmup === job) this.inflightVersionWarmup = undefined;
    });
    this.inflightVersionWarmup = job;
  }

  private ensureClient(binaryPath: string, profileId: AntigravityProfileId): AntigravityAcpClientProcess {
    let client = this.clients.get(profileId);
    if (!client || !client.isAlive) {
      client = new AntigravityAcpClientProcess({
        command: binaryPath,
        appDataDir: this.appDataDirFor(profileId),
        geminiDir: this.geminiDirFor(profileId),
        extraArgs: this.options.extraArgs,
        homeDirectory: this.homeDirForProfile(profileId),
        env: this.options.env,
        spawnProcess: this.options.spawnProcess,
        enableWarmSession: !this.options.spawnProcess,
        rpcTimeoutMs: this.options.rpcTimeoutMs,
      });
      this.clients.set(profileId, client);
    }
    return client;
  }

  private defaultModels(): AntigravityModelDescriptor[] {
    return DEFAULT_ANTIGRAVITY_MODEL_CATALOG.map((item) => ({
      ...item,
      supportedEfforts: [...item.supportedEfforts],
    }));
  }

  private async resolveTargetProfile(
    explicitProfileId?: string,
  ): Promise<{ manifest: PersistedProfilesManifest; targetId: AntigravityProfileId; entry: AntigravityProfile }> {
    const manifest = await this.loadManifest();
    const parsed = this.parseProfileId(explicitProfileId);
    const targetId = parsed ?? manifest.activeProfileId;
    const entry = manifest.profiles.find((p) => p.id === targetId);
    if (!entry) {
      throw new AntigravityAcpError(
        "protocol",
        "antigravity_profile_not_found",
        `未找到 Antigravity 账号槽位 (${targetId})。`,
        404,
      );
    }
    return { manifest, targetId, entry };
  }

  private attachProfileSnapshot(
    baseState: AntigravityAcpState,
    manifest: PersistedProfilesManifest,
  ): AntigravityAcpState {
    return AntigravityAcpStateSchema.parse({
      ...baseState,
      activeProfileId: manifest.activeProfileId,
      profiles: manifest.profiles.map((p) => ({ ...p })),
    });
  }

  /**
   * Fast non-blocking state lookup: returns cached ACP probe state immediately (with
   * Stale-While-Revalidate background refresh once TTL expires), or performs an instant
   * filesystem binary + auth-marker check without spawning blocking CLI subprocesses.
   */
  async state(signal?: AbortSignal, profileId?: string): Promise<AntigravityAcpState> {
    signal?.throwIfAborted();
    const { targetId, entry } = await this.resolveTargetProfile(profileId);
    const nowMs = this.now().getTime();
    const cached = this.cachedStates.get(targetId);
    if (cached) {
      if (nowMs - cached.atMs >= CATALOG_CACHE_TTL_MS && !this.inflightProbes.has(targetId) && !this.closed) {
        void this.probe(undefined, targetId).catch(() => undefined);
      }
      return this.attachProfileSnapshot(cached.state, await this.loadManifest());
    }

    // For default profile (or an already-authenticated secondary slot, or live warm client),
    // when a custom spawn fixture or explicit extraArgs is injected, run live catalog probe.
    const warmClient = this.clients.get(targetId);
    if (
      warmClient?.isAlive ||
      ((this.options.spawnProcess || this.options.extraArgs?.length) &&
        (targetId === "default" || entry.authenticated))
    ) {
      return this.probe(signal, targetId);
    }

    const quickCached = this.cachedQuickStates.get(targetId);
    if (quickCached && nowMs - quickCached.atMs < QUICK_STATE_CACHE_TTL_MS) {
      return this.attachProfileSnapshot(quickCached.state, await this.loadManifest());
    }
    const existingInflight = this.inflightQuickStates.get(targetId);
    if (existingInflight && !signal) {
      return this.attachProfileSnapshot(await existingInflight, await this.loadManifest());
    }

    const computeQuickState = async (): Promise<AntigravityAcpState> => {
      const binaryPath = await this.resolveBinary();
      if (!binaryPath) {
        const notInstalled = AntigravityAcpStateSchema.parse({
          available: false,
          installed: false,
          authenticated: false,
          models: this.defaultModels(),
          defaultModelId: "gemini-4-neon",
          defaultEffort: "high",
          checkedAt: this.now().toISOString(),
          error: "未检测到本机 Antigravity CLI (`agy`)，请先安装 Antigravity 应用或 CLI。",
        });
        this.cachedQuickStates.set(targetId, { atMs: this.now().getTime(), state: notInstalled });
        return notInstalled;
      }

      const markerAuth = await hasProfileAntigravityAuth(targetId, {
        ownerId: this.options.ownerId,
        appDataDir: this.appDataDirFor(targetId),
        homeDirectory: this.options.homeDirectory,
        customProfileRoot: this.customProfileRootDir(),
        env: this.options.env,
      });
      const wasPersistedAuth = entry.authenticated;
      const hasAuth = wasPersistedAuth || markerAuth;
      if (markerAuth && !wasPersistedAuth) {
        await this.mutateManifest(async () => {
          const latest = await this.loadManifest();
          const current = latest.profiles.find((p) => p.id === targetId);
          if (current && !current.authenticated) {
            current.authenticated = true;
            if (current.status === "needs_login") current.status = "ready";
            delete current.lastError;
            if (this.options.storageDirectory) await this.saveManifest(latest);
          }
        });
      }

      // Cold-start stale manifest self-heal: verify persisted `authenticated: true` via live ACP probe.
      if (wasPersistedAuth && !this.cachedStates.has(targetId) && !this.inflightProbes.has(targetId) && !this.closed) {
        setImmediate(() => {
          if (!this.closed && !this.inflightProbes.has(targetId)) {
            void this.probe(undefined, targetId).catch(() => undefined);
          }
        });
      }

      const version =
        this.cachedCliVersion?.binaryPath === binaryPath ? this.cachedCliVersion.version : undefined;
      if (this.cachedCliVersion?.binaryPath !== binaryPath) {
        setImmediate(() => this.warmCliVersionInBackground(binaryPath));
      }

      const quickState = AntigravityAcpStateSchema.parse({
        available: hasAuth,
        installed: true,
        binaryPath,
        ...(version ? { version } : {}),
        authenticated: hasAuth,
        ...(entry.tier ? { tier: entry.tier } : {}),
        availableModes: ["default", "accept-edits", "plan", "auto"],
        models: this.defaultModels(),
        defaultModelId: "gemini-4-neon",
        defaultEffort: "high",
        checkedAt: this.now().toISOString(),
        ...(hasAuth ? {} : { error: "已检测到 Antigravity CLI，点击「使用 Google 账号登录」即可自动打开浏览器完成授权并接入。" }),
      });
      this.cachedQuickStates.set(targetId, { atMs: this.now().getTime(), state: quickState });
      return quickState;
    };

    if (signal) {
      const quick = await computeQuickState();
      return this.attachProfileSnapshot(quick, await this.loadManifest());
    }
    const pending = computeQuickState().finally(() => {
      if (this.inflightQuickStates.get(targetId) === pending) this.inflightQuickStates.delete(targetId);
    });
    this.inflightQuickStates.set(targetId, pending);
    const quick = await pending;
    return this.attachProfileSnapshot(quick, await this.loadManifest());
  }

  /**
   * Live ACP handshake (`initialize` + `session/new` + `session/close`) to fetch
   * exact server-advertised models, effort options, permission modes, and subscription tier.
   */
  async probe(signal?: AbortSignal, profileId?: string): Promise<AntigravityAcpState> {
    signal?.throwIfAborted();
    const { targetId } = await this.resolveTargetProfile(profileId);
    const existing = this.inflightProbes.get(targetId);
    if (existing && !signal) {
      return this.attachProfileSnapshot(await existing, await this.loadManifest());
    }

    const run = async (): Promise<AntigravityAcpState> => {
      const binaryPath = await this.resolveBinary();
      if (!binaryPath) {
        return AntigravityAcpStateSchema.parse({
          available: false,
          installed: false,
          authenticated: false,
          models: this.defaultModels(),
          defaultModelId: "gemini-4-neon",
          defaultEffort: "high",
          checkedAt: this.now().toISOString(),
          error: "未找到本机 `agy` 可执行文件。",
        });
      }
      await this.ensureProfileDirectory(targetId);
      const client = this.ensureClient(binaryPath, targetId);
      let version: string | undefined;
      let authMethods: AntigravityAuthMethod[] | undefined;
      try {
        const init = await client.ensureInitialized();
        version = init.version;
        authMethods = init.authMethods;
        const { catalog } = await client.probeCatalog(signal);
        await this.mutateManifest(async () => {
          const latest = await this.loadManifest();
          const current = latest.profiles.find((p) => p.id === targetId);
          if (current) {
            current.authenticated = true;
            current.status = "ready";
            if (catalog.tier) current.tier = catalog.tier;
            delete current.lastError;
            delete current.rateLimitedAt;
            await this.saveManifest(latest);
          }
        });
        const liveState = AntigravityAcpStateSchema.parse({
          available: true,
          installed: true,
          binaryPath,
          ...(version ? { version } : {}),
          authenticated: true,
          ...(catalog.tier ? { tier: catalog.tier } : {}),
          ...(authMethods?.length ? { authMethods } : {}),
          availableModes: catalog.availableModes,
          models: catalog.models,
          defaultModelId: catalog.defaultModelId,
          defaultEffort: catalog.defaultEffort,
          checkedAt: this.now().toISOString(),
        });
        this.cachedStates.set(targetId, { atMs: this.now().getTime(), state: liveState });
        this.cachedQuickStates.delete(targetId);
        return structuredClone(liveState);
      } catch (error) {
        const isAuth = error instanceof AntigravityAcpError && error.kind === "auth";
        const isLimit = isRateLimitFailure(error);
        const message =
          error instanceof AntigravityAcpError
            ? error.message
            : "Antigravity ACP 会话探测未通过，请点击「使用 Google 账号登录」重新完成浏览器授权。";
        const hasAuth =
          !isAuth &&
          (await hasProfileAntigravityAuth(targetId, {
            ownerId: this.options.ownerId,
            appDataDir: this.appDataDirFor(targetId),
            homeDirectory: this.options.homeDirectory,
            customProfileRoot: this.customProfileRootDir(),
            env: this.options.env,
          }));
        await this.mutateManifest(async () => {
          const latest = await this.loadManifest();
          const current = latest.profiles.find((p) => p.id === targetId);
          if (current) {
            current.authenticated = isLimit ? true : hasAuth;
            current.status = isAuth ? "needs_login" : isLimit ? "rate_limited" : "error";
            current.lastError = message.slice(0, 500);
            if (isLimit) current.rateLimitedAt = this.now().toISOString();
            await this.saveManifest(latest);
          }
        });
        const degraded = AntigravityAcpStateSchema.parse({
          available: false,
          installed: true,
          binaryPath,
          ...(version ? { version } : {}),
          authenticated: isLimit ? true : hasAuth,
          ...(authMethods?.length ? { authMethods } : {}),
          availableModes: ["default", "accept-edits", "plan", "auto"],
          models: this.defaultModels(),
          defaultModelId: "gemini-4-neon",
          defaultEffort: "high",
          checkedAt: this.now().toISOString(),
          error: message.slice(0, 1000),
        });
        this.cachedStates.set(targetId, { atMs: this.now().getTime(), state: degraded });
        return structuredClone(degraded);
      }
    };

    if (signal) {
      const state = await run();
      return this.attachProfileSnapshot(state, await this.loadManifest());
    }
    const pending = run().finally(() => {
      if (this.inflightProbes.get(targetId) === pending) this.inflightProbes.delete(targetId);
    });
    this.inflightProbes.set(targetId, pending);
    const state = await pending;
    return this.attachProfileSnapshot(state, await this.loadManifest());
  }

  async models(signal?: AbortSignal, profileId?: string): Promise<AntigravityAcpState> {
    const { targetId } = await this.resolveTargetProfile(profileId);
    const nowMs = this.now().getTime();
    const cached = this.cachedStates.get(targetId);
    if (cached?.state.available && nowMs - cached.atMs < CATALOG_CACHE_TTL_MS) {
      return this.attachProfileSnapshot(cached.state, await this.loadManifest());
    }
    return this.probe(signal, targetId);
  }

  async createProfile(label: string): Promise<AntigravityAcpState> {
    const trimmed = label.trim();
    if (!trimmed || trimmed.length > 60) {
      throw new AntigravityAcpError(
        "protocol",
        "invalid_profile_label",
        "账号备注名称长度需在 1 到 60 个字符之间。",
        400,
      );
    }
    const createdId = await this.mutateManifest(async () => {
      const manifest = await this.loadManifest();
      if (manifest.profiles.length >= MAX_PROFILES) {
        throw new AntigravityAcpError(
          "protocol",
          "antigravity_profile_limit_reached",
          `最多支持创建 ${MAX_PROFILES} 个 Antigravity 账号槽位。`,
          400,
        );
      }
      const id = AntigravityProfileIdSchema.parse(`agy_${randomUUID().replace(/-/g, "").slice(0, 8)}`);
      await this.ensureProfileDirectory(id);
      const profile: AntigravityProfile = {
        id,
        label: trimmed,
        isDefault: false,
        authenticated: false,
        status: "needs_login",
        createdAt: this.now().toISOString(),
      };
      manifest.profiles.push(profile);
      manifest.activeProfileId = id;
      await this.saveManifest(manifest);
      return id;
    });
    return this.state(undefined, createdId);
  }

  async selectProfile(profileId: string): Promise<AntigravityAcpState> {
    const targetId = this.parseProfileId(profileId);
    if (!targetId) {
      throw new AntigravityAcpError("protocol", "invalid_antigravity_profile_id", "账号标识不能为空。", 400);
    }
    await this.mutateManifest(async () => {
      const manifest = await this.loadManifest();
      if (!manifest.profiles.some((p) => p.id === targetId)) {
        throw new AntigravityAcpError(
          "protocol",
          "antigravity_profile_not_found",
          `未找到 Antigravity 账号槽位 (${targetId})。`,
          404,
        );
      }
      manifest.activeProfileId = targetId;
      await this.saveManifest(manifest);
    });
    return this.state(undefined, targetId);
  }

  async deleteProfile(profileId: string): Promise<AntigravityAcpState> {
    if (profileId.trim() === "default") {
      throw new AntigravityAcpError(
        "protocol",
        "cannot_delete_default_profile",
        "默认主账号槽位不可删除。",
        400,
      );
    }
    const targetId = this.parseProfileId(profileId);
    if (!targetId || targetId === "default") {
      throw new AntigravityAcpError(
        "protocol",
        "cannot_delete_default_profile",
        "默认主账号槽位不可删除。",
        400,
      );
    }
    const relDir = antigravityOwnerProfileRelDir(this.options.ownerId, targetId);
    await this.mutateManifest(async () => {
      const manifest = await this.loadManifest();
      const idx = manifest.profiles.findIndex((p) => p.id === targetId);
      if (idx === -1) {
        throw new AntigravityAcpError(
          "protocol",
          "antigravity_profile_not_found",
          `未找到 Antigravity 账号槽位 (${targetId})。`,
          404,
        );
      }
      manifest.profiles.splice(idx, 1);
      if (manifest.activeProfileId === targetId) {
        manifest.activeProfileId = "default";
      }
      await this.saveManifest(manifest);
    });

    this.bumpGeneration(targetId);
    this.cachedStates.delete(targetId);
    this.cachedQuickStates.delete(targetId);
    const activeClient = this.clients.get(targetId);
    if (activeClient) {
      this.clients.delete(targetId);
      await activeClient.close().catch(() => undefined);
    }
    const profileDir = path.join(this.customProfileRootDir(), ...relDir.split("/"));
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => undefined);

    const manifest = await this.loadManifest();
    return this.state(undefined, manifest.activeProfileId);
  }

  private async createBrowserUrlCaptureShim(baseEnv: NodeJS.ProcessEnv): Promise<{
    env: NodeJS.ProcessEnv;
    urlFile?: string;
    cleanup: () => Promise<void>;
  }> {
    if (this.options.spawnProcess || (process.platform !== "darwin" && process.platform !== "linux")) {
      return { env: baseEnv, cleanup: async () => undefined };
    }
    const openerName = process.platform === "darwin" ? "open" : "xdg-open";
    let realOpener = process.platform === "darwin" ? "/usr/bin/open" : "/usr/bin/xdg-open";
    if (process.platform === "linux") {
      const pathEntries = (baseEnv["PATH"] ?? "/usr/local/bin:/usr/bin:/bin").split(path.delimiter);
      for (const dir of pathEntries) {
        if (!dir) continue;
        const candidate = path.join(dir, openerName);
        if (await fileExists(candidate)) {
          realOpener = candidate;
          break;
        }
      }
    }
    const shimDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-agy-open-"));
    await fs.chmod(shimDir, 0o700).catch(() => undefined);
    const urlFile = path.join(shimDir, "oauth-url.txt");
    const esc = (val: string) => val.replace(/'/g, "'\\''");
    const script = [
      "#!/bin/sh",
      'for arg in "$@"; do',
      '  case "$arg" in',
      "    https://accounts.google.com/*)",
      `      printf '%s' "$arg" > '${esc(urlFile)}'`,
      "      ;;",
      "  esac",
      "done",
      'if [ "${BETTERME_NO_BROWSER_OPEN:-0}" = "1" ]; then',
      "  exit 0",
      "fi",
      `exec '${esc(realOpener)}' "$@"`,
      "",
    ].join("\n");
    await fs.writeFile(path.join(shimDir, openerName), script, { mode: 0o700 });
    return {
      env: {
        ...baseEnv,
        PATH: `${shimDir}${path.delimiter}${baseEnv["PATH"] ?? "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"}`,
      },
      urlFile,
      cleanup: () => fs.rm(shimDir, { recursive: true, force: true }).catch(() => undefined),
    };
  }

  private async readCapturedOAuthUrl(urlFile?: string): Promise<string | undefined> {
    if (!urlFile) return undefined;
    try {
      const raw = (await fs.readFile(urlFile, "utf8")).trim();
      if (!raw) return undefined;
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:" || parsed.hostname !== "accounts.google.com") return undefined;
      return parsed.href;
    } catch {
      return undefined;
    }
  }

  async getLoginStatus(profileId?: string): Promise<AntigravityLoginResult> {
    const active = this.pendingLogin;
    if (active && (!profileId || active.profileId === profileId)) {
      if (active.result) {
        return active.result;
      }
      if (!active.verificationUrl && active.urlFile) {
        active.verificationUrl = await this.readCapturedOAuthUrl(active.urlFile);
      }
      const manifest = await this.loadManifest();
      return AntigravityLoginResultSchema.parse({
        status: "pending",
        authenticated: false,
        profileId: active.profileId,
        profiles: manifest.profiles,
        ...(active.verificationUrl ? { verificationUrl: active.verificationUrl } : {}),
        expiresAt: active.expiresAt,
        commandHint: active.commandHint,
        message: "已在浏览器打开 Google 登录页，完成授权后将自动验证并接入…",
      });
    }

    const current = await this.state(undefined, profileId);
    return AntigravityLoginResultSchema.parse({
      status: current.authenticated ? "completed" : "cancelled",
      authenticated: current.authenticated,
      profileId: current.activeProfileId ?? "default",
      ...(current.profiles ? { profiles: current.profiles } : {}),
      ...(current.tier ? { tier: current.tier } : {}),
      message: current.authenticated ? "Antigravity Google 登录已完成。" : "当前没有进行中的登录流程。",
    });
  }

  async cancelLogin(): Promise<AntigravityLoginResult> {
    const active = this.pendingLogin;
    if (active && !active.result) {
      active.controller.abort();
      const settled = await active.done.catch(() => undefined);
      if (this.pendingLogin === active) this.pendingLogin = undefined;
      if (settled) return settled;
    }
    const manifest = await this.loadManifest();
    return AntigravityLoginResultSchema.parse({
      status: "cancelled",
      authenticated: false,
      profileId: manifest.activeProfileId,
      profiles: manifest.profiles,
      message: "已取消本次 Google 登录授权。",
    });
  }

  /**
   * Triggers T3-style official Antigravity ACP JSON-RPC `authenticate` (opening browser OAuth
   * with loopback callback) and automatically probes & connects upon completion.
   */
  async login(
    method: AntigravityAuthMethodId = "oauth-personal",
    signal?: AbortSignal,
    options?: AntigravityLoginOptions,
  ): Promise<AntigravityLoginResult> {
    signal?.throwIfAborted();
    let targetId: AntigravityProfileId;
    if (options?.newProfile) {
      const currentManifest = await this.loadManifest();
      const label = options.label?.trim() || `副号 ${currentManifest.profiles.length}`;
      const createdState = await this.createProfile(label);
      targetId = createdState.activeProfileId ?? "default";
    } else {
      const resolved = await this.resolveTargetProfile(options?.profileId);
      targetId = resolved.targetId;
      if (resolved.manifest.activeProfileId !== targetId) {
        await this.selectProfile(targetId);
      }
    }

    const geminiDir = this.geminiDirFor(targetId);
    const commandHint = geminiDir ? `agy acp --gemini-dir ${geminiDir} --login` : "agy acp --login";

    const binaryPath = await this.resolveBinary();
    if (!binaryPath) {
      const manifest = await this.loadManifest();
      return AntigravityLoginResultSchema.parse({
        status: "failed",
        authenticated: false,
        profileId: targetId,
        profiles: manifest.profiles,
        commandHint,
        message: "未检测到本机 Antigravity CLI (`agy`)，请先安装 Antigravity 应用或 CLI。",
      });
    }

    await this.ensureProfileDirectory(targetId);

    const baseEnv = this.options.env ?? process.env;
    const loginTimeoutMs = Math.max(
      500,
      Math.min(this.options.loginTimeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS, 600_000),
    );

    // Test hook compatibility: explicit `loginRunner` executes synchronously as injected.
    if (this.options.loginRunner) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), loginTimeoutMs);
      timeout.unref();
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      try {
        const profileHome = this.homeDirForProfile(targetId);
        const env = buildSafeAntigravityLoginEnv(baseEnv, profileHome);
        const loginArgs = [
          ...(this.options.extraArgs ?? []),
          "acp",
          ...(geminiDir ? ["--gemini-dir", geminiDir] : []),
          "--login",
        ];
        const res = await this.options.loginRunner(binaryPath, loginArgs, env, combined);
        if (res.exitCode !== 0) {
          const manifest = await this.loadManifest();
          return AntigravityLoginResultSchema.parse({
            status: "manual_terminal_required",
            authenticated: false,
            profileId: targetId,
            profiles: manifest.profiles,
            commandHint,
            message: `请在终端运行 \`${commandHint}\` 完成 Google 官方交互授权，完成后点击刷新。`,
          });
        }
        this.bumpGeneration(targetId);
        this.cachedStates.delete(targetId);
        this.cachedQuickStates.delete(targetId);
        this.cachedBinary = undefined;
        const prev = this.clients.get(targetId);
        if (prev) {
          this.clients.delete(targetId);
          await prev.close().catch(() => undefined);
        }
        const refreshed = await this.probe(signal, targetId);
        const tier: AntigravityTierInfo | undefined = refreshed.tier;
        return AntigravityLoginResultSchema.parse({
          status: refreshed.authenticated ? "completed" : "manual_terminal_required",
          authenticated: refreshed.authenticated,
          profileId: targetId,
          ...(refreshed.profiles ? { profiles: refreshed.profiles } : {}),
          commandHint,
          ...(tier ? { tier } : {}),
          message: refreshed.authenticated
            ? "Antigravity 官方登录已完成。"
            : `请在终端执行 \`${commandHint}\` 完成授权后重试。`,
        });
      } catch {
        const manifest = await this.loadManifest();
        return AntigravityLoginResultSchema.parse({
          status: signal?.aborted ? "cancelled" : "manual_terminal_required",
          authenticated: false,
          profileId: targetId,
          profiles: manifest.profiles,
          commandHint,
          message: signal?.aborted
            ? "登录流程已取消。"
            : `请在终端运行 \`${commandHint}\` 完成 Google 登录。`,
        });
      } finally {
        clearTimeout(timeout);
      }
    }

    if (!this.options.spawnProcess && isHeadlessLoginEnvironment(baseEnv)) {
      const manifest = await this.loadManifest();
      return AntigravityLoginResultSchema.parse({
        status: "manual_terminal_required",
        authenticated: false,
        profileId: targetId,
        profiles: manifest.profiles,
        commandHint,
        message: `当前无头/非交互后台环境不支持直接弹出浏览器授权，请在终端运行 \`${commandHint}\` 完成 Google 登录。`,
      });
    }

    if (this.pendingLogin && !this.pendingLogin.result) {
      if (this.pendingLogin.profileId === targetId) {
        return this.getLoginStatus(targetId);
      }
      await this.cancelLogin();
    }

    const existingWarm = this.clients.get(targetId);
    if (existingWarm) {
      this.clients.delete(targetId);
      await existingWarm.close().catch(() => undefined);
    }

    const pendingController = new AbortController();
    const timeout = setTimeout(() => pendingController.abort(), loginTimeoutMs);
    timeout.unref();

    const shim = await this.createBrowserUrlCaptureShim(baseEnv);
    const loginClient = new AntigravityAcpClientProcess({
      command: binaryPath,
      appDataDir: this.appDataDirFor(targetId),
      geminiDir,
      extraArgs: this.options.extraArgs,
      homeDirectory: this.homeDirForProfile(targetId),
      env: shim.env,
      spawnProcess: this.options.spawnProcess,
      processPerSession: false,
      sandbox: false,
      rpcTimeoutMs: loginTimeoutMs,
    });

    const pendingEntry: NonNullable<AntigravityAcpService["pendingLogin"]> = {
      id: randomUUID(),
      session: options?.session,
      profileId: targetId,
      commandHint,
      expiresAt: this.now().getTime() + loginTimeoutMs,
      urlFile: shim.urlFile,
      controller: pendingController,
      done: undefined as never,
    };

    const urlPollTimer = shim.urlFile
      ? setInterval(() => {
          if (pendingEntry.verificationUrl || pendingEntry.result) return;
          void this.readCapturedOAuthUrl(shim.urlFile).then((url) => {
            if (url && !pendingEntry.verificationUrl) pendingEntry.verificationUrl = url;
          });
        }, 100)
      : undefined;
    urlPollTimer?.unref();

    pendingEntry.done = (async (): Promise<AntigravityLoginResult> => {
      try {
        await loginClient.authenticate(method, loginTimeoutMs, pendingController.signal);
        await loginClient.close().catch(() => undefined);

        this.bumpGeneration(targetId);
        this.cachedStates.delete(targetId);
        this.cachedQuickStates.delete(targetId);
        this.cachedBinary = undefined;
        const staleClient = this.clients.get(targetId);
        if (staleClient) {
          this.clients.delete(targetId);
          await staleClient.close().catch(() => undefined);
        }

        const refreshed = await this.probe(undefined, targetId);
        const tier: AntigravityTierInfo | undefined = refreshed.tier;
        const result = AntigravityLoginResultSchema.parse({
          status: refreshed.authenticated ? "completed" : "manual_terminal_required",
          authenticated: refreshed.authenticated,
          profileId: targetId,
          ...(refreshed.profiles ? { profiles: refreshed.profiles } : {}),
          commandHint,
          ...(tier ? { tier } : {}),
          message: refreshed.authenticated
            ? "Antigravity Google 登录并自动验证完成。"
            : `Google 授权后仍未通过 ACP 验证，必要时可在终端运行 \`${commandHint}\` 检查。`,
        });
        pendingEntry.result = result;
        return result;
      } catch (error) {
        const manifest = await this.loadManifest();
        let result: AntigravityLoginResult;
        if (
          pendingController.signal.aborted ||
          (error instanceof AntigravityAcpError && error.kind === "cancelled")
        ) {
          result = AntigravityLoginResultSchema.parse({
            status: "cancelled",
            authenticated: false,
            profileId: targetId,
            profiles: manifest.profiles,
            commandHint,
            message: "已取消本次 Google 登录授权。",
          });
        } else if (error instanceof AntigravityAcpError && error.code === "acp_method_unsupported") {
          result = AntigravityLoginResultSchema.parse({
            status: "manual_terminal_required",
            authenticated: false,
            profileId: targetId,
            profiles: manifest.profiles,
            commandHint,
            message: `当前 Antigravity CLI 版本需在终端运行 \`${commandHint}\` 完成 Google 登录。`,
          });
        } else {
          result = AntigravityLoginResultSchema.parse({
            status: "failed",
            authenticated: false,
            profileId: targetId,
            profiles: manifest.profiles,
            commandHint,
            message: error instanceof Error ? error.message : "Google 登录未完成，请重试。",
          });
        }
        pendingEntry.result = result;
        return result;
      } finally {
        clearTimeout(timeout);
        if (urlPollTimer) clearInterval(urlPollTimer);
        await loginClient.close().catch(() => undefined);
        await shim.cleanup();
      }
    })();

    this.pendingLogin = pendingEntry;

    // Wait briefly so fast synchronous/mock completions or early captured OAuth URLs return smoothly.
    const startedAt = Date.now();
    while (!pendingEntry.result && Date.now() - startedAt < Math.min(INITIAL_LOGIN_WAIT_MS, loginTimeoutMs)) {
      if (shim.urlFile && !pendingEntry.verificationUrl) {
        pendingEntry.verificationUrl = await this.readCapturedOAuthUrl(shim.urlFile);
      }
      if (pendingEntry.verificationUrl && Date.now() - startedAt >= 150) break;
      await Promise.race([
        pendingEntry.done.then(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 60)),
      ]);
    }

    if (pendingEntry.result) {
      return pendingEntry.result;
    }
    return this.getLoginStatus(targetId);
  }

  /**
   * Opaque consent/authorization pin for `createCareerTaskRuntimeResolver`.
   * Never reads or exports secret credentials.
   */
  async authorizationFingerprint(profileId?: string): Promise<string> {
    const binaryPath = await this.resolveBinary();
    if (!binaryPath) {
      throw new AntigravityAcpError(
        "unavailable",
        "antigravity_not_installed",
        "未找到本机 Antigravity CLI (`agy`)。",
        422,
      );
    }
    const { targetId, entry } = await this.resolveTargetProfile(profileId ?? "default");
    const hasAuth =
      Boolean(
        this.options.spawnProcess ||
          this.options.extraArgs?.length ||
          this.cachedStates.get(targetId)?.state.authenticated ||
          entry.authenticated,
      ) ||
      (await hasProfileAntigravityAuth(targetId, {
        ownerId: this.options.ownerId,
        appDataDir: this.appDataDirFor(targetId),
        homeDirectory: this.options.homeDirectory,
        customProfileRoot: this.customProfileRootDir(),
        env: this.options.env,
      }));
    if (!hasAuth) {
      throw new AntigravityAcpError("auth", "antigravity_auth_required", "Antigravity 尚未完成登录授权。", 401);
    }
    return createHash("sha256")
      .update(
        JSON.stringify([
          "antigravity-acp-v1",
          this.options.ownerId,
          binaryPath,
          this.appDataDirFor(targetId),
          targetId,
          this.generationFor(targetId),
        ]),
      )
      .digest("hex");
  }

  /**
   * Executes one controlled task prompt via Antigravity ACP while streaming
   * live `AgentExecutionEvent`s to `TaskExecutionStreamHub`.
   */
  async runTaskPrompt(
    input: AntigravityTaskDispatchInput,
    session?: string,
  ): Promise<AntigravityTaskDispatchResult> {
    if (this.closed) {
      throw new AntigravityAcpError("unavailable", "acp_service_closed", "Antigravity 服务已关闭。", 409);
    }
    // Validate permission mode upfront (rejects `yolo` even before binary resolution).
    if (input.permissionMode !== undefined) {
      validateAntigravityPermissionMode(input.permissionMode);
    }
    const { targetId, entry } = await this.resolveTargetProfile(input.profileId ?? "default");
    const binaryPath = await this.resolveBinary();
    if (!binaryPath) {
      throw new AntigravityAcpError(
        "unavailable",
        "antigravity_not_installed",
        "未检测到本机 Antigravity CLI (`agy`)。",
        422,
      );
    }

    await this.ensureProfileDirectory(targetId);

    const controller = new AbortController();
    const combined = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
    if (session) {
      let set = this.sessionControllers.get(session);
      if (!set) {
        set = new Set();
        this.sessionControllers.set(session, set);
      }
      set.add(controller);
    }

    const startedMs = performance.now();
    const providerPrefix = targetId === "default" ? "Antigravity" : `Antigravity (${entry.label || targetId})`;
    const recorder =
      input.taskId && input.executionStreams
        ? input.executionStreams.beginTurn(input.taskId, {
            providerLabel: `${providerPrefix} · ${input.model}`,
            model: input.model,
            previewLease:input.previewLease,
            previewSignal:combined,
            adaptiveUserId:input.adaptiveUserId,
            onClosedProgram: !input.adaptiveUserId&&input.allowProvisionalReply===true&&!input.images?.length
              ? (index,draft,onVerified)=>{if(!combined.aborted)input.onClosedProgram?.(index,draft,onVerified);} : undefined,
          })
        : undefined;

    try {
      const client = this.ensureClient(binaryPath, targetId);
      // Controlled Host-owned task runs always enforce `mode: "plan"` on the wire so
      // `agy` acts strictly as a reasoning engine while BetterMe Host owns tools/records.
      // Only the kernel's task-bound call carries all three authorities:
      // current task execution hub, root-budget AbortSignal, and matching
      // owner interaction lease. This is not a user/model-selected timeout.
      const taskProgressLease=input.taskId&&input.executionStreams&&input.signal&&session&&input.previewLease?.session===session
        ? async()=>!combined.aborted&&Boolean(await input.previewLease?.valid())&&!combined.aborted
        : undefined;
      const wireResult = await client.runPrompt({
        prompt: input.prompt,
        systemAppend: input.instructions,
        model: input.model,
        effort: input.effort,
        permissionMode: "plan",
        images: input.images,
        signal: combined,
        ...(taskProgressLease?{
          taskProgressLease,
          timeoutMs:this.options.taskPromptLimits?.hardMs,
          idleTimeoutMs:this.options.taskPromptLimits?.idleMs,
          firstProgressTimeoutMs:this.options.taskPromptLimits?.firstProgressMs,
        }:{}),
        recorder,
        adaptiveReplyWire:!!input.adaptiveUserId,
        allowProvisionalReply: input.allowProvisionalReply === true && !input.images?.length,
        markdownReplyWire:input.markdownReplyWire===true,
        onReplyDelta: !recorder ? input.onReplyDelta : undefined,
        onEffortApplied: input.onEffortApplied,
      });

      await this.mutateManifest(async () => {
        const latest = await this.loadManifest();
        const current = latest.profiles.find((p) => p.id === targetId);
        if (
          current &&
          (!current.authenticated ||
            current.status !== "ready" ||
            current.lastError !== undefined ||
            current.rateLimitedAt !== undefined ||
            (wireResult.tier && current.tier?.id !== wireResult.tier.id))
        ) {
          current.authenticated = true;
          current.status = "ready";
          if (wireResult.tier) current.tier = wireResult.tier;
          delete current.lastError;
          delete current.rateLimitedAt;
          if (this.options.storageDirectory || latest.profiles.length > 1) {
            await this.saveManifest(latest);
          }
        }
      });

      const durationMs = Math.max(0, Math.round(performance.now() - startedMs));
      const resolvedProviderLabel = `${providerPrefix} · ${wireResult.resolvedModelSlug}`;
      if(input.adaptiveUserId && recorder &&
          (wireResult.stopReason==="max_tokens" || !await recorder.reconcileAdaptiveReplyWire(wireResult.text))){
        recorder.fail("adaptive_preview_withheld","临时预览已撤回，等待最终回复校验。");
      } else if(input.markdownReplyWire&&recorder&&(!recorder.reconcileMarkdownReplyWire(wireResult.text)||wireResult.stopReason==="max_tokens")){
        recorder.fail("markdown_preview_withheld","临时预览已撤回，等待最终回复校验。");
      }
      const executionSummary = recorder
        ? recorder.complete(wireResult.stopReason, {
            durationMs,
            thoughtTokens: wireResult.usage?.thoughtTokens,
            providerLabel: resolvedProviderLabel,
            model: wireResult.resolvedModelSlug,
            effort: wireResult.effort ?? null,
          })
        : {
            providerLabel: resolvedProviderLabel,
            model: wireResult.resolvedModelSlug,
            ...(wireResult.effort ? { effort: wireResult.effort } : {}),
            durationMs,
            ...(wireResult.usage?.thoughtTokens !== undefined ? { thoughtTokens: wireResult.usage.thoughtTokens } : {}),
            toolCount: 0,
            toolCalls: [],
          };

      const finishReason =
        wireResult.stopReason === "max_tokens" ? "length" : wireResult.stopReason;

      return {
        text: wireResult.text,
        resolvedModelSlug: wireResult.resolvedModelSlug,
        ...(wireResult.effort ? { effort: wireResult.effort } : {}),
        finishReason,
        durationMs,
        ...(wireResult.usage ? { usage: wireResult.usage } : {}),
        executionSummary,
      };
    } catch (error) {
      const cancelled = combined.aborted;
      if (!cancelled && error instanceof AntigravityAcpError && error.kind === "auth") {
        const errMsg = error.message.slice(0, 500);
        await this.mutateManifest(async () => {
          const latest = await this.loadManifest();
          const current = latest.profiles.find((p) => p.id === targetId);
          if (current) {
            current.authenticated = false;
            current.status = "needs_login";
            current.lastError = errMsg;
            delete current.rateLimitedAt;
            if (this.options.storageDirectory || latest.profiles.length > 1) {
              await this.saveManifest(latest);
            }
          }
        });
        this.cachedStates.delete(targetId);
        this.cachedQuickStates.delete(targetId);
        this.bumpGeneration(targetId);
      } else if (!cancelled && isRateLimitFailure(error)) {
        const errMsg =
          error instanceof Error ? error.message.slice(0, 500) : "当前账号额度已达上限（429）。";
        const limitedAt = this.now().toISOString();
        await this.mutateManifest(async () => {
          const latest = await this.loadManifest();
          const current = latest.profiles.find((p) => p.id === targetId);
          if (current) {
            current.status = "rate_limited";
            current.lastError = errMsg;
            current.rateLimitedAt = limitedAt;
            await this.saveManifest(latest);
          }
        });
      }
      const code =
        error instanceof AntigravityAcpError
          ? error.code
          : cancelled
            ? "cancelled"
            : "antigravity_acp_error";
      const message =
        error instanceof AntigravityAcpError
          ? error.message
          : cancelled
            ? "请求已取消。"
            : "Antigravity ACP 调用未完成。";
      recorder?.fail(code, message, {
        cancelled,
        retryable: error instanceof AntigravityAcpError ? error.retryable : false,
      });
      throw error;
    } finally {
      if (session) {
        const set = this.sessionControllers.get(session);
        set?.delete(controller);
        if (set && set.size === 0) this.sessionControllers.delete(session);
      }
    }
  }

  invalidateSession(session: string): void {
    if (this.pendingLogin && this.pendingLogin.session === session && !this.pendingLogin.result) {
      this.pendingLogin.controller.abort();
    }
    const controllers = this.sessionControllers.get(session);
    if (!controllers) return;
    this.sessionControllers.delete(session);
    for (const c of controllers) c.abort();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.pendingLogin && !this.pendingLogin.result) {
      this.pendingLogin.controller.abort();
      await this.pendingLogin.done.catch(() => undefined);
    }
    this.pendingLogin = undefined;
    for (const set of this.sessionControllers.values()) {
      for (const c of set) c.abort();
    }
    this.sessionControllers.clear();
    const activeClients = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(activeClients.map((client) => client.close()));
    await this.manifestMutation;
  }
}
