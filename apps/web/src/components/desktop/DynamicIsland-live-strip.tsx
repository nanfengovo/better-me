import { useId } from "react";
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

function formatCompactMemoryPair(usedBytes: number, totalBytes: number): { compact: string; full: string } {
  const full = `${formatMemoryGb(usedBytes)} / ${formatMemoryGb(totalBytes)}`;
  const usedGb = usedBytes / (1024 ** 3);
  const totalGb = totalBytes / (1024 ** 3);
  if (!Number.isFinite(usedGb) || !Number.isFinite(totalGb) || usedGb < 0 || totalGb <= 0) {
    return { compact: full, full };
  }
  const usedText = usedGb >= 100 ? String(Math.round(usedGb)) : usedGb.toFixed(1);
  const totalText = Math.abs(totalGb - Math.round(totalGb)) < 0.05
    ? String(Math.round(totalGb))
    : totalGb.toFixed(1);
  return { compact: `${usedText}/${totalText} GB`, full };
}

function buildSparkGeometry(
  values: readonly number[],
  width: number,
  height: number,
  maxFloor = 10,
): { line: string; area: string } | null {
  const clean = values.filter((val) => Number.isFinite(val));
  if (clean.length < 2) return null;
  const maxVal = Math.max(maxFloor, ...clean);
  const stepX = width / (clean.length - 1);
  const coords = clean.map((val, idx) => ({
    x: Number((idx * stepX).toFixed(1)),
    y: Number((height - 2 - (Math.max(0, val) / maxVal) * (height - 4)).toFixed(1)),
  }));
  const line = coords.map((pt) => `${pt.x},${pt.y}`).join(" ");
  const area = `0,${height} ${line} ${width},${height}`;
  return { line, area };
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

  const speedGradId = useId();
  const cpuGradId = useId();
  const memGradId = useId();

  const cpuPct = systemSample?.cpuPct;
  const memPct = systemSample?.memPct;
  const hasSystemMetrics = cpuPct !== undefined || memPct !== undefined || systemSample?.download !== undefined;
  const memPair =
    systemSample?.memUsedBytes !== undefined && systemSample?.memTotalBytes !== undefined
      ? formatCompactMemoryPair(systemSample.memUsedBytes, systemSample.memTotalBytes)
      : null;

  const speedGeom = buildSparkGeometry(speedSeries, 108, 22, 20);
  const cpuGeom = buildSparkGeometry(cpuHistory, 64, 16, 100);
  const memGeom = buildSparkGeometry(memHistory, 64, 16, 100);

  return (
    <div className="os-island-live-strip" data-testid="os-island-live-strip">
      <div
        className="os-island-speed-card"
        data-active={isLiveRate || undefined}
        style={{ "--speed-accent": safeRate > 0 ? tier.accent : "rgba(148, 163, 184, 0.5)" } as React.CSSProperties}
      >
        <div className="os-island-speed-dial" data-lit={litCount > 0 || undefined} aria-hidden="true">
          <svg viewBox="0 0 64 64" width="54" height="54">
            <circle className="os-island-speed-dial-ring" cx="32" cy="32" r="19.2" />
            {Array.from({ length: LED_COUNT }, (_, idx) => {
              const frac = idx / (LED_COUNT - 1);
              const deg = LED_START_DEG + frac * LED_SWEEP_DEG;
              const rad = (deg * Math.PI) / 180;
              const isMajor = idx === 0 || idx === LED_COUNT - 1 || idx % 5 === 0;
              const innerR = litCount > idx ? 22.0 : isMajor ? 22.2 : 23.4;
              const outerR = isMajor ? 28.8 : 28.4;
              const x1 = 32 + Math.cos(rad) * innerR;
              const y1 = 32 + Math.sin(rad) * innerR;
              const x2 = 32 + Math.cos(rad) * outerR;
              const y2 = 32 + Math.sin(rad) * outerR;
              const lit = idx < litCount;
              return (
                <line
                  key={idx}
                  x1={x1.toFixed(2)}
                  y1={y1.toFixed(2)}
                  x2={x2.toFixed(2)}
                  y2={y2.toFixed(2)}
                  stroke={
                    lit
                      ? heatSegmentColor(frac)
                      : isMajor
                        ? "rgba(255,255,255,0.22)"
                        : "rgba(255,255,255,0.11)"
                  }
                  strokeWidth={lit ? 2.2 : isMajor ? 1.85 : 1.5}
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
          {speedGeom && (
            <svg className="os-island-mini-curve" viewBox="0 0 108 22" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id={speedGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={tier.accent} stopOpacity="0.32" />
                  <stop offset="100%" stopColor={tier.accent} stopOpacity="0" />
                </linearGradient>
              </defs>
              <polygon fill={`url(#${speedGradId})`} points={speedGeom.area} />
              <polyline
                fill="none"
                stroke={tier.accent}
                strokeWidth="1.5"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={speedGeom.line}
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
              {cpuGeom && (
                <svg className="os-island-sys-spark" viewBox="0 0 64 16" aria-hidden="true">
                  <defs>
                    <linearGradient id={cpuGradId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="currentColor" stopOpacity="0.30" />
                      <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  <polygon fill={`url(#${cpuGradId})`} points={cpuGeom.area} />
                  <polyline fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" points={cpuGeom.line} />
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
              <small title={memPair?.full}>
                {memPair
                  ? memPair.compact
                  : hasSystemMetrics
                    ? t("本机内存", "Host RAM")
                    : "—"}
              </small>
              {memGeom && (
                <svg className="os-island-sys-spark" viewBox="0 0 64 16" aria-hidden="true">
                  <defs>
                    <linearGradient id={memGradId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="currentColor" stopOpacity="0.30" />
                      <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  <polygon fill={`url(#${memGradId})`} points={memGeom.area} />
                  <polyline fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" points={memGeom.line} />
                </svg>
              )}
            </div>
          </div>
        </div>

        <div className="os-island-sys-net" title={t("主机物理网卡实时上下行", "Host network download / upload")}>
          <Network size={10} className="os-island-sys-net-icon" aria-hidden="true" />
          <span className="os-island-sys-net-down"><i>↓</i> {formatCompactNet(systemSample?.download)}</span>
          <span className="os-island-sys-net-sep" aria-hidden="true">·</span>
          <span className="os-island-sys-net-up"><i>↑</i> {formatCompactNet(systemSample?.upload)}</span>
        </div>
      </div>
    </div>
  );
}
