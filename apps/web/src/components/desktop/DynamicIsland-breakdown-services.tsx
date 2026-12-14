import { estimateModelCost, formatUsdCost, type PricingCatalogSnapshot } from "@better-me/core";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { ChevronRight, RefreshCw, Settings } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { SettingsSection } from "../../lib/settings-navigation";
import {
  currentServiceStatuses,
  formatDurationMs,
  formatTokens,
  type DailyUsageHistory,
  type ModelUsage,
  type RecentModelCall,
  type StartableServiceId,
  type StatusItem,
  type UsageSnapshot,
} from "../../services/system-status-client";
import { AgentBrandIcon } from "../AgentBrandIcon";
import {
  Dot,
  DynamicIslandServiceInspector,
  describeModelCost,
  formatServiceRowDisplay,
  kindLabel,
  statusBadge,
} from "./DynamicIsland-helpers";
import type {
  HistoryMetricId,
  HistoryRangeId,
  ProviderScopeId,
  UsageHistorySeries,
} from "./dynamic-island-analytics";
import { DynamicIslandHistoryPanel } from "./DynamicIsland-history-panel";

export type UsageViewTab = "models" | "recent" | "history";

export interface DynamicIslandBreakdownAndServicesProps {
  panelId: string;
  usageTab: UsageViewTab;
  breakdownExpanded: boolean | null;
  freshness: string;
  failedProviders: readonly string[];
  pricedModelCount: number;
  isCached: boolean;
  cacheAt?: string;
  failureSource: string;
  lastSyncAt?: string;
  sinceTime: string | null;
  usageAvailable: boolean;
  usageMessage?: [string, string];
  todayCostTitle: string;
  scopedTokenSummary: string;
  scopedCostLabel: string;
  scopedLocalSavings: string;
  scopedHasReportedTokens: boolean;
  scopedTotals: { input: number; output: number; calls: number };
  scopedTotalTokens: number;
  scopedInputShare: number;
  scopedModels: readonly ModelUsage[];
  scopedRecentCalls: readonly RecentModelCall[];
  recentCallsCount: number;
  scopedHistoryDays: readonly DailyUsageHistory[];
  historySeries: UsageHistorySeries;
  historyRange: HistoryRangeId;
  historyMetric: HistoryMetricId;
  onSelectHistoryRange: (range: HistoryRangeId) => void;
  onSelectHistoryMetric: (metric: HistoryMetricId) => void;
  effectiveProvider: ProviderScopeId;
  isProviderScoped: boolean;
  selectedScopeLabel: string;
  usage: UsageSnapshot | null | undefined;
  pricing: PricingCatalogSnapshot | undefined;
  refreshing: boolean;
  refreshingPricing: boolean;
  startingService?: StartableServiceId | null;
  serviceActionErrors?: Partial<Record<StartableServiceId, string>>;
  serviceRows: readonly StatusItem[];
  selectedItemId: string | null;
  servicesSectionRef: RefObject<HTMLElement | null>;
  locale: string;
  t: UiTranslator;
  meterSeparator?: ReactNode;
  formatPricingTime: (iso: string) => string;
  onToggleBreakdown: (defaultOpen: boolean) => void;
  onSelectUsageTab: (tab: UsageViewTab) => void;
  onSelectServiceItem: (id: string | null) => void;
  onRetryStatus: () => Promise<unknown>;
  onStartService?: (service: StartableServiceId) => Promise<void>;
  onRefreshPricing?: (opts: { force?: boolean; reason: string }) => Promise<void>;
  onJumpToSettings: (section?: SettingsSection) => void;
}

export function DynamicIslandBreakdownSection({
  panelId,
  usageTab,
  breakdownExpanded,
  freshness,
  failedProviders,
  pricedModelCount,
  isCached,
  cacheAt,
  failureSource,
  usageAvailable,
  usageMessage,
  todayCostTitle,
  scopedTokenSummary,
  scopedCostLabel,
  scopedLocalSavings,
  scopedHasReportedTokens,
  scopedTotals,
  scopedTotalTokens,
  scopedInputShare,
  scopedModels,
  scopedRecentCalls,
  recentCallsCount,
  scopedHistoryDays,
  historySeries,
  historyRange,
  historyMetric,
  onSelectHistoryRange,
  onSelectHistoryMetric,
  effectiveProvider,
  isProviderScoped,
  selectedScopeLabel,
  usage,
  pricing,
  refreshing,
  refreshingPricing,
  locale,
  t,
  meterSeparator,
  formatPricingTime,
  onToggleBreakdown,
  onSelectUsageTab,
  onRetryStatus,
  onRefreshPricing,
}: Omit<
  DynamicIslandBreakdownAndServicesProps,
  "lastSyncAt" | "sinceTime" | "serviceRows" | "selectedItemId" | "servicesSectionRef" | "onSelectServiceItem" | "onJumpToSettings"
>) {
  const hasPricingAlert =
    freshness === "cached_fallback" ||
    failedProviders.includes("openrouter") ||
    failedProviders.includes("registry") ||
    (freshness === "seed_fallback" && pricedModelCount > 0);
  const defaultBreakdownOpen = scopedModels.length > 0 || Boolean(usageMessage) || hasPricingAlert;
  const showBreakdownBody = breakdownExpanded ?? defaultBreakdownOpen;

  return (
    <section className="os-island-section os-island-breakdown-section" aria-label={t("今日模型用量", "Today's model usage")}>
      <header className="os-island-section-head">
        <button
          type="button"
          className="os-island-breakdown-toggle"
          aria-expanded={showBreakdownBody}
          onClick={() => onToggleBreakdown(defaultBreakdownOpen)}
        >
          <span>{t("今日已上报 Token", "Reported tokens today")}</span>
          <ChevronRight size={12} className="os-island-row-chevron" data-open={showBreakdownBody || undefined} aria-hidden="true" />
        </button>
        <div className="os-island-view-tabs" role="tablist" aria-label={t("遥测统计视角", "Telemetry views")}>
          <button
            type="button"
            role="tab"
            id={`${panelId}-tab-models`}
            aria-controls={`${panelId}-panel-models`}
            aria-selected={usageTab === "models"}
            className={`os-island-view-tab ${usageTab === "models" ? "is-active" : ""}`}
            onClick={() => onSelectUsageTab("models")}
          >
            {t("按 Agent", "Agents")}
          </button>
          <button
            type="button"
            role="tab"
            id={`${panelId}-tab-recent`}
            aria-controls={`${panelId}-panel-recent`}
            aria-selected={usageTab === "recent"}
            className={`os-island-view-tab ${usageTab === "recent" ? "is-active" : ""}`}
            onClick={() => onSelectUsageTab("recent")}
          >
            {t("最近调用", "Recent")}
            {scopedRecentCalls.length > 0 && <small>{scopedRecentCalls.length}</small>}
          </button>
          <button
            type="button"
            role="tab"
            id={`${panelId}-tab-history`}
            aria-controls={`${panelId}-panel-history`}
            aria-selected={usageTab === "history"}
            className={`os-island-view-tab ${usageTab === "history" ? "is-active" : ""}`}
            onClick={() => onSelectUsageTab("history")}
          >
            {t("历史", "History")}
          </button>
        </div>
      </header>
      <div className="os-island-surface os-island-usage-card" data-collapsed={!showBreakdownBody || undefined}>
        {usageMessage && (
          <p className="os-island-usage-alert" role="status">
            {t(...usageMessage)}{" "}
            <button type="button" disabled={refreshing} onClick={() => void onRetryStatus()}>
              {t("重试", "Retry")}
            </button>
          </p>
        )}
        <div className="os-island-meter-summary">
          <div className="os-island-meter-total">
            <strong>{scopedTokenSummary}</strong>
            <span>tokens</span>
            {scopedCostLabel && <span className="os-island-meter-cost" title={todayCostTitle || undefined}>{scopedCostLabel}</span>}
            {scopedLocalSavings && (
              <span
                className="os-island-local-savings"
                title={t("本地推理实际 $0.00，按云端参考价估算", "Actual local cost $0.00, compared with cloud reference rates")}
              >
                {scopedLocalSavings}
              </span>
            )}
            {scopedCostLabel && isCached && (
              <span className="os-island-pricing-badge" data-freshness={freshness}>
                {freshness === "cached_fallback" ? t("缓存单价", "Cached") : t("内置缓存", "Seed cache")}
              </span>
            )}
          </div>
          <div className="os-island-meter-legend" hidden={!usageAvailable}>
            <span data-tone="in">
              <i />
              {t("输入", "In")} {scopedHasReportedTokens ? formatTokens(scopedTotals.input) : "—"}
            </span>
            <span data-tone="out">
              <i />
              {t("输出", "Out")} {scopedHasReportedTokens ? formatTokens(scopedTotals.output) : "—"}
            </span>
            <span className="os-island-meter-calls">
              {meterSeparator ?? <span className="os-island-meter-sep" aria-hidden="true">·</span>}
              {scopedTotals.calls} {t("次", "calls")}
            </span>
          </div>
        </div>
        <div className="os-island-usage-body">
          <div className="os-island-ratio" aria-hidden="true">
            {scopedTotalTokens > 0 && (
              <>
                <span className="os-island-ratio-in" style={{ "--ratio-scale": (scopedInputShare / 100).toFixed(3) } as CSSProperties} />
                <span className="os-island-ratio-out" style={{ "--ratio-scale": ((100 - scopedInputShare) / 100).toFixed(3) } as CSSProperties} />
              </>
            )}
          </div>

          {(freshness === "cached_fallback" || failedProviders.includes("openrouter") || failedProviders.includes("registry")) && (
            <div className="os-island-pricing-alert" role="status">
              <span>
                {cacheAt
                  ? t(
                      `定价刷新失败${failureSource}，已使用本地缓存单价（${formatPricingTime(cacheAt)}）`,
                      `Price check failed${failureSource}. Using local cache (${formatPricingTime(cacheAt)})`,
                    )
                  : t(
                      `定价刷新失败${failureSource}，当前使用内置缓存单价`,
                      `Price check failed${failureSource}. Using built-in cached rates`,
                    )}
              </span>
              <button type="button" disabled={refreshingPricing} onClick={() => void onRefreshPricing?.({ force: true, reason: "manual_retry" })}>
                {t("重试", "Retry")}
              </button>
            </div>
          )}
          {freshness === "seed_fallback" && pricedModelCount > 0 && (
            <div className="os-island-pricing-alert" data-freshness="seed_fallback">
              <span>{t("当前使用内置缓存单价", "Using built-in cached rates")}</span>
              <button type="button" disabled={refreshingPricing} onClick={() => void onRefreshPricing?.({ force: true, reason: "manual_refresh" })}>
                {t("同步官价", "Sync prices")}
              </button>
            </div>
          )}

          <div role="tabpanel" id={`${panelId}-panel-models`} aria-labelledby={`${panelId}-tab-models`} hidden={usageTab !== "models"}>
            {scopedModels.length ? (
              <ul className="os-island-models">
                {scopedModels.map((model) => {
                  const modelTotal = model.inputTokens + model.outputTokens;
                  const share = model.metered && scopedTotalTokens > 0 ? (modelTotal / scopedTotalTokens) * 100 : 0;
                  const kind = model.kind ? kindLabel[model.kind] : undefined;
                  const tel = usage?.telemetry?.[model.label];
                  const avgMs = model.calls > 0 && tel ? tel.totalDurationMs / model.calls : 0;
                  const estimate = estimateModelCost({ ...model, cachedInputTokens: tel?.cachedInputTokens }, pricing);
                  const cost = describeModelCost(estimate, t, locale);
                  return (
                    <li key={model.label} className="os-island-model">
                      <div className="os-island-model-top">
                        <div className="os-island-model-title">
                          <strong title={model.label}>{model.label}</strong>
                          {kind && <span className="os-island-kind">{t(kind[0], kind[1])}</span>}
                          {avgMs > 0 && (
                            <span className="os-island-latency" title={t("平均响应耗时", "Average latency")}>
                              {formatDurationMs(avgMs)}
                            </span>
                          )}
                          {model.failures > 0 && (
                            <span className="os-island-badge" data-health="down">
                              {model.failures} {t("失败", "err")}
                            </span>
                          )}
                        </div>
                        <div className="os-island-model-nums">
                          {model.metered ? (
                            <>
                              <span>{formatTokens(model.inputTokens)} / {formatTokens(model.outputTokens)}</span>
                              <strong>{formatTokens(modelTotal)}</strong>
                            </>
                          ) : (
                            <span className="os-island-unmetered">{t("未上报 token", "Unmetered")}</span>
                          )}
                          <span className="os-island-model-cost" data-freshness={estimate.freshness} data-match={estimate.matchQuality} title={cost.detail}>
                            {cost.label}
                          </span>
                          <small>{model.calls}{t("次", "×")}</small>
                        </div>
                      </div>
                      {share > 0 && (
                        <div className="os-island-model-bar" aria-hidden="true">
                          <span style={{ width: `${share}%` }} />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="os-island-empty">
                {usage
                  ? isProviderScoped
                    ? t(`${selectedScopeLabel} 今日暂无模型调用记录`, `No ${selectedScopeLabel} calls recorded today`)
                    : t("今日暂无模型调用记录", "No model calls recorded today")
                  : t("尚无可显示的用量数据", "No usage data available")}
              </p>
            )}
          </div>

          {usageTab === "recent" && (
            <div role="tabpanel" id={`${panelId}-panel-recent`} aria-labelledby={`${panelId}-tab-recent`} className="os-island-subview">
              {scopedRecentCalls.length > 0 ? (
                <ul className="os-island-recent-list">
                  {scopedRecentCalls.map((call, idx) => {
                    const kind = kindLabel[call.kind];
                    const timeStr = call.at
                      ? new Date(call.at).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", { hour12: false })
                      : "—";
                    const hasTok = typeof call.inputTokens === "number" && typeof call.outputTokens === "number";
                    const estimate = estimateModelCost({ ...call, metered: hasTok }, pricing);
                    const localReference =
                      estimate.billingMode === "local-free" && estimate.referenceCostUsd !== undefined
                        ? formatUsdCost(estimate.referenceCostUsd, { compact: true })
                        : undefined;
                    return (
                      <li key={`${call.at}-${idx}`} className="os-island-recent-row">
                        <Dot health={call.ok ? "ok" : "down"} />
                        <span className="os-island-recent-time">{timeStr}</span>
                        <strong className="os-island-recent-name" title={call.label}>{call.label}</strong>
                        {kind && <span className="os-island-kind">{t(kind[0], kind[1])}</span>}
                        <span className="os-island-recent-dur">{formatDurationMs(call.durationMs)}</span>
                        <span className="os-island-recent-tok">
                          {hasTok ? `${formatTokens((call.inputTokens ?? 0) + (call.outputTokens ?? 0))} tok` : t("未计量", "CLI")}
                        </span>
                        {estimate.costUsd !== null && (
                          <span className="os-island-recent-cost" data-billing={estimate.billingMode} title={describeModelCost(estimate, t, locale).detail}>
                            {estimate.billingMode === "plan-equivalent" ? "≈" : ""}
                            {localReference ? t(`省${localReference}`, `~${localReference} saved`) : formatUsdCost(estimate.costUsd, { compact: true })}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="os-island-empty">
                  {effectiveProvider === "all" || recentCallsCount === 0
                    ? t("今日尚未产生调用流水，发起对话或伴写后实时记录。", "No recent calls yet today.")
                    : t("该引擎今日暂无调用流水。", "No recent calls for this engine today.")}
                </p>
              )}
            </div>
          )}

          {usageTab === "history" && (
            <div role="tabpanel" id={`${panelId}-panel-history`} aria-labelledby={`${panelId}-tab-history`} className="os-island-subview">
              <DynamicIslandHistoryPanel
                series={historySeries}
                range={historyRange}
                metric={historyMetric}
                selectedScopeLabel={selectedScopeLabel}
                isProviderScoped={isProviderScoped}
                t={t}
                onSelectRange={onSelectHistoryRange}
                onSelectMetric={onSelectHistoryMetric}
              />
              {scopedHistoryDays.length > 0 && (
                <ul className="os-island-history-list">
                  {(() => {
                    const recent7 = scopedHistoryDays.slice(-7);
                    const maxTok = Math.max(1, ...recent7.map((d) => d.inputTokens + d.outputTokens));
                    const maxCalls = Math.max(1, ...recent7.map((d) => d.calls));
                    return recent7.map((dayItem) => {
                      const dayTotal = dayItem.inputTokens + dayItem.outputTokens;
                      const pct =
                        dayTotal > 0
                          ? Math.max(6, Math.round((dayTotal / maxTok) * 100))
                          : Math.max(6, Math.round((dayItem.calls / maxCalls) * 100));
                      return (
                        <li key={dayItem.day} className="os-island-history-row">
                          <span className="os-island-history-day">{dayItem.day.slice(5)}</span>
                          <div className="os-island-history-bar-wrap" aria-hidden="true">
                            <span className="os-island-history-bar" style={{ width: `${pct}%` }} />
                          </div>
                          <strong className="os-island-history-tok">
                            {dayTotal > 0 ? `${formatTokens(dayTotal)} tok` : t("未计量", "CLI")}
                          </strong>
                          {dayItem.estimatedCostUsd !== undefined && (
                            <span className="os-island-history-cost" title={t("收录单价的估算合计，含套餐折合金额", "Total at listed rates, including plan equivalents")}>
                              {formatUsdCost(dayItem.estimatedCostUsd, { compact: true })}
                            </span>
                          )}
                          <small className="os-island-history-calls">{dayItem.calls}{t("次", "×")}</small>
                        </li>
                      );
                    });
                  })()}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export function DynamicIslandServicesAndFooter({
  serviceRows,
  selectedItemId,
  servicesSectionRef,
  usage,
  pricing,
  refreshing,
  refreshingPricing,
  startingService,
  serviceActionErrors,
  usageAvailable,
  freshness,
  isCached,
  lastSyncAt,
  sinceTime,
  locale,
  t,
  formatPricingTime,
  onSelectServiceItem,
  onRetryStatus,
  onStartService,
  onRefreshPricing,
  onJumpToSettings,
}: Pick<
  DynamicIslandBreakdownAndServicesProps,
  | "serviceRows"
  | "selectedItemId"
  | "servicesSectionRef"
  | "usage"
  | "pricing"
  | "refreshing"
  | "refreshingPricing"
  | "startingService"
  | "serviceActionErrors"
  | "usageAvailable"
  | "freshness"
  | "isCached"
  | "lastSyncAt"
  | "sinceTime"
  | "locale"
  | "t"
  | "formatPricingTime"
  | "onSelectServiceItem"
  | "onRetryStatus"
  | "onStartService"
  | "onRefreshPricing"
  | "onJumpToSettings"
>) {
  const renderServiceRow = (item: StatusItem) => {
    const display = formatServiceRowDisplay(item, t);
    const isExpanded = selectedItemId === item.id;
    return (
      <li key={item.id} className="os-island-item" data-expanded={isExpanded || undefined}>
        <button
          type="button"
          className="os-island-row os-island-row-btn"
          aria-expanded={isExpanded}
          onClick={() => onSelectServiceItem(isExpanded ? null : item.id)}
        >
          {display.brandIconId ? (
            <span className="os-island-row-brand" aria-hidden="true">
              <AgentBrandIcon id={display.brandIconId} />
            </span>
          ) : (
            <Dot health={item.standby ? "ok" : item.health} />
          )}
          <span className="os-island-name" title={display.fullLabel}>{display.label}</span>
          {display.metaText && (
            <span className="os-island-sub" title={display.rawMeta ?? display.metaText}>{display.metaText}</span>
          )}
          <span className="os-island-badge" data-health={item.standby ? "standby" : item.health}>
            {statusBadge(item, t)}
          </span>
          <ChevronRight size={12} className="os-island-row-chevron" data-open={isExpanded || undefined} aria-hidden="true" />
        </button>
        {isExpanded && (
          <DynamicIslandServiceInspector
            item={item}
            serviceRows={serviceRows}
            usage={usage ?? undefined}
            pricing={pricing}
            refreshing={refreshing}
            startingService={startingService}
            actionError={item.id === "jobs" ? serviceActionErrors?.jobs : item.id === "host" ? serviceActionErrors?.host : undefined}
            locale={locale}
            t={t}
            onRetry={async () => {
              await onRetryStatus();
            }}
            onStartService={onStartService}
            onJumpToSettings={onJumpToSettings}
          />
        )}
      </li>
    );
  };

  const coreServices = serviceRows.filter((item) => !item.id.startsWith("runtime:") && !item.id.startsWith("model:"));
  const aiServices = serviceRows.filter((item) => item.id.startsWith("runtime:") || item.id.startsWith("model:"));
  const groups =
    coreServices.length && aiServices.length
      ? [
          { id: "core", title: t("核心链路", "Core Services"), items: coreServices },
          { id: "ai", title: t("AI 引擎与模型", "AI Engines & Models"), items: aiServices },
        ]
      : [{ id: "all", title: t("服务与引擎", "Services & Engines"), items: serviceRows }];

  return (
    <>
      <section ref={servicesSectionRef} className="os-island-section os-island-services-section" aria-label={t("服务与引擎", "Services and engines")}>
        {!serviceRows.length ? (
          <ul className="os-island-surface os-island-list">
            <li className="os-island-item">
              <div className="os-island-row">
                <Dot health="unknown" />
                <span className="os-island-name">{t("正在读取服务状态", "Checking services")}</span>
              </div>
            </li>
          </ul>
        ) : (
          groups.map((group) => {
            const services = currentServiceStatuses(group.items);
            return (
              <div key={group.id} className="os-island-service-group">
                <header className="os-island-section-head">
                  <h3>{group.title}</h3>
                  {services.length > 0 && <span>{services.filter((item) => item.standby || item.health === "ok").length}/{services.length}</span>}
                </header>
                <ul className="os-island-surface os-island-list">
                  {group.items.map(renderServiceRow)}
                </ul>
              </div>
            );
          })
        )}
      </section>

      <footer className="os-island-footer">
        <div className="os-island-footer-meta">
          <span>
            {usage?.receivedAt
              ? `${t("更新于 ", "Updated ")}${formatPricingTime(usage.receivedAt)}`
              : sinceTime
                ? t(`${sinceTime} 起`, `Since ${sinceTime}`)
                : t("实时监测", "Live telemetry")}
          </span>
          {usageAvailable && (
            <span className="os-island-pricing-status">
              {freshness === "live" && lastSyncAt
                ? t(`官网单价已同步 · ${formatPricingTime(lastSyncAt)}`, `Official prices synced · ${formatPricingTime(lastSyncAt)}`)
                : isCached
                  ? t("本地 SQLite 缓存", "Local SQLite cache")
                  : t("已上报 token 估算", "Reported token estimate")}
            </span>
          )}
        </div>
        <div className="os-island-footer-actions">
          {usageAvailable && (
            <button
              type="button"
              className="os-island-icon-btn os-island-pricing-refresh"
              disabled={refreshingPricing}
              aria-label={t("刷新官价与用量", "Refresh pricing and usage")}
              title={t("刷新官价与用量", "Refresh prices & usage")}
              onClick={() => void onRefreshPricing?.({ force: true, reason: "manual_refresh" })}
            >
              <RefreshCw size={12} className={refreshingPricing ? "os-island-spin" : undefined} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="os-island-icon-btn os-island-settings-btn"
            aria-label={t("打开连接与模型设置", "Open connection settings")}
            title={t("模型与连接设置", "Model & connection settings")}
            onClick={() => onJumpToSettings("connections")}
          >
            <Settings size={12} aria-hidden="true" />
          </button>
        </div>
      </footer>
    </>
  );
}
