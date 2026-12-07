import { formatUsdCost } from "@better-me/core";
import { ChevronDown } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import {
  formatDurationMs,
  formatTokens,
  type ModelUsage,
  type RecentModelCall,
  type StatusItem,
} from "../../services/system-status-client";
import { AgentBrandIcon } from "../AgentBrandIcon";
import { Dot, statusBadge } from "./DynamicIsland-helpers";
import {
  formatModelHumanName,
  type HeatmapCell,
  type HeatmapMode,
  type OverviewBentoMetrics,
  type OverviewRangeId,
  type ProviderScope,
  type ProviderScopeId,
  type QuotaSummary,
  type SparklineBar,
  type TokenHeatmapData,
  type TokenRollups,
} from "./dynamic-island-analytics";

export interface DynamicIslandBentoOverviewProps {
  overviewNav: "overview" | "models" | "recent";
  overviewRange: OverviewRangeId;
  effectiveProvider: ProviderScopeId;
  providerScopes: readonly ProviderScope[];
  savedSessionsCount: number | null;
  savedMessagesCount: number | null;
  scopedModels: readonly ModelUsage[];
  scopedRecentCalls: readonly RecentModelCall[];
  scopedActiveLabel?: string;
  topModelRawLabel?: string;
  isProviderScoped: boolean;
  selectedScopeLabel: string;
  legacyHistoryNote?: string;
  overview: OverviewBentoMetrics;
  heatmap: TokenHeatmapData;
  heatmapMode: HeatmapMode;
  hoveredCell: HeatmapCell | null;
  quota: QuotaSummary;
  scopedTotalsCalls: number;
  scopedHasReportedTokens: boolean;
  scopedRollups: TokenRollups;
  heroIconId: string;
  scopedRuntimeStatus?: StatusItem;
  budgetRevision?: number;
  healthyServicesCount: number;
  totalServiceRowsCount: number;
  cost30dDisplay: string;
  costTodayDisplay: string;
  scopedHistoryDaysCount: number;
  sparkline: readonly SparklineBar[];
  hoveredBar: SparklineBar | null;
  locale: string;
  t: UiTranslator;
  onSelectOverviewNav: (nav: "overview" | "models" | "recent") => void;
  onSelectProvider: (provider: ProviderScopeId) => void;
  onSelectRange: (range: OverviewRangeId) => void;
  onSelectHeatmapMode: (mode: HeatmapMode) => void;
  onHoverCell: (cell: HeatmapCell | null) => void;
  onHoverBar: (bar: SparklineBar | null) => void;
}

export function DynamicIslandBentoOverview({
  overviewNav,
  overviewRange,
  effectiveProvider,
  providerScopes,
  savedSessionsCount,
  savedMessagesCount,
  scopedModels,
  scopedRecentCalls,
  scopedActiveLabel,
  topModelRawLabel,
  isProviderScoped,
  selectedScopeLabel,
  legacyHistoryNote,
  overview,
  heatmap,
  heatmapMode,
  hoveredCell,
  quota,
  scopedTotalsCalls,
  scopedHasReportedTokens,
  scopedRollups,
  heroIconId,
  scopedRuntimeStatus,
  budgetRevision,
  healthyServicesCount,
  totalServiceRowsCount,
  cost30dDisplay,
  costTodayDisplay,
  scopedHistoryDaysCount,
  sparkline,
  hoveredBar,
  t,
  onSelectOverviewNav,
  onSelectProvider,
  onSelectRange,
  onSelectHeatmapMode,
  onHoverCell,
  onHoverBar,
}: DynamicIslandBentoOverviewProps) {
  return (
    <>
      <div className="os-island-antigravity-bento" data-testid="os-island-antigravity-bento" data-bento-nav={overviewNav}>
        <div className="os-island-ag-toolbar">
          <div className="os-island-ag-seg" role="tablist" aria-label={t("用量视图切换", "Usage view mode")}>
            <button
              type="button"
              role="tab"
              aria-selected={overviewNav === "overview"}
              className={`os-island-ag-seg-btn ${overviewNav === "overview" ? "is-active" : ""}`}
              onClick={() => onSelectOverviewNav("overview")}
            >
              {t("概览", "Overview")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={overviewNav === "models"}
              className={`os-island-ag-seg-btn ${overviewNav === "models" ? "is-active" : ""}`}
              onClick={() => onSelectOverviewNav("models")}
            >
              {t("模型", "Models")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={overviewNav === "recent"}
              className={`os-island-ag-seg-btn ${overviewNav === "recent" ? "is-active" : ""}`}
              onClick={() => onSelectOverviewNav("recent")}
            >
              {t("使用记录", "Logs")}
            </button>
          </div>

          <div className="os-island-ag-scope-wrap">
            <select
              aria-label={t("筛选统计范围", "Select scope")}
              className="os-island-ag-scope-select"
              value={effectiveProvider}
              onChange={(event) => onSelectProvider(event.target.value as ProviderScopeId)}
            >
              {providerScopes.map((scope) => (
                <option key={scope.id} value={scope.id}>
                  {scope.id === "all" ? t("全部项目", "All Projects") : t(scope.label, scope.enLabel)}
                </option>
              ))}
            </select>
            <ChevronDown size={11} className="os-island-ag-scope-caret" aria-hidden="true" />
          </div>

          <div className="os-island-ag-seg is-range" role="tablist" aria-label={t("统计时间窗口", "Time range")}>
            {(
              [
                ["all", t("全部", "All")],
                ["30d", t("30 天", "30d")],
                ["7d", t("7 天", "7d")],
              ] as const
            ).map(([rangeId, label]) => (
              <button
                key={rangeId}
                type="button"
                role="tab"
                aria-selected={overviewRange === rangeId}
                data-overview-range={rangeId}
                className={`os-island-ag-seg-btn ${overviewRange === rangeId ? "is-active" : ""}`}
                onClick={() => onSelectRange(rangeId)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="os-island-ag-kpi-grid">
          <div className="os-island-ag-kpi-card" data-kpi="sessions">
            <span className="os-island-ag-kpi-label">
              {savedSessionsCount !== null && savedSessionsCount > 0 ? t("会话数", "Sessions") : t("模型通道", "Active Models")}
            </span>
            <strong className="os-island-ag-kpi-value">
              {savedSessionsCount !== null && savedSessionsCount > 0 ? String(savedSessionsCount) : String(scopedModels.length)}
            </strong>
          </div>

          <div className="os-island-ag-kpi-card" data-kpi="calls">
            <span className="os-island-ag-kpi-label">{t("调用数", "Calls")}</span>
            <strong className="os-island-ag-kpi-value">{overview.callsCount.toLocaleString("en-US")}</strong>
            {savedMessagesCount !== null && savedMessagesCount > 0 && (
              <small className="os-island-ag-kpi-sub">
                {t(`消息 ${savedMessagesCount.toLocaleString("en-US")}`, `${savedMessagesCount.toLocaleString("en-US")} msgs`)}
              </small>
            )}
          </div>

          <div className="os-island-ag-kpi-card" data-kpi="tokens">
            <span className="os-island-ag-kpi-label">{t("Token 总量", "Total Tokens")}</span>
            <strong className="os-island-ag-kpi-value">
              {overview.hasMeteredTokens ? formatTokens(overview.totalTokens) : "—"}
            </strong>
            {overview.totalTokens > 0 && (
              <small className="os-island-ag-kpi-sub">
                {t(`输入 ${overview.inputSharePct}% · 输出 ${overview.outputSharePct}%`, `In ${overview.inputSharePct}% · Out ${overview.outputSharePct}%`)}
              </small>
            )}
          </div>

          <div className="os-island-ag-kpi-card" data-kpi="active-days">
            <span className="os-island-ag-kpi-label">{t("活跃天数", "Active Days")}</span>
            <strong className="os-island-ag-kpi-value">{overview.activeDays}</strong>
          </div>

          <div className="os-island-ag-kpi-card" data-kpi="efficiency">
            <span className="os-island-ag-kpi-label">
              {overview.cacheHitPct !== null ? t("缓存命中率", "Cache Hit") : t("调用成功率", "Success Rate")}
            </span>
            <strong className="os-island-ag-kpi-value">
              {overview.cacheHitPct !== null
                ? `${overview.cacheHitPct.toFixed(1)}%`
                : overview.reliabilityPct !== null
                  ? `${overview.reliabilityPct.toFixed(1).replace(/\.0$/, "")}%`
                  : "—"}
            </strong>
            {overview.cacheHitPct !== null ? (
              <small className="os-island-ag-kpi-sub">
                {overview.cacheHitPct >= 50
                  ? t("超平均", "Above avg")
                  : t(`命中 ${formatTokens(overview.cachedTokens)}`, `${formatTokens(overview.cachedTokens)} cached`)}
              </small>
            ) : overview.callsCount > 0 ? (
              <small className="os-island-ag-kpi-sub">
                {overview.failuresCount === 0
                  ? t("稳定运行", "0 failed")
                  : t(`${overview.failuresCount} 次失败`, `${overview.failuresCount} failed`)}
              </small>
            ) : null}
          </div>

          <div className="os-island-ag-kpi-card" data-kpi="top-model">
            <span className="os-island-ag-kpi-label">{t("最常用模型", "Top Model")}</span>
            <strong
              className="os-island-ag-kpi-value is-model-name"
              title={overview.topModelLabel ?? scopedActiveLabel ?? t("待命就绪", "Standby")}
            >
              {overview.topModelLabel ?? scopedActiveLabel ?? t("待命就绪", "Standby")}
            </strong>
          </div>
        </div>

        {overviewNav === "models" ? (
          <div className="os-island-heatmap-card" data-bento-subpanel="models">
            <div className="os-island-card-head">
              <div className="os-island-heatmap-title">
                <span>{t("活跃模型排行", "Active Model Leaderboard")}</span>
                {isProviderScoped && (
                  <span className="os-island-scope-badge" title={legacyHistoryNote}>{selectedScopeLabel}</span>
                )}
              </div>
            </div>
            {scopedModels.length > 0 ? (
              <ul className="os-island-recent-list">
                {scopedModels.slice(0, 5).map((m) => (
                  <li key={m.label} className="os-island-recent-row">
                    <Dot health={m.failures > 0 ? "warn" : "ok"} />
                    <strong className="os-island-recent-name">{formatModelHumanName(m.label)}</strong>
                    <span className="os-island-recent-tok">
                      {m.metered ? `${formatTokens(m.inputTokens + m.outputTokens)} tok` : t("未计量", "CLI")}
                    </span>
                    <span className="os-island-recent-dur">{m.calls}{t("次", "×")}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="os-island-empty">{t("当前窗口暂无今日模型明细", "No active model breakdown today")}</p>
            )}
          </div>
        ) : overviewNav === "recent" ? (
          <div className="os-island-heatmap-card" data-bento-subpanel="recent">
            <div className="os-island-card-head">
              <div className="os-island-heatmap-title">
                <span>{t("最近调用流水", "Recent Call Stream")}</span>
                {isProviderScoped && (
                  <span className="os-island-scope-badge" title={legacyHistoryNote}>{selectedScopeLabel}</span>
                )}
              </div>
            </div>
            {scopedRecentCalls.length > 0 ? (
              <ul className="os-island-recent-list">
                {scopedRecentCalls.slice(0, 5).map((call, idx) => (
                  <li key={`${call.at}-${idx}`} className="os-island-recent-row">
                    <Dot health={call.ok ? "ok" : "down"} />
                    <strong className="os-island-recent-name">{formatModelHumanName(call.label)}</strong>
                    <span className="os-island-recent-dur">{formatDurationMs(call.durationMs)}</span>
                    <span className="os-island-recent-tok">
                      {typeof call.inputTokens === "number" && typeof call.outputTokens === "number"
                        ? `${formatTokens(call.inputTokens + call.outputTokens)} tok`
                        : t("未计量", "CLI")}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="os-island-empty">{t("今日尚未产生调用流水", "No recent calls yet today")}</p>
            )}
          </div>
        ) : (
          <div className="os-island-heatmap-card" data-bento-subpanel="overview">
            <div className="os-island-card-head">
              <div className="os-island-heatmap-title">
                <span>{t("Token 活动", "Token activity")}</span>
                {isProviderScoped && (
                  <span className="os-island-scope-badge" title={legacyHistoryNote}>{selectedScopeLabel}</span>
                )}
                <span className="os-island-heatmap-readout" aria-live="polite">
                  {hoveredCell && !hoveredCell.future
                    ? `${hoveredCell.day.slice(5)} · ${formatTokens(hoveredCell.tokens)} tok · ${hoveredCell.calls}${t("次", "×")}`
                    : heatmap.activeDays > 0
                      ? t(`活跃 ${heatmap.activeDays} 天`, `${heatmap.activeDays}d active`)
                      : t("暂无活跃记录", "No activity yet")}
                </span>
              </div>
              <div className="os-island-seg-tabs" role="tablist" aria-label={t("活动热力图维度", "Heatmap mode")}>
                {(
                  [
                    ["daily", t("每天", "Daily")],
                    ["weekly", t("每周", "Weekly")],
                    ["cumulative", t("累计", "Total")],
                  ] as const
                ).map(([modeId, label]) => (
                  <button
                    key={modeId}
                    type="button"
                    role="tab"
                    aria-selected={heatmapMode === modeId}
                    className={`os-island-seg-tab ${heatmapMode === modeId ? "is-active" : ""}`}
                    onClick={() => onSelectHeatmapMode(modeId)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="os-island-heatmap-wrap">
              <div className="os-island-heatmap-grid" role="img" aria-label={t("近数月 Token 活跃矩阵", "Multi-month token activity heatmap")}>
                {heatmap.columns.map((col, colIdx) => (
                  <div key={col[0]?.day ?? colIdx} className="os-island-heatmap-col">
                    {col.map((cell) => (
                      <span
                        key={cell.day}
                        className="os-island-heatmap-cell"
                        data-level={cell.level}
                        data-future={cell.future || undefined}
                        title={
                          cell.future
                            ? cell.day
                            : `${cell.day} · ${formatTokens(cell.tokens)} tok · ${cell.calls}${t("次", "×")}`
                        }
                        onMouseEnter={() => {
                          if (!cell.future) onHoverCell(cell);
                        }}
                        onMouseLeave={() => onHoverCell(hoveredCell?.day === cell.day ? null : hoveredCell)}
                      />
                    ))}
                  </div>
                ))}
              </div>
              <div className="os-island-heatmap-months" aria-hidden="true">
                {heatmap.monthTicks.map((tick) => (
                  <span key={`${tick.weekIndex}-${tick.label}`} style={{ gridColumnStart: tick.weekIndex + 1 }}>
                    {tick.label}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="os-island-ag-faust">
          <p className="os-island-ag-faust-main">
            {t(
              `你的 Token 用量相当于 ${overview.faustCopiesLabel} 本《浮士德》。`,
              `Your token usage equals ${overview.faustCopiesLabel} copies of Faust.`,
            )}
          </p>
          <p className="os-island-ag-faust-sub">
            {t("仅统计本机已保存会话（不含云端）", "Counts local saved sessions only (excludes cloud)")}
          </p>
        </div>
      </div>

      <div className="os-island-hero-bento">
        <div className="os-island-hero-left">
          <div className="os-island-quota-card">
            <div className="os-island-card-head">
              <span>{quota.mode === "budgeted" ? t("每日额度", "Daily Quota") : t("运行配额", "Run Quota")}</span>
              <span className="os-island-card-meta">{quota.resetLabel}</span>
            </div>
            <div className="os-island-quota-hero">
              <div className="os-island-quota-left">
                {quota.mode === "unlimited" ? (
                  <>
                    <strong>∞</strong>
                    <span>{t("无上限", "Unlimited")}</span>
                  </>
                ) : (
                  <>
                    <strong>{quota.remainingPct}%</strong>
                    <span>{t("剩余", "left")}</span>
                  </>
                )}
              </div>
              <span className="os-island-quota-used">
                {quota.usedLabel}
                {isProviderScoped && quota.mode === "budgeted" && (
                  <> · {selectedScopeLabel} {scopedTotalsCalls}{t("次", "×")}</>
                )}
              </span>
            </div>
            <div
              className="os-island-quota-track"
              data-tone={quota.tone}
              data-split={quota.remainingPct > 0 && quota.remainingPct < 100 ? "true" : undefined}
              aria-hidden="true"
            >
              <span className="os-island-quota-fill" style={{ width: `${Math.max(4, quota.remainingPct)}%` }} />
              {quota.remainingPct < 100 && <span className="os-island-quota-rest" />}
            </div>
          </div>

          <div className="os-island-token-rollups">
            <div className="os-island-rollup-col">
              <small>{t("近 1 天 Tokens", "Latest day")}</small>
              <strong>{scopedHasReportedTokens ? formatTokens(scopedRollups.todayTokens) : "—"}</strong>
            </div>
            <div className="os-island-rollup-col" title={legacyHistoryNote}>
              <small>{t("30 天 Tokens", "30-day tokens")}</small>
              <strong>
                {scopedRollups.last30dTokens > 0 || scopedHasReportedTokens
                  ? formatTokens(scopedRollups.last30dTokens)
                  : "—"}
              </strong>
            </div>
            <div className="os-island-rollup-col" title={legacyHistoryNote}>
              <small>{t("累计 Tokens", "Total tokens")}</small>
              <strong>
                {scopedRollups.cumulativeTokens > 0 || scopedHasReportedTokens
                  ? formatTokens(scopedRollups.cumulativeTokens)
                  : "—"}
              </strong>
            </div>
          </div>
        </div>

        <div className="os-island-account-glass os-island-account-card">
          <div className="os-island-card-head">
            <span>{isProviderScoped ? t("当前引擎", "Engine") : t("账户", "Account")}</span>
          </div>
          <strong
            className="os-island-account-name"
            title={scopedActiveLabel ?? (isProviderScoped ? selectedScopeLabel : topModelRawLabel) ?? t("待命就绪", "Local Workspace")}
          >
            {scopedActiveLabel ?? (isProviderScoped ? selectedScopeLabel : topModelRawLabel) ?? t("本机工作站", "Local OS")}
          </strong>
          <div className="os-island-account-kv">
            <span>{!isProviderScoped && quota.mode === "budgeted" ? t("剩余次数", "Remaining") : t("今日调用", "Today calls")}</span>
            <strong>{!isProviderScoped && quota.mode === "budgeted" ? `${quota.remainingCalls ?? 0}` : `${scopedTotalsCalls}`}</strong>
          </div>
          <div className="os-island-account-bottom">
            <div className="os-island-emblem-tile" aria-hidden="true">
              <AgentBrandIcon id={heroIconId} />
            </div>
            <div className="os-island-account-reset">
              <span>
                {isProviderScoped
                  ? scopedRuntimeStatus
                    ? t("引擎状态", "Status")
                    : t("活跃模型", "Models")
                  : budgetRevision
                    ? t("额度版本", "Quota rev")
                    : t("在线引擎", "Online")}
              </span>
              <strong>
                {isProviderScoped
                  ? scopedRuntimeStatus
                    ? statusBadge(scopedRuntimeStatus, t)
                    : `${scopedModels.length}`
                  : budgetRevision
                    ? `v${budgetRevision}`
                    : `${healthyServicesCount}/${totalServiceRowsCount || 0}`}
              </strong>
            </div>
          </div>
        </div>
      </div>

      <div className="os-island-cost-card">
        <div className="os-island-cost-grid">
          <div className="os-island-cost-col">
            <span className="os-island-cost-label">
              {t("成本估算", "Cost estimate")}
              {isProviderScoped && (
                <span className="os-island-scope-badge" title={legacyHistoryNote}>{selectedScopeLabel}</span>
              )}
            </span>
            <strong className="os-island-cost-hero">{cost30dDisplay}</strong>
            <span className="os-island-cost-sub">
              {scopedHistoryDaysCount > 1 ? t("近 30 天", "30 days") : t("今日累计", "Today total")}
            </span>
          </div>
          <div className="os-island-sparkline-wrap" aria-label={t("每日成本与用量趋势", "Daily cost & token trend")}>
            {hoveredBar && (
              <div className="os-island-spark-readout" aria-live="polite">
                {hoveredBar.day.slice(5)} · {formatTokens(hoveredBar.tokens)} tok{hoveredBar.costUsd > 0 ? ` · ${formatUsdCost(hoveredBar.costUsd)}` : ""}
              </div>
            )}
            <div className="os-island-sparkline">
              {sparkline.map((bar) => {
                const sparkLevel = !bar.active
                  ? 0
                  : bar.heightPct >= 75
                    ? 4
                    : bar.heightPct >= 50
                      ? 3
                      : bar.heightPct >= 26
                        ? 2
                        : 1;
                return (
                  <span
                    key={bar.day}
                    className="os-island-spark-bar"
                    data-active={bar.active || undefined}
                    data-level={sparkLevel}
                    data-today={bar.isToday || undefined}
                    style={{ height: `${bar.heightPct}%` }}
                    title={`${bar.day} · ${formatTokens(bar.tokens)} tok${bar.costUsd > 0 ? ` · ${formatUsdCost(bar.costUsd)}` : ""}`}
                    onMouseEnter={() => onHoverBar(bar)}
                    onMouseLeave={() => onHoverBar(hoveredBar?.day === bar.day ? null : hoveredBar)}
                  />
                );
              })}
            </div>
          </div>
          <div className="os-island-cost-col is-right">
            <span className="os-island-cost-label is-muted">{t("近 1 天", "Latest")}</span>
            <strong className="os-island-cost-today">{costTodayDisplay}</strong>
            <span className="os-island-cost-sub">{t("估算值", "Estimated")}</span>
          </div>
        </div>
      </div>
    </>
  );
}
