import { AREA_CURSOR } from "./historical-areas.js";
import {
  AtlasDatasetSchema, JobAliasEventSchema, LocationConfirmationReceiptSchema, OfficeAddressReceiptSchema,
  applyLocationConfirmation, applyOfficeAddressConfirmation, compatibleSourceLocation,
  projectLocationConfirmations, projectOfficeAddressConfirmations, projectReconciliation,
  type AtlasDataset, type CanonicalJob, type JobAliasEvent, type JobLocation, type MergeDecision,
} from "@better-me/opportunities";
import {
  DEFAULT_OWNER_ID, ImportReceiptSchema, LOCATION_DECISION_TRIGGERS, OFFICE_DECISION_TRIGGERS,
  RECONCILIATION_TRIGGERS, REPOSITORY_SCHEMA_VERSION, RepositoryBackupSchema,
  type DiscoveryLead, type ImportReceipt, type RepositoryBackup, type StoredReceipt, type SyncRun,
} from "./repository-schema.js";
import { resolveLocationArea } from "./location-catalog.js";
import type { RepositoryStore } from "./repository-store.js";
import type { RepositoryReceipts } from "./repository-receipts.js";
import {
  RepositoryError, SOURCE_CONTINUATION_PREFIX, checked, compareIds, json, ownerFor, same,
  signature, union, validateOptions, verifyContentHashes, type ImportOptions,
} from "./repository-types.js";

const encoder = new TextEncoder();

export function createRepositoryBackup(store: RepositoryStore, receipts: RepositoryReceipts) {
  const { db, ensureOpen, prep, transaction, now, read, baseSnapshot, decisions, locationDecisions, officeDecisions, write, writeBaseJobs, writeBaseLocations, saveAliases } = store;
  const { receipt, saveReceipt, saveRun, saveEnrichmentTask, enrichmentTasks, releaseEnrichment } = receipts;

  return {
    async backup(): Promise<RepositoryBackup> {
      ensureOpen();
      return transaction(() => {
        const dataset = read();
        const runs = (prep("SELECT document FROM runs ORDER BY id").all() as Array<{ document: string }>).map((row) => JSON.parse(row.document) as SyncRun);
        const storedReceipts = (prep("SELECT * FROM receipts ORDER BY actor_scope,tool,idempotency_key").all() as Array<{ actor_scope: string; tool: StoredReceipt["tool"]; idempotency_key: string; signature: string; response: string; created_at: string }>).map((row) => ({ actorScope: row.actor_scope, tool: row.tool, idempotencyKey: row.idempotency_key, signature: row.signature, response: JSON.parse(row.response) as StoredReceipt["response"], createdAt: row.created_at }));
        const leads = (prep("SELECT document FROM discovery_leads ORDER BY id").all() as Array<{ document: string }>).map((row) => JSON.parse(row.document) as DiscoveryLead);
        const base = baseSnapshot(dataset);
        const aliasHistory = (prep("SELECT document FROM job_alias_history ORDER BY sequence").all() as Array<{ document: string }>).map((row) => checked(JobAliasEventSchema, JSON.parse(row.document)));
        const jobVersions = (prep("SELECT job_id,revision FROM job_versions ORDER BY job_id").all() as Array<{ job_id: string; revision: number }>).map((row) => ({ jobId: row.job_id, revision: row.revision }));
        const localFilter = { ownerId: DEFAULT_OWNER_ID };
        return checked(RepositoryBackupSchema, {
          format: "better-me/job-repository", schemaVersion: REPOSITORY_SCHEMA_VERSION, createdAt: now(), dataset, runs,
          receipts: storedReceipts, leads, baseJobs: base.jobs, baseLocations: base.locations,
          locationDecisions: locationDecisions(localFilter), officeDecisions: officeDecisions(localFilter),
          mergeDecisions: decisions(localFilter), aliasHistory, jobVersions, enrichmentTasks: enrichmentTasks(),
        }, "invalid-backup");
      }, true);
    },
    async restore(input: unknown, restoreOptions: Omit<ImportOptions, "runId"> & { expectedRevision: number }): Promise<ImportReceipt> {
      validateOptions(restoreOptions);
      const backup = checked(RepositoryBackupSchema, input, "invalid-backup");
      verifyContentHashes(backup.dataset, "invalid-backup");
      if (encoder.encode(json(backup)).byteLength > 128 * 1024 * 1024) throw new RepositoryError("invalid-backup");
      const baseJobs = backup.baseJobs ?? backup.dataset.jobs;
      const baseLocations = backup.baseLocations ?? backup.dataset.locations;
      const owners = new Map(baseJobs.flatMap((job) => job.listingIds.map((id) => [id, job.id] as const)));
      const restoredBase = checked(AtlasDatasetSchema, { ...backup.dataset, jobs: baseJobs, locations: baseLocations, listings: backup.dataset.listings.map((listing) => ({ ...listing, ...(owners.has(listing.id) ? { canonicalJobId: owners.get(listing.id) } : {}) })) }, "invalid-backup");
      const historicalLocationBasis = (event: { jobId: string; listingId: string; locationId: string }, sourceLocation: JobLocation): AtlasDataset => checked(AtlasDatasetSchema, {
        ...restoredBase, locations: restoredBase.locations.map(location => location.id === event.locationId ? sourceLocation : location),
        jobs: restoredBase.jobs.map(job => job.id === event.jobId ? { ...job, locationIds: union(job.locationIds, [event.locationId]) } : job),
        listings: restoredBase.listings.map(listing => listing.id === event.listingId ? { ...listing, locationIds: union(listing.locationIds ?? [], [event.locationId]) } : listing),
      }, "invalid-backup");
      const originIds = new Set(baseJobs.map((job) => job.id)); const decisionIds = new Set<string>(); const decisionRevisions = new Set<number>();
      if (backup.enrichmentTasks.some(task => !originIds.has(task.jobId)
        || task.id !== `enrichment_${signature({ actorScope: task.actorScope, kind: task.kind, jobId: task.jobId })}`
        || task.result && task.result.revision > backup.dataset.revision)) throw new RepositoryError("invalid-backup");
      const priorDecisions = new Map<string, MergeDecision>(); const revokedDecisions = new Set<string>(); let previousRevision = 0;
      for (const entry of backup.mergeDecisions) {
        if (entry.revision > backup.dataset.revision || decisionRevisions.has(entry.revision) || entry.revision <= previousRevision) throw new RepositoryError("invalid-backup");
        decisionRevisions.add(entry.revision);
        if (entry.kind === "merge" || entry.kind === "reject") {
          const left = entry.kind === "merge" ? entry.targetJobId : entry.leftJobId;
          const right = entry.kind === "merge" ? entry.sourceJobId : entry.rightJobId;
          if (left === right || !originIds.has(left) || !originIds.has(right)
            || !same([left, right].sort(compareIds), [entry.candidate.leftJobId, entry.candidate.rightJobId].sort(compareIds))
            || entry.candidate.snapshotRevision !== entry.revision - 1
            || entry.kind === "merge" && entry.candidate.requiresCompanyConfirmation && !entry.companyIdentityConfirmed) throw new RepositoryError("invalid-backup");
        } else {
          const target = priorDecisions.get(entry.targetDecisionId);
          if (!target || target.kind === "revoke" || target.actorScope !== entry.actorScope || revokedDecisions.has(target.id)) throw new RepositoryError("invalid-backup");
          revokedDecisions.add(target.id);
        }
        decisionIds.add(entry.id); priorDecisions.set(entry.id, entry); previousRevision = entry.revision;
      }
      if (backup.aliasHistory.some((event) => !originIds.has(event.jobId) || !originIds.has(event.canonicalJobId) || event.revision > backup.dataset.revision || event.decisionId && !decisionIds.has(event.decisionId))
        || backup.jobVersions.some((value) => !originIds.has(value.jobId))) throw new RepositoryError("invalid-backup");
      const lastAliases = new Map<string, JobAliasEvent>();
      for (const event of backup.aliasHistory) {
        const previous = lastAliases.get(event.jobId); const decision = event.decisionId ? priorDecisions.get(event.decisionId) : undefined;
        if (previous && previous.revision >= event.revision
          || decision && (decision.revision !== event.revision || decision.kind === "reject"
            || decision.kind === "revoke" && priorDecisions.get(decision.targetDecisionId)?.kind !== "merge")) throw new RepositoryError("invalid-backup");
        lastAliases.set(event.jobId, event);
      }
      let restoredProjection: ReturnType<typeof projectReconciliation>;
      try {
        for (const entry of backup.locationDecisions) {
          if (entry.revision > backup.dataset.revision || entry.revision < 1 || decisionRevisions.has(entry.revision)) throw new Error("invalid-location-revision");
          decisionRevisions.add(entry.revision);
          if (entry.kind === "confirm") {
            const { basis, countryCode, kind, region, city, district } = entry.area;
            const proposal = { countryCode, locationKind: kind, area: basis.kind === "china-catalog" ? { kind: basis.kind, provinceCode: basis.provinceCode, ...(basis.cityCode ? { cityCode: basis.cityCode } : {}), ...(basis.districtCode ? { districtCode: basis.districtCode } : {}) } : { kind: basis.kind, ...(region ? { region } : {}), ...(city ? { city } : {}), ...(district ? { district } : {}) } };
            if (!same(resolveLocationArea(proposal), entry.area)) throw new Error("invalid-location-area");
          }
        }
        for (const entry of backup.officeDecisions) {
          if (entry.revision > backup.dataset.revision || entry.revision < 1 || decisionRevisions.has(entry.revision)) throw new Error("invalid-office-revision");
          decisionRevisions.add(entry.revision);
          if (entry.kind === "confirm") resolveLocationArea({ countryCode: entry.proposal.countryCode, locationKind: "office", area: { kind: "manual-area" } });
        }
        const resolvedBase = projectOfficeAddressConfirmations(projectLocationConfirmations(restoredBase, backup.locationDecisions), backup.officeDecisions);
        restoredProjection = projectReconciliation(resolvedBase, backup.mergeDecisions);
        if (!same(restoredProjection.dataset.locations, backup.dataset.locations)) throw new Error("invalid-location-projection");
        for (const stored of backup.receipts) if (stored.tool === "locations.confirm" || stored.tool === "locations.revoke-confirmation") {
          const response = checked(LocationConfirmationReceiptSchema, stored.response, "invalid-backup");
          const event = backup.locationDecisions.find(entry => entry.id === response.decisionId);
          if (!event || event.actorScope !== stored.actorScope || event.revision !== response.revision || event.locationId !== response.locationId || event.kind !== (stored.tool === "locations.confirm" ? "confirm" : "revoke") || !originIds.has(response.jobId)) throw new Error("invalid-location-receipt");
          const thenProjection = projectReconciliation(restoredBase, backup.mergeDecisions.filter(entry => entry.revision < event.revision));
          const thenAlias = thenProjection.aliases.find(alias => alias.jobId === response.jobId)?.canonicalJobId;
          if (!thenProjection.dataset.jobs.find(job => job.id === thenAlias)?.listingIds.includes(event.listingId)) throw new Error("invalid-location-receipt-job");
          if (event.kind === "confirm") {
            const expectedLocation = applyLocationConfirmation(event.sourceLocation, event);
            if (!same(expectedLocation, response.location) || response.activeDecisionId !== event.id) throw new Error("invalid-location-receipt-body");
          } else {
            const receiptBase = event.sourceLocation ? historicalLocationBasis(event, event.sourceLocation) : restoredBase;
            const thenLocations = projectLocationConfirmations(receiptBase, backup.locationDecisions.filter(entry => entry.revision <= event.revision));
            const expectedLocation = projectOfficeAddressConfirmations(thenLocations, backup.officeDecisions.filter(entry => entry.revision < event.revision)).locations.find(location => location.id === response.locationId);
            const target = backup.locationDecisions.find(entry => entry.id === event.targetDecisionId);
            if (!expectedLocation || !target || target.kind !== "confirm" || !(event.sourceLocation ? same(response.location, expectedLocation) : compatibleSourceLocation(response.location, expectedLocation))
              || !target.sourceLocation.evidence.every(ref => response.location.evidence.some(value => same(ref, value)))
              || expectedLocation.userResolution?.decisionId !== response.activeDecisionId) throw new Error("invalid-location-receipt-body");
          }
        }
        for (const stored of backup.receipts) if (stored.tool === "locations.confirm-office-address" || stored.tool === "locations.revoke-office-address") {
          const response = checked(OfficeAddressReceiptSchema, stored.response, "invalid-backup");
          const event = backup.officeDecisions.find(entry => entry.id === response.decisionId);
          if (!event || event.kind === "invalidate" || event.actorScope !== stored.actorScope || event.revision !== response.revision || event.locationId !== response.locationId
            || event.kind !== (stored.tool === "locations.confirm-office-address" ? "confirm" : "revoke") || !originIds.has(response.jobId)) throw new Error("invalid-office-receipt");
          const thenProjection = projectReconciliation(restoredBase, backup.mergeDecisions.filter(entry => entry.revision < event.revision));
          const thenAlias = thenProjection.aliases.find(alias => alias.jobId === response.jobId)?.canonicalJobId;
          if (!thenProjection.dataset.jobs.find(job => job.id === thenAlias)?.listingIds.includes(event.listingId)) throw new Error("invalid-office-receipt-job");
          if (event.kind === "confirm") {
            const expectedLocation = applyOfficeAddressConfirmation(event.sourceLocation, event);
            if (!same(expectedLocation, response.location) || response.activeDecisionId !== event.id) throw new Error("invalid-office-receipt-body");
          } else {
            const target = backup.officeDecisions.find(entry => entry.id === event.targetDecisionId);
            if (!target || target.kind !== "confirm") throw new Error("invalid-office-receipt-target");
            const receiptBase = historicalLocationBasis(event, event.sourceLocation);
            const expected = projectOfficeAddressConfirmations(receiptBase, backup.officeDecisions.filter(entry => entry.revision <= event.revision)).locations.find(location => location.id === response.locationId);
            if (!expected || !same(response.location, expected) || response.activeDecisionId !== expected.officeResolution?.decisionId) throw new Error("invalid-office-receipt-body");
          }
        }
      } catch { throw new RepositoryError("invalid-backup"); }
      const jobBodies = (jobs: readonly CanonicalJob[]) => jobs.map(({ revision: _revision, updatedAt: _updatedAt, ...job }) => job).sort((a, b) => compareIds(a.id, b.id));
      const listingOwners = (dataset: AtlasDataset) => dataset.listings.map((listing) => ({ id: listing.id, canonicalJobId: listing.canonicalJobId })).sort((a, b) => compareIds(a.id, b.id));
      if (!same(jobBodies(restoredProjection.dataset.jobs), jobBodies(backup.dataset.jobs)) || !same(listingOwners(restoredProjection.dataset), listingOwners(backup.dataset))) throw new RepositoryError("invalid-backup");
      const restoredVersions = new Map(backup.jobVersions.map((value) => [value.jobId, value.revision]));
      if (backup.schemaVersion >= 2 && (backup.jobVersions.length !== originIds.size
        || restoredProjection.aliases.some((alias) => lastAliases.get(alias.jobId)?.canonicalJobId !== alias.canonicalJobId)
        || backup.dataset.jobs.some((job) => (restoredVersions.get(job.id) ?? -1) < job.revision))) throw new RepositoryError("invalid-backup");
      const requestSignature = signature({ backup, expectedRevision: restoreOptions.expectedRevision });
      return transaction(() => {
        const cached = receipt<ImportReceipt>(restoreOptions.actorScope, "dataset.restore", restoreOptions.idempotencyKey, requestSignature, restoreOptions.ownerId);
        if (cached) return checked(ImportReceiptSchema, cached);
        const current = read();
        if (current.revision !== restoreOptions.expectedRevision) throw new RepositoryError("stale-version");
        const restoredRuns = backup.runs.map((run): SyncRun => run.status === "running" ? { ...run, status: "cancelled", finishedAt: now() } : run);
        const dataset = { ...backup.dataset, revision: Math.max(current.revision, backup.dataset.revision) + 1 };
        write(dataset, true);
        writeBaseJobs(baseJobs, true);
        writeBaseLocations(baseLocations, true);
        prep("DELETE FROM metadata WHERE key=?").run(AREA_CURSOR);
        db.exec("DELETE FROM enrichment_tasks;");
        for (const task of backup.enrichmentTasks) saveEnrichmentTask(task.state === "running" ? releaseEnrichment(task, "pending", now()) : task);
        db.exec("DROP TRIGGER location_decisions_no_update; DROP TRIGGER location_decisions_no_delete; DELETE FROM location_decisions;");
        for (const entry of backup.locationDecisions) prep("INSERT INTO location_decisions(id,revision,document,owner_id) VALUES (?,?,?,?)").run(entry.id, entry.revision, json(entry), ownerFor(entry.actorScope));
        db.exec(LOCATION_DECISION_TRIGGERS);
        db.exec("DROP TRIGGER office_decisions_no_update; DROP TRIGGER office_decisions_no_delete; DELETE FROM office_decisions;");
        for (const entry of backup.officeDecisions) prep("INSERT INTO office_decisions(id,revision,document,owner_id) VALUES (?,?,?,?)").run(entry.id, entry.revision, json(entry), ownerFor(entry.actorScope));
        db.exec(OFFICE_DECISION_TRIGGERS);
        db.exec("DROP TRIGGER merge_decisions_no_update; DROP TRIGGER merge_decisions_no_delete; DROP TRIGGER job_alias_history_no_update; DROP TRIGGER job_alias_history_no_delete; DELETE FROM merge_decisions; DELETE FROM job_alias_history; DELETE FROM job_aliases; DELETE FROM job_versions;");
        for (const entry of backup.mergeDecisions) prep("INSERT INTO merge_decisions(id,revision,document,owner_id) VALUES (?,?,?,?)").run(entry.id, entry.revision, json(entry), ownerFor(entry.actorScope));
        for (const event of backup.aliasHistory) prep("INSERT INTO job_alias_history(job_id,revision,document) VALUES (?,?,?)").run(event.jobId, event.revision, json(event));
        for (const value of backup.jobVersions) prep("INSERT INTO job_versions VALUES (?,?)").run(value.jobId, value.revision);
        for (const job of dataset.jobs) prep("INSERT INTO job_versions VALUES (?,?) ON CONFLICT(job_id) DO UPDATE SET revision=MAX(revision,excluded.revision)").run(job.id, job.revision);
        saveAliases(restoredProjection.aliases, dataset.revision, now());
        db.exec(RECONCILIATION_TRIGGERS);
        db.exec("DELETE FROM runs; DELETE FROM source_generations;");
        prep("DELETE FROM metadata WHERE key GLOB ?").run(`${SOURCE_CONTINUATION_PREFIX}*`);
        for (const run of restoredRuns) {
          saveRun(run);
          prep("INSERT INTO source_generations VALUES (?,?) ON CONFLICT(source_id) DO UPDATE SET generation=MAX(generation,excluded.generation)").run(run.sourceId, run.generation);
        }
        for (const lead of backup.leads) prep("INSERT INTO discovery_leads VALUES (?,?,?)").run(lead.id, lead.sourceId, json(lead));
        for (const stored of backup.receipts) {
          const old = prep("SELECT signature,response FROM receipts WHERE actor_scope=? AND tool=? AND idempotency_key=?").get(stored.actorScope, stored.tool, stored.idempotencyKey) as { signature: string; response: string } | undefined;
          if (old && (old.signature !== stored.signature || !same(JSON.parse(old.response), stored.response))) throw new RepositoryError("conflict");
          if (!old) prep("INSERT INTO receipts(actor_scope,tool,idempotency_key,signature,response,created_at,owner_id) VALUES (?,?,?,?,?,?,?)").run(stored.actorScope, stored.tool, stored.idempotencyKey, stored.signature, json(stored.response), stored.createdAt, ownerFor(stored.actorScope));
        }
        const result: ImportReceipt = { ok: true, revision: dataset.revision, jobIds: dataset.jobs.map((job) => job.id), snapshotIds: dataset.snapshots.map((snapshot) => snapshot.id), counts: { newJobs: dataset.jobs.length, updatedJobs: 0, unchangedJobs: 0, newListings: dataset.listings.length, newObservations: dataset.observations.length, newSnapshots: dataset.snapshots.length } };
        saveReceipt(restoreOptions.actorScope, "dataset.restore", restoreOptions.idempotencyKey, requestSignature, result, restoreOptions.ownerId);
        return result;
      });
    },
  };
}
