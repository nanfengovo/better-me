import { useCallback, useRef, useState } from "react";
import { summarizeUsageCost } from "@better-me/core";
import useSWR from "swr";
import { fetchEngineStatus, fetchHostHealth, fetchJobServiceHealth, fetchProxyStatus, fetchUsage, refreshAgentPricing, modelStatus, worstHealth, type StatusItem } from "../services/system-status-client";
import { isStaticPublicPreview } from "./runtime-mode";

const quiet = { revalidateOnFocus: true, shouldRetryOnError: false, keepPreviousData: true, dedupingInterval: 10_000 } as const;

export function useSystemStatus() {
  const staticPreview = isStaticPublicPreview();
  const host = useSWR(staticPreview ? null : "system-status:host", fetchHostHealth, { ...quiet, refreshInterval: 30_000 });
  const jobs = useSWR(staticPreview ? null : "system-status:jobs", fetchJobServiceHealth, { ...quiet, refreshInterval: 30_000 });
  const proxy = useSWR(staticPreview ? null : "system-status:proxy", fetchProxyStatus, { ...quiet, refreshInterval: 60_000 });
  const engines = useSWR(!staticPreview && host.data?.health === "ok" ? "system-status:engines" : null, fetchEngineStatus, { ...quiet, refreshInterval: 60_000 });
  const usage = useSWR(!staticPreview && host.data?.health === "ok" ? "system-status:usage" : null, fetchUsage, {
    ...quiet, dedupingInterval: 2_000,
    refreshInterval: latest => latest?.active.length ? 3_000 : 5_000,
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
  const usageState = usage.data === null ? "unauthorized" : usage.error ? (usage.data ? "stale" : "error")
    : host.data?.health !== "ok" ? "unavailable" : usage.isLoading ? "loading" : usage.data ? "ready" : "unknown";
  const issues = all.filter(item => item.health === "down" || item.health === "warn");
  return { groups, overall: worstHealth(all), issues, usageState,
    usage: usage.data, totals, pricing: usage.data?.pricing, costSummary, refreshingPricing, refreshPricing, loading: host.isLoading || jobs.isLoading, refreshing: usage.isValidating || jobs.isValidating,
    retry: () => Promise.all([host.mutate(), jobs.mutate(), proxy.mutate(), engines.mutate(), usage.mutate()]),
  };
}
