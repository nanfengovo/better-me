import { SPEED_TITLE_THEMES } from "@better-me/agent-contracts/agent-companion-telemetry";
import { AgentCompanionTelemetrySchema } from "@better-me/agent-contracts/agent-companion-telemetry-schema";
import { useEffect, useId, useRef, useState } from "react";
import useSWR from "swr";
import { ChevronDown, ChevronLeft, ChevronUp, ListChecks, ListFilter, Pin } from "lucide-react";
import { agentOrigin, ownedFetch } from "../../lib/identity";
import { readRuntimeConnection } from "../../lib/runtime-connection";
import { emitShellEvent } from "../../lib/shell-bus";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { useSystemStatus } from "../../lib/use-system-status";
import { openSystemSettings, type SettingsSection } from "../../lib/settings-navigation";
import type { StartableServiceId } from "../../services/system-status-client";
import { AgentBrandIcon } from "../AgentBrandIcon";
import { dispatchGlassToast } from "./DesktopToastStack";
import { DynamicIslandBentoOverview } from "./DynamicIsland-bento-overview";
import {
  DynamicIslandBreakdownSection,
  DynamicIslandServicesAndFooter,
  type UsageViewTab,
} from "./DynamicIsland-breakdown-services";
import { Dot, healthLabel, statusBadge, statusLabel } from "./DynamicIsland-helpers";
import type { HostSystemSample } from "./DynamicIsland-live-strip";
import { DynamicIslandTasksPanel } from "./DynamicIsland-tasks-panel";
import { useDynamicIslandTelemetryViewModel } from "./DynamicIsland-telemetry-vm";
import type {
  HeatmapCell,
  HeatmapMode,
  HistoryMetricId,
  HistoryRangeId,
  OverviewRangeId,
  ProviderScopeId,
  ShareRangeId,
  SparklineBar,
} from "./dynamic-island-analytics";
import "./dynamic-island.css";

const SystemTelemetrySampleSchema = AgentCompanionTelemetrySchema.pick({
  download: true,
  upload: true,
  cpuPct: true,
  cpuCores: true,
  memPct: true,
  memUsedBytes: true,
  memTotalBytes: true,
});

async function fetchHostSystemMetrics(): Promise<HostSystemSample | null> {
  const runtime = readRuntimeConnection();
  const response = await ownedFetch(`${agentOrigin()}/api/v1/agent/companion/network`, {
    ...(runtime?.sessionAuth ? {} : { headers: { Authorization: `Bearer ${runtime?.agentToken ?? "better-me-agent-token"}` } }),
    signal: AbortSignal.timeout(4_000),
  });
  if (!response.ok) return null;
  const parsed = SystemTelemetrySampleSchema.safeParse(await response.json());
  if (!parsed.success) return null;
  return { at: Date.now(), ...parsed.data };
}

export const OPEN_STATUS_EVENT = "betterme:open-system-status";

export function DynamicIsland() {
  const { t, locale, agentCompanionSpeedTheme = "vehicle", setDesktopPreferences } = useUiPreferences();
  const reduceMotion = useReducedMotion();
  const { snapshot: agentSnapshot } = useBetterMeAgent();
  const status = useSystemStatus();
  const [open, setOpen] = useState(false);
  const panelPresence = useAnimatedPresence(open, 230);
  useEffect(() => {
    if (typeof document === "undefined" || !document.body) return;
    if (panelPresence.mounted) document.body.dataset.islandExpanded = "true";
    else delete document.body.dataset.islandExpanded;
    return () => {
      if (document.body) delete document.body.dataset.islandExpanded;
    };
  }, [panelPresence.mounted]);
  const [pinned, setPinned] = useState(false);
  const [panelFocus, setPanelFocus] = useState<"usage" | "tasks" | "services">("usage");
  const [selectedProvider, setSelectedProvider] = useState<ProviderScopeId>("all");
  const [overviewRange, setOverviewRange] = useState<OverviewRangeId>("all");
  const [shareRange, setShareRange] = useState<ShareRangeId>("30d");
  const [historyRange, setHistoryRange] = useState<HistoryRangeId>("30d");
  const [historyMetric, setHistoryMetric] = useState<HistoryMetricId>("tokens");
  const [overviewNav, setOverviewNav] = useState<"overview" | "models" | "recent">("overview");
  const [heatmapMode, setHeatmapMode] = useState<HeatmapMode>("daily");
  const [hoveredBar, setHoveredBar] = useState<SparklineBar | null>(null);
  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null);
  const [breakdownExpanded, setBreakdownExpanded] = useState<boolean | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const [serviceActionErrors, setServiceActionErrors] = useState<Partial<Record<StartableServiceId, string>>>({});
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [usageTab, setUsageTab] = useState<UsageViewTab>("models");
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [taskNowMs, setTaskNowMs] = useState(() => Date.now());
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [memHistory, setMemHistory] = useState<number[]>([]);
  const lastSystemSampleRef = useRef<{ sample: HostSystemSample | null; at?: number }>({ sample: null });
  const islandRef = useRef<HTMLDivElement>(null);
  const servicesSectionRef = useRef<HTMLElement>(null);
  const pinnedRef = useRef(false);
  pinnedRef.current = pinned;
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wasOpen = useRef(false);
  const initialized = useRef(false);
  const lastIssues = useRef("");
  const openedByHoverAt = useRef(0);
  const panelId = useId();

  // Sample host CPU/RAM/network strictly while the Dynamic Island is open (zero idle overhead).
  // Shares the "agent-companion:network" SWR cache key with useAgentPetTelemetry.
  const { data: systemSample } = useSWR<HostSystemSample | null>(
    open ? "agent-companion:network" : null,
    () => fetchHostSystemMetrics().catch(() => null),
    {
      revalidateOnFocus: false,
      shouldRetryOnError: false,
      dedupingInterval: 2_000,
      refreshInterval: open ? 2_500 : 0,
    },
  );

  useEffect(() => {
    if (!open || !systemSample) return;
    const prev = lastSystemSampleRef.current;
    if (prev.sample === systemSample || (systemSample.at !== undefined && prev.at === systemSample.at)) return;
    lastSystemSampleRef.current = { sample: systemSample, at: systemSample.at };
    if (systemSample.cpuPct !== undefined) {
      setCpuHistory((history) => [...history.slice(-23), systemSample.cpuPct!]);
    }
    if (systemSample.memPct !== undefined) {
      setMemHistory((history) => [...history.slice(-23), systemSample.memPct!]);
    }
  }, [open, systemSample]);

  const vm = useDynamicIslandTelemetryViewModel({
    status,
    selectedProvider,
    overviewRange,
    shareRange,
    historyRange,
    heatmapMode,
    clockTick,
    panelMounted: panelPresence.mounted,
    locale,
    t,
  });

  const cycleSpeedTheme = () => {
    const idx = SPEED_TITLE_THEMES.findIndex((item) => item.id === agentCompanionSpeedTheme);
    const next = SPEED_TITLE_THEMES[(idx + 1) % SPEED_TITLE_THEMES.length]!;
    setDesktopPreferences({ agentCompanionSpeedTheme: next.id });
  };

  const { refreshingPricing, refreshPricing } = status;

  useEffect(() => {
    const opening = open && !wasOpen.current;
    const closing = !open && wasOpen.current;
    wasOpen.current = open;
    if (opening) {
      setPanelFocus(alert || status.issues.length > 0 ? "services" : "usage");
      if (vm.usageAvailable && !refreshingPricing) {
        void refreshPricing?.({ reason: "panel_open" });
      }
    } else if (closing) {
      setHoveredBar(null);
      setHoveredCell(null);
      setBreakdownExpanded(null);
    }
  }, [open, alert, status.issues.length, vm.usageAvailable, refreshingPricing, refreshPricing]);

  useEffect(() => {
    if (!open) return;
    setClockTick(Date.now());
    const timer = setInterval(() => setClockTick(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [open]);

  const agentTasks = agentSnapshot?.ready ? agentSnapshot.data.tasks : [];
  const runningTasksCount = agentTasks.filter((task) => task.status === "running").length;
  const waitingTasksCount = agentTasks.filter((task) => task.status === "waiting").length;
  const liveDispatchesCount = status.usage?.active.length ?? 0;
  const activeTaskCount = Math.max(liveDispatchesCount, runningTasksCount) + waitingTasksCount;
  const hasLiveDispatches = liveDispatchesCount > 0 || activeTaskCount > 0;
  useEffect(() => {
    if (!open || panelFocus !== "tasks") return;
    setTaskNowMs(Date.now());
    if (!hasLiveDispatches) return;
    const tick = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        setTaskNowMs(Date.now());
      }
    };
    const timer = setInterval(tick, 1_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [open, panelFocus, hasLiveDispatches]);

  useEffect(() => {
    setHoveredBar(null);
    setHoveredCell(null);
  }, [selectedProvider, heatmapMode]);

  const show = () => {
    clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const hideSoon = () => {
    clearTimeout(closeTimer.current);
    if (pinnedRef.current) return;
    closeTimer.current = setTimeout(() => {
      if (pinnedRef.current) return;
      if (!islandRef.current?.contains(document.activeElement)) setOpen(false);
    }, 210);
  };

  useEffect(() => () => clearTimeout(closeTimer.current), []);
  useEffect(() => {
    const toggle = () => setOpen((value) => !value);
    window.addEventListener(OPEN_STATUS_EVENT, toggle);
    return () => window.removeEventListener(OPEN_STATUS_EVENT, toggle);
  }, []);

  useEffect(() => {
    if (!open) return;
    const resolveElement = (raw: EventTarget | null): Element | null => {
      if (!raw) return null;
      if (typeof Element !== "undefined" && raw instanceof Element) return raw;
      if (typeof (raw as { closest?: unknown }).closest === "function") return raw as Element;
      const parent = (raw as { parentElement?: unknown }).parentElement;
      if (parent && typeof Element !== "undefined" && parent instanceof Element) return parent;
      return null;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (pinnedRef.current) return;
      const target = resolveElement(event.target);
      if (target?.closest(".os-status-dots")) return;
      if (!target || !islandRef.current?.contains(target)) setOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = resolveElement(event.target);
      if (target?.closest("dialog[open]")) return;
      event.preventDefault();
      setAlert(null);
      setOpen(false);
      if (islandRef.current?.contains(document.activeElement)) {
        islandRef.current.querySelector<HTMLButtonElement>(".os-island-pill")?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);

  useEffect(() => {
    if (status.loading) return;
    const signature = status.issues.map((item) => item.id).join("|");
    if (!initialized.current) {
      initialized.current = true;
      lastIssues.current = signature;
      return;
    }
    const previous = lastIssues.current ? lastIssues.current.split("|") : [];
    const added = status.issues.find((item) => !previous.includes(item.id));
    lastIssues.current = signature;
    if (!added) return;
    const summaryLabel = statusLabel(added, t);
    const badgeText = statusBadge(added, t);
    setAlert(`${summaryLabel} · ${badgeText}`);
    dispatchGlassToast({
      id: `status-${added.id}`,
      title: summaryLabel,
      body: added.detail,
      badge: badgeText,
      tone: added.health === "down" ? "rose" : "amber",
    });
  }, [status.issues, status.loading, t]);

  useEffect(() => {
    if (!alert) return;
    const timer = setTimeout(() => setAlert(null), 4_000);
    return () => clearTimeout(timer);
  }, [alert]);

  useEffect(() => {
    const okIds = new Set(
      vm.serviceRows
        .filter((row): row is typeof row & { id: StartableServiceId } =>
          (row.id === "jobs" || row.id === "host") && row.health === "ok",
        )
        .map((row) => row.id),
    );
    if (okIds.size === 0) return;
    setServiceActionErrors((prev) => {
      if (!okIds.has("jobs") && !okIds.has("host")) return prev;
      let changed = false;
      const next = { ...prev };
      for (const id of okIds) {
        if (next[id] !== undefined) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [vm.serviceRows]);

  const state = open ? "expanded" : alert ? "alert" : vm.active ? "active" : "idle";
  const savedSessionsCount = agentSnapshot?.ready && !vm.isProviderScoped ? agentSnapshot.data.tasks.length : null;
  const savedMessagesCount =
    agentSnapshot?.ready && !vm.isProviderScoped
      ? agentSnapshot.data.messages.filter((m) => m.role !== "event").length
      : null;

  const jumpToSettings = (section?: SettingsSection) => {
    setOpen(false);
    openSystemSettings(section ?? "connections");
  };

  const handleStartService = async (service: StartableServiceId) => {
    setServiceActionErrors((prev) => {
      if (prev[service] === undefined) return prev;
      const next = { ...prev };
      delete next[service];
      return next;
    });
    const title = service === "jobs" ? t("岗位服务", "Job service") : t("Agent 服务", "Agent service");
    const result = await status.startService(service);
    if (result.ok) {
      dispatchGlassToast({
        id: `start-${service}`,
        title,
        body: result.message,
        badge: t("已启动", "Started"),
        tone: "emerald",
      });
      return;
    }
    setServiceActionErrors((prev) => ({ ...prev, [service]: result.error }));
    dispatchGlassToast({
      id: `start-${service}`,
      title,
      body: result.error,
      badge: t("启动失败", "Start failed"),
      tone: "rose",
    });
  };

  const tokenChip = (
    <span className="os-island-chip" title={t("今日累计输入和输出", "Total input and output today")}>
      <small>{t("今日", "Today")}</small>
      {vm.tokenSummary}
      <small>tok</small>
      {vm.showsPillCost && (
        <span className="os-island-cost-val" data-freshness={vm.freshness} title={`${vm.todayCostTitle || vm.pillCost}${vm.cachedSuffix}`}>
          <span className="os-island-cost-sep" aria-hidden="true">·</span>
          {vm.pillCost}
          {vm.isCached && <i className="os-island-cost-stale-dot" aria-hidden="true" />}
        </span>
      )}
    </span>
  );

  return (
    <div className={open ? "os-island-anchor is-expanded" : "os-island-anchor"}>
      <div
        ref={islandRef}
        className="os-island"
        data-state={state}
        data-has-cost={vm.showsPillCost || undefined}
        data-health={status.overall}
        data-reduce-motion={Boolean(reduceMotion)}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") {
            if (!open) openedByHoverAt.current = Date.now();
            show();
          }
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") hideSoon();
        }}
        onFocus={() => clearTimeout(closeTimer.current)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hideSoon();
        }}
      >
        <button
          type="button"
          className="os-island-pill"
          title={vm.showsPillCost ? `${vm.pillCost}${vm.cachedSuffix}` : undefined}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={t(
            `系统状态：${vm.summaryText}，今日 ${vm.tokenSummary} tokens${vm.showsPillCost ? `，参考花费 ${vm.pillCost}${vm.cachedSuffix}` : ""}`,
            `System status: ${vm.summaryText}, ${vm.tokenSummary} tokens today${vm.showsPillCost ? `, estimated cost ${vm.pillCost}${vm.cachedSuffix}` : ""}`,
          )}
          onClick={() => {
            clearTimeout(closeTimer.current);
            if (open && Date.now() - openedByHoverAt.current < 400) {
              openedByHoverAt.current = 0;
              return;
            }
            openedByHoverAt.current = 0;
            setOpen((value) => !value);
          }}
        >
          <Dot health={alert ? "down" : vm.active ? "ok" : status.overall} />
          {state === "alert" ? (
            <>
              <span className="os-island-text">{alert}</span>
              {vm.showsPillCost && tokenChip}
            </>
          ) : state === "active" && vm.active ? (
            <>
              <span className="os-island-text">{vm.active.label}</span>
              <span className="os-island-wave" aria-hidden="true"><i /><i /><i /><i /></span>
              {tokenChip}
            </>
          ) : (
            <>
              <span className="os-island-text">
                {open && vm.active ? `${t("运行中", "Running")} · ${vm.active.label}` : vm.summaryText}
              </span>
              <span className="os-island-trailing">
                {tokenChip}
                <ChevronDown size={12} className="os-island-chevron" aria-hidden="true" />
              </span>
            </>
          )}
        </button>

        <div
          id={panelId}
          className="os-island-panel"
          role="region"
          aria-label={t("系统状态与模型用量", "System status and model usage")}
          inert={!open}
        >
          {panelPresence.mounted && (
          <div className="os-island-panel-inner" data-view={panelFocus}>
              <div className="os-island-topbar">
                <div className="os-island-topbar-left">
                  <button
                    type="button"
                    className="os-island-back-btn"
                    aria-pressed={panelFocus === "services"}
                    onClick={() => setPanelFocus((prev) => (prev === "services" ? "usage" : "services"))}
                  >
                    <ChevronLeft size={12} aria-hidden="true" />
                    <span>{panelFocus === "services" ? t("用量统计", "Usage") : t("服务与引擎", "Services")}</span>
                    {panelFocus !== "services" && (
                      <em className="os-island-back-count">{vm.healthyServicesCount}/{vm.totalServicesCount}</em>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`os-island-tasks-btn ${panelFocus === "tasks" ? "is-active" : ""}`}
                    aria-pressed={panelFocus === "tasks"}
                    onClick={() => setPanelFocus((prev) => (prev === "tasks" ? "usage" : "tasks"))}
                  >
                    <ListChecks size={11} aria-hidden="true" />
                    <span>{t("任务", "Tasks")}</span>
                    {activeTaskCount > 0 && (
                      <em className="os-island-tasks-badge">{activeTaskCount}</em>
                    )}
                  </button>
                  {panelFocus === "services" && (
                    <span className="os-island-topbar-subtitle">
                      {t(`${vm.healthyServicesCount}/${vm.totalServicesCount} 就绪`, `${vm.healthyServicesCount}/${vm.totalServicesCount} ready`)}
                    </span>
                  )}
                </div>
                <div className="os-island-topbar-actions">
                  <button
                    type="button"
                    className={`os-island-icon-btn ${pinned ? "is-active" : ""}`}
                    aria-pressed={pinned}
                    aria-label={pinned ? t("取消固定面板", "Unpin panel") : t("固定面板", "Pin panel")}
                    title={pinned ? t("已固定 · 点击取消", "Pinned · click to unpin") : t("固定展开", "Pin panel open")}
                    onClick={() => setPinned((value) => !value)}
                  >
                    <Pin size={11} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="os-island-icon-btn"
                    aria-label={t("收起灵动岛", "Collapse panel")}
                    title={t("收起", "Collapse")}
                    onClick={() => {
                      setPinned(false);
                      setOpen(false);
                    }}
                  >
                    <ChevronUp size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="os-island-providers-bar">
                <div className="os-island-providers" role="tablist" aria-label={t("按模型或来源筛选", "Filter by provider")}>
                  {vm.providerScopes.map((scope) => {
                    const isSelected = vm.effectiveProvider === scope.id;
                    const hasActivity = scope.id !== "all" && scope.count > 0;
                    return (
                      <button
                        key={scope.id}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        data-has-usage={hasActivity || undefined}
                        className={`os-island-provider-pill ${scope.id === "all" ? "is-overview" : ""} ${isSelected ? "is-active" : ""}`}
                        onClick={() => setSelectedProvider(scope.id)}
                      >
                        {scope.id === "all" ? (
                          <ListFilter size={11} aria-hidden="true" />
                        ) : (
                          <span className="os-island-provider-icon">
                            <AgentBrandIcon id={scope.iconId} />
                          </span>
                        )}
                        <span>{t(scope.label, scope.enLabel)}</span>
                        {hasActivity && <i className="os-island-provider-dot" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="os-island-panel-scroll">
                {panelFocus === "tasks" && (
                  <DynamicIslandTasksPanel
                    activeCalls={status.usage?.active ?? []}
                    tasks={agentTasks}
                    liveRate={vm.speedMetrics.latestRate ?? vm.speedMetrics.avgRate}
                    speedTheme={agentCompanionSpeedTheme}
                    nowMs={taskNowMs}
                    locale={locale}
                    t={t}
                    onOpenConversation={(task) => {
                      setPinned(false);
                      setOpen(false);
                      if (task?.origin === "growth") emitShellEvent("betterme:open-growth");
                      else emitShellEvent("betterme:open-companion");
                    }}
                  />
                )}

                <div className="os-island-view-usage">
                  <DynamicIslandBentoOverview
                    overviewNav={overviewNav}
                    overviewRange={overviewRange}
                    shareRange={shareRange}
                    effectiveProvider={vm.effectiveProvider}
                    providerScopes={vm.providerScopes}
                    providerOverviewCards={vm.providerOverviewCards}
                    tokenHorizons={vm.tokenHorizons}
                    sourceShares={vm.sourceShares}
                    speedTheme={agentCompanionSpeedTheme}
                    speedMetrics={vm.speedMetrics}
                    activeDispatchesCount={status.usage?.active.length ?? 0}
                    systemSample={systemSample ?? null}
                    cpuHistory={cpuHistory}
                    memHistory={memHistory}
                    savedSessionsCount={savedSessionsCount}
                    savedMessagesCount={savedMessagesCount}
                    scopedModels={vm.scopedModels}
                    scopedRecentCalls={vm.scopedRecentCalls}
                    scopedActiveLabel={vm.scopedActive?.label}
                    topModelRawLabel={vm.topModel?.label}
                    isProviderScoped={vm.isProviderScoped}
                    selectedScopeLabel={vm.selectedScopeLabel}
                    legacyHistoryNote={vm.legacyHistoryNote}
                    overview={vm.overview}
                    heatmap={vm.heatmap}
                    heatmapMode={heatmapMode}
                    hoveredCell={hoveredCell}
                    quota={vm.quota}
                    scopedTotalsCalls={vm.scopedTotals.calls}
                    scopedHasReportedTokens={vm.scopedHasReportedTokens}
                    scopedRollups={vm.scopedRollups}
                    scopedLocalSavings={vm.scopedLocalSavings}
                    heroIconId={vm.heroIconId}
                    scopedRuntimeStatus={vm.scopedRuntimeStatus}
                    budgetRevision={status.usage?.budget?.revision}
                    healthyServicesCount={vm.healthyServicesCount}
                    totalServiceRowsCount={vm.totalServicesCount}
                    cost30dDisplay={vm.cost30dDisplay}
                    costTodayDisplay={vm.costTodayDisplay}
                    scopedHistoryDaysCount={vm.scopedHistoryDays.length}
                    sparkline={vm.sparkline}
                    hoveredBar={hoveredBar}
                    locale={locale}
                    t={t}
                    onSelectOverviewNav={(nav) => {
                      setOverviewNav(nav);
                      if (nav === "models" || nav === "recent") {
                        setUsageTab(nav);
                        setBreakdownExpanded(true);
                      }
                    }}
                    onSelectProvider={setSelectedProvider}
                    onSelectRange={setOverviewRange}
                    onSelectShareRange={setShareRange}
                    onSelectHeatmapMode={setHeatmapMode}
                    onCycleSpeedTheme={cycleSpeedTheme}
                    onHoverCell={setHoveredCell}
                    onHoverBar={setHoveredBar}
                  />

                  <DynamicIslandBreakdownSection
                    panelId={panelId}
                    usageTab={usageTab}
                    breakdownExpanded={breakdownExpanded}
                    freshness={vm.freshness}
                    failedProviders={vm.failedProviders}
                    pricedModelCount={vm.pricedModelCount}
                    isCached={vm.isCached}
                    cacheAt={vm.cacheAt}
                    failureSource={vm.failureSource}
                    usageAvailable={vm.usageAvailable}
                    usageMessage={vm.usageMessage}
                    todayCostTitle={vm.todayCostTitle}
                    scopedTokenSummary={vm.scopedTokenSummary}
                    scopedCostLabel={vm.scopedCostLabel}
                    scopedLocalSavings={vm.scopedLocalSavings}
                    scopedHasReportedTokens={vm.scopedHasReportedTokens}
                    scopedTotals={vm.scopedTotals}
                    scopedTotalTokens={vm.scopedTotalTokens}
                    scopedInputShare={vm.scopedInputShare}
                    scopedModels={vm.scopedModels}
                    scopedRecentCalls={vm.scopedRecentCalls}
                    recentCallsCount={vm.recentCalls.length}
                    scopedHistoryDays={vm.scopedHistoryDays}
                    historySeries={vm.historySeries}
                    historyRange={historyRange}
                    historyMetric={historyMetric}
                    onSelectHistoryRange={setHistoryRange}
                    onSelectHistoryMetric={setHistoryMetric}
                    effectiveProvider={vm.effectiveProvider}
                    isProviderScoped={vm.isProviderScoped}
                    selectedScopeLabel={vm.selectedScopeLabel}
                    usage={status.usage}
                    pricing={status.pricing}
                    refreshing={status.refreshing}
                    refreshingPricing={refreshingPricing}
                    locale={locale}
                    t={t}
                    meterSeparator={<span className="os-island-meter-sep" aria-hidden="true">·</span>}
                    formatPricingTime={vm.formatPricingTime}
                    onToggleBreakdown={(defaultOpen) => setBreakdownExpanded((prev) => !(prev ?? defaultOpen))}
                    onSelectUsageTab={(tab) => {
                      setUsageTab(tab);
                      setBreakdownExpanded(true);
                    }}
                    onRetryStatus={status.retry}
                    onRefreshPricing={refreshPricing}
                  />
                </div>

                <DynamicIslandServicesAndFooter
                  serviceRows={vm.serviceRows}
                  selectedItemId={selectedItemId}
                  servicesSectionRef={servicesSectionRef}
                  usage={status.usage}
                  pricing={status.pricing}
                  refreshing={status.refreshing}
                  refreshingPricing={refreshingPricing}
                  startingService={status.startingService}
                  serviceActionErrors={serviceActionErrors}
                  usageAvailable={vm.usageAvailable}
                  freshness={vm.freshness}
                  isCached={vm.isCached}
                  lastSyncAt={vm.lastSyncAt}
                  sinceTime={vm.sinceTime}
                  locale={locale}
                  t={t}
                  formatPricingTime={vm.formatPricingTime}
                  onSelectServiceItem={setSelectedItemId}
                  onRetryStatus={status.retry}
                  onStartService={handleStartService}
                  onRefreshPricing={refreshPricing}
                  onJumpToSettings={jumpToSettings}
                />
              </div>
          </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function StatusDots() {
  const { t } = useUiPreferences();
  const status = useSystemStatus();
  const [zhState, enState] = healthLabel[status.overall] ?? healthLabel.unknown;
  return (
    <button
      type="button"
      className="os-status-dots"
      aria-label={t(`系统状态：${zhState}`, `System status: ${enState}`)}
      title={t("查看服务、CLI 与模型状态", "View services, CLI and model status")}
      onClick={() => window.dispatchEvent(new window.Event(OPEN_STATUS_EVENT))}
    >
      <Dot health={status.overall} />
    </button>
  );
}
