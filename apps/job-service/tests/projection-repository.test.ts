import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deriveEntityId, queryJobs, type SourceDefinition } from "@better-me/opportunities";
import { type SourceJobRecord, type SourcePage } from "@better-me/source-adapters";
import { openJobRepository, type JobRepository } from "../src/repository.ts";
import { emptyDelta, OFFICIAL_DISCOVERY_SOURCE_ID, projectSourcePage, sourceProjectionSelection, type SourceProjectionOptions } from "../src/projection.ts";

const source: SourceDefinition = {
  sourceId: "projection-source", name: "合成投影来源", adapterId: "synthetic", adapterVersion: "1", capabilities: ["list-jobs"], runtime: ["local-service"], entityType: "job-posting", enabled: true, status: "active", remoteFilters: [],
  endpointPolicy: { allowedHosts: ["careers.example.test"], allowedPathPrefixes: ["/"], requireHttps: true, allowRedirects: false, maxRedirects: 0 }, attribution: { label: "合成来源", usage: "metadata", requiresAttribution: true }, refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 100, maxPages: 10, requestsPerMinute: 30 },
};
const actorScope = "local-ui:projection-test";
// Keep repository commit timestamps within the fixture's observation timeline.
const fixtureNow = () => "2026-10-18T00:00:00.000Z";
function record(id: string, city: string): SourceJobRecord {
  return { entityType: "job-posting", sourceRecordId: id, url: `https://careers.example.test/jobs/${id}`, title: "同名合成软件工程师", companyName: "合成同公司", description: `合成公开职责 ${city}，TypeScript 与测试。`, locations: [{ raw: `中国 ${city}`, countryCode: "CN", city }], compensations: [], workMode: "on-site", employmentType: "social", remoteEligibleRegions: [], availability: "unknown", completeness: "detail", evidence: [], warnings: [] };
}
function page(records: SourceJobRecord[], observedAt: string): SourcePage {
  return { records, observedAt, coverage: { complete: true, partial: false, fetchedRecords: records.length, appliedFilters: [], ignoredFilters: [] }, warnings: [] };
}
async function withRepository(task: (repo: JobRepository) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "better-me-project-repository-test-"));
  const repo = openJobRepository(join(dir, "jobs.sqlite"), { now: fixtureNow });
  try {
    const seed = emptyDelta(); seed.sources = [source];
    await repo.importSnapshot(seed, { actorScope, idempotencyKey: "seed" });
    await task(repo);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
}

test("an official job saved before enabling its employer reuses the exact URL on the first source refresh", async () => {
  for (const adapterId of ["smartrecruiters", "jobposting-jsonld", "eightfold-pcs"]) {
    await withRepository(async repo => {
      const imported = { ...source, sourceId: OFFICIAL_DISCOVERY_SOURCE_ID, adapterId: "official-job-discovery" };
      const companyBoard = { ...source, sourceId: "company-board", adapterId };
      const job = record("job-16", "上海"), saved = { ...job };
      delete saved.sourceRecordId;
      const before = await repo.readSnapshot();
      const first = await projectSourcePage(before, imported, page([saved], fixtureNow()), "first");
      await repo.importSnapshot(first.delta, { actorScope, idempotencyKey: "import-first" });
      const other = { ...job, sourceRecordId: "job-17", url: job.url + "-other" };
      const refresh = page([job, other], fixtureNow());
      const selection = await sourceProjectionSelection(companyBoard, refresh);
      const existing = await repo.readProjectionSnapshot(selection);
      const collected = await projectSourcePage(existing, companyBoard, refresh, "refresh");
      await repo.importSnapshot(collected.delta, { actorScope, idempotencyKey: "source-refresh" });
      const all = await repo.readSnapshot();
      assert.equal(all.jobs.length, 2);
      assert.equal(all.jobs.find(j => j.id === first.delta.jobs[0]!.id)?.listingIds.length, 2);
    });
  }
});
async function applyPage(repo: JobRepository, records: SourceJobRecord[], key: string, observedAt: string, runId?: string, options?: SourceProjectionOptions) {
  const run = runId ?? (await repo.startRun({ sourceId: source.sourceId, scope: {}, actorScope, idempotencyKey: `${key}.start` })).runId;
  const before = await repo.readSnapshot();
  const projection = await projectSourcePage(before, source, page(records, observedAt), run, options);
  const receipt = await repo.importSnapshot(projection.delta, { actorScope, idempotencyKey: key, expectedRevision: before.revision, runId: run });
  return { projection, receipt, runId: run };
}
test("real projection+SQLite repeated runs keep identities/snapshots and distinct same-title cities, while changed JD appends history", async () => {
  const dir = await mkdtemp(join(tmpdir(), "better-me-project-repository-test-"));
  const repo = openJobRepository(join(dir, "jobs.sqlite"), { now: fixtureNow });
  try {
    const seed = emptyDelta(); seed.sources = [source];
    await repo.importSnapshot(seed, { actorScope, idempotencyKey: "seed" });
    const entries = [record("shanghai-42", "上海"), record("beijing-43", "北京")];
    async function refresh(key: string, entries: SourceJobRecord[], date: string) {
      const run = await repo.startRun({ sourceId: source.sourceId, scope: {}, actorScope, idempotencyKey: key });
      const before = await repo.readSnapshot();
      const projection = await projectSourcePage(before, source, page(entries, date), run.runId);
      const receipt = await repo.importSnapshot(projection.delta, { actorScope, idempotencyKey: `${key}.page-1`, expectedRevision: before.revision, runId: run.runId });
      await repo.finishRun(run.runId, { actorScope, status: "completed", summary: { records: entries.length, pages: 1, added: receipt.counts.newJobs, changed: receipt.counts.updatedJobs } });
      return { receipt, projection };
    }
    const first = await refresh("first", entries, "2026-10-18T00:00:00.000Z");
    assert.equal(first.receipt.counts.newJobs, 2);
    const initial = await repo.readSnapshot();
    assert.equal(initial.jobs.length, 2); assert.equal(initial.snapshots.length, 2); assert.equal(initial.companies.length, 1);
    const jobIds = initial.jobs.map((job) => job.id).sort(); const snapshotIds = initial.snapshots.map((snapshot) => snapshot.id).sort();
    assert.equal(new Set(initial.jobs.map((job) => job.locationIds[0])).size, 2);
    const second = await refresh("second", entries, "2026-10-19T00:00:00.000Z");
    const unchanged = await repo.readSnapshot();
    assert.deepEqual(unchanged.jobs.map((job) => job.id).sort(), jobIds);
    assert.deepEqual(unchanged.snapshots.map((snapshot) => snapshot.id).sort(), snapshotIds);
    assert.equal(unchanged.observations.length, 4); assert.equal(second.receipt.counts.newJobs, 0); assert.equal(second.receipt.counts.newSnapshots, 0);
    assert.equal(second.projection.unchangedJobs, 2);
    const modified = structuredClone(entries); modified[0]!.description += " JD新增明确职责，不改旧快照。";
    const third = await refresh("third", modified, "2026-10-20T00:00:00.000Z");
    const changed = await repo.readSnapshot();
    assert.deepEqual(changed.jobs.map((job) => job.id).sort(), jobIds);
    assert.equal(changed.snapshots.length, 3); assert.equal(changed.observations.length, 6); assert.equal(third.receipt.counts.updatedJobs, 1);
    for (const snapshot of initial.snapshots) assert.deepEqual(changed.snapshots.find((value) => value.id === snapshot.id), snapshot);
    for (const listing of changed.listings) assert.equal(listing.observationIds.length, 3);
    const adoptedOldSnapshot = initial.jobs.find((job) => job.description.includes("上海"))!.selectedSnapshotId;
    assert.ok(changed.snapshots.some((snapshot) => snapshot.id === adoptedOldSnapshot));
    assert.notEqual(changed.jobs.find((job) => job.description.includes("新增"))!.selectedSnapshotId, adoptedOldSnapshot);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});

test("overlapping pages in one run reuse observations while a changed JD appends a distinct immutable observation", async () => {
  await withRepository(async (repo) => {
    const entry = record("overlap-42", "上海");
    const first = await applyPage(repo, [entry], "page-1", "2026-10-18T00:00:00.000Z");
    const before = await repo.readSnapshot();
    const overlap = await applyPage(repo, [entry, structuredClone(entry)], "page-2", "2026-10-18T00:01:00.000Z", first.runId);
    const identical = await repo.readSnapshot();
    assert.equal(overlap.receipt.counts.newObservations, 0);
    assert.equal(overlap.receipt.counts.newSnapshots, 0);
    assert.equal(identical.observations.length, 1);
    assert.equal(identical.snapshots.length, 1);
    assert.deepEqual(identical.observations, before.observations);
    const revised = { ...entry, description: `${entry.description} 本页发现新增职责。` };
    const changed = await applyPage(repo, [revised], "page-3", "2026-10-18T00:02:00.000Z", first.runId);
    const after = await repo.readSnapshot();
    assert.equal(changed.receipt.counts.newObservations, 1);
    assert.equal(changed.receipt.counts.newSnapshots, 1);
    assert.equal(changed.receipt.counts.updatedJobs, 1);
    assert.equal(after.observations.length, 2);
    assert.equal(after.snapshots.length, 2);
    assert.equal(after.listings[0]!.observationIds.length, 2);
    assert.deepEqual(after.snapshots.find((item) => item.id === before.snapshots[0]!.id), before.snapshots[0]);
    assert.notEqual(after.jobs[0]!.selectedSnapshotId, before.jobs[0]!.selectedSnapshotId);
  });
});

test("remote regions are not offices and absent source fields preserve prior location, salary, eligibility and JD", async () => {
  await withRepository(async (repo) => {
    const entry: SourceJobRecord = {
      ...record("remote-42", "上海"), workMode: "remote", remoteEligibleRegions: ["中国大陆"],
      compensations: [{ raw: "人民币税前月薪 20,000–30,000，13薪", currency: "CNY", period: "month", min: 20_000, max: 30_000, tax: "gross", kind: "base", monthsPerYear: 13 }],
    };
    await applyPage(repo, [entry], "remote-first", "2026-10-18T00:00:00.000Z");
    const initial = await repo.readSnapshot();
    assert.equal(initial.locations[0]!.kind, "remote-region");
    const absent: SourceJobRecord = { ...entry, locations: [], compensations: [], remoteEligibleRegions: [], workMode: "unknown", employmentType: "unknown", completeness: "excerpt" };
    delete absent.description;
    await applyPage(repo, [absent], "remote-absent", "2026-10-19T00:00:00.000Z");
    const retained = await repo.readSnapshot();
    assert.deepEqual(retained.jobs, initial.jobs);
    assert.deepEqual(retained.listings[0]!.locationIds, initial.listings[0]!.locationIds);
    assert.deepEqual(retained.listings[0]!.compensationIds, initial.listings[0]!.compensationIds);
    assert.deepEqual(retained.jobs[0]!.remoteEligibleRegions, ["中国大陆"]);
    assert.equal(retained.jobs[0]!.selectedSnapshotId, initial.jobs[0]!.selectedSnapshotId);
    assert.equal(retained.snapshots.length, 1);
    await applyPage(repo, [{ ...entry, workMode: "unknown" }], "remote-unknown", "2026-10-20T00:00:00.000Z");
    const unknownMode = await repo.readSnapshot();
    assert.equal(unknownMode.locations.length, 1);
    assert.equal(unknownMode.locations[0]!.kind, "remote-region");
    assert.deepEqual(unknownMode.jobs[0]!.locationIds, initial.jobs[0]!.locationIds);
    assert.equal(unknownMode.jobs[0]!.workMode, "remote");
  });
});

test("a stable listing cannot silently adopt a different employer identity", async () => {
  await withRepository(async (repo) => {
    const entry = record("identity-42", "上海");
    await applyPage(repo, [entry], "identity-first", "2026-10-18T00:00:00.000Z");
    const initial = await repo.readSnapshot();
    await assert.rejects(
      projectSourcePage(initial, source, page([{ ...entry, companyName: "另一个无关雇主" }], "2026-10-19T00:00:00.000Z"), "identity-next-run"),
      (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === "source-changed"),
    );
    assert.deepEqual(await repo.readSnapshot(), initial);
    const sameEmployer = { ...entry, companyName: " 合成同公司 " };
    const compatible = await projectSourcePage(initial, source, page([sameEmployer], "2026-10-19T00:00:00.000Z"), "identity-next-run");
    assert.equal(compatible.delta.companies.length, 0);
    assert.equal(compatible.delta.jobs[0]!.companyId, initial.jobs[0]!.companyId);
  });
});

test("duplicate source locations, salaries and remote regions normalize to valid unique public references", async () => {
  await withRepository(async (repo) => {
    const entry = record("duplicates-42", "上海");
    const salary: SourceJobRecord["compensations"][number] = { raw: "年薪人民币 300,000", currency: "CNY", period: "year", min: 300_000, max: 300_000, tax: "gross", kind: "base" };
    entry.locations.push(structuredClone(entry.locations[0]!));
    entry.compensations = [salary, structuredClone(salary)];
    entry.remoteEligibleRegions = ["中国大陆", "中国大陆"];
    entry.workMode = "remote";
    await applyPage(repo, [entry], "duplicates", "2026-10-18T00:00:00.000Z");
    const actual = await repo.readSnapshot();
    assert.equal(actual.locations.length, 1);
    assert.equal(actual.compensations.length, 1);
    assert.equal(actual.listings[0]!.locationIds!.length, 1);
    assert.equal(actual.listings[0]!.compensationIds!.length, 1);
    assert.deepEqual(actual.jobs[0]!.remoteEligibleRegions, ["中国大陆"]);
  });
});

test("host-selected reviewed-browser provenance stays parser/browser and unverified without changing source defaults", async () => {
  await withRepository(async (repo) => {
    await applyPage(repo, [record("source-default", "上海")], "default", "2026-10-18T00:00:00.000Z");
    const ordinary = await repo.readSnapshot();
    assert.equal(ordinary.jobs[0]!.title.method, "source-structured");
    assert.equal(ordinary.snapshots[0]!.extractionMethod, "source-structured");
    await applyPage(repo, [{ ...record("reviewed-card", "北京"), completeness: "excerpt" }], "reviewed", "2026-10-19T00:00:00.000Z", undefined, { mode: "user-reviewed-browser" });
    const reviewed = await repo.readSnapshot();
    const listing = reviewed.listings.find((item) => item.sourceRecordId === "reviewed-card")!;
    const job = reviewed.jobs.find((item) => item.id === listing.canonicalJobId)!;
    const snapshot = reviewed.snapshots.find((item) => item.id === job.selectedSnapshotId)!;
    assert.equal(job.title.method, "parser");
    assert.equal(job.title.verification, "unverified");
    assert.equal(job.status, "unknown");
    assert.equal(snapshot.extractionMethod, "browser");
    assert.equal(snapshot.completeness, "excerpt");
    assert.equal(reviewed.observations.find((item) => item.id === snapshot.observationId)!.result, "partial");
    assert.equal(reviewed.locations.find((item) => job.locationIds.includes(item.id))!.verification, "unverified");
  });
});

test("a later reviewed card updates its parsed title while retaining a genuine manual title override", async () => {
  await withRepository(async (repo) => {
    const entry = { ...record("reviewed-title", "上海"), completeness: "excerpt" as const };
    await applyPage(repo, [entry], "reviewed-title-first", "2026-10-18T00:00:00.000Z", undefined, { mode: "user-reviewed-browser" });
    const initial = await repo.readSnapshot();
    const updated = { ...entry, title: "原站后来更新的高级工程师标题", description: "原站更新后的岗位卡片摘要。" };
    await applyPage(repo, [updated], "reviewed-title-next", "2026-10-19T00:00:00.000Z", undefined, { mode: "user-reviewed-browser" });
    const latest = await repo.readSnapshot();
    assert.equal(latest.jobs[0]!.title.value, updated.title);
    assert.equal(latest.jobs[0]!.title.method, "parser");
    assert.equal(latest.jobs[0]!.title.verification, "unverified");
    assert.equal(latest.jobs[0]!.title.revision, initial.jobs[0]!.title.revision + 1);
    assert.notDeepEqual(latest.jobs[0]!.title.evidence, initial.jobs[0]!.title.evidence);

    const manual = emptyDelta(latest.revision);
    manual.jobs = [{ ...latest.jobs[0]!, title: { ...latest.jobs[0]!.title, value: "用户明确手工覆盖的标题", method: "manual", revision: latest.jobs[0]!.title.revision + 1 },
      revision: latest.jobs[0]!.revision + 1, updatedAt: "2026-10-20T00:00:00.000Z" }];
    await repo.importSnapshot(manual, { actorScope, idempotencyKey: "manual-title-override", expectedRevision: latest.revision });
    const overridden = await repo.readSnapshot();
    await applyPage(repo, [{ ...updated, title: "又一次更新的外部标题" }], "reviewed-after-manual", "2026-10-21T00:00:00.000Z", undefined, { mode: "user-reviewed-browser" });
    const retained = await repo.readSnapshot();
    assert.deepEqual(retained.jobs[0]!.title, overridden.jobs[0]!.title);
    assert.equal(retained.jobs[0]!.title.value, "用户明确手工覆盖的标题");
    assert.equal(retained.observations.length, overridden.observations.length + 1);
  });
});

test("later source and reviewed-browser excerpts append evidence while preserving the selected complete JD", async () => {
  for (const mode of ["source", "user-reviewed-browser"] as const) {
    await withRepository(async (repo) => {
      const entry = record(`complete-${mode}`, "上海");
      await applyPage(repo, [entry], "full-detail", "2026-10-18T00:00:00.000Z");
      const initial = await repo.readSnapshot();
      const excerpt: SourceJobRecord = { ...entry, description: "本次搜索卡片仅含简短职责摘录。", completeness: "excerpt" };
      const result = await applyPage(repo, [excerpt], "later-card", "2026-10-19T00:00:00.000Z", undefined, { mode });
      const actual = await repo.readSnapshot();
      assert.equal(actual.jobs[0]!.description, entry.description);
      assert.equal(actual.jobs[0]!.selectedSnapshotId, initial.jobs[0]!.selectedSnapshotId);
      assert.equal(result.receipt.counts.newSnapshots, 1);
      assert.equal(result.receipt.counts.newObservations, 1);
      assert.equal(result.receipt.counts.updatedJobs, 0);
      assert.equal(actual.snapshots.length, 2);
      const newObservation = actual.observations.find((item) => item.completeness === "excerpt")!;
      assert.equal(actual.snapshots.find((item) => item.id === newObservation.snapshotId)!.text, excerpt.description);
      assert.equal(newObservation.result, "partial");
    });
  }
});

test("same text at different completeness creates separate immutable snapshots and only upgrades the selected JD", async () => {
  await withRepository(async (repo) => {
    const complete = record("same-text", "上海");
    await applyPage(repo, [{ ...complete, completeness: "excerpt" }], "first-card", "2026-10-18T00:00:00.000Z");
    const initial = await repo.readSnapshot();
    assert.equal(initial.snapshots[0]!.completeness, "excerpt");
    const full = await applyPage(repo, [complete], "full-read", "2026-10-19T00:00:00.000Z");
    const upgraded = await repo.readSnapshot();
    assert.equal(full.receipt.counts.newSnapshots, 1);
    assert.equal(upgraded.snapshots.length, 2);
    assert.notEqual(upgraded.jobs[0]!.selectedSnapshotId, initial.jobs[0]!.selectedSnapshotId);
    assert.equal(upgraded.snapshots.find((item) => item.id === upgraded.jobs[0]!.selectedSnapshotId)!.completeness, "detail");
    const again = await applyPage(repo, [{ ...complete, completeness: "excerpt" }], "repeat-card", "2026-10-20T00:00:00.000Z");
    const retained = await repo.readSnapshot();
    assert.equal(again.receipt.counts.newSnapshots, 0);
    assert.equal(retained.jobs[0]!.selectedSnapshotId, upgraded.jobs[0]!.selectedSnapshotId);
    assert.deepEqual(retained.snapshots.find((item) => item.id === initial.snapshots[0]!.id), initial.snapshots[0]);
  });
});

test("same text with different host provenance keeps distinct observations and snapshots within one run", async () => {
  await withRepository(async (repo) => {
    const entry = { ...record("provenance", "上海"), completeness: "excerpt" as const };
    const first = await applyPage(repo, [entry], "source-page", "2026-10-18T00:00:00.000Z");
    const next = await applyPage(repo, [entry], "reviewed-page", "2026-10-18T00:01:00.000Z", first.runId, { mode: "user-reviewed-browser" });
    const actual = await repo.readSnapshot();
    assert.equal(next.receipt.counts.newSnapshots, 1);
    assert.equal(next.receipt.counts.newObservations, 1);
    assert.deepEqual(actual.snapshots.map((item) => item.extractionMethod).sort(), ["browser", "source-structured"]);
    assert.equal(actual.observations.length, 2);
    assert.equal(new Set(actual.observations.map((item) => item.snapshotId)).size, 2);
    const repeat = await applyPage(repo, [entry], "reviewed-repeat", "2026-10-18T00:02:00.000Z", first.runId, { mode: "user-reviewed-browser" });
    assert.equal(repeat.receipt.counts.newObservations, 0);
    assert.equal(repeat.receipt.counts.newSnapshots, 0);
  });
});

test("matching source detail reuses a legacy text-only snapshot ID without rewriting its provenance", async () => {
  await withRepository(async (repo) => {
    const entry = record("legacy-snapshot", "上海");
    const before = await repo.readSnapshot();
    const projection = await projectSourcePage(before, source, page([entry], "2026-10-18T00:00:00.000Z"), "legacy-run");
    const snapshot = projection.delta.snapshots[0]!;
    const oldId = snapshot.id;
    const legacyId = await deriveEntityId("snapshot", [snapshot.listingId, snapshot.contentHash]);
    assert.notEqual(oldId, legacyId);
    snapshot.id = legacyId;
    projection.delta.jobs[0]!.selectedSnapshotId = legacyId;
    projection.delta.observations[0]!.snapshotId = legacyId;
    await repo.importSnapshot(projection.delta, { actorScope, idempotencyKey: "legacy-seed", expectedRevision: before.revision });
    const result = await applyPage(repo, [entry], "legacy-refresh", "2026-10-19T00:00:00.000Z");
    const actual = await repo.readSnapshot();
    assert.equal(result.receipt.counts.newSnapshots, 0);
    assert.equal(actual.snapshots.length, 1);
    assert.equal(actual.snapshots[0]!.id, legacyId);
    assert.equal(actual.jobs[0]!.selectedSnapshotId, legacyId);
    assert.equal(actual.observations.length, 2);
    assert.ok(actual.observations.every((item) => item.snapshotId === legacyId));
  });
});


test("targeted ingestion keeps searchable JD text through compact and blank refreshes, then promotes a real detail", async () => {
  await withRepository(async repo => {
    const a = { ...record("jd-full", "上海"), description: "负责 AlphaTelemetry 运维。"};
    const b = { ...record("jd-new", "上海") };
    delete b.description;
    const revision = (value: number) => `2026-10-18T00:0${value}:00.000Z`;
    async function importTargeted(key: string, records: SourceJobRecord[], index: number) {
      const run = await repo.startRun({ sourceId: source.sourceId, scope: {}, actorScope, idempotencyKey: `${key}.start` });
      const incoming = page(records, revision(index));
      const part = await repo.readProjectionSnapshot(await sourceProjectionSelection(source, incoming));
      const projected = await projectSourcePage(part, source, incoming, run.runId);
      return repo.importSnapshot(projected.delta, { actorScope, idempotencyKey: key, expectedRevision: part.revision, runId: run.runId });
    }
    const matches = async (text: string) => (await queryJobs(await repo.readSnapshot(), {
      search: { text, mode: "fuzzy" }, workCountryCodes: ["CN"], workRegionGroups: [["上海"]],
    }, { now: fixtureNow() })).totalJobs;

    await importTargeted("jd-seed", [a], 0);
    const initial = await repo.readSnapshot(), original = initial.jobs[0]!;
    assert.equal(await matches("AlphaTelemetry"), 1);
    const compact: SourceJobRecord = { ...a, description: "仅索引摘要，不含检索词。", completeness: "excerpt" };
    await importTargeted("jd-compact", [compact, { ...b, completeness: "excerpt" }], 1);
    const partial = await repo.readSnapshot();
    assert.equal(partial.jobs.length, 2);
    const existing = partial.jobs.find(job => job.id === original.id)!;
    assert.equal(existing.description, original.description);
    assert.equal(existing.selectedSnapshotId, original.selectedSnapshotId);
    assert.equal(await matches("AlphaTelemetry"), 1);

    const noText = { ...a, description: " 　	 " };
    await importTargeted("jd-blank", [noText], 2);
    const readBack = await repo.readSnapshot();
    assert.equal(readBack.jobs.find(job => job.id === original.id)!.description, original.description);
    assert.equal(readBack.jobs.find(job => job.id === original.id)!.selectedSnapshotId, original.selectedSnapshotId);
    assert.ok(readBack.snapshots.every(snapshot => snapshot.text.trim().length > 0));
    const blankObservation = readBack.observations.find(observation => observation.fetchedAt === revision(2));
    assert.equal(blankObservation?.result, "partial");
    assert.equal(blankObservation?.snapshotId, undefined);
    assert.equal(await matches("AlphaTelemetry"), 1);

    await importTargeted("jd-real-detail", [{ ...b, description: "负责 AlphaTelemetry 数据服务维护。", completeness: "detail" }], 3);
    const completed = await repo.readSnapshot();
    assert.deepEqual(completed.jobs.map(job => job.id).sort(), partial.jobs.map(job => job.id).sort());
    assert.equal(await matches("AlphaTelemetry"), 2);
    assert.equal(completed.jobs.filter(job => job.selectedSnapshotId).length, 2);
  });
});
