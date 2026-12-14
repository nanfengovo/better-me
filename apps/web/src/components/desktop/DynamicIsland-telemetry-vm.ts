import { formatUsdCost, summarizeUsageCost } from "@better-me/core";
import { useMemo } from "react";
import type { UiTranslator } from "../../lib/ui-preferences";
import { currentServiceStatuses, formatTokens, type DailyUsageHistory, type ModelUsage, type RecentModelCall, type StatusItem } from "../../services/system-status-client";
import type { useSystemStatus } from "../../lib/use-system-status";
import {
  buildCostSparkline,
  buildProviderOverviewCards,
  buildProviderScopes,
  buildTokenHeatmap,
  buildUsageHistorySeries,
  computeOverviewBentoMetrics,
  computeQuotaSummary,
  computeSourceShares,
  computeTokenHorizons,
  computeTokenRollups,
  inferProviderKey,
  projectHistoryForProvider,
  providerIconId,
  type HeatmapMode,
  type HistoryRangeId,
  type OverviewBentoMetrics,
  type OverviewRangeId,
  type ProviderOverviewCard,
  type ProviderScopeId,
  type ShareRangeId,
  type SourceShareBreakdown,
  type SparklineBar,
  type TokenHeatmapData,
  type TokenHorizons,
  type UsageHistorySeries,
} from "./dynamic-island-analytics";
import { healthLabel } from "./DynamicIsland-helpers";

const NO_RECENT_CALLS: RecentModelCall[] = [];
const NO_MODELS: ModelUsage[] = [];
const NO_HISTORY: DailyUsageHistory[] = [];
const NO_ACTIVE: ReadonlyArray<{ label: string; startedAt: string; source?: ModelUsage["source"] }> = [];
const EMPTY_SPARKLINE: SparklineBar[] = [];
const EMPTY_HEATMAP: TokenHeatmapData = { columns: [], monthTicks: [], activeDays: 0, maxValue: 0, totalTokens: 0 };
const EMPTY_OVERVIEW: OverviewBentoMetrics = {
  range: "all",
  callsCount: 0,
  failuresCount: 0,
  reliabilityPct: null,
  totalTokens: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  hasMeteredTokens: false,
  inputSharePct: 0,
  outputSharePct: 0,
  cacheHitPct: null,
  activeDays: 0,
  topModelLabel: null,
  faustCopiesLabel: "0",
};

const EMPTY_HORIZONS: TokenHorizons = { day1: 0, week1: 0, month1: 0, total: 0 };
const EMPTY_SHARES: SourceShareBreakdown = { range: "30d", items: [], totalTokens: 0, totalCalls: 0, usesCallWeight: false };
const EMPTY_CARDS: ProviderOverviewCard[] = [];
const EMPTY_HISTORY_SERIES: UsageHistorySeries = {
  range: "30d",
  days: [],
  providers: [],
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalTokens: 0,
  totalCalls: 0,
  totalCostUsd: null,
  activeDays: 0,
};

const USAGE_MESSAGES: Record<string, [string, string]> = {
  loading: ["正在读取用量…", "Loading usage…"],
  unauthorized: ["登录已失效，请重新登录", "Session expired. Sign in again."],
  unavailable: ["服务不可达，用量未知", "Service unavailable; usage unknown"],
  error: ["读取失败，请重试（不是零用量）", "Failed to load. Retry; this is not zero usage."],
  stale: ["刷新失败，下方为上次读取的数据", "Refresh failed; showing previously loaded data"],
  unknown: ["用量尚未读取", "Usage has not been read"],
};

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  openai: "OpenAI",
  deepseek: "DeepSeek",
  gemini: "Gemini",
  anthropic: "Anthropic",
  registry: "models.dev",
  openrouter: "OpenRouter",
};

export function useDynamicIslandTelemetryViewModel({
  status,
  selectedProvider,
  overviewRange,
  shareRange = "30d",
  historyRange = "30d",
  heatmapMode,
  clockTick,
  panelMounted,
  locale,
  t,
}: {
  status: ReturnType<typeof useSystemStatus>;
  selectedProvider: ProviderScopeId;
  overviewRange: OverviewRangeId;
  shareRange?: ShareRangeId;
  historyRange?: HistoryRangeId;
  heatmapMode: HeatmapMode;
  clockTick: number;
  panelMounted: boolean;
  locale: string;
  t: UiTranslator;
}) {
  const active = status.usage?.active[0];
  const totalTokens = status.totals.input + status.totals.output;
  const usageAvailable = Boolean(status.usage);
  const hasReportedTokens = Boolean(
    status.usage && (!status.usage.models.length || status.usage.models.some((model) => model.metered)),
  );
  const tokenSummary = hasReportedTokens ? formatTokens(totalTokens) : "—";
  const { totalEstimatedUsd, hasPlanEquivalent, allLocalFree, unpricedMeteredCount, localReferenceUsd } = status.costSummary;
  const { freshness, failedProviders, oldestCachedAt, pricedModelCount } = status.costSummary;
  const isCached = freshness === "cached_fallback" || freshness === "seed_fallback";
  const failedNames = failedProviders.map((provider) => PROVIDER_DISPLAY_NAMES[provider] ?? provider).join(t("、", ", "));
  const sources = Object.values(status.pricing?.sources ?? {});
  const formatPricingTime = (iso: string) =>
    new Date(iso).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  const cacheAt =
    sources
      .filter((source) => failedProviders.includes(source.provider))
      .flatMap((source) => (source.lastSuccessAt ? [source.lastSuccessAt] : []))
      .sort()[0] ?? oldestCachedAt;
  const lastSyncAt = sources
    .filter((source) => source.status === "ok" && source.provider !== "registry" && source.provider !== "openrouter")
    .flatMap((source) => (source.lastSuccessAt ? [source.lastSuccessAt] : []))
    .sort()
    .at(-1);
  const failureSource = failedNames ? t(`（${failedNames}）`, ` (${failedNames})`) : "";
  const cachedSuffix = isCached ? t("（缓存单价）", " (cached)") : "";
  const partialCost = unpricedMeteredCount > 0;
  const missingRates = t("部分已计量模型的单价未收录", "Some metered models have no listed rate");
  const planDetail = t("套餐覆盖的用量，按 API 单价折算", "Usage covered by the plan, valued at API list rates");
  const compactCost = totalEstimatedUsd === null ? "" : formatUsdCost(totalEstimatedUsd, { compact: true });
  const pillCost =
    !hasReportedTokens || totalEstimatedUsd === null
      ? ""
      : allLocalFree
        ? localReferenceUsd >= 0.001
          ? t(`本地·省${formatUsdCost(localReferenceUsd, { compact: true })}`, `Local · save ${formatUsdCost(localReferenceUsd, { compact: true })}`)
          : t("本地", "Local")
        : `${hasPlanEquivalent ? "≈" : ""}${compactCost}${partialCost ? "+" : ""}`;
  const todayCostTitle = [hasPlanEquivalent ? planDetail : "", partialCost ? missingRates : ""].filter(Boolean).join(" · ");
  const usageMessage = USAGE_MESSAGES[status.usageState];

  const [zhState, enState] = healthLabel[status.overall] ?? healthLabel.unknown;
  const summaryText = status.loading
    ? t("检查中", "Checking")
    : status.issues.length
      ? t(`${status.issues.length} 项异常`, `${status.issues.length} issue${status.issues.length > 1 ? "s" : ""}`)
      : t(zhState, enState);
  const serviceRows: StatusItem[] = useMemo(
    () => status.groups.flatMap((group) => group.items),
    [status.groups],
  );
  const allModels = status.usage?.models ?? NO_MODELS;
  const allActive = status.usage?.active ?? NO_ACTIVE;
  const services = useMemo(() => currentServiceStatuses(serviceRows), [serviceRows]);
  const healthyServicesCount = services.filter((item) => item.standby || item.health === "ok").length;
  const topModel = allModels[0];
  const sinceTime = status.usage?.since
    ? new Date(status.usage.since).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : null;

  const usageHistory = status.usage?.history ?? NO_HISTORY;
  const providerScopes = useMemo(
    () => buildProviderScopes(allModels, serviceRows, usageHistory),
    [allModels, serviceRows, usageHistory],
  );
  const effectiveProvider: ProviderScopeId = useMemo(
    () => (providerScopes.some((s) => s.id === selectedProvider) ? selectedProvider : "all"),
    [providerScopes, selectedProvider],
  );
  const selectedScope = providerScopes.find((s) => s.id === effectiveProvider) ?? providerScopes[0];
  const scopedModels = useMemo(() => {
    return effectiveProvider === "all" ? allModels : allModels.filter((m) => inferProviderKey(m.label, m.source) === effectiveProvider);
  }, [allModels, effectiveProvider]);
  const scopedTotals = useMemo(
    () =>
      effectiveProvider === "all"
        ? status.totals
        : scopedModels.reduce(
            (sum, m) => ({
              input: sum.input + m.inputTokens,
              output: sum.output + m.outputTokens,
              calls: sum.calls + m.calls,
            }),
            { input: 0, output: 0, calls: 0 },
          ),
    [effectiveProvider, status.totals, scopedModels],
  );
  const scopedCostSummary = useMemo(
    () =>
      effectiveProvider === "all"
        ? status.costSummary
        : summarizeUsageCost(scopedModels, status.usage?.telemetry, status.pricing),
    [effectiveProvider, status.costSummary, scopedModels, status.usage?.telemetry, status.pricing],
  );
  const scopedTotalTokens = scopedTotals.input + scopedTotals.output;
  const scopedInputShare = scopedTotalTokens > 0 ? Math.round((scopedTotals.input / scopedTotalTokens) * 100) : 0;
  const scopedHasReportedTokens = Boolean(
    status.usage && (!scopedModels.length ? hasReportedTokens : scopedModels.some((m) => m.metered)),
  );
  const scopedTokenSummary = scopedHasReportedTokens ? formatTokens(scopedTotalTokens) : "—";
  const scopedCostLabel = useMemo(() => {
    const c = scopedCostSummary;
    const parts = [
      c.hasApiCost ? t(`约 ${formatUsdCost(c.apiCostUsd)}`, `~${formatUsdCost(c.apiCostUsd)}`) : "",
      c.hasPlanEquivalent ? t(`折合 ${formatUsdCost(c.planEquivalentUsd)}`, `~${formatUsdCost(c.planEquivalentUsd)} eq.`) : "",
      c.allLocalFree ? t("本地 $0.00", "Local $0.00") : "",
    ].filter(Boolean).join(" · ");
    const partial = c.unpricedMeteredCount > 0;
    if (parts) return `${parts}${partial ? "+" : ""}`;
    if (scopedHasReportedTokens && scopedTotalTokens > 0 && partial) return t("未收录单价", "Rate N/A");
    return "";
  }, [scopedCostSummary, scopedHasReportedTokens, scopedTotalTokens, t]);
  const scopedLocalSavings = useMemo(() => {
    const c = scopedCostSummary;
    if (!c.hasLocalReference || (!c.allLocalFree && c.localReferenceUsd <= 0)) return "";
    return c.allLocalFree
      ? t(`省约 ${formatUsdCost(c.localReferenceUsd)}`, `Saved ~${formatUsdCost(c.localReferenceUsd)}`)
      : t(`本地省 ${formatUsdCost(c.localReferenceUsd)}`, `Local saved ${formatUsdCost(c.localReferenceUsd)}`);
  }, [scopedCostSummary, t]);

  const usageDay = status.usage?.day ?? "";
  const isProviderScoped = effectiveProvider !== "all";
  const selectedScopeLabel = selectedScope ? t(selectedScope.label, selectedScope.enLabel) : "";
  const scopedActive = useMemo(() => {
    return isProviderScoped ? allActive.find((a) => inferProviderKey(a.label, a.source) === effectiveProvider) : allActive[0];
  }, [allActive, isProviderScoped, effectiveProvider]);
  const scopedHistoryProjection = useMemo(
    () => projectHistoryForProvider(usageHistory, effectiveProvider, usageDay),
    [usageHistory, effectiveProvider, usageDay],
  );
  const scopedHistory = scopedHistoryProjection.entries;
  const legacyHistoryNote = scopedHistoryProjection.hasLegacyUnattributedDays
    ? t("更早的历史按全账号归档，未混入当前单引擎统计", "Older unsplit account history is excluded from single-engine totals")
    : undefined;
  const scopedRollups = useMemo(
    () => computeTokenRollups(scopedModels, scopedHistory, usageDay, scopedCostSummary.totalEstimatedUsd),
    [scopedModels, scopedHistory, usageDay, scopedCostSummary.totalEstimatedUsd],
  );
  const hasAccountDailyCap =
    status.usage?.budget?.maxCallsPerDay !== null &&
    status.usage?.budget?.maxCallsPerDay !== undefined &&
    status.usage.budget.maxCallsPerDay > 0;
  const quota = useMemo(
    () =>
      computeQuotaSummary(
        isProviderScoped && !hasAccountDailyCap ? undefined : status.usage?.budget,
        isProviderScoped && !hasAccountDailyCap ? scopedTotals.calls : status.totals.calls,
        new Date(clockTick),
        locale,
      ),
    [isProviderScoped, hasAccountDailyCap, status.usage?.budget, scopedTotals.calls, status.totals.calls, clockTick, locale],
  );
  const sparkline = useMemo(
    () =>
      panelMounted
        ? buildCostSparkline(scopedHistory, usageDay, scopedCostSummary.totalEstimatedUsd ?? 0, scopedTotalTokens)
        : EMPTY_SPARKLINE,
    [panelMounted, scopedHistory, usageDay, scopedCostSummary.totalEstimatedUsd, scopedTotalTokens],
  );
  const heatmap = useMemo(
    () =>
      panelMounted
        ? buildTokenHeatmap(scopedHistory, usageDay, scopedTotalTokens, scopedTotals.calls, heatmapMode, locale)
        : EMPTY_HEATMAP,
    [panelMounted, scopedHistory, usageDay, scopedTotalTokens, scopedTotals.calls, heatmapMode, locale],
  );
  const overview = useMemo(
    () =>
      panelMounted
        ? computeOverviewBentoMetrics(scopedModels, scopedHistory, usageDay, overviewRange, status.usage?.telemetry)
        : EMPTY_OVERVIEW,
    [panelMounted, scopedModels, scopedHistory, usageDay, overviewRange, status.usage?.telemetry],
  );
  const scopedHistoryDays = useMemo(() => {
    if (!isProviderScoped) return usageHistory ?? [];
    const list = [...scopedHistory];
    if (usageDay && scopedTotals.calls > 0) {
      const todayIdx = list.findIndex((entry) => entry.day === usageDay);
      const liveToday = {
        day: usageDay,
        calls: scopedTotals.calls,
        failures: scopedModels.reduce((sum, m) => sum + m.failures, 0),
        inputTokens: scopedTotals.input,
        outputTokens: scopedTotals.output,
        ...(scopedCostSummary.totalEstimatedUsd !== null ? { estimatedCostUsd: scopedCostSummary.totalEstimatedUsd } : {}),
      };
      if (todayIdx >= 0) list[todayIdx] = liveToday;
      else list.push(liveToday);
    }
    return list.sort((a, b) => a.day.localeCompare(b.day));
  }, [isProviderScoped, usageHistory, scopedHistory, usageDay, scopedTotals, scopedModels, scopedCostSummary.totalEstimatedUsd]);

  const scopedRuntimeStatus = useMemo(() => {
    if (!isProviderScoped) return undefined;
    return serviceRows.find((row) => {
      if (!row.id.startsWith("runtime:")) return false;
      const rawId = row.inspector?.runtimeId ?? row.id.slice("runtime:".length);
      return inferProviderKey(rawId || row.label) === effectiveProvider;
    });
  }, [isProviderScoped, serviceRows, effectiveProvider]);

  const cost30dDisplay = useMemo(() => {
    if (!usageAvailable) return "—";
    if (scopedRollups.last30dCostUsd !== null) return formatUsdCost(scopedRollups.last30dCostUsd);
    if (scopedCostSummary.allLocalFree) return t("本地 $0.00", "Local $0.00");
    if (scopedModels.length === 0 && scopedHistory.length === 0) return "$0.00";
    if (scopedCostSummary.unpricedMeteredCount > 0) return t("未定价", "N/A");
    return "—";
  }, [usageAvailable, scopedRollups.last30dCostUsd, scopedCostSummary.allLocalFree, scopedCostSummary.unpricedMeteredCount, scopedModels.length, scopedHistory.length, t]);

  const costTodayDisplay = useMemo(() => {
    if (!usageAvailable) return "—";
    if (scopedCostSummary.totalEstimatedUsd !== null) return formatUsdCost(scopedCostSummary.totalEstimatedUsd);
    if (scopedCostSummary.allLocalFree) return t("本地 $0.00", "Local $0.00");
    if (scopedModels.length === 0) return "$0.00";
    if (scopedCostSummary.unpricedMeteredCount > 0) return t("未定价", "N/A");
    return "—";
  }, [usageAvailable, scopedCostSummary.totalEstimatedUsd, scopedCostSummary.allLocalFree, scopedCostSummary.unpricedMeteredCount, scopedModels.length, t]);

  const heroIconId =
    isProviderScoped && selectedScope
      ? selectedScope.iconId
      : active?.label
        ? providerIconId(active.label, active.source)
        : topModel
          ? providerIconId(topModel.label, topModel.source)
          : "antigravity";

  const recentCalls = status.usage?.recentCalls ?? NO_RECENT_CALLS;
  const scopedRecentCalls = useMemo(
    () => (effectiveProvider === "all" ? recentCalls : recentCalls.filter((call) => inferProviderKey(call.label, call.source) === effectiveProvider)),
    [recentCalls, effectiveProvider],
  );
  const showsPillCost = hasReportedTokens && totalEstimatedUsd !== null;

  const tokenHorizons = useMemo(
    () =>
      panelMounted
        ? computeTokenHorizons(allModels, usageHistory, usageDay)
        : EMPTY_HORIZONS,
    [panelMounted, allModels, usageHistory, usageDay],
  );

  const sourceShares = useMemo(
    () =>
      panelMounted
        ? computeSourceShares(allModels, usageHistory, usageDay, shareRange, inferProviderKey)
        : EMPTY_SHARES,
    [panelMounted, allModels, usageHistory, usageDay, shareRange],
  );

  const providerOverviewCards = useMemo(
    () =>
      panelMounted
        ? buildProviderOverviewCards({
            providerScopes,
            models: allModels,
            history: usageHistory,
            todayDay: usageDay,
            serviceRows,
            telemetry: status.usage?.telemetry,
            recentCalls,
            active: allActive,
            pricing: status.pricing,
            locale,
            inferProvider: inferProviderKey,
            formatTokensShort: formatTokens,
          })
        : EMPTY_CARDS,
    [
      panelMounted,
      providerScopes,
      allModels,
      usageHistory,
      usageDay,
      serviceRows,
      status.usage?.telemetry,
      recentCalls,
      allActive,
      status.pricing,
      locale,
    ],
  );

  const historySeries = useMemo(
    () =>
      panelMounted
        ? buildUsageHistorySeries({
            history: usageHistory,
            models: allModels,
            recentCalls,
            todayDay: usageDay,
            todayCostUsd: scopedCostSummary.totalEstimatedUsd,
            range: historyRange,
            effectiveProvider,
            locale,
            telemetry: status.usage?.telemetry,
            pricing: status.pricing,
            inferProvider: inferProviderKey,
          })
        : EMPTY_HISTORY_SERIES,
    [
      panelMounted,
      usageHistory,
      allModels,
      recentCalls,
      usageDay,
      scopedCostSummary.totalEstimatedUsd,
      historyRange,
      effectiveProvider,
      locale,
      status.usage?.telemetry,
      status.pricing,
    ],
  );

  const speedMetrics = useMemo(() => {
    const rates: number[] = [];
    let sumOut = 0;
    let sumMs = 0;
    let peakRate: number | undefined;
    let latestRate: number | undefined;
    for (let i = 0; i < scopedRecentCalls.length; i++) {
      const c = scopedRecentCalls[i]!;
      if (!c.ok || !c.outputTokens || c.durationMs <= 0) continue;
      const rate = (c.outputTokens * 1000) / c.durationMs;
      if (!Number.isFinite(rate) || rate <= 0) continue;
      if (latestRate === undefined) latestRate = rate;
      rates.push(rate);
      sumOut += c.outputTokens;
      sumMs += c.durationMs;
      if (peakRate === undefined || rate > peakRate) peakRate = rate;
    }
    const avgRate = sumMs > 0 && sumOut > 0 ? (sumOut * 1000) / sumMs : undefined;
    let avgLatencyMs: number | undefined;
    if (scopedModels.length > 0 && status.usage?.telemetry) {
      let totDur = 0;
      let totCalls = 0;
      for (const m of scopedModels) {
        const tel = status.usage.telemetry[m.label];
        if (tel && tel.totalDurationMs > 0 && m.calls > 0) {
          totDur += tel.totalDurationMs;
          totCalls += m.calls;
        }
      }
      if (totCalls > 0) avgLatencyMs = totDur / totCalls;
    }
    return {
      latestRate,
      avgRate,
      peakRate,
      avgLatencyMs,
      speedSeries: rates.slice(0, 16).reverse(),
      billingTierLabel: scopedCostSummary.allLocalFree
        ? t("本地免费推理", "Local Free")
        : scopedCostSummary.hasPlanEquivalent && !scopedCostSummary.hasApiCost
          ? t("订阅套餐", "Subscription Plan")
          : scopedCostSummary.hasApiCost
            ? t("API 按量计费", "API Pay-as-you-go")
            : t("待机引擎", "Standby Engine"),
    };
  }, [scopedRecentCalls, scopedModels, status.usage?.telemetry, scopedCostSummary, t]);

  return {
    active,
    usageAvailable,
    tokenSummary,
    freshness,
    failedProviders,
    pricedModelCount,
    isCached,
    cacheAt,
    lastSyncAt,
    failureSource,
    cachedSuffix,
    pillCost,
    todayCostTitle,
    usageMessage,
    summaryText,
    serviceRows,
    healthyServicesCount,
    totalServicesCount: services.length,
    topModel,
    sinceTime,
    providerScopes,
    effectiveProvider,
    scopedModels,
    scopedTotals,
    scopedTotalTokens,
    scopedInputShare,
    scopedHasReportedTokens,
    scopedTokenSummary,
    scopedCostLabel,
    scopedLocalSavings,
    isProviderScoped,
    selectedScopeLabel,
    scopedActive,
    legacyHistoryNote,
    scopedRollups,
    quota,
    sparkline,
    heatmap,
    overview,
    scopedHistoryDays,
    scopedRuntimeStatus,
    cost30dDisplay,
    costTodayDisplay,
    heroIconId,
    recentCalls,
    scopedRecentCalls,
    showsPillCost,
    tokenHorizons,
    sourceShares,
    providerOverviewCards,
    historySeries,
    speedMetrics,
    formatPricingTime,
  };
}
