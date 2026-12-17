import type { OfficialJobDiscoveryCandidate } from "@better-me/source-adapters/browser-contracts";

/** Labels describe what the posting discloses, never an applicant's chance of passing. */
export function officialEducationLabel(gate: OfficialJobDiscoveryCandidate["educationGate"], t: (zh: string, en: string) => string) {
  switch (gate) {
    case "friendly": return t("学历条件较宽，见原文", "Flexible eligibility · see posting");
    case "flexible": return t("学历偏好，需确认", "Degree preferred · confirm eligibility");
    case "strict": return t("列有学历要求", "Degree requirement listed");
    case "not-mentioned": return t("原文未提及学历，需确认", "Degree not mentioned · confirm eligibility");
    default: return t("学历要求待确认", "Degree requirements unconfirmed");
  }
}
