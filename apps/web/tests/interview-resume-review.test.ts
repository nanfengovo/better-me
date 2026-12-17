import assert from "node:assert/strict";
import test from "node:test";
import type { CareerTaskEvidence, MockInterviewReceipt, MockInterviewTask } from "@better-me/agent-contracts";
import { interviewReview, resumeReviewChecks } from "../src/lib/interview-resume-review";

const answer = "我只协助设计校验规则，生产部署由平台团队负责。此前说的 30% 还未核实。";
const original = "主导生产上线，降低延迟 40%。";
const receipt: MockInterviewReceipt["answers"][number] = {
  answerId: "a2", quote: "我只协助设计校验规则", assessment: "clear", gap: "请核实原始记录。",
  improvedExpression: "模型参考措辞", evidenceIds: ["e2", "cited"],
};
const own: CareerTaskEvidence = {
  id: "e2", kind: "user_statement", sourceId: "answer:a2", excerpt: answer, label: "回答", hash: "test",
};
const claim: CareerTaskEvidence = {
  id: "cited", kind: "resume", sourceId: "claim:c1", excerpt: original, label: "c1", hash: "test",
};
const task: Pick<MockInterviewTask, "conversation"|"matching"|"evidence"> = {
  matching: {
    rawJd: "负责上线。", allowedProfileEntryIds: ["c1", "c2"],
    sessionClaims: { c1: original, c2: answer, "profile:skills": "Docker", "statement:11": "未公开陈述" },
  },
  conversation: { messages: [
    { id: "q1", role: "assistant", content: "如何验收？" }, { id: "a1", role: "user", content: "我做过验收。" },
    { id: "q2", role: "assistant", content: "谁负责上线？" }, { id: "a2", role: "user", content: answer },
    { id: "q3", role: "assistant", content: "你如何核对数据？" },
  ] },
  evidence: [own, claim],
};

test("review pairs the actual question and unabridged answer with explicitly cited frozen resume text", () => {
  const result = interviewReview(task, receipt)!;
  assert.equal(result.question, "谁负责上线？");
  assert.equal(result.answer, answer);
  assert.equal(result.number, 2);
  assert.deepEqual(result.cited, [{ id: "c1", text: original, partial: false }]);
  assert.deepEqual(result.choices.map(item => item.id), ["c1", "c2"]);
  assert.deepEqual(interviewReview(task, { ...receipt, evidenceIds: ["e2"] })!.cited, [], "even an identical string is not a citation");
});

test("partial citations have to match the frozen span and never conceal the rest of the sentence", () => {
  const page = { ...claim, startOffset: 2, endOffset: 6, sourceLength: original.length, excerpt: original.slice(2, 6) };
  const read = (source: CareerTaskEvidence) => interviewReview({ ...task, evidence: [own, source] }, receipt)!.cited;
  assert.deepEqual(read(page), [{ id: "c1", text: original, partial: true }]);
  for (const invalid of [
    { ...page, excerpt: "完全不同" }, { ...page, startOffset: 0 }, { ...page, sourceLength: 100 },
    { ...claim, revokedSource: true }, { ...claim, label: "c2" }, { ...claim, sourceId: "claim:c2" },
    { ...claim, sourceId: "claim:profile:skills", label: "profile:skills", excerpt: "Docker" },
  ]) assert.deepEqual(read(invalid), []);
});

test("old or ambiguous answers do not become a trusted copy target", () => {
  assert.equal(interviewReview(task, { ...receipt, quote: "模型参考措辞" }), undefined);
  assert.equal(interviewReview(task, { ...receipt, evidenceIds: ["cited"] }), undefined);
  assert.equal(interviewReview({ ...task, evidence: [{ ...own, sourceId: "answer:a1" }, claim] }, receipt), undefined);
  assert.equal(interviewReview({ ...task, evidence: [own, { ...own, sourceId: "answer:a1" }, claim] }, receipt), undefined);
  assert.equal(interviewReview({ ...task, conversation: { messages: [...task.conversation.messages,
    { id: "a2", role: "user", content: answer }] } }, receipt), undefined);
});

test("manual choices omit revoked claims and conflicting evidence IDs are not automatically linked", () => {
  const revoked = { ...claim, revokedSource: true };
  const manual = interviewReview({ ...task, evidence: [own, revoked] }, receipt)!;
  assert.deepEqual(manual.choices.map(item => item.id), ["c2"]);
  const conflicting = { ...claim, label: "c2", sourceId: "claim:c2", excerpt: answer };
  assert.deepEqual(interviewReview({ ...task, evidence: [own, claim, conflicting] }, receipt)!.cited, []);
});

test("an answer correcting an older claim prompts separate checks for the role, outcome and testing limits", () => {
  const check = resumeReviewChecks(original, answer);
  assert.ok(check.scope && check.numbers && check.limits);
  const english = resumeReviewChecks("I led the rollout and cut latency by 50%.", "I only designed the checks. We tested in staging.");
  assert.ok(english.scope && english.numbers && english.limits);
  assert.ok(resumeReviewChecks(original, "我并未主导，只负责写脚本。").limits);
  assert.ok(resumeReviewChecks("I led the rollout.", "I didn’t lead the rollout.").limits);
  assert.deepEqual(resumeReviewChecks("Developed the API.", "Developed the API."), {scope:false, numbers:false, direction:false, limits:false});
});

test("a colleague's responsibility must be checked separately from a different personal action", () => {
  const reply = "同事负责导入校验，我负责编写联调脚本。";
  assert.ok(resumeReviewChecks("我负责导入校验。", reply).scope);
  assert.ok(resumeReviewChecks("我负责导入校验。", "导入校验由同事负责，我负责导出校验。").scope);
  assert.ok(resumeReviewChecks("I owned validation.", "My teammate owned validation. I wrote integration tests.").scope);
  assert.equal(resumeReviewChecks("我负责编写联调脚本。", reply).scope, false);
  assert.equal(resumeReviewChecks("我给团队编写了脚本。", "我给团队编写了脚本。").scope, false);
});

test("the same numbers can describe reversed endpoints or an opposite trend", () => {
  const reply = "延迟从 500 ms 降至 200 ms。";
  const reversed = resumeReviewChecks("延迟从 200 ms 降至 500 ms。", reply);
  assert.ok(reversed.numbers && reversed.direction);
  assert.ok(resumeReviewChecks("延迟 200 ms → 500 ms。", "延迟 500 ms → 200 ms。").direction);
  assert.ok(resumeReviewChecks("延迟 200 ms 降到 500 ms。", "延迟 500 ms 降到 200 ms。").direction);
  assert.ok(resumeReviewChecks("Latency fell from 200 ms to 500 ms.", "Latency fell from 500 ms to 200 ms.").direction);
  assert.ok(resumeReviewChecks("延迟提升 20%。", "延迟降低 20%。").direction);
  assert.ok(resumeReviewChecks("Latency rose by 20%.", "Latency fell by 20%.").direction);
  assert.equal(resumeReviewChecks("延迟由 500ms 降到 200ms。", reply).numbers, false);
  assert.equal(resumeReviewChecks("延迟降至 200 ms。", reply).numbers, false);
  assert.equal(resumeReviewChecks("延迟降至 300 ms。", reply).direction, false);
});
