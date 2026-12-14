import { DatabaseSync, type StatementSync } from "node:sqlite";
import {
  AtlasDatasetSchema, freezeValidatedAtlasSnapshot, markValidatedAtlasSnapshot,
  validateAtlasDatasetReferences, MergeDecisionSchema, LocationConfirmationDecisionSchema,
  OfficeAddressDecisionSchema, projectLocationConfirmations, projectOfficeAddressConfirmations, projectReconciliation,
  type AtlasDataset, type CanonicalJob, type SourceDefinition,
  type JobLocation, type MergeDecision, type LocationConfirmationDecision, type OfficeAddressDecision,
  type JobAliasEvent, EntityIdSchema,
} from "@better-me/opportunities";
import { DEFAULT_OWNER_ID, type OwnerScopedTable } from "./repository-schema.js";
import { createDatasetSyncStore } from "./dataset-sync.js";
import { createDatasetBaselineStore } from "./dataset-baseline.js";
import { BaselineRequestSchema, type BaselineRequest, type BaselineResponse } from "./dataset-baseline-contract.js";
import { createPublicSyncProjection } from "./public-sync-projection.js";
import { DatasetSyncRequestSchema, type DatasetSyncRequest, type DatasetSyncResponse, type DatasetUpserts } from "./dataset-sync-contract.js";
import { createProjectionSlice, type ProjectionSelection } from "./projection-slice.js";
import { createProjectionDependencies } from "./projection-dependencies.js";
import { createSnapshotReader } from "./repository-snapshot.js";
import { projectOwnerRows } from "./owner-projection.js";
import { instrumentSqliteStatement } from "./telemetry.js";
import { createDatasetWriter } from "./repository-writer.js";
import {
  RepositoryError, checked, compareIds, json, ownerFor,
  projectPublicOfficeLocations, same, verifyContentHashes, type OwnerFilterOptions,
} from "./repository-types.js";

const nativePrepare = DatabaseSync.prototype.prepare;
const MAX_OWNER_SNAPSHOT_CACHE = 8;

export type OwnerReviewSlice = ReturnType<ReturnType<typeof createProjectionSlice>["read"]> & {
  ownerId: string;
  aliases?: Array<{ jobId: string; canonicalJobId: string }>;
};

export function createRepositoryStore(
  db: DatabaseSync,
  path: string,
  hasOwnerId: Map<OwnerScopedTable, boolean>,
  options: { now?: () => string; readOnly?: boolean } = {},
) {
  let closed = false;
  const readOnly = Boolean(options.readOnly);
  const now = () => {
    const value = options.now?.() ?? new Date().toISOString();
    if (!Number.isFinite(Date.parse(value))) throw new RepositoryError("invalid-data");
    return new Date(value).toISOString();
  };
  function ensureOpen() { if (closed) throw new RepositoryError("closed"); }
  const statements = new Map<string, StatementSync>();
  let localWriteGen = 0;
  let activeTxReadOnly = false;
  let cachedRead: { localWriteGen: number; dataVersion: number; revision: number; epoch: string; dataset: AtlasDataset } | undefined;
  let cachedSnapshot: { localWriteGen: number; dataVersion: number; revision: number; snapshot: AtlasDataset } | undefined;
  let ownerBase: { dataVersion: number; epoch: string; base: AtlasDataset } | undefined;
  const cachedOwnerSnapshots = new Map<string, { localWriteGen: number; dataVersion: number; revision: number; snapshot: AtlasDataset }>();

  function prep(sql: string): StatementSync {
    if (db.prepare !== nativePrepare) return db.prepare(sql);
    let statement = statements.get(sql);
    if (!statement) {
      statement = instrumentSqliteStatement(db.prepare(sql), sql);
      statements.set(sql, statement);
    }
    return statement;
  }
  function revision() { return Number((prep("SELECT value FROM metadata WHERE key='revision'").get() as { value: string }).value); }
  function snapshotKey() {
    // Reading revision first forces deferred BEGIN to acquire the WAL snapshot before querying PRAGMA data_version.
    const currentRevision = revision();
    const row = prep("PRAGMA data_version").get() as { data_version?: number } | undefined;
    return { revision: currentRevision, dataVersion: Number(row?.data_version ?? 0) };
  }
  function invalidateReadCaches() {
    cachedRead = undefined;
    cachedSnapshot = undefined;
    cachedOwnerSnapshots.clear();
  }
  function transaction<T>(work: () => T, txReadOnly = readOnly): T {
    // A WAL reader observes one committed revision without taking the writer lock.
    ensureOpen();
    const readonly = Boolean(readOnly || txReadOnly);
    if (!readonly) {
      localWriteGen++;
      invalidateReadCaches();
    }
    activeTxReadOnly = readonly;
    db.exec(readonly ? "BEGIN" : "BEGIN IMMEDIATE");
    try { const result = work(); db.exec("COMMIT"); return result; }
    catch (error) { try { db.exec("ROLLBACK"); } catch { /* preserve fixed error below */ } throw error instanceof RepositoryError ? error : new RepositoryError("storage-error"); }
    finally {
      activeTxReadOnly = false;
      if (!readonly) {
        localWriteGen++;
        invalidateReadCaches();
      }
    }
  }

  const projectionSlice = createProjectionSlice(db, input => { const data = checked(AtlasDatasetSchema, input); verifyContentHashes(data); return data; }, hasOwnerId);
  const projectionDependencies = createProjectionDependencies(db);
  function publicSyncRows(rows: DatasetUpserts): DatasetUpserts {
    return !rows.locations.length && !rows.observations.length ? rows : createPublicSyncProjection(db)(rows);
  }
  const datasetSync = createDatasetSyncStore(db, () => projectPublicOfficeLocations(read(), officeDecisions({ ownerId: DEFAULT_OWNER_ID })), publicSyncRows);
  const baselineStore = createDatasetBaselineStore(path, {
    readProjection: ownerId => transaction(() => datasetSync.ownerBaseline({
      ownerId, snapshot: () => readSnapshotSync({ ownerId }),
    }), true),
  });
  const write = createDatasetWriter(db, prep, datasetSync);

  const { snapshot: readValidatedSnapshot, baseRows, advanceBase, advanceRead } = createSnapshotReader(prep, readOnly);
  function read(): AtlasDataset {
    ensureOpen();
    const key = activeTxReadOnly ? snapshotKey() : undefined;
    if (key && cachedRead && cachedRead.localWriteGen === localWriteGen && cachedRead.dataVersion === key.dataVersion && cachedRead.revision === key.revision) {
      return cachedRead.dataset;
    }
    const cursor = key && readOnly ? datasetSync.currentCursor() : undefined;
    const advanced = cursor && cachedRead && cachedRead.epoch === cursor.epoch && cachedRead.dataset.revision < cursor.revision
      ? advanceRead(cachedRead.dataset, cursor)
      : undefined;
    const validated = advanced ?? readValidatedSnapshot(key ? key.revision : revision());
    if (key) {
      const epoch = cursor ? cursor.epoch : datasetSync.currentCursor().epoch;
      cachedRead = { localWriteGen, dataVersion: key.dataVersion, revision: key.revision, epoch, dataset: validated };
    }
    return validated;
  }

  function rowOwnerId(table: "merge_decisions" | "location_decisions" | "office_decisions", id: string, fallbackActorScope: string): string {
    if (!hasOwnerId.get(table)) return ownerFor(fallbackActorScope);
    const row = prep(`SELECT owner_id FROM ${table} WHERE id=?`).get(id) as { owner_id: string } | undefined;
    return row?.owner_id ?? DEFAULT_OWNER_ID;
  }
  function decisions(filter?: OwnerFilterOptions): MergeDecision[] {
    const filtered = Boolean(filter && (filter.ownerId !== undefined || filter.actorScope !== undefined));
    const expectedOwner = filtered ? ownerFor(filter!.actorScope, filter!.ownerId) : undefined;
    const rows = (filtered && hasOwnerId.get("merge_decisions")
      ? prep("SELECT document FROM merge_decisions WHERE owner_id=? ORDER BY revision").all(expectedOwner!)
      : prep("SELECT document FROM merge_decisions ORDER BY revision").all()) as Array<{ document: string }>;
    const parsed = rows.map((row) => checked(MergeDecisionSchema, JSON.parse(row.document)));
    return filtered && !hasOwnerId.get("merge_decisions")
      ? parsed.filter((entry) => ownerFor(entry.actorScope) === expectedOwner)
      : parsed;
  }
  function locationDecisions(filter?: OwnerFilterOptions): LocationConfirmationDecision[] {
    const filtered = Boolean(filter && (filter.ownerId !== undefined || filter.actorScope !== undefined));
    const expectedOwner = filtered ? ownerFor(filter!.actorScope, filter!.ownerId) : undefined;
    const rows = (filtered && hasOwnerId.get("location_decisions")
      ? prep("SELECT document FROM location_decisions WHERE owner_id=? ORDER BY revision").all(expectedOwner!)
      : prep("SELECT document FROM location_decisions ORDER BY revision").all()) as Array<{ document: string }>;
    const parsed = rows.map(row => checked(LocationConfirmationDecisionSchema, JSON.parse(row.document)));
    return filtered && !hasOwnerId.get("location_decisions")
      ? parsed.filter((entry) => ownerFor(entry.actorScope) === expectedOwner)
      : parsed;
  }
  function officeDecisions(filter?: OwnerFilterOptions): OfficeAddressDecision[] {
    const filtered = Boolean(filter && (filter.ownerId !== undefined || filter.actorScope !== undefined));
    const expectedOwner = filtered ? ownerFor(filter!.actorScope, filter!.ownerId) : undefined;
    const rows = (filtered && hasOwnerId.get("office_decisions")
      ? prep("SELECT document FROM office_decisions WHERE owner_id=? ORDER BY revision").all(expectedOwner!)
      : prep("SELECT document FROM office_decisions ORDER BY revision").all()) as Array<{ document: string }>;
    const parsed = rows.map(row => checked(OfficeAddressDecisionSchema, JSON.parse(row.document)));
    return filtered && !hasOwnerId.get("office_decisions")
      ? parsed.filter((entry) => ownerFor(entry.actorScope) === expectedOwner)
      : parsed;
  }

  function baseSnapshot(current = read()): AtlasDataset {
    const jobs = baseRows("jobs");
    const locations = baseRows("locations");
    const owner = new Map<string, string>();
    for (const job of jobs) for (const id of job.listingIds) owner.set(id, job.id);
    const listings = current.listings.map(listing => {
      const canonicalJobId = owner.get(listing.id);
      return !canonicalJobId || canonicalJobId === listing.canonicalJobId ? listing : { ...listing, canonicalJobId };
    });
    const result = { ...current, jobs, locations, listings };
    if (validateAtlasDatasetReferences(result).length) throw new RepositoryError("invalid-data");
    return result;
  }
  function writeBaseJobs(jobs: readonly CanonicalJob[], replace = false, nextRevision?: number) {
    if (replace) { projectionDependencies.clear(); db.exec("DELETE FROM base_jobs"); }
    const existing = prep("SELECT document FROM base_jobs WHERE id=?");
    const insert = prep("INSERT INTO base_jobs(id,document) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document");
    for (const job of jobs) {
      const document = json(job);
      const previous = existing.get(job.id) as { document: string } | undefined;
      if (previous?.document !== document) {
        // Enrichment may already have bumped the canonical revision. A later
        // source-only revision change is still visible in the owner base.
        // Never introduce a public marker for a job hidden behind a merge.
        if (previous && nextRevision !== undefined && prep("SELECT 1 FROM jobs WHERE id=?").get(job.id)) {
          datasetSync.changed("jobs", job.id, nextRevision);
        }
        insert.run(job.id, document); projectionDependencies.save(job);
      }
    }
  }
  function writeBaseLocations(locations: readonly JobLocation[], replace = false) {
    if (replace) db.exec("DELETE FROM base_locations");
    const existing = prep("SELECT document FROM base_locations WHERE id=?");
    const insert = prep("INSERT INTO base_locations(id,document) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document");
    for (const location of locations) {
      if (location.userResolution || location.officeResolution) throw new RepositoryError("conflict");
      const document = json(location);
      if ((existing.get(location.id) as { document: string } | undefined)?.document !== document) insert.run(location.id, document);
    }
  }

  function projectOwnerDataset(
    base: AtlasDataset,
    locationEntries: readonly LocationConfirmationDecision[],
    officeEntries: readonly OfficeAddressDecision[],
    mergeEntries: readonly MergeDecision[],
  ) {
    const withAreas = locationEntries.length ? projectLocationConfirmations(base, locationEntries) : base;
    const withOffices = officeEntries.length ? projectOfficeAddressConfirmations(withAreas, officeEntries) : withAreas;
    const revoked = new Set(mergeEntries.flatMap(entry => entry.kind === "revoke" ? [entry.targetDecisionId] : []));
    const activeMerge = mergeEntries.some(entry => entry.kind === "merge" && !revoked.has(entry.id));
    const projection: ReturnType<typeof projectReconciliation> = activeMerge ? projectReconciliation(withOffices, mergeEntries) : {
      dataset: { ...withOffices, jobs: [...withOffices.jobs].sort((a, b) => compareIds(a.id, b.id)) },
      aliases: withOffices.jobs.map(job => ({ jobId: job.id, canonicalJobId: job.id })).sort((a, b) => compareIds(a.jobId, b.jobId)),
      conflicts: [],
    };
    return projection;
  }

  function canonicalProjection(
    base: AtlasDataset,
    current: AtlasDataset,
    entries: readonly MergeDecision[],
    changedAt: string,
    locationEntries = locationDecisions({ ownerId: DEFAULT_OWNER_ID }),
    officeEntries = officeDecisions({ ownerId: DEFAULT_OWNER_ID }),
  ) {
    const projection = projectOwnerDataset(base, locationEntries, officeEntries, entries);
    const old = new Map(current.jobs.map((job) => [job.id, job]));
    const currentLocations = new Map(current.locations.map(location => [location.id, location]));
    const projectedLocations = new Map(projection.dataset.locations.map(location => [location.id, location]));
    const aliasCounts = new Map<string, number>();
    for (const alias of projection.aliases) aliasCounts.set(alias.canonicalJobId, (aliasCounts.get(alias.canonicalJobId) ?? 0) + 1);
    const body = (job: CanonicalJob, locations: ReadonlyMap<string, JobLocation>) => { const { revision: _revision, updatedAt: _updatedAt, ...value } = job; return { job: value, locations: job.locationIds.map(id => locations.get(id)) }; };
    const selectJobVersion = prep("SELECT revision FROM job_versions WHERE job_id=?");
    projection.dataset.jobs = projection.dataset.jobs.map((job) => {
      const previous = old.get(job.id);
      const counter = selectJobVersion.get(job.id) as { revision: number } | undefined;
      if (!previous && !counter) return job;
      const count = aliasCounts.get(job.id) ?? 0;
      if (previous && same(body(previous, currentLocations), body(job, projectedLocations))) return count === 1 && job.revision > previous.revision ? job : previous;
      const version = Math.max(job.revision, counter ? counter.revision + 1 : 0, previous ? previous.revision + 1 : 0);
      const updatedAt = [job.updatedAt, ...(previous ? [previous.updatedAt] : []), changedAt].sort((a, b) => Date.parse(b) - Date.parse(a))[0]!;
      return { ...job, revision: version, updatedAt };
    });
    projection.dataset = checked(AtlasDatasetSchema, projection.dataset);
    return projection;
  }

  function sliceForOwner(options: { incoming?: AtlasDataset; seeds?: ProjectionSelection; companyContext?: boolean; listingHistory?: boolean; ownerId?: string } = {}): OwnerReviewSlice {
    const resolvedOwner = options.ownerId ?? DEFAULT_OWNER_ID;
    const raw = projectionSlice.read({ ...options, ownerId: resolvedOwner });
    if (resolvedOwner === DEFAULT_OWNER_ID) {
      return { ...raw, ownerId: resolvedOwner };
    }
    const projected = projectOwnerDataset(raw.base, raw.locations, raw.offices, raw.merges);
    return {
      ...raw,
      ownerId: resolvedOwner,
      current: checked(AtlasDatasetSchema, { ...projected.dataset, revision: raw.current.revision }),
      aliases: projected.aliases,
    };
  }

  function saveAliases(aliases: readonly { jobId: string; canonicalJobId: string }[], version: number, at: string, decisionId?: string, partial = false) {
    const select = prep("SELECT job_id,canonical_job_id FROM job_aliases WHERE job_id=?");
    const rows = partial ? aliases.flatMap(alias => { const row = select.get(alias.jobId); return row ? [row] : []; }) : prep("SELECT job_id,canonical_job_id FROM job_aliases").all();
    const previous = new Map((rows as Array<{ job_id: string; canonical_job_id: string }>).map((row) => [row.job_id, row.canonical_job_id]));
    const currentIds = new Set(aliases.map(alias => alias.jobId));
    const remove = prep("DELETE FROM job_aliases WHERE job_id=?");
    for (const id of previous.keys()) if (!currentIds.has(id)) remove.run(id);
    const insert = prep("INSERT INTO job_aliases VALUES (?,?) ON CONFLICT(job_id) DO UPDATE SET canonical_job_id=excluded.canonical_job_id");
    const history = prep("INSERT INTO job_alias_history(job_id,revision,document) VALUES (?,?,?)");
    for (const alias of aliases) {
      if (previous.get(alias.jobId) !== alias.canonicalJobId) {
        insert.run(alias.jobId, alias.canonicalJobId);
        const event: JobAliasEvent = { ...alias, revision: version, at, ...(decisionId ? { decisionId } : {}) };
        history.run(alias.jobId, version, json(event));
      }
    }
  }

  function advanceOwnerRevision(nextRevision: number) {
    prep("UPDATE metadata SET value=? WHERE key='revision'").run(String(nextRevision));
    datasetSync.finish(nextRevision);
  }

  function aliasId(jobId: string): string | undefined {
    return (prep("SELECT canonical_job_id FROM job_aliases WHERE job_id=?").get(jobId) as { canonical_job_id: string } | undefined)?.canonical_job_id;
  }

  function sliceAliasId(slice: OwnerReviewSlice, jobId: string): string | undefined {
    if (slice.aliases) return slice.aliases.find(alias => alias.jobId === jobId)?.canonicalJobId;
    return aliasId(jobId);
  }

  function readSnapshotSync(filter?: OwnerFilterOptions): AtlasDataset {
    const targetOwner = filter && (filter.ownerId !== undefined || filter.actorScope !== undefined)
      ? ownerFor(filter.actorScope, filter.ownerId)
      : DEFAULT_OWNER_ID;
    const key = snapshotKey();
    if (targetOwner === DEFAULT_OWNER_ID) {
      if (cachedSnapshot && cachedSnapshot.localWriteGen === localWriteGen && cachedSnapshot.dataVersion === key.dataVersion && cachedSnapshot.revision === key.revision) {
        return cachedSnapshot.snapshot;
      }
      const stored = read();
      const snapshot = projectPublicOfficeLocations(stored, officeDecisions({ ownerId: DEFAULT_OWNER_ID }));
      if (readOnly && snapshot !== stored) freezeValidatedAtlasSnapshot(snapshot);
      else markValidatedAtlasSnapshot(snapshot);
      cachedSnapshot = { localWriteGen, dataVersion: key.dataVersion, revision: key.revision, snapshot };
      return snapshot;
    }
    const ownerCached = cachedOwnerSnapshots.get(targetOwner);
    if (ownerCached && ownerCached.localWriteGen === localWriteGen && ownerCached.dataVersion === key.dataVersion && ownerCached.revision === key.revision) {
      return ownerCached.snapshot;
    }
    let base: AtlasDataset;
    if (!readOnly) base = baseSnapshot();
    else if (ownerBase?.dataVersion === key.dataVersion && ownerBase.base.revision === key.revision) base = ownerBase.base;
    else {
      const cursor = datasetSync.currentCursor();
      // SQL markers track the default projection. They also describe the base
      // graph while the default owner has no private decisions. Other owners'
      // overlays are always replayed separately, even for an empty change set.
      const canAdvance = ownerBase && ownerBase.epoch === cursor.epoch && ownerBase.base.revision < cursor.revision &&
        (["merge_decisions", "location_decisions", "office_decisions"] as const).every(table =>
          hasOwnerId.get(table) && !prep(`SELECT 1 FROM ${table} WHERE owner_id=? LIMIT 1`).get(DEFAULT_OWNER_ID));
      const advanced = canAdvance ? advanceBase(ownerBase!.base, cursor) : undefined;
      base = advanced ?? baseSnapshot();
      freezeValidatedAtlasSnapshot(base);
      ownerBase = { dataVersion: key.dataVersion, epoch: cursor.epoch, base };
      cachedOwnerSnapshots.clear();
    }
    const ownerFilter: OwnerFilterOptions = { ownerId: targetOwner };
    const ownerOffices = officeDecisions(ownerFilter);
    const areas = locationDecisions(ownerFilter);
    const merges = decisions(ownerFilter);
    const replay = (slice: AtlasDataset) => projectOwnerDataset(slice, areas, ownerOffices, merges).dataset;
    const dataset = readOnly ? projectOwnerRows(base, areas, ownerOffices, merges, replay) : checked(AtlasDatasetSchema, replay(base));
    const snapshot = projectPublicOfficeLocations(dataset, ownerOffices);
    if (readOnly) freezeValidatedAtlasSnapshot(snapshot);
    else markValidatedAtlasSnapshot(snapshot);
    cachedOwnerSnapshots.set(targetOwner, { localWriteGen, dataVersion: key.dataVersion, revision: key.revision, snapshot });
    while (cachedOwnerSnapshots.size > MAX_OWNER_SNAPSHOT_CACHE) cachedOwnerSnapshots.delete(cachedOwnerSnapshots.keys().next().value!);
    return snapshot;
  }

  return {
    db, path, readOnly, hasOwnerId, now, ensureOpen, prep, snapshotKey, transaction, revision,
    projectionSlice, datasetSync, baselineStore, read, rowOwnerId, decisions, locationDecisions, officeDecisions,
    baseSnapshot, writeBaseJobs, writeBaseLocations, projectOwnerDataset, canonicalProjection, sliceForOwner,
    saveAliases, advanceOwnerRevision, write, aliasId, sliceAliasId,
    async readSourceDefinitions(): Promise<SourceDefinition[]> {
      return transaction(() => (prep("SELECT document FROM sources ORDER BY id").all() as { document: string }[])
        .map(row => JSON.parse(row.document) as SourceDefinition), true);
    },
    async captureBrowseSnapshot(filter?: OwnerFilterOptions) {
      // Both reads see the same WAL snapshot even when enrichment commits on another connection.
      return transaction(() => ({ cursor: datasetSync.currentCursor(), source: readSnapshotSync(filter) }), true);
    },
    async readSnapshot(filter?: OwnerFilterOptions): Promise<AtlasDataset> {
      return transaction(() => readSnapshotSync(filter), true);
    },
    async readJobDetailDirect(jobId: string, filter?: OwnerFilterOptions) {
      checked(EntityIdSchema, jobId);
      const targetOwner = filter && (filter.ownerId !== undefined || filter.actorScope !== undefined)
        ? ownerFor(filter.actorScope, filter.ownerId)
        : DEFAULT_OWNER_ID;
      return transaction(() => {
        const key = snapshotKey();
        let snapshot: AtlasDataset;
        let canonicalJobId: string | undefined;
        if (targetOwner === DEFAULT_OWNER_ID) {
          canonicalJobId = aliasId(jobId);
          if (!canonicalJobId) return undefined;
          if (cachedSnapshot && cachedSnapshot.localWriteGen === localWriteGen && cachedSnapshot.dataVersion === key.dataVersion && cachedSnapshot.revision === key.revision) {
            snapshot = cachedSnapshot.snapshot;
          } else {
            const slice = projectionSlice.read({ seeds: { jobs: [canonicalJobId] }, listingHistory: true, ownerId: DEFAULT_OWNER_ID });
            snapshot = projectPublicOfficeLocations(slice.current, slice.offices);
          }
        } else {
          const slice = sliceForOwner({ seeds: { jobs: [jobId] }, listingHistory: true, ownerId: targetOwner });
          canonicalJobId = sliceAliasId(slice, jobId);
          if (!canonicalJobId) return undefined;
          snapshot = projectPublicOfficeLocations(slice.current, slice.offices);
        }
        const job = snapshot.jobs.find(item => item.id === canonicalJobId);
        if (!job) return undefined;
        const locationIds = new Set(job.locationIds), compensationIds = new Set(job.compensationIds), listingIds = new Set(job.listingIds);
        const listings = snapshot.listings.filter(listing => listingIds.has(listing.id));
        const sourceIds = new Set(listings.map(listing => listing.sourceId));
        return {
          snapshotRevision: snapshot.revision,
          job,
          company: snapshot.companies.find(company => company.id === job.companyId)!,
          locations: snapshot.locations.filter(location => locationIds.has(location.id)),
          compensations: snapshot.compensations.filter(compensation => compensationIds.has(compensation.id)),
          listings,
          observations: snapshot.observations.filter(observation => listingIds.has(observation.listingId)),
          snapshots: snapshot.snapshots.filter(item => listingIds.has(item.listingId)),
          sources: snapshot.sources.filter(source => sourceIds.has(source.sourceId)),
        };
      }, true);
    },
    async syncSnapshot(input: DatasetSyncRequest = {}, paged = false, actorScope = "local-owner"): Promise<DatasetSyncResponse> {
      const request = checked(DatasetSyncRequestSchema, input);
      const ownerId = ownerFor(actorScope);
      const projection = ownerId === DEFAULT_OWNER_ID ? undefined : { ownerId, snapshot: () => readSnapshotSync({ ownerId }) };
      return transaction(() => datasetSync.read(request, paged, projection), true);
    },
    async readBaselinePage(input: BaselineRequest = {}, actorScope = "local-owner"): Promise<BaselineResponse> {
      ensureOpen(); return baselineStore.read(checked(BaselineRequestSchema, input), actorScope);
    },
    async closeBaselineSession(session: string, actorScope = "local-owner") { ensureOpen(); return baselineStore.closeSession(session, actorScope); },
    async readProjectionSnapshot(selection?: ProjectionSelection, exactListingUrl?: string, opts?: { includeConfirmedLocations: boolean }): Promise<AtlasDataset & { confirmedLocationIds?: readonly string[] }> {
      return transaction(() => {
        if (!selection) return baseSnapshot();
        const linked = exactListingUrl ? prep("SELECT id FROM listings WHERE json_extract(document,'$.canonicalUrl')=?").all(exactListingUrl) as { id: string }[] : [];
        const seeds = linked.length ? { ...selection, listings: [...(selection.listings ?? []), ...linked.map(row => row.id)] } : selection;
        const { base, current } = projectionSlice.read({ seeds, listingHistory: true, ownerId: DEFAULT_OWNER_ID });
        if (!opts?.includeConfirmedLocations) return base;
        return { ...base, confirmedLocationIds: current.locations.flatMap(location => location.userResolution || location.officeResolution ? [location.id] : []) };
      });
    },
    close() { if (!closed) { baselineStore.close(); db.close(); closed = true; } },
  };
}

export type RepositoryStore = ReturnType<typeof createRepositoryStore>;
