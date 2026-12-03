import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { summarizeUsageCost } from "@better-me/core";
import useSWR from "swr";
import { fetchEngineStatus, fetchHostHealth, fetchJobServiceHealth, fetchProxyStatus, fetchUsage, refreshAgentPricing, modelStatus, worstHealth, type StatusItem } from "../services/system-status-client";
import { isPerfLiteActive, subscribePerfRemediation } from "./perf-remediation";
import { isStaticPublicPreview } from "./runtime-mode";

const quiet = { revalidateOnFocus: false, shouldRetryOnError: false, keepPreviousData: true, dedupingInterval: 10_000 } as const;

/** Phones (coarse pointer + narrow viewport) poll at Lite cadence to spare battery and radio. */
function isConstrainedDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(max-width: 640px) and (pointer: coarse)").matches;
  } catch {
    return false;
  }
}

export function useSystemStatus() {
  const staticPreview = isStaticPublicPreview();
  const perfLiteMode = useSyncExternalStore(subscribePerfRemediation, isPerfLiteActive, () => false);
  const [constrainedDevice] = useState(isConstrainedDevice);
  const perfLite = perfLiteMode || constrainedDevice;
  const hostInterval = perfLite ? 60_000 : 30_000;
  const engineInterval = perfLite ? 120_000 : 60_000;
  const host = useSWR(staticPreview ? null : "system-status:host", fetchHostHealth, { ...quiet, refreshInterval: hostInterval });
  const jobs = useSWR(staticPreview ? null : "system-status:jobs", fetchJobServiceHealth, { ...quiet, refreshInterval: hostInterval });
  const proxy = useSWR(staticPreview ? null : "system-status:proxy", fetchProxyStatus, { ...quiet, refreshInterval: engineInterval });
  const hostReachable = host.data?.health !== "down";
  const engines = useSWR(!staticPreview && hostReachable ? "system-status:engines" : null, fetchEngineStatus, { ...quiet, refreshInterval: engineInterval });
  const usage = useSWR(!staticPreview && hostReachable ? "system-status:usage" : null, fetchUsage, {
    ...quiet, dedupingInterval: perfLite ? 10_000 : 5_000,
    refreshInterval: latest => latest?.active.length ? (perfLite ? 6_000 : 3_000) : (perfLite ? 40_000 : 20_000),
  });
  const [refreshingPricing, setRefreshingPricing] = useState(false);
  const pricingInFlight = useRef(false);
  const mutateUsage = usage.mutate;
  const refreshPricing = useCallback(async (options?: Parameters<typeof refreshAgentPricing>[0]) => {
    if (pricingInFlight.current) return;
    pricingInFlight.current = true;
    setRefreshingPricing(true);
    try {
      const pricing = await refreshAgentPricing(options);
      if (!pricing) return;
      const updated = await mutateUsage(previous => previous
        ? { ...previous, pricing, receivedAt: new Date().toISOString() }
        : previous, { revalidate: false });
      if (!updated) await mutateUsage();
    } catch {
      // Keep the last usage snapshot when the refresh endpoint is unreachable.
    } finally {
      pricingInFlight.current = false;
      setRefreshingPricing(false);
    }
  }, [mutateUsage]);

  const derived = useMemo(() => {
    const models = modelStatus(usage.data);
    const groups: Array<{ id: "proxy" | "engines" | "models"; label: string; items: StatusItem[] }> = staticPreview
      ? [{ id: "engines", label: "预览", items: [{ id: "static-preview", label: "纯浏览器预览", health: "unknown", detail: "本地优先演示模式，不连接本机后端" }] }]
      : [
          { id: "proxy", label: "代理", items: proxy.data ? [proxy.data] : [] },
          { id: "engines", label: "引擎", items: [...[host.data, jobs.data].filter((item): item is StatusItem => Boolean(item)), ...(engines.data ?? [])] },
          { id: "models", label: "模型", items: models },
        ];
    const all = groups.flatMap(group => group.items);
    const totals = (usage.data?.models ?? []).reduce((sum, model) => ({
      input: sum.input + model.inputTokens, output: sum.output + model.outputTokens, calls: sum.calls + model.calls,
    }), { input: 0, output: 0, calls: 0 });
    const costSummary = summarizeUsageCost(usage.data?.models ?? [], usage.data?.telemetry, usage.data?.pricing);
    const issues = all.filter(item => item.health === "down" || item.health === "warn");
    const overall = worstHealth(all);
    return { groups, overall, issues, totals, costSummary };
  }, [staticPreview, proxy.data, host.data, jobs.data, engines.data, usage.data]);

  const usageState = usage.data === null ? "unauthorized" : usage.error ? (usage.data ? "stale" : "error")
    : host.data?.health === "down" ? "unavailable" : usage.isLoading ? "loading" : usage.data ? "ready" : "unknown";
  return { ...derived, usageState,
    usage: usage.data, pricing: usage.data?.pricing, refreshingPricing, refreshPricing, loading: host.isLoading || jobs.isLoading, refreshing: usage.isValidating || jobs.isValidating,
    retry: () => Promise.all([host.mutate(), jobs.mutate(), proxy.mutate(), engines.mutate(), usage.mutate()]),
  };
}
