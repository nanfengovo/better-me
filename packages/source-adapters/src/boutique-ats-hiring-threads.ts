import { normalizeSourceUrl, type SourceDefinition } from "@better-me/opportunities";
import { plainText, publicUrl } from "./adapters/common.js";
import { parseRecognizedAtsUrl } from "./boutique-employer-catalog.js";
import { officialQuerySkills } from "./official-discovery-coverage.js";
import type { OfficialJobDiscoveryExecution } from "./official-job-discovery.js";
import type { DiscoverOfficialJobsInput } from "./official-job-discovery-contracts.js";
import { mapDiscoveryItems } from "./official-discovery-coverage.js";

export type LiveHiringBoardTarget = {
  company: string;
  adapterId: "greenhouse" | "ashby" | "lever" | "smartrecruiters";
  slug: string;
  apiUrl: string;
  homeUrl: string;
  registeredSourceId?: string;
  discoveryEvidenceUrl?: string;
};

const HN_ALGOLIA_HOST = "hn.algolia.com";
const HN_ALGOLIA_PATH = "/api/v1/search_by_date";

function hnAlgoliaPolicy(apiUrl: URL, label: string): SourceDefinition {
  if (apiUrl.hostname !== HN_ALGOLIA_HOST || apiUrl.pathname !== HN_ALGOLIA_PATH) {
    throw new Error("Unexpected HN Algolia endpoint");
  }
  return {
    sourceId: "discovery-hn-algolia",
    name: label,
    adapterId: "boutique-ats-direct",
    adapterVersion: "1",
    capabilities: ["discover-sources"],
    runtime: ["local-service"],
    entityType: "job-posting",
    enabled: true,
    status: "active",
    remoteFilters: [],
    endpointPolicy: {
      allowedHosts: [HN_ALGOLIA_HOST],
      allowedPathPrefixes: [HN_ALGOLIA_PATH],
      requireHttps: true,
      allowRedirects: false,
      maxRedirects: 0,
    },
    attribution: { label, homepageUrl: apiUrl.origin, usage: "link-only", requiresAttribution: true },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 80, maxPages: 2, requestsPerMinute: 60 },
  };
}

function decodeHnHtml(raw: string): string {
  return raw
    .replace(/&#x2F;/gi, "/")
    .replace(/&#x27;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function guessCompanyFromHiringHeader(commentHtml: string, fallbackSlug: string): string {
  const firstLine = plainText(commentHtml.split(/<p>|\n/i)[0] ?? "").trim();
  const pipeLead = firstLine.split("|")[0]?.replace(/\(https?:\/\/[^)]+\)/gi, "").trim() ?? "";
  if (pipeLead && pipeLead.length >= 2 && pipeLead.length <= 80 && !/^(?:location|remote|http|update\b|i just\b)/i.test(pipeLead)) {
    return pipeLead;
  }
  return fallbackSlug;
}

/**
 * Dynamically discovers real boutique engineering ATS boards & direct career links from the
 * live monthly "Ask HN: Who is hiring?" threads via the official Algolia JSON API.
 */
export async function discoverLiveHiringThreadLeads(
  input: DiscoverOfficialJobsInput,
  execution: OfficialJobDiscoveryExecution,
  queriesOut: string[],
): Promise<{ boards: LiveHiringBoardTarget[]; pageUrls: Array<{ url: URL; evidenceUrl: string }> }> {
  const { context, transport } = execution;
  const boards: LiveHiringBoardTarget[] = [];
  const pageUrls: Array<{ url: URL; evidenceUrl: string }> = [];
  if (!input.preferBoutiqueEmployer) return { boards, pageUrls };

  try {
    const storiesUrl = new URL("https://hn.algolia.com/api/v1/search_by_date");
    storiesUrl.searchParams.set("tags", "story,author_whoishiring");
    storiesUrl.searchParams.set("query", "Who is hiring");
    storiesUrl.searchParams.set("hitsPerPage", "4");
    const storiesRes = await transport.request({
      url: storiesUrl.href,
      source: hnAlgoliaPolicy(storiesUrl, "HN Who is hiring"),
      context,
      headers: { accept: "application/json" },
    });
    if (storiesRes.status !== 200) return { boards, pageUrls };
    const storiesJson = JSON.parse(storiesRes.text) as { hits?: Array<{ objectID?: string; title?: string }> };
    const storyIds = (storiesJson.hits ?? [])
      .filter(hit => typeof hit.objectID === "string" && /^\d+$/.test(hit.objectID) && /who is hiring/i.test(String(hit.title ?? "")))
      .slice(0, 2)
      .map(hit => `story_${hit.objectID!}`);
    if (!storyIds.length) return { boards, pageUrls };

    const terms = [...new Set([...officialQuerySkills(input), input.role].filter(Boolean))].slice(0, 3);
    const seenBoards = new Set<string>();
    const seenPages = new Set<string>();

    await mapDiscoveryItems(terms, 2, async term => {
      context.throwIfCancelled();
      const commentUrl = new URL("https://hn.algolia.com/api/v1/search_by_date");
      commentUrl.searchParams.set("tags", `comment,(${storyIds.join(",")})`);
      commentUrl.searchParams.set("query", term);
      commentUrl.searchParams.set("hitsPerPage", "25");
      queriesOut.push(`全球精品工程社区直招 · ${term}`);
      const res = await transport.request({
        url: commentUrl.href,
        source: hnAlgoliaPolicy(commentUrl, "HN Who is hiring comments"),
        context,
        headers: { accept: "application/json" },
      });
      if (res.status !== 200) return;
      const parsed = JSON.parse(res.text) as { hits?: Array<{ objectID?: string; comment_text?: string }> };
      for (const hit of parsed.hits ?? []) {
        const rawHtml = typeof hit.comment_text === "string" ? hit.comment_text : "";
        if (!rawHtml || /\bposition has been filled\b|\bno longer hiring\b/i.test(rawHtml)) continue;
        const decoded = decodeHnHtml(rawHtml);
        const evidenceUrl = hit.objectID && /^\d+$/.test(hit.objectID)
          ? `https://news.ycombinator.com/item?id=${hit.objectID}`
          : commentUrl.href;
        const matches = decoded.matchAll(/https:\/\/[^\s"<>)\]]+/gi);
        for (const match of matches) {
          const cleanHref = match[0].replace(/[.,;:!?]+$/, "");
          const safe = publicUrl(cleanHref);
          if (!safe) continue;
          const recognized = parseRecognizedAtsUrl(safe);
          if (recognized) {
            const key = `${recognized.adapterId}:${recognized.slug.toLowerCase()}`;
            if (!seenBoards.has(key) && boards.length < 8) {
              seenBoards.add(key);
              boards.push({
                company: guessCompanyFromHiringHeader(decoded, recognized.slug),
                adapterId: recognized.adapterId,
                slug: recognized.slug,
                apiUrl: recognized.apiUrl,
                homeUrl: recognized.homeUrl,
                discoveryEvidenceUrl: evidenceUrl,
              });
            }
            continue;
          }
          const parsedUrl = new URL(safe);
          if (/(?:^|\.)(?:news\.ycombinator\.com|github\.com|linkedin\.com|twitter\.com|x\.com|youtube\.com|google\.com|docs\.google\.com)$/i.test(parsedUrl.hostname)) {
            continue;
          }
          const looksLikeJobPage = /^(?:apply\.workable\.com|jobs\.workable\.com)$/i.test(parsedUrl.hostname)
            || /\.(?:jobs\.personio\.(?:de|com)|recruitee\.com|teamtailor\.com|bamboohr\.com)$/i.test(parsedUrl.hostname)
            || /\/(?:careers?|jobs?|openings|positions|roles)(?:\/|$)/i.test(parsedUrl.pathname);
          if (looksLikeJobPage) {
            const norm = normalizeSourceUrl(parsedUrl.href);
            if (!seenPages.has(norm) && pageUrls.length < 8) {
              seenPages.add(norm);
              pageUrls.push({ url: parsedUrl, evidenceUrl });
            }
          }
        }
      }
    });
  } catch {
    context.throwIfCancelled();
  }
  return { boards, pageUrls };
}
