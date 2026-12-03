import { includesSearchText, normalizeSourceUrl, type SourceDefinition } from "@better-me/opportunities";
import { plainText, publicUrl } from "./adapters/common.js";
import { companyBoardFromOfficialJob } from "./career-discovery.js";
import {
  discoveryRegion,
  discoveryRoleScore,
  interleaveEmployers,
  mapDiscoveryItems,
  matchedOfficialSkills,
  officialQuerySkills,
  relatedOfficialSkills,
} from "./official-discovery-coverage.js";
import type { OfficialJobDiscoveryExecution } from "./official-job-discovery.js";
import { rankOfficialJob } from "./official-job-discovery.js";
import type { DiscoverOfficialJobsInput, OfficialJobDiscoveryCandidate, OfficialJobDiscoveryResult } from "./official-job-discovery-contracts.js";
import { inspectOfficialJobPage } from "./official-job-page.js";
import { describeJobPreferences } from "./official-job-preferences.js";
import { resolveSourceCountryCode, sourcePlaces } from "./source-country.js";
import {
  parseRecognizedAtsUrl,
  sourceFromCustomAtsUrl,
  type RecognizedPublicAtsBoard,
} from "./boutique-employer-catalog.js";

export {
  parseRecognizedAtsUrl,
  sourceFromCustomAtsUrl,
  type RecognizedPublicAtsBoard,
};

type BoardTarget = {
  company: string;
  adapterId: "greenhouse" | "ashby" | "lever" | "smartrecruiters";
  slug: string;
  apiUrl: string;
  homeUrl: string;
  registeredSourceId?: string;
  discoveryEvidenceUrl?: string;
};

function boardPolicy(apiUrl: URL, label: string): SourceDefinition {
  return {
    sourceId: "discovery-boutique-ats-direct",
    name: label.slice(0, 240) || "公开招聘接口",
    adapterId: "boutique-ats-direct",
    adapterVersion: "1",
    capabilities: ["discover-sources"],
    runtime: ["local-service"],
    entityType: "job-posting",
    enabled: true,
    status: "active",
    remoteFilters: [],
    endpointPolicy: {
      allowedHosts: [apiUrl.hostname],
      allowedPathPrefixes: [decodeURIComponent(apiUrl.pathname)],
      requireHttps: true,
      allowRedirects: false,
      maxRedirects: 0,
    },
    attribution: { label: label.slice(0, 240) || apiUrl.hostname, homepageUrl: apiUrl.origin, usage: "link-only", requiresAttribution: true },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 80, maxPages: 2, requestsPerMinute: 60 },
  };
}

const GLOBAL_REMOTE_RE = /\b(?:remote|anywhere|work from anywhere|global|worldwide|apac|asia[- ]pacific|distributed)\b|远程|居家办公|亚太/i;
const REGION_LOCKED_REMOTE_RE = /\bremote\s*(?:[-–—(,]\s*|\bin\s+)(?:us\b|usa\b|u\.s\.|united states|north america|canada|uk\b|united kingdom|emea|europe|eu\b|germany|poland|romania|latam|brazil|india|australia|cet\b|est\b|pst\b)/i;

function matchesRegionOrGlobalRemote(
  rawLocation: string,
  workMode: OfficialJobDiscoveryCandidate["workMode"],
  input: DiscoverOfficialJobsInput,
  area: ReturnType<typeof discoveryRegion>,
): boolean {
  if (!input.region?.trim()) return true;
  const places = sourcePlaces(rawLocation);
  if (places.some(place => area.matches({ ...place, country: place.countryCode })) || includesSearchText(rawLocation, input.region)) {
    return true;
  }
  if (input.preferBoutiqueEmployer || area.country === "CN" && !area.city) {
    const isRemote = workMode === "remote" || GLOBAL_REMOTE_RE.test(rawLocation);
    if (isRemote && !REGION_LOCKED_REMOTE_RE.test(rawLocation)) {
      return /\b(?:apac|asia|global|worldwide|anywhere)\b/i.test(rawLocation) || /^remote$/i.test(rawLocation.trim());
    }
  }
  return false;
}

function selectRegisteredBoards(input: DiscoverOfficialJobsInput, registered: readonly SourceDefinition[]): BoardTarget[] {
  const targets: BoardTarget[] = [];
  const seen = new Set<string>();
  const orderedRegistered = [...registered].sort((a, b) =>
    Number(b.attribution.notes === "User-registered public ATS board") - Number(a.attribution.notes === "User-registered public ATS board"));
  let catalogCount = 0;

  for (const source of orderedRegistered) {
    if (!source.enabled || source.status !== "active" || !source.entryUrl) continue;
    const isUserCustom = source.attribution.notes === "User-registered public ATS board";
    const company = typeof source.options?.companyName === "string" && source.options.companyName.trim()
      ? source.options.companyName.trim()
      : source.attribution.label;
    if (input.preferBoutiqueEmployer && !isUserCustom) {
      if (describeJobPreferences("", company).companyScale === "enterprise") continue;
      if (catalogCount >= 4) continue;
    }
    if (source.adapterId === "greenhouse" || source.adapterId === "ashby" || source.adapterId === "lever") {
      const boardToken = typeof source.options?.boardToken === "string" ? source.options.boardToken.trim() : "";
      if (!boardToken) continue;
      const key = `${source.adapterId}:${boardToken.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!isUserCustom) catalogCount++;
      targets.push({
        company,
        adapterId: source.adapterId,
        slug: boardToken,
        apiUrl: source.entryUrl,
        homeUrl: source.attribution.homepageUrl ?? source.entryUrl,
        registeredSourceId: source.sourceId,
      });
    } else if (source.adapterId === "smartrecruiters") {
      const id = typeof source.options?.companyIdentifier === "string" ? source.options.companyIdentifier.trim() : "";
      if (!id) continue;
      const key = `smartrecruiters:${id.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!isUserCustom) catalogCount++;
      targets.push({
        company,
        adapterId: "smartrecruiters",
        slug: id,
        apiUrl: `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(id)}/postings`,
        homeUrl: source.attribution.homepageUrl ?? `https://careers.smartrecruiters.com/${encodeURIComponent(id)}`,
        registeredSourceId: source.sourceId,
      });
    }
    if (targets.length >= 10) break;
  }
  return targets;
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
 * live monthly "Ask HN: Who is hiring?" threads via the official Algolia JSON API — 100% driven
 * by the user's resume skills/role, with zero hardcoded employer lists.
 */
async function discoverLiveHiringThreadLeads(
  input: DiscoverOfficialJobsInput,
  execution: OfficialJobDiscoveryExecution,
  queriesOut: string[],
): Promise<{ boards: BoardTarget[]; pageUrls: Array<{ url: URL; evidenceUrl: string }> }> {
  const { context, transport } = execution;
  const boards: BoardTarget[] = [];
  const pageUrls: Array<{ url: URL; evidenceUrl: string }> = [];
  if (!input.preferBoutiqueEmployer) return { boards, pageUrls };

  try {
    const storiesUrl = new URL("https://hn.algolia.com/api/v1/search_by_date");
    storiesUrl.searchParams.set("tags", "story,author_whoishiring");
    storiesUrl.searchParams.set("query", "Who is hiring");
    storiesUrl.searchParams.set("hitsPerPage", "4");
    const storiesRes = await transport.request({
      url: storiesUrl.href,
      source: boardPolicy(storiesUrl, "HN Who is hiring"),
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
        source: boardPolicy(commentUrl, "HN Who is hiring comments"),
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

const COMPACT_FIRST_GREENHOUSE_BOARDS = new Set(["gitlab", "jetbrains", "grafanalabs", "vercel", "airbnb", "figma", "stripe", "cloudflare", "datadog"]);

/**
 * Direct, zero-hardcoded ATS & live engineering hiring scanner:
 * 1. Scans active ATS boards explicitly registered by the user in local SQLite.
 * 2. Dynamically discovers live boutique engineering ATS boards & job links matching the user's
 *    resume skills from public hiring feeds, verifying every posting directly against the employer's ATS.
 */
export async function discoverBoutiqueAtsJobs(
  input: DiscoverOfficialJobsInput,
  execution: OfficialJobDiscoveryExecution,
): Promise<OfficialJobDiscoveryResult> {
  const { context, transport } = execution;
  const registered = execution.registeredSources ?? [];
  const result: OfficialJobDiscoveryResult = {
    observedAt: context.observedAt,
    status: "partial",
    queries: [],
    candidates: [],
    warnings: [],
  };
  const area = discoveryRegion(input.region);
  const registeredBoards = selectRegisteredBoards(input, registered);
  const liveLeads = await discoverLiveHiringThreadLeads(input, execution, result.queries);

  const seenBoardKeys = new Set(registeredBoards.map(b => `${b.adapterId}:${b.slug.toLowerCase()}`));
  const boards: BoardTarget[] = [
    ...registeredBoards,
    ...liveLeads.boards.filter(b => {
      const key = `${b.adapterId}:${b.slug.toLowerCase()}`;
      if (seenBoardKeys.has(key)) return false;
      seenBoardKeys.add(key);
      return true;
    }),
  ];

  if (!boards.length && !liveLeads.pageUrls.length) {
    return { ...result, status: "complete" };
  }

  let succeededBoards = 0;
  let failedBoards = 0;

  const boardCandidates = await mapDiscoveryItems(boards, 4, async (board): Promise<OfficialJobDiscoveryCandidate[]> => {
    context.throwIfCancelled();
    result.queries.push(`直连已关注/动态发现招聘板 · ${board.company} (${board.adapterId})`);
    try {
      if (board.adapterId === "greenhouse") {
        const baseEndpoint = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board.slug)}/jobs`;
        const useCompact = COMPACT_FIRST_GREENHOUSE_BOARDS.has(board.slug.toLowerCase());
        let rows: Array<Record<string, unknown>> | undefined;
        let usedCompact = useCompact;
        let evidenceHref = baseEndpoint;
        if (!useCompact) {
          try {
            const fullUrl = new URL(baseEndpoint);
            fullUrl.searchParams.set("content", "true");
            evidenceHref = fullUrl.href;
            const res = await transport.request({ url: fullUrl.href, source: boardPolicy(fullUrl, board.company), context, headers: { accept: "application/json" } });
            if (res.status === 200) {
              const parsed = JSON.parse(res.text) as { jobs?: Array<Record<string, unknown>> };
              if (Array.isArray(parsed.jobs)) rows = parsed.jobs;
            }
          } catch {
            context.throwIfCancelled();
            usedCompact = true;
          }
        }
        if (!rows && usedCompact) {
          const compactUrl = new URL(baseEndpoint);
          evidenceHref = compactUrl.href;
          const res = await transport.request({ url: compactUrl.href, source: boardPolicy(compactUrl, board.company), context, headers: { accept: "application/json" } });
          if (res.status !== 200) { failedBoards++; return []; }
          const parsed = JSON.parse(res.text) as { jobs?: Array<Record<string, unknown>> };
          if (Array.isArray(parsed.jobs)) rows = parsed.jobs;
        }
        if (!rows) { failedBoards++; return []; }
        succeededBoards++;
        const matches: OfficialJobDiscoveryCandidate[] = [];
        const prefiltered = rows.filter(item => {
          const title = typeof item.title === "string" ? item.title.trim() : "";
          const rawLoc = typeof (item.location as { name?: unknown } | undefined)?.name === "string"
            ? String((item.location as { name: string }).name).trim()
            : "";
          if (!title) return false;
          const mode: OfficialJobDiscoveryCandidate["workMode"] = GLOBAL_REMOTE_RE.test(rawLoc) ? "remote" : "unknown";
          return matchesRegionOrGlobalRemote(rawLoc, mode, input, area);
        }).sort((a, b) => discoveryRoleScore(String(b.title ?? ""), input) - discoveryRoleScore(String(a.title ?? ""), input));

        let detailReads = 0;
        for (const item of prefiltered) {
          const id = item.id !== undefined ? String(item.id) : "";
          const title = typeof item.title === "string" ? item.title.trim() : "";
          const postUrl = publicUrl(item.absolute_url);
          const rawLoc = typeof (item.location as { name?: unknown } | undefined)?.name === "string"
            ? String((item.location as { name: string }).name).trim()
            : "";
          const employerName = typeof item.company_name === "string" && item.company_name.trim() ? item.company_name.trim() : board.company;
          if (!id || !title || !postUrl) continue;
          let rawContent = item.content;
          let detailHref = evidenceHref;
          if (!rawContent && usedCompact && /^\d{1,30}$/.test(id)) {
            if (discoveryRoleScore(title, input) === 0 && !matchedOfficialSkills(title, input).length) continue;
            if (detailReads >= 3) break;
            detailReads++;
            const dUrl = new URL(`${baseEndpoint}/${id}`);
            const dRes = await transport.request({ url: dUrl.href, source: boardPolicy(dUrl, employerName), context, headers: { accept: "application/json" } });
            if (dRes.status !== 200) continue;
            rawContent = (JSON.parse(dRes.text) as { content?: unknown }).content;
            detailHref = dUrl.href;
          }
          const description = plainText(rawContent).slice(0, 60_000);
          if (!description) continue;
          const mode: OfficialJobDiscoveryCandidate["workMode"] = GLOBAL_REMOTE_RE.test(rawLoc) ? "remote" : "unknown";
          const fullText = `${title}\n${description}`;
          const matched = matchedOfficialSkills(fullText, input);
          const related = relatedOfficialSkills(fullText, input);
          const roleScore = discoveryRoleScore(title, input);
          if (input.skills.length ? !matched.some(s => input.skills.includes(s)) && !related.length : !roleScore) continue;
          if (input.role && discoveryRoleScore("Software Engineer", input) > 0 && roleScore === 0 && matched.length < 2) continue;
          const boardLink = board.registeredSourceId
            ? { sourceId: board.registeredSourceId }
            : await companyBoardFromOfficialJob({ url: postUrl, verification: "official-detail", company: employerName }, registered);
          const prefs = describeJobPreferences(description, employerName);
          matches.push({
            url: postUrl,
            company: employerName,
            jobId: id,
            title,
            description,
            ...(rawLoc ? { location: rawLoc.slice(0, 5000), locations: sourcePlaces(rawLoc) } : {}),
            ...(mode !== "unknown" ? { workMode: mode } : {}),
            matchedSkills: matched,
            ...(related.length ? { relatedSkills: related } : {}),
            ...prefs,
            ...(!prefs.companyScale ? { companyScale: "boutique", companyScaleEvidence: `${employerName} · Greenhouse 公开招聘板` } : {}),
            ...(board.discoveryEvidenceUrl ? { discoveryEvidenceUrl: board.discoveryEvidenceUrl } : {}),
            ...boardLink,
            verification: "official-detail",
            availability: "open",
            detailEvidenceUrl: detailHref,
            verificationEvidence: `已通过 Greenhouse 公开招聘板接口直连核对 ${employerName} 在招职位（#${id}）。`,
          });
          if (matches.length >= 4) break;
        }
        return matches;
      }

      if (board.adapterId === "ashby") {
        const url = new URL(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.slug)}`);
        url.searchParams.set("includeCompensation", "true");
        const res = await transport.request({ url: url.href, source: boardPolicy(url, board.company), context, headers: { accept: "application/json" } });
        if (res.status !== 200) { failedBoards++; return []; }
        const parsed = JSON.parse(res.text) as { jobs?: Array<Record<string, unknown>> };
        if (!Array.isArray(parsed.jobs)) { failedBoards++; return []; }
        succeededBoards++;
        const matches: OfficialJobDiscoveryCandidate[] = [];
        for (const item of parsed.jobs) {
          if (item.isListed === false) continue;
          const id = typeof item.id === "string" ? item.id : "";
          const title = typeof item.title === "string" ? item.title.trim() : "";
          const postUrl = publicUrl(item.jobUrl);
          const rawLoc = typeof item.location === "string" ? item.location.trim() : "";
          const isRemote = item.isRemote === true || String(item.workplaceType ?? "").toLowerCase() === "remote" || GLOBAL_REMOTE_RE.test(rawLoc);
          const mode: OfficialJobDiscoveryCandidate["workMode"] = isRemote ? "remote" : "unknown";
          const description = plainText(item.descriptionPlain ?? item.descriptionHtml).slice(0, 60_000);
          if (!id || !title || !postUrl || !description) continue;
          const effectiveLoc = rawLoc || (isRemote ? "Remote" : "");
          if (!matchesRegionOrGlobalRemote(effectiveLoc, mode, input, area)) continue;
          const fullText = `${title}\n${description}`;
          const matched = matchedOfficialSkills(fullText, input);
          const related = relatedOfficialSkills(fullText, input);
          const roleScore = discoveryRoleScore(title, input);
          if (input.skills.length ? !matched.some(s => input.skills.includes(s)) && !related.length : !roleScore) continue;
          if (input.role && discoveryRoleScore("Software Engineer", input) > 0 && roleScore === 0 && matched.length < 2) continue;
          const boardLink = board.registeredSourceId
            ? { sourceId: board.registeredSourceId }
            : await companyBoardFromOfficialJob({ url: postUrl, verification: "official-detail", company: board.company }, registered);
          const prefs = describeJobPreferences(description, board.company);
          matches.push({
            url: postUrl,
            company: board.company,
            jobId: id,
            title,
            description,
            ...(effectiveLoc ? { location: effectiveLoc.slice(0, 5000), locations: sourcePlaces(effectiveLoc) } : {}),
            ...(mode !== "unknown" ? { workMode: mode } : {}),
            matchedSkills: matched,
            ...(related.length ? { relatedSkills: related } : {}),
            ...prefs,
            ...(!prefs.companyScale ? { companyScale: "boutique", companyScaleEvidence: `${board.company} · Ashby 公开招聘板` } : {}),
            ...(board.discoveryEvidenceUrl ? { discoveryEvidenceUrl: board.discoveryEvidenceUrl } : {}),
            ...boardLink,
            verification: "official-detail",
            availability: "open",
            detailEvidenceUrl: url.href,
            verificationEvidence: `已通过 Ashby 公开招聘板接口直连核对 ${board.company} 在招职位。`,
          });
          if (matches.length >= 4) break;
        }
        return matches;
      }

      if (board.adapterId === "lever") {
        const origin = board.apiUrl.includes("api.eu.lever.co") ? "https://api.eu.lever.co" : "https://api.lever.co";
        const url = new URL(`${origin}/v0/postings/${encodeURIComponent(board.slug)}`);
        url.searchParams.set("mode", "json");
        url.searchParams.set("limit", "40");
        const res = await transport.request({ url: url.href, source: boardPolicy(url, board.company), context, headers: { accept: "application/json" } });
        if (res.status !== 200) { failedBoards++; return []; }
        const parsed = JSON.parse(res.text);
        if (!Array.isArray(parsed)) { failedBoards++; return []; }
        succeededBoards++;
        const matches: OfficialJobDiscoveryCandidate[] = [];
        for (const item of parsed as Array<Record<string, unknown>>) {
          const id = typeof item.id === "string" ? item.id : "";
          const title = typeof item.text === "string" ? item.text.trim() : "";
          const postUrl = publicUrl(item.hostedUrl);
          const categories = (item.categories ?? {}) as { location?: string };
          const rawLoc = typeof categories.location === "string" ? categories.location.trim() : "";
          const mode: OfficialJobDiscoveryCandidate["workMode"] = String(item.workplaceType ?? "").toLowerCase() === "remote" || GLOBAL_REMOTE_RE.test(rawLoc) ? "remote" : "unknown";
          const description = plainText(item.descriptionPlain ?? item.description).slice(0, 60_000);
          if (!id || !title || !postUrl || !description) continue;
          if (!matchesRegionOrGlobalRemote(rawLoc, mode, input, area)) continue;
          const fullText = `${title}\n${description}`;
          const matched = matchedOfficialSkills(fullText, input);
          const related = relatedOfficialSkills(fullText, input);
          const roleScore = discoveryRoleScore(title, input);
          if (input.skills.length ? !matched.some(s => input.skills.includes(s)) && !related.length : !roleScore) continue;
          const boardLink = board.registeredSourceId
            ? { sourceId: board.registeredSourceId }
            : await companyBoardFromOfficialJob({ url: postUrl, verification: "official-detail", company: board.company }, registered);
          const prefs = describeJobPreferences(description, board.company);
          matches.push({
            url: postUrl,
            company: board.company,
            jobId: id,
            title,
            description,
            ...(rawLoc ? { location: rawLoc.slice(0, 5000), locations: sourcePlaces(rawLoc) } : {}),
            ...(mode !== "unknown" ? { workMode: mode } : {}),
            matchedSkills: matched,
            ...(related.length ? { relatedSkills: related } : {}),
            ...prefs,
            ...(!prefs.companyScale ? { companyScale: "boutique", companyScaleEvidence: `${board.company} · Lever 公开招聘板` } : {}),
            ...(board.discoveryEvidenceUrl ? { discoveryEvidenceUrl: board.discoveryEvidenceUrl } : {}),
            ...boardLink,
            verification: "official-detail",
            availability: "open",
            detailEvidenceUrl: url.href,
            verificationEvidence: `已通过 Lever 公开招聘板接口直连核对 ${board.company} 在招职位。`,
          });
          if (matches.length >= 4) break;
        }
        return matches;
      }

      // SmartRecruiters tenant direct check
      const listUrl = new URL(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(board.slug)}/postings`);
      listUrl.searchParams.set("limit", "30");
      if (area.country) listUrl.searchParams.set("country", area.country.toLowerCase());
      const listRes = await transport.request({ url: listUrl.href, source: boardPolicy(listUrl, board.company), context, headers: { accept: "application/json" } });
      if (listRes.status !== 200) { failedBoards++; return []; }
      const listJson = JSON.parse(listRes.text) as { content?: Array<Record<string, unknown>> };
      if (!Array.isArray(listJson.content)) { failedBoards++; return []; }
      succeededBoards++;
      const shortlisted = listJson.content.filter(item => {
        const loc = (item.location ?? {}) as { country?: string; city?: string; region?: string; fullLocation?: string };
        return area.matches(loc);
      }).sort((a, b) => discoveryRoleScore(String(b.name ?? ""), input) - discoveryRoleScore(String(a.name ?? ""), input)).slice(0, 3);

      const details: OfficialJobDiscoveryCandidate[] = [];
      for (const row of shortlisted) {
        const jobId = typeof row.id === "string" ? row.id : "";
        if (!/^\d{1,30}$/.test(jobId)) continue;
        const detailUrl = new URL(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(board.slug)}/postings/${jobId}`);
        const detailRes = await transport.request({
          url: detailUrl.href,
          source: boardPolicy(detailUrl, board.company),
          context,
          headers: { accept: "application/json" },
        });
        if (detailRes.status !== 200) continue;
        const record = JSON.parse(detailRes.text) as Record<string, unknown>;
        const companyMeta = (record.company ?? {}) as { identifier?: string; name?: string };
        if (record.active !== true || record.visibility !== "PUBLIC") continue;
        if (companyMeta.identifier && companyMeta.identifier.toLowerCase() !== board.slug.toLowerCase()) continue;
        const employerName = typeof companyMeta.name === "string" && companyMeta.name.trim() ? companyMeta.name.trim() : board.company;
        const title = typeof record.name === "string" ? record.name.trim() : "";
        const postUrl = publicUrl(record.postingUrl);
        const sections = ((record.jobAd as { sections?: Record<string, { text?: string }> } | undefined)?.sections) ?? {};
        const duties = plainText(sections.jobDescription?.text);
        const quals = plainText(sections.qualifications?.text);
        const description = [plainText(sections.companyDescription?.text), duties, quals, plainText(sections.additionalInformation?.text)].filter(Boolean).join("\n\n").slice(0, 60_000);
        if (!title || !postUrl || !description) continue;
        const fullText = `${title}\n${duties}\n${quals}`;
        const matched = matchedOfficialSkills(fullText, input);
        const related = relatedOfficialSkills(fullText, input);
        if (input.skills.length ? !matched.some(s => input.skills.includes(s)) && !related.length : !discoveryRoleScore(title, input)) continue;
        const loc = (record.location ?? {}) as { city?: string; region?: string; country?: string; fullLocation?: string };
        const rawLoc = (loc.fullLocation || [loc.city, loc.region, loc.country].filter(Boolean).join(", ")).slice(0, 5000);
        const countryCode = resolveSourceCountryCode(loc.country ?? "");
        const boardLink = board.registeredSourceId
          ? { sourceId: board.registeredSourceId }
          : await companyBoardFromOfficialJob({ url: postUrl, verification: "official-detail", company: employerName }, registered);
        const prefs = describeJobPreferences(description, employerName);
        details.push({
          url: postUrl,
          company: employerName,
          jobId,
          title,
          description,
          ...(rawLoc ? {
            location: rawLoc,
            locations: [{ raw: rawLoc, ...(loc.city ? { city: loc.city } : {}), ...(loc.region ? { region: loc.region } : {}), ...(countryCode ? { countryCode } : {}) }],
          } : {}),
          matchedSkills: matched,
          ...(related.length ? { relatedSkills: related } : {}),
          ...prefs,
          ...(board.discoveryEvidenceUrl ? { discoveryEvidenceUrl: board.discoveryEvidenceUrl } : {}),
          ...boardLink,
          verification: "official-detail",
          availability: "open",
          detailEvidenceUrl: detailUrl.href,
          verificationEvidence: `已通过 SmartRecruiters 企业公开接口直连核对 ${employerName} 在招职位（#${jobId}）。`,
        });
      }
      return details;
    } catch {
      context.throwIfCancelled();
      failedBoards++;
      return [];
    }
  });

  // Also inspect direct non-Greenhouse/Ashby/Lever job pages discovered dynamically from live hiring posts
  const detailReader = execution.detailTransport ?? transport;
  const pageCandidates = await mapDiscoveryItems(liveLeads.pageUrls, 3, async ({ url, evidenceUrl }): Promise<OfficialJobDiscoveryCandidate | undefined> => {
    context.throwIfCancelled();
    try {
      const res = await detailReader.request({ url: url.href, source: boardPolicy(url, url.hostname), context, headers: { accept: "text/html,application/xhtml+xml" } });
      if (res.status !== 200 || res.url !== url.href || Buffer.byteLength(res.text) > 2 * 1024 * 1024) return undefined;
      const parsed = inspectOfficialJobPage(res.text, url, input, registered, result.observedAt);
      if (!parsed || parsed === "different-region" || "closure" in parsed || parsed.verification !== "official-detail") return undefined;
      if (input.skills.length && !parsed.matchedSkills.some(s => input.skills.includes(s)) && !parsed.relatedSkills?.length) return undefined;
      Object.assign(parsed, await companyBoardFromOfficialJob(parsed, registered));
      parsed.discoveryEvidenceUrl = evidenceUrl;
      succeededBoards++;
      return parsed;
    } catch {
      context.throwIfCancelled();
      return undefined;
    }
  });

  if (!succeededBoards && (boards.length > 0 || liveLeads.pageUrls.length > 0) && failedBoards > 0) {
    return {
      ...result,
      status: "provider-unavailable",
      warnings: ["已关注招聘板与动态工程社区直招读取未完成。"],
    };
  }

  const all = [
    ...boardCandidates.flat(),
    ...pageCandidates.filter((item): item is OfficialJobDiscoveryCandidate => Boolean(item)),
  ].sort((a, b) => rankOfficialJob(b, input) - rankOfficialJob(a, input));
  result.candidates = interleaveEmployers(all, item => item.company ?? item.url).slice(0, 20);
  if (succeededBoards) {
    result.warnings.push(`已实时直连核对 ${succeededBoards} 个已关注及按简历动态发现的公开招聘入口。`);
  }
  if (failedBoards) result.warnings.push(`${failedBoards} 个招聘板本次直连超时或未响应。`);
  return result;
}
