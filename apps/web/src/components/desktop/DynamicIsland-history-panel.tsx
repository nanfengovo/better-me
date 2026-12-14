import { formatUsdCost } from "@better-me/core";
import { Download } from "lucide-react";
import { useState } from "react";
import type { UiTranslator } from "../../lib/ui-preferences";
import { formatTokens } from "../../services/system-status-client";
import {
  exportUsageHistoryCsv,
  type HistoryChartDay,
  type HistoryMetricId,
  type HistoryRangeId,
  type UsageHistorySeries,
} from "./dynamic-island-analytics";

export function DynamicIslandHistoryPanel({
  series,
  range,
  metric,
  selectedScopeLabel,
  isProviderScoped,
  t,
  onSelectRange,
  onSelectMetric,
}: {
  series: UsageHistorySeries;
  range: HistoryRangeId;
  metric: HistoryMetricId;
  selectedScopeLabel: string;
  isProviderScoped: boolean;
  t: UiTranslator;
  onSelectRange: (range: HistoryRangeId) => void;
  onSelectMetric: (metric: HistoryMetricId) => void;
}) {
  const [hoveredDay, setHoveredDay] = useState<HistoryChartDay | null>(null);

  const handleExportCsv = () => {
    const csv = exportUsageHistoryCsv(series);
    if (typeof Blob === "undefined" || typeof URL === "undefined" || typeof document === "undefined") return;
    const now = new Date();
    const localDay = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = `betterme-usage-${range}-${localDay}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1500);
  };

  const chartDays = range === "all" ? series.days.slice(-60) : series.days.slice(-30);
  const maxVal = Math.max(
    1e-6,
    ...chartDays.map((d) => (metric === "cost" ? d.estimatedCostUsd : d.totalTokens > 0 ? d.totalTokens : d.calls)),
  );
  const barWidth = chartDays.length > 0 ? Math.max(6, Math.min(18, Math.floor(390 / Math.min(chartDays.length, 30)) - 3)) : 12;
  const barGap = chartDays.length > 18 ? 3 : 5;
  const chartWidth = Math.max(240, chartDays.length * (barWidth + barGap));
  const chartHeight = 84;

  return (
    <div className="os-island-history-pro" data-testid="os-island-history-pro">
      <div className="os-island-history-toolbar">
        <div className="os-island-ag-seg" role="tablist" aria-label={t("历史时间范围", "History range")}>
          {(
            [
              ["7d", t("7 天", "7d")],
              ["30d", t("30 天", "30d")],
              ["all", t("全部", "All")],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={range === id}
              className={`os-island-ag-seg-btn ${range === id ? "is-active" : ""}`}
              onClick={() => onSelectRange(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="os-island-ag-seg" role="tablist" aria-label={t("历史图表维度", "History metric")}>
          <button
            type="button"
            role="tab"
            aria-selected={metric === "tokens"}
            className={`os-island-ag-seg-btn ${metric === "tokens" ? "is-active" : ""}`}
            onClick={() => onSelectMetric("tokens")}
          >
            Token
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={metric === "cost"}
            className={`os-island-ag-seg-btn ${metric === "cost" ? "is-active" : ""}`}
            onClick={() => onSelectMetric("cost")}
          >
            {t("费用", "Cost")}
          </button>
        </div>

        <button
          type="button"
          className="os-island-csv-btn"
          disabled={series.days.length === 0}
          onClick={handleExportCsv}
          title={t("导出每日用量汇总 CSV", "Export daily usage summary CSV")}
        >
          <Download size={11} aria-hidden="true" />
          <span>{t("导出 CSV", "CSV")}</span>
        </button>
      </div>

      {chartDays.length > 0 ? (
        <>
          <div className="os-island-history-kpis">
            <div className="os-island-history-kpi">
              <small>{t("输出", "Output")}</small>
              <strong>{formatTokens(series.totalOutputTokens)}</strong>
            </div>
            <div className="os-island-history-kpi">
              <small>{t("输入", "Input")}</small>
              <strong>{formatTokens(series.totalInputTokens)}</strong>
            </div>
            <div className="os-island-history-kpi">
              <small>{t("请求", "Calls")}</small>
              <strong>{series.totalCalls.toLocaleString("en-US")}</strong>
            </div>
            <div className="os-island-history-kpi">
              <small>{t("均速", "Avg speed")}</small>
              <strong>
                {series.avgSpeedTps !== undefined
                  ? `${series.avgSpeedTps >= 10 ? Math.round(series.avgSpeedTps) : series.avgSpeedTps.toFixed(1)} t/s`
                  : "—"}
              </strong>
            </div>
            <div className="os-island-history-kpi">
              <small>{t("费用", "Est. cost")}</small>
              <strong>{series.totalCostUsd !== null ? formatUsdCost(series.totalCostUsd, { compact: true }) : "—"}</strong>
            </div>
          </div>

          <div className="os-island-history-chart-wrap">
            {hoveredDay && (
              <div className="os-island-history-hover-bar" aria-live="polite">
                <strong>{hoveredDay.day}</strong>
                <span>{formatTokens(hoveredDay.totalTokens)} tok</span>
                <span>{hoveredDay.calls}{t("次", "×")}</span>
                {hoveredDay.estimatedCostUsd > 0 && <span>{formatUsdCost(hoveredDay.estimatedCostUsd, { compact: true })}</span>}
              </div>
            )}
            <svg
              className="os-island-history-svg"
              style={chartDays.length > 30 ? { minWidth: `${chartWidth}px` } : undefined}
              viewBox={`0 0 ${chartWidth} ${chartHeight + 16}`}
              role="img"
              aria-label={t("每日堆叠用量柱状图", "Daily stacked usage chart")}
            >
              {chartDays.map((day, idx) => {
                const x = idx * (barWidth + barGap);
                const dayMetric = metric === "cost" ? day.estimatedCostUsd : day.totalTokens > 0 ? day.totalTokens : day.calls;
                const totalHeight = dayMetric > 0 ? Math.max(4, (dayMetric / maxVal) * (chartHeight - 6)) : 0;
                let currentY = chartHeight;
                const rawSegs = day.segments.length > 0
                  ? day.segments
                  : [{ provider: "other" as const, label: "All", color: "#5C94FA", inputTokens: day.inputTokens, outputTokens: day.outputTokens, tokens: day.totalTokens, costUsd: day.estimatedCostUsd, calls: day.calls, failures: day.failures }];
                const positiveSegs = rawSegs
                  .map((seg) => ({
                    seg,
                    val: metric === "cost" ? (seg.costUsd ?? 0) : seg.tokens > 0 ? seg.tokens : seg.calls,
                  }))
                  .filter((entry) => entry.val > 0);
                const segSum = positiveSegs.reduce((sum, entry) => sum + entry.val, 0);
                const showTick = idx === 0 || idx === chartDays.length - 1 || (chartDays.length <= 10 || idx % Math.ceil(chartDays.length / 5) === 0);
                return (
                  <g
                    key={day.day}
                    className="os-island-history-bar-group"
                    onMouseEnter={() => setHoveredDay(day)}
                    onMouseLeave={() => setHoveredDay((prev) => (prev?.day === day.day ? null : prev))}
                  >
                    <rect
                      x={x - 1}
                      y={0}
                      width={barWidth + 2}
                      height={chartHeight}
                      fill="transparent"
                    />
                    {totalHeight > 0 && segSum > 0 ? (
                      positiveSegs.map(({ seg, val }, sIdx) => {
                        const h = (val / segSum) * totalHeight;
                        currentY -= h;
                        return (
                          <rect
                            key={`${seg.provider}-${sIdx}`}
                            x={x}
                            y={Math.max(0, currentY)}
                            width={barWidth}
                            height={Math.max(0.5, h)}
                            rx={sIdx === positiveSegs.length - 1 ? 2 : 0}
                            fill={seg.color}
                            opacity={day.isToday ? 0.96 : 0.84}
                          />
                        );
                      })
                    ) : (
                      <rect
                        x={x}
                        y={chartHeight - 2}
                        width={barWidth}
                        height={2}
                        rx={1}
                        fill="rgba(255,255,255,0.14)"
                      />
                    )}
                    {showTick && (
                      <text
                        x={x + barWidth / 2}
                        y={chartHeight + 12}
                        textAnchor="middle"
                        className="os-island-history-tick"
                      >
                        {day.shortLabel}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>

          {series.providers.length > 1 && (
            <div className="os-island-history-legend">
              {series.providers.map((p) => (
                <span key={p.id}>
                  <i style={{ background: p.color }} aria-hidden="true" />
                  {p.label}
                </span>
              ))}
            </div>
          )}
        </>
      ) : (
        <p className="os-island-empty">
          {isProviderScoped
            ? t(`${selectedScopeLabel} 暂无历史用量记录。`, `No usage history for ${selectedScopeLabel} yet.`)
            : t("暂无历史记录，产生调用后将自动按日归档留存。", "No usage history recorded yet.")}
        </p>
      )}
    </div>
  );
}
