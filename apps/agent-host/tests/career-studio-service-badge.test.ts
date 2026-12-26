import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { EvidenceBroker } from "../src/understanding/evidence-broker.js";
import { access, committeeBody, finished, input, setup, type Fixture } from "./fixtures/career-studio-service.js";

test("publication/badge do not fabricate source truth, engineering metrics or an independent authorship certificate", async t => {
  const fixture = await setup(t), created = await fixture.studio.createContext(input(), access), context = created.context;
  const pending = await fixture.committee(committeeBody(context.id, fixture), access), operation = await finished(fixture, context.id, pending.id);
  const publication = await fixture.studio.publicationReview({ contextId: context.id, operationId: operation.id, claimId: "claim-1", expectedClaimHash: created.claimHashes["claim-1"], disclosure: "publishable",
    review: { kind: "implementation", action: "本人实现租约接纳。", role: "开发者", deployment: "未提供上线证据。" }, consent: true, idempotencyKey: "publish-safe" }, access);
  assert.match(publication.fact.contribution ?? "", /本人自述，非独立作者认证/); assert.match(publication.fact.limitations ?? "", /不证明生产规模、独立真实性/);
  assert.ok(publication.fact.evidence?.every(item => !item.summary.includes("singleWriterLease")), "raw private code is not published");
  const badgePending = await fixture.studio.badge({ contextId: context.id, publicationId: publication.id, render: false, consent: true, idempotencyKey: "badge-safe" }, access);
  const badgeOperation = await finished(fixture, context.id, badgePending.id), output = badgeOperation.output as { badge: { mapping: Array<{ value: unknown }>; parameters: { facets: number; ior: number } }; limitations: string[] };
  assert.equal(badgeOperation.status, "completed"); assert.ok(output.badge.mapping.every(metric => metric.value === null));
  assert.equal(output.badge.parameters.facets, 6); assert.equal(output.badge.parameters.ior, 1.4);
  assert.match(output.limitations.join(" "), /未知/);
});

async function publicationFixture(fixture: Fixture, selected = input()) {
  const created = await fixture.studio.createContext(selected, access), context = created.context;
  const pending = await fixture.committee(committeeBody(context.id, fixture), access), operation = await finished(fixture, context.id, pending.id);
  const publication = await fixture.studio.publicationReview({ contextId: context.id, operationId: operation.id, claimId: "claim-1", expectedClaimHash: created.claimHashes["claim-1"], disclosure: "publishable",
    review: { kind: "implementation", action: "本人实现租约接纳。", role: "开发者", deployment: "未提供上线证据。" }, consent: true, idempotencyKey: "publish-metrics" }, access);
  return { context, publication };
}

test("badge Host reads actual selected JSON and bound LCOV through broker and exposes source hashes distinct from claim hash", async t => {
  const fixture = await setup(t), { context, publication } = await publicationFixture(fixture);
  const source = await fs.readFile(fixture.sourceFile, "utf8"), table = '{"idle":{"START":"running"},"running":{"DONE":"done","FAIL":"idle"}}', report = "SF:src/service.ts\nDA:1,1\nDA:2,0\nLF:2\nLH:1\nend_of_record";
  await fs.writeFile(path.join(fixture.sourceRoot, "states.json"), table); await fs.writeFile(path.join(fixture.sourceRoot, "hits.txt"), report);
  const digest = (text: string) => createHash("sha256").update(text).digest("hex");
  await fs.writeFile(path.join(fixture.sourceRoot, "manifest.json"), JSON.stringify({ protocol: "betterme.coverage-source-binding.v1", reportHash: digest(report), files: [{ reportPath: "src/service.ts", sourcePath: "service.ts", sourceHash: digest(source) }] }));
  const pending = await fixture.studio.badge({ contextId: context.id, publicationId: publication.id, render: false, consent: true, idempotencyKey: "badge-measured",
    metricSources: { root: fixture.sourceRoot, transition: { file: { path: "states.json", startLine: 1, endLine: 1 }, format: "json" },
      coverage: { report: { path: "hits.txt", startLine: 1, endLine: 6 }, manifest: { path: "manifest.json", startLine: 1, endLine: 1 }, sources: [{ path: "service.ts", startLine: 1, endLine: 2 }], format: "lcov" } } }, access);
  const operation = await finished(fixture, context.id, pending.id), output = operation.output as { badge: { observation: { sourceHash: string }; parameters: { facets: number; ior: number } }; measurement: { status: string; metrics: Record<string, { value: number; sourceHashes: string[] }>; metricReceipts: Array<{ targetHash: string; executionVerified: boolean; inputs: unknown[] }> } };
  assert.equal(operation.status, "completed", operation.errorCode); assert.equal(output.measurement.status, "observed");
  assert.equal(output.badge.parameters.facets, 8); assert.equal(output.badge.parameters.ior, 1.5); assert.equal(output.measurement.metrics["testCoveragePercent"]!.value, 50);
  assert.deepEqual(output.measurement.metrics["declaredTransitionEntries"]!.sourceHashes, [digest(table)]); assert.notEqual(digest(table), output.badge.observation.sourceHash);
  assert.ok(output.measurement.metricReceipts.every(receipt => receipt.targetHash === publication.claimHash && receipt.executionVerified === false));
  await assert.rejects(fixture.studio.badge({ contextId: context.id, publicationId: publication.id, render: false, consent: true, idempotencyKey: "badge-forged", metrics: { testCoveragePercent: 99 } }, access));
});

test("badge map links ignore fabricated HTTP coordinate authority and only use independently registered same-job authority", async t => {
  const coordinates = { longitude: 1, latitude: 2, verified: true, precision: "office" as const, persisted: true, indexed: true }, selected = input(); selected.jobs[0]!.coordinates = coordinates;
  const untrusted = await setup(t), first = await publicationFixture(untrusted, selected);
  const a = await untrusted.studio.badge({ contextId: first.context.id, publicationId: first.publication.id, render: false, consent: true, idempotencyKey: "no-fake-map" }, access);
  const untrustedOutput = (await finished(untrusted, first.context.id, a.id)).output as { links: { links: unknown[] } }; assert.deepEqual(untrustedOutput.links.links, []);
  const trusted = await setup(t, undefined, async jobId => ({ jobId, locationId: "real-source-office", sourceHash: "d".repeat(64), locationHash: "e".repeat(64), snapshotRevision: 7, persisted: true, indexed: true,
    verification: "verified", kind: "office", precision: "address", coordinates: { longitude: 121.5, latitude: 31.2, coordinateSystem: "WGS84" } })), second = await publicationFixture(trusted, selected);
  const b = await trusted.studio.badge({ contextId: second.context.id, publicationId: second.publication.id, render: false, consent: true, idempotencyKey: "trusted-map" }, access);
  const links = ((await finished(trusted, second.context.id, b.id)).output as { links: { links: Array<{ longitude: number; sourceHash: string }> } }).links.links;
  assert.equal(links.length, 1); assert.equal(links[0]!.longitude, 121.5); assert.equal(links[0]!.sourceHash, "d".repeat(64)); assert.notEqual(links[0]!.longitude, coordinates.longitude);
});

test("metric bytes changed after provisional measurement invalidate the entire badge instead of retaining measured geometry", async t => {
  const fixture = await setup(t), { context, publication } = await publicationFixture(fixture), tablePath = path.join(fixture.sourceRoot, "states.json");
  await fs.writeFile(tablePath, '{"idle":{"START":"running"}}');
  const execute = fixture.broker.execute.bind(fixture.broker); let reads = 0;
  t.mock.method(fixture.broker, "execute", async (...args: Parameters<EvidenceBroker["execute"]>) => {
    const value = await execute(...args); if (args[1].operation === "read" && args[1].path === "states.json" && ++reads === 3) await fs.writeFile(tablePath, '{"idle":{"START":"running","FAIL":"done"}}'); return value;
  });
  const pending = await fixture.studio.badge({ contextId: context.id, publicationId: publication.id, render: false, consent: true, idempotencyKey: "badge-late-source",
    metricSources: { root: fixture.sourceRoot, transition: { file: { path: "states.json", startLine: 1, endLine: 1 }, format: "json" } } }, access);
  const operation = await finished(fixture, context.id, pending.id); assert.equal(operation.status, "failed"); assert.equal(operation.errorCode, "studio_badge_measurement_stale"); assert.equal(operation.output, undefined);
});
