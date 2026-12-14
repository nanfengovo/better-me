import test from "node:test";
import assert from "node:assert/strict";
import { CAREER_TASK_DEFAULT_BUDGET, taskAgUiInterruptId } from "@better-me/agent-contracts";
import { careerRunAccess, careerRunCommand } from "../src/lib/career-task-run";

const binding = { id: "fixture", label: "Fixture", location: "local" } as const;
const budget = { ...CAREER_TASK_DEFAULT_BUDGET };
const task = {
  id: "task", ownerId: "owner", revision: 4, status: "awaiting_answer", workflow: "text_v1",
  runtimeBinding: binding, budget, localModelDigest: "hash", writingPlan: { hash: "plan" },
} as const;
const scope = {
  selectedRuntime: "selected", sourceSignature: "source", binding, runtimeReady: true, ownerId: "owner",
  verified: { runtime: "selected", digest: "hash" }, sourceMatches: true,
  grant: { id: "task", runtime: "selected", source: "source", budget: JSON.stringify(budget) },
  localSetup: false, consent: false, uncertain: false,
};
const runtime = { kind: "native", runtimeId: "codex" } as const;
const command = { runtime, runtimeBinding: binding, sourceFingerprint: "source", answer: "  test  ", interruptId: taskAgUiInterruptId(task) };

test("a local plan grant follows only the same account, runtime, source, task, model digest and budget", () => {
  assert.equal(careerRunAccess({ ...scope, task }).allowed, true);
  for (const change of [
    { ownerId: "guest" }, { grant: null }, { selectedRuntime: "changed" }, { sourceSignature: "changed" },
    { sourceMatches: false }, { uncertain: true }, { verified: { ...scope.verified, runtime: "changed" } },
    { task: { ...task, budget: { ...budget, maxModelCalls: budget.maxModelCalls + 1 } } },
    { task: { ...task, localModelDigest: "different" } }, { task: { ...task, id: "different" } },
    { task: { ...task, sharedWorkspace: true as const } }, { task: { ...task, writingPlan: undefined } },
  ]) assert.equal(careerRunAccess({ ...scope, task, ...change }).allowed, false, JSON.stringify(change));
  assert.equal(careerRunAccess({ ...scope, consent: true, task: { ...task, sourceHistoryRevoked: true } }).allowed, false);
  assert.equal(careerRunAccess({ ...scope, consent: true, task: { ...task, archivedAt: "today" } }).allowed, false);
  assert.equal(careerRunAccess({ ...scope, consent: true, task, binding: { ...binding, location: "cloud" } }).allowed, false);
});

test("only a verified local setup can omit the extra prompt and attach the model digest", () => {
  const initial = { ...scope, localSetup: true, sourceMatches: false };
  assert.equal(careerRunAccess(initial).localModelDigest, "hash");
  assert.equal(careerRunAccess({ ...initial, localSetup: false }).allowed, false);
  assert.equal(careerRunAccess({ ...initial, verified: undefined }).allowed, false);
  assert.equal(careerRunAccess({ ...initial, consent: true, verified: undefined }).allowed, true);
  assert.equal(careerRunAccess({ ...initial, consent: true, localSetup: false }).localModelDigest, undefined);
});

test("a run command belongs to the task and revision actually reviewed, and only answers carry an interrupt", () => {
  const answer = careerRunCommand(task, task, command);
  assert.equal(answer[1], "answer");
  assert.equal(answer[2].answer, "test");
  assert.equal(answer[2].interruptId, command.interruptId);
  assert.equal(careerRunCommand(task, task, { ...command, interruptId: "stale" })[2].interruptId, undefined);
  assert.throws(() => careerRunCommand(task, task, { ...command, answer: "  " }));
  assert.throws(() => careerRunCommand({ ...task, revision: 5 }, task, command));
  assert.throws(() => careerRunCommand({ ...task, id: "another" }, task, command));
  assert.throws(() => careerRunCommand(task, undefined, command));
  const ready = { ...task, status: "ready" as const };
  const paused = { ...task, status: "paused" as const };
  assert.equal(careerRunCommand(ready, undefined, command)[1], "start");
  const resumed = careerRunCommand(paused, paused, command);
  assert.equal(resumed[1], "resume");
  assert.equal(resumed[2].answer, undefined);
  assert.equal(resumed[2].interruptId, undefined);
  for (const status of ["running", "awaiting_review", "completed", "revoked"] as const) {
    const terminal = { ...task, status };
    assert.throws(() => careerRunCommand(terminal, terminal, command));
  }
});
