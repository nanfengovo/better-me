import type { FactBase, ProjectedResume } from "@better-me/core";
import { normalizeSearchText, type AtlasDataset, type CanonicalJob } from "@better-me/opportunities";
import {
  classifyRecommendationClaim, createRecommendationTextMatcher, knownRecommendationSkill,
  recommendationTerms, skillsFromResumeTraits, type RecommendationProfile,
} from "../../lib/resume-job-recommendations";
import { getDatasetIndex } from "./dataset-index";
import { atlasDatasetScope } from "./read-identity";

export type AtlasMatchProfile = Pick<RecommendationProfile, "roles" | "skills" | "tags">;
export type AtlasMatchIndex = { endpoint: string; token: string };
export type AtlasProfileMatch = {
  matchedSkills: string[];
  matchedTags: string[];
  roleMatched: boolean;
  titleOnly: boolean;
  reason: string;
};
export type AtlasProfileResults = {
  jobIds: string[];
  byId: ReadonlyMap<string, AtlasProfileMatch>;
  limitedToTitles: boolean;
  supplemented: boolean;
};

function cleanLabel(value: string) {
  return value.trim() && value.length <= 48 && !/[\r\n@：:!?！？。]|www\.|(?:\d[\s()-]*){7}/i.test(value)
    && !["negative", "team", "planned", "practice"].includes(classifyRecommendationClaim({ kind: "action", text: { zh: value } }));
}

/** A visible edition owns its own terms. Never fill missing sections with hidden facts. */
export function atlasMatchProfile(resume?: ProjectedResume | null, facts?: FactBase | null): AtlasMatchProfile {
  const roles = resume ? resume.profile.targetRoles.map(zh => ({ zh })) : facts?.profile.targetRoles ?? [];
  const rows = resume ? resume.experiences.map(exp => ({
    type: exp.type, title: { zh: exp.title }, techStack: exp.techStack ?? [],
    claims: (exp.claims ?? []).map(claim => ({ ...claim, text: { zh: claim.text } })),
  })) : facts?.experiences ?? [];
  const source = resume ?? facts;
  const terms = recommendationTerms(roles, rows, source?.profile.traits);
  // ProjectedResume.skills also contains the raw tech stacks. It must not undo
  // claim-level exclusions (e.g. "my team used Redis, I worked on the UI").
  const extra = [...(source?.skills ?? []), ...terms.traitSkills]
    .flatMap(label => label.split(/[,，;；、|]|\s+\/\s+/)).map(label => label.trim()).filter(cleanLabel)
    .map(label => knownRecommendationSkill(label) ?? label)
    .filter(label => !terms.restrictedNames.has(normalizeSearchText(label)));
  const skills = [...new Set([...terms.skills.filter(cleanLabel), ...extra])].slice(0, 32);
  const tags = terms.tags.filter(tag => cleanLabel(tag) && !skills.includes(tag));
  const targets = terms.roles.flatMap(role => role.split(" / ")).filter(cleanLabel);
  // "C# 全栈" can also surface a "CSharp Developer". A goal remains a role
  // clue, never an acquired skill or a reason to transmit a search term.
  if (roles.length) targets.push(...skillsFromResumeTraits(targets));
  // A prior broad title alone is weak when a specific skill profile exists.
  return { roles: roles.length || !(skills.length || tags.length) ? targets : [], skills, tags };
}

export function createAtlasProfileMatcher(profile: AtlasMatchProfile) {
  const matchText = createRecommendationTextMatcher(profile);
  // Immutable browse deltas retain untouched rows. Reuse both hits and misses
  // only for the lifetime of this exact profile; never write back into jobs.
  const cache = new WeakMap<CanonicalJob, AtlasProfileMatch | null>();
  return (job: CanonicalJob): AtlasProfileMatch | undefined => {
    if (job.status === "closed") return;
    const cached = cache.get(job);
    if (cached !== undefined) return cached ?? undefined;
    const title = [job.title.value, job.roleFamily?.value].filter(Boolean).join(" ");
    const { matchedSkills, matchedTags, roleMatched } = matchText(title, job.description);
    const overlap = [...matchedSkills, ...matchedTags];
    const match = overlap.length || roleMatched ? {
      matchedSkills, matchedTags, roleMatched, titleOnly: !job.description.trim(),
      reason: [...(roleMatched ? ["方向相近"] : []), ...overlap].slice(0, 4).join(" · "),
    } : undefined;
    cache.set(job, match ?? null);
    return match;
  };
}

export function sameAtlasPosting(row: CanonicalJob, job: CanonicalJob) {
  return row.id === job.id && row.companyId === job.companyId && row.title.value === job.title.value
    && row.status === job.status && row.revision === job.revision && row.updatedAt === job.updatedAt
    && row.listingIds.length === job.listingIds.length && row.listingIds.every(id => job.listingIds.includes(id));
}

function localSkillQuery(index: AtlasMatchIndex | undefined, profile: AtlasMatchProfile) {
  if (!index?.token.trim()) return;
  try {
    if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(index.endpoint).hostname)) return;
  } catch { return; }
  // Only exact dictionary names. Do not send roles, tags, addresses, free text,
  // contact fields or even the fact record to the paired job service.
  const skills = [...new Set(profile.skills.map(knownRecommendationSkill).filter((s): s is string => !!s))];
  if (skills.length) return { roles: [], skills, tags: [], location: "", locationAliases: [] };
}

export async function scanAtlasProfile(data: AtlasDataset, profile: AtlasMatchProfile, options: {
  signal: AbortSignal;
  index?: AtlasMatchIndex;
  match?: ReturnType<typeof createAtlasProfileMatcher>;
  onTitles?: (results: AtlasProfileResults) => void;
}): Promise<AtlasProfileResults> {
  const { signal } = atlasDatasetScope(data, options.signal);
  const match = options.match ?? createAtlasProfileMatcher(profile);
  const byId = new Map<string, AtlasProfileMatch>();
  let hasText = false;
  let since = performance.now();
  for (const [i, job] of data.jobs.entries()) {
    if (i && (i % 256 === 0 || performance.now() - since >= 6)) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      since = performance.now();
    }
    if (job.status === "closed") continue;
    if (job.description.trim()) hasText = true;
    const evidence = match(job);
    if (evidence) byId.set(job.id, evidence);
  }
  const base = { byId, jobIds: [...byId.keys()], limitedToTitles: !hasText, supplemented: false };
  const { index } = options;
  if (hasText || !data.jobs.length || !("view" in data && data.view === "browse") || !index) return base;
  const query = localSkillQuery(index, profile);
  if (!query) return base;

  options.onTitles?.(base);
  // Search returns current rows, while the map can still be displaying an
  // earlier revision. Never combine adjacent jobs or different source versions.
  try {
    const { readIndexRecommendationCandidates } = await import("../../lib/resume-job-source");
    signal.throwIfAborted();
    const candidates = await readIndexRecommendationCandidates(index.endpoint, index.token, query, signal,
      { timeoutMs: 3500, cacheTtlMs: 5000 });
    signal.throwIfAborted();
    const { jobs, listings } = candidates.dataset;
    const origins = new Map(listings.map(row => [row.id, row]));
    const lookup = getDatasetIndex(data);
    const supplemented = new Map(byId);
    let added = false;
    for (const [i, job] of jobs.entries()) {
      if (i && i % 32 === 0) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
      }
      const row = lookup.getJobs().get(job.id);
      if (!row || !job.description.trim() || !job.listingIds.length || !sameAtlasPosting(row, job)) continue;
      if (!job.listingIds.every(id => {
        const source = origins.get(id);
        const listed = lookup.getListings().get(id);
        return source && listed && source.sourceId === listed.sourceId && source.canonicalUrl === listed.canonicalUrl
          && (!listed.canonicalJobId || listed.canonicalJobId === job.id);
      })) continue;
      const evidence = match(job);
      if (evidence) { supplemented.set(job.id, evidence); added = true; }
    }
    if (added) {
      return { byId: supplemented, jobIds: [...supplemented.keys()], limitedToTitles: true, supplemented: true };
    }
  } catch {
    signal.throwIfAborted();
    // A failed local lookup cannot erase title evidence or claim JD coverage.
  }
  return base;
}
