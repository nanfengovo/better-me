import { Building2, ChevronDown, ChevronUp, Compass, Loader2, LocateFixed, MapPin, Navigation, RefreshCw, Search } from "lucide-react";
import type { NearbyIndexedBucket } from "./nearby-company-radar";
import { formatDistanceLabel, type NearbyCompanyHit, type UserGeolocationFix } from "./prototypes/user-location";

export type NearbyRadarCenterView = {
  longitude: number;
  latitude: number;
  label: string;
  origin: "user-location" | "map-viewport";
  source: UserGeolocationFix["source"] | "viewport";
};

type AtlasNearbyRadarProps = {
  radarCenter: NearbyRadarCenterView;
  hasUserFix: boolean;
  companies: readonly NearbyCompanyHit[];
  nearbyBuckets: readonly NearbyIndexedBucket[];
  loading: boolean;
  error: string;
  warning: string;
  distanceJobCount: number;
  radiusMeters: number;
  collapsed: boolean;
  selectedCompanyId?: string;
  anchorSyncedToFix: boolean;
  sortByDistanceActive: boolean;
  connected: boolean;
  busyHarvesting: boolean;
  onToggleCollapsed: () => void;
  onChangeRadius: (radiusMeters: number) => void;
  onRefresh: () => void;
  onReturnToMyLocation?: () => void;
  onUseFixAsJobAnchor: () => void;
  onSelectCompany: (company: NearbyCompanyHit) => void;
  onFilterCompanyJobs: (company: NearbyCompanyHit) => void;
  onHarvestCompanyJobs: (company: NearbyCompanyHit) => void;
  onSelectIndexedBucket: (entry: NearbyIndexedBucket) => void;
};

const RADIUS_OPTIONS = [
  { meters: 1_500, label: "1.5km" },
  { meters: 2_500, label: "2.5km" },
  { meters: 5_000, label: "5km" },
] as const;

export function AtlasNearbyRadar({
  radarCenter,
  hasUserFix,
  companies,
  nearbyBuckets,
  loading,
  error,
  warning,
  distanceJobCount,
  radiusMeters,
  collapsed,
  selectedCompanyId,
  anchorSyncedToFix,
  sortByDistanceActive,
  connected,
  busyHarvesting,
  onToggleCollapsed,
  onChangeRadius,
  onRefresh,
  onReturnToMyLocation,
  onUseFixAsJobAnchor,
  onSelectCompany,
  onFilterCompanyJobs,
  onHarvestCompanyJobs,
  onSelectIndexedBucket,
}: AtlasNearbyRadarProps) {
  const isCityOnly = radarCenter.source === "ip";
  const isViewportScan = radarCenter.origin === "map-viewport";
  const placeName = radarCenter.label;
  if (collapsed) {
    return (
      <section className="atlas-nearby-radar" data-collapsed="true" aria-label="周边求职公司雷达">
        <button type="button" className="atlas-nearby-anchor-btn" aria-expanded={false}
          aria-label="展开周边企业列表" onClick={onToggleCollapsed} title={placeName}>
          <Compass size={12} aria-hidden="true" />
          附近企业 · {isCityOnly ? "选择探测点" : formatDistanceLabel(radiusMeters)}
          <ChevronDown size={13} aria-hidden="true" />
        </button>
      </section>
    );
  }
  const publicPlaces = companies.filter(company => company.sourceTag !== "atlas-index");
  const indexed = companies.length - publicPlaces.length;
  const parks = publicPlaces.filter(company => company.kind === "park").length;
  const openJobs = new Set(companies.flatMap(company => company.officeJobs?.jobIds ?? [])).size;
  const canSort = distanceJobCount > 0;
  const summary = [
    loading && "正在查询公开企业与园区…",
    publicPlaces.length > parks && `公开企业 ${publicPlaces.length - parks} 家`,
    parks > 0 && `园区 ${parks} 处`,
    indexed > 0 && `库内办公点 ${indexed} 处`,
    openJobs > 0 && `同址在招 ${openJobs} 岗`,
    canSort && `列表 ${distanceJobCount} 岗可算距离`,
  ].filter(Boolean).join(" · ");
  const sorted = canSort && anchorSyncedToFix && sortByDistanceActive;

  return (
    <section className="atlas-nearby-radar" aria-label="周边求职公司雷达">
      <div className="atlas-nearby-radar-head">
        <div className="atlas-nearby-radar-title">
          <span className="atlas-nearby-badge">
            <Compass size={12} aria-hidden="true" />
            {isViewportScan ? "视野区域企业" : "周边求职雷达"}
          </span>
          <strong title={placeName}>{placeName}</strong>
          {!isCityOnly && summary && <span className="atlas-nearby-summary" role="status">{summary}</span>}
        </div>
        <div className="atlas-nearby-radar-actions">
          {!isCityOnly && (
            <>
              {isViewportScan && hasUserFix && onReturnToMyLocation && (
                <button
                  type="button"
                  className="atlas-nearby-anchor-btn"
                  onClick={onReturnToMyLocation}
                  title="切回我的当前定位周边企业"
                >
                  <LocateFixed size={11} aria-hidden="true" />
                  回我位置
                </button>
              )}
              <button
                type="button"
                className={`atlas-nearby-anchor-btn${sorted ? " is-active" : ""}`}
                onClick={onUseFixAsJobAnchor}
                title={canSort ? "按岗位到此探测点的直线距离从近到远排序" : "当前结果缺少岗位坐标，暂无法按距离排序"}
                disabled={!canSort}
              >
                <Navigation size={11} aria-hidden="true" />
                {!canSort ? "缺少岗位坐标" : sorted ? "已按距此排序" : "按距此排序岗位"}
              </button>
              <button
                type="button"
                className="atlas-nearby-icon-btn"
                onClick={onRefresh}
                disabled={loading}
                aria-label="重新探测周边企业"
                title="重新探测周边企业"
              >
                {loading ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={12} aria-hidden="true" />}
              </button>
            </>
          )}
          <button
            type="button"
            className="atlas-nearby-icon-btn"
            aria-expanded={true}
            aria-label="收起周边企业列表"
            onClick={onToggleCollapsed}
          >
            <ChevronUp size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {isCityOnly && (
        <p className="atlas-nearby-city-hint">
          当前仅获取到城市级网络定位（{placeName}），暂无精确街道坐标。请在地图右下角搜索街道、「地图点选」，或在任意区域放大后点击「扫此区域企业」探索周边公开企业。
        </p>
      )}

      {!isCityOnly && (
        <div className="atlas-nearby-radar-body">
          <div className="atlas-nearby-toolbar">
            <span className="atlas-nearby-scope-hint">半径只影响企业查询，岗位列表保留当前筛选。</span>
            <span className="atlas-nearby-toolbar-label">企业检索半径</span>
            <div className="atlas-nearby-radius-group" role="group" aria-label="周边企业探测半径">
              {RADIUS_OPTIONS.map((opt) => (
                <button
                  key={opt.meters}
                  type="button"
                  aria-pressed={radiusMeters === opt.meters}
                  className={radiusMeters === opt.meters ? "is-active" : ""}
                  onClick={() => onChangeRadius(opt.meters)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {nearbyBuckets.length > 0 && (
              <div className="atlas-nearby-bucket-pills" aria-label="附近已采集办公点">
                {nearbyBuckets.slice(0, 4).map((entry) => (
                  <button
                    key={entry.bucket.id}
                    type="button"
                    className="atlas-nearby-bucket-pill"
                    onClick={() => onSelectIndexedBucket(entry)}
                    title={`${entry.bucket.label} · ${entry.bucket.jobCount} 岗${entry.outsideCurrentFilter ? "（查看这个办公点的库内岗位）" : ""}`}
                  >
                    <MapPin size={10} aria-hidden="true" />
                    <span>{entry.bucket.label}</span>
                    <strong>{entry.bucket.jobCount}岗 · {formatDistanceLabel(entry.distanceMeters)}</strong>
                  </button>
                ))}
              </div>
            )}
          </div>

          {(error || warning) && <p className="atlas-nearby-error" role="status">{error || warning}</p>}

          {!loading && !error && !warning && companies.length === 0 && (
            <p className="atlas-nearby-empty">
              附近 {formatDistanceLabel(radiusMeters)} 内暂未检索到公开企业或园区，可{radiusMeters < 5000 && "扩大半径或"}移动地图后点击「扫此区域企业」。
            </p>
          )}

          {companies.length > 0 && (
            <div className="atlas-nearby-strip" role="list" aria-label="周边企业列表">
              {companies.map((company) => {
                const isSelected = selectedCompanyId === company.id;
                const openCount = company.officeJobs?.jobIds.length ?? 0;
                return (
                  <article
                    key={company.id}
                    role="listitem"
                    className={`atlas-nearby-card${isSelected ? " is-selected" : ""}${openCount > 0 ? " has-indexed-jobs" : ""}`}
                  >
                    <button
                      type="button"
                      className="atlas-nearby-card-select"
                      onClick={() => onSelectCompany(company)}
                      title={`${company.name}${company.streetAddress ? ` · ${company.streetAddress}` : ""}${company.ownershipReason ? `\n${company.ownershipReason}` : ""}`}
                    >
                      <div className="atlas-nearby-card-top">
                        <span className="atlas-nearby-card-name">
                          <i className="atlas-nearby-dot" style={{ background: company.ownershipColor }} aria-hidden="true" />
                          <strong>{company.name}</strong>
                        </span>
                        <span className="atlas-nearby-card-dist">{formatDistanceLabel(company.distanceMeters)}</span>
                      </div>
                      <div className="atlas-nearby-card-meta">
                        <span className="atlas-nearby-ownership">{company.sourceTag === "atlas-index" ? "库内办公点" : company.ownershipLabel}</span>
                        {company.streetAddress && <span className="atlas-nearby-street">{company.streetAddress}</span>}
                      </div>
                    </button>
                    <div className="atlas-nearby-card-actions">
                      {openCount > 0 && <button
                        type="button"
                        className="atlas-nearby-job-btn"
                        onClick={() => onFilterCompanyJobs(company)}
                      >
                        <Search size={10} aria-hidden="true" />
                        {`查看此处 ${openCount} 个在招岗`}
                      </button>}
                      <button
                        type="button"
                        className="atlas-nearby-harvest-btn"
                        disabled={busyHarvesting}
                        onClick={() => onHarvestCompanyJobs(company)}
                        title={connected ? `按当前地区搜索「${company.searchKeyword}」的来源岗位` : "连接本机服务或通过全网平台检索"}
                      >
                        <Building2 size={10} aria-hidden="true" />
                        {connected ? "搜索该公司岗位" : "打开招聘搜索"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
