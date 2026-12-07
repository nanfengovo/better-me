import { randomUUID } from "node:crypto";
import {
  CompanySchema, CompensationAuditReceiptSchema, JobLocationSchema, SourceDefinitionSchema,
  type AtlasDataset, type CompanyControllerOverrideReceipt, type CompensationAuditReceipt,
  type LocationConfirmationReceipt, type OfficeAddressReceipt, type ReconciliationReceipt,
} from "@better-me/opportunities";
import {
  ActorScopeSchema, DEFAULT_OWNER_ID, DiscoveryLeadReceiptSchema, DiscoveryLeadSchema,
  IdempotencyKeySchema, OwnerIdSchema, PublicRunSummarySchema, RequestFingerprintSchema,
  RunScopeSchema, SyncRunSchema,
  type DiscoveryLead, type DiscoveryLeadReceipt, type ImportReceipt, type PublicRunSummary, type SyncRun,
} from "./repository-schema.js";
import { listSourceNormalizationAreas } from "./location-catalog.js";
import {
  BackgroundEnrichmentTaskSchema, ENRICHMENT_MAX_ATTEMPTS, applyBackgroundEnrichment,
  backgroundEnrichmentSource, createBackgroundEnrichmentIndex, planBackgroundEnrichment,
  type BackgroundEnrichmentBatchResult, type BackgroundEnrichmentOptions,
  type BackgroundEnrichmentStatus, type BackgroundEnrichmentTask,
} from "./background-enrichment.js";
import { DATASET_TABLES as TABLES } from "./dataset-tables.js";
import type { RepositoryStore } from "./repository-store.js";
import {
  MAX_SOURCE_CONTINUATIONS, RepositoryError, SOURCE_CONTINUATION_PREFIX,
  checked, json, ownerFor, same, signature, validateOptions,
  type FindRunByRequestOptions, type ImportOptions, type OwnerFilterOptions,
  type SourceContinuation, type StartRunOptions,
} from "./repository-types.js";

export type ReceiptPayload =
  | ImportReceipt
  | SyncRun
  | DiscoveryLeadReceipt
  | ReconciliationReceipt
  | LocationConfirmationReceipt
  | OfficeAddressReceipt
  | CompanyControllerOverrideReceipt
  | CompensationAuditReceipt;

export function createRepositoryReceipts(store: RepositoryStore) {
  const { prep, ensureOpen, transaction, revision, now, hasOwnerId, datasetSync, projectionSlice, canonicalProjection, write, writeBaseLocations, saveAliases } = store;

  function receipt<T>(actorScope: string, tool: string, idempotencyKey: string, expectedSignature: string, explicitOwnerId?: string): T | undefined {
    const row = (hasOwnerId.get("receipts")
      ? prep("SELECT signature,response,owner_id FROM receipts WHERE actor_scope=? AND tool=? AND idempotency_key=?").get(actorScope, tool, idempotencyKey)
      : prep("SELECT signature,response FROM receipts WHERE actor_scope=? AND tool=? AND idempotency_key=?").get(actorScope, tool, idempotencyKey)) as { signature: string; response: string; owner_id?: string } | undefined;
    if (!row) return undefined;
    if (hasOwnerId.get("receipts") && (row.owner_id ?? DEFAULT_OWNER_ID) !== ownerFor(actorScope, explicitOwnerId)) {
      throw new RepositoryError("not-authorized");
    }
    if (row.signature !== expectedSignature) throw new RepositoryError("idempotency-conflict");
    return JSON.parse(row.response) as T;
  }

  function saveReceipt(
    actorScope: string,
    tool: string,
    idempotencyKey: string,
    requestSignature: string,
    result: ReceiptPayload,
    explicitOwnerId?: string,
  ) {
    prep("INSERT INTO receipts(actor_scope,tool,idempotency_key,signature,response,created_at,owner_id) VALUES (?,?,?,?,?,?,?)")
      .run(actorScope, tool, idempotencyKey, requestSignature, json(result), now(), ownerFor(actorScope, explicitOwnerId));
  }

  function activeCompensationAudit(compensationId: string): { actorScope: string; entry: CompensationAuditReceipt } | undefined {
    const rows = prep(`SELECT actor_scope,tool,response FROM receipts
      WHERE json_extract(response,'$.compensation.id')=? AND tool IN ('compensations.confirm-audit','compensations.revoke-audit')
      ORDER BY json_extract(response,'$.revision') DESC`).all(compensationId) as { actor_scope: string; tool: string; response: string }[];
    const revoked = new Set<string>();
    for (const row of rows) {
      const audit = checked(CompensationAuditReceiptSchema, JSON.parse(row.response));
      if (row.tool === "compensations.revoke-audit") { revoked.add(audit.decisionId); continue; }
      if (revoked.has(audit.decisionId)) continue;
      return { actorScope: row.actor_scope, entry: audit };
    }
    return undefined;
  }

  function runById(runId: string, filter?: OwnerFilterOptions): SyncRun | undefined {
    ensureOpen();
    const row = (hasOwnerId.get("runs")
      ? prep("SELECT document,owner_id FROM runs WHERE id=?").get(runId)
      : prep("SELECT document FROM runs WHERE id=?").get(runId)) as { document: string; owner_id?: string } | undefined;
    if (!row) return undefined;
    const run = checked(SyncRunSchema, JSON.parse(row.document));
    if (filter && (filter.ownerId !== undefined || filter.actorScope !== undefined)) {
      const expectedOwner = ownerFor(filter.actorScope, filter.ownerId);
      const actualOwner = hasOwnerId.get("runs") ? (row.owner_id ?? DEFAULT_OWNER_ID) : ownerFor(run.actorScope);
      if (actualOwner !== expectedOwner) throw new RepositoryError("not-authorized");
    }
    return run;
  }

  function currentRun(runId: string, actorScope?: string): SyncRun {
    const run = runById(runId);
    if (!run) throw new RepositoryError("not-found");
    if (actorScope !== undefined && actorScope !== run.actorScope) throw new RepositoryError("not-authorized");
    if (run.status === "cancelled") throw new RepositoryError("cancelled");
    const generation = hasOwnerId.get("runs")
      ? (() => {
          const ownerRow = prep("SELECT owner_id FROM runs WHERE id=?").get(runId) as { owner_id: string } | undefined;
          const runOwner = ownerRow?.owner_id ?? ownerFor(run.actorScope);
          const row = prep("SELECT MAX(generation) AS generation FROM runs WHERE source_id=? AND owner_id=?").get(run.sourceId, runOwner) as { generation: number | null } | undefined;
          return row?.generation ?? undefined;
        })()
      : (prep("SELECT generation FROM source_generations WHERE source_id=?").get(run.sourceId) as { generation: number } | undefined)?.generation;
    if (run.status !== "running" || !generation || generation !== run.generation) throw new RepositoryError("stale-version");
    return run;
  }

  function sourceContinuationKey(sourceId: string): string {
    return SOURCE_CONTINUATION_PREFIX + sourceId;
  }
  function readSourceContinuations(sourceId: string): Record<string, string> {
    const row = prep("SELECT value FROM metadata WHERE key=?").get(sourceContinuationKey(sourceId)) as { value: string } | undefined;
    return row ? JSON.parse(row.value) as Record<string, string> : {};
  }
  function updateSourceContinuation(run: SyncRun, change: SourceContinuation) {
    const entries = readSourceContinuations(run.sourceId);
    const key = signature([run.actorScope, change.scopeFingerprint]);
    if (entries[key] === change.cursor) return;
    delete entries[key];
    const metadataKey = sourceContinuationKey(run.sourceId);
    const retained = Object.entries(entries).slice(change.cursor ? -(MAX_SOURCE_CONTINUATIONS - 1) : -MAX_SOURCE_CONTINUATIONS);
    if (change.cursor) retained.push([key, change.cursor]);
    if (retained.length) prep("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(metadataKey, JSON.stringify(Object.fromEntries(retained)));
    else prep("DELETE FROM metadata WHERE key=?").run(metadataKey);
  }
  function saveRun(run: SyncRun, explicitOwnerId?: string) {
    const clean = checked(SyncRunSchema, run);
    const ownerId = ownerFor(clean.actorScope, explicitOwnerId);
    prep("INSERT INTO runs(id,source_id,generation,status,document,owner_id) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,document=excluded.document")
      .run(clean.runId, clean.sourceId, clean.generation, clean.status, json(clean), ownerId);
  }

  function saveEnrichmentTask(task: BackgroundEnrichmentTask, explicitOwnerId?: string) {
    const value = checked(BackgroundEnrichmentTaskSchema, task);
    const ownerId = ownerFor(value.actorScope, explicitOwnerId);
    prep("INSERT INTO enrichment_tasks(id,actor_scope,kind,job_id,state,next_retry_at,document,owner_id) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,next_retry_at=excluded.next_retry_at,document=excluded.document,owner_id=excluded.owner_id")
      .run(value.id, value.actorScope, value.kind, value.jobId, value.state, value.nextRetryAt ?? null, json(value), ownerId);
  }
  function enrichmentTasks(actorScope?: string): BackgroundEnrichmentTask[] {
    const rows = actorScope === undefined ? prep("SELECT document FROM enrichment_tasks ORDER BY id").all()
      : prep("SELECT document FROM enrichment_tasks WHERE actor_scope=? ORDER BY id").all(actorScope);
    return (rows as { document: string }[]).map(row => checked(BackgroundEnrichmentTaskSchema, JSON.parse(row.document)));
  }
  function enrichmentStatus(actorScope: string): BackgroundEnrichmentStatus {
    const result: BackgroundEnrichmentStatus = { revision: revision(), pending: 0, running: 0, completed: 0, failed: 0 };
    const rows = prep("SELECT state,COUNT(*) AS count,MIN(next_retry_at) AS next FROM enrichment_tasks WHERE actor_scope=? GROUP BY state").all(actorScope) as { state: BackgroundEnrichmentTask["state"]; count: number; next: string | null }[];
    for (const row of rows) {
      result[row.state] = row.count;
      if (row.next && (!result.nextRetryAt || row.next < result.nextRetryAt)) result.nextRetryAt = row.next;
    }
    return result;
  }
  function enqueueEnrichment(before: AtlasDataset, after: AtlasDataset, actorScope: string, explicitOwnerId?: string) {
    const changedIds = (table: "jobs" | "locations" | "companies" | "listings") => {
      if (!before[table].length) return new Set(after[table].map(value => value.id));
      const old = new Map(before[table].map(value => [value.id, value]));
      const changed = new Set<string>();
      for (const value of after[table]) {
        const prev = old.get(value.id);
        if (!prev || !same(prev, value)) changed.add(value.id);
      }
      return changed;
    };
    const jobs = changedIds("jobs"), locations = changedIds("locations"), companies = changedIds("companies"), listings = changedIds("listings");
    if (!jobs.size && !locations.size && !companies.size && !listings.size) return;
    const enrichmentIndex = createBackgroundEnrichmentIndex(after);
    const selectTask = prep("SELECT document FROM enrichment_tasks WHERE id=?");
    const timestamp = now();
    for (const job of after.jobs) {
      if (!jobs.has(job.id) && !companies.has(job.companyId) && !job.locationIds.some(id => locations.has(id)) && !job.listingIds.some(id => listings.has(id))) continue;
      const id = `enrichment_${signature({ actorScope, kind: "source-metadata-v1", jobId: job.id })}`;
      const sourceFingerprint = signature(backgroundEnrichmentSource(after, job.id, enrichmentIndex));
      const row = selectTask.get(id) as { document: string } | undefined;
      const previous = row && checked(BackgroundEnrichmentTaskSchema, JSON.parse(row.document));
      if (previous?.sourceFingerprint === sourceFingerprint) continue;
      saveEnrichmentTask({ id, kind: "source-metadata-v1", jobId: job.id, actorScope, sourceFingerprint, state: "pending", attempts: 0, createdAt: previous?.createdAt ?? timestamp, updatedAt: timestamp }, explicitOwnerId);
    }
  }
  function releaseEnrichment(task: BackgroundEnrichmentTask, state: "pending" | "failed", at: string): BackgroundEnrichmentTask {
    const { leaseId: _lease, leaseExpiresAt: _expiry, nextRetryAt: _retry, result: _result, errorCode: _error, ...value } = task;
    const exhausted = task.attempts >= ENRICHMENT_MAX_ATTEMPTS;
    return { ...value, state: exhausted ? "failed" : state, updatedAt: at,
      ...(exhausted ? { errorCode: "attempts-exhausted" as const } : state === "failed" ? { errorCode: "planning-failed" as const, nextRetryAt: new Date(Date.parse(at) + 1000 * 2 ** task.attempts).toISOString() } : {}) };
  }

  return {
    receipt, saveReceipt, activeCompensationAudit, runById, currentRun, sourceContinuationKey,
    readSourceContinuations, updateSourceContinuation, saveRun, saveEnrichmentTask, enrichmentTasks,
    enrichmentStatus, enqueueEnrichment, releaseEnrichment,
    async listActiveEnrichmentScopes(): Promise<string[]> {
      return transaction(() => {
        const rows = prep("SELECT DISTINCT actor_scope FROM enrichment_tasks WHERE state IN ('pending','running','failed') AND (actor_scope='local-owner' OR actor_scope LIKE 'owner:%') ORDER BY actor_scope").all() as Array<{ actor_scope: string }>;
        return rows.map(row => row.actor_scope);
      }, true);
    },
    async getEnrichmentStatus(options: Pick<BackgroundEnrichmentOptions, "actorScope"> = {}): Promise<BackgroundEnrichmentStatus> {
      const actorScope = checked(ActorScopeSchema, options.actorScope ?? "local-owner");
      return transaction(() => enrichmentStatus(actorScope), true);
    },
    async processEnrichmentBatch(options: BackgroundEnrichmentOptions = {}): Promise<BackgroundEnrichmentBatchResult> {
      const actorScope = checked(ActorScopeSchema, options.actorScope ?? "local-owner");
      const limit = options.limit ?? 8;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32) throw new RepositoryError("invalid-data");
      options.signal?.throwIfAborted();
      const idleStatus = transaction(() => {
        const at = now();
        const hasWork = prep("SELECT 1 FROM enrichment_tasks WHERE actor_scope=? AND (state='pending' OR (state='failed' AND next_retry_at<=?) OR (state='running' AND json_extract(document,'$.leaseExpiresAt')<=?)) LIMIT 1").get(actorScope, at, at);
        return hasWork ? undefined : enrichmentStatus(actorScope);
      }, true);
      if (idleStatus) {
        return { processed: 0, completed: 0, failed: 0, changedJobs: 0, revision: idleStatus.revision, status: idleStatus };
      }
      const claimed = transaction(() => {
        const at = now();
        const expired = prep("SELECT document FROM enrichment_tasks WHERE actor_scope=? AND state='running' AND json_extract(document,'$.leaseExpiresAt')<=?").all(actorScope, at) as { document: string }[];
        for (const row of expired) saveEnrichmentTask(releaseEnrichment(checked(BackgroundEnrichmentTaskSchema, JSON.parse(row.document)), "pending", at));
        const rows = prep("SELECT document FROM enrichment_tasks WHERE actor_scope=? AND (state='pending' OR (state='failed' AND next_retry_at<=?)) ORDER BY rowid LIMIT ?").all(actorScope, at, limit) as { document: string }[];
        return rows.map(row => {
          const task = checked(BackgroundEnrichmentTaskSchema, JSON.parse(row.document));
          const running: BackgroundEnrichmentTask = { ...task, state: "running", attempts: task.attempts + 1, updatedAt: at, leaseId: `lease_${randomUUID()}`, leaseExpiresAt: new Date(Date.parse(at) + 60_000).toISOString(), nextRetryAt: undefined };
          saveEnrichmentTask(running); return running;
        });
      });
      if (!claimed.length) {
        const status = transaction(() => enrichmentStatus(actorScope), true);
        return { processed: 0, completed: 0, failed: 0, changedJobs: 0, revision: status.revision, status };
      }
      try {
        return transaction(() => {
          options.signal?.throwIfAborted();
          const slice = projectionSlice.read({ seeds: { jobs: claimed.map(task => task.jobId) }, companyContext: true, ownerId: DEFAULT_OWNER_ID });
          const { current, base } = slice;
          const baseIndex = createBackgroundEnrichmentIndex(base);
          let nextBase = base;
          const protectedLocationIds = new Set<string>([
            ...slice.locations.map((entry) => entry.locationId),
            ...slice.offices.flatMap((entry) => (entry.kind === "invalidate" ? [] : [entry.locationId])),
          ]);
          const nextIndex = createBackgroundEnrichmentIndex(base, current, protectedLocationIds);
          const areas = listSourceNormalizationAreas();
          const selectTaskDoc = prep("SELECT document FROM enrichment_tasks WHERE id=?");
          const completed: Array<{ task: BackgroundEnrichmentTask; changed: boolean }> = [];
          const changedBaseLocationIds = new Set<string>();
          let failed = 0;
          for (const task of claimed) {
            const row = selectTaskDoc.get(task.id) as { document: string } | undefined;
            if (!row || checked(BackgroundEnrichmentTaskSchema, JSON.parse(row.document)).leaseId !== task.leaseId) continue;
            const fingerprint = signature(backgroundEnrichmentSource(base, task.jobId, baseIndex));
            if (fingerprint !== task.sourceFingerprint) {
              saveEnrichmentTask({ ...releaseEnrichment(task, "pending", now()), state: "pending", attempts: 0, sourceFingerprint: fingerprint, errorCode: undefined });
              continue;
            }
            try {
              const plan = planBackgroundEnrichment(nextBase, current, task.jobId, areas, nextIndex);
              const validated = { locations: plan.locations.map(value => checked(JobLocationSchema, value)), companies: plan.companies.map(value => checked(CompanySchema, value)) };
              completed.push({ task, changed: validated.locations.length > 0 || validated.companies.length > 0 });
              for (const location of validated.locations) changedBaseLocationIds.add(location.id);
              nextBase = applyBackgroundEnrichment(nextBase, validated, nextIndex);
            } catch { saveEnrichmentTask(releaseEnrichment(task, "failed", now())); failed++; }
          }
          const projection = canonicalProjection(nextBase, current, slice.merges, now(), slice.locations, slice.offices);
          const next = projection.dataset;
          const changed = TABLES.some(table => !same(current[table], next[table]));
          next.revision = current.revision + Number(changed);
          const previousCompanies = new Map(current.companies.map(value => [value.id, value]));
          const previousJobs = new Map(current.jobs.map(value => [value.id, value]));
          const previousLocations = new Map(current.locations.map(value => [value.id, value]));
          const changedCompanies = new Set(next.companies.filter(value => !same(previousCompanies.get(value.id), value)).map(value => value.id));
          const changedLocations = new Set(next.locations.filter(value => !same(previousLocations.get(value.id), value)).map(value => value.id));
          const changedJobs = next.jobs.filter(value => changedCompanies.has(value.companyId) || value.locationIds.some(id => changedLocations.has(id)) || !same(previousJobs.get(value.id), value)).length;
          options.signal?.throwIfAborted();
          if (changed) { writeBaseLocations(nextBase.locations.filter(location => changedBaseLocationIds.has(location.id))); write(next, false, new Set(current.jobs.map(job => job.id))); saveAliases(projection.aliases, next.revision, now(), undefined, true); }
          for (const { task, changed: taskChanged } of completed) {
            const clean = releaseEnrichment(task, "pending", now());
            saveEnrichmentTask({ ...clean, state: "completed", errorCode: undefined, nextRetryAt: undefined, sourceFingerprint: signature(backgroundEnrichmentSource(nextBase, task.jobId, nextIndex)), result: { revision: next.revision, changedJobs: Number(taskChanged) } });
          }
          const status = enrichmentStatus(actorScope);
          return { processed: claimed.length, completed: completed.length, failed, changedJobs, revision: next.revision, status };
        });
      } catch (error) {
        transaction(() => {
          for (const task of claimed) {
            const row = prep("SELECT document FROM enrichment_tasks WHERE id=?").get(task.id) as { document: string } | undefined;
            if (row && checked(BackgroundEnrichmentTaskSchema, JSON.parse(row.document)).leaseId === task.leaseId) saveEnrichmentTask(releaseEnrichment(task, options.signal?.aborted ? "pending" : "failed", now()));
          }
        });
        options.signal?.throwIfAborted();
        throw error;
      }
    },
    async startRun(input: StartRunOptions): Promise<SyncRun> {
      checked(ActorScopeSchema, input.actorScope); checked(IdempotencyKeySchema, input.idempotencyKey);
      if (input.ownerId !== undefined) checked(OwnerIdSchema, input.ownerId);
      const scope = checked(RunScopeSchema, input.scope);
      const requestFingerprint = input.requestFingerprint === undefined ? undefined : checked(RequestFingerprintSchema, input.requestFingerprint);
      const requestSignature = signature(requestFingerprint === undefined ? { sourceId: input.sourceId, scope } : { sourceId: input.sourceId, requestFingerprint });
      return transaction(() => {
        const cached = receipt<SyncRun>(input.actorScope, "runs.start", input.idempotencyKey, requestSignature, input.ownerId);
        if (cached) {
          const current = runById(checked(SyncRunSchema, cached).runId, input);
          if (!current) throw new RepositoryError("stale-version");
          return current;
        }
        const sourceRow = prep("SELECT document FROM sources WHERE id=?").get(input.sourceId) as { document: string } | undefined;
        if (!sourceRow) throw new RepositoryError("not-found");
        const source = checked(SourceDefinitionSchema, JSON.parse(sourceRow.document));
        const expectedOwner = ownerFor(input.actorScope, input.ownerId);
        const latestRow = hasOwnerId.get("runs")
          ? (prep("SELECT document FROM runs WHERE source_id=? AND owner_id=? ORDER BY generation DESC LIMIT 1").get(input.sourceId, expectedOwner) as { document: string } | undefined)
          : (prep("SELECT document FROM runs WHERE source_id=? ORDER BY generation DESC").all(input.sourceId) as Array<{ document: string }>)
              .find((row) => ownerFor(checked(SyncRunSchema, JSON.parse(row.document)).actorScope) === expectedOwner);
        const startedAt = now();
        if (latestRow && Date.parse(startedAt) - Date.parse(checked(SyncRunSchema, JSON.parse(latestRow.document)).startedAt) < source.refreshPolicy.minIntervalSeconds * 1000) throw new RepositoryError("rate-limited");
        const previous = hasOwnerId.get("runs")
          ? (prep("SELECT document FROM runs WHERE source_id=? AND owner_id=? AND status='running'").all(input.sourceId, expectedOwner) as Array<{ document: string }>)
          : (prep("SELECT document FROM runs WHERE source_id=? AND status='running'").all(input.sourceId) as Array<{ document: string }>)
              .filter((row) => ownerFor(checked(SyncRunSchema, JSON.parse(row.document)).actorScope) === expectedOwner);
        for (const row of previous) saveRun({ ...checked(SyncRunSchema, JSON.parse(row.document)), status: "superseded", finishedAt: now() }, input.ownerId);
        const oldGeneration = prep("SELECT generation FROM source_generations WHERE source_id=?").get(input.sourceId) as { generation: number } | undefined;
        const generation = (oldGeneration?.generation ?? 0) + 1;
        prep("INSERT INTO source_generations VALUES (?,?) ON CONFLICT(source_id) DO UPDATE SET generation=excluded.generation").run(input.sourceId, generation);
        const run: SyncRun = { runId: `run_${randomUUID()}`, sourceId: input.sourceId, actorScope: input.actorScope, generation, scope, ...(requestFingerprint === undefined ? {} : { requestFingerprint }), status: "running", startedAt };
        saveRun(run, input.ownerId); saveReceipt(input.actorScope, "runs.start", input.idempotencyKey, requestSignature, run, input.ownerId); return run;
      });
    },
    async findRunByRequest(input: FindRunByRequestOptions): Promise<SyncRun | undefined> {
      checked(ActorScopeSchema, input.actorScope); checked(IdempotencyKeySchema, input.idempotencyKey);
      if (input.ownerId !== undefined) checked(OwnerIdSchema, input.ownerId);
      const requestFingerprint = checked(RequestFingerprintSchema, input.requestFingerprint);
      return transaction(() => {
        const row = (hasOwnerId.get("receipts")
          ? prep("SELECT signature,response,owner_id FROM receipts WHERE actor_scope=? AND tool='runs.start' AND idempotency_key=?").get(input.actorScope, input.idempotencyKey)
          : prep("SELECT signature,response FROM receipts WHERE actor_scope=? AND tool='runs.start' AND idempotency_key=?").get(input.actorScope, input.idempotencyKey)) as { signature: string; response: string; owner_id?: string } | undefined;
        if (!row) return undefined;
        if (hasOwnerId.get("receipts") && (row.owner_id ?? DEFAULT_OWNER_ID) !== ownerFor(input.actorScope, input.ownerId)) {
          throw new RepositoryError("not-authorized");
        }
        const stored = checked(SyncRunSchema, JSON.parse(row.response));
        if (stored.actorScope !== input.actorScope || stored.requestFingerprint !== requestFingerprint
          || row.signature !== signature({ sourceId: stored.sourceId, requestFingerprint })) throw new RepositoryError("idempotency-conflict");
        const current = runById(stored.runId, input);
        if (!current) throw new RepositoryError("stale-version");
        if (current.actorScope !== stored.actorScope || current.sourceId !== stored.sourceId || current.requestFingerprint !== requestFingerprint) throw new RepositoryError("idempotency-conflict");
        return current;
      });
    },
    async getRun(runId: string, filter?: OwnerFilterOptions) { return runById(runId, filter); },
    async listRuns(filter?: OwnerFilterOptions): Promise<SyncRun[]> {
      ensureOpen();
      const filtered = Boolean(filter && (filter.ownerId !== undefined || filter.actorScope !== undefined));
      const expectedOwner = filtered ? ownerFor(filter!.actorScope, filter!.ownerId) : undefined;
      const rows = (filtered && hasOwnerId.get("runs")
        ? prep("SELECT document FROM runs WHERE owner_id=? ORDER BY rowid DESC").all(expectedOwner!)
        : prep("SELECT document FROM runs ORDER BY rowid DESC").all()) as Array<{ document: string }>;
      const parsed = rows.map((row) => checked(SyncRunSchema, JSON.parse(row.document)));
      return filtered && !hasOwnerId.get("runs")
        ? parsed.filter((run) => ownerFor(run.actorScope) === expectedOwner)
        : parsed;
    },
    async assertRunCurrent(runId: string, actorScope?: string) { return currentRun(runId, actorScope); },
    async readSourceContinuation(runId: string, actorScope: string, scopeFingerprint: string): Promise<string | undefined> {
      checked(RequestFingerprintSchema, scopeFingerprint);
      return transaction(() => {
        const run = currentRun(runId, actorScope);
        return readSourceContinuations(run.sourceId)[signature([actorScope, scopeFingerprint])];
      }, true);
    },
    async resetSourceContinuation(runId: string, actorScope: string, scopeFingerprint: string): Promise<void> {
      checked(RequestFingerprintSchema, scopeFingerprint);
      transaction(() => updateSourceContinuation(currentRun(runId, actorScope), { scopeFingerprint }));
    },
    async recoverInterruptedRuns(): Promise<{ recovered: number }> {
      return transaction(() => {
        const runningTasks = prep("SELECT document FROM enrichment_tasks WHERE state='running'").all() as Array<{ document: string }>;
        for (const row of runningTasks) saveEnrichmentTask(releaseEnrichment(checked(BackgroundEnrichmentTaskSchema, JSON.parse(row.document)), "pending", now()));
        const interrupted = prep("SELECT document FROM runs WHERE status='running'").all() as Array<{ document: string }>;
        for (const row of interrupted) saveRun({ ...checked(SyncRunSchema, JSON.parse(row.document)), status: "failed", finishedAt: now(), summary: { errorCode: "service-restarted", partial: true } });
        return { recovered: interrupted.length };
      });
    },
    async cancelRun(runId: string, input: { actorScope: string; ownerId?: string }): Promise<SyncRun> {
      checked(ActorScopeSchema, input.actorScope);
      if (input.ownerId !== undefined) checked(OwnerIdSchema, input.ownerId);
      return transaction(() => {
        const run = runById(runId, input);
        if (!run) throw new RepositoryError("not-found");
        if (run.actorScope !== input.actorScope) throw new RepositoryError("not-authorized");
        if (run.status === "cancelled") return run;
        currentRun(runId, input.actorScope);
        const cancelled: SyncRun = { ...run, status: "cancelled", finishedAt: now() }; saveRun(cancelled, input.ownerId); return cancelled;
      });
    },
    async finishRun(runId: string, input: { actorScope: string; status: "completed" | "partial" | "failed"; summary?: PublicRunSummary }): Promise<SyncRun> {
      checked(ActorScopeSchema, input.actorScope);
      if (!["completed", "partial", "failed"].includes(input.status)) throw new RepositoryError("invalid-data");
      const summary = input.summary === undefined ? undefined : checked(PublicRunSummarySchema, input.summary);
      return transaction(() => {
        const run = currentRun(runId, input.actorScope);
        const finished: SyncRun = { ...run, status: input.status, finishedAt: now(), ...(summary ? { summary } : {}) }; saveRun(finished); return finished;
      });
    },
    async saveDiscoveryLeads(input: readonly DiscoveryLead[], importOptions: Omit<ImportOptions, "expectedRevision">): Promise<DiscoveryLeadReceipt> {
      validateOptions(importOptions);
      if (!Array.isArray(input) || input.length > 100_000) throw new RepositoryError("invalid-data");
      const leads = input.map((lead) => checked(DiscoveryLeadSchema, lead));
      if (new Set(leads.map((lead) => lead.id)).size !== leads.length) throw new RepositoryError("conflict");
      const requestSignature = signature({ leads, runId: importOptions.runId });
      return transaction(() => {
        const cached = receipt<DiscoveryLeadReceipt>(importOptions.actorScope, "leads.save", importOptions.idempotencyKey, requestSignature, importOptions.ownerId);
        if (cached) return checked(DiscoveryLeadReceiptSchema, cached);
        const run = importOptions.runId ? currentRun(importOptions.runId, importOptions.actorScope) : undefined;
        let changed = false;
        const selectSource = prep("SELECT id FROM sources WHERE id=?");
        const selectLead = prep("SELECT source_id,document FROM discovery_leads WHERE id=?");
        const upsertLead = prep("INSERT INTO discovery_leads VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document");
        for (const lead of leads) {
          if (run && lead.sourceId !== run.sourceId) throw new RepositoryError("conflict");
          if (!selectSource.get(lead.sourceId)) throw new RepositoryError("invalid-data");
          const row = selectLead.get(lead.id) as { source_id: string; document: string } | undefined;
          if (row && (row.source_id !== lead.sourceId || Date.parse((JSON.parse(row.document) as DiscoveryLead).observedAt) > Date.parse(lead.observedAt))) throw new RepositoryError("conflict");
          if (row && same(JSON.parse(row.document), lead)) continue;
          changed = true;
          upsertLead.run(lead.id, lead.sourceId, json(lead));
        }
        const nextRevision = revision() + Number(changed);
        if (changed) { prep("UPDATE metadata SET value=? WHERE key='revision'").run(String(nextRevision)); datasetSync.finish(nextRevision); }
        const result: DiscoveryLeadReceipt = { ok: true, revision: nextRevision, leadIds: leads.map((lead) => lead.id) };
        if (run && importOptions.sourceContinuation) updateSourceContinuation(run, importOptions.sourceContinuation);
        saveReceipt(importOptions.actorScope, "leads.save", importOptions.idempotencyKey, requestSignature, result, importOptions.ownerId);
        return result;
      });
    },
    async listDiscoveryLeads(): Promise<DiscoveryLead[]> {
      ensureOpen(); return (prep("SELECT document FROM discovery_leads ORDER BY id").all() as Array<{ document: string }>).map((row) => checked(DiscoveryLeadSchema, JSON.parse(row.document)));
    },
  };
}

export type RepositoryReceipts = ReturnType<typeof createRepositoryReceipts>;
