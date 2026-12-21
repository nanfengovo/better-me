import { DATASET_TABLES as TABLES } from "./dataset-tables.js";
import { openAndMigrateRepositoryDatabase } from "./repository-migrations.js";
import { createOfficialDiscoveryStore } from "./official-discovery-store.js";
import { createAreaBackfill } from "./historical-areas.js";
import { createRepositoryStore } from "./repository-store.js";
import { createRepositoryReceipts } from "./repository-receipts.js";
import { createRepositoryIngest } from "./repository-ingest.js";
import { createRepositoryDecisions } from "./repository-decisions.js";
import { createRepositoryAudits } from "./repository-audits.js";
import { createRepositoryBackup } from "./repository-backup.js";
import { RepositoryError, type OwnerFilterOptions } from "./repository-types.js";

export type {
  BackgroundEnrichmentOptions,
  BackgroundEnrichmentStatus,
  BackgroundEnrichmentBatchResult,
} from "./background-enrichment.js";
export {
  RepositoryError,
  type RepositoryErrorCode,
  type OwnerFilterOptions,
  type ImportOptions,
  type StartRunOptions,
  type FindRunByRequestOptions,
  type ReconciliationWriteOptions,
  type CandidateQuery,
  type CandidateResult,
} from "./repository-types.js";

/** Open only a caller-selected path. The repository never discovers user profiles or browser data. */
export function openJobRepository(path: string, options: { now?: () => string; readOnly?: boolean; hostedSourceIds?: readonly string[] } = {}) {
  const { db, hasOwnerId } = openAndMigrateRepositoryDatabase(path, options);
  try {
    if (!options.readOnly) db.exec("PRAGMA journal_mode=WAL; PRAGMA journal_size_limit=4194304; PRAGMA synchronous=NORMAL;");
    db.exec("PRAGMA temp_store=MEMORY; PRAGMA cache_size=-64000; PRAGMA mmap_size=268435456;");
    // Opening a file with a matching user_version is not sufficient proof of this schema.
    db.prepare("SELECT value FROM metadata WHERE key='revision'").get();
    for (const table of TABLES) db.prepare(`SELECT id,document FROM ${table} LIMIT 0`).all();
    db.prepare("SELECT id,document FROM base_jobs LIMIT 0").all();
    db.prepare("SELECT id,revision,document FROM merge_decisions LIMIT 0").all();
    db.prepare("SELECT id,document FROM base_locations LIMIT 0").all();
    db.prepare("SELECT id,revision,document FROM location_decisions LIMIT 0").all();
    db.prepare("SELECT id,revision,document FROM office_decisions LIMIT 0").all();
    db.prepare("SELECT id,actor_scope,kind,job_id,state,next_retry_at,document FROM enrichment_tasks LIMIT 0").all();
    db.prepare("SELECT table_name,entity_id,revision,deleted FROM dataset_changes LIMIT 0").all();
    db.prepare("SELECT job_id,kind,entity_id FROM base_job_dependencies LIMIT 0").all();
    for (const key of ["sync_epoch", "sync_floor"]) if (!db.prepare("SELECT value FROM metadata WHERE key=?").get(key)) throw new RepositoryError("storage-error");
    if (!options.readOnly) {
      const pageCount = Number((db.prepare("PRAGMA page_count").get() as { page_count?: number } | undefined)?.page_count ?? 0);
      if (pageCount <= 8192) {
        const check = db.prepare("PRAGMA quick_check(1)").get() as Record<string, unknown>;
        if (Object.values(check)[0] !== "ok") throw new RepositoryError("storage-error");
      }
    }
  } catch (error) {
    db.close();
    throw error instanceof RepositoryError ? error : new RepositoryError("storage-error");
  }
  const store = createRepositoryStore(db, path, hasOwnerId, options);
  const receipts = createRepositoryReceipts(store);
  const ingest = createRepositoryIngest(store, receipts);
  const decisions = createRepositoryDecisions(store, receipts);
  const audits = createRepositoryAudits(store, receipts);
  const backup = createRepositoryBackup(store, receipts);

  // Gate operational discovery (including background watches), not attribution on historical jobs.
  const permittedSources = options.hostedSourceIds && new Set(options.hostedSourceIds);
  const repo = {
    officialDiscovery: createOfficialDiscoveryStore(db, Boolean(options.readOnly)),
    backfillAreas: createAreaBackfill(store),
    listActiveEnrichmentScopes: receipts.listActiveEnrichmentScopes,
    getEnrichmentStatus: receipts.getEnrichmentStatus,
    processEnrichmentBatch: receipts.processEnrichmentBatch,
    readSourceDefinitions: permittedSources
      ? async () => (await store.readSourceDefinitions()).filter(source => permittedSources.has(source.sourceId))
      : store.readSourceDefinitions,
    readSnapshot: store.readSnapshot,
    async readJobDetail(this: { readSnapshot?: unknown; resolveJobId?: unknown }, jobId: string, filter?: OwnerFilterOptions) {
      if (this !== repo || this.readSnapshot !== repo.readSnapshot || this.resolveJobId !== repo.resolveJobId) {
        return "fallback" as const;
      }
      return store.readJobDetailDirect(jobId, filter);
    },
    syncSnapshot: store.syncSnapshot,
    captureBrowseSnapshot: store.captureBrowseSnapshot,
    readBaselinePage: store.readBaselinePage,
    closeBaselineSession: store.closeBaselineSession,
    readProjectionSnapshot: store.readProjectionSnapshot,
    readOfficeAddressTarget: decisions.readOfficeAddressTarget,
    previewOfficeConfirmation: decisions.previewOfficeConfirmation,
    findOfficeAddressReceipt: decisions.findOfficeAddressReceipt,
    confirmOfficeAddress: decisions.confirmOfficeAddress,
    revokeOfficeAddress: decisions.revokeOfficeAddress,
    previewCompanyControllerOverride: audits.previewCompanyControllerOverride,
    confirmCompanyControllerOverride: audits.confirmCompanyControllerOverride,
    revokeCompanyControllerOverride: audits.revokeCompanyControllerOverride,
    previewCompensationAudit: audits.previewCompensationAudit,
    confirmCompensationAudit: audits.confirmCompensationAudit,
    revokeCompensationAudit: audits.revokeCompensationAudit,
    previewLocationConfirmation: decisions.previewLocationConfirmation,
    confirmLocation: decisions.confirmLocation,
    revokeLocationConfirmation: decisions.revokeLocationConfirmation,
    findImportReceipt: ingest.findImportReceipt,
    importSnapshot: ingest.importSnapshot,
    listMergeCandidates: decisions.listMergeCandidates,
    listMergeDecisions: decisions.listMergeDecisions,
    listLocationDecisions: decisions.listLocationDecisions,
    listOfficeDecisions: decisions.listOfficeDecisions,
    readReconciliationState: decisions.readReconciliationState,
    findReconciliationReceipt: decisions.findReconciliationReceipt,
    resolveJobId: decisions.resolveJobId,
    readReconciliationConflicts: decisions.readReconciliationConflicts,
    mergeJobs: decisions.mergeJobs,
    rejectMerge: decisions.rejectMerge,
    revokeMerge: decisions.revokeMerge,
    registerSource: ingest.registerSource,
    startRun: receipts.startRun,
    findRunByRequest: receipts.findRunByRequest,
    getRun: receipts.getRun,
    listRuns: receipts.listRuns,
    assertRunCurrent: receipts.assertRunCurrent,
    readSourceContinuation: receipts.readSourceContinuation,
    resetSourceContinuation: receipts.resetSourceContinuation,
    recoverInterruptedRuns: receipts.recoverInterruptedRuns,
    cancelRun: receipts.cancelRun,
    finishRun: receipts.finishRun,
    saveDiscoveryLeads: receipts.saveDiscoveryLeads,
    listDiscoveryLeads: receipts.listDiscoveryLeads,
    backup: backup.backup,
    restore: backup.restore,
    close: store.close,
  };
  return repo;
}

export type JobRepository = ReturnType<typeof openJobRepository>;
