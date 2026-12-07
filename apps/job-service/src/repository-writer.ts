import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  normalizeSearchText, OfficeAddressDecisionSchema,
  type AtlasDataset, type CanonicalJob, type Company, type JobLocation, type SourceListing,
} from "@better-me/opportunities";
import { APPEND_ONLY_TRIGGERS } from "./repository-schema.js";
import { DATASET_TABLES as TABLES, DATASET_ENTITY_LIMITS } from "./dataset-tables.js";
import {
  LEGACY_INFERRED_OFFICE_REASON_PREFIX, RepositoryError,
  checked, extractCjkTokens, json, same, sourceIdOrId,
} from "./repository-types.js";

type DatasetSyncHandle = {
  changed(table: typeof TABLES[number], id: string, revision: number, deleted?: boolean): void;
  finish(revision: number, reset?: boolean): void;
};

export function createDatasetWriter(
  db: DatabaseSync,
  prep: (sql: string) => StatementSync,
  datasetSync: DatasetSyncHandle,
) {
  function markPublicOfficeEvidence(location: JobLocation | undefined, atRevision: number) {
    const id = location?.officeResolution?.decisionId;
    if (!id) return;
    const row = prep("SELECT document FROM office_decisions WHERE id=?").get(id) as { document: string } | undefined;
    if (!row) return;
    const entry = checked(OfficeAddressDecisionSchema, JSON.parse(row.document));
    if (entry.kind !== "confirm" || !entry.reason.startsWith(LEGACY_INFERRED_OFFICE_REASON_PREFIX) || entry.locationId !== location!.id) return;
    for (const evidence of entry.sourceLocation.evidence) datasetSync.changed("observations", evidence.observationId, atRevision);
  }

  return function write(dataset: AtlasDataset, replace = false, scope?: ReadonlySet<string>) {
    if (replace) {
      db.exec("DROP TRIGGER observations_no_update; DROP TRIGGER observations_no_delete; DROP TRIGGER snapshots_no_update; DROP TRIGGER snapshots_no_delete;");
      db.exec("DELETE FROM job_locations; DELETE FROM job_compensations; DELETE FROM job_listings; DELETE FROM listing_observations; DELETE FROM location_rtree; DELETE FROM location_rtree_ids; DELETE FROM jobs_fts; DELETE FROM discovery_leads;");
      for (const table of [...TABLES].reverse()) db.exec(`DELETE FROM ${table}`);
    }
    const changedJobs = new Set<string>();
    const changedCompanyNames = new Set<string>();
    const changedListingObservations = new Set<string>();
    const changedCoordinates = new Set<string>();
    let upsertJob: StatementSync | undefined;
    let upsertLocation: StatementSync | undefined;
    let upsertListing: StatementSync | undefined;
    let insertObservation: StatementSync | undefined;
    let insertSnapshot: StatementSync | undefined;
    for (const table of TABLES) {
      const rows = dataset[table];
      if (!rows.length) continue;
      const selectTable = prep(`SELECT document FROM ${table} WHERE id=?`);
      let upsertGeneric: StatementSync | undefined;
      for (const value of rows) {
        const id = sourceIdOrId(table, value); const document = json(value);
        const existing = selectTable.get(id) as { document: string } | undefined;
        if (existing?.document === document) continue;
        if ((table === "observations" || table === "snapshots") && existing) throw new RepositoryError("conflict");
        if (table === "jobs") {
          const job = value as CanonicalJob;
          changedJobs.add(id);
          (upsertJob ??= prep("INSERT INTO jobs(id,company_id,document) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET company_id=excluded.company_id,document=excluded.document")).run(id, job.companyId, document);
        } else if (table === "locations") {
          const location = value as AtlasDataset["locations"][number];
          const previous = existing ? JSON.parse(existing.document) as JobLocation : undefined;
          if (!replace) { markPublicOfficeEvidence(previous, dataset.revision); markPublicOfficeEvidence(location, dataset.revision); }
          if (!same(previous?.coordinates, location.coordinates)) changedCoordinates.add(id);
          (upsertLocation ??= prep("INSERT INTO locations(id,latitude,longitude,document) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude,document=excluded.document")).run(id, location.coordinates?.latitude ?? null, location.coordinates?.longitude ?? null, document);
        } else if (table === "listings") {
          const listing = value as SourceListing;
          const previous = existing ? JSON.parse(existing.document) as SourceListing : undefined;
          if (!previous || !same(previous.observationIds, listing.observationIds)) changedListingObservations.add(id);
          (upsertListing ??= prep("INSERT INTO listings(id,source_id,job_id,document) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET source_id=excluded.source_id,job_id=excluded.job_id,document=excluded.document")).run(id, listing.sourceId, listing.canonicalJobId ?? null, document);
        } else if (table === "observations") {
          const observation = value as AtlasDataset["observations"][number];
          (insertObservation ??= prep("INSERT INTO observations(id,listing_id,document) VALUES (?,?,?)")).run(id, observation.listingId, document);
        } else if (table === "snapshots") {
          const snapshot = value as AtlasDataset["snapshots"][number];
          (insertSnapshot ??= prep("INSERT INTO snapshots(id,listing_id,observation_id,document) VALUES (?,?,?,?)")).run(id, snapshot.listingId, snapshot.observationId, document);
        } else {
          if (table === "companies") {
            const previous = existing ? JSON.parse(existing.document) as Company : undefined;
            if (!previous || !same(previous.names, (value as Company).names)) changedCompanyNames.add(id);
          }
          (upsertGeneric ??= prep(`INSERT INTO ${table}(id,document) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document`)).run(id, document);
        }
        if (!replace) datasetSync.changed(table, id, dataset.revision);
      }
    }
    const activeJobIds = new Set(dataset.jobs.map((job) => job.id));
    const removedJobIds = scope ? [...scope].filter(id => !activeJobIds.has(id))
      : (prep("SELECT id FROM jobs").all() as Array<{ id: string }>).filter(row => !activeJobIds.has(row.id)).map(row => row.id);
    if (changedJobs.size || removedJobIds.length) {
      const deleteJobLocations = prep("DELETE FROM job_locations WHERE job_id=?");
      const deleteJobCompensations = prep("DELETE FROM job_compensations WHERE job_id=?");
      const deleteJobListings = prep("DELETE FROM job_listings WHERE job_id=?");
      for (const id of [...changedJobs, ...removedJobIds]) {
        deleteJobLocations.run(id);
        deleteJobCompensations.run(id);
        deleteJobListings.run(id);
      }
    }
    const reindexedJobs = new Set([...changedJobs, ...removedJobIds]);
    for (const job of dataset.jobs) if (changedCompanyNames.has(job.companyId)) reindexedJobs.add(job.id);
    if (reindexedJobs.size) {
      const deleteJobsFts = prep("DELETE FROM jobs_fts WHERE job_id=?");
      for (const id of reindexedJobs) deleteJobsFts.run(id);
    }
    if (removedJobIds.length) {
      const deleteJob = prep("DELETE FROM jobs WHERE id=?");
      for (const id of removedJobIds) {
        deleteJob.run(id);
        if (!replace) datasetSync.changed("jobs", id, dataset.revision, true);
      }
    }
    if (changedJobs.size || reindexedJobs.size) {
      const companyById = new Map(dataset.companies.map((company) => [company.id, company]));
      let upsertJobVersion: StatementSync | undefined;
      let insertJobLocation: StatementSync | undefined;
      let insertJobCompensation: StatementSync | undefined;
      let insertJobListing: StatementSync | undefined;
      let insertJobFts: StatementSync | undefined;
      for (const job of dataset.jobs) {
        if (changedJobs.has(job.id)) {
          (upsertJobVersion ??= prep("INSERT INTO job_versions VALUES (?,?) ON CONFLICT(job_id) DO UPDATE SET revision=MAX(revision,excluded.revision)")).run(job.id, job.revision);
          if (job.locationIds.length) {
            const stmt = (insertJobLocation ??= prep("INSERT INTO job_locations VALUES (?,?)"));
            for (const id of job.locationIds) stmt.run(job.id, id);
          }
          if (job.compensationIds.length) {
            const stmt = (insertJobCompensation ??= prep("INSERT INTO job_compensations VALUES (?,?)"));
            for (const id of job.compensationIds) stmt.run(job.id, id);
          }
          if (job.listingIds.length) {
            const stmt = (insertJobListing ??= prep("INSERT INTO job_listings VALUES (?,?)"));
            for (const id of job.listingIds) stmt.run(job.id, id);
          }
        }
        if (!reindexedJobs.has(job.id)) continue;
        const company = companyById.get(job.companyId)!.names.join(" ");
        const cjk = extractCjkTokens([job.title.value, company, job.description].join(" "));
        (insertJobFts ??= prep("INSERT INTO jobs_fts(job_id,title,company,description,cjk) VALUES (?,?,?,?,?)")).run(job.id, normalizeSearchText(job.title.value), normalizeSearchText(company), normalizeSearchText(job.description), cjk.join(" "));
      }
    }
    if (changedListingObservations.size) {
      const deleteListingObs = prep("DELETE FROM listing_observations WHERE listing_id=?");
      const insertListingObs = prep("INSERT INTO listing_observations VALUES (?,?)");
      for (const listing of dataset.listings) if (changedListingObservations.has(listing.id)) {
        deleteListingObs.run(listing.id);
        for (const observationId of listing.observationIds) insertListingObs.run(listing.id, observationId);
      }
    }
    if (changedCoordinates.size) {
      const selectRtreeId = prep("SELECT rid FROM location_rtree_ids WHERE location_id=?");
      let deleteRtree: StatementSync | undefined;
      let insertRtreeId: StatementSync | undefined;
      let upsertRtree: StatementSync | undefined;
      for (const location of dataset.locations) if (changedCoordinates.has(location.id)) {
        const existing = selectRtreeId.get(location.id) as { rid: number } | undefined;
        if (!location.coordinates) {
          if (existing) (deleteRtree ??= prep("DELETE FROM location_rtree WHERE rid=?")).run(existing.rid);
          continue;
        }
        const rid = existing?.rid ?? (insertRtreeId ??= prep("INSERT INTO location_rtree_ids(location_id) VALUES (?)")).run(location.id).lastInsertRowid;
        (upsertRtree ??= prep("INSERT OR REPLACE INTO location_rtree VALUES (?,?,?,?,?)")).run(rid, location.coordinates.longitude, location.coordinates.longitude, location.coordinates.latitude, location.coordinates.latitude);
      }
    }
    if (scope) {
      for (const table of TABLES) if ((prep(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count > DATASET_ENTITY_LIMITS[table]) throw new RepositoryError("invalid-data");
    }
    prep("UPDATE metadata SET value=? WHERE key='revision'").run(String(dataset.revision));
    datasetSync.finish(dataset.revision, replace);
    if (replace) db.exec(APPEND_ONLY_TRIGGERS);
  };
}
