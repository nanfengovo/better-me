import { agentOrigin, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { checkAgentHostHealth, listLocalAgentRuntimes, type LocalRuntimeInfo } from "./agent-client";
import { fetchVorkStatus } from "./vork-client";
import { detectNetworkProxies, getNetworkSettings } from "../lib/network-settings";
import type { SettingsSection } from "../lib/settings-navigation";

export type Health = "ok" | "warn" | "down" | "unknown";

export type StatusInspectorData = {
  kind: "proxy" | "host" | "runtime" | "vork" | "model";
  settingsSection?: SettingsSection;
  // proxy
  proxyMode?: "direct" | "auto" | "manual";
  activeProxyUrl?: string;
  proxyCandidates?: Array<{ url: string; reachable: boolean }>;
  // host
  hostOrigin?: string;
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
  detail: string;
  meta?: string;
  badge?: string;
  standby?: boolean;
  inspector?: StatusInspectorData;
};

export type ModelUsage = {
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
  at: string;
  label: string;
  kind: "model" | "chatgpt" | "native";
  ok: boolean;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
};

export type DailyUsageHistory = {
  day: string;
  calls: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
};

export type UsageSnapshot = {
  receivedAt?: string;
  day: string;
  since: string;
  models: ModelUsage[];
  active: Array<{ label: string; startedAt: string }>;
  telemetry?: Record<string, ModelTelemetry>;
  recentCalls?: RecentModelCall[];
  history?: DailyUsageHistory[];
};

const token = () => readRuntimeConnection()?.agentToken ?? "better-me-agent-token";
const nonNegative = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const compactHost = (raw: string) => {
  try { return new URL(raw).host || raw; } catch { return raw; }
};

export async function fetchHostHealth(): Promise<StatusItem> {
  const online = await checkAgentHostHealth();
  return {
    id: "host",
    label: "Agent 服务",
    health: online ? "ok" : "down",
    detail: online ? "在线" : "无法连接本机服务",
    badge: online ? "在线" : "离线",
    inspector: {
      kind: "host",
      hostOrigin: agentOrigin(),
      settingsSection: "connections",
    },
  };
}

export async function fetchProxyStatus(): Promise<StatusItem> {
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

export async function fetchEngineStatus(): Promise<StatusItem[]> {
  const [runtimes, vork] = await Promise.allSettled([listLocalAgentRuntimes(), fetchVorkStatus()]);
  const items: StatusItem[] = runtimes.status === "fulfilled"
    ? runtimes.value.filter(runtime => runtime.status !== "not-installed").map(runtime => ({
        id: `runtime:${runtime.id}`,
        label: runtime.name,
        health: runtimeHealth[runtime.status],
        detail: [runtimeDetail[runtime.status], runtime.version].filter(Boolean).join(" · "),
        meta: runtime.version,
        badge: runtimeDetail[runtime.status],
        inspector: {
          kind: "runtime",
          runtimeId: runtime.id,
          version: runtime.version,
          resolvedCommand: runtime.resolvedCommand,
          capabilities: Array.isArray(runtime.capabilities) ? runtime.capabilities : [],
          statusText: runtime.detail,
          settingsSection: "tools",
        },
      }))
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

export async function fetchUsage(): Promise<UsageSnapshot | null> {
  const response = await ownedFetch(`${agentOrigin()}/api/v1/agent/usage`, {
    headers: { Authorization: `Bearer ${token()}` },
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
        at: String(c.at ?? ""),
        label: String(c.label ?? ""),
        kind: c.kind === "chatgpt" || c.kind === "native" ? c.kind : "model",
        ok: Boolean(c.ok),
        durationMs: nonNegative(c.durationMs),
        ...(typeof c.inputTokens === "number" ? { inputTokens: nonNegative(c.inputTokens) } : {}),
        ...(typeof c.outputTokens === "number" ? { outputTokens: nonNegative(c.outputTokens) } : {}),
      }))
    : [];

  const history: DailyUsageHistory[] = Array.isArray(data.history)
    ? data.history.map((h) => ({
        day: String(h.day ?? ""),
        calls: nonNegative(h.calls),
        failures: nonNegative(h.failures),
        inputTokens: nonNegative(h.inputTokens),
        outputTokens: nonNegative(h.outputTokens),
      }))
    : [];

  return {
    receivedAt: new Date().toISOString(),
    day: String(data.day ?? ""),
    since: String(data.since ?? ""),
    models: Array.isArray(data.models) ? data.models.map(item => ({
      label: String(item.label),
      kind: item.kind,
      calls: nonNegative(item.calls),
      failures: nonNegative(item.failures),
      metered: item.metered === true,
      inputTokens: nonNegative(item.inputTokens),
      outputTokens: nonNegative(item.outputTokens),
      lastAt: String(item.lastAt ?? ""),
    })) : [],
    active: Array.isArray(data.active) ? data.active.map(item => ({ label: String(item.label), startedAt: String(item.startedAt) })) : [],
    telemetry,
    recentCalls,
    history,
  };
}

/** Model health is the outcome of real calls already made; never a paid probe. */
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
    detail: model.failures ? `今日 ${model.failures}/${model.calls} 次失败` : `今日 ${model.calls} 次调用正常`,
    meta: `${model.calls} 次`,
    badge: model.failures ? `${model.failures} 失败` : "正常",
    inspector: { kind: "model", settingsSection: "connections" },
  }));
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
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(value);
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  return `${(ms / 1_000).toFixed(1)}s`;
}
