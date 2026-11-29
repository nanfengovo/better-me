import { memo, useMemo } from "react";
import { ArrowUpRight, MapPin, Sparkles } from "lucide-react";
import type { AtlasDataset, JobSearchItem } from "@better-me/opportunities";
import { analyzeAiJobRelevance } from "./ai-job-relevance";
import { formatCardDistance, formatCardForeignSignals, formatCardPlatform, formatCardPublication, formatCardSalaryRMB, type CardCommuteBadge } from "./card-badges";
import { useUiPreferences } from "../../lib/ui-preferences";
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
  item, presentListing, data, hasAnchor, commuteBadge, keyword,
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
    const distanceBadge = formatCardDistance(item, hasAnchor, locale);
    const salaryBadge = formatCardSalaryRMB(item, locale);
    const signalBadges = formatCardForeignSignals(item, locale);
    return {
      heading: <>
        <span className="atlas-company-line">
          <i style={{ background: item.color.color }} />
          {item.company.names[0]}
          <ArrowUpRight size={14} />
        </span>
        <strong>{item.job.title.value}</strong>
      </>,
      metaAndSalary: <>
        <span className="atlas-job-meta">
          <MapPin size={12} />
          {item.locations.map(location => location.officeResolution?.formattedAddress ?? location.streetAddress ?? (location.raw.trim() || location.city || location.region || t("地点待核实", "Location unverified"))).join(" / ") || t("地点待核实", "Location unverified")}
        </span>
        {!salaryBadge.undisclosed && <span className={`atlas-job-salary ${salaryBadge.isNegotiable ? "is-negotiable" : "has-salary"}`} title={salaryBadge.tooltip}>
          {salaryBadge.label}
        </span>}
      </>,
      sourceBadges: <>
        {presentations.length ? <AtlasListingBadges presentations={presentations.slice(0, 1)} /> : <>
          <span className="atlas-badge-platform">{platformLabel}</span>
          <span className="atlas-badge-publication" title={pubBadge.tooltip}>{pubBadge.label}</span>
        </>}
        {presentations.length > 1 && <span>{t(`另 ${presentations.length - 1} 个来源见详情`, `${presentations.length - 1} more sources in details`)}</span>}
      </>,
      distanceBadgeNode: hasAnchor
        ? <span className="atlas-badge-distance" data-unlocated={item.distance?.km === undefined ? "true" : undefined} title={distanceBadge.tooltip}>{distanceBadge.label}</span>
        : null,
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
      hintNode: <span className="atlas-card-hint">{item.locations.some(location => location.kind === "remote-region")
        ? t("远程适用范围，非办公地址；来源核验见详情", "Remote eligibility, not an office; source verification in details")
        : t("位置可能为城市估算，非已核验办公点；来源、精度及风险见详情", "Location may be a city estimate, not a verified office. See details for sources, precision and risks.")}</span>,
    };
  }, [item, presentListing, data, hasAnchor, t, locale]);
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
