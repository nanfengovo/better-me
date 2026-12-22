import { type PricingCatalogSnapshot, type ModelPriceRate, type PricingAlias, type PricingSyncSourceStatus } from "@better-me/core";
import { z } from "zod";
import { agentOrigin, ownedFetch } from "../lib/identity";
import { readRuntimeConnection, SESSION_AUTH_TOKEN } from "../lib/runtime-connection";
import { probeAgentHostHealth, listLocalAgentRuntimes, type LocalRuntimeInfo } from "./agent-client";
import { requestDevJobIndex } from "../components/atlas/dev-index-bootstrap";
import { fetchVorkStatus } from "./vork-client";
import { detectNetworkProxies, getNetworkSettings, getNetworkSettingsRevision } from "../lib/network-settings";
import type { SettingsSection } from "../lib/settings-navigation";
import { isStaticPublicPreview } from "../lib/runtime-mode";
import { buildProbeCacheKey, invalidateProbeCache, invalidateProbeCacheKey, runDedupedProbe } from "./probe-cache";

function isDevLocalRuntime(): boolean {
  if (import.meta.env?.DEV) return true;
  if (typeof import.meta.env === "undefined" && typeof process !== "undefined" && Boolean(process.env?.NODE_TEST_CONTEXT)) {
    return !isStaticPublicPreview();
  }
  return false;
}

export type Health = "ok" | "warn" | "down" | "unknown";
export type StartableServiceId = "jobs" | "host";
export type StartServiceResult = { ok: true; endpoint?: string; message: string } | { ok: false; error: string };

export type StatusInspectorData = {
  kind: "proxy" | "host" | "jobs" | "runtime" | "vork" | "model";
  settingsSection?: SettingsSection;
  // proxy
  proxyMode?: "direct" | "auto" | "manual";
  activeProxyUrl?: string;
  proxyCandidates?: Array<{ url: string; reachable: boolean }>;
  // host
  hostOrigin?: string;
  hostMode?: "runtime" | "hosted" | "dev-local" | "public";
  hostError?: string;
  // jobs
  jobEndpoint?: string;
  jobMode?: "runtime" | "hosted" | "dev-local" | "public";
  jobError?: string;
  // runtime (Claude Code, OpenCode, Gemini CLI, Codex)
  runtimeId?: string;
  version?: string;
  resolvedCommand?: string;
  capabilities?: string[];
  statusText?: string;
  // vork
  engine?: string;
  device?: string;
  hardwareAcceleration?: string;
  binaryPath?: string | null;
  presetCount?: number;
};

export type StatusItem = {
  id: string;
  label: string;
  health: Health;
  /** Daily call outcomes are displayed in detail but do not measure service availability. */
  healthSource?: "call-history" | "service";
  detail: string;
  meta?: string;
  badge?: string;
  standby?: boolean;
  inspector?: StatusInspectorData;
};

const usageSource = z.object({
  provider: z.string().min(1).max(40), location: z.enum(["local", "cloud", "unknown"]),
}).strict();
type UsageSource = z.infer<typeof usageSource>;

function sourceFields(source: unknown): { source?: UsageSource } {
  if (source === undefined) return {};
  const parsed = usageSource.safeParse(source);
  return parsed.success ? { source: parsed.data } : {};
}

export type ModelUsage = {
  source?: UsageSource;
  label: string;
  kind?: "model" | "chatgpt" | "native";
  calls: number;
  failures: number;
  metered: boolean;
  inputTokens: number;
  outputTokens: number;
  lastAt: string;
};

export type ModelTelemetry = {
  totalDurationMs: number;
  lastDurationMs: number;
  cachedInputTokens: number;
};

export type RecentModelCall = {
  source?: UsageSource;
  at: string;
  label: string;
  kind: "model" | "chatgpt" | "native";
  ok: boolean;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
};

export type ProviderDailyUsage = {
  calls: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd?: number;
};

export type DailyUsageHistory = {
  day: string;
  estimatedCostUsd?: number;
  calls: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  providers?: Record<string, ProviderDailyUsage>;
};

export type AccountBudgetSnapshot = {
  day: string;
  maxCallsPerDay: number | null;
  admittedCalls: number;
  remainingCalls: number | null;
  maxToolCallsPerDay?: number | null;
  admittedToolCalls?: number;
  remainingToolCalls?: number | null;
  revision: number;
};

export type UsageSnapshot = {
  pricing?: PricingCatalogSnapshot;
  receivedAt?: string;
  day: string;
  since: string;
  models: ModelUsage[];
  active: Array<{ label: string; startedAt: string; source?: UsageSource }>;
  telemetry?: Record<string, ModelTelemetry>;
  recentCalls?: RecentModelCall[];
  history?: DailyUsageHistory[];
  budget?: AccountBudgetSnapshot;
};

const token = () => readRuntimeConnection()?.agentToken ?? "better-me-agent-token";
const nonNegative = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const nullableNonNegative = (value: unknown): number | null =>
  value === null ? null : typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const compactHost = (raw: string) => {
  try { return new URL(raw).host || raw; } catch { return raw; }
};

export function invalidateSystemStatusCache(): void {
  invalidateProbeCache("system:");
  invalidateProbeCache("agent:health");
}

export function fetchHostHealth(): Promise<StatusItem> {
  return runDedupedProbe(buildProbeCacheKey("system:host"), async () => {
    const runtime = readRuntimeConnection();
    const hostMode = runtime?.mode === "docker" ? "hosted" : runtime ? "runtime" : isDevLocalRuntime() ? "dev-local" : "public";
    const probe = await probeAgentHostHealth();
    const online = probe === "online";
    const authorization = hostMode === "hosted" && probe === "authorization-required";
    const recovering = probe === "recovering";
    return {
      id: "host",
      label: "Agent 服务",
      health: online ? "ok" : authorization ? "warn" : "down",
      detail: online ? "在线" : authorization ? "需要重新登录" : recovering ? "服务恢复中"
        : hostMode === "hosted" ? "云端服务未响应" : "无法连接本机服务",
      badge: online ? "在线" : authorization ? "鉴权失败" : recovering ? "服务恢复中" : "离线",
      inspector: {
        kind: "host",
        hostOrigin: agentOrigin(),
        hostMode,
        hostError: online ? undefined : authorization ? "云端 Agent 未接受当前会话，请重新登录后检测。"
          : recovering ? "云端服务暂不可用，请稍后重新探测；不需要退出或重新登录。"
          : hostMode === "hosted" ? "云端 Agent 未响应；也可能是公网入口超时。" : "无法连接本机 Agent 服务",
        settingsSection: "connections",
      },
    };
  }, { ttlMs: 3_000 });
}

export function fetchJobServiceHealth(): Promise<StatusItem> {
  return runDedupedProbe(buildProbeCacheKey("system:jobs"), async () => fetchJobServiceHealthUncached(), { ttlMs: 3_000 });
}

async function fetchJobServiceHealthUncached(): Promise<StatusItem> {
  const runtime = readRuntimeConnection();
  const baseInspector = (extra?: Partial<StatusInspectorData>): StatusInspectorData => ({
    kind: "jobs",
    jobMode: runtime?.mode === "docker" ? "hosted" : runtime ? "runtime" : isDevLocalRuntime() ? "dev-local" : "public",
    jobEndpoint: runtime?.origin,
    settingsSection: "sources",
    ...extra,
  });
  const item: StatusItem = {
    id: "jobs",
    label: "岗位服务",
    health: "unknown",
    detail: "未检测",
    inspector: baseInspector(),
  };
  if (!runtime && !isDevLocalRuntime()) {
    return {
      ...item,
      inspector: baseInspector({ jobError: "公网静态页模式未配置本机岗位服务连接" }),
    };
  }
  const signal = AbortSignal.timeout(runtime?.mode === "docker" ? 6_000 : 4_000);
  let resolvedEndpoint: string | undefined = runtime?.origin;
  try {
    const connection = runtime
      ? { ok: true as const, endpoint: runtime.origin, token: runtime.sessionAuth ? SESSION_AUTH_TOKEN : runtime.jobToken }
      : await requestDevJobIndex(signal);
    if (!connection) {
      return {
        ...item,
        inspector: baseInspector({ jobError: "未发现本地开发岗位引导接口（/__better-me/dev/local-job-index）" }),
      };
    }
    if (!connection.ok) {
      return {
        ...item,
        health: "warn",
        detail: "连接未就绪",
        inspector: baseInspector({ jobError: connection.error || "本地岗位连接尚未就绪" }),
      };
    }
    resolvedEndpoint = connection.endpoint;
    const path = runtime ? "/api/v1/jobs/health" : "/healthz";
    const healthUrl = new URL(path, connection.endpoint);
    const isSessionAuth = connection.token === SESSION_AUTH_TOKEN;
    const response = await fetch(healthUrl, {
      ...(isSessionAuth ? { credentials: "same-origin" as const } : { headers: { Authorization: `Bearer ${connection.token}` } }),
      signal, cache: "no-store", redirect: "error",
    });
    if (response.status === 401 || response.status === 403) {
      return {
        ...item,
        health: "warn",
        detail: "鉴权失败",
        inspector: baseInspector({ jobEndpoint: resolvedEndpoint, jobError: `HTTP ${response.status}（访问令牌校验未通过）` }),
      };
    }
    const payload = await response.json();
    if (runtime?.mode === "docker" && response.status === 503 && payload?.error === "service_recovering") {
      return {
        ...item,
        health: "down",
        detail: "服务恢复中",
        inspector: baseInspector({ jobEndpoint: resolvedEndpoint, jobError: "配套服务暂不可用，岗位服务状态尚未核实。" }),
      };
    }
    if (response.status === 503 && payload?.error === "job-service-unreachable") {
      return {
        ...item,
        health: "down",
        detail: "不可达",
        inspector: baseInspector({ jobEndpoint: resolvedEndpoint, jobError: "本机岗位服务未启动或端口未监听" }),
      };
    }
    if (payload?.mode !== "local-job-service") {
      return {
        ...item,
        health: "warn",
        detail: "健康检查异常",
        inspector: baseInspector({ jobEndpoint: resolvedEndpoint, jobError: `服务响应 mode 异常（${String(payload?.mode ?? "unknown")}）` }),
      };
    }
    if (response.ok && payload.status === "ok") {
      return {
        ...item,
        health: "ok",
        detail: "在线",
        inspector: baseInspector({ jobEndpoint: resolvedEndpoint }),
      };
    }
    if (payload.status === "degraded") {
      return {
        ...item,
        health: "warn",
        detail: "部分读线程未就绪",
        inspector: baseInspector({ jobEndpoint: resolvedEndpoint, jobError: "岗位索引部分读线程未就绪，基础列表仍可用" }),
      };
    }
    return {
      ...item,
      health: "down",
      detail: "离线",
      inspector: baseInspector({ jobEndpoint: resolvedEndpoint, jobError: `HTTP ${response.status} · status=${String(payload?.status ?? "unknown")}` }),
    };
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : "连接超时或端口未监听";
    return {
      ...item,
      health: "down",
      detail: "不可达",
      inspector: baseInspector({ jobEndpoint: resolvedEndpoint, jobError: reason }),
    };
  }
}

export async function startManagedService(service: StartableServiceId, signal?: AbortSignal): Promise<StartServiceResult> {
  const runtime = readRuntimeConnection();
  const isDev = isDevLocalRuntime();
  if (!runtime && !isDev) {
    return { ok: false, error: "当前为纯浏览器预览模式，无法自动启动本机服务。" };
  }
  if (runtime) {
    invalidateSystemStatusCache();
    const verified = service === "jobs" ? await fetchJobServiceHealth() : await fetchHostHealth();
    if (verified.health === "ok") {
      return { ok: true, message: service === "jobs" ? "检测到岗位服务在线" : "检测到 Agent 服务在线" };
    }
    return { ok: false, error: runtime.mode === "docker"
      ? verified.detail === "服务恢复中"
        ? "云端服务暂不可用，请稍后重新探测，不用重新登录。"
        : "云端服务仍不可达。浏览器只能重新检测，请由部署端检查或恢复服务。"
      : "服务由桌面主进程管理；若仍不可达，请稍候重试或重启应用。" };
  }
  const startPath = service === "jobs" ? "/__better-me/dev/local-job-index/start" : "/__better-me/dev/agent-host/start";
  const timeoutSignal = AbortSignal.timeout(35_000);
  const combinedSignal = signal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([signal, timeoutSignal])
    : signal ?? timeoutSignal;
  try {
    const response = await fetch(startPath, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { Accept: "application/json" },
      signal: combinedSignal,
    });
    const payload = await response.json().catch(() => undefined) as { error?: unknown; endpoint?: unknown } | undefined;
    if (!response.ok) {
      const errorMessage = typeof payload?.error === "string" && payload.error.trim()
        ? payload.error.trim()
        : `服务启动失败（HTTP ${response.status}）`;
      return { ok: false, error: errorMessage };
    }
    invalidateSystemStatusCache();
    const verified = service === "jobs" ? await fetchJobServiceHealth() : await fetchHostHealth();
    if (verified.health === "ok") {
      return {
        ok: true,
        endpoint: typeof payload?.endpoint === "string" ? payload.endpoint : undefined,
        message: service === "jobs" ? "岗位服务已启动并就绪" : "Agent 服务已启动并就绪",
      };
    }
    const verifyError = service === "jobs" ? verified.inspector?.jobError : verified.inspector?.hostError;
    return { ok: false, error: verifyError || "服务已触发启动，但健康检查尚未通过，请稍后重试。" };
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.message ? error.message : "无法触发本机服务启动。" };
  }
}

export function fetchProxyStatus(): Promise<StatusItem> {
  return runDedupedProbe(buildProbeCacheKey(`system:proxy:${getNetworkSettingsRevision()}`), () => fetchProxyStatusUncached(), { ttlMs: 15_000 });
}

async function fetchProxyStatusUncached(): Promise<StatusItem> {
  // The shared server's proxy discovery requires administrator authorization.
  // A passive shell status check neither inspects the host's network nor guesses its route.
  if (readRuntimeConnection()?.mode === "docker") {
    return {
      id: "proxy",
      label: "网络代理",
      health: "unknown",
      detail: "由部署端管理",
      badge: "托管",
      inspector: { kind: "proxy", settingsSection: "research" },
    };
  }
  try {
    const settings = await getNetworkSettings();
    if (settings.mode === "direct") {
      return {
        id: "proxy",
        label: "网络代理",
        health: "ok",
        detail: "直接连接",
        badge: "直连",
        inspector: {
          kind: "proxy",
          proxyMode: "direct",
          settingsSection: "research",
        },
      };
    }
    const detection = await detectNetworkProxies();
    const candidates = (detection.candidates ?? []).map((c) => ({
      url: c.url,
      reachable: Boolean(c.reachable),
    }));
    const target = settings.mode === "manual" ? settings.proxyUrl : detection.autoRoute.proxyUrl;
    if (!target) {
      return {
        id: "proxy",
        label: "网络代理",
        health: "ok",
        detail: "未检测到代理，直接连接",
        meta: "自动",
        badge: "直连",
        inspector: {
          kind: "proxy",
          proxyMode: settings.mode,
          proxyCandidates: candidates,
          settingsSection: "research",
        },
      };
    }
    const host = compactHost(target);
    const candidate = detection.candidates.find(item => item.url === target);
    if (!candidate) {
      return {
        id: "proxy",
        label: "网络代理",
        health: "unknown",
        detail: `${target} · 未检测`,
        meta: host,
        badge: "未检测",
        inspector: {
          kind: "proxy",
          proxyMode: settings.mode,
          activeProxyUrl: target,
          proxyCandidates: candidates,
          settingsSection: "research",
        },
      };
    }
    return {
      id: "proxy",
      label: "网络代理",
      health: candidate.reachable ? "ok" : "down",
      detail: `${target} · ${candidate.reachable ? "可连接" : "无法连接"}`,
      meta: host,
      badge: candidate.reachable ? "可连接" : "不可达",
      inspector: {
        kind: "proxy",
        proxyMode: settings.mode,
        activeProxyUrl: target,
        proxyCandidates: candidates,
        settingsSection: "research",
      },
    };
  } catch {
    return {
      id: "proxy",
      label: "网络代理",
      health: "unknown",
      detail: "网络设置服务不可用",
      badge: "未知",
      inspector: { kind: "proxy", settingsSection: "research" },
    };
  }
}

const runtimeHealth: Record<LocalRuntimeInfo["status"], Health> = {
  available: "ok",
  "needs-config": "warn",
  error: "down",
  "not-installed": "unknown",
};
const runtimeDetail: Record<LocalRuntimeInfo["status"], string> = {
  available: "可用",
  "needs-config": "需配置",
  error: "异常",
  "not-installed": "未安装",
};

export function fetchEngineStatus(): Promise<StatusItem[]> {
  return runDedupedProbe(buildProbeCacheKey("system:engines"), () => fetchEngineStatusUncached(), { ttlMs: 10_000 });
}

async function fetchEngineStatusUncached(): Promise<StatusItem[]> {
  const [runtimes, vork] = await Promise.allSettled([listLocalAgentRuntimes(), fetchVorkStatus()]);
  const items: StatusItem[] = runtimes.status === "fulfilled"
    ? runtimes.value.filter(runtime => runtime && typeof runtime === "object").map(runtime => {
        const hostRestricted = runtime.status !== "not-installed" && runtime.canRun === false && runtime.readiness === "unsupported";
        const mappedHealth = hostRestricted ? "unknown" : runtimeHealth[runtime.status] ?? "unknown";
        const mappedBadge = hostRestricted ? "当前环境不可运行" : runtimeDetail[runtime.status] ?? "未知";
        const safeId = typeof runtime.id === "string" && runtime.id.trim() ? runtime.id.trim() : "cli";
        const safeLabel = typeof runtime.name === "string" && runtime.name.trim() ? runtime.name.trim() : safeId;
        return {
          id: `runtime:${safeId}`,
          label: safeLabel,
          health: mappedHealth,
          detail: [mappedBadge, runtime.version].filter(Boolean).join(" · "),
          meta: runtime.version,
          badge: mappedBadge,
          standby: hostRestricted || runtime.status === "not-installed",
          inspector: {
            kind: "runtime" as const,
            runtimeId: safeId,
            version: runtime.version,
            resolvedCommand: runtime.resolvedCommand,
            capabilities: Array.isArray(runtime.capabilities) ? runtime.capabilities : [],
            statusText: runtime.detail,
            settingsSection: "tools" as const,
          },
        };
      })
    : [{
        id: "runtimes",
        label: "本机 CLI",
        health: "unknown",
        detail: "读取失败，请检查连接或登录状态",
        badge: "未知",
        inspector: { kind: "runtime", settingsSection: "tools" },
      }];
  if (vork.status === "fulfilled") {
    items.push({
      id: "vork",
      label: `渲染 · ${vork.value.engine}`,
      health: vork.value.available ? "ok" : "unknown",
      detail: vork.value.available ? vork.value.device || "可用" : "未安装",
      meta: vork.value.available ? vork.value.device : undefined,
      badge: vork.value.available ? "就绪" : "未安装",
      inspector: {
        kind: "vork",
        engine: vork.value.engine,
        device: vork.value.device,
        hardwareAcceleration: vork.value.hardwareAcceleration,
        binaryPath: vork.value.binaryPath,
        presetCount: Array.isArray(vork.value.presets) ? vork.value.presets.length : 0,
        settingsSection: "desktop",
      },
    });
  }
  return items;
}

const priceProvider = z.enum(["openai", "deepseek", "gemini", "anthropic", "local", "custom", "open-weights"]);
const priceTimestamp = z.iso.datetime({ offset: true }).optional();
const priceText = z.string().optional();
const priceAmount = z.number().nonnegative();
const pricingRate = z.object({
  id: z.string().trim().min(1),
  provider: priceProvider,
  inputPerMillionUsd: priceAmount,
  outputPerMillionUsd: priceAmount,
  cachedInputPerMillionUsd: priceAmount.optional(),
  sourceTier: z.enum(["official", "registry", "seed", "user_override"]).optional(),
  sourceUrl: priceText,
  fetchedAt: priceTimestamp,
  updatedAt: priceTimestamp,
  displayName: priceText,
  contextTier: priceText,
  note: priceText,
});
const pricingAlias = z.object({
  aliasId: z.string().trim().min(1),
  targetProvider: priceProvider,
  targetModelId: z.string().trim().min(1),
  matchKind: z.enum(["exact", "family_fallback"]),
  note: priceText,
});
const pricingSource = z.object({
  provider: z.string().min(1),
  sourceUrl: z.string(),
  status: z.enum(["ok", "failed", "pending"]),
  lastAttemptAt: priceTimestamp,
  lastSuccessAt: priceTimestamp,
  lastErrorCode: priceText,
  lastErrorMessage: priceText,
  modelsParsed: z.number().int().nonnegative(),
});

function pricingEntries<T>(values: unknown, schema: z.ZodType<T>): T[] {
  return Array.isArray(values) ? values.flatMap(value => {
    const parsed = schema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  }) : [];
}

function fnv1aUpdate(hash: number, text: string): number {
  let h = hash >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function computePricingFingerprint(value: Record<string, unknown> & { rates: unknown[] }): string | undefined {
  let h = 2166136261;
  const rates = value.rates;
  h = fnv1aUpdate(h, `r:${rates.length}|`);
  for (let i = 0; i < rates.length; i++) {
    const item = rates[i];
    if (!item || typeof item !== "object") return undefined;
    const r = item as Record<string, unknown>;
    h = fnv1aUpdate(
      h,
      `${String(r.provider ?? "")}\u0000${String(r.id ?? "")}\u0000${String(r.contextTier ?? "")}\u0000${String(r.inputPerMillionUsd ?? "")}\u0000${String(r.outputPerMillionUsd ?? "")}\u0000${String(r.cachedInputPerMillionUsd ?? "")}\u0000${String(r.sourceTier ?? "")}\u0000${String(r.updatedAt ?? "")}\u0000${String(r.fetchedAt ?? "")};`,
    );
  }
  const aliases = "aliases" in value && Array.isArray(value.aliases) ? value.aliases : [];
  h = fnv1aUpdate(h, `|a:${aliases.length}|`);
  for (let i = 0; i < aliases.length; i++) {
    const item = aliases[i];
    if (!item || typeof item !== "object") return undefined;
    const a = item as Record<string, unknown>;
    h = fnv1aUpdate(
      h,
      `${String(a.aliasId ?? "")}\u0000${String(a.targetProvider ?? "")}\u0000${String(a.targetModelId ?? "")}\u0000${String(a.matchKind ?? "")};`,
    );
  }
  const hasSources = "sources" in value;
  const sourcesObj = hasSources && value.sources && typeof value.sources === "object" ? (value.sources as Record<string, unknown>) : null;
  const sourceEntries = sourcesObj ? Object.entries(sourcesObj) : [];
  h = fnv1aUpdate(h, `|s:${hasSources ? 1 : 0}:${sourceEntries.length}|`);
  for (let i = 0; i < sourceEntries.length; i++) {
    const [key, item] = sourceEntries[i]!;
    if (!item || typeof item !== "object") return undefined;
    const s = item as Record<string, unknown>;
    h = fnv1aUpdate(
      h,
      `${key}\u0000${String(s.provider ?? "")}\u0000${String(s.status ?? "")}\u0000${String(s.lastAttemptAt ?? "")}\u0000${String(s.lastSuccessAt ?? "")}\u0000${String(s.modelsParsed ?? "")};`,
    );
  }
  return `${rates.length}:${aliases.length}:${sourceEntries.length}:${h >>> 0}`;
}

let cachedSanitizedPricing: { fingerprint: string; snapshot: PricingCatalogSnapshot } | null = null;

function sanitizePricing(value: unknown): PricingCatalogSnapshot | undefined {
  if (!value || typeof value !== "object" || !("rates" in value) || !Array.isArray(value.rates)) return;
  const record = value as Record<string, unknown> & { rates: unknown[] };
  const fingerprint = computePricingFingerprint(record);
  if (fingerprint && cachedSanitizedPricing && cachedSanitizedPricing.fingerprint === fingerprint) {
    return cachedSanitizedPricing.snapshot;
  }
  const rates = pricingEntries<ModelPriceRate>(value.rates, pricingRate);
  const aliases = pricingEntries<PricingAlias>("aliases" in value ? value.aliases : undefined, pricingAlias);
  const sources: Array<[string, PricingSyncSourceStatus]> = [];
  let sourceCount = 0;
  if ("sources" in value && value.sources && typeof value.sources === "object") {
    for (const [key, source] of Object.entries(value.sources)) {
      sourceCount++;
      const parsed = pricingSource.safeParse(source);
      if (parsed.success && parsed.data.provider === key) sources.push([key, parsed.data]);
    }
  }
  const snapshot: PricingCatalogSnapshot = { rates, aliases, ...("sources" in value && { sources: Object.fromEntries(sources) }) };
  const rawAliasCount = "aliases" in value && Array.isArray(value.aliases) ? value.aliases.length : 0;
  if (fingerprint && rates.length === value.rates.length && aliases.length === rawAliasCount && sources.length === sourceCount) {
    cachedSanitizedPricing = { fingerprint, snapshot };
  }
  return snapshot;
}

export async function refreshAgentPricing(options?: { providers?: string[]; force?: boolean; reason?: string }): Promise<PricingCatalogSnapshot | null> {
  const response = await ownedFetch(`${agentOrigin()}/api/v1/agent/pricing/refresh`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify(options ?? {}),
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`pricing_refresh_${response.status}`);
  const data = await response.json();
  const pricing = sanitizePricing(data?.pricing);
  if (!pricing) throw new Error("pricing_invalid_response");
  invalidateProbeCacheKey(buildProbeCacheKey("system:usage"));
  return pricing;
}

export function fetchUsage(): Promise<UsageSnapshot | null> {
  return runDedupedProbe(buildProbeCacheKey("system:usage"), () => fetchUsageUncached(), { ttlMs: 2_500 });
}

async function fetchUsageUncached(): Promise<UsageSnapshot | null> {
  const runtime = readRuntimeConnection();
  const response = await ownedFetch(`${agentOrigin()}/api/v1/agent/usage`, {
    ...(runtime?.sessionAuth === true ? {} : { headers: { Authorization: `Bearer ${token()}` } }),
    signal: AbortSignal.timeout(4_000),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`usage_${response.status}`);
  const data = await response.json() as Partial<UsageSnapshot>;
  if (!Array.isArray(data.models) || !Array.isArray(data.active) || typeof data.since !== "string") throw new Error("usage_invalid_response");

  const telemetry: Record<string, ModelTelemetry> = {};
  if (data.telemetry && typeof data.telemetry === "object") {
    for (const [k, v] of Object.entries(data.telemetry)) {
      if (v && typeof v === "object") {
        telemetry[k] = {
          totalDurationMs: nonNegative(v.totalDurationMs),
          lastDurationMs: nonNegative(v.lastDurationMs),
          cachedInputTokens: nonNegative(v.cachedInputTokens),
        };
      }
    }
  }

  const recentCalls: RecentModelCall[] = Array.isArray(data.recentCalls)
    ? data.recentCalls.map((c) => ({
        ...sourceFields(c.source),
        at: String(c.at ?? ""),
        label: String(c.label ?? ""),
        kind: c.kind === "chatgpt" || c.kind === "native" ? c.kind : "model",
        ok: Boolean(c.ok),
        durationMs: nonNegative(c.durationMs),
        ...(typeof c.inputTokens === "number" ? { inputTokens: nonNegative(c.inputTokens) } : {}),
        ...(typeof c.cachedInputTokens === "number" && Number.isFinite(c.cachedInputTokens) && c.cachedInputTokens >= 0
          ? { cachedInputTokens: c.cachedInputTokens } : {}),
        ...(typeof c.outputTokens === "number" ? { outputTokens: nonNegative(c.outputTokens) } : {}),
      }))
    : [];

  const history: DailyUsageHistory[] = Array.isArray(data.history)
    ? data.history.map((h) => {
        let providers: Record<string, ProviderDailyUsage> | undefined;
        if (h.providers && typeof h.providers === "object") {
          const parsedProviders: Record<string, ProviderDailyUsage> = {};
          for (const [pKey, pVal] of Object.entries(h.providers)) {
            if (!pKey || !pVal || typeof pVal !== "object") continue;
            parsedProviders[pKey] = {
              calls: nonNegative(pVal.calls),
              failures: nonNegative(pVal.failures),
              inputTokens: nonNegative(pVal.inputTokens),
              outputTokens: nonNegative(pVal.outputTokens),
              ...(typeof pVal.estimatedCostUsd === "number" && Number.isFinite(pVal.estimatedCostUsd) && pVal.estimatedCostUsd >= 0
                ? { estimatedCostUsd: pVal.estimatedCostUsd } : {}),
            };
          }
          if (Object.keys(parsedProviders).length > 0) providers = parsedProviders;
        }
        return {
          day: String(h.day ?? ""),
          ...(typeof h.estimatedCostUsd === "number" && Number.isFinite(h.estimatedCostUsd) && h.estimatedCostUsd >= 0
            ? { estimatedCostUsd: h.estimatedCostUsd } : {}),
          calls: nonNegative(h.calls),
          failures: nonNegative(h.failures),
          inputTokens: nonNegative(h.inputTokens),
          outputTokens: nonNegative(h.outputTokens),
          ...(providers ? { providers } : {}),
        };
      })
    : [];

  const rawBudget = (data as { budget?: unknown }).budget;
  let budget: AccountBudgetSnapshot | undefined;
  if (rawBudget && typeof rawBudget === "object") {
    const b = rawBudget as Record<string, unknown>;
    budget = {
      day: typeof b.day === "string" ? b.day : String(data.day ?? ""),
      maxCallsPerDay: nullableNonNegative(b.maxCallsPerDay),
      admittedCalls: nonNegative(b.admittedCalls),
      remainingCalls: nullableNonNegative(b.remainingCalls),
      ...(b.maxToolCallsPerDay !== undefined ? { maxToolCallsPerDay: nullableNonNegative(b.maxToolCallsPerDay) } : {}),
      ...(typeof b.admittedToolCalls === "number" ? { admittedToolCalls: nonNegative(b.admittedToolCalls) } : {}),
      ...(b.remainingToolCalls !== undefined ? { remainingToolCalls: nullableNonNegative(b.remainingToolCalls) } : {}),
      revision: nonNegative(b.revision),
    };
  }

  return {
    receivedAt: new Date().toISOString(),
    pricing: sanitizePricing(data.pricing),
    day: String(data.day ?? ""),
    since: String(data.since ?? ""),
    models: Array.isArray(data.models) ? data.models.map(item => ({
      ...sourceFields(item.source),
      label: String(item.label),
      kind: item.kind,
      calls: nonNegative(item.calls),
      failures: nonNegative(item.failures),
      metered: item.metered === true,
      inputTokens: nonNegative(item.inputTokens),
      outputTokens: nonNegative(item.outputTokens),
      lastAt: String(item.lastAt ?? ""),
    })) : [],
    active: Array.isArray(data.active) ? data.active.map(item => ({
      ...sourceFields(item.source), label: String(item.label), startedAt: String(item.startedAt),
    })) : [],
    telemetry,
    recentCalls,
    history,
    ...(budget ? { budget } : {}),
  };
}

/** Describe the model usage snapshot without probing a model. */
export function modelStatus(usage: UsageSnapshot | null | undefined): StatusItem[] {
  if (!usage) {
    return [{
      id: "models",
      label: "模型通道",
      health: "unknown",
      detail: usage === null ? "登录已失效" : "用量尚未读取",
      badge: usage === null ? "待登录" : "未知",
      inspector: { kind: "model", settingsSection: "connections" },
    }];
  }
  if (!usage.models.length) {
    return [{
      id: "models",
      label: "模型通道",
      health: "unknown",
      healthSource: "call-history",
      standby: true,
      detail: "今日尚未调用",
      badge: "待调用",
      inspector: { kind: "model", settingsSection: "connections" },
    }];
  }
  return usage.models.map(model => ({
    id: `model:${model.label}`,
    label: model.label,
    health: model.failures === 0 ? "ok" : model.failures >= model.calls ? "down" : "warn",
    healthSource: "call-history",
    detail: model.failures ? `今日 ${model.failures}/${model.calls} 次失败` : `今日 ${model.calls} 次调用正常`,
    meta: `${model.calls} 次`,
    badge: model.failures ? `${model.failures} 失败` : "正常",
    inspector: { kind: "model", settingsSection: "connections" },
  }));
}

export function currentServiceStatuses(items: readonly StatusItem[]): StatusItem[] {
  return items.filter(item => item.healthSource !== "call-history");
}

export function worstHealth(items: StatusItem[]): Health {
  const effective = items.length > 1
    ? items.filter(item => !(item.standby && item.health === "unknown"))
    : items;
  if (effective.some(item => item.health === "down")) return "down";
  if (effective.some(item => item.health === "warn")) return "warn";
  if (!effective.length || effective.some(item => item.health === "unknown")) return "unknown";
  if (effective.some(item => item.health === "ok")) return "ok";
  return "unknown";
}

export function formatTokens(value: number) {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(value);
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  return `${(ms / 1_000).toFixed(1)}s`;
}
