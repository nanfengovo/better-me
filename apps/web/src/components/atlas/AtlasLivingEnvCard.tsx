import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cross,
  Loader2,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  TrainFront,
  Trees,
  Utensils,
} from "lucide-react";
import {
  fetchLivingAmenities,
  type EnvironmentRiskSignal,
  type LivingAmenitiesClientResult,
} from "./commute-housing-storage";
import "./AtlasCommuteHousingPanel.css";

export type AtlasLivingEnvCardProps = {
  title?: string;
  longitude?: number;
  latitude?: number;
  defaultExpanded?: boolean;
  fetchImpl?: typeof fetch;
};

const RADIUS_OPTIONS = [
  { meters: 500, label: "500m" },
  { meters: 800, label: "800m" },
  { meters: 1200, label: "1.2km" },
] as const;

const SIGNAL_KIND_LABELS: Readonly<Record<EnvironmentRiskSignal["kind"], string>> = {
  highway: "高架/主干道",
  railway: "铁路/地面轨交",
  substation: "变电站",
  construction: "施工区域",
};

function formatMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "";
  if (meters < 1000) return `${Math.round(meters)}m`;
  return `${(meters / 1000).toFixed(1)}km`;
}

function hasUsableCoords(longitude?: number, latitude?: number): boolean {
  return (
    typeof longitude === "number" &&
    typeof latitude === "number" &&
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= -180 &&
    longitude <= 180 &&
    latitude >= -90 &&
    latitude <= 90 &&
    (Math.abs(longitude) > 1e-6 || Math.abs(latitude) > 1e-6)
  );
}

/**
 * Self-contained micro-environment & noise-risk card shared by office detail and housing shortlist.
 * Remains zero-overhead while collapsed and only queries `/api/network/living-amenities` when expanded.
 */
export function AtlasLivingEnvCard({
  title = "微环境与生活配套",
  longitude,
  latitude,
  defaultExpanded = false,
  fetchImpl,
}: AtlasLivingEnvCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [radiusMeters, setRadiusMeters] = useState<number>(800);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; value: LivingAmenitiesClientResult } | null>(null);
  const requestKey = `${longitude},${latitude},${radiusMeters}`;
  const result = loaded?.key === requestKey ? loaded.value : null;
  const station = result?.nearestMetro && result.nearestMetro.distanceMeters <= radiusMeters ? result.nearestMetro : undefined;
  const metroOnly = result?.provider === "offline-metro-only";
  const transitCountLabel = result && `${metroOnly ? "离线轨道站点记录" : "公共交通点"} ${result.counts.transit} 处`;
  const [reloadNonce, setReloadNonce] = useState(0);
  const forceRefreshRef = useRef(false);

  const coordsReady = hasUsableCoords(longitude, latitude);

  useEffect(() => {
    setLoaded(null);
    setError(false);
    forceRefreshRef.current = false;
  }, [longitude, latitude]);

  const loadData = useCallback(
    async (lon: number, lat: number, radius: number, forceRefresh: boolean, signal: AbortSignal) => {
      setLoading(true);
      setError(false);
      const data = await fetchLivingAmenities(
        { longitude: lon, latitude: lat, radiusMeters: radius, ...(forceRefresh ? { forceRefresh: true } : {}) },
        { signal, fetchImpl },
      );
      if (signal.aborted) return;
      setLoading(false);
      if (!data) {
        setError(true);
        setLoaded(null);
        return;
      }
      setLoaded({ key: `${lon},${lat},${radius}`, value: data });
    },
    [fetchImpl],
  );

  useEffect(() => {
    if (!expanded || !coordsReady || longitude === undefined || latitude === undefined) {
      return;
    }
    const forceRefresh = forceRefreshRef.current;
    forceRefreshRef.current = false;
    const controller = new AbortController();
    void loadData(longitude, latitude, radiusMeters, forceRefresh, controller.signal);
    return () => {
      controller.abort();
    };
  }, [expanded, coordsReady, longitude, latitude, radiusMeters, reloadNonce, loadData]);

  return (
    <section className="atlas-living-env-card" aria-label={title}>
      <div className="atlas-living-env-head">
        <button
          type="button"
          className="atlas-living-env-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          <span>{title}</span>
        </button>
        {result && !loading && (
          <span className="atlas-ch-status-chip">
            {station ? `${station.name} · 约 ${formatMeters(station.distanceMeters)}` : transitCountLabel}
          </span>
        )}
      </div>

      {expanded && (
        <>
          {!coordsReady ? (
            <p className="atlas-ch-empty-hint">暂无精确 WGS84 坐标，定位或选点后可查看周边配套与噪声信号。</p>
          ) : (
            <>
              <div className="atlas-living-env-controls">
                <div className="atlas-living-env-radii" role="group" aria-label="周边探测半径">
                  {RADIUS_OPTIONS.map((opt) => (
                    <button
                      key={opt.meters}
                      type="button"
                      aria-pressed={radiusMeters === opt.meters}
                      onClick={() => setRadiusMeters(opt.meters)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="atlas-living-env-refresh"
                  aria-label="刷新生活配套"
                  disabled={loading}
                  onClick={() => {
                    forceRefreshRef.current = true;
                    setReloadNonce((n) => n + 1);
                  }}
                >
                  {loading ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={12} aria-hidden="true" />}
                  <span>{loading ? "探测中" : "刷新"}</span>
                </button>
              </div>

              {loading && !result && (
                <p className="atlas-ch-empty-hint" role="status">
                  正在查询 {formatMeters(radiusMeters)} 内轨交、生活配套与道路风险要素…
                </p>
              )}

              {error && !loading && (
                <p className="atlas-ch-empty-hint" role="alert">
                  暂无法读取周边生活配套数据，可稍后点击刷新重试。
                </p>
              )}

              {result && (
                <>
                  <div className="atlas-living-env-stats">
                    <span className="atlas-living-env-stat">
                      <TrainFront size={12} aria-hidden="true" />
                      <span>
                        {station ? `轨道站点 · ${station.name} (${formatMeters(station.distanceMeters)})` : transitCountLabel}
                      </span>
                    </span>
                    {!metroOnly && <><span className="atlas-living-env-stat">
                      <Utensils size={12} aria-hidden="true" />
                      <span>餐饮 {result.counts.dining}</span>
                    </span>
                    <span className="atlas-living-env-stat">
                      <ShoppingBag size={12} aria-hidden="true" />
                      <span>商超便利 {result.counts.groceries}</span>
                    </span>
                    <span className="atlas-living-env-stat">
                      <Trees size={12} aria-hidden="true" />
                      <span>公园健身 {result.counts.fitnessPark}</span>
                    </span>
                    <span className="atlas-living-env-stat">
                      <Cross size={12} aria-hidden="true" />
                      <span>医疗药店 {result.counts.medical}</span>
                    </span></>}
                  </div>

                  {!metroOnly && <div className="atlas-living-env-signals">
                    {result.envSignals.length > 0 ? (
                      result.envSignals.map((sig) => (
                        <div key={sig.id} className="atlas-living-env-signal">
                          <AlertTriangle size={12} aria-hidden="true" />
                          <strong>{SIGNAL_KIND_LABELS[sig.kind]}</strong>
                          {sig.name && <span>{sig.name}</span>}
                          <span>距 {formatMeters(sig.distanceMeters)}</span>
                          <span>· {sig.note}</span>
                        </div>
                      ))
                    ) : (
                      <div className="atlas-living-env-signal is-calm">
                        <ShieldCheck size={12} aria-hidden="true" />
                        <span>未检出紧邻高架/铁路/施工要素</span>
                      </div>
                    )}
                  </div>}

                  {result.highlights.length > 0 && (
                    <div className="atlas-ch-pill-row">
                      {result.highlights.slice(0, 5).map((item) => (
                        <span key={item.id} className="atlas-ch-status-chip">
                          {item.name} · {formatMeters(item.distanceMeters)}
                        </span>
                      ))}
                    </div>
                  )}

                  {result.warnings.length > 0 && (
                    <p className="atlas-ch-empty-hint">{result.warnings.join("；")}</p>
                  )}

                  <footer className="atlas-living-env-footer">
                    <span>{result.attribution}</span>
                    <span>
                      {result.provider}
                      {result.cached ? " · 缓存" : ""}
                    </span>
                  </footer>
                </>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
