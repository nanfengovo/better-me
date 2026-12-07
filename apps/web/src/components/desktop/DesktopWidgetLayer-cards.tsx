import type { CSSProperties, Dispatch, KeyboardEvent as ReactKeyboardEvent, SetStateAction } from "react";
import { MapPin, Pause, Play, RefreshCw, RotateCcw, Sparkles, Zap } from "lucide-react";
import type { DesktopLiveTelemetry } from "../../lib/desktop-live-telemetry";
import type { DesktopPage } from "./desktop-app-registry";
import { OPEN_STATUS_EVENT } from "./DynamicIsland";
import type { WidgetCardId } from "./DesktopWidgetLayer-snap";
import type { useWidgetClockAndTelemetry } from "./DesktopWidgetLayer-telemetry";
import {
  WeatherSkyIcon,
  mapWmoWeatherCode,
  type LiveWeatherSnapshot,
  type WeatherCitySpec,
  type WeatherSkyPalette,
} from "./DesktopWidgetLayer-weather";

function openDynamicIsland(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new window.Event(OPEN_STATUS_EVENT));
  }
}

export function DesktopWidgetCardSurface({
  cardId,
  locale,
  now,
  telemetry,
  pendingNumeric,
  sprintRunning,
  setSprintRunning,
  sprintSeconds,
  setSprintSeconds,
  currentCity,
  weatherLiveEnabled,
  weatherSnapshot,
  weatherLoading,
  onCycleCity,
  onRefreshWeather,
  onToggleWeatherLive,
  clockAngles,
  aiTelemetry,
  channelMatrix,
  statusLoading,
  onNavigate,
  onAiConfig,
  t,
}: {
  cardId: WidgetCardId;
  locale: string;
  now: Date;
  telemetry?: DesktopLiveTelemetry;
  pendingNumeric: number;
  sprintRunning: boolean;
  setSprintRunning: Dispatch<SetStateAction<boolean>>;
  sprintSeconds: number;
  setSprintSeconds: Dispatch<SetStateAction<number>>;
  currentCity: WeatherCitySpec;
  weatherLiveEnabled: boolean;
  weatherSnapshot: LiveWeatherSnapshot | null;
  weatherLoading: boolean;
  onCycleCity: () => void;
  onRefreshWeather: () => void;
  onToggleWeatherLive: () => void;
  clockAngles: ReturnType<typeof useWidgetClockAndTelemetry>["clockAngles"];
  aiTelemetry: ReturnType<typeof useWidgetClockAndTelemetry>["aiTelemetry"];
  channelMatrix: ReturnType<typeof useWidgetClockAndTelemetry>["channelMatrix"];
  statusLoading: boolean;
  onNavigate: (page: DesktopPage) => void;
  onAiConfig?: () => void;
  t: (zh: string, en: string) => string;
}) {
  const handleAiRowsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openDynamicIsland();
    }
  };

  switch (cardId) {
    case "clock":
      return (
        <div className="os-widget-surface is-clock">
          <svg className="os-widget-clock-dial" width="92" height="92" viewBox="0 0 92 92" aria-hidden="true">
            <defs>
              <radialGradient id="bm-horology-face" cx="50%" cy="35%" r="65%">
                <stop offset="0%" stopColor="rgba(30, 41, 59, 0.28)" />
                <stop offset="100%" stopColor="rgba(15, 23, 42, 0.48)" />
              </radialGradient>
            </defs>
            <circle cx="46" cy="46" r="43" fill="url(#bm-horology-face)" stroke="rgba(255, 255, 255, 0.36)" strokeWidth="1.25" />
            <circle cx="46" cy="46" r="41.4" fill="none" stroke="rgba(255, 255, 255, 0.08)" strokeWidth="0.75" />
            {Array.from({ length: 60 }, (_, idx) => {
              const isHour = idx % 5 === 0;
              const isCardinal = idx % 15 === 0;
              const y2 = isCardinal ? 11.8 : isHour ? 10.2 : 7.6;
              const stroke = isCardinal
                ? "rgba(255, 255, 255, 0.94)"
                : isHour
                  ? "rgba(255, 255, 255, 0.68)"
                  : "rgba(255, 255, 255, 0.24)";
              const strokeWidth = isCardinal ? "1.65" : isHour ? "1.2" : "0.75";
              return (
                <line
                  key={idx}
                  x1="46"
                  y1="5.2"
                  x2="46"
                  y2={y2}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  transform={`rotate(${idx * 6} 46 46)`}
                />
              );
            })}
            <g transform={`rotate(${clockAngles.hourDeg.toFixed(2)} 46 46)`}>
              <line x1="46" y1="46" x2="46" y2="38" stroke="rgba(255, 255, 255, 0.85)" strokeWidth="1.6" strokeLinecap="round" />
              <line x1="46" y1="38.5" x2="46" y2="23" stroke="#FFFFFF" strokeWidth="3.1" strokeLinecap="round" />
            </g>
            <g transform={`rotate(${clockAngles.minDeg.toFixed(2)} 46 46)`}>
              <line x1="46" y1="46" x2="46" y2="37.5" stroke="rgba(248, 250, 252, 0.85)" strokeWidth="1.4" strokeLinecap="round" />
              <line x1="46" y1="38" x2="46" y2="12.5" stroke="#F8FAFC" strokeWidth="2.3" strokeLinecap="round" />
            </g>
            <line
              x1="46"
              y1="55.5"
              x2="46"
              y2="8.8"
              stroke="#FF453A"
              strokeWidth="1.15"
              strokeLinecap="round"
              transform={`rotate(${clockAngles.secDeg.toFixed(2)} 46 46)`}
            />
            <circle cx="46" cy="46" r="2.9" fill="#FF453A" />
            <circle cx="46" cy="46" r="1.15" fill="#FFFFFF" />
          </svg>
          <div className="os-widget-clock-readout">
            <div className="os-widget-clock-time">{clockAngles.hhmm}</div>
            <div className="os-widget-clock-date">{clockAngles.dateLabel}</div>
          </div>
        </div>
      );

    case "focus-pulse": {
      const sprintMm = String(Math.floor(sprintSeconds / 60)).padStart(2, "0");
      const sprintSs = String(sprintSeconds % 60).padStart(2, "0");
      const readinessDisplay = telemetry !== undefined ? `${telemetry.readinessScore}%` : "--";
      const pendingDisplay = locale === "zh" ? `${pendingNumeric} 项` : `${pendingNumeric} items`;
      const readinessScale = telemetry !== undefined ? Math.max(0, Math.min(1, telemetry.readinessScore / 100)) : 0;
      return (
        <div className="os-widget-surface is-focus">
          <div className="os-widget-focus-head">
            <span className="os-widget-focus-kicker">
              <span className="os-widget-focus-emblem" aria-hidden="true">
                <Zap size={11} />
              </span>
              <span>{t("今日专注与目标", "Daily Focus & Sprint")}</span>
            </span>
            <div className="os-widget-focus-controls">
              <button
                type="button"
                data-widget-action
                className="os-widget-sprint-btn"
                aria-pressed={sprintRunning}
                onClick={() => setSprintRunning((v) => !v)}
              >
                <i className="os-widget-sprint-dot" data-running={sprintRunning ? "true" : undefined} aria-hidden="true" />
                {sprintRunning ? <Pause size={9.5} /> : <Play size={9.5} />}
                <span>{`${sprintMm}:${sprintSs}`}</span>
              </button>
              {sprintSeconds !== 25 * 60 && (
                <button
                  type="button"
                  data-widget-action
                  className="os-widget-sprint-reset"
                  aria-label={t("重置专注计时", "Reset focus timer")}
                  onClick={() => {
                    setSprintRunning(false);
                    setSprintSeconds(25 * 60);
                  }}
                >
                  <RotateCcw size={10} />
                </button>
              )}
            </div>
          </div>
          <div className="os-widget-focus-stats">
            <div className="os-widget-focus-tile">
              <strong>{readinessDisplay}</strong>
              <small>{t("简历就绪度", "Readiness")}</small>
              <span className="os-widget-focus-microbar" aria-hidden="true">
                <i style={{ "--focus-scale": readinessScale.toFixed(3) } as CSSProperties} />
              </span>
            </div>
            <div className="os-widget-focus-tile">
              <strong>{pendingDisplay}</strong>
              <small className="os-widget-focus-queue-meta">
                <i data-active={pendingNumeric > 0 ? "true" : undefined} aria-hidden="true" />
                <span>{t("待续接队列", "Continuity queue")}</span>
              </small>
            </div>
          </div>
          <div className="os-widget-focus-actions">
            <button type="button" data-widget-action onClick={() => onNavigate("home")}>
              {t("今日中枢", "Today Hub")}
            </button>
            <button type="button" data-widget-action onClick={() => onNavigate("resume")}>
              {t("简历精修", "Resume Studio")}
            </button>
          </div>
        </div>
      );
    }

    case "weather": {
      const mappedWeather = weatherSnapshot ? mapWmoWeatherCode(weatherSnapshot.weatherCode) : null;
      const currentHour = now.getHours();
      const isNightHour = currentHour >= 19 || currentHour < 6;
      const weatherSky: WeatherSkyPalette = mappedWeather
        ? mappedWeather.kind === "sunny" && isNightHour
          ? "night"
          : mappedWeather.kind
        : isNightHour
          ? "night"
          : "partly-cloudy";
      const rangeRatio = weatherSnapshot
        ? Math.max(
            0.08,
            Math.min(0.92, (weatherSnapshot.temp - weatherSnapshot.low) / Math.max(1, weatherSnapshot.high - weatherSnapshot.low)),
          )
        : 0.5;
      return (
        <div className="os-widget-surface is-weather" data-sky={weatherSky}>
          <div className="os-widget-weather-top">
            <div className="os-widget-weather-loc">
              <button
                type="button"
                data-widget-action
                className="os-widget-city-btn"
                aria-label={t("切换城市定位", "Switch city location")}
                title={t("点击切换城市 (Shanghai / Beijing / Shenzhen / Hangzhou)", "Click to switch city")}
                onClick={onCycleCity}
              >
                <MapPin size={11} className="os-widget-city-pin" aria-hidden="true" />
                <span>{locale === "zh" ? currentCity.cityZh : currentCity.cityEn}</span>
              </button>
              {weatherLiveEnabled && weatherSnapshot && mappedWeather && (
                <span className="os-widget-weather-cond-pill">{locale === "zh" ? mappedWeather.zh : mappedWeather.en}</span>
              )}
              {weatherLiveEnabled && (
                <button
                  type="button"
                  data-widget-action
                  className="os-widget-weather-refresh"
                  data-loading={weatherLoading ? "true" : undefined}
                  aria-label={t("刷新实时天气", "Refresh live weather")}
                  title={t("刷新实时天气", "Refresh live weather")}
                  onClick={onRefreshWeather}
                >
                  <RefreshCw size={10.5} aria-hidden="true" />
                </button>
              )}
            </div>
            <WeatherSkyIcon kind={weatherSky} />
          </div>
          <div className="os-widget-weather-mid">
            <div className="os-widget-weather-temp">
              {weatherLiveEnabled && weatherSnapshot ? `${Math.round(weatherSnapshot.temp)}°` : "--°"}
            </div>
            {weatherLiveEnabled && weatherSnapshot && (
              <div className="os-widget-weather-range" aria-hidden="true">
                <span className="os-widget-weather-bound">{`${Math.round(weatherSnapshot.low)}°`}</span>
                <span className="os-widget-weather-range-track">
                  <i className="os-widget-weather-range-dot" style={{ left: `${(rangeRatio * 100).toFixed(1)}%` }} />
                </span>
                <span className="os-widget-weather-bound">{`${Math.round(weatherSnapshot.high)}°`}</span>
              </div>
            )}
          </div>
          {!weatherLiveEnabled ? (
            <div className="os-widget-weather-foot">
              <button
                type="button"
                data-widget-action
                className="os-widget-weather-cond-btn"
                aria-label={t("开启实时天气", "Enable live weather")}
                onClick={onToggleWeatherLive}
              >
                {t("开启实时天气", "Enable Live Weather")}
              </button>
              <div className="os-widget-weather-meta">{t("离线城市卡片 · 默认不联网", "Offline city card · Network off")}</div>
            </div>
          ) : weatherSnapshot && mappedWeather ? (
            <div className="os-widget-weather-meta">
              {locale === "zh"
                ? `高/低 ${Math.round(weatherSnapshot.high)}° / ${Math.round(weatherSnapshot.low)}° · 湿度 ${Math.round(weatherSnapshot.humidity)}%`
                : `H/L ${Math.round(weatherSnapshot.high)}° / ${Math.round(weatherSnapshot.low)}° · Hum ${Math.round(weatherSnapshot.humidity)}%`}
            </div>
          ) : weatherLoading ? (
            <div className="os-widget-weather-foot">
              <div className="os-widget-weather-cond">{t("正在获取实时天气…", "Fetching live weather…")}</div>
              <div className="os-widget-weather-meta">{t("Open-Meteo 实时气象", "Live via Open-Meteo")}</div>
            </div>
          ) : (
            <div className="os-widget-weather-foot">
              <button type="button" data-widget-action className="os-widget-weather-cond-btn" onClick={onRefreshWeather}>
                {t("暂无实时天气 · 点击重试", "No live weather · Click to retry")}
              </button>
              <div className="os-widget-weather-meta">{t("未连接实时气象源", "Live forecast unavailable")}</div>
            </div>
          )}
        </div>
      );
    }

    case "ai-quota-3in1":
      return (
        <div className="os-widget-surface is-ai-quota">
          <div className="os-widget-ai-head">
            <button
              type="button"
              data-widget-action
              className="os-widget-ai-title-btn"
              onClick={openDynamicIsland}
              title={t("展开顶部灵动岛用量详情", "Expand Dynamic Island telemetry")}
            >
              <span className="os-widget-ai-sparkle" aria-hidden="true">✦</span>
              <span>{t("AI 额度管家", "AI Quota Hub")}</span>
            </button>
            <button
              type="button"
              data-widget-action
              className="os-widget-ai-badge"
              onClick={openDynamicIsland}
              title={t("查看真实服务与用量详情", "Inspect live service & token telemetry")}
            >
              {aiTelemetry.headerBadge}
            </button>
          </div>
          <div
            className="os-widget-ai-rows"
            data-interactive="true"
            data-widget-action
            role="button"
            tabIndex={0}
            aria-label={t("查看灵动岛实时用量与本机服务详情", "Open live usage and service status")}
            onClick={openDynamicIsland}
            onKeyDown={handleAiRowsKeyDown}
          >
            <div className="os-widget-ai-row">
              <div className="os-widget-ai-row-top">
                <span className="os-widget-ai-name" title={aiTelemetry.row1Label}>{aiTelemetry.row1Label}</span>
                <strong className="os-widget-ai-val is-cyan">{aiTelemetry.row1Value}</strong>
              </div>
              <div className="os-widget-ai-track" aria-hidden="true">
                <span className="is-cyan" style={{ "--ai-scale": Math.max(0, Math.min(1, aiTelemetry.row1Scale)).toFixed(3) } as CSSProperties} />
              </div>
            </div>
            <div className="os-widget-ai-row">
              <div className="os-widget-ai-row-top">
                <span className="os-widget-ai-name" title={aiTelemetry.row2Label}>{aiTelemetry.row2Label}</span>
                <strong className="os-widget-ai-val is-emerald">{aiTelemetry.row2Value}</strong>
              </div>
              <div className="os-widget-ai-track" aria-hidden="true">
                <span className="is-emerald" style={{ "--ai-scale": Math.max(0, Math.min(1, aiTelemetry.row2Scale)).toFixed(3) } as CSSProperties} />
              </div>
            </div>
            <div className="os-widget-ai-row">
              <div className="os-widget-ai-row-top">
                <span className="os-widget-ai-name" title={aiTelemetry.row3Label}>{aiTelemetry.row3Label}</span>
                <strong className="os-widget-ai-val is-indigo">{aiTelemetry.row3Value}</strong>
              </div>
              <div className="os-widget-ai-track" aria-hidden="true">
                <span className="is-indigo" style={{ "--ai-scale": Math.max(0, Math.min(1, aiTelemetry.row3Scale)).toFixed(3) } as CSSProperties} />
              </div>
            </div>
          </div>
        </div>
      );

    case "ai-providers-7":
      return (
        <div className="os-widget-surface is-ai-matrix">
          <div className="os-widget-ai-head">
            <span className="os-widget-matrix-title">
              <Sparkles size={11} aria-hidden="true" />
              <span>{t("AI 通道矩阵", "AI Channel Matrix")}</span>
            </span>
            {onAiConfig && (
              <button type="button" data-widget-action className="os-widget-matrix-cfg" onClick={onAiConfig}>
                {t("配置 ›", "Config ›")}
              </button>
            )}
          </div>
          {channelMatrix.pills.length > 0 ? (
            <div className="os-widget-matrix-grid">
              {channelMatrix.pills.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-widget-action
                  className="os-widget-matrix-pill"
                  title={item.label}
                  onClick={openDynamicIsland}
                >
                  <i data-tone={item.tone} aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          ) : (
            <button type="button" data-widget-action className="os-widget-matrix-empty" onClick={openDynamicIsland}>
              {statusLoading
                ? t("正在检测本机通道状态…", "Checking local channels…")
                : t("暂无已检测通道 · 点击查看状态", "No channels detected · Inspect status")}
            </button>
          )}
          <div className="os-widget-matrix-foot">
            <span className="os-widget-matrix-foot-text">
              {t(
                `实时监测 · ${channelMatrix.okCount}/${channelMatrix.totalCount} 项在线 · 滚轮翻页`,
                `Live monitor · ${channelMatrix.okCount}/${channelMatrix.totalCount} online · Scroll stack`,
              )}
            </span>
            {channelMatrix.totalCount > 6 && (
              <span className="os-widget-matrix-pages" aria-hidden="true">
                <i data-active="true" />
                <i />
              </span>
            )}
          </div>
        </div>
      );
  }
}
