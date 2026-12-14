import { useEffect, useMemo, useRef } from "react";
import useSWR from "swr";
import { parseAntigravityModelSlug } from "@better-me/agent-contracts";
import { computeCompanionPerfScore, type SpeedTitleTheme } from "@better-me/agent-contracts/agent-companion-telemetry";
import { AgentCompanionTelemetrySchema, type AgentCompanionTelemetry } from "@better-me/agent-contracts/agent-companion-telemetry-schema";
import { estimateModelCost, summarizeUsageCost } from "@better-me/core";
import { fetchUsage, type RecentModelCall, type UsageSnapshot } from "../services/system-status-client";
import { agentOrigin, ownedFetch } from "./identity";
import { readRuntimeConnection } from "./runtime-connection";
import type { PetAgentIdentity } from "./pet-agent-identity";

const swrOptions = { revalidateOnFocus: false, shouldRetryOnError: false, dedupingInterval: 5_000 };

const networkInterval = (sample: unknown) => sample === null ? 10_000 : 2_500;
const idleNetworkInterval = () => 15_000;

function shallowEqualTelemetry(
  a: AgentCompanionTelemetry | undefined,
  b: AgentCompanionTelemetry,
): boolean {
  if (!a) return false;
  const keysA = Object.keys(a) as Array<keyof AgentCompanionTelemetry>;
  const keysB = Object.keys(b) as Array<keyof AgentCompanionTelemetry>;
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

const HostSampleSchema = AgentCompanionTelemetrySchema.pick({
  download: true,
  upload: true,
  cpuPct: true,
  cpuCores: true,
  memPct: true,
  memUsedBytes: true,
  memTotalBytes: true,
});

type HostSample = {
  at?: number;
  download?: number;
  upload?: number;
  cpuPct?: number;
  cpuCores?: number;
  memPct?: number;
  memUsedBytes?: number;
  memTotalBytes?: number;
};

async function fetchNetwork(): Promise<HostSample | null> {
  const runtime = readRuntimeConnection();
  const response = await ownedFetch(`${agentOrigin()}/api/v1/agent/companion/network`, {
    ...(runtime?.sessionAuth ? {} : { headers: { Authorization: `Bearer ${runtime?.agentToken ?? "better-me-agent-token"}` } }),
    signal: AbortSignal.timeout(4_000),
  });
  if (!response.ok) return null;
  const sample = HostSampleSchema.safeParse(await response.json());
  return sample.success ? { at: Date.now(), ...sample.data } : null;
}

function callRate(call?: RecentModelCall) {
  return call?.ok && call.outputTokens && call.durationMs > 0 ? call.outputTokens * 1000 / call.durationMs : undefined;
}

const NATIVE_CLI_PROVIDERS: Readonly<Record<string, { runtimePrefix: string; sourceProvider: string }>> = {
  "Claude Code": { runtimePrefix: "claude-code", sourceProvider: "claude-code" },
  Codex: { runtimePrefix: "codex", sourceProvider: "codex" },
  "Gemini CLI": { runtimePrefix: "gemini-cli", sourceProvider: "gemini" },
  OpenCode: { runtimePrefix: "opencode", sourceProvider: "opencode" },
};

function isNativeCliProvider(provider: string): boolean {
  return provider === "CLI" || provider in NATIVE_CLI_PROVIDERS;
}

function stripDisambiguationSuffix(label: string, call: RecentModelCall): string {
  if (call.source) {
    const prefix = ` · ${call.source.provider}/${call.source.location}`;
    if (label.endsWith(prefix)) return label.slice(0, -prefix.length);
    const idx = label.lastIndexOf(`${prefix} `);
    if (idx >= 0 && /^\d+$/.test(label.slice(idx + prefix.length + 1))) return label.slice(0, idx);
  }
  const kindPrefix = ` · ${call.kind}`;
  if (label.endsWith(kindPrefix)) return label.slice(0, -kindPrefix.length);
  const kIdx = label.lastIndexOf(`${kindPrefix} `);
  if (kIdx >= 0 && /^\d+$/.test(label.slice(kIdx + kindPrefix.length + 1))) return label.slice(0, kIdx);
  return label;
}

function sameModel(call: RecentModelCall, agent: PetAgentIdentity) {
  const baseLabel = stripDisambiguationSuffix(call.label, call);

  if (agent.provider === "Antigravity") {
    if (!agent.model) return false;
    if (!baseLabel.startsWith("Antigravity") && call.source?.provider !== "antigravity") return false;
    const sep = baseLabel.indexOf(" · ");
    if (sep < 0) return false;
    const slug = baseLabel.slice(sep + 3).trim();
    return slug === agent.model || parseAntigravityModelSlug(slug).baseModelId === agent.model;
  }

  if (agent.provider === "ChatGPT") {
    return Boolean(agent.model) && call.kind === "chatgpt" && baseLabel === `ChatGPT · ${agent.model}`;
  }

  const nativeCli = NATIVE_CLI_PROVIDERS[agent.provider];
  if (nativeCli || agent.provider === "CLI") {
    if (call.kind !== "native" || baseLabel.startsWith("Antigravity") || call.source?.provider === "antigravity") {
      return false;
    }
    if (nativeCli) {
      if (call.source?.provider) {
        if (call.source.provider !== nativeCli.sourceProvider) return false;
      } else {
        const lower = baseLabel.toLowerCase();
        const matchesRuntime =
          lower === nativeCli.runtimePrefix ||
          lower.startsWith(`${nativeCli.runtimePrefix}@`) ||
          lower.startsWith(`${nativeCli.runtimePrefix} · `) ||
          lower.startsWith(`${agent.provider.toLowerCase()} · `);
        if (!matchesRuntime) return false;
      }
    }
    if (agent.model) {
      return baseLabel === agent.model || baseLabel.endsWith(` · ${agent.model}`);
    }
    return !baseLabel.includes(" · ");
  }

  const model = agent.model;
  if (!model || call.kind !== "model") return false;
  if (call.source) {
    const { provider, location } = call.source;
    if ((agent.provider === "Ollama") !== (provider === "ollama")) return false;
    if (location !== "unknown" && (agent.location === "local") !== (location === "local")) return false;
  }
  return baseLabel === model || baseLabel === `Ollama · ${model}`;
}

function compareWithHistory(
  rate: number | undefined,
  calls: readonly RecentModelCall[],
  extras?: { firstTokenMs?: number; cacheHitPct?: number; retries?: number },
) {
  if (rate === undefined) return;
  const rates = calls.map(callRate).filter((value): value is number => value !== undefined).sort((a, b) => a - b);
  if (rates.length < 3) return;
  const baseline = (rates[Math.floor((rates.length - 1) / 2)]! + rates[Math.floor(rates.length / 2)]!) / 2;
  return computeCompanionPerfScore({
    rate,
    baselineRate: baseline,
    firstTokenMs: extras?.firstTokenMs,
    cacheHitPct: extras?.cacheHitPct,
    retries: extras?.retries,
  });
}

export function agentPetTelemetry(
  identity: PetAgentIdentity | undefined,
  progress: AgentCompanionTelemetry | undefined,
  usage: UsageSnapshot | null | undefined,
  network: HostSample | null | undefined,
  speedTheme?: SpeedTitleTheme,
): AgentCompanionTelemetry {
  const today = usage && summarizeUsageCost(usage.models, usage.telemetry, usage.pricing);
  const local = identity?.location === "local";
  const current: AgentCompanionTelemetry = {
    ...progress,
    ...(speedTheme ? { speedTheme } : {}),
    download: network?.download,
    upload: network?.upload,
    ...(network?.cpuPct !== undefined ? { cpuPct: network.cpuPct } : {}),
    ...(network?.cpuCores !== undefined ? { cpuCores: network.cpuCores } : {}),
    ...(network?.memPct !== undefined ? { memPct: network.memPct } : {}),
    ...(network?.memUsedBytes !== undefined ? { memUsedBytes: network.memUsedBytes } : {}),
    ...(network?.memTotalBytes !== undefined ? { memTotalBytes: network.memTotalBytes } : {}),
    todayUsd: today && (today.hasApiCost || today.localFreeCount) ? today.apiCostUsd : usage?.models.length === 0 ? 0 : undefined,
    partialToday: Boolean(today && (today.unpricedMeteredCount || today.hasPlanEquivalent)),
  };
  if (!identity) return current;

  const calls = usage?.recentCalls?.filter(call => call.ok && sameModel(call, identity)) ?? [];
  const lastCall = calls[0];
  const lastRate = callRate(lastCall);
  if (identity.phase !== "running" && progress?.stage !== "stopped" && current.tokenRate === undefined && lastRate !== undefined) {
    current.tokenRate = lastRate;
    current.rateKind = "average";
    current.outputTokens = lastCall?.outputTokens;
    current.modelMs = lastCall?.durationMs;
  }
  const lastCallCacheHitPct =
    lastCall?.cachedInputTokens !== undefined && lastCall.inputTokens && lastCall.inputTokens > 0
      ? Math.max(0, Math.min(100, Math.round((lastCall.cachedInputTokens / lastCall.inputTokens) * 1000) / 10))
      : undefined;
  const effectiveCacheHitPct = current.rateKind === "average" ? lastCallCacheHitPct : progress?.cacheHitPct;
  if (effectiveCacheHitPct !== undefined) current.cacheHitPct = effectiveCacheHitPct;
  const baselinePool = current.rateKind === "average" ? calls.slice(1, 15) : calls.slice(0, 14);
  const perfEval = (current.rateKind === "average" || current.rateKind === "live" || current.rateKind === "last")
    ? compareWithHistory(current.tokenRate, baselinePool, {
        firstTokenMs: current.firstTokenMs,
        cacheHitPct: effectiveCacheHitPct,
        retries: current.retries,
      })
    : undefined;
  current.score = perfEval?.score;
  if (perfEval) current.perfDeltaPct = perfEval.deltaPct;
  if (local) {
    current.costKind = "local";
    return current;
  }
  if (identity.provider === "ChatGPT" || identity.provider === "Antigravity") {
    current.costKind = "plan";
    return current;
  }
  const pricingLabel = lastCall?.label ?? identity.model;
  if (!pricingLabel) return current;
  const livePricingKind = lastCall?.kind ?? (isNativeCliProvider(identity.provider) ? "native" : undefined);
  if (identity.phase === "running" && current.rateKind === "live" && current.tokenRate !== undefined) {
    const price = estimateModelCost(
      { label: pricingLabel, ...(livePricingKind ? { kind: livePricingKind } : {}), outputTokens: current.tokenRate },
      usage?.pricing,
    );
    if (price.billingMode === "api" && price.costUsd !== null) {
      current.costKind = "perSecond";
      current.costUsd = price.costUsd;
    }
  } else if (identity.phase !== "running" && lastCall?.inputTokens !== undefined && lastCall.outputTokens !== undefined) {
    const price = estimateModelCost(lastCall, usage?.pricing);
    if (price.billingMode === "api" && price.costUsd !== null) {
      current.costKind = "estimated";
      current.costUsd = price.costUsd;
    }
  }
  return current;
}

export function useAgentPetTelemetry(
  enabled: boolean,
  identity: PetAgentIdentity | undefined,
  progress: AgentCompanionTelemetry | undefined,
  desktopOverlay = false,
  speedTheme?: SpeedTitleTheme,
) {
  const { data: usage, mutate } = useSWR(enabled ? "system-status:usage" : null, fetchUsage, {
    ...swrOptions, refreshWhenHidden: desktopOverlay, refreshInterval: identity?.phase === "running" ? 5_000 : 20_000,
  });
  // An errored SWR key stops polling. A missing reading clears a stale rate
  // and schedules a slower probe, even while only the native overlay is visible.
  // When an explicit agent identity is idle (not running), throttle the poll to 15s.
  const isIdleIdentity = identity !== undefined && identity.phase !== "running";
  const { data: network } = useSWR(enabled ? "agent-companion:network" : null, () => fetchNetwork().catch(() => null), {
    ...swrOptions, dedupingInterval: 1_800, refreshWhenHidden: desktopOverlay,
    refreshInterval: isIdleIdentity ? idleNetworkInterval : networkInterval,
  });
  const stableNetworkRef = useRef<HostSample | null | undefined>(undefined);
  const stableNetwork = useMemo(() => {
    const prev = stableNetworkRef.current;
    if (prev === network) return prev;
    if (
      prev &&
      network &&
      prev.download === network.download &&
      prev.upload === network.upload &&
      prev.cpuPct === network.cpuPct &&
      prev.cpuCores === network.cpuCores &&
      prev.memPct === network.memPct &&
      prev.memUsedBytes === network.memUsedBytes &&
      prev.memTotalBytes === network.memTotalBytes
    ) {
      return prev;
    }
    stableNetworkRef.current = network;
    return network;
  }, [network]);
  const terminal = progress?.stage === "ready" || progress?.stage === "stopped";
  useEffect(() => {
    if (enabled && terminal) void mutate().catch(() => {});
  }, [enabled, mutate, terminal]);
  const prevTelemetryRef = useRef<AgentCompanionTelemetry | undefined>(undefined);
  return useMemo(() => {
    const next = agentPetTelemetry(identity, progress, usage, stableNetwork, speedTheme);
    if (shallowEqualTelemetry(prevTelemetryRef.current, next)) {
      return prevTelemetryRef.current!;
    }
    prevTelemetryRef.current = next;
    return next;
  }, [identity, progress, usage, stableNetwork, speedTheme]);
}
