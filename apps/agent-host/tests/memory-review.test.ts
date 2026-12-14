import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { CorrectionMemoryItem } from "@better-me/agent-contracts";
import { StudioArtifactStore } from "../src/career-studio/storage.js";
import { MemoryPreferences, MemoryReview, suggestMemoryReview } from "../src/memory/memory-review.js";

const date = (day: number) => `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`;
const scope = { workspaceKey: "synthetic-workspace", resumeId: "synthetic-resume", sourceFingerprint: "synthetic-original" };
const fixture = (id: string, quote: string, project = "A"): CorrectionMemoryItem => ({
  reference: { id, revision: 2 }, status: "active", focus: "metric", scope, evidenceId: "ev-fixture",
  sourceTaskId: "ct_00000000000000000000000000000000", source: { field: "测试", quote,
    target: { kind: "claim_text", experienceId: project, claimId: "claim", locale: "zh" } },
});
async function sandbox(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "memory-review-")));
  const store = new StudioArtifactStore("synthetic-owner", root);
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  return store;
}

test("preferences distinguish effective and recorded time, including explicit withdrawal", async t => {
  const preferences = new MemoryPreferences(await sandbox(t));
  const save = (expectedRevision: number, value: string | null, effectiveAt?: string) =>
    ({ action: "save" as const, expectedRevision, value, effectiveAt, topic: "cities" as const, consent: true as const });
  assert.equal(preferences.command(save(0, "上海"), date(1)).revision, 1);
  assert.equal(preferences.command(save(1, "苏州"), date(9)).revision, 2);
  assert.equal(preferences.command(save(2, "杭州", date(3)), date(10)).revision, 3);
  assert.equal(preferences.command({ action: "read", effectiveAt: date(5), knownAt: date(5) }).current[0]?.value, "上海");
  assert.equal(preferences.command({ action: "read", effectiveAt: date(5), knownAt: date(10) }).current[0]?.value, "杭州");
  assert.equal(preferences.command({ action: "read", effectiveAt: date(11), knownAt: date(11) }).current[0]?.value, "苏州");
  assert.equal(preferences.command(save(3, null), date(11)).current.length, 0);
  assert.throws(() => preferences.command(save(0, "其他"), date(11)), /task_memory_revision_conflict/);
});

test("idle review resumes a persisted schedule once and only suggests across the same field and project", async t => {
  const store = await sandbox(t);
  const active = [fixture("one", "12,000"), fixture("two", "12,000"), fixture("other", "不同", "B")];
  assert.deepEqual(suggestMemoryReview(active).map(item => item.kind), ["duplicate"]);
  assert.deepEqual(suggestMemoryReview([...active, fixture("changed", "20,000")]).map(item => item.kind), ["possible_conflict"]);
  let inspections = 0;
  const create = () => new MemoryReview(store, async () => { inspections++; return active; });
  const can = async () => {};
  const before = Date.parse(date(11));
  const scheduled = await create().command({ action: "schedule", consent: true }, can, before);
  assert.equal(scheduled.status, "waiting");
  assert.equal((await create().command({ action: "read" }, can, before)).status, "waiting");
  assert.equal(inspections, 0);
  const verified = await create().command({ action: "read" }, can, before + 180_000);
  assert.equal(verified.status, "reviewed");
  assert.equal(verified.suggestions[0]?.kind, "duplicate");
  assert.equal((await create().command({ action: "read" }, can, before + 181_000)).revision, verified.revision);
  assert.equal(inspections, 1);
});

test("backdated and scheduled changes cannot swallow a current withdrawal or its retry", async t => {
  const preferences = new MemoryPreferences(await sandbox(t));
  const save = (expectedRevision: number, value: string | null, effectiveAt?: string) =>
    ({ action: "save" as const, expectedRevision, value, effectiveAt, topic: "cities" as const, consent: true as const });
  preferences.command(save(0, "杭州", date(4)), date(5));
  preferences.command(save(1, null, date(1)), date(6));
  assert.throws(() => preferences.command(save(1, null), date(7)), /revision_conflict/);
  const result = preferences.command(save(2, null), date(7));
  assert.equal(result.revision, 3);
  assert.deepEqual(result.current, []);
  assert.equal(preferences.command(save(2, null), date(8)).revision, 3);
  assert.equal(result.history[0]?.validUntil, date(7));
  assert.equal(result.history[1]?.validUntil, date(4));
  preferences.command(save(3, "上海", date(11)), date(8));
  preferences.command(save(4, "苏州", date(11).replace(".000Z", "Z")), date(9));
  assert.deepEqual(preferences.current(date(10)), []);
  assert.equal(preferences.current(date(11))[0]?.value, "苏州");
  const now = preferences.command({ action: "read" }, date(11));
  assert.equal(now.history[3]?.validUntil, date(11).replace(".000Z", "Z"));
  assert.deepEqual(now.current, preferences.current(date(11)));
  assert.equal(preferences.command({ action: "read", knownAt: date(8), effectiveAt: date(11) }).current[0]?.value, "上海");
});
