import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PhoneCollectionMemory } from "../src/phone-use/collection-memory.js";
import { createPhoneJobCollector } from "../src/phone-use/collector.js";
import { phoneRequestScope } from "../src/phone-use/discovery-operations.js";
import { createPhoneDriver } from "../src/phone-use/driver.js";
import { type PhoneCollectedJob, type PhoneOcrBlock } from "../src/phone-use/types.js";

const keyword = ".NET 全栈工程师";
const standardOptions = { platform: "boss", keyword, city: "上海", autoNavigate: false, autoRun: false } as const;
function job(id: string, salaryText: string): PhoneCollectedJob {
  return {
    id, platform: "boss", platformName: "BOSS直聘", title: ".NET 全栈工程师", company: "示例雇主" + id,
    tags: [], recruiterText: "示例 HR", salaryText, locationText: "上海", cardText: ".NET 全栈工程师", screenshotHash: "a".repeat(64),
    capturedAt: "2026-11-01T00:00:00Z", tapCenter: [0.5, 0.4],
  };
}

const listBlocks: PhoneOcrBlock[] = [
  { id: 1, text: "BOSS直聘", center: [0.5, 0.05], bbox: [0.4, 0.04, 0.6, 0.06], confidence: 1 },
  { id: 2, text: "职位", center: [0.1, 0.95], bbox: [0.05, 0.93, 0.15, 0.97], confidence: 1 },
  { id: 3, text: "消息", center: [0.5, 0.95], bbox: [0.4, 0.93, 0.6, 0.97], confidence: 1 },
];

function fixture(memory: PhoneCollectionMemory, cards: PhoneCollectedJob[], onTap?: () => Promise<void>) {
  const actions: string[] = [];
  let validScreen = true;
  const driver = {
    ...createPhoneDriver({}),
    getDiscoveryStatus: async () => ({ activeDeviceType: "ios-continuity" as const, androidDevices: [], discoveredApps: [] }),
    observe: async () => {
      actions.push("observe");
      return { ok: true, deviceType: "ios-continuity" as const, elapsedMs: 5, width: 400, height: 800,
        sha256: "b".repeat(64), imagePath: "/private/tmp/secret-frame.png", ocrEngine: "synthetic",
        blocks: validScreen ? listBlocks : [], cards: validScreen ? cards : [], humanGate: null };
    },
    tap: async () => { actions.push("tap"); await onTap?.(); return { ok: true }; },
    swipe: async () => { actions.push("swipe"); return { ok: true }; },
    key: async () => { actions.push("key"); return { ok: true }; },
  };
  return { actions, setScreen: (visible: boolean) => { validScreen = visible; },
    collector: createPhoneJobCollector({ memory, driver, detailSettleDelayMs: 0, sleep: async () => {} }) };
}
const scope = <T>(requester: string, fn: () => T): T => phoneRequestScope.run({ owner: requester }, fn);

test("restart restores pending detail without I/O; explicit resume observes original app before accepting inputs", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "phone-checkpoint-test-"));
  const oldStore = new PhoneCollectionMemory(root), newStore = new PhoneCollectionMemory(root);
  try {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const card = job("a", "25–35K"), original = fixture(oldStore, [card], () => { entered.resolve(); return release.promise; });
    const id = (await scope("scopeA", () => original.collector.startCollection("alice", {
      ...standardOptions, openDetail: true, visionModel: { model: "test", apiKey: "synthetic-secret-credential" },
    }))).session.sessionId;
    const oldStep = scope("scopeA", () => original.collector.stepCollection("alice", id));
    await entered.promise;
    const closing = original.collector.close(); release.resolve(); await closing; await oldStep; oldStore.close();

    const restored = fixture(newStore, [card]);
    assert.equal(scope("scopeB", () => restored.collector.getCollectionStatus("alice", id)).session, null);
    assert.equal(scope("scopeA", () => restored.collector.getCollectionStatus("bob", id)).session, null);
    const status = scope("scopeA", () => restored.collector.getCollectionStatus("alice")).session!;
    assert.equal(status.status, "paused_for_human");
    assert.equal(status.recoveryPending, true);
    assert.equal(status.pendingDetailJobId, card.id);
    assert.equal((await scope("scopeA", () => restored.collector.stepCollection("alice", id))).session.status, "paused_for_human");
    assert.deepEqual(restored.actions, []);

    restored.setScreen(false);
    const unsuccessful = await scope("scopeA", () => restored.collector.resumeCollection("alice", id));
    assert.equal(unsuccessful.session.recoveryPending, true);
    assert.deepEqual(restored.actions, ["observe"]);
    restored.setScreen(true);
    const ok = await scope("scopeA", () => restored.collector.resumeCollection("alice", id));
    assert.equal(ok.session.status, "running");
    assert.equal(ok.session.pendingDetailJobId, undefined);
    assert.deepEqual(restored.actions, ["observe", "observe"]);
    const disk = JSON.stringify(newStore.database("alice", false)!.prepare("SELECT * FROM runs").all());
    assert.doesNotMatch(disk, /secret-frame|synthetic-secret-credential|scopeA/);
    await restored.collector.close();
  } finally { oldStore.close(); newStore.close(); await rm(root, { recursive: true, force: true }); }
});

test("criteria revisions recheck observations, retain corrections, fence imports, then recall only a matching owner's history", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "phone-episodes-test-"));
  const memory = new PhoneCollectionMemory(root), nextMemory = new PhoneCollectionMemory(root);
  try {
    const { collector } = fixture(memory, [job("lower", "20-35K"), job("higher", "26-35K"), job("unknown", "薪资面议")]);
    const result = await scope("scopeA", () => collector.startCollection("alice", { ...standardOptions, maxJobs: 3 }));
    const id = result.session.sessionId;
    await scope("scopeA", () => collector.stepCollection("alice", id));
    await scope("scopeA", () => collector.reviewJob("alice", id, "higher", "exclude"));
    const updated = await scope("scopeA", () => collector.updateCriteria("alice", id, 1, 25_000));
    assert.equal(updated.session.criteriaVersion, 2);
    assert.deepEqual(updated.session.reviewedJobs?.map(j => j.review?.status), ["excluded", "excluded", "pending"]);
    assert.equal(updated.session.reviewedJobs?.[1]?.review?.userExcluded, true);
    await assert.rejects(scope("scopeA", () => collector.updateCriteria("alice", id, 1, null)), /criteria_version_conflict/);
    await assert.rejects(scope("scopeA", () => collector.withReviewedJobs("alice", id, 1, ["higher"], async () => 1)), /criteria_version_conflict/);
    await assert.rejects(scope("scopeA", () => collector.withReviewedJobs("alice", id, 2, ["higher"], async () => 1)), /collect_job_not_matched/);
    await scope("scopeA", () => collector.reviewJob("alice", id, "higher", "restore"));
    const release = Promise.withResolvers<void>(), admitted = Promise.withResolvers<void>();
    const acceptance = scope("scopeA", () => collector.withReviewedJobs("alice", id, 2, ["higher"], async jobs => {
      admitted.resolve(); await release.promise; return jobs.map(j => j.id);
    }));
    await admitted.promise;
    const changing = scope("scopeA", () => collector.updateCriteria("alice", id, 2, 26_000));
    assert.equal(scope("scopeA", () => collector.getCollectionStatus("alice", id)).session?.criteriaVersion, 2);
    release.resolve(); assert.deepEqual(await acceptance, ["higher"]); await changing;
    await scope("scopeA", () => collector.reviewJob("alice", id, "unknown", "exclude"));
    await scope("scopeA", () => collector.stopCollection("alice", id));
    await collector.close(); memory.close();

    const next = fixture(nextMemory, []);
    const last = scope("scopeA", () => next.collector.getCollectionStatus("alice", id)).session!;
    assert.equal(last.jobs[0]?.recruiterText, "示例 HR");
    assert.equal(last.criteriaVersion, 3); assert.deepEqual(last.jobs.map(j => j.id), ["higher"]);
    assert.equal(last.reviewedJobs?.find(j => j.id === "unknown")?.review?.userExcluded, true);
    const similar = await scope("new-login", () => next.collector.startCollection("alice", { ...standardOptions, keyword: "C# 全栈" }));
    const episode = similar.session.recalledEpisodes?.[0];
    assert.deepEqual([episode?.sessionId, episode?.matched, episode?.reviewed, episode?.minMonthlyCny, episode?.userExcludedCount],
      [id, 1, 3, 26000, 1]);
    assert.equal(similar.session.minMonthlyCny, undefined);
    assert.equal(similar.session.jobs.length, 0);
    await scope("new-login", () => next.collector.stopCollection("alice", similar.session.sessionId));
    const plural = await scope("new-login", () => next.collector.startCollection("alice", { ...standardOptions, platforms: ["boss", "liepin"] }));
    assert.equal(plural.session.recalledEpisodes, undefined);
    await scope("new-login", () => next.collector.stopCollection("alice", plural.session.sessionId));
    assert.equal(nextMemory.recall("alice", "all", keyword, "上海")[0]?.allApps, true);
    assert.ok(nextMemory.recall("alice", "boss", keyword, "上海").every(item => item.sessionId !== plural.session.sessionId));
    assert.deepEqual(nextMemory.recall("alice", "boss", "Java 全栈", "上海"), []);
    assert.deepEqual(nextMemory.recall("bob", "boss", keyword, "上海"), []);
    await next.collector.close();
  } finally { memory.close(); nextMemory.close(); await rm(root, { recursive: true, force: true }); }
});

test("another Host's manual exclusion invalidates a cached selection even without a criteria change", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "phone-revision-test-"));
  const firstMemory = new PhoneCollectionMemory(root), secondMemory = new PhoneCollectionMemory(root);
  try {
    const a = fixture(firstMemory, [job("test-job", "30-35K")]).collector;
    const b = fixture(secondMemory, []).collector;
    const { session } = await scope("login", () => a.startCollection("owner", { ...standardOptions, maxJobs: 1 }));
    const id = session.sessionId;
    await scope("login", () => a.stepCollection("owner", id));
    assert.equal(scope("login", () => b.getCollectionStatus("owner", id)).session?.jobs.length, 1);

    const entered = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>();
    const inFlight = scope("login", () => a.withReviewedJobs("owner", id, 1, ["test-job"], async () => {
      entered.resolve(); await proceed.promise; return "would-be admission";
    }));
    await entered.promise;
    await scope("login", () => b.reviewJob("owner", id, "test-job", "exclude"));
    proceed.resolve(); await assert.rejects(inFlight, /collection_checkpoint_conflict/);
    await assert.rejects(scope("login", () => a.withReviewedJobs("owner", id, 1, ["test-job"], async () => 1)), /collect_job_not_matched/);
    assert.equal(scope("login", () => a.getCollectionStatus("owner", id)).session?.jobs.length, 0);
    await a.close(); await b.close();
  } finally { firstMemory.close(); secondMemory.close(); await rm(root, { recursive: true, force: true }); }
});

test("archiving clears the working cursor and bounds historical runs and evidence together", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "phone-retention-test-"));
  const memory = new PhoneCollectionMemory(root);
  try {
    const { collector } = fixture(memory, [job("sample", "25-35K")]);
    const ids: string[] = [];
    for (let i = 0; i < 11; i++) {
      const { session } = await collector.startCollection("alice", { ...standardOptions, maxJobs: 1 });
      ids.push(session.sessionId);
      await collector.stepCollection("alice", session.sessionId);
    }
    const db = memory.database("alice", false)!;
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE cursor IS NULL").get()?.n, 10);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM evidence").get()?.n, 10);
    assert.equal(collector.getCollectionStatus("alice", ids[0]).session, null);
    assert.equal(memory.recall("alice", "boss", keyword, "上海").length, 3);
    await collector.close();
  } finally { memory.close(); await rm(root, { recursive: true, force: true }); }
});
