import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { careerRuntimeBinding, FreeChatTaskSchema, type FreeChatTask } from "@better-me/agent-contracts";
import { planChatDelivery, planLocalFreeChat } from "../src/kernel/free-chat.js";
import { finishResumePage, prepareResumeReading, selectedResume } from "../src/kernel/resume-reading.js";
import { AgentTaskKernel } from "../src/kernel/service.js";

const noSkills = { loaded: [], canLoad: false };
const windowSize = 4096;
const count = (text: string) => Array.from(text).length;

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "resume-repack-"));
  const kernel = new AgentTaskKernel({ ownerId: "test-owner", directory });
  t.after(async () => {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  });
  const experiences = Array.from({ length: 6 }, (_, index) => {
    const id = "job-" + index;
    const claims = Array.from({ length: 3 }, (_, row) => ({
      targetRef: { kind: "claim_text" as const, locale: "zh" as const, experienceId: id, claimId: "line-" + row },
      kind: "action", tags: [], text: "工作" + index + "要点" + row + "。" + "分支测试".repeat(155),
    }));
    return { id, type: "work" as const, title: "测试", organization: "合成企业" + index, claims };
  });
  const objective = "根据选中的材料给我一个具体的例子。";
  return FreeChatTaskSchema.parse(await kernel.createTask({
    kind: "free_chat", workspaceKey: "packing", consent: true, idempotencyKey: "local-resume-packing", objective,
    runtimeBinding: careerRuntimeBinding({
      kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:11434/v1" },
    }),
    conversation: { messages: [{ id: "request", role: "user", content: objective }],
      context: { resumeEditContext: { locale: "zh", profile: { skills: [] }, experiences },
        resumeSummary: { recentExperience: "DUPLICATE_TEXT" } } },
  }, { session: "test", valid: async () => true }));
}

function selection(task: FreeChatTask, sources: unknown[]) {
  return { kind: "resume_selection", turn: task.turn, fingerprint: task.sourceFingerprint, sources };
}

function delivery(task: FreeChatTask, items?: string[], action?: string) {
  return { kind: "chat_delivery", turn: task.turn,
    state: { plan: { kind: "plan_delivery", count: 0, criteria: ["引用原文"], action }, items } };
}

test("multiple pages are repacked against the final chat, draft and review budgets without renumbering", async t => {
  const task = await fixture(t);
  const saved = selection(task, ["E6.3", "E4.2", "E5.1", "E2.1", "E3.3", "E1.2"]);
  const chat = planLocalFreeChat(task, [saved], windowSize, noSkills, count)!;
  const draft = planChatDelivery(task, [saved, delivery(task)], windowSize, noSkills, count)!.local!;
  const review = planChatDelivery(task, [saved, delivery(task, ["复核结果".repeat(400)])], windowSize, noSkills, count)!.local!;
  for (const result of [chat, draft, review]) {
    assert.ok(result.budget.fits);
    assert.ok(result.budget.estimatedInputTokens <= result.budget.inputLimit);
    assert.match(result.prompt, /E6\.3/);
    assert.match(result.prompt, /工作5要点2/);
    assert.doesNotMatch(result.prompt, /E1\.1|DUPLICATE_TEXT|工作0要点0/);
  }
  assert.ok(draft.prompt.includes("E4.2"));
  assert.ok((review.prompt.match(/工作\d要点/g)?.length ?? 0) < draft.prompt.match(/工作\d要点/g)!.length);
  assert.ok(review.prompt.includes("复核结果"));
});

test("split claims bind to Unicode-safe source ranges while edit proposals require intact target fields", async t => {
  const task = await fixture(t);
  const resume = task.conversation.context!.resumeEditContext!;
  const experience = resume.experiences[5]!;
  const claim = experience.claims[2]!;
  const original = "甲🔍乙".repeat(2900);
  claim.text = original;
  const journal: unknown[] = [];
  let checkpoint;
  while (!selectedResume(task, journal)) {
    const request = prepareResumeReading(task, journal, noSkills, windowSize, count, true);
    const id = request.ids.find(value => value.startsWith("E6.3")) ?? request.ids[0]!;
    const result = finishResumePage(request, { sources: [id] });
    assert.equal(result.preview, undefined);
    checkpoint = result.checkpoint;
    journal.push(checkpoint);
    assert.ok(journal.length <= request.pages.length);
  }
  assert.ok(checkpoint?.sources);
  const spans = checkpoint.sources.filter(ref => typeof ref !== "string");
  assert.ok(spans.length > 1);
  const selected = spans.at(-1)!;
  assert.ok(selected.start > 0);
  assert.equal(selected.end, original.length);
  const grant = selection(task, [selected]);
  const answer = planLocalFreeChat(task, [grant], windowSize, noSkills, count)!;
  assert.ok(answer.budget.fits);
  const match = answer.prompt.match(/E6\.3 \[UTF16 (\d+):(\d+)\)/);
  assert.ok(match);
  assert.equal(Number(match[1]), selected.start);
  assert.ok(Number(match[2]) <= selected.end);
  assert.ok(answer.prompt.includes(original.slice(selected.start, Number(match[2]))));
  assert.doesNotMatch(answer.prompt, /\\ud[89a-f][0-9a-f]{2}|targetRef/i);
  const edit = planChatDelivery(task, [grant, delivery(task, undefined, "resume_proposal")], windowSize, noSkills, count)!.local!;
  assert.equal(edit.budget.fits, false);
  assert.ok(edit.prompt.includes(original));
  assert.ok(edit.prompt.includes('"claimId":"line-2"'));
  assert.equal(claim.text, original);
  assert.throws(() => selectedResume(task, [selection(task, [{ id: "E6.3", start: 2, end: 4 }])]), /resume_reading_changed/);
});

test("intermediate diagnosis only previews a validated finding from the current page", async t => {
  const task = await fixture(t);
  const reading = prepareResumeReading(task, [], noSkills, windowSize, count);
  const good = { source: reading.ids[0], advice: "补充使用的测试方法，说明负责的具体环节。" };
  const rejected = { source: reading.ids[1], advice: "个人主导上线并提升吞吐量 787%。" };
  const result = finishResumePage(reading, { findings: [rejected, good] });
  assert.ok(result.preview?.includes(good.source!));
  assert.ok(result.preview?.includes(good.advice));
  assert.doesNotMatch(result.preview!, /787|主导上线/);
});
