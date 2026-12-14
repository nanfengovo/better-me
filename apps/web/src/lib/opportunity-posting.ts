/** Shared by source adapters and the local library. A posting has no personal application state. */
export const OPPORTUNITY_MARKETS = ["domestic", "overseas", "unknown"] as const;
export const OPPORTUNITY_STATUSES = ["open", "closed", "unknown"] as const;
export type OpportunityMarket = typeof OPPORTUNITY_MARKETS[number];
export type OpportunityStatus = typeof OPPORTUNITY_STATUSES[number];
export type WorkMode = "on-site" | "hybrid" | "remote" | "unknown";
export type PublisherType = "company" | "recruiter" | "agency" | "unknown";
export type EmploymentType = "social" | "campus" | "internship" | "unknown";
export type VerificationMethod = "source-read" | "manual" | "unknown";

export type OpportunityPosting = {
  company: string;
  title: string;
  description: string;
  sourceUrl: string;
  applicationUrl: string;
  discoveryUrl: string;
  sourcePlatform: string;
  publisherType: PublisherType;
  market: OpportunityMarket;
  workMode: WorkMode;
  location: { country: string; region: string; city: string };
  remoteEligibleRegions: string[];
  salaryText: string;
  employmentType: EmploymentType;
  sourceJobId?: string;
  sourcePublishedText?: string;
  sourcePublishedAt?: string;
  sourceUpdatedAt?: string;
  applicationDeadlineText: string;
  applicationDeadlineDate?: string;
  firstDiscoveredAt: string;
  collectedAt: string;
  lastVerifiedAt?: string;
  lastVerificationMethod?: VerificationMethod;
  status: OpportunityStatus;
};

export type PostingInput = Pick<OpportunityPosting, "company" | "title">
  & Partial<Omit<OpportunityPosting, "company" | "title">>;
