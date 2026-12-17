import { memo, useMemo } from "react";
import { ArrowUpRight, MapPin, Sparkles } from "lucide-react";
import { hasOfficePoint, matchesWorkingConditions, type AtlasDataset, type JobSearchItem } from "@better-me/opportunities";
import { analyzeAiJobRelevance } from "./ai-job-relevance";
import { formatCardDistance, formatCardForeignSignals, formatCardPlatform, formatCardPublication, formatCardSalaryRMB, type CardCommuteBadge } from "./card-badges";
import { useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import { AtlasListingBadges } from "./JobSourceBadges";
import type { AtlasListingPresentation } from "./presentation";

export type AtlasJobCardContentProps = {
  item: JobSearchItem;
  presentListing?: (item: JobSearchItem) => AtlasListingPresentation[];
  data?: AtlasDataset | null;
  hasAnchor: boolean;
  commuteBadge?: CardCommuteBadge;
  keyword: string;
  countryName: (code: string) => string;
};

const updateFormatters = new Map<string, Intl.DateTimeFormat>();

function recordUpdateDate(iso: string, timeZone?: string) {
  if (!timeZone || !Number.isFinite(Date.parse(iso))) return undefined;
  let fmt = updateFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("sv-SE", { timeZone });
    updateFormatters.set(timeZone, fmt);
  }
  return fmt.format(new Date(iso));
}

function cardLocation(item: JobSearchItem, t: UiTranslator) {
  const remote = item.job.workMode === "remote" || (item.locations.length > 0 && item.locations.every(loc => loc.kind === "remote-region"));
  const references = item.mapReferences?.length ? new Set(item.mapReferences.map(ref => ref.locationId)) : undefined;
  const precision = (loc: JobSearchItem["locations"][number]) => {
    if (remote || loc.kind === "remote-region") return t("远程范围", "Remote area");
    if (loc.verification === "conflicting") return t("地点有冲突", "Location conflict");
    if (hasOfficePoint(loc)) {
      switch (loc.officeResolution?.coordinateMeaning) {
        case "building": return t("楼宇级", "Building");
        case "entrance": return t("入口", "Entrance");
        case "site": return t("园区级", "Site");
      }
      switch (loc.precision) {
        case "address": return t("地址级", "Address");
        case "manual": return t("手动位置", "Manual point");
        case "street": return t("街道级", "Street");
      }
    }
    if (loc.streetAddress) return t("街址待定位", "Street unlocated");
    if ((loc.coordinates && loc.precision === "city") || references?.has(loc.id)) return t("城市参考", "City reference");
    return loc.city ? t("仅城市", "City only") : t("待定位", "Unlocated");
  };
  const grades = [...new Set(item.locations.map(precision))];
  const address = item.locations.map(loc =>
    loc.officeResolution?.formattedAddress ?? loc.streetAddress ?? (loc.raw.trim() || loc.city || loc.region)
  ).filter(Boolean).join(" / ") || (remote ? t("远程办公", "Remote work") : t("地点待核实", "Location unverified"));
  return { address, remote, grade: grades.length > 1 ? t("多种精度", "Mixed precision") : grades[0] };
}

function sameCommuteBadge(a?: CardCommuteBadge, b?: CardCommuteBadge): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.state === b.state && a.label === b.label && a.tooltip === b.tooltip && a.minutes === b.minutes;
}

function areAtlasJobCardContentPropsEqual(prev: AtlasJobCardContentProps, next: AtlasJobCardContentProps): boolean {
  return prev.item === next.item
    && prev.presentListing === next.presentListing
    && prev.data === next.data
    && prev.hasAnchor === next.hasAnchor
    && prev.keyword === next.keyword
    && prev.countryName === next.countryName
    && sameCommuteBadge(prev.commuteBadge, next.commuteBadge);
}

/** Reading content only. Selection and click/double-click ownership stay in the
 * workspace; control toggles must not reconstruct unchanged card JSX. */
export const AtlasJobCardContent = memo(function AtlasJobCardContent({
  item, presentListing, data, hasAnchor, commuteBadge, keyword, countryName,
}: AtlasJobCardContentProps) {
  const { t, locale } = useUiPreferences();
  const commuteState = commuteBadge?.state;
  const commuteLabel = commuteBadge?.label;
  const commuteTooltip = commuteBadge?.tooltip;
  // Keep static card element identities across keyword typing and async commute
  // badge refinements; only the small keyword-rule or commute fragments update.
  const baseContent = useMemo(() => {
    const presentations = presentListing?.(item) ?? [];
    const platformLabel = formatCardPlatform(item);
    const pubBadge = formatCardPublication(item, presentations, data, locale);
    const updated = recordUpdateDate(item.job.updatedAt, pubBadge.undisclosedInZone);
    const location = cardLocation(item, t);
    const distanceBadge = formatCardDistance(item, hasAnchor, locale);
    const salaryBadge = formatCardSalaryRMB(item, locale);
    const signalBadges = formatCardForeignSignals(item, locale);
    const control = item.color.classification;
    const jurisdictions = control.status === "verified" ? control.jurisdictions.filter(code => code !== "unknown") : [];
    const origin = jurisdictions.map(code => locale === "en" ? code : countryName(code)).join(" / ");
    const controlLabel = origin && (control.jointControl
      ? t(`${origin}共同控制`, `${origin} joint control`)
      : t(`${origin}控股`, `${origin} control`));
    const claims = [
      !item.foreignSignals?.workArrangement && item.job.workMode === "hybrid" && t("混合办公", "Hybrid"),
      matchesWorkingConditions(item.job, ["weekends-off"]) && t("双休", "Weekends off"),
      matchesWorkingConditions(item.job, ["little-travel"]) && t("少出差", "Little or no travel"),
    ];
    return {
      heading: <>
        <span className="atlas-company-line" title={[item.company.names[0], item.color.label].filter(Boolean).join(" · ")}>
          <i style={{ background: item.color.color }} />
          <span className="atlas-card-company-name">{item.company.names[0]}</span>
          {controlLabel && <span className="atlas-card-controller" title={controlLabel}>{controlLabel}</span>}
          <ArrowUpRight size={14} />
        </span>
        <strong title={item.job.title.value}>{item.job.title.value}</strong>
      </>,
      metaAndSalary: <>
        <span className="atlas-job-meta" title={[location.address, location.grade].filter(Boolean).join(" · ")}>
          <MapPin size={12} />
          <span className="atlas-card-address">{location.address}</span>
          {location.grade && <span className="atlas-card-precision">{location.grade}</span>}
        </span>
        {!salaryBadge.undisclosed && <span className={`atlas-job-salary ${salaryBadge.isNegotiable ? "is-negotiable" : "has-salary"}`} title={salaryBadge.tooltip}>
          {salaryBadge.label}
        </span>}
      </>,
      sourceBadges: <>
        {presentations.length ? <AtlasListingBadges presentations={presentations.slice(0, 1)} className={updated ? "atlas-source-with-update" : undefined} /> : <>
          <span className="atlas-badge-platform">{platformLabel}</span>
          {!updated && <span className="atlas-badge-publication" title={pubBadge.tooltip}>{pubBadge.label}</span>}
        </>}
        {updated && <time className="atlas-record-update" dateTime={item.job.updatedAt}
          title={t("来源未披露发布时间，这里显示岗位记录的更新时间", "No source publication date disclosed. Showing the record update date.")}>
          {t("记录更新", "Record updated")} {updated}
        </time>}
        {presentations.length > 1 && <span>{t(`另 ${presentations.length - 1} 个来源见详情`, `${presentations.length - 1} more sources in details`)}</span>}
      </>,
      distanceBadgeNode: hasAnchor && !location.remote
        ? <span className="atlas-badge-distance" data-unlocated={item.distance?.km === undefined ? "true" : undefined} title={distanceBadge.tooltip}>{distanceBadge.label}</span>
        : null,
      workClaims: claims.map(claim => claim && <span key={claim} className="atlas-work-claim"
        title={t("岗位信息中的工作条件，实际安排请向招聘方核实", "Listed working condition. Confirm arrangements with the employer.")}>{claim}</span>),
      signalBadgesNode: signalBadges.map((badge) => (
        <span
          key={badge.key}
          className={`atlas-badge-signal is-${badge.kind} is-val-${badge.value}`}
          data-signal-kind={badge.kind}
          data-signal-value={badge.value}
          title={badge.tooltip}
        >
          {badge.label}
        </span>
      )),
      hintNode: <span className="atlas-card-hint">{location.remote
        ? t("远程适用范围，非办公地址；来源核验见详情", "Remote eligibility, not an office; source verification in details")
        : t("位置可能为城市估算，非已核验办公点；来源、精度及风险见详情", "Location may be a city estimate, not a verified office. See details for sources, precision and risks.")}</span>,
    };
  }, [item, presentListing, data, hasAnchor, t, locale, countryName]);
  const details = useMemo(() => (
    <>
      {baseContent.metaAndSalary}
      <div className="atlas-job-card-tags">
        {baseContent.sourceBadges}
        {commuteState && commuteLabel !== undefined ? (
          <span
            className="atlas-badge-distance atlas-badge-commute"
            data-commute-state={commuteState}
            data-unlocated={commuteState === "needs-lookup" || commuteState === "unavailable" ? "true" : undefined}
            title={commuteTooltip}
          >
            {commuteLabel}
          </span>
        ) : baseContent.distanceBadgeNode}
        {baseContent.workClaims}
        {baseContent.signalBadgesNode}
      </div>
      {baseContent.hintNode}
    </>
  ), [baseContent, commuteState, commuteLabel, commuteTooltip]);
  const primaryCompanyName = item.company.names[0];
  const aiRelevance = useMemo(() => analyzeAiJobRelevance(item.job, keyword, primaryCompanyName), [item.job, keyword, primaryCompanyName]);
  return <>
    {baseContent.heading}
    {aiRelevance.isPenetrated && <div className="atlas-ai-penetration-tag" title={t(aiRelevance.reason, "Matched using keyword rules, not model inference. Review the source excerpt.")}>
      <span className="atlas-ai-badge-pill"><Sparkles size={11} className="atlas-ai-sparkle-icon" />{t("关键词规则命中", "Keyword rule match")}</span>
      <span className="atlas-ai-skill-text">{aiRelevance.extractedTechStack.join(" · ")}</span>
      {aiRelevance.highlightSnippet && <span className="atlas-ai-evidence-pill" title={aiRelevance.highlightSnippet}>{t("原文片段见详情", "Source excerpt in details")}</span>}
    </div>}
    {details}
  </>;
}, areAtlasJobCardContentPropsEqual);
