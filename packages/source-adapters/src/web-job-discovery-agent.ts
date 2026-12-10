import { deriveEntityId, includesSearchText, normalizeSourceUrl, type SourceDefinition } from "@better-me/opportunities";
import { CareerWebSearchResultSchema } from "./career-discovery-contracts.js";
import { companyBoardFromOfficialJob } from "./career-discovery.js";
import { assertAllowedDiscoveryHost } from "./discovery-host-policy.js";
import { extractCareerLinks, safeDiscoveryLink, type CareerLink } from "./web-career-links.js";
import { discoveryRegion, discoveryRoleScore, interleaveEmployers, mapDiscoveryItems, officialQuerySkills } from "./official-discovery-coverage.js";
import type { OfficialJobDiscoveryExecution } from "./official-job-discovery.js";
import { rankOfficialJob } from "./official-job-discovery.js";
import { inspectOfficialJobPage } from "./official-job-page.js";
import { readJobPostingJsonLd } from "./jobposting-jsonld-reader.js";
import { validateJobPostingJsonLdSource } from "./jobposting-jsonld-contracts.js";
import { enumerateJobPostingUrls } from "./jobposting-enumeration.js";
import { inspectDiscoveredWorkdayJob, isWorkdayPostingUrl, workdayBoard } from "./workday-job-search.js";
import { discoverEmployerBackground } from "./discovered-employer-background.js";
import { withEmployerGroupEvidence } from "./employer-group-evidence.js";
import { discoveryFailure, requireDiscoveryResponse, WebDiscoveryRequestError, type WebDiscoveryFailureCode } from "./web-discovery-request.js";
import type { DiscoverOfficialJobsInput, OfficialJobClosureEvidence, OfficialJobDiscoveryCandidate, OfficialJobDiscoveryResult, WebJobDiscoverySummary } from "./official-job-discovery-contracts.js";

const maxPages = 28;
const maxQueued = 240;
const maxVisited = 360;
const maxRounds = 16;
const maxAttempts = 3;
const directoryOrigin = "https://jobseveryhour.com";

type Link = CareerLink;
type Retry = { attempts?: number; lastErrorCode?: WebDiscoveryFailureCode; nextAttemptAt?: number };
type Lead = Retry & { url: string; label: string; depth: number; priority: number; evidenceUrl?: string; company?: string };
type SearchRequest = Retry & { query: string; page: number };
type RequestFailure = {
  url: string; attempts: number; lastAttemptAt: number; errorCode: WebDiscoveryFailureCode;
  outcome: "blocked" | "failed"; lead?: Lead;
};
type SearchFailure = Omit<RequestFailure, "url" | "lead"> & { request: SearchRequest };
type Listing = { url: string; links: string[]; kind: "html-list" | "sitemap-urlset" };
export type WebJobDiscoveryState = {
  round: number;
  queued: Lead[];
  visited: Set<string>;
  knownCompanies: Set<string>;
  knownJobs: Map<string, OfficialJobDiscoveryCandidate>;
  structuredJobs: Set<string>;
  listings: Map<string, Listing>;
  searched: Set<string>;
  backgroundChecked: Set<string>;
  searchUnavailableUntil?: number;
  searchOffset?: number;
  /** Explicit closure observed in the latest batch; timeouts and unreadable pages never imply closure. */
  closedUrls?: string[];
  closedEvidence?: OfficialJobClosureEvidence[];
  postingChecks?: { url: string; at: number; outcome: "read" | "missing" | "unavailable" }[];
  requestFailures?: RequestFailure[];
  requestSummary?: WebJobDiscoverySummary;
  searchRequest?: SearchRequest;
  searchFailure?: SearchFailure;
  originRetryAt?: Record<string, number>;
};
const identity = (job: OfficialJobDiscoveryCandidate) => normalizeSourceUrl(job.url);
const companyKey = (company?: string) => company?.normalize("NFKC").trim().toLowerCase() ?? "";
const employerKey = (lead: Lead) => lead.company ? companyKey(lead.company) : new URL(lead.url).origin;
const isDirectory = (url: string) => new URL(url).origin === directoryOrigin;

const safeLink = safeDiscoveryLink;

function policy(url: string, allowedDiscoveryHosts?: readonly string[]): SourceDefinition {
  const target = new URL(url);
  assertAllowedDiscoveryHost(target.hostname, allowedDiscoveryHosts);
  return {
    sourceId: "agent-public-careers", name: "公开招聘网页", adapterId: "agent-public-careers", adapterVersion: "1",
    capabilities: ["discover-sources"], entityType: "company-directory", runtime: ["local-service"], status: "active", enabled: true,
    remoteFilters: [], endpointPolicy: { allowedHosts: [target.hostname], allowedPathPrefixes: [decodeURIComponent(target.pathname)], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
    attribution: { label: target.hostname, usage: "link-only", requiresAttribution: true },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 100, maxPages: 1, requestsPerMinute: 30 },
  };
}

function searchProviderPolicy(): SourceDefinition {
  const target = new URL("https://html.duckduckgo.com/html/");
  return {
    sourceId: "agent-public-careers", name: "公开招聘网页", adapterId: "agent-public-careers", adapterVersion: "1",
    capabilities: ["discover-sources"], entityType: "company-directory", runtime: ["local-service"], status: "active", enabled: true,
    remoteFilters: [], endpointPolicy: { allowedHosts: [target.hostname], allowedPathPrefixes: [target.pathname], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
    attribution: { label: target.hostname, usage: "link-only", requiresAttribution: true },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 100, maxPages: 1, requestsPerMinute: 30 },
  };
}

export function readCareerLinks(html: string, pageUrl: string): Link[] {
  return extractCareerLinks(html, pageUrl, directoryOrigin);
}

const careerWords = /careers?|\bjobs?\b|vacanc|openings|opportunit|recruit|招聘|岗位|职位|加入我们/i;
const agencyWords = /\b(?:recruitment agency|staffing agency|headhunter)\b|代客户招聘|猎头/i;
function queue(state: WebJobDiscoveryState, leads: Lead[]) {
  const known = new Set([...state.visited, ...state.queued.map(item => item.url), ...(state.requestFailures ?? []).map(item => item.url)]);
  for (const lead of leads) {
    if (state.queued.length >= maxQueued || lead.depth > 4 || known.has(lead.url)) continue;
    state.queued.push(lead); known.add(lead.url);
  }
}
function countryDirectory(input: DiscoverOfficialJobsInput) {
  const { country } = discoveryRegion(input.region);
  if (!country) return undefined;
  const name = new Intl.DisplayNames(["en"], { type: "region" }).of(country);
  const slug = name?.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug ? directoryOrigin + "/locations/" + slug + "/" : undefined;
}

export function createWebJobDiscoveryState(input: DiscoverOfficialJobsInput, seed: OfficialJobDiscoveryResult): WebJobDiscoveryState {
  const state: WebJobDiscoveryState = { round: 0, queued: [], searched: new Set(seed.queries), visited: new Set(), knownCompanies: new Set(),
    knownJobs: new Map(), structuredJobs: new Set(), listings: new Map(), backgroundChecked: new Set() };
  for (const source of seed.sourceDeferrals ?? []) {
    if (source.outcome === "blocked") {
      (state.requestFailures ??= []).push({ url: source.url, outcome: "blocked", errorCode: source.code, attempts: 1, lastAttemptAt: Date.parse(seed.observedAt) });
    } else {
      state.originRetryAt ??= {};
      const origin = new URL(source.url).origin;
      state.originRetryAt[origin] = Math.max(state.originRetryAt[origin] ?? 0, source.retryAt);
    }
  }
  for (const job of seed.candidates) {
    if (job.verification === "official-detail") {
      state.knownJobs.set(identity(job), job);
      state.knownCompanies.add(companyKey(job.company));
      if (job.sourceId || job.sourceProposal) state.visited.add(identity(job));
      else {
        const url = safeLink(job.url);
        const website = job.companyWebsite && safeLink(job.companyWebsite);
        if (url) queue(state, [{ url, label: job.title, depth: 0, priority: 40, company: job.company }]);
        if (website) queue(state, [{ url: website, label: job.company ?? "", depth: 0, priority: 15, company: job.company }]);
      }
    } else {
      const url = safeLink(job.url);
      if (url) queue(state, [{ url, label: job.title, depth: 0, priority: 1 }]);
    }
  }
  const directory = countryDirectory(input);
  if (directory) queue(state, [{ url: directory, label: "Public job directory", depth: 0, priority: 1000 }]);
  return state;
}
function examinedCount(state: WebJobDiscoveryState) {
  return state.visited.size + (state.requestFailures ?? []).filter(item => !state.visited.has(item.url)).length;
}

export function canExpandWebDiscovery(state: WebJobDiscoveryState) {
  return state.round < maxRounds && examinedCount(state) < maxVisited;
}

function blockedOrigins(state: WebJobDiscoveryState) {
  return new Set((state.requestFailures ?? []).filter(item => item.outcome === "blocked").map(item => new URL(item.url).origin));
}

function leadReadyAt(state: WebJobDiscoveryState, lead: Lead) {
  return Math.max(lead.nextAttemptAt ?? 0, state.originRetryAt?.[new URL(lead.url).origin] ?? 0);
}

export function webDiscoveryReadyAt(state: WebJobDiscoveryState, now: number, searchAvailable = true) {
  if (!canExpandWebDiscovery(state)) return;
  const blocked = blockedOrigins(state);
  const times = state.queued.filter(lead => !blocked.has(new URL(lead.url).origin)).map(lead => leadReadyAt(state, lead));
  if (searchAvailable && !state.searchFailure) times.push(state.searchRequest?.nextAttemptAt ?? state.searchUnavailableUntil ?? 0);
  return times.length ? Math.max(now, Math.min(...times)) : undefined;
}

export function blockedDiscoveryPages(state: WebJobDiscoveryState) {
  return (state.requestFailures ?? []).flatMap(item => {
    if (!item.lead || (item.errorCode !== "needs-auth" && item.errorCode !== "needs-human-verification") ||
        item.outcome !== "blocked" || !safeLink(item.url)) return [];
    return [{ url: item.url, reason: item.errorCode, canRetry: item.attempts < maxAttempts && canExpandWebDiscovery(state) }];
  }).slice(-28);
}

export function retryBlockedDiscoveryPage(state: WebJobDiscoveryState, url: string) {
  if (!blockedDiscoveryPages(state).some(page => page.url === url && page.canRetry) || state.queued.length >= maxQueued) return false;
  const item = state.requestFailures?.find(item => item.url === url && item.outcome === "blocked");
  if (!item?.lead || state.requestFailures?.some(other => other !== item && other.outcome === "blocked" &&
      new URL(other.url).origin === new URL(url).origin)) return false;
  state.requestFailures = state.requestFailures?.filter(failure => failure !== item);
  state.visited.delete(url);
  queue(state, [{ ...item.lead, attempts: item.attempts, nextAttemptAt: undefined }]);
  return true;
}

export function resumeBlockedWebDiscovery(state: WebJobDiscoveryState) {
  const blocked = (state.requestFailures ?? []).filter(item => item.outcome === "blocked");
  state.requestFailures = (state.requestFailures ?? []).filter(item => item.outcome !== "blocked");
  for (const item of blocked) state.visited.delete(item.url);
  queue(state, blocked.flatMap(item => item.lead ? [{ ...item.lead, attempts: undefined, lastErrorCode: undefined, nextAttemptAt: undefined }] : []));
  if (state.searchFailure?.outcome === "blocked") {
    const { query, page } = state.searchFailure.request;
    state.searchRequest = { query, page };
    delete state.searchFailure;
    delete state.searchUnavailableUntil;
  }
}

/** Resume-derived phrases only; higher rounds change primary terms and job families and revisit more search pages. */
function searchPlan(input: DiscoverOfficialJobsInput, state: WebJobDiscoveryState) {
  const aliases = officialQuerySkills(input);
  const softwareRole = discoveryRoleScore("software engineer", input) > 0;
  const roles = [...new Set([input.role, ...(softwareRole ? ["software engineer", "software developer", "backend engineer", "full stack developer", "application engineer", "automation software engineer"] : [])].filter(Boolean))];
  const place = discoveryRegion(input.region).english ?? input.region;
  const needsBoard = [...state.knownJobs.values()].find(job => job.verification === "official-detail" && job.company && !job.sourceId && !job.sourceProposal
    && !state.searched.has([job.company, place, "official careers"].filter(Boolean).join(" ").slice(0, 500)));
  if (needsBoard) return { query: [needsBoard.company, place, "official careers"].filter(Boolean).join(" ").slice(0, 500), page: 1 };
  const terms = aliases.length ? aliases : [undefined];
  const titles = roles.length ? roles : [undefined];
  // Reduce repeat hits from previously examined unrelated domains. Do not
  // exclude shared recruitment hosts that still contain unexplored employers.
  const successfulHosts = new Set([...state.knownJobs.values()].filter(job => job.verification === "official-detail").map(job => new URL(job.url).hostname));
  const counts = new Map<string, number>();
  for (const visited of state.visited) {
    const url = new URL(visited);
    if (url.origin !== directoryOrigin && !successfulHosts.has(url.hostname) && !workdayBoard(visited)
      && !/(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|workable\.com|personio\.de|personio\.com|recruitee\.com|teamtailor\.com|bamboohr\.com)$/.test(url.hostname))
      counts.set(url.hostname, (counts.get(url.hostname) ?? 0) + 1);
  }
  const excluded = [...counts].filter(([, count]) => count >= 3).sort((a,b) => b[1] - a[1]).slice(0, 4).map(([host]) => "-site:" + host);
  const plans = titles.flatMap(role => terms.flatMap(skill => [
    ...(input.preferBoutiqueEmployer ? [
      [skill, role, place, "site:boards.greenhouse.io"],
      [skill, role, place, "site:jobs.lever.co OR site:jobs.ashbyhq.com"],
      [skill, role, place, "site:jobs.personio.de OR site:recruitee.com OR site:teamtailor.com"],
      [role, skill, place, "GmbH OR European R&D center careers"],
    ] : []),
    [skill, role, place, "careers job openings"], [role, skill, input.region, "招聘 职位 官网"],
    [role, skill, place, input.preferForeignEmployer ? "international company official careers" : "careers apply online"],
  ].map(parts => [...parts, ...excluded].filter(Boolean).join(" ").slice(0, 500))));
  const offset = (state.searchOffset ?? 0) % Math.max(1, plans.length);
  const orderedPlans = [...plans.slice(offset), ...plans.slice(0, offset)];
  const query = orderedPlans.find(value => value && !state.searched.has(value));
  if (!query) {
    const next = orderedPlans[(state.round - 1) % plans.length];
    return next ? { query: next, page: Math.min(20, 2 + Math.floor(state.round / Math.max(1, plans.length))) } : undefined;
  }
  return { query, page: 1 };
}

function priority(label: string, input: DiscoverOfficialJobsInput) {
  const skills = officialQuerySkills(input), region = discoveryRegion(input.region);
  const local = region.city && [region.city.name, ...region.city.aliases].some(alias => includesSearchText(label, alias));
  return (local ? 20 : 0) + skills.filter(skill => includesSearchText(label, skill)).length * 40 + discoveryRoleScore(label, input) * 2;
}

async function readPage(lead: Lead, execution: OfficialJobDiscoveryExecution) {
  const { context } = execution;
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(6500)]);
  const scoped = { ...context, signal, throwIfCancelled() { context.throwIfCancelled(); signal.throwIfAborted(); } };
  // Known public directory requests use the configured network transport. Any newly
  // discovered web server uses the same DNS-pinned public detail transport as official discovery.
  const transport = isDirectory(lead.url) ? execution.transport : execution.detailTransport;
  if (!transport) throw new WebDiscoveryRequestError("transport-unavailable", "failed");
  const sitemap = /\.xml$/i.test(new URL(lead.url).pathname);
  const response = await transport.request({ url: lead.url, source: policy(lead.url, execution.allowedDiscoveryHosts), context: scoped, headers: { accept: sitemap ? "application/xml,text/xml" : "text/html,application/xhtml+xml" } });
  context.throwIfCancelled();
  return requireDiscoveryResponse(response, lead.url, (execution.webDiscoveryNow ?? Date.now)(), sitemap ? ["application/xml", "text/xml"] : ["text/html", "application/xhtml+xml"]);
}

function directoryLeads(lead: Lead, links: Link[], input: DiscoverOfficialJobsInput): Lead[] {
  const path = new URL(lead.url).pathname;
  if (path.startsWith("/locations/")) {
    // Follow the directory's actual role/location intersections, never synthesize employer names.
    const suffix = path.split("/").filter(Boolean).at(-1);
    const selected = links.filter(link => isDirectory(link.url) && new URL(link.url).pathname.startsWith("/roles/")
      && new URL(link.url).pathname.endsWith("/" + suffix + "/"))
      .map(link => ({ link, score: priority(link.label, input) + priority(new URL(link.url).pathname.split("/")[2]!.replace(/-/g, " "), input) }))
      .filter(item => item.score > 0).sort((a,b) => b.score - a.score).slice(0, 6);
    return selected.map(({ link, score }) => ({ ...link, depth: lead.depth + 1, priority: 80 + score, evidenceUrl: lead.url }));
  }
  if (path.startsWith("/roles/")) {
    const hits = links.filter(link => isDirectory(link.url) && new URL(link.url).pathname.startsWith("/job/"))
      .map(link => ({ ...link, depth: lead.depth + 1, priority: priority(link.label, input), evidenceUrl: lead.url }))
      .filter(link => link.priority > 0).sort((a,b) => b.priority - a.priority);
    return interleaveEmployers(hits, employerKey).slice(0, 40).map(link => ({ ...link, priority: 130 + link.priority }));
  }
  if (path.startsWith("/job/")) {
    // This is a lead index, not origin evidence. Read only the employer's own URL
    // explicitly published as the destination of its "Apply on company site" link.
    return links.filter(link => !isDirectory(link.url) && (link.id === "apply" || /^apply on company site$/i.test(link.label)))
      .slice(0, 1).map(link => ({ ...link, company: lead.company, depth: lead.depth + 1, priority: lead.priority + 150, evidenceUrl: lead.url }));
  }
  return [];
}

function linkedCareers(lead: Lead, links: Link[], input: DiscoverOfficialJobsInput) {
  const origin = new URL(lead.url).origin;
  return links.filter(link => link.url !== lead.url && (careerWords.test(link.label + " " + new URL(link.url).pathname)
    || new URL(link.url).origin === origin && /sitemap.*\.xml$/i.test(new URL(link.url).pathname))
    && (new URL(link.url).origin === origin || !!workdayBoard(link.url) || /^(?:boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|jobs\.eu\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|jobs\.smartrecruiters\.com)$/.test(new URL(link.url).hostname)
      || /\.(?:jobs\.personio\.(?:de|com)|recruitee\.com|teamtailor\.com|bamboohr\.com)$/.test(new URL(link.url).hostname)
      || /^(?:careers?|jobs?|招聘|职位|查看.*岗位|join us)$/i.test(link.label)))
    .map(link => ({ ...link, depth: lead.depth + 1, priority: priority(link.label, input) + 8, evidenceUrl: lead.evidenceUrl ?? lead.url }))
    .sort((a,b) => b.priority - a.priority).slice(0, 24);
}

async function collectionProposal(candidate: OfficialJobDiscoveryCandidate, state: WebJobDiscoveryState, execution: OfficialJobDiscoveryExecution) {
  if (candidate.sourceId || candidate.sourceProposal || candidate.verification !== "official-detail") return;
  // Generic recurring collection is possible when a public career directory really
  // enumerates this JSON-LD posting and the adapter can read that same URL again.
  const posting = new URL(candidate.url), prefix = decodeURIComponent(posting.pathname.slice(0, posting.pathname.lastIndexOf("/") + 1));
  if (!prefix || prefix === "/") return;
  for (const listing of state.listings.values()) {
    if (new URL(listing.url).origin !== posting.origin || !listing.links.includes(candidate.url)) continue;
    const existing = execution.registeredSources?.find(source => source.adapterId === "jobposting-jsonld" && source.entryUrl === listing.url);
    if (existing) { candidate.sourceId = existing.sourceId; return; }
    const label = (candidate.company + " · 官网招聘").slice(0, 240);
    const source: SourceDefinition = {
      sourceId: await deriveEntityId("source", ["public-careers", listing.url]), name: label, adapterId: "jobposting-jsonld",
      adapterVersion: "1", capabilities: ["list-jobs"], entityType: "job-posting", runtime: ["local-service"], enabled: false, status: "needs-review", remoteFilters: [],
      entryUrl: listing.url, options: { companyName: candidate.company!, enumerationKind: listing.kind, enumerationUrls: [listing.url], postingPathPrefixes: [prefix], pageSize: 5, priorityPostingUrls: [candidate.url] },
      endpointPolicy: { allowedHosts: [posting.hostname], allowedPathPrefixes: [decodeURIComponent(new URL(listing.url).pathname), prefix], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
      attribution: { label, homepageUrl: listing.url, requiresAttribution: true, usage: "link-only" },
      refreshPolicy: { mode: "manual", minIntervalSeconds: 300, maxPages: 4, maxRecords: 20, requestsPerMinute: 15 },
    };
    try { validateJobPostingJsonLdSource(source); candidate.sourceProposal = source; return; } catch { /* An unsupported directory remains a link. */ }
  }
}

type LeadResult = {
  related: Lead[];
  listing?: Listing;
  closure?: OfficialJobClosureEvidence;
  candidate?: OfficialJobDiscoveryCandidate;
  structured?: boolean;
  auxiliaryFailure?: WebDiscoveryRequestError;
};
async function inspectLead(lead: Lead, input: DiscoverOfficialJobsInput, execution: OfficialJobDiscoveryExecution): Promise<LeadResult> {
  const { context } = execution;
  // Only a provider-matched Workday detail can establish Workday vacancy status.
  const target = new URL(lead.url);
  if (isWorkdayPostingUrl(target)) {
    if (!execution.detailTransport) throw new WebDiscoveryRequestError("transport-unavailable", "failed");
    const record = await inspectDiscoveredWorkdayJob(lead.url, input, { ...execution, transport: execution.detailTransport });
    if (!record) throw new WebDiscoveryRequestError("identity-mismatch", "failed");
    const related = record.related.flatMap(url => {
      const safe = safeLink(url);
      return safe ? [{ url: safe, label: "", depth: lead.depth + 1, priority: 4, evidenceUrl: lead.url }] : [];
    });
    return { candidate: record.candidate, related, closure: record.closure, auxiliaryFailure: record.auxiliaryFailure };
  }
  const html = await readPage(lead, execution);
  if (/\.xml$/i.test(new URL(lead.url).pathname)) {
    const enumeration = enumerateJobPostingUrls(html, lead.url, { enumerationKind: "sitemap-urlset", enumerationUrls: [lead.url], postingPathPrefixes: ["/"], pageSize: 5 });
    const urls = enumeration.urls.filter(url => careerWords.test(new URL(url).pathname));
    const related = urls.map(url => ({ url, label: new URL(url).pathname, depth: lead.depth + 1, priority: priority(new URL(url).pathname, input) + 8, evidenceUrl: lead.url }))
      .sort((a,b) => b.priority - a.priority).slice(0, 30);
    return { related, listing: { url: lead.url, kind: "sitemap-urlset", links: urls } };
  }
  const links = readCareerLinks(html, lead.url);
  if (isDirectory(lead.url)) return { related: directoryLeads(lead, links, input) };
  const registered = execution.registeredSources ?? [];
  let parsed = inspectOfficialJobPage(html, target, input, registered, context.observedAt);
  let rendered = false;
  let renderedLinks: Link[] = [];
  if (!parsed && execution.renderPublicPage && /<(?:script|main|body)\b/i.test(html) &&
      /jobs?|career|position|posting|vacanc|招聘|职位/i.test(target.pathname)) {
    // Do not invoke the guest for failed requests or verification walls:
    // readPage has already vetted the status, origin, media type and wall markers.
    const output = await execution.renderPublicPage({ html, signal: context.signal });
    context.throwIfCancelled();
    if (output && Buffer.byteLength(output) <= 2 * 1024 * 1024) {
      try {
        requireDiscoveryResponse({ text: output, status: 200, url: lead.url, headers: { "content-type": "text/html" } },
          lead.url, Date.parse(context.observedAt), ["text/html"]);
        renderedLinks = readCareerLinks(output, lead.url).filter(link => new URL(link.url).origin === target.origin);
        const recovered = inspectOfficialJobPage(output, target, input, registered, context.observedAt);
        // A recovered page does not synthesize a publisher closure or a recurring collection source.
        if (recovered && (recovered === "different-region" || "verification" in recovered && recovered.verification === "official-detail")) {
          parsed = recovered;
          rendered = true;
        }
      } catch (error) {
        if (error instanceof WebDiscoveryRequestError && error.recovery === "blocked") throw error;
      }
    }
  }
  const related = linkedCareers(lead, [...new Map([...links, ...renderedLinks].map(link => [link.url, link])).values()], input);
  if (parsed === "different-region") return { related };
  if (parsed && "closure" in parsed) return { related, closure: parsed.closure };
  if (!parsed) {
    if (related.length && careerWords.test(new URL(lead.url).pathname)) {
      const enumeration = enumerateJobPostingUrls(html, lead.url, { enumerationKind: "html-list", enumerationUrls: [lead.url], postingPathPrefixes: ["/"], pageSize: 5 });
      if (enumeration.urls.length) return { related, listing: { url: lead.url, kind: "html-list", links: enumeration.urls } };
    }
    // A public page without a supported listing/detail may still be a useful navigation page.
    if (!related.length && (/\/(?:jobs?|positions?)\/[^/]+/i.test(target.pathname) || !/<(?:html|body|head|main|section|article|p|h[1-6]|div)\b/i.test(html)))
      throw new WebDiscoveryRequestError("source-changed", "failed");
    return { related };
  }
  const relevant = input.skills.length ? parsed.matchedSkills.some(skill => input.skills.includes(skill)) || parsed.relatedSkills?.length
    : discoveryRoleScore(parsed.title, input) > 0;
  if (!relevant || agencyWords.test(parsed.company ?? "")) return { related };
  if (parsed.verification === "official-detail") {
    Object.assign(parsed, await companyBoardFromOfficialJob(parsed, execution.registeredSources));
    if (rendered) parsed.verificationEvidence += " 正文来自公开页面的离线浏览器渲染。";
    return { candidate: parsed, related, structured: !rendered && Boolean(readJobPostingJsonLd(html, lead.url).record) };
  }
  return { related, candidate: parsed };
}

function nextAttemptAt(now: number, attempts: number, error: WebDiscoveryRequestError) {
  const base = Math.min(120_000, 15_000 * 2 ** (attempts - 1));
  const jittered = Math.floor(base * (0.75 + Math.random() * 0.25));
  return now + Math.max(jittered, error.retryAfterMs ?? 0);
}

function recordFailure(state: WebJobDiscoveryState, lead: Lead, now: number, error: WebDiscoveryRequestError) {
  const attempts = (lead.attempts ?? 0) + 1;
  const retrying = error.recovery === "retry" && attempts < maxAttempts;
  if (error.recovery === "retry") {
    const until = nextAttemptAt(now, attempts, error), origin = new URL(lead.url).origin;
    state.originRetryAt ??= {};
    state.originRetryAt[origin] = Math.max(state.originRetryAt[origin] ?? 0, until);
    if (retrying) state.queued.push({ ...lead, attempts, lastErrorCode: error.code, nextAttemptAt: until });
  }
  if (!retrying) {
    state.requestFailures ??= [];
    state.requestFailures.push({ url: lead.url, lead, attempts, lastAttemptAt: now, errorCode: error.code, outcome: error.recovery === "blocked" ? "blocked" : "failed" });
  }
}

export async function expandWebJobDiscovery(input: DiscoverOfficialJobsInput, state: WebJobDiscoveryState, execution: OfficialJobDiscoveryExecution): Promise<OfficialJobDiscoveryResult> {
  const { context } = execution;
  const clock = execution.webDiscoveryNow ?? Date.now;
  const now = clock();
  state.round++;
  state.closedUrls = [];
  state.closedEvidence = [];
  state.postingChecks = [];
  if (state.originRetryAt) for (const [origin, retryAt] of Object.entries(state.originRetryAt)) if (retryAt <= now) delete state.originRetryAt[origin];
  const result: OfficialJobDiscoveryResult = { observedAt: context.observedAt, status: "partial", candidates: [], queries: [], warnings: [] };
  const render = execution.renderPublicPage;
  if (render) {
    let attempts = 0;
    execution = { ...execution, renderPublicPage: async input => attempts++ < 2 ? render(input) : undefined };
  }
  let pages = 0, completed = 0, searchSucceeded = false, searchPartial = false;
  const newJobs = new Map<string, OfficialJobDiscoveryCandidate>();
  const searchWarnings: string[] = [];
  const planned: SearchRequest | undefined = state.searchRequest ?? searchPlan(input, state);
  async function checkpoint() {
    context.throwIfCancelled();
    const blocked = blockedOrigins(state);
    const failures = [...(state.requestFailures ?? []), ...(state.searchFailure ? [state.searchFailure] : [])];
    const checkpointAt = clock();
    const waiting = state.queued.filter(lead => !blocked.has(new URL(lead.url).origin)).map(lead => leadReadyAt(state, lead)).filter(retryAt => retryAt > checkpointAt);
    const searchRetryAt = state.searchRequest?.nextAttemptAt ?? state.searchUnavailableUntil ?? 0;
    if (searchRetryAt > checkpointAt) waiting.push(searchRetryAt);
    const closed = state.closedEvidence!.length, blockedCount = failures.filter(failure => failure.outcome === "blocked").length;
    const failed = failures.length - blockedCount, hasResults = completed > 0 || closed > 0 || searchSucceeded;
    const hasPending = waiting.length > 0 || state.queued.some(lead => !blocked.has(new URL(lead.url).origin));
    const status = hasPending || searchPartial || hasResults && (blockedCount || failed) ? "partial" : blockedCount ? "blocked" : failed ? "failed" : "complete";
    const summary: WebJobDiscoverySummary = { status, attempted: pages, completed, closed, blocked: blockedCount, failed, retrying: waiting.length,
      ...(waiting.length ? { nextRetryAt: Math.min(...waiting) } : {}) };
    state.requestSummary = summary;
    result.status = status === "blocked" || status === "failed" ? "provider-unavailable" : status;
    result.crawl = summary;
    if (closed) result.closures = [...state.closedEvidence!];
    result.candidates = interleaveEmployers([...newJobs.values()].sort((a,b) => rankOfficialJob(b,input) - rankOfficialJob(a,input)), item => item.company ?? new URL(item.url).origin).slice(0, 36);
    result.queries = [...new Set(result.queries)].slice(0, 48);
    result.warnings = [...searchWarnings, "本轮检查 " + pages + " 个公开网页请求，" + state.queued.length + " 个链接留在队列中。"];
    if (summary.retrying) result.warnings.push(summary.retrying + " 个请求已安排延迟重试。");
    if (summary.blocked) result.warnings.push(summary.blocked + " 个请求需要登录或人工验证后才能继续。");
    if (summary.failed) result.warnings.push(summary.failed + " 个请求失败，原因已记录。");
    await execution.onWebDiscoveryCheckpoint?.(state, result);
  }

  if (planned && execution.searchProvider && !state.searchFailure && (planned.nextAttemptAt ?? state.searchUnavailableUntil ?? 0) <= now) {
    result.queries.push((planned.query + (planned.page > 1 ? " · 第 " + planned.page + " 页" : "")).slice(0, 500));
    try {
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(6500)]);
      const response = CareerWebSearchResultSchema.parse(await execution.searchProvider.search({ query: planned.query, page: planned.page, limit: 15, companyName: "",
        source: searchProviderPolicy(), transport: execution.transport,
        context: { ...context, signal, throwIfCancelled() { context.throwIfCancelled(); signal.throwIfAborted(); } } }));
      searchSucceeded = true;
      searchPartial = response.partial;
      state.searched.add(planned.query);
      delete state.searchRequest;
      delete state.searchUnavailableUntil;
      queue(state, response.results.flatMap(item => {
        const url = safeLink(item.url);
        return url ? [{ url, label: item.title ?? "", depth: 0, priority: priority(item.title ?? "", input) + 20, evidenceUrl: item.evidenceUrl }] : [];
      }));
    } catch (error) {
      context.throwIfCancelled();
      const failure = discoveryFailure(error), attempts = (planned.attempts ?? 0) + 1, failedAt = clock();
      delete state.searchUnavailableUntil;
      if (failure.recovery === "retry" && attempts < maxAttempts) {
        state.searchRequest = { ...planned, attempts, lastErrorCode: failure.code, nextAttemptAt: nextAttemptAt(failedAt, attempts, failure) };
      } else {
        state.searchFailure = { request: planned, attempts, errorCode: failure.code, outcome: failure.recovery === "blocked" ? "blocked" : "failed", lastAttemptAt: failedAt };
        if (failure.recovery === "retry" && failure.retryAfterMs !== undefined)
          state.searchUnavailableUntil = nextAttemptAt(failedAt, attempts, failure);
        delete state.searchRequest;
      }
      searchWarnings.push("通用网页搜索本轮未完成，Agent 继续核对已发现的公开招聘链接。");
    }
    await checkpoint();
  }

  while (state.queued.length && pages < maxPages && examinedCount(state) < maxVisited) {
    context.throwIfCancelled();
    const origins = blockedOrigins(state), dispatchAt = clock();
    const ordered = interleaveEmployers([...state.queued].sort((a,b) => Number(Boolean(b.attempts)) - Number(Boolean(a.attempts)) || b.priority - a.priority), employerKey);
    const batch = ordered.filter(lead => {
      const origin = new URL(lead.url).origin;
      if (origins.has(origin) || leadReadyAt(state, lead) > dispatchAt) return false;
      origins.add(origin);
      return true;
    }).slice(0, Math.min(5, maxPages - pages, maxVisited - examinedCount(state)));
    if (!batch.length) break;
    pages += batch.length;
    const read = await mapDiscoveryItems(batch, 4, async lead => {
      try { return { data: await inspectLead(lead, input, execution) }; }
      catch (error) {
        context.throwIfCancelled();
        return { error: discoveryFailure(error) };
      }
    });
    context.throwIfCancelled();
    const ids = new Set(batch.map(item => item.url));
    state.queued = state.queued.filter(item => !ids.has(item.url));
    for (let index = 0; index < read.length; index++) {
      const lead = batch[index]!, outcome = read[index]!;
      const checkedAt = clock();
      state.postingChecks.push({ url: lead.url, at: checkedAt,
        outcome: outcome.error ? outcome.error.code === "posting-missing" && !isWorkdayPostingUrl(new URL(lead.url)) ? "missing" : "unavailable" : "read" });
      if (outcome.error) { recordFailure(state, lead, checkedAt, outcome.error); continue; }
      const item = outcome.data!;
      state.visited.add(lead.url);
      // The detail may succeed even when the optional collection listing needs verification.
      if (item.auxiliaryFailure?.recovery === "blocked") recordFailure(state, lead, clock(), item.auxiliaryFailure);
      else if (item.auxiliaryFailure?.recovery === "retry") {
        state.originRetryAt ??= {};
        state.originRetryAt[new URL(lead.url).origin] = nextAttemptAt(clock(), 1, item.auxiliaryFailure);
      }
      if (isDirectory(lead.url) && new URL(lead.url).pathname.startsWith("/roles/")) result.queries.push("公开岗位索引 · " + lead.url);
      queue(state, item.related);
      if (item.listing) state.listings.set(item.listing.url, item.listing);
      if (item.closure) {
        const evidence = item.closure;
        state.closedEvidence.push(evidence);
        for (const url of [evidence.url, ...(evidence.aliases ?? [])]) {
          const key = normalizeSourceUrl(url), known = state.knownJobs.get(key);
          const nativeId = evidence.workday?.nativeJobId ?? evidence.nativeJobId;
          if (nativeId && known?.jobId && known.jobId !== nativeId) continue;
          state.closedUrls.push(key);
          state.knownJobs.delete(key);
          state.structuredJobs.delete(key);
          newJobs.delete(key);
        }
        continue;
      }
      completed++;
      const candidate = item.candidate;
      if (!candidate) continue;
      if (lead.evidenceUrl && safeLink(lead.evidenceUrl)) candidate.discoveryEvidenceUrl = lead.evidenceUrl;
      const key = identity(candidate);
      if (item.structured) {
        state.structuredJobs.add(key);
        await collectionProposal(candidate, state, execution);
      }
      const prior = state.knownJobs.get(key);
      if (prior && candidate.verification !== "official-detail") continue;
      const sameJob = prior && prior.jobId === candidate.jobId && companyKey(prior.company) === companyKey(candidate.company);
      if (sameJob) {
        if (prior.urlAliases?.length) candidate.urlAliases = [...new Set([...(candidate.urlAliases ?? []), ...prior.urlAliases])].slice(0, 16);
        candidate.employerGroup ??= prior.employerGroup;
        if (!candidate.sourceId && !candidate.sourceProposal) {
          if (prior.sourceId && execution.registeredSources?.some(source => source.sourceId === prior.sourceId)) candidate.sourceId = prior.sourceId;
          else if (prior.sourceProposal) candidate.sourceProposal = prior.sourceProposal;
        }
      }
      candidate.discoveryRound = sameJob ? prior.discoveryRound ?? state.round : state.round;
      state.knownJobs.set(key, candidate); newJobs.set(key, candidate);
      if (candidate.verification === "official-detail") state.knownCompanies.add(companyKey(candidate.company));
    }
    await checkpoint();
  }
  for (const key of state.structuredJobs) {
    const candidate = state.knownJobs.get(key);
    if (candidate && !candidate.sourceId && !candidate.sourceProposal) {
      await collectionProposal(candidate, state, execution);
      if (candidate.sourceId || candidate.sourceProposal) newJobs.set(key, candidate);
    }
  }
  // Apply public group evidence to the newly encountered employers, independently
  // of the initial source directory. Keep this bounded and share evidence within a group.
  const companies = new Map<string, OfficialJobDiscoveryCandidate[]>();
  for (const [key, raw] of newJobs) {
    const job = withEmployerGroupEvidence(raw);
    newJobs.set(key, job); state.knownJobs.set(key, job);
    if (job.verification !== "official-detail" || !job.company) continue;
    const company = companyKey(job.company);
    const group = companies.get(company) ?? [];
    group.push(job); companies.set(company, group);
  }
  if (input.preferForeignEmployer) {
    await mapDiscoveryItems([...companies.values()].filter(group => !state.backgroundChecked.has(companyKey(group[0]!.company))).slice(0, 4), 2, async group => {
      const first = group[0]!, company = companyKey(first.company);
      state.backgroundChecked.add(company);
      const prior = [...state.knownJobs.values()].find(job => companyKey(job.company) === company && job.employerGroup);
      const background = prior?.employerGroup ? { group: prior.employerGroup, website: prior.companyWebsite } : await discoverEmployerBackground(first, execution);
      if (background) for (const job of group) {
        job.employerGroup = background.group;
        if (!job.companyWebsite && background.website) job.companyWebsite = background.website;
      }
    });
    for (const group of companies.values()) {
      const prior = [...state.knownJobs.values()].find(job => companyKey(job.company) === companyKey(group[0]!.company) && job.employerGroup);
      if (prior?.employerGroup) for (const job of group) { job.employerGroup ??= prior.employerGroup; job.companyWebsite ??= prior.companyWebsite; }
    }
  }
  await checkpoint();
  return result;
}
