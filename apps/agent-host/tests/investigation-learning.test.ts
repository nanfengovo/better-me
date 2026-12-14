import assert from "node:assert/strict";
import test from "node:test";
import { investigationExperiment, growthExperiment } from "./fixtures/investigation-learning.js";

test("tracking is a separate grant, duplicate journals do not vote, and a paired unseen task gates a method", async () => {
  const r = await investigationExperiment();
  assert.equal(r.beforeConsent, false);
  assert.equal(r.readsBeforeConsent, 0);
  assert.equal(r.recorded, true);
  assert.equal(r.duplicate, false);
  assert.equal(r.duplicateTask, false);
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0]?.references.length, 1);
  assert.deepEqual(r.quiet, []);
  assert.ok(r.proof?.improved);
  assert.equal(r.proof.before, 1);
  assert.equal(r.proof.after, 0);
  assert.deepEqual(r.neither, { personal: [], method: undefined });
  assert.equal(r.initial.personal[0]?.value, "技术支持");
  assert.equal(r.updated.personal[0]?.value, "系统研发");
  assert.equal(r.updated.method, undefined);
  assert.ok(r.methodOnly.method);
  assert.deepEqual(r.methodOnly.personal, []);
  assert.deepEqual(r.revoked, r.methodOnly);
  assert.equal(r.methodOff.method, undefined);
  assert.equal(r.sourceOff.method, undefined);
  assert.deepEqual(r.afterRevoke, []);
});

test("a new ID over familiar content and a new task without an improvement cannot qualify", async () => {
  const seen = await investigationExperiment("seen");
  assert.equal(seen.proof, undefined);
  assert.equal(seen.methodOnly.method, undefined);
  const same = await investigationExperiment("unchanged");
  assert.equal(same.proof?.improved, false);
  assert.equal(same.methodOnly.method, undefined);
});

test("a fully passing assisted exercise is practice only, an independently submitted new task is scoped evidence", async () => {
  const helped = await growthExperiment(true);
  assert.equal(helped.receipts[1]?.passed, 4);
  assert.equal(helped.proof, undefined);
  const solo = await growthExperiment(false);
  assert.equal(solo.first, undefined);
  assert.ok(solo.proof?.verificationHash);
  assert.notEqual(solo.proof.taskId, solo.proof.baseline);
  assert.equal(solo.otherOwner, undefined);
  assert.equal(solo.revoked, undefined);
});

test("a better answer without a trial instruction in the actual model input cannot enable the method", async () => {
  const result = await investigationExperiment("unapplied");
  assert.equal(result.proof, undefined);
  assert.equal(result.methodOnly.method, undefined);
});
