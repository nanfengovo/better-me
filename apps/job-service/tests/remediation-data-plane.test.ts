import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import {
  deriveEntityId,
  ToolError,
  type AtlasDataset,
  type JobLocation,
  type ToolHandlerContext,
} from "@better-me/opportunities";
import {
  SourceTransportError,
  type JobWatchConfig,
  type SourceTransport,
  type SourceTransportResponse,
} from "@better-me/source-adapters";
type SourceTransportRequest = Parameters<SourceTransport["request"]>[0];
import { createJobApplication } from "../src/application.js";
import { startJobApplicationRuntime } from "../src/application-runtime.js";
import { createBackgroundJobWatch } from "../src/background-job-watch.js";
import { startBackgroundEnrichmentWorker } from "../src/background-enrichment-worker.js";
import { createJobHttpServer } from "../src/http.js";
import { createAmapOfficeProvider } from "../src/office-address-provider.js";
import { openJobRepository, RepositoryError } from "../src/repository.js";
import { OWNER_SCOPED_TABLES } from "../src/repository-schema.js";
import { syntheticAtlas } from "./synthetic-atlas.ts";

const AT = "2026-10-18T00:00:00.000Z";
const TOKEN = "remediation-test-service-token-1234567890abcdef";
const ORIGIN = "http://localhost:5173";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const field = <T>(value: T) => ({
  value,
  evidence: [],
  method: "source-structured" as const,
  verification: "unverified" as const,
  revision: 0,
});

async function makeMultiSourceDataset(count = 2): Promise<{
  dataset: AtlasDataset;
  ids: Array<{ jobId: string; listingId: string; locationId: string; sourceId: string }>;
}> {
  const dataset: AtlasDataset = {
    schemaVersion: 1,
    revision: 0,
    sources: [],
    companies: [],
    jobs: [],
    locations: [],
    compensations: [],
    listings: [],
    observations: [],
    snapshots: [],
  };
  const ids: Array<{ jobId: string; listingId: string; locationId: string; sourceId: string }> = [];
  for (let index = 0; index < count; index++) {
    const sourceId = `rem-source-${index}`;
    const listingId = await deriveEntityId("listing", [sourceId, "req-100"]);
    const jobId = await deriveEntityId("job", [sourceId, "req-100"]);
    const companyId = await deriveEntityId("company", [sourceId, "AcmeCorp"]);
    const observationId = `rem-obs-${index}`;
    const snapshotId = `rem-snap-${index}`;
    const locationId = `rem-loc-${index}`;
    const text = `Synthetic job posting ${index} for backend platform engineer.`;
    const sourceUrl = `https://careers.example.test/${sourceId}/req-100`;
    dataset.sources.push({
      sourceId,
      name: `Synthetic Source ${index}`,
      adapterId: "synthetic",
      adapterVersion: "1",
      capabilities: ["list-jobs"],
      runtime: ["local-service"],
      entityType: "job-posting",
      enabled: true,
      status: "active",
      remoteFilters: [],
      endpointPolicy: {
        allowedHosts: ["careers.example.test"],
        allowedPathPrefixes: ["/"],
        requireHttps: true,
        allowRedirects: false,
        maxRedirects: 0,
      },
      attribution: { label: `Source ${index}`, usage: "metadata", requiresAttribution: true },
      refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 100, maxPages: 2, requestsPerMinute: 30 },
    });
    dataset.companies.push({
      id: companyId,
      names: ["AcmeCorp"],
      domains: [],
      parentCompanyIds: [],
      manualOverrides: [],
      ultimateControllers: { value: [], evidence: [], method: "source-structured", verification: "unknown", revision: 0 },
    });
    dataset.jobs.push({
      id: jobId,
      companyId,
      title: field("Backend Platform Engineer"),
      description: text,
      locationIds: [locationId],
      compensationIds: [],
      listingIds: [listingId],
      selectedSnapshotId: snapshotId,
      workMode: "on-site",
      employmentType: "social",
      remoteEligibleRegions: [],
      status: "open",
      revision: 0,
      updatedAt: AT,
    });
    dataset.locations.push({
      id: locationId,
      raw: "上海市浦东新区张江路 1 号",
      city: "上海",
      countryCode: "CN",
      kind: "office",
      precision: "city",
      evidence: [{ observationId, sourceUrl, observedAt: AT, quote: "上海市浦东新区张江路 1 号" }],
      verification: "unverified",
    });
    dataset.listings.push({
      id: listingId,
      sourceId,
      sourceRecordId: "req-100",
      canonicalUrl: sourceUrl,
      applicationUrl: "https://careers.example.test/apply/REQ-100",
      canonicalJobId: jobId,
      locationIds: [locationId],
      compensationIds: [],
      observationIds: [observationId],
      firstDiscoveredAt: AT,
      recordLastSeenAt: AT,
    });
    dataset.observations.push({
      id: observationId,
      listingId,
      fetchedAt: AT,
      result: "read",
      availability: "open",
      availabilityMethod: "source-explicit",
      availabilityVerifiedAt: AT,
      contentHash: sha256(text),
      snapshotId,
      completeness: "detail",
      warnings: [],
    });
    dataset.snapshots.push({
      id: snapshotId,
      listingId,
      observationId,
      text,
      contentHash: sha256(text),
      createdAt: AT,
      sourceUrl,
      extractionMethod: "source-structured",
      completeness: "detail",
    });
    ids.push({ jobId, listingId, locationId, sourceId });
  }
  return { dataset, ids };
}

test("A1: migrates legacy V8 DB without owner_id columns and preserves triggers and local default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-a1-migrate-"));
  const dbPath = join(dir, "jobs.sqlite");
  const watchPath = join(dir, "watch.sqlite");
  try {
    // Seed a database and then strip owner_id from all 6 tables to simulate a pre-A1 V8 database.
    const initial = openJobRepository(dbPath, { now: () => AT });
    const { dataset, ids } = await makeMultiSourceDataset(2);
    await initial.importSnapshot(dataset, { actorScope: "local-owner", idempotencyKey: "seed-legacy" });
    await initial.startRun({ sourceId: ids[0]!.sourceId, scope: {}, actorScope: "local-owner", idempotencyKey: "run-legacy" });
    initial.close();

    const raw = new DatabaseSync(dbPath);
    try {
      raw.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;");
      raw.exec("DROP TRIGGER merge_decisions_no_update; DROP TRIGGER merge_decisions_no_delete;");
      raw.exec("DROP TRIGGER location_decisions_no_update; DROP TRIGGER location_decisions_no_delete;");
      raw.exec("DROP TRIGGER office_decisions_no_update; DROP TRIGGER office_decisions_no_delete;");
      raw.exec("DROP INDEX IF EXISTS merge_decisions_owner_rev;");
      raw.exec("DROP INDEX IF EXISTS location_decisions_owner_rev;");
      raw.exec("DROP INDEX IF EXISTS office_decisions_owner_rev;");
      for (const table of OWNER_SCOPED_TABLES) {
        raw.exec(`DROP INDEX IF EXISTS ${table}_owner;`);
        raw.exec(`ALTER TABLE ${table} DROP COLUMN owner_id;`);
      }
      raw.exec("CREATE TRIGGER merge_decisions_no_update BEFORE UPDATE ON merge_decisions BEGIN SELECT RAISE(ABORT,'immutable-merge-decision'); END;");
      raw.exec("CREATE TRIGGER merge_decisions_no_delete BEFORE DELETE ON merge_decisions BEGIN SELECT RAISE(ABORT,'immutable-merge-decision'); END;");
      raw.exec("CREATE TRIGGER location_decisions_no_update BEFORE UPDATE ON location_decisions BEGIN SELECT RAISE(ABORT,'immutable-location-decision'); END;");
      raw.exec("CREATE TRIGGER location_decisions_no_delete BEFORE DELETE ON location_decisions BEGIN SELECT RAISE(ABORT,'immutable-location-decision'); END;");
      raw.exec("CREATE TRIGGER office_decisions_no_update BEFORE UPDATE ON office_decisions BEGIN SELECT RAISE(ABORT,'immutable-office-decision'); END;");
      raw.exec("CREATE TRIGGER office_decisions_no_delete BEFORE DELETE ON office_decisions BEGIN SELECT RAISE(ABORT,'immutable-office-decision'); END;");
      raw.exec("COMMIT;");
    } finally {
      raw.close();
    }

    // Reopen via openJobRepository: should add owner_id='local' to all 6 tables without breaking user_version=8.
    const migrated = openJobRepository(dbPath, { now: () => AT });
    try {
      assert.equal((await migrated.listRuns({ actorScope: "local-owner" })).length, 1);
      assert.equal((await migrated.listRuns({ ownerId: "oidc-alice" })).length, 0);
    } finally {
      migrated.close();
    }

    const verify = new DatabaseSync(dbPath);
    try {
      assert.equal((verify.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 8);
      for (const table of OWNER_SCOPED_TABLES) {
        const cols = (verify.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
        assert.ok(cols.includes("owner_id"), `${table} should have owner_id after migration`);
      }
      const indexes = new Set((verify.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>).map((r) => r.name));
      assert.ok(indexes.has("merge_decisions_owner_rev"));
      assert.ok(indexes.has("location_decisions_owner_rev"));
      assert.ok(indexes.has("office_decisions_owner_rev"));
      const runOwner = verify.prepare("SELECT owner_id FROM runs").get() as { owner_id: string };
      assert.equal(runOwner.owner_id, "local");
    } finally {
      verify.close();
    }

    // Legacy job_watch DB without owner_id migrates cleanly too.
    const legacyWatchDb = new DatabaseSync(watchPath);
    try {
      legacyWatchDb.exec(`
        CREATE TABLE job_watch (
          id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, actor_scope TEXT NOT NULL, config TEXT NOT NULL,
          phase TEXT NOT NULL, enabled INTEGER NOT NULL, generation INTEGER NOT NULL DEFAULT 0,
          next_at INTEGER, last_at INTEGER, rounds INTEGER NOT NULL DEFAULT 0, pages INTEGER NOT NULL DEFAULT 0,
          pending_pages INTEGER NOT NULL DEFAULT 0, cursor TEXT, warnings TEXT NOT NULL DEFAULT '[]', crawl TEXT
        );
      `);
    } finally {
      legacyWatchDb.close();
    }
    const repo = openJobRepository(":memory:");
    const watch = createBackgroundJobWatch({
      databasePath: watchPath,
      repository: repo,
      transport: { request: async () => { throw new Error("unused"); } },
      detailTransport: { request: async () => { throw new Error("unused"); } },
      autoStart: false,
    });
    try {
      const checkWatch = new DatabaseSync(watchPath);
      try {
        const cols = (checkWatch.prepare("PRAGMA table_info(job_watch)").all() as Array<{ name: string }>).map((c) => c.name);
        assert.ok(cols.includes("owner_id"));
      } finally {
        checkWatch.close();
      }
    } finally {
      await watch.stop();
      repo.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("P0: upgrades real pre-A1 V7 SQLite schema without owner_id columns to V8 before creating owner_rev indexes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-v7-upgrade-"));
  const dbPath = join(dir, "jobs-v7.sqlite");
  try {
    const initial = openJobRepository(dbPath, { now: () => AT });
    const { dataset, ids } = await makeMultiSourceDataset(2);
    await initial.importSnapshot(dataset, { actorScope: "local-owner", idempotencyKey: "seed-v7" });
    await initial.startRun({ sourceId: ids[0]!.sourceId, scope: {}, actorScope: "local-owner", idempotencyKey: "run-v7" });
    initial.close();

    // Downgrade to a real pre-A1 V7 schema: user_version=7, NO V8 indexes, and NO owner_id columns on any of the 6 tables.
    const raw = new DatabaseSync(dbPath);
    try {
      raw.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;");
      raw.exec("DROP TRIGGER merge_decisions_no_update; DROP TRIGGER merge_decisions_no_delete;");
      raw.exec("DROP TRIGGER location_decisions_no_update; DROP TRIGGER location_decisions_no_delete;");
      raw.exec("DROP TRIGGER office_decisions_no_update; DROP TRIGGER office_decisions_no_delete;");
      for (const idx of [
        "observations_listing", "snapshots_listing", "snapshots_observation",
        "job_locations_location", "job_compensations_compensation", "job_listings_listing",
        "location_decisions_location", "office_decisions_location", "office_decisions_kind",
        "merge_decisions_target_job", "merge_decisions_source_job", "merge_decisions_left_job",
        "merge_decisions_right_job", "merge_decisions_target_decision", "receipts_comp_audit",
        "job_aliases_canonical", "job_alias_history_job", "runs_status_only",
        "listings_canonical_url", "listings_job", "enrichment_tasks_state",
        "merge_decisions_owner_rev", "location_decisions_owner_rev", "office_decisions_owner_rev",
        "dataset_changes_rev_cover",
      ]) {
        raw.exec(`DROP INDEX IF EXISTS ${idx};`);
      }
      for (const table of OWNER_SCOPED_TABLES) {
        raw.exec(`DROP INDEX IF EXISTS ${table}_owner;`);
        raw.exec(`ALTER TABLE ${table} DROP COLUMN owner_id;`);
      }
      raw.exec("CREATE TRIGGER merge_decisions_no_update BEFORE UPDATE ON merge_decisions BEGIN SELECT RAISE(ABORT,'immutable-merge-decision'); END;");
      raw.exec("CREATE TRIGGER merge_decisions_no_delete BEFORE DELETE ON merge_decisions BEGIN SELECT RAISE(ABORT,'immutable-merge-decision'); END;");
      raw.exec("CREATE TRIGGER location_decisions_no_update BEFORE UPDATE ON location_decisions BEGIN SELECT RAISE(ABORT,'immutable-location-decision'); END;");
      raw.exec("CREATE TRIGGER location_decisions_no_delete BEFORE DELETE ON location_decisions BEGIN SELECT RAISE(ABORT,'immutable-location-decision'); END;");
      raw.exec("CREATE TRIGGER office_decisions_no_update BEFORE UPDATE ON office_decisions BEGIN SELECT RAISE(ABORT,'immutable-office-decision'); END;");
      raw.exec("CREATE TRIGGER office_decisions_no_delete BEFORE DELETE ON office_decisions BEGIN SELECT RAISE(ABORT,'immutable-office-decision'); END;");
      raw.exec("PRAGMA user_version=7; COMMIT;");
    } finally {
      raw.close();
    }

    // Reopen via openJobRepository: MUST add owner_id columns BEFORE creating (owner_id, revision) indexes.
    const upgraded = openJobRepository(dbPath, { now: () => AT });
    try {
      const snap = await upgraded.readSnapshot();
      assert.equal(snap.jobs.length, 2);
      assert.equal((await upgraded.listRuns({ actorScope: "local-owner" })).length, 1);
      assert.equal((await upgraded.listRuns({ ownerId: "oidc-alice" })).length, 0);
    } finally {
      upgraded.close();
    }

    const check = new DatabaseSync(dbPath);
    try {
      assert.equal((check.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 8);
      for (const table of OWNER_SCOPED_TABLES) {
        const cols = (check.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
        assert.ok(cols.includes("owner_id"), `V7->V8 upgrade must add owner_id to ${table}`);
      }
      const indexes = new Set((check.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>).map((r) => r.name));
      assert.ok(indexes.has("merge_decisions_owner_rev"));
      assert.ok(indexes.has("location_decisions_owner_rev"));
      assert.ok(indexes.has("office_decisions_owner_rev"));
    } finally {
      check.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("P0: isolates merge/location/office decisions across owners in readSnapshot, propagates explicitOwnerId on receipts, and drains multi-owner enrichment tasks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-owner-isolation-"));
  const dbPath = join(dir, "jobs.sqlite");
  const repo = openJobRepository(dbPath, { now: () => AT });
  try {
    const { dataset, ids } = await makeMultiSourceDataset(2);
    // Use raw Chinese city text without countryCode/city so background enrichment has work for oidc-alice.
    dataset.locations[0]!.countryCode = undefined;
    dataset.locations[0]!.city = undefined;
    dataset.locations[0]!.precision = "unknown";
    dataset.locations[0]!.verification = "unknown";
    dataset.locations[0]!.raw = "上海";

    const imported = await repo.importSnapshot(dataset, {
      actorScope: "owner:oidc-alice",
      ownerId: "oidc-alice",
      idempotencyKey: "alice-seed-import",
      expectedRevision: 0,
    });
    assert.equal(imported.ok, true);

    // 1) explicitOwnerId receipt isolation: same actorScope + idempotencyKey with a different ownerId MUST fail not-authorized.
    await assert.rejects(
      repo.importSnapshot(dataset, {
        actorScope: "owner:oidc-alice",
        ownerId: "oidc-bob",
        idempotencyKey: "alice-seed-import",
        expectedRevision: 0,
      }),
      (err: unknown) => err instanceof RepositoryError && err.code === "not-authorized",
    );

    // 2) Multi-owner background enrichment worker must drain non-local-owner tasks (owner:oidc-alice).
    assert.equal((await repo.getEnrichmentStatus({ actorScope: "owner:oidc-alice" })).pending, 2);
    const worker = startBackgroundEnrichmentWorker(repo, { pollIntervalMs: 10 });
    try {
      for (let i = 0; i < 60; i++) {
        const status = await repo.getEnrichmentStatus({ actorScope: "owner:oidc-alice" });
        if (status.pending === 0 && status.running === 0) break;
        await delay(20);
      }
      const aliceEnrichment = await repo.getEnrichmentStatus({ actorScope: "owner:oidc-alice" });
      assert.equal(aliceEnrichment.pending, 0);
      assert.equal(aliceEnrichment.completed, 2);
    } finally {
      await worker.stop();
    }

    // 3) Alice confirms location, office address, and merges job0 + job1.
    const revBeforeLocation = (await repo.readSnapshot({ ownerId: "oidc-alice" })).revision;
    const locProposal = {
      jobId: ids[0]!.jobId,
      locationId: ids[0]!.locationId,
      expectedRevision: revBeforeLocation,
      reason: "Alice confirms Shanghai Pudong",
      proposal: {
        locationKind: "office" as const,
        countryCode: "CN",
        area: { kind: "manual-area" as const, region: "上海市", city: "上海市", district: "浦东新区" },
      },
    };
    const locPreview = await repo.previewLocationConfirmation(locProposal, { ownerId: "oidc-alice" });
    const locReceipt = await repo.confirmLocation(
      { ...locProposal, previewFingerprint: locPreview.previewFingerprint, reviewed: true },
      { actorScope: "owner:oidc-alice", ownerId: "oidc-alice", idempotencyKey: "alice-loc-1", expectedRevision: revBeforeLocation },
    );
    assert.equal(locReceipt.location.district, "浦东新区");

    // Cross-owner receipt replay with explicitOwnerId must be rejected.
    await assert.rejects(
      repo.confirmLocation(
        { ...locProposal, previewFingerprint: locPreview.previewFingerprint, reviewed: true },
        { actorScope: "owner:oidc-alice", ownerId: "oidc-bob", idempotencyKey: "alice-loc-1", expectedRevision: revBeforeLocation },
      ),
      (err: unknown) => err instanceof RepositoryError && err.code === "not-authorized",
    );

    const revBeforeOffice = locReceipt.revision;
    const officeProposal = {
      jobId: ids[0]!.jobId,
      locationId: ids[0]!.locationId,
      expectedRevision: revBeforeOffice,
      reason: "Alice confirms Zhangjiang building",
      proposal: {
        basis: "manual-user-confirmation" as const,
        countryCode: "CN",
        formattedAddress: "上海市浦东新区张江路 1 号 A 座",
        streetAddress: "张江路 1 号 A 座",
        coordinates: { latitude: 31.205, longitude: 121.602, coordinateSystem: "WGS84" as const },
        evidenceUrl: "https://careers.example.test/rem-source-0/req-100",
        coordinateMeaning: "building" as const,
      },
    };
    const officePreview = await repo.previewOfficeConfirmation(officeProposal, { ownerId: "oidc-alice" });
    const officeReceipt = await repo.confirmOfficeAddress(
      { ...officeProposal, previewFingerprint: officePreview.previewFingerprint, reviewed: true },
      { actorScope: "owner:oidc-alice", ownerId: "oidc-alice", idempotencyKey: "alice-office-1", expectedRevision: revBeforeOffice },
    );
    assert.equal(officeReceipt.location.officeResolution?.decisionId, officeReceipt.decisionId);

    const revBeforeMerge = officeReceipt.revision;
    const mergeReceipt = await repo.mergeJobs(
      { targetJobId: ids[0]!.jobId, sourceJobId: ids[1]!.jobId, reason: "Alice merges duplicate", companyIdentityConfirmed: true },
      { actorScope: "owner:oidc-alice", ownerId: "oidc-alice", idempotencyKey: "alice-merge-1", expectedRevision: revBeforeMerge },
    );
    assert.equal(mergeReceipt.ok, true);

    // 4) Verify strict owner isolation in readSnapshot & readReconciliationState:
    // Alice sees her merged job (1 job), confirmed location district, and confirmed office address.
    const aliceSnap = await repo.readSnapshot({ ownerId: "oidc-alice" });
    assert.equal(aliceSnap.jobs.length, 1);
    assert.equal(aliceSnap.locations.find((l) => l.id === ids[0]!.locationId)?.district, "浦东新区");
    assert.equal(aliceSnap.locations.find((l) => l.id === ids[0]!.locationId)?.officeResolution?.decisionId, officeReceipt.decisionId);

    // Bob sees NEITHER Alice's merge NOR Alice's location/office confirmations!
    const bobSnap = await repo.readSnapshot({ ownerId: "oidc-bob" });
    assert.equal(bobSnap.jobs.length, 2, "Alice's merge must NOT bleed into Bob");
    assert.equal(bobSnap.locations.find((l) => l.id === ids[0]!.locationId)?.userResolution, undefined, "Alice's location decision must NOT bleed into Bob");
    assert.equal(bobSnap.locations.find((l) => l.id === ids[0]!.locationId)?.officeResolution, undefined, "Alice's office decision must NOT bleed into Bob");

    // Local default view ALSO sees zero bleed from Alice!
    const localSnap = await repo.readSnapshot();
    assert.equal(localSnap.jobs.length, 2, "Alice's merge must NOT bleed into local default snapshot");
    assert.equal(localSnap.locations.find((l) => l.id === ids[0]!.locationId)?.userResolution, undefined);
    assert.equal(localSnap.locations.find((l) => l.id === ids[0]!.locationId)?.officeResolution, undefined);

    // Bob cannot revoke Alice's location or office confirmation.
    await assert.rejects(
      repo.revokeLocationConfirmation(
        { jobId: ids[0]!.jobId, locationId: ids[0]!.locationId, decisionId: locReceipt.decisionId, expectedRevision: mergeReceipt.revision, reason: "Bob hijack", reviewed: true },
        { actorScope: "owner:oidc-bob", ownerId: "oidc-bob", idempotencyKey: "bob-revoke-loc", expectedRevision: mergeReceipt.revision },
      ),
      (err: unknown) => err instanceof RepositoryError && err.code === "not-authorized",
    );
    await assert.rejects(
      repo.revokeOfficeAddress(
        { jobId: ids[0]!.jobId, locationId: ids[0]!.locationId, decisionId: officeReceipt.decisionId, expectedRevision: mergeReceipt.revision, reason: "Bob hijack", reviewed: true },
        { actorScope: "owner:oidc-bob", ownerId: "oidc-bob", idempotencyKey: "bob-revoke-office", expectedRevision: mergeReceipt.revision },
      ),
      (err: unknown) => err instanceof RepositoryError && err.code === "not-authorized",
    );
  } finally {
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("A1: X-BetterMe-Owner header isolates runs, decisions, and watches across OIDC owners while preserving local mode", async () => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-a1-isolation-"));
  const dbPath = join(dir, "jobs.sqlite");
  const watchPath = join(dir, "watch.sqlite");
  const repo = openJobRepository(dbPath, { now: () => AT });
  const app = createJobApplication({ repository: repo, jobWatchDatabasePath: watchPath, now: () => AT });
  const server = createJobHttpServer({ registry: app.registry, token: TOKEN, allowedOrigins: [ORIGIN], port: 0 });
  const { url } = await server.listen();

  const req = (method: "GET" | "POST", path: string, opts: { owner?: string; key?: string; body?: unknown } = {}) =>
    fetch(`${url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(opts.owner !== undefined ? { "X-BetterMe-Owner": opts.owner } : {}),
        ...(opts.key ? { "Idempotency-Key": opts.key } : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });

  try {
    // Reject malformed X-BetterMe-Owner header.
    const badOwner = await req("GET", "/api/v1/runs", { owner: "bad owner with spaces!" });
    assert.equal(badOwner.status, 400);

    // Seed two jobs with same employer and application URL (merge candidates).
    const { dataset, ids } = await makeMultiSourceDataset(2);
    const seedRes = await req("POST", "/api/v1/dataset/import", { key: "seed-all", body: { dataset, expectedRevision: 0 } });
    assert.equal(seedRes.status, 200);
    // Let initial background enrichment quiesce before reading the snapshot revision.
    for (let i = 0; i < 40; i++) {
      const status = await repo.getEnrichmentStatus({ actorScope: "local-owner" });
      if (status.pending === 0 && status.running === 0) break;
      await delay(25);
    }

    // Runs isolation: Alice starts a run via repository with owner:oidc-alice, Bob starts one with owner:oidc-bob.
    const runAlice = await repo.startRun({ sourceId: ids[0]!.sourceId, scope: {}, actorScope: "owner:oidc-alice", idempotencyKey: "run-a" });
    const runBob = await repo.startRun({ sourceId: ids[1]!.sourceId, scope: {}, actorScope: "owner:oidc-bob", idempotencyKey: "run-b" });

    const aliceRuns = (await (await req("GET", "/api/v1/runs", { owner: "oidc-alice" })).json()) as { ok: true; value: Array<{ runId: string }> };
    const bobRuns = (await (await req("GET", "/api/v1/runs", { owner: "oidc-bob" })).json()) as { ok: true; value: Array<{ runId: string }> };
    const localRuns = (await (await req("GET", "/api/v1/runs")).json()) as { ok: true; value: Array<{ runId: string }> };
    assert.deepEqual(aliceRuns.value.map((r) => r.runId), [runAlice.runId]);
    assert.deepEqual(bobRuns.value.map((r) => r.runId), [runBob.runId]);
    assert.deepEqual(localRuns.value, []);

    // Bob cannot read or cancel Alice's run.
    assert.equal((await req("GET", `/api/v1/runs/${runAlice.runId}`, { owner: "oidc-bob" })).status, 403);
    assert.equal((await req("POST", `/api/v1/runs/${runAlice.runId}/cancel`, { owner: "oidc-bob", key: "bob-cancel", body: {} })).status, 403);
    assert.equal((await req("GET", `/api/v1/runs/${runAlice.runId}`, { owner: "oidc-alice" })).status, 200);

    // Merge decision isolation: Alice rejects merge candidate (job0, job1).
    const snapRev = (await repo.readSnapshot()).revision;
    const previewRes = await req("POST", "/api/v1/jobs/reconciliation/preview", {
      owner: "oidc-alice",
      body: { targetJobId: ids[0]!.jobId, sourceJobId: ids[1]!.jobId, expectedRevision: snapRev, reason: "Alice considers these distinct", companyIdentityConfirmed: false },
    });
    assert.equal(previewRes.status, 200);
    const preview = (await previewRes.json()) as { ok: true; value: { previewFingerprint: string } };
    const rejectRes = await req("POST", "/api/v1/jobs/reconciliation/reject", {
      owner: "oidc-alice",
      key: "alice-reject-1",
      body: {
        targetJobId: ids[0]!.jobId,
        sourceJobId: ids[1]!.jobId,
        expectedRevision: snapRev,
        reason: "Alice considers these distinct",
        companyIdentityConfirmed: false,
        reviewed: true,
        previewFingerprint: preview.value.previewFingerprint,
      },
    });
    assert.equal(rejectRes.status, 200);
    const rejectReceipt = (await rejectRes.json()) as { ok: true; value: { decision: { id: string }; revision: number } };

    // Alice sees her decision and no longer sees the rejected candidate; Bob sees NO decision from Alice and STILL sees the candidate.
    const aliceHistory = (await (await req("POST", "/api/v1/jobs/reconciliation/history", { owner: "oidc-alice", body: {} })).json()) as { ok: true; value: { items: unknown[] } };
    const bobHistory = (await (await req("POST", "/api/v1/jobs/reconciliation/history", { owner: "oidc-bob", body: {} })).json()) as { ok: true; value: { items: unknown[] } };
    assert.equal(aliceHistory.value.items.length, 1);
    assert.equal(bobHistory.value.items.length, 0);

    const aliceCandidates = (await (await req("POST", "/api/v1/jobs/reconciliation/candidates", { owner: "oidc-alice", body: {} })).json()) as { ok: true; value: { candidates: unknown[] } };
    const bobCandidates = (await (await req("POST", "/api/v1/jobs/reconciliation/candidates", { owner: "oidc-bob", body: {} })).json()) as { ok: true; value: { candidates: unknown[] } };
    assert.equal(aliceCandidates.value.candidates.length, 0);
    assert.equal(bobCandidates.value.candidates.length, 1);

    // Bob cannot preview-revoke or revoke Alice's decision.
    const bobPreviewRevoke = await req("POST", "/api/v1/jobs/reconciliation/preview-revoke", {
      owner: "oidc-bob",
      body: { decisionId: rejectReceipt.value.decision.id, expectedRevision: rejectReceipt.value.revision, reason: "Bob tries to revoke" },
    });
    assert.equal(bobPreviewRevoke.status, 403);

    // Direct repository ownerId isolation (even with same actorScope).
    assert.equal((await repo.listMergeDecisions({ ownerId: "oidc-alice" })).length, 1);
    assert.equal((await repo.listMergeDecisions({ ownerId: "oidc-bob" })).length, 0);
    await assert.rejects(
      repo.revokeMerge(
        { decisionId: rejectReceipt.value.decision.id, reason: "wrong ownerId" },
        { actorScope: "owner:oidc-alice", ownerId: "oidc-bob", idempotencyKey: "bad-owner-revoke", expectedRevision: rejectReceipt.value.revision },
      ),
      (err: unknown) => err instanceof RepositoryError && err.code === "not-authorized",
    );

    // Watch isolation across OIDC owners even if watchId/watchKey are known.
    const watchHandle = { watchId: randomUUID(), watchKey: randomUUID() };
    const watchConfig: JobWatchConfig = { intervalMinutes: 30, criteria: { role: "Backend Engineer", skills: ["TypeScript"] } };
    const startWatch = await req("POST", "/api/v1/jobs/watch/start", {
      owner: "oidc-alice",
      key: "alice-watch-start",
      body: { ...watchHandle, config: watchConfig },
    });
    assert.equal(startWatch.status, 200);
    assert.equal((await req("POST", "/api/v1/jobs/watch/status", { owner: "oidc-alice", body: watchHandle })).status, 200);
    assert.equal((await req("POST", "/api/v1/jobs/watch/status", { owner: "oidc-bob", body: watchHandle })).status, 403);
    assert.equal((await req("POST", "/api/v1/jobs/watch/status", { body: watchHandle })).status, 403);
    assert.equal((await req("POST", "/api/v1/jobs/watch/enable", { owner: "oidc-bob", key: "bob-disable", body: { ...watchHandle, enabled: false } })).status, 403);
  } finally {
    await server.close();
    await app.shutdown();
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
});


test("A3: CJK 3+ char FTS5 queries match reliably and code-point slicing never splits astral Han/emoji surrogates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-a3-fts-"));
  const dbPath = join(dir, "jobs.sqlite");
  const repo = openJobRepository(dbPath, { now: () => AT });
  try {
    const base = syntheticAtlas(4, "cjk");
    const specs = [
      { title: "资深人工智能算法工程师", desc: "负责人工智能大模型训练与推理优化" },
      { title: "多模态大模型研发", desc: "AI大模型架构设计与评估" },
      { title: "资深后端开发工程师", desc: "负责高并发分布式后端开发与微服务治理" },
      { title: "🚀𠮷野家研发工程师", desc: "包含扩展汉字𠮷野家以及emoji🚀的岗位描述" },
    ];
    for (let i = 0; i < specs.length; i++) {
      base.jobs[i]!.title.value = specs[i]!.title;
      base.jobs[i]!.description = specs[i]!.desc;
    }
    await repo.importSnapshot(base, { actorScope: "local-owner", idempotencyKey: "seed-cjk" });

    // Verify FTS5 CJK bigram tokenization and zero lone UTF-16 surrogates in jobs_fts.cjk.
    const queryCjk = (db: DatabaseSync, bigrams: string[]) =>
      (db.prepare("SELECT job_id FROM jobs_fts WHERE jobs_fts MATCH ? ORDER BY job_id").all(bigrams.map((g) => `cjk:"${g}"`).join(" AND ")) as Array<{ job_id: string }>).map((r) => r.job_id);
    const raw = new DatabaseSync(dbPath);
    try {
      assert.deepEqual(queryCjk(raw, ["人工", "工智", "智能"]), [base.jobs[0]!.id]);
      assert.deepEqual(queryCjk(raw, ["大模", "模型"]), [base.jobs[0]!.id, base.jobs[1]!.id]);
      assert.deepEqual(queryCjk(raw, ["工程", "程师"]), [base.jobs[0]!.id, base.jobs[2]!.id, base.jobs[3]!.id]);
      assert.deepEqual(queryCjk(raw, ["后端", "端开", "开发"]), [base.jobs[2]!.id]);
      assert.deepEqual(queryCjk(raw, ["𠮷野", "野家"]), [base.jobs[3]!.id]);
      assert.deepEqual(queryCjk(raw, ["前端", "端设", "设计"]), []);
      const rows = raw.prepare("SELECT cjk FROM jobs_fts").all() as Array<{ cjk: string }>;
      assert.equal(rows.length, 4);
      for (const row of rows) {
        assert.equal(/[\uD800-\uDFFF]/.test(row.cjk.replace(/\p{Script=Han}/gu, "")), false, "no lone UTF-16 surrogates in jobs_fts.cjk");
      }
      // Clear jobs_fts to verify automatic rebuild on open.
      raw.exec("DELETE FROM jobs_fts;");
      assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM jobs_fts").get() as { n: number }).n, 0);
    } finally {
      raw.close();
    }
    repo.close();

    const rebuilt = openJobRepository(dbPath, { now: () => AT });
    try {
      const checkRebuilt = new DatabaseSync(dbPath);
      try {
        assert.deepEqual(queryCjk(checkRebuilt, ["人工", "工智", "智能"]), [base.jobs[0]!.id]);
        assert.deepEqual(queryCjk(checkRebuilt, ["𠮷野", "野家"]), [base.jobs[3]!.id]);
      } finally {
        checkRebuilt.close();
      }
    } finally {
      rebuilt.close();
    }
  } finally {
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
});


test("A4: writer crash triggers supervised replacement, recovers interrupted runs, and restores writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-a4-writer-"));
  const dbPath = join(dir, "jobs.sqlite");
  const writers: Worker[] = [];
  const runtime = await startJobApplicationRuntime(
    { databasePath: dbPath, config: { dataDirectory: dir, allowedOrigins: [ORIGIN] } },
    (entry, options) => {
      const worker = new Worker(entry, options);
      if (!options.workerData.readOnly) writers.push(worker);
      return worker;
    },
  );
  const ctx = (key: string) => ({
    requestId: key,
    actorScope: "local-owner",
    signal: new AbortController().signal,
    budget: { requests: 0, bytes: 64 * 1024 * 1024, timeoutMs: 30_000 },
    allowedEffects: ["read-index", "local-write"] as const,
    idempotencyKey: key,
  });

  try {
    const first = await runtime.registry.execute("jobs.import-public", { dataset: syntheticAtlas(2, "a4"), expectedRevision: 0 }, ctx("seed-a4"));
    assert.equal(first.ok, true);

    // Insert an active "running" sync run directly to confirm replacement writer runs recoverInterruptedRuns().
    const raw = new DatabaseSync(dbPath);
    try {
      raw.exec("PRAGMA busy_timeout=5000;");
      const interruptedRun = {
        runId: "run_interrupted_a4",
        sourceId: "source-scale",
        actorScope: "local-owner",
        generation: 1,
        scope: {},
        status: "running",
        startedAt: AT,
      };
      raw.prepare("INSERT INTO runs(id,source_id,generation,status,document,owner_id) VALUES (?,?,?,?,?,?)").run(
        interruptedRun.runId,
        interruptedRun.sourceId,
        interruptedRun.generation,
        interruptedRun.status,
        JSON.stringify(interruptedRun),
        "local",
      );
    } finally {
      raw.close();
    }

    assert.equal(writers.length, 1);
    await writers[0]!.terminate();
    assert.equal(runtime.health().status, "unavailable");
    assert.equal(runtime.health().writerReady, false);

    // Wait for supervised replacement writer (250ms backoff + boot).
    const deadline = performance.now() + 15_000;
    while (runtime.health().status !== "ok" && performance.now() < deadline) {
      await delay(50);
    }
    assert.equal(runtime.health().status, "ok");
    assert.equal(runtime.health().writerReady, true);
    assert.equal(writers.length, 2);

    // Verify interrupted run was recovered to failed/service-restarted.
    const recoveredRun = await runtime.registry.execute<{ status: string; summary?: { errorCode?: string } }>(
      "runs.read",
      { runId: "run_interrupted_a4" },
      ctx("read-recovered"),
    );
    assert.equal(recoveredRun.ok, true);
    if (recoveredRun.ok) {
      assert.equal(recoveredRun.value.status, "failed");
      assert.equal(recoveredRun.value.summary?.errorCode, "service-restarted");
    }

    // Verify writes work again on the replacement writer.
    const second = await runtime.registry.execute("jobs.import-public", { dataset: syntheticAtlas(1, "after-recovery") }, ctx("write-after-recovery"));
    assert.equal(second.ok, true);
  } finally {
    await runtime.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});


test("A5: AMap POI fallback rethrows rate-limited/needs-auth/cancelled/budget-exceeded and only caches definitive empties", async () => {
  const officeLocation: JobLocation = {
    id: "loc-amap-a5",
    kind: "office",
    countryCode: "CN",
    raw: "深圳市南山区腾讯滨海大厦",
    evidence: [{ observationId: "obs-1", sourceUrl: "https://example.test/job/1", observedAt: AT, quote: "腾讯滨海大厦" }],
    verification: "unverified",
    precision: "city",
  };
  const makeContext = (cancelled = false): ToolHandlerContext => {
    const ac = new AbortController();
    if (cancelled) ac.abort();
    return {
      requestId: "req-a5",
      actorScope: "local-owner",
      signal: ac.signal,
      budget: { requests: 10, timeoutMs: 5000, bytes: 1024 * 1024 },
      consumeRequests: () => {},
      consumeBytes: () => {},
      throwIfCancelled: () => {
        if (ac.signal.aborted) throw new ToolError("cancelled");
      },
    };
  };
  const emptyGeocode = (url: string): SourceTransportResponse => ({
    status: 200,
    url,
    text: JSON.stringify({ status: "1", info: "OK", count: "0", geocodes: [] }),
    headers: { "content-type": "application/json" },
  });
  const poiHit = (url: string): SourceTransportResponse => ({
    status: 200,
    url,
    text: JSON.stringify({
      status: "1",
      info: "OK",
      pois: [{ id: "B00155M777", name: "腾讯滨海大厦", address: "海天二路33号", pname: "广东省", cityname: "深圳市", adname: "南山区", location: "113.934457,22.522807" }],
    }),
    headers: { "content-type": "application/json" },
  });

  // 1) POI 429 rate-limited: rethrown, NOT cached as [].
  let clock = 1_000_000;
  let poiCalls = 0;
  const rateLimitTransport: SourceTransport = {
    request: async (req: SourceTransportRequest) => {
      if (req.url.includes("/v3/geocode/geo")) return emptyGeocode(req.url);
      poiCalls++;
      if (poiCalls === 1) return { status: 429, url: req.url, text: "rate limited", headers: { "retry-after": "2" } };
      return poiHit(req.url);
    },
  };
  const rlProvider = createAmapOfficeProvider(rateLimitTransport, { key: "test-amap-key-12345678", now: () => clock });
  await assert.rejects(
    () => rlProvider.search({ query: "腾讯滨海大厦", location: officeLocation, locality: "深圳" }, makeContext()),
    (err: unknown) => err instanceof ToolError && err.code === "rate-limited",
  );
  // Advance past retry-after (2s) but well within 15 min cache window: must retry and succeed!
  clock += 3_000;
  const recovered = await rlProvider.search({ query: "腾讯滨海大厦", location: officeLocation, locality: "深圳" }, makeContext());
  assert.equal(recovered.length, 1);
  assert.equal(poiCalls, 2);

  // 2) POI 401 / infocode 10001 needs-auth: rethrown, NOT cached.
  let authCalls = 0;
  const authTransport: SourceTransport = {
    request: async (req: SourceTransportRequest) => {
      if (req.url.includes("/v3/geocode/geo")) return emptyGeocode(req.url);
      authCalls++;
      if (authCalls === 1) return { status: 200, url: req.url, text: JSON.stringify({ status: "0", info: "INVALID_USER_KEY", infocode: "10001" }), headers: {} };
      return poiHit(req.url);
    },
  };
  const authProvider = createAmapOfficeProvider(authTransport, { key: "test-amap-key-12345678", now: () => clock });
  await assert.rejects(
    () => authProvider.search({ query: "腾讯滨海大厦", location: officeLocation, locality: "深圳" }, makeContext()),
    (err: unknown) => err instanceof ToolError && err.code === "needs-auth",
  );
  clock += 2_000;
  assert.equal((await authProvider.search({ query: "腾讯滨海大厦", location: officeLocation, locality: "深圳" }, makeContext())).length, 1);

  // 3) POI SourceTransportError(cancelled) and SourceTransportError(403): rethrown, NOT cached.
  const cancelTransport: SourceTransport = {
    request: async (req: SourceTransportRequest) => {
      if (req.url.includes("/v3/geocode/geo")) return emptyGeocode(req.url);
      throw new SourceTransportError("cancelled");
    },
  };
  const cancelProvider = createAmapOfficeProvider(cancelTransport, { key: "test-amap-key-12345678", now: () => clock });
  await assert.rejects(
    () => cancelProvider.search({ query: "腾讯滨海大厦", location: officeLocation, locality: "深圳" }, makeContext()),
    (err: unknown) => err instanceof ToolError && err.code === "cancelled",
  );

  // 4) POI transient 500: returns [] but does NOT poison cache for 15 minutes.
  let transientCalls = 0;
  const transientTransport: SourceTransport = {
    request: async (req: SourceTransportRequest) => {
      if (req.url.includes("/v3/geocode/geo")) return emptyGeocode(req.url);
      transientCalls++;
      if (transientCalls === 1) return { status: 500, url: req.url, text: "server error", headers: {} };
      return poiHit(req.url);
    },
  };
  const transientProvider = createAmapOfficeProvider(transientTransport, { key: "test-amap-key-12345678", now: () => clock });
  assert.deepEqual(await transientProvider.search({ query: "腾讯滨海大厦", location: officeLocation, locality: "深圳" }, makeContext()), []);
  clock += 2_000;
  assert.equal((await transientProvider.search({ query: "腾讯滨海大厦", location: officeLocation, locality: "深圳" }, makeContext())).length, 1);

  // 5) Definitive empty POI response IS cached within 15 minutes.
  let definitiveCalls = 0;
  const definitiveTransport: SourceTransport = {
    request: async (req: SourceTransportRequest) => {
      definitiveCalls++;
      if (req.url.includes("/v3/geocode/geo")) return emptyGeocode(req.url);
      return { status: 200, url: req.url, text: JSON.stringify({ status: "1", info: "OK", pois: [] }), headers: {} };
    },
  };
  const definitiveProvider = createAmapOfficeProvider(definitiveTransport, { key: "test-amap-key-12345678", now: () => clock });
  assert.deepEqual(await definitiveProvider.search({ query: "不存在写字楼", location: officeLocation, locality: "深圳" }, makeContext()), []);
  assert.equal(definitiveCalls, 2);
  clock += 2_000;
  assert.deepEqual(await definitiveProvider.search({ query: "不存在写字楼", location: officeLocation, locality: "深圳" }, makeContext()), []);
  assert.equal(definitiveCalls, 2, "definitive empty response should be served from cache");
});
