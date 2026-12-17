import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { defineTool, deriveEntityId, normalizeSourceUrl, SourceDefinitionSchema, ToolError, type ToolHandlerContext } from "@better-me/opportunities";
import {
  createCareerWebSearchProvider, discoverOfficialJobs, discoverWorkableJobs, discoverSmartRecruitersJobs, discoverWorkdayJobs, discoverEightfoldJobs, discoverBoutiqueAtsJobs, withEmployerGroupEvidence,
  interleaveEmployers, rankOfficialJob, sourcePlaces, DiscoverOfficialJobsInputSchema, OfficialJobDiscoveryResultSchema,
  createWebJobDiscoveryState, expandWebJobDiscovery, webDiscoveryReadyAt, blockedDiscoveryPages, retryBlockedDiscoveryPage, workdaySearchBoards,
  type CareerWebSearchProvider, type OfficialJobDiscoveryCandidate, type OfficialJobDiscoveryExecution, type WebJobDiscoveryState, type OfficialJobDiscoveryResult, type SourcePage, type SourceTransport,
} from "@better-me/source-adapters";
import { emptyDelta, OFFICIAL_DISCOVERY_SOURCE_ID, projectSourcePage, sourceProjectionSelection } from "./projection.js";
import { type ImportOptions, type JobRepository, RepositoryError } from "./repository.js";
import { ImportReceiptSchema, type ImportReceipt } from "./repository-schema.js";
import { configuredOfficialListingIdentity, isOfficialDiscoveryNativeIdentity, officialDiscoveryListingIdentity, officialPublisherKey, officialSourceKey } from "./official-job-identity.js";

const evidenceTtlMs = 60 * 60_000;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

// This source preserves per-posting links. Saving a job grants no recurring fetch access.
const officialDetailSource = SourceDefinitionSchema.parse({
  sourceId: OFFICIAL_DISCOVERY_SOURCE_ID, name: "按岗位发现的企业招聘原文", adapterId: "official-job-detail", adapterVersion: "1",
  capabilities: [], runtime: ["local-service"], entityType: "job-posting", enabled: false, status: "disabled", remoteFilters: [],
  endpointPolicy: { allowedHosts: [], allowedPathPrefixes: [], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
  attribution: { label: "企业招聘原文 · 按岗位发现", usage: "unknown", requiresAttribution: true },
  refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 1, maxPages: 1, requestsPerMinute: 1 },
});

type OfficialJobEvidence = { observedAt: string; job: OfficialJobDiscoveryCandidate };
type OfficialImportCommand = ImportOptions & { requestFingerprint: string };
function evidencePage({ job, observedAt }: OfficialJobEvidence): SourcePage {
  if (job.verification !== "official-detail" || !job.company || !job.description || !job.verificationEvidence) throw new ToolError("invalid-input");
  const sourceRecordId = officialDiscoveryListingIdentity(job.url, job.jobId, job.sourceId ?? job.sourceProposal?.sourceId);
  const locations = job.locations?.length ? job.locations : job.location ? sourcePlaces(job.location) : [];
  const quote = (field: string, value: string) => ({ field, quote: value.slice(0, 20_000), sourceUrl: job.detailEvidenceUrl ?? job.url });
  return {
    observedAt, coverage: { complete: false, partial: true, fetchedRecords: 1, appliedFilters: [], ignoredFilters: [] }, warnings: [],
    records: [{
      title: job.title, companyName: job.company, url: job.url, ...(sourceRecordId ? { sourceRecordId } : {}), entityType: "job-posting", description: job.description,
      locations, compensations: [], workMode: job.workMode ?? "unknown", employmentType: "unknown", remoteEligibleRegions: [],
      availability: job.availability, ...(job.availability === "open" ? { availabilityBasis: "detail-explicit" as const } : {}), completeness: "detail",
      evidence: [quote("title", job.title), quote("companyName", job.company), quote("description", job.description),
        ...locations.slice(0, 200).map((location, index) => quote("locations." + index, location.raw)), ...(job.travelEvidence ? [quote("description", job.travelEvidence)] : [])],
      warnings: [],
    }],
  };
}

/** Project complete detail observations through the same writer used by configured sources. */
export async function saveOfficialJobEvidence(
  repository: JobRepository, evidence: OfficialJobEvidence, command: OfficialImportCommand,
  context: ToolHandlerContext, recoverOnly = false,
): Promise<{ receipt: ImportReceipt; snapshotId: string } | undefined> {
  const prior = await repository.findImportReceipt(command);
  if (!prior && recoverOnly) return undefined;
  const page = evidencePage(evidence);
  const selection = await sourceProjectionSelection(officialDetailSource, page);
  const url = normalizeSourceUrl(evidence.job.url);
  const sourceKey = officialSourceKey(evidence.job);
  const aliases = new Set((evidence.job.urlAliases ?? []).map(normalizeSourceUrl)
    .filter(alias => officialSourceKey({ ...evidence.job, url: alias }) === sourceKey));
  const configuredSource = evidence.job.sourceId ?? evidence.job.sourceProposal?.sourceId;
  const canBackfillLegacyUrl = Boolean(configuredSource || officialPublisherKey(url, evidence.job.jobId));
  const historicalListings = await Promise.all([
    ...[url, ...aliases].map(alias => deriveEntityId("listing", [OFFICIAL_DISCOVERY_SOURCE_ID, alias])),
    ...(configuredSource && evidence.job.jobId ? [deriveEntityId("listing", [configuredSource, evidence.job.jobId])] : []),
  ]);
  if (historicalListings.length) selection.listings = [...(selection.listings ?? []), ...historicalListings];
  const contentHash = digest(evidence.job.description!);
  const matchesContent = (snapshot: Awaited<ReturnType<JobRepository["readProjectionSnapshot"]>>["snapshots"][number]) =>
    snapshot.contentHash === contentHash && snapshot.completeness === "detail" && snapshot.extractionMethod === "source-structured";
  const findSnapshotId = (snapshots: Awaited<ReturnType<JobRepository["readProjectionSnapshot"]>>["snapshots"]) =>
    snapshots.find(snapshot => snapshot.listingId === selection.listings?.[0] && matchesContent(snapshot))?.id;

  // Another import or a configured source may commit while this delta is being computed.
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await repository.readProjectionSnapshot(selection, url);
    context.throwIfCancelled();
    if (prior) {
      const priorListingIds = new Set(before.listings.filter(item => item.sourceId === OFFICIAL_DISCOVERY_SOURCE_ID
        && !item.sourceRecordId && item.canonicalUrl === url).map(item => item.id));
      const snapshotId = before.snapshots.find(snapshot => prior.snapshotIds.includes(snapshot.id) && matchesContent(snapshot))?.id
        ?? findSnapshotId(before.snapshots) ?? before.snapshots.find(snapshot => priorListingIds.has(snapshot.listingId) && matchesContent(snapshot))?.id;
      if (!snapshotId || prior.jobIds.length !== 1) throw new ToolError("stale-version");
      return { receipt: prior, snapshotId };
    }
    const existingSource = before.sources.find(item => item.sourceId === officialDetailSource.sourceId);
    if (existingSource && !isDeepStrictEqual(existingSource, officialDetailSource)) throw new ToolError("source-changed");
    const officialListing = before.listings.find(item => item.id === selection.listings?.[0]);
    const scopedIdentity = page.records[0]?.sourceRecordId;
    if (!scopedIdentity && !officialListing && before.listings.some(item => item.sourceId === OFFICIAL_DISCOVERY_SOURCE_ID
      && item.canonicalUrl === url && isOfficialDiscoveryNativeIdentity(item.sourceRecordId))) throw new ToolError("source-changed");
    const owners = new Set(before.listings.filter(item => {
      const configured = item.sourceId !== OFFICIAL_DISCOVERY_SOURCE_ID && before.sources.find(source => source.sourceId === item.sourceId);
      const configuredIdentity = configured && configuredOfficialListingIdentity(configured, { url: item.canonicalUrl, sourceRecordId: item.sourceRecordId });
      if (scopedIdentity && configuredIdentity === scopedIdentity) return true;
      if (!(item.canonicalUrl === url || item.sourceId === OFFICIAL_DISCOVERY_SOURCE_ID && item.canonicalUrl && aliases.has(item.canonicalUrl))) return false;
      if (!scopedIdentity) return !isOfficialDiscoveryNativeIdentity(item.sourceRecordId);
      if (item.sourceId !== OFFICIAL_DISCOVERY_SOURCE_ID) {
        return configuredIdentity === scopedIdentity;
      }
      if (item.sourceRecordId) return item.sourceRecordId === scopedIdentity;
      // Keep a legacy URL-only job while backfilling its first supported native
      // identity. An unrecognized publisher's old URL alone cannot establish its earlier posting number.
      return canBackfillLegacyUrl && !before.listings.some(other => other.canonicalJobId === item.canonicalJobId && other.sourceId === OFFICIAL_DISCOVERY_SOURCE_ID
        && isOfficialDiscoveryNativeIdentity(other.sourceRecordId) && other.sourceRecordId !== scopedIdentity);
    }).map(item => item.canonicalJobId));
    const existing = before.jobs.find(job => job.id === officialListing?.canonicalJobId || (!officialListing && owners.has(job.id)));
    const { delta: projected } = await projectSourcePage(before, officialDetailSource, page,
      "official-job:" + digest(JSON.stringify([url, evidence.observedAt])), { officialDetailJobId: existing?.id });
    const delta = projected.jobs.length ? projected : emptyDelta(before.revision);
    if (!delta.jobs.length && existing) delta.jobs.push(existing);
    for (const location of delta.locations) if (location.kind !== "remote-region") location.kind = "unknown";
    const listing = delta.listings[0];
    if (listing && scopedIdentity) {
      const oldUrl = officialListing?.canonicalUrl;
      const urlAliases = new Set(officialListing?.discoveredViaUrls ?? []);
      for (const alias of [...aliases, ...(oldUrl && oldUrl !== url ? [oldUrl] : [])]) if (urlAliases.size < 100) urlAliases.add(alias);
      if (urlAliases.size) listing.discoveredViaUrls = [...urlAliases];
    }
    // Keep a late save as historical evidence without reverting the current posting.
    const selected = before.snapshots.find(snapshot => snapshot.id === existing?.selectedSnapshotId);
    const newestObservation = before.observations.find(observation => observation.id === selected?.observationId)?.fetchedAt;
    const olderThanListing = officialListing && Date.parse(evidence.observedAt) < Date.parse(officialListing.recordLastSeenAt ?? officialListing.firstDiscoveredAt);
    const olderThanSelected = existing && Date.parse(evidence.observedAt) < Math.max(Date.parse(existing.updatedAt), Date.parse(newestObservation ?? existing.updatedAt));
    if (existing && (olderThanListing || olderThanSelected) && projected.listings.length) {
      const listing = delta.listings[0]!;
      delta.locations = [];
      delta.compensations = [];
      if (officialListing) {
        delta.listings[0] = { ...officialListing, observationIds: listing.observationIds };
        delta.jobs[0] = existing;
      } else {
        delta.listings[0] = { ...listing, locationIds: [], compensationIds: [] };
        delta.jobs[0] = { ...existing, listingIds: delta.jobs[0]!.listingIds, revision: existing.revision + 1 };
      }
    }
    const snapshotId = findSnapshotId(delta.snapshots) ?? findSnapshotId(before.snapshots);
    if (!snapshotId || delta.jobs.length !== 1) throw new ToolError("stale-version");
    // Keep the exact JD reference in the persisted receipt even when the observation reused
    // existing text. The repository counts only new IDs and replays this receipt on retries.
    if (!delta.snapshots.length) {
      const original = before.snapshots.find(snapshot => snapshot.id === snapshotId);
      if (!original) throw new ToolError("stale-version");
      delta.snapshots.push(original);
    }
    context.throwIfCancelled();
    try {
      const receipt = await repository.importSnapshot(delta, { ...command, projectedRevision: before.revision });
      return { receipt, snapshotId };
    } catch (error) {
      if (!(error instanceof RepositoryError) || error.code !== "stale-version" || attempt === 4) throw error;
    }
  }
  throw new ToolError("stale-version");
}

// A single stalled detail must not erase successful reads from the same employer or provider.
export const discoverAcrossSources: typeof discoverOfficialJobs = async (input, execution) => {
  const { context } = execution;
  const includeEnterpriseChannels = !input.preferBoutiqueEmployer || input.preferProductOwnership;
  const workdaySearchBoardHomes = includeEnterpriseChannels && execution.transport.searchWorkday
    ? new Set(workdaySearchBoards(execution.registeredSources).map(board => board.home)) : undefined;
  async function run(discover: typeof discoverOfficialJobs, label: string) {
    const deadline = AbortSignal.any([context.signal, AbortSignal.timeout(45_000)]);
    const boundedContext = (sourceContext: OfficialJobDiscoveryExecution["context"]) => {
      deadline.throwIfAborted();
      const signal = AbortSignal.any([sourceContext.signal, deadline, AbortSignal.timeout(9000)]);
      return { ...sourceContext, signal, throwIfCancelled() { sourceContext.throwIfCancelled(); signal.throwIfAborted(); } };
    };
    const bounded = (transport: SourceTransport): SourceTransport => ({
      request: request => transport.request({ ...request, context: boundedContext(request.context) }),
      ...(transport.searchWorkday ? { searchWorkday: request => transport.searchWorkday!({ ...request, context: boundedContext(request.context) }) } : {}),
    });
    try {
      return await discover(input, { ...execution, workdaySearchBoardHomes, transport: bounded(execution.transport),
        ...(execution.detailTransport ? { detailTransport: bounded(execution.detailTransport) } : {}) });
    } catch {
      context.throwIfCancelled();
      return { status: "provider-unavailable" as const, candidates: [], queries: [], closures: [], sourceDeferrals: [], warnings: [label + " 未完成本次读取。"] };
    }
  }
  const hasUserAtsSources = Boolean(execution.registeredSources?.some(source =>
    source.enabled && source.status === "active" && ["greenhouse", "ashby", "lever", "smartrecruiters"].includes(source.adapterId)));
  const tasks = [
    run(discoverWorkableJobs, "Workable"),
    run(discoverOfficialJobs, "网页搜索"),
    run(discoverSmartRecruitersJobs, "SmartRecruiters"),
    ...((input.preferBoutiqueEmployer || hasUserAtsSources) ? [
      run(discoverBoutiqueAtsJobs, "精品外企与关注招聘板"),
    ] : []),
    ...(includeEnterpriseChannels ? [
      run(discoverWorkdayJobs, "Workday"),
      run(discoverEightfoldJobs, "Eightfold"),
    ] : []),
  ];
  const results = await Promise.all(tasks);
  const ordered = results.flatMap(item => item.candidates).map(withEmployerGroupEvidence)
    .sort((a, b) => rankOfficialJob(b, input) - rankOfficialJob(a, input) || a.url.localeCompare(b.url));
  const jobs: OfficialJobDiscoveryCandidate[] = [];
  const seenUrls = new Set<string>();
  const bySource = new Map<string, OfficialJobDiscoveryCandidate>();
  for (const job of ordered) {
    const url = normalizeSourceUrl(job.url);
    const identity = officialSourceKey(job);
    const prior = bySource.get(identity);
    if (prior && job.verification === "official-detail") {
      const aliases = [...new Set([...(prior.urlAliases ?? []), job.url, ...(job.urlAliases ?? [])].map(normalizeSourceUrl))]
        .filter(alias => alias !== normalizeSourceUrl(prior.url)).slice(0, 16);
      if (aliases.length) prior.urlAliases = aliases;
      continue;
    }
    if (seenUrls.has(url) || prior) continue;
    seenUrls.add(url);
    bySource.set(identity, job);
    jobs.push(job);
  }
  const verified = jobs.filter(job => job.verification === "official-detail");
  const byEmployer = interleaveEmployers(verified, job => job.employerGroup?.name ?? job.company!);
  const leads = interleaveEmployers(jobs.filter(job => job.verification === "unverified-lead"), job => job.company ?? new URL(job.url).hostname);
  const closures = new Map<string, NonNullable<OfficialJobDiscoveryResult["closures"]>[number]>();
  for (const closure of results.flatMap(item => item.closures ?? [])) {
    const key = JSON.stringify([closure.url, closure.workday?.nativeJobId]);
    const aliases = [...new Set([...(closures.get(key)?.aliases ?? []), ...(closure.aliases ?? [])])].slice(0, 4);
    closures.set(key, { ...closure, ...(aliases.length ? { aliases } : {}) });
  }
  const deferrals = results.flatMap(item => item.sourceDeferrals ?? []);
  return OfficialJobDiscoveryResultSchema.parse({
    observedAt: context.observedAt, status: results.every(item => item.status === "provider-unavailable") ? "provider-unavailable" : "partial",
    ...(deferrals.length ? { sourceDeferrals: deferrals.slice(0, 20) } : {}),
    queries: [...new Set(results.flatMap(item => item.queries))].slice(0, 48), candidates: [...byEmployer, ...leads.slice(0, 8)].slice(0, 36),
    warnings: [...new Set(results.flatMap(item => item.warnings))].slice(0, 20),
    ...(closures.size ? { closures: [...closures.values()].slice(0, 100) } : {}),
  });
};

export function createOfficialJobDiscoveryTools(options: {
  renderPublicPage?: OfficialJobDiscoveryExecution["renderPublicPage"];
  repository: JobRepository; now: () => string; transport: SourceTransport; detailTransport: SourceTransport; searchProvider?: CareerWebSearchProvider; enableWebSearch?: boolean;
}, discover = discoverAcrossSources) {
  const { repository, now } = options;
  const provider = options.searchProvider
    ?? (options.enableWebSearch === true ? createCareerWebSearchProvider({ provider: "duckduckgo-html" }) : undefined);
  const active = new Set<string>();
  const discoveryStore = repository.officialDiscovery;

  function importCommand(candidateId: string, context: ToolHandlerContext) {
    context.throwIfCancelled();
    if (!context.idempotencyKey) throw new ToolError("invalid-context");
    return { actorScope: context.actorScope, idempotencyKey: "official-job:" + digest(context.idempotencyKey), requestFingerprint: digest(candidateId) };
  }
  async function save(candidateId: string, context: ToolHandlerContext) {
    const command = importCommand(candidateId, context);
    const prior = await repository.findImportReceipt(command);
    if (prior) return prior;
    const evidence = discoveryStore.readEvidence(candidateId, context.actorScope, Date.parse(now()));
    if (!evidence) throw new ToolError("stale-version");
    return (await saveOfficialJobEvidence(repository, evidence, command, context))!.receipt;
  }

  return [
    defineTool({
      name: "jobs.discover-official", version: 1, effect: "external-read",
      description: "按职位、技能和地区跨公司查找招聘原文，继续发现未登记的官网和招聘目录；保存前只展示候选和证据。",
      inputSchema: DiscoverOfficialJobsInputSchema, outputSchema: OfficialJobDiscoveryResultSchema,
      execute: async (input, context) => {
        const { continueDiscovery, resumeBlockedUrl, ...criteria } = input;
        const time = Date.parse(now());
        if (continueDiscovery && active.has(continueDiscovery)) throw new ToolError("invalid-context");
        const session = continueDiscovery ? discoveryStore.readSession(continueDiscovery, context.actorScope, time) : undefined;
        if (continueDiscovery && (!session || !isDeepStrictEqual(criteria, session.criteria))) throw new ToolError("stale-version");
        const sessionId = continueDiscovery ?? randomUUID();
        active.add(sessionId);
        try {
          const execution = {
            searchProvider: provider, transport: options.transport, detailTransport: options.detailTransport,
            context: { ...context, observedAt: now() }, registeredSources: await repository.readSourceDefinitions(),
            webDiscoveryNow: () => Date.parse(now()), renderPublicPage: options.renderPublicPage,
          };
          let result: OfficialJobDiscoveryResult;
          let state: WebJobDiscoveryState;
          const previousCompanies = session?.state.knownCompanies.size ?? 0;
          if (session) {
            state = session.state;
            if (resumeBlockedUrl && !retryBlockedDiscoveryPage(state, resumeBlockedUrl)) throw new ToolError("stale-version");
            const readyAt = webDiscoveryReadyAt(state, time, Boolean(provider));
            if (readyAt === undefined) throw new ToolError("invalid-context");
            if (readyAt > time) throw new ToolError("rate-limited");
            result = await expandWebJobDiscovery(criteria, state, execution);
          } else {
            result = OfficialJobDiscoveryResultSchema.parse(await discover(criteria, execution));
            state = createWebJobDiscoveryState(criteria, result);
          }
          context.throwIfCancelled();
          const endTime = Date.parse(now());
          const nextReadyAt = webDiscoveryReadyAt(state, endTime, Boolean(provider));
          const blockedPages = blockedDiscoveryPages(state);
          result.discovery = { sessionId, round: state.round, checkedPages: state.visited.size,
            pendingPages: state.queued.length, newCompanies: state.knownCompanies.size - previousCompanies, canContinue: nextReadyAt !== undefined,
            ...(nextReadyAt !== undefined && nextReadyAt > endTime ? { nextRetryAt: nextReadyAt } : {}),
            ...(blockedPages.length ? { blockedPages } : {}) };
          const evidence = result.candidates.flatMap(job => {
            delete job.candidateId;
            if (job.verification !== "official-detail") return [];
            const id = randomUUID();
            job.candidateId = id;
            return [{ id, observedAt: result.observedAt, job }];
          });
          result = OfficialJobDiscoveryResultSchema.parse(result);
          discoveryStore.checkpoint({ id: sessionId, actorScope: context.actorScope, revision: session?.revision ?? 0,
            now: endTime, expiresAt: endTime + evidenceTtlMs, criteria, state, evidence });
          return result;
        } finally {
          active.delete(sessionId);
        }
      },
    }),
    defineTool({
      name: "jobs.import-discovered-official", version: 1, effect: "local-write",
      description: "将选中的已读取企业职位原文加入本机岗位索引，同一原文链接复用已有岗位。",
      inputSchema: z.object({ candidateId: z.uuid() }).strict(), outputSchema: ImportReceiptSchema,
      execute: ({ candidateId }, context) => save(candidateId, context),
      recoverInterrupted: ({ candidateId }, context) => repository.findImportReceipt(importCommand(candidateId, context)),
    }),
  ] as const;
}
