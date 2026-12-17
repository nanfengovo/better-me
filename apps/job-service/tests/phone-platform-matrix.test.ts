import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createToolRegistry, queryJobs, type ToolResult, type TrustedToolContext } from "@better-me/opportunities";
import { reconcilePhoneJobEvidence } from "../../agent-host/src/phone-use/job-evidence.js";
import { assessPhoneJobTarget } from "../../agent-host/src/phone-use/job-target.js";
import { parsePhoneJobCards } from "../../agent-host/src/phone-use/platform-parsers.js";
import { PHONE_PLATFORMS, type PhoneCollectedJob, type PhoneOcrBlock } from "../../agent-host/src/phone-use/types.js";
import {
  createPhoneCardsTools, type PhoneCardsPreview, type PhoneCapturedCard, type PhonePlatform,
} from "../src/phone-cards.js";
import type { ImportReceipt } from "../src/repository-schema.js";
import { openJobRepository } from "../src/repository.js";

const at = "2026-12-15T01:00:00.000Z";

function block(id: number, text: string, y: number, x = 0.05, right = 0.65): PhoneOcrBlock {
  return { id, text, confidence: 0.98, bbox: [x, y, right, y + 0.03], center: [(x + right) / 2, y + 0.015] };
}

// The second batch repeats the same employers and titles with a different location or work mode.
function readCard(provider: PhonePlatform, index: number, frame: number) {
  const company = index % 50;
  const blocks = provider === "linkedin" ? [
    block(1, "C# Software Engineer", 0.17),
    block(2, `Synthetic Examples ${company}`, 0.215),
    block(3, index < 50 ? "Shanghai, China (Hybrid)" : "Shanghai, China (On-site)", 0.25),
    block(4, "Actively recruiting", 0.29),
  ] : [
    block(1, "C# 软件开发工程师", 0.18),
    block(2, "20-35K", 0.18, 0.7, 0.95),
    block(3, `合成科技${company}有限公司`, 0.23),
    block(4, index < 50 ? "上海·浦东新区" : "上海·徐汇区", 0.27),
  ];
  const hash = createHash("sha256").update(`synthetic-${provider}-${frame}`).digest("hex");
  const parsed = parsePhoneJobCards(provider, undefined, blocks, hash, at);
  assert.equal(parsed.length, 1);
  const card = parsed[0]!;
  assert.equal(card.platform, provider);
  assert.equal(card.salaryText, provider === "linkedin" ? undefined : "20-35K");
  assert.equal(assessPhoneJobTarget(card, "C#", "上海").status, "matched");
  return card;
}

function context(idempotencyKey?: string): TrustedToolContext {
  return {
    requestId: "phone-matrix", actorScope: "synthetic-test", allowedEffects: ["read-index", "local-write"],
    signal: new AbortController().signal, budget: { requests: 0, bytes: 1_000_000, timeoutMs: 10_000 },
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
}

function value<T>(result: ToolResult<T>): T {
  assert.ok(result.ok, result.ok ? "" : JSON.stringify(result));
  return result.value;
}

for (const provider of PHONE_PLATFORMS) {
  test(`phone ${provider}: 110 synthetic Shanghai C# reads persist as 100 jobs across two batches`, async t => {
    const seen = new Map<string, PhoneCollectedJob>();
    for (let frame = 0; frame < 110; frame++) {
      // Overlap by ten rows at the boundary and change the screenshot hashes on reread.
      const index = frame < 50 ? frame : frame - 10;
      const { job, kind } = reconcilePhoneJobEvidence(seen, readCard(provider, index, frame));
      assert.equal(kind, frame >= 50 && frame < 60 ? "unchanged" : "new");
      seen.set(job.id, job);
    }
    assert.equal(seen.size, 100);
    const cards = Array.from(seen.values(), (job): PhoneCapturedCard => ({
      platform: provider, hostJobId: job.id, title: job.title, company: job.company,
      locationText: job.locationText, ...(job.salaryText ? { salaryText: job.salaryText } : {}), cardText: job.cardText,
      screenshotHash: job.screenshotHash, capturedAt: job.capturedAt,
    }));

    const dir = await mkdtemp(join(tmpdir(), "phone-matrix-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "jobs.sqlite");
    const repo = openJobRepository(path, { now: () => at });
    const imported = new Set<string>();
    try {
      const registry = createToolRegistry(createPhoneCardsTools({ repository: repo, now: () => at }));
      let revision = 0;
      for (const offset of [0, 50]) {
        const input = { provider, cards: cards.slice(offset, offset + 50), capturedAt: at, expectedRevision: revision };
        const preview = value(await registry.execute<PhoneCardsPreview>("jobs.preview-phone-cards", input, context()));
        assert.equal(preview.cards.length, 50);
        assert.ok(preview.cards.every(card => !card.existing));
        const receipt = value(await registry.execute<ImportReceipt>("jobs.import-phone-cards", {
          ...input, previewFingerprint: preview.previewFingerprint, reviewed: true,
        }, context(`phone-matrix-${provider}-${offset}`)));
        assert.equal(receipt.counts.newJobs, 50);
        assert.deepEqual(new Set(receipt.jobIds), new Set(preview.cards.map(card => card.jobId)));
        for (const id of receipt.jobIds) imported.add(id);
        revision = receipt.revision;
      }
      assert.equal(imported.size, 100);
      const repeated = value(await registry.execute<PhoneCardsPreview>("jobs.preview-phone-cards", {
        provider, cards: [cards[49], cards[50], cards[49]], capturedAt: at, expectedRevision: revision,
      }, context()));
      assert.equal(repeated.cards.length, 2);
      assert.ok(repeated.cards.every(card => card.existing && imported.has(card.jobId)));
    } finally { repo.close(); }

    const reopened = openJobRepository(path, { readOnly: true });
    try {
      const snapshot = await reopened.readSnapshot();
      assert.equal(snapshot.jobs.length, 100);
      assert.deepEqual(new Set(snapshot.jobs.map(job => job.id)), imported);
      assert.equal(snapshot.listings.length, 100);
      assert.ok(snapshot.listings.every(row => row.sourceId === `phone-mirror-${provider}`));
      const live = await queryJobs(snapshot, {
        market: "domestic", disclosedChinaScope: true, includeUnknownLocations: false, jobIds: [...imported],
        workCountryCodes: ["CN"], workRegionGroups: [["上海市", "上海", "Shanghai"]], page: { limit: 100 },
      }, { now: at });
      assert.equal(live.totalJobs, 100);
      assert.deepEqual(new Set(live.items.map(item => item.job.id)), imported);
    } finally { reopened.close(); }
  });
}
