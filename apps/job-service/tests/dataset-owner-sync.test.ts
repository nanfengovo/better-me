import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { type AtlasDataset, AtlasDatasetSchema } from "@better-me/opportunities";
import { startJobApplicationRuntime } from "../src/application-runtime.js";
import type { BackgroundEnrichmentStatus } from "../src/background-enrichment.js";
import type { BaselineResponse } from "../src/dataset-baseline-contract.js";
import type { DatasetSyncResponse } from "../src/dataset-sync-contract.js";
import { openJobRepository, type JobRepository } from "../src/repository.js";
import { applyDatasetDelta, DATASET_TABLES, datasetEntityId, emptyDatasetUpserts, type DatasetCursor } from "../src/dataset-sync-contract.js";
import { syntheticAtlas } from "./synthetic-atlas.js";

const a = "owner:alpha", b = "owner:beta";
const write = (idempotencyKey: string, expectedRevision: number, actorScope = a) => ({ idempotencyKey, expectedRevision, actorScope });
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "better-me-owner-sync-"));
  const path = join(directory, "jobs.sqlite"), writer = openJobRepository(path), reader = openJobRepository(path, { readOnly: true });
  t.after(async () => { reader.close(); writer.close(); await rm(directory, { recursive: true, force: true }); });
  await writer.importSnapshot(syntheticAtlas(5), write("seed", 0));
  return { path, writer, reader };
}

type State = { dataset: AtlasDataset; cursor: DatasetCursor; actorScope: string };
async function fromPages(reader: JobRepository, actorScope: string): Promise<State> {
  const initial = await reader.syncSnapshot({}, true, actorScope);
  assert.equal(initial.kind, "baseline-required");
  const rows = emptyDatasetUpserts();
  let page = await reader.readBaselinePage({}, actorScope);
  for (;;) {
    assert.equal(page.kind, "page");
    assert.deepEqual(page.cursor, initial.cursor);
    for (const table of DATASET_TABLES) (rows[table] as unknown[]).push(...page.rows[table]);
    if (!page.next) break;
    page = await reader.readBaselinePage({ page: page.next }, actorScope);
  }
  for (const table of DATASET_TABLES) rows[table].sort((x, y) => datasetEntityId(table, x) < datasetEntityId(table, y) ? -1 : 1);
  return { actorScope, dataset: AtlasDatasetSchema.parse({ ...rows, schemaVersion: 1, revision: initial.cursor.revision }), cursor: initial.cursor };
}
async function advance(reader: JobRepository, state: State) {
  const result = await reader.syncSnapshot({ cursor: state.cursor }, true, state.actorScope);
  assert.equal(result.kind, "delta");
  assert.deepEqual(result, await reader.syncSnapshot({ cursor: state.cursor }, false, state.actorScope), "retry either endpoint");
  const next = applyDatasetDelta(state.dataset, state.cursor, result);
  assert.deepEqual(next, await reader.readSnapshot({ actorScope: state.actorScope }));
  state.dataset = next; state.cursor = result.to;
  assert.equal((await reader.syncSnapshot({ cursor: result.to }, true, state.actorScope)).kind, "unchanged");
  return result;
}

test("owner page baselines advance across imports, private office confirmation, merge, split and revocation", async t => {
  const { reader, writer } = await fixture(t);
  const one = await fromPages(reader, a), two = await fromPages(reader, b);
  assert.notEqual(one.cursor.epoch, two.cursor.epoch);
  const location = one.dataset.locations[1]!, job = one.dataset.jobs[1]!, target = one.dataset.jobs[2]!;
  const input = { jobId: job.id, locationId: location.id, expectedRevision: 1, reason: "Synthetic office",
    proposal: { basis: "manual-user-confirmation" as const, countryCode: "CN", formattedAddress: "上海 Synthetic Road 123", streetAddress: "Synthetic Road 123",
      evidenceUrl: one.dataset.listings[1]!.canonicalUrl!, coordinates: { latitude: 31.2, longitude: 121.5, coordinateSystem: "WGS84" as const }, coordinateMeaning: "building" as const } };
  const preview = await writer.previewOfficeConfirmation(input, { actorScope: a });
  const shared = await reader.readSnapshot({ actorScope: a });
  const office = await writer.confirmOfficeAddress({ ...input, reviewed: true, previewFingerprint: preview.previewFingerprint }, write("office", 1));
  assert.equal((await advance(reader, one)).upserts.locations[0]!.officeResolution?.decisionId, office.decisionId);
  const withOffice = await reader.readSnapshot({ actorScope: a });
  assert.deepEqual(withOffice, await writer.readSnapshot({ actorScope: a }));
  assert.equal(withOffice.snapshots[0], shared.snapshots[0], "a location overlay must retain unchanged evidence rows");
  assert.equal(withOffice.jobs[0], shared.jobs[0], "an unrelated job should retain its frozen identity");
  const empty = await advance(reader, two);
  assert.ok(DATASET_TABLES.every(table => !empty.upserts[table].length && !empty.deletes[table].length));
  const merge = await writer.mergeJobs({ targetJobId: target.id, sourceJobId: job.id, companyIdentityConfirmed: true, reason: "Synthetic overlap" }, write("merge", 2));
  const merged = await advance(reader, one);
  assert.deepEqual(one.dataset, await writer.readSnapshot({ actorScope: a }));
  assert.deepEqual(merged.deletes.jobs, [job.id]);
  assert.equal(merged.upserts.listings[0]!.canonicalJobId, target.id);
  await writer.importSnapshot(syntheticAtlas(1, "added"), write("added", 3, b));
  await writer.importSnapshot(syntheticAtlas(1, "added-two"), write("added-two", 4, b));
  assert.equal((await advance(reader, one)).upserts.jobs.length, 2);
  const unrelated = await advance(reader, two);
  assert.equal(unrelated.upserts.jobs.length, 2);
  assert.equal(unrelated.deletes.jobs.length, 0);
  assert.ok(!JSON.stringify(unrelated).includes(office.decisionId));
  await writer.revokeMerge({ decisionId: merge.decision.id, reason: "Synthetic split" }, write("split", 5));
  assert.ok((await advance(reader, one)).upserts.jobs.some(row => row.id === job.id));
  await writer.revokeOfficeAddress({ jobId: job.id, locationId: location.id, decisionId: office.decisionId,
    expectedRevision: 6, reviewed: true, reason: "Undo confirmation" }, write("undo", 6));
  assert.deepEqual((await advance(reader, one)).upserts.locations, [location]);
  await advance(reader, two);
  assert.deepEqual(one.dataset, two.dataset);
});

test("owner delta refuses mismatched, ahead, expired, restarted and evicted cursors", async t => {
  const { path, reader, writer } = await fixture(t);
  const { cursor } = await fromPages(reader, a);
  const wrong = await reader.syncSnapshot({ cursor }, true, b);
  assert.equal(wrong.kind, "baseline-required");
  assert.equal(wrong.reason, "store-changed");
  const future = await reader.syncSnapshot({ cursor: { ...cursor, revision: 999 } }, true, a);
  assert.equal(future.kind, "baseline-required");
  assert.equal(future.reason, "cursor-ahead");
  await writer.importSnapshot(syntheticAtlas(1, "post"), write("post", 1));
  const restarted = openJobRepository(path, { readOnly: true });
  try {
    assert.equal((await restarted.syncSnapshot({ cursor }, true, a)).kind, "baseline-required");
    const replacement = await restarted.syncSnapshot({ cursor }, false, a);
    assert.equal(replacement.kind, "snapshot");
    assert.deepEqual(replacement.dataset, await reader.readSnapshot({ actorScope: a }));
  } finally { restarted.close(); }
  for (let i = 0; i < 12; i++) await reader.syncSnapshot({}, false, "owner:evict-" + i);
  assert.equal((await reader.syncSnapshot({ cursor }, true, a)).kind, "baseline-required");
  const reset = await fromPages(reader, a);
  await writer.importSnapshot(syntheticAtlas(1, "another"), write("another", 2));
  const raw = new DatabaseSync(path);
  try { raw.exec("UPDATE metadata SET value='3' WHERE key='sync_floor'"); }
  finally { raw.close(); }
  const expired = await reader.syncSnapshot({ cursor: reset.cursor }, true, a);
  assert.equal(expired.kind, "baseline-required");
  assert.equal(expired.reason, "cursor-expired");
});

test("an oversized owner delta requests a fresh baseline without sending a partial graph", async t => {
  const { reader, writer } = await fixture(t);
  const { cursor } = await fromPages(reader, b);
  await writer.importSnapshot(syntheticAtlas(700, "bulk"), write("bulk", 1));
  const response = await reader.syncSnapshot({ cursor }, true, b);
  assert.equal(response.kind, "baseline-required");
  assert.equal(response.reason, "delta-too-large");
  const state = await fromPages(reader, b);
  await writer.importSnapshot(syntheticAtlas(1, "after-reset"), write("after-reset", 2));
  assert.equal((await advance(reader, state)).upserts.jobs.length, 1);
});

test("owner sync detects same-revision projected edits without invalidating an unrelated WAL change", async t => {
  const { reader, path } = await fixture(t);
  const state = await fromPages(reader, a);
  const raw = new DatabaseSync(path);
  try {
    raw.exec("CREATE TABLE synthetic_metadata(value TEXT)");
    assert.equal((await reader.syncSnapshot({ cursor: state.cursor }, true, a)).kind, "unchanged");
    raw.exec("UPDATE base_jobs SET document=json_set(document, '$.title.value', 'Revised public source')");
    const stale = await reader.syncSnapshot({ cursor: state.cursor }, true, a);
    assert.equal(stale.kind, "baseline-required");
    assert.notEqual(stale.cursor.epoch, state.cursor.epoch);
    const fresh = await fromPages(reader, a);
    assert.equal(fresh.dataset.jobs[0]!.title.value, "Revised public source");
    raw.exec("UPDATE base_jobs SET document=json_set(document, '$.companyId', 'missing')");
    await assert.rejects(reader.syncSnapshot({ cursor: fresh.cursor }, true, a));
  } finally { raw.close(); }
});

test("owner sync enforces the byte limit even for a small number of changed rows", async t => {
  const { reader, writer } = await fixture(t);
  const { cursor } = await fromPages(reader, a);
  const incoming = syntheticAtlas(30, "large");
  const text = "Long synthetic description. ".repeat(2700);
  const digest = createHash("sha256").update(text).digest("hex");
  for (const row of incoming.jobs) row.description = text;
  for (const row of incoming.snapshots) { row.text = text; row.contentHash = digest; }
  for (const row of incoming.observations) row.contentHash = digest;
  await writer.importSnapshot(incoming, write("bytes", 1));
  const response = await reader.syncSnapshot({ cursor }, true, a);
  assert.equal(response.kind, "baseline-required");
  assert.equal(response.reason, "delta-too-large");
});

test("two clients straddling location enrichment converge without downloading another baseline", async t => {
  const { reader, writer } = await fixture(t);
  const base = await fromPages(reader, a);
  await writer.importSnapshot(syntheticAtlas(1, "pending"), write("pending", 1, b));
  const early = await reader.syncSnapshot({ cursor: base.cursor }, true, a);
  assert.equal(early.kind, "delta");
  assert.deepEqual(early.upserts.jobs.map(job => job.id), ["job-pending-0"]);
  const partial = applyDatasetDelta(base.dataset, base.cursor, early);
  assert.equal(partial.locations.find(loc => loc.id === "location-pending-0")?.regionId, undefined);

  // Commit the enrichment between the two reads instead of depending on timer order.
  const batch = await writer.processEnrichmentBatch({ actorScope: b });
  assert.equal(batch.completed, 1);
  const late = await reader.syncSnapshot({ cursor: base.cursor }, false, a);
  assert.equal(late.kind, "delta");
  assert.ok(late.to.revision > early.to.revision);
  assert.equal(late.to.revision, batch.revision);
  const catchUp = await reader.syncSnapshot({ cursor: early.to }, true, a);
  assert.equal(catchUp.kind, "delta");
  assert.deepEqual(catchUp.to, late.to);
  assert.deepEqual(catchUp.upserts.jobs, []);
  assert.deepEqual(catchUp.upserts.locations.map(loc => [loc.id, loc.regionId]), [["location-pending-0", "CN-SH"]]);
  const expected = await writer.readSnapshot({ actorScope: a });
  assert.deepEqual(applyDatasetDelta(partial, early.to, catchUp), expected);
  assert.deepEqual(applyDatasetDelta(base.dataset, base.cursor, late), expected);
});

test("a real owner baseline and concurrent retry use the same worker after two imports", async () => {
  const directory = await mkdtemp(join(tmpdir(), "better-me-owner-worker-"));
  const runtime = await startJobApplicationRuntime({ databasePath: join(directory, "jobs.sqlite"), config: { dataDirectory: directory, allowedOrigins: [] } });
  let request = 0;
  const call = async <T>(tool: string, input: object, actorScope = a) => {
    const requestId = "synthetic-" + ++request;
    const result = await runtime.registry.execute<T>(tool, input, {
      actorScope, requestId, idempotencyKey: requestId, signal: new AbortController().signal,
      allowedEffects: ["read-index", "local-write"], budget: { requests: 0, bytes: 2_000_000, timeoutMs: 15000 },
    });
    assert.equal(result.ok, true);
    return result.value;
  };
  // Equality between independent requests requires a stable target revision.
  // Wait for the importing owner's queue, including work leased by the writer.
  const importAndSettle = async (dataset: AtlasDataset, actorScope: string) => {
    await call("jobs.import-public", { dataset }, actorScope);
    const deadline = performance.now() + 15000;
    for (;;) {
      const status = await call<BackgroundEnrichmentStatus>("enrichment.status", {}, actorScope);
      assert.equal(status.failed, 0);
      if (!status.pending && !status.running) return status.revision;
      assert.ok(performance.now() < deadline, "source normalization did not finish");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  try {
    const initialRevision = await importAndSettle(syntheticAtlas(5), a);
    const first = await call<BaselineResponse>("jobs.baseline-page", {});
    assert.equal(first.kind, "page");
    assert.equal(first.cursor.revision, initialRevision);
    let page = first;
    while (page.next) {
      const response = await call<BaselineResponse>("jobs.baseline-page", { page: page.next });
      assert.equal(response.kind, "page");
      assert.deepEqual(response.cursor, first.cursor);
      page = response;
    }
    await call("jobs.baseline-close", { session: first.session });
    let cursor = first.cursor;
    for (const prefix of ["one", "two"]) {
      const revision = await importAndSettle(syntheticAtlas(1, prefix), b);
      const [delta, replay, other] = await Promise.all([
        call<DatasetSyncResponse>("jobs.sync-pages", { cursor }),
        call<DatasetSyncResponse>("jobs.sync-public", { cursor }),
        call<DatasetSyncResponse>("jobs.sync-pages", { cursor }, b),
      ]);
      assert.equal(delta.kind, "delta");
      assert.equal(delta.to.revision, revision);
      assert.deepEqual(replay, delta);
      assert.equal(other.kind, "baseline-required");
      assert.deepEqual(delta.upserts.jobs.map(row => row.id), ["job-" + prefix + "-0"]);
      cursor = delta.to;
    }
  } finally { await runtime.shutdown(); await rm(directory, { recursive: true, force: true }); }
});

test("a single owner edit over 128,000 entities stays incremental and preserves retry and deletion", async () => {
  const { createOwnerDatasetSync } = await import("../src/owner-dataset-sync.js");
  const owner = createOwnerDatasetSync();
  let dataset = syntheticAtlas(21_334);
  const projection = { ownerId: "fixture", snapshot: () => dataset };
  const raw = { epoch: "a".repeat(32), revision: 0 };
  const { cursor } = owner.baseline(raw, projection);
  dataset = { ...dataset };
  assert.equal(owner.read({ cursor }, true, projection, raw, 0).kind, "unchanged");
  dataset = { ...dataset, revision: 1, jobs: dataset.jobs.slice() };
  dataset.jobs[5] = { ...dataset.jobs[5]!, description: "edited" };
  const next = { ...raw, revision: 1 };
  const result = owner.read({ cursor }, true, projection, next, 0);
  assert.equal(result.kind, "delta");
  assert.deepEqual(result.upserts.jobs, [dataset.jobs[5]]);
  assert.deepEqual(owner.read({ cursor }, true, projection, next, 0), result);
  const deleted = dataset.jobs[5]!.id;
  dataset = { ...dataset, revision: 2, jobs: dataset.jobs.filter(job => job.id !== deleted) };
  const last = owner.read({ cursor: result.to }, true, projection, { ...raw, revision: 2 }, 0);
  assert.equal(last.kind, "delta");
  assert.deepEqual(last.deletes.jobs, [deleted]);
});

test("a small import advances the frozen owner base without scanning every document", async t => {
  const { reader, writer } = await fixture(t);
  const original = DatabaseSync.prototype.prepare;
  const scans: string[] = [];
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql.includes(" AS snapshot_rows")) scans.push(sql);
    return original.call(this, sql);
  });
  const state = await fromPages(reader, a);
  assert.ok(scans.length);
  await writer.importSnapshot(syntheticAtlas(1, "next"), write("next", 1, b));
  scans.length = 0;
  const delta = await advance(reader, state);
  assert.equal(delta.upserts.jobs.length, 1);
  assert.deepEqual(scans, []);
  assert.deepEqual(state.dataset, await writer.readSnapshot({ actorScope: a }));
});

test("base-only job versions survive a matching canonical enrichment revision", async t => {
  const { reader, writer } = await fixture(t);
  await writer.importSnapshot(syntheticAtlas(1, "source-version"), write("source-version", 1, b));
  const batch = await writer.processEnrichmentBatch({ actorScope: b });
  assert.equal(batch.completed, 1);
  const state = await fromPages(reader, a);
  const job = state.dataset.jobs.find(row => row.id === "job-source-version-0")!;
  const canonical = (await writer.readSnapshot()).jobs.find(row => row.id === job.id)!;
  assert.ok(canonical.revision > job.revision);
  const update = syntheticAtlas(0);
  update.jobs = [{ ...job, revision: canonical.revision }];
  await writer.importSnapshot(update, write("source-refresh", batch.revision, b));
  const result = await advance(reader, state);
  assert.deepEqual(result.upserts.jobs, update.jobs);
  assert.deepEqual(state.dataset, await writer.readSnapshot({ actorScope: a }));
});
