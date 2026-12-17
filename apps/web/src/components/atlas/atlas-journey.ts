import type { AtlasDataset, AtlasJobEvidence, JobSearchItem } from "@better-me/opportunities";
import type { ApplicationStage } from "../../lib/opportunities";
import { matchCardPlatform } from "./card-badges";
import { getDatasetIndex } from "./dataset-index";

export const stageLabels: Record<ApplicationStage, string> = {
  saved: "待评估", evaluating: "评估中", preparing: "准备中", applied: "已投递",
  interview: "面试中", offer: "已获 Offer", rejected: "未通过", withdrawn: "已撤回",
};

/** A selected source and a platform must refer to the same posting. */
export function atlasSourceScope(sources: AtlasDataset["sources"], source: string, platform: string) {
  if (!platform) return source ? [source] : undefined;
  return sources.filter(row => (!source || row.sourceId === source) && matchCardPlatform({
    sources: [{ sourceId: row.sourceId, label: row.attribution?.label ?? row.name ?? row.sourceId }],
  }, platform)).map(row => row.sourceId);
}

/** An empty intersection must remain empty. Undefined is the only unfiltered scope. */
export function intersectAtlasScopes(...scopes: (string[] | undefined)[]) {
  const active = scopes.filter((ids): ids is string[] => ids !== undefined).sort((a, b) => a.length - b.length);
  if (active.length <= 1) return active[0];
  const [first, ...rest] = active;
  if (!first?.length) return [];
  const filters = rest.map(ids => new Set(ids));
  return first.filter(id => filters.every(filter => filter.has(id)));
}

export function singleJobEvidence(data: AtlasDataset, detail: AtlasJobEvidence): AtlasDataset {
  return {
    ...data, jobs: [detail.job], companies: [detail.company], locations: detail.locations,
    compensations: detail.compensations, listings: detail.listings,
    observations: detail.observations, snapshots: detail.snapshots,
  };
}

/** A canonical job can have a body from A but also a listing from B. Never relabel A as B. */
export function atlasSnapshotOutsideSources(item: JobSearchItem, data: AtlasDataset) {
  const index = getDatasetIndex(data);
  const snapshotId = index.getJobs().get(item.job.id)?.selectedSnapshotId;
  const snapshot = snapshotId && index.getSnapshots().get(snapshotId);
  return Boolean(snapshot && !item.sources.some(row => row.listingId === snapshot.listingId));
}

/** Resolve only the same posting. Keep the filtered office, salary and source projection. */
export function resolveAtlasReading(item: JobSearchItem, data: AtlasDataset): JobSearchItem | undefined {
  const index = getDatasetIndex(data);
  const job = index.getJobs().get(item.job.id);
  const snapshot = job?.selectedSnapshotId ? index.getSnapshots().get(job.selectedSnapshotId) : undefined;
  if (!job || job.revision !== item.job.revision || job.companyId !== item.company.id || job.title.value !== item.job.title.value ||
      (item.job.selectedSnapshotId && item.job.selectedSnapshotId !== job.selectedSnapshotId) ||
      (job.description && item.job.description && item.job.description !== job.description) ||
      index.getCompanies().get(job.companyId)?.names[0] !== item.company.names[0] ||
      (job.selectedSnapshotId && (!snapshot || snapshot.text !== job.description || atlasSnapshotOutsideSources(item, data))) ||
      !item.sources.every(row => {
        const listing = index.getListings().get(row.listingId);
        return listing && listing.sourceId === row.sourceId && job.listingIds.includes(listing.id) &&
          (!listing.canonicalJobId || listing.canonicalJobId === job.id);
      })) return;
  if (!job.description || item.job === job) return item;
  return { ...item, job };
}

export type AtlasSearchIntent = {
  text: string;
  region: string;
  preferences: string[];
  salaryMin?: string;
  salaryMax?: string;
};

/** Only visible job search criteria. No credentials, coordinates, private notes or resume text. */
export function atlasSearchDraft({ text, region, preferences, salaryMin, salaryMax }: AtlasSearchIntent) {
  const range = [salaryMin && "不低于 " + salaryMin + " 万", salaryMax && "不高于 " + salaryMax + " 万"].filter(Boolean);
  const criteria = [region, text.trim(), ...preferences, range.length ? "人民币税前年薪" + range.join("、") : ""].filter(Boolean);
  return criteria.length ? "帮我找" + criteria.join("，") + "的岗位。请列出原始招聘链接和匹配依据，标明尚待核实的条件。" : undefined;
}
