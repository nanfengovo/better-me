import { lazy, Suspense, useMemo, useState } from "react";
import { MapPin } from "lucide-react";
import { haversineKm, type AtlasDataset, type CommuteRouteQuote, type HousingCandidate, type JobLocation, type PersonalAnchor } from "@better-me/opportunities";
import { useUiPreferences } from "../../lib/ui-preferences";
import { describeCommuteOffice, usableCommuteOfficeLocation } from "./commute-destinations";
import { enrichNearbyCompaniesWithIndex } from "./nearby-company-radar";

const Amenities = lazy(() => import("./AtlasLivingEnvCard").then(module => ({ default: module.AtlasLivingEnvCard })));

export type OfficeDecisionContext = {
  location: JobLocation;
  dataset: AtlasDataset;
  companyId: string;
  matchingJobs?: number;
  anchor?: PersonalAnchor;
  route?: CommuteRouteQuote;
  housing: readonly HousingCandidate[];
  onSetOrigin: () => void;
};

function distance(km: number) {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
}

export function AtlasJobDetailOfficeContext({ location, precisionLabel, dataset, companyId, matchingJobs, anchor, route, housing, onSetOrigin }: OfficeDecisionContext & { precisionLabel: string }) {
  const { t } = useUiPreferences();
  const office = describeCommuteOffice(location);
  const point = usableCommuteOfficeLocation(location) ? location.coordinates : undefined;
  const [nearbyOpen, setNearbyOpen] = useState(false);
  const companies = useMemo(() => {
    if (!nearbyOpen || !point) return [];
    const seen = new Set<string>([companyId]);
    return enrichNearbyCompaniesWithIndex([], dataset, point, 2500).filter(hit => {
      const id = hit.officeJobs?.companyId;
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [nearbyOpen, point, dataset, companyId]);
  const nearest = useMemo(() => {
    if (!point) return;
    let closest: { candidate: HousingCandidate; km: number } | undefined;
    for (const candidate of housing) {
      if (!candidate.coordinates || candidate.status === "eliminated") continue;
      const km = haversineKm(point, candidate.coordinates);
      if (km !== undefined && (!closest || km < closest.km)) closest = { candidate, km };
    }
    return closest;
  }, [housing, point]);
  const originKm = point && anchor ? haversineKm(point, anchor.coordinates) : undefined;
  return <section aria-label={t("所选工作地点", "Selected workplace")} className="atlas-job-detail-section atlas-office-context">
    <h3><MapPin size={15} aria-hidden />{office.label}</h3>
    <p className="atlas-job-detail-caption">{precisionLabel}{matchingJobs !== undefined && ` · ${t(`当前筛选 ${matchingJobs} 个岗位`, `${matchingJobs} matching jobs`)}`}</p>
    {point ? <>
      <dl className="atlas-office-comparisons">
        <div><dt>{t("通勤起点", "Commute origin")}</dt><dd>
          {anchor && originKm !== undefined ? <>{anchor.label} · {t("直线", "straight line")} {distance(originKm)}
            {route?.destinationId === location.id && <small>{t("单程约", "About")} {Math.round(route.durationMinutes)} {t("分钟", "min")}</small>}
          </> : <button type="button" onClick={onSetOrigin}>{t("设置出发点", "Set an origin")}</button>}
        </dd></div>
        <div><dt>{t("最近已存房源", "Nearest saved rental")}</dt><dd>{nearest
          ? <>{nearest.candidate.communityName} · {t("直线", "straight line")} {distance(nearest.km)}<small>¥{nearest.candidate.monthlyRentCny.toLocaleString("zh-CN")}{t(" / 月", " / month")}</small></>
          : t("尚无已定位的候选房源", "No saved rentals with coordinates")}</dd></div>
      </dl>
      <details className="atlas-office-neighbors" onToggle={event => setNearbyOpen(event.currentTarget.open)}>
        <summary>{t("附近在招企业", "Nearby hiring companies")} · 2.5 km</summary>
        {nearbyOpen && (companies.length ? <ul>{companies.slice(0, 5).map(company =>
          <li key={company.id}><span>{company.name}</span><small>{t("直线", "straight line")} {distance(company.distanceMeters / 1000)}</small></li>)}</ul>
          : <p className="atlas-job-detail-caption">{t("本机索引暂无此范围内其他企业的在招办公点记录。", "No other employers with a verified open posting at an office in this radius are recorded locally.")}</p>)}
      </details>
      <Suspense fallback={null}><Amenities title={t("查看公共交通与生活配套", "View public transport and amenities")}
        latitude={point.latitude} longitude={point.longitude} /></Suspense>
    </> : <p className="atlas-job-detail-caption">{t("核对办公坐标后可比较通勤、房源与周边。", "Confirm office coordinates to compare commutes, rentals and nearby places.")}</p>}
  </section>;
}
