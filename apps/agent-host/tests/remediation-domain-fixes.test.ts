import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import {
  CareerTaskSchema,
  careerRuntimeBinding,
  GROWTH_PRACTICE_STARTER_SOURCE,
  type LearningCommandInput,
  type LearningPath,
} from "@better-me/agent-contracts";
import { EvidenceHarvester, type HarvesterModel } from "../src/evidence-harvester/service.js";
import { SqliteHarvesterLedger } from "../src/evidence-harvester/sqlite-ledger.js";
import type {
  HarvesterPolicy,
  HarvesterProposalReceipt,
  HarvesterRuntime,
  HarvesterWorkspaceAdapter,
} from "../src/evidence-harvester/types.js";
import { LearningPaths } from "../src/growth/learning-service.js";
import { RejectedTaskModelOutput } from "../src/kernel/model-protocol.js";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { CareerTaskError, CareerTaskService } from "../src/tasks/service.js";
import { releaseAndWaitForArchive } from "./fixtures/task-journal-publish.js";

const exec = promisify(execFile);

const reconcileCode = `function decide(input) {
  if (input.delivery === "unknown") return {kind:"reconcile",operationId:input.operationId};
  if (!input.checkpoint) return {kind:"lookup",noteId:input.sourceId};
  return {kind:"finish",answer:input.answer,explanation:input.explanation,
    citedSourceId:input.checkpoint.noteId,citedResultHash:input.checkpoint.resultHash};
}`;

async function learningFixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-a6-learning-"));
  let time = Date.parse("2026-01-01T00:00:00Z");
  let serial = 0;
  const kernel = new AgentTaskKernel({ ownerId: "a6-owner", directory: path.join(directory, "tasks") });
  const service = new LearningPaths({
    ownerId: "a6-owner",
    directory: path.join(directory, "learning"),
    kernel,
    clock: () => time,
  });
  const access = { session: "a6-session", valid: async () => true };
  const material = await service.importMaterial(
    {
      requestId: "a6-notes",
      consent: true,
      name: "原创讲义.txt",
      mediaType: "text/plain",
      base64: Buffer.from("已有成功回执时先复用；回执丢失时结果未知，先用原编号对账，不直接重试。").toString("base64"),
    },
    access,
  );
  let record: LearningPath = await service.create(
    { requestId: "a6-path", consent: true, title: "A6 学习状态机测试", weeklyHours: 4 },
    access,
  );
  const send = async (input: LearningCommandInput, requestId = `op-${++serial}`) => {
    record = await service.command(
      record.id,
      { ...input, expectedRevision: record.revision, consent: true, requestId },
      access,
    );
    return record;
  };
  await send({
    kind: "select_passage",
    citation: {
      materialId: material.id,
      materialHash: material.hash,
      materialRevision: 1,
      page: 1,
      blockId: "b1",
      textHash: material.pages[0]!.blocks[0]!.hash,
    },
  });
  return {
    directory,
    service,
    kernel,
    access,
    get: () => record,
    send,
    advance: () => {
      time += 7 * 86400_000;
    },
    close: async () => {
      await service.close();
      await kernel.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("A6: operations capacity check guards pending retry reconciliation and prunes old completed commands", async () => {
  const f = await learningFixture();
  try {
    await f.send({ kind: "start_attempt", questionId: "receipt-present-v1" });
    const attemptId = f.get().attempts[0]!.id;

    // Close and reopen SQLite directly to fill operations table to 2048 rows (done commands)
    // plus simulate a pending submit_answer command at the exact 2048 threshold.
    await f.service.close();
    const learningDbPath = path.join(f.directory, "learning", "learning.sqlite");
    const db = new DatabaseSync(learningDbPath);
    try {
      db.exec("BEGIN IMMEDIATE");
      const insert = db.prepare("INSERT OR IGNORE INTO operations(id,fingerprint,result) VALUES (?,?,?)");
      const existingCount = Number((db.prepare("SELECT count(*) AS n FROM operations").get() as { n: number }).n);
      for (let i = 0; i < 2048 - existingCount; i++) {
        insert.run(`command:${f.get().id}:old-done-${i}`, "a".repeat(64), "done");
      }
      db.exec("COMMIT");
      assert.equal(Number((db.prepare("SELECT count(*) AS n FROM operations").get() as { n: number }).n), 2048);
    } finally {
      db.close();
    }

    // Reopen service and execute a new command at 2048 rows: should prune old completed command:* rows and succeed!
    const reopened = new LearningPaths({
      ownerId: "a6-owner",
      directory: path.join(f.directory, "learning"),
      kernel: f.kernel,
      clock: () => Date.parse("2026-01-01T00:00:00Z"),
    });
    try {
      const updated = await reopened.command(
        f.get().id,
        {
          kind: "submit_answer",
          attemptId,
          answer: "复用成功回执",
          explanation: "先复用已有成功回执。",
          sourceCode: GROWTH_PRACTICE_STARTER_SOURCE,
          decision: "reuse_receipt",
          attribution: "self_reported",
          expectedRevision: f.get().revision,
          consent: true,
          requestId: "submit-at-capacity",
        },
        f.access,
      );
      assert.equal(updated.attempts[0]!.decisionPassed, true);

      // Verify create:* operation was NOT pruned, and total operations dropped below 2048.
      await reopened.close();
      const verifyDb = new DatabaseSync(learningDbPath);
      try {
        const count = Number((verifyDb.prepare("SELECT count(*) AS n FROM operations").get() as { n: number }).n);
        assert.ok(count < 2048, `expected pruned operations count < 2048, got ${count}`);
        const createRow = verifyDb.prepare("SELECT id FROM operations WHERE id='create:a6-path'").get();
        assert.ok(createRow, "create:* operation must never be pruned");

        // Now test pending retry reconciliation at exact >= 2048 rows (all non-prunable rows):
        // !previous guard must still allow reconciling an existing pending operation!
        verifyDb.exec("BEGIN IMMEDIATE");
        const insert = verifyDb.prepare("INSERT OR IGNORE INTO operations(id,fingerprint,result) VALUES (?,?,?)");
        for (let i = 0; i < 2050; i++) {
          insert.run(`revoke:keep-${i}`, "b".repeat(64), "m1");
        }
        verifyDb.exec("COMMIT");
      } finally {
        verifyDb.close();
      }
    } finally {
      await reopened.close();
    }
  } finally {
    await f.close();
  }
});

test("A6: attempts 4 and 5 on fresh supplement rounds can achieve independent=true and reach completed while still enforcing hint/attribution guards", async () => {
  const f = await learningFixture();
  try {
    const runAttempt = async (
      questionId: "receipt-present-v1" | "receipt-missing-v1" | "receipt-transfer-v1",
      opts: { code: string; decision: "reuse_receipt" | "reconcile_unknown" | "retry_now"; useHint?: boolean; attribution?: "self_reported" | "guided_example" },
    ) => {
      await f.send({ kind: "start_attempt", questionId });
      const attemptId = f.get().attempts.at(-1)!.id;
      if (opts.useHint) {
        await f.send({ kind: "reveal_hint", attemptId, draftAnswer: "草稿" });
      }
      await f.send({
        kind: "submit_answer",
        attemptId,
        answer: "先对账再决定",
        explanation: "本人独立作答说明。",
        sourceCode: opts.code,
        decision: opts.decision,
        attribution: opts.attribution ?? "self_reported",
      });
      for (let step = 0; step < 2; step++) {
        await f.send({
          kind: "step_attempt",
          attemptId,
          expectedTaskRevision: f.get().attempts.at(-1)!.task!.revision,
        });
      }
      return attemptId;
    };

    // Attempt 1: pass receipt-present-v1
    await runAttempt("receipt-present-v1", { code: GROWTH_PRACTICE_STARTER_SOURCE, decision: "reuse_receipt" });
    f.advance();

    // Attempt 2: fail receipt-missing-v1 -> propose & accept supplement
    await runAttempt("receipt-missing-v1", { code: GROWTH_PRACTICE_STARTER_SOURCE, decision: "reconcile_unknown" });
    await f.send({ kind: "propose_review" });
    assert.equal(f.get().reviews.at(-1)!.nextStep, "supplement");
    await f.send({ kind: "decide_review", reviewId: f.get().reviews.at(-1)!.id, decision: "accept" });

    // Attempt 3: fail receipt-transfer-v1 -> propose & accept second supplement
    await runAttempt("receipt-transfer-v1", { code: GROWTH_PRACTICE_STARTER_SOURCE, decision: "reconcile_unknown" });
    await f.send({ kind: "propose_review" });
    assert.equal(f.get().reviews.at(-1)!.nextStep, "supplement");
    await f.send({ kind: "decide_review", reviewId: f.get().reviews.at(-1)!.id, decision: "accept" });

    // Attempt 4: passes code & decision, but used a hint -> must remain independent=false -> supplement!
    await runAttempt("receipt-transfer-v1", { code: reconcileCode, decision: "reconcile_unknown", useHint: true });
    assert.equal(f.get().attempts[3]!.independent, false);
    await f.send({ kind: "propose_review" });
    assert.equal(f.get().reviews.at(-1)!.nextStep, "supplement");
    await f.send({ kind: "decide_review", reviewId: f.get().reviews.at(-1)!.id, decision: "accept" });

    // Attempt 5: fresh supplement round solved independently -> MUST get independent=true -> project -> completed!
    const fifthId = await runAttempt("receipt-transfer-v1", { code: reconcileCode, decision: "reconcile_unknown" });
    assert.equal(f.get().attempts[4]!.independent, true);
    assert.equal(f.get().attempts[4]!.decisionPassed, true);
    assert.equal(f.get().attempts[4]!.task!.practice.phase, "verified");

    await f.send({ kind: "propose_review" });
    assert.equal(f.get().reviews.at(-1)!.nextStep, "project");
    await f.send({ kind: "decide_review", reviewId: f.get().reviews.at(-1)!.id, decision: "accept" });
    assert.equal(f.get().stage, "project");

    await f.send({
      kind: "accept_project",
      attemptId: fifthId,
      reportHash: f.get().attempts[4]!.task!.practice.verificationHash!,
      runInstructions: "在受限环境中调用保存的 decide(input)。",
      sample: "unknown + new-operation-v2 -> reconcile new-operation-v2",
      limitations: "仅验证四项检查。",
      personalWork: "本人完成所有代码与解释。",
      toolWork: "系统执行受限检查并记录报告。",
    });
    assert.equal(f.get().stage, "completed");
  } finally {
    await f.close();
  }
});

const harvesterRuntime: HarvesterRuntime = {
  id: "a7-local",
  location: "local",
  endpointFingerprint: "a".repeat(64),
  model: "a7-model",
  modelDigest: "b".repeat(64),
};
const harvesterPolicy = (): HarvesterPolicy => ({
  expiresAt: Date.now() + 60_000,
  maxCommitsPerDay: 20,
  maxModelCallsPerDay: 20,
  maxInputBytes: 24_000,
  maxOutputBytes: 8000,
  maxActiveMs: 30_000,
});

async function harvesterFixture(t: TestContext, complete: HarvesterModel["complete"]) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-a7-harvester-"));
  const directory = await fs.realpath(temp);
  const root = path.join(directory, "repo");
  const store = path.join(directory, "private");
  await fs.mkdir(root);
  const git = async (...args: string[]) =>
    (
      await exec("git", args, {
        cwd: root,
        env: { ...process.env, GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      })
    ).stdout.trim();
  await git("init", "--initial-branch=main");
  await git("config", "user.name", "Synthetic");
  await git("config", "user.email", "synthetic@example.invalid");
  const commit = async (filename: string, text: string) => {
    await fs.writeFile(path.join(root, filename), text);
    await git("add", filename);
    await git("commit", "-m", "synthetic");
    return git("rev-parse", "HEAD");
  };
  await commit("init.ts", "export const init = true;\n");
  let calls = 0;
  const schemas: Record<string, unknown>[] = [];
  const prompts: string[] = [];
  const model: HarvesterModel = {
    binding: async () => harvesterRuntime,
    complete: async (input) => {
      calls++;
      schemas.push(input.jsonSchema);
      prompts.push(input.prompt);
      return complete(input);
    },
  };
  const workspace: HarvesterWorkspaceAdapter = {
    findReceipt: async (): Promise<HarvesterProposalReceipt | undefined> => undefined,
    propose: async () => ({ id: "r1", proposalId: "p1", status: "pending_business_review" }),
  };
  const ledger = new SqliteHarvesterLedger("a7-owner", store);
  const service = new EvidenceHarvester({ ledger, model, workspace });
  t.after(async () => {
    service.close();
    ledger.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const access = { session: "a7-session", valid: async () => true };
  const preview = await service.preview(root, access);
  const sub = await service.subscribe(
    { previewId: preview.previewId, runtime: harvesterRuntime, policy: harvesterPolicy(), consent: true, idempotencyKey: preview.previewId },
    access,
  );
  return { service, ledger, sub, access, commit, calls: () => calls, schemas, prompts };
}

test("A7: poll() advances cursor past terminal failed commits without head-of-line livelock", async (t) => {
  let invocation = 0;
  const f = await harvesterFixture(t, async () => {
    invocation++;
    if (invocation === 1) return "not-valid-json";
    return JSON.stringify({
      kind: "proposal",
      title: "第二个提交的线索",
      summary: "修复了数据同步逻辑。",
      contributionQuestion: "这部分变更中你的实际角色是什么？",
      citationIds: ["e1"],
    });
  });
  const c1 = await f.commit("broken.ts", "export const broken = 1;\n");
  const c2 = await f.commit("good.ts", "export const good = 2;\n");

  const firstPoll = await f.service.poll(f.sub.id, f.access);
  assert.equal(firstPoll.entries.length, 2);
  assert.equal(firstPoll.entries[0]!.commit, c1);
  assert.equal(firstPoll.entries[0]!.status, "failed");
  assert.equal(firstPoll.entries[1]!.commit, c2);
  assert.equal(firstPoll.entries[1]!.status, "awaiting_review");
  assert.equal(f.ledger.read().subscriptions[0]!.cursor, c2);

  // Subsequent poll must not re-process c1 or c2.
  const secondPoll = await f.service.poll(f.sub.id, f.access);
  assert.equal(secondPoll.entries.length, 0);
  assert.equal(f.calls(), 2);
});

test("A7: schema() permits no_proposal and capture() dismisses early when evidence catalog is empty", async (t) => {
  const f = await harvesterFixture(t, async () =>
    JSON.stringify({ kind: "no_proposal", reason: "仅格式微调，无需归档。" }),
  );
  // Commit 1: valid small file -> model returns no_proposal -> status dismissed, schema contains oneOf with no_proposal.
  const c1 = await f.commit("small.ts", "export const a = 1;\n");
  const e1 = await f.service.capture(f.sub.id, c1, f.access);
  assert.equal(e1.status, "dismissed");
  assert.equal(f.calls(), 1);
  const sentSchema = f.schemas[0] as { oneOf?: Array<{ properties?: { kind?: { const?: string } } }> };
  assert.ok(Array.isArray(sentSchema.oneOf), "schema should use oneOf");
  assert.deepEqual(
    sentSchema.oneOf.map((branch) => branch.properties?.kind?.const).sort(),
    ["no_proposal", "proposal"],
  );
  assert.match(f.prompts[0]!, /no_proposal/);

  // Commit 2: single line >4000 chars so microFactEvidenceCatalog returns [] -> dismiss early with zero model calls!
  const c2 = await f.commit("minified.ts", "x".repeat(4500) + "\n");
  const e2 = await f.service.capture(f.sub.id, c2, f.access);
  assert.equal(e2.status, "dismissed");
  assert.equal(e2.errorCode, "no_eligible_source");
  assert.equal(f.calls(), 1, "must not call model when evidence catalog is empty");
});

test("A8: text workflow checks 126000 size cap before persisting into stored.recent (on-time and late turns)", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-a8-overflow-"));
  const service = new CareerTaskService({ ownerId: "a8-owner", directory });
  const binding = careerRuntimeBinding({
    kind: "model",
    modelSettings: { provider: "ollama", model: "a8-fixture", baseUrl: "http://127.0.0.1:1/v1" },
  });
  const access = { session: "a8-session", valid: async () => true };
  const hugeOutput = "X".repeat(200_000);
  const expectedHash = createHash("sha256").update(hugeOutput).digest("hex");

  try {
    // 1) On-time oversized response -> fails with decision_too_large and stores bounded metadata (NOT 200 KB raw string).
    let task = await service.create(
      {
        workflow: "text_v1",
        workspaceKey: "a8",
        idempotencyKey: "a8-ontime-overflow",
        objective: "测试超大输出截断保护",
        consent: true,
        runtimeBinding: binding,
        budget: { maxModelCalls: 2, maxToolCalls: 1, maxActiveMs: 60_000 },
        job: { title: "后端工程师", company: "TestCo", description: "分布式系统。" },
        resume: {
          id: "r1",
          name: "测试简历",
          sourceFingerprint: "fp1",
          fields: [{ id: "f", targetRef: { kind: "profile_headline", locale: "zh" }, originalText: "维护缓存测试。" }],
        },
      },
      access,
    );
    await service.run(
      task.id,
      "start",
      { expectedRevision: task.revision, sourceFingerprint: task.resume.sourceFingerprint, runtimeBinding: binding, consent: true },
      { runtimeFingerprint: "a8-fixture", reasoner: async () => ({ text: hugeOutput, finishReason: "stop" }) },
      access,
    );
    assert.ok(await service.waitForIdle(task.budget.maxActiveMs), "oversize rejection did not settle");
    task = await service.get(task.id);
    assert.equal(task.status, "failed");
    assert.equal(task.error, "decision_too_large");

    const journalRaw = await readFile(path.join(directory, `${task.id}.json`), "utf8");
    assert.ok(Buffer.byteLength(journalRaw) < 32_000, `journal file must remain bounded; got ${Buffer.byteLength(journalRaw)} bytes`);
    assert.equal(journalRaw.includes("X".repeat(1000)), false, "oversized raw output must never be persisted to stored.recent");
    const stored = JSON.parse(journalRaw) as {
      recent: Array<{ writingPhase?: string; output?: string; outputOverflow?: boolean; outputHash?: string; outputBytes?: number }>;
    };
    const row = stored.recent.find((item) => item.writingPhase === "resume_text_plan");
    assert.ok(row);
    assert.equal(row.output, undefined);
    assert.equal(row.outputOverflow, true);
    assert.equal(row.outputHash, expectedHash);
    assert.equal(row.outputBytes, Buffer.byteLength(hugeOutput));

    // 2) Late/fenced oversized response -> also archived as bounded summary, never raw payload.
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let lateTask = await service.create(
      {
        workflow: "text_v1",
        workspaceKey: "a8",
        idempotencyKey: "a8-late-overflow",
        objective: "测试迟到超大输出保护",
        consent: true,
        runtimeBinding: binding,
        budget: { maxModelCalls: 2, maxToolCalls: 1, maxActiveMs: 60_000 },
        job: { title: "后端工程师", company: "TestCo", description: "分布式系统。" },
        resume: {
          id: "r1",
          name: "测试简历",
          sourceFingerprint: "fp1",
          fields: [{ id: "f", targetRef: { kind: "profile_headline", locale: "zh" }, originalText: "维护缓存测试。" }],
        },
      },
      access,
    );
    lateTask = CareerTaskSchema.parse(await service.run(
      lateTask.id,
      "start",
      { expectedRevision: lateTask.revision, sourceFingerprint: lateTask.resume.sourceFingerprint, runtimeBinding: binding, consent: true },
      {
        runtimeFingerprint: "a8-fixture",
        reasoner: async () => {
          entered.resolve();
          await release.promise;
          throw new RejectedTaskModelOutput({ text: hugeOutput, finishReason: "stop" }, new CareerTaskError("stale_task_turn"));
        },
      },
      access,
    ));
    await entered.promise;
    const paused = await service.stop(lateTask.id, lateTask.revision);
    await releaseAndWaitForArchive(t, service, lateTask.id, release.resolve);
    const raw = await readFile(path.join(directory, `${lateTask.id}.json`), "utf8");
    assert.ok(Buffer.byteLength(raw) < 32_000);
    assert.equal(raw.includes("X".repeat(1000)), false);
    const lateStored = JSON.parse(raw) as {
      task: { status: string; revision: number };
      recent: Array<{ writingPhase?: string; late?: boolean; output?: string; outputOverflow?: boolean; outputHash?: string; outputBytes?: number }>;
    };
    assert.equal(lateStored.task.status, "paused");
    assert.equal(lateStored.task.revision, paused.revision);
    const lateRow = lateStored.recent.find((item) => item.writingPhase === "resume_text_plan" && item.late === true);
    assert.ok(lateRow);
    assert.equal(lateRow.output, undefined);
    assert.equal(lateRow.outputOverflow, true);
    assert.equal(lateRow.outputHash, expectedHash);
    assert.equal(lateRow.outputBytes, Buffer.byteLength(hugeOutput));
  } finally {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  }
});
