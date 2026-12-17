import { deriveEntityId, includesSearchText, type SourceDefinition } from "@better-me/opportunities";
import { z } from "zod";
import { plainText, publicUrl } from "./adapters/common.js";
import { enumerateJobPostingUrls } from "./jobposting-enumeration.js";
import { discoveryRegion, discoveryRoleScore, mapDiscoveryItems, matchedOfficialSkills, matchesOfficialSkillScope, relatedOfficialSkills } from "./official-discovery-coverage.js";
import { resolveSourceCountryCode, sourcePlace, sourcePlaces } from "./source-country.js";
import { describeJobPreferences } from "./official-job-preferences.js";
import { workdayBoardDirectory } from "./employer-group-evidence.js";
import type { DiscoverOfficialJobsInput, OfficialJobClosureEvidence, OfficialJobDiscoveryCandidate, OfficialJobDiscoveryResult, OfficialSourceDeferral } from "./official-job-discovery-contracts.js";
import { discoveryFailure, requireDiscoveryResponse, WebDiscoveryRequestError } from "./web-discovery-request.js";
import type { OfficialJobDiscoveryExecution } from "./official-job-discovery.js";

export function workdayBoard(value: string) {
  if (!URL.canParse(value) || /[\\%](?:2f|2e|5c|25)|\\/i.test(value)) return;
  const url = new URL(value), host = /^([a-z0-9][a-z0-9-]{0,60})\.wd\d+\.myworkdayjobs\.com$/.exec(url.hostname);
  const match = /^\/(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9_-]{1,80})(?:\/|$)/.exec(url.pathname);
  if (!host || !match || url.protocol !== "https:" || url.port || url.username || url.password || url.hash || url.search) return;
  const site = match[1]!, home = url.origin + "/" + site;
  return { tenant: host[1]!, site, home, sitemap: home + "/siteMap.xml", cxs: url.origin + "/wday/cxs/" + host[1] + "/" + site, prefix: "/" + site + "/job/" };
}
type Board = NonNullable<ReturnType<typeof workdayBoard>>;
function optionsFor(board: Board) {
  return { enumerationKind: "sitemap-urlset" as const, enumerationUrls: [board.sitemap], postingPathPrefixes: [board.prefix], pageSize: 5 };
}

export async function workdaySource(board: Board, company: string, priorities: string[] = []): Promise<SourceDefinition> {
  const host = new URL(board.home).hostname;
  return {
    sourceId: await deriveEntityId("source", ["workday-sitemap", board.home]), name: (company + " · Workday").slice(0, 240),
    adapterId: "jobposting-jsonld", adapterVersion: "1", capabilities: ["list-jobs"], runtime: ["local-service"], entityType: "job-posting",
    enabled: false, status: "needs-review", entryUrl: board.sitemap, remoteFilters: [],
    options: { ...optionsFor(board), companyName: company, ...(priorities.length ? { priorityPostingUrls: priorities.slice(0, 20) } : {}) },
    endpointPolicy: { allowedHosts: [host], allowedPathPrefixes: [new URL(board.sitemap).pathname, board.prefix], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
    attribution: { label: (company + " · Workday").slice(0, 240), homepageUrl: board.home, usage: "link-only", requiresAttribution: true },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 300, maxPages: 3, maxRecords: 15, requestsPerMinute: 24 },
  };
}

const postingStatus = z.object({
  jobReqId: z.string().trim().min(1).max(200),
  jobPostingSiteId: z.string(),
  externalUrl: z.string().max(4096),
  canApply: z.boolean().optional(),
  posted: z.boolean().optional(),
  endDate: z.string().nullish(),
});
const detail = z.object({
  jobPostingInfo: postingStatus.extend({
    title: z.string().trim().min(1).max(1000), jobDescription: z.string().max(400_000),
    location: z.string().nullish(), additionalLocations: z.array(z.string()).nullish(),
    country: z.object({ descriptor: z.string() }).nullish(), canApply: z.literal(true), posted: z.literal(true),
  }),
  hiringOrganization: z.object({ name: z.string().trim().min(1).max(500), url: z.string().nullish() }),
  similarJobs: z.array(z.object({ externalPath: z.string().max(3000) })).max(100).optional(),
});
const detailStatus = z.object({ jobPostingInfo: postingStatus });
type PostingResult = {
  related: string[];
  candidate?: OfficialJobDiscoveryCandidate;
  closure?: OfficialJobClosureEvidence;
  auxiliaryFailure?: WebDiscoveryRequestError;
};

export function isWorkdayPostingUrl(url: URL) {
  return /^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/.test(url.hostname) && url.pathname.includes("/job/");
}

export function workdayPostingAddress(value: string) {
  if (!URL.canParse(value) || /[\\\s\p{Cc}]/u.test(value) || /%(?:2f|2e|5c|25)/i.test(value.split(/[?#]/, 1)[0]!)) return;
  const url = new URL(value);
  if ([...url.searchParams.keys()].some(key => !/^(?:source|ref|utm_[a-z_]+)$/i.test(key))) return;
  url.search = "";
  const board = workdayBoard(url.href);
  if (!board) return;
  const path = url.pathname.replace(/^\/[a-z]{2}-[A-Z]{2}\//, "/");
  if (!path.startsWith(board.prefix) || path.length === board.prefix.length) return;
  return { board, url: url.origin + path };
}

function postingDeadline(date: string | null | undefined) {
  if (!date) return;
  const value = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date + "T23:59:59.999Z" : date;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return;
  const day = Date.parse(date.slice(0, 10) + "T00:00:00Z"), end = Date.parse(value);
  if (Number.isFinite(day) && Number.isFinite(end) && new Date(day).toISOString().slice(0, 10) === date.slice(0, 10)) return end;
}
const engineeringRole = /软件|开发|后端|全栈|前端|software|developer|back.?end|front.?end|full.?stack|programmer/i;
const techWords = /software|developer|development-engineer|程序员|软件|开发|dotnet|full-stack|automation-engineer/i;
const chinaLocations = /(?:\bChina\b|\bCN\b|中国|Shanghai|Suzhou|Beijing|Shenzhen|Guangzhou|Chengdu|Hangzhou|Wuxi|Nanjing|Wuhan|Xi.an|Chongqing|Tianjin|Dalian|Xiamen)/i;
function postingPriority(url: string, input: DiscoverOfficialJobsInput, region: ReturnType<typeof discoveryRegion>) {
  let path: string;
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return { near: false, score: 0 }; }
  const words = path.replace(/[-_/]/g, " ");
  const near = region.city ? [region.city.name, ...region.city.aliases].some(alias => includesSearchText(words, alias)) : region.country === "CN" && chinaLocations.test(words);
  const titleScore = input.role && includesSearchText(words, input.role) ? 7 : engineeringRole.test(input.role) && techWords.test(path) ? 6 : 0;
  return { near, score: (near ? 8 : 0) + titleScore + (input.skills.some(skill => includesSearchText(words, skill)) ? 4 : 0) };
}

async function workdayReader(board: Board, execution: OfficialJobDiscoveryExecution) {
  const { context } = execution;
  const transport = execution.detailTransport ?? execution.transport;
  const source = await workdaySource(board, board.tenant);
  const policy = { ...source, endpointPolicy: { ...source.endpointPolicy, allowedPathPrefixes: [...source.endpointPolicy.allowedPathPrefixes, new URL(board.cxs).pathname + "/job/"] } };
  return async (url: string, accept: string) => {
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(6500)]);
    const response = await transport.request({ url, source: policy,
      context: { ...context, signal, throwIfCancelled() { context.throwIfCancelled(); signal.throwIfAborted(); } }, headers: { accept } });
    context.throwIfCancelled();
    return requireDiscoveryResponse(response, url, (execution.webDiscoveryNow ?? Date.now)(), accept.split(",").map(type => type.trim()));
  };
}

async function readWorkdayPosting(board: Board, url: string, input: DiscoverOfficialJobsInput, execution: OfficialJobDiscoveryExecution, read: Awaited<ReturnType<typeof workdayReader>>): Promise<PostingResult> {
  const path = new URL(url).pathname;
  if (!url.startsWith(board.home + "/job/") || !path.startsWith(board.prefix)) throw new WebDiscoveryRequestError("identity-mismatch", "failed");
  const api = board.cxs + path.slice(board.site.length + 1);
  let raw: unknown;
  const responseBody = await read(api, "application/json, text/json");
  try { raw = JSON.parse(responseBody); }
  catch { throw new WebDiscoveryRequestError("source-changed", "failed"); }
  const parsedStatus = detailStatus.safeParse(raw);
  if (!parsedStatus.success) throw new WebDiscoveryRequestError("source-changed", "failed");
  const status = parsedStatus.data.jobPostingInfo;
  const external = workdayPostingAddress(status.externalUrl);
  if (status.jobPostingSiteId !== board.site || external?.url !== url) throw new WebDiscoveryRequestError("identity-mismatch", "failed");
  const deadline = postingDeadline(status.endDate);
  const reason = status.posted === false ? "posting-not-published" : status.canApply === false ? "applications-disabled"
    : deadline !== undefined && deadline <= Date.parse(execution.context.observedAt) ? "expired" : undefined;
  if (reason) return { related: [], closure: {
    url, evidenceUrl: api, observedAt: execution.context.observedAt, reason,
    ...(status.externalUrl === url ? {} : { aliases: [status.externalUrl] }),
    workday: { tenant: board.tenant, site: board.site, nativeJobId: status.jobReqId },
  } };
  const parsed = detail.safeParse(raw);
  if (!parsed.success || status.endDate && deadline === undefined) throw new WebDiscoveryRequestError("source-changed", "failed");
  const data = parsed.data, job = data.jobPostingInfo;
  const countryCode = resolveSourceCountryCode(job.country?.descriptor ?? "");
  const primaryLocations = job.location ? sourcePlaces(job.location) : [];
  // The response's primary country does not qualify any secondary office.
  if (primaryLocations.length === 1 && !primaryLocations[0]!.countryCode && countryCode) primaryLocations[0] = sourcePlace(primaryLocations[0]!.raw, countryCode);
  const locations = [...primaryLocations, ...(job.additionalLocations ?? []).flatMap(sourcePlaces)].slice(0, 1000);
  const location = locations.map(place => place.raw).join(" / ");
  const description = plainText(job.jobDescription).slice(0, 60_000), company = data.hiringOrganization.name;
  const text = job.title + "\n" + description, region = discoveryRegion(input.region);
  const matchedSkills = matchedOfficialSkills(text, input), relatedSkills = relatedOfficialSkills(text, input);
  const roleHit = discoveryRoleScore(job.title, input) > 0;
  let candidate: OfficialJobDiscoveryCandidate | undefined;
  if (description && (!input.region || locations.some(place => region.matches({ city: place.city ?? place.raw, country: place.countryCode, region: place.region })))
    && (input.skills.length ? matchesOfficialSkillScope({ title: job.title, description, matchedSkills, relatedSkills, locations }, input) : roleHit)
    && (!engineeringRole.test(input.role) || roleHit)) {
    const companyWebsite = publicUrl(data.hiringOrganization.url);
    candidate = { url, ...(status.externalUrl === url ? {} : { urlAliases: [status.externalUrl] }), title: job.title, company, jobId: job.jobReqId, description, location: location.slice(0, 5000), locations, matchedSkills, relatedSkills,
      ...(companyWebsite ? { companyWebsite } : {}), verification: "official-detail", verificationEvidence: "企业招聘系统返回同一职位、招聘主体、正文，并明确接受申请。", detailEvidenceUrl: api,
      availability: "open", ...describeJobPreferences(description, company) };
  }
  const related = (data.similarJobs ?? []).flatMap(item => {
    if (!/^\/job\/(?:[\p{L}\p{N}_.~%-]+\/)*[\p{L}\p{N}_.~%-]+$/u.test(item.externalPath) || /(?:^|\/)\.{1,2}(?:\/|$)|%(?:25|2e|2f|5c)/i.test(item.externalPath)) return [];
    const href = board.home + item.externalPath;
    return postingPriority(href, input, region).score > 0 ? [href] : [];
  });
  return { candidate, related };
}

/** Resolve an actual search/link result on any public Workday tenant. */
export async function inspectDiscoveredWorkdayJob(value: string, input: DiscoverOfficialJobsInput, execution: OfficialJobDiscoveryExecution, includeSourceProposal = true) {
  const address = workdayPostingAddress(value);
  if (!address) return;
  const { board, url } = address;
  const read = await workdayReader(board, execution);
  const result = await readWorkdayPosting(board, url, input, execution, read);
  if (result.closure && value !== url) result.closure.aliases = [...new Set([...(result.closure.aliases ?? []), value])];
  if (!result.candidate) return result;
  if (value !== url) result.candidate.urlAliases = [...new Set([...(result.candidate.urlAliases ?? []), value])];
  const existing = execution.registeredSources?.find(source => source.adapterId === "jobposting-jsonld" && source.entryUrl === board.sitemap);
  if (existing) result.candidate.sourceId = existing.sourceId;
  else if (includeSourceProposal) {
    try {
      const manifest = enumerateJobPostingUrls(await read(board.sitemap, "application/xml, text/xml"), board.sitemap, optionsFor(board));
      if (manifest.urls.length) result.candidate.sourceProposal = await workdaySource(board, result.candidate.company!, manifest.urls.includes(url) ? [url] : []);
    } catch (error) {
      execution.context.throwIfCancelled();
      result.auxiliaryFailure = discoveryFailure(error);
    }
  }
  return result;
}

const cxsPage = z.object({
  total: z.number().int().nonnegative().max(1_000_000),
  jobPostings: z.array(z.object({ externalPath: z.string().min(1).max(3000) })).max(20),
});

async function* workdaySearchPages(board: Board, input: DiscoverOfficialJobsInput, execution: OfficialJobDiscoveryExecution) {
  const search = execution.transport.searchWorkday;
  if (!search) return;
  const { context } = execution;
  const url = board.cxs + "/jobs";
  const source = await workdaySource(board, board.tenant);
  source.endpointPolicy.allowedPathPrefixes.push(new URL(url).pathname);
  const terms = [...new Set([input.role, ...input.skills].map(term => term.trim().slice(0, 200)).filter(Boolean))].slice(0, 2);
  const finished = new Set<string>();
  // Give the second search term a first page before spending the budget on deeper pages.
  for (const offset of [0, 20]) {
    for (const searchText of terms) {
      if (finished.has(searchText)) continue;
      context.throwIfCancelled();
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(6500)]);
      const response = await search.call(execution.transport, { url, source, searchText, offset, limit: 20,
        context: { ...context, signal, throwIfCancelled() { context.throwIfCancelled(); signal.throwIfAborted(); } } });
      const body = requireDiscoveryResponse(response, url, (execution.webDiscoveryNow ?? Date.now)(), ["application/json", "text/json"]);
      let raw: unknown;
      try { raw = JSON.parse(body); } catch { throw new WebDiscoveryRequestError("source-changed", "failed"); }
      const parsed = cxsPage.safeParse(raw);
      if (!parsed.success || offset < parsed.data.total && !parsed.data.jobPostings.length) throw new WebDiscoveryRequestError("source-changed", "failed");
      const urls = new Set<string>();
      let partial = false;
      for (const row of parsed.data.jobPostings) {
        const address = /^\/job\/(?:[\p{L}\p{N}_.~%-]+\/)*[\p{L}\p{N}_.~%-]+$/u.test(row.externalPath)
          && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(row.externalPath) && workdayPostingAddress(board.home + row.externalPath);
        if (address && address.board.home === board.home) urls.add(address.url);
        else partial = true;
      }
      const more = offset + parsed.data.jobPostings.length < parsed.data.total;
      const limited = more && (parsed.data.jobPostings.length !== 20 || offset === 20);
      yield { urls, partial: partial || limited };
      if (!more || limited) finished.add(searchText);
    }
  }
}

async function searchBoard(board: Board, input: DiscoverOfficialJobsInput, execution: OfficialJobDiscoveryExecution) {
  const { context } = execution;
  const read = await workdayReader(board, execution);
  const region = discoveryRegion(input.region);
  const priority = (url: string) => postingPriority(url, input, region);
  const search = Boolean(execution.transport.searchWorkday);
  const manifest = search ? undefined : enumerateJobPostingUrls(await read(board.sitemap, "application/xml, text/xml"), board.sitemap, optionsFor(board));
  const listed = new Set(manifest?.urls ?? []);
  const queue = new Map<string, number>();
  let partial = false;
  const attempted = new Set<string>(), found: OfficialJobDiscoveryCandidate[] = [], closures: OfficialJobClosureEvidence[] = [];
  let failures = 0;
  let deferral: OfficialSourceDeferral | undefined;
  async function wave(urls: string[]) {
    const related: string[] = [];
    for (const url of [...new Set(urls)].filter(url => !attempted.has(url)).slice(0, Math.min(4, 8 - attempted.size))) {
      if (deferral) break;
      attempted.add(url);
      try {
        const result = await readWorkdayPosting(board, url, input, execution, read);
        if (result.candidate) found.push(result.candidate);
        if (result.closure) closures.push(result.closure);
        related.push(...result.related);
      } catch (error) {
        context.throwIfCancelled();
        failures++;
        deferral = workdayDeferral(board, discoveryFailure(error), (execution.webDiscoveryNow ?? Date.now)());
      }
    }
    return related;
  }
  const ranked = (urls: string[]) => urls.sort((a, b) => (queue.get(b) ?? 0) - (queue.get(a) ?? 0));
  if (search) {
    // Verify local hits before asking for more pages. A later rate limit must
    // preserve completed details and stop all requests on this board.
    try {
      for await (const page of workdaySearchPages(board, input, execution)) {
        partial ||= page.partial;
        const nearby: string[] = [];
        for (const url of page.urls) {
          if (queue.has(url)) continue;
          const { score, near } = priority(url);
          queue.set(url, score);
          if (near) nearby.push(url);
        }
        if (nearby.length) await wave(ranked(nearby));
        if (deferral || attempted.size >= 8) { partial = true; break; }
      }
    } catch (error) {
      context.throwIfCancelled();
      if (!found.length && !closures.length) throw error;
      partial = true;
      deferral = workdayDeferral(board, discoveryFailure(error), (execution.webDiscoveryNow ?? Date.now)());
      failures++;
      // Still bind the verified postings to an existing source, but never read more after an error.
      queue.clear();
    }
  } else {
    for (const value of listed) {
      const address = workdayPostingAddress(value);
      if (address?.board.home !== board.home) continue;
      const { score } = priority(address.url);
      if (score > 0) queue.set(address.url, score);
    }
  }
  const remaining = ranked([...queue.keys()].filter(url => !attempted.has(url)));
  const related = await wave(remaining.slice(0, 4));
  const next = new Set(remaining.slice(4, 8));
  if (!search) for (const url of related) {
    queue.set(url, priority(url).score);
    next.add(url);
  }
  await wave(ranked([...next]));
  partial ||= queue.size > attempted.size;
  const prior = execution.registeredSources?.find(source => source.adapterId === "jobposting-jsonld" && source.entryUrl === board.sitemap);
  const proposals = new Map<string, SourceDefinition>();
  for (const job of found) {
    if (prior) { job.sourceId = prior.sourceId; continue; }
    if (!manifest) continue;
    const company = job.company!;
    let proposal = proposals.get(company);
    if (!proposal) {
      proposal = await workdaySource(board, company, found.filter(hit => hit.company === company && listed.has(hit.url)).map(hit => hit.url).sort());
      proposals.set(company, proposal);
    }
    job.sourceProposal = proposal;
  }
  return { found, closures, failures, deferral, partial };
}

export function workdaySearchBoards(sources: readonly SourceDefinition[] = []) {
  const stored = sources.map(source => source.entryUrl ?? "").flatMap(url => workdayBoard(url)?.home ?? []);
  return [...new Set([...stored.slice(0, 3), ...workdayBoardDirectory])].map(url => workdayBoard(url)!);
}

function workdayDeferral(board: Board, cause: WebDiscoveryRequestError, time: number): OfficialSourceDeferral | undefined {
  if (cause.code === "needs-auth" || cause.code === "needs-human-verification") return { url: board.home, outcome: "blocked", code: cause.code };
  if (cause.code === "rate-limited" || cause.retryAfterMs !== undefined) return { url: board.home, outcome: "retry", retryAt: time + Math.max(15_000, cause.retryAfterMs ?? 60_000) };
}

export async function discoverWorkdayJobs(input: DiscoverOfficialJobsInput, execution: OfficialJobDiscoveryExecution): Promise<OfficialJobDiscoveryResult> {
  const boards = workdaySearchBoards(execution.registeredSources);
  const responses = await mapDiscoveryItems(
    boards,
    4,
    (board): Promise<PromiseSettledResult<Awaited<ReturnType<typeof searchBoard>>>> =>
      searchBoard(board, input, execution).then(
        (value) => ({ status: "fulfilled", value }),
        (reason) => ({ status: "rejected", reason }),
      ),
  );
  execution.context.throwIfCancelled();
  const completed = responses.flatMap(item => item.status === "fulfilled" ? [item.value] : []);
  const missing = boards.length - completed.length, failed = completed.reduce((n, board) => n + board.failures, 0);
  const cxs = Boolean(execution.transport.searchWorkday);
  const partial = completed.filter(board => board.partial).length;
  const sourceDeferrals = responses.flatMap((response, index) => {
    const deferral = response.status === "fulfilled" ? response.value.deferral
      : workdayDeferral(boards[index]!, discoveryFailure(response.reason), (execution.webDiscoveryNow ?? Date.now)());
    return deferral ? [deferral] : [];
  }).slice(0, 20);
  return { observedAt: execution.context.observedAt, status: completed.length ? "partial" : "provider-unavailable",
    queries: [`Workday · ${boards.length} 个企业招聘站 · ${[input.role, ...input.skills, input.region].filter(Boolean).join(" ").slice(0, 400)}`],
    candidates: completed.flatMap(board => board.found), closures: completed.flatMap(board => board.closures).slice(0, 100),
    ...(sourceDeferrals.length ? { sourceDeferrals } : {}),
    warnings: [`Workday ${cxs ? "使用公开岗位查询接口，最多两个检索词、每词两页" : "按当前站点索引及职位关联链接"}，每站最多核对 8 个详情。${missing ? "有 " + missing + " 个站点未完成读取。" : ""}${partial ? partial + " 个站点只完成部分覆盖。" : ""}${failed ? failed + " 个职位详情未能读取。" : ""}`] };
}
