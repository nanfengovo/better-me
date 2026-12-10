import { formatUsdCost, summarizeUsageCost } from "@better-me/core";
import { useMemo } from "react";
import type { UiTranslator } from "../../lib/ui-preferences";
import { currentServiceStatuses, formatTokens, type RecentModelCall, type StatusItem } from "../../services/system-status-client";
import type { useSystemStatus } from "../../lib/use-system-status";
import {
  buildCostSparkline,
  buildProviderScopes,
  buildTokenHeatmap,
  computeOverviewBentoMetrics,
  computeQuotaSummary,
  computeTokenRollups,
  inferProviderKey,
  projectHistoryForProvider,
  providerIconId,
  type HeatmapMode,
  type OverviewBentoMetrics,
  type OverviewRangeId,
  type ProviderScopeId,
  type SparklineBar,
  type TokenHeatmapData,
} from "./dynamic-island-analytics";
import { healthLabel } from "./DynamicIsland-helpers";

const NO_RECENT_CALLS: RecentModelCall[] = [];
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
  heatmapMode,
  clockTick,
  panelMounted,
  locale,
  t,
}: {
  status: ReturnType<typeof useSystemStatus>;
  selectedProvider: ProviderScopeId;
  overviewRange: OverviewRangeId;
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

  const [zhState, enState] = healthLabel[status.overall];
  const summaryText = status.loading
    ? t("检查中", "Checking")
    : status.issues.length
      ? t(`${status.issues.length} 项异常`, `${status.issues.length} issue${status.issues.length > 1 ? "s" : ""}`)
      : t(zhState, enState);
  const serviceRows: StatusItem[] = status.groups.flatMap((group) => group.items);
  const services = currentServiceStatuses(serviceRows);
  const healthyServicesCount = services.filter((item) => item.standby || item.health === "ok").length;
  const topModel = status.usage?.models[0];
  const sinceTime = status.usage?.since
    ? new Date(status.usage.since).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : null;

  const providerScopes = useMemo(
    () => buildProviderScopes(status.usage?.models ?? [], serviceRows),
    [status.usage?.models, serviceRows],
  );
  const effectiveProvider: ProviderScopeId = useMemo(
    () => (providerScopes.some((s) => s.id === selectedProvider) ? selectedProvider : "all"),
    [providerScopes, selectedProvider],
  );
  const selectedScope = providerScopes.find((s) => s.id === effectiveProvider) ?? providerScopes[0];
  const scopedModels = useMemo(() => {
    const all = status.usage?.models ?? [];
    return effectiveProvider === "all" ? all : all.filter((m) => inferProviderKey(m.label) === effectiveProvider);
  }, [status.usage?.models, effectiveProvider]);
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

  const usageHistory = status.usage?.history;
  const usageDay = status.usage?.day ?? "";
  const isProviderScoped = effectiveProvider !== "all";
  const selectedScopeLabel = selectedScope ? t(selectedScope.label, selectedScope.enLabel) : "";
  const scopedActive = useMemo(() => {
    const list = status.usage?.active ?? [];
    return isProviderScoped ? list.find((a) => inferProviderKey(a.label) === effectiveProvider) : list[0];
  }, [status.usage?.active, isProviderScoped, effectiveProvider]);
  const scopedHistoryProjection = useMemo(
    () => projectHistoryForProvider(usageHistory ?? [], effectiveProvider, usageDay),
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
        ? providerIconId(active.label)
        : topModel
          ? providerIconId(topModel.label)
          : "antigravity";

  const recentCalls = status.usage?.recentCalls ?? NO_RECENT_CALLS;
  const scopedRecentCalls = useMemo(
    () => (effectiveProvider === "all" ? recentCalls : recentCalls.filter((call) => inferProviderKey(call.label) === effectiveProvider)),
    [recentCalls, effectiveProvider],
  );
  const showsPillCost = hasReportedTokens && totalEstimatedUsd !== null;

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
    formatPricingTime,
  };
}
