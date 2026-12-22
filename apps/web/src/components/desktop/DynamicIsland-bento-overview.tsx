import { useId, useState } from "react";
import { resolveSpeedTier, type SpeedTitleTheme } from "@better-me/agent-contracts/agent-companion-telemetry";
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
import { DynamicIslandLiveStrip, type HostSystemSample } from "./DynamicIsland-live-strip";
import {
  formatModelHumanName,
  type HeatmapCell,
  type HeatmapMode,
  type OverviewBentoMetrics,
  type OverviewRangeId,
  type ProviderOverviewCard,
  type ProviderScope,
  type ProviderScopeId,
  type QuotaSummary,
  type ShareRangeId,
  type SourceShareBreakdown,
  type SparklineBar,
  type TokenHeatmapData,
  type TokenHorizons,
  type TokenRollups,
} from "./dynamic-island-analytics";

export interface DynamicIslandBentoOverviewProps {
  overviewNav: "overview" | "models" | "recent";
  overviewRange: OverviewRangeId;
  shareRange: ShareRangeId;
  effectiveProvider: ProviderScopeId;
  providerScopes: readonly ProviderScope[];
  providerOverviewCards: readonly ProviderOverviewCard[];
  tokenHorizons: TokenHorizons;
  sourceShares: SourceShareBreakdown;
  speedTheme: SpeedTitleTheme;
  speedMetrics: {
    latestRate?: number;
    avgRate?: number;
    peakRate?: number;
    avgLatencyMs?: number;
    speedSeries: readonly number[];
    billingTierLabel: string;
  };
  activeDispatchesCount: number;
  systemSample: HostSystemSample | null;
  cpuHistory: readonly number[];
  memHistory: readonly number[];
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
  scopedLocalSavings: string;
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
  locale: "zh" | "en";
  t: UiTranslator;
  onSelectOverviewNav: (nav: "overview" | "models" | "recent") => void;
  onSelectProvider: (provider: ProviderScopeId) => void;
  onSelectRange: (range: OverviewRangeId) => void;
  onSelectShareRange: (range: ShareRangeId) => void;
  onSelectHeatmapMode: (mode: HeatmapMode) => void;
  onCycleSpeedTheme: () => void;
  onHoverCell: (cell: HeatmapCell | null) => void;
  onHoverBar: (bar: SparklineBar | null) => void;
}

const RING_RADIUS = 19.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const RING_TONE_GRADIENTS: Record<ProviderOverviewCard["ringTone"], readonly [string, string, string]> = {
  emerald: ["#86f7be", "#28c97a", "rgba(76, 219, 144, 0.55)"],
  blue: ["#9cc2ff", "#4d86f7", "rgba(92, 148, 250, 0.52)"],
  amber: ["#fde68a", "#f59e0b", "rgba(250, 190, 82, 0.52)"],
  coral: ["#ffb0ab", "#f25c5c", "rgba(255, 122, 117, 0.52)"],
  muted: ["rgba(255, 255, 255, 0.42)", "rgba(255, 255, 255, 0.2)", "rgba(255, 255, 255, 0.2)"],
};

function ProviderRingGauge({
  pct,
  tone,
  accentColor,
  isStandby,
  centerText,
}: {
  pct: number;
  tone: ProviderOverviewCard["ringTone"];
  accentColor?: string;
  isStandby?: boolean;
  centerText: string;
}) {
  const gradId = useId();
  const clamped = Math.max(0, Math.min(100, pct));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clamped / 100);
  const useBrandAccent = tone === "blue" && Boolean(accentColor);
  const [toneStart, toneEnd, toneGlow] = RING_TONE_GRADIENTS[tone];
  const strokeStart = useBrandAccent ? accentColor! : toneStart;
  const strokeEnd = useBrandAccent ? accentColor! : toneEnd;
  return (
    <div
      className="os-island-qv-ring"
      data-tone={tone}
      data-standby={isStandby || undefined}
      data-has-arc={clamped > 0 || undefined}
      style={
        {
          "--ring-glow": useBrandAccent ? accentColor : toneGlow,
        } as React.CSSProperties
      }
    >
      <svg viewBox="0 0 52 52" width="54" height="54" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={strokeStart} stopOpacity={useBrandAccent ? 0.98 : 1} />
            <stop offset="100%" stopColor={strokeEnd} stopOpacity={useBrandAccent ? 0.72 : 1} />
          </linearGradient>
        </defs>
        <circle className="os-island-qv-ring-well" cx="26" cy="26" r="15.2" />
        <circle
          className={`os-island-qv-ring-track ${isStandby ? "is-standby" : ""}`}
          cx="26"
          cy="26"
          r={RING_RADIUS}
        />
        {clamped > 0 && (
          <circle
            className="os-island-qv-ring-fill"
            cx="26"
            cy="26"
            r={RING_RADIUS}
            stroke={`url(#${gradId})`}
            strokeDasharray={RING_CIRCUMFERENCE.toFixed(2)}
            strokeDashoffset={dashOffset.toFixed(2)}
          />
        )}
      </svg>
      <span className="os-island-qv-ring-text">{centerText}</span>
    </div>
  );
}

export function DynamicIslandBentoOverview({
  overviewNav,
  overviewRange,
  shareRange,
  effectiveProvider,
  providerScopes,
  providerOverviewCards,
  tokenHorizons,
  sourceShares,
  speedTheme,
  speedMetrics,
  activeDispatchesCount,
  systemSample,
  cpuHistory,
  memHistory,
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
  scopedLocalSavings,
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
  locale,
  t,
  onSelectOverviewNav,
  onSelectProvider,
  onSelectRange,
  onSelectShareRange,
  onSelectHeatmapMode,
  onCycleSpeedTheme,
  onHoverCell,
  onHoverBar,
}: DynamicIslandBentoOverviewProps) {
  const tokenHeroValue = overview.hasMeteredTokens
    ? formatTokens(overview.totalTokens)
    : overview.callsCount > 0
      ? "0"
      : "—";

  const efficiencyTone: "ok" | "warn" | "down" | undefined =
    overview.cacheHitPct !== null
      ? "ok"
      : overview.reliabilityPct === null
        ? undefined
        : overview.reliabilityPct >= 90
          ? "ok"
          : overview.reliabilityPct >= 50
            ? "warn"
            : "down";

  const engineHeadline =
    scopedActiveLabel ?? (isProviderScoped ? selectedScopeLabel : topModelRawLabel) ?? t("本机工作站", "Local OS");
  const topModelDisplay = overview.topModelLabel ?? scopedActiveLabel ?? t("待命就绪", "Standby");

  const todayRollupText = scopedHasReportedTokens
    ? formatTokens(scopedRollups.todayTokens)
    : scopedTotalsCalls > 0
      ? "0"
      : "—";
  const last30dRollupText =
    scopedRollups.last30dTokens > 0 || scopedHasReportedTokens
      ? formatTokens(scopedRollups.last30dTokens)
      : scopedTotalsCalls > 0
        ? "0"
        : "—";
  const cumulativeRollupText =
    scopedRollups.cumulativeTokens > 0 || scopedHasReportedTokens
      ? formatTokens(scopedRollups.cumulativeTokens)
      : scopedTotalsCalls > 0
        ? "0"
        : "—";

  const detailRate = speedMetrics.latestRate ?? speedMetrics.avgRate;
  const detailTier = resolveSpeedTier(detailRate, speedTheme, locale);
  const [hoveredShareId, setHoveredShareId] = useState<ProviderScopeId | null>(null);
  const hoveredShareItem = hoveredShareId
    ? sourceShares.items.find((item) => item.id === hoveredShareId) ?? null
    : null;

  const renderHeatmapBlock = (showScopeBadge: boolean, withSidecar: boolean) => (
    <div className="os-island-heatmap-card" data-bento-subpanel="overview">
      <div className="os-island-card-head">
        <div className="os-island-heatmap-title">
          <span>{t("Token 活动", "Token activity")}</span>
          {showScopeBadge && (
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

      <div className={withSidecar ? "os-island-activity-split" : "os-island-activity-full"}>
        <div className="os-island-heatmap-wrap is-compact-matrix">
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
          <div className="os-island-heatmap-footer">
            <div className="os-island-heatmap-months" aria-hidden="true">
              {heatmap.monthTicks.map((tick) => (
                <span key={`${tick.weekIndex}-${tick.label}`} style={{ gridColumnStart: tick.weekIndex + 1 }}>
                  {tick.label}
                </span>
              ))}
            </div>
            <div className="os-island-heatmap-legend" aria-hidden="true">
              <span>{t("少", "Less")}</span>
              <i data-level="0" />
              <i data-level="1" />
              <i data-level="2" />
              <i data-level="3" />
              <i data-level="4" />
              <span>{t("多", "More")}</span>
            </div>
          </div>
        </div>

        {withSidecar && (
          <div className="os-island-activity-sidecar">
            <div className="os-island-token-rollups">
              <div className="os-island-rollup-col">
                <small>{t("今日", "Today")}</small>
                <strong>{todayRollupText}</strong>
              </div>
              <div className="os-island-rollup-col" title={legacyHistoryNote}>
                <small>{t("30 天", "30d")}</small>
                <strong>{last30dRollupText}</strong>
              </div>
              <div className="os-island-rollup-col" title={legacyHistoryNote}>
                <small>{t("累计", "Total")}</small>
                <strong>{cumulativeRollupText}</strong>
              </div>
            </div>

            <div className="os-island-top-model-chip" data-kpi="top-model">
              <small>{t("主力模型", "Top model")}</small>
              <strong title={topModelDisplay}>{topModelDisplay}</strong>
            </div>

            <div className="os-island-ag-faust">
              <p className="os-island-ag-faust-main">
                {t(
                  `约 ${overview.faustCopiesLabel} 本《浮士德》阅读量`,
                  `~${overview.faustCopiesLabel}× Faust token volume`,
                )}
              </p>
              <p className="os-island-ag-faust-sub">
                {t("仅统计本机保存会话", "Local saved sessions only")}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  // ── SINGLE AGENT DETAIL PAGE (QuotaView 1.0 usage-codex layout) ──
  if (isProviderScoped) {
    return (
      <div className="os-island-agent-detail" data-testid="os-island-agent-detail" data-provider={effectiveProvider}>
        <div className="os-island-detail-brand">
          <div className="os-island-detail-brand-left">
            <span className="os-island-brand-mark" aria-hidden="true">
              <AgentBrandIcon id={heroIconId} />
            </span>
            <strong className="os-island-brand-title">{selectedScopeLabel}</strong>
            {scopedRuntimeStatus && (
              <span className="os-island-badge" data-health={scopedRuntimeStatus.standby ? "standby" : scopedRuntimeStatus.health}>
                {statusBadge(scopedRuntimeStatus, t)}
              </span>
            )}
          </div>
          {detailRate !== undefined && detailRate > 0 && (
            <button
              type="button"
              className="os-island-tier-pill"
              data-tier-level={detailTier.level}
              style={{ "--tier-accent": detailTier.accent } as React.CSSProperties}
              onClick={onCycleSpeedTheme}
              title={t("点击切换速度称号主题", "Click to switch speed title theme")}
            >
              {detailTier.label} · {detailRate >= 10 ? Math.round(detailRate) : detailRate.toFixed(1)} tok/s
            </button>
          )}
        </div>

        <div className="os-island-detail-hero">
          <div className="os-island-detail-hero-left">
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
                {quota.mode === "budgeted" && (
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

            <div className="os-island-token-rollups">
              <div className="os-island-rollup-col">
                <small>{t("今日 Token", "Latest tokens")}</small>
                <strong>{todayRollupText}</strong>
              </div>
              <div className="os-island-rollup-col" title={legacyHistoryNote}>
                <small>{t("30 天 Token", "30-day tokens")}</small>
                <strong>{last30dRollupText}</strong>
              </div>
              <div className="os-island-rollup-col" title={legacyHistoryNote}>
                <small>{t("累计 Token", "Total tokens")}</small>
                <strong>{cumulativeRollupText}</strong>
              </div>
            </div>
          </div>

          <div className="os-island-account-glass os-island-detail-engine-card">
            <div className="os-island-card-head">
              <span>{t("引擎档案", "Engine")}</span>
              <span className="os-island-card-meta">{scopedModels.length} {t("模型", "models")}</span>
            </div>
            <strong className="os-island-account-name" title={speedMetrics.billingTierLabel}>
              {speedMetrics.billingTierLabel}
            </strong>
            <div className="os-island-account-kv">
              <span>{t("平均速度", "Avg speed")}</span>
              <strong>
                {speedMetrics.avgRate !== undefined
                  ? `${speedMetrics.avgRate >= 10 ? Math.round(speedMetrics.avgRate) : speedMetrics.avgRate.toFixed(1)} tok/s`
                  : "—"}
              </strong>
            </div>
            <div className="os-island-account-kv">
              <span>{overview.cacheHitPct !== null ? t("缓存命中", "Cache hit") : t("平均耗时", "Avg latency")}</span>
              <strong>
                {overview.cacheHitPct !== null
                  ? `${overview.cacheHitPct.toFixed(1)}%`
                  : speedMetrics.avgLatencyMs !== undefined
                    ? formatDurationMs(speedMetrics.avgLatencyMs)
                    : "—"}
              </strong>
            </div>
            <div className="os-island-account-bottom">
              <span className="os-island-emblem-tile is-compact" aria-hidden="true">
                <AgentBrandIcon id={heroIconId} />
              </span>
              <div className="os-island-account-reset">
                <span>{scopedLocalSavings ? t("本地节省", "Saved") : t("成功率", "Success")}</span>
                <strong>
                  {scopedLocalSavings || (overview.reliabilityPct !== null ? `${overview.reliabilityPct.toFixed(0)}%` : "—")}
                </strong>
              </div>
            </div>
          </div>
        </div>

        <div className="os-island-account-glass os-island-cost-strip">
          <div className="os-island-cost-col">
            <span className="os-island-cost-label">
              {t("成本估算", "Cost estimate")}
              <span className="os-island-scope-badge" title={legacyHistoryNote}>{selectedScopeLabel}</span>
            </span>
            <strong className="os-island-cost-hero">{cost30dDisplay}</strong>
            <span className="os-island-cost-sub">
              {scopedHistoryDaysCount > 1 ? t("近 30 天", "30 days") : t("本周期累计", "Period")}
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
            <span className="os-island-cost-label is-muted">{t("今日估算", "Latest")}</span>
            <strong className="os-island-cost-today">{costTodayDisplay}</strong>
            <span className="os-island-cost-sub">{t("参考估算", "Estimated")}</span>
          </div>
        </div>

        <div className="os-island-account-glass os-island-detail-heatmap-box">
          {renderHeatmapBlock(true, false)}
        </div>
      </div>
    );
  }

  // ── MULTI-AGENT OVERVIEW PAGE (QuotaView 1.0 usage-overview + Agent Speed live strip) ──
  return (
    <>
      {providerOverviewCards.length > 0 && (
        <div className="os-island-qv-ring-grid" data-testid="os-island-provider-ring-grid">
          {providerOverviewCards.slice(0, 6).map((card) => {
            const isStandby = !card.hasActivity && card.ringPct === 0;
            return (
              <button
                key={card.id}
                type="button"
                className="os-island-qv-card"
                data-provider={card.id}
                data-active={card.isActive || undefined}
                data-primary={card.isPrimary || undefined}
                data-idle={isStandby || undefined}
                style={{ "--card-accent": card.color } as React.CSSProperties}
                onClick={() => onSelectProvider(card.id)}
                title={t(`查看 ${card.label} 详情`, `Inspect ${card.enLabel} details`)}
              >
                <div className="os-island-qv-card-head">
                  <span className="os-island-qv-card-title">
                    <span className="os-island-qv-card-brand" aria-hidden="true">
                      <AgentBrandIcon id={card.iconId} />
                    </span>
                    <span className="os-island-qv-card-name">{t(card.label, card.enLabel)}</span>
                  </span>
                  {card.isPrimary && (
                    <span className="os-island-primary-badge">{t("主力", "Primary")}</span>
                  )}
                </div>
                <ProviderRingGauge
                  pct={card.ringPct}
                  tone={card.ringTone}
                  accentColor={card.color}
                  isStandby={isStandby}
                  centerText={card.centerText}
                />
                <span className="os-island-qv-card-sub">{card.subtitle}</span>
              </button>
            );
          })}
        </div>
      )}

      <DynamicIslandLiveStrip
        currentRate={speedMetrics.latestRate ?? speedMetrics.avgRate}
        isLiveRate={activeDispatchesCount > 0}
        peakRate={speedMetrics.peakRate}
        speedSeries={speedMetrics.speedSeries}
        activeCount={activeDispatchesCount}
        speedTheme={speedTheme}
        systemSample={systemSample}
        cpuHistory={cpuHistory}
        memHistory={memHistory}
        locale={locale}
        t={t}
        onCycleSpeedTheme={onCycleSpeedTheme}
      />

      <div className="os-island-qv-summary-card">
        <div className="os-island-qv-horizons" data-testid="os-island-token-horizons">
          <div className="os-island-qv-section-head">
            <span className="os-island-qv-section-label">{t("Token 总览", "Token overview")}</span>
            <span className="os-island-qv-section-unit" aria-hidden="true">tokens</span>
          </div>
          <div className="os-island-qv-horizon-row">
            {(
              [
                ["day1", t("1 天", "1 day"), tokenHorizons.day1, false],
                ["week1", t("1 周", "1 week"), tokenHorizons.week1, false],
                ["month1", t("1 月", "1 month"), tokenHorizons.month1, false],
                ["total", t("累计", "Total"), tokenHorizons.total, true],
              ] as const
            ).map(([key, label, value, isTotal]) => (
              <div
                key={key}
                className="os-island-qv-horizon-col"
                data-zero={value === 0 ? "true" : undefined}
                data-emphasis={isTotal && value > 0 ? "true" : undefined}
              >
                <small>{label}</small>
                <strong>{formatTokens(value)}</strong>
              </div>
            ))}
          </div>
        </div>

        {sourceShares.items.length > 0 && (
          <div
            className="os-island-qv-share"
            data-testid="os-island-source-share"
            data-has-hover={hoveredShareItem ? "true" : undefined}
          >
            <div className="os-island-card-head">
              <span className="os-island-qv-section-label">{t("按来源占比", "Share by reporting source")}</span>
              <div className="os-island-seg-tabs" role="tablist" aria-label={t("来源占比窗口", "Source share window")}>
                {(
                  [
                    ["1d", "1D"],
                    ["7d", "1W"],
                    ["30d", "1M"],
                    ["all", t("全部", "ALL")],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={shareRange === id}
                    className={`os-island-seg-tab ${shareRange === id ? "is-active" : ""}`}
                    onClick={() => onSelectShareRange(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="os-island-share-bar"
              role="group"
              aria-label={t("各模型来源用量占比条", "Token share bar by source")}
              onMouseLeave={() => setHoveredShareId(null)}
            >
              {sourceShares.items.map((item) => {
                const isHighlighted = hoveredShareItem?.id === item.id;
                const isDimmed = Boolean(hoveredShareItem && hoveredShareItem.id !== item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="os-island-share-seg"
                    data-highlighted={isHighlighted || undefined}
                    data-dimmed={isDimmed || undefined}
                    style={{ flexGrow: item.sharePct, "--seg-color": item.color } as React.CSSProperties}
                    title={`${t(item.label, item.enLabel)} · ${item.sharePct}% (${formatTokens(item.tokens)} tok)`}
                    onMouseEnter={() => setHoveredShareId(item.id)}
                    onFocus={() => setHoveredShareId(item.id)}
                    onBlur={() => setHoveredShareId((prev) => (prev === item.id ? null : prev))}
                    onClick={() => onSelectProvider(item.id)}
                  >
                    {item.sharePct >= 20 ? (
                      <span className="os-island-share-seg-label">
                        {t(item.label, item.enLabel)} <em>{item.sharePct}%</em>
                      </span>
                    ) : item.sharePct >= 11 ? (
                      <span className="os-island-share-seg-label">
                        <em>{item.sharePct}%</em>
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="os-island-share-legend" onMouseLeave={() => setHoveredShareId(null)}>
              <div className="os-island-share-dots">
                {sourceShares.items.slice(0, 5).map((item) => {
                  const isHighlighted = hoveredShareItem?.id === item.id;
                  const isDimmed = Boolean(hoveredShareItem && hoveredShareItem.id !== item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="os-island-share-dot-btn"
                      data-highlighted={isHighlighted || undefined}
                      data-dimmed={isDimmed || undefined}
                      style={{ "--seg-color": item.color } as React.CSSProperties}
                      onMouseEnter={() => setHoveredShareId(item.id)}
                      onFocus={() => setHoveredShareId(item.id)}
                      onBlur={() => setHoveredShareId((prev) => (prev === item.id ? null : prev))}
                      onClick={() => onSelectProvider(item.id)}
                    >
                      <i aria-hidden="true" />
                      <span>{t(item.label, item.enLabel)}</span>
                      <em>{item.sharePct}%</em>
                    </button>
                  );
                })}
              </div>
              <span className="os-island-share-total" aria-live="polite">
                {hoveredShareItem
                  ? sourceShares.usesCallWeight
                    ? `${t(hoveredShareItem.label, hoveredShareItem.enLabel)} · ${hoveredShareItem.calls} ${t("次", "calls")}`
                    : `${t(hoveredShareItem.label, hoveredShareItem.enLabel)} · ${formatTokens(hoveredShareItem.tokens)}`
                  : sourceShares.usesCallWeight
                    ? `${sourceShares.totalCalls} ${t("次", "calls")}`
                    : `${formatTokens(sourceShares.totalTokens)} Tokens`}
              </span>
            </div>
          </div>
        )}
      </div>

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

        <div className="os-island-ag-kpi-grid is-four-col">
          <div className="os-island-ag-kpi-card" data-kpi="calls">
            <span className="os-island-ag-kpi-label">{t("调用次数", "Calls")}</span>
            <strong className="os-island-ag-kpi-value">{overview.callsCount.toLocaleString("en-US")}</strong>
            <small className="os-island-ag-kpi-sub">
              {savedSessionsCount !== null && savedSessionsCount > 0
                ? t(
                    `${savedSessionsCount} 会话 · ${savedMessagesCount ?? 0} 消息`,
                    `${savedSessionsCount} sess · ${savedMessagesCount ?? 0} msgs`,
                  )
                : t(`${scopedModels.length} 个模型通道`, `${scopedModels.length} model channels`)}
            </small>
          </div>

          <div className="os-island-ag-kpi-card" data-kpi="tokens">
            <span className="os-island-ag-kpi-label">{t("Token 总量", "Total Tokens")}</span>
            <strong className="os-island-ag-kpi-value">{tokenHeroValue}</strong>
            <small className="os-island-ag-kpi-sub">
              {overview.totalTokens > 0
                ? t(`输入 ${overview.inputSharePct}% · 输出 ${overview.outputSharePct}%`, `In ${overview.inputSharePct}% · Out ${overview.outputSharePct}%`)
                : overview.callsCount > 0
                  ? t("当前调用未上报计量", "Unmetered CLI calls")
                  : t("暂无消耗", "No usage yet")}
            </small>
          </div>

          <div className="os-island-ag-kpi-card" data-kpi="active-days">
            <span className="os-island-ag-kpi-label">{t("活跃天数", "Active Days")}</span>
            <strong className="os-island-ag-kpi-value">{overview.activeDays}</strong>
            <small className="os-island-ag-kpi-sub">
              {overviewRange === "7d"
                ? t("近 7 天窗口", "Last 7 days")
                : overviewRange === "30d"
                  ? t("近 30 天窗口", "Last 30 days")
                  : t("全部本地记录", "All local history")}
            </small>
          </div>

          <div className="os-island-ag-kpi-card" data-kpi="efficiency" data-tone={efficiencyTone}>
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
            <small className="os-island-ag-kpi-sub">
              {overview.cacheHitPct !== null
                ? overview.cacheHitPct >= 50
                  ? t("高于均值", "Above avg")
                  : t(`命中 ${formatTokens(overview.cachedTokens)}`, `${formatTokens(overview.cachedTokens)} cached`)
                : overview.callsCount > 0
                  ? overview.failuresCount === 0
                    ? t("稳定运行", "0 failed")
                    : t(`${overview.failuresCount} 次失败`, `${overview.failuresCount} failed`)
                  : t("待命观察", "Standby")}
            </small>
          </div>
        </div>

        {overviewNav === "models" ? (
          <div className="os-island-heatmap-card" data-bento-subpanel="models">
            <div className="os-island-card-head">
              <div className="os-island-heatmap-title">
                <span>{t("活跃模型排行", "Active Model Leaderboard")}</span>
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
          renderHeatmapBlock(false, true)
        )}
      </div>

      <div className="os-island-bento-duo">
        <div className="os-island-account-glass os-island-quota-card">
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
            <span className="os-island-quota-used">{quota.usedLabel}</span>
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
          <div className="os-island-quota-engine-foot">
            <span className="os-island-emblem-tile is-compact" aria-hidden="true">
              <AgentBrandIcon id={heroIconId} />
            </span>
            <div className="os-island-quota-engine-copy">
              <strong title={engineHeadline}>{engineHeadline}</strong>
              <small>
                {budgetRevision
                  ? `${t("剩余", "Rem")} ${quota.remainingCalls ?? 0} · v${budgetRevision}`
                  : `${t("在线引擎", "Online")} ${healthyServicesCount}/${totalServiceRowsCount || 0}`}
              </small>
            </div>
          </div>
        </div>

        <div className="os-island-account-glass os-island-cost-card">
          <div className="os-island-cost-head">
            <span className="os-island-cost-label">{t("成本估算", "Cost estimate")}</span>
            <span className="os-island-card-meta">
              {scopedHistoryDaysCount > 1 ? t("近 30 天", "30 days") : t("今日估算", "Today")}
            </span>
          </div>

          <div className="os-island-cost-metrics">
            <div className="os-island-cost-col">
              <strong className="os-island-cost-hero">{cost30dDisplay}</strong>
              <span className="os-island-cost-sub">
                {scopedHistoryDaysCount > 1 ? t("30 天折算", "30d total") : t("本周期累计", "Period")}
              </span>
            </div>
            <div className="os-island-cost-col is-right">
              <strong className="os-island-cost-today">{costTodayDisplay}</strong>
              <span className="os-island-cost-sub">{t("今日估算", "Today est.")}</span>
            </div>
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
        </div>
      </div>
    </>
  );
}
