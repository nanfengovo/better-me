import assert from "node:assert/strict";
import test from "node:test";
import type { EvalTargetPublic } from "@better-me/agent-contracts";
import { EvalCaseResultSchema, EvalJudgeScoreSchema } from "@better-me/agent-contracts";
import { JUDGE_INPUT_LIMIT_CHARS, judgeInputSkip, modelFamily, selfPreferenceRisk } from "../src/evals/graders/rubric-judge.js";

const api = (model: string, extra: Partial<EvalTargetPublic> = {}): EvalTargetPublic => ({ kind: "api", label: model, model, ...extra });

test("rubric judge never scores a clipped excerpt", () => {
  assert.equal(judgeInputSkip("a".repeat(JUDGE_INPUT_LIMIT_CHARS), "b".repeat(JUDGE_INPUT_LIMIT_CHARS)), undefined);
  const skip = judgeInputSkip("x".repeat(JUDGE_INPUT_LIMIT_CHARS + 1), "ok");
  assert.equal(skip?.reason, "judge_input_exceeds_window");
  assert.match(skip!.detail, /candidateOutput=48001/);
  assert.doesNotMatch(skip!.detail, /sourceContext/);
  const both = judgeInputSkip("x".repeat(20), "y".repeat(30), 10);
  assert.match(both!.detail, /candidateOutput=20, sourceContext=30/);
});

test("judge self-preference risk is classified by model family, never guessed", () => {
  assert.equal(modelFamily(api("gpt-5.4")), "openai");
  assert.equal(modelFamily(api("o3-mini")), "openai");
  assert.equal(modelFamily(api("deepseek-reasoner")), "deepseek");
  assert.equal(modelFamily(api("gemma4:e2b-it-qat", { provider: "ollama" })), "google");
  assert.equal(modelFamily(api("qwen3:8b")), "alibaba");
  assert.equal(modelFamily({ kind: "chatgpt", label: "ChatGPT", model: "custom-alias" }), "openai");
  assert.equal(modelFamily({ kind: "native", label: "CLI", model: "claude-code", runtimeId: "claude-code" }), "anthropic");
  assert.equal(modelFamily({ kind: "native", label: "CLI", model: "opencode", runtimeId: "opencode" }), undefined);
  assert.equal(modelFamily({ kind: "replay", label: "replay", model: "replay:meta-verify" }), undefined);
  assert.equal(modelFamily(api("synthetic-judge")), undefined);
  assert.equal(modelFamily(api("solo-model")), undefined, "a substring like 'o' in a word is not an OpenAI o-series name");

  assert.equal(selfPreferenceRisk(api("gpt-4.1"), api("gpt-5.4")), "same_family");
  assert.equal(selfPreferenceRisk({ kind: "native", label: "CLI", model: "codex-cli", runtimeId: "codex" }, api("gpt-5.4")), "same_family");
  assert.equal(selfPreferenceRisk(api("gpt-5.4"), api("deepseek-reasoner")), "distinct_family");
  assert.equal(selfPreferenceRisk(api("synthetic"), api("deepseek-reasoner")), "unknown");
  assert.equal(selfPreferenceRisk(undefined, api("deepseek-reasoner")), "unknown");
});

test("judge contracts accept the risk label and an explicit skip, and stay strict", () => {
  const score = { judgeLabel: "j", expressionConciseness: 4, questionValue: 4, domainDepth: 4, average: 4, rationale: "r" };
  assert.equal(EvalJudgeScoreSchema.safeParse(score).success, true, "older persisted scores without the risk label remain valid");
  assert.equal(EvalJudgeScoreSchema.safeParse({ ...score, selfPreferenceRisk: "same_family" }).success, true);
  assert.equal(EvalJudgeScoreSchema.safeParse({ ...score, selfPreferenceRisk: "maybe" }).success, false);
  const skipped = EvalCaseResultSchema.shape.judgeSkipped.safeParse({ reason: "judge_input_exceeds_window", detail: "too long" });
  assert.equal(skipped.success, true);
  assert.equal(EvalCaseResultSchema.shape.judgeSkipped.safeParse({ reason: "judge_input_exceeds_window", detail: "x", excerpt: "clip" }).success, false);
});
