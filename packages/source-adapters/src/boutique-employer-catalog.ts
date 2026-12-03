import { deriveEntityId, SourceDefinitionSchema, type SourceDefinition } from "@better-me/opportunities";

export interface RecognizedPublicAtsBoard {
  readonly adapterId: "greenhouse" | "ashby" | "lever" | "smartrecruiters";
  readonly slug: string;
  readonly homeUrl: string;
  readonly apiUrl: string;
}

const SLUG_RE = /^\/([A-Za-z0-9][A-Za-z0-9_-]{0,99})(?:\/|$)/;

/**
 * Pure protocol recognizer for public Greenhouse, Ashby, Lever, and SmartRecruiters URLs.
 * Contains zero hardcoded company names or preset employer lists. Browser-safe.
 */
export function parseRecognizedAtsUrl(rawUrl: string): RecognizedPublicAtsBoard | undefined {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return undefined;
  const slug = SLUG_RE.exec(url.pathname)?.[1];
  if (!slug) return undefined;

  if (url.hostname === "boards.greenhouse.io" || url.hostname === "job-boards.greenhouse.io") {
    return {
      adapterId: "greenhouse",
      slug,
      homeUrl: `https://${url.hostname}/${slug}`,
      apiUrl: `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`,
    };
  }
  if (url.hostname === "jobs.ashbyhq.com") {
    return {
      adapterId: "ashby",
      slug,
      homeUrl: `https://jobs.ashbyhq.com/${slug}`,
      apiUrl: `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`,
    };
  }
  if (url.hostname === "jobs.lever.co" || url.hostname === "jobs.eu.lever.co") {
    return {
      adapterId: "lever",
      slug,
      homeUrl: `https://${url.hostname}/${slug}`,
      apiUrl: `https://${url.hostname === "jobs.eu.lever.co" ? "api.eu.lever.co" : "api.lever.co"}/v0/postings/${slug}?mode=json`,
    };
  }
  if (url.hostname === "careers.smartrecruiters.com" || url.hostname === "jobs.smartrecruiters.com") {
    return {
      adapterId: "smartrecruiters",
      slug,
      homeUrl: `https://careers.smartrecruiters.com/${slug}`,
      apiUrl: `https://api.smartrecruiters.com/v1/companies/${slug}/postings`,
    };
  }
  return undefined;
}

/**
 * Parses a user-supplied Greenhouse, Ashby, Lever, or SmartRecruiters board/job URL
 * into a ready-to-register SourceDefinition. Returns undefined for unsupported hosts.
 */
export async function sourceFromCustomAtsUrl(
  rawUrl: string,
  companyName: string,
  enabled = true,
): Promise<SourceDefinition | undefined> {
  const company = companyName.trim();
  if (!company || company.length > 160) return undefined;
  const recognized = parseRecognizedAtsUrl(rawUrl);
  if (!recognized) return undefined;

  const { adapterId, slug, homeUrl, apiUrl } = recognized;
  const endpoint = new URL(apiUrl);
  const label = `${company} · ${adapterId}`;
  return SourceDefinitionSchema.parse({
    sourceId: await deriveEntityId("source", ["company-careers", homeUrl]),
    name: label.slice(0, 240),
    adapterId,
    adapterVersion: "1",
    capabilities: ["list-jobs"],
    runtime: ["local-service"],
    entityType: "job-posting",
    enabled,
    status: enabled ? "active" : "needs-review",
    entryUrl: endpoint.toString(),
    options: adapterId === "smartrecruiters"
      ? { companyName: company, companyIdentifier: slug, pageSize: 20, fetchDetails: true, maxDetailRequestsPerPage: 2 }
      : { companyName: company, boardToken: slug },
    remoteFilters: adapterId === "smartrecruiters" ? ["roles"] : [],
    endpointPolicy: {
      allowedHosts: [endpoint.hostname],
      allowedPathPrefixes: [endpoint.pathname],
      requireHttps: true,
      allowRedirects: false,
      maxRedirects: 0,
    },
    attribution: {
      label: company,
      homepageUrl: homeUrl,
      usage: "link-only",
      requiresAttribution: true,
      notes: "User-registered public ATS board",
    },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 300, maxRecords: 80, maxPages: 3, requestsPerMinute: 20 },
  });
}
