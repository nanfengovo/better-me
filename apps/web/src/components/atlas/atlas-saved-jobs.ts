import type { AtlasDataset, CanonicalJob, JobSearchItem, SourceListing } from "@better-me/opportunities";
import countryCatalog from "../../../../../config/geography/countries.json";
import {
  addOpportunity, findMatchingOpportunity, normalizeOpportunityUrl, readOpportunityLibrary,
  saveOpportunityLibrary, setOpportunityStarred,
  type ApplicationStage, type Opportunity, type OpportunityInput, type OpportunityLibrary,
} from "../../lib/opportunities";
import { emitShellEvent } from "../../lib/shell-bus";
import { buildAtlasJobAction, isAtlasBrowseDataset, type AtlasJobAction } from "./client";
import type { AtlasDataMode } from "./connection-session";
import { getDatasetIndex } from "./dataset-index";
import { localOpportunityId } from "./local-opportunities";
import { atlasDatasetScope } from "./read-identity";

/** UI-only: no personal identifier, stage or private material is added to an Atlas row. */
export type AtlasSavedJob = { opportunityId: string; starred: boolean; stage: ApplicationStage };

function summary(job: Opportunity): AtlasSavedJob {
  return { opportunityId: job.id, starred: !job.unstarredAt, stage: job.application.stage };
}

// Legacy URL matching may revisit a large public index after any personal
// stage or star change. Cache only public URLs, never private bindings.
const urls = new WeakMap<SourceListing, { raw: string; normalized: string }>();
function detailUrl(listing: SourceListing) {
  const raw = listing.canonicalUrl;
  if (!raw) return "";
  const cached = urls.get(listing);
  if (cached?.raw === raw) return cached.normalized;
  const normalized = normalizeOpportunityUrl(raw);
  urls.set(listing, { raw, normalized });
  return normalized;
}

/** Limit the shared source matcher to records that can possibly match. A posting
 * indexed by Atlas uses the canonical job ID scoped to its source platform. Older
 * URL-only records still require a real detail URL (not a company careers page). */
function liveMatcher(data: AtlasDataset, jobs: readonly Opportunity[]) {
  const bySourceId = new Map<string, Opportunity[]>();
  const byUrl = new Map<string, Opportunity[]>();
  for (const row of jobs) {
    const id = row.sourceJobId?.trim();
    const group = id ? bySourceId : byUrl;
    const key = id || row.sourceUrl;
    if (!key) continue;
    const candidates = group.get(key);
    if (candidates) candidates.push(row);
    else group.set(key, [row]);
  }

  const index = getDatasetIndex(data);
  const listings = index.getListings();
  const sources = index.getSources();
  const match = (job: CanonicalJob) => {
    const candidates = bySourceId.get(job.id);
    let linked: Opportunity | undefined;
    for (const id of job.listingIds) {
      const listing = listings.get(id);
      if (!listing || listing.canonicalJobId && listing.canonicalJobId !== job.id) continue;
      const legacy = byUrl.size ? byUrl.get(detailUrl(listing)) : undefined;
      if (!candidates && !legacy) continue;
      const sourcePlatform = listing.sourceId === "official-job-discovery" ? "企业官网" : sources.get(listing.sourceId)?.name;
      if (!sourcePlatform) continue;
      const source = { sourceJobId: job.id, sourcePlatform, sourceUrl: listing.canonicalUrl };
      const row = (candidates && findMatchingOpportunity(candidates, source)) ?? (legacy && findMatchingOpportunity(legacy, source));
      if (!row) continue;
      if (linked && linked.id !== row.id) return null;
      linked = row;
    }
    return linked;
  };
  // Most saves carry an exact ID, so a single lookup per saved ID suffices.
  const rows = byUrl.size ? data.jobs : [...bySourceId.keys()].flatMap(id => index.getJobs().get(id) ?? []);
  return { rows, match };
}

export function indexAtlasSavedJobs(data: AtlasDataset | null, mode: AtlasDataMode, jobs: readonly Opportunity[]) {
  const links = new Map<string, AtlasSavedJob>();
  const reverse = new Map<string, string>();
  const ambiguous = new Set<string>();
  if (data && mode !== "demo" && jobs.length) {
    const personal = mode === "local" && new Map(jobs.map(row => [row.id, row]));
    const { rows, match } = personal
      ? { rows: data.jobs, match: (job: CanonicalJob) => personal.get(localOpportunityId(data, job.id) ?? "") }
      : liveMatcher(data, jobs);
    for (const job of rows) {
      const row = match(job);
      if (row === null) { ambiguous.add(job.id); continue; }
      if (!row) continue;
      const prior = reverse.get(row.id);
      if (prior) {
        // A URL shared by multiple distinct postings cannot identify an old, unnumbered save.
        ambiguous.add(prior);
        ambiguous.add(job.id);
        links.delete(prior);
        continue;
      }
      links.set(job.id, summary(row));
      reverse.set(row.id, job.id);
    }
  }
  return {
    savedJobIds: [...links].filter(([, row]) => row.starred).map(([id]) => id),
    lookup: (item: JobSearchItem) => links.get(item.job.id),
    // A URL can be valid in the personal library and still ambiguous in the market.
    // Never infer the user's private task again from a single posting after this lookup.
    forAnalysis(action: AtlasJobAction): AtlasJobAction {
      const linked = links.get(action.sourceJobId);
      const record = linked && jobs.find(job => job.id === linked.opportunityId);
      const samePosting = record && record.title === action.jobTitle && record.company === action.company
        && record.description === action.text;
      const opportunityId = mode === "local" ? action.opportunityId : samePosting ? record.id : undefined;
      return { ...action, atlasLinkChecked: true, opportunityId };
    },
    linkedJobIds: (opportunityId: string) => {
      const id = reverse.get(opportunityId);
      return id && !ambiguous.has(id) ? [id] : [];
    },
    ambiguous,
  };
}

const stale = "岗位或来源已变化，请重新打开岗位详情后再试。";

function postingInput(data: AtlasDataset, item: JobSearchItem, evidence: AtlasDataset): OpportunityInput {
  const index = getDatasetIndex(evidence);
  const job = index.getJobs().get(item.job.id);
  const company = index.getCompanies().get(item.job.companyId);
  const current = getDatasetIndex(data).getJobs().get(item.job.id);
  if (!job || !company || !current || (isAtlasBrowseDataset(data) && job === current) || job.companyId !== company.id || current.companyId !== company.id
    || job.revision !== current.revision || item.job.revision !== job.revision || current.title.value !== job.title.value
    || item.job.title.value !== job.title.value || item.company.names[0] !== company.names[0]
    || (item.job.description && item.job.description !== job.description)
    || (item.job.selectedSnapshotId && item.job.selectedSnapshotId !== job.selectedSnapshotId)) throw Error(stale);

  const snapshot = job.selectedSnapshotId && index.getSnapshots().get(job.selectedSnapshotId);
  if (job.selectedSnapshotId && (!snapshot || snapshot.text !== job.description)) throw Error(stale);
  const primaryId = snapshot ? snapshot.listingId : item.sources[0]?.listingId;
  const listing = primaryId && index.getListings().get(primaryId);
  const currentListing = primaryId && getDatasetIndex(data).getListings().get(primaryId);
  if (!listing || !currentListing || !job.listingIds.includes(listing.id) || !current.listingIds.includes(listing.id)
    || listing.sourceId !== currentListing.sourceId || listing.canonicalUrl !== currentListing.canonicalUrl
    || listing.sourceRecordId !== currentListing.sourceRecordId || (listing.canonicalJobId && listing.canonicalJobId !== job.id)
    || !item.sources.some(row => row.listingId === listing.id && row.sourceId === listing.sourceId)) throw Error(stale);
  const sources = item.sources.map(source => {
    const label = index.getSources().get(source.sourceId)?.name;
    if (!label) throw Error(stale);
    return { ...source, label };
  });
  const action = buildAtlasJobAction(evidence, { ...item, job, company, sources });
  if (action.platform === "来源待核实" || (snapshot && !action.observedAt)) throw Error(stale);

  // Never assign another source's office or salary to this JD, or choose the first of several offices.
  const displayedPlaces = new Set(item.locations.map(location => location.id));
  const displayedPay = new Set(item.salaryCandidates.map(value => value.compensationId));
  const locationIds = (listing.locationIds ?? (job.listingIds.length === 1 ? job.locationIds : [])).filter(id => displayedPlaces.has(id));
  const payIds = (listing.compensationIds ?? (job.listingIds.length === 1 ? job.compensationIds : [])).filter(id => displayedPay.has(id));
  const location = locationIds.length === 1 ? index.getLocations().get(locationIds[0]!) : undefined;
  const office = location?.kind === "remote-region" ? undefined : location;
  const salary = payIds.length === 1 ? index.getCompensations().get(payIds[0]!) : undefined;
  const country = office?.countryCode ?? "";
  return {
    title: action.jobTitle, company: action.company, description: action.text,
    sourceJobId: action.sourceJobId, sourcePlatform: action.platform, sourceUrl: action.url ?? "",
    sourcePublishedAt: action.sourcePublishedAt, sourcePublishedText: action.sourcePublishedText,
    firstDiscoveredAt: listing.firstDiscoveredAt, ...(action.observedAt && { collectedAt: action.observedAt }),
    applicationUrl: listing.applicationUrl ?? "", discoveryUrl: listing.discoveredViaUrls?.[0] ?? "",
    publisherType: listing.sourceId === "official-job-discovery" ? "company" : "unknown",
    workMode: job.workMode, employmentType: job.employmentType, status: job.status,
    remoteEligibleRegions: job.remoteEligibleRegions,
    market: !country ? "unknown" : countryCatalog.domesticCountryCodes.includes(country) ? "domestic" : "overseas",
    location: { country, region: office?.region ?? "", city: office?.city ?? (office?.precision === "city" ? office.raw : "") },
    salaryText: !salary?.locationIds?.length || (office && salary.locationIds.includes(office.id)) ? salary?.raw ?? "" : "",
  };
}

export function setAtlasJobStarred(
  data: AtlasDataset, mode: AtlasDataMode, captured: Readonly<OpportunityLibrary>,
  item: JobSearchItem, evidence: AtlasDataset, starred: boolean,
): AtlasSavedJob {
  if (mode === "demo") throw Error("演示岗位无法收藏。");
  atlasDatasetScope(data);
  atlasDatasetScope(evidence);
  if (data.revision !== evidence.revision || !getDatasetIndex(data).getJobs().has(item.job.id)) throw Error(stale);
  const input = mode === "live" ? postingInput(data, item, evidence) : undefined;
  const { library, error } = readOpportunityLibrary();
  if (error) throw Error(error);
  const index = indexAtlasSavedJobs(data, mode, library.jobs);
  if (index.ambiguous.has(item.job.id)) throw Error("来源关联到多个岗位，请先在机会库核对。");
  const linked = index.lookup(item);
  if (linked?.starred === starred) return linked;
  if (library.revision !== captured.revision || (mode === "local" && data.revision !== library.revision)) {
    throw Error("机会库已更新，请重新读取后再试。");
  }
  let next = library;
  let id = linked?.opportunityId;
  if (!id) {
    if (!input || !starred) throw Error("原岗位已移除或来源已变化，请重新读取机会库。");
    const added = addOpportunity(library, input);
    next = added.library;
    id = added.job.id;
  }
  next = setOpportunityStarred(next, id, starred);
  const saved = next === library ? library : saveOpportunityLibrary(next);
  if (next !== library) emitShellEvent("betterme:opportunities-updated");
  return summary(saved.jobs.find(job => job.id === id)!);
}
