import assert from "node:assert/strict";
import test from "node:test";
import type { ToolHandlerContext } from "@better-me/opportunities";
import { parsePhoneJobCards } from "../../agent-host/src/phone-use/platform-parsers";
import { assessPhoneJobTarget } from "../../agent-host/src/phone-use/job-target";
import {
  createPhoneCardsTools, phoneCardRecordId, phoneCardsPage, phoneCardsPreviewFingerprint, PreviewPhoneCardsInputSchema,
} from "../../job-service/src/phone-cards";
import { openJobRepository } from "../../job-service/src/repository";
import { toPhoneCapturedCardPayload } from "../src/services/phone-use-client";

const at = "2026-12-10T00:00:00.000Z";
const provider = "boss";
const pay = ["25-30K", "35-40K"];

function capture(salaries: string[]) {
  const jobs = parsePhoneJobCards(provider, salaries.map((salary, index) => ({
    index, bbox: [0.05, 0.2 + index * 0.25, 0.95, 0.4 + index * 0.25], tapCenter: [0.4, 0.26 + index * 0.25],
    blocks: [], ocrLines: [`C# 软件开发工程师 ${salary}`, "示例科技 已上市", "3-5年 本科 C# SQL", "上海"],
  })), [], "a".repeat(64), at);
  assert.equal(new Set(jobs.map(job => job.id)).size, salaries.length);
  for (const job of jobs) assert.equal(assessPhoneJobTarget(job, "C#", "上海", 25_000).status, "matched");
  return jobs.map(job => toPhoneCapturedCardPayload(job, provider));
}

function context(key: string): ToolHandlerContext {
  return {
    requestId: key, actorScope: "synthetic-variant", idempotencyKey: key, signal: new AbortController().signal,
    budget: { requests: 0, bytes: 1_000_000, timeoutMs: 10_000 },
    consumeRequests() { throw Error("Unexpected network access"); }, consumeBytes() {}, throwIfCancelled() {},
  };
}

function fixture() {
  const repository = openJobRepository(":memory:", { now: () => at });
  const [preview, commit, lookup] = createPhoneCardsTools({ repository, now: () => at });
  const run = async (batch: ReturnType<typeof capture>, key: string) => {
    const expectedRevision = (await repository.readSnapshot()).revision;
    const input = PreviewPhoneCardsInputSchema.parse({ provider, capturedAt: at, expectedRevision, cards: batch });
    const ctx = context(key);
    const result = await preview.execute(input, ctx);
    assert.equal(result.cards.length, batch.length);
    assert.equal((await repository.readSnapshot()).revision, expectedRevision);
    const command = { ...input, reviewed: true as const, previewFingerprint: result.previewFingerprint };
    const receipt = await commit.execute(command, ctx);
    assert.deepEqual(await commit.execute(command, ctx), receipt);
    return result.cards;
  };
  return { repository, run, lookup };
}

test("two conflicting OCR offers survive Web serialization, preview, import and repeated selections without splitting an existing listing", async () => {
  const cards = capture(pay);
  const { repository, run, lookup } = fixture();
  try {
    const initial = cards[0]!;
    const { hostJobId, ...oldCard } = initial;
    assert.ok(hostJobId);
    const previous = (await run([oldCard], "legacy"))[0]!;
    const previousInput = { provider: "boss" as const, cards: [oldCard], expectedRevision: 0, capturedAt: at };
    const replay = { ...previousInput, cards: [initial], reviewed: true as const, previewFingerprint: phoneCardsPreviewFingerprint(previousInput) };
    assert.ok((await lookup.execute(replay, context("legacy"))).receipt, "updated UI can recover a prior ordinary-card receipt");
    const imported = await run(cards, "selected");
    assert.deepEqual(imported.map(card => card.salaryText), pay);
    assert.equal(imported[0]!.jobId, previous.jobId);
    assert.equal(imported[0]!.sourceRecordId, phoneCardRecordId(provider, oldCard));
    assert.notEqual(imported[1]!.jobId, previous.jobId);
    assert.notEqual(imported[1]!.listingId, previous.listingId);
    const reselected = await run(capture([...pay].reverse()), "reversed");
    assert.deepEqual(reselected.map(card => card.jobId), imported.map(card => card.jobId).reverse());
    const upgraded = await run([{ ...cards[1]!, jdText: "测试岗位详情", screenshotHash: "b".repeat(64) }], "detail");
    assert.equal(upgraded[0]!.jobId, imported[1]!.jobId);
    assert.equal((await repository.readSnapshot()).jobs.length, 2);
  } finally {
    repository.close();
  }
});

for (const highFirst of [false, true]) {
  test(`fresh OCR scans keep the right detail for each salary when the ${highFirst ? "higher offer" : "pair"} was imported first`, async () => {
    const { repository, run } = fixture();
    try {
      const high = highFirst ? (await run(capture([pay[1]!]), "high-first"))[0]! : undefined;
      const pair = await run(capture(pay), "pair");
      if (high) assert.equal(pair[1]!.jobId, high.jobId);
      const next = await run(capture([pay[1]!]), "high-alone");
      assert.equal(next[0]!.jobId, pair[1]!.jobId);
      for (const [index, salary] of pay.entries()) {
        const [single] = capture([salary]);
        const result = await run([{ ...single!, jdText: "职责 " + salary, screenshotHash: String(index).repeat(64) }], "detail-" + index);
        assert.equal(result[0]!.jobId, pair[index]!.jobId);
      }
      const reversed = await run(capture([...pay].reverse()), "reversed");
      assert.deepEqual(reversed.map(row => row.jobId), pair.map(row => row.jobId).reverse());
      const snapshot = await repository.readSnapshot();
      assert.equal(snapshot.jobs.length, 2);
      for (const row of pair) {
        const job = snapshot.jobs.find(item => item.id === row.jobId)!;
        assert.equal(job.description, "职责 " + row.salaryText);
        assert.equal(snapshot.compensations.find(item => job.compensationIds.includes(item.id))?.raw, row.salaryText);
      }
    } finally {
      repository.close();
    }
  });
}

test("duplicate frames still collapse and an old client cannot silently discard contradictory same-screen offers", () => {
  const job = capture([pay[0]!])[0]!;
  const old = { platform: provider, title: job.title, company: job.company, locationText: job.locationText,
    salaryText: job.salaryText, cardText: job.cardText, screenshotHash: job.screenshotHash, capturedAt: at } as const;
  const page = (cards: (typeof job)[]) => phoneCardsPage({ provider, capturedAt: at, cards });
  assert.equal(page([old, { ...old, screenshotHash: "c".repeat(64), jdText: "详细说明" }]).records.length, 1);
  assert.equal(page([old, { ...old, salaryText: pay[1] }]).records.length, 2);
  const input = { provider, expectedRevision: 0, capturedAt: at, cards: [{ ...old, hostJobId: "ui-card-1" }] };
  assert.equal(PreviewPhoneCardsInputSchema.safeParse(input).success, false);
});
