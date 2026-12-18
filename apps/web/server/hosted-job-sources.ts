import { SourceDefinitionSchema, type SourceDefinition } from "@better-me/opportunities";
import { isDeepStrictEqual } from "node:util";
import catalog from "../../../config/sources/catalog.json" with { type: "json" };
import type { JobRepository } from "../../job-service/src/repository.js";

/** The operator chooses reviewed public boards by id, never supplies a URL or a user's browser. */
export function hostedJobSources(raw: string | undefined): SourceDefinition[] {
  if (!raw?.trim()) return [];
  const ids = new Set(raw.split(",").map(id => id.trim()));
  return [...ids].map(id => {
    const entry = catalog.entries.find(item => item.source.sourceId === id);
    const invalid = new Error("BETTER_ME_HOSTED_SOURCE_IDS requires approved, public Greenhouse or Ashby board IDs.");
    if (!entry || !/^reviewed-[a-z0-9-]+-official$/.test(id)) throw invalid;
    const source = SourceDefinitionSchema.parse(entry.source);
    const board = source.options?.boardToken;
    if (typeof board !== "string" || !/^[a-zA-Z0-9_-]+$/.test(board)) throw invalid;
    const endpoint = source.adapterId === "greenhouse"
      ? new URL("https://boards-api.greenhouse.io/v1/boards/" + board + "/jobs?content=true")
      : source.adapterId === "ashby" ? new URL("https://api.ashbyhq.com/posting-api/job-board/" + board + "?includeCompensation=true") : undefined;
    const policy = source.endpointPolicy;
    if (!endpoint || source.entryUrl !== endpoint.href || source.secretRef || source.remoteFilters.length
      || source.adapterVersion !== "1" || source.entityType !== "job-posting" || !source.runtime.includes("server")
      || !source.runtime.includes("local-service") || source.capabilities.length !== 1 || source.capabilities[0] !== "list-jobs"
      || source.refreshPolicy.mode !== "manual" || source.refreshPolicy.maxPages !== 1
      || !policy.requireHttps || policy.allowRedirects || policy.allowedHosts.length !== 1 || policy.allowedHosts[0] !== endpoint.hostname
      || policy.allowedPathPrefixes.length !== 1 || policy.allowedPathPrefixes[0] !== endpoint.pathname) throw invalid;
    return { ...source, enabled: true, status: "active" };
  });
}

/** Runs under the DB startup lock, before the writer and read-only WAL workers open. No network traffic. */
export async function installHostedJobSources(
  repository: Pick<JobRepository, "readSourceDefinitions" | "registerSource">,
  sources: readonly SourceDefinition[],
) {
  if (!sources.length) return;
  const existing = new Map((await repository.readSourceDefinitions()).map(source => [source.sourceId, source]));
  for (const source of sources) {
    const current = existing.get(source.sourceId);
    if (current && !isDeepStrictEqual(current, source)) throw new Error("Hosted source conflict: " + source.sourceId);
  }
  for (const source of sources) {
    if (!existing.has(source.sourceId)) await repository.registerSource(source, {
      actorScope: "hosted-catalog", idempotencyKey: "install:" + source.sourceId,
    });
  }
}
