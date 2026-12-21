import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  AtlasDatasetSchema, CanonicalJobSchema, CompanySchema, JobLocationSchema, CompensationSchema, RevisionSchema, SourceDefinitionSchema, SourceListingSchema, SourceObservationSchema, JdSnapshotSchema,
  EntityIdSchema, createJobQueryService, createJobsSearchTool, createToolRegistry, defineTool, isFrozenValidatedAtlasSnapshot, isImmutableToolOutput, markImmutableToolOutput, normalizeSearchText, stripUndefinedProperties, ToolError,
  type QueryOptions, type SourceDefinition, type ToolHandlerContext, type ToolDefinition,
} from "@better-me/opportunities";
import {
  SourceScopeSchema, SourcePageSchema, SourceAdapterMetadataSchema, SourceRegistryError, SourceTransportError, SourceCursorChangedError,
  createSourceRegistry, createControlledSourceTransport, greenhouseAdapter, leverAdapter, ashbyAdapter, mappedJsonAdapter, githubJsonAdapter, tencentAdapter, smartRecruitersAdapter, eightfoldPcsAdapter, workableAdapter, discoveryPolicyAdapter, jobPostingJsonLdAdapter,
  discoverSourceCandidates, inspectSourceCandidate, proposeSourceRegistration,
  DiscoverSourceCandidatesInputSchema, SourceDiscoveryPageSchema, InspectSourceCandidateInputSchema, SourceCandidateInspectionSchema,
  ProposeSourceRegistrationInputSchema, SourceRegistrationProposalSchema,
  discoverCompanyCareers, DiscoverCompanyCareersRequestSchema, CompanyCareerDiscoveryResultSchema, CompanyCareerDiscoveryCapabilitiesSchema,
  searchEmployerSignals, EmployerSignalCapabilitiesSchema, EmployerSignalSearchRequestSchema, EmployerSignalSearchResultSchema,
  createLocalGazetteerProvider, createGeocodingTool, type GeocodingProvider, type MapReferenceProvider,
  locallyMatchesSourceScope as locallyMatches, countSourceScopeMatches,
  type SourceAdapter, type SourcePage, type SourceTransport, type CareerWebSearchProvider,
} from "@better-me/source-adapters";
import { RepositoryError, type JobRepository } from "./repository.js";
import { DEFAULT_OWNER_ID, DiscoveryLeadSchema, ImportReceiptSchema, SyncRunSchema, resolveOwnerId, type PublicRunSummary, type SyncRun } from "./repository-schema.js";
import { projectSourcePage, sourceProjectionSelection } from "./projection.js";
import { createBackgroundJobWatch } from "./background-job-watch.js";
import { createEmployerSignalBinding, createEmployerSignalGate } from "./employer-signals.js";
import { createOfficialJobDiscoveryTools } from "./official-job-discovery.js";
import { createPhoneCardsTools } from "./phone-cards.js";
import { createReviewedCardsTools } from "./reviewed-cards.js";
import { createReviewedDetailLocationsTools } from "./reviewed-detail-locations.js";
import { createLocationConfirmationTools } from "./location-confirmation.js";
import { createReconciliationTools } from "./reconciliation.js";
import { createLocationMapReferencesTool, projectAllCityMapReferences } from "./location-map-references.js";
import { createOfficeAddressTools, type OfficeAddressProvider } from "./office-address.js";
import { createAddressEnrichmentTool } from "./address-enrichment.js";
import { createCompanyControllerTools } from "./company-controllers.js";
import { createCompensationAuditTools } from "./compensation-audit.js";
import { startBackgroundEnrichmentWorker } from "./background-enrichment-worker.js";
import { DatasetSyncRequestSchema, DatasetSyncResponseSchema } from "./dataset-sync-contract.js";
import { BaselineRequestSchema, BaselineResponseSchema, BaselineCloseSchema } from "./dataset-baseline-contract.js";
import { createAtlasBrowse } from "./browse.js";
import { BrowseRequestSchema, BrowseResponseSchema, BrowseQuerySchema, BrowseQueryResultSchema, BrowsePenetrationSchema, BrowsePenetrationResultSchema, BrowseDetailInputSchema, AtlasJobEvidenceSchema } from "./browse-contract.js";

const emptyInput = z.object({}).strict();
// Name-only discovery has no permission to follow arbitrary URLs. This host policy is
// transient: it is never registered as a source or included in the public dataset.
const nameOnlyDiscoverySource = SourceDefinitionSchema.parse({
  sourceId: "host-company-career-discovery", name: "Host company career discovery", adapterId: "host-company-career-discovery", adapterVersion: "1",
  capabilities: ["discover-sources"], runtime: ["local-service"], entityType: "company-directory", enabled: true, status: "active", remoteFilters: [],
  endpointPolicy: { allowedHosts: [], allowedPathPrefixes: [], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
  attribution: { label: "Host company career discovery", usage: "link-only", requiresAttribution: true },
  refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 20, maxPages: 3, requestsPerMinute: 30 },
});
const usableScope = SourceScopeSchema.superRefine((scope, context) => {
  for (const [field, terms] of Object.entries(scope)) for (const term of terms?.flat() ?? []) {
    if (!normalizeSearchText(term).trim()) context.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: "A scope term must contain searchable characters." });
  }
});
const scopeInput = z.object({
  sourceId: EntityIdSchema,
  scope: usableScope.default({ roles: [], regions: [], companyNames: [] }),
  maxRecords: z.number().int().min(1).max(100_000).optional(), maxPages: z.number().int().min(1).max(1000).optional(),
}).strict();
const clean = <T>(value: T): T => stripUndefinedProperties(value);
function key(context: ToolHandlerContext): string {
  if (!context.idempotencyKey) throw new ToolError("invalid-context");
  return context.idempotencyKey;
}
function mappedError(error: unknown): ToolError {
  if (error instanceof ToolError) return error;
  if (error instanceof RepositoryError && error.code === "storage-error") return new ToolError("internal-error");
  if (error instanceof RepositoryError) return new ToolError(error.code === "rate-limited" ? "rate-limited" : error.code === "idempotency-conflict" ? "idempotency-conflict" : ["conflict", "stale-version"].includes(error.code) ? "stale-version" : error.code === "cancelled" ? "cancelled" : error.code === "not-authorized" ? "not-authorized" : "invalid-input");
  if (error instanceof SourceRegistryError) return new ToolError(error.code === "invalid-output" ? "source-changed" : error.code === "invalid-source" ? "invalid-input" : "unsupported-capability");
  if (error instanceof SourceTransportError) {
    if (error.code === "dns-error" || error.code === "timeout" || error.code === "cancelled" || error.code === "rate-limited") return new ToolError(error.code);
    return new ToolError(error.status === 401 || error.status === 403 ? "needs-auth" : "source-changed");
  }
  return new ToolError("internal-error");
}
/** A lost HTTP response must not erase the persisted cause or trigger a second refresh. */
function replaySourceError(run: SyncRun) {
  const code = run.summary?.errorCode;
  return code && (run.status === "failed" || run.status === "partial") ? { sourceError: { code } } : {};
}

export type JobApplicationOptions = {
  repository: JobRepository;
  /** A read-only compute lane must never own a second outbox consumer. */
  backgroundEnrichment?: boolean;
  /** Host-owned durable database, only opened by the writer lane. */
  jobWatchDatabasePath?: string;
  adapters?: readonly SourceAdapter[];
  transport?: SourceTransport;
  /** Host-only test seam; leaves the HTTP deadline time to deliver a durable receipt. */
  sourceSyncDeadline?: () => AbortSignal;
  now?: () => string;
  resolveQueryOptions?: (context: ToolHandlerContext) => QueryOptions | Promise<QueryOptions>;
  /** Host-only dependency; tool requests cannot select a provider, file or endpoint. */
  geocodingProvider?: GeocodingProvider;
  officeAddressProvider?: OfficeAddressProvider;
  /** Offline only, host-installed city display references. Never supplied by query arguments. */
  mapReferenceProvider?: MapReferenceProvider;
  /** Host-only web search; requests cannot install providers or select their endpoints. */
  careerWebSearchProvider?: CareerWebSearchProvider;
  /** Interactive discovery only. Never shared with background watches or automatic website discovery. */
  employerSignals?: "bing-rss";
  /** Dynamic official job pages always use public-address-pinned direct transport. */
  officialJobDetailTransport?: SourceTransport;
  officialJobPageRenderer?: import("@better-me/source-adapters").OfficialJobDiscoveryExecution["renderPublicPage"];
};

/** One application service backs HTTP and future Agent tools. Private opportunity data stays outside. */
export function createJobApplication(options: JobApplicationOptions) {
  const repository = options.repository;
  const now = options.now ?? (() => new Date().toISOString());
  const sources = createSourceRegistry(options.adapters ?? [greenhouseAdapter, leverAdapter, ashbyAdapter, mappedJsonAdapter, githubJsonAdapter, tencentAdapter, smartRecruitersAdapter, eightfoldPcsAdapter, workableAdapter, discoveryPolicyAdapter, jobPostingJsonLdAdapter]);
  const transport = options.transport ?? createControlledSourceTransport({ timeoutMs: 65_000 });
  const query = createJobQueryService(repository);
  const browse = createAtlasBrowse(repository);
  const running = new Map<string, AbortController>();
  const pending = new Set<Promise<unknown>>();
  const stopSignal = new AbortController();
  let stopping = false;
  let pageMutation: Promise<void> = Promise.resolve();
  function serializePageMutation<T>(operation: () => Promise<T>): Promise<T> {
    const task = pageMutation.then(operation);
    // A failed page must not prevent another source from committing its page.
    pageMutation = task.then(() => undefined, () => undefined);
    return task;
  }
  async function getSource(id: string): Promise<SourceDefinition> {
    const source = (await repository.readSourceDefinitions()).find((source) => source.sourceId === id);
    if (!source) throw new ToolError("invalid-input");
    return source;
  }
  async function guarded<T>(operation: () => Promise<T>): Promise<T> {
    if (stopping) throw new ToolError("cancelled");
    const task = (async () => {
      const value = await operation();
      return isImmutableToolOutput(value) ? value : clean(value);
    })();
    pending.add(task);
    try { return await task; } catch (error) { throw mappedError(error); }
    finally { pending.delete(task); }
  }
  async function assertSourceConfiguration(source: SourceDefinition) {
    if (JSON.stringify(await getSource(source.sourceId)) !== JSON.stringify(source)) throw new ToolError("stale-version");
  }
  async function discoveryExecution(sourceId: string, context: ToolHandlerContext) {
    const source = await getSource(sourceId);
    if (!source.enabled || source.status !== "active" || !source.capabilities.includes("discover-sources") || !source.runtime.includes("local-service")) throw new ToolError("unsupported-capability");
    if (source.secretRef) throw new ToolError("needs-auth");
    return { source, context: { ...context, observedAt: now() }, transport };
  }
  // The checked-in dataset stays on the server. The provider loads its trusted
  // manifest and country shards lazily, only after a requested city/office query.
  const localGazetteer = createLocalGazetteerProvider({
    manifestPath: fileURLToPath(new URL("../../../config/geography/gazetteer/manifest.json", import.meta.url)),
  });
  const geocodingTool = createGeocodingTool(options.geocodingProvider ?? localGazetteer);
  const mapReferenceProvider = options.mapReferenceProvider ?? localGazetteer;
  const mapReferenceTool = createLocationMapReferencesTool(repository, mapReferenceProvider, {
    findCachedSnapshot: (revision, filter) => browse.findSnapshotByRevision(revision, filter),
  });
  const addressEnrichmentTool = createAddressEnrichmentTool(repository, { canReadOfficialSource: source => {
    try { sources.resolve(source, "list-jobs", "local-service"); return true; } catch { return false; }
  } });
  type SearchOptionsResolver = NonNullable<Parameters<typeof createJobsSearchTool>[1]>;
  const resolveSearchOptions: SearchOptionsResolver = async (input, context, snapshot) => ({
    now: now(),
    ...(options.resolveQueryOptions ? await options.resolveQueryOptions(context) : {}),
    ...(input.mapCityReferences ? { mapReferences: await projectAllCityMapReferences(snapshot, mapReferenceProvider, context) } : {}),
  });
  const searchTool = createJobsSearchTool(query, resolveSearchOptions);
  // Keep an index per owner while the repository retains that owner's
  // immutable projection. The closures never capture a request or its lease.
  const ownerSearchTools = new Map<string, typeof searchTool>();
  function searchToolFor(actorScope: string) {
    const ownerId = resolveOwnerId(actorScope);
    if (ownerId === DEFAULT_OWNER_ID) return searchTool;
    const known = ownerSearchTools.get(ownerId);
    if (known) return known;
    const scoped = createJobQueryService({ readSnapshot: () => repository.readSnapshot({ actorScope }) });
    const tool = createJobsSearchTool(scoped, resolveSearchOptions);
    ownerSearchTools.set(ownerId, tool);
    if (ownerSearchTools.size > 8) ownerSearchTools.delete(ownerSearchTools.keys().next().value!);
    return tool;
  }
  const detailTransport = options.officialJobDetailTransport ?? createControlledSourceTransport({ allowFakeIp: false, timeoutMs: 5000 });
  const withSignalBudget = createEmployerSignalGate();
  const signalBinding = createEmployerSignalBinding(options);
  const jobWatch = options.backgroundEnrichment !== false && options.jobWatchDatabasePath ? createBackgroundJobWatch({
    databasePath: options.jobWatchDatabasePath, repository, transport, detailTransport, searchProvider: options.careerWebSearchProvider,
  }) : undefined;
  const definitions: ToolDefinition<any, any>[] = [
    ...(jobWatch?.definitions ?? []).map(definition => ({ ...definition, execute: (input: any, context: ToolHandlerContext) => guarded(async () => (definition.execute as (input: any, context: ToolHandlerContext) => any)(input, context)) })),
    defineTool({ name: "jobs.browse", version: 1, description: "读取不含JD正文与历史原文的浏览投影；不是完整备份。", effect: "read-index", inputSchema: BrowseRequestSchema, outputSchema: BrowseResponseSchema,
      execute: (input, context) => guarded(async () => { context.throwIfCancelled(); return browse.read(input, { actorScope: context.actorScope }); }) }),
    defineTool({ name: "jobs.browse-query", version: 1, description: "在已捕获完整索引上查询全量统计/地图与当前页，不触发采集。", effect: "read-index", inputSchema: BrowseQuerySchema, outputSchema: BrowseQueryResultSchema,
      execute: (input, context) => guarded(() => browse.query(input, context)) }),
    defineTool({ name: "jobs.browse-penetration", version: 1, description: "在同一完整索引上执行正文关键词规则，返回岗位ID，不调用模型。", effect: "read-index", inputSchema: BrowsePenetrationSchema, outputSchema: BrowsePenetrationResultSchema,
      execute: (input, context) => guarded(() => browse.penetration(input, context)) }),
    defineTool({ name: "jobs.browse-detail", version: 1, description: "按需读取浏览版本中单个岗位的完整JD与历史证据，不混入新版本。", effect: "read-index", inputSchema: BrowseDetailInputSchema, outputSchema: AtlasJobEvidenceSchema,
      execute: (input, context) => guarded(() => browse.detail(input, context)) }),
    defineTool({ name: "enrichment.status", version: 1, description: "查看当前身份的后台来源事实补全计数，不返回岗位内容或凭据。", effect: "read-index", inputSchema: emptyInput,
      outputSchema: z.object({ revision: RevisionSchema, pending: z.number().int().nonnegative(), running: z.number().int().nonnegative(),
        completed: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), nextRetryAt: z.string().datetime({ offset: true }).optional(),
        workerState: z.enum(["idle", "running", "stopped", "error"]).optional(), workerError: z.string().max(200).optional() }).strict(),
      execute: (_input, context) => guarded(async () => ({ ...await repository.getEnrichmentStatus({ actorScope: context.actorScope }), ...enrichmentWorker?.status() })),
    }),
    defineTool({ ...addressEnrichmentTool, execute: (input, context) => guarded(async () => addressEnrichmentTool.execute(input, context)) }),
    ...createReconciliationTools(repository).map(definition => ({ ...definition,
      ...(definition.recoverInterrupted ? { recoverInterrupted: async (input: any, context: ToolHandlerContext) => (await guarded(async () => ({ receipt: await definition.recoverInterrupted!(input, context) }))).receipt } : {}),
      execute: (input: any, context: ToolHandlerContext) => guarded(async () => definition.execute(input, context)) })),
    ...createLocationConfirmationTools(repository).map(definition => ({ ...definition, execute: (input: any, context: ToolHandlerContext) => guarded(async () => definition.execute(input, context)) })),
    ...createOfficeAddressTools(repository, options.officeAddressProvider).map(definition => ({ ...definition,
      ...(definition.recoverInterrupted ? { recoverInterrupted: async (input: any, context: ToolHandlerContext) => (await guarded(async () => ({ receipt: await definition.recoverInterrupted!(input, context) }))).receipt } : {}),
      execute: (input: any, context: ToolHandlerContext) => guarded(async () => definition.execute(input, context)) })),
    ...createOfficialJobDiscoveryTools({
      repository, now, transport, searchProvider: options.careerWebSearchProvider,
      detailTransport, renderPublicPage: options.officialJobPageRenderer,
    }).map(definition => ({ ...definition, execute: (input: any, context: ToolHandlerContext) => guarded(async () => definition.execute(input, context)) })),
    ...createReviewedCardsTools({ repository, now }).map(definition => ({ ...definition,
      ...(definition.recoverInterrupted ? { recoverInterrupted: async (input: any, context: ToolHandlerContext) => (await guarded(async () => ({ receipt: await definition.recoverInterrupted!(input, context) }))).receipt } : {}),
      execute: (input: any, context: ToolHandlerContext) => guarded(async () => definition.execute(input, context)) })),
    ...createPhoneCardsTools({ repository, now }).map(definition => ({ ...definition,
      ...(definition.recoverInterrupted ? { recoverInterrupted: async (input: any, context: ToolHandlerContext) => (await guarded(async () => ({ receipt: await definition.recoverInterrupted!(input, context) }))).receipt } : {}),
      execute: (input: any, context: ToolHandlerContext) => guarded(async () => definition.execute(input, context)) })),
    ...createReviewedDetailLocationsTools({ repository, now }).map(definition => ({ ...definition,
      ...(definition.recoverInterrupted ? { recoverInterrupted: async (input: any, context: ToolHandlerContext) => (await guarded(async () => ({ receipt: await definition.recoverInterrupted!(input, context) }))).receipt } : {}),
      execute: (input: any, context: ToolHandlerContext) => guarded(async () => definition.execute(input, context)) })),
    ...createCompanyControllerTools(repository).map(definition => ({ ...definition, execute: (input: any, context: ToolHandlerContext) => guarded(async () => definition.execute(input, context)) })),
    ...createCompensationAuditTools(repository).map(definition => ({ ...definition, execute: (input: any, context: ToolHandlerContext) => guarded(async () => definition.execute(input, context)) })),
    defineTool({ ...searchTool, execute: (input, context) => guarded(async () => {
      return searchToolFor(context.actorScope).execute(input, context);
    }) }),
    defineTool({ ...mapReferenceTool, execute: (input, context) => guarded(async () => mapReferenceTool.execute(input, context)) }),
    defineTool({ ...geocodingTool, execute: (input, context) => guarded(async () => {
      context.throwIfCancelled();
      const result = await geocodingTool.execute(input, context);
      context.throwIfCancelled();
      return result;
    }) }),
    defineTool({ name: "sources.list", version: 1, description: "列出来源配置和已安装适配器的实际能力。", effect: "read-index", inputSchema: emptyInput,
      outputSchema: z.object({ sources: z.array(SourceDefinitionSchema), adapters: z.array(SourceAdapterMetadataSchema) }).strict(),
      execute: () => guarded(async () => ({ sources: await repository.readSourceDefinitions(), adapters: sources.describe() })),
    }),
    defineTool({ name: "sources.register", version: 1, description: "保存显式来源配置；来源JSON不能导入执行代码或实际密钥。", effect: "local-write",
      inputSchema: z.object({ source: SourceDefinitionSchema, expectedRevision: z.number().int().nonnegative().optional() }).strict(), outputSchema: ImportReceiptSchema,
      execute: (input, context) => guarded(async () => {
        context.throwIfCancelled();
        // Disabled candidates can be staged; enabling requires an installed matching adapter.
        if (input.source.enabled) {
          // Preserve existing collectors, which may also authorize the host's discovery tools.
          // A pure access policy must advertise only discovery and have an installed adapter.
          const capability = input.source.capabilities.includes("list-jobs") ? "list-jobs"
            : input.source.capabilities.length === 1 && input.source.capabilities[0] === "discover-sources" ? "discover-sources" : undefined;
          if (!capability) throw new ToolError("unsupported-capability");
          sources.resolve(input.source, capability, "local-service");
        }
        return repository.registerSource(input.source, { actorScope: context.actorScope, idempotencyKey: key(context), expectedRevision: input.expectedRevision });
      }),
    }),
    defineTool({ name: "sources.preview", version: 1, description: "按受控端点读取一页来源，显示上游覆盖与本地关注过滤；不写岗位索引。", effect: "external-read", inputSchema: scopeInput.omit({ maxPages: true }),
      outputSchema: z.object({ page: SourcePageSchema, localMatchedRecords: z.number().int().nonnegative(), localFilters: SourceScopeSchema }).strict(),
      execute: (input, context) => guarded(async () => {
        const storedSource = await getSource(input.sourceId);
        sources.resolve(storedSource, "list-jobs", "local-service");
        const source = { ...storedSource, refreshPolicy: { ...storedSource.refreshPolicy, maxRecords: Math.min(input.maxRecords ?? storedSource.refreshPolicy.maxRecords, storedSource.refreshPolicy.maxRecords) } };
        if (source.secretRef) throw new ToolError("needs-auth");
        const page = await sources.list({ source, scope: input.scope, context: { ...context, observedAt: now() }, transport });
        return { page, localMatchedRecords: page.records.filter((record) => locallyMatches(record, input.scope)).length, localFilters: input.scope };
      }),
    }),
    defineTool({ name: "sources.sync", version: 1, description: "在关注范围内手动刷新索引，保留来源观察、部分失败和持久任务回执，不关闭缺席旧岗位。", effect: "local-write", inputSchema: scopeInput,
      outputSchema: z.object({ run: SyncRunSchema, localFilters: SourceScopeSchema, warnings: z.array(z.string()), sourceError: z.object({ code: z.string(), retryAfterSeconds: z.number().nonnegative().optional() }).strict().optional() }).strict(),
      execute: (input, context) => guarded(async () => {
        const sameKey = key(context);
        const requestFingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
        const existing = await repository.findRunByRequest({ actorScope: context.actorScope, idempotencyKey: sameKey, requestFingerprint });
        if (existing) return { run: existing, ...replaySourceError(existing), localFilters: input.scope, warnings: ["This request already has a persistent run. Read its state; a new refresh requires a new key."] };
        const source = await getSource(input.sourceId);
        sources.resolve(source, "list-jobs", "local-service");
        if (source.secretRef) throw new ToolError("needs-auth");
        const maxRecords = Math.min(input.maxRecords ?? source.refreshPolicy.maxRecords, source.refreshPolicy.maxRecords);
        const maxPages = Math.min(input.maxPages ?? source.refreshPolicy.maxPages, source.refreshPolicy.maxPages);
        const run = await repository.startRun({ sourceId: source.sourceId, scope: { keywords: input.scope.roles, regions: input.scope.regions, companies: input.scope.companyNames,
          ...(input.scope.countryCodes ? { countryCodes: input.scope.countryCodes } : {}),
          ...(input.scope.regionGroups ? { regionGroups: input.scope.regionGroups } : {}), maxRecords, maxPages }, actorScope: context.actorScope, idempotencyKey: sameKey, requestFingerprint });
        if (run.status !== "running") return { run, ...replaySourceError(run), localFilters: input.scope, warnings: ["This idempotent request already has a terminal run; use a new key for a new refresh."] };
        const controller = new AbortController();
        const forwardAbort = () => controller.abort();
        context.signal.addEventListener("abort", forwardAbort, { once: true });
        if (context.signal.aborted) controller.abort();
        running.set(run.runId, controller);
        // Finish the source before the HTTP/worker budget expires. A disconnect
        // or explicit stop is still cancellation; this deadline is a final
        // source timeout, with a durable receipt and already projected pages.
        const sourceDeadline = options.sourceSyncDeadline?.() ?? AbortSignal.timeout(90_000);
        const syncContext: ToolHandlerContext = {
          ...context,
          signal: AbortSignal.any([controller.signal, sourceDeadline]),
          throwIfCancelled: () => {
            context.throwIfCancelled();
            if (controller.signal.aborted) throw new ToolError("cancelled");
            if (sourceDeadline.aborted) throw new ToolError("timeout");
          },
        };
        const summary: PublicRunSummary = { added: 0, changed: 0, unchanged: 0, records: 0, pages: 0, leads: 0, partial: false };
        const confirmedJobIds = new Set<string>();
        const summarize = (): PublicRunSummary => ({ ...summary, ...(confirmedJobIds.size ? { confirmedJobIds: [...confirmedJobIds] } : {}) });
        const warnings: string[] = [];
        const cursors = new Set<string>();
        const supportsContinuation = [greenhouseAdapter, jobPostingJsonLdAdapter, workableAdapter, tencentAdapter, smartRecruitersAdapter, mappedJsonAdapter].some(adapter =>
          source.adapterId === adapter.adapterId && source.adapterVersion === adapter.version);
        const continuationScope = supportsContinuation
          ? createHash("sha256").update(JSON.stringify({ source, scope: input.scope, ...(source.adapterId === greenhouseAdapter.adapterId ? { maxRecords } : {}) })).digest("hex") : undefined;
        let cursor: string | undefined;
        try {
          if (continuationScope) cursor = await repository.readSourceContinuation(run.runId, context.actorScope, continuationScope);
          if (cursor) cursors.add(cursor);
          for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
            syncContext.throwIfCancelled();
            await repository.assertRunCurrent(run.runId, context.actorScope);
            await assertSourceConfiguration(source);
            const remaining = maxRecords - summary.records!;
            if (remaining <= 0) { summary.partial = true; warnings.push("record-limit"); break; }
            const listPage = (position?: string) => sources.list({
              source: { ...source, refreshPolicy: { ...source.refreshPolicy, maxRecords: remaining } },
              scope: input.scope, ...(position ? { cursor: position } : {}), context: { ...syncContext, observedAt: now() }, transport,
            });
            let page: SourcePage;
            try { page = await listPage(cursor); }
            catch (error) {
              if (!(error instanceof SourceCursorChangedError) || !continuationScope || !cursor) throw error;
              syncContext.throwIfCancelled();
              await repository.resetSourceContinuation(run.runId, context.actorScope, continuationScope);
              warnings.push("source-manifest-changed");
              if (pageNumber > 0) throw error;
              cursor = undefined;
              cursors.clear();
              page = await listPage();
            }
            if (pageNumber === 0 && cursor) {
              // Greenhouse's detail coverage accounts for the complete stable queue,
              // including earlier persisted chunks; other adapters describe only this page.
              if (!page.coverage.detailProgress) summary.partial = true;
              warnings.push("continued-source-scan");
            }
            syncContext.throwIfCancelled();
            await repository.assertRunCurrent(run.runId, context.actorScope);
            await assertSourceConfiguration(source);
            summary.pages!++; summary.records! += page.coverage.fetchedRecords;
            summary.partial ||= page.coverage.partial;
            if (page.coverage.detailProgress) summary.detailProgress = page.coverage.detailProgress;
            warnings.push(...page.warnings);
            const unresolvedScope = page.coverage.unresolvedScopeRecords ?? countSourceScopeMatches(page.records, input.scope).unknown;
            if (unresolvedScope) summary.needsHuman = (summary.needsHuman ?? 0) + unresolvedScope;
            const matchedPage = { ...page, records: page.records.filter((record) => locallyMatches(record, input.scope)) };
            const next = page.nextCursor ?? page.resumeCursor;
            const sourceContinuation = continuationScope ? {
              scopeFingerprint: continuationScope,
              // A resume may deliberately stay at the same position (for example, on HTTP 429).
              ...(page.resumeCursor ? { cursor: page.resumeCursor } : next && !cursors.has(next) ? { cursor: next } : {}),
            } : undefined;
            // Network reads remain concurrent. Only each local read/project/write
            // sequence is serialized, so independent sources use the latest base.
            const leads = await serializePageMutation(async () => {
              syncContext.throwIfCancelled();
              const selection = await sourceProjectionSelection(source, matchedPage);
              let snapshot = await repository.readProjectionSnapshot(selection);
              for (let attempt = 0; ; attempt++) {
                syncContext.throwIfCancelled();
                await repository.assertRunCurrent(run.runId, context.actorScope);
                await assertSourceConfiguration(source);
                // Refresh source origins rather than a merged canonical summary.
                const projection = await projectSourcePage(snapshot, source, matchedPage, run.runId);
                // Observations cannot restore an old endpoint/policy configuration.
                projection.delta.sources = [];
                syncContext.throwIfCancelled();
                await repository.assertRunCurrent(run.runId, context.actorScope);
                await assertSourceConfiguration(source);
                let receipt;
                try {
                  receipt = await repository.importSnapshot(projection.delta, {
                    actorScope: context.actorScope, idempotencyKey: `${run.runId}.page-${pageNumber}`, expectedRevision: snapshot.revision, runId: run.runId,
                    ...(!projection.leads.length && sourceContinuation ? { sourceContinuation } : {}),
                  });
                } catch (error) {
                  if (!(error instanceof RepositoryError) || error.code !== "stale-version") throw error;
                  syncContext.throwIfCancelled();
                  await repository.assertRunCurrent(run.runId, context.actorScope);
                  await assertSourceConfiguration(source);
                  const latest = await repository.readProjectionSnapshot(selection);
                  // An external registration/import can advance the index while
                  // this page is projected. Retry only a real CAS race, never a
                  // replaced source/run or an unchanged-version semantic failure.
                  if (attempt >= 2 || latest.revision <= snapshot.revision) throw error;
                  snapshot = latest;
                  continue;
                }
                summary.added! += receipt.counts.newJobs; summary.changed! += receipt.counts.updatedJobs; summary.unchanged! += receipt.counts.unchangedJobs;
                for (const jobId of receipt.jobIds) confirmedJobIds.add(jobId);
                if (projection.leads.length) {
                  syncContext.throwIfCancelled();
                  await repository.saveDiscoveryLeads(projection.leads, {
                    actorScope: context.actorScope, idempotencyKey: `${run.runId}.leads-${pageNumber}`, runId: run.runId,
                    ...(sourceContinuation ? { sourceContinuation } : {}),
                  });
                }
                return projection.leads.length;
              }
            });
            summary.leads! += leads;
            if (!page.nextCursor) { summary.partial ||= !page.coverage.complete; break; }
            if (cursors.has(page.nextCursor)) { summary.partial = true; warnings.push("repeated-source-cursor"); break; }
            cursors.add(page.nextCursor); cursor = page.nextCursor;
            if (pageNumber + 1 === maxPages) { summary.partial = true; warnings.push("page-limit"); }
          }
          syncContext.throwIfCancelled();
          const finished = await repository.finishRun(run.runId, { actorScope: context.actorScope, status: summary.partial ? "partial" : "completed", summary: summarize() });
          return { run: finished, localFilters: input.scope, warnings: [...new Set(warnings)].slice(0, 100) };
        } catch (error) {
          const failure = sourceDeadline.aborted && !controller.signal.aborted ? new ToolError("timeout") : mappedError(error);
          const current = await repository.getRun(run.runId);
          if (!current) throw failure;
          if (["cancelled", "superseded"].includes(current.status)) return { run: current, localFilters: input.scope, warnings: [failure.code], sourceError: { code: failure.code } };
          const finished = controller.signal.aborted
            ? await repository.cancelRun(run.runId, { actorScope: context.actorScope })
            : await repository.finishRun(run.runId, { actorScope: context.actorScope, status: summary.pages ? "partial" : "failed", summary: { ...summarize(), partial: Boolean(summary.pages), errorCode: failure.code } });
          return { run: finished, localFilters: input.scope, warnings: [...new Set([...warnings, failure.code])].slice(0, 100), sourceError: { code: failure.code, ...(error instanceof SourceTransportError && error.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.retryAfterSeconds } : {}) } };
        } finally {
          context.signal.removeEventListener("abort", forwardAbort);
          if (running.get(run.runId) === controller) running.delete(run.runId);
        }
      }),
    }),
    defineTool({ name: "sources.discover", version: 1, description: "按已启用的发现端点策略搜索来源候选；候选不自动启用或变成岗位。", effect: "external-read",
      inputSchema: z.object({ sourceId: EntityIdSchema, request: DiscoverSourceCandidatesInputSchema }).strict(), outputSchema: SourceDiscoveryPageSchema,
      execute: (input, context) => guarded(async () => discoverSourceCandidates(input.request, await discoveryExecution(input.sourceId, context))),
    }),
    defineTool({ name: "companies.employer-signal-capabilities", version: 1, description: "只读查看本机雇主线索搜索能力，不联网检测。", effect: "read-index",
      inputSchema: emptyInput, outputSchema: EmployerSignalCapabilitiesSchema,
      execute: (_input, context) => guarded(async () => { context.throwIfCancelled(); return signalBinding().capability; }),
    }),
    defineTool({ name: "companies.employer-signals", version: 1, description: "按本次同意的公开词搜索雇主线索。只返回未核实的标题、摘要与链接，不访问结果页或写入岗位。", effect: "external-read",
      inputSchema: EmployerSignalSearchRequestSchema, outputSchema: EmployerSignalSearchResultSchema,
      execute: ({ revision, ...input }, context) => guarded(async () => {
        const { capability, target } = signalBinding();
        if (revision !== capability.revision) throw new ToolError("stale-version");
        return withSignalBudget(() => searchEmployerSignals(input, {
          source: nameOnlyDiscoverySource, context: { ...context, observedAt: now() }, transport, ...target,
        }));
      }),
    }),
    defineTool({ name: "companies.discovery-capabilities", version: 1, description: "只读查看宿主是否配置企业招聘搜索能力，不联网检测、不返回服务端点或凭据。", effect: "read-index",
      inputSchema: emptyInput, outputSchema: CompanyCareerDiscoveryCapabilitiesSchema,
      execute: (_input, context) => guarded(async () => {
        context.throwIfCancelled();
        const provider = options.careerWebSearchProvider;
        return { schemaVersion: 1 as const, webSearch: provider ? { configured: true as const,
          providerId: provider.metadata?.providerId ?? "host-installed", label: provider.metadata?.label ?? "Host-installed career search" } : { configured: false as const } };
      }),
    }),
    defineTool({ name: "companies.discover-careers", version: 1, description: "匹配已登记企业招聘来源，或使用宿主搜索及允许的官网范围发现招聘入口，返回带证据的待审提案。", effect: "external-read",
      inputSchema: DiscoverCompanyCareersRequestSchema, outputSchema: CompanyCareerDiscoveryResultSchema,
      execute: (input, context) => guarded(async () => discoverCompanyCareers(input.request, {
        ...(input.sourceId ? await discoveryExecution(input.sourceId, context) : { source: nameOnlyDiscoverySource, context: { ...context, observedAt: now() }, transport }),
        registeredSources: await repository.readSourceDefinitions(), ...(options.careerWebSearchProvider ? { searchProvider: options.careerWebSearchProvider } : {}),
      })),
    }),
    defineTool({ name: "sources.inspect", version: 1, description: "有限检查候选结构、字段覆盖和许可元数据，不执行陌生仓库代码。", effect: "external-read",
      inputSchema: z.object({ sourceId: EntityIdSchema, request: InspectSourceCandidateInputSchema }).strict(), outputSchema: SourceCandidateInspectionSchema,
      execute: (input, context) => guarded(async () => inspectSourceCandidate(input.request, await discoveryExecution(input.sourceId, context))),
    }),
    defineTool({ name: "sources.propose", version: 1, description: "生成禁用且待审核的来源配置提案，必须另行明确注册和启用。", effect: "read-index",
      inputSchema: ProposeSourceRegistrationInputSchema, outputSchema: SourceRegistrationProposalSchema, execute: (input) => guarded(async () => proposeSourceRegistration(input)),
    }),
    defineTool({ name: "jobs.import-public", version: 1, description: "只导入公共白名单快照；私人绑定与投递材料应留在浏览器。", effect: "local-write", inputSchema: z.object({ dataset: AtlasDatasetSchema, expectedRevision: z.number().int().nonnegative().optional() }).strict(), outputSchema: ImportReceiptSchema,
      execute: (input, context) => guarded(async () => { context.throwIfCancelled(); return repository.importSnapshot(input.dataset, { expectedRevision: input.expectedRevision, actorScope: context.actorScope, idempotencyKey: key(context) }); }),
    }),
    defineTool({ name: "jobs.export-public", version: 1, description: "导出公共岗位快照，不包含浏览器简历、投递记录或服务凭据。", effect: "read-index", inputSchema: emptyInput, outputSchema: AtlasDatasetSchema,
      execute: (_input, context) => guarded(async () => {
        const snapshot = await repository.readSnapshot({ actorScope: context.actorScope });
        // Only the immutable public projection has already passed this exact
        // contract. The registry still enforces budgets and detaches results.
        return isFrozenValidatedAtlasSnapshot(snapshot)
          ? markImmutableToolOutput(snapshot, { prevalidatedSchema: AtlasDatasetSchema, cacheSerialization: false })
          : snapshot;
      }) }),
    defineTool({ name: "jobs.sync-public", version: 1, description: "按已提交版本同步公共岗位增量；首次连接或版本断档时返回同版本公共快照。", effect: "read-index", inputSchema: DatasetSyncRequestSchema, outputSchema: DatasetSyncResponseSchema, execute: (input, context) => guarded(() => repository.syncSnapshot(input, false, context.actorScope)) }),
    defineTool({ name: "jobs.sync-pages", version: 1, description: "同步公共增量；缺少基线时仅返回分页指引，不构造整库快照。", effect: "read-index", inputSchema: DatasetSyncRequestSchema, outputSchema: DatasetSyncResponseSchema, execute: (input, context) => guarded(() => repository.syncSnapshot(input, true, context.actorScope)) }),
    defineTool({ name: "jobs.baseline-page", version: 1, description: "分批读取同一只读版本的公共基线，不锁住采集写入。", effect: "read-index", inputSchema: BaselineRequestSchema, outputSchema: BaselineResponseSchema,
      execute: (input, context) => guarded(() => { context.throwIfCancelled(); return repository.readBaselinePage(input, context.actorScope); }) }),
    defineTool({ name: "jobs.baseline-close", version: 1, description: "释放本执行身份的只读基线会话，不修改岗位数据。", effect: "read-index", inputSchema: BaselineCloseSchema, outputSchema: z.object({ closed: z.literal(true) }).strict(),
      execute: (input, context) => guarded(() => repository.closeBaselineSession(input.session, context.actorScope)) }),
    defineTool({ name: "jobs.read-detail", version: 1, description: "返回同一索引版本中的岗位、结构化地点、薪资分项、全部来源、观察和不可变JD快照，保留多源差异。", effect: "read-index", inputSchema: z.object({ jobId: EntityIdSchema }).strict(),
      outputSchema: z.object({ snapshotRevision: RevisionSchema, job: CanonicalJobSchema, company: CompanySchema, locations: z.array(JobLocationSchema), compensations: z.array(CompensationSchema), listings: z.array(SourceListingSchema), observations: z.array(SourceObservationSchema), snapshots: z.array(JdSnapshotSchema), sources: z.array(SourceDefinitionSchema) }).strict(),
      execute: (input, context) => guarded(async () => {
        const ownerFilter = { actorScope: context.actorScope };
        if (typeof repository.readJobDetail === "function") {
          const detail = await repository.readJobDetail(input.jobId, ownerFilter);
          if (detail !== "fallback") {
            if (!detail) throw new ToolError("invalid-input");
            return detail;
          }
        }
        const snapshot = await repository.readSnapshot(ownerFilter);
        // Resolve against the captured snapshot so a concurrent merge/revoke cannot mix IDs and rows.
        const resolved = await repository.resolveJobId(input.jobId, { atRevision: snapshot.revision, ...ownerFilter });
        const job = snapshot.jobs.find((job) => job.id === resolved?.canonicalJobId); if (!job) throw new ToolError("invalid-input");
        const locationIds = new Set(job.locationIds), compensationIds = new Set(job.compensationIds);
        const listings = snapshot.listings.filter((listing) => job.listingIds.includes(listing.id));
        return { snapshotRevision: snapshot.revision, job, company: snapshot.companies.find((company) => company.id === job.companyId)!, locations: snapshot.locations.filter((location) => locationIds.has(location.id)), compensations: snapshot.compensations.filter((compensation) => compensationIds.has(compensation.id)), listings, observations: snapshot.observations.filter((observation) => job.listingIds.includes(observation.listingId)), snapshots: snapshot.snapshots.filter((item) => job.listingIds.includes(item.listingId)), sources: snapshot.sources.filter((source) => listings.some((listing) => listing.sourceId === source.sourceId)) };
      }),
    }),
    defineTool({ name: "runs.list", version: 1, description: "查看持久手动刷新任务和明确的完成/部分/失败状态。", effect: "read-index", inputSchema: emptyInput, outputSchema: z.array(SyncRunSchema), execute: (_input, context) => guarded(() => repository.listRuns({ actorScope: context.actorScope })) }),
    defineTool({ name: "runs.read", version: 1, description: "查看指定刷新任务。", effect: "read-index", inputSchema: z.object({ runId: EntityIdSchema }).strict(), outputSchema: SyncRunSchema, execute: (input, context) => guarded(async () => { const run = await repository.getRun(input.runId, { actorScope: context.actorScope }); if (!run) throw new ToolError("invalid-input"); return run; }) }),
    defineTool({ name: "runs.cancel", version: 1, description: "取消自己发起的指定任务，阻止该代迟到写入。", effect: "local-write", inputSchema: z.object({ runId: EntityIdSchema }).strict(), outputSchema: SyncRunSchema, execute: (input, context) => guarded(async () => { const result = await repository.cancelRun(input.runId, { actorScope: context.actorScope }); running.get(input.runId)?.abort(); return result; }) }),
    defineTool({ name: "leads.list", version: 1, description: "列出发现线索与招聘批次，不能把它们计为完整岗位。", effect: "read-index", inputSchema: emptyInput, outputSchema: z.array(DiscoveryLeadSchema), execute: () => guarded(() => repository.listDiscoveryLeads()) }),
  ];
  const registry = createToolRegistry(definitions.map((definition) => ({ ...definition, execute: async (input: unknown, context: ToolHandlerContext) => {
    const signal = AbortSignal.any([context.signal, stopSignal.signal]);
    const result = await definition.execute(input, { ...context, signal, throwIfCancelled: () => { context.throwIfCancelled(); if (signal.aborted) throw new ToolError("cancelled"); } });
    if (definition.effect === "local-write") enrichmentWorker?.wake();
    return result;
  } })));
  const enrichmentWorker = options.backgroundEnrichment === false ? undefined : startBackgroundEnrichmentWorker(repository, { runLocalBatch: serializePageMutation });
  return { registry, query, sources, shutdown: async () => {
    stopping = true;
    stopSignal.abort();
    for (const controller of running.values()) controller.abort();
    await jobWatch?.stop();
    await enrichmentWorker?.stop();
    while (pending.size) await Promise.allSettled([...pending]);
  } };
}
