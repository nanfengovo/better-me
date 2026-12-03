import type {
  InstalledMicroApp,
  OfferBackcheckProjection,
  VerifiedStarCardProjection,
} from "./micro-app-registry";

// No ambient library reads. The caller must supply the records the user selected
// for this instance; granting selected_offers does not grant communication notes.
export function sandboxOfferProjection(
  scopes: InstalledMicroApp["grantedScopes"],
  selected?: OfferBackcheckProjection[],
) {
  if (!scopes.includes("selected_offers") || !selected) return [];
  const allowBackcheck = scopes.includes("backcheck_summary");
  return selected.slice(0, 20).map((o) => {
    const {
      id,
      company,
      role,
      nominalAnnualWan,
      monthlyBaseK,
      months,
      providentFundRate,
      commuteMinutes,
      scheduleText,
      weeklyHours,
      bonusRealizationRate,
      city,
      monthlyRentCny,
    } = o;
    return {
      id,
      company,
      role,
      nominalAnnualWan,
      monthlyBaseK,
      months,
      providentFundRate,
      commuteMinutes,
      scheduleText,
      weeklyHours,
      bonusRealizationRate,
      ...(city !== undefined ? { city } : {}),
      ...(monthlyRentCny !== undefined ? { monthlyRentCny } : {}),
      ...(allowBackcheck
        ? {
            tier1Compliance: o.tier1Compliance,
            tier2Business: o.tier2Business,
            tier3Sentiment: o.tier3Sentiment,
            sampleCount: o.sampleCount,
            ...(o.redlineFlags ? { redlineFlags: o.redlineFlags } : {}),
            ...(o.foreignBadges ? { foreignBadges: o.foreignBadges } : {}),
          }
        : {}),
    };
  });
}

// Projects only user-authorized verified FactBase STAR cards when verified_star_cards is granted.
export function sandboxStarCardProjection(
  scopes: InstalledMicroApp["grantedScopes"],
  selected?: VerifiedStarCardProjection[],
): VerifiedStarCardProjection[] {
  if (!scopes.includes("verified_star_cards") || !selected) return [];
  return selected.slice(0, 12).map((card) => ({
    id: card.id,
    orgZh: card.orgZh,
    orgEn: card.orgEn,
    roleZh: card.roleZh,
    roleEn: card.roleEn,
    projectZh: card.projectZh,
    projectEn: card.projectEn,
    period: card.period,
    ownershipLabelZh: card.ownershipLabelZh,
    ownershipLabelEn: card.ownershipLabelEn,
    techStack: card.techStack.slice(0, 10),
    situationZh: card.situationZh,
    situationEn: card.situationEn,
    taskZh: card.taskZh,
    taskEn: card.taskEn,
    actionsZh: card.actionsZh.slice(0, 8),
    actionsEn: card.actionsEn.slice(0, 8),
    resultsZh: card.resultsZh.slice(0, 8),
    resultsEn: card.resultsEn.slice(0, 8),
    defensesZh: card.defensesZh.slice(0, 6),
    defensesEn: card.defensesEn.slice(0, 6),
    keywordsZh: card.keywordsZh.slice(0, 8),
    keywordsEn: card.keywordsEn.slice(0, 8),
  }));
}
