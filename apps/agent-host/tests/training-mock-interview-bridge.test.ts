import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { TrainingMockInterviewSourceSchema, type TrainingMockInterviewSource } from "@better-me/agent-contracts";
import { LearningStore } from "../src/growth/learning-store.js";
import { TrainingKits } from "../src/growth/training-kits.js";
import type { TrainingAuthor } from "../src/growth/training-model.js";

const PIN = "a".repeat(64);
const TASK_ID = `ct_${"b".repeat(32)}`;

function createScriptedAuthor(): TrainingAuthor {
  return {
    async pin() {
      return PIN;
    },
    async diagnose() {
      return {
        route: "studio",
        practiceActions: ["write"],
        observation: "原答只提到了重试，没有交代请求幂等键与状态回查条件。",
        nextStep: "在两个不同业务故障情境下写清幂等判重与恢复条件。",
      };
    },
    async design() {
      return {
        kind: "studio",
        title: "幂等重试与状态对账",
        decisionCondition: {
          subject: "支付网关扣款回执",
          firstState: "unconfirmed",
        },
        scenes: [
          {
            brief: "支付回调超时重试",
            situation: "网关超时但扣款状态未知，上游准备再次发起请求。",
            steps: [
              {
                mode: "write",
                prompt: "说明你会先读取哪项幂等记录，以及什么条件下拒绝二次扣款。",
                followUp: "补充写出在回执未确认时先查状态再决定的判断顺序。",
                extend: "如果查询接口本身也限流超时，你会把请求转入哪种异步对账队列？",
              },
            ],
          },
          {
            brief: "仓储入库重复消息",
            situation: "消息队列投递至少一次，同一批次入库单号再次到达消费者。",
            steps: [
              {
                mode: "write",
                prompt: "说明消费者如何判断该入库单已处理并保持库存不重复累加。",
                followUp: "补充写出唯一业务单号索引与幂等回执返回逻辑。",
                extend: "当上游允许合法冲正重发时，如何区分重复投递与新版本冲正单？",
              },
            ],
          },
        ],
      };
    },
    async program() {
      return "";
    },
  };
}

test("TrainingKits binds verified MockInterview answer gaps, rejects clear/missing answers, and preserves provenance across save & list", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bm-interview-kit-"));
  const store = new LearningStore("usr_interview_bridge", dir);
  try {
    const access = { session: "sess_1", valid: async () => true };
    const verifiedSource: TrainingMockInterviewSource = {
      taskId: TASK_ID,
      answerId: "ans_2",
      quote: "当时接口超时我就直接加了三次重试。",
      assessment: "partial",
      gap: "未说明幂等键与结果未知时的状态回查机制",
      focusQuestion: "如果下游超时但其实已经写入，直接重试会发生什么？",
      gapItem: "高并发接口幂等与容错设计",
    };
    let currentSource: TrainingMockInterviewSource | undefined = verifiedSource;

    const kits = new TrainingKits(
      store,
      createScriptedAuthor(),
      () => Date.parse("2026-11-26T12:00:00.000Z"),
      undefined,
      async ref => {
        if (ref.taskId === currentSource?.taskId && ref.answerId === currentSource.answerId) {
          return structuredClone(currentSource);
        }
        return undefined;
      },
    );

    // 1. Unknown or clear answerId is rejected with training_interview_source_changed
    await assert.rejects(
      () =>
        kits.plan(
          {
            requestId: randomUUID(),
            goal: "补齐幂等重试闭环",
            evidence: "原答只写了重试三次",
            mockInterviewRef: { taskId: TASK_ID, answerId: "ans_clear_or_missing" },
            consent: true,
            engine: { type: "local", model: "gemma4:e2b-it-qat" },
          },
          access,
        ),
      /training_interview_source_changed/,
    );

    // 2. Verified partial/unsupported answer resolves full provenance into plan -> build -> keep -> list
    const plan = await kits.plan(
      {
        requestId: randomUUID(),
        goal: "针对「高并发接口幂等与容错设计」补齐：未说明幂等键与结果未知时的状态回查机制",
        evidence: "原答：当时接口超时我就直接加了三次重试。",
        mockInterviewRef: { taskId: TASK_ID, answerId: "ans_2" },
        consent: true,
        engine: { type: "local", model: "gemma4:e2b-it-qat" },
      },
      access,
    );
    assert.deepEqual(plan.mockInterviewSource, verifiedSource);

    const built = await kits.build({ planId: plan.id, requestId: randomUUID(), consent: true }, access);
    assert.deepEqual(built.mockInterviewSource, verifiedSource);

    const kept = await kits.command(built.id, { action: "keep", revision: built.revision }, access);
    assert.equal(kept.kit?.saved, true);
    assert.deepEqual(kept.kit?.mockInterviewSource, verifiedSource);

    const listed = await kits.list(access);
    assert.equal(listed.length, 1);
    assert.deepEqual(listed[0]?.mockInterviewSource, verifiedSource);

    // 3. If underlying interview source mutates before build, build fails closed
    const stalePlan = await kits.plan(
      {
        requestId: randomUUID(),
        goal: "针对「高并发接口幂等与容错设计」补齐：未说明幂等键与结果未知时的状态回查机制",
        evidence: "原答：当时接口超时我就直接加了三次重试。",
        mockInterviewRef: { taskId: TASK_ID, answerId: "ans_2" },
        consent: true,
        engine: { type: "local", model: "gemma4:e2b-it-qat" },
      },
      access,
    );
    currentSource = { ...verifiedSource, gap: "来源记录发生变化" };
    await assert.rejects(
      () => kits.build({ planId: stalePlan.id, requestId: randomUUID(), consent: true }, access),
      /training_interview_source_changed/,
    );
  } finally {
    await store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("English behavioral interview gaps carry their mode through plan, build and list; legacy sources without mode still parse", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bm-interview-kit-en-"));
  const store = new LearningStore("usr_interview_bridge_en", dir);
  try {
    const access = { session: "sess_en", valid: async () => true };
    const source: TrainingMockInterviewSource = {
      taskId: TASK_ID,
      answerId: "ans_en",
      quote: "I talked to the other team and we fixed it.",
      assessment: "unsupported",
      gap: "The Action and Result are vague: what did you personally do and what changed?",
      focusQuestion: "Tell me about a conflict with a stakeholder in another region.",
      gapItem: "Cross-cultural stakeholder management",
      interviewLanguage: "en",
      interviewTrack: "behavioral",
    };
    const legacy = { ...source } as Partial<TrainingMockInterviewSource>;
    delete legacy.interviewLanguage;
    delete legacy.interviewTrack;
    assert.equal(TrainingMockInterviewSourceSchema.safeParse(legacy).success, true);
    assert.equal(TrainingMockInterviewSourceSchema.safeParse({ ...source, interviewLanguage: "fr" }).success, false);
    const kits = new TrainingKits(store, createScriptedAuthor(), () => Date.parse("2026-11-26T12:00:00.000Z"), undefined,
      async ref => (ref.taskId === source.taskId && ref.answerId === source.answerId ? structuredClone(source) : undefined));
    const plan = await kits.plan({
      requestId: randomUUID(),
      goal: `Close the gap on "${source.gapItem}": ${source.gap}`,
      evidence: `Interview question: ${source.focusQuestion}`,
      mockInterviewRef: { taskId: TASK_ID, answerId: "ans_en" },
      consent: true,
      engine: { type: "local", model: "gemma4:e2b-it-qat" },
    }, access);
    assert.deepEqual(plan.mockInterviewSource, source);
    const built = await kits.build({ planId: plan.id, requestId: randomUUID(), consent: true }, access);
    assert.deepEqual(built.mockInterviewSource, source);
    const kept = await kits.command(built.id, { action: "keep", revision: built.revision }, access);
    assert.deepEqual(kept.kit?.mockInterviewSource, source);
    const listed = await kits.list(access);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.mockInterviewSource?.interviewLanguage, "en");
    assert.equal(listed[0]?.mockInterviewSource?.interviewTrack, "behavioral");
  } finally {
    await store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("a linked interview practice reads the approved original and checks access again before reuse", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bm-interview-memory-"));
  const store = new LearningStore("interview-memory-owner", directory);
  t.after(async () => { await store.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const access = { session: "session", valid: async () => true };
  const author = createScriptedAuthor(), diagnose = author.diagnose.bind(author);
  const quote = "面试官追问合成项目中如何防止重复扣款。", goal = "核对本人职责";
  const reference = { id: "e".repeat(64), revision: 1 };
  let granted = true, seen = "";
  author.diagnose = (...args) => { seen = args[3]; return diagnose(...args); };
  const training = new TrainingKits(store, author, undefined, undefined, undefined, async ref => {
    if (!granted || ref.id !== reference.id || ref.revision !== reference.revision) throw Error("task_memory_invalidated");
    return { goal, quote };
  });
  const input = { goal, interviewRef: reference.id, memoryReference: reference,
    consent: true as const, engine: { type: "local" as const, model: "synthetic" } };
  await assert.rejects(training.plan({ ...input, requestId: randomUUID(), evidence: "client replacement" }, access), /training_interview_source_changed/);
  assert.equal(seen, "");
  const plan = await training.plan({ ...input, requestId: randomUUID() }, access);
  assert.equal(seen, quote);
  const built = await training.build({ planId: plan.id, requestId: randomUUID(), consent: true }, access);
  assert.deepEqual(built.memoryReference, reference);
  const kept = (await training.command(built.id, { action: "keep", revision: built.revision }, access)).kit!;
  granted = false;
  await assert.rejects(training.get(kept.id, access), /task_memory_invalidated/);
  await assert.rejects(training.command(kept.id, { action: "keep", revision: kept.revision }, access), /task_memory_invalidated/);
});
