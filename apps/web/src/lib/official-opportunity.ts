import type { OfficialJobDiscoveryCandidate } from "@better-me/source-adapters/browser-contracts";
import {
  addOpportunity, readOpportunityLibrary, saveOpportunityLibrary, setOpportunityStarred, type OpportunityInput,
} from "./opportunities";

/** Match the same indexed job ID used by Atlas and JD analysis, never the temporary candidate ID. */
export function officialOpportunitySource(job: OfficialJobDiscoveryCandidate, jobIds: string[]) {
  if (jobIds.length !== 1 || !jobIds[0]) return undefined;
  return { sourcePlatform: "企业官网", sourceJobId: jobIds[0], sourceUrl: job.url,
    ...(job.jobId?.trim() ? { officialPostingId: job.jobId.trim() } : {}) };
}

export function saveOfficialOpportunity(job: OfficialJobDiscoveryCandidate, jobIds: string[], observedAt: string) {
  const source = officialOpportunitySource(job, jobIds);
  if (!source) throw new Error("索引回执无法确定唯一岗位，请先在岗位地图核对。");
  if (job.verification !== "official-detail" || !job.company?.trim() || !job.description?.trim()) {
    throw new Error("缺少可核对的官网岗位原文，请重新搜索。");
  }
  const location = job.locations?.length === 1 ? job.locations[0] : undefined;
  const input: OpportunityInput = {
    ...source, company: job.company, title: job.title, description: job.description, publisherType: "company",
    ...(location?.countryCode === "CN" ? { market: "domestic" } : {}),
    status: job.availability, workMode: job.workMode ?? "unknown", discoveryUrl: job.discoveryEvidenceUrl ?? "",
    firstDiscoveredAt: observedAt, collectedAt: observedAt, lastVerifiedAt: observedAt, lastVerificationMethod: "source-read",
    location: {
      country: location?.countryCode ?? "", region: location?.region ?? "",
      city: location?.city ?? (job.location && job.location.length <= 200 ? job.location : ""),
    },
  };
  const { library, error } = readOpportunityLibrary();
  if (error) throw new Error(error);
  const added = addOpportunity(library, input);
  const next = setOpportunityStarred(added.library, added.job.id, true);
  if (next !== library) saveOpportunityLibrary(next);
}
