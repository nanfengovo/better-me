import type {NativeLocalTools} from "./native-local-tools.js";
import {consumeCodexRelayAnswer} from "./codex-public-relay.js";
import {recordCompletedNativeDispatch,recordNativeFailure,preserveNativeProtocolIssueReceipt} from "./dispatch-observation.js";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AntigravityEffortLevelSchema,
  NATIVE_PROVIDER_IDS,
  NativeProfileIdSchema,
  NativeProviderProfilesStateSchema,
  NativeRuntimeModelSchema,
  formatNativeRuntimeSlot,
  parseNativeRuntimeSlot,
  type AntigravityEffortLevel,
  type NativeAccountProfile,
  type NativeAccountProfileStatus,
  type NativeProfileId,
  type NativeProviderProfilesState,
  type UnderstandingCapability,
} from "@better-me/agent-contracts";
import type { RuntimeRegistry } from "../runtime/registry.js";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { AntigravityAcpError } from "../antigravity/client.js";
import type { AntigravityAcpService } from "../antigravity/service.js";
import {
  ApiAuthorization,
  ClaudeAuthorizationCode,
  ClaudeNativeAuth,
  NativeCredential,
  NativeId,
  NativeOutput,
  nativeDefaults,
  nativeLaunch,
} from "./adapters.js";
import { IsolatedNativeProcess, NativeToolError, type NativeProcessRunner } from "./process.js";
import { discoverNativeCliModels } from "./model-discovery.js";
import { assertNativeReplySafe, NativeReplyObservation } from "./reply-observation.js";
import type { ProviderTokenUsage } from "../tasks/usage-meter.js";
import type { NativeDispatchReceipt } from "../tasks/provider-observation.js";
import { NativeDispatchClock } from "./dispatch-timeline.js";
import { watchRelayText } from "./relay-preview.js";
import type { ReportAppliedEffort } from "../kernel/model-protocol.js";
import { ModelProfileError, type ModelProfileVault, type ModelProfileReference } from "../model-profiles/vault.js";

export type NativeLease = { session: string; valid: () => Promise<boolean> };
export type NativeCapability = UnderstandingCapability & {
  code: NonNullable<UnderstandingCapability["code"]>;
  authMethods: ("device" | "browser" | "api-key")[];
  model?: string;
  verifiedAt?: string;
  authorizationMode?: "native" | "api-key";
};
export type NativeLogin = {
  state: "pending" | "complete" | "failed";
  verificationUrl?: string;
  userCode?: string;
  expiresAt?: number;
  runtimeId?: string;
  profileId?: string;
  acceptsCode?: boolean;
  errorCode?: string;
};

const SAFE_LOGIN_ERROR_CODES = new Set([
  "network_proxy_blocked",
  "managed_policy_unavailable",
  "sandbox_unavailable",
  "timeout",
  "authorization_failed",
  "runtime_terminated",
  "process_failed",
]);

function safeLoginErrorCode(error: unknown): string {
  if (error instanceof NativeToolError && SAFE_LOGIN_ERROR_CODES.has(error.code)) {
    return error.code;
  }
  return "process_failed";
}

type Pending = {
  lease: NativeLease;
  generation: string;
  controller: AbortController;
  public: NativeLogin;
  done: Promise<void>;
  runtime?: NativeId;
  profileId: NativeProfileId;
  slotKey: string;
  write?: (text: string) => void;
  state?: string;
};

const MAX_PROFILES = 16;
const DEFAULT_PROFILE_CREATED_AT = "2026-01-01T00:00:00.000Z";
const supportedIds = new Set<string>(NativeId.options);
type ProtocolProbeResult = "passed" | "protocol_incompatible" | "managed_policy_unavailable" | "runtime_terminated" | "protocol_check_timeout";
type ProbeIsolation = boolean | "protocol_check_pending";
// A single deadline covers isolation plus all CLI checks in a list request.
// The Web client waits 15s. A slow, offline startup can finish after the
// response, but cannot grant permission until a later read observes success.
const PROTOCOL_READ_BUDGET_MS = 10_000;
async function withinProbeBudget<T>(work: Promise<T>, deadline: number): Promise<T | "protocol_check_pending"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<"protocol_check_pending">(resolve => {
      timer = setTimeout(() => resolve("protocol_check_pending"), Math.max(0,deadline - Date.now()));
    })]);
  } finally { clearTimeout(timer); }
}
const protocolReasons = {
  sandbox_unavailable: "操作系统强制隔离未通过检查；不会降级为普通进程运行。当前仅支持已验证的 macOS 沙箱。",
  protocol_check_pending: "正在检查本机 CLI 的隔离启动和必需参数。完成前暂不可用，请稍后刷新。",
  protocol_check_timeout: "本机 CLI 的隔离启动检查超时。请稍后刷新以重新检查。",
  managed_policy_unavailable: "已安装，但当前 Codex 在强制隔离中无法完成 macOS 管理策略同步。未跳过管理员策略，也未发送资料；需要兼容的 CLI 版本或受支持的系统配置。",
  runtime_terminated: "已安装，但此 CLI 在隔离启动时被操作系统终止。请稍后刷新以重新检查。",
  protocol_incompatible: "当前 CLI 版本缺少受控运行参数，或隔离环境中的协议检查失败。",
};
const MAX_SHARED_PROTOCOL_PROBES = 64;
const sharedDefaultRunnerProbes = new Map<string, Promise<ProtocolProbeResult>>();

const PersistedNativeProfileMetaSchema = z
  .object({
    id: NativeProfileIdSchema,
    label: z.string().trim().min(1).max(60),
    createdAt: z.string().max(80),
    rateLimitedAt: z.string().max(80).optional(),
    lastError: z.string().max(500).optional(),
  })
  .strict();

const PersistedNativeProfilesManifestSchema = z
  .object({
    activeProfileId: NativeProfileIdSchema,
    profiles: z.array(PersistedNativeProfileMetaSchema).max(MAX_PROFILES),
  })
  .strict();

type PersistedNativeProfileMeta = z.infer<typeof PersistedNativeProfileMetaSchema>;
type PersistedNativeProfilesManifest = z.infer<typeof PersistedNativeProfilesManifestSchema>;

/** Per authenticated owner, not per browser-provided workspace/project id.
 * The only imported credentials are fresh, explicitly authorized credentials
 * created in this owner's private directory. No ambient auth-file discovery. */
export class NativeAccountTools {
  private readonly runner: NativeProcessRunner;
  private readonly usesDefaultRunner: boolean;
  private probes = new Map<string, Promise<ProtocolProbeResult>>();
  private readonly activeProbes = new Map<Promise<ProtocolProbeResult>, AbortController>();
  private generation = new Map<string, string>();
  private pending?: Pending;
  private active = new Map<string, Set<AbortController>>();
  private turns = new Map<
    string,
    { session: string; runtime: string; cancel: () => Promise<unknown>; timer: ReturnType<typeof setTimeout> }
  >();
  private queue: Promise<unknown> = Promise.resolve();
  private changes: Promise<unknown> = Promise.resolve();
  private closed = false;
  private execution = new Map<string, Promise<unknown>>();
  private revokedSessions = new Set<string>();
  private sessionProcesses = new Map<string, Set<AbortController>>();

  constructor(
    private readonly options: {
      directory: string;
      registry: RuntimeRegistry;
      runner?: NativeProcessRunner;
      antigravity?: AntigravityAcpService;
      networkSettingsPath?: string;
      modelProfileVault?: ModelProfileVault;
      localTools?:NativeLocalTools;
    },
  ) {
    this.usesDefaultRunner = !options.runner;
    this.runner = options.runner ?? new IsolatedNativeProcess({ networkSettingsPath: options.networkSettingsPath });
  }

  get localTools(){return this.options.localTools;}

  private filename(id: NativeId, name = "connection.json", profileId: NativeProfileId = "default") {
    if (profileId === "default") {
      return path.join(this.options.directory, id, name);
    }
    return path.join(this.options.directory, id, "profiles", profileId, name);
  }

  private manifestPath(id: NativeId): string {
    return path.join(this.options.directory, id, "profiles.json");
  }

  private async readManifest(id: NativeId): Promise<{
    persisted: boolean;
    manifest: PersistedNativeProfilesManifest;
  }> {
    const raw = await readPrivateJson(this.manifestPath(id));
    if (raw !== undefined) {
      const parsed = PersistedNativeProfilesManifestSchema.safeParse(raw);
      if (parsed.success) {
        const profiles = [...parsed.data.profiles];
        if (!profiles.some((p) => p.id === "default")) {
          profiles.unshift({
            id: "default",
            label: "默认主账号",
            createdAt: DEFAULT_PROFILE_CREATED_AT,
          });
        }
        const activeProfileId = profiles.some((p) => p.id === parsed.data.activeProfileId)
          ? parsed.data.activeProfileId
          : "default";
        return {
          persisted: true,
          manifest: { activeProfileId, profiles },
        };
      }
    }
    return {
      persisted: false,
      manifest: {
        activeProfileId: "default",
        profiles: [
          {
            id: "default",
            label: "默认主账号",
            createdAt: DEFAULT_PROFILE_CREATED_AT,
          },
        ],
      },
    };
  }

  private async writeManifest(id: NativeId, manifest: PersistedNativeProfilesManifest): Promise<void> {
    const validated = PersistedNativeProfilesManifestSchema.parse(manifest);
    await writePrivateJson(this.manifestPath(id), validated);
  }

  private parseProfileId(raw?: string): NativeProfileId {
    if (raw === undefined || raw === "" || raw === "default") return "default";
    const parsed = NativeProfileIdSchema.safeParse(raw);
    if (!parsed.success) {
      throw new NativeToolError("invalid_profile_id", 400);
    }
    return parsed.data;
  }

  private resolveIdAndProfile(idOrSlot: string, explicitProfileId?: string): {
    id: NativeId;
    profileId: NativeProfileId;
    slotKey: string;
  } {
    const parsedSlot = parseNativeRuntimeSlot(idOrSlot);
    if (parsedSlot) {
      const id = NativeId.parse(parsedSlot.providerId);
      const profileId = explicitProfileId !== undefined
        ? this.parseProfileId(explicitProfileId)
        : parsedSlot.profileId;
      return { id, profileId, slotKey: formatNativeRuntimeSlot(id, profileId) };
    }
    const id = NativeId.parse(idOrSlot);
    const profileId = this.parseProfileId(explicitProfileId);
    return { id, profileId, slotKey: formatNativeRuntimeSlot(id, profileId) };
  }

  private async assertProfileExists(id: NativeId, profileId: NativeProfileId): Promise<void> {
    if (profileId === "default") return;
    const { manifest } = await this.readManifest(id);
    if (!manifest.profiles.some((p) => p.id === profileId)) {
      throw new NativeToolError("profile_not_found", 404);
    }
  }

  private transaction<T>(action: () => Promise<T>): Promise<T> {
    const work = this.queue.then(action);
    this.queue = work.catch(() => undefined);
    return work;
  }

  private mutation<T>(action: () => Promise<T>): Promise<T> {
    const work = this.changes.then(action);
    this.changes = work.catch(() => undefined);
    return work;
  }

  private async current(id: NativeId, profileId: NativeProfileId = "default"): Promise<NativeCredential | undefined> {
    const raw = await readPrivateJson(this.filename(id, "connection.json", profileId));
    if(raw===undefined)return undefined;
    const credential=NativeCredential.parse(raw);
    if(credential.modelProfile){
      // A replacement key requires fresh consent; an old runtime cannot silently inherit it.
      try{
        const {metadata,target}=await this.savedProfile(id,credential.modelProfile);
        if(metadata.model!==credential.model||target.endpoint!==credential.endpoint)return undefined;
      }catch{return undefined;}
    }
    return credential;
  }

  private async savedProfile(id:NativeId,reference:ModelProfileReference){
    const vault=this.options.modelProfileVault;
    if(!vault)throw new NativeToolError("model_profile_unavailable",403);
    try{
      const metadata=await vault.describePinned(reference);
      const target=metadata.nativeTargets.find(item=>item.id===id);
      if(!target)throw new NativeToolError("model_profile_protocol_incompatible",422);
      return {metadata,target,vault};
    }catch(error){
      if(error instanceof ModelProfileError)throw new NativeToolError(error.code,error.status);
      throw error;
    }
  }

  private async assertLease(lease: NativeLease): Promise<void> {
    if (
      this.closed ||
      !lease.session ||
      this.revokedSessions.has(lease.session) ||
      !(await lease.valid()) ||
      this.revokedSessions.has(lease.session)
    ) {
      throw new NativeToolError("identity_changed", 409);
    }
  }

  private async checkProtocol(id: NativeId, command: string, isolated: ProbeIsolation, deadline: number):
    Promise<ProtocolProbeResult | "protocol_check_pending" | "sandbox_unavailable"> {
    if (isolated === "protocol_check_pending") return isolated;
    if (!isolated) return "sandbox_unavailable" as const;
    return withinProbeBudget(this.probeProtocol(id,command),deadline);
  }

  private async probeProtocol(id: NativeId, command: string) {
    const stat = await fs.stat(command).catch(() => undefined);
    if (this.closed) throw new NativeToolError("cancelled",409);
    const key = `${id}:${command}:${stat?.mtimeMs}:${stat?.size}`;
    const cache = this.usesDefaultRunner ? sharedDefaultRunnerProbes : this.probes;
    let probe = cache.get(key);
    if (!probe) {
      const controller = new AbortController();
      probe = (async (): Promise<ProtocolProbeResult> => {
        await privateDirectory(this.options.directory);
        const directory = await fs.mkdtemp(path.join(this.options.directory, "probe-"));
        try {
          const help = await this.runner.run({
            command,
            args: nativeDefaults[id].help,
            directory,
            hosts: [],
            signal: controller.signal,
            timeoutMs: id === "opencode" || id === "gemini-cli" ? 60_000 : 15_000,
          });
          controller.signal.throwIfAborted();
          if (!nativeDefaults[id].flags.every((flag) => help.includes(flag))) return "protocol_incompatible";
          if (id === "codex") {
            // --help and debug prompt-input do not exercise mandatory policy
            // synchronization. Start with synthetic credentials and NO allowed
            // provider hosts, and stop on the first valid startup event. No
            // actual authorization, user source or model call can be used.
            const launch = await nativeLaunch(
              id,
              {
                generation: randomUUID(),
                mode: "api-key",
                apiKey: "betterme-offline-preflight-only",
                model: "synthetic-model",
                endpoint: "https://offline.invalid/v1",
              },
              directory,
            );
            let initialized = false,
              buffer = "";
            try {
              await this.runner.run({
                ...launch,
                command,
                directory,
                hosts: [],
                stdin: "BetterMe synthetic startup check",
                signal: controller.signal,
                timeoutMs: 10_000,
                onOutput: (chunk) => {
                  buffer += chunk;
                  const lines = buffer.split("\n");
                  buffer = lines.pop() ?? "";
                  for (const line of lines) {
                    if (line.trim() && JSON.parse(line).type === "thread.started") {
                      initialized = true;
                      controller.abort();
                    }
                  }
                },
              });
            } catch (error) {
              if (!initialized) throw error;
            }
            if (!initialized) throw new NativeToolError("protocol_incompatible");
          }
          return "passed";
        } catch (error) {
          if (error instanceof NativeToolError && error.code === "timeout") return "protocol_check_timeout";
          return error instanceof NativeToolError &&
            (error.code === "managed_policy_unavailable" || error.code === "runtime_terminated")
            ? error.code
            : "protocol_incompatible";
        } finally {
          await fs.rm(directory, { recursive: true, force: true });
        }
      })();
      if (this.usesDefaultRunner && cache.size >= MAX_SHARED_PROTOCOL_PROBES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) cache.delete(oldestKey);
      }
      cache.set(key, probe);
      // Coalesce in-flight calls and cache successful checks only. A failed
      // process (including a rejected setup/cleanup) must be retried on refresh.
      const current = probe;
      this.activeProbes.set(current,controller);
      const settled = (result?: ProtocolProbeResult) => {
        this.activeProbes.delete(current);
        if (result !== "passed" && cache.get(key) === current) cache.delete(key);
      };
      void current.then(settled, () => settled());
    }
    return probe;
  }

  async capabilities(): Promise<NativeCapability[]> {
    const deadline = Date.now() + PROTOCOL_READ_BUDGET_MS;
    const isolated = await withinProbeBudget(this.runner.isolation(),deadline);
    return Promise.all(
      this.options.registry.list().map(async (runtime) => {
        if (runtime.id === "antigravity" && this.options.antigravity) {
          const acp = await this.options.antigravity.state();
          const installed = acp.installed || (runtime.status === "available" && Boolean(runtime.resolvedCommand));
          if (!installed) {
            return {
              id: runtime.id,
              name: runtime.name,
              available: false,
              supported: false,
              authorized: false,
              authMethods: [],
              code: "not_installed" as const,
              reason: "未找到本机可执行文件；不会自动安装。",
            };
          }
          const activeId = acp.activeProfileId ?? "default";
          const activeProfile = acp.profiles?.find((p) => p.id === activeId);
          const tierName = (acp.tier?.name ?? activeProfile?.tier?.name)?.trim();
          const slotLabel = activeProfile?.label
            ? `${activeProfile.label}${tierName ? ` · ${tierName}` : ""}`
            : tierName || (activeId === "default" ? "默认主账号" : activeId);
          const modelSummary = `${acp.defaultModelId || "gemini-4-neon"} (${acp.defaultEffort || "high"})`;
          if (!acp.authenticated) {
            return {
              id: runtime.id,
              name: runtime.name,
              available: true,
              supported: false,
              authorized: false,
              authMethods: ["browser"] as NativeCapability["authMethods"],
              code: "needs_authorization" as const,
              reason:
                acp.error ||
                "已检测到本机 Antigravity CLI (agy)；点击「使用 Google 账号登录」即可自动打开浏览器完成授权并验证接入。",
            };
          }
          const degradedError = !acp.available && activeProfile?.status === "error";
          return {
            id: runtime.id,
            name: runtime.name,
            available: true,
            supported: !degradedError,
            authorized: true,
            authorizationMode: "native" as const,
            authMethods: ["browser"] as NativeCapability["authMethods"],
            model: modelSummary,
            code: degradedError ? ("needs_verification" as const) : ("ready" as const),
            reason: degradedError
              ? acp.error || "已检测到登录态，但上次 ACP 会话探测未通过；请点击验证 ACP 协议重新核对。"
              : activeProfile?.status === "rate_limited"
                ? `已接入 Antigravity ACP（当前槽位：${slotLabel} 触发 429 限流）；可切换或新建其他隔离副号槽位。`
                : `已接入官方 Antigravity ACP 协议（当前槽位：${slotLabel}）；每轮资料仍需单独授权。`,
          };
        }
        const parsed = NativeId.safeParse(runtime.id);
        const credential = parsed.success ? await this.current(parsed.data, "default") : undefined;
        const base = {
          id: runtime.id,
          name: runtime.name,
          available: runtime.status === "available",
          supported: false,
          authorized: Boolean(credential),
          ...(credential ? { authorizationMode: credential.mode } : {}),
          authMethods: (runtime.id === "codex"
            ? ["device", "api-key"]
            : runtime.id === "claude-code"
              ? ["browser", "api-key"]
              : ["api-key"]) as NativeCapability["authMethods"],
        };
        if (!base.available || !runtime.resolvedCommand) {
          return { ...base, code: "not_installed" as const, reason: "未找到本机可执行文件；不会自动安装。" };
        }
        if (!supportedIds.has(runtime.id)) {
          return {
            ...base,
            authMethods: [],
            code: "adapter_missing" as const,
            reason: "已安装，但尚无经过验证的账号隔离适配。",
          };
        }
        const id = NativeId.parse(runtime.id);
        const protocol = await this.checkProtocol(id, runtime.resolvedCommand,isolated,deadline);
        if (protocol !== "passed") {
          return { ...base, code: protocol, reason: protocolReasons[protocol] };
        }
        if (
          id === (this.pending?.runtime ?? "codex") &&
          (this.pending?.profileId ?? "default") === "default" &&
          this.pending?.public.state === "pending"
        ) {
          return {
            ...base,
            code: "authorization_pending" as const,
            reason: "等待本账号完成官方原生登录；尚未允许读取资料。",
          };
        }
        if (!credential) {
          return {
            ...base,
            code: "needs_authorization" as const,
            reason:
              id === "codex" || id === "claude-code"
                ? "已安装且隔离协议通过；优先为本 BetterMe 账号单独原生登录，也可明确选择 API 通道。"
                : "已安装且隔离协议通过；当前隔离适配支持独立 API 授权，原生交互登录尚未适配；不会复制电脑上的登录。",
          };
        }
        return {
          ...base,
          supported: true,
          code: credential.verifiedAt ? ("ready" as const) : ("needs_verification" as const),
          model: credential.model,
          verifiedAt: credential.verifiedAt,
          reason: credential.verifiedAt
            ? "本账号授权及实际运行协议已验证；每轮资料仍需单独授权。"
            : "本账号授权已保存；尚未验证真实模型调用，不代表供应商连接已成功。",
        };
      }),
    );
  }

  private async buildProviderProfilesState(
    id: NativeId,
    isolated: ProbeIsolation,
    deadline: number,
  ): Promise<NativeProviderProfilesState> {
    const runtime = this.options.registry.get(id);
    const installed = runtime?.status === "available" && Boolean(runtime.resolvedCommand);
    let supported = false;
    let unavailableReason: string | undefined;

    if (!installed || !runtime?.resolvedCommand) {
      unavailableReason = "未找到本机可执行文件；不会自动安装。";
    } else {
      const protocol = await this.checkProtocol(id, runtime.resolvedCommand,isolated,deadline);
      if (protocol === "passed") {
        supported = true;
      } else {
        unavailableReason = protocolReasons[protocol];
      }
    }

    const [models, { manifest }] = await Promise.all([
      // Live model discovery may spawn an extra CLI. Until both checks pass,
      // use only the built-in catalog for installed providers.
      installed && runtime?.resolvedCommand
        ? discoverNativeCliModels(id, supported ? runtime.resolvedCommand : undefined)
        : Promise.resolve(undefined),
      this.readManifest(id),
    ]);
    const profiles: NativeAccountProfile[] = await Promise.all(
      manifest.profiles.map(async (meta: PersistedNativeProfileMeta): Promise<NativeAccountProfile> => {
        const credential = await this.current(id, meta.id);
        const isPending =
          this.pending?.public.state === "pending" &&
          (this.pending.runtime ?? "codex") === id &&
          this.pending.profileId === meta.id;

        let status: NativeAccountProfileStatus;
        if (!installed || !supported) {
          status = "unavailable";
        } else if (isPending) {
          status = "authorization_pending";
        } else if (!credential) {
          status = "needs_authorization";
        } else if (meta.rateLimitedAt) {
          status = "rate_limited";
        } else if (credential.verifiedAt) {
          status = "ready";
        } else {
          status = "needs_verification";
        }

        return {
          id: meta.id,
          providerId: id,
          label: meta.label,
          isDefault: meta.id === "default",
          authorized: Boolean(credential),
          ...(credential ? { authorizationMode: credential.mode } : {}),
          status,
          ...(credential?.model ? { model: credential.model } : {}),
          ...(id==="claude-code"&&credential?.modelProfile&&credential.endpoint==="https://generativelanguage.googleapis.com/v1beta/openai/"?{effortMode:"provider-default" as const}:{}),
          ...(credential?.verifiedAt ? { verifiedAt: credential.verifiedAt } : {}),
          ...(meta.rateLimitedAt ? { rateLimitedAt: meta.rateLimitedAt } : {}),
          ...(meta.lastError ? { lastError: meta.lastError } : {}),
          createdAt: meta.createdAt,
        };
      }),
    );

    return NativeProviderProfilesStateSchema.parse({
      providerId: id,
      installed,
      supported,
      activeProfileId: manifest.activeProfileId,
      profiles,
      ...(unavailableReason ? { unavailableReason } : {}),
      ...(models && models.length > 0 ? { models: [...models] } : {}),
      ...(runtime?.version ? { cliVersion: runtime.version.slice(0, 80) } : {}),
    });
  }

  async listProviderProfiles(): Promise<NativeProviderProfilesState[]> {
    const deadline = Date.now() + PROTOCOL_READ_BUDGET_MS;
    const isolated = await withinProbeBudget(this.runner.isolation(),deadline);
    return Promise.all(
      NATIVE_PROVIDER_IDS.map((id) => this.buildProviderProfilesState(id, isolated,deadline)),
    );
  }

  async providerProfilesState(idValue: string): Promise<NativeProviderProfilesState> {
    const id = NativeId.parse(idValue);
    const deadline = Date.now() + PROTOCOL_READ_BUDGET_MS;
    const isolated = await withinProbeBudget(this.runner.isolation(),deadline);
    return this.buildProviderProfilesState(id, isolated,deadline);
  }

  async createProfile(
    idValue: string,
    label: string,
    lease: NativeLease,
  ): Promise<{ provider: NativeProviderProfilesState; createdProfileId: string }> {
    const id = NativeId.parse(idValue);
    const trimmed = z.string().trim().min(1).max(60).parse(label);
    return this.mutation(async () => {
      await this.assertLease(lease);
      let createdProfileId = "";
      await this.transaction(async () => {
        await this.assertLease(lease);
        const { manifest } = await this.readManifest(id);
        if (manifest.profiles.length >= MAX_PROFILES) {
          throw new NativeToolError("profile_limit_reached", 400);
        }
        createdProfileId = NativeProfileIdSchema.parse(
          `acct_${randomUUID().replace(/-/g, "").slice(0, 8)}`,
        );
        await privateDirectory(path.join(this.options.directory, id, "profiles", createdProfileId));
        manifest.profiles.push({
          id: createdProfileId,
          label: trimmed,
          createdAt: new Date().toISOString(),
        });
        manifest.activeProfileId = createdProfileId;
        await this.writeManifest(id, manifest);
      });
      return {
        provider: await this.providerProfilesState(id),
        createdProfileId,
      };
    });
  }

  async selectProfile(
    idValue: string,
    profileIdValue: string,
    lease: NativeLease,
  ): Promise<{ provider: NativeProviderProfilesState }> {
    const id = NativeId.parse(idValue);
    const profileId = this.parseProfileId(profileIdValue);
    return this.mutation(async () => {
      await this.assertLease(lease);
      await this.transaction(async () => {
        await this.assertLease(lease);
        const { manifest } = await this.readManifest(id);
        if (!manifest.profiles.some((p) => p.id === profileId)) {
          throw new NativeToolError("profile_not_found", 404);
        }
        manifest.activeProfileId = profileId;
        await this.writeManifest(id, manifest);
      });
      return { provider: await this.providerProfilesState(id) };
    });
  }

  async deleteProfile(
    idValue: string,
    profileIdValue: string,
    lease: NativeLease,
  ): Promise<{ provider: NativeProviderProfilesState }> {
    const id = NativeId.parse(idValue);
    if (profileIdValue.trim() === "default") {
      throw new NativeToolError("cannot_delete_default_profile", 400);
    }
    const profileId = this.parseProfileId(profileIdValue);
    if (profileId === "default") {
      throw new NativeToolError("cannot_delete_default_profile", 400);
    }
    await this.assertLease(lease);
    const slotKey = formatNativeRuntimeSlot(id, profileId);
    return this.mutation(async () => {
      const { manifest } = await this.readManifest(id);
      if (!manifest.profiles.some((p) => p.id === profileId)) {
        throw new NativeToolError("profile_not_found", 404);
      }
      await this.revokeWork(slotKey);
      await this.transaction(async () => {
        await this.assertLease(lease);
        this.generation.set(slotKey, randomUUID());
        for (const name of ["connection.json", "auth.json"]) {
          const file = this.filename(id, name, profileId);
          await readPrivateJson(file);
          await fs.unlink(file).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
        }
        await fs
          .rm(path.join(this.options.directory, id, "profiles", profileId), {
            recursive: true,
            force: true,
          })
          .catch(() => undefined);
        const latest = (await this.readManifest(id)).manifest;
        latest.profiles = latest.profiles.filter((p) => p.id !== profileId);
        if (latest.activeProfileId === profileId) {
          latest.activeProfileId = "default";
        }
        await this.writeManifest(id, latest);
      });
      return { provider: await this.providerProfilesState(id) };
    });
  }

  private async usable(id: NativeId): Promise<string> {
    const capability = (await this.capabilities()).find((item) => item.id === id);
    if (
      !capability ||
      [
        "not_installed",
        "adapter_missing",
        "sandbox_unavailable",
        "protocol_incompatible",
        "protocol_check_pending",
        "protocol_check_timeout",
        "managed_policy_unavailable",
        "runtime_terminated",
      ].includes(capability.code)
    ) {
      throw new NativeToolError(capability?.code ?? "not_installed");
    }
    return this.options.registry.get(id)!.resolvedCommand!;
  }

  async authorizeApi(
    idValue: string,
    body: unknown,
    lease: NativeLease,
    explicitProfileId?: string,
  ): Promise<void> {
    const input = ApiAuthorization.parse(body);
    const { id, profileId, slotKey } = this.resolveIdAndProfile(
      idValue,
      input.profileId ?? explicitProfileId,
    );
    return this.mutation(async () => {
      await this.usable(id);
      await this.assertLease(lease);
      await this.assertProfileExists(id, profileId);
      const reference=input.mode==="saved-model-profile"?{id:input.modelProfileId,revision:input.expectedRevision}:undefined;
      // Resolve the compatibility and owner binding before touching prior work.
      if(reference)await this.savedProfile(id,reference);
      await this.revokeWork(slotKey);
      await this.transaction(async () => {
        await this.assertLease(lease);
        const credential: NativeCredential = input.mode==="saved-model-profile" ? await (async()=>{
          const {metadata,target,vault}=await this.savedProfile(id,reference!);
          const config=await vault.resolvePinned(reference!).catch(error=>{if(error instanceof ModelProfileError)throw new NativeToolError(error.code,error.status);throw error;});
          if(config.apiKey.trim().length<8)throw new NativeToolError("model_profile_key_required",422);
          await this.assertLease(lease);
          return {generation:randomUUID(),mode:"api-key",model:metadata.model,endpoint:target.endpoint,modelProfile:reference};
        })() : {
          generation: randomUUID(),
          mode: "api-key",
          model: input.model,
          apiKey: input.apiKey,
          ...(input.endpoint ? { endpoint: input.endpoint } : {}),
        };
        this.generation.set(slotKey, credential.generation);
        await writePrivateJson(this.filename(id, "connection.json", profileId), credential);
      });
    });
  }

  async disconnect(idValue: string, lease: NativeLease, explicitProfileId?: string): Promise<void> {
    const { id, profileId, slotKey } = this.resolveIdAndProfile(idValue, explicitProfileId);
    await this.assertLease(lease);
    return this.mutation(async () => {
      await this.assertProfileExists(id, profileId);
      await this.revokeWork(slotKey);
      await this.transaction(async () => {
        await this.assertLease(lease);
        this.generation.set(slotKey, randomUUID());
        // Only this feature's two explicit files, never an owner or legacy root.
        for (const name of ["connection.json", "auth.json"]) {
          const file = this.filename(id, name, profileId);
          await readPrivateJson(file);
          await fs.unlink(file).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
        }
      });
    });
  }

  async startDeviceLogin(lease: NativeLease, explicitProfileId?: string): Promise<NativeLogin> {
    const profileId = this.parseProfileId(explicitProfileId);
    const slotKey = formatNativeRuntimeSlot("codex", profileId);
    return this.mutation(async () => {
      const command = await this.usable("codex");
      await this.assertLease(lease);
      await this.assertProfileExists("codex", profileId);
      if (this.pending?.public.state === "pending") {
        if (
          this.pending.lease.session !== lease.session ||
          (this.pending.runtime && this.pending.runtime !== "codex") ||
          this.pending.profileId !== profileId
        ) {
          throw new NativeToolError("authorization_in_progress", 409);
        }
        return this.loginStatus(lease);
      }
      await this.revokeWork(slotKey);
      await privateDirectory(this.options.directory);
      const directory = await fs.mkdtemp(path.join(this.options.directory, "device-"));
      try {
        await this.assertLease(lease);
      } catch (error) {
        await fs.rm(directory, { recursive: true, force: true });
        throw error;
      }
      const generation = randomUUID();
      this.generation.set(slotKey, generation);
      const controller = new AbortController();
      const pending: Pending = {
        lease,
        generation,
        controller,
        runtime: "codex",
        profileId,
        slotKey,
        public: {
          state: "pending",
          runtimeId: "codex",
          expiresAt: Date.now() + 10 * 60_000,
          ...(profileId !== "default" ? { profileId } : {}),
        },
        done: Promise.resolve(),
      };
      this.pending = pending;
      let capture = "";
      pending.done = (async () => {
        try {
          await this.runner.run({
            command,
            args: ["-c", 'cli_auth_credentials_store="file"', "login", "--device-auth"],
            directory,
            hosts: ["auth.openai.com", "chatgpt.com", "api.openai.com"],
            codexManagedPreferences: true,
            signal: controller.signal,
            timeoutMs: 10 * 60_000,
            onControlOutput: (chunk) => {
              // CLI ANSI control sequences, not user-authored text.
              // eslint-disable-next-line no-control-regex
              capture = (capture + chunk).replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").slice(-16_000);
              const url = capture.match(/https:\/\/auth\.openai\.com\/(?:codex\/)?device\b/)?.[0];
              const code = capture.match(/\b[A-Z0-9]{4,6}-[A-Z0-9]{4,6}\b/)?.[0];
              if (url && code) {
                pending.public.verificationUrl = url;
                pending.public.userCode = code;
              }
            },
          });
          const auth = await readPrivateJson(path.join(directory, "codex", "auth.json"));
          const authMode = auth && typeof auth === "object" && "auth_mode" in auth ? auth.auth_mode : undefined;
          const validAuthMode =
            authMode === undefined || authMode === "chatgpt" || authMode === "chatgpt_auth_tokens";
          if (
            !auth ||
            typeof auth !== "object" ||
            !validAuthMode ||
            !("tokens" in auth) ||
            !auth.tokens ||
            typeof auth.tokens !== "object" ||
            !("access_token" in auth.tokens) ||
            typeof auth.tokens.access_token !== "string" ||
            !auth.tokens.access_token.trim()
          ) {
            throw new NativeToolError("authorization_failed");
          }
          await this.transaction(async () => {
            await this.assertLease(lease);
            if (controller.signal.aborted || this.generation.get(slotKey) !== generation) {
              throw new NativeToolError("authorization_cancelled", 409);
            }
            await writePrivateJson(this.filename("codex", "auth.json", profileId), auth);
            await writePrivateJson(this.filename("codex", "connection.json", profileId), {
              generation,
              mode: "native",
            });
            pending.public = {
              state: "complete",
              runtimeId: "codex",
              ...(profileId !== "default" ? { profileId } : {}),
            };
          });
        } catch (error) {
          pending.public = {
            state: "failed",
            runtimeId: "codex",
            errorCode: safeLoginErrorCode(error),
            ...(profileId !== "default" ? { profileId } : {}),
          };
          if (this.generation.get(slotKey) === generation) {
            const previous = await this.current("codex", profileId).catch(() => undefined);
            if (previous) this.generation.set(slotKey, previous.generation);
          }
        } finally {
          capture = "";
          await fs.rm(directory, { recursive: true, force: true });
        }
      })();
      // Login output is never a log/event/record. The code is delivered only to
      // the exact authenticated session that started this short-lived flow.
      return this.loginStatus(lease);
    });
  }

  async loginStatus(lease: NativeLease): Promise<NativeLogin> {
    await this.assertLease(lease);
    if (!this.pending || this.pending.lease.session !== lease.session) return { state: "failed" };
    return { ...this.pending.public };
  }

  async startClaudeLogin(lease: NativeLease, explicitProfileId?: string): Promise<NativeLogin> {
    const profileId = this.parseProfileId(explicitProfileId);
    const slotKey = formatNativeRuntimeSlot("claude-code", profileId);
    return this.mutation(async () => {
      const id = "claude-code",
        command = await this.usable(id);
      await this.assertLease(lease);
      await this.assertProfileExists(id, profileId);
      if (this.pending?.public.state === "pending") {
        if (
          this.pending.lease.session !== lease.session ||
          this.pending.runtime !== id ||
          this.pending.profileId !== profileId
        ) {
          throw new NativeToolError("authorization_in_progress", 409);
        }
        return this.loginStatus(lease);
      }
      await this.revokeWork(slotKey);
      await privateDirectory(this.options.directory);
      const directory = await fs.mkdtemp(path.join(this.options.directory, "claude-login-"));
      const generation = randomUUID();
      this.generation.set(slotKey, generation);
      const pending: Pending = {
        lease,
        generation,
        runtime: id,
        profileId,
        slotKey,
        controller: new AbortController(),
        public: {
          state: "pending",
          runtimeId: id,
          acceptsCode: true,
          expiresAt: Date.now() + 10 * 60_000,
          ...(profileId !== "default" ? { profileId } : {}),
        },
        done: Promise.resolve(),
      };
      this.pending = pending;
      let capture = "";
      pending.done = (async () => {
        try {
          await this.runner.run({
            command,
            args: ["auth", "login", "--claudeai"],
            directory,
            hosts: ["claude.ai", "claude.com", "platform.claude.com", "api.anthropic.com"],
            environment: { BROWSER: "/usr/bin/false" },
            loopbackLoginListener: true,
            timeoutMs: 10 * 60_000,
            signal: pending.controller.signal,
            onStdinReady: (write) => {
              pending.write = write;
            },
            onControlOutput: (chunk) => {
              // eslint-disable-next-line no-control-regex
              capture = (capture + chunk).replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").slice(-16_000);
              const raw = capture.match(
                /https:\/\/(?:claude\.ai\/oauth|claude\.com\/cai\/oauth)\/authorize\?[^\s<>]+/,
              )?.[0];
              if (!raw) return;
              const url = new URL(raw);
              if (
                url.searchParams.get("response_type") !== "code" ||
                url.searchParams.get("code_challenge_method") !== "S256" ||
                !url.searchParams.get("state") ||
                url.searchParams.get("redirect_uri") !== "https://platform.claude.com/oauth/code/callback"
              ) {
                return;
              }
              pending.state = url.searchParams.get("state")!;
              pending.public.verificationUrl = url.href;
            },
          });
          const auth = ClaudeNativeAuth.parse(
            await readPrivateJson(path.join(directory, "claude", ".credentials.json")),
          );
          await this.transaction(async () => {
            await this.assertLease(lease);
            if (pending.controller.signal.aborted || this.generation.get(slotKey) !== generation) {
              throw new NativeToolError("authorization_cancelled", 409);
            }
            await writePrivateJson(this.filename(id, "auth.json", profileId), auth);
            await writePrivateJson(this.filename(id, "connection.json", profileId), {
              generation,
              mode: "native",
            });
            pending.public = {
              state: "complete",
              runtimeId: id,
              ...(profileId !== "default" ? { profileId } : {}),
            };
          });
        } catch (error) {
          pending.public = {
            state: "failed",
            runtimeId: id,
            errorCode: safeLoginErrorCode(error),
            ...(profileId !== "default" ? { profileId } : {}),
          };
          if (this.generation.get(slotKey) === generation) {
            const previous = await this.current(id, profileId).catch(() => undefined);
            if (previous) this.generation.set(slotKey, previous.generation);
          }
        } finally {
          capture = "";
          pending.write = undefined;
          pending.state = undefined;
          await fs.rm(directory, { recursive: true, force: true });
        }
      })();
      return this.loginStatus(lease);
    });
  }

  async submitClaudeCode(value: unknown, lease: NativeLease, explicitProfileId?: string) {
    const parsed = ClaudeAuthorizationCode.parse(value);
    const { code } = parsed;
    const requestedProfile =
      parsed.profileId !== undefined || explicitProfileId !== undefined
        ? this.parseProfileId(parsed.profileId ?? explicitProfileId)
        : undefined;
    await this.assertLease(lease);
    const pending = this.pending;
    if (
      !pending ||
      pending.runtime !== "claude-code" ||
      pending.lease.session !== lease.session ||
      pending.public.state !== "pending" ||
      (requestedProfile !== undefined && pending.profileId !== requestedProfile) ||
      !pending.write ||
      !pending.state ||
      code.split("#")[1] !== pending.state
    ) {
      throw new NativeToolError("authorization_code_invalid", 409);
    }
    pending.write(`${code}\n`);
  }

  async cancelDeviceLogin(lease: NativeLease): Promise<void> {
    return this.mutation(async () => {
      await this.assertLease(lease);
      const pending = this.pending;
      if (!pending || pending.lease.session !== lease.session) return;
      pending.controller.abort();
      await pending.done;
      if (this.pending === pending) this.pending = undefined;
    });
  }

  watchTurn(id: string, runtime: string, lease: NativeLease, cancel: () => Promise<unknown>): () => void {
    if (this.revokedSessions.has(lease.session)) throw new NativeToolError("identity_changed", 409);
    const parsed = parseNativeRuntimeSlot(runtime);
    const canonicalRuntime = parsed ? formatNativeRuntimeSlot(parsed.providerId, parsed.profileId) : runtime;
    const key = `${lease.session}:${id}`;
    // An idempotent delivery retry must not replace/remove the watcher of the
    // still-running original turn when its own onSettled fires immediately.
    if (this.turns.has(key)) return () => undefined;
    const timer = setTimeout(() => this.turns.delete(key), 24 * 60 * 60_000);
    timer.unref();
    this.turns.set(key, { session: lease.session, runtime: canonicalRuntime, cancel, timer });
    return () => {
      if (this.turns.get(key)?.timer === timer) {
        clearTimeout(timer);
        this.turns.delete(key);
      }
    };
  }

  async invalidateSession(session: string): Promise<void> {
    this.revokedSessions.add(session);
    await this.options.localTools?.invalidateSession(session).catch(()=>undefined);
    this.options.antigravity?.invalidateSession(session);
    for (const controller of this.sessionProcesses.get(session) ?? []) controller.abort();
    if (this.pending?.lease.session === session) {
      this.pending.controller.abort();
      await this.pending.done;
    }
    for (const [key, turn] of this.turns) {
      if (turn.session === session) {
        clearTimeout(turn.timer);
        this.turns.delete(key);
        await turn.cancel().catch(() => undefined);
      }
    }
    await this.queue;
    await this.changes;
  }

  private async revokeWork(slotKey: string): Promise<void> {
    this.generation.set(slotKey, randomUUID());
    if (this.pending?.slotKey === slotKey && this.pending?.public.state === "pending") {
      this.pending.controller.abort();
      await this.pending.done;
    }
    for (const controller of this.active.get(slotKey) ?? []) controller.abort();
    for (const [key, turn] of this.turns) {
      if (turn.runtime === slotKey) {
        clearTimeout(turn.timer);
        this.turns.delete(key);
        await turn.cancel().catch(() => undefined);
      }
    }
  }

  private parseAntigravitySlot(
    idValue: string,
  ): { isAntigravity: true; profileId?: string } | { isAntigravity: false } {
    if (idValue === "antigravity") return { isAntigravity: true };
    if (idValue.startsWith("antigravity@")) {
      const rawSlot = idValue.slice("antigravity@".length).trim();
      return { isAntigravity: true, profileId: rawSlot && rawSlot !== "default" ? rawSlot : undefined };
    }
    return { isAntigravity: false };
  }

  private mapAntigravityError(error: unknown): never {
    if (error instanceof AntigravityAcpError) {
      if (error.kind === "auth" || error.code === "antigravity_auth_required") {
        throw new NativeToolError("authorization_required", 403);
      }
      if (error.code === "antigravity_not_installed") {
        throw new NativeToolError("not_installed", 422);
      }
      if (error.kind === "limit" || error.status === 429) {
        throw new NativeToolError("rate_limited", 429);
      }
      throw new NativeToolError(error.code, error.status);
    }
    throw error;
  }

  async reasoner(
    idValue: string,
    lease: NativeLease,
    options?: { model?: string; effort?: AntigravityEffortLevel },
  ): Promise<
    (
      prompt: string,
      signal: AbortSignal,
      onUsage?: (usage: ProviderTokenUsage) => void,
      onReceipt?: (receipt: NativeDispatchReceipt) => void,
      onEffortApplied?: ReportAppliedEffort,
      onReplyDelta?: (delta: string) => void,
    ) => Promise<string>
  > {
    const agySlot = this.parseAntigravitySlot(idValue);
    if (agySlot.isAntigravity && this.options.antigravity) {
      const acp = this.options.antigravity;
      const overrideModel =
        options?.model !== undefined ? NativeRuntimeModelSchema.parse(options.model) : undefined;
      const effort =
        options?.effort !== undefined ? AntigravityEffortLevelSchema.parse(options.effort) : undefined;
      await this.assertLease(lease);
      const initialPin = await this.authorizationFingerprint(idValue, lease);
      const state = await acp.state(undefined, agySlot.profileId).catch((error) => this.mapAntigravityError(error));
      if (!state.installed) throw new NativeToolError("not_installed", 422);
      if (!state.authenticated) throw new NativeToolError("authorization_required", 403);
      const model = overrideModel ?? (state.defaultModelId || "gemini-4-neon");
      return async (prompt, signal, onUsage, onReceipt, onEffortApplied, onReplyDelta) => {
        signal.throwIfAborted();
        await this.assertLease(lease);
        if (!prompt.trim() || Buffer.byteLength(prompt) > 1_000_000) throw new NativeToolError("prompt_limit");
        if ((await this.authorizationFingerprint(idValue, lease)) !== initialPin) {
          throw new NativeToolError("authorization_changed", 409);
        }
        const controller=new AbortController();
        const observedSignal=AbortSignal.any([signal,controller.signal]);
        const check=async()=>{
          observedSignal.throwIfAborted();
          await this.assertLease(lease);
          if((await this.authorizationFingerprint(idValue,lease))!==initialPin)throw new NativeToolError("authorization_changed",409);
          observedSignal.throwIfAborted();
        };
        // ACP's scoped session already filters assistant-only/resource/tool
        // updates. The outer native-slot observer additionally checks the lease
        // and the authorization generation for every actual accepted delta.
        const observation=onReplyDelta?new NativeReplyObservation({check,signal:observedSignal,secrets:[],emit:onReplyDelta,abort:error=>controller.abort(error)}):undefined;
        let accepted="";
        try {
          const result = await acp.runTaskPrompt(
            {
              ...(agySlot.profileId ? { profileId: agySlot.profileId } : {}),
              prompt,
              model,
              ...(effort!==undefined?{effort}:{}),
              permissionMode: "plan",
              signal:observedSignal,
              onEffortApplied,
              allowProvisionalReply:Boolean(observation),
              onReplyDelta:observation?delta=>{accepted+=delta;observation.observe(accepted);}:undefined,
            },
            lease.session,
          );
          await observation?.flush();
          await check();
          if (result.usage) {
            onUsage?.({
              inputTokens: result.usage.inputTokens,
              outputTokens: result.usage.outputTokens,
              ...(result.usage.cachedReadTokens !== undefined
                ? { cachedInputTokens: result.usage.cachedReadTokens }
                : {}),
            });
          }
          onReceipt?.({
            dispatchId: randomUUID(),
            mode: "one-shot-isolated",
            providerSessionObserved: true,
          });
          return result.text;
        } catch (error) {
          observation?.stop();
          return this.mapAntigravityError(observation?.error??error);
        }
      };
    }
    const slot = parseNativeRuntimeSlot(idValue);
    if (!slot) throw new NativeToolError("runtime_identity_isolation_required", 403);
    const id = NativeId.parse(slot.providerId);
    const profileId = slot.profileId;
    const slotKey = formatNativeRuntimeSlot(id, profileId);
    const overrideModel =
      options?.model !== undefined ? NativeRuntimeModelSchema.parse(options.model) : undefined;
    const effort =
      options?.effort !== undefined ? AntigravityEffortLevelSchema.parse(options.effort) : undefined;
    const command = await this.usable(id);
    await this.assertLease(lease);
    await this.assertProfileExists(id, profileId);
    const initial = await this.current(id, profileId);
    if (!initial) throw new NativeToolError("authorization_required", 403);
    if(initial.modelProfile&&overrideModel&&overrideModel!==initial.model)throw new NativeToolError("model_profile_binding_mismatch",403);
    if(effort!==undefined&&id==="claude-code"&&initial.modelProfile&&initial.endpoint==="https://generativelanguage.googleapis.com/v1beta/openai/")throw new NativeToolError("native_cli_claude_effort_unsupported",422);
    if (!this.generation.has(slotKey)) this.generation.set(slotKey, initial.generation);
    if (this.generation.get(slotKey) !== initial.generation) {
      throw new NativeToolError("authorization_changed", 409);
    }
    return (prompt, signal, onUsage, onReceipt, onEffortApplied, onReplyDelta) => {
      if (signal.aborted) return Promise.reject(signal.reason);
      const previous = this.execution.get(slotKey) ?? Promise.resolve();
      let waiting = true;
      const next = previous.catch(() => undefined).then(async () => {
        waiting = false;
        signal.throwIfAborted();
        const result = await this.execute(id, profileId, slotKey, command, initial.generation, prompt, signal, lease, {
          overrideModel,
          effort,
        }, onEffortApplied, onReplyDelta);
        if (result.usage) onUsage?.(result.usage);
        onReceipt?.(result.receipt);
        return result.text;
      });
      this.execution.set(slotKey, next);
      void next
        .finally(() => {
          if (this.execution.get(slotKey) === next) this.execution.delete(slotKey);
        })
        .catch(() => undefined);
      // A canceled waiter settles promptly without removing its position from
      // the serialization chain. The next runnable dispatch still waits for
      // the earlier process to finish cleanup; an executing caller settles
      // only after its own process and temporary directory have been closed.
      return new Promise<string>((resolve, reject) => {
        const abort = () => {
          if (waiting) reject(signal.reason);
        };
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
        void next.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
      });
    };
  }

  /** Opaque consent-generation pin. Never export credentials or ambient auth. */
  async authorizationFingerprint(idValue: string, lease: NativeLease): Promise<string> {
    await this.changes;
    await this.assertLease(lease);
    const agySlot = this.parseAntigravitySlot(idValue);
    if (agySlot.isAntigravity && this.options.antigravity) {
      try {
        return await this.options.antigravity.authorizationFingerprint(agySlot.profileId);
      } catch (error) {
        return this.mapAntigravityError(error);
      }
    }
    const slot = parseNativeRuntimeSlot(idValue);
    if (!slot) {
      NativeId.parse(idValue);
      throw new NativeToolError("runtime_identity_isolation_required", 403);
    }
    const id = NativeId.parse(slot.providerId);
    const profileId = slot.profileId;
    const slotKey = formatNativeRuntimeSlot(id, profileId);
    await this.assertProfileExists(id, profileId);
    const credential = await this.current(id, profileId);
    if (!credential) throw new NativeToolError("authorization_required", 403);
    if (this.generation.has(slotKey) && this.generation.get(slotKey) !== credential.generation) {
      throw new NativeToolError("authorization_changed", 409);
    }
    return createHash("sha256")
      .update(
        JSON.stringify([
          slotKey,
          credential.generation,
          credential.mode,
          credential.model,
          credential.endpoint,
          credential.modelProfile,
        ]),
      )
      .digest("hex");
  }

  private async updateProfileRateLimitState(
    id: NativeId,
    profileId: NativeProfileId,
    limited: { rateLimitedAt: string; lastError: string } | null,
  ): Promise<void> {
    const { persisted, manifest } = await this.readManifest(id);
    if (!persisted && limited === null) return;
    const entry = manifest.profiles.find((p) => p.id === profileId);
    if (!entry) return;
    if (limited) {
      entry.rateLimitedAt = limited.rateLimitedAt;
      entry.lastError = limited.lastError.slice(0, 500);
      await this.writeManifest(id, manifest);
    } else if (entry.rateLimitedAt !== undefined || entry.lastError !== undefined) {
      delete entry.rateLimitedAt;
      delete entry.lastError;
      await this.writeManifest(id, manifest);
    }
  }

  private async execute(
    id: NativeId,
    profileId: NativeProfileId,
    slotKey: string,
    command: string,
    generation: string,
    prompt: string,
    signal: AbortSignal,
    lease: NativeLease,
    launchOptions?: { overrideModel?: string; effort?: AntigravityEffortLevel },
    onEffortApplied?: ReportAppliedEffort,
    onReplyDelta?: (delta: string) => void,
  ): Promise<{ text: string; usage?: ProviderTokenUsage; receipt: NativeDispatchReceipt }> {
    signal.throwIfAborted();
    await this.assertLease(lease);
    const credential = await this.current(id, profileId);
    if (!credential || credential.generation !== generation || this.generation.get(slotKey) !== generation) {
      throw new NativeToolError("authorization_changed", 409);
    }
    if (!prompt.trim() || Buffer.byteLength(prompt) > 1_000_000) throw new NativeToolError("prompt_limit");
    await privateDirectory(this.options.directory);
    const directory = await fs.mkdtemp(path.join(this.options.directory, "run-"));
    const controller = new AbortController(),
      combined = AbortSignal.any([signal, controller.signal]);
    const active = this.active.get(slotKey) ?? new Set<AbortController>();
    active.add(controller);
    this.active.set(slotKey, active);
    const processes = this.sessionProcesses.get(lease.session) ?? new Set<AbortController>();
    processes.add(controller);
    this.sessionProcesses.set(lease.session, processes);
    const secrets = credential.apiKey ? [credential.apiKey] : [];
    try {
      await fs.mkdir(path.join(directory, "codex"), { mode: 0o700 });
      if (credential.mode === "native") {
        const auth = await readPrivateJson(this.filename(id, "auth.json", profileId));
        if (!auth) throw new NativeToolError("authorization_required", 403);
        const tokens =
          id === "claude-code"
            ? ClaudeNativeAuth.parse(auth).claudeAiOauth
            : ((auth as { tokens?: Record<string, unknown> }).tokens ?? {});
        for (const value of Object.values(tokens)) {
          if (typeof value === "string" && value.length > 16) secrets.push(value);
        }
        await writePrivateJson(
          path.join(
            directory,
            id === "claude-code" ? "claude" : "codex",
            id === "claude-code" ? ".credentials.json" : "auth.json",
          ),
          auth,
        );
      }
      let launchCredential=credential;
      if(credential.modelProfile){
        if(launchOptions?.overrideModel&&launchOptions.overrideModel!==credential.model)throw new NativeToolError("model_profile_binding_mismatch",403);
        const {vault}=await this.savedProfile(id,credential.modelProfile);
        const config=await vault.resolvePinned(credential.modelProfile).catch(error=>{if(error instanceof ModelProfileError)throw new NativeToolError(error.code,error.status);throw error;});
        if(config.apiKey.trim().length<8)throw new NativeToolError("model_profile_key_required",422);
        secrets.push(config.apiKey);
        launchCredential={...credential,apiKey:config.apiKey};
      }
      const resolvedLaunch=await nativeLaunch(id, launchCredential, directory, {...launchOptions,officialCodexPublicRelay:!!credential.modelProfile,officialClaudePublicRelay:!!credential.modelProfile});
      if(resolvedLaunch.claudeRelay)secrets.push(resolvedLaunch.claudeRelay.nonce);
      if(resolvedLaunch.codexRelay)secrets.push(resolvedLaunch.codexRelay.nonce);
      const { requestEffort, ...launch } = resolvedLaunch;
      const relay=resolvedLaunch.codexRelay??resolvedLaunch.claudeRelay;
      // Only the explicit, owner-pinned Messages endpoints can opt into
      // Claude's exact assistant stream. Other API endpoints and OAuth
      // still wait for the checked terminal result and refreshed tokens.
      const claudeModel=id==="claude-code"&&credential.modelProfile&&
          (credential.endpoint==="https://api.deepseek.com/anthropic"||credential.endpoint==="https://api.anthropic.com")
        ? credential.model : undefined;
      const incremental=credential.mode==="api-key"&&(id!=="claude-code"||!!relay||!!claudeModel);
      const timeline=new NativeDispatchClock(!onReplyDelta?"not_requested":incremental?"accepted_fragments":"terminal_only");
      const emitReply=(delta:string)=>{timeline.hostReplyReleased();onReplyDelta?.(delta);};
      combined.throwIfAborted();
      await this.assertLease(lease);
      if (this.generation.get(slotKey) !== generation || credential.modelProfile && (await this.current(id,profileId))?.generation!==generation) {
        throw new NativeToolError("authorization_changed", 409);
      }
      combined.throwIfAborted();
      const dispatchId = randomUUID();
      let effortReported = false;
      const reportStartedEffort = () => {
        if (requestEffort && !effortReported && decoder.dispatchStarted && (!resolvedLaunch.claudeRelay||resolvedLaunch.claudeRelay.reportedModel===resolvedLaunch.claudeRelay.model)) {
          effortReported = true;
          onEffortApplied?.(requestEffort);
        }
      };
      const checkObservation = async () => {
        combined.throwIfAborted();
        await this.assertLease(lease);
        if (this.generation.get(slotKey) !== generation
          || credential.modelProfile && (await this.current(id, profileId))?.generation !== generation)
          throw new NativeToolError("authorization_changed", 409);
        combined.throwIfAborted();
        await this.assertLease(lease);
        if (this.generation.get(slotKey) !== generation) throw new NativeToolError("authorization_changed", 409);
        combined.throwIfAborted();
      };
      const observation = onReplyDelta && incremental
        ? new NativeReplyObservation({ check: checkObservation, signal: combined, secrets,
          emit: emitReply, abort: error => controller.abort(error) }) : undefined;
      const decoder = new NativeOutput(id,{
        onAcceptedFrame:progress=>timeline.observeFrame(progress),
        ...(observation&&claudeModel?{claudePreview:{model:claudeModel,onText:text=>observation.append(text,true)}}:{}),
      });
      const unwatch=relay&&observation?watchRelayText(relay,text=>{
        timeline.observeFrame("provider_stream_started");
        timeline.observeFrame("text_frame");
        observation.append(text,decoder.dispatchStarted);
      }):undefined;
      try {
        timeline.start();
        await this.runner.run({
          command,
          ...launch,
          directory,
          stdin: prompt,
          signal: combined,
          // All supported CLI adapters have bounded local silence, independent of the hard deadline.
          // Only accepted decoder progress resets this window; remote failure is not inferred.
          noProgressTimeoutMs: 60_000,
          ...(id === "codex" || id === "opencode"
            ? {
                firstProgressTimeoutMs: 105_000,
                hasContentProgress: () =>
                  decoder.observedProgress !== "none" &&
                  decoder.observedProgress !== "session_initialized" &&
                  decoder.observedProgress !== "step_started",
              }
            : {}),
          progressVersion: () => decoder.progressVersion,
          onOutput: (chunk) => {
            try {
              decoder.feed(chunk);
              reportStartedEffort();
              if (relay) observation?.append("",decoder.dispatchStarted);
              else if (!claudeModel) observation?.observe(decoder.acceptedReply);
            } catch (error) {
              observation?.stop();
              throw error;
            }
          },
        });
        timeline.runnerReturned();
      } catch (runError) {
        observation?.stop();
        if (observation?.error) throw observation.error;
        if(runError instanceof NativeToolError&&(runError.code==="timeout"||runError.code==="cancelled"))recordNativeFailure(runError,id,runError.code,decoder.observedProgress);
        // The relay makes exactly one upstream request; CLI retries are denied locally.
        // Preserve an observed upstream status, never replace a cancellation or local timeout.
        const upstreamStatus=resolvedLaunch.claudeRelay?.upstreamStatus;
        const relayFailure=resolvedLaunch.claudeRelay?.failureCode;
        const canMap=runError instanceof NativeToolError&&!["timeout","cancelled","native_tools_denied"].includes(runError.code);
        const failure=canMap&&upstreamStatus!==undefined
          ?new NativeToolError(upstreamStatus===429?"rate_limited":"model_provider_"+upstreamStatus,upstreamStatus)
          :canMap&&relayFailure?new NativeToolError("native_cli_claude_relay_"+relayFailure,502):runError;
        if(failure!==runError&&failure instanceof NativeToolError)preserveNativeProtocolIssueReceipt(runError,failure);
        if (failure instanceof NativeToolError && failure.code === "rate_limited") {
          await this.transaction(() =>
            this.updateProfileRateLimitState(id, profileId, {
              rateLimitedAt: new Date().toISOString(),
              lastError: "当前账号触发供应商速率限制（429），可切换其他账号槽位。",
            }),
          ).catch(() => undefined);
        }
        throw failure;
      } finally {
        unwatch?.();
      }
      let answer: string;
      try {
        answer = decoder.finish();
        if(resolvedLaunch.codexRelay&&!consumeCodexRelayAnswer(resolvedLaunch.codexRelay,answer))
          throw new NativeToolError("native_cli_codex_relay_unverified",502);
        if(resolvedLaunch.claudeRelay&&resolvedLaunch.claudeRelay.reportedModel!==resolvedLaunch.claudeRelay.model)
          throw new NativeToolError("native_cli_claude_relay_unverified",502);
        reportStartedEffort();
        observation?.observe(answer,true);
        await observation?.flush();
      } catch (error) {
        observation?.stop();
        throw error;
      }
      const refreshed =
        credential.mode === "native"
          ? await readPrivateJson(
              path.join(
                directory,
                id === "claude-code" ? "claude" : "codex",
                id === "claude-code" ? ".credentials.json" : "auth.json",
              ),
            )
          : undefined;
      const tokens =
        id === "claude-code" && refreshed
          ? ClaudeNativeAuth.parse(refreshed).claudeAiOauth
          : ((refreshed as { tokens?: Record<string, unknown> } | undefined)?.tokens ?? {});
      for (const value of Object.values(tokens)) {
        if (typeof value === "string" && value.length > 16) secrets.push(value);
      }
      assertNativeReplySafe(answer, secrets);
      await this.transaction(async () => {
        combined.throwIfAborted();
        await this.assertLease(lease);
        const current = await this.current(id, profileId);
        if (current?.generation !== generation || this.generation.get(slotKey) !== generation) {
          throw new NativeToolError("authorization_changed", 409);
        }
        if (credential.mode === "native") {
          if (refreshed) await writePrivateJson(this.filename(id, "auth.json", profileId), refreshed);
        }
        await writePrivateJson(this.filename(id, "connection.json", profileId), {
          ...credential,
          verifiedAt: new Date().toISOString(),
        });
        await this.updateProfileRateLimitState(id, profileId, null);
      });
      if (onReplyDelta && !observation) {
        await checkObservation();
        emitReply(answer);
      }
      const receipt:NativeDispatchReceipt={dispatchId,mode:"one-shot-isolated",providerSessionObserved:decoder.providerSessionObserved,timeline:timeline.snapshot(),...(resolvedLaunch.codexRelay?{adapter:"codex-public-responses-relay-v1" as const,providerModelVerified:true as const}:resolvedLaunch.claudeRelay?{adapter:resolvedLaunch.claudeRelay.provider==="openai-responses"?"claude-openai-responses-relay-v1" as const:"claude-google-native-relay-v1" as const,providerModelVerified:true as const}:{})};
      recordCompletedNativeDispatch(receipt,resolvedLaunch);
      return {text:answer,usage:resolvedLaunch.claudeRelay?.usage??decoder.usage,receipt};
    } finally {
      active.delete(controller);
      processes.delete(controller);
      if (!processes.size) this.sessionProcesses.delete(lease.session);
      await fs.rm(directory, { recursive: true, force: true });
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const controller of this.activeProbes.values()) controller.abort();
    await this.options.localTools?.close().catch(()=>undefined);
    if (this.pending) {
      this.pending.controller.abort();
      await this.pending.done;
    }
    for (const controllers of this.active.values()) {
      for (const controller of controllers) controller.abort();
    }
    for (const turn of this.turns.values()) {
      clearTimeout(turn.timer);
      await turn.cancel().catch(() => undefined);
    }
    this.turns.clear();
    await this.changes;
    await this.queue;
    await Promise.allSettled([...this.execution.values(), ...this.activeProbes.keys()]);
  }
}
