import assert from "node:assert/strict";
import test from "node:test";
import { createJobApplication } from "../src/application.ts";
import { createJobHttpServer } from "../src/http.ts";
import { openJobRepository } from "../src/repository.ts";

test("reviewed cards use the authenticated application routes and become searchable with original evidence", async () => {
  const at = "2026-10-19T02:00:00Z";
  const token = "synthetic-reviewed-http-token-0123456789";
  const repository = openJobRepository(":memory:", { now: () => at });
  // This test proves receipt reads and command replay do not write. Independent
  // background enrichment has its own tests and must not mutate this baseline.
  const app = createJobApplication({ repository, now: () => at, backgroundEnrichment: false });
  const server = createJobHttpServer({ registry: app.registry, token, allowedOrigins: ["http://atlas-ui.invalid"], port: 0 });
  const { url } = await server.listen();
  const pageUrl = "https://www.liepin.com/zhaopin/?key=C%23&city=020&dq=020";
  const card = { platform: "猎聘", url: "https://www.liepin.com/job/1234567890.shtml", title: "合成 C# 工程师", company: "合成上海企业", locationText: "上海-浦东新区",
    cardText: "合成 C# 工程师 合成上海企业 上海-浦东新区", evidence: { pageUrl, cardSelector: ".jobCardPcContainer", fields: [
      { field: "url", selector: "a[href]", text: "https://www.liepin.com/job/1234567890.shtml" },
      { field: "title", selector: ".title", text: "合成 C# 工程师" },
      { field: "company", selector: ".companyName", text: "合成上海企业" },
      { field: "locationText", selector: ".location", text: "上海-浦东新区" },
    ] } };
  async function request(path: string, payload?: unknown, key?: string) {
    const response = await fetch(`${url}/api/v1/${path}`, { method: payload === undefined ? "GET" : "POST", headers: {
      Authorization: `Bearer ${token}`, Origin: "http://atlas-ui.invalid", "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}),
    }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
    const result = await response.json() as { ok: boolean; value: any };
    assert.equal(response.status, 200); assert.equal(result.ok, true); return result.value;
  }
  try {
    const input = { provider: "liepin", pageUrl, capturedAt: at, cards: [card], expectedRevision: 0 };
    const preview = await request("jobs/reviewed-cards/preview", input);
    assert.equal((await repository.readSnapshot()).jobs.length, 0);
    const command = { ...input, previewFingerprint: preview.previewFingerprint, reviewed: true };
    assert.deepEqual(await request("jobs/reviewed-cards/receipt", command, "synthetic-reviewed-key"), { receipt: null });
    assert.equal((await repository.readSnapshot()).jobs.length, 0, "receipt lookup must not create the missing import");
    const receipt = await request("jobs/reviewed-cards/import", command, "synthetic-reviewed-key");
    assert.equal(receipt.counts.newJobs, 1);
    const committedSnapshot = await repository.readSnapshot();
    assert.deepEqual(await request("jobs/reviewed-cards/receipt", command, "synthetic-reviewed-key"), { receipt });
    assert.deepEqual(await request("jobs/reviewed-cards/receipt", command, "different-key"), { receipt: null });
    assert.deepEqual(await repository.readSnapshot(), committedSnapshot);
    assert.deepEqual(await request("jobs/reviewed-cards/import", command, "synthetic-reviewed-key"), receipt);
    const result = await request("jobs/search", { search: { text: "C# 上海", mode: "fuzzy" }, market: "global" });
    assert.equal(result.totalJobs, 1);
    const detail = await request(`jobs/${preview.cards[0].jobId}`);
    assert.equal(detail.job.title.value, card.title); assert.equal(detail.company.names[0], card.company);
    assert.equal(detail.sources[0].attribution.label, "猎聘");
    assert.equal(detail.listings[0].canonicalUrl, card.url);
    assert.equal(detail.snapshots[0].completeness, "excerpt");
    assert.equal(detail.observations.length, 1); assert.equal(detail.observations[0].availability, "unknown");
    const snapshot = await request("dataset/export");
    assert.equal(snapshot.locations[0].raw, card.locationText); assert.equal(snapshot.locations[0].coordinates, undefined);
    const conflictCompany = "另一家合成企业，不得覆盖";
    const conflict = { ...card, company: conflictCompany, cardText: card.cardText.replace(card.company, conflictCompany),
      evidence: { ...card.evidence, fields: card.evidence.fields.map(field => field.field === "company" ? { ...field, text: conflictCompany } : field) } };
    const nextUrl = "https://www.liepin.com/job/1234567891.shtml";
    const next = { ...card, url: nextUrl, evidence: { ...card.evidence,
      fields: card.evidence.fields.map(field => field.field === "url" ? { ...field, text: nextUrl } : field) } };
    const partialInput = { ...input, expectedRevision: snapshot.revision, cards: [conflict, next] };
    const partialPreview = await request("jobs/reviewed-cards/preview", partialInput);
    assert.equal(partialPreview.cards.length, 1); assert.equal(partialPreview.conflicts.length, 1);
    const partialCommand = { ...partialInput, previewFingerprint: partialPreview.previewFingerprint, reviewed: true };
    const partialReceipt = await request("jobs/reviewed-cards/import", partialCommand, "synthetic-http-partial");
    assert.equal(partialReceipt.counts.newJobs, 1);
    assert.deepEqual(partialReceipt.conflicts, partialPreview.conflicts);
    assert.deepEqual(await request("jobs/reviewed-cards/import", partialCommand, "synthetic-http-partial"), partialReceipt);
    const preserved = await request(`jobs/${preview.cards[0].jobId}`);
    assert.deepEqual(preserved.job, detail.job); assert.deepEqual(preserved.company, detail.company);
    const finalBefore = await request("dataset/export");
    const freshUrl = "https://www.liepin.com/job/1234567892.shtml";
    const fresh = { ...card, url: freshUrl, evidence: { ...card.evidence,
      fields: card.evidence.fields.map(field => field.field === "url" ? { ...field, text: freshUrl } : field) } };
    const mixedInput = { ...input, capturedAt: "2026-10-19T01:59:00Z", expectedRevision: finalBefore.revision, cards: [card, fresh] };
    const mixedPreview = await request("jobs/reviewed-cards/preview", mixedInput);
    assert.equal(mixedPreview.cards.length, 1);
    assert.deepEqual(mixedPreview.skippedStaleCards, [{ sourceRecordId: "1234567890", url: card.url, latestObservedAt: at }]);
    const mixedCommand = { ...mixedInput, previewFingerprint: mixedPreview.previewFingerprint, reviewed: true };
    const originalImport = repository.importSnapshot.bind(repository);
    let lost = false;
    repository.importSnapshot = async (...args) => {
      const result = await originalImport(...args);
      if (!lost) { lost = true; throw new Error("Synthetic fault after durable SQLite commit"); }
      return result;
    };
    const first = await fetch(`${url}/api/v1/jobs/reviewed-cards/import`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, Origin: "http://atlas-ui.invalid",
        "Content-Type": "application/json", "Idempotency-Key": "synthetic-audit-mixed" },
      body: JSON.stringify(mixedCommand),
    });
    assert.equal(first.ok, false);
    const mixedReceipt = await request("jobs/reviewed-cards/import", mixedCommand, "synthetic-audit-mixed");
    assert.equal(mixedReceipt.counts.newJobs, 1);
    assert.deepEqual(mixedReceipt.skippedStaleCards, mixedPreview.skippedStaleCards);
    assert.deepEqual(await request("jobs/reviewed-cards/receipt", mixedCommand, "synthetic-audit-mixed"), { receipt: mixedReceipt });
    assert.deepEqual((await request(`jobs/${preview.cards[0].jobId}`)).job, detail.job);
  } finally { await app.shutdown(); await server.close(); repository.close(); }
});
