import { randomUUID } from "node:crypto";
import {
  AtlasDatasetObjectSchema, AtlasDatasetSchema, JobLocationSchema, SourceDefinitionSchema,
  compatibleSourceLocation, type AtlasDataset, type Company, type CanonicalJob, type JobLocation,
  type OfficeAddressDecision, type SourceListing,
} from "@better-me/opportunities";
import {
  DEFAULT_OWNER_ID, ImportReceiptSchema, SyncRunSchema, type ImportReceipt, type SyncRun,
} from "./repository-schema.js";
import { DATASET_TABLES as TABLES } from "./dataset-tables.js";
import type { RepositoryStore } from "./repository-store.js";
import type { RepositoryReceipts } from "./repository-receipts.js";
import {
  RepositoryError, checked, compareIds, emptyDataset, json, mergeCompany, mergeJob, mergeListing,
  ownerFor, same, signature, sourceIdOrId, validateOptions, verifyContentHashes, type ImportOptions,
} from "./repository-types.js";

export function createRepositoryIngest(store: RepositoryStore, receipts: RepositoryReceipts) {
  const { prep, transaction, now, hasOwnerId, read, projectionSlice, canonicalProjection, write, writeBaseJobs, writeBaseLocations, saveAliases } = store;
  const { receipt, saveReceipt, activeCompensationAudit, currentRun, sourceContinuationKey, updateSourceContinuation, saveRun, enqueueEnrichment } = receipts;

  function merged(current: AtlasDataset, incoming: AtlasDataset): AtlasDataset {
    const result = emptyDataset(current.revision);
    for (const table of TABLES) {
      const values = new Map<string, unknown>(current[table].map((value) => [sourceIdOrId(table, value), value]));
      for (const value of incoming[table]) {
        const id = sourceIdOrId(table, value); const old = values.get(id);
        if (!old || same(old, value)) { values.set(id, value); continue; }
        if (table === "observations" || table === "snapshots") throw new RepositoryError("conflict");
        if (table === "companies") values.set(id, mergeCompany(old as Company, value as Company));
        else if (table === "jobs") values.set(id, mergeJob(old as CanonicalJob, value as CanonicalJob));
        else if (table === "listings") values.set(id, mergeListing(old as SourceListing, value as SourceListing));
        else if (table === "sources") {
          if (!same(old, value)) throw new RepositoryError("conflict");
        } else if (table === "locations") {
          const before = old as JobLocation, after = value as JobLocation;
          const combined = JobLocationSchema.parse({ ...before, ...after, streetAddress: after.streetAddress ?? before.streetAddress, postalCode: after.postalCode ?? before.postalCode,
            evidence: [...before.evidence, ...after.evidence.filter(entry => !before.evidence.some(previous => same(entry, previous)))] });
          if (!compatibleSourceLocation(before, combined) || before.userResolution || before.officeResolution || after.userResolution || after.officeResolution) throw new RepositoryError("conflict");
          values.set(id, combined);
        } else if (table === "compensations") {
          const active = activeCompensationAudit(id);
          if (active && same(old, active.entry.compensation) && active.entry.previousCompensation && same(value, active.entry.previousCompensation)) {
            const referenced = current.jobs.some((job) => job.compensationIds.includes(id));
            values.set(id, referenced ? old : value);
          } else {
            throw new RepositoryError("conflict");
          }
        }
      }
      (result[table] as unknown[]) = [...values.values()].sort((a, b) => compareIds(sourceIdOrId(table, a), sourceIdOrId(table, b)));
    }
    const previouslyReferenced = new Set(current.jobs.flatMap((job) => job.compensationIds));
    const nowReferenced = new Set(result.jobs.flatMap((job) => job.compensationIds));
    result.compensations = result.compensations.map((comp) => {
      if (previouslyReferenced.has(comp.id) || !nowReferenced.has(comp.id)) return comp;
      const active = activeCompensationAudit(comp.id);
      if (active && same(comp, active.entry.compensation) && active.entry.previousCompensation) {
        return active.entry.previousCompensation;
      }
      return comp;
    });
    return checked(AtlasDatasetSchema, result);
  }

  function validateRunDelta(incoming: AtlasDataset, next: AtlasDataset, current: AtlasDataset, run: SyncRun) {
    const listings = new Map(next.listings.map((listing) => [listing.id, listing]));
    const belongs = (id: string) => listings.get(id)?.sourceId === run.sourceId;
    if (incoming.sources.some((source) => source.sourceId !== run.sourceId)
      || incoming.listings.some((listing) => !belongs(listing.id))
      || incoming.observations.some((observation) => !belongs(observation.listingId))
      || incoming.snapshots.some((snapshot) => !belongs(snapshot.listingId))
      || incoming.jobs.some((job) => !job.listingIds.some(belongs))) throw new RepositoryError("conflict");
    const allowedJobs = next.jobs.filter((job) => job.listingIds.some(belongs));
    const companyIds = new Set(allowedJobs.map((job) => job.companyId));
    const locationIds = new Set(allowedJobs.flatMap((job) => job.locationIds));
    const salaryIds = new Set(allowedJobs.flatMap((job) => job.compensationIds));
    if (incoming.companies.some((company) => !companyIds.has(company.id))
      || incoming.locations.some((location) => !locationIds.has(location.id))
      || incoming.compensations.some((salary) => !salaryIds.has(salary.id))) throw new RepositoryError("conflict");
    const oldCompanies = new Map(current.companies.map((company) => [company.id, company]));
    for (const company of incoming.companies) for (const override of company.manualOverrides) {
      const oldOverride = oldCompanies.get(company.id)?.manualOverrides.find((value) => value.id === override.id);
      if (!oldOverride || !same(oldOverride, override)) throw new RepositoryError("conflict");
    }
  }

  function counts(current: AtlasDataset, next: AtlasDataset, incoming: AtlasDataset): ImportReceipt["counts"] {
    const oldJobs = new Map(current.jobs.map((job) => [job.id, job]));
    const newJobs = new Map(next.jobs.map((job) => [job.id, job]));
    let added = 0, updated = 0, unchanged = 0;
    for (const job of incoming.jobs) {
      if (!oldJobs.has(job.id)) added++;
      else if (!same(oldJobs.get(job.id), newJobs.get(job.id))) updated++; else unchanged++;
    }
    const addedIds = (table: "listings" | "observations" | "snapshots") => { const oldIds = new Set(current[table].map((value) => value.id)); return incoming[table].filter((value) => !oldIds.has(value.id)).length; };
    return { newJobs: added, updatedJobs: updated, unchangedJobs: unchanged, newListings: addedIds("listings"), newObservations: addedIds("observations"), newSnapshots: addedIds("snapshots") };
  }

  return {
    async findImportReceipt(options: ImportOptions & { requestFingerprint: string }): Promise<ImportReceipt | undefined> {
      validateOptions(options);
      const requestSignature = signature({ requestFingerprint: options.requestFingerprint, expectedRevision: options.expectedRevision, runId: options.runId });
      return transaction(() => {
        const cached = receipt<ImportReceipt>(options.actorScope, "dataset.import", options.idempotencyKey, requestSignature, options.ownerId);
        return cached ? checked(ImportReceiptSchema, cached) : undefined;
      });
    },
    async importSnapshot(input: unknown, importOptions: ImportOptions): Promise<ImportReceipt> {
      validateOptions(importOptions);
      const incoming = checked(AtlasDatasetObjectSchema, input);
      if (incoming.locations.some(location => location.userResolution || location.officeResolution)) throw new RepositoryError("conflict");
      const requestSignature = signature({ ...(importOptions.requestFingerprint === undefined ? { input: incoming } : { requestFingerprint: importOptions.requestFingerprint }), expectedRevision: importOptions.expectedRevision, runId: importOptions.runId });
      return transaction(() => {
        const cached = receipt<ImportReceipt>(importOptions.actorScope, "dataset.import", importOptions.idempotencyKey, requestSignature, importOptions.ownerId);
        if (cached) return checked(ImportReceiptSchema, cached);
        const slice = projectionSlice.read({ incoming, ownerId: DEFAULT_OWNER_ID });
        const { current, base } = slice;
        if ((importOptions.expectedRevision !== undefined && current.revision !== importOptions.expectedRevision)
          || (importOptions.projectedRevision !== undefined && current.revision !== importOptions.projectedRevision)) throw new RepositoryError("stale-version");
        const run = importOptions.runId ? currentRun(importOptions.runId, importOptions.actorScope) : undefined;
        const nextBase = merged(base, incoming);
        if (run) validateRunDelta(incoming, nextBase, base, run);
        verifyContentHashes(nextBase);
        const priorOffice = slice.offices;
        const inactiveOffice = new Set(priorOffice.flatMap(entry => entry.kind === "revoke" ? [entry.targetDecisionId] : entry.kind === "invalidate" ? entry.targetDecisionIds : []));
        const sourceBasis = (dataset: AtlasDataset, decision: Extract<OfficeAddressDecision, { kind: "confirm" }>) => ({
          location: dataset.locations.find(value => value.id === decision.locationId),
          listingStillUsesLocation: Boolean(dataset.listings.find(value => value.id === decision.listingId)?.locationIds?.includes(decision.locationId)),
          jobStillUsesLocation: Boolean(dataset.jobs.find(value => value.id === decision.jobId)?.locationIds.includes(decision.locationId)),
          workMode: dataset.jobs.find(value => value.id === decision.jobId)?.workMode,
        });
        const invalidatedIds = priorOffice.filter((entry): entry is Extract<OfficeAddressDecision, { kind: "confirm" }> => entry.kind === "confirm" && !inactiveOffice.has(entry.id))
          .filter(entry => !same(sourceBasis(base, entry), sourceBasis(nextBase, entry))).map(entry => entry.id);
        const invalidation: OfficeAddressDecision | undefined = invalidatedIds.length ? { id: `office-invalidate_${randomUUID()}`, kind: "invalidate", actorScope: importOptions.actorScope,
          at: now(), revision: current.revision + 1, reason: "source-changed", targetDecisionIds: invalidatedIds } : undefined;
        if (invalidation) nextBase.revision = invalidation.revision;
        const projection = canonicalProjection(nextBase, current, slice.merges, now(), slice.locations, [...priorOffice, ...(invalidation ? [invalidation] : [])]);
        const next = projection.dataset;
        const changed = TABLES.some((table) => !same(base[table], nextBase[table])) || TABLES.some((table) => !same(current[table], next[table]));
        next.revision = current.revision + Number(changed);
        const targets = new Set(incoming.jobs.map((job) => projection.aliases.find((alias) => alias.jobId === job.id)!.canonicalJobId));
        const effectiveIncoming = { ...incoming, jobs: next.jobs.filter((job) => targets.has(job.id)) };
        const result: ImportReceipt = checked(ImportReceiptSchema, { ok: true, revision: next.revision, jobIds: effectiveIncoming.jobs.map((job) => job.id), snapshotIds: incoming.snapshots.map((snapshot) => snapshot.id), counts: counts(current, next, effectiveIncoming),
          ...(importOptions.conflicts ? { conflicts: importOptions.conflicts } : {}),
          ...(importOptions.skippedStaleCards ? { skippedStaleCards: importOptions.skippedStaleCards } : {}) });
        if (changed) {
          if (invalidation) prep("INSERT INTO office_decisions(id,revision,document,owner_id) VALUES (?,?,?,?)").run(invalidation.id, invalidation.revision, json(invalidation), ownerFor(importOptions.actorScope, importOptions.ownerId));
          const jobIds = new Set(incoming.jobs.map(job => job.id)), locationIds = new Set(incoming.locations.map(location => location.id));
          writeBaseJobs(nextBase.jobs.filter(job => jobIds.has(job.id)), false, next.revision);
          writeBaseLocations(nextBase.locations.filter(location => locationIds.has(location.id)));
          write(next, false, new Set(current.jobs.map(job => job.id))); saveAliases(projection.aliases, next.revision, now(), undefined, true);
          enqueueEnrichment(base, nextBase, importOptions.actorScope, importOptions.ownerId);
        }
        if (run && importOptions.sourceContinuation) updateSourceContinuation(run, importOptions.sourceContinuation);
        saveReceipt(importOptions.actorScope, "dataset.import", importOptions.idempotencyKey, requestSignature, result, importOptions.ownerId);
        return result;
      });
    },
    async registerSource(input: unknown, registerOptions: Omit<ImportOptions, "runId">): Promise<ImportReceipt> {
      validateOptions(registerOptions);
      const source = checked(SourceDefinitionSchema, input);
      const requestSignature = signature({ source, expectedRevision: registerOptions.expectedRevision });
      return transaction(() => {
        const cached = receipt<ImportReceipt>(registerOptions.actorScope, "sources.register", registerOptions.idempotencyKey, requestSignature, registerOptions.ownerId);
        if (cached) return checked(ImportReceiptSchema, cached);
        const current = read();
        if (registerOptions.expectedRevision !== undefined && current.revision !== registerOptions.expectedRevision) throw new RepositoryError("stale-version");
        const old = current.sources.find((value) => value.sourceId === source.sourceId);
        const changed = !old || !same(old, source);
        if (old && changed && registerOptions.expectedRevision === undefined) throw new RepositoryError("stale-version");
        if (changed) {
          current.sources = [...current.sources.filter((value) => value.sourceId !== source.sourceId), source].sort((a, b) => compareIds(a.sourceId, b.sourceId));
          current.revision++;
          write(checked(AtlasDatasetSchema, current));
          prep("DELETE FROM metadata WHERE key=?").run(sourceContinuationKey(source.sourceId));
          const expectedOwner = ownerFor(registerOptions.actorScope, registerOptions.ownerId);
          const active = (hasOwnerId.get("runs")
            ? prep("SELECT document FROM runs WHERE source_id=? AND owner_id=? AND status='running'").all(source.sourceId, expectedOwner)
            : prep("SELECT document FROM runs WHERE source_id=? AND status='running'").all(source.sourceId)) as Array<{ document: string }>;
          for (const row of active) {
            const parsed = checked(SyncRunSchema, JSON.parse(row.document));
            if (!hasOwnerId.get("runs") && ownerFor(parsed.actorScope) !== expectedOwner) continue;
            saveRun({ ...parsed, status: "superseded", finishedAt: now(), summary: { partial: true, errorCode: "source-config-changed" } }, registerOptions.ownerId);
          }
        }
        const result: ImportReceipt = { ok: true, revision: current.revision, jobIds: [], snapshotIds: [], counts: { newJobs: 0, updatedJobs: 0, unchangedJobs: 0, newListings: 0, newObservations: 0, newSnapshots: 0 } };
        saveReceipt(registerOptions.actorScope, "sources.register", registerOptions.idempotencyKey, requestSignature, result, registerOptions.ownerId);
        return result;
      });
    },
  };
}
