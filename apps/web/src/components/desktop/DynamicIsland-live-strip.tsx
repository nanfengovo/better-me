import {
  SPEED_TITLE_THEMES,
  formatMemoryGb,
  resolveSpeedTier,
  type SpeedTitleTheme,
} from "@better-me/agent-contracts/agent-companion-telemetry";
import { Cpu, HardDrive, Network } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";

export type HostSystemSample = {
  at: number;
  download?: number;
  upload?: number;
  cpuPct?: number;
  cpuCores?: number;
  memPct?: number;
  memUsedBytes?: number;
  memTotalBytes?: number;
};

const LED_COUNT = 30;
const LED_START_DEG = 135;
const LED_SWEEP_DEG = 270;

function heatSegmentColor(ratio: number): string {
  if (ratio < 0.22) return "#4cdb90";
  if (ratio < 0.42) return "#52d1eb";
  if (ratio < 0.62) return "#5c94fa";
  if (ratio < 0.8) return "#ad8fff";
  if (ratio < 0.92) return "#fb923c";
  return "#fabe52";
}

function formatCompactNet(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B/s`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB/s`;
}

function buildPolylinePoints(values: readonly number[], width: number, height: number, maxFloor = 10): string {
  const clean = values.filter((val) => Number.isFinite(val));
  if (clean.length < 2) return "";
  const maxVal = Math.max(maxFloor, ...clean);
  const stepX = width / (clean.length - 1);
  return clean
    .map((val, idx) => {
      const x = (idx * stepX).toFixed(1);
      const y = (height - 2 - (Math.max(0, val) / maxVal) * (height - 4)).toFixed(1);
      return `${x},${y}`;
    })
    .join(" ");
}

export function DynamicIslandLiveStrip({
  currentRate,
  isLiveRate,
  peakRate,
  speedSeries,
  activeCount,
  speedTheme,
  systemSample,
  cpuHistory,
  memHistory,
  locale,
  t,
  onCycleSpeedTheme,
}: {
  currentRate?: number;
  isLiveRate: boolean;
  peakRate?: number;
  speedSeries: readonly number[];
  activeCount: number;
  speedTheme: SpeedTitleTheme;
  systemSample: HostSystemSample | null;
  cpuHistory: readonly number[];
  memHistory: readonly number[];
  locale: "zh" | "en";
  t: UiTranslator;
  onCycleSpeedTheme: () => void;
}) {
  const safeRate = typeof currentRate === "number" && Number.isFinite(currentRate) && currentRate > 0 ? currentRate : 0;
  const tier = resolveSpeedTier(safeRate, speedTheme, locale);
  const litCount = safeRate > 0 ? Math.max(1, Math.round(tier.heatRatio * LED_COUNT)) : 0;
  const speedText = safeRate <= 0 ? "0" : safeRate >= 10 ? String(Math.round(safeRate)) : safeRate.toFixed(1);
  const effectivePeak = typeof peakRate === "number" && Number.isFinite(peakRate) && peakRate > 0
    ? Math.max(peakRate, safeRate)
    : safeRate > 0
      ? safeRate
      : undefined;
  const peakText = effectivePeak !== undefined
    ? `${effectivePeak >= 10 ? Math.round(effectivePeak) : effectivePeak.toFixed(1)} tok/s`
    : undefined;
  const tierPillLabel = isLiveRate && safeRate <= 0 ? t("测速中", "Sampling") : tier.label;
  const themeMeta = SPEED_TITLE_THEMES.find((item) => item.id === speedTheme) ?? SPEED_TITLE_THEMES[0]!;
  const themeLabel = locale === "en" ? themeMeta.en : themeMeta.zh;

  const cpuPct = systemSample?.cpuPct;
  const memPct = systemSample?.memPct;
  const hasSystemMetrics = cpuPct !== undefined || memPct !== undefined || systemSample?.download !== undefined;

  const speedPoints = buildPolylinePoints(speedSeries, 108, 22, 20);
  const cpuPoints = buildPolylinePoints(cpuHistory, 72, 16, 100);
  const memPoints = buildPolylinePoints(memHistory, 72, 16, 100);

  return (
    <div className="os-island-live-strip" data-testid="os-island-live-strip">
      <div className="os-island-speed-card" data-active={isLiveRate || undefined}>
        <div className="os-island-speed-dial" aria-hidden="true">
          <svg viewBox="0 0 64 64" width="54" height="54">
            {Array.from({ length: LED_COUNT }, (_, idx) => {
              const frac = idx / (LED_COUNT - 1);
              const deg = LED_START_DEG + frac * LED_SWEEP_DEG;
              const rad = (deg * Math.PI) / 180;
              const x1 = 32 + Math.cos(rad) * 23;
              const y1 = 32 + Math.sin(rad) * 23;
              const x2 = 32 + Math.cos(rad) * 28.5;
              const y2 = 32 + Math.sin(rad) * 28.5;
              const lit = idx < litCount;
              return (
                <line
                  key={idx}
                  x1={x1.toFixed(2)}
                  y1={y1.toFixed(2)}
                  x2={x2.toFixed(2)}
                  y2={y2.toFixed(2)}
                  stroke={lit ? heatSegmentColor(frac) : "rgba(255,255,255,0.12)"}
                  strokeWidth={lit ? 2.2 : 1.7}
                  strokeLinecap="round"
                />
              );
            })}
          </svg>
          <span className="os-island-speed-dial-num" style={{ color: safeRate > 0 ? tier.accent : undefined }}>
            {speedText}
          </span>
        </div>

        <div className="os-island-speed-meta">
          <div className="os-island-speed-head">
            <strong className="os-island-speed-value">
              {speedText}
              <small>tok/s</small>
            </strong>
            <button
              type="button"
              className="os-island-tier-pill"
              data-tier-level={tier.level}
              style={{ "--tier-accent": tier.accent } as React.CSSProperties}
              title={t(
                `速度称号主题：${themeLabel}（点击切换）`,
                `Speed title theme: ${themeLabel} (click to cycle)`,
              )}
              onClick={onCycleSpeedTheme}
            >
              {tierPillLabel}
            </button>
          </div>
          <div className="os-island-speed-sub">
            <span>
              {isLiveRate
                ? t(`实时 · ${activeCount} 个运行中`, `Live · ${activeCount} running`)
                : safeRate > 0
                  ? t("近期均速", "Recent avg")
                  : t("待机观察", "Standby")}
            </span>
            {peakText && <span className="os-island-speed-peak">{t(`峰值 ${peakText}`, `Peak ${peakText}`)}</span>}
          </div>
          {speedPoints && (
            <svg className="os-island-mini-curve" viewBox="0 0 108 22" preserveAspectRatio="none" aria-hidden="true">
              <polyline
                fill="none"
                stroke={tier.accent}
                strokeWidth="1.5"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={speedPoints}
              />
            </svg>
          )}
        </div>
      </div>

      <div className="os-island-sys-card" data-testid="os-island-system-usage">
        <div className="os-island-sys-grid">
          <div className="os-island-sys-cell" data-hot={cpuPct !== undefined && cpuPct >= 90 ? "true" : undefined}>
            <div className="os-island-sys-head">
              <span className="os-island-sys-label">
                <Cpu size={10} aria-hidden="true" />
                CPU
              </span>
              <strong className="os-island-sys-val">{cpuPct !== undefined ? `${Math.round(cpuPct)}%` : "—"}</strong>
            </div>
            <div className="os-island-sys-bar" aria-hidden="true">
              <span style={{ width: `${cpuPct !== undefined && cpuPct > 0 ? Math.max(4, Math.min(100, cpuPct)) : 0}%` }} />
            </div>
            <div className="os-island-sys-foot">
              <small>{systemSample?.cpuCores ? `${systemSample.cpuCores}C` : t("按需采样", "On demand")}</small>
              {cpuPoints && (
                <svg className="os-island-sys-spark" viewBox="0 0 72 16" aria-hidden="true">
                  <polyline fill="none" stroke="currentColor" strokeWidth="1.35" points={cpuPoints} />
                </svg>
              )}
            </div>
          </div>

          <div className="os-island-sys-cell" data-hot={memPct !== undefined && memPct >= 90 ? "true" : undefined}>
            <div className="os-island-sys-head">
              <span className="os-island-sys-label">
                <HardDrive size={10} aria-hidden="true" />
                {t("内存", "RAM")}
              </span>
              <strong className="os-island-sys-val">{memPct !== undefined ? `${Math.round(memPct)}%` : "—"}</strong>
            </div>
            <div className="os-island-sys-bar" aria-hidden="true">
              <span style={{ width: `${memPct !== undefined && memPct > 0 ? Math.max(4, Math.min(100, memPct)) : 0}%` }} />
            </div>
            <div className="os-island-sys-foot">
              <small>
                {systemSample?.memUsedBytes !== undefined && systemSample?.memTotalBytes !== undefined
                  ? `${formatMemoryGb(systemSample.memUsedBytes)} / ${formatMemoryGb(systemSample.memTotalBytes)}`
                  : hasSystemMetrics
                    ? t("本机内存", "Host RAM")
                    : "—"}
              </small>
              {memPoints && (
                <svg className="os-island-sys-spark" viewBox="0 0 72 16" aria-hidden="true">
                  <polyline fill="none" stroke="currentColor" strokeWidth="1.35" points={memPoints} />
                </svg>
              )}
            </div>
          </div>
        </div>

        <div className="os-island-sys-net" title={t("主机物理网卡实时上下行", "Host network download / upload")}>
          <Network size={10} aria-hidden="true" />
          <span>↓ {formatCompactNet(systemSample?.download)}</span>
          <span>↑ {formatCompactNet(systemSample?.upload)}</span>
        </div>
      </div>
    </div>
  );
}
