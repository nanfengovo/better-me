import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createToolRegistry, queryJobs, type ToolHandlerContext, type TrustedToolContext } from "@better-me/opportunities";
import { ReviewedCardsCaptureSchema, type ReviewedCardsCapture } from "@better-me/source-adapters";
import { createReviewedCardsTools, reviewedCardsPage, reviewedCardsSource } from "../src/reviewed-cards.ts";
import { emptyDelta, projectSourcePage } from "../src/projection.ts";
import { openJobRepository, type JobRepository } from "../src/repository.ts";

const at = "2026-10-19T00:00:00.000Z";
function capture(id = "123456789"): ReviewedCardsCapture {
  const url = `https://www.liepin.com/job/${id}.shtml?tracking=synthetic`;
  const pageUrl = "https://www.liepin.com/zhaopin/?key=C%23&city=020";
  return ReviewedCardsCaptureSchema.parse({ provider: "liepin", pageUrl, capturedAt: at, cards: [{
    platform: "猎聘", url, title: "合成 C# 工程师", company: "合成工具测试企业", locationText: "上海·浦东", salaryText: "20–30k·13薪", publicationText: "3天前发布",
    cardText: "合成 C# 工程师 合成工具测试企业 上海·浦东 20–30k·13薪 3天前发布",
    evidence: { pageUrl, cardSelector: ".synthetic-card", fields: [
      { field: "url", selector: "a[href]", text: url }, { field: "title", selector: ".title", text: "合成 C# 工程师" },
      { field: "company", selector: ".company", text: "合成工具测试企业" }, { field: "locationText", selector: ".location", text: "上海·浦东" },
      { field: "salaryText", selector: ".salary", text: "20–30k·13薪" }, { field: "publicationText", selector: ".publication", text: "3天前发布" },
    ] },
  }] });
}
function disclosedCapture(locationText = "上海、深圳"): ReviewedCardsCapture {
  const original = capture(), oldCard = original.cards[0]!;
  const title = "合成 C# 实习生（远程）", salaryText = "200-300元/天";
  const disclosed = new Map(Object.entries({ title, locationText, salaryText }));
  const fields = oldCard.evidence.fields.map(field => ({ ...field, text: disclosed.get(field.field) ?? field.text }));
  const card = { ...oldCard, title, locationText, salaryText, evidence: { ...oldCard.evidence, fields },
    cardText: `${title} ${oldCard.company} ${locationText} ${salaryText} ${oldCard.publicationText}` };
  return ReviewedCardsCaptureSchema.parse({ ...original, cards: [card] });
}
function context(key = "review-1", signal = new AbortController().signal): ToolHandlerContext {
  return { requestId: `request-${key}`, actorScope: "local-ui:synthetic-review", idempotencyKey: key, signal,
    budget: { requests: 0, bytes: 2_000_000, timeoutMs: 30_000 },
    consumeRequests() { throw new Error("No external reads are authorized."); }, consumeBytes() {},
    throwIfCancelled() { if (signal.aborted) throw Object.assign(new Error("cancelled"), { code: "cancelled" }); } };
}
const hasCode = (code: string) => (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === code);
const makeTools = (repository: JobRepository) => createReviewedCardsTools({ repository, now: () => at });
async function seedLegacyCapture(repo: JobRepository, capture: ReviewedCardsCapture) {
  const { provider, pageUrl, capturedAt } = capture;
  const captureId = createHash("sha256").update(JSON.stringify({ capturedAt, pageUrl, provider, version: 1 })).digest("hex");
  const legacyPage = reviewedCardsPage(capture, { rawOnly: true });
  const legacy = await projectSourcePage(await repo.readProjectionSnapshot(), reviewedCardsSource(provider), legacyPage,
    `reviewed-cards:${captureId}`, { mode: "user-reviewed-browser" });
  for (const location of legacy.delta.locations) location.kind = "unknown";
  await repo.importSnapshot(legacy.delta, { actorScope: "synthetic-owner", idempotencyKey: "legacy-seed", expectedRevision: 0 });
  return repo.readSnapshot();
}
async function preview(repository: JobRepository, input = capture()) {
  const expectedRevision = (await repository.readSnapshot()).revision;
  const tools = makeTools(repository);
  const result = await tools[0].execute({ ...input, expectedRevision }, context());
  return { tools, result, command: { ...input, expectedRevision, previewFingerprint: result.previewFingerprint, reviewed: true as const } };
}

test("receipt lookup is read-only, request-and-owner-bound, and survives a repository reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "better-me-receipt-lookup-"));
  const file = join(dir, "isolated.sqlite");
  let repo = openJobRepository(file, { now: () => at });
  try {
    const { tools, command } = await preview(repo);
    const before = await repo.readSnapshot();
    assert.deepEqual(await tools[2].execute(command, context("lost-reply")), { receipt: null });
    assert.deepEqual(await repo.readSnapshot(), before, "a missing receipt is not an import");
    const receipt = await tools[1].execute(command, context("lost-reply"));
    repo.close(); repo = openJobRepository(file, { now: () => at });
    const after = await repo.readSnapshot();
    const lookup = makeTools(repo)[2];
    assert.equal(lookup.effect, "read-index");
    assert.deepEqual(await lookup.execute(command, context("lost-reply")), { receipt });
    assert.deepEqual(await lookup.execute(command, { ...context("lost-reply"), actorScope: "other-owner" }), { receipt: null });
    assert.deepEqual(await lookup.execute(command, context("unused-key")), { receipt: null });
    await assert.rejects(async () => lookup.execute({ ...command, capturedAt: "2026-10-18T00:00:00.000Z" }, context("lost-reply")), hasCode("stale-version"));
    assert.deepEqual(await repo.readSnapshot(), after, "lookup never changes the revision or imports a job");
    const registry = createToolRegistry(makeTools(repo));
    const checked = await registry.execute(lookup.name, command, { requestId: "read-only-lookup", actorScope: context().actorScope,
      idempotencyKey: "lost-reply", allowedEffects: ["read-index"], signal: new AbortController().signal,
      budget: { requests: 0, bytes: 2_000_000, timeoutMs: 30_000 } });
    assert.equal(checked.ok, true, "recovery lookup requires no write or external-read permission");
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});

test("one employer conflict in forty cards is retained while thirty-nine jobs and their source locations commit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "better-me-company-conflict-"));
  const path = join(dir, "isolated.sqlite");
  let repo = openJobRepository(path, { now: () => at });
  try {
    const first = await preview(repo);
    await first.tools[1].execute(first.command, context("seed-conflict-owner"));
    const before = await repo.readSnapshot();
    const original = capture().cards[0]!;
    const company = "合成冲突企业（不得覆盖原归属）";
    const conflict = { ...original, company, cardText: original.cardText.replace(original.company, company),
      evidence: { ...original.evidence, fields: original.evidence.fields.map(field => field.field === "company" ? { ...field, text: company } : field) } };
    const batch = await preview(repo, { ...capture(), cards: [conflict,
      ...Array.from({ length: 39 }, (_, index) => capture(String(800000000 + index)).cards[0]!),
    ] });
    assert.equal(batch.result.cards.length, 39);
    const receipt = await batch.tools[1].execute(batch.command, context("forty-with-conflict"));
    assert.equal(receipt.counts.newJobs, 39);
    assert.equal(receipt.jobIds.length, 39);
    assert.ok("conflicts" in receipt && Array.isArray(receipt.conflicts));
    assert.equal(receipt.conflicts.length, 1);
    assert.deepEqual(receipt.conflicts, batch.result.conflicts);
    assert.equal(receipt.conflicts[0]!.company, company);
    assert.deepEqual(receipt.conflicts[0]!.existingCompanyNames, [original.company]);
    const after = await repo.readSnapshot();
    assert.deepEqual(after.companies.find(item => item.id === before.companies[0]!.id), before.companies[0]);
    assert.deepEqual(after.jobs.find(item => item.id === before.jobs[0]!.id), before.jobs[0]);
    assert.deepEqual(after.listings.find(item => item.id === before.listings[0]!.id), before.listings[0]);
    assert.equal(after.jobs.length, 40);
    for (const id of receipt.jobIds) {
      const job = after.jobs.find(item => item.id === id)!;
      assert.equal(after.locations.find(item => item.id === job.locationIds[0])?.raw, "上海·浦东");
    }
    assert.deepEqual(await batch.tools[1].execute(batch.command, context("forty-with-conflict")), receipt);
    assert.deepEqual(await repo.readSnapshot(), after);
    repo.close(); repo = openJobRepository(path, { now: () => at });
    assert.deepEqual(await makeTools(repo)[1].execute(batch.command, context("forty-with-conflict")), receipt);
    assert.deepEqual(await repo.readSnapshot(), after);
    const actorScope = context().actorScope;
    for (let attempt = 0; attempt < 4 && (await repo.getEnrichmentStatus({ actorScope })).pending > 0; attempt++) {
      await repo.processEnrichmentBatch({ actorScope, limit: 32 });
    }
    assert.equal((await repo.getEnrichmentStatus({ actorScope })).pending, 0);
    const enriched = await repo.readSnapshot();
    for (const id of receipt.jobIds) {
      const job = enriched.jobs.find(item => item.id === id)!;
      const location = enriched.locations.find(item => item.id === job.locationIds[0])!;
      assert.equal(location.countryCode, "CN");
      assert.equal(location.city, "上海市");
      assert.equal(location.coordinates, undefined);
    }
    const result = await queryJobs(enriched, { jobIds: receipt.jobIds, workCountryCodes: ["CN"], workRegionGroups: [["上海市"]] });
    assert.equal(result.totalJobs, 39);
    assert.equal(result.mappedJobs, 0);
    assert.equal(result.unlocatedJobs, 39);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});

test("preview is read-only; confirmed import adds real indexed excerpt and leaves unknown facts unknown", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const initial = await repo.readSnapshot();
    const { tools, result, command } = await preview(repo);
    assert.deepEqual(await repo.readSnapshot(), initial);
    assert.equal(result.cards.length, 1); assert.equal(result.cards[0]!.existing, false);
    assert.equal(result.completeness, "excerpt"); assert.equal(result.availability, "unknown");
    const receipt = await tools[1].execute(command, context());
    const saved = await repo.readSnapshot();
    assert.equal(receipt.counts.newJobs, 1); assert.equal(saved.jobs[0]!.id, result.cards[0]!.jobId);
    assert.equal(saved.jobs[0]!.title.method, "parser"); assert.equal(saved.jobs[0]!.title.verification, "unverified");
    assert.equal(saved.jobs[0]!.status, "unknown"); assert.equal(saved.jobs[0]!.workMode, "unknown");
    assert.equal(saved.snapshots[0]!.extractionMethod, "browser"); assert.equal(saved.snapshots[0]!.completeness, "excerpt");
    assert.equal(saved.snapshots[0]!.text, command.cards[0]!.cardText);
    assert.equal(saved.observations[0]!.result, "partial"); assert.equal(saved.observations[0]!.availability, "unknown");
    assert.equal(saved.observations[0]!.sourcePublishedRaw, "3天前发布"); assert.equal(saved.observations[0]!.sourcePublishedAt, undefined);
    assert.equal(saved.observations[0]!.availabilityVerifiedAt, undefined);
    assert.equal(saved.locations[0]!.raw, "上海·浦东"); assert.equal(saved.locations[0]!.kind, "unknown");
    assert.equal(saved.locations[0]!.coordinates, undefined); assert.equal(saved.locations[0]!.countryCode, "CN"); assert.equal(saved.locations[0]!.precision, "city");
    assert.equal(saved.compensations[0]!.raw, "20–30k·13薪"); assert.equal(saved.compensations[0]!.min, 20_000); assert.equal(saved.compensations[0]!.currency, undefined);
    assert.equal(saved.companies[0]!.ultimateControllers.verification, "unknown");
    assert.equal(saved.sources[0]!.sourceId, "reviewed-platform-liepin"); assert.equal(saved.sources[0]!.enabled, false);
    assert.deepEqual(saved.sources[0]!.capabilities, []); assert.equal(saved.sources[0]!.attribution.label, "猎聘");
    assert.equal(saved.jobs[0]!.title.evidence[0]!.sourceUrl, command.pageUrl);
    assert.equal(saved.jobs[0]!.title.evidence[0]!.observedAt, command.capturedAt);
    assert.ok(saved.jobs.some(job => job.id === saved.jobs[0]!.id && job.title.value.includes("C#")));
    assert.deepEqual(await repo.listRuns(), []);
  } finally { repo.close(); }
});

test("legacy raw card observations replay unchanged and new captures enrich the same job from disclosed fields", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const input = disclosedCapture(), { locationText, salaryText } = input.cards[0]!;
    const legacy = await seedLegacyCapture(repo, input);
    assert.equal(legacy.jobs[0]!.workMode, "unknown");
    assert.equal(legacy.compensations[0]!.min, undefined);

    const replay = await preview(repo, input);
    await replay.tools[1].execute(replay.command, context("legacy-replay"));
    assert.deepEqual(await repo.readSnapshot(), legacy);

    const refresh = await preview(repo, { ...input, capturedAt: "2026-10-19T00:01:00.000Z" });
    const receipt = await refresh.tools[1].execute(refresh.command, context("new-capture"));
    const refreshed = await repo.readSnapshot(), job = refreshed.jobs[0]!;
    assert.equal(receipt.counts.newJobs, 0);
    assert.equal(job.id, legacy.jobs[0]!.id);
    assert.equal(job.selectedSnapshotId, legacy.jobs[0]!.selectedSnapshotId);
    assert.equal(job.employmentType, "internship");
    assert.equal(job.workMode, "remote");
    assert.deepEqual(job.locationIds.map(id => {
      const location = refreshed.locations.find(row => row.id === id)!;
      return { raw: location.raw, quote: location.evidence[0]!.quote, coordinates: location.coordinates };
    }), [{ raw: "上海", quote: locationText, coordinates: undefined }, { raw: "深圳", quote: locationText, coordinates: undefined }]);
    const salary = refreshed.compensations.find(row => row.id === job.compensationIds[0])!;
    assert.deepEqual({ raw: salary.raw, period: salary.period, min: salary.min, max: salary.max, currency: salary.currency, tax: salary.tax, kind: salary.kind },
      { raw: salaryText, period: "day", min: 200, max: 300, currency: undefined, tax: "unknown", kind: "unknown" });
    assert.equal(salary.evidence[0]!.quote, salaryText);
    assert.deepEqual(refreshed.observations.find(row => row.id === legacy.observations[0]!.id), legacy.observations[0]);
  } finally { repo.close(); }
});

test("reobserving a legacy location preserves an active user decision while changed source text gets its own location", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const input = disclosedCapture("上海");
    const legacy = await seedLegacyCapture(repo, input);
    const locationId = legacy.locations[0]!.id, jobId = legacy.jobs[0]!.id;
    const proposal = { jobId, locationId, expectedRevision: legacy.revision, proposal: {
      locationKind: "unknown" as const, countryCode: "CN",
      area: { kind: "china-catalog" as const, provinceCode: "31", cityCode: "3101", districtCode: "310115" },
    }, reason: "Synthetic applicant confirmed the district." };
    const confirmation = await repo.previewLocationConfirmation(proposal);
    const decision = await repo.confirmLocation({ ...proposal, previewFingerprint: confirmation.previewFingerprint, reviewed: true },
      { actorScope: "synthetic-owner", idempotencyKey: "confirm-area", expectedRevision: legacy.revision });

    const same = await preview(repo, { ...input, capturedAt: "2026-10-19T00:01:00.000Z" });
    await same.tools[1].execute(same.command, context("same-disclosed-area"));
    const retained = await repo.readSnapshot();
    assert.deepEqual(retained.jobs[0]!.locationIds, [locationId]);
    assert.equal(retained.locations[0]!.userResolution?.decisionId, decision.decisionId);
    assert.equal(retained.locations[0]!.district, "浦东新区");

    const changed = await preview(repo, { ...disclosedCapture("深圳"), capturedAt: "2026-10-19T00:02:00.000Z" });
    await changed.tools[1].execute(changed.command, context("changed-disclosed-area"));
    const refreshed = await repo.readSnapshot();
    const newLocation = refreshed.locations.find(location => refreshed.jobs[0]!.locationIds.includes(location.id))!;
    assert.notEqual(newLocation.id, locationId);
    assert.equal(newLocation.raw, "深圳");
    assert.equal(newLocation.userResolution, undefined);
    assert.equal((await repo.backup()).locationDecisions[0]!.id, decision.decisionId);
  } finally { repo.close(); }
});

test("an import receipt survives SQLite close/reopen and newer index revisions without duplicate observations", async () => {
  const dir = await mkdtemp(join(tmpdir(), "better-me-reviewed-cards-"));
  const path = join(dir, "synthetic.sqlite");
  let repo = openJobRepository(path, { now: () => at });
  try {
    const { tools, command } = await preview(repo);
    const first = await tools[1].execute(command, context("durable"));
    const secondInput = await preview(repo, capture("987654321"));
    await secondInput.tools[1].execute(secondInput.command, context("another"));
    const beforeReopen = await repo.readSnapshot();
    repo.close(); repo = openJobRepository(path, { now: () => at });
    const recovered = await makeTools(repo)[1].execute(command, context("durable"));
    assert.deepEqual(recovered, first); assert.deepEqual(await repo.readSnapshot(), beforeReopen);
    const changed = capture("456789123");
    const changedPreview = await makeTools(repo)[0].execute({ ...changed, expectedRevision: beforeReopen.revision }, context("changed-preview"));
    await assert.rejects(async () => makeTools(repo)[1].execute({ ...changed, expectedRevision: beforeReopen.revision, previewFingerprint: changedPreview.previewFingerprint, reviewed: true }, context("durable")), hasCode("idempotency-conflict"));
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});

test("changed request content, stale preview, reserved-source replacement and future capture never write", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const { tools, command } = await preview(repo);
    const initial = await repo.readSnapshot();
    await assert.rejects(async () => tools[1].execute({ ...command, capturedAt: "2026-10-18T23:59:00.000Z" }, context()), hasCode("stale-version"));
    await assert.rejects(async () => tools[0].execute({ ...capture(), capturedAt: "2026-10-19T00:05:00.001Z", expectedRevision: 0 }, context()), hasCode("invalid-input"));
    assert.deepEqual(await repo.readSnapshot(), initial);
    await repo.registerSource({ ...reviewedCardsSource("liepin"), name: "已有自定义来源不得覆盖" }, { actorScope: "synthetic-owner", idempotencyKey: "occupied" });
    const occupied = await repo.readSnapshot();
    await assert.rejects(async () => tools[1].execute(command, context()), hasCode("stale-version"));
    await assert.rejects(async () => tools[0].execute({ ...capture(), expectedRevision: occupied.revision }, context()), hasCode("source-changed"));
    assert.deepEqual(await repo.readSnapshot(), occupied);
  } finally { repo.close(); }
});

test("raw-only fields stay absent when undisclosed and explicit timezone publication is preserved", () => {
  const input = capture();
  const card = input.cards[0]!;
  const { locationText: _location, salaryText: _salary, publicationText: _publication, ...minimal } = card;
  const absent = reviewedCardsPage({ ...input, cards: [{ ...minimal, evidence: { ...minimal.evidence, fields: minimal.evidence.fields.slice(0, 3) } }] });
  assert.deepEqual(absent.records[0]!.locations, []); assert.deepEqual(absent.records[0]!.compensations, []);
  assert.equal(absent.records[0]!.sourcePublishedAt, undefined); assert.equal(absent.records[0]!.sourcePublishedRaw, undefined);
  const exact = reviewedCardsPage({ ...input, cards: [{ ...card, publicationText: "2026-09-01T08:30:00+08:00" }] });
  assert.equal(exact.records[0]!.sourcePublishedAt, "2026-09-01T08:30:00+08:00");
});

test("re-previewing the exact same capture at a newer index version does not append another source observation", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const first = await preview(repo);
    await first.tools[1].execute(first.command, context("original-capture"));
    const original = await repo.readSnapshot();
    const repeated = await preview(repo);
    assert.notEqual(repeated.result.previewFingerprint, first.result.previewFingerprint);
    assert.equal(repeated.result.cards[0]!.existing, true);
    const receipt = await repeated.tools[1].execute(repeated.command, context("new-command-same-capture"));
    assert.equal(receipt.counts.newObservations, 0); assert.equal(receipt.counts.newJobs, 0);
    assert.deepEqual((await repo.readSnapshot()).observations, original.observations);
    assert.deepEqual((await repo.readSnapshot()).snapshots, original.snapshots);
    assert.deepEqual((await repo.readSnapshot()).jobs, original.jobs);
  } finally { repo.close(); }
});

test("same provider record keeps identity across tracking variants; company replacement is isolated and an older capture is skipped without writing", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const first = await preview(repo);
    await first.tools[1].execute(first.command, context("first"));
    const input = capture();
    const card = input.cards[0]!;
    const url = "https://m.liepin.com/job/123456789.shtml?different=tracking";
    const changed: ReviewedCardsCapture = { ...input, cards: [{ ...card, url, evidence: { ...card.evidence,
      fields: card.evidence.fields.map((field) => field.field === "url" ? { ...field, text: url } : field) } }] };
    const second = await preview(repo, changed);
    assert.equal(second.result.cards[0]!.existing, true); assert.equal(second.result.cards[0]!.jobId, first.result.cards[0]!.jobId);
    const result = await second.tools[1].execute(second.command, context("second"));
    assert.equal(result.counts.newJobs, 0); assert.equal((await repo.readSnapshot()).jobs.length, 1);
    const before = await repo.readSnapshot();
    const older = await preview(repo, { ...input, capturedAt: "2026-10-18T23:59:59.000Z" });
    assert.deepEqual(older.result.cards, []);
    assert.deepEqual(older.result.skippedStaleCards, [{ sourceRecordId: "123456789", url: card.url, latestObservedAt: at }]);
    const skipped = await older.tools[1].execute(older.command, context("older"));
    assert.deepEqual(skipped.skippedStaleCards, older.result.skippedStaleCards);
    assert.equal(skipped.revision, before.revision);
    assert.deepEqual(await repo.readSnapshot(), before);
    const company = "另一家不相关企业";
    const differentCompany: ReviewedCardsCapture = { ...input, cards: [{ ...card, company, cardText: card.cardText.replace(card.company, company), evidence: { ...card.evidence,
      fields: card.evidence.fields.map((field) => field.field === "company" ? { ...field, text: company } : field) } }] };
    const rejected = await preview(repo, differentCompany);
    assert.deepEqual(rejected.result.cards, []);
    assert.equal(rejected.result.conflicts?.length, 1);
    assert.deepEqual(await repo.readSnapshot(), before);
    const rejectedReceipt = await rejected.tools[1].execute(rejected.command, context("company-isolated"));
    assert.deepEqual(rejectedReceipt.jobIds, []);
    assert.equal(rejectedReceipt.conflicts?.length, 1);
    assert.deepEqual(await repo.readSnapshot(), before);
  } finally { repo.close(); }
});

test("an older card cannot suppress a fresh sibling and both outcomes replay under the same key", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const first = await preview(repo);
    await first.tools[1].execute(first.command, context("newer"));
    const current = await repo.readSnapshot();
    const old = capture();
    const next = capture("987654321");
    const mixed = await preview(repo, { ...old, capturedAt: "2026-10-18T23:59:59.000Z", cards: [old.cards[0]!, next.cards[0]!] });
    assert.equal(mixed.result.cards.length, 1);
    assert.equal(mixed.result.skippedStaleCards?.length, 1);
    const saved = await mixed.tools[1].execute(mixed.command, context("mixed-old-and-new"));
    assert.deepEqual(saved.skippedStaleCards, mixed.result.skippedStaleCards);
    assert.equal(saved.counts.newJobs, 1);
    assert.equal(saved.counts.newObservations, 1);
    assert.deepEqual(await mixed.tools[2].execute(mixed.command, context("mixed-old-and-new")), { receipt: saved });
    const after = await repo.readSnapshot();
    assert.equal(after.jobs.length, 2);
    assert.deepEqual(after.jobs.find(job => job.id === current.jobs[0]!.id), current.jobs[0]);
  } finally { repo.close(); }
});

test("a later card preserves full JD selection and prior complete source facts", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const source = reviewedCardsSource("liepin");
    const fullPage = reviewedCardsPage(capture());
    fullPage.records[0] = { ...fullPage.records[0]!, description: "合成完整 JD：研发职责、任职要求与详细项目说明。",
      completeness: "detail", workMode: "on-site", employmentType: "social" };
    const full = await projectSourcePage(emptyDelta(), source, fullPage, "synthetic-full-detail");
    await repo.importSnapshot(full.delta, { actorScope: "synthetic-owner", idempotencyKey: "seed-detail" });
    const initial = await repo.readSnapshot();
    const next = await preview(repo, disclosedCapture());
    await next.tools[1].execute(next.command, context("card-after-full"));
    const saved = await repo.readSnapshot();
    assert.equal(saved.jobs[0]!.description, initial.jobs[0]!.description);
    assert.equal(saved.jobs[0]!.selectedSnapshotId, initial.jobs[0]!.selectedSnapshotId);
    assert.equal(saved.jobs[0]!.workMode, "on-site");
    assert.equal(saved.jobs[0]!.employmentType, "social");
    assert.equal(saved.snapshots.length, 2); assert.equal(saved.observations.length, 2);
    assert.equal(saved.snapshots.find((snapshot) => snapshot.id !== initial.snapshots[0]!.id)!.completeness, "excerpt");
  } finally { repo.close(); }
});

test("tool effects forbid unconfirmed writes and cancellation blocks mutation", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const { tools, command } = await preview(repo);
    const registry = createToolRegistry(tools);
    const trusted: TrustedToolContext = { requestId: "synthetic-denied", actorScope: "synthetic-ui", idempotencyKey: "denied",
      signal: new AbortController().signal, budget: { requests: 0, bytes: 2_000_000, timeoutMs: 30_000 }, allowedEffects: ["read-index"] };
    const denied = await registry.execute("jobs.import-reviewed-cards", command, trusted);
    assert.equal(denied.ok, false); if (!denied.ok) assert.equal(denied.error.code, "not-authorized");
    const unconfirmed = await registry.execute("jobs.import-reviewed-cards", { ...command, reviewed: false }, { ...trusted, allowedEffects: ["local-write"], idempotencyKey: "unconfirmed" });
    assert.equal(unconfirmed.ok, false); if (!unconfirmed.ok) assert.equal(unconfirmed.error.code, "invalid-input");
    const controller = new AbortController(); controller.abort();
    await assert.rejects(async () => tools[1].execute(command, context("cancelled", controller.signal)), hasCode("cancelled"));
    assert.equal((await repo.readSnapshot()).jobs.length, 0);
  } finally { repo.close(); }
});

test("a concurrent index write between preview projection and commit is rejected rather than silently reprojected", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const { command } = await preview(repo);
    const original = repo.readProjectionSnapshot.bind(repo);
    repo.readProjectionSnapshot = async () => {
      const snapshot = await original();
      await repo.registerSource({ ...reviewedCardsSource("linkedin"), sourceId: "synthetic-concurrent-source" }, { actorScope: "synthetic-owner", idempotencyKey: "race" });
      return snapshot;
    };
    await assert.rejects(async () => makeTools(repo)[1].execute(command, context("cas-race")), hasCode("stale-version"));
    const saved = await repo.readSnapshot();
    assert.equal(saved.jobs.length, 0); assert.equal(saved.sources.length, 1); assert.equal(saved.sources[0]!.sourceId, "synthetic-concurrent-source");
  } finally { repo.close(); }
});

test("a cancellation delivered after reading the index prevents a late local write", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const { command } = await preview(repo);
    const original = repo.readProjectionSnapshot.bind(repo);
    const controller = new AbortController();
    repo.readProjectionSnapshot = async () => {
      const snapshot = await original(); controller.abort(); return snapshot;
    };
    await assert.rejects(async () => makeTools(repo)[1].execute(command, context("cancel-after-read", controller.signal)), hasCode("cancelled"));
    assert.deepEqual(await repo.readSnapshot(), emptyDelta());
  } finally { repo.close(); }
});

test("a reviewed two-card batch isolates employer conflict without blocking the unrelated card", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const firstCapture = capture();
    const batch = { ...firstCapture, cards: [firstCapture.cards[0]!, capture("987654321").cards[0]!] };
    const first = await preview(repo, batch);
    const receipt = await first.tools[1].execute(first.command, context("batch"));
    const saved = await repo.readSnapshot();
    assert.equal(receipt.revision, 1); assert.equal(receipt.counts.newJobs, 2); assert.equal(saved.jobs.length, 2);
    assert.equal(saved.sources.length, 1); assert.equal(saved.companies.length, 1);
    const unrelated = capture("333444555").cards[0]!;
    const old = firstCapture.cards[0]!;
    const company = "已换成另一雇主";
    const conflict = { ...old, company, cardText: old.cardText.replace(old.company, company), evidence: { ...old.evidence,
      fields: old.evidence.fields.map((field) => field.field === "company" ? { ...field, text: company } : field) } };
    const next = await preview(repo, { ...firstCapture, cards: [unrelated, conflict] });
    assert.equal(next.result.cards.length, 1);
    assert.equal(next.result.conflicts?.length, 1);
    assert.deepEqual(await repo.readSnapshot(), saved);
    const partial = await next.tools[1].execute(next.command, context("partial-company-conflict"));
    assert.equal(partial.counts.newJobs, 1);
    const after = await repo.readSnapshot();
    assert.equal(after.jobs.length, 3);
    assert.deepEqual(after.jobs.find(item => item.id === first.result.cards[0]!.jobId), saved.jobs.find(item => item.id === first.result.cards[0]!.jobId));
    assert.deepEqual(after.companies, saved.companies);
  } finally { repo.close(); }
});

test("concurrent equal commands recover one durable receipt and one source observation", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const { command } = await preview(repo);
    const results = await Promise.all([
      makeTools(repo)[1].execute(command, context("same-concurrent-command")),
      makeTools(repo)[1].execute(command, context("same-concurrent-command")),
    ]);
    assert.deepEqual(results[0], results[1]);
    const saved = await repo.readSnapshot();
    assert.equal(saved.revision, 1); assert.equal(saved.jobs.length, 1); assert.equal(saved.observations.length, 1);
    assert.equal(saved.snapshots.length, 1);
  } finally { repo.close(); }
});

test("an equal request committed after lookup but before projection returns its existing receipt", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const { command } = await preview(repo);
    const importer = makeTools(repo)[1];
    const writeContext = context("same-receipt-before-projection");
    const read = repo.readProjectionSnapshot.bind(repo);
    let inner: Awaited<ReturnType<typeof importer.execute>> | undefined;
    let triggered = false;
    repo.readProjectionSnapshot = async (...args) => {
      if (!triggered) { triggered = true; inner = await importer.execute(command, writeContext); }
      return read(...args);
    };
    assert.deepEqual(await importer.execute(command, writeContext), inner);
    const stored = await repo.readSnapshot();
    assert.equal(stored.jobs.length, 1); assert.equal(stored.observations.length, 1);
  } finally { repo.close(); }
});

test("reviewing A then A+B then B+A from the same capture observes each distinct card once", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const a = capture();
    const b = capture("987654321");
    const first = await preview(repo, a);
    await first.tools[1].execute(first.command, context("subset-a"));
    const afterA = await repo.readSnapshot();
    const batch = await preview(repo, { ...a, cards: [a.cards[0]!, b.cards[0]!] });
    const added = await batch.tools[1].execute(batch.command, context("subset-a-b"));
    const afterBatch = await repo.readSnapshot();
    assert.equal(added.counts.newJobs, 1); assert.equal(added.counts.newObservations, 1);
    assert.equal(afterBatch.jobs.length, 2); assert.equal(afterBatch.observations.length, 2);
    assert.deepEqual(afterBatch.observations.find((item) => item.id === afterA.observations[0]!.id), afterA.observations[0]);
    const reordered = await preview(repo, { ...a, cards: [b.cards[0]!, a.cards[0]!] });
    const unchanged = await reordered.tools[1].execute(reordered.command, context("subset-b-a"));
    const final = await repo.readSnapshot();
    assert.equal(unchanged.counts.newJobs, 0); assert.equal(unchanged.counts.newObservations, 0);
    assert.deepEqual(final.jobs, afterBatch.jobs); assert.deepEqual(final.observations, afterBatch.observations);
    assert.deepEqual(final.snapshots, afterBatch.snapshots);
  } finally { repo.close(); }
});

test("changed card text under the same capture header appends a distinct immutable observation", async () => {
  const repo = openJobRepository(":memory:", { now: () => at });
  try {
    const input = capture();
    const first = await preview(repo, input);
    await first.tools[1].execute(first.command, context("same-header-first"));
    const before = await repo.readSnapshot();
    const card = input.cards[0]!;
    const changed = { ...input, cards: [{ ...card, cardText: `${card.cardText} 新增来源卡片文字：需要自动化测试经验。` }] };
    const next = await preview(repo, changed);
    const receipt = await next.tools[1].execute(next.command, context("same-header-changed"));
    const after = await repo.readSnapshot();
    assert.equal(receipt.counts.newJobs, 0); assert.equal(receipt.counts.newObservations, 1); assert.equal(receipt.counts.newSnapshots, 1);
    assert.equal(after.jobs.length, 1); assert.equal(after.observations.length, 2); assert.equal(after.snapshots.length, 2);
    assert.deepEqual(after.observations.find((item) => item.id === before.observations[0]!.id), before.observations[0]);
    assert.deepEqual(after.snapshots.find((item) => item.id === before.snapshots[0]!.id), before.snapshots[0]);
    assert.notEqual(after.jobs[0]!.selectedSnapshotId, before.jobs[0]!.selectedSnapshotId);
    assert.equal(after.jobs[0]!.description, changed.cards[0]!.cardText);
  } finally { repo.close(); }
});

test("Zhaopin reviewed batches reuse a canonical source identity without creating office points or claiming a full JD", async () => {
  const dir = await mkdtemp(join(tmpdir(), "better-me-zhaopin-reviewed-"));
  const path = join(dir, "isolated.sqlite");
  let repository = openJobRepository(path, { now: () => at });
  const pageUrl = "https://www.zhaopin.com/jobs/?jl=489&kw=C%23";
  const card = (url: string) => {
    const title = "合成 C# 工程师", company = "合成工具测试企业";
    return { platform: "智联招聘" as const, url, title, company, cardText: title + " " + company,
      evidence: { pageUrl, cardSelector: "visible job link + same-employer company link", fields: [
        { field: "url" as const, selector: "a[href]", text: url }, { field: "title" as const, selector: "a[href]", text: title },
        { field: "company" as const, selector: "a[href]", text: company },
      ] } };
  };
  try {
    const first = await preview(repository, { provider: "zhaopin", pageUrl, capturedAt: at,
      cards: [card("https://www.zhaopin.com/jobdetail/CCL100001J100001.htm")] });
    assert.equal(first.result.sourceId, "reviewed-platform-zhaopin");
    const initial = await first.tools[1].execute(first.command, context("zhaopin-original"));
    repository.close();
    repository = openJobRepository(path, { now: () => at });
    const alias = await preview(repository, { provider: "zhaopin", pageUrl, capturedAt: "2026-10-18T23:59:59.000Z",
      cards: [card("https://zhaopin.com/jobdetail/ccl100001j100001.htm?from=fixture")] });
    assert.equal(alias.result.cards.length, 0);
    assert.equal(alias.result.skippedStaleCards?.length, 1);
    const next = await alias.tools[1].execute(alias.command, context("zhaopin-old-alias"));
    assert.equal(next.counts.newJobs, 0);
    const persisted = await repository.readSnapshot();
    assert.deepEqual(persisted.jobs.map(job => job.id), initial.jobIds);
    assert.equal(persisted.listings[0]!.canonicalUrl, "https://www.zhaopin.com/jobdetail/CCL100001J100001.htm");
    assert.equal(persisted.snapshots[0]!.completeness, "excerpt");
    assert.equal(persisted.observations[0]!.availability, "unknown");
    assert.deepEqual(persisted.locations, []);
  } finally { repository.close(); await rm(dir, { recursive: true, force: true }); }
});
