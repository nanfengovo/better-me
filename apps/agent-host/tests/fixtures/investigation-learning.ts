import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  careerRuntimeBinding, FreeChatTaskSchema, GROWTH_PRACTICE_STARTER_SOURCE, ProjectUnderstandingTaskSchema,
  type FreeChatTask, type LearningCommandInput,
} from "@better-me/agent-contracts";
import { StudioArtifactStore } from "../../src/career-studio/storage.js";
import { LearningPaths } from "../../src/growth/learning-service.js";
import { readPrivateJson } from "../../src/identity/private-json.js";
import { AgentTaskKernel } from "../../src/kernel/service.js";
import { validateCheckedPrivateStore } from "../../src/kernel/store-and-summary.js";
import { MemoryPreferences } from "../../src/memory/memory-review.js";
import { InvestigationLearning, transferEvidence } from "../../src/review/investigation-learning.js";

const owner = "review-synthetic-owner";
const access = { session: "review-fixture", valid: async () => true };
const scope = { rootScopeKey: "review-session", goal: "核对规则与依据" };
const common = { workspaceKey: "fixture-owner-room", rootScopeKey: scope.rootScopeKey, consent: true as const };
const local = careerRuntimeBinding({
  kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:1" },
});

export async function investigationExperiment(variant: "improve" | "unchanged" | "seen" | "unapplied" = "improve") {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "bm-review-")));
  const journal = path.join(dir, "journal");
  const kernel = new AgentTaskKernel({ ownerId: owner, directory: journal });
  const studio = new StudioArtifactStore(owner, path.join(dir, "studio"));
  let reads = 0;
  // Only this isolated fixture reads the newly created journal's compatibility
  // export. The adapter itself expects an authorized Host snapshot reader.
  const read = async (id: string) => {
    reads++;
    assert.match(id, /^ct_[0-9a-f]{32}$/u);
    return validateCheckedPrivateStore(owner, id, await readPrivateJson(path.join(journal, id + ".json")));
  };
  const review = new InvestigationLearning(studio, read);
  try {
    const folder = path.join(dir, "fixture");
    await mkdir(folder);
    await writeFile(path.join(folder, "loan.md"), "借阅上限是三册。PRIVATE_TOKEN_ONE");
    await writeFile(path.join(folder, "venue.md"), "活动室允许同时容纳八人。PRIVATE_TOKEN_TWO");
    const empty = await kernel.createTask({
      ...common, kind: "project_understanding", objective: "登记合成项目", idempotencyKey: "fixture-project",
      budget: { maxModelCalls: 80, maxToolCalls: 160, maxActiveMs: 600_000 },
      project: { projectKey: "rules", label: "rules", sourceText: "示例条款" },
    }, access);
    const p = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(empty.id, empty.revision, folder, access));
    const projects = [{ sessionId: p.id, revision: p.revision, grantIds: [p.project.grants[0]!.id] }];
    const prepare = async (key: string, question: string) => FreeChatTaskSchema.parse(await kernel.createTask({
      ...common, kind: "free_chat", objective: question, idempotencyKey: "fixture-" + variant + "-" + key, runtimeBinding: local,
      conversation: { messages: [{ id: key, role: "user", content: question }],
        context: { investigation: { messageId: key, projects } } },
    }, access));
    // The policy is scripted. The journal, directory access, repairs, cited
    // answer, runtime counters and receipt comparison all run through Host.
    async function run(task: FreeChatTask, name: string, hint?: { taskId: string; instruction: string }) {
      let call = 0;
      const trial = variant === "unapplied" ? undefined : hint;
      await kernel.run(task.id, "start", {
        expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint,
        runtimeBinding: task.runtimeBinding, consent: true,
      }, {
        runtimeFingerprint: "synthetic-policy", supportsChatPlanning: true, investigationTrial: trial,
        readLocalChatWindow: async () => 8192, checkEgress: async () => {},
        reasoner: async prompt => {
          const applied = JSON.parse(prompt).trialMethod;
          assert.equal(applied, trial?.instruction);
          // The no-injection arm produces a better answer by chance.
          const checked = Boolean(applied) || (variant === "unapplied" && !!hint);
          call++;
          if (call === 1) return JSON.stringify({ action: "read", target: "R1:" + name, input: "" });
          const invalid = call === 2 && (!checked || variant === "unchanged");
          return JSON.stringify({ action: "answer", target: "", input: invalid ? "错误编号 [S91]" : "按现有条款核对 [S1]。" });
        },
      }, access);
      for (let i = 0; i < 500; i++) {
        const saved = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
        if (saved.status !== "running") {
          assert.equal(saved.status, "awaiting_answer", saved.error);
          assert.ok(saved.reply?.meta?.localInvestigation);
          return saved;
        }
        await delay(10);
      }
      throw Error("fixture_timeout");
    }
    const first = await run(await prepare("initial", "请核对借阅规则"), "loan.md");
    const beforeConsent = await review.observe(scope, first.id);
    const readsBeforeConsent = reads;
    await review.follow(scope, projects, true);
    const recorded = await review.observe(scope, first.id);
    const duplicate = await review.observe(scope, first.id);
    const rerun = await run(await prepare("repeat", "请核对借阅规则"), "loan.md");
    const duplicateTask = await review.observe(scope, rerun.id);
    const candidates = await review.review(scope);
    const quiet = await review.review({ ...scope, goal: "不同目标" });
    const pattern = candidates[0]?.pattern;
    assert.ok(pattern, "expected a warning in the real investigation journal");
    const [control, trial] = [await prepare("control", "请核对活动室容量"), await prepare("trial", "请核对活动室容量")];
    await assert.rejects(review.startComparison(scope, pattern, first.id, trial.id));
    await assert.rejects(review.startComparison(scope, pattern, trial.id, trial.id));
    const hint = await review.startComparison(scope, pattern, control.id, trial.id);
    await assert.rejects(review.setMethod(scope, true));
    const file = variant === "seen" ? "loan.md" : "venue.md";
    const a = await run(control, file), b = await run(trial, file, hint);
    const proof = await review.comparison(scope);
    if (proof?.improved) await review.setMethod(scope, true);
    else await assert.rejects(review.setMethod(scope, true));
    const prefs = new MemoryPreferences(studio);
    const save = (value: string | null, expectedRevision: number) =>
      prefs.command({ action: "save", value, topic: "role", expectedRevision, consent: true });
    save("技术支持", 0);
    const next = await prepare("next-before", "接下来我适合做什么？");
    const changed = await prepare("next-after", "目标更改后如何调整？");
    const initial = await review.context(scope, next.id, { personal: true });
    save("系统研发", 1);
    const updated = await review.context(scope, changed.id, { personal: true });
    const methodOnly = await review.context(scope, changed.id, { method: true });
    const neither = await review.context(scope, changed.id);
    const alreadyCompleted = await review.context(scope, first.id, { personal: true, method: true });
    assert.deepEqual(alreadyCompleted, neither);
    const secondGoal = await review.context({ ...scope, goal: "别的任务" }, changed.id, { method: true });
    assert.deepEqual(secondGoal, neither);
    if (variant === "unchanged") {
      review.dismiss(scope, pattern);
      const extra = await run(await prepare("another", "借阅问题需要看到哪些条款"), "loan.md");
      assert.ok(await review.observe(scope, extra.id));
      assert.deepEqual(await review.review(scope), [], "dismissal also suppresses later repeats");
    }
    save(null, 2);
    const revoked = await review.context(scope, changed.id, { personal: true, method: true });
    await review.setMethod(scope, false);
    const methodOff = await review.context(scope, changed.id, { method: true });
    if (proof?.improved) await review.setMethod(scope, true);
    const state = studio.list("investigation-review-v1");
    assert.doesNotMatch(JSON.stringify(state), /PRIVATE_TOKEN|技术支持|系统研发|loan\.md|venue\.md|借阅|活动室/);
    await kernel.revokeProjectGrant(p.id, p.revision, projects[0]!.grantIds[0]!, access);
    const sourceOff = await review.context(scope, changed.id, { method: true });
    const afterRevoke = await review.review(scope);
    review.stop(scope);
    return { beforeConsent, readsBeforeConsent, recorded, duplicate, duplicateTask, candidates, quiet,
      proof, calls: [a.usage.modelCalls, b.usage.modelCalls], initial, updated, methodOnly, neither, revoked, methodOff, sourceOff, afterRevoke };
  } finally {
    studio.close();
    await kernel.close();
    await rm(dir, { recursive: true, force: true });
  }
}

export async function growthExperiment(assisted: boolean) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "bm-transfer-")));
  const kernel = new AgentTaskKernel({ ownerId: owner, directory: path.join(dir, "journal") });
  let time = Date.now();
  const service = new LearningPaths({ ownerId: owner, directory: path.join(dir, "learning"), kernel, clock: () => time });
  try {
    const material = await service.importMaterial({ requestId: "fixture-notes", consent: true,
      name: "合成资料.txt", mediaType: "text/plain", base64: Buffer.from("有回执则复用，回执丢失则先核对原操作。").toString("base64") }, access);
    let record = await service.create({ requestId: "fixture-path", consent: true, title: "恢复任务", weeklyHours: 4 }, access);
    let serial = 0;
    const send = async (input: LearningCommandInput) => record = await service.command(record.id,
      { ...input, expectedRevision: record.revision, consent: true, requestId: "step-" + ++serial }, access);
    await send({ kind: "select_passage", citation: { materialId: material.id, materialHash: material.hash,
      materialRevision: 1, page: 1, blockId: "b1", textHash: material.pages[0]!.blocks[0]!.hash } });
    const attempt = async (first: boolean) => {
      await send({ kind: "start_attempt", questionId: first ? "receipt-present-v1" : "receipt-missing-v1" });
      const attemptId = record.attempts.at(-1)!.id;
      if (first || assisted) await send({ kind: "reveal_hint", attemptId, draftAnswer: "先核对记录。" });
      await send({ kind: "submit_answer", attemptId, answer: first ? "复用回执" : "主动对账",
        explanation: "未知状态下避免重复操作。", decision: first ? "reuse_receipt" : "reconcile_unknown", attribution: "self_reported",
        sourceCode: first ? GROWTH_PRACTICE_STARTER_SOURCE : `function decide(input) {
          if (input.delivery === "unknown") return {kind:"reconcile",operationId:input.operationId};
          if (!input.checkpoint) return {kind:"lookup",noteId:input.sourceId};
          return {kind:"finish",answer:input.answer,explanation:input.explanation,
            citedSourceId:input.checkpoint.noteId,citedResultHash:input.checkpoint.resultHash};
        }` });
      for (let i = 0; i < 2; i++) await send({ kind: "step_attempt", attemptId, expectedTaskRevision: record.attempts.at(-1)!.task!.revision });
    };
    await attempt(true);
    const first = transferEvidence(owner, record);
    time = Date.parse(record.dueAt!) + 1;
    await attempt(false);
    const proof = transferEvidence(owner, record);
    const otherOwner = transferEvidence("other-owner", record);
    const repeated = structuredClone(record);
    repeated.attempts[1]!.questionId = repeated.attempts[0]!.questionId;
    assert.equal(transferEvidence(owner, repeated), undefined);
    const tampered = structuredClone(record);
    tampered.attempts[1]!.task!.practice.verificationHash = "0".repeat(64);
    assert.equal(transferEvidence(owner, tampered), undefined);
    const receipts = record.attempts.map(a => ({ question: a.questionId, hints: a.hints.length,
      passed: a.task?.practice.verification?.passed, total: a.task?.practice.verification?.total }));
    await service.revoke(material.id, "withdraw-learning", access);
    const revoked = transferEvidence(owner, await service.get(record.id, access));
    return { first, receipts, proof, otherOwner, revoked };
  } finally {
    await service.close(); await kernel.close(); await rm(dir, { recursive: true, force: true });
  }
}
