import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { summarizeUsageCost } from "@better-me/core";
import useSWR from "swr";
import {
  currentServiceStatuses,
  fetchEngineStatus,
  fetchHostHealth,
  fetchJobServiceHealth,
  fetchProxyStatus,
  fetchUsage,
  invalidateSystemStatusCache,
  modelStatus,
  refreshAgentPricing,
  startManagedService,
  worstHealth,
  type StartableServiceId,
  type StartServiceResult,
  type StatusItem,
} from "../services/system-status-client";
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
  const [secondaryReady, setSecondaryReady] = useState(staticPreview);
  useEffect(() => {
    if (staticPreview || secondaryReady) return;
    let cancelled = false;
    let idleId: number | null = null;
    const activate = () => {
      if (!cancelled) setSecondaryReady(true);
    };
    const timer = window.setTimeout(() => {
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
        idleId = null;
      }
      activate();
    }, 900);
    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(activate, { timeout: 900 });
    }
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [staticPreview, secondaryReady]);

  const perfLite = perfLiteMode || constrainedDevice;
  const hostInterval = perfLite ? 60_000 : 30_000;
  const engineInterval = perfLite ? 120_000 : 60_000;
  const host = useSWR(staticPreview ? null : "system-status:host", fetchHostHealth, { ...quiet, refreshInterval: hostInterval });
  const jobs = useSWR(!staticPreview && secondaryReady ? "system-status:jobs" : null, fetchJobServiceHealth, { ...quiet, refreshInterval: hostInterval });
  const proxy = useSWR(!staticPreview && secondaryReady ? "system-status:proxy" : null, fetchProxyStatus, { ...quiet, refreshInterval: engineInterval });
  const hostReachable = host.data?.health !== "down";
  const engines = useSWR(!staticPreview && secondaryReady ? "system-status:engines" : null, fetchEngineStatus, {
    ...quiet, isPaused: () => !hostReachable, refreshInterval: hostReachable ? engineInterval : 0,
  });
  const usage = useSWR(!staticPreview && hostReachable ? "system-status:usage" : null, fetchUsage, {
    ...quiet, dedupingInterval: perfLite ? 10_000 : 5_000,
    refreshInterval: latest => latest?.active.length ? (perfLite ? 6_000 : 3_000) : (perfLite ? 40_000 : 20_000),
  });
  const [refreshingPricing, setRefreshingPricing] = useState(false);
  const pricingInFlight = useRef(false);
  const [startingService, setStartingService] = useState<StartableServiceId | null>(null);
  const startingInFlight = useRef(false);
  const mutateUsage = usage.mutate;
  const mutateHost = host.mutate;
  const mutateJobs = jobs.mutate;
  const mutateEngines = engines.mutate;
  const refreshPricing = useCallback(async (options?: Parameters<typeof refreshAgentPricing>[0]) => {
    if (pricingInFlight.current) return;
    if (options?.reason === "panel_open" && !options.force && !options.providers) {
      // The usage read returns the current catalog and checks stale providers in the background.
      await mutateUsage().catch(() => undefined);
      return;
    }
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

  const startService = useCallback(async (service: StartableServiceId): Promise<StartServiceResult> => {
    if (startingInFlight.current) {
      return { ok: false, error: "正在启动服务，请稍候…" };
    }
    startingInFlight.current = true;
    setStartingService(service);
    setSecondaryReady(true);
    try {
      const result = await startManagedService(service);
      invalidateSystemStatusCache();
      await Promise.all([mutateHost(), mutateJobs(), mutateEngines(), mutateUsage()]);
      return result;
    } finally {
      startingInFlight.current = false;
      setStartingService(null);
    }
  }, [mutateEngines, mutateHost, mutateJobs, mutateUsage]);

  const derived = useMemo(() => {
    const models = modelStatus(usage.data);
    const groups: Array<{ id: "proxy" | "engines" | "models"; label: string; items: StatusItem[] }> = staticPreview
      ? [{ id: "engines", label: "预览", items: [{ id: "static-preview", label: "纯浏览器预览", health: "unknown", detail: "本地优先演示模式，不连接本机后端" }] }]
      : [
          { id: "proxy", label: "代理", items: proxy.data ? [proxy.data] : [] },
          { id: "engines", label: "引擎", items: [...[host.data, jobs.data].filter((item): item is StatusItem => Boolean(item)), ...(engines.data ?? [])] },
          { id: "models", label: "模型", items: models },
        ];
    const services = currentServiceStatuses(groups.flatMap(group => group.items));
    const totals = (usage.data?.models ?? []).reduce((sum, model) => ({
      input: sum.input + model.inputTokens, output: sum.output + model.outputTokens, calls: sum.calls + model.calls,
    }), { input: 0, output: 0, calls: 0 });
    const costSummary = summarizeUsageCost(usage.data?.models ?? [], usage.data?.telemetry, usage.data?.pricing);
    const issues = services.filter(item => item.health === "down" || item.health === "warn");
    const overall = worstHealth(services);
    return { groups, overall, issues, totals, costSummary };
  }, [staticPreview, proxy.data, host.data, jobs.data, engines.data, usage.data]);

  const usageState = usage.data === null ? "unauthorized" : usage.error ? (usage.data ? "stale" : "error")
    : host.data?.health === "down" ? "unavailable" : usage.isLoading ? "loading" : usage.data ? "ready" : "unknown";
  return { ...derived, usageState,
    usage: usage.data, pricing: usage.data?.pricing, refreshingPricing, refreshPricing, startingService, startService, loading: host.isLoading || jobs.isLoading, refreshing: usage.isValidating || jobs.isValidating,
    retry: () => {
      setSecondaryReady(true);
      invalidateSystemStatusCache();
      return Promise.all([host.mutate(), jobs.mutate(), proxy.mutate(), engines.mutate(), usage.mutate()]);
    },
  };
}
