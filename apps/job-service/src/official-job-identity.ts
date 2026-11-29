import { createHash } from "node:crypto";
import { normalizeOfficialPostingUrl, normalizeSourceUrl, type SourceDefinition } from "@better-me/opportunities";
import { workdayPostingAddress, type OfficialJobDiscoveryCandidate } from "@better-me/source-adapters";

/** Native identifiers are only comparable within a verified publisher namespace. */
export function workdayRequisitionKey(origin: string, tenant: string, site: string, nativeId: string): string {
  return JSON.stringify(["workday", origin, tenant, site, nativeId]);
}

export function workableDiscoveryIdentity(nativeId: string | undefined): string | undefined {
  return nativeId && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(nativeId) ? "workable:" + nativeId.toLowerCase() : undefined;
}

export function officialPublisherKey(value: string, nativeId?: string): string | undefined {
  if (!nativeId) return;
  const url = new URL(normalizeSourceUrl(value));
  const workday = workdayPostingAddress(url.href);
  if (workday) return workdayRequisitionKey(url.origin, workday.board.tenant, workday.board.site, nativeId);
  const [tenant, posting, id] = url.pathname.split("/").filter(Boolean);
  const uuid = workableDiscoveryIdentity(nativeId);
  switch (url.hostname) {
    case "jobs.lever.co":
    case "jobs.eu.lever.co":
    case "jobs.ashbyhq.com":
      if (tenant && posting) return JSON.stringify([url.hostname, tenant.toLowerCase(), nativeId]);
      break;
    case "jobs.smartrecruiters.com":
      if (tenant && posting && (posting === nativeId || posting.startsWith(nativeId + "-"))) {
        return JSON.stringify([url.hostname, tenant.toLowerCase(), nativeId]);
      }
      break;
    case "boards.greenhouse.io":
    case "job-boards.greenhouse.io":
      if (tenant && posting === "jobs" && id) return JSON.stringify(["greenhouse", tenant.toLowerCase(), nativeId]);
      break;
    case "careers.tencent.com":
      if (url.pathname === "/jobdesc.html" && url.searchParams.get("postId") === nativeId) return JSON.stringify(["tencent", url.origin, nativeId]);
      break;
    case "jobs.workable.com":
      if (tenant === "view" && posting && uuid) return uuid;
      break;
  }
}

export function officialDiscoveryListingIdentity(url: string | undefined, nativeId?: string, sourceId?: string): string | undefined {
  if (!url || !nativeId) return;
  const scope = officialPublisherKey(url, nativeId) ?? (sourceId
    ? JSON.stringify(["source", sourceId, new URL(url).origin, nativeId])
    : JSON.stringify(["page", normalizeOfficialPostingUrl(url), nativeId]));
  if (scope.startsWith("workable:")) return scope;
  return "publisher:" + (scope.length <= 990 ? scope : "sha256:" + createHash("sha256").update(scope).digest("hex"));
}

/** A generic feed cannot make a provider claim merely by linking to that provider. */
export function configuredOfficialListingIdentity(source: SourceDefinition, record: { url?: string; sourceRecordId?: string }): string | undefined {
  if (!record.url || !record.sourceRecordId) return;
  if (source.adapterId === "workable") return workableDiscoveryIdentity(record.sourceRecordId);
  const url = new URL(record.url);
  const publishedTenant = url.pathname.split("/")[1]?.toLowerCase();
  const configuredTenant = source.options?.boardToken ?? source.options?.company ?? source.options?.companyIdentifier;
  const tenantMatches = typeof configuredTenant === "string" && configuredTenant.toLowerCase() === publishedTenant;
  const authoritative = (
    source.adapterId === "greenhouse" && tenantMatches && ["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(url.hostname)
    || source.adapterId === "lever" && tenantMatches && url.hostname === (source.entryUrl && new URL(source.entryUrl).hostname === "api.eu.lever.co"
      ? "jobs.eu.lever.co" : "jobs.lever.co")
    || source.adapterId === "ashby" && tenantMatches && url.hostname === "jobs.ashbyhq.com"
    || source.adapterId === "smartrecruiters" && tenantMatches && url.hostname === "jobs.smartrecruiters.com"
    || source.adapterId === "tencent" && url.hostname === "careers.tencent.com"
    || source.adapterId === "jobposting-jsonld" && source.entryUrl && new URL(source.entryUrl).origin === url.origin
  );
  if (authoritative) return officialDiscoveryListingIdentity(url.href, record.sourceRecordId, source.sourceId);
  return "publisher:" + createSourceScope(source.sourceId, url.origin, record.sourceRecordId);
}

function createSourceScope(sourceId: string, origin: string, nativeId: string): string {
  const scope = JSON.stringify(["source", sourceId, origin, nativeId]);
  return scope.length <= 990 ? scope : "sha256:" + createHash("sha256").update(scope).digest("hex");
}

export function isOfficialDiscoveryNativeIdentity(value: string | undefined): boolean {
  return Boolean(value?.startsWith("publisher:") || value?.startsWith("workable:"));
}

export function officialSourceKey(job: OfficialJobDiscoveryCandidate): string {
  const canonical = normalizeOfficialPostingUrl(job.url);
  if (job.verification !== "official-detail" || !job.jobId) return JSON.stringify(["url", canonical]);
  const publisher = officialPublisherKey(canonical, job.jobId);
  if (publisher) return publisher;
  const identified = job.sourceId ?? job.sourceProposal?.sourceId;
  return JSON.stringify(identified ? ["source", identified, new URL(canonical).origin, job.jobId] : ["page", canonical, job.jobId]);
}
